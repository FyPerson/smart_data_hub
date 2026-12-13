'use strict';

const work = require('./work-core');
const rules = require('./rules');
const { effectiveOverallVersionId } = require('./packages');

const pendingOf = (q, task) => q.get(
  "SELECT * FROM sysbuild_task_confirm_rounds WHERE task_id=? AND project_id=? AND status='pending'", [task.id, task.project_id]
);
async function finish(q, round, status, reason) {
  const change = await q.run(
    "UPDATE sysbuild_task_confirm_rounds SET status = ?, closed_at = datetime('now','localtime'), close_reason = ? WHERE id = ? AND status = 'pending'",
    [status, reason, round.id]
  );
  const stored = await q.get('SELECT status,closed_at FROM sysbuild_task_confirm_rounds WHERE id=?', [round.id]);
  if (change.changes !== 1 || stored?.status !== status || !stored.closed_at) throw work.invalidState('该确认轮次已经变化，请刷新');
}

// 与事项写入共用调用方的事务。返回的 recorded 用于在同一次事项更新里结束基线前的缩减记录。
async function open(q, user, task, result) {
  const { next } = await q.get('SELECT coalesce(max(round_no),0)+1 AS next FROM sysbuild_task_confirm_rounds WHERE task_id=?',[task.id]);
  const status = result.round_mode === 'record' ? 'recorded' : 'pending';
  const created = await q.run(
    `INSERT INTO sysbuild_task_confirm_rounds
      (project_id,task_id,round_no,mode,status,kind,scope_impact,delay_node_id,delay_days,scope_version_id,
       pm_plan_json,dev_plan_json,assessment_id,pm_review_id,created_by,closed_at,close_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='recorded' THEN datetime('now','localtime') END,?)`,
    [task.project_id, task.id, next, result.round_mode, status, task.kind, task.scope_impact,
      task.delay_node_id, task.delay_days, result.scope_version_id ?? null,
      result.pm_plan_json ?? null, result.dev_plan_json ?? null, result.assessment_id ?? null,
      result.pm_review_id ?? null, Number(user.id), status, status === 'recorded' ? '范围确认前登记' : null]
  );
  for (const party of result.roster || []) {
    await q.run('INSERT INTO sysbuild_task_confirm_votes(project_id,round_id,party_id,party_name) VALUES(?,?,?,?)',
      [task.project_id,created.lastID,party.party_id,party.name]);
  }
  await work.emit(q, user, task.project_id, 'work_task', task.id, 'task_round_created', {
    round_id: created.lastID, round_no: next, mode: result.round_mode, status, scope_version_id: result.scope_version_id ?? null,
  });
  return created.lastID;
}

async function decideArbitration(q, user, task, arbitration, result) {
  const scopeVersion = result.landing === 'arbitration_approved' ? result.scope_version_id : null;
  const changed = await q.run(
    `UPDATE sysbuild_task_confirm_rounds SET status='decided',closed_at=datetime('now','localtime'),
       arbitration_choice=?,arbitrated_by=?,arbitration_delegation_id=?,arbitration_by_proxy=?,
       kind=?,scope_impact=?,delay_node_id=?,delay_days=?,scope_version_id=?
     WHERE id=? AND project_id=? AND task_id=? AND status='pending' AND mode='arbitration'`,
    [arbitration.decision, Number(user.id), arbitration.delegation_id, arbitration.by_proxy ? 1 : 0,
      task.kind, task.scope_impact, task.delay_node_id, task.delay_days, scopeVersion, arbitration.id, task.project_id, task.id]
  );
  const stored = await q.get('SELECT status,closed_at FROM sysbuild_task_confirm_rounds WHERE id=?', [arbitration.id]);
  if (changed.changes !== 1 || stored?.status !== 'decided' || !stored.closed_at) throw work.invalidState('拍板轮次已变化');
}

async function conclude(q, user, task, roundId, status) {
  await work.emit(q, user, task.project_id, 'work_task', task.id, 'task_round_concluded', { round_id: roundId, status });
}

async function detail(q, task, identity) {
  const rounds = await q.all('SELECT * FROM sysbuild_task_confirm_rounds WHERE project_id=? AND task_id=? ORDER BY round_no DESC',[task.project_id,task.id]);
  if (!rounds.length) return rounds;
  const effective = await effectiveOverallVersionId(q,task.project_id);
  const votes = await q.all(`SELECT v.* FROM sysbuild_task_confirm_votes v JOIN sysbuild_task_confirm_rounds r ON r.id=v.round_id AND r.project_id=v.project_id
    WHERE r.task_id=? AND r.project_id=? ORDER BY v.round_id,v.party_id`,[task.id,task.project_id]);
  const decisions = await q.all(`SELECT operator_name, json_extract(payload_json,'$.round_id') AS round_id,
    json_extract(payload_json,'$.party_id') AS party_id, json_extract(payload_json,'$.by_proxy') AS by_proxy,
    json_extract(payload_json,'$.responsible_user_id') AS original_user FROM sysbuild_events
    WHERE project_id=? AND object_type='work_task' AND object_id=? AND event_type='task_vote_decided' ORDER BY id`,[task.project_id,task.id]);
  const history = Object.fromEntries(decisions.map(d=>[d.round_id + '/' + d.party_id,d]));
  // 382 P-D1：作出该轮结论的人（task_round_concluded 事件的操作人，与 item-notify.js roundConcluderOf 同源；平台管理员代办时是管理员本人）。只读字段，前端提示条据此判断「是不是本人该先告知 PM」。
  const concludedBy = Object.create(null);
  const concluded = await q.all("SELECT operator_id, json_extract(payload_json,'$.round_id') AS round_id FROM sysbuild_events WHERE project_id=? AND object_type='work_task' AND object_id=? AND event_type='task_round_concluded' ORDER BY id DESC",[task.project_id,task.id]);
  for (const ev of concluded) if (concludedBy[ev.round_id] === undefined) concludedBy[ev.round_id] = ev.operator_id;
  for (const round of rounds) {
    round.concluded_by = concludedBy[round.id] ?? null;
    round.votes = votes.filter(v=>v.round_id===round.id);
    if (round.mode === 'arbitration') {
      round.pm_plan = JSON.parse(round.pm_plan_json);
      round.dev_plan = JSON.parse(round.dev_plan_json);
    }
    for (const vote of round.votes) {
      const owner = await work.responsibleUser(q,task.project_id,vote.party_id);
      vote.responsible_user_id = owner?.userId ?? null;
      vote.responsible_delegation_id = owner?.delegationId ?? null;
      const decision = history[round.id + '/' + vote.party_id];
      if (decision) {
        vote.by_proxy = decision.by_proxy === 1;
        vote.decided_by_name = decision.operator_name;
        vote.responsible_user_id_at_decision = decision.original_user;
      }
      vote.can_decide = rules.opAllowed('task_confirm_decide',identity,identity.project,{
        taskStatus:task.handle_status, roundMode:round.mode, ownVote:owner?.userId === identity.userId, hasOwner:!!owner, roundStatus:round.status,
        voteStatus:vote.status, scopeCurrent:round.scope_version_id === effective
      });
    }
  }
  return rounds;
}

module.exports = { pendingOf, open, finish, decideArbitration, conclude, detail };

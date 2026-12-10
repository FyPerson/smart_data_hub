'use strict';

const work = require('./work-core');
const rules = require('./rules');
const { effectiveOverallVersionId } = require('./packages');
const { sameSnapshot } = require('./task-facts');

const pendingOf = (q, task) => q.get(
  "SELECT * FROM sysbuild_task_confirm_rounds WHERE task_id=? AND project_id=? AND status='pending'", [task.id, task.project_id]
);
const lastOf = (q, task) => q.get(
  "SELECT * FROM sysbuild_task_confirm_rounds WHERE task_id=? AND project_id=? AND status IN ('agreed','declined','recorded') ORDER BY round_no DESC LIMIT 1",
  [task.id, task.project_id]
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
async function sync(q, user, task, restart = false) {
  const needed = task.disposition === 'now' && (task.scope_impact === 'decrease' || task.delay_days > 0) && task.close_kind !== 'withdrawn';
  const pending = await pendingOf(q, task);
  if (pending) {
    if (needed && !restart && sameSnapshot(task, pending)) return pending;
    const reason = restart ? '重新发起' : task.close_kind === 'withdrawn' ? '撤销' : task.disposition !== 'now' ? '去向变化' : '快照变化';
    await finish(q, pending, 'voided', reason);
    await work.emit(q,user,task.project_id,'work_task',task.id,'task_round_voided',{round_id:pending.id,reason});
  }
  if (!needed) return null;
  const last = await lastOf(q, task);
  if (!restart && sameSnapshot(task,last) && ['agreed','recorded'].includes(last.status)) return last;
  const scopeId = await effectiveOverallVersionId(q, task.project_id);
  const roster = scopeId ? await work.originalDemandRoster(q, task.project_id, scopeId) : [];
  if (scopeId && !roster.length) throw work.invalidState('无法核对原范围的需求部门，请核对范围确认名单');
  const { next } = await q.get('SELECT coalesce(max(round_no),0)+1 AS next FROM sysbuild_task_confirm_rounds WHERE task_id=?',[task.id]);
  const status = scopeId ? 'pending' : 'recorded';
  const created = await q.run(
    `INSERT INTO sysbuild_task_confirm_rounds (project_id,task_id,round_no,mode,status,scope_impact,delay_node_id,delay_days,scope_version_id,created_by,closed_at,close_reason)
      VALUES (?,?,?,?,?,?,?,?,?,?,CASE WHEN ?='recorded' THEN datetime('now','localtime') END,?)`,
    [task.project_id,task.id,next,scopeId?'confirm':'record',status,task.scope_impact,task.delay_node_id,task.delay_days,scopeId,Number(user.id),status,scopeId?null:'范围确认前记录']
  );
  for (const party of roster) {
    await q.run('INSERT INTO sysbuild_task_confirm_votes(project_id,round_id,party_id,party_name) VALUES(?,?,?,?)',
      [task.project_id,created.lastID,party.party_id,party.name]);
  }
  await work.emit(q,user,task.project_id,'work_task',task.id,'task_round_created',{round_id:created.lastID,round_no:next,status,scope_version_id:scopeId});
  return {id:created.lastID,round_no:next,status};
}

function classificationState(task, rounds) {
  const pending = rounds.find(r=>r.status==='pending');
  const last = rounds.find(r=>['recorded','declined','agreed'].includes(r.status));
  if (pending) return 'pending';
  if (!task.disposition) return last?.status === 'declined' ? 'declined' : 'unclassified';
  if (task.disposition === 'now' && sameSnapshot(task,last) && ['agreed','recorded'].includes(last.status)) return last.status;
  return 'classified';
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
    round.can_restart = rules.opAllowed('task_confirm_restart', identity, identity.project, {roundStatus:round.status});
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
        ownVote:owner?.userId === identity.userId, hasOwner:!!owner, roundStatus:round.status,
        voteStatus:vote.status, scopeCurrent:round.scope_version_id === effective
      });
    }
  }
  return rounds;
}

module.exports = { pendingOf, lastOf, finish, sync, detail, classificationState };

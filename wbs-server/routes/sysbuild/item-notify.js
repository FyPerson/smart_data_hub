'use strict';

const rules = require('./rules');
const { holdersOf } = require('./task-actors');
const work = require('./work-core');
const notifyCore = require('./notify-core');
const { effectiveOverallVersionId } = require('./packages');
const { readId } = require('./membership-people');
const { makeError } = require('./db');

const notices = Object.freeze({
  triage:         { purpose: 'TASK_TRIAGE',          action: 'task_notify_triage',       section: 'classify' },
  assess:         { purpose:'TASK_ASSESS', action:'task_notify_assess', section:'assess' },
  lead_assess:    { purpose:'TASK_LEAD_ASSESS', action:'task_notify_lead_assess', section:'assess' },
  confirm:        { purpose: 'TASK_CONFIRM_REQUEST', action: 'task_notify_confirm',      section: 'confirm' },
  result:         { purpose: 'TASK_RESULT',          action: 'task_notify_result',       section: 'result' },
});
// 引用确认轮次（而不是事项）的两种：⑤ 请需求部门确认、⑨ 告知 PM 确认结果
const ROUND_KINDS = Object.freeze(['confirm']);
const structural = Object.freeze({ ignoreAccountStatus: true });
const CONFIRM_OWNER_CHANGED = '收件人已不是该轮次未表态部门的现任负责人';

function lastRound(q, task) {
  return q.get('SELECT * FROM sysbuild_task_confirm_rounds WHERE project_id = ? AND task_id = ? ORDER BY round_no DESC LIMIT 1',
    [task.project_id, task.id]);
}

// 任务引用按进入当前状态的时刻划界，轮次引用按轮次编号划界。
async function intentFloor(q, kind, task) {
  return ROUND_KINDS.includes(kind) ? null : task.status_since;
}

// 表态尚未收齐、管理员仅更正文字（T33）或提出人仅改标题描述（T36，#278）时，原交接人的权限仍然有效。
async function handoffBy(q, task, userId) {
  const action = await q.get(
    `SELECT operator_id FROM sysbuild_events WHERE project_id=? AND object_type='work_task' AND object_id=?
       AND json_extract(payload_json,'$.transition') NOT IN ('T17','T33','T34','T36')
       ORDER BY id DESC LIMIT 1`, [task.project_id,task.id]);
  return action?.operator_id === userId;
}

async function confirmRecipients(q, task, project, round, options) {
  if (!round || round.status !== 'pending' || task.handle_status !== 'confirming') return [];
  if (round.mode === 'confirm' && round.scope_version_id !== await effectiveOverallVersionId(q,task.project_id)) return [];
  const { holders, current } = await holdersOf(q,task,project,options);
  if (current.id !== round.id) return [];
  const recipients = [];
  for (const holder of holders) {
    let recipient = holder.user_id && recipients.find(r=>r.user_id === holder.user_id);
    if (!recipient) {
      recipient = { user_id:holder.user_id, party_ids:[], party_names:[] };
      recipients.push(recipient);
    }
    recipient.party_ids.push(holder.party_id);
    recipient.party_names.push(holder.party_name);
  }
  return recipients;
}

async function completedVoteOf(q, task, round, userId) {
  const votes = await q.all("SELECT party_id FROM sysbuild_task_confirm_votes WHERE project_id = ? AND round_id = ? AND status <> 'pending'",
    [task.project_id, round.id]);
  for (const vote of votes) {
    const owner = await work.responsibleUser(q, task.project_id, vote.party_id, structural);
    if (owner?.userId === userId) return true;
  }
  return false;
}

// 详情读、手动发送与实际投递共用此处重新判定环节和接收人。账号停用由投递服务判为可重试的失败。
async function recipientsFor(q, kind, project, task, round, accessOptions) {
  if (!project || !['active', 'paused'].includes(project.status)) return [];
  if (kind === 'confirm') return confirmRecipients(q,task,project,round,accessOptions);
  if (kind === 'result') {
    if (!['done','closed'].includes(task.handle_status) || task.close_kind === 'withdrawn' || task.resolved_by === task.created_by) return [];
    return [{ user_id:task.created_by }];
  }
  const kinds = { pm_pending:'triage',pm_review:'triage',dev_review:'assess',lead_review:'lead_assess' };
  if (kinds[task.handle_status] !== kind) return [];
  const { holders } = await holdersOf(q,task,project,accessOptions);
  return holders.filter(h=>h.user_id).map(h=>({user_id:h.user_id}));
}

async function roundConcluderOf(q, task, round) {
  if (!round || !['agreed', 'declined'].includes(round.status)) return null;
  const rows = await q.all(`SELECT operator_id, payload_json FROM sysbuild_events WHERE project_id = ? AND object_type = 'work_task' AND object_id = ?
      AND event_type = 'task_round_concluded' ORDER BY id DESC`, [task.project_id, task.id]);
  for (const row of rows) {
    let payload = null;
    try { payload = JSON.parse(row.payload_json); } catch (_) { payload = null; }
    if (payload && payload.round_id === round.id) return row.operator_id;
  }
  return null;
}

async function enqueueManualItemIntent(q, projectId, purpose, refType, refId, uid) {
  return notifyCore.enqueueSendIntent(q, { projectId, purpose, refType, refId, recipientUserId: uid, manual: true });
}

function registerItemNotify({ router, parseJson, handle, db, notifier, taskContext, requireRevision, accessOptions,
  loadIntentSummaries, summarizeIntents, deliveredBefore, inFlightIntent, loadIntentRow }) {
  async function plan(q, kind, context, task, round) {
    const { identity } = context;
    const recipients = await recipientsFor(q, kind, identity.project, task, round, accessOptions);
    const target = {
      creatorUserId: task.created_by, assigneeUserId: task.assignee_user_id, taskStatus: task.handle_status,
      handoff:await handoffBy(q,task,identity.userId),
      isDeveloper: context.developer?.userId === identity.userId,
      notifyEligible: recipients.some(r => r.user_id && r.user_id !== identity.userId),
    };
    return {
      recipients, target, purpose: notifyCore.PURPOSES[notices[kind].purpose],
      refType: ROUND_KINDS.includes(kind) ? notifyCore.REF_TYPES.TASK_CONFIRM_ROUND : notifyCore.REF_TYPES.WORK_TASK,
      refId: ROUND_KINDS.includes(kind) ? round?.id : task.id,
    };
  }

  async function state(q, context, task) {
    const round = await lastRound(q, task);
    const result = {};
    for (const [kind, spec] of Object.entries(notices)) {
      const p = await plan(q, kind, context, task, round);
      const allowed = rules.opAllowed(spec.action, context.identity, context.identity.project, p.target);
      const since = await intentFloor(q, kind, task);
      const summaryFor = async uid => {
        if (!p.refId) return summarizeIntents([]);
        const byRef = await loadIntentSummaries(q, task.project_id, p.purpose, p.refType, p.refId, uid, { since });
        return byRef[p.refId] || summarizeIntents([]);
      };
      const recipients = [];
      for (const r of p.recipients) {
        const user = r.user_id ? await q.get('SELECT COALESCE(display_name,username) AS name FROM users WHERE id = ?', [r.user_id]) : null;
        recipients.push({ ...r, name: user?.name || null, may_send: allowed && !!r.user_id && r.user_id !== context.identity.userId,
          notify_summary: r.user_id ? await summaryFor(r.user_id) : summarizeIntents([]) });
      }
      result[kind] = {
        allowed, recipients, round_id: kind === 'confirm' ? p.refId ?? null : null,
        summary: recipients.length === 1 && recipients[0].user_id ? recipients[0].notify_summary : await summaryFor(null),
      };
    }
    return result;
  }

  function handler(routeKind) {
    return handle(async (req, res) => {
      const isRound = routeKind === 'confirm';
      const id = readId(req.params.id, 'id', isRound ? '确认轮次' : '任务');
      const body = req.body;
      const fields = ['expected_rev', 'force_resend'];
      if (isRound) fields.push('user_id');
      if (routeKind === 'pm') fields.push('kind');
      work.onlyFields(body, fields);
      const kind = routeKind === 'pm' ? body.kind : routeKind;
      if (routeKind === 'pm' && kind !== 'triage') throw work.invalid('请选择需提醒 PM 的事项', 'kind');
      if (Object.hasOwn(body, 'force_resend') && typeof body.force_resend !== 'boolean') throw work.invalid('force_resend 须为布尔值', 'force_resend');
      const selected = isRound ? readId(body.user_id, 'user_id', '收件人', true) : null;
      const tx = await db.withWriteTxn(async q => {
        const requestedRound = isRound ? await q.get('SELECT id, task_id, project_id FROM sysbuild_task_confirm_rounds WHERE id = ?', [id]) : null;
        if (isRound && !requestedRound) throw rules.notFound();
        const { context, task } = await taskContext(q, requestedRound ? requestedRound.task_id : id, req.user);
        if (requestedRound && requestedRound.project_id !== task.project_id) throw rules.notFound();
        const round = isRound || kind === 'result' ? await lastRound(q, task) : null;
        if (isRound && (round?.id !== id || round.status !== 'pending')) throw work.invalidState('该确认轮次已结束，请刷新');
        const p = await plan(q, kind, context, task, round);
        // 打开确认区后负责人可能换任或离任。只在轮次与基线仍有效时允许将该次发送记为「收件人已变更」。
        const missingSelected = isRound && selected !== null && !p.recipients.some(r => r.user_id === selected);
        const missingAll = isRound && selected === null && p.recipients.every(r => !r.user_id);
        const target = p.recipients.length && (missingSelected || missingAll) ? { ...p.target, notifyEligible: true } : p.target;
        rules.assertOp(notices[kind].action, context.identity, context.identity.project, target);
        requireRevision(body, task);
        const rows = [];
        const candidates = selected === null ? p.recipients : p.recipients.filter(r => r.user_id === selected);
        if (!candidates.length && selected !== null) {
          const complete = await completedVoteOf(q, task, round, selected);
          rows.push({ user_id: selected, outcome: complete ? 'skipped' : 'confirm_changed' });
        }
        for (const r of candidates) {
          const uid = r.user_id;
          if (!uid) {
            rows.push({ ...r, outcome: 'confirm_changed' });
            continue;
          }
          if (uid === context.identity.userId) {
            if (selected !== null) throw work.invalidState('无需提醒本人');
            continue;
          }
          // 第 7 项环节界线由 inFlightIntent / deliveredBefore 认（与 loadIntentSummaries 同一界线），enqueueManualItemIntent 忽略：「已发送过」「在途发送」判重与界面汇总同一界线——
          //   显示未通知时点发送不会被当成重复拒掉，上一环节遗留的在途 pending（交回前发出、没出结果的）也不挡交回之后的新发送（380 H-1）
          const args = [q, task.project_id, p.purpose, p.refType, p.refId, uid, { since: await intentFloor(q, kind, task) }];
          if (await inFlightIntent(...args)) {
            rows.push({ ...r, outcome: 'in_flight' });
            continue;
          }
          if (!body.force_resend && await deliveredBefore(...args)) {
            rows.push({ ...r, outcome: 'already_sent' });
            continue;
          }
          rows.push({ ...r, intent_id: await enqueueManualItemIntent(...args) });
        }
        if (!rows.some(r => r.intent_id) && rows.some(r => r.outcome === 'in_flight' || r.outcome === 'already_sent')) {
          throw makeError(409, 'SYSBUILD_ALREADY_NOTIFIED', rows.some(r => r.outcome === 'in_flight') ? '通知正在发送中，请稍后刷新' : '已向当前收件人发送过通知，如需再次提醒请确认重发');
        }
        return { taskId: task.id, rows };
      });
      const deliveries = [];
      const summary = {sent:0, failed:0, skipped:0, already_sent:0, in_flight:0, conflict:0, gone:0, confirm_changed:0, pending:0};
      for (const r of tx.rows) {
        let delivery = { outcome: r.outcome };
        if (r.intent_id) delivery = notifier
          ? await notifier.deliverIntent(r.intent_id, { operator: req.user, via: 'manual' })
          : { outcome: 'pending' };
        const ownerChanged = kind === 'confirm' && delivery.outcome === 'skipped' && delivery.reason === CONFIRM_OWNER_CHANGED;
        const outcome = ownerChanged ? 'confirm_changed' : delivery.outcome;
        deliveries.push({ ...r, ...delivery, outcome });
        summary[outcome === 'error' ? 'failed' : outcome] += 1;
      }
      const response = await db.withRead(async q => {
        const { context, task } = await taskContext(q, tx.taskId, req.user);
        const intents = [];
        for (const r of tx.rows) if (r.intent_id) intents.push(await loadIntentRow(q, r.intent_id));
        return { ok: summary.sent > 0, summary, deliveries, intents, item_notifications: await state(q, context, task) };
      });
      res.json(response);
    });
  }
  router.post('/sysbuild/tasks/:id/notify-pm', parseJson, handler('pm'));
  router.post('/sysbuild/tasks/:id/notify-assess', parseJson, handler('assess'));
  router.post('/sysbuild/tasks/:id/notify-lead-assess', parseJson, handler('lead_assess'));
  router.post('/sysbuild/tasks/:id/notify-result', parseJson, handler('result'));
  router.post('/sysbuild/task-confirm-rounds/:id/notify', parseJson, handler('confirm'));
  return state;
}

module.exports = { handoffBy, registerItemNotify, notices, ROUND_KINDS, recipientsFor, intentFloor, lastRound, completedVoteOf, CONFIRM_OWNER_CHANGED };

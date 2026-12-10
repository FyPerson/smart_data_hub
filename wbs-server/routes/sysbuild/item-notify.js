'use strict';

const rules = require('./rules');
const work = require('./work-core');
const notifyCore = require('./notify-core');
const { effectiveOverallVersionId } = require('./packages');
const { readId } = require('./membership-people');
const { makeError } = require('./db');

const notices = Object.freeze({
  triage:         { purpose: 'TASK_TRIAGE',          action: 'task_notify_triage',       section: 'classify' },
  impact_request: { purpose: 'TASK_IMPACT_REQUEST',  action: 'task_notify_impact',       section: 'impact' },
  impact_ready:   { purpose: 'TASK_IMPACT_READY',    action: 'task_notify_impact_ready', section: 'classify' },
  confirm:        { purpose: 'TASK_CONFIRM_REQUEST', action: 'task_notify_confirm',      section: 'confirm' },
  result:         { purpose: 'TASK_RESULT',          action: 'task_notify_result',       section: 'result' },
  confirm_result: { purpose: 'TASK_CONFIRM_RESULT',  action: 'task_notify_confirm_result', section: 'confirm' },
});
// 引用确认轮次（而不是事项）的两种：⑤ 请需求部门确认、⑨ 告知 PM 确认结果
const ROUND_KINDS = Object.freeze(['confirm', 'confirm_result']);
const structural = Object.freeze({ ignoreAccountStatus: true });
const CONFIRM_OWNER_CHANGED = '收件人已不是该轮次未表态部门的现任负责人';

function lastRound(q, task) {
  return q.get('SELECT * FROM sysbuild_task_confirm_rounds WHERE project_id = ? AND task_id = ? ORDER BY round_no DESC LIMIT 1',
    [task.project_id, task.id]);
}

// 事项通知的汇总与判重只算环节切换之后的意图（用户 12-10）：这两种通知的引用是任务本身，任务被交回、再完成后上一次环节里发过的通知不能算进当前环节。
//   triage：任务当前是「已交回」时，界线 = 最近一次交回事件的时刻；result：任务已完成时，界线 = 完成时刻（resolved_at，与完成事件同一时刻写入）。
//   意图按最近一次动作时刻（updated_at）比：重试沿用旧意图编号时它会刷新，创建时刻会把这次新发送误划到界线之前。其余种类、环节没切换过时为 null（不划界）。
async function intentFloor(q, kind, task) {
  if (kind === 'triage' && task.handle_status === 'returned') {
    const ev = await q.get("SELECT created_at FROM sysbuild_events WHERE project_id = ? AND object_type = 'work_task' AND object_id = ? AND event_type = 'work_task_returned' ORDER BY id DESC LIMIT 1",
      [task.project_id, task.id]);
    return ev ? ev.created_at : null;
  }
  if (kind === 'result' && task.handle_status === 'done') return task.resolved_at || null;
  return null;
}

async function confirmRecipients(q, task, round) {
  if (!round || round.status !== 'pending' || round.scope_version_id !== await effectiveOverallVersionId(q, task.project_id)) return [];
  const votes = await q.all("SELECT party_id, party_name FROM sysbuild_task_confirm_votes WHERE project_id = ? AND round_id = ? AND status = 'pending' ORDER BY party_id",
    [task.project_id, round.id]);
  const byUser = Object.create(null);
  const recipients = [];
  for (const vote of votes) {
    const owner = await work.responsibleUser(q, task.project_id, vote.party_id, structural);
    const uid = owner?.userId;
    let recipient = uid && byUser[uid];
    if (!recipient) {
      recipient = { user_id: uid || null, party_ids: [], party_names: [] };
      if (uid) byUser[uid] = recipient;
      recipients.push(recipient);
    }
    recipient.party_ids.push(vote.party_id);
    recipient.party_names.push(vote.party_name);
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
  if (kind === 'confirm') return confirmRecipients(q, task, round);
  let uid;
  switch (kind) {
    case 'triage':
      if (['withdrawn', 'scope_removed'].includes(task.close_kind) || (task.disposition !== null && task.handle_status !== 'returned')) return [];
      uid = project.pm_user_id;
      break;
    case 'impact_request':
      if (['closed', 'done', 'na'].includes(task.handle_status) || task.scope_impact === 'decrease') return [];
      uid = task.assignee_user_id ?? (await work.developerResponsible(q, task.project_id, structural))?.userId;
      break;
    case 'impact_ready':
      if (['closed', 'na'].includes(task.handle_status) || (task.impact_at === null && task.work_hours === null)) return [];
      uid = project.pm_user_id;
      break;
    case 'result': {
      // 补充方案 F4：PM「直接标为完成」的也告知提出人；提出人自己验收通过的不再告知。任务已完成时只看这一条，不再走确认轮次的结论条件（经确认轮次同意后再验收通过的也不告知）。
      if (task.close_kind === 'withdrawn') return [];
      if (task.handle_status === 'done') {
        if ((await work.latestReviewState(q, task.project_id, task)).latest_decision?.type === 'approved') return [];
      } else if (task.close_kind !== 'disposition' && !['agreed', 'declined', 'recorded'].includes(round?.status)) return [];
      uid = task.created_by;
      break;
    }
    case 'confirm_result':
      // 补充方案 F8：最近一轮已同意或已否决
      if (task.close_kind === 'withdrawn' || !['agreed', 'declined'].includes(round?.status)) return [];
      uid = project.pm_user_id;
      break;
    default:
      throw new Error('未知事项提醒种类');
  }
  if (!uid) return [];
  const account = await q.get('SELECT id, role FROM users WHERE id = ?', [uid]);
  if (!account) return [];
  const access = await rules.loadProjectAccess(q, task.project_id, account, accessOptions);
  if (!access.isMember && !access.isAdmin) return [];
  if (kind === 'impact_request' && (access.isReadonly || !access.isMember)) return [];
  return [{ user_id: uid }];
}

// 作出该轮结论的那次表态的操作人（task_round_concluded 事件的操作人；平台管理员代办时为管理员）。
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
      roundConcluderId: kind === 'confirm_result' ? await roundConcluderOf(q, task, round) : null,
      isDeveloper: context.developer?.userId === identity.userId,
      reporterUserId: task.scope_impact === 'decrease' ? task.classified_by : task.impact_by,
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
      if (routeKind === 'pm' && !['triage', 'impact_ready', 'confirm_result'].includes(kind)) throw work.invalid('请选择需提醒 PM 的事项', 'kind');
      if (Object.hasOwn(body, 'force_resend') && typeof body.force_resend !== 'boolean') throw work.invalid('force_resend 须为布尔值', 'force_resend');
      const selected = isRound ? readId(body.user_id, 'user_id', '收件人', true) : null;
      const tx = await db.withWriteTxn(async q => {
        const requestedRound = isRound ? await q.get('SELECT id, task_id, project_id FROM sysbuild_task_confirm_rounds WHERE id = ?', [id]) : null;
        if (isRound && !requestedRound) throw rules.notFound();
        const { context, task } = await taskContext(q, requestedRound ? requestedRound.task_id : id, req.user);
        if (requestedRound && requestedRound.project_id !== task.project_id) throw rules.notFound();
        const round = isRound || kind === 'result' || kind === 'confirm_result' ? await lastRound(q, task) : null;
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
  router.post('/sysbuild/tasks/:id/notify-impact', parseJson, handler('impact_request'));
  router.post('/sysbuild/tasks/:id/notify-result', parseJson, handler('result'));
  router.post('/sysbuild/task-confirm-rounds/:id/notify', parseJson, handler('confirm'));
  return state;
}

module.exports = { registerItemNotify, notices, ROUND_KINDS, recipientsFor, intentFloor, lastRound, completedVoteOf, CONFIRM_OWNER_CHANGED };

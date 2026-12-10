'use strict';

const removals = require('./removals');
const rules = require('./rules');
const work = require('./work-core');
const itemNotify = require('./item-notify');
const { PURPOSES, REF_TYPES, ROUTES } = require('./notify-core');
const { effectiveOverallVersionId } = require('./packages');
const { WORK_TASK_NOTIFY, WORK_TASK_REVIEW_NOTIFY } = PURPOSES;
const TITLES = Object.freeze({
  [PURPOSES.TASK_TRIAGE]: '任务待定性',
  [PURPOSES.TASK_IMPACT_REQUEST]: '任务工时与日期影响待填写',
  [PURPOSES.TASK_IMPACT_READY]: '任务影响已报',
  [PURPOSES.TASK_CONFIRM_REQUEST]: '任务范围或工期待确认',
  [PURPOSES.TASK_RESULT]: '任务处理结果',
  [PURPOSES.TASK_CONFIRM_RESULT]: '任务确认结果',
  [WORK_TASK_NOTIFY]: '阶段任务通知',
  [WORK_TASK_REVIEW_NOTIFY]: '任务自测完成待验收',
});
const isWorkPurpose = purpose => Object.hasOwn(TITLES, purpose);

async function describe(q, intent, user, readonlyIds) {
  const pid = intent.project_id;
  const purpose = intent.purpose;
  const skip = (reason, route = ROUTES.project(pid)) => ({ skip: reason, route, summary: '' });
  if (purpose === WORK_TASK_NOTIFY) {
    if (!user || intent.ref_type !== REF_TYPES.WORK_TASK) return skip('阶段任务通知的收件人或引用对象不符');
    const project = await q.get('SELECT id, pm_user_id, status FROM sysbuild_projects WHERE id = ?', [pid]);
    if (!project || !['active', 'paused'].includes(project.status)) return skip('项目当前状态不再需要任务通知');
    const task = await q.get(
      `SELECT t.id, t.node_id, t.title, t.assignee_user_id, t.planned_on, t.handle_status,
              n.name AS node_name, COALESCE(u.display_name, u.username) AS creator_name
         FROM sysbuild_tasks t
         LEFT JOIN sysbuild_nodes n ON n.id = t.node_id AND n.project_id = t.project_id
         LEFT JOIN users u ON u.id = t.created_by
        WHERE t.id = ? AND t.project_id = ?${removals.notRemovedSql('t', 'work_task')}`,
      [intent.ref_id, pid]
    );
    if (!task) return skip('任务已不存在或已被平台管理员移除');
    const route = ROUTES.task(pid, task.node_id, task.id);
    if (!['todo', 'rework'].includes(task.handle_status)) return skip('任务当前不需要办理提醒', route);
    if (Number(task.assignee_user_id) !== Number(user.id)) return skip('收件人已不是该任务负责人', route);
    const identity = await rules.loadProjectAccess(q, pid, user, { readonlyIds, writeRoles: [] });
    if (!rules.canViewProject(identity) || !identity.isMember || identity.isReadonly) {
      return skip('收件人已无该任务办理资格', route);
    }
    const lines = [
      `阶段：${task.node_name || '项目阶段'}`,
      `任务：${task.title}`,
      `发起人：${task.creator_name || '项目成员'}`,
    ];
    if (task.planned_on) lines.push(`计划完成日：${task.planned_on}`);
    lines.push('请打开平台查看并办理。');
    return { route, summary: lines.join('\n'), skip: '' };
  }
  if (purpose === WORK_TASK_REVIEW_NOTIFY) {
    if (!user) return skip('任务验收提醒的收件人或引用对象不符');
    // FB-1c H1（304）：复核提醒的 ref = 本轮提交事件（ref_type = task_review_submission，ref_id = 提交事件编号），轮次按编号判，不再比创建时刻。
    //   旧形态（ref_type = work_task、ref_id = 任务编号）的历史待发提醒没有轮次信息，无法确定对应哪一轮——一律不外发，保留历史送达记录，需要时为当前轮重新发起。
    if (intent.ref_type === REF_TYPES.WORK_TASK) return skip('这条验收提醒是旧形态记录，无法确定对应的提交轮次，不再外发（如仍需提醒请为当前提交重新发起）');
    if (intent.ref_type !== REF_TYPES.TASK_REVIEW_SUBMISSION) return skip('任务验收提醒的收件人或引用对象不符');
    const project = await q.get('SELECT id, pm_user_id, status FROM sysbuild_projects WHERE id = ?', [pid]);
    if (!project || !['active', 'paused'].includes(project.status)) return skip('项目当前状态不再需要验收提醒');
    const submission = await q.get(
      "SELECT id, object_id FROM sysbuild_events WHERE id = ? AND project_id = ? AND object_type = 'work_task' AND event_type = 'work_task_review_submitted'",
      [intent.ref_id, pid]
    );
    if (!submission) return skip('这条提醒对应的提交记录已不存在');
    const task = await q.get(
      `SELECT t.id, t.node_id, t.title, t.assignee_user_id, t.handle_status, t.created_by,
              n.name AS node_name, COALESCE(u.display_name, u.username) AS assignee_name
         FROM sysbuild_tasks t
         LEFT JOIN sysbuild_nodes n ON n.id = t.node_id AND n.project_id = t.project_id
         LEFT JOIN users u ON u.id = t.assignee_user_id
        WHERE t.id = ? AND t.project_id = ?${removals.notRemovedSql('t', 'work_task')}`,
      [submission.object_id, pid]
    );
    if (!task) return skip('任务已不存在或已被平台管理员移除');
    const route = ROUTES.task(pid, task.node_id, task.id);
    if (task.handle_status !== 'in_review') return skip('任务当前没有待验收的提交', route);
    // B5（298 M4 / 预筛 LOW-1）：发送前复核与入队用同一条复核资格（work_task_review），并要求「最新复核事件是提交、且这条提醒绑定的就是该次提交」——
    //   任务已被复核（批准 / 退回）、提醒是上一轮提交时发起的（提交事件编号不是最新一次）、收件人此刻不再有复核资格，都不再外发。
    const review = await work.latestReviewState(q, pid, task);
    if (review.status !== 'submitted' || !review.latest_submission) return skip('任务当前没有待验收的提交', route);
    if (intent.ref_id !== review.latest_submission.event_id) return skip('这条提醒对应的提交已被新的提交取代', route);
    if (!(await work.isQualifiedReviewer(q, { readonlyIds, writeRoles: [] }, pid, task, review, user))) {
      return skip('收件人已无该任务验收资格', route);
    }
    // B7（298 M7）：提醒文案按本轮提交实际带的附件写，不固定写「已提交截图」。
    const attachmentIds = review.latest_submission.attachment_ids.filter((id) => Number.isSafeInteger(id) && id > 0);
    let images = 0;
    let others = 0;
    for (const attachmentId of attachmentIds) {
      const row = await q.get('SELECT is_image FROM sysbuild_attachments WHERE id = ? AND project_id = ?', [attachmentId, pid]);
      if (row && row.is_image === 1) images += 1; else if (row) others += 1;
    }
    const evidence = ['自测说明', ...(images > 0 ? ['截图'] : []), ...(others > 0 ? ['附件'] : [])].join('与');
    // FB-1c M4（304）：提交人按本轮提交事件的操作人写；操作人不是任务办理人（例如 PM 代办理人提交）时同时标出办理人，不固定写「开发方」。
    const assigneeName = task.assignee_name || '任务办理人';
    const submitterName = review.latest_submission.operator_name || '提交人';
    const byProxy = Number(review.latest_submission.operator_id) !== Number(task.assignee_user_id);
    const lines = [
      `阶段：${task.node_name || '项目阶段'}`,
      `任务：${task.title}`,
      `提交人：${byProxy ? `${submitterName}（代办理人${assigneeName}提交）` : submitterName}`,
      `${submitterName}已${byProxy ? `代办理人${assigneeName}` : ''}提交${evidence}，请前往测试环境验收，并在平台点「验收通过」或「验收不通过，退回」。`,
    ];
    return { route, summary: lines.join('\n'), skip: '' };
  }
  const kind = Object.keys(itemNotify.notices).find(k => PURPOSES[itemNotify.notices[k].purpose] === purpose);
  if (!user || !kind) return skip('任务通知的收件人或用途无效');
  const byRound = itemNotify.ROUND_KINDS.includes(kind);
  const expected = byRound ? REF_TYPES.TASK_CONFIRM_ROUND : REF_TYPES.WORK_TASK;
  if (intent.ref_type !== expected) return skip('任务通知引用类型不符');
  const project = await q.get('SELECT id, pm_user_id, status FROM sysbuild_projects WHERE id = ?', [pid]);
  let round = byRound ? await q.get('SELECT * FROM sysbuild_task_confirm_rounds WHERE id = ? AND project_id = ?', [intent.ref_id,pid]) : null;
  if (byRound && !round) return skip('事项确认轮次不存在');
  const task = await q.get(`SELECT t.* FROM sysbuild_tasks t WHERE t.id = ? AND t.project_id = ?${removals.notRemovedSql('t','work_task')}`, [round ? round.task_id : intent.ref_id,pid]);
  if (!task) return skip('任务已不存在或已被平台管理员移除');
  if (kind === 'result') round = await itemNotify.lastRound(q, task);
  const route = byRound
    ? ROUTES.confirmRound(pid, task.node_id, task.id, round.id)
    : ROUTES.task(pid, task.node_id, task.id, itemNotify.notices[kind].section);
  if (!project || !['active','paused'].includes(project.status)) return skip('项目当前状态不再需要任务通知', route);
  if (kind === 'confirm' && (round.status !== 'pending' || round.scope_version_id !== await effectiveOverallVersionId(q,pid))) return skip('事项确认轮次已经变化', route);
  if (kind === 'confirm_result' && (await itemNotify.lastRound(q, task))?.id !== round.id) return skip('该任务已发起新一轮确认', route);
  const recipients = await itemNotify.recipientsFor(q,kind,project,task,round,{ readonlyIds, writeRoles: [] });
  if (!recipients.some(r => r.user_id === user.id)) {
    if (kind !== 'confirm') return skip('事项状态或当前收件人已变化', route);
    const complete = await itemNotify.completedVoteOf(q, task, round, user.id);
    return skip(complete ? '该部门已表态，无需再提醒' : itemNotify.CONFIRM_OWNER_CHANGED, route);
  }
  const outcome = { next:'留到下一期', no:'不做', answered:'已答复' };
  const summary = {
    triage:task.handle_status === 'returned' ? '办理人已交回此任务，请打开平台处理（改派、改定性或关闭）。' : '请打开平台，核对任务并决定其去向。',
    impact_request:'请填报任务的工时与计划日期影响。',
    impact_ready:'任务工时或日期影响已报，请查看。',
    confirm:'请打开本轮确认，核对范围或顺延影响并代表本部门表态。',
    confirm_result:round?.status === 'agreed' ? '需求部门已全部同意本轮范围或工期确认。' : '需求部门未同意本轮确认，任务已回到未定性，请重新定性。',
    result:task.handle_status === 'done' ? ['任务已办理完成', task.result_text].filter(Boolean).join(' · ')
      : task.close_kind === 'disposition' ? [outcome[task.disposition],task.result_text].filter(Boolean).join(' · ')
      : ({agreed:'需求方确认同意', declined:'需求方未同意', recorded:'已记为范围确认前记录'}[round?.status] || '请查看任务处理结果。'),
  };
  return { route, summary: task.title + '\n' + summary[kind], skip:'' };
}

async function projectConfirmationTodos(q, project, uid, tasks, isPm, out) {
  const votes = await q.all(
    `SELECT r.id AS round_id, r.task_id, r.scope_version_id, v.party_id
       FROM sysbuild_task_confirm_rounds r JOIN sysbuild_task_confirm_votes v ON v.round_id = r.id AND v.project_id = r.project_id
       WHERE r.project_id = ? AND r.status = 'pending' AND v.status = 'pending' ORDER BY r.id DESC, v.party_id`, [project.id]
  );
  if (!votes.length) return;
  const scope = await effectiveOverallVersionId(q,project.id);
  const delivered = isPm ? await q.all(
    `SELECT DISTINCT ref_id, recipient_user_id FROM sysbuild_send_intents WHERE project_id=? AND purpose=? AND ref_type=? AND status='sent'
      AND (last_error IS NULL OR last_error NOT LIKE '无需发送：%')`,
    [project.id,PURPOSES.TASK_CONFIRM_REQUEST,REF_TYPES.TASK_CONFIRM_ROUND]) : [];
  const notified = new Set(delivered.map(r=>r.ref_id + ':' + r.recipient_user_id));
  const ownerByParty = Object.create(null);
  const needsVote = new Set(), needsNotice = new Set();
  for (const vote of votes) {
    const task = tasks[vote.task_id];
    if (!task || vote.scope_version_id !== scope) continue;
    if (!(vote.party_id in ownerByParty)) ownerByParty[vote.party_id] = await work.responsibleUser(q,project.id,vote.party_id,{ignoreAccountStatus:true});
    const owner = ownerByParty[vote.party_id]?.userId;
    if (owner === uid && !needsVote.has(vote.round_id)) {
      out.task_confirm.push(todoRow(project,task,'待本人确认','confirm',vote.round_id));
      needsVote.add(vote.round_id);
    }
    if (isPm && owner && owner !== uid && !notified.has(vote.round_id + ':' + owner) && !needsNotice.has(vote.round_id)) {
      out.task_confirm_unnotified.push(todoRow(project,task,'待通知需求部门','notifications',vote.round_id));
      needsNotice.add(vote.round_id);
    }
  }
}

function todoRow(project,task,label,section,roundId) {
  return {
    project_id: project.id, system_name: project.system_name, object_type:'work_task', object_id:task.id,
    work_task_id:task.id, node_id:task.node_id, title:task.title, message:label + ' · ' + task.title, created_at:task.updated_at,
    ...(section ? {section} : {}), ...(roundId ? {round_id:roundId} : {}),
  };
}

async function myWork(q,user,accessOptions) {
  const uid = Number(user.id);
  const out = {task_classify:[], task_confirm:[], task_confirm_unnotified:[], work_task:[], task_review:[]};
  const projects = await q.all(
    `SELECT p.id,p.system_name FROM sysbuild_projects p WHERE p.status IN ('active','paused') AND
       (p.pm_user_id = ? OR EXISTS (SELECT 1 FROM sysbuild_members m WHERE m.project_id = p.id AND m.user_id = ? AND ${rules.MEMBER_ACTIVE_SQL})) ORDER BY p.id DESC`,
    [uid,uid]
  );
  for (const project of projects) {
    const access = await rules.loadProjectAccess(q, project.id, user, accessOptions);
    if (!rules.canViewProject(access)) continue;
    const identity = await rules.completeIdentity(q,access,user);
    // 待办归当前项目角色；平台管理员可代办的事项不计入本人待办。
    const own = {...identity,isSuper:false};
    const canClassify = rules.canActAsPm(own);
    const side = await work.memberSideOf(q, project.id, own);
    const tasks = await q.all(
      `SELECT t.id,t.node_id,t.title,t.handle_status,t.close_kind,t.disposition,t.assignee_user_id,t.updated_at,t.created_by
         FROM sysbuild_tasks t WHERE t.project_id=?${removals.notRemovedSql('t','work_task')} ORDER BY t.id DESC`, [project.id]
    );
    const byId = Object.create(null);
    for (const task of tasks) {
      byId[task.id] = task;
      if (canClassify && (task.disposition === null || task.handle_status === 'returned') && !['withdrawn','scope_removed'].includes(task.close_kind)) {
        out.task_classify.push(todoRow(project,task,task.handle_status === 'returned' ? '已交回，待处理' : '待定性','classify'));
      }
      if (task.assignee_user_id === uid && rules.opAllowed('work_task_result',own,own.project,{taskStatus:task.handle_status,assigneeUserId:uid})) {
        out.work_task.push(todoRow(project,task,'待办理'));
      }
      if (task.handle_status === 'in_review') {
        const review = await work.latestReviewState(q,project.id,task);
        if (rules.opAllowed('work_task_review',own,own.project,work.reviewTarget(task,side,review))) out.task_review.push(todoRow(project,task,'待验收','review'));
      }
    }
    await projectConfirmationTodos(q,project,uid,byId,canClassify,out);
  }
  return out;
}

module.exports = { TITLES, isWorkPurpose, describe, myWork };

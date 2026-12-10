'use strict';

const removals = require('./removals');
const { closingReasons, projectLedger } = require('./task-facts');
const rules = require('./rules');
const confirmations = require('./confirm-core');
const { writeEvent } = require('./events');
const { makeError } = require('./db');

const invalid = (message, field) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), { field });
const invalidState = (message, field) => Object.assign(makeError(409, 'SYSBUILD_STATE', message), field ? { field } : {});

async function responsibleUser(q, projectId, partyId, options) {
  const role = await confirmations.currentDelegate(q, partyId, options);
  if (!role) return null;
  const member = await q.get(
    'SELECT user_id FROM sysbuild_members WHERE id = ? AND project_id = ? AND party_id = ?',
    [role.memberId, projectId, partyId]
  );
  return member && member.user_id !== null ? { userId: member.user_id, delegationId: role.delegationId } : null;
}

async function developerResponsible(q, projectId, options) {
  const party = await q.get("SELECT id FROM sysbuild_parties WHERE project_id = ? AND side = 'dev'", [projectId]);
  return party ? responsibleUser(q, projectId, party.id, options) : null;
}

async function lastInProgressNode(q, projectId) {
  const row = await q.get(
    `SELECT n.id FROM sysbuild_nodes n LEFT JOIN sysbuild_batches b ON b.id = n.batch_id AND b.project_id = n.project_id
      WHERE n.project_id = ? AND n.status = 'in_progress' AND (n.batch_id IS NULL OR b.id IS NOT NULL)
      ORDER BY (n.batch_id IS NOT NULL) DESC, b.seq DESC, n.sort_order DESC, n.id DESC LIMIT 1`,
    [projectId]
  );
  return row?.id ?? null;
}

async function pendingClosingWork(q, projectId) {
  const tasks = await q.all(
    `SELECT t.id,t.title,t.node_id,t.handle_status,t.close_kind,t.scope_impact,t.disposition,t.work_hours,
            EXISTS (SELECT 1 FROM sysbuild_task_confirm_rounds r WHERE r.task_id=t.id AND r.project_id=t.project_id AND r.status='pending') AS awaiting_vote
       FROM sysbuild_tasks t WHERE t.project_id = ?${removals.notRemovedSql('t','work_task')} ORDER BY t.id`, [projectId]
  );
  return tasks.flatMap(task => closingReasons(task).map(kind => ({kind,id:task.id,title:task.title,node_id:task.node_id})));
}

function pendingWorkMessage(items) {
  const reasons={
    unclassified:'未定性',
    pending_confirm:'待需求部门确认',
    unfinished:'本期任务未办完',
    hours_missing:'新增范围尚未报工时',
  };
  return Object.entries(reasons).flatMap(([kind,label])=>{
    const blocked=items.filter(item=>item.kind===kind);
    return blocked.length ? label+'：'+blocked.map(item=>'任务 #'+item.id+' '+item.title).join('、') : [];
  }).join('；');
}

async function scopeAdjustments(q, projectId) {
  return (await projectLedger(q, projectId)).scope;
}

async function originalDemandRoster(q, projectId, versionId) {
  const rows = await q.all(
    `SELECT t.party_id, p.side, p.name, r.status, c.id AS confirmation_id
       FROM sysbuild_confirm_tasks t
       JOIN sysbuild_package_versions v ON v.id = t.object_version_id AND v.package_id = t.object_id AND v.status = 'effective'
       LEFT JOIN sysbuild_parties p ON p.id = t.party_id AND p.project_id = t.project_id
       LEFT JOIN sysbuild_confirm_task_revisions r ON r.id = (
         SELECT id FROM sysbuild_confirm_task_revisions WHERE task_id = t.id ORDER BY rev_no DESC LIMIT 1
       )
       LEFT JOIN sysbuild_confirmations c ON c.task_revision_id = r.id AND c.object_version_id = t.object_version_id AND c.decision = 'confirm'
      WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.object_version_id = ? AND t.purpose = 'package_confirm'
      ORDER BY t.party_id, t.id`,
    [projectId, versionId]
  );
  if (rows.some((row) => row.side === null || (row.side === 'demand' && (row.status !== 'confirmed' || row.confirmation_id === null)))) return [];
  return [...new Map(rows.filter((row) => row.side === 'demand').map((row) => [row.party_id, row])).values()];
}

function onlyFields(value, names) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid('请求体必须是 JSON 对象', 'body');
  for (const field of Object.keys(value)) {
    if (!names.includes(field)) throw invalid('不支持的字段 ' + field, field);
  }
}

function readAttachmentIds(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || value.length > 20) throw invalid('附件编号须为至多 20 项的列表', 'attachment_ids');
  const ids = value.map(rules.parseId);
  if (ids.some((id) => id === null)) throw invalid('附件编号不合法', 'attachment_ids');
  if (new Set(ids).size !== ids.length) throw invalid('附件编号重复', 'attachment_ids');
  return ids;
}

async function attachmentsOf(q, projectId, type, id) {
  const rows = await q.all(
    `SELECT a.id AS attachment_id, a.sha256 FROM sysbuild_attachment_bindings b
       JOIN sysbuild_attachments a ON a.id = b.attachment_id
      WHERE b.owner_type = ? AND b.owner_id = ? AND a.project_id = ? ORDER BY b.id`,
    [type, id, projectId]
  );
  return confirmations.attachmentView(q, rows);
}

function emit(q, user, projectId, objectType, objectId, eventType, payload) {
  return writeEvent(q, { projectId, objectType, objectId, eventType, payload, operatorId: Number(user.id), operatorName: confirmations.operatorNameOf(user) });
}

// ── 任务复核的共用事实（work.js 的读写端、复核提醒收件人、发送前复核同源；FB-1 B2 / B4 / B5 / B7）────────────────────────────────
const REVIEW_EVENT_TYPES = Object.freeze(['work_task_review_submitted', 'work_task_review_approved', 'work_task_review_rejected']);
const REVIEW_TYPE_OF = Object.freeze({ work_task_review_submitted: 'submitted', work_task_review_approved: 'approved', work_task_review_rejected: 'rejected' });
// 任务进入终态（已完成 / 已取消）后，没有结论的复核轮次投影为已关闭：读接口不再显示「待复核」，也不能再复核或提醒（B4）。
function projectReviewStatus(lastType, taskStatus) {
  if (lastType === null) return 'none';
  return lastType === 'submitted' && taskStatus !== 'in_review' ? 'closed' : lastType;
}
// 某任务当前的复核状态（只读最新一轮）：{ status, latest_review_event_id, latest_submission: { event_id, operator_id, operator_name, created_at, attachment_ids } | null }。
//   latest_review_event_id = 最新复核状态事件（提交 / 到位 / 退回，三种都算）的编号，没有任何复核事件为 null——「再提交」绑定它（H2：提交与退回都推进它，退回前准备的旧请求随之失效）；
//   复核决定（到位 / 退回）与复核提醒仍绑定 latest_submission.event_id（具体的那次提交）。
async function latestReviewState(q, projectId, task) {
  const rows = await q.all(
    `SELECT id, event_type, operator_id, operator_name, payload_json, created_at FROM sysbuild_events
      WHERE project_id = ? AND object_type = 'work_task' AND object_id = ? AND event_type IN (${REVIEW_EVENT_TYPES.map(() => '?').join(',')}) ORDER BY id ASC`,
    [projectId, task.id, ...REVIEW_EVENT_TYPES]
  );
  let last = null;
  let lastEventId = null;
  let latestSubmission = null;
  let latestDecision = null;
  for (const row of rows) {
    last = REVIEW_TYPE_OF[row.event_type];
    lastEventId = row.id;
    // 补充方案 F4：最近一次验收结论（通过 / 退回）与作出人；之后再提交即清空。「告知提出人结果」用它区分提出人自己验收通过（不必告知）与 PM 直接标完成。
    latestDecision = last === 'submitted' ? null : { type: last, operator_id: row.operator_id };
    if (last === 'submitted') {
      let payload = null;
      try { payload = JSON.parse(row.payload_json); } catch (_) { payload = null; }
      latestSubmission = {
        event_id: row.id, operator_id: row.operator_id, operator_name: row.operator_name, created_at: row.created_at,
        attachment_ids: payload && Array.isArray(payload.attachment_ids) ? payload.attachment_ids : [],
      };
    }
  }
  return { status: projectReviewStatus(last, task.handle_status), latest_review_event_id: lastEventId, latest_submission: latestSubmission, latest_decision: latestDecision };
}
async function memberSideOf(q, projectId, identity) {
  if (identity.partyId === null || identity.partyId === undefined) return null;
  const party = await q.get('SELECT side FROM sysbuild_parties WHERE id = ? AND project_id = ?', [identity.partyId, projectId]);
  return party ? party.side : null;
}
// work_task_review 动作的 target（读接口 actions.review、写端点、提醒收件人资格同一份）。review = { status, latest_submission: { operator_id } | null }。
function reviewTarget(task, memberSide, review) {
  return {
    taskStatus: task.handle_status, assigneeUserId: task.assignee_user_id, creatorUserId: task.created_by, memberSide,
    submissionOperatorId: review.latest_submission ? review.latest_submission.operator_id : null, reviewStatus: review.status,
  };
}
// 某个用户此刻是否具备复核这条任务的资格（与复核动作同一条 work_task_review）：复核提醒入队时逐个候选人核、发送前再核一次（B5）。
//   user 必须是按库行拼出的对象（id / role），不是请求上的 user——平台管理员标记不会随它走，所以只按「是提出人」判（补充方案 F12：只有提出人验收）。
async function isQualifiedReviewer(q, accessOptions, projectId, task, review, user) {
  const access = await rules.loadProjectAccess(q, projectId, user, accessOptions);
  if (!rules.canViewProject(access)) return false;
  const identity = await rules.completeIdentity(q, access, user);
  const side = await memberSideOf(q, projectId, identity);
  return rules.opAllowed('work_task_review', identity, identity.project, reviewTarget(task, side, review));
}

module.exports = {
  REVIEW_EVENT_TYPES, REVIEW_TYPE_OF, projectReviewStatus, latestReviewState, memberSideOf, reviewTarget, isQualifiedReviewer,
  responsibleUser, developerResponsible, lastInProgressNode, pendingClosingWork, pendingWorkMessage, scopeAdjustments,
  originalDemandRoster, onlyFields, readAttachmentIds, attachmentsOf, emit, invalid, invalidState,
};

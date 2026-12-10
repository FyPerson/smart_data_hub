// routes/sysbuild/notify-core.js — 项目管理（系统建设记录）模块：通知的事务内助手（发送意图登记）与常量（C6b）
//   方案 SSOT = docs/local/系统建设记录/系统建设记录_平台集成_方案_20261107_v1.5.md §9.2（钉钉通知 / 发送意图）、§6.2（sysbuild_send_intents）。
//   派单 = docs/local/系统建设记录/送审准备/C6_C6b_通知待办改期知会_派单_20261107.md §2。
//
// 通知用途、引用、页面链接与手动发送意图登记。业务事务只维护业务事实。
'use strict';
const { makeError } = require('./db');

// Count failed and overdue pending intents from the same predicate in both views.
const PENDING_TIMEOUT_TEXT = '待发送超时';
const intentFailedWhere = "(i.status = 'failed' OR (i.status = 'pending' AND i.created_at <= datetime('now','localtime', ?)))";
// 发送意图的用途（purpose 列无库内 CHECK，由本表校验）
const PURPOSES = Object.freeze({
  CONFIRM_REQUEST: 'confirm_request', // 确认任务修订生成（首修订）→ 必需确认人
  CONFIRM_REISSUE: 'confirm_reissue', // 确认任务改发（含 P174 答复后改发）→ 新的必需确认人
  DECISION_OBJECTED: 'decision_objected', // 修订被决策为有异议 / 不认可 → 项目 PM
  SCHEDULE_NOTICE: 'schedule_notice', // 改期知会 → 需求部门现任负责人
  LEADER_CONFIRMATION_NOTICE: 'leader_confirmation_notice',
  TASK_TRIAGE: 'task_triage_notice',
  TASK_IMPACT_REQUEST: 'task_impact_request',
  TASK_IMPACT_READY: 'task_impact_ready',
  TASK_CONFIRM_REQUEST: 'task_confirm_request',
  TASK_RESULT: 'task_result_notice',
  TASK_CONFIRM_RESULT: 'task_confirm_result_notice', // 事项确认轮次出结论（同意 / 否决）→ 现任 PM（补充方案 F8）
  WORK_TASK_NOTIFY: 'work_task_notify',
  WORK_TASK_REVIEW_NOTIFY: 'work_task_review_notify',
  INITIATION_NOTICE: 'initiation_notice',
});
const PURPOSE_LIST = Object.freeze(Object.values(PURPOSES));
const taskNotificationPurposes = [
  PURPOSES.TASK_TRIAGE, PURPOSES.WORK_TASK_NOTIFY, PURPOSES.TASK_IMPACT_REQUEST, PURPOSES.TASK_IMPACT_READY,
  PURPOSES.TASK_CONFIRM_REQUEST, PURPOSES.WORK_TASK_REVIEW_NOTIFY, PURPOSES.TASK_RESULT, PURPOSES.TASK_CONFIRM_RESULT,
];
const LEADER_CONFIRMATION_SUBJECTS = Object.freeze({ overall: '范围', batch_accept: '验收' });
// 发送意图指向的业务对象类型
const REF_TYPES = Object.freeze({
  REVISION: 'confirm_revision',
  NOTICE: 'notice',
  TASK_CONFIRM_ROUND: 'task_confirm_round',
  WORK_TASK: 'work_task',
  // FB-1c H1：复核提醒绑定「本轮提交事件」——ref_id = work_task_review_submitted 事件编号（不是任务编号）。轮次靠这个编号判，不靠创建时刻比较。
  //   历史上以 work_task + 任务编号写入的复核提醒（旧形态）无法确定对应哪一轮，发送前一律跳过。
  TASK_REVIEW_SUBMISSION: 'task_review_submission',
  PACKAGE_VERSION: 'package_version',
});
const REF_TYPE_LIST = Object.freeze(Object.values(REF_TYPES));

// 同一事项、环节、收件人的旧重复行只留最新一条可补发。旧式复核提醒缺少提交轮次，仍逐条处理并记下跳过原因。
const retryableIntentWhere = `${intentFailedWhere} AND (
  i.purpose NOT IN (${taskNotificationPurposes.map(p => "'" + p + "'").join(',')})
  OR (i.purpose='${PURPOSES.WORK_TASK_REVIEW_NOTIFY}' AND i.ref_type='${REF_TYPES.WORK_TASK}')
  OR NOT EXISTS (
    SELECT 1 FROM sysbuild_send_intents newer
     WHERE newer.project_id=i.project_id AND newer.purpose=i.purpose AND newer.ref_type=i.ref_type
       AND newer.ref_id=i.ref_id AND newer.recipient_user_id=i.recipient_user_id AND newer.id>i.id))`;

// 页面路由供通知链接使用，rev 固定指向确认任务修订号。
const PAGE = '/Sys_Build.html';
const ROUTES = Object.freeze({
  project: (projectId) => `${PAGE}?project=${projectId}`,
  initiation: (projectId, nodeId) => (nodeId ? `${PAGE}?project=${projectId}&tab=plan&node=${nodeId}&card=initiation-basis` : `${PAGE}?project=${projectId}&tab=plan&stage=initiation`),
  confirm: (projectId, revisionId) => `${PAGE}?project=${projectId}&rev=${revisionId}`,
  notice: (projectId, noticeId) => `${PAGE}?project=${projectId}&notice=${noticeId}`,
  task: (projectId, nodeId, taskId, section) => `${PAGE}?project=${projectId}&tab=plan&node=${nodeId}&work_task=${taskId}${section ? '&section=' + encodeURIComponent(section) : ''}`,
  confirmRound: (projectId, nodeId, taskId, roundId) => `${ROUTES.task(projectId, nodeId, taskId, 'confirm')}&round=${roundId}`,
  sendIntents: (projectId) => `${PAGE}?project=${projectId}&view=send-intents`,
});

// 时间常量（集中定义）
const RESEND_PENDING_MINUTES = 5; // 补发：pending 创建超过这么久才算「提交后、发送前进程退出」
const OVERDUE_DAYS = 3; // 待办 overdue：PM 所担任项目内创建超过这么多天仍待确认的修订（P154：「领导多日未处理 → PM」的派生替代，不做自动推送）

const internal = (message) => makeError(500, 'SYSBUILD_INTERNAL', `内部错误：${message}`);

// 只在用户点击发送的事务内创建意图，事务成功后由同一手动接口投递。
async function enqueueSendIntent(q, a) {
  if (!a || !Number.isSafeInteger(a.projectId) || a.projectId <= 0) throw internal('发送意图缺项目编号');
  if (a.manual !== true) throw internal('发送意图须由手动通知入口创建');
  if (!PURPOSE_LIST.includes(a.purpose)) throw internal('发送意图用途未登记');
  if (!REF_TYPE_LIST.includes(a.refType)) throw internal('发送意图引用类型未登记');
  if (!Number.isSafeInteger(a.refId) || a.refId <= 0) throw internal('发送意图缺引用编号');
  if (!Number.isSafeInteger(a.recipientUserId) || a.recipientUserId <= 0) throw internal('发送意图缺收件人');
  const key = [a.projectId, a.purpose, a.refType, a.refId, a.recipientUserId];
  if (taskNotificationPurposes.includes(a.purpose)) {
    // 保留失败尝试与本次重试的共同编号。正在发送由手动接口拦截，同一编号并发投递由 deliverIntent 合并。
    const last = await q.get(
      `SELECT id, status FROM sysbuild_send_intents WHERE project_id=? AND purpose=? AND ref_type=?
        AND ref_id=? AND recipient_user_id=? ORDER BY id DESC LIMIT 1`, key);
    if (last && (last.status === 'failed' || last.status === 'pending')) return last.id;
  }
  const ins = await q.run(
    "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status) VALUES (?, ?, ?, ?, ?, 'dingtalk', 'pending')",
    key
  );
  return ins.lastID;
}

// 成员 memberId 的平台账号编号；成员不存在返回 null。
async function userOfMember(q, memberId) {
  if (memberId === null || memberId === undefined) return null;
  const m = await q.get('SELECT user_id FROM sysbuild_members WHERE id = ?', [memberId]);
  return m && m.user_id !== null && m.user_id !== undefined ? Number(m.user_id) : null;
}

// 项目页和补发页共用失败/超时条件。
async function failedIntentCount(q, projectId) {
  const a = await q.get(`SELECT COUNT(*) AS n FROM sysbuild_send_intents i WHERE i.project_id = ? AND ${retryableIntentWhere}`, [projectId, `-${RESEND_PENDING_MINUTES} minutes`]);
  return a ? Number(a.n) : 0;
}
// 待办 send_failed 类的条目（项目内，按 id 从新到旧）：补发能处理的两种，kind = intent_failed / intent_pending_timeout，条目与 counts 同口径。
// FB-1c H1：对外展示的引用——复核提醒的 ref 是「本轮提交事件」，读侧（意图列表 / 待办失败项）仍按所属任务呈现（ref_type = work_task、ref_id = 任务编号），前端不必认新类型。
//   用法：FROM sysbuild_send_intents i ${DISPLAY_REF_JOIN} …，选 ${DISPLAY_REF_TYPE_SQL} / ${DISPLAY_REF_ID_SQL}。
//   FB-1e L2（306）：关联条件与发送前的事件查找（work-notify.js）一致——同项目、object_type = 'work_task'、event_type = 'work_task_review_submitted'，按事件编号取；
//   关联不上（事件不是提交事件 / 不在本项目——异常引用）时不再把事件编号当任务编号：ref_type 保持原值 task_review_submission、ref_id 为 null（引用失效，前端不给任务跳转）；
//   关联上了才映射成 work_task + 任务编号。
const DISPLAY_REF_JOIN = "LEFT JOIN sysbuild_events rev ON i.ref_type = 'task_review_submission' AND rev.id = i.ref_id AND rev.project_id = i.project_id AND rev.object_type = 'work_task' AND rev.event_type = 'work_task_review_submitted'"
  + " LEFT JOIN sysbuild_task_confirm_rounds rnd ON i.ref_type = 'task_confirm_round' AND rnd.id = i.ref_id AND rnd.project_id = i.project_id";
const DISPLAY_REF_TYPE_SQL = "CASE WHEN i.ref_type = 'task_review_submission' AND rev.object_id IS NOT NULL THEN 'work_task' WHEN i.ref_type = 'task_confirm_round' AND rnd.task_id IS NOT NULL THEN 'work_task' ELSE i.ref_type END";
const DISPLAY_REF_ID_SQL = "CASE WHEN i.ref_type = 'task_review_submission' THEN rev.object_id WHEN i.ref_type = 'task_confirm_round' THEN rnd.task_id ELSE i.ref_id END";
async function failedSendItems(q, projectId) {
  const rows = await q.all(
    `SELECT i.id AS id, i.status AS status, i.purpose AS purpose, ${DISPLAY_REF_TYPE_SQL} AS ref_type, ${DISPLAY_REF_ID_SQL} AS ref_id, i.attempts AS attempts, i.last_error AS last_error, i.updated_at AS updated_at
       FROM sysbuild_send_intents i ${DISPLAY_REF_JOIN} WHERE i.project_id = ? AND ${retryableIntentWhere} ORDER BY i.id DESC`,
    [projectId, `-${RESEND_PENDING_MINUTES} minutes`]
  );
  const items = rows.map((f) => ({
    kind: f.status === 'failed' ? 'intent_failed' : 'intent_pending_timeout', intent_id: f.id, notice_id: null, purpose: f.purpose, ref_type: f.ref_type, ref_id: f.ref_id, attempts: f.attempts,
    last_error: f.status === 'failed' ? f.last_error : PENDING_TIMEOUT_TEXT, updated_at: f.updated_at,
  }));
  return items;
}

module.exports = {
  PURPOSES, PURPOSE_LIST, LEADER_CONFIRMATION_SUBJECTS, REF_TYPES, REF_TYPE_LIST, ROUTES, PAGE,
  RESEND_PENDING_MINUTES, OVERDUE_DAYS, retryableIntentWhere,
  enqueueSendIntent, userOfMember, failedIntentCount, failedSendItems, PENDING_TIMEOUT_TEXT,
  DISPLAY_REF_JOIN, DISPLAY_REF_TYPE_SQL, DISPLAY_REF_ID_SQL,
};

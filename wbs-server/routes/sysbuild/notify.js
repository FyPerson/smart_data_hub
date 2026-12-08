// routes/sysbuild/notify.js — 项目管理（系统建设记录）模块：钉钉通知（事务外发送、结果回写、补发、模块就绪时扫描）与 PM 补发 / 我的待办端点（C6b）
//   方案 SSOT = docs/local/系统建设记录/系统建设记录_平台集成_方案_20261107_v1.5.md §9.1（站内待办）、§9.2（钉钉通知 / 发送意图）、§4.4（改期知会）、§7（GET /my/todo）。
//   派单 = docs/local/系统建设记录/送审准备/C6_C6b_通知待办改期知会_派单_20261107.md §1–§5。
//
// 两个工厂：
//   createNotifier(opts)      发送侧。opts：{ db, logger, dingtalkNotify（utils/dingtalk-notify.js 模块对象或同形替身）, getSystemConfig（key → 解密后的值或 null，server.js 注入 readSystemConfig）, readonlyIds（只读账号集合，发送前复核收件人资格用）, backgroundJobs? }。
//                             · wrapDb(db)：返回包装后的 db——withWriteTxn 给回调的 q 挂上本事务的意图清单（q.sendIntentIds），**事务提交成功后**在事务外（setImmediate）逐条发送；回调抛错 / 回滚不发。其余成员原样透传。
//                             · deliverIntent(id, o)：发送一条意图（读收件人 → 配置 → 钉钉 → 条件更新回写 + 事件）。**发送失败不回滚、不影响任何业务状态**；同一进程内用内存集合标记「发送中」的意图编号，已在发送中的直接跳过（P156）。
//                             · resendProject(projectId, user)：PM 补发（本项目 failed 的全部 + pending 且创建超过 5 分钟的）；scan()：模块就绪时扫描（pending 与 failed 且 attempts < 3），只在后台任务开关为 on 时由 onReady 触发（P157）。
//                             · whenIdle()：当前没有排队 / 在途发送时 resolve（测试等待发送完成的信号，不用固定 sleep）。
//   createNotifyRoutes(ctx)   GET /projects/:id/send-intents（PM）、POST /projects/:id/send-intents/resend（PM）、GET /my/todo。
// 状态机（sysbuild_send_intents.status，条件更新 WHERE 带旧状态，影响行数 0 = 别处已处理，本次不再写）：
//   pending → sent（发送成功，attempts + 1） / failed（发送失败，attempts + 1，last_error 写原因）；
//   failed → sent / failed（补发或扫描重试，attempts + 1）；
//   pending / failed → sent（跳过：引用对象已不需要这条通知——修订已不是待确认、邀请已处理等；attempts 不变，last_error 写「无需发送：原因」）；sent 是终态。
//   外发前复核的顺序（修订批 3）：先按与账号状态无关的条件判永久失格（→ 跳过），全部满足才看可恢复的条件（收件人账号停用 / 项目已终止的邀请与授权 → failed，attempts + 1，账号恢复 / 项目重开后补发 / 扫描能送出）；
//   首次加载意图时复核一次，**每次实际调用钉钉发送前**（取令牌、手机号反查之后，以及令牌刷新后的重试之前）再复核一次，结论不变才发。
//   修订批 4：外发前复核还核**最新账号行**——账号行不在了跳过（收件人账号已不存在）；钉钉号 / 反查用的手机号与解析地址时不同，就按最新账号行重新解析地址并再复核，用最新地址外发（O1）。
//   发送调用 / 刷新令牌 / 手机号反查抛出的异常，系统性判定与渠道返回的错误同一个出口（isSystemicReason：网络类 + 限流 / 无权限，O3）。
// 软成功判定参照 server.js sendCollabDingtalkRaw：errcode 非 0、收件人在 invalid / flowControlled / filtered 名单里、无 processQueryKey 都当失败。
// 安全：last_error / 事件 payload 不含 access_token、appSecret、robotCode、手机号、钉钉号；写入前统一过 scrub。
'use strict';
const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const core = require('./confirm-core');
const materialsCore = require('./materials-core');
const notifyCore = require('./notify-core');
const notifySchedule = require('./notify-schedule');
const reports = require('./report-core');
const { reportRecipientsOf } = require('./report-recipients');
const workNotify = require('./work-notify');

const { PURPOSES, REF_TYPES, ROUTES } = notifyCore;
const SYSTEM_OPERATOR = Object.freeze({ id: 0, display_name: '系统' }); // schema.js 约定②：系统操作人名一律「系统」
const TODO_ITEM_CAP = 50; // GET /my/todo 每类最多返回的条数（counts 仍是全量）
const RESEND_BATCH_CAP = 100; // 一次补发最多处理的条数（其余下次再补，响应带 remaining）
const SCAN_BATCH_CAP = 200;
const INTENT_STATUSES = Object.freeze(['pending', 'sent', 'failed']);

// 消息标题 / 路由文案（集中定义）
const KIND_TITLES = Object.freeze({
  [PURPOSES.CONFIRM_REQUEST]: '待确认',
  [PURPOSES.CONFIRM_REISSUE]: '待确认（已改发给您）',
  [PURPOSES.DECISION_OBJECTED]: '确认被提出异议或不认可',
  [PURPOSES.SCHEDULE_NOTICE]: '改期知会',
  [PURPOSES.LEADER_CONFIRMATION_NOTICE]: '确认发起知悉',
  [PURPOSES.INITIATION_NOTICE]: '立项通知',
  ...workNotify.TITLES,
});
const OWNER_TITLE = '【系统建设记录】有事项需要您处理';
const OWNER_TEXT = '您有一项事项需要处理，请打开平台查看。';
const LINK_LABEL = '打开确认';
// L7：改期知会对负责人是「知会」不是「请您处理」，固定文案与确认类区分（仍不带对象摘要，只给固定文案 + 链接）
const NOTICE_OWNER_TITLE = '【系统建设记录】改期知会';
const NOTICE_OWNER_TEXT = '有一条改期知会，请查看。';
const NOTICE_LINK_LABEL = '打开查看';
// 发送失败里「系统性」的原因（网络 / 钉钉服务端 / 响应不可解析）：补发遇到第一个就中止本批（L4）
const SYSTEMIC_NET_REASONS = Object.freeze(['network', 'server_5xx', 'invalid_response']);
const SYSTEMIC_APP_REASONS = Object.freeze(['rate_limit', 'no_scope']); // errcode 90018 限流、60011 应用未开通权限（LOW-b）
// 修订批 4（codex 28-R2 O3）：「系统性失败」的判定只有这一个出口——渠道返回的错误（judgeChannelResponse）与调用抛出的异常（sendOneInner 各 catch 分支）都用它，
//   不再各写各的（原先抛异常分支只看网络类，限流 / 无权限被抛出时判成非系统性，补发 / 扫描不中止）。
const isSystemicReason = (reason) => SYSTEMIC_NET_REASONS.includes(reason) || SYSTEMIC_APP_REASONS.includes(reason);

const NO_ACCOUNT_STATE = Object.freeze({ ignoreAccountStatus: true }); // 修订批 3：发送前复核先不看账号状态（confirm-core.eligibleSqlOf / notify-schedule.scheduleNoticeObjectorFacts 的 o）
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const invalid = (message, field) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), field ? { field } : {});
const trimText = (v) => (typeof v === 'string' ? v.trim() : '');
function operatorNameOf(user) {
  return (user && (user.display_name || user.username)) || ('user#' + (user && user.id));
}
// 去掉文本里的敏感值（令牌 / 密钥 / 机器人编码），再截断
function scrub(text, secrets) {
  let s = String(text === null || text === undefined ? '' : text);
  for (const v of secrets || []) {
    if (typeof v === 'string' && v.length >= 4) s = s.split(v).join('***');
  }
  return s.length > 200 ? s.slice(0, 200) : s;
}
function normalizeBaseUrl(raw) {
  const v = trimText(raw).replace(/\/+$/, '');
  return /^https?:\/\/[^\s]+$/i.test(v) ? v : '';
}

// 渠道响应判定（修订批 3 / codex N2）：**逐次留痕（channel_results）与最终结果共用这一个函数**，不各写一份——渠道返回后先判定，再把这次的结果追加进留痕。
//   res：sendMarkdownToUser 的返回（可空 = 空响应）；ctx：{ classify, errorText(c)（errcode 分支的脱敏原因文本）, dingUserId }。
//   返回 { ok, reason（留痕里的原因，不带阶段前缀）, failReason（最终结果的 reason，errcode 分支带 send_ 前缀）, error, errcode, systemic, tokenExpired }；
//   判失败的情形：errcode 非 0、机器人编码无效（新版 batchSend 返回 { code, message }）、收件人在 invalid / flowControlled / filtered 名单里、没有消息标识（含空响应）。
function judgeChannelResponse(res, ctx) {
  const bad = (reason, failReason, error, extra) => Object.assign({ ok: false, reason, failReason, error, errcode: null, systemic: false, tokenExpired: false }, extra || {});
  const listHas = (arr) => Array.isArray(arr) && arr.map((v) => String(v).trim()).includes(ctx.dingUserId);
  if (res && res.errcode && res.errcode !== 0) {
    const c = ctx.classify(res);
    const reason = c.reason || 'errcode';
    // LOW-b（修订批 2）：限流（90018）、应用未开通权限（60011）是整个应用 / 凭证层面的问题，换哪个收件人都一样——系统性失败（补发 / 扫描中止本批）
    return bad(reason, `send_${reason}`, ctx.errorText(c), { errcode: res.errcode, systemic: isSystemicReason(c.reason), tokenExpired: c.reason === 'token_expired' });
  }
  // LOW-b：机器人编码无效 / 未启用（新版 batchSend 不返回 errcode，而是 { code, message }）也是应用层面的系统性失败
  if (res && typeof res.code === 'string' && /robot/i.test(`${res.code} ${typeof res.message === 'string' ? res.message : ''}`)) {
    return bad('robot_code_invalid', 'robot_code_invalid', 'send:robot_code_invalid：机器人编码无效或机器人未启用，消息未送达', { systemic: true });
  }
  if (res && listHas(res.invalidStaffIdList)) return bad('user_invalid', 'user_invalid', 'send:user_invalid：收件人的钉钉账号失效或已离职，消息未送达');
  if (res && listHas(res.flowControlledStaffIdList)) return bad('rate_limit', 'rate_limit', 'send:rate_limit：钉钉发送被限流，消息未送达');
  if (res && listHas(res.filteredStaffIdList)) return bad('filtered', 'filtered', 'send:filtered：消息被钉钉规则过滤，未送达');
  if (!res || !res.processQueryKey) return bad('no_query_key', 'no_query_key', 'send:no_query_key：钉钉未返回消息标识，发送状态未确认');
  return { ok: true, reason: 'ok', failReason: null, error: null, errcode: null, systemic: false, tokenExpired: false };
}

// 被有异议 / 不认可的修订是否仍待 PM 处理：它是任务的最新修订（没有改发，由调用方判），且被确认的对象还是「现行」（内容包版本仍待确认）。
//   待办 handle 类（revision_declined）与发送侧复核 decision_objected（describeRef）共用。row：{ object_type, object_id, object_version_id }。
async function declinedStillOpen(q, row) {
  if (row.object_type === 'package_version') {
    const v = await q.get('SELECT status FROM sysbuild_package_versions WHERE id = ?', [row.object_version_id]);
    return !!v && v.status === 'pending';
  }
  return true;
}

// ── 发送侧 ─────────────────────────────────────────────────────────────────────────────────────────────────────
function createNotifier(opts) {
  for (const k of ['db', 'logger', 'dingtalkNotify', 'getSystemConfig', 'readonlyIds']) {
    if (opts[k] === undefined) throw new Error('routes/sysbuild/notify 缺参数: ' + k);
  }
  if (!(Array.isArray(opts.readonlyIds) || opts.readonlyIds instanceof Set)) throw new Error('routes/sysbuild/notify 参数 readonlyIds 必须是数组或 Set');
  for (const f of ['getAccessToken', 'getUserIdByMobile', 'sendMarkdownToUser', 'classifyError']) {
    if (typeof opts.dingtalkNotify[f] !== 'function') throw new Error('routes/sysbuild/notify 参数 dingtalkNotify 缺方法: ' + f);
  }
  if (typeof opts.getSystemConfig !== 'function') throw new Error('routes/sysbuild/notify 参数 getSystemConfig 必须是函数');
  const { db, logger, dingtalkNotify, getSystemConfig } = opts;
  const accessOpts = () => ({ readonlyIds: opts.readonlyIds });
  const backgroundJobs = opts.backgroundJobs === true;
  // 修订批 2（M1 / M3）：扫描每批条数、补发单次上限可注入（用例里设小值造出「积压超过一批」）；缺省取常量
  const scanBatchCap = Number.isSafeInteger(opts.scanBatchCap) && opts.scanBatchCap > 0 ? opts.scanBatchCap : SCAN_BATCH_CAP;
  const resendBatchCap = Number.isSafeInteger(opts.resendBatchCap) && opts.resendBatchCap > 0 ? opts.resendBatchCap : RESEND_BATCH_CAP;
  const inFlight = {}; // 意图编号 → true：同一进程内正在发送的意图（防重，P156）
  let active = 0; // 已排队 / 在途的发送工作数（dispatch 批次、就绪扫描，以及直接调用的 deliverIntent / resendProject / scan，L1）
  const idleWaiters = [];
  let readyScanned = false;

  function settleIdle() {
    if (active > 0) return;
    while (idleWaiters.length > 0) idleWaiters.shift()();
  }
  function whenIdle() {
    return new Promise((resolve) => {
      if (active === 0) resolve(); else idleWaiters.push(resolve);
    });
  }
  // L1（修订批 2）：统一跟踪在途的发送工作——deliverIntent / resendProject / scan 被直接调用（补发端点、测试、运维脚本）也计入，whenIdle 等到它们结束。
  async function track(fn) {
    active += 1;
    try {
      return await fn();
    } finally {
      active -= 1;
      settleIdle();
    }
  }
  const escapeMd = typeof dingtalkNotify.escapeMarkdown === 'function' ? dingtalkNotify.escapeMarkdown : (s) => String(s === null || s === undefined ? '' : s);

  // 配置：凭证三项 + platform_base_url。读取失败 / 缺失一律按 null，由发送流程判「配置缺失」。
  async function readConfig() {
    const out = {};
    for (const [k, key] of [['appKey', 'dingtalk_app_key'], ['appSecret', 'dingtalk_app_secret'], ['robotCode', 'dingtalk_robot_code'], ['baseUrl', 'platform_base_url']]) {
      let v = null;
      try { v = await getSystemConfig(key); } catch (e) { v = null; logger.warn(`[sysbuild] 通知读取配置 ${key} 失败: ${scrub(e && e.message)}`); }
      out[k] = typeof v === 'string' ? v : null;
    }
    return out;
  }

  // 收件人是否「本项目某需求部门的现任负责人」（需求方负责人只给固定文案 + 链接，不带对象摘要，§9.2）
  async function isDemandOwnerUser(q, projectId, userId) {
    const r = await q.get(
      `SELECT a.id AS id FROM sysbuild_appointments a
         JOIN sysbuild_members m ON m.id = a.member_id JOIN sysbuild_parties p ON p.id = a.party_id
        WHERE a.status = 'active' AND p.project_id = ? AND p.side = 'demand' AND m.user_id = ? AND ${rules.MEMBER_ACTIVE_SQL} LIMIT 1`,
      [projectId, userId]
    );
    return !!r;
  }
  async function revisionSummary(q, rev) {
    if (rev.object_type === 'package_version') {
      const v = await q.get('SELECT p.type AS type, v.version_no AS version_no FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE v.id = ?', [rev.object_version_id]);
      return v ? `${rules.PACKAGE_TYPE_LABELS[v.type] || v.type}内容包第 ${v.version_no} 版待确认` : '内容包待确认';
    }
    return '有一项确认任务待处理';
  }
  // 意图引用的业务对象：返回 { skip（无需发送的原因，空 = 要发）, summary, route }。
  //   修订批 1（K1）：**发送前复核收件人此刻仍然有资格收这条通知**（首次发送、补发、就绪扫描都走这里）——意图是业务事务里按「当时」的人写下的，
  //   之后成员被移出、PM 更换、代表人更换、账号停用都会让「当时的收件人」不再适用，这时不外发（跳过：status sent、attempts 不变、last_error「无需发送：…」）。
  //   各用途的复核口径：确认类 = 与站内「待我确认」同一个函数（confirm-core.confirmAvailabilityBlock）+ 必需确认人就是收件人 + 修订仍待确认且是该任务最新修订；
  //   decision_objected = 收件人仍是项目现任 PM + 该修订仍是任务最新修订且异议 / 不认可仍待处理（declinedStillOpen）；schedule_notice = 接收人成员未移出、账号与收件人一致、仍是该参与方现任负责人；
  //   通用 = 账号存在且 active（loadIntentData）。邀请 / 授权仍按被引用对象的状态判。user：收件人账号行（可空，空时由 sendOne 报 no_user）。
  //   修订批 3（预筛 MED-B）：本函数**一律不把账号状态并进判定**（NO_ACCOUNT_STATE：确认类的资格复核、改期知会的「现任负责人」都传 ignoreAccountStatus），先按永久失格条件判跳过；
  //   账号停用是可恢复的，由 loadIntentData 在「没有任何永久失格」之后才记 failed（user_disabled）。返回 { skip（永久失格，无需发送）| fail: { reason, error }（可恢复，记 failed）| 要发 }。
  async function describeLeaderConfirmation(q, intent) {
    const pid = intent.project_id;
    const route = ROUTES.project(pid);
    const skip = (reason) => ({ skip: reason, summary: '', route });
    if (intent.ref_type !== REF_TYPES.REVISION) return skip('确认发起知悉的引用对象不符');
    const submitted = await q.get(
      `SELECT t.party_id, t.object_version_id, t.object_id, p.type, v.status, pr.status AS project_status
         FROM sysbuild_confirm_task_revisions r
         JOIN sysbuild_confirm_tasks t ON t.id = r.task_id
         JOIN sysbuild_package_versions v ON v.id = t.object_version_id AND v.package_id = t.object_id
         JOIN sysbuild_packages p ON p.id = v.package_id AND p.project_id = t.project_id
         JOIN sysbuild_projects pr ON pr.id = p.project_id
         JOIN sysbuild_parties d ON d.id = t.party_id AND d.project_id = p.project_id AND d.side = 'demand'
         JOIN sysbuild_delegations a ON a.id = r.basis_delegation_id AND a.party_id = d.id AND a.member_id = r.required_member_id
         JOIN sysbuild_members m ON m.id = r.required_member_id AND m.project_id = p.project_id AND m.party_id = d.id
        WHERE r.id = ? AND t.project_id = ? AND t.object_type = 'package_version' AND t.purpose = 'package_confirm'
          AND r.rev_no = 1 AND r.basis_appointment_id IS NULL AND m.user_id <> ?`,
      [intent.ref_id, pid, intent.recipient_user_id]
    );
    if (!submitted || !Object.hasOwn(notifyCore.LEADER_CONFIRMATION_SUBJECTS, submitted.type)) return skip('确认发起知悉的提交对象不符');
    if (submitted.status !== 'pending' && submitted.status !== 'effective') return skip('本次确认提交已失效');
    // 意图引用首修订。改发后仍用它核对来源，提交有效性则看本版本的最新修订。
    if (submitted.status === 'pending') {
      if (submitted.project_status === 'terminated') return skip('项目已终止，本次确认提交已失效');
      const invalid = await q.get(
        `SELECT 1 AS invalid FROM sysbuild_confirm_tasks t
          WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.purpose = 'package_confirm'
            AND t.object_id = ? AND t.object_version_id = ?
            AND COALESCE((SELECT r.status FROM sysbuild_confirm_task_revisions r WHERE r.task_id = t.id ORDER BY r.rev_no DESC LIMIT 1), 'invalid') = 'invalid'
          LIMIT 1`,
        [pid, submitted.object_id, submitted.object_version_id]
      );
      if (invalid) return skip('本次确认提交已有失效任务');
    }
    const leader = await core.currentDemandLeaderUser(q, pid, submitted.party_id);
    if (leader !== Number(intent.recipient_user_id)) return skip('收件人已不是该部门现任领导');
    const subject = notifyCore.LEADER_CONFIRMATION_SUBJECTS[submitted.type];
    return { skip: '', summary: `项目有一项${subject}确认已发起，由需求部门负责人确认，供知悉`, route };
  }

  async function describeInitiationNotice(q, intent) {
    const pid = intent.project_id;
    const node = await q.get("SELECT id FROM sysbuild_nodes WHERE project_id = ? AND batch_id IS NULL AND template_key = 'p_initiation' LIMIT 1", [pid]);
    const route = ROUTES.initiation(pid, node ? node.id : null);
    const skip = (reason) => ({ skip: reason, summary: '', route });
    if (intent.ref_type !== REF_TYPES.PACKAGE_VERSION) return skip('立项通知的引用对象不符');
    const ver = await q.get(
      `SELECT v.id, v.status, v.snapshot_json, pr.status AS project_status
         FROM sysbuild_package_versions v
         JOIN sysbuild_packages p ON p.id = v.package_id AND p.project_id = ? AND p.type = 'initiation'
         JOIN sysbuild_projects pr ON pr.id = p.project_id
        WHERE v.id = ?`,
      [pid, intent.ref_id]
    );
    if (!ver) return skip('立项确认版本已不存在');
    if (ver.status !== 'pending' && ver.status !== 'effective') return skip('该立项通知对应的版本已失效');
    if (ver.project_status === 'terminated') return skip('项目已终止，不再需要立项通知');
    // FB-1 B10（297 H1）：通知宣称「已登记书面立项依据」，所指就是这一版立项包冻结的依据——它引用的立项依据版本里至少要有一个仍合格（附件未删除 / 未遮蔽 / 未缺失），
    //   否则不发（覆盖意图入库之后附件才被遮蔽 / 删除、以及后台补发的情况）。
    //   FB-1c M3（304）：核验出错分两类——① 业务判定（核验函数自己抛的 invalid / internal：快照引用的材料不存在、附件与冻结清单不一致等，带 status）= 依据确认不可用，记跳过；
    //   ② 其余异常（数据库读取等临时故障，没有 status）不吞：原样抛出，deliverIntent 外层记「处理异常」（outcome error），意图仍是 pending / failed，不标 sent / 跳过，补发 / 扫描能再试；两类都不外发。
    let basisOk = false;
    try {
      basisOk = (await materialsCore.initiationBasisOfSnapshot(q, pid, ver.snapshot_json)).qualifiedIds.length > 0;
    } catch (e) {
      if (!e || !Number.isInteger(e.status)) throw e;
      return skip('该立项通知对应版本的立项依据无法核验');
    }
    if (!basisOk) return skip('该立项通知对应版本引用的立项依据已失效');
    const member = await q.get(
      `SELECT m.id FROM sysbuild_members m WHERE m.project_id = ? AND m.user_id = ? AND ${rules.MEMBER_ACTIVE_SQL} LIMIT 1`,
      [pid, intent.recipient_user_id]
    );
    if (!member) return skip('收件人已不是本项目成员');
    return { skip: '', summary: '项目已完成立项依据登记，现同步知会您（无需上平台确认，点击可查阅立项依据）。', route };
  }

  async function describeRef(q, intent, user) {
    if (intent.purpose === PURPOSES.LEADER_CONFIRMATION_NOTICE) return describeLeaderConfirmation(q, intent);
    if (intent.purpose === PURPOSES.INITIATION_NOTICE) return describeInitiationNotice(q, intent);
    if (workNotify.isWorkPurpose(intent.purpose)) return workNotify.describe(q, intent, user, opts.readonlyIds);
    const pid = intent.project_id;
    if (intent.ref_type === REF_TYPES.REVISION) {
      const rev = await q.get(
        `SELECT r.id AS id, r.status AS status, r.rev_no AS rev_no, r.required_member_id AS required_member_id, r.basis_appointment_id AS basis_appointment_id, r.basis_delegation_id AS basis_delegation_id,
                m.user_id AS required_user_id, t.project_id AS project_id, t.object_type AS object_type, t.object_id AS object_id, t.object_version_id AS object_version_id, t.purpose AS purpose,
                (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = r.task_id) AS latest_rev_no
           FROM sysbuild_confirm_task_revisions r JOIN sysbuild_confirm_tasks t ON t.id = r.task_id LEFT JOIN sysbuild_members m ON m.id = r.required_member_id WHERE r.id = ?`,
        [intent.ref_id]
      );
      if (!rev) return { skip: '修订已不存在', summary: '', route: ROUTES.project(pid) };
      const skipWith = (why) => ({ skip: why, summary: '', route: ROUTES.confirm(pid, rev.id) });
      if (intent.purpose === PURPOSES.CONFIRM_REQUEST || intent.purpose === PURPOSES.CONFIRM_REISSUE) {
        if (rev.status !== 'pending') return skipWith('修订已不是待确认');
        if (rev.rev_no !== rev.latest_rev_no) return skipWith('修订已被改发（不是该任务的最新修订）');
        if (rev.required_user_id === null || rev.required_user_id === undefined || Number(rev.required_user_id) !== Number(intent.recipient_user_id)) return skipWith('收件人已不是该修订的必需确认人');
        if (user) {
          const block = await core.confirmAvailabilityBlock(q, rev, user, accessOpts(), {}, NO_ACCOUNT_STATE);
          if (block !== null) return skipWith(`收件人此刻不能作出确认：${block}`);
        }
      } else if (intent.purpose === PURPOSES.DECISION_OBJECTED) {
        const proj = await q.get('SELECT pm_user_id FROM sysbuild_projects WHERE id = ?', [pid]);
        if (!proj || proj.pm_user_id === null || proj.pm_user_id === undefined || Number(proj.pm_user_id) !== Number(intent.recipient_user_id)) return skipWith('收件人已不是本项目现任项目经理');
        if (rev.rev_no !== rev.latest_rev_no) return skipWith('该确认已改发（不是该任务的最新修订）');
        if (!(await declinedStillOpen(q, rev))) return skipWith('该确认的异议 / 不认可已处理（已改发或已出新版本）');
      }
      const base = await revisionSummary(q, rev);
      return { skip: '', summary: intent.purpose === PURPOSES.DECISION_OBJECTED ? `有确认被提出异议或不认可：${base}` : base, route: ROUTES.confirm(pid, rev.id) };
    }
    if (intent.ref_type === REF_TYPES.NOTICE) {
      const n = await q.get('SELECT id, kind, recipient_member_id FROM sysbuild_notices WHERE id = ?', [intent.ref_id]);
      if (!n) return { skip: '知会已不存在', summary: '', route: ROUTES.project(pid) };
      if (intent.purpose === PURPOSES.SCHEDULE_NOTICE) {
        // K1：改期知会只发给「此刻仍是该参与方现任负责人」的接收人本人（读 notify-schedule.scheduleNoticeObjectorFacts：函数名是知会异议时代的旧名，C6 起只剩接收人「仍是现任负责人」这份事实）
        const skipWith = (why) => ({ skip: why, summary: '', route: ROUTES.notice(pid, n.id) });
        const mem = await q.get('SELECT removed_at, joined_at FROM sysbuild_members WHERE id = ?', [n.recipient_member_id]);
        if (!mem || mem.removed_at !== null || mem.joined_at === null) return skipWith('接收人已不是本项目成员');
        const facts = await notifySchedule.scheduleNoticeObjectorFacts(q, n, NO_ACCOUNT_STATE);
        if (facts.recipientUserId === null || facts.recipientUserId !== Number(intent.recipient_user_id)) return skipWith('接收人账号与知会不符');
        if (!facts.stillOwner) return skipWith('接收人已不是该参与方的现任负责人');
      }
      return { skip: '', summary: '正式上线里程碑的计划日期推后，请查看改期知会', route: ROUTES.notice(pid, n.id) };
    }
    return { skip: '该通知对象已停用', summary: '', route: ROUTES.project(pid) };
  }
  async function loadIntentData(q, id) {
    const intent = await q.get('SELECT id, project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, created_at FROM sysbuild_send_intents WHERE id = ?', [id]);
    if (!intent) return null;
    const user = await q.get('SELECT id, role, status, phone, dingtalk_user_id FROM users WHERE id = ?', [intent.recipient_user_id]);
    const project = await q.get('SELECT id, system_name FROM sysbuild_projects WHERE id = ?', [intent.project_id]);
    // K1 通用：收件人账号已停用（status 不是 active）→ 不外发。P186（修订批 2）：账号停用是可恢复的条件，记 failed（可被补发 / 扫描在账号恢复后重试），不记「无需发送」终态。
    //   修订批 3（预筛 MED-B）：先按与账号状态无关的条件复核（describeRef，永久失格 → skip），全部满足、**只是**账号停用才记 failed：
    //   否则「停用 + 已移出 / 已确认 / 已改发 / 前任 PM / 知会接收人移出」会被记成可恢复的失败，账号一恢复就外发过期通知（探针 probe_disabled_combo X1–X5）。
    // 账号停用且仍具备其他接收资格时记可恢复失败，账号恢复后可补发。
    const disabled = !!user && user.status !== 'active';
    const ref = notifyCore.PURPOSE_LIST.includes(intent.purpose) ? await describeRef(q, intent, user || null) : { skip: '该通知用途已停用', summary: '', route: ROUTES.project(intent.project_id) };
    let failWith = null;
    if (!ref.skip) {
      if (disabled) failWith = { reason: 'user_disabled', error: '收件人账号已停用，暂时无法发送（账号恢复后补发 / 扫描会再试）' };
    }
    return {
      intent, user: user || null, systemName: project ? project.system_name : '',
      failWith, skip: ref.skip || '', summary: ref.summary, route: ref.route,
      ownerRecipient: await isDemandOwnerUser(q, intent.project_id, intent.recipient_user_id),
    };
  }

  // 消息：markdown 标题 + 一句摘要 + 「打开确认」链接（platform_base_url + 页面路由）；收件人是需求部门负责人时只给固定文案 + 链接（§9.2）。
  function buildMessage(data, baseUrl) {
    const link = `${baseUrl}${data.route}`;
    if (data.intent.purpose === PURPOSES.INITIATION_NOTICE) {
      const title = `【系统建设记录】${KIND_TITLES[data.intent.purpose]}`;
      return { title, text: `### ${title}\n\n**项目**：${escapeMd(data.systemName)}\n\n${escapeMd(data.summary)}\n\n[查看立项依据](${link})`, link };
    }
    if (data.intent.purpose === PURPOSES.LEADER_CONFIRMATION_NOTICE) {
      const title = `【系统建设记录】${KIND_TITLES[data.intent.purpose]}`;
      return { title, text: `### ${title}\n\n${escapeMd(data.summary)}\n\n[查看项目](${link})`, link };
    }
    if (workNotify.isWorkPurpose(data.intent.purpose)) {
      const title = `【系统建设记录】${KIND_TITLES[data.intent.purpose]}`;
      const isTask = data.intent.purpose === PURPOSES.WORK_TASK_NOTIFY || data.intent.purpose === PURPOSES.WORK_TASK_REVIEW_NOTIFY;
      const includeProject = isTask || data.intent.purpose === PURPOSES.OPINION_TRIAGE;
      const projectLine = includeProject ? `**项目**：${escapeMd(data.systemName)}\n\n` : '';
      const actionLabel = isTask ? '查看任务' : '查看意见';
      return { title, text: `### ${title}\n\n${projectLine}${escapeMd(data.summary)}\n\n[${actionLabel}](${link})`, link };
    }
    if (data.ownerRecipient && data.intent.purpose === PURPOSES.SCHEDULE_NOTICE) {
      // L7：改期知会的收件人是需求部门现任负责人，只给固定文案 + 链接；用知会口吻，与「有事项需要您处理」的确认类固定文案区分
      return { title: NOTICE_OWNER_TITLE, text: `### ${NOTICE_OWNER_TITLE}\n\n${NOTICE_OWNER_TEXT}\n\n[${NOTICE_LINK_LABEL}](${link})`, link };
    }
    if (data.ownerRecipient) {
      return { title: OWNER_TITLE, text: `### ${OWNER_TITLE}\n\n${OWNER_TEXT}\n\n[${LINK_LABEL}](${link})`, link };
    }
    const title = `【系统建设记录】${KIND_TITLES[data.intent.purpose] || '通知'}`;
    return { title, text: `### ${title}\n\n**项目**：${escapeMd(data.systemName)}\n\n${escapeMd(data.summary)}\n\n[${LINK_LABEL}](${link})`, link };
  }

  const fail = (reason, error, extra) => Object.assign({ outcome: 'failed', reason, error }, extra || {});
  // 复核结论（首次加载与外发前复核共用）：永久失格 → 跳过（status sent、attempts 不变）；可恢复（账号停用 / 项目已终止的邀请与授权）→ failed；都不是 → null（可以发）。顺序即优先级：永久失格盖过可恢复。
  const verdictOf = (data) => {
    if (data.skip) return { outcome: 'skipped', reason: data.skip };
    if (data.failWith) return fail(data.failWith.reason, data.failWith.error);
    return null;
  };
  // 发送一条（不抛错；失败以返回值表达）。凭证 / 令牌只在这个函数的局部变量里。
  async function sendOne(data) {
    const trail = [];
    const r = await sendOneInner(data, trail);
    r.channelResults = trail; // M4：本次 deliverIntent 内每次实际渠道调用的脱敏结果（attempts 口径：一次 deliverIntent 计 1 次，子尝试只记在这里）
    return r;
  }
  async function sendOneInner(data, trail) {
    const cfg = await readConfig();
    if (!cfg.appKey || !cfg.appSecret || !cfg.robotCode) return fail('no_config', '钉钉配置缺失（凭证未填写）', { systemic: true });
    const secrets = [cfg.appKey, cfg.appSecret, cfg.robotCode];
    const classify = (x) => {
      try { return dingtalkNotify.classifyError(x) || {}; } catch (e) { return {}; }
    };
    const why = (stage, c, e) => `${stage}:${c.reason || 'error'}${c.errcode !== undefined ? ` errcode=${c.errcode}` : ''}${c.hint ? `：${c.hint}` : (e && e.message ? `：${e.message}` : '')}`;
    if (!data.user) return fail('no_user', '收件人账号不存在');
    let token;
    try {
      token = await dingtalkNotify.getAccessToken(cfg.appKey, cfg.appSecret);
    } catch (e) {
      const c = classify(e);
      return fail(`gettoken_${c.reason || 'error'}`, scrub(why('gettoken', c, e), secrets), { errcode: c.errcode, systemic: true }); // L4：取令牌失败 = 凭证 / 网络问题，换哪个收件人都一样
    }
    secrets.push(token);
    // O1（修订批 4 / codex 28-R2）：收件人的钉钉地址 = 账号上的钉钉号，缺失时按手机号反查。解析地址所依据的输入（addrKeyOf：有钉钉号看钉钉号，没有看手机号）记下来，
    //   外发前复核时与最新账号行比较，变了就重新解析（resolveAddress）。返回 { dingUserId } 或失败结果（带 outcome）。只在内存里用，不回写 users 表（P155：sysbuild 是独立连接，不跨模块写平台表）。
    const addrKeyOf = (u) => {
      const d = trimText(u && u.dingtalk_user_id);
      return d ? `d:${d}` : `p:${trimText(u && u.phone)}`;
    };
    const resolveAddress = async (u, tok) => {
      const direct = trimText(u.dingtalk_user_id);
      if (direct) return { dingUserId: direct };
      const phone = trimText(u.phone);
      if (!phone) return fail('no_dingtalk_id', '收件人没有钉钉号，也没有手机号可反查');
      let looked;
      try {
        looked = trimText(await dingtalkNotify.getUserIdByMobile(tok, phone));
      } catch (e) {
        const c = classify(e);
        return fail(`get_by_mobile_${c.reason || 'error'}`, scrub(why('get_by_mobile', c, e), secrets.concat([phone])), { errcode: c.errcode, systemic: isSystemicReason(c.reason) });
      }
      if (!looked) return fail('no_dingtalk_id', '手机号反查没有得到钉钉号');
      return { dingUserId: looked };
    };
    let usedAddrKey = addrKeyOf(data.user);
    const addr0 = await resolveAddress(data.user, token);
    if (addr0.outcome) return addr0;
    let dingUserId = addr0.dingUserId;
    const baseUrl = normalizeBaseUrl(cfg.baseUrl);
    if (baseUrl === '') logger.warn(`[sysbuild] 发送意图 #${data.intent.id}：platform_base_url 缺失或不合法，链接退化为相对路径（不算发送失败）`);
    // N3（修订批 3 / codex N3）：取令牌、手机号反查都可能耗时，收件人资格可能在这期间变化——**每次实际调用钉钉发送前**（这里，以及令牌刷新后的重试之前）按同一套顺序重新复核一次：
    //   与账号状态无关的条件先判（永久失格 → 跳过），都满足、只是账号停用 / 项目已终止 → failed；复核结果用来重算消息（「需求部门负责人只给链接」的限制随当时的身份变化）。
    let cur = data;
    const recheck = async () => {
      const fresh = await db.withRead((q) => loadIntentData(q, data.intent.id));
      if (!fresh) return { outcome: 'skipped', reason: '意图已不存在' };
      if (fresh.intent.status !== data.intent.status) return { outcome: 'skipped', reason: '意图状态已被其他处理改变' }; // 条件更新随后会判 conflict，不会覆盖别处的结果
      // O1（修订批 4）：账号行在取令牌 / 反查期间被删除 → 不外发（永久失格，跳过）。放在判定之前：没有账号行，后面按账号做的复核都做不全。
      if (!fresh.user) return { outcome: 'skipped', reason: '收件人账号已不存在' };
      const v = verdictOf(fresh);
      if (v) return v;
      cur = Object.assign({}, data, { user: fresh.user, summary: fresh.summary, route: fresh.route, ownerRecipient: fresh.ownerRecipient, systemName: fresh.systemName });
      return null;
    };
    // O1：复核之后再核最新账号行上的钉钉地址——解析地址所依据的输入（钉钉号 / 反查用的手机号）与此刻的账号行不一致，就按最新账号行重新解析（取令牌 / 刷新令牌 / 反查期间账号被更正的情形），
    //   然后**再复核一次**（重新解析本身也要时间）；重新解析失败按现有失败路径返回，不外发。地址一直在变（有界重复 3 轮仍不稳定）→ failed（可恢复），不外发。tok：重新解析时反查手机号用的令牌。
    const settle = async (tok) => {
      for (let round = 0; round < 3; round += 1) {
        const v = await recheck();
        if (v) return v;
        const key = addrKeyOf(cur.user);
        if (key === usedAddrKey) return null;
        const re = await resolveAddress(cur.user, tok);
        if (re.outcome) return re;
        dingUserId = re.dingUserId;
        usedAddrKey = key;
      }
      return fail('recipient_changing', '收件人的钉钉账号信息在发送前持续变化，本次未发送（稍后补发 / 扫描会再试）');
    };
    const verdict1 = await settle(token);
    if (verdict1) return verdict1;
    let msg = buildMessage(cur, baseUrl);
    let res;
    const attempt = async (useToken) => dingtalkNotify.sendMarkdownToUser(useToken, cfg.robotCode, [dingUserId], msg.title, msg.text);
    // N2：渠道响应判定（模块级 judgeChannelResponse）——逐次留痕与最终结果共用
    const judge = (x) => judgeChannelResponse(x, { classify, errorText: (c) => scrub(why('send', c, null), secrets.concat([dingUserId])), dingUserId });
    // M4（修订批 2）：每次实际的渠道调用（首次发送、令牌失效后的刷新令牌与重发）各留一条脱敏结果，由 sendOne 的包装带回、recordResult 写进事件的 response.channel_results。
    //   修订批 3（N2）：渠道返回后**先判定再追加**该次结果（软失败名单、机器人错误、空响应都记 failed，与最终结果一致）；调用抛错的另走 noteThrown。
    const noteJudged = (stage, x, j) => {
      trail.push({ stage, outcome: j.ok ? 'ok' : 'failed', reason: j.reason, errcode: j.errcode, process_query_key: j.ok ? scrub(String(x.processQueryKey), secrets) : null });
    };
    const noteThrown = (stage, err) => {
      const c = classify(err);
      trail.push({ stage, outcome: 'failed', reason: c.reason || 'error', errcode: c.errcode === undefined ? null : c.errcode, process_query_key: null });
    };
    try {
      res = await attempt(token);
    } catch (e) {
      noteThrown('send', e);
      const c = classify(e);
      return fail(`send_${c.reason || 'error'}`, scrub(why('send', c, e), secrets.concat([dingUserId])), { errcode: c.errcode, systemic: isSystemicReason(c.reason) });
    }
    let j = judge(res);
    noteJudged('send', res, j);
    if (!j.ok && j.tokenExpired) {
      // 令牌失效：清缓存取新令牌重发一次（对齐平台 sendCollabDingtalkRaw）
      let fresh;
      try {
        if (typeof dingtalkNotify.clearCachedToken === 'function') dingtalkNotify.clearCachedToken();
        fresh = await dingtalkNotify.getAccessToken(cfg.appKey, cfg.appSecret);
      } catch (e) {
        noteThrown('refresh_token', e);
        const c2 = classify(e);
        return fail(`retry_${c2.reason || 'error'}`, scrub(why('retry', c2, e), secrets.concat([dingUserId])), { errcode: c2.errcode, systemic: isSystemicReason(c2.reason) });
      }
      secrets.push(fresh);
      const verdict2 = await settle(fresh); // N3：刷新令牌期间收件人可能被移出 / 停用——重试前再复核，不发第二次；O1：期间钉钉号被更正的，重试发到最新地址
      if (verdict2) return verdict2;
      msg = buildMessage(cur, baseUrl);
      try {
        res = await attempt(fresh);
      } catch (e) {
        noteThrown('retry', e);
        const c2 = classify(e);
        return fail(`retry_${c2.reason || 'error'}`, scrub(why('retry', c2, e), secrets.concat([dingUserId])), { errcode: c2.errcode, systemic: isSystemicReason(c2.reason) });
      }
      j = judge(res);
      noteJudged('retry', res, j);
    }
    if (!j.ok) return fail(j.failReason, j.error, { errcode: j.errcode, systemic: j.systemic });
    // K3：成功时带回渠道返回的消息标识（processQueryKey），由 recordResult 写进事件 response 与 notice_attempts.response_code
    return { outcome: 'sent', reason: 'ok', error: null, link: msg.link, queryKey: scrub(String(res.processQueryKey), secrets) };
  }

  // 记结果：条件更新（WHERE 带旧状态）+ 一条 send_intent_attempted 事件（渠道返回摘要）+ 改期知会另记 sysbuild_notice_attempts。返回对外结果。
  async function recordResult(data, r, o) {
    const intent = data.intent;
    const op = (o && o.operator) || SYSTEM_OPERATOR;
    return db.withWriteTxn(async (q) => {
      let up;
      let toStatus;
      let attemptsAfter = intent.attempts;
      let lastError;
      // FB-1c L1（304）：attempts 的口径 = 意图处理次数——每次走到「发送成功 / 发送失败」结果加 1，包括收件人账号停用记 failed 的那次（它没有真正调用钉钉，但仍是一次被处理的尝试，按此口径接受）；
      //   「无需发送」的跳过不改 attempts，也不清零此前已发生的次数。读侧汇总（work.js summarizeIntents）按同一口径统计，last_attempt_at 只在确有尝试时给出。
      if (r.outcome === 'sent') {
        toStatus = 'sent'; attemptsAfter = intent.attempts + 1; lastError = null;
        up = await q.run("UPDATE sysbuild_send_intents SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = ?", [toStatus, lastError, intent.id, intent.status]);
      } else if (r.outcome === 'failed') {
        toStatus = 'failed'; attemptsAfter = intent.attempts + 1; lastError = r.error;
        up = await q.run("UPDATE sysbuild_send_intents SET status = ?, attempts = attempts + 1, last_error = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = ?", [toStatus, lastError, intent.id, intent.status]);
      } else {
        toStatus = 'sent'; lastError = `无需发送：${r.reason}`;
        up = await q.run("UPDATE sysbuild_send_intents SET status = ?, last_error = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = ?", [toStatus, lastError, intent.id, intent.status]);
      }
      if (up.changes === 0) return { id: intent.id, outcome: 'conflict' };
      await writeEvent(q, {
        projectId: intent.project_id, objectType: 'send_intent', objectId: intent.id, eventType: 'send_intent_attempted',
        payload: {
          intent_id: intent.id, purpose: intent.purpose, ref_type: intent.ref_type, ref_id: intent.ref_id, recipient_user_id: intent.recipient_user_id, channel: intent.channel,
          outcome: r.outcome, from_status: intent.status, to_status: toStatus, attempts_after: attemptsAfter, via: (o && o.via) || 'auto',
          response: r.outcome === 'skipped' ? Object.assign({ skipped: r.reason }, Array.isArray(r.channelResults) && r.channelResults.length > 0 ? { channel_results: r.channelResults } : {}) : { reason: r.reason, errcode: r.errcode === undefined ? null : r.errcode, error: lastError, process_query_key: r.outcome === 'sent' && r.queryKey ? r.queryKey : null, channel_results: Array.isArray(r.channelResults) ? r.channelResults : [] },
        },
        operatorId: Number(op.id), operatorName: operatorNameOf(op),
      });
      if (intent.purpose === PURPOSES.SCHEDULE_NOTICE && r.outcome !== 'skipped') {
        await q.run("INSERT INTO sysbuild_notice_attempts (notice_id, channel, result, response_code) VALUES (?, 'dingtalk', ?, ?)", [intent.ref_id, r.outcome, r.outcome === 'sent' ? (r.queryKey || 'ok') : scrub(r.reason)]); // K3：成功记渠道返回的 processQueryKey，取不到写 'ok'
      }
      return { id: intent.id, outcome: r.outcome, reason: r.reason, attempts: attemptsAfter, systemic: r.systemic === true };
    });
  }

  // 发送一条意图。o：{ operator?, via? }。绝不抛错（异常也以 outcome = 'error' 返回并写日志）。
  function deliverIntent(id, o) {
    return track(async () => {
      if (inFlight[id] === true) return { id, outcome: 'in_flight' };
      inFlight[id] = true;
      try {
        const data = await db.withRead((q) => loadIntentData(q, id));
        if (!data) return { id, outcome: 'gone' };
        if (data.intent.status === 'sent') return { id, outcome: 'already_sent' };
        const r = verdictOf(data) || await sendOne(data);
        return await recordResult(data, r, o);
      } catch (e) {
        logger.error(`[sysbuild] 发送意图 #${id} 处理异常: ${scrub(e && e.message)}`);
        return { id, outcome: 'error', message: scrub(e && e.message) };
      } finally {
        delete inFlight[id];
      }
    });
  }
  // 事务提交后在事务外发送本事务写下的意图：不阻塞响应（setImmediate），一条一条发。
  function dispatch(ids) {
    if (!Array.isArray(ids) || ids.length === 0) return;
    active += 1;
    setImmediate(async () => {
      try {
        for (const id of ids) await deliverIntent(id, { via: 'auto' });
      } catch (e) {
        logger.error(`[sysbuild] 通知派发异常: ${scrub(e && e.message)}`);
      } finally {
        active -= 1;
        settleIdle();
      }
    });
  }
  // 包装 db：withWriteTxn 的回调 q 上挂本事务的意图清单；回调正常返回、事务提交成功之后才派发。
  function wrapDb(inner) {
    return Object.assign({}, inner, {
      withWriteTxn: async (fn) => {
        const ids = [];
        const out = await inner.withWriteTxn((q) => { q.sendIntentIds = ids; return fn(q); });
        dispatch(ids.slice());
        return out;
      },
    });
  }

  const tally = (results) => {
    const t = { total: results.length, sent: 0, failed: 0, skipped: 0, other: 0 };
    for (const r of results) {
      if (r.outcome === 'sent') t.sent += 1;
      else if (r.outcome === 'failed') t.failed += 1;
      else if (r.outcome === 'skipped') t.skipped += 1;
      else t.other += 1;
    }
    return t;
  };
  // PM 补发：本项目 status = failed 的全部，以及 pending 且创建超过 5 分钟的（覆盖「提交后、发送前进程退出」）。
  function resendProject(projectId, user) {
    return track(async () => {
      // M3（修订批 2）：同一读快照里取候选条数（rows）与候选总数（total），remaining = 总数 - 本次已处理；中止时同样按总数算（不再用 rows.length 低报）
      const snap = await db.withRead(async (q) => {
        const where = `project_id = ? AND (status = 'failed' OR (status = 'pending' AND created_at <= datetime('now','localtime', ?)))`;
        const args = [projectId, `-${notifyCore.RESEND_PENDING_MINUTES} minutes`];
        // N1（修订批 3 / codex N1）：候选按「最近尝试时间升序」取——从未尝试的（attempts = 0）最先，其余按 updated_at（每次尝试都会刷新）从旧到新，刚失败的自然排后；
        //   updated_at 只到秒，同一秒内的再按 attempts 少的在前、最后按 id。这样上限小于候选数、前几条又持续因个人原因失败时，尾部有效意图也会在后续几次补发里轮到（不再永远卡在前 N 条）。remaining 口径不变。
        const rows = await q.all(`SELECT id FROM sysbuild_send_intents WHERE ${where} ORDER BY (attempts > 0), updated_at, attempts, id LIMIT ?`, args.concat([resendBatchCap]));
        const tot = await q.get(`SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE ${where}`, args);
        return { rows, total: tot ? Number(tot.n) : rows.length };
      });
      const results = [];
      // L4：遇到第一个「系统性」失败（取令牌 / 配置缺失 / 网络类 / 限流 / 应用无权限 / 机器人编码无效）就中止本批——后面的收件人会遇到同样的问题，继续发只会白白多记一轮失败和 attempts；剩余的计入 remaining，下次补发再处理。
      let aborted = null;
      for (const r of snap.rows) {
        const x = await deliverIntent(r.id, { operator: user, via: 'resend' });
        results.push(x);
        if (x.outcome === 'failed' && x.systemic === true) { aborted = { intent_id: x.id, reason: x.reason }; break; }
      }
      const counts = tally(results);
      counts.remaining = snap.total - results.length;
      return { counts, results, aborted };
    });
  }
  // 模块就绪时扫描：pending 与 failed 且 attempts < 3 的意图（所有项目）。返回各条结果计数。
  //   M1（修订批 2）：按 id 游标分批（每批 ≤ scanBatchCap），直到本轮候选处理完；批间 setImmediate 让出事件循环；游标只前进，所以本轮内失败的意图不会被重复重试（下一轮扫描 / 补发再处理）。
  //   修订批 3（预筛 LOW-1）：与补发同一规则——遇到第一个系统性失败（取令牌 / 配置缺失 / 网络类 / 限流 / 应用无权限 / 机器人编码无效）就停止本轮，返回 aborted；后面的收件人会遇到同样的问题，继续扫只会白白多记一轮失败和 attempts（下一轮扫描 / PM 补发再处理）。
  function scan() {
    return track(async () => {
      const results = [];
      let cursor = 0;
      let aborted = null;
      for (;;) {
        const rows = await db.withRead((q) => q.all(
          "SELECT id FROM sysbuild_send_intents WHERE id > ? AND (status = 'pending' OR (status = 'failed' AND attempts < ?)) ORDER BY id LIMIT ?",
          [cursor, notifyCore.SCAN_MAX_ATTEMPTS, scanBatchCap]
        ));
        if (rows.length === 0) break;
        for (const r of rows) {
          const x = await deliverIntent(r.id, { via: 'scan' });
          results.push(x);
          if (x.outcome === 'failed' && x.systemic === true) { aborted = { intent_id: x.id, reason: x.reason }; break; }
        }
        if (aborted !== null) break;
        cursor = rows[rows.length - 1].id;
        if (rows.length < scanBatchCap) break;
        await new Promise((resolve) => setImmediate(resolve));
      }
      return Object.assign(tally(results), { results, aborted });
    });
  }
  // 模块就绪（initSchema 成功）后调用一次：后台任务开关为 on 才扫描；隔离实例默认 off，不扫（P157）。
  function onReady() {
    if (!backgroundJobs || readyScanned) return false;
    readyScanned = true;
    active += 1;
    setImmediate(async () => {
      try {
        const done = await scan();
        if (done.aborted) logger.warn(`[sysbuild] 就绪扫描发送意图遇到系统性失败，本轮中止（意图 #${done.aborted.intent_id}：${scrub(done.aborted.reason)}）`);
      } catch (e) { logger.error(`[sysbuild] 就绪扫描发送意图失败: ${scrub(e && e.message)}`); } finally { active -= 1; settleIdle(); }
    });
    return true;
  }

  function formatLocalTimestamp(ms) {
    const dt = new Date(ms);
    const pad = (n) => String(n).padStart(2, '0');
    return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`;
  }
  function parseLocalSentMs(value) {
    if (typeof value !== 'string' || !value.trim()) return NaN;
    const text = value.trim();
    if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text)) return Date.parse(text.replace(' ', 'T') + '+08:00');
    if (/T.*(?:Z|[+-]\d{2}:\d{2})$/.test(text)) return Date.parse(text);
    return NaN;
  }
  function beyondReadWindow(sentAt, nowMs) {
    if (typeof dingtalkNotify.isBeyondReadWindow === 'function') return dingtalkNotify.isBeyondReadWindow(sentAt, nowMs);
    const sentMs = parseLocalSentMs(sentAt);
    return Number.isFinite(sentMs) && nowMs - sentMs >= 7 * 86400000;
  }
  function classifyRead(readResult, recipientDingUid, sentAt, nowMs) {
    if (typeof dingtalkNotify.classifyReadStatus === 'function') {
      return dingtalkNotify.classifyReadStatus(readResult, recipientDingUid, sentAt, nowMs);
    }
    const uid = String(recipientDingUid == null ? '' : recipientDingUid).trim();
    const details = Array.isArray(readResult && readResult.readDetails) ? readResult.readDetails : [];
    const matches = details.filter((item) => uid && item && String(item.userId).trim() === uid);
    const read = matches.find((item) => item.readStatus === 'READ');
    if (read) return { state: 'read', readTimestamp: read.readTimestamp ?? null };
    if (matches.some((item) => item.readStatus === 'UNREAD')) return { state: 'unread' };
    const onlyIds = details.length === 0 && !Array.isArray(readResult && readResult.raw && readResult.raw.messageReadInfoList);
    if (uid && onlyIds && Array.isArray(readResult && readResult.readUserIds) && readResult.readUserIds.some((id) => String(id).trim() === uid)) {
      return { state: 'read', readTimestamp: null };
    }
    return { state: 'unqueryable', reason: beyondReadWindow(sentAt, nowMs) ? 'expired' : 'not_listed' };
  }

  // 查询一组发送意图的钉钉已读状态（已固化直接返回；7天超窗直接答 expired；查到 READ 写 send_intent_read_confirmed 事件持久化，零 DDL）。
  async function queryIntentsReadStatus(intentIds, operator) {
    const out = Object.create(null);
    if (!Array.isArray(intentIds) || intentIds.length === 0) return out;
    const nowMs = Date.now();
    const op = operator || SYSTEM_OPERATOR;
    const loaded = [];
    await db.withRead(async (q) => {
      for (const rawId of intentIds) {
        const id = Number(rawId);
        if (!Number.isSafeInteger(id) || id <= 0) continue;
        const intent = await q.get('SELECT id, project_id, recipient_user_id, status, last_error, updated_at FROM sysbuild_send_intents WHERE id = ?', [id]);
        if (!intent) continue;
        const readEv = await q.get(
          "SELECT payload_json, created_at FROM sysbuild_events WHERE project_id = ? AND object_type = 'send_intent' AND object_id = ? AND event_type = 'send_intent_read_confirmed' ORDER BY id DESC LIMIT 1",
          [intent.project_id, id]
        );
        if (readEv) {
          // B16（297 M5）：read_at 只放渠道给的阅读时间，渠道没给就是 null；系统查证时刻另放 verified_at（旧事件没有该字段时取事件落库时刻）。
          let readAt = null;
          let verifiedAt = readEv.created_at || null;
          try {
            const p = JSON.parse(readEv.payload_json || '{}');
            if (p && p.read_at) readAt = p.read_at;
            if (p && p.verified_at) verifiedAt = p.verified_at;
          } catch (_) {}
          out[id] = { intent_id: id, read: true, read_status: 'read', read_at: readAt, verified_at: verifiedAt, cached: true, unqueryable_reason: null };
          continue;
        }
        const skipped = intent.status === 'sent' && typeof intent.last_error === 'string' && intent.last_error.startsWith('无需发送：');
        if (intent.status !== 'sent' || skipped) {
          out[id] = { intent_id: id, read: false, read_status: intent.status === 'failed' ? 'failed' : 'not_sent', read_at: null, cached: false, unqueryable_reason: null };
          continue;
        }
        const attempts = await q.all(
          "SELECT payload_json, created_at FROM sysbuild_events WHERE project_id = ? AND object_type = 'send_intent' AND object_id = ? AND event_type = 'send_intent_attempted' ORDER BY id DESC",
          [intent.project_id, id]
        );
        let queryKey = null;
        let sentAt = intent.updated_at || null;
        for (const ev of attempts) {
          try {
            const p = JSON.parse(ev.payload_json || '{}');
            if (p && p.outcome === 'sent' && p.response && p.response.process_query_key) {
              queryKey = String(p.response.process_query_key);
              sentAt = ev.created_at || sentAt;
              break;
            }
          } catch (_) {}
        }
        if (!queryKey) {
          out[id] = { intent_id: id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'no_message_key' };
          continue;
        }
        if (beyondReadWindow(sentAt, nowMs)) {
          out[id] = { intent_id: id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'expired' };
          continue;
        }
        const user = await q.get('SELECT id, phone, dingtalk_user_id FROM users WHERE id = ?', [intent.recipient_user_id]);
        loaded.push({ intent, user: user || null, queryKey, sentAt });
      }
    });
    if (loaded.length === 0) return out;
    if (typeof dingtalkNotify.getReadStatus !== 'function') {
      for (const item of loaded) out[item.intent.id] = { intent_id: item.intent.id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'unsupported' };
      return out;
    }
    const cfg = await readConfig();
    if (!cfg.appKey || !cfg.appSecret || !cfg.robotCode) {
      for (const item of loaded) out[item.intent.id] = { intent_id: item.intent.id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'no_config' };
      return out;
    }
    const secrets = [cfg.appKey, cfg.appSecret, cfg.robotCode];
    let token;
    try {
      token = await dingtalkNotify.getAccessToken(cfg.appKey, cfg.appSecret);
      secrets.push(token);
    } catch (e) {
      logger.warn(`[sysbuild] 查询已读获取钉钉令牌失败: ${scrub(e && e.message, secrets)}`);
      for (const item of loaded) out[item.intent.id] = { intent_id: item.intent.id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'token_error' };
      return out;
    }
    const classifyErr = (x) => { try { return dingtalkNotify.classifyError(x) || {}; } catch (_) { return {}; } };
    const callWithRefresh = async (fn) => {
      try {
        const res = await fn(token);
        const rawErr = res && res.raw && res.raw.errcode ? res.raw : (res && res.errcode ? res : null);
        if (rawErr && rawErr.errcode !== 0 && classifyErr(rawErr).reason === 'token_expired') {
          if (typeof dingtalkNotify.clearCachedToken === 'function') dingtalkNotify.clearCachedToken();
          token = await dingtalkNotify.getAccessToken(cfg.appKey, cfg.appSecret);
          secrets.push(token);
          return fn(token);
        }
        return res;
      } catch (e) {
        if (classifyErr(e).reason === 'token_expired') {
          if (typeof dingtalkNotify.clearCachedToken === 'function') dingtalkNotify.clearCachedToken();
          token = await dingtalkNotify.getAccessToken(cfg.appKey, cfg.appSecret);
          secrets.push(token);
          return fn(token);
        }
        throw e;
      }
    };
    const newlyRead = [];
    for (const item of loaded) {
      const id = item.intent.id;
      let dingUid = trimText(item.user && item.user.dingtalk_user_id);
      if (!dingUid) {
        const phone = trimText(item.user && item.user.phone);
        if (phone) {
          try {
            dingUid = trimText(await callWithRefresh((tok) => dingtalkNotify.getUserIdByMobile(tok, phone)));
          } catch (e) {
            logger.warn(`[sysbuild] 查询已读反查钉钉号失败 #${id}: ${scrub(e && e.message, secrets.concat([phone]))}`);
          }
        }
      }
      if (!dingUid) {
        out[id] = { intent_id: id, read: false, read_status: 'recipient_unresolved', read_at: null, cached: false, unqueryable_reason: 'no_dingtalk_id' };
        continue;
      }
      let readResult;
      try {
        readResult = await callWithRefresh((tok) => dingtalkNotify.getReadStatus(tok, cfg.robotCode, item.queryKey));
      } catch (e) {
        logger.warn(`[sysbuild] 查询已读接口失败 #${id}: ${scrub(e && e.message, secrets)}`);
        out[id] = { intent_id: id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'query_error' };
        continue;
      }
      if (readResult && readResult.raw && readResult.raw.errcode && readResult.raw.errcode !== 0) {
        out[id] = { intent_id: id, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'dingtalk_error' };
        continue;
      }
      const cls = classifyRead(readResult, dingUid, item.sentAt, nowMs);
      if (cls.state === 'read') {
        // B16：渠道没给阅读时间（readTimestamp 缺失 / 不是正数）时 read_at 留空，不拿查询时刻冒充；查证时刻单独记 verified_at。
        const ts = Number(cls.readTimestamp) || 0;
        const readAt = ts > 1e9 ? formatLocalTimestamp(ts > 1e12 ? ts : ts * 1000) : null;
        const verifiedAt = formatLocalTimestamp(nowMs);
        newlyRead.push({ intent: item.intent, readAt, verifiedAt, queryKey: scrub(item.queryKey, secrets) });
        out[id] = { intent_id: id, read: true, read_status: 'read', read_at: readAt, verified_at: verifiedAt, cached: false, unqueryable_reason: null };
      } else {
        out[id] = { intent_id: id, read: false, read_status: cls.state, read_at: null, cached: false, unqueryable_reason: cls.reason || null };
      }
    }
    if (newlyRead.length > 0) {
      await db.withWriteTxn(async (q) => {
        for (const rec of newlyRead) {
          const exists = await q.get(
            "SELECT id FROM sysbuild_events WHERE project_id = ? AND object_type = 'send_intent' AND object_id = ? AND event_type = 'send_intent_read_confirmed' LIMIT 1",
            [rec.intent.project_id, rec.intent.id]
          );
          if (exists) continue;
          await writeEvent(q, {
            projectId: rec.intent.project_id,
            objectType: 'send_intent',
            objectId: rec.intent.id,
            eventType: 'send_intent_read_confirmed',
            payload: { intent_id: rec.intent.id, recipient_user_id: rec.intent.recipient_user_id, read_at: rec.readAt, verified_at: rec.verifiedAt, process_query_key: rec.queryKey },
            operatorId: Number(op.id),
            operatorName: operatorNameOf(op),
          });
        }
      });
    }
    return out;
  }

  return { wrapDb, dispatch, deliverIntent, resendProject, scan, onReady, whenIdle, queryIntentsReadStatus, _internals: { buildMessage, normalizeBaseUrl, scrub, inFlightCount: () => Object.keys(inFlight).length } };
}

// ── 端点：PM 补发 / 发送意图列表 / 我的待办 ─────────────────────────────────────────────────────────────────────
function createNotifyRoutes(ctx) {
  for (const k of ['db', 'logger', 'notifier', 'myConfirmationItems']) {
    if (ctx[k] === undefined) throw new Error('routes/sysbuild/notify 缺参数: ' + k);
  }
  if (!(Array.isArray(ctx.readonlyIds) || ctx.readonlyIds instanceof Set)) throw new Error('routes/sysbuild/notify 参数 readonlyIds 必须是数组或 Set');
  if (!(Array.isArray(ctx.writeRoles) || ctx.writeRoles instanceof Set)) throw new Error('routes/sysbuild/notify 参数 writeRoles 必须是数组或 Set');
  const { db, logger, notifier } = ctx;
  const router = express.Router();
  const accessOpts = () => ({ readonlyIds: ctx.readonlyIds, writeRoles: ctx.writeRoles });

  function sendError(res, err) {
    if (res.headersSent) return;
    const isBiz = !!(err && typeof err.status === 'number' && typeof err.code === 'string' && err.code.startsWith('SYSBUILD_'));
    if (isBiz && err.status < 500) {
      const body = { code: err.code, message: err.message };
      if (err.field) body.field = err.field;
      return res.status(err.status).json(body);
    }
    const cause = err && (err.cause || err);
    logger.error(`[sysbuild] 通知 / 待办接口内部错误: ${(cause && cause.message) || String(err)}`);
    if (isBiz) return res.status(err.status).json({ code: err.code, message: err.message });
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const handle = (fn) => (req, res) => { Promise.resolve().then(() => fn(req, res)).catch((e) => sendError(res, e)); };
  const parseJsonBody = (req, res, next) => express.json({ limit: '16kb' })(req, res, (err) => (
    err ? sendError(res, invalid('请求体不是合法的 JSON')) : next()
  ));
  function bodyOf(req) {
    const b = req.body;
    if (b === undefined || b === null) return {};
    if (typeof b !== 'object' || Array.isArray(b)) throw invalid('请求体必须是 JSON 对象', 'body');
    return b;
  }
  // 项目可见（非成员 404）→ 本人是 PM 或平台管理员、且非只读账号（否则 403；其余 admin 要接管成为 PM 后才行）。补发 / 列表不核项目状态：补发不改业务，四种项目状态都可。
  async function loadPmAccess(q, pid, user) {
    const access = await rules.loadProjectAccess(q, pid, user, accessOpts());
    rules.assertVisible(access);
    if (!rules.canActAsPm(access)) throw makeError(403, 'SYSBUILD_FORBIDDEN', '没有权限执行该操作');
    return access;
  }

  // ── GET /sysbuild/projects/:id/send-intents?status=：本项目的发送意图（PM；不含手机号 / 钉钉号等敏感字段）──
  router.get('/sysbuild/projects/:id/send-intents', handle(async (req, res) => {
    const pid = rules.parseId(req.params.id);
    if (!pid) throw invalid('项目编号不合法', 'id');
    const qs = req.query || {};
    let status = null;
    if (qs.status !== undefined && qs.status !== '') {
      if (typeof qs.status !== 'string' || !INTENT_STATUSES.includes(qs.status)) throw invalid(`status 必须是 ${INTENT_STATUSES.join(' / ')} 之一`, 'status');
      status = qs.status;
    }
    const out = await db.withRead(async (q) => {
      await loadPmAccess(q, pid, req.user);
      const rows = await q.all(
        `SELECT i.id AS id, i.purpose AS purpose, ${notifyCore.DISPLAY_REF_TYPE_SQL} AS ref_type, ${notifyCore.DISPLAY_REF_ID_SQL} AS ref_id,
                CASE WHEN i.ref_type IN ('work_task', 'task_review_submission') THEN wt.node_id ELSE NULL END AS ref_node_id,
                i.recipient_user_id AS recipient_user_id, COALESCE(u.display_name, u.username) AS recipient_name,
                i.channel AS channel, i.status AS status, i.attempts AS attempts, i.last_error AS last_error, i.created_at AS created_at, i.updated_at AS updated_at
           FROM sysbuild_send_intents i
           LEFT JOIN users u ON u.id = i.recipient_user_id
           ${notifyCore.DISPLAY_REF_JOIN}
           LEFT JOIN sysbuild_tasks wt ON i.ref_type IN ('work_task', 'task_review_submission') AND wt.id = ${notifyCore.DISPLAY_REF_ID_SQL} AND wt.project_id = i.project_id
          WHERE i.project_id = ? AND (? IS NULL OR i.status = ?) ORDER BY i.id DESC`,
        [pid, status, status]
      );
      return { project_id: pid, items: rows, failed_count: await notifyCore.failedIntentCount(q, pid), actions: { resend: true } };
    });
    res.json(out);
  }));

  // ── POST /sysbuild/projects/:id/send-intents/resend：PM 补发（失败的 + 创建超过 5 分钟仍 pending 的）──
  router.post('/sysbuild/projects/:id/send-intents/resend', parseJsonBody, handle(async (req, res) => {
    const pid = rules.parseId(req.params.id);
    if (!pid) throw invalid('项目编号不合法', 'id');
    for (const k of Object.keys(bodyOf(req))) throw invalid(`不支持的字段 ${k}`, k);
    const user = req.user;
    await db.withRead((q) => loadPmAccess(q, pid, user));
    const done = await notifier.resendProject(pid, user);
    await db.withWriteTxn((q) => writeEvent(q, {
      projectId: pid, objectType: 'project', objectId: pid, eventType: 'send_intents_resent', payload: { counts: done.counts, intent_ids: done.results.map((r) => r.id), aborted: done.aborted },
      operatorId: Number(user.id), operatorName: operatorNameOf(user),
    }));
    res.json({ project_id: pid, counts: done.counts, aborted: done.aborted, results: done.results.map((r) => ({ id: r.id, outcome: r.outcome, reason: r.reason === undefined ? null : r.reason })) });
  }));

  // ── GET /sysbuild/my/todo：我的待办（全部从现有数据派生，不建通知表，§9.1）──────────────────────────────────
  //   返回 { counts, items }，items 是 { 类别: [...] }（每类最多 TODO_ITEM_CAP 条，counts 是全量）。类别与数据源：
  //   confirm = myConfirmationItems（与 GET /my/confirmations 同源，计数即顶部角标）；handle（PM 所担任项目）= 被有异议 / 不认可且 PM 尚未改发或出新版本的修订；
  //   send_failed（PM）= 补发能处理的发送失败（失败的意图 / 待发送超时的 pending）；overdue（PM，P154）= 所担任项目内创建超过 OVERDUE_DAYS 天仍待确认的修订；
  //   report_due / report_overdue = 进度汇报应交 / 逾期。已终止 / 已结项的项目：confirm 照「待我确认」现有过滤（C4a / C5 P81 口径）；其余类别不按项目状态过滤。读接口不写浏览记录。
  //   declinedStillOpen 在本文件顶部（模块级），发送侧复核 decision_objected 也调它。
  async function todoFor(q, user, uncapped = false) {
    const uid = Number(user.id);
    // FB-1 B35（302 H2）：每类被截掉的条数按项目汇总（omitted_by_project[类别][项目编号] = 被截掉的条数），前端据此判断「本项目是否还有没显示的待办」，不必猜 counts 与 items 的差；
    //   truncated[类别] = 该类是否有被截掉的条目；cap 回显每类上限。uncapped（角标 / 全量用）时三者恒为空。
    const truncated = {};
    const omittedByProject = {};
    const cap = (arr, k) => {
      if (uncapped || arr.length <= TODO_ITEM_CAP) return arr;
      truncated[k] = true;
      omittedByProject[k] = {};
      for (const it of arr.slice(TODO_ITEM_CAP)) {
        const pid = it && it.project_id !== undefined && it.project_id !== null ? String(it.project_id) : 'none';
        omittedByProject[k][pid] = (omittedByProject[k][pid] || 0) + 1;
      }
      return arr.slice(0, TODO_ITEM_CAP);
    };
    const items = { confirm: [], handle: [], send_failed: [], overdue: [] };
    const counts = { confirm: 0, handle: 0, send_failed: 0, overdue: 0 };

    const confirms = await ctx.myConfirmationItems(q, user);
    counts.confirm = confirms.length;
    items.confirm = cap(confirms, 'confirm');

    // 我所担任 PM 的项目（含各状态）；非只读限制只作用于写，这里是读
    //   项目按编号从新到旧（每类超过 50 条时，截断保留较新项目的条目；counts 仍是全量）
    const pmProjects = await q.all('SELECT id, system_name, status FROM sysbuild_projects WHERE pm_user_id = ? ORDER BY id DESC', [uid]);
    const handle = [];
    const sendFailed = [];
    const overdue = [];
    for (const p of pmProjects) {
      const declined = await q.all(
        `SELECT r.id AS revision_id, r.status AS status, r.updated_at AS decided_at, t.id AS task_id, t.object_type AS object_type, t.object_id AS object_id, t.object_version_id AS object_version_id, t.purpose AS purpose
           FROM sysbuild_confirm_task_revisions r JOIN sysbuild_confirm_tasks t ON t.id = r.task_id
          WHERE t.project_id = ? AND r.status IN ('objected', 'rejected')
            AND r.rev_no = (SELECT MAX(r2.rev_no) FROM sysbuild_confirm_task_revisions r2 WHERE r2.task_id = t.id)
          ORDER BY r.id`,
        [p.id]
      );
      for (const d of declined) {
        if (!(await declinedStillOpen(q, d))) continue;
        handle.push({
          kind: 'revision_declined', project_id: p.id, system_name: p.system_name, task_id: d.task_id, revision_id: d.revision_id, status: d.status,
          purpose: d.purpose, object_type: d.object_type, object_id: d.object_id, decided_at: d.decided_at,
        });
      }
      // send_failed：失败的发送意图 + 待发送超时的 pending（L3），补发能处理的；口径与项目视图的 notify.send_failed 同一份（notify-core.failedSendItems / failedIntentCount）。
      for (const f of await notifyCore.failedSendItems(q, p.id)) sendFailed.push(Object.assign({ project_id: p.id, system_name: p.system_name }, f));
      const late = await q.all(
        `SELECT r.id AS revision_id, r.created_at AS created_at, t.id AS task_id, t.purpose AS purpose, t.object_type AS object_type, t.object_id AS object_id
           FROM sysbuild_confirm_task_revisions r JOIN sysbuild_confirm_tasks t ON t.id = r.task_id
          WHERE t.project_id = ? AND r.status = 'pending' AND r.created_at <= datetime('now','localtime', ?) ORDER BY r.id`,
        [p.id, `-${notifyCore.OVERDUE_DAYS} days`]
      );
      for (const l of late) overdue.push({ project_id: p.id, system_name: p.system_name, task_id: l.task_id, revision_id: l.revision_id, purpose: l.purpose, object_type: l.object_type, object_id: l.object_id, created_at: l.created_at });
    }
    counts.handle = handle.length; items.handle = cap(handle, 'handle');
    counts.send_failed = sendFailed.length; items.send_failed = cap(sendFailed, 'send_failed');
    counts.overdue = overdue.length; items.overdue = cap(overdue, 'overdue');

    // 可见项目（项目可见 = PM 或已加入未移出的成员）：下面进度汇报应交 / 逾期的循环用
    const visible = await q.all(
      `SELECT p.id AS id, p.system_name AS system_name, p.pm_user_id AS pm_user_id FROM sysbuild_projects p
        WHERE p.pm_user_id = ? OR EXISTS (SELECT 1 FROM sysbuild_members m WHERE m.project_id = p.id AND m.user_id = ? AND ${rules.MEMBER_ACTIVE_SQL}) ORDER BY p.id DESC`,
      [uid, uid]
    );
    const reportDue = [];
    const reportOverdue = [];
    const today = reports.todayOf(ctx.todayProvider);
    for (const p of visible) {
      const isPm = Number(p.pm_user_id) === uid;
      const recipients = await reportRecipientsOf(q, p.id);
      if (isPm || recipients.due.includes(uid)) {
        const batches = await q.all('SELECT id FROM sysbuild_batches WHERE project_id = ? ORDER BY id', [p.id]);
        for (const batch of batches) {
          const node = await reports.developmentNodeOf(q, batch.id);
          if (!node) continue;
          const due = await reports.dueDatesOf(q, node, reports.addDays(today, 2), () => today);
          for (const item of due) {
            if (item.submitted) continue;
            const base = { project_id: p.id, system_name: p.system_name, node_id: node.id, node_name: node.name, ...item, message: `${node.name}：${item.due_on} 应交进度汇报` };
            if (recipients.due.includes(uid)) reportDue.push({ ...base, kind: 'report_due' });
            if (isPm && item.overdue) reportOverdue.push({ ...base, kind: 'report_overdue' });
          }
        }
      }
    }
    counts.report_due = reportDue.length; items.report_due = cap(reportDue, 'report_due');
    counts.report_overdue = reportOverdue.length; items.report_overdue = cap(reportOverdue, 'report_overdue');
    const workItems = await workNotify.myWork(q, user, accessOpts());
    for (const [kind, rows] of Object.entries(workItems)) {
      counts[kind] = rows.length;
      items[kind] = cap(rows, kind);
    }
    counts.badge = counts.confirm;
    // FB-1c L3（304）：item_cap 表示「本次实际应用的每类上限」——全量模式（uncapped）没有截断，回 null，与上面「全量时三项截断元数据为空」一致；
    //   调用方若需要接口默认上限，取导出的 TODO_ITEM_CAP（不让全量调用方把一个没应用的数字当成返回上限）。
    return { counts, items, item_cap: uncapped ? null : TODO_ITEM_CAP, truncated, omitted_by_project: omittedByProject };
  }
  router.get('/sysbuild/my/todo', handle(async (req, res) => {
    res.json(await db.withRead((q) => todoFor(q, req.user)));
  }));

  return { router, todoFor };
}

module.exports = { createNotifier, createNotifyRoutes, TODO_ITEM_CAP, RESEND_BATCH_CAP, scrub, normalizeBaseUrl };

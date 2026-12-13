'use strict';

const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const actors = require('./task-actors');
const flow = require('./task-transitions');
const decisions = require('./task-decisions');
const { requireRevision } = flow;
const { operatorNameOf } = require('./confirm-core');
const { readId, readText } = require('./membership-people');
const { effectiveOverallVersionId } = require('./packages');
const work = require('./work-core');
const notifyCore = require('./notify-core');
const removals = require('./removals');
const intentSkip = require('./intent-skip');
const { taskRemovalBlocker } = require('./task-facts');
const taskRounds = require('./task-rounds');
const { registerTaskConfirm } = require('./task-confirm-api');
const { registerTaskSummary } = require('./task-summary');
const { handoffBy, registerItemNotify, notices: itemNotices, ROUND_KINDS: itemRoundKinds, lastRound: itemLastRound, recipientsFor: itemRecipientsFor, intentFloor: itemIntentFloor } = require('./item-notify');

const TITLE_MAX = 100;
const BODY_MAX = 4000;
const REASON_MAX = 500;
const REVIEW_TEXT_MAX = 1000;
const REVIEW_TEXT_MIN = 5;
const TEST_ENV_URL_MAX = 500;
const TEST_ENV_GUIDE_MAX = 300;
const TEST_ENV_NOTE_MAX = 500;
const TEST_ENV_DATA_STATUSES = Object.freeze(['desensitized', 'synthetic', 'pending_desensitize']);
const SCREENSHOT_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
const has = (body, field) => Object.hasOwn(body, field);
const { invalid, invalidState } = work;

function hoursOf(value) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 100000) throw invalid('工时须为 0 至 100000 的数字', 'work_hours');
  return value;
}

function optionalReason(body, field, label, max = REASON_MAX) {
  const value = body[field];
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return null;
  return readText(value, field, label, max);
}

function readTestEnvUrl(value) {
  const url = readText(value, 'url', '测试环境地址', TEST_ENV_URL_MAX);
  if (!/^https?:\/\/\S+$/i.test(url)) throw invalid('测试环境地址须以 http:// 或 https:// 开头，且不能包含空格', 'url');
  // B6（298 M6）：地址会原样写进留痕与页面链接，不允许带控制字符，也不允许夹带「用户名:密码@」（URL userinfo）。
  if (/[\u0000-\u001F\u007F]/.test(url)) throw invalid('测试环境地址不能包含控制字符', 'url'); // eslint-disable-line no-control-regex
  let parsed = null;
  try { parsed = new URL(url); } catch (_) { parsed = null; }
  if (!parsed || (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || !parsed.hostname) {
    throw invalid('请输入有效的测试环境地址（http:// 或 https://）', 'url');
  }
  const authority = url.slice(url.indexOf('//') + 2).split(/[/?#]/)[0];
  if (parsed.username || parsed.password || authority.includes('@')) {
    throw invalid('测试环境地址不能带用户名或密码，账号请写在「测试账号获取方式」里', 'url');
  }
  // 规范化会把中文主机名 / 路径编码成 punycode / %XX，变长；上限要按存下去的这个值再核一次（FB-1b B6）。
  if (Array.from(parsed.href).length > TEST_ENV_URL_MAX) throw invalid(`测试环境地址规范化后超过 ${TEST_ENV_URL_MAX} 字，请缩短`, 'url');
  return parsed.href; // 存规范化后的地址（new URL 的结果），不存原串
}

function readTestEnvInput(body) {
  work.onlyFields(body, ['url', 'data_status', 'account_guide', 'note']);
  const url = readTestEnvUrl(body.url);
  const dataStatus = has(body, 'data_status') && body.data_status !== null && body.data_status !== ''
    ? body.data_status : 'pending_desensitize';
  if (!TEST_ENV_DATA_STATUSES.includes(dataStatus)) throw invalid('请选择有效的数据脱敏状态', 'data_status');
  return {
    url,
    data_status: dataStatus,
    account_guide: optionalReason(body, 'account_guide', '测试账号获取方式', TEST_ENV_GUIDE_MAX),
    note: optionalReason(body, 'note', '已部署模块与说明', TEST_ENV_NOTE_MAX),
  };
}

function emptyTaskReview(notifySummary = null) {
  return {
    status: 'none',
    rounds: 0,
    latest_review_event_id: null, // FB-1c H2：最新复核状态事件（提交 / 到位 / 退回）的编号；再提交绑定它，没有任何复核事件为 null
    latest_submission: null,
    latest_rejection: null,
    latest_approval: null,
    history: [],
    notify_summary: notifySummary || summarizeIntents([]),
  };
}

const isSkippedIntent = (row) => row.status === 'sent' && typeof row.last_error === 'string' && row.last_error.startsWith('无需发送：');
const isDeliveredIntent = (row) => row.status === 'sent' && !isSkippedIntent(row);
// 380 M-3：「最近一次送达」只有这一个选法——已送达（status = sent 且不是「无需发送」的跳过）的意图里送达时刻最晚的那条（updated_at，缺则 created_at；同一时刻取编号大的）。
//   摘要（summarizeIntents：last_sent_at / last_sent_intent_id / 已读标记按这条查）与查已读端点（notify-read-status）都调用本函数，时间、意图编号与已读标记取自同一条意图；
//   旧意图后补发时编号小的反而是最近送达的那条，不能再取编号最大的。没有已送达的意图返回 null。
function pickLatestDelivered(rows) {
  let best = null;
  for (const row of rows) {
    if (!isDeliveredIntent(row)) continue;
    if (best === null) { best = row; continue; }
    const at = row.updated_at || row.created_at || '';
    const bestAt = best.updated_at || best.created_at || '';
    if (at > bestAt || (at === bestAt && Number(row.id) > Number(best.id))) best = row;
  }
  return best;
}

function summarizeIntents(rows, skippedAttemptAt) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { status: 'none', sent_count: 0, attempt_count: 0, last_sent_at: null, last_attempt_at: null, last_error: null, last_sent_intent_id: null, read: false, read_at: null };
  }
  const isSkipped = isSkippedIntent;
  const isDelivered = isDeliveredIntent;
  const later = (a, b) => (a === null || (b !== null && b > a) ? b : a);
  let sentCount = 0;
  let attemptCount = 0;
  let lastAttemptAt = null;
  const latestDelivered = pickLatestDelivered(rows);
  const lastSentAt = latestDelivered ? (latestDelivered.updated_at || latestDelivered.created_at || null) : null;
  const lastSentIntentId = latestDelivered ? Number(latestDelivered.id) : null;
  for (const row of rows) {
    if (isDelivered(row)) sentCount += 1;
    // B8（298 L1）/ FB-1c L1（304）：attempt_count 的口径 = 意图处理次数——各意图 attempts 之和，不是意图条数。attempts 在意图每次走到「发送成功 / 发送失败」结果时加 1
    //   （含收件人账号停用记 failed 的那次：它没有真的调用钉钉，但仍是一次被处理的尝试，按此口径接受）；还没试过的 pending 是 0。
    //   后来被跳过（「无需发送」）的意图保留它此前已发生的尝试次数（跳过本身不改 attempts，也不清零）。
    attemptCount += Number.isFinite(Number(row.attempts)) ? Number(row.attempts) : 0;
    // last_attempt_at：最近一次发生过尝试的时刻——有过尝试（attempts > 0）的意图各取自己最后一次尝试的时刻，再取最大：未被跳过的取最后更新时刻，被跳过的取事件里的最后一次非跳过尝试时刻（取不到不计）；
    //   从未尝试过（attempts 全为 0）为 null，不拿意图创建 / 更新时间充数。
    if (Number(row.attempts) > 0) {
      const attemptedAt = isSkipped(row) ? ((skippedAttemptAt && skippedAttemptAt[row.id]) || null) : (row.updated_at || row.created_at || null);
      lastAttemptAt = later(lastAttemptAt, attemptedAt);
    }
  }
  const latest = rows[0];
  const latestStatus = isSkipped(latest) ? 'skipped' : latest.status;
  return {
    status: latestStatus,
    sent_count: sentCount,
    attempt_count: attemptCount,
    last_sent_at: lastSentAt,
    last_attempt_at: lastAttemptAt,
    last_error: latestStatus === 'sent' ? null : (latest.last_error || null),
    // 补充方案 F5：最近一次真正送达的意图编号（查已读按它查）；read / read_at 由加载函数按已固化的已读事件补上（attachReadState）
    last_sent_intent_id: lastSentIntentId,
    read: false,
    read_at: null,
  };
}

function readNotifyBody(body) {
  work.onlyFields(body, ['force_resend','expected_rev']);
  if (has(body, 'force_resend') && typeof body.force_resend !== 'boolean') throw invalid('force_resend 必须是布尔值', 'force_resend');
  return { forceResend: body.force_resend === true };
}

function createWorkRoutes({ db, logger, readonlyIds, writeRoles, attachmentHelpers, notifier }) {
  const router = express.Router();
  const accessOptions = { readonlyIds, writeRoles };
  function sendError(res, error) {
    if (Number.isInteger(error.status) && error.status >= 400 && error.status < 500) {
      const response = { code: error.code, message: error.message };
      if (error.field) response.field = error.field;
      if (error.block_code) response.block_code = error.block_code; // FB-1c M2：复核提醒被挡的稳定原因码，与读接口 actions.notify_review_block 同源
      return res.status(error.status).json(response);
    }
    logger.error('[sysbuild/work]', error);
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const json = express.json({ limit: '64kb' });
  function parseJson(req, res, next) {
    json(req, res, (error) => error ? sendError(res, invalid('请求体须为有效 JSON', 'body')) : next());
  }
  const handle = (fn) => (req, res) => Promise.resolve(fn(req, res)).catch((error) => sendError(res, error));

  async function projectContext(q, id, user) {
    const access = await rules.loadProjectAccess(q, id, user, accessOptions);
    rules.assertVisible(access);
    const identity = await rules.completeIdentity(q, access, user);
    const developer = await work.developerResponsible(q, id);
    const party = identity.partyId === null ? null
      : await q.get('SELECT side FROM sysbuild_parties WHERE id = ? AND project_id = ?', [identity.partyId, id]);
    return { identity, developer, memberSide: party?.side || null };
  }

  //   opts.since：只汇总最近一次动作（updated_at，重试沿用旧意图编号时会刷新）不早于该时刻的意图（事项通知按环节切换时刻划界，用法见 item-notify.js intentFloor）；
  //   opts.recipientOfRef = { 引用编号: 收件人 }：每个引用只汇总发给它指定的那个人的意图（任务通知按现任办理人汇总，换办理人后旧办理人的记录不再显示）。
  async function loadIntentSummaries(q, projectId, purpose, refType, refId = null, recipientUserId = null, opts = {}) {
    const since = opts.since ?? null;
    const found = await q.all(
      `SELECT id, ref_id, recipient_user_id, status, attempts, last_error, created_at, updated_at
         FROM sysbuild_send_intents
        WHERE project_id = ? AND purpose = ? AND ref_type = ? AND (? IS NULL OR ref_id = ?) AND (? IS NULL OR recipient_user_id = ?) AND (? IS NULL OR updated_at >= ?)
        ORDER BY id DESC`,
      [projectId, purpose, refType, refId, refId, recipientUserId, recipientUserId, since, since]
    );
    const rows = opts.recipientOfRef ? found.filter(r => r.recipient_user_id === opts.recipientOfRef[r.ref_id]
      && (!opts.sinceByRef || r.updated_at >= opts.sinceByRef[r.ref_id])) : found;
    const grouped = Object.create(null);
    for (const row of rows) (grouped[row.ref_id] ??= []).push(row);
    const skippedAt = await skippedAttemptTimes(q, projectId, rows);
    const out = Object.create(null);
    for (const key of Object.keys(grouped)) {
      out[key] = summarizeIntents(grouped[key], skippedAt);
    }
    await attachReadState(q, projectId, Object.values(out));
    return out;
  }
  // 补充方案 F5：最近一次送达的那条通知是否已查到已读（读 send_intent_read_confirmed 事件，与立项通知查已读同一份固化记录）。read_at 只放钉钉给的阅读时间，没给为 null。
  async function attachReadState(q, projectId, summaries) {
    for (const summary of summaries) {
      if (!summary || !summary.last_sent_intent_id) continue;
      const ev = await q.get(
        "SELECT payload_json FROM sysbuild_events WHERE project_id = ? AND object_type = 'send_intent' AND object_id = ? AND event_type = 'send_intent_read_confirmed' ORDER BY id DESC LIMIT 1",
        [projectId, summary.last_sent_intent_id]
      );
      if (!ev) continue;
      let payload = null;
      try { payload = JSON.parse(ev.payload_json); } catch (_) { payload = null; }
      summary.read = true;
      summary.read_at = payload && typeof payload.read_at === 'string' ? payload.read_at : null;
    }
    return summaries;
  }
  // FB-1e L1（306）：已被跳过（「无需发送」）却有过尝试的意图，最后一次非跳过尝试的时刻——取自 send_intent_attempted 事件（跳过那次已覆盖意图自己的 updated_at）。
  //   返回 { 意图编号: 时刻 }；没有对应事件（旧数据）或载荷读不出来的意图不在结果里，读侧按「不可得」处理（summarizeIntents）。事件 created_at 与意图 updated_at 同为 localtime 文本。
  async function skippedAttemptTimes(q, projectId, rows) {
    const ids = rows
      .filter((r) => r.status === 'sent' && typeof r.last_error === 'string' && r.last_error.startsWith('无需发送：') && Number(r.attempts) > 0)
      .map((r) => Number(r.id));
    const out = Object.create(null);
    for (let i = 0; i < ids.length; i += 400) {
      const chunk = ids.slice(i, i + 400);
      const events = await q.all(
        `SELECT object_id, payload_json, created_at FROM sysbuild_events
          WHERE project_id = ? AND object_type = 'send_intent' AND event_type = 'send_intent_attempted' AND object_id IN (${chunk.map(() => '?').join(',')})
          ORDER BY id`,
        [projectId, ...chunk]
      );
      for (const ev of events) {
        let payload = null;
        try { payload = JSON.parse(ev.payload_json); } catch (_) { payload = null; }
        // FB-1f L3（307）：只认写入方（notify.js recordResult）实际写下的、让 attempts 加 1 的结果值 sent / failed；缺 outcome、未知值或载荷读不出的事件跳过，保留此前有效的时刻。
        if (payload && typeof payload === 'object' && (payload.outcome === 'sent' || payload.outcome === 'failed')) out[ev.object_id] = ev.created_at;
      }
    }
    return out;
  }
  // FB-1c H1：复核提醒按「本轮提交事件编号」汇总——submissionByTask = { 任务编号: 本轮（最新一次）提交事件编号 }，返回 { 任务编号: 汇总 }。
  //   意图的 ref_id 就是提交事件编号，所以上一轮提交时发的提醒（ref_id 是旧事件编号）、旧形态记录（ref_type = work_task）都不会算进本轮；recipientUserId 给了只汇总发给这个人的。不比创建时刻。
  async function loadReviewReminderSummaries(q, projectId, submissionByTask, recipientUserId = null) {
    const taskOfSubmission = Object.create(null);
    for (const taskKey of Object.keys(submissionByTask)) taskOfSubmission[submissionByTask[taskKey]] = taskKey;
    // FB-1e M2（306）：SQL 里就按本轮提交事件编号过滤（ref_id IN …），不读全项目的复核提醒历史再在内存里筛；编号分批带入，避免占位符超限。
    const submissionIds = Object.keys(taskOfSubmission).map(Number).filter((id) => Number.isSafeInteger(id));
    const rows = [];
    for (let i = 0; i < submissionIds.length; i += 400) {
      const chunk = submissionIds.slice(i, i + 400);
      const part = await q.all(
        `SELECT id, ref_id, recipient_user_id, status, attempts, last_error, created_at, updated_at
           FROM sysbuild_send_intents
          WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id IN (${chunk.map(() => '?').join(',')}) AND (? IS NULL OR recipient_user_id = ?)
          ORDER BY id DESC`,
        [projectId, notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY, notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION, ...chunk, recipientUserId, recipientUserId]
      );
      for (const row of part) rows.push(row); // FB-1f M2（307）：逐行追加，不用 push(...结果) 把整批结果展开成函数参数（单批条数无上限，会超参数个数上限）
    }
    rows.sort((a, b) => b.id - a.id);
    const grouped = Object.create(null);
    for (const row of rows) {
      const taskKey = taskOfSubmission[row.ref_id];
      if (taskKey !== undefined) (grouped[taskKey] ??= []).push(row);
    }
    const skippedAt = await skippedAttemptTimes(q, projectId, rows);
    const out = Object.create(null);
    for (const key of Object.keys(grouped)) out[key] = summarizeIntents(grouped[key], skippedAt);
    await attachReadState(q, projectId, Object.values(out));
    return out;
  }
  // FB-1c M1（304）：这个收件人在这个对象上有没有收到过任何一条真正送达的通知（status = sent 且不是「无需发送」的跳过）。
  //   「需确认重发」按它判，不看最新一条意图的状态——确认重发后那次失败了，下一次未确认的请求仍然要求确认；列表仍用 summarizeIntents 显示最近一次尝试的结果。
  //   opts.since：与 loadIntentSummaries 同一界线，只认最近一次动作不早于该时刻的送达（事项通知的环节切换界线）。
  async function deliveredBefore(q, projectId, purpose, refType, refId, recipientUserId, opts = {}) {
    const since = opts.since ?? null;
    return !!(await q.get(
      `SELECT id FROM sysbuild_send_intents
        WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?
          AND status = 'sent' AND (last_error IS NULL OR last_error NOT LIKE '无需发送：%') AND (? IS NULL OR updated_at >= ?) LIMIT 1`,
      [projectId, purpose, refType, refId, recipientUserId, since, since]
    ));
  }
  async function loadIntentRow(q, intentId) {
    return q.get(
      'SELECT id, purpose, ref_type, ref_id, recipient_user_id, status, attempts, last_error, created_at, updated_at FROM sysbuild_send_intents WHERE id = ?',
      [intentId]
    );
  }
  // 在途发送（B3，预筛 MED-2）：同一对象、同一收件人有创建不超过 RESEND_PENDING_MINUTES 分钟、还没出结果的 pending 意图，视为正在发送。
  //   手动发通知的三个端点在入队前都核这一条（force_resend 也不绕过：重发是「已发过再发」，不是「正在发再发」）；
  //   超过这个时长的 pending 属「待发送超时」，由补发处理，不挡新发。
  //   380 H-1：opts.since 与 loadIntentSummaries / deliveredBefore 同一界线（事项通知的环节切换时刻，item-notify.js intentFloor；意图按 updated_at 比）——给了就只认最近一次动作不早于它的在途意图，
  //   上一环节遗留的在途 pending 不挡交回之后的新发送。只有事项类通知传；任务通知（work_task_notify）与验收提醒两处调用不传，行为照旧。同一秒内的先后不处理（已裁定为残余）。
  async function inFlightIntent(q, projectId, purpose, refType, refId, recipientUserId, opts = {}) {
    const floor = opts.since ?? null;
    return q.get(
      `SELECT id FROM sysbuild_send_intents
        WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?
          AND status = 'pending' AND created_at > datetime('now','localtime', ?) AND (? IS NULL OR updated_at >= ?) LIMIT 1`,
      [projectId, purpose, refType, refId, recipientUserId, `-${notifyCore.RESEND_PENDING_MINUTES} minutes`, floor, floor]
    );
  }
  const IN_FLIGHT_MESSAGE = '上一条通知还在发送中，请稍后刷新再看结果';
  // 这条砍需求表态是不是平台管理员代办的：表态人不是所依据授权的那位负责人。
  async function bind(q, user, projectId, ownerType, ownerId, attachmentIds) {
    if (!attachmentIds.length) return [];
    return attachmentHelpers.bindStagedAttachments(q, {
      projectId, userId: Number(user.id), ownerType, ownerId, attachmentIds, operatorName: operatorNameOf(user),
    });
  }
  async function verifyScreenshot(q, ids, message = '请上传开发方意见截图') {
    for (const id of ids) {
      const row = await q.get('SELECT mime_type, is_image FROM sysbuild_attachments WHERE id = ?', [id]);
      if (row?.is_image === 1 && SCREENSHOT_TYPES.has(row.mime_type)) return;
    }
    throw makeError(400, 'SYSBUILD_EVIDENCE_REQUIRED', message);
  }


  function planDay(value) {
    if (value === undefined || value === null || value === '') return null;
    const bad = () => invalid('请选择有效的计划完成日', 'planned_on');
    if (typeof value !== 'string' || !/^20\d\d-\d\d-\d\d$/.test(value)) throw bad();
    const date = new Date(value + 'T00:00:00Z');
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw bad();
    return value;
  }
  // B1（298 M1 / Q1）：维护测试环境信息是登记进 rules 的动作 test_env_update（PM 含平台管理员、开发方成员；普通 admin 不算）；读接口标志与写端点同源。
  const testEnvTarget = (memberSide) => ({ memberSide });
  async function loadTestEnv(q, projectId) {
    const rows = await q.all(
      `SELECT id, operator_id, operator_name, payload_json, created_at
         FROM sysbuild_events
        WHERE project_id = ? AND object_type = 'project' AND object_id = ? AND event_type = 'test_env_updated'
        ORDER BY id DESC LIMIT 30`,
      [projectId, projectId]
    );
    const history = [];
    for (const row of rows) {
      let payload = null;
      try { payload = JSON.parse(row.payload_json); } catch (_) { payload = null; }
      if (!payload || typeof payload !== 'object') continue;
      history.push({
        event_id: row.id,
        url: typeof payload.url === 'string' ? payload.url : '',
        data_status: TEST_ENV_DATA_STATUSES.includes(payload.data_status) ? payload.data_status : 'pending_desensitize',
        account_guide: typeof payload.account_guide === 'string' && payload.account_guide ? payload.account_guide : null,
        note: typeof payload.note === 'string' && payload.note ? payload.note : null,
        updated_by: row.operator_id,
        updated_by_name: row.operator_name,
        updated_at: row.created_at,
      });
    }
    return { test_env: history[0] || null, history };
  }

  router.get('/sysbuild/projects/:id/test-env', handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    res.json(await db.withRead(async (q) => {
      const context = await projectContext(q, projectId, req.user);
      const data = await loadTestEnv(q, projectId);
      return {
        ...data,
        actions: { update: rules.opAllowed('test_env_update', context.identity, context.identity.project, testEnvTarget(context.memberSide)) },
      };
    }));
  }));

  router.put('/sysbuild/projects/:id/test-env', parseJson, handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    const input = readTestEnvInput(req.body);
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const context = await projectContext(q, projectId, user);
      const { identity, memberSide } = context;
      rules.assertOp('test_env_update', identity, identity.project, testEnvTarget(memberSide)); // 403（只有开发方成员、PM、平台管理员）先于 409（项目状态）
      await work.emit(q, user, projectId, 'project', projectId, 'test_env_updated', input);
      const data = await loadTestEnv(q, projectId);
      return {
        ...data,
        actions: { update: rules.opAllowed('test_env_update', identity, identity.project, testEnvTarget(memberSide)) },
      };
    });
    res.json(out);
  }));

  async function loadTaskReviewMap(q, projectId, taskId = null) {
    const rows = await q.all(
      `SELECT id, object_id, event_type, operator_id, operator_name, payload_json, created_at
         FROM sysbuild_events
        WHERE project_id = ? AND object_type = 'work_task'
          AND (? IS NULL OR object_id = ?)
          AND event_type IN ('work_task_review_submitted', 'work_task_review_approved', 'work_task_review_rejected')
          AND NOT EXISTS (SELECT 1 FROM sysbuild_events rr WHERE rr.object_type = 'work_task' AND rr.object_id = sysbuild_events.object_id AND rr.event_type = '${removals.REMOVED}')
        ORDER BY id ASC`,
      [projectId, taskId, taskId]
    );
    const taskRows = await q.all(`SELECT id, handle_status FROM sysbuild_tasks WHERE project_id = ? AND (? IS NULL OR id = ?)${removals.notRemovedSql('sysbuild_tasks', 'work_task')}`, [projectId, taskId, taskId]);
    const taskStatusOf = Object.create(null);
    for (const t of taskRows) taskStatusOf[t.id] = t.handle_status;
    const grouped = Object.create(null);
    for (const row of rows) {
      let payload = null;
      try { payload = JSON.parse(row.payload_json); } catch (_) { payload = {}; }
      if (!payload || typeof payload !== 'object') payload = {};
      const type = row.event_type === 'work_task_review_submitted'
        ? 'submitted'
        : row.event_type === 'work_task_review_approved' ? 'approved' : 'rejected';
      (grouped[row.object_id] ??= []).push({
        event_id: row.id,
        type,
        work_hours: payload.work_hours ?? null, actual_delay_days: payload.actual_delay_days ?? null,
        by_proxy: payload.by_proxy === true, proxy_attachment_ids: payload.proxy_attachment_ids || [],
        round: Number.isInteger(payload.round) ? payload.round : null,
        text: typeof payload.text === 'string' && payload.text ? payload.text : null,
        attachment_ids: Array.isArray(payload.attachment_ids) ? payload.attachment_ids : [],
        operator_id: row.operator_id,
        operator_name: row.operator_name,
        created_at: row.created_at,
      });
    }
    // 复核提醒只汇总绑定本轮提交（最新一次提交事件）的意图（B3 / 298 M2 / FB-1c H1）：第二轮提交后不再带着第一轮的「已提醒」；按提交事件编号匹配，不比创建时刻。
    const submissionByTask = Object.create(null);
    for (const key of Object.keys(grouped)) {
      const submitted = grouped[key].filter((item) => item.type === 'submitted');
      if (submitted.length) submissionByTask[key] = submitted[submitted.length - 1].event_id;
    }
    const notifyMap = await loadReviewReminderSummaries(q, projectId, submissionByTask);
    const out = Object.create(null);
    const keys = new Set([...Object.keys(grouped), ...Object.keys(notifyMap)]);
    if (taskId !== null) keys.add(String(taskId));
    for (const key of keys) {
      const history = grouped[key] || [];
      let rounds = 0;
      let latestSubmission = null;
      let latestRejection = null;
      let latestApproval = null;
      for (const item of history) {
        if (item.type === 'submitted') {
          rounds += 1;
          latestSubmission = item;
        } else if (item.type === 'rejected') {
          latestRejection = item;
        } else if (item.type === 'approved') {
          latestApproval = item;
        }
      }
      const last = history.length ? history[history.length - 1] : null;
      out[key] = {
        // B4（298 M3）：任务已完成 / 已取消后，没有结论的提交轮次投影为 closed，读接口不再显示待复核。
        status: work.projectReviewStatus(last ? last.type : null, taskStatusOf[key]),
        rounds,
        latest_review_event_id: last ? last.event_id : null,
        latest_submission: latestSubmission,
        latest_rejection: latestRejection,
        latest_approval: latestApproval,
        history,
        notify_summary: notifyMap[key] || summarizeIntents([]),
      };
    }
    return out;
  }

  async function reviewReminderPlan(q, project, task, review, senderUserId, forceResend) {
    const submissionEventId = review.latest_submission.event_id;
    const id = await actors.acceptorOf(q, task, project, accessOptions, review);
    if (id === Number(senderUserId)) {
      return { candidates: [], recipients: [], submissionEventId, block: 'SENDER_IS_ACCEPTOR' };
    }
    const candidates = id ? [id] : [];
    if (!candidates.length) return { candidates, recipients: [], submissionEventId, block: 'NO_QUALIFIED_RECIPIENT' };
    const recipients = [];
    let inFlightCount = 0;
    let alreadyCount = 0;
    for (const uid of candidates) {
      if (await inFlightIntent(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY, notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION, submissionEventId, uid)) { inFlightCount += 1; continue; }
      // FB-1e M2（306）：「本轮已送达过」直接问「这个收件人在本轮提交事件上有没有送达过」（deliveredBefore，只带本轮 ref 与收件人），force_resend 时这项查询整个跳过（结果不会被用到）。
      if (!forceResend && await deliveredBefore(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY, notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION, submissionEventId, uid)) { alreadyCount += 1; continue; }
      recipients.push(uid);
    }
    let block = null;
    if (!recipients.length) block = inFlightCount > 0 && alreadyCount === 0 ? 'ALL_IN_FLIGHT' : 'CONFIRM_RESEND';
    return { candidates, recipients, submissionEventId, block };
  }
  const REVIEW_REMINDER_BLOCKS = Object.freeze({
    NO_QUALIFIED_RECIPIENT: { status: 409, code: 'SYSBUILD_STATE', message: '无人符合验收条件，请由 PM 直接完成或平台管理员代验' },
    SENDER_IS_ACCEPTOR: { status: 409, code: 'SYSBUILD_STATE', message: '你就是验收人，请直接验收' },
    ALL_IN_FLIGHT: { status: 409, code: 'SYSBUILD_ALREADY_NOTIFIED', message: IN_FLIGHT_MESSAGE },
    CONFIRM_RESEND: { status: 409, code: 'SYSBUILD_ALREADY_NOTIFIED', message: '本轮提交已提醒过验收人，如需再次提醒请确认重发' },
  });

  const taskTarget = task => ({
    taskStatus: task.handle_status, closeKind: task.close_kind, scopeImpact: task.scope_impact, disposition: task.disposition,
    assigneeUserId: task.assignee_user_id, creatorUserId: task.created_by, route: task.route,
    canReopenNode: ['in_progress','not_started'].includes(task.node_status) && !task.is_golive_milestone,
  });

  // 任务是否从未被处理过（#278，12-13 用户定）：只有建单 T01、管理员更正 T33、提出人编辑 T36 三种流转才算没处理过。
  //   不带流转号的事件（提醒、附件等）不算处理；payload 读不出来按处理过算（宁可不让改）。只在待 PM 处理时查库。
  const UNHANDLED_TRANSITIONS = ['T01','T33','T36'];
  async function neverHandled(q, task) {
    if (task.handle_status !== 'pm_pending') return false;
    const row = await q.get(`SELECT 1 FROM (
        SELECT CASE WHEN json_valid(payload_json) THEN json_extract(payload_json,'$.transition') ELSE '?' END AS tr
          FROM sysbuild_events WHERE project_id=? AND object_type='work_task' AND object_id=?)
      WHERE tr IS NOT NULL AND tr NOT IN (${UNHANDLED_TRANSITIONS.map(() => '?').join(',')}) LIMIT 1`,
      [task.project_id, task.id, ...UNHANDLED_TRANSITIONS]);
    return !row;
  }

  async function taskState(q, context, task, review) {
    const { identity, developer } = context;
    const { holders, current, step } = await actors.holdersOf(q,task,identity.project,accessOptions,review);
    const holderId = holders[0]?.user_id ?? null;
    const target = {
      ...taskTarget(task), neverHandled:await neverHandled(q,task), isDeveloper:developer?.userId === identity.userId, developerId:developer?.userId ?? null,
      handoff:await handoffBy(q,task,identity.userId), selfRecipient:identity.userId === task.assignee_user_id,
      holderId, acceptorId:task.handle_status === 'in_review' ? holderId : null,
      reviewStatus:review.status, submissionOperatorId:review.latest_submission?.operator_id ?? null,
      roundStatus:current?.status, roundMode:current?.mode, hasOwner:!!holderId, ownVote:holderId === identity.userId,
    };
    const isMine = holders.some(h => h.user_id === identity.userId);
    return { current, target, step, holders, isMine };
  }

  async function taskView(q, context, task, review) {
    const { identity } = context;
    const state = await taskState(q,context,task,review);
    const { target, current } = state;
    const allowed = op => rules.opAllowed(op,identity,identity.project,target);
    const canRemove = rules.opAllowed('record_remove',identity,identity.project,{removed:false,blocker:null});
    const removeBlock = canRemove ? await taskRemovalBlocker(q,task) : null;
    const canRemind = allowed('task_notify_review');
    const reminderBlock = canRemind && review.status === 'submitted' && review.latest_submission
      ? (await reviewReminderPlan(q,identity.project,task,review,identity.userId,false)).block : null;
    if (current?.mode === 'confirm') {
      const scopeCurrent = current.scope_version_id === await effectiveOverallVersionId(q,task.project_id);
      for (const vote of current.votes) {
        vote.can_decide = rules.opAllowed('task_confirm_decide',identity,identity.project,{
          ...target, ownVote: vote.responsible_user_id === identity.userId, hasOwner:!!vote.responsible_user_id,
          voteStatus:vote.status, scopeCurrent,
        });
        vote.by_proxy = vote.can_decide && vote.responsible_user_id !== identity.userId;
      }
    }
    const notifications = await itemNotificationState(q,context,task);
    const actions = {
      notify_pm:notifications.triage.allowed, notify_assess:notifications.assess.allowed,
      notify_lead_assess:notifications.lead_assess.allowed, notify_result:notifications.result.allowed, notify_confirm:notifications.confirm.allowed,
      judge:allowed('task_judge'), assess:allowed('task_assess'), pm_review:allowed('task_pm_review'),
      decide:!!current?.votes.some(v => v.can_decide), arbitrate:allowed('task_arbitrate'),
      withdraw_round:allowed('task_confirm_withdraw'), assign:allowed('task_assign'), recall:allowed('task_recall'),
      return:allowed('task_return'), withdraw:allowed('task_withdraw'), reopen:allowed('task_reopen'),
      complete:allowed('work_task_complete'), submit_review:allowed('work_task_result'), review:allowed('work_task_review'),
      notify:allowed('work_task_notify'), notify_review:canRemind && review.status === 'submitted' && reminderBlock === null,
      notify_review_block:reminderBlock, admin_edit:allowed('work_task_admin_edit'), creator_edit:allowed('work_task_creator_edit'),
      admin_remove:canRemove && !removeBlock, admin_remove_block:removeBlock,
    };
    return { ...task, step:state.step, is_mine:state.isMine, holders:state.holders, current_round:current,
      by_proxy: (actions.assess || actions.arbitrate || actions.review) && !state.isMine,
      proxy_submission: actions.submit_review && identity.userId !== task.assignee_user_id,
      can_escalate: actions.assess && task.handle_status === 'dev_review' && !!target.developerId && target.developerId !== task.assignee_user_id,
      item_notifications:notifications, review, actions };
  }

  const taskColumnQuery = `SELECT t.*, COALESCE(u.display_name,u.username) AS assignee_name,
      COALESCE(uc.display_name,uc.username) AS creator_name, d.name AS demand_party_name,
      n.name AS node_name, n.status AS node_status, n.is_golive_milestone
    FROM sysbuild_tasks t
    JOIN sysbuild_nodes n ON n.id=t.node_id AND n.project_id=t.project_id
    LEFT JOIN sysbuild_parties d ON d.id=t.demand_party_id AND d.project_id=t.project_id
    LEFT JOIN users u ON u.id=t.assignee_user_id
    LEFT JOIN users uc ON uc.id=t.created_by`;
  const loadTask = (q, id) => q.get(taskColumnQuery + ' WHERE t.id = ?' + removals.notRemovedSql('t', 'work_task'), [id]);
  async function taskContext(q, id, user) {
    const task = await loadTask(q, id);
    if (!task) throw rules.notFound();
    return { task, context: await projectContext(q, task.project_id, user) };
  }
  async function taskDetail(q, context, task) {
    // 汇总按现任办理人过滤（与 deliveredBefore 按现任办理人判重同一口径）
    const notifyMap = await loadIntentSummaries(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, null, { recipientOfRef: { [task.id]: task.assignee_user_id }, since:task.status_since });
    const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
    const review = reviewMap[task.id] || emptyTaskReview();
    const rounds = await taskRounds.detail(q,task,context.identity);
    const events = await q.all(`SELECT id,event_type,operator_id,operator_name,created_at,payload_json FROM sysbuild_events
      WHERE project_id=? AND object_type='work_task' AND object_id=? ORDER BY id DESC`,[task.project_id,task.id]);
    const history = events.map(({payload_json,...event}) => {
      const payload = JSON.parse(payload_json || '{}');
      const allowed = ['reason','text','result_text','close_kind','disposition','disposition_text','kind','scope_impact',
        'transition','from','to','via','by_super_admin','changes','hint','responsible_user_id','proxy_reason','party_id',
        'assignee_user_id','attachment_ids','proxy_attachment_ids','actual_delay_days','work_hours','delay_days','delay_node_id','round_id','round_no','decision','by_proxy','status'];
      const details = Object.fromEntries(allowed.filter(k=>Object.hasOwn(payload,k)).map(k=>[k,payload[k]]));
      return {...event,details};
    });
    const view = await taskView(q,context,task,review);
    const assessments = await q.all('SELECT * FROM sysbuild_task_assessments WHERE task_id=? ORDER BY id DESC',[task.id]);
    const reviews = await q.all('SELECT * FROM sysbuild_task_pm_reviews WHERE task_id=? ORDER BY id DESC',[task.id]);
    for (const row of reviews) row.attachments = await work.attachmentsOf(q,task.project_id,'task_pm_review',row.id);
    return {
      ...view, confirm_rounds:rounds, assessments, pm_reviews:reviews, history,
      proxy_attachments:await work.attachmentsOf(q,task.project_id,'task_impact',task.id),
      attachments:await work.attachmentsOf(q, task.project_id, 'work_task', task.id),
      notify_summary:notifyMap[task.id] || summarizeIntents([]),
    };
  }

  async function writeResult(q, context, id) {
    const task = await taskDetail(q,context,await loadTask(q,id));
    const next_notify = [];
    const handoff = task.history.find(e=>e.details.transition);
    // 只改文字的流转（管理员更正 T33、提出人编辑 T36）不带出下一步提醒（#278 codex 395 M1）
    if (handoff && !['T17','T33','T36'].includes(handoff.details.transition)) {
      for (const [kind,notice] of Object.entries(task.item_notifications)) {
        const recipients = notice.recipients.filter(r=>r.may_send).map(r=>({user_id:r.user_id,name:r.name}));
        if (recipients.length) next_notify.push({ kind, task_id:id, round_id:notice.round_id, recipients });
      }
      const kind = task.actions.notify ? 'assignee' : task.actions.notify_review ? 'review' : null;
      if (kind) {
        const recipients = task.holders.filter(h=>h.user_id && h.user_id !== context.identity.userId)
          .map(h=>({user_id:h.user_id,name:h.name}));
        if (recipients.length) next_notify.push({ kind,task_id:id,round_id:null,recipients });
      }
    }
    return { task, next_notify };
  }

  async function createTask(q, user, projectId, nodeId, input) {
    const parties = await actors.demandPartiesOf(q,projectId);
    const member = await q.get(`SELECT m.party_id FROM sysbuild_members m JOIN sysbuild_parties p ON p.id=m.party_id
      WHERE m.project_id=? AND m.user_id=? AND p.side='demand' AND ${rules.MEMBER_ACTIVE_SQL} ORDER BY m.id LIMIT 1`, [projectId,Number(user.id)]);
    const demandId = member?.party_id ?? (parties.length === 1 ? parties[0].id : null);
    const result = await q.run(
      "INSERT INTO sysbuild_tasks (project_id,node_id,title,body,handle_status,demand_party_id,planned_on,created_by) VALUES (?,?,?,?,'pm_pending',?,?,?)",
      [projectId,nodeId,input.title,input.body,demandId,input.plannedOn,Number(user.id)]
    );
    await bind(q,user,projectId,'work_task',result.lastID,input.attachmentIds);
    await work.emit(q,user,projectId,'work_task',result.lastID,'work_task_created',
      { transition:'T01',to:'pm_pending',rev:1,title:input.title,node_id:nodeId,demand_party_id:demandId,planned_on:input.plannedOn,attachment_ids:input.attachmentIds });
    return result.lastID;
  }

  router.get('/sysbuild/projects/:id/tasks', handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    const nodeId = readId(req.query.node, 'node', '阶段', true);
    res.json(await db.withRead(async (q) => {
      const context = await projectContext(q, projectId, req.user);
      const { identity } = context;
      const node = nodeId === null ? null : await q.get('SELECT status,is_golive_milestone FROM sysbuild_nodes WHERE id = ? AND project_id = ?', [nodeId, projectId]);
      if (nodeId !== null && !node) throw rules.notFound();
      const tasks = await q.all(taskColumnQuery + ' WHERE t.project_id = ? AND (? IS NULL OR t.node_id = ?)' + removals.notRemovedSql('t', 'work_task') + ' ORDER BY t.id DESC', [projectId, nodeId, nodeId]);
      const notifyMap = await loadIntentSummaries(q, projectId, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, null, null,
        { recipientOfRef: Object.fromEntries(tasks.map((t) => [t.id, t.assignee_user_id])),
          sinceByRef:Object.fromEntries(tasks.map(t=>[t.id,t.status_since])) });
      const reviewMap = await loadTaskReviewMap(q, projectId);
      const emptyNotify = summarizeIntents([]);
      const currentNodeId = await work.lastInProgressNode(q, projectId);
      const canCreate = (!node || (!node.is_golive_milestone && ['in_progress','not_started'].includes(node.status))) &&
        rules.opAllowed('work_task_create', identity, identity.project, { hasActiveStage: currentNodeId !== null });
      const items = [];
      for (const task of tasks) {
        const view = await taskView(q,context,task,reviewMap[task.id] || emptyTaskReview());
        items.push({ ...view, notify_summary: notifyMap[task.id] || emptyNotify });
      }
      return { tasks:items, assignees:await actors.devAssigneesOf(q,identity.project,accessOptions),
        default_node_id:canCreate ? currentNodeId : null, actions:{ create:canCreate } };
    }));
  }));

  router.get('/sysbuild/tasks/:id', handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    res.json(await db.withRead(async q => {
      const { task, context } = await taskContext(q,id,req.user);
      const project = context.identity.project;
      const detail = await taskDetail(q,context,task);
      const canChoose = detail.actions.judge || detail.actions.assign || detail.actions.assess;
      return {
        task:detail, assignees:canChoose ? await actors.devAssigneesOf(q,project,accessOptions) : [],
        demand_parties:await actors.demandPartiesOf(q,project.id),
        delay_nodes:await q.all('SELECT id,name FROM sysbuild_nodes WHERE project_id=? ORDER BY sort_order,id',[project.id]),
      };
    }));
  }));
  router.post('/sysbuild/tasks/:id/notify', parseJson, handle(async function notifyTaskAssignee(req, res) {
    const id = readId(req.params.id, 'id', '任务');
    const { forceResend } = readNotifyBody(req.body);
    const user = req.user;
    const intentId = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('work_task_notify',identity,identity.project,{ ...taskTarget(task),
        handoff:await handoffBy(q,task,identity.userId), selfRecipient:identity.userId === task.assignee_user_id });
      requireRevision(req.body,task);
      if (await inFlightIntent(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id), { since:task.status_since })) {
        throw makeError(409, 'SYSBUILD_ALREADY_NOTIFIED', IN_FLIGHT_MESSAGE); // B3：在途发送不放行，force_resend 也一样
      }
      // FB-1c M1（304）：同上——按当前办理人有没有收到过任何一条真正送达的任务通知判（换办理人后旧办理人的记录不挡新办理人），不看最新一条意图的状态。
      if (await deliveredBefore(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id), { since:task.status_since }) && !forceResend) {
        throw makeError(409, 'SYSBUILD_ALREADY_NOTIFIED', '已向该负责人发送过钉钉通知，如需再次提醒请确认重发');
      }
      return notifyCore.enqueueSendIntent(q, {
        projectId: task.project_id,
        purpose: notifyCore.PURPOSES.WORK_TASK_NOTIFY,
        refType: notifyCore.REF_TYPES.WORK_TASK,
        refId: task.id,
        recipientUserId: Number(task.assignee_user_id),
        manual: true,
      });
    });
    const delivery = notifier
      ? await notifier.deliverIntent(intentId, { operator: user, via: 'manual' })
      : { id: intentId, outcome: 'pending', reason: 'no_notifier', attempts: 0 };
    const out = await db.withRead(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const intent = await loadIntentRow(q, intentId);
      return {
        ok: delivery.outcome === 'sent',
        delivery,
        intent,
        task: await taskDetail(q, context, task),
      };
    });
    res.json(out);
  }));
  router.post('/sysbuild/tasks/:id/notify-read-status', parseJson, handle(async function queryTaskNotifyRead(req, res) {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    work.onlyFields(body, ['kind', 'user_id']);
    const itemKinds = Object.keys(itemNotices);
    if (!['assignee', 'review', ...itemKinds].includes(body.kind)) throw invalid('请选择要查询的通知', 'kind');
    const userId = body.user_id === undefined || body.user_id === null ? null : readId(body.user_id, 'user_id', '人员');
    const intentId = await db.withRead(async (q) => {
      const { task, context } = await taskContext(q, id, req.user);
      let purpose, refType, refId, recipient = userId, since = null;
      if (body.kind === 'assignee') {
        purpose = notifyCore.PURPOSES.WORK_TASK_NOTIFY; refType = notifyCore.REF_TYPES.WORK_TASK; refId = task.id;
        recipient = recipient ?? task.assignee_user_id;
        since = task.status_since;
      } else if (body.kind === 'review') {
        const review = (await loadTaskReviewMap(q, task.project_id, task.id))[task.id] || emptyTaskReview();
        purpose = notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY; refType = notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION;
        refId = review.latest_submission ? review.latest_submission.event_id : null;
        recipient = recipient ?? await actors.acceptorOf(q,task,context.identity.project,accessOptions,review);
      } else {
        const byRound = itemRoundKinds.includes(body.kind);
        // 380 M-2：result 的收件人解析也要最近一轮确认（任务未办结、靠轮次结论发的 result 才解析得出提出人）；意图引用仍是任务本身（result 不属于 byRound）
        const round = byRound || body.kind === 'result' ? await itemLastRound(q, task) : null;
        purpose = notifyCore.PURPOSES[itemNotices[body.kind].purpose];
        refType = byRound ? notifyCore.REF_TYPES.TASK_CONFIRM_ROUND : notifyCore.REF_TYPES.WORK_TASK;
        refId = byRound ? (round ? round.id : null) : task.id;
        since = await itemIntentFloor(q, body.kind, task);
        if (recipient === null) {
          const only = await itemRecipientsFor(q, body.kind, context.identity.project, task, round, accessOptions);
          if (only.length !== 1 || !only[0].user_id) throw invalid('请指定收件人', 'user_id');
          recipient = only[0].user_id;
        }
      }
      if (!refId || !recipient) return null;
      // 380 M-3：与摘要共用 pickLatestDelivered——取送达时刻最晚的那条已送达意图（不是编号最大的），摘要显示的「最近送达」与这里查的是同一条
      const found = await q.all("SELECT id, status, last_error, created_at, updated_at FROM sysbuild_send_intents WHERE project_id=? AND purpose=? AND ref_type=? AND ref_id=? AND recipient_user_id=? AND (? IS NULL OR updated_at >= ?)",
        [task.project_id, purpose, refType, refId, recipient, since, since]);
      const latest = pickLatestDelivered(found);
      return latest ? latest.id : null;
    });
    if (!intentId) throw invalidState('这条通知还没有成功发送，无法查询已读');
    const map = notifier ? await notifier.queryIntentsReadStatus([intentId], req.user) : Object.create(null);
    res.json(map[intentId] || { intent_id: intentId, read: false, read_status: 'unqueryable', read_at: null, cached: false, unqueryable_reason: 'no_notifier' });
  }));
  router.post('/sysbuild/tasks/:id/notify-review', parseJson, handle(async function notifyTaskReviewer(req, res) {
    const id = readId(req.params.id, 'id', '任务');
    const { forceResend } = readNotifyBody(req.body);
    const user = req.user;
    const intentIds = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('task_notify_review',identity,identity.project,{ ...taskTarget(task),handoff:await handoffBy(q,task,identity.userId) });
      requireRevision(req.body,task);
      const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
      const current = reviewMap[task.id] || emptyTaskReview();
      if (current.status !== 'submitted') {
        throw invalidState('请先提交自测说明，再发送验收提醒');
      }
      const plan = await reviewReminderPlan(q, identity.project, task, current, identity.userId, forceResend);
      if (plan.block !== null) {
        const blocked = REVIEW_REMINDER_BLOCKS[plan.block];
        throw Object.assign(makeError(blocked.status, blocked.code, blocked.message), { block_code: plan.block });
      }
      const created = [];
      for (const recipientUserId of plan.recipients) {
        created.push(await notifyCore.enqueueSendIntent(q, {
          projectId: task.project_id,
          purpose: notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY,
          refType: notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION,
          refId: plan.submissionEventId,
          recipientUserId,
          manual: true,
        }));
      }
      return created;
    });
    const deliveries = [];
    for (const intentId of intentIds) {
      deliveries.push(notifier
        ? await notifier.deliverIntent(intentId, { operator: user, via: 'manual' })
        : { id: intentId, outcome: 'pending', reason: 'no_notifier', attempts: 0 });
    }
    const out = await db.withRead(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const intents = [];
      for (const intentId of intentIds) intents.push(await loadIntentRow(q, intentId));
      return {
        ok: deliveries.some((d) => d.outcome === 'sent'),
        deliveries,
        intents,
        task: await taskDetail(q, context, task),
      };
    });
    res.json(out);
  }));
  function createTaskHandler(fromNode) {
    return handle(async (req, res) => {
      const id = readId(req.params.id, 'id', fromNode ? '阶段' : '项目');
      const body = req.body;
      work.onlyFields(body, ['title', 'body', 'attachment_ids', 'planned_on']);
      const input = {
        title: readText(body.title, 'title', '任务标题', TITLE_MAX),
        body: optionalReason(body, 'body', '任务内容', BODY_MAX),
        plannedOn: planDay(body.planned_on),
        attachmentIds: work.readAttachmentIds(body.attachment_ids),
      };
      const user = req.user;
      const result = await db.withWriteTxn(async (q) => {
        const node = fromNode ? await q.get('SELECT id, project_id, status, is_golive_milestone FROM sysbuild_nodes WHERE id = ?', [id]) : null;
        if (fromNode && !node) throw rules.notFound();
        const pid = node ? node.project_id : id;
        const context = await projectContext(q, pid, user);
        const currentNodeId = await work.lastInProgressNode(q, pid);
        rules.assertOp('work_task_create', context.identity, context.identity.project, { hasActiveStage: currentNodeId !== null });
        if (node?.is_golive_milestone) throw invalidState('正式上线里程碑不能新增任务，请选择其他阶段');
        if (node && !['in_progress','not_started'].includes(node.status)) throw invalidState('该阶段已结束，不能新增任务','node_id');
        const taskId = await createTask(q,user,pid,node?.id ?? currentNodeId,input);
        return writeResult(q,context,taskId);
      });
      res.status(201).json(result);
    });
  }
  router.post('/sysbuild/projects/:id/tasks', parseJson, createTaskHandler(false));
  router.post('/sysbuild/nodes/:id/tasks', parseJson, createTaskHandler(true));

  const decisionOps = { judge:'task_judge', assess:'task_assess', pm_review:'task_pm_review', arbitrate:'task_arbitrate' };
  async function environment(q, req, preview = false) {
    const id = readId(req.params.id,'id','任务');
    const { task, context } = await taskContext(q,id,req.user);
    const { identity } = context;
    const body = req.body;
    if (!preview) requireRevision(body,task);
    const review = (await loadTaskReviewMap(q,task.project_id,id))[id] || emptyTaskReview();
    const { target, current } = await taskState(q,context,task,review);
    return { task, context, identity, target, current, review, body, user:req.user, project:identity.project,
      preview, options:accessOptions, bind, verifyScreenshot, planDay };
  }

  router.post('/sysbuild/tasks/:id/landing-preview',parseJson,handle(async (req,res) => {
    const preview = await db.withRead(async q => {
      const env = await environment(q,req,true);
      const { body, task, identity, project, target, current } = env;
      const action = body.action;
      const fields = decisions.fieldsOf(action,body,task);
      work.onlyFields(body,['action',...fields,...(action === 'arbitrate' ? ['round_id'] : [])]);
      if (action === 'arbitrate' && body.round_id !== current?.id) throw invalidState('拍板轮次已变化');
      rules.assertOp(decisionOps[action],identity,project,target);
      try {
        const { next, destination } = await decisions.prepareDecision(q,action,env);
        return destination || await flow.decideLanding(q,next,project,accessOptions,action === 'arbitrate');
      } catch (error) {
        if (error.code !== 'SYSBUILD_STATE') throw error;
        return { ...flow.fixed(task.handle_status), landing:'blocked', hint:error.message };
      }
    });
    res.json(preview);
  }));

  for (const action of ['judge','assess','pm_review']) {
    router.post('/sysbuild/tasks/:id/' + action.replace('_','-'),parseJson,handle(async (req,res) => {
      const result = await db.withWriteTxn(async q => {
        const env = await environment(q,req);
        const { task, context, identity, project, target, body, user } = env;
        rules.assertOp(decisionOps[action],identity,project,target);
        work.onlyFields(body,['expected_rev',...decisions.fieldsOf(action,body,task)]);
        const { next, destination, event, details } = await decisions.prepareDecision(q,action,env);
        const patch = destination ? { ...next, ...destination } : await flow.land(q,user,next,project,accessOptions);
        await flow.applyTransition(q,user,task,patch,event,details);
        return writeResult(q,context,task.id);
      });
      res.json(result);
    }));
  }

  function actuals(task, body) {
    const hours = has(body,'work_hours') ? hoursOf(body.work_hours) : task.work_hours;
    if (task.scope_impact === 'increase' && !(hours > 0)) throw invalid('范围增加须填大于零的累计实际工时','work_hours');
    const days = has(body,'actual_delay_days') ? body.actual_delay_days : task.actual_delay_days;
    if (days != null && (!Number.isSafeInteger(days) || days < 0)) throw invalid('实际顺延须为非负整数','actual_delay_days');
    return { work_hours:hours, actual_delay_days:days };
  }

  async function submitReview(q, env) {
    const { body, task, user, identity, review } = env;
    const text = readText(body.text,'text','自测说明',REVIEW_TEXT_MAX);
    if (text.length < REVIEW_TEXT_MIN) throw invalid('自测说明至少填写 5 个字，请写明改动、验证方法和验收入口','text');
    const values = actuals(task,body);
    const proxy = identity.userId !== task.assignee_user_id;
    const evidence = work.readAttachmentIds(body.proxy_attachment_ids);
    if (proxy) {
      await verifyScreenshot(q,evidence);
      await bind(q,user,task.project_id,'task_impact',task.id,evidence);
    } else if (evidence.length) throw invalid('本人提交无需代报凭据','proxy_attachment_ids');
    const ids = await bind(q,user,task.project_id,'work_task',task.id,work.readAttachmentIds(body.attachment_ids));
    await flow.applyTransition(q,user,task,{ ...values, handle_status:'in_review' },'work_task_review_submitted',{
      transition:'T24', text, round:review.rounds + 1, ...values, attachment_ids:ids,
      by_proxy:proxy, responsible_user_id:task.assignee_user_id, actor_user_id:identity.userId, proxy_attachment_ids:evidence,
    });
  }

  async function reviewTask(q, env) {
    const { task, identity, user, project, target, body, review } = env;
    if (!['approve','reject'].includes(body.decision)) throw invalid('请选择验收结论','decision');
    const rejected = body.decision === 'reject';
    const text = decisions.note(body,'text','验收意见',rejected);
    const proxy = decisions.proxyInfo(body,identity,target.acceptorId);
    const ids = await bind(q,user,project.id,'work_task',task.id,work.readAttachmentIds(body.attachment_ids));
    const details = { ...proxy, round:review.rounds, text, attachment_ids:ids, submission_event_id:review.latest_submission.event_id };
    if (rejected) {
      const destination = await flow.finalDestination(q,task,project,accessOptions);
      if (destination.handle_status === 'todo') destination.handle_status = 'rework';
      await flow.applyTransition(q,user,task,destination,'work_task_review_rejected',{ ...details,transition:'T27' });
      return;
    }
    const message = (review.latest_submission.text || '') + (text ? '（验收意见：' + text + '）' : '');
    const chars = Array.from(message || '已验收通过');
    const result = chars.length > REASON_MAX ? chars.slice(0,REASON_MAX-1).join('') + '…' : chars.join('');
    await flow.applyTransition(q,user,task,{ handle_status:'done',result_text:result },'work_task_review_approved',
      { ...details, transition:'T26' });
    await work.emit(q,user,project.id,'work_task',task.id,'work_task_resolved',
      { status:'done',text:result,attachment_ids:ids,via:'review_approve' });
  }

  async function complete(q, { task, user, body }) {
    const text = optionalReason(body,'text','完成说明');
    const values = actuals(task,body);
    const ids = await bind(q,user,task.project_id,'work_task',task.id,work.readAttachmentIds(body.attachment_ids));
    await flow.applyTransition(q,user,task,{ ...values,handle_status:'done',result_text:text },'work_task_resolved',
      { transition:'T31', status:'done', text, ...values, attachment_ids:ids, via:'direct' });
  }

  async function assign(q, { task, user, project, body }) {
    const assignee = await decisions.selectDeveloper(q,project,accessOptions,body.assignee_user_id);
    if (assignee === task.assignee_user_id) throw invalid('请选择其他开发人员','assignee_user_id');
    const stale = (await intentSkip.openIntentsOf(q, project.id, 'work_task', task.id)).filter(i => i.recipient_user_id === task.assignee_user_id);
    const skipped = await intentSkip.skipIntents(q, user, project.id, stale, '任务已改派');
    await flow.applyTransition(q,user,task,{ assignee_user_id:assignee },'work_task_assigned',
      { transition:'T29', before:task.assignee_user_id, after:assignee, skipped_intents:skipped });
  }

  async function withdraw(q, { task, user, current, body }) {
    const reason = readText(body.reason,'reason','撤销原因',REASON_MAX);
    if (current) {
      await taskRounds.finish(q,current,'voided',reason);
      await work.emit(q,user,task.project_id,'work_task',task.id,'task_round_voided',{ round_id:current.id, reason });
    }
    await flow.applyTransition(q,user,task,{ handle_status:'closed',close_kind:'withdrawn',result_text:reason },
      'work_task_withdrawn',{ transition:'T30',reason });
  }

  async function adminEdit(q, { body, task, user }) {
    const reason = readText(body.reason,'reason','修改原因',REASON_MAX);
    const patch = {};
    if (has(body,'title')) patch.title = readText(body.title,'title','任务标题',TITLE_MAX);
    if (has(body,'planned_on')) patch.planned_on = planDay(body.planned_on);
    if (has(body,'created_by')) patch.created_by = await projectPerson(q,task.project_id,body.created_by);
    const changes = changesOf(task,patch);
    if (!Object.keys(changes).length) throw invalid('没有要修改的内容','title');
    if (changes.created_by) Object.assign(changes.created_by, await creatorNames(q,changes.created_by));
    await flow.applyTransition(q,user,task,patch,'work_task_admin_edited',{ transition:'T33',reason,changes,by_super_admin:true });
  }

  // 改前改后只记有变化的字段（文本两端都是库里存的原样与新值）。
  function changesOf(task, patch) {
    const changes = {};
    for (const field of Object.keys(patch)) {
      if ((task[field] ?? null) !== (patch[field] ?? null)) changes[field] = { from:task[field] ?? null, to:patch[field] ?? null };
    }
    return changes;
  }

  // 改提出人时把前后两人的姓名一并记进事件（记录当时的名字，页面直接显示）。
  async function creatorNames(q, { from, to }) {
    const nameOf = async id => id == null ? null
      : (await q.get('SELECT COALESCE(display_name,username) AS name FROM users WHERE id=?',[id]))?.name ?? null;
    return { from_name:await nameOf(from), to_name:await nameOf(to) };
  }

  // 新提出人只能是本项目的人：现任 PM，或已加入、未移除的成员；账号须仍启用（#278，12-13）。
  //   只改 created_by，不动归属需求部门（任务归属在 PM 初判时定）。
  async function projectPerson(q, projectId, value) {
    const id = readId(value,'created_by','提出人');
    const row = await q.get(`SELECT u.id FROM users u JOIN sysbuild_projects p ON p.id=?
        WHERE u.id=? AND u.status='active' AND (p.pm_user_id=u.id OR EXISTS (SELECT 1 FROM sysbuild_members m
          WHERE m.project_id=p.id AND m.user_id=u.id AND m.joined_at IS NOT NULL AND m.removed_at IS NULL))`,[projectId,id]);
    if (!row) throw invalid('提出人须为本项目在册成员','created_by');
    return id;
  }

  // 提出人在任务进入处理前自行修改标题、描述（#278，12-13 用户定；规则 work_task_creator_edit）。不能改附件。
  async function creatorEdit(q, { body, task, user }) {
    const patch = {};
    if (has(body,'title')) patch.title = readText(body.title,'title','任务标题',TITLE_MAX);
    if (has(body,'body')) patch.body = optionalReason(body,'body','任务内容',BODY_MAX);
    const changes = changesOf(task,patch);
    if (!Object.keys(changes).length) throw invalid('没有要修改的内容','title');
    await flow.applyTransition(q,user,task,patch,'work_task_creator_edited',{ transition:'T36',changes });
  }

  async function returnToPm(q, { body, task, user }, action) {
    const transition = { return:'T25', recall:'T28', reopen:'T32' }[action];
    const event = { return:'work_task_returned', recall:'work_task_recalled', reopen:'task_reopened' }[action];
    const reason = readText(body.reason,'reason','原因',REASON_MAX);
    const details = { transition, reason };
    if (action === 'return') {
      if (!['review_plan','suggest_no','wrong_assignee'].includes(reason)) throw invalid('请选择交回原因','reason');
      details.text = readText(body.text,'text','交回说明',REASON_MAX);
    }
    await flow.applyTransition(q,user,task,{ handle_status:'pm_pending' },event,details);
  }

  const resultFields = ['text','attachment_ids','work_hours','actual_delay_days'];
  const handlers = {
    'submit-review': ['work_task_result', [...resultFields,'proxy_attachment_ids'], submitReview],
    review: ['work_task_review', ['decision','text','attachment_ids','proxy_reason'], reviewTask],
    complete: ['work_task_complete', resultFields, complete],
    assign: ['task_assign', ['assignee_user_id'], assign],
    withdraw: ['task_withdraw', ['reason'], withdraw],
    'admin-edit': ['work_task_admin_edit', ['reason','title','planned_on','created_by'], adminEdit],
    'creator-edit': ['work_task_creator_edit', ['title','body'], creatorEdit],
    return: ['task_return', ['reason','text'], returnToPm],
    recall: ['task_recall', ['reason'], returnToPm],
    reopen: ['task_reopen', ['reason'], returnToPm],
  };
  for (const [action, [op, fields, handler]] of Object.entries(handlers)) {
    router.post('/sysbuild/tasks/:id/' + action,parseJson,handle(async (req,res) => {
      work.onlyFields(req.body,['expected_rev',...fields]);
      const result = await db.withWriteTxn(async q => {
        const env = await environment(q,req);
        rules.assertOp(op,env.identity,env.project,env.target);
        await handler(q,env,action);
        return writeResult(q,env.context,env.task.id);
      });
      res.json(result);
    }));
  }

  registerTaskConfirm({ router, parseJson, handle, db, taskContext, writeResult, accessOptions });
  registerTaskSummary({ router, handle, db, projectContext, loadIntentSummaries, summarizeIntents });
  const itemNotificationState = registerItemNotify({router,parseJson,handle,db,notifier,taskContext,requireRevision,accessOptions,
    loadIntentSummaries,summarizeIntents,deliveredBefore,inFlightIntent,loadIntentRow});
  return { router };
}

module.exports = { createWorkRoutes };

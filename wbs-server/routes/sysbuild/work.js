'use strict';

const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const { ENUMS } = require('./schema');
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
const { registerItemNotify, notices: itemNotices, ROUND_KINDS: itemRoundKinds, lastRound: itemLastRound, recipientsFor: itemRecipientsFor, intentFloor: itemIntentFloor } = require('./item-notify');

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

// B2：请求体里的 expected_submission_event_id。返回 undefined = 没带；null = 显式传 null（表示「还没有提交过」，复核时不接受）；正整数 = 事件编号。
function readExpectedSubmission(body, required) {
  const field = 'expected_submission_event_id';
  if (!has(body, field)) {
    if (required) throw invalid('须带 expected_submission_event_id（您看到的那次提交的事件编号）', field);
    return undefined;
  }
  const value = body[field];
  if (value === null) {
    if (required) throw invalid('须带 expected_submission_event_id（您看到的那次提交的事件编号）', field);
    return null;
  }
  const id = rules.parseId(value);
  if (id === null) throw invalid('expected_submission_event_id 不合法', field);
  return id;
}

// FB-1c H2：再提交请求体里的 expected_review_event_id（最新复核状态事件编号）。返回 undefined = 没带；null = 显式传 null（表示「还没有复核事件」）；正整数 = 事件编号。
function readExpectedReviewEvent(body) {
  const field = 'expected_review_event_id';
  if (!has(body, field)) return undefined;
  if (body[field] === null) return null;
  const id = rules.parseId(body[field]);
  if (id === null) throw invalid('expected_review_event_id 不合法', field);
  return id;
}

// FB-2e B2（310 H1）：复核提醒（notify-review）另收可选字段 expected_submission_event_id（页面所见那一轮的提交事件编号，解析同复核决定那个读取函数，非必带）；
//   任务提醒（notify）不收这个字段。返回里 expectedSubmission：undefined = 没带（沿用现状）；null / 正整数 = 带了，写事务内与当前轮比对。
function readNotifyBody(body, allowExpectedSubmission) {
  if (body === undefined || body === null) return { forceResend: false, expectedSubmission: undefined };
  work.onlyFields(body, allowExpectedSubmission ? ['force_resend', 'expected_submission_event_id', 'expected_rev'] : ['force_resend','expected_rev']);
  if (has(body, 'force_resend') && typeof body.force_resend !== 'boolean') throw invalid('force_resend 必须是布尔值', 'force_resend');
  return { forceResend: body.force_resend === true, expectedSubmission: allowExpectedSubmission ? readExpectedSubmission(body, false) : undefined };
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
    const rows = opts.recipientOfRef ? found.filter((r) => r.recipient_user_id === opts.recipientOfRef[r.ref_id]) : found;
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
  async function verifyScreenshot(q, ids) {
    for (const id of ids) {
      const row = await q.get('SELECT mime_type, is_image FROM sysbuild_attachments WHERE id = ?', [id]);
      if (row?.is_image === 1 && SCREENSHOT_TYPES.has(row.mime_type)) return;
    }
    throw makeError(400, 'SYSBUILD_EVIDENCE_REQUIRED', '请上传开发方意见截图');
  }


  async function assigneesOf(q, project, userId = null) {
    const rows = await q.all(
      `SELECT u.id, u.role, COALESCE(u.display_name, u.username) AS name FROM users u
        WHERE u.status = 'active' AND (? IS NULL OR u.id = ?) AND (u.id = ? OR EXISTS
          (SELECT 1 FROM sysbuild_members m WHERE m.project_id = ? AND m.user_id = u.id AND ${rules.MEMBER_ACTIVE_SQL}))
        ORDER BY name, u.id`, [userId, userId, project.pm_user_id, project.id]
    );
    return rows.filter((row) => !rules.platformIdentity(row, accessOptions).isReadonly).map(({ id, name }) => ({ id, name }));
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

  // 复核资格（Q3）已登记为 rules 动作 work_task_review，读写两端与复核提醒收件人共用 work-core.reviewTarget / isQualifiedReviewer，这里不再另写角色判定。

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
        latest_review_event_id: last ? last.event_id : null, // FB-1c H2：再提交带回它（提交与退回都会推进）；复核决定仍带 latest_submission.event_id
        latest_submission: latestSubmission,
        latest_rejection: latestRejection,
        latest_approval: latestApproval,
        history,
        notify_summary: notifyMap[key] || summarizeIntents([]),
      };
    }
    return out;
  }

  // 验收提醒收件人：补充方案 F12（用户 12-10）只有提出人验收，收件人就是提出人；提出人此刻不具备验收资格（是办理人或本轮提交人、已不在项目、只读）时没有收件人，
  //   由 PM「直接标为完成」收尾。资格按验收动作同一条 work_task_review 核（isQualifiedReviewer）。review = 本轮验收状态（loadTaskReviewMap 的单任务项）。
  async function resolveReviewRecipients(q, project, task, review, senderUserId) {
    const uid = Number(task.created_by);
    if (uid === Number(senderUserId)) return [];
    return (await creatorIsQualifiedReviewer(q, project, task, review)) ? [uid] : [];
  }
  // 380 M-4：提出人此刻有没有验收资格（不是办理人、不是本轮提交人、仍在项目、非只读；账号须启用）。不看发送人是谁——发送人就是提出人时，reviewReminderPlan 也靠它分流。
  async function creatorIsQualifiedReviewer(q, project, task, review) {
    const uid = Number(task.created_by);
    if (!Number.isSafeInteger(uid) || uid <= 0 || uid === Number(task.assignee_user_id)) return false;
    const u = await q.get("SELECT id, role FROM users WHERE id = ? AND status = 'active'", [uid]);
    return !!u && (await work.isQualifiedReviewer(q, accessOptions, project.id, task, review, u));
  }
  // FB-1c M2 / H1：复核提醒此刻能发给谁、被什么挡住——读接口（actions.notify_review / notify_review_block）与写端点 notify-review 共用这一份。review 须是待复核（有 latest_submission）。
  //   逐人判：本轮提交（提醒意图绑定的提交事件编号）已有未超时的在途发送 → 不发（force_resend 也不绕过）；已送达过且没传 forceResend → 不重复发。
  //   block：NO_QUALIFIED_RECIPIENT = 没有合格收件人；ALL_IN_FLIGHT = 合格收件人都有在途发送；CONFIRM_RESEND = 本轮提交已向余下的合格收件人送达过，须 force_resend 确认；null = 有人可发。
  async function reviewReminderPlan(q, project, task, review, senderUserId, forceResend) {
    const submissionEventId = review.latest_submission.event_id;
    // 发送人就是提出人：先看提出人此刻有没有验收资格（380 M-4）。有 → 不用提醒自己，直接去验收（单独的阻塞码，不与「提出人无法验收」混用）；
    //   没有（提出人同时是办理人 / 本轮提交人、已不在项目、只读）→ 叫他「直接验收」是错的，与别人点时同码 NO_QUALIFIED_RECIPIENT：请由项目经理直接标为完成。
    if (Number(task.created_by) === Number(senderUserId)) {
      const block = (await creatorIsQualifiedReviewer(q, project, task, review)) ? 'SENDER_IS_CREATOR' : 'NO_QUALIFIED_RECIPIENT';
      return { candidates: [], recipients: [], submissionEventId, block };
    }
    const candidates = await resolveReviewRecipients(q, project, task, review, senderUserId);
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
    NO_QUALIFIED_RECIPIENT: { status: 409, code: 'SYSBUILD_STATE', message: '提出人当前无法验收（是办理人本人、本轮提交人、已不在项目或为只读），请由项目经理直接标为完成' },
    SENDER_IS_CREATOR: { status: 409, code: 'SYSBUILD_STATE', message: '你就是提出人，请直接验收' },
    ALL_IN_FLIGHT: { status: 409, code: 'SYSBUILD_ALREADY_NOTIFIED', message: IN_FLIGHT_MESSAGE },
    CONFIRM_RESEND: { status: 409, code: 'SYSBUILD_ALREADY_NOTIFIED', message: '本轮提交已提醒过提出人验收，如需再次提醒请确认重发' },
  });

  // 任务动作标志（读接口给前端的，与各写端点同一条 rules 动作）：
  //   write_result = 可办理（取消 / 提交复核 / 复核提醒；办理人与 PM）；complete = 可直接标完成（只有 PM / 平台管理员，Q2）；cancel = 可取消（同 write_result）；
  //   review = 可复核（Q3，含自批检查）；submit_review 随办理资格。
  //   FB-1c M2（304）：notify_review = 此刻可发送（有办理资格、当前待复核、且 reviewReminderPlan 没有挡住——与 notify-review 写端点同一份收件人筛选与阻塞判断）；
  //   notify_review_block = 被挡住的稳定原因码（NO_QUALIFIED_RECIPIENT / ALL_IN_FLIGHT / CONFIRM_RESEND），可发送或没有办理资格 / 不在待复核时为 null；写端点对同一情形返回同一 block_code。
  async function taskActions(q, context, task, review = emptyTaskReview()) {
    const { identity, memberSide } = context;
    const target = { ...taskTarget(task), isDeveloper: context.developer?.userId === identity.userId };
    const writeResult = rules.opAllowed('work_task_result', identity, identity.project, target);
    const canRemove = rules.opAllowed('record_remove',identity,identity.project,{removed:false,blocker:null});
    const removeBlock = canRemove ? await taskRemovalBlocker(q,task) : null;
    const canRemind = rules.opAllowed('task_notify_review', identity, identity.project, target);
    const reminderBlock = canRemind && review.status === 'submitted' && review.latest_submission
      ? (await reviewReminderPlan(q, identity.project, task, review, identity.userId, false)).block
      : null;
    return {
      write_result: writeResult,
      assign: rules.opAllowed('task_assign', identity, identity.project, target),
      classify: rules.opAllowed('task_classify', identity, identity.project, target),
      impact: rules.opAllowed('task_impact', identity, identity.project, target),
      impact_proxy: rules.opAllowed('task_impact',identity,identity.project,target) && !target.isDeveloper && identity.userId !== task.assignee_user_id,
      return: rules.opAllowed('task_return', identity, identity.project, target),
      withdraw: rules.opAllowed('task_withdraw', identity, identity.project, target),
      complete: rules.opAllowed('work_task_complete', identity, identity.project, target),
      notify: rules.opAllowed('work_task_notify', identity, identity.project, target),
      submit_review: writeResult,
      review: rules.opAllowed('work_task_review', identity, identity.project, work.reviewTarget(task, memberSide, review)),
      notify_review: canRemind && review.status === 'submitted' && reminderBlock === null,
      notify_review_block: reminderBlock,
      // 平台管理员整理记录（12-08）：编辑与移除；与写端点同一条判定（rules work_task_admin_edit / record_remove）
      admin_edit: rules.opAllowed('work_task_admin_edit', identity, identity.project, { removed: false }),
      admin_remove: canRemove && !removeBlock, admin_remove_block: removeBlock,
    };
  }
  const taskTarget = (task) => ({
    taskStatus: task.handle_status, closeKind: task.close_kind, scopeImpact: task.scope_impact, disposition: task.disposition,
    assigneeUserId: task.assignee_user_id, creatorUserId: task.created_by,
  });
  const taskColumnQuery = `SELECT t.*, COALESCE(u.display_name, u.username) AS assignee_name,
      COALESCE(uc.display_name, uc.username) AS creator_name FROM sysbuild_tasks t
     LEFT JOIN users u ON u.id = t.assignee_user_id
     LEFT JOIN users uc ON uc.id = t.created_by`;
  // 被平台管理员移除的任务按不存在处理（详情、列表与所有写端点）。
  const loadTask = (q, id) => q.get(taskColumnQuery + ' WHERE t.id = ?' + removals.notRemovedSql('t', 'work_task'), [id]);
  async function taskContext(q, id, user) {
    const task = await loadTask(q, id);
    if (!task) throw rules.notFound();
    return { task, context: await projectContext(q, task.project_id, user) };
  }
  async function taskDetail(q, context, task) {
    // 汇总按现任办理人过滤（与 deliveredBefore 按现任办理人判重同一口径）
    const notifyMap = await loadIntentSummaries(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, null, { recipientOfRef: { [task.id]: task.assignee_user_id } });
    const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
    const review = reviewMap[task.id] || emptyTaskReview();
    const rounds = await taskRounds.detail(q,task,context.identity);
    const events = await q.all(`SELECT id,event_type,operator_name,created_at,payload_json FROM sysbuild_events
      WHERE project_id=? AND object_type='work_task' AND object_id=? ORDER BY id DESC`,[task.project_id,task.id]);
    const history = events.map(({payload_json,...event}) => {
      const payload = JSON.parse(payload_json || '{}');
      const allowed = ['reason','text','result_text','close_kind','disposition','disposition_text','kind','scope_impact',
        'work_hours','delay_days','delay_node_id','round_id','round_no','decision','by_proxy','status'];
      const details = Object.fromEntries(allowed.filter(k=>Object.hasOwn(payload,k)).map(k=>[k,payload[k]]));
      return {...event,details};
    });
    return {
      ...task,
      classification_state: taskRounds.classificationState(task,rounds),
      confirm_rounds: rounds,
      history,
      impact_attachments: await work.attachmentsOf(q,task.project_id,'task_impact',task.id),
      item_notifications: await itemNotificationState(q,context,task),
      attachments: await work.attachmentsOf(q, task.project_id, 'work_task', task.id),
      notify_summary: notifyMap[task.id] || summarizeIntents([]),
      review,
      actions: await taskActions(q, context, task, review),
    };
  }
  async function createTask(q, user, projectId, nodeId, input) {
    const result = await q.run(
      'INSERT INTO sysbuild_tasks (project_id, node_id, title, body, handle_status, assignee_user_id, planned_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [projectId, nodeId, input.title, input.body, input.assigneeId === null ? 'unassigned' : 'todo', input.assigneeId, input.plannedOn, Number(user.id)]
    );
    await bind(q, user, projectId, 'work_task', result.lastID, input.attachmentIds);
    await work.emit(q, user, projectId, 'work_task', result.lastID, 'work_task_created', { title: input.title, node_id: nodeId, assignee_user_id: input.assigneeId, planned_on: input.plannedOn, attachment_ids: input.attachmentIds });
    return result.lastID;
  }

  router.get('/sysbuild/projects/:id/tasks', handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    const nodeId = readId(req.query.node, 'node', '阶段', true);
    res.json(await db.withRead(async (q) => {
      const context = await projectContext(q, projectId, req.user);
      const { identity } = context;
      const node = nodeId === null ? null : await q.get('SELECT status FROM sysbuild_nodes WHERE id = ? AND project_id = ?', [nodeId, projectId]);
      if (nodeId !== null && !node) throw rules.notFound();
      const tasks = await q.all(taskColumnQuery + ' WHERE t.project_id = ? AND (? IS NULL OR t.node_id = ?)' + removals.notRemovedSql('t', 'work_task') + ' ORDER BY t.id DESC', [projectId, nodeId, nodeId]);
      const notifyMap = await loadIntentSummaries(q, projectId, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, null, null,
        { recipientOfRef: Object.fromEntries(tasks.map((t) => [t.id, t.assignee_user_id])) });
      const reviewMap = await loadTaskReviewMap(q, projectId);
      const emptyNotify = summarizeIntents([]);
      const rounds = await q.all('SELECT task_id, round_no, status, scope_impact, delay_node_id, delay_days FROM sysbuild_task_confirm_rounds WHERE project_id=? ORDER BY task_id,round_no DESC',[projectId]);
      const currentNodeId = await work.lastInProgressNode(q, projectId);
      const canCreate = node?.status !== 'cancelled' && rules.opAllowed('work_task_create', identity, identity.project, { hasActiveStage: currentNodeId !== null });
      const items = [];
      for (const t of tasks) {
        const review = reviewMap[t.id] || emptyTaskReview();
        items.push({
          ...t,
          classification_state: taskRounds.classificationState(t,rounds.filter(r=>r.task_id===t.id)),
          notify_summary: notifyMap[t.id] || emptyNotify,
          review,
          actions: await taskActions(q, context, t, review),
        });
      }
      return {
        tasks: items,
        assignees: canCreate ? await assigneesOf(q, identity.project) : [],
        default_node_id: canCreate ? currentNodeId : null,
        actions: { create: canCreate },
      };
    }));
  }));
  router.get('/sysbuild/tasks/:id', handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    res.json(await db.withRead(async (q) => {
      const { task, context } = await taskContext(q, id, req.user);
      const detail = await taskDetail(q, context, task);
      // 平台管理员编辑任务时的负责人候选（与新建任务同一口径 assigneesOf）
      return { task: detail, assignees: detail.actions.assign || detail.actions.admin_edit ? await assigneesOf(q, context.identity.project) : [] };
    }));
  }));
  router.post('/sysbuild/tasks/:id/notify', parseJson, handle(async function notifyTaskAssignee(req, res) {
    const id = readId(req.params.id, 'id', '任务');
    const { forceResend } = readNotifyBody(req.body);
    const user = req.user;
    const intentId = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('work_task_notify', identity, identity.project, taskTarget(task));
      requireRevision(req.body,task);
      if (await inFlightIntent(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id))) {
        throw makeError(409, 'SYSBUILD_ALREADY_NOTIFIED', IN_FLIGHT_MESSAGE); // B3：在途发送不放行，force_resend 也一样
      }
      // FB-1c M1（304）：同上——按当前办理人有没有收到过任何一条真正送达的任务通知判（换办理人后旧办理人的记录不挡新办理人），不看最新一条意图的状态。
      if (await deliveredBefore(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id)) && !forceResend) {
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
  router.post('/sysbuild/tasks/:id/submit-review', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body;
    work.onlyFields(body, ['text', 'attachment_ids', 'expected_review_event_id', 'expected_rev', 'impact']);
    const text = readText(body.text, 'text', '自测说明', REVIEW_TEXT_MAX);
    if (text.length < REVIEW_TEXT_MIN) {
      throw invalid(`自测说明至少填写 ${REVIEW_TEXT_MIN} 个字，请写明改了什么、怎么自测的、提出人去哪里验收`, 'text');
    }
    const attachmentIds = work.readAttachmentIds(body.attachment_ids);
    // B2（预筛 MED-1 / 298 M5）/ FB-1c H2（304）：expected_review_event_id = 提交者打开表单时看到的「最新复核状态事件编号」（review.latest_review_event_id：提交、到位、退回三种事件都会推进它）。
    //   只有任务从未有过复核事件时可以省略（或传 null）；已有复核事件（待复核期间、或被退回之后）必须带它且与当前最新一致，否则 409——
    //   双击 / 重复点击 / 别人刚提交过，或「待复核期间打开表单、需求方随后退回、再发出退回前准备的请求」，都不会再开出新一轮。
    const expectedReview = readExpectedReviewEvent(body);
    const user = req.user;
    const result = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('work_task_result', identity, identity.project, taskTarget(task));
      requireRevision(body, task);
      const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
      const current = reviewMap[task.id] || emptyTaskReview();
      const latestReviewId = current.latest_review_event_id;
      if (latestReviewId !== null && expectedReview === undefined) {
        throw invalid('任务已有验收记录，再次提交须带 expected_review_event_id（最新验收状态事件的编号，见任务的 review.latest_review_event_id）', 'expected_review_event_id');
      }
      if (expectedReview !== undefined && expectedReview !== latestReviewId) {
        throw invalidState('这条任务的验收状态已变化（可能已被提交、退回或处理），请刷新后再提交', 'expected_review_event_id');
      }
      const round = current.rounds + 1;
      if (has(body,'impact')) await saveImpact(q,user,task,context,body.impact,true);
      else await saveHandling(q, task, { handle_status: 'in_review' });
      const bound = await bind(q, user, task.project_id, 'work_task', id, attachmentIds);
      await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_review_submitted', {
        round, text, attachment_ids: bound,
      });
      return { task: await taskDetail(q, context, await loadTask(q, id)) };
    });
    res.json(result);
  }));
  router.post('/sysbuild/tasks/:id/review', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body;
    work.onlyFields(body, ['decision', 'text', 'attachment_ids', 'expected_submission_event_id', 'expected_rev']);
    if (body.decision !== 'approve' && body.decision !== 'reject') {
      throw invalid('请选择验收结论（验收通过或退回重改）', 'decision');
    }
    const note = body.decision === 'reject'
      ? readText(body.text, 'text', '退回修改说明', REASON_MAX)
      : optionalReason(body, 'text', '验收备注', REASON_MAX);
    const attachmentIds = work.readAttachmentIds(body.attachment_ids);
    const expectedSubmission = readExpectedSubmission(body, true); // B2：复核必带您看到的那次提交的事件编号
    const user = req.user;
    const result = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity, memberSide } = context;
      const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
      const current = reviewMap[task.id] || emptyTaskReview();
      // Q3：复核资格 = rules.work_task_review（403 先于项目状态 409 先于任务 / 复核状态 409，次序由 assertOp 固定）。
      rules.assertOp('work_task_review', identity, identity.project, work.reviewTarget(task, memberSide, current));
      requireRevision(body, task);
      // B2：复核绑定本轮——提交者在复核期间再次提交（或已被别人处理）后，旧页面上的批准 / 退回不能落到新一轮上。
      if (current.latest_submission === null || expectedSubmission !== current.latest_submission.event_id) {
        throw invalidState('这条任务的提交已更新，请刷新后按最新提交验收', 'expected_submission_event_id');
      }
      const bound = await bind(q, user, task.project_id, 'work_task', id, attachmentIds);
      const round = current.rounds || 1;
      if (body.decision === 'reject') {
        await saveHandling(q, task, { handle_status: 'rework' });
        await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_review_rejected', {
          round, text: note, attachment_ids: bound,
        });
        return { task: await taskDetail(q, context, await loadTask(q, id)) };
      }
      const subText = current.latest_submission?.text || '';
      const combined = note
        ? (subText ? `${subText}（验收意见：${note}）` : `验收意见：${note}`)
        : (subText || '提出人已验收通过');
      // B9（预筛 LOW-6）：按码点截断（含 emoji 等代理对的字符不能被切成半个）。
      const combinedChars = Array.from(combined);
      const finalText = combinedChars.length > REASON_MAX ? combinedChars.slice(0, REASON_MAX - 1).join('') + '…' : combined;
      await markDone(q, task, finalText, identity.userId);
      await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_review_approved', {
        round, text: note, attachment_ids: bound,
      });
      await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_resolved', {
        status: 'done', text: finalText, attachment_ids: bound, via: 'review_approve',
      });
      return { task: await taskDetail(q, context, await loadTask(q, id)) };
    });
    res.json(result);
  }));
  // 补充方案 F5：查询任务通知的钉钉已读。kind = assignee（通知办理人）| review（提醒提出人验收）| 事项通知种类（triage / impact_request / impact_ready / confirm / result / confirm_result）；
  //   user_id 指定收件人。不传时：assignee / review 取任务当前的办理人 / 提出人；事项通知种类只有唯一收件人才取它，否则 400「请指定收件人」（字段 user_id）。
  //   查的是该收件人最近一次送达的那条（triage / result 只看环节切换之后的）；能看到这条任务的人都可以查（与系统迭代一致）。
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
      } else if (body.kind === 'review') {
        const review = (await loadTaskReviewMap(q, task.project_id, task.id))[task.id] || emptyTaskReview();
        purpose = notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY; refType = notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION;
        refId = review.latest_submission ? review.latest_submission.event_id : null;
        recipient = recipient ?? task.created_by;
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
    const { forceResend, expectedSubmission } = readNotifyBody(req.body, true);
    const user = req.user;
    const intentIds = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('task_notify_review', identity, identity.project, taskTarget(task));
      requireRevision(req.body,task);
      const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
      const current = reviewMap[task.id] || emptyTaskReview();
      if (current.status !== 'submitted') {
        throw invalidState('请先提交自测说明，再发送验收提醒');
      }
      // FB-2e B2（310 H1）：带了页面所见的那一轮提交事件编号就必须与当前轮一致——弹窗打开后任务进入下一轮并已提醒，旧弹窗再确认不能对新一轮重发（含 force_resend）。
      //   放在 reviewReminderPlan 与建意图之前；不带 = 沿用现状。
      if (expectedSubmission !== undefined && expectedSubmission !== current.latest_submission?.event_id) {
        throw invalidState('这条任务的提交已更新，请刷新后按最新提交处理', 'expected_submission_event_id');
      }
      // B3（预筛 MED-2 / 298 M2）/ FB-1c H1 + M2：按「本轮提交事件编号 + 收件人」逐人判重（与读接口 actions.notify_review 同一份 reviewReminderPlan）：
      //   提醒意图的 ref 就是本轮提交事件编号，第一轮的在途 / 已送达记录不影响第二轮；本轮已送达且没传 force_resend → 不重复发；有在途发送的人一律不发，force_resend 也不绕过。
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
      work.onlyFields(body, ['title', 'body', 'attachment_ids', 'assignee_user_id', 'planned_on']);
      const input = {
        title: readText(body.title, 'title', '任务标题', TITLE_MAX),
        body: optionalReason(body, 'body', '任务内容', BODY_MAX),
        assigneeId: readId(body.assignee_user_id, 'assignee_user_id', '任务负责人', true),
        plannedOn: planDay(body.planned_on),
        attachmentIds: work.readAttachmentIds(body.attachment_ids),
      };
      const user = req.user;
      const result = await db.withWriteTxn(async (q) => {
        const node = fromNode ? await q.get('SELECT id, project_id, status FROM sysbuild_nodes WHERE id = ?', [id]) : null;
        if (fromNode && !node) throw rules.notFound();
        const pid = node ? node.project_id : id;
        const context = await projectContext(q, pid, user);
        const currentNodeId = await work.lastInProgressNode(q, pid);
        rules.assertOp('work_task_create', context.identity, context.identity.project, { hasActiveStage: currentNodeId !== null });
        // 只能加在进行中或未开始的阶段（用户 12-10）：已完成、已取消的阶段不再新增任务
        if (node && !['in_progress', 'not_started'].includes(node.status)) throw invalidState('该阶段已结束，不能新增任务', 'node_id');
        if (input.assigneeId !== null && !(await assigneesOf(q, context.identity.project, input.assigneeId)).length) {
          throw invalid('任务负责人须是本项目可办理的成员或项目经理', 'assignee_user_id');
        }
        const taskId = await createTask(q, user, pid, node ? node.id : currentNodeId, input);
        return { task: await taskDetail(q, context, await loadTask(q, taskId)) };
      });
      res.status(201).json(result);
    });
  }
  router.post('/sysbuild/projects/:id/tasks', parseJson, createTaskHandler(false));
  router.post('/sysbuild/nodes/:id/tasks', parseJson, createTaskHandler(true));
  function requireRevision(body, task) {
    if (!Number.isSafeInteger(body?.expected_rev) || body.expected_rev < 1) throw invalid('须带上页面所见的任务版本', 'expected_rev');
    if (body.expected_rev !== task.rev) throw invalidState('任务已变化，请刷新后再操作', 'expected_rev');
  }
  function classification(body) {
    const disposition = body.disposition === undefined ? 'now' : body.disposition;
    if (!ENUMS.taskDisposition.includes(disposition)) throw invalid('请选择任务去向', 'disposition');
    const kind = body.kind ?? null;
    if (!ENUMS.taskKind.includes(kind) && !(disposition === 'answered' && kind === null)) throw invalid('请选择任务类型', 'kind');
    const defaults = { bug:'in_scope', config:'in_scope', feature:'increase' };
    const scope = body.scope_impact === undefined ? defaults[kind] ?? null : body.scope_impact;
    if (!ENUMS.taskScopeImpact.includes(scope) && !(disposition === 'answered' && scope === null)) throw invalid('请选择范围影响', 'scope_impact');
    const text = optionalReason(body, 'disposition_text', '去向说明');
    if (['no','answered'].includes(disposition) && !text) throw invalid('请填写不做原因或答复内容', 'disposition_text');
    return {kind, scope_impact:scope, disposition, disposition_text:text};
  }
  router.post('/sysbuild/tasks/:id/classify', parseJson, handle(async (req,res) => {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body;
    work.onlyFields(body,['expected_rev','kind','scope_impact','disposition','disposition_text']);
    const result = await db.withWriteTxn(async q => {
      const {task,context} = await taskContext(q,id,req.user);
      const uid = context.identity.userId;
      rules.assertOp('task_classify',context.identity,context.identity.project,taskTarget(task));
      requireRevision(body,task);
      if (task.close_kind === 'disposition' && body.disposition === undefined) {
        throw invalid('已按去向关闭的任务改判时须明确选择去向','disposition');
      }
      const input = classification(body);
      const decrease = input.scope_impact === 'decrease';
      if (task.handle_status === 'done' && (input.disposition !== 'now' || decrease)) throw invalidState('已完成任务只能定为本期做，不能移出范围');
      if (task.handle_status === 'in_review' && decrease && input.disposition === 'now') throw invalidState('请先处理本轮验收或选择其他去向');
      const last = await q.get("SELECT status FROM sysbuild_task_confirm_rounds WHERE task_id=? AND status IN ('agreed','declined','recorded') ORDER BY round_no DESC LIMIT 1",[id]);
      if (last?.status === 'agreed' && input.scope_impact !== task.scope_impact) throw invalidState('范围影响已确认，如需纠正请另提一条任务');
      const {stamp} = await q.get("SELECT datetime('now','localtime') AS stamp");
      const next = {...task,...input, classified_at:stamp,classified_by:uid};
      if (decrease) {
        next.prior_assignee_user_id = task.assignee_user_id ?? task.prior_assignee_user_id;
        next.assignee_user_id = null;
        next.delay_node_id = null;
        next.delay_days = null;
      } else if (task.scope_impact === 'decrease') {
        next.assignee_user_id = task.prior_assignee_user_id;
        next.prior_assignee_user_id = null;
      }
      if (input.disposition !== 'now') {
        Object.assign(next,{handle_status:'closed',close_kind:'disposition',result_text:input.disposition_text || '留到下一期',resolved_by:uid,resolved_at:stamp});
      } else if (decrease || ['closed','na','returned'].includes(task.handle_status)) {
        Object.assign(next,{handle_status:decrease ? 'na' : next.assignee_user_id ? 'todo' : 'unassigned',close_kind:null,result_text:null,resolved_by:null,resolved_at:null});
      }
      const round = await taskRounds.sync(q, req.user, next);
      if (decrease && round?.status === 'recorded' && input.disposition === 'now') {
        Object.assign(next,{handle_status:'closed',close_kind:'scope_removed',result_text:'本期移出范围（范围确认前记录）',resolved_by:uid,resolved_at:stamp});
      }
      const change = await q.run(`UPDATE sysbuild_tasks SET kind = ?, scope_impact = ?, disposition = ?, disposition_text = ?,
        classified_at = ?, classified_by = ?, handle_status = ?, assignee_user_id = ?, prior_assignee_user_id = ?,
        close_kind = ?, result_text = ?, resolved_by = ?, resolved_at = ?, delay_node_id = ?, delay_days = ?,
        updated_at = ?, rev = rev + 1 WHERE id = ? AND rev = ? AND handle_status = ?`, [
        next.kind,next.scope_impact,next.disposition,next.disposition_text,stamp,uid,next.handle_status,next.assignee_user_id,next.prior_assignee_user_id,
        next.close_kind,next.result_text,next.resolved_by,next.resolved_at,next.delay_node_id,next.delay_days,stamp,id,task.rev,task.handle_status
      ]);
      const stored = await loadTask(q,id);
      const check = ['disposition','kind','scope_impact','handle_status','close_kind','result_text','resolved_by','resolved_at','assignee_user_id','prior_assignee_user_id'];
      if (change.changes !== 1 || stored?.rev !== task.rev+1 || check.some(k=>stored[k] !== next[k])) throw invalidState('任务已变化，请刷新');
      await work.emit(q,req.user,task.project_id,'work_task',id,'task_classified',{before:task.disposition, ...input});
      if (next.handle_status === 'closed') await work.emit(q,req.user,task.project_id,'work_task',id,'task_closed',{close_kind:next.close_kind,result_text:next.result_text});
      else if (task.handle_status === 'closed') await work.emit(q,req.user,task.project_id,'work_task',id,'task_reopened',{close_kind:task.close_kind,result_text:task.result_text});
      return {task:await taskDetail(q,context,stored)};
    });
    res.json(result);
  }));
  async function saveImpact(q, user, task, context, body, submit = false) {
    const id = task.id;
    const uid = context.identity.userId;
    const developer = context.developer?.userId === uid;
    rules.assertOp('task_impact',context.identity,context.identity.project,{...taskTarget(task),isDeveloper:developer});
    if (!submit) requireRevision(body,task);
    const done = task.handle_status === 'done';
    const proxy = uid !== task.assignee_user_id && !developer;
    const fields = ['work_hours'];
    if (!submit) fields.push('expected_rev');
    if (!done) fields.push('delay_node_id','delay_days');
    if (proxy) fields.push('attachment_ids');
    work.onlyFields(body,fields);
    const hasDate = has(body,'delay_days');
    if (hasDate !== has(body,'delay_node_id')) throw invalid('顺延须同时指定阶段和天数','delay_days');
    if (!has(body,'work_hours') && !hasDate) throw invalid('请填写工时或日期影响','work_hours');
    const hours = has(body,'work_hours') ? hoursOf(body.work_hours) : task.work_hours;
    const delayNode = hasDate ? readId(body.delay_node_id,'delay_node_id','受影响阶段',true) : task.delay_node_id;
    const days = hasDate ? body.delay_days : task.delay_days;
    if ((days === null) !== (delayNode === null) || (days !== null && (!Number.isSafeInteger(days) || days < 1 || days > 3650))) {
      throw invalid('不影响日期时两项都留空，顺延天数须为 1 至 3650 的整数','delay_days');
    }
    if (delayNode !== null && !await q.get('SELECT id FROM sysbuild_nodes WHERE id=? AND project_id=?',[delayNode,task.project_id])) throw invalid('请选择本项目受影响的阶段','delay_node_id');
    const ids = work.readAttachmentIds(body.attachment_ids);
    if (proxy) {
      await verifyScreenshot(q,ids);
      await bind(q,user,task.project_id,'task_impact',id,ids);
    }
    if (!done && (task.delay_days !== days || task.delay_node_id !== delayNode)) {
      await taskRounds.sync(q,user,{...task,delay_days:days,delay_node_id:delayNode});
    }
    const changed = done
      ? await q.run(`UPDATE sysbuild_tasks SET work_hours = ?, updated_at = datetime('now','localtime'),
          rev = rev + 1 WHERE id = ? AND rev = ? AND handle_status = 'done'`,[hours,id,task.rev])
      : await q.run(`UPDATE sysbuild_tasks SET handle_status = ?, work_hours = ?, delay_node_id = ?, delay_days = ?, impact_by = ?, impact_at = datetime('now','localtime'),
          updated_at = datetime('now','localtime'), rev = rev + 1 WHERE id = ? AND rev = ? AND handle_status = ?`,[submit?'in_review':task.handle_status,hours,delayNode,days,uid,id,task.rev,task.handle_status]);
    const stored = await loadTask(q,id);
    if (changed.changes !== 1 || stored?.rev !== task.rev+1 || stored.handle_status !== (submit?'in_review':task.handle_status) || stored.work_hours !== hours || stored.delay_node_id !== delayNode || stored.delay_days !== days) throw invalidState('任务已变化，请刷新');
    await work.emit(q,user,task.project_id,'work_task',id,'task_impact_reported',{work_hours:hours,delay_node_id:delayNode,delay_days:days,by_proxy:proxy,attachment_ids:ids});
    return stored;
  }
  router.post('/sysbuild/tasks/:id/impact', parseJson, handle(async (req,res) => {
    const id = readId(req.params.id,'id','任务');
    const result = await db.withWriteTxn(async q => {
      const {task,context} = await taskContext(q,id,req.user);
      const stored = await saveImpact(q,req.user,task,context,req.body);
      return {task:await taskDetail(q,context,stored)};
    });
    res.json(result);
  }));
  async function saveHandling(q, task, next) {
    const row = { ...task, ...next };
    const updated = await q.run(
      `UPDATE sysbuild_tasks SET handle_status = ?, assignee_user_id = ?, close_kind = ?, result_text = ?,
        resolved_by = ?, resolved_at = ?, updated_at = datetime('now','localtime'), rev = rev + 1
        WHERE id = ? AND rev = ? AND handle_status = ?`,
      [row.handle_status, row.assignee_user_id, row.close_kind, row.result_text, row.resolved_by, row.resolved_at,
        task.id, task.rev, task.handle_status]
    );
    const stored = await loadTask(q, task.id);
    if (updated.changes !== 1 || !stored || stored.rev !== task.rev + 1 || Object.keys(next).some(k => stored[k] !== row[k])) {
      throw invalidState('任务已变化，请刷新后再操作', 'expected_rev');
    }
    return stored;
  }
  const handlingFields = {
    assign: ['assignee_user_id'], return: ['reason'], withdraw: ['reason'],
  };
  for (const action of Object.keys(handlingFields)) {
    router.post('/sysbuild/tasks/:id/' + action, parseJson, handle(async (req, res) => {
      const id = readId(req.params.id, 'id', '任务');
      work.onlyFields(req.body, ['expected_rev', ...handlingFields[action]]);
      const user = req.user;
      const result = await db.withWriteTxn(async q => {
        const { task, context } = await taskContext(q, id, user);
        const identity = context.identity;
        rules.assertOp('task_' + action, identity, identity.project, taskTarget(task));
        requireRevision(req.body, task);
        let stored;
        if (action === 'assign') {
          const assignee = readId(req.body.assignee_user_id, 'assignee_user_id', '任务负责人');
          if (!(await assigneesOf(q, identity.project, assignee)).length) throw invalid('请选择本项目可办理的成员', 'assignee_user_id');
          stored = await saveHandling(q, task, { assignee_user_id: assignee, handle_status: task.handle_status === 'rework' ? 'rework' : 'todo' });
          if (task.assignee_user_id !== assignee) {
            const stale = (await intentSkip.openIntentsOf(q, task.project_id, 'work_task', id)).filter(i => i.recipient_user_id === task.assignee_user_id);
            await intentSkip.skipIntents(q, user, task.project_id, stale, '任务已改派');
          }
          await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_assigned', { before: task.assignee_user_id, after: assignee });
        } else if (action === 'return') {
          const reason = req.body.reason;
          if (!['needs_classification', 'suggest_no', 'wrong_assignee'].includes(reason)) throw invalid('请选择交回原因', 'reason');
          stored = await saveHandling(q, task, { handle_status: 'returned' });
          await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_returned', { reason });
        } else {
          const reason = readText(req.body.reason, 'reason', '撤销原因', REASON_MAX);
          const { stamp } = await q.get("SELECT datetime('now','localtime') AS stamp");
          stored = await saveHandling(q, task, { handle_status:'closed', close_kind:'withdrawn', result_text:reason, resolved_by:identity.userId, resolved_at:stamp });
          await taskRounds.sync(q,user,stored);
          await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_withdrawn', { reason });
        }
        return { task: await taskDetail(q, context, stored) };
      });
      res.json(result);
    }));
  }
  async function markDone(q, task, resultText, uid) {
    const { stamp } = await q.get("SELECT datetime('now','localtime') AS stamp");
    return saveHandling(q, task, { handle_status: 'done', result_text: resultText, resolved_by: uid, resolved_at: stamp });
  }
  router.post('/sysbuild/tasks/:id/result', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body;
    work.onlyFields(body, ['status', 'text', 'attachment_ids', 'expected_rev', 'expected_review_event_id']);
    if (body.status !== 'done') throw invalid('请使用交回或撤销对应的操作', 'status');
    const note = optionalReason(body, 'text', '完成说明');
    const attachments = work.readAttachmentIds(body.attachment_ids);
    const expected = readExpectedReviewEvent(body);
    const data = await db.withWriteTxn(async q => {
      const {task,context} = await taskContext(q,id,req.user);
      rules.assertOp('work_task_complete', context.identity, context.identity.project, taskTarget(task));
      requireRevision(body, task);
      const review = await work.latestReviewState(q,task.project_id,task);
      if (review.latest_review_event_id !== null && expected === undefined) throw invalid('请带上所见的验收事件', 'expected_review_event_id');
      if (expected !== undefined && expected !== review.latest_review_event_id) throw invalidState('验收提交已变化，请刷新');
      const bound = await bind(q, req.user, task.project_id, 'work_task', id, attachments);
      const stored = await markDone(q,task,note,context.identity.userId);
      await work.emit(q,req.user,task.project_id,'work_task',id,'work_task_resolved',{status:'done',text:note,attachment_ids:bound,via:'direct'});
      return {task:await taskDetail(q,context,stored)};
    });
    res.json(data);
  }));
  function readExpected(body, fields) {
    const expected = body.expected;
    if (!expected || typeof expected !== 'object' || Array.isArray(expected)) throw invalid('须带页面所见的原值（expected）', 'expected');
    work.onlyFields(expected, fields);
    for (const f of fields) if (!has(expected, f)) throw invalid('页面所见的原值缺少 ' + f, 'expected');
    return expected;
  }
  const sameValue = (a, b) => (a === undefined ? null : a) === (b === undefined ? null : b);
  router.post('/sysbuild/tasks/:id/admin-edit', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body;
    const fields = ['title', 'assignee_user_id', 'planned_on'];
    work.onlyFields(body, [...fields, 'reason', 'expected', 'expected_rev']);
    const reason = readText(body.reason, 'reason', '修改原因', REASON_MAX);
    const expected = readExpected(body, fields);
    const patch = {};
    if (has(body, 'title')) patch.title = readText(body.title, 'title', '任务标题', TITLE_MAX);
    if (has(body, 'assignee_user_id')) patch.assignee_user_id = readId(body.assignee_user_id, 'assignee_user_id', '任务负责人');
    if (has(body, 'planned_on')) patch.planned_on = planDay(body.planned_on);
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('work_task_admin_edit', identity, identity.project, { removed: false });
      requireRevision(body, task);
      if (fields.some((f) => !sameValue(expected[f], task[f]))) throw invalidState('这条任务已被修改，请刷新后再改', 'expected');
      const changes = {};
      for (const f of Object.keys(patch)) if (!sameValue(patch[f], task[f])) changes[f] = { from: task[f] ?? null, to: patch[f] };
      if (Object.keys(changes).length === 0) throw invalid('没有要修改的内容', 'title');
      if (changes.assignee_user_id) {
        rules.assertOp('task_assign', identity, identity.project, taskTarget(task));
        const candidate = await assigneesOf(q, identity.project, patch.assignee_user_id);
        if (!candidate.length) throw invalid('任务负责人须是本项目可办理的成员或项目经理', 'assignee_user_id');
        changes.assignee_user_id.from_name = task.assignee_name ?? null;
        changes.assignee_user_id.to_name = candidate[0].name;
      }
      const next = { title: task.title, assignee_user_id: task.assignee_user_id, planned_on: task.planned_on };
      for (const f of Object.keys(changes)) next[f] = patch[f];
      const status = changes.assignee_user_id && ['unassigned','returned'].includes(task.handle_status) ? 'todo' : task.handle_status;
      const up = await q.run(`UPDATE sysbuild_tasks SET title = ?, assignee_user_id = ?, planned_on = ?, handle_status = ?,
        updated_at = datetime('now','localtime'), rev = rev + 1 WHERE id = ? AND rev = ? AND handle_status = ?`,
        [next.title,next.assignee_user_id,next.planned_on,status,id,task.rev,task.handle_status]);
      const stored = await loadTask(q,id);
      if (up.changes !== 1 || stored?.rev !== task.rev+1 || stored.handle_status !== status || fields.some(f => stored[f] !== next[f])) throw invalidState('这条任务已被修改，请刷新后再改');
      if (changes.assignee_user_id) {
        // 换办理人：原办理人待发的任务通知记为无需发送（codex 371 M-7）；不自动通知新办理人，沿用手动提醒
        const stale = (await intentSkip.openIntentsOf(q, task.project_id, 'work_task', id)).filter((it) => it.recipient_user_id === task.assignee_user_id);
        changes.assignee_user_id.skipped_intents = await intentSkip.skipIntents(q, user, task.project_id, stale, '任务已改由他人办理');
      }
      await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_admin_edited', { changes, reason, by_super_admin: true });
      return { task: await taskDetail(q, context, await loadTask(q, id)) };
    });
    res.json(out);
  }));

  registerTaskConfirm({ router, parseJson, handle, db, taskContext, requireRevision, loadTask, taskDetail });
  registerTaskSummary({ router, handle, db, projectContext, loadIntentSummaries, summarizeIntents });
  const itemNotificationState = registerItemNotify({router,parseJson,handle,db,notifier,taskContext,requireRevision,accessOptions,
    loadIntentSummaries,summarizeIntents,deliveredBefore,inFlightIntent,loadIntentRow});
  return { router };
}

module.exports = { createWorkRoutes };

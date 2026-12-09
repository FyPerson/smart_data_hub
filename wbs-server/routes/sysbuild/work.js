'use strict';

const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const { ENUMS } = require('./schema');
const { operatorNameOf } = require('./confirm-core');
const { readId, readText } = require('./membership-people');
const { effectiveOverallVersionId } = require('./packages');
const work = require('./work-core');
const workNotify = require('./work-notify');
const notifyCore = require('./notify-core');
const removals = require('./removals');
const intentSkip = require('./intent-skip');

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
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) throw invalid('工时须为非负数字', 'estimated_hours');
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

function opinionTarget(context, opinion, approval) {
  const pmUserId = context.identity.project?.pm_user_id;
  const hasPm = pmUserId !== null && pmUserId !== undefined;
  return {
    opinionStatus: opinion?.status,
    authorUserId: opinion?.author_user_id,
    hasPm,
    pmIsSelf: hasPm && Number(pmUserId) === Number(context.identity.userId),
    isDevResponsible: context.developer?.userId === context.identity.userId,
    isCutResponsible: approval?.responsible?.userId === context.identity.userId,
    hasCutResponsible: !!approval?.responsible, // 平台管理员代办表态的前置：该部门有现任负责人
    cutStatus: approval?.row?.status,
    // 作废闸门（rules OPINION_VOID_GATED）：意见行须带 void_event_id 列（removals.opinionVoidColumn）；没带 = undefined = 事实未知，闸门拒绝。
    opinionVoided: opinion && Object.hasOwn(opinion, 'void_event_id') ? opinion.void_event_id !== null : undefined,
  };
}
// 开发评估的登记方式：平台管理员代办（不要求截图，2026-11-27 用户定）、PM 代录（须带截图）、开发负责人本人。
//   平台管理员先判：他兼任本项目 PM（比如接管之后）时仍按管理员代办，不因为成了 PM 反而要补截图（codex 290 号 HIGH）；
//   他本人就是现任开发负责人时算本人评估。其余人的判定与原来相同：PM 与参与方身份互斥，是 PM 即代录，否则只可能是开发负责人本人。
function assessModeOf(identity, target) {
  if (rules.canProxyAsSuperAdmin(identity) && !target.isDevResponsible) return 'admin';
  if (identity.isPm) return 'proxy';
  return 'dev';
}

function opinionActions(context, opinion) {
  const { identity } = context;
  const target = opinionTarget(context, opinion);
  const assess = rules.opAllowed('opinion_assess', identity, identity.project, target);
  return {
    triage: rules.opAllowed('opinion_triage', identity, identity.project, target),
    assess,
    assess_mode: assess ? assessModeOf(identity, target) : null,
    dispose: rules.opAllowed('opinion_dispose', identity, identity.project, target),
    cut_withdraw: rules.opAllowed('opinion_cut_withdraw', identity, identity.project, target),
    notify_triage: rules.opAllowed('opinion_notify_triage', identity, identity.project, target),
    // 平台管理员整理记录（12-08）：编辑、作废、移除。作废与移除另有引用阻断（派生了任务、删减审批中、已计入范围调整），读接口只给是否有权，阻断原因在写端点返回。
    admin_edit: rules.opAllowed('opinion_admin_edit', identity, identity.project, { removed: false }),
    void: rules.opAllowed('opinion_void', identity, identity.project, { removed: false, voided: target.opinionVoided !== false, blocker: null }),
    admin_remove: rules.opAllowed('record_remove', identity, identity.project, { removed: false, blocker: null }),
  };
}

// FB-1e L1（306）/ L-1：时间字段按「时刻取最大值」，不按意图编号取遇到的第一条——旧意图可以在新意图之后才补发 / 重试，编号次序与处理时刻会相反。
//   时刻都是 datetime('now','localtime') 写的同一格式文本（YYYY-MM-DD HH:MM:SS），可直接比字典序。status 仍按「最新创建（编号最大）的意图」判（rows 按编号新到旧，rows[0]），口径与时间字段分开。
//   skippedAttemptAt = { 意图编号: 该意图最后一次非跳过尝试的时刻 }（调用方从 send_intent_attempted 事件取，见 skippedAttemptTimes）：已被跳过的意图，updated_at 已被跳过那次覆盖，
//   此前真实发生过的尝试时刻只存在于事件里；事件里取不到（旧数据没有事件、事件载荷损坏）就记为不可得——该意图不参与 last_attempt_at，不拿被覆盖的 updated_at 充数。
function summarizeIntents(rows, skippedAttemptAt) {
  if (!Array.isArray(rows) || rows.length === 0) {
    return { status: 'none', sent_count: 0, attempt_count: 0, last_sent_at: null, last_attempt_at: null, last_error: null };
  }
  const isSkipped = (row) => row.status === 'sent' && typeof row.last_error === 'string' && row.last_error.startsWith('无需发送：');
  const isDelivered = (row) => row.status === 'sent' && !isSkipped(row);
  const later = (a, b) => (a === null || (b !== null && b > a) ? b : a);
  let sentCount = 0;
  let attemptCount = 0;
  let lastSentAt = null;
  let lastAttemptAt = null;
  for (const row of rows) {
    if (isDelivered(row)) {
      sentCount += 1;
      lastSentAt = later(lastSentAt, row.updated_at || row.created_at || null);
    }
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
  work.onlyFields(body, allowExpectedSubmission ? ['force_resend', 'expected_submission_event_id'] : ['force_resend']);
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

  // 被平台管理员移除的意见按不存在处理（详情与所有写端点 404）；作废的仍可读，带 void_event_id 供作废闸门判定。
  const loadOpinion = (q, id) => q.get(`SELECT o.*, ${removals.opinionVoidColumn('o')} FROM sysbuild_opinions o WHERE o.id = ?${removals.notRemovedSql('o', 'opinion')}`, [id]);
  async function opinionContext(q, id, user) {
    const opinion = await loadOpinion(q, id);
    if (!opinion) throw rules.notFound();
    const context = await projectContext(q, opinion.project_id, user);
    return { opinion, context };
  }

  async function opinionDetail(q, context, opinion) {
    const attachments = await work.attachmentsOf(q, opinion.project_id, 'opinion', opinion.id);
    const assessmentAttachments = await work.attachmentsOf(q, opinion.project_id, 'opinion_assessment', opinion.id);
    const approvals = opinion.cut_scope_version_id === null ? [] : await cutRowsOf(q, opinion);
    for (const row of approvals) {
      const responsible = opinion.status === 'cut_approval' ? await work.responsibleUser(q, opinion.project_id, row.party_id) : null;
      row.can_decide = rules.opAllowed('opinion_cut_decide', context.identity, context.identity.project, opinionTarget(context, opinion, { row, responsible }));
      row.decide_mode = row.can_decide ? (responsible?.userId === context.identity.userId ? 'self' : 'admin') : null; // admin = 平台管理员代办
      row.by_admin_proxy = await cutDecidedByProxy(q, row);
      // 代办表单要写明代的是谁，并把这位负责人的授权编号带回来由写端复核（期间换了负责人就拒绝，codex 290 / 292 号）。只在可代办时给。
      row.proxy_for = row.decide_mode === 'admin'
        ? { delegation_id: responsible.delegationId, name: (await q.get('SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ?', [responsible.userId]))?.name ?? null }
        : null;
    }
    // 开发意见是不是平台管理员代办的：库里与 PM 代录同记为 proxy，区别只在评估事件里（by_super_admin）。
    let assessmentByAdmin = false;
    if (opinion.assessment_source === 'proxy') {
      const event = await q.get(
        "SELECT payload_json FROM sysbuild_events WHERE project_id = ? AND object_type = 'opinion' AND object_id = ? AND event_type = 'opinion_assessed' ORDER BY id DESC LIMIT 1",
        [opinion.project_id, opinion.id]
      );
      try { assessmentByAdmin = !!event && JSON.parse(event.payload_json)?.by_super_admin === true; } catch (_) { assessmentByAdmin = false; }
    }
    const task = opinion.outcome === 'now'
      ? await q.get(`SELECT id, node_id FROM sysbuild_tasks WHERE project_id = ? AND source_opinion_id = ?${removals.notRemovedSql('sysbuild_tasks', 'work_task')}`, [opinion.project_id, opinion.id]) : null;
    const notifyMap = await loadIntentSummaries(q, opinion.project_id, notifyCore.PURPOSES.OPINION_TRIAGE, notifyCore.REF_TYPES.OPINION, opinion.id, Number(context.identity.project.pm_user_id));
    const triageNotifySummary = notifyMap[opinion.id] || summarizeIntents([]);
    const voidRow = opinion.void_event_id === null || opinion.void_event_id === undefined ? null : await removals.voidOf(q, opinion.id);
    return {
      ...opinion,
      // 平台管理员作废（12-08）：原因、时间、操作人；未作废为 null
      voided: voidRow ? { reason: voidRow.reason, at: voidRow.at, by: voidRow.by_name } : null,
      assessment_by_admin: assessmentByAdmin,
      attachments,
      assessment_attachments: assessmentAttachments,
      approvals,
      task: task || null,
      triage_notify_summary: triageNotifySummary,
      actions: opinionActions(context, opinion),
    };
  }
  // recipientUserId：只汇总发给这个人的意图（意见初判提醒按现任 PM 判，换 PM 后旧收件人的记录不挡新 PM，B3）；
  async function loadIntentSummaries(q, projectId, purpose, refType, refId = null, recipientUserId = null) {
    const rows = await q.all(
      `SELECT id, ref_id, recipient_user_id, status, attempts, last_error, created_at, updated_at
         FROM sysbuild_send_intents
        WHERE project_id = ? AND purpose = ? AND ref_type = ? AND (? IS NULL OR ref_id = ?) AND (? IS NULL OR recipient_user_id = ?)
        ORDER BY id DESC`,
      [projectId, purpose, refType, refId, refId, recipientUserId, recipientUserId]
    );
    const grouped = Object.create(null);
    for (const row of rows) (grouped[row.ref_id] ??= []).push(row);
    const skippedAt = await skippedAttemptTimes(q, projectId, rows);
    const out = Object.create(null);
    for (const key of Object.keys(grouped)) {
      out[key] = summarizeIntents(grouped[key], skippedAt);
    }
    return out;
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
    return out;
  }
  // FB-1c M1（304）：这个收件人在这个对象上有没有收到过任何一条真正送达的通知（status = sent 且不是「无需发送」的跳过）。
  //   「需确认重发」按它判，不看最新一条意图的状态——确认重发后那次失败了，下一次未确认的请求仍然要求确认；列表仍用 summarizeIntents 显示最近一次尝试的结果。
  async function deliveredBefore(q, projectId, purpose, refType, refId, recipientUserId) {
    return !!(await q.get(
      `SELECT id FROM sysbuild_send_intents
        WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?
          AND status = 'sent' AND (last_error IS NULL OR last_error NOT LIKE '无需发送：%') LIMIT 1`,
      [projectId, purpose, refType, refId, recipientUserId]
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
  async function inFlightIntent(q, projectId, purpose, refType, refId, recipientUserId) {
    return q.get(
      `SELECT id FROM sysbuild_send_intents
        WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?
          AND status = 'pending' AND created_at > datetime('now','localtime', ?) LIMIT 1`,
      [projectId, purpose, refType, refId, recipientUserId, `-${notifyCore.RESEND_PENDING_MINUTES} minutes`]
    );
  }
  const IN_FLIGHT_MESSAGE = '上一条通知还在发送中，请稍后刷新再看结果';
  // 这条砍需求表态是不是平台管理员代办的：表态人不是所依据授权的那位负责人。
  async function cutDecidedByProxy(q, row) {
    if (row.decided_by === null || row.decided_by === undefined || row.delegation_id === null || row.delegation_id === undefined) return false;
    const holder = await q.get('SELECT m.user_id AS user_id FROM sysbuild_delegations d JOIN sysbuild_members m ON m.id = d.member_id WHERE d.id = ?', [row.delegation_id]);
    return !!holder && holder.user_id !== null && Number(holder.user_id) !== Number(row.decided_by);
  }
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

  async function opinionWaiters(q, context, rows) {
    const project = context.identity.project;
    const nameOf = async (id) => {
      if (!id) return null;
      const person = await q.get("SELECT COALESCE(display_name, username) AS name FROM users WHERE id = ? AND status = 'active'", [id]);
      return person?.name ?? null;
    };
    const pm = rows.some((row) => row.status === 'triage' || row.status === 'disposition')
      ? { role: 'pm', name: await nameOf(project.pm_user_id) } : null;
    const developer = rows.some((row) => row.status === 'assessment')
      ? { role: 'developer', name: await nameOf(context.developer?.userId) } : null;
    const demand = Object.create(null);
    const names = Object.create(null);
    if (rows.some((row) => row.status === 'cut_approval')) {
      const approvals = await q.all(
        "SELECT opinion_id, party_id, party_name FROM sysbuild_cut_approvals WHERE project_id = ? AND status = 'pending' ORDER BY party_id",
        [project.id]
      );
      for (const row of approvals) {
        if (!Object.hasOwn(names, row.party_id)) {
          const delegate = await work.responsibleUser(q, project.id, row.party_id);
          names[row.party_id] = await nameOf(delegate?.userId);
        }
        (demand[row.opinion_id] ??= []).push({ party_name: row.party_name, name: names[row.party_id] });
      }
    }
    return (row) => {
      if (row.status === 'triage' || row.status === 'disposition') return pm;
      if (row.status === 'assessment') return developer;
      if (row.status === 'cut_approval') return { role: 'demand', parties: demand[row.id] || [] };
      return null;
    };
  }

  router.get('/sysbuild/projects/:id/opinions', handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    res.json(await db.withRead(async (q) => {
      const context = await projectContext(q, projectId, req.user);
      const rows = await q.all(`SELECT id, node_id, title, author_user_id, author_name, category, status, outcome, updated_at, ${work.OPINION_PENDING_SQL} AS is_pending,
        ${removals.opinionVoidColumn('sysbuild_opinions')}
        FROM sysbuild_opinions WHERE project_id = ?${removals.notRemovedSql('sysbuild_opinions', 'opinion')} ORDER BY id DESC`, [projectId]);
      const waitFor = await opinionWaiters(q, context, rows);
      const notifyMap = await loadIntentSummaries(q, projectId, notifyCore.PURPOSES.OPINION_TRIAGE, notifyCore.REF_TYPES.OPINION, null, Number(context.identity.project.pm_user_id));
      const emptyNotify = summarizeIntents([]);
      const canCreate = rules.opAllowed('opinion_create', context.identity, context.identity.project);
      return {
        opinions: rows.map((opinion) => ({
          ...opinion,
          is_pending: opinion.is_pending === 1,
          voided: opinion.void_event_id !== null, // 平台管理员已作废（12-08）：不再等任何人
          waiting_for: opinion.void_event_id !== null ? null : waitFor(opinion),
          triage_notify_summary: notifyMap[opinion.id] || emptyNotify,
          actions: opinionActions(context, opinion),
        })),
        actions: { create: canCreate, self_assess: canCreate && opinionTarget(context).isDevResponsible },
      };
    }));
  }));

  router.get('/sysbuild/opinions/:id', handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '意见');
    res.json(await db.withRead(async (q) => {
      const { opinion, context } = await opinionContext(q, id, req.user);
      return { opinion: await opinionDetail(q, context, opinion) };
    }));
  }));

  router.post('/sysbuild/opinions/:id/notify-triage', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '意见');
    const { forceResend } = readNotifyBody(req.body);
    const user = req.user;
    const intentId = await db.withWriteTxn(async (q) => {
      const { opinion, context } = await opinionContext(q, id, user);
      rules.assertOp('opinion_notify_triage', context.identity, context.identity.project, opinionTarget(context, opinion));
      // B3：按现任 PM 判重——换过 PM 后，旧 PM 收到过的记录不挡新 PM；有在途发送一律 409。
      const pmUserId = Number(context.identity.project.pm_user_id);
      if (await inFlightIntent(q, opinion.project_id, notifyCore.PURPOSES.OPINION_TRIAGE, notifyCore.REF_TYPES.OPINION, opinion.id, pmUserId)) {
        throw makeError(409, 'SYSBUILD_ALREADY_NOTIFIED', IN_FLIGHT_MESSAGE);
      }
      // FB-1c M1（304）：「是否需要确认重发」按现任 PM 有没有收到过任何一条真正送达的通知判，不看最新一条意图的状态（确认重发后那次失败了，下一次未确认的请求仍要求确认）。
      if (await deliveredBefore(q, opinion.project_id, notifyCore.PURPOSES.OPINION_TRIAGE, notifyCore.REF_TYPES.OPINION, opinion.id, pmUserId) && !forceResend) {
        throw makeError(409, 'SYSBUILD_ALREADY_NOTIFIED', '已通知过项目 PM，如需再次提醒请确认重发');
      }
      return notifyCore.enqueueSendIntent(q, {
        projectId: opinion.project_id,
        purpose: notifyCore.PURPOSES.OPINION_TRIAGE,
        refType: notifyCore.REF_TYPES.OPINION,
        refId: opinion.id,
        recipientUserId: pmUserId,
        manual: true,
      });
    });
    const delivery = notifier
      ? await notifier.deliverIntent(intentId, { operator: user, via: 'manual' })
      : { id: intentId, outcome: 'pending', reason: 'no_notifier', attempts: 0 };
    const out = await db.withRead(async (q) => {
      const { opinion, context } = await opinionContext(q, id, user);
      const intent = await loadIntentRow(q, intentId);
      return {
        ok: delivery.outcome === 'sent',
        delivery,
        intent,
        opinion: await opinionDetail(q, context, opinion),
      };
    });
    res.json(out);
  }));

  router.post('/sysbuild/projects/:id/opinions', parseJson, handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    const body = req.body;
    work.onlyFields(body, ['title', 'body', 'attachment_ids', 'estimated_hours']);
    const title = readText(body.title, 'title', '标题', TITLE_MAX);
    const text = readText(body.body, 'body', '内容', BODY_MAX);
    const attachmentIds = work.readAttachmentIds(body.attachment_ids);
    const hours = has(body, 'estimated_hours') ? hoursOf(body.estimated_hours) : null;
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const context = await projectContext(q, projectId, user);
      const { identity, developer } = context;
      rules.assertOp('opinion_create', identity, identity.project);
      const selfAssess = opinionTarget(context).isDevResponsible;
      if (selfAssess && hours === null) throw invalid('开发负责人提出意见时请填写工时', 'estimated_hours');
      if (!selfAssess && hours !== null) throw invalid('只有当前开发负责人可在提议时填写工时', 'estimated_hours');
      const party = identity.partyId === null ? null
        : await q.get('SELECT side FROM sysbuild_parties WHERE id = ? AND project_id = ?', [identity.partyId, projectId]);
      const nodeId = await work.lastInProgressNode(q, projectId);
      const row = await q.run(
        `INSERT INTO sysbuild_opinions (project_id, node_id, author_user_id, author_name, author_side, title, body,
           assessment_text, assessment_hours, assessment_source, assessed_by, assessed_at, assessed_for_user_id, assessed_for_delegation_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, CASE WHEN ? THEN datetime('now','localtime') END, ?, ?)`,
        [projectId, nodeId, identity.userId, operatorNameOf(user), party?.side || 'internal', title, text,
          selfAssess ? text : null, hours, selfAssess ? 'self' : null, selfAssess ? identity.userId : null, selfAssess ? 1 : 0,
          selfAssess ? developer.userId : null, selfAssess ? developer.delegationId : null]
      );
      const bound = await bind(q, user, projectId, 'opinion', row.lastID, attachmentIds);
      await work.emit(q, user, projectId, 'opinion', row.lastID, 'opinion_created', {
        node_id: nodeId, author_side: party?.side || 'internal', title, estimated_hours: hours, attachment_ids: bound,
      });
      return { opinion: await opinionDetail(q, context, await loadOpinion(q, row.lastID)) };
    });
    res.status(201).json(out);
  }));

  function readTriage(body) {
    work.onlyFields(body, ['action', 'category', 'text', 'decision', 'needs_assessment', 'skip_reason']);
    if (!ENUMS.opinionCategory.includes(body.category)) throw invalid('请选择意见分类', 'category');
    if (body.decision !== 'continue' && body.decision !== 'no') throw invalid('请选择初判结果', 'decision');
    if (has(body, 'needs_assessment') && typeof body.needs_assessment !== 'boolean') throw invalid('是否需要评估必须是布尔值', 'needs_assessment');
    return {
      category: body.category, text: readText(body.text, 'text', '初判意见', BODY_MAX), decision: body.decision,
      needsAssessment: body.needs_assessment, skipReason: optionalReason(body, 'skip_reason', '跳过评估原因'),
    };
  }
  function readAssessment(body) {
    work.onlyFields(body, ['action', 'text', 'estimated_hours', 'attachment_ids', 'expected_mode']);
    // expected_mode（可选）：打开表单时页面显示的登记方式（本人 dev / PM 代录 proxy / 管理员代办 admin）。带了就由写端核对此刻仍是这种方式。
    const expectedMode = has(body, 'expected_mode') && body.expected_mode !== null ? body.expected_mode : null;
    if (expectedMode !== null && !['dev', 'proxy', 'admin'].includes(expectedMode)) throw invalid('评估的登记方式不合法', 'expected_mode');
    return { text: readText(body.text, 'text', '开发意见', BODY_MAX), hours: hoursOf(body.estimated_hours), attachmentIds: work.readAttachmentIds(body.attachment_ids), expectedMode };
  }

  async function triage(q, user, context, opinion, input) {
    const { identity } = context;
    const rejected = input.decision === 'no';
    const cut = input.category === 'cut';
    const needsAssessment = rejected || cut ? null : input.needsAssessment !== false;
    if (rejected && input.needsAssessment !== undefined) throw invalid('直接答复时无需填写是否评估', 'needs_assessment');
    if (cut && input.needsAssessment !== undefined) throw invalid('砍需求初判合理后由需求方负责人表态', 'needs_assessment');
    if (needsAssessment === false && !input.skipReason) throw invalid('请填写跳过开发评估的原因', 'skip_reason');
    if (needsAssessment !== false && input.skipReason) throw invalid('只有跳过评估时可以填写原因', 'skip_reason');
    let status = 'disposition';
    let cutScope = null;
    if (cut) {
      if (opinion.author_side !== 'dev') throw invalidState('只有开发方提出的意见可归为砍需求', 'category');
      const versionId = await effectiveOverallVersionId(q, opinion.project_id);
      if (versionId === null) throw invalidState('范围尚未确认，可先按需求调整归类', 'category');
      if (!rejected) {
        const roster = await work.originalDemandRoster(q, opinion.project_id, versionId);
        if (!roster.length) throw invalidState('无法核对原范围的需求部门，请核实后再发起同意', 'category');
        for (const party of roster) {
          await q.run('INSERT INTO sysbuild_cut_approvals (project_id, opinion_id, party_id, party_name) VALUES (?, ?, ?, ?)',
            [opinion.project_id, opinion.id, party.party_id, party.name]);
        }
        cutScope = versionId;
        status = 'cut_approval';
      }
    } else if (needsAssessment && opinion.assessment_source !== 'self') {
      status = 'assessment';
    }
    if (rejected) status = 'concluded';
    const updated = await q.run(
      `UPDATE sysbuild_opinions SET category = ?, status = ?, triage_text = ?, triaged_by = ?, triaged_at = datetime('now','localtime'),
         needs_assessment = ?, skip_reason = ?, outcome = ?, outcome_text = ?, resolved_by = ?,
         resolved_at = CASE WHEN ? THEN datetime('now','localtime') END, cut_scope_version_id = ?,
         updated_at = datetime('now','localtime') WHERE id = ? AND status = ?`,
      [input.category, status, input.text, identity.userId, needsAssessment === null ? null : Number(needsAssessment),
        input.skipReason, rejected ? 'no' : null, rejected ? input.text : null, rejected ? identity.userId : null, rejected ? 1 : 0, cutScope, opinion.id, 'triage']
    );
    if (updated.changes !== 1) throw invalidState('这条意见已经处理，请刷新后查看');
    await work.emit(q, user, opinion.project_id, 'opinion', opinion.id, 'opinion_triaged', {
      category: input.category, status, text: input.text, needs_assessment: needsAssessment, skip_reason: input.skipReason,
      outcome: rejected ? 'no' : null, cut_scope_version_id: cutScope,
    });
    await workNotify.afterTriage(q, opinion, status);
  }

  async function assess(q, user, context, opinion, input) {
    const { identity, developer } = context;
    // 项目经理与参与方身份互斥。负责人本人可评估，项目经理代录时保留截图；平台管理员代办不要求截图，库里同记为代录（proxy），事件里另记 by_super_admin。
    const mode = assessModeOf(identity, opinionTarget(context, opinion));
    // 打开表单之后登记方式变了（比如本人不再是开发负责人，此刻只能算管理员代办）：不按新方式悄悄收下，要求重新打开（codex 296 号）。
    if (input.expectedMode !== null && input.expectedMode !== mode) throw invalidState('评估的登记方式已变化，请重新打开后核对');
    const source = mode === 'dev' ? 'dev' : 'proxy';
    const bound = await bind(q, user, opinion.project_id, 'opinion_assessment', opinion.id, input.attachmentIds);
    if (mode === 'proxy') await verifyScreenshot(q, bound);
    const updated = await q.run(
      `UPDATE sysbuild_opinions SET status = ?, assessment_text = ?, assessment_hours = ?, assessment_source = ?,
         assessed_by = ?, assessed_at = datetime('now','localtime'), assessed_for_user_id = ?, assessed_for_delegation_id = ?,
         updated_at = datetime('now','localtime') WHERE id = ? AND status = ?`,
      ['disposition', input.text, input.hours, source, identity.userId, developer?.userId ?? null, developer?.delegationId ?? null, opinion.id, 'assessment']
    );
    if (updated.changes !== 1) throw invalidState('这条意见已经处理，请刷新后查看');
    await work.emit(q, user, opinion.project_id, 'opinion', opinion.id, 'opinion_assessed', {
      text: input.text, estimated_hours: input.hours, source, developer_user_id: developer?.userId ?? null,
      developer_delegation_id: developer?.delegationId ?? null, attachment_ids: bound,
      ...(mode === 'admin' ? { by_super_admin: true } : {}),
    });
    // 开发负责人本人评估、或平台管理员代办之后，都告知 PM 去定去向；评估的人自己就是 PM 时不必告知自己（PM 代录、平台管理员兼任 PM）。
    if (!identity.isPm) await workNotify.afterDeveloperAssessment(q, opinion, context.identity.project);
  }

  const cutRowsOf = (q, opinion) => q.all('SELECT * FROM sysbuild_cut_approvals WHERE project_id = ? AND opinion_id = ? ORDER BY party_id', [opinion.project_id, opinion.id]);

  function readDisposition(body) {
    work.onlyFields(body, ['action', 'outcome', 'text']);
    if (!['now', 'next', 'no'].includes(body.outcome)) throw invalid('请选择意见去向', 'outcome');
    return { outcome: body.outcome, text: readText(body.text, 'text', '去向说明', BODY_MAX) };
  }
  function readCutDecision(body) {
    work.onlyFields(body, ['action', 'party_id', 'decision', 'text', 'expected_delegation_id']);
    if (body.decision !== 'agree' && body.decision !== 'object') throw invalid('请选择是否同意砍需求', 'decision');
    // expected_delegation_id：平台管理员代办时必带（打开表单时看到的那位负责人的授权编号）；负责人本人表态不带。
    const expected = has(body, 'expected_delegation_id') && body.expected_delegation_id !== null ? readId(body.expected_delegation_id, 'expected_delegation_id', '代办对象') : null;
    return { partyId: readId(body.party_id, 'party_id', '需求部门'), decision: body.decision, text: optionalReason(body, 'text', '表态说明'), expectedDelegationId: expected };
  }
  function readCutWithdrawal(body) {
    work.onlyFields(body, ['action', 'text']);
    return { text: readText(body.text, 'text', '撤回原因', REASON_MAX) };
  }
  async function conclude(q, user, opinion, outcome, text, adjustmentId) {
    const result = await q.run(
      `UPDATE sysbuild_opinions SET status = 'concluded', outcome = ?, outcome_text = ?, resolved_by = ?,
         resolved_at = datetime('now','localtime'), updated_at = datetime('now','localtime'), adjustment_version_id = ?
       WHERE id = ? AND status = ?`,
      [outcome, text, Number(user.id), adjustmentId, opinion.id, opinion.status]
    );
    if (result.changes !== 1) throw invalidState('这条意见已经处理，请刷新后查看');
    await work.emit(q, user, opinion.project_id, 'opinion', opinion.id, 'opinion_concluded', { outcome, text, adjustment_version_id: adjustmentId });
    await workNotify.afterConclusion(q, opinion);
  }
  async function dispose(q, user, context, opinion, input) {
    let adjustment = null;
    if (input.outcome === 'now') {
      const pid = opinion.project_id;
      let nodeId = await work.lastInProgressNode(q, pid);
      if (nodeId === null && opinion.node_id !== null) {
        const original = await q.get('SELECT id FROM sysbuild_nodes WHERE project_id = ? AND id = ?', [pid, opinion.node_id]);
        nodeId = original?.id ?? null;
      }
      if (nodeId === null) {
        const closing = await q.get("SELECT id FROM sysbuild_nodes WHERE project_id = ? AND batch_id IS NULL AND template_key = 'p_closing'", [pid]);
        nodeId = closing?.id ?? null;
      }
      if (nodeId === null) throw invalidState('找不到可挂靠任务的阶段，请刷新后重试');
      const developerId = context.developer?.userId;
      const [assignee] = developerId ? await assigneesOf(q, context.identity.project, developerId) : [];
      await createTask(q, user, pid, nodeId, { title: opinion.title, assigneeId: assignee?.id ?? context.identity.project.pm_user_id, plannedOn: null, opinionId: opinion.id });
      if (opinion.category === 'requirement') adjustment = await effectiveOverallVersionId(q, pid);
    }
    await conclude(q, user, opinion, input.outcome, input.text, adjustment);
  }
  async function cutDecision(q, user, context, opinion, input, approval) {
    // 平台管理员代办：必须带回打开表单时看到的授权编号，且与此刻的现任负责人一致；期间换了负责人就拒绝，不把表态记到他没看见的人名下。
    //   反过来，带着代办对象提交、而此刻本人已是这个部门的负责人（打开代办表单之后被任命）：表单写的是「代某人表态」，不按本人表态收下，同样拒绝。
    if (approval.responsible.userId !== context.identity.userId) {
      if (input.expectedDelegationId === null) throw invalid('代办表态须带代办对象', 'expected_delegation_id');
      if (input.expectedDelegationId !== approval.responsible.delegationId) throw invalidState('该需求部门的负责人已变更，请重新打开后核对代办对象');
    } else if (input.expectedDelegationId !== null) {
      throw invalidState('该需求部门的负责人已变更，请重新打开后核对代办对象');
    }
    const updated = await q.run(
      `UPDATE sysbuild_cut_approvals SET status = ?, decided_by = ?, delegation_id = ?, decision_text = ?, decided_at = datetime('now','localtime')
        WHERE id = ? AND status = 'pending'`,
      [input.decision, context.identity.userId, approval.responsible.delegationId, input.text, approval.row.id]
    );
    if (updated.changes !== 1) throw invalidState('该部门已作出表态，请刷新后查看');
    // 平台管理员代办：decided_by 如实记管理员，事件里另记代的是哪位负责人。
    const proxied = approval.responsible.userId !== context.identity.userId;
    await work.emit(q, user, opinion.project_id, 'opinion', opinion.id, 'opinion_cut_decided', {
      party_id: input.partyId, decision: input.decision, text: input.text,
      ...(proxied ? { by_super_admin: true, on_behalf_of_user_id: approval.responsible.userId } : {}),
    });
    // 结论文案不把代办写成负责人本人作出的（codex 290 号 HIGH）：代办不同意、或全部同意里含代办时，文案里写明。
    if (input.decision === 'object') {
      // 代办的不同意，结论里始终带代办标识：没写说明用默认句，写了说明就把说明接在标识后面。
      const proxyText = '管理员代办表态：不同意，' + (input.text ? '说明：' + input.text : '维持原范围');
      await conclude(q, user, opinion, 'scope_kept', proxied ? proxyText : (input.text || '需求方负责人不同意，维持原范围'), null);
      return;
    }
    const approvals = await cutRowsOf(q, opinion);
    if (approvals.length === 0 || !approvals.every((row) => row.status === 'agree')) return;
    const current = await effectiveOverallVersionId(q, opinion.project_id);
    if (current === null || current !== opinion.cut_scope_version_id) throw invalidState('生效范围已变化，请项目经理撤回此事项');
    let anyProxy = false;
    for (const row of approvals) anyProxy = (await cutDecidedByProxy(q, row)) || anyProxy;
    await conclude(q, user, opinion, 'cut_agreed', anyProxy ? '原范围各需求部门均已同意本期移出，其中含管理员代办的表态' : '原范围各需求部门负责人均同意本期移出', current);
  }
  async function cutWithdrawal(q, user, context, opinion, input) {
    await work.emit(q, user, opinion.project_id, 'opinion', opinion.id, 'opinion_cut_withdrawn', { text: input.text });
    await conclude(q, user, opinion, 'scope_kept', input.text, null);
  }

  const actions = {
    triage: { read: readTriage, write: triage }, assess: { read: readAssessment, write: assess },
    dispose: { read: readDisposition, write: dispose },
    cut_decide: { read: readCutDecision, write: cutDecision },
    cut_withdraw: { read: readCutWithdrawal, write: cutWithdrawal },
  };
  router.post('/sysbuild/opinions/:id/actions', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '意见');
    const body = req.body;
    if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('请求体必须是 JSON 对象', 'body');
    const action = body.action;
    if (!has(actions, action)) throw invalid('请选择有效的意见操作', 'action');
    const { read, write } = actions[action];
    const input = read(body);
    const out = await db.withWriteTxn(async (q) => {
      const { opinion, context } = await opinionContext(q, id, req.user);
      let approval = null;
      if (action === 'cut_decide') {
        const row = (await cutRowsOf(q, opinion)).find((item) => item.party_id === input.partyId);
        const responsible = row ? await work.responsibleUser(q, opinion.project_id, row.party_id) : null;
        approval = { row, responsible };
      }
      rules.assertOp('opinion_' + action, context.identity, context.identity.project, opinionTarget(context, opinion, approval));
      await write(q, req.user, context, opinion, input, approval);
      return { opinion: await opinionDetail(q, context, await loadOpinion(q, id)) };
    });
    res.json(out);
  }));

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
    const taskRows = await q.all(`SELECT id, status FROM sysbuild_tasks WHERE project_id = ? AND (? IS NULL OR id = ?)${removals.notRemovedSql('sysbuild_tasks', 'work_task')}`, [projectId, taskId, taskId]);
    const taskStatusOf = Object.create(null);
    for (const t of taskRows) taskStatusOf[t.id] = t.status;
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

  // 复核提醒收件人（B5，298 M4 / 预筛 LOW-1）：候选 = 任务发起人 + 每个需求方参与方的授权负责人（没有或不合格时回落到任命负责人）；
  //   每个候选人都按复核动作同一条 work_task_review 逐个核（isQualifiedReviewer，含「本人不是办理人、不是本轮提交人」），不合格的剔除；
  //   一个都没有才回落到任命的 PM（同样要过这条核）。review = 本轮复核状态（loadTaskReviewMap 的单任务项）。
  async function resolveReviewRecipients(q, project, task, review, senderUserId) {
    const exclude = new Set([Number(task.assignee_user_id), Number(senderUserId)]);
    const qualified = async (uid) => {
      if (!Number.isSafeInteger(uid) || uid <= 0 || exclude.has(uid)) return false;
      const u = await q.get("SELECT id, role FROM users WHERE id = ? AND status = 'active'", [uid]);
      if (!u) return false;
      return work.isQualifiedReviewer(q, accessOptions, project.id, task, review, u);
    };
    const eligible = [];
    const add = (uid) => { if (!eligible.includes(uid)) eligible.push(uid); };
    if (task.created_by && await qualified(Number(task.created_by))) add(Number(task.created_by));
    const demandParties = await q.all(
      "SELECT id FROM sysbuild_parties WHERE project_id = ? AND side = 'demand' ORDER BY id",
      [project.id]
    );
    for (const party of demandParties) {
      const delegate = await work.responsibleUser(q, project.id, party.id);
      if (delegate?.userId && await qualified(Number(delegate.userId))) { add(Number(delegate.userId)); continue; }
      const owner = await q.get(
        `SELECT m.user_id FROM sysbuild_appointments a
           JOIN sysbuild_members m ON m.id = a.member_id
          WHERE a.party_id = ? AND a.status = 'active' AND ${rules.MEMBER_ACTIVE_SQL}
          ORDER BY a.id DESC LIMIT 1`,
        [party.id]
      );
      if (owner?.user_id && await qualified(Number(owner.user_id))) add(Number(owner.user_id));
    }
    if (!eligible.length && project.pm_user_id && await qualified(Number(project.pm_user_id))) add(Number(project.pm_user_id));
    return eligible;
  }
  // FB-1c M2 / H1：复核提醒此刻能发给谁、被什么挡住——读接口（actions.notify_review / notify_review_block）与写端点 notify-review 共用这一份。review 须是待复核（有 latest_submission）。
  //   逐人判：本轮提交（提醒意图绑定的提交事件编号）已有未超时的在途发送 → 不发（force_resend 也不绕过）；已送达过且没传 forceResend → 不重复发。
  //   block：NO_QUALIFIED_RECIPIENT = 没有合格收件人；ALL_IN_FLIGHT = 合格收件人都有在途发送；CONFIRM_RESEND = 本轮提交已向余下的合格收件人送达过，须 force_resend 确认；null = 有人可发。
  async function reviewReminderPlan(q, project, task, review, senderUserId, forceResend) {
    const candidates = await resolveReviewRecipients(q, project, task, review, senderUserId);
    if (!candidates.length) return { candidates, recipients: [], submissionEventId: review.latest_submission.event_id, block: 'NO_QUALIFIED_RECIPIENT' };
    const submissionEventId = review.latest_submission.event_id;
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
    NO_QUALIFIED_RECIPIENT: { status: 409, code: 'SYSBUILD_STATE', message: '未找到可通知的复核人，请先配置需求方负责人或由项目经理协助复核' },
    ALL_IN_FLIGHT: { status: 409, code: 'SYSBUILD_ALREADY_NOTIFIED', message: IN_FLIGHT_MESSAGE },
    CONFIRM_RESEND: { status: 409, code: 'SYSBUILD_ALREADY_NOTIFIED', message: '本轮提交已向复核人发送过复核提醒，如需再次提醒请确认重发' },
  });

  // 任务动作标志（读接口给前端的，与各写端点同一条 rules 动作）：
  //   write_result = 可办理（取消 / 提交复核 / 复核提醒；办理人与 PM）；complete = 可直接标完成（只有 PM / 平台管理员，Q2）；cancel = 可取消（同 write_result）；
  //   review = 可复核（Q3，含自批检查）；submit_review 随办理资格。
  //   FB-1c M2（304）：notify_review = 此刻可发送（有办理资格、当前待复核、且 reviewReminderPlan 没有挡住——与 notify-review 写端点同一份收件人筛选与阻塞判断）；
  //   notify_review_block = 被挡住的稳定原因码（NO_QUALIFIED_RECIPIENT / ALL_IN_FLIGHT / CONFIRM_RESEND），可发送或没有办理资格 / 不在待复核时为 null；写端点对同一情形返回同一 block_code。
  async function taskActions(q, context, task, review = emptyTaskReview()) {
    const { identity, memberSide } = context;
    const target = taskTarget(task);
    const writeResult = rules.opAllowed('work_task_result', identity, identity.project, target);
    const reminderBlock = writeResult && review.status === 'submitted' && review.latest_submission
      ? (await reviewReminderPlan(q, identity.project, task, review, identity.userId, false)).block
      : null;
    return {
      write_result: writeResult,
      complete: rules.opAllowed('work_task_complete', identity, identity.project, target),
      cancel: writeResult,
      notify: rules.opAllowed('work_task_notify', identity, identity.project, target),
      submit_review: writeResult,
      review: rules.opAllowed('work_task_review', identity, identity.project, work.reviewTarget(task, memberSide, review)),
      notify_review: writeResult && review.status === 'submitted' && reminderBlock === null,
      notify_review_block: reminderBlock,
      // 平台管理员整理记录（12-08）：编辑与移除；与写端点同一条判定（rules work_task_admin_edit / record_remove）
      admin_edit: rules.opAllowed('work_task_admin_edit', identity, identity.project, { removed: false }),
      admin_remove: rules.opAllowed('record_remove', identity, identity.project, { removed: false, blocker: null }),
    };
  }
  const taskTarget = (task) => ({ taskStatus: task.status, assigneeUserId: task.assignee_user_id, creatorUserId: task.created_by });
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
    const notifyMap = await loadIntentSummaries(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id);
    const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
    const review = reviewMap[task.id] || emptyTaskReview();
    return {
      ...task,
      attachments: await work.attachmentsOf(q, task.project_id, 'work_task', task.id),
      notify_summary: notifyMap[task.id] || summarizeIntents([]),
      review,
      actions: await taskActions(q, context, task, review),
    };
  }
  async function createTask(q, user, projectId, nodeId, input) {
    const result = await q.run(
      'INSERT INTO sysbuild_tasks (project_id, node_id, source_opinion_id, title, assignee_user_id, planned_on, created_by) VALUES (?, ?, ?, ?, ?, ?, ?)',
      [projectId, nodeId, input.opinionId ?? null, input.title, input.assigneeId, input.plannedOn, Number(user.id)]
    );
    await work.emit(q, user, projectId, 'work_task', result.lastID, 'work_task_created', { title: input.title, node_id: nodeId, opinion_id: input.opinionId ?? null, assignee_user_id: input.assigneeId, planned_on: input.plannedOn });
    return result.lastID;
  }

  router.get('/sysbuild/projects/:id/tasks', handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id', '项目');
    const nodeId = readId(req.query.node, 'node', '阶段', true);
    res.json(await db.withRead(async (q) => {
      const context = await projectContext(q, projectId, req.user);
      const { identity } = context;
      if (nodeId !== null && !await q.get('SELECT id FROM sysbuild_nodes WHERE id = ? AND project_id = ?', [nodeId, projectId])) throw rules.notFound();
      const tasks = await q.all(taskColumnQuery + ' WHERE t.project_id = ? AND (? IS NULL OR t.node_id = ?)' + removals.notRemovedSql('t', 'work_task') + ' ORDER BY t.id DESC', [projectId, nodeId, nodeId]);
      const notifyMap = await loadIntentSummaries(q, projectId, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK);
      const reviewMap = await loadTaskReviewMap(q, projectId);
      const emptyNotify = summarizeIntents([]);
      const canCreate = rules.opAllowed('work_task_create', identity, identity.project);
      const items = [];
      for (const t of tasks) {
        const review = reviewMap[t.id] || emptyTaskReview();
        items.push({
          ...t,
          notify_summary: notifyMap[t.id] || emptyNotify,
          review,
          actions: await taskActions(q, context, t, review),
        });
      }
      return {
        tasks: items,
        assignees: canCreate ? await assigneesOf(q, identity.project) : [],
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
      return { task: detail, assignees: detail.actions.admin_edit ? await assigneesOf(q, context.identity.project) : [] };
    }));
  }));
  router.post('/sysbuild/tasks/:id/notify', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const { forceResend } = readNotifyBody(req.body);
    const user = req.user;
    const intentId = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('work_task_notify', identity, identity.project, taskTarget(task));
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
    work.onlyFields(body, ['text', 'attachment_ids', 'expected_review_event_id']);
    const text = readText(body.text, 'text', '完成情况说明', REVIEW_TEXT_MAX);
    if (text.length < REVIEW_TEXT_MIN) {
      throw invalid(`完成情况说明至少填写 ${REVIEW_TEXT_MIN} 个字，请写明改动内容与核对路径`, 'text');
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
      const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
      const current = reviewMap[task.id] || emptyTaskReview();
      const latestReviewId = current.latest_review_event_id;
      if (latestReviewId !== null && expectedReview === undefined) {
        throw invalid('任务已有复核记录，再次提交须带 expected_review_event_id（最新复核状态事件的编号，见任务的 review.latest_review_event_id）', 'expected_review_event_id');
      }
      if (expectedReview !== undefined && expectedReview !== latestReviewId) {
        throw invalidState('这条任务的复核状态已变化（可能已被提交、退回或处理），请刷新后再提交', 'expected_review_event_id');
      }
      const round = current.rounds + 1;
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
    work.onlyFields(body, ['decision', 'text', 'attachment_ids', 'expected_submission_event_id']);
    if (body.decision !== 'approve' && body.decision !== 'reject') {
      throw invalid('请选择复核结论（确认到位或退回重改）', 'decision');
    }
    const note = body.decision === 'reject'
      ? readText(body.text, 'text', '退回修改说明', REASON_MAX)
      : optionalReason(body, 'text', '复核备注', REASON_MAX);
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
      // B2：复核绑定本轮——提交者在复核期间再次提交（或已被别人处理）后，旧页面上的批准 / 退回不能落到新一轮上。
      if (current.latest_submission === null || expectedSubmission !== current.latest_submission.event_id) {
        throw invalidState('这条任务的提交已更新，请刷新后按最新提交复核', 'expected_submission_event_id');
      }
      const bound = await bind(q, user, task.project_id, 'work_task', id, attachmentIds);
      const round = current.rounds || 1;
      if (body.decision === 'reject') {
        await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_review_rejected', {
          round, text: note, attachment_ids: bound,
        });
        return { task: await taskDetail(q, context, await loadTask(q, id)) };
      }
      const subText = current.latest_submission?.text || '';
      const combined = note
        ? (subText ? `${subText}（复核确认：${note}）` : `复核确认：${note}`)
        : (subText || '需求方已复核确认到位');
      // B9（预筛 LOW-6）：按码点截断（含 emoji 等代理对的字符不能被切成半个）。
      const combinedChars = Array.from(combined);
      const finalText = combinedChars.length > REASON_MAX ? combinedChars.slice(0, REASON_MAX - 1).join('') + '…' : combined;
      const updated = await q.run(
        `UPDATE sysbuild_tasks SET status = ?, result_text = ?, resolved_by = ?, resolved_at = datetime('now','localtime')
          WHERE id = ? AND status = 'pending'`,
        ['done', finalText, identity.userId, id]
      );
      if (updated.changes !== 1) throw invalidState('这条任务已有结果，请刷新后查看');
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
  router.post('/sysbuild/tasks/:id/notify-review', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const { forceResend, expectedSubmission } = readNotifyBody(req.body, true);
    const user = req.user;
    const intentIds = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      rules.assertOp('work_task_result', identity, identity.project, taskTarget(task));
      const reviewMap = await loadTaskReviewMap(q, task.project_id, task.id);
      const current = reviewMap[task.id] || emptyTaskReview();
      if (current.status !== 'submitted') {
        throw invalidState('请先提交完成情况说明，再发送复核提醒');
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
  router.post('/sysbuild/nodes/:id/tasks', parseJson, handle(async (req, res) => {
    const nodeId = readId(req.params.id, 'id', '阶段');
    const body = req.body;
    work.onlyFields(body, ['title', 'assignee_user_id', 'planned_on']);
    const input = {
      title: readText(body.title, 'title', '任务标题', TITLE_MAX),
      assigneeId: readId(body.assignee_user_id, 'assignee_user_id', '任务负责人'),
      plannedOn: planDay(body.planned_on),
    };
    const user = req.user;
    const result = await db.withWriteTxn(async (q) => {
      const node = await q.get('SELECT id, project_id FROM sysbuild_nodes WHERE id = ?', [nodeId]);
      if (!node) throw rules.notFound();
      const context = await projectContext(q, node.project_id, user);
      const { identity } = context;
      rules.assertOp('work_task_create', identity, identity.project);
      if (!(await assigneesOf(q, identity.project, input.assigneeId)).length) throw invalid('任务负责人须是本项目可办理的成员或项目经理', 'assignee_user_id');
      const id = await createTask(q, user, node.project_id, nodeId, input);
      return { task: await taskDetail(q, context, await loadTask(q, id)) };
    });
    res.status(201).json(result);
  }));
  router.post('/sysbuild/tasks/:id/result', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '任务');
    const body = req.body;
    work.onlyFields(body, ['status', 'text', 'attachment_ids', 'expected_review_event_id']);
    if (body.status !== 'done' && body.status !== 'cancelled') throw invalid('请选择完成或取消', 'status');
    const note = optionalReason(body, 'text', body.status === 'done' ? '完成说明' : '取消原因');
    const attachmentIds = work.readAttachmentIds(body.attachment_ids);
    // FB-2g G10（314 H4）：直接完成 / 取消绑定页面所见的复核轮次——读取与校验复用提交复核端点的 readExpectedReviewEvent（任务已有复核记录必带；带了须与当前最新复核事件编号一致）。
    const expectedReview = readExpectedReviewEvent(body);
    const user = req.user;
    const result = await db.withWriteTxn(async (q) => {
      const { task, context } = await taskContext(q, id, user);
      const { identity } = context;
      // Q2：直接标完成只有 PM / 平台管理员（work_task_complete）；办理人只能取消（work_task_result）或提交复核。读接口 actions.complete / cancel 同源。
      rules.assertOp(body.status === 'done' ? 'work_task_complete' : 'work_task_result', identity, identity.project, taskTarget(task));
      if (body.status === 'cancelled' && !note) throw invalid('取消任务须填写原因', 'text');
      const latestReviewId = ((await loadTaskReviewMap(q, task.project_id, task.id))[task.id] || emptyTaskReview()).latest_review_event_id;
      if (latestReviewId !== null && expectedReview === undefined) {
        throw invalid('任务已有复核记录，直接完成或取消须带 expected_review_event_id（最新复核状态事件的编号，见任务的 review.latest_review_event_id）', 'expected_review_event_id');
      }
      if (expectedReview !== undefined && expectedReview !== latestReviewId) {
        throw invalidState('这条任务的复核状态已变化（可能已被提交、退回或处理），请刷新后再' + (body.status === 'done' ? '标记完成' : '取消'), 'expected_review_event_id');
      }
      const updated = await q.run(
        `UPDATE sysbuild_tasks SET status = ?, result_text = ?, resolved_by = ?, resolved_at = datetime('now','localtime')
          WHERE id = ? AND status = 'pending'`, [body.status, note, identity.userId, id]
      );
      if (updated.changes !== 1) throw invalidState('这条任务已有结果，请刷新后查看');
      const bound = await bind(q, user, task.project_id, 'work_task', id, attachmentIds);
      await work.emit(q, user, task.project_id, 'work_task', id, 'work_task_resolved', { status: body.status, text: note, attachment_ids: bound });
      return { task: await taskDetail(q, context, await loadTask(q, id)) };
    });
    res.json(result);
  }));

  // ── 平台管理员整理记录（2026-12-08 用户定：「管理员可以有删除、编辑、作废的操作功能」；只有平台管理员，四种项目状态都可以）──
  //   编辑须带页面所见的原值（expected，全部可编辑字段），与当前不一致 409（签字绑定看过的版本）；改前改后与原因写进事件。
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
    work.onlyFields(body, [...fields, 'reason', 'expected']);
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
      if (fields.some((f) => !sameValue(expected[f], task[f]))) throw invalidState('这条任务已被修改，请刷新后再改', 'expected');
      const changes = {};
      for (const f of Object.keys(patch)) if (!sameValue(patch[f], task[f])) changes[f] = { from: task[f] ?? null, to: patch[f] };
      if (Object.keys(changes).length === 0) throw invalid('没有要修改的内容', 'title');
      if (changes.assignee_user_id) {
        if (task.status !== 'pending') throw invalidState('任务已有结果，不能更换负责人', 'assignee_user_id');
        const review = (await loadTaskReviewMap(q, task.project_id, task.id))[task.id] || emptyTaskReview();
        if (review.status === 'submitted') throw invalidState('任务正在等待复核，不能更换负责人，请先处理复核', 'assignee_user_id');
        const candidate = await assigneesOf(q, identity.project, patch.assignee_user_id);
        if (!candidate.length) throw invalid('任务负责人须是本项目可办理的成员或项目经理', 'assignee_user_id');
        changes.assignee_user_id.from_name = task.assignee_name ?? null;
        changes.assignee_user_id.to_name = candidate[0].name;
      }
      const next = { title: task.title, assignee_user_id: task.assignee_user_id, planned_on: task.planned_on };
      for (const f of Object.keys(changes)) next[f] = patch[f];
      const up = await q.run('UPDATE sysbuild_tasks SET title = ?, assignee_user_id = ?, planned_on = ? WHERE id = ?', [next.title, next.assignee_user_id, next.planned_on, id]);
      if (up.changes !== 1) throw invalidState('这条任务已被修改，请刷新后再改');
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
  router.post('/sysbuild/opinions/:id/admin-edit', parseJson, handle(async (req, res) => {
    const id = readId(req.params.id, 'id', '意见');
    const body = req.body;
    const fields = ['title', 'body'];
    work.onlyFields(body, [...fields, 'reason', 'expected']);
    const reason = readText(body.reason, 'reason', '修改原因', REASON_MAX);
    const expected = readExpected(body, fields);
    const patch = {};
    if (has(body, 'title')) patch.title = readText(body.title, 'title', '标题', TITLE_MAX);
    if (has(body, 'body')) patch.body = readText(body.body, 'body', '内容', BODY_MAX);
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const { opinion, context } = await opinionContext(q, id, user);
      // 删减审批中、已计入范围调整的意见不能改：审批与调整记录读的是意见现行的标题与正文，改了会让既有结论配上新文字（codex 371 M-4）
      const blocker = opinion.status === 'cut_approval' ? '这条意见的删减审批进行中，请先撤回删减再修改'
        : opinion.adjustment_version_id !== null ? '这条意见已计入范围调整记录，不能再修改标题或正文' : null;
      rules.assertOp('opinion_admin_edit', context.identity, context.identity.project, { removed: false, blocker });
      if (fields.some((f) => !sameValue(expected[f], opinion[f]))) throw invalidState('这条意见已被修改，请刷新后再改', 'expected');
      const changes = {};
      for (const f of Object.keys(patch)) if (!sameValue(patch[f], opinion[f])) changes[f] = { from: opinion[f], to: patch[f] };
      if (Object.keys(changes).length === 0) throw invalid('没有要修改的内容', 'title');
      const next = { title: opinion.title, body: opinion.body };
      for (const f of Object.keys(changes)) next[f] = patch[f];
      const up = await q.run("UPDATE sysbuild_opinions SET title = ?, body = ?, updated_at = datetime('now','localtime') WHERE id = ?", [next.title, next.body, id]);
      if (up.changes !== 1) throw invalidState('这条意见已被修改，请刷新后再改');
      await work.emit(q, user, opinion.project_id, 'opinion', id, 'opinion_admin_edited', { changes, reason, by_super_admin: true });
      return { opinion: await opinionDetail(q, context, await loadOpinion(q, id)) };
    });
    res.json(out);
  }));

  return { router };
}

module.exports = { createWorkRoutes };

// routes/incident/notify.js — 故障记录的钉钉通知（全部手动触发）
//   方案 SSOT = docs/local/故障记录/故障记录_方案_20261210_v3.0.md §五
//   照数据开发模块 server.js 的 persistIssueLiteNotifyResult / N1 发送端点 / notify-read-status（约 9819-10050）改写成本模块的表：
//   发送复用 sendIssueDingtalkRaw、平台地址复用 getSafePlatformBaseUrl、已读复用 dingtalkNotify.getReadStatus；
//   通知状态存在 incident_notifications，按（记录、收件人）一行，不改记录状态；
//   每次发送（成功或失败）另追加一条 action='notify' 的时间线事件（2026-12-16 起，见 recordNotifyEvent）。查询已读不写事件。
'use strict';
const R = require('./rules');
const { issueSafeText } = require('../../utils/issue-notify');
const { formatNotifyReadTime } = require('../../utils/notify-read-time');

// 留痕文本清洗：照抄 routes/sys-iteration/index.js:23094-23120 的 maskPhoneDigits（自由文本分支）与 sanitizeAuditText。
//   留痕长期保存，钉钉错误串可能夹带手机号、令牌片段；去控制字符、掩手机号、长 hash 串替换、截断。
function maskPhoneDigits(s) {
  return String(s == null ? '' : s).replace(/(?<!\d)(1[3-9]\d)([-\s]?)(\d{4})([-\s]?)(\d{4})(?!\d)/g,
    (m, p1, sep1, mid, sep2, tail) => `${p1}${sep1}****${sep2}${tail}`);
}
function sanitizeAuditText(s, maxLen = 80) {
  return maskPhoneDigits(s)
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[a-f0-9]{32,}/gi, '[hash]')
    .slice(0, maxLen);
}

// 留痕文本：「发给跟进人 张三：成功」/「发给跟进人 张三：失败（原因）」（用户 12-16 定括号写法）。
//   原因里的全角冒号换成逗号，整句只在「收件人：结果」处留一个冒号——钉钉部分提示自带「…失败：…」
//   （codex 故障记录 16 号 M-2）。半角冒号不动，免得改坏地址端口。导出供测试。
function buildNotifyNote(slot, target, result) {
  const who = sanitizeAuditText(target.display_name || `user#${target.id}`, 60);
  const why = result.ok ? '' : `（${sanitizeAuditText((result.body && result.body.error) || result.reason || '未知原因', 120).replace(/：/g, '，')}）`;
  return `发给${slot === 'handler' ? '跟进人' : '建单人'} ${who}：${result.ok ? '成功' : '失败'}${why}`;
}

// 一句要对方做的事：按收件人是建单人还是跟进人、再按当前状态
const ASK = Object.freeze({
  handler: {
    handling: '请尽快跟进处理，并在记录里回复处理情况。',
    await_cause: '故障已恢复，请填写原因类别、原因说明和处理方式。',
    await_confirm: '原因已提交，等待建单人确认；如需补充请在记录里回复。',
  },
  creator: {
    handling: '跟进人正在处理，请关注进展。',
    await_cause: '已确认恢复，等待跟进人填写原因。',
    await_confirm: '跟进人已填写原因，请确认并归档。',
  },
});

function buildMarkdown(inc, slot, baseUrl) {
  const code = R.incidentCode(inc.id);
  const base = (baseUrl || '').replace(/\/+$/, '');
  const link = base ? `${base}/Incident_Record.html?incident=${inc.id}` : '';
  const lines = [
    `### 【故障记录】${code} ${issueSafeText(inc.title)}`,
    '',
    `**当前状态**：${R.STATUS_LABELS[inc.status]}`,
    ASK[slot][inc.status] || '',
  ];
  if (link) lines.push('', '---', `📍 [打开平台查看 →](${link})`);
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function createNotifyRoutes({ router, db, logger, deps, shared }) {
  const { dingtalkNotify, readSystemConfig, sendIssueDingtalkRaw, getSafePlatformBaseUrl, callDingtalkWithTokenRetry } = deps;
  const { requireActor, loadIncident, sendError } = shared;

  // 发送结果落库（upsert 一行）：成功落 sent；失败落 failed；落库失败不吞掉发送真相
  async function persistResult(inc, target, actor, attemptAt, result) {
    if (result.ok) {
      await db.withWriteTxn((q) => q.run(
        `INSERT INTO incident_notifications (incident_id, recipient_id, recipient_name, notify_status, notified_at, message_key, read_at, last_error, sent_by)
         VALUES (?,?,?,'sent',?,?,NULL,NULL,?)
         ON CONFLICT(incident_id, recipient_id) DO UPDATE SET recipient_name = excluded.recipient_name, notify_status = 'sent', notified_at = excluded.notified_at,
           message_key = excluded.message_key, read_at = NULL, last_error = NULL, sent_by = excluded.sent_by, updated_at = datetime('now','localtime')`,
        [inc.id, target.id, target.display_name, attemptAt, result.message_key, actor.id]
      ));
      return;
    }
    await db.withWriteTxn((q) => q.run(
      `INSERT INTO incident_notifications (incident_id, recipient_id, recipient_name, notify_status, notified_at, message_key, read_at, last_error, sent_by)
       VALUES (?,?,?,'failed',?,NULL,NULL,?,?)
       ON CONFLICT(incident_id, recipient_id) DO UPDATE SET recipient_name = excluded.recipient_name, notify_status = 'failed', notified_at = excluded.notified_at,
         message_key = NULL, read_at = NULL, last_error = excluded.last_error, sent_by = excluded.sent_by, updated_at = datetime('now','localtime')`,
      [inc.id, target.id, target.display_name, attemptAt, String(result.reason || 'unknown'), actor.id]
    ));
  }

  // 每次发送另追加一条只增不改的时间线事件（2026-12-16 用户定，照系统迭代 recordSysNotifyTimeline：
  //   routes/sys-iteration/index.js:23005-23035「对抗审 F8」）。通知表按（记录、收件人）一行、重发覆盖，
  //   换跟进人后旧收件人那一行也不再显示，历史投递只有靠这条事件留下（谁、何时、发给谁、成没成）。
  //   best-effort：留痕失败不影响「通知已发出」这个事实，也不改变接口返回，只记 warn。
  //   平台管理员替别人发（不是该行的正常发送方）时记代办，口径同 rules.authorize。
  async function recordNotifyEvent(ctx, result) {
    const { inc, actor, slot, target } = ctx;
    try {
      const normal = slot === 'handler' ? { id: inc.creator_id, name: inc.creator_name } : { id: inc.handler_id, name: inc.handler_name };
      const bySuper = actor.id !== normal.id;   // 能走到这里且不是正常发送方的只有平台管理员
      const note = buildNotifyNote(slot, target, result);
      const r = await db.withWriteTxn((q) => q.run(
        `INSERT INTO incident_events (incident_id, action, operator_id, operator_name, by_super_admin, on_behalf_of_id, on_behalf_of_name, from_status, to_status, note)
         SELECT id, 'notify', ?, ?, ?, ?, ?, status, status, ? FROM incidents WHERE id = ?`,
        [actor.id, actor.name, bySuper ? 1 : 0, bySuper ? normal.id : null, bySuper ? normal.name : null, note, inc.id]
      ));
      // 主记录不在时 INSERT…SELECT 写入 0 行：留排查线索、如实返回 false（codex 故障记录 16 号 L-1，照系统迭代零命中处理）
      if (!r || r.changes !== 1) {
        logger.warn(`[incident] #${inc.id} 通知留痕未写入（命中 ${r ? r.changes : '?'} 行）: operator=${actor.id} recipient=${target.id} ok=${!!result.ok}`);
        return false;
      }
      return true;
    } catch (e) {
      logger.warn(`[incident] #${inc.id} 通知留痕写入失败: ${(e && e.message) || e}`);
      return false;
    }
  }

  // POST /incidents/:id/notify  body { recipient_id }
  router.post('/incidents/:id/notify', async (req, res) => {
    const attemptAt = new Date().toISOString();
    try {
      const id = R.parseId(req.params.id);
      if (!id) throw R.notFound();
      const recipientId = R.parseId((req.body || {}).recipient_id);
      if (!recipientId) throw R.invalid('收件人必选');
      const ctx = await db.withRead(async (q) => {
        const actor = await requireActor(q, req);
        const inc = await loadIncident(q, id);
        if (!R.ACTIONS.reply.from.includes(inc.status)) throw R.bizError(409, 'INCIDENT_NOTIFY_LOCKED', '已归档或已作废的记录不能再发通知');
        // 收件人 = 当前跟进人（建单人可发）或建单人（跟进人可发）；平台管理员都可发
        let slot;
        if (recipientId === inc.handler_id) slot = 'handler';
        else if (recipientId === inc.creator_id) slot = 'creator';
        else throw R.invalid('收件人只能是当前跟进人或建单人');
        const senderOk = slot === 'handler' ? actor.id === inc.creator_id : actor.id === inc.handler_id;
        if (!actor.isSuper && !senderOk) throw R.forbidden('没有权限发送该通知');
        const u = await q.get('SELECT id, username, display_name, phone, dingtalk_user_id, status FROM users WHERE id = ?', [recipientId]);
        if (!u || u.status !== 'active') throw R.bizError(400, 'INCIDENT_RECIPIENT_UNAVAILABLE', '通知对象账号不存在或未启用');
        return { actor, inc, slot, target: { id: u.id, display_name: u.display_name || u.username, phone: u.phone, dingtalk_user_id: u.dingtalk_user_id } };
      });
      const baseUrl = await getSafePlatformBaseUrl();
      const md = buildMarkdown(ctx.inc, ctx.slot, baseUrl);
      const result = await sendIssueDingtalkRaw(ctx.target, `【故障记录】${R.incidentCode(ctx.inc.id)} ${ctx.inc.title}`, md);
      try {
        await persistResult(ctx.inc, ctx.target, ctx.actor, attemptAt, result);
      } catch (dbErr) {
        logger.error(`[incident] #${id} 通知${result.ok ? '已发送' : '失败'}但落库失败: ${dbErr.message}`);
        if (result.ok) {
          await recordNotifyEvent(ctx, result);
          return res.json({ success: true, partial_success: true, persistence_ok: false, code: 'NOTIFY_SENT_STATE_NOT_SAVED', message_key: result.message_key, warning: '通知已发送，但状态记录失败，请勿重复发送' });
        }
      }
      await recordNotifyEvent(ctx, result);
      if (result.ok) return res.json({ success: true, message_key: result.message_key });
      logger.warn(`[incident] #${id} 通知失败: ${result.reason}`);
      return res.status(502).json({ success: false, ...result.body });
    } catch (err) {
      return sendError(res, err);
    }
  });

  // GET /incidents/:id/notify-read-status?recipient=<id>
  router.get('/incidents/:id/notify-read-status', async (req, res) => {
    try {
      const id = R.parseId(req.params.id);
      if (!id) throw R.notFound();
      const recipientId = R.parseId(req.query.recipient);
      if (!recipientId) throw R.invalid('无效的 recipient');
      const rec = await db.withRead(async (q) => {
        const actor = await requireActor(q, req);
        const inc = await loadIncident(q, id);
        // 只有建单人、当前跟进人、平台管理员能查已读（转出的跟进人与查看者不能）
        if (!actor.isSuper && actor.id !== inc.creator_id && actor.id !== inc.handler_id) throw R.forbidden('没有权限查询已读状态');
        const row = await q.get('SELECT * FROM incident_notifications WHERE incident_id = ? AND recipient_id = ?', [id, recipientId]);
        const u = await q.get('SELECT dingtalk_user_id FROM users WHERE id = ?', [recipientId]);
        return { row, dingUid: u && u.dingtalk_user_id ? String(u.dingtalk_user_id).trim() : '' };
      });
      const row = rec.row;
      if (!row || row.notify_status !== 'sent') return res.status(400).json({ error: '尚未成功通知', message: '尚未成功通知', code: 'INCIDENT_NOT_NOTIFIED', read: false });
      if (row.read_at) return res.json({ recipient: recipientId, read: true, read_status: 'read', read_at: row.read_at, cached: true });
      if (!row.message_key) return res.status(400).json({ error: '缺少消息标识', message: '缺少消息标识', code: 'INCIDENT_NO_MESSAGE_KEY', read: false });
      // 已读窗口前置：满 7 天未固化已读 → 直接答「超期」，不外呼
      if (dingtalkNotify.isBeyondReadWindow(row.notified_at, Date.now())) return res.json({ recipient: recipientId, ...dingtalkNotify.EXPIRED_READ_FIELDS, read_user_count: 0 });

      const [appKey, appSecret, robotCode] = await Promise.all(
        ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig));
      if (!appKey || !appSecret || !robotCode) return res.status(500).json({ error: '钉钉配置未填写', message: '钉钉配置未填写', code: 'INCIDENT_NO_DINGTALK_CONFIG' });
      let token;
      try { token = await dingtalkNotify.getAccessToken(appKey, appSecret); }
      catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason }); }
      if (!rec.dingUid) return res.json({ recipient: recipientId, read: false, read_at: null, read_status: 'recipient_unresolved' });

      let readResult;
      try { readResult = await callDingtalkWithTokenRetry(appKey, appSecret, token, (t) => dingtalkNotify.getReadStatus(t, robotCode, row.message_key)); }
      catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason }); }

      const classification = dingtalkNotify.classifyReadStatus(readResult, rec.dingUid, row.notified_at, Date.now());
      const mine = classification.state === 'read' ? classification : null;
      let readAt = null;
      if (mine) {
        const ts = Number(mine.readTimestamp) || 0;
        const ms = ts > 1e12 ? ts : (ts > 1e9 ? ts * 1000 : Date.now());
        readAt = formatNotifyReadTime(ms);
        // CAS 固化（防查询期重发换 message_key 误标）
        const cas = await db.withWriteTxn((q) => q.run(
          "UPDATE incident_notifications SET read_at = ? WHERE incident_id = ? AND recipient_id = ? AND notify_status = 'sent' AND message_key = ? AND read_at IS NULL",
          [readAt, id, recipientId, row.message_key]
        ));
        if (cas.changes === 0) {
          const fresh = await db.withRead((q) => q.get('SELECT read_at FROM incident_notifications WHERE incident_id = ? AND recipient_id = ?', [id, recipientId]));
          return res.json({ recipient: recipientId, read: !!(fresh && fresh.read_at), read_at: fresh ? fresh.read_at : null, read_status: fresh && fresh.read_at ? 'read' : 'unqueryable', superseded: true });
        }
      }
      return res.json({ recipient: recipientId, read_status: classification.state, ...(classification.state === 'unqueryable' ? { unqueryable_reason: classification.reason } : {}), read: !!mine, read_at: readAt, read_user_count: (readResult.readUserIds || []).length });
    } catch (err) {
      return sendError(res, err);
    }
  });
}

module.exports = { createNotifyRoutes, buildMarkdown, sanitizeAuditText, buildNotifyNote };

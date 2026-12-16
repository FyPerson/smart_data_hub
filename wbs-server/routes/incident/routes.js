// routes/incident/routes.js — 故障记录模块的接口：选项 / 候选 / 列表 / 详情 / 登记 / 动作 / 附件
//   方案 SSOT = docs/local/故障记录/故障记录_方案_20261210_v3.0.md §三（流程）、§六（附件）、§七（实现）
//   全部接口先过注入的 authenticateToken 与就绪闸门（index.js 里对 /incidents 前置挂载）。
//   写操作一律 db.withWriteTxn：主表更新、事件、附件行在同一事务里；读用 db.withRead。
'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const multer = require('multer');
const R = require('./rules');

const STATUS_FILTERS = ['handling', 'await_cause', 'await_confirm', 'archived', 'voided'];
const FIELD_LABELS = Object.freeze({
  title: '标题', phenomenon: '现象', occurred_at: '发生时间', recovered_at: '恢复时间',
  affected_systems: '受影响系统', affected_other_note: '受影响系统说明',
  cause_category: '原因类别', cause_object: '具体对象', cause_note: '原因说明', cause_handling: '处理方式', cause_measures: '应对措施',
  handler: '跟进人',
});
const IMAGE_EXT_RE = /\.(png|jpe?g|gif|webp|bmp)$/i;
// 历史异常台账（平台故障记录启用前的线下表，2026-12-11 用户定放到本页供下载）：文件随代码进 git（.gitignore 单独放行），
//   放在 wbs-server/downloads/incident/（不在静态目录 public/ 下，只能经本接口取）；路径与下载名都是常量，不取请求参数；
//   接口挂在 /incidents 下，先过登录与就绪闸门，再要求账号启用（与列表同一口径）。
const HISTORY_LEDGER_NAME = '系统运营异常记录_截止261210.xlsx';
const HISTORY_LEDGER_FILE = path.join(__dirname, '..', '..', 'downloads', 'incident', HISTORY_LEDGER_NAME);

function createRoutes({ db, logger, UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync, COLLAB_ALLOWED_EXTS_UNION }) {
  const router = express.Router();

  // ── 附件上传（照 routes/quick-log/index.js:216-241 的 diskStorage；落盘名随机，不用原文件名）──────────
  const UPLOAD_SUBDIR = path.join(UPLOAD_DIR, 'incident');
  const ALLOWED_EXTS = Array.from(new Set([...COLLAB_ALLOWED_EXTS_UNION, '.zip']));
  const diskStorage = multer.diskStorage({
    destination: (req, file, cb) => cb(null, UPLOAD_SUBDIR),
    filename: (req, file, cb) => {
      file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8'); // 中文名乱码修复（同 quick-log）
      cb(null, crypto.randomBytes(16).toString('hex') + normalizeAttachmentExt(file.originalname));
    },
  });
  // multer 的竞态：字段数 / 文本过长等限制先触发中止后，排在后面的文件仍会被写盘且不在它的清理名单里。
  // 这里包一层存储：记下本请求写过的每个文件（req._incStored）；中止之后才写完的文件当场删（req._incUploadFailed 在 parseMultipart 的错误分支里置位）。
  // 此时尚未进事务、没有任何记录引用，直接删是安全的。
  const storage = {
    _handleFile(req, file, cb) {
      diskStorage._handleFile(req, file, (err, info) => {
        if (!err && info && info.filename) {
          (req._incStored = req._incStored || []).push({ filename: info.filename });
          if (req._incUploadFailed) cleanupFiles([{ filename: info.filename }]);
        }
        cb(err, info);
      });
    },
    _removeFile(req, file, cb) { diskStorage._removeFile(req, file, cb); },
  };
  const upload = multer({
    storage,
    // 文本字段也设上限：最长文本字段 readText 默认 2000 字（按 UTF-8 最多约 6KB），fieldSize 64KB 留足余量；
    // 登记最多 8 个字段、填原因 5 个，fields 30 够用；parts = fields + 文件数。超限走 parseMultipart 的 400 分支
    limits: { fileSize: R.UPLOAD_MAX_BYTES, files: R.UPLOAD_MAX_FILES, fields: 30, fieldSize: 64 * 1024, parts: 30 + R.UPLOAD_MAX_FILES + 5 },
    fileFilter: (req, file, cb) => {
      const ext = normalizeAttachmentExt(file.originalname);
      if (!ext) return cb(new Error('文件名为空或包含非法字符'));
      if (!ALLOWED_EXTS.includes(ext)) return cb(new Error(`不支持的扩展名 ${ext}`));
      return cb(null, true);
    },
  });
  const relOf = (file) => `incident/${file.filename}`;
  function cleanupFiles(files) {
    for (const f of files || []) {
      try { safeDeleteFileSync(relOf(f), UPLOAD_DIR); } catch (e) { logger.warn(`[incident] 清理上传文件失败: ${e && e.message}`); }
    }
  }
  // 只有 multipart 请求才走 multer；其余（JSON）直接放行
  function parseMultipart(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    return upload.array('files', R.UPLOAD_MAX_FILES)(req, res, (err) => {
      if (!err) return next();
      req._incUploadFailed = true;
      cleanupFiles(req.files);
      cleanupFiles(req._incStored);   // multer 没清到的（见上方 storage 注释）；ENOENT 安全
      return res.status(400).json({ error: '上传文件失败：' + err.message, message: '上传文件失败：' + err.message, code: 'INCIDENT_UPLOAD_INVALID' });
    });
  }

  function sendError(res, err) {
    if (err && Number.isInteger(err.status) && typeof err.code === 'string') {
      return res.status(err.status).json({ error: err.message, message: err.message, code: err.code });
    }
    logger.error('[incident] 未预期错误:', err && err.stack || err);
    return res.status(500).json({ error: '内部错误', message: '内部错误', code: 'INCIDENT_INTERNAL' });
  }
  // 失败后清理本次上传的文件。连接层契约（routes/sysbuild/db.js withWriteTxn 注释）：txnOutcome 只是参考，
  // 删文件前必须事务结束后用 withRead 回读，确认没有记录引用才删；回读失败（或模块不可用）时全部保留。
  async function cleanupUnreferenced(uploaded) {
    if (!uploaded.length) return;
    const rels = uploaded.map(relOf);
    let referenced;
    try {
      const rows = await db.withRead((q) => q.all(`SELECT file_name FROM incident_attachments WHERE file_name IN (${rels.map(() => '?').join(',')})`, rels));
      referenced = new Set(rows.map((r) => r.file_name));
    } catch (e) {
      logger.warn(`[incident] 失败后回读附件引用失败，本次上传的 ${uploaded.length} 个文件全部保留（按记录核对口径人工处理）: ${e && e.message}`);
      return;
    }
    cleanupFiles(uploaded.filter((f) => !referenced.has(relOf(f))));
  }
  // 统一收口：失败时先回读再删本次上传且没被任何记录引用的文件
  async function respond(req, res, work) {
    const uploaded = Array.isArray(req.files) ? req.files : [];
    let out;
    try {
      out = await work(uploaded);
    } catch (err) {
      await cleanupUnreferenced(uploaded);
      return sendError(res, err);
    }
    // 提交已成功：序列化 / 写响应的异常不再触发附件清理（附件已被记录引用）
    return res.json(out);
  }

  // ── 读写助手 ─────────────────────────────────────────────────────────────────────────────
  const personName = (u) => u.display_name || u.username || `user#${u.id}`;

  async function requireActor(q, req) {
    const actor = await R.loadActor(q, req.user && req.user.id);
    if (!actor) throw R.forbidden('账号不存在或未启用');
    return actor;
  }
  async function loadIncident(q, id) {
    const inc = await q.get('SELECT * FROM incidents WHERE id = ?', [id]);
    if (!inc) throw R.notFound();
    return inc;
  }
  // 跟进人候选校验：存在、启用、角色在范围内、不在排除名单
  async function loadHandlerCandidate(q, rawId, excludeIds) {
    const id = R.parseId(rawId);
    if (!id) throw R.invalid('跟进人必选');
    const u = await q.get('SELECT id, username, display_name, role, status FROM users WHERE id = ?', [id]);
    if (!u || u.status !== 'active' || !R.FOLLOWER_ROLES.includes(u.role)) throw R.invalid('该账号不能作为跟进人（须启用，且角色为管理员 / 发布者 / 开发者）');
    if (excludeIds.includes(id)) throw R.invalid('跟进人不能是建单人或当前跟进人');
    return { id, name: personName(u) };
  }
  async function insertEvent(q, inc, actor, auth, action, { to, note, changes }) {
    const r = await q.run(
      `INSERT INTO incident_events (incident_id, action, operator_id, operator_name, by_super_admin, on_behalf_of_id, on_behalf_of_name, from_status, to_status, note, changes_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
      [inc.id, action, actor.id, actor.name, auth && auth.bySuper ? 1 : 0, auth && auth.onBehalf ? auth.onBehalf.id : null, auth && auth.onBehalf ? auth.onBehalf.name : null,
        inc.status, to || inc.status, note || null, changes && changes.length ? JSON.stringify(changes) : null]
    );
    return r.lastID;
  }
  async function bindFiles(q, incidentId, eventId, actor, files) {
    for (const f of files) {
      await q.run(
        `INSERT INTO incident_attachments (incident_id, event_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name)
         VALUES (?,?,?,?,?,?,?,?)`,
        [incidentId, eventId, relOf(f), f.originalname, typeof f.size === 'number' ? f.size : null, f.mimetype || null, actor.id, actor.name]
      );
    }
  }

  // ── 输出整形 ─────────────────────────────────────────────────────────────────────────────
  const parseSystems = (text) => { try { const v = JSON.parse(text); return Array.isArray(v) ? v : []; } catch (_) { return []; } };
  function shapeIncident(row) {
    const cat = Object.prototype.hasOwnProperty.call(R.CAUSE_BY_CODE, row.cause_category) ? R.CAUSE_BY_CODE[row.cause_category] : undefined;
    return {
      id: row.id,
      code: R.incidentCode(row.id),
      title: row.title,
      register_mode: row.register_mode,
      register_mode_label: R.REGISTER_MODE_LABELS[row.register_mode],
      status: row.status,
      status_label: R.STATUS_LABELS[row.status],
      phenomenon: row.phenomenon,
      occurred_at: row.occurred_at,
      recovered_at: row.recovered_at,
      duration_minutes: R.durationMinutes(row.occurred_at, row.recovered_at),
      affected_systems: parseSystems(row.affected_systems),
      affected_other_note: row.affected_other_note,
      creator_id: row.creator_id,
      creator_name: row.creator_name,
      handler_id: row.handler_id,
      handler_name: row.handler_name,
      cause_category: row.cause_category,
      cause_category_label: cat ? cat.label : null,
      cause_needs_object: cat ? cat.needs_object : false,
      cause_object: row.cause_object,
      cause_note: row.cause_note,
      cause_handling: row.cause_handling,
      cause_measures: row.cause_measures,
      unconfirmed_by_handler: row.unconfirmed_by_handler === 1,
      created_at: row.created_at,
      updated_at: row.updated_at,
    };
  }

  // 详情：主表、事件、附件、通知行、当前用户可用动作与可发送的通知行
  async function buildDetail(q, id, actor) {
    const inc = await loadIncident(q, id);
    const events = (await q.all('SELECT * FROM incident_events WHERE incident_id = ? ORDER BY id ASC', [id])).map((e) => {
      let changes = null;
      if (e.changes_json) { try { changes = JSON.parse(e.changes_json); } catch (_) { changes = null; } }
      return {
        id: e.id, action: e.action, action_label: (R.ACTIONS[e.action] && R.ACTIONS[e.action].label) || EXTRA_ACTION_LABELS[e.action] || e.action,
        operator_id: e.operator_id, operator_name: e.operator_name,
        by_super_admin: e.by_super_admin === 1, on_behalf_of_id: e.on_behalf_of_id, on_behalf_of_name: e.on_behalf_of_name,
        from_status: e.from_status, to_status: e.to_status, note: e.note, changes, created_at: e.created_at,
      };
    });
    const active = R.ACTIONS.reply.from.includes(inc.status);
    const attachments = (await q.all('SELECT * FROM incident_attachments WHERE incident_id = ? AND removed_at IS NULL ORDER BY id ASC', [id])).map((a) => ({
      id: a.id, event_id: a.event_id, original_name: a.original_name, file_size: a.file_size, mime_type: a.mime_type,
      uploaded_by: a.uploaded_by, uploaded_by_name: a.uploaded_by_name, created_at: a.created_at,
      is_image: IMAGE_EXT_RE.test(a.original_name) || /^image\//.test(a.mime_type || ''),
      // 转出的人只读（用户 J 定）：上传者须仍是建单人或当前跟进人
      can_remove: active && ((actor.id === a.uploaded_by && (actor.id === inc.creator_id || actor.id === inc.handler_id)) || actor.isSuper),
    }));
    const noteRows = await q.all('SELECT * FROM incident_notifications WHERE incident_id = ?', [id]);
    const notifyOpen = active;
    const slot = (key, recipientId, recipientName, senderOk) => {
      const n = noteRows.find((r) => r.recipient_id === recipientId);
      return {
        slot: key, recipient_id: recipientId, recipient_name: recipientName,
        status: n ? n.notify_status : 'not_sent', notified_at: n ? n.notified_at : null, read_at: n ? n.read_at : null,
        can_send: notifyOpen && (actor.isSuper || senderOk),
        // 查已读：建单人、当前跟进人、平台管理员（与 notify.js 的 notify-read-status 同口径）
        can_query_read: actor.isSuper || actor.id === inc.creator_id || actor.id === inc.handler_id,
      };
    };
    const notifications = [
      slot('handler', inc.handler_id, inc.handler_name, actor.id === inc.creator_id),
      slot('creator', inc.creator_id, inc.creator_name, actor.id === inc.handler_id),
    ];
    return {
      incident: shapeIncident(inc),
      events,
      attachments,
      notifications,
      actions: R.availableActions(actor, inc),
      viewer: { id: actor.id, is_creator: actor.id === inc.creator_id, is_handler: actor.id === inc.handler_id, is_super_admin: actor.isSuper },
    };
  }
  const EXTRA_ACTION_LABELS = { register: '登记', remove_attachment: '移除附件', notify: '发送通知' };

  // ── GET /incidents/meta ──────────────────────────────────────────────────────────────────
  router.get('/incidents/meta', async (req, res) => {
    try {
      const actor = await db.withRead((q) => requireActor(q, req));
      res.json({
        can_register: actor.canRegister,
        is_super_admin: actor.isSuper,
        current_user: { id: actor.id, name: actor.name },
        register_modes: Object.entries(R.REGISTER_MODE_LABELS).map(([code, label]) => ({ code, label })),
        statuses: Object.entries(R.STATUS_LABELS).map(([code, label]) => ({ code, label })),
        affected_systems: R.AFFECTED_SYSTEMS,
        affected_other: R.AFFECTED_OTHER,
        cause_categories: R.CAUSE_CATEGORIES,
        actions: Object.fromEntries(Object.entries(R.ACTIONS).map(([code, d]) => [code, { label: d.label, by: d.by, attach: !!d.attach }])),
        upload: { max_files: R.UPLOAD_MAX_FILES, max_bytes: R.UPLOAD_MAX_BYTES, exts: ALLOWED_EXTS },
        form_tip: '不要填写密码、令牌、账号口令；截图前遮挡敏感信息。本模块所有登录用户可见。',
      });
    } catch (err) { sendError(res, err); }
  });

  // ── GET /incidents/handler-candidates ────────────────────────────────────────────────────
  router.get('/incidents/handler-candidates', async (req, res) => {
    try {
      const items = await db.withRead(async (q) => {
        const actor = await requireActor(q, req);
        const exclude = [];
        if (req.query.incident !== undefined && req.query.incident !== '') {
          const id = R.parseId(req.query.incident);
          if (!id) throw R.notFound();
          const inc = await loadIncident(q, id);
          exclude.push(inc.creator_id, inc.handler_id);
        } else {
          exclude.push(actor.id); // 还没有记录：登记人自己将是建单人
        }
        const rows = await q.all(
          `SELECT id, username, display_name, role FROM users WHERE status = 'active' AND role IN (${R.FOLLOWER_ROLES.map(() => '?').join(',')}) ORDER BY id`,
          R.FOLLOWER_ROLES
        );
        return rows.filter((u) => !exclude.includes(u.id)).map((u) => ({ id: u.id, name: personName(u), role: u.role }));
      });
      res.json({ items });
    } catch (err) { sendError(res, err); }
  });

  // ── GET /incidents ───────────────────────────────────────────────────────────────────────
  const escapeLike = (s) => s.replace(/[\\%_]/g, (m) => '\\' + m);
  router.get('/incidents', async (req, res) => {
    try {
      const out = await db.withRead(async (q) => {
        const actor = await requireActor(q, req);
        const where = [];
        const params = [];
        const { status, cause_category: cause, affected_system: system, occurred_from: from, occurred_to: to, mine, keyword } = req.query;
        if (typeof status === 'string' && status) {
          if (!STATUS_FILTERS.includes(status)) throw R.invalid('状态筛选不合法');
          where.push('status = ?'); params.push(status);
        } else {
          where.push("status != 'voided'"); // 默认不含已作废
        }
        if (typeof cause === 'string' && cause) { where.push('cause_category = ?'); params.push(cause); }
        if (typeof system === 'string' && system) { where.push('EXISTS (SELECT 1 FROM json_each(incidents.affected_systems) WHERE value = ?)'); params.push(system); }
        if (typeof from === 'string' && /^\d{4}-\d{2}-\d{2}/.test(from)) { where.push('occurred_at >= ?'); params.push(from.length === 10 ? `${from} 00:00` : from.replace('T', ' ').slice(0, 16)); }
        if (typeof to === 'string' && /^\d{4}-\d{2}-\d{2}/.test(to)) { where.push('occurred_at <= ?'); params.push(to.length === 10 ? `${to} 23:59` : to.replace('T', ' ').slice(0, 16)); }
        if (mine === '1' || mine === 'true') { where.push('(creator_id = ? OR handler_id = ?)'); params.push(actor.id, actor.id); }
        if (typeof keyword === 'string' && keyword.trim()) {
          const k = keyword.trim().slice(0, 100);
          const codeMatch = /^GZ-?0*([1-9]\d*)$/i.exec(k);
          const like = `%${escapeLike(k)}%`;
          where.push(`(title LIKE ? ESCAPE '\\' OR phenomenon LIKE ? ESCAPE '\\' OR cause_note LIKE ? ESCAPE '\\'${codeMatch ? ' OR id = ?' : ''})`);
          params.push(like, like, like);
          if (codeMatch) params.push(Number(codeMatch[1]));
        }
        let page = parseInt(req.query.page, 10);
        if (!Number.isInteger(page) || page < 1) page = 1;
        let pageSize = parseInt(req.query.pageSize, 10);
        if (!Number.isInteger(pageSize) || pageSize < 1) pageSize = 20;
        if (pageSize > 100) pageSize = 100;
        const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
        const total = (await q.get(`SELECT COUNT(*) AS c FROM incidents ${whereSql}`, params)).c;
        const rows = await q.all(`SELECT * FROM incidents ${whereSql} ORDER BY occurred_at DESC, id DESC LIMIT ? OFFSET ?`, [...params, pageSize, (page - 1) * pageSize]);
        return { items: rows.map(shapeIncident), total, page, pageSize };
      });
      res.json(out);
    } catch (err) { sendError(res, err); }
  });

  // ── 附件：下载 / 移除（放在 /incidents/:id 之前注册）────────────────────────────────────────
  router.get('/incidents/attachments/:attId/download', async (req, res) => {
    try {
      const attId = R.parseId(req.params.attId);
      const att = attId ? await db.withRead((q) => q.get('SELECT file_name, original_name, removed_at FROM incident_attachments WHERE id = ?', [attId])) : null;
      if (!att || att.removed_at) return res.status(404).json({ error: '附件不存在', message: '附件不存在', code: 'INCIDENT_ATTACHMENT_NOT_FOUND' });
      const base = path.resolve(UPLOAD_SUBDIR);
      const absPath = path.resolve(UPLOAD_DIR, att.file_name);
      if (!absPath.startsWith(base + path.sep)) {
        logger.warn(`[incident] 下载路径越界拦截: ${att.file_name}`);
        return res.status(403).json({ error: '非法文件路径', message: '非法文件路径', code: 'INCIDENT_FORBIDDEN' });
      }
      if (!fs.existsSync(absPath)) return res.status(404).json({ error: '附件文件不存在', message: '附件文件不存在', code: 'INCIDENT_ATTACHMENT_NOT_FOUND' });
      return res.download(absPath, att.original_name || path.basename(absPath));
    } catch (err) { return sendError(res, err); }
  });

  // ── 历史异常台账下载（放在 /incidents/:id 之前注册）──────────────────────────────────────
  router.get('/incidents/history-ledger/download', async (req, res) => {
    try {
      await db.withRead((q) => requireActor(q, req));
      // 只有「文件不存在 / 路径不是目录」算 404；权限等其他读取异常交 sendError 报 500（codex 15 号 LOW）。
      const isMissing = (e) => !!e && (e.code === 'ENOENT' || e.code === 'ENOTDIR');
      const notFound = () => res.status(404).json({ error: '历史异常台账文件不存在', message: '历史异常台账文件不存在', code: 'INCIDENT_HISTORY_LEDGER_NOT_FOUND' });
      let st = null;
      try { st = fs.lstatSync(HISTORY_LEDGER_FILE); } catch (e) { if (!isMissing(e)) throw e; st = null; }
      if (!st || !st.isFile()) {
        logger.warn('[incident] 历史异常台账文件不存在或不是普通文件');
        return notFound();
      }
      res.setHeader('X-Content-Type-Options', 'nosniff');
      // 不支持区间请求（整份下载即可），免得出错时回 416 并带出 Content-Range（codex 18R LOW）
      return res.download(HISTORY_LEDGER_FILE, HISTORY_LEDGER_NAME, { acceptRanges: false }, (err) => {
        if (!err) return;
        // 客户端已断开：没有可回的对象，只记日志
        if (res.destroyed || res.writableEnded) { logger.warn('[incident] 历史异常台账下载时客户端已断开:', err.message); return; }
        // 已开始传输：只能断开连接，客户端据此判下载失败（codex 15 号 MEDIUM）。
        if (res.headersSent) { logger.warn('[incident] 历史异常台账下载中断:', err.message); res.destroy(err); return; }
        // 未开始传输：先撤掉 send 预设的文件专用头，再按自己的错误码回 JSON
        // （不把 send 模块的错误对象交给 sendError，它的 message 含服务器绝对路径）。
        logger.error('[incident] 历史异常台账下载失败:', err.message);
        ['Content-Disposition', 'Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'ETag', 'Last-Modified', 'Cache-Control']
          .forEach((h) => res.removeHeader(h));
        if (isMissing(err)) return notFound();
        if (err.status === 412) return res.status(412).json({ error: '请求前置条件不满足', message: '请求前置条件不满足', code: 'INCIDENT_HISTORY_LEDGER_PRECONDITION_FAILED' });
        return res.status(500).json({ error: '历史异常台账读取失败', message: '历史异常台账读取失败', code: 'INCIDENT_HISTORY_LEDGER_READ_FAILED' });
      });
    } catch (err) { return sendError(res, err); }
  });

  router.post('/incidents/attachments/:attId/remove', async (req, res) => {
    try {
      const attId = R.parseId(req.params.attId);
      const out = await db.withWriteTxn(async (q) => {
        const actor = await requireActor(q, req);
        const att = attId ? await q.get('SELECT * FROM incident_attachments WHERE id = ?', [attId]) : null;
        if (!att || att.removed_at) throw R.bizError(404, 'INCIDENT_ATTACHMENT_NOT_FOUND', '附件不存在');
        const inc = await loadIncident(q, att.incident_id);
        if (!R.ACTIONS.reply.from.includes(inc.status)) throw R.stateChanged(); // 只在未归档、未作废时可移除
        let auth = null;
        // 转出的人只读（用户 J 定）：上传者须仍是建单人或当前跟进人
        if (actor.id === att.uploaded_by && (actor.id === inc.creator_id || actor.id === inc.handler_id)) auth = { bySuper: false, onBehalf: null };
        else if (actor.isSuper) auth = { bySuper: true, onBehalf: { id: att.uploaded_by, name: att.uploaded_by_name } };
        if (!auth) throw R.forbidden('只有上传者本人可以移除附件');
        const upd = await q.run("UPDATE incident_attachments SET removed_at = datetime('now','localtime') WHERE id = ? AND removed_at IS NULL", [attId]);
        if (upd.changes === 0) throw R.bizError(404, 'INCIDENT_ATTACHMENT_NOT_FOUND', '附件不存在');
        await insertEvent(q, inc, actor, auth, 'remove_attachment', { note: att.original_name });
        return { fileName: att.file_name, detail: await buildDetail(q, inc.id, actor) };
      });
      safeDeleteFileSync(out.fileName, UPLOAD_DIR); // 提交成功后再删物理文件
      res.json({ success: true, ...out.detail });
    } catch (err) { sendError(res, err); }
  });

  // ── POST /incidents 登记 ─────────────────────────────────────────────────────────────────
  router.post('/incidents', parseMultipart, (req, res) => respond(req, res, async (files) => {
    const body = req.body || {};
    return db.withWriteTxn(async (q) => {
      const actor = await requireActor(q, req);
      if (!actor.canRegister) throw R.forbidden('只有管理员可以登记故障记录');
      const now = new Date();
      const mode = body.register_mode;
      if (!['live', 'after'].includes(mode)) throw R.invalid('登记方式必选（事发 / 事后）');
      const title = R.readText(body, 'title', '标题', { required: true, max: 100 });
      const phenomenon = R.readText(body, 'phenomenon', '现象', { required: true });
      const occurredAt = R.readMinute(body.occurred_at, '发生时间', now);
      const { systems, otherNote } = R.readAffectedSystems(body);
      let recoveredAt = null;
      if (mode === 'after') {
        recoveredAt = R.readMinute(body.recovered_at, '恢复时间', now);
        R.assertRecoveryOrder(occurredAt, recoveredAt);
      }
      const handler = await loadHandlerCandidate(q, body.handler_id, [actor.id]);
      const status = mode === 'live' ? 'handling' : 'await_cause';
      const ins = await q.run(
        `INSERT INTO incidents (title, register_mode, status, phenomenon, occurred_at, recovered_at, affected_systems, affected_other_note, creator_id, creator_name, handler_id, handler_name)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
        [title, mode, status, phenomenon, occurredAt, recoveredAt, JSON.stringify(systems), otherNote, actor.id, actor.name, handler.id, handler.name]
      );
      const id = ins.lastID;
      const eventId = await insertEvent(q, { id, status: null }, actor, null, 'register', { to: status });
      await bindFiles(q, id, eventId, actor, files);
      return { success: true, ...(await buildDetail(q, id, actor)) };
    });
  }));

  // ── GET /incidents/:id 详情 ──────────────────────────────────────────────────────────────
  router.get('/incidents/:id', async (req, res) => {
    try {
      const id = R.parseId(req.params.id);
      if (!id) throw R.notFound();
      const out = await db.withRead(async (q) => buildDetail(q, id, await requireActor(q, req)));
      res.json(out);
    } catch (err) { sendError(res, err); }
  });

  // ── POST /incidents/:id/actions/:code 其余动作 ───────────────────────────────────────────
  // 每个动作算出：要写的主表列（set）、事件说明（note）、改动明细（changes）
  async function applyAction(q, code, { inc, body, now }) {
    switch (code) {
      case 'reply':
        return { set: {}, note: R.readText(body, 'content', '回复内容', { required: true }) };
      case 'edit': {
        const next = {};
        if (body.title !== undefined) next.title = R.readText(body, 'title', '标题', { required: true, max: 100 });
        if (body.phenomenon !== undefined) next.phenomenon = R.readText(body, 'phenomenon', '现象', { required: true });
        if (body.occurred_at !== undefined) next.occurred_at = R.readMinute(body.occurred_at, '发生时间', now);
        if (body.affected_systems !== undefined) {
          const { systems, otherNote } = R.readAffectedSystems(body);
          next.affected_systems = JSON.stringify(systems);
          next.affected_other_note = otherNote;
        }
        if (body.recovered_at !== undefined) {
          if (!inc.recovered_at) throw R.invalid('尚无恢复时间，不能修改恢复时间');
          next.recovered_at = R.readMinute(body.recovered_at, '恢复时间', now);
        }
        const recovered = next.recovered_at || inc.recovered_at;
        if (recovered) R.assertRecoveryOrder(next.occurred_at || inc.occurred_at, recovered);
        // diffFields 只比 next 里出现的键；受影响系统先转成可读文本再比较
        const view = (o) => (o.affected_systems === undefined ? o : { ...o, affected_systems: parseSystems(o.affected_systems).join('、') });
        const changes = R.diffFields(view(inc), view(next), FIELD_LABELS);
        if (changes.length === 0) throw R.invalid('没有改动');
        return { set: next, changes };
      }
      case 'resolve': {
        const recoveredAt = body.recovered_at ? R.readMinute(body.recovered_at, '恢复时间', now) : R.nowMinute(now);
        R.assertRecoveryOrder(inc.occurred_at, recoveredAt);
        return { set: { recovered_at: recoveredAt }, changes: [{ field: FIELD_LABELS.recovered_at, old: inc.recovered_at, new: recoveredAt }] };
      }
      case 'recur':
        return { set: { recovered_at: null }, note: R.readText(body, 'reason', '理由', { required: true, max: 500 }), changes: [{ field: FIELD_LABELS.recovered_at, old: inc.recovered_at, new: null }] };
      case 'fill_cause': {
        const cause = R.readCause(body);
        const catLabel = (c) => (Object.prototype.hasOwnProperty.call(R.CAUSE_BY_CODE, c) ? R.CAUSE_BY_CODE[c].label : c);
        const changes = R.diffFields(inc, cause, FIELD_LABELS).map((c) => (c.field === FIELD_LABELS.cause_category ? { ...c, old: c.old === null ? null : catLabel(c.old), new: catLabel(c.new) } : c));
        return { set: { ...cause, unconfirmed_by_handler: 0 }, changes };
      }
      case 'reject_cause':
      case 'reopen':
      case 'void':
        return { set: {}, note: R.readText(body, 'reason', '理由', { required: true, max: 500 }) };
      case 'archive':
        return { set: {} };
      case 'archive_proxy': {
        const note = R.readText(body, 'reason', '理由', { required: true, max: 500 });
        if (inc.status !== 'handling') return { set: { unconfirmed_by_handler: 1 }, note };
        if (body.recovered_at === undefined || body.recovered_at === '') throw R.invalid('处理中代为归档须填写恢复时间');
        const recoveredAt = R.readMinute(body.recovered_at, '恢复时间', now);
        R.assertRecoveryOrder(inc.occurred_at, recoveredAt);
        return { set: { recovered_at: recoveredAt, unconfirmed_by_handler: 1 }, note, changes: [{ field: FIELD_LABELS.recovered_at, old: inc.recovered_at, new: recoveredAt }] };
      }
      case 'transfer':
      case 'reassign': {
        const note = R.readText(body, 'reason', '理由', { required: true, max: 500 });
        const h = await loadHandlerCandidate(q, body.handler_id, [inc.creator_id, inc.handler_id]);
        return { set: { handler_id: h.id, handler_name: h.name }, note, changes: [{ field: FIELD_LABELS.handler, old: inc.handler_name, new: h.name }] };
      }
      default:
        throw R.invalid('不支持的动作');
    }
  }

  router.post('/incidents/:id/actions/:code', parseMultipart, (req, res) => respond(req, res, async (uploaded) => {
    const id = R.parseId(req.params.id);
    if (!id) throw R.notFound();
    const code = req.params.code;
    const def = Object.prototype.hasOwnProperty.call(R.ACTIONS, code) ? R.ACTIONS[code] : null;
    if (!def) throw R.bizError(404, 'INCIDENT_UNKNOWN_ACTION', '不支持的动作');
    const files = def.attach ? uploaded : [];
    const body = req.body || {};
    const out = await db.withWriteTxn(async (q) => {
      const actor = await requireActor(q, req);
      const inc = await loadIncident(q, id);
      const auth = R.authorize(actor, inc, def.by);
      if (!auth) throw R.forbidden();
      if (!def.from.includes(inc.status)) throw R.stateChanged();
      const { set, note, changes } = await applyAction(q, code, { inc, body, now: new Date() });
      const cols = Object.keys(set).map((k) => `${k} = ?`);
      const vals = Object.keys(set).map((k) => set[k]);
      if (def.to) { cols.push('status = ?'); vals.push(def.to); }
      // 按「记录 id + 当前状态」条件更新：没更新到就是状态已变化
      const upd = await q.run(
        `UPDATE incidents SET ${[...cols, "updated_at = datetime('now','localtime')"].join(', ')} WHERE id = ? AND status = ?`,
        [...vals, id, inc.status]
      );
      if (upd.changes === 0) throw R.stateChanged();
      const eventId = await insertEvent(q, inc, actor, auth, code, { to: def.to, note, changes });
      await bindFiles(q, id, eventId, actor, files);
      return { success: true, ...(await buildDetail(q, id, actor)) };
    });
    if (!def.attach) cleanupFiles(uploaded); // 不带附件的动作收到的文件不留
    return out;
  }));

  return { router, buildDetail, shapeIncident, requireActor, loadIncident, sendError, _internals: { UPLOAD_SUBDIR, ALLOWED_EXTS } };
}

module.exports = { createRoutes };

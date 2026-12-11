// routes/incident/index.js — 故障记录模块：工厂、就绪闸门、路由装配
//   方案 SSOT = docs/local/故障记录/故障记录_方案_20261210_v3.0.md
//
// 照 routes/sysbuild/index.js 的工厂形状：module.exports = (deps) => {...}，缺必需注入即 throw；返回 { router, initSchema, getReadiness }。
//   连接层复用项目管理模块的 createSysbuildDb（独立连接 + 模块锁 + 写事务），在本文件出口把它的五个错误码映射成 INCIDENT_*；
//   server.js 只做四件事：实例化 + app.use('/api', router)、启动时调用 initSchema()、/api/health/ready 的 modules 增加 incident、
//   UPLOADS_PROTECTED_DIRS（routes/model-center/uploads-guard.js）增加 'incident'。
'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');
const { createSysbuildDb } = require('../sysbuild/db');
const schema = require('./schema');
const { createRoutes } = require('./routes');
const { createNotifyRoutes } = require('./notify');

// 连接层五个错误码 → 本模块出口错误码与提示语（本文件里唯一允许出现连接层前缀字面量的地方）
const ERROR_MAP = Object.freeze({
  SYSBUILD_SCHEMA_INITIALIZING: { code: 'INCIDENT_NOT_READY', message: '故障记录模块正在初始化，请稍后重试' },
  SYSBUILD_SCHEMA_NOT_READY: { code: 'INCIDENT_NOT_READY', message: '故障记录模块初始化失败，需人工处理后重启' },
  SYSBUILD_BUSY: { code: 'INCIDENT_BUSY', message: '系统繁忙，请稍后重试' },
  SYSBUILD_INTERNAL: { code: 'INCIDENT_INTERNAL', message: '内部错误' },
  SYSBUILD_UNAVAILABLE: { code: 'INCIDENT_UNAVAILABLE', message: '故障记录模块暂不可用，需重启服务恢复' },
});

module.exports = (deps) => {
  const REQUIRED_DEPS = [
    'logger', 'DB_FILE', 'authenticateToken', 'UPLOAD_DIR',
    'normalizeAttachmentExt', 'safeDeleteFileSync', 'COLLAB_ALLOWED_EXTS_UNION',
    'dingtalkNotify', 'readSystemConfig', 'sendIssueDingtalkRaw', 'getSafePlatformBaseUrl', 'callDingtalkWithTokenRetry',
  ];
  for (const k of REQUIRED_DEPS) {
    if (deps[k] === undefined) throw new Error('routes/incident 缺注入依赖: ' + k);
  }
  const {
    logger, DB_FILE, authenticateToken, UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync, COLLAB_ALLOWED_EXTS_UNION,
    dingtalkNotify, readSystemConfig, sendIssueDingtalkRaw, getSafePlatformBaseUrl, callDingtalkWithTokenRetry,
  } = deps;
  const UPLOAD_SUBDIR = path.join(UPLOAD_DIR, 'incident');

  // 连接层的日志前缀换成 [incident]
  const swap = (args) => args.map((a) => (typeof a === 'string' ? a.replace(/\[sysbuild\]/g, '[incident]') : a));
  const moduleLogger = {
    info: (...a) => logger.info(...swap(a)),
    warn: (...a) => logger.warn(...swap(a)),
    error: (...a) => logger.error(...swap(a)),
    debug: (...a) => (typeof logger.debug === 'function' ? logger.debug(...swap(a)) : undefined),
  };

  const rawDb = createSysbuildDb({
    logger: moduleLogger,
    DB_FILE,
    schemaObjects: schema.SCHEMA_OBJECTS,
    busyTimeoutMs: deps.busyTimeoutMs,
    lockTimeoutMs: deps.lockTimeoutMs,
    processExit: deps.processExit,
    enableTestHooks: deps.enableTestHooks === true,
    // 发布前预建上传目录；失败即初始化失败（503 INCIDENT_NOT_READY）
    beforePublish: () => { fs.mkdirSync(UPLOAD_SUBDIR, { recursive: true }); },
  });

  // 出口错误码映射：连接层抛出的错误换成 INCIDENT_*（业务错误原样透传）；txnOutcome 保留给调用方判断是否清理上传文件
  function mapDbError(err) {
    const hit = err && typeof err.code === 'string' ? ERROR_MAP[err.code] : null;
    if (!hit) return err;
    const e = new Error(hit.message);
    e.status = err.status;
    e.code = hit.code;
    if (err.txnOutcome !== undefined) e.txnOutcome = err.txnOutcome;
    e.cause = err;
    return e;
  }
  const db = {
    withRead: async (fn) => { try { return await rawDb.withRead(fn); } catch (e) { throw mapDbError(e); } },
    withWriteTxn: async (fn) => { try { return await rawDb.withWriteTxn(fn); } catch (e) { throw mapDbError(e); } },
  };
  function getReadiness() {
    const r = rawDb.getReadiness();
    if (r.ready) return { ready: true, code: null };
    return { ready: false, code: ERROR_MAP[r.code] ? ERROR_MAP[r.code].code : 'INCIDENT_NOT_READY' };
  }

  // 就绪闸门：只拦 /api/incidents*，未匹配的 /api/* 不受影响
  function requireIncidentReady(req, res, next) {
    const r = rawDb.getReadiness();
    if (!r.ready) {
      const hit = ERROR_MAP[r.code] || ERROR_MAP.SYSBUILD_SCHEMA_NOT_READY;
      return res.status(503).json({ code: hit.code, message: hit.message, error: hit.message });
    }
    return next();
  }

  const main = createRoutes({ db, logger, UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync, COLLAB_ALLOWED_EXTS_UNION });
  // 通知端点挂在同一个路由上（路径 /incidents/:id/notify*）
  createNotifyRoutes({
    router: main.router, db, logger,
    deps: { dingtalkNotify, readSystemConfig, sendIssueDingtalkRaw, getSafePlatformBaseUrl, callDingtalkWithTokenRetry },
    shared: { requireActor: main.requireActor, loadIncident: main.loadIncident, sendError: main.sendError },
  });
  // 紧跟鉴权：本模块全部端点先过登录与就绪闸门，之后才是路由
  const router = express.Router();
  router.use('/incidents', authenticateToken, requireIncidentReady);
  router.use(main.router);

  return {
    initSchema: () => rawDb.initSchema(),
    router,
    getReadiness,
    _internals: { UPLOAD_SUBDIR, ERROR_MAP, db },
  };
};

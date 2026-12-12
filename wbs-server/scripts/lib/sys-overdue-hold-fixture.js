'use strict';
// [超期自动暂缓 方案 v1.5] 进程内夹具：内存库 + 真实系统迭代模块 + 多账号（按令牌区分身份）。
//   仿 lib/sys-expiry-fixture.js：不起服务进程、不碰任何业务库，上传目录用 _sys-attach-test-deps 的进程私有目录。
//   与它的差别：① 令牌 `Bearer u<id>` 对应 users 表里的账号（恢复权限矩阵要多个身份）；② requireAdmin 按角色真判；
//   ③ 钩子多两种——fakeRun(sql,args) 返回非 undefined 时替代真实执行（模拟 changes=0/2/缺失），beforeAll(sql,args)
//   可抛错（模拟读取失败）。
const express = require('express'), sqlite3 = require('sqlite3');
const { listenOnSafePort } = require('./listen-safe-port');

const USERS = [
  [1, 'test-admin', '测试管理员', 'admin'],
  [5, 'dev-valid', '有效开发', 'user'],
  [6, 'dev-removed', '已移除开发', 'user'],
  [7, 'creator', '建单人', 'user'],
  [8, 'stranger', '无关用户', 'user'],
  [9, 'dev-excused', '已免除开发', 'user'],
  [10, 'dev-null', '状态空开发', 'user'],
  [11, 'dev-unknown', '状态未知开发', 'user'],
  [12, 'dev-other', '他单开发', 'user'],
  [13, 'wangtaotao', '测试对接人', 'user'],
  [14, 'dev-pending', '新加开发', 'user'],
];

// options（C2 起，均可缺省）：clock —— 注入给扫描的时钟（deps.expirySweepClock）；timers —— 超期扫描的假定时器
//   （deps.overdueHoldSweepTimers，{ setTimer, clearTimer }）；sweepEnabled === true —— 就绪点启动超期扫描实例
//   （deps.overdueHoldSweepEnabled）；writeEnabled —— 原样给 deps.overdueHoldWriteEnabled（模块内只有严格 true 才写）。
module.exports = async function startOverdueHoldFixture(options = {}) {
  const db = new sqlite3.Database(':memory:');
  const logs = [], hooks = {};
  const rawRun = (sql, args = []) => new Promise((resolve, reject) => db.run(sql, args, function (e) { e ? reject(e) : resolve(this); }));
  const rawAll = (sql, args = []) => new Promise((resolve, reject) => db.all(sql, args, (e, rows) => e ? reject(e) : resolve(rows)));
  const run = async (sql, args = []) => {
    if (hooks.beforeRun) await hooks.beforeRun(sql, args);
    if (hooks.fakeRun) { const fake = await hooks.fakeRun(sql, args); if (fake !== undefined) return fake === null ? undefined : fake; }
    return rawRun(sql, args);
  };
  const all = async (sql, args = []) => { if (hooks.beforeAll) await hooks.beforeAll(sql, args); return rawAll(sql, args); };
  const get = async (sql, args = []) => (await all(sql, args))[0];
  const usersById = new Map();
  const auth = async (req, res, next) => {
    const m = /^Bearer u(\d+)$/.exec(req.headers.authorization || '');
    const u = m && usersById.get(Number(m[1]));
    if (!u) return res.status(401).json({ error: '未登录' });
    req.user = u; next();
  };
  const requireAdmin = (req, res, next) => (req.user && req.user.role === 'admin') ? next() : res.status(403).json({ error: '需要管理员权限' });
  const logger = Object.fromEntries(['info', 'warn', 'error', 'debug'].map(level => [level, (...args) => logs.push({ level, args })]));
  let server, mod;
  const stop = async () => {
    if (mod) await mod.stopExpirySweep();
    if (server) { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
    await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
  };
  try {
    await rawRun("CREATE TABLE users(id INTEGER PRIMARY KEY,username TEXT,display_name TEXT,role TEXT,status TEXT DEFAULT 'active',phone TEXT,dingtalk_user_id TEXT)");
    for (const [id, username, name, role] of USERS) {
      await rawRun('INSERT INTO users(id,username,display_name,role) VALUES(?,?,?,?)', [id, username, name, role]);
      usersById.set(id, { id, username, display_name: name, role });
    }
    const attachDeps = require('../_sys-attach-test-deps');
    mod = require('../../routes/sys-iteration')({
      logger, db, dbRunAsync: run, dbGetAsync: get, dbAllAsync: all, authenticateToken: auth, requireAdmin,
      ...attachDeps, expirySweepEnabled: false,
      expirySweepClock: options.clock, overdueHoldSweepTimers: options.timers,
      overdueHoldSweepEnabled: options.sweepEnabled === true, overdueHoldWriteEnabled: options.writeEnabled,
    });
    mod.initSchema();
    const deadline = Date.now() + 15000;
    while (!mod._internals.SYS_SCHEMA_STATE.ready) {
      if (mod._internals.SYS_SCHEMA_STATE.error || Date.now() > deadline) throw Error(mod._internals.SYS_SCHEMA_STATE.error || 'schema timeout');
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    const app = express(); app.use(express.json()); app.use('/api', mod.router);
    server = await listenOnSafePort(app);
    const base = 'http://127.0.0.1:' + server.address().port;
    const api = async (userId, method, url, body) => {
      const r = await fetch(base + '/api' + url, {
        method, headers: { Authorization: 'Bearer u' + userId, 'Content-Type': 'application/json', Connection: 'close' },
        body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(15000),
      });
      const text = await r.text();
      let parsed; try { parsed = JSON.parse(text); } catch (_) { parsed = { raw: text }; }
      return { status: r.status, body: parsed };
    };
    const DEV_STATUS = { feature: '开发中', improvement: '开发中', bug: '处理中', config: '处理中' };
    let seq = 0;
    // 建一张单并直接摆到 status：建单人、在册名单按参数写；补一条「进入当前状态」的流水（前后状态不同），
    //   让 §7.1 的最近状态变化 B 有定义。roster 每项 { user_id, dev_status, removed }。
    //   C2：enteredAt —— 进入流水的 created_at（缺省用库默认的真实时刻；null 表示写入 NULL）；entry:false —— 不补进入流水（造「无流水」）。
    async function seedIssue(type, status, { createdBy = 7, roster = [{ user_id: 5, dev_status: 'code_submitted' }], enteredAt, entry = true } = {}) {
      const r = await api(1, 'POST', '/sys-issues', { intake_contract_version: 2, type, title: `超期暂缓测试-${type}-${++seq}`, system_name: 'BMS', source: '内部', description: '合成数据', intake_liaison_id: 13 });
      if (r.status !== 201) throw Error('建单失败 ' + JSON.stringify(r));
      const id = r.body.id;
      const first = roster.find(m => !m.removed);
      const assignee = first ? usersById.get(first.user_id) : null;
      await rawRun('UPDATE sys_issues SET status=?, created_by=?, assigned_to=?, assigned_to_name=? WHERE id=?',
        [status, createdBy, assignee ? assignee.id : null, assignee ? assignee.display_name : null, id]);
      for (const m of roster) {
        await rawRun(`INSERT INTO sys_issue_dev_assignees(issue_id,user_id,user_name,is_primary,dev_status,removed_at) VALUES(?,?,?,0,?,?)`,
          [id, m.user_id, usersById.get(m.user_id).display_name, m.dev_status === undefined ? 'code_submitted' : m.dev_status, m.removed ? '2030-01-01 00:00:00' : null]);
      }
      if (entry && enteredAt === undefined) {
        await rawRun(`INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,?,?,?,?,?,?,?)`,
          [id, 'status_change', DEV_STATUS[type], status, '夹具：进入当前状态', null, 1, '测试管理员']);
      } else if (entry) {
        await rawRun(`INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)`,
          [id, 'status_change', DEV_STATUS[type], status, '夹具：进入当前状态', null, 1, '测试管理员', enteredAt]);
      }
      return id;
    }
    const issue = id => rawAll('SELECT * FROM sys_issues WHERE id=?', [id]).then(rows => rows[0]);
    const timeline = id => rawAll('SELECT * FROM sys_issue_timeline WHERE issue_id=? ORDER BY id', [id]);
    return { mod, db, api, base, seedIssue, issue, timeline, rawRun, rawAll, logs, hooks, stop, usersById };
  } catch (e) { await stop(); throw e; }
};

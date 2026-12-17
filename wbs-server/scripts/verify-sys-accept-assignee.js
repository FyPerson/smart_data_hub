// #303 指定验收人，方案 v1.2 第七节 A 组。运行 node wbs-server/scripts/verify-sys-accept-assignee.js
// test-env 就绪后，真实迭代路由只用进程私有库、回环安全端口、合成账号和通知替身。
// 除造账号、模拟资格变化与注入故障外，建单、改派及状态流转均走 HTTP。
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const express = require('express');
const jwt = require('jsonwebtoken');
const sqlite3 = require('sqlite3');
const testEnv = require('./lib/test-env');
const { listenOnSafePort } = require('./lib/listen-safe-port');

const CREATOR = 1, OTHER = 4, DEV = 5, LIAISON = 13;
const NONE = [null, null], A = [2, '验收甲'], B = [3, '验收乙'], SELF = [OTHER, '接手管理员'];
const ACTOR_NAMES = { [CREATOR]: '建单人', [OTHER]: '接手管理员' };
const tokens = new Map();
let db, server, beforeBegin, faultCount = 0, passed = 0;
function pass(label) {
  passed++;
  console.log(`[通过] ${label}`);
}

const run = (sql, args = []) => new Promise((resolve, reject) =>
  db.run(sql, args, function (e) { e ? reject(e) : resolve(this); }));
const all = (sql, args = []) => new Promise((resolve, reject) =>
  db.all(sql, args, (e, rows) => e ? reject(e) : resolve(rows)));
const get = async (sql, args) => (await all(sql, args))[0];

// 等到路由实际取写锁的前一刻再改变账号，用来区分锁外旧快照和锁内读到的新值。
// 同时记录定向触发器的真实命中次数，避免任意 500 让回滚测试误过。
async function routeRun(sql, args) {
  if (beforeBegin && sql === 'BEGIN IMMEDIATE') {
    const hook = beforeBegin;
    beforeBegin = null;
    await hook();
  }
  try {
    return await run(sql, args);
  } catch (err) {
    if (err.code === 'SQLITE_CONSTRAINT' && err.message.includes('assignee_timeline_fault')) faultCount++;
    throw err;
  }
}

async function start(dir) {
  db = new sqlite3.Database(path.join(dir, 'assignee.db'));
  const secret = randomBytes(32);
  const noop = () => {};
  const mod = require('../routes/sys-iteration')({
    logger: { info: noop, warn: noop, error: noop, debug: noop },
    db, dbRunAsync: routeRun, dbGetAsync: get, dbAllAsync: all,
    authenticateToken(req, res, next) {
      try { req.user = jwt.verify((req.headers.authorization || '').slice(7), secret); }
      catch { return res.status(401).json({ error: '未登录' }); }
      next();
    },
    requireAdmin: (req, res, next) => req.user.role === 'admin' ? next() : res.status(403).json({ error: '需要管理员' }),
    ...require('./_sys-attach-test-deps'),
  });
  mod.initSchema();
  const state = mod._internals.SYS_SCHEMA_STATE;
  const deadline = Date.now() + 15000;
  while (!state.ready) {
    if (state.error || Date.now() > deadline) throw Error(state.error || '系统迭代表就绪超时');
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  await run(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT, role TEXT,
    status TEXT DEFAULT 'active', phone TEXT, dingtalk_user_id TEXT)`);
  await run(`INSERT INTO users (id, username, display_name, role, status) VALUES
    (1,'creator','建单人','admin','active'), (2,'first','　验收甲  ','admin','active'),
    (3,'second','验收乙','admin','active'), (4,'other','接手管理员','admin','active'),
    (5,'dev','开发','user','active'), (6,'disabled','停用','admin','disabled'),
    (7,'fallback','　 ','admin','active'), (8,'','','admin','active'),
    (9,'race','锁前姓名','admin','active'), (13,'liaison','对接人','user','active')`);
  for (const u of await all("SELECT id, username, display_name, role FROM users WHERE status='active'")) {
    tokens.set(u.id, jwt.sign(u, secret));
  }
  const app = express();
  app.use(express.json());
  app.use('/api', mod.router);
  server = await listenOnSafePort(app);
}

async function request(path, body, actor = CREATOR) {
  const response = await fetch(`http://127.0.0.1:${server.address().port}/api${path}`, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { Authorization: `Bearer ${tokens.get(actor)}`, 'Content-Type': 'application/json', Connection: 'close' },
    body: JSON.stringify(body), signal: AbortSignal.timeout(15000), redirect: 'error',
  });
  return { status: response.status, body: await response.json() };
}

const api = (suffix, body, actor) => request(`/sys-issues${suffix}`, body, actor);

function expectHttp(r, expected, label, code) {
  if (r.status !== expected) assert.fail(`${label} HTTP 应为 ${expected}，实得 ${r.status} ${JSON.stringify(r.body)}`);
  if (code) assert.equal(r.body.code, code, `${label} 错误码应为 ${code}，实得 ${r.body.code}`);
  return r.body;
}

const issue = id => get('SELECT * FROM sys_issues WHERE id=?', [id]);
const timeline = id => all('SELECT * FROM sys_issue_timeline WHERE issue_id=? ORDER BY id', [id]);
const assignment = row => [row.accept_assignee_id, row.accept_assignee_name];
const forAssignee = rows => rows.filter(e => e.action_code === 'set_accept_assignee');
const assignPath = id => `/${id}/accept-assignee`;
const target = id => ({ accept_assignee_id: id });
const createBody = fields => ({
  intake_contract_version: 2, type: 'bug', description: '指定验收人测试',
  system_name: 'BMS', source: '内部', intake_liaison_id: LIAISON, ...fields,
});

async function snapshot() {
  return {
    issues: await all('SELECT * FROM sys_issues ORDER BY id'),
    timeline: await all('SELECT * FROM sys_issue_timeline ORDER BY id'),
  };
}

async function reject(request, status, code, label) {
  const before = await snapshot();
  expectHttp(await request(), status, label, code);
  assert.deepEqual(await snapshot(), before, `${label} 拒绝后主表与时间线应逐行不变`);
  pass(label);
}

async function unchanged(id, value, label) {
  const before = await snapshot();
  const count = () => get('SELECT total_changes() AS n');
  const initial = await count();
  const body = expectHttp(await api(assignPath(id), target(value), OTHER), 200, label);
  assert.equal(body.changed, false, `${label} 应返回 changed:false`);
  assert.deepEqual(await snapshot(), before, `${label} 同值时主表与时间线应逐行不变`);
  assert.deepEqual(await count(), initial, `${label} 同值时不应执行等值写入`);
  pass(label);
}

async function expectRead(id, who, state, label) {
  const list = expectHttp(await api(''), 200, `${label} 列表`);
  const detail = expectHttp(await api(`/${id}`), 200, `${label} 详情`);
  const rows = list.items.filter(row => row.id === id);
  assert.equal(rows.length, 1, `${label} 列表中目标单应恰有一行`);
  for (const [where, row] of [['列表', rows[0]], ['详情', detail.issue]]) {
    assert.deepEqual([...assignment(row), row.accept_assignee_state], [...who, state], `${label} ${where} 应返回原编号、姓名快照与 ${state}`);
  }
  const history = rows => forAssignee(rows).map(e => [e.id, e.payload_json]).sort((a, b) => a[0] - b[0]);
  assert.deepEqual(history(detail.timeline), history(await timeline(id)), `${label} 详情不得改写历史快照`);
  assert.deepEqual(assignment(await issue(id)), who, `${label} 读取后库中两列`);
  pass(label);
}

function expectEvent(entry, from, to, actor, label, reopen = false) {
  assert.ok(entry, `${label} 应追加一条 set_accept_assignee`);
  assert.deepEqual([entry.event_type, entry.action_code, entry.operator_id, entry.operator_name],
    ['note', 'set_accept_assignee', actor, ACTOR_NAMES[actor]], `${label} 动作类型、动作码及实际操作人`);
  assert.deepEqual(JSON.parse(entry.payload_json), {
    from_id: from[0], from_name: from[1], to_id: to[0], to_name: to[1],
    ...(reopen ? { reason: 'reopen' } : {}),
  }, `${label} 前后编号与姓名快照${reopen ? '及重开原因' : '应恰有四键'}`);
}

async function create(fields, who, label) {
  const body = expectHttp(await api('', createBody(fields)), 201, label);
  const row = await issue(body.id);
  assert.deepEqual([body.status, row.status, row.created_by], ['待受理', '待受理', CREATOR], `${label} 新单落库`);
  assert.deepEqual(assignment(row), who, `${label} 建单写入的两列`);
  const events = await timeline(body.id);
  assert.equal(events.filter(e => e.event_type === 'created').length, 1, `${label} 建单流水应恰一条`);
  const notes = forAssignee(events);
  assert.equal(notes.length, who[0] === null ? 0 : 1, `${label} 建单指定流水条数`);
  if (notes.length) expectEvent(notes[0], NONE, who, CREATOR, label);
  pass(label);
  return body.id;
}

async function change(id, value, who, label, actor = OTHER) {
  const before = await issue(id);
  const oldEvents = await timeline(id);
  const body = expectHttp(await api(assignPath(id), target(value), actor), 200, label);
  assert.equal(body.changed, true, `${label} 应返回 changed:true`);
  const row = await issue(id);
  assert.deepEqual(assignment(row), who, `${label} 改派写入的两列`);
  assert.deepEqual([row.created_by, row.status], [before.created_by, before.status], `${label} 不改建单人或状态`);
  const events = await timeline(id);
  assert.deepEqual(events.slice(0, -1), oldEvents, `${label} 只追加一行且不改旧记录`);
  expectEvent(events.at(-1), assignment(before), who, actor, label);
  pass(label);
}

async function inputsAndChanges() {
  const empty = await create({}, NONE, '[输入] 建单缺键');
  await expectRead(empty, NONE, 'none', '[读取] 未指定');
  await create(target(null), NONE, '[输入] 建单显式 null');
  await create(target(CREATOR), NONE, '[输入] 建单指定自己');
  const id = await create({ ...target(A[0]), accept_assignee_name: '客户端伪造' }, A, '[输入] 建单指定并取服务端姓名');
  await expectRead(id, A, 'valid', '[读取] 在用管理员有效');

  const invalidInput = 'ACCEPT_ASSIGNEE_INVALID_INPUT';
  const badCases = [
    ['数字字符串', '3'], ['空串', ''], ['布尔真', true], ['布尔假', false], ['零', 0],
    ['负数', -1], ['小数', 3.5], ['超大整数', Number.MAX_SAFE_INTEGER + 1], ['数组', [3]], ['对象', { id: 3 }],
  ];
  for (const [name, value] of badCases) {
    await reject(() => api('', createBody(target(value))), 400, invalidInput, `[输入] 建单拒绝${name}`);
    await reject(() => api(assignPath(id), target(value)), 400, invalidInput, `[输入] 改派拒绝${name}`);
  }
  await reject(() => api(assignPath(id), {}), 400, invalidInput, '[输入] 改派拒绝缺键');
  for (const [name, value] of [['非管理员', DEV], ['停用管理员', 6], ['不存在', 999], ['最大安全整数但账号不存在', Number.MAX_SAFE_INTEGER]]) {
    const code = 'ACCEPT_ASSIGNEE_INVALID';
    await reject(() => api('', createBody(target(value))), 400, code, `[资格] 建单拒绝${name}`);
    await reject(() => api(assignPath(id), target(value)), 400, code, `[资格] 改派拒绝${name}`);
  }

  await unchanged(id, A[0], '[同值] 有效编号重提');
  await reject(() => api(`/${id}/edit-in-revision`, target(OTHER)), 400, 'EDIT_FIELD_NOT_ALLOWED', '[权限] 通用编辑不得替代改派');
  await reject(() => api(assignPath(id), target(OTHER), LIAISON), 403, null, '[权限] 对接人不是管理员');
  await change(id, OTHER, SELF, '[权限] 其他管理员可以自己接手');
  await change(id, B[0], B, '[改派] 其他管理员指定第三人');
  await change(id, null, NONE, '[改派] 显式清空');
  await unchanged(id, null, '[同值] 已清空后再次清空');
  await unchanged(id, CREATOR, '[同值] 未指定时传建单人');
  await change(id, A[0], A, '[改派] 建单人可以指定', CREATOR);
  await change(id, CREATOR, NONE, '[改派] 其他管理员传建单人等同清空');
  await expectRead(id, NONE, 'none', '[读取] 清空后');
  for (const who of [[7, 'fallback'], [8, '#8']]) {
    await create(target(who[0]), who, `[姓名] 建单兜底 ${who[1]}`);
    await change(id, who[0], who, `[姓名] 改派兜底 ${who[1]}`);
  }
}

async function eligibility() {
  const id = await create(target(A[0]), A, '[资格] 有效账号建单');
  const before = await snapshot();
  const cases = [
    ["UPDATE users SET display_name='新名字' WHERE id=2", 'valid', '改名保留快照'],
    ["UPDATE users SET status='disabled' WHERE id=2", 'invalid', '停用'],
    ["UPDATE users SET status='active' WHERE id=2", 'valid', '重新启用'],
    ["UPDATE users SET role='user' WHERE id=2", 'invalid', '降权'],
    ["UPDATE users SET role='admin' WHERE id=2", 'valid', '恢复管理员'],
    ['DELETE FROM users WHERE id=2', 'invalid', '删除'],
    ["INSERT INTO users(id,username,display_name,role) VALUES (2,'first','新名字','admin')", 'valid', '账号恢复'],
  ];
  for (const [sql, state, name] of cases) {
    await run(sql);
    await expectRead(id, A, state, `[资格] ${name}`);
    await unchanged(id, A[0], `[同值] ${name}后重提原编号`);
    assert.deepEqual(await snapshot(), before, `[资格] ${name}不改写主表和历史`);
  }
  await change(id, B[0], B, '[姓名] 旧指定人改名后改派，前值沿用历史姓名');
  await run("UPDATE users SET display_name='　验收甲  ' WHERE id=2");
}

async function transactionReads() {
  // 请求已送达，但 SQLite 写锁尚未拿到，目标刚被停用。两条写路径都必须拒绝。
  const id = await create(target(B[0]), B, '[锁内] 改派前已有指定');
  for (const path of ['', assignPath(id)]) {
    const creating = path === '';
    const name = creating ? '建单' : '改派';
    const fields = target(9);
    beforeBegin = () => run("UPDATE users SET status='disabled' WHERE id=9");
    await reject(() => api(path, creating ? createBody(fields) : fields), 400, 'ACCEPT_ASSIGNEE_INVALID', `[锁内] ${name}前目标刚停用`);
    assert.equal(beforeBegin, null, `[锁内] ${name}应经过写锁`);
    await run("UPDATE users SET status='active', display_name='锁前姓名' WHERE id=9");
    beforeBegin = () => run("UPDATE users SET display_name='锁内姓名' WHERE id=9");
    if (creating) await create(fields, [9, '锁内姓名'], '[锁内] 建单取新姓名');
    else await change(id, 9, [9, '锁内姓名'], '[锁内] 改派取新姓名');
    assert.equal(beforeBegin, null, `[锁内] ${name}取姓名时应经过写锁`);
  }
}

async function rollback(request, name) {
  const before = await snapshot();
  const hits = faultCount;
  await run(`CREATE TEMP TRIGGER fail_assignee BEFORE INSERT ON sys_issue_timeline
    WHEN NEW.action_code='set_accept_assignee' BEGIN SELECT RAISE(ABORT,'assignee_timeline_fault'); END`);
  try {
    expectHttp(await request(), 500, `[回滚] ${name}流水失败`);
    assert.equal(faultCount - hits, 1, `[回滚] ${name}应恰好命中一次流水故障`);
    assert.deepEqual(await snapshot(), before, `[回滚] ${name}流水失败后主表和时间线应全部回滚`);
  } finally {
    await run('DROP TRIGGER fail_assignee');
  }
  pass(`[回滚] ${name}失败无残留`);
}

async function writeFailures() {
  const fields = target(A[0]);
  await rollback(() => api('', createBody(fields)), '建单');
  const id = await create(fields, A, '[对照] 撤销故障后同一请求建单成功');
  await rollback(() => api(assignPath(id), target(B[0]), OTHER), '改派');
  await change(id, B[0], B, '[对照] 撤销故障后同一请求改派成功');
  await rollback(() => api(assignPath(id), target(null), OTHER), '清空');
  await change(id, null, NONE, '[对照] 撤销故障后同一请求清空成功');

  // SQLite 也可能无异常地影响零行。另在成功追加流水后改坏主表，核事务内回读能阻止提交。
  const silentlySkipped = [
    ['主表零行', 'BEFORE UPDATE OF accept_assignee_id ON sys_issues BEGIN SELECT RAISE(IGNORE); END', 409, 'CONCURRENT_STATE_CHANGE'],
    ['流水零行', "BEFORE INSERT ON sys_issue_timeline WHEN NEW.action_code='set_accept_assignee' BEGIN SELECT RAISE(IGNORE); END", 500, 'ACCEPT_ASSIGNEE_WRITE_FAILED'],
    ['姓名未保存', `AFTER INSERT ON sys_issue_timeline WHEN NEW.action_code='set_accept_assignee'
      BEGIN UPDATE sys_issues SET accept_assignee_name=NULL WHERE id=NEW.issue_id; END`, 500, 'ACCEPT_ASSIGNEE_WRITE_FAILED'],
  ];
  for (const [name, trigger, status, code] of silentlySkipped) {
    await run(`CREATE TEMP TRIGGER skip_write ${trigger}`);
    try {
      await reject(() => api(assignPath(id), target(B[0]), OTHER), status, code, `[回滚] ${name}`);
    } finally {
      await run('DROP TRIGGER skip_write');
    }
  }
  await change(id, B[0], B, '[对照] 撤销零行及姓名故障后同一请求成功');
}

async function groupAndConcurrency() {
  const first = await create({}, NONE, '[关联组] 主单未指定');
  const second = await create(target(A[0]), A, '[关联组] 成员单已有指定');
  expectHttp(await request('/sys-rel-groups', { name: '验收独立', issue_ids: [first, second], main_issue_id: first }), 200, '[关联组] 建组');
  const sibling = async () => [await issue(second), await timeline(second)];
  const before = await sibling();
  const path = assignPath(first);
  const responses = await Promise.all([CREATOR, OTHER].map(actor => api(path, target(B[0]), actor)));
  const changed = responses.map(r => expectHttp(r, 200, '[并发] 同一目标').changed);
  assert.deepEqual(changed.slice().sort(), [false, true], '[并发] 同一目标恰好一次实改');
  const notes = forAssignee(await timeline(first));
  assert.equal(notes.length, 1, '[并发] 同一目标恰好一条流水');
  expectEvent(notes[0], NONE, B, changed[0] ? CREATOR : OTHER, '[并发] 实际操作人');
  assert.deepEqual(assignment(await issue(first)), B, '[并发] 实际改派结果');
  assert.deepEqual(await sibling(), before, '[关联组] 主单改派不影响成员单和成员时间线');
  pass('[关联组] 只改本单，并发同一目标只记一次');
}

async function transition(id, action, fields, to, who, label) {
  const notes = forAssignee(await timeline(id));
  const body = expectHttp(await api(`/${id}/${action}`, fields, OTHER), 200, label);
  const row = await issue(id);
  assert.deepEqual([body.status, row.status, ...assignment(row)], [to, to, ...who], `${label} 状态和验收人`);
  assert.deepEqual(forAssignee(await timeline(id)), notes, `${label} 验收人历史不变`);
  pass(label);
}

async function terminal(id, status) {
  const row = await issue(id);
  assert.equal(row.status, status, `[终态] 前提应为${status}`);
  for (const [name, value] of [['改派', OTHER], ['同值', row.accept_assignee_id], ['清空', null], ['停用目标', 6]]) {
    await reject(() => api(assignPath(id), target(value), OTHER), 409, 'ACCEPT_ASSIGNEE_TERMINAL', `[终态] ${status}不接受${name}`);
  }
}

async function toVerify(who, hold = false) {
  const id = await create(target(who[0]), who, '[流转] 建单');
  const step = async (action, body, actor) => expectHttp(await api(`/${id}/${action}`, body, actor), 200, `[流转] ${action}`);
  await step('intake-accept', {}, CREATOR);
  await step('assign', { assigned_to: DEV }, CREATOR);
  if (hold) {
    await transition(id, 'hold', { reason: '等待确认' }, '已暂缓', who, '[流转] 暂缓保留');
    await change(id, B[0], B, '[流转] 暂缓期间可改派');
    await transition(id, 'resume', { reason: '确认完成' }, '处理中', B, '[流转] 恢复保留新验收人');
  }
  const future = await get("SELECT strftime('%Y-%m-%d %H:%M','now','localtime','+5 days') AS eta");
  await step('estimate', { dev_estimated_at: future.eta }, DEV);
  const body = await step('submit', {
    mode: 'no_code', no_code_reason: '校正测试配置', self_tested: true,
    test_env_deployed: true, bug_cause_note: '配置错误',
  }, DEV);
  assert.deepEqual([body.main_status, (await issue(id)).status], ['待验证', '待验证'], '[流转] 开发提交后应为待验证');
  return id;
}

async function lifecycle() {
  const rejected = await create(target(A[0]), A, '[流转] 拒绝前已有指定');
  await transition(rejected, 'issue-reject', { reason: '未复现' }, '已拒绝', A, '[流转] 拒绝保留');
  await terminal(rejected, '已拒绝');
  await run("UPDATE users SET status='disabled' WHERE id=2");
  await transition(rejected, 'reactivate', { reason: '复现成功' }, '待受理', A, '[流转] 重新激活仍保留已失效的指定');
  await expectRead(rejected, A, 'invalid', '[流转] 重新激活按当前资格判定');
  await run("UPDATE users SET status='active' WHERE id=2");
  await transition(rejected, 'void', { reason: '重复单' }, '已作废', A, '[流转] 作废保留');
  await terminal(rejected, '已作废');

  const returned = await toVerify(A, true);
  await transition(returned, 'return', { reason: '仍有缺陷' }, '处理中', B, '[流转] 其他管理员打回保留');
  const id = await toVerify(A);
  await transition(id, 'accept', {}, '已上线', A, '[流转] 其他管理员验收通过');
  const derived = expectHttp(await api(`/${id}/derive`, {
    type: 'bug', title: '派生问题', system_name: 'BMS', source: '内部', derive_reason: '进一步跟进',
    ...target(B[0]),
  }), 201, '[派生] 新单');
  const child = await issue(derived.id);
  assert.deepEqual([derived.origin_issue_id, child.origin_issue_id, ...assignment(child)], [id, id, ...NONE], '[派生] 不继承原单也不接收请求中的验收人');
  assert.deepEqual(forAssignee(await timeline(child.id)), [], '[派生] 新单不写指定流水');
  assert.deepEqual(assignment(await issue(id)), A, '[派生] 原单保留指定');
  pass('[派生] 原单与派生单相互独立');
  await change(id, B[0], B, '[流转] 已上线仍可改派');
  await expectRead(child.id, NONE, 'none', '[派生] 原单改派不影响派生单');
  await reopen(id, B);

  const noAssignee = await toVerify(NONE);
  await transition(noAssignee, 'accept', {}, '已上线', NONE, '[流转] 未指定验收通过');
  await reopen(noAssignee, NONE);

  const fault = await toVerify(A);
  await transition(fault, 'accept', {}, '已上线', A, '[流转] 登记异常前已上线');
  expectHttp(await api(`/${fault}/online-fault`, { symptom: '复现异常', expected_fault_count: '0' }), 200, '[流转] 登记线上异常');
  assert.equal((await issue(fault)).status, '线上异常', '[流转] 登记后状态');
  await change(fault, B[0], B, '[流转] 线上异常仍可改派');
}

async function reopen(id, who) {
  await transition(id, 'close', { archive_origin_code: 'system_defect' }, '已关闭', who, '[流转] 归档保留');
  await terminal(id, '已关闭');
  const request = () => api(`/${id}/reopen`, { reason: '上线后复现' }, OTHER);
  const oldEvents = await timeline(id);
  const assigned = who[0] !== null;
  if (assigned) {
    await run("UPDATE users SET display_name='已改名' WHERE id=?", [who[0]]);
    await rollback(request, '重开');
  }
  const body = expectHttp(await request(), 200, '[重开] 同一请求成功');
  const row = await issue(id);
  assert.deepEqual([body.status, row.status, row.reopen_count, ...assignment(row)], ['处理中', '处理中', 1, ...NONE], '[重开] 落态、次数与验收人两列清空');
  const events = await timeline(id);
  assert.deepEqual(events.slice(0, oldEvents.length), oldEvents, '[重开] 不回写旧流水');
  const added = events.slice(oldEvents.length);
  assert.equal(added.filter(e => e.event_type === 'reopen').length, 1, '[重开] 原重开事件仍写一次');
  const notes = forAssignee(added);
  assert.equal(notes.length, assigned ? 1 : 0, '[重开] 当且仅当原验收人非空时追加一条清空流水');
  if (assigned) {
    expectEvent(notes[0], who, NONE, OTHER, '[重开] 用清空前快照留痕', true);
    await run('UPDATE users SET display_name=? WHERE id=?', [who[1], who[0]]);
  }
  await expectRead(id, NONE, 'none', assigned ? '[重开] 同请求重试成功，字段及流水同步' : '[重开] 未指定不多写流水');
}

(async () => {
  await testEnv.ready();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-accept-assignee-'));
  let code = 0;
  try {
    await start(dir);
    await inputsAndChanges();
    await eligibility();
    await transactionReads();
    await writeFailures();
    await groupAndConcurrency();
    await lifecycle();
  } catch (err) {
    console.error(`[失败] ${err.message}\n${err.stack}`);
    code = 1;
  }
  if (server) await new Promise(resolve => server.close(resolve));
  if (db) await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve()));
  await testEnv.teardown();
  if (code === 0) {
    for (const file of fs.readdirSync(dir)) fs.unlinkSync(path.join(dir, file));
    fs.rmdirSync(dir);
    console.log(`[全部通过] ${passed}/${passed} 项，指定验收人 A 组，定向流水失败 ${faultCount} 次`);
  } else {
    console.error(`保留现场 ${dir}`);
  }
  testEnv.finish(code);
})().catch(async err => {
  console.error(err.stack || err);
  try { await testEnv.teardown(); } catch (e) { console.error(e.message); }
  process.exit(1);
});

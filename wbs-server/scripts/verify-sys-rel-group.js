/**
 * #142 系统迭代·单据关联组 C1：数据层与写端点验证（方案 20261214 v1.3 §四、§五、§6.1、§6.3、§6.4；派单 C1）
 *
 * 用法：node scripts/verify-sys-rel-group.js
 *
 * 分节（每节一个 section 函数；C2 起读侧用例往 SECTIONS 清单追加，不改已有节）。每个 ok() 是一项，消息以 [标签] 开头：
 *   [S] 数据层：两张表在必需表清单与关键列；DB 约束直测（族根唯一、未解散组名部分唯一、解散后组名可再用、组名长度 CHECK、解散三列同空同非空）
 *   [R] 就绪复查：两个唯一索引的结构核对（非部分 / 谓词写错 / 多余唯一索引 / 缺关键列 → 未就绪 + 503；谓词只差空白大小写、索引缺失自愈 → 就绪）
 *   [W] 写通路：建组 / 加成员 / 改名 / 移出 / 解散各一条，逐条核落库的组行、成员行、时间线条数与 action_code / 摘要 / 载荷；响应键集合恰为 id、name、dissolved
 *   [A] 移出后只剩 1 张自动解散：成员行清零、解散三列、两条时间线的原因分别是 manual 与 auto_dissolved
 *   [D] 派生族：选派生单入组换成族根；同一族的两张建组报 REL_GROUP_TOO_FEW
 *   [V] 作废三种（点选的单作废 / 点选派生单而原单作废 / 未点选的派生单作废允许）；已作废的成员能移出；组内全部作废后管理员仍能移出、解散，解散后这些单可删除
 *   [P] 判权：有资格的绑定对接人能做；资格已撤销、无关账号被拒；多张里有一张没权限整体被拒不落任何成员行（两种顺序）；普通成员身份的建单人（判权不看建单人）建组 / 加入 / 移出都被拒；
 *       按族根判权（P9）：只绑定了派生单的对接人点选自己名下的派生单建组 / 加入 / 移出都被拒，族根的对接人点选别人名下的派生单都成功且落库的是族根；
 *       组管理权里「仍有对接资格」（P10）：成员是资格已撤销的绑定对接人名下的单时，该账号改名 / 解散 / 移出都被拒；
 *       对接人不能凭组编号往自己没有成员的组里加自己的单；只是组内派生单的绑定对接人、全部成员作废都没有组的管理权
 *   [N] 非管理员判权不通过时（组不存在 / 已解散 / 单不存在 / 没权限）状态码与错误码相同（含提示不泄露存在性）；管理员收到各自的资源错误
 *   [F] 形态：路径组编号 / 单据编号不是正整数 400；组名与 issue_ids 非法 400；组名 30 字边界与特殊字符原样存取
 *   [X] 冲突：一张单不能进两个组（含并发两个请求只成一个）；「已在关联组」提示含那张单的编号与所在组名、不含其他成员；族根重复与组名重复各报各的码；
 *       校验顺序（作废 → 已在组 → 张数不足 → 超限 → 组名重复）；成员超过 20；改名为自己的原名成功；解散后组名可再用
 *   [T] 成员行指向的单据不存在：该组可被解散，成员行清零，不为不存在的单据写时间线；探针在脏态下亮红、解散后归零
 *   [E] 删单守卫：组内族根删除被拒（409 SYS_ISSUE_IN_REL_GROUP），单据仍在、没有删除审计、成员行不变；删组内的派生单成功，成员行不变
 *   [RS] 读侧（C2：列表 rel_group_id / rel_groups、详情 rel_group / rel_group_can）：无组基线逐字节相同、有组时键集合与行归属、
 *       进度三个数口径（作废不计 / 已拒绝不进分母 / 全已拒绝 total 为 0）、只看得到自己单的账号拿整组数字、筛选后仍是整组数字、
 *       详情 members 六个键与顺序、能力位（管理员 / 有资格对接人 / 已撤销资格 / 被指派开发 / 作废）、已作废单的绑定对接人详情 403（2.2b）、
 *       读门拒绝无 rel_group、新派生单自动入组与删除回退、全作废组、悬空成员行
 *
 * 三条不变量探针（scripts/probe-sys-rel-group-invariants.js）：本脚本 require 同一份判定函数，各节结束后断言零违反；
 *   同一文件的命令行入口（只读打开库文件）在末尾对被测库跑一次，退出码 0。
 *
 * 隔离：经 scripts/lib/test-env.js 先 ready()（永不连 3000、永不碰业务库）；被测库是进程私有临时目录
 *   （fs.mkdtempSync(os.tmpdir()/sys-rel-group-*)）里的 sqlite 文件，HTTP 只监听回环安全端口段；成功结束清理
 *   （unlinkSync / rmdirSync，不用 fs.rmSync），失败时保留现场并打印路径。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const sqlite3 = require('sqlite3');
const jwt = require('jsonwebtoken');
const testEnv = require('./lib/test-env');
const { listenOnSafePort } = require('./lib/listen-safe-port');
const probe = require('./probe-sys-rel-group-invariants');

const SECRET = 'verify-sys-rel-group-secret';
const noop = () => {};

let passed = 0;
const tags = [];
const ok = (m) => { passed++; const t = /^\[([^\]]+)\]/.exec(m); if (t) tags.push(t[1]); console.log('  ✓ ' + m); };

let TMP_DIR = null;
let C = null;         // { db, run, all, get, mod, I, close }
let DB_FILE = null;
let server = null;
let port = 0;
let adminTok = null;
const toks = {};      // 账号 id → token

// ───────────────────────── 库、模块、HTTP 装配 ─────────────────────────

function openCase(file) {
  const db = new sqlite3.Database(file);
  const run = (sql, params = []) => new Promise((res, rej) => db.run(sql, params, function (e) { e ? rej(e) : res(this); }));
  const all = (sql, params = []) => new Promise((res, rej) => db.all(sql, params, (e, rows) => e ? rej(e) : res(rows)));
  const get = (sql, params = []) => new Promise((res, rej) => db.get(sql, params, (e, row) => e ? rej(e) : res(row)));
  const authenticateToken = (req, res, next) => {
    const h = req.headers.authorization || '';
    const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!tok) return res.status(401).json({ error: '未登录' });
    try { req.user = jwt.verify(tok, SECRET); next(); } catch (e) { return res.status(401).json({ error: 'token 无效' }); }
  };
  const requireAdmin = (req, res, next) => (req.user && req.user.role === 'admin') ? next() : res.status(403).json({ error: '需要 admin' });
  const mod = require('../routes/sys-iteration')({
    logger: { info: noop, warn: noop, error: noop, debug: noop },
    db, dbRunAsync: run, dbGetAsync: get, dbAllAsync: all,
    authenticateToken, requireAdmin,
    ...require('./_sys-attach-test-deps'),
  });
  const close = () => new Promise((res, rej) => db.close(e => e ? rej(e) : res()));
  return { db, run, all, get, mod, I: mod._internals, close };
}

async function settle(c) {
  const S = c.I.SYS_SCHEMA_STATE;
  for (let n = 0; n < 1000; n++) {
    if (S.ready) return { ready: true, error: S.error };
    if (S.error) { await new Promise(r => setTimeout(r, 300)); return { ready: !!S.ready, error: S.error }; }
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('readiness 超时未落定（既未 ready 也无 error）');
}

function gateStatus(c) {
  let status = null, body = null, passedNext = false;
  const res = { status(code) { status = code; return this; }, json(b) { body = b; return this; } };
  c.I.requireSysSchemaReady({}, res, () => { passedNext = true; });
  return { status, body, passedNext };
}

function tokenFor(id, role, name) {
  return jwt.sign({ id, username: `u${id}`, display_name: name || `用户${id}`, role }, SECRET);
}

function call(method, p, tok, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: {
      'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json',
      ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
    } }, (r) => {
      let b = '';
      r.on('data', ch => b += ch);
      r.on('end', () => { let j = null; try { j = b ? JSON.parse(b) : null; } catch (e) { j = { _raw: b }; } resolve({ status: r.statusCode, body: j }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// 账号：1 管理员；11/12/13 有资格的对接人；14 无关账号；15 建单人（普通成员身份，不是任何单的对接人）；
//   16 资格已撤销的绑定对接人（库里 role=viewer，令牌仍是 user）；17 只绑定了派生单的对接人
const U = { A: 11, B: 12, CC: 13, NOBODY: 14, CREATOR: 15, REVOKED: 16, DERIVED: 17 };

// ───────────────────────── 造数 / 取数助手 ─────────────────────────

let seq = 0;
async function mkIssue(over = {}) {
  seq++;
  const r = await C.run(
    `INSERT INTO sys_issues (type, status, title, system_name, source, created_by, created_by_name, intake_liaison_id, origin_issue_id, derive_root_id, derive_seq)
     VALUES ('bug', ?, ?, ?, '内部', ?, ?, ?, ?, ?, ?)`,
    [over.status || '待受理', over.title || `关联组测试单${seq}`, over.system === undefined ? 'BMS' : over.system, over.createdBy || 1, over.createdByName || '管理员',
      over.liaison === undefined ? null : over.liaison, over.origin === undefined ? null : over.origin,
      over.root === undefined ? null : over.root, over.dseq === undefined ? null : over.dseq]);
  return r.lastID;
}
/** 派生单：族根 root 下第 seqNo 张 */
async function mkDerived(root, seqNo, over = {}) {
  return mkIssue({ ...over, origin: root, root, dseq: seqNo, title: over.title || `派生单 ${root}_${seqNo}` });
}
async function mkRoots(n, over = {}) {
  const ids = [];
  for (let i = 0; i < n; i++) ids.push(await mkIssue(over));
  return ids;
}
const setStatus = (id, status) => C.run('UPDATE sys_issues SET status = ? WHERE id = ?', [status, id]);

let nameSeq = 0;
const uniqName = (p) => `${p}${++nameSeq}`;

const groupRow = (gid) => C.get('SELECT * FROM sys_issue_rel_groups WHERE id = ?', [gid]);
const memberRoots = async (gid) => (await C.all('SELECT root_issue_id FROM sys_issue_rel_group_members WHERE group_id = ? ORDER BY root_issue_id', [gid])).map(r => r.root_issue_id);
const memberRowsAll = () => C.all('SELECT id, group_id, root_issue_id, added_by, added_by_name, added_at FROM sys_issue_rel_group_members ORDER BY id');
const groupRowsAll = () => C.all('SELECT * FROM sys_issue_rel_groups ORDER BY id');
const relTimeline = (issueId) => C.all(
  `SELECT event_type, action_code, summary, payload_json, operator_id, operator_name FROM sys_issue_timeline
    WHERE issue_id = ? AND action_code LIKE 'rel_group_%' ORDER BY id`, [issueId]);
const relTimelineCount = async (issueId) => (await relTimeline(issueId)).length;
const sorted = (a) => a.slice().sort((x, y) => x - y);

async function snapshot() {
  return { groups: await groupRowsAll(), members: await memberRowsAll(),
    timeline: await C.get(`SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS m FROM sys_issue_timeline WHERE action_code LIKE 'rel_group_%'`) };
}

function expectWrite(r, label, exp) {
  assert.strictEqual(r.status, 200, `${label}：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
  assert.deepStrictEqual(Object.keys(r.body).sort(), ['dissolved', 'id', 'name'], `${label}：成功响应的键集合恰为 id / name / dissolved，实得 ${JSON.stringify(r.body)}`);
  if (exp) {
    if (exp.id !== undefined) assert.strictEqual(r.body.id, exp.id, `${label}：id`);
    if (exp.name !== undefined) assert.strictEqual(r.body.name, exp.name, `${label}：name`);
    assert.strictEqual(r.body.dissolved, exp.dissolved, `${label}：dissolved`);
  }
  return r.body;
}
function expectReject(r, status, code, label) {
  assert.strictEqual(r.status, status, `${label}：状态码应为 ${status}，实得 ${r.status} ${JSON.stringify(r.body)}`);
  assert.strictEqual(r.body && r.body.code, code, `${label}：错误码应为 ${code}，实得 ${JSON.stringify(r.body)}`);
  assert.ok(r.body && typeof r.body.error === 'string' && r.body.error.length > 0, `${label}：应带提示文本`);
  return r.body;
}
async function expectNoChange(before, label) {
  assert.deepStrictEqual(await snapshot(), before, `${label}：被拒的请求不得落任何组行 / 成员行 / 关联组时间线`);
}
/** 建组助手（管理员，成功即断言） */
async function mkGroup(name, ids, tok) {
  const r = await call('POST', '/api/sys-rel-groups', tok || adminTok, { name, issue_ids: ids });
  return expectWrite(r, `建组「${name}」`, { name, dissolved: false }).id;
}
async function probeZero(tag) {
  const v = await probe.findRelGroupInvariantViolations(C.all);
  assert.deepStrictEqual(v, [], `${tag}：三条不变量探针应零违反，实得 ${JSON.stringify(v)}`);
}
const idsInMessage = (msg) => sorted([...new Set([...String(msg).matchAll(/#(\d+)/g)].map(m => Number(m[1])))]);

// ═══════════════════════════════════════════════════════════════════════════
// [S] 数据层
// ═══════════════════════════════════════════════════════════════════════════

async function sectionSchema() {
  const I = C.I;
  for (const t of ['sys_issue_rel_groups', 'sys_issue_rel_group_members']) {
    assert.ok(I.SYS_REQUIRED_TABLES.includes(t), `[S] ${t} 在必需表清单里`);
    assert.ok((await C.get(`SELECT name FROM sqlite_master WHERE type='table' AND name=?`, [t])), `[S] ${t} 已建`);
  }
  const colsOf = async (t) => (await C.all(`PRAGMA table_info(${t})`)).map(c => c.name);
  assert.deepStrictEqual(await colsOf('sys_issue_rel_groups'),
    ['id', 'name', 'created_by', 'created_by_name', 'created_at', 'updated_at', 'dissolved_at', 'dissolved_by', 'dissolved_by_name', 'main_root_issue_id'], '[S] 组表列');
  assert.deepStrictEqual(await colsOf('sys_issue_rel_group_members'),
    ['id', 'group_id', 'root_issue_id', 'added_by', 'added_by_name', 'added_at'], '[S] 成员表列');
  assert.deepStrictEqual(I.SYS_REL_GROUPS_KEY_COLS, ['name', 'created_by', 'created_by_name', 'created_at', 'updated_at', 'dissolved_at', 'dissolved_by', 'dissolved_by_name', 'main_root_issue_id'], '[S] 组表关键列清单');
  assert.deepStrictEqual(I.SYS_REL_GROUP_MEMBERS_KEY_COLS, ['group_id', 'root_issue_id', 'added_by', 'added_by_name', 'added_at'], '[S] 成员表关键列清单');
  assert.strictEqual((await C.all(`PRAGMA foreign_key_list('sys_issue_rel_group_members')`)).length, 0, '[S] 成员表不写外键');
  assert.strictEqual((await C.all(`PRAGMA foreign_key_list('sys_issue_rel_groups')`)).length, 0, '[S] 组表不写外键');
  ok('[S] 两张表都在必需表清单、表与列齐全（组表 9 列 / 成员表 6 列）、关键列清单等于全部非 id 列、两张表都不写外键');

  // 索引：组名部分唯一索引 / 族根唯一索引 / group_id 普通索引
  const idx = async (t) => C.all(`PRAGMA index_list('${t}')`);
  const gi = (await idx('sys_issue_rel_groups')).filter(i => Number(i.unique) === 1);
  assert.deepStrictEqual(gi.map(i => [i.name, Number(i.partial)]), [['uq_sys_rel_group_name_active', 1]], '[S] 组表恰一个唯一索引且是部分索引');
  const mi = await idx('sys_issue_rel_group_members');
  assert.deepStrictEqual(mi.filter(i => Number(i.unique) === 1).map(i => [i.name, Number(i.partial)]), [['uq_sys_rel_group_member_root', 0]], '[S] 成员表恰一个唯一索引且非部分');
  assert.deepStrictEqual(mi.filter(i => Number(i.unique) !== 1).map(i => i.name), ['idx_sys_rel_group_member_group'], '[S] 成员表 group_id 普通索引');
  assert.strictEqual((await C.get(`SELECT sql FROM sqlite_master WHERE type='index' AND name='uq_sys_rel_group_name_active'`)).sql.replace(/\s+/g, ' ').includes('WHERE dissolved_at IS NULL'), true, '[S] 组名索引谓词');
  ok('[S] 索引：组名 uq_sys_rel_group_name_active（唯一、部分、WHERE dissolved_at IS NULL）/ 成员 uq_sys_rel_group_member_root（唯一、非部分）/ idx_sys_rel_group_member_group（普通）');

  // DB 约束直测（造数 → 断言报错 → 清理；表此时是空的）
  const expectConstraint = async (sql, params, fragment, label) => {
    let err = null;
    try { await C.run(sql, params); } catch (e) { err = e; }
    assert.ok(err, `${label}：应被约束拒绝`);
    assert.strictEqual(err.code, 'SQLITE_CONSTRAINT', `${label}：错误码应为 SQLITE_CONSTRAINT，实得 ${err.code} ${err.message}`);
    assert.ok(String(err.message).includes(fragment), `${label}：报错应点名「${fragment}」，实得 ${err.message}`);
    return err;
  };
  const insG = (name, extra) => C.run(
    `INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at${extra ? ', dissolved_at, dissolved_by, dissolved_by_name' : ''})
     VALUES (?, 1, '管理员', datetime('now'), datetime('now')${extra ? ', ?, ?, ?' : ''})`, extra ? [name, ...extra] : [name]);
  const insM = (gid, root) => C.run(
    `INSERT INTO sys_issue_rel_group_members (group_id, root_issue_id, added_by, added_by_name, added_at) VALUES (?, ?, 1, '管理员', datetime('now'))`, [gid, root]);
  const g1 = (await insG('约束组')).lastID;
  const g2 = (await insG('约束组乙')).lastID;
  await insM(g1, 900001);
  const errRoot = await expectConstraint(`INSERT INTO sys_issue_rel_group_members (group_id, root_issue_id, added_by, added_by_name, added_at) VALUES (?, 900001, 1, 'x', 'x')`, [g2],
    'sys_issue_rel_group_members.root_issue_id', '[S] 族根唯一：同一族根进第二个组（换组也不行）');
  await expectConstraint(`INSERT INTO sys_issue_rel_group_members (group_id, root_issue_id, added_by, added_by_name, added_at) VALUES (?, 900001, 1, 'x', 'x')`, [g1],
    'sys_issue_rel_group_members.root_issue_id', '[S] 族根唯一：同一族根在同一组里重复');
  const errName = await expectConstraint(`INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at) VALUES ('约束组', 1, 'x', 'x', 'x')`, [],
    'sys_issue_rel_groups.name', '[S] 未解散组名唯一');
  // 解散后组名可再用；已解散的组之间同名也允许
  await C.run(`UPDATE sys_issue_rel_groups SET dissolved_at = datetime('now'), dissolved_by = 1, dissolved_by_name = 'x' WHERE id = ?`, [g1]);
  const g3 = (await insG('约束组')).lastID;
  assert.ok(g3 > g2, '[S] 解散后同名新组可建');
  await C.run(`UPDATE sys_issue_rel_groups SET dissolved_at = datetime('now'), dissolved_by = 1, dissolved_by_name = 'x' WHERE id = ?`, [g3]);
  const g4 = (await insG('约束组')).lastID;
  assert.ok(g4 > g3, '[S] 两个已解散的同名组并存、再建第三个同名未解散组');
  // CHECK
  const errCheck = await expectConstraint(`INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at) VALUES ('', 1, 'x', 'x', 'x')`, [], 'CHECK constraint failed', '[S] 组名空串被 CHECK 拒');
  await expectConstraint(`INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at) VALUES ('   ', 1, 'x', 'x', 'x')`, [], 'CHECK constraint failed', '[S] 组名全空白被 CHECK 拒');
  await expectConstraint(`INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at) VALUES (?, 1, 'x', 'x', 'x')`, ['字'.repeat(31)], 'CHECK constraint failed', '[S] 组名 31 字被 CHECK 拒');
  await insG('字'.repeat(30));   // 30 字可落库
  await C.run(`DELETE FROM sys_issue_rel_groups WHERE name = ?`, ['字'.repeat(30)]);
  await expectConstraint(`INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at, dissolved_at) VALUES ('解散列半填', 1, 'x', 'x', 'x', 'x')`, [], 'CHECK constraint failed', '[S] 解散三列只填 dissolved_at 被 CHECK 拒');
  await expectConstraint(`INSERT INTO sys_issue_rel_groups (name, created_by, created_by_name, created_at, updated_at, dissolved_by, dissolved_by_name) VALUES ('解散列半填乙', 1, 'x', 'x', 'x', 1, 'x')`, [], 'CHECK constraint failed', '[S] 解散三列缺 dissolved_at 被 CHECK 拒');
  // 清场：约束直测造的数据不留给后面的节（成员行 900001 指向不存在的单据，会让探针亮红）
  await C.run('DELETE FROM sys_issue_rel_group_members');
  await C.run('DELETE FROM sys_issue_rel_groups');
  await probeZero('[S] 清场后');
  // 约束冲突映射直测：喂上面造出的真实 SQLITE_CONSTRAINT 报错对象
  const mapErr = C.I.relGroupMapConstraintError;
  assert.strictEqual(typeof mapErr, 'function', '[S] _internals 导出 relGroupMapConstraintError');
  const m1 = mapErr(errRoot);
  assert.ok(m1 && m1.httpStatus === 409 && m1.code === 'REL_GROUP_ALREADY_IN_GROUP', `[S] 族根唯一冲突应映射到 409 REL_GROUP_ALREADY_IN_GROUP，实得 ${m1 && m1.httpStatus} ${m1 && m1.code}`);
  const m2 = mapErr(errName);
  assert.ok(m2 && m2.httpStatus === 409 && m2.code === 'REL_GROUP_NAME_TAKEN', `[S] 组名唯一冲突应映射到 409 REL_GROUP_NAME_TAKEN，实得 ${m2 && m2.httpStatus} ${m2 && m2.code}`);
  assert.strictEqual(mapErr(errCheck), null, '[S] CHECK 约束报错（不是 UNIQUE）映射返回 null');
  assert.strictEqual(mapErr(new Error('boom')), null, '[S] 非约束报错映射返回 null');
  ok('[S] 约束冲突映射直测：真实的族根唯一报错 → 409 REL_GROUP_ALREADY_IN_GROUP、真实的组名唯一报错 → 409 REL_GROUP_NAME_TAKEN、CHECK 报错与普通 Error → null');
  ok('[S] DB 约束直测：族根唯一（换组 / 同组重复都报 root_issue_id）；未解散组名唯一；解散后同名可再建（两个已解散同名组并存）；组名空串 / 全空白 / 31 字被 CHECK 拒、30 字可落库；解散三列半填被 CHECK 拒');
}

// ═══════════════════════════════════════════════════════════════════════════
// [R] 就绪复查
// ═══════════════════════════════════════════════════════════════════════════

let caseSeq = 0;
const newCaseFile = (tag) => path.join(TMP_DIR, `${String(++caseSeq).padStart(2, '0')}-${tag}.db`);

async function bootFresh(file) {
  const c = openCase(file);
  c.mod.initSchema();
  const r = await settle(c);
  assert.strictEqual(r.ready, true, `阶段 A 应就绪，实得 error=${r.error}`);
  return c;
}
async function notReadyCase(tag, prepare, fragments) {
  const file = newCaseFile(tag);
  const a = await bootFresh(file);
  await prepare(a);
  await a.close();
  const b = openCase(file);
  try {
    b.mod.initSchema();
    const r = await settle(b);
    assert.strictEqual(r.ready, false, `[反例未判红] ${tag}：readiness 不应置位`);
    assert.ok(r.error, `[反例未判红] ${tag}：应有 error`);
    for (const f of fragments) assert.ok(r.error.includes(f), `[${tag}] 报错应点名「${f}」，实得：${r.error}`);
    const g = gateStatus(b);
    assert.deepStrictEqual([g.status, g.passedNext, g.body && g.body.code], [503, false, 'SYS_SCHEMA_NOT_READY'], `[${tag}] 写入口应 503 且不放行`);
    return r;
  } finally { await b.close(); }
}
async function readyCase(tag, prepare) {
  const file = newCaseFile(tag);
  const a = await bootFresh(file);
  await prepare(a);
  await a.close();
  const b = openCase(file);
  try {
    b.mod.initSchema();
    const r = await settle(b);
    assert.strictEqual(r.ready, true, `[正例被判未就绪] ${tag}：${r.error}`);
    assert.strictEqual(gateStatus(b).passedNext, true, `[${tag}] 写入口应放行`);
  } finally { await b.close(); }
}

async function sectionReadiness() {
  await readyCase('ready-restart', async () => {});
  await readyCase('ready-name-predicate-spelling', async (a) => {
    await a.run('DROP INDEX uq_sys_rel_group_name_active');
    await a.run(`CREATE UNIQUE INDEX uq_sys_rel_group_name_active ON sys_issue_rel_groups(name)
       where   dissolved_at
          is   null`);
  });
  await readyCase('self-heal-missing-member-index', async (a) => { await a.run('DROP INDEX uq_sys_rel_group_member_root'); });
  await readyCase('self-heal-missing-name-index', async (a) => { await a.run('DROP INDEX uq_sys_rel_group_name_active'); });
  ok('[R] 正例：正常库 / 重启 / 组名谓词只差空白与大小写（where dissolved_at\\n is null）/ 两个唯一索引缺失（启动时 IF NOT EXISTS 自愈）都就绪，写入口放行');

  // 主单列（2026-12-15 加）：已经建过组表、还没有这一列的库（线库、由它拍快照的测试库），启动时自动补列后就绪
  {
    const file = newCaseFile('add-main-col');
    const a = await bootFresh(file);
    await a.run('ALTER TABLE sys_issue_rel_groups DROP COLUMN main_root_issue_id');
    assert.ok(!(await a.all(`PRAGMA table_info('sys_issue_rel_groups')`)).some(c => c.name === 'main_root_issue_id'), '[R] 前提：主单列已删掉');
    await a.close();
    const b = openCase(file);
    try {
      b.mod.initSchema();
      const r = await settle(b);
      assert.strictEqual(r.ready, true, `[R] 缺主单列的库启动后应就绪，实得 ${r.error}`);
      const cols = (await b.all(`PRAGMA table_info('sys_issue_rel_groups')`)).map(c => c.name);
      assert.strictEqual(cols[cols.length - 1], 'main_root_issue_id', `[R] 启动时补上主单列（排在表尾），实得 ${JSON.stringify(cols)}`);
    } finally { await b.close(); }
    ok('[R] 缺主单列的旧库：启动时自动补列（排在表尾）、就绪');
  }

  await notReadyCase('bad-member-index-partial', async (a) => {
    await a.run('DROP INDEX uq_sys_rel_group_member_root');
    await a.run('CREATE UNIQUE INDEX uq_sys_rel_group_member_root ON sys_issue_rel_group_members(root_issue_id) WHERE group_id > 0');
  }, ['sys_issue_rel_group_members', 'uq_sys_rel_group_member_root', '部分索引']);
  await notReadyCase('bad-member-extra-unique-group', async (a) => {
    await a.run('CREATE UNIQUE INDEX uq_extra_group_only ON sys_issue_rel_group_members(group_id)');
  }, ['uq_extra_group_only']);
  await notReadyCase('bad-name-index-not-partial', async (a) => {
    await a.run('DROP INDEX uq_sys_rel_group_name_active');
    await a.run('CREATE UNIQUE INDEX uq_sys_rel_group_name_active ON sys_issue_rel_groups(name)');
  }, ['sys_issue_rel_groups', 'uq_sys_rel_group_name_active', '不是部分索引']);
  await notReadyCase('bad-name-index-predicate', async (a) => {
    await a.run('DROP INDEX uq_sys_rel_group_name_active');
    await a.run('CREATE UNIQUE INDEX uq_sys_rel_group_name_active ON sys_issue_rel_groups(name) WHERE dissolved_at IS NOT NULL');
  }, ['uq_sys_rel_group_name_active', 'dissolved_at IS NULL']);
  await notReadyCase('bad-name-extra-unique', async (a) => {
    await a.run('CREATE UNIQUE INDEX uq_extra_name_all ON sys_issue_rel_groups(name)');
  }, ['uq_extra_name_all']);
  await notReadyCase('missing-groups-updated-at', async (a) => {
    await a.run('ALTER TABLE sys_issue_rel_groups DROP COLUMN updated_at');
  }, ['sys_issue_rel_groups', '关键列缺失', 'updated_at']);
  await notReadyCase('missing-members-added-at', async (a) => {
    await a.run('ALTER TABLE sys_issue_rel_group_members DROP COLUMN added_at');
  }, ['sys_issue_rel_group_members', '关键列缺失', 'added_at']);
  ok('[R] 反例都判未就绪 + 写入口 503：成员族根索引变部分索引 / 成员表多一个 UNIQUE(group_id) / 组名索引变非部分 / 组名索引谓词写成 IS NOT NULL / 组表多一个全量唯一索引 / 组表缺 updated_at / 成员表缺 added_at；报错各自点名索引名或列名');
}

// ═══════════════════════════════════════════════════════════════════════════
// [W] 写通路
// ═══════════════════════════════════════════════════════════════════════════

async function sectionPaths() {
  const [a, b, c] = await mkRoots(3, { liaison: U.A });
  const NAME = uniqName('通路组');
  // 建组（组名带首尾空白，落库存去空白后的值）
  let r = await call('POST', '/api/sys-rel-groups', adminTok, { name: `  ${NAME}  `, issue_ids: [a, b] });
  const gid = expectWrite(r, '建组', { name: NAME, dissolved: false }).id;
  let g = await groupRow(gid);
  assert.deepStrictEqual([g.name, g.created_by, g.created_by_name, g.dissolved_at, g.dissolved_by, g.dissolved_by_name], [NAME, 1, '管理员', null, null, null], '[W] 建组：组行');
  assert.ok(g.created_at && g.updated_at, '[W] 建组：created_at / updated_at 已写');
  assert.deepStrictEqual(await memberRoots(gid), sorted([a, b]), '[W] 建组：成员行恰为 a、b');
  const mrows = await C.all('SELECT added_by, added_by_name FROM sys_issue_rel_group_members WHERE group_id = ?', [gid]);
  assert.deepStrictEqual(mrows, [{ added_by: 1, added_by_name: '管理员' }, { added_by: 1, added_by_name: '管理员' }], '[W] 建组：成员行的加入人');
  for (const id of [a, b]) {
    const tl = await relTimeline(id);
    assert.strictEqual(tl.length, 1, `[W] 建组：#${id} 恰 1 条关联组时间线`);
    assert.deepStrictEqual([tl[0].event_type, tl[0].action_code, tl[0].summary, tl[0].operator_id, tl[0].operator_name],
      ['note', 'rel_group_join', `加入关联组「${NAME}」`, 1, '管理员'], `[W] 建组：#${id} 时间线内容`);
    assert.deepStrictEqual(JSON.parse(tl[0].payload_json), { rel_group_id: gid, rel_group_name: NAME, reason: 'manual' }, `[W] 建组：#${id} 载荷`);
  }
  assert.strictEqual(await relTimelineCount(c), 0, '[W] 建组：未入组的 c 没有时间线');
  ok('[W1] 建组：响应键恰为 id / name / dissolved；组名去首尾空白落库；组行（created_by / 解散三列为空）、成员行（恰 a、b + 加入人）、a / b 各恰 1 条 note + rel_group_join（摘要与载荷逐字）、c 无时间线');
  await probeZero('[W1]');

  // 加成员
  r = await call('POST', `/api/sys-rel-groups/${gid}/members`, adminTok, { issue_ids: [c] });
  expectWrite(r, '加成员', { id: gid, name: NAME, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([a, b, c]), '[W] 加成员：成员行 a、b、c');
  const tc = await relTimeline(c);
  assert.deepStrictEqual(tc.map(t => [t.action_code, t.summary]), [['rel_group_join', `加入关联组「${NAME}」`]], '[W] 加成员：c 恰 1 条 join');
  assert.strictEqual(await relTimelineCount(a), 1, '[W] 加成员：a 的时间线不增');
  assert.strictEqual(await relTimelineCount(b), 1, '[W] 加成员：b 的时间线不增');
  ok('[W2] 加成员：响应 { id, name, dissolved:false }、成员行 a、b、c、新成员 c 恰 1 条 join、a / b 时间线不变');

  // 改名（不写时间线、不动成员；updated_at 更新）
  const NAME2 = uniqName('通路组改名');
  const before = await groupRow(gid);
  r = await call('PATCH', `/api/sys-rel-groups/${gid}`, adminTok, { name: NAME2 });
  expectWrite(r, '改名', { id: gid, name: NAME2, dissolved: false });
  g = await groupRow(gid);
  assert.strictEqual(g.name, NAME2, '[W] 改名：组名已改');
  assert.strictEqual(g.created_at, before.created_at, '[W] 改名：created_at 不变');
  assert.deepStrictEqual(await memberRoots(gid), sorted([a, b, c]), '[W] 改名：成员不变');
  assert.deepStrictEqual([await relTimelineCount(a), await relTimelineCount(b), await relTimelineCount(c)], [1, 1, 1], '[W] 改名不写时间线');
  ok('[W3] 改名：响应 { id, name:新名, dissolved:false }、组行改名、成员行不变、三张单时间线条数不变（改名不写时间线）');

  // 移出 c（手动）：被移出那张写 leave/manual
  r = await call('DELETE', `/api/sys-rel-groups/${gid}/members/${c}`, adminTok);
  expectWrite(r, '移出', { id: gid, name: NAME2, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([a, b]), '[W] 移出：成员行剩 a、b');
  const tc2 = await relTimeline(c);
  assert.deepStrictEqual(tc2.map(t => [t.action_code, t.summary]), [['rel_group_join', `加入关联组「${NAME}」`], ['rel_group_leave', `移出关联组「${NAME2}」`]], '[W] 移出：c 的时间线 join + leave');
  assert.deepStrictEqual(JSON.parse(tc2[1].payload_json), { rel_group_id: gid, rel_group_name: NAME2, reason: 'manual' }, '[W] 移出：载荷 reason=manual');
  assert.deepStrictEqual([await relTimelineCount(a), await relTimelineCount(b)], [1, 1], '[W] 移出：留下的成员不写时间线');
  assert.strictEqual((await groupRow(gid)).dissolved_at, null, '[W] 移出：组仍未解散');
  ok('[W4] 移出：响应 dissolved:false、成员行剩 a、b、被移出的 c 追加 1 条 rel_group_leave（摘要「移出关联组「新名」」、reason=manual）、a / b 时间线不变、组未解散');

  // 解散
  r = await call('DELETE', `/api/sys-rel-groups/${gid}`, adminTok);
  expectWrite(r, '解散', { id: gid, name: NAME2, dissolved: true });
  g = await groupRow(gid);
  assert.ok(g.dissolved_at, '[W] 解散：dissolved_at 已写');
  assert.deepStrictEqual([g.dissolved_by, g.dissolved_by_name], [1, '管理员'], '[W] 解散：解散人');
  assert.deepStrictEqual(await memberRoots(gid), [], '[W] 解散：成员行清零');
  for (const id of [a, b]) {
    const tl = await relTimeline(id);
    assert.strictEqual(tl.length, 2, `[W] 解散：#${id} 共 2 条（join + leave）`);
    assert.deepStrictEqual([tl[1].action_code, tl[1].summary], ['rel_group_leave', `关联组「${NAME2}」已解散`], `[W] 解散：#${id} leave 摘要`);
    assert.deepStrictEqual(JSON.parse(tl[1].payload_json), { rel_group_id: gid, rel_group_name: NAME2, reason: 'dissolved' }, `[W] 解散：#${id} 载荷 reason=dissolved`);
  }
  assert.strictEqual(await relTimelineCount(c), 2, '[W] 解散：已被移出的 c 不再写');
  ok('[W5] 解散：响应 dissolved:true、解散三列（时间 / 解散人 id / 名）写入、成员行清零、a / b 各追加 1 条 leave（摘要「关联组「名」已解散」、reason=dissolved）、已移出的 c 不再写');
  await probeZero('[W]');

  // 已解散的组上再操作 → 管理员 409 REL_GROUP_DISSOLVED（各端点）
  const snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gid}/members`, adminTok, { issue_ids: [c] }), 409, 'REL_GROUP_DISSOLVED', '[W] 已解散组加成员');
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gid}`, adminTok, { name: '换个名' }), 409, 'REL_GROUP_DISSOLVED', '[W] 已解散组改名');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gid}`, adminTok), 409, 'REL_GROUP_DISSOLVED', '[W] 已解散组再解散');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${a}`, adminTok), 409, 'REL_GROUP_DISSOLVED', '[W] 已解散组移出');
  await expectNoChange(snap, '[W] 已解散组上的写');
  ok('[W6] 已解散的组：管理员加成员 / 改名 / 再解散 / 移出都 409 REL_GROUP_DISSOLVED，库零变化');
}

async function sectionAutoDissolve() {
  const [a, b] = await mkRoots(2, { liaison: U.A });
  const NAME = uniqName('自动解散组');
  const gid = await mkGroup(NAME, [a, b]);
  const r = await call('DELETE', `/api/sys-rel-groups/${gid}/members/${a}`, adminTok);
  expectWrite(r, '移出致自动解散', { id: gid, name: NAME, dissolved: true });
  assert.deepStrictEqual(await memberRoots(gid), [], '[A] 成员行清零（含剩下那一行）');
  const g = await groupRow(gid);
  assert.ok(g.dissolved_at, '[A] 解散三列：dissolved_at');
  assert.deepStrictEqual([g.dissolved_by, g.dissolved_by_name], [1, '管理员'], '[A] 解散三列：解散人');
  const ta = await relTimeline(a);
  const tb = await relTimeline(b);
  assert.deepStrictEqual(ta.map(t => [t.action_code, t.summary, JSON.parse(t.payload_json).reason]),
    [['rel_group_join', `加入关联组「${NAME}」`, 'manual'], ['rel_group_leave', `移出关联组「${NAME}」`, 'manual']], '[A] 被移出的 a：join + leave(manual)');
  assert.deepStrictEqual(tb.map(t => [t.action_code, t.summary, JSON.parse(t.payload_json).reason]),
    [['rel_group_join', `加入关联组「${NAME}」`, 'manual'], ['rel_group_leave', `关联组「${NAME}」已解散`, 'auto_dissolved']], '[A] 剩下的 b：join + leave(auto_dissolved)');
  assert.deepStrictEqual(JSON.parse(tb[1].payload_json), { rel_group_id: gid, rel_group_name: NAME, reason: 'auto_dissolved' }, '[A] b 的 leave 载荷');
  ok('[A] 移出后只剩 1 张：响应 dissolved:true；成员行清零；解散三列写入；a 的 leave 原因 manual（摘要「移出关联组…」）、b 的 leave 原因 auto_dissolved（摘要「关联组…已解散」）');
  // 自动解散后组名可再用
  const gid2 = await mkGroup(NAME, await mkRoots(2));
  assert.notStrictEqual(gid2, gid, '[A] 新组是另一个编号');
  await probeZero('[A]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [D] 派生族
// ═══════════════════════════════════════════════════════════════════════════

async function sectionDerive() {
  const r1 = await mkIssue({ liaison: U.A });
  const d1 = await mkDerived(r1, 1, { liaison: U.A });
  const s1 = await mkIssue({ liaison: U.A });
  const NAME = uniqName('派生组');
  const gid = await mkGroup(NAME, [d1, s1]);   // 点选的是派生单 d1
  assert.deepStrictEqual(await memberRoots(gid), sorted([r1, s1]), '[D] 点选派生单 d1 → 成员行落在它的族根 r1，不是 d1');
  assert.strictEqual(await relTimelineCount(r1), 1, '[D] 族根 r1 写 join');
  assert.strictEqual(await relTimelineCount(d1), 0, '[D] 派生单 d1 的时间线不写');
  ok('[D1] 选派生单入组换成族根：成员行恰为 {族根 r1, s1}（不含派生单 d1）；join 只写在族根上、派生单时间线不写');

  // 同一族的两张建组 → TOO_FEW（含：族根 + 它的派生单；两张派生单）
  const r2 = await mkIssue({ liaison: U.A });
  const d2a = await mkDerived(r2, 1, { liaison: U.A });
  const d2b = await mkDerived(r2, 2, { liaison: U.A });
  const NAME_F = uniqName('同族组');
  const snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME_F, issue_ids: [r2, d2a] }), 409, 'REL_GROUP_TOO_FEW', '[D] 族根 + 它的派生单');
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME_F, issue_ids: [d2a, d2b] }), 409, 'REL_GROUP_TOO_FEW', '[D] 同一族的两张派生单');
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME_F, issue_ids: [r2, r2] }), 409, 'REL_GROUP_TOO_FEW', '[D] 同一张单点两次');
  await expectNoChange(snap, '[D] 同族建组');
  ok('[D2] 同一族的两张建组报 REL_GROUP_TOO_FEW（族根 + 派生单 / 两张派生单 / 同一张点两次），库零变化');

  // 加成员时点派生单：换成族根
  const r3 = await mkIssue({ liaison: U.A });
  const d3 = await mkDerived(r3, 1, { liaison: U.A });
  expectWrite(await call('POST', `/api/sys-rel-groups/${gid}/members`, adminTok, { issue_ids: [d3] }), '加成员点派生单', { id: gid, name: NAME, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([r1, s1, r3]), '[D] 加成员点派生单 d3 → 成员行 r3');
  assert.deepStrictEqual([await relTimelineCount(r3), await relTimelineCount(d3)], [1, 0], '[D] r3 写 join、d3 不写');
  // 从派生单移出：移出的是整族（族根行）
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${d3}`, adminTok), '用派生单编号移出', { id: gid, name: NAME, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([r1, s1]), '[D] 用派生单编号移出 → 族根 r3 的成员行被删');
  assert.deepStrictEqual((await relTimeline(r3)).map(t => t.action_code), ['rel_group_join', 'rel_group_leave'], '[D] 移出的 leave 写在族根 r3');
  assert.strictEqual(await relTimelineCount(d3), 0, '[D] 派生单 d3 仍不写');
  ok('[D3] 加成员点派生单 → 成员行是它的族根、join 写在族根；用派生单编号移出 → 删的是族根的成员行、leave 写在族根');
  await probeZero('[D]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [V] 作废
// ═══════════════════════════════════════════════════════════════════════════

async function sectionVoid() {
  const NAME = uniqName('作废组');
  const w = await mkIssue({ liaison: U.A });
  // ① 点选的单作废
  const v1 = await mkIssue({ liaison: U.A, status: '已作废' });
  let snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME, issue_ids: [v1, w] }), 409, 'REL_GROUP_ISSUE_VOIDED', '[V] 点选的单已作废');
  await expectNoChange(snap, '[V] 点选的单作废');
  // ② 点选的是派生单，原单已作废
  const vr = await mkIssue({ liaison: U.A, status: '已作废' });
  const vd = await mkDerived(vr, 1, { liaison: U.A });
  snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME, issue_ids: [vd, w] }), 409, 'REL_GROUP_ISSUE_VOIDED', '[V] 点选派生单而原单作废');
  await expectNoChange(snap, '[V] 原单作废');
  // 同样的两种在「加成员」里
  const gOk = await mkGroup(uniqName('作废对照组'), await mkRoots(2, { liaison: U.A }));
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gOk}/members`, adminTok, { issue_ids: [v1] }), 409, 'REL_GROUP_ISSUE_VOIDED', '[V] 加成员：点选的单已作废');
  expectReject(await call('POST', `/api/sys-rel-groups/${gOk}/members`, adminTok, { issue_ids: [vd] }), 409, 'REL_GROUP_ISSUE_VOIDED', '[V] 加成员：派生单而原单作废');
  await expectNoChange(snap, '[V] 加成员的作废拒绝');
  // ③ 未点选的派生单作废：允许加入（随族跟随）
  const r3 = await mkIssue({ liaison: U.A });
  await mkDerived(r3, 1, { liaison: U.A, status: '已作废' });
  const gid3 = await mkGroup(uniqName('作废允许组'), [r3, w]);
  assert.deepStrictEqual(await memberRoots(gid3), sorted([r3, w]), '[V] 未点选的作废派生单不挡族根入组');
  ok('[V1] 作废三种：点选的单已作废 / 点选派生单而原单已作废 → 409 REL_GROUP_ISSUE_VOIDED（建组与加成员都是，库零变化）；未点选的派生单作废 → 允许加入');

  // 已作废的成员能移出（对接人本人移出，作废不挡移出）
  const [m1, m2, m3] = await mkRoots(3, { liaison: U.A });
  const NAME_M = uniqName('作废成员组');
  const gidM = await mkGroup(NAME_M, [m1, m2, m3]);
  await setStatus(m2, '已作废');
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidM}/members/${m2}`, toks[U.A]), '对接人移出已作废成员', { id: gidM, name: NAME_M, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gidM), sorted([m1, m3]), '[V] 已作废成员已移出');
  assert.deepStrictEqual((await relTimeline(m2)).map(t => t.action_code), ['rel_group_join', 'rel_group_leave'], '[V] 作废成员的 leave 照写');
  ok('[V2] 已作废的成员能被移出（绑定对接人本人操作）：成员行删除、leave 照写、不触发自动解散以外的任何限制');

  // 组内全部作废：管理员仍能移出、能解散；解散后这些单可以删除
  const [p, q, s] = await mkRoots(3, { liaison: U.A });
  const NAME_P = uniqName('全作废组');
  const gidP = await mkGroup(NAME_P, [p, q, s]);
  for (const id of [p, q, s]) await setStatus(id, '已作废');
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidP}/members/${p}`, adminTok), '全作废后管理员移出', { id: gidP, name: NAME_P, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gidP), sorted([q, s]), '[V] 全作废：管理员能移出');
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidP}`, adminTok), '全作废后管理员解散', { id: gidP, name: NAME_P, dissolved: true });
  assert.deepStrictEqual(await memberRoots(gidP), [], '[V] 全作废：管理员能解散');
  for (const id of [p, q, s]) {
    const r = await call('DELETE', `/api/sys-issues/${id}`, adminTok, { reason: '关联组验证清理' });
    assert.strictEqual(r.status, 200, `[V] 解散后 #${id} 可删除，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await C.get('SELECT COUNT(*) AS n FROM sys_issues WHERE id = ?', [id])).n, 0, `[V] #${id} 已删`);
  }
  ok('[V3] 组内单据全部作废后：管理员仍能移出一个、能解散；解散后这三张作废单都能被删除（200，单据行消失）');
  await probeZero('[V]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [P] 判权
// ═══════════════════════════════════════════════════════════════════════════

async function sectionPermissions() {
  const A = toks[U.A];
  // 正向：有资格的绑定对接人对自己名下的单建组 / 加成员 / 移出 / 改名 / 解散都能做
  const [a1, a2, a3] = await mkRoots(3, { liaison: U.A });
  const NAME = uniqName('对接人组');
  const gid = expectWrite(await call('POST', '/api/sys-rel-groups', A, { name: NAME, issue_ids: [a1, a2] }), '对接人建组', { name: NAME, dissolved: false }).id;
  expectWrite(await call('POST', `/api/sys-rel-groups/${gid}/members`, A, { issue_ids: [a3] }), '对接人加成员', { id: gid, name: NAME, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([a1, a2, a3]), '[P] 对接人加成员后的成员');
  const NAME2 = uniqName('对接人组改名');
  expectWrite(await call('PATCH', `/api/sys-rel-groups/${gid}`, A, { name: NAME2 }), '对接人改名', { id: gid, name: NAME2, dissolved: false });
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${a3}`, A), '对接人移出', { id: gid, name: NAME2, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([a1, a2]), '[P] 对接人移出后的成员');
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}`, A), '对接人解散', { id: gid, name: NAME2, dissolved: true });
  assert.strictEqual((await relTimeline(a1))[0].operator_id, U.A, '[P] 时间线操作人是对接人本人');
  ok('[P1] 有资格的绑定对接人对自己名下的单：建组 / 加成员 / 改名 / 移出 / 解散都成功，时间线操作人是本人');

  // 资格已撤销（库里 role=viewer）的绑定对接人、无关账号：被拒，不落任何行
  const [rv1, rv2] = await mkRoots(2, { liaison: U.REVOKED });
  let snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', toks[U.REVOKED], { name: uniqName('撤销组'), issue_ids: [rv1, rv2] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 资格已撤销的对接人建组');
  expectReject(await call('POST', '/api/sys-rel-groups', toks[U.NOBODY], { name: uniqName('无关组'), issue_ids: [rv1, rv2] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 无关账号建组');
  await expectNoChange(snap, '[P] 撤销 / 无关账号建组');
  ok('[P2] 资格已撤销的绑定对接人（库里 role=viewer）与无关账号建组：403 REL_GROUP_NOT_AUTHORIZED，库零变化');

  // 逐张判权：多张里有一张没权限 → 整体被拒，不落任何成员行（两种顺序，防「只判第一张」）
  const [mine, others] = [await mkIssue({ liaison: U.A }), await mkIssue({ liaison: U.B })];
  snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', A, { name: uniqName('逐张组一'), issue_ids: [mine, others] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 自己的在前、别人的在后');
  expectReject(await call('POST', '/api/sys-rel-groups', A, { name: uniqName('逐张组二'), issue_ids: [others, mine] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 别人的在前、自己的在后');
  await expectNoChange(snap, '[P] 逐张判权建组');
  // 加成员同理：对接人 A 对目标组有管理权（组里有他名下的成员），再加「自己的 + 别人的」整体被拒
  const [h1, h2] = await mkRoots(2, { liaison: U.A });
  const gidH = await mkGroup(uniqName('逐张加组'), [h1, h2]);
  const mine2 = await mkIssue({ liaison: U.A });
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gidH}/members`, A, { issue_ids: [mine2, others] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 加成员：自己的在前、别人的在后');
  expectReject(await call('POST', `/api/sys-rel-groups/${gidH}/members`, A, { issue_ids: [others, mine2] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 加成员：别人的在前、自己的在后');
  await expectNoChange(snap, '[P] 逐张判权加成员');
  ok('[P3] 逐张判权：多张里有一张没权限（自己的在前 / 别人的在前两种顺序）→ 整体 403，不落任何组行 / 成员行 / 时间线（建组与加成员都是）');

  // 普通成员身份的建单人（库里 role=user、不是任何单的对接人）：对自己建的单建组 / 加入 / 移出都被拒，成员不变（证明判权不看建单人）
  const [c1, c2, c3] = await mkRoots(3, { createdBy: U.CREATOR, createdByName: '建单人', liaison: U.B });
  snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', toks[U.CREATOR], { name: uniqName('建单人组'), issue_ids: [c1, c2] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 建单人建组');
  const gidC = await mkGroup(uniqName('建单人对照组'), [c1, await mkIssue({ liaison: U.B })]);
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gidC}/members`, toks[U.CREATOR], { issue_ids: [c3] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 建单人加入');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gidC}/members/${c1}`, toks[U.CREATOR]), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 建单人移出自己建的单');
  await expectNoChange(snap, '[P] 建单人的三个动作');
  ok('[P4] 普通成员身份的建单人（不是任何单的对接人）：对自己建的单建组 / 加入 / 移出全部 403，成员行与时间线不变（证明判权不看建单人；不是「降级立即生效」）');

  // 对接人凭组编号往「自己没有成员的组」里加自己的单：被拒
  const [x1, x2] = await mkRoots(2, { liaison: U.B });
  const gidX = await mkGroup(uniqName('他人组'), [x1, x2]);
  const mine3 = await mkIssue({ liaison: U.A });
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gidX}/members`, A, { issue_ids: [mine3] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 凭组编号加入别人的组');
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gidX}`, A, { name: uniqName('抢改名') }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 改别人的组名');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gidX}`, A), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 解散别人的组');
  await expectNoChange(snap, '[P] 凭组编号动别人的组');
  ok('[P5] 对接人凭组编号往自己没有成员的组里加自己的单 / 改名 / 解散 → 403，库零变化');

  // 只是组内派生单的绑定对接人、不是族根的：没有组的管理权
  const kr = await mkIssue({ liaison: U.B });
  await mkDerived(kr, 1, { liaison: U.DERIVED });
  const gidK = await mkGroup(uniqName('派生对接人组'), [kr, await mkIssue({ liaison: U.B })]);
  const mine4 = await mkIssue({ liaison: U.DERIVED });
  snap = await snapshot();
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gidK}`, toks[U.DERIVED], { name: uniqName('派生改名') }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 派生单对接人改名');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gidK}`, toks[U.DERIVED]), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 派生单对接人解散');
  expectReject(await call('POST', `/api/sys-rel-groups/${gidK}/members`, toks[U.DERIVED], { issue_ids: [mine4] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 派生单对接人加成员');
  await expectNoChange(snap, '[P] 派生单对接人');
  assert.strictEqual(await C.I.relGroupCanManage({ id: U.DERIVED, role: 'user' }, gidK), false, '[P] 判据函数：派生单对接人无管理权');
  assert.strictEqual(await C.I.relGroupCanManage({ id: U.B, role: 'user' }, gidK), true, '[P] 判据函数：族根对接人有管理权');
  ok('[P6] 只是组内派生单的绑定对接人（不是族根的）：改名 / 解散 / 加成员都 403；判据函数 relGroupCanManage 对他为 false、对族根对接人为 true');

  // 组内只有已作废成员是自己名下 → 没有组的管理权；有未作废的 → 有
  const [y1, y2] = [await mkIssue({ liaison: U.A }), await mkIssue({ liaison: U.B })];
  const gidY = await mkGroup(uniqName('作废管理权组'), [y1, y2]);
  await setStatus(y1, '已作废');
  snap = await snapshot();
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gidY}`, A, { name: uniqName('作废后改名') }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 自己名下成员已作废后改名');
  await expectNoChange(snap, '[P] 作废成员对接人改名');
  const NAME_Y = uniqName('B改名');
  expectWrite(await call('PATCH', `/api/sys-rel-groups/${gidY}`, toks[U.B], { name: NAME_Y }), '未作废成员的对接人改名', { id: gidY, name: NAME_Y, dissolved: false });
  // 对接人 A（组内有他名下成员 y1 已作废）移出自己名下那张：对单有操作权即可（不要求组管理权）
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidY}/members/${y1}`, A), '对接人移出自己名下已作废的成员', { id: gidY, name: NAME_Y, dissolved: true });
  ok('[P7] 组内只有已作废成员是自己名下时没有组的管理权（改名 403）；组内另一个未作废成员的对接人仍有（改名成功）；移出只要求对被移出那张单有操作权（A 移出自己名下已作废的 y1 成功，剩 1 张自动解散）');

  // 混合组：对接人 A 有管理权（组内有他名下的未作废成员），但不能把 B 名下的单加进来
  const [z1, z2] = [await mkIssue({ liaison: U.A }), await mkIssue({ liaison: U.B })];
  const gidZ = await mkGroup(uniqName('混合组'), [z1, z2]);
  const bOwn = await mkIssue({ liaison: U.B });
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gidZ}/members`, A, { issue_ids: [bOwn] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P] 对接人 A 往自己有管理权的组里加 B 名下的单');
  await expectNoChange(snap, '[P] 加别人名下的单');
  expectWrite(await call('PATCH', `/api/sys-rel-groups/${gidZ}`, A, { name: uniqName('A改混合组') }), '混合组里 A 改名', { id: gidZ, dissolved: false });
  ok('[P8] 混合组：有组管理权（组内有自己名下的未作废成员）不等于能加别人名下的单（403）；改名可以');

  // ── P9 按族根判权：操作权看被点选那张单所在族的族根，不看被点选的派生单本身 ──
  // 只绑定了派生单的对接人（U.DERIVED，不是族根的对接人）点选自己名下的派生单：建组 / 加成员 / 移出都被拒
  const D = toks[U.DERIVED];
  const rrA = await mkIssue({ liaison: U.B });
  const ddA = await mkDerived(rrA, 1, { liaison: U.DERIVED });
  const oA = await mkIssue({ liaison: U.DERIVED });
  snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', D, { name: uniqName('派生对接人建组'), issue_ids: [ddA, oA] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P9] 派生单对接人点选自己名下的派生单建组（另一张是他自己的族根，单拿它是可以的）');
  await expectNoChange(snap, '[P9] 派生单对接人建组');
  const [mA1, mA2] = [await mkIssue({ liaison: U.DERIVED }), await mkIssue({ liaison: U.B })];
  const gidM = await mkGroup(uniqName('派生对接人加成员组'), [mA1, mA2]);
  const oB = await mkIssue({ liaison: U.DERIVED });
  expectWrite(await call('POST', `/api/sys-rel-groups/${gidM}/members`, D, { issue_ids: [oB] }), '对照：该对接人加自己名下的族根成功（证明他对这个组有管理权）', { id: gidM, dissolved: false });
  const rrB = await mkIssue({ liaison: U.B });
  const ddB = await mkDerived(rrB, 1, { liaison: U.DERIVED });
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gidM}/members`, D, { issue_ids: [ddB] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P9] 派生单对接人加自己名下的派生单');
  await expectNoChange(snap, '[P9] 派生单对接人加成员');
  const [rrC, xC, xC2] = await mkRoots(3, { liaison: U.B });
  const ddC = await mkDerived(rrC, 1, { liaison: U.DERIVED });
  const gidR = await mkGroup(uniqName('派生对接人移出组'), [rrC, xC, xC2]);
  snap = await snapshot();
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gidR}/members/${ddC}`, D), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P9] 派生单对接人移出自己名下的派生单（所属族根在组里）');
  await expectNoChange(snap, '[P9] 派生单对接人移出');
  // 族根的绑定对接人（U.B）点选族里别人名下的派生单：建组 / 加成员 / 移出都成功，落库的是族根
  const rrD = await mkIssue({ liaison: U.B });
  const ddD = await mkDerived(rrD, 1, { liaison: U.CC });
  const oD = await mkIssue({ liaison: U.B });
  const gidD = expectWrite(await call('POST', '/api/sys-rel-groups', toks[U.B], { name: uniqName('族根对接人建组'), issue_ids: [ddD, oD] }), '族根对接人点选他人名下的派生单建组', { dissolved: false }).id;
  assert.deepStrictEqual(await memberRoots(gidD), sorted([rrD, oD]), '[P9] 建组：落库的成员行是族根 rrD（不是派生单 ddD）');
  const [eA, eB] = await mkRoots(2, { liaison: U.B });
  const gidE = await mkGroup(uniqName('族根对接人加成员组'), [eA, eB]);
  const rrE = await mkIssue({ liaison: U.B });
  const ddE = await mkDerived(rrE, 1, { liaison: U.CC });
  expectWrite(await call('POST', `/api/sys-rel-groups/${gidE}/members`, toks[U.B], { issue_ids: [ddE] }), '族根对接人点选他人名下的派生单加成员', { id: gidE, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gidE), sorted([eA, eB, rrE]), '[P9] 加成员：落库的成员行是族根 rrE（不是派生单 ddE）');
  const [rrF, fA, fB] = await mkRoots(3, { liaison: U.B });
  const ddF = await mkDerived(rrF, 1, { liaison: U.CC });
  const gidF = await mkGroup(uniqName('族根对接人移出组'), [rrF, fA, fB]);
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidF}/members/${ddF}`, toks[U.B]), '族根对接人用他人名下的派生单编号移出', { id: gidF, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gidF), sorted([fA, fB]), '[P9] 移出：删掉的是族根 rrF 的成员行');
  assert.deepStrictEqual((await relTimeline(rrF)).map(t => t.action_code), ['rel_group_join', 'rel_group_leave'], '[P9] 移出：leave 写在族根上');
  ok('[P9] 按族根判权：只绑定了派生单的对接人点选自己名下的派生单建组 / 加成员 / 移出都 403、库零变化（含「他对这个组有管理权」的对照）；族根的对接人点选族里别人名下的派生单建组 / 加成员 / 移出都成功，落库与删除的都是族根');

  // ── P10 组管理权里「仍有对接资格」：成员是资格已撤销的绑定对接人名下的单 ──
  const R = toks[U.REVOKED];
  const [rq1, rq2, rq3] = await mkRoots(3, { liaison: U.REVOKED });
  const gidRv = await mkGroup(uniqName('资格撤销组'), [rq1, rq2]);
  assert.strictEqual(await C.I.relGroupCanManage({ id: U.REVOKED, role: 'user' }, gidRv), false, '[P10] 判据函数：资格已撤销的绑定对接人无管理权');
  snap = await snapshot();
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gidRv}`, R, { name: uniqName('撤销者改名') }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P10] 资格已撤销者改名');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gidRv}`, R), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P10] 资格已撤销者解散');
  expectReject(await call('POST', `/api/sys-rel-groups/${gidRv}/members`, R, { issue_ids: [rq3] }), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P10] 资格已撤销者加成员');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gidRv}/members/${rq1}`, R), 403, 'REL_GROUP_NOT_AUTHORIZED', '[P10] 资格已撤销者移出组内自己名下的单');
  await expectNoChange(snap, '[P10] 资格已撤销者的四个动作');
  assert.deepStrictEqual(await memberRoots(gidRv), sorted([rq1, rq2]), '[P10] 成员不变');
  ok('[P10] 组内成员都是资格已撤销（库里 role=viewer）的绑定对接人名下的单：该账号改名 / 解散 / 加成员 / 移出自己名下的单都 403，库零变化；判据函数 relGroupCanManage 对他为 false');
  await probeZero('[P]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [N] 非管理员判权不通过时不区分原因
// ═══════════════════════════════════════════════════════════════════════════

async function sectionUniform403() {
  const A = toks[U.A];
  const mine = await mkIssue({ liaison: U.A });
  const mine2 = await mkIssue({ liaison: U.A });
  const gMissing = 987654;    // 不存在的组
  const issMissing = 987655;  // 不存在的单
  // 一个已解散的组
  const gDis = await mkGroup(uniqName('已解散组'), await mkRoots(2, { liaison: U.A }));
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gDis}`, adminTok), '造已解散组', { dissolved: true });
  // 一个存在、A 没有任何权限的组
  const gOther = await mkGroup(uniqName('他人的组'), await mkRoots(2, { liaison: U.B }));
  // 一个 A 有管理权的组
  const gMine = await mkGroup(uniqName('我的组'), [mine, await mkIssue({ liaison: U.A })]);
  const snap = await snapshot();

  const cases = [
    ['组不存在', 'POST', `/api/sys-rel-groups/${gMissing}/members`, { issue_ids: [mine2] }],
    ['组已解散', 'POST', `/api/sys-rel-groups/${gDis}/members`, { issue_ids: [mine2] }],
    ['没权限（别人的组）', 'POST', `/api/sys-rel-groups/${gOther}/members`, { issue_ids: [mine2] }],
    ['单不存在（组有管理权）', 'POST', `/api/sys-rel-groups/${gMine}/members`, { issue_ids: [issMissing] }],
    ['改名：组不存在', 'PATCH', `/api/sys-rel-groups/${gMissing}`, { name: '任意名' }],
    ['改名：组已解散', 'PATCH', `/api/sys-rel-groups/${gDis}`, { name: '任意名' }],
    ['改名：没权限', 'PATCH', `/api/sys-rel-groups/${gOther}`, { name: '任意名' }],
    ['解散：组不存在', 'DELETE', `/api/sys-rel-groups/${gMissing}`, undefined],
    ['解散：组已解散', 'DELETE', `/api/sys-rel-groups/${gDis}`, undefined],
    ['解散：没权限', 'DELETE', `/api/sys-rel-groups/${gOther}`, undefined],
    ['移出：组不存在', 'DELETE', `/api/sys-rel-groups/${gMissing}/members/${mine}`, undefined],
    ['移出：组已解散', 'DELETE', `/api/sys-rel-groups/${gDis}/members/${mine}`, undefined],
    ['移出：单不存在', 'DELETE', `/api/sys-rel-groups/${gMine}/members/${issMissing}`, undefined],
    ['移出：传无关组编号（单在另一个组里）', 'DELETE', `/api/sys-rel-groups/${gOther}/members/${mine}`, undefined],
    ['移出：单存在但不在该组', 'DELETE', `/api/sys-rel-groups/${gMine}/members/${mine2}`, undefined],
    ['建组：单不存在', 'POST', '/api/sys-rel-groups', { name: uniqName('不存在组'), issue_ids: [mine2, issMissing] }],
  ];
  for (const [label, method, p, body] of cases) {
    const r = await call(method, p, A, body);
    expectReject(r, 403, 'REL_GROUP_NOT_AUTHORIZED', `[N] ${label}`);
  }
  await expectNoChange(snap, '[N] 非管理员的各种被拒请求');
  ok(`[N1] 非管理员判权不通过：${cases.length} 种情形（组不存在 / 已解散 / 没权限 / 单不存在 / 移出传无关组编号 / 单不在该组，覆盖五个端点）状态码与错误码全是 403 REL_GROUP_NOT_AUTHORIZED，库零变化`);

  // 提示内容：同一个端点上，不同情形的 error 文本把「调用者自己传入的编号」换成占位符后全等；提示里的 #数字 必须是调用者传入编号的子集
  const bOwnIssue = await mkIssue({ liaison: U.B });   // 存在、但 A 没有操作权的单
  const normalized = async (label, method, p, body, passedIds) => {
    const r = await call(method, p, A, body);
    expectReject(r, 403, 'REL_GROUP_NOT_AUTHORIZED', `[N] ${label}`);
    const shown = idsInMessage(r.body.error);
    for (const n of shown) assert.ok(passedIds.includes(n), `[N] ${label}：提示里出现了调用者没传的编号 #${n}（传入 ${passedIds.join(',')}），实得 ${r.body.error}`);
    return r.body.error.replace(/#\d+/g, '#<N>');
  };
  const sameText = (label, texts) => {
    for (const t of texts) assert.strictEqual(t, texts[0], `[N] ${label}：各情形的提示文本（编号换成占位符后）应全等，实得 ${JSON.stringify(texts)}`);
    assert.ok(texts[0].length > 0, `[N] ${label}：提示不为空`);
  };
  sameText('加成员·组级判权（组不存在 / 已解散 / 没权限）', [
    await normalized('加成员·组不存在', 'POST', `/api/sys-rel-groups/${gMissing}/members`, { issue_ids: [mine2] }, [gMissing, mine2]),
    await normalized('加成员·组已解散', 'POST', `/api/sys-rel-groups/${gDis}/members`, { issue_ids: [mine2] }, [gDis, mine2]),
    await normalized('加成员·没权限', 'POST', `/api/sys-rel-groups/${gOther}/members`, { issue_ids: [mine2] }, [gOther, mine2]),
  ]);
  sameText('加成员·逐张判权（单不存在 / 单存在但没权限）', [
    await normalized('加成员·单不存在', 'POST', `/api/sys-rel-groups/${gMine}/members`, { issue_ids: [issMissing] }, [gMine, issMissing]),
    await normalized('加成员·单存在但没权限', 'POST', `/api/sys-rel-groups/${gMine}/members`, { issue_ids: [bOwnIssue] }, [gMine, bOwnIssue]),
  ]);
  sameText('改名（组不存在 / 已解散 / 没权限）', [
    await normalized('改名·组不存在', 'PATCH', `/api/sys-rel-groups/${gMissing}`, { name: '任意名' }, [gMissing]),
    await normalized('改名·组已解散', 'PATCH', `/api/sys-rel-groups/${gDis}`, { name: '任意名' }, [gDis]),
    await normalized('改名·没权限', 'PATCH', `/api/sys-rel-groups/${gOther}`, { name: '任意名' }, [gOther]),
  ]);
  sameText('解散（组不存在 / 已解散 / 没权限）', [
    await normalized('解散·组不存在', 'DELETE', `/api/sys-rel-groups/${gMissing}`, undefined, [gMissing]),
    await normalized('解散·组已解散', 'DELETE', `/api/sys-rel-groups/${gDis}`, undefined, [gDis]),
    await normalized('解散·没权限', 'DELETE', `/api/sys-rel-groups/${gOther}`, undefined, [gOther]),
  ]);
  sameText('移出（组不存在 / 已解散 / 单不存在 / 没权限 / 单不在该组）', [
    await normalized('移出·组不存在', 'DELETE', `/api/sys-rel-groups/${gMissing}/members/${mine}`, undefined, [gMissing, mine]),
    await normalized('移出·组已解散', 'DELETE', `/api/sys-rel-groups/${gDis}/members/${mine}`, undefined, [gDis, mine]),
    await normalized('移出·单不存在', 'DELETE', `/api/sys-rel-groups/${gMine}/members/${issMissing}`, undefined, [gMine, issMissing]),
    await normalized('移出·没权限（别人的组）', 'DELETE', `/api/sys-rel-groups/${gOther}/members/${mine}`, undefined, [gOther, mine]),
    await normalized('移出·单存在但不在该组', 'DELETE', `/api/sys-rel-groups/${gMine}/members/${mine2}`, undefined, [gMine, mine2]),
  ]);
  sameText('建组·逐张判权（单不存在 / 单存在但没权限）', [
    await normalized('建组·单不存在', 'POST', '/api/sys-rel-groups', { name: uniqName('提示组甲'), issue_ids: [mine2, issMissing] }, [mine2, issMissing]),
    await normalized('建组·单存在但没权限', 'POST', '/api/sys-rel-groups', { name: uniqName('提示组乙'), issue_ids: [mine2, bOwnIssue] }, [mine2, bOwnIssue]),
  ]);
  await expectNoChange(snap, '[N] 提示内容用例');
  ok('[N3] 非管理员的提示内容：同一端点上各情形的 error 文本（调用者传入的编号换成占位符后）全等——加成员组级三情形 / 加成员逐张两情形 / 改名 / 解散 / 移出五情形 / 建组两情形；提示里的 #数字 都是调用者传入的编号（不含他没传的编号），库零变化');

  // 管理员走到资源一步：各自的错误码
  expectReject(await call('POST', `/api/sys-rel-groups/${gMissing}/members`, adminTok, { issue_ids: [mine2] }), 404, 'REL_GROUP_NOT_FOUND', '[N] 管理员：组不存在');
  expectReject(await call('POST', `/api/sys-rel-groups/${gDis}/members`, adminTok, { issue_ids: [mine2] }), 409, 'REL_GROUP_DISSOLVED', '[N] 管理员：组已解散');
  const rNf = expectReject(await call('POST', `/api/sys-rel-groups/${gMine}/members`, adminTok, { issue_ids: [issMissing] }), 404, 'REL_GROUP_ISSUE_NOT_FOUND', '[N] 管理员：单不存在');
  assert.ok(rNf.error.includes(`#${issMissing}`), `[N] 单不存在的提示指出是哪张，实得 ${rNf.error}`);
  const rNf2 = expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: uniqName('不存在组'), issue_ids: [mine2, issMissing] }), 404, 'REL_GROUP_ISSUE_NOT_FOUND', '[N] 管理员建组：单不存在');
  assert.ok(rNf2.error.includes(`#${issMissing}`), '[N] 建组：提示指出是哪张');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gMine}/members/${issMissing}`, adminTok), 404, 'REL_GROUP_ISSUE_NOT_FOUND', '[N] 管理员移出：单不存在');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gMine}/members/${mine2}`, adminTok), 409, 'REL_GROUP_MEMBER_NOT_IN_GROUP', '[N] 管理员移出：单不在该组');
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gMissing}`, adminTok, { name: '任意名' }), 404, 'REL_GROUP_NOT_FOUND', '[N] 管理员改名：组不存在');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gMissing}`, adminTok), 404, 'REL_GROUP_NOT_FOUND', '[N] 管理员解散：组不存在');
  expectReject(await call('DELETE', `/api/sys-rel-groups/${gMissing}/members/${mine}`, adminTok), 404, 'REL_GROUP_NOT_FOUND', '[N] 管理员移出：组不存在');
  await expectNoChange(snap, '[N] 管理员的资源错误');
  ok('[N2] 管理员走到资源一步：组不存在 404 REL_GROUP_NOT_FOUND / 组已解散 409 REL_GROUP_DISSOLVED / 单不存在 404 REL_GROUP_ISSUE_NOT_FOUND（提示点出编号）/ 要移出的单不在该组 409 REL_GROUP_MEMBER_NOT_IN_GROUP，库零变化');
  await probeZero('[N]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [F] 形态
// ═══════════════════════════════════════════════════════════════════════════

async function sectionForm() {
  const [a, b] = await mkRoots(2, { liaison: U.A });
  const gid = await mkGroup(uniqName('形态组'), [a, b]);
  const snap = await snapshot();
  // 路径里的组编号 / 单据编号不是正整数
  for (const bad of ['abc', '0', '-1', '1.5', '1e2x']) {
    expectReject(await call('POST', `/api/sys-rel-groups/${bad}/members`, adminTok, { issue_ids: [a] }), 400, 'REL_GROUP_ID_INVALID', `[F] 加成员 gid=${bad}`);
    expectReject(await call('PATCH', `/api/sys-rel-groups/${bad}`, adminTok, { name: '新名' }), 400, 'REL_GROUP_ID_INVALID', `[F] 改名 gid=${bad}`);
    expectReject(await call('DELETE', `/api/sys-rel-groups/${bad}`, adminTok), 400, 'REL_GROUP_ID_INVALID', `[F] 解散 gid=${bad}`);
    expectReject(await call('DELETE', `/api/sys-rel-groups/${bad}/members/${a}`, adminTok), 400, 'REL_GROUP_ID_INVALID', `[F] 移出 gid=${bad}`);
    expectReject(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${bad}`, adminTok), 400, 'INVALID_SYS_ISSUE_ID', `[F] 移出 issueId=${bad}`);
  }
  // 非管理员也是先过形态（400 先于判权）
  expectReject(await call('DELETE', '/api/sys-rel-groups/abc', toks[U.NOBODY]), 400, 'REL_GROUP_ID_INVALID', '[F] 非管理员：形态先于判权');
  await expectNoChange(snap, '[F] 路径编号非法');
  ok('[F1] 路径里的组编号（abc / 0 / -1 / 1.5 / 1e2x）→ 400 REL_GROUP_ID_INVALID（加成员 / 改名 / 解散 / 移出四个端点）；单据编号同样非法 → 400 INVALID_SYS_ISSUE_ID；形态先于判权');

  // 组名非法
  const badNames = [undefined, null, 123, '', '   ', '字'.repeat(31), 'a\nb', 'a\r\nb', '\t　 ', 'a' + String.fromCharCode(0x2028) + 'b', 'a' + String.fromCharCode(0x2029) + 'b', 'a\u0000b', '\u0000ab', 'ab\u0000', 'a\u007fb', 'a' + String.fromCharCode(0x85) + 'b', 'a' + String.fromCharCode(0x9b) + 'b'];
  for (const nm of badNames) {
    const body = nm === undefined ? { issue_ids: [a, b] } : { name: nm, issue_ids: [a, b] };
    expectReject(await call('POST', '/api/sys-rel-groups', adminTok, body), 400, 'REL_GROUP_NAME_INVALID', `[F] 建组组名 ${JSON.stringify(nm)}`);
    expectReject(await call('PATCH', `/api/sys-rel-groups/${gid}`, adminTok, nm === undefined ? {} : { name: nm }), 400, 'REL_GROUP_NAME_INVALID', `[F] 改名组名 ${JSON.stringify(nm)}`);
  }
  await expectNoChange(snap, '[F] 组名非法');
  ok(`[F2] 组名非法（缺失 / null / 数字 / 空串 / 全空白 / 31 字 / 含 \\n / 含 \\r\\n / 只有制表符与全角空格 / 中间含 U+2028、U+2029、U+007f、U+0085（C1 换行符）、U+009b（C1 控制符）/ 中间、开头、结尾含 U+0000——后者必须是 400 而不是 500）→ 400 REL_GROUP_NAME_INVALID（建组与改名都是），库零变化`);

  // issue_ids 非法
  const badIds = [undefined, null, 'x', {}, [], [a], ['a', b], [a, 0], [a, -3], [a, 1.5], [a, null], [a, true], [a, '2'], [a, [b]]];
  for (const ids of badIds) {
    const body = ids === undefined ? { name: uniqName('非法编号组') } : { name: uniqName('非法编号组'), issue_ids: ids };
    expectReject(await call('POST', '/api/sys-rel-groups', adminTok, body), 400, 'REL_GROUP_ISSUE_IDS_INVALID', `[F] 建组 issue_ids ${JSON.stringify(ids)}`);
  }
  for (const ids of [undefined, null, [], ['a'], [0], [1.5], [true]]) {
    expectReject(await call('POST', `/api/sys-rel-groups/${gid}/members`, adminTok, ids === undefined ? {} : { issue_ids: ids }), 400, 'REL_GROUP_ISSUE_IDS_INVALID', `[F] 加成员 issue_ids ${JSON.stringify(ids)}`);
  }
  const huge = Array.from({ length: 201 }, (_, i) => i + 1);
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: uniqName('超大数组'), issue_ids: huge }), 400, 'REL_GROUP_ISSUE_IDS_INVALID', '[F] 建组 201 个编号');
  await expectNoChange(snap, '[F] issue_ids 非法');
  ok('[F3] issue_ids 非法（缺失 / 非数组 / 建组不足 2 个 / 加成员为空 / 元素非正整数、含字符串数字与布尔 / 超过 200 个元素）→ 400 REL_GROUP_ISSUE_IDS_INVALID，库零变化');

  // 组名边界与特殊字符
  const [e1, e2, e3, e4] = await mkRoots(4, { liaison: U.A });
  const n30 = '字'.repeat(30);
  const gid30 = await mkGroup(n30, [e1, e2]);
  assert.strictEqual((await groupRow(gid30)).name, n30, '[F] 30 字落库');
  const emoji30 = '😀'.repeat(30);
  const gidE = await mkGroup(emoji30, [e3, e4]);
  assert.strictEqual((await groupRow(gidE)).name, emoji30, '[F] 30 个 emoji（按字符数 30，UTF-16 长度 60）落库');
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: '😀'.repeat(31), issue_ids: await mkRoots(2) }), 400, 'REL_GROUP_NAME_INVALID', '[F] 31 个 emoji 被拒');
  const SPECIAL = `<b>"组"&'x'</b>`;
  const [f1, f2] = await mkRoots(2, { liaison: U.A });
  const rS = await call('POST', '/api/sys-rel-groups', adminTok, { name: SPECIAL, issue_ids: [f1, f2] });
  const gidS = expectWrite(rS, '特殊字符组名', { name: SPECIAL, dissolved: false }).id;
  assert.strictEqual((await groupRow(gidS)).name, SPECIAL, '[F] 含 < " & 的组名原样落库');
  assert.strictEqual((await relTimeline(f1))[0].summary, `加入关联组「${SPECIAL}」`, '[F] 时间线摘要里组名原样');
  assert.strictEqual(JSON.parse((await relTimeline(f1))[0].payload_json).rel_group_name, SPECIAL, '[F] 载荷里组名原样');
  ok('[F4] 组名边界与特殊字符：30 字 / 30 个 emoji 可落库、31 个 emoji 被拒；含 < " & \' 的组名在响应、组行、时间线摘要与载荷里都原样（不转义）');
  await probeZero('[F]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [X] 冲突
// ═══════════════════════════════════════════════════════════════════════════

async function sectionConflicts() {
  // 一张单不能进两个组：已在关联组的提示含那张单的编号与所在组名，不含其他成员
  const [x, o1, o2] = await mkRoots(3, { liaison: U.A });
  const NAME1 = uniqName('冲突一组');
  const gid1 = await mkGroup(NAME1, [x, o1, o2]);
  const [y1, y2] = await mkRoots(2, { liaison: U.A });
  const NAME2 = uniqName('冲突二组');
  const gid2 = await mkGroup(NAME2, [y1, y2]);
  let snap = await snapshot();
  const rB = expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: uniqName('冲突三组'), issue_ids: [x, await mkIssue({ liaison: U.A })] }), 409, 'REL_GROUP_ALREADY_IN_GROUP', '[X] 建组：x 已在组');
  assert.ok(rB.error.includes(`#${x}`) && rB.error.includes(`「${NAME1}」`), `[X] 提示含编号与组名，实得 ${rB.error}`);
  assert.deepStrictEqual(idsInMessage(rB.error), [x], `[X] 提示只出现这张单的编号（不含 ${o1}、${o2}），实得 ${rB.error}`);
  const rC = expectReject(await call('POST', `/api/sys-rel-groups/${gid2}/members`, adminTok, { issue_ids: [x] }), 409, 'REL_GROUP_ALREADY_IN_GROUP', '[X] 加成员：x 在别的组');
  assert.ok(rC.error.includes(`#${x}`) && rC.error.includes(`「${NAME1}」`), '[X] 加成员的提示含编号与 x 所在的组名');
  assert.deepStrictEqual(idsInMessage(rC.error), [x], '[X] 加成员的提示不含其他成员');
  const rD = expectReject(await call('POST', `/api/sys-rel-groups/${gid1}/members`, adminTok, { issue_ids: [x] }), 409, 'REL_GROUP_ALREADY_IN_GROUP', '[X] 加成员：目标就是它已在的组');
  assert.ok(rD.error.includes(`「${NAME1}」`), '[X] 目标就是它已在的组也按这个码报，提示含组名');
  // 选 x 的派生单：提示含派生单的显示编号与原单
  const dx = await mkDerived(x, 1, { liaison: U.A });
  const rE = expectReject(await call('POST', `/api/sys-rel-groups/${gid2}/members`, adminTok, { issue_ids: [dx] }), 409, 'REL_GROUP_ALREADY_IN_GROUP', '[X] 加成员：派生单的族根已在组');
  assert.ok(rE.error.includes(`#${x}_1`) && rE.error.includes(`（原单 #${x}）`) && rE.error.includes(`「${NAME1}」`), `[X] 派生单的提示含 #${x}_1、原单与组名，实得 ${rE.error}`);
  assert.deepStrictEqual(idsInMessage(rE.error), [x], '[X] 派生单提示的编号都是这一族，不含其他成员');
  await expectNoChange(snap, '[X] 一张单进两个组');
  ok('[X1] 一张单不能进两个组：建组 / 加成员（别的组、它已在的组、点它的派生单）都 409 REL_GROUP_ALREADY_IN_GROUP；提示含那张单的编号与所在组名，不含该组其他成员的编号；库零变化');

  // 并发：两个请求把同一张单加进两个不同的组，只成一个，核最终成员归属
  const z = await mkIssue({ liaison: U.A });
  const [r1, r2] = await Promise.all([
    call('POST', `/api/sys-rel-groups/${gid1}/members`, adminTok, { issue_ids: [z] }),
    call('POST', `/api/sys-rel-groups/${gid2}/members`, adminTok, { issue_ids: [z] }),
  ]);
  const winners = [r1, r2].filter(r => r.status === 200);
  const losers = [r1, r2].filter(r => r.status !== 200);
  assert.strictEqual(winners.length, 1, `[X] 并发加同一张单：恰一个成功，实得 ${r1.status} / ${r2.status}`);
  expectReject(losers[0], 409, 'REL_GROUP_ALREADY_IN_GROUP', '[X] 并发败者');
  const owners = await C.all('SELECT group_id FROM sys_issue_rel_group_members WHERE root_issue_id = ?', [z]);
  assert.strictEqual(owners.length, 1, '[X] 最终 z 只有一行成员记录');
  assert.strictEqual(owners[0].group_id, winners[0].body.id, '[X] 最终成员归属 = 成功响应里的那个组');
  assert.strictEqual(await relTimelineCount(z), 1, '[X] 只有赢家写了 z 的 join');
  ok(`[X2] 并发两个请求把同一张单加进两个组：恰一个 200、另一个 409 REL_GROUP_ALREADY_IN_GROUP；成员行只有 1 行且归属 = 成功响应的组（#${winners[0].body.id}）；z 恰 1 条 join`);

  // 组名重复 / 族根重复各报各的码；改名；解散后可再用
  const [n1, n2] = await mkRoots(2, { liaison: U.A });
  const NAMEQ = uniqName('重名组');
  const gidQ = await mkGroup(NAMEQ, [n1, n2]);
  const [n3, n4] = await mkRoots(2, { liaison: U.A });
  snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAMEQ, issue_ids: [n3, n4] }), 409, 'REL_GROUP_NAME_TAKEN', '[X] 建组：组名重复');
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: `  ${NAMEQ}  `, issue_ids: [n3, n4] }), 409, 'REL_GROUP_NAME_TAKEN', '[X] 建组：组名按去空白后的原文比较');
  const gidR = await mkGroup(uniqName('改名对照组'), [n3, n4]);
  snap = await snapshot();
  expectReject(await call('PATCH', `/api/sys-rel-groups/${gidR}`, adminTok, { name: NAMEQ }), 409, 'REL_GROUP_NAME_TAKEN', '[X] 改名：与别的未解散组重复');
  await expectNoChange(snap, '[X] 组名重复');
  // 改名为自己的原名：成功且不动库
  const rowBefore = await groupRow(gidQ);
  expectWrite(await call('PATCH', `/api/sys-rel-groups/${gidQ}`, adminTok, { name: NAMEQ }), '改为自己的原名', { id: gidQ, name: NAMEQ, dissolved: false });
  expectWrite(await call('PATCH', `/api/sys-rel-groups/${gidQ}`, adminTok, { name: `  ${NAMEQ}  ` }), '改为自己的原名（带首尾空白）', { id: gidQ, name: NAMEQ, dissolved: false });
  assert.deepStrictEqual(await groupRow(gidQ), rowBefore, '[X] 改为原名：组行逐列不变（含 updated_at）');
  // 解散后组名可再用；已解散的组不挡改名
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidQ}`, adminTok), '解散', { dissolved: true });
  const gidQ2 = await mkGroup(NAMEQ, await mkRoots(2, { liaison: U.A }));
  assert.notStrictEqual(gidQ2, gidQ, '[X] 解散后同名新组是另一个编号');
  expectWrite(await call('PATCH', `/api/sys-rel-groups/${gidR}`, adminTok, { name: uniqName('改名成功') }), '改名到未被占用的名字', { dissolved: false });
  ok('[X3] 组名重复 → 409 REL_GROUP_NAME_TAKEN（建组 / 按去空白后的原文 / 改名都是）；改为自己的原名成功且组行逐列不变；解散后同名新组可建；族根重复与组名重复各报各的码（X1 / X3）');

  // 校验顺序：作废 → 已在组 → 张数不足 → 超限 → 组名重复
  const dupName = uniqName('顺序组');
  const gidO = await mkGroup(dupName, await mkRoots(2, { liaison: U.A }));
  const inGroupRoot = x;   // 已在 gid1
  const voidedRoot = await mkIssue({ liaison: U.A, status: '已作废' });
  snap = await snapshot();
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: dupName, issue_ids: [voidedRoot, inGroupRoot] }), 409, 'REL_GROUP_ISSUE_VOIDED', '[X] 顺序：作废先于已在组（同时组名重复）');
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: dupName, issue_ids: [inGroupRoot, await mkIssue()] }), 409, 'REL_GROUP_ALREADY_IN_GROUP', '[X] 顺序：已在组先于组名重复');
  const same = await mkIssue();
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: dupName, issue_ids: [same, same] }), 409, 'REL_GROUP_TOO_FEW', '[X] 顺序：张数不足先于组名重复');
  const many = await mkRoots(21);
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: dupName, issue_ids: many }), 409, 'REL_GROUP_TOO_MANY', '[X] 顺序：超限先于组名重复');
  expectReject(await call('POST', '/api/sys-rel-groups', adminTok, { name: dupName, issue_ids: [await mkIssue(), await mkIssue()] }), 409, 'REL_GROUP_NAME_TAKEN', '[X] 顺序：最后才是组名重复');
  await expectNoChange(snap, '[X] 校验顺序');
  assert.strictEqual(gidO > 0, true);
  ok('[X4] 冲突校验顺序（先到先报）：作废 → 已在关联组 → 张数不足 → 超限 → 组名重复；每一步都在组名也重复的情形下先报自己的码，库零变化');

  // 成员超过 20
  const twenty = await mkRoots(20);
  const NAME20 = uniqName('二十组');
  const gid20 = await mkGroup(NAME20, twenty);
  assert.strictEqual((await memberRoots(gid20)).length, 20, '[X] 20 个成员可建');
  const extra = await mkIssue();
  snap = await snapshot();
  expectReject(await call('POST', `/api/sys-rel-groups/${gid20}/members`, adminTok, { issue_ids: [extra] }), 409, 'REL_GROUP_TOO_MANY', '[X] 第 21 个');
  await expectNoChange(snap, '[X] 第 21 个');
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid20}/members/${twenty[0]}`, adminTok), '移出一个', { dissolved: false });
  expectWrite(await call('POST', `/api/sys-rel-groups/${gid20}/members`, adminTok, { issue_ids: [extra] }), '补回一个', { dissolved: false });
  assert.strictEqual((await memberRoots(gid20)).length, 20, '[X] 补回后仍是 20');
  // 同一族的多张点选只算一个成员：19 + 一个族的 3 张 = 20 可以
  const nineteen = await mkRoots(19);
  const fam = await mkIssue();
  const famD = [await mkDerived(fam, 1), await mkDerived(fam, 2), await mkDerived(fam, 3)];
  const gidFam = await mkGroup(uniqName('族计一组'), [...nineteen, ...famD]);
  assert.strictEqual((await memberRoots(gidFam)).length, 20, '[X] 成员数按族根计：19 个单 + 同族 3 张派生单 = 20');
  ok('[X5] 成员超过 20 → 409 REL_GROUP_TOO_MANY（建组 21 个 / 往 20 个的组加第 21 个）；20 个可建；成员数按族根计（同一族的多张派生单只算 1 个）');
  await probeZero('[X]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [T] 成员行指向的单据不存在
// ═══════════════════════════════════════════════════════════════════════════

async function sectionDangling() {
  const [e1, e2, e3] = await mkRoots(3, { liaison: U.A });
  const NAME = uniqName('悬空组');
  const gid = await mkGroup(NAME, [e1, e2, e3]);
  await C.run('DELETE FROM sys_issues WHERE id = ?', [e1]);   // 夹具直接删单据行造悬空成员行
  const dirty = await probe.findRelGroupInvariantViolations(C.all);
  assert.deepStrictEqual(dirty.map(v => [v.invariant, v.group_id, v.group_name, v.effective_roots]), [[2, gid, NAME, 2]], '[T] 探针在脏态下亮红：不变量 2、组编号、组名、有效族根数 2');
  const tlBefore = await C.get('SELECT COUNT(*) AS n FROM sys_issue_timeline WHERE issue_id = ?', [e1]);
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}`, adminTok), '解散含悬空成员的组', { id: gid, name: NAME, dissolved: true });
  assert.deepStrictEqual(await memberRoots(gid), [], '[T] 成员行清零（含指向不存在单据的那行）');
  assert.ok((await groupRow(gid)).dissolved_at, '[T] 解散三列写入');
  assert.deepStrictEqual((await relTimeline(e1)).map(t => t.action_code), ['rel_group_join'], '[T] 不为不存在的单据写 leave（仅剩建组时的 join，单据删除前写入）');
  assert.strictEqual((await C.get('SELECT COUNT(*) AS n FROM sys_issue_timeline WHERE issue_id = ?', [e1])).n, tlBefore.n, '[T] 不存在的单据的时间线条数不增');
  for (const id of [e2, e3]) assert.deepStrictEqual((await relTimeline(id)).map(t => [t.action_code, JSON.parse(t.payload_json).reason]), [['rel_group_join', 'manual'], ['rel_group_leave', 'dissolved']], `[T] 仍存在的 #${id}：join + leave(dissolved)`);
  await probeZero('[T] 解散后');
  ok('[T1] 成员行指向的单据不存在：探针亮红（不变量 2 / 组编号 / 组名 / 有效族根数 2）；该组仍可被解散，成员行清零、解散三列写入、不为不存在的单据写 leave、仍存在的成员各写 leave(dissolved)；解散后探针归零');

  // 全部成员的单据都不存在
  const [f1, f2] = await mkRoots(2, { liaison: U.A });
  const gid2 = await mkGroup(uniqName('全悬空组'), [f1, f2]);
  await C.run('DELETE FROM sys_issues WHERE id IN (?, ?)', [f1, f2]);
  const dirty2 = await probe.findRelGroupInvariantViolations(C.all);
  assert.deepStrictEqual(dirty2.map(v => [v.invariant, v.group_id, v.effective_roots]).sort(), [[2, gid2, 0], [3, gid2, 0]], '[T] 全悬空：不变量 2 与 3 同时亮红，有效族根数 0');
  const tl2 = await C.get('SELECT COUNT(*) AS n FROM sys_issue_timeline WHERE action_code = ? AND issue_id IN (?, ?)', ['rel_group_leave', f1, f2]);
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid2}`, adminTok), '解散全悬空组', { id: gid2, dissolved: true });
  assert.deepStrictEqual(await memberRoots(gid2), [], '[T] 全悬空组也能解散');
  assert.strictEqual((await C.get('SELECT COUNT(*) AS n FROM sys_issue_timeline WHERE action_code = ? AND issue_id IN (?, ?)', ['rel_group_leave', f1, f2])).n, tl2.n, '[T] 一条 leave 都不写');
  await probeZero('[T] 全悬空解散后');
  ok('[T2] 成员单据都不存在时也能解散：探针亮红 {不变量 2、3，有效族根数 0}；解散后成员行清零、不写任何 leave、探针归零');

  // 探针命令行入口（只读打开库文件）：脏态退出码 1 且输出组编号 / 组名 / 有效族根数；干净退出码 0
  const [g1, g2] = await mkRoots(2, { liaison: U.A });
  const NAME_CLI = uniqName('探针命令行组');
  const gidCli = await mkGroup(NAME_CLI, [g1, g2]);
  await C.run('DELETE FROM sys_issues WHERE id = ?', [g1]);
  const lines = [];
  const realLog = console.log;
  console.log = (...a) => { lines.push(a.join(' ')); };
  let codeDirty;
  try { codeDirty = await probe.runCli(['node', 'probe', DB_FILE]); } finally { console.log = realLog; }
  assert.strictEqual(codeDirty, 1, '[T] 命令行入口：脏态退出码 1');
  assert.ok(lines.some(l => l.includes(`组编号 ${gidCli}`) && l.includes(JSON.stringify(NAME_CLI)) && l.includes('有效族根数 1')), `[T] 命令行输出含组编号 / 组名 / 有效族根数，实得 ${JSON.stringify(lines)}`);
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gidCli}`, adminTok), '解散', { dissolved: true });
  const lines2 = [];
  console.log = (...a) => { lines2.push(a.join(' ')); };
  let codeClean;
  try { codeClean = await probe.runCli(['node', 'probe', DB_FILE]); } finally { console.log = realLog; }
  assert.strictEqual(codeClean, 0, `[T] 命令行入口：干净退出码 0，实得输出 ${JSON.stringify(lines2)}`);
  assert.deepStrictEqual(lines2, ['关联组三条不变量：零违反'], '[T] 命令行入口：干净输出');
  assert.strictEqual(await probe.runCli(['node', 'probe']), 2, '[T] 命令行入口：缺参数退出码 2');
  ok('[T3] 探针命令行入口（只读打开库文件）：脏态退出码 1、输出含组编号 / 组名 / 有效族根数；干净退出码 0；缺参数退出码 2');
}

// ═══════════════════════════════════════════════════════════════════════════
// [E] 删单守卫
// ═══════════════════════════════════════════════════════════════════════════

async function sectionDeleteGuard() {
  const NAME = uniqName('删单守卫组');
  const r1 = await mkIssue({ liaison: U.A });
  const r2 = await mkIssue({ liaison: U.A });
  const gid = await mkGroup(NAME, [r1, r2]);
  const audit = async (id) => (await C.get('SELECT COUNT(*) AS n FROM sys_issue_delete_audit WHERE issue_id = ?', [id])).n;
  const snapG = await snapshot();
  const tlCount = async (id) => (await C.get('SELECT COUNT(*) AS n FROM sys_issue_timeline WHERE issue_id = ?', [id])).n;
  const tlBefore = await tlCount(r1);
  const r = await call('DELETE', `/api/sys-issues/${r1}`, adminTok, { reason: '关联组删单守卫验证' });
  const body = expectReject(r, 409, 'SYS_ISSUE_IN_REL_GROUP', '[E] 组内族根删除被拒');
  assert.ok(body.error.includes(`先把本单移出关联组「${NAME}」`), `[E] 提示含「先把本单移出关联组「组名」」，实得 ${body.error}`);
  assert.strictEqual((await C.get('SELECT COUNT(*) AS n FROM sys_issues WHERE id = ?', [r1])).n, 1, '[E] 单据仍在');
  assert.strictEqual(await audit(r1), 0, '[E] 没有产生删除审计');
  assert.strictEqual(await tlCount(r1), tlBefore, '[E] 时间线不变');
  await expectNoChange(snapG, '[E] 成员行不变');
  ok('[E1] 组内族根删除被拒：409 SYS_ISSUE_IN_REL_GROUP、提示含「先把本单移出关联组「组名」」；单据仍在、没有产生删除审计、时间线与成员行不变');

  // 删组内的派生单：成功，成员行不变（派生单不是成员行）
  const d1 = await mkDerived(r2, 1, { liaison: U.A });
  const rd = await call('DELETE', `/api/sys-issues/${d1}`, adminTok, { reason: '删派生单' });
  assert.strictEqual(rd.status, 200, `[E] 删派生单应 200，实得 ${rd.status} ${JSON.stringify(rd.body)}`);
  assert.strictEqual((await C.get('SELECT COUNT(*) AS n FROM sys_issues WHERE id = ?', [d1])).n, 0, '[E] 派生单已删');
  assert.strictEqual(await audit(d1), 1, '[E] 派生单的删除审计 1 行');
  assert.deepStrictEqual(await memberRoots(gid), sorted([r1, r2]), '[E] 成员行不变');
  ok('[E2] 删组内的派生单：200、单据行消失、删除审计 1 行；成员行不变（派生单不是成员行，不受第三道守卫影响）');

  // 移出 + 解散后：族根可删，且没有成员残留
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}`, adminTok), '解散', { dissolved: true });
  const rOk = await call('DELETE', `/api/sys-issues/${r2}`, adminTok, { reason: '解散后删除' });
  assert.strictEqual(rOk.status, 200, `[E] 解散后族根可删，实得 ${rOk.status} ${JSON.stringify(rOk.body)}`);
  assert.strictEqual((await C.get('SELECT COUNT(*) AS n FROM sys_issue_rel_group_members WHERE root_issue_id = ?', [r2])).n, 0, '[E] 删除成功后成员表里没有这张单的行');
  ok('[E3] 解散后同一张族根可删（200），删除成功后成员表按 root_issue_id 残留为 0');
  await probeZero('[E]');
}

// ═══════════════════════════════════════════════════════════════════════════
// [C2] 读侧（本批不做）
// ═══════════════════════════════════════════════════════════════════════════

/** 原始文本版请求（不解析 JSON）：无组基线要比的是响应字节，不是解析后的对象 */
function callRaw(method, p, tok) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: { 'Authorization': 'Bearer ' + tok } }, (r) => {
      let b = '';
      r.on('data', ch => b += ch);
      r.on('end', () => resolve({ status: r.statusCode, text: b }));
    });
    req.on('error', reject);
    req.end();
  });
}
const listCall = (tok, qs) => call('GET', '/api/sys-issues' + (qs ? '?' + qs : ''), tok);
const detailCall = (id, tok) => call('GET', `/api/sys-issues/${id}`, tok);
const listRow = (r, id) => (r.body.items || []).find(x => x.id === id);
// 主单（2026-12-15）：组对象多一个 main_issue_id（主单的族根编号，没有主单为 null），详情成员多 is_main / can_remove 两个键。
const LIST_GROUP_KEYS = ['done', 'id', 'main_issue_id', 'member_count', 'name', 'status_counts', 'systems', 'total'];
const DETAIL_GROUP_KEYS = ['done', 'id', 'main_issue_id', 'member_count', 'members', 'name', 'status_counts', 'total'];
const MEMBER_KEYS_IN_ORDER = ['id', 'derive_root_id', 'derive_seq', 'title', 'system_name', 'status', 'is_main', 'can_remove'];
const CAN_KEYS_IN_ORDER = ['start', 'add', 'remove_current', 'manage'];
/** 夹具：把还没解散的组全部解散并清掉成员行（直接写库，让无组基线可比；解散三列同写以满足表上 CHECK） */
async function fixtureDissolveAllGroups() {
  await C.run(`UPDATE sys_issue_rel_groups SET dissolved_at = datetime('now','localtime'), dissolved_by = 1, dissolved_by_name = '夹具', updated_at = datetime('now','localtime') WHERE dissolved_at IS NULL`);
  await C.run('DELETE FROM sys_issue_rel_group_members');
}
async function expectCan(tok, id, exp, label) {
  const r = await detailCall(id, tok);
  assert.strictEqual(r.status, 200, `${label}：详情应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
  assert.deepStrictEqual(Object.keys(r.body.rel_group_can), CAN_KEYS_IN_ORDER, `${label}：rel_group_can 恰为四个键且顺序固定`);
  assert.deepStrictEqual(r.body.rel_group_can, exp, `${label}：四个能力位`);
  return r.body;
}

async function sectionReadSide() {
  await fixtureDissolveAllGroups();
  await probeZero('[RS] 夹具清场后');

  // ── 造数：三个组共用的单据 ──
  // G1 族：r1(A, 开发中, BMS) + 派生 d1a(已上线, HRD, 对接人 B) / d1b(已拒绝, BMS) / d1c(已作废, XYZ)；r2(B, 已关闭, 系统名空)；r3(A, 之后作废, OLD) + 派生 d3a(开发中, CRM)
  const g2a = await mkIssue({ liaison: U.A, status: '开发中', system: 'BMS' });   // G2 的两个成员先建（单据编号比 G1 小），G1 先建组（组编号比 G2 小）
  const g2b = await mkIssue({ liaison: U.B, status: '开发中', system: 'BMS' });
  const r1 = await mkIssue({ liaison: U.A, status: '开发中', system: 'BMS' });
  const r2 = await mkIssue({ liaison: U.B, status: '已关闭', system: '' });
  const r3 = await mkIssue({ liaison: U.A, status: '开发中', system: 'OLD' });
  const d1a = await mkDerived(r1, 1, { liaison: U.B, status: '已上线', system: 'HRD' });
  const d1b = await mkDerived(r1, 2, { status: '已拒绝', system: 'BMS' });
  const d1c = await mkDerived(r1, 3, { status: '已作废', system: 'XYZ' });
  const d3a = await mkDerived(r3, 1, { status: '开发中', system: 'CRM' });
  const o1 = await mkIssue({ liaison: U.A, status: '开发中', system: 'BMS' });          // 不在任何组的族
  const o1d = await mkDerived(o1, 1, { liaison: U.A, status: '开发中', system: 'BMS' });
  const x1 = await mkIssue({ status: '已拒绝', system: 'BMS' });                         // G3：全是已拒绝
  const x2 = await mkIssue({ status: '已拒绝', system: 'BMS' });

  // ── RS1 无组基线：建组再解散后，列表响应与建组前逐字节相同，且没有 rel_group_id / rel_groups ──
  const raw1 = await callRaw('GET', '/api/sys-issues', adminTok);
  assert.strictEqual(raw1.status, 200, '[RS1] 基线列表应 200');
  const base = JSON.parse(raw1.text);
  assert.deepStrictEqual(Object.keys(base), ['items', 'total'], '[RS1] 无组时顶层键恰为 items、total');
  assert.ok(base.items.length > 0 && base.items.every(it => !('rel_group_id' in it)), '[RS1] 无组时没有任何一行带 rel_group_id');
  assert.ok(!raw1.text.includes('rel_group'), '[RS1] 无组时响应文本里不出现 rel_group');
  const gTmp = await mkGroup(uniqName('基线临时组'), [o1, g2a]);
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gTmp}`, adminTok), '基线：解散临时组', { id: gTmp, dissolved: true });
  const raw2 = await callRaw('GET', '/api/sys-issues', adminTok);
  assert.strictEqual(raw2.text, raw1.text, '[RS1] 建组并解散之后，列表响应与建组前逐字节相同');
  ok(`[RS1] 无组基线：顶层键恰为 items / total、${base.items.length} 行都没有 rel_group_id、响应文本不含 rel_group；建组再解散后响应文本与建组前逐字节相同（${raw2.text.length} 字节）`);

  // 无组时的详情：rel_group 为 null，rel_group_can 仍是四个键
  const dNo = await detailCall(o1, adminTok);
  assert.strictEqual(dNo.status, 200, `[RS2] 无组详情应 200，实得 ${dNo.status} ${JSON.stringify(dNo.body)}`);
  assert.strictEqual(dNo.body.rel_group, null, '[RS2] 不在组里：rel_group 为 null');
  assert.deepStrictEqual(Object.keys(dNo.body.rel_group_can), CAN_KEYS_IN_ORDER, '[RS2] 不在组里：rel_group_can 仍是四个键');
  assert.deepStrictEqual(dNo.body.rel_group_can, { start: true, add: false, remove_current: false, manage: false }, '[RS2] 管理员对不在组里的未作废单：只有 start 为真');
  ok('[RS2] 不在组里的单：详情 rel_group 为 null，rel_group_can 仍恰为 start / add / remove_current / manage 四个键，管理员只有 start 为真');

  // ── 建组：G1 先于 G2 建（组编号 G1 < G2，而 G2 成员的单据编号更小），G3 全是已拒绝 ──
  const NAME1 = uniqName('读侧组甲');
  const gid1 = await mkGroup(NAME1, [r1, r2, r3]);
  const NAME2 = uniqName('读侧组乙');
  const gid2 = await mkGroup(NAME2, [g2a, g2b]);
  const NAME3 = uniqName('读侧组丙');
  const gid3 = await mkGroup(NAME3, [x1, x2]);
  await setStatus(r3, '已作废');   // 建组之后让族根 r3 作废（建组时作废单会被拒）
  assert.ok(gid1 < gid2 && gid2 < gid3, '[RS3] 组编号 G1 < G2 < G3');
  assert.ok(g2a < r1, '[RS3] G2 成员的单据编号比 G1 小（用来证明 rel_groups 按组编号而不是按单据编号排）');

  // ── RS3 列表：rel_groups 七个键、按组编号升序；整族的每一行（含派生单）带对的 rel_group_id，组外行没有这个键 ──
  const L = await listCall(adminTok);
  assert.strictEqual(L.status, 200, `[RS3] 列表应 200，实得 ${L.status}`);
  assert.deepStrictEqual(Object.keys(L.body), ['items', 'total', 'rel_groups'], '[RS3] 有组时顶层键恰为 items、total、rel_groups');
  assert.deepStrictEqual(L.body.rel_groups.map(g => g.id), [gid1, gid2, gid3], '[RS3] rel_groups 按组编号升序、只含当前结果里出现过的组');
  for (const g of L.body.rel_groups) assert.deepStrictEqual(Object.keys(g).sort(), LIST_GROUP_KEYS, `[RS3] 组 #${g.id} 恰八个键`);
  const expectGroupOf = new Map([[r1, gid1], [d1a, gid1], [d1b, gid1], [r2, gid1], [d3a, gid1], [g2a, gid2], [g2b, gid2], [x1, gid3], [x2, gid3]]);
  for (const [iid, gid] of expectGroupOf) {
    const row = listRow(L, iid);
    assert.ok(row, `[RS3] 列表里应有 #${iid}`);
    assert.strictEqual(row.rel_group_id, gid, `[RS3] #${iid} 的 rel_group_id 应为 ${gid}`);
  }
  for (const iid of [o1, o1d]) assert.ok(listRow(L, iid) && !('rel_group_id' in listRow(L, iid)), `[RS3] 组外 #${iid} 没有 rel_group_id 这个键`);
  for (const iid of [r3, d1c]) assert.strictEqual(listRow(L, iid), undefined, `[RS3] 作废单 #${iid} 默认不在列表里`);
  const withKey = L.body.items.filter(it => 'rel_group_id' in it).map(it => it.id).sort((a, b) => a - b);
  assert.deepStrictEqual(withKey, sorted([...expectGroupOf.keys()]), '[RS3] 带 rel_group_id 的行恰是上面九张，没有多的');
  assert.ok(L.body.items.every(it => it.rel_group_id !== null), '[RS3] 不出现 rel_group_id: null');
  ok('[RS3] 有组时：顶层键恰为 items / total / rel_groups；rel_groups 按组编号升序（G2 成员单据编号更小也不影响）、每项恰八个键；整族（含派生单）每行 rel_group_id 正确，组外行没有这个键（不是 null）');

  // ── RS4 进度口径：G1 含 开发中 / 已关闭 / 已上线 / 已拒绝 / 已作废（族根与派生单都有）；G3 全是已拒绝 → total 为 0 ──
  const s1 = L.body.rel_groups.find(g => g.id === gid1);
  assert.strictEqual(s1.name, NAME1, '[RS4] G1 名称');
  assert.strictEqual(s1.member_count, 5, '[RS4] G1 member_count：r1 d1a d1b r2 d3a（作废的 r3、d1c 不计）');
  assert.strictEqual(s1.total, 4, '[RS4] G1 total：member_count 去掉已拒绝的 d1b');
  assert.strictEqual(s1.done, 2, '[RS4] G1 done：已上线 d1a + 已关闭 r2');
  assert.deepStrictEqual(Object.keys(s1.status_counts), ['开发中', '已关闭', '已上线', '已拒绝'], '[RS4] G1 status_counts 键序：按单据编号升序里首次出现的先后');
  assert.deepStrictEqual(s1.status_counts, { 开发中: 2, 已关闭: 1, 已上线: 1, 已拒绝: 1 }, '[RS4] G1 status_counts 只列张数大于 0 的状态，不含已作废');
  assert.deepStrictEqual(s1.systems, ['BMS', 'HRD', 'CRM'], '[RS4] G1 systems：未作废单的系统名去重、去空值、按首次出现（r2 的空系统名去掉；作废单的 XYZ / OLD 不计）');
  const s3 = L.body.rel_groups.find(g => g.id === gid3);
  assert.deepStrictEqual([s3.member_count, s3.total, s3.done, s3.status_counts, s3.systems], [2, 0, 0, { 已拒绝: 2 }, ['BMS']], '[RS4] G3 全是已拒绝：total 0、done 0');
  const s2 = L.body.rel_groups.find(g => g.id === gid2);
  assert.deepStrictEqual([s2.member_count, s2.total, s2.done, s2.status_counts, s2.systems], [2, 2, 0, { 开发中: 2 }, ['BMS']], '[RS4] G2');
  ok('[RS4] 进度口径：G1（开发中 / 已关闭 / 已上线 / 已拒绝 / 已作废）member_count 5 / total 4 / done 2、status_counts 键序与计数、systems 去重去空去作废；G3 全已拒绝 → member_count 2 / total 0 / done 0；三个数都不含已作废的单');

  // ── RS5 只看得到自己单的账号：行只有自己看得到的，组数字按整组算 ──
  const LA = await listCall(toks[U.A]);
  assert.strictEqual(LA.status, 200, '[RS5] 对接人 A 列表应 200');
  const idsA = LA.body.items.map(it => it.id);
  assert.ok(idsA.includes(r1) && idsA.includes(g2a), '[RS5] A 看得到自己名下的 r1、g2a');
  for (const hidden of [d1a, d1b, r2, d3a, g2b, x1, x2]) assert.ok(!idsA.includes(hidden), `[RS5] A 看不到 #${hidden}`);
  assert.strictEqual(listRow(LA, r1).rel_group_id, gid1, '[RS5] A 的行带 rel_group_id');
  assert.deepStrictEqual(LA.body.rel_groups.map(g => g.id), [gid1, gid2], '[RS5] A 的 rel_groups 只含 A 看得到成员的组（G3 不出现）');
  assert.deepStrictEqual(LA.body.rel_groups, L.body.rel_groups.filter(g => g.id !== gid3), '[RS5] A 拿到的组数字与管理员一致（按整组算，不按 A 看得到的行算）');
  assert.strictEqual(LA.body.rel_groups[0].member_count, 5, '[RS5] A 看到的 G1 member_count 仍是 5（A 自己只看得到 r1 一张）');
  ok('[RS5] 只看得到自己单的对接人 A：行只有自己名下的（看不到 d1a / r2 / g2b / G3 的单）；rel_groups 含 G1、G2（G3 不出现），数字与管理员看到的逐项相同（整组口径）');

  // ── RS6 筛选只留下部分成员：组数字仍是整组 ──
  const LF = await listCall(adminTok, `status=${encodeURIComponent('已关闭')}`);
  assert.deepStrictEqual(LF.body.items.filter(it => 'rel_group_id' in it).map(it => it.id), [r2], '[RS6] 按已关闭筛选后，带组编号的行只有 r2');
  assert.deepStrictEqual(LF.body.rel_groups, [L.body.rel_groups.find(g => g.id === gid1)], '[RS6] 筛选后 rel_groups 只含 G1，数字是整组的');
  const LS = await listCall(adminTok, `system=${encodeURIComponent('HRD')}`);
  assert.deepStrictEqual(LS.body.items.map(it => it.id), [d1a], '[RS6] 按系统 HRD 筛选只剩 d1a');
  assert.deepStrictEqual(LS.body.rel_groups.map(g => [g.id, g.member_count]), [[gid1, 5]], '[RS6] 派生单 d1a 的行归 G1，数字仍是整组');
  const LN = await listCall(adminTok, `system=${encodeURIComponent('不存在的系统')}`);
  assert.deepStrictEqual(Object.keys(LN.body), ['items', 'total'], '[RS6] 筛选结果为空时不带 rel_groups');
  ok('[RS6] 筛选只剩部分成员（按状态 / 按系统）：行只剩筛出来的，rel_groups 里该组数字仍是整组；筛选结果里没有任何组的单时不带 rel_groups');

  // ── RS7 详情：rel_group 七个键、members 六个键且不含作废、顺序固定 ──
  const D = await detailCall(r1, adminTok);
  assert.strictEqual(D.status, 200, `[RS7] 详情应 200，实得 ${D.status} ${JSON.stringify(D.body)}`);
  const rg = D.body.rel_group;
  assert.deepStrictEqual(Object.keys(rg).sort(), DETAIL_GROUP_KEYS, '[RS7] rel_group 恰八个键');
  assert.strictEqual(rg.main_issue_id, null, '[RS7] 建组时没指明主单：main_issue_id 为 null');
  assert.deepStrictEqual([rg.id, rg.name, rg.member_count, rg.total, rg.done], [gid1, NAME1, 5, 4, 2], '[RS7] 详情里的组数字与列表同口径');
  assert.deepStrictEqual(rg.status_counts, s1.status_counts, '[RS7] status_counts 与列表一致');
  assert.deepStrictEqual(rg.members.map(m => m.id), [r1, d1a, d1b, r2, d3a], '[RS7] members：按族根编号升序，族内族根在前、其余按 derive_seq 升序；不含已作废的 r3、d1c');
  for (const m of rg.members) assert.deepStrictEqual(Object.keys(m), MEMBER_KEYS_IN_ORDER, `[RS7] members #${m.id} 恰八个键且顺序固定`);
  assert.deepStrictEqual(rg.members[0], { id: r1, derive_root_id: null, derive_seq: null, title: (await C.get('SELECT title FROM sys_issues WHERE id = ?', [r1])).title, system_name: 'BMS', status: '开发中', is_main: false, can_remove: true }, '[RS7] 族根成员的取值（管理员看：都能移出；没有主单）');
  assert.deepStrictEqual(rg.members[1], { id: d1a, derive_root_id: r1, derive_seq: 1, title: `派生单 ${r1}_1`, system_name: 'HRD', status: '已上线', is_main: false, can_remove: true }, '[RS7] 派生单成员的取值');
  const Dd = await detailCall(d1b, adminTok);
  assert.deepStrictEqual(Dd.body.rel_group, rg, '[RS7] 打开组内的派生单：rel_group 与打开族根时相同');
  ok('[RS7] 详情：rel_group 恰八个键（没指明主单时 main_issue_id 为 null）、数字与列表同口径；members 恰八个键且顺序固定、不含已作废单、顺序为族根编号升序（族内族根在前再按 derive_seq）；打开组内派生单时 rel_group 与打开族根相同');

  // ── RS8 能力位 ──
  await expectCan(adminTok, r1, { start: false, add: true, remove_current: true, manage: true }, '[RS8] 管理员·组内单');
  await expectCan(adminTok, o1, { start: true, add: false, remove_current: false, manage: false }, '[RS8] 管理员·组外单');
  await expectCan(toks[U.A], r1, { start: false, add: true, remove_current: true, manage: true }, '[RS8] 绑定对接人 A·自己名下的组内族根');
  await expectCan(toks[U.A], o1, { start: true, add: false, remove_current: false, manage: false }, '[RS8] 绑定对接人 A·自己名下的组外单');
  await expectCan(toks[U.A], o1d, { start: true, add: false, remove_current: false, manage: false }, '[RS8] 绑定对接人 A·组外派生单（按族根判）');
  // d1a 的绑定对接人是 B，但族根 r1 绑的是 A：对这张单没有操作权（按族根判），对组有管理权（B 有未作废的 r2）
  await expectCan(toks[U.B], d1a, { start: false, add: true, remove_current: false, manage: true }, '[RS8] B 打开组内派生单 d1a（自己绑的是派生单，族根绑的是 A）');
  ok('[RS8a] 能力位（有资格的人）：管理员组内 {start 假 / add、remove_current、manage 真}、组外 {start 真，其余假}；绑定对接人 A 对自己名下的组内 / 组外单同理；操作权按族根判（B 绑的是派生单 d1a：remove_current 假，但组里有他名下的未作废 r2：add、manage 真）');

  // 资格已撤销的绑定对接人：能打开详情（读门只看绑定），四个位全假
  const [rvA, rvB] = await mkRoots(2, { liaison: U.REVOKED, status: '开发中' });
  const gidRv = await mkGroup(uniqName('读侧撤销组'), [rvA, rvB]);
  await expectCan(toks[U.REVOKED], rvA, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 资格已撤销者·组内单');
  const rvFree = await mkIssue({ liaison: U.REVOKED, status: '开发中' });
  await expectCan(toks[U.REVOKED], rvFree, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 资格已撤销者·组外单');
  // 能看到详情但不是对接人（被指派的开发）：四个位全假
  const asg = await mkIssue({ liaison: U.B, status: '开发中' });
  await C.run('UPDATE sys_issues SET assigned_to = ? WHERE id = ?', [U.NOBODY, asg]);
  const gidAs = await mkGroup(uniqName('读侧被指派组'), [asg, await mkIssue({ liaison: U.B, status: '开发中' })]);
  await expectCan(toks[U.NOBODY], asg, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 被指派的开发（不是对接人）·组内单');
  const asgFree = await mkIssue({ liaison: U.B, status: '开发中' });
  await C.run('UPDATE sys_issues SET assigned_to = ? WHERE id = ?', [U.NOBODY, asgFree]);
  await expectCan(toks[U.NOBODY], asgFree, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 被指派的开发·组外单');
  ok('[RS8b] 能力位（没有资格的人）：资格已撤销的绑定对接人（读门只看绑定，能打开）与被指派的开发（不是对接人）对组内、组外的单四个位全假');

  // start：本单或族根已作废时为假（管理员也一样）
  const voidFree = await mkIssue({ liaison: U.A, status: '已作废' });
  await expectCan(adminTok, voidFree, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 管理员·组外且本单已作废');
  const rootVoid = await mkIssue({ liaison: U.A, status: '已作废' });
  const childOfVoid = await mkDerived(rootVoid, 1, { liaison: U.A, status: '开发中' });
  await expectCan(adminTok, childOfVoid, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 管理员·组外且族根已作废');
  await expectCan(toks[U.A], childOfVoid, { start: false, add: false, remove_current: false, manage: false }, '[RS8] 对接人 A（有操作权）·组外且族根已作废');
  ok('[RS8c] start：本单已作废、或本单未作废但族根已作废，管理员与有操作权的对接人都是假');

  // ── RS9 2.2b：已作废单的绑定对接人（普通成员）打不打得开详情 ──
  const vOwn = await detailCall(r3, toks[U.A]);
  assert.strictEqual(vOwn.status, 403, `[RS9] 绑定对接人打开自己名下已作废单：状态码应为 403，实得 ${vOwn.status} ${JSON.stringify(vOwn.body)}`);
  assert.strictEqual(vOwn.body.code, 'SYS_ISSUE_VOIDED', '[RS9] 错误码 SYS_ISSUE_VOIDED');
  assert.ok(!('rel_group' in vOwn.body) && !('rel_group_can' in vOwn.body), '[RS9] 被拒的响应不带 rel_group / rel_group_can');
  const vAdmin = await detailCall(r3, adminTok);
  assert.strictEqual(vAdmin.status, 200, '[RS9] 对照：管理员打得开');
  assert.deepStrictEqual(vAdmin.body.rel_group.members.map(m => m.id), [r1, d1a, d1b, r2, d3a], '[RS9] 打开作废的组内单：rel_group 照给，members 里没有它自己');
  assert.deepStrictEqual(vAdmin.body.rel_group_can, { start: false, add: true, remove_current: true, manage: true }, '[RS9] 打开作废的组内单：能力位照算');
  const vCC = await detailCall(r3, toks[U.CC]);
  assert.strictEqual(vCC.status, 200, '[RS9] 对照：受理人（13）打得开作废单');
  ok('[RS9] 2.2b 已作废单的绑定对接人（普通成员，非管理员非受理人）打开自己名下的作废单详情：403 SYS_ISSUE_VOIDED（读门的作废例外只放行管理员与受理人，被拒响应不带 rel_group）；管理员与受理人打得开，rel_group 照给（members 不含该单）、能力位照算');

  // ── RS10 读门拒绝的账号仍是 403，响应里没有 rel_group ──
  const no = await detailCall(r1, toks[U.NOBODY]);
  assert.strictEqual(no.status, 403, `[RS10] 无关账号：403，实得 ${no.status}`);
  assert.strictEqual(no.body.code, 'NOT_AUTHORIZED_TO_VIEW', '[RS10] 错误码不变');
  assert.ok(!('rel_group' in no.body) && !('rel_group_can' in no.body), '[RS10] 被拒响应没有 rel_group / rel_group_can');
  ok('[RS10] 读门拒绝的账号（与这张单无关）：403 NOT_AUTHORIZED_TO_VIEW，响应里没有 rel_group / rel_group_can');

  // ── RS11 派生单自动入组、删派生单后数字回退 ──
  const before = (await listCall(adminTok)).body.rel_groups.find(g => g.id === gid1);
  const dn = await mkDerived(r1, 4, { status: '开发中', system: 'BMS' });
  const LN2 = await listCall(adminTok);
  assert.strictEqual(listRow(LN2, dn).rel_group_id, gid1, '[RS11] 新派生单的列表行带 rel_group_id');
  const afterG = LN2.body.rel_groups.find(g => g.id === gid1);
  assert.strictEqual(afterG.member_count, before.member_count + 1, '[RS11] member_count +1');
  assert.strictEqual(afterG.total, before.total + 1, '[RS11] total +1');
  assert.strictEqual(afterG.status_counts['开发中'], before.status_counts['开发中'] + 1, '[RS11] 开发中 +1');
  const Dn = await detailCall(dn, adminTok);
  assert.strictEqual(Dn.body.rel_group.id, gid1, '[RS11] 新派生单的详情在同一个组里');
  assert.strictEqual(Dn.body.rel_group.members.length, before.member_count + 1, '[RS11] 详情 members 多一张');
  assert.deepStrictEqual(Dn.body.rel_group.members.map(m => m.id), [r1, d1a, d1b, dn, r2, d3a], '[RS11] 新派生单（r1 族 seq 4）排在 r1 族末尾、r2 之前');
  const del = await call('DELETE', `/api/sys-issues/${dn}`, adminTok, { reason: '读侧验证：删组内派生单' });
  assert.strictEqual(del.status, 200, `[RS11] 删派生单应 200，实得 ${del.status} ${JSON.stringify(del.body)}`);
  const back = (await listCall(adminTok)).body.rel_groups.find(g => g.id === gid1);
  assert.deepStrictEqual(back, before, '[RS11] 删掉后该组汇总回到原样');
  ok('[RS11] 组建好之后新派生出的单自动在组里：列表行带 rel_group_id、member_count / total / 开发中张数各 +1、详情 members 多一张；删掉这张派生单后汇总与加入前逐项相同');

  // ── RS12 全部成员作废：组仍返回、数字为 0、members 为空 ──
  const [v1, v2] = await mkRoots(2, { liaison: U.A, status: '开发中', system: 'ZZVOID' });
  const gidV = await mkGroup(uniqName('读侧全作废组'), [v1, v2]);
  await setStatus(v1, '已作废');
  await setStatus(v2, '已作废');
  const Dv = await detailCall(v1, adminTok);
  assert.strictEqual(Dv.status, 200, '[RS12] 管理员能打开');
  assert.deepStrictEqual(Dv.body.rel_group, { id: gidV, name: (await groupRow(gidV)).name, member_count: 0, total: 0, done: 0, status_counts: {}, members: [], main_issue_id: null }, '[RS12] 全作废：组对象照给，数字为 0，members 为空');
  assert.deepStrictEqual(Dv.body.rel_group_can, { start: false, add: true, remove_current: true, manage: true }, '[RS12] 能力位照算（管理员）');
  const LV = await listCall(adminTok, 'system=ZZVOID');
  assert.deepStrictEqual(Object.keys(LV.body), ['items', 'total'], '[RS12] 默认不含作废单，结果里没有组的行就不带 rel_groups');
  const LVi = await listCall(adminTok, 'system=ZZVOID&include_voided=1');
  assert.deepStrictEqual(LVi.body.items.map(it => [it.id, it.rel_group_id]).sort((a, b) => a[0] - b[0]), [[v1, gidV], [v2, gidV]], '[RS12] include_voided=1 时作废的成员行带 rel_group_id');
  assert.deepStrictEqual(LVi.body.rel_groups, [{ id: gidV, name: (await groupRow(gidV)).name, member_count: 0, total: 0, done: 0, status_counts: {}, systems: [], main_issue_id: null }], '[RS12] 列表里该组数字为 0、systems 为空数组');
  ok('[RS12] 组内全部成员作废：详情 rel_group 照给（数字 0、status_counts 空对象、members 空数组）、能力位照算；列表默认不含作废行时不带 rel_groups，include_voided=1 时行带 rel_group_id、组数字为 0、systems 为空数组');

  // ── RS13 成员行指向的单据不存在：统计里不算，不报错 ──
  const [dg1, dg2, dg3] = await mkRoots(3, { liaison: U.A, status: '开发中', system: 'ZZDANGLE' });
  const gidD = await mkGroup(uniqName('读侧悬空组'), [dg1, dg2, dg3]);
  await C.run('DELETE FROM sys_issues WHERE id = ?', [dg3]);   // 夹具直接删单据行，成员行悬空
  const LD = await listCall(adminTok, 'system=ZZDANGLE');
  assert.strictEqual(LD.status, 200, '[RS13] 列表不报错');
  assert.deepStrictEqual(LD.body.rel_groups.map(g => [g.id, g.member_count, g.total]), [[gidD, 2, 2]], '[RS13] 列表统计不含已不存在的单据');
  const DD = await detailCall(dg1, adminTok);
  assert.strictEqual(DD.status, 200, '[RS13] 详情不报错');
  assert.deepStrictEqual(DD.body.rel_group.members.map(m => m.id), [dg1, dg2], '[RS13] 详情 members 不含已不存在的单据');
  assert.strictEqual(DD.body.rel_group.member_count, 2, '[RS13] 详情 member_count 不含已不存在的单据');
  ok('[RS13] 成员行指向的单据不存在（夹具直接删单据行）：列表与详情的统计都不含它，列表 / 详情都 200 不报错');

  // ── RS14 完成数的状态集：只有已上线、已关闭算完成；「线上异常」是主流程里的未完成状态（transitions.js 主流程列表里在已上线与已关闭之间）──
  const SYS_DONE = 'ZZDONE';
  const fOnline = await mkIssue({ liaison: U.A, status: '线上异常', system: SYS_DONE });
  const fUp = await mkIssue({ liaison: U.A, status: '已上线', system: SYS_DONE });
  const fClosed = await mkIssue({ liaison: U.A, status: '已关闭', system: SYS_DONE });
  const fDoing = await mkIssue({ liaison: U.A, status: '开发中', system: SYS_DONE });
  const gidDone = await mkGroup(uniqName('读侧完成数组'), [fOnline, fUp, fClosed, fDoing]);
  const LDone = await listCall(adminTok, `system=${SYS_DONE}`);
  assert.strictEqual(LDone.status, 200, '[RS14] 列表应 200');
  assert.deepStrictEqual(LDone.body.rel_groups.map(g => g.id), [gidDone], '[RS14] 只命中这一个组');
  const sDone = LDone.body.rel_groups[0];
  assert.strictEqual(sDone.member_count, 4, '[RS14] 列表 member_count 为 4');
  assert.strictEqual(sDone.total, 4, '[RS14] 列表 total 为 4（没有已拒绝）');
  assert.strictEqual(sDone.done, 2, '[RS14] 列表 done 恰为 2：只有已上线、已关闭算完成，线上异常与开发中不算');
  assert.strictEqual(sDone.status_counts['线上异常'], 1, '[RS14] 列表 status_counts 里线上异常为 1');
  assert.deepStrictEqual(sDone.status_counts, { 线上异常: 1, 已上线: 1, 已关闭: 1, 开发中: 1 }, '[RS14] 列表 status_counts 全量');
  for (const iid of [fOnline, fDoing]) {
    const Dx = await detailCall(iid, adminTok);
    assert.strictEqual(Dx.status, 200, `[RS14] 详情 #${iid} 应 200，实得 ${Dx.status} ${JSON.stringify(Dx.body)}`);
    assert.strictEqual(Dx.body.rel_group.done, 2, `[RS14] 详情 #${iid} 的 rel_group.done 恰为 2`);
    assert.strictEqual(Dx.body.rel_group.total, 4, `[RS14] 详情 #${iid} 的 rel_group.total 为 4`);
    assert.strictEqual(Dx.body.rel_group.status_counts['线上异常'], 1, `[RS14] 详情 #${iid} 的 status_counts 里线上异常为 1`);
  }
  ok('[RS14] 完成数的状态集：组里有 线上异常 / 已上线 / 已关闭 / 开发中 各一张，列表与详情（打开线上异常那张与开发中那张）的 done 恰为 2、total 为 4、status_counts 里线上异常为 1（线上异常不算完成）');

  // ── RS15 库里有未解散的组、但筛选结果里没有组成员：响应全文与建组前逐字节相同 ──
  const uSel = await mkIssue({ liaison: U.A, status: '开发中', system: 'ZZSEL' });   // 筛选命中的单，不在任何组
  const uSel2 = await mkIssue({ liaison: U.B, status: '开发中', system: 'ZZSEL' });
  const qsSel = 'system=ZZSEL';
  const rawSel1 = await callRaw('GET', `/api/sys-issues?${qsSel}`, adminTok);
  assert.strictEqual(rawSel1.status, 200, '[RS15] 建组前带筛选的列表应 200');
  assert.deepStrictEqual(JSON.parse(rawSel1.text).items.map(it => it.id).sort((a, b) => a - b), [uSel, uSel2], '[RS15] 筛选结果恰是这两张未入组的单');
  const gOut1 = await mkIssue({ liaison: U.A, status: '开发中', system: 'ZZOUT' });   // 成员都不在筛选结果里
  const gOut2 = await mkIssue({ liaison: U.A, status: '开发中', system: 'ZZOUT' });
  const gidOut = await mkGroup(uniqName('读侧筛选之外组'), [gOut1, gOut2]);
  const rawAll = JSON.parse((await callRaw('GET', '/api/sys-issues', adminTok)).text);
  assert.ok(Array.isArray(rawAll.rel_groups) && rawAll.rel_groups.some(g => g.id === gidOut), '[RS15] 前提：不带筛选时库里这个未解散的组确实出现在 rel_groups 里');
  const rawSel2 = await callRaw('GET', `/api/sys-issues?${qsSel}`, adminTok);
  assert.strictEqual(rawSel2.text, rawSel1.text, '[RS15] 带筛选的响应全文与建组前逐字节相同');
  const parsedSel = JSON.parse(rawSel2.text);
  assert.deepStrictEqual(Object.keys(parsedSel), ['items', 'total'], '[RS15] 顶层键恰为 items、total（没有 rel_groups）');
  assert.ok(parsedSel.items.every(it => !('rel_group_id' in it)), '[RS15] 行上没有 rel_group_id');
  ok(`[RS15] 库里有未解散的组、筛选结果（按系统 ZZSEL）里没有组成员：响应全文与建组前逐字节相同（${rawSel2.text.length} 字节）、顶层键恰为 items / total、行上没有 rel_group_id；前提核过（不带筛选时该组在 rel_groups 里）`);

  // 清场：解散本节建的组，探针归零
  for (const g of [gid1, gid2, gid3, gidRv, gidAs, gidV, gidD, gidDone, gidOut]) expectWrite(await call('DELETE', `/api/sys-rel-groups/${g}`, adminTok), `[RS] 解散 #${g}`, { id: g, dissolved: true });
  await probeZero('[RS] 本节结束后');
}

// ═══════════════════════════════════════════════════════════════════════════
// [M] 主单（2026-12-15 用户定）：建组时从哪张单发起，哪张单（按族根）就是主单；移出主单 = 整组解散；移出别的单组还在。
// ═══════════════════════════════════════════════════════════════════════════

async function sectionMain() {
  const tl = async (id) => (await relTimeline(id)).map(t => [t.action_code, t.summary, JSON.parse(t.payload_json).reason]);

  // ── M1 建组带 main_issue_id（传的是派生单）：库里记族根；详情与列表带出 ──
  const m = await mkIssue({ liaison: U.A });
  const md = await mkDerived(m, 1, { liaison: U.A });
  const [x, y] = await mkRoots(2, { liaison: U.B });
  const NAME = uniqName('主单组');
  const rNew = await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME, issue_ids: [md, x, y], main_issue_id: md });
  const gid = expectWrite(rNew, '[M1] 带主单建组', { name: NAME, dissolved: false }).id;
  assert.strictEqual((await groupRow(gid)).main_root_issue_id, m, '[M1] 库里主单记的是族根编号（传入的是派生单）');
  const D = await detailCall(x, adminTok);
  assert.strictEqual(D.body.rel_group.main_issue_id, m, '[M1] 详情 rel_group.main_issue_id 是主单族根');
  assert.deepStrictEqual(D.body.rel_group.members.map(mm => [mm.id, mm.is_main, mm.can_remove]),
    [[m, true, true], [md, true, true], [x, false, true], [y, false, true]], '[M1] 成员 is_main：主单一族为真，其余为假；管理员都能移出');
  const L = await listCall(adminTok, '');
  assert.strictEqual(L.body.rel_groups.find(g => g.id === gid).main_issue_id, m, '[M1] 列表 rel_groups 里该组的 main_issue_id');
  ok('[M1] 建组带 main_issue_id（传派生单）：库里记族根；详情 rel_group.main_issue_id、成员 is_main、列表 rel_groups 的 main_issue_id 都对');

  // ── M2 main_issue_id 形态不对：400，不落任何行 ──
  const [p, q] = await mkRoots(2);
  for (const [bad, why] of [[999999, '不在 issue_ids 里'], ['1', '不是数字'], [0, '不是正整数'], [x, '是别的单（不在本次 issue_ids 里）']]) {
    const before = await snapshot();
    const rb = await call('POST', '/api/sys-rel-groups', adminTok, { name: uniqName('主单形态'), issue_ids: [p, q], main_issue_id: bad });
    expectReject(rb, 400, 'REL_GROUP_MAIN_INVALID', `[M2] main_issue_id ${why}`);
    await expectNoChange(before, `[M2] main_issue_id ${why}`);
  }
  ok('[M2] main_issue_id 不在 issue_ids 里 / 不是数字 / 不是正整数：400 REL_GROUP_MAIN_INVALID，不落任何行');

  // ── M3 各人看到的「能不能移出」与移出端点同判据 ──
  const DB = await detailCall(x, toks[U.B]);
  assert.deepStrictEqual(DB.body.rel_group.members.map(mm => [mm.id, mm.can_remove]), [[m, false], [md, false], [x, true], [y, true]], '[M3] 对接人乙：只能移出自己绑定的 x、y，不能移出主单');
  assert.strictEqual(DB.body.rel_group_can.remove_current, true, '[M3] 对接人乙打开 x：能把本单移出');
  const DA = await detailCall(m, toks[U.A]);
  assert.deepStrictEqual(DA.body.rel_group.members.map(mm => [mm.id, mm.can_remove]), [[m, true], [md, true], [x, false], [y, false]], '[M3] 对接人甲：能移出主单（对它有操作权，也有组的管理权），不能移出 x、y');
  {
    const before = await snapshot();
    expectReject(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${m}`, toks[U.B]), 403, 'REL_GROUP_NOT_AUTHORIZED', '[M3] 对接人乙移出主单');
    await expectNoChange(before, '[M3] 对接人乙移出主单');
  }
  ok('[M3] 详情 can_remove 与移出端点同判据：对接人乙只能移出自己的单、移出主单被拒 403；对接人甲能移出主单');

  // ── M4 移出非主单：组还在，主单不变 ──
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${y}`, toks[U.B]), '[M4] 对接人乙移出 y', { id: gid, name: NAME, dissolved: false });
  assert.deepStrictEqual(await memberRoots(gid), sorted([m, x]), '[M4] 组里还剩主单与 x');
  assert.strictEqual((await groupRow(gid)).main_root_issue_id, m, '[M4] 主单不变');
  ok('[M4] 移出非主单：dissolved:false，组还在、主单不变');

  // ── M5 主单作废后：它的对接人没有组的管理权，移出主单被拒（否则等于无解散权的人解散了整组）；作废本身不解散 ──
  await setStatus(m, '已作废');
  assert.strictEqual((await groupRow(gid)).dissolved_at, null, '[M5] 主单作废不触发解散');
  {
    const before = await snapshot();
    expectReject(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${m}`, toks[U.A]), 403, 'REL_GROUP_NOT_AUTHORIZED', '[M5] 对接人甲移出已作废的主单');
    await expectNoChange(before, '[M5] 对接人甲移出已作废的主单');
  }
  await setStatus(m, '待受理');
  ok('[M5] 主单作废：组不解散；主单对接人失去组的管理权后移出主单 403、不落任何行');

  // ── M6 管理员移出主单（传派生单编号也算主单）：整组解散，时间线原因 ──
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid}/members/${md}`, adminTok), '[M6] 管理员移出主单', { id: gid, name: NAME, dissolved: true });
  assert.deepStrictEqual(await memberRoots(gid), [], '[M6] 成员行清零');
  const g6 = await groupRow(gid);
  assert.ok(g6.dissolved_at, '[M6] 解散三列写入');
  assert.strictEqual(g6.main_root_issue_id, m, '[M6] 解散后主单列留作记录');
  assert.deepStrictEqual((await tl(m)).slice(-1), [['rel_group_leave', `移出关联组「${NAME}」`, 'manual']], '[M6] 主单：leave(manual)');
  assert.deepStrictEqual((await tl(x)).slice(-1), [['rel_group_leave', `关联组「${NAME}」已解散`, 'main_removed']], '[M6] 其余成员：leave(main_removed)');
  assert.strictEqual((await detailCall(x, adminTok)).body.rel_group, null, '[M6] 解散后详情 rel_group 为 null');
  ok('[M6] 管理员移出主单（传的是主单的派生单）：dissolved:true、成员清零、解散三列写入；主单时间线 leave(manual)、其余成员 leave(main_removed)');

  // ── M7 三个成员的组，主单对接人自己移出主单：整组解散（区别于「只剩 1 个才自动解散」）──
  const m2 = await mkIssue({ liaison: U.A });
  const [x2, y2] = await mkRoots(2, { liaison: U.B });
  const NAME2 = uniqName('主单组');
  const gid2 = expectWrite(await call('POST', '/api/sys-rel-groups', adminTok, { name: NAME2, issue_ids: [m2, x2, y2], main_issue_id: m2 }), '[M7] 建组', { name: NAME2, dissolved: false }).id;
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid2}/members/${m2}`, toks[U.A]), '[M7] 对接人甲移出主单', { id: gid2, name: NAME2, dissolved: true });
  assert.deepStrictEqual(await memberRoots(gid2), [], '[M7] 三个成员全部清掉');
  assert.deepStrictEqual([(await tl(x2)).slice(-1)[0][2], (await tl(y2)).slice(-1)[0][2]], ['main_removed', 'main_removed'], '[M7] 另两张的时间线原因');
  ok('[M7] 三个成员的组里主单对接人移出主单：整组解散，另两张时间线原因 main_removed');

  // ── M8 不带 main_issue_id 建的组：没有主单，移出任何一张都不触发整组解散 ──
  const [n1, n2, n3] = await mkRoots(3);
  const gid3 = await mkGroup(uniqName('无主单组'), [n1, n2, n3]);
  assert.strictEqual((await groupRow(gid3)).main_root_issue_id, null, '[M8] 没指明主单：库里为 NULL');
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid3}/members/${n1}`, adminTok), '[M8] 移出 n1', { id: gid3, dissolved: false });
  expectWrite(await call('DELETE', `/api/sys-rel-groups/${gid3}`, adminTok), '[M8] 清场', { id: gid3, dissolved: true });
  ok('[M8] 不带 main_issue_id 建的组：主单列为 NULL，移出一张后组还在（行为同改前）');
  await probeZero('[M] 本节结束后');
}

// ───────────────────────── 入口 ─────────────────────────

const SECTIONS = [sectionSchema, sectionReadiness, sectionPaths, sectionAutoDissolve, sectionDerive, sectionVoid,
  sectionPermissions, sectionUniform403, sectionForm, sectionConflicts, sectionDangling, sectionDeleteGuard, sectionReadSide, sectionMain];

function cleanupTmp() {
  for (const f of fs.readdirSync(TMP_DIR)) fs.unlinkSync(path.join(TMP_DIR, f));
  fs.rmdirSync(TMP_DIR);
}

(async () => {
  await testEnv.ready();   // 先于任何库 / 文件 / 网络 I/O：隔离实例就绪（永不回落 3000、永不指向业务库）
  TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-rel-group-'));
  let code = 0;
  try {
    adminTok = jwt.sign({ id: 1, username: 'admin', display_name: '管理员', role: 'admin' }, SECRET);
    for (const id of Object.values(U)) toks[id] = tokenFor(id, 'user');
    DB_FILE = path.join(TMP_DIR, 'rel.db');
    C = openCase(DB_FILE);
    C.mod.initSchema();
    const rdy = await settle(C);
    assert.strictEqual(rdy.ready, true, `readiness 应就绪，实得 ${rdy.error}`);
    await C.run(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT, role TEXT, status TEXT DEFAULT 'active', phone TEXT)`);
    await C.run(`INSERT INTO users (id, username, display_name, role, status) VALUES
      (1,'admin','管理员','admin','active'),
      (11,'liaison-a','对接人甲','user','active'),(12,'liaison-b','对接人乙','user','active'),(13,'liaison-c','对接人丙','user','active'),
      (14,'nobody','无关账号','user','active'),(15,'creator','建单人','user','active'),
      (16,'revoked','资格已撤销','viewer','active'),(17,'derived-liaison','派生单对接人','user','active')`);
    const app = express();
    app.use(express.json());
    app.use('/api', C.mod.router);
    server = await listenOnSafePort(app);
    port = server.address().port;
    ok('readiness 就绪 + HTTP 回环服务起（admin1 / 对接人 11、12、13 / 无关 14 / 建单人 15 / 资格已撤销 16 / 派生单对接人 17）');
    for (const section of SECTIONS) await section();
    await probeZero('全部用例结束后');
    ok('[Z] 全部用例结束后三条不变量探针零违反（同一份判定逻辑 probe-sys-rel-group-invariants.js）');
    const lines = [];
    const realLog = console.log;
    console.log = (...a) => { lines.push(a.join(' ')); };
    let cliCode;
    try { cliCode = await probe.runCli(['node', 'probe', DB_FILE]); } finally { console.log = realLog; }
    assert.strictEqual(cliCode, 0, `探针命令行入口对被测库退出码应为 0，实得 ${cliCode} ${JSON.stringify(lines)}`);
    ok('[Z] 探针命令行入口对被测库（只读打开）退出码 0、输出「零违反」');
  } catch (e) {
    console.error(`\n[失败] ${e && e.message}\n${e && e.stack}`);
    code = 1;
  }
  try { if (server) await new Promise(r => server.close(r)); } catch (e) { console.error('关 HTTP 服务失败：', e && e.message); code = 1; }
  try { if (C) await C.close(); } catch (e) { console.error('关库失败：', e && e.message); code = 1; }
  try { await testEnv.teardown(); } catch (e) { console.error('teardown 失败：', e && e.message); code = 1; }
  if (code === 0) {
    try { cleanupTmp(); } catch (e) { console.error(`清理临时目录失败（保留现场）：${TMP_DIR} :: ${e && e.message}`); code = 1; }
  } else {
    console.error(`保留现场：${TMP_DIR}`);
  }
  if (code === 0) console.log(`\n[全部通过] ${passed}/${passed} 项 ✓ #142 关联组 C1 写侧 + C2 读侧验证（数据层与就绪复查 + 五个写端点通路 / 自动解散 / 派生族 / 作废 / 判权 / 非管理员不区分原因 / 形态 / 冲突与校验顺序 / 悬空成员 / 删单守卫 + 读侧列表与详情字段 / 进度口径 / 能力位 + 三条不变量探针）通过；其中 ${tags.length} 项带分节标签：${tags.join('、')}`);
  testEnv.finish(code);
})().catch(async (e) => {
  console.error('verify-sys-rel-group 启动失败：', e && e.stack || e);
  try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

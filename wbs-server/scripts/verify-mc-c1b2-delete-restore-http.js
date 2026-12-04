/**
 * #121 C1b2 verify e2e：删除（DELETE /api/models/:id）与恢复（POST /api/models/:id/restore）入共用写锁后的真实 HTTP 驱动 + 进程内单元 + 测试期运行时持锁探针核对。
 *
 * 口径（冻结记录十一 C1b2 行、方案 §3.0.1 / §3.0.2 / §3.1 / §3.1.1）：
 *   删除：锁内 BEGIN 之前预检（404 / 403 / 伴生目标 409 COMPANION_MANAGED_BY_PARENT / 活跃伴生数 N / 关系数 L，全只读）→ 单事务：
 *         首条条件软删主表（绑定预检快照，落空 → 409 MC_DELETE_CONFLICT）→ 级联软删活跃伴生行（期望 N）→ 清主表与伴生行的实现对象关系（期望 L）→ DELETE 日志。
 *         「删伴生后回写主表并增版」写点已删除（伴生目标预检即 409，零写入）。
 *   恢复：锁内预检（404 / 已恢复 200 / 伴生目标 409 / 同名活跃 409 / 预期伴生行：不需要 · 被保留 · 活跃占用 409 · 已删但不被保留 409 MC_COMPANION_NAME_BLOCKED · 大小写重名 409 · 无行）→ 单事务：
 *         首条条件恢复主表（恒增版，绑定全部分支判定快照，落空 → 409 MODEL_RESTORE_CONFLICT）→ 清主表残留关系 → 同事务恢复被保留的伴生行 / 新建伴生行（状态：主表 ONLINE → DEVELOPING）→
 *         主表簿记回写 companionModelId → RESTORE 日志（主表 + 伴生行：恢复 RESTORE / 新建 CREATE）。
 *
 * 用例分组：0 进程内单元（临时库 + createWriteLock 的 onPrechecked 钩子 + 事务语句记录器 + 触发器故障注入：快照冲突 → 409 且事务语句恰为 BEGIN IMMEDIATE → COMMIT；不变量 → 500 且含 ROLLBACK；
 *   拒绝分支零事务语句）· 1 删除基本（原因 / 日志 / 清关系 / 404）· 2 删除带伴生 · 3 伴生目标 409（零写入、主表 dim_config 与 config_rev 不变）· 4 不带请求体的删除 ·
 *   5 删除权限 · 6 恢复基本 · 7 恢复拒绝（已恢复 / 伴生目标 / 同名活跃 / 非法 id / 非管理员）· 8 主表恢复的伴生情形（不需要 · 被保留 · 活跃占用 · 被占用 · 无行新建 · 与主表同名）·
 *   9 全链（删 P 级联删 C → 注册 C 名 409 → 恢复 P，C 随之恢复）· 10 故障注入（触发器）整体回滚 · 11 并发 · 12 探针正向对照（源码口径的静态核对在 verify-model-restore-api.js）。
 *   每个 HTTP 用例组之后读被测实例的探针日志（偏移之后追加的行）：① 没有 kind = violation 的行；② 没有 DELETE /api/models/:id、POST /api/models/:id/restore 的 pending 行。
 *   命名空间每轮独立：夹具表名前缀 mcb2<RUN_ID>_（全小写；大小写变体只改前缀之后的部分）、触发器名带 RUN_ID，触发器 WHEN 用 instr(…) = 1 字面前缀比较；清理按本轮记录的模型 id 删，另按本轮唯一前缀兜底扫一遍。
 *
 * 用法：node scripts/verify-mc-c1b2-delete-restore-http.js
 * 经 scripts/lib/test-env.js 自起临时隔离实例（探针随测试实例自动装上）。夹具直接写进实例库，跑完清掉；
 * 临时目录放 fs.mkdtempSync(os.tmpdir()/mc-c1b2-)：单元组的临时库放这里，成功结束清理（用 unlinkSync / rmdirSync，不用 fs.rmSync）。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const sqlite3 = require('sqlite3');
const fx = require('./_test-fixture');
const testEnv = require('./lib/test-env');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');
const RW = require('../routes/model-center/write-lock');
const LC = require('../routes/model-center/lifecycle');

// 每轮独立命名空间。模块顶层只放声明（测试隔离静态守卫不许顶层可执行语句），名字在入口里由 initNamespace() 赋值。
let RUN_ID = '';
let PREFIX = '';          // 全小写：mcb2<RUN_ID>_
let T_CASCADE = '';       // data_models BEFORE UPDATE … RAISE(IGNORE)：级联软删伴生行落空
let T_LINKDEL = '';       // model_impl_links BEFORE DELETE … RAISE(IGNORE)：清关系落空
let T_CINS = '';          // data_models BEFORE INSERT … RAISE(ABORT)：新建伴生行失败
let T_CUPD = '';          // data_models BEFORE UPDATE … RAISE(ABORT)：恢复伴生行失败
let T_LOGDEL = '';        // model_change_logs BEFORE INSERT … RAISE(ABORT)：DELETE 日志失败
let T_LOGRES = '';        // model_change_logs BEFORE INSERT … RAISE(ABORT)：RESTORE 日志失败
const createdIds = [];    // 本轮建的模型 id（夹具直写 + HTTP 注册返回的 id；清理用）
const KEYS2 = ['DELETE /api/models/:id', 'POST /api/models/:id/restore'];
function initNamespace() {
    RUN_ID = `${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x')}`;
    PREFIX = `mcb2${RUN_ID}_`;
    T_CASCADE = `mcb2_casc_${RUN_ID}`;
    T_LINKDEL = `mcb2_linkdel_${RUN_ID}`;
    T_CINS = `mcb2_cins_${RUN_ID}`;
    T_CUPD = `mcb2_cupd_${RUN_ID}`;
    T_LOGDEL = `mcb2_logdel_${RUN_ID}`;
    T_LOGRES = `mcb2_logres_${RUN_ID}`;
}

let BASE = null;
let DB_FILE = null;
let PROBE_FILE = null;
let pass = 0, fail = 0;
const results = [];
function check(name, cond, detail) {
    if (cond) { pass++; results.push(`  ✅ ${name}`); }
    else { fail++; results.push(`  ❌ ${name}${detail ? ' · ' + detail : ''}`); }
}
const J = (x) => JSON.stringify(x);

async function api(method, urlPath, token, body) {
    const opts = { method, headers: {} };
    if (token) opts.headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) { opts.headers['Content-Type'] = 'application/json'; opts.body = JSON.stringify(body); }
    const r = await fetch(`${BASE}${urlPath}`, opts);
    let j = null; try { j = await r.json(); } catch (_) { /* 非 json */ }
    return { status: r.status, body: j };
}

function openDb() {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(DB_FILE, sqlite3.OPEN_READWRITE, (oe) => {
            if (oe) return reject(oe);
            db.run('PRAGMA busy_timeout = 8000', (pe) => (pe ? reject(pe) : resolve(db)));
        });
    });
}
async function dbRun(sql, params) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        db.run(sql, params || [], function (err) {
            const out = { lastID: this && this.lastID, changes: this && this.changes };
            db.close(() => (err ? reject(err) : resolve(out)));
        });
    });
}
async function dbAll(sql, params) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
        db.all(sql, params || [], (err, rows) => { db.close(() => (err ? reject(err) : resolve(rows))); });
    });
}
async function dbGet(sql, params) { return (await dbAll(sql, params))[0]; }

/** 直接往实例库写一行夹具（o：table_name 必填；其余可选）。返回 id（已记入 createdIds） */
async function insertRow(o) {
    const has = (k) => Object.prototype.hasOwnProperty.call(o, k);
    const r = await dbRun(
        `INSERT INTO data_models (layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, status, source_table, source_system, model_type, created_by_id, category, config_mode, is_deleted, deleted_at, companion_of, delete_reason, dim_config)
         VALUES (?, ?, ?, ?, ?, ?, 'di', ?, 'src_a', 'SYS_A', 'TABLE', ?, 'general', ?, ?, ?, ?, ?, ?)`,
        [o.layer || 'DWD', has('domain') ? o.domain : 'MCDOM', o.table_name, has('table_comment') ? o.table_comment : null,
            has('tech_owner') ? o.tech_owner : 'mc_tech', has('biz_owner') ? o.biz_owner : 'mc_biz', o.status || 'DEVELOPING',
            has('created_by_id') ? o.created_by_id : 1, o.config_mode || 'standard',
            has('is_deleted') ? o.is_deleted : 0, o.is_deleted === 1 ? '2026-11-01 00:00:00' : null,
            has('companion_of') ? o.companion_of : null, has('delete_reason') ? o.delete_reason : null, has('dim_config') ? o.dim_config : null]
    );
    createdIds.push(r.lastID);
    if (has('config_rev')) await dbRun('UPDATE data_models SET config_rev = ? WHERE id = ?', [o.config_rev, r.lastID]);
    return r.lastID;
}
async function addLinks(modelId, n) {   // 夹具关系：object_id 取不存在的大数（不写外键；读取路径会过滤，这里只看行数）
    for (let i = 0; i < n; i++) await dbRun('INSERT INTO model_impl_links (model_id, object_id, role, sort_no, created_at, created_by) VALUES (?, ?, ?, 0, ?, ?)', [modelId, 9100000 + modelId * 10 + i, 'mc-c1b2', '2026-11-08 00:00:00', 'mc']);
}
const rowById = (id) => dbGet('SELECT * FROM data_models WHERE id = ?', [id]);
const rowsByName = (name) => dbAll('SELECT * FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id', [name]);
const linkCount = async (id) => (await dbGet('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [id])).n;
const logRows = (id) => dbAll('SELECT action, change_type, model_name, change_summary, before_value, after_value, operator_id, operator_name FROM model_change_logs WHERE model_id = ? ORDER BY id', [id]);
const logActions = async (id) => (await logRows(id)).map((x) => x.action).join();
const cfgOn = (chg) => JSON.stringify({ dwdConfig: { changeTracking: Object.assign({ enabled: true }, chg ? { changeTableName: chg } : {}) } });
const cfgOff = (chg) => JSON.stringify({ dwdConfig: { changeTracking: { enabled: false, changeTableName: chg } } });
const ctOf = (row) => { const c = JSON.parse(row.dim_config); return c.dwdConfig?.changeTracking || c.changeTracking; };
/** 本轮命名空间内的全部状态快照（零写入断言用）：行（含删除态与 dim_config）+ 这些行的变更日志条数 + 关系条数 */
async function stateSnapshot() {
    const rows = await dbAll("SELECT id, table_name, is_deleted, deleted_by, companion_of, delete_reason, config_rev, dim_config, status, tech_owner FROM data_models WHERE instr(lower(table_name), ?) = 1 ORDER BY id", [PREFIX]);
    const out = [];
    for (const r of rows) out.push([r.id, r.table_name, r.is_deleted, r.deleted_by, r.companion_of, r.delete_reason, r.config_rev, r.dim_config, r.status, r.tech_owner, (await logRows(r.id)).length, await linkCount(r.id)]);
    return J(out);
}

/** 读探针日志 file 中 offset 字节之后追加的行（纯函数，只读文件） */
function readProbeLines(file, offset) {
    let buf;
    try { buf = fs.readFileSync(file); } catch (e) { return { lines: [], bad: 1, err: e.message, size: 0 }; }
    const text = buf.subarray(Math.min(offset || 0, buf.length)).toString('utf8');
    const lines = []; let bad = 0;
    for (const l of text.split('\n')) {
        if (!l.trim()) continue;
        try { lines.push(JSON.parse(l)); } catch (_) { bad++; }
    }
    return { lines, bad, size: buf.length };
}
const probeSize = (file) => { try { return fs.statSync(file).size; } catch (_) { return 0; } };
let probeMark = 0;   // 本组开始时探针日志的字节数；probeClean 核对完把它推进到当前末尾
function probeClean(label) {
    const { lines, bad, err, size } = readProbeLines(PROBE_FILE, probeMark);
    const viol = lines.filter((l) => l.kind === 'violation');
    const pend = lines.filter((l) => l.kind === 'pending' && KEYS2.includes(l.key));
    check(`${label}：探针日志可读且无坏行`, !err && bad === 0, err || `bad=${bad}`);
    check(`${label}：探针日志无任何 violation（锁外写模型中心表）`, viol.length === 0, J(viol.slice(0, 2)));
    check(`${label}：探针日志里没有 DELETE /api/models/:id、POST /api/models/:id/restore 的 pending 行（已不在待入锁名单）`, pend.length === 0, J(pend.slice(0, 2)));
    probeMark = size;
}

const TRIGGERS = () => [T_CASCADE, T_LINKDEL, T_CINS, T_CUPD, T_LOGDEL, T_LOGRES];
async function dropTriggers() { for (const t of TRIGGERS()) await dbRun(`DROP TRIGGER IF EXISTS ${t}`); }

/** 清理：触发器按本轮名字 DROP；关联行按本轮记录的模型 id 删，再按本轮唯一前缀兜底扫一遍；本轮任务按 id 删 */
async function cleanup() {
    const errs = [];
    const swept = await dbAll('SELECT id FROM data_models WHERE instr(lower(table_name), ?) = 1', [PREFIX]).catch(() => []);
    const ids = Array.from(new Set(createdIds.concat(swept.map((r) => r.id)))).filter((x) => Number.isInteger(x));
    const stmts = TRIGGERS().map((t) => `DROP TRIGGER IF EXISTS ${t}`);
    if (ids.length) {
        const inList = ids.join(',');
        stmts.push(`DELETE FROM model_impl_links WHERE model_id IN (${inList})`, `DELETE FROM model_change_logs WHERE model_id IN (${inList})`, `DELETE FROM model_test_records WHERE model_id IN (${inList})`, `DELETE FROM data_models WHERE id IN (${inList})`);
    }
    for (const sql of stmts) {
        try { await dbRun(sql); } catch (e) { errs.push(`${sql} 失败：${e && e.message}`); }
    }
    return errs;
}

const nm = (tag) => `${PREFIX}${tag}`;
const swapCase = (name) => name.slice(0, PREFIX.length) + name.slice(PREFIX.length).split('').map((ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase())).join('');
const regBody = (name, extra) => Object.assign({ layer: 'DWD', domain: 'MCDOM', table_name: name, table_comment: 'c1b2', tech_owner: 'mc_tech', biz_owner: 'mc_biz', update_cycle: 'di' }, extra || {});

// ───────────────────────────── 进程内单元：临时库 + 钩子 + 事务语句记录器 ─────────────────────────────
const UNIT_DDL = [
    'CREATE TABLE data_models (id INTEGER PRIMARY KEY AUTOINCREMENT, layer TEXT, domain TEXT, table_name TEXT UNIQUE NOT NULL, table_comment TEXT, tech_owner TEXT, biz_owner TEXT, update_cycle TEXT, category TEXT, created_by_id INTEGER, dim_config TEXT, config_mode TEXT, companion_of INTEGER, status TEXT, is_deleted INTEGER DEFAULT 0, deleted_at TEXT, deleted_by INTEGER, delete_reason TEXT, config_rev INTEGER NOT NULL DEFAULT 1, updated_at TEXT)',
    'CREATE TABLE model_impl_links (model_id INTEGER NOT NULL, object_id INTEGER NOT NULL, role TEXT, sort_no INTEGER DEFAULT 0, PRIMARY KEY (model_id, object_id))',
    'CREATE TABLE model_change_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id INTEGER, model_name TEXT, action TEXT, change_type TEXT, before_value TEXT, after_value TEXT, change_summary TEXT, operator_id INTEGER, operator_name TEXT)',
    'CREATE TABLE task_pool (id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT, status TEXT, owner TEXT, linked_model_id INTEGER)',
];
async function mkUnit(tmpDir, file) {
    const udb = await new Promise((resolve, reject) => { const d = new sqlite3.Database(path.join(tmpDir, file), (e) => (e ? reject(e) : resolve(d))); });
    const urun = (sql, p) => new Promise((resolve, reject) => { udb.run(sql, p || [], function (e) { if (e) reject(e); else resolve(this); }); });
    const uget = (sql, p) => new Promise((resolve, reject) => { udb.get(sql, p || [], (e, r) => (e ? reject(e) : resolve(r))); });
    const uall = (sql, p) => new Promise((resolve, reject) => { udb.all(sql, p || [], (e, r) => (e ? reject(e) : resolve(r))); });
    for (const ddl of UNIT_DDL) await urun(ddl);
    for (const [name, type] of Object.entries({ ...require('../routes/model-center/version-schema').MODEL_COLUMNS, source_system: 'TEXT', source_table: 'TEXT' })) await urun(`ALTER TABLE data_models ADD COLUMN ${name} ${type}`);
    const st = { hook: null, txLog: [], logs: [] };
    const logger = { info: (m) => st.logs.push(String(m)), warn: (m) => st.logs.push(String(m)), error: (m) => st.logs.push(String(m)) };
    // 事务语句记录器：锁的 BEGIN / COMMIT / ROLLBACK 走 rdb，记录事务控制语句（去前导空白、折叠空白、转大写），再交给真实连接。夹具写与钩子里的写直接走 udb，不进记录。
    const rdb = { run(sql, params, cb) { const n = String(sql).trim().replace(/\s+/g, ' ').toUpperCase(); if (/^(BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/.test(n)) st.txLog.push(n); return udb.run(sql, params, cb); } };
    const lock = RW.createWriteLock({ db: rdb, logger, onPrechecked: async () => { if (st.hook) { const h = st.hook; st.hook = null; await h(); } } });
    const lc = LC.createLifecycle({ writeLock: lock, get: uget, all: uall, run: urun, logger, canEditModel: (u, m) => !!u && !!m && u.id === m.created_by_id });
    const count = async (sql, p) => (await uget(sql, p)).n;
    const seed = async (o) => (await urun(
        'INSERT INTO data_models (layer, domain, table_name, table_comment, tech_owner, biz_owner, status, created_by_id, dim_config, config_mode, companion_of, is_deleted, delete_reason, config_rev) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [o.layer || 'DWD', 'U', o.table_name, o.table_comment === undefined ? 'uc' : o.table_comment, 'ut', 'ub', o.status || 'DEVELOPING', o.created_by_id === undefined ? 1 : o.created_by_id,
            o.dim_config === undefined ? null : o.dim_config, o.config_mode || 'standard', o.companion_of === undefined ? null : o.companion_of, o.is_deleted || 0, o.delete_reason === undefined ? null : o.delete_reason, o.config_rev || 1])).lastID;
    const link = async (mid, n, off) => { for (let i = 0; i < n; i++) await urun('INSERT INTO model_impl_links (model_id, object_id, role) VALUES (?, ?, ?)', [mid, 7000 + mid * 10 + (off || 0) + i, 'u']); };   // off：钩子里追加的关系用另一段 object_id，避开已有关系的主键冲突
    const snap = async () => J([await uall('SELECT id, table_name, is_deleted, deleted_by, companion_of, delete_reason, config_rev, dim_config, status FROM data_models ORDER BY id'), await count('SELECT COUNT(*) AS n FROM model_impl_links'), await count('SELECT COUNT(*) AS n FROM model_change_logs')]);
    const close = () => new Promise((resolve) => udb.close(() => resolve()));
    return { udb, urun, uget, uall, st, lc, count, seed, link, snap, close };
}
const U_ADMIN = { id: 1, role: 'admin', display_name: 'unit-admin' };
const delIn = (id, extra) => Object.assign({ id: String(id), reason: 'unit', user: U_ADMIN, userName: 'unit-admin' }, extra || {});
const resIn = (id) => ({ modelId: id, user: U_ADMIN, userName: 'unit-admin' });
const COMMIT_ONLY = '["BEGIN IMMEDIATE","COMMIT"]';      // 事务语句记录器的期望序列（JSON 串）：落空 / 成功 = BEGIN IMMEDIATE → COMMIT
const ROLLBACK_PATH = '["BEGIN IMMEDIATE","ROLLBACK"]';  // 不变量 / 故障 = BEGIN IMMEDIATE → ROLLBACK
async function thrown(p) { try { await p; return null; } catch (e) { return e; } }

(async () => {
    await fx.ready();   // 先于任何写库 / 网络请求
    initNamespace();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c1b2-'));
    let tmpUsed = false;
    try {
        BASE = fx.BASE;
        DB_FILE = fx.DB_PATH;
        const dataDir = testEnv.env().dataDir;
        if (!dataDir) throw new Error('取不到实例数据根（env().dataDir 为 null）：无法定位探针日志，拒绝跳过');
        PROBE_FILE = path.join(dataDir, PROBE_LOG_FILE);
        check('前提：探针日志文件存在（测试实例启动时已安装探针并创建日志）', fs.existsSync(PROBE_FILE), PROBE_FILE);
        const ce0 = await cleanup();
        if (ce0.length) check('清理历史夹具', false, ce0.join('；'));
        probeMark = probeSize(PROBE_FILE);

        const adminTok = await fx.signAs(fx.ADMIN_ID);
        const userTok = await fx.signAs(fx.CONTACT_ID);          // role = user
        const pubTok = await fx.signAs(fx.PUBLISHER_ID);         // role = publisher（删除免权限检查）
        const viewerTok = await fx.signAs(fx.VIEWER_ID);         // role = viewer（requireNonViewer 拒绝）
        const contact = await dbGet('SELECT display_name, username FROM users WHERE id = ?', [fx.CONTACT_ID]);
        const contactName = contact && (contact.display_name || contact.username);

        // ===== 0. 进程内单元（临时库）=====
        // 0-D 删除：快照冲突（onPrechecked 钩子在预检之后、BEGIN 之前改库）→ 首写落空 409 MC_DELETE_CONFLICT，事务语句恰为 BEGIN IMMEDIATE → COMMIT；不变量 / 故障 → 500 且含 ROLLBACK；拒绝分支零事务语句
        {
            const u = await mkUnit(tmpDir, 'unit-delete.db');
            try {
                const cfg = cfgOn('u_d_change_di');
                // 逐项核守首条提交的非任务条件。关联对象和伴生行都要保留快照保护。
                const conflicts = [
                    ['P 的 config_rev 被改', (p) => u.urun('UPDATE data_models SET config_rev = 9 WHERE id = ?', [p.pid])],
                    ['P 的 tech_owner 被改（权限判定输入）', (p) => u.urun("UPDATE data_models SET tech_owner = 'someone-else' WHERE id = ?", [p.pid])],
                    ['P 的 created_by_id 被改（权限判定输入）', (p) => u.urun('UPDATE data_models SET created_by_id = 2 WHERE id = ?', [p.pid])],
                    ['P 的 companion_of 被改成另一个 id（首写 companion_of IS NULL 条件，LOW-2）', (p) => u.urun('UPDATE data_models SET companion_of = 99999 WHERE id = ?', [p.pid])],
                    ['P 的 is_deleted 被翻转成 1（首写未删除条件，LOW-2）', (p) => u.urun('UPDATE data_models SET is_deleted = 1 WHERE id = ?', [p.pid])],
                    ['预检之后多出一个活跃伴生行（N 变了）', (p) => u.seed({ table_name: `u_d_extra_${p.pid}`, config_mode: 'companion', companion_of: p.pid })],
                    ['预检之后伴生行被锁外软删（N 变了）', (p) => u.urun("UPDATE data_models SET is_deleted = 1, delete_reason = 'x' WHERE id = ?", [p.cid])],
                    ['预检之后多出一条关系（L 变了）', (p) => u.link(p.pid, 1, 5)],
                    ['预检之后伴生行多出一条关系（L 变了）', (p) => u.urun('INSERT INTO model_impl_links (model_id, object_id, role) VALUES (?, 7999, ?)', [p.cid, 'u'])],
                ];
                for (let i = 0; i < conflicts.length; i++) {
                    const [label, mutate] = conflicts[i];
                    const pid = await u.seed({ table_name: `u_d_p${i}_df`, dim_config: cfg });
                    const cid = await u.seed({ table_name: `u_d_c${i}_change_di`, config_mode: 'companion', companion_of: pid });
                    await u.link(pid, 1); await u.link(cid, 1);
                    const ctx = { pid, cid };
                    u.st.hook = () => mutate(ctx);
                    u.st.txLog.length = 0;
                    const out = await u.lc.deleteModel(delIn(pid));
                    const tx = u.st.txLog.slice();
                    check(`删除快照冲突（单元·${label}）：409 MC_DELETE_CONFLICT「模型状态已变化，请刷新后重试」，事务语句恰为 BEGIN IMMEDIATE → COMMIT（空事务，没有 ROLLBACK）`, out && out.status === 409 && out.body && out.body.code === 'MC_DELETE_CONFLICT' && out.body.error === '模型状态已变化，请刷新后重试' && out.body.message === out.body.error && J(tx) === COMMIT_ONLY, J({ out, tx }));
                    const pRow = await u.uget('SELECT is_deleted, deleted_by, delete_reason FROM data_models WHERE id = ?', [pid]);
                    check(`删除快照冲突（单元·${label}）：零残留——P 仍未删除（deleted_by / delete_reason 没被写）、没有 DELETE 日志、两条关系（P 与伴生行各 1 条，钩子可能另加）一条也没被清`, pRow.is_deleted === (label.includes('is_deleted 被翻转') ? 1 : 0) && pRow.deleted_by === null && pRow.delete_reason === null && (await u.count("SELECT COUNT(*) AS n FROM model_change_logs WHERE action = 'DELETE'")) === 0 && (await u.count('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id IN (?, ?)', [pid, cid])) >= 2, J(pRow));
                    u.st.hook = null;
                }
                {   // C7：历史关联任务的竞态不影响删除。
                    const pid = await u.seed({ table_name: 'u_d_legacy_task_df' });
                    u.st.hook = () => u.urun("INSERT INTO task_pool (title, status, owner, linked_model_id) VALUES ('t', 'CLAIMED', 'o', ?)", [pid]);
                    u.st.txLog.length = 0;
                    const out = await u.lc.deleteModel(delIn(pid));
                    check('删除（单元·C7）：预检后新增旧任务，正常提交删除且任务仍留存', out && out.status === 200 && J(u.st.txLog) === COMMIT_ONLY && (await u.uget('SELECT is_deleted FROM data_models WHERE id = ?', [pid])).is_deleted === 1 && (await u.uget('SELECT status FROM task_pool WHERE linked_model_id = ?', [pid])).status === 'CLAIMED', J({ out, tx: u.st.txLog.slice() }));
                    u.st.hook = null;
                }
                // 故障：级联落空 / 清关系落空 → 500 MC_INVARIANT + ROLLBACK，P 未删（整体回滚）
                const faults = [
                    ['级联软删落空（触发器 RAISE(IGNORE)）', 't_casc', "CREATE TRIGGER t_casc BEFORE UPDATE ON data_models WHEN NEW.delete_reason = '主表被删除' BEGIN SELECT RAISE(IGNORE); END"],
                    ['清关系落空（触发器 RAISE(IGNORE)）', 't_link', 'CREATE TRIGGER t_link BEFORE DELETE ON model_impl_links BEGIN SELECT RAISE(IGNORE); END'],
                ];
                for (let fi = 0; fi < faults.length; fi++) {
                    const [label, trigName, trig] = faults[fi];
                    const pid = await u.seed({ table_name: `u_d_f${fi}_df`, dim_config: cfg });
                    const cid = await u.seed({ table_name: `u_d_fc${fi}_change_di`, config_mode: 'companion', companion_of: pid });
                    await u.link(pid, 1); await u.link(cid, 1);
                    await u.urun(trig);
                    u.st.txLog.length = 0;
                    const err = await thrown(u.lc.deleteModel(delIn(pid)));
                    const tx = u.st.txLog.slice();
                    await u.urun(`DROP TRIGGER ${trigName}`);
                    const pRow = await u.uget('SELECT is_deleted FROM data_models WHERE id = ?', [pid]);
                    const cRow = await u.uget('SELECT is_deleted FROM data_models WHERE id = ?', [cid]);
                    check(`删除故障（单元·${label}）：抛 ApiError 500 MC_INVARIANT，事务语句恰为 BEGIN IMMEDIATE → ROLLBACK；P 与伴生行都未删除（首条软删随回滚撤销）；没有 DELETE 日志`,
                        !!err && err.status === 500 && err.code === 'MC_INVARIANT' && J(tx) === ROLLBACK_PATH && pRow.is_deleted === 0 && cRow.is_deleted === 0 && (await u.count("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?", [pid])) === 0, J({ code: err && err.code, tx, pRow, cRow }));
                }
                // 拒绝分支零事务语句
                {
                    const okP = await u.seed({ table_name: 'u_d_ok', created_by_id: 1 });
                    const compP = await u.seed({ table_name: 'u_d_cp_df', dim_config: cfg });
                    const compC = await u.seed({ table_name: 'u_d_cc_change_di', config_mode: 'companion', companion_of: compP });
                    const deletedM = await u.seed({ table_name: 'u_d_gone', is_deleted: 1, delete_reason: 'x' });
                    const cases = [
                        ['404 不存在', delIn(99999), (o) => o.status === 404 && o.body.error === '模型不存在或已删除'],
                        ['404 已删除', delIn(deletedM), (o) => o.status === 404],
                        ['403 无权限（非创建者且非 admin / publisher）', delIn(okP, { user: { id: 77, role: 'user', display_name: 'nobody' } }), (o) => o.status === 403 && /权限不足/.test(o.body.error)],
                        ['409 伴生目标', delIn(compC), (o) => o.status === 409 && o.body.code === 'COMPANION_MANAGED_BY_PARENT' && o.body.message === o.body.error && /u_d_cp_df（id \d+）/.test(o.body.message)],
                    ];
                    for (const [label, input, pred] of cases) {
                        u.st.txLog.length = 0;
                        const before = await u.snap();
                        const out = await u.lc.deleteModel(input);
                        check(`删除拒绝分支（单元·${label}）：回复正确，整个过程零条 BEGIN / COMMIT / ROLLBACK，库内零写入`, !!out && pred(out) && u.st.txLog.length === 0 && (await u.snap()) === before, J({ out, tx: u.st.txLog.slice() }));
                    }
                    u.st.txLog.length = 0;
                    const okOut = await u.lc.deleteModel(delIn(okP));
                    check('删除正向对照（单元）：成功 200，事务语句恰为一条 BEGIN IMMEDIATE + 一条 COMMIT（记录器本身有效，不是恒空）', okOut && okOut.status === 200 && okOut.body.message === '模型已删除' && J(u.st.txLog) === COMMIT_ONLY, J({ okOut, tx: u.st.txLog.slice() }));
                }
            } finally { await u.close(); }
        }

        // 0-R 恢复：快照冲突 → 409 MODEL_RESTORE_CONFLICT（BEGIN IMMEDIATE → COMMIT）；不变量 → 500 + ROLLBACK；拒绝分支零事务语句
        {
            const u = await mkUnit(tmpDir, 'unit-restore.db');
            try {
                const E = 'u_r_chg_di';
                const mkP = async (tag, extra) => {
                    const pid = await u.seed(Object.assign({ table_name: `u_r_${tag}_df`, dim_config: cfgOn(`u_r_${tag}_chg_di`), is_deleted: 1, delete_reason: '用户删除', status: 'ONLINE' }, extra || {}));
                    return { pid, name: `u_r_${tag}_chg_di` };
                };
                // 快照冲突
                // 表驱动，首条条件写的每个绑定列一行（LOW-1）：P 的 config_rev / table_name / dim_config / status / layer / domain / table_comment / tech_owner / biz_owner、同名活跃（P 自己的名字）、
                //   P 关系数 LP、E 名行数、被保留伴生行的快照（delete_reason / table_name / companion_of / config_rev / is_deleted）与其关系数
                const conflicts = [
                    ['CREATE 情形·P 的 config_rev 被改', async (p) => { await u.urun('UPDATE data_models SET config_rev = 9 WHERE id = ?', [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 companion_of 被改成另一个 id（首写 companion_of IS NULL 条件，LOW-2）', async (p) => { await u.urun('UPDATE data_models SET companion_of = 99999 WHERE id = ?', [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 is_deleted 被翻转成 0（首写 is_deleted = 1 条件，LOW-2）', async (p) => { await u.urun('UPDATE data_models SET is_deleted = 0 WHERE id = ?', [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 table_name 被改',async (p) => { await u.urun("UPDATE data_models SET table_name = table_name || '_renamed' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 dim_config 被改', async (p) => { await u.urun("UPDATE data_models SET dim_config = '{}' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 status 被改（复制给伴生行的列）', async (p) => { await u.urun("UPDATE data_models SET status = 'OFFLINE' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 layer 被改（复制给伴生行的列）', async (p) => { await u.urun("UPDATE data_models SET layer = 'ODS' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 domain 被改（复制给伴生行的列）', async (p) => { await u.urun("UPDATE data_models SET domain = 'OTHER' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 table_comment 被改（复制给伴生行的列）', async (p) => { await u.urun("UPDATE data_models SET table_comment = 'other-comment' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 tech_owner 被改（复制给伴生行的列）', async (p) => { await u.urun("UPDATE data_models SET tech_owner = 'other-tech' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·P 的 biz_owner 被改（复制给伴生行的列）', async (p) => { await u.urun("UPDATE data_models SET biz_owner = 'other-biz' WHERE id = ?", [p.pid]); }, 'create'],
                    ['CREATE 情形·预期伴生名上被插入大小写变体行', async (p) => { await u.seed({ table_name: p.name.toUpperCase() }); }, 'create'],
                    ['CREATE 情形·P 多出一条残留关系（LP 变了）', async (p) => { await u.link(p.pid, 1, 5); }, 'create'],
                    ['RESTORE 情形·被保留伴生行的 delete_reason 被改', async (p) => { await u.urun("UPDATE data_models SET delete_reason = '被改过' WHERE id = ?", [p.cid]); }, 'restore'],
                    ['RESTORE 情形·被保留伴生行的 table_name 仅大小写被改', async (p) => { await u.urun('UPDATE data_models SET table_name = upper(table_name) WHERE id = ?', [p.cid]); }, 'restore'],
                    ['RESTORE 情形·被保留伴生行的 companion_of 被改', async (p) => { await u.urun('UPDATE data_models SET companion_of = 99999 WHERE id = ?', [p.cid]); }, 'restore'],
                    ['RESTORE 情形·被保留伴生行的 config_rev 被改', async (p) => { await u.urun('UPDATE data_models SET config_rev = 7 WHERE id = ?', [p.cid]); }, 'restore'],
                    ['RESTORE 情形·P 多出一条残留关系（LP 变了，被保留分支）', async (p) => { await u.link(p.pid, 1, 5); }, 'restore'],
                    ['RESTORE 情形·被保留伴生行被锁外删除（预期名上行数变 0）', async (p) => { await u.urun('DELETE FROM data_models WHERE id = ?', [p.cid]); }, 'restore'],
                    ['RESTORE 情形·被保留伴生行多出一条关系', async (p) => { await u.urun('INSERT INTO model_impl_links (model_id, object_id, role) VALUES (?, 7998, ?)', [p.cid, 'u']); }, 'restore'],
                    ['RESTORE 情形·被保留伴生行被锁外恢复为活跃', async (p) => { await u.urun('UPDATE data_models SET is_deleted = 0 WHERE id = ?', [p.cid]); }, 'restore'],
                    ['同名活跃行出现在 P 自己的表名上（NOT EXISTS 条件）', async (p) => { await u.seed({ table_name: `U_R_${p.tag.toUpperCase()}_DF` }); }, 'create'],
                ];
                for (let i = 0; i < conflicts.length; i++) {
                    const [label, mutate, kind] = conflicts[i];
                    const p = await mkP(`c${i}`);
                    p.tag = `c${i}`;
                    if (kind === 'restore') {
                        p.cid = await u.seed({ table_name: p.name, config_mode: 'companion', companion_of: p.pid, is_deleted: 1, delete_reason: '主表被删除', status: 'ONLINE' });
                    }
                    u.st.hook = () => mutate(p);
                    u.st.txLog.length = 0;
                    const out = await u.lc.restoreModel(resIn(p.pid));
                    const tx = u.st.txLog.slice();
                    const pRow = await u.uget('SELECT is_deleted FROM data_models WHERE id = ?', [p.pid]);
                    const created = await u.count('SELECT COUNT(*) AS n FROM data_models WHERE companion_of = ? AND is_deleted = 0', [p.pid]);
                    check(`恢复快照冲突（单元·${label}）：409 MODEL_RESTORE_CONFLICT，事务语句恰为 BEGIN IMMEDIATE → COMMIT（空事务，没有 ROLLBACK）；P 仍已删除、没有活跃伴生行被建出来、没有日志`,
                        out && out.status === 409 && out.body && out.body.code === 'MODEL_RESTORE_CONFLICT' && out.body.error === '模型状态已变化，请刷新后重试' && J(tx) === COMMIT_ONLY
                        && pRow.is_deleted === (label.includes('is_deleted 被翻转成 0') ? 0 : 1) && created === (label.includes('被锁外恢复') ? 1 : 0) && (await u.count("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?", [p.pid])) === 0, J({ out, tx, pRow, created }));
                    u.st.hook = null;
                }
                // 故障：不变量 → 500 MC_INVARIANT + ROLLBACK
                for (const [label, mk] of [
                    ['清 P 残留关系落空（触发器 RAISE(IGNORE)，LP = 1）', async () => {
                        const p = await mkP('f1', { dim_config: null });
                        await u.link(p.pid, 1);
                        await u.urun('CREATE TRIGGER t_f1 BEFORE DELETE ON model_impl_links BEGIN SELECT RAISE(IGNORE); END');
                        return { p, drop: 't_f1' };
                    }],
                    ['新建伴生行落空（INSERT 触发器 RAISE(IGNORE)，changes = 0）', async () => {
                        const p = await mkP('f2');
                        await u.urun(`CREATE TRIGGER t_f2 BEFORE INSERT ON data_models WHEN NEW.table_name = '${p.name}' BEGIN SELECT RAISE(IGNORE); END`);
                        return { p, drop: 't_f2' };
                    }],
                ]) {
                    const { p, drop } = await mk();
                    u.st.txLog.length = 0;
                    const err = await thrown(u.lc.restoreModel(resIn(p.pid)));
                    const tx = u.st.txLog.slice();
                    await u.urun(`DROP TRIGGER ${drop}`);
                    const pRow = await u.uget('SELECT is_deleted, config_rev FROM data_models WHERE id = ?', [p.pid]);
                    check(`恢复故障（单元·${label}）：抛 ApiError 500 MC_INVARIANT，事务语句恰为 BEGIN IMMEDIATE → ROLLBACK；P 仍已删除、config_rev 不变（恢复 UPDATE 随回滚撤销）、没有日志、没有伴生行`,
                        !!err && err.status === 500 && err.code === 'MC_INVARIANT' && J(tx) === ROLLBACK_PATH && pRow.is_deleted === 1 && pRow.config_rev === 1
                        && (await u.count('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?', [p.pid])) === 0 && (await u.count('SELECT COUNT(*) AS n FROM data_models WHERE table_name = ?', [p.name])) === 0, J({ code: err && err.code, tx, pRow }));
                }
                // 拒绝分支零事务语句
                {
                    const deletedNoCfg = await u.seed({ table_name: 'u_r_plain', is_deleted: 1, delete_reason: 'x' });
                    const alive = await u.seed({ table_name: 'u_r_alive' });
                    const compParent = await u.seed({ table_name: 'u_r_cparent_df' });
                    const compRow = await u.seed({ table_name: 'u_r_crow_change_di', config_mode: 'companion', companion_of: compParent, is_deleted: 1, delete_reason: '主表被删除' });
                    const compActive = await u.seed({ table_name: 'u_r_cact_change_di', config_mode: 'companion', companion_of: compParent });   // LOW-2：未删除的伴生行
                    const nameDup = await u.seed({ table_name: 'u_r_dup', is_deleted: 1 });
                    await u.seed({ table_name: 'U_R_DUP' });
                    const pActive = await mkP('act'); await u.seed({ table_name: pActive.name });                       // 预期名上有活跃行
                    const pAmb = await mkP('amb'); await u.seed({ table_name: pAmb.name, is_deleted: 1 }); await u.seed({ table_name: pAmb.name.toUpperCase(), is_deleted: 1 });   // 大小写重名两行
                    const pBlk = await mkP('blk'); await u.seed({ table_name: pBlk.name, is_deleted: 1, delete_reason: '主表取消变更追踪', companion_of: pBlk.pid, config_mode: 'companion' });   // 已删但不被保留
                    const cases = [
                        ['404 不存在', 99999, (o) => o.status === 404 && o.body.code === 'MODEL_NOT_FOUND'],
                        ['已恢复（活跃）→ 200 already_restored', alive, (o) => o.status === 200 && o.body.already_restored === true && o.body.restored === false],
                        ['409 伴生目标', compRow, (o) => o.status === 409 && o.body.code === 'COMPANION_MANAGED_BY_PARENT' && o.body.message === o.body.error],
                        ['活跃（未删除）的伴生行 → 409 COMPANION_MANAGED_BY_PARENT（C1f2 B3：伴生检查先于 already_restored，零事务语句；独立主表重复恢复仍是上面的 200 幂等）', compActive, (o) => o.status === 409 && o.body.code === 'COMPANION_MANAGED_BY_PARENT' && o.body.message === o.body.error && o.body.parent_model_id === compParent],
                        ['409 同名活跃（大小写变体）', nameDup, (o) => o.status === 409 && o.body.code === 'MODEL_NAME_CONFLICT'],
                        ['409 预期伴生名上有活跃行', pActive.pid, (o) => o.status === 409 && o.body.code === 'MODEL_NAME_CONFLICT' && /预期的变更追踪表名/.test(o.body.error)],
                        ['409 预期伴生名上大小写重名两行', pAmb.pid, (o) => o.status === 409 && o.body.code === 'MC_NAME_AMBIGUOUS' && o.body.rows.length === 2],
                        ['409 预期伴生名上已删但不被保留', pBlk.pid, (o) => o.status === 409 && o.body.code === 'MC_COMPANION_NAME_BLOCKED' && /请管理员先处理该行/.test(o.body.error)],
                    ];
                    for (const [label, id, pred] of cases) {
                        u.st.txLog.length = 0;
                        const before = await u.snap();
                        const out = await u.lc.restoreModel(resIn(id));
                        check(`恢复拒绝分支（单元·${label}）：回复正确，整个过程零条 BEGIN / COMMIT / ROLLBACK，库内零写入`, !!out && pred(out) && u.st.txLog.length === 0 && (await u.snap()) === before, J({ out, tx: u.st.txLog.slice() }));
                    }
                    u.st.txLog.length = 0;
                    const okOut = await u.lc.restoreModel(resIn(deletedNoCfg));
                    check('恢复正向对照（单元）：成功 200，事务语句恰为一条 BEGIN IMMEDIATE + 一条 COMMIT（记录器本身有效）', okOut && okOut.status === 200 && okOut.body.restored === true && okOut.body.companion.action === 'none' && J(u.st.txLog) === COMMIT_ONLY, J({ okOut, tx: u.st.txLog.slice() }));
                }
                {   // codex 73 L-1（单元，便于进程内变异）：被保留分支成功，伴生 RESTORE 日志的 before_value 是恢复前整行（被覆盖字段的旧值都在）
                    const pName = 'u_r_l1_df'; const cName = 'u_r_l1_change_di';
                    const pid = await u.seed({ table_name: pName, dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除', status: 'ONLINE', table_comment: '主注释' });
                    const cid = await u.seed({ table_name: cName, config_mode: 'companion', companion_of: pid, is_deleted: 1, delete_reason: '主表被删除', status: 'REVIEWING', table_comment: '旧伴生注释', dim_config: '{"old":1}' });
                    const c0 = await u.uget('SELECT * FROM data_models WHERE id = ?', [cid]);
                    const out = await u.lc.restoreModel(resIn(pid));
                    const lg = await u.uall("SELECT before_value, after_value FROM model_change_logs WHERE model_id = ? AND action = 'RESTORE'", [cid]);
                    const cb = lg.length === 1 ? JSON.parse(lg[0].before_value) : {};
                    const ca = lg.length === 1 ? JSON.parse(lg[0].after_value) : {};
                    check('恢复被保留伴生行（单元·codex 73 L-1）：200 restored，伴生 RESTORE 日志 before_value 是恢复前整行（status / dim_config / config_mode / table_comment / tech_owner / domain / layer / companion_of / delete_reason / is_deleted 都等于恢复前库内值），after_value 是新值',
                        out && out.status === 200 && out.body.companion.action === 'restored' && lg.length === 1
                        && ['status', 'dim_config', 'config_mode', 'table_comment', 'tech_owner', 'domain', 'layer', 'companion_of', 'delete_reason', 'is_deleted', 'config_rev', 'biz_owner'].every((k) => cb[k] === c0[k])
                        && cb.status === 'REVIEWING' && cb.table_comment === '旧伴生注释' && cb.dim_config === '{"old":1}' && ca.status === 'DEVELOPING' && ca.table_comment === '主注释 - 变更追踪' && ca.is_deleted === 0, J({ out, cb, ca }));
                }
                check('单元·预检函数导出且只读（deleteModelPrecheck / restoreModelPrecheck 是函数；事务内函数不导出）', typeof LC.deleteModelPrecheck === 'function' && typeof LC.restoreModelPrecheck === 'function' && !('deleteModelTx' in LC) && !('restoreModelTx' in LC) && !('restoreCompanionRowTx' in LC) && !('createCompanionRowTx' in LC) && !('writeCompanionIdToParentTx' in LC));
            } finally { await u.close(); }
        }

        // ===== 1. 删除基本 =====
        {
            const m1 = await insertRow({ table_name: nm('del_basic'), layer: 'DWD', status: 'DEVELOPING', dim_config: JSON.stringify({ note: 'x' }) });
            await addLinks(m1, 2);
            const rev0 = (await rowById(m1)).config_rev;
            const r1 = await api('DELETE', `/api/models/${m1}`, adminTok, { reason: '原因 mc-c1b2' });
            const row1 = await rowById(m1);
            check('删除：200 + 响应体恰为 { message: 模型已删除 }', r1.status === 200 && J(r1.body) === J({ message: '模型已删除' }), J(r1));
            check('删除：P 已软删（is_deleted = 1、delete_reason = 传入原因、deleted_by = 操作人、deleted_at 非空），config_rev 不变（删除不增版）', row1.is_deleted === 1 && row1.delete_reason === '原因 mc-c1b2' && row1.deleted_by === fx.ADMIN_ID && !!row1.deleted_at && row1.config_rev === rev0, J(row1));
            const lg = await logRows(m1);
            check('删除：恰 1 条 DELETE 日志（full_delete、摘要「删除模型: 原因」、操作人、before = 删除前的行）', lg.length === 1 && lg[0].action === 'DELETE' && lg[0].change_type === 'full_delete' && lg[0].change_summary === '删除模型: 原因 mc-c1b2' && lg[0].operator_id === fx.ADMIN_ID && lg[0].model_name === nm('del_basic') && JSON.parse(lg[0].before_value).is_deleted === 0 && lg[0].after_value === null, J(lg));
            check('删除：P 的实现对象关系被清（2 → 0）', (await linkCount(m1)) === 0);
            const m2 = await insertRow({ table_name: nm('del_noreason') });
            const r2 = await api('DELETE', `/api/models/${m2}`, adminTok, {});
            const lg2 = await logRows(m2);
            check('删除（不带原因）：200，delete_reason 为空，DELETE 日志摘要「删除模型」', r2.status === 200 && (await rowById(m2)).delete_reason === null && lg2.length === 1 && lg2[0].change_summary === '删除模型', J({ r2, lg2 }));
            const before = await stateSnapshot();
            const r3 = await api('DELETE', `/api/models/${m1}`, adminTok, {});
            const r4 = await api('DELETE', '/api/models/99999999', adminTok, {});
            check('删除：已删除 / 不存在 → 404「模型不存在或已删除」，零写入', r3.status === 404 && r3.body.error === '模型不存在或已删除' && r4.status === 404 && r4.body.error === '模型不存在或已删除' && (await stateSnapshot()) === before, J([r3, r4]));
            const r5 = await api('DELETE', `/api/models/${m1}`, undefined, {});
            check('删除：未登录 → 401（中间件，不进锁）', r5.status === 401, J(r5));
            probeClean('删除基本');
        }

        // ===== 2. 删除带伴生（级联 + 清关系覆盖主表、活跃伴生行、已删伴生行）=====
        {
            const pName = nm('delc_df'); const cName = nm('delc_change_di');
            const P = await insertRow({ table_name: pName, dim_config: cfgOn(cName), status: 'ONLINE' });
            const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P, status: 'ONLINE' });
            const D = await insertRow({ table_name: nm('delc_old_di'), config_mode: 'companion', companion_of: P, is_deleted: 1, delete_reason: '主表取消变更追踪' });
            const U = await insertRow({ table_name: nm('delc_unrelated') });
            await addLinks(P, 2); await addLinks(C, 1); await addLinks(D, 1); await addLinks(U, 1);
            const revs0 = [(await rowById(P)).config_rev, (await rowById(C)).config_rev];
            const dim0 = (await rowById(P)).dim_config;
            const r = await api('DELETE', `/api/models/${P}`, adminTok, { reason: 'mc-c1b2-casc' });
            const [pr, cr, dr] = [await rowById(P), await rowById(C), await rowById(D)];
            check('删除带伴生：200', r.status === 200 && r.body.message === '模型已删除', J(r));
            check('删除带伴生：P 软删；活跃伴生行 C 同事务级联软删（delete_reason = 主表被删除、deleted_by = 操作人）；历史已删伴生行 D 不动（原因「主表取消变更追踪」保留）', pr.is_deleted === 1 && cr.is_deleted === 1 && cr.delete_reason === '主表被删除' && cr.deleted_by === fx.ADMIN_ID && dr.is_deleted === 1 && dr.delete_reason === '主表取消变更追踪', J([pr.is_deleted, cr.delete_reason, dr.delete_reason]));
            check('删除带伴生：P、C、D 的实现对象关系全部清掉（2+1+1 → 0），无关模型 U 的关系保留', (await linkCount(P)) === 0 && (await linkCount(C)) === 0 && (await linkCount(D)) === 0 && (await linkCount(U)) === 1);
            check('删除带伴生：只有 P 写 1 条 DELETE 日志；级联软删的伴生行不写日志（现状）', (await logActions(P)) === 'DELETE' && (await logActions(C)) === '' && (await logActions(D)) === '');
            check('删除带伴生：P 的 dim_config 与 config_rev 都不变（删除不改主表配置、不增版）；伴生行 config_rev 不变', pr.dim_config === dim0 && pr.config_rev === revs0[0] && cr.config_rev === revs0[1]);
            probeClean('删除带伴生');
        }

        // ===== 3. 伴生目标 → 409 COMPANION_MANAGED_BY_PARENT（零写入；主表 dim_config / config_rev 不变，证「回写主表」写点已删）=====
        {
            for (const enabled of [true, false]) {
                const pName = nm(`delt${enabled ? 1 : 0}_df`);
                const P = await insertRow({ table_name: pName, dim_config: enabled ? cfgOn(nm('delt_chg')) : cfgOff(nm('delt_chg')) });
                const C = await insertRow({ table_name: nm(`delt${enabled ? 1 : 0}_chg`), config_mode: 'companion', companion_of: P });
                await addLinks(C, 1);
                const before = await stateSnapshot();
                const p0 = await rowById(P);
                const r = await api('DELETE', `/api/models/${C}`, adminTok, { force: true, reason: 'mc' });
                const p1 = await rowById(P);
                check(`伴生目标删除（changeTracking.enabled=${enabled}）：409 COMPANION_MANAGED_BY_PARENT，error 与 message 同文且点名主表（${pName}）与 id`, r.status === 409 && r.body && r.body.code === 'COMPANION_MANAGED_BY_PARENT' && r.body.message === r.body.error && r.body.message.includes(pName) && r.body.message.includes(`id ${P}`) && r.body.message.includes('不能单独删除'), J(r));
                check(`伴生目标删除（enabled=${enabled}）：零写入——快照不变；主表 dim_config 与 config_rev 一字未动（不再回写 changeTracking.enabled、不增版）；伴生行未删、关系仍在`, (await stateSnapshot()) === before && p1.dim_config === p0.dim_config && p1.config_rev === p0.config_rev && ctOf(p1).enabled === enabled && (await rowById(C)).is_deleted === 0 && (await linkCount(C)) === 1, J({ p0: [p0.config_rev, p0.dim_config], p1: [p1.config_rev, p1.dim_config] }));
            }
            // 主表行读不到时只写 id
            const orphan = await insertRow({ table_name: nm('delt_orphan'), config_mode: 'companion', companion_of: 987654321 });
            const ro = await api('DELETE', `/api/models/${orphan}`, adminTok, {});
            check('伴生目标删除（主表行读不到）：409，文案只写主表 id（987654321）', ro.status === 409 && ro.body.code === 'COMPANION_MANAGED_BY_PARENT' && ro.body.message.includes('主表（id 987654321）'), J(ro));
            probeClean('伴生目标删除');
        }

        // ===== 4. 目录页 DELETE 无请求体，沿用默认软删除 =====
        {
            const id = await insertRow({ table_name: nm('del_bodyless') });
            const result = await api('DELETE', `/api/models/${id}`, adminTok);
            const after = await rowById(id);
            check('无请求体删除：200，软删除保留模型行和空原因', result.status === 200 && after.is_deleted === 1 && after.delete_reason === null, J({ result, after }));
            probeClean('无请求体删除');
        }

        // ===== 5. 删除权限 =====
        {
            const mNo = await insertRow({ table_name: nm('perm_no'), created_by_id: 1, tech_owner: 'mc_someone' });
            const before = await stateSnapshot();
            const r1 = await api('DELETE', `/api/models/${mNo}`, userTok, {});
            check('权限：user 角色且既非创建者也非技术负责人 → 403「权限不足…」，零写入', r1.status === 403 && /权限不足：只有技术负责人或创建者可以删除此模型/.test(r1.body.error) && (await stateSnapshot()) === before, J(r1));
            const mCreator = await insertRow({ table_name: nm('perm_creator'), created_by_id: fx.CONTACT_ID, tech_owner: 'mc_someone' });
            const r2 = await api('DELETE', `/api/models/${mCreator}`, userTok, {});
            check('权限：创建者（created_by_id = 本人）→ 200', r2.status === 200 && (await rowById(mCreator)).is_deleted === 1, J(r2));
            const mTech = await insertRow({ table_name: nm('perm_tech'), created_by_id: 1, tech_owner: contactName });
            const r3 = await api('DELETE', `/api/models/${mTech}`, userTok, {});
            check('权限：技术负责人（tech_owner = 本人显示名）→ 200', r3.status === 200 && (await rowById(mTech)).is_deleted === 1, J({ r3, contactName }));
            const mPub = await insertRow({ table_name: nm('perm_pub'), created_by_id: 1, tech_owner: 'mc_someone' });
            const r4 = await api('DELETE', `/api/models/${mPub}`, pubTok, {});
            check('权限：publisher 免检 → 200', r4.status === 200 && (await rowById(mPub)).is_deleted === 1, J(r4));
            const mV = await insertRow({ table_name: nm('perm_viewer') });
            const before2 = await stateSnapshot();
            const r5 = await api('DELETE', `/api/models/${mV}`, viewerTok, {});
            check('权限：viewer → 403（requireNonViewer 中间件，不进锁），零写入', r5.status === 403 && (await stateSnapshot()) === before2, J(r5));
            probeClean('删除权限');
        }

        // ===== 6. 恢复基本 =====
        {
            const m = await insertRow({ table_name: nm('res_basic'), layer: 'ODS', is_deleted: 1, delete_reason: '范围调整', status: 'DEVELOPING', config_rev: 3 });
            await dbRun("UPDATE data_models SET deleted_by = 1 WHERE id = ?", [m]);
            await addLinks(m, 2);
            await dbRun("INSERT INTO model_change_logs (model_id, model_name, action, change_type, change_summary, operator_id, operator_name) VALUES (?, ?, 'DELETE', 'full_delete', 'old', 1, 'mc')", [m, nm('res_basic')]);
            const r = await api('POST', `/api/models/${m}/restore`, adminTok, {});
            const row = await rowById(m);
            check('恢复：200，响应 { id, table_name, restored: true, already_restored: false, message: 模型恢复成功, companion: { action: none } }（原形状只追加 companion）',
                r.status === 200 && r.body.id === m && r.body.table_name === nm('res_basic') && r.body.restored === true && r.body.already_restored === false && r.body.message === '模型恢复成功' && J(r.body.companion) === J({ action: 'none', id: null }) && J(Object.keys(r.body).sort()) === J(['already_restored', 'companion', 'id', 'message', 'restored', 'table_name']), J(r));
            check('恢复：is_deleted = 0、deleted_at / deleted_by / delete_reason 清空、status 不变、config_rev 恰 +1（3 → 4，恢复恒增版）', row.is_deleted === 0 && row.deleted_at === null && row.deleted_by === null && row.delete_reason === null && row.status === 'DEVELOPING' && row.config_rev === 4, J(row));
            const lg = (await logRows(m)).filter((x) => x.action === 'RESTORE');
            check('恢复：恰 1 条 RESTORE 日志（restore、摘要「恢复软删除模型（保留原ID）」、before.is_deleted = 1、after.is_deleted = 0、操作人）', lg.length === 1 && lg[0].change_type === 'restore' && lg[0].change_summary === '恢复软删除模型（保留原ID）' && JSON.parse(lg[0].before_value).is_deleted === 1 && JSON.parse(lg[0].after_value).is_deleted === 0 && lg[0].operator_id === fx.ADMIN_ID, J(lg));
            check('恢复：软删除期间残留的实现对象关系被清（2 → 0，不复活）', (await linkCount(m)) === 0);
            const logsN = (await logRows(m)).length;
            const r2 = await api('POST', `/api/models/${m}/restore`, adminTok, {});
            check('恢复（幂等重放）：200 already_restored = true、restored = false，config_rev 不变（4）、没有新日志', r2.status === 200 && r2.body.already_restored === true && r2.body.restored === false && r2.body.message === '模型已处于恢复状态' && (await rowById(m)).config_rev === 4 && (await logRows(m)).length === logsN, J(r2));
            probeClean('恢复基本');
        }

        // ===== 7. 恢复拒绝 =====
        {
            const compP = await insertRow({ table_name: nm('resrej_df'), dim_config: cfgOn(nm('resrej_chg')), is_deleted: 1, delete_reason: '用户删除' });
            const compC = await insertRow({ table_name: nm('resrej_chg'), config_mode: 'companion', companion_of: compP, is_deleted: 1, delete_reason: '主表被删除' });
            await addLinks(compC, 1);
            const before = await stateSnapshot();
            const r1 = await api('POST', `/api/models/${compC}/restore`, adminTok, {});
            check('恢复伴生表本身：409 COMPANION_MANAGED_BY_PARENT（message 同 error、点名主表与「不能单独恢复」），零写入（伴生行仍已删、关系仍在）', r1.status === 409 && r1.body.code === 'COMPANION_MANAGED_BY_PARENT' && r1.body.message === r1.body.error && r1.body.message.includes(nm('resrej_df')) && r1.body.message.includes('不能单独恢复') && (await stateSnapshot()) === before, J(r1));
            const r2 = await api('POST', '/api/models/99999999/restore', adminTok, {});
            check('恢复不存在的模型：404 MODEL_NOT_FOUND', r2.status === 404 && r2.body.code === 'MODEL_NOT_FOUND' && r2.body.error === '模型不存在', J(r2));
            const r3 = await api('POST', '/api/models/abc/restore', adminTok, {});
            const r3b = await api('POST', '/api/models/0/restore', adminTok, {});
            check('恢复非法 id：400 INVALID_MODEL_ID（abc / 0）', r3.status === 400 && r3.body.code === 'INVALID_MODEL_ID' && r3b.status === 400 && r3b.body.code === 'INVALID_MODEL_ID', J([r3, r3b]));
            const mU = await insertRow({ table_name: nm('resrej_user'), is_deleted: 1 });
            const r4 = await api('POST', `/api/models/${mU}/restore`, userTok, {});
            const r5 = await api('POST', `/api/models/${mU}/restore`, pubTok, {});
            check('恢复权限：非 admin（user / publisher）→ 403（requireAdmin），模型仍已删除', r4.status === 403 && r5.status === 403 && (await rowById(mU)).is_deleted === 1, J([r4.status, r5.status]));
            const m = nm('resrej_Name'); const mid = await insertRow({ table_name: m, is_deleted: 1 }); const vid = await insertRow({ table_name: swapCase(m) });
            const before2 = await stateSnapshot();
            const r6 = await api('POST', `/api/models/${mid}/restore`, adminTok, {});
            check('恢复同名活跃（仅大小写不同）：409 MODEL_NAME_CONFLICT「同名活跃模型已存在（ID …），无法恢复」，零写入', r6.status === 409 && r6.body.code === 'MODEL_NAME_CONFLICT' && r6.body.error === `同名活跃模型已存在（ID ${vid}），无法恢复` && (await stateSnapshot()) === before2, J(r6));
            // C1f2 B3：活跃（未删除）的伴生行也回 409（先判伴生、后判 already_restored）；独立主表重复恢复仍 200 幂等
            const actP = await insertRow({ table_name: nm('resrej2_df'), dim_config: cfgOn(nm('resrej2_chg')) });
            const actC = await insertRow({ table_name: nm('resrej2_chg'), config_mode: 'companion', companion_of: actP });
            const before3 = await stateSnapshot();
            const r7 = await api('POST', `/api/models/${actC}/restore`, adminTok, {});
            check('恢复活跃（未删除）的伴生行：409 COMPANION_MANAGED_BY_PARENT（C1f2 B3，不再 200 already_restored），点名主表，零写入', r7.status === 409 && r7.body.code === 'COMPANION_MANAGED_BY_PARENT' && r7.body.message.includes(nm('resrej2_df')) && r7.body.message.includes('不能单独恢复') && (await stateSnapshot()) === before3, J(r7));
            const r8 = await api('POST', `/api/models/${actP}/restore`, adminTok, {});
            check('恢复活跃（未删除）的独立主表：仍 200 already_restored（幂等），零写入', r8.status === 200 && r8.body.already_restored === true && r8.body.restored === false && (await stateSnapshot()) === before3, J(r8));
            probeClean('恢复拒绝');
        }

        // ===== 8. 主表恢复的伴生情形（方案 §3.1.1「主表 P 恢复」五行）=====
        {
            const compCfg = (P, pname) => J({ configType: 'DWD_COMPANION', parentModelId: P, parentTableName: pname });
            // 8a 不需要伴生：P 配置关闭变更追踪 → 只恢复 P；已删的伴生行（原因「主表取消变更追踪」）不被复活
            {
                const pName = nm('s8a_df');
                const P = await insertRow({ table_name: pName, dim_config: cfgOff(nm('s8a_chg')), is_deleted: 1, delete_reason: '用户删除' });
                const D = await insertRow({ table_name: nm('s8a_chg'), config_mode: 'companion', companion_of: P, is_deleted: 1, delete_reason: '主表取消变更追踪' });
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                check('情形·不需要伴生（关闭变更追踪）：200，只恢复 P（companion.action = none）；companion_of = P 但不被保留的已删行 D 不复活', r.status === 200 && r.body.companion.action === 'none' && (await rowById(P)).is_deleted === 0 && (await rowById(D)).is_deleted === 1 && (await rowById(D)).delete_reason === '主表取消变更追踪', J(r));
                const P2 = await insertRow({ table_name: nm('s8a2_chg_di'), dim_config: cfgOn(), is_deleted: 1, delete_reason: '用户删除' });   // 缺省派生名 = 主表名（不以 _df 结尾）
                const r2 = await api('POST', `/api/models/${P2}/restore`, adminTok, {});
                const own = await rowsByName(nm('s8a2_chg_di'));
                // codex 73 M-1（主会话驳回，短路保留）：配置可达、与 syncCompanionTable 同口径、改 409 会让这样的 P 永久无法恢复——lifecycle.js 的短路处有三条理由注释
                const sameLogs = await logRows(P2); const sameKids = await dbAll('SELECT id FROM data_models WHERE companion_of = ?', [P2]);
                check('情形·预期伴生名与 P 自身表名相同（现状 syncCompanionTable 遇此跳过）：200，只恢复 P，没有再建同名伴生行、没有伴生行挂在 P 下、只有 P 自己一条 RESTORE 日志（无伴生日志）', r2.status === 200 && r2.body.companion.action === 'none' && r2.body.companion.id === null && own.length === 1 && own[0].id === P2 && ctOf(await rowById(P2)).companionModelId === undefined && sameKids.length === 0 && sameLogs.length === 1 && sameLogs[0].action === 'RESTORE', J({ r2, sameLogs, sameKids }));
                const P3 = await insertRow({ table_name: nm('s8a3_df'), dim_config: null, is_deleted: 1, delete_reason: '用户删除' });
                const r3 = await api('POST', `/api/models/${P3}/restore`, adminTok, {});
                check('情形·P 没有 dim_config：200，只恢复 P', r3.status === 200 && r3.body.companion.action === 'none', J(r3));
                probeClean('情形·不需要伴生');
            }
            // 8b 预期伴生行被 P 保留 → 同事务恢复（状态规则：P 为 ONLINE → 伴生 DEVELOPING；P 为 CREATED → CREATED）
            for (const [pStatus, wantStatus] of [['ONLINE', 'DEVELOPING'], ['CREATED', 'CREATED']]) {
                const tag = `s8b_${pStatus.toLowerCase()}`;
                const pName = nm(`${tag}_df`); const cName = nm(`${tag}_change_di`);
                const P = await insertRow({ table_name: pName, dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除', status: pStatus, table_comment: '主表注释', tech_owner: 'mc_tech_p', domain: 'MCDOMP', layer: 'DWD' });
                const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P, is_deleted: 1, delete_reason: '主表被删除', status: 'ONLINE', table_comment: '旧注释', tech_owner: 'old_tech', domain: 'OLDDOM', layer: 'ODS', dim_config: '{"old":1}' });
                await addLinks(C, 2);
                const c0 = await rowById(C);   // 恢复前整行（伴生 RESTORE 日志的 before_value 应与它一致，codex 73 L-1）
                const cRev0 = (await rowById(C)).config_rev; const pRev0 = (await rowById(P)).config_rev;
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                const [pr, cr] = [await rowById(P), await rowById(C)];
                check(`情形·被保留（P=${pStatus}）：200，companion = { action: restored, id: C }`, r.status === 200 && r.body.restored === true && J(r.body.companion) === J({ action: 'restored', id: C }), J(r));
                check(`情形·被保留（P=${pStatus}）：伴生行同事务恢复——is_deleted = 0、删除痕迹清空、companion_of = P、config_mode = companion、dim_config = companionConfig、注释 =「主表注释 - 变更追踪」、tech_owner / domain / layer 取主表、status = ${wantStatus}`,
                    cr.is_deleted === 0 && cr.deleted_at === null && cr.deleted_by === null && cr.delete_reason === null && cr.companion_of === P && cr.config_mode === 'companion' && cr.dim_config === compCfg(P, pName) && cr.table_comment === '主表注释 - 变更追踪' && cr.tech_owner === 'mc_tech_p' && cr.domain === 'MCDOMP' && cr.layer === 'DWD' && cr.status === wantStatus, J(cr));
                check(`情形·被保留（P=${pStatus}）：P 恢复 + config_rev 恰 +1；P 的 status 保持 ${pStatus}；伴生行 config_rev 不变（不增伴生行版本）；伴生行残留关系被清（2 → 0）`, pr.is_deleted === 0 && pr.config_rev === pRev0 + 1 && pr.status === pStatus && cr.config_rev === cRev0 && (await linkCount(C)) === 0);
                check(`情形·被保留（P=${pStatus}）：P 的 dim_config 簿记写回 changeTracking.companionModelId = C（其余配置不变）`, ctOf(pr).companionModelId === C && ctOf(pr).enabled === true && ctOf(pr).changeTableName === cName, J(ctOf(pr)));
                const [pl, cl] = [await logRows(P), await logRows(C)];
                check(`情形·被保留（P=${pStatus}）：P 一条 RESTORE 日志；伴生行一条 RESTORE 日志「随主表恢复变更追踪表」（restore，before.is_deleted = 1、after.is_deleted = 0）`, pl.length === 1 && pl[0].action === 'RESTORE' && cl.length === 1 && cl[0].action === 'RESTORE' && cl[0].change_type === 'restore' && cl[0].change_summary === '随主表恢复变更追踪表' && JSON.parse(cl[0].before_value).is_deleted === 1 && JSON.parse(cl[0].after_value).is_deleted === 0 && cl[0].model_name === cName, J({ pl, cl }));
                const cb = cl.length === 1 ? JSON.parse(cl[0].before_value) : {};
                check(`情形·被保留（P=${pStatus}）：伴生 RESTORE 日志的 before_value 是恢复前整行——被覆盖字段的旧值（status / dim_config / config_mode / table_comment / tech_owner / domain / layer / companion_of / delete_reason）都在，且与恢复前库内值一致、不同于恢复后的新值`,
                    ['status', 'dim_config', 'config_mode', 'table_comment', 'tech_owner', 'domain', 'layer', 'companion_of', 'delete_reason', 'is_deleted', 'config_rev'].every((k) => cb[k] === c0[k])
                    && cb.table_comment === '旧注释' && cb.tech_owner === 'old_tech' && cb.dim_config === '{"old":1}' && cb.status === 'ONLINE' && cb.dim_config !== cr.dim_config && cb.table_comment !== cr.table_comment, J({ cb, c0: [c0.status, c0.dim_config, c0.config_mode, c0.table_comment, c0.tech_owner] }));
            }
            probeClean('情形·被保留');
            // 8c 预期伴生名上有未删除的行 → 409 MODEL_NAME_CONFLICT，整体不恢复
            {
                const cName = nm('s8c_change_di');
                const P = await insertRow({ table_name: nm('s8c_df'), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除' });
                const A = await insertRow({ table_name: swapCase(cName) });   // 大小写变体的活跃行
                const before = await stateSnapshot();
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                check('情形·预期名上有未删除的行（大小写变体）：409 MODEL_NAME_CONFLICT「预期的变更追踪表名 … 上已有未删除的模型（id …），无法恢复」，P 仍已删除，零写入', r.status === 409 && r.body.code === 'MODEL_NAME_CONFLICT' && r.body.error === `预期的变更追踪表名 ${cName} 上已有未删除的模型（id ${A}），无法恢复` && (await rowById(P)).is_deleted === 1 && (await stateSnapshot()) === before, J(r));
            }
            // 8d 预期名上是已删除、但不被 P 保留 → 409 MC_COMPANION_NAME_BLOCKED（三种：原因不符 / 属于别的主表 / 非伴生独立模型）；以及大小写重名 → MC_NAME_AMBIGUOUS
            {
                const variants = [
                    ['删除原因不符（主表取消变更追踪）', (P) => ({ companion_of: P, delete_reason: '主表取消变更追踪', config_mode: 'companion' })],
                    ['属于别的主表（companion_of = Q，原因主表被删除）', (P, Q) => ({ companion_of: Q, delete_reason: '主表被删除', config_mode: 'companion' })],
                    ['非伴生的独立已删模型', () => ({ companion_of: null, delete_reason: '用户删除' })],
                ];
                for (let i = 0; i < variants.length; i++) {
                    const [label, mkExtra] = variants[i];
                    const cName = nm(`s8d${i}_change_di`);
                    const P = await insertRow({ table_name: nm(`s8d${i}_df`), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除' });
                    const Q = await insertRow({ table_name: nm(`s8d${i}_q_df`), dim_config: cfgOn(nm(`s8d${i}_q_chg`)), is_deleted: 1, delete_reason: '用户删除' });
                    const X = await insertRow(Object.assign({ table_name: cName, is_deleted: 1 }, mkExtra(P, Q)));
                    const before = await stateSnapshot();
                    const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                    check(`情形·预期名上已删但不被保留（${label}）：409 MC_COMPANION_NAME_BLOCKED「…被另一条已删除记录占用（id …）…请管理员先处理该行」，P 仍已删除，零写入（该行不被复活）`, r.status === 409 && r.body.code === 'MC_COMPANION_NAME_BLOCKED' && r.body.error.includes(`id ${X}`) && r.body.error.includes('请管理员先处理该行') && r.body.blocked_by && r.body.blocked_by.id === X && (await rowById(P)).is_deleted === 1 && (await rowById(X)).is_deleted === 1 && (await stateSnapshot()) === before, J(r));
                }
                const cName = nm('s8d9_change_di');
                const P = await insertRow({ table_name: nm('s8d9_df'), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除' });
                await insertRow({ table_name: cName, is_deleted: 1 }); await insertRow({ table_name: swapCase(cName), is_deleted: 1 });
                const before = await stateSnapshot();
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                check('情形·预期名上大小写重名两行：409 MC_NAME_AMBIGUOUS（同 register 响应形状：rows 列出 id / table_name / is_deleted），零写入', r.status === 409 && r.body.code === 'MC_NAME_AMBIGUOUS' && Array.isArray(r.body.rows) && r.body.rows.length === 2 && J(Object.keys(r.body.rows[0]).sort()) === J(['id', 'is_deleted', 'table_name']) && (await stateSnapshot()) === before, J(r));
            }
            probeClean('情形·拒绝');
            // 8e 预期名上没有任何行 → 同事务按「新建」规则建伴生行（状态规则同上）
            for (const [pStatus, wantStatus] of [['ONLINE', 'DEVELOPING'], ['DEVELOPING', 'DEVELOPING'], ['CREATED', 'CREATED']]) {
                const tag = `s8e_${pStatus.toLowerCase()}`;
                const pName = nm(`${tag}_df`); const cName = nm(`${tag}_change_di`);
                const P = await insertRow({ table_name: pName, dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除', status: pStatus, table_comment: '主表注释', tech_owner: 'mc_tech_p', biz_owner: 'mc_biz_p', domain: 'MCDOMP', layer: 'DWD' });
                const pRev0 = (await rowById(P)).config_rev;
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                const rows = await rowsByName(cName);
                const C = rows[0];
                if (C) createdIds.push(C.id);
                check(`情形·无行新建（P=${pStatus}）：200，companion = { action: created, id }，新建恰 1 行`, r.status === 200 && r.body.companion.action === 'created' && rows.length === 1 && r.body.companion.id === C.id, J(r));
                check(`情形·无行新建（P=${pStatus}）：新行 companion_of = P、config_mode = companion、layer / domain / tech_owner / biz_owner 取主表、update_cycle = di、category = general、注释「主表注释 - 变更追踪」、dim_config = companionConfig、created_by_id = 操作人、config_rev = 1、status = ${wantStatus}、未删除`,
                    !!C && C.companion_of === P && C.config_mode === 'companion' && C.layer === 'DWD' && C.domain === 'MCDOMP' && C.tech_owner === 'mc_tech_p' && C.biz_owner === 'mc_biz_p' && C.update_cycle === 'di' && C.category === 'general' && C.table_comment === '主表注释 - 变更追踪' && C.dim_config === compCfg(P, pName) && C.created_by_id === fx.ADMIN_ID && C.config_rev === 1 && C.status === wantStatus && C.is_deleted === 0, J(C));
                const pr = await rowById(P);
                check(`情形·无行新建（P=${pStatus}）：P 恢复 + config_rev 恰 +1、status 保持 ${pStatus}；P 的 dim_config 簿记写回 companionModelId = 新行 id`, pr.is_deleted === 0 && pr.config_rev === pRev0 + 1 && pr.status === pStatus && !!C && ctOf(pr).companionModelId === C.id, J(ctOf(pr)));
                const [pl, cl] = [await logRows(P), C ? await logRows(C.id) : []];
                check(`情形·无行新建（P=${pStatus}）：P 一条 RESTORE 日志；新行一条 CREATE 日志「随主表恢复新建变更追踪表」`, pl.length === 1 && pl[0].action === 'RESTORE' && cl.length === 1 && cl[0].action === 'CREATE' && cl[0].change_summary === '随主表恢复新建变更追踪表' && cl[0].before_value === null && JSON.parse(cl[0].after_value).table_name === cName, J({ pl, cl }));
            }
            probeClean('情形·新建');
            // 8f C1f2 B2：非 DWD 主表恢复只恢复主表（与保存只维护 DWD 伴生同口径，layer 先 toUpperCase 再比；本机库 layer 存小写）。
            //   续修 MED-3 口径：非 DWD 只禁止「新建伴生」——即使 dim_config 里 changeTracking.enabled = true，预期名上没有行时也只恢复主表（不新建、不写回 companionModelId）；
            //   删除时被级联软删、现被 P 保留的已删伴生行照常随 P 恢复（恢复 = 回到删除前状态）
            {
                const cases = [
                    ['ODS（大写）无伴生行', 'ODS', false, 'none'],
                    ['DIM 有被保留的已删伴生行', 'DIM', true, 'restored'],
                    ['ods（小写）无伴生行', 'ods', false, 'none'],
                    ['dim（小写）有被保留的已删伴生行', 'dim', true, 'restored'],
                    ['dwd（小写，正向对照）无伴生行', 'dwd', false, 'created'],
                ];
                for (let i = 0; i < cases.length; i++) {
                    const [label, layer, withHeld, wantAction] = cases[i];
                    const pName = nm(`s8f${i}_df`); const cName = nm(`s8f${i}_change_di`);
                    const P = await insertRow({ table_name: pName, layer, dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除', status: 'ONLINE' });
                    const C = withHeld ? await insertRow({ table_name: cName, layer, config_mode: 'companion', companion_of: P, is_deleted: 1, delete_reason: '主表被删除', status: 'ONLINE' }) : null;
                    const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                    const rows = await rowsByName(cName); rows.forEach((x) => createdIds.push(x.id));
                    const pr = await rowById(P);
                    if (wantAction === 'none') {
                        check(`恢复·非 DWD（${label}）：200，只恢复主表（companion.action = none）；预期名上没有行，不新建伴生行；主表 dim_config 不写 companionModelId`,
                            r.status === 200 && r.body.restored === true && r.body.companion.action === 'none' && r.body.companion.id === null && pr.is_deleted === 0 && ctOf(pr).companionModelId === undefined && rows.length === 0, J({ r, rows: rows.length }));
                    } else if (wantAction === 'restored') {
                        check(`恢复·非 DWD（${label}）：200，被保留的已删伴生行照常随 P 恢复（companion = { action: restored, id }，伴生行未删除、companion_of = P、状态取 P 状态规则），主表簿记写回 companionModelId`,
                            r.status === 200 && J(r.body.companion) === J({ action: 'restored', id: C }) && rows.length === 1 && rows[0].id === C && rows[0].is_deleted === 0 && rows[0].companion_of === P && rows[0].status === 'DEVELOPING' && ctOf(pr).companionModelId === C, J({ r, rows }));
                    } else {
                        check(`恢复·DWD 正向对照（${label}）：200，同事务新建伴生行（companion.action = created），主表簿记写回 companionModelId`, r.status === 200 && r.body.companion.action === 'created' && rows.length === 1 && ctOf(pr).companionModelId === rows[0].id, J({ r, rows: rows.length }));
                    }
                }
                // 全链（MED-3）：非 DWD 主表带活跃伴生 → HTTP 删除（伴生被级联软删，原因「主表被删除」）→ HTTP 恢复 → 伴生一起恢复
                for (const layer of ['ODS', 'dim']) {
                    const pName = nm(`s8g_${layer.toLowerCase()}_df`); const cName = nm(`s8g_${layer.toLowerCase()}_change_di`);
                    const P = await insertRow({ table_name: pName, layer, dim_config: cfgOn(cName), status: 'DEVELOPING' });
                    const C = await insertRow({ table_name: cName, layer, config_mode: 'companion', companion_of: P, status: 'DEVELOPING' });
                    const d = await api('DELETE', `/api/models/${P}`, adminTok, { reason: 'mc-c1f2 med3' });
                    const cDel = await rowById(C);
                    check(`全链·非 DWD（${layer}）删除：200，伴生行被级联软删（delete_reason = 主表被删除）`, d.status === 200 && cDel.is_deleted === 1 && cDel.delete_reason === '主表被删除', J({ d, cDel: [cDel.is_deleted, cDel.delete_reason] }));
                    const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                    const [pr, cr] = [await rowById(P), await rowById(C)];
                    check(`全链·非 DWD（${layer}）恢复：200，主表与伴生一起恢复（companion.action = restored，伴生 companion_of = P、未删除；没有多出伴生行）`,
                        r.status === 200 && J(r.body.companion) === J({ action: 'restored', id: C }) && pr.is_deleted === 0 && cr.is_deleted === 0 && cr.companion_of === P && (await rowsByName(cName)).length === 1, J(r));
                }
                probeClean('情形·非DWD');
            }
        }

        // ===== 9. 全链：删 P（伴生 C 级联删）→ 注册 C 名 409（C1b1 已测）→ 恢复 P，C 随之恢复（方案 §7 第 55 条后半）=====
        {
            const pName = nm('chain_df'); const cName = nm('chain_change_di');
            const pr = await api('POST', '/api/models', adminTok, regBody(pName, { dim_config: { dwdConfig: { changeTracking: { enabled: true, changeTableName: cName } } }, table_comment: '全链主表' }));
            if (pr.status === 200 && pr.body && Number.isInteger(pr.body.id)) createdIds.push(pr.body.id);
            const P = pr.body && pr.body.id;
            const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P, status: 'CREATED', table_comment: '全链主表 - 变更追踪' });
            await addLinks(C, 1);
            check('全链·夹具：注册主表 P（开启变更追踪）成功，伴生行 C 已挂在 P 下', pr.status === 200 && !!P, J(pr));
            const d = await api('DELETE', `/api/models/${P}`, adminTok, { reason: '全链' });
            check('全链·① 删除 P：200，C 级联软删（原因「主表被删除」），P 与 C 的关系清空', d.status === 200 && (await rowById(P)).is_deleted === 1 && (await rowById(C)).is_deleted === 1 && (await rowById(C)).delete_reason === '主表被删除' && (await linkCount(C)) === 0, J(d));
            const rg = await api('POST', '/api/models', adminTok, regBody(cName));
            check('全链·② 注册 C 的名字：409 NAME_HELD_BY_COMPANION（被主表保留，不物理删除）', rg.status === 409 && rg.body.code === 'NAME_HELD_BY_COMPANION' && (await rowById(C)) !== undefined, J(rg));
            await addLinks(C, 1);   // 模拟软删除期间 C 又残留了一条关系
            const rs = await api('POST', `/api/models/${P}/restore`, adminTok, {});
            const [pAfter, cAfter] = [await rowById(P), await rowById(C)];
            check('全链·③ 恢复 P：200，C 随之恢复（同一个 id、companion_of = P、未删除），残留关系被清', rs.status === 200 && J(rs.body.companion) === J({ action: 'restored', id: C }) && pAfter.is_deleted === 0 && cAfter.is_deleted === 0 && cAfter.companion_of === P && cAfter.id === C && (await linkCount(C)) === 0, J(rs));
            check('全链·③ 状态规则：P 注册时为 CREATED → 伴生行 CREATED；P 的 companionModelId 仍指向 C；config_rev：P 恢复 +1', cAfter.status === 'CREATED' && ctOf(pAfter).companionModelId === C && pAfter.config_rev === 2, J({ cAfter: cAfter.status, ct: ctOf(pAfter), rev: pAfter.config_rev }));
            const rg2 = await api('POST', '/api/models', adminTok, regBody(cName));
            check('全链·④ 恢复之后再注册 C 的名字：400 该表名已存在（C 是活跃行）', rg2.status === 400 && rg2.body.error === '该表名已存在', J(rg2));
            probeClean('全链');
        }

        // ===== 10. 故障注入（触发器）：HTTP 下的整体回滚 =====
        {
            const snapOf = async (ids) => J(await Promise.all(ids.map(async (id) => { const r = await rowById(id); return [r.id, r.is_deleted, r.delete_reason, r.config_rev, r.dim_config, r.status, await linkCount(id), (await logRows(id)).length]; })));
            // 10a 删除：级联软删落空（RAISE(IGNORE)）
            {
                const cName = nm('f10a_change_di');
                const P = await insertRow({ table_name: nm('f10a_df'), dim_config: cfgOn(cName) });
                const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P });
                await addLinks(P, 1); await addLinks(C, 1);
                await dbRun(`CREATE TRIGGER ${T_CASCADE} BEFORE UPDATE ON data_models WHEN instr(lower(OLD.table_name), '${PREFIX}f10a') = 1 AND NEW.delete_reason = '主表被删除' BEGIN SELECT RAISE(IGNORE); END`);
                const before = await snapOf([P, C]);
                const r = await api('DELETE', `/api/models/${P}`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_CASCADE}`);
                check('故障·删除级联软删落空（RAISE(IGNORE)）：500 MC_INVARIANT，整体回滚——P 未删、C 未删、关系仍在、没有 DELETE 日志（首条软删随事务撤销）', r.status === 500 && r.body.code === 'MC_INVARIANT' && (await snapOf([P, C])) === before, J(r));
                const r2 = await api('DELETE', `/api/models/${P}`, adminTok, {});
                check('故障·删除：回滚之后锁已释放、没有残留事务——去掉触发器后同一请求成功（200）', r2.status === 200 && (await rowById(P)).is_deleted === 1 && (await rowById(C)).is_deleted === 1, J(r2));
            }
            // 10b 删除：清关系落空（RAISE(IGNORE)，changes ≠ L）
            {
                const P = await insertRow({ table_name: nm('f10b_df') });
                await addLinks(P, 2);
                await dbRun(`CREATE TRIGGER ${T_LINKDEL} BEFORE DELETE ON model_impl_links WHEN OLD.model_id = ${P} BEGIN SELECT RAISE(IGNORE); END`);
                const before = await snapOf([P]);
                const r = await api('DELETE', `/api/models/${P}`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_LINKDEL}`);
                check('故障·删除清关系行数不符（RAISE(IGNORE)）：500 MC_INVARIANT，P 未删、关系仍在 2 条、无日志（整体回滚）', r.status === 500 && r.body.code === 'MC_INVARIANT' && (await snapOf([P])) === before, J(r));
            }
            // 10c 删除：DELETE 日志失败（RAISE(ABORT)）
            {
                const P = await insertRow({ table_name: nm('f10c_df') });
                await addLinks(P, 1);
                await dbRun(`CREATE TRIGGER ${T_LOGDEL} BEFORE INSERT ON model_change_logs WHEN NEW.action = 'DELETE' AND instr(lower(NEW.model_name), '${PREFIX}f10c') = 1 BEGIN SELECT RAISE(ABORT, 'mc-c1b2-logdel'); END`);
                const before = await snapOf([P]);
                const r = await api('DELETE', `/api/models/${P}`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_LOGDEL}`);
                check('故障·删除变更日志写入失败（RAISE(ABORT)）：500，整体回滚——P 未删、关系仍在（日志是事务内可等待写入，失败即回滚）', r.status === 500 && (await snapOf([P])) === before, J(r));
            }
            // 10d 恢复：新建伴生行失败（INSERT RAISE(ABORT)）
            {
                const cName = nm('f10d_change_di');
                const P = await insertRow({ table_name: nm('f10d_df'), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除', status: 'ONLINE' });
                await addLinks(P, 1);
                await dbRun(`CREATE TRIGGER ${T_CINS} BEFORE INSERT ON data_models WHEN instr(lower(NEW.table_name), '${PREFIX}f10d') = 1 BEGIN SELECT RAISE(ABORT, 'mc-c1b2-cins'); END`);
                const before = await snapOf([P]);
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_CINS}`);
                check('故障·恢复时新建伴生行失败（INSERT RAISE(ABORT)）：500 MODEL_RESTORE_FAILED，整体回滚——P 仍已删除、config_rev 不变、残留关系仍在、无 RESTORE 日志、没有伴生行', r.status === 500 && r.body.code === 'MODEL_RESTORE_FAILED' && (await snapOf([P])) === before && (await rowsByName(cName)).length === 0, J(r));
                const r2 = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                const created = (await rowsByName(cName))[0]; if (created) createdIds.push(created.id);
                check('故障·恢复：回滚之后锁已释放——去掉触发器后同一请求成功（200，新建伴生行）', r2.status === 200 && r2.body.companion.action === 'created', J(r2));
            }
            // 10e 恢复：恢复伴生行失败（UPDATE RAISE(ABORT)）
            {
                const cName = nm('f10e_change_di');
                const P = await insertRow({ table_name: nm('f10e_df'), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除' });
                const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P, is_deleted: 1, delete_reason: '主表被删除' });
                await addLinks(C, 1);
                await dbRun(`CREATE TRIGGER ${T_CUPD} BEFORE UPDATE ON data_models WHEN OLD.id = ${C} AND OLD.is_deleted = 1 AND NEW.is_deleted = 0 BEGIN SELECT RAISE(ABORT, 'mc-c1b2-cupd'); END`);
                const before = await snapOf([P, C]);
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_CUPD}`);
                check('故障·恢复时恢复伴生行失败（UPDATE RAISE(ABORT)）：500 MODEL_RESTORE_FAILED，整体回滚——P 与 C 都仍已删除、config_rev 不变、C 的关系仍在、无日志', r.status === 500 && r.body.code === 'MODEL_RESTORE_FAILED' && (await snapOf([P, C])) === before, J(r));
            }
            // 10f 恢复：清 P 残留关系落空（RAISE(IGNORE)）→ MC_INVARIANT
            {
                const P = await insertRow({ table_name: nm('f10f_df'), is_deleted: 1, delete_reason: '用户删除' });
                await addLinks(P, 2);
                await dbRun(`CREATE TRIGGER ${T_LINKDEL} BEFORE DELETE ON model_impl_links WHEN OLD.model_id = ${P} BEGIN SELECT RAISE(IGNORE); END`);
                const before = await snapOf([P]);
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_LINKDEL}`);
                check('故障·恢复清残留关系行数不符（RAISE(IGNORE)）：500 MC_INVARIANT，P 仍已删除、config_rev 不变、关系仍在 2 条、无日志', r.status === 500 && r.body.code === 'MC_INVARIANT' && (await snapOf([P])) === before, J(r));
            }
            // 10g 恢复：RESTORE 日志失败（RAISE(ABORT)）
            {
                const P = await insertRow({ table_name: nm('f10g_df'), is_deleted: 1, delete_reason: '用户删除' });
                await dbRun(`CREATE TRIGGER ${T_LOGRES} BEFORE INSERT ON model_change_logs WHEN NEW.action = 'RESTORE' AND instr(lower(NEW.model_name), '${PREFIX}f10g') = 1 BEGIN SELECT RAISE(ABORT, 'mc-c1b2-logres'); END`);
                const before = await snapOf([P]);
                const r = await api('POST', `/api/models/${P}/restore`, adminTok, {});
                await dbRun(`DROP TRIGGER ${T_LOGRES}`);
                check('故障·恢复变更日志写入失败（RAISE(ABORT)）：500 MODEL_RESTORE_FAILED，P 仍已删除、config_rev 不变（整体回滚）', r.status === 500 && r.body.code === 'MODEL_RESTORE_FAILED' && (await snapOf([P])) === before, J(r));
            }
            await dropTriggers();
            probeClean('故障注入');
        }

        // ===== 11. 并发：同一目标的两个并发请求被锁串行化 =====
        {
            const m = await insertRow({ table_name: nm('conc_del') });
            await addLinks(m, 1);
            const [a, b] = await Promise.all([api('DELETE', `/api/models/${m}`, adminTok, { reason: 'c1' }), api('DELETE', `/api/models/${m}`, adminTok, { reason: 'c2' })]);
            const sts = [a.status, b.status].sort();
            check('并发·两个同时 DELETE 同一模型：恰一个 200、另一个 404（串行化，没有双重删除）；DELETE 日志恰 1 条', J(sts) === J([200, 404]) && (await logActions(m)) === 'DELETE', J([a, b]));
            const cName = nm('conc_res_change_di');
            const P = await insertRow({ table_name: nm('conc_res_df'), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除' });
            const [c, d] = await Promise.all([api('POST', `/api/models/${P}/restore`, adminTok, {}), api('POST', `/api/models/${P}/restore`, adminTok, {})]);
            const created = await rowsByName(cName); for (const x of created) createdIds.push(x.id);
            check('并发·两个同时 restore 同一模型：恰一个 restored = true、另一个 already_restored = true；伴生行只新建 1 行；config_rev 恰 +1（1 → 2）；RESTORE 日志恰 1 条', [c.body.restored, d.body.restored].sort().join() === 'false,true' && [c.body.already_restored, d.body.already_restored].sort().join() === 'false,true' && created.length === 1 && (await rowById(P)).config_rev === 2 && (await logActions(P)) === 'RESTORE', J([c, d]));
            probeClean('并发');
        }

        // ===== 11b. 交叉真并发（冻结记录 516 行 §7-40：删除、恢复、注册共用同一把互斥量）=====
        //   组 A / C 只核串行语义；跨模块互斥量由组 B 时序 + verify-model-restore-api.js 的静态核对（server.js 把同一个 mcWriteLock 传给 createRegister / createLifecycle，两模块只用 writeLock.scoped）证明。
        //   每组 Promise.all 两个不同操作的并发请求，重复 4 轮；断言：结果只能是两种串行顺序之一（逐组写出）、E / C 名上恰 1 行（不区分大小写）、没有 500 / MC_INVARIANT / MC_LOCK_BUSY、探针无违规。
        {
            const ROUNDS = 4;
            const seenA = {}; const seenB = {}; const seenC = {};   // 各组实际出现的结果组合计数（只做信息输出，合法性由 check 断言）
            const tally = (m, k) => { m[k] = (m[k] || 0) + 1; };
            const bad5xx = (rs) => rs.some((x) => x.status >= 500 || (x.body && (x.body.code === 'MC_INVARIANT' || x.body.code === 'MC_LOCK_BUSY' || x.body.code === 'MC_TX_BUSY')));
            const trackReg = (r) => { if (r.status === 200 && r.body && Number.isInteger(r.body.id)) createdIds.push(r.body.id); };
            // 组 A：DELETE P ‖ restore P。P 带活跃（或被保留）伴生行 C 与关系
            //   A1（P 起始未删除）：串行顺序 ① restore 先 → restore 200 already_restored、delete 200，最终 P 与 C 都已删除；② delete 先 → delete 200，restore 200 restored（C 随之恢复），最终 P 与 C 都活跃、P config_rev +1。
            //   A2（P 起始已删除、C 被保留）：串行顺序 ① restore 先 → restore 200 restored（C 恢复）、delete 200，最终都已删除；② delete 先 → delete 404（已删除）、restore 200 restored，最终都活跃。
            for (let rd = 0; rd < ROUNDS; rd++) {
                for (const startDeleted of [false, true]) {
                    const tag = `x_a${startDeleted ? 2 : 1}_${rd}`;
                    const cName = nm(`${tag}_change_di`);
                    const P = await insertRow({ table_name: nm(`${tag}_df`), dim_config: cfgOn(cName), status: 'ONLINE', is_deleted: startDeleted ? 1 : 0, delete_reason: startDeleted ? '用户删除' : null });
                    const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P, status: 'ONLINE', is_deleted: startDeleted ? 1 : 0, delete_reason: startDeleted ? '主表被删除' : null });
                    await addLinks(startDeleted ? P : C, 1);
                    const rev0 = (await rowById(P)).config_rev;
                    const [d, r] = await Promise.all([api('DELETE', `/api/models/${P}`, adminTok, { reason: 'x' }), api('POST', `/api/models/${P}/restore`, adminTok, {})]);
                    const [pr, cr] = [await rowById(P), await rowById(C)];
                    const bothDeleted = pr.is_deleted === 1 && cr.is_deleted === 1; const bothActive = pr.is_deleted === 0 && cr.is_deleted === 0;
                    tally(seenA, `${startDeleted ? 'A2' : 'A1'}:${d.status}/${r.body && r.body.already_restored}/${pr.is_deleted}`);
                    let legal;
                    if (!startDeleted) {
                        legal = (d.status === 200 && r.status === 200 && r.body.already_restored === true && bothDeleted)
                            || (d.status === 200 && r.status === 200 && r.body.restored === true && bothActive && pr.config_rev === rev0 + 1);
                    } else {
                        legal = (r.status === 200 && r.body.restored === true && d.status === 200 && bothDeleted)
                            || (d.status === 404 && r.status === 200 && r.body.restored === true && bothActive && pr.config_rev === rev0 + 1);
                    }
                    check(`交叉并发·DELETE ‖ restore（${startDeleted ? 'P 起始已删除' : 'P 起始未删除'}，第 ${rd + 1} 轮）：结果只能是两种串行顺序之一，P 与伴生行 C 状态一致（同删或同活），无 500 / MC_INVARIANT`, legal && !bad5xx([d, r]), J({ d: [d.status, d.body && d.body.code], r: [r.status, r.body && (r.body.restored)], p: [pr.is_deleted, pr.config_rev], c: cr.is_deleted }));
                    check(`交叉并发·DELETE ‖ restore（${startDeleted ? '起始已删除' : '起始未删除'}，第 ${rd + 1} 轮）：关系没有复活（P 与 C 终态为已删除时关系 0 条）`, !bothDeleted || ((await linkCount(P)) === 0 && (await linkCount(C)) === 0), J({ p: await linkCount(P), c: await linkCount(C) }));
                }
            }
            results.push(`  ℹ️ 交叉并发组 A 实际出现的结果组合（delete 状态 / restore 的 already_restored / P 终态已删）：${J(seenA)}`);
            probeClean('交叉并发·DELETE ‖ restore');
            // 组 B：注册 E 名 ‖ 恢复 P（CREATE_COMPANION 分支，E 名上起始无行）
            //   串行顺序 ① 注册先 → 注册 200（独立活跃行占住 E 名）、恢复 409 MODEL_NAME_CONFLICT（预期名上有未删除的行）、P 仍已删除；② 恢复先 → 恢复 200 created（伴生行占 E 名）、注册 400 该表名已存在。
            for (let rd = 0; rd < ROUNDS; rd++) {
                const tag = `x_b_${rd}`;
                const eName = nm(`${tag}_change_di`);
                const P = await insertRow({ table_name: nm(`${tag}_df`), dim_config: cfgOn(eName), is_deleted: 1, delete_reason: '用户删除', status: 'ONLINE' });
                const [g, r] = await Promise.all([api('POST', '/api/models', adminTok, regBody(eName)), api('POST', `/api/models/${P}/restore`, adminTok, {})]);
                trackReg(g);
                const rows = await rowsByName(eName); for (const x of rows) createdIds.push(x.id);
                const pr = await rowById(P);
                tally(seenB, `${g.status}/${r.status}`);
                const legal = (g.status === 200 && r.status === 409 && r.body.code === 'MODEL_NAME_CONFLICT' && pr.is_deleted === 1 && rows.length === 1 && rows[0].companion_of === null)
                    || (r.status === 200 && r.body.companion.action === 'created' && g.status === 400 && g.body.error === '该表名已存在' && pr.is_deleted === 0 && rows.length === 1 && rows[0].companion_of === P);
                check(`交叉并发·注册 E 名 ‖ 恢复 P（CREATE_COMPANION，第 ${rd + 1} 轮）：结果只能是「注册 200 + 恢复 409 MODEL_NAME_CONFLICT（P 仍已删）」或「恢复 200 created + 注册 400 该表名已存在」，E 名上恰 1 行，无 500 / MC_INVARIANT`, legal && !bad5xx([g, r]), J({ g: [g.status, g.body && (g.body.code || g.body.error)], r: [r.status, r.body && (r.body.code || (r.body.companion && r.body.companion.action))], rows: rows.length }));
            }
            results.push(`  ℹ️ 交叉并发组 B 实际出现的结果组合（注册状态 / 恢复状态）：${J(seenB)}`);
            probeClean('交叉并发·注册 E 名 ‖ 恢复');
            // 组 C：注册 C 名 ‖ 恢复 P（被保留分支，C 为被 P 保留的已删伴生行）
            //   串行顺序 ① 注册先 → 注册 409 NAME_HELD_BY_COMPANION（被保留，不物理删除）、恢复 200 restored（C 恢复）；② 恢复先 → 恢复 200 restored（C 已活跃）、注册 400 该表名已存在。C 名上恰 1 行且仍是原 C（id 不变）。
            for (let rd = 0; rd < ROUNDS; rd++) {
                const tag = `x_c_${rd}`;
                const cName = nm(`${tag}_change_di`);
                const P = await insertRow({ table_name: nm(`${tag}_df`), dim_config: cfgOn(cName), is_deleted: 1, delete_reason: '用户删除', status: 'ONLINE' });
                const C = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: P, is_deleted: 1, delete_reason: '主表被删除', status: 'ONLINE' });
                const [g, r] = await Promise.all([api('POST', '/api/models', adminTok, regBody(cName)), api('POST', `/api/models/${P}/restore`, adminTok, {})]);
                trackReg(g);
                const rows = await rowsByName(cName); for (const x of rows) createdIds.push(x.id);
                tally(seenC, `${g.status}/${r.status}`);
                const legal = r.status === 200 && r.body.companion.action === 'restored' && r.body.companion.id === C && rows.length === 1 && rows[0].id === C && rows[0].is_deleted === 0
                    && ((g.status === 409 && g.body.code === 'NAME_HELD_BY_COMPANION') || (g.status === 400 && g.body.error === '该表名已存在'));
                check(`交叉并发·注册 C 名 ‖ 恢复 P（被保留分支，第 ${rd + 1} 轮）：恢复恒 200 restored（C 随之恢复），注册只能是 409 NAME_HELD_BY_COMPANION（注册先）或 400 该表名已存在（恢复先）；C 名上恰 1 行且仍是原 C，无 500 / MC_INVARIANT`, legal && !bad5xx([g, r]), J({ g: [g.status, g.body && (g.body.code || g.body.error)], r: [r.status, r.body && (r.body.code || (r.body.companion && r.body.companion.action))], rows: rows.map((x) => [x.id, x.is_deleted]) }));
            }
            results.push(`  ℹ️ 交叉并发组 C 实际出现的结果组合（注册状态 / 恢复状态）：${J(seenC)}`);
            probeClean('交叉并发·注册 C 名 ‖ 恢复');
        }

        const claim = await api('POST', '/api/claim', adminTok, { id: 1 });
        check('C7 领取路径与正向探针解耦，返回通用 404', claim.status === 404 && claim.body?.error === 'API endpoint not found', J(claim));

        // （源码口径的静态核对——删除 / 恢复路由是薄壳、待入锁名单不含这两个键、lifecycle.js 的 NOCASE 落点与不调用路由级清关系助手、utils/model-restore.js 已删除——
        //   放在 verify-model-restore-api.js 里：本脚本不读源码，免得多登记一个 SOURCE_READERS。）

        // ===== 全程：整份日志（偏移 0）再核一次 =====
        {
            const whole = readProbeLines(PROBE_FILE, 0);
            check('全程（整份日志）：探针日志可读且无坏行', !whole.err && whole.bad === 0, whole.err || `bad=${whole.bad}`);
            check('全程（整份日志）：无任何 violation', whole.lines.filter((l) => l.kind === 'violation').length === 0, J(whole.lines.filter((l) => l.kind === 'violation').slice(0, 2)));
            check('全程（整份日志）：没有 DELETE /api/models/:id、POST /api/models/:id/restore 的 pending 行', whole.lines.filter((l) => l.kind === 'pending' && KEYS2.includes(l.key)).length === 0, J(whole.lines.filter((l) => l.kind === 'pending' && KEYS2.includes(l.key)).slice(0, 2)));
            const dist = {};
            for (const l of whole.lines) dist[l.kind] = (dist[l.kind] || 0) + 1;
            results.push(`  ℹ️ 探针日志 kind 分布：${J(dist)}`);
        }
    } catch (e) {
        check('e2e 执行异常', false, e.message + '\n' + (e.stack || ''));
    } finally {
        try {
            const ce = await cleanup();
            if (ce.length) check('清理夹具', false, ce.join('；'));
            const left = await dbAll('SELECT id FROM data_models WHERE instr(lower(table_name), ?) = 1', [PREFIX]).catch(() => [{ id: -1 }]);
            check('清理后：本轮命名空间内没有残留行', left.length === 0, J(left.slice(0, 3)));
        } catch (e) { check('清理夹具', false, '清理自身异常：' + (e && e.message)); }
        if (fail > 0 && PROBE_FILE) {
            try { fs.copyFileSync(PROBE_FILE, path.join(tmpDir, 'mc-write-probe.jsonl')); tmpUsed = true; } catch (_) { /* 取证副本失败不影响判定 */ }
        }
        try { await fx.teardown(); } catch (e) { check('teardown（收掉自起实例；实例停止时的探针收口点有 violation 也会在这里抛）', false, e.message); }
        if (!tmpUsed && fail === 0) {
            try { for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f)); fs.rmdirSync(tmpDir); } catch (_) { /* 清理失败：留给系统临时目录 */ }
        } else results.push(`  ℹ️ 失败现场保留：${tmpDir}`);
    }

    console.log('─────── #121 C1b2 删除 / 恢复入锁 HTTP e2e 结果 ───────');
    results.forEach((l) => console.log(l));
    console.log(`\n总判定：${fail === 0 ? '✅ PASS' : '❌ FAIL'}（${pass} 通过 / ${fail} 失败）`);
    console.log(`verify-mc-c1b2-delete-restore-http PASS=${pass} FAIL=${fail}`);
    fx.finish(fail === 0 ? 0 : 1);   // 收尾：teardown 之后设退出码 + 10 秒 unref 兜底（不直接 process.exit：Node v24 / Windows 上 fetch 刚完成就 exit 会触发 libuv 断言）
})().catch(async (e) => {
    console.error('verify-mc-c1b2-delete-restore-http 启动失败：', e && e.stack || e);
    try { await fx.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

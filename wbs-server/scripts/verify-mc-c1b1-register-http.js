/**
 * #121 C1b1 verify e2e：注册（POST /api/models）与批量注册（POST /api/models/batch）入共用写锁后的真实 HTTP 驱动 + 测试期运行时持锁探针核对。
 *
 * 口径（冻结记录六-2、方案 §3.0 / §3.1.1）：锁内 BEGIN 之前预检（不区分大小写读同名行，只读）→ 事务内只写。
 *   INSERT（无同名行）· EXISTS（同名未删除 → 400「该表名已存在」）· HELD（同名已删除伴生行被主表保留 → 409 NAME_HELD_BY_COMPANION，零写入、不物理删除）·
 *   AMBIGUOUS（≥2 行大小写重名 → 409 MC_NAME_AMBIGUOUS）· REPLACE（同名已删除、不被保留 → 条件 DELETE + 清旧行关系（核行数）+ INSERT + CREATE 日志，一个事务）。
 *   批量注册：每行一次锁、逐行事务；同名（不论是否删除、不区分大小写）一律拒绝，不替换。
 *
 * （#121 C5a / #241 追加 14b 组：注册与批量注册拒绝源系统 / 表描述 / 源表名里的换行与控制字符。）
 * 用例分组：0 进程内单元（保留判定纯函数）· 1 INSERT · 2 EXISTS · 3 REPLACE · 4 HELD（走真实删除级联造伴生行 + 直接造行的变体）· 5 不保留的反例 → REPLACE ·
 *   6 AMBIGUOUS · 7 故障注入（触发器：INSERT RAISE(ABORT) / INSERT RAISE(IGNORE) / 关系 DELETE RAISE(IGNORE) / 变更日志 RAISE(ABORT)）整体回滚 ·
 *   8 预检不开事务（外部连接持 BEGIN IMMEDIATE，EXISTS / HELD / AMBIGUOUS 三例 3 秒内返回）· 9 并发（同名 / 仅大小写不同 / 同名替换）·
 *   10 批量（混合一批 + 逐行事务 + 故障行）· 11 恢复同名口径 · 12 GET /api/models/check · 13 伴生按名查找（save-version 开启变更追踪）· 14 源码口径（NOCASE 落点）· 15 探针正向对照。
 *   每个用例组之后读被测实例的探针日志（偏移之后追加的行）：① 没有 kind = violation 的行；② 没有 POST /api/models、POST /api/models/batch 的 pending 行。
 *   命名空间每轮独立：夹具表名前缀 mcb1<RUN_ID>_（全小写；大小写变体只改前缀之后的部分）、触发器名带 RUN_ID，触发器 WHEN 用 instr(…) = 1 字面前缀比较；清理按本轮记录的模型 id 删，
 *   另按本轮唯一前缀兜底扫一遍（不区分大小写，覆盖批量注册 / 并发请求建的行）。
 *
 * 用法：node scripts/verify-mc-c1b1-register-http.js
 * 经 scripts/lib/test-env.js 自起临时隔离实例（来源 = 本检出本地库快照，钉钉走替身、周期任务关闭，探针随测试实例自动装上）。夹具直接写进实例库，跑完清掉；
 * 临时目录放 fs.mkdtempSync(os.tmpdir()/mc-c1b1-)：只在失败时拿来保存探针日志副本供取证，成功结束清理（用 unlinkSync / rmdirSync，不用 fs.rmSync）。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const sqlite3 = require('sqlite3');
const fx = require('./_test-fixture');
const testEnv = require('./lib/test-env');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');
const REG = require('../routes/model-center/register');

// 每轮独立命名空间。模块顶层只放声明（测试隔离静态守卫 R6 不许顶层可执行语句），名字在入口里由 initNamespace() 赋值。
let RUN_ID = '';
let PREFIX = '';          // 全小写：mcb1<RUN_ID>_
let T_ABORT = '';         // data_models BEFORE INSERT … RAISE(ABORT)
let T_IGNORE = '';        // data_models BEFORE INSERT … RAISE(IGNORE)（INSERT 不抛错但 changes = 0）
let T_LINKDEL = '';       // model_impl_links BEFORE DELETE … RAISE(IGNORE)（DELETE 不抛错但 changes = 0）
let T_LOG = '';           // model_change_logs BEFORE INSERT … RAISE(ABORT)
let FAIL_PREFIX = '';
let IGN_PREFIX = '';
let LOGFAIL_PREFIX = '';
let BFAIL_PREFIX = '';    // 批量故障行
let BIGN_PREFIX = '';
let T_RBACK = '';         // data_models BEFORE INSERT … RAISE(ROLLBACK)（C1f2 B5：事务被触发器滚掉，之后锁的 ROLLBACK 报 no transaction → MC_TX_LOST）
let BLOST_PREFIX = '';    // 批量「结果未知」行
function initNamespace() {
    RUN_ID = `${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x')}`;
    PREFIX = `mcb1${RUN_ID}_`;
    T_ABORT = `mcb1_abort_${RUN_ID}`;
    T_IGNORE = `mcb1_ign_${RUN_ID}`;
    T_LINKDEL = `mcb1_linkdel_${RUN_ID}`;
    T_LOG = `mcb1_log_${RUN_ID}`;
    FAIL_PREFIX = `${PREFIX}fail_`;
    IGN_PREFIX = `${PREFIX}ign_`;
    LOGFAIL_PREFIX = `${PREFIX}logfail_`;
    BFAIL_PREFIX = `${PREFIX}bfail_`;
    BIGN_PREFIX = `${PREFIX}bign_`;
    T_RBACK = `mcb1_rback_${RUN_ID}`;
    BLOST_PREFIX = `${PREFIX}blost_`;
}
const createdIds = [];   // 本轮建的模型 id（夹具直写 + HTTP 注册返回的 id；清理用）
const KEYS2 = ['POST /api/models', 'POST /api/models/batch'];

let BASE = null;
let DB_FILE = null;
let PROBE_FILE = null;
let pass = 0, fail = 0;
const results = [];
function check(name, cond, detail) {
    if (cond) { pass++; results.push(`  ✅ ${name}`); }
    else { fail++; results.push(`  ❌ ${name}${detail ? ' · ' + detail : ''}`); }
}

async function api(method, urlPath, token, body, options = {}) {
    const opts = { method, headers: {}, ...(options.signal ? { signal: options.signal } : {}) };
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

/** 直接往实例库写一行夹具（o：table_name 必填；layer / is_deleted / companion_of / delete_reason / config_rev / dim_config 可选）。返回 id（已记入 createdIds） */
async function insertRow(o) {
    const has = (k) => Object.prototype.hasOwnProperty.call(o, k);
    const r = await dbRun(
        `INSERT INTO data_models (layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, status, source_table, source_system, model_type, created_by_id, category, config_mode, is_deleted, deleted_at, companion_of, delete_reason, dim_config)
         VALUES (?, 'MCDOM', ?, ?, 'mc_tech', 'mc_biz', 'di', 'DEVELOPING', 'src_a', 'SYS_A', 'TABLE', 1, 'general', ?, ?, ?, ?, ?, ?)`,
        [o.layer || 'DWD', o.table_name, o.table_comment || null, o.config_mode || 'standard',
            has('is_deleted') ? o.is_deleted : 0, o.is_deleted === 1 ? "2026-11-01 00:00:00" : null,
            has('companion_of') ? o.companion_of : null, has('delete_reason') ? o.delete_reason : null, has('dim_config') ? o.dim_config : null]
    );
    createdIds.push(r.lastID);
    if (has('config_rev')) await dbRun('UPDATE data_models SET config_rev = ? WHERE id = ?', [o.config_rev, r.lastID]);
    return r.lastID;
}
async function addLinks(modelId, n) {   // 夹具关系：object_id 取不存在的大数（不写外键；关系表读取路径会过滤，这里只看行数）
    for (let i = 0; i < n; i++) await dbRun('INSERT INTO model_impl_links (model_id, object_id, role, sort_no, created_at, created_by) VALUES (?, ?, ?, 0, ?, ?)', [modelId, 9000000 + modelId * 10 + i, 'mc-c1b1', '2026-11-08 00:00:00', 'mc']);
}
async function addLogs(modelId, name, n) {
    for (let i = 0; i < n; i++) await dbRun("INSERT INTO model_change_logs (model_id, model_name, action, change_type, change_summary, operator_id, operator_name) VALUES (?, ?, 'UPDATE', 'basic_info', ?, 1, 'mc')", [modelId, name, `old-log-${i}`]);
}
const rowById = (id) => dbGet('SELECT * FROM data_models WHERE id = ?', [id]);
const rowsByName = (name) => dbAll('SELECT * FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id', [name]);
const linkCount = async (id) => (await dbGet('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [id])).n;
const logRows = (id) => dbAll('SELECT action, change_type, model_name, operator_name FROM model_change_logs WHERE model_id = ? ORDER BY id', [id]);
/** 本轮命名空间内的全部状态快照（零写入断言用）：行（含删除态）+ 这些行的变更日志条数 + 关系条数 */
async function stateSnapshot() {
    const rows = await dbAll("SELECT id, table_name, is_deleted, companion_of, delete_reason, config_rev FROM data_models WHERE instr(lower(table_name), ?) = 1 ORDER BY id", [PREFIX]);
    const out = [];
    for (const r of rows) out.push([r.id, r.table_name, r.is_deleted, r.companion_of, r.delete_reason, r.config_rev, (await logRows(r.id)).length, await linkCount(r.id)]);
    return JSON.stringify(out);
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
    check(`${label}：探针日志无任何 violation（锁外写模型中心表）`, viol.length === 0, JSON.stringify(viol.slice(0, 2)));
    check(`${label}：探针日志里没有 POST /api/models、POST /api/models/batch 的 pending 行（已不在待入锁名单）`, pend.length === 0, JSON.stringify(pend.slice(0, 2)));
    probeMark = size;
}

const TRIGGERS = () => [T_ABORT, T_IGNORE, T_LINKDEL, T_LOG, T_RBACK];
async function dropTriggers() { for (const t of TRIGGERS()) await dbRun(`DROP TRIGGER IF EXISTS ${t}`); }

/** 清理：触发器按本轮名字 DROP；关联行按本轮记录的模型 id 删，再按本轮唯一前缀兜底扫一遍（不区分大小写） */
async function cleanup() {
    const errs = [];
    const swept = await dbAll('SELECT id FROM data_models WHERE instr(lower(table_name), ?) = 1', [PREFIX]).catch(() => []);
    const ids = Array.from(new Set(createdIds.concat(swept.map((r) => r.id)))).filter((x) => Number.isInteger(x));
    const stmts = TRIGGERS().map((t) => `DROP TRIGGER IF EXISTS ${t}`);
    if (ids.length) {
        const inList = ids.join(',');
        stmts.push(`DELETE FROM model_impl_links WHERE model_id IN (${inList})`, `DELETE FROM model_change_logs WHERE model_id IN (${inList})`, `DELETE FROM model_test_records WHERE model_id IN (${inList})`, `DELETE FROM model_versions WHERE model_id IN (${inList})`, `DELETE FROM data_models WHERE id IN (${inList})`);
    }
    for (const sql of stmts) {
        try { await dbRun(sql); } catch (e) { errs.push(`${sql} 失败：${e && e.message}`); }
    }
    return errs;
}

/** 最小合法注册请求体 */
const body = (name, extra) => Object.assign({ layer: 'DWD', domain: 'MCDOM', table_name: name, table_comment: 'c1b1', tech_owner: 'mc_tech', biz_owner: 'mc_biz', update_cycle: 'di' }, extra || {});
const nm = (tag) => `${PREFIX}${tag}`;
/** HTTP 注册；成功时把返回的 id 记入 createdIds */
async function reg(token, name, extra, options) {
    const r = await api('POST', '/api/models', token, body(name, extra), options);
    if (r.status === 200 && r.body && Number.isInteger(r.body.id)) createdIds.push(r.body.id);
    return r;
}
/** 同一个对象的两种大小写写法：把 name 里最后一段字母反转大小写（前缀 mcb1… 保持不变，只改 tail 之后） */
const swapCase = (name) => name.slice(0, PREFIX.length) + name.slice(PREFIX.length).split('').map((ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase())).join('');

(async () => {
    await fx.ready();   // 先于任何写库 / 网络请求
    initNamespace();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c1b1-'));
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
        const userTok = await fx.signAs(fx.CONTACT_ID);   // role = user：requireNonViewer 通过（注册可用），requirePublisherOrAdmin 不通过（批量 403）

        // ===== 0. 保留判定纯函数的进程内单元断言 =====
        {
            const ct = (enabled, extra) => JSON.stringify({ dwdConfig: { changeTracking: Object.assign({ enabled }, extra || {}) } });
            check('单元 deriveCompanionTableName：开启 + 缺省名（_df 结尾换成 _change_di）', REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: ct(true) }) === 'a_change_di');
            check('单元 deriveCompanionTableName：开启 + 主表名不以 _df 结尾 → 派生名 = 主表名（与 server.js 的派生逐字同规则）', REG.deriveCompanionTableName({ table_name: 'abc', dim_config: ct(true) }) === 'abc');
            check('单元 deriveCompanionTableName：开启 + changeTableName → 取它', REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: ct(true, { changeTableName: 'x_chg' }) }) === 'x_chg');
            check('单元 deriveCompanionTableName：cfg.changeTracking 旧位置同样认', REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: JSON.stringify({ changeTracking: { enabled: true } }) }) === 'a_change_di');
            check('单元 deriveCompanionTableName：dwdConfig 位置优先于旧位置', REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: JSON.stringify({ dwdConfig: { changeTracking: { enabled: true, changeTableName: 'new_one' } }, changeTracking: { enabled: true, changeTableName: 'old_one' } }) }) === 'new_one');
            check('单元 deriveCompanionTableName：未开启 / enabled 不是布尔 true / 无配置 / JSON 坏 / 非字符串 → null', REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: ct(false) }) === null
                && REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: ct('true') }) === null
                && REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: null }) === null
                && REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: '{坏' }) === null
                && REG.deriveCompanionTableName({ table_name: 'a_df', dim_config: { dwdConfig: { changeTracking: { enabled: true } } } }) === null
                && REG.deriveCompanionTableName(null) === null);
            const P = { id: 7, table_name: 'p_df', dim_config: ct(true) };
            const C = { is_deleted: 1, companion_of: 7, delete_reason: '主表被删除', table_name: 'p_change_di' };
            check('单元 isHeldByParent：四个条件全满足 → 保留', REG.isHeldByParent(C, P) === true);
            check('单元 isHeldByParent：表名不区分大小写', REG.isHeldByParent(Object.assign({}, C, { table_name: 'P_Change_DI' }), P) === true);
            check('单元 isHeldByParent：P 自身已删除不参与判定（P 行带 is_deleted = 1 仍保留）', REG.isHeldByParent(C, Object.assign({}, P, { is_deleted: 1 })) === true);
            check('单元 isHeldByParent：is_deleted 不是 1（0 / NULL）→ 不保留', REG.isHeldByParent(Object.assign({}, C, { is_deleted: 0 }), P) === false && REG.isHeldByParent(Object.assign({}, C, { is_deleted: null }), P) === false);
            check('单元 isHeldByParent：companion_of 不是 P / 为空 → 不保留', REG.isHeldByParent(Object.assign({}, C, { companion_of: 8 }), P) === false && REG.isHeldByParent(Object.assign({}, C, { companion_of: null }), P) === false);
            check('单元 isHeldByParent：delete_reason 不是「主表被删除」（含「主表取消变更追踪」/ NULL）→ 不保留', REG.isHeldByParent(Object.assign({}, C, { delete_reason: '主表取消变更追踪' }), P) === false && REG.isHeldByParent(Object.assign({}, C, { delete_reason: null }), P) === false);
            check('单元 isHeldByParent：P 关闭变更追踪 / P 的派生名与该行不同 / P 行不存在 → 不保留', REG.isHeldByParent(C, Object.assign({}, P, { dim_config: ct(false) })) === false
                && REG.isHeldByParent(C, Object.assign({}, P, { dim_config: ct(true, { changeTableName: 'other_name' }) })) === false
                && REG.isHeldByParent(C, undefined) === false);
        }

        // ===== 0c. MC_REGISTER_CONFLICT 分支（进程内单元，临时库）=====
        //   条件 DELETE 落空（预检之后、BEGIN 之前别的写入改了同名行）在真实 HTTP 下不可达（路由要等锁），所以进程内造：临时库 + createWriteLock 的 onPrechecked 钩子（预检返回快照之后、BEGIN 之前触发）
        //   里改旧行的 delete_reason，让快照作废。断言：409 MC_REGISTER_CONFLICT；旧行还在（只有钩子改的那一列变了）；没有新行、没有变更日志；事务已结束（紧接着再注册一次成功，BEGIN 不会撞上残留事务）。
        {
            const RW = require('../routes/model-center/write-lock');
            const udb = await new Promise((resolve, reject) => { const d = new sqlite3.Database(path.join(tmpDir, 'unit-conflict.db'), (e) => (e ? reject(e) : resolve(d))); });
            const urun = (sql, p) => new Promise((resolve, reject) => { udb.run(sql, p || [], function (e) { if (e) reject(e); else resolve(this); }); });
            const uget = (sql, p) => new Promise((resolve, reject) => { udb.get(sql, p || [], (e, r) => (e ? reject(e) : resolve(r))); });
            const uall = (sql, p) => new Promise((resolve, reject) => { udb.all(sql, p || [], (e, r) => (e ? reject(e) : resolve(r))); });
            try {
                await urun('CREATE TABLE data_models (id INTEGER PRIMARY KEY AUTOINCREMENT, layer TEXT, domain TEXT, table_name TEXT UNIQUE NOT NULL, table_comment TEXT, tech_owner TEXT, biz_owner TEXT, update_cycle TEXT, source_system TEXT, source_table TEXT, model_type TEXT, category TEXT, status TEXT, created_by_id INTEGER, dim_config TEXT, config_mode TEXT, design_notes TEXT, impl_note TEXT, is_deleted INTEGER DEFAULT 0, companion_of INTEGER, delete_reason TEXT, config_rev INTEGER DEFAULT 1)');
                await urun('CREATE TABLE model_impl_links (model_id INTEGER NOT NULL, object_id INTEGER NOT NULL, role TEXT, sort_no INTEGER DEFAULT 0, PRIMARY KEY (model_id, object_id))');
                await urun('CREATE TABLE model_change_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id INTEGER, model_name TEXT, action TEXT, change_type TEXT, before_value TEXT, after_value TEXT, change_summary TEXT, operator_id INTEGER, operator_name TEXT)');
                const ulogs = [];
                const ulogger = { info: (m) => ulogs.push(String(m)), warn: (m) => ulogs.push(String(m)), error: (m) => ulogs.push(String(m)) };
                let hook = null;
                // 事务语句记录器（codex 71 M-1）：锁的 BEGIN / COMMIT / ROLLBACK 走 rdb，记录每条事务控制语句（去前导空白、折叠空白、转大写后取原文），再交给真实连接。
                //   测试自己的夹具写与钩子里的写直接走 udb，不进记录。
                const txLog = [];
                const rdb = { run(sql, params, cb) { const n = String(sql).trim().replace(/\s+/g, ' ').toUpperCase(); if (/^(BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/.test(n)) txLog.push(n); return udb.run(sql, params, cb); } };
                const ulock = RW.createWriteLock({ db: rdb, logger: ulogger, onPrechecked: async () => { if (hook) { const h = hook; hook = null; await h(); } } });
                const ureg = REG.createRegister({ writeLock: ulock, get: uget, all: uall, run: urun, logger: ulogger });
                const fields = (name) => ({ layer: 'DWD', domain: 'U', table_name: name, table_comment: 'u', tech_owner: 't', biz_owner: 'b', update_cycle: 'di', category: 'general', created_by_id: 1, dim_config_json: null, config_mode: 'standard', change_type: 'dim_config', operator_name: 'unit' });
                const uid = (await urun("INSERT INTO data_models (layer, table_name, is_deleted, delete_reason, config_rev) VALUES ('DWD', 'unit_Old', 1, '用户删除', 1)")).lastID;
                await urun('INSERT INTO model_impl_links (model_id, object_id, role) VALUES (?, 9001, ?)', [uid, 'u']);
                hook = () => urun('UPDATE data_models SET delete_reason = ? WHERE id = ?', ['被改过', uid]);
                txLog.length = 0;
                const out = await ureg.registerModel({ fields: fields('UNIT_old') });
                const txConflict0 = txLog.slice();
                const rowAfter = await uget('SELECT * FROM data_models WHERE id = ?', [uid]);
                check('MC_REGISTER_CONFLICT（单元）：预检之后、BEGIN 之前旧行的 delete_reason 被改 → 条件 DELETE 落空 → 返回 409 + code MC_REGISTER_CONFLICT（回复对象，不抛）', out && out.status === 409 && out.body && out.body.code === 'MC_REGISTER_CONFLICT' && out.body.error === '同名记录已变化，请重试', JSON.stringify(out));
                check('MC_REGISTER_CONFLICT（单元）：旧行还在（id 不变、仍已删除，只有钩子改的 delete_reason 变了）、关系仍在、没有新行、没有变更日志',
                    !!rowAfter && rowAfter.is_deleted === 1 && rowAfter.table_name === 'unit_Old' && rowAfter.delete_reason === '被改过'
                    && (await uget('SELECT COUNT(*) AS n FROM data_models')).n === 1 && (await uget('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [uid])).n === 1
                    && (await uget('SELECT COUNT(*) AS n FROM model_change_logs')).n === 0, JSON.stringify(rowAfter));
                // 冲突路径的事务收尾（codex 71 建议）：条件 DELETE 落空时事务内尚无写入，走 COMMIT 结束空事务，不 ROLLBACK（共享连接上 ROLLBACK 会撤销别的模块同期写入，P52）
                const isCommitNoRollback = (log) => JSON.stringify(log) === JSON.stringify(['BEGIN IMMEDIATE', 'COMMIT']);
                check('MC_REGISTER_CONFLICT（单元）：冲突路径的事务语句恰为 BEGIN IMMEDIATE → COMMIT（执行了 COMMIT、没有 ROLLBACK）', isCommitNoRollback(txConflict0), JSON.stringify(txConflict0));
                const out2 = await ureg.registerModel({ fields: fields('UNIT_old') });
                const rows2 = await uall("SELECT id, table_name, is_deleted FROM data_models WHERE table_name = 'UNIT_old' COLLATE NOCASE");
                check('MC_REGISTER_CONFLICT（单元）：事务已结束、锁已释放——紧接着再注册同名一次成功（200，REPLACE 掉被改过的旧行，新行 1 条、CREATE 日志 1 条）', out2 && out2.status === 200 && rows2.length === 1 && rows2[0].table_name === 'UNIT_old' && (await uget('SELECT COUNT(*) AS n FROM model_change_logs WHERE action = ?', ['CREATE'])).n === 1 && (await uget('SELECT COUNT(*) AS n FROM model_impl_links')).n === 0, JSON.stringify({ out2, rows2 }));
                check('LOW-3：REPLACE 成功后恰打一条「已物理删除」info 日志（冲突那次不打）；回复体形状仍是 { id, message }（「在 COMMIT 之后才打」由下面的 COMMIT 失败注入那条断言）', ulogs.filter((l) => l.includes('已物理删除')).length === 1 && out2.body && JSON.stringify(Object.keys(out2.body).sort()) === JSON.stringify(['id', 'message']), JSON.stringify({ ulogs, keys: out2.body && Object.keys(out2.body) }));

                // ----- H-1：条件 DELETE 也绑定主表快照（参与「保留」判定的主表 table_name / dim_config 是预检输入）-----
                //   已删伴生行 C（companion_of = P、原因「主表被删除」），P 开启追踪但伴生名与 C 不同 → 预检为 REPLACE；钩子里在预检之后、BEGIN 之前改主表，让 C 变成「应被保留」/ 主表消失。
                const pCfg = (chg) => JSON.stringify({ dwdConfig: { changeTracking: { enabled: true, changeTableName: chg } } });
                const countAll = async (sql, p) => (await uget(sql, p)).n;
                const mkPair = async (tag) => {
                    const pid = (await urun("INSERT INTO data_models (layer, table_name, dim_config) VALUES ('DWD', ?, ?)", [`unit_${tag}_df`, pCfg(`unit_${tag}_other`)])).lastID;
                    const cid = (await urun("INSERT INTO data_models (layer, table_name, is_deleted, companion_of, delete_reason, config_rev) VALUES ('DWD', ?, 1, ?, '主表被删除', 1)", [`unit_${tag}_chg`, pid])).lastID;
                    await urun('INSERT INTO model_impl_links (model_id, object_id, role) VALUES (?, 9002, ?)', [cid, 'u']);
                    return { pid, cid, name: `unit_${tag}_chg` };
                };
                const h1 = await mkPair('h1a');
                const preH1 = await REG.registerModelPrecheck({ get: uget, all: uall }, h1.name.toUpperCase());
                check('H-1 夹具：P 开启追踪但伴生名与 C 不同 → 预检分支为 REPLACE，并带出主表快照 parentSnap（exists / table_name / dim_config）', preH1.branch === REG.BRANCH.REPLACE && !!preH1.parentSnap && preH1.parentSnap.exists === true && preH1.parentSnap.table_name === 'unit_h1a_df' && preH1.parentSnap.dim_config === pCfg('unit_h1a_other'), JSON.stringify(preH1));
                const baseRows = await countAll('SELECT COUNT(*) AS n FROM data_models'); const baseLogs = await countAll('SELECT COUNT(*) AS n FROM model_change_logs'); const baseLinks = await countAll('SELECT COUNT(*) AS n FROM model_impl_links');
                hook = () => urun('UPDATE data_models SET dim_config = ? WHERE id = ?', [pCfg(h1.name), h1.pid]);   // 主表伴生名改成 C 的名字（C 行本身不动）
                txLog.length = 0;
                const oH1 = await ureg.registerModel({ fields: fields(h1.name.toUpperCase()) });
                const txH1 = txLog.slice();
                check('H-1（单元）：该冲突路径的事务语句恰为 BEGIN IMMEDIATE → COMMIT（执行了 COMMIT、没有 ROLLBACK）', isCommitNoRollback(txH1), JSON.stringify(txH1));
                const cH1 = await uget('SELECT * FROM data_models WHERE id = ?', [h1.cid]);
                check('H-1（单元）：预检之后主表伴生名被改成 C 的名字（C 现在应被保留）→ 条件 DELETE 落空 → 409 MC_REGISTER_CONFLICT', oH1 && oH1.status === 409 && oH1.body && oH1.body.code === 'MC_REGISTER_CONFLICT', JSON.stringify(oH1));
                check('H-1（单元）：C 仍在（未被物理删除，仍已删除、原因不变）、关系仍在、没有新行、没有变更日志', !!cH1 && cH1.is_deleted === 1 && cH1.delete_reason === '主表被删除' && (await countAll('SELECT COUNT(*) AS n FROM data_models')) === baseRows && (await countAll('SELECT COUNT(*) AS n FROM model_impl_links')) === baseLinks && (await countAll('SELECT COUNT(*) AS n FROM model_change_logs')) === baseLogs, JSON.stringify(cH1));
                const oH1b = await ureg.registerModel({ fields: fields(h1.name) });
                check('H-1（单元）：事务已结束——紧接着再注册 C 的名字：这次预检读到新的主表配置 → 409 NAME_HELD_BY_COMPANION（不是 REPLACE），C 仍在', oH1b && oH1b.status === 409 && oH1b.body && oH1b.body.code === 'NAME_HELD_BY_COMPANION' && (await uget('SELECT is_deleted FROM data_models WHERE id = ?', [h1.cid])).is_deleted === 1, JSON.stringify(oH1b));
                const h2 = await mkPair('h1b');
                hook = () => urun('DELETE FROM data_models WHERE id = ?', [h2.pid]);   // 主表被物理删掉
                const bR = await countAll('SELECT COUNT(*) AS n FROM data_models'); const bL = await countAll('SELECT COUNT(*) AS n FROM model_impl_links'); const bG = await countAll('SELECT COUNT(*) AS n FROM model_change_logs');
                txLog.length = 0;
                const oH2 = await ureg.registerModel({ fields: fields(h2.name.toUpperCase()) });
                const txH2 = txLog.slice();
                check('H-1（单元）：主表被物理删除的冲突路径，事务语句恰为 BEGIN IMMEDIATE → COMMIT（执行了 COMMIT、没有 ROLLBACK）', isCommitNoRollback(txH2), JSON.stringify(txH2));
                check('H-1（单元）：预检之后主表被物理删除 → 条件 DELETE 落空 → 409 MC_REGISTER_CONFLICT；C 仍在、关系仍在、没有新行（主表那一行少了 1，其余不变）、没有变更日志',
                    oH2 && oH2.status === 409 && oH2.body && oH2.body.code === 'MC_REGISTER_CONFLICT' && !!(await uget('SELECT id FROM data_models WHERE id = ?', [h2.cid]))
                    && (await countAll('SELECT COUNT(*) AS n FROM data_models')) === bR - 1 && (await countAll('SELECT COUNT(*) AS n FROM model_impl_links')) === bL && (await countAll('SELECT COUNT(*) AS n FROM model_change_logs')) === bG, JSON.stringify(oH2));
                const oH2b = await ureg.registerModel({ fields: fields(h2.name.toUpperCase()) });
                check('H-1（单元）：事务已结束——紧接着再注册：主表已不存在 → 不保留 → REPLACE 成功（200），旧 C 行消失、其关系清空', oH2b && oH2b.status === 200 && !(await uget('SELECT id FROM data_models WHERE id = ?', [h2.cid])) && (await countAll('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [h2.cid])) === 0, JSON.stringify(oH2b));

                // H-1 补两类快照冲突（codex 71 建议）：只改主表 table_name（dim_config 不动）；预检时主表不存在、钩子里插入该 id 的主表行
                {
                    const h3 = await mkPair('h1c');
                    hook = () => urun('UPDATE data_models SET table_name = ? WHERE id = ?', ['unit_h1c_renamed_df', h3.pid]);
                    const b3 = { rows: await countAll('SELECT COUNT(*) AS n FROM data_models'), links: await countAll('SELECT COUNT(*) AS n FROM model_impl_links'), logs: await countAll('SELECT COUNT(*) AS n FROM model_change_logs') };
                    txLog.length = 0;
                    const o3 = await ureg.registerModel({ fields: fields(h3.name.toUpperCase()) });
                    const t3 = txLog.slice();
                    check('H-1（单元）：预检之后只改主表的 table_name（dim_config 不动）→ 条件 DELETE 落空 → 409 MC_REGISTER_CONFLICT；C 仍在、关系仍在、无新行、无日志；事务语句恰为 BEGIN IMMEDIATE → COMMIT',
                        o3 && o3.status === 409 && o3.body && o3.body.code === 'MC_REGISTER_CONFLICT' && isCommitNoRollback(t3) && !!(await uget('SELECT id FROM data_models WHERE id = ? AND is_deleted = 1', [h3.cid]))
                        && (await countAll('SELECT COUNT(*) AS n FROM data_models')) === b3.rows && (await countAll('SELECT COUNT(*) AS n FROM model_impl_links')) === b3.links && (await countAll('SELECT COUNT(*) AS n FROM model_change_logs')) === b3.logs, JSON.stringify({ o3, t3 }));

                    const ghostPid = 5000001;   // 预检时不存在的主表 id
                    const cid4 = (await urun("INSERT INTO data_models (layer, table_name, is_deleted, companion_of, delete_reason, config_rev) VALUES ('DWD', 'unit_h1d_chg', 1, ?, '主表被删除', 1)", [ghostPid])).lastID;
                    await urun('INSERT INTO model_impl_links (model_id, object_id, role) VALUES (?, 9003, ?)', [cid4, 'u']);
                    const preH4 = await REG.registerModelPrecheck({ get: uget, all: uall }, 'unit_h1d_chg');
                    check('H-1 夹具：C 的 companion_of 指向不存在的主表 → 预检为 REPLACE，主表快照 exists = false', preH4.branch === REG.BRANCH.REPLACE && !!preH4.parentSnap && preH4.parentSnap.exists === false, JSON.stringify(preH4));
                    hook = () => urun("INSERT INTO data_models (id, layer, table_name, dim_config) VALUES (?, 'DWD', 'unit_h1d_df', ?)", [ghostPid, pCfg('unit_h1d_other')]);   // 钩子里把这个 id 的主表行插进来
                    const b4 = { rows: await countAll('SELECT COUNT(*) AS n FROM data_models'), links: await countAll('SELECT COUNT(*) AS n FROM model_impl_links'), logs: await countAll('SELECT COUNT(*) AS n FROM model_change_logs') };
                    txLog.length = 0;
                    const o4 = await ureg.registerModel({ fields: fields('UNIT_H1D_CHG') });
                    const t4 = txLog.slice();
                    check('H-1（单元）：预检时主表不存在、钩子里插入该 id 的主表行 → 条件 DELETE 落空 → 409 MC_REGISTER_CONFLICT；C 仍在、关系仍在、无新行（总行数只多出钩子插入的主表 1 行）、无日志；事务语句恰为 BEGIN IMMEDIATE → COMMIT',
                        o4 && o4.status === 409 && o4.body && o4.body.code === 'MC_REGISTER_CONFLICT' && isCommitNoRollback(t4) && !!(await uget('SELECT id FROM data_models WHERE id = ? AND is_deleted = 1', [cid4]))
                        && (await countAll('SELECT COUNT(*) AS n FROM data_models')) === b4.rows + 1 && (await countAll('SELECT COUNT(*) AS n FROM model_impl_links')) === b4.links && (await countAll('SELECT COUNT(*) AS n FROM model_change_logs')) === b4.logs, JSON.stringify({ o4, t4 }));
                }

                // ----- 0d. 预检不开事务的直接观测（codex 71 M-1）-----
                //   第 8 组的外部连接占用只证明「没去争写锁」，证明不了「没发 BEGIN」（先 BEGIN、再预检、再提交只读事务的错误实现也能通过）。这里用上面的事务语句记录器直接数：
                //   EXISTS / HELD / AMBIGUOUS 三个拒绝分支都是零条事务控制语句；正向对照：INSERT 分支恰 BEGIN IMMEDIATE + COMMIT 各一条。
                {
                    await urun("INSERT INTO data_models (layer, table_name) VALUES ('DWD', 'unit_d_active')");
                    const hp = (await urun("INSERT INTO data_models (layer, table_name, dim_config) VALUES ('DWD', 'unit_d_held_df', ?)", [JSON.stringify({ dwdConfig: { changeTracking: { enabled: true } } })])).lastID;
                    await urun("INSERT INTO data_models (layer, table_name, is_deleted, companion_of, delete_reason) VALUES ('DWD', 'unit_d_held_change_di', 1, ?, '主表被删除')", [hp]);
                    await urun("INSERT INTO data_models (layer, table_name) VALUES ('DWD', 'Unit_D_Amb')");
                    await urun("INSERT INTO data_models (layer, table_name) VALUES ('DWD', 'unit_d_AMB')");
                    const cases = [
                        ['EXISTS', 'UNIT_D_ACTIVE', (r) => r.status === 400 && r.body.error === '该表名已存在'],
                        ['HELD', 'UNIT_D_HELD_CHANGE_DI', (r) => r.status === 409 && r.body.code === 'NAME_HELD_BY_COMPANION'],
                        ['AMBIGUOUS', 'UNIT_D_AMB', (r) => r.status === 409 && r.body.code === 'MC_NAME_AMBIGUOUS'],
                    ];
                    for (const [label, name, pred] of cases) {
                        txLog.length = 0;
                        const r = await ureg.registerModel({ fields: fields(name) });
                        check(`预检不开事务（${label}，事务语句记录器）：拒绝分支回复正确，且整个过程零条 BEGIN / COMMIT / ROLLBACK`, !!r && pred(r) && txLog.length === 0, JSON.stringify({ r, txLog: txLog.slice() }));
                    }
                    txLog.length = 0;
                    const rIns = await ureg.registerModel({ fields: fields('unit_d_brand_new') });
                    check('预检不开事务（正向对照）：INSERT 分支成功，事务语句恰为一条 BEGIN IMMEDIATE + 一条 COMMIT（记录器本身有效，不是恒空）', rIns && rIns.status === 200 && JSON.stringify(txLog) === JSON.stringify(['BEGIN IMMEDIATE', 'COMMIT']), JSON.stringify({ rIns, txLog: txLog.slice() }));
                }

                // ----- LOW-A：「已物理删除」日志在 COMMIT 成功之后才打：COMMIT 失败注入 -----
                //   锁的 BEGIN / COMMIT / ROLLBACK 走包装 db：遇到 COMMIT 先真执行 ROLLBACK，再以「no transaction is active」回调（模拟事务被他模块滚掉）→ withWriteLock 报 MC_TX_LOST。
                //   日志放在 COMMIT 之前（fn 里）的实现这里会留下「已物理删除」的误导日志；放在锁返回之后的实现不会。
                let failCommit = false;
                const wdb = { run(sql, params, cb) { if (sql === 'COMMIT' && failCommit) { failCommit = false; return udb.run('ROLLBACK', [], () => cb.call({}, new Error('SQLITE_ERROR: cannot commit - no transaction is active'))); } return udb.run(sql, params, cb); } };
                const ureg3 = REG.createRegister({ writeLock: RW.createWriteLock({ db: wdb, logger: ulogger }), get: uget, all: uall, run: urun, logger: ulogger });
                const lid = (await urun("INSERT INTO data_models (layer, table_name, is_deleted, delete_reason) VALUES ('DWD', 'unit_lowa_old', 1, '用户删除')")).lastID;
                const logsBefore = ulogs.filter((l) => l.includes('已物理删除')).length;
                failCommit = true;
                let txErr = null;
                try { await ureg3.registerModel({ fields: fields('UNIT_LOWA_old') }); } catch (e) { txErr = e; }
                check('LOW-3（COMMIT 失败注入）：COMMIT 报 no transaction is active → 抛 MC_TX_LOST（503）；日志里没有新增「已物理删除」；旧行仍在（事务被真 ROLLBACK）；没有新行',
                    !!txErr && txErr.code === 'MC_TX_LOST' && txErr.status === 503 && ulogs.filter((l) => l.includes('已物理删除')).length === logsBefore
                    && !!(await uget('SELECT id FROM data_models WHERE id = ? AND is_deleted = 1', [lid])) && (await countAll("SELECT COUNT(*) AS n FROM data_models WHERE table_name = 'unit_lowa_old' COLLATE NOCASE")) === 1, JSON.stringify({ code: txErr && txErr.code, ulogs: ulogs.slice(-3) }));
            } finally {
                await new Promise((resolve) => udb.close(() => resolve()));
            }
        }

        // ===== 1. INSERT：新名 =====
        {
            const before = await stateSnapshot();
            const n1 = nm('ins_dwd');
            const r1 = await reg(adminTok, n1, { source_table: 'src_t', dim_config: { note: 'x' } });
            const row1 = r1.body && r1.body.id ? await rowById(r1.body.id) : null;
            check('INSERT 新名：200 + 响应 { id, message: 模型注册成功 }', r1.status === 200 && r1.body && Number.isInteger(r1.body.id) && r1.body.message === '模型注册成功', JSON.stringify(r1));
            check('INSERT 新名：行已写入（status CREATED、config_rev 默认 1、未删除、created_by_id = 注册人、dim_config 存 JSON 串、source_table 写入）', !!row1 && row1.table_name === n1 && row1.status === 'CREATED' && row1.config_rev === 1 && row1.is_deleted === 0 && row1.created_by_id === fx.ADMIN_ID && row1.dim_config === JSON.stringify({ note: 'x' }) && row1.source_table === 'src_t' && row1.category === 'general' && row1.config_mode === 'standard', JSON.stringify(row1));
            const lg = row1 ? await logRows(row1.id) : [];
            check('INSERT 新名（DWD）：响应返回时 CREATE 日志已写入且恰 1 条（change_type = dim_config、model_name = 表名）', lg.length === 1 && lg[0].action === 'CREATE' && lg[0].change_type === 'dim_config' && lg[0].model_name === n1, JSON.stringify(lg));
            const r2 = await reg(adminTok, nm('ins_ods'), { layer: 'ODS' });
            const lg2 = r2.body && r2.body.id ? await logRows(r2.body.id) : [];
            check('INSERT 新名（ODS）：CREATE 日志 change_type = basic_info', r2.status === 200 && lg2.length === 1 && lg2[0].change_type === 'basic_info', JSON.stringify({ r2, lg2 }));
            const r3 = await api('POST', '/api/models', adminTok, { layer: 'DWD' });
            check('缺 table_name：400（锁外入参校验，文案不变）', r3.status === 400 && r3.body && r3.body.error === '表名(table_name)和分层(layer)必填', JSON.stringify(r3));
            const r4 = await api('POST', '/api/models', adminTok, body('9bad-name'));
            check('表名不合法：400（锁外入参校验，文案不变）', r4.status === 400 && r4.body && /表名不合法/.test(r4.body.error), JSON.stringify(r4));
            const after = await stateSnapshot();
            check('入参校验失败零写入：两个 400 之后快照只多出前两个成功注册的行', JSON.parse(after).length === JSON.parse(before).length + 2);
            probeClean('INSERT');
        }

        // ===== 2. EXISTS：活跃同名（完全相同 / 仅大小写不同 / is_deleted 为 NULL）=====
        {
            const act = nm('exist_Abc');
            const aid = await insertRow({ table_name: act });
            const nid = await insertRow({ table_name: nm('exist_nullflag'), is_deleted: null });
            await addLogs(aid, act, 1);
            const before = await stateSnapshot();
            const rSame = await reg(adminTok, act);
            const rCase = await reg(adminTok, swapCase(act));
            const rNull = await reg(adminTok, nm('EXIST_NULLFLAG'));
            check('EXISTS 完全相同：400 { error: 该表名已存在 }', rSame.status === 400 && rSame.body && rSame.body.error === '该表名已存在', JSON.stringify(rSame));
            check('EXISTS 仅大小写不同：400 该表名已存在（大小写变体绕不过）', rCase.status === 400 && rCase.body && rCase.body.error === '该表名已存在', JSON.stringify(rCase));
            check('EXISTS is_deleted 为 NULL 的行同样算未删除：400 该表名已存在', rNull.status === 400 && rNull.body && rNull.body.error === '该表名已存在', JSON.stringify(rNull));
            check('EXISTS 三例零写入：状态快照（行 / 日志条数 / 关系条数）完全不变', (await stateSnapshot()) === before);
            check('EXISTS 活跃行未被动过（id 与表名不变）', (await rowById(aid)).table_name === act && (await rowById(nid)).is_deleted === null);
            probeClean('EXISTS');
        }

        // ===== 3. REPLACE：同名已删除、不被保留（用大小写变体注册）=====
        {
            const dn = nm('rep_Old');
            const did = await insertRow({ table_name: dn, is_deleted: 1 });
            await addLinks(did, 3);
            await addLogs(did, dn, 2);
            const oldRow = await rowById(did);
            const variant = swapCase(dn);
            const r = await reg(adminTok, variant, { table_comment: 'replaced' });
            const rows = await rowsByName(dn);
            check('REPLACE：200 + 新 id ≠ 旧 id', r.status === 200 && r.body && Number.isInteger(r.body.id) && r.body.id !== did, JSON.stringify(r));
            check('REPLACE：旧行已物理消失、同名（不区分大小写）只剩新行，且表名写成请求里的大小写变体', (await rowById(did)) === undefined && rows.length === 1 && rows[0].id === r.body.id && rows[0].table_name === variant && rows[0].is_deleted === 0 && rows[0].table_comment === 'replaced', JSON.stringify(rows));
            check('REPLACE：旧 id 的实现对象关系已清（3 → 0）', (await linkCount(did)) === 0);
            const newLogs = await logRows(r.body.id);
            check('REPLACE：新 id 恰 1 条 CREATE 日志', newLogs.length === 1 && newLogs[0].action === 'CREATE', JSON.stringify(newLogs));
            const oldLogs = await logRows(did);
            check('REPLACE：旧 id 的变更日志按旧 id 保留（2 条，不迁、不删）', oldLogs.length === 2, JSON.stringify(oldLogs));
            check('REPLACE：夹具前提——旧行确为 is_deleted = 1 的独立模型（companion_of / delete_reason 为空）', oldRow.is_deleted === 1 && oldRow.companion_of === null && oldRow.delete_reason === null);
            // 无关系的已删除行：不发 purge 语句也能替换
            const dn2 = nm('rep_norel');
            const did2 = await insertRow({ table_name: dn2, is_deleted: 1, delete_reason: '用户删除' });
            const r2 = await reg(adminTok, dn2);
            check('REPLACE（旧行无实现对象关系、delete_reason 为普通原因）：200，旧行消失', r2.status === 200 && (await rowById(did2)) === undefined && (await rowsByName(dn2)).length === 1, JSON.stringify(r2));
            probeClean('REPLACE');
        }

        // ===== 4. HELD：被主表保留的已删除伴生行 =====
        let heldP = null, heldC = null;
        {
            // 4a 走真实删除级联造伴生行：注册主表 P（dim_config 开启变更追踪）→ 夹具直写伴生行 C（companion_of = P，同 syncCompanionTable 的写法）→ 真实 DELETE /api/models/P 级联软删 C（delete_reason 由生产代码写）
            const pName = nm('held_df');
            const pr = await reg(adminTok, pName, { dim_config: { dwdConfig: { changeTracking: { enabled: true } } } });
            check('HELD 夹具：注册主表 P（dim_config 开启变更追踪）成功', pr.status === 200, JSON.stringify(pr));
            const pId = pr.body.id;
            const cName = nm('held_change_di');
            const cId = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: pId });
            const dr = await api('DELETE', `/api/models/${pId}`, adminTok, { reason: 'mc-c1b1' });
            const cRow = await rowById(cId);
            check('HELD 夹具：真实 DELETE 主表 → 200，伴生行被级联软删，delete_reason = 「主表被删除」', dr.status === 200 && cRow.is_deleted === 1 && cRow.delete_reason === '主表被删除', JSON.stringify({ dr, c: [cRow.is_deleted, cRow.delete_reason] }));
            heldP = { id: pId, name: pName }; heldC = { id: cId, name: cName };
            const before = await stateSnapshot();
            const rEx = await reg(adminTok, cName);
            const rVar = await reg(adminTok, swapCase(cName));
            for (const [label, r] of [['完全相同', rEx], ['仅大小写不同', rVar]]) {
                check(`HELD（${label}）：409 NAME_HELD_BY_COMPANION，held_by 指向主表 P，文案点名主表`, r.status === 409 && r.body && r.body.code === 'NAME_HELD_BY_COMPANION' && r.body.held_by && r.body.held_by.id === pId && r.body.held_by.table_name === pName && typeof r.body.error === 'string' && r.body.error.includes(pName), JSON.stringify(r));
            }
            check('HELD 两例零写入：伴生行 C 未被物理删除（id、is_deleted、delete_reason 不变），快照完全不变', (await stateSnapshot()) === before && (await rowById(cId)).delete_reason === '主表被删除');
            // 4b 直写变体：P 仍是活跃行（P 自身是否已删除不参与判定）
            const p2 = nm('heldlive_df');
            const p2Id = await insertRow({ table_name: p2, dim_config: JSON.stringify({ dwdConfig: { changeTracking: { enabled: true } } }) });
            const c2 = nm('heldlive_change_di');
            const c2Id = await insertRow({ table_name: c2, config_mode: 'companion', companion_of: p2Id, is_deleted: 1, delete_reason: '主表被删除' });
            const r2 = await reg(adminTok, c2);
            check('HELD（P 是活跃行、伴生名由 changeTableName 缺省派生）：409 NAME_HELD_BY_COMPANION', r2.status === 409 && r2.body && r2.body.code === 'NAME_HELD_BY_COMPANION' && r2.body.held_by.id === p2Id, JSON.stringify(r2));
            check('HELD（P 活跃）：C 行仍在、未动', (await rowById(c2Id)).is_deleted === 1);
            // 4c 主表自定义伴生名（changeTableName）且大小写不同
            const p3 = nm('heldcustom_df');
            const p3Id = await insertRow({ table_name: p3, is_deleted: 1, dim_config: JSON.stringify({ dwdConfig: { changeTracking: { enabled: true, changeTableName: nm('Custom_Chg') } } }) });
            const c3 = nm('custom_chg');
            await insertRow({ table_name: c3, config_mode: 'companion', companion_of: p3Id, is_deleted: 1, delete_reason: '主表被删除' });
            const r3 = await reg(adminTok, nm('CUSTOM_CHG'));
            check('HELD（changeTableName 与伴生行表名仅大小写不同）：409 NAME_HELD_BY_COMPANION', r3.status === 409 && r3.body && r3.body.code === 'NAME_HELD_BY_COMPANION' && r3.body.held_by.id === p3Id, JSON.stringify(r3));
            probeClean('HELD');
        }

        // ===== 5. 不保留的反例 → REPLACE =====
        {
            const mk = async (tag, parentCfg, reason, parentId) => {
                let pId = parentId;
                if (pId === undefined) pId = await insertRow({ table_name: nm(`${tag}_df`), dim_config: parentCfg });
                const cName = nm(`${tag}_change_di`);
                const cId = await insertRow({ table_name: cName, config_mode: 'companion', companion_of: pId, is_deleted: 1, delete_reason: reason });
                return { cName, cId };
            };
            const on = JSON.stringify({ dwdConfig: { changeTracking: { enabled: true } } });
            const cases = [
                ['delete_reason 是「主表取消变更追踪」', await mk('nh_reason', on, '主表取消变更追踪')],
                ['P 已关闭变更追踪', await mk('nh_off', JSON.stringify({ dwdConfig: { changeTracking: { enabled: false } } }), '主表被删除')],
                ['P 的伴生名已改（changeTableName 与 C 不同）', await mk('nh_renamed', JSON.stringify({ dwdConfig: { changeTracking: { enabled: true, changeTableName: nm('nh_renamed_other') } } }), '主表被删除')],
                ['P 行不存在（companion_of 指向不存在的 id）', await mk('nh_orphan', null, '主表被删除', 987654321)],
            ];
            for (const [label, c] of cases) {
                const r = await reg(adminTok, swapCase(c.cName));
                check(`不保留反例（${label}）：走 REPLACE → 200，旧行物理消失，新行存在`, r.status === 200 && (await rowById(c.cId)) === undefined && (await rowsByName(c.cName)).length === 1, JSON.stringify(r));
            }
            probeClean('不保留反例');
        }

        // ===== 6. AMBIGUOUS：测试库直接插两行大小写重名（UNIQUE 区分大小写允许）=====
        {
            const a1 = nm('Amb_x'), a2 = nm('aMB_X');
            const id1 = await insertRow({ table_name: a1 });
            const id2 = await insertRow({ table_name: a2, is_deleted: 1 });
            const before = await stateSnapshot();
            const rVar = await reg(adminTok, nm('AMB_x'));
            const rExact = await reg(adminTok, a1);
            for (const [label, r] of [['注册第三种写法', rVar], ['注册其中一行的原名', rExact]]) {
                const ids = r.body && Array.isArray(r.body.rows) ? r.body.rows.map((x) => x.id).sort((a, b) => a - b) : [];
                check(`AMBIGUOUS（${label}）：409 MC_NAME_AMBIGUOUS，列出两行的 id / table_name / is_deleted`, r.status === 409 && r.body && r.body.code === 'MC_NAME_AMBIGUOUS' && JSON.stringify(ids) === JSON.stringify([id1, id2].sort((a, b) => a - b)) && r.body.rows.every((x) => 'table_name' in x && 'is_deleted' in x), JSON.stringify(r));
            }
            check('AMBIGUOUS 两例零写入：快照完全不变', (await stateSnapshot()) === before);
            probeClean('AMBIGUOUS');
        }

        // ===== 7. 故障注入：整个注册事务回滚 =====
        {
            const trig = (name, table, when, action) => dbRun(`CREATE TRIGGER ${name} BEFORE ${action} ON ${table} WHEN ${when} BEGIN SELECT RAISE(%RAISE%); END`.replace('%RAISE%', name === T_IGNORE || name === T_LINKDEL ? 'IGNORE' : "ABORT, 'forced'"));
            const mkDeleted = async (name, links) => { const id = await insertRow({ table_name: name, is_deleted: 1 }); await addLinks(id, links); return id; };
            // 夹具先建、触发器后建（触发器盯的是前缀，夹具行本身也带这些前缀）
            const n1 = `${FAIL_PREFIX}rep1`; const id1 = await mkDeleted(n1, 2);
            const n2 = `${IGN_PREFIX}rep2`; const id2 = await mkDeleted(n2, 2);
            const n4 = nm('linkdel_old'); const id4 = await mkDeleted(n4, 3);
            const n5 = `${LOGFAIL_PREFIX}rep5`; const id5 = await mkDeleted(n5, 2);
            await trig(T_ABORT, 'data_models', `instr(NEW.table_name, '${FAIL_PREFIX}') = 1`, 'INSERT');
            await trig(T_IGNORE, 'data_models', `instr(NEW.table_name, '${IGN_PREFIX}') = 1`, 'INSERT');
            await trig(T_LOG, 'model_change_logs', `instr(NEW.model_name, '${LOGFAIL_PREFIX}') = 1`, 'INSERT');
            const untouched = async (id, name, links, label, resp) => {
                const row = await rowById(id);
                check(`${label}：旧行仍在（is_deleted = 1，id 不变）`, !!row && row.is_deleted === 1 && row.table_name === name, JSON.stringify(row));
                check(`${label}：旧行的实现对象关系仍在（${links} 条）`, (await linkCount(id)) === links, String(await linkCount(id)));
                check(`${label}：没有新行（同名只有旧行一条）、没有新日志`, (await rowsByName(name)).length === 1 && (await dbGet("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_name = ? COLLATE NOCASE", [name])).n === 0, JSON.stringify(resp));
            };
            // 7.1 REPLACE 时新行 INSERT 抛错（ABORT）
            const r1 = await reg(adminTok, `${FAIL_PREFIX}REP1`);
            check('故障注入 REPLACE + INSERT RAISE(ABORT)：500，错误体带触发器的 forced', r1.status === 500 && r1.body && /forced/.test(String(r1.body.error)), JSON.stringify(r1));
            await untouched(id1, n1, 2, '故障注入 REPLACE + INSERT RAISE(ABORT)（整体回滚）', r1);
            // 7.2 REPLACE 时新行 INSERT 不抛错但 changes = 0（IGNORE）→ MC_INVARIANT
            const r2 = await reg(adminTok, `${IGN_PREFIX}REP2`);
            check('故障注入 REPLACE + INSERT RAISE(IGNORE)：500 MC_INVARIANT', r2.status === 500 && r2.body && r2.body.code === 'MC_INVARIANT', JSON.stringify(r2));
            await untouched(id2, n2, 2, '故障注入 REPLACE + INSERT RAISE(IGNORE)（整体回滚）', r2);
            // 7.3 单条 INSERT（无同名行）两种失败
            const r3 = await reg(adminTok, `${FAIL_PREFIX}fresh`);
            const r3b = await reg(adminTok, `${IGN_PREFIX}fresh`);
            check('故障注入 INSERT 分支：ABORT → 500 forced；IGNORE → 500 MC_INVARIANT；都没有留下行 / 日志', r3.status === 500 && /forced/.test(String(r3.body && r3.body.error)) && r3b.status === 500 && r3b.body && r3b.body.code === 'MC_INVARIANT'
                && (await rowsByName(`${FAIL_PREFIX}fresh`)).length === 0 && (await rowsByName(`${IGN_PREFIX}fresh`)).length === 0, JSON.stringify({ r3, r3b }));
            // 7.4 关系 DELETE 不抛错但 changes ≠ 预检读到的条数 → MC_INVARIANT，条件 DELETE（事务里更早的写）也要回滚
            await dbRun(`CREATE TRIGGER ${T_LINKDEL} BEFORE DELETE ON model_impl_links WHEN OLD.model_id = ${id4} BEGIN SELECT RAISE(IGNORE); END`);
            const r4 = await reg(adminTok, swapCase(n4));
            check('故障注入 关系 DELETE RAISE(IGNORE)（行数不符 3 ≠ 0）：500 MC_INVARIANT', r4.status === 500 && r4.body && r4.body.code === 'MC_INVARIANT' && /关系/.test(String(r4.body.error)), JSON.stringify(r4));
            await untouched(id4, n4, 3, '故障注入 关系 DELETE（条件 DELETE 已执行、之后失败 → 整体回滚）', r4);
            await dbRun(`DROP TRIGGER IF EXISTS ${T_LINKDEL}`);
            // 7.5 变更日志写失败（事务里最后一步）→ 整体回滚，旧行 / 关系都在
            const r5 = await reg(adminTok, `${LOGFAIL_PREFIX}REP5`);
            check('故障注入 REPLACE + 变更日志 RAISE(ABORT)：500 forced', r5.status === 500 && /forced/.test(String(r5.body && r5.body.error)), JSON.stringify(r5));
            await untouched(id5, n5, 2, '故障注入 REPLACE + 变更日志失败（INSERT 与关系清理都已执行 → 整体回滚）', r5);
            const r5b = await reg(adminTok, `${LOGFAIL_PREFIX}fresh`);
            check('故障注入 INSERT 分支 + 变更日志失败：500 forced，新行也回滚', r5b.status === 500 && /forced/.test(String(r5b.body && r5b.body.error)) && (await rowsByName(`${LOGFAIL_PREFIX}fresh`)).length === 0, JSON.stringify(r5b));
            // 7.6 失败之后锁已释放、没有残留事务：撤掉触发器后同名再注册成功
            await dropTriggers();
            const rOk = await reg(adminTok, `${FAIL_PREFIX}REP1`);
            check('故障注入之后：锁已释放、没有残留事务——撤掉触发器后同一个名字的 REPLACE 成功（200），旧行消失、关系清空', rOk.status === 200 && (await rowById(id1)) === undefined && (await linkCount(id1)) === 0, JSON.stringify(rOk));
            probeClean('故障注入');
        }

        // ===== 8. 预检不开事务：外部连接 BEGIN IMMEDIATE 占住写锁，预检直接回复的三例在 3 秒内返回 =====
        let precheckElapsed = {};
        {
            const exAct = nm('hold_active');
            await insertRow({ table_name: exAct });
            const amb1 = nm('Hold_amb'), amb2 = nm('hold_AMB');
            await insertRow({ table_name: amb1 }); await insertRow({ table_name: amb2 });
            const heldName = heldC.name;
            const probes = [
                ['EXISTS', exAct, (r) => r.status === 400 && r.body && r.body.error === '该表名已存在'],
                ['HELD', swapCase(heldName), (r) => r.status === 409 && r.body && r.body.code === 'NAME_HELD_BY_COMPANION'],
                ['AMBIGUOUS', nm('HOLD_amb'), (r) => r.status === 409 && r.body && r.body.code === 'MC_NAME_AMBIGUOUS'],
            ];
            const runOn = (d, sql) => new Promise((resolve, reject) => d.run(sql, (e) => (e ? reject(e) : resolve())));
            //   每个分支独立持一次外部事务（M-2）：超时（错误实现等写锁）时，先在 finally 里释放占用（外部连接 ROLLBACK），再限时（6 秒）收回挂起的请求——
            //   释放占用后最多再等6秒并记失败；仍未收回则AbortController取消客户端请求并等其settle（C1f1 / codex72残余收口）。
            //   注意：这组只证明「预检没有去争写锁」；「预检根本没发 BEGIN」由 0d 组的事务语句记录器直接观测。
            const aborted = new AbortController(); aborted.abort(); let abortError;
            try { await api('GET', '/api/models', adminTok, undefined, { signal: aborted.signal }); } catch (e) { abortError = e; }
            check('HTTP取消信号：已取消请求由原生fetch拒绝，不继续发出请求', abortError && abortError.name === 'AbortError', String(abortError));
            for (const [label, name, okPred] of probes) {
                const holder = await new Promise((resolve, reject) => { const d = new sqlite3.Database(DB_FILE, sqlite3.OPEN_READWRITE, (oe) => (oe ? reject(oe) : resolve(d))); });
                let res = 'TIMEOUT'; let reqP = null; let timer = null; const cancel = new AbortController();
                try {
                    await runOn(holder, 'BEGIN IMMEDIATE');
                    const t0 = Date.now();
                    reqP = reg(adminTok, name, undefined, { signal: cancel.signal });
                    res = await Promise.race([reqP, new Promise((resolve) => { timer = setTimeout(() => resolve('TIMEOUT'), 3000); })]);
                    precheckElapsed[label] = Date.now() - t0;
                } finally {
                    if (timer) clearTimeout(timer);
                    try { await runOn(holder, 'ROLLBACK'); } catch (_) { /* 没开成事务就没有可回滚的 */ }
                    await new Promise((resolve) => holder.close(() => resolve()));
                }
                check(`预检不开事务（${label}）：外部连接 BEGIN IMMEDIATE 占住写锁期间，3 秒内（占用释放之前）就返回预期的 400 / 409`, res !== 'TIMEOUT' && okPred(res) && precheckElapsed[label] < 3000, JSON.stringify({ label, res, ms: precheckElapsed[label] }));
                if (res === 'TIMEOUT' && reqP) {   // 占用已释放：限时收回挂起的请求（超 6 秒记 FAIL，继续往下走）
                    let backTimer = null;
                    const back = await Promise.race([reqP.then(() => 'DONE', () => 'DONE'), new Promise((resolve) => { backTimer = setTimeout(() => resolve('STUCK'), 6000); })]);
                    clearTimeout(backTimer);
                    check(`预检不开事务（${label}）：超时后释放占用，挂起的请求在 6 秒内收回`, back === 'DONE', back);
                    if (back !== 'DONE') { cancel.abort(); await reqP.catch(() => {}); }
                }
            }
            results.push(`  ℹ️ 预检不开事务的耗时（毫秒）：${JSON.stringify(precheckElapsed)}`);
            probeClean('预检不开事务');
        }

        // ===== 9. 并发 =====
        {
            const same = nm('conc_same');
            const par = await Promise.all([1, 2, 3, 4, 5].map(() => reg(adminTok, same)));
            check('并发 5 个同名新注册：恰好 1 个 200、4 个 400（锁序列化 + 预检）', JSON.stringify(par.map((p) => p.status).sort()) === JSON.stringify([200, 400, 400, 400, 400]), JSON.stringify(par.map((p) => p.status)));
            const variants = ['conc_Case', 'CONC_case', 'conc_CASE', 'Conc_Case', 'cOnC_cAsE'].map((t) => nm(t));
            const par2 = await Promise.all(variants.map((v) => reg(adminTok, v)));
            const ok2 = par2.filter((p) => p.status === 200).length;
            check('并发 5 个仅大小写不同的新注册：恰好 1 个 200（UNIQUE 区分大小写拦不住，靠不区分大小写的预检 + 锁）、其余 400', ok2 === 1 && par2.filter((p) => p.status === 400).length === 4 && (await rowsByName(variants[0])).length === 1, JSON.stringify(par2.map((p) => p.status)));
            const dn = nm('conc_rep'); const did = await insertRow({ table_name: dn, is_deleted: 1 }); await addLinks(did, 2);
            const par3 = await Promise.all([dn, swapCase(dn), dn, swapCase(dn)].map((v) => reg(adminTok, v)));
            const rows3 = await rowsByName(dn);
            check('并发 4 个对同一已删除名的 REPLACE：恰好 1 个 200、3 个 400；旧行消失、关系清空、同名只剩 1 行、新 id 恰 1 条 CREATE', JSON.stringify(par3.map((p) => p.status).sort()) === JSON.stringify([200, 400, 400, 400]) && (await rowById(did)) === undefined && (await linkCount(did)) === 0 && rows3.length === 1 && (await logRows(rows3[0].id)).filter((l) => l.action === 'CREATE').length === 1, JSON.stringify({ st: par3.map((p) => p.status), n: rows3.length }));
            probeClean('并发');
        }

        // ===== 10. 批量注册 =====
        {
            const act = nm('b_active'); const actId = await insertRow({ table_name: act });
            const dn = nm('b_deleted'); const dnId = await insertRow({ table_name: dn, is_deleted: 1 });
            const heldName = heldC.name;
            const n1 = nm('b_new1'), cs = nm('b_Case'), csVar = nm('b_cASE');
            const rows = [
                { layer: 'dwd', table_name: n1, table_comment: 'b1', impl_note: 'impl-b1', design_notes: 'dn-b1', source_system: 'SYS_B' },
                { layer: 'DWD', table_name: act },
                { layer: 'DWD', table_name: dn },
                { layer: 'DWD', table_name: heldName },
                { layer: 'DIM', table_name: cs },
                { layer: 'DIM', table_name: csVar },
                { table_name: 'x_nolayer' },
                { layer: 'DWD', table_name: '1bad' },
                null,
            ];
            const before = await stateSnapshot();
            const r = await api('POST', '/api/models/batch', adminTok, rows);
            const want = [
                `第2行: 表名 ${act} 已存在`,
                `第3行: 表名 ${dn} 已存在`,
                `第4行: 表名 ${heldName} 已存在（已删除的变更追踪表，被主表 ${heldP.name} 保留）`,
                `第6行: 表名 ${csVar} 已存在（与已有表名 ${cs} 仅大小写不同）`,
                '第7行: 表名和分层为必填项',
                '第8行: 表名 1bad 不合法（仅允许字母开头、字母/数字/下划线）',
                '第9行: 行数据必须是对象',
            ];
            check('批量：200，success = 2、failed = 7，message「成功导入 2 条模型」，errors 逐条（含文案后缀）与期望全等', r.status === 200 && r.body && r.body.success === 2 && r.body.failed === 7 && r.body.message === '成功导入 2 条模型' && JSON.stringify(r.body.errors) === JSON.stringify(want), JSON.stringify(r));
            const rn1 = (await rowsByName(n1))[0]; const rcs = await rowsByName(cs);
            if (rn1) createdIds.push(rn1.id); rcs.forEach((x) => createdIds.push(x.id));
            check('批量：新名两行已提交（layer 转大写、status CREATED、impl_note / design_notes 写入）；仅大小写不同的第二个新名没有建行', !!rn1 && rn1.layer === 'DWD' && rn1.status === 'CREATED' && rn1.impl_note === 'impl-b1' && rn1.design_notes === 'dn-b1' && rn1.source_system === 'SYS_B' && rcs.length === 1 && rcs[0].table_name === cs && rcs[0].layer === 'DIM', JSON.stringify({ rn1, rcs: rcs.length }));
            check('批量：已删同名行（独立）与被保留伴生行都没有被物理删除，也没有被替换 / 恢复', (await rowById(dnId)).is_deleted === 1 && (await rowById(heldC.id)).is_deleted === 1 && (await rowById(actId)).is_deleted === 0);
            check('批量：新建的两行没有 model_change_logs（现状：批量导入从不写变更日志）', (await logRows(rn1.id)).length === 0 && (await logRows(rcs[0].id)).length === 0);
            check('批量：失败行零写入——快照只多出 2 个新行', JSON.parse(await stateSnapshot()).length === JSON.parse(before).length + 2);
            const rEmpty = await api('POST', '/api/models/batch', adminTok, []);
            const rNon = await api('POST', '/api/models/batch', adminTok, { a: 1 });
            check('批量：空数组 / 非数组 → 400「请提供有效的模型数组」（文案不变）', rEmpty.status === 400 && rEmpty.body && rEmpty.body.error === '请提供有效的模型数组' && rNon.status === 400 && rNon.body.error === '请提供有效的模型数组');
            const rUser = await api('POST', '/api/models/batch', userTok, [{ layer: 'DWD', table_name: nm('b_user') }]);
            check('批量：非发布者 / 管理员 → 403，零写入', rUser.status === 403 && (await rowsByName(nm('b_user'))).length === 0, JSON.stringify(rUser));
            probeClean('批量混合');

            // 逐行事务：第 2 行触发器 RAISE(ABORT) 失败，第 1、3 行已各自提交
            await dbRun(`CREATE TRIGGER ${T_ABORT} BEFORE INSERT ON data_models WHEN instr(NEW.table_name, '${BFAIL_PREFIX}') = 1 BEGIN SELECT RAISE(ABORT, 'forced'); END`);
            await dbRun(`CREATE TRIGGER ${T_IGNORE} BEFORE INSERT ON data_models WHEN instr(NEW.table_name, '${BIGN_PREFIX}') = 1 BEGIN SELECT RAISE(IGNORE); END`);
            const f1 = nm('bf_first'), f2 = `${BFAIL_PREFIX}second`, f3 = nm('bf_third'), g2 = `${BIGN_PREFIX}second`;
            const rf = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: f1 }, { layer: 'DWD', table_name: f2 }, { layer: 'DWD', table_name: f3 }, { layer: 'DWD', table_name: g2 }]);
            for (const nme of [f1, f3]) { for (const x of await rowsByName(nme)) createdIds.push(x.id); }
            check('批量逐行事务：第 2 行 INSERT 触发器 ABORT、第 4 行 IGNORE（行数不符）→ 200，success = 2、failed = 2', rf.status === 200 && rf.body && rf.body.success === 2 && rf.body.failed === 2, JSON.stringify(rf));
            check('批量逐行事务：第 2 行错误记入 errors（第2行: …forced），第 4 行记 MC_INVARIANT 的不变量文案（第4行: 内部不变量被破坏…）', rf.body && /^第2行: .*forced/.test(rf.body.errors[0] || '') && /^第4行: 内部不变量被破坏/.test(rf.body.errors[1] || ''), JSON.stringify(rf.body && rf.body.errors));
            check('批量逐行事务：第 1 行（失败行之前）与第 3 行（失败行之后）都已提交；失败行没有留下行', (await rowsByName(f1)).length === 1 && (await rowsByName(f3)).length === 1 && (await rowsByName(f2)).length === 0 && (await rowsByName(g2)).length === 0);
            await dropTriggers();
            const rAfter = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: nm('bf_after') }]);
            for (const x of await rowsByName(nm('bf_after'))) createdIds.push(x.id);
            check('批量故障之后：锁已释放，没有残留事务——下一次批量正常成功', rAfter.status === 200 && rAfter.body.success === 1, JSON.stringify(rAfter));
            // C1f2 B5：某行提交阶段结果未知（触发器 RAISE(ROLLBACK) 把事务滚掉 → 锁的 ROLLBACK 报 no transaction → MC_TX_LOST）：同时计入 failed 与 unknown（unknown ⊆ failed，前端只显示成功 / 失败数，success + failed = 总行数），文案提示先核对再决定是否重导；响应只追加 unknown 字段
            check('批量响应（C1f2 B5）：没有结果未知的行时 unknown 恒在且为 0（只追加字段，success / failed / message 不变）', r.body.unknown === 0 && rAfter.body.unknown === 0 && rf.body.unknown === 0 && JSON.stringify(Object.keys(rAfter.body).sort()) === JSON.stringify(['errors', 'failed', 'message', 'success', 'unknown']), JSON.stringify([r.body.unknown, rAfter.body.unknown, rf.body.unknown, Object.keys(rAfter.body)]));
            await dbRun(`CREATE TRIGGER ${T_RBACK} BEFORE INSERT ON data_models WHEN instr(NEW.table_name, '${BLOST_PREFIX}') = 1 BEGIN SELECT RAISE(ROLLBACK, 'forced-rollback'); END`);
            const l1 = nm('bl_first'), l2 = `${BLOST_PREFIX}second`, l3 = nm('bl_third');
            const rl = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: l1 }, { layer: 'DWD', table_name: l2 }, { layer: 'DWD', table_name: l3 }, { layer: 'DWD', table_name: l1 }]);
            for (const nme of [l1, l3]) { for (const x of await rowsByName(nme)) createdIds.push(x.id); }
            await dropTriggers();
            check('批量 MC_TX_LOST（C1f2 B5）：第 2 行事务被滚掉 → 200，success = 2、failed = 2（第 2 行结果未知 + 第 4 行重名的确定失败）、unknown = 1（unknown ⊆ failed；success + failed = 4 = 总行数，没有行从失败数里消失）', rl.status === 200 && rl.body && rl.body.success === 2 && rl.body.failed === 2 && rl.body.unknown === 1 && rl.body.success + rl.body.failed === 4 && rl.body.unknown <= rl.body.failed, JSON.stringify(rl));
            check('批量 MC_TX_LOST（C1f2 B5）：第 2 行文案「第2行: 结果未知（MC_TX_LOST），请先在列表核对该表是否已登记，再决定是否重新导入」，第 4 行仍是确定失败文案；该行没有落库，前后两行各自已提交',
                rl.body && JSON.stringify(rl.body.errors) === JSON.stringify(['第2行: 结果未知（MC_TX_LOST），请先在列表核对该表是否已登记，再决定是否重新导入', `第4行: 表名 ${l1} 已存在`]) && (await rowsByName(l2)).length === 0 && (await rowsByName(l1)).length === 1 && (await rowsByName(l3)).length === 1, JSON.stringify(rl.body));
            probeClean('批量逐行事务');
        }

        // ===== 11. 恢复同名口径（恢复预检——C1b2 起在 lifecycle.js 的 restoreModelPrecheck——的同名活跃行检查不区分大小写）=====
        {
            const m = nm('rs_Model'); const mid = await insertRow({ table_name: m, is_deleted: 1 });
            const vid = await insertRow({ table_name: swapCase(m) });   // 活跃的大小写变体
            const r = await api('POST', `/api/models/${mid}/restore`, adminTok, {});
            check('恢复：已删除模型的大小写变体活跃行存在 → 409 MODEL_NAME_CONFLICT（不区分大小写），模型仍为已删除', r.status === 409 && r.body && r.body.code === 'MODEL_NAME_CONFLICT' && (await rowById(mid)).is_deleted === 1 && (await rowById(vid)).is_deleted === 0, JSON.stringify(r));
            const m2 = nm('rs_Alone'); const mid2 = await insertRow({ table_name: m2, is_deleted: 1 });
            const r2 = await api('POST', `/api/models/${mid2}/restore`, adminTok, {});
            check('恢复（对照）：无同名活跃行 → 200 恢复成功', r2.status === 200 && r2.body && r2.body.restored === true && (await rowById(mid2)).is_deleted === 0, JSON.stringify(r2));
            probeClean('恢复');
        }

        // ===== 12. GET /api/models/check 不区分大小写 =====
        {
            const a = nm('chk_Active'); await insertRow({ table_name: a });
            const d = nm('chk_Deleted'); await insertRow({ table_name: d, is_deleted: 1 });
            const get = (name) => api('GET', `/api/models/check?name=${encodeURIComponent(name)}`, adminTok);
            const [x1, x2, x3, x4] = [await get(a), await get(swapCase(a)), await get(swapCase(d)), await get(nm('chk_none'))];
            check('check：活跃行完全相同 / 仅大小写不同 → exists = true；已删除行（不被保留，注册会替换）的大小写变体 → false；不存在 → false', x1.body.exists === true && x2.body.exists === true && x3.body.exists === false && x4.body.exists === false, JSON.stringify([x1.body, x2.body, x3.body, x4.body]));
            check('check：活跃行 → 响应只有 exists（没有多余字段）', JSON.stringify(x1.body) === JSON.stringify({ exists: true }) && JSON.stringify(x3.body) === JSON.stringify({ exists: false }), JSON.stringify([x1.body, x3.body]));
            // 与注册口径对齐：被主表保留的已删伴生名 → exists: true + reason HELD + held_by；大小写重名多行 → exists: true + reason AMBIGUOUS
            const h1 = await get(heldC.name); const h2 = await get(swapCase(heldC.name)); const am = await get(nm('AMB_x'));
            check('check：被主表保留的已删伴生名（完全相同 / 大小写变体）→ exists = true，追加 reason = HELD 与 held_by = 主表 { id, table_name }', [h1, h2].every((h) => h.status === 200 && h.body.exists === true && h.body.reason === 'HELD' && h.body.held_by && h.body.held_by.id === heldP.id && h.body.held_by.table_name === heldP.name), JSON.stringify([h1.body, h2.body]));
            check('check：大小写重名多行 → exists = true，追加 reason = AMBIGUOUS', am.status === 200 && am.body.exists === true && am.body.reason === 'AMBIGUOUS' && !('held_by' in am.body), JSON.stringify(am.body));
            const dn2 = nm('chk_nhp_change_di'); /* 与主表 chk_nhp_df 的派生伴生名一致：只有 delete_reason（主表取消变更追踪）让它不被保留 */ const dp = await insertRow({ table_name: nm('chk_nhp_df'), dim_config: JSON.stringify({ dwdConfig: { changeTracking: { enabled: true } } }) });
            await insertRow({ table_name: dn2, config_mode: 'companion', companion_of: dp, is_deleted: 1, delete_reason: '主表取消变更追踪' });
            const nh2 = await get(dn2);
            check('check：已删除伴生行但不被保留（delete_reason = 主表取消变更追踪）→ exists = false（注册会替换）；不存在的名字同样 false', nh2.body.exists === false && !('reason' in nh2.body) && x4.body.exists === false, JSON.stringify([nh2.body, x4.body]));
        }

        // ===== 13. 伴生按名查找不区分大小写（C1c4 起由 save-version 同事务维护）=====
        {
            const pName = nm('sync_df');
            const pr = await reg(adminTok, pName);
            const eName = nm('sync_change_di');                        // 已存在的独立活跃模型，名字全小写
            const eId = await insertRow({ table_name: eName });
            const pid = pr.body && pr.body.id;
            const saved = await api('POST', `/api/models/${pid}/save-version`, adminTok, { expected_config_rev: (await rowById(pid)).config_rev,
                config: { config_mode: 'custom', dim_config: { dwdConfig: { changeTracking: { enabled: true, changeTableName: nm('SYNC_Change_DI') } } } }, scripts: { 'fixture.sql': 'SELECT 1' } });
            const linked = await rowById(eId);   // 响应前已 COMMIT，不用轮询异步副作用
            const same = await rowsByName(eName);
            check('save-version 开启变更追踪、伴生名与已有独立模型仅大小写不同：保存200', saved.status === 200, JSON.stringify(saved));
            check('伴生按名查找不区分大小写：已有的同名（不分大小写）独立模型被转为伴生（companion_of = 主表），没有再建一条大小写变体的重复行', !!linked && linked.companion_of === pid && same.length === 1, JSON.stringify({ linked: linked && linked.companion_of, n: same.length }));
        }

        // ===== 14. 源码口径：NOCASE 落点逐处核对（先把 CRLF 换成 LF）=====
        {
            const lf = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
            const srv = lf('server.js'); const rest = lf('routes/model-center/lifecycle.js');   // #121 C1b2：恢复逻辑自 utils/model-restore.js 迁入 lifecycle.js（restoreModelPrecheck 的同名活跃行检查）
            const count = (txt, s) => txt.split(s).length - 1;
            const plan = lf('routes/model-center/companion-plan.js'), snapshots = lf('routes/model-center/save-snapshots.js');
            const nocase = (p, s, r) => p.includes('FROM data_models WHERE table_name = ? COLLATE NOCASE') && s.includes('FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id') && r.includes('WHERE NOT EXISTS (SELECT 1 FROM data_models WHERE table_name = ? COLLATE NOCASE)');
            check('源码：保存伴生定位、关联快照和共用新建TX均带COLLATE NOCASE，旧PUT异步维护已迁走', nocase(plan, snapshots, rest) && !srv.includes('function syncCompanionTable('));
            for (const [label, slot, anchor] of [['保存定位', 0, 'FROM data_models WHERE table_name = ? COLLATE NOCASE'], ['关联快照', 1, 'FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id'], ['共用新建', 2, 'WHERE NOT EXISTS (SELECT 1 FROM data_models WHERE table_name = ? COLLATE NOCASE)']]) {
                const values = [plan, snapshots, rest]; const occurrences = count(values[slot], anchor); values[slot] = values[slot].replace(anchor, anchor.replace(' COLLATE NOCASE', ''));
                check('源码负向：' + label + '去掉NOCASE后同一检查必红', occurrences === 1 && nocase(...values) === false, 'anchor=' + occurrences);
            }
            // 修复批：GET /api/models/check 不再自带 SQL，复用注册预检（registerModelPrecheck，其 SQL 带 COLLATE NOCASE，见 register.js）；恢复（lifecycle.js 的 restoreModelPrecheck）的同名活跃行检查仍带 NOCASE
            check('源码：GET /api/models/check 复用注册预检（registerModule.checkName）、不再有自带的活跃行 SQL；恢复预检（lifecycle.js）同名活跃行检查带 COLLATE NOCASE',
                srv.includes('res.json(await registerModule.checkName(String(name)))') && !srv.includes('SELECT id FROM data_models WHERE table_name = ? COLLATE NOCASE AND (is_deleted = 0 OR is_deleted IS NULL)') && /WHERE table_name = \? COLLATE NOCASE AND id != \?/.test(rest));
            const regSrc = lf('routes/model-center/register.js');
            check('源码：注册预检（registerModelPrecheck / registerBatchPrecheck）的同名查询都带 COLLATE NOCASE', count(regSrc, 'FROM data_models WHERE table_name = ? COLLATE NOCASE') === 2, String(count(regSrc, 'FROM data_models WHERE table_name = ? COLLATE NOCASE')));
            check('源码：PUT换名、独立DIM验收及任务路由按名取模型均已移除', !srv.includes('SELECT id FROM data_models WHERE table_name = ? AND id != ? AND (is_deleted = 0 OR is_deleted IS NULL)') && !srv.includes('SELECT id, table_name, companion_of FROM data_models WHERE table_name = ?"') && !srv.includes("app.post('/api/warehouse/dim-acceptance'"));
            check('源码：server.js 里注册 / 批量注册路由不再有物理 DELETE FROM data_models、不再调用路由级 purgeLinksOfModel 做同名清理', !srv.includes('准备物理删除已软删除的模型') && !srv.includes('purgeLinksOfModel(existingModel.id)'));
        }

        // ===== 14b. 控制字符（#121 C5a / #241）：注册与批量注册拒绝源系统 / 表描述 / 源表名里的换行与控制字符；码点一律用 String.fromCharCode 构造，不写转义序列 =====
        {
            const CTRL = [['换行 0x0A', 0x0a], ['回车 0x0D', 0x0d], ['制表 0x09', 0x09], ['DEL 0x7F', 0x7f], ['NEL 0x85', 0x85], ['行分隔符 0x2028', 0x2028], ['段分隔符 0x2029', 0x2029], ['NUL 0x00', 0x00], ['US 0x1F', 0x1f]];   // R1 第 7 项：补两个端点字符
            const E_SYS = '源系统不能包含换行或控制字符', E_CMT = '表描述不能包含换行或控制字符', E_SRC = '源表名不合法：仅允许字母/数字/下划线（可含单层 schema.）';
            const bad = (ch) => `前${String.fromCharCode(ch)}后`;
            // 注册（POST /api/models）：七种字符 × 三个字段，逐一 400 + 文案 + 无 code（这个入口原本的 400 就只有 error 字段）+ 零写入（命名空间快照不变、该名字没有行）
            for (const [label, ch] of CTRL) {
                for (const [field, wantMsg] of [['source_system', E_SYS], ['table_comment', E_CMT], ['source_table', E_SRC]]) {
                    const name = nm(`ct_${field}_${ch.toString(16)}`);
                    const before = await stateSnapshot();
                    const r = await reg(adminTok, name, { [field]: bad(ch) });
                    check(`注册 ${field} 含${label} → 400「${wantMsg}」，无 code，零写入（快照不变、没有这个名字的行）`, r.status === 400 && r.body && r.body.error === wantMsg && r.body.code === undefined && (await stateSnapshot()) === before && (await rowsByName(name)).length === 0, JSON.stringify(r));
                }
            }
            // 两个字段同时含控制字符：先报源系统
            const rBoth = await reg(adminTok, nm('ct_both'), { source_system: bad(0x0a), table_comment: bad(0x0a) });
            check('注册 源系统与表描述都含换行 → 400，先报源系统', rBoth.status === 400 && rBoth.body.error === E_SYS && (await rowsByName(nm('ct_both'))).length === 0, JSON.stringify(rBoth));
            // 非文本的值（R1 第 3 项）：source_system / table_comment 只收文本（字符串，或没带 / null）；数组、数字、布尔、对象一律 400「…必须是文本」，零写入。
            //   （数据库驱动对数组与对象存的是字面的 [object Object]，所以不存在「数组把换行带进库」；这里是直接的类型规则，不再按转成文本后的样子判定。）
            const NON_TEXT = [['数组', () => [bad(0x0a)], 'arr'], ['数字', () => 123, 'num'], ['布尔', () => true, 'bool'], ['对象', () => ({ a: 1 }), 'obj']];   // 第三项是写进表名的 ASCII 标签（表名只允许字母数字下划线）
            for (const [field, wantMsg] of [['source_system', '源系统必须是文本'], ['table_comment', '表描述必须是文本']]) {
                for (const [kind, mkv, tag] of NON_TEXT) {
                    const name = nm(`ct_nt_${field}_${tag}`);
                    const before = await stateSnapshot();
                    const r = await reg(adminTok, name, { [field]: mkv() });
                    check(`注册 ${field} 是${kind} → 400「${wantMsg}」，无 code，零写入（快照不变、没有这个名字的行）`, r.status === 400 && r.body && r.body.error === wantMsg && r.body.code === undefined && (await stateSnapshot()) === before && (await rowsByName(name)).length === 0, JSON.stringify(r));
                }
            }
            // null 与没带仍然通过（只收文本不等于必填）
            const nnName = nm('ct_null_ok');
            const rNull = await reg(adminTok, nnName, { source_system: null, table_comment: null });
            check('注册 source_system / table_comment 为 null → 200（不是非文本）', rNull.status === 200, JSON.stringify(rNull));
            // 先源系统后表描述：源系统含换行、表描述是数字 → 报源系统；源系统是数字、表描述含换行 → 报源系统的类型错误
            const rOrd1 = await reg(adminTok, nm('ct_ord1'), { source_system: bad(0x0a), table_comment: 123 });
            check('注册 源系统含换行、表描述是数字 → 先报源系统的控制字符', rOrd1.status === 400 && rOrd1.body.error === E_SYS && (await rowsByName(nm('ct_ord1'))).length === 0, JSON.stringify(rOrd1));
            const rOrd2 = await reg(adminTok, nm('ct_ord2'), { source_system: 123, table_comment: bad(0x0a) });
            check('注册 源系统是数字、表描述含换行 → 先报源系统必须是文本', rOrd2.status === 400 && rOrd2.body.error === '源系统必须是文本' && (await rowsByName(nm('ct_ord2'))).length === 0, JSON.stringify(rOrd2));
            // R2（codex 133 L-b）：源表名没带 / null / 空串 = 没有源表名（放行）；其它非文本（含 false、0 这类假值）→ 400「源表名必须是文本」，不抛、零写入
            const E_SRC_TYPE = '源表名必须是文本';
            const NON_TEXT_SRC = [['false', () => false, 'false'], ['0', () => 0, 'zero'], ['数字 123', () => 123, 'num'], ['数组 [a]', () => ['a'], 'arr'], ['空对象 {}', () => ({}), 'obj'], ['{toString: null} 的对象', () => ({ toString: null }), 'tsnull']];
            for (const [kind, mkv, tag] of NON_TEXT_SRC) {
                const name = nm(`ct_src_${tag}`);
                const before = await stateSnapshot();
                const r = await reg(adminTok, name, { source_table: mkv() });
                check(`注册 source_table 是${kind} → 400「${E_SRC_TYPE}」，无 code，零写入（快照不变、没有这个名字的行）`, r.status === 400 && r.body && r.body.error === E_SRC_TYPE && r.body.code === undefined && (await stateSnapshot()) === before && (await rowsByName(name)).length === 0, JSON.stringify(r));
            }
            for (const [kind, extra, tag] of [['没带', {}, 'absent'], ['为 null', { source_table: null }, 'null'], ['为空串', { source_table: '' }, 'empty']]) {
                const name = nm(`ct_src_ok_${tag}`);
                const r = await reg(adminTok, name, extra);
                const row = (await rowsByName(name))[0];
                check(`注册 source_table ${kind} → 200（当作没有源表名），行已写入且 source_table 是 NULL`, r.status === 200 && !!row && row.source_table === null, JSON.stringify({ r, row }));
            }
            // 合法值照常成功：中文、空格、中文标点、括号、连字符
            const okName = nm('ct_ok');
            const okSys = '内部系统 (BMS)-一期', okCmt = '客户主数据：含（括号）、顿号 - 连字符 与 空格';
            const rOk = await reg(adminTok, okName, { source_system: okSys, table_comment: okCmt, source_table: 'dbo.内部交易客户' });
            const okRow = (await rowsByName(okName))[0];
            check('注册 合法的中文 / 空格 / 中文标点 / 括号 / 连字符 → 200，三个字段原样落库', rOk.status === 200 && !!okRow && okRow.source_system === okSys && okRow.table_comment === okCmt && okRow.source_table === 'dbo.内部交易客户', JSON.stringify({ rOk, okRow }));
            probeClean('控制字符（注册）');

            // 批量：一批里一行坏、两行好——好的两行写入，坏的一行在 errors 里，计数正确
            const g1 = nm('ctb_g1'), g2 = nm('ctb_g2'), b1 = nm('ctb_b1');
            const rb = await api('POST', '/api/models/batch', adminTok, [
                { layer: 'DWD', table_name: g1, table_comment: okCmt, source_system: okSys },
                { layer: 'DWD', table_name: b1, table_comment: bad(0x0a) },
                { layer: 'DWD', table_name: g2, table_comment: '好', source_system: '好 系统' },
            ]);
            for (const nme of [g1, g2]) for (const x of await rowsByName(nme)) createdIds.push(x.id);
            check('批量 一坏两好 → 200，success = 2、failed = 1、unknown = 0，errors 恰为「第2行: 表描述不能包含换行或控制字符」', rb.status === 200 && rb.body && rb.body.success === 2 && rb.body.failed === 1 && rb.body.unknown === 0 && JSON.stringify(rb.body.errors) === JSON.stringify([`第2行: ${E_CMT}`]), JSON.stringify(rb));
            const rg1 = (await rowsByName(g1))[0];
            check('批量 一坏两好：两行好的已写入（字段原样），坏的一行没有落库', (await rowsByName(g1)).length === 1 && (await rowsByName(g2)).length === 1 && !!rg1 && rg1.source_system === okSys && rg1.table_comment === okCmt && (await rowsByName(b1)).length === 0);
            // 批量：七种字符 × 三个字段，每批「好一行 + 坏一行」，坏的一行逐行拒绝、好的一行照常写入
            for (const [label, ch] of CTRL) {
                for (const [field, wantMsg] of [['source_system', E_SYS], ['table_comment', E_CMT], ['source_table', `源表名 前 后 不合法（仅允许字母/数字/下划线，可含单层 schema.）`]]) {   // R1 第 4 项：回显前把控制字符换成一个空格，响应里不带原始控制字符
                    const gn = nm(`ctb_${field}_${ch.toString(16)}_g`), bn = nm(`ctb_${field}_${ch.toString(16)}_b`);
                    const r = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: gn }, { layer: 'DWD', table_name: bn, [field]: bad(ch) }]);
                    for (const x of await rowsByName(gn)) createdIds.push(x.id);
                    check(`批量 ${field} 含${label} → 该行拒绝（errors 恰为「第2行: …」）、另一行写入，success = 1 / failed = 1`, r.status === 200 && r.body && r.body.success === 1 && r.body.failed === 1 && JSON.stringify(r.body.errors) === JSON.stringify([`第2行: ${wantMsg}`]) && (await rowsByName(gn)).length === 1 && (await rowsByName(bn)).length === 0, JSON.stringify(r));
                }
            }
            // R1 第 3 项：批量里 source_system / table_comment 只收文本，逐行拒绝；每批「好一行 + 坏一行」，好的照常写入
            for (const [field, wantMsg] of [['source_system', '源系统必须是文本'], ['table_comment', '表描述必须是文本']]) {
                for (const [kind, mkv, tag] of NON_TEXT) {
                    const gn = nm(`ctb_nt_${field}_${tag}_g`), bn = nm(`ctb_nt_${field}_${tag}_b`);
                    const r = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: gn }, { layer: 'DWD', table_name: bn, [field]: mkv() }]);
                    for (const x of await rowsByName(gn)) createdIds.push(x.id);
                    check(`批量 ${field} 是${kind} → 该行拒绝（errors 恰为「第2行: ${wantMsg}」）、另一行写入，success = 1 / failed = 1，坏行没有落库`, r.status === 200 && r.body && r.body.success === 1 && r.body.failed === 1 && JSON.stringify(r.body.errors) === JSON.stringify([`第2行: ${wantMsg}`]) && (await rowsByName(gn)).length === 1 && (await rowsByName(bn)).length === 0, JSON.stringify(r));
                }
            }
            // R1 第 4 项：坏行的错误文案不许抛异常。source_table = {toString: null}：原来回显它的模板字符串抛 TypeError，在逐行 try 之外，整批 500、后面的行不处理
            {
                const gA = nm('ctb_thr_a'), gB = nm('ctb_thr_b'), bX = nm('ctb_thr_x');
                const r = await api('POST', '/api/models/batch', adminTok, [
                    { layer: 'DWD', table_name: gA },
                    { layer: 'DWD', table_name: bX, source_table: { toString: null } },
                    { layer: 'DWD', table_name: gB },
                ]);
                for (const nme of [gA, gB]) for (const x of await rowsByName(nme)) createdIds.push(x.id);
                check('批量 三行 [好, source_table 是 {toString: null}, 好] → 200，success = 2、failed = 1，errors 恰为「第2行: 源表名必须是文本」', r.status === 200 && r.body && r.body.success === 2 && r.body.failed === 1 && JSON.stringify(r.body.errors) === JSON.stringify(['第2行: 源表名必须是文本']), JSON.stringify(r));
                check('批量 三行：两行好的都落库，坏行没有落库', (await rowsByName(gA)).length === 1 && (await rowsByName(gB)).length === 1 && (await rowsByName(bX)).length === 0);
                // R2（codex 133 L-b）：每种非文本的源表名各一批「好一行 + 坏一行」（false、0 原来跳过校验）；没带 / null / 空串一批三行都成功、source_table 是 NULL
                for (const [kind, mkv, tag] of NON_TEXT_SRC) {
                    const gn = nm(`ctb_src_${tag}_g`), bn = nm(`ctb_src_${tag}_b`);
                    const r = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: gn }, { layer: 'DWD', table_name: bn, source_table: mkv() }]);
                    for (const x of await rowsByName(gn)) createdIds.push(x.id);
                    check(`批量 source_table 是${kind} → 该行拒绝（errors 恰为「第2行: ${E_SRC_TYPE}」）、另一行写入，success = 1 / failed = 1，坏行没有落库`, r.status === 200 && r.body && r.body.success === 1 && r.body.failed === 1 && JSON.stringify(r.body.errors) === JSON.stringify([`第2行: ${E_SRC_TYPE}`]) && (await rowsByName(gn)).length === 1 && (await rowsByName(bn)).length === 0, JSON.stringify(r));
                }
                {
                    const nA = nm('ctb_src_ok_absent'), nN = nm('ctb_src_ok_null'), nE = nm('ctb_src_ok_empty');
                    const r = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: nA }, { layer: 'DWD', table_name: nN, source_table: null }, { layer: 'DWD', table_name: nE, source_table: '' }]);
                    const rows = [];
                    for (const nme of [nA, nN, nE]) for (const x of await rowsByName(nme)) { createdIds.push(x.id); rows.push(x); }
                    check('批量 source_table 没带 / null / 空串 → 三行都成功（success = 3、failed = 0），三行的 source_table 都是 NULL', r.status === 200 && r.body && r.body.success === 3 && r.body.failed === 0 && rows.length === 3 && rows.every((x) => x.source_table === null), JSON.stringify({ r, rows }));
                }
                // 表名同理：table_name 是 {toString: null} 时不回显原值
                const gC = nm('ctb_thr_c');
                const r2 = await api('POST', '/api/models/batch', adminTok, [{ layer: 'DWD', table_name: { toString: null } }, { layer: 'DWD', table_name: gC }]);
                for (const x of await rowsByName(gC)) createdIds.push(x.id);
                check('批量 table_name 是 {toString: null} → 200，该行报「第1行: 表名必须是文本」，后一行照常写入', r2.status === 200 && r2.body && r2.body.success === 1 && r2.body.failed === 1 && JSON.stringify(r2.body.errors) === JSON.stringify(['第1行: 表名必须是文本']) && (await rowsByName(gC)).length === 1, JSON.stringify(r2));
                // 行本身不是对象（null / 数字 / 数组）：现状就是「行数据必须是对象」且不中断后面的行，钉住
                const gD = nm('ctb_thr_d');
                const r3 = await api('POST', '/api/models/batch', adminTok, [null, 5, [1, 2], { layer: 'DWD', table_name: gD }]);
                for (const x of await rowsByName(gD)) createdIds.push(x.id);
                check('批量 行是 null / 数字 / 数组 → 各报「行数据必须是对象」，不中断后面的行（最后一行落库）', r3.status === 200 && r3.body && r3.body.success === 1 && r3.body.failed === 3 && JSON.stringify(r3.body.errors) === JSON.stringify(['第1行: 行数据必须是对象', '第2行: 行数据必须是对象', '第3行: 行数据必须是对象']) && (await rowsByName(gD)).length === 1, JSON.stringify(r3));
            }
            probeClean('控制字符（批量）');
        }

        const claim = await api('POST', '/api/claim', adminTok, { id: 1 });
        check('C7 领取路径与正向探针解耦，返回通用 404', claim.status === 404 && claim.body?.error === 'API endpoint not found', JSON.stringify(claim));

        // ===== 全程：整份日志（偏移 0）再核一次 =====
        {
            const whole = readProbeLines(PROBE_FILE, 0);
            check('全程（整份日志）：探针日志可读且无坏行', !whole.err && whole.bad === 0, whole.err || `bad=${whole.bad}`);
            check('全程（整份日志）：无任何 violation', whole.lines.filter((l) => l.kind === 'violation').length === 0, JSON.stringify(whole.lines.filter((l) => l.kind === 'violation').slice(0, 2)));
            check('全程（整份日志）：没有 POST /api/models、POST /api/models/batch 的 pending 行', whole.lines.filter((l) => l.kind === 'pending' && KEYS2.includes(l.key)).length === 0, JSON.stringify(whole.lines.filter((l) => l.kind === 'pending' && KEYS2.includes(l.key)).slice(0, 2)));
            const dist = {};
            for (const l of whole.lines) dist[l.kind] = (dist[l.kind] || 0) + 1;
            results.push(`  ℹ️ 探针日志 kind 分布：${JSON.stringify(dist)}`);
        }
    } catch (e) {
        check('e2e 执行异常', false, e.message + '\n' + (e.stack || ''));
    } finally {
        try {
            const ce = await cleanup();
            if (ce.length) check('清理夹具', false, ce.join('；'));
            const left = await dbAll('SELECT id FROM data_models WHERE instr(lower(table_name), ?) = 1', [PREFIX]).catch(() => [{ id: -1 }]);
            check('清理后：本轮命名空间内没有残留行', left.length === 0, JSON.stringify(left.slice(0, 3)));
        } catch (e) { check('清理夹具', false, '清理自身异常：' + (e && e.message)); }
        if (fail > 0 && PROBE_FILE) {
            try { fs.copyFileSync(PROBE_FILE, path.join(tmpDir, 'mc-write-probe.jsonl')); tmpUsed = true; } catch (_) { /* 取证副本失败不影响判定 */ }
        }
        try { await fx.teardown(); } catch (e) { check('teardown（收掉自起实例；实例停止时的探针收口点有 violation 也会在这里抛）', false, e.message); }
        if (!tmpUsed && fail === 0) {
            try { for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f)); fs.rmdirSync(tmpDir); } catch (_) { /* 清理失败：留给系统临时目录 */ }
        } else results.push(`  ℹ️ 失败现场保留：${tmpDir}`);
    }

    console.log('─────── #121 C1b1 注册 / 批量注册入锁 HTTP e2e 结果 ───────');
    results.forEach((l) => console.log(l));
    console.log(`\n总判定：${fail === 0 ? '✅ PASS' : '❌ FAIL'}（${pass} 通过 / ${fail} 失败）`);
    console.log(`verify-mc-c1b1-register-http PASS=${pass} FAIL=${fail}`);
    fx.finish(fail === 0 ? 0 : 1);   // 收尾：teardown 之后设退出码 + 10 秒 unref 兜底（不直接 process.exit：Node v24 / Windows 上 fetch 刚完成就 exit 会触发 libuv 断言）
})().catch(async (e) => {
    console.error('verify-mc-c1b1-register-http 启动失败：', e && e.stack || e);
    try { await fx.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

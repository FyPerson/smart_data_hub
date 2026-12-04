/**
 * #121 C1a2 模型写路由 HTTP 验证与持锁探针核对。
 * #121 C5f（2026-11-30）：退役三个旧脚本路由。comment-split、change-log、validate、semantic-review 仍用本套件核对。
 * 对已存在模型请求退役路由应返回 404 且整行不变。保留故障日志回滚、只读预检、探针正向对照和清理。
 * 测试由 test-env 起临时实例。validate 只驱动到 404 / 403 分支。
 */
'use strict';
const path = require('path');
const fs = require('fs');
const os = require('os');
const sqlite3 = require('sqlite3');
const fx = require('./_test-fixture');
const testEnv = require('./lib/test-env');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');

// 每轮独立命名空间（codex 68-L2）：复用同一隔离实例的并行运行互不干扰。RUN_ID = 进程号（36 进制）+ 4 位随机小写字母数字，只含 [a-z0-9]，可安全拼进 SQL 字面量；
//   夹具表名前缀、两个触发器名都带 RUN_ID；清理按本轮记录的模型 id 删关联行，触发器 WHEN 用 instr(...) = 1 做字面前缀比较（不用带 _ 通配的 LIKE）。
//   （模块顶层只放声明——测试隔离静态守卫 R6 不许顶层可执行语句——所以这些名字在入口里由 initNamespace() 赋值。）
let RUN_ID = '';
let PREFIX = '';
let TRIGGER = '';        // BEFORE INSERT … RAISE(ABORT)：INSERT 抛错
let TRIGGER_IGN = '';    // BEFORE INSERT … RAISE(IGNORE)：INSERT 不抛错、changes = 0（writeModelChangeLog 的行数不变量）
let FAIL_PREFIX = '';    // 触发器盯的夹具名前缀（字面前缀，触发器里用 instr(...) = 1 比较）
let IGN_PREFIX = '';
function initNamespace() {
    RUN_ID = `${process.pid.toString(36)}${Math.random().toString(36).slice(2, 6).replace(/[^a-z0-9]/g, 'x')}`;
    PREFIX = `mcc1a2${RUN_ID}_`;
    TRIGGER = `mcc1a2_fail_${RUN_ID}`;
    TRIGGER_IGN = `mcc1a2_ign_${RUN_ID}`;
    FAIL_PREFIX = `${PREFIX}fail_`;
    IGN_PREFIX = `${PREFIX}ign_`;
}
const createdIds = [];   // 本轮 insertModel 建的模型 id（清理用）
const LOCKED_KEYS = [
    'PUT /api/models/:id/comment-split',
    'POST /api/models/:id/change-log',
    'POST /api/models/:id/validate',
    'POST /api/models/:id/semantic-review',
];

let BASE = null;
let DB_FILE = null;
let PROBE_FILE = null;
let pass = 0, fail = 0;
const results = [];
function check(name, cond, detail) {
    if (cond) { pass++; results.push(`  ✅ ${name}`); }
    else { fail++; results.push(`  ❌ ${name}${detail ? ' · ' + detail : ''}`); }
}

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
            const out = { lastID: this && this.lastID, changes: this && this.changes };   // this 只在回调同步段有效，先取出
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

let seq = 0;
async function insertModel(layer, extra) {
    seq += 1;
    const tableName = `${PREFIX}${(extra && extra.tag) || ''}${Date.now().toString(36)}_${seq}`;   // tag = 'fail_' 的夹具会被故障注入触发器盯上（见第 8 组）
    const x = Object.assign({ table_comment: null }, extra || {});
    const r = await dbRun(
        `INSERT INTO data_models (layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, status, source_table, source_system, model_type, created_by_id, category, config_mode, is_deleted)
         VALUES (?, 'MCDOM', ?, ?, 'mc_tech', 'mc_biz', 'di', 'DEVELOPING', 'src_a', 'SYS_A', 'TABLE', 1, 'general', 'standard', 0)`,
        [layer, tableName, x.table_comment]
    );
    createdIds.push(r.lastID);
    return { id: r.lastID, table: tableName };
}
const modelRow = (id) => dbGet('SELECT * FROM data_models WHERE id = ?', [id]);
const logsOf = async (token, id) => (await api('GET', `/api/models/${id}/change-logs`, token)).body || [];

/**
 * 读探针日志文件 file 中 offset 字节之后追加的行（offset 缺省 0 = 整份）；返回 { lines, bad, err, size }（解析不了的行计 bad；文件不存在 → err，size 0）。
 * 纯函数（只读文件），进程内单元断言（第 0 组）用合成日志直接测它。
 */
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
/** offset 之后的新行里找满足 pred 的第一条；找不到返回 null（纯函数，单元断言用） */
function findProbeLine(file, offset, pred) { return readProbeLines(file, offset).lines.find(pred) || null; }
/** 有界等待（最多 timeoutMs，按「新行出现」为信号轮询，不用固定 sleep）：offset 之后出现满足 pred 的行就返回它，超时返回 null */
async function waitProbeLine(file, offset, pred, timeoutMs) {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const hit = findProbeLine(file, offset, pred);
        if (hit || Date.now() >= deadline) return hit;
        await new Promise((r) => setTimeout(r, 25));
    }
}

/** 正向对照的匹配条件：pending 行 + 路由键 + 表 + UPDATE + 行时间戳不早于 sinceMs（请求发出时刻） */
const probePendingPred = (key, table, sinceMs) => (l) => l.kind === 'pending' && l.key === key && l.table === table && l.verb === 'UPDATE' && Date.parse(l.t) >= sinceMs;

let probeMark = 0;   // 本组开始时探针日志的字节数：每组之后的核对只看这之后追加的行（历史行既不能掩盖、也不能误报）；probeClean 核对完把它推进到当前末尾
/** 探针日志核对（两个方向）：没有 violation；没有这 4 个路由键的 pending 行。label 是用例组名；只看本组开始（probeMark）以来追加的行 */
function probeClean(label) {
    const { lines, bad, err, size } = readProbeLines(PROBE_FILE, probeMark);
    const viol = lines.filter((l) => l.kind === 'violation');
    const pend = lines.filter((l) => l.kind === 'pending' && LOCKED_KEYS.includes(l.key));
    check(`${label}：探针日志可读且无坏行`, !err && bad === 0, err || `bad=${bad}`);
    check(`${label}：探针日志无任何 violation（锁外写模型中心表）`, viol.length === 0, JSON.stringify(viol.slice(0, 2)));
    check(`${label}：探针日志里没有这 4 个路由键的 pending 行（已不在待入锁名单）`, pend.length === 0, JSON.stringify(pend.slice(0, 2)));
    probeMark = size;
}

async function dropTrigger() { await dbRun(`DROP TRIGGER IF EXISTS ${TRIGGER}`); await dbRun(`DROP TRIGGER IF EXISTS ${TRIGGER_IGN}`); }

/** 清理：只删本轮建的东西——触发器按本轮名字 DROP，关联行按本轮记录的模型 id 删（不再按前缀 LIKE 扫） */
async function cleanup() {
    const errs = [];
    const ids = createdIds.filter((x) => Number.isInteger(x));
    const stmts = [`DROP TRIGGER IF EXISTS ${TRIGGER}`, `DROP TRIGGER IF EXISTS ${TRIGGER_IGN}`];
    if (ids.length) {
        const inList = ids.join(',');
        stmts.push(`DELETE FROM model_change_logs WHERE model_id IN (${inList})`, `DELETE FROM model_test_records WHERE model_id IN (${inList})`, `DELETE FROM model_versions WHERE model_id IN (${inList})`, `DELETE FROM data_models WHERE id IN (${inList})`);
    }
    for (const sql of stmts) {
        try { await dbRun(sql); } catch (e) { errs.push(`${sql} 失败：${e && e.message}`); }
    }
    return errs;
}

(async () => {
    await fx.ready();   // 先于任何写库 / 网络请求
    initNamespace();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c1a2-'));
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

        // ===== 0. lock-http.js 进程内单元断言（假 res / 假 logger，不走 HTTP）=====
        {
            const LH = require('../routes/model-center/lock-http');
            const { ApiError } = require('../routes/model-center/write-lock');
            const mkRes = () => ({ statusCode: null, body: null, status(c) { this.statusCode = c; return this; }, json(b) { this.body = b; return this; } });
            const logs = []; const fakeLogger = { error: (m) => logs.push(String(m)) };
            const rBad = mkRes();
            const handledBad = LH.sendLockReply(rBad, { configRevBumped: true }, 'unit-label', fakeLogger);
            check('lock-http 单元：sendLockReply 收到非回复对象 → 返回 true、500 + code MC_NO_REPLY、logger.error 带 label', handledBad === true && rBad.statusCode === 500 && rBad.body && rBad.body.code === 'MC_NO_REPLY' && logs.length === 1 && /unit-label/.test(logs[0]), JSON.stringify({ handledBad, st: rBad.statusCode, body: rBad.body, logs }));
            const rUndef = mkRes();
            LH.sendLockReply(rUndef, undefined, 'unit-undef', fakeLogger);
            check('lock-http 单元：sendLockReply 收到 undefined（分支漏 return）同样 500 MC_NO_REPLY', rUndef.statusCode === 500 && rUndef.body.code === 'MC_NO_REPLY' && logs.length === 2 && /unit-undef/.test(logs[1]));
            const rOk = mkRes(); const logsBefore = logs.length;
            const handledOk = LH.sendLockReply(rOk, LH.lockReply(409, { error: 'x', current: null }), 'unit-ok', fakeLogger);
            check('lock-http 单元：sendLockReply 收到回复对象 → status 与 body 原样、不记 ERROR', handledOk === true && rOk.statusCode === 409 && JSON.stringify(rOk.body) === JSON.stringify({ error: 'x', current: null }) && logs.length === logsBefore);
            check('lock-http 单元：isLockReply 只认 lockReply 造的对象', LH.isLockReply(LH.lockReply(200, {})) === true && LH.isLockReply({ status: 200, body: {} }) === false && LH.isLockReply(null) === false);
            const rApi = mkRes();
            const apiHandled = LH.respondApiError(rApi, new ApiError(503, 'MC_LOCK_BUSY', '系统繁忙，请稍后重试', { extra: 1 }));
            check('lock-http 单元：respondApiError 对 ApiError → true、status = err.status、body = { error, code, ...extra }', apiHandled === true && rApi.statusCode === 503 && rApi.body.error === '系统繁忙，请稍后重试' && rApi.body.code === 'MC_LOCK_BUSY' && rApi.body.extra === 1, JSON.stringify({ st: rApi.statusCode, body: rApi.body }));
            const rPlain = mkRes();
            const plainHandled = LH.respondApiError(rPlain, new Error('boom'));
            check('lock-http 单元：respondApiError 对非 ApiError → false，不碰 res（交路由原有的 500 处理）', plainHandled === false && rPlain.statusCode === null && rPlain.body === null);
        }

        // ===== 0b. 探针日志「偏移之后的新行」匹配函数的进程内单元断言（合成日志，codex 68-M2 的反例：历史行不得让正向对照通过）=====
        {
            const synth = path.join(tmpDir, 'synthetic-probe.jsonl');
            const KEY = 'PUT /api/models/:id';
            const row = (t, extra) => JSON.stringify(Object.assign({ t, kind: 'pending', key: KEY, table: 'data_models', verb: 'UPDATE', sql: 'UPDATE data_models SET x = ?', until: 'C1d' }, extra || {})) + '\n';
            const tReq = Date.parse('2026-11-07T10:00:00.000Z');
            fs.writeFileSync(synth, row('2026-11-07T09:00:00.000Z'));   // 历史行：同键同表同动词，但早于本次请求
            const off = probeSize(synth);
            const pred = probePendingPred(KEY, 'data_models', tReq);
            check('探针日志匹配单元：预置同键同表的历史 pending 行、偏移设在它之后、之后不追加 → 未找到（正向对照判红路径）', findProbeLine(synth, off, pred) === null && (await waitProbeLine(synth, off, pred, 120)) === null);
            check('探针日志匹配单元：偏移设为 0（把历史行也算进来）时，时间戳早于请求的历史行仍不匹配', findProbeLine(synth, 0, pred) === null);
            fs.appendFileSync(synth, row('2026-11-07T10:00:00.500Z', { key: 'POST /api/other' }));
            fs.appendFileSync(synth, row('2026-11-07T10:00:00.600Z', { table: 'model_change_logs', verb: 'INSERT' }));
            check('探针日志匹配单元：偏移之后追加的行键 / 表 / 动词不符 → 仍未找到', findProbeLine(synth, off, pred) === null);
            fs.appendFileSync(synth, row('2026-11-07T10:00:01.000Z'));
            check('探针日志匹配单元：偏移之后追加一条匹配行 → 找到（且只返回偏移之后的那条）', (() => { const h = findProbeLine(synth, off, pred); return !!h && h.t === '2026-11-07T10:00:01.000Z'; })());
            const waited = (async () => { const p = waitProbeLine(synth, probeSize(synth), pred, 1500); setTimeout(() => fs.appendFileSync(synth, row('2026-11-07T10:00:05.000Z')), 100); return p; })();
            check('探针日志匹配单元：waitProbeLine 有界等待——等待期间追加的匹配行被捡到', (await waited) !== null);
            fs.appendFileSync(synth, '这不是 JSON\n');
            check('探针日志匹配单元：解析不了的行计 bad（不静默吞掉）', readProbeLines(synth, off).bad === 1);
            probeMark = probeSize(PROBE_FILE);   // 本组之前没有 HTTP 流量；真实日志的「本组起点」从这里开始
        }

        const adminTok = await fx.signAs(fx.ADMIN_ID);
        const userTok = await fx.signAs(fx.CONTACT_ID);   // role = user，不是 mc_tech，也不是任务负责人：canOperateModel 为假
        const adminRow = await dbGet('SELECT username, display_name FROM users WHERE id = ?', [fx.ADMIN_ID]);

        // ===== 1. comment-split（txn = true：precheck 在锁内、事务体首条条件 UPDATE、成功才写变更日志）=====
        {
            const m = await insertModel('DWD', { table_comment: 'old-comment' });
            const url = `/api/models/${m.id}/comment-split`;
            const body = { expected: { table_comment: 'old-comment', impl_note: null }, set: { table_comment: 'new-comment', impl_note: 'impl-1' } };
            const r1 = await api('PUT', url, adminTok, body);
            const row1 = await modelRow(m.id);
            check('comment-split 成功：200 + 文案不变', r1.status === 200 && r1.body && r1.body.message === '表注释拆分写入成功', JSON.stringify(r1));
            check('comment-split 成功：table_comment / impl_note 已写入、config_rev 不变（B 类）', row1.table_comment === 'new-comment' && row1.impl_note === 'impl-1' && row1.config_rev === 1, JSON.stringify(row1));
            const lg1 = (await logsOf(adminTok, m.id)).filter((l) => l.action === 'UPDATE' && l.change_type === 'basic_info');
            check('comment-split 成功：响应返回时变更日志已写入（await，GET 立即能看到 1 条 UPDATE / basic_info）', lg1.length === 1, JSON.stringify(lg1.map((l) => l.change_summary)));
            const r2 = await api('PUT', url, adminTok, body);   // expected 已过期 → 条件落空
            const row2 = await modelRow(m.id);
            check('comment-split 条件落空：409 precondition_failed 并带当前值', r2.status === 409 && r2.body && r2.body.error === 'precondition_failed' && r2.body.current && r2.body.current.table_comment === 'new-comment', JSON.stringify(r2));
            check('comment-split 条件落空：零写入（行不变、变更日志仍是 1 条）', row2.table_comment === 'new-comment' && row2.impl_note === 'impl-1' && (await logsOf(adminTok, m.id)).filter((l) => l.change_type === 'basic_info').length === 1);
            const r3 = await api('PUT', url, adminTok, { expected: { table_comment: 'new-comment', impl_note: 'impl-1' }, set: { table_comment: 'new-comment', impl_note: 'impl-1' } });
            check('comment-split 空操作（expected 与 set 全等且条件满足）：200 noChange，不写日志', r3.status === 200 && r3.body && r3.body.noChange === true && (await logsOf(adminTok, m.id)).filter((l) => l.change_type === 'basic_info').length === 1, JSON.stringify(r3));
            // codex 67-M1：预检统一核对存在性 / 删除 / 归属 / 旧值——已删除的模型提交「非空修改」也在预检里 409（带当前值），不开事务、行不变、无日志
            //   （测试实例读不到锁的 onTxBegun 钩子，「没开事务」不硬造观察，用「行未变 + 0 条日志 + 409 带 is_deleted=1 的当前值」；BEGIN 占用时白报 503 的情形无法在这里制造）
            const dm = await insertModel('DWD', { table_comment: 'del-old' });
            await dbRun('UPDATE data_models SET is_deleted = 1 WHERE id = ?', [dm.id]);
            const rDel = await api('PUT', `/api/models/${dm.id}/comment-split`, adminTok, { expected: { table_comment: 'del-old', impl_note: null }, set: { table_comment: 'del-new', impl_note: 'x' } });
            const dmRow = await modelRow(dm.id);
            check('comment-split 已删除模型 + 非空修改：预检 409 precondition_failed（current.is_deleted = 1），行不变、0 条日志', rDel.status === 409 && rDel.body && rDel.body.error === 'precondition_failed' && rDel.body.current && rDel.body.current.is_deleted === 1 && dmRow.table_comment === 'del-old' && dmRow.impl_note === null && (await dbGet('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?', [dm.id])).n === 0, JSON.stringify({ rDel, row: [dmRow.table_comment, dmRow.impl_note] }));
            // codex 68 建议：证明预检 409 发生在 BEGIN 之前——测试自己的连接 BEGIN IMMEDIATE 占住写锁，再对已删除模型发非空 comment-split，必须在释放占用之前就收到 409。
            //   依据：实例连接的 busy_timeout = 5000 ms（server.js:1083 的 PRAGMA）。若实现先 BEGIN IMMEDIATE，会在占用下等满 5 秒后得到 503 MC_TX_BUSY，比这里的 3 秒期限晚 2 秒，一定判红；
            //   预检里的读（SELECT）不被写锁挡住（占用者只持 RESERVED 锁）。占用在 finally 里 ROLLBACK 释放，期限超过时也要把挂起的请求收回来。
            {
                const holder = await new Promise((resolve, reject) => { const d = new sqlite3.Database(DB_FILE, sqlite3.OPEN_READWRITE, (oe) => (oe ? reject(oe) : resolve(d))); });
                const runOn = (d, sql) => new Promise((resolve, reject) => d.run(sql, (e) => (e ? reject(e) : resolve())));
                let heldRes = null; let reqP = null; let timer = null; let elapsed = -1;
                try {
                    await runOn(holder, 'BEGIN IMMEDIATE');
                    const t0 = Date.now();
                    reqP = api('PUT', `/api/models/${dm.id}/comment-split`, adminTok, { expected: { table_comment: 'del-old', impl_note: null }, set: { table_comment: 'del-new-2', impl_note: 'x' } });
                    heldRes = await Promise.race([reqP, new Promise((resolve) => { timer = setTimeout(() => resolve('TIMEOUT'), 3000); })]);
                    elapsed = Date.now() - t0;
                } finally {
                    if (timer) clearTimeout(timer);
                    try { await runOn(holder, 'ROLLBACK'); } catch (_) { /* 没开成事务就没有可回滚的 */ }
                    await new Promise((resolve) => holder.close(() => resolve()));
                    if (reqP) { try { await reqP; } catch (_) { /* 已在上面判定 */ } }
                }
                check('comment-split 预检 409 不开事务：外部连接 BEGIN IMMEDIATE 占住写锁期间，已删除模型 + 非空修改在 3 秒内（占用释放之前）就返回 409 precondition_failed', heldRes !== 'TIMEOUT' && heldRes && heldRes.status === 409 && heldRes.body && heldRes.body.error === 'precondition_failed' && elapsed < 3000, JSON.stringify({ heldRes, elapsed }));
            }
            const rMis = await api('PUT', url, adminTok, { expected: { table_comment: 'not-the-current', impl_note: null }, set: { table_comment: 'zzz', impl_note: null } });
            check('comment-split 旧值不符 + 非空修改：预检 409，行不变', rMis.status === 409 && rMis.body && rMis.body.error === 'precondition_failed' && (await modelRow(m.id)).table_comment === 'new-comment', JSON.stringify(rMis));
            const r4 = await api('PUT', '/api/models/99999999/comment-split', adminTok, body);
            check('comment-split 模型不存在：404（precheck skipTxn 路径）', r4.status === 404 && r4.body && r4.body.error === '模型不存在', JSON.stringify(r4));
            // 并发：5 个相同 expected 的请求。「恰好 1 个 200」本身由条件 UPDATE（WHERE 带旧值）保证，不是锁的功劳；这条只证 5 个请求经锁排队后既不死锁、也不会多个成功、响应码都落在 200 / 409。
            const par = await Promise.all([1, 2, 3, 4, 5].map((i) => api('PUT', url, adminTok, { expected: { table_comment: 'new-comment', impl_note: 'impl-1' }, set: { table_comment: `par-${i}`, impl_note: null } })));
            const st = par.map((p) => p.status).sort();
            check('comment-split 并发 5 个同 expected 请求：恰好 1 个 200、4 个 409', JSON.stringify(st) === JSON.stringify([200, 409, 409, 409, 409]), JSON.stringify(st));
            check('comment-split 并发后：变更日志恰多 1 条（共 2 条 basic_info）', (await logsOf(adminTok, m.id)).filter((l) => l.change_type === 'basic_info').length === 2);
            probeClean('comment-split');
        }

        // ===== 1b. comment-split 与控制字符（#121 C5a R1 / R4）：表描述有变且新值含控制字符 → 一律 400 零写入。2026-11-29 用户裁定取消 R1 加的「写回这个模型以前有过的值」例外（迁移回滚不能再把多行原文写回）=====
        {
            const E_NEW = '表描述不能包含换行或控制字符';
            const ch = (cp) => String.fromCharCode(cp);
            const nlText = (tag) => `${tag}甲${ch(0x0a)}乙`;                       // 含换行的多行文本
            const logN = async (id) => (await dbGet('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?', [id])).n;
            const cs = (id, expectedComment, setComment, extra) => api('PUT', `/api/models/${id}/comment-split`, adminTok, Object.assign({ expected: { table_comment: expectedComment, impl_note: null }, set: { table_comment: setComment, impl_note: null } }, extra || {}));

            // ① 新的多行文本 → 400、文案逐字、行（表描述与实现说明）与日志数都不变
            const f1 = await insertModel('DWD', { table_comment: 'plain-old' });
            await dbRun('UPDATE data_models SET impl_note = ? WHERE id = ?', ['impl-old-1', f1.id]);
            const r1 = await api('PUT', `/api/models/${f1.id}/comment-split`, adminTok, { expected: { table_comment: 'plain-old', impl_note: 'impl-old-1' }, set: { table_comment: nlText('new1'), impl_note: 'impl-new-1' } });
            const row1 = await modelRow(f1.id);
            check('comment-split 新的多行表描述 → 400 + 文案「表描述不能包含换行或控制字符」（逐字，与注册、批量注册相同）', r1.status === 400 && r1.body && r1.body.error === E_NEW, JSON.stringify(r1));
            check('comment-split 新的多行表描述被拒：表描述与实现说明都不变、0 条变更日志', row1.table_comment === 'plain-old' && row1.impl_note === 'impl-old-1' && (await logN(f1.id)) === 0, JSON.stringify([row1.table_comment, row1.impl_note]));

            // ② R4 的核心：这个模型的历史里有过这份多行文本也一样拒绝（旧实现放行）。库里先有多行原文（夹具直接写库）→ 经接口拆成单行（200、日志改前值 = 多行原文）→ 把原文写回 → 400、零写入
            const ORIG = `原文${ch(0x0a)}第二行（说明）`;
            const OTHER = `另一份${ch(0x0a)}多行文本`;
            const f2 = await insertModel('DWD', { table_comment: ORIG });
            await dbRun('UPDATE data_models SET impl_note = ? WHERE id = ?', ['impl-f2', f2.id]);
            const rSplit = await api('PUT', `/api/models/${f2.id}/comment-split`, adminTok, { expected: { table_comment: ORIG, impl_note: 'impl-f2' }, set: { table_comment: '短名', impl_note: 'impl-f2-b' } });
            const logsF2 = await dbAll('SELECT before_value FROM model_change_logs WHERE model_id = ?', [f2.id]);
            let beforeCmt = null;
            try { beforeCmt = JSON.parse(logsF2[0].before_value).table_comment; } catch (_) { beforeCmt = '<解析失败>'; }
            check('comment-split 拆分：多行原文 → 单行短名，200（写入方向不含控制字符，行为不变），日志改前值里的表描述 = 多行原文（逐字）', rSplit.status === 200 && (await modelRow(f2.id)).table_comment === '短名' && logsF2.length === 1 && beforeCmt === ORIG, JSON.stringify({ rSplit, n: logsF2.length }));
            const rBack = await api('PUT', `/api/models/${f2.id}/comment-split`, adminTok, { expected: { table_comment: '短名', impl_note: 'impl-f2-b' }, set: { table_comment: ORIG, impl_note: 'impl-f2-c' } });
            const rowF2 = await modelRow(f2.id);
            check('comment-split 把拆分前的多行原文写回（历史里有过这份文本）→ 400 + 同一文案', rBack.status === 400 && rBack.body && rBack.body.error === E_NEW, JSON.stringify(rBack));
            check('comment-split 写回历史多行原文被拒：表描述仍是短名、实现说明仍是 impl-f2-b、日志数仍是 1', rowF2.table_comment === '短名' && rowF2.impl_note === 'impl-f2-b' && (await logN(f2.id)) === 1, JSON.stringify([rowF2.table_comment, rowF2.impl_note]));
            const csF2 = (setComment) => api('PUT', `/api/models/${f2.id}/comment-split`, adminTok, { expected: { table_comment: '短名', impl_note: 'impl-f2-b' }, set: { table_comment: setComment, impl_note: 'impl-f2-b' } });   // 带上库里现有的实现说明，否则旧值不符会先回 409
            const rOther = await csF2(OTHER);
            check('comment-split 另一份多行文本（日志里没有）→ 400，行与日志数不变', rOther.status === 400 && rOther.body && rOther.body.error === E_NEW && (await modelRow(f2.id)).table_comment === '短名' && (await logN(f2.id)) === 1, JSON.stringify(rOther));
            // 与历史原文只差末尾一个换行的文本同样拒绝（没有「差一点就放行」的情形）
            const rNear = await csF2(ORIG + ch(0x0a));
            check('comment-split 与历史原文只差末尾一个换行 → 400', rNear.status === 400 && rNear.body.error === E_NEW && (await modelRow(f2.id)).table_comment === '短名', JSON.stringify(rNear));

            // ③ 别的模型日志里有同一份文本也一样拒绝（不再有任何「历史」放行路径）
            const f3 = await insertModel('DWD', { table_comment: '另一个模型-单行' });
            const rScope = await cs(f3.id, '另一个模型-单行', ORIG);
            check('comment-split 同一份多行文本只存在于别的模型的日志里 → 400', rScope.status === 400 && rScope.body.error === E_NEW && (await modelRow(f3.id)).table_comment === '另一个模型-单行' && (await logN(f3.id)) === 0, JSON.stringify(rScope));

            // ④ 日志里（任何类型 / 任何来源的记录）有一条改前值带该表描述 → 同样拒绝（R1 时这里是放行的）
            const f4 = await insertModel('DWD', { table_comment: 'plain-f4' });
            const HIST4 = `历史${ch(0x0a)}值`;
            await dbRun(`INSERT INTO model_change_logs (model_id, model_name, action, change_type, before_value, after_value, change_summary, operator_id, operator_name) VALUES (?, ?, 'UPDATE', 'basic_info', ?, NULL, 'x', 1, 'x')`, [f4.id, f4.table, JSON.stringify({ table_comment: HIST4 })]);
            const rHist4 = await cs(f4.id, 'plain-f4', HIST4);
            check('comment-split 日志里有一条改前值带该表描述 → 400（不查历史），行不变', rHist4.status === 400 && rHist4.body.error === E_NEW && (await modelRow(f4.id)).table_comment === 'plain-f4' && (await logN(f4.id)) === 1, JSON.stringify(rHist4));

            // ⑤ 各类控制字符的新值各验一次被拒：换行 \n、\r\n、单个 \r、制表符、0x00、0x1F、0x7F、0x85、U+2028、U+2029；表描述与实现说明都不变、0 条日志
            const CC_CASES = [['\\n', ch(0x0a)], ['\\r\\n', ch(0x0d) + ch(0x0a)], ['\\r', ch(0x0d)], ['\\t', ch(0x09)], ['0x00', ch(0x00)], ['0x1F', ch(0x1f)], ['0x7F', ch(0x7f)], ['0x85', ch(0x85)], ['U+2028', ch(0x2028)], ['U+2029', ch(0x2029)]];
            for (const [label, seg] of CC_CASES) {
                const f = await insertModel('DWD', { table_comment: `base-${label}` });
                await dbRun('UPDATE data_models SET impl_note = ? WHERE id = ?', ['impl-cc', f.id]);
                const r = await api('PUT', `/api/models/${f.id}/comment-split`, adminTok, { expected: { table_comment: `base-${label}`, impl_note: 'impl-cc' }, set: { table_comment: `前${seg}后`, impl_note: 'impl-cc-new' } });
                const rowF = await modelRow(f.id);
                check(`comment-split 新值含 ${label} → 400 + 文案，表描述与实现说明都不变、0 条日志`, r.status === 400 && r.body && r.body.error === E_NEW && rowF.table_comment === `base-${label}` && rowF.impl_note === 'impl-cc' && (await logN(f.id)) === 0, JSON.stringify(r));
            }

            // ⑥ 不含控制字符的任意新值：行为不变（200）
            const f6 = await insertModel('DWD', { table_comment: 'plain-f6' });
            const r6 = await cs(f6.id, 'plain-f6', '含中文、标点（括号）- 连字符 与 空格');
            check('comment-split 不含控制字符的新值 → 200（行为不变）', r6.status === 200 && (await modelRow(f6.id)).table_comment === '含中文、标点（括号）- 连字符 与 空格', JSON.stringify(r6));

            // ⑦ 库里现值本身含换行（存量坏值）：空操作先返回无变化；表描述不变只改实现说明不拦；改成不含控制字符的值能改好；改成另一份多行值仍拒
            const f7 = await insertModel('DWD', { table_comment: ORIG });
            const r7 = await cs(f7.id, ORIG, ORIG);
            check('comment-split 空操作（expected 与 set 全等，现值含换行）→ 200 noChange，不写日志，表描述逐字未变', r7.status === 200 && r7.body.noChange === true && (await logN(f7.id)) === 0 && (await modelRow(f7.id)).table_comment === ORIG, JSON.stringify(r7));
            // 表描述与库里现值相同、只改 impl_note：不拦（与编辑信息、保存版本「与现值相同不拦」同一口径）→ 200，表描述逐字未变
            const r7b = await api('PUT', `/api/models/${f7.id}/comment-split`, adminTok, { expected: { table_comment: ORIG, impl_note: null }, set: { table_comment: ORIG, impl_note: 'n' } });
            const row7b = await modelRow(f7.id);
            check('comment-split 现值含换行、请求不改表描述只改 impl_note → 200，表描述逐字未变、impl_note 已写', r7b.status === 200 && row7b.impl_note === 'n' && row7b.table_comment === ORIG && (await logN(f7.id)) === 1, JSON.stringify(r7b));
            // 现值含换行的空操作（实现说明也原样带回）
            const r7n = await api('PUT', `/api/models/${f7.id}/comment-split`, adminTok, { expected: { table_comment: ORIG, impl_note: 'n' }, set: { table_comment: ORIG, impl_note: 'n' } });
            check('comment-split 现值含换行、expected 与 set 全等（含实现说明）→ 200 noChange，日志数不变', r7n.status === 200 && r7n.body.noChange === true && (await logN(f7.id)) === 1, JSON.stringify(r7n));
            // 把它改成另一份多行值仍然被拒
            const r7c = await api('PUT', `/api/models/${f7.id}/comment-split`, adminTok, { expected: { table_comment: ORIG, impl_note: 'n' }, set: { table_comment: ORIG + String.fromCharCode(0x0a) + '多一行', impl_note: 'n' } });
            check('comment-split 现值含换行、表描述改成另一份含换行的值 → 400，行不变、日志数不变', r7c.status === 400 && r7c.body.error === E_NEW && (await modelRow(f7.id)).table_comment === ORIG && (await logN(f7.id)) === 1, JSON.stringify(r7c));
            // 把它改成不含控制字符的值：能改好
            const r7d = await api('PUT', `/api/models/${f7.id}/comment-split`, adminTok, { expected: { table_comment: ORIG, impl_note: 'n' }, set: { table_comment: '改好的单行名', impl_note: 'n2' } });
            const row7d = await modelRow(f7.id);
            check('comment-split 现值含换行、改成不含控制字符的值 → 200，表描述与实现说明已写、日志 2 条', r7d.status === 200 && row7d.table_comment === '改好的单行名' && row7d.impl_note === 'n2' && (await logN(f7.id)) === 2, JSON.stringify(r7d));

            // ⑧ impl_note 不受影响（它本来就是多行字段）
            const f8 = await insertModel('DWD', { table_comment: 'plain-f8' });
            const r8 = await api('PUT', `/api/models/${f8.id}/comment-split`, adminTok, { expected: { table_comment: 'plain-f8', impl_note: null }, set: { table_comment: 'plain-f8-new', impl_note: `实现${ch(0x0a)}说明` } });
            check('comment-split impl_note 含换行不受影响 → 200，impl_note 原样写入', r8.status === 200 && (await modelRow(f8.id)).impl_note === `实现${ch(0x0a)}说明`, JSON.stringify(r8));

            // ⑨ 旧值不符优先：expected 对不上时先 409（预检先核存在性 / 删除 / 归属 / 旧值，再核控制字符）；E_NEW 之外不再有别的文案
            const f9 = await insertModel('DWD', { table_comment: 'plain-f9' });
            const r9 = await cs(f9.id, '不是现值', nlText('f9'));
            check('comment-split 旧值不符 + 新值含换行 → 409 precondition_failed（先核旧值，再核控制字符）', r9.status === 409 && r9.body.error === 'precondition_failed', JSON.stringify(r9));
            probeClean('comment-split 控制字符');
        }

        // ===== 2. change-log =====
        const m2 = await insertModel('DIM', { table_comment: 'm2' });
        {
            const url = `/api/models/${m2.id}/change-log`;
            const r1 = await api('POST', url, adminTok, { changeSummary: 'note-c1a2-1', changeType: 'manual_note' });
            const lg = (await logsOf(adminTok, m2.id)).filter((l) => l.action === 'NOTE' && l.change_summary === 'note-c1a2-1');   // 紧接着读：证明响应等 INSERT 完成
            check('change-log：200 + 响应返回后立即 GET 就能看到这条 NOTE（响应已等 INSERT 完成）', r1.status === 200 && r1.body && r1.body.message === '变更记录已添加' && lg.length === 1, JSON.stringify({ r1, n: lg.length }));
            const r2 = await api('POST', url, adminTok, {});
            check('change-log 缺 changeSummary：400（锁外参数校验）', r2.status === 400 && r2.body && /changeSummary/.test(r2.body.error), JSON.stringify(r2));
            const r3 = await api('POST', '/api/models/99999999/change-log', adminTok, { changeSummary: 'x' });
            check('change-log 模型不存在：404', r3.status === 404 && r3.body && r3.body.error === '模型不存在', JSON.stringify(r3));
            const r4 = await api('POST', url, userTok, { changeSummary: 'denied' });
            check('change-log 无业务权限：403（precheck 内 skipTxn），且没写入', r4.status === 403 && (await logsOf(adminTok, m2.id)).filter((l) => l.change_summary === 'denied').length === 0, JSON.stringify(r4));
            probeClean('change-log');
        }

        // ===== 3. semantic-review =====
        {
            await require('./lib/mc-version-fixture').seedCurrentPackage(dbRun, dbGet, m2.id);
            const url = `/api/models/${m2.id}/semantic-review`;
            const rev = (await modelRow(m2.id)).config_rev;
            const r1 = await api('POST', url, adminTok, { confirmed: { surrogate_key: true, business_key: true } });
            const recs = await dbAll("SELECT * FROM model_test_records WHERE model_id = ? AND detail_json LIKE '%\"phase\":\"semantic\"%'", [m2.id]);
            check('semantic-review：200 success + 记录已写（config_rev 取锁内入口读到的行）', r1.status === 200 && r1.body && r1.body.success === true && recs.length === 1 && recs[0].config_rev === rev && recs[0].overall_result === 'pass', JSON.stringify({ r1, n: recs.length }));
            const r2 = await api('POST', url, adminTok, {});
            check('semantic-review 缺 confirmed：400', r2.status === 400 && r2.body && r2.body.error === '缺少确认信息', JSON.stringify(r2));
            const r3 = await api('POST', '/api/models/99999999/semantic-review', adminTok, { confirmed: { a: true } });
            check('semantic-review 模型不存在：404', r3.status === 404 && r3.body && r3.body.error === '模型不存在', JSON.stringify(r3));
            const par = await Promise.all([1, 2, 3, 4, 5].map(() => api('POST', url, adminTok, { confirmed: { x: true } })));
            const recs2 = await dbAll("SELECT id FROM model_test_records WHERE model_id = ? AND detail_json LIKE '%\"phase\":\"semantic\"%'", [m2.id]);
            check('semantic-review 并发 5 个请求：全部 200、记录恰多 5 条', par.every((p) => p.status === 200) && recs2.length === 6, JSON.stringify({ st: par.map((p) => p.status), n: recs2.length }));
            probeClean('semantic-review');
        }

        // ===== 5. validate（只驱动到 404 / 403：测试实例没有数仓连接；入口段一的锁内读与释放由这两条经过）=====
        {
            const r404 = await api('POST', '/api/models/99999999/validate', adminTok, {});
            check('validate 模型不存在：404（段一锁内读到空行）', r404.status === 404 && r404.body && r404.body.error === '模型不存在', JSON.stringify(r404));
            const r403 = await api('POST', `/api/models/${m2.id}/validate`, userTok, {});
            check('validate 无业务权限：403（段一读完已释放锁，owner 判定在锁外）', r403.status === 403 && r403.body && /权限不足/.test(r403.body.error), JSON.stringify(r403));
            const t0 = Date.now();
            const rNext = await api('POST', `/api/models/${m2.id}/change-log`, adminTok, { changeSummary: 'after-validate-lock-free' });
            check('validate 之后锁已释放：紧接着的 change-log 请求正常完成（< 3 秒、200）', rNext.status === 200 && Date.now() - t0 < 3000, JSON.stringify({ st: rNext.status, ms: Date.now() - t0 }));
            probeClean('validate');
        }

        // ===== C5f：旧路由已退役 =====
        {
            const before = await modelRow(m2.id);
            const removed = [
                ['POST', 'save-scripts', { tableName: before.table_name, scripts: { ddl: 'SELECT 1' } }],
                ['PUT', 'script-modified', { modified: true }],
                ['PUT', 'edit-script', { fileName: 'c5-removed.sql', content: 'SELECT 1' }],
            ];
            for (const [method, route, body] of removed) {
                const response = await api(method, "/api/models/" + m2.id + "/" + route, adminTok, body);
                check(method + ' ' + route + ' 退役后对实际存在的模型返回 404', response.status === 404, JSON.stringify(response));
            }
            const after = await modelRow(m2.id);
            check('三个旧路由均未改变模型行', JSON.stringify(after) === JSON.stringify(before), JSON.stringify({ before, after }));
            probeClean('旧路由退役');
        }

        // ===== 8. 故障注入：变更日志写失败（实例库上的持久触发器），证明日志写入真的被 await，且两条保留路径各如其方案 =====
        {
            await dbRun(`CREATE TRIGGER ${TRIGGER} BEFORE INSERT ON model_change_logs WHEN instr(NEW.model_name, '${FAIL_PREFIX}') = 1 BEGIN SELECT RAISE(ABORT, 'forced'); END`);
            const logCount = async (id) => (await dbGet('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?', [id])).n;
            // 8.1 comment-split（txn = true）：日志失败 → 500，条件 UPDATE 随事务回滚（行未变）、没有日志
            const f1 = await insertModel('DWD', { tag: 'fail_', table_comment: 'old-comment' });
            const b1 = await modelRow(f1.id);
            const r1 = await api('PUT', `/api/models/${f1.id}/comment-split`, adminTok, { expected: { table_comment: 'old-comment', impl_note: null }, set: { table_comment: 'new-comment', impl_note: 'impl-x' } });
            const a1 = await modelRow(f1.id);
            check('故障注入 comment-split：日志写失败 → 500（错误体带触发器的 forced）', r1.status === 500 && r1.body && /forced/.test(String(r1.body.error)), JSON.stringify(r1));
            check('故障注入 comment-split：整体回滚——table_comment / impl_note / updated_at 都没变，该模型 0 条变更日志', a1.table_comment === b1.table_comment && a1.impl_note === b1.impl_note && a1.updated_at === b1.updated_at && (await logCount(f1.id)) === 0, JSON.stringify({ b1: [b1.table_comment, b1.impl_note, b1.updated_at], a1: [a1.table_comment, a1.impl_note, a1.updated_at] }));
            const okM = await insertModel('DWD', { table_comment: 'after-fail' });
            const rOk = await api('PUT', `/api/models/${okM.id}/comment-split`, adminTok, { expected: { table_comment: 'after-fail', impl_note: null }, set: { table_comment: 'after-fail-2', impl_note: null } });
            check('故障注入 comment-split 之后：锁已释放、没有残留事务——别的模型的 comment-split 正常 200 且有日志', rOk.status === 200 && (await logCount(okM.id)) === 1, JSON.stringify(rOk));
            // 8.2 change-log：日志写失败 → 500（原来静默成功），0 条
            const r2 = await api('POST', `/api/models/${f1.id}/change-log`, adminTok, { changeSummary: 'will-fail' });
            check('故障注入 change-log：日志写失败 → 500（原来静默 200），0 条日志', r2.status === 500 && r2.body && /forced/.test(String(r2.body.error)) && (await logCount(f1.id)) === 0, JSON.stringify(r2));
            // 8.4 codex 67-M2：INSERT 没抛错但 changes = 0（BEFORE INSERT … RAISE(IGNORE)）——writeModelChangeLog 核影响行数，抛 500 MC_INVARIANT
            await dbRun(`CREATE TRIGGER ${TRIGGER_IGN} BEFORE INSERT ON model_change_logs WHEN instr(NEW.model_name, '${IGN_PREFIX}') = 1 BEGIN SELECT RAISE(IGNORE); END`);
            const i1 = await insertModel('DWD', { tag: 'ign_', table_comment: 'ign-old' });
            const ib1 = await modelRow(i1.id);
            const ir1 = await api('PUT', `/api/models/${i1.id}/comment-split`, adminTok, { expected: { table_comment: 'ign-old', impl_note: null }, set: { table_comment: 'ign-new', impl_note: 'impl-i' } });
            const ia1 = await modelRow(i1.id);
            check('IGNORE 触发器 comment-split：日志 INSERT 不抛错但 changes = 0 → 500 MC_INVARIANT', ir1.status === 500 && ir1.body && ir1.body.code === 'MC_INVARIANT', JSON.stringify(ir1));
            check('IGNORE 触发器 comment-split：整体回滚——table_comment / impl_note / updated_at 都没变，0 条日志', ia1.table_comment === ib1.table_comment && ia1.impl_note === ib1.impl_note && ia1.updated_at === ib1.updated_at && (await logCount(i1.id)) === 0, JSON.stringify({ b: [ib1.table_comment, ib1.updated_at], a: [ia1.table_comment, ia1.updated_at] }));
            const ir2 = await api('POST', `/api/models/${i1.id}/change-log`, adminTok, { changeSummary: 'ignored' });
            check('IGNORE 触发器 change-log：不再错误报告「已添加」→ 500 MC_INVARIANT，0 条日志', ir2.status === 500 && ir2.body && ir2.body.code === 'MC_INVARIANT' && (await logCount(i1.id)) === 0, JSON.stringify(ir2));
            probeClean('故障注入');
            await dropTrigger();   // 后面的用例不再要故障；finally 里的 cleanup 也会 DROP（失败路径）
        }

        // 真实探针正控已移到 verify-test-instance-suite 的 P4/P5。
        const claim = await api('POST', '/api/claim', adminTok, { id: 1 });
        check('C7 领取路径返回通用 404', claim.status === 404 && claim.body?.error === 'API endpoint not found', JSON.stringify(claim));

        // ===== 全程：所有用例结束后再核一次整份探针日志（偏移 0），并列出日志里 kind 的分布（取证用）=====
        {
            const whole = readProbeLines(PROBE_FILE, 0);
            check('全程（整份日志）：探针日志可读且无坏行', !whole.err && whole.bad === 0, whole.err || `bad=${whole.bad}`);
            check('全程（整份日志）：无任何 violation', whole.lines.filter((l) => l.kind === 'violation').length === 0, JSON.stringify(whole.lines.filter((l) => l.kind === 'violation').slice(0, 2)));
            check('全程（整份日志）：没有这 4 个路由键的 pending 行', whole.lines.filter((l) => l.kind === 'pending' && LOCKED_KEYS.includes(l.key)).length === 0, JSON.stringify(whole.lines.filter((l) => l.kind === 'pending' && LOCKED_KEYS.includes(l.key)).slice(0, 2)));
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
        } catch (e) { check('清理夹具', false, '清理自身异常：' + (e && e.message)); }
        if (fail > 0 && PROBE_FILE) {   // 失败：保存探针日志副本供取证，保留临时目录并打印路径
            try { fs.copyFileSync(PROBE_FILE, path.join(tmpDir, 'mc-write-probe.jsonl')); tmpUsed = true; } catch (_) { /* 取证副本失败不影响判定 */ }
        }
        try { await fx.teardown(); } catch (e) { check('teardown（收掉自起实例；实例停止时的探针收口点有 violation 也会在这里抛）', false, e.message); }
        if (!tmpUsed && fail === 0) {
            try { for (const f of fs.readdirSync(tmpDir)) fs.unlinkSync(path.join(tmpDir, f)); fs.rmdirSync(tmpDir); } catch (_) { /* 清理失败：留给系统临时目录 */ }
        } else results.push(`  ℹ️ 失败现场保留：${tmpDir}`);
    }

    console.log('─────── #121 C1a2 保留模型写路由持锁 HTTP e2e 结果 ───────');
    results.forEach((l) => console.log(l));
    console.log(`\n总判定：${fail === 0 ? '✅ PASS' : '❌ FAIL'}（${pass} 通过 / ${fail} 失败）`);
    console.log(`verify-mc-c1a2-lock-http PASS=${pass} FAIL=${fail}`);
    fx.finish(fail === 0 ? 0 : 1);   // 收尾：teardown 之后设退出码 + 10 秒 unref 兜底（不直接 process.exit：Node v24 / Windows 上 fetch 刚完成就 exit 会触发 libuv 断言）
})().catch(async (e) => {
    console.error('verify-mc-c1a2-lock-http 启动失败：', e && e.stack || e);
    try { await fx.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

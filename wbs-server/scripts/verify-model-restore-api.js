'use strict';

// 模型恢复（POST /api/models/:id/restore）的单事务单元断言。
// #121 C1b2：恢复逻辑自 utils/model-restore.js 迁入 routes/model-center/lifecycle.js（共用写锁 + 锁内预检 + 单事务），本脚本改经新模块驱动，
//   保留原三条断言意图：「恢复恒增版（config_rev + 1）」「幂等重试不递增」「冲突不递增」，以及原 ID 保留 / 审计 / 不存在 404；
//   新增：事务语句记录器核对「成功恰为一次 BEGIN IMMEDIATE → COMMIT、拒绝分支（已恢复 / 同名冲突 / 不存在）零事务语句」，以及对源码的静态核对（路由中间件、路由不再自带写语句）。
// 进程内 :memory: sqlite，不启动服务、不碰任何落盘库。HTTP 全链（伴生行恢复 / 新建等）见 verify-mc-c1b2-delete-restore-http.js。

const assert = require('assert');
const fs = require('fs');
const path = require('path');
const sqlite3 = require('sqlite3').verbose();
const { createWriteLock } = require('../routes/model-center/write-lock');
const { createLifecycle } = require('../routes/model-center/lifecycle');
const acorn = require('acorn');
const { openUnitDb, input: saveInput } = require('./lib/mc-save-test-core');

// 执行真实验收入口的锁内读源文；沿用上面的同锁注入静态证明，不照抄一个测试专用读函数。
async function verifySaveBlocksValidation(source) {
    const text = source.replace(/\r\n/g, '\n');
    const ast = acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true });
    const calls = [], stack = [ast];
    while (stack.length) {
        const n = stack.pop(); if (!n || typeof n.type !== 'string') continue;
        if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'mcLock' && n.arguments[0]?.value === 'validate-entry') calls.push(n);
        for (const value of Object.values(n)) if (Array.isArray(value)) stack.push(...value); else if (value && typeof value.type === 'string') stack.push(value);
    }
    assert.strictEqual(calls.length, 1, '必须找到唯一的真实 validate-entry 锁调用');
    const entry = new Function('mcLock', 'dbGetAsync', 'id', 'readValidationModel', 'req', 'canOperateModel', 'return ' + text.slice(calls[0].start, calls[0].end) + ';');
    const u = await openUnitDb(); const timers = [];
    const signal = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
    const bounded = promise => Promise.race([promise, new Promise((_, reject) => { timers.push(setTimeout(() => reject(new Error('保存 / 验收时序信号超时')), 10000)); })]);
    const begun = signal(), release = signal(), queued = signal(); let read = false; const pending = [];
    try {
        const id = await u.insertModel();
        const { lock, lifecycle } = u.service({ onTxBegun: async label => { if (label === 'model-save') { begun.resolve(); await release.promise; } }, onLockQueued: label => { if (label === 'validate-entry') queued.resolve(); } });
        const save = lifecycle.saveVersion(saveInput(id)); pending.push(save); await bounded(begun.promise);
        const validation = entry(lock.scoped(require('../routes/model-center/write-lock').MC_CODES), async (...args) => { read = true; return u.get(...args); }, id, require('../routes/model-center/acceptance-entry').readValidationModel, { user: { role: 'admin' } }, () => true); pending.push(validation);
        await bounded(queued.promise); assert.strictEqual(read, false, '保存持锁时真实验收入口不得提前读取未提交配置');
        release.resolve(); const [saved, row] = await bounded(Promise.all(pending));
        assert.strictEqual(saved.status, 200); assert.strictEqual(row.config_rev, 2); assert.strictEqual(row.current_package_id, saved.body.current_package_id); assert.strictEqual(read, true);
        console.log('[PASS] 保存持锁时真实 validate-entry 等锁，提交后才读取新版本和包指针');
    } finally { release.resolve(); await Promise.allSettled(pending); for (const timer of timers) clearTimeout(timer); await u.close(); }
}

function openDb() {
    const db = new sqlite3.Database(':memory:');
    return {
        db,
        run(sql, params = []) {
            return new Promise((resolve, reject) => {
                db.run(sql, params, function (err) {
                    if (err) reject(err);
                    else resolve(this);
                });
            });
        },
        get(sql, params = []) {
            return new Promise((resolve, reject) => {
                db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
            });
        },
        all(sql, params = []) {
            return new Promise((resolve, reject) => {
                db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows));
            });
        }
    };
}

/** 锁内回复（lockReply）必须是 { status, body }，且 status / code 与期望一致 */
function expectReply(out, status, code) {
    assert(out && typeof out.status === 'number', `应得到锁内回复对象，实际 ${JSON.stringify(out)}`);
    assert.strictEqual(out.status, status, `HTTP 状态应为 ${status}，实际 ${out.status} ${JSON.stringify(out.body)}`);
    if (code !== undefined) assert.strictEqual(out.body.code, code);
}

async function main() {
    const serverSource = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
    assert.match(
        serverSource,
        /app\.post\('\/api\/models\/:id\/restore', authenticateToken, requireAdmin/,
        '恢复接口必须同时启用登录与管理员权限中间件'
    );
    assert.match(serverSource, /lifecycleModule\.restoreModel\(/, '恢复路由必须经 lifecycle.js 的 restoreModel（共用写锁内的单事务）');
    assert(!/utils\/model-restore/.test(serverSource), 'server.js 不应再引用 utils/model-restore（逻辑已迁入 lifecycle.js）');
    assert(!fs.existsSync(path.join(__dirname, '..', 'utils', 'model-restore.js')), 'utils/model-restore.js 应已删除');
    // 删除 / 恢复路由是薄壳（#121 C1b2）：经 lifecycleModule，不再自带写语句 / 回调链 / 回写主表 / 路由级清关系助手
    const lf = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8').replace(/\r\n/g, '\n');
    const delStart = serverSource.indexOf("app.delete('/api/models/:id'");
    const resStart = serverSource.indexOf("app.post('/api/models/:id/restore'");
    const putStart = serverSource.indexOf("app.put('/api/models/:id/comment-split'"); // C1d：普通PUT已迁模块，用下一条仍在server的路由封闭边界
    assert(delStart > 0 && resStart > delStart && putStart > resStart, '找不到删除 / 恢复 / comment-split边界');
    const routeText = serverSource.slice(delStart, putStart);
    assert.match(routeText, /lifecycleModule\.deleteModel\(/, '删除路由必须经 lifecycle.js 的 deleteModel');
    assert(!/db\.run\(|dbRunAsync\(|insertModelChangeLog\(|companionCascadeDone|removeLinksForDeletedModel|purgeLinksOfModel/.test(routeText), '删除 / 恢复路由不应再自带写语句、回调链或路由级清关系助手');
    // 待入锁名单不再含这两个路由
    const pendingText = lf('routes/model-center/write-lock-pending.js');
    assert(!/key: 'DELETE \/api\/models\/:id'/.test(pendingText) && !/key: 'POST \/api\/models\/:id\/restore'/.test(pendingText), '待入锁名单不应再含 DELETE /api/models/:id 与 POST /api/models/:id/restore');
    // lifecycle.js 的 NOCASE 落点与不调用路由级清关系助手（持锁代码自锁）
    const lcText = lf('routes/model-center/lifecycle.js');
    assert(/WHERE table_name = \? COLLATE NOCASE AND id != \?/.test(lcText), '恢复预检的同名活跃行检查必须带 COLLATE NOCASE');
    assert(/FROM data_models WHERE table_name = \? COLLATE NOCASE ORDER BY id/.test(lcText), '预期伴生名查找必须带 COLLATE NOCASE');
    assert(!/(?<![A-Za-z])purgeLinksOfModel\(/.test(lcText) && !/(?<![A-Za-z])removeLinksForDeletedModel\(/.test(lcText), 'lifecycle.js 不得调用会再次取锁的路由级清关系助手');
    // 跨模块共用同一把互斥量的确定性证明（预筛 LOW-1）：server.js 传给 createRegister / createLifecycle 的 writeLock 是同一个 mcWriteLock 标识符，且与 mcLock 同源（mcWriteLock.scoped）；
    //   register.js / lifecycle.js 只用 writeLock.scoped( 派生取锁函数，不自建锁（createWriteLock( / createMutex( / new …Mutex）。真实 HTTP 交叉并发（组 B）给出时序证据，这里给出静态证据。
    const regText = lf('routes/model-center/register.js');
    assert(/createRegister\(\{ writeLock: mcWriteLock,/.test(serverSource), 'server.js 必须把 mcWriteLock 传给 createRegister');
    assert(/createLifecycle\(\{ writeLock: mcWriteLock,/.test(serverSource), 'server.js 必须把 mcWriteLock 传给 createLifecycle');
    assert(/const mcLock = mcWriteLock\.scoped\(/.test(serverSource), 'server.js 的 mcLock 必须从 mcWriteLock.scoped 派生（与注册 / 删除 / 恢复同一把互斥量）');
    assert((serverSource.match(/createWriteLock\(/g) || []).length === 1, 'server.js 里只能有一处 createWriteLock(（进程内唯一实例）');
    for (const [name, text] of [['register.js', regText], ['lifecycle.js', lcText]]) {
        assert((text.match(/^\s*const withWriteLock = writeLock\.scoped\(MC_CODES, \{ logTag: 'mc-write' \}\);/gm) || []).length === 1, `${name} 的取锁函数必须恰为一处 writeLock.scoped(MC_CODES, …) 派生`);
        assert(!/createWriteLock\s*\(/.test(text) && !/createMutex\s*\(/.test(text) && !/new\s+\w*Mutex\b/.test(text), `${name} 不得自建锁（createWriteLock( / createMutex( / new …Mutex）`);
        assert(!/\.scoped\(\s*[A-Za-z_]+\s*,[^)]*__own/.test(text), `${name} 不得给 scoped 派生传私有互斥量选项`);
    }

    const { db, run, get, all } = openDb();
    try {
        await run(`CREATE TABLE data_models (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            layer TEXT,
            domain TEXT,
            table_name TEXT NOT NULL,
            table_comment TEXT,
            tech_owner TEXT,
            biz_owner TEXT,
            update_cycle TEXT,
            category TEXT,
            created_by_id INTEGER,
            dim_config TEXT,
            config_mode TEXT,
            companion_of INTEGER,
            status TEXT,
            is_deleted INTEGER DEFAULT 0,
            deleted_at TEXT,
            deleted_by INTEGER,
            delete_reason TEXT,
            config_rev INTEGER NOT NULL DEFAULT 1,
            updated_at TEXT
        )`);
        for (const [name, type] of Object.entries({ ...require('../routes/model-center/version-schema').MODEL_COLUMNS, source_system: 'TEXT', source_table: 'TEXT' })) await run(`ALTER TABLE data_models ADD COLUMN ${name} ${type}`);
        await run(`CREATE TABLE model_impl_links (
            model_id INTEGER NOT NULL,
            object_id INTEGER NOT NULL,
            role TEXT,
            sort_no INTEGER DEFAULT 0
        )`);
        await run(`CREATE TABLE model_change_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            model_id INTEGER,
            model_name TEXT,
            action TEXT NOT NULL,
            change_type TEXT,
            before_value TEXT,
            after_value TEXT,
            change_summary TEXT,
            operator_id INTEGER,
            operator_name TEXT,
            created_at TEXT DEFAULT (datetime('now', 'localtime'))
        )`);

        // 事务语句记录器：锁的 BEGIN / COMMIT / ROLLBACK 走 rdb，记录事务控制语句，再交给真实连接
        const txLog = [];
        const rdb = {
            run(sql, params, cb) {
                const n = String(sql).trim().replace(/\s+/g, ' ').toUpperCase();
                if (/^(BEGIN|COMMIT|ROLLBACK|END|SAVEPOINT|RELEASE)\b/.test(n)) txLog.push(n);
                return db.run(sql, params, cb);
            }
        };
        const logger = { info() {}, warn() {}, error() {} };
        const lifecycle = createLifecycle({ writeLock: createWriteLock({ db: rdb, logger }), get, all, run, logger, canEditModel: () => true });
        const admin = { id: 1, role: 'admin', display_name: '测试管理员' };
        const restore = (modelId) => lifecycle.restoreModel({ modelId, user: admin, userName: '测试管理员' });

        await run(
            `INSERT INTO data_models
             (id, layer, table_name, status, is_deleted, deleted_at, deleted_by, delete_reason, updated_at)
             VALUES (151, 'ODS', 'ods_due_df', 'DEVELOPING', 1, '2026-08-24 11:09:11', 1, '范围调整', '2026-08-24 10:11:40')`
        );

        txLog.length = 0;
        const out = await restore(151);
        expectReply(out, 200);
        assert.strictEqual(out.body.restored, true);
        assert.strictEqual(out.body.already_restored, false);
        assert.strictEqual(out.body.id, 151, '必须保留原模型 ID');
        assert.strictEqual(out.body.companion.action, 'none', '主表配置不需要伴生表时只恢复主表');
        assert.deepStrictEqual(txLog, ['BEGIN IMMEDIATE', 'COMMIT'], '成功恢复恰为一次 BEGIN IMMEDIATE → COMMIT（单事务）');
        const restoredRow = await get('SELECT * FROM data_models WHERE id = 151');
        assert.strictEqual(restoredRow.status, 'DEVELOPING', '不得改写模型业务状态');
        assert.strictEqual(restoredRow.is_deleted, 0);
        assert.strictEqual(restoredRow.deleted_at, null);
        assert.strictEqual(restoredRow.deleted_by, null);
        assert.strictEqual(restoredRow.delete_reason, null);
        // #77 C1a：恢复恒触发 config_rev + 1（夹具初始值 1 → 恢复后 2）
        assert.strictEqual(restoredRow.config_rev, 2, '恢复后 config_rev 必须 +1（恢复恒增版）');

        const audit = await get('SELECT * FROM model_change_logs WHERE model_id = 151');
        assert.strictEqual(audit.action, 'RESTORE');
        assert.strictEqual(audit.change_type, 'restore');
        assert.strictEqual(audit.change_summary, '恢复软删除模型（保留原ID）');
        assert.strictEqual(audit.operator_id, 1);
        assert.strictEqual(JSON.parse(audit.before_value).is_deleted, 1);
        assert.strictEqual(JSON.parse(audit.after_value).is_deleted, 0);

        txLog.length = 0;
        const retry = await restore(151);
        expectReply(retry, 200);
        assert.strictEqual(retry.body.already_restored, true, '重复请求必须幂等');
        assert.strictEqual(retry.body.restored, false);
        assert.deepStrictEqual(txLog, [], '已恢复的重复请求在预检就返回，零条事务语句');
        const auditCount = await get('SELECT COUNT(*) AS count FROM model_change_logs WHERE model_id = 151');
        assert.strictEqual(auditCount.count, 1, '幂等重试不得重复写审计');
        assert.strictEqual((await get('SELECT config_rev FROM data_models WHERE id = 151')).config_rev, 2, '幂等重试不得再次递增 config_rev');

        await run("INSERT INTO data_models (id, layer, table_name, is_deleted) VALUES (156, 'ODS', 'ods_due_out_detail_df', 1)");
        await run("INSERT INTO data_models (id, layer, table_name, is_deleted) VALUES (999, 'ODS', 'ODS_DUE_OUT_DETAIL_DF', 0)");   // 仅大小写不同的活跃行也算同名
        txLog.length = 0;
        const conflicted = await restore(156);
        expectReply(conflicted, 409, 'MODEL_NAME_CONFLICT');
        assert.deepStrictEqual(txLog, [], '同名冲突在预检就拒绝，零条事务语句（不开事务、不 ROLLBACK）');
        const stillDeleted = await get('SELECT is_deleted FROM data_models WHERE id = 156');
        assert.strictEqual(stillDeleted.is_deleted, 1, '冲突时必须保持软删除状态');
        assert.strictEqual((await get('SELECT config_rev FROM data_models WHERE id = 156')).config_rev, 1, '冲突未恢复时不得递增 config_rev');
        assert.strictEqual((await get('SELECT COUNT(*) AS c FROM model_change_logs WHERE model_id = 156')).c, 0, '冲突未恢复时不得写审计');

        txLog.length = 0;
        const missing = await restore(404);
        expectReply(missing, 404, 'MODEL_NOT_FOUND');
        assert.deepStrictEqual(txLog, [], '不存在在预检就拒绝，零条事务语句');

        console.log('[PASS] 模型恢复（lifecycle.js 单事务）：原 ID 保留 / 恒增版 / 审计 / 幂等 / 冲突不递增且零事务语句 / 不存在');
    } finally {
        await new Promise(resolve => db.close(resolve));
    }
    await verifySaveBlocksValidation(serverSource);
}

main().catch(err => {
    console.error('[FAIL]', err);
    process.exit(1);
});

'use strict';
const assert = require('node:assert/strict'), sqlite = require('sqlite3');
const fx = require('./_test-fixture'), F = require('./lib/mc-retire-test-core');
const { initRollbackSchema } = require('../routes/model-center/rollback-schema');
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
const models = 'mc_rollback_baseline_models', tasks = 'mc_rollback_baseline_tasks';
const names = {
    [models]: ['baseline_id', 'model_id', 'config_rev', 'current_package_id', 'has_valid_package', 'script_path', 'files_hash', 'normalizer_version', 'config_hash', 'online_rev', 'online_package_id', 'created_at'],
    [tasks]: ['baseline_id', 'task_id', 'status', 'round_fp_hash', 'snapshot_sha256', 'created_at']
};
async function memory() {
    const db = await new Promise((resolve, reject) => { const d = new sqlite.Database(':memory:', e => e ? reject(e) : resolve(d)); });
    const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
    return { run, all, close: () => new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve())) };
}
async function shape(u) { const value = {}; for (const table of [models, tasks]) value[table] = await u.all(`PRAGMA table_info(${table})`); return value; }
async function main() {
    await fx.ready();
    const preloadIndex = process.argv.indexOf('--cli-preload'); if (preloadIndex >= 0) F.configureCliPreload(process.argv[preloadIndex + 1]);
    try {
        const u = await memory(); let emptyShape;
        try {
            await check('empty-schema: 精确12/6字段、类型、复合主键，两表均空，无业务表依赖', async () => {
                await initRollbackSchema(u.run); emptyShape = await shape(u);
                for (const table of [models, tasks]) { assert.deepEqual(emptyShape[table].map(c => c.name), names[table]); assert.deepEqual(emptyShape[table].filter(c => c.pk).map(c => [c.name, c.pk]), [['baseline_id', 1], [table === models ? 'model_id' : 'task_id', 2]]); assert.equal((await u.all(`SELECT * FROM ${table}`)).length, 0); assert.deepEqual(await u.all(`PRAGMA foreign_key_list(${table})`), []); }
                assert.deepEqual(emptyShape[models].map(c => c.type), ['TEXT', 'INTEGER', 'INTEGER', 'INTEGER', 'INTEGER', 'TEXT', 'TEXT', 'INTEGER', 'TEXT', 'INTEGER', 'INTEGER', 'TEXT']);
                assert.deepEqual(emptyShape[tasks].map(c => c.type), ['TEXT', 'INTEGER', 'TEXT', 'TEXT', 'TEXT', 'TEXT']);
            });
            await check('immutable-on-init: 重复建表保留原记录，同批id唯一、跨批同id允许', async () => {
                await u.run(`INSERT INTO ${models}(baseline_id,model_id,has_valid_package) VALUES('T2-20261116010101',1,0)`); await u.run(`INSERT INTO ${tasks}(baseline_id,task_id,status) VALUES('T2-20261116010101',1,'ARCHIVED')`);
                const before = [await u.all(`SELECT * FROM ${models}`), await u.all(`SELECT * FROM ${tasks}`)]; await initRollbackSchema(u.run); assert.deepEqual([await u.all(`SELECT * FROM ${models}`), await u.all(`SELECT * FROM ${tasks}`)], before);
                await assert.rejects(u.run(`INSERT INTO ${models}(baseline_id,model_id,has_valid_package) VALUES('T2-20261116010101',1,1)`), /UNIQUE/); await assert.rejects(u.run(`INSERT INTO ${tasks}(baseline_id,task_id) VALUES('T2-20261116010101',1)`), /UNIQUE/);
                await u.run(`INSERT INTO ${models}(baseline_id,model_id,has_valid_package) VALUES('T2-20261116020202',1,1)`); await u.run(`INSERT INTO ${tasks}(baseline_id,task_id) VALUES('T2-20261116020202',1)`); assert.equal((await u.all(`SELECT * FROM ${models}`)).length, 2);
            });
            await check('validity: 未知历史列允许NULL，valid标志限0/1且身份必填，时间默认可解析', async () => {
                const row = (await u.all(`SELECT * FROM ${models}`))[0]; assert.equal(row.config_rev, null); assert.equal(row.normalizer_version, null); assert.match(row.created_at, /^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d$/);
                for (const value of [2, null]) await assert.rejects(u.run(`INSERT INTO ${models}(baseline_id,model_id,has_valid_package) VALUES('T2-invalid',99,?)`, [value]), /constraint/i);
                await assert.rejects(u.run(`INSERT INTO ${tasks}(task_id) VALUES(99)`), /NOT NULL/);
            });
        } finally { await u.close(); }
        await check('partial-schema: 已有模型表/行，补任务表时不改原行', async () => { const db = await memory(); try { await initRollbackSchema(db.run); await db.run(`INSERT INTO ${models}(baseline_id,model_id,has_valid_package) VALUES('T2-20261116010101',1,0)`); const before = await db.all(`SELECT * FROM ${models}`); await db.run(`DROP TABLE ${tasks}`); await initRollbackSchema(db.run); assert.deepEqual(await db.all(`SELECT * FROM ${models}`), before); assert.equal((await db.all(`SELECT * FROM ${tasks}`)).length, 0); } finally { await db.close(); } });
        await check('ddl-atomic: 第二条DDL失败由调用方回滚，不留第一张半表', async () => { const db = await memory(); try { await db.run('BEGIN'); let calls = 0; await assert.rejects(initRollbackSchema(async sql => { if (++calls === 2) throw new Error('synthetic ddl failure'); return db.run(sql); }), /synthetic ddl failure/); await db.run('ROLLBACK'); assert.equal((await db.all("SELECT name FROM sqlite_master WHERE name LIKE 'mc_rollback_baseline_%'")).length, 0); } finally { await db.close(); } });
        await check('cli-upgrade: 实际旧库迁移两表结构与空库一致、均0行，重跑不变', async () => {
            const f = await F.fixture({ oneModel: true }), result = f.cli(); assert.equal(result.status, 0, result.stdout + result.stderr); const db = await f.open(); try { assert.deepEqual(await shape(db), emptyShape); for (const table of [models, tasks]) assert.equal((await db.all(`SELECT * FROM ${table}`)).length, 0); } finally { await db.close(); }
            const before = f.sha(); assert.equal(f.cli().status, 0); assert.equal(f.sha(), before);
        });
        await check('cli-atomic: marker失败时两张基线表和所有业务迁移一起回滚', async () => { const f = await F.fixture({ oneModel: true }), db = await f.open(); try { await db.run('CREATE TABLE mc_migrations(name TEXT PRIMARY KEY,applied_at TEXT,detail TEXT)'); await db.run("CREATE TRIGGER fail_marker BEFORE INSERT ON mc_migrations BEGIN SELECT RAISE(ABORT,'synthetic'); END"); } finally { await db.close(); } const before = f.sha(), r = f.cli(); assert.equal(r.status, 1, r.stdout + r.stderr); assert.equal(f.sha(), before); const after = await f.open(); try { assert.equal((await after.all("SELECT name FROM sqlite_master WHERE name LIKE 'mc_rollback_baseline_%'")).length, 0); } finally { await after.close(); } });
    } finally { await fx.teardown(); }
    console.log(`verify-mc-rollback-schema PASS=${pass} FAIL=${fail}`); fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) {} process.exitCode = 1; });

'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const fx = require('./_test-fixture');
const F = require('./lib/mc-retire-test-core');
const T = require('../routes/model-center/migration-tasks');
const S = require('../routes/model-center/migration-support');
const { createWriteLock } = require('../routes/model-center/write-lock');
const { createLifecycle } = require('../routes/model-center/lifecycle');
const { createPublishService } = require('../routes/model-center/publish');
const { writeModelChangeLog } = require('../routes/model-center/change-log');
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
const ok = result => assert.equal(result.status, 0, JSON.stringify({ status: result.status, error: result.error, stdout: result.stdout, stderr: result.stderr, artifact: result.json }));
const failure = r => { const line = r.stderr.split(/\r?\n/).find(s => s.startsWith('MIGRATION_ERROR ')); assert(line, r.stdout + r.stderr); return JSON.parse(line.slice('MIGRATION_ERROR '.length)); };
// 预加载源码：在指定模块加载完成后改它导出上的东西（body 里可用 value / fs / path）。按解析后的模块绝对路径匹配，
// 不按请求串的尾部匹配——别的目录的同名模块不会误中，写不写扩展名也不会漏中（codex 93-B2）。
function moduleHook(relativeToScripts, flag, body) {
    return "const Module=require('node:module'),path=require('node:path'),fs=require('node:fs'),load=Module._load,norm=p=>process.platform==='win32'?p.toLowerCase():p,target=norm(" + JSON.stringify(path.resolve(__dirname, relativeToScripts)) + ');'
        + "Module._load=function(name,parent,main){const value=load.call(this,name,parent,main);let file='';try{file=norm(Module._resolveFilename(name,parent,main));}catch(_){}"
        + 'if(file===target&&!value.' + flag + '){value.' + flag + '=true;' + body + '}return value;};';
}
function preload(fixture, name, source) { const file = path.join(fixture.dir, name + '.js'); fs.writeFileSync(file, source, { flag: 'wx' }); return ['--require', file]; }
// 外审 92 M-2：逐表逐行读出一个库，用来比较备份与迁移前的状态。
async function dump(file) {
    const u = await F.open(file);
    try {
        // 表、索引、触发器、视图的定义都比（codex 93-B：备份要能用来恢复，不能只比表）。
        const objects = await u.all('SELECT type, name, tbl_name, sql FROM sqlite_master ORDER BY type, name'), tables = objects.filter(o => o.type === 'table'), rows = {};
        for (const t of tables) rows[t.name] = await u.all('SELECT * FROM "' + t.name + '" ORDER BY rowid');
        return { objects, tables, rows };
    } finally { await u.close(); }
}
// 外审 92 L-6：正式执行后改动恰好一行，再次执行必须退出 3、不写库。
async function rerunAfter(tamper) {
    const f = await F.fixture(); ok(f.cli()); const u = await f.open();
    try { assert.equal((await tamper(u)).changes, 1); } finally { await u.close(); }
    const before = f.sha(), r = f.cli();
    assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(r.json.already_applied, true); assert.equal(r.json.verified, false); assert.equal(r.json.applied, null); assert.equal(f.sha(), before);
    return r;
}
function sqliteHook(body) { return "const Module=require('node:module'),load=Module._load,patched=new Set();Module._load=function(name,parent,main){const value=load.call(this,name,parent,main);if(name==='sqlite3'&&!patched.has(value.Database)){patched.add(value.Database);const original=value.Database.prototype.run;value.Database.prototype.run=function(sql,...args){const params=args[0],callback=args.at(-1);" + body + ";return original.call(this,sql,...args);};}return value;};"; }
async function checks() {
    await check('dry-run: 完整迁移在私有copy核对，指定库字节/旧schema/标记不变', async () => {
        const f = await F.fixture(), before = f.sha(), result = f.cli('dry-run'); ok(result);
        assert.equal(f.sha(), before); assert.equal(result.json.applied, false); assert.equal(result.json.report.verified_on_private_copy, true); assert.equal(result.json.report.reconciliation.checks.length, 14);
        const u = await f.open(); try { assert(!(await u.all('PRAGMA table_info(data_models)')).some(c => c.name === 'current_package_id')); assert.equal((await u.all("SELECT name FROM sqlite_master WHERE name='mc_migrations'")).length, 0); } finally { await u.close(); }
        assert(!fs.readdirSync(f.dir).some(n => n.startsWith('mc-migration-dry-')));
    });
    await check('apply: 实际CLI每分支落库/原文/下限/状态/三类伴生/清单/标记同事务', async () => {
        const f = await F.fixture(), result = f.cli(); ok(result);
        const u = await f.open();
        try {
            const d = await T.readRetirementData(u.all), get = id => d.models.find(m => m.id === id), current = id => d.versions.find(v => v.id === get(id).current_package_id);
            assert.equal(current(1).origin, 'migration_files'); assert.equal(JSON.parse(current(1).scripts)[0].content, '\uFEFFSELECT 1\r\n');
            assert.equal(current(2).origin, 'migration_files'); assert.equal(current(2).generator_match, 1);
            assert.equal(current(3).origin, 'migration_generated'); assert.equal(d.versions.filter(v => v.model_id === 3 && v.origin === 'migration_legacy_files').length, 1);
            assert.equal(current(4).origin, 'migration_generated'); assert.equal(current(5).origin, 'migration_generated'); assert.equal(current(6).origin, 'migration_empty'); assert.equal(get(7).current_package_id, null);
            assert.equal(current(8).origin, 'migration_files'); assert.equal(current(8).generator_match, null);
            assert.equal(current(9).origin, 'migration_generated'); assert.equal(get(9).status, 'ONLINE'); assert.equal(get(9).online_rev, null); assert.equal(d.records.find(r => r.id === 90).invalidated, 1);
            assert.equal(get(10).config_mode, 'standard'); assert.equal(get(10).config_rev, 4); assert.equal(get(11).status, 'DEVELOPING');
            assert.equal(get(12).is_deleted, 1); assert.equal(get(13).delete_reason, '主表取消变更追踪'); assert.equal(result.json.report.companion.missing.length, 1);
            const task = d.histories.find(h => h.action === 'LEGACY_TASK'); assert.equal(task.created_at, F.AT); assert.equal(JSON.parse(task.after_value).round, '101@' + F.AT);
            for (const p of d.versions) assert.equal(p.accept_floor_record_id, d.records.filter(r => r.model_id === p.model_id).reduce((n, r) => Math.max(n, r.id), 0));
            assert.equal(JSON.parse(d.migrations[0].detail).protected_count, d.protectedPaths.length); assert.equal(d.models.length, 15); assert(d.models.every(m => m.config_rev === 4));
            assert.equal(result.json.report.api_readability.packages, d.versions.length); assert.equal(result.json.report.api_readability.listener_started, false);
        } finally { await u.close(); }
    });
    await check('idempotent: 重跑新增0，既有迁移产物验证完整，不修改指定库字节', async () => {
        const f = await F.fixture(); ok(f.cli()); const before = f.sha(), result = f.cli(); ok(result);
        assert.equal(f.sha(), before); assert.equal(result.json.already_applied, true); assert.equal(result.json.counts.new_versions, 0); assert.equal(result.json.counts.new_histories, 0); assert.equal(result.json.counts.new_protected_paths, 0);
    });
    await check('save/publish: M2/D26不改保存unchanged，M4建立包，旧验收被floor阻断且新验收可上线；重跑不碰新流程', async () => {
        const f = await F.fixture(); ok(f.cli()); const u = await f.open();
        try {
            const logger = { error() {}, warn() {}, info() {} }, lock = createWriteLock({ db: u.db, logger });
            const lifecycle = createLifecycle({ writeLock: lock, get: u.get, all: u.all, run: u.run, logger, canEditModel: () => true });
            const user = { id: 1, role: 'admin', display_name: 'unit' };
            for (const id of [3, 4]) { const before = await u.get('SELECT * FROM data_models WHERE id=?', [id]); const out = await lifecycle.saveVersion({ id, expectedConfigRev: 4, config: {}, user, userName: 'unit' }); assert.equal(out.status, 200); assert.equal(out.body.unchanged, true); assert.deepEqual(await u.get('SELECT * FROM data_models WHERE id=?', [id]), before); }
            const save = await lifecycle.saveVersion({ id: 7, expectedConfigRev: 4, config: {}, user, userName: 'unit' }); assert.equal(save.status, 200); assert.equal((await u.get('SELECT config_rev FROM data_models WHERE id=7')).config_rev, 5);
            const publish = createPublishService({ writeLock: lock, get: u.get, all: u.all, run: u.run, logger, canOperateModel: () => true });
            const input = { id: 4, expectedConfigRev: 4, user, userName: 'unit', ackWarn: false };
            await assert.rejects(publish.goOnline(input), error => error.status === 409 && error.code === 'ACCEPTANCE_BEFORE_PACKAGE');
            await u.run("INSERT INTO model_test_records (model_id,config_rev,overall_result,invalidated,test_time) VALUES (4,4,'pass',0,?)", ['2026-02-01 10:00:00']);
            assert.equal((await publish.goOnline(input)).status, 200); const current = await u.get('SELECT current_package_id,online_rev,online_package_id FROM data_models WHERE id=4'); assert.equal(current.online_rev, 4); assert.equal(current.online_package_id, current.current_package_id);
        } finally { await u.close(); }
        const before = f.sha(), repeat = f.cli(); ok(repeat); assert.equal(f.sha(), before); assert.equal(repeat.json.counts.new_versions, 0);
    });
    await check('companion-cancel: 迁移取消保留后，真实删除/恢复父表不复活已删子行', async () => {
        const f = await F.fixture(); ok(f.cli()); const u = await f.open();
        try {
            const logger = { error() {}, warn() {}, info() {} }, lock = createWriteLock({ db: u.db, logger });
            const lifecycle = createLifecycle({ writeLock: lock, get: u.get, all: u.all, run: u.run, logger, canEditModel: () => true }), user = { id: 1, role: 'admin', display_name: 'unit' };
            assert.equal((await lifecycle.deleteModel({ id: 14, user, userName: 'unit', force: true })).status, 200);
            assert.equal((await lifecycle.restoreModel({ modelId: 14, user, userName: 'unit' })).status, 200);
            const child = await u.get('SELECT is_deleted,delete_reason FROM data_models WHERE id=13'); assert.equal(child.is_deleted, 1); assert.equal(child.delete_reason, '主表取消变更追踪');
        } finally { await u.close(); }
    });
    await check('atomic: 标记写失败→所有包/历史/状态/清单/DDL回滚，保留原schema', async () => {
        const f = await F.fixture({ legacySchema: false }), u = await f.open();
        try { await u.run('CREATE TABLE mc_migrations (name TEXT PRIMARY KEY,applied_at TEXT,detail TEXT)'); await u.run("CREATE TRIGGER fail_marker BEFORE INSERT ON mc_migrations BEGIN SELECT RAISE(ABORT,'fixture marker failure'); END"); } finally { await u.close(); }
        const before = f.sha(), result = f.cli(); assert.equal(result.status, 1, result.stdout + result.stderr); assert.equal(f.sha(), before);
        const after = await f.open(); try { assert.equal((await after.all('SELECT * FROM model_versions')).length, 0); assert.equal((await after.all('SELECT * FROM model_change_logs')).length, 0); assert.equal((await after.all('SELECT * FROM mc_migrations')).length, 0); } finally { await after.close(); }
    });
    // 方案§5第3、9条（Q40，用户2026-11-18裁定；原用例是“集合不守恒→回滚”）。集合仍按全集核，只是多了第三项。
    await check('inflight snapshot: 在途任务带上一轮快照→只写历史不建包、快照留任务表、单列进迁移清单；集合三项守恒，重跑新增0', async () => {
        const plain = await F.fixture(), control = plain.cli(); ok(control); assert.deepEqual(control.json.inflight_snapshot_tasks, []);
        const f = await F.fixture({ retainedSnapshot: true }), seed = await f.open();
        let original; try { original = (await seed.get('SELECT script_snapshot FROM task_pool WHERE id=103')).script_snapshot; } finally { await seed.close(); }
        assert(typeof original === 'string' && original.length > 10);
        const expected = [{ kind: 'task', id: 103, branch: 'INFLIGHT_SNAPSHOT', reason: 'inflight_snapshot_retained', reason_text: '在途带旧快照', model_id: 9, snapshot_sha256: crypto.createHash('sha256').update(original, 'utf8').digest('hex') }];
        const initial = f.sha(), dry = f.cli('dry-run'); ok(dry); assert.equal(f.sha(), initial); assert.deepEqual(dry.json.inflight_snapshot_tasks, expected);
        const r = f.cli(); ok(r);
        assert.deepEqual(r.json.inflight_snapshot_tasks, expected); assert.deepEqual(r.json.report.inflight_snapshot_tasks, expected);
        assert.deepEqual(r.json.entries.filter(e => e.kind === 'task' && e.id === 103), expected);
        assert(!r.json.exceptions.some(e => e.id === 103)); assert(!r.json.report.unlinked_tasks.some(e => e.id === 103));
        assert.equal(r.json.counts.legacy_task_packages, control.json.counts.legacy_task_packages); assert.equal(r.json.counts.task_histories, control.json.counts.task_histories);
        assert.equal(r.json.report.reconciliation.checks.find(c => c.name === 'snapshot_task_set_and_bytes').ok, true);
        const markdown = fs.readFileSync(r.prefix + '.md', 'utf8'); assert(markdown.includes('inflight_snapshot_retained')); assert(markdown.includes('在途带旧快照'));
        // 早于 Q40 的标记没有这个键（当时有这类任务迁移就回滚）：再次执行时报告、清单顶层都补成空数组，不留缺键。
        const old = await plain.open();
        try { const detail = JSON.parse((await old.get('SELECT detail FROM mc_migrations')).detail); assert.deepEqual(detail.report.inflight_snapshot_tasks, []); delete detail.report.inflight_snapshot_tasks; assert.equal((await old.run('UPDATE mc_migrations SET detail=?', [JSON.stringify(detail)])).changes, 1); } finally { await old.close(); }
        const legacy = plain.cli(); ok(legacy); assert.equal(legacy.json.already_applied, true); assert.deepEqual(legacy.json.report.inflight_snapshot_tasks, []); assert.deepEqual(legacy.json.inflight_snapshot_tasks, []);
        assert(fs.readFileSync(legacy.prefix + '.md', 'utf8').includes('"inflight_snapshot_tasks": []'));
        const u = await f.open();
        try {
            const rows = (await u.all("SELECT after_value FROM model_change_logs WHERE change_type='legacy_task'")).map(h => JSON.parse(h.after_value)).filter(a => a.task_id === 103);
            assert.equal(rows.length, 1); assert.equal(rows[0].retired_unarchived, true); assert.equal(rows[0].package_id, null); assert.equal(rows[0].round_fp.snapshot_sha256, expected[0].snapshot_sha256);
            assert.equal((await u.all("SELECT id FROM model_versions WHERE origin='legacy_task' AND model_id=9")).length, 0);
            assert.equal((await u.all("SELECT id FROM model_versions WHERE origin='legacy_task'")).length, control.json.counts.legacy_task_packages);
            assert.equal((await u.get('SELECT script_snapshot FROM task_pool WHERE id=103')).script_snapshot, original);
            assert.equal((await u.get('SELECT invalidated FROM model_test_records WHERE id=90')).invalidated, 1);
        } finally { await u.close(); }
        const before = f.sha(), again = f.cli(); ok(again);
        assert.equal(f.sha(), before); assert.equal(again.json.already_applied, true); assert.equal(again.json.counts.new_histories, 0); assert.equal(again.json.counts.new_versions, 0); assert.deepEqual(again.json.inflight_snapshot_tasks, expected);
    });
    // codex 93-B：原 hard-stop 用例还守着另一半——对拍失败经真实入口回滚、不提交、不留任何迁移对象。改写后这里单独守。
    // 预加载让规划漏列「在途带旧快照」清单，对拍独立算出的集合与清单不等，在提交前失败。
    await check('reconcile failure: 规划漏列在途带旧快照清单→实际CLI在对拍处失败，退出1、committed=false、库字节与旧schema不变；去掉钩子同一夹具成功', async () => {
        const f = await F.fixture({ retainedSnapshot: true }), before = f.sha();
        const hook = preload(f, 'drop-inflight-list', moduleHook('../routes/model-center/migration-tasks.js', '__dropList', 'const original=value.planTasks;value.planTasks=function(...args){return {...original.apply(this,args),inflightSnapshots:[]};};'));
        for (const mode of ['dry-run', 'apply']) {
            const r = f.cli(mode, [], hook);
            assert.equal(r.status, 1, mode + ': ' + r.stdout + r.stderr); assert.equal(r.json.code, 'MC_MIGRATION_RECONCILE', mode); assert.equal(r.json.message, '迁移对拍失败：在途带旧快照清单', mode);
            assert.equal(r.json.committed, false, mode); assert.equal(r.json.applied, false, mode); assert.equal(r.json.verified, false, mode); assert.equal(f.sha(), before, mode);
        }
        const u = await f.open();
        try { assert.equal((await u.all("SELECT name FROM sqlite_master WHERE name IN ('mc_migrations','model_versions','mc_protected_paths')")).length, 0); assert(!(await u.all('PRAGMA table_info(data_models)')).some(c => c.name === 'current_package_id')); } finally { await u.close(); }
        assert(!fs.readdirSync(f.dir).some(n => n.startsWith('mc-migration-dry-')));
        const clean = f.cli(); ok(clean); assert.deepEqual(clean.json.inflight_snapshot_tasks.map(t => t.id), [103]);
    });
    await check('paths: 合成业务库/硬链接别名拒绝、报告不得落只读脚本根，无真实业务库探针', async () => {
        const f = await F.fixture({ oneModel: true }), alias = path.join(f.dir, 'alias.db'); fs.linkSync(f.dbFile, alias);
        const options = { db: alias, uploads: f.roots.uploads, report: path.join(f.dir, 'test.md'), manifest: path.join(f.dir, 'test.json'), mode: 'apply' };
        assert.throws(() => S.validatePaths(options, [f.dbFile]), /业务库原地/);
        fs.unlinkSync(alias);
        assert.throws(() => S.validatePaths({ ...options, db: f.dbFile, report: path.join(f.roots.uploads, 'test.md') }, []), /只读脚本根/);
    });
    await check('createdAt: unknown归档时间真实存NULL，普通应用日志仍取表默认时间', async () => {
        const f = await F.fixture({ oneModel: true }), seed = await f.open();
        try { await seed.run("INSERT INTO task_pool (id,linked_model_id,status,title) VALUES (201,1,'ARCHIVED','合成未知时间')"); } finally { await seed.close(); }
        ok(f.cli()); const u = await f.open();
        try {
            const old = await u.get("SELECT * FROM model_change_logs WHERE change_type='legacy_task'"); assert.equal(old.created_at, null); assert.equal(JSON.parse(old.after_value).round, '201@unknown');
            await writeModelChangeLog(u.run, { modelId: 1, modelName: 'unit', action: 'NOTE', changeType: 'unit', changeSummary: 'normal default', operatorName: 'unit' });
            const normal = await u.get("SELECT created_at FROM model_change_logs WHERE change_type='unit'"); assert.match(normal.created_at, /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/);
        } finally { await u.close(); }
    });
    await check('atomic legacy schema: 标记拒绝使新版本表/9列/保护表全部回滚', async () => {
        const f = await F.fixture(), u = await f.open();
        try { await u.run('CREATE TABLE mc_migrations (name TEXT PRIMARY KEY,applied_at TEXT,detail TEXT)'); await u.run("CREATE TRIGGER fail_marker BEFORE INSERT ON mc_migrations BEGIN SELECT RAISE(ABORT,'fixture'); END"); } finally { await u.close(); }
        const before = f.sha(), r = f.cli(); assert.equal(r.status, 1, r.stdout + r.stderr); assert.equal(f.sha(), before);
        const after = await f.open(); try { assert.equal((await after.all("SELECT name FROM sqlite_master WHERE name IN ('model_versions','mc_protected_paths')")).length, 0); assert(!(await after.all('PRAGMA table_info(data_models)')).some(c => c.name === 'current_package_id')); } finally { await after.close(); }
    });
    await check('idempotent integrity: 既有原样包缺失不假跳过、不补写、不误报未迁移', async () => {
        const f = await F.fixture(); ok(f.cli()); const u = await f.open(); try { await u.run("DELETE FROM model_versions WHERE origin='migration_legacy_files'"); } finally { await u.close(); }
        const before = f.sha(), r = f.cli(); assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(r.json.already_applied, true); assert.equal(r.json.verified, false); assert.equal(r.json.applied, null); assert.equal(f.sha(), before);
    });
    await check('idempotent metadata: 正文与hash未变但版本号/生成器标识被改，拒绝重跑且零写', async () => {
        const f = await F.fixture({ oneModel: true }); ok(f.cli()); const u = await f.open();
        try { const changed = await u.run("UPDATE model_versions SET config_rev=999, generator='tampered'"); assert.equal(changed.changes, 1); assert.equal((await u.get('SELECT config_rev FROM model_versions')).config_rev, 999); } finally { await u.close(); }
        const before = f.sha(), r = f.cli(); assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(r.json.already_applied, true); assert.equal(r.json.verified, false); assert.match(r.json.message, /整行被修改/); assert.equal(f.sha(), before);
    });
    await check('commit unknown: COMMIT已落库但应答丢失，退出3/unknown，不能报已回滚', async () => {
        const f = await F.fixture({ oneModel: true }), armed = path.join(f.dir, 'commit-armed.txt');
        const hook = preload(f, 'lost-commit', sqliteHook("if(sql==='COMMIT'){require('node:fs').writeFileSync(" + JSON.stringify(armed) + ",'COMMIT');const cb=callback;return original.call(this,sql,params,function(error){if(error)return cb.call(this,error);cb.call(this,Object.assign(new Error('fixture ack lost'),{code:'MC_TEST_ACK'}));});}"));
        const r = f.cli('apply', [], hook); assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(r.json.committed, 'unknown'); assert.equal(r.json.applied, null);
        assert.equal(fs.readFileSync(armed, 'utf8'), 'COMMIT');
        const u = await f.open(); try { assert.equal((await u.all('SELECT * FROM mc_migrations')).length, 1); } finally { await u.close(); }
        ok(f.cli());
    });
    await check('crash window: 提交后/报告前进程消失，pending报告不能声称未提交', async () => {
        const f = await F.fixture({ oneModel: true }), armed = path.join(f.dir, 'crash-armed.txt');
        const hook = preload(f, 'crash-after-commit', sqliteHook("if(sql==='COMMIT'){require('node:fs').writeFileSync(" + JSON.stringify(armed) + ",'COMMIT');return original.call(this,sql,params,function(error){if(error)return callback.call(this,error);process.exit(79);});}"));
        const r = f.cli('apply', [], hook); assert.notEqual(r.status, 0); assert.equal(r.json.phase, 'pending'); assert.equal(r.json.final, false); assert.equal(r.json.committed, 'unknown');
        assert.equal(fs.readFileSync(armed, 'utf8'), 'COMMIT');
        const u = await f.open(); try { assert.equal((await u.all('SELECT * FROM mc_migrations')).length, 1); } finally { await u.close(); }
    });
    await check('report failure: 提交后报告写失败保持committed=true且退出3，可幂等重导出', async () => {
        const f = await F.fixture({ oneModel: true });
        const hook = preload(f, 'report-fail', "const fs=require('node:fs');const original=fs.writeSync;fs.writeSync=function(fd,buffer,...args){if(Buffer.isBuffer(buffer)&&buffer.toString('utf8').startsWith('# #121 C2'))throw Object.assign(new Error('fixture report'),{code:'EIO'});return original.call(this,fd,buffer,...args);};");
        const r = f.cli('apply', [], hook); assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(r.json.committed, true); assert.equal(r.json.applied, true); assert.equal(r.json.verified, false);
        ok(f.cli());
    });
    await check('cleanup failure: 成功提交后收尾异常不能被外层catch改述为未提交', async () => {
        const f = await F.fixture({ oneModel: true });
        const hook = preload(f, 'cleanup-fail', "const fs=require('node:fs');const originalOpen=fs.openSync,originalClose=fs.closeSync;let target=null;fs.openSync=function(file,flags,...args){const fd=originalOpen.call(this,file,flags,...args);if(flags==='wx'&&String(file).endsWith('.md'))target=fd;return fd;};fs.closeSync=function(fd){if(fd===target)throw Object.assign(new Error('fixture close'),{code:'MC_TEST_CLOSE'});return originalClose.call(this,fd);};");
        const r = f.cli('apply', [], hook); assert.equal(r.status, 3, r.stdout + r.stderr); const line = r.stderr.split(/\r?\n/).find(s => s.startsWith('MIGRATION_ERROR ')); assert(line); const error = JSON.parse(line.slice('MIGRATION_ERROR '.length)); assert.equal(error.phase, 'cleanup'); assert.equal(error.committed, true);
    });
    await check('no-terminal: DDL回调丢失且事件循环结束，退出3/unknown而非0成功', async () => {
        const f = await F.fixture({ oneModel: true });
        const hook = preload(f, 'missing-callback', sqliteHook("if(sql.startsWith('CREATE TABLE IF NOT EXISTS model_versions')){return original.call(this,sql,()=>{});}"));
        const r = f.cli('apply', [], hook); assert.equal(r.status, 3, r.stdout + r.stderr); assert.equal(r.json.final, false); assert.equal(r.json.committed, 'unknown'); assert.match(r.stderr, /MC_MIGRATION_NO_TERMINAL/);
    });
    await check('report categories: A–G差异与SQL字符串边界，custom的NULL匹配值不能当D26', async () => {
        assert.equal(S.sqlBody("-- comment\nSELECT '/* literal */ -- x', [--field] /* tail */"), "SELECT '/* literal */ -- x', [--field]");
        const p = (layer, old, next, extra = {}) => ({ branch: 'M1-D26', model: { layer, table_name: 'new', table_comment: 'AB', ...extra }, source: { scripts: old }, current: { scripts: next } });
        const file = content => [{ name: 'new_DDL.sql', content }];
        assert.equal(S.differenceCategory(p('ODS', file('CREATE TABLE new(x INT)'), file('DROP TABLE new; CREATE TABLE new(x INT)'))), 'A');
        assert.equal(S.differenceCategory(p('ODS', file("-- 描述: A\nSELECT N'A'"), file("-- 描述: AB\nSELECT N'AB'"))), 'B');
        assert.equal(S.differenceCategory(p('ODS', [{ name: 'old_DDL.sql', content: '-- 表名: old\nCREATE TABLE old(x INT)' }], file('-- 表名: new\nCREATE TABLE new(x INT)'))), 'C');
        assert.equal(S.differenceCategory(p('DWD', [{ name: 'new_FDL节点.sql', content: '-- old\nSELECT 1' }], [{ name: 'new_FDL节点.sql', content: '/* new */\nSELECT 1' }])), 'D');
        const companion = { name: 'new_变更追踪DDL.sql', content: 'CREATE TABLE child(x INT)' };
        assert.equal(S.differenceCategory(p('DWD', file('CREATE TABLE new(x INT)'), file('CREATE TABLE new(x DATETIME)').concat(companion))), 'E');
        assert.equal(S.differenceCategory(p('DWD', file('-- old\nCREATE TABLE new(x INT)'), file('/* new */ CREATE TABLE new(x INT)').concat(companion))), 'F');
        assert.equal(S.differenceCategory(p('DIM', [{ name: 'new_FDL节点.sql', content: 'SELECT 1' }], file('CREATE TABLE new(x INT)'))), 'G');
        assert.deepEqual(S.c0Differences([{ model_id: 1, branch: 'M1', model: { config_mode: 'custom' } }], { orphans: [] }, { models: [{ id: 1, branch: 'M1', generator_match: null }], categories: {}, orphans: [] }).changed, []);
    });
    // 外审 92 M-2。隔离守卫不许测试脚本出现业务库文件名，所以这里不构造「入口眼里的业务库」：
    // 判定规则在函数层用合成的业务库清单核全；命令行核 --in-place 的参数接线，并用观察钩子核入口交给判定的候选（个数、目录、同名、扩展名）。
    // 「业务库上三件齐备的正式执行」没有自动化用例，登记为 C10 演练必做。
    await check('in-place gate: 业务库只接受inPlace+apply+backup三件齐备，缺任一件都拒绝；非业务库不接受--in-place（函数层全组合 + 命令行接线）', async () => {
        const f = await F.fixture({ oneModel: true }), live = path.join(f.dir, 'synthetic-live.db'), backup = n => path.join(f.dir, 'gate-backup-' + n + '.db');
        fs.copyFileSync(f.dbFile, live, fs.constants.COPYFILE_EXCL);
        const base = { db: live, uploads: f.roots.uploads, report: path.join(f.dir, 'gate.md'), manifest: path.join(f.dir, 'gate.json') };
        const rejected = [{ mode: 'dry-run' }, { mode: 'apply' }, { mode: 'dry-run', backup: backup(1) }, { mode: 'apply', backup: backup(1) }, { mode: 'dry-run', inPlace: true }, { mode: 'apply', inPlace: true }, { mode: 'dry-run', inPlace: true, backup: backup(1) }];
        for (const o of rejected) assert.throws(() => S.validatePaths({ ...base, ...o }, [live]), /^PreflightError: 业务库原地迁移须/, JSON.stringify(o));
        const accepted = S.validatePaths({ ...base, mode: 'apply', inPlace: true, backup: backup(1) }, [live]);
        assert.equal(path.basename(accepted.db), 'synthetic-live.db'); assert.equal(path.basename(accepted.backup), 'gate-backup-1.db');
        // 同一份参数，库不在业务库清单里：带 inPlace 的一律拒绝，不带的放行。
        for (const o of [{ mode: 'apply', inPlace: true, backup: backup(1) }, { mode: 'apply', inPlace: true }, { mode: 'dry-run', inPlace: true }]) assert.throws(() => S.validatePaths({ ...base, ...o }, []), /^PreflightError: --in-place仅用于/, JSON.stringify(o));
        assert.equal(S.validatePaths({ ...base, mode: 'apply', backup: backup(1) }, []).backup.endsWith('gate-backup-1.db'), true);
        // 命令行接线：私有库上带 --in-place 在预检被拒，库、输出、备份都不落；去掉 --in-place 的同一条命令放行（见下一条）。
        const before = f.sha();
        for (const [label, mode, extra] of [['in-place+apply+backup', 'apply', ['--in-place', '--backup', backup(2)]], ['in-place+apply', 'apply', ['--in-place']], ['in-place+dry-run', 'dry-run', ['--in-place']]]) {
            const r = f.cli(mode, extra);
            assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr); assert.equal(r.json, null, label);
            const e = failure(r); assert.equal(e.code, 'MC_MIGRATION_PREFLIGHT', label); assert.equal(e.message, '--in-place仅用于明确的业务库路径', label);
            assert(!fs.existsSync(r.prefix + '.md'), label); assert.equal(f.sha(), before, label);
        }
        assert(!fs.existsSync(backup(2))); assert(!fs.readdirSync(f.dir).some(n => n.startsWith('mc-migration-dry-')));
        // 入口交给判定的业务库候选（codex 93-B）：预加载在判定入口处记下候选的个数、所在目录与扩展名后立刻结束进程，
        // 不打开任何库，也不需要知道业务库的文件名。候选应为两个：本检出与主工作区各自服务目录下的同名库文件。
        // 这里核不到、留给 C10 演练的：候选的文件名本身对不对；主工作区的定位（期望值与入口用的是同一个 mainWorkspace，
        // 且在主工作区里跑时两个目录相同）；业务库上的正向原地执行。
        const seen = path.join(f.dir, 'live-candidates.json');
        const observe = preload(f, 'observe-live-candidates', moduleHook('../routes/model-center/migration-support.js', '__observed', 'value.validatePaths=function(options,liveFiles){fs.writeFileSync(' + JSON.stringify(seen)
            + ',JSON.stringify({count:liveFiles.length,absolute:liveFiles.every(f=>path.isAbsolute(f)),dirs:liveFiles.map(f=>path.dirname(f)),names:new Set(liveFiles.map(f=>path.basename(f))).size,ext:liveFiles.map(f=>path.extname(f)),inPlace:options.inPlace===true}));process.exit(86);};'));
        const observed = f.cli('apply', ['--in-place'], observe); assert.equal(observed.status, 86, observed.stdout + observed.stderr); assert.equal(f.sha(), before);
        const got = JSON.parse(fs.readFileSync(seen, 'utf8')), serverDir = path.resolve(path.dirname(F.CLI), '..'), norm = p => (process.platform === 'win32' ? p.toLowerCase() : p);
        assert.equal(got.count, 2); assert.equal(got.absolute, true); assert.equal(got.names, 1); assert.deepEqual(got.ext, ['.db', '.db']); assert.equal(got.inPlace, true);
        // 判定只看「是否命中任一候选」，候选的先后不是约定，按目录集合比。
        assert.deepEqual(got.dirs.map(norm).sort(), [serverDir, path.join(S.mainWorkspace(path.resolve(serverDir, '..')), path.basename(serverDir))].map(norm).sort());
    });
    await check('backup: --backup先于迁移写出、与迁移前的库逐表逐行相同（dry-run与正式执行都如此）；复用备份路径被拒且零写，换新路径重跑为already_applied零写', async () => {
        const f = await F.fixture(), pristine = path.join(f.dir, 'pristine.db'), b = n => path.join(f.dir, 'backup-' + n + '.db'), mark = await f.open();
        try { await mark.run('CREATE INDEX backup_probe_idx ON task_pool (status)'); await mark.run('CREATE TRIGGER backup_probe_trg AFTER DELETE ON task_attachments BEGIN SELECT 1; END'); } finally { await mark.close(); }
        fs.copyFileSync(f.dbFile, pristine, fs.constants.COPYFILE_EXCL);
        const source = await dump(pristine); assert(source.tables.length > 5);
        assert.deepEqual(source.objects.filter(o => o.name.startsWith('backup_probe_')).map(o => [o.type, o.name]), [['index', 'backup_probe_idx'], ['trigger', 'backup_probe_trg']]); assert(!source.tables.some(t => t.name === 'mc_migrations' || t.name === 'model_versions'));
        const initial = f.sha(), dry = f.cli('dry-run', ['--backup', b(0)]); ok(dry);
        assert.equal(dry.json.applied, false); assert.equal(f.sha(), initial); assert.deepEqual(await dump(b(0)), source);
        const r = f.cli('apply', ['--backup', b(1)]); ok(r);
        assert.equal(r.json.mode, 'apply'); assert.equal(r.json.applied, true); assert.equal(r.json.committed, true); assert.equal(r.json.already_applied, false);
        const saved = await dump(b(1)), migrated = await dump(f.dbFile);
        assert.deepEqual(saved, source);
        assert.equal(migrated.rows.mc_migrations.length, 1); assert(migrated.rows.model_versions.length > 0);
        assert.equal(migrated.rows.mc_protected_paths.length, JSON.parse(migrated.rows.mc_migrations[0].detail).protected_count);
        const applied = f.sha(), savedSha = F.sha(b(1));
        const reuse = f.cli('apply', ['--backup', b(1)]);
        assert.equal(reuse.status, 1, reuse.stdout + reuse.stderr); assert.equal(failure(reuse).message, '--backup必须是新文件'); assert.equal(reuse.json, null); assert.equal(f.sha(), applied); assert.equal(F.sha(b(1)), savedSha);
        const again = f.cli('apply', ['--backup', b(2)]); ok(again);
        assert.equal(again.json.already_applied, true); assert.equal(again.json.counts.new_versions, 0); assert.equal(f.sha(), applied);
        assert.equal((await dump(b(2))).rows.mc_migrations.length, 1);
    });
    // 外审 92 L-1：预检拒绝的原因要给到操作者；系统错误的原始文本（带路径）不输出。
    await check('preflight reasons: 每种预检拒绝在MIGRATION_ERROR里给出固定原因，退出1、库与输出都不落；系统错误只给错误码，不带原始文本', async () => {
        const f = await F.fixture({ oneModel: true }), before = f.sha(), out = n => path.join(f.dir, 'pre-' + n);
        const argv = (n, patch = {}, extra = []) => Object.entries({ db: f.dbFile, uploads: f.roots.uploads, archive: f.roots.archive, report: out(n) + '.md', manifest: out(n) + '.json', ...patch })
            .filter(([, value]) => value != null).flatMap(([key, value]) => ['--' + key, value]).concat(extra);
        const existing = path.join(f.dir, 'existing.md'); fs.writeFileSync(existing, 'x', { flag: 'wx' });
        const cases = [
            ['缺必填参数', argv(1, { report: null, manifest: null }), '需要--db、--uploads、--report、--manifest'],
            ['模式重复', argv(2, {}, ['--apply', '--dry-run']), '执行模式不能重复'],
            ['未知参数', argv(3, {}, ['--bogus', 'x']), '参数不合法或重复'],
            ['重复参数', argv(4, {}, ['--db', f.dbFile]), '参数不合法或重复'],
            ['参数缺值', argv(5, {}, ['--backup']), '参数不合法或重复'],
            ['--db不是文件', argv(6, { db: f.dir }), '--db须为既有普通库文件'],
            ['--uploads不是目录', argv(7, { uploads: f.dbFile }), '--uploads须为既有只读目录'],
            ['--archive是文件', argv(8, { archive: existing }), '--archive须为目录或不存在的空根'],
            ['非业务库带--in-place', argv(9, {}, ['--in-place', '--apply', '--backup', out(9) + '.db']), '--in-place仅用于明确的业务库路径'],
            ['报告已存在', argv(10, { report: existing }), '--report必须是新文件'],
            ['报告落只读脚本根', argv(11, { report: path.join(f.roots.uploads, 'report.md') }), '报告不得写入只读脚本根'],
            ['扩展名不符', argv(12, { report: out(12) + '.txt' }), '报告用.md，清单/保护导出用.json'],
            ['输出同名', argv(13, {}, ['--protected-export', out(13) + '.json']), '输出文件不能同名'],
            ['备份已存在', argv(14, {}, ['--apply', '--backup', existing]), '--backup必须是新文件'],
        ];
        for (const [label, args, message] of cases) {
            const r = f.raw(args), e = failure(r);
            assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr);
            assert.deepEqual({ code: e.code, error_class: e.error_class, message: e.message, phase: e.phase, committed: e.committed, applied: e.applied, final: e.final, verified: e.verified },
                { code: 'MC_MIGRATION_PREFLIGHT', error_class: 'PreflightError', message, phase: 'preflight', committed: false, applied: false, final: true, verified: false }, label);
            assert.equal(f.sha(), before, label);
        }
        assert(!fs.existsSync(path.join(f.roots.uploads, 'report.md'))); assert.equal(fs.readFileSync(existing, 'utf8'), 'x');
        // 系统错误：原始文本带路径，不输出；只给错误码。
        for (const [n, label, patch] of [[20, '--db不存在', { db: path.join(f.dir, 'absent-marker-db.db') }], [21, '--uploads不存在', { uploads: path.join(f.dir, 'absent-marker-dir') }]]) {
            const r = f.raw(argv(n, patch)), e = failure(r);
            assert.equal(r.status, 1, label + ': ' + r.stdout + r.stderr); assert.equal(e.code, 'ENOENT', label); assert.equal(e.message, null, label); assert.equal(e.error_class, 'Error', label);
            assert.equal(e.phase, 'preflight', label); assert.equal(e.committed, false, label);
            assert(!/absent-marker|no such file/i.test(r.stdout + r.stderr), label); assert.equal(f.sha(), before, label);
        }
        assert.deepEqual(fs.readdirSync(f.dir).filter(n => n.startsWith('pre-')), []);
        // 另两个预检抛出点造不出命令行环境，在函数层核：工作树的 git 身份文件不合法；取不到可靠的文件身份。
        const badGit = fs.mkdtempSync(path.join(f.dir, 'badgit-')); fs.writeFileSync(path.join(badGit, '.git'), 'not a gitdir line', { flag: 'wx' });
        assert.throws(() => S.mainWorkspace(badGit), e => e instanceof S.PreflightError && e.message === '工作树git身份不合法');
        const stat = fs.statSync; fs.statSync = (file, options) => (options?.bigint ? { dev: 1n, ino: 0n } : stat(file, options));
        try { assert.throws(() => S.sameFile(f.dbFile, existing), e => e instanceof S.PreflightError && e.message === '无法可靠核对库文件身份'); } finally { fs.statSync = stat; }
    });
    await check('c0: --c0对照输入经实际CLI进报告，新增/消失/分支变化/旧目录差集按输入计算；不带--c0时provided=false', async () => {
        const f = await F.fixture(), write = (name, value) => { const file = path.join(f.dir, name); fs.writeFileSync(file, JSON.stringify(value), { flag: 'wx' }); return file; };
        const plain = f.cli('dry-run'); ok(plain); assert.equal(plain.json.report.c0_diff.provided, false);
        const empty = f.cli('dry-run', ['--c0', write('c0-empty.json', { models: [], orphans: [] })]); ok(empty);
        const models = empty.json.report.models, orphans = empty.json.report.c0_diff.orphan_added;
        assert(models.length >= 3); assert(orphans.length >= 1);
        assert.deepEqual(empty.json.report.c0_diff, { provided: true, added: models.map(m => m.id), removed: [], changed: [], orphan_added: orphans, orphan_removed: [] });
        // 第二份输入由第一份报告改出：去掉第一个模型、改一个分支、加一个不存在的模型；旧目录去掉第一个、加一个不存在的。
        const flipped = models[1], other = flipped.branch === 'M3' ? 'M2' : 'M3';
        const shifted = { models: models.slice(1).map(m => ({ id: m.id, branch: m.id === flipped.id ? other : m.branch })).concat({ id: 999999, branch: 'M1' }), orphans: orphans.slice(1).concat('ghost/none') };
        const diff = f.cli('dry-run', ['--c0', write('c0-shifted.json', shifted)]); ok(diff);
        assert.deepEqual(diff.json.report.c0_diff, { provided: true, added: [models[0].id], removed: [999999],
            changed: [{ id: flipped.id, before_branch: other, after_branch: flipped.branch, before_category: null, after_category: flipped.category }], orphan_added: [orphans[0]], orphan_removed: ['ghost/none'] });
    });
    await check('idempotent histories: 迁移历史被改一行或被删一行，重跑拒绝且零写', async () => {
        const edited = await rerunAfter(u => u.run("UPDATE model_change_logs SET change_summary = change_summary || 'x' WHERE id = (SELECT MIN(id) FROM model_change_logs WHERE change_type = 'migration')"));
        assert.match(edited.json.message, /^既有迁移历史缺失\/被修改$/);
        const removed = await rerunAfter(u => u.run("DELETE FROM model_change_logs WHERE id = (SELECT MIN(id) FROM model_change_logs WHERE change_type = 'legacy_task')"));
        assert.match(removed.json.message, /^既有迁移历史缺失\/被修改$/);
    });
    await check('idempotent protected paths: 保护条目被改（条数不变）、被删（条数变少）或迁移后多出一条，重跑拒绝且零写', async () => {
        const edited = await rerunAfter(u => u.run("UPDATE mc_protected_paths SET rel_path = rel_path || 'x' WHERE rowid = (SELECT MIN(rowid) FROM mc_protected_paths)"));
        assert.match(edited.json.message, /^既有保护条目缺失\/被修改$/);
        const removed = await rerunAfter(u => u.run('DELETE FROM mc_protected_paths WHERE rowid = (SELECT MIN(rowid) FROM mc_protected_paths)'));
        // 条数先不符还是逐条先不符是内部检查顺序，不钉死；两种拒绝原因都算对（codex 93-B）。
        assert.match(removed.json.message, /^既有(迁移标记\/产物清单不完整|保护条目缺失\/被修改)$/);
        // 迁移后多出一条：原有条目都在，逐条核对不出，只有条数能发现（codex 93-B2）。
        await rerunAfter(u => u.run("INSERT INTO mc_protected_paths (rel_path, kind, source) VALUES ('person/added-after-migration', 'dir', '[\"orphan_directory\"]')"));
    });
    await check('idempotent pointers: 当前包或上线包指针被指向只读历史包（旧任务包/原样包），重跑拒绝且零写', async () => {
        for (const [origin, column] of [['legacy_task', 'current_package_id'], ['legacy_task', 'online_package_id'], ['migration_legacy_files', 'current_package_id'], ['migration_legacy_files', 'online_package_id']]) {
            const r = await rerunAfter(async u => {
                const v = await u.get('SELECT id, model_id FROM model_versions WHERE origin = ? ORDER BY id LIMIT 1', [origin]); assert(v, origin);
                return u.run('UPDATE data_models SET ' + column + ' = ? WHERE id = ?', [v.id, v.model_id]);
            });
            assert.match(r.json.message, /^只读历史包被错误设为指针$/, origin + ' → ' + column);
        }
    });
}
// #121 C10b：主动让规划、写入与清单一起出错，经完整 CLI 要在 COMMIT 之前拒绝。
async function taskReconciliationChecks() {
    async function prepare() {
        const f = await F.fixture({ legacySchema: false, retainedSnapshot: true });
        const u = await f.open();
        try {
            await require('./lib/mc-version-fixture').seedCurrentPackage(u.run, u.get, 9);
            await u.run("INSERT INTO task_pool(id,linked_model_id,status,owner,owner_id,reviewer_name,reviewer_id,review_time,script_snapshot) SELECT 104,2,'ARCHIVED','owner104',34,'reviewer104',44,'2026-01-03 00:00:00',script_snapshot FROM task_pool WHERE id=101");
            await u.run("INSERT INTO task_attachments VALUES (4,104,'validation_screenshot','person/task104/b.png','b.png')");
            await u.run("INSERT INTO task_pool(id,linked_model_id,status) VALUES (105,NULL,'DONE')");
            await u.run("INSERT INTO task_attachments VALUES (5,105,'sql_script','person/task105/c.sql','c.sql')");
            await u.run("INSERT INTO task_transfers VALUES (3,103,'PENDING','2026-01-02 00:00:00',NULL)");
        } finally { await u.close(); }
        return f;
    }
    const variants = [
        ['history-model', '两条带快照的历史与包互换模型', '旧任务历史归属模型', (p, a, b) => { [a.model_id, b.model_id] = [b.model_id, a.model_id]; }],
        ['history-attachments', '已挂模任务互换实际附件', '逐任务附件ID集合', (p, a, b) => { [a.after.attachments, b.after.attachments] = [b.after.attachments, a.after.attachments]; }],
        ['exception-attachments', '例外清单互换附件', '例外任务附件ID集合', (p) => { const [a,b] = p.unlinked; [a.attachment_ids,b.attachment_ids] = [b.attachment_ids,a.attachment_ids]; }],
        ['attachment-metadata', '保留附件编号但改类型与原文件名', '附件类型与原文件名', (p, a) => { a.after.attachments[0].attachment_type = 'changed'; a.after.attachments[0].original_name = 'changed.sql'; }],
        ['exception-reason', '同一例外改判为主动解绑', '例外任务原因', (p) => { p.unlinked.find(t => t.id === 102).reason = 'unlinked'; }],
        ['inflight-skipped', '已有当前包的在途模型漏失效', '在途模型全部旧验收真实失效', (p) => { p.inflightModelIds = []; }],
        ['archive-time', '用另一任务时间归档', '旧任务归档时间', (p, a, b) => { a.created_at = b.created_at; }],
        ['operator-identity', '历史操作人编号错置而姓名不变', '旧任务操作人', (p, a, b) => { a.operator_id = b.operator_id; }],
        ['history-fields', '保留身份但替换验收备注与标题', '旧任务历史字段', (p, a) => { a.after.review_note = '错置'; a.after.title = '错置'; }],
        ['round', '同改历史和包引用的轮次序号', '旧任务轮次身份', (p, a) => { a.after.round += '#2'; a.package.origin_ref = a.after.round; }],
        ['fingerprint', '在途指纹漏转交并重算散列', '轮次指纹落库', (p, a, b, codec) => { const t = p.tasks.find(x => x.task_id === 103); t.after.round_fp.transfers = []; t.after.round_fp_hash = codec.sha256(codec.stableJson(t.after.round_fp)); }],
        ['unknown-warning', '添加不存在的时间缺失告警', '旧任务轮次时间告警', (p) => { p.warnings.push({ kind: 'task', id: 101, reason: 'round_time_unknown' }); }]
    ];
    for (const [key, title, target, change] of variants) {
        await check('C10b ' + key + '：' + title, async () => {
            const f = await prepare(), hash = f.sha();
            const body = "const codec=require(path.join(path.dirname(target),'version-codec.js')); " +
                'const orig=value.planTasks; value.planTasks=(...args)=>{const p=orig(...args);(' +
                change.toString() + ')(p,p.tasks.find(t=>t.task_id===101),p.tasks.find(t=>t.task_id===104),codec);return p;};';
            const hook = preload(f, 'alter-plan', moduleHook('../routes/model-center/migration-tasks.js', '__alterTaskPlan', body));
            const r = f.cli('apply', [], hook);
            assert.equal(r.status, 1, key + ' 被提交或未按预期拒绝');
            const err = failure(r);
            assert.equal(err.code, 'MC_MIGRATION_RECONCILE');
            assert.equal(err.message, '迁移对拍失败：' + target);
            assert.equal(err.committed, false);
            assert.equal(f.sha(), hash, '迁移失败后库字节完全一致');
            console.log('  注入首红 ' + key + ' → ' + target);
        });
    }
    await check('C10b snapshot-config：规划与建包共同改了旧快照配置，且包内各哈希均相符', async () => {
        const f = await prepare(), hash = f.sha();
        const hook = preload(f, 'alter-legacy-config', moduleHook('../routes/model-center/version-codec.js', '__alterOldConfig',
            "const build=value.buildPackage; value.buildPackage=(m,s,o)=>build(o==='legacy_task'?{...m,dim_config:{wrong:true}}:m,s,o);"));
        const r = f.cli('apply', [], hook);
        assert.equal(r.status, 1, '合法哈希掩盖了旧快照使用错误配置');
        const err = failure(r);
        assert.equal(err.message, '迁移对拍失败：旧快照配置哈希');
        assert.equal(err.code, 'MC_MIGRATION_RECONCILE');
        assert.equal(err.committed, false);
        assert.equal(f.sha(), hash);
        console.log('  注入首红 snapshot-config → 旧快照配置哈希');
    });
    await check('C10b 已有轮次：数值字符串归模、复用同指纹老行、同秒新指纹用下一序号', async () => {
        const f = await prepare();
        const first = await f.open();
        try {
            // 旧库可以用文本列装数值模型号。只改这份合成来源，验证与整数主键仍然对应。
            await first.run('ALTER TABLE task_pool RENAME COLUMN linked_model_id TO initial_model_id');
            await first.run('ALTER TABLE task_pool ADD COLUMN linked_model_id TEXT');
            await first.run('UPDATE task_pool SET linked_model_id=CAST(initial_model_id AS TEXT)');
        } finally { await first.close(); }
        ok(f.cli());
        const historySql = "SELECT * FROM model_change_logs WHERE model_id=1 AND action='LEGACY_TASK' ORDER BY id";
        const before = await f.open();
        let originalId, historicalPayload;
        try {
            const [row] = await before.all(historySql);
            originalId = row.id;
            const value = JSON.parse(row.after_value);
            value.task_id = String(value.task_id);
            historicalPayload = JSON.stringify(value);
            await before.run('UPDATE model_change_logs SET after_value=? WHERE id=?', [historicalPayload, originalId]);
            // 构造带历史、尚无迁移标记的输入，不通过触碰真实标记重放现网流程。
            await before.run('DELETE FROM mc_migrations');
            await before.run("UPDATE task_pool SET title='第二个标题', reviewer_name='后来改名' WHERE id=101");
            await before.run("UPDATE task_attachments SET original_name='更新名.sql' WHERE task_id=101");
        } finally { await before.close(); }
        const reuse = f.cli();
        ok(reuse);
        const next = await f.open();
        try {
            const rows = await next.all(historySql);
            assert.equal(rows.length, 1);
            assert.equal(rows[0].id, originalId);
            assert.equal(rows[0].after_value, historicalPayload);
            await next.run('DELETE FROM mc_migrations');
            await next.run("INSERT INTO task_operation_logs VALUES (88,101,'ARCHIVE',?)", ['2026-01-01 10:00:00']);
        } finally { await next.close(); }
        ok(f.cli());
        const verify = await f.open();
        try {
            const rows = await verify.all(historySql);
            assert.equal(rows.length, 2);
            assert.equal(rows[0].after_value, historicalPayload);
            const fresh = JSON.parse(rows[1].after_value);
            assert.equal(fresh.round, '101@2026-01-01 10:00:00#2');
            assert.equal(fresh.title, '第二个标题');
            assert.equal(fresh.attachments[0].original_name, '更新名.sql');
            const pkg = await verify.get('SELECT model_id,origin_ref FROM model_versions WHERE id=?', [fresh.package_id]);
            assert.deepEqual(pkg, { model_id: 1, origin_ref: fresh.round });
        } finally { await verify.close(); }
    });
    await check('C10b 对照：两个归档模型、两个例外、已有包在途模型均按来源处理', async () => {
        const f = await prepare(), r = f.cli();
        ok(r);
        assert.equal(r.json.report.models.find(m => m.id === 9).branch, 'SKIPPED');
        const u = await f.open();
        try {
            assert.equal((await u.get('SELECT invalidated FROM model_test_records WHERE id=90')).invalidated, 1);
            assert.equal((await u.get('SELECT invalidated FROM model_test_records WHERE id=40')).invalidated, 0);
            assert.deepEqual(r.json.exceptions.map(t => [t.id,t.reason,t.attachment_ids]), [[102,'model_missing',[2]],[105,'unlinked',[5]]]);
        } finally { await u.close(); }
    });
}
async function main() {
    await fx.ready();
    const preloadIndex = process.argv.indexOf('--cli-preload');
    if (preloadIndex >= 0) F.configureCliPreload(path.resolve(process.argv[preloadIndex + 1]));
    try {
        if (!process.argv.includes('--task-reconciliation-only')) await checks();
        await taskReconciliationChecks();
    } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-retire-migration PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) { /* 原错误优先 */ } process.exitCode = 1; });

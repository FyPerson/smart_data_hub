'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const { openUnitDb } = require('./lib/mc-save-test-core');
const { createLegacyTaskPool } = require('./lib/mc-retire-test-core');
const { initAccessSchema } = require('../routes/model-center/access-schema');
const T = require('../routes/model-center/migration-tasks'), P = require('../routes/model-center/migration-packages');
const I = require('../routes/model-center/migration-inventory'), V = require('../routes/model-center/migration-verify');
const C = require('../routes/model-center/version-codec');
let pass = 0, fail = 0;
const AT = '2026-01-01 10:00:00';
function removePrivate(dir) { for (const name of fs.readdirSync(dir)) { const p = path.join(dir, name), s = fs.lstatSync(p); if (s.isSymbolicLink()) fs.rmdirSync(p); else if (s.isDirectory()) removePrivate(p); else fs.unlinkSync(p); } fs.rmdirSync(dir); }
async function check(name, fn) { try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
const empty = extra => ({ models: [], tasks: [], attachments: [], operations: [], transfers: [], records: [], versions: [], histories: [], migrations: [], protectedPaths: [], uploadOwners: [], ...extra });
async function folders(fn) {
    const parent = fs.mkdtempSync(path.join(testEnv.env().dataDir, 'inventory-unit-')), uploads = path.join(parent, 'uploads'), archive = path.join(parent, 'archive');
    for (const p of [uploads, archive]) fs.mkdirSync(p);
    const mkdir = rel => fs.mkdirSync(P.nativePath(path.join(uploads, rel)), { recursive: true });
    try { await fn({ parent, uploads, archive, mkdir }); removePrivate(P.nativePath(parent)); } catch (e) { throw e; }
}
async function inventoryChecks() {
    await check('inventory: DB路径含已删模型/不存在文件，任务目录去重，不靠目录枚举过滤', () => folders(async ({ uploads, mkdir }) => {
        mkdir('person/model'); mkdir('person/task'); mkdir('person/old/_history'); mkdir('collab/public');
        const d = empty({ models: [{ id: 1, script_path: 'person/model', is_deleted: 1 }, { id: 2, script_path: 'person/missing' }], tasks: [{ id: 10, file_path: 'person/task/main.doc' }], attachments: [{ id: 11, file_name: 'person/task/a.sql' }, { id: 12, file_name: 'person/task/b.png' }, { id: 13, file_name: 'root-file.txt' }] });
        const p = I.planProtection(d, { uploads }); assert.equal(p.requiresDecision, false);
        assert(I.covers(p.entries, 'person/missing/file.sql')); assert(I.covers(p.entries, 'person/model/old.sql')); assert(I.covers(p.entries, 'person/task/extra-history.txt'));
        assert.equal(p.entries.filter(e => e.rel_path === 'person/task').length, 1); assert.equal(p.entries.find(e => e.rel_path === 'root-file.txt').kind, 'file');
        assert.deepEqual(p.orphans, ['person/old']); assert(!I.covers(p.entries, 'collab/public/file.txt'));
        assert(I.covers(p.entries, 'person/old/_history/old.sql'));
    }));
    await check('inventory: 仅用户名根的历史目录与点/空格尾单列；不读用户认证列', () => folders(async ({ uploads, mkdir }) => {
        mkdir('former/旧目录.'); mkdir('former/旧目录 ');
        const p = I.planProtection(empty({ uploadOwners: [{ username: 'former', display_name: '合成人员' }] }), { uploads });
        assert.equal(p.requiresDecision, false); assert.equal(p.orphans.length, 2); assert.equal(p.specialDirectories.length, 2);
        const u = await openUnitDb();
        try {
            await u.run('CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT, password TEXT)');
            await u.run("INSERT INTO users VALUES (1, 'synthetic', '合成', 'not-a-real-secret')");
            const d = await T.readRetirementData(u.all); assert.deepEqual(d.uploadOwners, [{ id: 1, username: 'synthetic', display_name: '合成' }]);
        } finally { await u.close(); }
    }));
    await check('inventory: 未归类根/散文件/命名空间冲突有显式兜底，不能默认为公共', () => folders(async ({ uploads, mkdir }) => {
        mkdir('unknown/old'); mkdir('person'); fs.writeFileSync(path.join(uploads, 'loose.txt'), 'synthetic'); fs.writeFileSync(path.join(uploads, 'person/loose.txt'), 'synthetic');
        const p = I.planProtection(empty({ models: [{ id: 1, script_path: 'collab/model' }], uploadOwners: [{ username: 'person' }] }), { uploads });
        assert.equal(p.requiresDecision, true); assert.deepEqual(p.unclassified.map(p => p.kind).sort(), ['namespace_collision', 'owner_root_file', 'root_file', 'unknown_owner_root']);
        assert(!p.entries.some(e => e.rel_path === 'unknown/old')); assert(!p.entries.some(e => e.rel_path === 'collab'));
    }));
    await check('inventory: junction越根只报告不遍历；非法DB路径主动拒绝', () => folders(async ({ parent, uploads }) => {
        const outside = path.join(parent, 'outside'); fs.mkdirSync(outside); fs.mkdirSync(path.join(outside, 'not-enumerated'));
        fs.symlinkSync(outside, path.join(uploads, 'person'), 'junction');
        const p = I.planProtection(empty({ uploadOwners: [{ username: 'person' }] }), { uploads }); assert.equal(p.requiresDecision, true); assert.equal(p.unclassified[0].kind, 'outside_root'); assert.deepEqual(p.orphans, []);
        assert.throws(() => I.planProtection(empty({ models: [{ id: 1, script_path: '../outside' }] }), { uploads }), /非法相对/);
    }));
    await check('inventory: 既有清单不改不删，kind冲突显式拒绝，大小写规范路径去重', () => folders(async ({ uploads }) => {
        const old = { rel_path: 'Person/Model', kind: 'dir', source: 'old source' };
        const p = I.planProtection(empty({ protectedPaths: [old], models: [{ id: 1, script_path: 'person/model' }] }), { uploads });
        assert.deepEqual(p.entries, [old]); assert.deepEqual(p.toInsert, []); assert.equal(p.requiresDecision, false);
        const conflict = I.planProtection(empty({ protectedPaths: [{ ...old, kind: 'file' }], models: [{ id: 1, script_path: 'person/model' }] }), { uploads }); assert.equal(conflict.requiresDecision, true); assert.equal(conflict.unclassified[0].kind, 'existing_kind_conflict');
    }));
    await check('companion: 孤立分支只软删、父配置不需要时不保留，线上字段不动', () => {
        const child = { id: 3, table_name: 'dwd_child_change_di', companion_of: 2, is_deleted: 0, status: 'ONLINE', online_rev: 7 };
        for (const parent of [null, { id: 2, table_name: 'dwd_parent_df', is_deleted: 1, dim_config: '{}' }]) {
            const d = empty({ models: parent ? [parent, child] : [child] }), before = JSON.stringify(d);
            const p = I.planCompanions(d, AT); assert.equal(p.updates.length, 1); assert.equal(p.updates[0].changes.is_deleted, 1); assert.equal(p.updates[0].changes.deleted_at, AT);
            assert(!Object.hasOwn(p.updates[0].changes, 'online_rev')); assert(!Object.hasOwn(p.updates[0].changes, 'status')); assert.equal(JSON.stringify(d), before);
            if (parent) assert.equal(p.updates[0].changes.delete_reason, '主表取消变更追踪');
        }
    });
    await check('companion: 已删原因取消、缺行只列清单不补建、历史父子状态不同保持', () => {
        const cfg = JSON.stringify({ dwdConfig: { changeTracking: { enabled: true, changeTableName: 'child' } } });
        const parent = { id: 700, table_name: 'dwd_parent_df', status: 'DEVELOPING', is_deleted: 0, dim_config: cfg }, child = { id: 701, table_name: 'child', status: 'ONLINE', companion_of: 700, is_deleted: 0, online_rev: null };
        assert.deepEqual(I.planCompanions(empty({ models: [parent, child] }), AT), { updates: [], missing: [], supplemental: [] });
        const missing = I.planCompanions(empty({ models: [parent] }), AT); assert.equal(missing.updates.length, 0); assert.deepEqual(missing.missing, [{ model_id: 700, branch: 'MISSING_COMPANION', expected_name: 'child' }]);
        const cancelled = I.planCompanions(empty({ models: [{ ...parent, dim_config: '{}' }, { ...child, is_deleted: 1, delete_reason: '主表被删除' }] }), AT);
        assert.deepEqual(cancelled.updates[0].changes, { delete_reason: '主表取消变更追踪' });
        const held = I.planCompanions(empty({ models: [parent, { ...child, is_deleted: 1, delete_reason: '主表被删除' }] }), AT); assert.equal(held.updates.length, 0); assert.equal(held.supplemental[0].branch, 'HELD_CHILD_ACTIVE_PARENT');
    });
}
async function reconciliationFixture(fn, { inflight = false, orphan = false, retainedSnapshot = false, skipInitialCheck = false, exceptionSnapshot = true, exceptionAttachment = true, exceptionModel = 999 } = {}) {
    await folders(async roots => {
        roots.mkdir('person/model'); roots.mkdir('person/task'); roots.mkdir('person/exception');
        fs.writeFileSync(path.join(roots.uploads, 'person/model/one.sql'), 'SELECT 2');
        const u = await openUnitDb();
        try {
            await u.run('ALTER TABLE data_models ADD COLUMN script_path TEXT');
            await createLegacyTaskPool(u.run);
            await u.run('CREATE TABLE task_attachments (id INTEGER PRIMARY KEY, task_id INTEGER, attachment_type TEXT, file_name TEXT, original_name TEXT)');
            await initAccessSchema(u.run);
            await u.insertModel({ id: 1, layer: 'ODS', table_name: 'ods_synthetic_df', dim_config: null, script_path: 'person/model', config_mode: 'standard', config_rev: 4 });
            await u.run("INSERT INTO model_test_records (id, model_id, config_rev, overall_result, invalidated, test_time) VALUES (29,1,4,'pass',0,?)", [AT]);
            const snap = JSON.stringify({ scripts: { ddl: 'SELECT snapshot' }, config_mode: 'custom' });
            await u.run('INSERT INTO task_pool (id, linked_model_id, status, title, owner, review_time, reviewer_name, script_snapshot, created_at) VALUES (10,1,?,?,?,?,?,?,?)', [inflight ? 'DONE' : 'ARCHIVED', '合成任务', 'person', AT, 'reviewer', inflight && !retainedSnapshot ? null : snap, AT]);
            await u.run('INSERT INTO task_pool (id, linked_model_id, status, title, script_snapshot, review_time) VALUES (20,?,?,?,?,?)', [exceptionModel, 'ARCHIVED', '合成例外', exceptionSnapshot ? snap : null, AT]);
            await u.run("INSERT INTO task_attachments VALUES (11,10,'sql_script','person/task/a.sql','a.sql')");
            if (exceptionAttachment) await u.run("INSERT INTO task_attachments VALUES (12,20,'sql_script','person/exception/b.sql','b.sql')");
            if (orphan) {
                await u.insertModel({ id: 2, table_name: 'dwd_deleted_df', is_deleted: 1, dim_config: { dwdConfig: { changeTracking: { enabled: true, changeTableName: 'dwd_orphan_change_di' } } } });
                await u.insertModel({ id: 3, table_name: 'dwd_orphan_change_di', companion_of: 2, config_mode: 'companion', status: 'ONLINE', online_rev: 7 });
            }
            const before = await T.readRetirementData(u.all), companionPlan = I.planCompanions(before, AT);
            const taskPlan = T.planTasks(before), generator = { generateScripts() { return { generator: 'synthetic:1', scripts: [{ name: 'one.sql', content: 'SELECT 1' }] }; } }, now = new Date('2026-01-01T00:00:00Z');
            const packagePlans = P.planModelPackages(before, { roots, generator, now }), inventory = I.planProtection(before, roots);
            assert.equal(inventory.requiresDecision, false);
            const putPackage = async p => {
                const row = { ...p, config_snapshot: C.stableJson(p.config_snapshot), scripts: C.stableJson(p.scripts) };
                const keys = Object.keys(row), values = keys.map(k => row[k]);
                return (await u.run(`INSERT INTO model_versions (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, values)).lastID;
            };
            // 测试专用合法落库夹具，验证检查器正控；真实CLI写点/事务/回滚的验证属于C2b2。
            for (const t of taskPlan.tasks) {
                const packageId = t.package ? await putPackage({ ...t.package, model_id: t.model_id }) : null;
                await u.run('INSERT INTO model_change_logs (model_id,model_name,action,change_type,after_value,operator_id,operator_name,created_at) VALUES (?,?,?,?,?,?,?,?)', [t.model_id, t.model_name, t.action, t.change_type, JSON.stringify({ ...t.after, package_id: packageId }), t.operator_id, t.operator_name, t.created_at]);
            }
            for (const p of packagePlans) {
                if (p.legacy) await putPackage(p.legacy);
                if (p.current) { const id = await putPackage(p.current); await u.run('UPDATE data_models SET current_package_id=?,status=? WHERE id=?', [id, p.expected_status, p.model_id]); }
            }
            for (const p of companionPlan.updates) { const keys = Object.keys(p.changes); await u.run(`UPDATE data_models SET ${keys.map(k => k + '=?').join(',')} WHERE id=?`, [...keys.map(k => p.changes[k]), p.model_id]); }
            for (const id of taskPlan.inflightModelIds) await u.run('UPDATE model_test_records SET invalidated=1 WHERE model_id=?', [id]);
            const changedModels = new Set(packagePlans.filter(p => p.current).map(p => Number(p.model_id)).concat(companionPlan.updates.map(p => Number(p.model_id))));
            for (const id of changedModels) {
                const actual = await u.get('SELECT * FROM data_models WHERE id=?', [id]), original = before.models.find(m => Number(m.id) === id), plan = packagePlans.find(p => Number(p.model_id) === id);
                const legacy = await u.get("SELECT id FROM model_versions WHERE model_id=? AND origin='migration_legacy_files'", [id]);
                await u.run('INSERT INTO model_change_logs (model_id,action,change_type,before_value,after_value,created_at) VALUES (?,?,?,?,?,?)', [id, 'STATUS_CHANGE', 'migration', JSON.stringify(original), JSON.stringify({ model: actual, branch: plan?.branch || 'ORPHAN_COMPANION', package_id: actual.current_package_id, legacy_package_id: legacy?.id ?? null }), AT]);
            }
            for (const p of inventory.toInsert) await u.run('INSERT INTO mc_protected_paths VALUES (?,?,?)', [p.rel_path, p.kind, p.source]);
            await u.run('INSERT INTO mc_migrations (name, detail) VALUES (?,?)', [P.MARKER, JSON.stringify({ protected_count: inventory.entries.length })]);
            const verify = async (patch = {}) => V.verifyRetirement({ before, after: await T.readRetirementData(u.all), taskPlan, packagePlans, inventory, companionPlan, roots, generator, now, ...patch });
            const result = skipInitialCheck ? null : await verify();
            await fn({ ...u, before, taskPlan, packagePlans, inventory, companionPlan, verify, result });
        } finally { await u.close(); }
    });
}
async function reconcileChecks() {
    await check('reconcile: SELECT重读合法夹具的14项集合/原文/下限/状态/历史检查', () => reconciliationFixture(async ({ result }) => { assert(result.checks.every(c => c.ok)); assert.deepEqual(result.mismatched_model_ids, [1]); assert.deepEqual(result.source_task_ids, [10, 20]); assert.deepEqual(result.source_attachment_ids, [11, 12]); }));
    await check('reconcile readonly: 任务四表/既有数据不能被迁移更改', () => reconciliationFixture(async ({ run, verify }) => { await run("UPDATE task_pool SET title='changed' WHERE id=10"); await assert.rejects(verify(), /任务四表不改动/); }));
    await check('reconcile task-set: 漏例外不能靠计划自证，真实源ID集合必须守恒', () => reconciliationFixture(async ({ verify, taskPlan }) => { await assert.rejects(verify({ taskPlan: { ...taskPlan, unlinked: [] } }), /任务ID集合/); }, { exceptionSnapshot: false, exceptionAttachment: false }));
    await check('reconcile attachments: 历史真实载荷漏附件不能靠round_fp声明过关', () => reconciliationFixture(async ({ all, run, verify }) => { const [h] = await all("SELECT * FROM model_change_logs WHERE change_type='legacy_task'"); const a = JSON.parse(h.after_value); a.attachments = []; await run('UPDATE model_change_logs SET after_value=? WHERE id=?', [JSON.stringify(a), h.id]); await assert.rejects(verify(), /附件ID集合/); }));
    await check('reconcile snapshot: 篡改正文并重算摘要仍须与源快照逐字节一致', () => reconciliationFixture(async ({ all, run, verify }) => { const [p] = await all("SELECT * FROM model_versions WHERE origin='legacy_task'"); const s = C.scriptRecords([{ name: 'DDL.sql', content: 'FORGED' }]); await run('UPDATE model_versions SET scripts=?, package_hash=? WHERE id=?', [C.stableJson(s), C.collectionHash(p.config_hash, s, 'raw'), p.id]); await assert.rejects(verify(), /旧快照脚本原文字节/); }));
    // codex 93-A：任务归“写历史”还是“例外”不能由规划自证。规划把挂在有效模型上的任务错分进例外、库里也没写它的历史时，
    // 任务/附件/快照三组集合仍然自洽；对拍要按任务行与模型行自己判定分类。归档与在途带旧快照两种形态都核。
    for (const [label, options] of [['归档', {}], ['在途带旧快照', { inflight: true, retainedSnapshot: true }]]) await check('reconcile classification: 有效模型上的' + label + '任务被规划错分进例外且未写历史→判红', () => reconciliationFixture(async ({ run, verify, taskPlan }) => {
        await run("DELETE FROM model_change_logs WHERE change_type='legacy_task'"); await run("DELETE FROM model_versions WHERE origin='legacy_task'");
        const misplaced = { ...taskPlan, tasks: [], inflightSnapshots: [], unlinked: taskPlan.unlinked.concat({ kind: 'task', id: 10, branch: 'NO_MODEL', reason: 'model_deleted', attachment_ids: [11], has_snapshot: true }) };
        await assert.rejects(verify({ taskPlan: misplaced }), /例外任务集合与模型有效性一致/);
    }, options));
    await check('reconcile classification: 挂在已删模型上的任务按例外处理——合法夹具通过，模型行存在不等于模型有效', () => reconciliationFixture(async ({ result, taskPlan }) => {
        assert(result.checks.every(c => c.ok)); assert.deepEqual(taskPlan.unlinked.map(t => [t.id, t.reason]), [[20, 'model_deleted']]); assert.deepEqual(taskPlan.tasks.map(t => t.task_id), [10]);
    }, { orphan: true, exceptionModel: 2 }));
    // 方案§5第3、9条（Q40，用户2026-11-18裁定；原用例是“在途残留旧快照→集合不守恒判红”）。
    // 在途带旧快照现在是全集的第三项：仍按全集核，清单漏列/多列/指纹不符、或这类任务被建了包，都必须判红。
    await check('reconcile snapshot-set: 在途带旧快照是全集第三项——合法夹具通过；清单漏列/多列/指纹不符、被建包都判红', () => reconciliationFixture(async ({ run, verify, before, taskPlan, result }) => {
        assert(result.checks.every(c => c.ok)); assert.deepEqual(taskPlan.inflightSnapshots.map(t => t.id), [10]); assert.equal(taskPlan.tasks[0].package, null);
        const listed = taskPlan.inflightSnapshots[0];
        for (const list of [[], undefined, [listed, { ...listed, id: 20 }]]) await assert.rejects(verify({ taskPlan: { ...taskPlan, inflightSnapshots: list } }), /在途带旧快照清单/);
        await assert.rejects(verify({ taskPlan: { ...taskPlan, inflightSnapshots: [{ ...listed, snapshot_sha256: 'bad' }] } }), /在途带旧快照清单的指纹与所挂模型/);
        await assert.rejects(verify({ taskPlan: { ...taskPlan, inflightSnapshots: [{ ...listed, model_id: 2 }] } }), /在途带旧快照清单的指纹与所挂模型/);
        // codex 93-B：全集取自迁移前的任务表。例外任务 20 确实带快照，规划把它标成不带时三项并集少一个，必须在全集比较处判红。
        assert.deepEqual(taskPlan.unlinked.map(t => [t.id, t.has_snapshot]), [[20, true]]);
        await assert.rejects(verify({ taskPlan: { ...taskPlan, unlinked: taskPlan.unlinked.map(t => ({ ...t, has_snapshot: false })) } }), /有脚本快照任务集合/);
        const pkg = { ...T.snapshotPackage(before.tasks.find(t => t.id === 10)), config_rev: null, origin_ref: taskPlan.tasks[0].after.round, generator: null, generator_match: null, table_comment: null, accept_floor_record_id: 29, model_id: 1 };
        const row = { ...pkg, config_snapshot: C.stableJson(pkg.config_snapshot), scripts: C.stableJson(pkg.scripts) }, keys = Object.keys(row);
        await run(`INSERT INTO model_versions (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map(k => row[k]));
        await assert.rejects(verify(), /旧任务快照包数量/);
    }, { inflight: true, retainedSnapshot: true }));
    await check('reconcile coverage: 计划与落库一起漏目录，独立DB来源仍必须判红', () => reconciliationFixture(async ({ run, verify, inventory }) => { await run("DELETE FROM mc_protected_paths WHERE rel_path='person/model'"); const modified = { ...inventory, entries: inventory.entries.filter(p => p.rel_path !== 'person/model') }; await run('UPDATE mc_migrations SET detail=?', [JSON.stringify({ protected_count: modified.entries.length })]); await assert.rejects(verify({ inventory: modified }), /全部模型script_path覆盖/); }));
    await check('reconcile marker: protected_count必须与实际落库条数一致', () => reconciliationFixture(async ({ run, verify }) => { await run('UPDATE mc_migrations SET detail=?', [JSON.stringify({ protected_count: 999 })]); await assert.rejects(verify(), /标记protected_count/); }));
    await check('reconcile pointers: 历史原样包不能成为current/online', () => reconciliationFixture(async ({ run, all, verify }) => { const [p] = await all("SELECT id FROM model_versions WHERE origin='migration_legacy_files'"); await run('UPDATE data_models SET online_package_id=? WHERE id=1', [p.id]); await assert.rejects(verify(), /模型其它字段不改|只读历史包不能/); }));
    await check('reconcile floor: 不采信写入意图，下限真实置0必须判红', () => reconciliationFixture(async ({ run, verify }) => { await run('UPDATE model_versions SET accept_floor_record_id=0'); await assert.rejects(verify(), /全部迁移包验收下限/); }));
    await check('reconcile metadata: 当前包版本/生成器/来源不能因哈希有效而漏查', async () => {
        for (const [key, value] of [['config_rev', 5], ['generator', 'wrong'], ['origin_ref', '{}']]) await reconciliationFixture(async ({ run, verify }) => {
            await run(`UPDATE model_versions SET ${key}=? WHERE id=(SELECT current_package_id FROM data_models WHERE id=1)`, [value]);
            await assert.rejects(verify(), /当前包迁移元数据/);
        });
    });
    await check('reconcile M5: 忽略实际失效写不能过关', () => reconciliationFixture(async ({ run, verify }) => { await run('UPDATE model_test_records SET invalidated=0'); await assert.rejects(verify(), /在途模型全部旧验收真实失效|M5全部验收失效/); }, { inflight: true }));
    await check('reconcile D26: 包数量计划也漏原样包，独立重生成仍判红', () => reconciliationFixture(async ({ run, verify, packagePlans }) => { await run("DELETE FROM model_versions WHERE origin='migration_legacy_files'"); await assert.rejects(verify({ packagePlans: packagePlans.map(p => ({ ...p, legacy: null })) }), /D26恰一原样包/); }));
    await check('reconcile companion: 实际漏软删孤立伴生必须判红', () => reconciliationFixture(async ({ run, verify }) => { await run('UPDATE data_models SET is_deleted=0 WHERE id=3'); await assert.rejects(verify(), /活跃孤立伴生|伴生历史修正真实落库/); }, { orphan: true }));
    await check('reconcile history: 漏模型迁移日志不能仅有包/指针就报告成功', () => reconciliationFixture(async ({ run, verify }) => { await run("DELETE FROM model_change_logs WHERE change_type='migration'"); await assert.rejects(verify(), /模型迁移历史数量/); }));
    await check('reconcile history: 集合相同但重复写一条迁移历史也必须判红', () => reconciliationFixture(async ({ run, verify }) => { await run("INSERT INTO model_change_logs (model_id,action,change_type,before_value,after_value,created_at) SELECT model_id,action,change_type,before_value,after_value,created_at FROM model_change_logs WHERE change_type='migration'"); await assert.rejects(verify(), /模型迁移历史数量/); }));
}
async function main() {
    await fx.ready();
    try { await inventoryChecks(); await reconcileChecks(); } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-migration-inventory PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) { /* 原错误优先 */ } process.exitCode = 1; });

#!/usr/bin/env node
'use strict';
// #121 C2。操作者先停服；独占事务只证明没有并发写，不能证明服务进程已停止。
// 普通副本默认 dry-run；业务库只在停服备份已核验时原地迁移。不启动平台、不连外部库、不修改脚本文件。
const fs = require('node:fs'), path = require('node:path'), sqlite = require('sqlite3');
const C = require('../routes/model-center/version-codec');
const T = require('../routes/model-center/migration-tasks');
const P = require('../routes/model-center/migration-packages');
const I = require('../routes/model-center/migration-inventory');
const V = require('../routes/model-center/migration-verify');
const S = require('../routes/model-center/migration-support');
const { initVersionSchema, MODEL_COLUMNS } = require('../routes/model-center/version-schema');
const { initAccessSchema } = require('../routes/model-center/access-schema');
const { initRollbackSchema } = require('../routes/model-center/rollback-schema');
const { writeModelChangeLog } = require('../routes/model-center/change-log');
const { createScriptGenerator } = require('../routes/model-center/script-generator');
const PROJECT = path.resolve(__dirname, '../..');
const LIVE_DB = path.resolve(__dirname, '../task_pool.db');
const CLI_STATE = { committed: false, inTransaction: false, phase: 'preflight', mode: null, alreadyApplied: false, started: false, terminal: false };
process.once('beforeExit', () => {
    if (CLI_STATE.started && !CLI_STATE.terminal) {
        console.error('MIGRATION_ERROR ' + JSON.stringify({ code: 'MC_MIGRATION_NO_TERMINAL', final: false, verified: false, phase: CLI_STATE.phase,
            committed: CLI_STATE.mode === 'dry-run' ? false : CLI_STATE.committed === true ? true : 'unknown', applied: null, already_applied: CLI_STATE.alreadyApplied }));
        process.exitCode = 3;
    }
});
const HELP = `#121 C2 offline migration
node wbs-server/scripts/migrate-retire-task-pool.js --db <private-copy.db> --uploads <read-only-root> --report <new.md> --manifest <new.json> [--archive <read-only-root>] [--dry-run|--apply] [--c0 <baseline.json>]
--dry-run (default): 指定库只读，在同目录进程私有copy内运行同一迁移并核对，指定库不变。
--apply: 操作者停服后独占执行；任何对拍失败回滚。标记与全部写入同事务。
--protected-export <new.json>: 可选，默认<manifest>.protected.json；三个输出必须为不存在的新文件。
--in-place --apply --backup <new.db>: 仅用于停服后的业务库原地升级；先用停服备份的普通复制件 dry-run，核验后再执行三件齐备的正式迁移。
输出含内部数据，只放私有备份/忽略目录。退出0且有效final/verified报告才算完成；pending不是成功。
退出1用于未提交/回滚的已处理失败；3用于未知、既有产物损坏或提交后报告/清理失败。
凡不能从有效终态/标记明确分类的一律按未知保持停写并核库；看committed/already_applied/verified，不按退出码恢复服务。`;
function args(argv) {
    const out = { mode: 'dry-run' }, names = { '--db': 'db', '--uploads': 'uploads', '--archive': 'archive', '--report': 'report', '--manifest': 'manifest', '--protected-export': 'protectedExport', '--backup': 'backup', '--c0': 'c0' };
    let mode = null;
    for (let n = 0; n < argv.length; n++) {
        const a = argv[n];
        if (a === '--help' || a === '-h') { out.help = true; continue; }
        if (a === '--dry-run' || a === '--apply') { if (mode) throw new S.PreflightError('执行模式不能重复'); mode = a; out.mode = a === '--apply' ? 'apply' : 'dry-run'; continue; }
        if (a === '--in-place') { out.inPlace = true; continue; }
        if (!names[a] || !argv[n + 1] || argv[n + 1].startsWith('--') || out[names[a]]) throw new S.PreflightError('参数不合法或重复');
        out[names[a]] = argv[++n];
    }
    return out;
}
const hashFile = file => C.sha256(fs.readFileSync(file));
async function connection(file, mode) {
    const db = await new Promise((resolve, reject) => { const d = new sqlite.Database(file, mode, e => e ? reject(e) : resolve(d)); });
    const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
    const get = async (sql, params = []) => (await all(sql, params))[0];
    const close = () => new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
    return { db, run, all, get, close };
}
async function schema(u) {
    const columns = await u.all('PRAGMA table_info(data_models)');
    for (const name of ['id', 'layer', 'table_name', 'config_rev', 'config_mode', 'status', 'dim_config', 'is_deleted', 'companion_of']) if (!columns.some(c => c.name === name)) throw new Error('源模型结构不完整');
    await new Promise((resolve, reject) => {
        let left = Object.keys(MODEL_COLUMNS).length + 1, error = null;
        initVersionSchema(u.db, e => { if (e && !/duplicate column name/i.test(e.message)) error = error || e; if (--left === 0) error ? reject(error) : resolve(); });
    });
    await initAccessSchema(u.run);
    await initRollbackSchema(u.run);
}
async function one(run, sql, params) { const result = await run(sql, params); if (result.changes !== 1) throw new Error('迁移写入行数不为1'); return result; }
async function insertPackage(u, pkg, modelId, at) {
    // mc-write: migration-insert-package
    const result = await one(u.run, `INSERT INTO model_versions
        (model_id, config_rev, config_mode, config_snapshot, config_hash, scripts, package_hash, generator,
         origin, origin_ref, generator_match, table_comment, normalizer_version, accept_floor_record_id, created_at, created_by_id, created_by_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [modelId, pkg.config_rev, pkg.config_mode, C.stableJson(pkg.config_snapshot), pkg.config_hash, C.stableJson(pkg.scripts), pkg.package_hash,
        pkg.generator ?? null, pkg.origin, pkg.origin_ref, pkg.generator_match ?? null, pkg.table_comment ?? null, pkg.normalizer_version, pkg.accept_floor_record_id, at, null, 'migration']);
    return result.lastID;
}
async function logTask(u, task, packageId) {
    // mc-write: migration-task-log
    await writeModelChangeLog(u.run, { modelId: task.model_id, modelName: task.model_name, action: 'LEGACY_TASK', changeType: 'legacy_task',
        beforeValue: null, afterValue: { ...task.after, package_id: packageId }, changeSummary: task.after.retired_unarchived ? '随流程退役关闭，未归档' : '旧任务归档记录迁移',
        operatorId: task.operator_id, operatorName: task.operator_name, createdAt: task.created_at });
}
async function logModel(u, before, actual, branch, legacyId, at) {
    // mc-write: migration-model-log
    await writeModelChangeLog(u.run, { modelId: actual.id, modelName: actual.table_name, action: 'STATUS_CHANGE', changeType: 'migration', beforeValue: before,
        afterValue: { model: actual, branch, package_id: actual.current_package_id, legacy_package_id: legacyId ?? null }, changeSummary: '单人建模数据迁移：' + branch,
        operatorId: null, operatorName: 'migration', createdAt: at });
}
function ledger(after, newIds, marker) {
    return { marker, versions: after.versions.filter(v => newIds.has(Number(v.id))).map(v => ({ id: v.id, model_id: v.model_id, origin: v.origin, config_hash: v.config_hash, package_hash: v.package_hash, origin_ref: v.origin_ref, floor: v.accept_floor_record_id, sha256: C.sha256(C.stableJson(v)) })),
        histories: after.histories.filter(h => h.change_type === 'legacy_task' || h.change_type === 'migration').map(h => ({ id: h.id, sha256: C.sha256(C.stableJson(h)) })), protected_paths: after.protectedPaths };
}
function checkLedger(data, detail) {
    if (!detail?.artifact_ledger || detail.protected_count !== data.protectedPaths.length) throw new Error('既有迁移标记/产物清单不完整');
    for (const item of detail.artifact_ledger.versions) {
        const row = data.versions.find(v => Number(v.id) === Number(item.id)); if (!row) throw new Error('既有迁移包缺失');
        if (!item.sha256 || C.sha256(C.stableJson(row)) !== item.sha256) throw new Error('既有迁移包整行被修改');
        V.verifyPackage(row);
        for (const [key, value] of Object.entries({ model_id: item.model_id, origin: item.origin, config_hash: item.config_hash, package_hash: item.package_hash, origin_ref: item.origin_ref, accept_floor_record_id: item.floor })) if (row[key] !== value) throw new Error('既有迁移包被修改');
    }
    for (const item of detail.artifact_ledger.histories) { const row = data.histories.find(h => Number(h.id) === Number(item.id)); if (!row || C.sha256(C.stableJson(row)) !== item.sha256) throw new Error('既有迁移历史缺失/被修改'); }
    for (const item of detail.artifact_ledger.protected_paths) if (!data.protectedPaths.some(p => p.rel_path === item.rel_path && p.kind === item.kind && p.source === item.source)) throw new Error('既有保护条目缺失/被修改');
    const historical = new Set(data.versions.filter(v => v.origin === 'legacy_task' || v.origin === 'migration_legacy_files').map(v => Number(v.id)));
    for (const m of data.models) if (historical.has(Number(m.current_package_id)) || historical.has(Number(m.online_package_id))) throw new Error('只读历史包被错误设为指针');
}
async function migrate(u, paths, c0, at, state) {
    await u.run('PRAGMA busy_timeout=5000');
    await u.run('PRAGMA locking_mode=EXCLUSIVE');
    await u.run('BEGIN EXCLUSIVE'); state.inTransaction = true;
    const initial = await T.readRetirementData(u.all), prior = initial.migrations.find(m => m.name === P.MARKER);
    if (prior) {
        state.alreadyApplied = true;
        const detail = JSON.parse(prior.detail); checkLedger(initial, detail);
        const report = { ...detail.report, already_applied: true, counts: { ...detail.report.counts, new_versions: 0, new_histories: 0, new_protected_paths: 0 } };
        report.reconciliation = { scope: 'marker_time_immutable_artifacts', checks: [{ name: 'existing_packages_and_histories', ok: true }, { name: 'protected_count_and_entries', ok: true }, { name: 'historical_pointer_invariant', ok: true }] };
        report.api_readability = await S.verifyApiReadability({ get: u.get, all: u.all, versions: initial.versions.filter(v => detail.artifact_ledger.versions.some(p => Number(p.id) === Number(v.id))) });
        state.phase = 'commit'; await u.run('COMMIT'); state.inTransaction = false; state.committed = true;
        return { report, protectedPaths: initial.protectedPaths };
    }
    await schema(u);
    const before = await T.readRetirementData(u.all), companion = I.planCompanions(before, at.local), changed = new Set();
    const effectiveModels = before.models.map(m => {
        const fix = companion.updates.find(p => Number(p.model_id) === Number(m.id));
        return { ...m, config_mode: T.normalMode(m.config_mode), status: m.status === 'REVIEWING' ? 'DEVELOPING' : m.status, ...(fix?.changes || {}) };
    });
    const effective = { ...before, models: effectiveModels }, tasks = T.planTasks(effective), inventory = I.planProtection(before, paths.roots);
    if (inventory.requiresDecision || inventory.unclassified.length) throw new Error('保护清单存在未裁定分类，必须停机');
    const generator = createScriptGenerator(), plans = P.planModelPackages(effective, { roots: paths.roots, generator, now: at.date });
    const baseKeys = ['config_mode', 'status', 'is_deleted', 'deleted_at', 'deleted_by', 'delete_reason'];
    for (const old of before.models) {
        const target = effectiveModels.find(m => Number(m.id) === Number(old.id));
        if (!baseKeys.some(k => (old[k] ?? null) !== (target[k] ?? null))) continue;
        // mc-write: migration-base-model
        await one(u.run, `UPDATE data_models SET config_mode=?, status=?, is_deleted=?, deleted_at=?, deleted_by=?, delete_reason=?
            WHERE id=? AND config_rev IS ? AND config_mode IS ? AND status IS ? AND is_deleted IS ? AND companion_of IS ?
              AND table_name IS ? AND layer IS ? AND dim_config IS ? AND ods_config IS ? AND source_system IS ? AND source_table IS ? AND update_cycle IS ? AND table_comment IS ?`,
        [...baseKeys.map(k => target[k] ?? null), old.id, old.config_rev, old.config_mode, old.status, old.is_deleted, old.companion_of,
            old.table_name, old.layer, old.dim_config, old.ods_config, old.source_system, old.source_table, old.update_cycle, old.table_comment]);
        changed.add(Number(old.id));
    }
    for (const task of tasks.tasks) {
        if (task.existing_history_id != null) continue;
        const packageId = task.package ? await insertPackage(u, task.package, task.model_id, at.local) : null;
        await logTask(u, task, packageId);
    }
    const packageIds = new Map();
    for (const plan of plans) {
        if (!plan.current) continue;
        const legacyId = plan.legacy ? await insertPackage(u, plan.legacy, plan.model_id, at.local) : null;
        const currentId = await insertPackage(u, plan.current, plan.model_id, at.local), old = await u.get('SELECT * FROM data_models WHERE id=?', [plan.model_id]);
        if (C.configOf(old).hash !== plan.current.config_hash) throw new Error('建包前模型配置漂移');
        // mc-write: migration-current-pointer
        await one(u.run, `UPDATE data_models SET current_package_id=?, status=?
            WHERE id=? AND current_package_id IS ? AND config_rev IS ? AND is_deleted IS ? AND companion_of IS ? AND config_mode IS ? AND status IS ?
              AND dim_config IS ? AND ods_config IS ? AND table_name IS ? AND layer IS ? AND source_system IS ? AND source_table IS ? AND update_cycle IS ? AND table_comment IS ?`,
        [currentId, plan.expected_status, old.id, old.current_package_id, old.config_rev, old.is_deleted, old.companion_of, old.config_mode, old.status,
            old.dim_config, old.ods_config, old.table_name, old.layer, old.source_system, old.source_table, old.update_cycle, old.table_comment]);
        packageIds.set(Number(old.id), { currentId, legacyId }); changed.add(Number(old.id));
    }
    for (const record of before.records) {
        if (!tasks.inflightModelIds.includes(Number(record.model_id)) || Number(record.invalidated) === 1) continue;
        // mc-write: migration-invalidate-record
        await one(u.run, 'UPDATE model_test_records SET invalidated=1 WHERE id=? AND invalidated IS ?', [record.id, record.invalidated]);
    }
    for (const p of inventory.toInsert) {
        // mc-write: migration-protected-path
        await one(u.run, 'INSERT INTO mc_protected_paths (rel_path, kind, source) VALUES (?, ?, ?)', [p.rel_path, p.kind, p.source]);
    }
    for (const m of before.models) if (m.status === 'ONLINE' && m.current_package_id == null && Number(m.is_deleted) !== 1 && (m.companion_of == null || m.companion_of === '')) changed.add(Number(m.id));
    for (const id of changed) {
        const old = before.models.find(m => Number(m.id) === id), actual = await u.get('SELECT * FROM data_models WHERE id=?', [id]), plan = plans.find(p => Number(p.model_id) === id);
        await logModel(u, old, actual, plan?.branch || companion.updates.find(p => Number(p.model_id) === id)?.branch || 'STATE_REPAIR', packageIds.get(id)?.legacyId, at.local);
    }
    let after = await T.readRetirementData(u.all);
    const oldVersionIds = new Set(before.versions.map(v => Number(v.id))), newVersions = after.versions.filter(v => !oldVersionIds.has(Number(v.id)));
    const models = plans.map(p => ({ id: p.model_id, table_name: p.model.table_name, layer: p.model.layer, before_status: before.models.find(m => Number(m.id) === Number(p.model_id)).status,
        after_status: after.models.find(m => Number(m.id) === Number(p.model_id)).status, config_mode: p.model.config_mode, branch: p.branch, m5: p.m5,
        current_package_id: packageIds.get(Number(p.model_id))?.currentId ?? p.model.current_package_id ?? null, legacy_package_id: packageIds.get(Number(p.model_id))?.legacyId ?? null,
        accept_floor_record_id: p.accept_floor_record_id, source: p.source ? { root: p.source.root, dir: p.source.dir, files_hash: p.source.files_hash, original_missing: p.source.original_missing } : null,
        category: S.differenceCategory(p), differences: p.differences || [], fallback: p.fallback, error: p.error,
        acceptance_before: p.before_acceptance, acceptance_after: p.after_acceptance }));
    const branches = {}; for (const p of plans) branches[p.branch] = (branches[p.branch] || 0) + 1;
    const report = { marker: P.MARKER, at: at.local, mode: 'pending', applied: false, already_applied: false, models,
        counts: { models: before.models.length, tasks: before.tasks.length, attachments: before.attachments.length, new_versions: newVersions.length, new_histories: after.histories.length - before.histories.length,
            new_protected_paths: inventory.toInsert.length, protected_count: after.protectedPaths.length, task_histories: tasks.tasks.length, legacy_task_packages: tasks.tasks.filter(t => t.package).length, branches },
        unlinked_tasks: tasks.unlinked, inflight_snapshot_tasks: tasks.inflightSnapshots, companion, special_directories: inventory.specialDirectories, warnings: tasks.warnings,
        c0_diff: S.c0Differences(plans, inventory, c0) };
    const detail = { protected_count: after.protectedPaths.length, migration_watermark: after.versions.reduce((max, p) => Math.max(max, Number(p.id)), 0),
        artifact_ledger: ledger(after, new Set(newVersions.map(v => Number(v.id))), P.MARKER), report };
    // mc-write: migration-marker
    await one(u.run, 'INSERT INTO mc_migrations (name, applied_at, detail) VALUES (?, ?, ?)', [P.MARKER, at.local, C.stableJson(detail)]);
    after = await T.readRetirementData(u.all);
    report.reconciliation = V.verifyRetirement({ before, after, taskPlan: tasks, packagePlans: plans, inventory, companionPlan: companion, roots: paths.roots, generator, now: at.date });
    report.api_readability = await S.verifyApiReadability({ get: u.get, all: u.all, versions: newVersions });
    state.phase = 'commit'; await u.run('COMMIT'); state.inTransaction = false; state.committed = true;
    return { report, protectedPaths: after.protectedPaths };
}
async function main() {
    const options = args(process.argv.slice(2)); if (options.help) { console.log(HELP); return; }
    const paths = S.validatePaths(options, [LIVE_DB, path.join(S.mainWorkspace(PROJECT), 'wbs-server/task_pool.db')]);
    const outputs = []; let u, scratch = null; const state = CLI_STATE; state.phase = 'prepare'; state.mode = options.mode; state.started = true;
    const date = new Date(), at = { date, local: date.toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai', hour12: false }).replace('T', ' ') };
    const initialHash = hashFile(paths.db);
    try {
        for (const file of [paths.report, paths.manifest, paths.protectedExport]) { const output = S.reserve(file); outputs.push(output); S.writeReserved(output, { phase: 'pending', final: false, mode: options.mode, committed: 'unknown', applied: null }); }
        const c0 = options.c0 ? JSON.parse(fs.readFileSync(path.resolve(options.c0), 'utf8')) : null;
        if (options.mode === 'dry-run' || paths.backup) {
            const source = await connection(paths.db, sqlite.OPEN_READONLY);
            try {
                if (paths.backup) await source.run('VACUUM INTO ?', [paths.backup]);
                if (options.mode === 'dry-run') { scratch = fs.mkdtempSync(path.join(path.dirname(paths.db), 'mc-migration-dry-')); await source.run('VACUUM INTO ?', [path.join(scratch, 'copy.db')]); }
            } finally { await source.close(); }
        }
        u = await connection(scratch ? path.join(scratch, 'copy.db') : paths.db, sqlite.OPEN_READWRITE);
        state.phase = 'transaction';
        const result = await migrate(u, paths, c0, at, state);
        await u.close(); u = null;
        if (options.mode === 'dry-run' && hashFile(paths.db) !== initialHash) throw new Error('指定库在干跑期间发生变化');
        state.phase = 'report';
        // 清单键在这里统一补齐一次，清单文件、entries 与 Markdown 共用。早于 Q40 的标记没有这个键：当时只要有这类任务迁移就回滚，所以空清单是事实。
        const report = { ...result.report, inflight_snapshot_tasks: result.report.inflight_snapshot_tasks || [], final: true, verified: true, mode: options.mode, applied: options.mode === 'apply', committed: options.mode === 'apply', verified_on_private_copy: options.mode === 'dry-run' };
        const manifest = { marker: P.MARKER, final: true, verified: true, mode: report.mode, applied: report.applied, committed: report.committed, already_applied: report.already_applied, counts: report.counts,
            entries: report.models.map(m => ({ kind: 'model', id: m.id, branch: m.branch, reason: m.error || (m.fallback ? 'generator_fallback' : null) })).concat(report.unlinked_tasks, report.inflight_snapshot_tasks),
            // exceptions 只收“没有写历史”的任务（§5第4条）；在途带旧快照的任务写了历史，单列一个键（§5第3条，Q40）。
            invalid_package_models: report.models.filter(m => m.branch === 'M4').map(m => m.id), exceptions: report.unlinked_tasks, inflight_snapshot_tasks: report.inflight_snapshot_tasks, report };
        S.writeReserved(outputs[0], S.renderReport(report)); S.writeReserved(outputs[1], manifest); S.writeReserved(outputs[2], result.protectedPaths);
        console.log('MIGRATION_RESULT ' + JSON.stringify({ mode: report.mode, applied: report.applied, committed: report.committed, already_applied: report.already_applied, counts: report.counts,
            outputs: { report: paths.report, manifest: paths.manifest, protected_export: paths.protectedExport } }));
    } catch (error) {
        if (u && state.inTransaction) {
            try { await u.run('ROLLBACK'); state.inTransaction = false; if (state.phase !== 'commit') state.committed = false; else state.committed = 'unknown'; }
            catch (_) { state.committed = 'unknown'; }
        }
        const safeMessage = /^(迁移|保护清单|源模型|既有|建包|只读历史|报告|版本API|原样包|指定库)/.test(error.message || '') ? error.message : error.code || error.name;
        const outcome = { code: error.code || 'MC_MIGRATION_FAILED', final: true, verified: false, error_class: error.name, message: safeMessage, phase: state.phase, already_applied: state.alreadyApplied,
            committed: options.mode === 'dry-run' ? false : state.committed, applied: state.alreadyApplied || (options.mode === 'apply' && state.committed === 'unknown') ? null : options.mode === 'apply' && state.committed === true, private_copy_only: options.mode === 'dry-run' };
        for (const output of outputs) { try { S.writeReserved(output, outcome); } catch (_) { /* 报告失败以结构化stderr/核库为准，不推断回滚 */ } }
        console.error('MIGRATION_ERROR ' + JSON.stringify(outcome)); process.exitCode = state.alreadyApplied || state.committed === 'unknown' || (state.committed === true && options.mode === 'apply') ? 3 : 1;
    } finally {
        state.phase = 'cleanup';
        if (u) await u.close();
        for (const output of outputs) fs.closeSync(output.fd);
        if (scratch) { if (path.dirname(scratch) !== path.dirname(paths.db) || !path.basename(scratch).startsWith('mc-migration-dry-')) throw new Error('临时copy清理边界不符'); S.removePrivate(scratch); }
    }
}
main().then(() => { CLI_STATE.terminal = true; }).catch(error => {
    CLI_STATE.terminal = true;
    const committed = CLI_STATE.mode === 'dry-run' ? false : CLI_STATE.committed;
    // 预检拒绝的原因是固定文案，原样给操作者；系统错误和未预期异常只给错误码，不输出原始文本（外审 92 L-1）。
    const message = error instanceof S.PreflightError ? error.message : null;
    console.error('MIGRATION_ERROR ' + JSON.stringify({ code: error.code || 'MC_MIGRATION_PREFLIGHT', final: true, verified: false, error_class: error.name, message, phase: CLI_STATE.phase, committed, already_applied: CLI_STATE.alreadyApplied,
        applied: CLI_STATE.alreadyApplied || committed === 'unknown' ? null : CLI_STATE.mode === 'apply' && committed === true }));
    process.exitCode = CLI_STATE.alreadyApplied || committed === 'unknown' || committed === true ? 3 : 1;
});

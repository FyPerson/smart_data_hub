'use strict';
// #121 C10。合成 SQLite、文件树和回执仅在本进程的私有临时目录创建；不使用已有备份或业务库。
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sqlite = require('sqlite3');
const { spawnSync } = require('node:child_process');
const Module = require('node:module');
const operatorPath = require.resolve('./inspect-mc-retirement-backup');
const auditKey = './lib/mc-backup-model-audit';
const mutants = {
    'ignore-wal': ['operator', 'if (!entry) continue;', 'if (!entry || suffix) continue;', '真实页面扫描含 WAL'],
    'rank-by-count': ['audit', "max_utf8_bytes: maxima(data, 'utf8_bytes')", "max_utf8_bytes: maxima(data, 'records')", '三种最大值独立取数'],
    'trust-old-task-id': ['audit', '!row.attachment_ids.length && !t.file_path', '!t.file_path', '旧快照例外只按真实归属'],
    'accept-any-derived': ['audit', 'object(entry) && page.stepDerived.isCanonical(entry)', 'object(entry)', 'Q124/Q128/APPLY'],
    'omit-single-files': ['audit', "if (t.file_path != null && t.file_path !== '')", 'if (false)', '旧单文件可原地保留'],
    'approve-unknown-ads': ['audit', "['OPEN', 'CLAIMED', 'ON_HOLD', 'TRANSFERRING', 'DONE'].includes(t.status)", 'true', '同名伴生、名单外空壳'],
    'trust-old-model-id': ['audit', '!Array.isArray(cfg.sourceTables) || cfg.sourceTables.length ||', '!Array.isArray(cfg.sourceTables) ||', '同一旧 ID 带新配置'],
    'size-only': ['operator', "JSON.stringify(['file', rel, entry.bytes, entry.sha256])", "JSON.stringify(['file', rel, entry.bytes])", '上传和归档按内容'],
    'receipt-from-other-batch': ['operator', 'doc.batch !== batch || ', '', '缺失归档、空归档'],
    'allow-hardlink': ['operator', '!stat.isFile() || stat.nlink !== 1', '!stat.isFile()', '工作树外/母本']
};
// 每个变异只编译到子进程内存，模块路径仍指向原有依赖；磁盘上的工具和夹具不变。
function compile(file, change, replacementAudit) {
    let source = fs.readFileSync(file, 'utf8');
    if (change) {
        const [, from, to] = change;
        assert.equal(source.split(from).length, 2, '变异锚点须唯一');
        source = source.replace(from, () => to);
    }
    const copy = new Module(file, module);
    copy.filename = file;
    copy.paths = module.paths;
    if (replacementAudit) {
        const originalRequire = copy.require.bind(copy);
        copy.require = key => key === auditKey ? replacementAudit : originalRequire(key);
    }
    copy._compile(source, file);
    return copy.exports;
}
function underTest() {
    const arg = process.argv[2];
    if (!arg || arg === '--self-test') return require(operatorPath);
    assert(arg.startsWith('--mutation=') && Object.hasOwn(mutants, arg.slice(11)), '未知测试参数');
    const change = mutants[arg.slice(11)];
    if (change[0] === 'operator') return compile(operatorPath, change);
    return compile(operatorPath, null, compile(require.resolve(auditKey), change));
}
const { DATABASE, RECEIPT, inspect, fingerprintSource, codeIdentity } = underTest();

let passed = 0;
async function check(name, fn) {
    try { await fn(); } catch (err) { console.error('FAIL ' + name); throw err; }
    console.log('PASS ' + name);
    passed++;
}
const base = () => ({
    dwdConfig: { primaryKeys: ['id'] }, sourceTables: [{ name: 'ods_fixture', alias: 's', isPrimary: true }],
    selectedFields: [{ srcField: 'id', targetField: 'id' }], derivedFields: []
});
const shell = () => ({ sourceTables: [], selectedFields: [], derivedFields: [], dwdConfig: { primaryKeys: [] } });
async function main() {
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-c10-audit-test-'));
    const work = path.join(temp, 'work'), batch = path.join(work, 'synthetic'), source = path.join(batch, 'source');
    const dbFile = path.join(source, DATABASE), report = path.join(batch, 'preflight.json');
    const uploads = path.join(source, 'uploads'), archive = path.join(source, 'archive'), receipt = path.join(source, RECEIPT);
    const opts = { source, report };
    const writeReceipt = (b = 'synthetic') => fs.writeFileSync(receipt, JSON.stringify({ archive_absent: true, batch: b, confirmed_by: 'fixture', confirmed_at: '2026-12-01T12:00:00Z' }));
    const inspectNew = async (options = opts) => {
        const result = await inspect(options, work);
        assert.deepEqual(JSON.parse(fs.readFileSync(report, 'utf8')), result);
        fs.unlinkSync(report);
        return result;
    };
    let db;
    try {
        fs.mkdirSync(path.join(uploads, 'collab'), { recursive: true });
        fs.mkdirSync(archive);
        db = await new Promise((res, rej) => { const h = new sqlite.Database(dbFile, e => e ? rej(e) : res(h)); });
        const run = (sql, params = []) => new Promise((res, rej) => db.run(sql, params, e => e ? rej(e) : res()));
        const addModel = (id, layer, mode, config, deleted = 0, parent = null, name = 'm' + id + '_df') =>
            run('INSERT INTO data_models(id,table_name,layer,config_mode,dim_config,companion_of,config_rev,is_deleted,script_path) VALUES(?,?,?,?,?,?,1,?,NULL)', [id, name, layer, mode, JSON.stringify(config), parent, deleted]);
        await run('PRAGMA journal_mode=WAL');
        await run('PRAGMA wal_autocheckpoint=0');
        await run("CREATE TABLE data_models(id INTEGER PRIMARY KEY,table_name TEXT,layer TEXT,config_mode TEXT,dim_config TEXT,companion_of INTEGER,config_rev INTEGER,is_deleted INTEGER,script_path TEXT,status TEXT DEFAULT 'CREATED')");
        await run('CREATE TABLE model_test_records(id INTEGER PRIMARY KEY,model_id TEXT,detail_json TEXT,invalidated INTEGER DEFAULT 0)');
        await run('CREATE TABLE task_pool(id INTEGER PRIMARY KEY,linked_model_id TEXT,status TEXT,file_path TEXT,script_snapshot TEXT)');
        await run('CREATE TABLE task_attachments(id INTEGER PRIMARY KEY,task_id TEXT,file_name TEXT)');
        await run('PRAGMA wal_checkpoint(TRUNCATE)'); // 文件里有完整表结构，以下提交特意只在 WAL。
        await addModel(1, 'DWD', 'standard', base());
        await addModel(2, 'DWD', 'custom', null);
        await addModel(3, 'DIM', 'standard', null, 0, 1);
        await addModel(4, 'ODS', 'standard', null);
        await addModel(59, 'DWD', 'standard', shell());
        await addModel(72, 'ODS', 'standard', null, 1);
        await run("INSERT INTO task_pool VALUES(92,'0072','ARCHIVED',NULL,'private snapshot body')");
        for (const [i, id, value] of [[1, 1, ''], [2, 1, '\0'], [3, 1, null], [4, 2, 'abcdefg'], [5, 3, '😀😀'], [6, 4, 'abcdefg']])
            await run('INSERT INTO model_test_records(id,model_id,detail_json) VALUES(?,?,?)', [i, id, value]);
        const first = fingerprintSource(source, null, work);
        let baseline;
        await check('真实页面扫描含 WAL 提交页，按原因排除其余四行，空壳须同时满足结构和错误集合', async () => {
            assert(first.source.database[DATABASE + '-wal'].bytes > 0);
            baseline = await inspectNew();
            assert.equal(baseline.status, 'PASS');
            assert.equal(baseline.complete, true);
            assert.deepEqual(baseline.code, codeIdentity());
            assert.match(baseline.code.head, /^[0-9a-f]{40}$/);
            assert.match(baseline.code.sources_sha256, /^[0-9a-f]{64}$/);
            assert.equal(baseline.source_tree_sha256, first.source_tree_sha256);
            assert.deepEqual(baseline.models.scanned.map(m => m.id), [1, 59]);
            assert.deepEqual(baseline.models.excluded.map(m => m.reason), ['other_mode', 'companion', 'other_layer', 'deleted']);
            assert.equal(baseline.models.scanned[0].errors, 0);
            assert.equal(baseline.models.scanned[1].errors, 2);
            assert(baseline.models.scanned[1].known_shell);
            assert.deepEqual(fingerprintSource(source, null, work), first);
        });
        await check('三种最大值独立取数、保留并列，非 BMP 和 NUL 分别计字符及 UTF-8 字节', () => {
            const m = baseline.page_state.page_state;
            assert.deepEqual(m.max_records, { value: 3, model_ids: [1] });
            assert.deepEqual(m.max_characters, { value: 7, model_ids: [2, 4] });
            assert.deepEqual(m.max_utf8_bytes, { value: 8, model_ids: [3] });
            assert.equal(baseline.page_state.by_model.find(x => x.model_id === 1).characters, 1);
            assert.equal(baseline.page_state.by_model.find(x => x.model_id === 3).characters, 2);
        });
        await check('旧快照例外只按真实归属、状态、快照和附件复核；新增例外逐项裁定', async () => {
            assert.equal(baseline.tasks.exceptions[0].matches_20261030, true);
            await run("INSERT INTO task_pool VALUES(123,999,'ARCHIVED',NULL,NULL)");
            await run("INSERT INTO task_attachments VALUES(77,'0092','fixture/a.sql')");
            const out = await inspectNew();
            assert.equal(out.status, 'REVIEW_REQUIRED');
            assert.deepEqual(out.findings.map(x => [x.key, x.approval]), [['task:92:model_deleted', 'retain_without_model_history'], ['task:123:model_missing', 'retain_without_model_history']]);
            assert.deepEqual(out.tasks.exceptions[0].attachment_ids, [77]);
            assert.equal(out.tasks.exceptions[0].matches_20261030, false);
            assert(!JSON.stringify(out).includes('private snapshot body'));
        });
        await check('Q124/Q128/APPLY 逐字段定位；APPLY 单词边界、重复别名与未启用的内容有对照', async () => {
            const cfg = base();
            cfg.selectedFields.push({ srcField: 'one', targetField: 'Mixed' }, { srcField: 'two', targetField: '中文' }, { srcField: 'three', targetField: 'SELECT' });
            cfg.derivedFields.push({ name: 'norm', exprType: 'RAW', exprConfig: { expression: '1' } }, { name: 'old', source: 's.id' });
            cfg.sourceTables.push({ name: 'right', alias: 'a' }, { name: 'right2', alias: 's' }, { name: 'right3', alias: 'ab' });
            cfg.advancedSql = { types: ['APPLY'], applyContent: 'outer apply (select 1) as a' };
            cfg.dwdConfig.filterCondition = 'SYNTHETIC_PRIVATE_FILTER';
            await addModel(9, 'DWD', 'config', cfg);
            const out = await inspectNew(), m = out.models.scanned.find(x => x.id === 9);
            assert.deepEqual(m.noncanonical_derived, [{ index: 1, name: 'old' }]);
            assert.deepEqual(m.field_names.map(f => [f.name, f.flags]), [['Mixed', ['uppercase']], ['中文', ['han']], ['SELECT', ['uppercase', 'reserved']]]);
            assert.deepEqual(m.apply_alias_candidates, [{ index: 1, alias: 'a' }]);
            assert(!JSON.stringify(out).includes('SYNTHETIC_PRIVATE_FILTER'));
            cfg.advancedSql.types = [];
            await run('UPDATE data_models SET dim_config=? WHERE id=9', [JSON.stringify(cfg)]);
            const later = await inspectNew();
            assert.deepEqual(later.models.scanned.find(x => x.id === 9).apply_alias_candidates, []);
        });
        await check('旧单文件可原地保留、ADS 在途可按未归档留痕，须分别逐项裁定且预测精确', async () => {
            await addModel(13, 'ADS', 'custom', null);
            await run("INSERT INTO task_pool VALUES(124,'0013','DONE',NULL,'old snapshot retained')");
            await run("INSERT INTO model_test_records VALUES(20,'0013','private record',0)");
            await run("INSERT INTO model_test_records VALUES(21,'13',NULL,1)");
            await run("INSERT INTO task_pool VALUES(125,4,'ARCHIVED','fixture/single.sql',NULL)");
            fs.mkdirSync(path.join(uploads, 'fixture'));
            fs.writeFileSync(path.join(uploads, 'fixture', 'single.sql'), 'test-one');
            const out = await inspectNew();
            assert.equal(out.status, 'REVIEW_REQUIRED');
            assert.deepEqual(out.blockers, []);
            const ads = out.findings.find(x => x.key === 'task:124:ads_inflight');
            assert.equal(ads.approval, 'retire_ads_task_unarchived');
            assert.deepEqual(ads.effects, { model_status_before: 'CREATED', model_status_after: 'DEVELOPING', package_branch: 'M3',
                current_package_origin: 'migration_empty', invalidate_record_ids: [20], retired_unarchived: true, creates_task_package: false,
                moves_files: false, task_status_after: 'DONE', retains_snapshot: true });
            const file = out.findings.find(x => x.key === 'task:125:legacy_file');
            assert.equal(file.approval, 'retain_legacy_file_in_place');
            assert.deepEqual(file.copies.map(x => [x.root, x.bytes]), [['uploads', 8]]);
            assert.equal(file.copies[0].sha256.length, 64);
        });
        await check('同名伴生、名单外空壳、损坏配置、未知 ADS 状态、缺件或两根异内容须阻断', async () => {
            const cfg = base();
            cfg.dwdConfig.changeTracking = { enabled: true };
            await addModel(10, 'DWD', 'standard', cfg, 0, null, 'same_name');
            await addModel(11, 'DIM', 'standard', {});
            await addModel(12, 'DWD', 'standard', null);
            await run("UPDATE data_models SET dim_config='{' WHERE id=12");
            await run("UPDATE task_pool SET status='UNRECOGNIZED' WHERE id=124");
            await run("INSERT INTO task_pool VALUES(126,4,'DONE','fixture/missing.sql',NULL)");
            await run("INSERT INTO task_attachments VALUES(80,'299','fixture/absent.sql')");
            fs.mkdirSync(path.join(archive, 'fixture'));
            fs.writeFileSync(path.join(archive, 'fixture', 'single.sql'), 'different');
            const out = await inspectNew();
            assert.equal(out.status, 'BLOCKED');
            assert.deepEqual(out.same_name_companions, [{ model_id: 10, name: 'same_name', non_df: true }]);
            const keys = out.blockers.map(x => x.key);
            for (const key of ['model:10:same_companion', 'model:11:save_check', 'model:12:save_check', 'task:124:ads_inflight', 'task:125:legacy_file', 'task:126:legacy_file', 'attachment:80:task_missing'])
                assert(keys.includes(key), key);
            assert.deepEqual(out.tasks.ads_inflight.map(x => x.task_id), [124]);
            assert.deepEqual(out.tasks.legacy_single_files.map(x => x.task_id), [125, 126]);
            assert.deepEqual(out.tasks.legacy_single_files[0].copies.map(x => [x.root, x.bytes]), [['uploads', 8], ['archive', 9]]);
            assert.equal(out.tasks.legacy_single_files[0].copies[0].sha256.length, 64);
        });
        await check('同一旧 ID 带新配置且仍恰有同类两错时，不得仅凭编号豁免', async () => {
            const changed = shell();
            changed.sourceTables.push({ name: 'new_main', alias: 'p', isPrimary: true });
            await run('UPDATE data_models SET dim_config=? WHERE id=59', [JSON.stringify(changed)]);
            const out = await inspectNew(), row = out.models.scanned.find(x => x.id === 59);
            assert.equal(row.errors, 2);
            assert.equal(row.known_shell, false);
            assert(out.blockers.some(b => b.key === 'model:59:save_check'));
        });
        await check('上传和归档按内容/空目录参与指纹，未知上传根必须停', async () => {
            const before = fingerprintSource(source, null, work);
            const f = path.join(uploads, 'collab', 'probe');
            fs.writeFileSync(f, 'aa');
            const a = fingerprintSource(source, null, work);
            fs.writeFileSync(f, 'bb');
            const b = fingerprintSource(source, null, work);
            assert.notEqual(a.source_tree_sha256, b.source_tree_sha256);
            assert.equal(a.source_db_sha256, b.source_db_sha256);
            assert.notEqual(before.source.uploads.sha256, b.source.uploads.sha256);
            fs.mkdirSync(path.join(archive, 'empty'));
            assert.notEqual(b.source_tree_sha256, fingerprintSource(source, null, work).source_tree_sha256);
            fs.mkdirSync(path.join(uploads, 'strange'));
            const out = await inspectNew();
            assert(out.blockers.some(item => item.key.startsWith('uploads:unknown_owner_root:')));
        });
        await check('缺失归档、空归档和明确同批回执三种状态分别判定', async () => {
            writeReceipt();
            assert.throws(() => fingerprintSource(source, receipt, work), /冲突/);
            fs.unlinkSync(receipt);
            fs.rmdirSync(path.join(archive, 'empty'));
            fs.unlinkSync(path.join(archive, 'fixture', 'single.sql'));
            fs.rmdirSync(path.join(archive, 'fixture'));
            fs.rmdirSync(archive);
            assert.throws(() => fingerprintSource(source, null, work), /回执/);
            writeReceipt('different');
            assert.throws(() => fingerprintSource(source, receipt, work), /不符/);
            writeReceipt();
            const id = fingerprintSource(source, receipt, work);
            assert.equal(id.source.archive, null);
            assert.equal(id.source.archive_absent_receipt.sha256.length, 64);
        });
        await check('工作树外/母本和互覆盖路径拒绝，已有报告不覆盖，硬链接/目录连接拒绝', async () => {
            assert.throws(() => fingerprintSource(source, receipt, path.join(temp, 'incoming')), /工作根/);
            await assert.rejects(inspect({ source, archiveAbsentReceipt: receipt, report: dbFile }, work), /报告须/);
            fs.writeFileSync(report, 'prior');
            await assert.rejects(inspect({ source, archiveAbsentReceipt: receipt, report }, work), /报告须/);
            assert.equal(fs.readFileSync(report, 'utf8'), 'prior');
            const hard = path.join(temp, 'linked');
            fs.linkSync(dbFile, hard);
            try { assert.throws(() => fingerprintSource(source, receipt, work), /私有复制件/); } finally { fs.unlinkSync(hard); }
            const link = path.join(uploads, 'pointer');
            fs.symlinkSync(batch, link, 'junction');
            try { assert.throws(() => fingerprintSource(source, receipt, work), /私有复制件/); } finally { fs.unlinkSync(link); }
        });
    } finally {
        try { if (db) await new Promise((res, rej) => db.close(e => e ? rej(e) : res())); }
        finally {
            function clean(folder) {
                for (const entry of fs.readdirSync(folder, { withFileTypes: true })) {
                    const file = path.join(folder, entry.name);
                    if (entry.isDirectory() && !entry.isSymbolicLink()) clean(file); else fs.unlinkSync(file);
                }
                fs.rmdirSync(folder);
            }
            clean(temp);
        }
    }
}
async function selfTest() {
    for (const [id, change] of Object.entries(mutants)) {
        const run = spawnSync(process.execPath, [__filename, '--mutation=' + id], { encoding: 'utf8', timeout: 30000, windowsHide: true });
        const fails = (run.stderr || '').split(/\r?\n/).filter(line => line.startsWith('FAIL '));
        assert(!run.error && run.status === 1 && fails.length === 1 && fails[0].startsWith('FAIL ' + change[3]), '变异未命中首条指定断言：' + id + ' ' + fails);
        console.log('PASS ' + id + ' → ' + fails[0]);
        passed++;
    }
}
const self = process.argv[2] === '--self-test';
(self ? selfTest() : main()).then(() => console.log('verify-mc-retirement-preflight' + (self ? ' --self-test' : '') + ' PASS=' + passed + ' FAIL=0')).catch(err => {
    console.error('verify-mc-retirement-preflight PASS=' + passed + ' FAIL=1\n' + err.stack);
    process.exitCode = 1;
});

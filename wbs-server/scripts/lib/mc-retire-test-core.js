'use strict';
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const sqlite = require('sqlite3');
const { openUnitDb } = require('./mc-save-test-core');
const testEnv = require('./test-env');
const { MODEL_COLUMNS } = require('../../routes/model-center/version-schema');
const { createScriptGenerator } = require('../../routes/model-center/script-generator');
const CLI = path.resolve(__dirname, '../migrate-retire-task-pool.js');
const AT = '2026-01-01 10:00:00';
let mutationPreload = null;
function configureCliPreload(file) { if (!path.isAbsolute(file) || !fs.statSync(file).isFile()) throw new Error('CLI变异预加载文件不合法'); mutationPreload = file; }
const sha = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
async function open(file) {
    const db = await new Promise((resolve, reject) => { const d = new sqlite.Database(file, sqlite.OPEN_READWRITE, e => e ? reject(e) : resolve(d)); });
    const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
    const get = async (sql, params = []) => (await all(sql, params))[0];
    const close = () => new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
    return { db, run, all, get, close };
}
async function createLegacyTaskPool(run) {
    // 离线迁移测试自行构造旧库，在线启动不再创建任务表。
    await run(`CREATE TABLE task_pool (
        id INTEGER PRIMARY KEY, linked_model_id INTEGER, status TEXT, title TEXT, owner TEXT,
        category TEXT, owner_id INTEGER, reviewer_id INTEGER, reviewer_name TEXT,
        review_time TEXT, review_note TEXT, review_checklist TEXT, script_snapshot TEXT,
        file_path TEXT, created_at TEXT, claimed_at TEXT, done_at TEXT, unclaim_at TEXT, reopen_at TEXT
    )`);
}
async function fixture({ legacySchema = true, retainedSnapshot = false, oneModel = false } = {}) {
    const dir = fs.mkdtempSync(path.join(testEnv.env().dataDir, 'retire-unit-')), dbFile = path.join(dir, 'source.db');
    const roots = { uploads: path.join(dir, 'uploads'), archive: path.join(dir, 'archive') };
    for (const p of Object.values(roots)) fs.mkdirSync(p);
    const write = (rel, name, content) => { const folder = path.join(roots.uploads, rel); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, name), content); };
    const u = await openUnitDb();
    try {
        await u.run('ALTER TABLE data_models ADD COLUMN script_path TEXT');
        await createLegacyTaskPool(u.run);
        await u.run('CREATE TABLE task_attachments (id INTEGER PRIMARY KEY, task_id INTEGER, attachment_type TEXT, file_name TEXT, original_name TEXT)');
        await u.run('CREATE TABLE task_operation_logs (id INTEGER PRIMARY KEY, task_id INTEGER, operation_type TEXT, created_at TEXT)');
        await u.run('CREATE TABLE task_transfers (id INTEGER PRIMARY KEY, task_id INTEGER, status TEXT, created_at TEXT, resolved_at TEXT)');
        const models = [
            { id: 1, config_mode: 'custom', script_path: 'person/custom' },
            { id: 2, layer: 'ODS', config_mode: 'standard', script_path: 'person/matched' },
            { id: 3, layer: 'ODS', config_mode: 'standard', script_path: 'person/d26' },
            { id: 4, layer: 'ODS', config_mode: 'standard' },
            { id: 5, layer: 'ODS', config_mode: 'standard', script_path: 'person/missing' },
            { id: 6, config_mode: 'custom' },
            { id: 7, layer: 'ODS', config_mode: 'standard', script_path: 'person/binary' },
            { id: 8, config_mode: 'standard', script_path: 'person/fallback' },
            { id: 9, layer: 'ODS', config_mode: 'standard', status: 'ONLINE' },
            { id: 10, layer: 'ODS', config_mode: 'config', status: 'ONLINE' },
            { id: 11, config_mode: 'custom', status: 'REVIEWING' },
            { id: 12, companion_of: 9999, config_mode: 'companion', status: 'ONLINE' },
            { id: 13, companion_of: 14, config_mode: 'companion', is_deleted: 1, delete_reason: '主表被删除' },
            { id: 14, config_mode: 'custom', dim_config: { dwdConfig: { changeTracking: { enabled: false } } } },
            { id: 15, config_mode: 'custom', dim_config: { dwdConfig: { changeTracking: { enabled: true, changeTableName: 'dwd_missing_change_di' } } } }
        ];
        for (const m of (oneModel ? models.slice(0, 1) : models)) await u.insertModel({ config_rev: 4, ...m, table_name: 'synthetic_' + m.id + '_df' });
        write('person/custom', 'old.sql', '\uFEFFSELECT 1\r\n');
        if (!oneModel) {
            const generator = createScriptGenerator(), m = await u.get('SELECT * FROM data_models WHERE id=2');
            for (const s of generator.generateScripts(m, new Date('2025-01-01T00:00:00Z')).scripts) write('person/matched', s.name, s.content);
            write('person/d26', 'old.sql', 'SELECT manually_changed'); write('person/binary', 'bad.sql', Buffer.from([0xff])); write('person/fallback', 'old.sql', 'SELECT old_fallback');
            fs.mkdirSync(path.join(roots.uploads, 'person/old/_history'), { recursive: true });
            fs.mkdirSync(path.join(roots.uploads, 'collab/public'), { recursive: true }); fs.writeFileSync(path.join(roots.uploads, 'collab/public/file.txt'), 'public');
            await u.run("INSERT INTO model_test_records (id,model_id,config_rev,overall_result,invalidated,test_time) VALUES (40,4,4,'pass',0,?)", [AT]);
            await u.run("INSERT INTO model_test_records (id,model_id,config_rev,overall_result,invalidated,test_time) VALUES (90,9,4,'pass',0,?)", [AT]);
            const snapshot = JSON.stringify({ scripts: { ddl: '\uFEFFSELECT snapshot\r\n', 'etl.sql': 'SELECT 8' }, config_mode: 'custom' });
            await u.run('INSERT INTO task_pool (id,linked_model_id,status,title,owner,owner_id,review_time,reviewer_name,reviewer_id,script_snapshot,created_at) VALUES (101,1,?,?,?,?,?,?,?,?,?)', ['ARCHIVED', '合成归档任务', 'person', 1, null, 'synthetic reviewer', 2, snapshot, AT]);
            await u.run("INSERT INTO task_operation_logs VALUES (1,101,'ARCHIVE',?)", [AT]);
            await u.run('INSERT INTO task_pool (id,linked_model_id,status,title,script_snapshot,review_time,created_at) VALUES (102,999,?,?,?,?,?)', ['ARCHIVED', '合成无关联任务', snapshot, AT, AT]);
            await u.run('INSERT INTO task_pool (id,linked_model_id,status,title,script_snapshot,created_at) VALUES (103,9,?,?,?,?)', ['DONE', '合成在途任务', retainedSnapshot ? snapshot : null, AT]);
            await u.run("INSERT INTO task_attachments VALUES (1,101,'sql_script','person/task101/a.sql','a.sql')");
            await u.run("INSERT INTO task_attachments VALUES (2,102,'validation_screenshot','person/task102/a.png','a.png')");
        }
        if (legacySchema) { await u.run('DROP TABLE model_versions'); for (const key of Object.keys(MODEL_COLUMNS)) await u.run('ALTER TABLE data_models DROP COLUMN ' + key); }
        await u.run('VACUUM INTO ?', [dbFile]);
    } finally { await u.close(); }
    let index = 0;
    function cli(mode = 'apply', extra = [], nodeArgs = []) {
        const prefix = path.join(dir, 'run-' + (++index));
        const argv = [CLI, '--db', dbFile, '--uploads', roots.uploads, '--archive', roots.archive, '--report', prefix + '.md', '--manifest', prefix + '.json', mode === 'apply' ? '--apply' : '--dry-run', ...extra];
        const r = spawnSync(process.execPath, [...(mutationPreload ? ['--require', mutationPreload] : []), ...nodeArgs, ...argv], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
        fs.writeFileSync(prefix + '.stdout.log', (r.stdout || '') + (r.stderr || ''));
        const json = fs.existsSync(prefix + '.json') ? JSON.parse(fs.readFileSync(prefix + '.json', 'utf8')) : null;
        return { status: r.status, error: r.error?.code, stdout: r.stdout || '', stderr: r.stderr || '', json, prefix, argv };
    }
    // 预检用例要给入口一组不完整或不合法的参数，不能走 cli() 的固定参数；同样带上变异预加载。
    function raw(argv) {
        const r = spawnSync(process.execPath, [...(mutationPreload ? ['--require', mutationPreload] : []), CLI, ...argv], { encoding: 'utf8', windowsHide: true, timeout: 120000 });
        return { status: r.status, error: r.error?.code, stdout: r.stdout || '', stderr: r.stderr || '' };
    }
    return { dir, dbFile, roots, cli, raw, write, sha: () => sha(dbFile), open: () => open(dbFile) };
}
module.exports = { AT, CLI, sha, open, fixture, configureCliPreload, createLegacyTaskPool };

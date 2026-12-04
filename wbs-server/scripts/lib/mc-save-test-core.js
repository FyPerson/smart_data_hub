'use strict';
// 保存服务进程内验证的私有库；不启动平台，不读取业务库。文件模式只用于崩溃演练。
const sqlite3 = require('sqlite3');
const path = require('node:path');
const os = require('node:os');
const { initVersionSchema } = require('../../routes/model-center/version-schema');
const { createWriteLock } = require('../../routes/model-center/write-lock');
const { createLifecycle } = require('../../routes/model-center/lifecycle');

async function openUnitDb({ file = ':memory:', initialize = true, nonce = 'memory', afterRun } = {}) {
    if (file !== ':memory:') {
        const rel = path.relative(os.tmpdir(), path.resolve(file));
        if (rel.startsWith('..') || path.isAbsolute(rel) || !rel.split(path.sep)[0].startsWith('mc-save-unit-') || path.basename(file) !== 'state.db') throw new Error('私有测试库路径不合法');
    }
    const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(file, sqlite3.OPEN_READWRITE | (initialize ? sqlite3.OPEN_CREATE : 0), e => e ? reject(e) : resolve(d)); });
    const trace = [], errors = [];
    const originalRun = db.run;
    db.run = function(sql, params, callback) {
        if (typeof params === 'function') { callback = params; params = []; }
        trace.push({ sql, params: params || [] });
        return originalRun.call(this, sql, params || [], callback);
    };
    const run = async (sql, params = []) => {
        const result = await new Promise((resolve, reject) => db.run(sql, params, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
        if (afterRun) await afterRun(sql, params, result);
        return result;
    };
    const get = (sql, params = []) => new Promise((resolve, reject) => db.get(sql, params, (e, row) => e ? reject(e) : resolve(row)));
    const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
    const logger = { info() {}, warn() {}, error(message) { errors.push(message); } };
    const close = () => new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
    if (initialize) {
        await run(`CREATE TABLE data_models (id INTEGER PRIMARY KEY AUTOINCREMENT, layer TEXT, domain TEXT, table_name TEXT UNIQUE, table_comment TEXT,
            tech_owner TEXT, biz_owner TEXT, update_cycle TEXT, status TEXT, created_by_id INTEGER, source_system TEXT, source_table TEXT, dim_config TEXT,
            config_mode TEXT, companion_of INTEGER, is_deleted INTEGER DEFAULT 0, config_rev INTEGER DEFAULT 1, deleted_at TEXT, deleted_by INTEGER,
            delete_reason TEXT, updated_at TEXT, category TEXT, model_type TEXT, impl_note TEXT, design_notes TEXT)`);
        await new Promise((resolve, reject) => { let left = 10, failed = null; initVersionSchema(db, e => { if (e) failed = e; if (--left === 0) failed ? reject(failed) : resolve(); }); });
        await run(`CREATE TABLE model_change_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id INTEGER, model_name TEXT, action TEXT, change_type TEXT,
            before_value TEXT, after_value TEXT, change_summary TEXT, operator_id INTEGER, operator_name TEXT, created_at TEXT DEFAULT (datetime('now','localtime')))`);
        await run(`CREATE TABLE model_test_records (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id INTEGER, config_rev INTEGER, overall_result TEXT, invalidated INTEGER DEFAULT 0,
            table_name TEXT, test_time TEXT DEFAULT (datetime('now','localtime')), test_user TEXT, test_user_id INTEGER, total_rows INTEGER, detail_json TEXT, db_connection_id INTEGER, execution_time_ms INTEGER)`);
        await run('CREATE TABLE model_impl_links (id INTEGER PRIMARY KEY AUTOINCREMENT, model_id INTEGER, object_id INTEGER, role TEXT, sort_no INTEGER, created_at TEXT, created_by TEXT)');
        await run('CREATE TABLE model_impl_objects (id INTEGER PRIMARY KEY, reg_hash TEXT, is_deleted INTEGER DEFAULT 0)');
        await run('CREATE TABLE _mc_save_test_guard (nonce TEXT NOT NULL)');
        await run('INSERT INTO _mc_save_test_guard (nonce) VALUES (?)', [nonce]);
    } else {
        const proof = await get('SELECT nonce FROM _mc_save_test_guard');
        if (!proof || proof.nonce !== nonce) { await close(); throw new Error('私有测试库标记不匹配，拒绝写入'); }
    }
    async function insertModel(patch = {}) {
        const m = { layer: 'DWD', domain: 'd', table_name: 'dwd_unit_df', table_comment: '测试', tech_owner: 'owner', biz_owner: 'biz', update_cycle: 'df', status: 'CREATED',
            created_by_id: 1, source_system: 'SYS', source_table: 'src', dim_config: null, config_mode: 'custom', companion_of: null, is_deleted: 0, config_rev: 1, ...patch };
        const keys = Object.keys(m), values = keys.map(k => k === 'dim_config' || k === 'ods_config' ? (m[k] == null || typeof m[k] === 'string' ? m[k] : JSON.stringify(m[k])) : m[k]);
        const r = await run(`INSERT INTO data_models (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, values);
        return r.lastID;
    }
    function service(hooks = {}, extra = {}) {
        const lock = createWriteLock({ db, logger, ...hooks });
        const lifecycle = createLifecycle({ writeLock: lock, run, get, all, logger, canEditModel: (user, model) => !!user && (user.role === 'admin' || user.id === model.created_by_id || user.display_name === model.tech_owner), ...extra });
        return { lock, lifecycle };
    }
    const state = async () => JSON.stringify([await all('SELECT * FROM data_models ORDER BY id'), await all('SELECT * FROM model_versions ORDER BY id'), await all('SELECT * FROM model_change_logs ORDER BY id'), await all('SELECT * FROM model_impl_links ORDER BY id')]);
    trace.length = 0;
    return { db, run, get, all, close, insertModel, service, state, trace, errors,
        tx: () => trace.filter(r => /^(BEGIN|COMMIT|ROLLBACK)\b/i.test(r.sql.trim())).map(r => r.sql.trim().toUpperCase()), clear: () => { trace.length = 0; } };
}
const admin = Object.freeze({ id: 1, role: 'admin', username: 'unit', display_name: 'unit' });
const input = (id, extra = {}) => ({ id, expectedConfigRev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' }, user: admin, userName: 'unit', origin: 'save', ...extra });
module.exports = { openUnitDb, admin, input };

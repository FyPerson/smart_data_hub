'use strict';
// C1e1：执行真实server处理器，注入私有SQLite与可控数仓替身；真实HTTP另核入口拒绝 / 权限。
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path');
const acorn = require('acorn');
const fx = require('./_test-fixture');
const { openUnitDb, input, admin } = require('./lib/mc-save-test-core');
const { seedCurrentPackage } = require('./lib/mc-version-fixture');
const { readValidationModel } = require('../routes/model-center/acceptance-entry');
const { evaluateAcceptance } = require('../routes/model-center/acceptance');
const { MC_CODES } = require('../routes/model-center/write-lock');
const { lockReply, sendLockReply, respondApiError } = require('../routes/model-center/lock-http');
let source, ast, canEditModel, canOperateModel;
function loadSource() {
    source = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8').replace(/\r\n/g, '\n');
    ast = acorn.parse(source, { ecmaVersion: 'latest', sourceType: 'script' });
    canEditModel = new Function(declaration('canEditModel') + ';return canEditModel;')();
    canOperateModel = new Function(declaration('canOperateModel') + ';return canOperateModel;')();
}
function declaration(name) { const ns = ast.body.filter(n => n.type === 'FunctionDeclaration' && n.id.name === name); assert.equal(ns.length, 1); return source.slice(ns[0].start, ns[0].end); }
function handler(route, scope) {
    const calls = ast.body.filter(n => n.type === 'ExpressionStatement').map(n => n.expression).filter(n => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && n.callee.object.name === 'app' && n.callee.property.name === 'post' && n.arguments[0]?.value === route);
    assert.equal(calls.length, 1, '真实路由必须恰1个：' + route);
    const n = calls[0].arguments.at(-1);
    return new Function(...Object.keys(scope), 'return (' + source.slice(n.start, n.end) + ');')(...Object.values(scope));
}
const signal = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
async function bounded(p) { let timer; try { return await Promise.race([p, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('时序信号超时')), 8000); })]); } finally { clearTimeout(timer); } }
function response() { return { statusCode: 200, body: null, status(n) { this.statusCode = n; return this; }, json(b) { this.body = b; return this; } }; }
function scopeOf(u, lock, execute) {
    return { mcLock: lock.scoped(MC_CODES), dbGetAsync: async (sql, p) => sql.includes('FROM db_connections') ? { id: 1, default_schema: 'dbo' } : u.get(sql, p), dbAllAsync: async () => [], dbRunAsync: u.run,
        readValidationModel, canOperateModel, lockReply, sendLockReply, respondApiError, logger: { info() {}, warn() {}, error() {} },
        decryptPassword: () => '', getMssqlPool: async () => ({}), executeDimValidation: execute, executeDwdValidation: execute, executeOdsValidation: execute };
}
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
async function unit(name, fn) { await check(name, async () => { const u = await openUnitDb(); try { await fn(u); } finally { await u.close(); } }); }
async function units() {
    const m = { tech_owner: '  OwNeR ', created_by_id: 7 };
    for (const [label, user, edit, operate] of [
        ['admin', admin, true, true], ['publisher', { id: 2, role: 'publisher', display_name: 'other' }, false, true],
        ['owner case', { id: 2, role: 'user', display_name: ' owner ' }, true, true], ['username fallback', { id: 2, role: 'user', username: 'OWNER' }, true, true],
        ['creator string id', { id: '7', role: 'user', display_name: 'other' }, true, false], ['creator number id', { id: 7, role: 'user', display_name: 'other' }, true, false],
        ['padded id', { id: '07', role: 'user', display_name: 'other' }, false, false], ['task owner', { id: 9, role: 'user', display_name: 'other' }, false, false],
        ['viewer owner', { id: 7, role: 'viewer', display_name: 'owner' }, false, false], ['null', null, false, false]]) await check('capability: ' + label, async () => { assert.equal(canEditModel(user, m), edit); assert.equal(canOperateModel(user, m, 9), operate); });
    for (const layer of ['ODS', 'DIM', 'DWD']) await unit('entry: ' + layer + '有效迁移包 / 恢复增版后仍有效', async u => {
        const id = await u.insertModel({ layer }); await seedCurrentPackage(u.run, u.get, id); await u.run('UPDATE data_models SET config_rev=3 WHERE id=?', [id]); u.clear();
        assert.equal((await readValidationModel(u.get, id, admin, canOperateModel)).config_rev, 3); assert.deepEqual(u.trace, []);
    });
    for (const [label, patch, mutate, status, code] of [
        ['missing package', {}, null, 409, 'PACKAGE_MISSING_OR_STALE'], ['deleted', { is_deleted: 1 }, null, 404, 'MC_MODEL_NOT_FOUND'],
        ['companion', { companion_of: 9 }, null, 409, 'COMPANION_MANAGED_BY_PARENT'], ['ADS', { layer: 'ADS' }, null, 409, 'LAYER_NOT_SUPPORTED'],
        ['stale config', {}, 'UPDATE data_models SET source_table=\'changed\' WHERE id=?', 409, 'PACKAGE_MISSING_OR_STALE'],
        ['cross-model', {}, 'UPDATE model_versions SET model_id=999 WHERE model_id=?', 409, 'PACKAGE_MISSING_OR_STALE'],
        ['legacy task', {}, "UPDATE model_versions SET origin='legacy_task' WHERE model_id=?", 409, 'PACKAGE_MISSING_OR_STALE'],
        ['legacy files', {}, "UPDATE model_versions SET origin='migration_legacy_files' WHERE model_id=?", 409, 'PACKAGE_MISSING_OR_STALE'],
        ['unknown origin', {}, "UPDATE model_versions SET origin='unknown' WHERE model_id=?", 409, 'PACKAGE_MISSING_OR_STALE'],
        ['bad normalizer', {}, 'UPDATE model_versions SET normalizer_version=99 WHERE model_id=?', 409, 'PACKAGE_MISSING_OR_STALE']]) await unit('entry reject: ' + label, async u => {
        const id = await u.insertModel(patch); if (mutate) { await seedCurrentPackage(u.run, u.get, id); if (label !== 'unknown origin') await u.run(mutate, [id]); } const before = await u.state(); u.clear();
        // origin有数据库CHECK；未知来源用读取替身模拟损坏输入，不关闭真实约束。
        const get = async (sql, p) => { const row = await u.get(sql, p); return label === 'unknown origin' && sql.includes('FROM model_versions') ? { ...row, origin: 'unknown' } : row; };
        await assert.rejects(readValidationModel(get, id, admin, canOperateModel), e => e.status === status && e.code === code); assert.equal(await u.state(), before); assert.deepEqual(u.trace, []);
    });
    // W1：验收请求带页面看到的配置版本。不传 = 旧行为（目录页入口）；传了就必须是 ≥ 1 的安全整数，且与模型当前版本一致。
    await unit('entry rev: 不传 / 相符放行，不符409 CONFIG_REV_STALE并带current_config_rev，零写', async u => {
        const id = await u.insertModel({ layer: 'DWD' }); await seedCurrentPackage(u.run, u.get, id); await u.run('UPDATE data_models SET config_rev=3 WHERE id=?', [id]); const before = await u.state(); u.clear();
        assert.equal((await readValidationModel(u.get, id, admin, canOperateModel)).config_rev, 3);
        assert.equal((await readValidationModel(u.get, id, admin, canOperateModel, undefined)).config_rev, 3);
        assert.equal((await readValidationModel(u.get, id, admin, canOperateModel, 3)).config_rev, 3);
        for (const wrong of [2, 4, 1]) await assert.rejects(readValidationModel(u.get, id, admin, canOperateModel, wrong), e => e.status === 409 && e.code === 'CONFIG_REV_STALE' && e.message === '配置版本已变化，请刷新后重试' && e.extra?.current_config_rev === 3 && Object.keys(e.extra).length === 1);
        assert.equal(await u.state(), before);
    });
    await unit('entry rev: 不合法取值（null / 字符串 / 小数 / 0 / 负数 / 对象 / 数组等）各400 MC_ACCEPTANCE_REQUEST_INVALID，读库之前拒绝', async u => {
        const id = await u.insertModel({ layer: 'DWD' }); await seedCurrentPackage(u.run, u.get, id); u.clear(); let reads = 0; const get = async (...a) => { reads++; return u.get(...a); };
        for (const bad of [null, '3', 1.5, 0, -1, {}, [], [3], true, NaN]) await assert.rejects(readValidationModel(get, id, admin, canOperateModel, bad), e => e.status === 400 && e.code === 'MC_ACCEPTANCE_REQUEST_INVALID' && e.message === 'expected_config_rev 不合法', String(JSON.stringify(bad)));
        assert.equal(reads, 0); assert.deepEqual(u.trace, []);
    });
    for (const [label, user, patch, status, code] of [
        ['无权限 + 版本不符 → 403', { id: 2, role: 'viewer', display_name: 'v' }, {}, 403, 'MC_ACCEPTANCE_FORBIDDEN'],
        ['伴生表 + 版本不符 → 409 COMPANION', admin, { companion_of: 9 }, 409, 'COMPANION_MANAGED_BY_PARENT'],
        ['ADS + 版本不符 → 409 LAYER', admin, { layer: 'ADS' }, 409, 'LAYER_NOT_SUPPORTED'],
        ['已删除 + 版本不符 → 404', admin, { is_deleted: 1 }, 404, 'MC_MODEL_NOT_FOUND']]) await unit('entry rev order: ' + label, async u => {
        const id = await u.insertModel(patch); await seedCurrentPackage(u.run, u.get, id);
        await assert.rejects(readValidationModel(u.get, id, user, canOperateModel, 99), e => e.status === status && e.code === code);
    });
    await unit('entry rev order: 版本包无效 + 版本不符 → 409 CONFIG_REV_STALE（版本比对先于版本包检查）；版本相符才报包无效', async u => {
        const id = await u.insertModel({ layer: 'DWD' });
        await assert.rejects(readValidationModel(u.get, id, admin, canOperateModel, 99), e => e.status === 409 && e.code === 'CONFIG_REV_STALE' && e.extra.current_config_rev === 1);
        await assert.rejects(readValidationModel(u.get, id, admin, canOperateModel, 1), e => e.status === 409 && e.code === 'PACKAGE_MISSING_OR_STALE');
    });
    await unit('validate real handler: 请求体带过期版本号 → 409 CONFIG_REV_STALE，不调数仓、model_test_records 条数不变；相符才记录', async u => {
        const id = await u.insertModel({ layer: 'DWD', source_system: null }); await seedCurrentPackage(u.run, u.get, id); const { lock, lifecycle } = u.service();
        let calls = 0; const execute = async () => { calls++; return { overall_result: 'pass', total_rows: 1, execution_time_ms: 1, details: {}, structure: {}, data: {}, semantic: {}, summary: {} }; };
        const h = handler('/api/models/:id/validate', scopeOf(u, lock, execute));
        const saved = await lifecycle.saveVersion(input(id, { scripts: { 'new.sql': 'SELECT 2' } })); assert.equal(saved.status, 200);
        const count = async () => (await u.get('SELECT COUNT(*) AS n FROM model_test_records WHERE model_id=?', [id])).n;
        assert.equal((await u.get('SELECT config_rev FROM data_models WHERE id=?', [id])).config_rev, 2);
        const stale = response(); await h({ params: { id }, body: { phase: 'all', expected_config_rev: 1 }, user: admin }, stale);
        assert.equal(stale.statusCode, 409); assert.equal(stale.body.code, 'CONFIG_REV_STALE'); assert.equal(stale.body.error, '配置版本已变化，请刷新后重试'); assert.equal(stale.body.current_config_rev, 2); assert.equal(calls, 0); assert.equal(await count(), 0);
        for (const bad of [null, '2', 1.5, 0, [2]]) { const r = response(); await h({ params: { id }, body: { phase: 'all', expected_config_rev: bad }, user: admin }, r); assert.equal(r.statusCode, 400, JSON.stringify(bad)); assert.equal(r.body.code, 'MC_ACCEPTANCE_REQUEST_INVALID'); }
        assert.equal(calls, 0); assert.equal(await count(), 0);
        const ok = response(); await h({ params: { id }, body: { phase: 'all', expected_config_rev: 2 }, user: admin }, ok);
        assert.equal(ok.statusCode, 200); assert.equal(calls, 1); assert.equal(await count(), 1); assert.equal((await u.get('SELECT config_rev FROM model_test_records WHERE model_id=?', [id])).config_rev, 2);
    });
    for (const layer of ['ODS', 'DIM', 'DWD']) await unit('validate real handler: ' + layer + '慢检查释放锁，检查期间保存后记录仍属入口旧rev', async u => {
        const id = await u.insertModel({ layer, source_system: null }); await seedCurrentPackage(u.run, u.get, id);
        const started = signal(), release = signal(); const { lock, lifecycle } = u.service();
        const execute = async () => { started.resolve(); await release.promise; return { overall_result: 'pass', total_rows: 3, execution_time_ms: 1, details: { checks: [] }, structure: {}, data: {}, semantic: {}, summary: {} }; };
        const h = handler('/api/models/:id/validate', scopeOf(u, lock, execute)), res = response();
        const validating = h({ params: { id }, body: { phase: 'all' }, user: admin }, res);
        try {
            await bounded(started.promise);
            const saved = await bounded(lifecycle.saveVersion(input(id, { scripts: { 'new.sql': 'SELECT 2' } }))); assert.equal(saved.status, 200);
            release.resolve(); await bounded(validating); assert.equal(res.statusCode, 200); assert(res.body.record_id > 0);
            const records = await u.all('SELECT * FROM model_test_records WHERE model_id=?', [id]); assert.equal(records.length, 1); assert.equal(records[0].config_rev, 1);
            const model = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(model.config_rev, 2); assert.equal(evaluateAcceptance(model, records).state, 'stale');
        } finally { release.resolve(); await validating; }
    });
    await unit('validate real handler: 保存持锁时入口排队，提交后才读包与版本', async u => {
        const id = await u.insertModel({ source_system: null });
        const begun = signal(), release = signal(), queued = signal(); let checked = false, read = false;
        const { lock, lifecycle } = u.service({ onTxBegun: async label => { if (label === 'model-save') { begun.resolve(); await release.promise; } }, onLockQueued: label => { if (label === 'validate-entry') queued.resolve(); } });
        const s = scopeOf(u, lock, async () => { checked = true; return { overall_result: 'pass', total_rows: 1, details: {} }; });
        const get = s.dbGetAsync; s.dbGetAsync = async (...a) => { read = true; return get(...a); };
        const h = handler('/api/models/:id/validate', s), res = response();
        const save = lifecycle.saveVersion(input(id, { scripts: { 'saved.sql': 'SELECT 1' } })); let validation;
        try {
            await bounded(begun.promise); validation = h({ params: { id }, body: { phase: 'all' }, user: admin }, res);
            await bounded(Promise.race([queued.promise, validation.then(() => { throw new Error('验收未排队便提前结束'); })])); assert.equal(read, false); assert.equal(checked, false);
            release.resolve(); const result = await bounded(save); assert.equal(result.status, 200); await bounded(validation); assert.equal(res.statusCode, 200);
            assert.equal((await u.get('SELECT config_rev FROM model_test_records')).config_rev, 2);
        } finally { release.resolve(); await save; if (validation) await validation; }
    });
    await unit('semantic real handler: 技术负责人同能力、有效包与入口rev，invalid包零写', async u => {
        const id = await u.insertModel({ tech_owner: ' OWNER ' }); const { lock } = u.service(); const h = handler('/api/models/:id/semantic-review', scopeOf(u, lock));
        const req = { params: { id }, body: { confirmed: { business_key: true } }, user: { id: 8, role: 'user', display_name: 'owner' } };
        const rejected = response(); u.clear(); await h(req, rejected); assert.equal(rejected.body.code, 'PACKAGE_MISSING_OR_STALE'); assert.deepEqual(u.trace, []);
        await seedCurrentPackage(u.run, u.get, id); const res = response(); await h(req, res); assert.equal(res.statusCode, 200);
        const rec = await u.get('SELECT * FROM model_test_records WHERE model_id=?', [id]); assert.equal(rec.config_rev, 1); assert.equal(JSON.parse(rec.detail_json).phase, 'semantic');
    });
    // 77 号 M-1：入口按 Number(rawId) 找模型，0x / 0b 写法也能命中；记录与响应必须用入口读到的整数 model.id，不用 URL 原串。
    for (const [route, layer] of [['validate', 'ODS'], ['validate', 'DIM'], ['validate', 'DWD'], ['semantic-review', 'DIM']]) await unit(route + ' real handler: ' + layer + ' 0x / 0b 地址的记录归属整数 model_id', async u => {
        const id = await u.insertModel({ layer, source_system: null }); await seedCurrentPackage(u.run, u.get, id); const { lock } = u.service();
        const h = handler('/api/models/:id/' + route, scopeOf(u, lock, async () => ({ overall_result: 'pass', total_rows: 1, execution_time_ms: 1, details: {}, structure: {}, data: {}, semantic: {}, summary: {} })));
        for (const raw of ['0x' + id.toString(16), '0b' + id.toString(2)]) {
            const res = response(); await h({ params: { id: raw }, body: { phase: 'all', confirmed: { business_key: true } }, user: admin }, res); assert.equal(res.statusCode, 200, raw);
            if (route === 'validate') assert.strictEqual(res.body.model_id, id, raw);
        }
        const rows = await u.all('SELECT typeof(model_id) AS t, model_id FROM model_test_records'); assert.equal(rows.length, 2);
        for (const r of rows) { assert.equal(r.t, 'integer'); assert.strictEqual(r.model_id, id); }
    });
    await unit('validate real handler: 无包在数仓调用之前拒绝、零写', async u => {
        const id = await u.insertModel(); const { lock } = u.service(); let calls = 0; const s = scopeOf(u, lock, () => { calls++; }); const h = handler('/api/models/:id/validate', s), res = response();
        u.clear(); await h({ params: { id }, body: {}, user: admin }, res); assert.equal(res.statusCode, 409); assert.equal(res.body.code, 'PACKAGE_MISSING_OR_STALE'); assert.equal(calls, 0); assert.deepEqual(u.trace, []);
    });
    await check('removed: 独立DIM验收不再注册', async () => { assert(!ast.body.some(n => n.expression?.arguments?.[0]?.value === '/api/warehouse/dim-acceptance')); });
}
async function httpChecks() {
    const db = await fx.openInstanceDb(fx.DB_PATH), ids = [];
    const run = (s, p = []) => new Promise((resolve, reject) => db.run(s, p, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const token = await fx.signAs(fx.ADMIN_ID), user = await fx.signAs(fx.CONTACT_ID);
    try {
        await check('HTTP: 无包validate / semantic均409，任务领取人不授予能力', async () => {
            const r = await run("INSERT INTO data_models(table_name,layer,status,config_mode,tech_owner,created_by_id) VALUES(?,'DWD','CREATED','custom','other',?)", ['mcacc_' + process.pid + '_' + Date.now(), fx.CONTACT_ID]); ids.push(r.lastID);
            for (const route of ['validate', 'semantic-review']) {
                const bad = await fx.apiCall('POST', `/api/models/${r.lastID}/${route}`, token, { confirmed: { key: true } }); assert.equal(bad.status, 409); assert.equal(bad.body.code, 'PACKAGE_MISSING_OR_STALE');
                const denied = await fx.apiCall('POST', `/api/models/${r.lastID}/${route}`, user, { confirmed: { key: true } }); assert.equal(denied.status, 403);
            }
            assert.equal((await fx.apiCall('POST', '/api/warehouse/dim-acceptance', token, { tableName: 'x' })).status, 404);
        });
    } finally { for (const id of ids) { await run('DELETE FROM model_test_records WHERE model_id=?', [id]); await run('DELETE FROM data_models WHERE id=?', [id]); } await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve())); }
}
async function main() { await fx.ready(); try { loadSource(); await units(); if (!process.argv.includes('--unit-only')) await httpChecks(); console.log(`verify-mc-acceptance-http PASS=${pass} FAIL=${fail}`); if (fail) process.exitCode = 1; } finally { await fx.teardown(); } }
main().catch(e => { console.error('FAIL suite ' + e.stack); process.exitCode = 1; });

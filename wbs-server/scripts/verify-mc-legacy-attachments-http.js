'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), http = require('node:http'), express = require('express');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const { openUnitDb } = require('./lib/mc-save-test-core');
const { listenOnSafePort } = require('./lib/listen-safe-port');
const { createLegacyAttachmentsRouter } = require('../routes/model-center/legacy-attachments');
const { uploadsResolveReal } = require('../routes/model-center/uploads-guard');
const { createVersionReadRouter } = require('../routes/model-center/version-read');
const TASK_SCHEMA = 'CREATE TABLE IF NOT EXISTS task_pool (id INTEGER PRIMARY KEY, title TEXT, linked_model_id INTEGER, status TEXT)';
const ATTACHMENT_SCHEMA = 'CREATE TABLE IF NOT EXISTS task_attachments (id INTEGER PRIMARY KEY, task_id INTEGER, attachment_type TEXT, file_name TEXT, original_name TEXT)';
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
function removeOwn(dir) { dir = path.toNamespacedPath(dir); for (const item of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, item.name); if (item.isSymbolicLink()) fs.unlinkSync(file); else if (item.isDirectory()) removeOwn(file); else fs.unlinkSync(file); } fs.rmdirSync(dir); }
async function units() {
    const u = await openUnitDb(), dir = fs.mkdtempSync(path.join(testEnv.env().dataDir, 'mc-legacy-')), uploads = path.join(dir, 'uploads'), archive = path.join(dir, 'archive');
    let server, failResolution = false;
    const warnings = [], errors = [], bytes = Buffer.from([0, 255, 239, 187, 191, 13, 10, 65]), fallback = Buffer.from('fallback');
    const relative = 'synthetic/task/file.bin';
    for (const root of [uploads, archive]) fs.mkdirSync(path.join(root, 'synthetic/task'), { recursive: true });
    try {
        const model = await u.insertModel(), other = await u.insertModel({ table_name: 'other' }), deleted = await u.insertModel({ table_name: 'deleted', is_deleted: 1 });
        await u.run(TASK_SCHEMA);
        await u.run(ATTACHMENT_SCHEMA);
        await u.run("INSERT INTO task_pool(id,linked_model_id,status) VALUES(1,?,'ARCHIVED')", [model]);
        await u.run('INSERT INTO task_attachments (id, task_id, file_name, original_name) VALUES(1,1,?,?)', [relative, '合成附件.bin']);
        await u.run("INSERT INTO model_change_logs(model_id,action,change_type,after_value) VALUES(?,'LEGACY_TASK','legacy_task',?)", [model, JSON.stringify({ task_id: 1, attachments: [{ id: 1 }] })]);
        fs.writeFileSync(path.join(archive, relative), bytes); fs.writeFileSync(path.join(uploads, relative), fallback);
        const app = express(), writeLock = u.service().lock; app.use(createLegacyAttachmentsRouter({ writeLock, get: u.get, all: u.all, authenticateToken: (req, res, next) => next(), uploadDir: uploads, archiveDir: archive, resolveReal: (p, strict) => failResolution ? { failClosed: true } : uploadsResolveReal(p, strict), logger: { warn: s => warnings.push(s), error: s => errors.push(s) } }));
        app.use(createVersionReadRouter({ writeLock, get: u.get, all: u.all, authenticateToken: (req, res, next) => next(), logger: { error: s => errors.push(s) } }));
        server = await listenOnSafePort(http.createServer(app));
        const call = async (id = model, attachment = 1, auth = true) => { const r = await fetch(`http://127.0.0.1:${server.address().port}/api/models/${id}/legacy-attachments/${attachment}`, { headers: auth ? { Authorization: 'Bearer synthetic' } : {} }); return { status: r.status, bytes: Buffer.from(await r.arrayBuffer()), headers: r.headers }; };
        await check('auth: 未登录401，跨模型403，已删/不存在模型404，未知附件404，非法id400', async () => {
            for (const [id, att, auth, status] of [[model, 1, false, 401], [other, 1, true, 403], [deleted, 1, true, 404], [9999, 1, true, 404], [model, 9999, true, 404], ['bad', 1, true, 400]]) assert.equal((await call(id, att, auth)).status, status);
        });
        await check('archive: 两根都有用archive原字节，WARN一次，响应保留原文件名', async () => { const before = await u.state(), result = await call(); assert.equal(result.status, 200); assert.deepEqual(result.bytes, bytes); assert.equal(warnings.length, 1); assert.match(warnings[0], /primary=archive/); assert.match(result.headers.get('content-disposition'), /filename\*/); assert.equal(await u.state(), before); });
        await check('uploads: 非归档优先uploads并WARN，不解码磁盘路径', async () => { await u.run("UPDATE task_pool SET status='CLAIMED'"); const r = await call(); assert.equal(r.status, 200); assert.deepEqual(r.bytes, fallback); assert.match(warnings.at(-1), /primary=uploads/); });
        await check('fallback: 归档移动失败→uploads，非归档缺主文件→archive，两处缺失404', async () => {
            await u.run("UPDATE task_pool SET status='ARCHIVED'"); fs.unlinkSync(path.join(archive, relative)); assert.deepEqual((await call()).bytes, fallback);
            fs.writeFileSync(path.join(archive, relative), bytes); fs.unlinkSync(path.join(uploads, relative)); await u.run("UPDATE task_pool SET status='DONE'"); assert.deepEqual((await call()).bytes, bytes);
            fs.unlinkSync(path.join(archive, relative)); assert.equal((await call()).status, 404); fs.writeFileSync(path.join(archive, relative), bytes);
        });
        await check('ownership: 未迁移任务/历史跨任务或未列该附件均403，任务缺失404', async () => {
            const history = await u.get('SELECT * FROM model_change_logs');
            await u.run('UPDATE task_pool SET linked_model_id=?', [other]); assert.equal((await call()).status, 403); await u.run('UPDATE task_pool SET linked_model_id=?', [model]);
            for (const after of [{ task_id: 2, attachments: [{ id: 1 }] }, { task_id: 1, attachments: [{ id: 2 }] }]) { await u.run('UPDATE model_change_logs SET after_value=?', [JSON.stringify(after)]); assert.equal((await call()).status, 403); }
            await u.run('UPDATE model_change_logs SET after_value=?', [history.after_value]); await u.run('UPDATE task_attachments SET task_id=9999'); assert.equal((await call()).status, 404); await u.run('UPDATE task_attachments SET task_id=1');
        });
        await check('db-path: 穿越/绝对/盘符/控制字符/空路径403，百分号是原文件名', async () => {
            for (const name of ['../outside.bin', '/outside.bin', 'C:outside.bin', 'synthetic/../file.bin', 'synthetic\u0000bad', '']) { await u.run('UPDATE task_attachments SET file_name=?', [name]); assert.equal((await call()).status, 403, name); }
            const name = 'synthetic/task/%2e%2e.bin'; fs.writeFileSync(path.join(archive, name), bytes); await u.run('UPDATE task_attachments SET file_name=?', [name]); assert.deepEqual((await call()).bytes, bytes); await u.run('UPDATE task_attachments SET file_name=?', [relative]);
        });
        await check('realpath: 任一候选越根junction均403，不能因另一根有文件放行', async () => {
            const outside = path.join(dir, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'file.bin'), bytes);
            fs.symlinkSync(outside, path.join(uploads, 'escape'), 'junction'); await u.run("UPDATE task_attachments SET file_name='escape/file.bin'"); assert.equal((await call()).status, 403);
            await u.run('UPDATE task_attachments SET file_name=?', [relative]);
        });
        await check('special-directory: 旧目录结尾点/空格仍精确读取原目录', async () => {
            for (const suffix of ['.', ' ']) { const name = 'synthetic/task' + suffix + '/bytes.bin'; fs.mkdirSync(path.toNamespacedPath(path.dirname(path.join(archive, name))), { recursive: true }); fs.writeFileSync(path.toNamespacedPath(path.join(archive, name)), bytes); await u.run('UPDATE task_attachments SET file_name=?', [name]); const r = await call(); assert.equal(r.status, 200); assert.deepEqual(r.bytes, bytes); }
            await u.run('UPDATE task_attachments SET file_name=?', [relative]);
        });
        await check('resolution: 真实路径解析异常403，不回落词法路径或误报404', async () => { failResolution = true; try { assert.equal((await call()).status, 403); } finally { failResolution = false; } });
        await check('empty-schema: 缺任务表当空404，旧任务版本展示返回空列表，不报SQL错误', async () => { await u.run('DROP TABLE task_pool'); await u.run('DROP TABLE task_attachments'); assert.equal((await call()).status, 404); const versions = await fetch(`http://127.0.0.1:${server.address().port}/api/models/${model}/versions`, { headers: { Authorization: 'Bearer synthetic' } }); assert.equal(versions.status, 200); assert.deepEqual((await versions.json()).versions, []); assert.equal(errors.length, 0); });
    } finally { if (server) await new Promise(r => server.close(r)); await u.close(); removeOwn(dir); assert(!fs.existsSync(dir)); }
}
async function platform() {
    const db = await fx.openInstanceDb(fx.DB_PATH), dir = fs.mkdtempSync(path.join(testEnv.env().dataDir, 'mc-legacy-http-')), ids = {};
    const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    // 平台实例的upload/archive根与业务实例分离；仅造本轮带随机前缀的文件。
    const name = path.basename(dir), rel = name + '/task/bytes.bin', roots = ['uploads', 'archive'].map(k => path.join(testEnv.env().dataDir, k)), payload = Buffer.from([1, 0, 255, 13, 10]);
    try {
        await run(TASK_SCHEMA);
        await run(ATTACHMENT_SCHEMA);
        for (const root of roots) fs.mkdirSync(path.join(root, name, 'task'), { recursive: true });
        fs.writeFileSync(path.join(roots[1], rel), payload);
        ids.model = (await run("INSERT INTO data_models(table_name,layer,status) VALUES(?,'ODS','ONLINE')", ['synthetic_' + name])).lastID;
        ids.task = (await run("INSERT INTO task_pool(title,status,linked_model_id) VALUES('synthetic task','ARCHIVED',?)", [ids.model])).lastID;
        ids.attachment = (await run("INSERT INTO task_attachments(task_id,attachment_type,file_name,original_name) VALUES(?,'other',?,'synthetic.bin')", [ids.task, rel])).lastID;
        ids.log = (await run("INSERT INTO model_change_logs(model_id,action,change_type,after_value) VALUES(?,'LEGACY_TASK','legacy_task',?)", [ids.model, JSON.stringify({ task_id: ids.task, attachments: [{ id: ids.attachment }] })])).lastID;
        const url = fx.BASE + `/api/models/${ids.model}/legacy-attachments/${ids.attachment}`;
        await check('platform: 实际挂载未登录401，viewer登录可读archive原字节', async () => { assert.equal((await fetch(url)).status, 401); const token = await fx.signAs(fx.VIEWER2_ID), r = await fetch(url, { headers: { Authorization: 'Bearer ' + token } }); assert.equal(r.status, 200); assert.deepEqual(Buffer.from(await r.arrayBuffer()), payload); });
        await check('platform: 真实鉴权拒绝无效token，已删模型404，物理文件保留', async () => { assert([401, 403].includes((await fetch(url, { headers: { Authorization: 'Bearer invalid' } })).status)); await run('UPDATE data_models SET is_deleted=1 WHERE id=?', [ids.model]); const token = await fx.signAs(fx.ADMIN_ID); assert.equal((await fetch(url, { headers: { Authorization: 'Bearer ' + token } })).status, 404); assert.deepEqual(fs.readFileSync(path.join(roots[1], rel)), payload); });
    } finally {
        for (const [table, key] of [['model_change_logs', 'log'], ['task_attachments', 'attachment'], ['task_pool', 'task'], ['data_models', 'model']]) if (ids[key]) await run(`DELETE FROM ${table} WHERE id=?`, [ids[key]]);
        await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
        for (const root of roots) if (fs.existsSync(path.join(root, name))) removeOwn(path.join(root, name)); removeOwn(dir);
    }
}
async function main() { await fx.ready(); try { await units(); if (!process.argv.includes('--unit-only')) await platform(); } finally { await fx.teardown(); } console.log(`verify-mc-legacy-attachments-http PASS=${pass} FAIL=${fail}`); fx.finish(fail ? 1 : 0); }
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) {} process.exitCode = 1; });

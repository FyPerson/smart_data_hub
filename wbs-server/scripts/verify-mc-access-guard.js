'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path');
const sqlite3 = require('sqlite3');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const { startTestInstance } = require('./lib/test-instance');
const { initAccessSchema } = require('../routes/model-center/access-schema');
const { createUploadsGuard, uploadsResolveReal, MARKER } = require('../routes/model-center/uploads-guard');
let pass = 0, fail = 0, root;
async function check(name, fn) { try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
async function open(file = ':memory:') {
    const db = await new Promise((resolve, reject) => { const d = new sqlite3.Database(file, e => e ? reject(e) : resolve(d)); });
    const run = (sql, params = []) => new Promise((resolve, reject) => db.run(sql, params, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
    const close = () => new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
    return { db, run, all, close };
}
function call(g, value, archive = false) {
    const result = { status: 200, body: null, next: false };
    const res = { status(code) { result.status = code; return this; }, json(body) { result.body = body; return this; } };
    (archive ? g.archiveMiddleware : g.middleware)({ path: value }, res, () => { result.next = true; });
    return result;
}
function makeGuard(extra = {}) {
    const timers = [], errors = [], warnings = [], cleared = [];
    const g = createUploadsGuard({ uploadDir: root, logger: { error: s => errors.push(s), warn: s => warnings.push(s) },
        setTimer(fn, delay) { const token = { fn, delay, unref() {} }; timers.push(token); return token; }, clearTimer(token) { cleared.push(token); }, ...extra });
    return { g, timers, errors, warnings, cleared };
}
const rows = [['tester/model_1', 'dir', 'model:1'], ['tester/file.txt', 'file', 'task:1']];
async function fixture(fn, { schema = true, marker = true, detail = { protected_count: 2 }, paths = rows } = {}) {
    const u = await open(), f = makeGuard();
    try {
        if (schema) {
            await initAccessSchema(u.run);
            for (const p of paths) await u.run('INSERT INTO mc_protected_paths (rel_path, kind, source) VALUES (?, ?, ?)', p);
            if (marker) await u.run('INSERT INTO mc_migrations (name, detail) VALUES (?, ?)', [MARKER, JSON.stringify(detail)]);
        }
        await fn({ ...u, ...f });
    } finally { f.g.stop(); await u.close(); }
}
async function units() {
    await check('schema: 两表结构、主键、kind约束、幂等不损已有条目', () => fixture(async u => {
        const before = await u.all("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name");
        await initAccessSchema(u.run);
        assert.deepEqual(await u.all("SELECT name, sql FROM sqlite_master WHERE type='table' ORDER BY name"), before);
        assert.equal((await u.all('SELECT * FROM mc_protected_paths')).length, 2);
        assert.deepEqual((await u.all('PRAGMA table_info(mc_protected_paths)')).map(c => c.name), ['rel_path', 'kind', 'source']);
        assert.deepEqual((await u.all('PRAGMA table_info(mc_migrations)')).map(c => c.name), ['name', 'applied_at', 'detail']);
        await assert.rejects(u.run("INSERT INTO mc_protected_paths VALUES ('invalid', 'unknown', 'fixture')"), /CHECK/);
        await assert.rejects(u.run('INSERT INTO mc_protected_paths VALUES (?, ?, ?)', rows[0]), /UNIQUE/);
    }));
    await check('pending: 未判定公共路径503，原五目录先403，畸形编码/控制字符先400', async () => {
        const { g } = makeGuard();
        try {
            assert.equal(call(g, '/collab/public.txt').status, 503);
            for (const m of ['issue-lite', 'quick-log', 'legacy-archive', 'sysbuild', 'incident']) assert.equal(call(g, '/' + m + '/hidden.txt').status, 403);
            for (const p of ['/collab/%ZZ', '/collab/%00', '/collab/%01']) assert.equal(call(g, p).status, 400);
            assert.deepEqual(g.getReadiness(), { ready: false, code: 'NOT_READY', migrated: null, entries: 0, expected: null });
        } finally { g.stop(); }
    });
    for (const schema of [false, true]) await check('unmigrated: ' + (schema ? '没有base标记' : '迁移表不存在') + '公共200，五目录403，只WARN一次', () => fixture(async u => {
        assert.equal(await u.g.start(u.all), true);
        assert.equal(call(u.g, '/collab/public.txt').next, true);
        assert.equal(call(u.g, '/sysbuild/hidden.txt').status, 403);
        assert.equal(call(u.g, '/incident/hidden.txt').status, 403);
        await u.g.load();
        assert.equal(u.warnings.length, 1);
        assert.deepEqual(u.g.getReadiness(), { ready: true, code: null, migrated: false, entries: 0, expected: null });
    }, { schema, marker: false }));
    await check('migrated: dir子孙与file精确匹配403，边界相邻和collab放行', () => fixture(async u => {
        const trace = [];
        await u.g.start(async (sql, params) => { trace.push(sql); return u.all(sql, params); });
        for (const p of ['/tester/model_1/one.sql', '/tester/model_1/deep/missing.sql', '/tester/file.txt', '/TESTER/MODEL_1/one.sql']) assert.equal(call(u.g, p).status, 403, p);
        for (const p of ['/tester/model_10/one.sql', '/tester/file.txt.more', '/collab/public.txt']) assert.equal(call(u.g, p).next, true, p);
        assert(trace.length >= 3 && trace.every(s => /^SELECT\b/.test(s)), '加载只读');
        assert.deepEqual(u.g.getReadiness(), { ready: true, code: null, migrated: true, entries: 2, expected: 2 });
    }));
    await check('migrated: 编码斜杠/反斜杠/首字符与junction使用同一真实路径解析', () => fixture(async u => {
        await u.g.start(u.all);
        for (const p of ['/%74ester/model_1/one.sql', '/tester%2Fmodel_1%2Fone.sql', '/tester%5Cmodel_1%5Cone.sql', '/collab/link/one.sql']) assert.equal(call(u.g, p).status, 403, p);
    }));
    await check('migrated: 合法零清单与protected_count0一致可以就绪', () => fixture(async u => {
        await u.g.start(u.all);
        assert.deepEqual(u.g.getReadiness(), { ready: true, code: null, migrated: true, entries: 0, expected: 0 });
        assert(call(u.g, '/collab/public.txt').next);
    }, { detail: { protected_count: 0 }, paths: [] }));
    await check('count: 数量不符503，修复后由已排定重试恢复403/200', () => fixture(async u => {
        assert.equal(await u.g.start(u.all), false);
        assert.equal(call(u.g, '/collab/public.txt').status, 503);
        assert.equal(u.timers[0].delay, 1000);
        assert.equal(u.errors.length, 1);
        await u.run('UPDATE mc_migrations SET detail=? WHERE name=?', [JSON.stringify({ protected_count: 2 }), MARKER]);
        await u.timers[0].fn();
        assert.equal(u.g.getReadiness().ready, true);
        assert.equal(call(u.g, '/tester/model_1/one.sql').status, 403);
        assert.equal(call(u.g, '/collab/public.txt').next, true);
    }, { detail: { protected_count: 3 } }));
    await check('read-failure: 标记在但保护表缺失503，建表填回后重试恢复', () => fixture(async u => {
        await u.run('DROP TABLE mc_protected_paths');
        assert.equal(await u.g.start(u.all), false);
        assert.equal(call(u.g, '/collab/public.txt').status, 503);
        await initAccessSchema(u.run);
        for (const p of rows) await u.run('INSERT INTO mc_protected_paths VALUES (?, ?, ?)', p);
        await u.timers[0].fn();
        assert.equal(u.g.getReadiness().migrated, true);
    }));
    await check('read-failure: SQLITE_BUSY退避1/2/4秒至30秒，恢复后重置退避', () => fixture(async u => {
        let broken = true;
        const all = (sql, params) => broken ? Promise.reject(Object.assign(new Error('fixture busy'), { code: 'SQLITE_BUSY' })) : u.all(sql, params);
        await u.g.start(all);
        for (let i = 0; i < 7; i++) await u.timers[i].fn();
        assert.deepEqual(u.timers.map(t => t.delay), [1000, 2000, 4000, 8000, 16000, 30000, 30000, 30000]);
        assert.equal(call(u.g, '/collab/public.txt').status, 503);
        broken = false; await u.timers[7].fn();
        assert.equal(u.g.getReadiness().ready, true);
        broken = true; await u.g.load();
        assert.equal(u.timers.at(-1).delay, 1000);
        u.g.stop(); assert(u.cleared.includes(u.timers.at(-1)));
    }));
    for (const detail of [null, {}, { protected_count: '2' }, { protected_count: -1 }, { protected_count: 1.5 }]) await check('marker: 非法数量fail-closed ' + JSON.stringify(detail), () => fixture(async u => {
        assert.equal(await u.g.start(u.all), false);
        assert.equal(u.g.getReadiness().ready, false);
        assert.equal(call(u.g, '/collab/public.txt').status, 503);
    }, { detail }));
    for (const bad of [{ rel_path: '../outside', kind: 'dir' }, { rel_path: path.resolve(root, 'tester'), kind: 'dir' }, { rel_path: 'tester\u0000', kind: 'file' }, { rel_path: 'tester', kind: 'unknown' }]) await check('inventory: 非法行fail-closed ' + JSON.stringify(bad), () => fixture(async u => {
        await u.g.start((sql, params) => sql.startsWith('SELECT rel_path') ? Promise.resolve([{ ...bad, source: 'synthetic' }, { rel_path: 'tester/file.txt', kind: 'file', source: 'synthetic' }]) : u.all(sql, params));
        assert.equal(u.g.getReadiness().ready, false);
        assert.equal(call(u.g, '/collab/public.txt').status, 503);
    }));
    await check('resolve: 只有ENOENT/ENOTDIR回落，EACCES/EIO/未知错误拒绝', async () => {
        const real = fs.realpathSync.native;
        try {
            for (const code of ['ENOENT', 'ENOTDIR', 'EACCES', 'EIO', 'UNKNOWN']) {
                fs.realpathSync.native = () => { throw Object.assign(new Error('fixture'), { code }); };
                const result = uploadsResolveReal(path.join(root, 'missing'), true);
                if (['ENOENT', 'ENOTDIR'].includes(code)) assert.equal(result.real, path.resolve(root, 'missing')); else assert.equal(result.failClosed, true, code);
            }
        } finally { fs.realpathSync.native = real; }
    });
    await check('resolve: 清单路径解析失败保持503，不悄悄漏一条', () => fixture(async u => {
        const f = makeGuard({ resolveReal: (p, strict) => strict && p.endsWith('file.txt') ? { failClosed: true } : uploadsResolveReal(p, strict) });
        try { await f.g.start(u.all); assert.equal(f.g.getReadiness().ready, false); assert.equal(call(f.g, '/collab/public.txt').status, 503); } finally { f.g.stop(); }
    }));
    await check('archive: 任意路径、编码或不存在文件一律403', async () => {
        const { g } = makeGuard();
        try { for (const p of ['/file.txt', '/missing/file', '/%ZZ']) assert.equal(call(g, p, true).status, 403); } finally { g.stop(); }
    });
}
function removePrivate(dir) {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, entry.name), s = fs.lstatSync(p);
        if (s.isSymbolicLink()) fs.rmdirSync(p); else if (s.isDirectory()) removePrivate(p); else fs.unlinkSync(p);
    }
    fs.rmdirSync(dir);
}
// 把观察点编译进临时服务入口。只记录调用顺序，不改正常分支、连接与返回值。
function observeColdStart(trace, mutation) {
    const fs = require('node:fs'), { pathToFileURL } = require('node:url');
    const assert = require('node:assert/strict'), server = process.argv[1];
    assert.match(process.env.SDH_INSTANCE, /^test-/);
    assert.equal(process.env.SDH_EXTERNAL, 'stub');
    require('node:module').registerHooks({
        load(url, context, nextLoad) {
            if (url !== pathToFileURL(server).href) return nextLoad(url, context);
            let source = fs.readFileSync(server, 'utf8').replace(/\r\n/g, '\n');
            const sys = 'sysbuildModule.initSchema();', guard = 'uploadsGuard.start(dbAllAsync);';
            const slots = [
                ["app.use('/uploads', uploadsGuard.middleware);", 'guard-middleware'],
                ["app.use('/uploads', express.static(UPLOAD_DIR));", 'static'],
                ["app.listen(PORT, '0.0.0.0', function onListening() {", 'listen'],
                [sys, 'sysbuild-init'], [guard, 'guard-load'],
                ['implObjectsModule.startBackground();', 'impl-background']
            ];
            if (mutation === 'order') {
                const pair = sys + '\n        ' + guard;
                assert.equal(source.split(pair).length, 2, '顺序变异应命中一处');
                source = source.replace(pair, guard + '\n        ' + sys);
            }
            if (mutation === 'legacy-table') {
                source = source.replace(guard, "db.run('CREATE TABLE task_tips(id INTEGER)');\n        " + guard);
            }
            for (const [anchor, label] of slots) {
                assert.equal(source.split(anchor).length, 2, 'U14 观察点 ' + label);
                source = source.replace(anchor, () => 'require("node:fs").appendFileSync(' + JSON.stringify(trace) + ', ' + JSON.stringify(label + '\n') + ');\n' + anchor);
            }
            return { format: 'commonjs', shortCircuit: true, source };
        }
    });
}

async function coldStart() {
    const empty = path.join(root, 'empty-source.db'), trace = path.join(root, 'startup.log'), observer = path.join(root, 'observe.cjs');
    const seed = await open(empty);
    const collaborationTables = ['collab_requests', 'collab_dev_plan_items', 'collab_attachments', 'collab_operation_logs'];
    try {
        await seed.run('PRAGMA user_version=0');
        if (!process.argv.includes('--u14-empty')) {
            // 全平台首次从零建库时协作表与其索引可能抢跑。模型中心冷启动只预置独立模块的空表定义。
            const source = await open(fx.DB_PATH);
            try {
                for (const name of collaborationTables) {
                    const [row] = await source.all("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", [name]);
                    assert.ok(row, '需要隔离实例的协作表定义 ' + name);
                    await seed.run(row.sql);
                }
            } finally { await source.close(); }
            const names = await seed.all("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name");
            assert.deepEqual(names.map(r => r.name), collaborationTables.slice().sort());
        }
    } finally { await seed.close(); }
    const mutation = process.argv.find(arg => arg.startsWith('--u14-mutation='))?.split('=')[1] || '';
    assert.ok(['', 'order', 'legacy-table'].includes(mutation), '未知 U14 变异');
    fs.writeFileSync(observer, '(' + observeColdStart.toString() + ')(' + JSON.stringify(trace) + ',' + JSON.stringify(mutation) + ')');
    // attempts 各自写独立时间线；如果启动器按已有 SQLITE_BUSY 策略重试，则观察最终启动的那个进程。
    const h = await startTestInstance({ sourceDbPath: empty, sourceEncryptionKey: null, resources: [], modules: 'all',
        nodeArgs: ['--require', observer], _hooks: { beforeSpawn: () => fs.writeFileSync(trace, '') } });
    try {
        await check('U14 冷库：保护中间件先于静态，监听后按 sysbuild → 保护加载 → 实现对象启动', async () => {
            assert.deepEqual(fs.readFileSync(trace, 'utf8').trim().split('\n'), ['guard-middleware','static','listen','sysbuild-init','guard-load','impl-background']);
        });
        await check('U14 冷库：服务就绪后任务四表与 task_tips 均不存在', async () => {
            const u = await open(h.dbPath);
            try {
                const tables = await u.all("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('task_pool','task_attachments','task_operation_logs','task_transfers','task_tips')");
                assert.deepEqual(tables, []);
                assert.deepEqual((await u.all("SELECT name FROM sqlite_master WHERE name IN ('data_models','users') ORDER BY name")).map(r => r.name), ['data_models','users']);
            } finally { await u.close(); }
        });
        await check('U14 冷库：未迁移就绪、旧附件缺表按空、archive 仍受保护', async () => {
            const r = await fetch(h.baseUrl + '/api/health/ready');
            assert.equal(r.status, 200);
            assert.deepEqual((await r.json()).modules.uploads_guard, {ready:true, code:null, migrated:false, entries:0, expected:null});
            assert.equal((await fetch(h.baseUrl + '/archive/missing')).status, 403);
            const u = await open(h.dbPath);
            let model, user;
            try {
                const created = await u.run("INSERT INTO data_models(table_name,layer,config_mode,status) VALUES ('c10_cold_model','DWD','standard','CREATED')");
                model = created.lastID;
                user = (await u.all("SELECT id,username,role,display_name FROM users WHERE status='active' ORDER BY id LIMIT 1"))[0];
                assert.ok(user, '冷库已建立可登录用户');
            } finally { await u.close(); }
            const token = require('jsonwebtoken').sign(user, h.jwtSecret, { expiresIn: '1m' });
            const attachment = await fetch(h.baseUrl + '/api/models/' + model + '/legacy-attachments/1', { headers: { Authorization: 'Bearer ' + token } });
            assert.equal(attachment.status, 404);
            assert.equal((await attachment.json()).code, 'MC_LEGACY_ATTACHMENT_NOT_FOUND');
        });
    } finally { await h.stop(); }
}

async function actualServer() {
    await check('HTTP: 本线未迁移临时实例的uploads_guard元数据与archive403', async () => {
        const r = await fetch(testEnv.env().baseUrl + '/api/health/ready'), b = await r.json();
        assert.equal(r.status, 200);
        assert.deepEqual(b.modules.uploads_guard, { ready: true, code: null, migrated: false, entries: 0, expected: null });
        assert.equal((await fetch(testEnv.env().baseUrl + '/archive/missing')).status, 403);
    });
    await check('HTTP: 迁移快照私有实例实际加载清单，403/200与就绪数量相符', async () => {
        const handle = await startTestInstance({ modules: 'all', _hooks: { beforeSpawn: async ({ dataDir }) => {
            const u = await open(path.join(dataDir, 'instance.db'));
            try {
                await initAccessSchema(u.run);
                await u.run('INSERT INTO mc_protected_paths VALUES (?, ?, ?)', ['private-model', 'dir', 'fixture:model']);
                await u.run('INSERT INTO mc_migrations (name, detail) VALUES (?, ?)', [MARKER, JSON.stringify({ protected_count: 1 })]);
            } finally { await u.close(); }
            for (const name of ['private-model', 'collab']) {
                const dir = path.join(dataDir, 'uploads', name); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'probe.txt'), 'ACCESS_FIXTURE');
            }
        } } });
        try {
            const r = await fetch(handle.baseUrl + '/api/health/ready'), b = await r.json();
            assert.equal(r.status, 200);
            assert.deepEqual(b.modules.uploads_guard, { ready: true, code: null, migrated: true, entries: 1, expected: 1 });
            const denied = await fetch(handle.baseUrl + '/uploads/private-model/probe.txt');
            assert.equal(denied.status, 403); assert(!(await denied.text()).includes('ACCESS_FIXTURE'));
            const allowed = await fetch(handle.baseUrl + '/uploads/collab/probe.txt');
            assert.equal(allowed.status, 200); assert.equal(await allowed.text(), 'ACCESS_FIXTURE');
            assert.equal((await fetch(handle.baseUrl + '/archive/probe.txt')).status, 403);
        } finally { await handle.stop(); }
    });
}
async function main() {
    await fx.ready();
    try {
        root = fs.mkdtempSync(path.join(testEnv.env().dataDir, 'access-unit-'));
        for (const name of ['tester/model_1', 'collab', 'issue-lite', 'quick-log', 'legacy-archive', 'sysbuild', 'incident']) fs.mkdirSync(path.join(root, name), { recursive: true });
        fs.writeFileSync(path.join(root, 'tester/model_1/one.sql'), 'SELECT 1');
        fs.writeFileSync(path.join(root, 'tester/file.txt'), 'private file');
        fs.symlinkSync(path.join(root, 'tester/model_1'), path.join(root, 'collab/link'), 'junction');
        await units();
        await actualServer();
        await coldStart();
        if (!fail) { removePrivate(root); assert(!fs.existsSync(root)); }
    } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-access-guard PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) { /* 失败保留原错误 */ } process.exitCode = 1; });

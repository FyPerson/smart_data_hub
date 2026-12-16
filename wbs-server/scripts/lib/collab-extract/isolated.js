'use strict';
// 独立进程一例，显式合成源，不使用检出中的库。只向自起实例发请求。
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');
const { createHash } = require('node:crypto');
const { setTimeout: sleep } = require('node:timers/promises');
const testEnv = require('../test-env');
const { startTestInstance } = require('../test-instance');
const fixtures = path.resolve(__dirname, '../../fixtures/collab-extract');
const read = name => fs.readFileSync(path.join(fixtures, name), 'utf8').replace(/\r\n/g, '\n');
const seed = JSON.parse(read('seed.json'));
const hash = b => createHash('sha256').update(b).digest('hex');

function createSource(file, kind) {
    assert(!fs.existsSync(file));
    const db = new DatabaseSync(file);
    try {
        for (const ddl of seed.schema) db.exec(ddl);
        db.exec(read('source.sql'));
        if (kind !== 'new') for (const ddl of seed.emptyBase) db.exec(ddl);
        if (kind === 'old' || kind === 'failed') {
            db.exec(seed.old);
            for (const ddl of seed.oldIndex) db.exec(ddl);
            if (kind === 'failed') {
                // 旧库中遗留的非法值。可走到旧索引重建后的抽样检查。
                db.exec('ALTER TABLE collab_quality_record ADD COLUMN record_kind TEXT');
                db.exec("INSERT INTO collab_requests(id,requester_dept,requester_name,request_type,description,deadline,created_by,created_by_name,developer_id,developer_name) VALUES(1,'fixture','test','ONE_OFF_EXPORT','bad record','2030-01-01',1,'admin',19,'dev')");
                db.exec("INSERT INTO collab_quality_record(collab_request_id, submitter_id, submitter_name, submitted_at,record_kind) VALUES(1,19,'Fixture','2026-01-01','bad')");
            }
        }
    } finally { db.close(); }
}

async function waitFor(f, label, ms = 12000) {
    const end = Date.now() + ms;
    do {
        const value = await f();
        if (value) return value;
        await sleep(60);
    } while (Date.now() < end);
    throw new Error('等待超时 ' + label);
}

function client(e) {
    const u = new URL(e.baseUrl);
    assert(e.selfStarted && !e.live && /^test-/.test(e.instance));
    assert(u.protocol === 'http:' && u.hostname === '127.0.0.1' && +u.port > 0 && +u.port !== 3000);
    assert(path.resolve(e.dbPath).startsWith(path.resolve(e.dataDir) + path.sep));
    return async (method, url, token, body, headers = {}) => {
        assert(/^\/api\//i.test(url));
        const h = { ...headers };
        if (token) h.Authorization = 'Bearer ' + token;
        if (body && !(body instanceof FormData) && !body[Symbol.asyncIterator]) {
            h['Content-Type'] = 'application/json';
            body = JSON.stringify(body);
        }
        const r = await fetch(e.baseUrl + url, {
            method, headers: h, body, duplex: 'half', redirect: 'error', signal: AbortSignal.timeout(60000)
        });
        const data = await r.text();
        return { status: r.status, body: data && /application\/json/.test(r.headers.get('content-type') || '') ? JSON.parse(data) : data,
            allow: r.headers.get('allow'), cors: r.headers.get('access-control-allow-methods') };
    };
}

async function isolated(kind, inspect) {
    assert(['new','old','failed','flow'].includes(kind));
    assert(!Object.entries(process.env).some(([k,v]) => v && /^TEST_(?:BASE_URL|INSTANCE|DB_PATH|JWT_SECRET|TARGET)$/.test(k)), '禁止接入现有实例');
    const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'c196-source-'));
    const file = path.join(temp, 'fixture.db');
    let db, first;
    try {
        createSource(file, kind);
        let sourceDbPath=file, cold;
        if (kind === 'new') {
            // #127 新建空协作库首次建索引可能早于建表。先让真实进程退出，保留本次库供下一实例复制。
            first=await startTestInstance({sourceDbPath:file,sourceEncryptionKey:null,waitFor:'identity'});
            assert(first.instance.startsWith('test-') && first.port !== 3000);
            await waitFor(()=>{
                try { process.kill(first.pid,0);return false; }
                catch(e){if(e.code!=='ESRCH')throw e;return true;}
            },'空库首启进程自然结束（#127）');
            const failures=fs.readFileSync(first.logFile,'utf8').split(/\r?\n/).filter(l=>l.includes('Uncaught Exception'));
            const errors=failures.map(l=>{
                const hit=l.match(/SQLITE_ERROR: no such table: (?:main\.)?(collab_(?:requests|attachments|dev_plan_items|operation_logs))\b/);
                assert(hit,'非 #127 的启动错误');return hit[1];
            });
            assert(errors.length>0,'首启退出原因缺失');
            cold={failure:'#127',tables:errors.sort()};
            sourceDbPath=first.dbPath;
        }
        await testEnv.ready({ sourceDbPath, sourceEncryptionKey:null,
            modules:kind === 'failed' ? ['core'] : ['core','issue','issue_lite','collab_dualcheck'] });
        const e = testEnv.env(), request = client(e);
        const v = (await request('GET','/api/version')).body;
        assert.deepEqual([v.mode,v.instance,v.external,v.background],['isolated',e.instance,'stub','off']);
        db = new DatabaseSync(e.dbPath);
        db.exec('PRAGMA busy_timeout=5000');
        const all = (sql,...args) => db.prepare(sql).all(...args);
        const log = () => fs.readFileSync(e.logFile,'utf8').replace(/\r\n/g,'\n');
        const health = async () => (await request('GET','/api/health/ready')).body.modules.collab_dualcheck;
        const state = await waitFor(async () => {
            const s = await health();
            return (s.ready || s.code === 'INIT_FAILED') && s;
        }, '双校验初始化');
        assert.equal(state.ready,kind !== 'failed');
        const tokens = {};
        for (const [name,id] of Object.entries({ admin:1, viewer:2, contact:3, dev:19 })) tokens[name] = await testEnv.signToken(id);
        const result=await inspect({ e, db, request, state, health, all, log, tokens, version:v.commit });
        if(cold)result.cold=cold;
        return result;
    } finally {
        try { if (db) db.close(); } finally {
            try { await testEnv.teardown(); } finally { if(first)await first.stop(); }
            for (const ext of ['','-wal','-shm','-journal']) if (fs.existsSync(file+ext)) fs.unlinkSync(file+ext);
            fs.rmdirSync(temp);
        }
    }
}
module.exports = { fixtures, read, seed, hash, isolated, waitFor, finish:testEnv.finish };

'use strict';

// C6b: real isolated HTTP contract. With --mutation=ownership|stale|viewer, run the same
// assertions against one in-memory source substitution mounted on another local temporary server.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { randomUUID } = require('node:crypto');
const { createRequire } = require('node:module');
const express = require('express');
const fx = require('./_test-fixture');
const testEnv = require('./lib/test-env');
const { listenOnSafePort } = require('./lib/listen-safe-port');
const { fetchRecordsByModelIds } = require('../routes/model-center/acceptance');

const RESOURCE = '/api/my-workspace/models';
const MUTATIONS = {
    ownership: [".filter(model => isResponsible(user, model))", ""],
    stale: ["if (model.status === 'ONLINE' && !needsRecheck) continue;", ""],
    viewer: ["authenticateToken, requireNonViewer, async", "authenticateToken, async"],
};

let passed = 0;
function check(name, fn) {
    try { fn(); } catch (error) { throw new Error('FAIL ' + name + ': ' + error.message); }
    passed++;
    console.log('PASS ' + name);
}

function run(db, sql, values = []) {
    return new Promise((resolve, reject) => db.run(sql, values, function (error) {
        if (error) reject(error);
        else resolve(this.lastID);
    }));
}
function all(db, sql, values = []) {
    return new Promise((resolve, reject) => db.all(sql, values, (error, rows) => {
        if (error) reject(error);
        else resolve(rows);
    }));
}

async function seed(db, keys) {
    const nonce = 'c6_' + randomUUID().replaceAll('-', '');
    const roles = { owner: 'user', other: 'user', admin: 'admin', publisher: 'publisher', viewer: 'viewer' };
    const people = {};
    for (const [key, role] of Object.entries(roles)) {
        const username = nonce + '_' + key;
        const display_name = key === 'owner' ? '' : username;
        const id = await run(db, 'INSERT INTO users(username,password,display_name,role,status) VALUES(?,?,?,?,?)',
            [username, 'fixture-unused', display_name, role, 'active']);
        keys.users.push(id);
        people[key] = { id, role, username, display_name, token: await testEnv.signToken(id) };
    }
    const { owner, other, admin, publisher, viewer } = people;
    const models = {};
    async function model(key, status, tech, creator, extras = {}) {
        const { deleted = 0, companion = null, updated = '2026-11-10 12:00:00', biz = null } = extras;
        const id = await run(db, 'INSERT INTO data_models(layer,table_name,table_comment,status,tech_owner,created_by_id,config_rev,is_deleted,companion_of,updated_at,biz_owner) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            ['ODS', nonce + '_' + key, 'C6 fixture', status, tech, creator.id, 2, deleted, companion, updated, biz]);
        keys.models.push(id);
        models[key] = id;
        return id;
    }
    await model('technical', 'DEVELOPING', ' ' + owner.username.toUpperCase() + ' ', other);
    await model('creator', 'CREATED', other.username, owner);
    const stale = await model('stale', 'ONLINE', owner.username, owner, { updated: '2026-11-09 12:00:00' });
    const passes = await model('current', 'ONLINE', owner.username, owner);
    const fails = await model('failed', 'ONLINE', owner.username, owner);
    await model('unverified', 'ONLINE', owner.username, owner);
    await model('offline', 'OFFLINE', owner.username, owner);
    await model('deleted', 'CREATED', owner.username, owner, { deleted: 1 });
    await model('companion', 'DEVELOPING', owner.username, owner, { companion: stale });
    await model('business', 'CREATED', other.username, other, { biz: owner.username });
    await model('admin', 'CREATED', other.username, admin);
    await model('publisher', 'DEVELOPING', other.username, publisher);
    await model('viewer', 'DEVELOPING', viewer.username, viewer);
    for (const [id, rev, result] of [[stale, 1, 'pass'], [passes, 2, 'pass'], [fails, 1, 'pass'], [fails, 2, 'fail']]) {
        await run(db, 'INSERT INTO model_test_records(model_id,table_name,config_rev,overall_result,detail_json,test_time,test_user) VALUES(?,?,?,?,?,?,?)',
            [id, 'fixture', rev, result, '{}', '2026-11-10 12:30:00', 'fixture']);
    }
    return { people, models };
}

async function exercise(base, fixture) {
    async function read(user, query = '') {
        const headers = user ? { Authorization: 'Bearer ' + user.token } : {};
        const r = await fetch(base + RESOURCE + query, { headers });
        return { status: r.status, body: await r.json().catch(() => null) };
    }
    const { people, models } = fixture;
    const anon = await read();
    check('未登录 GET 返回 401', () => assert.equal(anon.status, 401));
    const viewer = await read(people.viewer);
    check('viewer 即使负责模型也返回 403', () => assert.equal(viewer.status, 403));
    const owner = await read(people.owner, '?user_id=' + people.admin.id);
    check('按本人归属和当前需复验状态筛选，按更新时间和 ID 排序', () => {
        assert.equal(owner.status, 200);
        assert.deepEqual(owner.body.models.map(row => row.id), [models.creator, models.technical, models.stale]);
    });
    const rows = owner.body.models;
    check('两种能力与当前版本需复验分别返回', () => {
        assert.deepEqual(rows.map(row => row.abilities), [
            { edit: true, operate: false }, { edit: true, operate: true }, { edit: true, operate: true },
        ]);
        assert.deepEqual(rows.map(row => row.needs_recheck), [false, false, true]);
    });
    check('响应仅投影名单需要的字段', () => {
        assert.deepEqual(Object.keys(owner.body), ['models']);
        for (const row of rows) assert.deepEqual(Object.keys(row).sort(),
            ['abilities', 'id', 'layer', 'needs_recheck', 'status', 'table_comment', 'table_name', 'updated_at']);
    });
    const admin = await read(people.admin);
    check('管理员只看到本人负责的模型，两种能力仍生效', () => {
        assert.equal(admin.status, 200);
        assert.deepEqual(admin.body.models.map(row => [row.id, row.abilities]), [[models.admin, { edit: true, operate: true }]]);
    });
    const publisher = await read(people.publisher);
    check('发布者本人创建的模型有编辑与验收上线能力', () => {
        assert.equal(publisher.status, 200);
        assert.deepEqual(publisher.body.models.map(row => [row.id, row.abilities]), [[models.publisher, { edit: true, operate: true }]]);
    });
}

async function mutantServer(db, fixture, variant) {
    const file = path.resolve(__dirname, '../routes/model-center/workspace-models.js');
    const source = fs.readFileSync(file, 'utf8');
    const [anchor, replacement] = MUTATIONS[variant];
    assert.equal(source.split(anchor).length, 2);
    const mod = { exports: {} };
    const compile = vm.runInThisContext('(function(require, module) {\n' + source.replace(anchor, replacement) + '\n})', { filename: file });
    compile(createRequire(file), mod);
    const app = express();
    app.use(mod.exports.createWorkspaceModelsRouter({
        writeLock: { scoped: () => (_tag, _write, read) => read() },
        all: (sql, values) => all(db, sql, values),
        readAcceptanceRecords: ids => fetchRecordsByModelIds(db, ids),
        authenticateToken: (req, res, next) => {
            req.user = Object.values(fixture.people).find(user => req.headers.authorization === 'Bearer ' + user.token);
            return req.user ? next() : res.sendStatus(401);
        },
        requireNonViewer: (req, res, next) => req.user.role === 'viewer' ? res.sendStatus(403) : next(),
        canEditModel: () => true, canOperateModel: () => false, logger: console,
    }));
    return listenOnSafePort(app);
}

function marks(ids) { return ids.map(() => '?').join(','); }
async function snapshot(db, ids) {
    const where = ' IN (' + marks(ids) + ') ORDER BY id';
    return {
        models: await all(db, 'SELECT * FROM data_models WHERE id' + where, ids),
        records: await all(db, 'SELECT * FROM model_test_records WHERE model_id' + where, ids),
    };
}

(async () => {
    await testEnv.ready();
    const { baseUrl, dbPath } = testEnv.env();
    let db, server, failure = 0;
    const keys = { models: [], users: [] };
    try {
        const variant = process.argv.find(arg => arg.startsWith('--mutation='))?.slice(11);
        if (variant && !Object.hasOwn(MUTATIONS, variant)) throw new Error('未知的 C6b 变异');
        db = await fx.openInstanceDb(dbPath);
        const fixture = await seed(db, keys);
        const before = await snapshot(db, keys.models);
        if (variant) server = await mutantServer(db, fixture, variant);
        await exercise(server ? 'http://127.0.0.1:' + server.address().port : baseUrl, fixture);
        const after = await snapshot(db, keys.models);
        check('GET 前后模型与验收记录逐列相等', () => assert.deepEqual(after, before));
    } catch (error) {
        console.error(error.message);
        failure = 1;
    } finally {
        try {
            if (server) await new Promise(resolve => server.close(resolve));
            if (db) {
                try {
                    if (keys.models.length) {
                        await run(db, 'DELETE FROM model_test_records WHERE model_id IN (' + marks(keys.models) + ')', keys.models);
                        await run(db, 'DELETE FROM data_models WHERE id IN (' + marks(keys.models) + ')', keys.models);
                    }
                    if (keys.users.length) await run(db, 'DELETE FROM users WHERE id IN (' + marks(keys.users) + ')', keys.users);
                } finally {
                    await new Promise((resolve, reject) => db.close(error => error ? reject(error) : resolve()));
                }
            }
        } finally {
            await testEnv.teardown();
        }
    }
    console.log('C6b PASS=' + passed + ' FAIL=' + failure);
    testEnv.finish(failure);
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

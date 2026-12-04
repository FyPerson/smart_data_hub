'use strict';

// C7: retirement HTTP contract on the real isolated server.
const assert = require('node:assert/strict');
const testEnv = require('./lib/test-env');

const RETIRED_STATISTICS = ['summary', 'trend', 'team', 'category', 'priority', 'hours'];
const TASK_MODEL_FIELDS = [
    'archived_task_count', 'developed_task_count', 'developing_task_count',
    'latest_active_task_id', 'latest_active_task_status', 'latest_active_task_owner', 'latest_active_task_owner_id',
];
const RETIRED_TASK_ROUTES = [
    'GET /api/pool',
    'POST /api/create',
    'POST /api/create/batch',
    'PUT /api/tasks/1/category',
    'PUT /api/tasks/1/remark',
    'GET /api/tasks/1',
    'POST /api/claim',
    'POST /api/submit',
    'POST /api/submit2',
    'GET /api/attachments/1',
    'GET /api/tasks/1/attachments',
    'GET /api/attachment-types',
    'POST /api/unclaim',
    'POST /api/withdraw',
    'GET /api/tasks/1/can-self-archive',
    'GET /api/models/1/archivable-task',
    'POST /api/confirm',
    'GET /api/tasks/1/review-info',
    'POST /api/delete',
    'POST /api/reopen',
    'POST /api/update',
    'PUT /api/tasks/1/notes',
    'POST /api/reset',
    'GET /api/tasks/1/operation-logs',
    'GET /api/transfers/pending',
    'GET /api/transfers/sent',
    'POST /api/transfers',
    'POST /api/transfers/1/accept',
    'POST /api/transfers/1/reject',
    'POST /api/transfers/1/cancel',
    'POST /api/tasks/1/assign',
    'POST /api/tasks/1/hold',
    'POST /api/tasks/1/resolve',
    'GET /api/tasks/1/downstream-deps',
    'POST /api/models/1/quick-submit',
    'GET /api/models/1/archived-tasks-count',
    'GET /api/models/1/archived-tasks',
    'GET /api/models/1/dev-status',
    'GET /api/task-tips',
    'GET /api/task-tips/all',
    'PUT /api/task-tips/1',
];

(async () => {
    await testEnv.ready();
    const { baseUrl } = testEnv.env();
    let pass = 0, fail = 0;
    async function check(name, run) {
        try {
            await run();
            console.log('PASS ' + name);
            pass++;
        } catch (error) {
            console.error('FAIL ' + name + ': ' + error.message);
            fail++;
        }
    }
    try {
        const token = await testEnv.signToken(1);
        const headers = { Authorization: 'Bearer ' + token };
        for (const key of RETIRED_TASK_ROUTES) {
            const [method, pathname] = key.split(' ');
            await check('旧任务路由退役 ' + key + ' → 404', async () => {
                const response = await fetch(baseUrl + pathname, { method, headers });
                assert.equal(response.status, 404);
                assert.deepEqual(await response.json(), { error: 'API endpoint not found', path: pathname });
            });
        }
        for (const suffix of RETIRED_STATISTICS) {
            const pathname = '/api/statistics/' + suffix;
            await check('旧统计退役 ' + pathname + ' → 404', async () => {
                const response = await fetch(baseUrl + pathname, { headers });
                await response.text();
                assert.equal(response.status, 404);
            });
        }
        for (const [name, field] of [['efficiency', 'modules'], ['efficiency/detail?module=collab', 'rows']]) {
            await check('保留效率统计 ' + name, async () => {
                const response = await fetch(baseUrl + '/api/statistics/' + name, { headers });
                assert.equal(response.status, 200);
                assert.ok(Array.isArray((await response.json())[field]));
            });
        }
        await check('两条旧模型读取退役', async () => {
            const ods = await fetch(baseUrl + '/api/models/ods-tables', { headers });
            const missingModel = await fetch(baseUrl + '/api/models/c7-no-such-model', { headers });
            assert.equal(ods.status, 404);
            assert.equal(missingModel.status, 404);
            assert.deepEqual(await ods.json(), await missingModel.json(), '旧路径只命中普通模型缺失语义');
            const downstream = await fetch(baseUrl + '/api/models/1/downstream-deps', { headers });
            assert.equal(downstream.status, 404);
            assert.deepEqual(await downstream.json(), { error: 'API endpoint not found', path: '/api/models/1/downstream-deps' });
        });
        await check('模型列表无七个旧任务字段，两条验收状态读取仍可用', async () => {
            const response = await fetch(baseUrl + '/api/models', { headers });
            assert.equal(response.status, 200);
            const rows = await response.json();
            assert.ok(Array.isArray(rows) && rows.length > 0, '需要一个模型作为正向对照');
            assert.ok(rows.every(row => TASK_MODEL_FIELDS.every(field => !Object.hasOwn(row, field))));
            const id = rows[0].id;
            const single = await fetch(baseUrl + '/api/models/' + id + '/validation-status', { headers });
            const batch = await fetch(baseUrl + '/api/models/validation-status/batch?ids=' + id, { headers });
            assert.equal(single.status, 200);
            assert.equal(batch.status, 200);
            const state = await single.json();
            const matching = (await batch.json())[id];
            assert.equal(typeof state.state, 'string');
            assert.equal(matching.state, state.state);
            assert.equal(matching.gatePass, state.gatePass);
        });
    } finally {
        await testEnv.teardown();
    }
    console.log('C7 HTTP PASS=' + pass + ' FAIL=' + fail);
    testEnv.finish(fail ? 1 : 0);
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

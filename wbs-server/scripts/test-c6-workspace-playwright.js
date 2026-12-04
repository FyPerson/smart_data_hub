'use strict';

// C6c: workspace replacement in a browser. --mutation=task-bootstrap reenables the
// eager pool request, --mutation=link changes the model destination.
const assert = require('node:assert/strict');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

const MODELS = '/api/my-workspace/models';
const OLD = ['/api/my-workspace', '/api/my-workspace/stats-detail'];
const TASK_API = /^\/api\/(?:pool(?:\/|$)|task-tips(?:\/|$)|transfers(?:\/|$)|tasks(?:\/|$)|models$|models\/[^/]+\/dev-status$)/;
const ROWS = [
    { id: 61, table_name: '<model>', table_comment: '待开发', layer: 'ODS', status: 'CREATED', needs_recheck: false, abilities: { edit: true, operate: false } },
    { id: 25, table_name: 'dim_ready', table_comment: null, layer: 'DIM', status: 'ONLINE', needs_recheck: true, abilities: { edit: true, operate: true } },
];
const MUTATIONS = {
    'task-bootstrap': ['/assets/js/app.js', 'if (workspaceHasOwnBootstrap) return;', "if (workspaceHasOwnBootstrap) { fetch('/api/pool'); return; }"],
    link: ['/assets/js/my-workspace.js', "'/Model_Workbench.html?id='", "'/Model_Center.html?id='"],
};
let passed = 0;
function check(label, condition) {
    assert.ok(condition, 'FAIL ' + label);
    passed++;
    console.log('PASS ' + label);
}

async function verifyWorkspace(browser, base, scenario, mutation) {
    const context = await browser.newContext();
    const requests = [];
    let attempts = 0, hits = 0;
    try {
        await context.addInitScript(() => {
            if (location.pathname === '/My_Workspace.html') localStorage.setItem('token', 'c6-fixture');
        });
        await context.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (url.origin !== base) return route.abort();
            if (mutation && url.pathname === mutation[0]) {
                const response = await route.fetch();
                const src = await response.text();
                if (src.split(mutation[1]).length !== 2) return route.fulfill({ status: 500, body: 'Anchor not unique' });
                hits++;
                return route.fulfill({ response, body: src.replace(mutation[1], mutation[2]) });
            }
            if (url.pathname === '/Model_Workbench.html' && route.request().isNavigationRequest()) {
                return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>model view fixture</title>' });
            }
            if (!url.pathname.startsWith('/api/')) return route.continue();
            requests.push(url.pathname);
            if (url.pathname === '/api/auth/me') return route.fulfill({ json: { id: 7, username: 'fixture', display_name: 'C6 fixture', role: 'admin' } });
            if (url.pathname === '/api/it-assets/me') return route.fulfill({ json: { level: 'write', expiring_count: 2 } });
            if (url.pathname === '/api/version') return route.fulfill({ json: { name: 'C6 fixture', version: '0' } });
            if (url.pathname === MODELS) {
                attempts++;
                if (scenario === 'retry' && attempts === 1) return route.fulfill({ status: 500, json: { error: 'fixture failure' } });
                return route.fulfill({ json: { models: scenario === 'empty' ? [] : ROWS } });
            }
            return route.fulfill({ json: [] });
        });
        const page = await context.newPage();
        const errors = [];
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + '/My_Workspace.html');
        const retry = page.getByRole('button', { name: '重试', exact: true });
        if (scenario === 'retry') {
            await retry.waitFor();
            check('模型接口失败显示可重试错误', (await page.locator('#workspaceModelMessage').innerText()).includes('加载失败'));
            await retry.click();
        }
        if (scenario === 'empty') {
            await page.getByText('暂无需要处理的模型', { exact: true }).waitFor();
            check('没有模型时显示空态', await page.locator('[data-workspace-model]').count() === 0);
        } else {
            await page.locator('[data-workspace-model="25"]').waitFor();
        }
        await page.locator('#itLedgerExpiryCard').waitFor();
        if (mutation) check('工作台变异只命中一次', hits === 1);
        check('工作台整页无旧任务请求', !requests.some(path => OLD.includes(path) || TASK_API.test(path)));
        check('工作台只做一次登录检查', requests.filter(path => path === '/api/auth/me').length === 1);
        check('资产到期卡保留，工作台没有任务池入口', (await page.locator('[data-it-expiry-count]').innerText()) === '2' &&
            await page.locator('a[href="/Task_Pool.html"]').count() === 0);
        check('旧任务卡和统计详情弹窗已退役', await page.locator('#claimedList, #statsDetailModal, .task-item').count() === 0);
        if (scenario !== 'empty') {
            const first = page.locator('[data-workspace-model="61"]');
            const second = page.locator('[data-workspace-model="25"]');
            check('按回包顺序展示且模型名作为文本', await page.locator('[data-workspace-model]').evaluateAll(items => items.map(item => item.dataset.workspaceModel).join(',')) === '61,25'
                && await first.getByRole('link', { name: '<model>', exact: true }).count() === 1);
            check('仅显示服务端给出的能力和需复验提示', await first.getByText('可编辑配置', { exact: true }).count() === 1
                && await first.getByText('可验收上线', { exact: true }).count() === 0
                && await second.getByText('可验收上线', { exact: true }).count() === 1
                && await second.getByText('当前版本需复验', { exact: true }).count() === 1);
            check('模型链接指向查看视角', await first.getByRole('link').getAttribute('href') === '/Model_Workbench.html?id=61&mode=view');
            await first.getByRole('link').click();
            await page.waitForURL(url => url.pathname === '/Model_Workbench.html');
            check('点击模型后落在查看页', new URL(page.url()).search === '?id=61&mode=view');
        }
        check('接口调用次数与重试一致', attempts === (scenario === 'retry' ? 2 : 1));
        check('浏览器无页面异常', errors.length === 0);
    } finally {
        await context.close();
    }
}

(async () => {
    await testEnv.ready();
    const base = testEnv.env().baseUrl;
    let browser, failure = 0;
    try {
        const variant = process.argv.find(arg => arg.startsWith('--mutation='))?.slice(11);
        if (variant && !Object.hasOwn(MUTATIONS, variant)) throw new Error('未知的 C6c 变异');
        const token = await testEnv.signToken(1);
        for (const path of OLD) {
            const response = await fetch(base + path, { headers: { Authorization: 'Bearer ' + token } });
            check(path + ' 已退役，授权请求返回 404', response.status === 404);
        }
        browser = await chromium.launch();
        if (variant) await verifyWorkspace(browser, base, 'rows', MUTATIONS[variant]);
        else for (const scenario of ['rows', 'empty', 'retry']) await verifyWorkspace(browser, base, scenario);
    } catch (error) {
        console.error(error.message);
        failure = 1;
    } finally {
        if (browser) await browser.close();
        await testEnv.teardown();
    }
    console.log('C6c PASS=' + passed + ' FAIL=' + failure);
    testEnv.finish(failure);
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

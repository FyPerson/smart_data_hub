'use strict';

// C7: surviving pages make no retired calls and old bookmarks use the login landing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

const PAGES = [
    'Asset_Center', 'Dashboard', 'Data_Collab', 'Data_Correction', 'Issue_Lite', 'Issue_Tracker',
    'IT_Ledger', 'Metrics', 'Model_Center', 'Model_Workbench', // 2026-12-11：Legacy_Archive 随历史台账归档页删除移出
    'Periodic_Fetch', 'Quick_Log', 'Statistics', 'Sys_Build', 'Sys_Iteration',
];
const TASK_REQUEST = /^\/api\/(?:(?:pool|tasks|transfers|task-tips|attachments|attachment-types|create|claim|submit2?|unclaim|withdraw|confirm|delete|reopen|update|reset)(?:\/|$)|models\/(?:ods-tables|[^/]+\/(?:archivable-task|archived-tasks(?:-count)?|dev-status|downstream-deps|quick-submit))$|statistics\/(?:summary|trend|team|category|priority|hours)$)/;
const SHIM = '/Task_Pool.html';
const LOGIN = '/login.html';
// 2026-12-04：非只读账号的登录落点由「我的工作台」改为系统迭代，工作台已拆除
const ITERATION = '/Sys_Iteration.html';
const STATISTICS = '/Statistics.html';
const CHART_URL = 'https://cdn.jsdelivr.net/npm/echarts@5.4.3/dist/echarts.min.js';

function serveStatisticsChart(route) {
    const script = fs.readFileSync(path.join(__dirname, 'fixtures', 'c7-echarts-5.4.3', 'echarts.min.js'));
    assert.equal(crypto.createHash('sha256').update(script).digest('hex'),
        '1156429a16a38cb8604dcc6518c19406d4226142d908f8edd2e3531443c54d19', 'ECharts 5.4.3 发行文件校验');
    return route.fulfill({ contentType: 'application/javascript', body: script });
}

async function waitForStatisticsChart(page) {
    await page.waitForFunction(() => {
        const container = document.getElementById('trendLineChart');
        if (!container || window.echarts?.version !== '5.4.3') return false;
        const chart = window.echarts.getInstanceByDom(container);
        if (!chart) return false;
        const option = chart.getOption();
        return !!container.querySelector('canvas') && chart.getWidth() > 0 &&
            (!!option?.series?.length || !!option?.title?.some(t => t.text === '暂无数据'));
    }, null, { timeout: 12000 });
}

async function visit(browser, base, token, pathname, returnLink) {
    const context = await browser.newContext();
    const requests = [], errors = [];
    try {
        if (token) await context.addInitScript(value => localStorage.setItem('token', value), token);
        await context.route('**/*', route => {
            const url = new URL(route.request().url());
            if (pathname === STATISTICS && url.href === CHART_URL) return serveStatisticsChart(route);
            if (pathname === '/Doc_Viewer.html' && url.href === 'https://cdn.jsdelivr.net/npm/marked/marked.min.js') {
                // 只替代返回按钮场景不会使用的 Markdown 渲染依赖。会话和落点仍用真实代码。
                return route.fulfill({ contentType: 'application/javascript', body: 'window.marked = { setOptions() {} };' });
            }
            return url.origin === base ? route.continue() : route.abort();
        });
        const page = await context.newPage();
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.origin === base && TASK_REQUEST.test(url.pathname)) requests.push(url.pathname);
        });
        page.on('pageerror', error => errors.push(error.message));
        await page.goto(base + pathname);
        if (returnLink) {
            await page.waitForFunction(({ text, href }) => Array.from(document.links).some(link =>
                link.textContent.trim() === text && link.getAttribute('href') === href), returnLink, { timeout: 12000 });
        } else {
            // 真实 /auth/me 驱动头像渲染。
            await page.locator('#userProfileArea .profile-name').waitFor({ timeout: 12000 });
        }
        if (pathname === STATISTICS) await waitForStatisticsChart(page);
        assert.equal(new URL(page.url()).pathname, pathname.split('?')[0]);
        assert.deepEqual(errors, []);
        assert.deepEqual(requests, [], '保留页面无退役请求：' + pathname);
        assert.equal(await page.locator('a[href="/Task_Pool.html"]').count(), 0, '站内无任务池链接');
        if (pathname.includes('?taskId=')) assert.equal(new URL(page.url()).searchParams.get('taskId'), '1');
    } finally {
        await context.close();
    }
}

async function visitOldBookmark(browser, base, token, expected, mutate) {
    const context = await browser.newContext();
    try {
        if (token) await context.addInitScript(value => localStorage.setItem('token', value), token);
        let mutationHits = 0;
        await context.route('**/*', async route => {
            const url = new URL(route.request().url());
            if (expected === STATISTICS && url.href === CHART_URL) return serveStatisticsChart(route);
            if (url.origin !== base) return route.abort();
            if (!mutate || url.pathname !== SHIM) return route.continue();
            const response = await route.fetch();
            const source = await response.text();
            const anchor = "location.replace('/login.html')";
            assert.equal(source.split(anchor).length, 2, '跳转替身只替换一个目标');
            mutationHits++;
            return route.fulfill({ response, body: source.replace(anchor, "location.replace('/Statistics.html')") });
        });
        const page = await context.newPage();
        const navigations = [], retired = [], shimSubrequests = [];
        page.on('framenavigated', frame => {
            if (frame === page.mainFrame()) navigations.push(new URL(frame.url()).pathname);
        });
        page.on('request', request => {
            const url = new URL(request.url());
            if (url.origin === base && TASK_REQUEST.test(url.pathname)) retired.push(url.pathname);
            if (request.resourceType() !== 'document' && new URL(request.frame().url()).pathname === SHIM) {
                shimSubrequests.push(url.pathname);
            }
        });
        await page.goto(base + SHIM + '?taskId=1', { waitUntil: 'commit' });
        await page.waitForURL(url => token
            ? [ITERATION, STATISTICS].includes(url.pathname)
            : url.pathname === LOGIN, { waitUntil: 'domcontentloaded' });
        if (token) await page.locator('#userProfileArea .profile-name').waitFor({ timeout: 12000 });
        if (expected === STATISTICS) await waitForStatisticsChart(page);
        if (mutate) assert.equal(mutationHits, 1, '变异命中一次');
        assert.equal(new URL(page.url()).pathname, expected, '旧任务书签按身份落到正确页面');
        assert.equal(new URL(page.url()).search, '', '旧任务参数未传入落点');
        assert.deepEqual(navigations, token ? [SHIM, LOGIN, expected] : [SHIM, LOGIN], '先经登录页');
        assert.deepEqual(shimSubrequests, [], '过渡页没有脚本或接口请求');
        assert.deepEqual(retired, [], '整个导航没有退役请求');
    } finally {
        await context.close();
    }
}

(async () => {
    await testEnv.ready();
    const mutation = process.argv.includes('--mutation=shim');
    const { baseUrl } = testEnv.env();
    let browser, pass = 0, fail = 0;
    try {
        browser = await chromium.launch();
        const cases = [];
        if (!mutation) {
            const token = await testEnv.signToken(1);
            const paths = PAGES.map(page => '/' + page + '.html');
            paths.push('/Model_Center.html?taskId=1');
            for (const pathname of paths) cases.push([pathname, () => visit(browser, baseUrl, token, pathname)]);
            for (const pathname of ['/admin.html', '/Domain_Manager.html']) {
                cases.push([pathname + ' 返回系统迭代', () => visit(browser, baseUrl, token, pathname, { text: '返回系统迭代', href: ITERATION })]);
            }
            const documentRoles = [
                ['普通账号', await testEnv.signToken(3), ITERATION],
                ['viewer', await testEnv.signToken(2), STATISTICS],
                ['未登录', null, LOGIN],
            ];
            for (const [role, roleToken, href] of documentRoles) {
                cases.push(['文档中心 ' + role + ' 返回首页', () => visit(browser, baseUrl, roleToken, '/Doc_Viewer.html', { text: '返回首页', href })]);
            }
        }
        const roles = [['普通账号', await testEnv.signToken(3), ITERATION]];
        if (!mutation) roles.push(['viewer', await testEnv.signToken(2), STATISTICS], ['未登录', null, LOGIN]);
        for (const [role, token, expected] of roles) {
            cases.push([role + ' 旧任务书签 → ' + expected, () => visitOldBookmark(browser, baseUrl, token, expected, mutation)]);
        }
        for (const [label, run] of cases) {
            try {
                await run();
                pass++;
                console.log('PASS ' + label);
            } catch (error) {
                fail++;
                console.error('FAIL ' + label + ' ' + error.message);
            }
        }
    } finally {
        if (browser) await browser.close();
        await testEnv.teardown();
    }
    console.log('C7 browser PASS=' + pass + ' FAIL=' + fail);
    testEnv.finish(fail ? 1 : 0);
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

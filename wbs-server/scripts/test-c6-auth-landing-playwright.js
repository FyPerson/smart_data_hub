'use strict';

// C6a: run on an isolated instance. --mutation=<page file key> restores that page's old destination.
// --lifecycle exercises the pending auth check on a discarded document, and the live failure control.
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

const DENIALS = [
    { page: '/admin.html', source: '/assets/js/admin.js', anchor: 'signedInLanding(user.role);', api: /^\/api\/(?:users|admin\/users)\b/ },
    { page: '/Domain_Manager.html', source: '/assets/js/domain_manager.js', anchor: 'signedInLanding(user.role);', api: /^\/api\/domains\b/ },
    { page: '/Legacy_Archive.html', source: '/Legacy_Archive.html', anchor: 'signedInLanding(currentUser.role);', api: /^\/api\/legacy-archive\// },
    { page: '/Periodic_Fetch.html', source: '/Periodic_Fetch.html', anchor: 'signedInLanding(currentUser.role);', api: /^\/api\/(?:periodic|source-connections)/ },
    { page: '/Quick_Log.html', source: '/Quick_Log.html', anchor: 'signedInLanding(currentUser.role);', api: /^\/api\/quick-logs\b/ },
];
const LANDINGS = ['/My_Workspace.html', '/Statistics.html', '/Task_Pool.html'];
let passed = 0;
function check(name, ok) {
    if (!ok) throw new Error('FAIL ' + name);
    passed++;
    console.log('PASS ' + name);
}

async function usingPage(browser, base, start, role, opts, exercise) {
    const context = await browser.newContext();
    const user = { id: 7, username: 'c6-fixture', display_name: 'C6 fixture', role };
    const state = { dialogs: [], api: [], errors: [], applied: 0, rejectAuth: false };
    try {
        await context.addInitScript(({ from, token }) => {
            if (token && location.pathname === from) localStorage.setItem('token', token);
        }, { from: start, token: opts.token });
        await context.route('**/*', async route => {
            const request = route.request();
            const url = new URL(request.url());
            if (url.origin !== base) return route.abort();
            const pathname = url.pathname;
            if (opts.mutant && pathname === opts.mutant.source) {
                const response = await route.fetch();
                const source = await response.text();
                const anchor = opts.mutant.anchor;
                if (source.split(anchor).length !== 2) {
                    return route.fulfill({ status: 500, body: 'C6 mutation anchor not unique' });
                }
                state.applied++;
                return route.fulfill({ response, body: source.replace(anchor, "'/Task_Pool.html';") });
            }
            if (request.isNavigationRequest() && pathname !== start && LANDINGS.includes(pathname)) {
                return route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>C6 landing</title>' });
            }
            if (!pathname.startsWith('/api/')) return route.continue();
            state.api.push(pathname);
            if (pathname === '/api/auth/me') {
                if (state.rejectAuth) return route.abort('failed');
                return route.fulfill({ status: opts.expired ? 401 : 200, json: user });
            }
            if (pathname === '/api/auth/login') return route.fulfill({ json: { user, token: 'c6-signed-in' } });
            if (pathname === '/api/version') return route.fulfill({ json: { name: 'C6 fixture', version: '0' } });
            return route.fulfill({ json: [] });
        });
        const page = await context.newPage();
        page.on('dialog', dialog => {
            state.dialogs.push(dialog.message());
            return dialog.accept();
        });
        page.on('console', message => {
            if (message.type() === 'error') state.errors.push(message.text());
        });
        await exercise(page, state);
    } finally {
        await context.close();
    }
}

async function reachedLanding(page, from) {
    await page.waitForURL(url => url.pathname !== from && LANDINGS.includes(url.pathname), { timeout: 5000 });
    return new URL(page.url()).pathname;
}

async function verifyDenial(browser, base, item, role, mutant) {
    await usingPage(browser, base, item.page, role, { token: 'c6-session', mutant }, async (page, state) => {
        await page.goto(base + item.page, { waitUntil: 'commit' });
        const landing = await reachedLanding(page);
        check(item.page + ' ' + role + ' 拒绝提示先于落点', state.dialogs.some(message => message.includes('管理员权限')));
        if (mutant) check(item.page + ' 变异命中一次', state.applied === 1);
        const expected = role === 'viewer' ? '/Statistics.html' : '/My_Workspace.html';
        check(item.page + ' ' + role + ' 权限不足回跳到 ' + expected + '（实得 ' + landing + '）', landing === expected);
        check(item.page + ' ' + role + ' 拒绝后不发本页业务请求', !state.api.some(pathname => item.api.test(pathname)));
    });
}

async function verifyLogin(browser, base) {
    for (const [role, expected] of [
        ['admin', '/My_Workspace.html'], ['publisher', '/My_Workspace.html'],
        ['user', '/My_Workspace.html'], ['viewer', '/Statistics.html'],
    ]) {
        await usingPage(browser, base, '/login.html', role, {}, async page => {
            await page.goto(base + '/login.html');
            await page.locator('#username').fill('c6-fixture');
            await page.locator('#password').fill('fixture');
            await page.locator('#loginBtn').click();
            check(role + ' 表单登录落点', await reachedLanding(page) === expected);
            check(role + ' 表单登录保留会话', await page.evaluate(() => localStorage.getItem('token')) === 'c6-signed-in');
        });
        await usingPage(browser, base, '/login.html', role, { token: 'c6-session' }, async page => {
            await page.goto(base + '/login.html', { waitUntil: 'commit' });
            check(role + ' 有效会话重开登录页落点', await reachedLanding(page) === expected);
        });
    }
    await usingPage(browser, base, '/login.html', 'viewer', { token: 'c6-expired', expired: true }, async page => {
        await page.goto(base + '/login.html');
        await page.waitForFunction(() => !localStorage.getItem('token'));
        check('失效会话停留登录页并删除 token', new URL(page.url()).pathname === '/login.html');
    });
    await usingPage(browser, base, '/My_Workspace.html', 'viewer', { token: 'c6-session' }, async (page, state) => {
        await page.goto(base + '/My_Workspace.html', { waitUntil: 'commit' });
        check('viewer 直达工作台回统计中心', await reachedLanding(page, '/My_Workspace.html') === '/Statistics.html');
        check('viewer 直达工作台无工作台数据请求', !state.api.some(pathname => pathname.startsWith('/api/my-workspace')));
    });
    await usingPage(browser, base, '/My_Workspace.html', 'user', {}, async page => {
        await page.goto(base + '/My_Workspace.html', { waitUntil: 'commit' });
        await page.waitForURL(url => url.pathname === '/login.html');
        check('未登录直达工作台回登录页', new URL(page.url()).pathname === '/login.html');
    });
}

async function verifyAuthLifecycle(browser, base) {
    for (const leaving of [true, false]) {
        await usingPage(browser, base, '/Model_Center.html', 'user', { token: 'c6-session' }, async (page, state) => {
            await page.goto(base + '/Model_Center.html');
            await page.waitForFunction(() => currentUser?.id === 7);
            state.rejectAuth = true;
            const result = await page.evaluate(async leaving => {
                const pending = checkAuth();
                if (leaving) window.dispatchEvent(new PageTransitionEvent('pagehide'));
                return pending;
            }, leaving);
            check('认证请求失败返回 false', result === false);
            if (leaving) {
                check('#244 离页后认证失败不报认证错误', !state.errors.some(message => message.includes('认证检查失败')));
                check('#244 离页后认证失败保留会话', await page.evaluate(() => localStorage.getItem('token')) === 'c6-session');
            } else {
                await page.waitForURL(url => url.pathname === '/login.html');
                check('#244 在页的真实网络错误仍有认证失败记录', state.errors.some(message => message.includes('认证检查失败')));
                check('#244 在页认证失败遵循原登出策略', await page.evaluate(() => !localStorage.getItem('token')));
            }
        });
    }
}

(async () => {
    await testEnv.ready();
    const base = testEnv.env().baseUrl;
    let browser;
    let failure = 0;
    try {
        const mutationArg = process.argv.find(arg => arg.startsWith('--mutation='));
        const mutant = mutationArg && DENIALS.find(item => item.page.slice(1, -5) === mutationArg.slice(11));
        const lifecycleOnly = process.argv.includes('--lifecycle');
        if (mutationArg && !mutant) throw new Error('未知的 C6a 变异');
        browser = await chromium.launch();
        if (mutant) await verifyDenial(browser, base, mutant, 'user', mutant);
        else if (lifecycleOnly) await verifyAuthLifecycle(browser, base);
        else {
            await verifyLogin(browser, base);
            for (const item of DENIALS) {
                for (const role of ['user', 'viewer']) await verifyDenial(browser, base, item, role);
            }
            await verifyAuthLifecycle(browser, base);
        }
    } catch (error) {
        failure = 1;
        console.error(error.message);
    } finally {
        if (browser) await browser.close();
        await testEnv.teardown();
    }
    console.log('C6a PASS=' + passed + ' FAIL=' + failure);
    testEnv.finish(failure);
})().catch(error => {
    console.error(error.message);
    process.exitCode = 1;
});

'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const HOME = '第六步首页单次读取与本人默认落点';
const DRAWER = '第六步阶段卡片抽屉、上传期路由与生效章';
const LEGACY = '第六步旧链接路由优先级和项目边界';
const VISUAL = '第六步四角色和三个宽度的终态走查';

function homeAndDrawerCases({ people, api, project, pageFor, visit, env, sql, suffix, options, target }) {
    return [[HOME, async () => {
        const title = '首页计数与落点走查_' + suffix;
        const pid = await project(title);
        const username = 'sbui_home_reader_' + suffix;
        await sql(env.dbPath, 'INSERT INTO users(username,password,display_name,role,status) VALUES (?,?,?,?,?)',
            [username, 'private-fixture', '首页走查成员', 'user', 'active']);
        const [reader] = await sql(env.dbPath, 'SELECT id,username,display_name,role FROM users WHERE username=?', [username]);
        await api(people.pm, 'POST', '/projects/' + pid + '/members', { user_id: reader.id, party_id: null }, 201);
        const idleName='待办筛选空闲对照_'+suffix;
        const idlePid=await project(idleName);
        await api(people.pm,'POST','/projects/'+idlePid+'/members',{user_id:reader.id,party_id:null},201);
        const holder = await pageFor(reader, options.mutation);
        try {
            const seen = [];
            const track = (request) => {
                const pathname = new URL(request.url()).pathname;
                if (pathname.startsWith('/api/sysbuild/')) seen.push(pathname);
            };
            holder.page.on('request', track);
            await visit(holder.page, '');
            await holder.page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
            holder.page.off('request', track);
            assert.deepStrictEqual(seen, ['/api/sysbuild/project-cards']);
            const card = holder.page.locator('article.sbui-project-card').filter({ hasText: title });
            await card.waitFor();
            assert.strictEqual(await card.locator('.sbui-action-strip').count(), 0);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            await api(people.pm, 'POST', '/nodes/' + plan.nodes[0].id + '/start', {});
            const ticket=await api(people.pm,'POST','/nodes/'+plan.nodes[0].id+'/tasks',{title:'本人待处理实测'},201);
            await api(people.pm,'POST','/tasks/'+ticket.task.id+'/judge',{expected_rev:ticket.task.rev,disposition:'now',
                kind:'bug',scope_impact:'in_scope',route:'dev',assignee_user_id:reader.id});
            await target('step6-default-view', async () => {
                await visit(holder.page, '');
                await holder.page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
                await holder.page.locator('.sbui-guide-banner').getByText('本人待处理实测').waitFor();
                await card.locator('.sbui-action-strip').getByText('本人待处理实测').waitFor();
            });
            const filter=holder.page.getByRole('button',{name:/有待办的项目/});
            const idle=holder.page.locator('article.sbui-project-card').filter({hasText:idleName});
            await idle.waitFor();
            assert.strictEqual(await filter.count(),1);
            assert.strictEqual(await holder.page.getByRole('button',{name:'仅看需我处理',exact:true}).count(),0);
            await filter.click();
            await idle.waitFor({state:'hidden'});
            await card.waitFor();
            await filter.click();
            await idle.waitFor();
            await target('step6-explicit-home', async () => {
                await card.locator('.sbui-action-strip a').click();
                await holder.page.locator('.sbui-drawer').getByRole('heading', { name: '本人待处理实测', exact: true }).waitFor();
            });
        } finally {
            await holder.context.close();
        }
        const adminHolder = await pageFor(people.admin, options.mutation);
        try {
            await visit(adminHolder.page, '');
            await adminHolder.page.getByRole('heading', { name: '全部项目', exact: true }).waitFor();
            const projectCard = adminHolder.page.locator('article.sbui-project-card').filter({ hasText: title });
            await projectCard.waitFor();
            // F18：管理员（list_all）恢复「我参与的 / 全部项目」切换；切到「我参与的」后地址带 scope=mine，范围标签随之从「管理员视角 · 全平台共 N 个项目」变为「与你相关的 N 个项目」
            //   （本账号 people.admin 在页面上实际显示的标签就是「管理员视角」——页面按 actions.create_pm_required 判，其他可列全部项目的角色才显示「全部项目视角」；FB-2f 核过实际文案，注释无需再改）
            assert.strictEqual(await adminHolder.page.getByRole('link', { name: '我参与的', exact: true }).count(), 1, '[scope-switch-restored] 管理员应有「我参与的」切换');
            await adminHolder.page.getByText('管理员视角 · 全平台共', { exact: false }).waitFor();
            // FB-2f T19①：切换的行为——地址带 scope=mine、标题变「我的项目」、范围标签变化、该账号未参与的项目从列表消失；切回「全部项目」后重现
            await target('step6-scope-switch-mine', async () => {
                await adminHolder.page.getByRole('link', { name: '我参与的', exact: true }).click();
                await adminHolder.page.locator('nav.sbui-scope-switch a[aria-current="page"]').getByText('我参与的', { exact: true }).waitFor();
                await adminHolder.page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
                assert.ok(new URL(adminHolder.page.url()).hash.includes('scope=mine'), '地址应带 scope=mine，实际 ' + new URL(adminHolder.page.url()).hash);
                await adminHolder.page.locator('.sbui-badge').getByText('与你相关的', { exact: false }).waitFor();
                assert.strictEqual(await adminHolder.page.getByText('管理员视角', { exact: false }).count(), 0, '范围标签不再是「管理员视角」');
                assert.strictEqual(await projectCard.count(), 0, '该管理员没参与的项目不在「我参与的」里');
            });
            await target('step6-scope-switch-all', async () => {
                await adminHolder.page.getByRole('link', { name: '全部项目', exact: true }).click();
                await adminHolder.page.getByRole('heading', { name: '全部项目', exact: true }).waitFor();
                await projectCard.waitFor();
                assert.ok(new URL(adminHolder.page.url()).hash.includes('scope=all'), '地址应带 scope=all，实际 ' + new URL(adminHolder.page.url()).hash);
                await adminHolder.page.getByText('管理员视角 · 全平台共', { exact: false }).waitFor();
            });
        } finally {
            await adminHolder.context.close();
        }
    }], [DRAWER, async (page) => {
        const title = '阶段卡片和抽屉走查_' + suffix;
        const pid = await project(title);
        const projectPath = '/projects/' + pid;
        const call = (method, route, body, expected) => api(people.pm, method, route, body, expected);
        const plan = await call('GET', projectPath + '/plan');
        const node = plan.nodes.find((item) => item.template_key === 'p_initiation');
        const stageUrl = '#project=' + pid + '&tab=plan&node=' + node.id;
        const drawer = page.locator('.sbui-drawer');
        const card = (name) => page.locator('section.sbui-stage-card').filter({ has: page.getByRole('heading', { name, exact: true }) }).first();
        await visit(page, '#scope=mine');
        await page.getByRole('link', { name: title, exact: true }).click();
        await page.locator('.sbui-project-rail a[href$="&node=' + node.id + '"]').click();
        await page.waitForURL((url) => url.hash === stageUrl);
        // R2：立项依据与立项确认合并为紧凑卡「立项依据与确认」，上传表单改为抽屉里「新建立项依据」打开的弹窗，不再在卡片上内联。
        const basis = card('立项依据与确认');
        await target('step6-basis-drawer-only', async () => {
            await basis.waitFor();
            assert.strictEqual(await basis.locator('[type="file"]').count(), 0, '立项依据表单仅在抽屉');
        });
        // 阶段页的立项依据卡片上有直达新建入口（指向卡片抽屉，与「查看卡片」同一处）。
        await target('step6-basis-upload-entry', async () => {
            const entry = basis.getByRole('link', { name: '新建立项依据 →', exact: true });
            assert.strictEqual(await entry.count(), 1, '立项依据卡片缺少新建入口');
            assert.strictEqual(await entry.getAttribute('href'), await basis.getByRole('link', { name: '查看卡片', exact: true }).getAttribute('href'));
        });
        await basis.getByRole('link', { name: '新建立项依据 →', exact: true }).click(); // 从新建入口进抽屉（「查看卡片」由其它场景的 openStageCard 点击）
        // S3d：立项卡片抽屉必须由立项抽屉渲染；分流被破坏时 unifiedGateDrawer 开头直接抛错，抽屉不会出现。
        //   标题两个抽屉共用（stageCardTitle），所以再等一个只有 initiationGateDrawer 才画的按钮（sysbuild-content.js「新建立项依据」），
        //   即使以后那句抛错被删、分流又坏了，判红仍落在本标签上。用默认超时，不单独压短（预筛 S3d L1）。
        await target('step6-initiation-card-routed-to-initiation-drawer', async () => {
            await drawer.getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
            await drawer.getByRole('button', { name: '新建立项依据', exact: true }).waitFor();
        });
        await target('step6-drawer-tab-cycle', async () => {
            const first = drawer.getByRole('button', { name: '关闭抽屉', exact: true });
            // 抽屉里最后一个可聚焦元素（原为「填写无书面依据原因」按钮，该声明已取消）；取 DOM 顺序里最后一个可见的可聚焦项。
            const last = drawer.locator('button:visible, a[href]:visible, input:visible, select:visible, textarea:visible, summary:visible').last();
            await first.focus();
            await page.keyboard.press('Shift+Tab');
            assert.strictEqual(await last.evaluate((node) => document.activeElement === node), true);
            await page.keyboard.press('Tab');
            assert.strictEqual(await first.evaluate((node) => document.activeElement === node), true);
        });
        const currentHash = new URL(page.url()).hash;
        // 抽屉打开时背景命令不可交互、Tab 不会跑到背景（原在提交进行中检查；弹窗打开后背景被模态弹窗接管，改在弹窗打开前检查）。
        await target('step6-drawer-focus', async () => {
            // 页面上现有两处「更多」（项目头部、阶段头部），都必须在背景里不可交互。
            const more = page.locator('.sbui-project-more summary');
            assert.ok(await more.count() >= 1);
            assert.strictEqual(await more.evaluateAll((nodes) => nodes.every((node) => !!node.closest('[inert]'))), true, '抽屉打开时背景命令不可交互');
            await more.first().evaluate((node) => node.focus());
            await page.keyboard.press('Tab');
            assert.strictEqual(await page.evaluate(() => !!document.activeElement.closest('.sbui-drawer')), true);
        });
        await drawer.getByRole('button', { name: '新建立项依据', exact: true }).click();
        const basisDialog = page.locator('#sbuiDialog');
        await basisDialog.locator('[name="body"]').fill('立项依据卡片的真实上传');
        await basisDialog.locator('[name="files"]').setInputFiles({ name: '立项依据.txt', mimeType: 'text/plain', buffer: Buffer.from('立项依据卡片的真实上传') });
        let release;
        const gate = new Promise((resolve) => { release = resolve; });
        const url = '**/api/sysbuild/projects/' + pid + '/attachments/stage';
        const bindingUrl = '**/api/sysbuild/nodes/' + node.id + '/materials/initiation-basis/versions';
        let releaseBinding;
        const holdBinding = new Promise((resolve) => { releaseBinding = resolve; });
        const waitForUpload = async (route) => { await gate; await route.continue(); };
        await page.route(url, waitForUpload);
        await page.route(bindingUrl, async (route) => { await holdBinding; await route.continue(); });
        try {
            await Promise.all([
                page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/projects/' + pid + '/attachments/stage')),
                basisDialog.getByRole('button', { name: '保存立项依据', exact: true }).click(),
            ]);
            await basisDialog.locator('form[data-submitting="true"]').waitFor();
            const rail = page.locator('.sbui-project-rail');
            await rail.locator('a[href*="tab=members"]').evaluate((link) => link.click());
            assert.strictEqual(new URL(page.url()).hash, currentHash);
            await target('step6-drawer-kept', async () => {
                await page.evaluate(() => new Promise((resolve) => {
                    window.addEventListener('hashchange', () => resolve(), { once: true });
                    history.back();
                }));
                await page.waitForFunction((hash) => location.hash === hash, currentHash, { timeout: 2500 });
                await basisDialog.locator('form[data-submitting="true"]').waitFor();
                await page.evaluate(() => new Promise((resolve) => {
                    window.addEventListener('hashchange', () => resolve(), { once: true });
                    location.hash = '#help=1';
                }));
                await page.waitForFunction((hash) => location.hash === hash, currentHash, { timeout: 2500 });
                await basisDialog.locator('form[data-submitting="true"]').waitFor();
                await page.evaluate(() => new Promise((resolve) => {
                    Object.defineProperty(window, 'navigation', { value: undefined, configurable: true });
                    window.addEventListener('hashchange', () => resolve(), { once: true });
                    history.back();
                }));
                assert.strictEqual(new URL(page.url()).hash, currentHash);
                const binding = page.waitForRequest((request) => request.method() === 'POST' && request.url().endsWith('/nodes/' + node.id + '/materials/initiation-basis/versions'));
                release();
                await binding;
                await page.keyboard.press('Escape');
                assert.strictEqual(await drawer.isVisible(), true);
                await page.locator('.sbui-drawer-shade').evaluate((shade) => shade.click());
                assert.strictEqual(await drawer.isVisible(), true);
                // 提交进行中弹窗是模态的，抽屉上的按钮不可聚焦点击；用脚本点击验证「提交中关不掉抽屉」。
                await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).evaluate((button) => button.click());
                assert.strictEqual(new URL(page.url()).hash, currentHash);
            });
        } finally {
            release();
            releaseBinding();
        }
        await basisDialog.waitFor({ state: 'hidden' });
        await drawer.getByText('待发送立项通知', { exact: true }).waitFor();
        await page.unroute(url, waitForUpload);
        await page.unroute(bindingUrl);
        await target('step6-drawer-fallback-history', async () => {
            await page.evaluate(() => history.back());
            await drawer.waitFor({ state: 'hidden', timeout: 3000 });
            assert.strictEqual(new URL(page.url()).hash, stageUrl);
        });
        const material = (await call('GET', projectPath + '/materials')).materials.find((m) => m.node_id === node.id && m.material_key === 'initiation-basis');
        assert.strictEqual(material.versions.length, 1);
        const packageId = (await call('POST', projectPath + '/packages', { type: 'initiation' }, 201)).package.id;
        const versionId = (await call('POST', '/packages/' + packageId + '/versions', {}, 201)).version.id;
        await call('PATCH', '/package-versions/' + versionId, { snapshot_json: { text: '本项目实际立项依据', material_version_ids: [material.versions[0].id] } });
        await call('POST', '/package-versions/' + versionId + '/submit', {});
        const task = (await call('GET', '/package-versions/' + versionId + '/confirm-tasks')).tasks[0];
        const opened = await api(people.fixtureOwner, 'GET', '/confirm-tasks/' + task.task_id);
        await api(people.fixtureOwner, 'POST', '/confirm-tasks/' + task.task_id + '/decide', {
            revision_id: opened.revision.id, object_version_id: opened.task.object_version_id,
            decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm,
        });
        await page.reload({ waitUntil: 'domcontentloaded' });
        // R2：立项确认并入「立项依据与确认」一张卡，抽屉里没有「重新发起确认」（立项确认只经「发送通知」发起），原「立项重新发起 → v2 草稿」「已生效卡不把未批准新版显示为当前」两段删除，
        //   变异 fb2-effective-card-drops-effective-line（FB-2b 起由 step6-effective-card-shows-unapproved-as-current 改名，实际行为是删掉「已生效 vN（当前依据）」那一行）与 fb2-gate-card-done-ignores-pending 打在立项卡 compactGateCard 上，场景见 sysbuild-browser-step7.js 的「FB2 已生效后又发起新版时并列显示」；
        //   验收 / 结项卡（stageCardView 通用分支）的并列显示未配浏览器场景（需批次上线的夹具），列入待补。
        const confirmation = card('立项依据与确认');
        await confirmation.getByText('✓ 已完成', { exact: true }).waitFor();
        assert.strictEqual(await confirmation.getByRole('button', { name: /重新发起/ }).count(), 0);
        await confirmation.getByRole('link', { name: '查看卡片', exact: true }).click();
        await drawer.getByText('✓ 立项已完成', { exact: true }).waitFor();
        assert.strictEqual(await drawer.getByRole('button', { name: /重新发起/ }).count(), 0, '立项抽屉不提供重新发起确认');
    }]];
}

function handoffCases({ people, api, project, assignParty, pageFor, visit, suffix, options, target, out, env, sql, preparePairVersion, addBasis }) {
    const pmCall = (method, url, data, status) => api(people.pm, method, url, data, status);
    const projectHref = (id, tail) => '#project=' + id + (tail ? '&' + tail : '');
    const drawer = (page) => page.locator('.sbui-drawer');
    const rail = (page) => page.locator('.sbui-project-rail');
    async function rejectedAddress(page, href, message) {
        const address = new URL(href, env.baseUrl + '/Sys_Build.html');
        await page.goto(address.toString(), { waitUntil: 'domcontentloaded' });
        const notice = page.locator('#sbuiNotice .sbui-notice.error');
        if (message) await notice.filter({ hasText: new RegExp('^' + message + '$') }).waitFor();
        else await page.getByRole('heading', { name: '当前操作不可用', exact: true }).waitFor();
        assert.strictEqual(await drawer(page).count(), 0);
    }
    async function assertProjectReadDenial(page, href, paths) {
        const results = new Map();
        let complete;
        let timer;
        const settled = new Promise((resolve, reject) => {
            complete = resolve;
            timer = setTimeout(() => reject(new Error('部分项目读取没有结束：' + JSON.stringify(Object.fromEntries(results)))), 10000);
        });
        function record(url, outcome) {
            const path = new URL(url).pathname;
            if (!paths.includes(path) || results.has(path)) return;
            results.set(path, outcome);
            if (results.size === paths.length) complete();
        }
        const response = (item) => record(item.url(), { status: item.status() });
        const failed = (item) => record(item.url(), { error: item.failure()?.errorText });
        page.on('response', response);
        page.on('requestfailed', failed);
        try {
            await Promise.all([rejectedAddress(page, href), settled]);
            assert.ok([...results.values()].some((result) => result.status === 404), '浏览器须收到本项目的实际 404');
            for (const [path, result] of results) {
                if (result.status !== undefined) assert.strictEqual(result.status, 404, path);
                else assert.strictEqual(result.error, 'net::ERR_ABORTED', path);
            }
        } finally {
            clearTimeout(timer);
            page.off('response', response);
            page.off('requestfailed', failed);
        }
    }
    async function setParties(pid) {
        await assignParty(pid, 'demand', '库存管理需求部门', people.owner, people.delegate);
        // R3/R5：开发方只有「开发方负责人」一个角色（原领导 + 代表两人并成一人），本组的开发方操作者 people.outsider 就是该负责人。
        await assignParty(pid, 'dev', '系统开发组', people.outsider);
    }
    // 需求与计划确认有开发方负责人共同确认（任务不止一个）：按任务的必需确认人逐个找到账号确认；立项等单任务内容包仍只有一个任务。
    async function confirmVersion(id, person, submitOnly = false) {
        await pmCall('POST', '/package-versions/' + id + '/submit', {});
        const { tasks } = await pmCall('GET', '/package-versions/' + id + '/confirm-tasks');
        assert.ok(tasks.length >= 1);
        if (submitOnly) { assert.strictEqual(tasks.length, 1); return tasks[0].current_revision.id; }
        const versionView = await pmCall('GET', '/package-versions/' + id);
        const projectView = await pmCall('GET', '/projects/' + versionView.package.project_id);
        // LOW-2：任务数按包类型核精确数量——立项 = 1；需求与计划 = 需求方部门数 + 1（开发方负责人）；其余类型至少 1
        if (versionView.package.type === 'initiation') assert.strictEqual(tasks.length, 1, '立项确认任务数应为 1');
        else if (versionView.package.type === 'overall') assert.strictEqual(tasks.length, projectView.parties.filter((p) => p.side === 'demand').length + 1, '需求与计划确认任务数应为需求方部门数 + 1');
        const members = projectView.members;
        for (const item of tasks) {
            const member = members.find((m) => m.id === item.current_revision.required_member_id);
            const actor = Object.values(people).find((p) => p.id === member.user_id) || person;
            const task = await api(actor, 'GET', '/confirm-tasks/' + item.task_id);
            await api(actor, 'POST', '/confirm-tasks/' + item.task_id + '/decide', {
                revision_id: task.revision.id, object_version_id: task.task.object_version_id,
                decision: 'confirm', checkbox_text: task.checkbox_texts.confirm,
            });
        }
        return id;
    }
    async function makeVersion(pid, type, batch, content = '库存项目走查用的真实确认正文') {
        const packageBody = batch ? { type, batch_id: batch } : { type };
        const { package: pkg } = await pmCall('POST', '/projects/' + pid + '/packages', packageBody, 201);
        const { version: { id } } = await pmCall('POST', '/packages/' + pkg.id + '/versions', {}, 201);
        if (type === 'overall' || type === 'batch_accept') await preparePairVersion(pid, id, type);
        else await pmCall('PATCH', '/package-versions/' + id, { snapshot_json: { text: content } });
        return id;
    }
    // R2：立项必须带书面依据附件（无书面依据声明取消，服务端对 not-applicable 恒返回 409）：上传带附件的依据版本并选入草稿。
    async function prepareInitiation(pid, stage, text = '库存项目走查用的真实确认正文') {
        const basis = await addBasis(pid);
        const id = await makeVersion(pid, 'initiation', null, text);
        const saved = await pmCall('GET', '/package-versions/' + id);
        await pmCall('PATCH', '/package-versions/' + id, { snapshot_json: { ...saved.snapshot_json, text, material_version_ids: [basis.id] } });
        return id;
    }
    async function planRange(pid, nodePlan) {
        const { project: detail } = await pmCall('GET', '/projects/' + pid);
        const start = detail.created_at.slice(0, 10);
        const future = new Date(start + 'T00:00:00Z');
        future.setUTCDate(future.getUTCDate() + 10);
        const deadline = future.toISOString().slice(0, 10);
        const milestone = nodePlan.nodes.find((node) => node.is_golive_milestone);
        const closing = nodePlan.nodes.find((node) => node.template_key === 'p_closing');
        for (const node of [milestone, closing]) {
            await pmCall('POST', '/nodes/' + node.id + '/schedule',
                { kind: 'plan', planned_start: start, planned_end: deadline }, 201);
        }
        await confirmVersion(await makeVersion(pid, 'overall'), people.delegate);
        return { milestone, closing, deadline, batch: nodePlan.batches[0].id };
    }
    async function findBox(locator, width) {
        await locator.waitFor();
        await locator.evaluate(async (node) => { await Promise.all(node.getAnimations().map((animation) => animation.finished)); });
        const box = await locator.boundingBox();
        assert.ok(box.x >= 0 && box.x + box.width <= width + 1, JSON.stringify({ width, box }));
        return box;
    }
    async function snap(page, width, label) {
        await page.evaluate(() => window.scrollTo(0, 0));
        const app = page.locator('#sysbuildApp');
        assert.strictEqual(await app.evaluate((node) => node.scrollWidth > node.clientWidth + 1), false, label + ' 主区出现横向溢出');
        assert.strictEqual(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth + 1), false, label + ' 文档出现横向滚动');
        await page.screenshot({ path: path.join(out, 'step6-' + width + '-' + label + '.png'), animations: 'disabled' });
    }
    return [[LEGACY, async (page) => {
        const pid = await project('既有地址_' + suffix);
        const plan = await pmCall('GET', '/projects/' + pid + '/plan');
        const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
        const dev = plan.nodes.find((n) => n.template_key === 'b_dev');
        const record = (await pmCall('POST', '/projects/' + pid + '/entries',
            { type: 'note', node_id: node.id, title: '地址测试原登记', body: '地址测试的历史登记原文' }, 201)).entry;
        const material = (await pmCall('POST', '/nodes/' + node.id + '/materials/route-test/versions',
            { name: '地址测试材料', body: '地址测试保留的材料原文' }, 201)).version;
        const packageText = '旧通知准确到达的确认全文';
        const version = await prepareInitiation(pid, node, packageText);
        const confirmationRevision = await confirmVersion(version, people.fixtureOwner, true);
        const taskId = (await pmCall('GET', '/package-versions/' + version + '/confirm-tasks')).tasks[0].task_id;
        await target('step6-legacy-drawers', async () => {
            await visit(page, '?project=' + pid + '&tab=overview&version=' + version);
            await drawer(page).getByText(packageText, { exact: true }).waitFor();
            assert.strictEqual(await rail(page).locator('[aria-current="page"]').innerText(),'项目记录');
            assert.strictEqual(await page.locator('.sbui-record-tabs [aria-current="page"]').innerText(),'对方确认');
            await drawer(page).getByRole('button', { name: '关闭抽屉', exact: true }).click();
            await page.getByRole('heading', { name: '对方确认', exact: true }).waitFor();
            await visit(page, projectHref(pid, 'tab=other&material_version=' + material.id));
            await drawer(page).getByText('地址测试保留的材料原文', { exact: true }).waitFor();
            await drawer(page).getByRole('button', { name: '关闭抽屉', exact: true }).click();
            await page.getByRole('heading', { name: '材料版本与采纳依据', exact: true }).waitFor();
            await visit(page, projectHref(pid, 'entry=' + record.id));
            await drawer(page).getByText('地址测试的历史登记原文', { exact: true }).waitFor();
        });
        await target('step6-retired-before-detail', async () => {
            for (const tail of ['tab=items&entry=' + record.id, 'tab=history', 'tab=setup&step=3&entry=' + record.id, 'invitation=1', 'delegation=1', 'tab=unknown']) {
                await visit(page, projectHref(pid, tail));
                await page.getByRole('heading', { name: '节点推进', exact: true }).waitFor();
                assert.strictEqual(await drawer(page).count(), 0);
            }
        });
        const leader = await pageFor(people.fixtureOwner, options.mutation);
        try {
            await target('step6-revision-first', async () => {
                await visit(leader.page, '?project=' + pid + '&tab=materials&material_version=' + material.id + '&rev=' + confirmationRevision);
                await leader.page.getByRole('heading', { name: '本人作出决定', exact: true }).waitFor();
                await leader.page.getByText(packageText, { exact: true }).waitFor();
                assert.strictEqual(await drawer(leader.page).count(), 0);
            });
            await target('step6-task-first', async () => {
                await visit(leader.page, '?project=' + pid + '&tab=materials&material_version=' + material.id + '&task=' + taskId);
                await leader.page.getByRole('heading', { name: '本人作出决定', exact: true }).waitFor();
                await leader.page.getByText(packageText, { exact: true }).waitFor();
                assert.strictEqual(await drawer(leader.page).count(), 0);
            });
            await target('step6-direct-disallowed-tab', async () => {
                const reads = [];
                const track = (request) => { if (new URL(request.url()).pathname.endsWith('/send-intents')) reads.push(request.url()); };
                leader.page.on('request', track);
                try {
                    await visit(leader.page, projectHref(pid, 'tab=notifications'));
                    await leader.page.getByRole('heading', { name: '我在本项目中的身份', exact: true }).waitFor();
                    await leader.page.getByText('当前账号不能查看该项目页签。', { exact: true }).waitFor();
                    assert.strictEqual(await rail(leader.page).locator('a[href*="tab=notifications"]').count(), 0);
                    assert.deepStrictEqual(reads, []);
                } finally { leader.page.off('request', track); }
                await api(people.fixtureOwner, 'GET', '/projects/' + pid + '/send-intents', undefined, 403);
            });
        } finally { await leader.context.close(); }
        await visit(page, '?invitation=1');
        await page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
        await pmCall('POST', '/nodes/' + dev.id + '/cancel', { reason: '用历史地址查取消后的阶段' });
        await visit(page, projectHref(pid, 'tab=plan&node=' + dev.id));
        await page.getByRole('heading', { name: dev.name + ' · 已取消', exact: true }).waitFor();
        assert.strictEqual(await rail(page).locator('a[href*="node=' + dev.id + '"]').count(), 0);
        const other = await project('旧地址项目边界_' + suffix);
        const otherPlan = await pmCall('GET', '/projects/' + other + '/plan');
        const activeNode = plan.nodes.find(n=>n.template_key==='p_closing');
        await pmCall('POST', '/nodes/' + activeNode.id + '/start', {});
        const task = (await pmCall('POST', '/nodes/' + node.id + '/tasks', {title:'地址测试项目内任务'},201)).task;
        await rejectedAddress(page, projectHref(pid, 'tab=plan&node=' + otherPlan.nodes[0].id + '&card=initiation-basis'), '该节点不属于当前项目');
        await rejectedAddress(page, projectHref(pid, 'tab=plan&node=' + dev.id + '&card=initiation-basis'), '该卡片不属于当前阶段');
        await rejectedAddress(page, projectHref(other, 'tab=plan&work_task=' + task.id), '这条任务不属于当前项目阶段');
        assert.strictEqual(await page.getByText(task.title, { exact: true }).count(), 0);
        await rejectedAddress(page, projectHref(other, 'entry=' + record.id), '该登记不属于当前项目');
        assert.strictEqual(await page.getByText('地址测试的历史登记原文', { exact: true }).count(), 0);
        await rejectedAddress(page, projectHref(other, 'version=' + version), '该内容包版本不属于当前项目');
        assert.strictEqual(await page.getByText(packageText, { exact: true }).count(), 0);
        await rejectedAddress(page, projectHref(other, 'material_version=' + material.id), '该材料版本不属于当前项目');
        assert.strictEqual(await page.getByText('地址测试保留的材料原文', { exact: true }).count(), 0);
        // 退役的意见 ID 与真实任务可以同号，旧地址只能进入本项目概览。
        for (const destination of [pid,other]) {
            const fetched=[];
            const track=req=>{ const p=new URL(req.url()).pathname; if (/\/(?:tasks|opinions)\/\d+$/.test(p)) fetched.push(p); };
            page.on('request',track);
            try {
                await visit(page,projectHref(destination,'tab=opinions&opinion='+task.id));
                await page.getByRole('heading',{name:'节点推进',exact:true}).waitFor();
                assert.strictEqual(await drawer(page).count(),0);
                assert.deepStrictEqual(fetched,[],'已下线意见编号不能触发任务或意见详情读取');
                assert.strictEqual(await page.getByText(task.title,{exact:true}).count(),0);
            } finally {page.off('request',track);}
        }
        const member = (await pmCall('POST', '/projects/' + pid + '/members', { user_id: people.outsider.id, party_id: null }, 201)).member;
        const reads = ['', '/plan', '/materials'].map(tail => '/projects/' + pid + tail);
        const protectedReads = [...reads, '/projects/' + pid + '/tasks', '/tasks/' + task.id];
        for (const route of protectedReads) await api(people.outsider, 'GET', route);
        await pmCall('POST', '/members/' + member.id + '/remove', { reason: '核实项目资料不会继续显示给已移出成员' });
        for (const route of protectedReads) {
            const denied = await api(people.outsider, 'GET', route, undefined, 404);
            assert.strictEqual(denied.code, 'SYSBUILD_NOT_FOUND', route);
        }
        const outsider = await pageFor(people.outsider, options.mutation);
        try {
            await assertProjectReadDenial(outsider.page, projectHref(pid, 'invitation=1&entry=' + record.id), reads.map((route) => '/api/sysbuild' + route));
            assert.strictEqual(await outsider.page.getByRole('heading', { name: '节点推进' }).count(), 0);
            assert.strictEqual(await outsider.page.getByText('地址测试的历史登记原文', { exact: true }).count(), 0);
        } finally { await outsider.context.close(); }
    }], [VISUAL, async () => {
        const names = { pm: '李敏', owner: '陈洁', delegate: '赵倩', member: '王远', outsider: '周宁', fixtureOwner: '许宁', fixtureDelegate: '孙阳' };
        for (const [role, displayName] of Object.entries(names)) {
            await sql(env.dbPath, 'UPDATE users SET display_name=? WHERE id=?', [displayName, people[role].id]);
            people[role].display_name = displayName;
        }
        const title = '库存协同平台 · ' + suffix.slice(0, 4);
        const active = await project(title + ' · 进行中');
        const paused = await project(title + ' · 暂停');
        const closed = await project(title + ' · 已结项');
        for (const pid of [active, closed]) await setParties(pid);
        const activePlan = await pmCall('GET', '/projects/' + active + '/plan');
        const start = activePlan.nodes.find((node) => node.template_key === 'p_initiation');
        const development = activePlan.nodes.find((node) => node.template_key === 'b_dev');
        await confirmVersion(await prepareInitiation(active, start), people.owner);
        await planRange(active, activePlan);
        await pmCall('POST', '/nodes/' + development.id + '/start', {});
        const pendingTitle = '请负责人核对库存短信调整';
        const pendingItem = (await api(people.outsider,'POST','/nodes/'+development.id+'/tasks',{title:pendingTitle,body:'保留站内提醒，短信配套按后续范围决定。'},201)).task;
        const pending = pendingItem.id;
        const classified=await pmCall('POST','/tasks/'+pending+'/judge',{expected_rev:pendingItem.rev,kind:'improvement',scope_impact:'decrease',disposition:'now'});
        assert.ok(classified.task.confirm_rounds.some(r=>r.status==='pending'));
        const pausedPlan = await pmCall('GET', '/projects/' + paused + '/plan');
        await pmCall('POST', '/nodes/' + pausedPlan.nodes.find((n) => n.template_key === 'b_dev').id + '/start', {});
        await api(people.admin, 'POST', '/projects/' + paused + '/status', { to: 'paused', reason: '演示暂缓后恢复前的阶段状态' });
        const closedPlan = await pmCall('GET', '/projects/' + closed + '/plan');
        await confirmVersion(await prepareInitiation(closed, closedPlan.nodes.find((n) => n.template_key === 'p_initiation')), people.owner);
        const done = await planRange(closed, closedPlan);
        await confirmVersion(await makeVersion(closed, 'batch_accept', done.batch), people.delegate);
        await pmCall('POST', '/batches/' + done.batch + '/golive', {});
        let live = false;
        for (let attempt = 0; attempt < 25 && !live; attempt += 1) {
            const data = await pmCall('GET', '/projects/' + closed + '/materials');
            live = data.cards.some((card) => card.key === 'golive' && card.complete);
            if (!live) await delay(200);
        }
        assert.ok(live, '上线事件已进入结项可核对的事实');
        await pmCall('POST', '/nodes/' + done.milestone.id + '/materials/operations-handover/not-applicable',
            { reason: '演示项目由原值守人员继续维护' }, 201);
        await pmCall('POST', '/nodes/' + done.closing.id + '/start', {});
        await confirmVersion(await makeVersion(closed, 'closing'), people.owner);
        await pmCall('POST', '/nodes/' + done.closing.id + '/close', {});
        const developer = await pageFor(people.outsider, options.mutation);
        const responsible = await pageFor(people.delegate, options.mutation);
        const leader = await pageFor(people.owner, options.mutation);
        const manager = await pageFor(people.pm, options.mutation);
        const page = manager.page;
        try {
            for (const width of [1440, 1280, 1024]) {
                for (const p of [page, developer.page, responsible.page, leader.page]) await p.setViewportSize({ width, height: 1050 });
                await visit(page, '#scope=mine');
                await page.getByRole('searchbox', { name: '搜索项目', exact: true }).fill(title);
                await page.locator('article.sbui-project-card').filter({ hasText: title + ' · 进行中' }).waitFor();
                await page.locator('article.sbui-project-card').filter({ hasText: title + ' · 暂停' }).getByText('范围未确认已开工', { exact: true }).waitFor();
                const archived = page.getByRole('row').filter({ hasText: title + ' · 已结项' });
                await archived.getByText(done.deadline, { exact: true }).waitFor();
                assert.strictEqual(await archived.locator('.sbui-countdown').count(), 0);
                const archivedBox = await archived.boundingBox();
                assert.ok(archivedBox.y + archivedBox.height <= 1050, '首页截图包含紧凑结项行');
                // 此处原为点击页面标题「我的项目」以取消搜索框焦点；1024 宽度下平台共享顶栏的 .nav-left（logo 区）折成 3 行、高 180px 并盖住页面标题（style.css 共享顶栏，非项目管理文件，
                //   实测 1024 下 elementFromPoint 命中 nav-left），点击会被拦截。取消焦点改为脚本 blur，不再依赖点击位置；该顶栏折行现象记入报告，不在本任务范围内改。
                await page.evaluate(() => { if (document.activeElement && document.activeElement.blur) document.activeElement.blur(); });
                const geometry = await page.evaluate(() => {
                    const top = document.querySelector('nav[aria-label="平台导航"]');
                    return { viewport: innerWidth, document: document.documentElement.scrollWidth, top: top.clientWidth, topContent: top.scrollWidth };
                });
                console.log('    第六步页宽（视口、文档、共享顶栏、顶栏内容） ' + JSON.stringify(geometry));
                await snap(page, width, '首页-PM');

                await visit(developer.page, projectHref(active, 'tab=plan&node=' + development.id));
                await developer.page.locator('.sbui-report-summary').getByText(/^默认周期：每两周/).waitFor();
                await developer.page.getByRole('button', { name: '提交进度汇报', exact: true }).waitFor();
                const head = await findBox(developer.page.locator('.sbui-project-header'), width);
                assert.ok(head.height < 140, '项目双层头部高度应保持紧凑');
                await developer.page.getByText('流转规则',{exact:true}).waitFor();
                await snap(developer.page, width, '阶段-开发负责人');

                await visit(responsible.page,projectHref(active,'tab=plan&node='+development.id));
                const row=responsible.page.locator('.sbui-task-results').getByRole('row').filter({hasText:pendingTitle});
                await row.locator('.sbui-item-title').waitFor();
                await row.getByText(/待需求方确认/).waitFor();
                assert.strictEqual(await rail(responsible.page).locator('a[href*="tab=opinions"]').count(),0);
                await snap(responsible.page,width,'任务-需求负责人');

                await visit(page, projectHref(active, 'tab=plan&node=' + start.id + '&card=initiation-basis'));
                // R2：立项依据与确认合并为一个抽屉，已生效的项目这里没有上传按钮，改核对抽屉标题与状态条。
                await drawer(page).getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
                await drawer(page).getByText('✓ 立项已完成', { exact: true }).waitFor();
                const box = await findBox(drawer(page), width);
                // 抽屉宽度由 600 改为 680（sysbuild.css .sbui-drawer：width: min(680px, 100vw)，R1–R6 重构后的设计值），顶部仍贴在 64px 顶栏下。
                assert.ok(Math.abs(box.width - 680) <= 1 && Math.abs(box.y - 64) <= 1, JSON.stringify(box));
                await snap(page, width, '立项依据抽屉-PM');
            }
            await responsible.page.locator('.sbui-task-results').getByRole('link',{name:pendingTitle,exact:true}).click();
            await drawer(responsible.page).locator('[data-party-id] select[name="decision"]').waitFor();
            await drawer(responsible.page).getByRole('button',{name:'关闭抽屉',exact:true}).click();
            await responsible.page.locator('.sbui-task-results').getByRole('link',{name:pendingTitle,exact:true}).waitFor();
            await visit(leader.page,projectHref(active,'tab=plan&node='+development.id+'&work_task='+pending));
            await drawer(leader.page).locator('.sbui-item-detail').waitFor();
            assert.strictEqual(await drawer(leader.page).locator('[data-party-id] select[name="decision"]').count(),0);
            assert.strictEqual(await rail(leader.page).locator('a[href*="tab=notifications"]').count(),0);
            await snap(leader.page,1024,'任务抽屉-需求领导');
        } finally {
            await developer.context.close();
            await responsible.context.close();
            await leader.context.close();
            await manager.context.close();
        }
    }]];
}

function defineCases(context) {
    return [...homeAndDrawerCases(context), ...handoffCases(context)];
}

const MUTATIONS = [
    // FB-2f T19①：「我参与的」的 scope=mine 请求不带范围参数（管理员默认是全部项目，列表里该账号没参与的项目不会消失）
    { id: 'fb2f-scope-mine-request-ignored', file: 'sysbuild-page.js', from: "const path = requestedScope === 'all' || requestedScope === 'mine' ? '/project-cards?scope=' + requestedScope : '/project-cards';", to: "const path = requestedScope === 'all' ? '/project-cards?scope=' + requestedScope : '/project-cards';", expect: HOME, expectFailure: '[step6-scope-switch-mine]' },
    { id: 'step6-ignore-action-strip', file: 'sysbuild-page.js', from: 'if (info.waiting && info.waiting.count > 0) {', to: 'if (false) {', expect: HOME, expectFailure: '[step6-default-view]' },
    { id: 'step6-action-strip-wrong-route', file: 'sysbuild-page.js', from: 'const goRoute = top && top.route ? top.route : { project: project.id };', to: 'const goRoute = { project: project.id };', expect: HOME, expectFailure: '[step6-explicit-home]' },
    // 已删 step6-basis-inline（from: 'if (basis && cardKey) content.push(materialForm'）：该行在 stageCardView 里，立项依据卡改由 compactGateCard 渲染后对立项依据卡不可达（目标代码被设计取消：R2「紧凑必做卡 1/2/1 合并」，卡片上不再有内联上传表单），
    //   变异不再判红；「卡片无内联上传表单」仍由 [step6-basis-drawer-only] 断言保护，该断言对应的新代码（compactGateCard 不构造文件控件）没有可插入的等价变异点。
    // 原 step6-basis-upload-entry-missing 的目标（stageCardView 的「上传立项依据」链接）同样不可达，改指向 compactGateCard 里同一入口的创建行（等价性质：卡片上有指向抽屉的新建入口）。
    { id: 'step6-basis-upload-entry-missing', file: 'sysbuild-content.js', from: "cardActions.appendChild(A.link(pmLabel, drawerParams, hasObjection || !pending ? 'primary' : ''));", to: 'void pmLabel;', expect: DRAWER, expectFailure: '[step6-basis-upload-entry]' },
    { id: 'step6-drawer-allows-back-during-upload', file: 'sysbuild-ui.js', from: 'if (drawerBusy() && location.hash !== acceptedHash && location.hash !== programmaticHash)', to: 'if (false)', expect: DRAWER, expectFailure: '[step6-drawer-kept]' },
    // S3d：把 stageCardDetail 里「立项卡片分流到 initiationGateDrawer」的判断改成恒假，立项卡片落进 unifiedGateDrawer，开头的 fail-closed 抛错，抽屉不出现
    { id: 'step6-initiation-card-falls-into-unified-drawer', file: 'sysbuild-content.js', from: "if (pair.confirmKey === 'initiation') {", to: 'if (false) {', expect: DRAWER, expectFailure: '[step6-initiation-card-routed-to-initiation-drawer]' },
    { id: 'step6-drawer-background-action-enabled', file: 'sysbuild-page.js', from: 'host.inert = true;', to: 'host.inert = false;', expect: DRAWER, expectFailure: '[step6-drawer-focus]' },
    { id: 'step6-drawer-does-not-cycle-tab', file: 'sysbuild-ui.js', from: "if (event.key !== 'Tab') return;", to: "return;", expect: DRAWER, expectFailure: '[step6-drawer-tab-cycle]' },
    // 原 step6-reissue-only-initiation 的目标（stageCardView 里按卡片键给「重新发起」的白名单）对验收 / 结项不再生效，抽屉按钮改由两个抽屉各自产生：拆成验收、结项两条，各回到自己的代码。
    { id: 'step6-reissue-missing-acceptance', file: 'sysbuild-content.js', from: "if (canCreateDraft) pmBtns.appendChild(A.command('重新发起新一版确认'", to: "if (false) pmBtns.appendChild(A.command('重新发起新一版确认'", expect: '第三步 PM、领导、负责人四关口与遮蔽走查', expectFailure: '[step6-reissue-acceptance-and-closing]' },
    { id: 'step6-reissue-missing-closing', file: 'sysbuild-content.js', from: "else if (canCreateDraft) ops.appendChild(A.command(isDone ? '重新发起结项确认'", to: "else if (canCreateDraft && !isDone) ops.appendChild(A.command(isDone ? '重新发起结项确认'", expect: '第三步 PM、领导、负责人四关口与遮蔽走查', expectFailure: '[step6-reissue-acceptance-and-closing]' },
    { id: 'step6-drawer-fallback-replaces-stage', file: 'sysbuild-ui.js', from: 'if (location.hash === previousHash) history.pushState', to: 'if (false) history.pushState', expect: DRAWER, expectFailure: '[step6-drawer-fallback-history]' },
    { id: 'step6-legacy-version-prefers-tab', file: 'sysbuild-page.js', from: "if (params.has('version')) return 'packages';", to: "if (params.has('version') && !params.has('tab')) return 'packages';", expect: LEGACY, expectFailure: '[step6-legacy-drawers]' },
    { id: 'step6-retired-collides-with-new-entry', file: 'sysbuild-page.js', from: "if (retiredProjectAddress(params, requestedTab)) return 'overview';", to: "if (retiredProjectAddress(params, requestedTab) && !params.has('entry')) return 'overview';", expect: LEGACY, expectFailure: '[step6-retired-before-detail]' },
    { id: 'step6-direct-unauthorized-tab-is-opened', file: 'sysbuild-page.js', from: "const tab = tabIsVisible(requestedTab, detail) ? requestedTab : 'overview';", to: "const tab = requestedTab;", expect: LEGACY, expectFailure: '[step6-direct-disallowed-tab]' },
    { id: 'step6-legacy-rev-loses-to-project', file: 'sysbuild-ui.js', from: "params.has('rev') ? 'revision'", to: "params.has('rev') && !params.has('project') ? 'revision'", expect: LEGACY, expectFailure: '[step6-revision-first]' },
    { id: 'step6-legacy-task-loses-to-project', file: 'sysbuild-ui.js', from: "params.has('task') ? 'task'", to: "params.has('task') && !params.has('project') ? 'task'", expect: LEGACY, expectFailure: '[step6-task-first]' },
];

module.exports = { defineCases, MUTATIONS };

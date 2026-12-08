'use strict';
const assert = require('assert');
const path = require('path');
const BASIS = 'L3 确认页立项依据与冻结版本';
const PROXY = '平台管理员在确认页代办已发起的立项确认';
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';
function defineCases(T) {
    const { people, api, project, assignParty, visit, env, suffix, out, token, target, sql } = T;
    async function upload(pid) {
        const body = new FormData(); body.append('file', new Blob([Buffer.from(PNG, 'base64')], { type: 'image/png' }), '立项原始依据.png');
        const res = await fetch(env.baseUrl + '/api/sysbuild/projects/' + pid + '/attachments/stage', { method: 'POST', headers: { Authorization: 'Bearer ' + await token(people.pm) }, body });
        const data = await res.json(); assert.strictEqual(res.status, 200, JSON.stringify(data)); return data.attachment.id;
    }
    async function participant(pid, person, side) {
        const party = await assignParty(pid, side, side === 'dev' ? '浏览器开发方' : '浏览器需求方', person, side === 'demand' ? people.delegate : null);
        return { party: party.id, member: party.owner.member_id };
    }
    async function confirmVersion(pid, vid) {
        const detail = await api(people.pm, 'GET', '/projects/' + pid);
        const tasks = (await api(people.pm, 'GET', '/package-versions/' + vid + '/confirm-tasks')).tasks;
        for (const task of tasks) {
            const member = detail.members.find((m) => m.id === task.current_revision.required_member_id);
            const person = Object.values(people).find((p) => p.id === member.user_id); assert.ok(person);
            const opened = await api(person, 'GET', '/confirm-tasks/' + task.task_id);
            await api(person, 'POST', '/confirm-tasks/' + task.task_id + '/decide', { revision_id: opened.revision.id, object_version_id: opened.task.object_version_id, decision: 'confirm', checkbox_text: opened.checkbox_texts.confirm });
        }
    }
    // R2：立项必带书面依据附件（无书面依据声明取消），本组夹具经接口上传依据版本、建草稿并选入该版本后提交。
    async function initiation(pid) {
        const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
        const aid = await upload(pid);
        const selected = (await api(people.pm, 'POST', '/nodes/' + node.id + '/materials/initiation-basis/versions', { name: '立项依据', body: '提交时选入的第一版立项材料', attachment_ids: [aid] }, 201)).version;
        const pk = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
        const vid = (await api(people.pm, 'POST', '/packages/' + pk + '/versions', {}, 201)).version.id;
        await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: { text: '由接口保存的立项确认内容', material_version_ids: [selected.id] } });
        await api(people.pm, 'POST', '/package-versions/' + vid + '/submit', {});
        const task = (await api(people.pm, 'GET', '/package-versions/' + vid + '/confirm-tasks')).tasks[0].task_id;
        return { plan, node, vid, task, selected };
    }
    return [
        [BASIS, async (page) => {
            const pid = await project('L3立项确认_' + suffix); await participant(pid, people.owner, 'demand');
            const ini = await initiation(pid);
            await api(people.pm, 'POST', '/nodes/' + ini.node.id + '/materials/initiation-basis/versions', { name: '立项依据', body: '后来追加的材料版本不属于已提交立项包', attachment_ids: [await upload(pid)] }, 201);
            await visit(page, '#task=' + ini.task);
            const basis = page.locator('[data-l3-basis]');
            await target('l3-basis-frozen', async () => {
                assert.strictEqual(await basis.count(), 1, '应显示立项依据专节');
                const text = await basis.textContent();
                for (const expected of ['立项依据', '提交时选入的第一版立项材料', '立项原始依据.png']) assert.ok(text.includes(expected), '立项依据缺少 ' + expected);
                assert.ok(!text.includes('后来追加的材料版本'), '不得展示最新材料代替固定版');
            });
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: path.join(out, 'l3-confirm-initiation.png'), fullPage: true });
            await page.getByRole('button', { name: '加载确认单预览', exact: true }).click();
            await page.frameLocator('iframe').locator('#sec-initiation-basis').waitFor();
            const sheet = await page.frameLocator('iframe').locator('#sec-initiation-basis').textContent();
            assert.ok(sheet.includes('提交时选入的第一版立项材料'));
            // R2：「无书面依据声明」整体取消（服务端对该声明恒返回 409 / 400，立项必带附件），原「声明模式展示冻结原因」整段及其变异 l3-confirm-basis-declaration 删除。
        }],
        // 页面身份是平台管理员（编号 1，不是本项目 PM 也不是成员）。FB-2z-s4c（368 H1）：本场景覆盖平台管理员本人在页面上走完「新建立项依据 → 发送立项通知（自动建包并发起）→ 在确认页代办需求方领导的确认」，
        //   立项依据与确认包都不再由接口夹具建立；「PM 新建立项依据 → 发送通知 → 领导确认」另有 sysbuild-browser-step7.js 的 FB2_E2E_INIT，这里是同一条链路换成非成员平台管理员的页面身份。
        [PROXY, async (page) => {
            const pid = await project('平台管理员代办_' + suffix); await participant(pid, people.owner, 'demand');
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
            const cardUrl = '#project=' + pid + '&tab=plan&node=' + node.id + '&card=initiation';
            await visit(page, cardUrl);
            const drawer = page.locator('.sbui-drawer');
            const newBasisBtn = drawer.getByRole('button', { name: '新建立项依据', exact: true });
            await target('l3-proxy-basis-entry', async () => {
                await newBasisBtn.waitFor({ timeout: 8000 });
                assert.strictEqual(await newBasisBtn.count(), 1, '平台管理员（非成员）的立项卡抽屉里应有「新建立项依据」入口');
            });
            await newBasisBtn.click();
            const basisDialog = page.locator('#sbuiDialog');
            await basisDialog.locator('[name="body"]').fill('平台管理员代办立项依据说明_' + suffix);
            await basisDialog.locator('[name="files"]').setInputFiles({ name: 'proxy-立项签报.txt', mimeType: 'text/plain', buffer: Buffer.from('平台管理员本人上传的立项签报原件') });
            await basisDialog.getByRole('button', { name: '保存立项依据', exact: true }).click();
            await basisDialog.waitFor({ state: 'hidden' });
            await drawer.getByRole('heading', { name: '项目人员与立项通知', exact: true }).waitFor();
            const basisId = (await api(people.pm, 'GET', '/projects/' + pid + '/materials')).materials.find((m) => m.material_key === 'initiation-basis').versions[0].id;
            const ownerRow = drawer.locator('.sbui-init-notify-row').filter({ hasText: '须本人上平台确认' }).first();
            await ownerRow.waitFor();
            const sendBtn = ownerRow.getByRole('button', { name: '发送通知', exact: true });
            await target('l3-proxy-send-entry', async () => {
                assert.strictEqual(await sendBtn.count(), 1, '领导行应有「发送通知」');
                assert.strictEqual(await sendBtn.isEnabled(), true, '平台管理员（非成员）在领导行点「发送通知」应可用');
            });
            const notifyRequest = page.waitForRequest((r) => r.method() === 'POST' && r.url().endsWith('/initiation/notify'));
            notifyRequest.catch(() => {}); // 登记后若没走到 await 就超时，也不留未处理的拒绝；await 处仍等原 Promise
            const notifyResponse = page.waitForResponse((r) => r.url().endsWith('/initiation/notify') && r.request().method() === 'POST');
            notifyResponse.catch(() => {});
            await sendBtn.click();
            const notifyBody = (await notifyRequest).postDataJSON();
            await target('l3-proxy-notify-body', async () => {
                assert.strictEqual(notifyBody.user_id, people.owner.id, '通知发给领导本人');
                assert.strictEqual(notifyBody.basis_version_id, basisId, '自动建包路径带页面核对过的最新依据编号');
                // s4a 起接口必带的凭据：还没有活动版本 = 明确的 null，没有可沿用的来源 = 来源编号明确的 null 且不带修订（值取自页面读到的立项状态）
                assert.ok(Object.prototype.hasOwnProperty.call(notifyBody, 'expected_package_version_id') && notifyBody.expected_package_version_id === null, '请求带 expected_package_version_id: null');
                assert.ok(Object.prototype.hasOwnProperty.call(notifyBody, 'expected_source_version_id') && notifyBody.expected_source_version_id === null, '请求带 expected_source_version_id: null');
                assert.ok(!Object.prototype.hasOwnProperty.call(notifyBody, 'expected_source_revision'), '没有来源时不带 expected_source_revision');
            });
            const response = await notifyResponse;
            assert.strictEqual(response.status(), 200, '发送通知应成功：' + await response.text());
            const pkgs = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
            const version = pkgs.packages.find((p) => p.type === 'initiation').versions[0];
            await target('l3-proxy-notify-launched', async () => {
                assert.strictEqual(version.status, 'pending', '发送通知同步发起立项确认');
                const submitted = await sql(env.dbPath, "SELECT operator_id FROM sysbuild_events WHERE project_id = ? AND object_type = 'package_version' AND object_id = ? AND event_type = 'package_version_submitted'", [pid, version.id]);
                assert.deepStrictEqual(submitted.map((row) => row.operator_id), [people.superAdmin.id], '发起立项确认的提交事件操作人是平台管理员');
            });
            const task = (await api(people.pm, 'GET', '/package-versions/' + version.id + '/confirm-tasks')).tasks[0].task_id;
            await visit(page, '#task=' + task);
            await target('super-admin-proxy-panel', async () => {
                await page.getByRole('heading', { name: '管理员代办确认', exact: true }).waitFor();
                assert.strictEqual(await page.getByRole('heading', { name: '本人作出决定', exact: true }).count(), 0, '代办时不显示本人决定面板');
                assert.ok((await page.locator('.sbui-confirmation').textContent()).includes('并永久标为「管理员代办」'), '代办面板写明记录方式');
            });
            await page.locator('[name="decision"]').selectOption('confirm');
            await page.locator('[name="acknowledged"]').check();
            await page.getByRole('button', { name: '提交代办的决定', exact: true }).click();
            await target('super-admin-proxy-recorded', async () => {
                await page.getByText('已确认', { exact: true }).first().waitFor();
                assert.strictEqual(await page.getByRole('cell', { name: '平台管理员代办', exact: true }).count(), 1, '确认记录的方式标平台管理员代办');
                assert.strictEqual(await page.getByRole('cell', { name: '平台本人确认', exact: true }).count(), 0);
                assert.strictEqual(await page.getByRole('cell', { name: people.superAdmin.display_name, exact: true }).count(), 1, '确认人一栏是平台管理员');
            });
            const recorded = await api(people.pm, 'GET', '/confirm-tasks/' + task);
            assert.deepStrictEqual(recorded.confirmations.map((row) => [row.actor_user_id, row.by_admin_proxy]), [[people.superAdmin.id, true]]);
            assert.strictEqual(recorded.object.version.status, 'effective');
        }, 'superAdmin'],
    ];
}
const MUTATIONS = [
    { id: 'l3-confirm-basis-filter', from: 'const materials = (o.materials || []).filter((m) => initiationNodeIds.includes(m.node_id));', to: 'const materials = [];', expect: BASIS, expectFailure: '[l3-basis-frozen]' },
    { id: 'super-admin-proxy-shown-as-self', from: "if (data.actions.decide === true && data.actions.decide_mode === 'admin') host.appendChild", to: 'if (false) host.appendChild', expect: PROXY, expectFailure: '[super-admin-proxy-panel]' },
    { id: 'super-admin-proxy-method-as-self', from: "cf.by_admin_proxy === true ? '平台管理员代办' : label(methods, cf.method)", to: 'label(methods, cf.method)', expect: PROXY, expectFailure: '[super-admin-proxy-recorded]' },
    // FB-2z-s4c（368 H1）：平台管理员（编号 1，非成员）在页面上新建立项依据、发送立项通知的两个前端入口；若有人把入口按 PM 身份再过滤，本场景必须判红。
    //   锚点 1 落在「新建立项依据」按钮那一行（它已在 matCard.actions.upload 的 if 里，再加 is_pm 等价于给该 if 加 && is_pm）：原条件在本文件出现 4 次，按钮行才恰好一次。
    { id: 'l3-proxy-upload-entry-pm-only', file: 'sysbuild-content.js', from: "basisBox.appendChild(A.row(A.button('新建立项依据', () => initiationBasisDialog(detail, matCard, material, false, false, c), 'primary')));", to: "if (detail.me?.is_pm === true) basisBox.appendChild(A.row(A.button('新建立项依据', () => initiationBasisDialog(detail, matCard, material, false, false, c), 'primary')));", expect: PROXY, expectFailure: '[l3-proxy-basis-entry]' },
    { id: 'l3-proxy-send-entry-pm-only', file: 'sysbuild-content.js', from: 'const canSend = r.can_send === true && !basisSendBlock;', to: 'const canSend = r.can_send === true && detail.me?.is_pm === true && !basisSendBlock;', expect: PROXY, expectFailure: '[l3-proxy-send-entry]' },
].map((mutation) => ({ file: 'sysbuild-confirm.js', ...mutation }));
module.exports = { defineCases, MUTATIONS };

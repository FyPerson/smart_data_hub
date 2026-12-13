'use strict';
const assert = require('assert');
const path = require('path');
const MATERIAL = 'L3 立项依据版本与自动选入恢复';
const DECLARATION = 'L3 立项草稿提交闸门与全部未保存字段';
const MODAL = 'L3 建档弹窗校验关闭与兼容';
const READONLY = 'L3 立项阶段只读与帮助规定';
const REASON = 'L3 立项阶段未就绪与提交原因';

function defineCases(T) {
    const { people, api, project, addMember, assignParty, fillDemand, visit, contains, pageFor, options, out, suffix, target, addBasis, openStageCard } = T;
    async function owner(pid) {
        await assignParty(pid, 'demand', '立项核对需求方', people.owner, people.delegate);
    }
    const getDraft = async (pid) => {
        const packages = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
        const p = packages.packages.find((item) => item.type === 'initiation');
        return p && p.versions.find((v) => v.status === 'draft');
    };
    // R2：立项确认草稿不再有阶段卡片上的入口（立项改由「发送通知」自动建草稿并提交），本组用例里需要草稿的地方经接口建好，从「对方确认」/草稿页编辑。
    async function newDraft(pid, snapshot) {
        const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
        const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
        if (snapshot) await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: snapshot });
        return vid;
    }
    async function save(page, name) {
        await page.getByRole('button', { name, exact: true }).click();
        await page.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
        await page.locator('#sbuiView[aria-busy="false"]').waitFor();
    }
    const stage = (pid) => '#project=' + pid + '&tab=plan&stage=initiation';
    const draftUrl = (pid, vid) => '#project=' + pid + '&tab=packages&version=' + vid;
    const panelOf = (page, name) => page.locator('.sbui-stage-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
    // R2：立项依据与立项确认合并为一张「立项依据与确认」卡。
    const basisCard = (page) => panelOf(page, '立项依据与确认');
    const submit = (page) => page.getByRole('button', { name: '发起本版确认', exact: true });
    return [
        [MODAL, async (page) => {
            await visit(page, '#new=1');
            const dialog = page.locator('#sbuiDialog');
            await target('l3-modal-open', () => dialog.waitFor({ state: 'visible' }));
            await contains(page, '保存后不可更改，将按此方式带出默认批次与节点。');
            assert.strictEqual(await dialog.locator('[name="goal"]').count(), 0, '[l3-modal-fields] 建档不填建设目标');
            await dialog.getByRole('button', { name: '保存', exact: true }).click();
            assert.ok(await dialog.locator('[name="system_name"]').evaluate((n) => n.validationMessage), '[l3-modal-required] 系统名称必填');
            await dialog.locator('[name="system_name"]').fill('未保存建档_' + suffix);
            await dialog.getByRole('button', { name: '保存', exact: true }).click();
            assert.ok(await dialog.locator('[name="build_type"]').evaluate((n) => n.validationMessage), '[l3-modal-required] 建设方式必填');
            await dialog.getByRole('button', { name: '关闭', exact: true }).click();
            await target('l3-modal-dirty', () => dialog.getByRole('button', { name: '继续填写', exact: true }).waitFor());
            assert.strictEqual(await dialog.evaluate((n) => n.open), true, '[l3-modal-dirty] 关闭未保存输入应提示');
            await dialog.getByRole('button', { name: '继续填写', exact: true }).click();
            assert.strictEqual(await dialog.locator('[name="system_name"]').inputValue(), '未保存建档_' + suffix);
            await page.keyboard.press('Escape');
            await target('l3-modal-dirty', () => dialog.getByRole('button', { name: '放弃未保存内容', exact: true }).waitFor());
            await dialog.getByRole('button', { name: '放弃未保存内容', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            await page.getByRole('button', { name: '新建项目', exact: true }).click();
            await dialog.locator('[name="system_name"]').fill('弹窗建档_' + suffix);
            await dialog.locator('[name="build_type"]').selectOption('inhouse');
            await fillDemand(page, '立项测试需求部门');
            const box = await dialog.boundingBox();
            assert.ok(Math.abs(box.width - 760) < 2 && Math.abs(box.x - (1440 - box.width) / 2) < 2, '[l3-modal-layout] 建档弹窗宽760且居中');
            await page.evaluate(() => window.scrollTo(0, 0));
            await page.screenshot({ path: path.join(out, 'l3-create-modal.png') });
            await dialog.getByRole('button', { name: '保存', exact: true }).click();
            await target('b33-create-stage', () => basisCard(page).waitFor());
            assert.strictEqual(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('stage'), 'initiation', '[b33-create-stage] 建档成功直接进入立项节点');
            assert.strictEqual(await dialog.evaluate((n) => n.open), false);

            await visit(page, '#new=1');
            await dialog.locator('[name="system_name"]').fill('建档后读取重试_' + suffix);
            await dialog.locator('[name="build_type"]').selectOption('inhouse');
            await fillDemand(page, '恢复检查需求部门');
            let creates = 0;
            page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/api/sysbuild/projects')) creates++; });
            const planUrl = '**/api/sysbuild/projects/*/plan';
            await page.route(planUrl, (route) => route.fulfill({ status: 503, json: { message: '模拟建档后排期读取失败' } }));
            await dialog.getByRole('button', { name: '保存', exact: true }).click();
            await contains(page, '模拟建档后排期读取失败');
            const projectHash = new URL(page.url()).hash;
            assert.match(projectHash, /^#project=\d+&tab=plan&stage=initiation$/);
            await page.unroute(planUrl);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await basisCard(page).waitFor();
            assert.strictEqual(new URL(page.url()).hash, projectHash, '读取失败后仍打开已建立的同一个项目');
            assert.strictEqual(creates, 1, '恢复读取不重复发送建档');

            const admin = await pageFor(people.admin, options.mutation);
            try {
                await visit(admin.page, '#new=1');
                const form = admin.page.locator('#sbuiDialog');
                await form.locator('[name="system_name"]').fill('管理员代建检查');
                await form.locator('[name="build_type"]').selectOption('inhouse');
                await form.getByRole('button', { name: '保存', exact: true }).click();
                assert.ok(await form.locator('[name="pm_user_id"]').evaluate((n) => n.validationMessage), '[l3-admin-pm] 管理员代建须选PM');
            } finally { await admin.context.close(); }
        }],
        [MATERIAL, async (page) => {
            const pid = await project('依据恢复_' + suffix);
            await owner(pid);
            // R2：立项依据每一版都必须带书面附件（服务端对只有正文的版本恒返回 400「此材料卡片的每个版本须带至少一个可用附件」），
            //   原「只有正文不算完成」的夹具无法再造，该断言及变异 l3-setup-basis-text-only 删除；改为核对弹窗在没有附件时就地拒绝。
            await visit(page, stage(pid));
            await basisCard(page).getByText('待新建立项依据', { exact: true }).waitFor();
            const first = await openStageCard(page, '立项依据与确认');
            await first.getByRole('button', { name: '新建立项依据', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="body"]').fill('第一版书面依据的正文');
            await dialog.getByRole('button', { name: '保存立项依据', exact: true }).click();
            await target('l3-basis-attachment-required', () => dialog.getByText('立项必须上传至少一份书面立项依据附件，不允许无书面依据立项', { exact: true }).waitFor());
            assert.strictEqual((await api(people.pm, 'GET', '/projects/' + pid + '/materials')).materials.length, 0, '[l3-basis-attachment-required] 没有附件时不能保存任何立项依据版本');
            await dialog.locator('[name="files"]').setInputFiles({ name: '立项依据第一版.txt', mimeType: 'text/plain', buffer: Buffer.from('第一版书面依据的正文') });
            await dialog.getByRole('button', { name: '保存立项依据', exact: true }).click();
            // 材料键写错时请求失败、弹窗不会关闭：这一步同样是 [l3-basis-reload]（版本须落到 initiation-basis 卡上）的判红点。
            await target('l3-basis-reload', () => dialog.waitFor({ state: 'hidden' }));
            await first.getByRole('button', { name: '关闭抽屉', exact: true }).click();
            await first.waitFor({ state: 'hidden' });
            // 版本落错材料键时卡片不会进入「待发送立项通知」：同属 [l3-basis-reload] 判红点。
            await target('l3-basis-reload', () => basisCard(page).getByText('待发送立项通知', { exact: true }).waitFor());
            await target('l3-basis-reload', async () => {
                const second = await openStageCard(page, '立项依据与确认');
                await second.getByRole('button', { name: '补充立项依据', exact: true }).click();
                await dialog.locator('[name="body"]').fill('新版书面依据的正文');
                await dialog.locator('[name="files"]').setInputFiles({ name: '立项依据第二版.txt', mimeType: 'text/plain', buffer: Buffer.from('新版书面依据的正文') });
                await dialog.getByRole('button', { name: '保存补充立项依据', exact: true }).click();
                await dialog.waitFor({ state: 'hidden' });
                await page.reload({ waitUntil: 'domcontentloaded' });
                // 保存后路由仍停在该卡片抽屉上，重载后直接回到抽屉。
                const drawer = page.locator('.sbui-drawer');
                await drawer.getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
                await drawer.getByText('立项依据历史版本（共 2 版）', { exact: true }).click();
                await drawer.getByText('新版书面依据的正文', { exact: true }).first().waitFor();
                await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).click();
                await drawer.waitFor({ state: 'hidden' });
            });
            await basisCard(page).getByText('待发送立项通知', { exact: true }).waitFor();
            const materials = await api(people.pm, 'GET', '/projects/' + pid + '/materials');
            assert.strictEqual(materials.materials.length, 1, '[l3-basis-version] 固定材料只追加版本');
            const versions = materials.materials[0].versions;
            assert.strictEqual(versions.length, 2, '[l3-basis-version] 两次保存产生两版');
            assert.strictEqual(versions[0].attachments.length, 1, '第一版带书面附件');
            const latest = versions[1];
            assert.strictEqual(latest.attachments.length, 2, '补充弹窗默认沿用上一版附件，再加本次新传的一份');
            await page.getByLabel('项目导航').getByRole('link', { name: '成员与授权', exact: true }).click();
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.getByRole('heading', { name: '项目人员与授权链', exact: true }).waitFor();
            // 补选恢复：草稿里已有别的材料选择与其它快照字段，「选入最新立项依据」补选后必须全部保留，且不另建版本。
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const otherNode = plan.nodes.find((n) => n.template_key === 'b_dev');
            const otherMaterial = await api(people.pm, 'POST', '/nodes/' + otherNode.id + '/materials/retained-proof/versions', { name: '已选入的其它材料', body: '恢复自动选入时不能覆盖的其它材料' }, 201);
            const vid = await newDraft(pid, { text: '本次固定的G0立项确认内容', material_version_ids: [otherMaterial.version.id], retained_key: '其它快照字段须保留' });
            await visit(page, draftUrl(pid, vid));
            await Promise.all([
                page.waitForResponse((res) => res.request().method() === 'PATCH' && res.url().endsWith('/package-versions/' + vid)),
                page.getByRole('button', { name: '选入最新立项依据', exact: true }).click(),
            ]);
            await page.getByRole('button', { name: '选入最新立项依据', exact: true }).waitFor({ state: 'detached' });
            await page.locator('[name="material_version_ids[]"][value="' + latest.id + '"]').waitFor();
            await target('l3-init-recovery', async () => {
                const saved = await api(people.pm, 'GET', '/package-versions/' + vid);
                assert.deepStrictEqual(saved.snapshot_json.material_version_ids, [otherMaterial.version.id, latest.id]);
                assert.strictEqual(saved.snapshot_json.retained_key, '其它快照字段须保留');
                assert.strictEqual((await getDraft(pid)).id, vid, '补选不能另建版本');
            });
            await submit(page).click();
            await contains(page, T.PENDING_HINT);
            const tasks = (await api(people.pm, 'GET', '/package-versions/' + vid + '/confirm-tasks')).tasks;
            const task = await api(people.owner, 'GET', '/confirm-tasks/' + tasks[0].task_id);
            await api(people.owner, 'POST', '/confirm-tasks/' + tasks[0].task_id + '/decide', { revision_id: task.revision.id, object_version_id: task.task.object_version_id, decision: 'confirm', checkbox_text: task.checkbox_texts.confirm });
            await visit(page, stage(pid));
            await basisCard(page).getByText('✓ 已完成', { exact: true }).waitFor();
            // 生效后的立项依据与确认从卡片抽屉的「查看确认单 / 归档」进入只读的生效快照。
            const done = await openStageCard(page, '立项依据与确认');
            await target('b33-effective-history', () => done.getByRole('link', { name: '查看确认单 / 归档', exact: true }).click());
            await page.getByRole('heading', { name: '立项与授权 v1 · 已生效', exact: true }).waitFor();
            assert.strictEqual(await page.locator('#sbuiView form').count(), 0, '[l3-effective-readonly] 生效快照只读');
            await page.getByRole('link', { name: '返回对方确认', exact: true }).click();
            await page.getByRole('heading', { name: '对方确认', exact: true }).waitFor();
            assert.strictEqual(await page.getByRole('button', { name: /建立.*草稿/ }).count(), 0, '[b33-one-entry] 内容包只列历史');
        }],
        [DECLARATION, async (page) => {
            // R2：无书面依据声明整体取消（立项必带书面附件），原「声明写入 / 声明展示 / 上传使旧声明失效」断言随之删除；
            //   本场景保留「草稿提交闸门」：没选入合格依据不可提交、选入并保存后可提交，以及全部未保存字段拦截提交。
            const pid = await project('立项草稿闸门_' + suffix);
            await owner(pid);
            const vid = await newDraft(pid);
            await visit(page, draftUrl(pid, vid));
            await page.getByLabel(/^本版确认正文/).fill('明确保存的立项全文');
            assert.strictEqual(await submit(page).count(), 0, '[l3-submit-gate] 未准备依据不可提交');
            await save(page, '保存本版草稿');
            const draft = await getDraft(pid);
            assert.strictEqual(draft.id, vid);
            assert.strictEqual(await submit(page).count(), 0, '[l3-submit-gate] 保存正文后仍未选入依据，不可提交');
            const basis = await addBasis(pid);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.locator('[name="material_version_ids[]"][value="' + basis.id + '"]').check();
            await save(page, '保存本版草稿');
            await target('l3-submittable', () => submit(page).waitFor());
            await target('l3-submittable', () => contains(page, '草稿已就绪：可点击「发起本版确认」直接发送，或在下方修改后点「保存并发起确认」一步完成。'));
            assert.strictEqual(await page.getByText(/当前不能发起确认|当前账号不能发起本版确认/).count(), 0, '[l3-submittable] 可提交时不显示不能发起的原因');
            let submits = 0;
            page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/package-versions/' + draft.id + '/submit')) submits++; });
            const p = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const node = p.nodes.find((n) => n.template_key === 'p_initiation');
            const added = await api(people.pm, 'POST', '/nodes/' + node.id + '/materials/another-basis/versions', { name: '另份立项依据', body: '供核对未保存选入状态的文字材料' }, 201);
            await page.reload({ waitUntil: 'domcontentloaded' });
            await page.locator('[name="material_version_ids[]"][value="' + added.version.id + '"]').check();
            await submit(page).click();
            await target('l3-unsaved-material', () => contains(page, '有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。'));
            assert.strictEqual(submits, 0, '[l3-unsaved-material] 未保存材料选择不能发请求');
        }],
        [REASON, async (page) => {
            const pid = await project('提交原因_' + suffix);
            const party = (await api(people.pm, 'GET', '/projects/' + pid)).parties[0];
            await api(people.pm, 'POST', '/appointments/' + party.owner.appointment_id + '/end', { reason: '模拟暂缺现任领导' });
            const basis = await addBasis(pid, '已有附件的立项依据正文', '提交原因核对依据.txt');
            const vid = await newDraft(pid, { text: '提交原因核对正文', material_version_ids: [basis.id] });
            await visit(page, draftUrl(pid, vid));
            await page.locator('[name="text"]').waitFor();
            const reason = '当前不能发起确认：以下参与方缺少必需确认人：' + party.name + '（缺现任领导）';
            await target('l3-package-reason', () => contains(page, reason));
            assert.strictEqual(await submit(page).count(), 0, '[l3-package-reason] 不能发起时不显示发起按钮');
            await visit(page, stage(pid));
            // M5：立项卡主动显示服务端给的「现在不能发起」原因（confCard.submit_block），不等点了发送才报错
            await target('l3-card-reason', async () => {
                await page.locator('.sbui-init-block').filter({ hasText: '暂不能发起立项确认：' }).filter({ hasText: party.name }).first().waitFor();
            });
            await page.getByLabel('项目导航').getByRole('link', { name: '成员与授权', exact: true }).click();
            await page.getByRole('heading', { name: '项目人员与授权链', exact: true }).waitFor();
        }],
        [READONLY, async (page) => {
            await visit(page, '#new=1');
            await contains(page, '当前账号不能新建项目。');
            assert.strictEqual(await page.locator('#sbuiDialog').evaluate((n) => n.open), false, '[l3-readonly-modal] 无权限不能打开建档');
            const pid = await project('只读立项_' + suffix);
            await addMember(pid, people.readonly);
            await visit(page, stage(pid));
            await basisCard(page).getByText('待新建立项依据', { exact: true }).waitFor();
            const drawer = await openStageCard(page, '立项依据与确认');
            await target('l3-readonly-setup', async () => {
                for (const name of ['新建立项依据', '补充立项依据']) assert.strictEqual(await drawer.getByRole('button', { name, exact: true }).count(), 0, '只读不能上传：' + name);
            });
            await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).click();
            await drawer.waitFor({ state: 'hidden' });
            assert.strictEqual(await page.getByRole('button', { name: /新建立项依据|补充立项依据|发送通知|建立确认草稿/ }).count(), 0, '[l3-readonly-setup] 只读不能编辑立项卡');
            // LOW-1：反向断言对 <a> 链接同样生效（卡片上的「新建立项依据 →」「发送立项通知 →」等入口是链接）
            assert.strictEqual(await page.getByRole('link', { name: /新建立项依据|补充立项依据|发送立项通知|发送通知|建立确认草稿/ }).count(), 0, '[l3-readonly-setup] 只读不能经链接进入立项编辑');
            const vid = await newDraft(pid);
            await visit(page, draftUrl(pid, vid));
            await page.getByRole('heading', { name: '立项与授权 v1 · 草稿', exact: true }).waitFor();
            assert.strictEqual(await page.locator('#sbuiView form').count(), 0, '[l3-readonly-setup] 只读打开草稿也不能编辑');
            assert.strictEqual(await submit(page).count(), 0, '[l3-readonly-setup] 只读不能发起');
            await visit(page, '#project=' + pid + '&tab=setup&step=3');
            await target('b33-old-url', () => page.getByRole('heading', { name: '节点推进', exact: true }).waitFor());
            assert.strictEqual(await page.getByText('继续立项准备', { exact: true }).count(), 0, '[b33-old-url] 原三步链接回到项目概览');
            await visit(page, '#help=1');
            await target('l3-help-rules', async () => {
                await page.getByRole('heading', { name: '全部项目', exact: true }).waitFor();
                assert.strictEqual(await page.locator('#sbuiNav a').count(), 0, '已取消独立的等我处理与帮助导航');
            });
            await page.setViewportSize({ width: 390, height: 844 });
            assert.strictEqual(await page.locator('#sysbuildApp').evaluate((n) => n.scrollWidth > n.clientWidth + 1), false);
        }, 'readonly'],
    ];
}
const MUTATIONS = [
    // R2：立项依据只在「新建 / 补充立项依据」弹窗里保存；写错材料键时新版不会追加到固定的立项依据材料上，重载后抽屉里看不到新版。
    { id: 'l3-setup-basis-key', file: 'sysbuild-content.js', from: "await A.request('/nodes/' + matCard.node_id + '/materials/initiation-basis/versions', { method: 'POST', body }, cc);", to: "await A.request('/nodes/' + matCard.node_id + '/materials/wrong-basis/versions', { method: 'POST', body }, cc);", expect: MATERIAL, expectFailure: '[l3-basis-reload]' },
    { id: 'l3-setup-recovery-preserves', file: 'sysbuild-packages.js', from: 'const ids = (v.snapshot_json.material_version_ids || []).map(Number).filter((id) => !oldBasisIds.has(id));', to: 'const ids = [];', expect: MATERIAL, expectFailure: '[l3-init-recovery]' },
    // 弹窗没有附件时就地拒绝（新增保护）：去掉 !newFiles.length && !refIds.length 的拦截后，请求发到服务端，界面显示的是服务端措辞而不是这句。
    { id: 'l3-setup-basis-attachment-required', file: 'sysbuild-content.js', from: 'if (!newFiles.length && !refIds.length) {', to: 'if (false) {', expect: MATERIAL, expectFailure: '[l3-basis-attachment-required]' },
    { id: 'l3-setup-unsaved-material', file: 'sysbuild-packages.js', from: 'ids: Array.from(new Set(ids.map(Number))).sort((a, b) => a - b)', to: 'ids: []', expect: DECLARATION, expectFailure: '[l3-unsaved-material]' },
    { id: 'l3-modal-unsaved-close', file: 'sysbuild-ui.js', from: 'if (currentForm && currentForm.sbuiCanClose && currentForm.sbuiCanClose() !== true) return;', to: 'void currentForm;', expect: MODAL, expectFailure: '[l3-modal-dirty]' },
    { id: 'l3-modal-first-step', file: 'sysbuild-page.js', from: "project: result.project.id, tab: 'plan', stage: 'initiation'", to: "project: result.project.id, tab: 'members'", expect: MODAL, expectFailure: '[b33-create-stage]' },
    { id: 'l3-modal-admin-pm', file: 'sysbuild-page.js', from: "name: 'pm_user_id', label: '项目负责人（PM）', required: true", to: "name: 'pm_user_id', label: '项目负责人（PM）', required: false", expect: MODAL, expectFailure: '[l3-admin-pm]' },
    // 只读账号不得看到「新建立项依据」：抽屉里的上传入口判据 matCard.actions?.upload 被放宽。
    { id: 'l3-setup-readonly-material', file: 'sysbuild-content.js', from: "if (matCard.actions?.upload) {\n                basisBox.appendChild(A.row(A.button('新建立项依据'", to: "if (true) {\n                basisBox.appendChild(A.row(A.button('新建立项依据'", expect: READONLY, expectFailure: '[l3-readonly-setup]' },
    // 草稿页「已就绪」提示：可提交时给出发起指引。M4：变异打在判断 data.actions.submit === true 上（不是文案），可提交也走「未就绪」分支。
    { id: 'l3-prep-step3-submittable', file: 'sysbuild-packages.js', from: "? (data.actions.submit === true\n                ? '草稿已就绪", to: "? (false\n                ? '草稿已就绪", expect: DECLARATION, expectFailure: '[l3-submittable]' },
    // M5：立项卡主动显示不能发起的原因（判断 isInit && !isDone && !pending && submit_block.message）
    { id: 'l3-card-submit-block-reason', file: 'sysbuild-content.js', from: 'if (isInit && !isDone && !pending && confCard.submit_block && confCard.submit_block.message) {', to: 'if (false) {', expect: REASON, expectFailure: '[l3-card-reason]' },
    { id: 'l3-package-submit-reason', file: 'sysbuild-packages.js', from: "controls.appendChild(A.hint('当前不能发起确认：' + data.submit_block.message));", to: 'void 0;', expect: REASON, expectFailure: '[l3-package-reason]' },
    // 生效后的确认单入口：立项抽屉顶部「查看确认单 / 归档」。
    { id: 'b33-effective-history', file: 'sysbuild-content.js', from: ": A.badge('待新建立项依据', 'amber');\n        const topLinks = A.el('div', 'sbui-ug-head-right');\n        if (activeVer && activeVer.status !== 'draft') {\n            topLinks.appendChild(A.link('查看确认单 / 归档'", to: ": A.badge('待新建立项依据', 'amber');\n        const topLinks = A.el('div', 'sbui-ug-head-right');\n        if (activeVer && activeVer.status !== 'draft') {\n            topLinks.appendChild(A.link('无法查看确认单 / 归档'", expect: MATERIAL, expectFailure: '[b33-effective-history]' },
    { id: 'b33-old-url', file: 'sysbuild-page.js', from: "if (retiredProjectAddress(params, requestedTab)) return 'overview';", to: "if (retiredProjectAddress(params, requestedTab)) return 'members';", expect: READONLY, expectFailure: '[b33-old-url]' },
];
module.exports = { defineCases, MUTATIONS };

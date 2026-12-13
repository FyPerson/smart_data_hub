'use strict';
const assert = require('node:assert/strict');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

const FOUR_GATES = '第三步 PM、领导、负责人四关口与遮蔽走查';

function defineCases(T) {
    const { people, api, pageFor, visit, contains, options, out, suffix } = T;
    const panel = (page, title) => page.locator('section.sbui-panel').filter({ has: page.getByRole('heading', { name: title, exact: true }) }).last();
    const stage = (pid, node) => '#project=' + pid + '&tab=plan&node=' + node.id;
    const confirmation = (page) => page.getByRole('button', { name: '发起本版确认', exact: true });
    const shot = (page, name) => page.screenshot({ path: path.join(out, 'step3-' + name + '.png') });
    async function openProject(page, href) {
        if (new URL(page.url()).hash !== href) return visit(page, href);
        await page.reload({ waitUntil: 'domcontentloaded' });
        await page.locator('#sbuiView[aria-busy="false"]').waitFor();
    }

    // R2：验收记录与验收确认合并为「验收记录与确认」一张卡，上传入口在卡片抽屉里（按钮名随是否已传过、是否已生效变化）。
    async function upload(page, pid, node, card, body, file) {
        await visit(page, stage(pid, node));
        const drawer = await T.openStageCard(page, '验收记录与确认');
        await drawer.getByRole('button', { name: /^(上传验收记录|再传一版验收记录|补传验收记录)$/ }).click();
        const dialog = page.locator('#sbuiDialog');
        await dialog.locator('[name="body"]').fill(body);
        await dialog.locator('[name="files"]').setInputFiles({ name: file, mimeType: 'text/plain', buffer: Buffer.from(body) });
        await dialog.getByRole('button', { name: '保存候选材料版本', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        const data = await api(people.pm, 'GET', '/projects/' + pid + '/materials');
        const saved = data.materials.find((m) => m.name === card && m.node_id === node.id).versions.at(-1);
        assert.ok(saved.attachments.length >= 1, '上传的验收记录版本带附件');
        return saved;
    }
    // 验收确认：卡片抽屉里「一键发起验收确认」，沿用已上传的验收记录；断言落库快照与提交状态。
    async function submitAcceptance(page, pid, node, text, material) {
        await visit(page, stage(pid, node));
        const drawer = await T.openStageCard(page, '验收记录与确认');
        await drawer.getByRole('button', { name: '一键发起验收确认', exact: true }).click();
        const dialog = page.locator('#sbuiDialog');
        await dialog.locator('[name="text"]').fill(text);
        await dialog.getByRole('button', { name: '保存并发起验收确认', exact: true }).click();
        await dialog.waitFor({ state: 'hidden' });
        const packages = (await api(people.pm, 'GET', '/projects/' + pid + '/packages')).packages;
        const pkg = packages.find((p) => p.type === 'batch_accept' && p.batch_id === node.batch_id);
        const vid = pkg.versions.at(-1).id;
        const saved = await api(people.pm, 'GET', '/package-versions/' + vid);
        assert.strictEqual(saved.snapshot_json.text, text);
        assert.deepStrictEqual(saved.snapshot_json.material_version_ids || [], [material.id]);
        assert.strictEqual(saved.version.status, 'pending');
        await shot(page, '验收记录与确认-PM');
        return vid;
    }

    async function submit(page, pid, node, title, text, materials) {
        await visit(page, stage(pid, node));
        // 结项确认草稿入口在卡片抽屉里（「建立结项确认草稿」）。
        const draftDrawer = await T.openStageCard(page, title);
        await draftDrawer.getByRole('button', { name: '建立结项确认草稿', exact: true }).click();
        await page.locator('[name="text"]').fill(text);
        for (const material of materials) await page.locator('[name="material_version_ids[]"][value="' + material.id + '"]').check();
        await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
        await page.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
        const vid = Number(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('version'));
        const saved = await api(people.pm, 'GET', '/package-versions/' + vid);
        assert.strictEqual(saved.snapshot_json.text, text);
        assert.deepStrictEqual(saved.snapshot_json.material_version_ids || [], materials.map((m) => m.id));
        assert.strictEqual(saved.actions.submit, true, JSON.stringify(saved.submit_block));
        await confirmation(page).waitFor();
        await confirmation(page).click();
        await contains(page, T.PENDING_HINT);
        assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + vid)).version.status, 'pending');
        await shot(page, title + '-PM');
        return vid;
    }

    async function decide(page, pid, vid, text, who) {
        await openProject(page,'#project='+pid+'&tab=packages&version='+vid);
        await page.getByRole('link',{name:'去确认（打开全文）→',exact:true}).click();
        await contains(page, text);
        await page.getByLabel(/^本人的决定/).selectOption('confirm');
        await page.locator('[name="acknowledged"]').check();
        await shot(page, who);
        await page.getByRole('button', { name: '提交本人的决定', exact: true }).click();
        await contains(page, '当前没有可提交的本人决定');
        assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + vid)).version.status, 'effective');
    }

    async function notice(pm, lead, pid, title, count, vid) {
        const tasks=(await api(people.pm,'GET','/package-versions/'+vid+'/confirm-tasks')).tasks;
        const rid=tasks[0].current_revision.id;
        const revisions=tasks.map(t=>t.current_revision.id);
        const created=await T.sql(T.env.dbPath,`SELECT id FROM sysbuild_send_intents WHERE project_id=? AND ref_type='confirm_revision' AND ref_id IN (${revisions.map(()=>'?').join(',')})`,[pid,...revisions]);
        assert.deepStrictEqual(created,[],title+'：提交业务版本后不生成发送意图');
        const existing=await T.sql(T.env.dbPath,"SELECT id FROM sysbuild_send_intents WHERE project_id=? AND purpose='leader_confirmation_notice' ORDER BY id",[pid]);
        assert.strictEqual(existing.length,count-1,title+'：尚未手动通知前没有新增领导知悉');
        await visit(pm,'#project='+pid+'&rev='+rid);
        const [sent]=await Promise.all([
            pm.waitForResponse(r=>r.request().method()==='POST' && r.url().endsWith('/confirm-revisions/'+rid+'/notify-leader')),
            pm.getByRole('button',{name:'知会需求方领导',exact:true}).click(),
        ]);
        assert.strictEqual(sent.status(),200,await sent.text());
        await visit(pm, '#project=' + pid + '&tab=notifications');
        const keyed = pm.getByRole('row').filter({ has: pm.getByText('确认发起知悉', { exact: true }) })
            .filter({ has: pm.getByText(people.owner.display_name, { exact: true }) });
        assert.strictEqual(await keyed.count(), count, title + '：领导知悉意图按次增加');
        const href = await keyed.first().getByRole('link', { name: '打开项目', exact: true }).getAttribute('href');
        await openProject(lead, href);
        await visit(lead,'#project='+pid+'&tab=packages&version='+vid);
        assert.equal(await lead.getByRole('link',{name:'去确认（打开全文）→',exact:true}).count(),0,title+'：领导只有知悉');
        await shot(lead, title + '-领导知悉');
    }

    async function demonstrateMaskedCards(pm, pid, node, vid, material, lead) {
        await visit(lead, stage(pid, node));
        await panel(lead, '验收记录与确认').getByText('✓ 已完成', { exact: true }).waitFor();
        await shot(lead, '验收材料遮蔽前');

        const att = material.attachments[0].attachment_id;
        assert.ok(att);
        await visit(pm, stage(pid, node));
        // R2：材料卡与确认卡合并，材料版本入口在「验收记录与确认」抽屉的历史版本里。
        const beforeDrawer = await T.openStageCard(pm, '验收记录与确认');
        await beforeDrawer.getByText('材料历史版本（共 1 版）', { exact: true }).click();
        await beforeDrawer.getByRole('link', { name: '查看版本', exact: true }).click();
        await pm.getByRole('button', { name: '查看附件记录', exact: true }).click();
        const dialog = pm.locator('#sbuiDialog');
        await dialog.getByRole('button', { name: '受控遮蔽', exact: true }).click();
        await dialog.locator('[name="reason"]').fill('第三步验收演示原附件受控遮蔽');
        const [masked] = await Promise.all([
            pm.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/attachments/' + att + '/mask')),
            dialog.getByRole('button', { name: '确认受控遮蔽', exact: true }).click(),
        ]);
        assert.strictEqual(masked.status(), 200);
        await dialog.waitFor({ state: 'hidden' });
        await pm.locator('#sbuiView[aria-busy="false"]').waitFor();
        await visit(pm, stage(pid, node));
        // 合并卡上，确认已生效仍显示「✓ 已完成」；材料遮蔽后的「待补材料」状态改在抽屉里以提示与「补传验收记录」入口体现。
        await panel(pm, '验收记录与确认').getByText('✓ 已完成', { exact: true }).waitFor();
        const maskedDrawer = await T.openStageCard(pm, '验收记录与确认');
        await maskedDrawer.getByText('提示：原关联附件已遮蔽，已生效确认结论不变；可下方补传新版材料用于结项留档。', { exact: true }).waitFor();
        await maskedDrawer.getByRole('button', { name: '补传验收记录', exact: true }).waitFor();
        await shot(pm, '验收附件遮蔽后');
        const frozen = await api(people.pm, 'GET', '/package-versions/' + vid);
        assert.deepStrictEqual([frozen.version.status, frozen.snapshot_json.material_version_ids], ['effective', [material.id]]);

        const replacement = await upload(pm, pid, node, '验收记录', '补传可用验收记录', '替换附件.txt');
        assert.notStrictEqual(replacement.id, material.id);
        await visit(pm, stage(pid, node));
        await panel(pm, '验收记录与确认').getByText('✓ 已完成', { exact: true }).waitFor();
        const replacedDrawer = await T.openStageCard(pm, '验收记录与确认');
        assert.strictEqual(await replacedDrawer.getByText('提示：原关联附件已遮蔽，已生效确认结论不变；可下方补传新版材料用于结项留档。', { exact: true }).count(), 0, '补传可用版本后遮蔽提示消失');
        assert.deepStrictEqual((await api(people.pm, 'GET', '/package-versions/' + vid)).snapshot_json.material_version_ids, [material.id]);
        await shot(pm, '验收补传后');
    }

    // reissue：抽屉里「重新发起」按钮的名字（验收是「重新发起新一版确认」，结项是「重新发起结项确认」）。
    async function assertReissueInDrawer(page, reader, pid, node, name, vid, reissue) {
        await visit(page, stage(pid, node));
        const box = panel(page, name);
        await T.target('step6-reissue-acceptance-and-closing', async () => {
            await box.getByText('✓ 已完成', { exact: true }).waitFor();
            assert.strictEqual(await box.getByRole('button', { name: reissue, exact: true }).count(), 0);
            const drawer = await T.openStageCard(page, name);
            await drawer.getByRole('button', { name: reissue, exact: true }).waitFor();
            await drawer.getByRole('button', { name: '关闭抽屉', exact: true }).click();
            await drawer.waitFor({ state: 'hidden' });
        });
        await visit(reader, stage(pid, node));
        const readOnlyDrawer = await T.openStageCard(reader, name);
        await readOnlyDrawer.getByText('✓ 已完成 · 已生效', { exact: true }).first().waitFor();
        assert.strictEqual(await readOnlyDrawer.getByRole('button', { name: reissue, exact: true }).count(), 0);
        const data = await api(people.pm, 'GET', '/package-versions/' + vid);
        await api(people.delegate, 'POST', '/packages/' + data.package.id + '/versions', {}, 403);
        const submit = '/package-versions/' + vid + '/submit';
        assert.strictEqual((await api(people.delegate, 'POST', submit, {}, 403)).code, 'SYSBUILD_FORBIDDEN');
        assert.strictEqual((await api(people.pm, 'POST', submit, {}, 409)).code, 'SYSBUILD_STATE');
    }

    return [[FOUR_GATES, async (pm) => {
        await visit(pm, '#new=1');
        const dialog = pm.locator('#sbuiDialog');
        await dialog.locator('[name="system_name"]').fill('第三步四关口_' + suffix);
        await dialog.locator('[name="build_type"]').selectOption('inhouse');
        await T.fillDemand(pm, '四关口演示需求部门');
        await dialog.getByRole('button', { name: '保存', exact: true }).click();
        await pm.getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
        const pid = Number(new URLSearchParams(new URL(pm.url()).hash.slice(1)).get('project'));
        const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const project = await api(people.pm, 'GET', '/projects/' + pid);
        const date = project.project.created_at.slice(0, 10);
        const nodes = Object.fromEntries(plan.nodes.map((n) => [n.template_key, n]));
        const leader = await pageFor(people.owner, options.mutation);
        const owner = await pageFor(people.delegate, options.mutation);
        try {
            // R2：立项必须带书面依据附件（无书面依据声明取消）；依据经接口上传，立项包草稿经「对方确认」页的草稿页保存并发起。
            const initiationText = '立项时确认的项目目标与交付范围';
            const basis = await T.addBasis(pid);
            const ipk = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            const ivid = (await api(people.pm, 'POST', '/packages/' + ipk + '/versions', {}, 201)).version.id;
            await visit(pm, '#project=' + pid + '&tab=packages&version=' + ivid);
            await pm.getByLabel(/^本版确认正文/).fill(initiationText);
            await pm.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '立项依据 · v' + basis.version_no, exact: true }).check();
            await pm.getByRole('button', { name: '保存本版草稿', exact: true }).click();
            await pm.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
            const savedIni = await api(people.pm, 'GET', '/package-versions/' + ivid);
            assert.strictEqual(savedIni.snapshot_json.text, initiationText);
            assert.deepStrictEqual(savedIni.snapshot_json.material_version_ids || [], [basis.id]);
            assert.strictEqual(savedIni.actions.submit, true, JSON.stringify(savedIni.submit_block));
            await confirmation(pm).click();
            await contains(pm, T.PENDING_HINT);
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + ivid)).version.status, 'pending');
            await shot(pm, '立项确认-PM');
            const initiation = ivid;
            await visit(owner.page,'#project='+pid+'&tab=packages&version='+ivid);
            assert.equal(await owner.page.getByRole('link',{name:'去确认（打开全文）→',exact:true}).count(),0);
            await decide(leader.page, pid, initiation, initiationText, '立项-领导');
            console.log('    四关口：PM 发起立项，领导本人确认，负责人无立项待办');

            for (const node of [nodes.b_dev, nodes.b_golive, nodes.p_closing]) {
                await api(people.pm, 'POST', '/nodes/' + node.id + '/schedule', { kind: 'plan', planned_start: date, planned_end: date }, 201);
            }
            // R3/R5：需求与计划确认须有开发方负责人，且是三方确认（需求方负责人、开发方负责人）；开发方经接口建立，其确认经接口完成。
            const devParty = await T.assignParty(pid, 'dev', '四关口开发方', people.admin);
            assert.ok(devParty.owner.member_id);
            // R2：需求文档卡已改为紧凑卡片，上传走卡片抽屉「上传完整需求文档」。
            await visit(pm, stage(pid, nodes.p_overall));
            const reqDrawer = await T.openStageCard(pm, '需求文档');
            await reqDrawer.getByRole('button', { name: '上传完整需求文档', exact: true }).click();
            await dialog.locator('[name="body"]').fill('范围确认原需求文档');
            await dialog.locator('[name="files"]').setInputFiles({ name: '需求文档.txt', mimeType: 'text/plain', buffer: Buffer.from('范围确认原需求文档') });
            await dialog.getByRole('button', { name: '保存候选材料版本', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            const demand = (await api(people.pm, 'GET', '/projects/' + pid + '/materials')).materials.find((m) => m.name === '需求文档' && m.node_id === nodes.p_overall.id).versions.at(-1);
            const overallText = '范围确认正文及本次冻结的职责节点';
            const opk = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'overall' }, 201)).package.id;
            const overall = (await api(people.pm, 'POST', '/packages/' + opk + '/versions', {}, 201)).version.id;
            await visit(pm, '#project=' + pid + '&tab=packages&version=' + overall);
            await pm.getByLabel(/^本期需求范围与边界说明/).fill(overallText);
            const lock = pm.getByRole('group', { name: /^本次锁定的需求与参考材料/ });
            const lockBox = lock.getByRole('checkbox', { name: '需求文档 · v' + demand.version_no, exact: true });
            if (!(await lockBox.isChecked())) await lockBox.check();
            await pm.getByRole('button', { name: '保存本版草稿', exact: true }).click();
            await pm.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
            const savedOverall = await api(people.pm, 'GET', '/package-versions/' + overall);
            assert.strictEqual(savedOverall.snapshot_json.text, overallText);
            assert.deepStrictEqual(savedOverall.snapshot_json.material_version_ids || [], [demand.id]);
            assert.strictEqual(savedOverall.actions.submit, true, JSON.stringify(savedOverall.submit_block));
            await confirmation(pm).click();
            await contains(pm, T.PENDING_HINT);
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + overall)).version.status, 'pending');
            await shot(pm, '需求与计划确认-PM');
            await notice(pm, leader.page, pid, '范围确认', 1, overall);
            const devTask = (await api(people.pm, 'GET', '/package-versions/' + overall + '/confirm-tasks')).tasks.find((t) => t.current_revision.required_member_id === devParty.owner.member_id);
            assert.ok(devTask, '开发方负责人有确认任务');
            const devOpened = await api(people.admin, 'GET', '/confirm-tasks/' + devTask.task_id);
            await api(people.admin, 'POST', '/confirm-tasks/' + devTask.task_id + '/decide', { revision_id: devOpened.revision.id, object_version_id: devOpened.task.object_version_id, decision: 'confirm', checkbox_text: devOpened.checkbox_texts.confirm });
            await decide(owner.page, pid, overall, overallText, '范围-负责人');
            console.log('    四关口：PM 带需求文档发起范围，领导只有知悉，负责人确认');

            const acceptance = await upload(pm, pid, nodes.b_golive, '验收记录', '验收原始记录和结论', '验收记录.txt');
            const acceptanceText = '验收确认的测试结果与交付记录';
            const accepted = await submitAcceptance(pm, pid, nodes.b_golive, acceptanceText, acceptance);
            await notice(pm, leader.page, pid, '验收确认', 2, accepted);
            await decide(owner.page, pid, accepted, acceptanceText, '验收-负责人');
            await assertReissueInDrawer(pm, owner.page, pid, nodes.b_golive, '验收记录与确认', accepted, '重新发起新一版确认');
            await demonstrateMaskedCards(pm, pid, nodes.b_golive, accepted, acceptance, leader.page);
            console.log('    四关口：验收生效后遮蔽唯一合格附件，材料卡待补、验收仍已生效，补传后材料卡恢复');

            await api(people.pm, 'POST', '/projects/' + pid + '/entries', { node_id: nodes.b_dev.id, form: { kind: 'report_cycle', cycle: 'weekly', first_due_on: date } }, 201);
            await api(people.pm, 'POST', '/nodes/' + nodes.b_dev.id + '/start', {});
            const alsoComplete = await api(people.pm, 'POST', '/batches/' + plan.batches[0].id + '/nodes', { name: '上线时一并完成的示例阶段' }, 201);
            await visit(pm, '#project=' + pid + '&tab=handover');
            await pm.getByRole('button', { name: '确认试运行结束并正式上线', exact: true }).click();
            await dialog.locator('[name="checked"]').check();
            await dialog.locator('input[name="complete_node_ids[]"][value="' + alsoComplete.node.id + '"]').check();
            const [live] = await Promise.all([
                pm.waitForResponse((res) => res.request().method() === 'POST' && res.url().endsWith('/batches/' + plan.batches[0].id + '/golive')),
                dialog.getByRole('button', { name: '记录正式上线', exact: true }).click(),
            ]);
            assert.strictEqual(live.status(), 200);
            assert.deepStrictEqual((await live.json()).completed_node_ids, [alsoComplete.node.id]);
            await dialog.waitFor({ state: 'hidden' });
            // 上线记录在事件时刻之后才完成。刷新服务端事实，跨过同秒边界再发起结项。
            let liveCardComplete = false;
            for (let attempt = 0; attempt < 25 && !liveCardComplete; attempt++) {
                const data = await api(people.pm, 'GET', '/projects/' + pid + '/materials');
                liveCardComplete = data.cards.some((card) => card.key === 'golive' && card.complete);
                if (!liveCardComplete) await delay(200);
            }
            assert.ok(liveCardComplete, '正式上线记录在规定时点后完成');
            await api(people.pm, 'POST', '/nodes/' + nodes.b_golive.id + '/materials/operations-handover/not-applicable', { reason: '自研演示由现有运维班组继续维护，无需独立交接' }, 201);
            await visit(pm, stage(pid, nodes.p_closing));
            await pm.getByRole('button', { name: '开始阶段', exact: true }).click();
            await pm.getByRole('heading', { name: '结项 · 进行中', exact: true }).waitFor();
            await pm.getByRole('button',{name:'完成阶段',exact:true}).click();
            await dialog.getByRole('heading',{name:'完成阶段 · '+nodes.p_closing.name,exact:true}).waitFor();
            assert.equal(await dialog.getByRole('button',{name:'确认完成',exact:true}).isDisabled(),true);
            await dialog.getByRole('button',{name:'关闭',exact:true}).click();
            await dialog.waitFor({state:'hidden'});
            const closingText = '结项确认的交接与交付记录';
            const closing = await submit(pm, pid, nodes.p_closing, '结项确认', closingText, []);
            await decide(leader.page, pid, closing, closingText, '结项-领导');
            await assertReissueInDrawer(pm, leader.page, pid, nodes.p_closing, '结项确认', closing, '重新发起结项确认');
            await visit(pm, stage(pid, nodes.p_closing));
            await pm.getByRole('button', { name: '完成阶段', exact: true }).click();
            await dialog.locator('[name="checked"]').check();
            await dialog.locator('input[name="complete_node_ids[]"][value="' + nodes.b_dev.id + '"]').check();
            await dialog.getByRole('button', { name: '确认完成', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            const final = await api(people.pm, 'GET', '/projects/' + pid);
            assert.strictEqual(final.project.status, 'closed');
            const finalPlan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            assert.strictEqual(finalPlan.nodes.find((n) => n.id === nodes.b_dev.id).status, 'closed');
            await shot(pm, '项目已结项');
            console.log('    四关口：PM 发起结项，领导只有知悉，负责人确认，PM 完成结项');
        } finally {
            await owner.context.close();
            await leader.context.close();
        }
    }]];
}

module.exports = { defineCases, FOUR_GATES };

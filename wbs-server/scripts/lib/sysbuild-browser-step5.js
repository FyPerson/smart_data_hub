'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const LIFECYCLE = 'U6 新增任务、定性、顺延确认、办理复核、汇总与结项';
const MANUAL = 'U6 内容包提交、改发、领导知悉、异议与改期的手动通知';
const S2_NOTIFY = 'S2 通知区提示条按当前状态选行、退回后重新通知、完成后仍可查询已读与发过的行不消失';
const S2_FORM = 'S2 新增任务弹窗只列可选阶段与已完成未定性的任务不进已结束折叠';

async function posted(page, tail, action, status = 200) {
    const [res] = await Promise.all([
        page.waitForResponse(r => r.request().method() === 'POST' && new URL(r.url()).pathname === '/api/sysbuild' + tail),
        action(),
    ]);
    const body = await res.json();
    assert.strictEqual(res.status(), status, tail + ': ' + JSON.stringify(body));
    return { body, sent: res.request().postDataJSON() };
}

// 动画完成并连续两帧位置稳定以后才截图，关闭按钮必须完整留在视口内。
async function captureDrawer(page, out, width) {
    await page.setViewportSize({width,height:1000});
    const drawer = page.locator('.sbui-drawer');
    const close = drawer.getByRole('button',{name:'关闭抽屉',exact:true});
    await close.waitFor();
    await drawer.evaluate(async el => {
        await Promise.all(el.getAnimations().map(a=>a.finished.catch(()=>{})));
    });
    const handle = await drawer.elementHandle();
    try {
        await page.waitForFunction(async el => {
            const frame = () => new Promise(resolve=>requestAnimationFrame(resolve));
            const measure = () => {
                const r=el.getBoundingClientRect();
                return [r.left,r.right,r.top,r.bottom];
            };
            const a=measure(); await frame(); const b=measure(); await frame(); const c=measure();
            return c[0]>=-1 && c[1]<=innerWidth+1 && c[1]>c[0] &&
                c.every((value,i)=>Math.abs(value-b[i])<0.25 && Math.abs(b[i]-a[i])<0.25);
        },handle,{timeout:8000});
    } finally { await handle.dispose(); }
    const box = await close.boundingBox();
    assert.ok(box && box.x>=0 && box.x+box.width<=width+1 && box.y>=0 && box.y+box.height<=1001,
        width+' 宽度下关闭按钮完整可见：'+JSON.stringify(box));
    await page.screenshot({path:path.join(out,'u6-task-detail-'+width+'.png'),animations:'disabled'});
}

async function stageProject(T, name, beforeStart) {
    const { people, api, project, assignParty, suffix, submitInitiation, preparePairVersion } = T;
    const pid = await project(name + '_' + suffix);
    const party = await assignParty(pid, 'demand', '原范围需求部门', people.owner, people.delegate);
    await assignParty(pid, 'dev', '实施方', people.outsider);
    const call = (method, route, data, code) => api(people.pm, method, route, data, code);
    const plan = await call('GET', '/projects/' + pid + '/plan');
    const dev = plan.nodes.find(n => n.template_key === 'b_dev');
    const closing = plan.nodes.find(n => n.template_key === 'p_closing');
    const milestone = plan.nodes.find(n => n.is_golive_milestone);
    if (beforeStart) await beforeStart(pid,dev);
    async function decide(person, tid, decision = 'confirm') {
        const seen = await api(person,'GET','/confirm-tasks/' + tid);
        return api(person,'POST','/confirm-tasks/' + tid + '/decide',{
            revision_id:seen.revision.id, object_version_id:seen.task.object_version_id,
            decision, checkbox_text:seen.checkbox_texts[decision], ...(decision === 'confirm' ? {} : {reason:'请补充验收依据'}),
        });
    }
    const ini = await submitInitiation(pid);
    await decide(people.owner,ini.task.task_id);
    for (const node of [closing,milestone]) await call('POST','/nodes/' + node.id + '/schedule',{
        kind:'plan', planned_start:'2026-11-02', planned_end:'2026-11-30',
    },201);
    const packages = await call('POST','/projects/' + pid + '/packages',{type:'overall'},201);
    const version = await call('POST','/packages/' + packages.package.id + '/versions',{},201);
    const vid = version.version.id, versions = '/package-versions/' + vid;
    await preparePairVersion(pid,vid,'overall');
    await call('POST',versions + '/submit',{});
    const tasks = (await call('GET',versions + '/confirm-tasks')).tasks;
    const members = (await call('GET','/projects/' + pid)).members;
    const assigned = tasks.map(task => {
        const member = members.find(m => m.id === task.current_revision.required_member_id);
        const person = Object.values(people).find(p => p.id === member.user_id);
        assert.ok(person, '本次修订有真实签认人');
        return {task,person};
    });
    assert.strictEqual(assigned.length,2);
    return {pid,party,dev,closing,milestone,batch:plan.batches[0].id,decide,call,vid,assigned};
}

function defineCases(T) {
    const { people, api, pageFor, visit, target, options, out, project, addMember, assignParty, sql, env, suffix } = T;
    const btn = (scope,name) => scope.getByRole('button',{name,exact:true});
    const dialog = page => page.locator('#sbuiDialog');
    const save = page => dialog(page).locator('form button[type="submit"]');
    const field = (scope,name) => scope.locator('[name="'+name+'"]');
    const stageHash = (pid,nid,task) => '#project='+pid+'&tab=plan&node='+nid+(task ? '&work_task='+task : '');
    return [[LIFECYCLE, async pm => {
        const s = await stageProject(T,'统一事项主路径',async(pid,dev)=>{
            await visit(pm,'#project='+pid);
            const head=pm.locator('.sbui-project-header');
            await head.waitFor();
            assert.strictEqual(await btn(head,'新增任务').count(),0,'项目尚无进行中阶段时，头部没有新增任务入口');
            await visit(pm,stageHash(pid,dev.id));
            await pm.getByRole('heading',{name:dev.name+' · 未开始',exact:true}).waitFor();
            assert.strictEqual(await btn(pm,'新增任务').count(),0,'未启动项目的阶段页也不提供新建入口');
        });
        for (const {task,person} of s.assigned) await s.decide(person,task.task_id);
        await s.call('POST','/nodes/'+s.dev.id+'/start',{});
        const stage = stageHash(s.pid,s.dev.id);
        const worker = await pageFor(people.outsider,options.mutation);
        const signer = await pageFor(people.delegate,options.mutation);
        const title = '核对库存月底变更_'+T.suffix;
        try {
            await visit(pm,'#project='+s.pid);
            await btn(pm.locator('.sbui-project-header'),'新增任务').click();
            assert.strictEqual(await field(dialog(pm),'node_id').inputValue(),String(s.dev.id),'概览默认选进行中的阶段');
            await btn(dialog(pm),'关闭').click();
            await visit(pm,stageHash(s.pid,s.milestone.id));
            await pm.getByRole('heading',{name:s.milestone.name+' · 未开始',exact:true}).waitFor();
            assert.strictEqual(await btn(pm,'新增任务').count(),1,'阶段页只有项目顶部的新建入口');
            await btn(pm.locator('.sbui-project-header'),'新增任务').click();
            const stageField=field(dialog(pm),'node_id');
            assert.strictEqual(await stageField.inputValue(),String(s.milestone.id),'默认带入正在看的阶段');
            assert.match(await stageField.locator('option:checked').innerText(),/未开始/,'选项显示阶段状态');
            await stageField.selectOption(String(s.dev.id));
            await field(dialog(pm),'title').fill(title);
            await field(dialog(pm),'body').fill('统一入口核对库存范围与上线日期。');
            await field(dialog(pm),'assignee_user_id').selectOption(String(people.outsider.id));
            const opened = await posted(pm,'/nodes/'+s.dev.id+'/tasks',()=>save(pm).click(),201);
            const task = opened.body.task, id = task.id, detail = stageHash(s.pid,s.dev.id,id);
            assert.deepStrictEqual([task.handle_status,task.rev,task.node_id],['todo',1,s.dev.id]);
            await pm.waitForURL(url=>url.hash===detail);
            await pm.locator('.sbui-item-detail').getByText(title,{exact:true}).first().waitFor();
            // 补充方案 F3：新增时默认勾「保存后钉钉通知负责人」——跳到详情时办理人那一行已发过（替身可能判发送失败，但一定不是「未发送」）
            await target('f3-create-notifies-assignee',async()=>{
                const assigneeRow=pm.locator('.sbui-item-detail .u-notify-row[data-notify="assignee"]');
                await assigneeRow.waitFor();
                assert.match(await assigneeRow.innerText(),/已于 .* 通知|通知失败/,'新增时已通知办理人');
                assert.strictEqual(await btn(assigneeRow,'重新通知').count(),1,'发过之后按钮是「重新通知」');
            });
            await visit(pm,stage);
            const list = pm.locator('.sbui-item-list');
            const row = list.getByRole('row').filter({hasText:title});
            await row.waitFor();
            await target('u6-task-list-columns', async () => {
                assert.deepStrictEqual(await list.locator('thead').first().getByRole('columnheader').allTextContents(),['任务','负责人','创建时间','计划完成','办理状态']);
                const cells = row.getByRole('cell');
                const now = await pm.evaluate(()=>new Date().getFullYear());
                const shown = task.created_at.slice(0,4) === String(now) ? task.created_at.slice(5,16) : task.created_at.slice(0,16);
                assert.strictEqual(await cells.nth(2).innerText(),shown);
                assert.strictEqual(await row.getByText(/钉钉/).count(),0);
            });
            await target('step5-task-link',async()=>{
                const entry=row.locator('.sbui-item-title');
                const params=new URLSearchParams((await entry.getAttribute('href')).replace(/^.*#/,''));
                assert.strictEqual(params.get('work_task'),String(id),'任务链接须携带 work_task，不能与内容确认的 task 混用');
                assert.strictEqual(params.has('task'),false);
                await entry.click();
            });
            const pmView = pm.locator('.sbui-item-detail');
            await pmView.getByText(title,{exact:true}).first().waitFor();
            await pmView.getByRole('heading',{name:'钉钉通知（手动触发）',exact:true}).waitFor();
            const returned=await api(people.outsider,'POST','/tasks/'+id+'/return',{expected_rev:task.rev,reason:'needs_classification'});
            await visit(pm,stage);
            await visit(pm,detail);
            await pmView.getByText('已交回，原因：需要先定性',{exact:false}).waitFor();
            await pmView.getByText('操作历史',{exact:true}).click();
            await pmView.getByRole('row').filter({hasText:'交回 PM'}).getByText('需要先定性',{exact:true}).waitFor();
            const reassigned=await s.call('POST','/tasks/'+id+'/assign',{expected_rev:returned.task.rev,assignee_user_id:people.outsider.id});
            await visit(pm,stage);
            await visit(pm,detail);
            const form = pmView.locator('.sbui-item-form');
            await form.locator('[data-value="now"]').click();
            await field(form,'kind').selectOption('feature');
            await field(form,'scope_impact').selectOption('increase');
            const classified = await posted(pm,'/tasks/'+id+'/classify',()=>btn(form,'保存定性').click());
            assert.strictEqual(classified.sent.expected_rev,reassigned.task.rev);

            await visit(worker.page,detail);
            await btn(worker.page,'报工时与日期影响').click();
            const impact = dialog(worker.page);
            await field(impact,'delay_node_id').selectOption(String(s.milestone.id));
            await field(impact,'delay_days').fill('3');
            const reported = await posted(worker.page,'/tasks/'+id+'/impact',()=>save(worker.page).click());
            const round = reported.body.task.confirm_rounds.find(r => r.status === 'pending');
            assert.ok(round, '有基线时，顺延需要需求部门签认');

            await visit(pm,stage);
            const reminder=pm.getByRole('link',{name:'待提醒确认 · '+title,exact:true});
            await reminder.waitFor();
            assert.strictEqual(new URLSearchParams((await reminder.getAttribute('href')).slice(1)).get('section'),'notifications');
            await reminder.click();
            await pmView.locator('[data-section="notifications"]').waitFor();
            await visit(signer.page,detail);
            const vote = signer.page.locator('[data-party-id="'+s.party.id+'"]');
            await target('u6-current-department-can-vote',async()=>{
                await btn(vote,'同意').waitFor({timeout:5000});
                await btn(vote,'同意').click();
            });
            const signed = await posted(signer.page,'/task-confirm-rounds/'+round.id+'/decide',()=>save(signer.page).click());
            assert.deepStrictEqual([signed.sent.party_id,signed.sent.expected_rev],[s.party.id,reported.body.task.rev]);
            assert.strictEqual(signed.body.task.confirm_rounds.find(r=>r.id===round.id).status,'agreed');

            // 383 P-M1：任务仍是待办、办理人已通知过（「✅ 已通知」只是信息）、本轮确认已出结论：平台管理员（没有代办表态、不是结论人）看到的提示条是「告知 PM 确认结果」，不被「✅ 已通知」盖住
            const [savedDing]=await sql(env.dbPath,'SELECT dingtalk_user_id FROM users WHERE id=?',[people.outsider.id]);
            await sql(env.dbPath,'UPDATE users SET dingtalk_user_id=? WHERE id=?',['s2-ding-'+people.outsider.id,people.outsider.id]);
            const infoAdmin=await pageFor(people.superAdmin,options.mutation);
            try {
                await s.call('POST','/tasks/'+id+'/notify',{expected_rev:signed.body.task.rev,force_resend:true});
                const notified=(await api(people.pm,'GET','/tasks/'+id)).task;
                assert.deepStrictEqual([notified.handle_status,notified.notify_summary.status],['todo','sent'],'前置：任务仍是待办、办理人已通知过');
                await visit(infoAdmin.page,detail);
                await infoAdmin.page.locator('.sbui-item-detail').getByText(title,{exact:true}).first().waitFor();
                await target('s2-gate-info-not-covering-confirm-result',async()=>{
                    const hint=infoAdmin.page.locator('.sbui-item-detail .sbui-gate-hint');
                    await hint.waitFor({timeout:6000});
                    const text=await hint.innerText();
                    assert.match(text,/告知\s*PM.*确认结果/,'「已通知办理人」的信息提示不盖住「告知 PM 确认结果」，实际：'+text);
                    assert.doesNotMatch(text,/已通知/,'提示条不是「✅ 已通知」，实际：'+text);
                });
            } finally {
                await infoAdmin.context.close();
                await sql(env.dbPath,'UPDATE users SET dingtalk_user_id=? WHERE id=?',[savedDing.dingtalk_user_id,people.outsider.id]);
            }

            await worker.page.reload({waitUntil:'domcontentloaded'});
            await worker.page.locator('#sbuiView[aria-busy="false"]').waitFor();
            await target('u6-assignee-can-submit',async()=>{
                await btn(worker.page,'提交自测，待验收').waitFor({timeout:5000});
                await btn(worker.page,'提交自测，待验收').click();
            });
            await field(dialog(worker.page),'text').fill('已完成库存核对自测，请提出人验收。');
            const submitted = await posted(worker.page,'/tasks/'+id+'/submit-review',()=>save(worker.page).click());
            assert.strictEqual(submitted.body.task.handle_status,'in_review');
            // F12：只有提出人（这里是建任务的 PM）验收；需求方代表人看不到验收按钮
            await signer.page.reload({waitUntil:'domcontentloaded'});
            await signer.page.locator('#sbuiView[aria-busy="false"]').waitFor();
            // 先等任务标题出现再数按钮：页面没画完时数到 0 不能算「看不到验收入口」
            await signer.page.locator('.sbui-item-detail').getByText(title,{exact:true}).first().waitFor();
            // 本轮确认已出结论、签认人是能告知 PM 的人且还没告知：即使任务已是待验收（这条路上没有他能点的行），提示条也先指向「告知 PM 确认结果」
            await target('s2-gate-confirm-result-first',async()=>{
                const hint=signer.page.locator('.sbui-item-detail .sbui-gate-hint');
                await hint.waitFor({timeout:6000});
                const text=await hint.innerText();
                assert.match(text,/本轮确认已出结论.*告知\s*PM/,'最后表态的部门负责人先看到「告知 PM 确认结果」，实际：'+text);
            });
            // 382 P-D1：同一时刻平台管理员（能代办告知 PM、但不是作出结论的人）打开：先按办理状态给「已提交自测…提醒验收」，不被「告知 PM」盖掉
            const admin=await pageFor(people.superAdmin,options.mutation);
            try {
                await visit(admin.page,detail);
                await admin.page.locator('.sbui-item-detail').getByText(title,{exact:true}).first().waitFor();
                await target('s2-gate-admin-not-concluder',async()=>{
                    const hint=admin.page.locator('.sbui-item-detail .sbui-gate-hint');
                    await hint.waitFor({timeout:6000});
                    const text=await hint.innerText();
                    assert.match(text,/已提交自测/,'管理员先看到办理状态提示，实际：'+text);
                    assert.doesNotMatch(text,/告知\s*PM/,'管理员不是作出结论的人，提示条不先指向「告知 PM」，实际：'+text);
                });
            } finally { await admin.context.close(); }
            assert.strictEqual(await signer.page.getByRole('button',{name:'验收通过',exact:true}).count(),0,'需求方其他人不能代提出人验收');
            await visit(pm,stage);
            await visit(pm,detail);
            await pm.getByRole('button',{name:'验收通过',exact:true}).click();
            await field(dialog(pm),'text').fill('库存结果验收到位');
            const done = await posted(pm,'/tasks/'+id+'/review',()=>save(pm).click());
            assert.strictEqual(done.sent.expected_submission_event_id,submitted.body.task.review.latest_submission.event_id);
            assert.strictEqual(done.body.task.handle_status,'done');

            // 补充方案 F10：已完成且没有后续的任务收进阶段列表底部「已结束（N）」，默认收起。
            //   上面这条任务是范围增加、尚未报工时，还要补报，留在上面的列表里；另造一条范围内的任务走完验收，它才进折叠
            const extraTitle='范围内小任务_'+T.suffix;
            const extra=(await s.call('POST','/nodes/'+s.dev.id+'/tasks',{title:extraTitle,assignee_user_id:people.outsider.id},201)).task;
            const extraClassified=await s.call('POST','/tasks/'+extra.id+'/classify',{expected_rev:extra.rev,kind:'feature',scope_impact:'in_scope',disposition:'now'});
            const extraSubmitted=await api(people.outsider,'POST','/tasks/'+extra.id+'/submit-review',{text:'范围内小任务自测说明',attachment_ids:[],expected_rev:extraClassified.task.rev});
            const extraDone=await s.call('POST','/tasks/'+extra.id+'/review',{decision:'approve',text:'验收到位',expected_rev:extraSubmitted.task.rev,
                expected_submission_event_id:extraSubmitted.task.review.latest_submission.event_id});
            assert.strictEqual(extraDone.task.handle_status,'done');
            await visit(pm,stage);
            await target('f10-ended-tasks-folded',async()=>{
                const ended=pm.locator('details').filter({has:pm.locator('summary',{hasText:/^已结束（\d+）$/})});
                await ended.first().waitFor({state:'attached'});
                assert.strictEqual(await ended.first().evaluate(el=>el.open),false,'默认收起');
                assert.strictEqual(await ended.first().getByText(extraTitle,{exact:true}).count(),1,'完成且没有后续的任务在折叠里');
                assert.strictEqual(await ended.first().getByText(extraTitle,{exact:true}).isVisible(),false,'收起时看不到');
                assert.strictEqual(await ended.first().getByText(title,{exact:true}).count(),0,'已完成但还缺工时的任务不进折叠');
                assert.strictEqual(await pm.locator('.sbui-item-list').first().getByRole('row').filter({hasText:title}).count(),1,'缺工时的任务留在上面的列表里');
            });

            await visit(pm,'#project='+s.pid+'&tab=plan');
            const summary = pm.getByRole('region',{name:'任务汇总',exact:true});
            await summary.waitFor();
            await summary.getByText('范围增加',{exact:true}).waitFor();
            await summary.getByText('1 项',{exact:true}).first().waitFor();
            await summary.getByText('3 天',{exact:true}).first().waitFor();
            await summary.getByText('查看汇总明细',{exact:true}).click();
            const delays=summary.getByRole('row').filter({hasText:s.milestone.name});
            await delays.getByText('3 天',{exact:true}).first().waitFor();

            // 先让批次正式上线，结项草稿的首个拦截就能明确落在这条未报工时的任务上。
            const acceptance = (await s.call('POST','/projects/'+s.pid+'/packages',{type:'batch_accept',batch_id:s.batch},201)).package.id;
            const acceptedVersion=(await s.call('POST','/packages/'+acceptance+'/versions',{},201)).version.id;
            await T.preparePairVersion(s.pid,acceptedVersion,'batch_accept');
            await s.call('POST','/package-versions/'+acceptedVersion+'/submit',{});
            const acceptTasks=(await s.call('GET','/package-versions/'+acceptedVersion+'/confirm-tasks')).tasks;
            assert.strictEqual(acceptTasks.length,1);
            await s.decide(people.delegate,acceptTasks[0].task_id);
            await s.call('POST','/batches/'+s.batch+'/golive',{});
            // 上线事件与当前时刻均按秒存储。等门禁真的读到“已正式上线”之后再检查结项。
            let live=false;
            for (let i=0; i<30 && !live; i++) {
                const materials=await s.call('GET','/projects/'+s.pid+'/materials');
                live=materials.cards.some(card=>card.key==='golive' && card.batch_id===s.batch && card.complete);
                if (!live) await new Promise(resolve=>setTimeout(resolve,200));
            }
            assert.ok(live,'上线事件已进入这个批次的结项核验事实');
            await s.call('POST','/nodes/'+s.milestone.id+'/materials/operations-handover/not-applicable',{reason:'该临时项目由原值班人员继续维护'},201);
            await s.call('POST','/nodes/'+s.closing.id+'/start',{});
            const closingPackage=(await s.call('POST','/projects/'+s.pid+'/packages',{type:'closing'},201)).package.id;
            const closingVersion=(await s.call('POST','/packages/'+closingPackage+'/versions',{},201)).version.id;
            const versionPath='/package-versions/'+closingVersion;
            const draft=await s.call('GET',versionPath);
            await s.call('PATCH',versionPath,{snapshot_json:{...draft.snapshot_json,text:'核对统一事项结项前置条件'}});
            await visit(pm,'#project='+s.pid+'&tab=packages&version='+closingVersion);
            await target('step5-closing-version-link',async()=>{
                const pending=pm.locator('.sbui-drawer section').filter({has:pm.getByRole('heading',{name:'待处理任务',exact:true})}).last();
                await pending.getByRole('link',{name:title,exact:true}).click({timeout:6000});
                await pm.locator('.sbui-item-detail').getByText(title,{exact:true}).first().waitFor();
            });
            await visit(pm,stageHash(s.pid,s.closing.id));
            const gate=pm.locator('ul.sbui-checklist').getByRole('link',{name:title,exact:true});
            const denied = await s.call('POST','/nodes/'+s.closing.id+'/close',{},409);
            const blockers = denied.blockers.find(b => b.code === 'PENDING_PROJECT_WORK').pending_work;
            assert.deepStrictEqual(blockers.filter(t=>t.id===id).map(t=>t.kind),['hours_missing']);
            await target('step5-closing-stage-link',async()=>{
                await gate.click({timeout:6000});
                await pm.locator('.sbui-item-detail').getByText(title,{exact:true}).first().waitFor();
            });
            for (const width of [1440,1280,1024]) await captureDrawer(pm,out,width);
        } finally {
            await signer.context.close();
            await worker.context.close();
        }
    }],[MANUAL, async pm => {
        const s=await stageProject(T,'统一手动通知');
        const demand=s.assigned.find(row=>row.person.id===people.delegate.id);
        const dev=s.assigned.find(row=>row.person.id===people.outsider.id);
        const rid=demand.task.current_revision.id;
        const count = async () => (await T.sql(T.env.dbPath,'SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id=?',[s.pid]))[0].n;
        assert.strictEqual(await count(),0,'业务提交不自动发送');
        await visit(pm,'#project='+s.pid+'&rev='+rid);
        await posted(pm,'/confirm-revisions/'+rid+'/notify',()=>btn(pm,'通知确认人').click());
        await posted(pm,'/confirm-revisions/'+rid+'/notify-leader',()=>btn(pm,'知会需求方领导').click());
        const before = await count();
        const reissued = await s.call('POST','/confirm-tasks/'+demand.task.task_id+'/reissue',{reason:'核验新版资料'});
        assert.strictEqual(await count(),before);
        const replacement=reissued.revision.id;
        await visit(pm,'#project='+s.pid+'&rev='+replacement);
        await posted(pm,'/confirm-revisions/'+replacement+'/notify',()=>btn(pm,'通知确认人').click());
        const signer=await pageFor(people.delegate,options.mutation);
        try {
            const prior=await count();
            await s.decide(people.delegate,demand.task.task_id,'object');
            assert.strictEqual(await count(),prior);
            await visit(signer.page,'#project='+s.pid+'&rev='+replacement);
            await posted(signer.page,'/confirm-revisions/'+replacement+'/notify-objection',()=>btn(signer.page,'告知 PM 有异议').click());
        } finally { await signer.context.close(); }
        await s.call('POST','/confirm-tasks/'+demand.task.task_id+'/reissue',{reason:'已补充验收依据'});
        await s.decide(people.delegate,demand.task.task_id);
        await s.decide(dev.person,dev.task.task_id);
        const baseline=await s.call('GET','/projects/'+s.pid+'/plan');
        const beforeChange=await count();
        const moved=await s.call('POST','/nodes/'+s.milestone.id+'/schedule',{kind:'plan',planned_start:'2026-11-02',planned_end:'2026-12-05',reason:'已确认交付调整',no_written_evidence:true,no_evidence_reason:'会议确认，本次记录原因'},201);
        const notice=(await T.sql(T.env.dbPath,"SELECT id FROM sysbuild_notices WHERE project_id=? AND ref_type='schedule_record' AND ref_id=? ORDER BY id",[s.pid,moved.record_id]))[0];
        assert.ok(notice && baseline.nodes.some(n=>n.id===s.milestone.id));
        assert.strictEqual(await count(),beforeChange);
        await visit(pm,stageHash(s.pid,s.milestone.id));
        await pm.locator('.sbui-stage-header-ops details').locator('summary').click();
        await btn(pm,'查看排期记录').click();
        await posted(pm,'/notices/'+notice.id+'/notify',()=>btn(pm,'通知需求部门负责人').click());
        const kinds=(await T.sql(T.env.dbPath,'SELECT DISTINCT purpose FROM sysbuild_send_intents WHERE project_id=? ORDER BY purpose',[s.pid])).map(x=>x.purpose);
        assert.deepStrictEqual(kinds,['confirm_reissue','confirm_request','decision_objected','leader_confirmation_notice','schedule_notice']);
    }],[S2_NOTIFY, async pm => {
        const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
        const undo=[];
        // 钉钉替身要有收件人的钉钉账号编号才算发送成功；绑之前记原值，用例结束时还原（夹具人物整套共用）
        const bindDing=async person=>{
            const [saved]=await sql(env.dbPath,'SELECT dingtalk_user_id FROM users WHERE id=?',[person.id]);
            await sql(env.dbPath,'UPDATE users SET dingtalk_user_id=? WHERE id=?',['s2-ding-'+person.id,person.id]);
            undo.push(()=>sql(env.dbPath,'UPDATE users SET dingtalk_user_id=? WHERE id=?',[saved.dingtalk_user_id,person.id]));
        };
        // 钉钉替身日志（<数据根>/external-calls.jsonl）里已有几条发送调用
        const stubSends=()=>{
            assert.ok(env.dataDir,'前置：本实例有数据根，能读钉钉替身日志');
            const file=path.join(env.dataDir,'external-calls.jsonl');
            if (!fs.existsSync(file)) return 0;
            return fs.readFileSync(file,'utf8').split('\n').filter(Boolean).map(line=>JSON.parse(line)).filter(r=>String(r.api).includes('batchSend')).length;
        };
        const pid=await project('S2通知_'+suffix);
        await addMember(pid,people.member);
        await assignParty(pid,'demand','S2通知需求部门',people.owner,people.delegate);
        const node=(await api(people.pm,'GET','/projects/'+pid+'/plan')).nodes.find(n=>n.template_key==='p_initiation');
        await api(people.pm,'POST','/nodes/'+node.id+'/start',{});
        const hash=id=>'#project='+pid+'&tab=plan&node='+node.id+'&work_task='+id;
        const read=async id=>(await api(people.pm,'GET','/tasks/'+id)).task;
        // 需求方代表人提出、成员办理：提出人（验收人）不是 PM，PM 页面看到的是「提醒提出人验收」
        const create=async title=>(await api(people.delegate,'POST','/nodes/'+node.id+'/tasks',{title,assignee_user_id:people.member.id},201)).task;
        const submit=async(id,text)=>api(people.member,'POST','/tasks/'+id+'/submit-review',{text,attachment_ids:[],expected_rev:(await read(id)).rev});
        const decide=async(id,decision,text)=>{
            const cur=await read(id);
            return api(people.delegate,'POST','/tasks/'+id+'/review',{decision,text,expected_rev:cur.rev,expected_submission_event_id:cur.review.latest_submission.event_id});
        };
        const row=(page,key)=>page.locator('.sbui-item-detail .u-notify-row[data-notify="'+key+'"]');
        const gate=page=>page.locator('.sbui-item-detail .sbui-gate-hint');
        const open=async(page,id)=>{
            await visit(page,''); // 同一地址再 goto 只是同文档跳转、不重读详情：先回项目列表
            await visit(page,hash(id));
            await page.locator('.sbui-item-detail [data-section="notifications"]').waitFor();
        };
        try {
            await bindDing(people.member);
            await bindDing(people.pm);
            // 任务 A：待办时通知过办理人 → 办理人提交 → 看 PM 页面的提示条（从没发过「报影响」）
            const a=await create('S2通知A_'+suffix);
            await api(people.pm,'POST','/tasks/'+a.id+'/notify',{expected_rev:a.rev});
            assert.strictEqual((await read(a.id)).notify_summary.status,'sent','前置：办理人已被通知过');
            await sleep(1300); // 时刻按秒存：让后面的退回晚于这次通知至少一秒
            await submit(a.id,'S2 第一轮自测说明');
            await open(pm,a.id);
            await target('s2-gate-in-review',async()=>{
                await gate(pm).waitFor();
                const text=await gate(pm).innerText();
                assert.match(text,/提醒提出人.*验收/,'待验收的提示条是「提醒提出人验收」，实际：'+text);
                assert.doesNotMatch(text,/工时|影响/,'不是「报工时与日期影响」，实际：'+text);
                assert.strictEqual(await pm.locator('.sbui-item-notify .u-notify-row').first().getAttribute('data-notify'),'review','此刻该点的那一行排最前');
            });
            // 提出人验收退回 → 办理人那一行最近一次送达早于退回：提示「重新通知」
            await decide(a.id,'reject','S2 退回重改');
            await open(pm,a.id);
            const assigneeRow=row(pm,'assignee');
            await target('s2-gate-rework-renotify',async()=>{
                await gate(pm).waitFor();
                const text=await gate(pm).innerText();
                assert.match(text,/已退回重改.*重新通知.*返工/,'退回场景的提示条，实际：'+text);
                assert.strictEqual(await btn(assigneeRow,'重新通知').count(),1,'办理人行给「重新通知」');
                assert.strictEqual(await pm.locator('.sbui-item-notify .u-notify-row').first().getAttribute('data-notify'),'assignee','办理人行排最前');
            });
            const sendsBefore=stubSends();
            const resent=await posted(pm,'/tasks/'+a.id+'/notify',()=>btn(assigneeRow,'重新通知').click());
            assert.strictEqual(resent.sent.force_resend,true,'重新通知带 force_resend');
            await target('s2-rework-renotify-delivered',async()=>{
                const [last]=await sql(env.dbPath,"SELECT recipient_user_id, status FROM sysbuild_send_intents WHERE project_id=? AND purpose='work_task_notify' ORDER BY id DESC LIMIT 1",[pid]);
                assert.deepStrictEqual([last.recipient_user_id,last.status],[people.member.id,'sent'],'最新一条发给办理人且已送达');
                assert.strictEqual(stubSends(),sendsBefore+1,'钉钉替身多收到一条消息');
                await gate(pm).waitFor({state:'detached',timeout:6000});
            });
            // 任务 B：通知过办理人，办理人提交、提出人验收通过 → 已完成后办理人行没有发送按钮，仍能查询已读
            const b=await create('S2通知B_'+suffix);
            await api(people.pm,'POST','/tasks/'+b.id+'/notify',{expected_rev:b.rev});
            await submit(b.id,'S2 B 自测说明');
            await decide(b.id,'approve','S2 验收通过');
            const doneB=await read(b.id);
            assert.deepStrictEqual([doneB.handle_status,doneB.notify_summary.status],['done','sent'],'前置：任务已完成、办理人通知已送达');
            await open(pm,b.id);
            await target('s2-query-read-after-done',async()=>{
                const line=row(pm,'assignee');
                await btn(line,'查询已读').waitFor({timeout:6000});
                assert.strictEqual(await btn(line,'重新通知').count()+await btn(line,'发送通知').count(),0,'已完成后这一行没有发送按钮，查询已读不该依赖发送权限');
            });
            // 点「查询已读」：请求打到本任务、体里 kind 是 assignee。本套件的钉钉替身没有已读回执（查询只会答「暂时无法查询」一类），
            //   所以「结果显示已读、按钮隐藏」这一步在此无法造出，不为它新造替身
            await target('s2-query-read-request',async()=>{
                const line=row(pm,'assignee');
                const asked=await posted(pm,'/tasks/'+b.id+'/notify-read-status',()=>btn(line,'查询已读').click());
                assert.deepStrictEqual(asked.sent,{kind:'assignee'},'查询已读请求体');
                await line.locator('.u-nr-read-result span').waitFor({timeout:6000});
            });
            // 383 C-M1：只读成员能打开任务就能查询已读（不看发送权限、也不因只读而隐藏），点击后请求照样发出
            await addMember(pid,people.readonly);
            const readonlyView=await pageFor(people.readonly,options.mutation);
            try {
                await visit(readonlyView.page,hash(b.id));
                await readonlyView.page.locator('.sbui-item-detail [data-section="notifications"]').waitFor();
                await target('s2-readonly-can-query-read',async()=>{
                    const line=row(readonlyView.page,'assignee');
                    await btn(line,'查询已读').waitFor({timeout:6000});
                    assert.strictEqual(await btn(line,'重新通知').count()+await btn(line,'发送通知').count(),0,'只读成员没有发送按钮');
                    const asked=await posted(readonlyView.page,'/tasks/'+b.id+'/notify-read-status',()=>btn(line,'查询已读').click());
                    assert.deepStrictEqual(asked.sent,{kind:'assignee'},'只读成员的查询已读请求体');
                });
            } finally { await readonlyView.context.close(); }
            // 任务 D：先送达，之后重发失败（办理人的钉钉号被清掉）——最近一次尝试失败了，但此前那条送达的通知还没读，仍能查询已读，重发按钮照旧
            const d=await create('S2通知D_'+suffix);
            await api(people.pm,'POST','/tasks/'+d.id+'/notify',{expected_rev:d.rev});
            assert.strictEqual((await read(d.id)).notify_summary.status,'sent','前置：D 的办理人已被通知过');
            await sql(env.dbPath,'UPDATE users SET dingtalk_user_id=NULL WHERE id=?',[people.member.id]);
            await api(people.pm,'POST','/tasks/'+d.id+'/notify',{expected_rev:(await read(d.id)).rev,force_resend:true});
            const failedD=(await read(d.id)).notify_summary;
            assert.ok(failedD.status==='failed' && failedD.last_sent_intent_id,'前置：最近一次重发失败，但此前送达的那条仍在：'+JSON.stringify(failedD));
            await open(pm,d.id);
            await target('s2-query-read-after-failed-resend',async()=>{
                const line=row(pm,'assignee');
                await btn(line,'重新通知').waitFor({timeout:6000});
                assert.match(await line.innerText(),/通知失败/,'最近一次失败显示为失败');
                assert.strictEqual(await btn(line,'查询已读').count(),1,'此前送达的那条未读，仍能查询已读');
            });
            // 任务 E：PM 直接定性、从没发过：定性那一行没有当前收件人也没有历史，因项目有现任 PM 仍显示「未发送」
            const e=await create('S2通知E_'+suffix);
            await api(people.pm,'POST','/tasks/'+e.id+'/classify',{expected_rev:e.rev,kind:'feature',scope_impact:'in_scope',disposition:'now'});
            await open(pm,e.id);
            await target('s2-pm-row-always',async()=>{
                const line=row(pm,'triage');
                await line.waitFor({timeout:6000});
                const text=await line.innerText();
                assert.match(text,/PM .*（定性与指派）/,'标签带角色与用途，实际：'+text);
                assert.match(text,/未发送/,'显示「未发送」，实际：'+text);
                assert.strictEqual(await line.locator('button').count(),0,'没有现任收件人：不出按钮');
            });
            // 任务 C：提出人提醒过 PM 定性，PM 定性之后这条通知没有现任收件人，但发过的行仍显示状态
            const c=await create('S2通知C_'+suffix);
            const sentPm=await api(people.delegate,'POST','/tasks/'+c.id+'/notify-pm',{kind:'triage',expected_rev:c.rev});
            assert.ok(sentPm.intents?.length===1,'前置：提醒 PM 定性已发出');
            await api(people.pm,'POST','/tasks/'+c.id+'/classify',{expected_rev:(await read(c.id)).rev,kind:'feature',scope_impact:'in_scope',disposition:'now'});
            await open(pm,c.id);
            await target('s2-sent-row-without-recipient',async()=>{
                const line=row(pm,'triage');
                await line.waitFor({timeout:6000});
                const text=await line.innerText();
                assert.match(text,/PM .*（定性与指派）/,'标签带角色与用途，实际：'+text);
                assert.match(text,/已于 .* 通知|已读|通知失败/,'显示发送状态，实际：'+text);
                assert.strictEqual(await line.locator('button').count(),0,'没有现任收件人：不出按钮');
            });
            // 任务 F：待办时提醒过办理人报工时与日期影响，任务验收完成后这条通知没有现任收件人（已完成不再要求报影响），但发过的行仍显示状态。
            //   （定性那一行因 PM 行常显，已不能用来区分「发过的行不消失」，所以换用这类按环节取消收件人的行）
            await sql(env.dbPath,'UPDATE users SET dingtalk_user_id=? WHERE id=?',['s2-ding-'+people.member.id,people.member.id]); // 任务 D 里清掉了办理人的钉钉号，这里补回
            const f=await create('S2通知F_'+suffix);
            const impactSent=await api(people.pm,'POST','/tasks/'+f.id+'/notify-impact',{expected_rev:f.rev});
            assert.ok(impactSent.intents?.length===1,'前置：提醒办理人报影响已发出');
            await submit(f.id,'S2 F 自测说明');
            await decide(f.id,'approve','S2 验收通过');
            await open(pm,f.id);
            await target('s2-sent-row-without-recipient-impact',async()=>{
                const line=row(pm,'impact_request');
                await line.waitFor({timeout:6000});
                const text=await line.innerText();
                assert.match(text,/办理人 .*（报工时与日期影响）/,'标签带角色与用途，实际：'+text);
                assert.match(text,/已于 .* 通知|已读|通知失败/,'显示发送状态，实际：'+text);
                assert.strictEqual(await line.locator('button').count(),0,'没有现任收件人：不出按钮');
            });
        } finally {
            for (const restore of undo.reverse()) await restore();
        }
    }],[S2_FORM, async pm => {
        const s=await stageProject(T,'S2弹窗与折叠');
        for (const {task,person} of s.assigned) await s.decide(person,task.task_id);
        await s.call('POST','/nodes/'+s.dev.id+'/start',{});
        const plan=await s.call('GET','/projects/'+s.pid+'/plan');
        const finished=plan.nodes.filter(n=>['closed','cancelled'].includes(n.status));
        assert.ok(finished.length>0,'前置：项目里有已完成或已取消的阶段，下面「不列已结束阶段」才不是空转：'+JSON.stringify(plan.nodes.map(n=>[n.name,n.status])));
        await visit(pm,'#project='+s.pid);
        await btn(pm.locator('.sbui-project-header'),'新增任务').click();
        const form=dialog(pm);
        const notifyLabel=form.locator('label').filter({hasText:'保存后钉钉通知负责人'});
        await target('s2-new-task-stage-options',async()=>{
            await field(form,'node_id').waitFor(); // 弹窗要等阶段与负责人名单读回来才画出
            const texts=await field(form,'node_id').locator('option').allTextContents();
            assert.ok(texts.length>0,'所属阶段有选项');
            for (const text of texts) assert.match(text,/进行中|未开始/,'所属阶段只列进行中与未开始的，实际：'+JSON.stringify(texts));
        });
        await target('s2-notify-checkbox-visibility',async()=>{
            const assignee=field(form,'assignee_user_id');
            await assignee.selectOption(String(people.outsider.id));
            assert.strictEqual(await notifyLabel.isVisible(),true,'选了别人：勾选项显示');
            await assignee.selectOption('');
            assert.strictEqual(await notifyLabel.isVisible(),false,'待指派：勾选项隐藏');
            assert.ok(await assignee.locator('option[value="'+people.pm.id+'"]').count()>0,'前置：负责人选项里有本人，才能测「本人」');
            await assignee.selectOption(String(people.pm.id));
            assert.strictEqual(await notifyLabel.isVisible(),false,'负责人是本人：勾选项隐藏');
        });
        await btn(form,'关闭').click();
        // 已完成但还没定性的任务：还有「待 PM 定性」的后续，不进「已结束」折叠
        const title='S2已完成未定性_'+suffix;
        const task=(await s.call('POST','/nodes/'+s.dev.id+'/tasks',{title,assignee_user_id:people.outsider.id},201)).task;
        const submitted=await api(people.outsider,'POST','/tasks/'+task.id+'/submit-review',{text:'S2 自测说明',attachment_ids:[],expected_rev:task.rev});
        const done=await s.call('POST','/tasks/'+task.id+'/review',{decision:'approve',text:'S2 验收通过',expected_rev:submitted.task.rev,
            expected_submission_event_id:submitted.task.review.latest_submission.event_id});
        assert.deepStrictEqual([done.task.handle_status,done.task.classification_state],['done','unclassified'],'前置：已完成、尚未定性');
        await visit(pm,stageHash(s.pid,s.dev.id));
        await target('s2-fold-unclassified-done',async()=>{
            await pm.locator('.sbui-item-list').first().getByRole('row').filter({hasText:title}).waitFor({timeout:6000});
            assert.strictEqual(await pm.locator('details').filter({has:pm.locator('summary',{hasText:/^已结束（\d+）$/})}).count(),0,'没有可收起的任务：不出「已结束」折叠');
        });
        // 382 C-M2：任务已建好，附带的通知请求失败（500）——任务照常建成、详情照常打开，详情挂上后提示「钉钉通知未确认」，不按「保存失败」留在表单里
        const failedNotify=/\/sysbuild\/tasks\/\d+\/notify$/;
        await pm.route(failedNotify,route=>route.fulfill({status:500,contentType:'application/json',body:JSON.stringify({code:'SYSBUILD_INTERNAL',message:'内部错误'})}));
        const notifyTitle='S2通知失败_'+suffix;
        try {
            await visit(pm,'#project='+s.pid);
            await btn(pm.locator('.sbui-project-header'),'新增任务').click();
            const createForm=dialog(pm);
            await field(createForm,'node_id').waitFor();
            await field(createForm,'title').fill(notifyTitle);
            await field(createForm,'assignee_user_id').selectOption(String(people.outsider.id));
            await target('s2-new-task-notify-failed-notice',async()=>{
                await save(pm).click();
                await pm.locator('.sbui-item-detail').getByText(notifyTitle,{exact:true}).first().waitFor({timeout:8000});
                await pm.locator('#sbuiNotice').getByText('任务已创建，钉钉通知未确认，请在通知区查看',{exact:true}).waitFor({timeout:6000});
            });
            const rows=await sql(env.dbPath,'SELECT COUNT(*) AS n FROM sysbuild_tasks WHERE project_id=? AND title=?',[s.pid,notifyTitle]);
            assert.strictEqual(Number(rows[0].n),1,'任务建成且只建一条（没有因通知失败留着表单重提）');
        } finally { await pm.unroute(failedNotify); }
        // 383 C-M5：通知请求正常返回（200）但发送结果是失败——同样提示「钉钉通知未确认」
        const failedResult=/\/sysbuild\/tasks\/\d+\/notify$/;
        await pm.route(failedResult,route=>route.fulfill({status:200,contentType:'application/json',body:JSON.stringify({ok:false,delivery:{id:0,outcome:'failed',reason:'测试替身：发送失败'},intent:null})}));
        const resultTitle='S2通知结果失败_'+suffix;
        try {
            await visit(pm,'#project='+s.pid);
            await btn(pm.locator('.sbui-project-header'),'新增任务').click();
            const resultForm=dialog(pm);
            await field(resultForm,'node_id').waitFor();
            await field(resultForm,'title').fill(resultTitle);
            await field(resultForm,'assignee_user_id').selectOption(String(people.outsider.id));
            await target('s2-new-task-notify-ok-false-notice',async()=>{
                await save(pm).click();
                await pm.locator('.sbui-item-detail').getByText(resultTitle,{exact:true}).first().waitFor({timeout:8000});
                await pm.locator('#sbuiNotice').getByText('任务已创建，钉钉通知未确认，请在通知区查看',{exact:true}).waitFor({timeout:6000});
            });
        } finally { await pm.unroute(failedResult); }
    }]];
}

const MUTATIONS = [
    {id:'u6-task-created-cell-lost',file:'sysbuild-item-view.js',from:"shortTime(t.created_at, year)",to:"'—'",expect:LIFECYCLE,expectFailure:'[u6-task-list-columns]'},
    {id:'step5-task-url-overwrites-confirmation',file:'sysbuild-work.js',from:"tab:'plan',node,work_task:id",to:"tab:'plan',node,task:id",expect:LIFECYCLE,expectFailure:'[step5-task-link]'},
    {id:'step5-hide-task-result',file:'sysbuild-work.js',from:"action('submit',act.submit_review,",to:"action('submit',false,",expect:LIFECYCLE,expectFailure:'[u6-assignee-can-submit]'},
    {id:'u6-current-department-cannot-vote',file:'sysbuild-work.js',from:'if (vote.can_decide)',to:'if (false)',expect:LIFECYCLE,expectFailure:'[u6-current-department-can-vote]'},
    {id:'step5-missing-closing-version-link',file:'sysbuild-packages.js',from:'A.row(...A.work.closingItemLinks(detail.project.id,data.submit_block.pending_work))',to:'null',expect:LIFECYCLE,expectFailure:'[step5-closing-version-link]'},
    {id:'step5-missing-closing-stage-link',file:'sysbuild-plan.js',from:'if (r.pending_work?.length) item.appendChild',to:'if (false) item.appendChild',expect:LIFECYCLE,expectFailure:'[step5-closing-stage-link]'},
    // S2 前端修复批：M1 查询已读还原成依赖发送按钮 / M2 待验收仍选「报影响」那一行、退回后不比送达时刻 / M3 没有现任收件人的行消失 / 折叠口径还原 / 弹窗阶段与勾选项
    {id:'s2-query-read-needs-send',file:'sysbuild-work.js',from:"if (row.read && row.summary?.last_sent_intent_id && !row.summary.read) {",to:"if (row.read && row.send && row.summary?.last_sent_intent_id && !row.summary.read) {",expect:S2_NOTIFY,expectFailure:'[s2-query-read-after-done]'},
    // 380/381 修复批：M-3 查询已读还原成「最近一次尝试必须是 sent」/ M-1 确认结果不再优先于办理状态 / L-1 PM 行不再常显
    {id:'s2-query-read-needs-last-attempt-sent',file:'sysbuild-work.js',from:"if (row.read && row.summary?.last_sent_intent_id && !row.summary.read) {",to:"if (row.read && row.summary?.status==='sent' && !row.summary.read) {",expect:S2_NOTIFY,expectFailure:'[s2-query-read-after-failed-resend]'},
    // 383 修复批：C-M1 查询已读又按只读隐藏 / P-M1 「✅ 已通知」盖住告知 PM / C-M5 建任务后通知响应体判失败去掉
    {id:'s2-query-read-hidden-for-readonly',file:'sysbuild-work.js',from:"if (row.read && row.summary?.last_sent_intent_id && !row.summary.read) {",to:"if (row.read && !detail.me?.is_readonly && row.summary?.last_sent_intent_id && !row.summary.read) {",expect:S2_NOTIFY,expectFailure:'[s2-readonly-can-query-read]'},
    {id:'s2-gate-info-covers-confirm-result',file:'sysbuild-work.js',from:"(statusPick && !statusPick.info ? statusPick : (confirmResult() || statusPick))",to:"(statusPick || confirmResult())",expect:LIFECYCLE,expectFailure:'[s2-gate-info-not-covering-confirm-result]'},
    {id:'s2-new-task-notify-result-ignored',file:'sysbuild-work.js',from:"try { notifyUnconfirmed=deliveryNeedsAttention(deliveriesOf(await A.request(endpoint(created)+'/notify',{method:'POST',body:{expected_rev:created.rev}},c))); }",to:"try { await A.request(endpoint(created)+'/notify',{method:'POST',body:{expected_rev:created.rev}},c); }",expect:S2_FORM,expectFailure:'[s2-new-task-notify-ok-false-notice]'},
    {id:'s2-gate-confirm-result-not-first',file:'sysbuild-work.js',from:"? confirmResult() || byStatus()",to:"? byStatus()",expect:LIFECYCLE,expectFailure:'[s2-gate-confirm-result-first]'},
    // 382 修复批：P-D1 去掉「是不是作出结论的人」判断（管理员也被「告知 PM」盖住）/ C-M2 建任务后通知失败不再提示
    //   P-L1（本人分支把 confirmResult() || byStatus() 对调）试过，判不红：本人分支里最后表态的部门负责人没有办理状态那一路能点的行，两种顺序都落到「告知 PM」，
    //   优先级只在同一用户能同时发 result 与 confirm_result 时起作用，夹具太重未覆盖——登记为残余，不留判不红的变异在表里。
    {id:'s2-gate-ignores-concluder-check',file:'sysbuild-work.js',from:"&& Number(lastRound.concluded_by)===Number(A.state.userId);",to:";",expect:LIFECYCLE,expectFailure:'[s2-gate-admin-not-concluder]'},
    {id:'s2-new-task-notify-failure-silent',file:'sysbuild-work.js',from:"A.notice('任务已创建，钉钉通知未确认，请在通知区查看');",to:"void 0;",expect:S2_FORM,expectFailure:'[s2-new-task-notify-failed-notice]'},
    {id:'s2-pm-row-not-always',file:'sysbuild-work.js',from:"const pmAlways=key==='triage' && !!nameWhenGone;",to:"const pmAlways=false;",expect:S2_NOTIFY,expectFailure:'[s2-pm-row-always]'},
    {id:'s2-gate-in-review-picks-impact',file:'sysbuild-work.js',from:"if (status==='in_review') return pick('review',t=>",to:"if (status==='in_review') return pick('impact_request',t=>",expect:S2_NOTIFY,expectFailure:'[s2-gate-in-review]'},
    {id:'s2-gate-rework-ignores-send-time',file:'sysbuild-work.js',from:"(s.status==='sent' && earlier(s.last_sent_at,rejectedAt))",to:"false",expect:S2_NOTIFY,expectFailure:'[s2-gate-rework-renotify]'},
    {id:'s2-sent-row-vanishes-without-recipient',file:'sysbuild-work.js',from:"if (hasSent(n.summary) || pmAlways) add({key,label:role+(nameWhenGone",to:"if (pmAlways) add({key,label:role+(nameWhenGone",expect:S2_NOTIFY,expectFailure:'[s2-sent-row-without-recipient-impact]'},
    {id:'s2-fold-ignores-unclassified',file:'sysbuild-work.js',from:"const ended=tasks.filter(settledOf);",to:"const ended=tasks.filter(t=>['done','closed','na'].includes(t.handle_status) && !['pending','declined'].includes(t.classification_state));",expect:S2_FORM,expectFailure:'[s2-fold-unclassified-done]'},
    {id:'s2-new-task-lists-finished-stages',file:'sysbuild-work.js',from:"const choices=stages.filter(node=>['in_progress','not_started'].includes(node.status));",to:"const choices=stages;",expect:S2_FORM,expectFailure:'[s2-new-task-stage-options]'},
    {id:'s2-notify-checkbox-shows-for-self',file:'sysbuild-work.js',from:"notifyField.hidden=!assignee.value || Number(assignee.value)===Number(A.state.userId);",to:"notifyField.hidden=!assignee.value;",expect:S2_FORM,expectFailure:'[s2-notify-checkbox-visibility]'},
];
module.exports = {defineCases, stageProject, MUTATIONS};

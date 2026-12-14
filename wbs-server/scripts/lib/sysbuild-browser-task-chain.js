'use strict';

const assert = require('node:assert/strict');
const { stageProject, captureDrawer } = require('./sysbuild-browser-step5');

const button = (root,name) => root.getByRole('button',{name,exact:true});
const step = page => page.locator('.sbui-current-step');
const field = (root,name) => root.locator('[name="'+name+'"]');
const dialog = page => page.locator('#sbuiDialog');
const route = (pid,node) => '#project='+pid+'&tab=plan&node='+node;
const titleLink = (page,name) => page.locator('.sbui-task-results').getByRole('link',{name,exact:true});
async function submit(page,root,tail,expected=200) {
    const [reply]=await Promise.all([
        page.waitForResponse(r=>r.request().method()==='POST' && new URL(r.url()).pathname==='/api/sysbuild'+tail),
        root.locator('button[type=submit]').click(),
    ]);
    const body=await reply.json();
    assert.equal(reply.status(),expected,tail+' '+body.message);
    return {body,sent:reply.request().postDataJSON()};
}

function defineCases(T) {
    const { people,api,visit,pageFor,options,out }=T;
    async function setup(label) {
        const s=await stageProject(T,label);
        for (const item of s.assigned) await s.decide(item.person,item.task.task_id);
        return s;
    }

    async function workspace(pm) {
        const s=await setup('任务工作台');
        const base='#project='+s.pid;
        await visit(pm,base);
        await pm.getByRole('heading',{name:'全项目任务',exact:true}).waitFor();
        assert.equal(await button(pm,'新增任务').count(),0);
        const rail=pm.getByRole('navigation',{name:'项目导航'});
        const plan=await s.call('GET','/projects/'+s.pid+'/plan');
        const links=rail.locator('a[href*="&node="]');
        assert.deepEqual(await links.evaluateAll(rows=>rows.map(a=>Number(new URLSearchParams(a.hash.slice(1)).get('node')))),plan.display_stage_ids);
        await rail.getByRole('link',{name:'项目记录',exact:true}).click();
        await pm.getByRole('heading',{name:'项目基础档案'}).waitFor();
        await s.call('POST','/nodes/'+s.dev.id+'/start',{});
        await api(people.pm,'PUT','/projects/'+s.pid+'/test-env',{
            url:'http://192.0.2.10:48081/fixture', data_status:'desensitized', account_guide:'按团队说明登录',
        });
        await visit(pm,base+'&tab=overview');
        await pm.getByRole('heading',{name:s.dev.name+' · 进行中',exact:true}).waitFor();
        assert.equal(await pm.locator('.sbui-chain-stat').count(),6);
        // 用户 12-14：顶部下拉菜单点菜单以外任意处或按 Esc 收起，点菜单里面不收。
        const guide=pm.locator('details.sbui-project-more').filter({has:pm.locator('summary',{hasText:'流转规则'})});
        const isOpen=()=>guide.evaluate(el=>el.open);
        await guide.locator('summary').click();
        assert.equal(await isOpen(),true);
        await guide.locator('.sbui-flow-help strong').click();
        assert.equal(await isOpen(),true);
        await pm.getByRole('heading',{name:s.dev.name+' · 进行中',exact:true}).click();
        assert.equal(await isOpen(),false);
        await guide.locator('summary').click();
        assert.equal(await isOpen(),true);
        await pm.keyboard.press('Escape');
        assert.equal(await isOpen(),false);
        // 399 L-1：焦点在菜单内控件上时按 Esc，菜单收起且焦点回到该菜单的 summary。
        //   用头部「更多」（内有按钮）；「测试环境」菜单在页面已有测试环境条时会自行收起并滚动定位，不适合这里。
        const headMore=pm.locator('header.sbui-project-header details.sbui-project-more').filter({has:pm.locator(':scope > summary',{hasText:'更多'})});
        await headMore.locator(':scope > summary').click();
        const inner=headMore.locator('button, a').first();
        await inner.focus();
        assert.equal(await inner.evaluate(el=>document.activeElement===el),true);
        await pm.keyboard.press('Escape');
        assert.equal(await headMore.evaluate(el=>el.open),false);
        assert.equal(await headMore.locator(':scope > summary').evaluate(el=>document.activeElement===el),true);
        await button(pm,'新增任务').click();
        const form=dialog(pm);
        assert.equal(await field(form,'node_id').inputValue(),String(s.dev.id));
        assert.equal(await field(form,'assignee_user_id').count(),0);
        assert.equal(await field(form,'node_id').locator('option[value="'+s.milestone.id+'"]').count(),0);
        const title='开发待办_'+T.suffix;
        await field(form,'title').fill(title);
        // 用户 12-14：去掉「钉钉通知下一位处理人」复选框，提交后不自动发钉钉。
        assert.equal(await field(form,'notify_next').count(),0);
        // 398 L-3：保存后不得自动发通知，只提示去通知区发送。PM 自建任务时下一位就是本人，服务端 next_notify 为空，
        //   所以在响应里注入一条 next_notify（旧代码见到它会立即请求 notify-pm），再断言请求次数为 0、出现提示。
        let pmNotified=0;
        const countPm=async handler=>{ pmNotified++; await handler.fulfill({json:{ok:false,deliveries:[{outcome:'failed'}]}}); };
        const createPath='**/api/sysbuild/nodes/'+s.dev.id+'/tasks';
        const inject=async handler=>{
            if (handler.request().method()!=='POST') return handler.continue();
            const response=await handler.fetch();
            const json=await response.json();
            json.next_notify=[{kind:'triage',task_id:json.task.id,round_id:null,recipients:[{user_id:people.pm.id,name:'PM'}]}];
            await handler.fulfill({response,json});
        };
        await pm.route('**/api/sysbuild/tasks/*/notify-pm',countPm);
        await pm.route(createPath,inject);
        let added;
        try {
            added=await submit(pm,form,'/nodes/'+s.dev.id+'/tasks',201);
            // 399 L-3：确认注入命中（页面拿到的响应确含注入的 next_notify），否则下面「0 次请求」可能只是本来就无可通知。
            assert.deepEqual(added.body.next_notify.map(n=>[n.kind,n.task_id]),[['triage',added.body.task.id]]);
            await step(pm).getByRole('heading',{name:'待 PM 处理',exact:true}).waitFor();
            await pm.locator('#sbuiNotice').getByText('需要提醒下一位处理人时，请在通知区发送钉钉通知',{exact:false}).waitFor();
            assert.equal(pmNotified,0);
        } finally {
            await pm.unroute(createPath,inject);
            await pm.unroute('**/api/sysbuild/tasks/*/notify-pm',countPm);
        }
        assert.equal(Object.hasOwn(added.sent,'assignee_user_id'),false);
        const id=added.body.task.id;
        await step(pm).getByRole('heading',{name:'待 PM 处理',exact:true}).waitFor();
        await pm.locator('.sbui-task-env-strip').getByText('数据已脱敏',{exact:true}).waitFor();
        await button(pm.locator('.sbui-drawer'),'关闭抽屉').click();
        await titleLink(pm,title).waitFor();
        assert.equal(new URL(pm.url()).hash,route(s.pid,s.dev.id));
        await titleLink(pm,title).click();
        await step(pm).waitFor();
        await pm.keyboard.press('Escape');
        await pm.locator('.sbui-drawer').waitFor({state:'hidden'});
        assert.equal(new URL(pm.url()).hash,route(s.pid,s.dev.id));
        // 用户 12-14：点整行任意处（这里点编号格，不是链接）同样打开抽屉。
        await pm.locator('.sbui-task-results').getByRole('row').filter({hasText:title}).getByRole('cell',{name:'#'+id,exact:true}).click();
        await step(pm).waitFor();
        assert.equal(new URLSearchParams(new URL(pm.url()).hash.slice(1)).get('work_task'),String(id));
        await pm.keyboard.press('Escape');
        await pm.locator('.sbui-drawer').waitFor({state:'hidden'});
        await pm.locator('[data-filter="dev"]').click();
        assert.equal(await titleLink(pm,title).count(),0);
        await pm.locator('[data-filter="mine"]').click();
        await titleLink(pm,title).waitFor();
        await pm.getByRole('searchbox',{name:'搜索编号或标题'}).fill('没有匹配的任务');
        assert.equal(await titleLink(pm,title).count(),0);
        await pm.getByRole('searchbox',{name:'搜索编号或标题'}).clear();
        await button(pm,'完成阶段').click();
        await dialog(pm).getByRole('link',{name:title,exact:true}).waitFor();
        assert.ok(await button(dialog(pm),'确认完成').isDisabled());
        await button(dialog(pm),'关闭').click();
        const done=await s.call('POST','/nodes/'+s.dev.id+'/tasks',{title:'终态折叠'},201);
        await s.call('POST','/tasks/'+done.task.id+'/judge',{expected_rev:done.task.rev,disposition:'next'});
        await visit(pm,base+'&tab=plan&task_list=1');
        await pm.locator('.sbui-task-results summary').filter({hasText:'已结束（1）'}).waitFor();
        // 398 M-2：已结束分组的表格嵌在折叠里，点整行（编号格）同样打开抽屉。
        const endedFold=pm.locator('.sbui-task-results details').filter({has:pm.locator('summary',{hasText:'已结束（1）'})});
        if (!(await endedFold.evaluate(el=>el.open))) await endedFold.locator('summary').click();
        await endedFold.getByRole('row').filter({hasText:'终态折叠'}).getByRole('cell',{name:'#'+done.task.id,exact:true}).click();
        await pm.locator('.sbui-drawer').waitFor();
        assert.equal(new URLSearchParams(new URL(pm.url()).hash.slice(1)).get('work_task'),String(done.task.id));
        await pm.keyboard.press('Escape');
        await pm.locator('.sbui-drawer').waitFor({state:'hidden'});
        const cols=await pm.locator('.sbui-task-results thead').first().getByRole('columnheader').allTextContents();
        assert.deepEqual(cols,['编号','类型','标题','所属阶段','状态','当前负责','工时','计划完成','操作']);
        await pm.getByText('范围与工期汇总',{exact:true}).click();
        await pm.getByRole('region',{name:'任务汇总',exact:true}).waitFor();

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
        await pm.locator('.sbui-drawer').getByRole('link',{name:title,exact:true}).click();
        await pm.locator('.sbui-item-header').getByRole('heading',{name:title,exact:true}).waitFor();
        await visit(pm,base);
        await pm.getByRole('heading',{name:'全项目任务',exact:true}).waitFor();
        await visit(pm,route(s.pid,s.closing.id));
        await button(pm,'完成阶段').click();
        const blocked=await s.call('POST','/nodes/'+s.closing.id+'/close',{},409);
        assert.ok(blocked.blockers.some(b=>b.pending_work?.some(row=>row.id===id)));
        await dialog(pm).getByRole('link',{name:title,exact:true}).click();
        await pm.locator('.sbui-item-header').getByRole('heading',{name:title,exact:true}).waitFor();
        for (const width of [1440,1280,1024]) await captureDrawer(pm,out,width);
    }

    async function flow(pm) {
        const s=await setup('事项抽屉');
        await s.call('POST','/nodes/'+s.dev.id+'/start',{});
        const worker=await pageFor(people.outsider,options.mutation);
        const demand=await pageFor(people.delegate,options.mutation);
        const create=async name=>(await s.call('POST','/nodes/'+s.dev.id+'/tasks',{title:name},201)).task;
        const open=async (page,t)=> {
            const address=route(s.pid,s.dev.id)+'&work_task='+t.id+'&section=classify';
            // 再次进入同一地址时浏览器会复用原文档。其他角色已提交，须刷新到刚才操作后的版本。
            if (new URL(page.url()).hash === address) {
                await page.reload({waitUntil:'domcontentloaded'});
                await page.locator('#sbuiView[aria-busy="false"]').waitFor();
            } else await visit(page,address);
            await step(page).waitFor();
            await page.locator('.sbui-item-header').getByText(t.title,{exact:true}).waitFor();
        };
        const choose=async (page,name,value)=>field(step(page),name).selectOption(String(value));
        const preview=(page,text)=>step(page).locator('.sbui-destination').filter({hasText:text}).waitFor({timeout:8000});
        async function judge(task) {
            await open(pm,task);
            assert.ok(await button(step(pm),'提交初判').isDisabled());
            await choose(pm,'disposition','now');
            await choose(pm,'kind','bug');
            await choose(pm,'scope_impact','in_scope');
            await choose(pm,'route','dev');
            await choose(pm,'assignee_user_id',people.outsider.id);
            await preview(pm,'待开发评估');
        }
        async function save(page,task,action,state) {
            assert.equal(await field(step(page),'notify_next').count(),0);
            const {body,sent}=await submit(page,step(page),'/tasks/'+task.id+'/'+action);
            assert.equal(sent.expected_rev,task.rev);
            assert.equal(body.task.rev,task.rev+1);
            assert.equal(body.task.handle_status,state);
            return body.task;
        }
        try {
            const first=await create('主流程_'+T.suffix);
            await judge(first);
            const assessed=await save(pm,first,'judge','dev_review');
            const dev=worker.page;
            await open(dev,assessed);
            assert.equal(await button(step(dev),'直接标为完成').count(),0);
            await choose(dev,'decision','agree');
            await preview(dev,'待办理');
            const ready=await save(dev,assessed,'assess','todo');
            await button(step(dev),'提交自测').waitFor();
            await field(step(dev),'text').fill('已在测试环境逐项核对');
            await field(step(dev),'work_hours').fill('4.5');
            const submitted=await save(dev,ready,'submit-review','in_review');
            assert.equal(submitted.work_hours,4.5);
            await open(pm,submitted);
            await button(step(pm),'直接标为完成').waitFor();
            await button(step(pm),'提交验收结论').waitFor();
            const match=new RegExp('/api/sysbuild/tasks/'+first.id+'$');
            const hide=async handler=>{
                const res=await handler.fetch();
                const data=await res.json();
                data.task.actions.complete=false;
                data.task.actions.review=false;
                await handler.fulfill({response:res,json:data});
            };
            await pm.route(match,hide);
            try {
                await open(pm,submitted);
                assert.equal(await button(step(pm),'直接标为完成').count(),0);
                assert.equal(await button(step(pm),'提交验收结论').count(),0);
            } finally { await pm.unroute(match,hide); }
            await open(pm,submitted);
            await choose(pm,'decision','approve');
            const done=await save(pm,submitted,'review','done');
            await step(pm).getByRole('heading',{name:'已完成',exact:true}).waitFor();
            assert.equal(done.review.history.length,2);
            await pm.getByText('操作历史（'+done.history.length+'）',{exact:true}).click();
            await pm.locator('.sbui-item-detail').getByText('验收通过',{exact:true}).first().waitFor();

            const second=await create('提交分歧_'+T.suffix);
            await judge(second);
            const review=await save(pm,second,'judge','dev_review');
            await open(dev,review);
            await choose(dev,'decision','dispute');
            await choose(dev,'scope_impact','increase');
            await field(step(dev),'reason').fill('需追加范围');
            await preview(dev,'待 PM 复核');
            const disputed=await save(dev,review,'assess','pm_review');
            await open(pm,disputed);
            await choose(pm,'decision','escalate');
            await field(step(pm),'reason').fill('请确认交付范围');
            await preview(pm,'待需求方拍板');
            const pending=await save(pm,disputed,'pm-review','confirming');
            assert.equal(pending.current_round.mode,'arbitration');
            await open(demand.page,pending);
            await choose(demand.page,'decision','dev');
            await preview(demand.page,'拍板即批准');
            const decision=await submit(demand.page,step(demand.page),'/task-confirm-rounds/'+pending.current_round.id+'/arbitrate');
            assert.equal(decision.body.task.handle_status,'todo');
            assert.equal(decision.body.task.scope_impact,'increase');
            assert.equal(decision.body.task.basis_round_id,pending.current_round.id);

            const stale=await create('过期初判_'+T.suffix);
            await judge(stale);
            const changed=await s.call('POST','/tasks/'+stale.id+'/judge',{expected_rev:stale.rev,disposition:'next'});
            const conflict=await submit(pm,step(pm),'/tasks/'+stale.id+'/judge',409);
            assert.equal(conflict.sent.expected_rev,stale.rev);
            await pm.locator('#sbuiNotice').getByText(conflict.body.message,{exact:false}).waitFor();
            await step(pm).getByRole('heading',{name:'已关闭',exact:true}).waitFor();
            assert.equal(await button(step(pm),'提交初判').count(),0);
            assert.equal((await s.call('GET','/tasks/'+stale.id)).task.rev,changed.task.rev);

            // 用户 12-14：提交后不自动发钉钉（原用例验证自动发送失败的提示），改为验证不发、只提示去通知区手动发送。
            const message=await create('提交后不自动通知_'+T.suffix);
            await judge(message);
            const path='**/tasks/'+message.id+'/notify-assess';
            let sent=0;
            const count=async handler=>{
                sent++;
                await handler.fulfill({json:{ok:false,deliveries:[{outcome:'failed'}]}});
            };
            await pm.route(path,count);
            try {
                assert.equal(await field(step(pm),'notify_next').count(),0);
                await submit(pm,step(pm),'/tasks/'+message.id+'/judge');
                await pm.locator('#sbuiNotice').getByText('需要提醒下一位处理人时，请在通知区发送钉钉通知',{exact:false}).waitFor();
                await step(pm).getByRole('heading',{name:'待开发评估',exact:true}).waitFor();
                assert.equal(sent,0);
            } finally { await pm.unroute(path,count); }
        } finally {
            await worker.context.close();
            await demand.context.close();
        }
    }
    return [['事项流转 骨架与列表',workspace],['事项流转 抽屉主链路与分歧拍板',flow]];
}

module.exports = { defineCases };

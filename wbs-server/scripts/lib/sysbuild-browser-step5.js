'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const MANUAL = 'U6 内容包提交、改发、领导知悉、异议与改期的手动通知';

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

async function stageProject(T, name) {
    const { people, api, project, assignParty, suffix, submitInitiation, preparePairVersion } = T;
    const pid = await project(name + '_' + suffix);
    const party = await assignParty(pid, 'demand', '原范围需求部门', people.owner, people.delegate);
    await assignParty(pid, 'dev', '实施方', people.outsider);
    const call = (method, route, data, code) => api(people.pm, method, route, data, code);
    const plan = await call('GET', '/projects/' + pid + '/plan');
    const dev = plan.nodes.find(n => n.template_key === 'b_dev');
    const closing = plan.nodes.find(n => n.template_key === 'p_closing');
    const milestone = plan.nodes.find(n => n.is_golive_milestone);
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
    const { people, visit, pageFor, options } = T;
    const btn = (scope,name) => scope.getByRole('button',{name,exact:true});
    const stageHash = (pid,nid) => '#project='+pid+'&tab=plan&node='+nid;
    return [[MANUAL, async pm => {
        const s=await stageProject(T,'统一手动通知');
        const demand=s.assigned.find(row=>row.person.id===people.delegate.id);
        const dev=s.assigned.find(row=>row.person.id===people.outsider.id);
        const rid=demand.task.current_revision.id;
        const count = async () => (await T.sql(T.env.dbPath,'SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id=?',[s.pid]))[0].n;
        assert.strictEqual(await count(),0,'业务提交不自动发送');
        await visit(pm,'#project='+s.pid+'&rev='+rid);
        const original = await btn(pm,'通知确认人').elementHandle();
        await posted(pm,'/confirm-revisions/'+rid+'/notify',()=>btn(pm,'通知确认人').click());
        // 第一次发送后会重读名单并替换按钮，在新一轮控件可用后再发领导知会。
        await pm.waitForFunction(button=>!button.isConnected,original);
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
    }]];
}

module.exports = { defineCases, stageProject, captureDrawer };

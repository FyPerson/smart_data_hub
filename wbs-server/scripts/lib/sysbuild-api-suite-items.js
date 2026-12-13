'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { beginTask } = require('./sysbuild-api-suite-task-chain');

function defineItemCases({test, U, api, sqlGet, sqlRun, confirm: H, getModuleDir}) {
  test('U2 管理员补录未开始的结项，预览和落库都记录跳过未结事项', async () => {
    const pid=await H.newProject('outsource');
    const dev=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const closing=await sqlGet("SELECT id,status FROM sysbuild_nodes WHERE project_id=? AND template_key='p_closing'",[pid]);
    assert.equal(closing.status,'not_started');
    const started=await api(U.pm,'POST','/sysbuild/nodes/'+dev.id+'/start',{});
    assert.equal(started.status,200,started.text);
    const task=await api(U.pm,'POST','/sysbuild/projects/'+pid+'/tasks',{title:'收口前仍有未定性事项'});
    assert.equal(task.status,201,task.text);
    const url='/sysbuild/nodes/'+closing.id+'/admin-complete';
    const preview=await api(U.superAdmin,'GET',url+'-preview');
    assert.equal(preview.status,200,preview.text);
    const skipped=preview.body.skipped_blockers;
    assert.ok(skipped.some(item=>item.source==='close' && item.code==='PENDING_PROJECT_WORK' &&
      item.message.includes('收口前仍有未定性事项')));
    const result=await api(U.superAdmin,'POST',url,{reason:'补录实际结束时间，跳过事项校验原因已核对'});
    assert.equal(result.status,200,result.text);
    const event=await sqlGet("SELECT payload_json FROM sysbuild_events WHERE project_id=? AND object_id=? AND event_type='node_closed' ORDER BY id DESC LIMIT 1",[pid,closing.id]);
    assert.deepEqual(JSON.parse(event.payload_json).skipped_blockers,skipped);
  });
  test('U3 两本账按执行依据入账，登记不计工时，审批与撤销分开',async () => {
    const dir=getModuleDir ? getModuleDir() : path.resolve(__dirname,'../../routes/sysbuild');
    const {ledgerOf,needsWorkHours}=require(path.join(dir,'task-facts.js'));
    const base={id:1,title:'新增列',node_id:8,handle_status:'todo',scope_impact:'increase',basis_round_id:2,work_hours:4};
    const basis={id:2,task_id:1,mode:'confirm',status:'agreed',scope_version_id:7,kind:'feature',scope_impact:'increase',delay_node_id:9,delay_days:3};
    const later={...basis,id:3,round_no:99,status:'declined'};
    const read=(patch,round=basis)=>ledgerOf([{...base,...patch}],[round,later]);
    const counted=read({});
    assert.deepEqual([counted.added_hours,counted.scope[0].round_id,counted.scope[0].kind,counted.approved_delays[0].delay_days],[4,2,'feature',3]);
    for(const patch of [{basis_round_id:null},{handle_status:'pm_pending'},{handle_status:'closed',close_kind:'withdrawn'}]) {
      assert.equal(read(patch).scope.length,0);
    }
    const registered=read({},{...basis,scope_version_id:null});
    assert.deepEqual([registered.scope.length,registered.added_hours,registered.before_baseline.length,registered.approved_delays.length],[0,0,1,1]);
    assert.equal(read({},{...basis,scope_impact:'in_scope',scope_version_id:null}).before_baseline.length,0);
    assert.equal(read({},{...basis,mode:'arbitration',status:'decided',arbitration_choice:'dev'}).scope.length,1);
    assert.equal(read({handle_status:'closed',close_kind:'scope_removed'},{...basis,scope_impact:'decrease',delay_days:null}).scope.length,1);
    for (const status of ['pm_pending','dev_review','lead_review','pm_review','confirming','in_review','closed','done']) {
      assert.equal(needsWorkHours({...base,handle_status:status,work_hours:null}),false);
    }
    assert.equal(needsWorkHours({...base,work_hours:null}),true);
    assert.equal(needsWorkHours({...base,work_hours:0}),false);
    assert.equal(needsWorkHours({...base,handle_status:'rework',work_hours:null}),true);
  });

  test('U3 基线前顺延单列，登记与批准分集，移除按范围账阻断',async () => {
    const {pid,task,change,demand,post,node,raw}=await fixture();
    const pending=await change(U.pm,task,'judge',{disposition:'now',kind:'feature',scope_impact:'increase',route:'pm',delay_node_id:node.id,delay_days:3});
    const vote=await post(U.del,'/task-confirm-rounds/'+pending.current_round.id+'/decide',{expected_rev:pending.rev,party_id:demand.party,decision:'agree'});
    assert.equal(vote.status,200,vote.text);
    const summary=(await api(U.pm,'GET','/sysbuild/projects/'+pid+'/task-summary')).body;
    assert.deepEqual([summary.scope.length,summary.before_baseline.length,summary.approved_delays[0].delay_days,summary.added_hours],[0,1,3,0]);
    assert.equal(summary.counts.increase,0);
    assert.equal(summary.counts.missing_work_hours,1);
    assert.equal((await raw(U.superAdmin,vote.body.task,'remove',{reason:'登记允许移除'})).status,200);
  });

  test('U2 项目结项读写门禁同源：开工前、办理中与终态排除', async () => {
    const pid=await H.newProject();
    const dev=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const closing=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='p_closing'",[pid]);
    const post=(tail,body)=>api(U.pm,'POST','/sysbuild'+tail,body);
    for (const node of [dev,closing]) assert.equal((await post('/nodes/'+node.id+'/start',{})).status,200);
    const created=await post('/nodes/'+dev.id+'/tasks',{title:'需核对的范围变更'});
    assert.equal(created.status,201,created.text);
    const id=created.body.task.id, taskUrl='/tasks/'+id;
    const blocked=async expected=>{
      const plan=await api(U.pm,'GET','/sysbuild/projects/'+pid+'/plan');
      assert.equal(plan.status,200,plan.text);
      const write=await post('/nodes/'+closing.id+'/close',{});
      assert.equal(write.status,409,write.text);
      const read=plan.body.nodes.find(n=>n.id===closing.id);
      for(const list of [read.close_blockers,write.body.blockers]) {
        const relevant=list.find(b=>b.code==='PENDING_PROJECT_WORK')?.pending_work || [];
        assert.deepEqual(relevant.filter(t=>t.id===id).map(t=>t.kind),expected);
      }
    };
    await blocked(['unfinished']);
    assert.equal((await post(taskUrl+'/judge',{kind:'feature',scope_impact:'increase',disposition:'now',route:'pm',expected_rev:1})).status,200);
    await blocked(['unfinished']);
    assert.equal((await post(taskUrl+'/complete',{work_hours:3,expected_rev:2})).status,200);
    await blocked([]);
    const duplicate=await post('/nodes/'+dev.id+'/tasks',{title:'重复的范围变更'});
    assert.equal((await post('/tasks/'+duplicate.body.task.id+'/withdraw',{reason:'重复',expected_rev:1})).status,200);
    const plan=await api(U.pm,'GET','/sysbuild/projects/'+pid+'/plan');
    assert.ok(!plan.body.nodes.find(n=>n.id===closing.id).close_blockers.some(b=>b.code==='PENDING_PROJECT_WORK'));
  });
  async function fixture({effective=false,creator=U.del}={}) {
    const pid=await H.newProject();
    const demand=await H.seedParty(pid,'需求部门',U.own,U.del);
    await H.seedDevParty(pid,'开发部门',U.x1,U.x2);
    if (effective) await H.produceEffectiveOverall(pid);
    const node=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post=(uid,path,body)=>api(uid,'POST','/sysbuild'+path,body);
    const started=await post(U.pm,'/nodes/'+node.id+'/start',{});
    assert.equal(started.status,200,started.text);
    const task=(await post(creator,'/projects/'+pid+'/tasks',{title:'验证任务流转'})).body.task;
    const path='/tasks/'+task.id;
    const raw=(uid,t,action,body={})=>post(uid,path+'/'+action,{expected_rev:t.rev,...body});
    async function change(uid,t,action,body) {
      const response=await raw(uid,t,action,body);
      assert.equal(response.status,200,response.text);
      assert.equal(response.body.task.rev,t.rev+1);
      return response.body.task;
    }
    const dev=()=>change(U.pm,task,'judge',{disposition:'now',route:'dev',kind:'bug',scope_impact:'in_scope',assignee_user_id:U.x2});
    const ready=async()=>change(U.x2,await dev(),'assess',{decision:'agree'});
    const submit=async()=>change(U.x2,await ready(),'submit-review',{text:'已完成联调并自测'});
    return {pid,demand,node,post,task,path,raw,change,dev,ready,submit};
  }

  test('U2 提出人验收可退回重改并确认本轮提交，旧提交通知不能确认新一轮', async () => {
    const {submit,change,raw}=await fixture();
    const t=await submit();
    const back=await change(U.del,t,'review',{decision:'reject',text:'重新核对'});
    const again=await change(U.x2,back,'submit-review',{text:'已经重新核对完成'});
    assert.equal(again.review.rounds,2);
    assert.notEqual(again.review.latest_submission.event_id,t.review.latest_submission.event_id);
    assert.equal((await raw(U.del,t,'review',{decision:'approve'})).status,409);
    assert.equal((await change(U.del,again,'review',{decision:'approve'})).handle_status,'done');
  });

  test('U2 管理员编辑和移除保留审计记录，已计入范围的任务读写两端均拒绝移除', async () => {
    const {task,change,raw,demand,post}=await fixture({effective:true});
    const title='更正原始标题';
    const edited=await change(U.superAdmin,task,'admin-edit',{title,reason:'文字错误'});
    assert.equal(edited.history[0].details.changes.title.from,task.title);
    const t=await change(U.pm,edited,'judge',{disposition:'now',kind:'feature',scope_impact:'increase',route:'pm'});
    const vote=await post(U.del,'/task-confirm-rounds/'+t.current_round.id+'/decide',{expected_rev:t.rev,party_id:demand.party,decision:'agree'});
    assert.equal(vote.status,200,vote.text);
    const approved=vote.body.task;
    assert.equal((await raw(U.superAdmin,approved,'remove',{reason:'禁止移除'})).status,409);
    const detail=await api(U.superAdmin,'GET','/sysbuild/tasks/'+task.id);
    assert.equal(detail.body.task.actions.admin_remove,false);
  });

  test('U2 改判重开清空旧结束字段，重新处理必须带原因', async () => {
    const {task,raw,change}=await fixture();
    const closed=await change(U.pm,task,'judge',{disposition:'no',disposition_text:'取消'});
    assert.equal((await raw(U.pm,closed,'reopen')).status,400);
    const next=await change(U.pm,closed,'reopen',{reason:'改变计划'});
    assert.deepEqual([next.close_kind,next.result_text,next.resolved_at,next.resolved_by],[null,null,null,null]);
  });

  test('U2 提交复核后禁止改派和自批，PM 直接结案校验版本', async () => {
    const {submit,change,raw}=await fixture();
    const t=await submit();
    assert.equal((await raw(U.pm,t,'assign',{assignee_user_id:U.x1})).status,409);
    assert.equal((await raw(U.x2,t,'review',{decision:'approve'})).status,403);
    assert.equal((await raw(U.pm,t,'complete',{expected_rev:t.rev-1})).status,409);
    assert.equal((await change(U.pm,t,'complete',{})).review.status,'closed');
  });

  test('U2 指派、交回、重新指派和撤销绑定所见版本', async () => {
    const {dev,change,raw}=await fixture();
    const assigned=await dev();
    const next=await change(U.pm,assigned,'assign',{assignee_user_id:U.x1});
    const t=await change(U.x1,next,'assess',{decision:'agree'});
    const returned=await change(U.x1,t,'return',{reason:'review_plan',text:'调整范围'});
    assert.equal((await raw(U.pm,t,'withdraw',{reason:'旧表单'})).status,409);
    const end=await change(U.pm,returned,'withdraw',{reason:'重复录入'});
    assert.equal(end.close_kind,'withdrawn');
  });

  test('U2 无进行中阶段保留说明编辑历史，阶段开始后支持默认归属与指定阶段新增任务', async () => {
    const pid = await H.newProject();
    const project = '/sysbuild/projects/' + pid;
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'", [pid]);
    const nodePath = '/sysbuild/nodes/' + node.id;
    const create = (path, title) => api(U.pm, 'POST', path + '/tasks', {title});
    const get = (path) => api(U.pm, 'GET', path);
    assert.equal((await get(project)).body.actions.create_task, false);
    const beforeStart = (await get(project + '/tasks')).body;
    assert.equal(beforeStart.actions.create, false);
    assert.equal(beforeStart.default_node_id, null);
    for (const path of [project,nodePath]) assert.equal((await create(path,'前期记录')).status,409);
    assert.equal((await sqlGet('SELECT count(*) AS n FROM sysbuild_tasks WHERE project_id=?',[pid])).n,0);

    const goal = '前期核对现有流程';
    const before = (await get(project)).body.project.goal;
    assert.equal((await api(U.pm,'PATCH',project,{goal})).status,200);
    const event = await sqlGet("SELECT operator_id,created_at,payload_json FROM sysbuild_events WHERE project_id=? AND event_type='project_updated' ORDER BY id DESC LIMIT 1",[pid]);
    assert.equal(event.operator_id,U.pm);
    assert.ok(event.created_at);
    assert.deepEqual(JSON.parse(event.payload_json),{before:{goal:before},after:{goal}});

    const started = await api(U.pm,'POST',nodePath+'/start',{});
    assert.equal(started.status,200,started.text);
    assert.equal((await get(project)).body.actions.create_task,true);
    const afterStart = (await get(project + '/tasks')).body;
    assert.equal(afterStart.actions.create,true);
    assert.equal(afterStart.default_node_id,node.id);
    for (const path of [project,nodePath]) {
      const created = await create(path,'核对阶段交付');
      assert.equal(created.status,201,created.text);
      const task = created.body.task;
      assert.equal(task.handle_status,'pm_pending');
      assert.equal(task.rev,1);
      assert.equal(task.node_id,node.id);
      assert.equal(task.assignee_user_id,null);
      assert.ok(task.created_at);
    }
    // 用户 12-10 裁定①：只能给进行中、未开始的阶段新增任务；已完成（closed）的阶段 409
    const later = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='p_closing'",[pid]);
    const notStarted = await create('/sysbuild/nodes/'+later.id,'未开始阶段的任务');
    assert.equal(notStarted.status,201,'未开始的阶段可以新增：'+notStarted.text);
    assert.equal(notStarted.body.task.node_id,later.id);
    await sqlRun("UPDATE sysbuild_nodes SET status='closed', opened_at=datetime('now','localtime'), closed_at=datetime('now','localtime') WHERE id=?",[later.id]);
    const onClosed = await create('/sysbuild/nodes/'+later.id,'已完成阶段的任务');
    assert.equal(onClosed.status,409,onClosed.text);
    assert.equal(onClosed.body.code,'SYSBUILD_STATE');
    assert.equal(onClosed.body.message,'该阶段已结束，不能新增任务');
    assert.equal((await sqlGet('SELECT count(*) AS n FROM sysbuild_tasks WHERE node_id=?',[later.id])).n,1,'被拒的请求不新增任务');
  });
  // 补充方案 v1.1（12-10）：流转通知补缺口与验收人——交回的办理人提醒 PM、PM 直接完成后告知提出人、提出人自己验收通过不告知自己、
  //   确认出结论后由作出结论的人告知 PM、查询已读只查已送达的那一条。
  test('F4 / F8 / F5 / F12 流转通知：交回、验收结果、个人待办与查询已读',async () => {
    const {pid,task,ready,raw,change,path}=await fixture({creator:U.x2});
    const t=await ready();
    const result=await change(U.x2,t,'submit-review',{text:'已经自测通过，申请验收'});
    assert.equal(result.holders[0].user_id,U.pm);
    const approved=await raw(U.pm,result,'review',{decision:'approve'});
    assert.equal(approved.status,200,approved.text);
    assert.deepEqual(approved.body.next_notify.map(n=>[n.kind,n.recipients[0].user_id]),[['result',U.x2]]);
    assert.equal((await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id=?',[pid])).n,0);
    const notice=await raw(U.pm,approved.body.task,'notify-result');
    assert.equal(notice.status,200,notice.text);
    assert.equal(notice.body.intents[0].recipient_user_id,U.x2);
    assert.notEqual(notice.body.deliveries[0].outcome,'skipped');
    const intent=notice.body.intents[0].id;
    await sqlRun("UPDATE sysbuild_send_intents SET status='sent',last_error=NULL WHERE id=?",[intent]);
    const read=await api(U.pm,'POST','/sysbuild'+path+'/notify-read-status',{kind:'result'});
    assert.equal(read.body.intent_id,intent);
    assert.equal(task.handle_status,'pm_pending');
  });

  test('F4 环节界线：交回后、完成后不沿用上一环节的通知记录；任务通知按现任办理人汇总；查询已读缺收件人', async () => {
    const pid = await H.newProject();
    await H.seedParty(pid,'环节界线部门',U.own,U.del);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const create=(uid,title,assignee)=>beginTask(post,U,uid,'/projects/'+pid+'/tasks',title,assignee);
    const old = '2020-01-01 00:00:00';
    const seedSent = (taskId,purpose,uid) => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,created_at,updated_at) VALUES (?,?,'work_task',?,?,'dingtalk','sent',1,?,?)",
      [pid,purpose,taskId,uid,old,old]);

    // 提醒 PM 定性：上一环节（交回之前）发过的不算；交回后汇总为未通知、点发送不被当成重复拒掉
    const t = await create(U.pm,'交回界线',U.del);
    await seedSent(t.id,'task_triage_notice',U.pm);
    assert.equal((await view(U.del,t.id)).item_notifications.triage.summary.status,'none','进入新环节后排除旧发送');
    const ret=await post(U.del,'/tasks/'+t.id+'/return',{reason:'review_plan',text:'计划需复查',expected_rev:t.rev});
    assert.equal(ret.status,200,ret.text);
    const returned = await view(U.del,t.id);
    assert.equal(returned.handle_status,'pm_pending');
    assert.equal(returned.item_notifications.triage.summary.status,'none','交回后只算交回事件之后的意图');
    assert.equal(returned.item_notifications.triage.recipients[0].notify_summary.status,'none');
    const sentT = await post(U.del,'/tasks/'+t.id+'/notify-pm',{kind:'triage',expected_rev:returned.rev});
    assert.equal(sentT.status,200,'显示未通知时点发送不能被当成重复：'+sentT.text);
    assert.equal(sentT.body.intents.length,1);
    // 再点一次：这一环节已送达过 → 要求确认重发（判重按同一界线仍然生效）
    await sqlRun("UPDATE sysbuild_send_intents SET status='sent', last_error=NULL WHERE id=?",[sentT.body.intents[0].id]);
    const again = await post(U.del,'/tasks/'+t.id+'/notify-pm',{kind:'triage',expected_rev:returned.rev});
    assert.equal(again.status,409,again.text);
    assert.equal(again.body.code,'SYSBUILD_ALREADY_NOTIFIED');
    // 查询已读：不带 user_id 且只有唯一收件人（PM）时取它；没有收件人时 400（字段 user_id）
    const readT = await post(U.del,'/tasks/'+t.id+'/notify-read-status',{kind:'triage'});
    assert.equal(readT.status,200,readT.text);
    assert.equal(readT.body.intent_id,sentT.body.intents[0].id);
    const noRecipient=await post(U.pm,'/tasks/'+t.id+'/notify-read-status',{kind:'confirm'});
    assert.equal(noRecipient.status,400,noRecipient.text);
    assert.equal(noRecipient.body.field,'user_id');

    // 告知提出人结果：完成之前发过的不算
    const r = await create(U.del,'完成界线',U.pm);
    await seedSent(r.id,'task_result_notice',U.del);
    const done=await post(U.pm,'/tasks/'+r.id+'/complete',{text:'线下已核对',expected_rev:r.rev});
    assert.equal(done.status,200,done.text);
    const finished = await view(U.pm,r.id);
    assert.equal(finished.item_notifications.result.summary.status,'none','完成后只算完成之后的意图');
    const sentR = await post(U.pm,'/tasks/'+r.id+'/notify-result',{expected_rev:finished.rev});
    assert.equal(sentR.status,200,sentR.text);
    assert.equal(sentR.body.intents.length,1);

    // 任务通知汇总按现任办理人：换办理人后旧办理人收到过的不显示
    const w = await create(U.pm,'办理人汇总',U.del);
    await sqlRun("UPDATE sysbuild_tasks SET status_since='2019-12-31 00:00:00' WHERE id=?",[w.id]);
    await seedSent(w.id,'work_task_notify',U.del);
    assert.equal((await view(U.pm,w.id)).notify_summary.status,'sent');
    const reassigned=await post(U.pm,'/tasks/'+w.id+'/assign',{assignee_user_id:U.own,expected_rev:w.rev});
    assert.equal(reassigned.status,200,reassigned.text);
    assert.equal(reassigned.body.task.notify_summary.status,'none','换办理人后汇总不含旧办理人的记录');
    const listed = (await api(U.pm,'GET','/sysbuild/projects/'+pid+'/tasks')).body.tasks.find(x=>x.id===w.id);
    assert.equal(listed.notify_summary.status,'none','列表与详情同源');
  });

  // 380 H-1（在途判重带环节界线）的用例在 sysbuild-api-suite-fb1.js（382 C-M1：要核「最终送达、通道恰好 +1」，需要那边的钉钉绑定与通道计数）。
  // 380 M-2 / M-3：查询已读——result 不传 user_id 也解析得出提出人（任务未办结、靠确认轮次结论发的 result）；「最近一次送达」摘要与查已读取自同一条意图（送达时刻最晚的，不是编号最大的）
  test('380 M-2 M-3 查询已读：已办结的 result 不传收件人也能解析，摘要与查已读同取送达最晚的那条', async () => {
    const pid = await H.newProject();
    const party = await H.seedParty(pid,'查询已读部门',U.own,U.del);
    await H.produceEffectiveOverall(pid);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const create=async (uid,title)=>(await post(uid,'/projects/'+pid+'/tasks',{title})).body.task;
    const e=await create(U.del,'结果仅在终态通知');
    const cls=await post(U.pm,'/tasks/'+e.id+'/judge',{expected_rev:e.rev,kind:'feature',scope_impact:'increase',disposition:'now',route:'pm'});
    assert.equal(cls.status,200,cls.text);
    const pending=cls.body.task;
    assert.equal(pending.confirm_rounds[0].concluded_by,null);
    const voted=await post(U.del,'/task-confirm-rounds/'+pending.current_round.id+'/decide',{expected_rev:pending.rev,party_id:party.party,decision:'agree'});
    assert.equal(voted.status,200,voted.text);
    assert.equal(voted.body.task.confirm_rounds[0].concluded_by,U.del);
    assert.equal(voted.body.task.item_notifications.result.allowed,false);
    const end=await post(U.pm,'/tasks/'+e.id+'/complete',{expected_rev:voted.body.task.rev,work_hours:1});
    assert.equal(end.status,200,end.text);
    const ready=end.body.task;
    assert.deepEqual(ready.item_notifications.result.recipients.map(r=>r.user_id),[U.del]);
    const resultSent = await post(U.pm,'/tasks/'+e.id+'/notify-result',{expected_rev:ready.rev});
    assert.equal(resultSent.status,200,resultSent.text);
    const resultIntent = resultSent.body.intents[0].id;
    await sqlRun("UPDATE sysbuild_send_intents SET status='sent', last_error=NULL WHERE id=?",[resultIntent]);
    const resultRead = await post(U.pm,'/tasks/'+e.id+'/notify-read-status',{kind:'result'});
    assert.equal(resultRead.status,200,'不传 user_id：'+resultRead.text);
    assert.equal(resultRead.body.intent_id,resultIntent);

    // M-3：低编号的意图晚于高编号的意图送达（旧意图后补发）——摘要的编号、时间、已读都取自低编号那条；查已读选的也是它
    const t=await create(U.del,'后补发的旧意图');
    await sqlRun("UPDATE sysbuild_tasks SET status_since='2026-12-08 00:00:00' WHERE id=?",[t.id]);
    //   382 C-L1：低编号的创建时刻早于高编号、送达（updated_at）时刻晚于高编号——创建时刻与编号的先后都与送达先后相反，按编号或按创建时刻选都会选错
    const seed = (createdAt,updatedAt) => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,created_at,updated_at) VALUES (?,'task_triage_notice','work_task',?,?,'dingtalk','sent',1,?,?)",
      [pid,t.id,U.pm,createdAt,updatedAt]);
    const lateAt = '2026-12-10 10:00:00', earlyAt = '2026-12-09 09:00:00';
    await seed('2026-12-08 08:00:00',lateAt);
    const lowId = (await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents')).id;
    await seed('2026-12-09 08:00:00',earlyAt);
    const highId = (await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents')).id;
    assert.ok(highId > lowId);
    await sqlRun("INSERT INTO sysbuild_events (project_id,object_type,object_id,event_type,payload_json,operator_id,operator_name,created_at) VALUES (?,'send_intent',?,'send_intent_read_confirmed',?,?,'系统',?)",
      [pid,lowId,JSON.stringify({intent_id:lowId,read_at:'2026-12-10 10:05:00'}),U.pm,lateAt]);
    const summary = (await view(U.pm,t.id)).item_notifications.triage.summary;
    assert.deepEqual([summary.last_sent_intent_id,summary.last_sent_at,summary.read,summary.read_at],[lowId,lateAt,true,'2026-12-10 10:05:00'],'摘要的编号、时间、已读都来自送达最晚的那条');
    const read = await post(U.pm,'/tasks/'+t.id+'/notify-read-status',{kind:'triage'});
    assert.equal(read.status,200,read.text);
    assert.deepEqual([read.body.intent_id,read.body.read],[lowId,true],'查已读与摘要同取一条');
  });

  // 380 M-4：发送人就是提出人时，先判提出人有没有验收资格——不合格（同时是办理人）与别人点时同码 NO_QUALIFIED_RECIPIENT，合格才叫他「直接验收」
  test('380 M-4 提出人本人发验收提醒：不具验收资格报 NO_QUALIFIED_RECIPIENT，具备才报 SENDER_IS_ACCEPTOR', async () => {
    const pid = await H.newProject();
    await H.seedParty(pid,'提醒本人部门',U.own,U.del);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const submitted = async (creator,assignee,title) => {
      const task=await beginTask(post,U,creator,'/projects/'+pid+'/tasks',title,assignee);
      const s=await post(assignee,'/tasks/'+task.id+'/submit-review',{expected_rev:task.rev,text:'已完成自测，请验收'});
      assert.equal(s.status,200,s.text);
      return s.body.task;
    };
    const flags = (task) => [task.actions.notify_review,task.actions.notify_review_block];

    // 提出人 PM 自己办理自己提交：提出人是办理人 / 提交人，无法验收；PM 点「提醒验收」不能被叫去「直接验收」
    const self = await submitted(U.pm,U.pm,'提出人自办自提');
    assert.deepEqual(flags(await view(U.pm,self.id)),[false,'NO_QUALIFIED_RECIPIENT'],'读标志：提出人无法验收');
    const blocked = await post(U.pm,'/tasks/'+self.id+'/notify-review',{expected_rev:(await view(U.pm,self.id)).rev});
    assert.equal(blocked.status,409,blocked.text);
    assert.equal(blocked.body.block_code,'NO_QUALIFIED_RECIPIENT','写端点与读标志同码');
    assert.ok(blocked.body.message.includes('PM 直接完成'),blocked.body.message);

    // 对照：提出人是 PM、办理人是别人，PM 点（提出人具备验收资格）仍是 SENDER_IS_ACCEPTOR
    const other = await submitted(U.pm,U.del,'提出人 PM 办理人他人');
    assert.deepEqual(flags(await view(U.pm,other.id)),[false,'SENDER_IS_ACCEPTOR']);
    const direct = await post(U.pm,'/tasks/'+other.id+'/notify-review',{expected_rev:(await view(U.pm,other.id)).rev});
    assert.equal(direct.status,409,direct.text);
    assert.equal(direct.body.block_code,'SENDER_IS_ACCEPTOR');
  });

}

module.exports = {defineItemCases};

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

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
  test('U3 两本账按当前快照计算：否决、重新确认、改回本期、缩减和基线前记录', async () => {
    const dir = getModuleDir ? getModuleDir() : path.resolve(__dirname,'../../routes/sysbuild');
    const { ledgerOf } = require(path.join(dir,'task-facts.js'));
    const base = { id:1, title:'已同意的新增功能', node_id:8, handle_status:'todo', disposition:'now', scope_impact:'increase', work_hours:0.5, delay_node_id:9, delay_days:3, close_kind:null };
    const approved = {id:2,task_id:1,round_no:1,status:'agreed',scope_impact:'increase',delay_node_id:9,delay_days:3,closed_at:'2026-12-09 15:00:00'};
    const observed = (task,rounds) => {
      const ledger=ledgerOf([task],rounds);
      return [ledger.scope.map(s=>s.scope_impact),ledger.added_hours,ledger.delays_by_node,ledger.before_baseline.length];
    };
    const counted = [['increase'],0.5,[{node_id:9,days:3}],0];
    const none = [[],0,[],0];
    assert.deepEqual(observed(base,[approved]),counted);
    assert.deepEqual(observed({...base,delay_days:4},[approved,{...approved,round_no:2,status:'pending',delay_days:4}]),none);
    assert.deepEqual(observed(base,[{...approved,round_no:2,status:'declined'},approved]),none);
    assert.deepEqual(observed({...base,disposition:'no'},[approved]),none);
    assert.deepEqual(observed({...base,disposition:'now'},[approved,{...approved,round_no:2,status:'voided'}]),counted);
    assert.deepEqual(observed({...base,delay_days:null,delay_node_id:null},[approved]),[['increase'],0.5,[],0]);
    assert.deepEqual(observed(base,[{...approved,status:'recorded'}]),[[],0,[],1]);
    assert.deepEqual(observed({...base,close_kind:'withdrawn',handle_status:'closed'},[approved]),none);
    const removed = {...base,scope_impact:'decrease',close_kind:'scope_removed',handle_status:'closed',delay_days:null,delay_node_id:null};
    const agreedRemoval = {...approved,scope_impact:'decrease',delay_days:null,delay_node_id:null};
    assert.deepEqual(observed(removed,[agreedRemoval]),[['decrease'],0,[],0]);
    assert.deepEqual(observed(removed,[{...agreedRemoval,status:'recorded'}]),[[],0,[],1]);
  });
  test('U3 基线前顺延单列，去向改回不重复建轮，撤去顺延恢复范围累计；基线前缩减直接办结', async () => {
    const pid = await H.newProject();
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'", [pid]);
    const post = (tail, body) => api(U.pm,'POST','/sysbuild'+tail,body);
    const summary = async () => {
      const res=await api(U.pm,'GET','/sysbuild/projects/'+pid+'/task-summary');
      assert.equal(res.status,200,res.text);
      return res.body;
    };
    await post('/nodes/'+node.id+'/start',{});
    const create = async title => {
      const res=await post('/projects/'+pid+'/tasks',{title,assignee_user_id:U.pm});
      assert.equal(res.status,201,res.text);
      return '/tasks/'+res.body.task.id;
    };
    const task=await create('评估追加内容');
    const classify=(rev,disposition)=>post(task+'/classify',{expected_rev:rev,kind:'feature',disposition});
    assert.equal((await classify(1,'now')).status,200);
    const estimate=await post(task+'/impact',{expected_rev:2,work_hours:4,delay_node_id:node.id,delay_days:2});
    assert.equal(estimate.status,200,estimate.text);
    assert.equal(estimate.body.task.classification_state,'recorded');
    assert.equal(estimate.body.task.confirm_rounds.length,1);
    assert.deepEqual(estimate.body.task.confirm_rounds[0].votes,[]);
    const led=await summary();
    assert.deepEqual([led.counts.before_baseline,led.counts.increase,led.delays_by_node.length],[1,0,0]);
    await classify(3,'next');
    const reopen=await classify(4,'now');
    assert.equal(reopen.body.task.confirm_rounds.length,1);
    const reset=await post(task+'/impact',{expected_rev:5,delay_node_id:null,delay_days:null});
    assert.equal(reset.status,200,reset.text);
    const current=await summary();
    assert.deepEqual([current.counts.increase,current.added_hours,current.counts.before_baseline],[1,4,0]);
    const shrink=await create('范围确认前记录移出内容');
    const closed=await post(shrink+'/classify',{expected_rev:1,kind:'feature',scope_impact:'decrease',disposition:'now'});
    assert.equal(closed.status,200,closed.text);
    assert.deepEqual([closed.body.task.handle_status,closed.body.task.close_kind,closed.body.task.assignee_user_id,closed.body.task.prior_assignee_user_id],
      ['closed','scope_removed',null,U.pm]);
    const after=await summary();
    assert.deepEqual([after.counts.decrease,after.counts.before_baseline],[0,1]);
    assert.equal((await post(shrink+'/classify',{expected_rev:2,kind:'bug',disposition:'now'})).status,409);
  });
  test('U2 项目结项读写门禁同源：未定性、本期未办、未报工时与撤销排除', async () => {
    const pid=await H.newProject();
    const dev=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const closing=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='p_closing'",[pid]);
    const post=(tail,body)=>api(U.pm,'POST','/sysbuild'+tail,body);
    for (const node of [dev,closing]) assert.equal((await post('/nodes/'+node.id+'/start',{})).status,200);
    const created=await post('/nodes/'+dev.id+'/tasks',{title:'需核对的范围变更',assignee_user_id:U.pm});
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
    await blocked(['unclassified']);
    assert.equal((await post(taskUrl+'/classify',{kind:'feature',scope_impact:'increase',disposition:'now',expected_rev:1})).status,200);
    await blocked(['unfinished','hours_missing']);
    assert.equal((await post(taskUrl+'/result',{status:'done',expected_rev:2})).status,200);
    await blocked(['hours_missing']);
    assert.equal((await post(taskUrl+'/impact',{work_hours:0,expected_rev:3})).status,200);
    await blocked([]);
    const duplicate=await post('/nodes/'+dev.id+'/tasks',{title:'重复的范围变更'});
    assert.equal((await post('/tasks/'+duplicate.body.task.id+'/withdraw',{reason:'重复',expected_rev:1})).status,200);
    const plan=await api(U.pm,'GET','/sysbuild/projects/'+pid+'/plan');
    assert.ok(!plan.body.nodes.find(n=>n.id===closing.id).close_blockers.some(b=>b.code==='PENDING_PROJECT_WORK'));
  });
  test('U2 提出人验收可退回重改并确认本轮提交，旧提交通知不能确认新一轮', async () => {
    const project = await api(U.pm, 'POST', '/sysbuild/projects', {
      system_name:'事项复核测试', build_type:'inhouse',
      demand_parties:[{ name:'复核需求部门', leader_user_id:U.own, representative_user_id:U.del }],
    });
    assert.equal(project.status,201,project.text);
    const pid = project.body.project.id;
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,path,body) => api(uid,'POST','/sysbuild'+path,body);
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const newTask = await post(U.del,'/projects/'+pid+'/tasks',{title:'部署说明复核',assignee_user_id:U.pm}); // F12：提出人 del 验收
    assert.equal(newTask.status,201,newTask.text);
    const task = '/tasks/'+newTask.body.task.id;
    const submit = (rev, last) => post(U.pm,task+'/submit-review',{expected_rev:rev,expected_review_event_id:last,text:'已更新说明，请需求部门复核'});
    const decide = (rev,event,decision) => post(U.del,task+'/review',{expected_rev:rev,expected_submission_event_id:event,decision,text:'经核对后的决定'});
    const first = await submit(1,null);
    assert.equal(first.status,200,first.text);
    const firstId = first.body.task.review.latest_submission.event_id;
    const detail = await api(U.del,'GET','/sysbuild'+task);
    assert.equal(detail.body.task.actions.review,true);
    assert.equal((await api(U.own,'GET','/sysbuild'+task)).body.task.actions.review,false,'需求部门负责人不能代提出人验收');
    const returned = await decide(2,firstId,'reject');
    assert.equal(returned.status,200,returned.text);
    assert.equal(returned.body.task.handle_status,'rework');
    const second = await submit(3,returned.body.task.review.latest_review_event_id);
    assert.equal(second.status,200,second.text);
    const secondId = second.body.task.review.latest_submission.event_id;
    assert.notEqual(secondId,firstId);
    assert.equal((await decide(4,firstId,'approve')).status,409);
    const approved = await decide(4,secondId,'approve');
    assert.equal(approved.status,200,approved.text);
    const row = await sqlGet('SELECT handle_status,rev,resolved_by FROM sysbuild_tasks WHERE id=?',[newTask.body.task.id]);
    assert.deepEqual({...row},{handle_status:'done',rev:5,resolved_by:U.del});
  });
  test('U2 管理员编辑和移除保留审计记录，已计入范围的任务读写两端均拒绝移除', async () => {
    const pid = await H.newProject();
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,path,body) => api(uid,'POST','/sysbuild'+path,body);
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const created=await post(U.pm,'/projects/'+pid+'/tasks',{title:'临时登记'});
    const id=created.body.task.id, url='/tasks/'+id;
    const expected={title:'临时登记',assignee_user_id:null,planned_on:null};
    const edit={title:'更正名称',assignee_user_id:U.pm,expected,expected_rev:1,reason:'核对来源'};
    assert.equal((await post(U.pm,url+'/admin-edit',edit)).status,403);
    const edited=await post(U.superAdmin,url+'/admin-edit',edit);
    assert.equal(edited.status,200,edited.text);
    assert.equal(edited.body.task.handle_status,'todo');
    const remove=rev=>post(U.superAdmin,url+'/remove',{reason:'处理重复录入',expected_title:'更正名称',expected_rev:rev});
    assert.equal((await remove(1)).status,409);
    const classify=(rev,scope)=>post(U.pm,url+'/classify',{expected_rev:rev,kind:'feature',scope_impact:scope,disposition:'now'});
    assert.equal((await classify(2,'increase')).status,200);
    const visible=await api(U.superAdmin,'GET','/sysbuild'+url);
    assert.equal(visible.body.task.actions.admin_remove,false);
    assert.equal((await remove(3)).status,409);
    assert.equal((await classify(3,'in_scope')).status,200);
    const removed=await remove(4);
    assert.equal(removed.status,200,removed.text);
    assert.equal((await api(U.pm,'GET','/sysbuild'+url)).status,404);
    const ev=await sqlGet("SELECT operator_id,payload_json FROM sysbuild_events WHERE object_type='work_task' AND object_id=? AND event_type='record_removed'",[id]);
    assert.equal(ev.operator_id,U.superAdmin);
    assert.equal(JSON.parse(ev.payload_json).reason,'处理重复录入');
  });
  test('U2 改判重开清空旧结束字段，完成后补工时不能夹带日期影响', async () => {
    const pid = await H.newProject();
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (tail,body) => api(U.pm,'POST','/sysbuild'+tail,body);
    assert.equal((await post('/nodes/'+node.id+'/start',{})).status,200);
    const created=await post('/projects/'+pid+'/tasks',{title:'改判复开',assignee_user_id:U.pm});
    assert.equal(created.status,201,created.text);
    const id=created.body.task.id;
    const doAction=(action,body)=>post('/tasks/'+id+'/'+action,body);
    const row=()=>sqlGet('SELECT rev,disposition,handle_status,close_kind,result_text,resolved_by,resolved_at,work_hours,delay_node_id,delay_days FROM sysbuild_tasks WHERE id=?',[id]);
    const classify=(expected_rev,disposition,disposition_text)=>doAction('classify',{expected_rev,disposition,disposition_text,kind:'feature',scope_impact:'increase'});
    assert.equal((await classify(1,'no','超出本轮目标')).status,200);
    const closed=await row();
    assert.equal(closed.close_kind,'disposition');
    assert.equal(closed.result_text,'超出本轮目标');
    assert.ok(closed.resolved_at);
    const accidental=await doAction('classify',{expected_rev:2,kind:'feature',scope_impact:'increase'});
    assert.equal(accidental.status,400,accidental.text);
    assert.equal(accidental.body.field,'disposition');
    assert.deepEqual(await row(),closed);
    assert.equal((await classify(2,'now',null)).status,200);
    const opened=await row();
    assert.deepEqual([opened.handle_status,opened.close_kind,opened.result_text,opened.resolved_by,opened.resolved_at],['todo',null,null,null,null]);
    assert.equal((await classify(3,'next','下次再办')).status,200);
    assert.equal((await row()).result_text,'下次再办');
    assert.equal((await classify(4,'now',null)).status,200);
    assert.equal((await doAction('result',{expected_rev:5,status:'done'})).status,200);
    const done = await row();
    assert.equal((await doAction('impact',{expected_rev:6,work_hours:3,delay_days:1,delay_node_id:node.id})).status,400);
    assert.equal((await classify(6,'next',null)).status,409);
    assert.deepEqual(await row(),done);
    const updated=await doAction('impact',{expected_rev:6,work_hours:3});
    assert.equal(updated.status,200,updated.text);
    const stored=await row();
    assert.deepEqual([stored.rev,stored.handle_status,stored.work_hours,stored.delay_node_id,stored.delay_days],[7,'done',3,null,null]);
  });
  test('U2 提交复核后禁止改派和自批，PM 直接结案仍校验版本与本轮提交', async () => {
    const pid = await H.newProject();
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'", [pid]);
    const post = (tail, body) => api(U.pm, 'POST', '/sysbuild' + tail, body);
    assert.equal((await post('/nodes/' + node.id + '/start', {})).status, 200);
    const created = await post('/projects/' + pid + '/tasks', { title:'复核与直接结案', assignee_user_id:U.pm });
    assert.equal(created.status, 201, created.text);
    const id = created.body.task.id;
    const endpoint = '/tasks/' + id;
    const row = () => sqlGet('SELECT rev,handle_status,resolved_by,result_text FROM sysbuild_tasks WHERE id=?', [id]);
    const submitted = await post(endpoint + '/submit-review', { expected_rev:1, text:'已完成核验并提交复核' });
    assert.equal(submitted.status, 200, submitted.text);
    const event = submitted.body.task.review.latest_submission.event_id;
    assert.ok(event > 0);
    const waiting = await row();
    assert.equal(waiting.handle_status, 'in_review');
    assert.equal(waiting.rev, 2);
    assert.equal((await post(endpoint + '/assign', { expected_rev:2,assignee_user_id:U.pm })).status, 409);
    assert.equal((await post(endpoint + '/review', { expected_rev:2,decision:'approve',expected_submission_event_id:event })).status, 403);
    const direct = { expected_rev:2, status:'done', expected_review_event_id:event, text:'已核对' };
    assert.equal((await post(endpoint + '/result', { ...direct, expected_rev:1 })).status, 409);
    assert.deepEqual(await row(),waiting);
    const done = await post(endpoint + '/result', direct);
    assert.equal(done.status, 200, done.text);
    assert.deepEqual({ ...await row() },{ rev:3, handle_status:'done', resolved_by:U.pm, result_text:'已核对' });
  });
  test('U2 指派、交回、重新指派和撤销绑定所见版本', async () => {
    const pid = await H.newProject();
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (tail,body) => api(U.pm,'POST','/sysbuild'+tail,body);
    assert.equal((await post('/nodes/'+node.id+'/start',{})).status,200);
    const created = await post('/projects/'+pid+'/tasks',{title:'办理状态回归'});
    assert.equal(created.status,201,created.text);
    const id=created.body.task.id;
    const move = (action,fields) => post('/tasks/'+id+'/'+action,fields);
    const stored = () => sqlGet('SELECT handle_status,rev,assignee_user_id,close_kind,result_text,resolved_by FROM sysbuild_tasks WHERE id=?',[id]);
    const check = async (action,fields,status,rev) => {
      const res=await move(action,fields);
      assert.equal(res.status,200,res.text);
      const row=await stored();
      assert.equal(row.handle_status,status);
      assert.equal(row.rev,rev);
      return row;
    };
    assert.equal((await move('assign',{assignee_user_id:U.pm})).status,400);
    await check('assign',{expected_rev:1,assignee_user_id:U.pm},'todo',2);
    const before=await stored();
    assert.equal((await move('return',{expected_rev:1,reason:'wrong_assignee'})).status,409);
    assert.equal((await move('return',{expected_rev:2,reason:'other'})).status,400);
    assert.deepEqual(await stored(),before);
    assert.equal((await check('return',{expected_rev:2,reason:'needs_classification'},'returned',3)).assignee_user_id,U.pm);
    await check('assign',{expected_rev:3,assignee_user_id:U.pm},'todo',4);
    const end=await check('withdraw',{expected_rev:4,reason:'重复录入'},'closed',5);
    assert.equal(end.close_kind,'withdrawn');
    assert.equal(end.result_text,'重复录入');
    assert.equal(end.resolved_by,U.pm);
    assert.equal((await move('assign',{expected_rev:5,assignee_user_id:U.pm})).status,409);
    assert.deepEqual(await stored(),end);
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
      assert.equal(task.handle_status,'unassigned');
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
  test('F4 / F8 / F5 / F12 流转通知：交回提醒 PM、完成告知提出人、确认结果告知 PM、查询已读', async () => {
    const pid = await H.newProject();
    const party = await H.seedParty(pid,'流转通知部门',U.own,U.del);
    await H.produceEffectiveOverall(pid);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const create = async (uid,title,assignee) => {
      const r = await post(uid,'/projects/'+pid+'/tasks',{title,assignee_user_id:assignee});
      assert.equal(r.status,201,r.text);
      return r.body.task;
    };

    // F4 ①：办理人交回后自己可提醒 PM（原来只有提出人能点）；其他人仍不行
    const a = await create(U.pm,'交回后提醒 PM',U.del);
    const ret = await post(U.del,'/tasks/'+a.id+'/return',{reason:'needs_classification',expected_rev:a.rev});
    assert.equal(ret.status,200,ret.text);
    const triage = (await view(U.del,a.id)).item_notifications.triage;
    assert.deepEqual([triage.allowed,triage.recipients.map(r=>[r.user_id,r.may_send])],[true,[[U.pm,true]]]);
    assert.equal((await view(U.own,a.id)).item_notifications.triage.allowed,false,'不是办理人也不是提出人');
    const sentA = await post(U.del,'/tasks/'+a.id+'/notify-pm',{kind:'triage',expected_rev:(await view(U.del,a.id)).rev});
    assert.equal(sentA.status,200,sentA.text);
    assert.deepEqual(sentA.body.intents.map(i=>[i.purpose,i.recipient_user_id]),[['task_triage_notice',U.pm]]);

    // F5：查询已读——从没送达过 409；种类不认识 400；已送达的按最近一条查
    const never = await post(U.pm,'/tasks/'+a.id+'/notify-read-status',{kind:'assignee'});
    assert.equal(never.status,409,never.text);
    assert.equal((await post(U.pm,'/tasks/'+a.id+'/notify-read-status',{kind:'nope'})).status,400);
    await sqlRun("UPDATE sysbuild_send_intents SET status='sent', last_error=NULL WHERE id=?",[sentA.body.intents[0].id]);
    const read = await post(U.own,'/tasks/'+a.id+'/notify-read-status',{kind:'triage',user_id:U.pm});
    assert.equal(read.status,200,read.text);
    assert.equal(read.body.intent_id,sentA.body.intents[0].id);
    const summary = (await view(U.pm,a.id)).item_notifications.triage.summary;
    assert.deepEqual([summary.status,summary.last_sent_intent_id,summary.read],['sent',sentA.body.intents[0].id,false]);

    // F4 ⑧：PM 直接标为完成 → 可告知提出人；提出人自己验收通过的不再告知
    const b = await create(U.del,'PM 直接完成',U.pm);
    const doneB = await post(U.pm,'/tasks/'+b.id+'/result',{status:'done',text:'线下已核对',expected_rev:b.rev,expected_review_event_id:null});
    assert.equal(doneB.status,200,doneB.text);
    const resultB = (await view(U.pm,b.id)).item_notifications.result;
    assert.deepEqual([resultB.allowed,resultB.recipients.map(r=>r.user_id)],[true,[U.del]]);
    const c = await create(U.del,'提出人验收通过',U.pm);
    const subC = await post(U.pm,'/tasks/'+c.id+'/submit-review',{expected_rev:c.rev,text:'已完成自测，请验收'});
    assert.equal(subC.status,200,subC.text);
    const okC = await post(U.del,'/tasks/'+c.id+'/review',{expected_rev:subC.body.task.rev,decision:'approve',
      expected_submission_event_id:subC.body.task.review.latest_submission.event_id});
    assert.equal(okC.status,200,okC.text);
    assert.deepEqual((await view(U.pm,c.id)).item_notifications.result.recipients,[],'提出人自己验收通过，不必告知自己');

    // F8 ⑨：确认出结论后，作出结论的人可告知 PM；其他人 403；PM 本人看到时不可发
    const d = await create(U.pm,'需部门确认',U.pm);
    const cls = await post(U.pm,'/tasks/'+d.id+'/classify',{expected_rev:d.rev,kind:'feature',scope_impact:'increase',disposition:'now',disposition_text:'本期增加'});
    assert.equal(cls.status,200,cls.text);
    const subD = await post(U.pm,'/tasks/'+d.id+'/submit-review',{expected_rev:cls.body.task.rev,text:'已完成开发，请核对',impact:{work_hours:2,delay_node_id:node.id,delay_days:1}});
    assert.equal(subD.status,200,subD.text);
    const round = subD.body.task.confirm_rounds[0];
    assert.equal((await view(U.del,d.id)).item_notifications.confirm_result.allowed,false,'轮次未出结论');
    const voted = await post(U.del,'/task-confirm-rounds/'+round.id+'/decide',{expected_rev:subD.body.task.rev,party_id:party.party,decision:'agree'});
    assert.equal(voted.status,200,voted.text);
    const asDel = (await view(U.del,d.id)).item_notifications.confirm_result;
    assert.deepEqual([asDel.allowed,asDel.recipients.map(r=>[r.user_id,r.may_send])],[true,[[U.pm,true]]]);
    assert.deepEqual([(await view(U.own,d.id)).item_notifications.confirm_result.allowed,(await view(U.pm,d.id)).item_notifications.confirm_result.recipients[0].may_send],[false,false]);
    const revD = (await view(U.del,d.id)).rev;
    assert.equal((await post(U.own,'/tasks/'+d.id+'/notify-pm',{kind:'confirm_result',expected_rev:revD})).status,403);
    const sentD = await post(U.del,'/tasks/'+d.id+'/notify-pm',{kind:'confirm_result',expected_rev:revD});
    assert.equal(sentD.status,200,sentD.text);
    assert.deepEqual(sentD.body.intents.map(i=>[i.purpose,i.ref_type,i.ref_id,i.recipient_user_id]),[['task_confirm_result_notice','task_confirm_round',round.id,U.pm]]);

    // F12 / F4（用户 12-10）：任务经确认轮次同意后，提出人验收通过——告知提出人结果仍不发（完成后只看是不是提出人自己验收通过，不再走轮次条件）
    const e = await create(U.del,'确认后提出人验收',U.pm);
    const clsE = await post(U.pm,'/tasks/'+e.id+'/classify',{expected_rev:e.rev,kind:'feature',scope_impact:'increase',disposition:'now',disposition_text:'本期增加'});
    assert.equal(clsE.status,200,clsE.text);
    const subE = await post(U.pm,'/tasks/'+e.id+'/submit-review',{expected_rev:clsE.body.task.rev,text:'已完成开发，请核对',impact:{work_hours:2,delay_node_id:node.id,delay_days:1}});
    assert.equal(subE.status,200,subE.text);
    const roundE = subE.body.task.confirm_rounds[0];
    const votedE = await post(U.del,'/task-confirm-rounds/'+roundE.id+'/decide',{expected_rev:subE.body.task.rev,party_id:party.party,decision:'agree'});
    assert.equal(votedE.status,200,votedE.text);
    const readyE = await view(U.del,e.id);
    assert.equal(readyE.confirm_rounds[0].status,'agreed');
    const okE = await post(U.del,'/tasks/'+e.id+'/review',{expected_rev:readyE.rev,decision:'approve',expected_submission_event_id:readyE.review.latest_submission.event_id});
    assert.equal(okE.status,200,okE.text);
    assert.equal(okE.body.task.handle_status,'done');
    assert.deepEqual((await view(U.pm,e.id)).item_notifications.result.recipients,[],'经确认轮次同意、提出人验收通过：不必告知提出人');
  });

  // 用户 12-10 裁定③：事项通知（提醒 PM 定性、告知提出人结果）的汇总与「已发送过」判重只算环节切换之后的意图；任务通知按现任办理人汇总
  test('F4 环节界线：交回后、完成后不沿用上一环节的通知记录；任务通知按现任办理人汇总；查询已读缺收件人', async () => {
    const pid = await H.newProject();
    await H.seedParty(pid,'环节界线部门',U.own,U.del);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const create = async (uid,title,assignee) => {
      const r = await post(uid,'/projects/'+pid+'/tasks',{title,assignee_user_id:assignee});
      assert.equal(r.status,201,r.text);
      return r.body.task;
    };
    const old = '2020-01-01 00:00:00';
    const seedSent = (taskId,purpose,uid) => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,created_at,updated_at) VALUES (?,?,'work_task',?,?,'dingtalk','sent',1,?,?)",
      [pid,purpose,taskId,uid,old,old]);

    // 提醒 PM 定性：上一环节（交回之前）发过的不算；交回后汇总为未通知、点发送不被当成重复拒掉
    const t = await create(U.pm,'交回界线',U.del);
    await seedSent(t.id,'task_triage_notice',U.pm);
    assert.equal((await view(U.del,t.id)).item_notifications.triage.summary.status,'sent','没交回过：没有环节界线，旧记录照常显示');
    const ret = await post(U.del,'/tasks/'+t.id+'/return',{reason:'needs_classification',expected_rev:t.rev});
    assert.equal(ret.status,200,ret.text);
    const returned = await view(U.del,t.id);
    assert.equal(returned.handle_status,'returned');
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
    const noRecipient = await post(U.pm,'/tasks/'+t.id+'/notify-read-status',{kind:'impact_ready'});
    assert.equal(noRecipient.status,400,noRecipient.text);
    assert.equal(noRecipient.body.field,'user_id');

    // 告知提出人结果：完成之前发过的不算
    const r = await create(U.del,'完成界线',U.pm);
    await seedSent(r.id,'task_result_notice',U.del);
    const done = await post(U.pm,'/tasks/'+r.id+'/result',{status:'done',text:'线下已核对',expected_rev:r.rev,expected_review_event_id:null});
    assert.equal(done.status,200,done.text);
    const finished = await view(U.pm,r.id);
    assert.equal(finished.item_notifications.result.summary.status,'none','完成后只算完成之后的意图');
    const sentR = await post(U.pm,'/tasks/'+r.id+'/notify-result',{expected_rev:finished.rev});
    assert.equal(sentR.status,200,sentR.text);
    assert.equal(sentR.body.intents.length,1);

    // 任务通知汇总按现任办理人：换办理人后旧办理人收到过的不显示
    const w = await create(U.pm,'办理人汇总',U.del);
    await seedSent(w.id,'work_task_notify',U.del);
    assert.equal((await view(U.pm,w.id)).notify_summary.status,'sent');
    const reassigned = await post(U.pm,'/tasks/'+w.id+'/assign',{assignee_user_id:U.pm,expected_rev:w.rev});
    assert.equal(reassigned.status,200,reassigned.text);
    assert.equal(reassigned.body.task.notify_summary.status,'none','换办理人后汇总不含旧办理人的记录');
    const listed = (await api(U.pm,'GET','/sysbuild/projects/'+pid+'/tasks')).body.tasks.find(x=>x.id===w.id);
    assert.equal(listed.notify_summary.status,'none','列表与详情同源');
  });

  // 380 H-1（在途判重带环节界线）的用例在 sysbuild-api-suite-fb1.js（382 C-M1：要核「最终送达、通道恰好 +1」，需要那边的钉钉绑定与通道计数）。
  // 380 M-2 / M-3：查询已读——result 不传 user_id 也解析得出提出人（任务未办结、靠确认轮次结论发的 result）；「最近一次送达」摘要与查已读取自同一条意图（送达时刻最晚的，不是编号最大的）
  test('380 M-2 M-3 查询已读：未办结的 result 不传收件人也能解析，摘要与查已读同取送达最晚的那条', async () => {
    const pid = await H.newProject();
    const party = await H.seedParty(pid,'查询已读部门',U.own,U.del);
    await H.produceEffectiveOverall(pid);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const create = async (uid,title,assignee) => {
      const r = await post(uid,'/projects/'+pid+'/tasks',{title,assignee_user_id:assignee});
      assert.equal(r.status,201,r.text);
      return r.body.task;
    };

    // M-2：提出人 U.del 的任务经确认轮次同意、尚未办结（待验收）→ result 的收件人是提出人；PM 发出并标记送达后，不传 user_id 查已读
    const e = await create(U.del,'确认后未办结',U.pm);
    const cls = await post(U.pm,'/tasks/'+e.id+'/classify',{expected_rev:e.rev,kind:'feature',scope_impact:'increase',disposition:'now',disposition_text:'本期增加'});
    assert.equal(cls.status,200,cls.text);
    const sub = await post(U.pm,'/tasks/'+e.id+'/submit-review',{expected_rev:cls.body.task.rev,text:'已完成开发，请核对',impact:{work_hours:2,delay_node_id:node.id,delay_days:1}});
    assert.equal(sub.status,200,sub.text);
    assert.strictEqual((await view(U.pm,e.id)).confirm_rounds[0].concluded_by,null,'383 P-L1：待表态的轮次没有结论人（concluded_by 为 null）');
    const voted = await post(U.del,'/task-confirm-rounds/'+sub.body.task.confirm_rounds[0].id+'/decide',{expected_rev:sub.body.task.rev,party_id:party.party,decision:'agree'});
    assert.equal(voted.status,200,voted.text);
    const ready = await view(U.pm,e.id);
    assert.deepEqual([ready.handle_status,ready.confirm_rounds[0].status],['in_review','agreed'],'任务未办结、轮次已同意');
    assert.strictEqual(ready.confirm_rounds[0].concluded_by,U.del,'383 P-L1：已出结论的轮次 concluded_by 是作出结论的表态人（U.del），前端按它判断「本人」');
    assert.deepEqual(ready.item_notifications.result.recipients.map(r=>r.user_id),[U.del],'未办结时 result 靠轮次结论，收件人是提出人');
    const resultSent = await post(U.pm,'/tasks/'+e.id+'/notify-result',{expected_rev:ready.rev});
    assert.equal(resultSent.status,200,resultSent.text);
    const resultIntent = resultSent.body.intents[0].id;
    await sqlRun("UPDATE sysbuild_send_intents SET status='sent', last_error=NULL WHERE id=?",[resultIntent]);
    const resultRead = await post(U.pm,'/tasks/'+e.id+'/notify-read-status',{kind:'result'});
    assert.equal(resultRead.status,200,'不传 user_id：'+resultRead.text);
    assert.equal(resultRead.body.intent_id,resultIntent);

    // M-3：低编号的意图晚于高编号的意图送达（旧意图后补发）——摘要的编号、时间、已读都取自低编号那条；查已读选的也是它
    const t = await create(U.pm,'后补发的旧意图',U.del);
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
  test('380 M-4 提出人本人发验收提醒：不具验收资格报 NO_QUALIFIED_RECIPIENT，具备才报 SENDER_IS_CREATOR', async () => {
    const pid = await H.newProject();
    await H.seedParty(pid,'提醒本人部门',U.own,U.del);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const view = async (uid,id) => (await api(uid,'GET','/sysbuild/tasks/'+id)).body.task;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const submitted = async (creator,assignee,title) => {
      const r = await post(creator,'/projects/'+pid+'/tasks',{title,assignee_user_id:assignee});
      assert.equal(r.status,201,r.text);
      const s = await post(assignee,'/tasks/'+r.body.task.id+'/submit-review',{expected_rev:r.body.task.rev,text:'已完成自测，请验收'});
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
    assert.ok(blocked.body.message.includes('项目经理直接标为完成'),blocked.body.message);

    // 对照：提出人是 PM、办理人是别人，PM 点（提出人具备验收资格）仍是 SENDER_IS_CREATOR
    const other = await submitted(U.pm,U.del,'提出人 PM 办理人他人');
    assert.deepEqual(flags(await view(U.pm,other.id)),[false,'SENDER_IS_CREATOR']);
    const direct = await post(U.pm,'/tasks/'+other.id+'/notify-review',{expected_rev:(await view(U.pm,other.id)).rev});
    assert.equal(direct.status,409,direct.text);
    assert.equal(direct.body.block_code,'SENDER_IS_CREATOR');
  });

}

module.exports = {defineItemCases};

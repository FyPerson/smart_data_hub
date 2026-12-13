'use strict';

const assert = require('node:assert/strict');

function defineTaskChainCases({ test, U, api, sqlGet, sqlRun, addMember, confirm: H, upload }) {
  const get = (uid, tail) => api(uid, 'GET', '/sysbuild' + tail);
  const post = (uid, tail, body = {}) => api(uid, 'POST', '/sysbuild' + tail, body);
  const plan = { kind:'bug', scope_impact:'in_scope' };
  const dispute = { decision:'dispute', kind:'feature', scope_impact:'increase', reason:'需要新增核对列' };
  const agree = { decision:'agree' };

  async function ok(call, status = 200) {
    const response = await call;
    assert.equal(response.status,status,response.text);
    return response.body;
  }

  async function setup({ effective = false, two = false, creator = U.del } = {}) {
    const pid = await H.newProject();
    const demand = await H.seedParty(pid,'需求甲',U.own,U.del);
    const second = two ? await H.seedParty(pid,'需求乙',U.cand,U.cand2) : null;
    const dev = await H.seedDevParty(pid,'开发组',U.x1,U.x2);
    await addMember(pid,U.m1,{party:dev.party});
    await addMember(pid,U.m2,{party:dev.party});
    if (effective) await H.produceEffectiveOverall(pid);
    const node = (await ok(get(U.pm,'/projects/'+pid+'/plan'))).nodes.find(n=>n.template_key==='b_dev');
    if (node.status === 'not_started') await ok(post(U.pm,'/nodes/'+node.id+'/start'));
    const created = await ok(post(creator,'/nodes/'+node.id+'/tasks',{title:'联调反馈',body:'补充验收条件'}),201);
    const path = '/tasks/'+created.task.id;
    const view = async (uid = U.pm) => (await ok(get(uid,path))).task;
    const raw = (uid,task,action,body={}) => {
      const endpoint = ['decide','arbitrate','withdraw_round'].includes(action)
        ? '/task-confirm-rounds/'+task.current_round.id+'/'+(action === 'withdraw_round' ? 'withdraw' : action)
        : path+'/'+action;
      return post(uid,endpoint,{ expected_rev:task.rev,...body });
    };
    async function run(uid,task,action,body,status) {
      const out = await ok(raw(uid,task,action,body));
      assert.ok(Array.isArray(out.next_notify));
      assert.equal(out.task.rev,task.rev+1);
      assert.equal(out.task.handle_status,status);
      const stored = await sqlGet('SELECT rev,handle_status FROM sysbuild_tasks WHERE id=?',[task.id]);
      assert.deepEqual(stored,{rev:task.rev+1,handle_status:status});
      return out.task;
    }
    const judge = (extra = {},status = 'dev_review') => run(U.pm,created.task,'judge',
      { disposition:'now', ...plan,route:'dev',assignee_user_id:U.m1,...extra },status);
    const self = (extra = {},status = 'todo') => run(U.pm,created.task,'judge',{disposition:'now', ...plan,route:'pm',...extra},status);
    const ready = async () => run(U.m1,await judge(),'assess',agree,'todo');
    const escalate = async () => run(U.m1,await judge(),'assess',{decision:'escalate',reason:'请核实范围'},'lead_review');
    const contested = async () => run(U.m1,await judge(),'assess',dispute,'pm_review');
    const arbitration = async () => run(U.pm,await contested(),'pm-review',{decision:'escalate',reason:'请需求部门裁定'},'confirming');
    const delay = () => self({delay_node_id:node.id,delay_days:3},'confirming');
    const submit = async () => run(U.m1,await ready(),'submit-review',{text:'已部署测试环境核对',work_hours:8,actual_delay_days:2},'in_review');
    const vote = (t,decision='agree',extra={}) => raw(U.del,t,'decide',{party_id:demand.party,decision,...extra});
    return {pid,demand,second,node,created,task:created.task,path,view,raw,run,judge,self,ready,escalate,contested,arbitration,delay,submit,vote};
  }

  function conversion(id, title, execute, config) {
    test('链路 '+id+' '+title, async () => {
      const ctx = await setup(config);
      await execute(ctx);
      const event = await sqlGet(`SELECT event_type FROM sysbuild_events WHERE project_id=? AND object_type='work_task'
        AND object_id=? AND json_extract(payload_json,'$.transition')=?`,[ctx.pid,ctx.task.id,id]);
      assert.ok(event,'转换须在业务事务里留痕 '+id);
    });
  }

  conversion('T01','两种建单入口均待 PM，初始版本和归属部门',async ({pid,task,demand}) => {
    assert.equal(task.handle_status,'pm_pending');
    assert.equal(task.demand_party_id,demand.party);
    assert.equal(task.created_at,task.status_since);
    assert.equal(task.rev,1);
    const out = await ok(post(U.pm,'/projects/'+pid+'/tasks',{title:'默认归属'}),201);
    assert.equal(out.task.assignee_user_id,null);
    assert.equal(out.task.handle_status,'pm_pending');
    assert.equal((await post(U.pm,'/projects/'+pid+'/tasks',{title:'夹带人员',assignee_user_id:U.m1})).status,400);
  });
  conversion('T02','无需开发直接答复',async ({task,run}) => {
    const t = await run(U.pm,task,'judge',{disposition:'answered',disposition_text:'请查看已有报表'},'closed');
    assert.equal(t.close_kind,'disposition');
  });
  conversion('T03','指定开发人员，预览不写入',async ({path,task,view,judge}) => {
    const preview=await ok(post(U.pm,path+'/landing-preview',{action:'judge',disposition:'now',...plan,route:'dev',assignee_user_id:U.m1}));
    assert.equal(preview.handle_status,'dev_review');
    assert.equal((await view()).rev,task.rev);
    assert.equal((await judge()).assignee_user_id,U.m1);
    assert.equal((await view(U.m1)).actions.assess,true);
  });
  conversion('T04','PM 本人办理',async ({self}) => assert.equal((await self()).assignee_user_id,U.pm));
  conversion('T05','无基线缩减直接登记关闭',async ({run,task}) => {
    const t=await run(U.pm,task,'judge',{disposition:'now',kind:'feature',scope_impact:'decrease'},'closed');
    assert.equal(t.close_kind,'scope_removed');
    assert.equal(t.basis_round_id,t.confirm_rounds[0].id);
  });
  conversion('T06','一致后开工',async ({ready}) => assert.equal((await ready()).basis_round_id,null));
  conversion('T07','分歧不覆盖初判',async ({contested}) => assert.equal((await contested()).kind,'bug'));
  conversion('T08','拿不准转现任负责人',async ({escalate}) => assert.equal((await escalate()).holders[0].user_id,U.x2));
  conversion('T09','评估交回',async ({judge,run}) => run(U.m1,await judge(),'assess',{decision:'return',reason:'不归我办'},'pm_pending'));
  conversion('T10','负责人换人后同意',async ({escalate,run}) => {
    const t=await run(U.x2,await escalate(),'assess',{...agree,assignee_user_id:U.m2},'todo');
    assert.equal(t.assignee_user_id,U.m2);
  });
  conversion('T11','负责人换人并提出分歧',async ({escalate,run}) => {
    const t=await run(U.x2,await escalate(),'assess',{...dispute,assignee_user_id:U.m2},'pm_review');
    assert.equal(t.assignee_user_id,U.m2);
    assert.equal((await run(U.pm,t,'pm-review',{decision:'keep',reason:'按原计划'},'todo')).assignee_user_id,U.m2);
  });
  conversion('T12','负责人交回',async ({escalate,run}) => run(U.x2,await escalate(),'assess',{decision:'return',reason:'非开发职责'},'pm_pending'));
  conversion('T13','采纳增加，基线前登记',async ({contested,run}) => {
    const t=await run(U.pm,await contested(),'pm-review',{decision:'adopt'},'todo');
    assert.equal(t.scope_impact,'increase');
    assert.equal(t.confirm_rounds[0].mode,'record');
  });
  conversion('T14','建议缩减但维持初判，保留开发人员',async ({judge,run}) => {
    const t=await run(U.m1,await judge(),'assess',{...dispute,scope_impact:'decrease'},'pm_review');
    assert.equal((await run(U.pm,t,'pm-review',{decision:'keep',reason:'维持范围'},'todo')).assignee_user_id,U.m1);
  });
  conversion('T15','拍板轮没有表态行',async ({arbitration}) => assert.deepEqual((await arbitration()).current_round.votes,[]));
  conversion('T16','复核改为下期',async ({contested,run}) => {
    const t=await run(U.pm,await contested(),'pm-review',{decision:'drop',drop_to:'next',reason:'下期实施'},'closed');
    assert.equal(t.disposition,'next');
  });
  conversion('T17','非末票只推进版本',async ({delay,vote}) => {
    const t=await delay();
    const out=await ok(vote(t));
    assert.equal(out.task.handle_status,'confirming');
    assert.equal(out.task.rev,t.rev+1);
    assert.equal(out.task.status_since,t.status_since);
  },{effective:true,two:true});
  conversion('T18','无基线只顺延，归属部门同意',async ({delay,vote}) => {
    const t=await delay();
    const out=await ok(vote(t));
    assert.equal(out.task.handle_status,'todo');
    assert.equal(out.task.basis_round_id,t.current_round.id);
  });
  conversion('T19','否决必须单独填理由',async ({delay,vote}) => {
    const t=await delay();
    assert.equal((await vote(t,'object')).status,400);
    assert.equal((await ok(vote(t,'object',{text:'不同意顺延'}))).task.handle_status,'pm_pending');
  });
  conversion('T20','唯一归属部门拍板即批准，留结论事件',async ({arbitration,run}) => {
    const t=await arbitration();
    const result=await run(U.del,t,'arbitrate',{decision:'dev'},'todo');
    assert.equal(result.basis_round_id,t.current_round.id);
    assert.equal(result.confirm_rounds[0].status,'decided');
    assert.ok(result.confirm_rounds[0].scope_version_id);
    assert.ok(result.history.some(e=>e.event_type==='task_round_concluded' && e.details.round_id===t.current_round.id));
  },{effective:true});
  conversion('T21','否决为下期不可重开',async ({arbitration,run}) => {
    const result=await run(U.del,await arbitration(),'arbitrate',{decision:'next'},'closed');
    assert.equal(result.close_kind,'vetoed');
    assert.equal(result.actions.reopen,false);
  });
  conversion('T22','PM 撤回拍板',async ({arbitration,run}) => run(U.pm,await arbitration(),'withdraw_round',{reason:'另行处理'},'pm_pending'));
  conversion('T23','首个生效版本作废普通待表态轮次',async ({pid,delay,view}) => {
    const t=await delay();
    const pending=await sqlRun(`INSERT INTO sysbuild_send_intents
      (project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,last_error)
      VALUES (?,'task_confirm_request','task_confirm_round',?,?,'dingtalk','failed',1,'测试通道失败')`,
      [pid,t.current_round.id,U.del]);
    await H.produceEffectiveOverall(pid);
    await ok(post(U.pm,'/projects/'+pid+'/send-intents/resend'));
    const saved=await sqlGet('SELECT last_error FROM sysbuild_send_intents WHERE id=?',[pending.lastID]);
    assert.match(saved.last_error,/无需发送/);
    const next=await view();
    assert.equal(next.handle_status,'pm_pending');
    assert.equal(next.rev,t.rev+1);
    assert.equal(next.confirm_rounds[0].status,'voided');
  });
  conversion('T24','自测累计工时和实际顺延',async ({submit}) => {
    const t=await submit();
    assert.equal(t.work_hours,8);
    assert.equal(t.actual_delay_days,2);
    assert.equal(t.review.latest_submission.operator_id,U.m1);
  });
  conversion('T25','办理交回清空实绩和执行依据',async ({ready,run}) => {
    const t=await run(U.m1,await ready(),'return',{reason:'review_plan',text:'需要顺延'},'pm_pending');
    assert.equal(t.assignee_user_id,null);
    assert.equal(t.prior_assignee_user_id,U.m1);
    assert.equal(t.basis_round_id,null);
  });
  conversion('T26','提出人验收通过',async ({submit,run}) => run(U.del,await submit(),'review',{decision:'approve'},'done'));
  conversion('T27','不通过退回，重报覆盖累计数',async ({submit,run}) => {
    const t=await run(U.del,await submit(),'review',{decision:'reject',text:'还缺一处'},'rework');
    const updated=await run(U.m1,t,'submit-review',{text:'已完整补充自测',work_hours:10},'in_review');
    assert.equal(updated.work_hours,10);
    assert.equal(updated.actual_delay_days,2);
  });
  conversion('T28','负责人评估期间 PM 收回',async ({escalate,run}) => run(U.pm,await escalate(),'recall',{reason:'需要沟通'},'pm_pending'));
  conversion('T29','待开发评估改派不跳步',async ({judge,run,raw}) => {
    const prev=await judge();
    const t=await run(U.x2,prev,'assign',{assignee_user_id:U.m2},'dev_review');
    assert.equal(t.status_since,prev.status_since);
    assert.equal((await raw(U.m1,t,'assess',agree)).status,403);
    await run(U.m2,t,'assess',agree,'todo');
  });
  conversion('T30','提出人撤销时作废待表态轮次',async ({delay,run}) => {
    const t=await run(U.del,await delay(),'withdraw',{reason:'重复'},'closed');
    assert.equal(t.close_kind,'withdrawn');
    assert.equal(t.confirm_rounds[0].status,'voided');
  });
  conversion('T31','直接完成保留工时并更新实际顺延',async ({submit,run}) => {
    const t=await run(U.pm,await submit(),'complete',{actual_delay_days:3},'done');
    assert.equal(t.work_hours,8);
    assert.equal(t.actual_delay_days,3);
    assert.equal(t.history[0].details.via,'direct');
  });
  conversion('T32','重新处理清空结束信息',async ({task,run}) => {
    const c=await run(U.pm,task,'judge',{disposition:'next'},'closed');
    const t=await run(U.pm,c,'reopen',{reason:'重新排期'},'pm_pending');
    assert.equal(t.resolved_by,null);
    assert.equal(t.close_kind,null);
  });
  conversion('T33','管理员只改标题和计划日',async ({task,run,raw}) => {
    assert.equal((await raw(U.superAdmin,task,'admin-edit',{assignee_user_id:U.m1,reason:'更正'})).status,400);
    const t=await run(U.superAdmin,task,'admin-edit',{title:'更正标题',reason:'录入错误'},'pm_pending');
    assert.equal(t.title,'更正标题');
    assert.equal(t.status_since,task.status_since);
  });
  conversion('T34','移除隐藏并推进版本',async ({task,raw,path}) => {
    const result=await ok(raw(U.superAdmin,task,'remove',{reason:'错误录入'}));
    assert.equal(result.removed.object_id,task.id);
    assert.equal((await sqlGet('SELECT rev FROM sysbuild_tasks WHERE id=?',[task.id])).rev,2);
    assert.equal((await get(U.pm,path)).status,404);
  });
  conversion('T35','更换 PM 撤回原 PM 自办任务',async ({pid,self,view}) => {
    const prev=await self();
    await ok(post(U.admin,'/projects/'+pid+'/pm',{pm_user_id:U.cand,expected_pm_user_id:U.pm,reason:'工作交接'}));
    const t=await view(U.cand);
    assert.equal(t.handle_status,'pm_pending');
    assert.equal(t.holders[0].user_id,U.cand);
    assert.equal(t.rev,prev.rev+1);
  });
  // #278（12-13 用户定）：提出人在任务从未被 PM 处理过之前可以改标题、描述，改前改后进任务记录；管理员可以把提出人改为本项目在册成员。
  conversion('T36','提出人在 PM 处理前改标题和描述',async ({task,run,raw,view}) => {
    assert.equal((await view(U.del)).actions.creator_edit,true);
    assert.equal((await view(U.pm)).actions.creator_edit,false);
    assert.equal((await raw(U.pm,task,'creator-edit',{title:'PM 代改'})).status,403);
    for (const body of [{title:'联调反馈'},{title:'夹带',assignee_user_id:U.m1},{title:''},{title:'夹带附件',attachment_ids:[]}]) {
      assert.equal((await raw(U.del,task,'creator-edit',body)).status,400,JSON.stringify(body));
    }
    assert.ok((await view(U.del)).item_notifications.triage.recipients.some(r=>r.may_send),'前提：编辑前有可提醒 PM 的候选');
    const edited=await ok(raw(U.del,task,'creator-edit',{title:'联调反馈（补）',body:'补充验收条件和截图'}));
    assert.deepEqual(edited.next_notify,[],'只改文字不带出下一步提醒');
    const t=edited.task;
    assert.equal(t.rev,task.rev+1);
    assert.equal(t.handle_status,'pm_pending');
    assert.equal(t.title,'联调反馈（补）');
    assert.equal(t.body,'补充验收条件和截图');
    assert.equal(t.created_by,U.del);
    assert.equal(t.status_since,task.status_since);
    assert.equal(t.history[0].event_type,'work_task_creator_edited');
    assert.deepEqual(t.history[0].details.changes,{
      title:{from:'联调反馈',to:'联调反馈（补）'}, body:{from:'补充验收条件',to:'补充验收条件和截图'} });
    const fixed=await run(U.superAdmin,t,'admin-edit',{title:'联调反馈（更正）',reason:'录入错误'},'pm_pending');
    assert.equal((await view(U.del)).actions.creator_edit,true,'管理员更正不算处理');
    const cleared=await run(U.del,fixed,'creator-edit',{body:''},'pm_pending');
    assert.equal(cleared.body,null);
    assert.deepEqual(cleared.history[0].details.changes,{body:{from:'补充验收条件和截图',to:null}});
    assert.equal((await raw(U.del,task,'creator-edit',{title:'过期版本'})).status,409);
  });
  test('链路 T36 处理过的任务退回待 PM 后提出人不能再改',async () => {
    const {judge,run,raw,view}=await setup();
    const back=await run(U.m1,await judge(),'assess',{decision:'return',reason:'不归我办'},'pm_pending');
    assert.equal((await view(U.del)).actions.creator_edit,false);
    const denied=await raw(U.del,back,'creator-edit',{title:'退回后再改'});
    assert.equal(denied.status,409,denied.text);
    assert.match(denied.text,/任务已经开始处理/);
    assert.equal((await view()).rev,back.rev);
  });
  test('链路 T33 管理员把提出人改为在册成员，新提出人接手编辑',async () => {
    const {pid,task,run,raw,view,demand}=await setup();
    await addMember(pid,U.inactive);
    await addMember(pid,U.cand2,{removed:true});
    // U.inactive 与 U.x3 是同一账号：只在本段短暂停用，结束即恢复（夹具约定）
    await sqlRun("UPDATE users SET status = 'disabled' WHERE id = ?", [U.inactive]);
    try {
      for (const created_by of [U.cand,U.inactive,U.cand2,'abc',0]) {
        assert.equal((await raw(U.superAdmin,task,'admin-edit',{created_by,reason:'改提出人'})).status,400,String(created_by));
      }
    } finally {
      await sqlRun("UPDATE users SET status = 'active' WHERE id = ?", [U.inactive]);
    }
    assert.equal((await view()).rev,task.rev);
    assert.equal((await raw(U.pm,task,'admin-edit',{created_by:U.m1,reason:'改提出人'})).status,403);
    const t=await run(U.superAdmin,task,'admin-edit',{created_by:U.m1,reason:'统一由开发组提出'},'pm_pending');
    assert.equal(t.created_by,U.m1);
    assert.equal(t.demand_party_id,demand.party,'不动归属需求部门');
    const nameOf=async uid=>(await sqlGet('SELECT COALESCE(display_name,username) AS name FROM users WHERE id=?',[uid])).name;
    assert.deepEqual(t.history[0].details.changes,{created_by:{from:U.del,to:U.m1,from_name:await nameOf(U.del),to_name:await nameOf(U.m1)}});
    assert.equal((await view(U.m1)).actions.creator_edit,true);
    assert.equal((await view(U.del)).actions.creator_edit,false);
    assert.equal((await raw(U.del,t,'creator-edit',{title:'旧提出人再改'})).status,403);
    const byNew=await run(U.m1,t,'creator-edit',{title:'新提出人补充'},'pm_pending');
    assert.equal(byNew.title,'新提出人补充');
    // 396 L2：提出人编辑只改文字，不改原交接人——建单人仍凭交接身份可提醒 PM
    assert.equal((await view(U.del)).item_notifications.triage.allowed,true,'T36 不改原交接人');
    const pm=await run(U.superAdmin,byNew,'admin-edit',{created_by:U.pm,reason:'PM 也可作提出人'},'pm_pending');
    assert.equal(pm.created_by,U.pm);
    assert.equal((await view(U.pm)).actions.creator_edit,true,'现任 PM 不在成员表也算成员');
    assert.equal((await raw(U.superAdmin,pm,'admin-edit',{created_by:U.pm,reason:'没变'})).status,400);
    // 396 L3：只读成员可以被设为提出人，但不能自行编辑
    await addMember(pid,U.ro);
    const ro=await run(U.superAdmin,pm,'admin-edit',{created_by:U.ro,reason:'只读成员作提出人'},'pm_pending');
    assert.equal((await view(U.ro)).actions.creator_edit,false);
    assert.equal((await raw(U.ro,ro,'creator-edit',{title:'只读改'})).status,403);
    assert.equal((await view()).rev,ro.rev);
    const event=await sqlGet(`SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id=? AND object_id=? AND event_type='work_task_admin_edited'`,[pid,task.id]);
    assert.equal(event.n,3);
  });

  test('阶段清单 暂停仍可查、禁提交，里程碑禁建，任务和卡片同时阻断',async () => {
    const {pid,node,task,run}=await setup();
    const planOf=async()=>ok(get(U.pm,'/projects/'+pid+'/plan'));
    const inspect=async()=> (await planOf()).nodes.find(n=>n.id===node.id);
    const milestone=(await planOf()).nodes.find(n=>n.is_golive_milestone);
    assert.equal((await post(U.pm,'/nodes/'+milestone.id+'/tasks',{title:'正式上线'})).status,409);
    await ok(post(U.pm,'/nodes/'+node.id+'/material-cards',{name:'阶段交付材料'}),201);
    const stage=await inspect();
    assert.equal(stage.actions.view_close_checklist,true);
    assert.equal(stage.actions.close,false);
    const pending=stage.close_blockers.find(b=>b.code==='PENDING_STAGE_WORK').pending_work;
    assert.deepEqual(pending.map(row=>[row.id,row.handle_status]),[[task.id,'pm_pending']]);
    assert.ok(stage.close_blockers.some(b=>b.code==='REQUIRED_CARDS_INCOMPLETE'));
    const blocked=await post(U.pm,'/nodes/'+node.id+'/close');
    assert.equal(blocked.status,409);
    assert.deepEqual(blocked.body.blockers,stage.close_blockers);
    await ok(post(U.admin,'/projects/'+pid+'/status',{to:'paused',reason:'临时暂停'}));
    const paused=await inspect();
    assert.equal(paused.actions.view_close_checklist,true);
    assert.equal(paused.actions.close,false);
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/close')).body.code,'SYSBUILD_PROJECT_READONLY');
    await run(U.pm,task,'withdraw',{reason:'撤销测试'},'closed');
    assert.ok(!(await inspect()).close_blockers.some(b=>b.code==='PENDING_STAGE_WORK'));
  });

  test('链路反例 PM 停用时管理员初判 PM 本人办理返回 409，任务和事件不变', async () => {
    const { task, raw, pid } = await setup();
    const snapshot = () => sqlGet(
      `SELECT rev, handle_status, assignee_user_id,
          (SELECT COUNT(*) FROM sysbuild_events WHERE project_id=?) AS event_count
         FROM sysbuild_tasks WHERE id=?`, [pid,task.id]);
    const before = await snapshot();
    assert.equal(before.handle_status, 'pm_pending');
    const pm = await sqlGet('SELECT status FROM users WHERE id=?', [U.pm]);
    assert.equal(pm.status, 'active');
    try {
      await sqlRun("UPDATE users SET status='disabled' WHERE id=?", [U.pm]);
      const result = await raw(U.superAdmin, task, 'judge', { ...plan, disposition:'now', route:'pm' });
      assert.equal(result.status, 409, result.text);
      assert.equal(result.body.code, 'SYSBUILD_STATE');
      assert.equal(result.body.message, 'PM 已不能办理，请先更换 PM');
      assert.deepEqual(await snapshot(), before);
    } finally {
      await sqlRun('UPDATE users SET status=? WHERE id=?', [pm.status,U.pm]);
    }
  });

  test('链路反例 待验收期间重复提交自测返回 409，版本和提交事件数不变', async () => {
    const { pid, submit, raw } = await setup();
    const task = await submit();
    const snapshot = () => sqlGet(
      `SELECT rev, handle_status,
          (SELECT COUNT(*) FROM sysbuild_events WHERE project_id=? AND object_type='work_task'
           AND object_id=? AND event_type='work_task_review_submitted') AS submissions
         FROM sysbuild_tasks WHERE id=?`, [pid,task.id,task.id]);
    const before = await snapshot();
    assert.deepEqual(before, { rev:task.rev, handle_status:'in_review', submissions:1 });
    const result = await raw(U.m1, task, 'submit-review', { text:'第二次提交自测' });
    assert.equal(result.status, 409, result.text);
    assert.equal(result.body.code, 'SYSBUILD_STATE');
    assert.deepEqual(await snapshot(), before);
  });

  test('链路反例 状态不对拒绝',async () => {
    const {task,raw,view}=await setup();
    assert.equal((await raw(U.pm,task,'complete')).status,409);
    assert.equal((await view()).rev,task.rev);
  });
  test('链路反例 操作人不对拒绝',async () => {
    const {task,raw,view}=await setup();
    assert.equal((await raw(U.m1,task,'judge',{disposition:'next'})).status,403);
    assert.equal((await view()).rev,task.rev);
  });
  test('链路反例 过期版本不推进状态',async () => {
    const {judge,raw,task,view}=await setup();
    const current=await judge();
    assert.equal((await raw(U.pm,task,'withdraw',{reason:'过期提交'})).status,409);
    assert.equal((await view()).rev,current.rev);
  });
  test('链路反例 开发人员兼提出人不得自验，递补 PM',async () => {
    const {submit,raw,view}=await setup({creator:U.m1});
    const t=await submit();
    assert.equal((await raw(U.m1,t,'review',{decision:'approve'})).status,403);
    assert.equal((await view()).actions.review,true);
  });
  test('链路反例 空名册拒绝开轮且保留初态',async () => {
    const {pid,task,raw,view}=await setup({effective:true});
    await sqlRun("UPDATE sysbuild_confirm_tasks SET party_id=NULL WHERE project_id=? AND purpose='package_confirm'",[pid]);
    assert.equal((await raw(U.pm,task,'judge',{disposition:'now',kind:'feature',scope_impact:'increase',route:'pm'})).status,409);
    assert.equal((await view()).rev,1);
  });
  test('链路分支 拍板部门不在名册，由原部门确认',async () => {
    const {pid,demand,task,run}=await setup({effective:true});
    const extra=await H.seedParty(pid,'新增需求部门',U.cand,U.cand2);
    const first=await run(U.pm,task,'judge',{...plan,disposition:'now',demand_party_id:extra.party,route:'dev',assignee_user_id:U.m1},'dev_review');
    const disputed=await run(U.m1,first,'assess',dispute,'pm_review');
    const t=await run(U.pm,disputed,'pm-review',{decision:'escalate',reason:'需求方裁定'},'confirming');
    const next=await run(U.cand2,t,'arbitrate',{decision:'dev'},'confirming');
    assert.equal(next.current_round.mode,'confirm');
    assert.deepEqual(next.current_round.votes.map(v=>v.party_id),[demand.party]);
    assert.notEqual(next.current_round.id,t.current_round.id);
    assert.equal(next.status_since,t.status_since);
    await sqlRun("UPDATE sysbuild_tasks SET status_since=datetime('now','localtime','-6 days') WHERE id=?",[t.id]);
    const refreshed=await ok(get(U.pm,'/tasks/'+t.id));
    assert.equal(refreshed.task.step.waiting_days,0,'等待从新轮次开轮算');
  });
  test('链路反例 PM 代报后回避，管理员须附代验理由',async () => {
    const {ready,raw,pid,run}=await setup({creator:U.m1});
    const t=await ready();
    const text='开发人员自测情况已核对';
    assert.equal((await raw(U.pm,t,'submit-review',{text})).status,400);
    const form=new FormData();
    const png=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jP0sAAAAASUVORK5CYII=','base64');
    form.append('file',new Blob([png],{type:'image/png'}),'开发方意见.png');
    const att=await ok(upload(U.pm,'/sysbuild/projects/'+pid+'/attachments/stage',form));
    const reported=await run(U.pm,t,'submit-review',{text,proxy_attachment_ids:[att.attachment.id]},'in_review');
    assert.equal((await raw(U.pm,reported,'review',{decision:'approve'})).status,403);
    assert.equal((await raw(U.superAdmin,reported,'review',{decision:'approve'})).status,400);
    await run(U.superAdmin,reported,'review',{decision:'approve',proxy_reason:'无人可验收'},'done');
  });
}

// 旧套件所需的办理中任务也通过生产接口建单、初判、评估。
async function beginTask(post, U, creator, path, title, developer, extra = {}) {
  const created = await post(creator,path,{title,...extra});
  assert.equal(created.status,201,created.text);
  const task = created.body.task;
  const url = '/tasks/' + task.id;
  const route = developer === U.pm ? {route:'pm'} : {route:'dev',assignee_user_id:developer};
  const judged = await post(U.pm,url+'/judge',{expected_rev:task.rev,disposition:'now',kind:'bug',scope_impact:'in_scope',...route});
  assert.equal(judged.status,200,judged.text);
  if (developer === U.pm) return judged.body.task;
  const agreed = await post(developer,url+'/assess',{expected_rev:judged.body.task.rev,decision:'agree'});
  assert.equal(agreed.status,200,agreed.text);
  assert.equal(agreed.body.task.handle_status,'todo');
  return agreed.body.task;
}

const mutations = [
  { id:'T31 错误状态放行',expect:['链路反例 状态不对拒绝'],edits:[{
    file:'rules.js',from:"['todo','in_review','rework'].includes(t.taskStatus) ? null : '当前任务无法直接标为完成'",
    to:"true ? null : '当前任务无法直接标为完成'",
  }]},
  { id:'T02 非 PM 也能初判',expect:['链路反例 操作人不对拒绝'],edits:[{
    file:'rules.js',from:'task_judge: Object.freeze({\n    can: canActAsPm,',to:'task_judge: Object.freeze({\n    can: () => true,',
  }]},
  { id:'T26 提交者也能验收',expect:['链路反例 开发人员兼提出人不得自验'],edits:[{
    file:'rules.js',from:'if (identity.userId === t.assigneeUserId || identity.userId === t.submissionOperatorId) return false;',
    to:'if (identity.userId === t.assigneeUserId || identity.userId === t.submissionOperatorId) return true;',
  }]},
  { id:'M2 非成员提出人也可验收', expect:['U4 383 非项目成员的管理员提出任务，验收、待办与提醒递补到 PM'], edits:[{
    file:'task-actors.js',
    from:'if (access.isMember && rules.canViewProject(access)) return id;',
    to:'if (rules.canViewProject(access)) return id;',
  }]},
  { id:'H1 任一部门负责人均可替其他部门表态', expect:['U3 范围缩减轮次按原名单、现任负责人及所见版本表态'], edits:[{
    file:'task-confirm-api.js',
    from:'const ownVote = owner.userId === identity.userId;',
    to:'const ownVote = owner.userId === identity.userId || identity.delegateOfParties.length > 0;',
  }]},
  { id:'H2 待验收期间允许重复提交自测', expect:['链路反例 待验收期间重复提交自测返回 409，版本和提交事件数不变'], edits:[{
    file:'rules.js',
    from:"['todo','rework'].includes(t.taskStatus) ? null : '当前状态不能提交验收'",
    to:"['todo','rework','in_review'].includes(t.taskStatus) ? null : '当前状态不能提交验收'",
  }]},
  // #278（12-13）
  { id:'T36 任何成员都能改别人提的任务', expect:['链路 T36 提出人在 PM 处理前改标题和描述'], edits:[{
    file:'rules.js',
    from:"can: (identity, project, t) => !identity.isReadonly && identity.isMember && identity.userId === t.creatorUserId,\n    state: t => t.taskStatus === 'pm_pending'",
    to:"can: (identity, project, t) => !identity.isReadonly && identity.isMember,\n    state: t => t.taskStatus === 'pm_pending'",
  }]},
  { id:'T36 处理过再退回仍可改', expect:['链路 T36 处理过的任务退回待 PM 后提出人不能再改'], edits:[{
    file:'rules.js',
    from:"t.taskStatus === 'pm_pending' && t.neverHandled === true ? null",
    to:"t.taskStatus === 'pm_pending' ? null",
  }]},
  { id:'T36 管理员更正算作处理', expect:['链路 T36 提出人在 PM 处理前改标题和描述'], edits:[{
    file:'work.js', from:"const UNHANDLED_TRANSITIONS = ['T01','T33','T36'];", to:"const UNHANDLED_TRANSITIONS = ['T01','T36'];",
  }]},
  { id:'T36 编辑不留改前改后', expect:['链路 T36 提出人在 PM 处理前改标题和描述'], edits:[{
    file:'work.js', from:"'work_task_creator_edited',{ transition:'T36',changes }", to:"'work_task_creator_edited',{ transition:'T36' }",
  }]},
  { id:'T36 描述不写库', expect:['链路 T36 提出人在 PM 处理前改标题和描述'], edits:[{
    file:'task-transitions.js', from:'[next.title, next.body, next.created_by,', to:'[next.title, task.body, next.created_by,',
  }]},
  { id:'T33 提出人可改为任意账号', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'work.js', from:"if (!row) throw invalid('提出人须为本项目在册成员','created_by');", to:'',
  }]},
  { id:'T33 提出人不写库', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'task-transitions.js', from:'[next.title, next.body, next.created_by,', to:'[next.title, next.body, task.created_by,',
  }]},
  // codex 395 修复批
  { id:'T36 编辑带出下一步提醒', expect:['链路 T36 提出人在 PM 处理前改标题和描述'], edits:[{
    file:'work.js', from:"!['T17','T33','T36'].includes(handoff.details.transition)", to:"!['T17','T33'].includes(handoff.details.transition)",
  }]},
  { id:'T33 停用账号可作提出人', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'work.js', from:"WHERE u.id=? AND u.status='active' AND", to:'WHERE u.id=? AND',
  }]},
  { id:'T33 已移除成员可作提出人', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'work.js', from:'WHERE m.project_id=p.id AND m.user_id=u.id AND m.joined_at IS NOT NULL AND m.removed_at IS NULL))', to:'WHERE m.project_id=p.id AND m.user_id=u.id AND m.joined_at IS NOT NULL))',
  }]},
  { id:'T36 编辑改了原交接人', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'item-notify.js', from:"NOT IN ('T17','T33','T34','T36')", to:"NOT IN ('T17','T33','T34')",
  }]},
  { id:'T36 只读提出人可改', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'rules.js',
    from:"can: (identity, project, t) => !identity.isReadonly && identity.isMember && identity.userId === t.creatorUserId,\n    state: t => t.taskStatus === 'pm_pending'",
    to:"can: (identity, project, t) => identity.isMember && identity.userId === t.creatorUserId,\n    state: t => t.taskStatus === 'pm_pending'",
  }]},
  { id:'T33 改提出人不记姓名', expect:['链路 T33 管理员把提出人改为在册成员'], edits:[{
    file:'work.js', from:'if (changes.created_by) Object.assign(changes.created_by, await creatorNames(q,changes.created_by));', to:'',
  }]},
];
module.exports = { defineTaskChainCases, beginTask, mutations };

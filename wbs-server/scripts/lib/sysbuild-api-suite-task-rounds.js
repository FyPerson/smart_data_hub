'use strict';

const assert = require('node:assert/strict');

function defineTaskRoundCases({ test, U, api, sqlGet, sqlRun, confirm: H }) {
  test('U3 顺延确认按执行依据入账，否决、重走与同秒改期依事件次序',async () => {
    const pid=await H.newProject();
    const demand=await H.seedParty(pid,'顺延需求部门',U.own,U.del);
    const node=await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post=(uid,url,body)=>api(uid,'POST','/sysbuild'+url,body);
    const summary=async ()=>(await api(U.pm,'GET','/sysbuild/projects/'+pid+'/task-summary')).body;
    assert.equal((await post(U.pm,'/nodes/'+node.id+'/start',{})).status,200);
    const created=await post(U.pm,'/nodes/'+node.id+'/tasks',{title:'核实顺延'});
    const id=created.body.task.id;
    const judge=async rev=>(await post(U.pm,'/tasks/'+id+'/judge',{disposition:'now',scope_impact:'in_scope',kind:'bug',
      route:'pm',delay_days:3,delay_node_id:node.id,expected_rev:rev})).body.task;
    const vote=async (task,decision)=>(await post(U.del,'/task-confirm-rounds/'+task.current_round.id+'/decide',
      {expected_rev:task.rev,party_id:demand.party,decision,text:'确认意见'})).body.task;
    const first=await judge(1);
    assert.equal((await summary()).counts.pending_confirmation,1);
    const back=await vote(first,'object');
    assert.equal(back.handle_status,'pm_pending');
    assert.deepEqual((await summary()).approved_delays,[]);
    const next=await judge(back.rev);
    assert.notEqual(next.current_round.id,first.current_round.id);
    const approved=await vote(next,'agree');
    const ledger=await summary();
    assert.deepEqual(ledger.scope,[]);
    assert.deepEqual(ledger.before_baseline,[]);
    assert.deepEqual(ledger.delays_by_node,[{node_id:node.id,days:3}]);
    assert.equal(ledger.counts.confirmed_delay_not_rescheduled,1);
    assert.equal(approved.basis_round_id,next.current_round.id);
    const stamp=ledger.approved_delays[0].confirmed_at;
    const record=await sqlRun(`INSERT INTO sysbuild_node_schedule_records
      (node_id,kind,planned_start,planned_end,reason,no_written_evidence,no_evidence_reason,created_by,created_at)
      VALUES (?,'plan_change','2026-12-01','2026-12-20','已确认顺延',1,'会议已确认本次计划调整',?,?)`,[node.id,U.pm,stamp]);
    await sqlRun(`INSERT INTO sysbuild_events(project_id,object_type,object_id,event_type,payload_json,operator_id,operator_name,created_at)
      VALUES (?,'node',?,'node_rescheduled',?,?,?,?)`,[pid,node.id,JSON.stringify({record_id:record.lastID}),U.pm,'测试项目经理',stamp]);
    assert.equal((await summary()).counts.confirmed_delay_not_rescheduled,0,'同秒改期按结论事件编号比较');
    const done=await post(U.pm,'/tasks/'+id+'/complete',{expected_rev:approved.rev,actual_delay_days:8});
    assert.equal(done.status,200,done.text);
    assert.deepEqual((await summary()).delays_by_node,[{node_id:node.id,days:3}]);
  });
}

const mutations = [
  { id:'U2 管理员结项审计遗漏未开始结项节点的阻断理由', expect:['U2 管理员补录未开始的结项'], edits:[
    {file:'plan.js',from:'loadPlanData(q, node.project_id, node.id)).facts).map',to:"loadPlanData(q, node.project_id, node.id)).facts).filter(b => node.status !== 'not_started' || b.code !== 'PENDING_PROJECT_WORK').map"}
  ]},
  { id:'U2 无进行中阶段仍展示新建', expect:['U2 无进行中阶段'], edits:[
    {file:'rules.js',from:"t.hasActiveStage === true ? null : '项目没有进行中的阶段",to:"true ? null : '项目没有进行中的阶段"}
  ]},
  { id:'U3 基线前记录错误计入范围账', expect:['U3 两本账按执行依据入账','U3 基线前顺延单列'], edits:[
    {file:'task-facts.js',from:'approved:change && basis.scope_version_id != null,',to:'approved:change,'}
  ]},
];
module.exports = {defineTaskRoundCases, mutations};

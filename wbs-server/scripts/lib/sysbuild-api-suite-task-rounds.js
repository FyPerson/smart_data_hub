'use strict';

const assert = require('node:assert/strict');

function defineTaskRoundCases({ test, U, api, sqlGet, confirm: H }) {
  test('U3 顺延随完成提交发起，确认只记账；快照变化、重发与否决会更新待办和结项依据', async () => {
    const pid = await H.newProject();
    const party = await H.seedParty(pid,'顺延确认部门',U.own,U.del);
    await H.produceEffectiveOverall(pid);
    const node = await sqlGet("SELECT id FROM sysbuild_nodes WHERE project_id=? AND template_key='b_dev'",[pid]);
    const post = (uid,tail,body) => api(uid,'POST','/sysbuild'+tail,body);
    const start = await post(U.pm,'/nodes/'+node.id+'/start',{});
    assert.equal(start.status,200,start.text);
    const created=await post(U.pm,'/projects/'+pid+'/tasks',{title:'跨阶段确认顺延',assignee_user_id:U.pm});
    assert.equal(created.status,201,created.text);
    const id=created.body.task.id;
    const url='/tasks/'+id;
    const change=(rev,kind,scope,disposition)=>post(U.pm,url+'/classify',{expected_rev:rev,kind,scope_impact:scope,disposition,disposition_text:'核对本期安排'});
    const take=async (pending,decision)=>{
      const result=await post(U.del,'/task-confirm-rounds/'+pending.confirm_rounds[0].id+'/decide',{
        expected_rev:pending.rev,party_id:party.party,decision
      });
      assert.equal(result.status,200,result.text);
      return result.body.task;
    };
    const summary=async()=>{
      const response=await api(U.pm,'GET','/sysbuild/projects/'+pid+'/task-summary');
      assert.equal(response.status,200,response.text);
      return response.body;
    };
    assert.equal((await change(1,'feature','increase','now')).status,200);
    const submit=await post(U.pm,url+'/submit-review',{expected_rev:2,text:'已完成开发，请核对本次顺延',impact:{work_hours:5,delay_node_id:node.id,delay_days:2}});
    assert.equal(submit.status,200,submit.text);
    assert.equal(submit.body.task.rev,3);
    assert.equal(submit.body.task.handle_status,'in_review');
    const first=submit.body.task.confirm_rounds[0];
    assert.deepEqual([first.delay_days,first.status,first.votes.length],[2,'pending',1]);
    const countPlan=()=>sqlGet('SELECT count(*) AS n FROM sysbuild_node_schedule_records WHERE node_id=?',[node.id]);
    const before=await countPlan();
    const agreed=await take(submit.body.task,'agree');
    assert.deepEqual(await countPlan(),before);
    assert.equal(agreed.classification_state,'agreed');
    let ledger=await summary();
    assert.deepEqual([ledger.counts.increase,ledger.added_hours,ledger.delays_by_node,ledger.counts.confirmed_delay_not_rescheduled],
      [1,5,[{node_id:node.id,days:2}],1]);
    assert.equal((await change(agreed.rev,'bug','in_scope','now')).status,409);
    const next=await change(agreed.rev,'feature','increase','next');
    assert.equal(next.status,200,next.text);
    assert.deepEqual((await summary()).delays_by_node,[]);
    const reopened=await change(next.body.task.rev,'feature','increase','now');
    assert.equal(reopened.status,200,reopened.text);
    assert.equal(reopened.body.task.confirm_rounds.length,1);
    assert.deepEqual((await summary()).delays_by_node,[{node_id:node.id,days:2}]);
    const revised=await post(U.pm,url+'/impact',{expected_rev:reopened.body.task.rev,delay_node_id:node.id,delay_days:3});
    assert.equal(revised.status,200,revised.text);
    const pending=revised.body.task.confirm_rounds[0];
    assert.equal(pending.status,'pending');
    ledger=await summary();
    assert.deepEqual([ledger.counts.pending_confirmation,ledger.counts.increase,ledger.delays_by_node],[1,0,[]]);
    const restart=await post(U.pm,'/task-confirm-rounds/'+pending.id+'/restart',{expected_rev:revised.body.task.rev});
    assert.equal(restart.status,200,restart.text);
    assert.equal(restart.body.task.confirm_rounds[1].status,'voided');
    const rejected=await take(restart.body.task,'object');
    assert.deepEqual([rejected.disposition,rejected.classification_state,rejected.confirm_rounds[0].status],[null,'declined','declined']);
    ledger=await summary();
    assert.deepEqual([ledger.counts.unclassified,ledger.counts.pending_confirmation,ledger.counts.increase],[1,0,0]);
  });
}

const mutations = [
  { id:'U2 管理员结项审计遗漏未开始结项节点的阻断理由', expect:['U2 管理员补录未开始的结项'], edits:[
    {file:'plan.js',from:'loadPlanData(q, node.project_id, node.id)).facts).map',to:'loadPlanData(q, node.project_id)).facts).map'}
  ]},
  { id:'U2 关闭后未选去向仍自动重开', expect:['U2 改判重开清空旧结束字段'], edits:[
    {file:'work.js',from:"if (task.close_kind === 'disposition' && body.disposition === undefined) {",to:'if (false) {'}
  ]},
  { id:'U2 无进行中阶段仍展示新建', expect:['U2 无进行中阶段'], edits:[
    {file:'rules.js',from:"t.hasActiveStage === true ? null : '项目没有进行中的阶段",to:"true ? null : '项目没有进行中的阶段"}
  ]},
  { id:'U2 将零小时误算为未报告', expect:['U2 项目结项读写门禁同源'], edits:[
    {file:'task-facts.js',from:'task.work_hours === null &&',to:'!task.work_hours &&'}
  ]},
  { id:'U3 确认快照忽略顺延天数', expect:['U3 两本账按当前快照计算','U3 顺延随完成提交发起'], edits:[
    {file:'task-facts.js',from:' && task.delay_days === round.delay_days;',to:';'}
  ]},
  { id:'U3 重新发起误复用旧的待确认轮次', expect:['U3 顺延随完成提交发起'], edits:[
    {file:'task-rounds.js',from:'if (needed && !restart && sameSnapshot(task, pending))',to:'if (needed && sameSnapshot(task, pending))'}
  ]},
  { id:'U3 基线前记录错误计入范围账', expect:['U3 两本账按当前快照计算','U3 基线前顺延单列'], edits:[
    {file:'task-facts.js',from:"return { scope:null, delay:0, beforeBaseline:true };",to:"return { scope:'increase', delay:0, beforeBaseline:false };"}
  ]},
];
module.exports = {defineTaskRoundCases, mutations};

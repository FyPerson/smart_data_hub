'use strict';

const rules = require('./rules');
const work = require('./work-core');
const rounds = require('./task-rounds');
const { effectiveOverallVersionId } = require('./packages');
const { readId, readText } = require('./membership-people');

const flow = require('./task-transitions');
const { proxyInfo, note, prepareArbitration, fieldsOf } = require('./task-decisions');

function registerTaskConfirm({ router, parseJson, handle, db, taskContext, writeResult, accessOptions }) {
  async function contextFor(q, id, user, body) {
    const round = await q.get('SELECT * FROM sysbuild_task_confirm_rounds WHERE id=?', [id]);
    if (!round) throw rules.notFound();
    const { task, context } = await taskContext(q, round.task_id, user);
    if (task.project_id !== round.project_id) throw rules.notFound();
    flow.requireRevision(body,task);
    if (task.handle_status !== 'confirming' || round.status !== 'pending') throw work.invalidState('本轮已经结束，请刷新');
    return { task, identity: context.identity, context, round };
  }

  async function authorize(q, state, body, vote) {
    const { task, identity, round } = state;
    const partyId = vote ? vote.party_id : task.demand_party_id;
    const owner = await work.responsibleUser(q,task.project_id,partyId);
    if (!owner) throw work.invalidState('本部门尚无现任负责人，请由 PM 补任或撤回');
    const ownVote = owner.userId === identity.userId;
    const delegation = readId(body.expected_delegation_id,'expected_delegation_id','授权',true);
    if (delegation !== null && (ownVote || delegation !== owner.delegationId)) throw work.invalidState('需求部门负责人已变化，请重新核对代办对象');
    rules.assertOp(vote ? 'task_confirm_decide' : 'task_arbitrate',identity,identity.project,{
      taskStatus: task.handle_status, roundMode: round.mode, roundStatus: round.status,
      ownVote, hasOwner:true, voteStatus:vote?.status,
      scopeCurrent: !vote || round.scope_version_id === await effectiveOverallVersionId(q,task.project_id),
    });
    if (!ownVote && delegation === null) throw work.invalid('代办须带页面所见的授权编号','expected_delegation_id');
    return { round_id:round.id, party_id:partyId, delegation_id:owner.delegationId, decision:body.decision,
      ...proxyInfo(body,identity,owner.userId) };
  }

  router.post('/sysbuild/task-confirm-rounds/:id/decide', parseJson, handle(async (req,res) => {
    const id = readId(req.params.id,'id','确认轮次');
    const body = req.body;
    work.onlyFields(body,['expected_rev','party_id','decision','text','expected_delegation_id','proxy_reason']);
    const partyId = readId(body.party_id,'party_id','需求部门');
    if (!['agree','object'].includes(body.decision)) throw work.invalid('请选择同意或不同意','decision');
    const text = note(body,'text','表态说明',body.decision === 'object');
    const result = await db.withWriteTxn(async q => {
      const state = await contextFor(q,id,req.user,body);
      const { task, context, identity, round } = state;
      if (round.mode !== 'confirm') throw work.invalidState('请在拍板环节选择结论');
      const vote = await q.get('SELECT * FROM sysbuild_task_confirm_votes WHERE project_id=? AND round_id=? AND party_id=?',[task.project_id,id,partyId]);
      if (!vote) throw rules.notFound();
      const details = await authorize(q,state,body,vote);
      const changed = await q.run(`UPDATE sysbuild_task_confirm_votes SET status=?,decided_by=?,delegation_id=?,decision_text=?,
        decided_at=datetime('now','localtime') WHERE id=? AND status='pending'`, [body.decision,identity.userId,details.delegation_id,text,vote.id]);
      const saved = await q.get('SELECT status,decided_by,delegation_id FROM sysbuild_task_confirm_votes WHERE id=?',[vote.id]);
      if (changed.changes !== 1 || saved.status !== body.decision || saved.decided_by !== identity.userId || saved.delegation_id !== details.delegation_id) {
        throw work.invalidState('该部门已表态，请刷新');
      }
      let next = task;
      let transition = 'T17';
      if (saved.status === 'object') {
        transition = 'T19';
        await rounds.finish(q,round,'declined',text);
        next = { handle_status:'pm_pending', hint:'需求部门不同意，请重新处理' };
      } else if (!await q.get("SELECT id FROM sysbuild_task_confirm_votes WHERE round_id=? AND status<>'agree' LIMIT 1",[id])) {
        transition = 'T18';
        await rounds.finish(q,round,'agreed','各部门已同意');
        next = await flow.finalize(q,task,id,identity.project,accessOptions);
      }
      await flow.applyTransition(q,req.user,task,next,'task_vote_decided',{ ...details,transition,text });
      if (transition !== 'T17') await rounds.conclude(q,req.user,task,id,transition === 'T18' ? 'agreed' : 'declined');
      return writeResult(q,context,task.id);
    });
    res.json(result);
  }));

  router.post('/sysbuild/task-confirm-rounds/:id/arbitrate',parseJson,handle(async (req,res) => {
    const id = readId(req.params.id,'id','拍板轮次');
    const body = req.body;
    work.onlyFields(body,['expected_rev',...fieldsOf('arbitrate',body)]);
    const result = await db.withWriteTxn(async q => {
      const state = await contextFor(q,id,req.user,body);
      const { task, context, identity, round } = state;
      if (round.mode !== 'arbitration') throw work.invalidState('本轮为普通确认，请按部门表态');
      const details = await authorize(q,state,body);
      const text = note(body,'text','拍板意见',false);
      const { next, destination } = prepareArbitration(task,round,body.decision);
      const arbitration = { ...details, id };
      let patch;
      if (destination) {
        await rounds.decideArbitration(q,req.user,task,arbitration,destination);
        patch = { ...destination, result_text:text };
      } else {
        patch = await flow.land(q,req.user,next,identity.project,accessOptions,arbitration);
      }
      await flow.applyTransition(q,req.user,task,patch,'task_arbitrated',{ ...details,text,transition:destination ? 'T21' : 'T20' });
      return writeResult(q,context,task.id);
    });
    res.json(result);
  }));

  router.post('/sysbuild/task-confirm-rounds/:id/withdraw',parseJson,handle(async (req,res) => {
    const id = readId(req.params.id,'id','确认轮次');
    work.onlyFields(req.body,['expected_rev','reason']);
    const reason = readText(req.body.reason,'reason','撤回原因',500);
    const result = await db.withWriteTxn(async q => {
      const { task, context, identity, round } = await contextFor(q,id,req.user,req.body);
      rules.assertOp('task_confirm_withdraw',identity,identity.project,{taskStatus:task.handle_status,roundStatus:round.status});
      await rounds.finish(q,round,'voided',reason);
      await flow.applyTransition(q,req.user,task,{ handle_status:'pm_pending' },'task_round_voided',{ transition:'T22',round_id:id,reason });
      return writeResult(q,context,task.id);
    });
    res.json(result);
  }));
}

module.exports = { registerTaskConfirm };

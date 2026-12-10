'use strict';

const rules = require('./rules');
const work = require('./work-core');
const rounds = require('./task-rounds');
const { effectiveOverallVersionId } = require('./packages');
const { readId, readText } = require('./membership-people');

function registerTaskConfirm({ router, parseJson, handle, db, taskContext, requireRevision, loadTask, taskDetail }) {
  async function contextFor(q, id, user) {
    const round = await q.get('SELECT * FROM sysbuild_task_confirm_rounds WHERE id=?', [id]);
    if (!round) throw rules.notFound();
    const { task, context } = await taskContext(q, round.task_id, user);
    if (task.project_id !== round.project_id) throw rules.notFound();
    return { task, context, round };
  }

  async function saveDecision(q, task, status, uid) {
    const next = { ...task };
    if (status === 'declined') {
      Object.assign(next, { disposition:null, disposition_text:null, classified_at:null, classified_by:null });
    } else if (task.scope_impact === 'decrease' && ['agreed','recorded'].includes(status)) {
      const { stamp } = await q.get("SELECT datetime('now','localtime') AS stamp");
      const text = status === 'recorded' ? '本期移出范围（范围确认前记录）' : '本期移出范围';
      Object.assign(next, { handle_status:'closed', close_kind:'scope_removed', resolved_at:stamp, resolved_by:uid, result_text:text });
    }
    const change = await q.run(
      `UPDATE sysbuild_tasks SET disposition = ?, disposition_text = ?, classified_at = ?, classified_by = ?,
        handle_status = ?, close_kind = ?, resolved_at = ?, resolved_by = ?, result_text = ?,
        rev = rev + 1, updated_at = datetime('now','localtime') WHERE id = ? AND rev = ? AND handle_status = ?`,
      [next.disposition,next.disposition_text,next.classified_at,next.classified_by,next.handle_status,next.close_kind,
        next.resolved_at,next.resolved_by,next.result_text,task.id,task.rev,task.handle_status]
    );
    const stored = await loadTask(q,task.id);
    const fields = ['handle_status','close_kind','resolved_at','resolved_by','result_text','disposition','classified_at','classified_by'];
    if (change.changes !== 1 || stored?.rev !== task.rev+1 || fields.some(k=>stored[k] !== next[k])) throw work.invalidState('任务已变化，请刷新');
    return stored;
  }

  router.post('/sysbuild/task-confirm-rounds/:id/decide', parseJson, handle(async (req,res) => {
    const id = readId(req.params.id,'id','确认轮次');
    const body = req.body;
    work.onlyFields(body,['expected_rev','party_id','decision','text','expected_delegation_id']);
    const partyId = readId(body.party_id,'party_id','需求部门');
    if (!['agree','object'].includes(body.decision)) throw work.invalid('请选择同意或不同意','decision');
    const text = body.text == null || body.text === '' ? null : readText(body.text,'text','表态说明',500);
    const delegation = readId(body.expected_delegation_id,'expected_delegation_id','代办对象',true);
    const result = await db.withWriteTxn(async q => {
      const { task, context, round } = await contextFor(q,id,req.user);
      const { identity } = context;
      const vote = await q.get('SELECT * FROM sysbuild_task_confirm_votes WHERE project_id=? AND round_id=? AND party_id=?',[task.project_id,id,partyId]);
      if (!vote) throw rules.notFound();
      const owner = await work.responsibleUser(q,task.project_id,partyId);
      const ownVote = owner?.userId === identity.userId;
      const effective = await effectiveOverallVersionId(q,task.project_id);
      rules.assertOp('task_confirm_decide',identity,identity.project,{
        ownVote,hasOwner:!!owner,roundStatus:round.status,voteStatus:vote.status,scopeCurrent:effective === round.scope_version_id
      });
      requireRevision(body,task);
      if (!ownVote && delegation === null) throw work.invalid('代办表态须带页面所见的授权编号','expected_delegation_id');
      if (ownVote ? delegation !== null : delegation !== owner.delegationId) throw work.invalidState('需求部门负责人已变化，请重新核对代办对象');
      const changed = await q.run(`UPDATE sysbuild_task_confirm_votes SET status = ?, decided_by = ?, delegation_id = ?, decision_text = ?,
        decided_at = datetime('now','localtime') WHERE id = ? AND status = 'pending'`, [body.decision,identity.userId,owner.delegationId,text,vote.id]);
      const saved = await q.get('SELECT status,decided_by,delegation_id FROM sysbuild_task_confirm_votes WHERE id=?',[vote.id]);
      if (changed.changes !== 1 || saved.status !== body.decision || saved.decided_by !== identity.userId || saved.delegation_id !== owner.delegationId) throw work.invalidState('该部门已表态，请刷新');
      await work.emit(q,req.user,task.project_id,'work_task',task.id,'task_vote_decided',{
        round_id:id,party_id:partyId,decision:body.decision,text,by_proxy:!ownVote,responsible_user_id:owner.userId,delegation_id:owner.delegationId
      });
      let status = 'pending';
      if (body.decision === 'object') status = 'declined';
      else if (!await q.get("SELECT id FROM sysbuild_task_confirm_votes WHERE round_id=? AND status<>'agree' LIMIT 1",[id])) status = 'agreed';
      if (status !== 'pending') {
        await rounds.finish(q,round,status,status === 'agreed' ? '各部门已同意' : '需求部门不同意');
        await work.emit(q,req.user,task.project_id,'work_task',task.id,'task_round_concluded',{round_id:id,status});
      }
      const stored = await saveDecision(q,task,status,identity.userId);
      if (stored.close_kind === 'scope_removed') await work.emit(q,req.user,task.project_id,'work_task',task.id,'task_closed',{round_id:id,close_kind:stored.close_kind,result_text:stored.result_text});
      return {task:await taskDetail(q,context,stored)};
    });
    res.json(result);
  }));
  router.post('/sysbuild/task-confirm-rounds/:id/restart',parseJson,handle(async(req,res)=>{
    const id = readId(req.params.id,'id','确认轮次');
    work.onlyFields(req.body,['expected_rev']);
    const result = await db.withWriteTxn(async q => {
      const { task, context, round } = await contextFor(q,id,req.user);
      rules.assertOp('task_confirm_restart',context.identity,context.identity.project,{roundStatus:round.status});
      requireRevision(req.body,task);
      const replacement = await rounds.sync(q,req.user,task,true);
      if (!replacement) throw work.invalidState('该任务已无须确认，请刷新');
      const stored = await saveDecision(q,task,replacement.status,context.identity.userId);
      return { task:await taskDetail(q,context,stored) };
    });
    res.json(result);
  }));
}

module.exports = { registerTaskConfirm };

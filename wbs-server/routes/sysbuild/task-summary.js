'use strict';

const rules = require('./rules');
const { holdersOf } = require('./task-actors');
const { ENUMS } = require('./schema');
const { makeError } = require('./db');
const removals = require('./removals');
const { needsWorkHours, projectLedger } = require('./task-facts');
const { readId } = require('./membership-people');

function registerTaskSummary({router, handle, db, projectContext, loadIntentSummaries, summarizeIntents}) {
  router.get('/sysbuild/projects/:id/task-summary',handle(async (req,res)=>{
    const pid = readId(req.params.id,'id','项目');
    const summary = await db.withRead(async q=>{
      const {identity} = await projectContext(q,pid,req.user);
      const full = rules.canActAsPm(identity) || (identity.isMember && !identity.isReadonly);
      if (!full && !identity.delegateOfParties.length && !identity.ownerOfParties.length) throw makeError(403,'SYSBUILD_FORBIDDEN','没有权限查看任务汇总');
      const tasks = await q.all(`SELECT id,title,node_id,rev,disposition,close_kind,handle_status,kind,scope_impact,work_hours
        FROM sysbuild_tasks t WHERE project_id=?${removals.notRemovedSql('t','work_task')} ORDER BY id`, [pid]);
      const pending = await q.all(`SELECT r.id,r.task_id,r.mode,t.title,t.node_id FROM sysbuild_task_confirm_rounds r
        JOIN sysbuild_tasks t ON t.id=r.task_id AND t.project_id=r.project_id
        WHERE r.project_id=? AND r.status='pending'${removals.notRemovedSql('t','work_task')} ORDER BY r.id`,[pid]);
      const ledger = await projectLedger(q,pid);
      const increased = ledger.scope.filter(row=>row.scope_impact === 'increase');
      const noDelay = increased.filter(row=>!row.delay_days);
      const active = tasks.filter(t=>t.close_kind !== 'withdrawn');
      const changes = await q.all(`SELECT n.id AS node_id,s.created_at,e.id AS event_id FROM sysbuild_nodes n
        JOIN sysbuild_node_schedule_records s ON s.node_id=n.id AND s.kind='plan_change'
        LEFT JOIN sysbuild_events e ON e.project_id=n.project_id AND e.object_type='node' AND e.object_id=n.id
          AND e.event_type='node_rescheduled' AND json_extract(e.payload_json,'$.record_id')=s.id
        WHERE n.project_id=?`,[pid]);
      const conclusions = await q.all("SELECT id,json_extract(payload_json,'$.round_id') AS round_id FROM sysbuild_events WHERE project_id=? AND event_type='task_round_concluded'",[pid]);
      const conclusionId = Object.fromEntries(conclusions.map(c=>[c.round_id,c.id]));
      const notRescheduled = ledger.approved_delays.filter(t=>!changes.some(c=>c.node_id === t.delay_node_id &&
        (c.created_at > t.confirmed_at || (c.created_at === t.confirmed_at && c.event_id > conclusionId[t.round_id]))));
      const byStatus = Object.fromEntries(ENUMS.taskHandleStatus.map(status=>[status,0]));
      for (const task of tasks) byStatus[task.handle_status] += 1;
      const counts = {
        by_status:byStatus, pm_pending_and_review:byStatus.pm_pending+byStatus.pm_review,
        pending_confirmation:byStatus.confirming,
        increase:increased.length, decrease:ledger.scope.length-increased.length,
        missing_work_hours:active.filter(needsWorkHours).length, increase_without_delay:noDelay.length,
        confirmed_delay_not_rescheduled:notRescheduled.length, before_baseline:ledger.before_baseline.length,
      };
      if (!full) return { project_id:pid, counts, counts_only:true };
      for (const round of pending) {
        const task = await q.get(`SELECT t.*,p.name AS demand_party_name FROM sysbuild_tasks t
          LEFT JOIN sysbuild_parties p ON p.id=t.demand_party_id WHERE t.id=?`,[round.task_id]);
        const { holders } = await holdersOf(q,task,identity.project);
        round.departments = holders.map(h=>({ party_id:h.party_id,party_name:h.party_name,status:'pending',responsible_user_id:h.user_id }));
        for (const party of round.departments) {
          const sends = party.responsible_user_id ? await loadIntentSummaries(q,pid,'task_confirm_request','task_confirm_round',round.id,party.responsible_user_id) : {};
          party.notify_summary = sends[round.id] || summarizeIntents([]);
        }
      }
      const distribution = field => {
        const result = Object.create(null);
        for (const task of active) {
          const key = task[field] ?? 'unclassified';
          result[key] = (result[key] || 0) + 1;
        }
        return result;
      };
      return { project_id:pid, counts, counts_only:false, ...ledger, pending_rounds:pending,
        by_kind:distribution('kind'), by_node:distribution('node_id'), increase_without_delay_hours:noDelay.reduce((sum,t)=>sum+(t.work_hours??0),0) };
    });
    res.json(summary);
  }));
}

module.exports = { registerTaskSummary };

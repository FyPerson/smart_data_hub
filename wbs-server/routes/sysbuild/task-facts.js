'use strict';

const removals = require('./removals');

function basisOf(task, byId) {
  if (!['todo','rework','in_review','done'].includes(task.handle_status) &&
      !(task.handle_status === 'closed' && task.close_kind === 'scope_removed')) return null;
  const round = byId[task.basis_round_id];
  if (!round || round.task_id !== task.id) return null;
  if (round.mode === 'record' && round.status === 'recorded') return round;
  if (round.mode === 'confirm' && round.status === 'agreed') return round;
  if (round.mode === 'arbitration' && round.status === 'decided' && ['pm','dev'].includes(round.arbitration_choice)) return round;
  return null;
}

function ledgerEntry(task, byId) {
  const basis = basisOf(task,byId);
  if (!basis) return null;
  const change = basis.scope_impact !== 'in_scope';
  return {
    task_id:task.id, title:task.title, node_id:task.node_id, kind:basis.kind, scope_impact:basis.scope_impact,
    work_hours:task.work_hours, delay_node_id:basis.delay_node_id, delay_days:basis.delay_days,
    round_id:basis.id, confirmed_at:basis.closed_at,
    approved:change && basis.scope_version_id != null,
    registered:change && basis.scope_version_id == null,
    delayed:basis.mode !== 'record' && basis.delay_days > 0,
  };
}

function ledgerOf(tasks, rounds) {
  const byId = Object.fromEntries(rounds.map(r=>[r.id,r]));
  const scope = [], before = [], approvedDelays = [];
  const delays = Object.create(null);
  let addedHours = 0;
  for (const task of tasks) {
    const entry = ledgerEntry(task,byId);
    if (!entry) continue;
    const { approved, registered, delayed, ...row } = entry;
    if (registered) before.push(row);
    if (approved) {
      scope.push(row);
      if (row.scope_impact === 'increase') addedHours += task.work_hours ?? 0;
    }
    if (delayed) {
      approvedDelays.push(row);
      delays[row.delay_node_id] = (delays[row.delay_node_id] || 0) + row.delay_days;
    }
  }
  return { scope, before_baseline:before, approved_delays:approvedDelays, added_hours:addedHours,
    delays_by_node:Object.entries(delays).map(([id,days])=>({node_id:Number(id),days})) };
}

async function projectLedger(q, projectId) {
  const tasks = await q.all(`SELECT t.* FROM sysbuild_tasks t WHERE t.project_id=? AND t.basis_round_id IS NOT NULL
    ${removals.notRemovedSql('t','work_task')} ORDER BY t.id`,[projectId]);
  const rounds = await q.all(`SELECT r.* FROM sysbuild_task_confirm_rounds r
    JOIN sysbuild_tasks t ON t.basis_round_id=r.id AND t.project_id=r.project_id AND t.id=r.task_id
    WHERE r.project_id=?`,[projectId]);
  return ledgerOf(tasks,rounds);
}

async function taskRemovalBlocker(q, task) {
  if (task.handle_status === 'confirming') return '任务正在等待需求部门确认，不能移除';
  if (task.basis_round_id == null) return null;
  const basis = await q.get('SELECT * FROM sysbuild_task_confirm_rounds WHERE id=? AND project_id=? AND task_id=?',
    [task.basis_round_id,task.project_id,task.id]);
  const entry = ledgerEntry(task,{ [task.basis_round_id]:basis });
  return entry?.approved ? '任务已计入范围调整记录，不能移除' : null;
}

function needsWorkHours(task) {
  return task.scope_impact === 'increase' && ['todo','rework'].includes(task.handle_status) && task.work_hours === null;
}

// 阶段、批量收口、结项共用同一份未完成任务事实。
function openTasksOf(q, projectId, nodeId = null) {
  return q.all(
    `SELECT t.id,t.title,t.node_id,t.handle_status,'unfinished' AS kind
       FROM sysbuild_tasks t WHERE t.project_id=? AND (? IS NULL OR t.node_id=?)
        AND t.handle_status NOT IN ('done','closed')${removals.notRemovedSql('t','work_task')} ORDER BY t.id`,
    [projectId,nodeId,nodeId]
  );
}

async function unfinishedStageTask(q, projectId, nodeId) {
  const tasks = await openTasksOf(q,projectId,nodeId);
  return tasks[0] || null;
}

module.exports = { needsWorkHours, openTasksOf, unfinishedStageTask, basisOf, ledgerEntry, ledgerOf, projectLedger, taskRemovalBlocker };

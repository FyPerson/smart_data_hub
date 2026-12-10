'use strict';

const removals = require('./removals');

function sameSnapshot(task, round) {
  return !!round && task.scope_impact === round.scope_impact && task.delay_node_id === round.delay_node_id && task.delay_days === round.delay_days;
}

function ledgerEntry(task, last) {
  if (task.disposition !== 'now' || task.close_kind === 'withdrawn') return null;
  const matches = sameSnapshot(task,last);
  const approved = matches && last.status === 'agreed';
  if (matches && last.status === 'recorded') return { scope:null, delay:0, beforeBaseline:true };
  const delay = approved ? task.delay_days || 0 : 0;
  if (task.scope_impact === 'increase' && (!task.delay_days || approved)) return { scope:'increase', delay, beforeBaseline:false };
  if (task.scope_impact === 'decrease' && task.close_kind === 'scope_removed' && approved) return { scope:'decrease', delay:0, beforeBaseline:false };
  return delay ? { scope:null, delay, beforeBaseline:false } : null;
}

function ledgerOf(tasks, rounds) {
  const lastByTask = Object.create(null);
  for (const r of rounds) {
    if (!['agreed', 'declined', 'recorded'].includes(r.status)) continue;
    const prev = lastByTask[r.task_id];
    if (!prev || prev.round_no < r.round_no) lastByTask[r.task_id] = r;
  }
  const scope = [], before = [], approvedDelays = [], delays = Object.create(null);
  let addedHours = 0;
  for (const t of tasks) {
    const r = lastByTask[t.id];
    const entry = ledgerEntry(t, r);
    if (!entry) continue;
    const row = { task_id:t.id, title:t.title, node_id:t.node_id, scope_impact:t.scope_impact,
      work_hours:t.work_hours, delay_node_id:t.delay_node_id, delay_days:t.delay_days, round_id:r?.id ?? null, confirmed_at:r?.closed_at ?? null };
    if (entry.beforeBaseline) before.push(row);
    if (entry.scope) scope.push(row);
    if (entry.scope === 'increase') addedHours += t.work_hours ?? 0;
    if (entry.delay) {
      approvedDelays.push(row);
      delays[t.delay_node_id] = (delays[t.delay_node_id] || 0) + entry.delay;
    }
  }
  return { scope, before_baseline:before, approved_delays:approvedDelays, added_hours:addedHours,
    delays_by_node:Object.entries(delays).map(([id,days]) => ({node_id:Number(id),days})) };
}

async function projectLedger(q, projectId) {
  const rows = await q.all(
    `SELECT t.*, r.id AS last_round_id, r.round_no AS last_round_no, r.status AS last_status, r.scope_impact AS last_scope,
       r.delay_node_id AS last_node, r.delay_days AS last_days, r.closed_at AS last_closed_at
       FROM sysbuild_tasks t LEFT JOIN sysbuild_task_confirm_rounds r ON r.id=(
         SELECT id FROM sysbuild_task_confirm_rounds WHERE task_id=t.id AND project_id=t.project_id AND status IN ('agreed','declined','recorded')
         ORDER BY round_no DESC LIMIT 1
       ) WHERE t.project_id=?${removals.notRemovedSql('t','work_task')} ORDER BY t.id`, [projectId]
  );
  const rounds = rows.filter(t=>t.last_status).map(t=>({
    id:t.last_round_id, task_id:t.id, round_no:t.last_round_no, status:t.last_status, scope_impact:t.last_scope,
    delay_node_id:t.last_node, delay_days:t.last_days, closed_at:t.last_closed_at,
  }));
  return ledgerOf(rows,rounds);
}

async function taskRemovalBlocker(q, task) {
  const pending = await q.get("SELECT id FROM sysbuild_task_confirm_rounds WHERE task_id=? AND project_id=? AND status='pending'",[task.id,task.project_id]);
  if (pending) return '任务正在等待需求部门确认，不能移除';
  const last = await q.get("SELECT * FROM sysbuild_task_confirm_rounds WHERE task_id=? AND project_id=? AND status IN ('agreed','declined','recorded') ORDER BY round_no DESC LIMIT 1",[task.id,task.project_id]);
  return ledgerEntry(task,last)?.scope ? '任务已计入范围调整记录，不能移除' : null;
}

function needsWorkHours(task) {
  return task.scope_impact === 'increase' && task.disposition === 'now' && task.work_hours === null &&
    !(task.handle_status === 'closed' && task.close_kind === 'withdrawn');
}

function closingReasons(task) {
  if (task.handle_status === 'closed' && task.close_kind === 'withdrawn') return [];
  const reasons = [];
  if (!task.disposition) reasons.push('unclassified');
  if (task.awaiting_vote) reasons.push('pending_confirm');
  if (task.disposition === 'now' && task.scope_impact !== 'decrease' && !['done', 'closed'].includes(task.handle_status)) reasons.push('unfinished');
  if (needsWorkHours(task)) reasons.push('hours_missing');
  return reasons;
}

function unfinishedStageTask(q, projectId, nodeId) {
  return q.get(
    `SELECT t.id FROM sysbuild_tasks t WHERE t.project_id = ? AND t.node_id = ?
        AND t.handle_status IN ('unassigned','todo','returned','in_review','rework')
        AND (t.disposition IS NULL OR t.disposition = 'now')${removals.notRemovedSql('t','work_task')} LIMIT 1`,
    [projectId, nodeId]
  );
}

module.exports = { needsWorkHours, closingReasons, unfinishedStageTask, sameSnapshot, ledgerEntry, ledgerOf, projectLedger, taskRemovalBlocker };

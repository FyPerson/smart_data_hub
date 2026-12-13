'use strict';

const { ENUMS } = require('./schema');
const work = require('./work-core');
const actors = require('./task-actors');
const rounds = require('./task-rounds');
const removals = require('./removals');
const { effectiveOverallVersionId } = require('./packages');

function requireRevision(body, task) {
  if (!Number.isSafeInteger(body?.expected_rev) || body.expected_rev < 1) {
    throw work.invalid('须带上页面所见的任务版本', 'expected_rev');
  }
  if (body.expected_rev !== task.rev) throw work.invalidState('任务已变化，请刷新后再操作', 'expected_rev');
}

function planOf(value) {
  return {
    kind: value.kind, scope_impact: value.scope_impact,
    delay_node_id: value.delay_node_id ?? null, delay_days: value.delay_days ?? null,
  };
}

async function assertPlan(q, projectId, input) {
  const plan = planOf(input);
  if (!ENUMS.taskKind.includes(plan.kind)) throw work.invalidState('请选择任务类型', 'kind');
  if (!ENUMS.taskScopeImpact.includes(plan.scope_impact)) throw work.invalidState('请选择范围影响', 'scope_impact');
  if (plan.delay_days === null && plan.delay_node_id === null) return plan;
  if (plan.scope_impact === 'decrease') throw work.invalidState('范围缩减不能同时顺延');
  if (!Number.isSafeInteger(plan.delay_days) || plan.delay_days < 1 || plan.delay_days > 3650) {
    throw work.invalidState('顺延天数须为 1 至 3650 的整数', 'delay_days');
  }
  if (!Number.isSafeInteger(plan.delay_node_id) || !await q.get(
    'SELECT id FROM sysbuild_nodes WHERE id=? AND project_id=?', [plan.delay_node_id, projectId]
  )) throw work.invalidState('请选择本项目的顺延阶段', 'delay_node_id');
  return plan;
}

function withPlan(task, plan) {
  const next = { ...task, ...planOf(plan) };
  if (next.scope_impact === 'decrease') Object.assign(next, { route: null, assignee_user_id: null, delay_node_id: null, delay_days: null });
  return next;
}

async function demandOf(q, task, input, required) {
  const id = input.demand_party_id ?? task.demand_party_id;
  const parties = await actors.demandPartiesOf(q, task.project_id);
  if (id != null && !parties.some(p => p.id === id)) throw work.invalidState('请选择本项目的有效需求部门', 'demand_party_id');
  if (required && parties.length && !id) throw work.invalidState('请补选归属需求部门', 'demand_party_id');
  return id ?? null;
}

function fixed(handle_status, close_kind = null, round_mode = null) {
  return { landing: 'fixed', handle_status, close_kind, round_mode, roster: [], hint: '' };
}

async function finalDestination(q, task, project, options) {
  if (task.scope_impact === 'decrease') return fixed('closed', 'scope_removed');
  if (await actors.canHandle(q, task, project, options)) return fixed('todo');
  const name = await q.get('SELECT COALESCE(display_name,username) AS name FROM users WHERE id=?', [task.assignee_user_id]);
  return { ...fixed('pm_pending'), hint: (name?.name || '当前开发人员') + ' 已不能办理，请重新选择' };
}

// 预览和写入都用此判定。拍板按作出决定当天的生效版本重算。
async function decideLanding(q, task, project, options, arbitration = false) {
  const scopeId = await effectiveOverallVersionId(q, project.id);
  const changesScope = task.scope_impact !== 'in_scope';
  if (!(changesScope && scopeId) && !task.delay_days) {
    const destination = await finalDestination(q, task, project, options);
    return { ...destination, landing: changesScope ? 'record' : 'direct', round_mode: changesScope ? 'record' : null };
  }
  const parties = await actors.demandPartiesOf(q, project.id);
  if (!parties.length) throw work.invalidState('本项目还没有需求方，请先到成员与授权添加');
  const demand = parties.find(p => p.id === task.demand_party_id);
  if (!demand) throw work.invalidState('请补选有效的归属需求部门');
  const roster = scopeId ? await work.originalDemandRoster(q, project.id, scopeId) : [{ party_id: demand.id, name: demand.name }];
  if (!roster.length) throw work.invalidState('无法核对原范围的需求部门，请核对范围确认名单');
  if (arbitration && roster.length === 1 && roster[0].party_id === demand.id) {
    const destination = await finalDestination(q, task, project, options);
    return { ...destination, landing: 'arbitration_approved', round_mode: 'arbitration', scope_version_id: scopeId, roster };
  }
  return { ...fixed('confirming', null, 'confirm'), landing: 'confirm', scope_version_id: scopeId, roster };
}

async function finalize(q, task, basisRoundId, project, options) {
  const destination = await finalDestination(q, task, project, options);
  return { ...task, ...destination, basis_round_id: basisRoundId };
}

async function land(q, user, task, project, options, arbitration = null) {
  const result = await decideLanding(q, task, project, options, !!arbitration);
  if (arbitration) {
    await rounds.decideArbitration(q, user, task, arbitration, result);
    if (result.landing === 'arbitration_approved') {
      await rounds.conclude(q, user, task, arbitration.id, 'decided');
      return finalize(q, task, arbitration.id, project, options);
    }
  }
  if (result.landing === 'confirm') {
    await rounds.open(q, user, task, result);
    return { ...task, handle_status: 'confirming', basis_round_id: null };
  }
  const basis = result.landing === 'record' ? await rounds.open(q, user, task, result) : null;
  return finalize(q, task, basis, project, options);
}

async function applyTransition(q, user, task, patch, event, details = {}) {
  const next = { ...task, ...patch };
  const status = next.handle_status;
  const changed = status !== task.handle_status;
  const ended = status === 'done' || status === 'closed';
  if (status === 'pm_pending') {
    next.prior_assignee_user_id = next.assignee_user_id ?? task.assignee_user_id ?? task.prior_assignee_user_id;
    Object.assign(next, { assignee_user_id: null, basis_round_id: null, work_hours: null, actual_delay_days: null,
      close_kind: null, result_text: null, resolved_at: null, resolved_by: null });
  }
  if (changed && status === 'closed') {
    Object.assign(next, { assignee_user_id: null, work_hours: null, actual_delay_days: null });
    if (next.close_kind !== 'scope_removed') {
      Object.assign(next, { route: null, delay_node_id: null, delay_days: null, basis_round_id: null });
    }
  }
  if (changed && ended) next.resolved_by = Number(user.id);
  const update = await q.run(
    `UPDATE sysbuild_tasks SET title=?,body=?,created_by=?,planned_on=?,handle_status=?,demand_party_id=?,route=?,
       assignee_user_id=?,prior_assignee_user_id=?,disposition=?,disposition_text=?,classified_by=?,classified_at=?,
       kind=?,scope_impact=?,delay_node_id=?,delay_days=?,basis_round_id=?,work_hours=?,actual_delay_days=?,
       close_kind=?,result_text=?,resolved_by=?,resolved_at=CASE WHEN ? THEN datetime('now','localtime') ELSE ? END,
       status_since=CASE WHEN ? THEN datetime('now','localtime') ELSE status_since END,
       rev=rev+1,updated_at=datetime('now','localtime') WHERE id=? AND rev=? AND handle_status=?`,
    [next.title, next.body, next.created_by, next.planned_on, status, next.demand_party_id, next.route, next.assignee_user_id,
      next.prior_assignee_user_id, next.disposition, next.disposition_text, next.classified_by, next.classified_at,
      next.kind, next.scope_impact, next.delay_node_id, next.delay_days, next.basis_round_id, next.work_hours,
      next.actual_delay_days, next.close_kind, next.result_text, next.resolved_by, changed && ended ? 1 : 0,
      next.resolved_at, changed ? 1 : 0, task.id, task.rev, task.handle_status]
  );
  const stored = await q.get('SELECT * FROM sysbuild_tasks WHERE id=?', [task.id]);
  if (update.changes !== 1 || stored?.rev !== task.rev + 1 || stored.handle_status !== status) {
    throw work.invalidState('任务已变化，请刷新后再操作', 'expected_rev');
  }
  const payload = { ...details, from: task.handle_status, to: stored.handle_status, rev: stored.rev };
  if (next.hint) payload.hint = next.hint;
  const receipt = await work.emit(q, user, task.project_id, 'work_task', task.id, event, payload);
  if (changed && status === 'closed' && next.close_kind !== 'withdrawn') {
    await work.emit(q, user, task.project_id, 'work_task', task.id, 'task_closed',
      { close_kind: stored.close_kind, result_text: stored.result_text, round_id: stored.basis_round_id });
  }
  return { stored, eventId: receipt.lastID };
}

async function onScopeChanged(q, user, projectId) {
  const tasks = await q.all(`SELECT t.*,r.id AS round_id FROM sysbuild_tasks t
    JOIN sysbuild_task_confirm_rounds r ON r.task_id=t.id AND r.project_id=t.project_id
    WHERE t.project_id=? AND t.handle_status='confirming' AND r.mode='confirm' AND r.status='pending'
    ${removals.notRemovedSql('t','work_task')}`, [projectId]);
  for (const task of tasks) {
    await rounds.finish(q, { id: task.round_id }, 'voided', '生效范围已变化');
    await applyTransition(q, user, task, { handle_status:'pm_pending', hint:'生效范围已变化，请重新处理' },
      'task_round_voided', { transition:'T23', round_id:task.round_id, reason:'scope_changed' });
  }
}

async function onPmChanged(q, user, projectId) {
  const tasks = await q.all(`SELECT t.* FROM sysbuild_tasks t WHERE t.project_id=? AND t.route='pm'
    AND t.handle_status IN ('todo','rework')${removals.notRemovedSql('t','work_task')}`, [projectId]);
  for (const task of tasks) {
    await applyTransition(q, user, task, { handle_status:'pm_pending' }, 'work_task_recalled',
      { transition:'T35', reason:'pm_changed' });
  }
}

module.exports = { requireRevision, planOf, assertPlan, withPlan, demandOf, fixed, decideLanding,
  finalDestination, finalize, land, applyTransition, onScopeChanged, onPmChanged };

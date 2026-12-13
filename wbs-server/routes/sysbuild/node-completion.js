'use strict';

const { makeError } = require('./db');
const { writeEvent } = require('./events');
const { ACTIVE_BATCH_STATUSES } = require('./templates');
const stageCards = require('./stage-cards');
const { openTasksOf } = require('./task-facts');
const ineligibleSelection = () => Object.assign(makeError(409, 'SYSBUILD_STATE', '有阶段已不能一并完成，请刷新后重新选择'), { field: 'complete_node_ids' });

function readCompletionIds(value) {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.some((id) => !Number.isSafeInteger(id) || id <= 0)
    || new Set(value).size !== value.length) {
    throw Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', '请选择有效且不重复的阶段'), { field: 'complete_node_ids' });
  }
  return value;
}

// FB-2z-s4a（349 H1）：「一并完成」的阶段也要绑定页面所见——请求带 expected_stage_events: { <阶段编号>: <打开表单时所见的该阶段最近一次收口 / 重开事件编号，没有过为 null> }。
//   字段可省略（不带不核，与主对象的 expected_golive_event_id / expected_node_event_id 同口径）；带了就要覆盖本次勾选的每一个阶段、不得多带别的阶段（否则 400），
//   并在写事务内、任何收口写入之前逐项比对，任一不符整笔 409。
function readExpectedStageEvents(value, ids) {
  if (value === undefined) return undefined;
  const bad = (message) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), { field: 'expected_stage_events' });
  if (value === null || typeof value !== 'object' || Array.isArray(value)) throw bad('expected_stage_events 须是以阶段编号为键的对象');
  const out = {};
  for (const key of Object.keys(value)) {
    if (!/^[1-9][0-9]*$/.test(key) || !Number.isSafeInteger(Number(key))) throw bad('expected_stage_events 的键须是阶段编号');
    const id = Number(key);
    if (!ids.includes(id)) throw bad('expected_stage_events 只能包含本次勾选的阶段');
    const raw = value[key];
    if (raw !== null && (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0)) throw bad('页面所见的阶段收口事件编号不合法');
    out[id] = raw;
  }
  if (ids.some((id) => !Object.hasOwn(out, id))) throw bad('expected_stage_events 须覆盖本次勾选的每个阶段');
  return out;
}
// 各阶段最近一次收口 / 重开事件编号（没有为 null）；口径与 plan.js 的 last_close_event_id（lastCloseEventsOf / lastNodeCloseEventId）同一个事件类型集合。
//   plan.js 以后给集合加成员（如恢复写入 node_cascade_reopened）只改这一处。
const CLOSE_EVENT_TYPES_SQL = "('node_closed', 'node_reopened')";
async function lastCloseEventIdsOf(q, projectId, nodeIds) {
  const out = {};
  for (const id of nodeIds) out[id] = null;
  if (!nodeIds.length) return out;
  const rows = await q.all(
    `SELECT object_id AS nid, MAX(id) AS id FROM sysbuild_events WHERE project_id = ? AND object_type = 'node' AND event_type IN ${CLOSE_EVENT_TYPES_SQL} AND object_id IN (${nodeIds.map(() => '?').join(', ')}) GROUP BY object_id`,
    [projectId, ...nodeIds]
  );
  for (const r of rows) out[r.nid] = Number(r.id);
  return out;
}

// 上线只查本批，结项包括本项目的项目层与已上线批次；排除本阶段仍有未完成必做卡片的节点。
//   FB-1 B22（299 M3）：给了 day（收口日）时，实际开始晚于收口日的节点不进候选——读接口列出的候选与 completeSelected 的逐个校验（409 请先更正实际开始）同一个口径。
async function startDateOf(q, nodeId) {
  const start = await q.get(
    `SELECT actual_date FROM sysbuild_node_schedule_records WHERE node_id = ?
      AND (kind = 'actual_start' OR (kind = 'actual_correct' AND corrects_kind = 'actual_start'))
      ORDER BY id DESC LIMIT 1`,
    [nodeId]
  );
  return start ? start.actual_date : null;
}
async function completionCandidates(q, projectId, { batchId, excludeId, day } = {}) {
  const rows = await q.all(
    `SELECT n.id, n.name, n.status FROM sysbuild_nodes n
      LEFT JOIN sysbuild_batches b ON b.id = n.batch_id AND b.project_id = n.project_id
      WHERE n.project_id = ? AND n.status IN ('not_started', 'in_progress') AND n.is_golive_milestone = 0
        AND (n.batch_id IS NULL OR b.status IN (${ACTIVE_BATCH_STATUSES.map(() => '?').join(', ')}))
        AND (? IS NULL OR n.batch_id = ?) AND (? IS NULL OR n.id <> ?)
      ORDER BY n.batch_id IS NOT NULL, b.seq, n.sort_order, n.id`,
    [projectId, ...ACTIVE_BATCH_STATUSES, batchId ?? null, batchId ?? null, excludeId ?? null, excludeId ?? null]
  );
  if (!rows.length) return rows;
  const project = await q.get('SELECT id, build_type FROM sysbuild_projects WHERE id = ?', [projectId]);
  if (!project) return rows;
  const allCards = await stageCards.loadProjectCards(q, project);
  const incompleteNodeIds = new Set(allCards.filter((card) => card.required && !card.complete).map((card) => card.node_id));
  for (const task of await openTasksOf(q, projectId)) incompleteNodeIds.add(task.node_id);
  const out = [];
  for (const node of rows) {
    if (incompleteNodeIds.has(node.id)) continue;
    if (typeof day === 'string') {
      const started = await startDateOf(q, node.id);
      if (started !== null && started > day) continue;
    }
    out.push(node);
  }
  // FB-2z-s4a（349 H1）：每个候选带它最近一次收口 / 重开事件编号（没有为 null），表单按打开时所见带回 expected_stage_events
  const lastEvents = await lastCloseEventIdsOf(q, projectId, out.map((node) => node.id));
  return out.map((node) => Object.assign({}, node, { last_close_event_id: lastEvents[node.id] }));
}

async function completeSelected(q, { projectId, batchId, excludeId, ids, day, operatorId, operatorName, via, expectedStageEvents }) {
  if (ids.length === 0) return ids;
  const candidates = Object.fromEntries((await completionCandidates(q, projectId, { batchId, excludeId })).map((node) => [node.id, node]));
  if (ids.some((id) => !Object.hasOwn(candidates, id))) throw ineligibleSelection();
  // FB-2z-s4a（349 H1）：带了页面所见的各阶段事件编号就逐项比对（候选项的 last_close_event_id 取自同一事务内、与读接口同一个函数），任一不符整笔 409；放在任何收口写入之前。
  //   阶段在表单打开后被别人收口又重开、重开后仍符合候选条件时，没有这道比对会把这个合法的重开决定被旧表单覆盖（349 H1）。
  if (expectedStageEvents !== undefined && ids.some((id) => !Object.hasOwn(expectedStageEvents, id) || candidates[id].last_close_event_id !== expectedStageEvents[id])) {
    throw Object.assign(makeError(409, 'SYSBUILD_STATE', '有阶段的收口 / 重开记录已变化，请刷新后重新选择'), { field: 'expected_stage_events' });
  }
  for (const id of ids) {
    const startedOn = await startDateOf(q, id);
    if (startedOn !== null && startedOn > day) throw makeError(409, 'SYSBUILD_STATE', '实际开始晚于收口日期，请先更正实际开始');
    const done = await q.run(
      `UPDATE sysbuild_nodes SET status = 'closed', opened_at = COALESCE(opened_at, datetime('now','localtime')),
        closed_at = datetime('now','localtime'), updated_at = datetime('now','localtime')
        WHERE id = ? AND project_id = ? AND status = ?`,
      [id, projectId, candidates[id].status]
    );
    if (done.changes !== 1) throw makeError(409, 'SYSBUILD_STATE', '节点状态已变化，请刷新后重试');
    await q.run("INSERT INTO sysbuild_node_schedule_records (node_id, kind, actual_date, created_by) VALUES (?, 'actual_end', ?, ?)", [id, day, operatorId]);
    await writeEvent(q, { projectId, objectType: 'node', objectId: id, eventType: 'node_closed', payload: { actual_date: day, via }, operatorId, operatorName });
  }
  return ids;
}

module.exports = { readCompletionIds, readExpectedStageEvents, completionCandidates, completeSelected, ineligibleSelection, CLOSE_EVENT_TYPES_SQL };

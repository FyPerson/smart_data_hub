'use strict';
// 平台管理员移除 / 作废记录（用户 12-08 定）。模块不物理删除任何行：「删除」= 在被移除对象上记一条 record_removed 事件，
//   被移除的登记 / 任务 / 意见在所有读取处按「不存在」处理（列表不出、详情 404、不进待办与收口前置、不再外发）；
//   意见「作废」= 记一条 opinion_voided 事件：仍可在列表与详情看到（标已作废），不能再办理，不进任何待办与未结统计。
//   存在只增的事件表里（按 object_type, object_id 有索引），不另建表：加表会抬升结构版本，须同时登记维护迁移工具的新版本（12-08 评估后改用事件表）。
//   所有读取方都经本文件的片段，不各自拼 SQL，避免各处口径漂移。object_type 与事件表同名：entry / work_task / opinion。
//   同一对象至多一条 record_removed、一条 opinion_voided：写入前在同一写事务里查（本模块写事务串行）。
//   引用约定（codex 371 M-3，12-09 核过）：登记目前只在登记页、汇报、阶段补登读取，没有别处按编号实时读取，所以移除登记不设阻断；
//   意见的阻断见 record-admin.js opinionBlocker。以后新增「按编号实时读取登记 / 任务 / 意见」的地方，须同时决定：读取时过滤已移除，
//   还是在 record-admin.js 里加移除阻断。附件按附件编号仍可下载（已接受的边界）。

const TYPES = Object.freeze(['entry', 'work_task', 'opinion']);
const TABLE_OF = Object.freeze({ entry: 'sysbuild_entries', work_task: 'sysbuild_tasks', opinion: 'sysbuild_opinions' });
const REMOVED = 'record_removed';
const VOIDED = 'opinion_voided';

const checkAlias = (alias) => { if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('removals: 别名不合法 ' + alias); };
// SQL 片段：AND NOT EXISTS（该对象已移除）。alias = 被过滤表在查询里的别名（或表名）。只拼常量，不拼外部输入。
function notRemovedSql(alias, type) {
  if (!TYPES.includes(type)) throw new Error('removals: 未知对象类型 ' + type);
  checkAlias(alias);
  return ` AND NOT EXISTS (SELECT 1 FROM sysbuild_events rr_${type} WHERE rr_${type}.object_type = '${type}' AND rr_${type}.object_id = ${alias}.id AND rr_${type}.event_type = '${REMOVED}')`;
}
// 意见：既未移除也未作废（待办、未结统计、收口前置用）
function opinionLiveSql(alias) {
  checkAlias(alias);
  return ` AND NOT EXISTS (SELECT 1 FROM sysbuild_events rr_op WHERE rr_op.object_type = 'opinion' AND rr_op.object_id = ${alias}.id AND rr_op.event_type IN ('${REMOVED}', '${VOIDED}'))`;
}
// 意见行附带的作废列（作废事件编号，未作废为 NULL）：加载意见的查询都要带上（work.js opinionTarget 据此给 rules 的作废闸门；漏带 = 事实未知，闸门 fail-closed 拒绝）。
function opinionVoidColumn(alias) {
  checkAlias(alias);
  return `(SELECT MIN(rv.id) FROM sysbuild_events rv WHERE rv.object_type = 'opinion' AND rv.object_id = ${alias}.id AND rv.event_type = '${VOIDED}') AS void_event_id`;
}

async function eventOf(q, type, id, eventType) {
  return q.get('SELECT id, project_id, payload_json, operator_id, operator_name, created_at FROM sysbuild_events WHERE object_type = ? AND object_id = ? AND event_type = ? ORDER BY id LIMIT 1', [type, id, eventType]);
}
const isRemoved = async (q, type, id) => !!(await eventOf(q, type, id, REMOVED));
// 意见的作废记录：{ id, reason, at, by_name }；未作废为 null
async function voidOf(q, opinionId) {
  const ev = await eventOf(q, 'opinion', opinionId, VOIDED);
  if (!ev) return null;
  let payload = null;
  try { payload = JSON.parse(ev.payload_json); } catch (_) { payload = null; }
  return { id: ev.id, reason: payload && typeof payload.reason === 'string' ? payload.reason : null, at: ev.created_at, by_name: ev.operator_name };
}

module.exports = { TYPES, TABLE_OF, REMOVED, VOIDED, notRemovedSql, opinionLiveSql, opinionVoidColumn, isRemoved, voidOf };

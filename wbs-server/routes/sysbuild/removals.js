'use strict';

// 移除登记和任务后，所有业务读侧与门禁均使用同一事件过滤条件。
const TYPES = Object.freeze(['entry','work_task']);
const TABLE_OF = Object.freeze({entry:'sysbuild_entries',work_task:'sysbuild_tasks'});
const REMOVED = 'record_removed';

const checkAlias = (alias) => { if (!/^[a-z_][a-z0-9_]*$/i.test(alias)) throw new Error('removals: 别名不合法 ' + alias); };
// SQL 片段：AND NOT EXISTS（该对象已移除）。alias = 被过滤表在查询里的别名（或表名）。只拼常量，不拼外部输入。
function notRemovedSql(alias, type) {
  if (!TYPES.includes(type)) throw new Error('removals: 未知对象类型 ' + type);
  checkAlias(alias);
  return ` AND NOT EXISTS (SELECT 1 FROM sysbuild_events rr_${type} WHERE rr_${type}.object_type = '${type}' AND rr_${type}.object_id = ${alias}.id AND rr_${type}.event_type = '${REMOVED}')`;
}

module.exports = { TABLE_OF, REMOVED, notRemovedSql };

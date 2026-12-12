// routes/sys-iteration/overdue-hold.js — 待验证 / 待上线超期自动暂缓的共用片段
//   方案：docs/local/系统迭代/系统迭代_超期自动暂缓_方案_20261210_v1.5.md（§六、§七、§八、§九、§十四）
//   C1 放恢复来源判定要用的两段 SQL 条件；C2 加分类（进入时间、到期、例外），扫描、预查脚本、（C3）详情共用
//   同一份，不另写第二份。
'use strict';

// §7.1「改变了状态的流水」：前后状态都非空且不同，不限 event_type（改状态的流水不全是 status_change，
//   还有 submit / return / reopen / assign 等）。用途两处，同一份条件：
//   ① §7.1 进入当前状态的时间：符合本条件的 id 最大一条（C2 扫描与预查）；
//   ② §六第 2 点来源判定里的 B（最近一次状态变化），与本轮暂缓锚点 A 比对是否同一条。
//   空串与 NULL 同样算「空」：前置状态为空的流水（建单 created）不算状态变化。
const STATUS_CHANGE_EVENT_WHERE_SQL =
  "from_status IS NOT NULL AND from_status <> '' AND to_status IS NOT NULL AND to_status <> '' AND from_status <> to_status";

// §六第 2 点本轮暂缓锚点 A：本单 id 最大的一条暂缓流水。与恢复取暂缓前状态的原查询、#208 findHoldAnchorId
//   逐字同源（自动暂缓沿用 action_code='hold'，所以手动、自动两种暂缓都由这一条件找到）。
const HOLD_ANCHOR_EVENT_WHERE_SQL =
  "event_type = 'status_change' AND action_code = 'hold' AND to_status = '已暂缓'";

// 先行上线授权「残留」六列判据（SQL 形态）。定义从 index.js 原样移来（字符串逐字不变，C2 提交前用 node 与旧值比对过），
//   供扫描、预查脚本共用；原有长注释（五事件终结、与 isActiveFastReleaseAuth 同源等）仍留在 index.js 的引用处。
const FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL =
  'fast_release_auth_at IS NOT NULL AND fast_release_revoked_at IS NULL AND fast_release_consumed_at IS NULL ' +
  'AND released_at IS NULL AND online_source IS NULL AND (reopened_at IS NULL OR fast_release_auth_at >= reopened_at)';

// 先行上线授权「到期时刻」公式：授权日次日 08:00:00（右开：等于该时刻即失效）。#73 候选查询、「可消费」判据、
//   本功能例外 1 引用同一份（§7.3 第 1 点「到期公式提成共用的一段 SQL，两边引用同一份」）。
const FAST_RELEASE_AUTH_EXPIRES_AT_SQL = "datetime(fast_release_auth_at,'start of day','+1 day','+8 hours')";

// 有效在册开发状态（§7.3 例外 3、§六第 3 点）：合法 dev_status 取值去掉 excused。index.js 在加载时与
//   KNOWN_DEV_STATUSES 去 excused 逐项自检，不等就 throw（防漂移，fail-closed）。
const VALID_ROSTER_DEV_STATUSES = Object.freeze(['pending', 'code_submitted', 'no_code']);

// 到期口径：进入当天算第 0 天，第 8 天 08:00 起到期（V5，§7.2）。
const OVERDUE_DUE_MODIFIERS = "'start of day','+8 days','+8 hours'";

// 本功能管辖的两个状态（§七：待验证 / 待上线）。
const OVERDUE_STATUSES = Object.freeze(['待验证', '待上线']);

// 日期有效性统一判定（§7.3 末段）：字符串恰为 YYYY-MM-DD HH:MM:SS，且 SQLite 能把它解析成同一个值。进入时间与授权时间共用。
//   ⚠️ 比对用 datetime(x,'+0 seconds') 而不是 datetime(x)：无修饰符时 SQLite 原样回显合法形态的字符串
//   （datetime('2026-02-30 10:00:00') 仍是 '2026-02-30 10:00:00'），挡不住不存在的日历日；任何修饰符都会
//   让它先转儒略日再格式化（→ '2026-03-02 10:00:00'），与原值不等即判无效。24:00:00 同理判无效。
function validDatetimeCondSql(expr) {
  return `(typeof(${expr}) = 'text' AND ${expr} GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]:[0-9][0-9]' AND datetime(${expr},'+0 seconds') = ${expr})`;
}
function validDatetimeFlagSql(expr) {
  return `CASE WHEN ${validDatetimeCondSql(expr)} THEN 1 ELSE 0 END`;
}

// 快照时刻 / 日期字符串的 JS 侧同一判定（预查脚本的 --now、扫描时钟用）：格式 + 日历往返。
function isValidCivilDatetime(value) {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) return false;
  const ms = Date.parse(value.replace(' ', 'T') + 'Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 19).replace('T', ' ') === value;
}

// 分类查询（§7.4）：对状态为待验证 / 待上线的单一次查出分类所需的全部列，可选按单号过滤。
//   绑定参数：?1 = 快照时刻（到期判定、授权有效判定共用，所以整轮用同一个 now）；?2 = 单号（仅 byId 时出现）。
//   只依赖 sys_issues / sys_issue_timeline / sys_releases / sys_issue_dev_assignees 四张表，外层 FROM 只有 sys_issues 一张，
//   所以六列判据与到期公式里的裸列名不会与别的表撞名；进入时间的几列用相关子查询（走 idx_sys_timeline_issue），不 JOIN。
//   release_id 指向的批次不存在时 plan_release=0（按没挂批次处理，§7.3 末段）。
function buildOverdueClassifySql({ byId = false } = {}) {
  const rosterIn = VALID_ROSTER_DEV_STATUSES.map(s => `'${s}'`).join(', ');
  const statusIn = OVERDUE_STATUSES.map(s => `'${s}'`).join(', ');
  const entry = col => `(SELECT ${col} FROM sys_issue_timeline t WHERE t.issue_id = sys_issues.id AND ${STATUS_CHANGE_EVENT_WHERE_SQL} ORDER BY t.id DESC LIMIT 1)`;
  return `SELECT id, type, status, release_id,
    ${entry('t.id')} AS entry_event_id,
    ${entry('t.to_status')} AS entry_to_status,
    ${entry('t.created_at')} AS entry_created_at,
    ${entry(validDatetimeFlagSql('t.created_at'))} AS entry_created_at_valid,
    ${entry(`CASE WHEN ${validDatetimeCondSql('t.created_at')} THEN (CASE WHEN datetime(t.created_at,${OVERDUE_DUE_MODIFIERS}) IS NULL THEN NULL WHEN ?1 >= datetime(t.created_at,${OVERDUE_DUE_MODIFIERS}) THEN 1 ELSE 0 END) ELSE NULL END`)} AS entry_due,
    CASE WHEN (${FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL}) THEN 1 ELSE 0 END AS auth_active,
    ${validDatetimeFlagSql('fast_release_auth_at')} AS auth_time_valid,
    CASE WHEN ${validDatetimeCondSql('fast_release_auth_at')} THEN (CASE WHEN ${FAST_RELEASE_AUTH_EXPIRES_AT_SQL} IS NULL THEN NULL WHEN ?1 < ${FAST_RELEASE_AUTH_EXPIRES_AT_SQL} THEN 1 ELSE 0 END) ELSE NULL END AS auth_unexpired,
    CASE WHEN EXISTS(SELECT 1 FROM sys_releases r WHERE r.id = sys_issues.release_id AND r.status = '计划中') THEN 1 ELSE 0 END AS plan_release,
    (SELECT COUNT(*) FROM sys_issue_dev_assignees a WHERE a.issue_id = sys_issues.id AND a.removed_at IS NULL AND a.dev_status IN (${rosterIn})) AS valid_roster_count
  FROM sys_issues
  WHERE status IN (${statusIn})${byId ? ' AND id = ?2' : ''}
  ORDER BY id`;
}

// 分类函数（§7.4，六步顺序）：输入 buildOverdueClassifySql 的一行，返回四种结果之一——
//   { kind:'unlocatable', reason } / { kind:'not_due' } / { kind:'exception', exceptionKind } / { kind:'will_hold' }。
//   exceptionKind：fast_release（仅待验证）/ planned_release（仅待上线）/ no_valid_roster（两种状态都适用）。
function classifyOverdueRow(row) {
  if (!row || !OVERDUE_STATUSES.includes(row.status)) throw new Error('classifyOverdueRow：单据状态不在待验证 / 待上线范围');
  const verifying = row.status === '待验证';
  // ① 无法定位：进入时间定位不了（§7.1），或待验证且授权判据为真但授权时间格式异常。
  if (row.entry_event_id === null || row.entry_event_id === undefined) return { kind: 'unlocatable', reason: 'no_entry_event' };
  if (row.entry_to_status !== row.status) return { kind: 'unlocatable', reason: 'entry_status_mismatch' };
  if (Number(row.entry_created_at_valid) !== 1) return { kind: 'unlocatable', reason: 'entry_time_invalid' };
  // 进入时间格式合法但「第 8 天 08:00」算不出来（如 9999-12-31 00:00:00，SQLite 日期运算溢出得 NULL）：同样定位不了，不能当未到期静默跳过。
  if (row.entry_due === null || row.entry_due === undefined) return { kind: 'unlocatable', reason: 'entry_time_invalid' };
  // 授权时间格式异常，或格式合法但到期时刻算不出来（同上，NULL）：不能落成「已过期」后被暂缓。
  if (verifying && Number(row.auth_active) === 1 && (Number(row.auth_time_valid) !== 1 || row.auth_unexpired === null || row.auth_unexpired === undefined)) return { kind: 'unlocatable', reason: 'auth_time_invalid' };
  // ② 未到期（不汇报）。例：未到期但挂计划中批次，在这一步就是未到期，不算例外。
  if (Number(row.entry_due) !== 1) return { kind: 'not_due' };
  // ③ 例外 1：先行上线授权仍有效（仅待验证）。
  if (verifying && Number(row.auth_active) === 1 && Number(row.auth_unexpired) === 1) return { kind: 'exception', exceptionKind: 'fast_release' };
  // ④ 例外 2：挂在计划中批次（仅待上线）。
  if (!verifying && Number(row.plan_release) === 1) return { kind: 'exception', exceptionKind: 'planned_release' };
  // ⑤ 例外 3：无有效在册开发（四类单）。
  if (Number(row.valid_roster_count) === 0) return { kind: 'exception', exceptionKind: 'no_valid_roster' };
  // ⑥ 其余：会暂缓。
  return { kind: 'will_hold' };
}

const SUMMARY_KEYS = ['will_hold', 'exception_fast_release', 'exception_planned_release', 'exception_no_valid_roster', 'unlocatable'];
function itemKey(c) {
  if (c.kind === 'exception') return 'exception_' + c.exceptionKind;
  return c.kind;   // will_hold / unlocatable / not_due
}

// 汇总：三类计数（会暂缓 / 例外三分项与合计 / 无法定位）互斥，未到期只给总数、不进汇报三类（§7.4）。ids 升序。
function summarizeClassified(items) {
  const counts = { will_hold: 0, exception_fast_release: 0, exception_planned_release: 0, exception_no_valid_roster: 0, exception_total: 0, unlocatable: 0, not_due: 0 };
  const ids = { will_hold: [], exception_fast_release: [], exception_planned_release: [], exception_no_valid_roster: [], unlocatable: [] };
  for (const it of items) {
    const key = itemKey(it.result);
    counts[key]++;
    if (SUMMARY_KEYS.includes(key)) ids[key].push(it.id);
    if (it.result.kind === 'exception') counts.exception_total++;
  }
  return { total: items.length, counts, ids };
}

// 一次「查 + 分类 + 汇总」：扫描候选、锁内复核、预查脚本共用的入口。dbAll(sql, params) 返回行数组；now 是快照时刻。
//   issueId 给定时只分类这一张（锁内复核用）。
async function classifyOverdue(dbAll, now, { issueId } = {}) {
  if (!isValidCivilDatetime(now)) throw new Error('classifyOverdue：快照时刻须为 YYYY-MM-DD HH:MM:SS');
  const byId = issueId !== undefined && issueId !== null;
  const rows = await dbAll(buildOverdueClassifySql({ byId }), byId ? [now, issueId] : [now]);
  const items = rows.map(row => ({ id: row.id, type: row.type, status: row.status, row, result: classifyOverdueRow(row) }));
  return { now, items, ...summarizeClassified(items) };
}

// ── C3：列表与详情共用的暂缓展示列（方案 §十「列表 SQL 子查询与详情函数同口径，写读同源」；D-C3-2）──────────────
//   外层表是 sys_issues（引用 sys_issues.id / sys_issues.status）；只在单据当前为「已暂缓」时才查，其余单全为 NULL。
//   产出七列（辅助列，后处理函数 deriveHoldDisplay 读完即删，不下发前端）：
//     hold_anchor_id / hold_anchor_from / hold_anchor_operator / hold_anchor_at：本轮暂缓锚点 A（HOLD_ANCHOR_EVENT_WHERE_SQL，
//       id 最大的一条，与 index.js 恢复来源判定的锚点查询逐字同源）的 id、前置状态、操作人、写入时间；
//     hold_latest_change_id：最近一次状态变化 B（STATUS_CHANGE_EVENT_WHERE_SQL，id 最大的一条）的 id；
//     hold_note_last_id / hold_note_last_at（同一行，同一条件；有 id 但时间为 NULL / 空串时由 deriveHoldDisplay 判「无法计算」）：A 之后（id 大于锚点 id）、未作废的原备注（event_type='note' AND action_code='hold_note' AND ref_id IS NULL，
//       没有 hold_note_void 流水引用它）里 id 最大那一条的写入时间。按 id 取最近一条，不按 created_at 取最大；
//       编辑（hold_note_edit）不参与，所以编辑不改起点。判定与 index.js 的 isHoldNoteOrigin / holdNoteVoidedOriginIds 同口径。
//   不含任何占位符（?）：列表 SELECT 的占位符计数守卫不用为它调整。
const HOLD_ANCHOR_SUBQUERY_SQL = col =>
  `(SELECT ${col} FROM sys_issue_timeline a WHERE a.issue_id = sys_issues.id AND ${HOLD_ANCHOR_EVENT_WHERE_SQL} ORDER BY a.id DESC LIMIT 1)`;
// 本轮最近一条有效原备注的取值子查询（id 与 created_at 两列用同一条 WHERE / ORDER，取到的是同一行）。
const HOLD_NOTE_LAST_SUBQUERY_SQL = col =>
  `CASE WHEN sys_issues.status = '已暂缓' THEN (SELECT ${col} FROM sys_issue_timeline n WHERE n.issue_id = sys_issues.id`
    + ` AND n.event_type = 'note' AND n.action_code = 'hold_note' AND n.ref_id IS NULL`
    + ` AND n.id > ${HOLD_ANCHOR_SUBQUERY_SQL('a.id')}`
    + ` AND NOT EXISTS (SELECT 1 FROM sys_issue_timeline v WHERE v.issue_id = sys_issues.id AND v.event_type = 'note' AND v.action_code = 'hold_note_void' AND v.ref_id = n.id)`
    + ` ORDER BY n.id DESC LIMIT 1) END`;
const HOLD_DISPLAY_COLUMNS_SQL = [
  `CASE WHEN sys_issues.status = '已暂缓' THEN ${HOLD_ANCHOR_SUBQUERY_SQL('a.id')} END AS hold_anchor_id`,
  `CASE WHEN sys_issues.status = '已暂缓' THEN ${HOLD_ANCHOR_SUBQUERY_SQL('a.from_status')} END AS hold_anchor_from`,
  `CASE WHEN sys_issues.status = '已暂缓' THEN ${HOLD_ANCHOR_SUBQUERY_SQL('a.operator_id')} END AS hold_anchor_operator`,
  `CASE WHEN sys_issues.status = '已暂缓' THEN ${HOLD_ANCHOR_SUBQUERY_SQL('a.created_at')} END AS hold_anchor_at`,
  `CASE WHEN sys_issues.status = '已暂缓' THEN (SELECT l.id FROM sys_issue_timeline l WHERE l.issue_id = sys_issues.id AND ${STATUS_CHANGE_EVENT_WHERE_SQL} ORDER BY l.id DESC LIMIT 1) END AS hold_latest_change_id`,
  HOLD_NOTE_LAST_SUBQUERY_SQL('n.id') + ' AS hold_note_last_id',
  HOLD_NOTE_LAST_SUBQUERY_SQL('n.created_at') + ' AS hold_note_last_at',
].join(',\n                ');
const HOLD_DISPLAY_HELPER_COLUMNS = Object.freeze(['hold_anchor_id', 'hold_anchor_from', 'hold_anchor_operator', 'hold_anchor_at', 'hold_latest_change_id', 'hold_note_last_id', 'hold_note_last_at']);

module.exports = {
  HOLD_DISPLAY_COLUMNS_SQL, HOLD_DISPLAY_HELPER_COLUMNS,
  STATUS_CHANGE_EVENT_WHERE_SQL, HOLD_ANCHOR_EVENT_WHERE_SQL,
  FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL, FAST_RELEASE_AUTH_EXPIRES_AT_SQL, VALID_ROSTER_DEV_STATUSES,
  OVERDUE_STATUSES,
  validDatetimeCondSql, validDatetimeFlagSql, isValidCivilDatetime,
  buildOverdueClassifySql, classifyOverdueRow, summarizeClassified, classifyOverdue,
};

// routes/incident/schema.js — 故障记录模块的结构定义（DDL + 结构合约）
//   方案 SSOT = docs/local/故障记录/故障记录_方案_20261210_v3.0.md §七
//
// 约定（照 routes/sysbuild/schema.js 的 TABLES / INDEXES → SCHEMA_OBJECTS 写法）：
//   - 全是新表，CREATE TABLE IF NOT EXISTS；不开外键，父子关系由服务端在写事务内保证。
//   - 本数组同时是结构合约：连接层初始化时按对象名比对 sqlite_master 里的标准形 SQL，
//     同名但定义不同判未就绪。上线前改 DDL 要删测试库重建；上线后改结构要走迁移。
//   - 只留非空与取值范围约束（状态、登记方式、标记），其余规则由服务端校验。
'use strict';

const TS = "DATETIME NOT NULL DEFAULT (datetime('now','localtime'))";

// 枚举（服务端校验与 DDL 同源）
const STATUSES = Object.freeze(['handling', 'await_cause', 'await_confirm', 'archived', 'voided']);
const REGISTER_MODES = Object.freeze(['live', 'after']);

const inList = (col, values) => `CHECK (${col} IN (${values.map((v) => `'${v}'`).join(',')}))`;
const BOOL = (col) => `${col} INTEGER NOT NULL DEFAULT 0 CHECK (${col} IN (0,1))`;

const TABLES = [
  ['incidents', `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    register_mode TEXT NOT NULL ${inList('register_mode', REGISTER_MODES)},
    status TEXT NOT NULL ${inList('status', STATUSES)},
    phenomenon TEXT NOT NULL,
    occurred_at TEXT NOT NULL,
    recovered_at TEXT,
    affected_systems TEXT NOT NULL CHECK (json_valid(affected_systems)),
    affected_other_note TEXT,
    creator_id INTEGER NOT NULL,
    creator_name TEXT NOT NULL,
    handler_id INTEGER NOT NULL,
    handler_name TEXT NOT NULL,
    cause_category TEXT,
    cause_object TEXT,
    cause_note TEXT,
    cause_handling TEXT,
    cause_measures TEXT,
    ${BOOL('unconfirmed_by_handler')},
    created_at ${TS},
    updated_at ${TS}`],
  // 事件只追加；changes_json = [{field, old, new}]（供「查看改动」）
  ['incident_events', `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    operator_id INTEGER NOT NULL,
    operator_name TEXT NOT NULL,
    ${BOOL('by_super_admin')},
    on_behalf_of_id INTEGER,
    on_behalf_of_name TEXT,
    from_status TEXT,
    to_status TEXT,
    note TEXT,
    changes_json TEXT CHECK (changes_json IS NULL OR json_valid(changes_json)),
    created_at ${TS}`],
  // 附件挂 incident_id + event_id；移除 = 写 removed_at（下载返回 404）
  ['incident_attachments', `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id INTEGER NOT NULL,
    event_id INTEGER NOT NULL,
    file_name TEXT NOT NULL,
    original_name TEXT NOT NULL,
    file_size INTEGER,
    mime_type TEXT,
    uploaded_by INTEGER NOT NULL,
    uploaded_by_name TEXT NOT NULL,
    removed_at TEXT,
    created_at ${TS}`],
  // 通知状态：按（记录、收件人）一行保存最新状态，不改记录状态；每次手动发送另追加一条 action='notify' 时间线事件（2026-12-16 起，见 notify.js recordNotifyEvent）
  ['incident_notifications', `
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    incident_id INTEGER NOT NULL,
    recipient_id INTEGER NOT NULL,
    recipient_name TEXT NOT NULL,
    notify_status TEXT NOT NULL ${inList('notify_status', ['sent', 'failed'])},
    notified_at TEXT NOT NULL,
    message_key TEXT,
    read_at TEXT,
    last_error TEXT,
    sent_by INTEGER NOT NULL,
    updated_at ${TS}`],
];

const INDEXES = [
  ['idx_incidents_status', 'incidents(status)'],
  ['idx_incidents_handler', 'incidents(handler_id)'],
  ['idx_incidents_creator', 'incidents(creator_id)'],
  ['idx_incident_events_incident', 'incident_events(incident_id)'],
  ['idx_incident_attachments_incident', 'incident_attachments(incident_id)'],
  ['uq_incident_notifications_recipient', 'incident_notifications(incident_id, recipient_id)', true],
];

const tableSql = (name, body) => `CREATE TABLE IF NOT EXISTS ${name} (${body}\n  )`;
const indexSql = (name, target, unique) => `CREATE ${unique ? 'UNIQUE ' : ''}INDEX IF NOT EXISTS ${name} ON ${target}`;

const SCHEMA_OBJECTS = Object.freeze([
  ...TABLES.map(([name, body]) => Object.freeze({ type: 'table', name, sql: tableSql(name, body) })),
  ...INDEXES.map(([name, target, unique]) => Object.freeze({ type: 'index', name, sql: indexSql(name, target, !!unique) })),
]);

module.exports = { SCHEMA_OBJECTS, STATUSES, REGISTER_MODES };

// routes/incident/rules.js — 故障记录模块的常量、动作表、身份判定与入参校验（纯函数，不碰库连接）
//   方案 SSOT = docs/local/故障记录/故障记录_方案_20261210_v3.0.md §二（角色）、§三（流程）、§四（选项）
'use strict';

// ── 业务错误（带 status + code 的错误由连接层原样透传）────────────────────────────────────
function bizError(status, code, message) {
  const e = new Error(message);
  e.status = status;
  e.code = code;
  return e;
}
const invalid = (message) => bizError(400, 'INCIDENT_INVALID_INPUT', message);
const forbidden = (message) => bizError(403, 'INCIDENT_FORBIDDEN', message || '没有权限执行该操作');
const notFound = (message) => bizError(404, 'INCIDENT_NOT_FOUND', message || '故障记录不存在');
const stateChanged = () => bizError(409, 'INCIDENT_STATE_CHANGED', '状态已变化，请刷新');

// ── 选项（方案 §四）──────────────────────────────────────────────────────────────────────
const AFFECTED_SYSTEMS = Object.freeze(['BMS', 'HRD', '电子签', '客户报销平台', 'RPA程序', '小程序-智荟人力', '其他']);
const AFFECTED_OTHER = '其他';

const CAUSE_CATEGORIES = Object.freeze([
  { code: 'program_defect', label: '程序缺陷', needs_object: false, hint: '' },
  { code: 'config_change', label: '配置错误或变更引起', needs_object: false, hint: '' },
  { code: 'server_hardware', label: '服务器或硬件故障', needs_object: true, hint: '哪台服务器（名称或 IP），哪个部件或什么故障' },
  { code: 'resource_shortage', label: '资源不足', needs_object: true, hint: '哪台服务器，哪种资源（磁盘、内存、CPU、连接数），当时用量' },
  { code: 'network', label: '网络故障', needs_object: true, hint: '哪段网络（如机房到某系统），为什么断' },
  { code: 'external', label: '外部系统或第三方故障', needs_object: false, hint: '' },
  { code: 'human_error', label: '人为操作失误', needs_object: false, hint: '' },
  { code: 'data_issue', label: '数据问题', needs_object: false, hint: '' },
  { code: 'other', label: '其他', needs_object: true, hint: '原因类别说明' },
]);
const CAUSE_BY_CODE = Object.freeze(Object.fromEntries(CAUSE_CATEGORIES.map((c) => [c.code, c])));

const STATUS_LABELS = Object.freeze({
  handling: '处理中', await_cause: '待填原因', await_confirm: '待确认', archived: '已归档', voided: '已作废',
});
const REGISTER_MODE_LABELS = Object.freeze({ live: '事发', after: '事后' });

// 跟进人候选角色：启用 ∧ 管理员 / 发布者 / 开发者（user），不含查看者
const FOLLOWER_ROLES = Object.freeze(['admin', 'publisher', 'user']);
// 平台管理员 = 账号编号 1（同口径：routes/sysbuild/rules.js:41 SUPER_ADMIN_USER_IDS）
const SUPER_ADMIN_USER_IDS = Object.freeze([1]);

// 附件限制（方案 §六）
const UPLOAD_MAX_FILES = 5;
const UPLOAD_MAX_BYTES = 20 * 1024 * 1024;

// ── 动作表（方案 §三）：by = 谁能做；from = 允许的当前状态；to = 目标状态（null = 不变）─────
//   by: 'creator' 建单人 / 'handler' 跟进人 / 'either' 二者之一；平台管理员可做任意一步（authorize 里处理）
const ACTIVE = ['handling', 'await_cause', 'await_confirm'];
const ACTIONS = Object.freeze({
  reply: { by: 'either', from: ACTIVE, to: null, attach: true, label: '回复' },
  edit: { by: 'creator', from: ACTIVE, to: null, label: '编辑' },
  resolve: { by: 'creator', from: ['handling'], to: 'await_cause', label: '确认已解决' },
  recur: { by: 'creator', from: ['await_cause'], to: 'handling', label: '复发退回' },
  fill_cause: { by: 'handler', from: ['await_cause'], to: 'await_confirm', attach: true, label: '填原因' },
  reject_cause: { by: 'creator', from: ['await_confirm'], to: 'await_cause', label: '退回重填' },
  archive: { by: 'creator', from: ['await_confirm'], to: 'archived', label: '归档' },
  archive_proxy: { by: 'creator', from: ['handling', 'await_cause'], to: 'archived', label: '代为归档' },
  reopen: { by: 'creator', from: ['archived'], to: 'await_cause', label: '重新打开' },
  transfer: { by: 'handler', from: ['handling', 'await_cause'], to: null, label: '转交' },
  reassign: { by: 'creator', from: ['handling', 'await_cause'], to: null, label: '改派' },
  void: { by: 'creator', from: ['handling', 'await_cause', 'await_confirm', 'archived'], to: 'voided', label: '作废' },
});
const ATTACH_ACTIONS = new Set(Object.keys(ACTIONS).filter((k) => ACTIONS[k].attach));

// ── 身份（按用户表当前值，不用令牌里的角色）────────────────────────────────────────────────
// 读 users 行并折算；用户不存在或未启用返回 null
async function loadActor(q, userId) {
  const row = await q.get('SELECT id, username, display_name, role, status FROM users WHERE id = ?', [Number(userId)]);
  if (!row || row.status !== 'active') return null;
  return {
    id: row.id,
    name: row.display_name || row.username || `user#${row.id}`,
    role: row.role,
    canRegister: row.role === 'admin',
    isSuper: row.role === 'admin' && SUPER_ADMIN_USER_IDS.includes(row.id),
  };
}

// 该账号以什么资格做 by 一侧的动作：返回 null = 无权；否则 { bySuper, onBehalf }（onBehalf = 被代的人，可空）
function authorize(actor, inc, by) {
  if (!actor) return null;
  const isCreator = actor.id === inc.creator_id;
  const isHandler = actor.id === inc.handler_id;
  if (by === 'creator' && isCreator) return { bySuper: false, onBehalf: null };
  if (by === 'handler' && isHandler) return { bySuper: false, onBehalf: null };
  if (by === 'either' && (isCreator || isHandler)) return { bySuper: false, onBehalf: null };
  if (!actor.isSuper) return null;
  if (by === 'creator') return { bySuper: true, onBehalf: { id: inc.creator_id, name: inc.creator_name } };
  if (by === 'handler') return { bySuper: true, onBehalf: { id: inc.handler_id, name: inc.handler_name } };
  return { bySuper: true, onBehalf: null };
}

// 此刻该账号能做的动作代码（权限 ∧ 状态）
function availableActions(actor, inc) {
  return Object.keys(ACTIONS).filter((code) => ACTIONS[code].from.includes(inc.status) && authorize(actor, inc, ACTIONS[code].by));
}

// ── 入参校验 ─────────────────────────────────────────────────────────────────────────────
function parseId(v) {
  const s = String(v == null ? '' : v);
  if (!/^[1-9]\d{0,14}$/.test(s)) return null;
  return Number(s);
}

// 文本字段：trim；required 且空 → 400；超长 → 400；非字符串 → 400
function readText(body, field, label, { required = false, max = 2000 } = {}) {
  const raw = body[field];
  if (raw === undefined || raw === null || raw === '') {
    if (required) throw invalid(`${label}必填`);
    return null;
  }
  if (typeof raw !== 'string') throw invalid(`${label}格式不对`);
  const s = raw.trim();
  if (!s) {
    if (required) throw invalid(`${label}必填`);
    return null;
  }
  if (s.length > max) throw invalid(`${label}过长（上限 ${max} 字）`);
  return s;
}

const pad2 = (n) => String(n).padStart(2, '0');
function nowMinute(date) {
  const d = date || new Date();
  return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
// 'YYYY-MM-DD HH:mm'（也收 'T' 分隔）→ { text, date }；格式或日历不合法返回 null
function parseMinute(v) {
  if (typeof v !== 'string') return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2})$/.exec(v.trim());
  if (!m) return null;
  const [y, mo, d, h, mi] = m.slice(1).map(Number);
  const date = new Date(y, mo - 1, d, h, mi);
  if (date.getFullYear() !== y || date.getMonth() !== mo - 1 || date.getDate() !== d || date.getHours() !== h || date.getMinutes() !== mi) return null;
  return { text: `${m[1]}-${m[2]}-${m[3]} ${m[4]}:${m[5]}`, date };
}
// 发生 / 恢复时间：到分钟，不晚于当前
function readMinute(raw, label, now) {
  const p = parseMinute(raw);
  if (!p) throw invalid(`${label}格式不对，应为「年-月-日 时:分」`);
  if (p.text > nowMinute(now)) throw invalid(`${label}不能晚于当前时间`);
  return p.text;
}
function assertRecoveryOrder(occurredAt, recoveredAt) {
  if (recoveredAt < occurredAt) throw invalid('恢复时间不能早于发生时间');
}
// 时长（分钟）：发生到恢复；没有恢复时间返回 null
function durationMinutes(occurredAt, recoveredAt) {
  const a = parseMinute(occurredAt);
  const b = parseMinute(recoveredAt || '');
  if (!a || !b) return null;
  return Math.max(0, Math.round((b.date - a.date) / 60000));
}

// 受影响系统：数组、JSON 文本或单个值；去重后须都在选项内；选「其他」须写说明
function readAffectedSystems(body) {
  let v = body.affected_systems;
  if (typeof v === 'string') {
    const t = v.trim();
    if (t.startsWith('[')) {
      try { v = JSON.parse(t); } catch (_) { throw invalid('受影响系统格式不对'); }
    } else {
      v = t ? [t] : [];
    }
  }
  if (!Array.isArray(v) || v.length === 0) throw invalid('受影响系统必选');
  const list = Array.from(new Set(v.map((x) => (typeof x === 'string' ? x.trim() : x))));
  if (list.some((x) => !AFFECTED_SYSTEMS.includes(x))) throw invalid('受影响系统不在可选范围内');
  const otherNote = readText(body, 'affected_other_note', '受影响系统说明', { max: 200 });
  if (list.includes(AFFECTED_OTHER) && !otherNote) throw invalid('受影响系统选了「其他」，须填写说明');
  return { systems: list.filter((x) => AFFECTED_SYSTEMS.includes(x)), otherNote: list.includes(AFFECTED_OTHER) ? otherNote : null };
}

// 原因类别 + 具体对象（方案 §四）：三类加「其他」具体对象必填
function readCause(body) {
  const code = body.cause_category;
  const cat = typeof code === 'string' && Object.prototype.hasOwnProperty.call(CAUSE_BY_CODE, code) ? CAUSE_BY_CODE[code] : undefined;
  if (!cat) throw invalid('原因类别必选');
  const object = readText(body, 'cause_object', '具体对象', { required: cat.needs_object, max: 300 });
  return {
    cause_category: cat.code,
    cause_object: cat.needs_object ? object : null,
    cause_note: readText(body, 'cause_note', '原因说明', { required: true }),
    cause_handling: readText(body, 'cause_handling', '处理方式', { required: true }),
    cause_measures: readText(body, 'cause_measures', '应对措施'),
  };
}

// 前后值对比 → [{field, old, new}]，只收有变化的
function diffFields(oldRow, newVals, labels) {
  const out = [];
  for (const field of Object.keys(newVals)) {
    const a = oldRow[field] === undefined ? null : oldRow[field];
    const b = newVals[field] === undefined ? null : newVals[field];
    if (String(a === null ? '' : a) !== String(b === null ? '' : b)) out.push({ field: (labels && labels[field]) || field, old: a, new: b });
  }
  return out;
}

const incidentCode = (id) => `GZ-${String(id).padStart(4, '0')}`;

module.exports = {
  bizError, invalid, forbidden, notFound, stateChanged,
  AFFECTED_SYSTEMS, AFFECTED_OTHER, CAUSE_CATEGORIES, CAUSE_BY_CODE, STATUS_LABELS, REGISTER_MODE_LABELS, FOLLOWER_ROLES, SUPER_ADMIN_USER_IDS,
  UPLOAD_MAX_FILES, UPLOAD_MAX_BYTES, ACTIONS, ATTACH_ACTIONS,
  loadActor, authorize, availableActions,
  parseId, readText, nowMinute, parseMinute, readMinute, assertRecoveryOrder, durationMinutes, readAffectedSystems, readCause, diffFields, incidentCode,
};

// routes/sys-iteration/online-fault-rules.js — 线上异常纯规则（#252，方案 v1.6 §8）
//
// 本模块只放纯数据与纯函数：不读库、不 require index.js、不碰 req/res。
// R1c 阶段放「五条边表」及其查询函数，守卫（status-transition-guard.js）从这里取边，避免出现两份边表；
// R1d 阶段补其余纯规则：动作 / 时间线中文标签、可操作判定（isOperableAccount / isOperableDev）、自动排除判定、
//   花名册重建计划（§4.6）与后置条件检查。仍然只做纯函数：不读库、不 require index.js、不取时间。
'use strict';

const SF = require('./status-families');

// 方案 v1.6 §5.1 五条边（action + before + after 三者都对上才放行）：
//   online_fault_report    已上线   → 线上异常
//   resume                 已暂缓   → 线上异常（恢复由引擎按暂缓记录推导 routeKind=ONLINE_FAULT，R2 接线）
//   online_fault_cancel    线上异常 → 已上线
//   online_fault_excluded  线上异常 → 已上线（自动排除）
//   online_fault_fix       线上异常 → 本类型开发态的入口状态（toFamily 'DEV'：feature / improvement 开发中，bug / config 处理中）
const ONLINE_FAULT_STATUS = '线上异常';
const ONLINE_FAULT_EDGES = Object.freeze([
  Object.freeze({ action: 'online_fault_report', from: '已上线', to: ONLINE_FAULT_STATUS }),
  Object.freeze({ action: 'resume', from: '已暂缓', to: ONLINE_FAULT_STATUS }),
  Object.freeze({ action: 'online_fault_cancel', from: ONLINE_FAULT_STATUS, to: '已上线' }),
  Object.freeze({ action: 'online_fault_excluded', from: ONLINE_FAULT_STATUS, to: '已上线' }),
  Object.freeze({ action: 'online_fault_fix', from: ONLINE_FAULT_STATUS, toFamily: 'DEV' }),
]);

/** 边表里全部 action（去重，保持边表顺序） */
function onlineFaultActions() {
  return [...new Set(ONLINE_FAULT_EDGES.map(e => e.action))];
}

/** 以线上异常为来源（from）的边的 action 列表：出口白名单里 routeKind=ONLINE_FAULT 一侧的放行集合（取消 / 自动排除 / 开始修复） */
function onlineFaultExitActions() {
  return ONLINE_FAULT_EDGES.filter(e => e.from === ONLINE_FAULT_STATUS).map(e => e.action);
}

/** 该 action 对应的全部边（可能为空数组：action 不在边表里） */
function onlineFaultEdgesForAction(action) {
  return ONLINE_FAULT_EDGES.filter(e => e.action === action);
}

/**
 * 解析一条边在指定 issue_type 下的目标状态。
 *   固定目标（to）原样返回；toFamily='DEV' 时取该类型 DEV 族的唯一状态——族不是恰好一个状态就抛错
 *   （防以后 DEV 族扩成多状态时静默放行任意一个）。
 */
function resolveOnlineFaultEdgeTarget(edge, issueType) {
  if (edge.to) return edge.to;
  if (edge.toFamily === 'DEV') {
    const devStatuses = SF.SYS_DEV_STATUSES[issueType];
    if (!Array.isArray(devStatuses) || devStatuses.length !== 1) {
      throw new Error(`online-fault-rules: issue_type=${issueType} 的 DEV 族必须恰有一个状态，实际=${JSON.stringify(devStatuses)}`);
    }
    return devStatuses[0];
  }
  throw new Error(`online-fault-rules: 边 ${edge.action} 没有可解析的目标（to / toFamily 都缺）`);
}

/** action + before + after + issueType 三者都对上边表里的某一条才返回该边，否则 null */
function matchOnlineFaultEdge({ action, before, after, issueType }) {
  for (const edge of onlineFaultEdgesForAction(action)) {
    if (edge.from === before && resolveOnlineFaultEdgeTarget(edge, issueType) === after) return edge;
  }
  return null;
}

// ═══════════ R1d：中文标签（方案 §4.3 动作表 / §9「履历标签」；R2 时间线与 R3 meta 下发同源，本阶段不接 meta）═══════════
// 动作标签：§4.3 动作表里的五个线上异常动作（暂缓 / 恢复 / 作废沿用现有动作与标签，不在此处）。
const ONLINE_FAULT_ACTION_LABELS = Object.freeze({
  online_fault_report: '登记线上异常',
  online_fault_statement: '表态排除',
  online_fault_excluded: '自动排除',
  online_fault_fix: '开始修复',
  online_fault_cancel: '取消线上异常',
});
// 履历（时间线）标签：§9 点名「登记、表态、自动排除、开始修复、取消、撤回表态」六项。撤回表态不是请求动作
//   （§9「撤回不另立事件」，只出现在开始修复那条履历的 payload 里），所以只在时间线标签里有。
const ONLINE_FAULT_TIMELINE_LABELS = Object.freeze({
  ...ONLINE_FAULT_ACTION_LABELS,
  online_fault_statement_withdrawn: '撤回表态',
});

// 开始修复撤回触发人旧表态时写入 withdrawn_reason 的文字（§4.6 第 3 行原文「开始修复（改判）」）
const ONLINE_FAULT_FIX_WITHDRAW_REASON = '开始修复（改判）';
// 表态说明上限（码点，§4.3 D7）与 no_code_reason 上限（码点，P4 探针口径：trim 后 1..500）
const ONLINE_FAULT_STATEMENT_NOTE_MAX = 480;
const NO_CODE_REASON_MAX = 500;

const ERR_ASSIGNEE_INVALID = 'ONLINE_FAULT_ASSIGNEE_INVALID';
const ERR_NO_CODE_REASON_INVALID = 'ONLINE_FAULT_NO_CODE_REASON_INVALID';
const ERR_POSTCONDITION = 'ONLINE_FAULT_POSTCONDITION_FAILED';

// ═══════════ R1d：可操作判定（方案 §4.5 M-1）═══════════
function isPositiveInt(v) {
  return typeof v === 'number' && Number.isInteger(v) && v > 0;
}
function codePointLength(s) {
  return Array.from(s).length;
}

// ═══════════ 入参形状硬检查（R1d 预筛 L-1）═══════════
// 调用方漏投影某列（SELECT 少写一列）时，缺键读出来是 undefined，会被「当作某个默认值」悄悄放过。所以三类行
//   在进入规则前先核必需键：用 `'key' in obj`（键存在即可，值为 null 合法），缺键抛 TypeError，不猜默认值。
const MEMBER_ROW_KEYS = Object.freeze(['id', 'user_id', 'removed_at', 'dev_status']);
const USER_ROW_KEYS = Object.freeze(['status', 'role']);
const STATEMENT_ROW_KEYS = Object.freeze(['id', 'user_id', 'withdrawn_at', 'fault_id']);

function assertRowKeys(row, keys, what) {
  if (row === null || typeof row !== 'object' || Array.isArray(row)) {
    throw new TypeError(`online-fault-rules: ${what}必须是对象行，实得 ${JSON.stringify(row)}`);
  }
  for (const k of keys) {
    if (!(k in row)) throw new TypeError(`online-fault-rules: ${what}缺必需键 ${k}（调用方漏投影该列？）：${JSON.stringify(row)}`);
  }
}
const assertMemberRow = (m) => assertRowKeys(m, MEMBER_ROW_KEYS, '成员行（sys_issue_dev_assignees）');
const assertUserRow = (u) => assertRowKeys(u, USER_ROW_KEYS, '用户行（users）');
const assertStatementRow = (s) => assertRowKeys(s, STATEMENT_ROW_KEYS, '表态行（sys_issue_online_fault_statements）');

/**
 * 账号是否可操作（只看账号）。口径逐字对齐重开 / 验收打回段 index.js 的账号资格前置判定：
 *   不可参与 = `!u || u.status !== 'active' || u.role === 'viewer'`（重开 / 验收打回段「⓪ 账号资格前置判定」，不写行号以免过期）；
 *   可操作 = 其取反。role 不做大小写 / 去空白归一，role 的值为 null / 空串不是 viewer，所以可操作——与现行代码同语义。
 *   形状：用户行非 null 时必须带 status / role 两个键（值可为 null），缺键抛 TypeError；账号不存在传 null（不可操作）。
 * @param {object|null|undefined} user users 行（至少 status、role）；账号不存在传 null
 */
function isOperableAccount(user) {
  if (user !== null && user !== undefined) assertUserRow(user);
  return !(!user || user.status !== 'active' || user.role === 'viewer');
}

/**
 * 可操作的开发 = 在册（removed_at 为 null）∧ dev_status !== 'excused' ∧ 账号可操作（§4.5）。
 *   口径与重建计划一致（R1d 预筛 L-1）：成员行必须带 id / user_id / removed_at / dev_status 四个键，缺键抛 TypeError
 *   （旧口径「缺 removed_at 按不在册」改为抛错）；空成员（null / undefined）按「不是成员」返回 false。
 * @param {object|null|undefined} member sys_issue_dev_assignees 行
 * @param {object|null|undefined} user 该成员的 users 行；账号不存在传 null
 */
function isOperableDev(member, user) {
  if (member === null || member === undefined) return false;
  assertMemberRow(member);
  if (member.removed_at !== null) return false;
  if (member.dev_status === 'excused') return false;
  return isOperableAccount(user);
}

function indexUsersById(users) {
  if (users instanceof Map) {
    // codex 639 M-1：Map 路径也要校验键。键必须是正整数（字符串键 '2' 与 user_id=2 对不上，查不到会被当成「账号不存在」
    //   而静默跳过，掩盖调用方建表错误）；用户行若带 id 键，必须与 Map 键相等（键与行不一致会让 A 的账号状态套到 B 身上）。
    //   Map 里根本没有的键（真正查无账号）语义不变，仍按「账号不存在」处理。数组路径在下面已逐行要求正整数 id 且不重复，口径一致。
    for (const [key, row] of users) {
      if (!isPositiveInt(key)) throw new TypeError(`online-fault-rules: users Map 的键必须是正整数，实得 ${JSON.stringify(key)}（${typeof key}）`);
      if (row !== null && typeof row === 'object' && 'id' in row && row.id !== key) {
        throw new TypeError(`online-fault-rules: users Map 键 ${key} 与用户行 id=${JSON.stringify(row.id)} 不一致`);
      }
    }
    return users;
  }
  if (!Array.isArray(users)) throw new TypeError('online-fault-rules: users 必须是数组或 Map');
  const map = new Map();
  for (const u of users) {
    if (!u || !isPositiveInt(u.id)) throw new TypeError(`online-fault-rules: users 里有缺少正整数 id 的行：${JSON.stringify(u)}`);
    if (map.has(u.id)) throw new Error(`online-fault-rules: users 里 id=${u.id} 重复`);
    map.set(u.id, u);
  }
  return map;
}

/** 本轮可操作的开发的 user_id 集合（去重，按 members 顺序）；自动排除判定与待办计算用 */
function listOperableUserIds(members, users) {
  if (!Array.isArray(members)) throw new TypeError('online-fault-rules: members 必须是数组');
  const byId = indexUsersById(users);
  const ids = [];
  for (const m of members) {
    // codex 640 L-1：先过成员行形状检查（null / undefined / 缺键一律抛 TypeError），再查账号判资格——与 planOnlineFaultRebuild 口径一致。
    //   isOperableDev 单独调用时接受空成员（返回 false）的契约不变；本函数的入参是整张花名册，空行是调用方查询缺陷，不静默跳过。
    assertMemberRow(m);
    if (isOperableDev(m, byId.get(m.user_id) || null) && !ids.includes(m.user_id)) ids.push(m.user_id);
  }
  return ids;
}

/**
 * 轮次硬门（R1d 预筛 M-1）：传入的表态必须全是本异常轮（faultId = sys_issue_online_faults.id）的。表态表按「异常轮 + 人」唯一（UNIQUE (fault_id, user_id)），同一单的不同异常轮
 *   靠 fault_id 区分——混进别轮（例如已取消的第 1 轮）的表态，旧实现会把只在上一轮表过态的成员当成本轮表过态，
 *   重建时被写成 no_code。这里不静默过滤：调用方查询漏了 fault_id 过滤是调用方的缺陷，抛 TypeError 让它当场暴露。
 *   每行先过形状检查再比 fault_id；withdrawn 的行也要是本轮的（查询口径是「本轮全部表态」）。
 */
function assertStatementsOfFault(statements, faultId) {
  if (!Array.isArray(statements)) throw new TypeError('online-fault-rules: statements 必须是数组');
  if (!isPositiveInt(faultId)) throw new TypeError('online-fault-rules: faultId（异常轮 id）必须是正整数');
  for (const s of statements) {
    assertStatementRow(s);
    if (s.fault_id !== faultId) {
      throw new TypeError(`online-fault-rules: 表态行 id=${s.id} 的 fault_id=${JSON.stringify(s.fault_id)} 不是本轮 faultId=${faultId}（调用方混入了别轮表态）`);
    }
  }
}

/** 未撤回表态的 user_id 列表：只有 withdrawn_at 严格为 null 才算未撤回（值为 undefined 等一律按已撤回；缺键在形状检查就抛错）。faultId 必填，见 assertStatementsOfFault */
function activeStatementUserIds(statements, faultId) {
  assertStatementsOfFault(statements, faultId);
  const ids = [];
  for (const s of statements) {
    if (s.withdrawn_at === null && !ids.includes(s.user_id)) ids.push(s.user_id);
  }
  return ids;
}

function toIdSet(v, name) {
  if (v instanceof Set) return v;
  if (Array.isArray(v)) return new Set(v);
  throw new TypeError(`online-fault-rules: ${name} 必须是数组或 Set`);
}

/**
 * 自动排除判定（§4.5）：可操作集合非空，且其中每人都有一条未撤回表态 → true；集合为空 → false。
 *   不可操作的人（含其表态）不进判定：多出的表态人不影响结果。纯集合运算，入参类型不对直接抛错（fail-closed，不静默返回 false）。
 */
function shouldAutoExclude({ operableUserIds, activeStatementUserIds: stated } = {}) {
  const operable = toIdSet(operableUserIds, 'operableUserIds');
  const statedSet = toIdSet(stated, 'activeStatementUserIds');
  if (operable.size === 0) return false;
  for (const id of operable) {
    if (!statedSet.has(id)) return false;
  }
  return true;
}

// ═══════════ R1d：花名册重建计划（方案 §4.6）═══════════
/** 「线上异常第 N 轮表态：」（N = 异常轮 seq，不是开发轮次 round_no；§4.6 第 4 行 / §4.6 末段） */
function onlineFaultNoCodeReasonPrefix(faultSeq) {
  return `线上异常第${faultSeq}轮表态：`;
}

// 前缀 + 表态说明；说明 trim 后须 1..480 码点、合成后 ≤ 500 码点（按码点计，Array.from）。库里的表态行已有 CHECK，
//   这里是对手写数据 / 未来改动的二次防线。
function buildNoCodeReason(faultSeq, note) {
  const text = typeof note === 'string' ? note.trim() : '';
  const noteLen = codePointLength(text);
  if (noteLen < 1 || noteLen > ONLINE_FAULT_STATEMENT_NOTE_MAX) {
    return { ok: false, reason: `表态说明 trim 后码点数 ${noteLen} 不在 1..${ONLINE_FAULT_STATEMENT_NOTE_MAX}` };
  }
  const value = onlineFaultNoCodeReasonPrefix(faultSeq) + text;
  const total = codePointLength(value);
  if (total > NO_CODE_REASON_MAX) {
    return { ok: false, reason: `no_code_reason 码点数 ${total} 超过 ${NO_CODE_REASON_MAX}` };
  }
  return { ok: true, value };
}

/** 零人代办的新开发名单校验：去重 → 逐人（正整数 / 账号可操作 / 不得已在册含 excused）。返回 { ok:true, userIds } 或结构化错误 */
function validateZeroPersonAssignees(list, byId, rosteredUserIds) {
  const deduped = [];
  for (const id of list) {
    if (!isPositiveInt(id)) return { ok: false, code: ERR_ASSIGNEE_INVALID, reason: 'INVALID_ID', userId: id };
    if (!deduped.includes(id)) deduped.push(id);
  }
  if (deduped.length === 0) return { ok: false, code: ERR_ASSIGNEE_INVALID, reason: 'EMPTY', userId: null };
  for (const id of deduped) {
    if (!isOperableAccount(byId.get(id) || null)) return { ok: false, code: ERR_ASSIGNEE_INVALID, reason: 'ACCOUNT_NOT_OPERABLE', userId: id };
    if (rosteredUserIds.has(id)) return { ok: false, code: ERR_ASSIGNEE_INVALID, reason: 'ALREADY_ROSTERED', userId: id };
  }
  return { ok: true, userIds: deduped };
}

/**
 * 开始修复的花名册重建计划（§4.6）。按表从上到下取第一条命中的规则：
 *   1 excused 成员 → keep_excused（不动）
 *   2 账号不可操作 → skip_inoperable（保留原实例与完成态，表态原样）
 *   3 触发人 → rebuild_pending，且撤回其本轮未撤回表态（withdrawStatementIds）
 *   4 本轮有未撤回表态的其他人 → rebuild_no_code，noCodeReason =「线上异常第 N 轮表态：<说明>」
 *   5 其余 → rebuild_pending
 * 只处理在册（removed_at 严格为 null）的成员；软删历史行忽略，不出现在输出里。
 * faultId（必填正整数）：异常轮 id（sys_issue_online_faults.id）；statements 里任一行 fault_id !== faultId 抛 TypeError（轮次硬门，不静默过滤）。
 *   members / users / statements 的行形状见 MEMBER_ROW_KEYS / USER_ROW_KEYS / STATEMENT_ROW_KEYS，缺键抛 TypeError。
 *
 * zeroPersonAssignees：undefined / null = 普通开始修复；数组（含空数组）= 零人代办，必须去重后至少一人、每人账号可操作、
 *   不得已在册（含 excused）；零人代办时现有在册成员只能命中规则 1、2，命中 3-5 说明还有可操作的开发，不是零人场景，同样报错。
 *   不满足一律返回 { ok:false, code:'ONLINE_FAULT_ASSIGNEE_INVALID', reason, userId }（纯函数，不抛 HTTP）。
 *
 * @returns {{ok:true, zeroPerson:boolean, faultSeq:number, triggerUserId:number, dispositions:object[], newAssignees:object[]}
 *          | {ok:false, code:string, reason:string}}
 */
function planOnlineFaultRebuild({ members, users, statements, triggerUserId, zeroPersonAssignees, faultSeq, faultId } = {}) {
  if (!Array.isArray(members)) throw new TypeError('online-fault-rules: members 必须是数组');
  assertStatementsOfFault(statements, faultId);   // 轮次硬门 + 表态行形状（M-1 / L-1）
  if (!isPositiveInt(triggerUserId)) throw new TypeError('online-fault-rules: triggerUserId 必须是正整数');
  if (!isPositiveInt(faultSeq)) throw new TypeError('online-fault-rules: faultSeq（异常轮序号）必须是正整数');
  if (zeroPersonAssignees !== undefined && zeroPersonAssignees !== null && !Array.isArray(zeroPersonAssignees)) {
    throw new TypeError('online-fault-rules: zeroPersonAssignees 必须是数组或不传');
  }
  for (const m of members) assertMemberRow(m);     // 含软删历史行：查询漏列时哪一行都不放过
  const byId = indexUsersById(users);
  const zeroPerson = Array.isArray(zeroPersonAssignees);

  const stmtByUser = new Map();
  for (const s of statements) {
    if (s.withdrawn_at !== null) continue;
    if (stmtByUser.has(s.user_id)) throw new Error(`online-fault-rules: user_id=${s.user_id} 有多条未撤回表态（本轮每人至多一条）`);
    stmtByUser.set(s.user_id, s);
  }

  const dispositions = [];
  const rosteredUserIds = new Set();
  for (const m of members) {
    if (m.removed_at !== null) continue;
    if (rosteredUserIds.has(m.user_id)) throw new Error(`online-fault-rules: user_id=${m.user_id} 同时有多条在册实例（P6）`);
    rosteredUserIds.add(m.user_id);
    const base = { memberId: m.id, userId: m.user_id, withdrawStatementIds: [], noCodeReason: null };
    if (m.dev_status === 'excused') {
      dispositions.push({ ...base, rule: 1, action: 'keep_excused' });
      continue;
    }
    if (!isOperableAccount(byId.get(m.user_id) || null)) {
      dispositions.push({ ...base, rule: 2, action: 'skip_inoperable' });
      continue;
    }
    const stmt = stmtByUser.get(m.user_id) || null;
    if (m.user_id === triggerUserId) {
      dispositions.push({ ...base, rule: 3, action: 'rebuild_pending', withdrawStatementIds: stmt ? [stmt.id] : [] });
      continue;
    }
    if (stmt) {
      const reason = buildNoCodeReason(faultSeq, stmt.note);
      if (!reason.ok) return { ok: false, code: ERR_NO_CODE_REASON_INVALID, reason: reason.reason, memberId: m.id, userId: m.user_id };
      dispositions.push({ ...base, rule: 4, action: 'rebuild_no_code', noCodeReason: reason.value });
      continue;
    }
    dispositions.push({ ...base, rule: 5, action: 'rebuild_pending' });
  }

  let newAssignees = [];
  if (zeroPerson) {
    const checked = validateZeroPersonAssignees(zeroPersonAssignees, byId, rosteredUserIds);
    if (!checked.ok) return checked;
    const stillOperable = dispositions.find(d => d.rule >= 3);
    if (stillOperable) {
      return { ok: false, code: ERR_ASSIGNEE_INVALID, reason: 'NOT_ZERO_PERSON', userId: stillOperable.userId };
    }
    newAssignees = checked.userIds.map(userId => ({ userId, action: 'enroll_pending' }));
  }
  return { ok: true, zeroPerson, faultSeq, triggerUserId, dispositions, newAssignees };
}

/**
 * 后置条件（§4.6 末段，事务内断言，不满足整体回滚、调用方返回 409）：
 *   ① 至少一名可操作账号处于 pending（重建成 pending 的成员，或零人代办新入册的开发；规则 2 跳过的人保持完成态，不算）；
 *   ② 触发人是开发时，必须在 pending 里；
 *   ③ 零人代办时，代表必须是新指定的开发之一。
 * 以计划为输入（纯函数）；调用方在事务内另以「实际入册结果」再核一次。zeroPerson 参数或计划自身任一为真就核第③项（往严偏）。
 * @returns {{ok:true} | {ok:false, code:'ONLINE_FAULT_POSTCONDITION_FAILED', violations:string[]}}
 */
function checkRebuildPostconditions(plan, { triggerIsDev, zeroPerson, representativeUserId } = {}) {
  if (!plan || plan.ok !== true) throw new TypeError('online-fault-rules: checkRebuildPostconditions 需要成功的重建计划');
  // 两个开关必须由调用方明确给布尔值：漏传会让对应检查静默跳过（fail-open），所以缺失直接抛错
  if (typeof triggerIsDev !== 'boolean' || typeof zeroPerson !== 'boolean') {
    throw new TypeError('online-fault-rules: checkRebuildPostconditions 的 triggerIsDev / zeroPerson 必须是布尔值');
  }
  const pendingUserIds = new Set([
    ...plan.dispositions.filter(d => d.action === 'rebuild_pending').map(d => d.userId),
    ...plan.newAssignees.map(a => a.userId),
  ]);
  const violations = [];
  if (pendingUserIds.size === 0) violations.push('NO_OPERABLE_PENDING');
  if (triggerIsDev === true && !pendingUserIds.has(plan.triggerUserId)) violations.push('TRIGGER_NOT_PENDING');
  if (zeroPerson === true || plan.zeroPerson === true) {
    if (!plan.newAssignees.some(a => a.userId === representativeUserId)) violations.push('REPRESENTATIVE_NOT_NEW_ASSIGNEE');
  }
  return violations.length === 0 ? { ok: true } : { ok: false, code: ERR_POSTCONDITION, violations };
}

module.exports = {
  ONLINE_FAULT_STATUS,
  ONLINE_FAULT_EDGES,
  onlineFaultActions,
  onlineFaultExitActions,
  onlineFaultEdgesForAction,
  resolveOnlineFaultEdgeTarget,
  matchOnlineFaultEdge,
  ONLINE_FAULT_ACTION_LABELS,
  ONLINE_FAULT_TIMELINE_LABELS,
  ONLINE_FAULT_FIX_WITHDRAW_REASON,
  ONLINE_FAULT_STATEMENT_NOTE_MAX,
  NO_CODE_REASON_MAX,
  isOperableAccount,
  isOperableDev,
  listOperableUserIds,
  activeStatementUserIds,
  shouldAutoExclude,
  onlineFaultNoCodeReasonPrefix,
  planOnlineFaultRebuild,
  checkRebuildPostconditions,
};

// verify-sys-online-fault-guard.js — #252 线上异常 R1c：状态族 / 转换表 / 守卫（方案 v1.6 §5.1 / §8 / §11）
//
// 纯函数直调（不起实例、不连库、不写磁盘）：只 require status-families / transitions / online-fault-rules / status-transition-guard。
// 覆盖：
//   [F] 族：ONLINE_FAULT 族、FROZEN / TERMINAL 并入、familyOfStatus、四类状态集与 hold.from / REQUIRES_ASSIGNEE_STATUSES
//   [E] 五条边：各放行一次（四类型），每条边另配「action 与 before 不配」「before 对 after 错」两类反例
//   [X] 出口白名单（612 M-1）：before=线上异常 × 全部 routeKind × 代表动作 × 全部 after，只有五类组合放行，其余 409 且命中出口白名单消息
//   [R] RESET 对照（634 M-2）：线上异常同态 RESET → 409，其余状态 RESET 照旧放行
//   [G] 进入门（F10）：登记 / 恢复两条进入边缺花名册条件 → 400 且消息不同于 RELEASE 门；回已上线 / 开始修复照常过原有门
//   [U] resume 显式拒绝（F4）：ADMIN_TRANSITION 恢复到线上异常 → 409 且消息是显式拒绝而非第②层白名单消息
//   [N] 否定：ADMIN_TRANSITION 任何动作都写不进线上异常；ONLINE_FAULT 路由传非五动作 → 409；fix 边目标不是本类型 DEV 态 → 409
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');

const ROUTES = path.join(__dirname, '..', 'routes', 'sys-iteration');
const SF = require(path.join(ROUTES, 'status-families.js'));
const T = require(path.join(ROUTES, 'transitions.js'));
const OFR = require(path.join(ROUTES, 'online-fault-rules.js'));
const G = require(path.join(ROUTES, 'status-transition-guard.js'));

const TYPES = ['feature', 'improvement', 'bug', 'config'];
const OF = '线上异常';
const ROSTER_OK = { rosterActiveCount: 1, rosterAllComplete: true };
const ROSTER_EMPTY = { rosterActiveCount: 0, rosterAllComplete: true };
const ROSTER_PENDING = { rosterActiveCount: 2, rosterAllComplete: false };

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  [OK] ${name}`); return; }
  fail++;
  console.log(`  [FAIL] ${name}${detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))}`);
}

// 直调守卫：返回 { ok:true, afterFamily } 或 { error:{ httpStatus, code, message } }；非守卫错误原样抛出（不吞）
function call(p) {
  try {
    return G.assertMainStatusTransition(p);
  } catch (e) {
    if (e instanceof G.MainStatusGuardError) return { error: { httpStatus: e.httpStatus, code: e.code, message: e.message } };
    throw e;
  }
}
function deepEq(a, b) { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } }
const isOk = r => r && r.ok === true;
const is409 = r => !!(r && r.error && r.error.httpStatus === 409 && r.error.code === 'GATE_INVARIANT');
const is400 = r => !!(r && r.error && r.error.httpStatus === 400 && r.error.code === 'GATE_INVARIANT');
const msg = r => (r && r.error && r.error.message) || '';

// 消息特征串（与守卫源码里各拒绝点逐字对应；变异测试靠它们区分「谁拒的」）
const MSG_EXIT = '来源为线上异常只允许';
const MSG_EDGE = 'ONLINE_FAULT 边非法';
const MSG_ACTION = 'ONLINE_FAULT routeKind 的 action 必须是';
const MSG_ENTER = '进入线上异常（ONLINE_FAULT）';
const MSG_RESUME_EXPLICIT = '管理员流转不得恢复到线上异常';
const MSG_TIER2 = '不允许写入目标族';
const MSG_RELEASE_GATE = '进入发布控制态（SYS_RELEASE）';
const MSG_DEV_GATE = '进入开发执行态（SYS_DEV）';

const devOf = type => SF.SYS_DEV_STATUSES[type][0];

// 本测试自己写出的期望（不从生产常量读）：方案 v1.6 §5.1 的五条边。toFamily 'DEV' 的目标按类型取 DEV 族唯一状态。
const EXPECTED_EDGES = [
  { action: 'online_fault_report', from: '已上线', to: '线上异常' },
  { action: 'resume', from: '已暂缓', to: '线上异常' },
  { action: 'online_fault_cancel', from: '线上异常', to: '已上线' },
  { action: 'online_fault_excluded', from: '线上异常', to: '已上线' },
  { action: 'online_fault_fix', from: '线上异常', toFamily: 'DEV' },
];
// 四类 hold.from 的期望：线上异常前的原有来源（来自 R1c 之前的转换表）+ 末位「线上异常」
const EXPECTED_HOLD_FROM = {
  feature: ['待指派', '开发中', '待验证', '待上线', '线上异常'],
  improvement: ['待指派', '开发中', '待验证', '待上线', '线上异常'],
  bug: ['处理中', '线上异常'],
  config: ['待处理', '处理中', '待验证', '待上线', '线上异常'],
};

function edgeInput(type, edge, roster) {
  return {
    routeKind: 'ONLINE_FAULT', action: edge.action, actionKind: null, issueType: type,
    before: edge.from, after: edge.to || devOf(type), ...(roster || ROSTER_OK),
  };
}

function main() {
  // ══════════════ [F] 族 / 状态集 / 转换表常量 ══════════════
  for (const type of TYPES) {
    check(`[F1] ${type} SYS_ONLINE_FAULT_STATUSES 恰为 ['线上异常']`, JSON.stringify(SF.SYS_ONLINE_FAULT_STATUSES[type]) === JSON.stringify([OF]), SF.SYS_ONLINE_FAULT_STATUSES[type]);
    check(`[F2] ${type} 线上异常 familyOfStatus = ONLINE_FAULT`, SF.familyOfStatus(type, OF) === 'ONLINE_FAULT', SF.familyOfStatus(type, OF));
    check(`[F3] ${type} 线上异常 同时属 FROZEN / TERMINAL / ONLINE_FAULT`,
      SF.isInFamily(type, OF, 'FROZEN') && SF.isInFamily(type, OF, 'TERMINAL') && SF.isInFamily(type, OF, 'ONLINE_FAULT'));
    check(`[F4] ${type} 线上异常 不属 RELEASE / NONRELEASE_TERMINAL / DEV / D_PRE / VERIFY`,
      ['RELEASE', 'NONRELEASE_TERMINAL', 'DEV', 'D_PRE', 'VERIFY', 'INTAKE', 'LIAISON_TEST'].every(f => !SF.isInFamily(type, OF, f)));
    check(`[F5] ${type} RELEASE 族仍恰为 待上线 / 已上线（未被线上异常污染）`, JSON.stringify(SF.SYS_RELEASE_STATUSES[type]) === JSON.stringify(['待上线', '已上线']));
    check(`[F6] ${type} FROZEN 恰 = RELEASE ∪ NONRELEASE_TERMINAL ∪ ONLINE_FAULT（全等）`,
      JSON.stringify([...SF.SYS_FROZEN_STATUSES[type]].sort()) === JSON.stringify([...SF.SYS_RELEASE_STATUSES[type], ...SF.SYS_NONRELEASE_TERMINAL_STATUSES[type], OF].sort()), SF.SYS_FROZEN_STATUSES[type]);
    check(`[F7] ${type} TERMINAL 恰 = 已上线 + 非发布终态 + 线上异常（全等，不含待上线）`,
      JSON.stringify([...SF.SYS_TERMINAL_STATUSES[type]].sort()) === JSON.stringify(['已上线', ...SF.SYS_NONRELEASE_TERMINAL_STATUSES[type], OF].sort()) && !SF.SYS_TERMINAL_STATUSES[type].includes('待上线'), SF.SYS_TERMINAL_STATUSES[type]);
    const allowed = T.ALLOWED_STATUSES[type];
    check(`[F8] ${type} ALLOWED_STATUSES 含线上异常且紧跟已上线`, allowed.includes(OF) && allowed.indexOf(OF) === allowed.indexOf('已上线') + 1, allowed);
    const hold = T.transitionsForType(type).find(t => t.action === 'hold');
    check(`[F9] ${type} hold.from 全等 原有来源 + 末位「线上异常」（只追加、不改原有来源顺序）`, JSON.stringify(hold.from) === JSON.stringify(EXPECTED_HOLD_FROM[type]), { got: hold.from, want: EXPECTED_HOLD_FROM[type] });
  }
  check('[F10] BASE_FAMILY_NAMES 含 ONLINE_FAULT 且紧跟 RELEASE', SF.BASE_FAMILY_NAMES.indexOf('ONLINE_FAULT') === SF.BASE_FAMILY_NAMES.indexOf('RELEASE') + 1, SF.BASE_FAMILY_NAMES);
  check('[F11] FAMILIES.ONLINE_FAULT 已登记且 FAMILY_NAMES 含 ONLINE_FAULT', SF.FAMILIES.ONLINE_FAULT === SF.SYS_ONLINE_FAULT_STATUSES && SF.FAMILY_NAMES.includes('ONLINE_FAULT'));
  check('[F12] REQUIRES_ASSIGNEE_STATUSES 含线上异常', T.REQUIRES_ASSIGNEE_STATUSES.includes(OF), T.REQUIRES_ASSIGNEE_STATUSES);
  // 任何单一基础族之外：基础族两两不相交（线上异常只落一个族）
  for (const type of TYPES) {
    const owners = SF.BASE_FAMILY_NAMES.filter(f => SF.isInFamily(type, OF, f));
    check(`[F13] ${type} 线上异常只落在一个基础族`, owners.length === 1 && owners[0] === 'ONLINE_FAULT', owners);
  }
  // [R2d·方案 §5.2 F9] resume 引擎的活跃态集合补了线上异常（异常来源的暂缓恢复回线上异常）；R1c 时这里断言「不含」（引擎恢复集合是 R2 的事），R2d 起改为「含」
  const indexSrc = fs.readFileSync(path.join(ROUTES, 'index.js'), 'utf8').replace(/\r\n/g, '\n');
  const m = indexSrc.match(/const RESUME_ACTIVE_STATES = \[([^\]]*)\];/);
  check('[F14] RESUME_ACTIVE_STATES 含线上异常（R2d 起，F9：异常来源暂缓的恢复目标）', !!m && m[1].includes(`'${OF}'`), m && m[1]);

  // ══════════════ [E0] 边表本身 ══════════════
  check('[E0a] 边表恰五条，与测试独立写出的方案 §5.1 五条边逐项深度全等（action / from / to 或 toFamily，顺序一致）',
    deepEq(OFR.ONLINE_FAULT_EDGES, EXPECTED_EDGES), OFR.ONLINE_FAULT_EDGES);
  check('[E0b] 边表与出口动作集合', JSON.stringify(OFR.onlineFaultExitActions()) === JSON.stringify(['online_fault_cancel', 'online_fault_excluded', 'online_fault_fix']), OFR.onlineFaultExitActions());
  check('[E0c] 边表已冻结（外层与每条边）', Object.isFrozen(OFR.ONLINE_FAULT_EDGES) && OFR.ONLINE_FAULT_EDGES.every(e => Object.isFrozen(e)));
  for (const type of TYPES) {
    const fix = EXPECTED_EDGES.find(e => e.action === 'online_fault_fix');
    const expected = (type === 'feature' || type === 'improvement') ? '开发中' : '处理中';
    check(`[E0d] ${type} fix 边目标 = 本类型 DEV 族唯一状态 ${expected}`, OFR.resolveOnlineFaultEdgeTarget(fix, type) === expected, OFR.resolveOnlineFaultEdgeTarget(fix, type));
  }
  {
    // DEV 族不是恰好一个状态时必须抛错（拿真实常量临时改形状验证，改完还原）
    const fix = EXPECTED_EDGES.find(e => e.action === 'online_fault_fix');
    const saved = SF.SYS_DEV_STATUSES.feature;
    let threwMulti = false; let threwEmpty = false;
    try {
      SF.SYS_DEV_STATUSES.feature = ['开发中', '处理中'];
      try { OFR.resolveOnlineFaultEdgeTarget(fix, 'feature'); } catch (e) { threwMulti = true; }
      SF.SYS_DEV_STATUSES.feature = [];
      try { OFR.resolveOnlineFaultEdgeTarget(fix, 'feature'); } catch (e) { threwEmpty = true; }
    } finally { SF.SYS_DEV_STATUSES.feature = saved; }
    check('[E0e] DEV 族有两个状态 → 解析 fix 目标抛错', threwMulti);
    check('[E0f] DEV 族为空 → 解析 fix 目标抛错', threwEmpty);
    check('[E0g] 还原后 feature DEV 族仍为 [开发中]', JSON.stringify(SF.SYS_DEV_STATUSES.feature) === '["开发中"]');
  }

  // ══════════════ [E] 五条边：放行 + 两类反例 ══════════════
  for (const type of TYPES) {
    for (const edge of EXPECTED_EDGES) {   // 正例的 before / after 一律取测试自己写的期望边，不读生产边表
      const input = edgeInput(type, edge);
      const r = call(input);
      const expectFamily = edge.to === OF ? 'ONLINE_FAULT' : (edge.toFamily === 'DEV' ? 'DEV' : 'RELEASE');
      check(`[E1] ${type} ${edge.action} ${input.before}→${input.after} 放行且目标族 ${expectFamily}`, isOk(r) && r.afterFamily === expectFamily, r);
    }
    // 反例 A：action 与 before 不配（before 取一个不是该边来源的合法状态）
    const wrongBefore = { online_fault_report: '待上线', resume: '已上线', online_fault_cancel: '已上线', online_fault_excluded: '待上线', online_fault_fix: '已上线' };
    for (const edge of EXPECTED_EDGES) {
      const after = edge.to || devOf(type);
      const r = call({ routeKind: 'ONLINE_FAULT', action: edge.action, actionKind: null, issueType: type, before: wrongBefore[edge.action], after, ...ROSTER_OK });
      check(`[E2] ${type} ${edge.action} 配错误来源 ${wrongBefore[edge.action]} → 409 边非法`, is409(r) && msg(r).includes(MSG_EDGE), r);
    }
    // 反例 B：before 对、after 错
    const wrongAfter = {
      online_fault_report: '已关闭',                    // 已上线→已关闭
      resume: '待指派',                                  // 已暂缓→（别的态）
      online_fault_cancel: '已关闭',                    // 线上异常→已关闭
      online_fault_excluded: '待上线',                  // 线上异常→待上线
      online_fault_fix: type === 'bug' || type === 'config' ? '开发中' : '处理中',   // 不是本类型 DEV 态
    };
    for (const edge of EXPECTED_EDGES) {
      const r = call({ routeKind: 'ONLINE_FAULT', action: edge.action, actionKind: null, issueType: type, before: edge.from, after: wrongAfter[edge.action], ...ROSTER_OK });
      check(`[E3] ${type} ${edge.action} before=${edge.from} 但 after=${wrongAfter[edge.action]} → 409 边非法`, is409(r) && msg(r).includes(MSG_EDGE), r);
    }
  }
  // 反例 B 补充：fix 边对「另一类型的 DEV 态」与「待验证」都拒
  for (const type of TYPES) {
    for (const after of T.ALLOWED_STATUSES[type]) {
      if (after === devOf(type)) continue;
      const r = call({ routeKind: 'ONLINE_FAULT', action: 'online_fault_fix', actionKind: null, issueType: type, before: OF, after, ...ROSTER_OK });
      check(`[E4] ${type} online_fault_fix 线上异常→${after}（非本类型 DEV 态）→ 409 边非法`, is409(r) && msg(r).includes(MSG_EDGE), r);
    }
  }
  // 同一动作的边配错目标：cancel / excluded 共用「线上异常→已上线」，互不串（动作串边表）
  for (const type of TYPES) {
    const r1 = call({ routeKind: 'ONLINE_FAULT', action: 'online_fault_cancel', actionKind: null, issueType: type, before: '已上线', after: OF, ...ROSTER_OK });
    check(`[E5] ${type} cancel 动作去走「已上线→线上异常」（report 的边）→ 409 边非法`, is409(r1) && msg(r1).includes(MSG_EDGE), r1);
    const r2 = call({ routeKind: 'ONLINE_FAULT', action: 'online_fault_report', actionKind: null, issueType: type, before: OF, after: '已上线', ...ROSTER_OK });
    check(`[E6] ${type} report 动作用线上异常作来源 → 409（出口白名单先拦）`, is409(r2) && msg(r2).includes(MSG_EXIT), r2);
  }
  // [E7] codex 637 M-1：登记边的来源独立钉死——遍历该类型全部状态作来源，固定 report + after=线上异常 + ONLINE_FAULT 路由
  //   （进入门参数给合法值），只有「已上线」放行，其余（含已关闭 / 已作废 / 已拒绝 / 已暂缓 / 待上线）全 409。
  for (const type of TYPES) {
    const okBefores = []; const badBefores = [];
    for (const before of T.ALLOWED_STATUSES[type]) {
      const r = call({ routeKind: 'ONLINE_FAULT', action: 'online_fault_report', actionKind: null, issueType: type, before, after: OF, ...ROSTER_OK });
      if (isOk(r)) okBefores.push(before); else if (!is409(r)) badBefores.push(`${before}:${JSON.stringify(r)}`);
    }
    check(`[E7] ${type} 登记边（report → 线上异常）遍历全部 ${T.ALLOWED_STATUSES[type].length} 个来源：只有「已上线」放行，其余全 409`,
      JSON.stringify(okBefores) === JSON.stringify(['已上线']) && badBefores.length === 0, { okBefores, badBefores });
    // 恢复边同理：只有「已暂缓」放行（action=resume 走 ONLINE_FAULT 路由）
    //   预筛 LOW-4：与 E7 同写法——放行的恰为「已暂缓」，其余来源全是 409（不是 400 / 别的错误形态：badResume 收集「既非放行也非 409」的返回）
    const okResume = []; const badResume = [];
    for (const before of T.ALLOWED_STATUSES[type]) {
      const r = call({ routeKind: 'ONLINE_FAULT', action: 'resume', actionKind: null, issueType: type, before, after: OF, ...ROSTER_OK });
      if (isOk(r)) okResume.push(before); else if (!is409(r)) badResume.push(`${before}:${JSON.stringify(r)}`);
    }
    check(`[E8] ${type} 恢复边（resume → 线上异常，ONLINE_FAULT 路由）遍历全部 ${T.ALLOWED_STATUSES[type].length} 个来源：只有「已暂缓」放行，其余全 409`,
      JSON.stringify(okResume) === JSON.stringify(['已暂缓']) && badResume.length === 0, { okResume, badResume });
  }
  // [E9] codex 637 M-2：五条边（含登记、恢复两条入口）传任一非空 actionKind → 409（守卫契约：actionKind 只给 RELEASE 用，
  //   其余 routeKind 传非 null 一律拒，status-transition-guard.js「actionKind 只应在 RELEASE 出现」段）
  //   预筛 LOW-4：旧写法循环里只在失败时 check(false)、末尾无条件 check(true)——失败时多一条 FAIL 但同时仍记一条 PASS。
  //   改为收集 bad 清单，循环后只做一次 check(bad.length === 0, …)，PASS 计数只在真全部 409 时增加。
  for (const type of TYPES) {
    const bad = [];
    let combos = 0;
    for (const edge of EXPECTED_EDGES) {
      for (const actionKind of ['publish', 'hotfix', 'execute']) {
        combos++;
        const r = call({ ...edgeInput(type, edge), actionKind });
        if (!(is409(r) && msg(r).includes('不应传 actionKind'))) bad.push(`${edge.action}/${actionKind}:${JSON.stringify(r)}`);
      }
    }
    check(`[E9] ${type} 五条边 × 3 个非空 actionKind（publish / hotfix / execute）共 ${combos} 个组合全部 409 且命中「不应传 actionKind」`, bad.length === 0 && combos === EXPECTED_EDGES.length * 3, bad);
  }

  // ══════════════ [X] 出口白名单矩阵 ══════════════
  const ROUTE_KINDS = G.ROUTE_KINDS.slice();
  check('[X0] ROUTE_KINDS 含 ONLINE_FAULT', ROUTE_KINDS.includes('ONLINE_FAULT'), ROUTE_KINDS);
  // [codex 637 L-1] 动作样本 = 代表动作 ∪ 四类 transitionsForType 返回的全部具名 action（含 assign 等，防出口白名单被悄悄放宽到它们）
  const REPRESENTATIVE_ACTIONS = [
    'online_fault_report', 'resume', 'online_fault_cancel', 'online_fault_excluded', 'online_fault_fix',
    'hold', 'void', 'reactivate', 'close', 'reopen', 'accept', 'submit', 'overdue_hold', 'publish', 'execute-release', 'create', 'derive', 'reassign',
    'fast_release_exec_confirm', 'not_an_action', null, '',
  ];
  const ALL_TRANSITION_ACTIONS = [...new Set(TYPES.flatMap(t => T.transitionsForType(t).map(x => x.action)))];
  const ACTIONS = [...new Set([...REPRESENTATIVE_ACTIONS, ...ALL_TRANSITION_ACTIONS])];
  check(`[X0b] 动作样本含四类 transitionsForType 全部 ${ALL_TRANSITION_ACTIONS.length} 个具名动作（assign 等在内），共 ${ACTIONS.length} 个样本`,
    ALL_TRANSITION_ACTIONS.includes('assign') && ALL_TRANSITION_ACTIONS.every(a => ACTIONS.includes(a)), ALL_TRANSITION_ACTIONS);
  // [codex 637 L-1] 管理员出口集合独立全等（守卫导出的常量，不是测试自己复述的第二份）
  check('[X0c] ADMIN_ONLINE_FAULT_EXIT_ACTIONS 全等 [hold, void]', deepEq(G.ADMIN_ONLINE_FAULT_EXIT_ACTIONS, ['hold', 'void']), G.ADMIN_ONLINE_FAULT_EXIT_ACTIONS);
  // [预筛 L-1] 目标族白名单全等：ADMIN_TRANSITION 整条数组等于现值（不含 ONLINE_FAULT），ONLINE_FAULT 恰为三族
  check('[X0d] ALLOWED_TARGET_FAMILIES.ADMIN_TRANSITION 全等 [INTAKE, D_PRE, DEV, VERIFY, NONRELEASE_TERMINAL, RELEASE]（不含 ONLINE_FAULT）',
    deepEq(G.ALLOWED_TARGET_FAMILIES.ADMIN_TRANSITION, ['INTAKE', 'D_PRE', 'DEV', 'VERIFY', 'NONRELEASE_TERMINAL', 'RELEASE']), G.ALLOWED_TARGET_FAMILIES.ADMIN_TRANSITION);
  check('[X0e] ALLOWED_TARGET_FAMILIES.ONLINE_FAULT 全等 [ONLINE_FAULT, RELEASE, DEV]',
    deepEq(G.ALLOWED_TARGET_FAMILIES.ONLINE_FAULT, ['ONLINE_FAULT', 'RELEASE', 'DEV']), G.ALLOWED_TARGET_FAMILIES.ONLINE_FAULT);
  const ACTION_KINDS = [null, 'publish', 'hotfix', 'execute'];
  const permitted = (routeKind, action) =>
    (routeKind === 'ONLINE_FAULT' && ['online_fault_cancel', 'online_fault_excluded', 'online_fault_fix'].includes(action))
    || (routeKind === 'ADMIN_TRANSITION' && ['hold', 'void'].includes(action));
  let matrixRows = 0; let matrixBad = []; let allowedSeen = [];
  for (const type of TYPES) {
    for (const routeKind of ROUTE_KINDS) {
      for (const action of ACTIONS) {
        for (const actionKind of ACTION_KINDS) {
          for (const after of T.ALLOWED_STATUSES[type]) {
            matrixRows++;
            const r = call({ routeKind, action, actionKind, issueType: type, before: OF, after, ...ROSTER_OK });
            if (permitted(routeKind, action)) {
              // 放行组合：是否最终 ok 取决于 after 是否合法；不在白名单里的拒绝信息不该是出口白名单消息
              if (isOk(r)) allowedSeen.push(`${type}|${routeKind}|${action}|${actionKind}|${after}`);   // [codex 637 M-2] 键含 actionKind
              else if (!(is409(r) || is400(r)) || msg(r).includes(MSG_EXIT)) matrixBad.push(`permitted-but-exit-msg ${type}|${routeKind}|${action}|${actionKind}|${after}: ${msg(r)}`);
            } else if (!(is409(r) && msg(r).includes(MSG_EXIT))) {
              matrixBad.push(`not-permitted-but-not-exit ${type}|${routeKind}|${action}|${actionKind}|${after}: ${JSON.stringify(r)}`);
            }
          }
        }
      }
    }
  }
  check(`[X1] 出口白名单矩阵 ${matrixRows} 行：白名单外一律 409 且命中出口白名单消息；白名单内不被出口白名单拦`, matrixBad.length === 0, matrixBad.slice(0, 5));
  // 最终放行的 (type,routeKind,action,actionKind,after) 恰好是这几组：四类型 × { ONLINE_FAULT cancel→已上线, excluded→已上线, fix→DEV 态,
  //   ADMIN hold→已暂缓, ADMIN void→已作废 }，且 actionKind 只能是 null——守卫对非 RELEASE routeKind 传非空 actionKind 一律 409
  //   （status-transition-guard.js「actionKind 只应在 RELEASE 出现」段），所以三个非空 actionKind 不会出现在放行集合里（旧注释写
  //   「其他 actionKind 重复放行、去重后 20 个」是错的，键又丢了 actionKind，非空 actionKind 被额外放行时也看不出来）。
  const allowedUniq = [...new Set(allowedSeen)].sort();
  const expectedAllowed = [];
  for (const type of TYPES) {
    expectedAllowed.push(`${type}|ONLINE_FAULT|online_fault_cancel|null|已上线`);
    expectedAllowed.push(`${type}|ONLINE_FAULT|online_fault_excluded|null|已上线`);
    expectedAllowed.push(`${type}|ONLINE_FAULT|online_fault_fix|null|${devOf(type)}`);
    expectedAllowed.push(`${type}|ADMIN_TRANSITION|hold|null|已暂缓`);
    expectedAllowed.push(`${type}|ADMIN_TRANSITION|void|null|已作废`);
  }
  expectedAllowed.sort();
  check('[X2] before=线上异常 时最终放行的组合（键含 actionKind）恰为 5 类 × 4 类型 = 20，actionKind 全为 null（全等）', JSON.stringify(allowedUniq) === JSON.stringify(expectedAllowed), { got: allowedUniq.length, extra: allowedUniq.filter(x => !expectedAllowed.includes(x)), missing: expectedAllowed.filter(x => !allowedUniq.includes(x)) });
  // 退出消息本身：点名了出口动作
  {
    const r = call({ routeKind: 'ADMIN_TRANSITION', action: 'reactivate', actionKind: null, issueType: 'feature', before: OF, after: '待受理', ...ROSTER_OK });
    check('[X3] ADMIN reactivate 线上异常→待受理 → 409 且消息点名出口动作', is409(r) && msg(r).includes('online_fault_cancel') && msg(r).includes('hold / void'), r);
  }
  // 出口白名单位于 routeKind / issueType 校验之后：未知 routeKind / issueType 仍走原有消息
  {
    const r1 = call({ routeKind: 'NOPE', action: 'hold', actionKind: null, issueType: 'feature', before: OF, after: '已暂缓' });
    check('[X4] 未知 routeKind 仍报「未知 routeKind」（出口白名单不抢先）', is409(r1) && msg(r1).includes('未知 routeKind'), r1);
    const r2 = call({ routeKind: 'ADMIN_TRANSITION', action: 'hold', actionKind: null, issueType: 'nope', before: OF, after: '已暂缓' });
    check('[X5] 未知 issue_type 仍报「未知 issue_type」', is409(r2) && msg(r2).includes('未知 issue_type'), r2);
  }
  // [X6] codex 637 M-2：五类合法出口（ONLINE_FAULT 的 cancel / excluded / fix + 管理员 hold / void）各传三个非空 actionKind → 409。
  //   正例（actionKind=null）在 [X2] 钉死；这里钉死「非空 actionKind 不会被额外放行」。
  {
    const legalExits = [];
    for (const type of TYPES) {
      legalExits.push({ type, routeKind: 'ONLINE_FAULT', action: 'online_fault_cancel', after: '已上线' });
      legalExits.push({ type, routeKind: 'ONLINE_FAULT', action: 'online_fault_excluded', after: '已上线' });
      legalExits.push({ type, routeKind: 'ONLINE_FAULT', action: 'online_fault_fix', after: devOf(type) });
      legalExits.push({ type, routeKind: 'ADMIN_TRANSITION', action: 'hold', after: '已暂缓' });
      legalExits.push({ type, routeKind: 'ADMIN_TRANSITION', action: 'void', after: '已作废' });
    }
    let okNull = 0; const badKinds = [];
    for (const x of legalExits) {
      const base = { routeKind: x.routeKind, action: x.action, issueType: x.type, before: OF, after: x.after, ...ROSTER_OK };
      if (isOk(call({ ...base, actionKind: null }))) okNull++;
      for (const actionKind of ['publish', 'hotfix', 'execute']) {
        const r = call({ ...base, actionKind });
        if (!(is409(r) && msg(r).includes('不应传 actionKind'))) badKinds.push(`${x.type}|${x.routeKind}|${x.action}|${actionKind}: ${JSON.stringify(r)}`);
      }
    }
    check(`[X6] 五类合法出口 × 四类型 = ${legalExits.length} 个组合：actionKind=null 全部放行（${okNull}），三个非空 actionKind 全部 409「不应传 actionKind」`, okNull === legalExits.length && badKinds.length === 0, { okNull, bad: badKinds.slice(0, 3) });
  }

  // ══════════════ [R] RESET 对照 ══════════════
  for (const type of TYPES) {
    const rOf = call({ routeKind: 'RESET', action: null, actionKind: null, issueType: type, before: OF, after: OF });
    check(`[R1] ${type} RESET 线上异常→线上异常 → 409 出口白名单`, is409(rOf) && msg(rOf).includes(MSG_EXIT), rOf);
    const rOn = call({ routeKind: 'RESET', action: null, actionKind: null, issueType: type, before: '已上线', after: '已上线' });
    check(`[R2] ${type} RESET 已上线→已上线 照旧放行`, isOk(rOn) && rOn.afterFamily === null, rOn);
    const r3Bad = [];
    let r3Count = 0;
    for (const st of T.ALLOWED_STATUSES[type]) {
      if (st === OF) continue;
      r3Count++;
      const r = call({ routeKind: 'RESET', action: null, actionKind: null, issueType: type, before: st, after: st });
      if (!isOk(r)) r3Bad.push(`${st}→${st}:${JSON.stringify(r)}`);
    }
    check(`[R3] ${type} 除线上异常外全部 ${r3Count} 个已知状态 RESET 同态照旧放行`, r3Bad.length === 0 && r3Count === T.ALLOWED_STATUSES[type].length - 1, r3Bad);
    const rMix = call({ routeKind: 'RESET', action: null, actionKind: null, issueType: type, before: '已上线', after: OF });
    check(`[R4] ${type} RESET 已上线→线上异常（不同态）→ 409（RESET 要求 before===after）`, is409(rMix) && msg(rMix).includes('RESET 不改主状态'), rMix);
  }

  // ══════════════ [G] 进入门 ══════════════
  for (const type of TYPES) {
    for (const [label, edge] of [['report', EXPECTED_EDGES[0]], ['resume', EXPECTED_EDGES[1]]]) {
      const r0 = call(edgeInput(type, edge, ROSTER_EMPTY));
      check(`[G1] ${type} ${label} 在册=0 → 400 且是线上异常进入门的消息`, is400(r0) && msg(r0).includes(MSG_ENTER) && !msg(r0).includes(MSG_RELEASE_GATE), r0);
      const r1 = call(edgeInput(type, edge, ROSTER_PENDING));
      check(`[G2] ${type} ${label} 有 pending → 400 且是线上异常进入门的消息`, is400(r1) && msg(r1).includes(MSG_ENTER), r1);
      const r2 = call({ ...edgeInput(type, edge), rosterActiveCount: undefined, rosterAllComplete: undefined });
      check(`[G3] ${type} ${label} 不传花名册参数 → 400（fail-closed）`, is400(r2) && msg(r2).includes(MSG_ENTER), r2);
      const r3 = call({ ...edgeInput(type, edge), rosterAllComplete: 'true' });
      check(`[G4] ${type} ${label} rosterAllComplete 非布尔 true → 400`, is400(r3) && msg(r3).includes(MSG_ENTER), r3);
      const r4 = call(edgeInput(type, edge, ROSTER_OK));
      check(`[G5] ${type} ${label} 在册≥1 且全员完成 → 放行`, isOk(r4), r4);
    }
    // 回已上线两条边：照常走 RELEASE 门（消息是 RELEASE 门的，不是线上异常门的）
    for (const edge of [EXPECTED_EDGES[2], EXPECTED_EDGES[3]]) {
      const r = call(edgeInput(type, edge, ROSTER_EMPTY));
      check(`[G6] ${type} ${edge.action} 在册=0 → 400 RELEASE 门（不是线上异常门）`, is400(r) && msg(r).includes(MSG_RELEASE_GATE) && !msg(r).includes(MSG_ENTER), r);
      // [codex 637 L-2] 在册人数充足但有 pending：RELEASE 门要求全员完成，不是只查人数
      const rp = call(edgeInput(type, edge, ROSTER_PENDING));
      check(`[G6b] ${type} ${edge.action} 在册=2 但有 pending → 400 且命中 RELEASE 门（不是只查人数）`, is400(rp) && msg(rp).includes(MSG_RELEASE_GATE) && !msg(rp).includes(MSG_ENTER), rp);
    }
    // 开始修复：照常走 DEV 门（只要求在册≥1，不要求全员完成）
    const fix = EXPECTED_EDGES[4];
    const rf0 = call(edgeInput(type, fix, ROSTER_EMPTY));
    check(`[G7] ${type} fix 在册=0 → 400 DEV 门`, is400(rf0) && msg(rf0).includes(MSG_DEV_GATE), rf0);
    const rf1 = call(edgeInput(type, fix, ROSTER_PENDING));
    check(`[G8] ${type} fix 在册≥1 即便有 pending → 放行（DEV 门不要求全员完成）`, isOk(rf1), rf1);
  }

  // ══════════════ [U] resume 显式拒绝 ══════════════
  for (const type of TYPES) {
    const r = call({ routeKind: 'ADMIN_TRANSITION', action: 'resume', actionKind: null, issueType: type, before: '已暂缓', after: OF, ...ROSTER_OK });
    check(`[U1] ${type} ADMIN_TRANSITION resume 已暂缓→线上异常 → 409 显式拒绝消息（不是第②层白名单消息）`,
      is409(r) && msg(r).includes(MSG_RESUME_EXPLICIT) && !msg(r).includes(MSG_TIER2), r);
    const r2 = call({ routeKind: 'ONLINE_FAULT', action: 'resume', actionKind: null, issueType: type, before: '已暂缓', after: OF, ...ROSTER_OK });
    check(`[U2] ${type} ONLINE_FAULT resume 已暂缓→线上异常 → 放行（正路）`, isOk(r2) && r2.afterFamily === 'ONLINE_FAULT', r2);
    // 同一动作恢复到其他活跃态不受影响
    const holdFrom = T.transitionsForType(type).find(t => t.action === 'hold').from.filter(s => s !== OF);
    const u3Bad = [];
    for (const after of holdFrom) {
      const r3 = call({ routeKind: 'ADMIN_TRANSITION', action: 'resume', actionKind: null, issueType: type, before: '已暂缓', after, ...ROSTER_OK });
      if (!isOk(r3)) u3Bad.push(`已暂缓→${after}:${JSON.stringify(r3)}`);
    }
    check(`[U3] ${type} ADMIN resume 已暂缓→原 hold.from 各 ${holdFrom.length} 个活跃态（不含线上异常）照旧放行`, u3Bad.length === 0 && holdFrom.length > 0, u3Bad);
  }

  // ══════════════ [N] 否定 ══════════════
  for (const type of TYPES) {
    // ADMIN_TRANSITION 不能以任何动作写进线上异常（遍历全部动作 × 全部合法 before）
    const adminActions = [...new Set(T.transitionsForType(type).map(t => t.action)), 'hold', 'resume', 'void', 'not_an_action', 'online_fault_report', 'online_fault_fix'];
    let leak = [];
    for (const action of adminActions) {
      for (const before of T.ALLOWED_STATUSES[type]) {
        const r = call({ routeKind: 'ADMIN_TRANSITION', action, actionKind: null, issueType: type, before, after: OF, ...ROSTER_OK });
        if (isOk(r)) leak.push(`${action}:${before}→${OF}`);
      }
    }
    check(`[N1] ${type} ADMIN_TRANSITION 任何动作 × 任何来源都写不进线上异常`, leak.length === 0, leak);
    // 其余非 ONLINE_FAULT routeKind 同样写不进线上异常
    let leak2 = [];
    for (const routeKind of ROUTE_KINDS) {
      if (routeKind === 'ONLINE_FAULT') continue;
      for (const action of ACTIONS) {
        for (const actionKind of ACTION_KINDS) {
          for (const before of [null, ...T.ALLOWED_STATUSES[type]]) {
            const r = call({ routeKind, action, actionKind, issueType: type, before, after: OF, ...ROSTER_OK });
            if (isOk(r)) leak2.push(`${routeKind}|${action}|${actionKind}|${before}`);
          }
        }
      }
    }
    check(`[N2] ${type} 除 ONLINE_FAULT 外的 routeKind 都写不进线上异常`, leak2.length === 0, leak2.slice(0, 5));
    // ONLINE_FAULT 路由传非五动作 → 409 动作消息
    const n3Actions = ['hold', 'void', 'accept', 'submit', 'reactivate', 'overdue_hold', 'create', 'not_an_action', null, ''];
    const n3Bad = [];
    for (const action of n3Actions) {
      const r = call({ routeKind: 'ONLINE_FAULT', action, actionKind: null, issueType: type, before: '已上线', after: OF, ...ROSTER_OK });
      if (!(is409(r) && msg(r).includes(MSG_ACTION))) n3Bad.push(`action=${JSON.stringify(action)}:${JSON.stringify(r)}`);
    }
    check(`[N3] ${type} ONLINE_FAULT 路由传非五动作（${n3Actions.length} 种）全部 409 且命中动作消息`, n3Bad.length === 0 && n3Actions.length === 10, n3Bad);
    // 边表以外的目标族：ONLINE_FAULT 路由不能写别的族（如待受理 / 已作废）
    const n4Bad = [];
    let n4Count = 0;
    for (const after of T.ALLOWED_STATUSES[type]) {
      if (['已上线', OF, devOf(type)].includes(after)) continue;
      n4Count++;
      const r = call({ routeKind: 'ONLINE_FAULT', action: 'online_fault_cancel', actionKind: null, issueType: type, before: OF, after, ...ROSTER_OK });
      if (!is409(r)) n4Bad.push(`线上异常→${after}:${JSON.stringify(r)}`);
    }
    check(`[N4] ${type} ONLINE_FAULT 路由不能写出边表目标之外的任何状态（${n4Count} 个目标全拒）`, n4Bad.length === 0 && n4Count > 0, n4Bad);
  }
  check('[N5] ADMIN_TRANSITION 的 resume 之外「写已上线」仍被拒（原有口径不变）', is409(call({ routeKind: 'ADMIN_TRANSITION', action: 'close', actionKind: null, issueType: 'feature', before: '已上线', after: '已上线', ...ROSTER_OK })));
  {
    const r = call({ routeKind: 'ADMIN_TRANSITION', action: 'hold', actionKind: null, issueType: 'feature', before: '已上线', after: '已暂缓', ...ROSTER_OK });
    check('[N6] 已上线不在 hold.from：ADMIN hold 已上线→已暂缓 仍 409（无边）', is409(r), r);
  }

  console.log(`\nPASS=${pass} FAIL=${fail}`);
  if (fail > 0) process.exit(1);
  console.log(`[全部通过] ${pass}/${pass} ✓ #252 线上异常 R1c 守卫 / 族 / 转换表验证通过`);
}

try {
  main();
} catch (e) {
  console.error('verify-sys-online-fault-guard 异常退出：', e && e.stack || e);
  process.exit(1);
}

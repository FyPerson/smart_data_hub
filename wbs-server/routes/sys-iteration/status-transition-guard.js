// routes/sys-iteration/status-transition-guard.js — assertMainStatusTransition（C2 交付物①）
//   SSOT = 方案 v2.9 §1 不变量 7（三层组合）+ 开发计划 v2.9 §2.6（routeKind×目标族白名单，联合 SSOT）
//
// ⚠️ C2 范围声明（红线）：本模块**完整实现**全部 routeKind 分支（CREATE/GATE/ADMIN_TRANSITION/RELEASE/RESET），
//   但 C2 只在 index.js 里接线 CREATE（W01 建单）与 GATE（W-GATE）两个调用方——ADMIN_TRANSITION（W07 状态流转
//   端点 /assign /schedule /accept 等）与 RELEASE（发布/hotfix）切换属 C3 范围，本次不改它们的调用路径，
//   只保证本函数自身对这两个 routeKind 的判断逻辑是完整、可独立单测的（verify 脚本对它们做纯函数直调断言，
//   不接 HTTP 端点）。
//
// 三层组合与函数签名的关系（工程取舍说明）：
//   方案 §1 原文"内部按序"①②③，但③"进族门禁"需要活体 roster 数据（在册计数/是否全完成态）——这类数据必须
//   在调用方的同一事务内查询（不变量 8：成员写+选举+门禁+主状态+event 同一事务），一个不接 db 的纯函数无法
//   自己去查。故本函数入参对象在方案原文基础上加两个可选字段 `rosterActiveCount` / `rosterAllComplete`
//   （在册计数 / 是否全员完成态；早期设计曾写作「第 7 参数 rosterInfo {activeCount, allComplete}」，现为单个入参对象里的
//   两个平铺字段，以下方函数签名为准）——调用方在同一事务内查完 roster 后传入；不需要③层的 routeKind/edge 组合
//   （即 after 不落在 SYS_DEV/SYS_VERIFY 族，或本就在该族内的"横向"转移）不必传。①②层保持纯函数、不接 db，
//   可直接单测。三层仍是"同一次调用内按序执行"的组合，只是③层的输入来源从"函数内部查询"改为"调用方传入"，
//   语义不变、只是依赖注入方式不同（避免给一个状态机守卫函数硬绑 db 连接这个新的隐式依赖面）。
'use strict';

const SF = require('./status-families');
const T = require('./transitions');
const OFR = require('./online-fault-rules');   // [#252 R1c] 线上异常五条边的边表（纯数据，守卫与测试共用，不另存第二份）

// 结构化错误——不用 index.js 内的 SysTransitionError（本模块不依赖 index.js，防循环依赖）；
// 调用方 catch 后按 .httpStatus/.code/.message 转换（index.js 的 sendSysTransitionError 已加一段
// duck-typing 兼容，见该函数改动注释）。
class MainStatusGuardError extends Error {
  constructor(httpStatus, code, message) {
    super(message);
    this.name = 'MainStatusGuardError';
    this.httpStatus = httpStatus;
    this.code = code;
  }
}

// ⭐ [C9 无 commit 单验收直翻·方案 v1.7 §10.1（四订）] 新增第 6 种 routeKind：NO_COMMIT_ONLINE。
//   **裁定（用户 2026-08-07·选项 A）**：C9 本质是给「进已上线」新增了一条合法入口，守卫的职责是
//   **枚举并约束它**，而不是假装它不存在。三条备选里：放宽 ADMIN_TRANSITION 的 RELEASE 分支会让任何
//   admin 具名边都可能溜进已上线（防线变弱）；让 accept 端点自持事务绕开守卫更坏（等于承认存在第三条
//   无人看管的入口）。显式 routeKind 的好处是"进已上线共几条边"永远一眼可数、可审计。
//   自此「进已上线」= **两条明示入口**：RELEASE（批次发布/hotfix/execute）+ NO_COMMIT_ONLINE（免上线直翻）。
//   [预筛 LOW-3·组 B·SB2 追记] 上一句已过期——本文件下方 [48] 又新增第 7 种 routeKind FAST_RELEASE_DIRECT，
//   「进已上线」现为**三条明示入口**：RELEASE + NO_COMMIT_ONLINE + FAST_RELEASE_DIRECT（先行上线直上）。
//   不回改上一句原文（保留沿革记录本身的准确性——那句在写下时确实是对的），只在此追记当前事实，避免
//   读者以为"两条"是最新状态。
//   [codex 384 预筛 LOW-1 追记] 上面这条追记本身也已过期——本文件下方第 7 种 routeKind 已从
//   FAST_RELEASE_DIRECT 原地改名为 **FAST_RELEASE_CONFIRM**（S3·§4-4b，边形状同步重写：before 从 DEV 态
//   改为待验证，action 从 'submit' 改为 'fast_release_exec_confirm'——不再是"直上"，是"两步化确认翻牌"，
//   见该 routeKind 定义处完整改名论证）。「进已上线」仍是三条明示入口，只是第三条的名字和走法已换：
//   RELEASE + NO_COMMIT_ONLINE + FAST_RELEASE_CONFIRM（先行上线执行确认翻牌）。同样不回改上面两句
//   （各自在写下时均准确），本段落存在的目的就是持续追记"当前事实"，这次连自己上一条追记都需要更新，
//   如实记录，不因"这段本来就是干这个的"而特殊豁免自查。
//   ⚠️ 红线核对：方案 §10.1 点名的 `_publishReleaseCoreInTxn` 与 R-GATE **零触碰**——本改动只在守卫里
//     多认一条边的形状，不进批次链路任何一行（红线澄清见方案 v1.7 四订修订记录）。
//   ⚠️ **分工边界（本文件是静态形状层）**：守卫只校验"边的形状"——谁（routeKind）、什么动作（action）、
//     从哪到哪（before→after）、目标族是否许可、进族 roster 门。C9 的**准入四条件**（active commit=0 /
//     无 active 批次关联 / 状态 CAS / 删光留痕）全部是**活体数据判定**，在引擎的 sysBeginImmediate 事务内
//     由 `evaluateNoCommitDirectOnline` 完成，**不在本文件**。本文件拿不到也不该拿 commits/releases 表——
//     混进来会让守卫从"形状约束"退化成"业务逻辑第二实现"，两处判据必然漂移。
// ⭐ [组 B·SB2·先行上线 submit 直上·方案 v1.3 §3.2·**已随 S2 拆直上分支废弃**] 曾新增第 7 种 routeKind：
//   FAST_RELEASE_DIRECT（submit direct_release=true 时「处理中」DEV 族跳过验证/上线安排直接进「已上线」）。
//   该分支已随两步化方案 §4-2「整体替代」拆除（S2-2），FAST_RELEASE_DIRECT 曾一度是零调用点的死代码。
// ⭐⭐ [S3·§4-4b·codex 384 论证=改名/复用] 现场调查结论：`FAST_RELEASE_DIRECT` 与本批新增的 confirm
//   翻牌边**形状不同**（旧 before=DEV 态，新 before=待验证）但**血缘/立法精神完全同源**——都是"先行上线"
//   这同一条业务功能线在「进已上线」这件事上的专属入口，都遵循 C9 那次的裁定精神（新增一条边就显式登记
//   一个 routeKind，不悄悄放宽 ADMIN_TRANSITION、不让端点自持事务绕开守卫）。三个候选方案比较：
//     ①扩 NO_COMMIT_ONLINE 兼容第二个 action——**否决**：NO_COMMIT_ONLINE 与 FAST_RELEASE_DIRECT 建立
//       之初就各自"只服务一条边"（两处头部注释原话），是本文件既定的"一 routeKind = 一边 = 一 action"
//       设计原则；C9 的 accept×待验证→已上线 与两步化的 confirm×待验证→已上线 虽 SHAPE 相同，业务准入
//       判据/引擎实现完全独立（C9 靠 evaluateNoCommitDirectOnline 四条件、两步化靠先行上线执行人集合
//       全员 done），混进同一 routeKind 会让"这条边到底服务谁"变得依赖 action 值二次分支，破坏该原则；
//     ②整体删除 FAST_RELEASE_DIRECT + 新增第 8 种 routeKind——可行但舍近求远：这条"先行上线专属入口"
//       槽位血缘对得上，删了再造一个新名字反而丢失"进已上线共几条边"的沿革记录连续性；
//     ③**采纳：原地改名 + 重写边校验/action 约束**——槽位保留（仍是"第 7 种"），旧边（DEV 态→已上线，
//       action='submit'）已死、新边（待验证→已上线，action='fast_release_exec_confirm'）接管同一槽位，
//       ROUTE_KINDS 数组条目数不变，"进已上线入口计数"的沿革记录得以延续（只是这一条入口换了具体走法）。
//   新名 `FAST_RELEASE_CONFIRM`：不再叫"DIRECT"（不再是"直接跳过"语义，两步化的核心正是"不再直接"——
//   先挂牌再由值班执行人确认），改叫"CONFIRM"精确对应新机制的动作本质（执行人确认后触发翻牌）。
// ⭐ [超期自动暂缓 方案 v1.5 §五第 6 点] 第 8 种 routeKind：OVERDUE_HOLD——后台扫描的自动暂缓，只服务一条边
//   「待验证 / 待上线 → 已暂缓」、action 恒 'overdue_hold'。按「一个 routeKind 对应一条边」的惯例单独登记，
//   不放宽 ADMIN_TRANSITION（ADMIN_TRANSITION 反向拒绝 action='overdue_hold'，见该分支）。
// ⭐ [#252 线上异常 R1c·方案 v1.6 §5.1] 第 9 种 routeKind：ONLINE_FAULT——只认五条边（边表见 online-fault-rules.js：
//   登记 / 恢复进线上异常、取消 / 自动排除回已上线、开始修复进开发态），其余一律 409；同样不放宽 ADMIN_TRANSITION。
const ROUTE_KINDS = ['CREATE', 'ADMIN_TRANSITION', 'GATE', 'RELEASE', 'RESET', 'NO_COMMIT_ONLINE', 'FAST_RELEASE_CONFIRM', 'OVERDUE_HOLD', 'ONLINE_FAULT'];
const RELEASE_ACTION_KINDS = ['publish', 'hotfix', 'execute'];
// [#252 R1c·方案 §5.1 出口白名单] before=线上异常时 ADMIN_TRANSITION 只放行的两个动作：暂缓（现有 hold，from 已补线上异常）、
//   作废（现有 void，from:'*'）。不在边表里（边表只管 ONLINE_FAULT 路由的五条边）。
const ADMIN_ONLINE_FAULT_EXIT_ACTIONS = ['hold', 'void'];

// 白名单外 / 边非法 / 未知状态 → 409（状态机排他冲突，方案 §10）。
function reject409(msg) { throw new MainStatusGuardError(409, 'GATE_INVARIANT', msg); }
// 进族门禁（roster 不满足）→ 400（请求破坏门禁不变量，方案 §10：进族零在册 = 400 一例）。
function reject400(msg) { throw new MainStatusGuardError(400, 'GATE_INVARIANT', msg); }

// routeKind → 允许的「目标基础族」白名单（开发计划 v2.9 §2.6 表，联合 SSOT）。RESET 不改主状态，不在此列。
const ALLOWED_TARGET_FAMILIES = {
  // 【历史规则·已不再成立，保留以说明沿革】受理排期改造 §9/§B 时期：CREATE 可落
  //   INTAKE(待受理)/D_PRE(待指派/待处理)/DEV(A 路径 assign)。
  //   角色权限重构 C2.5（方案 v1.9 §4-C2.5）一度令 CREATE 只落预沟通族(变更流) 或 INTAKE(bug)、
  //   ADMIN_TRANSITION 加预沟通族（reactivate/issue_reject/"预沟通通过"三条边进出该族）——
  //   **C2.5 已随方案 v2.1 撤销**，该族随之从两个白名单里整体移除；CREATE 的合法落态
  //   收敛回单值 INTAKE（全类型恒落「待受理」），ADMIN_TRANSITION 不再需要该族。
  //   ADMIN_TRANSITION 加 INTAKE——intake_accept/return/resubmit/change_intake_mode/reactivate 可进出 INTAKE 态（受理门流转）。
  // ⭐ **CREATE 同批去掉 D_PRE / DEV（codex Round-C 审 LOW·采纳）**：①层收敛为单值后，CREATE 的落态
  //   只可能是 INTAKE，D_PRE/DEV 已不可达。①层虽已拦住、留着不构成绕过，
  //   但白名单是"这个 routeKind 允许写进哪些族"的**声明**，与实现不符就会误导下一个人以为 CREATE 还能进开发态。
  CREATE: ['INTAKE'],
  // [工期对接测试与风险等级拆分 方案 v1.1 §3.0/C0 §D 层2·C4] 加 LIAISON_TEST——runWGate 现会把 feature
  //   单从 DEV 送进 LIAISON_TEST（⑦ 正常通过测试段准入）或从 LIAISON_TEST 弹回 DEV（脏数据防御分支，
  //   §3.1 点4）。improvement/bug 的 LIAISON_TEST 族恒空数组（status-families.js），afterFamily 永远不
  //   会对它们解析出 'LIAISON_TEST'，故本条加宽对 improvement/bug 零副作用——白名单只是"允许写入"，
  //   不代表"一定会用到"。
  GATE: ['DEV', 'LIAISON_TEST', 'VERIFY'],
  ADMIN_TRANSITION: ['INTAKE', 'D_PRE', 'DEV', 'VERIFY', 'NONRELEASE_TERMINAL', 'RELEASE'],
  RELEASE: ['RELEASE'],
  // [C9·§10.1] 免上线直翻只写「已上线」，而「已上线」归属 RELEASE 族（status-families.js
  //   SYS_RELEASE_STATUSES=['待上线','已上线']）——故目标族白名单与 RELEASE 相同。族相同不等于边相同：
  //   两者的 before 不同（RELEASE=待上线 / NO_COMMIT_ONLINE=待验证），由 ① 层各自的边校验分开钉死。
  NO_COMMIT_ONLINE: ['RELEASE'],
  // [S3·改名自 FAST_RELEASE_DIRECT] 先行上线执行确认翻牌同样只写「已上线」，同归 RELEASE 族——与
  //   NO_COMMIT_ONLINE 族相同、边不同：before 现为「待验证」（与 NO_COMMIT_ONLINE 相同），区分点在于
  //   action 名与业务准入判据（本 routeKind 靠先行上线执行人集合全员 done，非 evaluateNoCommitDirectOnline
  //   四条件），由 ① 层单独钉死。
  FAST_RELEASE_CONFIRM: ['RELEASE'],
  // [超期自动暂缓 §五第 6 点] 自动暂缓只写「已暂缓」，「已暂缓」归 D_PRE 族（status-families.js）。
  OVERDUE_HOLD: ['D_PRE'],
  // [#252 R1c·方案 v1.6 §5.1] 线上异常五条边的目标族：登记 / 恢复 → ONLINE_FAULT，取消 / 自动排除 → RELEASE（已上线，
  //   照常过 RELEASE 进族门），开始修复 → DEV（照常过 DEV 进族门）。ADMIN_TRANSITION 的白名单**不加** ONLINE_FAULT。
  ONLINE_FAULT: ['ONLINE_FAULT', 'RELEASE', 'DEV'],
};

// H1（91 号审）：RELEASE 的 action×actionKind 合法配对（开发计划 §2.5——publish=变更流 publish 动作／
//   hotfix=bug execute-release mode=hotfix／execute=bug execute-release mode=publish）。不在此表内的组合
//   一律拒绝（防调用方传错配对，如 action='publish' 却传 actionKind='hotfix'）。
const RELEASE_ACTION_ACTIONKIND_PAIRS = {
  publish: ['publish'],
  'execute-release': ['hotfix', 'execute'],
};

/**
 * assertMainStatusTransition —— 不变量 7 三层组合的统一入口。
 * @param {object} p
 * @param {'CREATE'|'ADMIN_TRANSITION'|'GATE'|'RELEASE'|'RESET'|'NO_COMMIT_ONLINE'|'FAST_RELEASE_CONFIRM'|'OVERDUE_HOLD'|'ONLINE_FAULT'} p.routeKind
 * @param {string|null} p.action - CREATE 固定 'create'；ADMIN_TRANSITION 传 findTransition 解析出的具名 action
 *   （accept/resume/schedule/close/...）；RELEASE 传实际 action（publish/execute-release，供上层记录，本函数
 *   校验用 actionKind 不用这个字段）；GATE 恒 null，本函数强制校验其为 null（合成边，无统一动作码）；
 *   OVERDUE_HOLD 恒 'overdue_hold'（ADMIN_TRANSITION 反过来拒绝 'overdue_hold'）。
 * @param {'publish'|'hotfix'|'execute'|null} p.actionKind - 仅 RELEASE 必填三值枚举，其余 routeKind 必须为 null。
 * @param {string} p.issueType
 * @param {string|null} p.before - CREATE 专属 null；其余 routeKind 必须是该 issueType 的已知状态。
 * @param {string} p.after - 目标状态，必须是该 issueType 的已知状态。
 * @param {number} [p.rosterActiveCount] - 进族门禁③层用：当前在册（含即将生效的写入，同事务内查）计数。
 * @param {boolean} [p.rosterAllComplete] - 进族门禁③层用：在册是否全员完成态（无 pending）。
 *   H1（对抗审 2026-07-17 引入·95 号复审收口为完整版）：afterFamily=SYS_RELEASE（ADMIN_TRANSITION 的
 *   accept/resume 两条具名边进「待上线」／RELEASE 的 publish/hotfix/execute 进「已上线」）**同等**复用本参数
 *   校验「在册≥1 ∧ 全员完成态」——不再区分 routeKind（C0 reset 脚本已改为按族区分回填，RELEASE 族单不再被
 *   置成全 pending，见该门禁分支注释）。
 * @returns {{ ok: true, afterFamily: string|null }}
 * @throws {MainStatusGuardError}
 */
function assertMainStatusTransition(p) {
  const { routeKind, action, actionKind, issueType, before, after, rosterActiveCount, rosterAllComplete } = p || {};

  if (!ROUTE_KINDS.includes(routeKind)) reject409(`未知 routeKind: ${routeKind}`);
  if (!SF.isKnownIssueType(issueType)) reject409(`未知 issue_type: ${issueType}（族外，不变量 7 ②层）`);

  // ── [#252 线上异常 R1c·方案 v1.6 §5.1「出口白名单」(612 M-1)] before 属 ONLINE_FAULT 族时统一收口，只放行两类：
  //   ① routeKind=ONLINE_FAULT 且 action ∈ 边表里以线上异常为来源的三个动作（取消 / 自动排除 / 开始修复）；
  //   ② routeKind=ADMIN_TRANSITION 且 action ∈ {hold, void}（暂缓走现有 hold、作废走现有 from:'*' 的 void，不另设边）。
  //   其余任何 routeKind、任何动作，只要来源是线上异常，一律 409。
  //   ⚠️ 位置：routeKind 与 issue_type 校验之后、RESET 提前返回之前（F11）——语义是「线上异常不接受 RESET」：
  //     before=after=线上异常的 RESET 也 409；其余已知状态的 RESET 契约不变（634 M-2）。
  //   各 routeKind 本身拿不到 before=线上异常（OVERDUE_HOLD 要求 before 属 overdue_hold.from、RELEASE 要求待上线、
  //   GATE 只认三族、CREATE 要求为空），本段是纵深防御；真实暴露面是 ADMIN_TRANSITION 的 void（from:'*'）与补了
  //   来源的 hold。before 为空（CREATE）时 isInFamily 对 null 返回 false，不受影响。
  if (SF.isInFamily(issueType, before, 'ONLINE_FAULT')) {
    const exitByOnlineFault = routeKind === 'ONLINE_FAULT' && OFR.onlineFaultExitActions().includes(action);
    const exitByAdmin = routeKind === 'ADMIN_TRANSITION' && ADMIN_ONLINE_FAULT_EXIT_ACTIONS.includes(action);
    if (!exitByOnlineFault && !exitByAdmin) {
      reject409(`来源为线上异常只允许 ONLINE_FAULT 路由的 ${OFR.onlineFaultExitActions().join(' / ')}，或管理员流转的 ${ADMIN_ONLINE_FAULT_EXIT_ACTIONS.join(' / ')}；实际 routeKind=${routeKind} action=${action}（出口白名单）`);
    }
  }

  // RESET（H1·91 号审 fail-closed 收口）：一次性例外，本身不改主状态——C0 重置脚本走内联实现，不调用本函数
  //   （当前无调用方，本分支仅为白名单完整性保留）。既然"不改主状态"，唯一合法输入形状=before/after 均为该
  //   issueType 已知状态且相等、action/actionKind 均不传——任何偏离都 fail-closed 拒绝，不再无条件放行。
  if (routeKind === 'RESET') {
    if (action !== null && action !== undefined) reject409('RESET routeKind 不应传 action');
    if (actionKind !== null && actionKind !== undefined) reject409('RESET routeKind 不应传 actionKind');
    const allowed = T.ALLOWED_STATUSES[issueType] || [];
    if (!allowed.includes(before) || !allowed.includes(after)) reject409(`RESET 要求 before/after 均为已知状态，实际 before=${before} after=${after}`);
    if (before !== after) reject409(`RESET 不改主状态，要求 before===after，实际 before=${before} after=${after}`);
    return { ok: true, afterFamily: null };
  }

  // GATE 的 action 恒 null（合成边）；其余 routeKind 必须传 action。
  if (routeKind === 'GATE') {
    if (action !== null && action !== undefined) reject409('GATE routeKind 的 action 必须为 null（合成边，不传不校）');
  } else if (routeKind === 'CREATE') {
    if (action !== 'create') reject409(`CREATE routeKind 的 action 必须固定为 'create'，实际=${action}`);
  } else if (routeKind === 'ADMIN_TRANSITION') {
    if (typeof action !== 'string' || !action) reject409('ADMIN_TRANSITION 必须传 findTransition 解析出的具名 action（resume 亦须传 action="resume"）');
    // [超期自动暂缓 §五第 6 点] 自动暂缓只走 OVERDUE_HOLD——不让它借 ADMIN_TRANSITION 的 findTransition 通用分支放行。
    if (action === 'overdue_hold') reject409('overdue_hold 只能以 OVERDUE_HOLD routeKind 校验（不放宽 ADMIN_TRANSITION）');
  } else if (routeKind === 'OVERDUE_HOLD') {
    if (action !== 'overdue_hold') reject409(`OVERDUE_HOLD routeKind 的 action 必须固定为 'overdue_hold'（本入口只服务"超期自动暂缓"这一条边），实际=${action}`);
  } else if (routeKind === 'ONLINE_FAULT') {
    // [#252 R1c·方案 §5.1 / F10] ONLINE_FAULT 只收边表里的五个 action——传别的一律拒（边表见 online-fault-rules.js）。
    if (!OFR.onlineFaultActions().includes(action)) {
      reject409(`ONLINE_FAULT routeKind 的 action 必须是 ${OFR.onlineFaultActions().join(' / ')} 之一，实际=${action}`);
    }
  } else if (routeKind === 'NO_COMMIT_ONLINE') {
    // [C9] 本 routeKind 只服务一条边，action 恒为 'accept'——传别的一律拒（fail-closed，防调用方误用本
    //   入口给其它动作开后门；"只允许一条边"这条限制在下方 ① 层还会再校一次 before→after，两层都不放松）。
    if (action !== 'accept') reject409(`NO_COMMIT_ONLINE routeKind 的 action 必须固定为 'accept'（本入口只服务"无提交免上线直翻"这一条边），实际=${action}`);
  } else if (routeKind === 'FAST_RELEASE_CONFIRM') {
    // [S3·改名自 FAST_RELEASE_DIRECT] 同 NO_COMMIT_ONLINE 先例，本 routeKind 只服务一条边，action 恒为
    //   'fast_release_exec_confirm'——传别的一律拒（旧边 action='submit' 已随 S2 拆直上分支失效，不再放行）。
    if (action !== 'fast_release_exec_confirm') reject409(`FAST_RELEASE_CONFIRM routeKind 的 action 必须固定为 'fast_release_exec_confirm'（本入口只服务"先行上线执行确认翻牌"这一条边），实际=${action}`);
  } else if (routeKind === 'RELEASE') {
    if (!RELEASE_ACTION_KINDS.includes(actionKind)) {
      reject409(`RELEASE routeKind 必须传合法 actionKind∈{${RELEASE_ACTION_KINDS.join(',')}}，实际=${actionKind}`);
    }
    // H1（91 号审）：action×actionKind 配对校验——仅 publish+publish / execute-release+hotfix /
    //   execute-release+execute 三组合法，其余拒（防调用方传错配对，如 publish+hotfix）。
    const validKinds = RELEASE_ACTION_ACTIONKIND_PAIRS[action];
    if (!validKinds || !validKinds.includes(actionKind)) {
      reject409(`RELEASE action="${action}" 与 actionKind="${actionKind}" 配对非法（仅允许 publish+publish / execute-release+hotfix / execute-release+execute）`);
    }
  }
  // actionKind 只应在 RELEASE 出现，其余 routeKind 传了非 null 视为调用方误用（fail-closed，防调用方把 actionKind
  // 和 action 搞混——两者语义完全不同：action 是具名转移动作，actionKind 是发布的三分类）。
  if (routeKind !== 'RELEASE' && actionKind !== null && actionKind !== undefined) {
    reject409(`routeKind=${routeKind} 不应传 actionKind（仅 RELEASE 使用），实际=${actionKind}`);
  }

  // ── ①动作级 source→target 边校验（H1·91 号审重排：①在②之前，对未知状态/before=null 全定义拒绝——
  //   边校验逻辑本身天然对未知 before/after 值不匹配任何已定义边，故独立于②的已知状态断言也能正确拒绝，
  //   不依赖②预先过滤，SSOT 明定顺序在此落地）→ 求出 afterFamily。──────────
  let afterFamily = null;
  const devStatus = SF.SYS_DEV_STATUSES[issueType][0];       // 单值族（v2.9 §4.0 快照，每 type 恰一个 DEV 态）
  const verifyStatus = SF.SYS_VERIFY_STATUSES[issueType][0]; // 单值族，恒'待验证'
  // [工期对接测试与风险等级拆分 方案 v1.1 §3.0/C0 §D 层2 提醒·C4] LIAISON_TEST 对 improvement/bug 是空数组
  //   （status-families.js），`[0]` 越界会取到 `undefined`——若不显式处理，improvement/bug 的 GATE 边校验
  //   会把 `undefined` 当成一个合法比较目标参与 `before === liaisonTestStatus` 判断，恰好因为真实 status
  //   字符串永不等于 `undefined` 而"侥幸不出错"，但语义含混、容易在未来重构时被误用。显式收窄为 `null`
  //   （非法状态值，不会与任何真实 status 字符串相等），意图更清楚。
  const liaisonTestStatuses = SF.SYS_LIAISON_TEST_STATUSES[issueType] || [];
  const liaisonTestStatus = liaisonTestStatuses.length > 0 ? liaisonTestStatuses[0] : null;

  if (routeKind === 'CREATE') {
    if (before !== null && before !== undefined) reject409('CREATE 边要求 before=null（before=null 只校验 after）');
    // 历史沿革（受理排期改造 §9 → C0 → C2.5 → C2.5 撤销）：create 落态曾由
    //   resolveInitialStatus(type,intake_required) 两分支解析（intake=1→待受理 / intake=0→待指派·待处理），
    //   且建单可串 path A 直置 DEV；C0 焊死受理门后 intake 恒 1、path A/B 端点层关闭；C2.5（v1.9）一度按
    //   type 分流出「待商议」（变更流单独走预沟通段）；**方案 v2.1 撤销 C2.5**，分流逻辑随之删除。
    //   **现状 = 落态由 resolveSysInitialStatusForCreate 单点决定，全类型恒返「待受理」，本分支只认它的返回值。**
    // ⭐ 写读同源（C1+C2 对抗审 F1「两份清单必然漂移」的直接应用）：**改调 resolveSysInitialStatusForCreate**——
    //   guard 不再另存一份"合法初始态集"，落态规则将来再变（加 type、改分流）本处自动跟随。
    // ⭐ **同批收紧（codex C2.5a Round-A 审 HIGH·核实后采纳，v2.1 撤销后依然成立）**：原实现还接受
    //   `resolveInitialStatus(type,0)`（待指派/待处理）与**任意 type** 的 devStatus。C0 之后这两条都没有活调用方：
    //     · `(type,0)` 分支——创建路径恒走统一入口（内部固定 intake=1），没有任何入口再产生「待指派/待处理」落态；
    //     · devStatus——只有 path A/B（建单即指派）直置 DEV，而 C0 在端点层 `INTAKE_WITH_ASSIGN_CONFLICT`
    //       已对**所有** type 拒死（index.js），其 INSERT 分支自注「结构性不可达」。
    //   留着不是"兼容"而是**结构性 fail-open**：本函数是不变量 7 的最后一道防线，哪天某个调用方算错落态传进
    //   '待指派'，feature 就绕过了受理门这道业务控制，而守卫毫无反应。
    //   同族收口先例：C1 的 sysManualNotifyGuard 改显式通道白名单、C2 的 KNOWN_ROLE_GUARDS 默认拒未知值。
    //   ⚠️ **devStatus 例外一并删除（codex Round-C 审 MED·二次采纳）**：留着一个没有活调用方的放行分支，
    //     是对 feature 用一套标准、对 bug 用另一套，不一致。日后若真要恢复"建单即指派"，端点层的
    //     INTAKE_WITH_ASSIGN_CONFLICT 和这里必须同批放开，那本就该是一次有意决策，而不是靠守卫里预留的
    //     后门悄悄生效。
    //   ⇒ CREATE 的合法落态 = **恰好一个值**：resolveSysInitialStatusForCreate(issueType)。
    const initialForCreate = T.resolveSysInitialStatusForCreate(issueType);   // v2.1：全类型恒='待受理'
    if (after === initialForCreate) afterFamily = SF.familyOfStatus(issueType, after);   // INTAKE
    else reject409(`CREATE 边非法：${issueType} null→${after}（唯一合法落态：${initialForCreate}）`);

  } else if (routeKind === 'GATE') {
    // [工期对接测试与风险等级拆分 方案 v1.1 §3.0/C0 §D 层2·C4] 硬编码边扩至 4 条（原只认 dev↔verify 两条，
    //   不改这里 runWGate 一旦要把 feature 单送进「待对接测试」就会在此被 409 拦死）：
    //   · devStatus→verifyStatus：improvement/bug 全员完成正常路径；feature ⑥ 降级跳过测试段直落待验证。
    //   · verifyStatus→devStatus：弹回（全类型，新 pending 成员打破全完成态）。
    //   · devStatus→liaisonTestStatus：feature ⑦ 正常进入待对接测试（liaisonTestStatus 对 improvement/bug
    //     恒为 null，故这两个分支对它们结构性不可达，不会误放行）。
    //   · liaisonTestStatus→devStatus：feature 测试段弹回。原注释曾写"正常业务流程走花名册七写入口 409
    //     挡住新增 pending，此边只在写入口被绕过/直接改库等异常情形下兜底"——**该表述已被推翻**：
    //     `POST /sys-issues/:id/submit/withdraw`（开发撤回提交，2026-09-10 用户拍板放行待对接测试态
    //     撤回，方案 v1.2）是本边的**正常业务来源**——开发在待对接测试态撤回提交时，CAS 把该实例
    //     dev_status 改回 pending，随后同事务重跑 runWGate，命中的正是这一条边（LIAISON_TEST→DEV）。
    //     "脏数据防御分支"的语义仍部分成立（写入口被绕过/直接改库等异常情形下同样会走到这里兜底），
    //     只是不再是唯一来源，故本条边现由两类场景共同覆盖：①正常业务（withdraw）②异常兜底（脏数据）。
    if (before === devStatus && after === verifyStatus) afterFamily = 'VERIFY';
    else if (before === verifyStatus && after === devStatus) afterFamily = 'DEV';
    else if (liaisonTestStatus && before === devStatus && after === liaisonTestStatus) afterFamily = 'LIAISON_TEST';
    else if (liaisonTestStatus && before === liaisonTestStatus && after === devStatus) afterFamily = 'DEV';
    else {
      const extra = liaisonTestStatus ? ` 或 ${devStatus}↔${liaisonTestStatus}` : '';
      reject409(`GATE 边非法：${before}→${after}（仅允许 ${devStatus}↔${verifyStatus}${extra}）`);
    }

  } else if (routeKind === 'ADMIN_TRANSITION') {
    // H1（91 号审）：resume 是 transitions.js 里 to:null 的动态转换（暂缓前活跃态由调用方查 timeline 解析），
    //   必须先于"进 SYS_RELEASE 族特殊限制"与"findTransition 静态边"两个分支单独处理——否则要么被误判成
    //   "旁路动作"拒绝（resume 恢复到 D_PRE/DEV/VERIFY 时，findTransition 分支的 resolvedTo===null 会误拒），
    //   要么只能命中"进待上线"这一种目标（resume 恢复到待上线只是众多可能目标之一，非唯一）。
    if (action === 'resume') {
      if (before !== '已暂缓') reject409(`resume 具名边要求 before=已暂缓，实际=${before}`);
      if (after === '已上线') reject409('resume 不得直接恢复到「已上线」（唯一入口=RELEASE routeKind）');
      // [#252 R1c·方案 §5.1「守卫 resume 分支显式拒绝」F4] hold.from 补了线上异常之后，下面的合法恢复目标集合
      //   （hold.from ∪ overdue_hold.from）会包含它，ADMIN_TRANSITION 恢复到线上异常本来只剩第②层白名单
      //   （ADMIN_TRANSITION 不含 ONLINE_FAULT 族）一道挡；这里在目标集合判断**之前**显式拒绝，消息与第②层的
      //   「routeKind=… 不允许写入目标族=…」不同（测试直接调用守卫、断言命中本条消息，去掉本行必判红，634 L-1）。
      //   恢复到线上异常只能走 ONLINE_FAULT routeKind（引擎在调守卫处按局部量推导，R2 接线）。
      if (after === OFR.ONLINE_FAULT_STATUS) reject409('管理员流转不得恢复到线上异常（应由 ONLINE_FAULT 路由处理）');
      // MED-1（92 号审）：合法恢复目标不是"任意已知状态"——此前实现会误放行 已暂缓（原地空转）/已拒绝/
      //   已作废/已关闭 等非活跃终态（familyOfStatus 只按族分类，不管"是不是暂缓前可能停留的活跃态"）。
      //   "暂缓恢复"的语义只能回到暂缓前的活跃态，唯一权威来源=该 issue_type 的 hold transition 的 from
      //   集合（transitions.js 单一定义，禁在此处硬编码复制第二份"活跃态"清单——写读同源）。
      // ⭐ [超期自动暂缓 方案 v1.5 §十四·R0 第 4 项] 静态集合 = 本类型 hold.from ∪ overdue_hold.from：
      //   自动暂缓于待验证 / 待上线的 bug 单恢复时，目标不在 bug 的 hold.from（只有处理中）里，只认 hold.from
      //   会把它拒掉。本守卫只做静态可达；按暂缓来源分开的目标校验（自动 → overdue_hold.from、手动 → hold.from，
      //   不取并集）在引擎 resolveResumeTargetInTxn。
      const holdTransition = T.transitionsForType(issueType).find(t => t.action === 'hold');
      const overdueHoldTransition = T.transitionsForType(issueType).find(t => t.action === 'overdue_hold');
      const legalResumeTargets = [
        ...((holdTransition && Array.isArray(holdTransition.from)) ? holdTransition.from : []),
        ...((overdueHoldTransition && Array.isArray(overdueHoldTransition.from)) ? overdueHoldTransition.from : []),
      ];
      if (!legalResumeTargets.includes(after)) {
        reject409(`resume 目标「${after}」不在合法恢复态集合内（issue_type=${issueType} 的 hold.from ∪ overdue_hold.from=${JSON.stringify(legalResumeTargets)}）`);
      }
      // resume 的真实目标态由调用方查 timeline 动态解析（"暂缓前处于哪个活跃态"）——本函数拿不到 timeline，
      //   只做静态可达性检查：after 已确认落在 hold.from 白名单内，这里只需求出其所属族（可能是
      //   D_PRE/DEV/VERIFY，也可能是 RELEASE 的"待上线"——hold 的 from 含"待上线"，见 transitions.js）。
      afterFamily = SF.familyOfStatus(issueType, after);
    } else if (SF.isInFamily(issueType, after, 'RELEASE')) {
      // 进 SYS_RELEASE 族的特殊限制（方案 §4.0/§2.6·v2.8 D+82 收口）：进「已上线」永不允许（唯一入口=RELEASE
      //   routeKind）；进「待上线」仅 accept（待验证→待上线）具名边（resume 已在上面单独处理，走不到这里）。
      if (after !== SF.SYS_RELEASE_STATUSES[issueType][0]) {   // SYS_RELEASE_STATUSES[type][0] 恒为"待上线"
        reject409(`ADMIN_TRANSITION 不得直写「已上线」（唯一入口=RELEASE routeKind），实际 after=${after}`);
      }
      if (action !== 'accept') reject409(`进「待上线」仅允许 accept/resume 具名边，实际 action=${action}`);
      if (before !== verifyStatus) reject409(`accept 具名边要求 before=${verifyStatus}，实际=${before}`);
      afterFamily = 'RELEASE';
    } else {
      const transition = T.findTransition(issueType, action, before);
      if (!transition) reject409(`ADMIN_TRANSITION 无此边：type=${issueType} action=${action} from=${before}`);
      // 受理排期改造 §9：dynamicTarget 具名边（reactivate·to=null 但落态由 resolveInitialStatus 动态解析·作用当前单）——
      //   仿 resume：不走"resolvedTo===null→旁路误拒"，只校 after 落在合法初始态集（唯一解）+ 求族。
      // ⭐ 写读同源（与 CREATE 分支同一处修改·C1+C2 对抗审 F1 应用）：reactivate 的落态就是"创建路径落态"
      //   （走同一个 resolveSysInitialStatusForCreate），guard 改调唯一入口，不自存第二份落态规则副本。
      //   ⭐ `resolveInitialStatus(type,0)` 已去掉——reactivate 的落态由 resolveSysInitialStatusForCreate
      //     单点决定，它不可能返回「待指派/待处理」，接受它等于给"复活时绕过受理门直落待指派"留一道守卫层
      //     后门。合法目标收敛为**恰好一个值**。（历史沿革：角色权限重构 C2.5 v1.9 期间曾令变更流复活回
      //     「待商议」重走预沟通段；方案 v2.1 撤销 C2.5 后，全类型复活统一回「待受理」。）
      if (transition.dynamicTarget === 'initial_status' && transition.targetEntity === 'current_issue') {
        const initForCreate = T.resolveSysInitialStatusForCreate(issueType);   // v2.1：全类型恒='待受理'
        if (after !== initForCreate) {
          reject409(`${action} 动态目标「${after}」不是本 type 的创建路径落态（唯一合法值：${initForCreate}）`);
        }
        afterFamily = SF.familyOfStatus(issueType, after);
      } else if (transition.dynamicTarget === 'intake_mode' && transition.targetEntity === 'current_issue') {
        // 受理排期改造 §5.4（codex131-M2 修）：change_intake_mode 切换受理模式·目标态依 before+intake_required+方向动态解析（§5.4 真值表）。
        //   ⚠️ 松校验：C0 阶段 guard 拿不到 intake_required（列未加·算不出开↔关方向），故只校 after ∈ 合法前段态集（INTAKE∪D_PRE 前段·待受理/待修改/待指派/待处理）+ 求族；
        //   完整方向校验（哪个方向落哪个态）留 change_intake_mode 端点事务内（C4）。防"dynamicTarget!=initial_status 掉进 else 被 resolveToStatus→null 误拒为旁路"。
        const intakeStatuses = SF.getFamilyStatuses(issueType, 'INTAKE');                    // 待受理/待修改
        const dPreFrontStatuses = SF.getFamilyStatuses(issueType, 'D_PRE').filter(s => s !== '已暂缓');   // 待指派(变更流)/待处理(bug)·非暂缓
        const legalTargets = [...intakeStatuses, ...dPreFrontStatuses];
        if (!legalTargets.includes(after)) {
          reject409(`change_intake_mode 动态目标「${after}」不在合法前段态集（${legalTargets.join('/')}）`);
        }
        afterFamily = SF.familyOfStatus(issueType, after);
      } else {
        const resolvedTo = T.resolveToStatus(transition, before);
        // resolvedTo===null 表示旁路动作（不改 status，如 estimate/feasibility）——不该以 ADMIN_TRANSITION 主状态
        //   routeKind 调用本函数（旁路动作不算主状态转换）。resume 已在上面单独处理，这里不会再遇到
        //   resolvedTo===undefined 的动态解析情形。
        if (resolvedTo === null) reject409(`action=${action} 是旁路动作（不改 status），不应以 ADMIN_TRANSITION routeKind 校验主状态转换`);
        if (resolvedTo !== undefined && resolvedTo !== after) {
          reject409(`ADMIN_TRANSITION 边解析目标「${resolvedTo}」与传入 after「${after}」不一致`);
        }
        afterFamily = SF.familyOfStatus(issueType, after);
      }
    }

  } else if (routeKind === 'NO_COMMIT_ONLINE') {
    // [C9·§10.1] 唯一合法边：**待验证 → 已上线**（accept 具名动作）。
    //   ⚠️ 注意 before 是「待验证」不是「待上线」——这正是本入口与 RELEASE 的本质差别：批次发布是
    //     "待上线→已上线"（单据先经 accept 落到待上线、再挂批次、批次发布才翻牌）；免上线直翻是
    //     **跳过整个待上线阶段**，验收通过当场从待验证翻到已上线。两条边的 before 不同，故无法（也不该）
    //     复用 RELEASE 分支——它写死了 `before === releaseFromStatus`。
    //   ⚠️ 「跳过待上线」是否违反状态机？不违反：待上线的语义是"等待被安排进上线批次"，而本路径的前提
    //     恰恰是"这单不需要批次"（准入四条件之②在引擎侧已判定无 active 批次关联），停在待上线反而是个
    //     永远等不到下文的悬挂态。
    if (!(before === verifyStatus && after === '已上线')) {
      reject409(`NO_COMMIT_ONLINE 边非法：${before}→${after}（仅允许 ${verifyStatus}→已上线·无提交免上线直翻）`);
    }
    afterFamily = 'RELEASE';
  } else if (routeKind === 'FAST_RELEASE_CONFIRM') {
    // [S3·§4-4b·改名自 FAST_RELEASE_DIRECT] 唯一合法边：该 issueType 的「待验证」→ 已上线。
    //   ⚠️ 边形状已变更（旧版 before=DEV 态，本条已随改名同步重写）：两步化的确认翻牌发生在**验证阶段
    //   结束之后**（花名册全完成→进「待验证」→挂牌→值班执行人全员确认→翻牌），不再是"开发阶段本身
    //   跳过整个验证+上线安排"（那是已死的旧机制）。本条边的 before 现与 NO_COMMIT_ONLINE 相同（均为
    //   verifyStatus），区别是准入判据完全独立（C9 靠 evaluateNoCommitDirectOnline 四条件、本路径靠
    //   先行上线执行人集合全员 done，见共享翻牌内核）——两条边"形状相同、判据不同"，仍需各自 routeKind
    //   独立钉死，不可合并（见文件头本 routeKind 改名论证①"否决扩 NO_COMMIT_ONLINE"）。
    //   调用方（确认端点/共享翻牌内核）已在事务内独立校验 type='bug'（先行上线仅 bug 类，B1 既有拍板），
    //   本文件是"形状层"不重复业务类型判定（同 NO_COMMIT_ONLINE 文件头"业务逻辑不在本文件"的分工声明）。
    if (!(before === verifyStatus && after === '已上线')) {
      reject409(`FAST_RELEASE_CONFIRM 边非法：${before}→${after}（仅允许 ${verifyStatus}→已上线·先行上线执行确认翻牌）`);
    }
    afterFamily = 'RELEASE';
  } else if (routeKind === 'ONLINE_FAULT') {
    // [#252 R1c·方案 §5.1] 唯一合法边 = 边表（online-fault-rules.js）里 action + before + after 三者都对上的那一条：
    //   登记（已上线→线上异常）、恢复（已暂缓→线上异常）、取消 / 自动排除（线上异常→已上线）、开始修复（线上异常→
    //   本类型 DEV 族入口状态，目标按 issueType 解析，DEV 族不是恰好一个状态时规则模块抛错而非静默放行）。
    //   afterFamily 由 SF.familyOfStatus 求得（线上异常→ONLINE_FAULT、已上线→RELEASE、开发中 / 处理中→DEV）。
    if (!OFR.matchOnlineFaultEdge({ action, before, after, issueType })) {
      reject409(`ONLINE_FAULT 边非法：action=${action} ${before}→${after}（issue_type=${issueType}，仅允许边表里的五条边）`);
    }
    afterFamily = SF.familyOfStatus(issueType, after);
  } else if (routeKind === 'OVERDUE_HOLD') {
    // [超期自动暂缓 §五第 6 点] 唯一合法边：本类型 overdue_hold.from（待验证 / 待上线）→ 已暂缓。
    //   from 集合读 transitions.js 的 overdue_hold 条目（写读同源，不在此硬编码第二份）。
    //   目标另外钉死为「已暂缓」（codex 622 LOW）：不只跟着转换表走，转换表里的目标被误改成同族别的状态
    //   （如待指派）时守卫照样拒绝。
    const overdueHoldTransition = T.transitionsForType(issueType).find(t => t.action === 'overdue_hold');
    const overdueFrom = (overdueHoldTransition && Array.isArray(overdueHoldTransition.from)) ? overdueHoldTransition.from : [];
    if (!(overdueFrom.includes(before) && after === '已暂缓' && after === overdueHoldTransition.to)) {
      reject409(`OVERDUE_HOLD 边非法：${before}→${after}（仅允许 ${overdueFrom.join('/') || '(无)'}→已暂缓）`);
    }
    afterFamily = SF.familyOfStatus(issueType, after);
  } else if (routeKind === 'RELEASE') {
    // Step0-2 回填：RELEASE 三 actionKind 边均=待上线→已上线（进已上线的**批次侧**入口；C9 起另有
    //   NO_COMMIT_ONLINE 一条免上线直翻边，两者是"进已上线"的全部明示入口，见文件头 ROUTE_KINDS 注释）。
    const releaseFromStatus = SF.SYS_RELEASE_STATUSES[issueType][0];   // "待上线"
    if (!(before === releaseFromStatus && after === '已上线')) {
      reject409(`RELEASE 边非法：${before}→${after}（仅允许 ${releaseFromStatus}→已上线）`);
    }
    afterFamily = 'RELEASE';
  }

  // ── ② assertKnownIssueStatus + routeKind→目标族白名单（H1 重排：现在在①之后，作为第二层确认性检查——
  //   ①已用边逻辑独立拒绝了大部分未知值，这里补齐"after/before 显式落在 ALLOWED_STATUSES"的完整性断言，
  //   两层合起来满足 SSOT"①内对未知状态全定义拒绝"+"②assertKnownIssueStatus"的双重表述）。──────────
  const allowedStatuses = T.ALLOWED_STATUSES[issueType] || [];
  if (!allowedStatuses.includes(after)) reject409(`未知目标状态「${after}」（issue_type=${issueType}，族外拒绝）`);
  if (routeKind !== 'CREATE') {
    if (before === null || before === undefined) reject409(`routeKind=${routeKind} 的 before 不得为 null（仅 CREATE 允许 before=null）`);
    if (!allowedStatuses.includes(before)) reject409(`未知前置状态「${before}」（issue_type=${issueType}，族外拒绝）`);
  }
  // 白名单外目标族 → 409（routeKind 允许的目标族清单，开发计划 §2.6）。
  const allowedFamilies = ALLOWED_TARGET_FAMILIES[routeKind] || [];
  if (!afterFamily || !allowedFamilies.includes(afterFamily)) {
    reject409(`routeKind=${routeKind} 不允许写入目标族=${afterFamily || '(未知)'}（after=${after}）`);
  }

  // ③ 进族门禁（需要活体 roster 数据；调用方同事务内查询后经 rosterActiveCount/rosterAllComplete 传入）。
  const beforeFamily = (before === null || before === undefined) ? null : SF.familyOfStatus(issueType, before);
  const enteringDev = afterFamily === 'DEV' && beforeFamily !== 'DEV';
  const enteringVerify = afterFamily === 'VERIFY' && beforeFamily !== 'VERIFY';
  // [工期对接测试与风险等级拆分 方案 v1.1 §3.0-⑦·C4] 进 LIAISON_TEST 门禁——与进 VERIFY 同等要求（在册
  //   ≥1 且全员完成态）：⑦ 正常通过测试段准入的前提正是 isRosterCompleteAndEligible 已经成立，本层是
  //   runWGate 调用前置检查之外的独立防御层（③ 层惯例——不信任调用方一定算对，guard 自己再核一遍）。
  const enteringLiaisonTest = afterFamily === 'LIAISON_TEST' && beforeFamily !== 'LIAISON_TEST';
  if (enteringDev) {
    if (!(Number(rosterActiveCount) >= 1)) reject400('进入开发执行态（SYS_DEV）要求在册成员数≥1');
  }
  if (enteringVerify) {
    if (!(Number(rosterActiveCount) >= 1 && rosterAllComplete === true)) {
      reject400('进入待验证态（SYS_VERIFY）要求在册成员数≥1 且全员完成态（无 pending）');
    }
  }
  if (enteringLiaisonTest) {
    if (!(Number(rosterActiveCount) >= 1 && rosterAllComplete === true)) {
      reject400('进入对接测试态（SYS_LIAISON_TEST）要求在册成员数≥1 且全员完成态（无 pending）');
    }
  }
  // [#252 R1c·方案 §5.1 新增进入 ONLINE_FAULT 族的门（F10）] after 属 ONLINE_FAULT 族时要求在册≥1 且全员完成态
  //   （与探针 §7.4 第一条「主状态属 ONLINE_FAULT 族 ⇒ 在册≥1 且无 pending」同口径）。登记与恢复两条进入边由调用方把
  //   事务内查到的实际花名册值传进来。不用 beforeFamily !== 'ONLINE_FAULT' 写法：线上异常→线上异常没有任何合法边
  //   （出口白名单与边表都拦下），afterFamily 为 ONLINE_FAULT 即是「进入」。消息与 RELEASE 门可区分。
  const enteringOnlineFault = afterFamily === 'ONLINE_FAULT';
  if (enteringOnlineFault) {
    if (!(Number(rosterActiveCount) >= 1 && rosterAllComplete === true)) {
      reject400('进入线上异常（ONLINE_FAULT）要求在册成员数≥1 且全员完成态（无 pending）');
    }
  }

  // 进 SYS_RELEASE 族 roster 门（H1 · 对抗审 2026-07-17 引入，95 号复审收口为完整版本——**不再区分
  //   routeKind**，ADMIN_TRANSITION 的 accept/resume 具名边进「待上线」与 RELEASE 的 publish/hotfix/execute
  //   进「已上线」同等适用，理由如下）。
  //   缺陷背景（accept/resume 侧）：hold.from 含「待上线/待验证」（transitions.js）、「已暂缓」归 D_PRE 族
  //   （status-families.js），D_PRE 族允许 add/remove/reassign 且 W-GATE 天然短路（矩阵 §4.3 D_PRE 行"主状态
  //   不动"）——协调人可在暂缓窗口把新的 pending 成员塞进 roster；resume 恢复回「待上线」此前未经任何 roster
  //   门禁，pending 成员就此被静默带回 RELEASE 族、后续随 publish/hotfix 一并进「已上线」——违反「已上线态
  //   不应存在未完成开发」的业务直觉。
  //   ⚠️（95 号复审收口）此门最初只加在 ADMIN_TRANSITION 侧，理由是"C0 一次性重置脚本会把 RELEASE 族存量单
  //   的 roster 覆盖成 pending，若 RELEASE routeKind 也要求无 pending 会把历史遗留单的合法发布永久堵死"——
  //   该理由已被推翻：reset 脚本（sys-multidev-c0-reset.js）改为按主状态族区分回填，RELEASE 族单的 roster
  //   不再置 pending，而是回填为方案 §3 四态配对不变量里的 no_code 完成态（P15 恒真：主状态∈SYS_RELEASE ⇒
  //   在册≥1∧无 pending，随 reset 事务内探针自动校验）；零在册的 RELEASE 族单（roster 从未真正形成）由 reset
  //   自身的 pre-check 在覆盖动作前 fail-fast 拦截、要求人工先补齐——即 reset 收敛后产出的 RELEASE 族单
  //   roster 必然满足「在册≥1∧无 pending」，"历史遗留单被本门堵死"这个前提已不存在。RELEASE routeKind 与
  //   ADMIN_TRANSITION 因此改为**同等**适用本门，不再有例外分支。
  // ⚠️ 不能沿用 enteringDev/enteringVerify 的 `beforeFamily !== afterFamily` 写法：SYS_RELEASE 族本身把
  //   「待上线」与「已上线」并作同一族（status-families.js SYS_RELEASE_STATUSES=['待上线','已上线']），RELEASE
  //   routeKind 的 before 恒为「待上线」（①层已强校验），`familyOfStatus('待上线')` 本就返回 'RELEASE'——若照抄
  //   `beforeFamily !== 'RELEASE'` 会让 publish/hotfix/execute 永远判定为"未跨出该族"而漏判，此门形同虚设。
  //   实际只需 `afterFamily === 'RELEASE'`：②层白名单（ALLOWED_TARGET_FAMILIES）已保证只有
  //   ADMIN_TRANSITION / RELEASE / NO_COMMIT_ONLINE / **FAST_RELEASE_CONFIRM** 四个 routeKind 能让
  //   afterFamily 落在 'RELEASE'（⭐ [C9-fix L1] 原注释写"两个 routeKind"并只枚举三条边，是 C9 新增第三个
  //   routeKind 时漏更的陈述——注释是审查输入，少列一条边会让读者以为本门只覆盖两个入口，从而误判某条边
  //   有没有过 roster 门；[组 B·SB2] 同理补第四个 routeKind，[S3] 该 routeKind 改名但槽位延续），且各自的
  //   边校验已强制 before 只能是下列**五条边**之一：
  //     · ADMIN_TRANSITION + accept  ：待验证 → 待上线
  //     · ADMIN_TRANSITION + resume  ：已暂缓 → 待上线（hold.from 含待上线时）
  //     · RELEASE（publish/hotfix/execute）：待上线 → 已上线
  //     · NO_COMMIT_ONLINE + accept  ：待验证 → 已上线（C9 免上线直翻）
  //     · FAST_RELEASE_CONFIRM + fast_release_exec_confirm：待验证 → 已上线（两步化先行上线执行确认
  //       翻牌，S3·§4-4b——旧边"DEV 态→已上线·action=submit"已随 S2 拆直上分支废弃，边形状已变更）
  //   五者都是"产出/进入"该具体目标态的真实转移，不存在同态空转的可能，故不需要再判 beforeFamily。
  //   ⚠️ NO_COMMIT_ONLINE / FAST_RELEASE_CONFIRM 同样**受本门约束**（在册≥1 ∧ 全员完成态）——免上线/先行
  //     上线均不等于免 roster 门："已上线态不应存在未完成开发"这条业务直觉与来路无关，两条直翻边同样要满足。
  //     [S3 订正] 这里的 roster 特指**开发花名册**（sys_issue_dev_assignees），非先行上线执行人集合
  //     （sys_fast_release_executors，S1 新表，不受本门约束——那是另一层独立的"执行人全员确认"判定，
  //     在共享翻牌内核里单独查，不复用本参数）。FAST_RELEASE_CONFIRM 的 before 恒为「待验证」，此刻开发
  //     花名册按定义必然满足「在册≥1∧全完成」（这正是 GATE 把单据送进「待验证」的前提条件本身），本门在
  //     这条边上事实上恒放行——但调用方（确认端点/共享翻牌内核）仍应同事务内查询开发花名册并如实传入
  //     rosterActiveCount/rosterAllComplete（同 NO_COMMIT_ONLINE 既有先例"调用方在调本函数前已自行核验
  //     并传入"，本门是纵深第二层，不信任调用方一定算对、也不因"理论恒真"就传硬编码的 true）。
  const enteringRelease = afterFamily === 'RELEASE';
  if (enteringRelease) {
    if (!(Number(rosterActiveCount) >= 1 && rosterAllComplete === true)) {
      reject400('进入发布控制态（SYS_RELEASE）要求在册成员数≥1 且全员完成态（无 pending）');
    }
  }

  return { ok: true, afterFamily };
}

// [#252 R1c 修复批] 另导出 ALLOWED_TARGET_FAMILIES / ADMIN_ONLINE_FAULT_EXIT_ACTIONS 两个常量，仅供 verify-sys-online-fault-guard.js 做全等断言
//   （钉住「ADMIN_TRANSITION 目标族不含 ONLINE_FAULT」「管理员出口恰为 hold / void」），业务代码不消费。
module.exports = { assertMainStatusTransition, MainStatusGuardError, ROUTE_KINDS, RELEASE_ACTION_KINDS, ALLOWED_TARGET_FAMILIES, ADMIN_ONLINE_FAULT_EXIT_ACTIONS };

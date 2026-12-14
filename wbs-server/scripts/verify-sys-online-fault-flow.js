/**
 * #252 线上异常状态 R2：流程验证（方案 20261212 v1.6；R2a 起建，R2b–R2e 往下追加分段）
 *
 * 用法：node scripts/verify-sys-online-fault-flow.js
 *
 * 分段（每段一个 section 函数，后续批次往 main 的 SECTIONS 清单里追加，不改已有段）。每个 ok() 是一项，
 * 末行按项计数并逐项列出标签（修复批 1：不再用「组」）：
 *   [A] R2a·矩阵 2.2 重建段提取（rebuildDevRosterForNewRoundInTxn，行为不变）
 *       A1 入参形态 fail-closed：trigger 只收 return / reopen（其余 500 REBUILD_TRIGGER_INVARIANT，且不动花名册）、
 *          issueId / roundNo / actor 非法 500、零完成态成员返回 { rebuiltCount: 0 }
 *       A2a / A2b 混合花名册（方案 634 M-3）：pending / excused / code_submitted / no_code 四种实例同单，验收打回（return）与
 *          重开（reopen）各一次——pending / excused 实例 id、关联成员事件、removed_at 全不变；完成态两种被软删并新建
 *          pending（round_no = return_count + reopen_count + fault_fix_count + 1，reopen 夹具 fault_fix_count 非零；成员事件
 *          reason 与 payload.trigger 按动作逐字正确）；两个完成态旧实例的成员事件行与提交记录行重建前后完全不变；选代表归调用方（重建数 > 0 才选）
 *       A3a / A3b 停用 / viewer 账号的完成态成员保持原实例在册、不重建（账号资格前置判定在软删之前）；全部被跳过时零重建不选代表
 *       A4 事务内直调（codex 642 M-3）：旧代表不在册 + 有可重建成员，函数返回准确的 rebuiltCount、旧实例软删、新建 pending，
 *          assigned_to 仍是旧值（函数内部不选代表）；回滚后整体还原（证明用的是调用方事务）
 *   [B] R2a·矩阵 2.5 暂缓期冻结花名册（方案 §5.2；五个成员端点：reassign / dev-assignees 加人 / 移人 / excuse / supersede-excuse）
 *       B1 assertRosterNotFrozen 纯函数：第三参数缺失或形态非法 → 500 ROSTER_FREEZE_FLAGS_INVARIANT；判定顺序
 *       B2 readOnlineFaultFreezeFlagsInTxn：两个键恒为严格布尔
 *       B3 判据①：任一状态有未结束异常轮 → 五端点全 409 ONLINE_FAULT_ROSTER_FROZEN，成员表 / 时间线 / 事件无变化；已结束轮不冻结
 *          （逐端点断言完整状态码 + 错误码）
 *       B3b 本人自移除（未结束异常轮 / 异常来源暂缓两种场景）同样 409 冻结，正常开发态自移除 200；B3c 非管理员非对接人 403 NOT_BOUND_LIAISON
 *       B4 判据②：feature / bug 各一张，已暂缓且最近一次暂缓流水来自线上异常、无未结束轮 → 五端点全 409
 *       B5 「最近一次」口径与对照组：更早来自线上异常、最近来自开发中 → 不冻结；反过来 → 冻结；类似暂缓流水的杂项行不抢占；
 *          普通暂缓对照（feature 行为不变、bug 仍是原 HOLD_ROSTER_FROZEN）；自动暂缓 / 无暂缓流水逐端点断言
 *   [R2b] 登记 / 表态与自动排除 / 取消 / 登记截图下载 / 时间线写点（矩阵 2.1、2.13；真实 HTTP + 真实端点，钩子靠 SYS_TEST_HOOKS=1）
 *       R1–R5 登记正例（四类单、七种上线快照、代登标志、随传截图、取消后再登记）；N1–N3 登记拒绝（入参 / 权限 / 轮次 / 先行上线 / 花名册自检）
 *       S1–S6 表态（两人花名册自动排除、不可操作者不计入全员、非成员 403、说明按码点计、轮次过期与重复）；C1–C2 取消
 *       P1–P3 截图失败路径（校验失败清 pending、提交前复核判过期 → 补偿删文件、提交后响应失败 → 保留）
 *       D1–D4 截图下载（建单人 / admin / 在册开发、跨单与伪造 fault_id、旧轮仍可下、文件丢失）；E 通用引擎拒绝这些动作
 *   [R2c] 开始修复专用事务（POST /sys-issues/:id/online-fault/fix，矩阵 2.1 第四端点 / 2.3 / 2.4 / 2.12）
 *       F1 / F1b 四类单目标态、§4.7 清字段逐列、不动列、主表恰好只变预期列、round_no、履历、异常轮结案、说明可省与边界
 *       F2 / F2b / F2c 触发人表态撤回（已撤回不重复）与他人表态转 no_code（480 码点）；F3 / F3b 无代码原因与 round_no ≠ seq；
 *       F4 excused / 停用账号 / viewer 账号成员原样；F5 先行上线授权三组（无授权 / 可消费 / 已过期）
 *       F6a–F6c 零人代办（正例含去重与代表偏好、提交后加群、无群不加、名单拒绝路径）；F7 后置条件（钩子在事务内动手脚，整笔回滚）
 *       FN 拒绝路径（入参 400 / 权限 403 先于状态与轮次 / 轮次 409 / 404 / 花名册有 pending）；FE 通用引擎拒绝 online_fault_fix
 *   [R2c 修复批 1] F2 / F3 / F3b / F6a 补断言「在册完成态实例各有 submit / no_code 事件」与转 no_code 的事件载荷；F6a / F6b 加群钩子
 *       （onlineFaultFixChatAddHook）断言名单；F7b 唯一 pending 账号停用 / viewer、F7c 代表 assigned_to 置 NULL / 不在册 / 0；
 *       F8 转 no_code 的开发撤回提交 / 修正可达（feature 与 bug 各一例）；ofSnap 加成员事件与先行上线执行人集合两表；
 *       F1p / F2p / F5p / F6p / F8 段末复用 R1 恒真探针 P1–P22（scripts/lib/sys-multidev-probes.js）与段前基线逐条全等
 *   [R2d] 引擎交叉（真实 hold / void / resume 端点；脏态用 SQL 造；每个拒绝用例断言整张单零变化）
 *       V1–V5 作废 / 暂缓的轮次绑定（有未结束轮必须带对 fault_id、无未结束轮不得带、非法格式 400、权限先于轮次、旧页面场景）
 *       W1–W4 作废同事务结束本轮（outcome=voided + 结案列 + summary 后缀 + 表态保留）、结案 UPDATE 命中 0 行整笔回滚（钩子）
 *       X1–X9 恢复：两源一致 / 只有异常轮 / 只有暂缓记录（P19）/ D1 三种脏态与对照 / 无权者 / 自动暂缓不变 / 跨轮迟到三例 /
 *             负责人只认库值（D2）/ routeKind 与守卫显式拒绝
 *   [R2e] 读与外围（详情返回 / 「待我处理」投影列 / 删除级联与审计快照 / OA 与通知集合）
 *       Q1–Q4 详情 online_fault 块：两轮结束后各轮内容归属、截图元数据读权限（建单人 / 在册开发 / admin 可见，无关的人为空）、无轮次空块、
 *             五个能力位（can_report / can_cancel / can_state / can_fix / can_fix_with_assignees）逐用户正反例
 *             （修复批：暂缓单 / 开发中挂未结束轮的单能力位全 false 而块照给）
 *       Q5 跨单错配的表态 / 截图：详情与列表投影列都只认两列都对的行（错配行不展示、不算已表态）；探针 P20（表态）/ P22（截图跨单）亮红，且只有这两条变化
 *       V7 暂缓反向脏态（646 M-1）：主状态非线上异常却挂着未结束轮 → 暂缓 409 HOLD_STATE_CONFLICT，同态作废 200 并结案该轮
 *       PEND 投影列 my_online_fault_pending 与规则模块逐对对拍（8 张样本单 × 11 个账号，含 role 为 NULL 与无账号行成员、前一轮有表态本轮未表态）+ 样本 A / H 写死期望 + 与详情 can_state 三方一致
 *       DEL1 / DEL2 物理删除级联三张线上异常表 + 审计六列快照 + 截图文件删除 + 手机号掩码（含截图原始文件名里的手机号）；删除失败（钩子造主表 changes≠1）整笔回滚
 *       O1 / O2 OA 号与手动通知开发在线上异常态可用（四类单），已作废对照
 *
 * 以下两条是 R2b 修复批 2 / R2c 对 A 段的改动：A1 的 trigger 白名单加入 online_fault_fix（缺 fault 参数 → 500 REBUILD_ARGS_INVARIANT），
 *   重建函数返回值改为 { rebuiltCount, withdrawnStatementIds, noCodeMembers }。
 *
 * 隔离：经 scripts/lib/test-env.js 先 ready()（永不连 3000、永不碰业务库）；被测库是进程私有临时目录
 *   （fs.mkdtempSync(os.tmpdir()/sys-of-flow-*)）里的 sqlite 文件，HTTP 只监听回环安全端口段；成功结束清理
 *   （unlinkSync / rmdirSync，不用 fs.rmSync），失败时保留现场并打印路径。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const express = require('express');
const sqlite3 = require('sqlite3');
const jwt = require('jsonwebtoken');
const testEnv = require('./lib/test-env');
const { listenOnSafePort } = require('./lib/listen-safe-port');

const SECRET = 'verify-sys-online-fault-flow-secret';
const noop = () => {};

let passed = 0;
const tags = [];   // 每个 ok() 一项；消息以 [标签] 开头的记下标签，末行按「项」逐项列出（修复批 1：不再写「组」）
const ok = (m) => { passed++; const t = /^\[([^\]]+)\]/.exec(m); if (t) tags.push(t[1]); console.log('  ✓ ' + m); };

let TMP_DIR = null;   // ready() 之后建（进程私有）
let C = null;         // { db, run, all, get, mod, I, loggedWarns }
let server = null;
let port = 0;

let adminTok = null;  // 入口里签发（模块顶层不放可执行调用，静态隔离守卫 R6）

// ───────────────────────── 库、模块、HTTP 装配 ─────────────────────────

function openCase(file) {
  const db = new sqlite3.Database(file);
  const run = (sql, params = []) => new Promise((res, rej) => db.run(sql, params, function (e) { e ? rej(e) : res(this); }));
  const all = (sql, params = []) => new Promise((res, rej) => db.all(sql, params, (e, rows) => e ? rej(e) : res(rows)));
  const get = (sql, params = []) => new Promise((res, rej) => db.get(sql, params, (e, row) => e ? rej(e) : res(row)));
  const authenticateToken = (req, res, next) => {
    const h = req.headers.authorization || '';
    const tok = h.startsWith('Bearer ') ? h.slice(7) : null;
    if (!tok) return res.status(401).json({ error: '未登录' });
    try { req.user = jwt.verify(tok, SECRET); next(); } catch (e) { return res.status(401).json({ error: 'token 无效' }); }
  };
  const requireAdmin = (req, res, next) => (req.user && req.user.role === 'admin') ? next() : res.status(403).json({ error: '需要 admin' });
  const loggedWarns = [];
  const mod = require('../routes/sys-iteration')({
    logger: { info: noop, warn: (...a) => { loggedWarns.push(a.map(String).join(' ')); }, error: noop, debug: noop },
    db, dbRunAsync: run, dbGetAsync: get, dbAllAsync: all,
    authenticateToken, requireAdmin,
    ...require('./_sys-attach-test-deps'),   // 过工厂期 REQUIRED_DEPS 校验
  });
  const close = () => new Promise((res, rej) => db.close(e => e ? rej(e) : res()));
  return { db, run, all, get, mod, I: mod._internals, close, loggedWarns };
}

function waitReady(c) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const t = setInterval(() => {
      if (c.I.SYS_SCHEMA_STATE.ready) { clearInterval(t); resolve(); }
      else if (c.I.SYS_SCHEMA_STATE.error) { clearInterval(t); reject(new Error(c.I.SYS_SCHEMA_STATE.error)); }
      else if (++n > 1000) { clearInterval(t); reject(new Error('readiness 超时')); }
    }, 10);
  });
}

/** 普通用户令牌（role = user：能过粗筛中间件，但既不是 admin 也不是任何单的对接人） */
function userTok(id, name) {
  return jwt.sign({ id, username: `dev${id}`, display_name: name || `开发${id}`, role: 'user' }, SECRET);
}

function call(method, p, tok, body) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const req = http.request({ host: '127.0.0.1', port, path: p, method, headers: {
      'Authorization': 'Bearer ' + tok, 'Content-Type': 'application/json',
      ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
    } }, (r) => {
      let b = '';
      r.on('data', ch => b += ch);
      r.on('end', () => { let j = null; try { j = b ? JSON.parse(b) : null; } catch (e) { j = { _raw: b }; } resolve({ status: r.statusCode, body: j }); });
    });
    req.on('error', reject);
    if (data) req.write(data);
    req.end();
  });
}

// ───────────────────────── 造数助手（直写 SQL，绕开建单端点直接构造目标态）─────────────────────────

function futureEst(days) {
  const d = new Date(Date.now() + days * 86400000);
  const p = n => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function mkIssue(type, status, extra = {}) {
  const oa = (type === 'feature' || type === 'improvement') ? '20260728300' : null;   // 变更流进过指派 / 开发态必有 OA 号（v2.1 守卫）
  const effort = (type === 'feature' || type === 'improvement') ? 1 : null;           // C7 工期资格
  const r = await C.run(
    `INSERT INTO sys_issues (type, status, title, system_name, source, created_by, created_by_name, dev_estimated_at, oa_number, estimated_effort_days)
     VALUES (?, ?, ?, 'BMS', '内部', 1, '管理员', ?, ?, ?)`,
    [type, status, extra.title || `${type}-${status}-单`, futureEst(30), oa, effort]
  );
  return r.lastID;
}

async function mkMember(issueId, userId, userName, devStatus, extra = {}) {
  const r = await C.run(
    `INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, is_primary, dev_status, resolved_at, no_code_reason, removed_at, round_no)
     VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?)`,
    [issueId, userId, userName, devStatus, devStatus === 'pending' ? null : '2026-07-16 10:00:00',
      devStatus === 'no_code' ? '占位原因，测试用' : null, extra.removedAt || null, extra.roundNo || null]
  );
  if (devStatus === 'code_submitted') {   // P3 四态配对：code_submitted 须配 commit 行
    await C.run(
      `INSERT INTO sys_issue_dev_commits (issue_id, dev_assignee_id, dev_user_id, component, commit_ref, created_at) VALUES (?, ?, ?, 'backend', ?, datetime('now'))`,
      [issueId, r.lastID, userId, `fix/seed-${r.lastID}`]
    );
  }
  return r.lastID;
}

async function seedDevEvent(issueId, devAssigneeId, action, reason) {
  const r = await C.run(
    `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, reason, created_at) VALUES (?, ?, ?, 1, ?, datetime('now','localtime'))`,
    [issueId, devAssigneeId, action, reason]
  );
  return r.lastID;
}

/** 直写一条暂缓流水（与引擎 hold 动作写的一致：event_type='status_change' / action_code='hold' / to_status='已暂缓'） */
async function seedHoldTimeline(issueId, fromStatus, over = {}) {
  const r = await C.run(
    `INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, summary, action_code, operator_id, operator_name)
     VALUES (?, ?, ?, ?, ?, ?, 1, '管理员')`,
    [issueId, over.eventType || 'status_change', fromStatus, over.toStatus === undefined ? '已暂缓' : over.toStatus, over.summary || '测试暂缓流水', over.actionCode === undefined ? 'hold' : over.actionCode]
  );
  return r.lastID;
}

/** 直写一条异常轮（字段按 sys_issue_online_faults DDL 必填；outcome 缺省 = 未结束） */
async function seedFault(issueId, seq, over = {}) {
  const closed = over.outcome ? { outcome: over.outcome, outcome_by: 1, outcome_by_name: '管理员', closed_at: '2026-12-13 10:00:00', outcome_note: over.outcome === 'cancelled' ? '误报，取消' : null } : {};
  const row = {
    issue_id: issueId, seq, reported_by: 1, reported_by_name: '管理员', reported_on_behalf: 0, symptom: '测试线上异常',
    reported_at: '2026-12-13 09:00:00', last_online_source_kind: 'release_publish', ...closed,
  };
  const cols = Object.keys(row);
  const r = await C.run(`INSERT INTO sys_issue_online_faults (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(k => row[k]));
  return r.lastID;
}

const instanceCols = 'id, issue_id, user_id, user_name, dev_status, round_no, removed_at, resolved_at, no_code_reason';
async function instance(id) { return C.get(`SELECT ${instanceCols} FROM sys_issue_dev_assignees WHERE id = ?`, [id]); }
async function liveRoster(issueId) {
  return C.all(`SELECT ${instanceCols} FROM sys_issue_dev_assignees WHERE issue_id = ? AND removed_at IS NULL ORDER BY user_id ASC`, [issueId]);
}
async function devEvents(issueId) {
  return C.all(`SELECT id, dev_assignee_id, related_dev_assignee_id, action, reason, operator_id, payload_json FROM sys_issue_dev_events WHERE issue_id = ? ORDER BY id ASC`, [issueId]);
}
async function eventsOf(daIds) {
  const ph = daIds.map(() => '?').join(',');
  return C.all(`SELECT id, dev_assignee_id, action, reason, operator_id, payload_json FROM sys_issue_dev_events WHERE dev_assignee_id IN (${ph}) ORDER BY id ASC`, daIds);
}
async function issueRow(issueId) { return C.get('SELECT type, status, assigned_to, return_count, reopen_count, fault_fix_count FROM sys_issues WHERE id = ?', [issueId]); }
const parsePayload = (e) => JSON.parse(e.payload_json);
/** 成员事件整行（本实例的事件 + related_dev_assignee_id 指向本实例的事件），按 id 升序 */
async function doneEventRows(daIds) {
  const ph = daIds.map(() => '?').join(',');
  return C.all(`SELECT * FROM sys_issue_dev_events WHERE dev_assignee_id IN (${ph}) OR related_dev_assignee_id IN (${ph}) ORDER BY id ASC`, [...daIds, ...daIds]);
}
/** 提交记录整行（sys_issue_dev_commits，按 dev_assignee_id），按 id 升序 */
async function doneCommitRows(daIds) {
  const ph = daIds.map(() => '?').join(',');
  return C.all(`SELECT * FROM sys_issue_dev_commits WHERE dev_assignee_id IN (${ph}) ORDER BY id ASC`, daIds);
}

/** 整张单的写入痕迹快照：全部成员实例行（含已软删）+ 成员事件 id + 时间线条数 + 主表状态 / 代表 */
async function writeFootprint(issueId) {
  return {
    members: await C.all(`SELECT * FROM sys_issue_dev_assignees WHERE issue_id = ? ORDER BY id ASC`, [issueId]),
    events: (await C.all(`SELECT id FROM sys_issue_dev_events WHERE issue_id = ? ORDER BY id ASC`, [issueId])).map(r => r.id),
    timeline: (await C.get(`SELECT COUNT(*) c, COALESCE(MAX(id), 0) m FROM sys_issue_timeline WHERE issue_id = ?`, [issueId])),
    main: await C.get('SELECT status, assigned_to, assigned_to_name FROM sys_issues WHERE id = ?', [issueId]),
  };
}

async function rejectsWith(label, promiseFactory, code, httpStatus) {
  let err = null;
  try { await promiseFactory(); } catch (e) { err = e; }
  assert.ok(err, `${label}：应抛错`);
  assert.strictEqual(err.code, code, `${label}：错误码应为 ${code}，实得 ${err.code} / ${err.message}`);
  assert.strictEqual(err.httpStatus, httpStatus, `${label}：httpStatus 应为 ${httpStatus}，实得 ${err.httpStatus}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// [A] 重建段提取（矩阵 2.2）
// ═══════════════════════════════════════════════════════════════════════════

async function sectionRebuild() {
  const I = C.I;
  const rebuild = I.rebuildDevRosterForNewRoundInTxn;
  assert.strictEqual(typeof rebuild, 'function', '_internals 导出 rebuildDevRosterForNewRoundInTxn');

  // ── A1 入参形态 fail-closed ──
  {
    const id = await mkIssue('feature', '待验证');
    const m5 = await mkMember(id, 5, '开发甲', 'no_code', { roundNo: 1 });
    const before = await writeFootprint(id);
    const good = { issueId: id, roundNo: 2, trigger: 'return', actor: { id: 1 } };
    // trigger：只收 return / reopen / online_fault_fix（R2c 起）；其余非法值必须被拒（且不动任何行）
    for (const bad of ['liaison_test_return', 'RETURN', 'ONLINE_FAULT_FIX', '', null, undefined, 1]) {
      await rejectsWith(`A1 trigger=${JSON.stringify(bad)}`, () => rebuild({ ...good, trigger: bad }), 'REBUILD_TRIGGER_INVARIANT', 500);
    }
    // R2c：online_fault_fix 必须带 faultId / faultSeq（正整数）与 plan（对象），缺任一 / 形态不对 → 500 REBUILD_ARGS_INVARIANT（不再是 TRIGGER_INVARIANT）
    const fixArgs = { ...good, trigger: 'online_fault_fix', faultId: 1, faultSeq: 1, plan: { ok: true, dispositions: [], newAssignees: [], faultSeq: 1 } };
    await rejectsWith('A1 online_fault_fix 不带 fault 参数', () => rebuild({ ...good, trigger: 'online_fault_fix' }), 'REBUILD_ARGS_INVARIANT', 500);
    for (const [k, vals] of [['faultId', [0, -1, 1.5, '1', null, undefined]], ['faultSeq', [0, -1, 1.5, '1', null, undefined]], ['plan', [null, undefined, 'x', 5]]]) {
      for (const bad of vals) {
        await rejectsWith(`A1 online_fault_fix ${k}=${JSON.stringify(bad)}`, () => rebuild({ ...fixArgs, [k]: bad }), 'REBUILD_ARGS_INVARIANT', 500);
      }
    }
    // return / reopen 传了多余的 fault 键（防误用）→ 500 REBUILD_ARGS_INVARIANT
    for (const trg of ['return', 'reopen']) {
      for (const stray of [{ faultId: 1 }, { faultSeq: 1 }, { plan: {} }, { faultId: undefined }]) {
        await rejectsWith(`A1 ${trg} 带多余键 ${JSON.stringify(Object.keys(stray))}`, () => rebuild({ ...good, trigger: trg, ...stray }), 'REBUILD_ARGS_INVARIANT', 500);
      }
    }
    // 计划与 faultSeq 不一致（plan.faultSeq ≠ faultSeq）/ 计划不是成功计划 → 500（带齐参数的直调才会走到专用函数里的这一道）
    await rejectsWith('A1 online_fault_fix plan.faultSeq 与 faultSeq 不一致', () => rebuild({ ...fixArgs, faultSeq: 2 }), 'REBUILD_ARGS_INVARIANT', 500);
    await rejectsWith('A1 online_fault_fix plan.ok 不是 true', () => rebuild({ ...fixArgs, plan: { ok: false, code: 'X', dispositions: [], newAssignees: [], faultSeq: 1 } }), 'REBUILD_ARGS_INVARIANT', 500);
    // 其余入参：issueId / roundNo / actor
    for (const bad of [0, -1, 1.5, '3', null, undefined]) {
      await rejectsWith(`A1 issueId=${JSON.stringify(bad)}`, () => rebuild({ ...good, issueId: bad }), 'REBUILD_ARGS_INVARIANT', 500);
    }
    for (const bad of [0, -1, 1.5, '2', null, undefined, NaN]) {
      await rejectsWith(`A1 roundNo=${JSON.stringify(bad)}`, () => rebuild({ ...good, roundNo: bad }), 'ROUND_NO_INVARIANT', 500);
    }
    for (const bad of [undefined, null, {}, { id: '1' }, { id: 0 }, { id: 1.5 }, { name: 'x' }, 'admin']) {
      await rejectsWith(`A1 actor=${JSON.stringify(bad)}`, () => rebuild({ ...good, actor: bad }), 'REBUILD_ARGS_INVARIANT', 500);
    }
    for (const bad of [undefined, null, 'x', 5]) {
      await rejectsWith(`A1 opts=${JSON.stringify(bad)}`, () => rebuild(bad), 'REBUILD_ARGS_INVARIANT', 500);
    }
    assert.deepStrictEqual(await writeFootprint(id), before, 'A1：入参被拒后花名册 / 事件 / 时间线 / 主表一行未动');
    // 零完成态成员（只有 pending）→ { rebuiltCount: 0 }
    const id0 = await mkIssue('feature', '开发中');
    await mkMember(id0, 5, '开发甲', 'pending');
    const r0 = await rebuild({ issueId: id0, roundNo: 2, trigger: 'reopen', actor: { id: 1 } });
    assert.deepStrictEqual(r0, { rebuiltCount: 0, withdrawnStatementIds: [], noCodeMembers: [] }, 'A1：无完成态成员 → { rebuiltCount: 0, withdrawnStatementIds: [], noCodeMembers: [] }（R2c 起返回值三字段，return / reopen 后两项恒为空数组）');
    assert.strictEqual(m5 > 0, true);
    ok('[A1] 重建函数入参 fail-closed：trigger 只收 return / reopen / online_fault_fix（其余 7 种非法值 500 REBUILD_TRIGGER_INVARIANT）；online_fault_fix 缺 / 错 faultId、faultSeq、plan 各 500 REBUILD_ARGS_INVARIANT，plan 与 faultSeq 不一致或非成功计划同样 500；return / reopen 带多余 fault 键 500 REBUILD_ARGS_INVARIANT；issueId / roundNo / actor / opts 非法各 500；被拒后一行未动；零完成态成员返回 { rebuiltCount: 0, withdrawnStatementIds: [], noCodeMembers: [] }');
  }

  // ── A2 混合花名册：return 与 reopen 各一次 ──
  //   旧轮次 = return_count + reopen_count + fault_fix_count + 1（computeDevRoundNo 口径）；新一轮 = 旧轮次 + 1。
  //   faultFix 非零的夹具（reopen 那个）让第三列也进算式：漏算 fault_fix_count 的实现会把新一轮标错。
  const seedMixed = async (status, { returnCount, reopenCount, faultFix }) => {
    const oldRound = returnCount + reopenCount + faultFix + 1;
    const id = await mkIssue('feature', status);
    //   assigned_to = 99（不在花名册里的旧代表）：转入开发中要求有代表；同时让「重建数 > 0 → 调用方选代表」可观察——
    //   选举判据①（现任仍在册）落空，改选在册 pending 最小 user_id = 5。
    await C.run(`UPDATE sys_issues SET return_count = ?, reopen_count = ?, fault_fix_count = ?,
                 accepted_at='2026-07-01 10:00', assigned_to = 99, assigned_to_name = '旧代表', assigned_at = datetime('now','localtime') WHERE id = ?`, [returnCount, reopenCount, faultFix, id]);
    //   计数列与异常轮表一致（修复批 2）：fault_fix_count = N 就补 N 行已结束（fix_started）的异常轮，不留「计数 1、表里 0 行」的矛盾夹具。
    for (let seq = 1; seq <= faultFix; seq++) await seedFault(id, seq, { outcome: 'fix_started' });
    const ids = {
      oldRound,
      pending: await mkMember(id, 5, '开发甲', 'pending', { roundNo: oldRound }),
      excused: await mkMember(id, 6, '开发乙', 'excused', { roundNo: oldRound }),
      code: await mkMember(id, 8, '开发丙', 'code_submitted', { roundNo: oldRound }),
      noCode: await mkMember(id, 10, '开发丁', 'no_code', { roundNo: oldRound }),
    };
    ids.eventPending = await seedDevEvent(id, ids.pending, 'add', '种子：加入');
    ids.eventExcused = await seedDevEvent(id, ids.excused, 'excuse', '种子：开脱');
    ids.eventCode = await seedDevEvent(id, ids.code, 'add', '种子：加入');
    ids.eventNoCode = await seedDevEvent(id, ids.noCode, 'add', '种子：加入');
    return { id, ids };
  };
  const checkMixed = async (label, action, expectedReason, { id, ids }, newStatus) => {
    const keep = [ids.pending, ids.excused];
    const keepBefore = await Promise.all(keep.map(instance));
    const keepEventsBefore = await eventsOf(keep);
    const doneBefore = await Promise.all([ids.code, ids.noCode].map(instance));
    const eventIdsBefore = (await devEvents(id)).map(e => e.id);
    const oldRound = ids.oldRound;
    const newRound = oldRound + 1;
    // 两个完成态旧实例：重建前的成员事件行（含 related 指向它们的）与提交记录行（sys_issue_dev_commits，按 dev_assignee_id）全部取整行快照
    const doneIds = [ids.code, ids.noCode];
    const doneEventsBefore = await doneEventRows(doneIds);
    const doneCommitsBefore = await doneCommitRows(doneIds);
    assert.ok(doneEventsBefore.length >= 2, `${label}：夹具里两个完成态旧实例都有种子事件（非空比对）`);
    assert.ok(doneCommitsBefore.length >= 1 && doneCommitsBefore.every(c => c.dev_assignee_id === ids.code), `${label}：夹具里 code_submitted 旧实例有提交记录（非空比对）`);
    const r = await call('POST', `/api/sys-issues/${id}/${action}`, adminTok, { reason: `${label} 测试` });
    assert.strictEqual(r.status, 200, `${label}：${action} 应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await issueRow(id)).status, newStatus, `${label}：主状态应为 ${newStatus}`);
    // pending / excused：实例行、关联成员事件、removed_at 全不变
    assert.deepStrictEqual(await Promise.all(keep.map(instance)), keepBefore, `${label}：pending / excused 实例行（id、dev_status、round_no、removed_at、resolved_at…）不变`);
    for (const row of keepBefore) assert.strictEqual(row.removed_at, null, `${label}：pending / excused 实例 removed_at 仍为 NULL`);
    assert.deepStrictEqual(await eventsOf(keep), keepEventsBefore, `${label}：pending / excused 的关联成员事件一条没多一条没少`);
    // 完成态两种：旧实例软删且 dev_status / 留痕原样封存
    for (const [da, before] of [[ids.code, doneBefore[0]], [ids.noCode, doneBefore[1]]]) {
      const old = await instance(da);
      assert.ok(old.removed_at !== null && String(old.removed_at).length > 0, `${label}：旧实例 ${da} 已软删`);
      assert.deepStrictEqual({ ...old, removed_at: null }, { ...before, removed_at: null }, `${label}：旧实例 ${da} 除 removed_at 外全部原样（dev_status / round_no / resolved_at / no_code_reason）`);
    }
    // 两个完成态旧实例的成员事件行与提交记录行：重建前后逐行完全不变（重建只写新实例的新事件，不改旧实例的任何留痕）
    assert.deepStrictEqual(await doneEventRows(doneIds), doneEventsBefore, `${label}：两个完成态旧实例的成员事件行（整行）重建前后完全不变`);
    assert.deepStrictEqual(await doneCommitRows(doneIds), doneCommitsBefore, `${label}：两个完成态旧实例的提交记录行（sys_issue_dev_commits 整行）重建前后完全不变`);
    // 新实例：每个完成态成员各一个新 pending，round_no = 旧轮次 + 1，id 不同于旧实例
    const live = await liveRoster(id);
    assert.deepStrictEqual(live.map(m => `${m.user_id}:${m.dev_status}`), ['5:pending', '6:excused', '8:pending', '10:pending'], `${label}：在册花名册 = 原 pending / excused 两行 + 两个新 pending`);
    const fresh = live.filter(m => m.user_id === 8 || m.user_id === 10);
    for (const m of fresh) {
      assert.strictEqual(m.round_no, newRound, `${label}：新实例 round_no = 旧轮次 ${oldRound} + 1 = ${newRound}`);
      assert.ok(![ids.code, ids.noCode].includes(m.id), `${label}：新实例 id 不同于旧实例`);
      assert.strictEqual(m.resolved_at, null, `${label}：新实例 resolved_at 为空`);
    }
    assert.strictEqual(live.find(m => m.user_id === 5).round_no, oldRound, `${label}：未重建的 pending 保持原轮次 ${oldRound}`);
    assert.strictEqual(live.find(m => m.user_id === 6).round_no, oldRound, `${label}：未重建的 excused 保持原轮次 ${oldRound}`);
    // 成员事件：恰好新增两条 re-add（每个重建的成员一条），reason / payload.trigger 逐字正确
    const newEvents = (await devEvents(id)).filter(e => !eventIdsBefore.includes(e.id));
    assert.strictEqual(newEvents.length, 2, `${label}：只新增两条成员事件（pending / excused 没有事件）`);
    for (const [user, oldId] of [[8, ids.code], [10, ids.noCode]]) {
      const newInst = live.find(m => m.user_id === user);
      const ev = newEvents.find(e => e.dev_assignee_id === newInst.id);
      assert.ok(ev, `${label}：新实例 ${user} 号有 re-add 事件`);
      assert.strictEqual(ev.action, 're-add', `${label}：action = re-add`);
      assert.strictEqual(ev.reason, expectedReason, `${label}：reason 逐字 = ${expectedReason}`);
      assert.strictEqual(ev.related_dev_assignee_id, null, `${label}：related_dev_assignee_id 为空（P10：只有 supersede-excuse 才挂）`);
      assert.strictEqual(ev.operator_id, 1, `${label}：operator_id = 操作人`);
      assert.deepStrictEqual(parsePayload(ev), { superseded_dev_assignee_id: oldId, trigger: action }, `${label}：payload = { superseded_dev_assignee_id: 旧实例, trigger: ${action} }`);
    }
    return live;
  };
  {
    // return 夹具：return 1 / reopen 2 / fault_fix 0 → 旧轮次 4，新一轮 5
    const seeded = await seedMixed('待验证', { returnCount: 1, reopenCount: 2, faultFix: 0 });
    assert.strictEqual(seeded.ids.oldRound, 4, 'A2 return：夹具旧轮次 = 1 + 2 + 0 + 1 = 4');
    const liveRet = await checkMixed('A2 return', 'return', '验收打回自动重开一轮', seeded, '开发中');
    const row = await issueRow(seeded.id);
    assert.deepStrictEqual({ r: row.return_count, o: row.reopen_count, f: row.fault_fix_count }, { r: 2, o: 2, f: 0 }, 'A2 return：只自增 return_count');
    // 选代表归调用方：重建数 > 0 → 调了 electRepresentative（代表从 NULL 选出在册最小 user_id 的 pending = 5）
    assert.strictEqual(row.assigned_to, 5, 'A2 return：重建数 > 0 时调用方选了代表（旧代表 99 不在册，改选在册 pending 最小 user_id = 5）');
    assert.strictEqual(liveRet.length, 4);
    ok('[A2a] 混合花名册验收打回：pending / excused 实例 id、关联事件、removed_at 全不变；code_submitted / no_code 旧实例软删封存，新 pending round_no = 4 + 1 = 5；re-add 事件 reason「验收打回自动重开一轮」、payload.trigger = return；完成态旧实例事件行与提交记录行不变；重建数 > 0 → 选出代表');
  }
  {
    // reopen 夹具：return 1 / reopen 2 / fault_fix 1（非零）→ 旧轮次 1 + 2 + 1 + 1 = 5，新一轮 6；漏算 fault_fix_count 会得到 5
    const seeded = await seedMixed('已关闭', { returnCount: 1, reopenCount: 2, faultFix: 1 });
    assert.strictEqual(seeded.ids.oldRound, 5, 'A2 reopen：夹具旧轮次 = 1 + 2 + 1 + 1 = 5');
    const liveReo = await checkMixed('A2 reopen', 'reopen', '重开自动重开一轮', seeded, '开发中');
    const row = await issueRow(seeded.id);
    assert.deepStrictEqual({ r: row.return_count, o: row.reopen_count, f: row.fault_fix_count }, { r: 1, o: 3, f: 1 }, 'A2 reopen：只自增 reopen_count，fault_fix_count 保持 1');
    assert.strictEqual(row.assigned_to, 5, 'A2 reopen：重建数 > 0 时调用方选了代表');
    assert.strictEqual(liveReo.length, 4);
    ok('[A2b] 混合花名册重开（fault_fix_count = 1 非零）：同上，re-add 事件 reason「重开自动重开一轮」、payload.trigger = reopen，旧轮次 1 + 2 + 1 + 1 = 5、新 pending round_no = 6；完成态旧实例事件行与提交记录行不变');
  }

  // ── A3 不可参与账号（停用 / viewer / 账号不存在）保持原实例在册，不重建 ──
  {
    const id = await mkIssue('feature', '待验证');
    await C.run(`UPDATE sys_issues SET return_count = 1, reopen_count = 2, accepted_at='2026-07-01 10:00', assigned_to = 11, assigned_to_name = '开发戊', assigned_at = datetime('now','localtime') WHERE id = ?`, [id]);
    const okDev = await mkMember(id, 11, '开发戊', 'no_code', { roundNo: 4 });
    const disabled = await mkMember(id, 12, '停用甲', 'code_submitted', { roundNo: 4 });
    const viewer = await mkMember(id, 9, '观察员', 'no_code', { roundNo: 4 });
    const ghost = await mkMember(id, 99, '已删账号', 'no_code', { roundNo: 4 });
    const skipBefore = await Promise.all([disabled, viewer, ghost].map(instance));
    const skipEventsBefore = await eventsOf([disabled, viewer, ghost]);
    C.loggedWarns.length = 0;
    const r = await call('POST', `/api/sys-issues/${id}/return`, adminTok, { reason: 'A3 测试' });
    assert.strictEqual(r.status, 200, `A3：return 应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(await Promise.all([disabled, viewer, ghost].map(instance)), skipBefore, 'A3：停用 / viewer / 账号不存在的完成态成员原实例一字不改（仍在册、dev_status 不变）');
    assert.deepStrictEqual(await eventsOf([disabled, viewer, ghost]), skipEventsBefore, 'A3：被跳过的成员没有新事件');
    assert.strictEqual((await instance(okDev)).removed_at !== null, true, 'A3：可参与的 11 号旧实例被软删');
    const live = await liveRoster(id);
    assert.deepStrictEqual(live.map(m => `${m.user_id}:${m.dev_status}`), ['9:no_code', '11:pending', '12:code_submitted', '99:no_code'], 'A3：在册 = 三个被跳过的原实例 + 11 号新 pending');
    assert.strictEqual(live.find(m => m.user_id === 11).round_no, 5, 'A3：新 pending round_no = 5');
    assert.strictEqual(C.loggedWarns.filter(w => w.includes('return 重开一轮跳过不可参与账号')).length, 3, 'A3：三个被跳过账号各记一条 warn（文案「return 重开一轮跳过不可参与账号」）');
    for (const reason of ['账号状态 disabled', '角色为 viewer', '用户不存在']) {
      assert.ok(C.loggedWarns.some(w => w.includes(`原因=${reason}`)), `A3：warn 里有原因「${reason}」`);
    }
    ok('[A3a] 停用（disabled）/ viewer / 账号不存在的完成态成员：原实例保持在册、不重建、无事件；可参与的同单成员照常重建；三条 warn 文案与原因逐字');
  }
  {
    // 零重建：全部完成态成员都不可参与 → 花名册一行未动、不选代表。
    //   可观察性：assigned_to = 99（旧代表，不在册；转入开发中要求有代表）。若无条件调 electRepresentative，
    //   判据①落空后会改选在册最小 user_id = 12；零重建不选代表则 assigned_to 原样保持 99。
    const id = await mkIssue('feature', '待验证');
    await C.run(`UPDATE sys_issues SET return_count = 1, accepted_at='2026-07-01 10:00', assigned_to = 99, assigned_to_name = '旧代表', assigned_at = datetime('now','localtime') WHERE id = ?`, [id]);
    const disabled = await mkMember(id, 12, '停用甲', 'no_code', { roundNo: 2 });
    const evBefore = await devEvents(id);
    const memberBefore = await instance(disabled);
    const r = await call('POST', `/api/sys-issues/${id}/return`, adminTok, { reason: 'A3 零重建' });
    assert.strictEqual(r.status, 200, `A3 零重建：return 应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(await instance(disabled), memberBefore, 'A3 零重建：成员原样');
    assert.deepStrictEqual(await devEvents(id), evBefore, 'A3 零重建：无新事件');
    assert.strictEqual((await issueRow(id)).assigned_to, 99, 'A3 零重建：rebuiltCount = 0 时调用方不选代表（assigned_to 原样 99；若无条件选代表会改选 12 号）');
    ok('[A3b] 零重建不选代表：唯一完成态成员账号停用 → rebuiltCount = 0，花名册 / 事件不动，assigned_to 原样保持（选代表归调用方，重建数 > 0 才调）');
  }

  // ── A4 事务内直调（codex 642 M-3）：函数内部不选代表 ──
  //   A2 经 HTTP 走引擎，引擎在函数返回后会自己选代表，所以「函数内部偷偷选代表」在 A2 里看不出来（调用方再选一次结果相同）。
  //   这里绕过引擎，在调用方开的事务（BEGIN IMMEDIATE，与引擎的 sysBeginImmediate 同一把写事务语义；该函数本身不开事务、不取互斥）
  //   里直调函数：旧代表 99 不在册（assigned_to 指向不在册账号）+ 有可重建成员，函数若内部调了 electRepresentative，assigned_to 会被改成在册 pending 最小 user_id。
  {
    const id = await mkIssue('feature', '开发中');
    await C.run(`UPDATE sys_issues SET return_count = 1, reopen_count = 2, assigned_to = 99, assigned_to_name = '旧代表', assigned_at = datetime('now','localtime') WHERE id = ?`, [id]);
    const mPending = await mkMember(id, 5, '开发甲', 'pending', { roundNo: 4 });
    const mCode = await mkMember(id, 8, '开发丙', 'code_submitted', { roundNo: 4 });
    const mNoCode = await mkMember(id, 10, '开发丁', 'no_code', { roundNo: 4 });
    const before = await writeFootprint(id);
    let result = null;
    let inTxn = null;
    await C.run('BEGIN IMMEDIATE');
    try {
      result = await rebuild({ issueId: id, roundNo: 5, trigger: 'return', actor: { id: 1 } });
      inTxn = {
        main: await C.get('SELECT assigned_to, assigned_to_name FROM sys_issues WHERE id = ?', [id]),
        roster: await liveRoster(id),
        oldCode: await instance(mCode),
        oldNoCode: await instance(mNoCode),
        pending: await instance(mPending),
      };
    } finally {
      await C.run('ROLLBACK');   // 调用方事务：函数没开事务，所以这里的回滚能把它的全部写入撤掉
    }
    assert.deepStrictEqual(result, { rebuiltCount: 2, withdrawnStatementIds: [], noCodeMembers: [] }, 'A4：rebuiltCount 恰为 2（code_submitted + no_code 两个完成态成员各重建一次），后两项恒为空数组');
    assert.ok(inTxn.oldCode.removed_at !== null && inTxn.oldNoCode.removed_at !== null, 'A4：事务内两个完成态旧实例已软删');
    assert.strictEqual(inTxn.pending.removed_at, null, 'A4：事务内 pending 实例不动');
    assert.deepStrictEqual(inTxn.roster.map(m => `${m.user_id}:${m.dev_status}:${m.round_no}`), ['5:pending:4', '8:pending:5', '10:pending:5'], 'A4：事务内在册 = 原 pending + 两个新 pending（round_no = 传入的 5）');
    assert.deepStrictEqual(inTxn.main, { assigned_to: 99, assigned_to_name: '旧代表' }, 'A4：函数返回后 assigned_to / assigned_to_name 仍是旧值（函数内部不选代表；选代表归调用方）');
    assert.deepStrictEqual(await writeFootprint(id), before, 'A4：调用方回滚后成员表 / 事件 / 时间线 / 主表全部还原（函数没有自己提交，用的是调用方事务）');
    ok('[A4] 事务内直调：旧代表 99 不在册 + 两个可重建成员 → rebuiltCount = 2、完成态旧实例软删、新 pending round_no = 5、assigned_to / assigned_to_name 仍是旧值（函数内部不选代表）；调用方回滚后整体还原（函数不自己提交）');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// [B] 暂缓期冻结花名册（矩阵 2.5）
// ═══════════════════════════════════════════════════════════════════════════

const FREEZE = 'ONLINE_FAULT_ROSTER_FROZEN';

/** 造一张带标准花名册的单：u5 pending（代表）、u6 pending（给「移人」用）、u11 pending（给「开脱」用）、u8 excused（给「开脱恢复」用） */
async function mkFreezeIssue(type, status) {
  const id = await mkIssue(type, status);
  const m5 = await mkMember(id, 5, '开发甲', 'pending');
  const m6 = await mkMember(id, 6, '开发乙', 'pending');
  const m11 = await mkMember(id, 11, '开发戊', 'pending');
  const m8 = await mkMember(id, 8, '开发丙', 'excused');
  await C.run(`UPDATE sys_issues SET assigned_to = 5, assigned_to_name = '开发甲', assigned_at = datetime('now','localtime') WHERE id = ?`, [id]);
  return { id, m5, m6, m8, m11 };
}

/** 依次调五个成员端点（顺序固定：reassign / 加人 / 移人 / excuse / supersede-excuse；各自动用互不相干的目标），返回 [{ name, status, code, body }]。
 *  tok 缺省 = admin。改派带入新账号 14，加人带入新账号 10——两个不同的有效账号，正常态下加人真走「新增」分支（不是「已在册跳过」）。 */
async function callFive({ id, m6, m8, m11 }, tok) {
  const t = tok || adminTok;
  const out = [];
  const push = async (name, p) => { const r = await p; out.push({ name, status: r.status, code: r.body && r.body.code, body: r.body }); };
  await push('reassign', call('POST', `/api/sys-issues/${id}/reassign`, t, { reason: 'B 测试改派', member_ids: [5, 6, 8, 11, 14] }));
  await push('add', call('POST', `/api/sys-issues/${id}/dev-assignees`, t, { user_ids: [10] }));
  await push('remove', call('DELETE', `/api/sys-issues/${id}/dev-assignees/${m6}`, t, { reason: 'B 测试移人' }));
  await push('excuse', call('POST', `/api/sys-issues/${id}/dev-assignees/${m11}/excuse`, t, { reason: 'B 测试开脱' }));
  await push('supersede-excuse', call('POST', `/api/sys-issues/${id}/dev-assignees/${m8}/supersede-excuse`, t, { reason: 'B 测试开脱恢复' }));
  return out;
}
const NAMES = ['reassign', 'add', 'remove', 'excuse', 'supersede-excuse'];
/** 逐端点「名:状态码:错误码」，用来和下面的期望数组做全等（不再用 every(code !== FREEZE) 这种只排除一种码的弱断言） */
function fmt(res) { return res.map(x => `${x.name}:${x.status}:${x.code || ''}`); }
const EXPECT_ALL_200 = ['reassign:200:', 'add:200:', 'remove:200:', 'excuse:200:', 'supersede-excuse:200:'];
/** 普通暂缓的 feature（无异常轮、最近一次暂缓不来自线上异常）：reassign / excuse / supersede 被族门 INVALID_STATUS，加人 / 移人 200 */
const EXPECT_PLAIN_HOLD_FEATURE = ['reassign:409:INVALID_STATUS', 'add:200:', 'remove:200:', 'excuse:409:INVALID_STATUS', 'supersede-excuse:409:INVALID_STATUS'];
const EXPECT_ALL_NOT_BOUND = ['reassign:403:NOT_BOUND_LIAISON', 'add:403:NOT_BOUND_LIAISON', 'remove:403:NOT_BOUND_LIAISON', 'excuse:403:NOT_BOUND_LIAISON', 'supersede-excuse:403:NOT_BOUND_LIAISON'];

/** 本人自移除：以 userId 的普通令牌 DELETE 自己的实例 */
function selfRemove(issueId, memberId, userId) {
  return call('DELETE', `/api/sys-issues/${issueId}/dev-assignees/${memberId}`, userTok(userId), { reason: '本人自移除测试' });
}

async function expectAllFrozen(label, issue, code = FREEZE) {
  const before = await writeFootprint(issue.id);
  const res = await callFive(issue);
  assert.deepStrictEqual(res.map(x => x.name), NAMES, `${label}：五个端点都调到了`);
  for (const x of res) {
    assert.strictEqual(x.status, 409, `${label}：${x.name} 应 409，实得 ${x.status} ${x.code}`);
    assert.strictEqual(x.code, code, `${label}：${x.name} 错误码应为 ${code}，实得 ${x.code}`);
  }
  assert.deepStrictEqual(await writeFootprint(issue.id), before, `${label}：成员表 / 成员事件 / 时间线 / 主表一行未动`);
}

async function sectionFreeze() {
  const I = C.I;
  const assertFrozen = I.assertRosterNotFrozen;
  const readFlags = I.readOnlineFaultFreezeFlagsInTxn;
  assert.strictEqual(typeof assertFrozen, 'function', '_internals 导出 assertRosterNotFrozen');
  assert.strictEqual(typeof readFlags, 'function', '_internals 导出 readOnlineFaultFreezeFlagsInTxn');
  const F = (a, b) => ({ hasOpenFault: a, lastHoldFromOnlineFault: b });
  const throwsCode = (fn) => { try { fn(); return null; } catch (e) { return { code: e.code, httpStatus: e.httpStatus, message: e.message }; } };

  // ── B1 纯函数 ──
  {
    for (const bad of [undefined, null, {}, 'x', 1, [], { hasOpenFault: true }, { lastHoldFromOnlineFault: false },
      { hasOpenFault: 1, lastHoldFromOnlineFault: false }, { hasOpenFault: false, lastHoldFromOnlineFault: 'false' },
      { hasOpenFault: null, lastHoldFromOnlineFault: false }, { hasOpenFault: undefined, lastHoldFromOnlineFault: true }]) {
      const e = throwsCode(() => assertFrozen('feature', '开发中', bad));
      assert.ok(e && e.code === 'ROSTER_FREEZE_FLAGS_INVARIANT' && e.httpStatus === 500, `B1：flags=${JSON.stringify(bad)} 应 500 ROSTER_FREEZE_FLAGS_INVARIANT，实得 ${JSON.stringify(e)}`);
    }
    // 缺第三参数：旧调用形态（两参）必须 fail-closed，不得静默当 false 放行
    assert.strictEqual(throwsCode(() => assertFrozen('bug', '处理中')).code, 'ROSTER_FREEZE_FLAGS_INVARIANT', 'B1：两参旧调用形态 500，不静默放行');
    assert.strictEqual(throwsCode(() => assertFrozen('bug', '已暂缓')).code, 'ROSTER_FREEZE_FLAGS_INVARIANT', 'B1：bug 已暂缓的两参调用也先报 INVARIANT，不退回旧 HOLD_ROSTER_FROZEN');
    // 判定顺序与组合
    assert.strictEqual(throwsCode(() => assertFrozen('feature', '开发中', F(false, false))), null, 'B1：(false,false) feature 放行');
    assert.strictEqual(throwsCode(() => assertFrozen('feature', '已暂缓', F(false, false))), null, 'B1：(false,false) feature 已暂缓放行（原行为不变）');
    for (const type of ['feature', 'improvement', 'config', 'bug']) {
      for (const flags of [F(true, false), F(false, true), F(true, true)]) {
        const e = throwsCode(() => assertFrozen(type, '开发中', flags));
        assert.ok(e && e.code === FREEZE && e.httpStatus === 409 && e.message === '线上异常期间成员名单已冻结，请先处理线上异常', `B1：${type} ${JSON.stringify(flags)} → 409 ${FREEZE}（不分类型），实得 ${JSON.stringify(e)}`);
      }
    }
    const bugHold = throwsCode(() => assertFrozen('bug', '已暂缓', F(false, false)));
    assert.ok(bugHold && bugHold.code === 'HOLD_ROSTER_FROZEN' && bugHold.httpStatus === 409 && bugHold.message === '暂缓期成员名单已冻结，请先恢复（resume）后再调整', 'B1：bug 已暂缓 (false,false) 仍是原 HOLD_ROSTER_FROZEN（码与消息不变）');
    assert.strictEqual(throwsCode(() => assertFrozen('bug', '已暂缓', F(true, true))).code, FREEZE, 'B1：线上异常判据先于 bug 判据');
    assert.strictEqual(throwsCode(() => assertFrozen('config', '已暂缓', F(false, false))), null, 'B1：config 已暂缓 (false,false) 放行（bug-only 口径不变）');
    ok('[B1] assertRosterNotFrozen 纯函数：第三参数缺失 / 缺键 / 非布尔（12 种）与两参旧形态一律 500 ROSTER_FREEZE_FLAGS_INVARIANT；(true|false 任一为真) 四类型都 409 ONLINE_FAULT_ROSTER_FROZEN 且先于 bug 判据；bug 已暂缓 (false,false) 仍 HOLD_ROSTER_FROZEN；feature / config 放行');
  }

  // ── B2 标志读取：严格布尔 ──
  {
    const idA = await mkIssue('feature', '开发中');
    await seedFault(idA, 1);
    const idB = await mkIssue('feature', '已暂缓');
    await seedHoldTimeline(idB, '线上异常');
    const idC = await mkIssue('feature', '开发中');
    await seedFault(idC, 1, { outcome: 'cancelled' });
    const idD = await mkIssue('feature', '已暂缓');
    await seedHoldTimeline(idD, '开发中');
    const idE = await mkIssue('feature', '开发中');
    await seedHoldTimeline(idE, '线上异常');   // 主状态不是已暂缓：判据② 不查，恒 false
    const cases = [
      [idA, '开发中', F(true, false)], [idB, '已暂缓', F(false, true)], [idC, '开发中', F(false, false)],
      [idD, '已暂缓', F(false, false)], [idE, '开发中', F(false, false)],
    ];
    for (const [id, status, expected] of cases) {
      const got = await readFlags(id, status);
      assert.deepStrictEqual(got, expected, `B2：单 ${id}（${status}）标志应为 ${JSON.stringify(expected)}，实得 ${JSON.stringify(got)}`);
      assert.strictEqual(typeof got.hasOpenFault, 'boolean', 'B2：hasOpenFault 是布尔');
      assert.strictEqual(typeof got.lastHoldFromOnlineFault, 'boolean', 'B2：lastHoldFromOnlineFault 是布尔');
    }
    ok('[B2] readOnlineFaultFreezeFlagsInTxn：未结束轮 → hasOpenFault=true；已结束轮不算；暂缓流水来自线上异常且主状态已暂缓 → lastHoldFromOnlineFault=true；非已暂缓恒 false；两个键恒为严格布尔');
  }

  // ── B3 判据①：未结束异常轮，任一状态冻结 ──
  {
    for (const [type, status] of [['feature', '开发中'], ['feature', '已暂缓'], ['bug', '处理中'], ['bug', '已暂缓'], ['improvement', '开发中'], ['config', '处理中']]) {
      const issue = await mkFreezeIssue(type, status);
      await seedFault(issue.id, 1);
      await expectAllFrozen(`B3 判据① ${type}/${status}`, issue);
    }
    // 对接人身份（修复批 2·预筛）：intake_liaison_id 指向有效的非管理员账号（14 号 role=user / active），用该对接人的令牌跑五端点——
    //   通过了权限闸之后同样被冻结拦下（409，不是 403）；remove 的目标是 6 号的实例（别人的，不是本人自移除）。
    {
      const issue = await mkFreezeIssue('feature', '开发中');
      await C.run('UPDATE sys_issues SET intake_liaison_id = 14 WHERE id = ?', [issue.id]);
      await seedFault(issue.id, 1);
      const before = await writeFootprint(issue.id);
      const res = await callFive(issue, userTok(14, '开发己'));
      assert.deepStrictEqual(fmt(res), NAMES.map(n => `${n}:409:${FREEZE}`), `B3 对接人（14 号，intake_liaison_id=14）有未结束异常轮：五端点全 409 ${FREEZE}，实得 ${JSON.stringify(fmt(res))}`);
      assert.deepStrictEqual(await writeFootprint(issue.id), before, 'B3 对接人：被拒后写入快照不变');
    }
    // 对照 1：同样的单没有未结束轮 → 不冻结（开发中 feature 五端点全 200，证明上面的 409 不是别的闸拦的）
    //   改派带入账号 14、加人带入账号 10（互不相同的有效账号）：两个端点都真走了新增分支，而不是「已在册跳过」。
    const control = await mkFreezeIssue('feature', '开发中');
    const res = await callFive(control);
    assert.deepStrictEqual(fmt(res), EXPECT_ALL_200, `B3 对照：无异常轮的开发中 feature 五端点全 200，实得 ${JSON.stringify(fmt(res))}`);
    const addBody = res.find(x => x.name === 'add').body;
    assert.deepStrictEqual({ added: addBody.added_dev_assignee_ids.length, skipped: addBody.skipped_user_ids.length }, { added: 1, skipped: 0 }, 'B3 对照：加人端点真新增 1 人、没有跳过');
    assert.deepStrictEqual((await liveRoster(control.id)).map(m => m.user_id).filter(u => u === 10 || u === 14), [10, 14], 'B3 对照：改派带入 14、加人带入 10，两个新账号都进了在册花名册');
    // 对照 2：只有已结束的轮（取消 / 排除 / 转修复 / 作废）→ 不冻结，五端点逐个 200（与上面无异常轮对照同一组期望）
    for (const outcome of ['cancelled', 'excluded', 'fix_started', 'voided']) {
      const issue = await mkFreezeIssue('feature', '开发中');
      await seedFault(issue.id, 1, { outcome });
      const r = await callFive(issue);
      assert.deepStrictEqual(fmt(r), EXPECT_ALL_200, `B3 对照：只有已结束轮（${outcome}）五端点全 200，实得 ${JSON.stringify(fmt(r))}`);
    }
    // 对照 3：别的单的未结束轮不影响本单
    const other = await mkIssue('feature', '开发中');
    await seedFault(other, 1);
    const mine = await mkFreezeIssue('feature', '开发中');
    const r3 = await callFive(mine);
    assert.deepStrictEqual(fmt(r3), EXPECT_ALL_200, 'B3 对照：别的单有未结束轮，本单五端点全 200');
    ok('[B3] 判据①：6 种（类型 × 状态）单插一条未结束异常轮（outcome IS NULL）→ 五端点全 409 ONLINE_FAULT_ROSTER_FROZEN，成员表 / 事件 / 时间线 / 主表一行未动；有效非管理员对接人（intake_liaison_id=14）的令牌同样五端点全 409、快照不变（remove 目标是别人的实例）；对照（逐端点断言完整状态码 + 错误码）：无异常轮、只有已结束轮（四种 outcome）、别单的未结束轮 → 五端点全 200，且加人 / 改派真新增了不同的有效账号');
  }

  // ── B3b 本人自移除（codex 642 L-2）：DELETE 自己同样被冻结；对照：正常开发态自移除 200 ──
  {
    // 未结束异常轮：feature 开发中 / bug 处理中 / feature 已暂缓 三种
    for (const [type, status] of [['feature', '开发中'], ['bug', '处理中'], ['feature', '已暂缓']]) {
      const issue = await mkFreezeIssue(type, status);
      await seedFault(issue.id, 1);
      const before = await writeFootprint(issue.id);
      const r = await selfRemove(issue.id, issue.m5, 5);
      assert.deepStrictEqual({ s: r.status, c: r.body && r.body.code }, { s: 409, c: FREEZE }, `B3b 异常轮 ${type}/${status}：本人自移除应 409 ${FREEZE}，实得 ${r.status} ${JSON.stringify(r.body)}`);
      assert.deepStrictEqual(await writeFootprint(issue.id), before, `B3b 异常轮 ${type}/${status}：自移除被拒后写入快照不变`);
    }
    // 异常来源暂缓：feature / bug 已暂缓、最近一次暂缓来自线上异常、无未结束轮
    for (const type of ['feature', 'bug']) {
      const issue = await mkFreezeIssue(type, '已暂缓');
      await seedHoldTimeline(issue.id, '线上异常');
      const before = await writeFootprint(issue.id);
      const r = await selfRemove(issue.id, issue.m5, 5);
      assert.deepStrictEqual({ s: r.status, c: r.body && r.body.code }, { s: 409, c: FREEZE }, `B3b 异常来源暂缓 ${type}：本人自移除应 409 ${FREEZE}，实得 ${r.status} ${JSON.stringify(r.body)}`);
      assert.deepStrictEqual(await writeFootprint(issue.id), before, `B3b 异常来源暂缓 ${type}：自移除被拒后写入快照不变`);
    }
    // 对照：没有异常、正常开发态的 feature，本人自移除 200 且实例已软删
    const normal = await mkFreezeIssue('feature', '开发中');
    const ok200 = await selfRemove(normal.id, normal.m5, 5);
    assert.strictEqual(ok200.status, 200, `B3b 对照：正常开发态本人自移除应 200，实得 ${ok200.status} ${JSON.stringify(ok200.body)}`);
    assert.notStrictEqual((await instance(normal.m5)).removed_at, null, 'B3b 对照：自移除后实例已软删');
    ok('[B3b] 本人自移除：未结束异常轮（feature 开发中 / bug 处理中 / feature 已暂缓）与异常来源暂缓（feature / bug）下，开发本人 DELETE 自己 → 409 ONLINE_FAULT_ROSTER_FROZEN 且写入快照不变；对照：正常开发态本人自移除 200 并软删');
  }

  // ── B3c 非管理员非对接人（预筛 LOW-1）：权限闸先于冻结 ──
  {
    const frozen = await mkFreezeIssue('feature', '开发中');   // 有未结束异常轮，intake_liaison_id 为空：在册开发 5 号 / 非成员 10 号都不是对接人
    await seedFault(frozen.id, 1);
    for (const who of [5, 10]) {
      const before = await writeFootprint(frozen.id);
      const res = await callFive(frozen, userTok(who));
      // remove 的目标 m6 属于 6 号，不是本人（5 / 10）→ 非本人、非对接人 → 403
      assert.deepStrictEqual(fmt(res), EXPECT_ALL_NOT_BOUND, `B3c ${who} 号普通开发令牌（单有未结束异常轮）：五端点全 403 NOT_BOUND_LIAISON（不是 409 冻结），实得 ${JSON.stringify(fmt(res))}`);
      assert.deepStrictEqual(await writeFootprint(frozen.id), before, `B3c ${who} 号：被拒后写入快照不变`);
    }
    // 对照：没有异常轮的单上同一身份同样 403（权限闸与冻结无关，不是冻结在拦）
    const clean = await mkFreezeIssue('feature', '开发中');
    const resClean = await callFive(clean, userTok(5));
    assert.deepStrictEqual(fmt(resClean), EXPECT_ALL_NOT_BOUND, `B3c 对照：无异常轮的单上同一普通令牌同样 403，实得 ${JSON.stringify(fmt(resClean))}`);
    ok('[B3c] 非管理员非对接人（5 号在册开发 / 10 号非成员的普通令牌）对有未结束异常轮的单：reassign / 加人 / 移人（非本人目标）/ excuse / supersede-excuse 全 403 NOT_BOUND_LIAISON，不是 409；写入快照不变；对照：无异常轮的单同样 403');
  }

  // ── B4 判据②：已暂缓 + 最近一次暂缓来自线上异常 + 无未结束轮 ──
  {
    for (const type of ['feature', 'bug']) {
      const issue = await mkFreezeIssue(type, '已暂缓');
      await seedHoldTimeline(issue.id, '线上异常');
      assert.strictEqual((await C.get('SELECT COUNT(*) c FROM sys_issue_online_faults WHERE issue_id = ?', [issue.id])).c, 0, 'B4：本单没有任何异常轮');
      await expectAllFrozen(`B4 判据② ${type}`, issue);
    }
    // 判据② 先于族门：feature 已暂缓（D_PRE）原本会被族门判 INVALID_STATUS 的 reassign / excuse / supersede，也先报冻结
    ok('[B4] 判据②：feature 与 bug 各一张，已暂缓且最近一次暂缓流水 from_status=线上异常、无未结束轮 → 五端点全 409 ONLINE_FAULT_ROSTER_FROZEN（bug 单不是原 HOLD_ROSTER_FROZEN；冻结先于族门），一行未动');
  }

  // ── B5 「最近一次」口径、杂项行、对照组 ──
  {
    // 更早来自线上异常、最近来自开发中 → feature 不冻结；五端点沿用普通暂缓单的原行为
    const older = await mkFreezeIssue('feature', '已暂缓');
    await seedHoldTimeline(older.id, '线上异常');
    await seedHoldTimeline(older.id, '开发中');
    const r1 = await callFive(older);
    assert.deepStrictEqual(fmt(r1), EXPECT_PLAIN_HOLD_FEATURE, `B5：更早来自线上异常、最近来自开发中 → 不冻结（与普通暂缓 feature 同：reassign / excuse / supersede 被族门 INVALID_STATUS，加人 / 移人 200），实得 ${JSON.stringify(r1)}`);

    // 反过来：更早来自开发中、最近来自线上异常 → 冻结
    const newer = await mkFreezeIssue('feature', '已暂缓');
    await seedHoldTimeline(newer.id, '开发中');
    await seedHoldTimeline(newer.id, '线上异常');
    await expectAllFrozen('B5 最近一次来自线上异常', newer);

    // 最近一次来自线上异常之后，又有别的流水（备注行、与暂缓无关的状态变化行）→ 仍以「最近一次暂缓流水」为准，冻结
    const trailing = await mkFreezeIssue('feature', '已暂缓');
    await seedHoldTimeline(trailing.id, '线上异常');
    await C.run(`INSERT INTO sys_issue_timeline (issue_id, event_type, summary, operator_id, operator_name) VALUES (?, 'note', '之后的一条备注', 1, '管理员')`, [trailing.id]);
    await C.run(`INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, action_code, operator_id, operator_name) VALUES (?, 'status_change', '待指派', '开发中', 'assign', 1, '管理员')`, [trailing.id]);
    await expectAllFrozen('B5 暂缓流水之后又有别的流水（不要求暂缓是最近一次状态变化）', trailing);

    // 杂项行不抢占「最近一次暂缓流水」：action_code='hold' 但 event_type 不是 status_change / to_status 不是已暂缓
    const decoy = await mkFreezeIssue('feature', '已暂缓');
    await seedHoldTimeline(decoy.id, '线上异常');
    await seedHoldTimeline(decoy.id, '开发中', { eventType: 'note', toStatus: null });          // 备注行带 action_code='hold'
    await seedHoldTimeline(decoy.id, '开发中', { toStatus: '开发中' });                          // 状态变化行带 action_code='hold' 但不是暂缓到已暂缓
    await expectAllFrozen('B5 杂项 hold 行不抢占最近一次暂缓流水', decoy);

    // 自动暂缓（超期自动暂缓沿用 action_code='hold'）与手动暂缓同口径：最近一次若来自开发中则不冻结（不排除自动暂缓，F8）
    const autoHold = await mkFreezeIssue('feature', '已暂缓');
    await seedHoldTimeline(autoHold.id, '线上异常');
    await seedHoldTimeline(autoHold.id, '待验证', { summary: '超期自动暂缓（测试）' });
    const r5 = await callFive(autoHold);
    assert.deepStrictEqual(fmt(r5), EXPECT_PLAIN_HOLD_FEATURE, `B5：最近一次暂缓（含自动暂缓）来自待验证 → 不冻结，五端点同普通暂缓 feature，实得 ${JSON.stringify(fmt(r5))}`);

    // 普通暂缓对照：feature 无异常轮、最近暂缓来自开发中 → 行为不变
    const plain = await mkFreezeIssue('feature', '已暂缓');
    await seedHoldTimeline(plain.id, '开发中');
    const r6 = await callFive(plain);
    assert.deepStrictEqual(fmt(r6), EXPECT_PLAIN_HOLD_FEATURE, `B5 对照：普通暂缓 feature 五端点行为不变，实得 ${JSON.stringify(fmt(r6))}`);
    const noHold = await mkFreezeIssue('feature', '已暂缓');   // 已暂缓但时间线里一条暂缓流水都没有（历史数据）
    const r6b = await callFive(noHold);
    assert.deepStrictEqual(fmt(r6b), EXPECT_PLAIN_HOLD_FEATURE, `B5 对照：已暂缓但没有暂缓流水 → 不冻结，五端点同普通暂缓 feature，实得 ${JSON.stringify(fmt(r6b))}`);

    // bug 普通暂缓：仍是原 HOLD_ROSTER_FROZEN
    const bugPlain = await mkFreezeIssue('bug', '已暂缓');
    await seedHoldTimeline(bugPlain.id, '处理中');
    await expectAllFrozen('B5 对照：bug 普通暂缓', bugPlain, 'HOLD_ROSTER_FROZEN');
    ok('[B5] 「最近一次」口径：更早线上异常 / 最近开发中 → feature 不冻结；反过来 → 冻结；其后再有备注 / 别的状态流水仍冻结；action_code=\'hold\' 的备注行与非「到已暂缓」行不抢占；自动暂缓同口径；对照：普通暂缓 feature 五端点行为不变、bug 普通暂缓仍是原 HOLD_ROSTER_FROZEN');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// [R2b] 登记 / 表态与自动排除 / 取消 / 登记截图下载（矩阵 2.1）+ 时间线写点（矩阵 2.13）
// ═══════════════════════════════════════════════════════════════════════════

const PNG = (tag) => Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from(`r2b-shot-${tag}`)]);
const uploadDir = () => require('./_sys-attach-test-deps').UPLOAD_DIR;   // 与被测模块同一份进程私有上传根

/** multipart/form-data 请求（字段值为 undefined 的键不发；文件字段名固定 files） */
function callMultipart(p, tok, fields, files) {
  return new Promise((resolve, reject) => {
    const boundary = '----r2bBoundary' + Date.now().toString(16) + Math.random().toString(16).slice(2);
    const chunks = [];
    for (const [k, v] of Object.entries(fields || {})) {
      if (v === undefined) continue;
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${k}"\r\n\r\n${v}\r\n`, 'utf8'));
    }
    for (const f of (files || [])) {
      chunks.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="files"; filename="${f.name}"\r\nContent-Type: ${f.type || 'application/octet-stream'}\r\n\r\n`, 'latin1'));
      chunks.push(f.data, Buffer.from('\r\n'));
    }
    chunks.push(Buffer.from(`--${boundary}--\r\n`));
    const body = Buffer.concat(chunks);
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'POST', headers: {
      'Authorization': 'Bearer ' + tok, 'Content-Type': `multipart/form-data; boundary=${boundary}`, 'Content-Length': body.length,
    } }, (r) => {
      let b = '';
      r.on('data', ch => b += ch);
      r.on('end', () => { let j = null; try { j = b ? JSON.parse(b) : null; } catch (e) { j = { _raw: b }; } resolve({ status: r.statusCode, body: j }); });
    });
    req.on('error', reject);
    req.write(body);
    req.end();
  });
}

/** 下载请求：返回状态码、原始字节与（若是 JSON 错误体）解析后的 body */
function download(p, tok) {
  return new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port, path: p, method: 'GET', headers: { 'Authorization': 'Bearer ' + tok } }, (r) => {
      const bufs = [];
      r.on('data', ch => bufs.push(ch));
      r.on('end', () => {
        const buf = Buffer.concat(bufs);
        let j = null;
        if (String(r.headers['content-type'] || '').includes('json')) { try { j = JSON.parse(buf.toString('utf8')); } catch (e) { j = null; } }
        resolve({ status: r.statusCode, buf, body: j });
      });
    });
    req.on('error', reject);
    req.end();
  });
}

const creatorTok = () => userTok(14, '建单人14');
const reportTo = (id, tok, fields, files) => callMultipart(`/api/sys-issues/${id}/online-fault`, tok,
  { symptom: '登录后页面白屏', expected_fault_count: '0', ...(fields || {}) }, files);
const stateTo = (id, tok, faultId, note) => call('POST', `/api/sys-issues/${id}/online-fault/statement`, tok, { fault_id: faultId, note });
const cancelTo = (id, tok, faultId, reason) => call('POST', `/api/sys-issues/${id}/online-fault/cancel`, tok, { fault_id: faultId, reason });

async function mkRelease(status, kind, no) {
  const r = await C.run(`INSERT INTO sys_releases (release_no, status, release_kind, created_by, created_by_name) VALUES (?, ?, ?, 1, '管理员')`, [no, status, kind]);
  return r.lastID;
}

/** 已上线单（建单人缺省 14，非花名册、非 admin）；members = [[user_id, 名, dev_status]…]，assigned 缺省取第一个成员 */
async function mkOnline(o = {}) {
  const id = await mkIssue(o.type || 'feature', '已上线');
  const creator = o.creator === undefined ? 14 : o.creator;
  const members = o.members === undefined ? [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code']] : o.members;
  const assigned = o.assigned === undefined ? (members[0] ? members[0][0] : null) : o.assigned;
  await C.run(
    `UPDATE sys_issues SET created_by = ?, created_by_name = ?, assigned_to = ?, assigned_to_name = ?, released_at = ?, release_id = ?,
       online_source = ?, post_release_acceptance = ? WHERE id = ?`,
    [creator, `建单人${creator}`, assigned, assigned === null ? null : `开发${assigned}`, o.releasedAt === undefined ? '2026-12-10 10:00:00' : o.releasedAt,
      o.releaseId === undefined ? null : o.releaseId, o.onlineSource === undefined ? null : o.onlineSource, o.post === undefined ? null : o.post, id]);
  const ids = {};
  for (const [uid, name, st] of members) ids[uid] = await mkMember(id, uid, name, st);
  return { id, ids };
}

/** 线上异常态单：已上线单 + 直写主状态 + 一轮未结束异常轮（o.priorClosed 为真时先有已结束的第 1 轮、未结束轮是第 2 轮） */
async function mkFault(o = {}) {
  const iss = await mkOnline(o);
  let seq = 1;
  let closedId = null;
  if (o.priorClosed) { closedId = await seedFault(iss.id, 1, { outcome: 'cancelled' }); seq = 2; }
  await C.run(`UPDATE sys_issues SET status = '线上异常' WHERE id = ?`, [iss.id]);
  const faultId = await seedFault(iss.id, seq);
  return { ...iss, faultId, closedId, seq };
}

function diskFiles(issueId) {
  const dirs = [path.join(uploadDir(), 'sys-iteration', String(issueId), 'online-fault'), path.join(uploadDir(), 'sys-iteration', '_pending', String(issueId))];
  return dirs.map(d => (fs.existsSync(d) ? fs.readdirSync(d).sort() : null));
}
/** 一张单的全部相关落点：主表整行、异常轮 / 表态 / 截图整行、时间线整行、花名册整行、磁盘（正式目录 + pending 目录） */
async function ofSnap(issueId) {
  return {
    main: await C.get('SELECT * FROM sys_issues WHERE id = ?', [issueId]),
    faults: await C.all('SELECT * FROM sys_issue_online_faults WHERE issue_id = ? ORDER BY id', [issueId]),
    stmts: await C.all('SELECT * FROM sys_issue_online_fault_statements WHERE issue_id = ? ORDER BY id', [issueId]),
    atts: await C.all('SELECT * FROM sys_issue_online_fault_attachments WHERE issue_id = ? ORDER BY id', [issueId]),
    timeline: await C.all('SELECT * FROM sys_issue_timeline WHERE issue_id = ? ORDER BY id', [issueId]),
    roster: await C.all('SELECT * FROM sys_issue_dev_assignees WHERE issue_id = ? ORDER BY id', [issueId]),
    // R2c 修复批 1（LOW-1）：被拒 / 回滚后成员事件与先行上线执行人集合也必须零变化
    events: await C.all('SELECT * FROM sys_issue_dev_events WHERE issue_id = ? ORDER BY id', [issueId]),
    executors: await C.all('SELECT * FROM sys_fast_release_executors WHERE issue_id = ? ORDER BY id', [issueId]),
    files: diskFiles(issueId),
  };
}
/** 拒绝断言：状态码 + 业务码 + 整张单零变化（含磁盘） */
async function expectReject(label, issueId, fn, httpStatus, code, filesAfter) {
  const before = await ofSnap(issueId);
  if (filesAfter) before.files = filesAfter;   // 仅「已建目录、补偿删文件」的回滚场景：目录留空是预期
  const r = await fn();
  assert.strictEqual(r.status, httpStatus, `${label}：应 ${httpStatus}，实得 ${r.status} ${JSON.stringify(r.body)}`);
  assert.strictEqual(r.body && r.body.code, code, `${label}：业务码应为 ${code}，实得 ${JSON.stringify(r.body)}`);
  assert.deepStrictEqual(await ofSnap(issueId), before, `${label}：被拒后主表 / 异常轮 / 表态 / 截图 / 时间线 / 花名册 / 磁盘零变化`);
  return r;
}
const timelineOf = (id, code) => C.all('SELECT * FROM sys_issue_timeline WHERE issue_id = ? AND action_code = ? ORDER BY id', [id, code]);
const roundsOf = (id) => C.all('SELECT * FROM sys_issue_online_faults WHERE issue_id = ? ORDER BY seq', [id]);
const mainOf = (id) => C.get('SELECT status, release_id, released_at, online_source, assigned_to FROM sys_issues WHERE id = ?', [id]);
const cps = (s) => Array.from(s).length;

// ── [R] 登记 ──
async function sectionReport() {
  // R1 四类单各登记一次：主状态进线上异常、第 1 轮、已上线的批次 / 时间字段原样保留（§4.7）、快照与履历正确
  for (const type of ['feature', 'improvement', 'bug', 'config']) {
    const rel = await mkRelease('已发布', 'normal', `REL-R1-${type}`);
    const iss = await mkOnline({ type, releaseId: rel });
    const r = await reportTo(iss.id, creatorTok(), { symptom: `  ${type} 登录后页面白屏  ` });
    assert.strictEqual(r.status, 200, `R1 ${type}：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.ok, true);
    assert.strictEqual(r.body.seq, 1, `R1 ${type}：第 1 轮`);
    assert.strictEqual(r.body.status, '线上异常');
    assert.deepStrictEqual(await mainOf(iss.id), { status: '线上异常', release_id: rel, released_at: '2026-12-10 10:00:00', online_source: null, assigned_to: 5 }, `R1 ${type}：主状态改线上异常，批次 / 上线时间 / 负责人原样保留`);
    const rounds = await roundsOf(iss.id);
    assert.strictEqual(rounds.length, 1);
    const f = rounds[0];
    assert.strictEqual(f.id, r.body.fault_id);
    assert.strictEqual(f.symptom, `${type} 登录后页面白屏`, `R1 ${type}：症状按 JS trim 后落库`);
    assert.deepStrictEqual([f.reported_by, f.reported_by_name, f.reported_on_behalf], [14, '建单人14', 0], `R1 ${type}：登记人 = 建单人本人，非代登`);
    assert.deepStrictEqual([f.last_release_id, f.last_release_no, f.last_release_kind, f.last_released_at, f.last_online_source_kind],
      [rel, `REL-R1-${type}`, 'normal', '2026-12-10 10:00:00', 'release_publish'], `R1 ${type}：已发布批次快照`);
    assert.strictEqual(f.outcome, null);
    const tl = await timelineOf(iss.id, 'online_fault_report');
    assert.strictEqual(tl.length, 1, `R1 ${type}：履历恰一条 online_fault_report`);
    assert.deepStrictEqual([tl[0].event_type, tl[0].from_status, tl[0].to_status, tl[0].operator_id], ['status_change', '已上线', '线上异常', 14]);
    assert.ok(tl[0].summary.includes(`${type} 登录后页面白屏`), `R1 ${type}：履历摘要含症状`);
    assert.deepStrictEqual(JSON.parse(tl[0].payload_json), { fault_id: f.id, seq: 1, screenshot_count: 0 });
  }
  ok('[R1] 登记：feature / improvement / bug / config 各一张，主状态进线上异常、第 1 轮、批次与上线时间原样保留，快照 / 登记人 / 履历（from / to / operator / payload）逐项正确，症状按 JS trim 落库');

  // R2 快照五种来源
  {
    const emergency = await mkRelease('已发布', 'emergency', 'REL-R2-EMG');
    const planned = await mkRelease('计划中', 'normal', 'REL-R2-PLAN');
    const cases = [
      ['应急批次已发布', { releaseId: emergency }, [emergency, 'REL-R2-EMG', 'emergency', '2026-12-10 10:00:00', 'release_publish']],
      ['批次计划中（历史异常组合）', { releaseId: planned }, [planned, 'REL-R2-PLAN', 'normal', '2026-12-10 10:00:00', 'unknown_legacy']],
      ['批次悬垂（release_id 指向不存在的批次）', { releaseId: 987654 }, [987654, null, null, '2026-12-10 10:00:00', 'unknown_legacy']],
      ['免上线直翻（无批次、online_source=no_commit_acceptance）', { onlineSource: 'no_commit_acceptance' }, [null, null, null, '2026-12-10 10:00:00', 'no_commit_acceptance']],
      ['历史单（无批次、无来源）', {}, [null, null, null, '2026-12-10 10:00:00', 'unknown_legacy']],
      ['历史单 released_at 为空', { releasedAt: null }, [null, null, null, null, 'unknown_legacy']],
      ['批次已发布且 released_at 为空', { releaseId: emergency, releasedAt: null }, [emergency, 'REL-R2-EMG', 'emergency', null, 'release_publish']],
    ];
    for (const [label, over, want] of cases) {
      const iss = await mkOnline(over);
      const r = await reportTo(iss.id, creatorTok());
      assert.strictEqual(r.status, 200, `R2 ${label}：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
      const f = (await roundsOf(iss.id))[0];
      assert.deepStrictEqual([f.last_release_id, f.last_release_no, f.last_release_kind, f.last_released_at, f.last_online_source_kind], want, `R2 ${label}：快照`);
    }
    ok('[R2] 当次上线快照七种来源：应急已发布 / 计划中批次 / 悬垂批次（原 id 照记、编号类型空）/ 免上线直翻 / 无来源历史单 / released_at 为空（含批次已发布）都能登记，快照与方案 §5.3 逐项一致');
  }

  // R3 代登与本人
  {
    const a = await mkOnline();
    assert.strictEqual((await reportTo(a.id, adminTok)).status, 200);
    const fa = (await roundsOf(a.id))[0];
    assert.deepStrictEqual([fa.reported_by, fa.reported_by_name, fa.reported_on_behalf], [1, '管理员', 1], 'R3：admin 替别人的单登记 → reported_on_behalf=1');
    const b = await mkOnline({ creator: 1 });
    assert.strictEqual((await reportTo(b.id, adminTok)).status, 200);
    assert.strictEqual((await roundsOf(b.id))[0].reported_on_behalf, 0, 'R3：admin 就是建单人 → 0');
    const c = await mkOnline();
    assert.strictEqual((await reportTo(c.id, creatorTok())).status, 200);
    assert.strictEqual((await roundsOf(c.id))[0].reported_on_behalf, 0, 'R3：建单人本人 → 0');
    ok('[R3] 代登标志：admin 替别人登记 = 1；admin 自己建的单 / 建单人本人 = 0');
  }

  // R4 随登记上传截图
  {
    const iss = await mkOnline();
    const files = [{ name: 'shot1.png', type: 'image/png', data: PNG('a') }, { name: 'shot2.jpg', type: 'image/jpeg', data: PNG('b') }];
    const r = await reportTo(iss.id, creatorTok(), {}, files);
    assert.strictEqual(r.status, 200, `R4：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.attachments.length, 2);
    const atts = await C.all('SELECT * FROM sys_issue_online_fault_attachments WHERE issue_id = ? ORDER BY id', [iss.id]);
    assert.strictEqual(atts.length, 2, 'R4：截图两行入库');
    for (const [i, a] of atts.entries()) {
      assert.deepStrictEqual([a.issue_id, a.fault_id, a.uploaded_by, a.uploaded_by_name, a.original_name], [iss.id, r.body.fault_id, 14, '建单人14', files[i].name]);
      assert.strictEqual(a.file_size, files[i].data.length);
      assert.ok(new RegExp(`^sys-iteration/${iss.id}/online-fault/[0-9a-f-]{36}\\.(png|jpg)$`).test(a.file_name), `R4：落盘相对路径形态，实得 ${a.file_name}`);
      assert.ok(fs.readFileSync(path.join(uploadDir(), a.file_name)).equals(files[i].data), 'R4：文件内容与上传一致');
    }
    assert.strictEqual(diskFiles(iss.id)[0].length, 2, 'R4：正式目录恰 2 个文件');
    assert.strictEqual(diskFiles(iss.id)[1], null, 'R4：pending 目录已清');
    const tl = (await timelineOf(iss.id, 'online_fault_report'))[0];
    assert.strictEqual(JSON.parse(tl.payload_json).screenshot_count, 2, 'R4：履历 payload 记截图 2 张');
    ok('[R4] 登记随传两张截图：附件两行（issue_id / fault_id / 上传人 / 原名 / 大小）与正式目录两个文件内容一致，pending 目录已清，履历 payload 记截图数');
  }

  // R5 取消后再登记：第二次 expected_fault_count=1，seq=2，旧轮截图仍在
  {
    const iss = await mkOnline();
    const r1 = await reportTo(iss.id, creatorTok(), {}, [{ name: 'r1.png', type: 'image/png', data: PNG('r1') }]);
    assert.strictEqual(r1.status, 200);
    assert.strictEqual((await cancelTo(iss.id, creatorTok(), r1.body.fault_id, '误报')).status, 200);
    await expectReject('R5 第二次登记仍带 expected_fault_count=0', iss.id, () => reportTo(iss.id, creatorTok(), { expected_fault_count: '0' }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const r2 = await reportTo(iss.id, creatorTok(), { expected_fault_count: '1' });
    assert.strictEqual(r2.status, 200, `R5：第二次登记应 200，实得 ${r2.status} ${JSON.stringify(r2.body)}`);
    assert.strictEqual(r2.body.seq, 2);
    assert.deepStrictEqual((await roundsOf(iss.id)).map(f => [f.seq, f.outcome]), [[1, 'cancelled'], [2, null]]);
    assert.strictEqual((await C.all('SELECT id FROM sys_issue_online_fault_attachments WHERE issue_id = ? AND fault_id = ?', [iss.id, r1.body.fault_id])).length, 1, 'R5：第 1 轮截图仍挂在第 1 轮');
    ok('[R5] 登记 → 取消 → 再登记：expected_fault_count 必须随轮次增加（0 报 STALE，1 通过），第二轮 seq=2，已结束轮的截图原样保留');
  }
}

// ── [N] 登记的拒绝路径 ──
async function sectionReportReject() {
  const tokC = creatorTok();
  // N1 入参
  {
    const iss = await mkOnline();
    const bads = [
      ['缺 expected_fault_count', { expected_fault_count: undefined }],
      ["expected_fault_count='01a'", { expected_fault_count: '01a' }],
      ["expected_fault_count='-1'", { expected_fault_count: '-1' }],
      ["expected_fault_count=''", { expected_fault_count: '' }],
      ["expected_fault_count='1.5'", { expected_fault_count: '1.5' }],
      ['缺症状', { symptom: undefined }],
      ['症状全空白（含全角空格）', { symptom: '  　 ' }],
      ['症状 501 个码点', { symptom: '症'.repeat(501) }],
      ['症状首字符 NUL（\\u0000甲）', { symptom: '\u0000甲' }],
      ['症状正文中间 NUL（甲\\u0000乙）', { symptom: '甲\u0000乙' }],
      ['症状纯 NUL（\\u0000）', { symptom: '\u0000' }],
    ];
    for (const [label, over] of bads) await expectReject(`N1 ${label}`, iss.id, () => reportTo(iss.id, tokC, over), 400, 'VALIDATION');
    // JSON 请求体里数字形态的 expected_fault_count 也拒（只收字符串）
    await expectReject('N1 JSON 数字形态 expected_fault_count', iss.id,
      () => call('POST', `/api/sys-issues/${iss.id}/online-fault`, tokC, { symptom: '症状', expected_fault_count: 0 }), 400, 'VALIDATION');
    // 正例：500 个码点（含非 BMP）通过
    const okIss = await mkOnline();
    const r500 = await reportTo(okIss.id, tokC, { symptom: '😀'.repeat(500) });
    assert.strictEqual(r500.status, 200, `N1：500 码点症状应通过，实得 ${r500.status} ${JSON.stringify(r500.body)}`);
    assert.strictEqual(cps((await roundsOf(okIss.id))[0].symptom), 500);
    ok('[N1] 登记入参：缺 / 非数字 / 负 / 空 / 小数的 expected_fault_count、缺症状 / 全空白 / 501 码点 / 含 NUL、JSON 数字形态各 400 VALIDATION 且零变化；500 个非 BMP 码点症状通过');
  }
  // N2 权限、状态、先行上线
  {
    const a = await mkOnline();
    await expectReject('N2 非建单人非 admin（花名册开发）', a.id, () => reportTo(a.id, userTok(5, '开发甲')), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    await expectReject('N2 非建单人非 admin（无关用户）', a.id, () => reportTo(a.id, userTok(11, '开发戊')), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    await expectReject('N2 expected_fault_count 过期（库里已有 0 轮，却传 3）', a.id, () => reportTo(a.id, tokC, { expected_fault_count: '3' }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const b = await mkOnline();
    await seedFault(b.id, 1, { outcome: 'cancelled' });
    await expectReject('N2 expected_fault_count 过期（库里已有 1 轮，传 0）', b.id, () => reportTo(b.id, tokC, { expected_fault_count: '0' }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const c = await mkFault();
    await expectReject('N2 已在线上异常', c.id, () => reportTo(c.id, tokC, { expected_fault_count: '1' }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const d = await mkOnline();
    await C.run(`UPDATE sys_issues SET status = '开发中' WHERE id = ?`, [d.id]);
    await expectReject('N2 主状态不是已上线', d.id, () => reportTo(d.id, tokC), 409, 'ONLINE_FAULT_ROUND_STALE');
    // 权限先于状态 / 轮次：无权的人遇到「状态或轮次也不对」的单，仍是 403 而不是 409（倒过来会向无权者泄露单据状态）
    await expectReject('N2 无权 + 主状态不是已上线', d.id, () => reportTo(d.id, userTok(5, '开发甲'), { expected_fault_count: '3' }), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    await expectReject('N2 无权 + 已在线上异常且 expected_fault_count 过期', c.id, () => reportTo(c.id, userTok(11, '开发戊'), { expected_fault_count: '0' }), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    // 带合法截图但因无权被拒：pending 目录与正式 online-fault 目录都不留文件
    {
      const g = await mkOnline();
      const shots = [{ name: 'noauth1.png', type: 'image/png', data: PNG('noauth1') }, { name: 'noauth2.jpg', type: 'image/jpeg', data: PNG('noauth2') }];
      await expectReject('N2 无权 + 合法截图', g.id, () => reportTo(g.id, userTok(5, '开发甲'), {}, shots), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
      assert.deepStrictEqual(diskFiles(g.id), [null, null], 'N2：无权被拒后 pending 目录与正式 online-fault 目录都没有残留（目录本身也未建）');
      assert.strictEqual((await C.all('SELECT id FROM sys_issue_online_fault_attachments WHERE issue_id = ?', [g.id])).length, 0, 'N2：无权被拒后没有截图行');
    }
    assert.strictEqual((await reportTo(987654, tokC)).status, 404, 'N2：单据不存在 404');
    for (const post of ['pending', 'passed', 'failed_derived']) {
      const f = await mkOnline({ onlineSource: 'authorized_fastlane', post });
      await expectReject(`N2 先行上线单（补验收 ${post}）`, f.id, () => reportTo(f.id, adminTok), 409, 'ONLINE_FAULT_FASTLANE_EXCLUDED');
    }
    ok('[N2] 登记拒绝：非建单人非 admin 403；expected_fault_count 过期 / 已在线上异常 / 主状态不是已上线 409 ONLINE_FAULT_ROUND_STALE；不存在 404；先行上线单三种补验收态各 409 ONLINE_FAULT_FASTLANE_EXCLUDED（admin 也不行）；无权 + 状态 / 轮次不对仍 403（权限先于状态）；无权 + 合法截图 403 且 pending / 正式目录无残留；全部零变化');
  }
  // N3 花名册自检
  {
    const pend = await mkOnline({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'pending']] });
    await expectReject('N3 花名册含 pending', pend.id, () => reportTo(pend.id, tokC), 409, 'ONLINE_FAULT_ROSTER_INVALID');
    const noAssignee = await mkOnline({ assigned: null });
    await expectReject('N3 assigned_to 为空', noAssignee.id, () => reportTo(noAssignee.id, tokC, { assigned_to: '5' }), 409, 'ONLINE_FAULT_ROSTER_INVALID');
    const empty = await mkOnline({ members: [], assigned: 5 });
    await expectReject('N3 花名册为空', empty.id, () => reportTo(empty.id, tokC), 409, 'ONLINE_FAULT_ROSTER_INVALID');
    const removedOnly = await mkOnline({ members: [] });
    await mkMember(removedOnly.id, 5, '开发甲', 'code_submitted', { removedAt: '2026-12-01 10:00:00' });
    await C.run('UPDATE sys_issues SET assigned_to = 5 WHERE id = ?', [removedOnly.id]);
    await expectReject('N3 只有已移除成员', removedOnly.id, () => reportTo(removedOnly.id, tokC), 409, 'ONLINE_FAULT_ROSTER_INVALID');
    ok('[N3] 花名册自检：含 pending / 负责人为空（请求体带 assigned_to 也不读）/ 花名册为空 / 只有已移除成员 各 409 ONLINE_FAULT_ROSTER_INVALID，零变化');
  }
}

// ── [S] 表态与自动排除 ──
async function sectionStatement() {
  // S1 两人花名册：第一人表态不排除，第二人表态自动排除
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code']] });
    const r1 = await stateTo(f.id, userTok(5, '开发甲'), f.faultId, '  我这边没有改动  ');
    assert.strictEqual(r1.status, 200, `S1：第一人应 200，实得 ${r1.status} ${JSON.stringify(r1.body)}`);
    assert.strictEqual(r1.body.excluded, false);
    assert.strictEqual((await mainOf(f.id)).status, '线上异常', 'S1：第一人表态后仍是线上异常');
    const st = await C.get('SELECT * FROM sys_issue_online_fault_statements WHERE fault_id = ? AND user_id = 5', [f.faultId]);
    assert.deepStrictEqual([st.issue_id, st.user_name, st.dev_assignee_id, st.note, st.withdrawn_at], [f.id, '开发甲', f.ids[5], '我这边没有改动', null], 'S1：表态行（成员实例 id、note 按 JS trim）');
    const stTl = await timelineOf(f.id, 'online_fault_statement');
    assert.deepStrictEqual([stTl.length, stTl[0].event_type, stTl[0].operator_id], [1, 'note', 5]);
    assert.strictEqual((await roundsOf(f.id))[0].outcome, null);
    const r2 = await stateTo(f.id, userTok(6, '开发乙'), f.faultId, '同上');
    assert.strictEqual(r2.status, 200);
    assert.strictEqual(r2.body.excluded, true, 'S1：第二人表态触发自动排除');
    assert.strictEqual((await mainOf(f.id)).status, '已上线', 'S1：自动排除回到已上线');
    const rd = (await roundsOf(f.id))[0];
    assert.deepStrictEqual([rd.outcome, rd.outcome_by, rd.outcome_by_name], ['excluded', 6, '开发乙'], 'S1：异常轮 excluded，结束人 = 最后表态的人');
    assert.strictEqual(rd.outcome_note, null, 'S1：自动排除不写 outcome_note（取消才写原因）');
    assert.ok(typeof rd.closed_at === 'string' && rd.closed_at.length > 0, `S1：closed_at 是非空字符串，实得 ${JSON.stringify(rd.closed_at)}`);
    const ex = await timelineOf(f.id, 'online_fault_excluded');
    assert.deepStrictEqual([ex.length, ex[0].event_type, ex[0].from_status, ex[0].to_status, ex[0].operator_id, ex[0].operator_name], [1, 'status_change', '线上异常', '已上线', 6, '开发乙'], 'S1：自动排除履历的操作人 = 触发它的表态人');
    ok('[S1] 两人花名册：甲表态不排除（状态不变、表态行与履历 note 正确）；乙表态自动排除回已上线，异常轮 excluded / 结束人乙，履历 online_fault_excluded 操作人乙');
  }
  // S2 不可操作的人不计入「全员」；其余可操作的人全表态才排除
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted'], [10, '开发丁', 'code_submitted'],
      [12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code'], [8, '开发丙', 'excused']] });
    for (const [uid, label] of [[12, '停用账号'], [9, 'viewer 账号'], [8, '开脱成员']]) {
      await expectReject(`S2 ${label}表态`, f.id, () => stateTo(f.id, userTok(uid), f.faultId, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    }
    assert.strictEqual((await stateTo(f.id, userTok(5, '开发甲'), f.faultId, '甲')).body.excluded, false);
    assert.strictEqual((await stateTo(f.id, userTok(6, '开发乙'), f.faultId, '乙')).body.excluded, false);
    assert.strictEqual((await mainOf(f.id)).status, '线上异常', 'S2：可操作的人还差一个，不排除');
    const last = await stateTo(f.id, userTok(10, '开发丁'), f.faultId, '丁');
    assert.strictEqual(last.body.excluded, true, 'S2：可操作集合 {5,6,10} 全表态 → 排除（停用 / viewer / 开脱的人不在其中）');
    assert.strictEqual((await mainOf(f.id)).status, '已上线');
    ok('[S2] 停用 / viewer / 开脱成员表态 403 ONLINE_FAULT_NOT_OPERABLE_DEV 且零变化；他们不计入「全员」：可操作的 5、6、10 逐个表态，前两人不排除，第三人自动排除');
  }
  // S3 花名册里没有一个可操作的人：谁都不能表态，也就不会触发排除
  {
    const f = await mkFault({ members: [[12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code']], assigned: 12 });
    for (const uid of [12, 9, 5, 11]) await expectReject(`S3 用户 ${uid} 表态`, f.id, () => stateTo(f.id, userTok(uid), f.faultId, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    assert.deepStrictEqual([(await mainOf(f.id)).status, (await roundsOf(f.id))[0].outcome], ['线上异常', null], 'S3：状态与异常轮不变');
    ok('[S3] 花名册里没有可操作的开发：停用 / viewer / 非成员表态全 403，不触发排除（空集合经端点不可达——表态人自己必在可操作集合内；空集合 shouldAutoExclude=false 由规则脚本覆盖）');
  }
  // S4 非成员、admin
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code']] });
    await expectReject('S4 非成员开发', f.id, () => stateTo(f.id, userTok(11, '开发戊'), f.faultId, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    await expectReject('S4 admin（不在花名册）', f.id, () => stateTo(f.id, adminTok, f.faultId, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    await expectReject('S4 建单人（不在花名册）', f.id, () => stateTo(f.id, creatorTok(), f.faultId, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    const rm = await mkFault({ members: [[6, '开发乙', 'no_code']] });
    await mkMember(rm.id, 5, '开发甲', 'code_submitted', { removedAt: '2026-12-01 10:00:00' });
    await expectReject('S4 已移出花名册的原成员', rm.id, () => stateTo(rm.id, userTok(5, '开发甲'), rm.faultId, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    // 权限先于状态 / 轮次：无权者遇到已上线（无未结束轮）的单或过期 fault_id，仍是 403 而不是 409
    const plain = await mkOnline();
    await expectReject('S4 无权 + 主状态已上线（无未结束轮）', plain.id, () => stateTo(plain.id, userTok(11, '开发戊'), 1, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    await expectReject('S4 无权 + fault_id 已过期', f.id, () => stateTo(f.id, userTok(11, '开发戊'), 987654, '想排除'), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    assert.strictEqual((await stateTo(987654, userTok(5), 1, '想排除')).status, 404, 'S4：单据不存在 404');
    ok('[S4] 非成员开发 / admin / 建单人 / 已移出花名册的原成员表态 403 ONLINE_FAULT_NOT_OPERABLE_DEV 零变化（含无权 + 已上线 / fault_id 过期仍 403，权限先于状态）；不存在的单 404');
  }
  // S5 说明长度与格式
  {
    const mk = () => mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted'], [8, '开发丙', 'code_submitted']] });
    const a = await mk();
    for (const [label, note] of [['0 码点', ''], ['全空白（含全角空格）', ' 　 \t'], ['481 码点', '说'.repeat(481)], ['481 个非 BMP 码点', '😀'.repeat(481)]]) {
      await expectReject(`S5 ${label}`, a.id, () => stateTo(a.id, userTok(5), a.faultId, note), 400, 'VALIDATION');
    }
    await expectReject('S5 缺 note', a.id, () => call('POST', `/api/sys-issues/${a.id}/online-fault/statement`, userTok(5), { fault_id: a.faultId }), 400, 'VALIDATION');
    for (const [label, fid] of [['缺 fault_id', undefined], ['fault_id=0', 0], ['fault_id=-3', -3], ["fault_id='abc'", 'abc'], ["fault_id='1e0'", '1e0'], ['fault_id=1.5', 1.5]]) {
      await expectReject(`S5 ${label}`, a.id, () => call('POST', `/api/sys-issues/${a.id}/online-fault/statement`, userTok(5), { fault_id: fid, note: '想排除' }), 400, 'VALIDATION');
    }
    for (const [label, note] of [['首字符 NUL', '\u0000甲'], ['正文中间 NUL', '甲\u0000乙'], ['纯 NUL', '\u0000']]) {
      await expectReject(`S5 说明${label}`, a.id, () => stateTo(a.id, userTok(5), a.faultId, note), 400, 'VALIDATION');
    }
    const r480 = await stateTo(a.id, userTok(5), a.faultId, '😀'.repeat(480));
    assert.strictEqual(r480.status, 200, `S5：480 个非 BMP 码点应通过，实得 ${r480.status} ${JSON.stringify(r480.body)}`);
    assert.strictEqual(cps((await C.get('SELECT note FROM sys_issue_online_fault_statements WHERE fault_id = ? AND user_id = 5', [a.faultId])).note), 480);
    const r2 = await stateTo(a.id, userTok(6), a.faultId, '　　全角空格包住的说明　　');
    assert.strictEqual(r2.status, 200);
    assert.strictEqual((await C.get('SELECT note FROM sys_issue_online_fault_statements WHERE fault_id = ? AND user_id = 6', [a.faultId])).note, '全角空格包住的说明', 'S5：全角空格由 JS trim 剥掉后落库');
    ok('[S5] 表态入参：0 码点 / 全空白 / 481 码点（含非 BMP）/ 含 NUL / 缺 note / fault_id 缺或非法（0、负、字母、1e0、小数）各 400 VALIDATION 零变化；480 个非 BMP 码点通过（按码点计）；全角空格包住的说明按 JS trim 落库');
  }
  // S6 轮次过期与重复表态
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']], priorClosed: true });
    await expectReject('S6 旧轮（已结束）fault_id', f.id, () => stateTo(f.id, userTok(5), f.closedId, '想排除'), 409, 'ONLINE_FAULT_ROUND_STALE');
    const other = await mkFault();
    await expectReject('S6 别的单的未结束轮 fault_id', f.id, () => stateTo(f.id, userTok(5), other.faultId, '想排除'), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('S6 根本不存在的 fault_id', f.id, () => stateTo(f.id, userTok(5), 987654, '想排除'), 409, 'ONLINE_FAULT_ROUND_STALE');
    const online = await mkOnline();
    await expectReject('S6 主状态不是线上异常（已上线、无未结束轮）', online.id, () => stateTo(online.id, userTok(5), 1, '想排除'), 409, 'ONLINE_FAULT_ROUND_STALE');
    assert.strictEqual((await stateTo(f.id, userTok(5), f.faultId, '第一次')).status, 200);
    await expectReject('S6 重复表态', f.id, () => stateTo(f.id, userTok(5), f.faultId, '第二次'), 409, 'ONLINE_FAULT_ALREADY_STATED');
    assert.strictEqual((await C.all('SELECT id FROM sys_issue_online_fault_statements WHERE fault_id = ?', [f.faultId])).length, 1, 'S6：重复表态没多出一行');
    ok('[S6] 轮次过期：旧轮 / 别单的轮 / 不存在的轮 / 主状态已不是线上异常 各 409 ONLINE_FAULT_ROUND_STALE；重复表态 409 ONLINE_FAULT_ALREADY_STATED，零变化');
  }
  // S7 自动排除前也要过守卫（修复批 1 MED-2）：两人都可操作、其中一人仍是 pending，最后一人表态触发排除时守卫拦 400 GATE_INVARIANT，整笔回滚
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'pending']] });
    const r1 = await stateTo(f.id, userTok(5, '开发甲'), f.faultId, '甲先表态');
    assert.strictEqual(r1.status, 200, `S7：第一人应 200，实得 ${r1.status} ${JSON.stringify(r1.body)}`);
    assert.strictEqual(r1.body.excluded, false, 'S7：第一人表态未排除');
    assert.strictEqual((await mainOf(f.id)).status, '线上异常', 'S7：第一人表态后仍是线上异常');
    const r2 = await expectReject('S7 最后一人表态触发排除但花名册仍有 pending', f.id, () => stateTo(f.id, userTok(6, '开发乙'), f.faultId, '乙表态'), 400, 'GATE_INVARIANT');
    assert.ok(r2.body.error, 'S7：拒绝带错误文案');
    assert.strictEqual((await C.get('SELECT id FROM sys_issue_online_fault_statements WHERE fault_id = ? AND user_id = 6', [f.faultId])) || null, null, 'S7：乙的表态行不存在（随事务回滚）');
    assert.strictEqual((await mainOf(f.id)).status, '线上异常', 'S7：主状态仍是线上异常');
    assert.strictEqual((await roundsOf(f.id))[0].outcome, null, 'S7：异常轮未结案');
    assert.strictEqual((await timelineOf(f.id, 'online_fault_excluded')).length, 0, 'S7：没有自动排除履历');
    ok('[S7] 自动排除先过守卫：5 号表态 200 未排除；6 号（pending）表态触发排除时被 RELEASE 族门禁拦 400 GATE_INVARIANT，表态行 / 主状态 / 异常轮 / 履历全零变化');
  }
}

// ── [C] 取消 ──
async function sectionCancel() {
  // C1 建单人取消 / admin 取消
  {
    const f = await mkFault();
    const r = await cancelTo(f.id, creatorTok(), f.faultId, '　　误报，是本地缓存问题　　');
    assert.strictEqual(r.status, 200, `C1：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await mainOf(f.id)).status, '已上线');
    const rd = (await roundsOf(f.id))[0];
    assert.deepStrictEqual([rd.outcome, rd.outcome_by, rd.outcome_by_name, rd.outcome_note], ['cancelled', 14, '建单人14', '误报，是本地缓存问题'], 'C1：取消原因按 JS trim 落库');
    assert.ok(rd.closed_at, 'C1：closed_at 有值');
    const tl = await timelineOf(f.id, 'online_fault_cancel');
    assert.deepStrictEqual([tl.length, tl[0].event_type, tl[0].from_status, tl[0].to_status, tl[0].operator_id], [1, 'status_change', '线上异常', '已上线', 14]);
    assert.ok(tl[0].summary.includes('误报，是本地缓存问题'), 'C1：履历摘要含原因');
    const g = await mkFault();
    assert.strictEqual((await cancelTo(g.id, adminTok, g.faultId, '管理员代取消')).status, 200);
    assert.deepStrictEqual([(await roundsOf(g.id))[0].outcome_by, (await mainOf(g.id)).status], [1, '已上线']);
    ok('[C1] 取消：建单人取消 → 已上线，异常轮 cancelled / 结束人 / 原因（JS trim）/ closed_at，履历 online_fault_cancel（from / to / operator / 摘要含原因）；admin 也可取消');
  }
  // C2 拒绝路径
  {
    const f = await mkFault({ priorClosed: true });
    await expectReject('C2 非建单人非 admin（花名册开发）', f.id, () => cancelTo(f.id, userTok(5), f.faultId, '想取消'), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    await expectReject('C2 非建单人非 admin（无关用户）', f.id, () => cancelTo(f.id, userTok(11), f.faultId, '想取消'), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    await expectReject('C2 旧轮（已结束）fault_id', f.id, () => cancelTo(f.id, creatorTok(), f.closedId, '想取消'), 409, 'ONLINE_FAULT_ROUND_STALE');
    const other = await mkFault();
    await expectReject('C2 别的单的未结束轮 fault_id', f.id, () => cancelTo(f.id, creatorTok(), other.faultId, '想取消'), 409, 'ONLINE_FAULT_ROUND_STALE');
    const online = await mkOnline();
    await expectReject('C2 主状态不是线上异常', online.id, () => cancelTo(online.id, creatorTok(), 1, '想取消'), 409, 'ONLINE_FAULT_ROUND_STALE');
    for (const [label, body] of [['缺 fault_id', { reason: '想取消' }], ["fault_id='x'", { fault_id: 'x', reason: '想取消' }], ['缺原因', { fault_id: f.faultId }],
      ['原因全空白', { fault_id: f.faultId, reason: ' 　 ' }], ['原因 201 码点', { fault_id: f.faultId, reason: '因'.repeat(201) }],
      ['原因首字符 NUL', { fault_id: f.faultId, reason: '\u0000甲' }], ['原因正文中间 NUL', { fault_id: f.faultId, reason: '甲\u0000乙' }],
      ['原因纯 NUL', { fault_id: f.faultId, reason: '\u0000' }]]) {
      await expectReject(`C2 ${label}`, f.id, () => call('POST', `/api/sys-issues/${f.id}/online-fault/cancel`, creatorTok(), body), 400, 'VALIDATION');
    }
    // 权限先于状态 / 轮次：无权者遇到已上线的单或过期 fault_id，仍是 403 而不是 409
    await expectReject('C2 无权 + 主状态不是线上异常', online.id, () => cancelTo(online.id, userTok(5, '开发甲'), 1, '想取消'), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    await expectReject('C2 无权 + fault_id 已过期', f.id, () => cancelTo(f.id, userTok(11, '开发戊'), f.closedId, '想取消'), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    assert.strictEqual((await cancelTo(987654, creatorTok(), 1, '想取消')).status, 404, 'C2：单据不存在 404');
    const boundary = await mkFault();
    assert.strictEqual((await cancelTo(boundary.id, creatorTok(), boundary.faultId, '😀'.repeat(200))).status, 200, 'C2：200 个非 BMP 码点的原因通过');
    const pend = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'pending']] });
    await expectReject('C2 花名册有 pending（守卫 RELEASE 族门禁）', pend.id, () => cancelTo(pend.id, creatorTok(), pend.faultId, '想取消'), 400, 'GATE_INVARIANT');
    ok('[C2] 取消拒绝：非建单人非 admin 403 NOT_AUTHORIZED_FOR_TRANSITION；旧轮 / 别单的轮 / 主状态不是线上异常 409 ONLINE_FAULT_ROUND_STALE；缺或非法 fault_id、原因缺 / 空白 / 201 码点 / 含 NUL 400 VALIDATION；无权 + 状态 / 轮次不对仍 403（权限先于状态）；不存在 404；花名册有 pending 时守卫拦 400 GATE_INVARIANT；200 个非 BMP 码点原因通过；被拒全零变化');
  }
}

// ── [P] 登记截图的失败路径（方案 §6.4）──
async function sectionScreenshotFail() {
  const hooks = C.I.__testHooks;
  assert.ok(hooks && 'onlineFaultAfterPersistHook' in hooks && 'onlineFaultBeforeResponseHook' in hooks, 'P：测试钩子已声明（SYS_TEST_HOOKS=1）');
  // P1 校验失败：规则不收的扩展名（.zip 过得了 multer 白名单、过不了 screenshot 规则）与 multer 白名单外（.exe），含「第一张合法、第二张非法」
  {
    const iss = await mkOnline();
    const good = { name: 'ok.png', type: 'image/png', data: PNG('ok') };
    await expectReject('P1 .zip 截图', iss.id, () => reportTo(iss.id, creatorTok(), {}, [{ name: 'a.zip', type: 'application/zip', data: Buffer.from('PK') }]), 400, 'ONLINE_FAULT_ATTACHMENT_INVALID');
    await expectReject('P1 第一张合法、第二张 .zip', iss.id, () => reportTo(iss.id, creatorTok(), {}, [good, { name: 'b.zip', type: 'application/zip', data: Buffer.from('PK') }]), 400, 'ONLINE_FAULT_ATTACHMENT_INVALID');
    await expectReject('P1 .exe（multer 白名单外）', iss.id, () => reportTo(iss.id, creatorTok(), {}, [{ name: 'c.exe', type: 'application/octet-stream', data: Buffer.from('MZ') }]), 400, 'UPLOAD_ERROR');
    assert.deepStrictEqual(diskFiles(iss.id), [null, null], 'P1：正式目录未建、pending 目录已清');
    ok('[P1] 截图扩展名非法：.zip / 第一张合法第二张 .zip → 400 ONLINE_FAULT_ATTACHMENT_INVALID；.exe → 400 UPLOAD_ERROR；DB 零变化，正式目录未建、pending 文件已清');
  }
  // P2 事务内提交前被判过期 → 回滚、已移动的正式文件被补偿删除
  {
    const iss = await mkOnline();
    const moved = [];
    hooks.onlineFaultAfterPersistHook = async ({ issueId, addedIds }) => {
      assert.strictEqual(addedIds.length, 1, 'P2：钩子触发时截图已入库');
      for (const a of await C.all('SELECT file_name FROM sys_issue_online_fault_attachments WHERE issue_id = ?', [issueId])) moved.push(a.file_name);
      assert.ok(fs.existsSync(path.join(uploadDir(), moved[0])), 'P2：钩子触发时正式文件已在位');
      await C.run(`UPDATE sys_issues SET status = '已上线' WHERE id = ?`, [issueId]);   // 同事务内把主状态改掉 → 提交前复核判过期
    };
    try {
      await expectReject('P2 提交前被判过期', iss.id, () => reportTo(iss.id, creatorTok(), {}, [{ name: 'p2.png', type: 'image/png', data: PNG('p2') }]), 409, 'ONLINE_FAULT_ROUND_STALE', [[], null]);   // 正式目录已建但文件被补偿删净
    } finally { hooks.onlineFaultAfterPersistHook = null; }
    assert.strictEqual(moved.length, 1);
    assert.strictEqual(fs.existsSync(path.join(uploadDir(), moved[0])), false, 'P2：回滚已确认 → 已移动的正式文件被删');
    assert.strictEqual((await roundsOf(iss.id)).length, 0, 'P2：异常轮随事务回滚');
    ok('[P2] 提交前复核判过期（钩子在事务内把主状态改回已上线）：409 ONLINE_FAULT_ROUND_STALE，异常轮 / 截图行 / 履历全回滚，已移动的正式文件被补偿删除，pending 已清');
  }
  // P4 撞名分支（修复批 1 LOW-4）：钩子让第二张截图的文件名与正式目录里已存在的文件同名 → 500 ONLINE_FAULT_FILE_COLLISION，
  //   整笔回滚；本请求第一张已移动的文件被补偿删除，但「已存在的旧文件」既不被覆盖也不被删（旧文件从不进补偿名单）
  {
    assert.ok('onlineFaultUuidHook' in hooks, 'P4：onlineFaultUuidHook 已声明（SYS_TEST_HOOKS=1）');
    const iss = await mkOnline();
    const finalDir = path.join(uploadDir(), 'sys-iteration', String(iss.id), 'online-fault');
    fs.mkdirSync(finalDir, { recursive: true });
    const FRESH = '00000000-0000-4000-8000-0000000000a1', CLASH = '00000000-0000-4000-8000-0000000000b2';
    const oldPath = path.join(finalDir, `${CLASH}.png`);
    const oldBytes = Buffer.from('pre-existing-file-must-survive');
    fs.writeFileSync(oldPath, oldBytes);
    let calls = 0;
    hooks.onlineFaultUuidHook = async () => (++calls === 1 ? FRESH : CLASH);
    try {
      await expectReject('P4 第二张截图撞名', iss.id, () => reportTo(iss.id, creatorTok(), {}, [
        { name: 'p4a.png', type: 'image/png', data: PNG('p4a') }, { name: 'p4b.png', type: 'image/png', data: PNG('p4b') }]), 500, 'ONLINE_FAULT_FILE_COLLISION');
    } finally { hooks.onlineFaultUuidHook = null; }
    assert.strictEqual(calls, 2, `P4：钩子被调用 2 次（两张截图各一次），实得 ${calls}`);
    assert.ok(fs.readFileSync(oldPath).equals(oldBytes), 'P4：已存在的同名文件内容未被覆盖');
    assert.deepStrictEqual(fs.readdirSync(finalDir), [`${CLASH}.png`], 'P4：正式目录只剩旧文件（本请求第一张已移动的文件被补偿删除）');
    assert.strictEqual((await roundsOf(iss.id)).length, 0, 'P4：异常轮随事务回滚');
    assert.strictEqual((await mainOf(iss.id)).status, '已上线', 'P4：主状态仍是已上线');
    ok('[P4] 截图文件名撞名（钩子让第二张与正式目录已有文件同名）：500 ONLINE_FAULT_FILE_COLLISION，整笔回滚，第一张已移动的文件被补偿删除，已存在的旧文件未被覆盖也未被删');
  }
  // P3 提交成功后响应发送失败 → 数据与文件都保留
  {
    const iss = await mkOnline();
    hooks.onlineFaultBeforeResponseHook = async () => { throw new Error('模拟提交后响应失败'); };
    let r;
    try { r = await reportTo(iss.id, creatorTok(), {}, [{ name: 'p3.png', type: 'image/png', data: PNG('p3') }]); }
    finally { hooks.onlineFaultBeforeResponseHook = null; }
    assert.strictEqual(r.status, 500, `P3：响应失败应 500，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await mainOf(iss.id)).status, '线上异常', 'P3：已提交的状态不回滚');
    assert.strictEqual((await roundsOf(iss.id)).length, 1);
    const att = await C.all('SELECT file_name FROM sys_issue_online_fault_attachments WHERE issue_id = ?', [iss.id]);
    assert.strictEqual(att.length, 1);
    assert.ok(fs.existsSync(path.join(uploadDir(), att[0].file_name)), 'P3：提交后不删正式文件');
    assert.strictEqual(diskFiles(iss.id)[1], null, 'P3：pending 目录已清');
    assert.strictEqual((await timelineOf(iss.id, 'online_fault_report')).length, 1);
    ok('[P3] 已提交、发响应前失败（钩子抛错）：500，异常轮 / 主状态 / 截图行 / 履历 / 正式文件全部保留，pending 已清');
  }
}

// ── [D] 登记截图下载 ──
async function sectionDownload() {
  const iss = await mkOnline();
  const shot = PNG('download-main');
  const r = await reportTo(iss.id, creatorTok(), {}, [{ name: 'main.png', type: 'image/png', data: shot }]);
  assert.strictEqual(r.status, 200);
  const attId = r.body.attachments[0].id;
  const url = (issueId, id) => `/api/sys-issues/${issueId}/online-fault-attachments/${id}/download`;
  // D1 谁能下
  for (const [label, tok] of [['建单人（非花名册、非 admin）', creatorTok()], ['admin', adminTok], ['花名册开发', userTok(5)]]) {
    const d = await download(url(iss.id, attId), tok);
    assert.strictEqual(d.status, 200, `D1 ${label}：应 200，实得 ${d.status} ${JSON.stringify(d.body)}`);
    assert.ok(d.buf.equals(shot), `D1 ${label}：下载内容与上传一致`);
  }
  const noAuth = await download(url(iss.id, attId), userTok(11));
  assert.deepStrictEqual([noAuth.status, noAuth.body && noAuth.body.code], [403, 'NOT_AUTHORIZED_TO_VIEW'], 'D1：无关用户 403');
  ok('[D1] 下载权限：建单人（非花名册非 admin）/ admin / 在册开发 200 且字节一致；无关用户 403 NOT_AUTHORIZED_TO_VIEW');
  // D2 归属
  {
    const other = await mkOnline();
    const cross = await download(url(other.id, attId), adminTok);
    assert.deepStrictEqual([cross.status, cross.body && cross.body.code], [404, 'ONLINE_FAULT_ATTACHMENT_NOT_FOUND'], 'D2：跨单取别单的截图 404');
    const missing = await download(url(iss.id, 987654), adminTok);
    assert.deepStrictEqual([missing.status, missing.body && missing.body.code], [404, 'ONLINE_FAULT_ATTACHMENT_NOT_FOUND'], 'D2：不存在的截图 404');
    assert.strictEqual((await download(url(987654, attId), adminTok)).status, 404, 'D2：不存在的单 404');
    // 附件行 issue_id 指向本单，但 fault_id 指向别的单的异常轮 → 归属联表不成立 → 404
    const foreign = await mkFault();
    const real = await C.get('SELECT file_name FROM sys_issue_online_fault_attachments WHERE id = ?', [attId]);
    const bad = await C.run(
      `INSERT INTO sys_issue_online_fault_attachments (issue_id, fault_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name)
       VALUES (?, ?, ?, 'forged.png', 10, 'image/png', 1, '管理员')`, [iss.id, foreign.faultId, real.file_name.replace(/\.png$/, '-forged.png')]);
    fs.copyFileSync(path.join(uploadDir(), real.file_name), path.join(uploadDir(), real.file_name.replace(/\.png$/, '-forged.png')));
    const forged = await download(url(iss.id, bad.lastID), adminTok);
    assert.deepStrictEqual([forged.status, forged.body && forged.body.code], [404, 'ONLINE_FAULT_ATTACHMENT_NOT_FOUND'], 'D2：附件的 fault_id 指向别单的异常轮 → 404（文件虽在）');
    // [R2-V 小修批] 用完即删这条伪造的跨单附件行：留着会让后面所有段的探针 P22 基线一直是红的（Q5 要断言「造态前绿、造态后红」）
    await C.run('DELETE FROM sys_issue_online_fault_attachments WHERE id = ?', [bad.lastID]);
    fs.unlinkSync(path.join(uploadDir(), real.file_name.replace(/\.png$/, '-forged.png')));
    ok('[D2] 下载归属：跨单 / 不存在的截图 / 不存在的单 404；附件行的 fault_id 指向别单的异常轮时联表不成立 404（文件在盘上也不放行）');
  }
  // D3 旧轮已结束，截图仍可下载
  {
    assert.strictEqual((await cancelTo(iss.id, creatorTok(), r.body.fault_id, '误报')).status, 200);
    // 取消之后、第二次登记之前：主状态是已上线、没有未结束轮，第 1 轮截图仍可下载（旧轮已结束）
    assert.strictEqual((await mainOf(iss.id)).status, '已上线', 'D3：取消后主状态为已上线');
    const mid = await download(url(iss.id, attId), creatorTok());
    assert.strictEqual(mid.status, 200, `D3：取消后、再登记前，第 1 轮截图应可下载，实得 ${mid.status} ${JSON.stringify(mid.body)}`);
    assert.ok(mid.buf.equals(shot), 'D3：取消后下载的字节与上传一致');
    const again = await reportTo(iss.id, creatorTok(), { expected_fault_count: '1' });
    assert.strictEqual(again.status, 200);
    const old = await download(url(iss.id, attId), creatorTok());
    assert.strictEqual(old.status, 200, `D3：第 1 轮已结束、第 2 轮进行中，第 1 轮截图应仍可下载，实得 ${old.status}`);
    assert.ok(old.buf.equals(shot));
    ok('[D3] 第 1 轮取消后（主状态已上线、无未结束轮）与第 2 轮进行中两个时点：第 1 轮的登记截图都仍可下载且字节一致（不挂主状态门）');
  }
  // D4 磁盘文件丢失
  {
    const lost = await mkOnline();
    const rr = await reportTo(lost.id, creatorTok(), {}, [{ name: 'lost.png', type: 'image/png', data: PNG('lost') }]);
    const row = await C.get('SELECT file_name FROM sys_issue_online_fault_attachments WHERE id = ?', [rr.body.attachments[0].id]);
    fs.unlinkSync(path.join(uploadDir(), row.file_name));
    const d = await download(url(lost.id, rr.body.attachments[0].id), creatorTok());
    assert.deepStrictEqual([d.status, d.body && d.body.code], [404, 'FILE_NOT_FOUND']);
    ok('[D4] 库里有行、盘上文件已丢：404 FILE_NOT_FOUND');
  }
}

// ── [E] 通用引擎不接这三个动作 ──
async function sectionEngineRejects() {
  const admin = { id: 1, name: '管理员', role: 'admin' };
  const online = await mkOnline();
  const fault = await mkFault();
  for (const [action, iss, from] of [['online_fault_report', online, '已上线'], ['online_fault_statement', fault, '线上异常'], ['online_fault_cancel', fault, '线上异常'],
    ['online_fault_excluded', fault, '线上异常']]) {
    const before = await ofSnap(iss.id);
    await rejectsWith(`E ${action}`, () => C.I.sysIssueTransition(iss.id, action, from, admin), 'INVALID_TRANSITION', 400);
    assert.deepStrictEqual(await ofSnap(iss.id), before, `E ${action}：被拒后零变化`);
  }
  ok('[E] 通用引擎（sysIssueTransition）收到 online_fault_report / statement / cancel / excluded 一律 400 INVALID_TRANSITION 且零变化——这些动作只有专用端点');
}

// ═══════════════════════════════════════════════════════════════════════════
// [F] R2c 开始修复专用事务（POST /sys-issues/:id/online-fault/fix；方案 v1.6 §4.6 / §4.7 / §6.1）
// ═══════════════════════════════════════════════════════════════════════════

const OFR = require('../routes/sys-iteration/online-fault-rules');
const fixTo = (id, tok, body) => call('POST', `/api/sys-issues/${id}/online-fault/fix`, tok, body);
const FIX_TARGET = { feature: '开发中', improvement: '开发中', bug: '处理中', config: '处理中' };

/** 直写一条表态（绕开表态端点，避免触发自动排除；dev_assignee_id 取 f.ids[userId]） */
async function seedStmt(f, userId, userName, note, over = {}) {
  const r = await C.run(
    `INSERT INTO sys_issue_online_fault_statements (fault_id, issue_id, user_id, user_name, dev_assignee_id, note, created_at, withdrawn_at, withdrawn_reason)
     VALUES (?, ?, ?, ?, ?, ?, '2026-12-13 09:30:00', ?, ?)`,
    [f.faultId, f.id, userId, userName, f.ids[userId], note, over.withdrawnAt || null, over.withdrawnReason || null]);
  return r.lastID;
}
const stmtRow = (id) => C.get('SELECT * FROM sys_issue_online_fault_statements WHERE id = ?', [id]);
const fullMain = (id) => C.get('SELECT * FROM sys_issues WHERE id = ?', [id]);
const FIX_CLEARED_COLS = ['accepted_at', 'released_at', 'release_id', 'online_source', 'post_release_acceptance', 'post_accepted_at', 'post_derive_issue_id',
  'dev_estimated_at', 'scheduled_start', 'gate_deferred_at', 'eta_overrun_reason_code', 'eta_overrun_reason_note', 'completion_overrun_reason_code', 'completion_overrun_reason_note',
  'feasibility_conclusion', 'feasibility_requirement_confirm', 'feasibility_risk', 'estimated_effort_days', 'blocked', 'blocked_reason', 'blocked_at'];
const FIX_UNTOUCHED_COLS = ['return_count', 'reopen_count', 'reopened_at', 'closed_at', 'first_submitted_at', 'dev_estimated_first_at', 'dev_estimated_at_on_release', 'assigned_to'];
/** 把主表这些列写成「非空 / 非默认」的脏值：开始修复后清字段列要逐列变回空；不动列要原样 */
async function dirtyMain(id, over = {}, rel = null) {
  const v = {
    accepted_at: '2026-12-02 09:00:00', release_id: rel, online_source: 'release_publish', post_release_acceptance: 'pending', post_accepted_at: '2026-12-10 11:00:00', post_derive_issue_id: 777,
    scheduled_start: '2026-12-20', gate_deferred_at: '2026-12-11 10:00:00',
    eta_overrun_reason_code: '依赖阻塞', eta_overrun_reason_note: 'eta 备注', completion_overrun_reason_code: '其他', completion_overrun_reason_note: '完成备注',
    feasibility_conclusion: '可行', feasibility_requirement_confirm: '已确认', feasibility_risk: '有风险', blocked: 1, blocked_reason: '受阻原因', blocked_at: '2026-12-09 10:00:00',
    return_count: 1, reopen_count: 2, reopened_at: '2026-12-05 10:00:00', closed_at: '2026-12-04 10:00:00', first_submitted_at: '2026-12-01 10:00:00',
    dev_estimated_first_at: '2026-12-03 10:00:00', dev_estimated_at_on_release: '2026-12-03 11:00:00', ...over,
  };
  const cols = Object.keys(v);
  await C.run(`UPDATE sys_issues SET ${cols.map(c => `${c} = ?`).join(', ')} WHERE id = ?`, [...cols.map(k => v[k]), id]);
}
const diffKeys = (a, b) => Object.keys(a).filter(k => k !== 'updated_at' && JSON.stringify(a[k]) !== JSON.stringify(b[k])).sort();

/** 夹具：在 mkFault 之上给每个完成态成员补一条 submit / no_code 事件（真实提交端点必写；mkMember 只造了提交记录行，没造事件）。payload 形态照 P11 的合法形态 */
async function mkFaultE(o = {}) {
  const f = await mkFault(o);
  const members = o.members === undefined ? [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code']] : o.members;
  for (const [uid, , st] of members) {
    if (st !== 'code_submitted' && st !== 'no_code') continue;
    let payload;
    if (st === 'no_code') payload = { mode: 'no_code', no_code_reason: '占位原因，测试用', self_tested: true, test_env_deployed: true };
    else {
      const commits = await C.all('SELECT id, component, commit_ref FROM sys_issue_dev_commits WHERE dev_assignee_id = ? ORDER BY id', [f.ids[uid]]);
      payload = { mode: 'commits', commits: commits.map(c => ({ commit_id: c.id, component: c.component, commit_ref: c.commit_ref })), dev_assignee_id: f.ids[uid], self_tested: true, test_env_deployed: true };
    }
    await C.run(`INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at) VALUES (?, ?, ?, ?, ?, datetime('now','localtime'))`,
      [f.id, f.ids[uid], st === 'no_code' ? 'no_code' : 'submit', uid, JSON.stringify(payload)]);
  }
  return f;
}
/** 本单所有在册完成态（code_submitted / no_code）实例，各自至少有一条 submit / no_code 事件（撤回提交 / 修正端点的前提）；返回被检查的实例数 */
async function assertCompletedHaveEvents(issueId, label) {
  const completed = await C.all(`SELECT id, user_id FROM sys_issue_dev_assignees WHERE issue_id = ? AND removed_at IS NULL AND dev_status IN ('code_submitted','no_code')`, [issueId]);
  for (const m of completed) {
    const n = (await C.get(`SELECT COUNT(*) c FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action IN ('submit','no_code')`, [m.id])).c;
    assert.ok(n >= 1, `${label}：在册完成态实例 ${m.id}（用户 ${m.user_id}）必须至少有一条 submit / no_code 事件`);
  }
  return completed.length;
}

// 复用 R1 的恒真探针集合 P1–P22（scripts/lib/sys-multidev-probes.js 的 runProbes(db)，纯 SELECT，不另写第二套）。流程脚本的库里前面各段
//   造了刻意违规的脏数据（如 S7 的线上异常单带 pending），所以不能断言「全绿」：F 段开始前取一次逐条结果当基线，每段末尾再跑、与基线逐条
//   （id / 通过 / 说明全文）全等——说明文字枚举了全部违规行，全等 = 本段没有造成任何新违反。
const PROBES = require('./lib/sys-multidev-probes');
let probeBase = null;
const probeTuples = (rs) => rs.map(r => [r.id, r.pass, r.detail]);
async function probeSnapshot() { probeBase = probeTuples(await PROBES.runProbes(C.db)); assert.strictEqual(probeBase.length, 22, '探针 P1–P22 共 22 条'); }
// （修复批 2·M-3）P11 的 no_code_reason 长度已改按码点计，F2c 的 480 个非 BMP 码点说明合成的原因不再误报——这里不再有任何豁免 / 改写，逐条全等。
async function probesUnchanged(label) {
  assert.ok(probeBase, '先取基线');
  assert.deepStrictEqual(probeTuples(await PROBES.runProbes(C.db)), probeBase, `${label}：恒真探针 P1–P22 与 F 段开始前逐条全等（本段没有造成新违反）`);
}

// ── [F1] 四类单开始修复：目标态、§4.7 清字段（逐列）、不动列、计数、轮次、履历、异常轮结案 ──
async function sectionFixCore() {
  const hooks = C.I.__testHooks;
  assert.ok(hooks && 'onlineFaultFixBeforePostcheckHook' in hooks && 'onlineFaultFixChatAddHook' in hooks, 'F：开始修复的两个测试钩子已声明（SYS_TEST_HOOKS=1）');
  await probeSnapshot();   // 恒真探针基线：F1–F6 每段末尾对比
  for (const type of ['feature', 'improvement', 'bug', 'config']) {
    const rel = await mkRelease('已发布', 'normal', `REL-F1-${type}`);
    const f = await mkFault({ type, members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']], assigned: 5 });
    await dirtyMain(f.id, {}, rel);
    const before = await fullMain(f.id);
    assert.strictEqual(before.estimated_effort_days === null, type === 'bug' || type === 'config', `F1 ${type}：夹具工期列（feature / improvement 有值）`);
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId, note: '  确认是代码缺陷，开始修复  ' });
    assert.strictEqual(r.status, 200, `F1 ${type}：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(r.body, { ok: true, id: f.id, status: FIX_TARGET[type], round_no: 5, fault_id: f.faultId, seq: 1,
      withdrawn_statement_ids: [], no_code_member_ids: [], added_user_ids: [] }, `F1 ${type}：响应体（round_no = 1 + 2 + (0+1) + 1 = 5）`);
    const after = await fullMain(f.id);
    assert.strictEqual(after.status, FIX_TARGET[type], `F1 ${type}：目标态 = 本类型开发态入口`);
    assert.strictEqual(after.fault_fix_count, 1, `F1 ${type}：fault_fix_count + 1`);
    for (const c of FIX_CLEARED_COLS) {
      assert.ok(after[c] === null || (c === 'blocked' && after[c] === 0), `F1 ${type}：${c} 必须被清，实得 ${JSON.stringify(after[c])}`);
    }
    for (const c of FIX_UNTOUCHED_COLS) assert.strictEqual(after[c], before[c], `F1 ${type}：${c} 不动`);
    // 选代表（electRepresentative，与引擎打回 / 重开同一份）会把代表名改成重建实例的 user_name，并在 assigned_at 为空时补写；夹具里这两列是空 / 占位名
    assert.strictEqual(before.assigned_at, null, 'F1 夹具：assigned_at 为空');
    assert.strictEqual(after.assigned_to_name, '开发甲', `F1 ${type}：代表名取重建实例的 user_name`);
    assert.ok(after.assigned_at, `F1 ${type}：assigned_at 原为空 → 选代表时补写`);
    const expectChanged = ['status', 'fault_fix_count', 'assigned_at', 'assigned_to_name', ...FIX_CLEARED_COLS.filter(c => before[c] !== null && !(c === 'blocked' && before[c] === 0))].sort();
    assert.deepStrictEqual(diffKeys(before, after), expectChanged, `F1 ${type}：主表恰好只变「状态 + 计数 + 清字段列 + 选代表补写的两列」，没有别的列被碰`);
    for (const uid of [5, 6]) {
      assert.ok((await instance(f.ids[uid])).removed_at, `F1 ${type}：旧实例 ${uid} 已软删`);
    }
    const roster = await liveRoster(f.id);
    assert.deepStrictEqual(roster.map(m => [m.user_id, m.dev_status, m.round_no, m.resolved_at, m.no_code_reason]), [[5, 'pending', 5, null, null], [6, 'pending', 5, null, null]], `F1 ${type}：新实例 pending，round_no = 5`);
    assert.strictEqual(after.assigned_to, 5, `F1 ${type}：代表仍是 5`);
    const rd = (await roundsOf(f.id))[0];
    assert.deepStrictEqual([rd.outcome, rd.outcome_by, rd.outcome_by_name, rd.outcome_note], ['fix_started', 5, '开发甲', '确认是代码缺陷，开始修复'], `F1 ${type}：异常轮结案（说明按 JS trim）`);
    assert.ok(rd.closed_at, `F1 ${type}：closed_at 有值`);
    const tl = await C.all('SELECT * FROM sys_issue_timeline WHERE issue_id = ? ORDER BY id', [f.id]);
    assert.deepStrictEqual(tl.map(t => t.action_code), ['online_fault_fix'], `F1 ${type}：履历恰一条，没有别的流水（无授权、无通知）`);
    assert.deepStrictEqual([tl[0].event_type, tl[0].from_status, tl[0].to_status, tl[0].operator_id, tl[0].operator_name, tl[0].round_no],
      ['status_change', '线上异常', FIX_TARGET[type], 5, '开发甲', null], `F1 ${type}：履历 from / to / 操作人，round_no 列不写`);
    assert.deepStrictEqual(JSON.parse(tl[0].payload_json), { fault_id: f.faultId, seq: 1, note: '确认是代码缺陷，开始修复', withdrawn_statement_ids: [], no_code_members: [], zero_person: false }, `F1 ${type}：payload`);
    assert.strictEqual(tl[0].summary, '开始修复线上异常（第 1 轮）：确认是代码缺陷，开始修复', `F1 ${type}：摘要`);
    const evs = (await devEvents(f.id)).filter(e => e.action === 're-add');
    assert.deepStrictEqual(evs.map(e => [e.reason, e.operator_id, parsePayload(e).trigger, parsePayload(e).fault_id, parsePayload(e).seq, parsePayload(e).dev_status]),
      [[5, 6].map(() => ['线上异常第1轮开始修复', 5, 'online_fault_fix', f.faultId, 1, 'pending'])][0], `F1 ${type}：两个重建实例各一条 re-add 事件`);
  }
  ok('[F1] 开始修复（feature / improvement → 开发中，bug / config → 处理中）：响应体、§4.7 清字段列逐列变空、return / reopen 计数与 reopened_at / closed_at / first_submitted_at / 首诺时刻不动、主表恰好只变「状态 + fault_fix_count + 清字段列」、round_no = return + reopen + fault_fix + 1、新实例 pending、事件、异常轮 fix_started 结案、履历恰一条且无其他流水');

  // F1b 备注可省：不写 outcome_note，摘要不带冒号
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId, note: ' 　 ' });
    assert.strictEqual(r.status, 200, `F1b：全空白说明视为未提供，应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await roundsOf(f.id))[0].outcome_note, null);
    assert.strictEqual((await timelineOf(f.id, 'online_fault_fix'))[0].summary, '开始修复线上异常（第 1 轮）');
    const g = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    assert.strictEqual((await fixTo(g.id, userTok(5, '开发甲'), { fault_id: g.faultId })).status, 200, 'F1b：不带 note 键也可以');
    const h = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    assert.strictEqual((await fixTo(h.id, userTok(5, '开发甲'), { fault_id: h.faultId, note: '😀'.repeat(480) })).status, 200, 'F1b：480 个非 BMP 码点说明通过');
    ok('[F1b] 说明可省：全空白 / 不带键 → 200，outcome_note 为空、摘要不带冒号；480 个非 BMP 码点通过');
  }
  await probesUnchanged('F1 / F1b 段末');
  ok('[F1p] F1 / F1b 段末：恒真探针 P1–P22（复用 scripts/lib/sys-multidev-probes.js runProbes）与段前基线逐条全等');
}

// ── [F2–F4] 花名册重建规则与表态处理 ──
async function sectionFixRoster() {
  // F2 / F3 / F4 混合花名册：触发人（有表态）/ 他人有表态 / 他人无表态 / excused / 停用账号 / viewer 账号
  {
    const f = await mkFaultE({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code'], [10, '开发丁', 'code_submitted'], [8, '开发丙', 'excused'],
      [12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code']], assigned: 5 });
    await C.run('UPDATE sys_issues SET return_count = 2 WHERE id = ?', [f.id]);
    const s5 = await seedStmt(f, 5, '开发甲', '甲自己的表态');
    const s6 = await seedStmt(f, 6, '开发乙', '乙：线上这块和我无关');
    const s12 = await seedStmt(f, 12, '停用甲', '停用号的表态');
    const keep = { 8: await instance(f.ids[8]), 12: await instance(f.ids[12]), 9: await instance(f.ids[9]) };
    const keepEvents = await eventsOf([f.ids[8], f.ids[12], f.ids[9]]);
    const keepCommits = await doneCommitRows([f.ids[12]]);
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `F2：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.round_no, r.body.withdrawn_statement_ids, r.body.no_code_member_ids], [4, [s5], [6]], 'F2：round_no = 2 + 0 + 1 + 1 = 4；撤回触发人的表态；他人表态者转无代码');
    const roster = await liveRoster(f.id);
    assert.deepStrictEqual(roster.map(m => [m.user_id, m.dev_status, m.round_no, m.no_code_reason]),
      [[5, 'pending', 4, null], [6, 'no_code', 4, '线上异常第1轮表态：乙：线上这块和我无关'], [8, 'excused', null, null], [9, 'no_code', null, '占位原因，测试用'], [10, 'pending', 4, null], [12, 'code_submitted', null, null]],
      'F3 / F4：触发人 pending；有表态的乙 no_code 且原因 = 线上异常第 1 轮表态：<说明>；无表态的丁 pending；excused / viewer / 停用账号原样');
    for (const uid of [8, 12, 9]) assert.deepStrictEqual(await instance(f.ids[uid]), keep[uid], `F4：${uid} 原实例一行未动`);
    assert.deepStrictEqual(await eventsOf([f.ids[8], f.ids[12], f.ids[9]]), keepEvents, 'F4：不动的三个人没有任何新事件');
    assert.deepStrictEqual(await doneCommitRows([f.ids[12]]), keepCommits, 'F4：停用账号的提交记录原样');
    for (const uid of [5, 6, 10]) assert.ok((await instance(f.ids[uid])).removed_at, `F2：旧实例 ${uid} 已软删`);
    const no6 = roster.find(m => m.user_id === 6);
    assert.ok(no6.resolved_at, 'F3：无代码实例带 resolved_at');
    const w5 = await stmtRow(s5);
    assert.deepStrictEqual([w5.withdrawn_reason, !!w5.withdrawn_at], [OFR.ONLINE_FAULT_FIX_WITHDRAW_REASON, true], 'F2：触发人表态已撤回，原因 = 开始修复（改判）');
    assert.deepStrictEqual([(await stmtRow(s6)).withdrawn_at, (await stmtRow(s12)).withdrawn_at], [null, null], 'F3 / F4：他人表态与停用账号的表态不撤回、原样');
    const evs = (await devEvents(f.id)).filter(e => e.action === 're-add' && e.reason === '线上异常第1轮开始修复');
    assert.deepStrictEqual(evs.map(e => [e.dev_assignee_id, parsePayload(e).dev_status]).sort((a, b) => a[0] - b[0]),
      [[roster.find(m => m.user_id === 5).id, 'pending'], [no6.id, 'no_code'], [roster.find(m => m.user_id === 10).id, 'pending']].sort((a, b) => a[0] - b[0]), 'F2 / F3：三个重建实例各一条 re-add 事件');
    const tl = (await timelineOf(f.id, 'online_fault_fix'))[0];
    assert.deepStrictEqual(JSON.parse(tl.payload_json), { fault_id: f.faultId, seq: 1, note: null, withdrawn_statement_ids: [s5],
      no_code_members: [{ dev_assignee_id: no6.id, user_id: 6, user_name: '开发乙' }], zero_person: false }, 'F2 / F3：履历 payload 记撤回的表态与转无代码的成员');
    // 修复批 1（HIGH-1）：被转成 no_code 的新实例带一条系统代写的 no_code 事件；停用 / viewer 账号的保留实例仍有夹具里的原事件
    const noCodeEv = (await eventsOf([no6.id])).filter(e => e.action === 'no_code');
    assert.strictEqual(noCodeEv.length, 1, 'F3：转 no_code 的新实例恰一条 no_code 事件');
    assert.deepStrictEqual([noCodeEv[0].operator_id, parsePayload(noCodeEv[0])], [5, { mode: 'no_code', no_code_reason: '线上异常第1轮表态：乙：线上这块和我无关', via: 'online_fault_fix', fault_id: f.faultId, seq: 1 }],
      'F3：no_code 事件操作人 = 触发人，payload 恰为 mode / no_code_reason / via / fault_id / seq（不含 self_tested / test_env_deployed）');
    assert.strictEqual(await assertCompletedHaveEvents(f.id, 'F2 / F3 / F4'), 3, 'F2 / F3 / F4：在册完成态实例共 3 个（转无代码的乙、停用甲、viewer），各至少一条 submit / no_code 事件');
    ok('[F2] 触发人的未撤回表态被撤回（原因「开始修复（改判）」），其实例重建为 pending；已撤回过的表态不重复撤（见 F2b）');
    ok('[F3] 他人有未撤回表态 → 重建为 no_code，原因 =「线上异常第 N 轮表态：<说明>」，表态行原样；他人无表态 → pending；履历 payload 记 no_code 成员');
    ok('[F4] excused 成员 / 停用账号成员 / viewer 账号成员：原实例、事件、提交记录与表态全部一行未动；round_no = return_count + reopen_count + fault_fix_count + 1');
  }
  // F2b 触发人的表态早已自行撤回：不再撤、原原因保留
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    const s5 = await seedStmt(f, 5, '开发甲', '先表态后自撤', { withdrawnAt: '2026-12-13 09:40:00', withdrawnReason: '自行撤回' });
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200);
    assert.deepStrictEqual(r.body.withdrawn_statement_ids, []);
    assert.deepStrictEqual([(await stmtRow(s5)).withdrawn_at, (await stmtRow(s5)).withdrawn_reason], ['2026-12-13 09:40:00', '自行撤回'], 'F2b：已撤回的表态原样');
    ok('[F2b] 触发人的表态早已撤回：withdrawn_statement_ids 为空，撤回时间与原因原样保留');
  }
  // F2c 触发人没有表态：withdrawn 为空；他人表态说明 480 码点：合成原因仍合法（≤ 500）
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    await seedStmt(f, 6, '开发乙', '😀'.repeat(480));
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `F2c：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.withdrawn_statement_ids, r.body.no_code_member_ids], [[], [6]]);
    assert.strictEqual(cps((await liveRoster(f.id)).find(m => m.user_id === 6).no_code_reason), 480 + cps('线上异常第1轮表态：'), 'F2c：原因按码点 = 前缀 + 480');
    // 修复批 1：该新实例也带 no_code 事件。修复批 2（M-3）：载荷完整深度全等；P11 按码点计（490 码点 / 970 个 UTF-16 单元），不再误报，也没有任何豁免
    const no6 = (await liveRoster(f.id)).find(m => m.user_id === 6);
    const ncEv = (await eventsOf([no6.id])).filter(e => e.action === 'no_code');
    assert.strictEqual(ncEv.length, 1, 'F2c：新 no_code 实例恰一条 no_code 事件');
    const expectReason = `线上异常第1轮表态：${'😀'.repeat(480)}`;
    const expectPayload = { mode: 'no_code', no_code_reason: expectReason, via: 'online_fault_fix', fault_id: f.faultId, seq: 1 };
    assert.strictEqual(no6.no_code_reason, expectReason, 'F2c：实例原因逐字 = 前缀 + 480 个表情');
    assert.deepStrictEqual(parsePayload(ncEv[0]), expectPayload, 'F2c：no_code 事件载荷深度全等（mode / 原因逐字 / via / fault_id / seq，无多余键）');
    assert.strictEqual(cps(expectReason), 490);
    assert.strictEqual(expectReason.length, 970, 'F2c：该原因 970 个 UTF-16 单元（> 500）而 490 码点（≤ 500）——区分按单元计与按码点计');
    await probesUnchanged('F2c（原因 490 码点 / 970 单元）');   // P11 与段前基线全等：不误报
    // P11 反例（直接改临时库里这一条事件的载荷，跑探针，再原样还原）：每例都断言 P11 判红且点名这条事件，其余 21 条探针结果不变
    const evId = ncEv[0].id, origJson = ncEv[0].payload_json;
    const p11With = async (payloadObj) => {
      await C.run('UPDATE sys_issue_dev_events SET payload_json = ? WHERE id = ?', [typeof payloadObj === 'string' ? payloadObj : JSON.stringify(payloadObj), evId]);
      const rs = probeTuples(await PROBES.runProbes(C.db));
      return rs;
    };
    try {
      const { mode: _m, ...noMode } = expectPayload;
      for (const [label, p] of [['缺 mode', noMode], ['mode 写错', { ...expectPayload, mode: 'commits' }], ['原因为空白', { ...expectPayload, no_code_reason: '   ' }],
        ['原因 501 码点', { ...expectPayload, no_code_reason: '字'.repeat(501) }], ['原因 501 个表情', { ...expectPayload, no_code_reason: '😀'.repeat(501) }], ['原因不是字符串', { ...expectPayload, no_code_reason: 12345 }]]) {
        const rs = await p11With(p);
        const p11 = rs.find(t => t[0] === 'P11');
        assert.strictEqual(p11[1], false, `F2c P11 反例「${label}」：P11 必须判红`);
        assert.ok(p11[2].includes(`id=${evId}`) || p11[2].split('id=')[1].split(',').map(Number).includes(evId), `F2c P11 反例「${label}」：说明点名这条事件，实得 ${p11[2]}`);
        assert.deepStrictEqual(rs.filter(t => t[0] !== 'P11'), probeBase.filter(t => t[0] !== 'P11'), `F2c P11 反例「${label}」：只有 P11 变红，其余探针与基线全等`);
      }
      // 边界对照：恰 500 码点（含 500 个表情 = 1000 个 UTF-16 单元）通过——证明按码点计
      for (const [label, reason] of [['恰 500 个汉字', '字'.repeat(500)], ['恰 500 个表情（1000 个 UTF-16 单元）', '😀'.repeat(500)]]) {
        const rs = await p11With({ ...expectPayload, no_code_reason: reason });
        assert.deepStrictEqual(rs, probeBase, `F2c P11 边界「${label}」：P11 通过，22 条探针与基线全等`);
      }
      // 等长替换：同样 490 码点、内容被换成别的字——P11 看结构与长度，不会红（探针不是内容比对）；由上面的载荷深度全等断言兜住
      const swappedPayload = { ...expectPayload, no_code_reason: `线上异常第1轮表态：${'😁'.repeat(480)}` };
      const swapped = await p11With(swappedPayload);
      assert.deepStrictEqual(swapped, probeBase, 'F2c：等长替换原因，P11 不红（这类篡改只由载荷深度全等断言抓）');
      assert.throws(() => assert.deepStrictEqual(parsePayload({ payload_json: JSON.stringify(swappedPayload) }), expectPayload), '等长替换的载荷与期望载荷深度不等（深度全等断言判红）');
    } finally {
      await C.run('UPDATE sys_issue_dev_events SET payload_json = ? WHERE id = ?', [origJson, evId]);
    }
    assert.deepStrictEqual(parsePayload((await eventsOf([no6.id])).find(e => e.action === 'no_code')), expectPayload, 'F2c：反例后事件载荷已原样还原');
    await probesUnchanged('F2c 反例还原后');
    ok('[F2c] 触发人无表态：无撤回；他人 480 个非 BMP 码点的说明合成无代码原因（前缀 + 480 码点，970 单元）照常落库，事件载荷深度全等，P11 不误报；P11 反例（缺 mode / mode 错 / 原因空白 / 501 码点 / 501 个表情 / 非字符串）各判红，恰 500 码点（含 500 个表情）通过，等长替换只由深度全等抓');
  }
  // F3b round_no ≠ seq：取消过一轮 + fault_fix_count 非零 + return_count 非零
  {
    const f = await mkFaultE({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']], priorClosed: true });
    await C.run('UPDATE sys_issues SET return_count = 1, fault_fix_count = 1 WHERE id = ?', [f.id]);
    await seedStmt(f, 6, '开发乙', 'x');
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `F3b：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.seq, r.body.round_no], [2, 4], 'F3b：seq = 2，round_no = 1 + 0 + (1+1) + 1 = 4（两者不同）');
    assert.strictEqual((await issueRow(f.id)).fault_fix_count, 2);
    const roster = await liveRoster(f.id);
    assert.deepStrictEqual(roster.map(m => [m.user_id, m.dev_status, m.round_no, m.no_code_reason]), [[5, 'pending', 4, null], [6, 'no_code', 4, '线上异常第2轮表态：x']], 'F3b：原因里是异常轮序号 2，实例 round_no 是开发轮次 4');
    assert.ok((await devEvents(f.id)).filter(e => e.action === 're-add').every(e => e.reason === '线上异常第2轮开始修复'), 'F3b：re-add 事件原因用异常轮序号');
    const nc = (await devEvents(f.id)).filter(e => e.action === 'no_code' && e.reason === null && parsePayload(e).via === 'online_fault_fix');
    assert.deepStrictEqual(nc.map(e => parsePayload(e)), [{ mode: 'no_code', no_code_reason: '线上异常第2轮表态：x', via: 'online_fault_fix', fault_id: f.faultId, seq: 2 }], 'F3b：no_code 事件里的 seq 是异常轮序号 2');
    await assertCompletedHaveEvents(f.id, 'F3b');
    ok('[F3b] round_no ≠ seq：取消过第 1 轮的第 2 轮异常，实例 round_no = 4、无代码原因与事件原因里是异常轮序号 2；转 no_code 的实例有 no_code 事件（seq = 2）');
  }
  await probesUnchanged('F2–F4 段末');
  ok('[F2p] F2–F4 段末：恒真探针 P1–P22 与段前基线逐条全等（含 no_code 事件载荷的 P11 结构、amend 链 P16）');
}

// ── [F5] 先行上线授权三组 ──
async function sectionFixFastRelease() {
  const authCols = 'fast_release_auth_by, fast_release_auth_by_name, fast_release_auth_at, fast_release_auth_note, fast_release_revoked_at, fast_release_consumed_at';
  const mk = async (authAtSql) => {
    const f = await mkFault({ type: 'bug', members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    if (authAtSql) {
      await C.run(`UPDATE sys_issues SET fast_release_auth_by = 1, fast_release_auth_by_name = '管理员', fast_release_auth_at = ${authAtSql}, fast_release_auth_note = '直上授权' WHERE id = ?`, [f.id]);
      await C.run(`INSERT INTO sys_fast_release_executors (issue_id, user_id, user_name, added_by, added_by_name) VALUES (?, 20, '执行人甲', 1, '管理员')`, [f.id]);
    }
    return f;
  };
  const authRow = (id) => C.get(`SELECT ${authCols} FROM sys_issues WHERE id = ?`, [id]);
  const NULL_AUTH = { fast_release_auth_by: null, fast_release_auth_by_name: null, fast_release_auth_at: null, fast_release_auth_note: null, fast_release_revoked_at: null, fast_release_consumed_at: null };
  const codes = async (id) => (await C.all('SELECT action_code FROM sys_issue_timeline WHERE issue_id = ? ORDER BY id', [id])).map(r => r.action_code);

  // 无授权
  {
    const f = await mk(null);
    assert.strictEqual((await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId })).status, 200);
    assert.deepStrictEqual(await codes(f.id), ['online_fault_fix'], 'F5 无授权：只有开始修复履历');
    assert.deepStrictEqual(await authRow(f.id), NULL_AUTH);
  }
  // 可消费（授权就在刚才）：终结事件 + 清执行人集合
  {
    const f = await mk(`datetime('now','localtime')`);
    const before = await authRow(f.id);
    assert.ok(before.fast_release_auth_at, 'F5 夹具：授权已写入');
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `F5 可消费：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(await authRow(f.id), NULL_AUTH, 'F5 可消费：六列全清');
    assert.deepStrictEqual(await codes(f.id), ['fast_release_auth_terminated', 'fast_release_roster_cleared', 'online_fault_fix'], 'F5 可消费：终结履历 + 执行人清空履历 + 开始修复履历（按先后）');
    const t = (await timelineOf(f.id, 'fast_release_auth_terminated'))[0];
    assert.deepStrictEqual([t.event_type, t.summary, t.operator_id], ['note', '直上授权已失效（线上异常开始修复）', 5]);
    assert.ok((await C.get('SELECT removed_at FROM sys_fast_release_executors WHERE issue_id = ?', [f.id])).removed_at, 'F5 可消费：执行人集合已清');
  }
  // 已过期（授权远早于昨日）：走超时收回内核
  {
    const f = await mk(`'2026-12-01 10:00:00'`);
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `F5 已过期：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(await authRow(f.id), NULL_AUTH, 'F5 已过期：六列全清');
    const c = await codes(f.id);
    assert.ok(c.includes('fast_release_auth_expired') && !c.includes('fast_release_auth_terminated'), `F5 已过期：写超时收回留痕、不写人为终结留痕，实得 ${JSON.stringify(c)}`);
    assert.strictEqual(c[c.length - 1], 'online_fault_fix');
    assert.ok((await C.get('SELECT removed_at FROM sys_fast_release_executors WHERE issue_id = ?', [f.id])).removed_at, 'F5 已过期：执行人集合已清');
  }
  ok('[F5] 先行上线授权三组都能完成开始修复且六列授权全清：无授权（无授权相关履历）/ 授权可消费（fast_release_auth_terminated + 执行人清空）/ 授权已过期（fast_release_auth_expired 超时收回，不写人为终结）');
  await probesUnchanged('F5 段末');
  ok('[F5p] F5 段末：恒真探针 P1–P22 与段前基线逐条全等');
}

// ── [F6] 零人代办 ──
async function sectionFixZeroPerson() {
  const admin = adminTok;
  const warns = () => C.loggedWarns.filter(w => w.includes('换人同步群成员异常')).length;
  const hooks = C.I.__testHooks;
  const mk = async (o = {}) => mkFaultE({ members: [[12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code']], assigned: 12, ...o });
  // F6a 正例：[14, 10, 10] 去重 → 入册 14 与 10，代表 = 10（偏好名单里最小的）；提交后加群各一次
  {
    const f = await mk();
    await C.run(`UPDATE sys_issues SET dingtalk_chat_id = 'chat-x', dingtalk_open_conversation_id = 'cid-x' WHERE id = ?`, [f.id]);
    const keep = [await instance(f.ids[12]), await instance(f.ids[9])];
    const w0 = warns();
    const chatCalls = [];
    hooks.onlineFaultFixChatAddHook = async (issueId, devIds) => { chatCalls.push([issueId, devIds]); };
    let r;
    try { r = await fixTo(f.id, admin, { fault_id: f.faultId, assignee_ids: [14, 10, 10], note: '指定处理' }); } finally { hooks.onlineFaultFixChatAddHook = null; }
    assert.strictEqual(r.status, 200, `F6a：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(chatCalls.length, 1, 'F6a：加群钩子恰被调用一次');
    assert.strictEqual(chatCalls[0][0], f.id);
    assert.deepStrictEqual([...chatCalls[0][1]].sort((a, b) => a - b), [10, 14], 'F6a：传给加群的名单恰是新指定的开发（去重后 10、14），不含停用 / viewer 旧成员');
    await assertCompletedHaveEvents(f.id, 'F6a');
    assert.deepStrictEqual(r.body, { ok: true, id: f.id, status: '开发中', round_no: 2, fault_id: f.faultId, seq: 1, withdrawn_statement_ids: [], no_code_member_ids: [], added_user_ids: [14, 10] }, 'F6a：响应体（round_no = 0+0+1+1 = 2）');
    assert.deepStrictEqual([await instance(f.ids[12]), await instance(f.ids[9])], keep, 'F6a：停用 / viewer 成员原样');
    const roster = await liveRoster(f.id);
    assert.deepStrictEqual(roster.map(m => [m.user_id, m.dev_status, m.round_no]), [[9, 'no_code', null], [10, 'pending', 2], [12, 'code_submitted', null], [14, 'pending', 2]], 'F6a：新开发以 pending 入册');
    assert.strictEqual((await mainOf(f.id)).assigned_to, 10, 'F6a：代表 = 新指定名单里最小的 10（而不是旧代表 12）');
    const evs = (await devEvents(f.id)).filter(e => e.reason === '线上异常第1轮开始修复');
    assert.deepStrictEqual(evs.map(e => [e.action, e.operator_id]), [['add', 1], ['add', 1]], 'F6a：两条 add 事件，操作人 admin');
    const rd = (await roundsOf(f.id))[0];
    assert.deepStrictEqual([rd.outcome, rd.outcome_by, rd.outcome_note], ['fix_started', 1, '指定处理']);
    const tl = (await timelineOf(f.id, 'online_fault_fix'))[0];
    assert.deepStrictEqual(JSON.parse(tl.payload_json), { fault_id: f.faultId, seq: 1, note: '指定处理', withdrawn_statement_ids: [], no_code_members: [], zero_person: true,
      assignees: [{ user_id: 14, user_name: '开发己' }, { user_id: 10, user_name: '开发丁' }] }, 'F6a：payload 带零人代办名单');
    assert.strictEqual(tl.summary, '开始修复线上异常（第 1 轮）：指定处理；指定开发：开发己、开发丁');
    assert.strictEqual(warns() - w0, 2, 'F6a：提交后加群对两个新开发各调用一次（测试库没有 dingtalk_user_id 列，加群在 try 内报 SQL 错 → logger.warn 各一条）');
    ok('[F6a] 零人代办正例：admin 带 assignee_ids [14,10,10]（去重）→ 14 与 10 以 pending 新入册（事件 add / 原因「线上异常第 1 轮开始修复」），停用 / viewer 成员原样，代表 = 10，履历 payload 带名单，提交后对两个新开发各加群一次');
  }
  // F6b 没有群：不加群
  {
    const f = await mk();
    const w0 = warns();
    const chatCalls = [];
    hooks.onlineFaultFixChatAddHook = async (issueId, devIds) => { chatCalls.push([issueId, devIds]); };
    try {
      assert.strictEqual((await fixTo(f.id, admin, { fault_id: f.faultId, assignee_ids: [11] })).status, 200);
      // 普通开始修复（无新指定开发）不调加群钩子
      const g = await mkFaultE({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
      assert.strictEqual((await fixTo(g.id, userTok(5, '开发甲'), { fault_id: g.faultId })).status, 200);
    } finally { hooks.onlineFaultFixChatAddHook = null; }
    assert.deepStrictEqual(chatCalls.map(c => [c[0], c[1]]), [[f.id, [11]]], 'F6b：零人代办调一次（名单 [11]）；普通开始修复没有调用加群钩子');
    assert.strictEqual(warns() - w0, 0, 'F6b：单上没有群 → 加群首查即返回，无日志');
    assert.strictEqual((await mainOf(f.id)).assigned_to, 11);
    ok('[F6b] 单上没有钉钉群：零人代办照常完成、加群钩子收到 [11] 而加群本身无日志；普通开始修复不触发加群钩子');
  }
  // F6d 名单上限按去重前个数计（修复批 2 建议项）：恰 50 项（全是 10，去重后 1 人）→ 不因上限被拒，200 且入册 1 人；51 项同样的重复名单在 FN 里 400
  {
    const f = await mk();
    const r = await fixTo(f.id, admin, { fault_id: f.faultId, assignee_ids: Array.from({ length: 50 }, () => 10) });
    assert.strictEqual(r.status, 200, `F6d：50 项（去重后 1 人）应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(r.body.added_user_ids, [10], 'F6d：去重后只入册 10');
    ok('[F6d] 零人代办名单上限按去重前个数计：恰 50 项（全是同一人）→ 200、入册 1 人；51 项同样的重复名单 → 400（见 FN）');
  }
  // F6c 名单拒绝路径（全 409 ONLINE_FAULT_ASSIGNEE_INVALID，零变化）
  {
    const f = await mk();
    for (const [label, ids] of [['空数组', []], ['停用账号', [12]], ['viewer 账号', [9]], ['无账号', [99]], ['混入一个停用账号', [10, 12]]]) {
      await expectReject(`F6c ${label}`, f.id, () => fixTo(f.id, admin, { fault_id: f.faultId, assignee_ids: ids }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    }
    const ex = await mkFault({ members: [[12, '停用甲', 'code_submitted'], [8, '开发丙', 'excused']], assigned: 12 });
    await expectReject('F6c 已在册的 excused 成员', ex.id, () => fixTo(ex.id, admin, { fault_id: ex.faultId, assignee_ids: [8] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    await expectReject('F6c 名单混入已在册的 excused 成员', ex.id, () => fixTo(ex.id, admin, { fault_id: ex.faultId, assignee_ids: [10, 8] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    const op = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    await expectReject('F6c 还有可操作开发（不是零人场景）', op.id, () => fixTo(op.id, admin, { fault_id: op.faultId, assignee_ids: [10] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    await expectReject('F6c 还有可操作开发 + 空名单', op.id, () => fixTo(op.id, admin, { fault_id: op.faultId, assignee_ids: [] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    // 修复批 2（L-1）：名单里的停用 / viewer 账号「不在册」的情形（上面 [12] / [9] 的那张单里它们本来就在册）——各自单独指定、混入合法名单各一例
    const onlyDisabled = await mkFault({ members: [[12, '停用甲', 'code_submitted']], assigned: 12 });   // 9 号 viewer 不在册
    const onlyViewer = await mkFault({ members: [[9, '观察员', 'no_code']], assigned: 9 });             // 12 号停用账号不在册
    await expectReject('F6c 未在册的 viewer 账号单独指定', onlyDisabled.id, () => fixTo(onlyDisabled.id, admin, { fault_id: onlyDisabled.faultId, assignee_ids: [9] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    await expectReject('F6c 未在册的 viewer 账号混入合法名单', onlyDisabled.id, () => fixTo(onlyDisabled.id, admin, { fault_id: onlyDisabled.faultId, assignee_ids: [10, 9] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    await expectReject('F6c 未在册的停用账号单独指定', onlyViewer.id, () => fixTo(onlyViewer.id, admin, { fault_id: onlyViewer.faultId, assignee_ids: [12] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    await expectReject('F6c 未在册的停用账号混入合法名单', onlyViewer.id, () => fixTo(onlyViewer.id, admin, { fault_id: onlyViewer.faultId, assignee_ids: [14, 12] }), 409, 'ONLINE_FAULT_ASSIGNEE_INVALID');
    ok('[F6c] 零人代办名单拒绝：空数组 / 停用 / viewer / 无账号 / 混入停用 / 已在册的 excused 成员 / 名单混入 excused / 单上仍有可操作开发 各 409 ONLINE_FAULT_ASSIGNEE_INVALID，整张单零变化（含成员事件与先行上线执行人集合）');
  }
  await probesUnchanged('F6 段末');
  ok('[F6p] F5 / F6 段末：恒真探针 P1–P22 与段前基线逐条全等');
}

// ── [F7] 后置条件（钩子在事务内动手脚）与整体回滚 ──
async function sectionFixPostcheck() {
  const hooks = C.I.__testHooks;
  // 普通开始修复：钩子把触发人刚重建出的 pending 实例软删 → 触发人不在 pending 里 → 409，整笔回滚
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    const seen = [];
    hooks.onlineFaultFixBeforePostcheckHook = async (a) => {
      seen.push(a);
      await C.run(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE issue_id = ? AND user_id = 5 AND removed_at IS NULL`, [a.issueId]);
    };
    try {
      await expectReject('F7 触发人不在 pending', f.id, () => fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
    } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
    assert.deepStrictEqual(seen.map(a => [a.issueId, a.faultId, a.seq, a.zeroPerson]), [[f.id, f.faultId, 1, false]], 'F7：钩子在选代表之后、后置条件之前被调用一次');
    assert.strictEqual((await mainOf(f.id)).status, '线上异常', 'F7：主状态回滚');
    assert.strictEqual((await issueRow(f.id)).fault_fix_count, 0);
    assert.strictEqual((await roundsOf(f.id))[0].outcome, null, 'F7：异常轮未结案');
  }
  // 零人代办：钩子把代表改成旧停用成员 → 代表不是新指定的开发 → 409
  {
    const f = await mkFault({ members: [[12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code']], assigned: 12 });
    hooks.onlineFaultFixBeforePostcheckHook = async (a) => { await C.run('UPDATE sys_issues SET assigned_to = 12 WHERE id = ?', [a.issueId]); };
    try {
      await expectReject('F7 零人代办代表不是新开发', f.id, () => fixTo(f.id, adminTok, { fault_id: f.faultId, assignee_ids: [10] }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
    } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
  }
  // 钩子把全部 pending 实例软删 → 没有可操作的 pending → 409
  {
    const f = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    hooks.onlineFaultFixBeforePostcheckHook = async (a) => { await C.run(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE issue_id = ? AND removed_at IS NULL`, [a.issueId]); };
    try {
      await expectReject('F7 没有可操作的 pending', f.id, () => fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
    } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
  }
  assert.strictEqual(hooks.onlineFaultFixBeforePostcheckHook, null, 'F7：钩子已复位');
  ok('[F7] 后置条件按落库结果核：钩子在事务内把触发人的 pending 实例软删 / 把零人代办的代表改回旧成员 / 软删全部 pending → 各 409 ONLINE_FAULT_POSTCONDITION_FAILED，主状态 / 计数 / 花名册 / 表态 / 异常轮 / 履历整笔回滚');

  // F7b（修复批 1·LOW-2）：本轮唯一的 pending 账号在后置条件前被置为停用 / 改成 viewer → 它不再「可操作」，不能算数 → 409，零变化
  {
    for (const [label, sql] of [['停用', `UPDATE users SET status = 'disabled' WHERE id = 5`], ['改成 viewer', `UPDATE users SET role = 'viewer' WHERE id = 5`]]) {
      const f = await mkFaultE({ members: [[5, '开发甲', 'code_submitted']] });
      const userBefore = await C.get('SELECT * FROM users WHERE id = 5');
      let hookRan = 0;
      hooks.onlineFaultFixBeforePostcheckHook = async () => { hookRan++; await C.run(sql); };
      try {
        await expectReject(`F7b 唯一 pending 账号被${label}`, f.id, () => fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
        // 修复批 2（L-2）：先断言 users 行与请求前整行相同（证明钩子对 users 的改动随事务回滚，不是靠下面 finally 还原的），finally 只兜底
        assert.strictEqual(hookRan, 1, `F7b ${label}：钩子在事务内真跑过一次（否则下面的「已回滚」是空话）`);
        assert.deepStrictEqual(await C.get('SELECT * FROM users WHERE id = 5'), userBefore, `F7b ${label}：users 行整行等于请求前快照（事务回滚）`);
      } finally {
        hooks.onlineFaultFixBeforePostcheckHook = null;
        await C.run(`UPDATE users SET status = 'active', role = 'user' WHERE id = 5`);   // 事务回滚本应已还原，这里兜底，防污染后续段
      }
      assert.deepStrictEqual(await C.get('SELECT status, role FROM users WHERE id = 5'), { status: 'active', role: 'user' }, `F7b ${label}：用户行已还原`);
    }
    ok('[F7b] 后置条件的「可操作」过滤：本轮唯一的 pending 账号在事务内被停用 / 改成 viewer → 409 ONLINE_FAULT_POSTCONDITION_FAILED，整张单（含成员事件、执行人集合）零变化');
  }
  // F7d（修复批 2·M-2）：后置条件的「本轮 pending」要求 round_no === 本次算出的 faultFixRoundNo——钩子把触发人新建的 pending 实例改成上一轮 / NULL → 409
  {
    for (const [label, val] of [['上一轮（1）', 1], ['NULL', null]]) {
      const f = await mkFaultE({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
      const seen = [];
      hooks.onlineFaultFixBeforePostcheckHook = async (a) => {
        const row = await C.get(`SELECT round_no FROM sys_issue_dev_assignees WHERE issue_id = ? AND user_id = 5 AND removed_at IS NULL AND dev_status = 'pending'`, [a.issueId]);
        seen.push(row && row.round_no);
        await C.run(`UPDATE sys_issue_dev_assignees SET round_no = ? WHERE issue_id = ? AND user_id = 5 AND removed_at IS NULL AND dev_status = 'pending'`, [val, a.issueId]);
      };
      try {
        await expectReject(`F7d 触发人新 pending 的 round_no 被改成${label}`, f.id, () => fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
      } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
      assert.deepStrictEqual(seen, [2], `F7d ${label}：钩子被调用一次，改之前触发人新 pending 的 round_no = 2（0+0+1+1），证明确实改的是本轮实例`);
    }
    // 零人代办：新入册成员的 round_no 被改成上一轮 → 没有本轮 pending → 409
    const z = await mkFaultE({ members: [[12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code']], assigned: 12 });
    hooks.onlineFaultFixBeforePostcheckHook = async (a) => { await C.run(`UPDATE sys_issue_dev_assignees SET round_no = 1 WHERE issue_id = ? AND user_id = 10 AND removed_at IS NULL AND dev_status = 'pending'`, [a.issueId]); };
    try {
      await expectReject('F7d 零人代办新入册成员的 round_no 被改成上一轮', z.id, () => fixTo(z.id, adminTok, { fault_id: z.faultId, assignee_ids: [10] }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
    } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
    ok('[F7d] 后置条件核 round_no：触发人新建的 pending 实例 round_no 被改成上一轮 / NULL、零人代办新入册成员被改成上一轮 → 各 409 ONLINE_FAULT_POSTCONDITION_FAILED，零变化');
  }
  // F7e（修复批 2·L-2）：混合夹具——触发人有表态、他人有表态、活跃可消费授权 + 执行人集合——后置条件钩子处强制失败，撤回 / no_code 事件 / 授权六列 / 执行人集合 / 履历全部随事务还原
  {
    const f = await mkFaultE({ type: 'bug', members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    const s5 = await seedStmt(f, 5, '开发甲', '甲的表态');
    const s6 = await seedStmt(f, 6, '开发乙', '乙的表态');
    await C.run(`UPDATE sys_issues SET fast_release_auth_by = 1, fast_release_auth_by_name = '管理员', fast_release_auth_at = datetime('now','localtime'), fast_release_auth_note = '直上授权' WHERE id = ?`, [f.id]);
    await C.run(`INSERT INTO sys_fast_release_executors (issue_id, user_id, user_name, added_by, added_by_name) VALUES (?, 20, '执行人甲', 1, '管理员')`, [f.id]);
    const before = await ofSnap(f.id);
    assert.ok(before.main.fast_release_auth_at && before.executors.length === 1 && before.executors[0].removed_at === null, 'F7e 夹具：授权活跃、执行人集合在用');
    assert.ok((await stmtRow(s5)).withdrawn_at === null && (await stmtRow(s6)).withdrawn_at === null, 'F7e 夹具：两条表态都未撤回');
    let ran = 0;
    hooks.onlineFaultFixBeforePostcheckHook = async (a) => {
      ran++;
      // 此刻事务内已发生：触发人表态被撤回、乙被转 no_code（含系统代写的 no_code 事件）、授权六列清空、执行人集合清空、两条新实例入册——证明下面的还原是真回滚
      const mid = {
        w5: (await stmtRow(s5)).withdrawn_at,
        noCodeEvents: (await C.all(`SELECT id FROM sys_issue_dev_events WHERE issue_id = ? AND action = 'no_code' AND payload_json LIKE '%online_fault_fix%'`, [a.issueId])).length,
        authAt: (await C.get('SELECT fast_release_auth_at FROM sys_issues WHERE id = ?', [a.issueId])).fast_release_auth_at,
        execRemoved: (await C.get('SELECT removed_at FROM sys_fast_release_executors WHERE issue_id = ?', [a.issueId])).removed_at,
        tl: (await C.all('SELECT action_code FROM sys_issue_timeline WHERE issue_id = ?', [a.issueId])).length,
      };
      assert.ok(mid.w5 && mid.noCodeEvents === 1 && mid.authAt === null && mid.execRemoved, `F7e：钩子处事务内的写入都已发生，实得 ${JSON.stringify(mid)}`);
      assert.ok(mid.tl > before.timeline.length, 'F7e：事务内已有终结授权履历');
      await C.run(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE issue_id = ? AND user_id = 5 AND removed_at IS NULL AND dev_status = 'pending'`, [a.issueId]);   // 强制后置条件失败
    };
    try {
      await expectReject('F7e 混合夹具后置条件失败整笔回滚', f.id, () => fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
    } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
    assert.strictEqual(ran, 1, 'F7e：钩子恰跑一次');
    const after = await ofSnap(f.id);
    assert.deepStrictEqual([after.stmts, after.events, after.executors, after.timeline, after.roster, after.faults], [before.stmts, before.events, before.executors, before.timeline, before.roster, before.faults], 'F7e：表态 / 成员事件 / 执行人集合 / 履历 / 花名册 / 异常轮全部还原');
    assert.deepStrictEqual(Object.fromEntries(['fast_release_auth_by', 'fast_release_auth_by_name', 'fast_release_auth_at', 'fast_release_auth_note', 'fast_release_revoked_at', 'fast_release_consumed_at'].map(k => [k, after.main[k]])),
      Object.fromEntries(['fast_release_auth_by', 'fast_release_auth_by_name', 'fast_release_auth_at', 'fast_release_auth_note', 'fast_release_revoked_at', 'fast_release_consumed_at'].map(k => [k, before.main[k]])), 'F7e：授权六列原样');
    ok('[F7e] 混合夹具（触发人与他人各有表态、活跃授权 + 执行人集合）在后置条件钩子处强制失败：钩子处事务内撤回 / no_code 事件 / 授权清空 / 执行人清空 / 履历都已发生，409 后表态、成员事件、授权六列、执行人集合、履历、花名册、异常轮全部还原');
  }
  // F7c（修复批 1·LOW-3）：重读主行 assigned_to 必须是本单在册行的 user_id——钩子把它置 NULL / 指向不在册的人 / 指向旧的已软删实例用户都 409
  {
    for (const [label, sql] of [['置 NULL', 'UPDATE sys_issues SET assigned_to = NULL WHERE id = ?'], ['指向不在册的 11', 'UPDATE sys_issues SET assigned_to = 11 WHERE id = ?'], ['置 0', 'UPDATE sys_issues SET assigned_to = 0 WHERE id = ?']]) {
      const f = await mkFaultE({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
      hooks.onlineFaultFixBeforePostcheckHook = async (a) => { await C.run(sql, [a.issueId]); };
      try {
        await expectReject(`F7c 代表${label}`, f.id, () => fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId }), 409, 'ONLINE_FAULT_POSTCONDITION_FAILED');
      } finally { hooks.onlineFaultFixBeforePostcheckHook = null; }
    }
    ok('[F7c] 后置条件的代表核对：钩子把主行 assigned_to 置 NULL / 指向不在册的人 / 置 0 → 409 ONLINE_FAULT_POSTCONDITION_FAILED，整张单零变化');
  }
}

// ── [F8] 修复批 1 HIGH-1：开始修复转成 no_code 的开发，之后能撤回提交 / 修正 ──
async function sectionFixNoCodeFollowUp() {
  const withdrawTo = (id, tok, evId) => call('POST', `/api/sys-issues/${id}/submit/withdraw`, tok, { reason: '改判有误，撤回重做', expected_submit_event_id: evId });
  const amendTo = (id, tok, body) => call('POST', `/api/sys-issues/${id}/submit/amend`, tok, body);
  const latestEv = (daId) => C.get(`SELECT id, action, payload_json FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action IN ('submit','no_code') ORDER BY id DESC LIMIT 1`, [daId]);
  for (const type of ['feature', 'bug']) {
    // 撤回：5 触发开始修复，6 有表态被转 no_code；6 凭新 no_code 事件的 id 当令牌撤回 → 200，实例回 pending
    const f = await mkFaultE({ type, members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    await seedStmt(f, 6, '开发乙', '这块与我无关');
    const r = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `F8 ${type}：开始修复应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    const no6 = (await liveRoster(f.id)).find(m => m.user_id === 6);
    assert.strictEqual(no6.dev_status, 'no_code');
    const ev = await latestEv(no6.id);
    assert.ok(ev && ev.action === 'no_code', `F8 ${type}：新实例的最新 submit / no_code 事件存在且是 no_code`);
    assert.deepStrictEqual(JSON.parse(ev.payload_json), { mode: 'no_code', no_code_reason: '线上异常第1轮表态：这块与我无关', via: 'online_fault_fix', fault_id: f.faultId, seq: 1 }, `F8 ${type}：事件载荷`);
    const w = await withdrawTo(f.id, userTok(6, '开发乙'), ev.id);
    assert.strictEqual(w.status, 200, `F8 ${type}：被转 no_code 的开发撤回提交应 200，实得 ${w.status} ${JSON.stringify(w.body)}`);
    const after = await instance(no6.id);
    assert.deepStrictEqual([after.dev_status, after.resolved_at, after.no_code_reason, after.removed_at], ['pending', null, null, null], `F8 ${type}：撤回后实例回 pending`);
    // 修正：同样场景另造一单，6 调 amend（no_code→no_code 改工作说明）→ 可达（200），不再是 500
    const g = await mkFaultE({ type, members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']] });
    await seedStmt(g, 6, '开发乙', '这块与我无关');
    assert.strictEqual((await fixTo(g.id, userTok(5, '开发甲'), { fault_id: g.faultId })).status, 200);
    const g6 = (await liveRoster(g.id)).find(m => m.user_id === 6);
    const gev = await latestEv(g6.id);
    const a = await amendTo(g.id, userTok(6, '开发乙'), { mode: 'no_code', work_note: '补充：线上这块确实与我无关' });
    assert.strictEqual(a.status, 200, `F8 ${type}：修正应 200（可达、不 500），实得 ${a.status} ${JSON.stringify(a.body)}`);
    const gev2 = await latestEv(g6.id);
    assert.ok(gev2.id > gev.id, `F8 ${type}：修正写了新的 no_code 事件`);
    assert.strictEqual(JSON.parse(gev2.payload_json).amend_of, gev.id, `F8 ${type}：修正事件的 amend_of 指向开始修复写的那条 no_code 事件`);
  }
  await probesUnchanged('F8 段末');
  ok('[F8] 开始修复转成 no_code 的开发（feature / bug 各一例）：带系统代写的 no_code 事件（载荷无 self_tested / test_env_deployed），凭该事件 id 撤回提交 200、实例回 pending；修正端点可达 200（amend_of 指向该事件）；段末恒真探针（含 P11 no_code 载荷、P16 修正链）与基线全等');
}

// ── [FN] 开始修复的拒绝路径 ──
async function sectionFixReject() {
  const mk = () => mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted'], [12, '停用甲', 'code_submitted'], [9, '观察员', 'no_code']] });
  const f = await mk();
  const raw = (body, tok = userTok(5, '开发甲')) => () => call('POST', `/api/sys-issues/${f.id}/online-fault/fix`, tok, body);
  // 400
  for (const [label, fid] of [['缺 fault_id', undefined], ['fault_id=0', 0], ['fault_id=-3', -3], ["fault_id='abc'", 'abc'], ['fault_id=1.5', 1.5], ["fault_id='1e0'", '1e0']]) {
    await expectReject(`FN ${label}`, f.id, raw({ fault_id: fid }), 400, 'VALIDATION');
  }
  for (const [label, note] of [['首字符 NUL', '\u0000甲'], ['中间 NUL', '甲\u0000乙'], ['481 码点', '说'.repeat(481)], ['481 个非 BMP 码点', '😀'.repeat(481)], ['非字符串', 123]]) {
    await expectReject(`FN 说明${label}`, f.id, raw({ fault_id: f.faultId, note }), 400, 'VALIDATION');
  }
  for (const [label, ids] of [['非数组（字符串）', '10'], ['非数组（对象）', { a: 1 }], ['null', null], ['含 0', [0]], ['含负数', [-1]], ['含非数字字符串', ['x']], ['含小数', [1.5]], ['含 null', [null]], ['51 人', Array.from({ length: 51 }, (_, i) => i + 100)],
    ['51 项（去重后仅 1 人，上限按去重前个数计）', Array.from({ length: 51 }, () => 10)]]) {
    await expectReject(`FN assignee_ids ${label}`, f.id, raw({ fault_id: f.faultId, assignee_ids: ids }, adminTok), 400, 'VALIDATION');
  }
  // 403：权限先于一切状态 / 轮次
  for (const [label, uid] of [['非成员', 11], ['停用账号成员', 12], ['viewer 账号成员', 9], ['建单人（不在花名册）', 14]]) {
    await expectReject(`FN ${label}`, f.id, raw({ fault_id: f.faultId }, userTok(uid)), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
  }
  await expectReject('FN admin 不在花名册（不带 assignee_ids）', f.id, raw({ fault_id: f.faultId }, adminTok), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
  await expectReject('FN 非 admin 带 assignee_ids（空数组）', f.id, raw({ fault_id: f.faultId, assignee_ids: [] }, userTok(5, '开发甲')), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
  await expectReject('FN 非 admin 带 assignee_ids（有人）', f.id, raw({ fault_id: f.faultId, assignee_ids: [10] }, userTok(5, '开发甲')), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
  const online = await mkOnline();
  await expectReject('FN 无权 + 主状态不是线上异常', online.id, () => fixTo(online.id, userTok(11), { fault_id: 1 }), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
  await expectReject('FN 无权 + fault_id 过期', f.id, raw({ fault_id: 987654 }, userTok(11)), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
  await expectReject('FN 非 admin 带 assignee_ids + 主状态不是线上异常', online.id, () => fixTo(online.id, userTok(5), { fault_id: 1, assignee_ids: [10] }), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
  // 409 轮次
  const old = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'code_submitted']], priorClosed: true });
  await expectReject('FN 旧轮（已结束）fault_id', old.id, () => fixTo(old.id, userTok(5), { fault_id: old.closedId }), 409, 'ONLINE_FAULT_ROUND_STALE');
  const other = await mkFault();
  await expectReject('FN 别单的轮', old.id, () => fixTo(old.id, userTok(5), { fault_id: other.faultId }), 409, 'ONLINE_FAULT_ROUND_STALE');
  await expectReject('FN 根本不存在的 fault_id', old.id, () => fixTo(old.id, userTok(5), { fault_id: 987654 }), 409, 'ONLINE_FAULT_ROUND_STALE');
  await expectReject('FN 有权（在册开发）+ 主状态已上线', online.id, () => fixTo(online.id, userTok(5), { fault_id: 1 }), 409, 'ONLINE_FAULT_ROUND_STALE');
  await expectReject('FN admin 零人代办 + 过期 fault_id（先报过期，不报名单）', f.id, () => fixTo(f.id, adminTok, { fault_id: 987654, assignee_ids: [10] }), 409, 'ONLINE_FAULT_ROUND_STALE');
  assert.strictEqual((await fixTo(987654, userTok(5), { fault_id: 1 })).status, 404, 'FN：单据不存在 404');
  // 他人表态说明不合规（手写脏数据：合成原因超限不可能，直接把表态改成空白说明绕不过表 CHECK → 只验计划函数失败码到端点的映射靠规则脚本）
  // 花名册有 pending（全员 pending 之外的混合名单同理）：事务入口预检就 409 ONLINE_FAULT_ROSTER_INVALID，不允许静默跳过
  const pend = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'pending']] });
  const rp = await expectReject('FN 花名册有 pending', pend.id, () => call('POST', `/api/sys-issues/${pend.id}/online-fault/fix`, userTok(5), { fault_id: pend.faultId }), 409, 'ONLINE_FAULT_ROSTER_INVALID');
  // 入口预检（在册成员里有任何 pending）拒绝，先于任何写入 → 409 ONLINE_FAULT_ROSTER_INVALID，整单零变化（expectReject 已核对）
  assert.deepStrictEqual([rp.status, rp.body && rp.body.code], [409, 'ONLINE_FAULT_ROSTER_INVALID'], `FN：花名册里有 pending 时入口预检拒绝，实得 ${rp.status} ${JSON.stringify(rp.body)}`);
  assert.strictEqual((await mainOf(pend.id)).status, '线上异常', 'FN：花名册有 pending → 被拒后主状态仍是线上异常');
  assert.strictEqual((await roundsOf(pend.id))[0].outcome, null);
  // 修复批 2（M-1）：不可操作账号（停用 / viewer）在册且仍是 pending——重建循环会 skip_inoperable 直接跳过、把旧轮 pending 遗留进新一轮，所以事务入口就统一拒绝
  //   （不分账号是否可操作），普通开始修复与零人代办各覆盖；每例 409 ONLINE_FAULT_ROSTER_INVALID，ofSnap 零变化（含成员事件 / 执行人集合）
  const pdis = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [12, '停用甲', 'pending']] });
  const pvie = await mkFault({ members: [[5, '开发甲', 'code_submitted'], [9, '观察员', 'pending']] });
  const zdis = await mkFault({ members: [[12, '停用甲', 'pending']], assigned: 12 });
  const zvie = await mkFault({ members: [[9, '观察员', 'pending']], assigned: 9 });
  await expectReject('FN M-1 普通开始修复：停用账号 pending', pdis.id, () => fixTo(pdis.id, userTok(5, '开发甲'), { fault_id: pdis.faultId }), 409, 'ONLINE_FAULT_ROSTER_INVALID');
  await expectReject('FN M-1 普通开始修复：viewer 账号 pending', pvie.id, () => fixTo(pvie.id, userTok(5, '开发甲'), { fault_id: pvie.faultId }), 409, 'ONLINE_FAULT_ROSTER_INVALID');
  await expectReject('FN M-1 零人代办：停用账号 pending', zdis.id, () => fixTo(zdis.id, adminTok, { fault_id: zdis.faultId, assignee_ids: [10] }), 409, 'ONLINE_FAULT_ROSTER_INVALID');
  await expectReject('FN M-1 零人代办：viewer 账号 pending', zvie.id, () => fixTo(zvie.id, adminTok, { fault_id: zvie.faultId, assignee_ids: [10] }), 409, 'ONLINE_FAULT_ROSTER_INVALID');
  ok('[FN] 开始修复拒绝：fault_id / 说明 / assignee_ids 入参非法 400 VALIDATION；非成员 / 停用 / viewer / 建单人 / admin（不在花名册）403 ONLINE_FAULT_NOT_OPERABLE_DEV；非 admin 带 assignee_ids 403 NOT_AUTHORIZED_FOR_TRANSITION；权限先于状态 / 轮次；旧轮 / 别单 / 不存在 / 主状态已上线 409 ONLINE_FAULT_ROUND_STALE；零人代办遇过期轮先报过期；不存在的单 404；花名册有 pending 409 ONLINE_FAULT_ROSTER_INVALID（入口预检拒绝、整单零变化）；被拒全零变化');
}

// ── [FE] 通用引擎不接开始修复 ──
async function sectionFixEngineRejects() {
  const fault = await mkFault();
  const before = await ofSnap(fault.id);
  await rejectsWith('FE online_fault_fix', () => C.I.sysIssueTransition(fault.id, 'online_fault_fix', '线上异常', { id: 1, name: '管理员', role: 'admin' }), 'INVALID_TRANSITION', 400);
  assert.deepStrictEqual(await ofSnap(fault.id), before, 'FE：被拒后零变化');
  ok('[FE] 通用引擎（sysIssueTransition）收到 online_fault_fix 400 INVALID_TRANSITION 且零变化——开始修复只有专用端点');
}

// ═══════════════════════════════════════════════════════════════════════════
// [R2d] 引擎交叉：作废 / 暂缓的轮次绑定、作废结束本轮、恢复的双源与轮次核对、负责人库值、routeKind（方案 v1.6 §4.4 / §5.1 / §5.2）
//   真实端点（hold / void / resume 的 HTTP 路由）为主；脏态（异常轮丢失、锚点缺失 / 错轮、负责人为空）用 SQL 直接改临时库。
//   每组被拒断言都走 expectReject：状态码 + 业务码 + 整张单（主表 / 异常轮 / 表态 / 时间线 / 花名册 / 成员事件 / 磁盘）零变化。
// ═══════════════════════════════════════════════════════════════════════════

const holdTo = (id, tok, body) => call('POST', `/api/sys-issues/${id}/hold`, tok, body);
const voidTo = (id, tok, body) => call('POST', `/api/sys-issues/${id}/void`, tok, body);
const resumeTo = (id, tok, body) => call('POST', `/api/sys-issues/${id}/resume`, tok, body);
const RS = '测试原因';
const FOUR = ['feature', 'improvement', 'bug', 'config'];
const BAD_FAULT_IDS = [0, -1, 1.5, '1e0', '1e3', '1a', 9007199254740992, '9007199254740993', 'abc', '', '05', ' 5 ', true, false, [], [1], {}];   // 645 rec：补 '1a' / '1e3' / 超安全整数（数字与字符串）
const tlAll = (id) => C.all('SELECT * FROM sys_issue_timeline WHERE issue_id = ? ORDER BY id', [id]);
const roundRow = (faultId) => C.get('SELECT * FROM sys_issue_online_faults WHERE id = ?', [faultId]);
const stmtsOf = (id) => C.all('SELECT * FROM sys_issue_online_fault_statements WHERE issue_id = ? ORDER BY id', [id]);

/** 开发态单（feature / improvement 开发中，bug / config 处理中）：建单人 14、负责人 5、花名册默认 5 完成 + 6 no_code，没有任何异常轮 */
async function mkPlain(o = {}) {
  const type = o.type || 'feature';
  const id = await mkIssue(type, o.status || FIX_TARGET[type]);
  await C.run(`UPDATE sys_issues SET created_by = 14, created_by_name = '建单人14', assigned_to = 5, assigned_to_name = '开发甲' WHERE id = ?`, [id]);
  const ids = {};
  for (const [uid, name, st] of (o.members || [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code']])) ids[uid] = await mkMember(id, uid, name, st);
  return { id, ids };
}
/** 把单子打成「已暂缓」：经真实 hold 端点（admin），异常单带 fault_id，普通单不带 */
async function holdVia(f, body) {
  const r = await holdTo(f.id, adminTok, body || { reason: '暂缓', ...(f.faultId ? { fault_id: f.faultId } : {}) });
  assert.strictEqual(r.status, 200, `造暂缓态：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
  assert.strictEqual(r.body.status, '已暂缓');
}
/** 把异常轮直接结案（造「未结束轮已丢」的脏态）；字段满足表的结案约束 */
const dropRound = (faultId) => C.run(`UPDATE sys_issue_online_faults SET outcome = 'voided', outcome_by = 1, outcome_by_name = '管理员', closed_at = '2026-12-13 10:00:00' WHERE id = ?`, [faultId]);

// ── [V1–V5] 作废 / 暂缓的轮次绑定 ──
async function sectionVoidHoldBind() {
  await probeSnapshot();   // 干净流程段末与段前基线逐条全等（脏态用例放在探针核对之后）
  const nonAdminActor = { id: 14, name: '建单人14', role: 'user' };

  // V1 作废·有未结束轮：不带 / 带错 / 带空值 / 别单的轮 / 已结束的旧轮 / 非法格式
  {
    const f = await mkFault();
    const g = await mkFault();
    const h = await mkFault({ priorClosed: true });
    await expectReject('V1 不带 fault_id', f.id, () => voidTo(f.id, adminTok, { reason: RS }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('V1 带错 fault_id', f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: f.faultId + 1000 }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('V1 fault_id = null（有未结束轮，不当未带）', f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: null }), 400, 'VALIDATION');
    await expectReject('V1 别单的轮', f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: g.faultId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('V1 已结束的旧轮', h.id, () => voidTo(h.id, adminTok, { reason: RS, fault_id: h.closedId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    for (const bad of BAD_FAULT_IDS) {
      await expectReject(`V1 非法 fault_id ${JSON.stringify(bad)}`, f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: bad }), 400, 'VALIDATION');
    }
    ok('[V1] 作废·有未结束轮：不带 / 带错 / 别单的轮 / 已结束的旧轮 → 409 ONLINE_FAULT_ROUND_STALE；fault_id = null 与非法格式（0 / -1 / 1.5 / "1e0" / "1e3" / "1a" / 9007199254740992 / "9007199254740993" / "abc" / "" / "05" / " 5 " / 布尔 / 数组 / 对象）→ 400 VALIDATION（只有省略键才算未带，方案 :411）；每例整张单零变化');
  }

  // V2 权限先于轮次：非 admin 经路由得原有 403（不泄露 409）；引擎直调非 admin 同样得 403 NOT_AUTHORIZED_FOR_TRANSITION，不是 409 也不是 400
  {
    const f = await mkFault();
    const before = await ofSnap(f.id);
    for (const body of [{ reason: RS }, { reason: RS, fault_id: f.faultId + 1000 }, { reason: RS, fault_id: 'abc' }]) {
      const r = await voidTo(f.id, userTok(14, '建单人14'), body);
      assert.strictEqual(r.status, 403, `V2：非 admin 经路由应 403，实得 ${r.status} ${JSON.stringify(r.body)}`);
      assert.deepStrictEqual(await ofSnap(f.id), before, 'V2：被拒后零变化');
      await rejectsWith('V2 引擎直调非 admin', () => C.I.sysIssueTransition(f.id, 'void', '线上异常', nonAdminActor, body), 'NOT_AUTHORIZED_FOR_TRANSITION', 403);
      assert.deepStrictEqual(await ofSnap(f.id), before, 'V2：引擎直调被拒后零变化');
    }
    ok('[V2] 作废权限先于轮次：非 admin 无论不带 / 带错 / 非法 fault_id，路由与引擎直调都得原有 403（NOT_AUTHORIZED_FOR_TRANSITION），拿不到 409 / 400，零变化');
  }

  // V3 作废·无未结束轮（对照）与旧页面场景（:118）
  {
    const p = await mkPlain();
    await expectReject('V3 普通单带 fault_id', p.id, () => voidTo(p.id, adminTok, { reason: RS, fault_id: 5 }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const ok1 = await voidTo(p.id, adminTok, { reason: RS });
    assert.strictEqual(ok1.status, 200, `V3：普通单不带 fault_id 照常作废，实得 ${ok1.status} ${JSON.stringify(ok1.body)}`);
    assert.strictEqual((await mainOf(p.id)).status, '已作废');
    const tl1 = await timelineOf(p.id, 'void');
    assert.deepStrictEqual([tl1.length, tl1[0].summary, tl1[0].from_status, tl1[0].to_status, tl1[0].payload_json], [1, RS, '开发中', '已作废', null], 'V3：普通单作废的时间线 summary 恰为原因（不带异常轮后缀）、payload_json 为 NULL（对照：没有结案就没有 payload）');
    assert.strictEqual((await roundsOf(p.id)).length, 0, 'V3：普通单没有异常轮');
    // 无未结束轮 + fault_id = null：同样 400 VALIDATION（不当未带）、零变化；之后不带键照常作废
    const q = await mkPlain({ type: 'bug' });
    await expectReject('V3 普通单 fault_id = null', q.id, () => voidTo(q.id, adminTok, { reason: RS, fault_id: null }), 400, 'VALIDATION');
    assert.strictEqual((await voidTo(q.id, adminTok, { reason: RS })).status, 200, 'V3：普通单省略 fault_id 键照常作废');

    // 旧页面场景：异常轮已因开始修复结案、单子在开发中；旧页面带旧 fault_id 作废 → 409 且单子不变
    const f = await mkFaultE();
    const fx = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
    assert.strictEqual(fx.status, 200, `V3：造开始修复态，实得 ${fx.status} ${JSON.stringify(fx.body)}`);
    assert.strictEqual((await mainOf(f.id)).status, '开发中');
    await expectReject('V3 旧页面：开始修复后带旧 fault_id 作废', f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: f.faultId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const roundBefore = await roundRow(f.faultId);
    assert.strictEqual(roundBefore.outcome, 'fix_started');
    const ok2 = await voidTo(f.id, adminTok, { reason: RS });
    assert.strictEqual(ok2.status, 200, `V3：开始修复后不带 fault_id 作废（无未结束轮，行为不变），实得 ${ok2.status}`);
    assert.deepStrictEqual(await roundRow(f.faultId), roundBefore, 'V3：已结案的 fix_started 轮原样不动');
    assert.strictEqual((await timelineOf(f.id, 'void'))[0].summary, RS, 'V3：无未结束轮时 summary 不带后缀');
    ok('[V3] 作废·无未结束轮：带 fault_id 409 ROUND_STALE 零变化；fault_id = null 400 VALIDATION 零变化；省略键照常作废、summary 恰为原因、不写异常轮；旧页面场景（已开始修复，单在开发中）带旧 fault_id 作废 409 且单子不变，不带则照常作废、fix_started 轮原样');
  }

  // V4 暂缓·有未结束轮（四类单）：不带 / 带错 / 空值 / 非法 → 拒；非 admin 权限先于轮次；带对成功且不结束本轮
  for (const type of FOUR) {
    const f = await mkFault({ type });
    const g = await mkFault({ type });
    const sid = await seedStmt(f, 6, '开发乙', '这不是我的问题');
    await expectReject(`V4 ${type} 不带`, f.id, () => holdTo(f.id, adminTok, { reason: RS }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject(`V4 ${type} 带错`, f.id, () => holdTo(f.id, adminTok, { reason: RS, fault_id: f.faultId + 1000 }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject(`V4 ${type} null（有未结束轮，不当未带）`, f.id, () => holdTo(f.id, adminTok, { reason: RS, fault_id: null }), 400, 'VALIDATION');
    await expectReject(`V4 ${type} 别单的轮`, f.id, () => holdTo(f.id, adminTok, { reason: RS, fault_id: g.faultId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    for (const bad of (type === 'feature' ? BAD_FAULT_IDS : ['abc', 0])) {
      await expectReject(`V4 ${type} 非法 ${JSON.stringify(bad)}`, f.id, () => holdTo(f.id, adminTok, { reason: RS, fault_id: bad }), 400, 'VALIDATION');
    }
    // 权限先于轮次：bug 的操作人检查（非在册非 admin → NOT_AUTHORIZED_FOR_HOLD）、其余三类 roleGuard admin（NOT_AUTHORIZED_FOR_TRANSITION）
    const denyCode = type === 'bug' ? 'NOT_AUTHORIZED_FOR_HOLD' : 'NOT_AUTHORIZED_FOR_TRANSITION';
    for (const body of [{ reason: RS }, { reason: RS, fault_id: f.faultId + 1000 }, { reason: RS, fault_id: 'abc' }]) {
      await expectReject(`V4 ${type} 无权者 ${JSON.stringify(body.fault_id)}`, f.id, () => holdTo(f.id, userTok(14, '建单人14'), body), 403, denyCode);
    }
    if (type === 'bug') {
      // 在册开发有权暂缓：权限通过之后才轮到轮次检查
      await expectReject('V4 bug 在册开发不带 fault_id', f.id, () => holdTo(f.id, userTok(5, '开发甲'), { reason: RS }), 409, 'ONLINE_FAULT_ROUND_STALE');
    }
    // 带对：成功，主状态已暂缓，本轮不结束（整行不动）、表态保留
    const roundBefore = await roundRow(f.faultId);
    const stmtBefore = await stmtsOf(f.id);
    const tlBefore = (await tlAll(f.id)).length;
    const r = await holdTo(f.id, adminTok, { reason: RS, fault_id: type === 'improvement' ? String(f.faultId) : f.faultId });
    assert.strictEqual(r.status, 200, `V4 ${type}：带对应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await mainOf(f.id)).status, '已暂缓');
    assert.deepStrictEqual(await roundRow(f.faultId), roundBefore, `V4 ${type}：暂缓不结束本轮，轮次整行原样（outcome 仍为 NULL）`);
    assert.strictEqual(roundBefore.outcome, null);
    assert.deepStrictEqual(await stmtsOf(f.id), stmtBefore, `V4 ${type}：表态保留，整行原样`);
    assert.strictEqual(stmtBefore.length, 1);
    assert.strictEqual(stmtBefore[0].id, sid);
    const tl = await tlAll(f.id);
    assert.strictEqual(tl.length, tlBefore + 1, `V4 ${type}：时间线恰多一条`);
    assert.deepStrictEqual([tl[tl.length - 1].action_code, tl[tl.length - 1].from_status, tl[tl.length - 1].to_status, tl[tl.length - 1].summary, tl[tl.length - 1].payload_json],
      ['hold', '线上异常', '已暂缓', RS, null], `V4 ${type}：暂缓行 from 线上异常，summary 为原因，不带 payload`);
  }
  ok('[V4] 暂缓·有未结束轮（feature / improvement / bug / config 四类）：不带 / 带错 / 别单的轮 → 409 ROUND_STALE，null 与非法格式 → 400 VALIDATION；无权者（bug = NOT_AUTHORIZED_FOR_HOLD，其余三类 NOT_AUTHORIZED_FOR_TRANSITION）无论带什么 fault_id 都得 403；bug 在册开发过了权限才得 409；带对（数字或数字字符串）成功，轮次整行原样（不结束本轮）、表态整行保留、时间线恰多一条 hold 且不带 payload；被拒全零变化');

  // V5 暂缓·无未结束轮（对照）与旧页面场景
  {
    const p = await mkPlain();
    await expectReject('V5 普通单带 fault_id', p.id, () => holdTo(p.id, adminTok, { reason: RS, fault_id: 5 }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('V5 普通单带非法 fault_id', p.id, () => holdTo(p.id, adminTok, { reason: RS, fault_id: 'abc' }), 400, 'VALIDATION');
    const r = await holdTo(p.id, adminTok, { reason: RS });
    assert.strictEqual(r.status, 200, `V5：普通单不带 fault_id 照常暂缓，实得 ${r.status}`);
    const tl = await timelineOf(p.id, 'hold');
    assert.deepStrictEqual([tl.length, tl[0].from_status, tl[0].summary], [1, '开发中', RS]);
    const q = await mkPlain({ type: 'bug' });
    await expectReject('V5 普通单 fault_id = null', q.id, () => holdTo(q.id, adminTok, { reason: RS, fault_id: null }), 400, 'VALIDATION');
    assert.strictEqual((await holdTo(q.id, adminTok, { reason: RS })).status, 200, 'V5：普通单省略 fault_id 键照常暂缓');
    const f = await mkFaultE();
    assert.strictEqual((await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId })).status, 200);
    await expectReject('V5 旧页面：开始修复后带旧 fault_id 暂缓', f.id, () => holdTo(f.id, adminTok, { reason: RS, fault_id: f.faultId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    assert.strictEqual((await holdTo(f.id, adminTok, { reason: RS })).status, 200, 'V5：开始修复后不带 fault_id 暂缓照常');
    ok('[V5] 暂缓·无未结束轮：带 fault_id 409 ROUND_STALE（null 与非法格式 400 VALIDATION），省略键照常暂缓、from_status 为开发中；旧页面场景（已开始修复）带旧 fault_id 暂缓 409 且单子不变');
  }

  await probesUnchanged('V1–V5 段末');
  ok('[V5p] V1–V5 段末：恒真探针 P1–P22 与段前基线逐条全等（作废 / 暂缓流程没有造成新违反）');

  // V6 [645 M-1] 暂缓脏态 fail-closed：主状态是线上异常、却没有未结束轮（脏态，放在探针核对之后）→ 暂缓 409 HOLD_STATE_CONFLICT；
  //   作废是管理员处置脏单的出口，照常 200（没有可结案的轮，payload 为 NULL）；普通单（非线上异常、无轮）暂缓照常
  {
    const nWarn = C.loggedWarns.length;
    const f = await mkFault();
    await dropRound(f.faultId);
    assert.strictEqual((await mainOf(f.id)).status, '线上异常', 'V6：造脏态——主状态仍是线上异常');
    await expectReject('V6 脏态暂缓（只带 reason）', f.id, () => holdTo(f.id, adminTok, { reason: RS }), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
    await expectReject('V6 脏态暂缓（带已结案的旧 fault_id，同样先报冲突）', f.id, () => holdTo(f.id, adminTok, { reason: RS, fault_id: f.faultId }), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
    // [R2-V·预筛 LOW] 暂缓路径的提示语逐字钉死（与恢复路径的「无法恢复」区分；onlineFaultHoldConflict('hold') 传错动作会在这里判红）
    {
      const hr = await holdTo(f.id, adminTok, { reason: RS });
      assert.deepStrictEqual([hr.status, hr.body.code, hr.body.error], [409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT', '线上异常记录与本单状态不一致，无法暂缓，请联系平台管理员核查'], 'V6：脏态暂缓的提示语为暂缓路径原文（含「无法暂缓」）');
    }
    await expectReject('V6 脏态暂缓：无权者仍是 403（权限先于脏态检查）', f.id, () => holdTo(f.id, userTok(14, '建单人14'), { reason: RS }), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    assert.ok(C.loggedWarns.slice(nWarn).some(w => String(w).includes(`单 #${f.id}`) && String(w).includes('没有未结束异常轮')), 'V6：warn 日志记了单号');
    // 作废出口：同一脏态下管理员作废 200；轮次行原样（已是 voided，不被再次结案），payload 为 NULL
    const roundB = await roundRow(f.faultId);
    const rv = await voidTo(f.id, adminTok, { reason: RS });
    assert.strictEqual(rv.status, 200, `V6：脏态下管理员作废应 200，实得 ${rv.status} ${JSON.stringify(rv.body)}`);
    assert.strictEqual((await mainOf(f.id)).status, '已作废');
    assert.deepStrictEqual(await roundRow(f.faultId), roundB, 'V6：作废没有可结案的轮，轮次行原样');
    const tlv = await timelineOf(f.id, 'void');
    assert.deepStrictEqual([tlv.length, tlv[0].from_status, tlv[0].summary, tlv[0].payload_json], [1, '线上异常', RS, null], 'V6：作废行 summary 恰为原因、payload_json 为 NULL');
    // 对照：普通单（非线上异常、无轮）暂缓照常 200
    const p = await mkPlain();
    assert.strictEqual((await holdTo(p.id, adminTok, { reason: RS })).status, 200, 'V6 对照：普通单暂缓照常');
    ok('[V6] 暂缓脏态 fail-closed（645 M-1）：主状态线上异常而无未结束轮时，暂缓（带不带旧 fault_id）409 ONLINE_FAULT_HOLD_STATE_CONFLICT、warn 记单号、整单零变化，无权者仍 403；同一脏态下管理员作废 200（轮次行原样、作废行 payload 为 NULL）；对照：普通单暂缓照常 200');
  }

  // V7 [646 M-1] 暂缓的反向脏态：主状态不是线上异常（PEND G 型：开发中 / 处理中挂着未结束轮）→ 暂缓 409 HOLD_STATE_CONFLICT，先于 fault_id 核对
  //   （带对 / 带错 / 不带 fault_id 都是这个码）；无权者仍 403；零变化 + warn；同态管理员作废 200 并结案该轮（作废是出口）
  {
    for (const type of FOUR) {
      const nWarn = C.loggedWarns.length;
      const g = await mkPlain({ type });
      const gFault = await seedFault(g.id, 1);
      const st = (await mainOf(g.id)).status;
      assert.ok(st !== '线上异常', `V7 ${type}：造反向脏态——主状态 ${st} 不是线上异常、库里挂着未结束轮`);
      await expectReject(`V7 ${type} 反向脏态暂缓（带对 fault_id）`, g.id, () => holdTo(g.id, adminTok, { reason: RS, fault_id: gFault }), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
      await expectReject(`V7 ${type} 反向脏态暂缓（不带 fault_id，先于 ROUND_STALE）`, g.id, () => holdTo(g.id, adminTok, { reason: RS }), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
      await expectReject(`V7 ${type} 反向脏态暂缓（带错 fault_id，先于 ROUND_STALE）`, g.id, () => holdTo(g.id, adminTok, { reason: RS, fault_id: gFault + 1000 }), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
      // LOW-4：暂缓路径提示语对应「暂缓」（不是恢复路径的「无法恢复」）；同一个码
      const msgR = await holdTo(g.id, adminTok, { reason: RS, fault_id: gFault });
      assert.deepStrictEqual([msgR.status, msgR.body.code, msgR.body.error], [409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT', '线上异常记录与本单状态不一致，无法暂缓，请联系平台管理员核查'], `V7 ${type}：暂缓路径提示语`);
      const ws = C.loggedWarns.slice(nWarn).filter(w => String(w).includes(`单 #${g.id}`) && String(w).includes('反向脏态'));
      assert.strictEqual(ws.length, 4, `V7 ${type}：四次拒绝（含提示语核对那一次）各记一条 warn（单号 + 反向脏态），实得 ${ws.length}`);
      // 同态管理员作废：200，且该轮被结案为 voided（作废 summary 后缀 + payload）
      const rv = await voidTo(g.id, adminTok, { reason: RS, fault_id: gFault });
      assert.strictEqual(rv.status, 200, `V7 ${type}：反向脏态下管理员作废应 200，实得 ${rv.status} ${JSON.stringify(rv.body)}`);
      assert.strictEqual((await mainOf(g.id)).status, '已作废');
      const rd = await roundRow(gFault);
      assert.deepStrictEqual([rd.outcome, rd.outcome_by, rd.outcome_by_name, rd.outcome_note], ['voided', 1, '管理员', RS], `V7 ${type}：作废结案该轮`);
      const tl = await timelineOf(g.id, 'void');
      assert.deepStrictEqual([tl.length, tl[0].summary], [1, `${RS}｜线上异常第1轮随作废结束`], `V7 ${type}：作废行 summary 带结案后缀`);
      assert.deepStrictEqual(JSON.parse(tl[0].payload_json), { online_fault: { fault_id: gFault, seq: 1, outcome: 'voided' } }, `V7 ${type}：作废行 payload`);
    }
    // 无权者（建单人 14）先 403，拿不到冲突码
    const g2 = await mkPlain();
    await seedFault(g2.id, 1);
    await expectReject('V7 反向脏态暂缓：无权者仍 403', g2.id, () => holdTo(g2.id, userTok(14, '建单人14'), { reason: RS }), 403, 'NOT_AUTHORIZED_FOR_TRANSITION');
    ok('[V7] 暂缓反向脏态 fail-closed（646 M-1）：四类单主状态非线上异常却挂着未结束轮 → 暂缓（带对 / 带错 / 不带 fault_id）一律 409 ONLINE_FAULT_HOLD_STATE_CONFLICT、先于轮次核对、每次 warn 记单号、整单零变化；无权者仍 403；同态管理员作废 200 并结案该轮为 voided（summary 后缀与 payload 正确）');
  }
}

// ── [W1–W4] 作废同事务结束本轮 ──
async function sectionVoidClose() {
  const hooks = C.I.__testHooks;
  assert.ok(hooks && 'onlineFaultVoidAfterMainUpdateHook' in hooks, 'W：作废结案测试钩子已声明（SYS_TEST_HOOKS=1）');
  await probeSnapshot();

  // W1 四类单：线上异常态作废 → 轮 voided + 结束列 + 表态原样 + 时间线 summary 后缀；priorClosed 的第 2 轮
  for (const type of FOUR) {
    for (const prior of [false, true]) {
      const f = await mkFault({ type, priorClosed: prior });
      await seedStmt(f, 5, '开发甲', '我这里没问题');
      await seedStmt(f, 6, '开发乙', '这不是我的问题', { withdrawnAt: '2026-12-13 09:40:00', withdrawnReason: '开始修复（改判）' });
      const snapB = await ofSnap(f.id);
      const closedBefore = prior ? await roundRow(f.closedId) : null;
      const r = await voidTo(f.id, adminTok, { reason: `  ${RS}  `, fault_id: f.faultId });
      assert.strictEqual(r.status, 200, `W1 ${type}/${prior}：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
      assert.deepStrictEqual(r.body, { id: f.id, status: '已作废', action: 'void' });
      assert.strictEqual((await mainOf(f.id)).status, '已作废');
      const seq = prior ? 2 : 1;
      const rd = await roundRow(f.faultId);
      assert.deepStrictEqual([rd.seq, rd.outcome, rd.outcome_by, rd.outcome_by_name, rd.outcome_note], [seq, 'voided', 1, '管理员', RS], `W1 ${type}/${prior}：轮结案为 voided，结案人 = 作废的管理员，说明 = 作废原因（JS trim）`);
      assert.ok(rd.closed_at, `W1 ${type}/${prior}：closed_at 已写`);
      assert.deepStrictEqual({ ...rd, outcome: null, outcome_by: null, outcome_by_name: null, outcome_note: null, closed_at: null }, snapB.faults.find(x => x.id === f.faultId), `W1 ${type}/${prior}：除结案列外轮次整行不变`);
      if (prior) assert.deepStrictEqual(await roundRow(f.closedId), closedBefore, 'W1：更早已结束的第 1 轮原样');
      assert.deepStrictEqual(await stmtsOf(f.id), snapB.stmts, `W1 ${type}/${prior}：表态（含已撤回的）整行保留，不撤回、不删除`);
      const tl = await tlAll(f.id);
      assert.strictEqual(tl.length, snapB.timeline.length + 1, `W1 ${type}/${prior}：时间线恰多一条（不新增写点）`);
      const last = tl[tl.length - 1];
      assert.deepStrictEqual([last.event_type, last.action_code, last.from_status, last.to_status, last.summary],
        ['status_change', 'void', '线上异常', '已作废', `${RS}｜线上异常第${seq}轮随作废结束`], `W1 ${type}/${prior}：作废行 summary = 原因 + 「｜线上异常第${seq}轮随作废结束」`);
      assert.ok(typeof last.payload_json === 'string', `W1 ${type}/${prior}：结案的作废行带 payload_json`);
      assert.deepStrictEqual(JSON.parse(last.payload_json), { online_fault: { fault_id: f.faultId, seq, outcome: 'voided' } }, `W1 ${type}/${prior}：payload = { online_fault: { fault_id, seq, outcome: 'voided' } }（方案 :414）`);
      const after = await ofSnap(f.id);
      assert.deepStrictEqual([after.atts, after.roster, after.events, after.executors, after.files], [snapB.atts, snapB.roster, snapB.events, snapB.executors, snapB.files], `W1 ${type}/${prior}：截图 / 花名册 / 成员事件 / 执行人集合 / 磁盘不动`);
    }
  }
  ok('[W1] 作废结束本轮（四类单 × 第 1 轮 / 已有取消的第 2 轮）：轮 outcome=voided、结案人 = 管理员、说明 = 作废原因、closed_at 已写、其余列与更早的轮原样；表态（含已撤回的）整行保留；时间线恰多一条作废行，summary = 原因 +「｜线上异常第 N 轮随作废结束」（N = 该轮 seq），payload_json = { online_fault: { fault_id, seq, outcome: "voided" } }；花名册 / 成员事件 / 截图不动');

  // W2 已暂缓（来自线上异常）态作废：仍要轮次核对，同样结束本轮
  {
    const f = await mkFault();
    await seedStmt(f, 5, '开发甲', '我这里没问题');
    await holdVia(f);
    await expectReject('W2 暂缓态作废不带 fault_id', f.id, () => voidTo(f.id, adminTok, { reason: RS }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('W2 暂缓态作废带错 fault_id', f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: f.faultId + 1000 }), 409, 'ONLINE_FAULT_ROUND_STALE');
    const stmtB = await stmtsOf(f.id);
    const r = await voidTo(f.id, adminTok, { reason: RS, fault_id: f.faultId });
    assert.strictEqual(r.status, 200, `W2：${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await mainOf(f.id)).status, '已作废');
    const rd = await roundRow(f.faultId);
    assert.deepStrictEqual([rd.outcome, rd.outcome_by, rd.outcome_by_name], ['voided', 1, '管理员']);
    assert.deepStrictEqual(await stmtsOf(f.id), stmtB, 'W2：表态保留');
    const tl = await timelineOf(f.id, 'void');
    assert.deepStrictEqual([tl.length, tl[0].from_status, tl[0].to_status, tl[0].summary], [1, '已暂缓', '已作废', `${RS}｜线上异常第1轮随作废结束`]);
    assert.deepStrictEqual(JSON.parse(tl[0].payload_json), { online_fault: { fault_id: f.faultId, seq: 1, outcome: 'voided' } }, 'W2：暂缓态作废结案同样带 payload');
    ok('[W2] 已暂缓（来自线上异常，轮未结束）态作废：不带 / 带错 fault_id 409 零变化；带对成功，轮 voided、表态保留、作废行 from 已暂缓且 summary 带「第 1 轮随作废结束」');
  }

  // W3 结案 UPDATE 失败整笔回滚：钩子在主 UPDATE 之后、结案之前把该轮先结案 → 结案 UPDATE changes=0 → 409，主状态 / 时间线 / 轮次全部回滚
  {
    const f = await mkFault();
    await seedStmt(f, 5, '开发甲', '我这里没问题');
    let fired = 0;
    hooks.onlineFaultVoidAfterMainUpdateHook = async ({ issueId, faultId, seq }) => {
      fired++;
      assert.deepStrictEqual([issueId, faultId, seq], [f.id, f.faultId, 1], 'W3：钩子入参');
      assert.strictEqual((await C.get('SELECT status FROM sys_issues WHERE id = ?', [f.id])).status, '已作废', 'W3：钩子触发时主状态 UPDATE 已落（事务内）');
      await C.run(`UPDATE sys_issue_online_faults SET outcome = 'excluded', outcome_by = 1, outcome_by_name = '管理员', closed_at = datetime('now','localtime') WHERE id = ?`, [faultId]);
    };
    try {
      await expectReject('W3 结案 UPDATE 命中 0 行', f.id, () => voidTo(f.id, adminTok, { reason: RS, fault_id: f.faultId }), 409, 'ONLINE_FAULT_ROUND_STALE');
      assert.strictEqual(fired, 1, 'W3：钩子恰触发一次');
      const m = await mainOf(f.id);
      assert.strictEqual(m.status, '线上异常', 'W3：主状态回滚到线上异常');
      assert.strictEqual((await roundRow(f.faultId)).outcome, null, 'W3：钩子里的结案随回滚还原，轮仍未结束');
      assert.strictEqual((await timelineOf(f.id, 'void')).length, 0, 'W3：没有作废时间线');
    } finally { hooks.onlineFaultVoidAfterMainUpdateHook = null; }
    // 钩子撤掉后同一单可以正常作废（事务锁已释放、没有残留事务）
    assert.strictEqual((await voidTo(f.id, adminTok, { reason: RS, fault_id: f.faultId })).status, 200, 'W3：钩子撤掉后同一单正常作废');
    ok('[W3] 结案 UPDATE 命中 0 行（钩子在主 UPDATE 之后先把该轮结案）→ 409 ONLINE_FAULT_ROUND_STALE，整笔回滚：主状态仍是线上异常、钩子写的结案随回滚还原、没有作废时间线、整张单零变化；钩子撤掉后同一单正常作废');
  }

  // W4 无未结束轮的作废不触发结案（钩子不应被调用）
  {
    const p = await mkPlain();
    let fired = 0;
    hooks.onlineFaultVoidAfterMainUpdateHook = async () => { fired++; };
    try { assert.strictEqual((await voidTo(p.id, adminTok, { reason: RS })).status, 200); } finally { hooks.onlineFaultVoidAfterMainUpdateHook = null; }
    assert.strictEqual(fired, 0, 'W4：没有未结束轮时不进结案分支');
    assert.strictEqual((await timelineOf(p.id, 'void'))[0].payload_json, null, 'W4：没有未结束轮的作废 payload_json 保持 NULL');
    ok('[W4] 普通单（无未结束轮）作废不进结案分支（结案钩子 0 次触发），作废行 payload_json 保持 NULL');
  }

  await probesUnchanged('W1–W4 段末');
  ok('[W4p] W1–W4 段末：恒真探针 P1–P22 与段前基线逐条全等');
}

// ── [X1–X10] 恢复：双源核对 + 轮次核对 + 负责人库值 + routeKind ──
const SYSTEM_ACTOR = require('../routes/sys-iteration/expiry-sweep').SYSTEM_ACTOR;
const GUARD = require('../routes/sys-iteration/status-transition-guard');
const resumeBody = (f, extra) => ({ reason: '恢复', ...(f && f.faultId ? { fault_id: f.faultId } : {}), ...(extra || {}) });
const warnsSince = (n) => C.loggedWarns.slice(n);

async function sectionResume() {
  await probeSnapshot();

  // X1 两源一致：异常来源暂缓 → 恢复到线上异常（四类单）；轮不变、表态保留；普通暂缓 → 原逻辑
  for (const type of FOUR) {
    const f = await mkFault({ type });
    const sid = await seedStmt(f, 5, '开发甲', '我这里没问题');
    await holdVia(f);
    const roundB = await roundRow(f.faultId);
    const stmtB = await stmtsOf(f.id);
    const mainB = await fullMain(f.id);
    const r = await resumeTo(f.id, adminTok, resumeBody(f));
    assert.strictEqual(r.status, 200, `X1 ${type}：应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(r.body, { id: f.id, status: '线上异常' }, `X1 ${type}：响应体（无降级字段）`);
    const m = await fullMain(f.id);
    assert.strictEqual(m.status, '线上异常');
    assert.deepStrictEqual(diffKeys(mainB, m), ['status'], `X1 ${type}：主表只变状态（负责人等不动）`);
    assert.deepStrictEqual(await roundRow(f.faultId), roundB, `X1 ${type}：异常轮整行不变（仍是同一轮、未结束）`);
    assert.deepStrictEqual(await stmtsOf(f.id), stmtB, `X1 ${type}：表态保留`);
    assert.strictEqual(stmtB[0].id, sid);
    const tl = await tlAll(f.id);
    const last = tl[tl.length - 1];
    assert.deepStrictEqual([last.action_code, last.from_status, last.to_status, last.summary], ['resume', '已暂缓', '线上异常', '恢复到「线上异常」｜原因：恢复'], `X1 ${type}：恢复行`);
    assert.strictEqual((await roundsOf(f.id)).length, 1, `X1 ${type}：没有新开轮`);
  }
  // 都不指向线上异常：原逻辑（feature 开发中 / bug 处理中）
  for (const type of ['feature', 'bug']) {
    const p = await mkPlain({ type });
    await holdVia(p);
    const r = await resumeTo(p.id, adminTok, { reason: '恢复' });
    assert.strictEqual(r.status, 200, `X1 ${type} 普通暂缓：${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.status, FIX_TARGET[type], `X1 ${type} 普通暂缓恢复到原状态`);
  }
  ok('[X1] 两源一致：异常来源的暂缓（四类单）经 hold + resume 端点恢复到线上异常——响应体无降级字段、主表只变状态、异常轮整行不变（同一轮未结束）、表态保留、恢复行 from 已暂缓 to 线上异常；都不指向线上异常的普通暂缓走原逻辑（feature 回开发中 / bug 回处理中）');
  await probesUnchanged('X1 段末（之后的用例会刻意造脏态，所以探针只在这里核对）');
  ok('[X1p] X1 段末：恒真探针 P1–P22 与段前基线逐条全等（异常来源暂缓 / 恢复的干净流程没有造成新违反）');

  // X2 只有异常轮（锚点来自别的状态）→ 冲突，带 / 不带 fault_id 都是冲突码（先于轮次核对），零变化，warn 记单号 / fault_id
  {
    const p = await mkPlain();
    await holdVia(p);
    const fid = await seedFault(p.id, 1);   // 暂缓后又出现一条未结束轮：来源① 有、来源② 无
    for (const body of [{ reason: '恢复' }, { reason: '恢复', fault_id: fid }, { reason: '恢复', fault_id: fid + 1000 }]) {
      const w0 = C.loggedWarns.length;
      await expectReject(`X2 只有异常轮 ${JSON.stringify(body.fault_id)}`, p.id, () => resumeTo(p.id, adminTok, body), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
      const w = warnsSince(w0).filter(x => x.includes('恢复线上异常来源暂缓失败'));
      assert.strictEqual(w.length, 1, 'X2：恰一条 warn');
      assert.ok(w[0].includes(`#${p.id}`) && w[0].includes(`#${fid}`), `X2：warn 记单号与 fault_id：${w[0]}`);
    }
    // LOW-4：恢复路径提示语保持原文案（与暂缓路径的「无法暂缓」区分）
    const rm = await resumeTo(p.id, adminTok, { reason: '恢复' });
    assert.deepStrictEqual([rm.status, rm.body.code, rm.body.error], [409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT', '线上异常记录与暂缓记录不一致，无法恢复，请联系平台管理员核查'], 'X2：恢复路径提示语原文案不变');
    ok('[X2] 只有异常轮（暂缓锚点来自开发中、本单却有一条未结束轮）：恢复（不带 / 带对 / 带错 fault_id）一律 409 ONLINE_FAULT_HOLD_STATE_CONFLICT 零变化，先于轮次核对；warn 恰一条且记单号与 fault_id');
  }

  // X3 只有暂缓记录（P19：异常来源暂缓仍在、未结束轮已丢）→ 冲突，不是 ROUND_STALE / TARGET_INVALID
  {
    const f = await mkFault();
    await holdVia(f);
    await dropRound(f.faultId);
    const anchor = await C.get(`SELECT id FROM sys_issue_timeline WHERE issue_id = ? AND action_code = 'hold' ORDER BY id DESC LIMIT 1`, [f.id]);
    for (const body of [{ reason: '恢复' }, { reason: '恢复', fault_id: f.faultId }]) {
      const w0 = C.loggedWarns.length;
      await expectReject(`X3 只有暂缓记录 ${JSON.stringify(body.fault_id)}`, f.id, () => resumeTo(f.id, adminTok, body), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
      const w = warnsSince(w0).filter(x => x.includes('恢复线上异常来源暂缓失败'));
      assert.strictEqual(w.length, 1);
      assert.ok(w[0].includes(`#${f.id}`) && w[0].includes(`锚点 #${anchor.id}`) && w[0].includes('未结束异常轮 无'), `X3：warn 记单号、锚点 id、无未结束轮：${w[0]}`);
    }
    ok('[X3] 只有暂缓记录（锚点 from 线上异常，但未结束轮已丢，P19 补位）：恢复一律 409 ONLINE_FAULT_HOLD_STATE_CONFLICT 零变化（不是 ROUND_STALE / RESUME_TARGET_INVALID）；warn 记单号与锚点 id');
  }

  // X4 D1：有未结束轮 + 暂缓记录证明不了来源（锚点缺失 / 取不到暂缓前状态 / 锚点错轮）→ 冲突码先于原有两码；无未结束轮 → 原有两码（对照）
  {
    const dirty = {
      '锚点缺失': { fix: (id) => C.run(`DELETE FROM sys_issue_timeline WHERE issue_id = ? AND action_code = 'hold'`, [id]), reason: 'no_anchor', plainCode: 'RESUME_NO_PRIOR_STATUS' },
      '取不到暂缓前状态': { fix: (id) => C.run(`UPDATE sys_issue_timeline SET from_status = NULL WHERE issue_id = ? AND action_code = 'hold'`, [id]), reason: 'empty_prior', plainCode: 'RESUME_NO_PRIOR_STATUS' },
      '锚点错轮': { fix: (id) => C.run(`INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, summary, action_code, operator_id, operator_name)
        VALUES (?, 'status_change', '已暂缓', '开发中', '脏数据：暂缓后又有状态变化', 'x_dirty', 1, '管理员')`, [id]), reason: 'anchor_mismatch', plainCode: 'RESUME_HOLD_ANCHOR_MISMATCH' },
    };
    for (const [name, d] of Object.entries(dirty)) {
      // 有未结束轮
      const f = await mkFault();
      await holdVia(f);
      await d.fix(f.id);
      for (const body of [{ reason: '恢复' }, { reason: '恢复', fault_id: f.faultId }]) {
        const w0 = C.loggedWarns.length;
        await expectReject(`X4 有未结束轮 + ${name} ${JSON.stringify(body.fault_id)}`, f.id, () => resumeTo(f.id, adminTok, body), 409, 'ONLINE_FAULT_HOLD_STATE_CONFLICT');
        const w = warnsSince(w0).filter(x => x.includes('恢复线上异常来源暂缓失败'));
        assert.strictEqual(w.length, 1);
        assert.ok(w[0].includes(`#${f.id}`) && w[0].includes(`#${f.faultId}`) && w[0].includes(`reason=${d.reason}`), `X4 ${name}：warn 记单号 / fault_id / holdSource.reason：${w[0]}`);
      }
      // 对照：无未结束轮的普通暂缓，同样的脏态仍报原有两码；带一个过期 fault_id 也一样（原有错误码先于轮次核对）
      const p = await mkPlain();
      await holdVia(p);
      await d.fix(p.id);
      for (const body of [{ reason: '恢复' }, { reason: '恢复', fault_id: 987654 }]) {
        await expectReject(`X4 对照 无未结束轮 + ${name} ${JSON.stringify(body.fault_id)}`, p.id, () => resumeTo(p.id, adminTok, body), 409, d.plainCode);
      }
    }
    ok('[X4] D1：有未结束轮 + 暂缓记录证明不了来源（锚点缺失 no_anchor / 取不到暂缓前状态 empty_prior / 锚点错轮 anchor_mismatch）→ 409 ONLINE_FAULT_HOLD_STATE_CONFLICT，先于 RESUME_NO_PRIOR_STATUS / RESUME_HOLD_ANCHOR_MISMATCH，warn 记 holdSource.reason；无未结束轮的普通暂缓同样脏态仍报原有两码（带过期 fault_id 也一样，原有码先于轮次核对）');
  }

  // X5 无权者：恢复异常来源的暂缓得通用 403 NOT_AUTHORIZED_FOR_RESUME，不泄露新错误码（含脏态与过期 fault_id）
  {
    const f = await mkFault();
    await holdVia(f);
    const g = await mkFault();
    await holdVia(g);
    await dropRound(g.faultId);   // 脏态：P19
    for (const uid of [14, 5, 11]) {
      for (const [iss, body] of [[f, { reason: '恢复', fault_id: f.faultId }], [f, { reason: '恢复' }], [f, { reason: '恢复', fault_id: 'abc' }], [g, { reason: '恢复' }]]) {
        await expectReject(`X5 用户 ${uid}`, iss.id, () => resumeTo(iss.id, userTok(uid), body), 403, 'NOT_AUTHORIZED_FOR_RESUME');
      }
    }
    ok('[X5] 无权者（建单人 14 / 在册开发 5 / 无关用户 11）恢复异常来源的暂缓（正常态、不带 / 非法 fault_id、脏态 P19）一律通用 403 NOT_AUTHORIZED_FOR_RESUME，拿不到 HOLD_STATE_CONFLICT / ROUND_STALE / VALIDATION，零变化');
  }

  // X6 自动暂缓来源的恢复行为不变：建单人可恢复到待验证；带 fault_id（无未结束轮）仍按轮次核对 409
  {
    const mkAuto = async () => {
      const id = await mkIssue('feature', '已暂缓');
      await C.run(`UPDATE sys_issues SET created_by = 14, created_by_name = '建单人14', assigned_to = 5, assigned_to_name = '开发甲' WHERE id = ?`, [id]);
      await mkMember(id, 5, '开发甲', 'code_submitted');
      await C.run(`INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, summary, action_code, operator_id, operator_name)
        VALUES (?, 'status_change', '待验证', '已暂缓', '待验证超过 7 天，系统自动暂缓', 'hold', ?, '系统')`, [id, SYSTEM_ACTOR.id]);
      return id;
    };
    const a = await mkAuto();
    await expectReject('X6 自动暂缓来源带 fault_id', a, () => resumeTo(a, adminTok, { reason: '恢复', fault_id: 7 }), 409, 'ONLINE_FAULT_ROUND_STALE');
    await expectReject('X6 无关用户', a, () => resumeTo(a, userTok(11), { reason: '恢复' }), 403, 'NOT_AUTHORIZED_FOR_RESUME');
    const r = await resumeTo(a, userTok(14, '建单人14'), { reason: '恢复' });
    assert.strictEqual(r.status, 200, `X6：建单人恢复自动暂缓，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.status, '待验证', 'X6：恢复到暂缓前的待验证（花名册全完成不降级）');
    const b = await mkAuto();
    assert.strictEqual((await resumeTo(b, adminTok, { reason: '恢复' })).body.status, '待验证', 'X6：admin 也可恢复');
    ok('[X6] 自动暂缓来源的恢复行为不变：建单人恢复到待验证 200（admin 同）、无关用户 403 NOT_AUTHORIZED_FOR_RESUME；无未结束轮时带 fault_id 仍 409 ROUND_STALE（对照）');
  }

  // X7 跨轮迟到的恢复三例 + 同一轮暂缓两次
  {
    // (a) 旧异常请求命中新一轮暂缓
    const a = await mkFault({ priorClosed: true });
    await holdVia(a);
    await expectReject('X7a 旧异常请求命中新一轮暂缓', a.id, () => resumeTo(a.id, adminTok, { reason: '恢复', fault_id: a.closedId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    // (b) 旧异常请求命中普通暂缓（无未结束轮）
    const b = await mkPlain();
    await holdVia(b);
    await expectReject('X7b 旧异常请求命中普通暂缓', b.id, () => resumeTo(b.id, adminTok, { reason: '恢复', fault_id: a.closedId }), 409, 'ONLINE_FAULT_ROUND_STALE');
    // (c) 旧普通请求（不带 fault_id）命中异常暂缓
    const c = await mkFault();
    await holdVia(c);
    await expectReject('X7c 旧普通请求命中异常暂缓', c.id, () => resumeTo(c.id, adminTok, { reason: '恢复' }), 409, 'ONLINE_FAULT_ROUND_STALE');
    // 非法格式：双源一致之后才解析，400
    await expectReject('X7 非法 fault_id', c.id, () => resumeTo(c.id, adminTok, { reason: '恢复', fault_id: 'abc' }), 400, 'VALIDATION');
    await expectReject('X7 非法 fault_id（普通暂缓）', b.id, () => resumeTo(b.id, adminTok, { reason: '恢复', fault_id: 0 }), 400, 'VALIDATION');
    // fault_id = null 不当未带（方案 :411）：有未结束轮（异常暂缓）与无未结束轮（普通暂缓）都是 400 VALIDATION、零变化
    await expectReject('X7 fault_id = null（异常暂缓，有未结束轮）', c.id, () => resumeTo(c.id, adminTok, { reason: '恢复', fault_id: null }), 400, 'VALIDATION');
    await expectReject('X7 fault_id = null（普通暂缓，无未结束轮）', b.id, () => resumeTo(b.id, adminTok, { reason: '恢复', fault_id: null }), 400, 'VALIDATION');
    // 对照：带对 / 不带分别照常成功
    assert.strictEqual((await resumeTo(a.id, adminTok, { reason: '恢复', fault_id: a.faultId })).body.status, '线上异常', 'X7：带对的新轮 id 成功');
    assert.strictEqual((await resumeTo(b.id, adminTok, { reason: '恢复' })).body.status, '开发中', 'X7：普通暂缓不带 fault_id 成功');
    // 省略 fault_id 键才算未带：普通暂缓成功（null 的拒绝见上）
    const b2 = await mkPlain();
    await holdVia(b2);
    assert.strictEqual((await resumeTo(b2.id, adminTok, { reason: '恢复' })).body.status, '开发中', 'X7：省略键当未带');
    // 同一轮暂缓两次，旧页面带同一 fault_id 恢复照常成功
    const d = await mkFault();
    for (let i = 0; i < 2; i++) {
      await holdVia(d);
      const r = await resumeTo(d.id, adminTok, { reason: '恢复', fault_id: d.faultId });
      assert.strictEqual(r.status, 200, `X7d 第 ${i + 1} 次：${r.status} ${JSON.stringify(r.body)}`);
      assert.strictEqual(r.body.status, '线上异常');
    }
    assert.strictEqual((await roundsOf(d.id)).length, 1);
    assert.strictEqual((await roundRow(d.faultId)).outcome, null);
    assert.strictEqual((await timelineOf(d.id, 'hold')).length, 2);
    assert.strictEqual((await timelineOf(d.id, 'resume')).length, 2);
    ok('[X7] 跨轮迟到的恢复：旧异常请求命中新一轮暂缓 / 旧异常请求命中普通暂缓 / 旧普通请求命中异常暂缓，三例都 409 ROUND_STALE 零变化；非法 fault_id 与 fault_id = null（异常暂缓 / 普通暂缓两种）400 VALIDATION 零变化；带对新轮 id、普通暂缓省略键照常成功；同一轮暂缓两次，旧页面带同一 fault_id 恢复两次都成功（同一轮、不新开）');
  }

  // X8 负责人只认库值：恢复到线上异常时主行 assigned_to 为空，伪造请求体里的 assigned_to 也不行；库值有效时请求体无关；其余目标态的请求体分支不动
  {
    const f = await mkFault();
    await holdVia(f);
    await C.run('UPDATE sys_issues SET assigned_to = NULL, assigned_to_name = NULL WHERE id = ?', [f.id]);
    for (const forged of [5, '5', 99]) {
      await expectReject(`X8 库值为空 + 伪造 assigned_to=${JSON.stringify(forged)}`, f.id, () => resumeTo(f.id, adminTok, resumeBody(f, { assigned_to: forged })), 409, 'NO_ASSIGNEE_FOR_DEV_STATE');
    }
    await expectReject('X8 库值为空 + 不带 assigned_to', f.id, () => resumeTo(f.id, adminTok, resumeBody(f)), 409, 'NO_ASSIGNEE_FOR_DEV_STATE');
    // 库值 0 / 负数同样不算
    for (const bad of [0, -3]) {
      await C.run('UPDATE sys_issues SET assigned_to = ? WHERE id = ?', [bad, f.id]);
      await expectReject(`X8 库值=${bad}`, f.id, () => resumeTo(f.id, adminTok, resumeBody(f, { assigned_to: 5 })), 409, 'NO_ASSIGNEE_FOR_DEV_STATE');
    }
    // 对照：库值有效时，请求体带不带、带什么都不影响
    const g = await mkFault();
    await holdVia(g);
    assert.strictEqual((await resumeTo(g.id, adminTok, resumeBody(g))).body.status, '线上异常', 'X8：库值有效、不带 assigned_to 成功');
    await holdVia(g);
    assert.strictEqual((await resumeTo(g.id, adminTok, resumeBody(g, { assigned_to: 99 }))).body.status, '线上异常', 'X8：库值有效、带任意 assigned_to 也成功');
    assert.strictEqual((await fullMain(g.id)).assigned_to, 5, 'X8：负责人原样（恢复不写 assigned_to）');
    // 对照：其余目标态（恢复到开发中）请求体分支本期不动——库值为空时请求体带正整数仍能过门禁
    const p = await mkPlain();
    await holdVia(p);
    await C.run('UPDATE sys_issues SET assigned_to = NULL, assigned_to_name = NULL WHERE id = ?', [p.id]);
    const rp = await resumeTo(p.id, adminTok, { reason: '恢复', assigned_to: 5 });
    assert.strictEqual(rp.status, 200, `X8 其余目标态：请求体分支不动，实得 ${rp.status} ${JSON.stringify(rp.body)}`);
    assert.strictEqual(rp.body.status, '开发中');
    ok('[X8] 负责人库值（D2）：恢复到线上异常时主行 assigned_to 为空 / 0 / 负数，伪造请求体 assigned_to（5 / "5" / 99）一律 409 NO_ASSIGNEE_FOR_DEV_STATE 零变化；库值有效时请求体带不带都成功、负责人原样；对照：恢复到开发中（其余目标态）请求体分支本期不动');
  }

  // X9 routeKind 与守卫：恢复到线上异常经 ONLINE_FAULT 路由；ADMIN_TRANSITION 恢复到线上异常仍被守卫显式拒绝（按消息区分）
  {
    const errOf = (p) => { try { GUARD.assertMainStatusTransition(p); return null; } catch (e) { return e; } };
    const base = { action: 'resume', actionKind: null, issueType: 'feature', before: '已暂缓', after: '线上异常', rosterActiveCount: 2, rosterAllComplete: true };
    const eAdmin = errOf({ ...base, routeKind: 'ADMIN_TRANSITION' });
    assert.ok(eAdmin && eAdmin.httpStatus === 409 && eAdmin.message.includes('管理员流转不得恢复到线上异常'), `X9：ADMIN_TRANSITION 恢复到线上异常应被显式拒绝（命中该条消息），实得 ${eAdmin && eAdmin.message}`);
    assert.strictEqual(errOf({ ...base, routeKind: 'ONLINE_FAULT' }), null, 'X9：ONLINE_FAULT 路由放行 resume 已暂缓 → 线上异常');
    const eRoster = errOf({ ...base, routeKind: 'ONLINE_FAULT', rosterAllComplete: false });
    assert.ok(eRoster && eRoster.httpStatus === 400 && eRoster.message.includes('进入线上异常'), `X9：进入线上异常的族门：${eRoster && eRoster.message}`);
    // 端到端（方案 :234）：恢复到线上异常的花名册自检在引擎里先于守卫——暂缓期花名册被写脏（出现 pending）/ 在册清零 → 409 ONLINE_FAULT_ROSTER_INVALID，零变化
    const f = await mkFault();
    await holdVia(f);
    await mkMember(f.id, 8, '开发丙', 'pending');
    await expectReject('X9 暂缓期花名册被写脏（有 pending）', f.id, () => resumeTo(f.id, adminTok, resumeBody(f)), 409, 'ONLINE_FAULT_ROSTER_INVALID');
    // 零在册：把在册行全部软删
    const z = await mkFault();
    await holdVia(z);
    await C.run(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE issue_id = ? AND removed_at IS NULL`, [z.id]);
    assert.strictEqual((await liveRoster(z.id)).length, 0, 'X9：在册已清零');
    await expectReject('X9 暂缓期在册清零', z.id, () => resumeTo(z.id, adminTok, resumeBody(z)), 409, 'ONLINE_FAULT_ROSTER_INVALID');
    // 对照：普通暂缓（目标开发中）不查这一项——在册清零走原有的守卫 DEV 族进入门，400 GATE_INVARIANT（不是 ROSTER_INVALID），整单零变化
    const pz = await mkPlain();
    await holdVia(pz);
    await C.run(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE issue_id = ? AND removed_at IS NULL`, [pz.id]);
    await expectReject('X9 对照：普通暂缓恢复到开发中 + 在册清零', pz.id, () => resumeTo(pz.id, adminTok, { reason: '恢复' }), 400, 'GATE_INVARIANT');   // 原行为：guard DEV 族进入门「在册成员数≥1」，不是线上异常的 ROSTER_INVALID
    ok('[X9] routeKind：直接调守卫——ADMIN_TRANSITION + resume → 线上异常被显式拒绝（409，消息「管理员流转不得恢复到线上异常」，与第②层白名单消息可区分）；ONLINE_FAULT 路由放行同一条边、花名册不满足时族门 400（第二道防线保留）；端到端：暂缓期花名册被写脏（出现 pending）/ 在册清零的恢复被引擎自检拒绝（409 ONLINE_FAULT_ROSTER_INVALID，方案 :234）零变化；对照：目标开发中的普通暂缓恢复在册清零不走该自检，由守卫 DEV 族进入门拒绝（400 GATE_INVARIANT，零变化）');
  }

}

// ═══════════════════════════════════════════════════════════════════════════
// [R2e] 详情 online_fault 块 / 「待我处理」投影列 / 删除级联与审计快照 / OA 与手动通知开发的状态集合
// ═══════════════════════════════════════════════════════════════════════════

const detailTo = (id, tok) => call('GET', `/api/sys-issues/${id}`, tok);
const CAP_KEYS = ['can_report', 'can_cancel', 'can_state', 'can_fix', 'can_fix_with_assignees'];
const bitsOf = (...on) => Object.fromEntries(CAP_KEYS.map(k => [k, on.includes(k)]));
async function ofDetail(id, tok, label) {
  const r = await detailTo(id, tok);
  assert.strictEqual(r.status, 200, `${label}：详情应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
  assert.ok(r.body.online_fault && typeof r.body.online_fault === 'object', `${label}：详情应带 online_fault 块`);
  return r.body.online_fault;
}
const SHOT_KEYS = ['created_at', 'file_size', 'id', 'mime_type', 'original_name'];

// ── [Q] 详情 online_fault ──
async function sectionDetail() {
  // Q1 两轮结束后各轮内容归属正确（方案 :445）：第 1 轮表态 5 + 截图一，第 2 轮表态 6 + 截图二；快照与结案列逐轮正确，截图只给展示列（不含落盘名）
  {
    const rel = await mkRelease('已发布', 'normal', 'REL-Q1');
    const iss = await mkOnline({ releaseId: rel });
    const r1 = await reportTo(iss.id, creatorTok(), { symptom: '第一轮：页面白屏', expected_fault_count: '0' }, [{ name: 'q1-round1.png', type: 'image/png', data: PNG('q1a') }]);
    assert.strictEqual(r1.status, 200, `Q1 登记第 1 轮 ${JSON.stringify(r1.body)}`);
    assert.strictEqual((await stateTo(iss.id, userTok(5, '开发甲'), r1.body.fault_id, '一轮说明：开发甲')).status, 200);
    assert.strictEqual((await cancelTo(iss.id, creatorTok(), r1.body.fault_id, '一轮误报')).status, 200);
    const r2 = await reportTo(iss.id, creatorTok(), { symptom: '第二轮：数据错位', expected_fault_count: '1' }, [{ name: 'q1-round2.png', type: 'image/png', data: PNG('q1b') }]);
    assert.strictEqual(r2.status, 200, `Q1 登记第 2 轮 ${JSON.stringify(r2.body)}`);
    assert.strictEqual((await stateTo(iss.id, userTok(6, '开发乙'), r2.body.fault_id, '二轮说明：开发乙')).status, 200);
    // 中途：第 2 轮未结束时详情的 open_fault_id 与能力位
    const mid = await ofDetail(iss.id, adminTok, 'Q1 中途');
    assert.deepStrictEqual([mid.total_count, mid.open_fault_id, mid.rounds.length], [2, r2.body.fault_id, 2], 'Q1 中途：共 2 轮、未结束轮 = 第 2 轮');
    assert.strictEqual((await cancelTo(iss.id, adminTok, r2.body.fault_id, '二轮误报')).status, 200);
    const d = await ofDetail(iss.id, adminTok, 'Q1 末态');
    assert.deepStrictEqual([d.total_count, d.open_fault_id, d.rounds.length], [2, null, 2], 'Q1：两轮都结束 → open_fault_id = null');
    const [a, b] = d.rounds;
    assert.deepStrictEqual([a.id, a.seq, a.symptom, a.outcome, a.outcome_by, a.outcome_by_name, a.outcome_note, !!a.closed_at],
      [r1.body.fault_id, 1, '第一轮：页面白屏', 'cancelled', 14, '建单人14', '一轮误报', true], 'Q1 第 1 轮：内容与结案列');
    assert.deepStrictEqual([b.id, b.seq, b.symptom, b.outcome, b.outcome_by, b.outcome_by_name, b.outcome_note, !!b.closed_at],
      [r2.body.fault_id, 2, '第二轮：数据错位', 'cancelled', 1, '管理员', '二轮误报', true], 'Q1 第 2 轮：内容与结案列');
    for (const x of d.rounds) {
      assert.deepStrictEqual([x.reported_by, x.reported_by_name, x.reported_on_behalf, x.last_release_id, x.last_release_no, x.last_release_kind, x.last_released_at, x.last_online_source_kind],
        [14, '建单人14', 0, rel, 'REL-Q1', 'normal', '2026-12-10 10:00:00', 'release_publish'], `Q1 第 ${x.seq} 轮：登记人与当次上线快照`);
      assert.ok(x.reported_at, `Q1 第 ${x.seq} 轮：登记时间`);
    }
    assert.deepStrictEqual(a.statements.map(s => [s.user_id, s.user_name, s.note, s.withdrawn_at, s.withdrawn_reason]), [[5, '开发甲', '一轮说明：开发甲', null, null]], 'Q1：第 1 轮只有开发甲的表态');
    assert.deepStrictEqual(b.statements.map(s => [s.user_id, s.user_name, s.note, s.withdrawn_at, s.withdrawn_reason]), [[6, '开发乙', '二轮说明：开发乙', null, null]], 'Q1：第 2 轮只有开发乙的表态');
    assert.deepStrictEqual(a.screenshots.map(s => s.original_name), ['q1-round1.png'], 'Q1：第 1 轮截图只有q1-round1.png');
    assert.deepStrictEqual(b.screenshots.map(s => s.original_name), ['q1-round2.png'], 'Q1：第 2 轮截图只有q1-round2.png');
    for (const s of [...a.screenshots, ...b.screenshots]) {
      assert.deepStrictEqual(Object.keys(s).sort(), SHOT_KEYS, 'Q1：截图元数据只有展示列（不外发落盘名 file_name）');
      assert.ok(s.id > 0 && s.file_size > 0 && s.mime_type === 'image/png' && s.created_at);
    }
    // 两轮都结束、单据回到已上线：能力位只剩登记
    assert.deepStrictEqual(d.capabilities, bitsOf('can_report'), 'Q1 末态：admin 的能力位只有 can_report');
    ok('[Q1] 详情 online_fault：两轮结束后各轮内容归属正确（症状 / 结案列 / 登记人 / 当次上线快照 / 表态 / 截图各归各轮）、中途 open_fault_id 指向未结束轮、截图只给展示列不含落盘名');
  }

  // Q2 截图元数据的读权限（下载端点同一句：建单人 ∨ sysCanReadIssueAttachments）；轮次与表态对所有能看到详情的人可见
  {
    const only = await mkOnline({ assigned: 14 });   // 建单人 14 兼负责人（详情可见），不在花名册
    const rq = await reportTo(only.id, creatorTok(), { symptom: '建单人才看得到截图' }, [{ name: 'q2-creator-only.png', type: 'image/png', data: PNG('q2a') }]);
    assert.strictEqual(rq.status, 200);
    const cr = await ofDetail(only.id, creatorTok(), 'Q2 建单人');
    assert.deepStrictEqual(cr.rounds[0].screenshots.map(s => s.original_name), ['q2-creator-only.png'], 'Q2：建单人不在花名册、不是 admin，仍能看到自己登记的截图（建单人分支）');
    assert.deepStrictEqual((await ofDetail(only.id, userTok(5, '开发甲'), 'Q2 在册开发')).rounds[0].screenshots.length, 1, 'Q2：在册开发（附件读权）能看到截图');
    assert.deepStrictEqual((await ofDetail(only.id, adminTok, 'Q2 admin')).rounds[0].screenshots.length, 1, 'Q2：admin 能看到截图');
    // 无关的人：负责人是 10（详情可见），不是建单人、不在花名册、不是 admin / 受理人 / 对接人 / 执行人
    const other = await mkOnline({ assigned: 10 });
    const ro = await reportTo(other.id, creatorTok(), { symptom: '无关的人看不到截图' }, [{ name: 'q2-hidden-from-others.png', type: 'image/png', data: PNG('q2b') }]);
    assert.strictEqual(ro.status, 200);
    assert.strictEqual((await stateTo(other.id, userTok(5, '开发甲'), ro.body.fault_id, '开发甲已看过')).status, 200);
    const un = await ofDetail(other.id, userTok(10, '开发丁'), 'Q2 无关的人');
    assert.deepStrictEqual([un.total_count, un.open_fault_id, un.rounds.length], [1, ro.body.fault_id, 1], 'Q2：无关的人仍看得到轮次');
    assert.strictEqual(un.rounds[0].symptom, '无关的人看不到截图');
    assert.deepStrictEqual(un.rounds[0].statements.map(s => [s.user_id, s.note]), [[5, '开发甲已看过']], 'Q2：无关的人仍看得到表态');
    assert.deepStrictEqual(un.rounds[0].screenshots, [], 'Q2：无关的人拿到的截图元数据是空数组');
    assert.ok(!JSON.stringify(un).includes('q2-hidden-from-others'), 'Q2：整个 online_fault 块（序列化后）里没有截图原始文件名');
    assert.deepStrictEqual((await ofDetail(other.id, userTok(5, '开发甲'), 'Q2 在册开发 B')).rounds[0].screenshots.length, 1, 'Q2 对照：同一单在册开发能看到');
    ok('[Q2] 截图元数据读权限：建单人（不在花名册）/ 在册开发 / admin 能看到；负责人但无附件读权的人看不到（空数组、原始文件名不外泄），轮次与表态仍可见');
  }

  // Q3 没有任何轮次的单、非线上异常单
  {
    const a = await mkOnline({ assigned: 14 });
    assert.deepStrictEqual(await ofDetail(a.id, adminTok, 'Q3 已上线无轮次'),
      { total_count: 0, open_fault_id: null, all_operable_stated: false, rounds: [], capabilities: bitsOf('can_report') }, 'Q3：无轮次 → 空块（只有登记能力位；all_operable_stated 恒 false）');
    const p = await mkPlain();
    for (const [uid, name] of [[1, '管理员'], [5, '开发甲'], [14, '建单人14']]) {
      const tok = uid === 1 ? adminTok : userTok(uid, name);
      if (uid === 14) { await C.run('UPDATE sys_issues SET assigned_to = 14 WHERE id = ?', [p.id]); }
      assert.deepStrictEqual(await ofDetail(p.id, tok, `Q3 开发中 ${uid}`),
        { total_count: 0, open_fault_id: null, all_operable_stated: false, rounds: [], capabilities: bitsOf() }, `Q3：开发中的单、${uid} 号用户：能力位全 false`);
    }
    ok('[Q3] 无轮次：已上线单 → { total_count:0, open_fault_id:null, rounds:[], capabilities }（admin 只有 can_report）；开发中的单（admin / 开发 / 建单人）能力位全 false');
  }

  // Q4 五个能力位各自的正反例（逐用户）
  {
    // 线上异常单：14 号建单人兼负责人；花名册 5 完成、6 无代码、10 开脱、12 停用账号、9 观察员账号
    const f = await mkFault({ assigned: 14, members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code'], [10, '开发丁', 'excused'], [12, '停用甲', 'code_submitted'], [9, '观察员', 'code_submitted']] });
    const who = [['admin', 1, '管理员', ['can_cancel']], ['建单人', 14, '建单人14', ['can_cancel']], ['完成态开发 5', 5, '开发甲', ['can_state', 'can_fix']],
      ['无代码开发 6', 6, '开发乙', ['can_state', 'can_fix']], ['开脱成员 10', 10, '开发丁', []], ['停用账号 12', 12, '停用甲', []], ['观察员账号 9', 9, '观察员', []]];
    for (const [label, uid, name, on] of who) {
      const d = await ofDetail(f.id, uid === 1 ? adminTok : userTok(uid, name), `Q4 ${label}`);
      assert.deepStrictEqual(d.capabilities, bitsOf(...on), `Q4 ${label}：能力位应只有 [${on.join(',')}]，实得 ${JSON.stringify(d.capabilities)}`);
      assert.strictEqual(d.open_fault_id, f.faultId);
    }
    // can_state：本轮已有未撤回表态 → false；撤回后 → 再次 true（can_fix 不受表态影响）
    const sid = await seedStmt(f, 5, '开发甲', '我先表态');
    assert.deepStrictEqual((await ofDetail(f.id, userTok(5, '开发甲'), 'Q4 已表态')).capabilities, bitsOf('can_fix'), 'Q4：5 号本轮已有未撤回表态 → can_state=false，can_fix 仍 true');
    assert.deepStrictEqual((await ofDetail(f.id, userTok(6, '开发乙'), 'Q4 别人的表态')).capabilities, bitsOf('can_state', 'can_fix'), 'Q4：别人表过态不影响 6 号');
    await C.run(`UPDATE sys_issue_online_fault_statements SET withdrawn_at = '2026-12-13 11:00:00', withdrawn_reason = '撤回测试' WHERE id = ?`, [sid]);
    assert.deepStrictEqual((await ofDetail(f.id, userTok(5, '开发甲'), 'Q4 已撤回')).capabilities, bitsOf('can_state', 'can_fix'), 'Q4：撤回后 can_state 回到 true');
    // 上一轮的表态不计入本轮：同一人在已结束的上一轮表过态，本轮仍可表态
    const g = await mkFault({ assigned: 14, priorClosed: true });
    await C.run(`INSERT INTO sys_issue_online_fault_statements (fault_id, issue_id, user_id, user_name, dev_assignee_id, note, created_at) VALUES (?, ?, 5, '开发甲', ?, '上一轮的表态', '2026-12-13 08:00:00')`, [g.closedId, g.id, g.ids[5]]);
    assert.deepStrictEqual((await ofDetail(g.id, userTok(5, '开发甲'), 'Q4 上一轮表态')).capabilities, bitsOf('can_state', 'can_fix'), 'Q4：上一轮的表态不挡本轮');
    assert.strictEqual((await ofDetail(g.id, userTok(5, '开发甲'), 'Q4 两轮')).total_count, 2);
    // can_fix_with_assignees：只有 admin 且可操作开发为零；花名册为空 / 只剩开脱与停用账号都算零
    for (const [label, members] of [['花名册为空', []], ['只有开脱成员与停用账号', [[10, '开发丁', 'excused'], [12, '停用甲', 'code_submitted']]]]) {
      const z = await mkFault({ assigned: 14, members });
      assert.deepStrictEqual((await ofDetail(z.id, adminTok, `Q4 零人 ${label} admin`)).capabilities, bitsOf('can_cancel', 'can_fix_with_assignees'), `Q4 ${label}：admin 可零人代办`);
      assert.deepStrictEqual((await ofDetail(z.id, creatorTok(), `Q4 零人 ${label} 建单人`)).capabilities, bitsOf('can_cancel'), `Q4 ${label}：非 admin 不可零人代办`);
    }
    // admin 自己就是可操作的在册开发：普通开始修复与表态可用，零人代办不可用（有可操作开发）
    const am = await mkFault({ assigned: 14, members: [[5, '开发甲', 'code_submitted']] });
    await mkMember(am.id, 1, '管理员', 'code_submitted');
    assert.deepStrictEqual((await ofDetail(am.id, adminTok, 'Q4 admin 在册')).capabilities, bitsOf('can_cancel', 'can_state', 'can_fix'), 'Q4：admin 同时是在册开发 → 取消 / 表态 / 开始修复，零人代办 false');
    // can_report：已上线、非先行上线、建单人或 admin
    const rp = await mkOnline({ assigned: 14 });
    assert.deepStrictEqual((await ofDetail(rp.id, creatorTok(), 'Q4 登记 建单人')).capabilities, bitsOf('can_report'));
    assert.deepStrictEqual((await ofDetail(rp.id, adminTok, 'Q4 登记 admin')).capabilities, bitsOf('can_report'));
    assert.deepStrictEqual((await ofDetail(rp.id, userTok(5, '开发甲'), 'Q4 登记 在册开发')).capabilities, bitsOf(), 'Q4：在册开发不是建单人也不是 admin → can_report=false');
    const fl = await mkOnline({ assigned: 14, onlineSource: 'authorized_fastlane', post: 'pending' });
    assert.deepStrictEqual((await ofDetail(fl.id, creatorTok(), 'Q4 先行上线 建单人')).capabilities, bitsOf(), 'Q4：先行上线单 → can_report=false（建单人）');
    assert.deepStrictEqual((await ofDetail(fl.id, adminTok, 'Q4 先行上线 admin')).capabilities, bitsOf(), 'Q4：先行上线单 → can_report=false（admin）');
    // 脏态：主状态是线上异常却没有未结束轮 → 取消 / 表态 / 开始修复都不出现
    const dz = await mkOnline({ assigned: 14 });
    await C.run(`UPDATE sys_issues SET status = '线上异常' WHERE id = ?`, [dz.id]);
    assert.deepStrictEqual((await ofDetail(dz.id, adminTok, 'Q4 脏态')).capabilities, bitsOf(), 'Q4：线上异常却无未结束轮 → 全 false');
    assert.deepStrictEqual((await ofDetail(dz.id, userTok(5, '开发甲'), 'Q4 脏态 开发')).capabilities, bitsOf());
    // 主状态不是线上异常、但库里挂着未结束轮：轮次块仍如实给出（open_fault_id / total_count 不受主状态影响），五个能力位一律 false（能力位要「主状态 = 线上异常」∧「有未结束轮」两者同时成立）
    //   ① 线上异常单经真实 hold 端点暂缓：主状态已暂缓、异常轮仍未结束（暂缓期间不得取消 / 表态 / 开始修复）
    const hz = await mkFault({ assigned: 14 });
    await holdVia(hz);
    assert.strictEqual((await fullMain(hz.id)).status, '已暂缓', 'Q4 暂缓单：主状态已暂缓');
    assert.strictEqual((await roundRow(hz.faultId)).outcome, null, 'Q4 暂缓单：异常轮仍未结束');
    for (const [label, tok] of [['admin', adminTok], ['建单人', creatorTok()], ['在册可操作开发 5', userTok(5, '开发甲')], ['无代码开发 6', userTok(6, '开发乙')]]) {
      const d = await ofDetail(hz.id, tok, `Q4 暂缓 ${label}`);
      assert.deepStrictEqual(d.capabilities, bitsOf(), `Q4 暂缓（来源线上异常、轮未结束）${label}：五个能力位全 false，实得 ${JSON.stringify(d.capabilities)}`);
      assert.strictEqual(d.open_fault_id, hz.faultId, `Q4 暂缓 ${label}：open_fault_id 仍是该轮 id`);
      assert.strictEqual(d.total_count, 1, `Q4 暂缓 ${label}：total_count 仍为 1`);
    }
    //   ② 开发中却挂着未结束轮（PEND 样本 G 型）
    const gz = await mkPlain();
    const gzFault = await seedFault(gz.id, 1);
    //   （mkPlain 的建单人 14 既不是负责人也不在册，详情本就不可见，所以这里不查建单人）
    for (const [label, tok] of [['admin', adminTok], ['在册可操作开发 5', userTok(5, '开发甲')], ['无代码开发 6', userTok(6, '开发乙')]]) {
      const d = await ofDetail(gz.id, tok, `Q4 开发中挂轮 ${label}`);
      assert.deepStrictEqual(d.capabilities, bitsOf(), `Q4 开发中挂着未结束轮 ${label}：五个能力位全 false，实得 ${JSON.stringify(d.capabilities)}`);
      assert.strictEqual(d.open_fault_id, gzFault, `Q4 开发中挂轮 ${label}：open_fault_id 仍是该轮 id`);
      assert.strictEqual(d.total_count, 1, `Q4 开发中挂轮 ${label}：total_count 仍为 1`);
    }
    ok('[Q4] 五个能力位正反例：admin / 建单人 / 完成态与无代码开发 / 开脱 / 停用账号 / 观察员各自的位；已表态 → can_state=false、撤回后恢复、上一轮表态不挡本轮；零人代办只在 admin ∧ 可操作开发为零（花名册为空 / 只剩开脱停用）；can_report 排除先行上线与非建单人；线上异常无未结束轮的脏态全 false；暂缓单（轮未结束）与开发中挂未结束轮的单：能力位全 false 而 open_fault_id / total_count 照给');
  }

  // Q5 [646 M-2 → 647 M-2 硬门改] 跨单错配行：表态的 fault_id 属甲单的未结束轮、issue_id 却写成乙单。详情与列表投影列都只认「两列都对」的行：
  //   甲单详情 can_state 与列表 my_online_fault_pending 一致（都不认这条表态 → 都是「未表态」），详情不展示错配表态与错配截图；
  //   恒真探针 P20（表态 issue_id 与所属轮一致）与 P22（截图跨单）亮红，且只有这两条变化。表态 / 开始修复事务遇到错配的拒绝见 MIS 段。
  //   用完即删，不污染后续段的探针基线。
  //   注：派单设想新增 P23 承接该检查；现状探针 P20（表态）与 P22 ③（截图附件）已覆盖「issue_id 与 fault_id 所属轮不一致」「所属轮不存在」，故不新增 P23，见报告。
  {
    const a = await mkFault({ assigned: 14 });                 // 甲：线上异常、未结束轮、成员 5 完成 / 6 无代码
    const b = await mkOnline({ assigned: 14 });                // 乙：普通已上线单，成员 5 / 6 同样在册（让 dev_assignee_id 取乙单的 5 号实例，P21 不被牵连）
    const baseTuples = probeTuples(await PROBES.runProbes(C.db));
    assert.strictEqual(baseTuples.find(([id]) => id === 'P20')[1], true, 'Q5：错配前 P20 是绿的（红灯要来自错配行）');
    assert.strictEqual(baseTuples.find(([id]) => id === 'P22')[1], true, `Q5：错配前 P22 是绿的（红灯要来自错配截图），detail=${baseTuples.find(([id]) => id === 'P22')[2]}`);
    const bad = await C.run(
      `INSERT INTO sys_issue_online_fault_statements (fault_id, issue_id, user_id, user_name, dev_assignee_id, note, created_at) VALUES (?, ?, 5, '开发甲', ?, '错配的表态', '2026-12-13 09:50:00')`,
      [a.faultId, b.id, b.ids[5]]);
    // 同样错配的截图附件：fault_id 属甲单、issue_id 写乙单（file_name 唯一，随便取个不存在的盘上路径，本例不下载）
    const badAtt = await C.run(
      `INSERT INTO sys_issue_online_fault_attachments (issue_id, fault_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name)
       VALUES (?, ?, ?, 'q5-mismatch.png', 10, 'image/png', 14, '建单人14')`, [b.id, a.faultId, `sys-iteration/${b.id}/online-fault/q5-mismatch.png`]);
    try {
      const lr = await call('GET', '/api/sys-issues', userTok(5, '开发甲'));
      assert.strictEqual(lr.status, 200);
      const item = lr.body.items.find(i => i.id === a.id);
      assert.ok(item, 'Q5：5 号在甲单花名册里，列表里看得到甲单');
      const d = await ofDetail(a.id, userTok(5, '开发甲'), 'Q5 甲单详情');
      // [647 M-2 硬门口径] 两列都对的行才算：错配表态（fault_id 属甲单、issue_id 写乙单）在详情与列表投影列里都「不存在」，两处同口径。
      assert.strictEqual(item.my_online_fault_pending, 1, 'Q5：列表投影列要求 s.fault_id 与 s.issue_id 都对得上，错配行不算已表态 → 仍待处理 → 1');
      assert.strictEqual(d.capabilities.can_state, true, 'Q5：详情只读两列都对的表态，错配行不算 → can_state=true，与列表同口径');
      assert.strictEqual(d.capabilities.can_state, item.my_online_fault_pending === 1, 'Q5：详情 can_state 与列表投影列一致');
      assert.deepStrictEqual(d.rounds[0].statements.map(s => s.id), [], 'Q5：错配表态不展示在甲单该轮');
      // 截图元数据同口径：admin 看甲单详情，错配的截图（attachments.issue_id 写乙单）不展示——与下载端点要求 fault_id 与 issue_id 两列都对同口径
      //   （此前按 fault_id 单列归入甲单该轮：详情能看到、下载却 404，属读写不同源）
      const dAdmin = await ofDetail(a.id, adminTok, 'Q5 甲单 admin');
      assert.deepStrictEqual(dAdmin.rounds[0].screenshots.map(s => s.original_name), [], 'Q5：错配的截图不展示（两列都对才展示，与下载端点同口径）');
      // 乙单详情不读到这两条（乙单没有任何轮，按 fault_id 圈定）
      const db2 = await ofDetail(b.id, adminTok, 'Q5 乙单详情');
      assert.deepStrictEqual([db2.total_count, db2.rounds.length], [0, 0], 'Q5：乙单没有异常轮，详情里也没有这两条');
      // 探针 P20（表态）与 P22（截图附件跨单）亮红，且相对错配前只有这两条变化（前面各段留下的脏态探针状态原样）
      const rs = probeTuples(await PROBES.runProbes(C.db));
      const changed = rs.filter(([id, pass, detail], i) => pass !== baseTuples[i][1] || detail !== baseTuples[i][2]).map(([id]) => id);
      assert.deepStrictEqual(changed, ['P20', 'P22'], `Q5：跨单错配行只让 P20 / P22 变化，实得 ${JSON.stringify(changed)}`);
      assert.strictEqual(rs.find(([id]) => id === 'P20')[1], false, 'Q5：P20 亮红');
      assert.strictEqual(rs.find(([id]) => id === 'P22')[1], false, 'Q5：P22 亮红（造态前 pass=true、造态后 pass=false）');
      const p20Ids = (rs.find(([id]) => id === 'P20')[2].match(/不一致：id=([\d,]+)/) || [null, ''])[1].split(',').map(Number);
      assert.ok(p20Ids.includes(bad.lastID), `Q5：P20 的 detail 点名这条表态 ${bad.lastID}，实得 ${rs.find(([id]) => id === 'P20')[2]}`);
      const p22Ids = (rs.find(([id]) => id === 'P22')[2].match(/不一致：id=([\d,]+)/) || [null, ''])[1].split(',').map(Number);
      assert.ok(p22Ids.includes(badAtt.lastID), `Q5：P22 的 detail 点名这张错配截图 ${badAtt.lastID}，实得 ${rs.find(([id]) => id === 'P22')[2]}`);
    } finally {
      await C.run('DELETE FROM sys_issue_online_fault_statements WHERE id = ?', [bad.lastID]);
      await C.run('DELETE FROM sys_issue_online_fault_attachments WHERE id = ?', [badAtt.lastID]);
    }
    assert.deepStrictEqual(probeTuples(await PROBES.runProbes(C.db)), baseTuples, 'Q5：清掉错配行后探针回到干净基线');
    ok('[Q5] 跨单错配的表态与截图（fault_id 属甲单、issue_id 写乙单）：详情与列表投影列都只认两列都对的行（错配表态不展示、不算已表态：can_state 与 my_online_fault_pending 同为待处理；错配截图不展示），乙单详情不收；恒真探针相对错配前只有 P20（表态）/ P22（截图跨单）亮红；清掉后探针回到错配前基线');
  }
}

// ── [P] 「待我处理」投影列 my_online_fault_pending 与 JS 侧规则对拍 ──
async function sectionPendingCol() {
  const OFR = require('../routes/sys-iteration/online-fault-rules');
  // 样本单据（每张都用多种身份的账号各查一遍）
  //   13 号：账号 role = NULL、status = active（isOperableAccount 只拒 viewer / 非 active，应可操作）；99 号：花名册里有、users 里没有账号行（应不可操作）
  const A = await mkFault({ assigned: 14, members: [[5, '开发甲', 'code_submitted'], [6, '开发乙', 'no_code'], [10, '开发丁', 'excused'], [12, '停用甲', 'code_submitted'], [9, '观察员', 'code_submitted'], [11, '开发戊', 'code_submitted'],
    [13, '无角色账号', 'code_submitted'], [99, '无账号', 'code_submitted']] });
  await mkMember(A.id, 8, '开发丙', 'code_submitted', { removedAt: '2026-12-11 10:00:00' });
  await seedStmt(A, 5, '开发甲', '撤回过的表态', { withdrawnAt: '2026-12-13 10:00:00', withdrawnReason: '撤回' });
  await seedStmt(A, 11, '开发戊', '有效表态');
  const B = await mkFault({ assigned: 14 });
  await holdVia(B);   // 已暂缓（来源是线上异常、轮次未结束）
  const Cc = await mkOnline({ assigned: 14 });   // 普通已上线
  const D = await mkOnline({ assigned: 14 });    // 线上异常脏态：无轮次
  await C.run(`UPDATE sys_issues SET status = '线上异常' WHERE id = ?`, [D.id]);
  const E = await mkOnline({ assigned: 14 });    // 线上异常脏态：只有已结束的轮次
  await seedFault(E.id, 1, { outcome: 'cancelled' });
  await C.run(`UPDATE sys_issues SET status = '线上异常' WHERE id = ?`, [E.id]);
  const F = await mkPlain({ members: [[5, '开发甲', 'pending']] });   // 开发中、在册 pending（有 my_dev_pending，没有线上异常待办）
  const G = await mkPlain();                      // 开发中却挂着未结束轮（状态门）
  await seedFault(G.id, 1);
  // H：前一轮已结束、前一轮里开发甲有未撤回表态，本轮甲未表态（仿 Q4 的 g 单）——表态按「本轮」归属，旧轮表态不能挡本轮待办
  const H = await mkFault({ assigned: 14, priorClosed: true });
  await C.run(`INSERT INTO sys_issue_online_fault_statements (fault_id, issue_id, user_id, user_name, dev_assignee_id, note, created_at) VALUES (?, ?, 5, '开发甲', ?, '上一轮的表态', '2026-12-13 08:00:00')`, [H.closedId, H.id, H.ids[5]]);
  const samples = { A, B, C: Cc, D, E, F, G, H };
  const UIDS = [1, 5, 6, 8, 9, 10, 11, 12, 13, 14, 99];
  const toks = Object.fromEntries(UIDS.map(u => [u, u === 1 ? adminTok : userTok(u, `u${u}`)]));
  const lists = {};
  for (const u of UIDS) {
    const r = await call('GET', '/api/sys-issues', toks[u]);
    assert.strictEqual(r.status, 200, `P 列表 ${u}：${JSON.stringify(r.body)}`);
    lists[u] = new Map(r.body.items.map(i => [i.id, i]));
  }
  const usersAll = await C.all('SELECT id, status, role FROM users');
  const usersMap = new Map(usersAll.map(u => [u.id, u]));
  /** JS 侧期望：只经规则模块判定（isOperableDev / activeStatementUserIds），与 SQL 无关 */
  async function jsExpect(issueId, uid) {
    const iss = await C.get('SELECT status FROM sys_issues WHERE id = ?', [issueId]);
    if (iss.status !== OFR.ONLINE_FAULT_STATUS) return 0;
    const open = await C.get('SELECT id FROM sys_issue_online_faults WHERE issue_id = ? AND outcome IS NULL', [issueId]);
    if (!open) return 0;
    const live = await C.all('SELECT id, user_id, removed_at, dev_status FROM sys_issue_dev_assignees WHERE issue_id = ? AND removed_at IS NULL ORDER BY id ASC', [issueId]);
    const member = live.find(m => m.user_id === uid) || null;
    if (!member || !OFR.isOperableDev(member, usersMap.get(uid) || null)) return 0;
    const sts = await C.all('SELECT id, user_id, withdrawn_at, fault_id FROM sys_issue_online_fault_statements WHERE fault_id = ?', [open.id]);
    return OFR.activeStatementUserIds(sts, open.id).includes(uid) ? 0 : 1;
  }
  let pairs = 0, positives = 0, notVisible = 0;
  for (const [name, s] of Object.entries(samples)) {
    for (const u of UIDS) {
      const item = lists[u].get(s.id);
      const onRoster = (await C.get('SELECT COUNT(*) c FROM sys_issue_dev_assignees WHERE issue_id = ? AND user_id = ?', [s.id, u])).c > 0;
      if (!item) { assert.ok(u !== 1 && !onRoster, `P 样本 ${name}：admin 与名册成员（含历史）必须能在列表里看到这张单（用户 ${u}）`); notVisible++; continue; }
      const want = await jsExpect(s.id, u);
      assert.ok(item.my_online_fault_pending === 0 || item.my_online_fault_pending === 1, `P 样本 ${name} 用户 ${u}：my_online_fault_pending 应是 0/1，实得 ${JSON.stringify(item.my_online_fault_pending)}`);
      assert.strictEqual(item.my_online_fault_pending, want, `P 样本 ${name} 用户 ${u}：投影列 ${item.my_online_fault_pending} 应与规则模块算出的 ${want} 一致`);
      pairs++; if (want === 1) positives++;
    }
  }
  // 写死的期望表（防两边同时算错）：样本 A 每个账号的值
  const wantA = { 1: 0, 5: 1, 6: 1, 8: 0, 9: 0, 10: 0, 11: 0, 12: 0, 13: 1, 14: 0, 99: 0 };
  for (const u of UIDS) {
    const item = lists[u].get(A.id);
    if (item) assert.strictEqual(item.my_online_fault_pending, wantA[u], `P 样本 A 写死期望 用户 ${u}`);
  }
  assert.deepStrictEqual([5, 6, 8, 9, 10, 11, 12, 13, 99, 1].map(u => !!lists[u].get(A.id)), [true, true, true, true, true, true, true, true, true, true], 'P：样本 A 的 10 个账号都能在列表里看到这张单（对拍不是因为看不到而假过）');
  // 样本 H（前一轮有甲的未撤回表态、本轮甲未表态）：甲 = 1，无代码的乙 = 1，其余不在册 = 0；写死，不经 jsExpect
  for (const u of UIDS) {
    const item = lists[u].get(H.id);
    if (item) assert.strictEqual(item.my_online_fault_pending, [5, 6].includes(u) ? 1 : 0, `P 样本 H 写死期望 用户 ${u}`);
  }
  assert.deepStrictEqual([5, 6, 1].map(u => !!lists[u].get(H.id)), [true, true, true], 'P：样本 H 的甲 / 乙 / admin 都能在列表里看到这张单');
  assert.strictEqual(lists[5].get(H.id).my_online_fault_pending, 1, 'P：前一轮有未撤回表态、本轮未表态 → 1（表态按本轮归属）');
  // 13 号 role = NULL 可操作、99 号无账号行不可操作（样本 A 写死表已含，这里单列原因便于定位）
  assert.strictEqual(lists[13].get(A.id).my_online_fault_pending, 1, 'P：role 为 NULL 的在册账号 → 1（只拒 viewer）');
  assert.strictEqual(lists[99].get(A.id).my_online_fault_pending, 0, 'P：花名册里有、没有账号行 → 0');
  // 各自的原因（逐项断言，便于定位）
  assert.strictEqual(lists[5].get(A.id).my_online_fault_pending, 1, 'P：完成态开发、有撤回表态 → 1');
  assert.strictEqual(lists[6].get(A.id).my_online_fault_pending, 1, 'P：无代码成员、未表态 → 1');
  assert.strictEqual(lists[11].get(A.id).my_online_fault_pending, 0, 'P：已有未撤回表态 → 0');
  assert.strictEqual(lists[10].get(A.id).my_online_fault_pending, 0, 'P：开脱成员 → 0');
  assert.strictEqual(lists[12].get(A.id).my_online_fault_pending, 0, 'P：停用账号 → 0');
  assert.strictEqual(lists[9].get(A.id).my_online_fault_pending, 0, 'P：观察员账号 → 0');
  assert.strictEqual(lists[8].get(A.id).my_online_fault_pending, 0, 'P：已移出名册（历史参与）→ 0');
  assert.strictEqual(lists[1].get(A.id).my_online_fault_pending, 0, 'P：admin 不在册 → 0');
  for (const [name, s] of [['已暂缓（来源线上异常）', B], ['普通已上线', Cc], ['线上异常无轮次', D], ['线上异常只有已结束轮', E], ['开发中在册 pending', F], ['开发中挂未结束轮', G]]) {
    for (const u of UIDS) {
      const item = lists[u].get(s.id);
      if (item) assert.strictEqual(item.my_online_fault_pending, 0, `P ${name}：用户 ${u} 的投影列应为 0`);
    }
  }
  assert.strictEqual(lists[5].get(F.id).my_dev_pending, 1, 'P 对照：F 单的 my_dev_pending 仍是 1（旧列不受影响）');
  // 与详情 can_state 三方一致（同一语义的两个出口）
  for (const u of [1, 5, 6, 8, 9, 10, 11, 12, 13, 99]) {
    const d = await ofDetail(A.id, toks[u], `P 详情 ${u}`);
    assert.strictEqual(d.capabilities.can_state, lists[u].get(A.id).my_online_fault_pending === 1, `P：用户 ${u} 详情 can_state 与列表投影列一致`);
  }
  for (const u of [5, 6, 1]) {
    const d = await ofDetail(H.id, toks[u], `P 详情 H ${u}`);
    assert.strictEqual(d.capabilities.can_state, lists[u].get(H.id).my_online_fault_pending === 1, `P：样本 H 用户 ${u} 详情 can_state 与列表投影列一致`);
  }
  assert.ok(positives >= 2, `P：样本里至少 2 对期望为 1（实得 ${positives}）`);
  // 列表无 uid 的退化：非法 uid 的令牌（NaN）列表不报错、投影列为 0
  const bad = await call('GET', '/api/sys-issues', jwt.sign({ id: 'x', username: 'bad', display_name: '异常', role: 'admin' }, SECRET));
  assert.strictEqual(bad.status, 200);
  assert.ok(bad.body.items.every(i => i.my_online_fault_pending === 0), 'P：非法 uid 令牌 → 投影列恒 0');
  ok(`[PEND] 「待我处理」投影列 my_online_fault_pending 与规则模块逐对对拍：8 张样本单（线上异常含 8 类成员与表态状态（含 role 为 NULL 的可操作账号与无账号行的成员）/ 已暂缓来源线上异常 / 普通已上线 / 线上异常无轮次 / 线上异常只有已结束轮 / 开发中在册 pending / 开发中挂未结束轮 / 前一轮有表态本轮未表态）× 11 个账号，${pairs} 对可见全部一致（${positives} 对期望为 1，${notVisible} 对该账号看不到这张单而跳过）；样本 A、H 写死期望表；与详情 can_state 一致；非法 uid 退化为 0`);
}

// ── [D] 物理删除：三张线上异常表级联 + 审计快照 + 截图文件 ──
async function sectionDeleteCascade() {
  const PHONE1 = '13812345678', PHONE2 = '13987654321';
  const PHONE3 = '13611112222';   // 第三个独立手机号：植入第 2 张截图的原始文件名（纯数字 + .png，满足 multipart 助手的 ASCII 文件名限制），用来单独证明 online_fault_attachments_json 这一列被脱敏
  /** 真实端点造一张两轮、有表态、有截图落盘的线上异常单；返回单号与落盘文件的绝对路径 */
  async function mkDeletable(tag) {
    const iss = await mkOnline({ assigned: 14 });
    const r1 = await reportTo(iss.id, creatorTok(), { symptom: `${tag}第一轮 联系人${PHONE1} 页面白屏`, expected_fault_count: '0' }, [{ name: `${tag}-1.png`, type: 'image/png', data: PNG(`${tag}1`) }]);
    assert.strictEqual(r1.status, 200, `D 登记 ${JSON.stringify(r1.body)}`);
    assert.strictEqual((await stateTo(iss.id, userTok(5, '开发甲'), r1.body.fault_id, `开发说明 电话${PHONE2}`)).status, 200);
    assert.strictEqual((await cancelTo(iss.id, creatorTok(), r1.body.fault_id, '误报')).status, 200);
    const r2 = await reportTo(iss.id, creatorTok(), { symptom: `${tag}第二轮`, expected_fault_count: '1' }, [{ name: `${PHONE3}.png`, type: 'image/png', data: PNG(`${tag}2`) }]);
    assert.strictEqual(r2.status, 200, `D 登记第 2 轮 ${JSON.stringify(r2.body)}`);
    const atts = await C.all('SELECT * FROM sys_issue_online_fault_attachments WHERE issue_id = ? ORDER BY id', [iss.id]);
    assert.strictEqual(atts.length, 2, 'D 夹具：两张截图记录');
    const files = atts.map(a => path.join(uploadDir(), a.file_name));
    for (const f of files) assert.ok(fs.existsSync(f), `D 夹具：截图文件已落盘 ${f}`);
    return { id: iss.id, files };
  }
  const cnt = async (id) => ({
    faults: (await C.get('SELECT COUNT(*) c FROM sys_issue_online_faults WHERE issue_id = ?', [id])).c,
    stmts: (await C.get('SELECT COUNT(*) c FROM sys_issue_online_fault_statements WHERE issue_id = ?', [id])).c,
    atts: (await C.get('SELECT COUNT(*) c FROM sys_issue_online_fault_attachments WHERE issue_id = ?', [id])).c,
  });

  // D1 正常删除
  {
    const d = await mkDeletable('delA');
    const faults = await C.all('SELECT * FROM sys_issue_online_faults WHERE issue_id = ? ORDER BY id', [d.id]);
    const stmts = await C.all('SELECT * FROM sys_issue_online_fault_statements WHERE issue_id = ? ORDER BY id', [d.id]);
    const atts = await C.all('SELECT * FROM sys_issue_online_fault_attachments WHERE issue_id = ? ORDER BY id', [d.id]);
    assert.deepStrictEqual([faults.length, stmts.length, atts.length], [2, 1, 2], 'D1 夹具：2 轮 / 1 表态 / 2 截图');
    const r = await call('DELETE', `/api/sys-issues/${d.id}`, adminTok, { reason: 'R2e 级联删除验证' });
    assert.strictEqual(r.status, 200, `D1 删除应 200：${JSON.stringify(r.body)}`);
    assert.deepStrictEqual(await cnt(d.id), { faults: 0, stmts: 0, atts: 0 }, 'D1：三张线上异常表该单的行全部删除');
    assert.strictEqual((await C.get('SELECT COUNT(*) c FROM sys_issues WHERE id = ?', [d.id])).c, 0, 'D1：主行已删');
    const a = await C.get('SELECT * FROM sys_issue_delete_audit WHERE issue_id = ?', [d.id]);
    assert.ok(a, 'D1：审计行存在');
    assert.deepStrictEqual([a.online_fault_count, a.online_fault_statement_count, a.online_fault_attachment_count], [2, 1, 2], 'D1：审计六列里三个计数 = 删前行数');
    const fj = JSON.parse(a.online_faults_json), sj = JSON.parse(a.online_fault_statements_json), aj = JSON.parse(a.online_fault_attachments_json);
    assert.deepStrictEqual([fj.length, sj.length, aj.length], [a.online_fault_count, a.online_fault_statement_count, a.online_fault_attachment_count], 'D1：每个计数等于对应快照 JSON 的长度');
    assert.deepStrictEqual(fj, faults, 'D1：online_faults_json = 删前整行快照');
    assert.deepStrictEqual(sj, stmts, 'D1：online_fault_statements_json = 删前整行快照');
    assert.deepStrictEqual(aj, atts, 'D1：online_fault_attachments_json = 删前整行快照');
    for (const f of d.files) assert.ok(!fs.existsSync(f), `D1：提交后截图文件已从磁盘删除 ${f}`);
    // 审计详情读端：手机号脱敏（库内原文不动，只在响应序列化时掩码）
    assert.ok(a.online_faults_json.includes(PHONE1) && a.online_fault_statements_json.includes(PHONE2), 'D1：库内快照原文保留手机号');
    const det = await call('GET', `/api/sys-issue-delete-audit/${a.id}`, adminTok);
    assert.strictEqual(det.status, 200);
    const text = JSON.stringify(det.body);
    assert.ok(a.online_fault_attachments_json.includes(PHONE3), 'D1：库内截图快照原文保留（原始文件名里的手机号）');
    assert.ok(!text.includes(PHONE1) && !text.includes(PHONE2) && !text.includes(PHONE3), 'D1：审计详情响应里没有完整手机号（含截图原始文件名里的）');
    assert.ok(text.includes('138****5678') && text.includes('139****4321'), 'D1：审计详情里症状 / 表态说明中的手机号已掩码');
    assert.ok(JSON.parse(det.body.online_fault_attachments_json).some(x => x.original_name === '136****2222.png'), 'D1：截图快照里原始文件名的手机号已掩码为 136****2222.png');
    // 审计详情响应就是序列化后的审计行本身（index.js GET /sys-issue-delete-audit/:auditId 直接 res.json(serializeAuditRow(row))），计数列在顶层
    assert.deepStrictEqual([det.body.online_fault_count, det.body.online_fault_statement_count, det.body.online_fault_attachment_count], [2, 1, 2], 'D1：审计详情响应顶层带三个线上异常计数列');
    ok('[DEL1] 物理删除级联：线上异常三张表该单的行全删；审计六列（三个计数 + 三份整行快照）落库、计数等于快照长度、快照与删前整行全等；截图文件提交后从磁盘删除；审计详情响应里症状 / 表态说明的手机号掩码、库内原文不动');
  }

  // D2 删除失败：钩子在同事务里先把主行删掉，主表 DELETE 命中 0 行 → 409 SYS_ISSUE_DELETE_CONFLICT 整笔回滚
  {
    const d = await mkDeletable('delB');
    const auditBefore = (await C.get('SELECT COUNT(*) c FROM sys_issue_delete_audit')).c;
    const countsBefore = await cnt(d.id);
    assert.deepStrictEqual(countsBefore, { faults: 2, stmts: 1, atts: 2 });
    C.I.__testHooks.deleteBeforeMainDeleteHook = async ({ issueId }) => { await C.run('DELETE FROM sys_issues WHERE id = ?', [issueId]); };
    try {
      await expectReject('D2 主表 DELETE 命中 0 行', d.id, () => call('DELETE', `/api/sys-issues/${d.id}`, adminTok, { reason: 'R2e 删除失败回滚验证' }), 409, 'SYS_ISSUE_DELETE_CONFLICT');
    } finally { C.I.__testHooks.deleteBeforeMainDeleteHook = null; }
    assert.deepStrictEqual(await cnt(d.id), countsBefore, 'D2：三张线上异常表的行都还在');
    assert.strictEqual((await C.get('SELECT COUNT(*) c FROM sys_issues WHERE id = ?', [d.id])).c, 1, 'D2：主行还在（钩子里的删除随事务回滚）');
    assert.strictEqual((await C.get('SELECT COUNT(*) c FROM sys_issue_delete_audit')).c, auditBefore, 'D2：没有留下审计行');
    for (const f of d.files) assert.ok(fs.existsSync(f), `D2：截图文件还在 ${f}`);
    // 钩子复位后同一张单可以正常删掉
    const r = await call('DELETE', `/api/sys-issues/${d.id}`, adminTok, { reason: 'R2e 复位后重试' });
    assert.strictEqual(r.status, 200, `D2：钩子复位后重试应 200：${JSON.stringify(r.body)}`);
    for (const f of d.files) assert.ok(!fs.existsSync(f), `D2：重试成功后截图文件被删 ${f}`);
    ok('[DEL2] 删除失败：同事务里主表 DELETE 命中 0 行 → 409 SYS_ISSUE_DELETE_CONFLICT，三张线上异常表的行 / 截图文件 / 主行 / 全部相关落点零变化、没有审计行；钩子复位后重试成功并删文件');
  }
}

// ═══════════════════════════════════════════════════════════════════════════
// [R2-V] 末次合并审（codex 647）修复批：详情跨锁撕裂 / all_operable_stated / 错配硬门
// ═══════════════════════════════════════════════════════════════════════════

/** 详情端「锁外主行已读完、尚未取锁」屏障：只停住第一次命中该单的详情请求；命中次数全程计数；兜底 8 秒自动放行，防用例遗漏导致死等 */
function pauseDetailHook(issueId) {
  let hits = 0, paused = false, reachedRes;
  let releaseRes;
  const reached = new Promise((r) => { reachedRes = r; });
  const released = new Promise((r) => { releaseRes = r; });
  const timer = setTimeout(() => releaseRes(), 8000);
  const release = () => { clearTimeout(timer); releaseRes(); };
  const hook = async (ctx) => {
    if (!ctx || ctx.issueId !== issueId) return;
    hits++;
    if (paused) return;
    paused = true;
    reachedRes();
    await released;
  };
  const waitReached = () => new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('详情钩子 8 秒内没被命中（详情请求没走到取锁前）')), 8000);
    reached.then(() => { clearTimeout(t); resolve(); });
  });
  return { hook, release, waitReached, hits: () => hits };
}
/** 在详情请求停在「锁外读完主行、取锁前」时执行 midWrites，再放行并取详情响应；返回 { r, hits } */
async function raceDetail(label, issueId, tok, midWrites) {
  const hooks = C.I.__testHooks;
  const gate = pauseDetailHook(issueId);
  hooks.detailBeforeLockHook = gate.hook;
  try {
    const pending = detailTo(issueId, tok);
    await gate.waitReached();
    assert.strictEqual(gate.hits(), 1, `${label}：钩子命中恰 1 次（详情请求确实停在锁外读完主行、取锁之前）`);
    await midWrites();
    gate.release();
    const r = await pending;
    assert.strictEqual(gate.hits(), 1, `${label}：放行后钩子命中仍恰 1 次（本用例只发了这一个详情请求）`);
    return { r, hits: gate.hits() };
  } finally {
    hooks.detailBeforeLockHook = null;
    gate.release();
  }
}

// ── [RACE] 详情锁外主行 vs 锁内异常轮：主状态变了就 409 SYS_DETAIL_STALE，不出「线上异常 + open_fault_id = null」 ──
async function sectionDetailRace() {
  const STALE_TEXT = '单据状态刚刚变化，请刷新后重试';
  // RACE-R1 详情暂停期间开始修复（线上异常 → 开发中）：老实现会返回 status=线上异常 + open_fault_id=null，现在 409
  {
    const f = await mkFault();
    const { r } = await raceDetail('RACE-R1', f.id, adminTok, async () => {
      const w = await fixTo(f.id, userTok(5, '开发甲'), { fault_id: f.faultId });
      assert.strictEqual(w.status, 200, `RACE-R1：暂停期间开始修复应 200，实得 ${w.status} ${JSON.stringify(w.body)}`);
    });
    assert.deepStrictEqual([r.status, r.body.code, r.body.error], [409, 'SYS_DETAIL_STALE', STALE_TEXT], `RACE-R1：详情应 409 SYS_DETAIL_STALE，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.ok(!r.body.issue && !r.body.online_fault, 'RACE-R1：409 响应里没有 issue / online_fault（不会出「线上异常 + open_fault_id = null」的撕裂块）');
    const fresh = await detailTo(f.id, adminTok);
    assert.strictEqual(fresh.status, 200, 'RACE-R1：重新取详情 200');
    assert.deepStrictEqual([fresh.body.issue.status, fresh.body.online_fault.open_fault_id], ['开发中', null], 'RACE-R1：刷新后主状态已是开发中、没有未结束轮（一致）');
  }
  // RACE-R2 详情暂停期间取消（线上异常 → 已上线）→ 409
  {
    const f = await mkFault();
    const { r } = await raceDetail('RACE-R2', f.id, adminTok, async () => {
      const w = await cancelTo(f.id, adminTok, f.faultId, '暂停期间取消');
      assert.strictEqual(w.status, 200, `RACE-R2：暂停期间取消应 200，实得 ${w.status} ${JSON.stringify(w.body)}`);
    });
    assert.deepStrictEqual([r.status, r.body.code, r.body.error], [409, 'SYS_DETAIL_STALE', STALE_TEXT], `RACE-R2：取消后详情应 409，实得 ${r.status} ${JSON.stringify(r.body)}`);
    const fresh = await detailTo(f.id, adminTok);
    assert.deepStrictEqual([fresh.status, fresh.body.issue.status, fresh.body.online_fault.open_fault_id], [200, '已上线', null], 'RACE-R2：刷新后已上线、无未结束轮');
  }
  // RACE-R3 详情暂停期间取消后立即重新登记（主状态回到线上异常、新轮）：锁外锁内主状态相同 → 200，且 open_fault_id 是新轮、能力位与新轮一致
  {
    const f = await mkFault();
    let newFaultId = null;
    const { r } = await raceDetail('RACE-R3', f.id, adminTok, async () => {
      const w1 = await cancelTo(f.id, adminTok, f.faultId, '暂停期间取消再登记');
      assert.strictEqual(w1.status, 200, `RACE-R3：暂停期间取消应 200，实得 ${w1.status} ${JSON.stringify(w1.body)}`);
      const w2 = await reportTo(f.id, creatorTok(), { symptom: 'RACE-R3 重新登记的第二轮', expected_fault_count: '1' }, []);
      assert.strictEqual(w2.status, 200, `RACE-R3：暂停期间重新登记应 200，实得 ${w2.status} ${JSON.stringify(w2.body)}`);
      newFaultId = w2.body.fault_id;
    });
    assert.strictEqual(r.status, 200, `RACE-R3：主状态同为线上异常 → 详情 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    const of = r.body.online_fault;
    assert.ok(Number.isInteger(newFaultId) && newFaultId !== f.faultId, 'RACE-R3：新轮 id 与旧轮不同');
    assert.strictEqual(r.body.issue.status, '线上异常', 'RACE-R3：主状态线上异常');
    assert.strictEqual(of.open_fault_id, newFaultId, 'RACE-R3：open_fault_id 是新登记的那一轮，不是 null 也不是旧轮');
    assert.deepStrictEqual(of.rounds.map(x => [x.id, x.outcome]), [[f.faultId, 'cancelled'], [newFaultId, null]], 'RACE-R3：两轮：旧轮已取消、新轮未结束');
    assert.deepStrictEqual(of.capabilities, bitsOf('can_cancel'), `RACE-R3：admin 读新轮：只有 can_cancel，实得 ${JSON.stringify(of.capabilities)}`);
  }
  // RACE-R4 对照：暂停期间不写任何东西 → 200，块一致（钩子确实命中，用例不是空跑）
  {
    const f = await mkFault();
    const { r } = await raceDetail('RACE-R4', f.id, adminTok, async () => {});
    assert.strictEqual(r.status, 200, `RACE-R4：无并发写 → 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.issue.status, r.body.online_fault.open_fault_id], ['线上异常', f.faultId], 'RACE-R4：状态与未结束轮一致');
  }
  // RACE-R5 钉住「只比 status、不比 updated_at」：暂停前把该单 updated_at 直写成旧值；暂停期间做一笔只改 updated_at、不改状态的直写 → 详情仍 200（不扩大 409 面）
  {
    const f = await mkFault();
    await C.run(`UPDATE sys_issues SET updated_at = '2000-01-01 00:00:00' WHERE id = ?`, [f.id]);
    const { r } = await raceDetail('RACE-R5', f.id, adminTok, async () => {
      await C.run(`UPDATE sys_issues SET updated_at = '2030-01-01 00:00:00' WHERE id = ?`, [f.id]);
    });
    assert.strictEqual(r.status, 200, `RACE-R5：暂停期间只改 updated_at（状态不变）→ 详情仍 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.issue.status, r.body.online_fault.open_fault_id], ['线上异常', f.faultId], 'RACE-R5：状态与未结束轮不变');
    assert.strictEqual((await C.get('SELECT updated_at FROM sys_issues WHERE id = ?', [f.id])).updated_at, '2030-01-01 00:00:00', 'RACE-R5：暂停期间的 updated_at 直写确实生效（用例不是空跑）');
  }
  // RACE-R6 详情暂停期间单据被删：锁内读不到主行 → 404 SYS_ISSUE_NOT_FOUND（不是 409 SYS_DETAIL_STALE，也不是 500）
  {
    const f = await mkFault();
    const { r } = await raceDetail('RACE-R6', f.id, adminTok, async () => {
      const w = await call('DELETE', `/api/sys-issues/${f.id}`, adminTok, { reason: 'RACE-R6 暂停期间删除' });
      assert.strictEqual(w.status, 200, `RACE-R6：暂停期间删除应 200，实得 ${w.status} ${JSON.stringify(w.body)}`);
    });
    assert.deepStrictEqual([r.status, r.body.code, r.body.error], [404, 'SYS_ISSUE_NOT_FOUND', '迭代单不存在'], `RACE-R6：窗口内单据被删 → 404 SYS_ISSUE_NOT_FOUND，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual((await C.get('SELECT COUNT(*) c FROM sys_issues WHERE id = ?', [f.id])).c, 0, 'RACE-R6：主行确实已删');
  }
  // RACE-R7 开发视角（codex 648 L-1）：在册开发 D 旧轮已表态（can_state=false）→ D 读详情停在锁外 → 管理员取消并重新登记 → 放行后 200，open_fault_id = 新轮、D 的 can_state=true
  //   （管理员视角两轮能力位相同，R3 证明不了能力位来自新轮；D 的 can_state 新旧两轮不同，能区分）
  {
    const f = await mkFault();
    const devTok = userTok(5, '开发甲');
    await seedStmt(f, 5, '开发甲', 'RACE-R7 旧轮表态');
    const before = await ofDetail(f.id, devTok, 'RACE-R7 旧轮 D 详情');
    assert.strictEqual(before.open_fault_id, f.faultId, 'RACE-R7：旧轮 D 详情 open_fault_id 是旧轮');
    assert.strictEqual(before.capabilities.can_state, false, 'RACE-R7：旧轮 D 已表态 → can_state=false');
    let newFaultId = null;
    const { r } = await raceDetail('RACE-R7', f.id, devTok, async () => {
      const w1 = await cancelTo(f.id, adminTok, f.faultId, 'RACE-R7 暂停期间取消再登记');
      assert.strictEqual(w1.status, 200, `RACE-R7：暂停期间取消应 200，实得 ${w1.status} ${JSON.stringify(w1.body)}`);
      const w2 = await reportTo(f.id, creatorTok(), { symptom: 'RACE-R7 重新登记的第二轮', expected_fault_count: '1' }, []);
      assert.strictEqual(w2.status, 200, `RACE-R7：暂停期间重新登记应 200，实得 ${w2.status} ${JSON.stringify(w2.body)}`);
      newFaultId = w2.body.fault_id;
    });
    assert.strictEqual(r.status, 200, `RACE-R7：D 读详情，主状态同为线上异常 → 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.ok(Number.isInteger(newFaultId) && newFaultId !== f.faultId, 'RACE-R7：新轮 id 与旧轮不同');
    assert.strictEqual(r.body.online_fault.open_fault_id, newFaultId, 'RACE-R7：open_fault_id 是新轮');
    assert.strictEqual(r.body.online_fault.capabilities.can_state, true, `RACE-R7：D 在新轮没表过态 → can_state=true（能力位来自新轮，不是沿用旧轮的 false），实得 ${JSON.stringify(r.body.online_fault.capabilities)}`);
  }
  ok('[RACE] 详情锁外读主行 / 锁内读异常轮：暂停期间开始修复 → 409 SYS_DETAIL_STALE（不出线上异常 + open_fault_id=null）；暂停期间取消 → 409；暂停期间取消再重新登记（主状态回到线上异常）→ 200 且 open_fault_id 为新轮、能力位一致；对照：无并发写 → 200；暂停期间只改 updated_at（状态不变）→ 200（只比 status）；暂停期间单据被删 → 404 SYS_ISSUE_NOT_FOUND；在册开发视角：旧轮已表态 can_state=false，暂停期间取消再登记 → 200、open_fault_id 为新轮、can_state=true；每例钩子命中恰 1 次');
}

// ── [ALLST] 详情 online_fault.all_operable_stated：与表态端点自动排除同一个判定函数 ──
async function sectionAllStated() {
  const hasKey = (of, label) => assert.strictEqual(typeof of.all_operable_stated, 'boolean', `${label}：all_operable_stated 是布尔值`);
  const setUser = (id, status, role) => C.run(`UPDATE users SET status = ?, role = ? WHERE id = ?`, [status, role, id]);
  const f = await mkFault();                       // 线上异常 + 未结束轮；成员 5（完成）/ 6（无代码）
  const check = async (label, expectStated) => {
    const of = await ofDetail(f.id, adminTok, `ALLST ${label}`);
    hasKey(of, label);
    assert.strictEqual(of.open_fault_id, f.faultId, `ALLST ${label}：open_fault_id 仍在`);
    assert.strictEqual(of.all_operable_stated, expectStated, `ALLST ${label}：all_operable_stated 应为 ${expectStated}，实得 ${of.all_operable_stated}`);
    return of;
  };
  try {
    // ① A 表态、B 未表态
    await seedStmt(f, 5, '开发甲', 'A 表态');
    await check('①A 表态 B 未表态', false);
    // ② B 被停用：可操作集合 = {A}，A 已表态 → true
    await setUser(6, 'disabled', 'user');
    await check('②B 停用', true);
    // ③ B 恢复启用但降为观察员：仍不可操作 → true
    await setUser(6, 'active', 'viewer');
    await check('③B 降为观察员', true);
    // ④ B 恢复可操作 → 可操作集合 {A,B}，B 未表态 → false
    await setUser(6, 'active', 'user');
    await check('④B 恢复', false);
    // ⑤ 可操作集合为空（A、B 都不可操作）：不是「全员已表态」→ false；admin 零人代办位同时亮
    await setUser(5, 'disabled', 'user');
    await setUser(6, 'disabled', 'user');
    const of5 = await check('⑤可操作集合为空', false);
    assert.strictEqual(of5.capabilities.can_fix_with_assignees, true, 'ALLST ⑤：可操作集合为空 → admin 零人代办位 true（与 all_operable_stated=false 互不混淆）');
  } finally {
    await setUser(5, 'active', 'user');
    await setUser(6, 'active', 'user');
  }
  // 对照：没有未结束轮（已上线单）→ false（键仍在）
  const plain = await mkOnline();
  const ofPlain = await ofDetail(plain.id, adminTok, 'ALLST 已上线单');
  hasKey(ofPlain, '已上线单');
  assert.strictEqual(ofPlain.all_operable_stated, false, 'ALLST：无未结束轮 → false');
  ok('[ALLST] online_fault.all_operable_stated（复用自动排除的同一判定函数）：A 表态 B 未表态 false；B 停用 true；B 降观察员 true；B 恢复 false；可操作集合为空 false（admin 零人代办位 true）；无未结束轮 false；每例 open_fault_id 仍在');
}

// ── [MIS] 错配表态硬门：fault_id 指向本单轮、行自身 issue_id ≠ 本轮 issue_id ──
async function sectionMismatchGate() {
  const y = await mkFault();                                  // 目标单：线上异常，成员 5 / 6，未结束轮 y.faultId
  const z = await mkOnline();                                 // 别的单：成员 5 / 6 同样在册（错配行的 dev_assignee_id 取 z 的 5 号实例，不牵连 P21）
  const NOTE = 'MIS 错配表态内容';
  const baseTuples = probeTuples(await PROBES.runProbes(C.db));
  assert.strictEqual(baseTuples.find(([id]) => id === 'P20')[1], true, 'MIS：错配前 P20 是绿的');
  const bad = await C.run(
    `INSERT INTO sys_issue_online_fault_statements (fault_id, issue_id, user_id, user_name, dev_assignee_id, note, created_at) VALUES (?, ?, 5, '开发甲', ?, ?, '2026-12-13 09:51:00')`,
    [y.faultId, z.id, z.ids[5], NOTE]);
  const allStmts = () => C.all('SELECT * FROM sys_issue_online_fault_statements ORDER BY id');
  const mainSt = async (id) => (await C.get('SELECT status FROM sys_issues WHERE id = ?', [id])).status;
  try {
    // 读侧：目标单详情不展示这条表态（整份响应里也找不到文本）；列表投影列仍是待处理（错配行不算已表态）
    const dY = await detailTo(y.id, adminTok);
    assert.strictEqual(dY.status, 200);
    assert.deepStrictEqual(dY.body.online_fault.rounds[0].statements, [], 'MIS：目标单详情不展示错配表态');
    assert.ok(!JSON.stringify(dY.body).includes(NOTE), 'MIS：目标单详情响应里没有错配表态的文本');
    assert.strictEqual(dY.body.online_fault.all_operable_stated, false, 'MIS：错配行不计入「已表态」');
    const lr = await call('GET', '/api/sys-issues', userTok(5, '开发甲'));
    assert.strictEqual(lr.status, 200);
    const item = lr.body.items.find(i => i.id === y.id);
    assert.ok(item, 'MIS：5 号在目标单花名册里，列表看得到');
    assert.strictEqual(item.my_online_fault_pending, 1, 'MIS：列表投影列：错配行不算已表态 → 仍待处理');
    const dX = await ofDetail(y.id, userTok(5, '开发甲'), 'MIS X 详情');
    assert.strictEqual(dX.capabilities.can_state, item.my_online_fault_pending === 1, 'MIS：详情 can_state 与列表投影列一致');
    // 恒真探针 P20 亮红并点名这条
    const rs = probeTuples(await PROBES.runProbes(C.db));
    assert.strictEqual(rs.find(([id]) => id === 'P20')[1], false, 'MIS：P20 亮红');
    const p20Ids = (rs.find(([id]) => id === 'P20')[2].match(/不一致：id=([\d,]+)/) || [null, ''])[1].split(',').map(Number);
    assert.ok(p20Ids.includes(bad.lastID), `MIS：P20 点名错配行 ${bad.lastID}，实得 ${rs.find(([id]) => id === 'P20')[2]}`);

    // 事务侧 1：X（5 号）自己表态 → 409 ONLINE_FAULT_DATA_CONFLICT（不是 UNIQUE 导致的 500，也不是 ALREADY_STATED），零变化，warn 记单号 / 轮 / 错配行
    const nWarn = C.loggedWarns.length;
    const beforeAll = await allStmts();
    const rX = await expectReject('MIS X 表态', y.id, () => stateTo(y.id, userTok(5, '开发甲'), y.faultId, 'X 的表态'), 409, 'ONLINE_FAULT_DATA_CONFLICT');
    assert.strictEqual(rX.body.error, '线上异常记录数据不一致，请联系平台管理员核查', 'MIS X 表态：提示语逐字');
    assert.deepStrictEqual(await allStmts(), beforeAll, 'MIS X 表态：整张表态表零变化（含错配行原样）');
    assert.ok(C.loggedWarns.slice(nWarn).some(w => String(w).includes(`单 #${y.id}`) && String(w).includes(`异常轮 #${y.faultId}`) && String(w).includes(String(bad.lastID))), 'MIS：warn 记了单号 / 异常轮 / 错配行 id');
    // 事务侧 2：另一位开发（6 号）表态——若无门，会让「可操作开发全部有表态」成立而触发自动排除；有门 → 409、主状态不变
    await expectReject('MIS 他人表态', y.id, () => stateTo(y.id, userTok(6, '开发乙'), y.faultId, '6 号表态'), 409, 'ONLINE_FAULT_DATA_CONFLICT');
    assert.strictEqual(await mainSt(y.id), '线上异常', 'MIS 他人表态：没有触发自动排除');
    assert.deepStrictEqual(await allStmts(), beforeAll, 'MIS 他人表态：整张表态表零变化');
    // 事务侧 3：开始修复 → 409，no_code_reason 等花名册列不写（expectReject 比对整张单花名册 / 主表 / 时间线零变化）
    await expectReject('MIS 开始修复', y.id, () => fixTo(y.id, userTok(6, '开发乙'), { fault_id: y.faultId }), 409, 'ONLINE_FAULT_DATA_CONFLICT');
    assert.strictEqual(await mainSt(y.id), '线上异常', 'MIS 开始修复：主状态不变');
    // 权限先于硬门：无权者（建单人 14，非在册开发）仍是 403
    await expectReject('MIS 无权者开始修复', y.id, () => fixTo(y.id, creatorTok(), { fault_id: y.faultId }), 403, 'ONLINE_FAULT_NOT_OPERABLE_DEV');
    // 取消不加门：管理员出口照常 200
    const rc = await cancelTo(y.id, adminTok, y.faultId, 'MIS：错配数据下管理员取消');
    assert.strictEqual(rc.status, 200, `MIS：取消不加硬门，应 200，实得 ${rc.status} ${JSON.stringify(rc.body)}`);
    assert.strictEqual(await mainSt(y.id), '已上线', 'MIS：取消后已上线');
  } finally {
    await C.run('DELETE FROM sys_issue_online_fault_statements WHERE id = ?', [bad.lastID]);
  }
  assert.strictEqual(probeTuples(await PROBES.runProbes(C.db)).find(([id]) => id === 'P20')[1], true, 'MIS：清掉错配行后 P20 回到绿');
  ok('[MIS] 错配表态硬门（fault_id 属目标单的未结束轮、issue_id 写别单）：详情不展示、不算已表态，列表投影列仍待处理；表态（本人 / 他人，不触发自动排除）与开始修复一律 409 ONLINE_FAULT_DATA_CONFLICT 且零写入、warn 记单号 / 轮 / 错配行；无权者仍 403；取消不加门 200；P20 亮红并点名错配行');
}

// ── [O] OA 号与手动通知开发：线上异常态加入状态集合 ──
async function sectionOaNotify() {
  // 手动通知开发端点读 users.dingtalk_user_id（钉钉替身不真发，只要列在）。R2c 的 F6a 恰好依赖「测试库没有这一列」，所以只在本段（最后一段）才补列。
  await C.run(`ALTER TABLE users ADD COLUMN dingtalk_user_id TEXT`);
  const OA = '20261213001';
  for (const type of FOUR) {
    const f = await mkFault({ type, members: [[5, '开发甲', 'code_submitted']] });
    const r = await call('POST', `/api/sys-issues/${f.id}/set-oa-number`, adminTok, { oa_number: OA });
    assert.strictEqual(r.status, 200, `O ${type}：线上异常态补填 OA 号应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.deepStrictEqual([r.body.oa_number, r.body.changed], [OA, true], `O ${type}`);
    assert.strictEqual((await C.get('SELECT oa_number FROM sys_issues WHERE id = ?', [f.id])).oa_number, OA, `O ${type}：OA 号落库`);
    // 对照：已作废仍不可填
    const v = await mkIssue(type, '已作废');
    const before = await C.get('SELECT oa_number, status FROM sys_issues WHERE id = ?', [v]);
    const rv = await call('POST', `/api/sys-issues/${v}/set-oa-number`, adminTok, { oa_number: OA });
    assert.deepStrictEqual([rv.status, rv.body && rv.body.code], [409, 'OA_NUMBER_STATUS_NOT_ALLOWED'], `O ${type} 对照：已作废不可填，实得 ${rv.status} ${JSON.stringify(rv.body)}`);
    assert.deepStrictEqual(await C.get('SELECT oa_number, status FROM sys_issues WHERE id = ?', [v]), before, `O ${type} 对照：已作废单零变化`);
  }
  ok('[O1] OA 号：四类单（feature / improvement / bug / config）在线上异常态都能补填并落库；对照：已作废仍 409 OA_NUMBER_STATUS_NOT_ALLOWED 且零变化');

  for (const type of FOUR) {
    const f = await mkFault({ type, members: [[5, '开发甲', 'code_submitted']] });
    const r = await call('POST', `/api/sys-issues/${f.id}/notify-developer`, adminTok, { dev_user_id: 5 });
    assert.strictEqual(r.status, 200, `O ${type}：线上异常态手动通知开发应 200，实得 ${r.status} ${JSON.stringify(r.body)}`);
    assert.strictEqual(r.body.dev_user_id, 5, `O ${type}`);
    assert.strictEqual(r.body.notify_status, 'sent', `O ${type}：钉钉替身返回成功 → sent`);
    // 对照：已作废
    const v = await mkIssue(type, '已作废');
    await mkMember(v, 5, '开发甲', 'code_submitted');
    const rv = await call('POST', `/api/sys-issues/${v}/notify-developer`, adminTok, { dev_user_id: 5 });
    assert.deepStrictEqual([rv.status, rv.body && rv.body.code], [409, 'STATUS_NOT_NOTIFIABLE'], `O ${type} 对照：已作废不可通知开发，实得 ${rv.status} ${JSON.stringify(rv.body)}`);
  }
  ok('[O2] 手动通知开发：四类单（bug 用原常量、变更流用 *_CHANGE、config 用 *_CONFIG）在线上异常态都能发（真实端点，钉钉替身返回成功 → sent）；对照：已作废仍 409 STATUS_NOT_NOTIFIABLE');
}

// ───────────────────────── 入口 ─────────────────────────

const SECTIONS = [sectionRebuild, sectionFreeze,
  sectionReport, sectionReportReject, sectionStatement, sectionCancel, sectionScreenshotFail, sectionDownload, sectionEngineRejects,
  sectionFixCore, sectionFixRoster, sectionFixFastRelease, sectionFixZeroPerson, sectionFixPostcheck, sectionFixNoCodeFollowUp, sectionFixReject, sectionFixEngineRejects,
  sectionVoidHoldBind, sectionVoidClose, sectionResume,
  sectionDetail, sectionPendingCol, sectionDeleteCascade,
  sectionDetailRace, sectionAllStated, sectionMismatchGate,   // R2-V 追加的三段：插在 sectionOaNotify 之前（它要 ALTER users 补 dingtalk_user_id 列，必须最后）
  sectionOaNotify];   // R2e 追加的四段；后续批次往这里追加，不改已有组

function cleanupTmp() {
  for (const f of fs.readdirSync(TMP_DIR)) fs.unlinkSync(path.join(TMP_DIR, f));
  fs.rmdirSync(TMP_DIR);
}

(async () => {
  await testEnv.ready();   // 先于任何库 / 文件 / 网络 I/O：隔离实例就绪（永不回落 3000、永不指向业务库）
  TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-of-flow-'));
  let code = 0;
  try {
    adminTok = jwt.sign({ id: 1, username: 'admin', display_name: '管理员', role: 'admin' }, SECRET);
    process.env.SYS_TEST_HOOKS = '1';   // 被测模块在 openCase 里才首次加载：钩子开关须先于它设置（R2b 登记截图失败路径用）
    C = openCase(path.join(TMP_DIR, 'flow.db'));
    C.mod.initSchema();
    await waitReady(C);
    await C.run(`CREATE TABLE users (id INTEGER PRIMARY KEY, username TEXT, display_name TEXT, role TEXT, status TEXT DEFAULT 'active', phone TEXT)`);
    await C.run(`INSERT INTO users (id, username, display_name, role, status) VALUES
      (1,'admin','管理员','admin','active'),
      (5,'dev5','开发甲','user','active'),(6,'dev6','开发乙','user','active'),(8,'dev8','开发丙','user','active'),
      (10,'dev10','开发丁','user','active'),(11,'dev11','开发戊','user','active'),(14,'dev14','开发己','user','active'),
      (12,'dev12','停用甲','user','disabled'),(9,'viewer9','观察员','viewer','active'),
      (13,'dev13','无角色账号',NULL,'active')`);   // [R2e 修复批] 13 号 role = NULL（老账号可能没角色）：isOperableAccount 只拒 viewer，NULL 应可操作；SQL 侧 \`role != 'viewer'\` 会把 NULL 误判不可操作
    const app = express();
    app.use(express.json());
    app.use('/api', C.mod.router);
    server = await listenOnSafePort(app);
    port = server.address().port;
    ok('readiness ready + HTTP 回环服务起（admin1 / dev5,6,8,10,11,14 / 停用 12 / viewer9 / 无角色 13；99 号无账号行）');
    for (const section of SECTIONS) await section();
  } catch (e) {
    console.error(`\n[失败] ${e && e.message}\n${e && e.stack}`);
    code = 1;
  }
  try { if (server) await new Promise(r => server.close(r)); } catch (e) { console.error('关 HTTP 服务失败：', e && e.message); code = 1; }
  try { if (C) await C.close(); } catch (e) { console.error('关库失败：', e && e.message); code = 1; }
  try { await testEnv.teardown(); } catch (e) { console.error('teardown 失败：', e && e.message); code = 1; }
  if (code === 0) {
    try { cleanupTmp(); } catch (e) { console.error(`清理临时目录失败（保留现场）：${TMP_DIR} :: ${e && e.message}`); code = 1; }
  } else {
    console.error(`保留现场：${TMP_DIR}`);
  }
  if (code === 0) console.log(`\n[全部通过] ${passed}/${passed} 项 ✓ #252 线上异常 R2a / R2b / R2c / R2d / R2e 流程验证（重建段提取 + 暂缓期冻结花名册 + 登记 / 表态 / 取消 / 截图下载 + 开始修复 + 修复批 1：no_code 事件 / 加群名单 / 后置条件 / 恒真探针 + R2d：作废 / 暂缓轮次绑定、作废结束本轮、恢复双源与轮次核对、负责人库值、routeKind + R2e：详情 online_fault 块与能力位、待我处理投影列对拍、删除级联与审计快照、OA 与通知集合）通过；含 1 项就绪检查 + ${tags.length} 个标签项：${tags.join('、')}`);
  testEnv.finish(code);
})().catch(async (e) => {
  console.error('verify-sys-online-fault-flow 启动失败：', e && e.stack || e);
  try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

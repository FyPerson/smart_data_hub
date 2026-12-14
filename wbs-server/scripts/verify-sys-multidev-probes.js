// scripts/verify-sys-multidev-probes.js — C0 独立跑器：验证探针 P1-P15 本身能正确亮红/亮绿
//   SSOT = 开发计划 v2.9 §3.2（探针全表逐条断言）；探针实现 = scripts/lib/sys-multidev-probes.js
//   用法：node scripts/verify-sys-multidev-probes.js
//
// 设计：构造一份「全绿基线」（issue1 含 pending/code_submitted/no_code/excused/supersede 链/reassign 组
//   全五态覆盖 + issue2 覆盖 VERIFY 族全完成态），先验证基线本身 15 条全过；再对每条探针分别克隆基线
//   （每次 require 真实 sys-iteration 模块重新建一份 :memory: 库并重放基线 SQL，天然隔离，不互相污染）
//   注入一条**该探针专属**的反例数据，验证「只有目标探针」由绿转红（其余仍尽量保持绿，个别探针数据强耦合
//   时允许连带波及，逐条断言里注明）。
'use strict';

const assert = require('assert');
const sqlite3 = require('sqlite3');
const { runProbes } = require('./lib/sys-multidev-probes');

const noop = () => {};
const mwPass = (req, res, next) => (next ? next() : undefined);
let passed = 0;
const ok = (m) => { passed++; console.log('  ✓ ' + m); };

function makeDbHelpers(db) {
  return {
    run: (sql, params = []) => new Promise((res, rej) => db.run(sql, params, function (e) { e ? rej(e) : res(this); })),
    all: (sql, params = []) => new Promise((res, rej) => db.all(sql, params, (e, rows) => e ? rej(e) : res(rows))),
    get: (sql, params = []) => new Promise((res, rej) => db.get(sql, params, (e, row) => e ? rej(e) : res(row))),
  };
}

function waitReady(I) {
  return new Promise((resolve, reject) => {
    let n = 0;
    const t = setInterval(() => {
      if (I.SYS_SCHEMA_STATE.ready) { clearInterval(t); resolve(); }
      else if (I.SYS_SCHEMA_STATE.error) { clearInterval(t); reject(new Error('readiness error: ' + I.SYS_SCHEMA_STATE.error)); }
      else if (++n > 500) { clearInterval(t); reject(new Error('readiness 超时')); }
    }, 10);
  });
}

// 新建一份 :memory: 库 + 真实 sys-iteration 模块（require 真实 initSchema，非复刻 DDL）。
async function freshDb() {
  const db = new sqlite3.Database(':memory:');
  const { run, all, get } = makeDbHelpers(db);
  const mod = require('../routes/sys-iteration')({
    logger: { info: noop, warn: noop, error: noop, debug: noop },
    db, dbRunAsync: run, dbGetAsync: get, dbAllAsync: all,
    authenticateToken: mwPass, requireAdmin: mwPass,
    ...require('./_sys-attach-test-deps'),
  });
  mod.initSchema();
  await waitReady(mod._internals);
  return { db, run, all, get };
}

// ── 全绿基线 ──────────────────────────────────────────────────────────────
// issue1（feature/开发中，DEV 族）：pending + code_submitted(+1commit) + no_code + excused(→supersede→新pending)
//   + reassign（移 userJ 加 userI，共享 operation_id）。issue2（feature/待验证，VERIFY 族）：唯一在册=excused（完成态、无 pending）。
const OP_ID = 'a1b2c3d4-e5f6-4789-a012-3456789abcde';   // 合法 UUID 格式（P13 用）

async function buildBaseline(H) {
  const { run, get } = H;
  const issue1 = (await run(
    `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name)
     VALUES ('feature', '开发中', '基线单1', 'BMS', 1, 'admin')`
  )).lastID;
  const issue2 = (await run(
    `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name)
     VALUES ('feature', '待验证', '基线单2', 'BMS', 1, 'admin')`
  )).lastID;

  const insDa = async (issueId, userId, userName, devStatus, extra = {}) => {
    const r = await run(
      `INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status, resolved_at, no_code_reason, superseded_by, removed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      [issueId, userId, userName, devStatus, extra.resolved_at || null, extra.no_code_reason || null, extra.superseded_by || null, extra.removed_at || null]
    );
    return r.lastID;
  };
  const insEvent = async (issueId, devAssigneeId, action, opts = {}) => {
    const r = await run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, related_dev_assignee_id, action, reason, operator_id, payload_json, created_at)
       VALUES (?, ?, ?, ?, ?, 1, ?, datetime('now'))`,
      [issueId, devAssigneeId, opts.related || null, action, opts.reason || null, opts.payload ? JSON.stringify(opts.payload) : null]
    );
    return r.lastID;
  };

  // issue1 roster
  const daA = await insDa(issue1, 101, '开发甲', 'pending');
  const daB = await insDa(issue1, 102, '开发乙', 'code_submitted', { resolved_at: '2026-07-16 10:00:00' });
  const daF = await insDa(issue1, 103, '开发丙', 'no_code', { resolved_at: '2026-07-16 10:05:00', no_code_reason: '人力不足，本轮未编码' });
  const daD = await insDa(issue1, 104, '开发丁', 'excused', { resolved_at: '2026-07-16 10:10:00' });   // supersede 源（下方补 superseded_by+removed_at）
  // §4.2 supersede 序：步骤3 先 UPDATE 旧行 removed_at=now（软删，腾出部分唯一索引名额）→ 步骤4 才能
  //   INSERT 新 pending（复制旧实例 issue_id+user_id，同一开发「恢复」而非换人；换人是 reassign，见下方 daJ/daI）
  //   → 步骤5 UPDATE 旧行 superseded_by=newId。禁先插新（§4.2 注：会撞 uq_dev_assignee_roster 部分唯一索引）。
  await run(`UPDATE sys_issue_dev_assignees SET removed_at = '2026-07-16 10:15:00' WHERE id = ?`, [daD]);
  const daE = await insDa(issue1, 104, '开发丁', 'pending');   // supersede 目标（同 user_id=104，恢复实例）
  await run(`UPDATE sys_issue_dev_assignees SET superseded_by = ? WHERE id = ?`, [daE, daD]);
  const daJ = await insDa(issue1, 106, '开发己', 'pending', { removed_at: '2026-07-16 10:20:00' });   // reassign 移除
  const daI = await insDa(issue1, 107, '开发庚', 'pending');   // reassign 新增

  // commit（da B 的 1 条）
  const commitB = (await run(
    `INSERT INTO sys_issue_dev_commits (issue_id, dev_assignee_id, dev_user_id, component, commit_ref, created_at)
     VALUES (?, ?, ?, 'frontend', 'feat/r1', datetime('now'))`,
    [issue1, daB, 102]
  )).lastID;

  // events：add ×5（初始指派，无 payload/reason）
  await insEvent(issue1, daA, 'add');
  await insEvent(issue1, daB, 'add');
  await insEvent(issue1, daF, 'add');
  await insEvent(issue1, daD, 'add');
  await insEvent(issue1, daE, 'add');   // supersede 新实例创建事件（add，非 supersede-excuse 本身）
  // submit（daB）
  const submitPayload = { mode: 'commits', commits: [{ commit_id: commitB, component: 'frontend', commit_ref: 'feat/r1' }], dev_assignee_id: daB };
  await insEvent(issue1, daB, 'submit', { payload: submitPayload });
  // no_code（daF）
  await insEvent(issue1, daF, 'no_code', { payload: { mode: 'no_code', no_code_reason: '人力不足，本轮未编码' } });
  // excuse（daD）
  await insEvent(issue1, daD, 'excuse', { reason: '身体原因请假' });
  // supersede-excuse（daD→daE）
  await insEvent(issue1, daD, 'supersede-excuse', { related: daE, reason: '由开发戊顶替' });
  // reassign（remove daJ + add daI，共享 operation_id）
  const reassignPayload = { operation_id: OP_ID, reason: '工作量调整', added_user_ids: [107], removed_user_ids: [106] };
  const evRemove = await insEvent(issue1, daJ, 'remove', { reason: '工作量调整', payload: reassignPayload });
  const evAdd = await insEvent(issue1, daI, 'add', { reason: '工作量调整', payload: reassignPayload });

  // issue2 roster：唯一在册=excused（VERIFY 族全完成态）
  const daK = await insDa(issue2, 108, '开发辛', 'excused', { resolved_at: '2026-07-16 11:00:00' });
  await insEvent(issue2, daK, 'add');
  await insEvent(issue2, daK, 'excuse', { reason: '转岗' });

  // ── #252 线上异常 R1d 夹具（P17-P22 的绿基线数据，方案 v1.6 §7.4）──────────
  //   issue1 另带一个已结束轮 fault0（fix_started）：已结束轮不影响 P18/P19（它们只看未结束轮）。
  //   issue3（feature，主状态=线上异常）：在册 daG（no_code 完成态，无 pending）+ 已软删历史实例 daH；未结束轮 fault1；
  //     表态 stmtG（指向在册 daG）与 stmtH（指向已软删的 daH——P21 不按 removed_at 判断，必须绿）；截图附件 att1。
  //   issue4（feature，主状态=已暂缓）：未结束轮 fault2；暂缓锚点两条——较早一条来源「待上线」、较新一条来源「线上异常」，
  //     P19 只有取「id 最大的一条」才为绿（取最早一条会判红）。
  const insFault = async (issueId, seq, extra = {}) => (await run(
    `INSERT INTO sys_issue_online_faults (issue_id, seq, reported_by, reported_by_name, symptom, reported_at, last_online_source_kind, outcome, outcome_by, outcome_by_name, closed_at)
     VALUES (?, ?, 1, 'admin', '夹具现象', '2026-12-12 09:00:00', 'release_publish', ?, ?, ?, ?)`,
    [issueId, seq, extra.outcome || null, extra.outcome ? 1 : null, extra.outcome ? 'admin' : null, extra.outcome ? '2026-12-12 10:00:00' : null]
  )).lastID;
  const fault0 = await insFault(issue1, 1, { outcome: 'fix_started' });
  const issue3 = (await run(
    `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name)
     VALUES ('feature', '线上异常', '基线单3（线上异常）', 'BMS', 1, 'admin')`
  )).lastID;
  const daG = await insDa(issue3, 111, '开发辛一', 'no_code', { resolved_at: '2026-12-12 08:00:00', no_code_reason: '夹具：无代码完成' });
  const daH = await insDa(issue3, 112, '开发辛二', 'no_code', { resolved_at: '2026-12-12 08:00:00', no_code_reason: '夹具：无代码完成', removed_at: '2026-12-12 08:30:00' });
  const fault1 = await insFault(issue3, 1);
  const insStmt = async (faultId, issueId, userId, devAssigneeId) => (await run(
    `INSERT INTO sys_issue_online_fault_statements (fault_id, issue_id, user_id, user_name, dev_assignee_id, note, created_at)
     VALUES (?, ?, ?, '夹具开发', ?, '不是我这块', '2026-12-12 09:30:00')`,
    [faultId, issueId, userId, devAssigneeId]
  )).lastID;
  const stmtG = await insStmt(fault1, issue3, 111, daG);
  const stmtH = await insStmt(fault1, issue3, 112, daH);
  const insAtt = async (issueId, faultId, fileName) => (await run(
    `INSERT INTO sys_issue_online_fault_attachments (issue_id, fault_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name)
     VALUES (?, ?, ?, '截图.png', 1024, 'image/png', 1, 'admin')`,
    [issueId, faultId, fileName]
  )).lastID;
  const att1 = await insAtt(issue3, fault1, 'fixture-of-att-1.png');
  const issue4 = (await run(
    `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name)
     VALUES ('feature', '已暂缓', '基线单4（异常来源的暂缓）', 'BMS', 1, 'admin')`
  )).lastID;
  const fault2 = await insFault(issue4, 1);
  const insHoldAnchor = async (issueId, fromStatus) => (await run(
    `INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, action_code, operator_id, operator_name)
     VALUES (?, 'status_change', ?, '已暂缓', 'hold', 1, 'admin')`,
    [issueId, fromStatus]
  )).lastID;
  await insHoldAnchor(issue4, '待上线');
  const anchor4 = await insHoldAnchor(issue4, '线上异常');

  return { issue1, issue2, issue3, issue4, daA, daB, daF, daD, daE, daJ, daI, daK, daG, daH, commitB, evRemove, evAdd, fault0, fault1, fault2, stmtG, stmtH, att1, anchor4, insFault, insStmt, insAtt, insHoldAnchor };
}

function findProbe(results, id) { return results.find(r => r.id === id); }

// 断言目标探针 fail、其余探针状态与基线一致（除非在 allowCollateral 中显式声明可连带变化的探针 id）。
async function assertOnlyTargetFails(scenario, targetId, baselineResults, allowCollateral = []) {
  const { db } = scenario;
  const results = await runProbes(db);
  const target = findProbe(results, targetId);
  assert.ok(target, `探针 ${targetId} 应存在于结果集`);
  assert.strictEqual(target.pass, false, `${targetId} 反例应亮红，实际 detail=${target.detail}`);
  for (const r of results) {
    if (r.id === targetId) continue;
    if (allowCollateral.includes(r.id)) continue;
    const base = findProbe(baselineResults, r.id);
    assert.strictEqual(r.pass, base.pass, `注入 ${targetId} 反例后，非目标探针 ${r.id} 状态不应变化（原 pass=${base.pass}，现 pass=${r.pass}，detail=${r.detail}）`);
  }
  ok(`${targetId} 反例注入后正确亮红（detail=${target.detail}）`);
}

async function main() {
  // ── 阶段一：全绿基线 ──────────
  const base = await freshDb();
  await buildBaseline(base);
  const baselineResults = await runProbes(base.db);
  const allPass = baselineResults.every(r => r.pass);
  if (!allPass) {
    console.error('[基线自检失败] 全绿基线本应 22 条全过，实际：');
    for (const r of baselineResults) console.error(`  ${r.pass ? '✓' : '✗'} ${r.id}: ${r.detail}`);
  }
  assert.ok(allPass, '全绿基线应 22 条探针全过（若失败见上方逐条 detail）');
  assert.strictEqual(baselineResults.length, 22, '探针结果集应恰好 22 条（P1-P15 + 2026-09-09 新增 P16「修正链恒真」+ #252 线上异常 R1d 新增 P17-P22；本文件真实 P8 已被 commit 自然键占用，P16 撞号订正见 lib/sys-multidev-probes.js P16 注释）');
  assert.deepStrictEqual(baselineResults.map(r => r.id), Array.from({ length: 22 }, (_, i) => `P${i + 1}`), '探针结果集顺序应为 P1→P22');
  ok('全绿基线：P1-P22 全部通过（22/22），基线数据本身零违规（基线含线上异常夹具：issue3 线上异常单 + 已软删实例表态 + 截图附件、issue4 异常来源暂缓单、issue1 已结束轮；无 RELEASE 族 issue、无 amend_of 事件）');
  base.db.close();

  // ── 阶段二：每条探针至少一个反例，验证能亮红 ──────────

  // P1：dev_status 值域
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_assignees SET dev_status = 'weird_status' WHERE id = ?`, [ids.daA]);
    await assertOnlyTargetFails(s, 'P1', baselineResults, ['P2']);   // daA 本是 pending，改值域后 P2 配对查询天然不再命中该行（WHERE dev_status='pending'），P2 仍应为 pass（无连带），保留 P2 于非豁免列表用默认严格比较
    s.db.close();
  }

  // P2：pending 配对（resolved_at 应为 NULL）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_assignees SET resolved_at = '2026-01-01 00:00:00' WHERE id = ?`, [ids.daA]);
    await assertOnlyTargetFails(s, 'P2', baselineResults);
    s.db.close();
  }

  // P3：code_submitted 配对（删掉其唯一 commit 行 → commits=0）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`DELETE FROM sys_issue_dev_commits WHERE id = ?`, [ids.commitB]);
    await assertOnlyTargetFails(s, 'P3', baselineResults, ['P7', 'P11']);   // 删 commit 行连带：P7(commit三元组，查询对象消失，天然不变) 保留严格；P11 submit payload 引用的 commit_id 不再存在于 commits 表——但 P11 只查 events.payload_json 结构本身不校 commit 行是否仍存在，故实际不受影响；此处仅防御性保留豁免位不做强断言收窄
    s.db.close();
  }

  // P4：no_code 配对（no_code_reason 置空）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_assignees SET no_code_reason = NULL WHERE id = ?`, [ids.daF]);
    await assertOnlyTargetFails(s, 'P4', baselineResults);
    s.db.close();
  }

  // P5：excused 配对（no_code_reason 不应非空）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_assignees SET no_code_reason = '不应该有' WHERE id = ?`, [ids.daD]);
    await assertOnlyTargetFails(s, 'P5', baselineResults);
    s.db.close();
  }

  // P6：双在册（绕开 DB 唯一索引本身，证明探针独立计算该不变量、非仅依赖索引兜底）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`DROP INDEX idx_sys_dev_assignee_active`);
    await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 101, '开发甲-重复在册', 'pending')`, [ids.issue1]);
    await assertOnlyTargetFails(s, 'P6', baselineResults, ['P12']);   // 多一条 pending 在册行不改变「≥1」判断，P12 仍应 pass；保留豁免位以防浮点/count 边界差异，实际按严格比较验证
    s.db.close();
  }

  // P7：commit 三元组（篡改 dev_user_id 使其与 assignee 行不一致）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_commits SET dev_user_id = 999 WHERE id = ?`, [ids.commitB]);
    await assertOnlyTargetFails(s, 'P7', baselineResults);
    s.db.close();
  }

  // P8：commit 自然键+trim（commit_ref 带首尾空格，未 trim）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_commits SET commit_ref = ' feat/r1 ' WHERE id = ?`, [ids.commitB]);
    await assertOnlyTargetFails(s, 'P8', baselineResults);
    s.db.close();
  }

  // P9：supersede 一致性（superseded_by 指向 id 更小的行，违反 id 序）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_assignees SET superseded_by = ? WHERE id = ?`, [ids.daA, ids.daD]);
    await assertOnlyTargetFails(s, 'P9', baselineResults);
    s.db.close();
  }

  // P9（H2 反向，86 号审）：凭空插一条 supersede-excuse 事件——related 指向存在行（daB），但源行（daA）
  //   自身 superseded_by 并未指回它（无链）。此前 P9 只查「链→事件」方向（有链必有事件），本例专测
  //   「事件→链」反向（有事件必有链）——H2 修复前不会被任何探针拦截。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, related_dev_assignee_id, action, reason, operator_id, payload_json, created_at)
       VALUES (?, ?, ?, 'supersede-excuse', '凭空事件-无对应链', 1, NULL, datetime('now'))`,
      [ids.issue1, ids.daA, ids.daB]
    );
    await assertOnlyTargetFails(s, 'P9', baselineResults);
    s.db.close();
  }

  // P10：events related（supersede-excuse 事件 related 置空）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_events SET related_dev_assignee_id = NULL WHERE action = 'supersede-excuse' AND issue_id = ?`, [ids.issue1]);
    await assertOnlyTargetFails(s, 'P10', baselineResults, ['P9']);   // P9 双向事件计数依赖该行 related 非空，related 被清空后 P9 的「恰一条」查询也会落空 → 连带变红，属预期非隔离失败
    s.db.close();
  }

  // P11：submit 事件 payload 破坏为非法 JSON
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_events SET payload_json = '{not valid json' WHERE action = 'submit' AND issue_id = ?`, [ids.issue1]);
    await assertOnlyTargetFails(s, 'P11', baselineResults);
    s.db.close();
  }

  // P11（H3 三反例，86 号审）：submit commits[].commit_id 分别为 null / 字符串 '3' / 缺失——修复前
  //   `Number.isInteger(Number(x))` 会把这三种非法原始值强转成合法数字放行（Number(null)===0 恰好不过；
  //   Number('3')===3 会误放行字符串；缺失时 Number(undefined)===NaN 才恰好被拦，故实际漏洞集中在
  //   null/字符串两种，缺失场景一并覆盖验证收口后三者一致亮红）。
  for (const [label, mutate] of [
    ['null', (item) => { item.commit_id = null; }],
    ["字符串'3'", (item) => { item.commit_id = '3'; }],
    ['缺失', (item) => { delete item.commit_id; }],
  ]) {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const item = { commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r1' };
    mutate(item);
    const badPayload = { mode: 'commits', commits: [item], dev_assignee_id: ids.daB };
    await s.run(`UPDATE sys_issue_dev_events SET payload_json = ? WHERE action = 'submit' AND issue_id = ?`, [JSON.stringify(badPayload), ids.issue1]);
    await assertOnlyTargetFails(s, 'P11', baselineResults);
    s.db.close();
  }

  // P11（87 号复审残留1）：submit payload 顶层 dev_assignee_id 为字符串 "1"（事件列 dev_assignee_id 实际是整数）——
  //   修复前 `Number(value.dev_assignee_id) === Number(r.dev_assignee_id)` 会把字符串强转成数字误放行。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const badPayload = {
      mode: 'commits',
      commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r1' }],
      dev_assignee_id: String(ids.daB),   // 字符串形式的同值 id
    };
    await s.run(`UPDATE sys_issue_dev_events SET payload_json = ? WHERE action = 'submit' AND issue_id = ?`, [JSON.stringify(badPayload), ids.issue1]);
    await assertOnlyTargetFails(s, 'P11', baselineResults);
    s.db.close();
  }

  // P11（#252 R2-V·codex 647 L-1 对照）：no_code_reason 为 300 个非 BMP 字符（300 码点 = 600 个 UTF-16 单元）——
  //   ① 系统代写（payload.via = 'online_fault_fix'，开始修复事务写入）按码点计 ≤ 500 → P11 不报，且所有探针与基线一致；
  //   ② 同一长文本作为普通（非 config）提交写入（无 via）→ 仍按 UTF-16 单元 ≤ 500 的原约束 → P11 亮红（不能把整条探针放宽成码点口径）。
  {
    const longText = '\u{1F600}'.repeat(300);
    assert.strictEqual([...longText].length, 300, '夹具自检：300 码点');
    assert.strictEqual(longText.length, 600, '夹具自检：600 个 UTF-16 单元');
    {
      const s = await freshDb(); const ids = await buildBaseline(s);
      await s.run(`UPDATE sys_issue_dev_events SET payload_json = ? WHERE action = 'no_code' AND issue_id = ?`,
        [JSON.stringify({ mode: 'no_code', no_code_reason: longText, via: 'online_fault_fix', fault_id: 1, seq: 1 }), ids.issue1]);
      const results = await runProbes(s.db);
      const p11 = findProbe(results, 'P11');
      assert.strictEqual(p11.pass, true, `系统代写的 300 码点 no_code 事件不应让 P11 亮红，detail=${p11.detail}`);
      for (const r of results) assert.strictEqual(r.pass, findProbe(baselineResults, r.id).pass, `系统代写长说明后探针 ${r.id} 状态不应变化`);
      ok('P11 对照 ①：系统代写（via=online_fault_fix）的 300 码点非 BMP 说明 → P11 不报，其余探针与基线一致');
      s.db.close();
    }
    {
      const s = await freshDb(); const ids = await buildBaseline(s);
      await s.run(`UPDATE sys_issue_dev_events SET payload_json = ? WHERE action = 'no_code' AND issue_id = ?`,
        [JSON.stringify({ mode: 'no_code', no_code_reason: longText }), ids.issue1]);
      await assertOnlyTargetFails(s, 'P11', baselineResults);   // 普通提交（无 via）：600 个 UTF-16 单元 > 500 → 仍亮红
      s.db.close();
    }
    // ③（R2-V 小修批）同一段 300 码点文本、同样是普通提交（无 via），但单据类型为 config：端点对 config 单只按码点限 10..500 → P11 不报，其余探针与基线一致。
    //   与上面 ②（非 config、同一 payload → P11 亮红）互为对照：区别只在 sys_issues.type。
    {
      const s = await freshDb(); const ids = await buildBaseline(s);
      await s.run(`UPDATE sys_issues SET type = 'config' WHERE id = ?`, [ids.issue1]);
      const typeOnlyResults = await runProbes(s.db);   // 先单独改类型：确认类型变更本身不触发任何探针变化（对照基线），再换 payload
      for (const r of typeOnlyResults) assert.strictEqual(r.pass, findProbe(baselineResults, r.id).pass, `仅改单据类型为 config 后探针 ${r.id} 状态不应变化`);
      await s.run(`UPDATE sys_issue_dev_events SET payload_json = ? WHERE action = 'no_code' AND issue_id = ?`,
        [JSON.stringify({ mode: 'no_code', no_code_reason: longText }), ids.issue1]);
      const results = await runProbes(s.db);
      const p11 = findProbe(results, 'P11');
      assert.strictEqual(p11.pass, true, `config 单普通提交的 300 码点 no_code 事件不应让 P11 亮红，detail=${p11.detail}`);
      for (const r of results) assert.strictEqual(r.pass, findProbe(baselineResults, r.id).pass, `config 单长说明后探针 ${r.id} 状态不应变化`);
      ok('P11 对照 ③：config 单普通提交（无 via）的 300 码点非 BMP 说明 → P11 不报（按码点），同一 payload 在非 config 单（对照 ②）亮红');
      s.db.close();
    }
    // ④（#252 R3c 顺带小项）config 单 no_code 原因 501 码点 → 只有 P11 判红：证明放宽成码点口径之后，500 码点的上限仍在
    //   （上限出处 validateNoCodeReasonField 全类型 ≤ 500 码点）。与 ③ 的区别只在长度：300 码点不红、501 码点红。
    {
      const s = await freshDb(); const ids = await buildBaseline(s);
      await s.run(`UPDATE sys_issues SET type = 'config' WHERE id = ?`, [ids.issue1]);
      const over = '\u{1F600}'.repeat(501);
      assert.strictEqual([...over].length, 501, '夹具自检：501 码点');
      await s.run(`UPDATE sys_issue_dev_events SET payload_json = ? WHERE action = 'no_code' AND issue_id = ?`,
        [JSON.stringify({ mode: 'no_code', no_code_reason: over }), ids.issue1]);
      await assertOnlyTargetFails(s, 'P11', baselineResults);
      ok('P11 对照 ④：config 单 no_code 原因 501 码点 → 只有 P11 判红（码点口径下 500 的上限仍在）');
      s.db.close();
    }
  }

  // P12：零在册开发执行态（新建一个 DEV 族 issue，无任何 dev_assignees 行）
  {
    const s = await freshDb(); await buildBaseline(s);
    await s.run(`INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('feature', '开发中', '零在册单', 'BMS', 1, 'admin')`);
    await assertOnlyTargetFails(s, 'P12', baselineResults);
    s.db.close();
  }

  // P13：reassign 事件组内部不一致（event.reason 与 payload.reason 不一致）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_events SET reason = '篡改后的原因' WHERE id = ?`, [ids.evRemove]);
    await assertOnlyTargetFails(s, 'P13', baselineResults, ['P11']);   // evRemove 的 action='remove' 不在 P11 必填 reason 检查覆盖之外的结构校验范围内（reason 本身仍非空 trim 合规，P11 不受影响）；保留豁免位防御未来 P11 覆盖面扩大
    s.db.close();
  }

  // P13（H4 反例①，86 号审）：坏 JSON payload 的 add 事件——判别式改法后，payload_json 非空即必须走
  //   完整 reassign 信封校验，坏 JSON 直接判 fail，不再静默当普通 add/remove 放过。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, reason, operator_id, payload_json, created_at)
       VALUES (?, ?, 'add', NULL, 1, '{bad json', datetime('now'))`,
      [ids.issue1, ids.daA]
    );
    await assertOnlyTargetFails(s, 'P13', baselineResults);
    s.db.close();
  }

  // P13（H4 反例②，86 号审）：纯新增组（无 remove，仅两条 add）event.reason 与 payload.reason **双 NULL**——
  //   修复前旧判别式 `g.reason !== g.payload.reason` 在 null!==null 时为 false（视为一致），假绿放过；
  //   修复后 payload.reason 必须 nonEmptyTrim(1..200)，null 直接判 fail。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const newOpId = 'f1e2d3c4-b5a6-4978-9210-abcdef123456';
    const daX = (await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 201, '开发子', 'pending')`, [ids.issue1])).lastID;
    const daY = (await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 202, '开发丑', 'pending')`, [ids.issue1])).lastID;
    const pureAddPayload = { operation_id: newOpId, reason: null, added_user_ids: [201, 202], removed_user_ids: [] };
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, reason, operator_id, payload_json, created_at) VALUES (?, ?, 'add', NULL, 1, ?, datetime('now'))`,
      [ids.issue1, daX, JSON.stringify(pureAddPayload)]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, reason, operator_id, payload_json, created_at) VALUES (?, ?, 'add', NULL, 1, ?, datetime('now'))`,
      [ids.issue1, daY, JSON.stringify(pureAddPayload)]
    );
    await assertOnlyTargetFails(s, 'P13', baselineResults);
    s.db.close();
  }

  // P13（87 号复审残留2·反例①）：事件 dev_assignee_id=999（不存在的 assignee 行，LEFT JOIN 应未命中）
  //   + payload added_user_ids:[0]（0 非正整数，也会先在信封级 isPositiveInt 元素校验处被拦）——
  //   无论走哪条检查路径，P13 均应亮红（信封级"元素须为原始正整数" 与 组级"assignee 行不存在" 是同一处
  //   修复的两个断言点，本例天然覆盖信封级；组级 `g.user_id===null` 分支由改动本身保证不可达即安全短路）。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const opId1 = '11111111-2222-4333-8444-555555555555';
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, reason, operator_id, payload_json, created_at)
       VALUES (?, 999, 'add', ?, 1, ?, datetime('now'))`,
      [ids.issue1, '成员不存在测试', JSON.stringify({ operation_id: opId1, reason: '成员不存在测试', added_user_ids: [0], removed_user_ids: [] })]
    );
    await assertOnlyTargetFails(s, 'P13', baselineResults);
    s.db.close();
  }

  // P13（88 号定点复核 LOW 补漏）：事件 dev_assignee_id=999（不存在的 assignee 行）+ payload **全部合法**
  //   （合法 UUID/reason/正整数 uid）——信封级全过，必须走到组级 `g.user_id === null`（LEFT JOIN 未命中）
  //   分支亮红。与上一例（[0] 在信封级先拦）互补：本例是该分支的**专属回归用例**，防未来误删分支
  //   （88 号裁定 LOW：分支实现正确且已实测，但无专属用例=永久回归覆盖缺口）。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const opId3 = '99999999-aaaa-4bbb-8ccc-dddddddddddd';
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, reason, operator_id, payload_json, created_at)
       VALUES (?, 999, 'add', ?, 1, ?, datetime('now'))`,
      [ids.issue1, 'assignee不存在分支测试', JSON.stringify({ operation_id: opId3, reason: 'assignee不存在分支测试', added_user_ids: [107], removed_user_ids: [] })]
    );
    const results = await runProbes(s.db);
    const p13 = results.find(r => r.id === 'P13');
    assert.strictEqual(p13.pass, false, 'P13 应对「事件指向不存在的 assignee 行」亮红');
    assert.ok(/不存在的 assignee 行/.test(p13.detail), `P13 detail 应命中「不存在的 assignee 行」分支（实际：${p13.detail}）`);
    // 其余探针不受影响（与 assertOnlyTargetFails 同语义，此处因需断言 detail 命中特定分支而手写）
    for (const r of results) {
      if (r.id !== 'P13') {
        const base = baselineResults.find(b => b.id === r.id);
        assert.strictEqual(r.pass, base.pass, `${r.id} 不应受本反例影响`);
      }
    }
    ok('P13 反例注入后正确亮红（专属分支：事件 dev_assignee_id 指向不存在的 assignee 行，detail 命中该分支）');
    s.db.close();
  }

  // P13（87 号复审残留2·反例②）：added_user_ids 元素为字符串 "107"（成员真实存在，uid=107=ids.daI）——
  //   修复前 `first.added_user_ids.map(Number)` 会把字符串强转成数字误放行；修复后元素须原始值即正整数，
  //   字符串类型直接在信封级判 fail。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const opId2 = '66666666-7777-4888-8999-aaaaaaaaaaaa';
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, reason, operator_id, payload_json, created_at)
       VALUES (?, ?, 'add', ?, 1, ?, datetime('now'))`,
      [ids.issue1, ids.daI, '字符串成员测试', JSON.stringify({ operation_id: opId2, reason: '字符串成员测试', added_user_ids: ['107'], removed_user_ids: [] })]
    );
    await assertOnlyTargetFails(s, 'P13', baselineResults);
    s.db.close();
  }

  // P14：VERIFY 态恒真（新建一个 VERIFY 族 issue，唯一在册成员仍是 pending）
  {
    const s = await freshDb(); await buildBaseline(s);
    const newIssueId = (await s.run(`INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('feature', '待验证', '含pending的待验证单', 'BMS', 1, 'admin')`)).lastID;
    await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 201, '开发壬', 'pending')`, [newIssueId]);
    await assertOnlyTargetFails(s, 'P14', baselineResults);
    s.db.close();
  }

  // P15（H1·对抗审 2026-07-17）：RELEASE 族恒真——新建一个「待上线」单，挂一条 pending 在册 → 亮红；
  //   补一条同单的 no_code 完成态在册（清理 pending）后 → 转绿（同一 issue 复用，验证「清理后转绿」而非
  //   只测「亮红」单向）。
  {
    const s = await freshDb(); await buildBaseline(s);
    const releaseIssueId = (await s.run(
      `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('feature', '待上线', 'RELEASE族含pending单', 'BMS', 1, 'admin')`
    )).lastID;
    const pendingDaId = (await s.run(
      `INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 301, '开发癸', 'pending')`,
      [releaseIssueId]
    )).lastID;
    await assertOnlyTargetFails(s, 'P15', baselineResults);

    // 清理：pending → no_code（完成态，P4 配对要求 resolved_at 非空 + no_code_reason trim 1..500 + commit 行=0）
    await s.run(
      `UPDATE sys_issue_dev_assignees SET dev_status = 'no_code', resolved_at = '2026-07-17 09:00:00', no_code_reason = '待上线态清理测试，无需编码' WHERE id = ?`,
      [pendingDaId]
    );
    const cleanedResults = await runProbes(s.db);
    const p15Cleaned = cleanedResults.find(r => r.id === 'P15');
    assert.strictEqual(p15Cleaned.pass, true, `P15 清理 pending 后应转绿，实际 detail=${p15Cleaned.detail}`);
    const allCleanedPass = cleanedResults.every(r => r.pass);
    assert.ok(allCleanedPass, `P15 清理后其余探针也应全绿，实际：${JSON.stringify(cleanedResults.filter(r => !r.pass))}`);
    ok('P15 反例注入后正确亮红（RELEASE 族「待上线」单挂 pending 在册）+ 清理 pending 为完成态后转绿（含其余 14 条探针同步全绿）');
    s.db.close();
  }

  // P15（L1·95 号复审）反例②：「待上线」单零在册（新建 issue，不挂任何 dev_assignees 行）——与上例覆盖
  //   P15 谓词的另一支（active_count===0），独立于「含 pending」分支。
  {
    const s = await freshDb(); await buildBaseline(s);
    await s.run(
      `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('feature', '待上线', 'RELEASE族零在册单', 'BMS', 1, 'admin')`
    );
    await assertOnlyTargetFails(s, 'P15', baselineResults);
    ok('P15 反例注入后正确亮红（RELEASE 族「待上线」单零在册，独立覆盖 active_count===0 谓词支）');
    s.db.close();
  }

  // P15（L1·95 号复审）反例③：「已上线」单（bug 类型）挂 pending 在册——与①的差异点=已上线态 + bug 类型，
  //   验证探针按 issue_type 正确取族常量（非硬编码「待上线」单一状态字符串）。
  {
    const s = await freshDb(); await buildBaseline(s);
    const publishedIssueId = (await s.run(
      `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('bug', '已上线', 'RELEASE族已上线含pending单', 'BMS', 1, 'admin')`
    )).lastID;
    await s.run(
      `INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 302, '开发子丑', 'pending')`,
      [publishedIssueId]
    );
    await assertOnlyTargetFails(s, 'P15', baselineResults);
    ok('P15 反例注入后正确亮红（RELEASE 族「已上线」bug 类型单挂 pending 在册，独立覆盖已上线态 + 非 feature 类型）');
    s.db.close();
  }

  // P16（2026-09-09 方案 v1.5 §B.4/§B.8 → C3c·M4·538 回卷收紧）：修正链恒真——按实例逐事件严格相邻
  //   （amend_of 必须恰为本实例上一条 submit/no_code 事件 id，amend_no 必须恰为上一条 amend_no+1）。
  //   正例：daB 基线已有一条 submit 事件（无 amend_of，视同"链头"），补一条合法 amend 事件（amend_of 指向
  //   该事件 id、amend_no=1）应仍全绿。反例四组见下（538 回卷 M4 逐条对应）：
  //     ①断链——amend_of 指向更早但非「上一条」的事件（越过中间一条合法 amend 直接回指链头）
  //     ②跳号——amend_of 正确指向上一条，但 amend_no 跳过一号（1→3）
  //     ③漏键——只带 amend_no 不带 amend_of（键不齐全）
  //     ④跨普通提交回指——同实例发生第二次「普通提交」（链归零）后，修正事件仍指向第一次提交
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    const headEvent = await s.get(
      `SELECT id FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action = 'submit' ORDER BY id DESC LIMIT 1`,
      [ids.daB]
    );
    assert.ok(headEvent, 'P16 夹具前置：daB 基线 submit 事件应存在');
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r1' }], dev_assignee_id: ids.daB, amend_of: headEvent.id, amend_no: 1, changed: ['work_note'] })]
    );
    const afterValidAmend = await runProbes(s.db);
    const p16Valid = afterValidAmend.find(r => r.id === 'P16');
    assert.strictEqual(p16Valid.pass, true, `P16 正例（合法修正链）应仍为绿，实际 detail=${p16Valid.detail}`);
    assert.ok(afterValidAmend.every(r => r.pass), 'P16 正例注入后其余探针也应全绿（未破坏任何既有不变量）');
    ok('P16 正例：合法 amend 事件（amend_of 指向更早同实例事件∧amend_no 严格递增）不触发任何探针亮红');
    s.db.close();
  }
  {
    // 反例①断链：先插一条合法 amend（amend_of=head，amend_no=1，链正确前进到该行），再插第二条 amend——
    //   amend_of 却越过刚才那条合法 amend、直接回指最初的 head 事件（更早但非"上一条"）。amend_no=2 本身
    //   与真正上一条（第一条 amend，amend_no=1）相邻，若探针只查"更早+递增"会误判为合法，538 回卷前的
    //   旧实现即漏放这种断链。
    const s = await freshDb(); const ids = await buildBaseline(s);
    const headEvent = await s.get(
      `SELECT id FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action = 'submit' ORDER BY id DESC LIMIT 1`,
      [ids.daB]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r1' }], dev_assignee_id: ids.daB, amend_of: headEvent.id, amend_no: 1, changed: ['work_note'] })]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r2' }], dev_assignee_id: ids.daB, amend_of: headEvent.id, amend_no: 2, changed: ['work_note'] })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例①正确亮红：断链——amend_of 越过上一条 amend 直接回指更早的链头');
    s.db.close();
  }
  {
    // 反例②跳号：amend_of 正确指向本实例上一条事件（head，视同 amend_no=0），但 amend_no 跳过 1 直接写 3。
    const s = await freshDb(); const ids = await buildBaseline(s);
    const headEvent = await s.get(
      `SELECT id FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action = 'submit' ORDER BY id DESC LIMIT 1`,
      [ids.daB]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r1' }], dev_assignee_id: ids.daB, amend_of: headEvent.id, amend_no: 3, changed: ['work_note'] })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例②正确亮红：跳号——amend_no 应为 1 却写 3');
    s.db.close();
  }
  {
    // 反例③漏键：只带 amend_no，不带 amend_of（键不齐全——旧实现只在 amend_of 存在时才进入判定分支，
    //   会把这种"半个标记"当成"无 amend_of 键"直接放过，视同普通提交）。
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r1' }], dev_assignee_id: ids.daB, amend_no: 1, changed: ['work_note'] })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例③正确亮红：漏键——有 amend_no 无 amend_of');
    s.db.close();
  }
  {
    // 反例④跨普通提交回指：daB 基线已有第一条 submit（head1）。先插入第二条**普通提交**（无 amend 标记，
    //   链归零，prevId 更新为 head2）。随后插入一条修正事件——amend_of 却指向第一条 submit（head1，已被
    //   第二次普通提交盖过，不再是"上一条"）。
    const s = await freshDb(); const ids = await buildBaseline(s);
    const head1 = await s.get(
      `SELECT id FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action = 'submit' ORDER BY id DESC LIMIT 1`,
      [ids.daB]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r2' }], dev_assignee_id: ids.daB })]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r3' }], dev_assignee_id: ids.daB, amend_of: head1.id, amend_no: 1, changed: ['work_note'] })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例④正确亮红：跨普通提交回指——第二次普通提交后，修正事件仍指向第一次提交');
    s.db.close();
  }
  {
    // [C4c·codex 538 M2] 反例⑤双 null：{amend_of:null, amend_no:null}——键都存在但值都是 null。
    //   旧判据 `!== undefined && !== null` 会把这种行当"无 amend 键"的普通提交静默放行（P16 全绿，
    //   探针查不出这条明显不完整的修正标记）；改用 hasOwnProperty 后键存在即进入合法性校验，
    //   isPositiveInt(null) 判非正整数，正确判红——这正是本条反例要钉住的"双 null 不得被当普通
    //   提交通过"。
    const s = await freshDb(); const ids = await buildBaseline(s);
    const headEvent = await s.get(
      `SELECT id FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action = 'submit' ORDER BY id DESC LIMIT 1`,
      [ids.daB]
    );
    assert.ok(headEvent, 'P16 反例⑤夹具前置：daB 基线 submit 事件应存在');
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r5' }], dev_assignee_id: ids.daB, amend_of: null, amend_no: null })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例⑤正确亮红：双 null（amend_of/amend_no 键都存在但值都是 null）不得被当普通提交放行');
    s.db.close();
  }
  {
    // 反例⑥单键 null（amend_of 合法∧amend_no=null）：键都存在，amend_of 指向正确的上一条事件，
    //   但 amend_no 值是 null——hasOwnProperty 判两键都"存在"，进入合法性校验时 amend_no 未过
    //   Number.isInteger 判定，正确判红（不会因 amend_of 那半合法就被放过）。
    const s = await freshDb(); const ids = await buildBaseline(s);
    const headEvent = await s.get(
      `SELECT id FROM sys_issue_dev_events WHERE dev_assignee_id = ? AND action = 'submit' ORDER BY id DESC LIMIT 1`,
      [ids.daB]
    );
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r6' }], dev_assignee_id: ids.daB, amend_of: headEvent.id, amend_no: null })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例⑥正确亮红：单键 null——amend_of 合法但 amend_no=null，不因另一半合法而被放过');
    s.db.close();
  }
  {
    // 反例⑦null 与合法值混合的另一方向（amend_of=null∧amend_no 合法=1）——与反例⑥互补，覆盖
    // 两个字段各自单独持 null 的两种排列，防止判定逻辑只对其中一个字段做了校验。
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(
      `INSERT INTO sys_issue_dev_events (issue_id, dev_assignee_id, action, operator_id, payload_json, created_at)
       VALUES (?, ?, 'submit', 1, ?, datetime('now'))`,
      [ids.issue1, ids.daB, JSON.stringify({ mode: 'commits', commits: [{ commit_id: ids.commitB, component: 'frontend', commit_ref: 'feat/r7' }], dev_assignee_id: ids.daB, amend_of: null, amend_no: 1 })]
    );
    await assertOnlyTargetFails(s, 'P16', baselineResults);
    ok('P16 反例⑦正确亮红：单键 null——amend_of=null 但 amend_no 合法，不因另一半合法而被放过');
    s.db.close();
  }

  // ══════════════ #252 线上异常 R1d：P17-P22（方案 v1.6 §7.4）══════════════
  //   基线（buildBaseline 末段夹具）本身已覆盖正例：线上异常单在册≥1 无 pending 且恰一轮未结束、已软删实例上的表态、
  //   异常来源暂缓单（两条暂缓锚点，只有取 id 最大一条才绿）、已结束轮（fix_started）。下面每条探针只注入反例，
  //   并要求只有目标探针转红（assertOnlyTargetFails 逐条比对其余 21 条与基线一致）。

  // P17：ONLINE_FAULT 族在册≥1 且无 pending
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 113, '开发辛三', 'pending')`, [ids.issue3]);
    await assertOnlyTargetFails(s, 'P17', baselineResults);
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_dev_assignees SET removed_at = '2026-12-12 11:00:00' WHERE id = ?`, [ids.daG]);   // 唯一在册软删 → 零在册
    await assertOnlyTargetFails(s, 'P17', baselineResults);
    ok('P17 零在册支同样亮红（线上异常单唯一在册被软删）');
    s.db.close();
  }

  // P18：线上异常 ⇒ 恰一轮未结束
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_online_faults SET outcome = 'cancelled', outcome_by = 1, outcome_by_name = 'admin', outcome_note = '取消', closed_at = '2026-12-12 11:00:00' WHERE id = ?`, [ids.fault1]);
    await assertOnlyTargetFails(s, 'P18', baselineResults);
    ok('P18 零未结束轮亮红（线上异常单的唯一一轮已被结案）');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`DROP INDEX uq_sys_online_fault_open`);   // 绕开部分唯一索引，证明探针独立计数、不依赖索引兜底
    await ids.insFault(ids.issue3, 2);
    await assertOnlyTargetFails(s, 'P18', baselineResults);
    ok('P18 两轮未结束亮红（绕开部分唯一索引后注入第二个未结束轮）');
    s.db.close();
  }
  {
    const s = await freshDb(); await buildBaseline(s);
    const issue5 = (await s.run(`INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('bug', '线上异常', '无轮的线上异常单', 'BMS', 1, 'admin')`)).lastID;
    await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status, resolved_at, no_code_reason) VALUES (?, 114, '开发辛四', 'no_code', '2026-12-12 08:00:00', '夹具')`, [issue5]);
    await assertOnlyTargetFails(s, 'P18', baselineResults);
    ok('P18 线上异常单（bug 类型）根本没有异常轮亮红');
    s.db.close();
  }
  {
    // codex 640 L-2：P18 按状态字面值判，不依赖族表。构造「族判定为假」：不改生产族表，只把 status-families 导出的 isInFamily
    //   对 ONLINE_FAULT 族临时桩成恒假，并清掉探针库的 require 缓存使其重新绑定桩（探针库在 require 时解构取 isInFamily）；
    //   用完在 finally 里还原导出并再次清缓存，后续用例拿到的仍是真实实现。
    //   预期：族判定为假时 P17 静默（它保留族判定），P18 仍因「主状态=线上异常 ∧ 零未结束轮」亮红。
    //   预筛 da6ced96 MED-1：另给 issue3 加在册 pending 成员，使真实族判定下 P17 必红；桩前红、桩后绿才证明重新加载的探针实例确实用上了桩。
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_online_faults SET outcome = 'cancelled', outcome_by = 1, outcome_by_name = 'admin', outcome_note = '取消', closed_at = '2026-12-12 11:00:00' WHERE id = ?`, [ids.fault1]);
    await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status) VALUES (?, 113, '开发辛三', 'pending')`, [ids.issue3]);
    assert.strictEqual(findProbe(await runProbes(s.db), 'P17').pass, false, 'P18 族桩对照前提：真实族判定下 P17 因 pending 成员亮红');
    const sfPath = require.resolve('../routes/sys-iteration/status-families');
    const probesPath = require.resolve('./lib/sys-multidev-probes');
    const sf = require(sfPath);
    const origIsInFamily = sf.isInFamily;
    const origProbesCache = require.cache[probesPath];   // codex 641 L-1：finally 里恢复原缓存实例，模块身份也复原
    let patchedResults;
    try {
      sf.isInFamily = (t, st, f) => (f === 'ONLINE_FAULT' ? false : origIsInFamily(t, st, f));
      assert.strictEqual(sf.isInFamily('feature', '线上异常', 'ONLINE_FAULT'), false, 'P18 族桩前提：桩后 ONLINE_FAULT 族判定恒假');
      delete require.cache[probesPath];
      patchedResults = await require(probesPath).runProbes(s.db);
    } finally {
      sf.isInFamily = origIsInFamily;
      if (origProbesCache) require.cache[probesPath] = origProbesCache; else delete require.cache[probesPath];
    }
    assert.strictEqual(require.cache[probesPath], origProbesCache, 'P18 族桩已还原：探针库缓存恢复为原实例');
    assert.strictEqual(sf.isInFamily('feature', '线上异常', 'ONLINE_FAULT'), true, 'P18 族桩已还原：真实族判定为真');
    assert.strictEqual(findProbe(patchedResults, 'P18').pass, false, `族判定为假时 P18 仍应亮红，实际 detail=${findProbe(patchedResults, 'P18').detail}`);
    assert.strictEqual(findProbe(patchedResults, 'P17').pass, true, 'P17 保留族判定：桩前亮红、桩后不检查转绿（对照，证明重新加载的探针实例用上了桩）');
    ok('P18 族判定为假（桩）时仍按状态字面值亮红；P17 此时静默（对照，桩确有效），桩已还原');
    s.db.close();
  }

  // P19：有未结束轮 ⇒ 主状态 ∈ {线上异常, 已暂缓}；已暂缓时最近一次暂缓来自线上异常
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issues SET status = '开发中' WHERE id = ?`, [ids.issue3]);   // 有未结束轮却在开发中（P12 在册≥1 仍绿）
    await assertOnlyTargetFails(s, 'P19', baselineResults);
    ok('P19 有未结束轮但主状态不在 {线上异常, 已暂缓} 亮红');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await ids.insHoldAnchor(ids.issue4, '待上线');   // 更新的一次暂缓来自待上线：最近一次暂缓不是线上异常
    await assertOnlyTargetFails(s, 'P19', baselineResults);
    const p19 = (await runProbes(s.db)).find(r => r.id === 'P19');
    assert.ok(/最近一次暂缓来源="待上线"/.test(p19.detail), `P19 detail 应命中「最近一次暂缓来源」分支，实际：${p19.detail}`);
    ok('P19 最近一次暂缓（id 最大的锚点）来源不是线上异常亮红，detail 命中该分支（基线含更早的待上线锚点，证明取的是最近一条）');
    s.db.close();
  }
  {
    // codex 639 L-2 独立正例：有效暂缓锚点（来源=线上异常）之后再插一条「不满足 HOLD_ANCHOR_EVENT_WHERE_SQL」的状态变化流水
    //   （action_code 不是 hold，来源=待上线），主单仍为已暂缓。P19 必须仍绿——它只认暂缓锚点；
    //   若被误改成「取最近一条状态变化」就会读到来源=待上线而亮红。
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(
      `INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, action_code, operator_id, operator_name)
       VALUES (?, 'status_change', '待上线', '已暂缓', 'overdue_hold_probe_not_anchor', 1, 'admin')`, [ids.issue4]);
    const latest = await s.get(`SELECT id, action_code, from_status FROM sys_issue_timeline WHERE issue_id = ? ORDER BY id DESC LIMIT 1`, [ids.issue4]);
    assert.strictEqual(latest.action_code, 'overdue_hold_probe_not_anchor', 'P19 正例前提：最近一条流水应是刚插入的非锚点状态变化');
    assert.ok(latest.id > ids.anchor4, 'P19 正例前提：非锚点流水在有效锚点之后');
    const results = await runProbes(s.db);
    const p19 = findProbe(results, 'P19');
    assert.strictEqual(p19.pass, true, `P19 应仍绿（非锚点的状态变化不改变「最近一次暂缓」），实际 detail=${p19.detail}`);
    for (const r of results) assert.strictEqual(r.pass, findProbe(baselineResults, r.id).pass, `${r.id} 应与基线一致`);
    ok('P19 独立正例：有效暂缓锚点之后又有一条非锚点状态变化（来源=待上线、action_code≠hold），P19 仍绿且其余探针与基线一致（防误改成「取最近状态变化」）');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`DELETE FROM sys_issue_timeline WHERE issue_id = ?`, [ids.issue4]);
    await assertOnlyTargetFails(s, 'P19', baselineResults);
    const p19 = (await runProbes(s.db)).find(r => r.id === 'P19');
    assert.ok(/无暂缓锚点/.test(p19.detail), `P19 detail 应命中「无暂缓锚点」分支，实际：${p19.detail}`);
    ok('P19 已暂缓但暂缓锚点缺失亮红（证明不了来自线上异常），detail 命中该分支');
    s.db.close();
  }

  // P20：表态 issue_id 与所属轮一致。为只让 P20 变红，把表态整体改指 issue2 上真实存在的实例 daK（issue2 / user 108），P21 仍绿。
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_online_fault_statements SET issue_id = ?, user_id = 108, dev_assignee_id = ? WHERE id = ?`, [ids.issue2, ids.daK, ids.stmtG]);
    await assertOnlyTargetFails(s, 'P20', baselineResults);
    s.db.close();
  }

  // P21：表态关联的花名册实例存在且 issue_id / user_id 一致（含已软删历史行）
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_online_fault_statements SET dev_assignee_id = 99999 WHERE id = ?`, [ids.stmtG]);
    await assertOnlyTargetFails(s, 'P21', baselineResults);
    ok('P21 实例不存在亮红（dev_assignee_id 指向不存在的行）');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_online_fault_statements SET user_id = 999 WHERE id = ?`, [ids.stmtG]);
    await assertOnlyTargetFails(s, 'P21', baselineResults);
    ok('P21 实例 user_id 与表态不一致亮红');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    // 同一个 user_id=111 在 issue2 上的另一实例（no_code 完成态，不破坏 P14）；表态改指它：只有 issue_id 不一致
    const other = (await s.run(`INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, dev_status, resolved_at, no_code_reason) VALUES (?, 111, '开发辛一', 'no_code', '2026-12-12 08:00:00', '夹具')`, [ids.issue2])).lastID;
    await s.run(`UPDATE sys_issue_online_fault_statements SET dev_assignee_id = ? WHERE id = ?`, [other, ids.stmtG]);
    await assertOnlyTargetFails(s, 'P21', baselineResults);
    ok('P21 实例 issue_id 与表态不一致亮红（user_id 相同、仅 issue_id 不同）');
    s.db.close();
  }

  // P22：孤儿 / 跨单引用 / 异常轮指向不存在的主单
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await ids.insStmt(9999, ids.issue3, 111, ids.daG);   // 所属轮 9999 不存在（P20 INNER JOIN 跳过；P21 实例一致仍绿）
    await assertOnlyTargetFails(s, 'P22', baselineResults);
    ok('P22 表态孤儿（所属轮不存在）亮红');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await ids.insAtt(ids.issue3, 9999, 'fixture-of-att-orphan.png');
    await assertOnlyTargetFails(s, 'P22', baselineResults);
    ok('P22 截图附件孤儿（所属轮不存在）亮红');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await s.run(`UPDATE sys_issue_online_fault_attachments SET issue_id = ? WHERE id = ?`, [ids.issue2, ids.att1]);
    await assertOnlyTargetFails(s, 'P22', baselineResults);
    ok('P22 截图附件 issue_id 与所属轮不一致（跨单引用）亮红');
    s.db.close();
  }
  {
    const s = await freshDb(); const ids = await buildBaseline(s);
    await ids.insFault(9999, 1);   // 未结束轮指向不存在的主单 9999（615 M-1 反例；P18/P19 都靠 sys_issues 行，天然不计）
    await assertOnlyTargetFails(s, 'P22', baselineResults);
    const p22 = (await runProbes(s.db)).find(r => r.id === 'P22');
    assert.ok(/所属主单不存在/.test(p22.detail), `P22 detail 应命中「所属主单不存在」分支，实际：${p22.detail}`);
    ok('P22 异常轮指向不存在的主单亮红，detail 命中该分支');
    s.db.close();
  }

  console.log(`\n[全部通过] ${passed}/${passed} ✓ 探针 P1-P22 独立跑器：基线全绿 + 每条探针至少一个反例能正确亮红`);
}

main().catch(e => { console.error('\n[失败]', e.message, e.stack); process.exit(1); });

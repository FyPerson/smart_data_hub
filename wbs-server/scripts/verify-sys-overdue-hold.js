'use strict';
// [超期自动暂缓 方案 v1.5] 验证脚本（C1 部分：转换表 / 中心守卫 / 引擎 overdue_hold 系统调用与放弃 / 恢复权限、
//   来源判定、目标解析；C2 部分：分类函数、扫描适配层与调度、写入参数、预查脚本，见 runC2）。
//   C3–C4 在本文件续加：列表与详情、变异。
//   全部在进程内夹具（内存库）上跑，不起服务进程、不碰业务库。
//   对应方案第十二节：第 1 项（流水逐列）、第 5 项（只能后台触发）、第 6 项（#303 D5 追加 bug 待验证仅管理员可手动暂缓）、
//   第 7–10 项（恢复权限矩阵、无权响应、来源判定、目标与降级）、第 14–15 项中引擎侧的放弃与回滚；
//   C2 段：第 2、3、4、12、13、14、15、16 项（见 runC2 内各段标注）+ 预查脚本。
const assert = require('node:assert/strict');
const fs = require('node:fs'), os = require('node:os'), path = require('node:path'), crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const startFixture = require('./lib/sys-overdue-hold-fixture');
const T = require('../routes/sys-iteration/transitions');
const { assertMainStatusTransition } = require('../routes/sys-iteration/status-transition-guard');
const { SYSTEM_ACTOR, createExpirySweep, DEFAULT_LABELS, nextEight } = require('../routes/sys-iteration/expiry-sweep');
const OH = require('../routes/sys-iteration/overdue-hold');
const { fakeTimers } = require('./verify-sys-expiry-sweep-scheduler');

let pass = 0;
const check = (label, ok, detail) => { assert.ok(ok, label + (detail === undefined ? '' : ' :: ' + JSON.stringify(detail))); pass++; console.log('[OK] ' + label); };
const TYPES = ['feature', 'improvement', 'bug', 'config'];
const ADMIN = 1, VALID_DEV = 5, REMOVED_DEV = 6, CREATOR = 7, STRANGER = 8, EXCUSED_DEV = 9, EMPTY_DEV = 10, UNKNOWN_DEV = 11, OTHER_DEV = 12, PENDING_DEV = 14;
// C4 629 M3：读取失败钩子命中的 SQL 形状按「投影 + 表名 + 条件常量原文 + 排序」整句全等核对（空白归一后），不再用「含共用条件且不含对方投影」这类包含判断。
//   A = 锚点查询（index.js resolveResumeHoldSourceInTxn 第一条）；B = 最近状态变化查询（第二条）；两句的投影不同，各自整句比对，互相不可能同时命中。
const normSql = s => String(s).replace(/\s+/g, ' ').trim();
const SHAPE_A_SQL = normSql(`SELECT id, from_status, operator_id FROM sys_issue_timeline WHERE issue_id = ? AND ${OH.HOLD_ANCHOR_EVENT_WHERE_SQL} ORDER BY id DESC LIMIT 1`);
const SHAPE_B_SQL = normSql(`SELECT id FROM sys_issue_timeline WHERE issue_id = ? AND ${OH.STATUS_CHANGE_EVENT_WHERE_SQL} ORDER BY id DESC LIMIT 1`);
const shapeSqlOk = (kind, sql) => normSql(sql) === (kind === 'A' ? SHAPE_A_SQL : SHAPE_B_SQL);
const guardOk = p => { try { return assertMainStatusTransition(p); } catch (e) { return { error: e.code, message: e.message }; } };

// ════════════════════════════════════════════════════════════════════════════════════════
// C2 段：分类函数 / 扫描适配层 / 写入参数 / 预查脚本（方案第十二节第 2、3、4、12–16 项）
//   时钟一律注入，断言按快照时刻，不用实时钟；时间一律用 2030 年，与夹具真实写入的流水时刻互不干扰。
// ════════════════════════════════════════════════════════════════════════════════════════
const NOW = '2030-12-20 09:00:00', OLD = '2030-12-01 10:00:00', FRESH = '2030-12-19 10:00:00';
const kindOf = r => r.kind === 'exception' ? 'exception:' + r.exceptionKind : (r.kind === 'unlocatable' ? 'unlocatable:' + r.reason : r.kind);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// 引擎主更新的精确匹配（同 C1：按绑定位置认）
const isMainUpdateOf = (id, from) => (sql, args) => /^UPDATE sys_issues SET status = \?/.test(sql)
  && args.length === 3 && args[0] === '已暂缓' && args[1] === id && args[2] === from;
const SCAN_DONE = '[sys-overdue-hold] 超期暂缓扫描完成';
const scanDoneMetas = g => g.logs.filter(l => l.level === 'info' && l.args[0] === SCAN_DONE).map(l => l.args[1]);

function c2Tools(g) {
  const I = g.mod._internals;
  let relSeq = 0;
  return {
    I,
    kind: async (now, id) => kindOf((await I.classifyOverdue(now, { issueId: id })).items[0].result),
    addEvent: (id, { type = 'status_change', from = null, to = null, at = null, action = null, op = 1 }) => g.rawRun(
      'INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name,created_at) VALUES(?,?,?,?,?,?,?,?,?)',
      [id, type, from, to, '夹具', action, op, '测试管理员', at]),
    setAuth: (id, at) => g.rawRun("UPDATE sys_issues SET fast_release_auth_by=1, fast_release_auth_by_name='测试管理员', fast_release_auth_at=?, fast_release_auth_note='测试授权' WHERE id=?", [at, id]),
    clearAuth: id => g.rawRun('UPDATE sys_issues SET fast_release_auth_by=NULL, fast_release_auth_by_name=NULL, fast_release_auth_at=NULL, fast_release_auth_note=NULL, fast_release_revoked_at=NULL, fast_release_consumed_at=NULL WHERE id=?', [id]),
    mkRelease: async status => (await g.rawRun("INSERT INTO sys_releases(release_no,title,status,created_by,created_by_name) VALUES(?,?,?,1,'测试管理员')", ['R-C2-' + (++relSeq), '夹具批次', status])).lastID,
    setRelease: (id, rid) => g.rawRun('UPDATE sys_issues SET release_id=? WHERE id=?', [rid, id]),
  };
}

async function runC2() {
  const c2Start = pass;
  const sha256 = file => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

  // ── [C2-1] 共用片段：定义移位后值逐字不变、到期公式、有效状态自检、日期有效性 SQL ────────────────
  {
    const src = fs.readFileSync(path.join(__dirname, '../routes/sys-iteration/index.js'), 'utf8').replace(/\r\n/g, '\n');
    check('[C2-1] 授权残留六列判据在 overdue-hold.js 导出，index.js 原处只剩引用', OH.FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL
      === 'fast_release_auth_at IS NOT NULL AND fast_release_revoked_at IS NULL AND fast_release_consumed_at IS NULL AND released_at IS NULL AND online_source IS NULL AND (reopened_at IS NULL OR fast_release_auth_at >= reopened_at)'
      && /const FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL = OH\.FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL;/.test(src)
      && !/const FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL =\s*\n?\s*'/.test(src));
    check('[C2-1] 授权到期公式常量逐字等于 #73 原写法', OH.FAST_RELEASE_AUTH_EXPIRES_AT_SQL === "datetime(fast_release_auth_at,'start of day','+1 day','+8 hours')");
    check('[C2-1] index.js 里该公式的字面量只剩注释，SQL 处全部引用共用片段', !/^[^/\n]*datetime\(fast_release_auth_at,'start of day'/m.test(src)
      && (src.match(/OH\.FAST_RELEASE_AUTH_EXPIRES_AT_SQL/g) || []).length === 2);
    const f0 = await startFixture();
    try {
      const I = f0.mod._internals;
      check('[C2-1] 「可消费」判据展开后与旧值逐字相同', I.FAST_RELEASE_CONSUMABLE_AUTH_WHERE_SQL
        === OH.FAST_RELEASE_ACTIVE_AUTH_WHERE_SQL + " AND ? < datetime(fast_release_auth_at,'start of day','+1 day','+8 hours')");
      check('[C2-1] 有效在册状态集合的取值（对写死字面量；与 KNOWN_DEV_STATUSES 去 excused 的漂移由 index.js 加载期自检兜住，见下方漂移 throw 断言）', JSON.stringify(OH.VALID_ROSTER_DEV_STATUSES) === '["pending","code_submitted","no_code"]');
      const cases = [['合法', '2030-12-01 10:00:00', 1], ['不存在的日历日', '2030-02-30 10:00:00', 0], ['只有日期', '2030-12-01', 0], ['24 点', '2030-12-01 24:00:00', 0],
        ['带毫秒', '2030-12-01 10:00:00.000', 0], ['T 分隔', '2030-12-01T10:00:00', 0], ['前导空格', ' 2030-12-01 10:00:00', 0], ['斜杠', '2030/12/01 10:00:00', 0], ['空串', '', 0], ['NULL', null, 0], ['数字', 20301201, 0]];
      for (const [label, value, expected] of cases) {
        const row = (await f0.rawAll(`SELECT ${OH.validDatetimeFlagSql('?1')} AS v`, [value]))[0];
        check(`[C2-1] 日期有效性判定：${label} → ${expected}`, row.v === expected, row);
      }
      check('[C2-1] JS 侧快照时刻判定：合法 / 日历不存在 / 缺秒', OH.isValidCivilDatetime('2030-12-01 10:00:00') && !OH.isValidCivilDatetime('2030-02-30 10:00:00') && !OH.isValidCivilDatetime('2030-12-01 10:00'));
      const bad = await I.classifyOverdue('2030-12-01').then(() => null, e => e);
      check('[C2-1] classifyOverdue 拒绝非法快照时刻', bad && /快照时刻/.test(bad.message), bad && bad.message);
    } finally { await f0.stop(); }
    // 加载时自检：集合与 KNOWN_DEV_STATUSES 去 excused 不一致 → 模块构造即 throw（fail-closed）
    const saved = OH.VALID_ROSTER_DEV_STATUSES;
    OH.VALID_ROSTER_DEV_STATUSES = Object.freeze(['pending', 'code_submitted']);
    let thrown = null;
    try { const fx = await startFixture(); await fx.stop(); } catch (e) { thrown = e; } finally { OH.VALID_ROSTER_DEV_STATUSES = saved; }
    check('[C2-1] 有效在册集合与 KNOWN_DEV_STATUSES 漂移 → 模块加载时 throw', thrown && /VALID_ROSTER_DEV_STATUSES 与 KNOWN_DEV_STATUSES/.test(thrown.message), thrown && thrown.message);
    const e73 = [];
    const quiet = createExpirySweep({ isReady: () => true, readNow: async () => NOW, listCandidates: async () => ['x'], expireOne: async () => { throw new Error('boom'); }, logger: { info: (...a) => e73.push(a[0]), error: (...a) => e73.push(a[0]) }, setTimer: () => 1, clearTimer: () => {} });
    await quiet.runNow();
    check('[C2-1] createExpirySweep 不传 labels 时 #73 的日志文案逐字不变', DEFAULT_LABELS.scanFailed === '[系统迭代 #73] 授权到期扫描失败' && DEFAULT_LABELS.scanDone === '[系统迭代 #73] 授权到期扫描完成'
      && DEFAULT_LABELS.stopped === '[系统迭代 #73] 到期扫描已停止' && DEFAULT_LABELS.scheduleFailed === '[系统迭代 #73] 到期调度失败'
      && JSON.stringify(e73) === JSON.stringify(['[系统迭代 #73] 授权到期扫描失败', '[系统迭代 #73] 授权到期扫描完成']), e73);
  }

  // ── [C2-2] 第十二节第 2、4 项：到期判定五个例子、进入时间 ────────────────────────────────
  const g1 = await startFixture();
  try {
    const X = c2Tools(g1), I = X.I;
    // 7.2 例 1、2：12-01 15:00 进入待验证
    const a = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-12-01 15:00:00' });
    check('[C2-2] 例1 12-01 15:00 进入待验证，12-09 07:59:59 扫描 → 未到期', await X.kind('2030-12-09 07:59:59', a) === 'not_due');
    check('[C2-2] 例2 同上，12-09 08:00:00 扫描 → 会暂缓', await X.kind('2030-12-09 08:00:00', a) === 'will_hold');
    for (const at of ['2030-12-01 00:00:00', '2030-12-01 23:59:59']) {
      const b = await g1.seedIssue('feature', '待验证', { enteredAt: at });
      check(`[C2-2] 进入当天任意时刻（${at}）都在第 8 天 08:00 到期：前一秒未到期、整点会暂缓`,
        await X.kind('2030-12-09 07:59:59', b) === 'not_due' && await X.kind('2030-12-09 08:00:00', b) === 'will_hold');
    }
    // 例 3：待验证 12-01 进入，12-06 验收通过进入待上线 → 待上线从 12-06 起算，12-14 08:00 到期
    const c = await g1.seedIssue('feature', '待上线', { entry: false });
    await X.addEvent(c, { from: '开发中', to: '待验证', at: '2030-12-01 09:00:00' });
    await X.addEvent(c, { from: '待验证', to: '待上线', at: '2030-12-06 10:00:00', type: 'status_change', action: 'accept' });
    check('[C2-2] 例3 待上线从 12-06 起算：12-09 08:00（按 12-01 算本应到期）仍未到期', await X.kind('2030-12-09 08:00:00', c) === 'not_due');
    check('[C2-2] 例3 12-14 07:59:59 未到期', await X.kind('2030-12-14 07:59:59', c) === 'not_due');
    check('[C2-2] 例3 12-14 08:00:00 会暂缓', await X.kind('2030-12-14 08:00:00', c) === 'will_hold');
    // 例 4：12-09 08:00 自动暂缓（真实引擎），12-10 恢复回待验证 → 从 12-10 起算，12-18 08:00 再到期
    const d = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
    const held = await I.overdueHoldOne(d, '待验证', async () => true);
    await g1.rawRun("UPDATE sys_issue_timeline SET created_at='2030-12-09 08:00:00' WHERE issue_id=? AND action_code='hold'", [d]);
    const resumed = await g1.api(ADMIN, 'POST', `/sys-issues/${d}/resume`, { reason: '可以继续了' });
    await g1.rawRun("UPDATE sys_issue_timeline SET created_at='2030-12-10 15:00:00' WHERE issue_id=? AND action_code='resume'", [d]);
    check('[C2-2] 例4 前提：自动暂缓已提交、恢复回待验证', held.ok === true && resumed.status === 200 && resumed.body.status === '待验证', { held, resumed });
    check('[C2-2] 例4 恢复后重新计时：12-18 07:59:59 未到期（按旧进入时间 11-20 早已到期）', await X.kind('2030-12-18 07:59:59', d) === 'not_due');
    check('[C2-2] 例4 12-18 08:00:00 再次到期会暂缓（V9 不设次数上限）', await X.kind('2030-12-18 08:00:00', d) === 'will_hold');
    // 例 5：待上线 12-01 进入，12-03 加入计划中批次、12-12 移出 → 12-12 下一次扫描即暂缓（按原进入时间，移出不重新计）
    const e = await g1.seedIssue('feature', '待上线', { enteredAt: '2030-12-01 10:00:00' });
    const plan = await X.mkRelease('计划中');
    await X.setRelease(e, plan);
    await X.addEvent(e, { type: 'note', at: '2030-12-03 09:00:00' });
    check('[C2-2] 例5 挂在计划中批次期间（已超 7 天）→ 例外（计划中批次）', await X.kind('2030-12-12 09:00:00', e) === 'exception:planned_release');
    await X.setRelease(e, null);
    await X.addEvent(e, { type: 'note', at: '2030-12-12 08:30:00' });
    check('[C2-2] 例5 12-12 移出批次后下一次扫描即暂缓（移出不重新计时）', await X.kind('2030-12-12 09:00:00', e) === 'will_hold');

    // 第 4 项：进入时间（§7.1）
    const m1 = await g1.seedIssue('feature', '待验证', { enteredAt: OLD });
    await X.addEvent(m1, { from: '待验证', to: '待上线', at: '2030-12-02 10:00:00' });   // 最后一条改状态流水指向待上线，与当前状态（待验证）不符
    check('[C2-4] 最后一条改状态流水的 to_status 与当前状态不符 → 无法定位', await X.kind(NOW, m1) === 'unlocatable:entry_status_mismatch');
    const m2 = await g1.seedIssue('feature', '待验证', { entry: false });
    check('[C2-4] 没有任何改状态流水（只有建单流水）→ 无法定位', await X.kind(NOW, m2) === 'unlocatable:no_entry_event');
    const m3 = await g1.seedIssue('feature', '待验证', { entry: false });
    await X.addEvent(m3, { from: null, to: '待验证', at: OLD });
    await X.addEvent(m3, { from: '', to: '待验证', at: OLD });
    check('[C2-4] 只有前置状态为空（NULL / 空串）的流水 → 无法定位', await X.kind(NOW, m3) === 'unlocatable:no_entry_event');
    for (const [label, at] of [['NULL', null], ['空串', ''], ['只有日期', '2030-12-01'], ['斜杠分隔', '2030/12/01 10:00:00'], ['日历上不存在', '2030-02-30 10:00:00'], ['T 分隔', '2030-12-01T10:00:00'], ['前导空格', ' 2030-12-01 10:00:00']]) {
      const m = await g1.seedIssue('feature', '待验证', { enteredAt: at });
      check(`[C2-4] 进入时间${label} → 无法定位`, await X.kind(NOW, m) === 'unlocatable:entry_time_invalid');
    }
    // 取 id 最大的一条而不是 created_at 最大的一条
    const m4 = await g1.seedIssue('feature', '待验证', { entry: false });
    await X.addEvent(m4, { from: '开发中', to: '待验证', at: '2030-12-05 10:00:00' });
    await X.addEvent(m4, { from: '处理中', to: '待验证', at: '2030-12-01 10:00:00' });
    check('[C2-4] 按 id 取最近一条（id 较大者时间较早）：按 12-01 算，12-09 08:00 会暂缓', await X.kind('2030-12-09 08:00:00', m4) === 'will_hold');
    // 同态旁路不重置：from=to、前后为空、空串
    const m5 = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-12-01 10:00:00' });
    await X.addEvent(m5, { type: 'assign', from: '待验证', to: '待验证', at: '2030-12-08 10:00:00' });
    await X.addEvent(m5, { type: 'note', at: '2030-12-08 11:00:00' });
    await X.addEvent(m5, { type: 'reassign', from: '', to: '', at: '2030-12-08 12:00:00' });
    check('[C2-4] 同态旁路（from=to、前后为空、空串）不重置进入时间：12-09 08:00 仍会暂缓', await X.kind('2030-12-09 08:00:00', m5) === 'will_hold');
    // 验收打回后再提交重新计时
    const m6 = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-12-01 10:00:00' });
    await X.addEvent(m6, { type: 'return', from: '待验证', to: '开发中', at: '2030-12-03 10:00:00' });
    await X.addEvent(m6, { type: 'submit', from: '开发中', to: '待验证', at: '2030-12-05 10:00:00' });
    check('[C2-4] 验收打回后再提交重新计时：12-09 08:00 未到期', await X.kind('2030-12-09 08:00:00', m6) === 'not_due');
    check('[C2-4] 重新计时从 12-05 起：12-13 07:59:59 未到期、12-13 08:00:00 会暂缓', await X.kind('2030-12-13 07:59:59', m6) === 'not_due' && await X.kind('2030-12-13 08:00:00', m6) === 'will_hold');
    // 范围：非待验证 / 待上线的单不进分类
    const out = await g1.seedIssue('feature', '开发中', { enteredAt: OLD });
    const all = await I.classifyOverdue(NOW);
    check('[C2-4] 不在待验证 / 待上线的单不出现在分类结果里', !all.items.some(it => it.id === out) && all.items.every(it => ['待验证', '待上线'].includes(it.status)));
    const rowErr = (() => { try { OH.classifyOverdueRow({ status: '开发中' }); return null; } catch (err) { return err; } })();
    check('[C2-4] 分类函数对范围外状态 fail-closed（抛错而不是默认归类）', rowErr && /不在待验证/.test(rowErr.message));

    // 授权相关逐例（第 3 项在分类层的部分）
    const AUTH_OLD = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
    await X.setAuth(AUTH_OLD, '2030-12-08 10:00:00');   // 到期时刻 12-09 08:00:00
    check('[C2-3] 授权有效跳过：到期时刻前一秒 → 例外（先行上线授权）', await X.kind('2030-12-09 07:59:59', AUTH_OLD) === 'exception:fast_release');
    check('[C2-3] 授权到期时刻恰好 → 会暂缓（右开区间）', await X.kind('2030-12-09 08:00:00', AUTH_OLD) === 'will_hold');
    check('[C2-3] 授权到期之后 → 会暂缓', await X.kind('2030-12-09 08:00:01', AUTH_OLD) === 'will_hold');
    const AUTH_EDGE = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
    await X.setAuth(AUTH_EDGE, '2030-12-08 00:00:00');
    check('[C2-3] 授权日零点授权的到期时刻同样是次日 08:00', await X.kind('2030-12-09 07:59:59', AUTH_EDGE) === 'exception:fast_release' && await X.kind('2030-12-09 08:00:00', AUTH_EDGE) === 'will_hold');
    // 授权时间只有日期（SQLite 能算到期、新格式判定不认）：#73 清理前后分别断言
    const AUTH_DATE = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
    await X.setAuth(AUTH_DATE, '2030-12-08');
    const sqliteExpiry = (await g1.rawAll('SELECT ' + OH.FAST_RELEASE_AUTH_EXPIRES_AT_SQL + ' AS e FROM sys_issues WHERE id=?', [AUTH_DATE]))[0].e;
    check('[C2-3] 前提：只有日期的授权时间 SQLite 仍能算出到期时刻（与新格式判定不一致）', sqliteExpiry === '2030-12-09 08:00:00', sqliteExpiry);
    check('[C2-3] 授权时间只有日期：#73 清理前 → 无法定位（授权判据为真但时间格式异常）', await X.kind('2030-12-09 07:00:00', AUTH_DATE) === 'unlocatable:auth_time_invalid');
    await X.clearAuth(AUTH_DATE);   // #73 按清理后读到的数据分类
    check('[C2-3] 授权时间只有日期：#73 清理后 → 会暂缓（各按各自读到的数据为准）', await X.kind('2030-12-09 07:00:00', AUTH_DATE) === 'will_hold');
    // 例外 1 只对待验证；撤销 / 消费后的授权不算
    const AUTH_ONLINE = await g1.seedIssue('feature', '待上线', { enteredAt: '2030-11-20 10:00:00' });
    await X.setAuth(AUTH_ONLINE, '2030-12-08 10:00:00');
    check('[C2-3] 例外 1 只对待验证：待上线有有效授权 → 仍会暂缓', await X.kind('2030-12-09 07:59:59', AUTH_ONLINE) === 'will_hold');
    const AUTH_REV = await g1.seedIssue('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
    await X.setAuth(AUTH_REV, '2030-12-08 10:00:00');
    await g1.rawRun("UPDATE sys_issues SET fast_release_revoked_at='2030-12-08 12:00:00' WHERE id=?", [AUTH_REV]);
    check('[C2-3] 授权已撤销（六列判据不成立）→ 不是例外，会暂缓', await X.kind('2030-12-09 07:59:59', AUTH_REV) === 'will_hold');
    // 计划中批次 / 已发布批次 / 批次不存在 / 待验证挂批次
    const REL_PLAN = await X.mkRelease('计划中'), REL_DONE = await X.mkRelease('已发布');
    const p1 = await g1.seedIssue('feature', '待上线', { enteredAt: OLD }); await X.setRelease(p1, REL_PLAN);
    const p2 = await g1.seedIssue('feature', '待上线', { enteredAt: OLD }); await X.setRelease(p2, REL_DONE);
    const p3 = await g1.seedIssue('feature', '待上线', { enteredAt: OLD }); await X.setRelease(p3, 987654);
    const p4 = await g1.seedIssue('feature', '待验证', { enteredAt: OLD }); await X.setRelease(p4, REL_PLAN);
    check('[C2-3] 计划中批次跳过（待上线）', await X.kind(NOW, p1) === 'exception:planned_release');
    check('[C2-3] 已发布批次不算例外', await X.kind(NOW, p2) === 'will_hold');
    check('[C2-3] release_id 指向不存在的批次不算例外（按没挂批次处理）', await X.kind(NOW, p3) === 'will_hold');
    check('[C2-3] 例外 2 只对待上线：待验证挂计划中批次 → 仍会暂缓', await X.kind(NOW, p4) === 'will_hold');
  } finally { await g1.stop(); }

  // ── [C2-3] 第十二节第 12 项：分类表每一步至少一张、交叉例子、例外 3 三组与对照组、恰好一种结果、计数口径 ────────────────────────────────
  const g2 = await startFixture();
  try {
    const X = c2Tools(g2), I = X.I;
    const planned = await X.mkRelease('计划中'), published = await X.mkRelease('已发布');
    const expected = new Map();   // id → 期望分类
    const add = async (label, type, status, opts, exp, after) => { const id = await g2.seedIssue(type, status, opts); if (after) await after(id); expected.set(id, [label, exp]); return id; };
    // 第 1 步：无法定位
    await add('无流水', 'feature', '待验证', { entry: false }, 'unlocatable:no_entry_event');
    await add('流水与状态不符', 'feature', '待上线', { enteredAt: OLD }, 'unlocatable:entry_status_mismatch', async id => X.addEvent(id, { from: '待上线', to: '待验证', at: '2030-12-02 10:00:00' }));
    await add('进入时间异常', 'feature', '待验证', { enteredAt: '2030-12-01' }, 'unlocatable:entry_time_invalid');
    await add('待验证授权有效但授权时间只有日期', 'feature', '待验证', { enteredAt: OLD }, 'unlocatable:auth_time_invalid', id => X.setAuth(id, '2030-12-19'));
    // 第 2 步：未到期（含交叉例子：未到期但挂计划中批次 = 未到期，不算例外）
    await add('未到期', 'feature', '待验证', { enteredAt: FRESH }, 'not_due');
    await add('未到期但挂计划中批次', 'feature', '待上线', { enteredAt: FRESH }, 'not_due', id => X.setRelease(id, planned));
    await add('未到期但授权有效', 'feature', '待验证', { enteredAt: FRESH }, 'not_due', id => X.setAuth(id, '2030-12-20 07:00:00'));
    await add('未到期且零在册', 'feature', '待验证', { enteredAt: FRESH, roster: [] }, 'not_due');
    // 顺序钉：授权时间异常（无法定位）先于未到期判断（方案 §7.4：先看数据能不能信，再看到没到期）
    await add('未到期但待验证授权时间只有日期 → 无法定位先于未到期', 'feature', '待验证', { enteredAt: FRESH }, 'unlocatable:auth_time_invalid', id => X.setAuth(id, '2030-12-19'));
    // 第 3 步：例外 1
    await add('授权有效', 'feature', '待验证', { enteredAt: OLD }, 'exception:fast_release', id => X.setAuth(id, '2030-12-20 07:00:00'));
    await add('授权有效（bug）', 'bug', '待验证', { enteredAt: OLD }, 'exception:fast_release', id => X.setAuth(id, '2030-12-20 07:00:00'));
    // 第 4 步：例外 2
    await add('挂计划中批次', 'feature', '待上线', { enteredAt: OLD }, 'exception:planned_release', id => X.setRelease(id, planned));
    await add('挂计划中批次（改进）', 'improvement', '待上线', { enteredAt: OLD }, 'exception:planned_release', id => X.setRelease(id, planned));
    // 第 5 步：例外 3（零在册 / 只有已免除 / 只有已移除 / 只有未知状态各一组 + 对照组）
    await add('零在册', 'feature', '待验证', { enteredAt: OLD, roster: [] }, 'exception:no_valid_roster');
    await add('只有已免除成员', 'feature', '待验证', { enteredAt: OLD, roster: [{ user_id: EXCUSED_DEV, dev_status: 'excused' }] }, 'exception:no_valid_roster');
    await add('只有已移除成员', 'feature', '待验证', { enteredAt: OLD, roster: [{ user_id: REMOVED_DEV, dev_status: 'code_submitted', removed: true }] }, 'exception:no_valid_roster');
    await add('只有未知状态成员', 'feature', '待验证', { enteredAt: OLD, roster: [{ user_id: UNKNOWN_DEV, dev_status: 'weird' }] }, 'exception:no_valid_roster');
    await add('待上线零在册', 'feature', '待上线', { enteredAt: OLD, roster: [] }, 'exception:no_valid_roster');
    await add('bug 零在册', 'bug', '待验证', { enteredAt: OLD, roster: [] }, 'exception:no_valid_roster');
    await add('配置单零在册', 'config', '待上线', { enteredAt: OLD, roster: [] }, 'exception:no_valid_roster');
    for (const ds of ['pending', 'code_submitted', 'no_code']) {
      await add(`对照：1 名有效在册（${ds}）`, 'feature', '待验证', { enteredAt: OLD, roster: [{ user_id: VALID_DEV, dev_status: ds }] }, 'will_hold');
    }
    await add('对照：已免除 + 已移除 + 1 名有效在册', 'feature', '待验证', { enteredAt: OLD, roster: [{ user_id: EXCUSED_DEV, dev_status: 'excused' }, { user_id: REMOVED_DEV, dev_status: 'code_submitted', removed: true }, { user_id: VALID_DEV, dev_status: 'pending' }] }, 'will_hold');
    // 第 6 步：四类 × 两状态
    for (const type of TYPES) for (const status of ['待验证', '待上线']) await add(`${type} ${status} 到期无例外`, type, status, { enteredAt: OLD }, 'will_hold');
    // 交叉与顺序：例外 / 无法定位之间的先后
    await add('无法定位但授权有效', 'feature', '待验证', { entry: false }, 'unlocatable:no_entry_event', id => X.setAuth(id, '2030-12-20 07:00:00'));
    await add('无法定位且零在册且挂计划中批次', 'feature', '待上线', { entry: false, roster: [] }, 'unlocatable:no_entry_event', id => X.setRelease(id, planned));
    await add('授权有效且零在册 → 例外 1 先于例外 3', 'feature', '待验证', { enteredAt: OLD, roster: [] }, 'exception:fast_release', id => X.setAuth(id, '2030-12-20 07:00:00'));
    await add('挂计划中批次且零在册 → 例外 2 先于例外 3', 'feature', '待上线', { enteredAt: OLD, roster: [] }, 'exception:planned_release', id => X.setRelease(id, planned));
    await add('待上线有有效授权 → 不是例外', 'feature', '待上线', { enteredAt: OLD }, 'will_hold', id => X.setAuth(id, '2030-12-20 07:00:00'));
    await add('待验证授权已到期 → 不是例外', 'feature', '待验证', { enteredAt: OLD }, 'will_hold', id => X.setAuth(id, '2030-12-10 10:00:00'));
    // codex 625 M2：时间格式合法但日期运算溢出得 NULL（9999-12-31 00:00:00 的「次日 08:00」「第 8 天 08:00」在 SQLite 里都是 NULL）
    await add('待验证授权时间 9999-12-31 00:00:00（到期时刻算不出）→ 无法定位，不落「已过期」被暂缓', 'feature', '待验证', { enteredAt: OLD }, 'unlocatable:auth_time_invalid', id => X.setAuth(id, '9999-12-31 00:00:00'));
    await add('待验证授权 9999-12-31 且未到期 → 仍是无法定位（授权异常先于未到期）', 'feature', '待验证', { enteredAt: FRESH }, 'unlocatable:auth_time_invalid', id => X.setAuth(id, '9999-12-31 00:00:00'));
    await add('待上线授权 9999-12-31 → 只有待验证才看授权，会暂缓', 'feature', '待上线', { enteredAt: OLD }, 'will_hold', id => X.setAuth(id, '9999-12-31 00:00:00'));
    await add('进入时间 9999-12-31 00:00:00（第 8 天 08:00 算不出）→ 无法定位，不当未到期静默跳过', 'feature', '待验证', { enteredAt: '9999-12-31 00:00:00' }, 'unlocatable:entry_time_invalid');
    await add('待上线授权时间格式异常 → 只有待验证才看授权', 'feature', '待上线', { enteredAt: OLD }, 'will_hold', id => X.setAuth(id, '2030-12-19'));
    await add('待验证挂已发布批次', 'feature', '待验证', { enteredAt: OLD }, 'will_hold', id => X.setRelease(id, published));
    await add('待上线挂已发布批次', 'feature', '待上线', { enteredAt: OLD }, 'will_hold', id => X.setRelease(id, published));
    const noise = await g2.seedIssue('feature', '处理中', { enteredAt: OLD });   // 范围外，不应出现
    const cls = await I.classifyOverdue(NOW);
    const byId = new Map(cls.items.map(it => [it.id, kindOf(it.result)]));
    let wrong = [];
    for (const [id, [label, exp]] of expected) if (byId.get(id) !== exp) wrong.push([id, label, exp, byId.get(id)]);
    check(`[C2-12] ${expected.size} 张构造单逐张得到期望分类（含交叉例子与例外 3 三组 + 对照组）`, wrong.length === 0, wrong);
    check('[C2-12] 每张待验证 / 待上线的单恰好一种结果：结果数 = 构造数，范围外的单不出现', cls.items.length === expected.size && !byId.has(noise));
    const tally = k => [...expected.values()].filter(([, e]) => k(e)).length;
    const cnt = cls.counts;
    check('[C2-12] 会暂缓计数', cnt.will_hold === tally(e => e === 'will_hold'), cnt);
    check('[C2-12] 例外三分项与合计', cnt.exception_fast_release === tally(e => e === 'exception:fast_release') && cnt.exception_planned_release === tally(e => e === 'exception:planned_release')
      && cnt.exception_no_valid_roster === tally(e => e === 'exception:no_valid_roster') && cnt.exception_total === cnt.exception_fast_release + cnt.exception_planned_release + cnt.exception_no_valid_roster, cnt);
    check('[C2-12] 无法定位计数', cnt.unlocatable === tally(e => e.startsWith('unlocatable')), cnt);
    check('[C2-12] 未到期单列为 not_due 总数，不进汇报的三类：三类 + 未到期 = 总数', cnt.not_due === tally(e => e === 'not_due')
      && cnt.will_hold + cnt.exception_total + cnt.unlocatable + cnt.not_due === cls.total, cnt);
    check('[C2-12] ids 里没有未到期的单，各类单号升序且与计数一致', cls.ids.will_hold.length === cnt.will_hold && cls.ids.unlocatable.length === cnt.unlocatable
      && ['will_hold', 'unlocatable', 'exception_fast_release', 'exception_planned_release', 'exception_no_valid_roster'].every(k => cls.ids[k].every((v, i, arr) => i === 0 || arr[i - 1] < v)));
    // codex 626 L1：从夹具的预期分类表生成五份预期单号数组，与分类汇总返回的数组逐类全等（成员、数量、顺序）；
    //   三个例外数组即使全空，升序检查也会过，所以这里不靠升序检查
    {
      const expIds = k => [...expected.entries()].filter(([, [, e]]) => k(e)).map(([id]) => id).sort((a, b) => a - b);
      const exp5 = {
        will_hold: expIds(e => e === 'will_hold'), unlocatable: expIds(e => e.startsWith('unlocatable')),
        exception_fast_release: expIds(e => e === 'exception:fast_release'), exception_planned_release: expIds(e => e === 'exception:planned_release'),
        exception_no_valid_roster: expIds(e => e === 'exception:no_valid_roster'),
      };
      const diff = Object.keys(exp5).filter(k => JSON.stringify(cls.ids[k]) !== JSON.stringify(exp5[k]));
      check('[C2-12] 五类单号数组与夹具预期表逐类全等（成员、数量、顺序），三个例外数组都非空', diff.length === 0
        && exp5.exception_fast_release.length > 0 && exp5.exception_planned_release.length > 0 && exp5.exception_no_valid_roster.length > 0 && exp5.will_hold.length > 0 && exp5.unlocatable.length > 0, { diff, exp5, got: cls.ids });
    }
    // 同一份数据：按单号重跑得到同一分类（锁内复核与扫描共用）
    const sample = [...expected.keys()].slice(0, 12);
    let same = true;
    for (const id of sample) same = same && kindOf((await I.classifyOverdue(NOW, { issueId: id })).items[0].result) === byId.get(id);
    check('[C2-12] 按单号重跑分类（锁内复核用）与整体分类结果一致', same);
    check('[C2-12] 快照时刻前移到授权到期点之前 / 之后：同一张授权单分类随快照而变（断言按快照时刻，不看实时钟）',
      kindOf((await I.classifyOverdue('2030-12-21 07:59:59', { issueId: [...expected.entries()].find(([, v]) => v[0] === '授权有效')[0] })).items[0].result) === 'exception:fast_release'
      && kindOf((await I.classifyOverdue('2030-12-21 08:00:00', { issueId: [...expected.entries()].find(([, v]) => v[0] === '授权有效')[0] })).items[0].result) === 'will_hold');
  } finally { await g2.stop(); }

  // ── [C2-13] 第十二节第 13 项：写入参数 ────────────────────────────────
  const seedMix = async g => {
    const X = c2Tools(g);
    const ids = { hold: [] };
    for (const type of TYPES) for (const status of ['待验证', '待上线']) ids.hold.push({ id: await g.seedIssue(type, status, { enteredAt: OLD }), type, status });
    ids.roster0 = await g.seedIssue('feature', '待验证', { enteredAt: OLD, roster: [] });
    ids.planned = await g.seedIssue('feature', '待上线', { enteredAt: OLD });
    await X.setRelease(ids.planned, await X.mkRelease('计划中'));
    ids.unloc = await g.seedIssue('feature', '待验证', { entry: false });
    ids.fresh = await g.seedIssue('feature', '待验证', { enteredAt: FRESH });
    return ids;
  };
  const dbSnap = async g => JSON.stringify({ i: await g.rawAll('SELECT * FROM sys_issues ORDER BY id'), t: await g.rawAll('SELECT * FROM sys_issue_timeline ORDER BY id') });
  // 完成日志的形状检查（codex 625 MED-1 / codex 626 L2 共用）：顶层键、exception 键全等白名单；递归收集除 unlocatableList 外的全部叶子值，
  //   种子单号（数字与字符串形式）一个也不许出现；无法定位的单号与原因必须在。要求种子单号都 > 30（与计数字段不撞值）。
  const logShape = (m, ids) => {
    const topKeys = ['cancelled', 'changed', 'committed', 'exception', 'expired', 'failed', 'failedCount', 'halted', 'scanned', 'skipped', 'snapshotAt', 'startup', 'unlocatable', 'unlocatableList', 'willHold', 'writeEnabled'];
    const leaves = [];
    const collect = (v, skipKey) => { if (Array.isArray(v)) v.forEach(x => collect(x)); else if (v && typeof v === 'object') Object.entries(v).forEach(([k, x]) => { if (k !== skipKey) collect(x); }); else leaves.push(v); };
    collect(m, 'unlocatableList');
    const seedIds = [...ids.hold.map(h => h.id), ids.roster0, ids.planned, ids.fresh];
    const leakedLeaves = leaves.filter(v => seedIds.some(id => v === id || v === String(id) || (typeof v === 'string' && new RegExp(`(^|[^0-9])${id}([^0-9]|$)`).test(v) && !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v))));
    const ok = JSON.stringify(m.unlocatableList) === JSON.stringify([{ id: ids.unloc, reason: 'no_entry_event' }])
      && JSON.stringify(Object.keys(m).sort()) === JSON.stringify(topKeys) && JSON.stringify(Object.keys(m.exception).sort()) === JSON.stringify(['fastRelease', 'noValidRoster', 'plannedRelease', 'total'])
      && Array.isArray(m.failed) && m.failed.length === 0 && leaves.length > 10 && leakedLeaves.length === 0 && seedIds.every(id => id > 30);
    return { ok, m, leakedLeaves };
  };
  const notWrite = [['缺失（undefined）', undefined], ['false', false], ['空串', ''], ['字符串 "1"（模块只认布尔 true，换算在 server 入口文件）', '1'], ['数字 1', 1], ['字符串 "true"', 'true'], ['null', null]];
  for (const [label, value] of notWrite) {
    const clk = { now: NOW }, timers = fakeTimers();
    const g = await startFixture({ clock: async () => clk.now, timers, sweepEnabled: true, writeEnabled: value });
    try {
      const started = g.logs.find(l => l.args[0] === '[sys-overdue-hold] 超期暂缓扫描已排定');
      check(`[C2-13] 写入参数 ${label}：启动日志带写入参数当前值（关）`, !!started && started.args[1].write === false, started && started.args);
      check(`[C2-13] 写入参数 ${label}：不复用 #73 的「[sys-expiry] 周期扫描已排定」文案`, !g.logs.some(l => String(l.args[0]).includes('[sys-expiry]')));
      // 先垫 30 张范围外的单：之后种的单号都 ≥ 31，不会与日志里的计数字段（≤ 8）撞值，下面「日志里找不到种子单号」的扫描才有判别力
      for (let i = 0; i < 30; i++) await g.seedIssue('feature', '开发中', { enteredAt: OLD });
      const ids = await seedMix(g);
      const before = await dbSnap(g);
      await timers.fire();
      const m = scanDoneMetas(g)[0];
      check(`[C2-13] 写入参数 ${label}：启动补扫只计数、库完全不变（主表与流水逐行相同）`, (await dbSnap(g)) === before);
      check(`[C2-13] 写入参数 ${label}：日志带参数值（writeEnabled=false）、快照时刻、启动补扫标记`, m && m.writeEnabled === false && m.snapshotAt === NOW && m.startup === true && m.scanned === 0 && m.expired === 0 && m.committed === 0 && m.changed === 0, m);
      check(`[C2-13] 写入参数 ${label}：三类计数照常（会暂缓 8 / 例外 2 = 计划中 1 + 无有效在册 1 / 无法定位 1，未到期不计）`, m.willHold === 8 && m.exception.total === 2 && m.exception.plannedRelease === 1 && m.exception.noValidRoster === 1 && m.exception.fastRelease === 0 && m.unlocatable === 1, m);
      // 方案 §七第 1 点：无法定位要记单号；§九：预计暂缓与例外在写入参数关闭期间只记计数（完整名单由预查脚本出）
      // 全等白名单：顶层键、exception 子对象键逐个全等；再递归收集除 unlocatableList 外的全部数字与字符串叶子值，不得出现任何会暂缓 / 例外 / 未到期的种子单号
      //   （数字与其字符串形式都查）。单号以嵌套对象、塞进 exception 对象、拼进字符串带回，都会在这里被抓到。
      const shape = logShape(m, ids);
      check(`[C2-13] 写入参数 ${label}：日志只带无法定位的单号与原因，不带会暂缓 / 例外的单号（顶层键与 exception 键全等白名单 + 叶子值里找不到种子单号）`, shape.ok, shape);
    } finally { await g.stop(); }
  }
  {
    const clk = { now: NOW }, timers = fakeTimers();
    const g = await startFixture({ clock: async () => clk.now, timers, sweepEnabled: true, writeEnabled: true });
    try {
      const I = g.mod._internals, X = c2Tools(g);
      const started = g.logs.find(l => l.args[0] === '[sys-overdue-hold] 超期暂缓扫描已排定');
      check('[C2-13] 写入参数为 true：启动日志带参数当前值（开）', !!started && started.args[1].write === true, started && started.args);
      for (let i = 0; i < 30; i++) await g.seedIssue('feature', '开发中', { enteredAt: OLD });   // 垫号：种子单号 ≥ 31，不与计数字段撞值
      const ids = await seedMix(g);
      await timers.fire();
      let m = scanDoneMetas(g)[0];
      const shapeW = logShape(m, ids);
      // codex 626 L2：写入开启且无失败的场景：日志保留无法定位单号与原因，没有成功提交（8 张）、例外、未到期的单号
      check('[C2-13] 参数为 true 且全部提交成功：完成日志仍只带无法定位的单号与原因，不带已提交 / 例外 / 未到期的单号（同一份白名单 + 叶子值扫描）', shapeW.ok && m.committed === 8 && m.writeEnabled === true, shapeW);
      check('[C2-13] 参数为 true：启动补扫即写入，8 张会暂缓的单（四类 × 两状态）全部提交，日志标明已写入', m.writeEnabled === true && m.startup === true && m.scanned === 8 && m.expired === 8 && m.committed === 8 && m.changed === 0 && m.failedCount === 0 && m.snapshotAt === NOW, m);
      let flowOk = true;
      for (const h of ids.hold) {
        const row = await g.issue(h.id), tl = (await g.timeline(h.id)).filter(e => e.action_code === 'hold');
        const t = tl[0];
        flowOk = flowOk && row.status === '已暂缓' && tl.length === 1 && t.event_type === 'status_change' && t.from_status === h.status && t.to_status === '已暂缓'
          && t.operator_id === SYSTEM_ACTOR.id && t.operator_name === '系统' && t.summary === `${h.status}超过 7 天，系统自动暂缓`;
      }
      check('[C2-1] 扫描写入：四类 × 待验证 / 待上线 共 8 张，流水逐列（status_change / hold / 真实来源 / 系统 / 引擎生成的原因）', flowOk);
      check('[C2-13] 例外、无法定位、未到期的单一张没动', (await g.issue(ids.roster0)).status === '待验证' && (await g.issue(ids.planned)).status === '待上线'
        && (await g.issue(ids.unloc)).status === '待验证' && (await g.issue(ids.fresh)).status === '待验证');
      check('[C2-13] 提交后下一次扫描排在次日 08:00', I.overdueHoldSweep.status().due === nextEight(NOW));
      // 每天 08:00 扫描同样写入、且不再标记为启动补扫
      clk.now = '2030-12-21 08:00:00';
      const d1 = await g.seedIssue('feature', '待验证', { enteredAt: OLD });
      await timers.fire();
      m = scanDoneMetas(g)[1];
      check('[C2-13] 08:00 扫描同样写入（启动标记为 false、快照时刻为本轮时钟）', m.writeEnabled === true && m.startup === false && m.snapshotAt === '2030-12-21 08:00:00' && m.committed === 1 && m.expired === 1 && (await g.issue(d1)).status === '已暂缓', m);
      // 失败补试：同样写入
      clk.now = '2030-12-22 08:00:00';
      const d2 = await g.seedIssue('feature', '待上线', { enteredAt: OLD });
      g.hooks.beforeRun = (sql, args) => { if (isMainUpdateOf(d2, '待上线')(sql, args)) throw new Error('写入失败(夹具)'); };
      await timers.fire();
      delete g.hooks.beforeRun;
      m = scanDoneMetas(g)[2];
      let st = I.overdueHoldSweep.status();
      check('[C2-15] 普通失败：调度器计入失败、不计成功，退避 1 分钟（重试点 08:01:00），本轮已提交 0', m.expired === 0 && m.failedCount === 1 && m.committed === 0 && st.failStreak === 1 && st.due === '2030-12-22 08:01:00' && (await g.issue(d2)).status === '待上线', { m, st });
      check('[C2-15] 普通失败有单张失败日志（带单号与原因）', g.logs.some(l => l.level === 'error' && l.args[0] === '[sys-overdue-hold] 超期暂缓扫描单张失败' && l.args[1].issueId === d2 && l.args[1].message === '写入失败(夹具)'));
      clk.now = '2030-12-22 08:01:00';
      await timers.fire();
      m = scanDoneMetas(g)[3];
      st = I.overdueHoldSweep.status();
      check('[C2-13] 失败补试同样写入：补试那一轮提交成功，退避清零、回到每日 08:00', m.writeEnabled === true && m.startup === false && m.committed === 1 && m.expired === 1 && st.failStreak === 0 && st.due === '2030-12-23 08:00:00' && (await g.issue(d2)).status === '已暂缓', { m, st });
      void X;
    } finally { await g.stop(); }
  }
  {
    // 服务入口文件的依赖注入：写入参数严格等于 '1' 才为 true；隔离实例关闭扫描；展开必须在最后。
    //   文件名用拼接写法：本脚本既要读入口文件源码做静态断言、又要起子进程跑预查脚本，隔离静态守卫（T3）对这种组合
    //   不认字面量（守卫头注「要么改成拼接写法，要么进基线」）；这里只读源码，不起主服务。
    const serverSrc = fs.readFileSync(path.join(__dirname, '..', ['server', 'js'].join('.')), 'utf8').replace(/\r\n/g, '\n');
    // C4 LOW-1（预筛）：不把表达式写死成字面量再捕获——捕获键后面的实际表达式，「恰一处」只核存在与唯一，换算断言对捕获到的实际表达式求值。
    const m = /^\s*overdueHoldWriteEnabled: (.+),$/m.exec(serverSrc);
    check('[C2-13] 服务入口文件里注入写入参数的换算表达式存在，且只有一处', !!m && (serverSrc.match(/overdueHoldWriteEnabled:/g) || []).length === 1);
    const conv = v => { try { return new Function('process', 'return ' + m[1])({ env: v === undefined ? {} : { SYS_OVERDUE_HOLD_WRITE: v } }); } catch (_) { return 'ERR'; } };
    check('[C2-13] 换算：缺失 / 空 / 0 / true / yes / 带空格 / 01 / 大写 全部为 false', [undefined, '', '0', 'true', 'TRUE', 'yes', ' 1', '1 ', '01', 'on'].every(v => conv(v) === false));
    check("[C2-13] 换算：严格 '1' 才为 true", conv('1') === true);
    // 按行锚定（整行只有这一个键值，注释里提到不算），且各只出现 1 次；位置用锚定匹配到的那一行
    const enableLines = [...serverSrc.matchAll(/^\s*overdueHoldSweepEnabled: true,\s*$/gm)];
    const spreadLines = [...serverSrc.matchAll(/^\s*\.\.\.\(INSTANCE_CONFIG\.background === 'on' \? \{\} : \{ expirySweepEnabled: false, overdueHoldSweepEnabled: false \}\),\s*$/gm)];
    check('[C2-13] 服务入口文件里扫描启用行（整行锚定）与隔离展开行（整行锚定）各恰好一行，隔离展开关掉超期暂缓扫描，且展开行在启用行之后（后者覆盖前者）',
      enableLines.length === 1 && spreadLines.length === 1 && spreadLines[0].index > enableLines[0].index, { enable: enableLines.length, spread: spreadLines.length });
    const idxSrc = fs.readFileSync(path.join(__dirname, '../routes/sys-iteration/index.js'), 'utf8').replace(/\r\n/g, '\n');
    check('[C2-13] index.js：只有 deps.overdueHoldSweepEnabled === true 才启动，且受 expirySweepShutdown 约束', /if \(deps\.overdueHoldSweepEnabled === true && !expirySweepShutdown\) \{ if \(overdueHoldSweep\.start\(\)\)/.test(idxSrc));
    check('[C2-13] index.js：只有 deps.overdueHoldWriteEnabled === true 才写（模块内缺省关）', /const overdueHoldWriteOn = \(\) => deps\.overdueHoldWriteEnabled === true;/.test(idxSrc));
    check('[C2-16] index.js：停机同时停两个实例', /stopExpirySweep:\(\) => \{ expirySweepShutdown = true; return Promise\.all\(\[expirySweep\.stop\(\), overdueHoldSweep\.stop\(\)\]\); \}/.test(idxSrc));
    check('[C2-8] index.js：第二个实例经真实 createExpirySweep 接线，传自己的 labels、适配层的 listCandidates / expireOne 与包装后的 logger',
      /const overdueHoldSweep = createExpirySweep\(\{[^}]*logger:overdueHoldSweepLogger\(logger\), labels:OVERDUE_HOLD_LABELS,[\s\S]*?listCandidates:overdueHoldListCandidates,\s*expireOne:overdueHoldExpireOne,/.test(idxSrc));
  }

  // ── [C2-6] 重启时尚未到期、次日 08:00 恰好到期 ────────────────────────────────
  {
    const clk = { now: '2030-12-08 09:00:00' }, timers = fakeTimers();
    const g = await startFixture({ clock: async () => clk.now, timers, sweepEnabled: true, writeEnabled: true });
    try {
      const id = await g.seedIssue('feature', '待验证', { enteredAt: '2030-12-01 15:00:00' });
      await timers.fire();
      let m = scanDoneMetas(g)[0];
      check('[C2-15] 重启时（12-08 09:00）尚未到期：启动补扫不暂缓，日志无会暂缓、单仍在待验证', m.startup === true && m.willHold === 0 && m.committed === 0 && (await g.issue(id)).status === '待验证', m);
      check('[C2-15] 下一次扫描排在 12-09 08:00:00', g.mod._internals.overdueHoldSweep.status().due === '2030-12-09 08:00:00');
      clk.now = '2030-12-09 08:00:00';
      await timers.fire();
      m = scanDoneMetas(g)[1];
      check('[C2-15] 次日 08:00 恰好到期：这一轮暂缓（按进入时间 + 第 8 天 08:00 的时刻公式，与扫描几点跑无关）', m.startup === false && m.willHold === 1 && m.committed === 1 && (await g.issue(id)).status === '已暂缓', m);
    } finally { await g.stop(); }
  }

  // ── [C2-14 / C2-15] 扫描适配层经真实调度器：放弃、失败、回滚未确认、候选查询失败、跨授权到期点 ────────────────────────────────
  const clkA = { now: NOW };
  const gA = await startFixture({ clock: async () => clkA.now, writeEnabled: true });
  try {
    const X = c2Tools(gA), I = X.I, A = I.overdueHoldSweepAdapter;
    const retire = id => gA.rawRun("UPDATE sys_issues SET status='开发中' WHERE id=?", [id]);
    // C4 LOW-1（C2 预筛）：快照含本单在册行（含已移除行）。放弃类断言「单据与流水逐行不变」同时覆盖在册行，
    //   「唯一有效在册开发被移除」一组尤其需要——移除是该放弃场景的并发操作本身，放弃后在册表不得再被改动。
    const snapIssue = async id => JSON.stringify({ row: await gA.issue(id), tl: await gA.timeline(id), roster: await gA.rawAll('SELECT * FROM sys_issue_dev_assignees WHERE issue_id=? ORDER BY id', [id]) });
    const seed = (type = 'feature', status = '待验证', opts = {}) => gA.seedIssue(type, status, { enteredAt: OLD, ...opts });
    // 真实调度器 + 真实适配层；candidatesHook 在候选读出之后、逐张提交之前运行（模拟「读到候选后被别的操作改动」）
    function buildJob(timers, hook) {
      const jlogs = [];
      const base = { info: (m, meta) => jlogs.push({ level: 'info', m, meta }), error: (m, meta) => jlogs.push({ level: 'error', m, meta }) };
      const job = createExpirySweep({
        isReady: () => true, readNow: async () => clkA.now, logger: A.wrapLogger(base), labels: A.labels, setTimer: timers.setTimer, clearTimer: timers.clearTimer,
        listCandidates: async () => { const ids = await A.listCandidates(); if (hook && hook.afterList) await hook.afterList(ids); return ids; },
        expireOne: A.expireOne,
      });
      return { job, jlogs };
    }
    async function runRound(afterList) {
      const timers = fakeTimers();
      const { job, jlogs } = buildJob(timers, { afterList });
      job.start();
      await timers.fire();
      const status = job.status(), round = A.round(), timersLeft = timers.tasks.size;
      await job.stop();
      return { status, result: status.lastResult, round, jlogs, timersLeft };
    }
    const abandonOk = r => r.result.scanned === 1 && r.result.expired === 0 && r.result.failed.length === 0 && r.result.halted === false
      && r.round.changed === 1 && r.round.committed === 0 && r.status.failStreak === 0 && r.status.due === nextEight(r.round.snapshotAt) && r.timersLeft === 1;   // 未停扫：下一次 08:00 的定时器已排好
    const noErrLogs = (r, g) => !r.jlogs.some(l => l.level === 'error') && !g.logs.some(l => l.level === 'error' && String(l.args[0]).includes('[sys-overdue-hold]'));

    // 已提交
    const okId = await seed();
    const rOk = await runRound();
    check('[C2-15] 已提交：调度器成功数 +1、适配层已提交 +1、无失败无退避；本实例第一次调用的这一轮带启动补扫标记（补试不再标启动的断言在「方案 §八第 1 点」那一条）',rOk.result.scanned === 1 && rOk.result.expired === 1 && rOk.result.failed.length === 0 && rOk.round.committed === 1 && rOk.round.changed === 0
      && rOk.round.startup === true && rOk.status.failStreak === 0 && (await gA.issue(okId)).status === '已暂缓', rOk.result);
    check('[C2-15] 完成日志是同一条：调度器结果 + 适配层统计合并（快照时刻、三类计数、已提交、已变化、是否写入）', (() => {
      const l = rOk.jlogs.filter(x => x.level === 'info');
      return l.length === 1 && l[0].m === A.labels.scanDone && l[0].meta.snapshotAt === NOW && l[0].meta.willHold === 1 && l[0].meta.committed === 1 && l[0].meta.changed === 0 && l[0].meta.writeEnabled === true && l[0].meta.expired === 1;
    })());
    // 幂等：同一时刻再跑一轮，已暂缓的单不再是候选
    const rAgain = await runRound();
    check('[C2-14] 幂等：同一快照时刻重复执行不重复暂缓（候选为空、不再写流水、不再标记启动补扫）', rAgain.result.scanned === 0 && rAgain.round.startup === false && (await gA.timeline(okId)).filter(e => e.action_code === 'hold').length === 1);

    // 放弃：读到候选之后被改成「不再会暂缓」
    const advId = await seed();
    const rAdv = await runRound(async () => { await gA.rawRun("UPDATE sys_issues SET status='待上线' WHERE id=?", [advId]); });
    check('[C2-14] 变动后不再是「会暂缓」：状态已被推进 → 放弃（已变化 +1，不报错，不进退避，不计成功）', abandonOk(rAdv) && noErrLogs(rAdv, gA) && (await gA.issue(advId)).status === '待上线');
    await retire(advId);
    const planId = await seed('feature', '待上线');
    let planSnap = null;
    const rPlan = await runRound(async () => { await X.setRelease(planId, await X.mkRelease('计划中')); planSnap = await snapIssue(planId); });
    check('[C2-14] 变动后不再是「会暂缓」：加入计划中批次 → 放弃，单据与流水不变', abandonOk(rPlan) && noErrLogs(rPlan, gA) && (await snapIssue(planId)) === planSnap && (await gA.issue(planId)).status === '待上线');
    await retire(planId);
    const authId = await seed();
    let authSnap = null;
    const rAuth = await runRound(async () => { await X.setAuth(authId, '2030-12-20 07:00:00'); authSnap = await snapIssue(authId); });
    check('[C2-14] 变动后不再是「会暂缓」：新增有效授权 → 放弃，单据与流水不变', abandonOk(rAuth) && noErrLogs(rAuth, gA) && (await snapIssue(authId)) === authSnap);
    await retire(authId);
    // codex 626 M1：主状态没变（仍是待验证）但进入时间 / 有效在册人数变了——锁内复核若沿用候选阶段的进入时间或在册，下面两组都会误提交
    {
      const mutId = await seed();   // 已到期（进入时间 OLD）、默认一名有效在册
      let mutSnap = null;
      const rRe = await runRound(async () => {
        // 主状态离开待验证再回来：写两条真实状态变化流水，最后一条的进入时间在快照时刻尚未到期（12-19 + 8 天 08:00 = 12-27 > 快照 12-20 09:00）
        await X.addEvent(mutId, { from: '待验证', to: '开发中', at: '2030-12-18 10:00:00' });
        await X.addEvent(mutId, { from: '开发中', to: '待验证', at: '2030-12-19 10:00:00' });
        mutSnap = await snapIssue(mutId);
      });
      check('[C2-14] 候选读出后进入时间被重置（离开待验证又回来、最后一条流水未到期）：锁内按新进入时间复核 → 放弃，已变化 +1、提交 0、失败 0，单据与流水逐行不变',
        abandonOk(rRe) && noErrLogs(rRe, gA) && rRe.round.committed === 0 && rRe.result.expired === 0 && rRe.result.failed.length === 0 && mutSnap !== null
        && (await snapIssue(mutId)) === mutSnap && (await gA.issue(mutId)).status === '待验证' && (await gA.timeline(mutId)).every(e => e.action_code !== 'hold'), rRe.result);
      await retire(mutId);
      const rosId = await seed('bug', '待验证');   // bug、只有一名有效在册开发
      let rosSnap = null;
      const rRo = await runRound(async () => {
        await gA.rawRun("UPDATE sys_issue_dev_assignees SET removed_at='2030-12-20 08:30:00' WHERE issue_id=? AND removed_at IS NULL", [rosId]);
        rosSnap = await snapIssue(rosId);
      });
      check('[C2-14] 候选读出后唯一的有效在册开发被移除：锁内重算在册 → 零有效在册（例外），放弃，已变化 +1、提交 0、失败 0，单据、流水与在册行（含被移除的那一行）逐行不变',
        abandonOk(rRo) && noErrLogs(rRo, gA) && rRo.round.committed === 0 && rRo.result.expired === 0 && rRo.result.failed.length === 0 && rosSnap !== null
        && (await snapIssue(rosId)) === rosSnap && (await gA.issue(rosId)).status === '待验证' && (await gA.timeline(rosId)).every(e => e.action_code !== 'hold'), rRo.result);
      await retire(rosId);
    }
    const delId = await seed();
    const rDel = await runRound(async () => { await gA.rawRun('DELETE FROM sys_issues WHERE id=?', [delId]); });
    check('[C2-15] 放弃条件 1（查无此单，管理员物理删除）→ 放弃、已变化 +1、不报错', abandonOk(rDel) && noErrLogs(rDel, gA) && !(await gA.issue(delId)));
    const noopId = await seed();
    let hitNoop = 0;
    gA.hooks.fakeRun = (sql, args) => { if (isMainUpdateOf(noopId, '待验证')(sql, args)) { hitNoop++; return { changes: 0 }; } };
    const rNoop = await runRound();
    delete gA.hooks.fakeRun;
    check('[C2-15] 放弃条件 5（主更新明确返回 changes=0）→ 放弃、已变化 +1、不报错；钩子恰好命中一次', abandonOk(rNoop) && noErrLogs(rNoop, gA) && hitNoop === 1 && (await gA.issue(noopId)).status === '待验证', { hitNoop });
    await retire(noopId);
    // codex 626 M2（业务放弃）：两张候选，首张（单号小、排前）读出后被推进状态而放弃；业务放弃不是失败也不是致命，必须继续处理排后的次张
    {
      const first = await seed(), second = await seed();
      let secondHits = 0;
      gA.hooks.beforeRun = (sql, args) => { if (isMainUpdateOf(second, '待验证')(sql, args)) secondHits++; };
      let firstSnap = null;
      const rTwo = await runRound(async () => { await gA.rawRun("UPDATE sys_issues SET status='待上线' WHERE id=?", [first]); firstSnap = await snapIssue(first); });
      delete gA.hooks.beforeRun;
      const holdsSecond = (await gA.timeline(second)).filter(e => e.action_code === 'hold');
      check('[C2-15] 首张业务放弃、次张正常到期：两张都扫到，次张恰提交一次（主更新钩子命中 1 次、一条 hold 流水）、已变化恰 1、失败 0、不退避，次日 08:00 照常排定、未停扫',
        rTwo.result.scanned === 2 && rTwo.result.expired === 1 && rTwo.result.failed.length === 0 && rTwo.result.halted === false && rTwo.round.committed === 1 && rTwo.round.changed === 1
        && rTwo.status.failStreak === 0 && rTwo.status.due === nextEight(rTwo.round.snapshotAt) && rTwo.timersLeft === 1 && secondHits === 1 && holdsSecond.length === 1
        && (await gA.issue(second)).status === '已暂缓' && (await snapIssue(first)) === firstSnap && noErrLogs(rTwo, gA), { r: rTwo.result, committed: rTwo.round.committed, changed: rTwo.round.changed, secondHits });
      await retire(first); await retire(second);
    }
    // 变动后仍是「会暂缓」：新增一条已过期授权 / 关联到已发布批次 → 照常暂缓
    const expAuthId = await seed();
    const rExp = await runRound(async () => { await X.setAuth(expAuthId, '2030-12-10 10:00:00'); });
    check('[C2-14] 变动后仍是「会暂缓」：新增一条已过期的授权 → 照常暂缓（已提交 +1，已变化 0）', rExp.result.expired === 1 && rExp.round.committed === 1 && rExp.round.changed === 0 && (await gA.issue(expAuthId)).status === '已暂缓');
    const pubId = await seed('feature', '待上线');
    const rPub = await runRound(async () => { await X.setRelease(pubId, await X.mkRelease('已发布')); });
    check('[C2-14] 变动后仍是「会暂缓」：关联到已发布批次 → 照常暂缓', rPub.result.expired === 1 && rPub.round.committed === 1 && rPub.round.changed === 0 && (await gA.issue(pubId)).status === '已暂缓');
    // 其他 409 计失败：主更新结果缺失 / 行数为 2，不被当成放弃
    for (const [label, fake] of [['结果缺失', null], ['行数为 2', { changes: 2 }]]) {
      const id = await seed();
      const snap0 = await snapIssue(id);
      gA.hooks.fakeRun = (sql, args) => { if (isMainUpdateOf(id, '待验证')(sql, args)) return fake; };
      const r = await runRound();
      delete gA.hooks.fakeRun;
      check(`[C2-14] 主更新${label} → 409 计为失败：调度器记失败并退避 1 分钟、已变化不加、不计成功`, r.result.failed.length === 1 && r.result.failed[0] === id && r.result.expired === 0 && r.round.changed === 0 && r.round.committed === 0
        && r.status.failStreak === 1 && r.status.due === '2030-12-20 09:01:00' && r.status.halted === false && (await snapIssue(id)) === snap0, r.result);
      check(`[C2-14] 主更新${label}：单张失败日志带 409 原因`, r.jlogs.some(l => l.level === 'error' && l.m === A.labels.scanFailed && l.meta.issueId === id && l.meta.message === '迭代单状态已变更，请刷新重试'), r.jlogs);
      await retire(id);
    }
    // 回滚未确认 → 调度器停扫
    {
      const id = await seed();
      const snap0 = await snapIssue(id);
      let rb = 0;
      gA.hooks.beforeRun = (sql, args) => {
        if (isMainUpdateOf(id, '待验证')(sql, args)) throw new Error('写入失败(夹具)');
        if (sql === 'ROLLBACK') { rb++; throw new Error('rollback not confirmed'); }
      };
      const r = await runRound();
      delete gA.hooks.fakeRun; delete gA.hooks.beforeRun;
      await gA.rawRun('ROLLBACK');
      check('[C2-15] 回滚未确认：调度器停扫（status().halted 为真）、本轮结果 halted、不留下一个定时器', r.status.halted === true && r.result.halted === true && r.result.failed.length === 1 && r.timersLeft === 0 && rb === 1, { r: r.result, rb });
      check('[C2-15] 回滚未确认：报错日志（单张失败日志带「回滚未确认」，引擎另记停止扫描的错误日志）', r.jlogs.some(l => l.level === 'error' && l.m === A.labels.scanFailed && /回滚未确认/.test(l.meta.message))
        && gA.logs.some(l => l.level === 'error' && l.args[0] === '[sys-overdue-hold] 回滚未确认，停止超期暂缓扫描，需检查连接并重启'));
      check('[C2-15] 人工回滚之后单据与流水完整回到写入前', (await snapIssue(id)) === snap0);
      await retire(id);
    }
    // codex 626 M2（回滚未确认）：两张候选，首张（排前）写入失败且 ROLLBACK 未确认 → 致命：调度器停扫，不许再处理排后的次张
    {
      const first = await seed(), second = await seed();
      const snap1 = await snapIssue(first), snap2 = await snapIssue(second);
      let secondHits = 0, rb = 0;
      gA.hooks.beforeRun = (sql, args) => {
        if (isMainUpdateOf(second, '待验证')(sql, args)) secondHits++;
        if (isMainUpdateOf(first, '待验证')(sql, args)) throw new Error('写入失败(夹具)');
        if (sql === 'ROLLBACK') { rb++; throw new Error('rollback not confirmed'); }
      };
      const r = await runRound();
      delete gA.hooks.beforeRun;
      await gA.rawRun('ROLLBACK');
      // C4 LOW-2（C2 预筛）：下面「次张主更新钩子未命中（secondHits === 0）」与「次张整行与流水未变」两项在误继续时没有判别力——
      //   首张回滚未确认时连接上的事务仍开着，误继续处理次张会卡在 BEGIN IMMEDIATE 上，既不会走到次张的主更新、也不会改动次张。
      //   真正的判据是 cancelled / failed.length / rb / halted / timersLeft：halted 为真、cancelled 为假、只失败首张（failed.length === 1）、
      //   ROLLBACK 恰好尝试一次（rb === 1）、没有残留定时器（timersLeft === 0）。变异（去掉致命判定）时靠这几项判红，不靠那两项。
      check('[C2-15] 首张回滚未确认、次张正常到期：调度器停扫（halted）、无后续定时器、只失败首张（失败 1、提交 0）、次张的主更新钩子未命中，次张整行与流水未变',
        r.status.halted === true && r.result.halted === true && r.result.cancelled === false && r.timersLeft === 0 && r.result.failed.length === 1 && r.result.failed[0] === first && r.result.expired === 0 && r.round.committed === 0
        && rb === 1 && secondHits === 0 && (await snapIssue(second)) === snap2 && (await snapIssue(first)) === snap1, { r: r.result, rb, secondHits });
      await retire(first); await retire(second);
    }
    // 普通失败退避补试（同一个调度器实例：失败 → 退避 → 补试成功）
    {
      const id = await seed('bug', '待验证');
      const timers = fakeTimers();
      const { job, jlogs } = buildJob(timers, null);
      gA.hooks.beforeRun = (sql, args) => { if (isMainUpdateOf(id, '待验证')(sql, args)) throw new Error('写入失败(夹具)'); };
      job.start();
      await timers.fire();
      let st = job.status();
      delete gA.hooks.beforeRun;
      check('[C2-15] 普通失败：调度器计入失败、进入退避（1 分钟后补试），不计为成功', st.lastResult.failed[0] === id && st.lastResult.expired === 0 && st.failStreak === 1 && st.due === '2030-12-20 09:01:00' && !st.halted);
      clkA.now = '2030-12-20 09:01:00';
      await timers.fire();
      st = job.status();
      check('[C2-15] 退避到点补试：已提交，退避清零，回到每日 08:00', st.lastResult.expired === 1 && st.lastResult.failed.length === 0 && st.failStreak === 0 && st.due === '2030-12-21 08:00:00' && (await gA.issue(id)).status === '已暂缓', st);
      await job.stop();
      clkA.now = NOW;
    }
    // 候选查询抛错：适配层补记带快照时刻的失败日志，再由调度器记调度失败并退避
    {
      const timers = fakeTimers();
      const { job, jlogs } = buildJob(timers, null);
      gA.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw new Error('候选读失败(夹具)'); };
      const before = gA.logs.length;
      job.start();
      await timers.fire();
      delete gA.hooks.beforeAll;
      const st = job.status();
      const mine = gA.logs.slice(before).find(l => l.level === 'error' && l.args[0] === '[sys-overdue-hold] 超期暂缓候选查询失败');
      check('[C2-15] 候选查询抛错：适配层补记一条带快照时刻与原因的失败日志', !!mine && mine.args[1].snapshotAt === NOW && mine.args[1].message === '候选读失败(夹具)' && typeof mine.args[1].startup === 'boolean', mine && mine.args);
      check('[C2-15] 候选查询抛错：调度器走调度失败日志并退避，不写完成日志，适配层本轮统计清空', jlogs.some(l => l.level === 'error' && l.m === A.labels.scheduleFailed) && !jlogs.some(l => l.m === A.labels.scanDone)
        && st.failStreak === 1 && st.due === '2030-12-20 09:01:00' && A.round() === null);
      await job.stop();
    }
    // 系统 ID 被真实用户占用：锁内复核停扫
    {
      const id = await seed();
      const snap0 = await snapIssue(id);
      await gA.rawRun("INSERT INTO users(id,username,display_name,role) VALUES(?,?,?,?)", [SYSTEM_ACTOR.id, 'sys-collide', '冲突用户', 'user']);
      const r = await runRound();
      await gA.rawRun('DELETE FROM users WHERE id=?', [SYSTEM_ACTOR.id]);
      check('[C2-15] 系统审计 ID 被真实用户占用：锁内复核抛 fatal → 调度器停扫，单据不变', r.status.halted === true && r.result.failed[0] === id && (await snapIssue(id)) === snap0
        && r.jlogs.some(l => l.level === 'error' && /系统审计ID已被用户占用/.test(l.meta.message || '')));
      await retire(id);
    }
    // 跨授权到期点：授权 12-08 10:00 → 到期时刻 12-09 08:00:00
    {
      const idA = await seed('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
      await X.setAuth(idA, '2030-12-08 10:00:00');
      clkA.now = '2030-12-09 07:59:59';
      const r0 = await runRound();
      check('[C2-15] 快照取在授权到期点前一秒、授权仍有效 → 例外（先行上线授权），本轮没有候选', r0.result.scanned === 0 && r0.round.counts.exception_fast_release === 1 && (await gA.issue(idA)).status === '待验证');
      await X.clearAuth(idA);   // #73 在此刻清理了这份授权
      const r1 = await runRound();
      check('[C2-15] 快照取在授权到期点前一秒、读取时授权已被 #73 清理 → 按读到的数据与锁内复核为准：会暂缓并提交', r1.result.expired === 1 && r1.round.snapshotAt === '2030-12-09 07:59:59' && r1.round.committed === 1 && (await gA.issue(idA)).status === '已暂缓');
      const idB = await seed('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
      await X.setAuth(idB, '2030-12-08 10:00:00');
      clkA.now = '2030-12-09 08:00:01';
      const r2 = await runRound(async () => { await X.clearAuth(idB); });
      check('[C2-15] 候选读出后（授权已到期未清理）#73 清理了授权 → 锁内复核仍是会暂缓，提交', r2.result.expired === 1 && r2.round.committed === 1 && (await gA.issue(idB)).status === '已暂缓');
      // 锁内复核必须用本轮快照时刻、不能改读实时时钟：快照 07:59:58（候选无授权 → 会暂缓），候选读出后补一份有效授权
      //   （12-08 10:00 授权，到期 12-09 08:00:00），实时时钟推到 08:00:01。按快照复核：授权在快照时刻仍有效 → 例外 → 放弃；
      //   若误用实时时钟：授权已到期 → 仍会暂缓 → 提交（变异回测用）。
      const idD = await seed('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
      clkA.now = '2030-12-09 07:59:58';
      let snapD = null;
      const logBase = gA.logs.length;   // gA.logs 是累计的，前面的失败场景已经记过错误日志：只看本轮新增
      const r3 = await runRound(async () => { await X.setAuth(idD, '2030-12-08 10:00:00'); snapD = await snapIssue(idD); clkA.now = '2030-12-09 08:00:01'; });
      check('[C2-15] 快照 07:59:58 会暂缓、候选读出后补有效授权且实时时钟越过到期点 08:00:01 → 锁内复核按快照时刻判为例外：放弃（已变化 +1、已提交 0），单据与流水不变',
        r3.round.snapshotAt === '2030-12-09 07:59:58' && r3.result.scanned === 1 && r3.result.expired === 0 && r3.result.failed.length === 0 && r3.round.changed === 1 && r3.round.committed === 0
        && r3.status.failStreak === 0 && r3.timersLeft === 1 && !r3.jlogs.some(l => l.level === 'error') && !gA.logs.slice(logBase).some(l => l.level === 'error' && String(l.args[0]).includes('[sys-overdue-hold]'))
        && (await snapIssue(idD)) === snapD && (await gA.issue(idD)).status === '待验证', { snap: r3.round.snapshotAt, res: r3.result, changed: r3.round.changed, committed: r3.round.committed });
      await retire(idD);
      clkA.now = NOW;
    }
    // 回归：#73 自己的日志文案不受影响（真实 #73 实例跑一次）
    {
      const idC = await seed('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
      await X.setAuth(idC, '2030-12-08 10:00:00');
      clkA.now = '2030-12-09 08:00:00';
      const before = gA.logs.length;
      await I.expirySweep.runNow();
      clkA.now = NOW;
      check('[C2-15] #73 实例仍按原文案记完成日志（labels 默认值），且清掉了到期授权', gA.logs.slice(before).some(l => l.args[0] === '[系统迭代 #73] 授权到期扫描完成')
        && (await gA.issue(idC)).fast_release_auth_at === null);
      await retire(idC);
    }
  } finally { await gA.stop(); }

  // ── [C2-3 续] 授权时间合法时 #73 先跑 / 后跑两种顺序结果一致 ────────────────────────────────
  {
    const finalState = async order => {
      const clk = { now: '2030-12-09 08:00:00' };
      const g = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        const X = c2Tools(g), I = X.I;
        const id = await g.seedIssue('feature', '待验证', { enteredAt: '2030-11-20 10:00:00' });
        await X.setAuth(id, '2030-12-08 10:00:00');
        for (const step of order) await (step === 'hold' ? I.overdueHoldSweep : I.expirySweep).runNow();
        const row = await g.issue(id);
        return JSON.stringify({ status: row.status, auth: [row.fast_release_auth_at, row.fast_release_revoked_at, row.fast_release_consumed_at],
          flow: (await g.timeline(id)).map(e => JSON.stringify([e.event_type, e.action_code, e.from_status, e.to_status])).sort() });   // 两种顺序下写入先后不同，比的是流水集合
      } finally { await g.stop(); }
    };
    const holdFirst = await finalState(['hold', 73]), sweepFirst = await finalState([73, 'hold']);
    check('[C2-3] 授权时间合法：#73 先跑 / 后跑，结果一致（授权恰在到期时刻：暂缓 + 授权清理 + 同样的流水）', holdFirst === sweepFirst && JSON.parse(holdFirst).status === '已暂缓' && JSON.parse(holdFirst).auth.every(v => v === null), { holdFirst, sweepFirst });
  }

  // ── [C2-15 续] 启动补扫标记（第一次调用记启动补扫，失败也算）、候选读取的回滚日志文案、非 Error 拒绝值 ────────────────────────────────
  {
    const clk = { now: NOW };
    const g = await startFixture({ clock: async () => clk.now, writeEnabled: true });
    try {
      const A = g.mod._internals.overdueHoldSweepAdapter;
      g.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw new Error('候选读失败(夹具)'); };
      const err1 = await A.listCandidates().then(() => null, e => e);
      delete g.hooks.beforeAll;
      check('[C2-15] 首轮候选查询抛错：错误原样抛出，本轮统计清空', !!err1 && err1.message === '候选读失败(夹具)' && A.round() === null);
      await A.listCandidates();
      check('[C2-15] 方案 §八第 1 点：本实例第一次调用记为启动补扫（失败也算），补试那一轮不再标启动补扫', A.round() && A.round().startup === false && A.round().snapshotAt === NOW, A.round());
      await A.listCandidates();
      check('[C2-15] 补试成功之后的下一轮同样不标启动补扫', A.round() && A.round().startup === false);
      // 首次调用失败时，它自己的失败日志带 startup=true（与上面补试的 startup=false 对照）
      const g1b = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        const A1 = g1b.mod._internals.overdueHoldSweepAdapter;
        g1b.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw new Error('候选读失败(夹具)'); };
        const before1 = g1b.logs.length;
        await A1.listCandidates().then(() => null, e => e);
        delete g1b.hooks.beforeAll;
        const failLog = g1b.logs.slice(before1).find(l => l.level === 'error' && l.args[0] === '[sys-overdue-hold] 超期暂缓候选查询失败');
        check('[C2-15] 首次调用失败：失败日志 startup=true；其后补试成功的统计 startup=false', !!failLog && failLog.args[1].startup === true && (await A1.listCandidates(), A1.round().startup === false));
      } finally { await g1b.stop(); }
    } finally { await g.stop(); }
    // 候选读取的回滚故障记在超期暂缓名下，不记 #73；#73 自己的回滚文案缺省不变
    const g2 = await startFixture({ clock: async () => clk.now, writeEnabled: true });
    try {
      const A = g2.mod._internals.overdueHoldSweepAdapter;
      g2.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw new Error('候选读失败(夹具)'); };
      g2.hooks.beforeRun = sql => { if (sql === 'ROLLBACK') throw new Error('rollback not confirmed'); };
      const before = g2.logs.length;
      const err2 = await A.listCandidates().then(() => null, e => e);
      delete g2.hooks.beforeAll; delete g2.hooks.beforeRun;
      await g2.rawRun('ROLLBACK');
      const errs = g2.logs.slice(before).filter(l => l.level === 'error').map(l => String(l.args[0]));
      check('[C2-15] 候选读取的回滚未确认：错误带 expirySweepFatal，回滚日志记在 [sys-overdue-hold] 名下、不记 #73', !!err2 && err2.expirySweepFatal === true
        && errs.some(m => m.startsWith('[sys-overdue-hold] 回滚未确认')) && !errs.some(m => m.includes('[系统迭代 #73] 回滚未确认')), errs);
    } finally { await g2.stop(); }
    // codex 632：可扩展的 Error 实例，其 message 读取器会抛，同时 ROLLBACK 失败（#73 候选读取）。原地标记 expirySweepFatal 不读 message，
    //   所以停扫信号必须生效：halted 为真、抛出的仍是原对象且带 expirySweepFatal。调度器 halt() 之后在 runNow 的 catch 里读 message 写停扫日志，
    //   读取器会在那里再抛，所以 runNow 的拒绝值可能是读取器抛出的那个异常（getterErr）而不是原对象——按实际行为收值，两种都接受，核心断言是 halted 与原对象的标记。
    {
      const getterErr = new Error('读 message 失败(夹具)');
      const origG = new Error('placeholder');
      Object.defineProperty(origG, 'message', { configurable: true, get() { throw getterErr; } });
      const gX = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        gX.hooks.beforeAll = sql => { if (sql.includes('fast_release_auth_at IS NOT NULL') && !sql.includes('entry_event_id')) throw origG; };
        gX.hooks.beforeRun = sql => { if (sql === 'ROLLBACK') throw new Error('rollback not confirmed'); };
        const errX = await gX.mod._internals.expirySweep.runNow().then(() => null, e => e);
        delete gX.hooks.beforeAll; delete gX.hooks.beforeRun;
        await gX.rawRun('ROLLBACK');
        check('[C2-15] codex 632：#73 候选读取抛「message 读取器会抛的可扩展 Error」且 ROLLBACK 失败：调度器停扫（halted），原对象被原地标记 expirySweepFatal、没有被包装（无 cause）',
          gX.mod._internals.expirySweep.status().halted === true && origG.expirySweepFatal === true && !('cause' in origG)
          && (errX === origG || errX === getterErr), { halted: gX.mod._internals.expirySweep.status().halted, marked: origG.expirySweepFatal, errIsOrig: errX === origG, errIsGetterErr: errX === getterErr });
      } finally { await gX.stop(); }
    }
    // 反向：#73 自己的候选读取（它的查询不含 entry_event_id）回滚未确认时，日志第一个参数恰好是 #73 原文（#73 调用没有传超期暂缓的文案）
    const g3 = await startFixture({ clock: async () => clk.now, writeEnabled: true });
    try {
      const orig73 = new Error('#73 候选读失败(夹具)');
      g3.hooks.beforeAll = sql => { if (sql.includes('fast_release_auth_at IS NOT NULL') && !sql.includes('entry_event_id')) throw orig73; };
      g3.hooks.beforeRun = sql => { if (sql === 'ROLLBACK') throw new Error('rollback not confirmed'); };
      const before = g3.logs.length;
      const err3 = await g3.mod._internals.expirySweep.runNow().then(() => null, e => e);
      delete g3.hooks.beforeAll; delete g3.hooks.beforeRun;
      await g3.rawRun('ROLLBACK');
      const errs3 = g3.logs.slice(before).filter(l => l.level === 'error').map(l => String(l.args[0]));
      check('[C2-15] #73 候选读取抛错且回滚未确认：错误带 expirySweepFatal，回滚日志第一个参数恰好等于 #73 原文，且不出现超期暂缓的文案',
        !!err3 && err3.expirySweepFatal === true && errs3.includes('[系统迭代 #73] 回滚未确认，停止后台扫描，需检查连接并重启') && !errs3.some(m => m.startsWith('[sys-overdue-hold]')), errs3);
      // #73 的 Error 路径逐字不变（codex 625 复看 LOW-1）：抛出的就是原对象（没被包装、没有 cause），回滚日志第二个参数恰好是 { message } 一个键
      const rb73 = g3.logs.slice(before).find(l => l.level === 'error' && l.args[0] === '[系统迭代 #73] 回滚未确认，停止后台扫描，需检查连接并重启');
      check('[C2-15] #73 的 Error 路径：抛出的是原来的那个 Error 对象本身（message 不变、cause 为 undefined），回滚日志第二个参数全等 { message: "rollback not confirmed" }',
        err3 === orig73 && err3.message === '#73 候选读失败(夹具)' && err3.cause === undefined && !!rb73 && JSON.stringify(Object.keys(rb73.args[1])) === '["message"]' && rb73.args[1].message === 'rollback not confirmed', rb73 && rb73.args);
      // #73 调度器的停扫日志（expiry-sweep.js runNow 的 catch）带原异常 message，且调度器已停（C6 631 新增，原行为下同样成立）
      const stop73 = g3.logs.slice(before).find(l => l.level === 'error' && l.args[0] === '[系统迭代 #73] 到期扫描已停止');
      check('[C2-15] #73 候选读取失败 + 回滚未确认：停扫日志 [系统迭代 #73] 到期扫描已停止 的 message 为原异常的原文，调度器已停（halted）',
        !!stop73 && stop73.args[1].message === orig73.message && g3.mod._internals.expirySweep.status().halted === true, stop73 && stop73.args);
    } finally { await g3.stop(); }
    // codex 625 M1：非 Error 的拒绝值（null / 冻结对象）。候选读取抛它 + ROLLBACK 失败 → 调度器停扫、错误带 expirySweepFatal；
    //   单张调用抛 null（正常回滚）→ 本轮记一次失败、继续处理下一张，调度器不中断。
    //   C6 631：新增「带抛错 message 读取器的对象」样例（普通对象，不是 Error）。
    //   这四个原值都标记不上（null / 字符串样的非 Error、冻结对象、冻结的 Error 都不可扩展或不是 Error），走新建分支：
    //   message 恰为 `${rollbackLabel}（原异常不是可标记的 Error）`（这里按超期暂缓的回滚文案拼），原值留在 cause。
    const throwingGetter = Object.defineProperty({}, 'message', { get() { throw new Error('读 message 失败(夹具)'); } });
    for (const [label, thrown] of [['null', null], ['冻结对象', Object.freeze({ code: 'weird' })], ['冻结的 Error（Error 但标记不上）', Object.freeze(new Error('x'))], ['带抛错 message 读取器的对象', throwingGetter]]) {
      const gM = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        const sweep = gM.mod._internals.overdueHoldSweep;
        gM.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw thrown; };
        gM.hooks.beforeRun = sql => { if (sql === 'ROLLBACK') throw new Error('rollback not confirmed'); };
        const errM = await sweep.runNow().then(() => null, e => e);
        delete gM.hooks.beforeAll; delete gM.hooks.beforeRun;
        await gM.rawRun('ROLLBACK');
        check(`[C2-15] 候选读取抛 ${label} 且 ROLLBACK 失败：调度器停扫，错误是带 expirySweepFatal 的 Error，原值留在 cause、回滚异常留在 rollbackError`,
          errM instanceof Error && errM !== thrown && errM.expirySweepFatal === true && errM.cause === thrown && errM.rollbackError instanceof Error && sweep.status().halted === true
          && errM.message === '[sys-overdue-hold] 回滚未确认，停止超期暂缓扫描，需检查连接并重启（原异常不是可标记的 Error）', { errM: errM && errM.message, halted: sweep.status().halted });
      } finally { await gM.stop(); }
    }
    // 候选查询抛 null、ROLLBACK 正常（codex 625 复看 LOW-2）：调度器 execute 里 listCandidates 抛错会让 runNow 拒绝（走 tick 的 catch 记调度失败）；
    //   适配层必须把 null 包成 Error，否则 tick 的 catch 读 null.message 自己再抛。非致命：不停扫。
    {
      const gC = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        const sweep = gC.mod._internals.overdueHoldSweep;
        gC.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw null; };
        const errC = await sweep.runNow().then(() => null, e => e);
        delete gC.hooks.beforeAll;
        check('[C2-15] 候选查询抛 null 而 ROLLBACK 正常：runNow 的拒绝值是 Error、消息恰为固定文案「[sys-overdue-hold] 抛出了非 Error 的值」（不拼原值）、cause 为 null、调度器未停扫（不带 expirySweepFatal）',
          errC instanceof Error && errC.message === '[sys-overdue-hold] 抛出了非 Error 的值' && errC.cause === null && 'cause' in errC && sweep.status().halted === false && errC.expirySweepFatal !== true, { errC: errC && errC.message, halted: sweep.status().halted });
      } finally { await gC.stop(); }
    }
    // C6（简化 h）：不再对原值做字符串转换。原值是无法转字符串的对象（无原型对象，String() 会抛）和字符串时，消息仍是同一句固定文案，原值留在 cause。
    for (const [label, thrown] of [['无法转字符串的对象（无原型）', Object.create(null)], ['字符串', '候选读取失败(字符串)']]) {
      const gU = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        const sweep = gU.mod._internals.overdueHoldSweep;
        gU.hooks.beforeAll = sql => { if (sql.includes('entry_event_id')) throw thrown; };
        const errU = await sweep.runNow().then(() => null, e => e);
        delete gU.hooks.beforeAll;
        check(`[C2-15] 候选查询抛${label}而 ROLLBACK 正常：拒绝值是 Error、消息恰为固定文案、cause 为原值、调度器未停扫`,
          errU instanceof Error && errU.message === '[sys-overdue-hold] 抛出了非 Error 的值' && errU.cause === thrown && sweep.status().halted === false && errU.expirySweepFatal !== true, { errU: errU && errU.message, halted: sweep.status().halted });
      } finally { await gU.stop(); }
    }
    {
      const gN = await startFixture({ clock: async () => clk.now, writeEnabled: true });
      try {
        const sweep = gN.mod._internals.overdueHoldSweep;
        const a1 = await gN.seedIssue('feature', '待验证', { enteredAt: OLD }), a2 = await gN.seedIssue('feature', '待验证', { enteredAt: OLD });
        gN.hooks.beforeRun = (sql, args) => { if (isMainUpdateOf(a1, '待验证')(sql, args)) throw null; };
        const res = await sweep.runNow();
        delete gN.hooks.beforeRun;
        check('[C2-15] 单张调用抛 null（正常回滚）：本轮记一次失败、继续处理下一张（已提交 1），调度器不停扫',
          res.scanned === 2 && res.expired === 1 && res.failed.length === 1 && res.failed[0] === a1 && res.halted === false && sweep.status().halted === false
          && (await gN.issue(a1)).status === '待验证' && (await gN.issue(a2)).status === '已暂缓', res);
        check('[C2-15] 单张抛 null 的失败日志带包装后的说明（含「非 Error」），不是读 null.message 的 TypeError', gN.logs.some(l => l.level === 'error' && l.args[0] === '[sys-overdue-hold] 超期暂缓扫描单张失败' && l.args[1].issueId === a1 && l.args[1].message === '[sys-overdue-hold] 抛出了非 Error 的值'));
      } finally { await gN.stop(); }
    }
    const idxSrc =fs.readFileSync(path.join(__dirname, '../routes/sys-iteration/index.js'), 'utf8').replace(/\r\n/g, '\n');
    check('[C2-15] #73 的回滚未确认文案仍是原文且只出现在 expiryTransaction 的缺省参数里（#73 调用不传参）',
      (idxSrc.match(/\[系统迭代 #73\] 回滚未确认，停止后台扫描，需检查连接并重启/g) || []).length === 1
      && /async function expiryTransaction\(operation, rollbackLabel = '\[系统迭代 #73\] 回滚未确认，停止后台扫描，需检查连接并重启'\)/.test(idxSrc));
  }

  // ── [C2-16] 停机：扫描进行中停止，等待在途事务结束、不留半写 ────────────────────────────────
  {
    const clk = { now: NOW }, timers = fakeTimers();
    const g = await startFixture({ clock: async () => clk.now, timers, sweepEnabled: true, writeEnabled: true });
    // codex 626 M3：释放函数、停机与扫描的承诺都放在 try 外，清理块里先释放挂起的主更新、再等扫描与停机结束、最后才关夹具（断言失败也不遗留在途等待）
    let release = null, stopP = null, firing = null;
    try {
      const a = await g.seedIssue('feature', '待验证', { enteredAt: OLD });
      const b = await g.seedIssue('feature', '待验证', { enteredAt: OLD });
      let hit = false;
      const gate = new Promise(resolve => { release = resolve; });
      g.hooks.beforeRun = (sql, args) => { if (isMainUpdateOf(a, '待验证')(sql, args)) { hit = true; return gate; } };
      firing = timers.fire();
      for (let i = 0; i < 400 && !hit; i++) await sleep(5);
      check('[C2-16] 前提：扫描已进入第一张单的写事务（主更新被挂起）', hit === true);
      stopP = g.mod.stopExpirySweep();
      const raced = await Promise.race([stopP.then(() => 'stopped'), sleep(150).then(() => 'pending')]);
      check('[C2-16] 在途事务未结束时，stopExpirySweep 一直在等', raced === 'pending');
      release();
      await stopP; await firing;
      const st = g.mod._internals.overdueHoldSweep.status();
      const tlA = (await g.timeline(a)).filter(e => e.action_code === 'hold');
      check('[C2-16] 在途事务完整提交（状态、流水一条、不留半写），停机后返回', (await g.issue(a)).status === '已暂缓' && tlA.length === 1 && tlA[0].from_status === '待验证' && st.stopped === true && st.running === false);
      check('[C2-16] 停机后不再处理后面的候选：第二张单没动，本轮标记 cancelled，调度器不再排定时器', (await g.issue(b)).status === '待验证' && (await g.timeline(b)).every(e => e.action_code !== 'hold') && st.lastResult.cancelled === true && st.lastResult.expired === 1 && timers.tasks.size === 0, st.lastResult);
    } finally {
      if (release) release();   // 先释放挂起的主更新（重复释放无副作用）
      delete g.hooks.beforeRun;
      if (stopP) await stopP.catch(() => {});
      if (firing) await firing.catch(() => {});
      await g.stop();
    }
  }

  // ── [C2-P] 预查脚本：与分类函数一致、库文件不变、系统 ID 核查、回滚基线三种原因 ────────────────────────────────
  {
    // codex 626 M3：临时目录从建出来起就归 finally 管。成功结束才清理（unlinkSync / rmdirSync，不用 fs.rmSync）；断言失败 / 抛错时保留现场并打印路径，便于取证。
    let tmp = null, tmpClean = false;
    const script = path.join(__dirname, 'sys-overdue-hold-precheck.js');
    // 子进程：60 秒超时；起不来、超时被杀（error / signal）一律当场抛错，不拿空输出继续往下解析
    const run = args => {
      const x = spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', timeout: 60000, killSignal: 'SIGKILL' });
      if (x.error || x.signal || x.status === null) throw new Error(`预查子进程未正常结束：${JSON.stringify(args)} error=${x.error && x.error.message} signal=${x.signal} status=${x.status}`);
      return x;
    };
    // 解析 JSON 输出前先确认退出码 0、stderr 为空
    const parseOk = (x, what) => { if (x.status !== 0 || x.stderr !== '') throw new Error(`预查子进程输出不可解析（${what}）：status=${x.status} stderr=${x.stderr}`); return JSON.parse(x.stdout); };
    // 每份临时库：创建后、首个子进程之前记 sha256 与同名伴随文件（-wal / -shm / -journal）；全部子进程结束后复核
    const tracked = [];
    const track = file => { tracked.push({ file, sha: sha256(file), companions: fs.readdirSync(path.dirname(file)).filter(n => n.startsWith(path.basename(file)) && n !== path.basename(file)).sort().join('|') }); };
    const g = await startFixture({ clock: async () => NOW, writeEnabled: true });
    try {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'oh-c2-'));
      const X = c2Tools(g), I = X.I;
      const ids = await seedMix(g);
      const fa = await g.seedIssue('feature', '待验证', { enteredAt: OLD, roster: [] }); await X.setAuth(fa, '2030-12-20 07:00:00');   // 例外 1 一张
      const un2 = await g.seedIssue('bug', '待上线', { entry: false });   // 无法定位再一张
      // 系统 ID 核查（引擎写 hold 之前）：用户表无占用、没有系统身份的 hold 流水 → 独占成立
      const dbFile0 = path.join(tmp, 'before-hold.db');
      await g.rawRun('VACUUM INTO ?', [dbFile0]);
      track(dbFile0);
      const o0 = parseOk(run(['--db', dbFile0, '--now', NOW, '--json']), 'before-hold');
      check('[C2-P] 系统 ID 核查（尚无自动暂缓）：用户表占用 0、系统 ID 的 hold 流水 0 行 → 独占成立', o0.systemIdCheck.usersRows === 0 && o0.systemIdCheck.holdEventRows === 0 && o0.systemIdCheck.exclusiveBeforeFirstEnable === true && o0.systemIdCheck.exclusive === undefined && o0.systemIdCheck.systemId === SYSTEM_ACTOR.id && o0.systemIdCheck.note === '系统 ID 名下 hold 流水为 0：首次打开写入参数前应为 0，符合。', o0.systemIdCheck);
      // 系统身份写过的 hold 流水（真实引擎）
      const heldByEngine =await I.overdueHoldOne(ids.hold[0].id, ids.hold[0].status, async () => true);
      // 回滚基线：已暂缓的 bug 单，旧版恢复锚点各种形态
      const mkBug = async () => g.seedIssue('bug', '已暂缓', { entry: false });
      const anchor = (id, from, at) => X.addEvent(id, { from, to: '已暂缓', at, action: 'hold' });
      const rNo = await mkBug();
      const rNull = await mkBug(); const aNull = (await anchor(rNull, null, '2030-12-10 10:00:00')).lastID;
      const rEmpty = await mkBug(); const aEmpty = (await anchor(rEmpty, '', '2030-12-10 10:00:00')).lastID;
      const rNotProc = await mkBug(); const aNotProc = (await anchor(rNotProc, '待验证', '2030-12-10 10:00:00')).lastID;
      const rGood = await mkBug(); await anchor(rGood, '处理中', '2030-12-10 10:00:00');
      const rFeature = await g.seedIssue('feature', '已暂缓', { entry: false });
      const rLatestGood = await mkBug(); await anchor(rLatestGood, '待验证', '2030-12-09 10:00:00'); await anchor(rLatestGood, '处理中', '2030-12-10 10:00:00');
      const rLatestBad = await mkBug(); await anchor(rLatestBad, '处理中', '2030-12-09 10:00:00'); const aLatestBad = (await anchor(rLatestBad, '待上线', '2030-12-10 10:00:00')).lastID;
      const dbFile = path.join(tmp, 'prod-copy.db');
      await g.rawRun('VACUUM INTO ?', [dbFile]);
      track(dbFile);
      const shaBefore = sha256(dbFile), dirBefore = fs.readdirSync(tmp).sort().join('|');
      const RT = '29c55c473975dc66385cbb2984097f1fa47cd08e';   // 已核对清单里的回滚目标（v1.202.0 上次部署）
      const r = run(['--db', dbFile, '--now', NOW, '--rollback-target', RT, '--json']);
      check('[C2-P] 预查脚本 --json 运行成功（退出码 0、stderr 为空）', r.status === 0 && r.stderr === '', { status: r.status, stderr: r.stderr });
      const out = parseOk(r, 'prod-copy');
      const cls = await I.classifyOverdue(NOW);
      check('[C2-P] 输出标明数据读取时间与快照时刻（--now 指定）', typeof out.readAt === 'string' && /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(out.readAt) && out.snapshotAt === NOW && out.snapshotSource === '--now 指定');
      check('[C2-P] 三类计数、总数与分类函数一致', JSON.stringify(out.counts) === JSON.stringify(cls.counts) && out.total === cls.total, { out: out.counts, cls: cls.counts });
      const pick = key => cls.items.filter(it => (it.result.kind === 'exception' ? 'exception_' + it.result.exceptionKind : it.result.kind) === key).map(it => it.id);
      check('[C2-P] 会暂缓 / 例外三分项 / 无法定位的单号与分类函数逐类一致', JSON.stringify(out.willHold.map(x => x.id)) === JSON.stringify(pick('will_hold'))
        && JSON.stringify(out.exceptions.fastRelease.map(x => x.id)) === JSON.stringify(pick('exception_fast_release'))
        && JSON.stringify(out.exceptions.plannedRelease.map(x => x.id)) === JSON.stringify(pick('exception_planned_release'))
        && JSON.stringify(out.exceptions.noValidRoster.map(x => x.id)) === JSON.stringify(pick('exception_no_valid_roster'))
        && JSON.stringify(out.unlocatable.map(x => x.id)) === JSON.stringify(pick('unlocatable')));
      check('[C2-P] 具体名单：会暂缓 7（已被引擎暂缓的那张不再计）/ 例外 3 / 无法定位 2', out.counts.will_hold === 7 && out.counts.exception_total === 3 && out.counts.unlocatable === 2 && out.exceptions.fastRelease[0].id === fa && out.unlocatable.some(x => x.id === ids.unloc && x.reason === 'no_entry_event') && out.unlocatable.some(x => x.id === un2), out.counts);
      check('[C2-P] 系统 ID 核查（引擎写过 1 条自动暂缓后）：hold 流水 1 行 → 独占判为不成立（该行是本功能自己写的，上线前不应有）', heldByEngine.ok === true && out.systemIdCheck.usersRows === 0 && out.systemIdCheck.holdEventRows === 1
        && out.systemIdCheck.exclusiveBeforeFirstEnable === false && out.systemIdCheck.note.includes('写入参数打开之后出现属正常') && out.systemIdCheck.eventsByAction.some(e => e.actionCode === 'hold' && e.rows === 1), out.systemIdCheck);
      const expectRows = [[rNo, null, 'no_anchor'], [rNull, aNull, 'prior_empty'], [rEmpty, aEmpty, 'prior_empty'], [rNotProc, aNotProc, 'prior_not_processing'], [rLatestBad, aLatestBad, 'prior_not_processing']]
        .sort((x, y) => x[0] - y[0]).map(([issueId, anchorId, reason]) => ({ issueId, anchorId, reason, rollbackTarget: RT }));
      check('[C2-P] 回滚基线：三种原因各有行（找不到锚点 / 前置状态为空含 NULL 与空串 / 前置状态不是处理中），带单号、旧版锚点 ID（缺锚点为空）、原因、回滚目标提交', JSON.stringify(out.rollbackBaseline.rows) === JSON.stringify(expectRows), { got: out.rollbackBaseline.rows, expectRows });
      check('[C2-P] 回滚基线只含 bug 单、只看最近一条锚点（旧版谓词取 id 最大）：锚点正常的 bug、非 bug 单、最近锚点正常的单都不列', ![rGood, rFeature, rLatestGood].some(id => out.rollbackBaseline.rows.some(x => x.issueId === id)) && out.rollbackBaseline.target === RT && out.rollbackBaseline.skipped === false);
      check('[C2-P] 库文件 sha256 前后不变，目录里没有新增文件（无日志 / 临时文件）', sha256(dbFile) === shaBefore && fs.readdirSync(tmp).sort().join('|') === dirBefore);
      const t = run(['--db', dbFile, '--now', NOW, '--rollback-target', RT]);
      check('[C2-P] 文本输出：说明是预计名单、标明快照时刻、三类计数与各类单号、系统 ID 核查、回滚基线', t.status === 0 && /预计名单/.test(t.stdout) && t.stdout.includes(`快照时刻：${NOW}（--now 指定）`) && t.stdout.includes('数据读取时间：')
        && t.stdout.includes(`会暂缓：${cls.counts.will_hold} 张`) && t.stdout.includes('== 系统 ID 核查 ==') && t.stdout.includes('== 回滚基线') && t.stdout.includes(`单号 ${rNo}　旧版锚点 ID （无）　原因 找不到锚点　回滚目标提交 ${RT}`)
        && t.stdout.includes(`单号 ${rNull}　旧版锚点 ID ${aNull}　原因 锚点前置状态为空`), t.stdout);
      // 裁定 1：脚本读取时刻之外另印库文件修改时间；LOW-5：无法定位原因文本输出用中文、JSON 保留代码
      const p2 = n => String(n).padStart(2, '0');
      const mt = fs.statSync(dbFile).mtime;
      const mtExpect = `${mt.getFullYear()}-${p2(mt.getMonth() + 1)}-${p2(mt.getDate())} ${p2(mt.getHours())}:${p2(mt.getMinutes())}:${p2(mt.getSeconds())}`;
      const tLines = t.stdout.split('\n').map(s => s.trim());
      const readLine = tLines.find(s => s.startsWith('数据读取时间：')), mtimeLine = tLines.find(s => s.startsWith('库文件修改时间：'));
      check('[C2-P] 输出另印库文件修改时间：JSON 值等于文件 mtime；文本里「数据读取时间」与「库文件修改时间」是两行，各自跟着对应的值（读取时刻 / 文件 mtime，标「副本文件修改时间，可作取副本时刻参考」）', out.dbFileMtime === mtExpect
        && !!readLine && !!mtimeLine && /^数据读取时间：\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}（库当前时刻）$/.test(readLine)
        && mtimeLine === `库文件修改时间：${mtExpect}（副本文件修改时间，可作取副本时刻参考）`, { json: out.dbFileMtime, mtExpect, readLine, mtimeLine });
      check('[C2-P] 无法定位的原因：文本输出为中文（没有改状态流水），不出现英文代码；JSON 输出仍是代码 no_entry_event', t.stdout.includes('没有改状态流水') && !/no_entry_event|entry_status_mismatch|entry_time_invalid|auth_time_invalid/.test(t.stdout)
        && out.unlocatable.some(x => x.reason === 'no_entry_event'));
      {   // 直调导出的 renderText：四种无法定位原因各造一张单，逐条核「单号 → 对应中文」（互换映射会判红）
        const PRE = require('./sys-overdue-hold-precheck');
        const four = [[9001, 'no_entry_event', '没有改状态流水'], [9002, 'entry_status_mismatch', '最近一条改状态流水与当前状态不符'],
          [9003, 'entry_time_invalid', '进入时间为空、格式异常或算不出到期时刻'], [9004, 'auth_time_invalid', '授权时间格式异常或算不出到期时刻']];
        const synth = { ...out, unlocatable: four.map(([id, reason]) => ({ id, type: 'feature', status: '待验证', entryAt: null, reason })), counts: { ...out.counts, unlocatable: 4 } };
        const rendered = PRE.renderText(synth);
        const bad = four.filter(([id, , zh]) => !rendered.includes(`#${id}（feature / 待验证 / ${zh}）`));
        check('[C2-P] renderText：四种无法定位原因各一张单，每张单号后跟的就是对应中文', bad.length === 0 && !/no_entry_event|entry_status_mismatch|entry_time_invalid|auth_time_invalid/.test(rendered), { bad, rendered });
      }
      // 缺省快照时刻 + 省略回滚目标（codex 625 M3 的第三种：只做普通预查，基线一节写明未出基线）
      {
        const x = run(['--db', dbFile, '--json']); const o = parseOk(x, 'default-now');
        const xt = run(['--db', dbFile]);
        check('[C2-P] 缺省快照时刻取库当前时刻（输出标明来源）；省略 --rollback-target：普通预查照出，JSON 里 rollbackBaseline 为 {target:null, skipped:true, rows:[]}，文本写「未指定回滚目标，未出基线」且没有基线行',
          x.status === 0 && o.snapshotSource === '库当前时刻' && o.snapshotAt === o.readAt && JSON.stringify(o.rollbackBaseline) === JSON.stringify({ target: null, skipped: true, rows: [] })
          && xt.status === 0 && xt.stdout.includes('未指定回滚目标，未出基线') && !xt.stdout.includes(`单号 ${rNo}　`) && !xt.stdout.includes('回滚目标提交 '), { x: x.status, rb: o.rollbackBaseline, xt: xt.stdout.slice(-300) });
      }
      // 回滚目标：清单内（上面已出基线）/ 清单外（40 位合法形状的别的提交号）/ 形状不合（7 位短号、非十六进制）
      {
        const PRE2 = require('./sys-overdue-hold-precheck');
        check('[C2-P] 已核对清单是冻结的四个完整提交号（v1.202.0 上次部署 / v1.203.0 / v1.204.0（2026-12-11 20:55 上线）/ 本线基点）', Object.isFrozen(PRE2.ROLLBACK_RULES_VERIFIED_TARGETS)
          && JSON.stringify(PRE2.ROLLBACK_RULES_VERIFIED_TARGETS) === JSON.stringify(['29c55c473975dc66385cbb2984097f1fa47cd08e', 'ffa774fa5c9303c36ab7d6209e623f36cfbc37cc', '0c6ee7cbc431ec42095c2652b1a1080c4e8313a3', 'b5173adc81005ba4f960682529faa2a0337ba609']));
        const outList = run(['--db', dbFile, '--now', NOW, '--rollback-target', 'a'.repeat(40), '--json']);
        check('[C2-P] 回滚目标不在清单（合法 40 位形状）：退出码 1、stderr 报明「不在已核对清单」、stdout 为空（不出任何基线行）', outList.status === 1 && /不在已核对清单/.test(outList.stderr) && outList.stdout === '', { s: outList.status, e: outList.stderr });
        const short = run(['--db', dbFile, '--rollback-target', 'abc1234']);
        check('[C2-P] 回滚目标 7 位短号不再接受：退出码 2、报「40 位」', short.status === 2 && /40 位/.test(short.stderr) && short.stdout === '', { s: short.status, e: short.stderr });
        const second = run(['--db', dbFile, '--now', NOW, '--rollback-target', 'ffa774fa5c9303c36ab7d6209e623f36cfbc37cc', '--json']);
        const secondOut = parseOk(second, 'second-target');
        check('[C2-P] 回滚目标是清单里的另一个提交号（v1.203.0）：同样出基线（5 行）', secondOut.rollbackBaseline.rows.length === 5 && secondOut.rollbackBaseline.skipped === false);
        // C5 F1 C-1：生产 2026-12-11 20:55 升到 v1.204.0（0c6ee7cb…），它是现行回滚目标，必须不被拒、能出基线（行数与其余清单内目标一致）
        const v204 = run(['--db', dbFile, '--now', NOW, '--rollback-target', '0c6ee7cbc431ec42095c2652b1a1080c4e8313a3', '--json']);
        let v204Out = null; try { v204Out = JSON.parse(v204.stdout); } catch (_) { /* 被拒时 stdout 为空：交给下面的断言报红，不在这里抛 */ }
        check('[C2-P] 回滚目标 v1.204.0（0c6ee7cb…，现行生产回滚目标）：不被拒（退出码 0、stderr 无「不在已核对清单」）、出基线（5 行、skipped=false、target 回显）',
          v204.status === 0 && !/不在已核对清单/.test(v204.stderr) && !!v204Out && v204Out.rollbackBaseline.rows.length === 5 && v204Out.rollbackBaseline.skipped === false
          && v204Out.rollbackBaseline.target === '0c6ee7cbc431ec42095c2652b1a1080c4e8313a3', { s: v204.status, e: v204.stderr });
      }
      // 系统 ID 核查的文本说明（codex 625 L3）与预查机时区提示（风险项）
      {
        const t0 = run(['--db', dbFile0, '--now', NOW]).stdout;
        check('[C2-P] 系统 ID 文本说明：hold 流水为 0 → 「首次打开写入参数前应为 0，符合」', t0.includes('hold 流水为 0：首次打开写入参数前应为 0，符合') && !t0.includes('告警：'));
        check('[C2-P] 系统 ID 文本说明：hold 流水非 0 → 同时说明两种情形（打开前出现须改用流水来源标记；打开之后出现属正常），不再一概判冲突；JSON 仍保留原始计数',
          t.stdout.includes('首次打开写入参数前出现 → 须改用流水来源标记') && t.stdout.includes('写入参数打开之后出现属正常') && !t.stdout.includes('系统 ID 独占') && out.systemIdCheck.holdEventRows === 1
          && t.stdout.replace(/\r?\n/g, '').includes(out.systemIdCheck.note));   // JSON 的 note 与文本是同一份说明
        check('[C2-P] 快照时刻一行之后有时区提示：按运行机本地时区取、时区不同时用 --now 传生产本地时间', (() => { const L = t.stdout.split('\n'); const i = L.findIndex(s => s.startsWith('快照时刻：')); return i >= 0 && L[i + 1].includes('本地时区') && L[i + 1].includes('--now'); })());
      }
      // 系统 ID 被占用时核查报不独占
      await g.rawRun('INSERT INTO users(id,username,display_name,role) VALUES(?,?,?,?)', [SYSTEM_ACTOR.id, 'sys-collide', '冲突用户', 'user']);
      const dbFile2 = path.join(tmp, 'prod-copy-2.db');
      await g.rawRun('VACUUM INTO ?', [dbFile2]);
      track(dbFile2);
      const o2 = parseOk(run(['--db', dbFile2, '--now', NOW, '--json']), 'collide');
      check('[C2-P] 用户表占用了系统 ID 时，核查报占用 1 行、独占不成立', o2.systemIdCheck.usersRows === 1 && o2.systemIdCheck.exclusiveBeforeFirstEnable === false && o2.systemIdCheck.note.startsWith('告警：用户表里已有账号占用了系统 ID'), o2.systemIdCheck);
      const tUser = run(['--db', dbFile2, '--now', NOW]).stdout;
      check('[C2-P] 用户表占用系统 ID 的告警不变（文本带「告警」与改用流水来源标记）', tUser.includes('告警：用户表里已有账号占用了系统 ID，须改用流水来源标记'));
      // 用法与失败
      const bad = [[[], 2, /缺少 --db/], [['--db', dbFile, '--now', '2030-02-30 10:00:00'], 2, /--now/], [['--db', dbFile, '--rollback-target', 'XYZ'], 2, /--rollback-target/], [['--db', dbFile, '--nope'], 2, /不认识的参数/], [['--db'], 2, /缺少取值/],
        [['--db', path.join(tmp, 'nope.db')], 1, /预查失败/]];
      for (const [args, code, re] of bad) {
        const x = run(args);
        check(`[C2-P] 参数 ${JSON.stringify(args.map(a => a === dbFile ? '<db>' : a))} → 退出码 ${code}、stderr 说明原因`, x.status === code && re.test(x.stderr) && x.stdout === '', { status: x.status, stderr: x.stderr });
      }
      // 只读性：脚本源码（去注释）里没有任何写语句 / 写入口，用只读方式打开并开 query_only
      const code = fs.readFileSync(script, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
      check('[C2-P] 脚本源码无写语句（INSERT / UPDATE / DELETE / ALTER / CREATE / DROP / REPLACE / VACUUM / ATTACH），只读打开且 query_only', !/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|REPLACE|VACUUM|ATTACH)\b/i.test(code)
        && /sqlite3\.OPEN_READONLY/.test(code) && /PRAGMA query_only = ON/.test(code));
      check('[C2-P] 回滚基线的「处理中」也是写死的字面量：不再读新版 transitions.js', /const BUG_HOLD_FROM = Object\.freeze\(\['处理中'\]\);/.test(code) && !/require\([^)]*transitions/.test(code) && !/transitionsForType|TRANSITIONS/.test(code));
      check('[C2-P] 回滚基线的旧版谓词是写死的字面量，不引用新版常量',/event_type='status_change' AND action_code='hold' AND to_status='已暂缓' ORDER BY id DESC LIMIT 1/.test(code) && !/HOLD_ANCHOR_EVENT_WHERE_SQL/.test(code));
      // codex 626 M3：每份临时库（含文本输出、默认参数、第二个提交号、占用系统 ID 的副本）在首个子进程之前与最后一个子进程之后比 sha256 与同名伴随文件；目录里恰好只有这几份库
      const shaNow = tracked.map(t => ({ file: path.basename(t.file), same: sha256(t.file) === t.sha, companions: fs.readdirSync(tmp).filter(n => n.startsWith(path.basename(t.file)) && n !== path.basename(t.file)).sort().join('|') === t.companions }));
      check('[C2-P] 全部子进程结束后：三份临时库（运行前 / 用占用系统 ID / 引擎写过 hold 后）sha256 与首个子进程之前相同、没有 -wal / -shm / -journal 伴随文件，目录里恰好只有这三份库',
        tracked.length === 3 && shaNow.every(s => s.same && s.companions) && fs.readdirSync(tmp).sort().join('|') === tracked.map(t => path.basename(t.file)).sort().join('|'), { shaNow, entries: fs.readdirSync(tmp) });
      tmpClean = true;   // 走到这里说明本块全部断言都过了：finally 才清理；失败则保留现场
    } finally {
      await g.stop();
      if (tmp && tmpClean) { for (const f of fs.readdirSync(tmp)) fs.unlinkSync(path.join(tmp, f)); fs.rmdirSync(tmp); }
      else if (tmp) console.error(`[C2-P] 失败，保留临时目录供取证：${tmp}`);
    }
  }

  console.log(`[C2] 新增断言 ${pass - c2Start} 条`);
}

// ════════════════════════════════════════════════════════════════════════════════════════
// C3 段：列表与详情的「自动」标记、备注起点（kind / 起点时间）、详情 can_resume（方案 §六第 7 点、§十、§十一；完整矩阵与变异在 C4）
//   来源判定只有一份逻辑（classifyHoldSource），列表与详情都经 deriveHoldDisplay；这里直调纯函数，再经真实 HTTP 看列表与详情是否一致。
// ════════════════════════════════════════════════════════════════════════════════════════
async function runC3() {
  const c3Start = pass;
  const SYS = SYSTEM_ACTOR.id;
  // ── classifyHoldSource 纯函数：六种结果各一例 ──
  {
    const f0 = await startFixture({ writeEnabled: true });
    try {
      const I = f0.mod._internals;
      const row = { type: 'feature' };
      const eq = (label, got, want) => check(label, JSON.stringify(got) === JSON.stringify(want), got);
      const auto = I.classifyHoldSource(row, { id: 5, from_status: '待验证', operator_id: SYS }, { id: 5 });
      eq('[C3] classifyHoldSource：A 与 B 同一条、系统 ID、前置状态 ∈ overdue_hold.from → auto，带锚点', auto, { kind: 'auto', reason: null, anchor: { id: 5, fromStatus: '待验证' } });
      check('[C3] classifyHoldSource：返回冻结对象（含锚点）', Object.isFrozen(auto) && Object.isFrozen(auto.anchor));
      eq('[C3] classifyHoldSource：待上线前置也是 auto', I.classifyHoldSource(row, { id: 5, from_status: '待上线', operator_id: SYS }, { id: 5 }).kind, 'auto');
      eq('[C3] classifyHoldSource：系统 ID 但前置状态不在 overdue_hold.from（开发中）→ manual', I.classifyHoldSource(row, { id: 5, from_status: '开发中', operator_id: SYS }, { id: 5 }), { kind: 'manual', reason: null, anchor: { id: 5, fromStatus: '开发中' } });
      eq('[C3] classifyHoldSource：非系统 ID（管理员）→ manual', I.classifyHoldSource(row, { id: 5, from_status: '待验证', operator_id: ADMIN }, { id: 5 }).kind, 'manual');
      eq('[C3] classifyHoldSource：找不到锚点 → unknown / no_anchor', I.classifyHoldSource(row, null, { id: 5 }), { kind: 'unknown', reason: 'no_anchor', anchor: null });
      eq('[C3] classifyHoldSource：前置状态 NULL → unknown / empty_prior', I.classifyHoldSource(row, { id: 5, from_status: null, operator_id: SYS }, { id: 5 }), { kind: 'unknown', reason: 'empty_prior', anchor: null });
      eq('[C3] classifyHoldSource：前置状态空串 → unknown / empty_prior', I.classifyHoldSource(row, { id: 5, from_status: '', operator_id: SYS }, { id: 5 }).reason, 'empty_prior');
      eq('[C3] classifyHoldSource：A 与 B 不是同一条（B 更晚）→ unknown / anchor_mismatch', I.classifyHoldSource(row, { id: 5, from_status: '待验证', operator_id: SYS }, { id: 6 }), { kind: 'unknown', reason: 'anchor_mismatch', anchor: null });
      eq('[C3] classifyHoldSource：没有最近状态变化行 → anchor_mismatch', I.classifyHoldSource(row, { id: 5, from_status: '待验证', operator_id: SYS }, null).reason, 'anchor_mismatch');
      eq('[C3] classifyHoldSource：前置状态为空先于 A/B 比较判掉（B 也不同时仍报 empty_prior）', I.classifyHoldSource(row, { id: 5, from_status: '', operator_id: SYS }, { id: 6 }).reason, 'empty_prior');
      // 单据当前不在暂缓、读取异常这两种仍由 resolveResumeHoldSourceInTxn 自己处理（纯函数不管）
      eq('[C3] resolveResumeHoldSourceInTxn：不在已暂缓 → unknown / not_held（不查锚点）', await I.resolveResumeHoldSourceInTxn({ id: 1, type: 'feature', status: '待验证' }), { kind: 'unknown', reason: 'not_held', anchor: null });
      // deriveHoldDisplay 纯函数：字段、辅助列清除
      const base = { type: 'feature', status: '已暂缓', hold_anchor_id: 5, hold_anchor_from: '待验证', hold_anchor_operator: SYS, hold_anchor_at: '2030-12-01 10:00:00', hold_latest_change_id: 5, hold_note_last_id: null, hold_note_last_at: null };
      const d1 = I.deriveHoldDisplay({ ...base });
      eq('[C3] deriveHoldDisplay：自动暂缓、无备注 → hold_auto true、anchor、起点 = 锚点时间；七个辅助列已删除', d1, { type: 'feature', status: '已暂缓', hold_auto: true, hold_note_start_kind: 'anchor', hold_note_start_at: '2030-12-01 10:00:00' });
      eq('[C3] deriveHoldDisplay：有有效备注 → note，起点 = 备注时间', (({ hold_auto, hold_note_start_kind, hold_note_start_at }) => ({ hold_auto, hold_note_start_kind, hold_note_start_at }))(I.deriveHoldDisplay({ ...base, hold_note_last_id: 8, hold_note_last_at: '2030-12-04 08:00:00' })), { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: '2030-12-04 08:00:00' });
      for (const [label, badAt] of [['NULL', null], ['空串', ''], ['非字符串', 20301204]]) {
        const dbad = I.deriveHoldDisplay({ ...base, hold_note_last_id: 8, hold_note_last_at: badAt });
        check(`[C3] deriveHoldDisplay：有有效备注但备注时间为${label} → unavailable、起点 null（不退回锚点），hold_auto 仍按来源判定`, dbad.hold_note_start_kind === 'unavailable' && dbad.hold_note_start_at === null && dbad.hold_auto === true, dbad);
      }
      for (const [label, badAt] of [['日历进位日期 2030-02-30', '2030-02-30 09:00:00'], ['缺时分秒', '2030-12-04'], ['非法月份', '2030-13-04 08:00:00'], ['T 分隔', '2030-12-04T08:00:00']]) {
        const dbad = I.deriveHoldDisplay({ ...base, hold_note_last_id: 8, hold_note_last_at: badAt });
        check(`[C3] deriveHoldDisplay：有效备注时间为${label} → unavailable、起点 null`, dbad.hold_note_start_kind === 'unavailable' && dbad.hold_note_start_at === null && dbad.hold_auto === true, dbad);
      }
      for (const badAnchor of ['2030-13-01 00:00:00', 'abc', '2030-02-30 10:00:00']) {
        const dba = I.deriveHoldDisplay({ ...base, hold_anchor_at: badAnchor, hold_note_last_id: 8, hold_note_last_at: '2030-12-04 08:00:00' });
        check(`[C3] deriveHoldDisplay：锚点时间为「${badAnchor}」配有效备注 → unavailable、起点 null（不采用备注时间）`, dba.hold_note_start_kind === 'unavailable' && dba.hold_note_start_at === null && dba.hold_auto === true, dba);
        const dbn = I.deriveHoldDisplay({ ...base, hold_anchor_at: badAnchor });
        check(`[C3] deriveHoldDisplay：锚点时间为「${badAnchor}」无备注 → unavailable`, dbn.hold_note_start_kind === 'unavailable' && dbn.hold_note_start_at === null, dbn);
      }
      check('[C3] deriveHoldDisplay：对照——锚点与备注时间都合法 → note、取备注时间', (r => r.hold_note_start_kind === 'note' && r.hold_note_start_at === '2030-12-04 08:00:00')(I.deriveHoldDisplay({ ...base, hold_note_last_id: 8, hold_note_last_at: '2030-12-04 08:00:00' })));
      check('[C3] deriveHoldDisplay：没有有效备注（id 为 NULL）时备注时间无关，仍走 anchor', I.deriveHoldDisplay({ ...base, hold_note_last_id: null, hold_note_last_at: '2030-12-04 08:00:00' }).hold_note_start_kind === 'anchor');
      const dm = I.deriveHoldDisplay({ ...base, hold_anchor_operator: ADMIN });
      check('[C3] deriveHoldDisplay：手动暂缓 → hold_auto false、kind 仍是 anchor', dm.hold_auto === false && dm.hold_note_start_kind === 'anchor');
      const dn = I.deriveHoldDisplay({ ...base, status: '待验证' });
      check('[C3] deriveHoldDisplay：不在暂缓 → hold_auto false、kind 与起点为 null', dn.hold_auto === false && dn.hold_note_start_kind === null && dn.hold_note_start_at === null);
      const du = I.deriveHoldDisplay({ ...base, hold_latest_change_id: 9, hold_note_last_id: 8, hold_note_last_at: '2030-12-04 08:00:00' });
      check('[C3] deriveHoldDisplay：A≠B → hold_auto false、kind unavailable、起点 null（即使有备注）', du.hold_auto === false && du.hold_note_start_kind === 'unavailable' && du.hold_note_start_at === null);
      const dx = I.deriveHoldDisplay({ ...base, hold_anchor_at: null });
      check('[C3] deriveHoldDisplay：锚点时间为空 → kind unavailable，hold_auto 仍按来源判定为 true', dx.hold_note_start_kind === 'unavailable' && dx.hold_note_start_at === null && dx.hold_auto === true);
      const dz = I.deriveHoldDisplay({ ...base, hold_anchor_id: null });
      check('[C3] deriveHoldDisplay：锚点缺失 → hold_auto false、unavailable', dz.hold_auto === false && dz.hold_note_start_kind === 'unavailable');
      const ds = I.deriveHoldDisplay({ ...base, hold_anchor_operator: ADMIN }, Object.freeze({ kind: 'auto', reason: null, anchor: null }));
      check('[C3] deriveHoldDisplay：传入来源判定时以它为准（详情与 can_resume 同一份判定）', ds.hold_auto === true);
      check('[C3] deriveHoldDisplay：辅助列常量就是那七个，且处理后一个都不剩', JSON.stringify([...OH.HOLD_DISPLAY_HELPER_COLUMNS]) === JSON.stringify(['hold_anchor_id', 'hold_anchor_from', 'hold_anchor_operator', 'hold_anchor_at', 'hold_latest_change_id', 'hold_note_last_id', 'hold_note_last_at'])
        && [d1, dm, dn, du, dx, dz, ds].every(r => OH.HOLD_DISPLAY_HELPER_COLUMNS.every(c => !(c in r))));
    } finally { await f0.stop(); }
  }

  // ── 经真实 HTTP：列表与详情 ──
  const f = await startFixture({ writeEnabled: true });
  try {
    const I = f.mod._internals, X = c2Tools(f);
    const yes = async () => true;
    const roster = [
      { user_id: VALID_DEV, dev_status: 'code_submitted' },
      { user_id: REMOVED_DEV, dev_status: 'code_submitted', removed: true },
      { user_id: EXCUSED_DEV, dev_status: 'excused' },
      // 建单人（created_by 默认 7）在详情里没有「建单人可见」这一条（index.js 详情可见性注释：不含 isCreator），只有另有可见依据时才打得开详情：
      //   这里给他一行已免除的在册记录（只提供读可见性，不构成「有效在册开发」），让他经「建单人」这一条依据判 can_resume。
      { user_id: CREATOR, dev_status: 'excused' },
    ];
    const todayStr = (await f.rawAll("SELECT date('now','localtime') AS d"))[0].d;
    const autoHeld = async (opts = {}) => {
      const id = await f.seedIssue('feature', '待验证', { roster, ...opts });
      const r = await I.overdueHoldOne(id, '待验证', yes);
      assert.ok(r.ok === true, '夹具自动暂缓失败 ' + JSON.stringify(r));
      return id;
    };
    const manualHeld = async () => {
      const id = await f.seedIssue('feature', '待验证', { roster });
      const r = await f.api(ADMIN, 'POST', `/sys-issues/${id}/hold`, { reason: '管理员手动暂缓' });
      assert.equal(r.status, 200, '夹具手动暂缓失败 ' + JSON.stringify(r));
      return id;
    };
    const anchorId = async id => (await f.rawAll("SELECT id FROM sys_issue_timeline WHERE issue_id = ? AND event_type = 'status_change' AND action_code = 'hold' AND to_status = '已暂缓' ORDER BY id DESC LIMIT 1", [id]))[0].id;
    const setAt = (eventId, at) => f.rawRun('UPDATE sys_issue_timeline SET created_at = ? WHERE id = ?', [at, eventId]);
    const listItem = async (id, user = ADMIN) => { const r = await f.api(user, 'GET', '/sys-issues'); assert.equal(r.status, 200, '列表失败 ' + JSON.stringify(r.body).slice(0, 200)); return r.body.items.find(x => Number(x.id) === id); };
    const detail = (id, user = ADMIN) => f.api(user, 'GET', `/sys-issues/${id}`);
    const tri = o => ({ hold_auto: o.hold_auto, hold_note_start_kind: o.hold_note_start_kind, hold_note_start_at: o.hold_note_start_at });
    // 同一张单的列表项与详情的三个字段全等，且等于期望
    const expectBoth = async (label, id, want) => {
      const l = await listItem(id), d = await detail(id);
      assert.equal(d.status, 200, '详情失败 ' + JSON.stringify(d.body).slice(0, 200));
      check(`[C3] ${label}：列表三字段 = 期望`, JSON.stringify(tri(l)) === JSON.stringify(want), { list: tri(l), want });
      check(`[C3] ${label}：详情三字段 = 列表三字段（同一份派生）`, JSON.stringify(tri(d.body.issue)) === JSON.stringify(tri(l)), { list: tri(l), detail: tri(d.body.issue) });
    };
    const addNote = async (id, content) => { const r = await f.api(ADMIN, 'POST', `/sys-issues/${id}/hold-notes`, { note_date: todayStr, content }); assert.equal(r.status, 200, '加备注失败 ' + JSON.stringify(r.body)); return r.body.note_id; };
    const noteRow = async (id, noteId) => (await f.rawAll('SELECT * FROM sys_issue_timeline WHERE id = ? AND issue_id = ?', [noteId, id]))[0];
    const A_AT = '2030-12-01 10:00:00', N1_AT = '2030-12-05 09:00:00', N2_AT = '2030-12-03 09:00:00';

    // 来源：自动 / 手动 / 不在暂缓 / A≠B
    const A = await autoHeld(); await setAt(await anchorId(A), A_AT);
    const M = await manualHeld(); await setAt(await anchorId(M), A_AT);
    const N = await f.seedIssue('feature', '待验证', { roster });
    const X1 = await autoHeld(); await setAt(await anchorId(X1), A_AT);
    await X.addEvent(X1, { from: '待验证', to: '开发中', at: '2030-12-02 10:00:00' });   // 暂缓之后又有一条状态变化 → A≠B
    await expectBoth('自动暂缓单', A, { hold_auto: true, hold_note_start_kind: 'anchor', hold_note_start_at: A_AT });
    await expectBoth('手动暂缓单', M, { hold_auto: false, hold_note_start_kind: 'anchor', hold_note_start_at: A_AT });
    await expectBoth('不在暂缓的单', N, { hold_auto: false, hold_note_start_kind: null, hold_note_start_at: null });
    await expectBoth('A≠B 的数据（主状态仍是已暂缓）', X1, { hold_auto: false, hold_note_start_kind: 'unavailable', hold_note_start_at: null });

    // 备注起点序列（自动暂缓单 B；每步列表与详情全等）
    const B = await autoHeld(); await setAt(await anchorId(B), A_AT);
    await expectBoth('备注起点·无备注', B, { hold_auto: true, hold_note_start_kind: 'anchor', hold_note_start_at: A_AT });
    const n1 = await addNote(B, '第一条'); await setAt(n1, N1_AT);
    await expectBoth('备注起点·写一条', B, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N1_AT });
    const n2 = await addNote(B, '第二条'); await setAt(n2, N2_AT);   // 刻意比 n1 的时间更早：按流水 id 取最近一条，不按时间取最大
    await expectBoth('备注起点·再写一条（取后一条；它的时间比前一条更早，仍按 id 取）', B, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N2_AT });
    const e2 = await f.api(ADMIN, 'POST', `/sys-issues/${B}/hold-notes/${n2}/edit`, { note_date: todayStr, content: '第二条（改）' });
    assert.equal(e2.status, 200, '编辑失败 ' + JSON.stringify(e2.body));
    await expectBoth('备注起点·编辑后一条 → 起点不变', B, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N2_AT });
    const v2 = await f.api(ADMIN, 'POST', `/sys-issues/${B}/hold-notes/${n2}/void`, { reason: '写错了' });
    assert.equal(v2.status, 200, '作废失败 ' + JSON.stringify(v2.body));
    await expectBoth('备注起点·作废后一条 → 退回前一条', B, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N1_AT });
    const v1 = await f.api(ADMIN, 'POST', `/sys-issues/${B}/hold-notes/${n1}/void`, { reason: '也写错了' });
    assert.equal(v1.status, 200, '作废失败 ' + JSON.stringify(v1.body));
    await expectBoth('备注起点·全部作废 → 回到锚点', B, { hold_auto: true, hold_note_start_kind: 'anchor', hold_note_start_at: A_AT });
    // 带 ref_id 的 hold_note 不是原备注，不算
    await f.rawRun(`INSERT INTO sys_issue_timeline(issue_id,event_type,summary,action_code,ref_id,operator_id,operator_name,created_at) VALUES(?,?,?,?,?,?,?,?)`, [B, 'note', '带 ref_id 的假备注', 'hold_note', n1, ADMIN, '测试管理员', '2030-12-09 09:00:00']);
    await expectBoth('备注起点·带 ref_id 的 hold_note 不算原备注', B, { hold_auto: true, hold_note_start_kind: 'anchor', hold_note_start_at: A_AT });
    // 上一轮（锚点之前）的备注不算：先在待验证状态下插一条备注流水（时间比锚点晚，以证明按 id 而不是按时间排除），再自动暂缓
    const P = await f.seedIssue('feature', '待验证', { roster });
    await f.rawRun(`INSERT INTO sys_issue_timeline(issue_id,event_type,summary,action_code,ref_id,operator_id,operator_name,created_at) VALUES(?,?,?,?,?,?,?,?)`, [P, 'note', '上一轮备注', 'hold_note', null, ADMIN, '测试管理员', '2030-12-09 09:00:00']);
    const pr = await I.overdueHoldOne(P, '待验证', yes); assert.ok(pr.ok === true);
    await setAt(await anchorId(P), A_AT);
    await expectBoth('备注起点·锚点之前的备注（上一轮）不算', P, { hold_auto: true, hold_note_start_kind: 'anchor', hold_note_start_at: A_AT });

    // 有效原备注的写入时间取不到（NULL / 空串）→ 备注天数无法计算（unavailable），不退回锚点；对照组时间正常 → note
    for (const [label, badAt] of [['NULL', null], ['空串', '']]) {
      const Q = await autoHeld(); await setAt(await anchorId(Q), A_AT);
      const q1 = await addNote(Q, '时间正常的较早一条'); await setAt(q1, N2_AT);
      await expectBoth(`备注时间缺失·${label}·对照：较早一条时间正常 → note`, Q, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N2_AT });
      const q2 = await addNote(Q, '时间缺失的最近一条'); await setAt(q2, badAt);
      await expectBoth(`备注时间缺失·${label}·最近一条有效备注时间为${label} → unavailable（不退回较早一条、不退回锚点）`, Q, { hold_auto: true, hold_note_start_kind: 'unavailable', hold_note_start_at: null });
      const vq = await f.api(ADMIN, 'POST', `/sys-issues/${Q}/hold-notes/${q2}/void`, { reason: '作废缺时间的一条' });
      assert.equal(vq.status, 200, '作废失败 ' + JSON.stringify(vq.body));
      await expectBoth(`备注时间缺失·${label}·作废该条后 → 退回较早一条（note）`, Q, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N2_AT });
    }
    {
      const Q = await autoHeld(); await setAt(await anchorId(Q), A_AT);
      const q1 = await addNote(Q, '唯一一条'); await setAt(q1, null);
      await expectBoth('备注时间缺失·本轮唯一一条有效备注时间为 NULL → unavailable（不显示成「本轮未写备注」）', Q, { hold_auto: true, hold_note_start_kind: 'unavailable', hold_note_start_at: null });
    }

    // M1：时间值按「格式 + 日历往返」校验（isValidCivilDatetime），不只看非空字符串
    {
      const Q = await autoHeld(); await setAt(await anchorId(Q), A_AT);
      const qn = await addNote(Q, '进位日期'); await setAt(qn, '2030-02-30 09:00:00');
      await expectBoth('M1·有效备注时间为 2030-02-30（日历进位日期）→ unavailable', Q, { hold_auto: true, hold_note_start_kind: 'unavailable', hold_note_start_at: null });
      await setAt(qn, '2030-12-04');
      await expectBoth('M1·有效备注时间只有日期（缺时分秒）→ unavailable', Q, { hold_auto: true, hold_note_start_kind: 'unavailable', hold_note_start_at: null });
      await setAt(qn, N1_AT);
      await expectBoth('M1·对照：备注时间恢复合法 → note', Q, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N1_AT });
      for (const badAnchor of ['2030-13-01 00:00:00', 'abc']) {
        await setAt(await anchorId(Q), badAnchor);
        await expectBoth(`M1·锚点时间为「${badAnchor}」配一条有效备注 → unavailable（不采用备注时间）`, Q, { hold_auto: true, hold_note_start_kind: 'unavailable', hold_note_start_at: null });
      }
      await setAt(await anchorId(Q), A_AT);
      await expectBoth('M1·对照：锚点时间恢复合法 → note', Q, { hold_auto: true, hold_note_start_kind: 'note', hold_note_start_at: N1_AT });
    }

    // M3(c)：自动暂缓 → 恢复 → 管理员再手动暂缓：第二轮不标自动，起点是第二轮锚点，非管理员不能恢复
    {
      const R2 = await autoHeld(); await setAt(await anchorId(R2), A_AT);
      const rn = await addNote(R2, '第一轮备注'); await setAt(rn, N1_AT);
      const rr = await f.api(CREATOR, 'POST', `/sys-issues/${R2}/resume`, { reason: '可以继续了' });
      assert.equal(rr.status, 200, '第一轮恢复失败 ' + JSON.stringify(rr.body));
      const rh = await f.api(ADMIN, 'POST', `/sys-issues/${R2}/hold`, { reason: '管理员再次暂缓' });
      assert.equal(rh.status, 200, '第二轮手动暂缓失败 ' + JSON.stringify(rh.body));
      const SECOND_AT = '2030-12-10 08:00:00';
      await setAt(await anchorId(R2), SECOND_AT);
      await expectBoth('M3(c)·自动 → 恢复 → 手动再暂缓：第二轮 hold_auto false，起点 = 第二轮锚点（第一轮备注不算）', R2, { hold_auto: false, hold_note_start_kind: 'anchor', hold_note_start_at: SECOND_AT });
      const cs = {};
      for (const [k, u] of [['creator', CREATOR], ['dev', VALID_DEV], ['admin', ADMIN]]) cs[k] = (await detail(R2, u)).body.issue.can_resume;
      check('[C3] M3(c)·第二轮（手动）：建单人 can_resume=false、有效开发 false、管理员 true', cs.creator === false && cs.dev === false && cs.admin === true, cs);
    }

    // M3(a)：来源判定的锚点查询失败 → 详情 200；非管理员 can_resume=false，管理员 true；三者 hold_auto=false
    //   C4 LOW-2（C3 预筛）：同一组断言再打在「最近状态变化」B 的查询上（resolveResumeHoldSourceInTxn 里第二条查询）——A 查成功、B 查失败，
    //   两条查询在同一个 try 里，任何一条失败都得到同一个 unknown / read_error，所以三角色详情的结果必须与锚点那组完全相同。
    //   B 查询按特征唯一命中：以 SELECT id FROM sys_issue_timeline WHERE issue_id = ? 开头 + STATUS_CHANGE_EVENT_WHERE_SQL 原文 + ORDER BY id DESC LIMIT 1；
    //   详情里展示列用的 (SELECT l.id ...) 子查询、恢复锚点那条 SELECT id, from_status, operator_id 都不满足，命中次数断言 = 3（每次详情恰一次）钉住唯一性。
    for (const [which, hookSql] of [
      ['锚点 A 查询', sql => sql.includes('SELECT id, from_status, operator_id FROM sys_issue_timeline')],
      ['最近状态变化 B 查询', sql => /^\s*SELECT id FROM sys_issue_timeline\s+WHERE issue_id = \? AND /.test(sql) && sql.includes(OH.STATUS_CHANGE_EVENT_WHERE_SQL) && /ORDER BY id DESC LIMIT 1\s*$/.test(sql)],
    ]) {
      const errs = () => f.logs.filter(l => l.level === 'error' && String(l.args[0]).includes('恢复来源判定读取失败')).length;
      const before = errs();
      const hitLog = [];   // C4 628 M2：每次命中记 { sql, args }，按请求前后的下标取增量，不再只看总数
      f.hooks.beforeAll = async (sql, args) => { if (hookSql(sql)) { hitLog.push({ sql, args }); throw new Error('模拟' + which + '失败'); } };
      try {
        const out = {}, per = {};
        for (const [k, u] of [['creator', CREATOR], ['dev', VALID_DEV], ['admin', ADMIN]]) {
          const h0 = hitLog.length, e0 = errs();
          const r = await detail(A, u);
          per[k] = { hits: hitLog.length - h0, errs: errs() - e0, hit: hitLog[h0] };
          out[k] = { s: r.status, can: r.status === 200 ? r.body.issue.can_resume : undefined, auto: r.status === 200 ? r.body.issue.hold_auto : undefined };
        }
        check(`[C3] M3(a)·${which}失败：三个角色详情都 200`, out.creator.s === 200 && out.dev.s === 200 && out.admin.s === 200, out);
        check(`[C3] M3(a)·${which}失败：建单人与有效开发 can_resume=false，管理员 true`, out.creator.can === false && out.dev.can === false && out.admin.can === true, out);
        check(`[C3] M3(a)·${which}失败：三者 hold_auto=false（不标自动）`, out.creator.auto === false && out.dev.auto === false && out.admin.auto === false, out);
        check(`[C3] M3(a)·${which}失败：每个角色的那一次详情请求，钩子增量恰为 1、「恢复来源判定读取失败」错误日志增量恰为 1（建单人 / 有效开发 / 管理员逐个核）`,
          ['creator', 'dev', 'admin'].every(k => per[k].hits === 1 && per[k].errs === 1), Object.fromEntries(Object.entries(per).map(([k, v]) => [k, { hits: v.hits, errs: v.errs }])));
        const shapeOk = k => { const h = per[k].hit; return !!h && Number(h.args[0]) === A && shapeSqlOk(which.startsWith('锚点') ? 'A' : 'B', h.sql); };
        check(`[C3] M3(a)·${which}失败：三次命中都是本单（参数 0 = ${A}）、且查询整句（投影 + 表名 + 条件常量原文 + 排序，空白归一后）与指定的${which}全等`,
          ['creator', 'dev', 'admin'].every(shapeOk), ['creator', 'dev', 'admin'].map(k => ({ k, args: per[k].hit && per[k].hit.args, sql: per[k].hit && per[k].hit.sql.slice(0, 120) })));
        check(`[C3] M3(a)·${which}失败：三次详情合计错误日志恰 +3`, errs() - before === 3, errs() - before);
      } finally { delete f.hooks.beforeAll; }
    }
    // M3(b)：在册查询失败 → 有效开发（非建单人）can_resume=false，管理员 true，建单人不走在册查询仍 true
    {
      const errs = () => f.logs.filter(l => l.level === 'error' && String(l.args[0]).includes('恢复权限在册判定读取失败')).length;
      const before = errs();
      const rLog = [];   // C4 628 M2：命中记 { sql, args }，每个角色的请求前后各取钩子与错误日志计数
      f.hooks.beforeAll = async (sql, args) => { if (sql.includes('SELECT 1 FROM sys_issue_dev_assignees') && sql.includes('removed_at IS NULL AND dev_status IN')) { rLog.push({ sql, args }); throw new Error('模拟在册查询失败'); } };
      try {
        const step = async u => { const h0 = rLog.length, e0 = errs(); const r = await detail(A, u); return { r, hits: rLog.length - h0, errs: errs() - e0, hit: rLog[h0] }; };
        const sd = await step(VALID_DEV), sa = await step(ADMIN), sc = await step(CREATOR);
        const rd = sd.r, ra = sa.r, rc = sc.r;
        check('[C3] M3(b)·在册查询失败：增量按角色逐个核——有效开发那次请求钩子 +1、错误日志 +1；管理员与建单人（都不走在册查询）钩子 +0、错误日志 +0',
          sd.hits === 1 && sd.errs === 1 && sa.hits === 0 && sa.errs === 0 && sc.hits === 0 && sc.errs === 0, { dev: [sd.hits, sd.errs], admin: [sa.hits, sa.errs], creator: [sc.hits, sc.errs] });
        check('[C3] M3(b)·在册查询失败：有效开发那次命中的是本单（参数 0 = 本单号）+ 本人（参数 1 = 有效开发）的在册查询', !!sd.hit && Number(sd.hit.args[0]) === A && Number(sd.hit.args[1]) === VALID_DEV, sd.hit && sd.hit.args);
        check('[C3] M3(b)·在册查询失败：有效开发详情 200 且 can_resume=false', rd.status === 200 && rd.body.issue.can_resume === false, { s: rd.status, can: rd.body.issue && rd.body.issue.can_resume });
        check('[C3] M3(b)·在册查询失败：管理员 can_resume=true、建单人（不走在册查询）true', ra.status === 200 && ra.body.issue.can_resume === true && rc.status === 200 && rc.body.issue.can_resume === true, { a: ra.status, c: rc.status });
        check('[C3] M3(b)·在册查询失败：来源判定不受影响（hold_auto 仍 true），记了在册判定错误日志', rd.body.issue.hold_auto === true && errs() - before === 1, { auto: rd.body.issue.hold_auto, n: errs() - before });
      } finally { delete f.hooks.beforeAll; }
    }

    // L1：非暂缓单详情不查展示列，三字段 = 列表同单三字段 = (false, null, null)；展示查询失败的降级只对已暂缓单生效
    {
      let calls = 0;
      f.hooks.beforeAll = async (sql) => { if (sql.includes('hold_note_last_id')) { calls++; if (/sys_issues\.type AS type/.test(sql)) throw new Error('模拟展示列查询失败'); } };
      try {
        const lN = await listItem(N);
        const callsAfterList = calls;
        const dN = await detail(N);
        check('[C3] L1·非暂缓单：详情 200，三字段 = (false, null, null)，与列表同单三字段全等', dN.status === 200 && JSON.stringify(tri(dN.body.issue)) === JSON.stringify({ hold_auto: false, hold_note_start_kind: null, hold_note_start_at: null }) && JSON.stringify(tri(lN)) === JSON.stringify(tri(dN.body.issue)), { d: tri(dN.body.issue), l: tri(lN) });
        check('[C3] L1·非暂缓单：详情没有发出展示列查询（钩子计数不变），也没有降级错误日志', calls === callsAfterList, { calls, callsAfterList });
      } finally { delete f.hooks.beforeAll; }
    }

    // L2：SQL 片段选出的「本轮最近一条有效原备注」id，与 index.js 既有 JS 判定（findHoldAnchorId / isHoldNoteOrigin / holdNoteVoidedOriginIds）逐单全等
    {
      const R = await autoHeld(); await setAt(await anchorId(R), A_AT);
      // 上一轮备注（锚点之前）已由 P 覆盖；这里造本轮：a 有效，b 作废，c 有效且被编辑，再加一条带 ref_id 的假 hold_note、一条别人单上的作废记录
      const ra = await addNote(R, '本轮 a'); const rb = await addNote(R, '本轮 b'); const rc = await addNote(R, '本轮 c');
      const ve = await f.api(ADMIN, 'POST', `/sys-issues/${R}/hold-notes/${rb}/void`, { reason: '作废 b' }); assert.equal(ve.status, 200);
      const ed = await f.api(ADMIN, 'POST', `/sys-issues/${R}/hold-notes/${rc}/edit`, { note_date: todayStr, content: '本轮 c（改）' }); assert.equal(ed.status, 200);
      await f.rawRun(`INSERT INTO sys_issue_timeline(issue_id,event_type,summary,action_code,ref_id,operator_id,operator_name) VALUES(?,?,?,?,?,?,?)`, [R, 'note', '带 ref_id 的假备注', 'hold_note', ra, ADMIN, '测试管理员']);
      const W = await autoHeld(); await setAt(await anchorId(W), A_AT); await addNote(W, '唯一一条有效');
      const Z = await manualHeld(); const z1 = await addNote(Z, 'Z 一'); await addNote(Z, 'Z 二');
      const zv = await f.api(ADMIN, 'POST', `/sys-issues/${Z}/hold-notes/${(await f.timeline(Z)).filter(e => e.action_code === 'hold_note' && e.ref_id === null).pop().id}/void`, { reason: '作废最近一条' }); assert.equal(zv.status, 200);
      const ids = [A, M, N, X1, B, P, R, W, Z];
      check('[C3] L2·Z 单作废最近一条后，选中的是更早的 Z 一（id 与 z1 相同）', (await f.rawAll(`SELECT ${OH.HOLD_DISPLAY_COLUMNS_SQL} FROM sys_issues WHERE id = ?`, [Z]))[0].hold_note_last_id === z1);
      let matched = 0, capMatched = 0, setMatched = 0; const detailRows = [];
      for (const id of ids) {
        const tl = await f.timeline(id);
        const anchor = I.findHoldAnchorId(tl);
        const voided = I.holdNoteVoidedOriginIds(tl);
        const held = (await f.issue(id)).status === '已暂缓';
        const cands = held && anchor !== null ? tl.filter(e => I.isHoldNoteOrigin(e) && Number(e.id) > anchor && !voided.has(Number(e.id))).map(e => Number(e.id)) : [];
        const jsId = cands.length ? Math.max(...cands) : null;
        const sqlRow = (await f.rawAll(`SELECT ${OH.HOLD_DISPLAY_COLUMNS_SQL} FROM sys_issues WHERE id = ?`, [id]))[0];
        const sqlId = (sqlRow.hold_note_last_id === null || sqlRow.hold_note_last_id === undefined) ? null : Number(sqlRow.hold_note_last_id);
        // C4 LOW-1（C3 预筛）：生产里「编辑 / 作废能力」的轮次闸门（holdNoteCapabilities → holdNoteModifyVerdict：id > 锚点、未作废、单据在暂缓）
        //   与「备注天数起点」的取值（本轮最近一条有效原备注）要落在同一口径上。这里的作者都是 ADMIN，所以以 ADMIN 为操作人时可编辑 id 集合 = 本轮有效原备注集合，
        //   取最大值即「最近一条有效原备注」；无有效备注（含不在暂缓）时集合为空、两边都得 null。
        //   C4 预筛 628 L1：先逐单比较「排序后的可编辑原备注编号全集」（JS 判定集合 vs holdNoteCapabilities），再单独比较最大编号与 SQL 选出的起点——
        //   只比最大值时，错误放行一条更早的前轮 / 已作废备注、或漏掉一条较早的有效备注，最大值不变也看不出来。
        const capIds = I.holdNoteCapabilities(await f.issue(id), { id: ADMIN, name: '测试管理员', role: 'admin' }, tl).hold_note_editable_ids.map(Number).sort((a, b) => a - b);
        const jsSet = [...cands].sort((a, b) => a - b);
        const capId = capIds.length ? capIds[capIds.length - 1] : null;
        detailRows.push({ id, jsSet, capIds, jsId, sqlId, capId });
        if (jsId === sqlId) matched++;
        if (JSON.stringify(jsSet) === JSON.stringify(capIds)) setMatched++;
        if (jsId === capId && sqlId === capId) capMatched++;
      }
      check('[C3] L2·SQL 片段选出的备注 id 与既有 JS 判定（findHoldAnchorId + isHoldNoteOrigin + holdNoteVoidedOriginIds）逐单全等', matched === ids.length, detailRows);
      check('[C3] L2·逐单：JS 判定的本轮有效原备注编号全集（排序后）与 holdNoteCapabilities(单据, 管理员, 流水).hold_note_editable_ids（排序后）全等',
        setMatched === ids.length, detailRows);
      check('[C3] L2·同一份集合里 ≥ 1 张单有多条有效备注（全集比较不是只比一个元素）、≥ 3 张单集合非空、≥ 3 张单集合为空', detailRows.some(x => x.capIds.length >= 2) && detailRows.filter(x => x.capIds.length > 0).length >= 3 && detailRows.filter(x => x.capIds.length === 0).length >= 3, detailRows);
      check('[C3] L2·单独比较：集合最大编号 = JS 选出的 id = SQL 选出的起点（生产的编辑 / 作废能力判定与备注天数起点同口径）；暂缓且有有效备注的单有 ≥ 3 张、无备注 / 不在暂缓的单两边都为 null',
        capMatched === ids.length && detailRows.filter(x => x.capId !== null).length >= 3 && detailRows.filter(x => x.capId === null).length >= 3, detailRows);
      const rRow = detailRows.find(x => x.id === R);
      check('[C3] L2·复杂单（有效 a、作废 b、被编辑的 c、带 ref_id 的假备注）选中的是 c；对照组里确有非空选中', rRow.sqlId === rc && detailRows.filter(x => x.sqlId !== null).length >= 3, detailRows);
    }

    // 详情取暂缓展示列的查询失败（C6：只降级备注天数）：详情照常 200，kind unavailable / start_at null，「自动」标记仍按来源判定
    //   （自动暂缓单 true、手动暂缓单 false、A≠B 的判断不了单 false）、can_resume 与正常时一致，日志有错误行
    {
      const asAdmin0 = (await detail(A, ADMIN)).body.issue.can_resume, asCreator0 = (await detail(A, CREATOR)).body.issue.can_resume;
      const errBefore = f.logs.filter(l => l.level === 'error' && String(l.args[0]).includes('详情暂缓展示列读取失败')).length;
      f.hooks.beforeAll = async (sql) => { if (/sys_issues\.type AS type/.test(sql) && sql.includes('hold_note_last_id')) throw new Error('模拟暂缓展示列读取失败'); };
      try {
        const dA = await detail(A, ADMIN), dC = await detail(A, CREATOR);
        check('[C3] 展示列读取失败：详情仍 200（管理员与建单人）', dA.status === 200 && dC.status === 200, { a: dA.status, c: dC.status });
        const ia = dA.body.issue;
        check('[C3] 展示列读取失败：自动暂缓单 kind=unavailable、start_at=null，hold_auto 仍为 true（不因取列失败被压成 false）', ia.hold_note_start_kind === 'unavailable' && ia.hold_note_start_at === null && ia.hold_auto === true, tri(ia));
        check('[C3] 展示列读取失败：建单人视角同一张自动暂缓单同样 hold_auto=true、kind=unavailable', dC.body.issue.hold_auto === true && dC.body.issue.hold_note_start_kind === 'unavailable' && dC.body.issue.hold_note_start_at === null, tri(dC.body.issue));
        check('[C3] 展示列读取失败：can_resume 与正常时一致（管理员 true、建单人对自动暂缓单 true）', ia.can_resume === asAdmin0 && dC.body.issue.can_resume === asCreator0 && ia.can_resume === true && dC.body.issue.can_resume === true, { a: ia.can_resume, c: dC.body.issue.can_resume, a0: asAdmin0, c0: asCreator0 });
        const errLines = f.logs.filter(l => l.level === 'error' && String(l.args[0]).includes('详情暂缓展示列读取失败'));
        check('[C3] 展示列读取失败：记了 [系统迭代] 详情暂缓展示列读取失败 错误日志（含原始错误信息）', errLines.length - errBefore === 2 && errLines.every(l => String(l.args[1]).includes('模拟暂缓展示列读取失败')), errLines.map(l => l.args));
        const dM = await detail(M, ADMIN);
        check('[C3] 展示列读取失败：手动暂缓单同样 200、hold_auto false、kind=unavailable、can_resume 仍按权威判定（管理员 true）', dM.status === 200 && dM.body.issue.hold_auto === false && dM.body.issue.hold_note_start_kind === 'unavailable' && dM.body.issue.can_resume === true, tri(dM.body.issue));
        const dX = await detail(X1, ADMIN);
        check('[C3] 展示列读取失败：对照——A≠B 的判断不了单（X1）hold_auto 为 false、kind=unavailable，说明「自动」标记跟来源判定走，不是在降级分支里写死 true', dX.status === 200 && dX.body.issue.hold_auto === false && dX.body.issue.hold_note_start_kind === 'unavailable' && dX.body.issue.hold_note_start_at === null, tri(dX.body.issue));
      } finally { delete f.hooks.beforeAll; }
      const dBack = await detail(A, ADMIN);
      check('[C3] 展示列读取失败：钩子撤掉后恢复正常（hold_auto true）', dBack.status === 200 && dBack.body.issue.hold_auto === true && dBack.body.issue.hold_note_start_kind !== 'unavailable', tri(dBack.body.issue));
    }

    // 辅助列不下发：列表项与详情 issue 的键里都没有
    {
      const l = await listItem(A), d = await detail(A);
      const keys = [...Object.keys(l), ...Object.keys(d.body.issue)];
      check('[C3] 辅助七列不出现在列表项与详情 issue 的键里；三个派生字段两边都在', OH.HOLD_DISPLAY_HELPER_COLUMNS.every(c => !keys.includes(c))
        && ['hold_auto', 'hold_note_start_kind', 'hold_note_start_at'].every(k => k in l && k in d.body.issue), keys.filter(k => k.startsWith('hold_')));
    }

    // 详情 can_resume
    const canResume = async (id, user) => { const r = await detail(id, user); return { status: r.status, can: r.status === 200 ? r.body.issue.can_resume : undefined, auto: r.status === 200 ? r.body.issue.hold_auto : undefined }; };
    const matrix = [
      ['管理员看自动暂缓单', A, ADMIN, true], ['建单人看自动暂缓单', A, CREATOR, true], ['有效在册开发看自动暂缓单', A, VALID_DEV, true],
      ['已移除开发看自动暂缓单', A, REMOVED_DEV, false], ['已免除开发看自动暂缓单', A, EXCUSED_DEV, false],
      ['管理员看手动暂缓单', M, ADMIN, true], ['建单人看手动暂缓单', M, CREATOR, false], ['有效在册开发看手动暂缓单', M, VALID_DEV, false],
      ['管理员看 A≠B 的单（判断不了，管理员仍可）', X1, ADMIN, true], ['建单人看 A≠B 的单', X1, CREATOR, false],
      ['管理员看不在暂缓的单', N, ADMIN, false], ['建单人看不在暂缓的单', N, CREATOR, false],
    ];
    for (const [label, id, user, want] of matrix) {
      const r = await canResume(id, user);
      check(`[C3] can_resume：${label} = ${want}`, r.status === 200 && r.can === want, r);
    }
    const stranger = await canResume(A, STRANGER);
    check('[C3] can_resume：无关用户看不到这张单（详情 403，没有能力位可读）', stranger.status === 403 && stranger.can === undefined, stranger);
    // 详情 hold_auto 与权威函数（resolveResumeHoldSourceInTxn）一致
    for (const [label, id] of [['自动', A], ['手动', M], ['A≠B', X1], ['不在暂缓', N]]) {
      const src = await I.resolveResumeHoldSourceInTxn(await f.issue(id));
      const d = await detail(id);
      check(`[C3] 详情 hold_auto 与 resolveResumeHoldSourceInTxn 一致（${label}）`, d.body.issue.hold_auto === (src.kind === 'auto'), { src: src.kind, auto: d.body.issue.hold_auto });
    }
    // can_resume 不并进 holdNoteCapabilities（它的整对象全等断言不能动）
    check('[C3] can_resume 是详情 issue 的独立字段，holdNoteCapabilities 仍只有两个键', JSON.stringify(Object.keys(I.holdNoteCapabilities({ status: '待验证', created_by: 7 }, { id: 7, role: 'user' }, []))) === '["can_add_hold_note","hold_note_editable_ids"]');
  } finally { await f.stop(); }
  console.log(`[C3] 新增断言 ${pass - c3Start} 条`);
}

(async () => {
  // ── [G] 中心守卫（纯函数）────────────────────────────────
  for (const type of TYPES) {
    for (const before of ['待验证', '待上线']) {
      const r = guardOk({ routeKind: 'OVERDUE_HOLD', action: 'overdue_hold', actionKind: null, issueType: type, before, after: '已暂缓' });
      check(`[G1] OVERDUE_HOLD ${type} ${before}→已暂缓 放行且目标族 D_PRE`, r.ok === true && r.afterFamily === 'D_PRE', r);
    }
  }
  check('[G2] OVERDUE_HOLD bug 处理中→已暂缓 拒绝', guardOk({ routeKind: 'OVERDUE_HOLD', action: 'overdue_hold', actionKind: null, issueType: 'bug', before: '处理中', after: '已暂缓' }).error === 'GATE_INVARIANT');
  check('[G2] OVERDUE_HOLD feature 开发中→已暂缓 拒绝', guardOk({ routeKind: 'OVERDUE_HOLD', action: 'overdue_hold', actionKind: null, issueType: 'feature', before: '开发中', after: '已暂缓' }).error === 'GATE_INVARIANT');
  check('[G2] OVERDUE_HOLD 待验证→已作废 拒绝', guardOk({ routeKind: 'OVERDUE_HOLD', action: 'overdue_hold', actionKind: null, issueType: 'feature', before: '待验证', after: '已作废' }).error === 'GATE_INVARIANT');
  check('[G2] OVERDUE_HOLD 配 action=hold 拒绝', guardOk({ routeKind: 'OVERDUE_HOLD', action: 'hold', actionKind: null, issueType: 'feature', before: '待验证', after: '已暂缓' }).error === 'GATE_INVARIANT');
  check('[G3] ADMIN_TRANSITION 不放行 overdue_hold', guardOk({ routeKind: 'ADMIN_TRANSITION', action: 'overdue_hold', actionKind: null, issueType: 'feature', before: '待验证', after: '已暂缓' }).error === 'GATE_INVARIANT');
  check('[G3] ADMIN_TRANSITION 手动 hold 待验证→已暂缓 仍放行（feature）', guardOk({ routeKind: 'ADMIN_TRANSITION', action: 'hold', actionKind: null, issueType: 'feature', before: '待验证', after: '已暂缓' }).ok === true);
  const roster = { rosterActiveCount: 1, rosterAllComplete: true };
  check('[G4] resume bug 已暂缓→待验证 静态可达（overdue_hold.from 并入）', guardOk({ routeKind: 'ADMIN_TRANSITION', action: 'resume', actionKind: null, issueType: 'bug', before: '已暂缓', after: '待验证', ...roster }).ok === true);
  check('[G4] resume bug 已暂缓→待上线 静态可达', guardOk({ routeKind: 'ADMIN_TRANSITION', action: 'resume', actionKind: null, issueType: 'bug', before: '已暂缓', after: '待上线', ...roster }).ok === true);
  check('[G4] resume bug 已暂缓→待处理 仍拒绝（不在 hold.from ∪ overdue_hold.from）', guardOk({ routeKind: 'ADMIN_TRANSITION', action: 'resume', actionKind: null, issueType: 'bug', before: '已暂缓', after: '待处理', ...roster }).error === 'GATE_INVARIANT');
  {
    // codex 622 LOW：目标钉死「已暂缓」，不只跟转换表走——临时把转换表目标改成同族的待指派，守卫仍须拒绝
    const entry = T.transitionsForType('feature').find(t => t.action === 'overdue_hold');
    const original = entry.to;
    entry.to = '待指派';
    let r;
    try { r = guardOk({ routeKind: 'OVERDUE_HOLD', action: 'overdue_hold', actionKind: null, issueType: 'feature', before: '待验证', after: '待指派' }); }
    finally { entry.to = original; }
    check('[G5] 转换表目标被误改成待指派时 OVERDUE_HOLD 仍拒绝', r.error === 'GATE_INVARIANT', r);
  }
  check('[G4] resume 仍不得直达已上线', guardOk({ routeKind: 'ADMIN_TRANSITION', action: 'resume', actionKind: null, issueType: 'feature', before: '已暂缓', after: '已上线', ...roster }).error === 'GATE_INVARIANT');

  // ── [M] 转换表与 meta ────────────────────────────────
  for (const type of TYPES) {
    const o = T.transitionsForType(type).filter(t => t.action === 'overdue_hold');
    check(`[M1] ${type} overdue_hold 恰一条：待验证/待上线→已暂缓、system、actionCode=hold、无必填载荷`,
      o.length === 1 && JSON.stringify(o[0].from) === JSON.stringify(['待验证', '待上线']) && o[0].to === '已暂缓'
      && o[0].roleGuard === 'system' && o[0].actionCode === 'hold' && o[0].timelineEvent === 'status_change' && o[0].requiredPayload.length === 0, o);
    const resume = T.transitionsForType(type).filter(t => t.action === 'resume');
    check(`[M2] ${type} resume 改为 hold_source、理由仍必填`, resume.length === 1 && resume[0].roleGuard === 'hold_source' && JSON.stringify(resume[0].requiredPayload) === '["reason"]');
  }
  // [#252 R1c·方案 §5.1] 手动 hold.from 末尾各补「线上异常」（暂缓走现有 hold）；期望值同步为含线上异常的精确数组，仍是全等比较。
  // #303 D5 只给 bug 增加待验证，保留精确的状态集合和顺序。待上线仍只允许自动暂缓。
  check('[M3] bug 手动 hold.from 恰为处理中、待验证、线上异常', JSON.stringify(T.transitionsForType('bug').find(t => t.action === 'hold').from) === '["处理中","待验证","线上异常"]');
  check('[M3] 变更流手动 hold.from = 原四态 + 线上异常', JSON.stringify(T.transitionsForType('feature').find(t => t.action === 'hold').from) === JSON.stringify(['待指派', '开发中', '待验证', '待上线', '线上异常']));
  check('[M4] KNOWN_ROLE_GUARDS 含 system、hold_source', T.KNOWN_ROLE_GUARDS.has('system') && T.KNOWN_ROLE_GUARDS.has('hold_source'));
  const meta = T.buildMeta();
  check('[M5] buildMeta 四流都不下发 overdue_hold，resume 照常下发',
    TYPES.every(t => !meta.typeFlows[t].some(f => f.action === 'overdue_hold') && meta.typeFlows[t].some(f => f.action === 'resume')));

  // C4（第 17 条「成员合法状态白名单」）：白名单取值在第一个夹具启动之前就钉住。index.js 加载期的漂移自检会在白名单被加入 excused 时让模块构造直接 throw，
  //   夹具起不来、脚本以崩溃收场；这里先于它给出一条定位到白名单本身的断言，红灯落在断言上而不是落在夹具启动的异常上。
  check("[M0] 有效在册状态白名单恰为 pending / code_submitted / no_code（不含 excused，不含任何别的取值）",
    JSON.stringify(OH.VALID_ROSTER_DEV_STATUSES) === '["pending","code_submitted","no_code"]' && !OH.VALID_ROSTER_DEV_STATUSES.includes('excused'), OH.VALID_ROSTER_DEV_STATUSES);
  const f = await startFixture();
  const I = f.mod._internals;
  const yes = async () => true;
  const sysChanges = async id => (await f.timeline(id)).filter(e => e.event_type === 'status_change');
  try {
    const metaHttp = await f.api(STRANGER, 'GET', '/sys-issues/meta');
    check('[M6] GET /sys-issues/meta 不含 overdue_hold', metaHttp.status === 200 && TYPES.every(t => !metaHttp.body.typeFlows[t].some(x => x.action === 'overdue_hold')));

    // 主更新 / 本单状态流水的精确匹配（codex 623 M-5：按绑定位置认，不靠 args.includes）。overdue_hold 没有额外
    //   SET / WHERE 参数，主更新参数恒为 [目标, 单号, 来源状态]。
    const isMainUpdateOf = (id, from) => (sql, args) => /^UPDATE sys_issues SET status = \?/.test(sql)
      && args.length === 3 && args[0] === '已暂缓' && args[1] === id && args[2] === from;
    const isStatusTimelineOf = id => (sql, args) => /^\s*INSERT INTO sys_issue_timeline\s*\(issue_id, event_type, from_status/.test(sql) && args[0] === id;
    const snap = async id => JSON.stringify({ row: await f.issue(id), tl: await f.timeline(id) });

    // ── [E1] 四类 × 两状态自动暂缓：流水逐列、恰好新增一条、原因文案、副作用 ────────────────────────────────
    for (const type of TYPES) {
      for (const status of ['待验证', '待上线']) {
        const id = await f.seedIssue(type, status);
        await f.rawRun("UPDATE sys_issues SET blocked=1, blocked_reason='夹具受阻', blocked_at='2030-01-01 00:00:00', creator_notify_status='sent', creator_notified_at='2030-01-02 03:04:05', creator_notify_message_key='mk-夹具', creator_notify_error='err-夹具', creator_read_at='2030-01-03 00:00:00', creator_notify_sent_by=1 WHERE id=?", [id]);
        const tlBefore = await f.timeline(id);
        const r = await I.overdueHoldOne(id, status, yes);
        const row = await f.issue(id);
        const tlAfter = await f.timeline(id);
        const last = tlAfter.slice(-1)[0];
        check(`[E1] ${type} ${status} 自动暂缓已提交`, r.ok === true && r.toStatus === '已暂缓' && row.status === '已暂缓', r);
        check(`[E1] ${type} ${status} 流水恰好新增一条，旧流水原样`, tlAfter.length === tlBefore.length + 1 && JSON.stringify(tlAfter.slice(0, -1)) === JSON.stringify(tlBefore));
        check(`[E1] ${type} ${status} 流水：status_change / hold / 真实来源 / 系统 / 引擎原因`,
          last.event_type === 'status_change' && last.action_code === 'hold' && last.from_status === status && last.to_status === '已暂缓'
          && last.operator_id === SYSTEM_ACTOR.id && last.operator_name === '系统' && last.summary === `${status}超过 7 天，系统自动暂缓`, last);
        check(`[E1] ${type} ${status} 清受阻字段`, row.blocked === 0 && row.blocked_reason === null && row.blocked_at === null, row);
        const notify = [row.creator_notify_status, row.creator_notified_at, row.creator_notify_message_key, row.creator_notify_error, row.creator_read_at, row.creator_notify_sent_by];
        if (type === 'bug') check(`[E1] bug ${status} 建单人侧通知列组六列逐列重置`, JSON.stringify(notify) === JSON.stringify(['not_sent', null, null, null, null, null]), notify);
        else check(`[E1] ${type} ${status} 建单人侧通知列组六列逐列保留（bug-only，同手动暂缓）`, JSON.stringify(notify) === JSON.stringify(['sent', '2030-01-02 03:04:05', 'mk-夹具', 'err-夹具', '2030-01-03 00:00:00', 1]), notify);
      }
    }

    // ── [E2] 只能后台触发：凭据与系统 ID 缺一不可 ────────────────────────────────
    {
      const id = await f.seedIssue('feature', '待验证');
      const before = await snap(id);
      const tries = [
        ['系统 ID 无凭据', () => I.sysIssueTransition(id, 'overdue_hold', '待验证', SYSTEM_ACTOR, {}, { recheckInTxn: yes })],
        ['系统 ID 配仿造的同名 Symbol', () => I.sysIssueTransition(id, 'overdue_hold', '待验证', SYSTEM_ACTOR, {}, { systemCall: Symbol('sys-overdue-hold-call'), recheckInTxn: yes })],
        ['管理员无凭据', () => I.sysIssueTransition(id, 'overdue_hold', '待验证', { id: ADMIN, name: '测试管理员', role: 'admin' }, {}, { recheckInTxn: yes })],
        ['管理员经 payload 递凭据样字段', () => I.sysIssueTransition(id, 'overdue_hold', '待验证', { id: ADMIN, name: '测试管理员', role: 'admin' }, { systemCall: 'sys-overdue-hold-call' }, {})],
      ];
      for (const [label, fn] of tries) {
        const e = await fn().then(() => null, err => err);
        check(`[E2] ${label} → 403`, e && e.httpStatus === 403 && e.code === 'NOT_AUTHORIZED_FOR_TRANSITION', e && { code: e.code, status: e.httpStatus });
      }
      check('[E2] 被拒后单据与流水完整快照不变', (await snap(id)) === before);
      // C4 MED-2（预筛）：「真凭据配非系统操作人」在行为层构造——凭据虽是模块私有 Symbol，但引擎对复核回调是 opts.recheckInTxn(row) 的方法调用，
      //   回调里 this === opts，this.systemCall 就是真凭据（测试经复核回调取得，没有改任何实现）。回调返回 false 走业务放弃，所以取凭据这一次不写库。
      {
        const idCap = await f.seedIssue('feature', '待验证');
        const beforeCap = await snap(idCap);
        let cap = null, capThisIsOpts = false;
        const rCap = await I.overdueHoldOne(idCap, '待验证', function (row) { cap = this && this.systemCall; capThisIsOpts = !!this && typeof this.recheckInTxn === 'function'; return false; });
        check('[E2] 取真凭据：经复核回调的 this 取得，是 symbol 且描述正是模块私有那个（前提）', typeof cap === 'symbol' && cap.description === 'sys-overdue-hold-call' && capThisIsOpts, { t: typeof cap, d: cap && cap.description, capThisIsOpts });
        check('[E2] 取真凭据那一次回调返回 false → 业务放弃，单据与流水完整快照不变', rCap && rCap.ok === false && rCap.abandoned === true && rCap.reason === 'reclassified' && (await snap(idCap)) === beforeCap, rCap);
        const idReal = await f.seedIssue('feature', '待验证');
        const beforeReal = await snap(idReal);
        let recheckCalled = 0;
        const eReal = await I.sysIssueTransition(idReal, 'overdue_hold', '待验证', { id: ADMIN, name: '测试管理员', role: 'admin' }, {}, { systemCall: cap, recheckInTxn: () => { recheckCalled++; return true; } }).then(() => null, err => err);
        check('[E2] 真凭据配管理员（非系统 ID）→ 403：凭据之外还要核操作人是系统 ID', eReal && eReal.httpStatus === 403 && eReal.code === 'NOT_AUTHORIZED_FOR_TRANSITION', eReal && { code: eReal.code, status: eReal.httpStatus });
        check('[E2] 真凭据配管理员被拒：复核回调未被调用，单据整行与流水完整快照不变', recheckCalled === 0 && (await snap(idReal)) === beforeReal && (await f.issue(idReal)).status === '待验证');
        const idReal2 = await f.seedIssue('feature', '待验证');
        const beforeReal2 = await snap(idReal2);
        const eReal2 = await I.sysIssueTransition(idReal2, 'overdue_hold', '待验证', { id: 5, name: '普通用户', role: 'user' }, {}, { systemCall: cap, recheckInTxn: () => true }).then(() => null, err => err);
        check('[E2] 真凭据配普通用户 → 403，单据与流水不变', eReal2 && eReal2.httpStatus === 403 && (await snap(idReal2)) === beforeReal2, eReal2 && { code: eReal2.code, status: eReal2.httpStatus });
        const okReal = await I.sysIssueTransition(idReal2, 'overdue_hold', '待验证', SYSTEM_ACTOR, {}, { systemCall: cap, recheckInTxn: () => true });
        check('[E2] 对照：同一张真凭据配系统 ID 能暂缓（证明上面的 403 是操作人核对挡的，不是凭据取错了）', okReal && okReal.ok === true && (await f.issue(idReal2)).status === '已暂缓', okReal);
      }
      // C4 LOW-3（预筛，变异 1 的行为层探针）：引擎 [3] 按转换常量 roleGuard==='system' 的第二层——入口层只管 action==='overdue_hold'，
      //   所以第二层只有在「别的动作的转换条目被标成 system」时才可达。进程内临时把 feature 的 hold 条目 roleGuard 改成 'system'，
      //   管理员经 HTTP 手动暂缓必须 403、单据与流水不变；finally 还原并断言已还原，还原后同一管理员手动暂缓照常成功。
      {
        const holdEntry = T.transitionsForType('feature').find(t => t.action === 'hold');
        const origGuard = holdEntry && holdEntry.roleGuard;
        check('[E2] 探针前提：feature 有 hold 条目且原 roleGuard 不是 system', !!holdEntry && origGuard !== 'system', origGuard);
        const idG = await f.seedIssue('feature', '待验证');
        const idG2 = await f.seedIssue('feature', '待验证');
        const beforeG = await snap(idG);
        let rG;
        holdEntry.roleGuard = 'system';
        try { rG = await f.api(ADMIN, 'POST', `/sys-issues/${idG}/hold`, { reason: '探针：roleGuard 临时改成 system' }); }
        finally { holdEntry.roleGuard = origGuard; }
        check('[E2] 探针已还原：hold 条目 roleGuard 回到原值', T.transitionsForType('feature').find(t => t.action === 'hold').roleGuard === origGuard, T.transitionsForType('feature').find(t => t.action === 'hold').roleGuard);
        check('[E2] 转换条目 roleGuard=system 时管理员手动暂缓 → 403（[3] 第二层：非「overdue_hold ∧ 系统调用」一律不放行），单据与流水不变',
          rG.status === 403 && rG.body.code === 'NOT_AUTHORIZED_FOR_TRANSITION' && (await snap(idG)) === beforeG && (await f.issue(idG)).status === '待验证', rG);
        const rG2 = await f.api(ADMIN, 'POST', `/sys-issues/${idG2}/hold`, { reason: '探针后对照：还原后手动暂缓' });
        check('[E2] 还原后同一管理员手动暂缓照常成功（对照：上面的 403 来自 roleGuard，不是请求本身有问题）', rG2.status === 200 && (await f.issue(idG2)).status === '已暂缓', rG2);
      }
      // codex 623 M-1：凭据是模块私有 Symbol，测试不 import 它，但可经复核回调的 this 取得（见上）；下面再静态核对凭据的全部出口（纵深）：
      //   凭据只出现在声明、判定函数、overdueHoldOne 三处，overdueHoldOne 只以 SYSTEM_ACTOR 调引擎；引擎判定同时要求操作人
      //   是系统 ID（行为层见上；静态锚定保留）。HTTP 侧：端点工厂只注册字面量动作，且不含 overdue_hold / resume。
      const src = require('fs').readFileSync(require('path').join(__dirname, '../routes/sys-iteration/index.js'), 'utf8').replace(/\r\n/g, '\n');
      const code = src.split('\n').filter(l => !/^\s*\/\//.test(l)).join('\n');
      const credUses = code.match(/(?<![\w'"])OVERDUE_HOLD_CALL(?![\w'"])/g) || [];   // 整词，排除错误码字符串 'OVERDUE_HOLD_CALL_INVALID'
      check('[E2] 凭据 OVERDUE_HOLD_CALL 在代码里恰好出现 3 处（声明、判定、overdueHoldOne）', credUses.length === 3, credUses.length);
      check('[E2] overdueHoldOne 只以 SYSTEM_ACTOR 调引擎', /async function overdueHoldOne\(id, expectedFromStatus, recheckInTxn\) \{\n\s*return sysIssueTransition\(id, 'overdue_hold', expectedFromStatus, SYSTEM_ACTOR, \{\},\n\s*\{ systemCall: OVERDUE_HOLD_CALL, recheckInTxn \}\);/.test(code));
      check('[E2] 引擎判定同时要求凭据与系统 ID', /opts\.systemCall === OVERDUE_HOLD_CALL\s*\n\s*&& !!actor && Number\(actor\.id\) === SYSTEM_ACTOR\.id/.test(code));
      // C4：引擎里 system 判定有两层——入口层（开事务前 403）与 [3] 按转换常量 roleGuard='system' 再判一次。入口层先拦住所有 overdue_hold 的非系统调用，
      //   所以对 overdue_hold 本身，第二层单点失守看不出差别；但第二层是按转换条目的 roleGuard 判，只要某个转换条目被标成 system 专用（上面的探针临时把 hold 条目标成
      //   system），第二层失守就会让管理员的 HTTP 请求返回 200——那条行为探针（[E2] 转换条目 roleGuard=system 时管理员手动暂缓 → 403）就是它的行为层断言，
      //   这里的源码锚定再钉住入口层两行与第二层一行必须都在、写法逐字（C4 628 M5：此前把第二层单点变异称作「等价变异」的说法不准确，已更正）。
      check("[E2] 引擎 system 判定两层都在：入口层（overdueSystemCall 判定 + 非系统调用开事务前 403）与 [3] roleGuard==='system' 第二层（非「overdue_hold ∧ 系统调用」一律不放行）",
        /const overdueSystemCall = action === 'overdue_hold' && isOverdueHoldSystemCall\(opts, actor\);/.test(code)
        && /if \(!overdueSystemCall\) throw new SysTransitionError\(403, 'NOT_AUTHORIZED_FOR_TRANSITION', '无权执行此状态流转'\);/.test(code)
        && /if \(transition\.roleGuard === 'system' && !\(action === 'overdue_hold' && overdueSystemCall\)\) permitted = false;/.test(code));
      const factoryActions = [...code.matchAll(/makeTransitionEndpoint\('([a-z_]+)'/g)].map(m => m[1]);
      check('[E2] 端点工厂注册的动作里没有 overdue_hold、resume', factoryActions.length > 0 && !factoryActions.includes('overdue_hold') && !factoryActions.includes('resume'), factoryActions);
      check('[E2] 没有含 overdue 的路由路径', !/router\.(get|post|put|patch|delete)\(\s*'[^']*overdue/i.test(code));
      for (const path of ['/overdue-hold', '/overdue_hold']) {
        const r = await f.api(ADMIN, 'POST', `/sys-issues/${id}${path}`, { reason: 'x' });
        check(`[E2] 管理员 POST ${path} 无路由`, r.status === 404, r);
      }
      // #303 D5：待验证新增管理员手动暂缓，原来的 400 改为同单同参数的在册开发拒绝、管理员成功对照。
      const bug = await f.seedIssue('bug', '待验证');
      const holdBug = uid => f.api(uid, 'POST', `/sys-issues/${bug}/hold`, { reason: '等待验收环境' });
      const beforeBug = await snap(bug), historyBug = await f.timeline(bug);
      const rejected = await holdBug(VALID_DEV);
      check('[E2] 待验证 bug 在册开发手动暂缓被拒 403，主表和时间线不变', rejected.status === 403
        && rejected.body.code === 'NOT_AUTHORIZED_FOR_HOLD' && rejected.body.error === '待验收的单仅管理员可暂缓'
        && (await snap(bug)) === beforeBug, rejected);
      const r = await holdBug(ADMIN);
      check('[E2] 待验证 bug 管理员手动暂缓成功，响应与主表均为已暂缓', r.status === 200 && r.body.id === bug
        && r.body.action === 'hold' && r.body.status === '已暂缓' && (await f.issue(bug)).status === '已暂缓', r);
      const heldBug = await f.timeline(bug), lastBug = heldBug.at(-1);
      check('[E2] 待验证 bug 手动暂缓只追加一条 hold，来源、操作人和原因准确',
        JSON.stringify(heldBug.slice(0, -1)) === JSON.stringify(historyBug)
        && lastBug.event_type === 'status_change' && lastBug.action_code === 'hold'
        && lastBug.from_status === '待验证' && lastBug.to_status === '已暂缓'
        && lastBug.operator_id === ADMIN && lastBug.operator_name === '测试管理员' && lastBug.summary === '等待验收环境', lastBug);
      const miss = await I.overdueHoldOne(id, '', yes).then(() => null, e => e);
      check('[E2] 系统调用缺期望来源状态 → 500 fail-closed', miss && miss.httpStatus === 500 && miss.code === 'OVERDUE_HOLD_CALL_INVALID');
      // C6（简化 o）：入口只查期望来源状态；锁内复核回调缺失 / 不是函数时，引擎调用它那一步自然抛错，事务按普通失败回滚——
      //   仍然失败、不算业务放弃、不写库（单据与流水完整快照不变）、锁已释放（同一张单随后能正常自动暂缓）。
      for (const [label, cb] of [['缺失（undefined）', undefined], ['是字符串', 'yes'], ['是 null', null]]) {
        const idMiss = await f.seedIssue('feature', '待验证');
        const beforeMiss = await snap(idMiss);
        // C6 631 L1：缺失（undefined）这一例额外记事务语句——失败发生在开事务之后，所以本次调用恰执行一次 BEGIN IMMEDIATE、随后恰执行一次 ROLLBACK（不在开事务前抛错）
        const txSeq = [];
        if (cb === undefined) f.hooks.beforeRun = sql => { if (/^\s*BEGIN IMMEDIATE/i.test(sql)) txSeq.push('BEGIN'); else if (/^\s*ROLLBACK\b/i.test(sql)) txSeq.push('ROLLBACK'); };
        const eMiss = await I.overdueHoldOne(idMiss, '待验证', cb).then(() => null, e => e);
        if (cb === undefined) {
          delete f.hooks.beforeRun;
          check('[E2] 复核回调缺失（undefined）：失败发生在开事务之后——本次调用恰执行一次 BEGIN IMMEDIATE，随后恰执行一次 ROLLBACK，且顺序是先 BEGIN 后 ROLLBACK', JSON.stringify(txSeq) === '["BEGIN","ROLLBACK"]', txSeq);
        }
        check(`[E2] 复核回调${label} → 普通失败（抛错、不是业务放弃、不带停扫标记），单据与流水完整快照不变，状态仍是待验证`,
          eMiss instanceof Error && eMiss.abandoned !== true && !eMiss.expirySweepFatal && (await snap(idMiss)) === beforeMiss && (await f.issue(idMiss)).status === '待验证', eMiss && { name: eMiss.name, message: eMiss.message });
        const okMiss = await I.overdueHoldOne(idMiss, '待验证', yes);
        check(`[E2] 复核回调${label}失败之后：事务已回滚、锁已释放——同一张单随后正常自动暂缓`, okMiss && okMiss.ok === true && (await f.issue(idMiss)).status === '已暂缓', okMiss);
      }
    }

    // ── [E3] 业务放弃五种 + 失败分辨（每种都比对放弃前后完整快照）────────────────────────────────
    {
      const r1 = await I.overdueHoldOne(999999, '待验证', yes);
      check('[E3] 放弃 1：查无此单', r1.ok === false && r1.abandoned === true && r1.reason === 'not_found', r1);
      const a = await f.seedIssue('feature', '待上线');
      const sa = await snap(a);
      const r2 = await I.overdueHoldOne(a, '待验证', yes);
      check('[E3] 放弃 2：状态已被推进，完整快照不变', r2.abandoned === true && r2.reason === 'status_changed' && (await snap(a)) === sa, r2);
      const b = await f.seedIssue('bug', '处理中');
      const sb = await snap(b);
      const r3 = await I.overdueHoldOne(b, '处理中', yes);
      check('[E3] 放弃 3：当前状态没有 overdue_hold 转换，完整快照不变', r3.abandoned === true && r3.reason === 'no_transition' && (await snap(b)) === sb, r3);
      const c = await f.seedIssue('improvement', '待验证');
      const sc = await snap(c);
      const r4 = await I.overdueHoldOne(c, '待验证', async () => false);
      check('[E3] 放弃 4：锁内复核返回 false，完整快照不变', r4.ok === false && r4.abandoned === true && r4.reason === 'reclassified' && (await snap(c)) === sc, r4);
      // codex 622 M-2：复核回调是布尔契约，非布尔返回值按普通失败（500 契约错误），不计成放弃
      for (const [label, val] of [['字符串 yes', 'yes'], ['undefined', undefined], ['对象', { decision: 'hold' }], ['数字 1', 1]]) {
        const e = await I.overdueHoldOne(c, '待验证', async () => val).then(r => ({ notThrown: r }), err => err);
        check(`[E3] 复核回调返回${label} → 500 OVERDUE_HOLD_RECHECK_CONTRACT（不算放弃）`, e && e.httpStatus === 500 && e.code === 'OVERDUE_HOLD_RECHECK_CONTRACT' && !e.expirySweepFatal, e);
      }
      check('[E3] 契约错误后完整快照不变', (await snap(c)) === sc);
      let seen = null;
      await I.overdueHoldOne(c, '待验证', async row => { seen = row; return false; });
      check('[E3] 复核回调拿到锁内读到的单据行', seen && seen.id === c && seen.status === '待验证');
      const d = await f.seedIssue('feature', '待验证');
      const sd = await snap(d);
      const isMain = isMainUpdateOf(d, '待验证');
      for (const [label, fake, expect] of [['changes=0', { changes: 0 }, 'abandon'], ['changes=2', { changes: 2 }, 'fail'], ['结果缺失', null, 'fail']]) {
        let hits = 0;
        f.hooks.fakeRun = (sql, args) => { if (isMain(sql, args)) { hits++; return fake; } return undefined; };
        const res = await I.overdueHoldOne(d, '待验证', yes).then(r => r, e => e);
        delete f.hooks.fakeRun;
        if (expect === 'abandon') check(`[E3] 放弃 5：主更新 ${label} → 放弃，钩子恰好命中一次`, res && res.abandoned === true && res.reason === 'update_noop' && hits === 1, { res, hits });
        else check(`[E3] 主更新 ${label} → 409 失败（不算放弃），钩子恰好命中一次`, res instanceof Error && res.httpStatus === 409 && res.code === 'CONCURRENT_STATE_CHANGE' && !res.expirySweepFatal && hits === 1, { hits });
        check(`[E3] 主更新 ${label} 之后完整快照不变`, (await snap(d)) === sd);
      }
      const e8 = await I.overdueHoldOne(d, '待验证', async () => { throw new Error('复核读失败'); }).then(() => null, e => e);
      check('[E3] 复核回调抛错算失败、原样抛出、完整快照不变', e8 && e8.message === '复核读失败' && !e8.expirySweepFatal && (await snap(d)) === sd);
      const ok = await I.overdueHoldOne(d, '待验证', yes);
      check('[E3] 失败后互斥已释放，下一次照常提交', ok.ok === true && (await f.issue(d)).status === '已暂缓');
    }

    // ── [E3b] 方案第十二节第 5 项「来源状态不对」（C4）：真凭据、系统身份、经引擎，对 status 不在 overdue_hold.from 的单 ──
    //   现有 [G2] 只在中心守卫（纯函数）一层，[E3] 放弃 3 只有一张 bug 处理中；这里是引擎层、覆盖四类单的非来源状态（开发中 / 待指派 / 处理中 / 待处理），
    //   两种期望来源写法（等于当前状态 → no_transition；写成待验证而实际不是 → status_changed），都要求：放弃（不是写入）、
    //   单据整行（含受阻、通知列组六列、assigned 等全部列）逐列不变、流水逐行不变（没有 hold 流水）、在册行不变、锁内复核回调一次都没被调用。
    {
      const NOTIFY_COLS = ['creator_notify_status', 'creator_notified_at', 'creator_notify_message_key', 'creator_notify_error', 'creator_read_at', 'creator_notify_sent_by'];
      const rosterRows = id => f.rawAll('SELECT * FROM sys_issue_dev_assignees WHERE issue_id = ? ORDER BY id', [id]);
      for (const [type, status] of [['feature', '开发中'], ['feature', '待指派'], ['improvement', '开发中'], ['improvement', '待指派'], ['bug', '处理中'], ['bug', '待处理'], ['config', '处理中'], ['config', '待处理']]) {
        const id = await f.seedIssue(type, status);
        await f.rawRun("UPDATE sys_issues SET blocked=1, blocked_reason='夹具受阻', blocked_at='2030-01-01 00:00:00', creator_notify_status='sent', creator_notified_at='2030-01-02 03:04:05', creator_notify_message_key='mk-夹具', creator_notify_error='err-夹具', creator_read_at='2030-01-03 00:00:00', creator_notify_sent_by=1 WHERE id=?", [id]);
        for (const [how, expectFrom, reason] of [[`期望来源 = 当前状态「${status}」`, status, 'no_transition'], ['期望来源 = 待验证（与当前状态不符）', '待验证', 'status_changed']]) {
          const rowBefore = await f.issue(id), tlBefore = await f.timeline(id), rosBefore = await rosterRows(id);
          let rechecks = 0;
          const r = await I.overdueHoldOne(id, expectFrom, async () => { rechecks++; return true; }).then(v => v, e => ({ threw: e }));
          const rowAfter = await f.issue(id), tlAfter = await f.timeline(id);
          check(`[E3b] ${type} ${status}，${how} → 放弃（${reason}），不抛错、不写入`, r && r.ok === false && r.abandoned === true && r.reason === reason, r);
          check(`[E3b] ${type} ${status}，${how}：单据整行逐列不变（含受阻与通知列组六列），状态仍是「${status}」`,
            JSON.stringify(rowAfter) === JSON.stringify(rowBefore) && rowAfter.status === status && rowAfter.blocked === 1 && NOTIFY_COLS.every(c => rowAfter[c] === rowBefore[c]) && rowBefore.creator_notify_status === 'sent', { rowBefore, rowAfter });
          check(`[E3b] ${type} ${status}，${how}：流水逐行不变（没有 hold 流水）、在册行不变、锁内复核回调未被调用`,
            JSON.stringify(tlAfter) === JSON.stringify(tlBefore) && tlAfter.every(e => e.action_code !== 'hold') && JSON.stringify(await rosterRows(id)) === JSON.stringify(rosBefore) && rechecks === 0, { rechecks });
        }
      }
      const live = await f.seedIssue('feature', '待验证');
      const okLive = await I.overdueHoldOne(live, '待验证', yes);
      check('[E3b] 放弃之后互斥已释放，合法来源的单照常暂缓', okLive.ok === true && (await f.issue(live)).status === '已暂缓');
    }

    // ── [E4] 回滚：写入后失败要真撤销 / 回滚未确认 / 非系统调用收尾不变 ────────────────────────────────
    {
      // codex 623 H-1：主更新真实执行之后，写流水时失败 → 引擎回滚必须撤销已写入的主表（人工清理之前比对快照）
      const w = await f.seedIssue('bug', '待验证');
      await f.rawRun("UPDATE sys_issues SET blocked=1, blocked_reason='夹具受阻', creator_notify_status='sent' WHERE id=?", [w]);
      const sw = await snap(w);
      let mainHits = 0, tlHits = 0;
      const isMainW = isMainUpdateOf(w, '待验证'), isTlW = isStatusTimelineOf(w);
      f.hooks.beforeRun = (sql, args) => {
        if (isMainW(sql, args)) mainHits++;
        if (isTlW(sql, args)) { tlHits++; throw new Error('写流水失败(夹具)'); }
      };
      const ew = await I.overdueHoldOne(w, '待验证', yes).then(() => null, e => e);
      delete f.hooks.beforeRun;
      check('[E4] 主更新已执行、写流水失败 → 普通失败，无 fatal', ew && ew.message === '写流水失败(夹具)' && !ew.expirySweepFatal && mainHits === 1 && tlHits === 1, { mainHits, tlHits });
      check('[E4] 写入后失败：主表（含受阻、通知列）与流水完整快照回到写入前（引擎回滚生效，未经人工清理）', (await snap(w)) === sw);
      const okW = await I.overdueHoldOne(w, '待验证', yes);
      check('[E4] 写入后失败之后互斥已释放，下一次照常提交', okW.ok === true && (await f.issue(w)).status === '已暂缓');

      // 回滚未确认：钩子让 ROLLBACK 抛错且不真执行，事务仍开着；断言后由测试人工 ROLLBACK 恢复连接。
      //   这几例的失败都发生在任何写入之前（主更新前抛错 / 复核回调），人工 ROLLBACK 不掩盖写入。
      const id = await f.seedIssue('feature', '待验证');
      const sid = await snap(id);
      let rollbackHits = 0;
      const failNextRollback = extra => (sql, args) => {
        if (extra) extra(sql, args);
        if (sql === 'ROLLBACK') { rollbackHits++; throw new Error('rollback not confirmed'); }
      };
      const isMainId = isMainUpdateOf(id, '待验证');
      const throwOnMain = (sql, args) => { if (isMainId(sql, args)) throw new Error('写入失败(夹具)'); };
      f.hooks.beforeRun = throwOnMain;
      const e1 = await I.overdueHoldOne(id, '待验证', yes).then(() => null, e => e);
      delete f.hooks.beforeRun;
      check('[E4] 写入失败、回滚确认 → 普通失败（无 fatal 标记）', e1 && e1.message === '写入失败(夹具)' && !e1.expirySweepFatal && (await snap(id)) === sid);
      rollbackHits = 0;
      f.hooks.beforeRun = failNextRollback(throwOnMain);
      const e2 = await I.overdueHoldOne(id, '待验证', yes).then(() => null, e => e);
      delete f.hooks.beforeRun;
      check('[E4] 回滚未确认 → 新错误带 expirySweepFatal、cause 指向原失败、ROLLBACK 恰好尝试一次，并记错误日志', e2 && e2.expirySweepFatal === true
        && e2.cause && e2.cause.message === '写入失败(夹具)' && e2.rollbackError && e2.rollbackError.message === 'rollback not confirmed' && rollbackHits === 1
        && f.logs.some(l => l.level === 'error' && String(l.args[0]).includes('回滚未确认')), { rollbackHits });
      await f.rawRun('ROLLBACK');
      // codex 622 M-3：原失败值不可写（字符串 / 冻结对象）时 fatal 标记也不能丢
      for (const [label, thrown] of [['字符串', '复核失败字符串'], ['冻结错误对象', Object.freeze(new Error('冻结的失败'))]]) {
        rollbackHits = 0;
        f.hooks.beforeRun = failNextRollback();
        const ef = await I.overdueHoldOne(id, '待验证', async () => { throw thrown; }).then(() => null, e => e);
        delete f.hooks.beforeRun;
        check(`[E4] 原失败是${label}、回滚未确认 → 仍得到带 expirySweepFatal 的错误，cause 为原值，ROLLBACK 恰好尝试一次`, ef instanceof Error && ef.expirySweepFatal === true && ef.cause === thrown && rollbackHits === 1, { rollbackHits });
        await f.rawRun('ROLLBACK');
      }
      rollbackHits = 0;
      f.hooks.beforeRun = failNextRollback();
      const e3 = await I.overdueHoldOne(id, '待验证', async () => false).then(() => null, e => e);
      delete f.hooks.beforeRun;
      check('[E4] 放弃后回滚未确认 → 也报 fatal（不当作干净放弃）', e3 && e3.expirySweepFatal === true && /放弃后回滚未确认/.test(e3.message) && rollbackHits === 1, { rollbackHits });
      await f.rawRun('ROLLBACK');
      // codex 624 M-1：ROLLBACK 以假值（null）拒绝时也必须判为回滚未确认——放弃路径不得按正常放弃返回
      rollbackHits = 0;
      f.hooks.beforeRun = sql => { if (sql === 'ROLLBACK') { rollbackHits++; throw null; } };   // eslint-disable-line no-throw-literal
      const eNull = await I.overdueHoldOne(id, '待验证', async () => false).then(r => ({ resolved: r }), e => e);
      delete f.hooks.beforeRun;
      check('[E4] 放弃后 ROLLBACK 以 null 拒绝 → fatal（不返回放弃结果），rollbackError 为 null', eNull instanceof Error && eNull.expirySweepFatal === true
        && eNull.rollbackError === null && eNull.cause && eNull.cause.reason === 'reclassified' && rollbackHits === 1, eNull);
      await f.rawRun('ROLLBACK');
      // codex 624 M-1：原失败值无法转成字符串（无原型对象）且回滚失败 → 仍拿到 fatal，cause 为原值
      const unprintable = Object.create(null);
      rollbackHits = 0;
      f.hooks.beforeRun = failNextRollback();
      const eUp = await I.overdueHoldOne(id, '待验证', async () => { throw unprintable; }).then(() => null, e => e);
      delete f.hooks.beforeRun;
      check('[E4] 原失败是无法转字符串的对象、回滚未确认 → 仍得到 fatal，cause 为原值', eUp instanceof Error && eUp.expirySweepFatal === true && eUp.cause === unprintable && rollbackHits === 1, { rollbackHits });
      await f.rawRun('ROLLBACK');
      check('[E4] 人工回滚后完整快照未动', (await snap(id)) === sid);
      const okAfter = await I.overdueHoldOne(id, '待验证', yes);
      check('[E4] 互斥已释放，之后照常提交', okAfter.ok === true);
      // 非系统调用的收尾不变：回滚失败仍被吞（sysRollback 语义），错误原样抛出、不带 fatal 标记
      const h = await f.seedIssue('feature', '待验证');
      const logMark = f.logs.length;
      rollbackHits = 0;
      const isMainH = (sql, args) => /^UPDATE sys_issues SET status = \?/.test(sql) && args[0] === '已暂缓' && args.includes(h);
      f.hooks.beforeRun = failNextRollback((sql, args) => { if (isMainH(sql, args)) throw new Error('写入失败(夹具)'); });
      const r = await f.api(ADMIN, 'POST', `/sys-issues/${h}/hold`, { reason: '手动' });
      delete f.hooks.beforeRun;
      await f.rawRun('ROLLBACK');
      check('[E4] 手动暂缓路径收尾不变（回滚失败仍按原样吞掉、不记超期扫描的回滚未确认）', r.status === 500 && rollbackHits === 1
        && !/回滚未确认/.test(JSON.stringify(f.logs.slice(logMark))) && (await f.issue(h)).status === '待验证', { r, rollbackHits });
    }

    // ── [R] 恢复 ────────────────────────────────
    // dev_status 在库里 NOT NULL（已接受的库约束），NULL 不可能入名单（codex 623 L-2：不再靠捕获异常回退建单）；空字符串不受该约束挡，下面 EMPTY_DEV 一行专测（C4 629 M2）。
    const fullRoster = [
      { user_id: VALID_DEV, dev_status: 'code_submitted' },
      { user_id: REMOVED_DEV, dev_status: 'code_submitted', removed: true },
      { user_id: EXCUSED_DEV, dev_status: 'excused' },
      { user_id: UNKNOWN_DEV, dev_status: 'weird' },
      // C4 629 M2：dev_status 为空字符串的未移除成员——列约束 TEXT NOT NULL DEFAULT 'pending'（index.js:1677）只挡 NULL、不挡 ''，所以这一行真能进库，
      //   必须作为独立身份进每张身份表：在册判定（dev_status IN 有效状态）不得把 '' 当有效状态放行。
      { user_id: EMPTY_DEV, dev_status: '' },
    ];
    async function autoHeld(type = 'feature', status = '待验证', opts = {}) {
      const id = await f.seedIssue(type, status, { roster: fullRoster, ...opts });
      const r = await I.overdueHoldOne(id, status, yes);
      assert.ok(r.ok === true, '夹具自动暂缓失败 ' + JSON.stringify(r));
      return id;
    }
    async function manualHeld(type = 'feature', status = '待验证') {
      const id = await f.seedIssue(type, status, { roster: fullRoster.filter(m => m.dev_status !== null) });
      const r = await f.api(ADMIN, 'POST', `/sys-issues/${id}/hold`, { reason: '管理员手动暂缓' });
      assert.equal(r.status, 200, '夹具手动暂缓失败 ' + JSON.stringify(r));
      return id;
    }
    const NO_REASON = Symbol('no-reason');
    const resume = (uid, id, reason = '可以继续了') => f.api(uid, 'POST', `/sys-issues/${id}/resume`, reason === NO_REASON ? {} : { reason });
    const snapshot = async id => JSON.stringify({ row: await f.issue(id), tl: await f.timeline(id) });
    const GENERIC_403 = JSON.stringify({ error: '无权恢复该单', code: 'NOT_AUTHORIZED_FOR_RESUME' });
    // 手动暂缓、来源判断不了两类共用的非管理员身份表（方案第十二节第 7 项：与自动暂缓同一组身份）
    const NON_ADMIN_IDENTITIES = [[CREATOR, '建单人'], [VALID_DEV, '有效在册开发'], [REMOVED_DEV, '已移除成员'], [EXCUSED_DEV, '已免除成员'],
      [UNKNOWN_DEV, 'dev_status 未知值成员'], [EMPTY_DEV, 'dev_status 为空字符串的未移除成员'], [OTHER_DEV, '其他单的成员'], [STRANGER, '无关用户']];
    // C4 629 M2：身份夹具前提——表里每个「成员」身份在目标单上真有对应的在册行（缺了就退化成「无关用户」，断言形同虚设）。
    //   twin = 孪生单（建单人是已移除成员）。返回 { ok, detail }，由调用方 check。
    async function rosterPremise(id, { creatorRemoved = false } = {}) {
      const row = await f.issue(id);
      const ros = await f.rawAll('SELECT user_id, dev_status, removed_at FROM sys_issue_dev_assignees WHERE issue_id = ?', [id]);
      const by = uid => ros.filter(r => r.user_id === uid);
      const empty = by(EMPTY_DEV)[0];
      const rem = by(REMOVED_DEV)[0];
      const ok = !!empty && empty.dev_status === '' && empty.removed_at === null
        && !!rem && rem.removed_at !== null
        && by(UNKNOWN_DEV).length === 1 && by(UNKNOWN_DEV)[0].removed_at === null && by(EXCUSED_DEV).length === 1
        && (creatorRemoved ? row.created_by === REMOVED_DEV : row.created_by === CREATOR);
      return { ok, detail: { created_by: row.created_by, roster: ros } };
    }
    // readFail（可选，C4）：读取失败的匹配器工厂 id => (sql, args) => boolean，命中即让该次读取抛错；
    //   非管理员每人一次请求，钩子必须各命中一次（7 次），钩子命中才能证明 403 是在读取失败的前提下仍然得到的。
    //   C4 628 M1：第 8 个身份「已移除且同时是建单人」——它与单据绑定（建单人是单据属性），所以由调用方另造一张同状态的孪生单 twin
    //   （created_by = 已移除成员，其余与 id 同形：同样缺锚点 / 前置 NULL / 前置空串 / 读取失败），由已移除成员在孪生单上恢复，与前 7 个身份同表断言。
    //   M2：每个请求前后各取钩子命中与读取失败命中的下标，断言本次请求的增量恰为 1，并核命中的单号与查询形状（kind：'A' 锚点查询 / 'B' 最近状态变化查询）。
    //   C4 629 M3：形状按整句全等（shapeSqlOk，投影 + 表名 + 条件常量原文 + 排序）；每个请求另核错误日志——全部 error 级日志增量恰为 1，
    //   且这 1 条就是「恢复来源判定读取失败」（带夹具抛的原因），不是别的错误凑数；钩子统一在 finally 摘除。
    const hitShapeOk = (kind, h, targetId) => !!h && Number(h.args[0]) === Number(targetId) && shapeSqlOk(kind, h.sql);
    const errAll = () => f.logs.filter(l => l.level === 'error');
    const errSrc = () => errAll().filter(l => String(l.args[0]).includes('恢复来源判定读取失败'));
    async function expectAllDenied(tag, id, readFail, twin) {
      const before = await snapshot(id);
      const beforeTwin = twin ? await snapshot(twin) : null;
      const hitLog = [];
      // 夹具前提（M2）：成员身份在目标单上真有在册行；孪生单的建单人是已移除成员
      const pre = await rosterPremise(id);
      check(`${tag} 夹具前提：目标单上有「空字符串」未移除成员行、已移除成员行、未知值与已免除行，建单人是 CREATOR`, pre.ok, pre.detail);
      if (twin) { const pt = await rosterPremise(twin, { creatorRemoved: true }); check(`${tag} 夹具前提（孪生单）：建单人是已移除成员、且在册里有他已移除的那一行`, pt.ok, pt.detail); }
      if (readFail) { const m = readFail(id), mt = twin ? readFail(twin) : null; f.hooks.beforeAll = (sql, args) => { if (m(sql, args) || (mt && mt(sql, args))) { hitLog.push({ sql, args }); throw new Error('读取失败(夹具)'); } }; }
      const actors = NON_ADMIN_IDENTITIES.map(([uid, label]) => [uid, label, id]);
      if (twin) actors.push([REMOVED_DEV, '已移除且同时是建单人', twin]);
      try {
        for (const [uid, label, target] of actors) {
          const h0 = hitLog.length, ea0 = errAll().length, es0 = errSrc().length;
          const r = await resume(uid, target);
          check(`${tag} × ${label} → 通用 403（响应体逐字相同）`, r.status === 403 && JSON.stringify(r.body) === GENERIC_403, r);
          if (readFail) {
            check(`${tag} × ${label}：这一次请求读取失败钩子增量恰为 1，命中的是本单、且查询整句与指定的那条查询全等`,
              hitLog.length - h0 === 1 && hitShapeOk(readFail.kind, hitLog[h0], target), { delta: hitLog.length - h0, args: hitLog[h0] && hitLog[h0].args, sql: hitLog[h0] && hitLog[h0].sql.slice(0, 100) });
            const ea = errAll().slice(ea0);
            check(`${tag} × ${label}：这一次请求 error 日志增量恰为 1，且就是「恢复来源判定读取失败」（含夹具抛的原因）`,
              ea.length === 1 && errSrc().length - es0 === 1 && String(ea[0].args[0]).includes('恢复来源判定读取失败') && String(ea[0].args[1]).includes('读取失败(夹具)'), ea.map(l => l.args));
          }
        }
      } finally { if (readFail) delete f.hooks.beforeAll; }
      if (readFail) check(`${tag} 读取失败钩子总命中数 = 身份数 ${actors.length}（各请求逐个核过增量，这里是合计）`, hitLog.length === actors.length, hitLog.length);
      check(`${tag} 全部拒绝后单据与流水不变${twin ? '（含孪生单）' : ''}`, (await snapshot(id)) === before && (!twin || (await snapshot(twin)) === beforeTwin));
    }

    // [R1] 自动暂缓 × 拒绝组
    {
      const other = await f.seedIssue('feature', '开发中', { roster: [{ user_id: OTHER_DEV, dev_status: 'pending' }] });
      void other;
      const id = await autoHeld();
      const snap = await snapshot(id);
      const denied = [[REMOVED_DEV, '已移除成员'], [EXCUSED_DEV, '已免除成员'], [UNKNOWN_DEV, 'dev_status 未知值成员'], [EMPTY_DEV, 'dev_status 为空字符串的未移除成员'], [OTHER_DEV, '其他单的成员'], [STRANGER, '无关用户']];
      const preR1 = await rosterPremise(id);
      check('[R1] 夹具前提：目标单上有「空字符串」未移除成员行（dev_status = \'\'、removed_at 为空）、已移除成员行、未知值与已免除行', preR1.ok, preR1.detail);
      for (const [uid, label] of denied) {
        const r = await resume(uid, id);
        check(`[R1] 自动暂缓 × ${label} → 通用 403（响应体逐字相同）`, r.status === 403 && JSON.stringify(r.body) === GENERIC_403, r);
      }
      check('[R1] 拒绝后单据与流水不变', (await snapshot(id)) === snap);
      console.log('[注] dev_status 列不允许 NULL（index.js:1677 NOT NULL DEFAULT \'pending\'），NULL 由库约束排除；空字符串不被约束挡住，由上面的 EMPTY_DEV 一格覆盖（C4 629 M2）');
    }
    // [R2] 自动暂缓 × 放行组（每人一张新单）
    for (const [uid, label] of [[ADMIN, '管理员'], [CREATOR, '建单人'], [VALID_DEV, '有效在册开发']]) {
      const id = await autoHeld();
      const r = await resume(uid, id);
      const last = (await f.timeline(id)).slice(-1)[0];
      check(`[R2] 自动暂缓 × ${label} → 恢复到待验证`, r.status === 200 && r.body.status === '待验证' && (await f.issue(id)).status === '待验证'
        && last.action_code === 'resume' && last.from_status === '已暂缓' && last.to_status === '待验证' && last.operator_id === uid, { r, last });
    }
    {
      const id = await autoHeld('feature', '待验证', { createdBy: REMOVED_DEV });
      const r = await resume(REMOVED_DEV, id);
      check('[R2] 已移除成员同时是建单人 → 按建单人依据可恢复', r.status === 200 && r.body.status === '待验证', r);
    }
    {
      // codex 623 M-2：第二名有效在册开发——既不是建单人，也不是主表 assigned_to
      const roster2 = [{ user_id: VALID_DEV, dev_status: 'code_submitted' }, { user_id: PENDING_DEV, dev_status: 'code_submitted' }];
      const id = await autoHeld('feature', '待验证', { roster: roster2 });
      const row = await f.issue(id);
      check('[R2] 夹具前提：第二名开发不是建单人也不是 assigned_to', row.created_by !== PENDING_DEV && row.assigned_to !== PENDING_DEV, row);
      const r = await resume(PENDING_DEV, id);
      check('[R2] 自动暂缓 × 非主处理人的有效在册开发 → 恢复到待验证', r.status === 200 && r.body.status === '待验证' && !r.body.degraded, r);
      const roster3 = [{ user_id: VALID_DEV, dev_status: 'code_submitted' }, { user_id: PENDING_DEV, dev_status: 'pending' }];
      const id3 = await autoHeld('feature', '待验证', { roster: roster3 });
      const r3 = await resume(PENDING_DEV, id3);
      check('[R2] 同一人以 pending 状态恢复 → 权限通过，按花名册门禁降级回开发中', r3.status === 200 && r3.body.status === '开发中' && r3.body.degraded === true && r3.body.original_target === '待验证', r3);
    }
    // [R3] 手动暂缓：只有管理员（codex 623 M-6：复用与自动暂缓同一组身份，含已移除但同时是建单人）
    {
      const id = await manualHeld();
      await expectAllDenied('[R3] 手动暂缓', id);
      const idRc = await f.seedIssue('feature', '待验证', { createdBy: REMOVED_DEV, roster: fullRoster });
      const h = await f.api(ADMIN, 'POST', `/sys-issues/${idRc}/hold`, { reason: '管理员手动暂缓' });
      // C4 629 M2：夹具前提——这张单的建单人确是已移除成员，且在册里有他已移除的那一行（否则「已移除且同时是建单人」退化成「建单人」或「无关用户」）
      const preRc = await rosterPremise(idRc, { creatorRemoved: true });
      check('[R3] 夹具前提（手动暂缓·已移除且同时是建单人）：单据 created_by = 已移除成员、在册里有他 removed_at 非空的一行；手动暂缓流水由管理员写', preRc.ok
        && (await f.timeline(idRc)).some(e => e.action_code === 'hold' && e.operator_id === ADMIN), preRc.detail);
      const snapRc = await snapshot(idRc);
      const rRc = await resume(REMOVED_DEV, idRc);
      check('[R3] 手动暂缓 × 已移除成员同时是建单人 → 通用 403、单据与流水不变', h.status === 200 && rRc.status === 403 && JSON.stringify(rRc.body) === GENERIC_403
        && (await snapshot(idRc)) === snapRc, rRc);
      const r = await resume(ADMIN, id);
      check('[R3] 手动暂缓 × 管理员 → 恢复', r.status === 200 && r.body.status === '待验证', r);
    }
    // [R4] 判断不了：非管理员 403，管理员按优先级得 409 / 500，单据与流水都不变
    {
      // C4 629 M2：三张「来源判断不了」单也带完整在册名单（含空字符串成员），否则表里的成员身份在这些单上其实只是无关用户
      const noAnchor = await f.seedIssue('feature', '待验证', { roster: fullRoster });
      await f.rawRun("UPDATE sys_issues SET status='已暂缓' WHERE id=?", [noAnchor]);
      const mk = async (fromStatus, seedOpts) => {
        const id = await f.seedIssue('feature', '待验证', seedOpts);
        await f.rawRun("UPDATE sys_issues SET status='已暂缓' WHERE id=?", [id]);
        await f.rawRun("INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,'status_change',?,'已暂缓','夹具暂缓','hold',?,'系统')", [id, fromStatus, SYSTEM_ACTOR.id]);
        return id;
      };
      const nullPrior = await mk(null, { roster: fullRoster }), emptyPrior = await mk('', { roster: fullRoster });
      // C4 628 M1：第 8 个身份「已移除且同时是建单人」的孪生单（created_by = 已移除成员、在册里有他已移除的那一行，其余与对应单同形）
      const rcOpts = { createdBy: REMOVED_DEV, roster: fullRoster };
      const noAnchorTwin = await f.seedIssue('feature', '待验证', rcOpts);
      await f.rawRun("UPDATE sys_issues SET status='已暂缓' WHERE id=?", [noAnchorTwin]);
      const nullPriorTwin = await mk(null, rcOpts), emptyPriorTwin = await mk('', rcOpts);
      const mismatch = await autoHeld();
      await f.rawRun("INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,'status_change','待验证','已暂缓','夹具：暂缓之后又记了一次状态变化',NULL,1,'测试管理员')", [mismatch]);
      const cases = [[noAnchor, '缺锚点', 409, 'RESUME_NO_PRIOR_STATUS'], [nullPrior, '锚点前置状态 NULL', 409, 'RESUME_NO_PRIOR_STATUS'],
        [emptyPrior, '锚点前置状态空串', 409, 'RESUME_NO_PRIOR_STATUS'], [mismatch, 'A 与 B 不是同一条', 409, 'RESUME_HOLD_ANCHOR_MISMATCH']];
      // codex 623 M-3：B 是非 status_change 的真实状态变化（release 事件，前后状态不同）也算最近一次状态变化
      const mismatchNonSc = await autoHeld();
      await f.rawRun("INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,'release','待验证','待上线','夹具：暂缓之后记了一条发布类状态变化',NULL,1,'测试管理员')", [mismatchNonSc]);
      cases.push([mismatchNonSc, 'B 为非 status_change 的状态变化', 409, 'RESUME_HOLD_ANCHOR_MISMATCH']);
      for (const [id, label, status, code] of cases) {
        const snap = await snapshot(id);
        const rc = await resume(CREATOR, id);
        const ra = await resume(ADMIN, id);
        check(`[R4] ${label}：建单人通用 403、管理员 ${status} ${code}、不变`, rc.status === 403 && JSON.stringify(rc.body) === GENERIC_403
          && ra.status === status && ra.body.code === code && (await snapshot(id)) === snap, { rc, ra });
      }
      // codex 623 M-6：来源判断不了 × 同一组身份
      // 锚点错轮的孪生单：已移除成员同时是建单人（codex 624 建议的那一格，现在与其余场景同表）
      const idUc = await autoHeld('feature', '待验证', { createdBy: REMOVED_DEV });
      await f.rawRun("INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,'status_change','待验证','已暂缓','夹具：暂缓之后又记了一次状态变化',NULL,1,'测试管理员')", [idUc]);
      await expectAllDenied('[R4] 来源判断不了（锚点错轮）', mismatch, null, idUc);
      // C4（方案第十二节第 7 项）：缺锚点、锚点前置 NULL、锚点前置空串也各跑 7 类非管理员 + 已移除且同时是建单人（共 8 个身份；此前只测了建单人）
      await expectAllDenied('[R4] 来源判断不了（缺锚点）', noAnchor, null, noAnchorTwin);
      await expectAllDenied('[R4] 来源判断不了（锚点前置状态 NULL）', nullPrior, null, nullPriorTwin);
      await expectAllDenied('[R4] 来源判断不了（锚点前置状态空串）', emptyPrior, null, emptyPriorTwin);
      // 读取失败：分别打在 A 查询、B 查询上；B 查询失败时让 A 同时缺失 / 前置为空，钉住服务错误优先于 409
      const isAQuery = id => (sql, args) => sql.includes("action_code = 'hold'") && sql.includes('ORDER BY id DESC LIMIT 1') && args[0] === id;
      isAQuery.kind = 'A';
      // 按共用常量的原文识别 B 查询（不再硬写 'from_status <> to_status' 字面量）：C4 变异「去掉前后状态不同的条件」时，
      //   识别条件不能跟着变异一起失效，否则红灯会落在这里的钩子命中数上，而不是落在目标断言（同态旁路不重置进入时间）上。
      //   （这里只是「哪条查询该被打断」的匹配器；命中后的形状另由 hitShapeOk 按整句全等核对，C4 629 M3）
      const isBQuery = id => (sql, args) => sql.includes(OH.STATUS_CHANGE_EVENT_WHERE_SQL) && sql.includes('ORDER BY id DESC LIMIT 1') && args[0] === id;
      isBQuery.kind = 'B';
      const rcTwin = () => autoHeld('feature', '待验证', { createdBy: REMOVED_DEV });
      const readCases = [
        [await autoHeld(), 'A 查询失败', isAQuery, await rcTwin()],
        [await autoHeld(), 'B 查询失败', isBQuery, await rcTwin()],
        [noAnchor, 'B 查询失败且缺锚点', isBQuery, noAnchorTwin],
        [emptyPrior, 'B 查询失败且锚点前置状态为空', isBQuery, emptyPriorTwin],
      ];
      for (const [id, label, matcher, twin] of readCases) {
        const snap = await snapshot(id);
        const hitLog = [];
        const m = matcher(id);
        f.hooks.beforeAll = (sql, args) => { if (m(sql, args)) { hitLog.push({ sql, args }); throw new Error('读取失败(夹具)'); } };
        let h0, h1, h2, rc, ra, ec, ea;
        try {
          h0 = hitLog.length;
          const ea0 = errAll().length, es0 = errSrc().length;
          rc = await resume(CREATOR, id);
          h1 = hitLog.length;
          ec = { all: errAll().slice(ea0), src: errSrc().length - es0 };
          const ea1 = errAll().length, es1 = errSrc().length;
          ra = await resume(ADMIN, id);
          h2 = hitLog.length;
          ea = { all: errAll().slice(ea1), src: errSrc().length - es1 };
        } finally { delete f.hooks.beforeAll; }   // C4 629 M3：钩子统一在 finally 摘除，断言失败也不把钩子留给后面的用例
        check(`[R4] ${label}：建单人通用 403、管理员 500 RESUME_SOURCE_READ_FAILED、不变`, rc.status === 403 && JSON.stringify(rc.body) === GENERIC_403
          && ra.status === 500 && ra.body.code === 'RESUME_SOURCE_READ_FAILED' && (await snapshot(id)) === snap, { rc, ra });
        // C4 628 M2：两次请求各自的钩子增量恰为 1，命中本单、查询整句与指定的 A / B 查询全等
        check(`[R4] ${label}：建单人那次与管理员那次请求，钩子增量各恰为 1，命中本单且查询整句与指定的查询全等`,
          h1 - h0 === 1 && h2 - h1 === 1 && hitShapeOk(matcher.kind, hitLog[h0], id) && hitShapeOk(matcher.kind, hitLog[h1], id), { d1: h1 - h0, d2: h2 - h1, hits: hitLog.map(h => h.args) });
        // C4 629 M3：每个请求的 error 日志增量恰为 1，且就是「恢复来源判定读取失败」；管理员请求走同一探针，同样 +1（响应 500）
        check(`[R4] ${label}：建单人那次、管理员那次请求，error 日志增量各恰为 1，且都是「恢复来源判定读取失败」（含夹具抛的原因）`,
          ec.all.length === 1 && ec.src === 1 && ea.all.length === 1 && ea.src === 1
          && String(ec.all[0].args[1]).includes('读取失败(夹具)') && String(ea.all[0].args[1]).includes('读取失败(夹具)'), { ec: ec.all.map(l => l.args), ea: ea.all.map(l => l.args) });
        // C4：来源读取失败（A 查询失败、B 查询失败、B 失败且缺锚点、B 失败且锚点前置为空）× 8 个身份（7 类非管理员 + 已移除且同时是建单人的孪生单），通用 403、响应体逐字相同、单据与流水不变
        await expectAllDenied(`[R4] ${label}（读取失败）`, id, matcher, twin);
      }
    }
    // [R5] 无权响应同形；管理员不存在单号仍 404、未暂缓单仍原有状态错误
    {
      const auto = await autoHeld(), manual = await manualHeld(), notHeld = await f.seedIssue('feature', '待验证');
      const bodies = [];
      for (const id of [auto, manual, notHeld, 999999]) bodies.push(await resume(STRANGER, id));
      check('[R5] 无关用户对自动 / 手动 / 未暂缓 / 不存在单号四次响应完全相同（403）',
        bodies.every(b => b.status === 403 && JSON.stringify(b.body) === JSON.stringify(bodies[0].body)) && !/暂缓前|已暂缓|待验证/.test(JSON.stringify(bodies[0].body)), bodies);
      const nf = await resume(ADMIN, 999999);
      check('[R5] 管理员恢复不存在单号仍 404 SYS_ISSUE_NOT_FOUND', nf.status === 404 && nf.body.code === 'SYS_ISSUE_NOT_FOUND', nf);
      const nh = await resume(ADMIN, notHeld);
      check('[R5] 管理员恢复未暂缓的单仍得原有状态错误（400 INVALID_TRANSITION）', nh.status === 400 && nh.body.code === 'INVALID_TRANSITION', nh);
      const cr = await resume(CREATOR, notHeld);
      check('[R5] 建单人恢复未暂缓的单 → 403（判断不了只许管理员）', cr.status === 403 && cr.body.code === 'NOT_AUTHORIZED_FOR_RESUME', cr);
      // codex 622 M-1：主表已离开已暂缓、流水最近一次状态变化仍是那条自动暂缓（主表被直接改过）→ 仍按判断不了处理
      const stale = await autoHeld();
      await f.rawRun("UPDATE sys_issues SET status='待验证' WHERE id=?", [stale]);
      const snapStale = await snapshot(stale);
      const sc = await resume(CREATOR, stale), sd = await resume(VALID_DEV, stale), sa = await resume(ADMIN, stale);
      check('[R5] 主表不在已暂缓但最近流水是自动暂缓：建单人、在册开发都得通用 403，与无关用户响应相同',
        sc.status === 403 && sd.status === 403 && JSON.stringify(sc.body) === JSON.stringify(bodies[0].body) && JSON.stringify(sd.body) === JSON.stringify(bodies[0].body), { sc, sd });
      check('[R5] 同一单管理员得原有状态错误 400 INVALID_TRANSITION，单据与流水不变', sa.status === 400 && sa.body.code === 'INVALID_TRANSITION' && (await snapshot(stale)) === snapStale, sa);
    }
    // [R6] 先判权限再判理由
    {
      const id = await autoHeld();
      const s = await resume(STRANGER, id, NO_REASON);
      const c = await resume(CREATOR, id, NO_REASON);
      check('[R6] 无权者缺理由仍得 403；有权者缺理由得 400 RESUME_REASON_REQUIRED', s.status === 403 && c.status === 400 && c.body.code === 'RESUME_REASON_REQUIRED', { s, c });
    }
    // [R7] 来源判定：恢复后被管理员手动暂缓 → 手动；系统身份但前置状态不在 overdue_hold.from → 手动
    {
      const id = await autoHeld();
      check('[R7] 自动暂缓后建单人恢复', (await resume(CREATOR, id)).status === 200);
      const h = await f.api(ADMIN, 'POST', `/sys-issues/${id}/hold`, { reason: '管理员再次暂缓' });
      check('[R7] 管理员再手动暂缓', h.status === 200, h);
      check('[R7] 再暂缓后认定为手动：建单人 403', (await resume(CREATOR, id)).status === 403);
      check('[R7] 管理员可恢复', (await resume(ADMIN, id)).status === 200);
      const odd = await f.seedIssue('feature', '待指派', { roster: [] });
      await f.rawRun("UPDATE sys_issues SET status='已暂缓' WHERE id=?", [odd]);
      await f.rawRun("INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,'status_change','待指派','已暂缓','夹具','hold',?,'系统')", [odd, SYSTEM_ACTOR.id]);
      const c = await resume(CREATOR, odd);
      const a = await resume(ADMIN, odd);
      check('[R7] 系统身份但前置状态是待指派 → 认定手动：建单人 403、管理员恢复回待指派', c.status === 403 && a.status === 200 && a.body.status === '待指派', { c, a });
    }
    // [R8] 目标按来源分开校验（不取并集）；bug 自动暂缓可恢复回待验证 / 待上线
    {
      const devNotify = async id => (await f.rawAll("SELECT notify_status FROM sys_issue_dev_assignees WHERE issue_id=? AND removed_at IS NULL", [id])).map(r => r.notify_status);
      const b1 = await autoHeld('bug', '待验证');
      await f.rawRun("UPDATE sys_issue_dev_assignees SET notify_status='sent' WHERE issue_id=? AND removed_at IS NULL", [b1]);
      const r1 = await resume(VALID_DEV, b1);
      check('[R8] bug 自动暂缓于待验证 → 在册开发恢复回待验证', r1.status === 200 && r1.body.status === '待验证', r1);
      check('[R8] bug 恢复回待验证不清开发的通知记录（用户 12-11 定：只在回处理中时清）', (await devNotify(b1)).every(s => s === 'sent'), await devNotify(b1));
      const bd = await autoHeld('bug', '待验证');
      await f.rawRun("UPDATE sys_issue_dev_assignees SET notify_status='sent' WHERE issue_id=? AND removed_at IS NULL", [bd]);
      await f.rawRun("UPDATE sys_issue_dev_assignees SET dev_status='pending' WHERE issue_id=? AND user_id=?", [bd, VALID_DEV]);
      const rd = await resume(CREATOR, bd);
      check('[R8] bug 自动暂缓恢复降级回处理中 → 清开发的通知记录（重启语义照旧）', rd.status === 200 && rd.body.status === '处理中' && rd.body.degraded === true
        && (await devNotify(bd)).every(s => s === 'not_sent'), { rd, n: await devNotify(bd) });
      const b2 = await autoHeld('bug', '待上线');
      const r2 = await resume(CREATOR, b2);
      check('[R8] bug 自动暂缓于待上线 → 建单人恢复回待上线', r2.status === 200 && r2.body.status === '待上线', r2);
      // #303 D5 使手动「待验证」锚点合法。保留原夹具作为正例，用仅在自动来源中的「待上线」继续验证错源拒绝。
      for (const prior of ['待验证', '待上线']) {
        const b3 = await f.seedIssue('bug', prior);
        await f.rawRun("UPDATE sys_issues SET status='已暂缓' WHERE id=?", [b3]);
        await f.rawRun("INSERT INTO sys_issue_timeline(issue_id,event_type,from_status,to_status,summary,action_code,operator_id,operator_name) VALUES(?,'status_change',?,'已暂缓','夹具：管理员身份的暂缓','hold',1,'测试管理员')", [b3, prior]);
        const before = await snapshot(b3);
        const r3 = await resume(ADMIN, b3);
        if (prior === '待验证') {
          const last = (await f.timeline(b3)).at(-1);
          check('[R8] bug 手动待验证锚点允许管理员恢复，按实际目标留痕', r3.status === 200 && r3.body.status === prior
            && (await f.issue(b3)).status === prior && last.action_code === 'resume' && last.operator_id === ADMIN
            && last.from_status === '已暂缓' && last.to_status === prior, { r3, last });
        } else {
          check('[R8] bug 手动暂缓流水前置状态为待上线 → 按 hold.from 校验拒绝（不取并集）',
            r3.status === 409 && r3.body.code === 'RESUME_TARGET_INVALID' && (await snapshot(b3)) === before, r3);
        }
      }
      const b4 = await f.seedIssue('bug', '处理中', { roster: [{ user_id: VALID_DEV, dev_status: 'pending' }] });
      const h = await f.api(ADMIN, 'POST', `/sys-issues/${b4}/hold`, { reason: '手动' });
      await f.rawRun("UPDATE sys_issue_dev_assignees SET notify_status='sent' WHERE issue_id=? AND removed_at IS NULL", [b4]);
      const r4 = await resume(ADMIN, b4);
      check('[R8] bug 手动暂缓于处理中 → 管理员恢复回处理中（原规则不变）', h.status === 200 && r4.status === 200 && r4.body.status === '处理中', { h, r4 });
      check('[R8] bug 手动暂缓恢复回处理中仍清开发的通知记录（原行为不变）', (await devNotify(b4)).every(s => s === 'not_sent'), await devNotify(b4));
    }
    // #303 D5：同为 bug 从待验证进入已暂缓，动作码都是 hold，恢复权限取决于实际来源。
    // 建单人用普通账号，免除的成员行只让他可读详情，不提供「有效在册开发」的恢复资格。
    {
      const done = { user_id: VALID_DEV, dev_status: 'code_submitted' };
      const holdBug = async (auto, roster) => {
        const id = await f.seedIssue('bug', '待验证', { enteredAt: OLD, roster });
        if (auto) {
          const h = await I.overdueHoldOne(id, '待验证', yes);
          assert.equal(h.ok, true, '自动暂缓待验证 bug 失败');
        } else {
          const h = await f.api(ADMIN, 'POST', `/sys-issues/${id}/hold`, { reason: '等待业务确认' });
          assert.equal(h.status, 200, '管理员暂缓待验证 bug 失败');
        }
        const entry = (await f.timeline(id)).at(-1);
        assert.deepEqual([(await f.issue(id)).status, entry.action_code, entry.from_status, entry.to_status, entry.operator_id],
          ['已暂缓', 'hold', '待验证', '已暂缓', auto ? SYSTEM_ACTOR.id : ADMIN], '待验收暂缓来源');
        return id;
      };
      for (const auto of [false, true]) {
        const mode = auto ? '自动' : '手动';
        for (const [uid, who] of [[VALID_DEV, '在册开发'], [CREATOR, '建单人'], [ADMIN, '管理员']]) {
          const label = `[R8-D5] bug 待验证${mode}暂缓 × ${who}`;
          const roster = [done, { user_id: CREATOR, dev_status: 'excused' }];
          const id = await holdBug(auto, roster);
          const active = await f.rawAll('SELECT user_id, dev_status FROM sys_issue_dev_assignees WHERE issue_id=? AND removed_at IS NULL ORDER BY user_id', [id]);
          assert.deepEqual(active, roster, `${label} 身份前提`);
          assert.equal((await f.issue(id)).created_by, CREATOR, `${label} 建单人前提`);
          const allowed = auto || uid === ADMIN;
          const detail = await f.api(uid, 'GET', `/sys-issues/${id}`);
          check(`${label} 详情来源和恢复权限`, detail.status === 200 && detail.body.issue.hold_auto === auto
            && detail.body.issue.can_resume === allowed, { http: detail.status, can: detail.body.issue?.can_resume, auto: detail.body.issue?.hold_auto });
          const before = await snapshot(id), previous = await f.timeline(id);
          const r = await resume(uid, id);
          if (!allowed) {
            check(`${label} 恢复被拒 403，主表和时间线不变`, r.status === 403 && JSON.stringify(r.body) === GENERIC_403
              && (await snapshot(id)) === before, r);
            continue;
          }
          const after = await f.timeline(id), last = after.at(-1);
          check(`${label} 恢复回待验证并仅增加一条恢复流水`, r.status === 200 && r.body.id === id && !r.body.degraded
            && r.body.status === '待验证' && (await f.issue(id)).status === '待验证'
            && JSON.stringify(after.slice(0, -1)) === JSON.stringify(previous) && last.event_type === 'status_change'
            && last.action_code === 'resume' && last.from_status === '已暂缓' && last.to_status === '待验证'
            && last.operator_id === uid && last.summary === '恢复到「待验证」｜原因：可以继续了', { r, last });
          if (uid !== ADMIN) continue;

          // 与 [C2-2] 同用固定时刻。原进入日 12-01，12-09 暂缓，12-10 恢复，12-18 08:00 才会再次到期。
          await f.rawRun("UPDATE sys_issue_timeline SET created_at='2030-12-09 08:00:00' WHERE id=?", [previous.at(-1).id]);
          await f.rawRun("UPDATE sys_issue_timeline SET created_at='2030-12-10 15:00:00' WHERE id=?", [last.id]);
          const X = c2Tools(f);
          const next = (await I.classifyOverdue('2030-12-10 15:00:01', { issueId: id })).items[0];
          check(`${label} 超期从本次恢复重新起算`, next.row.entry_event_id === last.id
            && next.row.entry_created_at === '2030-12-10 15:00:00' && next.result.kind === 'not_due', next);
          check(`${label} 第八天 08:00 前一秒未到期，整点再到期`, await X.kind('2030-12-18 07:59:59', id) === 'not_due'
            && await X.kind('2030-12-18 08:00:00', id) === 'will_hold');
        }
      }

      // bug 暂缓期间名单冻结。直接构造两类不完整的旧数据，明确测的是现有恢复门禁，不为手动暂缓新增限制。
      const pending = await holdBug(false, [done, { user_id: PENDING_DEV, dev_status: 'pending' }]);
      const degraded = await resume(ADMIN, pending);
      const last = (await f.timeline(pending)).at(-1);
      check('[R8-D5] bug 手动待验证暂缓，有在册未完成则降级回处理中，回包和流水标明原目标',
        degraded.status === 200 && degraded.body.degraded === true && degraded.body.original_target === '待验证'
        && degraded.body.status === '处理中' && (await f.issue(pending)).status === '处理中'
        && last.action_code === 'resume' && last.from_status === '已暂缓' && last.to_status === '处理中'
        && last.operator_id === ADMIN && last.summary.includes('自动降级，原目标「待验证」'), { degraded, last });
      const empty = await holdBug(false, []);
      const before = await snapshot(empty);
      const refused = await resume(ADMIN, empty);
      check('[R8-D5] bug 手动待验证暂缓，零在册由进入处理中的原门禁拒绝，主表和时间线不变',
        refused.status === 400 && refused.body.code === 'GATE_INVARIANT' && refused.body.error.includes('在册成员数≥1')
        && (await f.issue(empty)).status === '已暂缓' && (await snapshot(empty)) === before, refused);
    }
    // [R9] 降级：自动暂缓的新功能单，暂缓期加了未完成开发 → 恢复降回开发中
    {
      const id = await autoHeld();
      await f.rawRun("INSERT INTO sys_issue_dev_assignees(issue_id,user_id,user_name,is_primary,dev_status) VALUES(?,?,?,0,'pending')", [id, PENDING_DEV, '新加开发']);
      const r = await resume(CREATOR, id);
      const last = (await f.timeline(id)).filter(e => e.action_code === 'resume').slice(-1)[0];
      check('[R9] 降级回开发中、响应带 degraded / original_target、流水注明自动降级', r.status === 200 && r.body.status === '开发中'
        && r.body.degraded === true && r.body.original_target === '待验证' && /自动降级/.test(last.summary), { r, last });
    }
    // [R10] resume / overdue_hold 的目标态由引擎解析：调用方传来的 resolveToStatusInTxn 钩子不被调用（C6：原先是 500 TARGET_HOOK_NOT_ALLOWED，
    //   现在静默忽略），目标态、流水与不带钩子的对照单逐项相同。钩子故意返回与引擎目标不同的合法状态：若被应用，目标态会变。
    {
      const lastEvent = async id => { const e = (await f.timeline(id)).slice(-1)[0]; return { from: e.from_status, to: e.to_status, code: e.action_code, op: e.operator_id, summary: e.summary }; };
      const adminActor = { id: ADMIN, name: '测试管理员', role: 'admin' };
      // resume：自动暂缓单的恢复目标 = 暂缓前状态「待验证」；钩子返回「开发中」
      const idH = await autoHeld(), idC = await autoHeld();
      let resumeHits = 0;
      await I.sysIssueTransition(idH, 'resume', '已暂缓', adminActor, { reason: 'x' }, { resolveToStatusInTxn: async () => { resumeHits++; return '开发中'; } });
      await I.sysIssueTransition(idC, 'resume', '已暂缓', adminActor, { reason: 'x' }, {});
      check('[R10] resume 带调用方钩子：钩子未被调用，恢复目标态仍是引擎解析的「待验证」，与不带钩子的对照单状态、流水逐项相同',
        resumeHits === 0 && (await f.issue(idH)).status === '待验证' && (await f.issue(idC)).status === '待验证'
        && JSON.stringify(await lastEvent(idH)) === JSON.stringify(await lastEvent(idC)), { resumeHits, h: await lastEvent(idH), c: await lastEvent(idC) });
      // overdue_hold：真凭据经复核回调的 this 取得（见 [E2]），凭据 + 系统 ID + 钩子；钩子返回「待上线」
      let cap = null;
      await I.overdueHoldOne(await f.seedIssue('feature', '待验证'), '待验证', function () { cap = this && this.systemCall; return false; });
      check('[R10] 取真凭据（前提）', typeof cap === 'symbol' && cap.description === 'sys-overdue-hold-call', typeof cap);
      const oH = await f.seedIssue('feature', '待验证'), oC = await f.seedIssue('feature', '待验证');
      let holdHits = 0;
      const rOH = await I.sysIssueTransition(oH, 'overdue_hold', '待验证', SYSTEM_ACTOR, {}, { systemCall: cap, recheckInTxn: () => true, resolveToStatusInTxn: async () => { holdHits++; return '待上线'; } }).then(r => r, e => e);   // 钩子若被应用，下游状态守卫会拒绝，这里收成值交给断言报，不让脚本直接崩
      const rOC = await I.sysIssueTransition(oC, 'overdue_hold', '待验证', SYSTEM_ACTOR, {}, { systemCall: cap, recheckInTxn: () => true });
      check('[R10] overdue_hold 带调用方钩子：钩子未被调用，两单的成功标志与目标态都是 ok / 「已暂缓」，单据状态与流水逐项相同',
        holdHits === 0 && rOH.ok === true && rOC.ok === true && rOH.toStatus === '已暂缓' && rOC.toStatus === '已暂缓'
        && (await f.issue(oH)).status === '已暂缓' && (await f.issue(oC)).status === '已暂缓'
        && JSON.stringify(await lastEvent(oH)) === JSON.stringify(await lastEvent(oC)), { holdHits, rOH: rOH instanceof Error ? rOH.message : rOH, rOC, h: await lastEvent(oH), c: await lastEvent(oC) });
    }
  } finally { await f.stop(); }
  await runC2();
  await runC3();
  console.log(`PASS=${pass} FAIL=0`);
})().catch(e => { console.error(e); console.log(`PASS=${pass} FAIL=1`); process.exitCode = 1; });

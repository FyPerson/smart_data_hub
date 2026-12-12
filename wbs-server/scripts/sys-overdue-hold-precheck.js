'use strict';
// 超期自动暂缓 · 上线前只读预查（方案 v1.5 §九、§十六第 2 步）
//
//   node scripts/sys-overdue-hold-precheck.js --db <库文件> [--now "YYYY-MM-DD HH:MM:SS"] [--rollback-target <提交号>] [--json]
//
//   · 只读：sqlite3 OPEN_READONLY 打开，再 PRAGMA query_only=ON；脚本里没有任何写语句。
//   · 分类共用 routes/sys-iteration/overdue-hold.js 的 classifyOverdue（与扫描、锁内复核同一份，不另写 SQL）。
//   · 输出是「按这份库副本数据和这个快照时刻得出的预计名单」，不是实际提交名单（扫描写入时以锁内复核为准）。
//   · 快照时刻缺省取库的 datetime('now','localtime')；--now 可指定（对拍、复现某个时点）。
//   · 附带：系统 ID 核查（R0 第 12 项，上线当天再跑一次）、回滚基线（§九末点、§十六第 2 步）。
//   退出码：0 成功；1 运行失败（打不开库、缺表等）；2 用法错误。
//   生产副本按平台现有做法取（prod_readonly_copy_gotchas），取前单独请示用户；本脚本不连生产。
const sqlite3 = require('sqlite3');
const OH = require('../routes/sys-iteration/overdue-hold');
const fs = require('fs');
const { SYSTEM_ACTOR } = require('../routes/sys-iteration/expiry-sweep');

const USAGE = '用法：node scripts/sys-overdue-hold-precheck.js --db <库文件> [--now "YYYY-MM-DD HH:MM:SS"] [--rollback-target <40 位完整提交号，须在已核对清单内>] [--json]';
// ── 回滚基线所绑定的版本（codex 625 M3）──────────────────────────────────────────
// 下面 rollbackBaseline 里写死的旧版恢复规则（谓词 + 「处理中」）只对**下列提交号**核对过，不对任意提交号成立。
//   核对日期 2026-12-11，方法：① 清单内各提交与 29c55c47 两两 `git diff --stat -- wbs-server/routes/sys-iteration/` 为空（该目录内容逐字相同，
//   含恢复端点与流转表）；② 恢复端点的谓词与 bug 暂缓来源取自 29c55c47 的 index.js:15519-15542。
//   · 29c55c473975dc66385cbb2984097f1fa47cd08e = v1.202.0 上次部署
//   · ffa774fa5c9303c36ab7d6209e623f36cfbc37cc = v1.203.0（生产运行到 2026-12-11 20:55 之前的版本）
//   · 0c6ee7cbc431ec42095c2652b1a1080c4e8313a3 = v1.204.0，2026-12-11 20:55 上线（该目录与 29c55c47 的 diff --stat 为空）
//   · b5173adc81005ba4f960682529faa2a0337ba609 = 本线基点（C1 之前）
// 部署时回滚目标不在清单内的：须在场核对该提交的恢复端点谓词与 bug 的 hold.from 后，把完整提交号加进这个清单（审查 diff 可见）。
const ROLLBACK_RULES_VERIFIED_TARGETS = Object.freeze([
  '29c55c473975dc66385cbb2984097f1fa47cd08e',
  'ffa774fa5c9303c36ab7d6209e623f36cfbc37cc',
  '0c6ee7cbc431ec42095c2652b1a1080c4e8313a3',
  'b5173adc81005ba4f960682529faa2a0337ba609',
]);
function usageError(message) { const e = new Error(message); e.usage = true; return e; }
function parseArgs(argv) {
  const out = { db: null, now: null, rollbackTarget: null, json: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const need = () => { if (i + 1 >= argv.length) throw usageError(`${a} 缺少取值`); return argv[++i]; };
    if (a === '--db') out.db = need();
    else if (a === '--now') out.now = need();
    else if (a === '--rollback-target') out.rollbackTarget = need();
    else if (a === '--json') out.json = true;
    else throw usageError(`不认识的参数 ${a}`);
  }
  if (!out.db) throw usageError('缺少 --db');
  if (out.now !== null && !OH.isValidCivilDatetime(out.now)) throw usageError('--now 须为存在的日期时间，格式 YYYY-MM-DD HH:MM:SS');
  if (out.rollbackTarget !== null && !/^[0-9a-f]{40}$/.test(out.rollbackTarget)) throw usageError('--rollback-target 须为 40 位小写十六进制完整提交号');
  return out;
}

function openReadonly(file) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(file, sqlite3.OPEN_READONLY, err => err ? reject(err) : resolve(db));
  });
}
const dbAll = (db, sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
const dbRun = (db, sql) => new Promise((resolve, reject) => db.run(sql, e => e ? reject(e) : resolve()));
const dbClose = db => new Promise(resolve => db.close(() => resolve()));

// ── 回滚基线（§九末点、§十六第 2 步）──────────────────────────────────────────
// 当前已暂缓、类型为 bug，且按回滚目标版本（本次部署前实际运行的提交）的恢复锚点查询——
//   旧版谓词：event_type='status_change' AND action_code='hold' AND to_status='已暂缓'，取 id 最大一条——
//   满足下列任一，旧版恢复会拒绝：找不到锚点 / 锚点前置状态为空（NULL 或空串）/ 锚点前置状态不是「处理中」。
// ⚠️ 下面子查询里的谓词是**写死的字面量**，照抄回滚目标版本 index.js 恢复端点（旧版 :15519-15553 一带）的原文，
//   不引用新版常量（HOLD_ANCHOR_EVENT_WHERE_SQL 等）：回滚目标版本的写法以那个版本为准，新版常量以后改了，这里不许跟着变。
//   部署前若回滚目标版本的谓词与此不同，须先改这里。三种情况分别用 IS NULL / 空串 / 不等判断，不靠单个不等判断（空值会漏）。
// 旧版恢复要求锚点前置状态是「处理中」：这也是**写死的**，照抄回滚目标版本（bug 只许从处理中手动暂缓）的原文，
//   不读新版 transitions.js——新版的流转表以后怎么改，都不能改变「回滚目标版本会拒绝谁」这个问题的答案。
//   部署前若回滚目标版本的取值与此不同，与上面的谓词一样须先改这里。
const BUG_HOLD_FROM = Object.freeze(['处理中']);
function bugHoldFrom() { return BUG_HOLD_FROM; }
// 无法定位的原因：文本输出用中文，JSON 输出保留代码
const UNLOCATABLE_LABEL = {
  no_entry_event: '没有改状态流水',
  entry_status_mismatch: '最近一条改状态流水与当前状态不符',
  entry_time_invalid: '进入时间为空、格式异常或算不出到期时刻',
  auth_time_invalid: '授权时间格式异常或算不出到期时刻',
};
const pad2 = n => String(n).padStart(2, '0');
function localDatetime(d) { return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`; }
const REASON_LABEL = { no_anchor: '找不到锚点', prior_empty: '锚点前置状态为空', prior_not_processing: '锚点前置状态不是处理中' };
async function rollbackBaseline(db) {
  const holdFrom = bugHoldFrom();
  const marks = holdFrom.map(() => '?').join(', ');
  const rows = await dbAll(db, `
    SELECT issue_id, anchor_id, anchor_from, reason FROM (
      SELECT issue_id, anchor_id, anchor_from,
        CASE WHEN anchor_id IS NULL THEN 'no_anchor'
             WHEN anchor_from IS NULL OR anchor_from = '' THEN 'prior_empty'
             WHEN anchor_from NOT IN (${marks}) THEN 'prior_not_processing'
        END AS reason
      FROM (
        SELECT i.id AS issue_id,
          (SELECT id FROM sys_issue_timeline WHERE issue_id = i.id AND event_type='status_change' AND action_code='hold' AND to_status='已暂缓' ORDER BY id DESC LIMIT 1) AS anchor_id,
          (SELECT from_status FROM sys_issue_timeline WHERE issue_id = i.id AND event_type='status_change' AND action_code='hold' AND to_status='已暂缓' ORDER BY id DESC LIMIT 1) AS anchor_from
        FROM sys_issues i WHERE i.type = 'bug' AND i.status = '已暂缓'
      )
    ) WHERE reason IS NOT NULL ORDER BY issue_id`, holdFrom);
  return rows.map(r => ({ issueId: r.issue_id, anchorId: r.anchor_id === null ? null : r.anchor_id, reason: r.reason }));
}

// ── 系统 ID 核查（R0 第 12 项）：用户表占用、操作人为系统 ID 的 hold 流水、系统 ID 写过的流水按动作码分布 ──
async function systemIdCheck(db) {
  const users = await dbAll(db, 'SELECT COUNT(*) AS c FROM users WHERE id = ?', [SYSTEM_ACTOR.id]);
  const hold = await dbAll(db, "SELECT COUNT(*) AS c FROM sys_issue_timeline WHERE operator_id = ? AND action_code = 'hold'", [SYSTEM_ACTOR.id]);
  const byAction = await dbAll(db, 'SELECT action_code, COUNT(*) AS c FROM sys_issue_timeline WHERE operator_id = ? GROUP BY action_code ORDER BY action_code', [SYSTEM_ACTOR.id]);
  const parts = systemIdNoteParts(users[0].c, hold[0].c);
  return {
    systemId: SYSTEM_ACTOR.id,
    usersRows: users[0].c,
    holdEventRows: hold[0].c,
    eventsByAction: byAction.map(r => ({ actionCode: r.action_code, rows: r.c })),
    // 只在「首次打开写入参数之前」才有「独占」的含义：此时两项都应为 0。写入参数打开之后 hold 流水非 0 属正常，不是冲突，
    //   所以字段名带上时点；文本输出与 note 是同一份说明（codex 625 复看 LOW-4）。
    exclusiveBeforeFirstEnable: users[0].c === 0 && hold[0].c === 0,
    note: parts.join(''),
  };
}
// 系统 ID 核查的说明句（文本输出逐句打印，JSON 的 note 是同样几句连起来）
function systemIdNoteParts(usersRows, holdRows) {
  const parts = [];
  if (usersRows > 0) parts.push('告警：用户表里已有账号占用了系统 ID，须改用流水来源标记（方案 §六第 2 点）。');
  if (holdRows === 0) parts.push('系统 ID 名下 hold 流水为 0：首次打开写入参数前应为 0，符合。');
  else parts.push(`系统 ID 名下 hold 流水非 0（${holdRows} 行）：首次打开写入参数前出现 → 须改用流水来源标记（方案 §六第 2 点）；写入参数打开之后出现属正常（本功能自己写的暂缓流水），不是冲突。请对照写入参数是否已打开过。`);
  return parts;
}

async function runPrecheck(opts) {
  // 回滚目标不在已核对清单：整次运行报错、不出任何基线行（误填合法形状的别的提交号，不能让写死的旧版规则被当成那个版本的基线）
  if (opts.rollbackTarget && !ROLLBACK_RULES_VERIFIED_TARGETS.includes(opts.rollbackTarget)) {
    throw new Error(`回滚目标 ${opts.rollbackTarget} 不在已核对清单内（ROLLBACK_RULES_VERIFIED_TARGETS）：回滚基线里写死的旧版恢复规则只对清单内的提交核对过。请在场核对该提交的恢复端点谓词与 bug 暂缓来源后，把完整提交号加进清单再运行；本次不出任何基线行`);
  }
  const db = await openReadonly(opts.db);
  try {
    await dbRun(db, 'PRAGMA query_only = ON');
    const readAt = (await dbAll(db, "SELECT datetime('now','localtime') AS t"))[0].t;
    const snapshotAt = opts.now || readAt;
    const classified = await OH.classifyOverdue((sql, params) => dbAll(db, sql, params), snapshotAt);
    const describe = it => ({ id: it.id, type: it.type, status: it.status, entryAt: it.row.entry_created_at === undefined ? null : it.row.entry_created_at, ...(it.result.reason ? { reason: it.result.reason } : {}) });
    const byKey = key => classified.items.filter(it => (it.result.kind === 'exception' ? 'exception_' + it.result.exceptionKind : it.result.kind) === key).map(describe);
    return {
      readAt, snapshotAt, snapshotSource: opts.now ? '--now 指定' : '库当前时刻',
      // 库文件修改时间：脚本读取时刻不等于数据取自生产的时刻，副本的修改时间可作取副本时刻的参考（裁定 1）
      dbFileMtime: localDatetime(fs.statSync(opts.db).mtime),
      db: opts.db,
      total: classified.total,
      counts: classified.counts,
      willHold: byKey('will_hold'),
      exceptions: {
        fastRelease: byKey('exception_fast_release'),
        plannedRelease: byKey('exception_planned_release'),
        noValidRoster: byKey('exception_no_valid_roster'),
      },
      unlocatable: byKey('unlocatable'),
      systemIdCheck: await systemIdCheck(db),
      // 省略回滚目标：只做普通预查，基线不出（skipped:true、rows 为空）；给了且在清单内才出基线
      rollbackBaseline: opts.rollbackTarget
        ? { target: opts.rollbackTarget, skipped: false, rows: (await rollbackBaseline(db)).map(r => ({ ...r, rollbackTarget: opts.rollbackTarget })) }
        : { target: null, skipped: true, rows: [] },
    };
  } finally { await dbClose(db); }
}

function renderText(r) {
  const L = [];
  const list = items => items.length ? items.map(i => `#${i.id}（${i.type} / ${i.status}${i.entryAt ? ' / 进入 ' + i.entryAt : ''}${i.reason ? ' / ' + (UNLOCATABLE_LABEL[i.reason] || i.reason) : ''}）`).join('、') : '无';
  L.push('超期自动暂缓 · 上线前预查（只读）');
  L.push('说明：以下是按这份库副本的数据和下面的快照时刻得出的「预计名单」，不是实际提交名单；扫描写入时以锁内复核为准。');
  L.push(`数据读取时间：${r.readAt}（库当前时刻）`);
  L.push(`快照时刻：${r.snapshotAt}（${r.snapshotSource}）`);
  L.push('注意：快照时刻按运行本脚本这台机器的本地时区取；预查机与生产服务器时区不同时，用 --now 传生产本地时间，否则 08:00 边界附近的预计名单可能与生产扫描不同。');
  L.push(`库文件：${r.db}`);
  L.push(`库文件修改时间：${r.dbFileMtime}（副本文件修改时间，可作取副本时刻参考）`);
  L.push('');
  L.push(`== 三类计数（待验证 / 待上线共 ${r.total} 张；未到期 ${r.counts.not_due} 张不汇报）==`);
  L.push(`会暂缓：${r.counts.will_hold} 张　${list(r.willHold)}`);
  L.push(`例外：${r.counts.exception_total} 张（先行上线授权 ${r.counts.exception_fast_release} / 计划中批次 ${r.counts.exception_planned_release} / 无有效在册 ${r.counts.exception_no_valid_roster}）`);
  L.push(`  先行上线授权：${list(r.exceptions.fastRelease)}`);
  L.push(`  计划中批次：${list(r.exceptions.plannedRelease)}`);
  L.push(`  无有效在册：${list(r.exceptions.noValidRoster)}`);
  L.push(`无法定位：${r.counts.unlocatable} 张　${list(r.unlocatable)}`);
  L.push('');
  const s = r.systemIdCheck;
  L.push('== 系统 ID 核查 ==');
  L.push(`系统 ID：${s.systemId}`);
  L.push(`用户表中 id = 系统 ID 的行数：${s.usersRows}`);
  L.push(`操作人为系统 ID 的 hold 流水行数：${s.holdEventRows}`);
  L.push(`操作人为系统 ID 的流水按动作码：${s.eventsByAction.length ? s.eventsByAction.map(e => `${e.actionCode}=${e.rows}`).join('、') : '无'}`);
  for (const part of systemIdNoteParts(s.usersRows, s.holdEventRows)) L.push(part);
  L.push('');
  L.push('== 回滚基线（当前已暂缓的 bug 单中，旧版恢复会拒绝的）==');
  if (r.rollbackBaseline.skipped) L.push('未指定回滚目标，未出基线（需要时用 --rollback-target <40 位完整提交号>，且该提交号须在脚本里已核对的清单内）。');
  else L.push(`回滚目标提交：${r.rollbackBaseline.target}（在已核对清单内）`);
  if (!r.rollbackBaseline.skipped && !r.rollbackBaseline.rows.length) L.push('无');
  for (const row of r.rollbackBaseline.rows) {
    L.push(`单号 ${row.issueId}　旧版锚点 ID ${row.anchorId === null ? '（无）' : row.anchorId}　原因 ${REASON_LABEL[row.reason]}　回滚目标提交 ${row.rollbackTarget || '未指定'}`);
  }
  return L.join('\n');
}

async function main() {
  let opts;
  try { opts = parseArgs(process.argv.slice(2)); }
  catch (e) { console.error(e.message + '\n' + USAGE); process.exitCode = 2; return; }
  try {
    const result = await runPrecheck(opts);
    console.log(opts.json ? JSON.stringify(result, null, 2) : renderText(result));
  } catch (e) {
    console.error('预查失败：' + (e && e.message));
    process.exitCode = 1;
  }
}
if (require.main === module) main();
module.exports = { parseArgs, runPrecheck, renderText, rollbackBaseline, systemIdCheck, ROLLBACK_RULES_VERIFIED_TARGETS };

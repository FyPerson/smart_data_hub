/**
 * #252 线上异常状态 R1a：数据层验证（方案 20261212 v1.6 §7.1 / §7.2 / §7.3 / §7.5 / §6.4，R0 冻结矩阵 1.1–1.5）
 *
 * 用法：node scripts/verify-sys-online-fault-schema.js
 *
 * 覆盖：
 *   [A] 约束正反对照（真实 initSchema 建出的库，直接 INSERT 反例，断言被拒；再各给合法正例断言成功）
 *       异常轮 sys_issue_online_faults：seq>=1 / UNIQUE(issue_id,seq) / symptom 空白 / reported_on_behalf 0|1 /
 *         last_online_source_kind 三值 / outcome 四值 / 结案约束两个方向 / 取消必须有原因 /
 *         部分唯一索引（同单两条未结束被拒；一已结束一未结束成功；关掉后可再登记）
 *       表态 sys_issue_online_fault_statements：note 1..480（空白 / 481 拒，480 过）/ 撤回两列同空同非空 /
 *         UNIQUE(fault_id,user_id)（不带 WHERE：已撤回的行也占位）
 *       截图附件 sys_issue_online_fault_attachments：file_name UNIQUE / fault_id、issue_id NOT NULL 与正整数 / 文件大小
 *       sys_issues.fault_fix_count：NOT NULL DEFAULT 0 CHECK (>= 0)
 *       附件表另有四条 CHECK（issue_id / fault_id / uploaded_by 为正整数、file_size 为非负整数，均带 typeof = 'integer'）
 *         逐条直接写入反例（0、-1、1.5、'abc'），核对约束文本（codex 635 M-3）
 *   [A2] 必填列与主键（codex 635 M-2）：三张表必填 / 可空列清单按方案独立写出，逐列对 PRAGMA notnull；id 为 INTEGER
 *       PRIMARY KEY AUTOINCREMENT；issue_id / seq / fault_id / user_id / 附件 issue_id、fault_id 显式 NULL 反例
 *   [B] 旧库迁移：功能前的库（没有三张新表 / 没有 fault_fix_count / 没有审计六个新列）重新 initSchema 后补齐、
 *       存量行 fault_fix_count 回填 0、ALTER 补的 CHECK 仍然生效、重复启动幂等
 *   [C] 就绪核对（走真实 initSchema → runSysMigration，不在测试里重写判定逻辑）：
 *       正例：正常迁移就绪；重启幂等就绪；谓词写法的空白 / 大小写差异不误判；
 *         异常轮索引整个缺失（启动时 CREATE UNIQUE INDEX IF NOT EXISTS 补建后就绪）
 *       反例（都必须 readiness 未置位 + 写入口门 requireSysSchemaReady 返回 503）：
 *         ① 异常轮索引同名同列但谓词写错（WHERE outcome IS NOT NULL）
 *         ② 表态表没有表约束、另建同列但带 WHERE withdrawn_at IS NULL 的部分唯一索引
 *         ③ sys_issues 缺 fault_fix_count 列（迁移补列未生效的半成品态）
 *         以及：同名非部分唯一索引 / 多出谓词相反的同列唯一索引；表态表无任何唯一约束 / 唯一列序颠倒 /
 *         正确约束之外多出 UNIQUE(fault_id) / UNIQUE(user_id) / UNIQUE(user_id, fault_id)（codex 635 M-1；普通索引不误判）；
 *         三张新表各缺一个非索引关键列（codex 635 M-4）：错误同时点名表名与列名
 *   [D] 登记点：REQUIRED_TABLES / KEY_COLS / 删除审计列与脱敏列表
 *
 * 隔离：经 scripts/lib/test-env.js 先 ready()（永不连 3000、永不碰业务库）；被测库全部是进程私有临时目录
 *   （fs.mkdtempSync(os.tmpdir()/sys-of-schema-*)）里的 sqlite 文件，成功结束清理（unlinkSync / rmdirSync，不用 fs.rmSync），
 *   失败时保留现场并打印路径。
 */
'use strict';
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const testEnv = require('./lib/test-env');

let passed = 0;
const failures = [];
const ok = (msg) => { passed++; console.log(`  ✓ ${msg}`); };
const norm = (s) => String(s || '').replace(/\s+/g, ' ').trim();

let TMP_DIR = null;   // ready() 之后建（进程私有）
const noop = () => {};
const mwPass = (req, res, next) => (next ? next() : undefined);

// ───────────────────────── 库与模块装配 ─────────────────────────

/** 打开 sqlite 文件并装配真实 sys-iteration 模块（deps 同 verify-sys-c0-migration）。swallowAlter：吞掉匹配的 ALTER（模拟补列没生效的半成品态） */
function openCase(file, opts = {}) {
  const db = new sqlite3.Database(file);
  if (opts.swallowAlter) {
    const origRun = db.run;
    db.run = function (sql, ...args) {
      if (typeof sql === 'string' && opts.swallowAlter.test(sql)) {
        const cb = args.find(a => typeof a === 'function');
        if (cb) setImmediate(() => cb.call({}, null));
        return this;
      }
      return origRun.call(this, sql, ...args);
    };
  }
  const run = (sql, params = []) => new Promise((res, rej) => db.run(sql, params, function (e) { e ? rej(e) : res(this); }));
  const all = (sql, params = []) => new Promise((res, rej) => db.all(sql, params, (e, rows) => e ? rej(e) : res(rows)));
  const get = (sql, params = []) => new Promise((res, rej) => db.get(sql, params, (e, row) => e ? rej(e) : res(row)));
  const mod = require('../routes/sys-iteration')({
    logger: { info: noop, warn: noop, error: noop, debug: noop },
    db, dbRunAsync: run, dbGetAsync: get, dbAllAsync: all,
    authenticateToken: mwPass, requireAdmin: mwPass,
    ...require('./_sys-attach-test-deps'),
  });
  const close = () => new Promise((res, rej) => db.close(e => e ? rej(e) : res()));
  return { db, run, all, get, mod, I: mod._internals, close };
}

/** 等 readiness 落定：ready=true 立即返回；error 出现后再等一小会儿让 [F] 收口事务结束，避免关库时撞上它 */
async function settle(c) {
  const S = c.I.SYS_SCHEMA_STATE;
  for (let n = 0; n < 1000; n++) {
    if (S.ready) return { ready: true, error: S.error };
    if (S.error) { await new Promise(r => setTimeout(r, 300)); return { ready: !!S.ready, error: S.error }; }
    await new Promise(r => setTimeout(r, 10));
  }
  throw new Error('readiness 超时未落定（既未 ready 也无 error）');
}

/** 真实写入口门：requireSysSchemaReady 未就绪时 503，就绪时放行 */
function gateStatus(c) {
  let status = null, body = null, passedNext = false;
  const res = { status(code) { status = code; return this; }, json(b) { body = b; return this; } };
  c.I.requireSysSchemaReady({}, res, () => { passedNext = true; });
  return { status, body, passedNext };
}

let caseSeq = 0;
function newCaseFile(tag) { return path.join(TMP_DIR, `${String(++caseSeq).padStart(2, '0')}-${tag}.db`); }

/** 阶段 A：真实 initSchema 建库并就绪，返回连接（调用方做完预置后 close） */
async function bootFresh(file, opts) {
  const c = openCase(file, opts);
  c.mod.initSchema();
  const r = await settle(c);
  assert.strictEqual(r.ready, true, `阶段 A 应就绪，实得 error=${r.error}`);
  return c;
}

// ───────────────────────── INSERT 助手 ─────────────────────────

const FAULT_BASE = {
  issue_id: 1, seq: 1, reported_by: 7, reported_by_name: '张三', reported_on_behalf: 0, symptom: '登录后白屏',
  reported_at: '2026-12-12 10:00:00', last_release_id: null, last_release_no: null, last_release_kind: null,
  last_released_at: null, last_online_source_kind: 'release_publish',
  outcome: null, outcome_by: null, outcome_by_name: null, outcome_note: null, closed_at: null,
};
const CLOSED = { outcome_by: 1, outcome_by_name: '管理员', closed_at: '2026-12-12 11:00:00' };
const STMT_BASE = {
  fault_id: 1, issue_id: 1, user_id: 7, user_name: '张三', dev_assignee_id: 11, note: '已确认，是我这边的问题',
  created_at: '2026-12-12 10:30:00', withdrawn_at: null, withdrawn_reason: null,
};
const ATT_BASE = {
  issue_id: 1, fault_id: 1, file_name: 'of-1.png', original_name: '截图.png', file_size: 1024, mime_type: 'image/png',
  uploaded_by: 7, uploaded_by_name: '张三',
};

function insertSql(table, row) {
  const cols = Object.keys(row);
  return [`INSERT INTO ${table} (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(k => row[k])];
}
const insertFault = (c, over) => c.run(...insertSql('sys_issue_online_faults', { ...FAULT_BASE, ...over }));
const insertStmt = (c, over) => c.run(...insertSql('sys_issue_online_fault_statements', { ...STMT_BASE, ...over }));
const insertAtt = (c, over) => c.run(...insertSql('sys_issue_online_fault_attachments', { ...ATT_BASE, ...over }));

/** 反例：必须被拒，错误类别与（可选）约束文本片段都要对上——只判「报错」会把别的原因（NOT NULL / 拼写）误当成判红 */
async function mustReject(label, p, kind, fragment) {
  let err = null;
  try { await p; } catch (e) { err = e; }
  assert.ok(err, `[反例未被拒] ${label}`);
  const msg = norm(err.message);
  const re = { CHECK: /CHECK constraint failed/i, UNIQUE: /UNIQUE constraint failed/i, NOTNULL: /NOT NULL constraint failed/i }[kind];
  assert.ok(re.test(msg), `[反例被拒但类别不对] ${label}：期望 ${kind}，实得 ${msg}`);
  if (fragment) assert.ok(msg.includes(norm(fragment)), `[反例被拒但约束不对] ${label}：期望含「${fragment}」，实得 ${msg}`);
}
async function mustOk(label, p) {
  try { return await p; } catch (e) { assert.fail(`[正例被拒] ${label}：${e.message}`); }
}

// ───────────────────────── [A] 约束正反对照 ─────────────────────────

async function sectionConstraints() {
  const c = await bootFresh(newCaseFile('constraints'));
  try {
    // ── 异常轮 ──
    await mustOk('异常轮基线（未结束）', insertFault(c, { issue_id: 1, seq: 1 }));
    const dflt = await c.get(`SELECT reported_on_behalf FROM sys_issue_online_faults WHERE issue_id=1 AND seq=1`);
    assert.strictEqual(dflt.reported_on_behalf, 0);
    // reported_on_behalf 省略时默认 0
    await mustOk('reported_on_behalf 省略取默认 0', c.run(
      `INSERT INTO sys_issue_online_faults (issue_id, seq, reported_by, reported_by_name, symptom, reported_at, last_online_source_kind)
       VALUES (2, 1, 7, '张三', '白屏', '2026-12-12 10:00:00', 'unknown_legacy')`));
    assert.strictEqual((await c.get(`SELECT reported_on_behalf AS v FROM sys_issue_online_faults WHERE issue_id=2`)).v, 0);

    await mustReject('seq = 0', insertFault(c, { issue_id: 10, seq: 0 }), 'CHECK', 'seq >= 1');
    await mustReject('seq = -1', insertFault(c, { issue_id: 10, seq: -1 }), 'CHECK', 'seq >= 1');
    await mustOk('seq = 1 合法', insertFault(c, { issue_id: 10, seq: 1, ...CLOSED, outcome: 'voided' }));
    // UNIQUE(issue_id, seq)：用已结束行排除部分唯一索引的干扰，保证命中的是 (issue_id, seq) 这条
    await mustReject('同单同 seq 重复', insertFault(c, { issue_id: 10, seq: 1, ...CLOSED, outcome: 'voided' }), 'UNIQUE',
      'UNIQUE constraint failed: sys_issue_online_faults.issue_id, sys_issue_online_faults.seq');
    await mustOk('同单不同 seq 合法', insertFault(c, { issue_id: 10, seq: 2, ...CLOSED, outcome: 'voided' }));

    await mustReject('symptom 空串', insertFault(c, { issue_id: 11, symptom: '' }), 'CHECK', 'length(trim(symptom)) > 0');
    await mustReject('symptom 纯空白', insertFault(c, { issue_id: 11, symptom: '   ' }), 'CHECK', 'length(trim(symptom)) > 0');
    await mustReject('symptom NULL', insertFault(c, { issue_id: 11, symptom: null }), 'NOTNULL', 'symptom');
    await mustOk('symptom 有内容', insertFault(c, { issue_id: 11, symptom: '  页面报 500  ' }));

    await mustReject('reported_on_behalf = 2', insertFault(c, { issue_id: 12, reported_on_behalf: 2 }), 'CHECK', 'reported_on_behalf IN (0,1)');
    await mustReject('reported_on_behalf = -1', insertFault(c, { issue_id: 12, reported_on_behalf: -1 }), 'CHECK', 'reported_on_behalf IN (0,1)');
    await mustReject('reported_on_behalf NULL', insertFault(c, { issue_id: 12, reported_on_behalf: null }), 'NOTNULL', 'reported_on_behalf');
    await mustOk('reported_on_behalf = 1（管理员代办）', insertFault(c, { issue_id: 12, reported_on_behalf: 1 }));

    await mustReject('last_online_source_kind 非法值', insertFault(c, { issue_id: 13, last_online_source_kind: 'bogus' }), 'CHECK', 'last_online_source_kind IN');
    await mustReject('last_online_source_kind 空串', insertFault(c, { issue_id: 13, last_online_source_kind: '' }), 'CHECK', 'last_online_source_kind IN');
    await mustReject('last_online_source_kind NULL', insertFault(c, { issue_id: 13, last_online_source_kind: null }), 'NOTNULL', 'last_online_source_kind');
    let n = 20;
    for (const kind of ['release_publish', 'no_commit_acceptance', 'unknown_legacy']) {
      await mustOk(`last_online_source_kind = ${kind}`, insertFault(c, { issue_id: n++, last_online_source_kind: kind }));
    }

    await mustReject('outcome 非法值', insertFault(c, { issue_id: 14, outcome: 'bogus', ...CLOSED }), 'CHECK', "outcome IN ('cancelled','excluded','fix_started','voided')");
    // 结案约束两个方向（表约束文本里同时含 closed_at IS NULL 的第一支）
    const CLOSE_FRAG = 'outcome IS NULL AND closed_at IS NULL AND outcome_by IS NULL AND outcome_by_name IS NULL AND outcome_note IS NULL';
    await mustReject('outcome 非空但 closed_at 空', insertFault(c, { issue_id: 15, outcome: 'excluded', outcome_by: 1, outcome_by_name: '管理员', closed_at: null }), 'CHECK', CLOSE_FRAG);
    await mustReject('outcome 非空但 outcome_by 空', insertFault(c, { issue_id: 15, outcome: 'excluded', outcome_by: null, outcome_by_name: '管理员', closed_at: '2026-12-12 11:00:00' }), 'CHECK', CLOSE_FRAG);
    await mustReject('outcome 非空但 outcome_by_name 空', insertFault(c, { issue_id: 15, outcome: 'excluded', outcome_by: 1, outcome_by_name: null, closed_at: '2026-12-12 11:00:00' }), 'CHECK', CLOSE_FRAG);
    await mustReject('outcome 空但 outcome_by 非空', insertFault(c, { issue_id: 15, outcome: null, outcome_by: 1 }), 'CHECK', CLOSE_FRAG);
    await mustReject('outcome 空但 outcome_by_name 非空', insertFault(c, { issue_id: 15, outcome: null, outcome_by_name: '管理员' }), 'CHECK', CLOSE_FRAG);
    await mustReject('outcome 空但 closed_at 非空', insertFault(c, { issue_id: 15, outcome: null, closed_at: '2026-12-12 11:00:00' }), 'CHECK', CLOSE_FRAG);
    await mustReject('outcome 空但 outcome_note 非空', insertFault(c, { issue_id: 15, outcome: null, outcome_note: '随手写的' }), 'CHECK', CLOSE_FRAG);
    for (const [i, outcome] of ['excluded', 'fix_started', 'voided'].entries()) {
      await mustOk(`结案 ${outcome}（无备注）`, insertFault(c, { issue_id: 30 + i, outcome, ...CLOSED }));
    }
    await mustOk('结案 fix_started（带备注）', insertFault(c, { issue_id: 33, outcome: 'fix_started', outcome_note: '已开始修复', ...CLOSED }));

    // 取消必须有原因
    const CANCEL_FRAG = "outcome <> 'cancelled'";
    await mustReject('取消无原因（NULL）', insertFault(c, { issue_id: 16, outcome: 'cancelled', outcome_note: null, ...CLOSED }), 'CHECK', CANCEL_FRAG);
    await mustReject('取消原因纯空白', insertFault(c, { issue_id: 16, outcome: 'cancelled', outcome_note: '   ', ...CLOSED }), 'CHECK', CANCEL_FRAG);
    await mustOk('取消带原因', insertFault(c, { issue_id: 16, outcome: 'cancelled', outcome_note: '误报，已核实线上正常', ...CLOSED }));

    // 部分唯一索引：同单至多一轮未结束
    await mustOk('同单第一条未结束', insertFault(c, { issue_id: 40, seq: 1 }));
    await mustReject('同单第二条未结束', insertFault(c, { issue_id: 40, seq: 2 }), 'UNIQUE', 'UNIQUE constraint failed: sys_issue_online_faults.issue_id');
    await mustOk('同单一条已结束、一条未结束', insertFault(c, { issue_id: 41, seq: 1, outcome: 'cancelled', outcome_note: '误报', ...CLOSED }));
    await mustOk('  ↳ 紧接着登记第二轮（未结束）', insertFault(c, { issue_id: 41, seq: 2 }));
    await mustReject('  ↳ 再登记第三轮（仍有未结束）', insertFault(c, { issue_id: 41, seq: 3 }), 'UNIQUE');
    await mustOk('  ↳ 把未结束的那轮结案', c.run(`UPDATE sys_issue_online_faults SET outcome='excluded', outcome_by=1, outcome_by_name='管理员', closed_at='2026-12-12 12:00:00' WHERE issue_id=41 AND seq=2`));
    await mustOk('  ↳ 结案后可以登记第三轮', insertFault(c, { issue_id: 41, seq: 3 }));
    await mustOk('不同单各自一条未结束互不影响', insertFault(c, { issue_id: 42, seq: 1 }));
    ok('[A] 异常轮：seq / UNIQUE(issue_id,seq) / symptom / reported_on_behalf / 上线方式三值 / outcome 四值 / 结案约束两向 / 取消原因 / 部分唯一索引 全部正反成对');

    // ── 表态 ──
    await mustOk('表态基线', insertStmt(c, { fault_id: 1, user_id: 7 }));
    await mustReject('note 空串', insertStmt(c, { fault_id: 2, note: '' }), 'CHECK', 'length(trim(note)) BETWEEN 1 AND 480');
    // 注意：SQLite 的 trim() 只剥空格，不剥制表符 / 换行；DB 层 CHECK 只能拦「全空格」，全制表符 / 换行的 note 由端点按 JS trim 校验（方案 §4.3 / F1）。
    await mustReject('note 纯空白（空格）', insertStmt(c, { fault_id: 2, note: '     ' }), 'CHECK', 'length(trim(note)) BETWEEN 1 AND 480');
    await mustReject('note NULL', insertStmt(c, { fault_id: 2, note: null }), 'NOTNULL', 'note');
    await mustReject('note 481 字（ASCII）', insertStmt(c, { fault_id: 2, note: 'a'.repeat(481) }), 'CHECK', 'length(trim(note)) BETWEEN 1 AND 480');
    await mustReject('note 481 字（汉字）', insertStmt(c, { fault_id: 2, note: '字'.repeat(481) }), 'CHECK', 'length(trim(note)) BETWEEN 1 AND 480');
    await mustOk('note 480 字（ASCII）', insertStmt(c, { fault_id: 2, user_id: 7, note: 'a'.repeat(480) }));
    await mustOk('note 480 字（汉字）', insertStmt(c, { fault_id: 3, user_id: 7, note: '字'.repeat(480) }));
    await mustOk('note 1 字', insertStmt(c, { fault_id: 4, user_id: 7, note: '是' }));

    const WD_FRAG = 'withdrawn_at IS NULL AND withdrawn_reason IS NULL';
    await mustReject('只填 withdrawn_at', insertStmt(c, { fault_id: 5, withdrawn_at: '2026-12-12 11:00:00', withdrawn_reason: null }), 'CHECK', WD_FRAG);
    await mustReject('只填 withdrawn_reason', insertStmt(c, { fault_id: 5, withdrawn_at: null, withdrawn_reason: '改主意了' }), 'CHECK', WD_FRAG);
    await mustOk('两列都空', insertStmt(c, { fault_id: 5, user_id: 7 }));
    await mustOk('两列都填', insertStmt(c, { fault_id: 6, user_id: 7, withdrawn_at: '2026-12-12 11:00:00', withdrawn_reason: '改主意了' }));

    await mustReject('UNIQUE(fault_id,user_id) 重复', insertStmt(c, { fault_id: 1, user_id: 7 }), 'UNIQUE',
      'UNIQUE constraint failed: sys_issue_online_fault_statements.fault_id, sys_issue_online_fault_statements.user_id');
    await mustReject('UNIQUE 不带 WHERE：已撤回的旧行也占位', insertStmt(c, { fault_id: 6, user_id: 7 }), 'UNIQUE');
    await mustOk('同一人不同轮', insertStmt(c, { fault_id: 1, user_id: 8, user_name: '李四', dev_assignee_id: 12 }));
    await mustOk('同轮不同人', insertStmt(c, { fault_id: 7, user_id: 8, user_name: '李四', dev_assignee_id: 12 }));
    ok('[A] 表态：note 空 / 空白 / 481 拒，480 与 1 字过 + 撤回两列同空同非空 + UNIQUE(fault_id,user_id)（含已撤回行占位）正反成对');

    // ── 截图附件 ──
    await mustOk('附件基线', insertAtt(c, {}));
    const att = await c.get(`SELECT created_at FROM sys_issue_online_fault_attachments WHERE file_name='of-1.png'`);
    assert.ok(att && att.created_at, '附件 created_at 默认值');
    await mustReject('file_name 重复', insertAtt(c, { file_name: 'of-1.png' }), 'UNIQUE', 'sys_issue_online_fault_attachments.file_name');
    await mustReject('fault_id NULL', insertAtt(c, { file_name: 'of-2.png', fault_id: null }), 'NOTNULL', 'fault_id');
    await mustReject('issue_id NULL', insertAtt(c, { file_name: 'of-3.png', issue_id: null }), 'NOTNULL', 'issue_id');
    await mustReject('fault_id = 0', insertAtt(c, { file_name: 'of-4.png', fault_id: 0 }), 'CHECK');
    await mustReject('issue_id = 0', insertAtt(c, { file_name: 'of-5.png', issue_id: 0 }), 'CHECK');
    await mustReject('file_size 负数', insertAtt(c, { file_name: 'of-6.png', file_size: -1 }), 'CHECK');
    await mustOk('同一轮多张截图', insertAtt(c, { file_name: 'of-7.png' }));
    ok('[A] 截图附件：file_name UNIQUE / fault_id、issue_id NOT NULL 与正整数 / file_size >= 0 正反成对');

    // [codex 635 M-3] 附件表全部 CHECK（DDL 里共四条，每列 typeof = 'integer' 加数值下限）逐条直接写入反例，核对约束文本。
    //   INTEGER 亲和性会把 5 / '5' / 5.0 转成整数，所以反例只用转不成整数的值：小数 1.5、不可转换文本 'abc'。
    //   目的：删掉 typeof(...) = 'integer' 后（只剩 > 0 / >= 0）这些反例必须判红——1.5 > 0 为真、'abc' >= 0 在 SQLite 里也为真。
    const ATT_CHECKS = [
      ['issue_id', "typeof(issue_id) = 'integer' AND issue_id > 0", [0, -1, 1.5, 'abc']],
      ['fault_id', "typeof(fault_id) = 'integer' AND fault_id > 0", [0, -1, 1.5, 'abc']],
      ['uploaded_by', "typeof(uploaded_by) = 'integer' AND uploaded_by > 0", [0, -1, 1.5, 'abc']],
      ['file_size', "typeof(file_size) = 'integer' AND file_size >= 0", [-1, 1.5, 'abc']],
    ];
    let attSeq = 100;
    for (const [col, frag, bads] of ATT_CHECKS) {
      for (const v of bads) {
        await mustReject(`附件 ${col} = ${JSON.stringify(v)}`, insertAtt(c, { file_name: `of-chk-${attSeq++}.png`, [col]: v }), 'CHECK', frag);
      }
    }
    await mustOk('file_size = 0 是合法边界', insertAtt(c, { file_name: 'of-size0.png', file_size: 0 }));
    const size0 = await c.get(`SELECT file_size AS v, typeof(file_size) AS t FROM sys_issue_online_fault_attachments WHERE file_name='of-size0.png'`);
    assert.strictEqual(size0.t, 'integer');
    assert.strictEqual(size0.v, 0, `file_size = 0 的正例回读值应为 0（codex 636 L-2），实得 ${size0.v}`);
    await mustOk('uploaded_by = 1 / issue_id = 1 / fault_id = 1 合法下界', insertAtt(c, { file_name: 'of-min.png', uploaded_by: 1, issue_id: 1, fault_id: 1 }));
    const minRow = await c.get(`SELECT uploaded_by, issue_id, fault_id, typeof(uploaded_by) AS tu, typeof(issue_id) AS ti, typeof(fault_id) AS tf FROM sys_issue_online_fault_attachments WHERE file_name='of-min.png'`);
    assert.deepStrictEqual({ ...minRow }, { uploaded_by: 1, issue_id: 1, fault_id: 1, tu: 'integer', ti: 'integer', tf: 'integer' }, `正整数下界正例回读值应为 1（均为 integer），实得 ${JSON.stringify(minRow)}`);
    ok('[A] M-3 附件表四条 CHECK 逐条反例：issue_id / fault_id / uploaded_by 取 0、-1、1.5、\'abc\'，file_size 取 -1、1.5、\'abc\'，均被拒且约束文本对得上；file_size = 0 与各列最小合法值通过');

    // ── sys_issues.fault_fix_count ──
    await c.run(`INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('feature', '开发中', 't-of-fix-count', 'BMS', 1, 'admin')`);
    const row = await c.get(`SELECT id, fault_fix_count FROM sys_issues WHERE title='t-of-fix-count'`);
    assert.strictEqual(row.fault_fix_count, 0, 'fault_fix_count 默认 0');
    await mustReject('fault_fix_count = -1', c.run(`UPDATE sys_issues SET fault_fix_count = -1 WHERE id = ?`, [row.id]), 'CHECK', 'fault_fix_count >= 0');
    await mustReject('fault_fix_count NULL', c.run(`UPDATE sys_issues SET fault_fix_count = NULL WHERE id = ?`, [row.id]), 'NOTNULL', 'fault_fix_count');
    await mustReject('插入时 fault_fix_count 为负', c.run(
      `INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name, fault_fix_count) VALUES ('feature', '开发中', 't-of-neg', 'BMS', 1, 'admin', -3)`), 'CHECK', 'fault_fix_count >= 0');
    await mustOk('fault_fix_count = 3', c.run(`UPDATE sys_issues SET fault_fix_count = 3 WHERE id = ?`, [row.id]));
    assert.strictEqual((await c.get(`SELECT fault_fix_count AS v FROM sys_issues WHERE id=?`, [row.id])).v, 3);
    ok('[A] sys_issues.fault_fix_count：默认 0、负数 / NULL 被拒、非负可写');
  } finally {
    await c.close();
  }
}

// ───────────────────────── [B] 旧库迁移 ─────────────────────────

async function sectionMigration() {
  const file = newCaseFile('legacy-migration');
  const a = await bootFresh(file);
  await a.run(`INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('feature', '已上线', 't-legacy-1', 'BMS', 1, 'admin')`);
  await a.run(`INSERT INTO sys_issues (type, status, title, system_name, created_by, created_by_name) VALUES ('bug', '已上线', 't-legacy-2', 'BMS', 1, 'admin')`);
  // 模拟「功能上线前」的库：没有三张新表、没有 fault_fix_count、删除审计没有六个新列（审计表里先放一行存量）
  await a.run(`INSERT INTO sys_issue_delete_audit (issue_id, attachment_count, timeline_count, issue_json, timeline_json, attachments_json, dev_assignees_json, dev_commits_json, dev_events_json, release_snapshots_json, fast_release_executors_json, operator_id, operator_name, reason, deleted_at)
               VALUES (9001, 0, 0, '{}', '[]', '[]', '[]', '[]', '[]', '[]', '[]', 1, '管理员', '测试', '2026-12-01 00:00:00')`);
  for (const t of ['sys_issue_online_faults', 'sys_issue_online_fault_statements', 'sys_issue_online_fault_attachments']) await a.run(`DROP TABLE ${t}`);
  await a.run('ALTER TABLE sys_issues DROP COLUMN fault_fix_count');
  for (const col of ['online_fault_count', 'online_faults_json', 'online_fault_statement_count', 'online_fault_statements_json', 'online_fault_attachment_count', 'online_fault_attachments_json']) {
    await a.run(`ALTER TABLE sys_issue_delete_audit DROP COLUMN ${col}`);
  }
  const beforeIds = (await a.all(`SELECT id, title FROM sys_issues ORDER BY id`));
  await a.close();

  let migratedSnapshot = null;
  const b = openCase(file);
  try {
    b.mod.initSchema();
    const r = await settle(b);
    assert.strictEqual(r.ready, true, `旧库迁移后应就绪，实得 error=${r.error}`);
    const tables = (await b.all(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'sys_issue_online_fault%' ORDER BY name`)).map(x => x.name);
    assert.deepStrictEqual(tables, ['sys_issue_online_fault_attachments', 'sys_issue_online_fault_statements', 'sys_issue_online_faults']);
    assert.deepStrictEqual(await b.all(`SELECT id, title FROM sys_issues ORDER BY id`), beforeIds, '存量单据行不变');
    const fix = await b.all(`SELECT id, fault_fix_count FROM sys_issues ORDER BY id`);
    assert.ok(fix.length === 2 && fix.every(x => x.fault_fix_count === 0), `存量行 fault_fix_count 回填为 0，实得 ${JSON.stringify(fix)}`);
    const info = (await b.all(`PRAGMA table_info(sys_issues)`)).find(x => x.name === 'fault_fix_count');
    assert.deepStrictEqual({ type: info.type, notnull: info.notnull, dflt: info.dflt_value }, { type: 'INTEGER', notnull: 1, dflt: '0' });
    await mustReject('旧库补列后 CHECK 仍生效', b.run(`UPDATE sys_issues SET fault_fix_count = -1 WHERE id = ?`, [fix[0].id]), 'CHECK', 'fault_fix_count >= 0');
    const audit = await b.get(`SELECT online_fault_count, online_faults_json, online_fault_statement_count, online_fault_statements_json, online_fault_attachment_count, online_fault_attachments_json FROM sys_issue_delete_audit WHERE issue_id = 9001`);
    assert.deepStrictEqual(audit, { online_fault_count: 0, online_faults_json: '[]', online_fault_statement_count: 0, online_fault_statements_json: '[]', online_fault_attachment_count: 0, online_fault_attachments_json: '[]' }, '存量审计行取默认值');
    await mustOk('迁移后新表可写', insertFault(b, { issue_id: fix[0].id }));
    assert.strictEqual(gateStatus(b).passedNext, true);
    migratedSnapshot = await snapshotSchema(b);
    ok('[B] 旧库迁移：三张新表补建 + fault_fix_count 回填 0 且 CHECK 随列生效 + 审计六列带默认值补齐 + 存量行不变 + 就绪放行');
  } finally {
    await b.close();
  }

  // 重复启动幂等（第三次启动同一个库）
  const c = openCase(file);
  try {
    c.mod.initSchema();
    const r = await settle(c);
    assert.strictEqual(r.ready, true, `重启应就绪，实得 error=${r.error}`);
    assert.strictEqual((await c.all(`SELECT 1 FROM sys_issue_online_faults`)).length, 1, '重启不清数据');
    // codex 640 核查补强：结构不变——迁移完成后再启动一次，sqlite_master（含索引与建表语句原文）与迁移刚完成时逐项相同
    assert.ok(migratedSnapshot && migratedSnapshot.length > 0, '迁移后结构快照应已取得');
    assert.deepStrictEqual(await snapshotSchema(c), migratedSnapshot, '旧库迁移后重启：库结构（全部非内部结构对象）不应有任何变化');
    ok('[B] 重启幂等：再次 initSchema 仍就绪、已有异常轮数据不丢、库结构（全部非内部结构对象）与迁移刚完成时逐项相同');
  } finally {
    await c.close();
  }

  // 全新库初始化 + 同库连续重启两次（codex 640 核查补强）：全新库就绪、三张新表与 fault_fix_count 都在、两次重启都不报错且结构不变
  const freshFile = newCaseFile('fresh-restart-twice');
  const f0 = await bootFresh(freshFile);   // bootFresh 内已断言 settle 就绪
  let freshSnap;
  try {
    const tables = (await f0.all(`SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'sys_issue_online_fault%' ORDER BY name`)).map(x => x.name);
    assert.deepStrictEqual(tables, ['sys_issue_online_fault_attachments', 'sys_issue_online_fault_statements', 'sys_issue_online_faults'], '全新库三张新表齐全');
    assert.ok((await f0.all(`PRAGMA table_info(sys_issues)`)).some(x => x.name === 'fault_fix_count'), '全新库 sys_issues 带 fault_fix_count 列');
    freshSnap = await snapshotSchema(f0);
    assert.ok(freshSnap.length > 0);
  } finally {
    await f0.close();
  }
  for (const round of [1, 2]) {
    const f = openCase(freshFile);
    try {
      f.mod.initSchema();
      const r = await settle(f);
      assert.strictEqual(r.ready, true, `全新库第 ${round} 次重启应就绪，实得 error=${r.error}`);
      assert.deepStrictEqual(await snapshotSchema(f), freshSnap, `全新库第 ${round} 次重启：库结构不应有任何变化`);
    } finally {
      await f.close();
    }
  }
  ok('[B] 全新库初始化就绪（三张新表 + fault_fix_count 在）；同库连续重启两次均就绪、不报错、全部非内部结构对象逐项不变');
}

/** 库结构快照：全部非内部结构对象（类型 / 名 / 表名 / 建表或建索引语句原文），排序后可逐项比较 */
async function snapshotSchema(c) {
  return c.all(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT GLOB 'sqlite_*' ORDER BY type, name`);
}

// ───────────────────────── [C] 就绪核对 ─────────────────────────

/** 一条就绪反例：阶段 A 正常建库 → prepare 改坏 → 阶段 B 真实 initSchema 重新启动 → 断言未就绪 + 写入口 503 + 报错文本含期望片段 */
async function notReadyCase(tag, prepare, expectFragments, bOpts) {
  const file = newCaseFile(tag);
  const a = await bootFresh(file);
  await prepare(a);
  await a.close();
  const b = openCase(file, bOpts);
  try {
    b.mod.initSchema();
    const r = await settle(b);
    assert.strictEqual(r.ready, false, `[反例未判红] ${tag}：readiness 不应置位`);
    assert.ok(r.error, `[反例未判红] ${tag}：应有 error 说明哪一项不成立`);
    for (const f of expectFragments) assert.ok(r.error.includes(f), `[${tag}] 报错应点名「${f}」，实得：${r.error}`);
    const g = gateStatus(b);
    assert.strictEqual(g.status, 503, `[${tag}] 写入口应 503`);
    assert.strictEqual(g.passedNext, false, `[${tag}] 写入口不应放行`);
    assert.strictEqual(g.body.code, 'SYS_SCHEMA_NOT_READY');
    return r;
  } finally {
    await b.close();
  }
}

async function readyCase(tag, prepare) {
  const file = newCaseFile(tag);
  const a = await bootFresh(file);
  await prepare(a);
  await a.close();
  const b = openCase(file);
  try {
    b.mod.initSchema();
    const r = await settle(b);
    assert.strictEqual(r.ready, true, `[正例被判未就绪] ${tag}：${r.error}`);
    assert.strictEqual(gateStatus(b).passedNext, true);
  } finally {
    await b.close();
  }
}

const REBUILD_STATEMENTS_NO_UNIQUE = `CREATE TABLE sys_issue_online_fault_statements (
  id INTEGER PRIMARY KEY AUTOINCREMENT, fault_id INTEGER NOT NULL, issue_id INTEGER NOT NULL, user_id INTEGER NOT NULL,
  user_name TEXT NOT NULL, dev_assignee_id INTEGER NOT NULL, note TEXT NOT NULL, created_at DATETIME NOT NULL,
  withdrawn_at DATETIME, withdrawn_reason TEXT)`;

async function sectionReadiness() {
  // 正例：正常迁移就绪（阶段 A 已断言）；这里多补「谓词写法空白 / 大小写不同」「重启」不误判
  await readyCase('ready-restart', async () => {});
  await readyCase('ready-predicate-spelling', async (a) => {
    await a.run('DROP INDEX uq_sys_online_fault_open');
    await a.run(`CREATE UNIQUE INDEX uq_sys_online_fault_open ON sys_issue_online_faults(issue_id)
       where   outcome
          is   null`);
  });
  ok('[C] 正例：正常迁移 / 重启 / 谓词只差空白与大小写（where outcome\\n is null）都就绪，写入口放行');

  // [codex 635 M-1] 正常库里表态表实际生成的索引：核对「unique 的只有表约束那一条」，避免严格口径误伤合法库
  {
    const a0 = await bootFresh(newCaseFile('stmt-index-baseline'));
    try {
      const idxRows = await a0.all(`PRAGMA index_list('sys_issue_online_fault_statements')`);
      console.log(`  [M-1 取证] 正常库 PRAGMA index_list('sys_issue_online_fault_statements') = ${JSON.stringify(idxRows)}`);
      const uniq = idxRows.filter(r => Number(r.unique) === 1);
      assert.strictEqual(uniq.length, 1, `正常库表态表 unique 索引应恰 1 条，实得 ${JSON.stringify(uniq)}`);
      assert.strictEqual(Number(uniq[0].partial), 0, '该 unique 索引非部分索引');
      assert.strictEqual(uniq[0].origin, 'u', '该 unique 索引由表约束生成（origin=u）');
      const info = (await a0.all(`PRAGMA index_info('${uniq[0].name}')`)).sort((x, y) => x.seqno - y.seqno).map(x => x.name);
      assert.deepStrictEqual(info, ['fault_id', 'user_id'], '列序 [fault_id, user_id]');
      assert.strictEqual(idxRows.length, 1, `正常库表态表一共只有 1 条索引，实得 ${idxRows.length} 条`);
    } finally {
      await a0.close();
    }
    ok('[C] M-1 取证：正常库表态表 index_list 恰 1 条且为 unique、origin=u、非部分、列序 [fault_id, user_id]');
  }

  // 反例 ①：异常轮索引同名同列但谓词写错
  const r1 = await notReadyCase('bad-fault-index-predicate', async (a) => {
    await a.run('DROP INDEX uq_sys_online_fault_open');
    await a.run('CREATE UNIQUE INDEX uq_sys_online_fault_open ON sys_issue_online_faults(issue_id) WHERE outcome IS NOT NULL');
  }, ['sys_issue_online_faults', 'uq_sys_online_fault_open', 'outcome IS NULL']);
  ok(`[C] 反例①：异常轮索引同名同列、谓词写成 outcome IS NOT NULL → 未就绪 + 503（${norm(r1.error).slice(0, 80)}…）`);

  // 反例 ②：表态表没有表约束，另建同列但带 WHERE 的部分唯一索引
  const r2 = await notReadyCase('bad-statements-partial-unique', async (a) => {
    await a.run('DROP TABLE sys_issue_online_fault_statements');
    await a.run(REBUILD_STATEMENTS_NO_UNIQUE);
    await a.run('CREATE UNIQUE INDEX uq_stmt_active ON sys_issue_online_fault_statements(fault_id, user_id) WHERE withdrawn_at IS NULL');
  }, ['sys_issue_online_fault_statements', 'UNIQUE (fault_id, user_id)']);
  ok(`[C] 反例②：表态表同列唯一但带 WHERE withdrawn_at IS NULL（无表约束）→ 未就绪 + 503（${norm(r2.error).slice(0, 80)}…）`);

  // 反例 ③：sys_issues 缺 fault_fix_count（迁移补列没生效的半成品态：吞掉 ALTER，真实 [2] 关键列复查要拦住）
  const r3 = await notReadyCase('missing-fault-fix-count', async (a) => {
    await a.run('ALTER TABLE sys_issues DROP COLUMN fault_fix_count');
  }, ['sys_issues', 'fault_fix_count'], { swallowAlter: /^ALTER TABLE sys_issues ADD COLUMN fault_fix_count/ });
  ok(`[C] 反例③：sys_issues 缺 fault_fix_count 列 → 未就绪 + 503（${norm(r3.error).slice(0, 80)}）`);

  // 追加反例：索引结构的其余走样
  // 索引整个缺失不是反例：启动时 CREATE UNIQUE INDEX IF NOT EXISTS 会补建（自愈），就绪核对只拦「同名占位但结构走样」
  await readyCase('self-heal-missing-index', async (a) => {
    await a.run('DROP INDEX uq_sys_online_fault_open');
  });
  await notReadyCase('bad-fault-index-not-partial', async (a) => {
    await a.run('DROP INDEX uq_sys_online_fault_open');
    await a.run('CREATE UNIQUE INDEX uq_sys_online_fault_open ON sys_issue_online_faults(issue_id)');
  }, ['uq_sys_online_fault_open', '非部分索引']);
  await notReadyCase('bad-fault-index-extra-wrong-unique', async (a) => {
    // 正确的索引还在，另有一个同列但谓词相反的唯一索引：会误拦合法的已结束轮，也要判红
    await a.run('CREATE UNIQUE INDEX uq_extra_closed ON sys_issue_online_faults(issue_id) WHERE outcome IS NOT NULL');
  }, ['uq_extra_closed']);
  await notReadyCase('bad-statements-no-unique', async (a) => {
    await a.run('DROP TABLE sys_issue_online_fault_statements');
    await a.run(REBUILD_STATEMENTS_NO_UNIQUE);
  }, ['sys_issue_online_fault_statements', 'UNIQUE (fault_id, user_id)']);
  await notReadyCase('bad-statements-reversed-order', async (a) => {
    await a.run('DROP TABLE sys_issue_online_fault_statements');
    await a.run(REBUILD_STATEMENTS_NO_UNIQUE.replace('withdrawn_reason TEXT)', 'withdrawn_reason TEXT, UNIQUE (user_id, fault_id))'));
  }, ['sys_issue_online_fault_statements', 'UNIQUE (fault_id, user_id)']);

  // [codex 635 M-1] 表态表上多出的无条件唯一索引：正确的表约束还在，另有一条会误拦合法表态的唯一索引 → 未就绪 + 503
  const EXTRA_UNIQUE_CASES = [
    ['extra-unique-fault', 'uq_extra_stmt_fault', 'CREATE UNIQUE INDEX uq_extra_stmt_fault ON sys_issue_online_fault_statements(fault_id)'],
    ['extra-unique-user', 'uq_extra_stmt_user', 'CREATE UNIQUE INDEX uq_extra_stmt_user ON sys_issue_online_fault_statements(user_id)'],
    ['extra-unique-user-fault', 'uq_extra_stmt_user_fault', 'CREATE UNIQUE INDEX uq_extra_stmt_user_fault ON sys_issue_online_fault_statements(user_id, fault_id)'],
  ];
  for (const [tag, idxName, ddl] of EXTRA_UNIQUE_CASES) {
    await notReadyCase(`bad-statements-${tag}`, async (a) => { await a.run(ddl); },
      ['sys_issue_online_fault_statements', idxName, '多余的唯一索引']);
  }
  // [codex 636 M-1] 严格口径：unique 总数恰为 1 且那一条必须是表约束生成（origin='u'）。
  //   ① 保留表约束，另建「重复同序」的手工唯一索引（不拦合法数据，但属结构漂移）→ 未就绪
  //   ② 没有表约束，仅手工建了同列同序的非部分唯一索引（功能上等价，但约束本体丢了、origin='c'）→ 未就绪
  const rDup = await notReadyCase('bad-statements-dup-same-order', async (a) => {
    await a.run('CREATE UNIQUE INDEX uq_dup_stmt ON sys_issue_online_fault_statements(fault_id, user_id)');
  }, ['sys_issue_online_fault_statements', 'uq_dup_stmt', '多余的唯一索引']);
  assert.ok(rDup.error.includes('多出的表约束索引') === false && rDup.error.includes('origin=c'), `636 M-1 ①：重复同序手工索引应被点名为「不是表约束生成（origin=c）」，实得 ${rDup.error}`);
  const rManual = await notReadyCase('bad-statements-manual-unique-only', async (a) => {
    await a.run('DROP TABLE sys_issue_online_fault_statements');
    await a.run(REBUILD_STATEMENTS_NO_UNIQUE);
    await a.run('CREATE UNIQUE INDEX uq_manual_stmt ON sys_issue_online_fault_statements(fault_id, user_id)');
  }, ['sys_issue_online_fault_statements', 'UNIQUE (fault_id, user_id)', 'uq_manual_stmt']);
  assert.ok(rManual.error.includes('origin=c'), `636 M-1 ②：仅手工同列唯一索引应被点名为「不是表约束生成（origin=c）」，实得 ${rManual.error}`);
  ok('[C] 636 M-1：保留表约束 + 重复同序 uq_dup(fault_id, user_id) → 未就绪 + 503（点名 origin=c）；无表约束仅手工同列唯一索引 → 未就绪 + 503（点名 origin=c）');
  // [codex 638 M-1] 合格的唯一索引也必须恰 1 条：重建旧表，同时声明 UNIQUE(fault_id, user_id) 与 UNIQUE(fault_id COLLATE NOCASE, user_id)。
  //   两条都是表约束生成（origin='u'）、列名同为 [fault_id, user_id]、非部分——旧口径下都落进「合格」集合，
  //   既不算缺、也不进「多余」清单，会被判就绪。SQLite 对「同列同排序规则」的重复声明会合并成一条，
  //   所以第二条用 COLLATE NOCASE 才真的生成两个索引（下面先取证 index_list 确为 2 条 unique、origin 均为 u）。
  {
    const rDouble = await notReadyCase('bad-statements-double-table-constraint', async (a) => {
      await a.run('DROP TABLE sys_issue_online_fault_statements');
      await a.run(REBUILD_STATEMENTS_NO_UNIQUE.replace('withdrawn_reason TEXT)', 'withdrawn_reason TEXT, UNIQUE (fault_id, user_id), UNIQUE (fault_id COLLATE NOCASE, user_id))'));
      const idxRows = await a.all(`PRAGMA index_list('sys_issue_online_fault_statements')`);
      const uniq = idxRows.filter(r => Number(r.unique) === 1);
      console.log(`  [638 M-1 取证] 双表约束重建后 PRAGMA index_list = ${JSON.stringify(idxRows)}`);
      assert.strictEqual(uniq.length, 2, `638 M-1 前提：重建后应有 2 条 unique 索引（SQLite 未合并），实得 ${uniq.length}`);
      assert.ok(uniq.every(r => r.origin === 'u' && Number(r.partial) === 0), '638 M-1 前提：两条都是表约束生成、非部分');
    }, ['sys_issue_online_fault_statements', '必须恰 1 条']);
    ok(`[C] 638 M-1：表态表同时声明 UNIQUE(fault_id, user_id) 与 UNIQUE(fault_id COLLATE NOCASE, user_id)（两条 origin=u 的合格索引）→ 未就绪 + 503（${norm(rDouble.error).slice(0, 80)}…）`);
  }
  // 对照：同表上的普通（非唯一）索引不误伤
  await readyCase('ready-statements-plain-index', async (a) => {
    await a.run('CREATE INDEX idx_extra_stmt_user_plain ON sys_issue_online_fault_statements(user_id)');
  });
  ok('[C] M-1 表态表多余唯一索引：UNIQUE(fault_id) / UNIQUE(user_id) / UNIQUE(user_id, fault_id) 与正确表约束并存 → 都未就绪 + 503（点名表名、索引名）；普通非唯一索引不误判');

  // [codex 635 M-4] 逐表消费 KEY_COLS：索引与索引依赖列都在，只缺一个普通关键列（CREATE TABLE IF NOT EXISTS 不补列，缺列旧表保留到就绪复查）
  for (const [tbl, col] of [
    ['sys_issue_online_faults', 'reported_by_name'],
    ['sys_issue_online_fault_statements', 'user_name'],
    ['sys_issue_online_fault_attachments', 'uploaded_by_name'],
  ]) {
    const rr = await notReadyCase(`missing-key-col-${tbl}`, async (a) => {
      await a.run(`ALTER TABLE ${tbl} DROP COLUMN ${col}`);
    }, [tbl, col, '关键列缺失']);
    assert.ok(rr.error.startsWith(`${tbl} 关键列缺失：`), `M-4 ${tbl}：错误应来自 [2] 关键列复查（而非索引核对 / 迁移异常），实得 ${rr.error}`);
  }
  ok('[C] M-4 三张新表各缺一个非索引关键列（reported_by_name / user_name / uploaded_by_name，索引与索引依赖列都在）→ 未就绪 + 503，错误同时点名表名与列名');
  ok('[C] 其余走样：异常轮索引整个缺失 → 启动补建后就绪（自愈）；同名非部分索引 / 多出谓词相反的同列唯一索引；表态表无唯一约束 / 唯一列序颠倒 → 都未就绪 + 503');
}

// ───────────────────────── [A2] 必填列与主键（codex 635 M-2）─────────────────────────

// 三张表的必填 / 可空列清单：按方案 §7.1 / §7.2 / §6.4 独立写出（不从被测代码或 PRAGMA 结果反推）。
//   附件表方案 §6.4 只写「结构仿 sys_issue_hold_note_attachments」，必填口径取自该表（#208）：
//   issue_id / file_name / original_name / file_size / uploaded_by / uploaded_by_name / created_at 必填，mime_type 可空；
//   本表把「备注」换成 fault_id（必填），不带 status / removed_* 列。
const SPEC_COLS = {
  sys_issue_online_faults: {
    // §7.1 表：issue_id、seq、reported_by、reported_by_name、reported_on_behalf、symptom、reported_at、last_online_source_kind 为 NOT NULL
    required: ['issue_id', 'seq', 'reported_by', 'reported_by_name', 'reported_on_behalf', 'symptom', 'reported_at', 'last_online_source_kind'],
    // §7.1 表：last_release_* 四列「可空」；outcome 及结案四列、closed_at 由结案约束管理，列本身可空
    nullable: ['last_release_id', 'last_release_no', 'last_release_kind', 'last_released_at', 'outcome', 'outcome_by', 'outcome_by_name', 'outcome_note', 'closed_at'],
  },
  sys_issue_online_fault_statements: {
    // §7.2 表：fault_id、issue_id、user_id、user_name、dev_assignee_id、note、created_at 为 NOT NULL
    required: ['fault_id', 'issue_id', 'user_id', 'user_name', 'dev_assignee_id', 'note', 'created_at'],
    // §7.2 表：withdrawn_at、withdrawn_reason 可空（CHECK 管两者同空同非空）
    nullable: ['withdrawn_at', 'withdrawn_reason'],
  },
  sys_issue_online_fault_attachments: {
    required: ['issue_id', 'fault_id', 'file_name', 'original_name', 'file_size', 'uploaded_by', 'uploaded_by_name', 'created_at'],
    nullable: ['mime_type'],
  },
};

async function sectionRequiredColumns() {
  const c = await bootFresh(newCaseFile('required-cols'));
  try {
    for (const [tbl, spec] of Object.entries(SPEC_COLS)) {
      const info = await c.all(`PRAGMA table_info(${tbl})`);
      const byName = Object.fromEntries(info.map(x => [x.name, x]));
      // 清单与实际列集合逐个对上（多一列少一列都红），不靠被测代码的 KEY_COLS
      assert.deepStrictEqual(info.map(x => x.name).filter(n => n !== 'id').sort(), [...spec.required, ...spec.nullable].sort(), `${tbl} 列集合 = 方案清单（必填 + 可空）`);
      for (const col of spec.required) assert.strictEqual(byName[col].notnull, 1, `${tbl}.${col} 应 NOT NULL`);
      for (const col of spec.nullable) assert.strictEqual(byName[col].notnull, 0, `${tbl}.${col} 应可空`);
      // id：INTEGER PRIMARY KEY AUTOINCREMENT
      assert.strictEqual(byName.id.type, 'INTEGER', `${tbl}.id 类型应为 INTEGER`);
      assert.strictEqual(byName.id.pk, 1, `${tbl}.id 应是主键（pk=1）`);
      assert.strictEqual(info.filter(x => x.pk > 0).length, 1, `${tbl} 主键只有 id 一列`);
      const ddl = (await c.get(`SELECT sql FROM sqlite_master WHERE type='table' AND name=?`, [tbl])).sql;
      assert.ok(/\bid INTEGER PRIMARY KEY AUTOINCREMENT\b/i.test(ddl), `${tbl}.id 应为 INTEGER PRIMARY KEY AUTOINCREMENT`);
    }
    // 必填列显式 NULL 写入反例，核对报错全文含 NOT NULL constraint failed: <表>.<列>
    const nn = (tbl, col) => `NOT NULL constraint failed: ${tbl}.${col}`;
    await mustReject('异常轮 issue_id NULL', insertFault(c, { issue_id: null }), 'NOTNULL', nn('sys_issue_online_faults', 'issue_id'));
    await mustReject('异常轮 seq NULL', insertFault(c, { issue_id: 1, seq: null }), 'NOTNULL', nn('sys_issue_online_faults', 'seq'));
    await mustReject('表态 fault_id NULL', insertStmt(c, { fault_id: null }), 'NOTNULL', nn('sys_issue_online_fault_statements', 'fault_id'));
    await mustReject('表态 user_id NULL', insertStmt(c, { user_id: null }), 'NOTNULL', nn('sys_issue_online_fault_statements', 'user_id'));
    await mustReject('附件 issue_id NULL', insertAtt(c, { file_name: 'nn-1.png', issue_id: null }), 'NOTNULL', nn('sys_issue_online_fault_attachments', 'issue_id'));
    await mustReject('附件 fault_id NULL', insertAtt(c, { file_name: 'nn-2.png', fault_id: null }), 'NOTNULL', nn('sys_issue_online_fault_attachments', 'fault_id'));
    ok('[A2] M-2 三张表必填 / 可空列清单（独立按方案写出）逐列对 PRAGMA notnull；id 为 INTEGER 主键且 AUTOINCREMENT；issue_id / seq / fault_id / user_id / 附件 issue_id、fault_id 显式 NULL 写入被拒且报错含「NOT NULL constraint failed: 表.列」');
  } finally {
    await c.close();
  }
}

// ───────────────────────── [D] 登记点 ─────────────────────────

async function sectionRegistration() {
  const c = await bootFresh(newCaseFile('registration'));
  try {
    const I = c.I;
    for (const [tbl, keyCols] of [
      ['sys_issue_online_faults', I.SYS_ONLINE_FAULTS_KEY_COLS],
      ['sys_issue_online_fault_statements', I.SYS_ONLINE_FAULT_STATEMENTS_KEY_COLS],
      ['sys_issue_online_fault_attachments', I.SYS_ONLINE_FAULT_ATTACHMENTS_KEY_COLS]]) {
      assert.ok(I.SYS_REQUIRED_TABLES.includes(tbl), `${tbl} 必须在 SYS_REQUIRED_TABLES`);
      const cols = (await c.all(`PRAGMA table_info(${tbl})`)).map(x => x.name);
      assert.deepStrictEqual(cols.filter(x => x !== 'id').sort(), keyCols.slice().sort(), `${tbl} 关键列 = 全部非 id 列`);
      assert.strictEqual((await c.all(`PRAGMA foreign_key_list(${tbl})`)).length, 0, `${tbl} 不写外键`);
    }
    assert.ok(I.SYS_ISSUES_KEY_COLS.includes('fault_fix_count'));
    for (const col of ['online_fault_count', 'online_faults_json', 'online_fault_statement_count', 'online_fault_statements_json', 'online_fault_attachment_count', 'online_fault_attachments_json']) {
      assert.ok(I.SYS_DELETE_AUDIT_KEY_COLS.includes(col), `审计列 ${col} 进 SYS_DELETE_AUDIT_KEY_COLS`);
    }
    // 脱敏列表登记（常量未导出：读源码里数组字面量；匹配前把 CRLF 换成 LF）
    const src = fs.readFileSync(path.join(__dirname, '..', 'routes', 'sys-iteration', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
    const m = /const SYS_AUDIT_SNAPSHOT_JSON_COLS = \[([\s\S]*?)\];/.exec(src);
    assert.ok(m, '找到 SYS_AUDIT_SNAPSHOT_JSON_COLS 定义');
    for (const col of ['online_faults_json', 'online_fault_statements_json', 'online_fault_attachments_json']) {
      assert.ok(m[1].includes(`'${col}'`), `${col} 进脱敏列表 SYS_AUDIT_SNAPSHOT_JSON_COLS`);
    }
    // 审计行里新列取默认值（'[]' / 0）：脱敏函数对其不报错（列表 '[]' 可解析）
    ok('[D] 登记点：REQUIRED_TABLES 三张新表 + 整表全列锚点 + 零外键 + fault_fix_count 锚点 + 审计六列锚点 + 脱敏列表三列');
  } finally {
    await c.close();
  }
}

// ───────────────────────── 入口 ─────────────────────────

function cleanupTmp() {
  for (const f of fs.readdirSync(TMP_DIR)) fs.unlinkSync(path.join(TMP_DIR, f));
  fs.rmdirSync(TMP_DIR);
}

(async () => {
  await testEnv.ready();   // 先于任何库 / 文件 I/O：隔离实例就绪（永不回落 3000、永不指向业务库）
  TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-of-schema-'));
  let code = 0;
  try {
    await sectionConstraints();
    await sectionMigration();
    await sectionReadiness();
    await sectionRequiredColumns();
    await sectionRegistration();
  } catch (e) {
    failures.push(e);
    console.error(`\n[失败] ${e && e.message}\n${e && e.stack}`);
    code = 1;
  }
  try { await testEnv.teardown(); } catch (e) { console.error('teardown 失败：', e && e.message); code = 1; }
  if (code === 0) {
    try { cleanupTmp(); } catch (e) { console.error(`清理临时目录失败（保留现场）：${TMP_DIR} :: ${e && e.message}`); code = 1; }
  } else {
    console.error(`保留现场：${TMP_DIR}`);
  }
  if (code === 0) console.log(`\n[全部通过] ${passed}/${passed} ✓ 线上异常 R1a 数据层验证通过（约束正反对照 + 旧库迁移 + 就绪核对反例 + 登记点）`);
  testEnv.finish(code);
})().catch(async (e) => {
  console.error('verify-sys-online-fault-schema 启动失败：', e && e.stack || e);
  try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

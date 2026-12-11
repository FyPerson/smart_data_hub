/**
 * test-sys-effort-days-playwright.js — 工期对接测试与风险等级拆分 方案 v1.1 §3.2·C2 前端表单冒烟
 *
 * 循 test-sys-commit-cols-playwright.js 套件范式（直接 SQL 造夹具 + JWT 注入 + login.html 中继跳转 +
 * 外部 server:3000 + 真实 task_pool.db，全程不点击会真实外呼钉钉的按钮——本测试触达的
 * notifyEstimateToCreatorAndRequester 派发点本身也被 isAutoNotifyEnabled 恒 false 短路，不会真发）。
 *
 * 用法：node scripts/test-sys-effort-days-playwright.js
 * [#106 S4d-3] 经 scripts/lib/test-env.js 自起临时隔离实例（也可由 TEST_* 变量组指向已起好的隔离实例）；不再依赖 localhost:3000 / 业务库 task_pool.db / .env。
 *   造数：直连实例库插 1 张 sys_issues 单（标题 EF-工期表单冒烟-<时间戳>，唯一）+ 1 条 dev_assignees；收尾 3 条 DELETE 各自 try，失败再试一轮（共 2 轮，间隔 200ms），遗留计失败。
 *   动态取实例库里第一个 active admin / 第一个 active 普通用户（role=user）造 token，首跑核对快照库里这两类账号都存在。
 *
 * 覆盖：
 *   [EF-T1] 可行性评估弹窗出现「工期（人日）」数字输入项，feature 类型带必填星号 + step/min/max=0.5/0.5/365
 *   [EF-T2] 真实点击提交（不绕过 UI），弹窗关闭视为提交成功
 *   [EF-T3] 回显：详情抽屉「工期（人日）」kv 项显示刚提交的值
 *   [EF-T4] 全程无 console error
 */
'use strict';

const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

let BASE_URL = null;   // [#106 S4d-3] ready() 之后赋值：testEnv.env().baseUrl
let DB_PATH = null;    // [#106 S4d-3] ready() 之后赋值：testEnv.env().dbPath（实例库）

// [#106 S4d-3] 打开实例库：只读写已存在的实例库（OPEN_READWRITE，不带 OPEN_CREATE，路径不存在就报错而不是悄悄建空库），带打开回调转 Promise。
//   与 _test-fixture.js 的 openInstanceDb 同源，S4c 提交后可改用夹具导出
function openInstanceDb(dbPath) {
  return new Promise((resolve, reject) => {
    const d = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => (err ? reject(err) : resolve(d)));
  });
}
// 模块顶层不再 new Database(业务库)：改为 ready() 之后打开，收尾等 close 回调（照 test-sys-config-flow-playwright.js 范式）
let db = null;
const run = (sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const get = (sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));
const closeDb = () => new Promise((res, rej) => { if (!db) return res(); const d = db; db = null; d.close((e) => (e ? rej(e) : res())); });

let passed = 0, failed = 0;
let fatalError = null;
function must(cond, msg) {
  if (cond) { passed++; console.log('  ✅ ' + msg); return true; }
  failed++; console.log('  ❌ ' + msg); return false;
}

let RUN_TAG = null;         // [#106 S4d-3] 顶层只放纯声明（守卫 R5 / R6）：ready() 之后赋值
let FIXTURE_TITLE = null;
let seededIssueId = null;

(async () => {
  await testEnv.ready();   // 入口第一条有副作用的语句：自起隔离实例（或核对 TEST_* 变量组）
  BASE_URL = testEnv.env().baseUrl;
  DB_PATH = testEnv.env().dbPath;
  RUN_TAG = Date.now();
  FIXTURE_TITLE = `EF-工期表单冒烟-${RUN_TAG}`;
  let browser;
  try {
    db = await openInstanceDb(DB_PATH);
    // 动态查真实 active 账号（同 test-sys-commit-cols-playwright.js 惯例，不硬编码 id——本地库账号
    // 集合可能与生产不同，硬编码会让脚本换个环境就跑不动）。
    const admin = await get(`SELECT id, username, display_name, role FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id LIMIT 1`);
    if (!admin) throw new Error('库中无 active admin 用户，无法造 token');
    const devUser = await get(`SELECT id, username, display_name, role FROM users WHERE role = 'user' AND status = 'active' ORDER BY id LIMIT 1`);
    if (!devUser) throw new Error('库中无 active 普通用户（role=user），无法造 dev token');
    const devTok = await testEnv.signToken(devUser.id);   // [#106 S4d-3] 实例密钥签（原 jwt.sign + .env 的 JWT_SECRET）

    // 直接 SQL 造夹具：feature + 开发中 + needs_feasibility=1 + 已指派 devUser（在册·pending）。
    // 不经过建单/受理/指派全链路（本测试焦点在评估弹窗本身，非流转链路——同 mkIssue 系列既有做法）。
    const insIssue = await run(
      `INSERT INTO sys_issues (type, status, title, system_name, source, created_by, created_by_name,
              needs_feasibility, assigned_to, assigned_to_name, assigned_at, intake_required, oa_number)
       VALUES ('feature', '开发中', ?, 'BMS', '内部', ?, ?, 1, ?, ?, datetime('now','localtime'), 1, '2026080001')`,
      [FIXTURE_TITLE, admin.id, admin.display_name, devUser.id, devUser.display_name]
    );
    seededIssueId = insIssue.lastID;
    await run(
      `INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, is_primary, dev_status)
       VALUES (?, ?, ?, 1, 'pending')`,
      [seededIssueId, devUser.id, devUser.display_name]
    );

    browser = await chromium.launch({ headless: true });
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    // [#249] GET /sys-issues/intake-liaisons 是 admin-only 端点（requireAdmin）。页面初始化原先无条件预取它，dev 角色
    //   必得 403，本文件曾对这条 403 做「路径精确锚定 + 全部响应 403」的豁免（codex 269/270 L-1）；#249 起页面只在
    //   isAdmin() 时预取，dev 零请求、console 里也没有这条 403，豁免整段撤掉，改为导航前注册请求监听、按方法 + 路径计数。
    const SI_LIAISON_PATH = '/api/sys-issues/intake-liaisons';
    const liaisonReqs = [];   // GET + 路径恰为 intake-liaisons 的请求 URL
    const listReqs = [];      // GET /api/sys-issues 列表请求：证明初始化越过了预取点，零请求不是页面没跑起来
    page.on('request', req => {
      let p = null;
      try { p = new URL(req.url()).pathname; } catch (_) { return; }
      if (req.method() !== 'GET') return;
      if (p === SI_LIAISON_PATH) liaisonReqs.push(req.url());
      if (p === '/api/sys-issues') listReqs.push(req.url());
    });
    const consoleErrorsRaw = [];   // { text, url }
    page.on('console', m => {
      if (m.type() !== 'error') return;
      const loc = (typeof m.location === 'function') ? m.location() : null;
      consoleErrorsRaw.push({ text: m.text(), url: loc && loc.url });
    });
    page.on('pageerror', e => consoleErrorsRaw.push({ text: 'pageerror: ' + e.message, url: null }));
    page.on('dialog', d => d.accept());

    await page.goto(`${BASE_URL}/login.html`);
    await page.evaluate((t) => localStorage.setItem('token', t), devTok);
    await page.goto(`${BASE_URL}/Sys_Iteration.html`);
    await page.waitForLoadState('networkidle');
    must(page.url().includes('Sys_Iteration.html'), '前置：dev 打开系统迭代页（未被鉴权重定向）');

    await page.evaluate((id) => window.siOpenDrawer && window.siOpenDrawer(id), seededIssueId);
    await page.waitForTimeout(600);
    const titleOk = await page.evaluate(() => {
      const t = document.getElementById('siDTitle');
      return t ? t.textContent : '';
    });
    must(titleOk.includes(`#${seededIssueId}`), `前置：抽屉已切到 #${seededIssueId}（实得标题="${titleOk}"）`);

    // ── [EF-T1] 打开可行性评估弹窗，断言工期字段存在 + feature 必填星号 + step/min/max ──
    await page.click('#siDActions button:has-text("可行性评估")');
    await page.waitForSelector('#f_conclusion', { state: 'visible', timeout: 3000 });
    const effortFieldInfo = await page.evaluate(() => {
      const inp = document.getElementById('f_estimated_effort_days');
      if (!inp) return null;
      const group = inp.closest('.u-form-group');
      const label = group ? group.querySelector('label') : null;
      return {
        present: true,
        type: inp.type,
        step: inp.step,
        min: inp.min,
        max: inp.max,
        hasReqMark: !!(label && label.querySelector('.u-req')),
      };
    });
    must(!!effortFieldInfo && effortFieldInfo.present, '[EF-T1] 可行性评估弹窗出现「工期（人日）」输入框（#f_estimated_effort_days）');
    must(!!effortFieldInfo && effortFieldInfo.type === 'number', `[EF-T1] 工期输入框 type=number，实得 "${effortFieldInfo && effortFieldInfo.type}"`);
    must(!!effortFieldInfo && effortFieldInfo.step === '0.5' && effortFieldInfo.min === '0.5' && effortFieldInfo.max === '365',
      `[EF-T1] 工期输入框 step/min/max=0.5/0.5/365，实得 ${effortFieldInfo && JSON.stringify({ step: effortFieldInfo.step, min: effortFieldInfo.min, max: effortFieldInfo.max })}`);
    must(!!effortFieldInfo && effortFieldInfo.hasReqMark === true, '[EF-T1] feature 类型工期字段带必填星号（.u-req）');

    // ── [EF-T2] 填表并真实点击提交（不绕过 UI）──
    await page.fill('#f_requirement_confirm', 'Playwright 冒烟：已理解需求');
    await page.fill('#f_dev_estimated_at', '2099-12-31T10:00');
    await page.fill('#f_estimated_effort_days', '4.5');
    await page.click('#siMConfirm');
    await page.waitForTimeout(800);
    const modalClosed = await page.evaluate(() => !document.getElementById('siModalOverlay').classList.contains('open'));
    must(modalClosed, '[EF-T2] 点击提交后弹窗关闭（onConfirm 返回 true，提交成功）');

    // ── [EF-T3] 回显：详情抽屉「工期（人日）」kv 项显示刚提交的值 ──
    await page.waitForTimeout(400);   // siAfterAction 内 siOpenDrawer 重渲染留出时间
    const kvOf = async (label) => page.evaluate((lbl) => {
      const items = [...document.querySelectorAll('#siDBody .u-kv-item')];
      const item = items.find(el => {
        const l = el.querySelector('label');
        return l && l.textContent.trim() === lbl;
      });
      if (!item) return null;
      const v = item.querySelector('.v');
      return v ? v.textContent.trim() : null;
    }, label);
    const effortKv = await kvOf('工期（人日）');
    must(effortKv === '4.5', `[EF-T3] 详情抽屉「工期（人日）」kv 回显提交值，期望="4.5"，实得="${effortKv}"`);
    // 服务端落库交叉核对（不只信任前端展示层）
    const dbRow = await get('SELECT estimated_effort_days FROM sys_issues WHERE id = ?', [seededIssueId]);
    must(!!dbRow && Number(dbRow.estimated_effort_days) === 4.5, `[EF-T3] 服务端落库 estimated_effort_days=4.5，实得 ${dbRow && dbRow.estimated_effort_days}`);

    // ── [EF-T4] 全程无（非预期）console error ──
    // #249 前置断言（取代原「403 确实出现」）：dev 页列表请求已发出（初始化越过预取点）且 GET intake-liaisons 零请求。
    must(listReqs.length >= 1 && liaisonReqs.length === 0,
      `[EF-T4 前置] dev 打开系统迭代页全程零 GET intake-liaisons 请求，且页面初始化已发出列表请求（实得 列表请求=${listReqs.length}，intake-liaisons 请求=${liaisonReqs.length}）`);
    // 无任何路径豁免：全部 console error 计入。
    const consoleErrors = consoleErrorsRaw.map(e => e.text);
    must(consoleErrors.length === 0, `[EF-T4] 全程无非预期 console error，实得：${JSON.stringify(consoleErrors)}`);

    await ctx.close();
  } catch (e) {
    fatalError = e;
    failed++;
    console.error('[FATAL]', e && (e.stack || e));
  } finally {
    // [#106 S4d-3] 收尾各步独立 try：浏览器关闭失败不跳过夹具清理；清理 3 条 DELETE 各自 try，有失败整体再试一轮（共 2 轮，间隔 200ms）；任一遗留计失败
    if (browser) { try { await browser.close(); } catch (e) { must(false, `浏览器关闭失败：${e && e.message}`); } }
    let cleanupErrs = [];
    const safeDelete = async (sql, params, step) => {
      try { await run(sql, params); } catch (e) { cleanupErrs.push({ step, message: e && e.message }); }
    };
    let left = null;
    if (db) {
      for (let round = 0; round < 2; round++) {
        if (round > 0) await new Promise((r) => setTimeout(r, 200));
        cleanupErrs = [];
        if (seededIssueId) {
          await safeDelete('DELETE FROM sys_issue_dev_assignees WHERE issue_id = ?', [seededIssueId], 'dev_assignees');
          await safeDelete('DELETE FROM sys_issue_timeline WHERE issue_id = ?', [seededIssueId], 'timeline');
          await safeDelete('DELETE FROM sys_issues WHERE id = ?', [seededIssueId], 'issues');
        }
        try { left = await get(`SELECT COUNT(*) AS c FROM sys_issues WHERE title = ?`, [FIXTURE_TITLE]); } catch (e) { cleanupErrs.push({ step: 'left-count', message: e && e.message }); left = null; }
        if (cleanupErrs.length === 0 && left && left.c === 0) break;
      }
    } else if (seededIssueId) {
      cleanupErrs.push({ step: 'db-not-open', message: '实例库未打开，夹具无法清理' });
    }
    console.log(`\n  🧹 夹具已清理（残留 issue ${left ? left.c : '?'} 条，应为 0）`);
    must(cleanupErrs.length === 0, `夹具清理 SQL 全部无错误，实得 errs=${JSON.stringify(cleanupErrs)}`);
    must(!!left && left.c === 0, `夹具清理后 sys_issues 残留应为 0，实得 ${left ? left.c : '(查询失败)'}`);
    try { await closeDb(); } catch (e) { must(false, `关闭实例库失败：${e && e.message}`); }
  }
  try { await testEnv.teardown(); } catch (e) { must(false, `teardown（收掉自起实例）：${e && e.message}`); }
  console.log(`\n  合计 ${passed} PASS / ${failed} FAIL${fatalError ? '  ⚠️ FATAL：套件中途抛出未捕获异常，见上方完整堆栈' : ''}`);
  testEnv.finish(failed === 0 && !fatalError ? 0 : 1);   // 收尾：teardown 之后设退出码 + unref 兜底（不直接 process.exit：Node v24 / Windows 上 fetch 刚完成就 exit 会触发 libuv 断言）
})().catch(async (e) => {
  console.error('[顶层兜底] finally 段或未捕获 rejection：\n', e && (e.stack || e));
  try { await closeDb(); } catch (_) { /* 已在报错路径 */ }
  try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

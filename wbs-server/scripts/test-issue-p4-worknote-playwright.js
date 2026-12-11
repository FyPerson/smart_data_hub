/**
 * P4（标记我的开发完成 + 工作说明 work_note）— Playwright 端到端冒烟
 * 用法：node scripts/test-issue-p4-worknote-playwright.js
 * [#106 S4d-2] 经 scripts/lib/test-env.js 自起临时隔离实例（也可由 TEST_* 变量组指向已起好的隔离实例）；不再依赖 localhost:3000 / 业务库 / .env。
 *   造数：经 API 建 1 张 sys-issues 单（标题 P4冒烟单），收尾 DELETE 看状态码（200 / 404 算清掉，2 轮间隔 200ms），遗留计失败；入口 .catch 也会尽力清理。
 *   收口批：夹具标题带运行标记 RUN_TAG（[p4-<pid>-<时间戳>]），清理先按标记补查（建单后客户端没拿到编号也能清到）；建单助手校验状态码与正整数编号，不满足即抛错退 1。
 *   固定值：用户 id 1 admin / 19 / 9；intake_liaison_id 13（快照库里须存在对应对接人，首跑核对）。
 *
 * 测点（读侧全链：前端弹窗→后端落库→详情端补查→前端展示）：
 *   P1 按钮改名：操作区提交按钮文案=「标记我的开发完成」（非「提交」）
 *   P2 提交带 work_note → 后端落 payload_json → 详情端 dev_assignees[].work_note 返回 → 成员区「工作说明」块展示
 *   P3 多开发各自 work_note 不覆盖（两 dev 各提交不同说明·成员区各自展示）
 *   P4 弹窗说明含「仅标记你本人的开发项完成」
 *   P5 控制台无 JS 报错
 */
'use strict';
const sqlite3 = require('sqlite3').verbose();
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

let BASE = null;   // [#106 S4d-2] ready() 之后赋值：testEnv.env().baseUrl
let DB = null;     // [#106 S4d-2] ready() 之后赋值：testEnv.env().dbPath（实例库）
let RUN_TAG = null;   // [#106 S4d-2 收口批] ready() 之后赋值：[p4-<pid>-<时间戳>]，夹具标题带它；建单后客户端没拿到编号时，清理按标记补查
const ADMIN = 1, DEV_A = 19, DEV_B = 9;   // 示例用户B / 示例开发B

// [#106 S4d-2] 打开实例库：只读写已存在的实例库（OPEN_READWRITE，不带 OPEN_CREATE，路径不存在就报错而不是悄悄建空库），带打开回调转 Promise。
//   与 _test-fixture.js 的 openInstanceDb 同源（带打开回调、OPEN_READWRITE、不带 OPEN_CREATE）；本脚本只用 test-env、不引夹具，故保留本地副本
function openInstanceDb(dbPath) {
  return new Promise((resolve, reject) => {
    const db = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => (err ? reject(err) : resolve(db)));
  });
}
// close 等回调落定，关库错误不丢（语句错误优先）
async function dbGet(s, p) {
  const d = await openInstanceDb(DB);
  return new Promise((r, j) => { d.get(s, p, (e, x) => { d.close((ce) => { const err = e || ce; err ? j(err) : r(x); }); }); });
}
async function dbAll(s, p) {
  const d = await openInstanceDb(DB);
  return new Promise((r, j) => { d.all(s, p, (e, x) => { d.close((ce) => { const err = e || ce; err ? j(err) : r(x); }); }); });
}
// [#106 S4d-2] 令牌由 test-env 用实例密钥签（读实例库 users 行）；不再自读 .env / 业务库
async function sign(uid) { return testEnv.signToken(uid); }
async function api(tok, method, url, body) {
  const r = await fetch(BASE + url, { method, headers: { Authorization: 'Bearer ' + tok, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j; try { j = JSON.parse(t); } catch { j = { _raw: t.slice(0, 160) }; }
  return { status: r.status, j };
}
// [#106 S4d-2 收口批] 建单助手：状态码须为 200 / 201 且编号为正整数，不满足即抛错（原来编号 undefined 会被后面静默忽略）；服务端已落库而这里没拿到编号的，由 cleanupIssue 按 RUN_TAG 补查
async function createSysIssue(tok, body) {
  const c = await api(tok, 'POST', '/api/sys-issues', body);
  const id = c.j && c.j.id;
  if ((c.status !== 200 && c.status !== 201) || !Number.isInteger(id) || id <= 0) throw new Error(`建单失败 ${c.status} ${JSON.stringify(c.j)}`);
  return id;
}
let pass = 0, fail = 0;
function must(c, m) { if (c) { console.log('  ✅ ' + m); pass++; } else { console.log('  ❌ ' + m); fail++; } }

// [#249] GET /sys-issues/intake-liaisons 是 admin-only 端点（requireAdmin）。Sys_Iteration 初始化原先无条件预取它，
//   dev 角色必得 403，本文件曾对这条 403 做路径精确豁免；#249 起页面只在 isAdmin() 时预取：
//   dev 页（p1/p2）零 GET 请求、admin 页（p3）仍发出且 200，console 里不再有这条 403，豁免整段撤掉。
//   各页的请求记录挂在 page 实例上（gotoAs 在导航前注册监听），main() 末尾按页判定。
const SI_LIAISON_PATH = '/api/sys-issues/intake-liaisons';

async function gotoAs(browser, token, who) {
  const page = await browser.newPage();
  // FB-1（codex 140-A）：记账项 = { req（Request 对象）, url, seq }；响应 / 失败按 Request 对象逐条关联，不按 URL 归组；
  //   seq 是同页单调序号（本页所有 GET 请求共用一个计数器，每个 GET 都占号，只比相对顺序），用来断言 admin 的预取先于首个列表请求。
  let seq = 0;
  const respByReq = new Map();       // Request -> status
  const failedByReq = new Map();     // Request -> errorText
  const liaisonReqs = [];            // GET + 路径恰为 intake-liaisons 的请求（导航前注册，覆盖本页全程）
  const listReqs = [];               // GET /api/sys-issues 列表请求：证明初始化越过了预取点，零请求不是页面没跑起来
  page.on('request', req => {
    let p = null;
    try { p = new URL(req.url()).pathname; } catch (_) { return; }
    if (req.method() !== 'GET') return;
    const item = { req, url: req.url(), seq: ++seq };
    if (p === SI_LIAISON_PATH) liaisonReqs.push(item);
    if (p === '/api/sys-issues') listReqs.push(item);
  });
  page.on('response', r => { respByReq.set(r.request(), r.status()); });
  page.on('requestfailed', req => { failedByReq.set(req, (req.failure() || {}).errorText || 'failed'); });
  const consoleErrorsRaw = [];   // { text, url }（既有 50x 噪音过滤保留）
  page.on('console', m => {
    if (m.type() !== 'error') return;
    if (/Failed to load resource: the server responded with a status of 50[0-9]/.test(m.text())) return;
    const loc = (typeof m.location === 'function') ? m.location() : null;
    consoleErrorsRaw.push({ text: m.text(), url: loc && loc.url });
  });
  page.on('pageerror', e => consoleErrorsRaw.push({ text: 'pageerror: ' + e.message, url: null }));
  page.on('dialog', d => d.accept().catch(() => {}));
  await page.goto(`${BASE}/login.html`);
  await page.evaluate(t => localStorage.setItem('token', t), token);
  await page.goto(`${BASE}/Sys_Iteration.html`);
  await page.waitForLoadState('networkidle');
  await page.waitForTimeout(700);
  page._respByReq = respByReq;
  page._failedByReq = failedByReq;
  page._consoleErrorsRaw = consoleErrorsRaw;
  page._liaisonReqs = liaisonReqs;
  page._listReqs = listReqs;
  page._who = who;   // 'dev' | 'admin'
  return page;
}
async function openDrawer(page, id) { await page.evaluate(i => siOpenDrawer(i), id); await page.waitForTimeout(700); }

let issueId = null;
let adminTok = null;   // [#106 S4d-2] 提到模块级，供入口 .catch 里尽力清理用

/**
 * [#106 S4d-2] 清理造的 sys-issues 单：DELETE 看状态码（200 / 404 算清掉），失败再试一轮（共 2 轮，间隔 200ms）；
 * 清掉才把 issueId 置空（入口 .catch 里再调一次是幂等的）；返回 null = 已清，否则返回失败说明。原来不看状态码、抛错会中断收尾
 */
async function cleanupIssue() {
  // [#106 S4d-2 收口批] 待清集合 = 已登记的 issueId ∪ 按运行标记补查到的单（建单请求服务端已落库而客户端没拿到编号的）；补查失败计失败
  const ids = new Set();
  const errs = [];
  if (issueId) ids.add(issueId);
  if (RUN_TAG && DB) {
    try { for (const r of await dbAll(`SELECT id FROM sys_issues WHERE title LIKE '%' || ? || '%'`, [RUN_TAG])) ids.add(r.id); }
    catch (e) { errs.push(`按运行标记补查失败：${(e && e.message) || e}`); }
  }
  for (const id of ids) {
    let ok = false, lastErr = null;
    for (let round = 0; round < 2 && !ok; round++) {
      if (round > 0) await new Promise((r) => setTimeout(r, 200));
      try {
        const d = await api(adminTok, 'DELETE', `/api/sys-issues/${id}`, { reason: '自动化实测收尾清理（C2a 起 reason 必填）' });
        console.log(`  · 清理测试单 #${id}（${d.status}）`);
        // 成功 200（routes/sys-iteration/index.js:14080 `res.json({ ok: true, id })`）/ 不存在 404（:13953）；其余（400 / 409 / 503 / 500）一律算失败
        if (d.status === 200 || d.status === 404) ok = true;
        else lastErr = `HTTP ${d.status} ${JSON.stringify(d.j).slice(0, 120)}`;
      } catch (e) { lastErr = (e && e.message) || String(e); }
    }
    if (ok) { if (id === issueId) issueId = null; }   // 清掉才置空（入口 .catch 里再调一次是幂等的）
    else errs.push(`#${id}: ${lastErr}`);
  }
  return errs.length ? errs.join(' | ') : null;
}

async function main() {
  await testEnv.ready();   // 入口第一条有副作用的语句：自起隔离实例（或核对 TEST_* 变量组）
  BASE = testEnv.env().baseUrl;
  DB = testEnv.env().dbPath;
  RUN_TAG = `[p4-${process.pid}-${Date.now()}]`;
  adminTok = await sign(ADMIN);
  const devATok = await sign(DEV_A), devBTok = await sign(DEV_B);
  console.log('\n══════ P4 标记我的开发完成 + work_note 端到端冒烟 ══════');

  // 造数：变更流单 → schedule → assign 两开发(示例用户B+示例开发B) → 各自回填 estimate
  // [#106 S4d-2] 原 process.exit(1) 改 throw：入口 .catch 里 teardown 后以 1 退出
  issueId = await createSysIssue(adminTok, { intake_contract_version: 2, type: 'feature', title: 'P4冒烟单' + RUN_TAG, system_name: 'BMS', source: '内部', description: 'x', intake_liaison_id: 13 });
  // [C3 sweep 时发现的预置漂移·与本任务无关] 本脚本自建成后未跟"受理排期改造"（schedule 端点退场）
  // + OA 号前置校验两轮业务变更同步，按当前所有可跑通脚本的统一范式补齐：intake-accept → set-oa-number
  // → assign（不再走已退场的 schedule）。
  // [工期对接测试与风险等级拆分 方案 v1.1 §3.4·C5] feature 受理必带 risk_level（否则 400 RISK_LEVEL_REQUIRED）。
  await api(adminTok, 'POST', `/api/sys-issues/${issueId}/intake-accept`, { risk_level: '二级' });
  await api(adminTok, 'POST', `/api/sys-issues/${issueId}/set-oa-number`, { oa_number: '2026080001' });
  await api(adminTok, 'POST', `/api/sys-issues/${issueId}/assign`, { assigned_to: DEV_A, collaborator_ids: [DEV_B] });
  // [C3 sweep 时发现的预置漂移·与本任务无关] 原硬编码 '2026-08-0X' 已成日期炸弹（早于当前 assigned_at）
  // → 400 ESTIMATE_BEFORE_ASSIGN，改动态未来日期，同项目其余脚本 futureEst() 范式。
  const futureEst = (days) => { const d = new Date(Date.now() + days * 86400000); const p = n => String(n).padStart(2, '0'); return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} 10:00`; };
  await api(devATok, 'POST', `/api/sys-issues/${issueId}/estimate`, { dev_estimated_at: futureEst(30) });
  await api(devBTok, 'POST', `/api/sys-issues/${issueId}/estimate`, { dev_estimated_at: futureEst(31) });

  const browser = await chromium.launch();
  const allPages = [];   // p1/p2/p3 登记（P5 收口末尾按页判定：dev 页零请求、admin 页 200；console 全集不豁免任何 403）
  try {
    // ===== P1 按钮改名（示例用户B视角·开发中态本人有 submit 按钮）=====
    const p1 = await gotoAs(browser, devATok, 'dev');
    await openDrawer(p1, issueId);
    const actsTxt = await p1.evaluate(() => { const b = document.getElementById('siDActions'); return b ? b.innerText : ''; });
    must(/标记我的开发完成/.test(actsTxt), `P1 操作区按钮文案=「标记我的开发完成」（实际="${actsTxt.replace(/\s+/g, ' ').trim().slice(0, 50)}"）`);
    must(!/(^|\s)提交(\s|$)/.test(actsTxt.replace(/标记我的开发完成/g, '')), `P1b 无裸「提交」按钮（已改名）`);
    allPages.push(p1);
    await p1.close();

    // ===== P2/P4 示例用户B提交带 work_note =====
    const p2 = await gotoAs(browser, devATok, 'dev');
    await openDrawer(p2, issueId);
    // 打开提交弹窗
    await p2.evaluate(() => { siModalSubmit(siDetail.issue); });
    await p2.waitForTimeout(500);
    const modalHtml = await p2.evaluate(() => { const m = document.querySelector('.u-modal, .si-modal, [class*="modal"]'); return document.body.innerText; });
    must(/仅标记.*本人.*开发项完成|仅标记你本人/.test(modalHtml), `P4 弹窗含「仅标记你本人的开发项完成」说明`);
    const hasWorkNoteInput = await p2.evaluate(() => !!document.getElementById('siSubmitWorkNote'));
    must(hasWorkNoteInput, `P2a 弹窗含「工作说明」输入框（两模式共用）`);
    // 填 commit + work_note 提交（commit 记录改造 2026-07-19：commit 输入改为「前端组/后端组」分组多行·无固定 id·
    //   往前端组第一行输入，并触发 oninput 同步状态快照）
    await p2.evaluate(() => {
      const inp = document.querySelector('#siSubmitRows-frontend .si-commit-row input[type="text"]');
      inp.value = 'r-fe-001';
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      document.getElementById('siSubmitWorkNote').value = '示例用户B：重构了登录页组件';
      // [工期对接测试与风险等级拆分 方案 v1.1 §3.3·C3] 提交前确认双勾——不勾会被前端 onConfirm 拦截
      // （showToast 提示 + return false，POST /submit 请求根本不会发出），补勾选让浏览器驱动的真实
      // 提交链路走通（同 P4 work_note 场景一样走真实前端交互，非绕过 UI 直调 API）。
      document.getElementById('siSubmitSelfTested').checked = true;
      document.getElementById('siSubmitTestEnvDeployed').checked = true;
    });
    // 点弹窗确认（siModal 确认按钮）
    const [resp] = await Promise.all([
      p2.waitForResponse(r => /\/submit/.test(r.url()), { timeout: 8000 }).catch(() => null),
      p2.evaluate(() => { const b = document.getElementById('siMConfirm'); if (b) b.click(); }),   // siModal 确认按钮 id=siMConfirm
    ]);
    must(resp && resp.status() === 200, `P2b 示例用户B提交(带work_note) → 200（实际 ${resp && resp.status()}）`);
    allPages.push(p2);
    await p2.close();

    // 后端落库核对
    const ev = await dbGet(`SELECT json_extract(payload_json,'$.work_note') AS wn FROM sys_issue_dev_events WHERE issue_id=? AND action='submit' ORDER BY id DESC LIMIT 1`, [issueId]);
    must(ev && ev.wn === '示例用户B：重构了登录页组件', `P2c 后端 submit 事件 payload_json.work_note 落库正确（实际="${ev && ev.wn}"）`);

    // 详情端补查返回 work_note
    const detail = await api(adminTok, 'GET', `/api/sys-issues/${issueId}`);
    const devA = (detail.j.dev_assignees || []).find(d => Number(d.user_id) === DEV_A);
    must(devA && devA.work_note === '示例用户B：重构了登录页组件', `P2d 详情端 dev_assignees[示例用户B].work_note 回填正确（实际="${devA && devA.work_note}"）`);
    must(devA && !!devA.work_note_submitted_at, `P2e 详情端返回 work_note_submitted_at 时刻`);

    // ===== P3 示例开发B也提交不同 work_note（多开发不覆盖）=====
    const bres = await api(devBTok, 'POST', `/api/sys-issues/${issueId}/submit`, { mode: 'no_code', no_code_reason: '仅联调无代码', work_note: '示例开发B：联调验证通过', self_tested: true, test_env_deployed: true });
    must(bres.status === 200, `P3a 示例开发B提交(no_code+work_note) → 200（实际 ${bres.status}）`);
    const detail2 = await api(adminTok, 'GET', `/api/sys-issues/${issueId}`);
    const dA = (detail2.j.dev_assignees || []).find(d => Number(d.user_id) === DEV_A);
    const dB = (detail2.j.dev_assignees || []).find(d => Number(d.user_id) === DEV_B);
    must(dA && dA.work_note === '示例用户B：重构了登录页组件', `P3b 示例用户B work_note 未被示例开发B覆盖`);
    must(dB && dB.work_note === '示例开发B：联调验证通过', `P3c 示例开发B work_note 独立正确`);

    // ===== 成员区展示（admin 视角看两人工作说明块）=====
    const p3 = await gotoAs(browser, adminTok, 'admin');
    await openDrawer(p3, issueId);
    const memberSecHtml = await p3.evaluate(() => {
      const secs = [...document.querySelectorAll('.u-detail-section')];
      const s = secs.find(x => /开发成员/.test(x.innerText));
      return s ? s.innerHTML : '';
    });
    must(/工作说明/.test(memberSecHtml), `P3d 开发成员区含「工作说明」块`);
    must(/示例用户B：重构了登录页组件/.test(memberSecHtml) && /示例开发B：联调验证通过/.test(memberSecHtml), `P3e 成员区展示两人各自工作说明（不覆盖）`);
    allPages.push(p3);
    await p3.close();

    // ── [P5] 全程无（非预期）console error——p1/p2/p3 三页各自独立判定后再汇总 ──
    // ⚠️ 三页身份不同（p1/p2=devA，p3=admin），按页各自判定，不合并。
    // #249 前置断言（取代原「403 确实出现」）：dev 页——列表请求已发出（初始化越过预取点）且 GET intake-liaisons 零请求；
    //   admin 页——仍发出预取，每条预取请求各有自己的响应且都是 200，并且预取序号先于首个列表请求（FB-1）。
    const devPages = allPages.filter(p => p._who === 'dev');
    const adminPages = allPages.filter(p => p._who === 'admin');
    must(devPages.length === 2 && adminPages.length === 1, `P5 前置：dev 页 2 个、admin 页 1 个（实得 dev=${devPages.length}，admin=${adminPages.length}）`);
    must(devPages.every(p => p._listReqs.length >= 1 && p._liaisonReqs.length === 0),
      `P5 前置：dev 页零 GET intake-liaisons 请求，且页面初始化已发出列表请求（实得各 dev 页 列表请求/intake-liaisons 请求=${JSON.stringify(devPages.map(p => [p._listReqs.length, p._liaisonReqs.length]))}）`);
    // 单条请求的结局文案：状态码 / 请求失败(errorText) / 未响应——每条请求按自己的 Request 对象取，不按 URL 归组
    const reqOutcomeText = (p, i) => p._respByReq.has(i.req) ? `状态${p._respByReq.get(i.req)}` : p._failedByReq.has(i.req) ? `请求失败(${p._failedByReq.get(i.req)})` : '未响应';
    must(adminPages.every(p => p._liaisonReqs.length >= 1 && p._liaisonReqs.every(i => p._respByReq.get(i.req) === 200)),
      `P5 前置：admin 页仍发出 GET intake-liaisons，且每条请求各有自己的响应、全部 200（实得 逐条=${JSON.stringify(adminPages.map(p => p._liaisonReqs.map(i => `#${i.seq} ${reqOutcomeText(p, i)}`)))}）`);
    must(adminPages.every(p => p._liaisonReqs.length >= 1 && p._listReqs.length >= 1 && p._liaisonReqs[0].seq < p._listReqs[0].seq),
      `P5 前置：admin 页的预取发生在初始化阶段——首个 intake-liaisons 请求序号 < 首个列表请求序号（实得 ${JSON.stringify(adminPages.map(p => [p._liaisonReqs.length ? p._liaisonReqs[0].seq : null, p._listReqs.length ? p._listReqs[0].seq : null]))}）`);
    // 无任何路径豁免：各页 console error 全数计入。
    const allErrs = allPages.reduce((acc, p) => acc.concat(p._consoleErrorsRaw.map(e => e.text)), []);
    must(allErrs.length === 0, `P5 控制台无 JS 报错（${allErrs.length} 个${allErrs.length ? ': ' + allErrs.slice(0, 2).join(' | ') : ''}）`);
  } finally {
    try { await browser.close(); } catch (e) { must(false, `浏览器关闭失败：${e && e.message}`); }
    const keepId = issueId;
    const cleanupErr = await cleanupIssue();
    if (cleanupErr) must(false, `清理测试单 #${keepId} 失败（已重试 1 轮）：${cleanupErr}`);
  }
  try { await testEnv.teardown(); } catch (e) { must(false, `teardown（收掉自起实例）：${e && e.message}`); }
  console.log(`\n  合计 ${pass} PASS / ${fail} FAIL`);
  console.log(fail === 0 ? '  🎉 P4 端到端冒烟全部通过\n' : '  🚫 存在失败项\n');
  testEnv.finish(fail === 0 ? 0 : 1);   // 收尾：teardown 之后设退出码 + unref 兜底（不直接 process.exit：Node v24 / Windows 上 fetch 刚完成就 exit 会触发 libuv 断言）
}
main().catch(async (e) => {
  console.error('P4 冒烟异常:', e);
  try { await cleanupIssue(); } catch (_) { /* 已在报错路径，尽力清理 */ }
  try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
  process.exit(1);
});

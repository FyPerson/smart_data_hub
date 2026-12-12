/**
 * 超期自动暂缓（方案 v1.5）浏览器用例——方案第十二节第 19 条 + codex 627 M2 + C1「端到端用例」。
 *
 * 用法：node scripts/test-sys-overdue-hold-playwright.js
 * 前置：无服务前置——经 scripts/lib/test-env.js 自起临时隔离实例（也可由 TEST_* 变量组指向已起好的隔离实例）；永不回落 3000、不碰业务库。
 *   依赖实例库（本检出库的快照）里存在用户 id 1（管理员）/ 3（建单人）/ 8（有效在册开发）/ 12（旧式主处理人：主表 assigned_to，不在在册名单里；与 8 是不同账号）——首跑核对。
 *   批跑器（lib/test-batch.js:26、:40）会让所有 needsService 非 exclusive 的成员共用一个实例，且「成员不得假设库是干净的」：列表用例因此先在页面搜索框里按本轮运行标识
 *   （RUN_TAG，写在每张夹具单的标题里）搜索再定位，并等列表接口响应与搜索生效；清理时回查主表、流水、在册三张表都没有本轮单号的残留。
 *   失败截图写进 fs.mkdtempSync(os.tmpdir()/sys-overdue-hold-shots-*) 建的私有目录（第一次断言失败时才创建，保留供查阅；成功跑完不留目录）。
 *
 * 覆盖：
 *   S1 页面时钟固定（用 Playwright 的 page.clock.setFixedTime，不覆盖 Date 构造器；固定到 2030 年，与真实时钟脱钩，数据时间同在 2030 年）：
 *      备注写入后第 7 天不标红、第 8 天标红；未写备注（从暂缓记录起算）同样 7 / 8 天各一；跨午夜 23:59 与次日 00:01 天数加 1；
 *      锚点时间非法的单显示「备注天数无法计算」；列表行与详情头部各断言一次，同一张单两处文案相同；红 / 灰按渲染后的计算颜色断言。
 *   S2 恢复按钮矩阵（真实详情响应，不改页面状态；页面时钟同样固定，文案可逐字断言）：在册开发 × 自动 → 有；在册开发 × 手动 → 无；管理员 × 手动 → 有；管理员 × 自动（对照）→ 有；
 *      管理员 × 非暂缓 → 无；建单人（夹具给其一行已免除的在册记录，只为能打开详情）× 自动 → 有、× 手动 → 无；反向格：仅旧式主处理人（无有效在册资格）× 自动 → 无。
 *      恢复按钮在 #siDActions 内按精确名称取（getByRole button name='恢复' exact），有 = 恰 1 个且可见、无 = 0 个或不可见；每格核对详情响应是目标单、且响应里的 can_resume 与按钮一致；
 *      备注徽章断言节点唯一且可见后再核文案与颜色。
 *      建单人 × 自动那一格另外断言详情头部带「自动」标记与该单数据对应的备注天数文案（未写备注 → 「本轮未写备注 · 8 天」，固定时钟下第 8 天标红）。
 *   S3 端到端（C1 留下的用例；方案第 19 条主角是建单人，两条都做）：
 *      S3a 在册开发 × 自动暂缓单 → 点「恢复」→ 空原因被前端拦下（该单 /resume 请求数为 0，等「重启原因必填」提示出现再断言，不用固定延时）→ 填原因提交
 *          （先注册对该单 resume 响应的等待：响应 2xx、请求体 reason 等于填写值）→ 单据回到暂缓前状态、resume 流水恰 1 条且操作人是该开发、流水 summary 里的原因等于填写值
 *          → 刷新（等目标详情响应 + DOM 状态）后详情响应状态为待验证、can_resume=false、恢复按钮消失；
 *      S3b 建单人 × 另一张自动暂缓单 → 同一流程，resume 流水操作人是建单人。都经真实 server.js、真实 JWT 中间件、真实引擎。
 *   S4 恢复弹窗附件控件按角色渲染（C5 F1·C-2）：建单人 / 在册开发打开恢复弹窗没有选文件控件与「补充证据材料」标签（只有重启原因），管理员打开有。只开弹窗、不提交。
 *   全程 console error 与 403 响应清零断言（没有任何豁免：#249 之后非管理员打开详情不再请求 intake-liaisons）。
 *
 * 数据造法（说明）：自动暂缓单用直写造——测试实例由启动器固定 SDH_BACKGROUND_JOBS=off、超期扫描不排定（隔离默认），引擎的系统调用凭据又是模块私有 Symbol，
 *   测试进程拿不到，所以「真实路径造单」在浏览器套件里做不到；该路径由 verify-sys-overdue-hold.js 的进程内夹具覆盖（引擎 overdueHoldOne 真凭据写入）。
 *   直写的 hold 流水逐列照抄那边断言过的引擎产物形状（status_change / hold / 前置状态 = 真实来源 / 操作人 = 系统 ID 与名称「系统」/ 原因文案「待验证超过 7 天，系统自动暂缓」），
 *   且是该单最近一条改状态流水（锚点 A = 最近状态变化 B）。恢复（S3）走的是真实引擎，它按这些行判来源，直写形状不对时会得到「判断不了」而不是恢复成功。
 */
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

let BASE_URL = null;
let DB_PATH = null;
let SCREENSHOT_DIR = null;
let RUN_TAG = null;

const ADMIN_ID = 1;       // 管理员
const CREATOR_ID = 3;     // 建单人（非管理员）
const DEV_ID = 8;         // 有效在册开发（非管理员）
const PRIMARY_ID = 12;    // 旧式主处理人（主表 assigned_to）：与有效在册开发是不同账号，且不在在册名单里（C4 628 M4：避免「开发 × 自动 → 有」被主处理人资格误授权而继续通过）
const SYSTEM_ID = Number.MAX_SAFE_INTEGER;   // 与 routes/sys-iteration/expiry-sweep.js 的 SYSTEM_ACTOR.id 同值（verify-sys-overdue-hold.js 里对流水逐列核对过）

function openInstanceDb(dbPath) {
    return new Promise((resolve, reject) => {
        const d = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => (err ? reject(err) : resolve(d)));
    });
}
const dbGet = async (sql, params = []) => {
    const d = await openInstanceDb(DB_PATH);
    return new Promise((res, rej) => { d.get(sql, params, (e, row) => { d.close((ce) => { const err = e || ce; err ? rej(err) : res(row); }); }); });
};
const dbAll = async (sql, params = []) => {
    const d = await openInstanceDb(DB_PATH);
    return new Promise((res, rej) => { d.all(sql, params, (e, rows) => { d.close((ce) => { const err = e || ce; err ? rej(err) : res(rows); }); }); });
};
const dbRun = async (sql, params = []) => {
    const d = await openInstanceDb(DB_PATH);
    return new Promise((res, rej) => { d.run(sql, params, function (e) { const ctx = { lastID: this && this.lastID, changes: this && this.changes }; d.close((ce) => { const err = e || ce; err ? rej(err) : res(ctx); }); }); });
};

let pass = 0, fail = 0;
function must(cond, msg) { if (cond) { console.log('  ✅ ' + msg); pass++; } else { console.log('  ❌ ' + msg); fail++; } return cond; }
async function shotOnFail(page, cond, name, msg) {
    if (!must(cond, msg)) {
        try {
            // 第一次失败时才建目录（进程私有 mkdtemp），成功跑完不留目录；失败时保留供查阅
            if (!SCREENSHOT_DIR) SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-overdue-hold-shots-'));
            const p = path.join(SCREENSHOT_DIR, `overdue-hold-fail-${name}.png`);
            await page.screenshot({ path: p, fullPage: true });
            console.log(`     📸 失败截图: ${p}`);
        } catch (_) { /* 截图本身失败不影响主流程 */ }
    }
}

// 页面错误：不放过任何 console error / pageerror，也不放过任何 403 响应（C5 F1：#249 之后非管理员打开详情不再请求 intake-liaisons，
//   原先对「全部来自 intake-liaisons 的 403」的豁免已删；出现任何 403 都按错误计，并带上 URL 便于定位）。
function pageErrors(page) {
    const errs = (page._consoleErrors || []).slice();
    for (const u of (page._403Urls || [])) errs.push('403 响应：' + u);
    return errs;
}

// 新开一页：可先固定页面时钟（page.clock.setFixedTime：Date.now() / new Date() 恒返回该时刻，定时器照常走），再注入令牌。
//   不用 addInitScript 覆盖 Date：它要自己处理 Date 的各种构造与静态方法，容易漏；setFixedTime 由 Playwright 统一接管，跨导航保持。
async function openPage(browser, token, fixedAt) {
    const page = await browser.newPage({ viewport: { width: 1500, height: 950 } });
    const consoleErrors = [], forbiddenUrls = [];
    page.on('console', m => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', e => consoleErrors.push('pageerror: ' + e.message));
    page.on('response', r => { if (r.status() === 403) forbiddenUrls.push(r.url()); });
    page.on('dialog', d => d.accept());
    if (fixedAt) await page.clock.setFixedTime(fixedAt);
    await page.goto(`${BASE_URL}/login.html`);
    await page.evaluate((t) => { localStorage.setItem('token', t); }, token);
    page._consoleErrors = consoleErrors;
    page._403Urls = forbiddenUrls;
    return page;
}
// 该单详情接口的响应判定（GET /api/sys-issues/<id>，不含子路径）
const isDetailResponse = (id) => (r) => r.request().method() === 'GET' && new RegExp(`/api/sys-issues/${id}(\\?[^/]*)?$`).test(r.url());
// 打开详情：先注册对「目标单号详情响应」的等待再导航，返回该响应的 JSON（调用方据此核对 issue.id 与 can_resume），不用固定延时
async function gotoDetail(page, id) {
    const respP = page.waitForResponse(isDetailResponse(id), { timeout: 20000 });
    await page.goto(`${BASE_URL}/Sys_Iteration.html?issue=${id}`);
    const resp = await respP;
    const json = resp.status() === 200 ? await resp.json() : null;
    if (resp.status() !== 200) return { status: resp.status(), json: null };
    await page.waitForSelector('#siDMeta', { timeout: 15000 });
    await page.waitForFunction((n) => { const el = document.querySelector('#siDMeta'); return !!el && el.textContent.trim().length > 0 && typeof siDetail !== 'undefined' && siDetail && siDetail.issue && Number(siDetail.issue.id) === n; }, Number(id), { timeout: 15000 });
    return { status: resp.status(), json };
}
// 打开列表并按本轮运行标识搜索（页面已有的搜索框）：共享实例上别的套件的数据不会把目标行挤掉。
//   C4 629 L2 的核实结论：列表搜索不走接口——siLoadList（Sys_Iteration.html:2207-2228）一次取全量 GET /sys-issues（只带状态 / 系统 / 优先级等服务端筛选，不带搜索词），
//   搜索由 siDebounceSearch（:2025-2034，250 毫秒去抖后写 siActiveSearch）+ siMatchSearch（:2050-2060，标题 / 系统名 / 建单人 / 单号子串）在已加载数据上客户端过滤，
//   表格分页（sysIterationSorter 的 pageSize）同样在客户端。所以没有「带搜索词的列表响应」可等；改为：先等列表接口响应，再填搜索框，等 siActiveSearch 生效，
//   调用方再逐张等目标行可见（waitForListRows）。搜索词是本轮 RUN_TAG（写在每张夹具单标题末尾），命中的只有本套件造的单，行数远小于一页，不会被别的套件的数据挤到下一页。
//   不标 exclusive：批跑器只在「成员不能共享状态」时才需要独占（lib/test-batch.js:22 的用途说明），本套件的夹具已按本轮单号精确造 / 清，独占只会白多起一个实例。
async function gotoList(page) {
    const respP = page.waitForResponse((r) => r.request().method() === 'GET' && /\/api\/sys-issues\?/.test(r.url()) && r.status() === 200, { timeout: 20000 });
    await page.goto(`${BASE_URL}/Sys_Iteration.html`);
    await respP;
    await page.waitForSelector('#siFSearch', { timeout: 15000 });
    await page.fill('#siFSearch', String(RUN_TAG));
    await page.waitForFunction((t) => typeof siActiveSearch !== 'undefined' && siActiveSearch === t, String(RUN_TAG), { timeout: 10000 });
}
// 逐张等目标行在列表里可见（搜索生效之后；waitFor 超时即抛错，不是「找不到再断言」的静默路径）
async function waitForListRows(page, issues) {
    for (const issue of issues) await page.locator('tr', { hasText: issue.title }).first().waitFor({ state: 'visible', timeout: 15000 });
}
// 恢复按钮：只在操作区内按精确名称取（排除「恢复」之外含该二字的别的按钮），可见性单独断言
const resumeBtn = (page) => page.locator('#siDActions').getByRole('button', { name: '恢复', exact: true });
async function resumeState(page) { const l = resumeBtn(page); const count = await l.count(); return { count, visible: count > 0 ? await l.first().isVisible() : false }; }

// ── 造数 ───────────────────────────────────────────────────────────────
const createdIssueIds = [];
const pad = n => String(n).padStart(2, '0');
async function mkIssue({ title, status, createdBy = CREATOR_ID, createdByName = '建单人', assignedTo = PRIMARY_ID, assignedToName = '旧式主处理人' }) {
    const r = await dbRun(
        `INSERT INTO sys_issues (type, status, priority, title, description, system_name, source, created_by, created_by_name, assigned_to, assigned_to_name, intake_required)
         VALUES ('feature', ?, 'P2', ?, ?, 'BMS', '内部', ?, ?, ?, ?, 1)`,
        [status, title, `${title}｜超期暂缓浏览器用例-${RUN_TAG}`, createdBy, createdByName, assignedTo, assignedToName]
    );
    createdIssueIds.push(r.lastID);
    return r.lastID;
}
async function mkRoster(issueId, rows) {
    for (const [userId, name, devStatus] of rows) {
        await dbRun('INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, is_primary, dev_status) VALUES (?, ?, ?, 0, ?)', [issueId, userId, name, devStatus]);
    }
}
async function mkTimeline(issueId, { from, to, action, operatorId, operatorName, summary, at }) {
    await dbRun(
        `INSERT INTO sys_issue_timeline (issue_id, event_type, from_status, to_status, summary, action_code, operator_id, operator_name, created_at) VALUES (?, 'status_change', ?, ?, ?, ?, ?, ?, ?)`,
        [issueId, from, to, summary, action, operatorId, operatorName, at]);
}
async function mkNote(issueId, at, content) {
    await dbRun(
        `INSERT INTO sys_issue_timeline (issue_id, event_type, summary, action_code, ref_id, operator_id, operator_name, payload_json, created_at) VALUES (?, 'note', ?, 'hold_note', NULL, ?, '管理员', ?, ?)`,
        [issueId, content, ADMIN_ID, JSON.stringify({ note_date: at.slice(0, 10), content, added_attachments: [], removed_attachments: [] }), at]);
}
// 一张已暂缓的单：先有一条「进入待验证」的状态流水，再有暂缓流水（最近一条改状态流水 = 暂缓锚点）。
//   auto=true：系统自动暂缓（引擎产物形状）；auto=false：管理员手动暂缓。
async function mkHeld({ title, auto, anchorAt, notes = [] }) {
    const id = await mkIssue({ title: `${title}-${RUN_TAG}`, status: '已暂缓' });
    await mkRoster(id, [[DEV_ID, '开发', 'code_submitted'], [CREATOR_ID, '建单人', 'excused']]);
    await mkTimeline(id, { from: '开发中', to: '待验证', action: null, operatorId: ADMIN_ID, operatorName: '管理员', summary: '夹具：进入待验证', at: '2030-11-20 10:00:00' });
    await mkTimeline(id, auto
        ? { from: '待验证', to: '已暂缓', action: 'hold', operatorId: SYSTEM_ID, operatorName: '系统', summary: '待验证超过 7 天，系统自动暂缓', at: anchorAt }
        : { from: '待验证', to: '已暂缓', action: 'hold', operatorId: ADMIN_ID, operatorName: '管理员', summary: '管理员手动暂缓', at: anchorAt });
    for (const at of notes) await mkNote(id, at, `备注-${at}`);
    return { id, title: `${title}-${RUN_TAG}` };
}

async function actionButtons(page) { return page.locator('#siDActions button').allTextContents(); }
// 备注天数标签：取 .si-flag 里文案含「备注」的那一个（「自动」「已暂缓 N 天」等别的小标记不算），返回 { text, color } 或 null
//   C4 628 M4：同时返回节点个数与可见性——调用方（flagIs）断言目标节点唯一且可见，之后才核文案和颜色
async function noteFlag(scope) {
    const loc = scope.locator('.si-flag', { hasText: '备注' });
    const count = await loc.count();
    if (count === 0) return null;
    const first = loc.first();
    return { count, visible: await first.isVisible(), text: (await first.innerText()).replace(/\s+/g, ' ').trim(), color: await first.evaluate(el => getComputedStyle(el).color), cls: await first.getAttribute('class') };
}
const flagIs = (lf, text, color, cls) => !!lf && lf.count === 1 && lf.visible === true && lf.text === text && (color === undefined || lf.color === color) && (cls === undefined || (lf.cls || '').includes(cls));
const RED = 'rgb(185, 28, 28)', GRAY = 'rgb(100, 116, 139)';

async function main() {
    await testEnv.ready();
    BASE_URL = testEnv.env().baseUrl;
    DB_PATH = testEnv.env().dbPath;
    RUN_TAG = Date.now();
    const adminTok = await testEnv.signToken(ADMIN_ID);
    const creatorTok = await testEnv.signToken(CREATOR_ID);
    const devTok = await testEnv.signToken(DEV_ID);
    const primaryTok = await testEnv.signToken(PRIMARY_ID);
    console.log('\n══════ 超期自动暂缓 浏览器用例（方案第十二节第 19 条）══════');

    const browser = await chromium.launch();
    try {
        // ═══════════════════════════════════════════════════════════════
        // S1：备注天数（页面时钟固定）
        // ═══════════════════════════════════════════════════════════════
        console.log('\n── S1：备注天数——第 7 / 8 天边界、跨午夜、未写备注、无法计算，列表行与详情头部同文案 ──');
        const NOTE_AT = '2030-12-05 09:00:00', ANCHOR_AT = '2030-12-05 10:00:00';
        const N = await mkHeld({ title: 'S1-自动暂缓有备注', auto: true, anchorAt: '2030-12-01 10:00:00', notes: [NOTE_AT] });   // 起点 = 备注时间 12-05
        const A = await mkHeld({ title: 'S1-自动暂缓未写备注', auto: true, anchorAt: ANCHOR_AT });                               // 起点 = 暂缓记录 12-05
        const U = await mkHeld({ title: 'S1-自动暂缓锚点时间非法', auto: true, anchorAt: '2030-02-30 10:00:00' });                // 日历上不存在的日期 → 无法计算
        const points = [
            ['第 7 天（12-12 12:00）', new Date(2030, 11, 12, 12, 0, 0), 7],
            ['第 8 天（12-13 12:00）', new Date(2030, 11, 13, 12, 0, 0), 8],
            ['跨午夜前（12-12 23:59）', new Date(2030, 11, 12, 23, 59, 0), 7],
            ['跨午夜后（12-13 00:01）', new Date(2030, 11, 13, 0, 1, 0), 8],
        ];
        for (const [label, at, days] of points) {
            const page = await openPage(browser, adminTok, at);
            const key = `s1-${days}-${pad(at.getHours())}${pad(at.getMinutes())}`;
            await gotoList(page);
            await waitForListRows(page, [N, A, U]);   // 三张目标行都可见后再断言（不靠固定延时）
            if (days === 7 && at.getHours() === 12) {
                // 页面实际加载的源码片段（信息行，不是断言）：浏览器变异驱动据此核实页面加载的是变异后的源码，而不是缓存或磁盘上另一份
                const srcSeen = await page.evaluate(() => ({
                    threshold: (/days\s*>=?\s*7/.exec(siHoldNoteDaysHtml.toString()) || [''])[0],
                    resumeBranch: (/a === 'resume'\)?\s*\{[^}]*\}/.exec(siRenderActions.toString()) || [''])[0],
                }));
                console.log(`  [页面源码] siHoldNoteDaysHtml 阈值片段：${JSON.stringify(srcSeen.threshold)}；siRenderActions resume 分支：${JSON.stringify(srcSeen.resumeBranch)}`);
            }
            const year = await page.evaluate(() => new Date().getFullYear());
            const hhmm = await page.evaluate(() => { const d = new Date(); return d.getDate() + ' ' + d.getHours() + ':' + d.getMinutes(); });
            await shotOnFail(page, year === 2030 && hhmm === `${at.getDate()} ${at.getHours()}:${at.getMinutes()}`, `${key}-clock`, `${label}：页面时钟已固定到 ${at.getFullYear()}-${at.getMonth() + 1}-${at.getDate()} ${at.getHours()}:${pad(at.getMinutes())}（实得 ${year} / ${hhmm}）`);
            const want = { [N.id]: [`备注 ${days} 天前`, days > 7], [A.id]: [`本轮未写备注 · ${days} 天`, days > 7] };
            for (const [issue, [text, red]] of [[N, want[N.id]], [A, want[A.id]]]) {
                const row = page.locator('tr', { hasText: issue.title }).first();
                await shotOnFail(page, (await row.count()) > 0, `${key}-row-${issue.id}`, `${label}：列表里找得到「${issue.title}」`);
                const lf = await noteFlag(row);
                await shotOnFail(page, flagIs(lf, text, red ? RED : GRAY, red ? 'blocked' : 'unsched'), `${key}-list-${issue.id}`,
                    `${label}：列表行备注徽章唯一且可见，「${text}」${red ? '标红' : '不标红（灰）'}（实得 ${JSON.stringify(lf)}）`);
                // 「自动」标记同在
                const autoMark = await row.locator('.si-flag', { hasText: /^\s*自动\s*$/ }).count();
                await shotOnFail(page, autoMark === 1, `${key}-list-auto-${issue.id}`, `${label}：列表行带「自动」标记（实得 ${autoMark} 个）`);
            }
            // 无法计算：与时间点无关
            {
                const row = page.locator('tr', { hasText: U.title }).first();
                const lf = await noteFlag(row);
                await shotOnFail(page, flagIs(lf, '备注天数无法计算', GRAY), `${key}-list-unavailable`, `${label}：锚点时间非法的单，列表行徽章唯一且可见，显示「备注天数无法计算」且不标红（实得 ${JSON.stringify(lf)}）`);
            }
            // 详情头部：同一张单、同一份文案
            for (const [issue, [text, red]] of [[N, want[N.id]], [A, want[A.id]]]) {
                const dr = await gotoDetail(page, issue.id);
                await shotOnFail(page, dr.status === 200 && dr.json && Number(dr.json.issue.id) === issue.id, `${key}-detail-resp-${issue.id}`, `${label}：详情响应是目标单（id ${issue.id}，实得 ${dr.json && dr.json.issue && dr.json.issue.id}）`);
                const df = await noteFlag(page.locator('#siDMeta'));
                await shotOnFail(page, flagIs(df, text, red ? RED : GRAY), `${key}-detail-${issue.id}`, `${label}：详情头部徽章唯一且可见，「${text}」${red ? '标红' : '不标红（灰）'}，与列表行同文案（实得 ${JSON.stringify(df)}）`);
                const autoMark = await page.locator('#siDMeta .si-flag', { hasText: /^\s*自动\s*$/ }).count();
                await shotOnFail(page, autoMark === 1, `${key}-detail-auto-${issue.id}`, `${label}：详情头部带「自动」标记（实得 ${autoMark} 个）`);
            }
            {
                await gotoDetail(page, U.id);
                const df = await noteFlag(page.locator('#siDMeta'));
                await shotOnFail(page, flagIs(df, '备注天数无法计算'), `${key}-detail-unavailable`, `${label}：详情头部同样显示「备注天数无法计算」（实得 ${JSON.stringify(df)}）`);
            }
            await shotOnFail(page, pageErrors(page).length === 0, `${key}-console`, `${label}：无 console error（实得 ${JSON.stringify(pageErrors(page))}）`);
            await page.close();
        }

        // ═══════════════════════════════════════════════════════════════
        // S2：恢复按钮矩阵（真实详情响应）
        // ═══════════════════════════════════════════════════════════════
        console.log('\n── S2：恢复按钮矩阵（只看、不点） ──');
        const AUTO = await mkHeld({ title: 'S2-自动暂缓', auto: true, anchorAt: ANCHOR_AT });
        const MANUAL = await mkHeld({ title: 'S2-手动暂缓', auto: false, anchorAt: ANCHOR_AT });
        const ACTIVE = await mkIssue({ title: `S2-非暂缓-${RUN_TAG}`, status: '待验证' });
        await mkRoster(ACTIVE, [[DEV_ID, '开发', 'code_submitted'], [CREATOR_ID, '建单人', 'excused']]);
        await mkTimeline(ACTIVE, { from: '开发中', to: '待验证', action: null, operatorId: ADMIN_ID, operatorName: '管理员', summary: '夹具：进入待验证', at: '2030-12-01 10:00:00' });
        const matrix = [
            ['在册开发 × 自动暂缓单', devTok, AUTO.id, true],
            ['在册开发 × 手动暂缓单', devTok, MANUAL.id, false],
            ['管理员 × 手动暂缓单', adminTok, MANUAL.id, true],
            ['管理员 × 自动暂缓单（对照）', adminTok, AUTO.id, true],
            ['管理员 × 非暂缓单', adminTok, ACTIVE, false],
            ['建单人（已免除在册行）× 自动暂缓单', creatorTok, AUTO.id, true],
            ['建单人（已免除在册行）× 手动暂缓单', creatorTok, MANUAL.id, false],
            // C4 628 M4 反向格：只是旧式主处理人（主表 assigned_to）、不在在册名单里 → 自动暂缓单上没有「恢复」。
            //   证明「开发 × 自动 → 有」授权来自有效在册资格，而不是主处理人身份。
            ['仅旧式主处理人（无有效在册资格）× 自动暂缓单', primaryTok, AUTO.id, false],
        ];
        const S2_NOW = new Date(2030, 11, 13, 12, 0, 0);   // 固定页面时钟：自动暂缓单起点 12-05 10:00，到这一刻是第 8 天（红），文案可逐字断言
        for (const [label, tok, id, want] of matrix) {
            const who = tok === adminTok ? 'admin' : tok === devTok ? 'dev' : tok === primaryTok ? 'primary' : 'creator';
            const page = await openPage(browser, tok, S2_NOW);
            const dr = await gotoDetail(page, id);
            await shotOnFail(page, dr.status === 200 && !!dr.json && Number(dr.json.issue.id) === id, `s2-detail-resp-${id}-${who}`, `${label}：详情响应 200 且是目标单（id ${id}，实得 status ${dr.status}、issue.id ${dr.json && dr.json.issue && dr.json.issue.id}）`);
            if (dr.status !== 200) { await page.close(); continue; }
            const meta = (await page.locator('#siDMeta').innerText()).replace(/\s+/g, ' ');
            const btns = await actionButtons(page);
            const rs = await resumeState(page);
            // 先证明页面确实渲染出来了（头部有状态文案；操作区非空时才有「看不到按钮 = 被过滤」的意义；开发 / 建单人看手动暂缓单时操作区可以只剩别的按钮，由头部证明页面在）
            const loaded = meta.length > 0 && (id === ACTIVE ? /待验收/.test(meta) : /已暂缓/.test(meta));   // 待验证状态在页面上的显示名是「待验收」
            await shotOnFail(page, loaded, `s2-loaded-${id}-${who}`, `${label}：详情页已渲染（头部：${meta.slice(0, 80)}）`);
            if (id === ACTIVE) await shotOnFail(page, btns.length > 0, `s2-nonempty-${id}`, `${label}：操作区非空（${JSON.stringify(btns)}），「看不到恢复」不是页面没渲染`);
            if (want) await shotOnFail(page, rs.count === 1 && rs.visible, `s2-has-resume-${id}-${who}`, `${label} → 有「恢复」按钮（操作区内精确名称恰 1 个且可见；实得 ${JSON.stringify(rs)}，按钮 ${JSON.stringify(btns)}）`);
            else await shotOnFail(page, rs.count === 0 || !rs.visible, `s2-no-resume-${id}-${who}`, `${label} → 无「恢复」按钮（精确名称 0 个或不可见；实得 ${JSON.stringify(rs)}，按钮 ${JSON.stringify(btns)}）`);
            await shotOnFail(page, dr.json.issue.can_resume === want, `s2-can-resume-${id}-${who}`, `${label}：详情响应 can_resume 为 ${want}（实得 ${dr.json.issue.can_resume}），与按钮一致`);
            await shotOnFail(page, pageErrors(page).length === 0, `s2-console-${id}-${who}`, `${label}：无 console error（实得 ${JSON.stringify(pageErrors(page))}）`);
            await page.close();
        }
        // 方案第 19 条主角是建单人：建单人 × 自动暂缓单，详情头部有「自动」标记与该单对应的备注天数文案（未写备注：从暂缓记录 12-05 10:00 起算，12-13 12:00 是第 8 天，标红）
        {
            const page = await openPage(browser, creatorTok, S2_NOW);
            const dr = await gotoDetail(page, AUTO.id);
            await shotOnFail(page, dr.status === 200 && dr.json && Number(dr.json.issue.id) === AUTO.id, 's2-creator-auto-resp', `建单人 × 自动暂缓单：详情响应是目标单（id ${AUTO.id}）`);
            const autoMarkLoc = page.locator('#siDMeta .si-flag', { hasText: /^\s*自动\s*$/ });
            const autoMark = await autoMarkLoc.count();
            const nf = await noteFlag(page.locator('#siDMeta'));
            await shotOnFail(page, autoMark === 1 && await autoMarkLoc.first().isVisible(), 's2-creator-auto-mark', `建单人 × 自动暂缓单：详情头部「自动」标记唯一且可见（实得 ${autoMark} 个）`);
            await shotOnFail(page, flagIs(nf, '本轮未写备注 · 8 天', RED, 'blocked'), 's2-creator-auto-note',
                `建单人 × 自动暂缓单：详情头部备注徽章唯一且可见，文案「本轮未写备注 · 8 天」标红（实得 ${JSON.stringify(nf)}）`);
            await page.close();
        }

        // ═══════════════════════════════════════════════════════════════
        // S3：端到端——自动暂缓单 → 点「恢复」→ 空原因被拦 → 填原因提交 → 回到暂缓前状态（真实 server、真实 JWT 中间件、真实引擎）
        //   S3a 在册开发；S3b 建单人（方案第 19 条主角）。
        // ═══════════════════════════════════════════════════════════════
        const restoreFlow = async (tag, who, tok, whoId, issue) => {
            console.log(`\n── ${tag}：端到端：${who}恢复自动暂缓单 ──`);
            const page = await openPage(browser, tok, null);
            // C4 628 M3：监听该单的 resume 请求（空原因不得发出请求）；有效提交用对准确 resume 响应的等待，不用固定延时
            const isResumeReq = (u) => new RegExp(`/api/sys-issues/${issue.id}/resume(\\?|$)`).test(u);
            let resumeReqCount = 0;
            page.on('request', (rq) => { if (rq.method() === 'POST' && isResumeReq(rq.url())) resumeReqCount++; });
            const dr = await gotoDetail(page, issue.id);
            await shotOnFail(page, dr.status === 200 && dr.json && Number(dr.json.issue.id) === issue.id && dr.json.issue.can_resume === true, `${tag}-detail-resp`, `${who}：详情响应是目标单且 can_resume=true`);
            const rs0 = await resumeState(page);
            await shotOnFail(page, rs0.count === 1 && rs0.visible, `${tag}-has-resume`, `${who}在自动暂缓单上看得到「恢复」（精确名称恰 1 个且可见；实得 ${JSON.stringify(rs0)}）`);
            await resumeBtn(page).click();
            await page.waitForSelector('#siModalOverlay.open', { timeout: 5000 });
            await page.click('#siMConfirm');   // 原因留空 → 被前端必填拦住：弹出「重启原因必填」提示，不发请求，弹窗保持
            await page.getByText('重启原因必填').first().waitFor({ state: 'visible', timeout: 5000 });
            await shotOnFail(page, resumeReqCount === 0, `${tag}-no-request`, `原因留空点确定：该单 /resume 请求数为 0（实得 ${resumeReqCount}），前端已拦下`);
            await shotOnFail(page, (await page.locator('#siModalOverlay.open').count()) === 1, `${tag}-reason-required`, '恢复原因留空点确定 → 弹窗仍打开（必填拦截）');
            const beforeRow = await dbGet('SELECT status FROM sys_issues WHERE id=?', [issue.id]);
            await shotOnFail(page, beforeRow.status === '已暂缓', `${tag}-still-held`, `留空提交后单据仍是已暂缓（实得 ${beforeRow.status}）`);
            const reasonText = `${who}恢复-${RUN_TAG}`;
            await page.fill('#f_reason', reasonText);
            const respP = page.waitForResponse((r) => r.request().method() === 'POST' && isResumeReq(r.url()), { timeout: 20000 });
            await page.click('#siMConfirm');
            const resumeResp = await respP;
            let sentBody = null; try { sentBody = JSON.parse(resumeResp.request().postData() || 'null'); } catch (_) { /* 非 JSON 视为不符 */ }
            await shotOnFail(page, resumeResp.status() >= 200 && resumeResp.status() < 300, `${tag}-resp-2xx`, `恢复响应 2xx（实得 ${resumeResp.status()}）`);
            await shotOnFail(page, !!sentBody && sentBody.reason === reasonText && resumeReqCount === 1, `${tag}-req-reason`, `恢复请求体里的 reason 等于填写值，且整个流程只发出 1 次恢复请求（实得 ${JSON.stringify(sentBody)}，请求数 ${resumeReqCount}）`);
            const after = await dbGet('SELECT status FROM sys_issues WHERE id=?', [issue.id]);
            await shotOnFail(page, after.status === '待验证', `${tag}-status`, `提交后单据回到暂缓前状态「待验证」（实得 ${after.status}）`);
            const tl = await dbAll(`SELECT * FROM sys_issue_timeline WHERE issue_id=? AND action_code='resume' ORDER BY id`, [issue.id]);
            await shotOnFail(page, tl.length === 1 && tl[0].from_status === '已暂缓' && tl[0].to_status === '待验证' && Number(tl[0].operator_id) === whoId, `${tag}-timeline`,
                `恢复流水恰一条：已暂缓 → 待验证，操作人是${who}本人（id ${whoId}）（实得 ${JSON.stringify(tl.map(r => [r.from_status, r.to_status, r.operator_id]))}）`);
            await shotOnFail(page, tl.length === 1 && tl[0].summary === `恢复到「待验证」｜原因：${reasonText}`, `${tag}-timeline-reason`,
                `恢复流水 summary 记录的原因（「恢复到「待验证」｜原因：…」）等于填写值（实得 summary=${tl[0] && tl[0].summary}）`);
            // C4 629 L1：先等页面自己把「提交后的状态」走完——弹窗关闭、页面里该单状态已更新、恢复按钮消失——再在主动刷新之前核该单恢复请求总数恰为 1
            //   （没有这一步，刷新会掐掉可能还在路上的重复提交，请求数断言就失去意义）。
            await page.waitForSelector('#siModalOverlay.open', { state: 'detached', timeout: 15000 });   // 选择器带 .open：类去掉即「不再匹配」
            await page.waitForFunction((n) => typeof siDetail !== 'undefined' && siDetail && siDetail.issue && Number(siDetail.issue.id) === n && siDetail.issue.status !== '已暂缓', Number(issue.id), { timeout: 15000 });
            await resumeBtn(page).waitFor({ state: 'detached', timeout: 15000 });
            await shotOnFail(page, resumeReqCount === 1, `${tag}-req-total-before-reload`, `恢复成功、弹窗关闭、页面状态已更新之后（尚未刷新）：该单 /resume 请求总数恰为 1（实得 ${resumeReqCount}）`);
            // 刷新：等目标详情响应 + DOM 状态，不用固定延时
            const reloadRespP = page.waitForResponse(isDetailResponse(issue.id), { timeout: 20000 });
            await page.reload();
            const reloadResp = await reloadRespP;
            await page.waitForFunction((n) => typeof siDetail !== 'undefined' && siDetail && siDetail.issue && Number(siDetail.issue.id) === n && siDetail.issue.status !== '已暂缓', Number(issue.id), { timeout: 15000 });
            const reloadJson = await reloadResp.json();
            const detail = await page.locator('#siDMeta').innerText();
            const rs1 = await resumeState(page);
            await shotOnFail(page, reloadJson.issue.status === '待验证' && reloadJson.issue.can_resume === false && !/已暂缓/.test(detail) && /待验收/.test(detail) && rs1.count === 0, `${tag}-ui-refreshed`,
                `刷新页面后：详情响应状态待验证、can_resume=false；头部不再是已暂缓、恢复按钮消失（头部：${detail.replace(/\s+/g, ' ').slice(0, 80)}；按钮 ${JSON.stringify(rs1)}）`);
            await shotOnFail(page, pageErrors(page).length === 0, `${tag}-console`, `${tag} 无 console error（实得 ${JSON.stringify(pageErrors(page))}）`);
            await page.close();
        };
        const E2E_DEV = await mkHeld({ title: 'S3a-自动暂缓待开发恢复', auto: true, anchorAt: ANCHOR_AT });
        await restoreFlow('S3a', '在册开发', devTok, DEV_ID, E2E_DEV);
        const E2E_CREATOR = await mkHeld({ title: 'S3b-自动暂缓待建单人恢复', auto: true, anchorAt: ANCHOR_AT });
        await restoreFlow('S3b', '建单人', creatorTok, CREATOR_ID, E2E_CREATOR);

        // ═══════════════════════════════════════════════════════════════
        // S4（C5 F1·C-2）：恢复弹窗的「补充证据材料」只给协调人（管理员 ∨ 本单对接人）——spec 附件上传后端只许协调人（POST /sys-issues/:id/attachments 的 isCoordinator），
        //   建单人 / 在册开发（超期自动暂缓起也能恢复）选了附件必然上传失败，所以他们的弹窗只有「重启原因」，不渲染选文件控件；管理员弹窗里有。只开弹窗、不提交。
        // ═══════════════════════════════════════════════════════════════
        console.log('\n── S4：恢复弹窗附件控件按角色渲染（只开弹窗、不提交） ──');
        for (const [who, tok, whoKey, wantPicker] of [['建单人', creatorTok, 'creator', false], ['在册开发', devTok, 'dev', false], ['管理员', adminTok, 'admin', true]]) {
            const page = await openPage(browser, tok, null);
            const dr = await gotoDetail(page, AUTO.id);
            await shotOnFail(page, dr.status === 200 && dr.json && Number(dr.json.issue.id) === AUTO.id && dr.json.issue.can_resume === true, `s4-${whoKey}-detail`, `${who}：详情响应是目标自动暂缓单且 can_resume=true（弹窗才打得开）`);
            if (whoKey === 'creator') {
                // 页面实际加载的源码片段（信息行，不是断言）：浏览器变异驱动据此核实页面加载的是变异后的源码
                const seen = await page.evaluate(() => (/const canUploadSpec = [^;]*;/.exec(siModalResume.toString()) || [''])[0]);
                console.log(`  [页面源码·S4] siModalResume 附件判定：${JSON.stringify(seen)}`);
            }
            await resumeBtn(page).click();
            await page.waitForSelector('#siModalOverlay.open', { timeout: 5000 });
            const reasonVisible = await page.locator('#f_reason').isVisible();
            const pickerCount = await page.locator('#siPickerInput_resume-spec').count();
            const labelCount = await page.getByText('补充证据材料').count();
            await shotOnFail(page, reasonVisible, `s4-${whoKey}-reason`, `${who}：恢复弹窗里有可见的「重启原因」输入框`);
            await shotOnFail(page, wantPicker ? (pickerCount === 1 && labelCount === 1) : (pickerCount === 0 && labelCount === 0), `s4-${whoKey}-picker`,
                `${who}：恢复弹窗里${wantPicker ? '有' : '没有'}选文件控件与「补充证据材料」标签（实得 选文件控件 ${pickerCount} 个、标签 ${labelCount} 处）`);
            await shotOnFail(page, pageErrors(page).length === 0, `s4-${whoKey}-console`, `${who}：S4 无 console error / 403（实得 ${JSON.stringify(pageErrors(page))}）`);
            await page.close();
        }
    } finally {
        try { await browser.close(); } catch (e) { must(false, `浏览器关闭失败：${e && e.message}`); }
        const allIds = createdIssueIds.slice();
        const lastErr = new Map();
        for (let round = 0; round < 2 && createdIssueIds.length > 0; round++) {
            if (round > 0) await new Promise((r) => setTimeout(r, 200));
            for (const id of createdIssueIds.slice()) {
                try {
                    await dbRun('DELETE FROM sys_issue_timeline WHERE issue_id=?', [id]);
                    await dbRun('DELETE FROM sys_issue_dev_assignees WHERE issue_id=?', [id]);
                    await dbRun('DELETE FROM sys_issues WHERE id=?', [id]);
                    createdIssueIds.splice(createdIssueIds.indexOf(id), 1);
                    lastErr.delete(id);
                } catch (e) { lastErr.set(id, (e && e.message) || String(e)); }
            }
        }
        for (const id of createdIssueIds) must(false, `夹具清理失败 issue #${id}：${lastErr.get(id)}`);
        console.log(`\n  🧹 测试夹具已清理（${allIds.length - createdIssueIds.length} / ${allIds.length} 个 issue）`);
        try {
            // C4 628 L2：回查主表、流水、在册三张表里都没有本轮单号的残留（只按本轮造出的单号查，不碰共享实例上别人的数据）
            const ph = allIds.map(() => '?').join(',') || 'NULL';
            const remain = await dbGet(`SELECT COUNT(*) c FROM sys_issues WHERE id IN (${ph})`, allIds);
            const remainTl = await dbGet(`SELECT COUNT(*) c FROM sys_issue_timeline WHERE issue_id IN (${ph})`, allIds);
            const remainRo = await dbGet(`SELECT COUNT(*) c FROM sys_issue_dev_assignees WHERE issue_id IN (${ph})`, allIds);
            if (remain && remain.c !== 0) must(false, `夹具清理回查：仍有 ${remain.c} 条 issue 残留`);
            if (remainTl && remainTl.c !== 0) must(false, `夹具清理回查：流水表仍有 ${remainTl.c} 行本轮单号的残留`);
            if (remainRo && remainRo.c !== 0) must(false, `夹具清理回查：在册表仍有 ${remainRo.c} 行本轮单号的残留`);
        } catch (e) { must(false, `夹具清理回查失败：${e && e.message}`); }
    }
    try { await testEnv.teardown(); } catch (e) { must(false, `teardown（收掉自起实例）：${e && e.message}`); }

    console.log(`\n  合计 ${pass} PASS / ${fail} FAIL`);
    if (fail > 0) console.log('  ❌ 超期自动暂缓浏览器用例存在失败项');
    else console.log('  🎉 超期自动暂缓浏览器用例全部通过');
    testEnv.finish(fail > 0 ? 1 : 0);
}

main().catch(async (e) => {
    console.error('浏览器用例异常:', e && e.stack || e);
    try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

/**
 * #252「线上异常」R3b——详情页动作 / 顶部提示条 / 409 处理的多角色 Playwright 活体验证
 * 用法：node scripts/test-sys-online-fault-playwright.js
 *
 * 前置：
 *   ① 无服务前置：经 scripts/lib/test-env.js 自起临时隔离实例（也可由 TEST_* 变量组指向已起好的隔离实例）；不连业务库 / 不碰 3000。
 *   ② 依赖隔离实例（本检出本地库快照）里存在固定用户 id 1（admin）/ 3（示例用户A）/ 8（示例开发A）/ 10（示例开发C）/ 12（示例开发D）/ 13（示例对接人，受理人）——首跑核对。
 *   ③ 本文件会临时把用户 10 置为停用（零人代办用例），finally 还原原值；因此批跑建议 exclusive。
 *   ④ 失败截图写进程私有的 mkdtemp 目录；全部通过时清理（unlinkSync / rmdirSync，不用 fs.rmSync），有失败则保留供查阅。
 *
 * 夹具：直接 INSERT 造「已上线」单 + 花名册（同 scripts/verify-sys-online-fault-flow.js 的 mkIssue :156-165 / mkMember :167-181 /
 *   mkOnline :831-844 的列与口径）；异常轮一律经真实接口登记（POST /api/sys-issues/:id/online-fault，multipart，同 flow 的 reportTo :820-821
 *   带 symptom + expected_fault_count），不直写异常轮表——这样登记事务、快照列、时间线都是真实路径产出的。
 *
 * 覆盖（派单 R3b 八例 + R3a 修复批 1 接线断言）：
 *   C1 admin 登记（带 1 张截图）：徽章变线上异常；顶部提示条含第 1 轮 / 现象 / 登记人（管理员代办）/ 截图文件名（下载链接真能下 200）；请求体 expected_fault_count=0
 *   C2 单开发单：开发看到「不是我的问题」「开始修复」；表态提交后自动回已上线（提示条消失）
 *   C3 两开发单：甲表态后只剩「开始修复」+ 撤回提示；点开始修复 → 离开线上异常
 *   C4 admin 取消（带原因）→ 回已上线，提示条消失
 *   C5 暂缓 / 恢复请求体：有未结束轮带 fault_id（= 轮 id）；普通 bug 单暂缓请求体里没有 fault_id 这个键
 *   （R3b 修复批 1 追加）C4 取消后在页面上再登记第二轮（expected_fault_count="1"、第 2 轮提示条）；C5 加作废（fault_id / 已作废 / 时间线）与恢复遇过期；
 *     C6a 另一个过期码 DATA_CONFLICT（桩）与非过期类对照（含动作提交收到 409 SYS_DETAIL_STALE 按普通业务拒绝：弹窗与输入保留，R3-V L-3）；C6b / C6c 详情 GET 409 SYS_DETAIL_STALE（自动重取 / 刷新按钮）；C6d 切走的单的 404 不误关当前抽屉
 *   （R3-V 修复批 4）C6f 同单逆序回包（siDrawerGen 代际）：A→B→A 三例（旧 A 回 200 内容不同 / 404 / 两次 409 SYS_DETAIL_STALE）+ 同单连续刷新一例，
 *     旧响应最晚返回时不覆盖、不关闭、不弹 toast、不发自动重取；完成信号沿用 hookRenderDrawer / slowDetailBody，顺序证据见 checkHeldLate；C6d / C6e 末尾复读 call-start 数（recheckCallStarts）
 *   C6 过期页：另一账号取消该轮后点「开始修复」→ 展示后端 409 文案、弹窗关闭、详情刷新为已上线
 *   C7 零人代办：唯一开发停用后 admin 看到「开始修复并指定开发」，选人提交成功；开发账号看不到该按钮
 *   C8 非建单人 / 非 admin / 非开发的账号看不到五个动作按钮（带「提示条已渲染」的在场证明）
 *   C9 （R3a 修复批 1）线上异常单详情「上线方式」一行可见，文字含「登记线上异常时的快照」
 *   （R3c）C10 记录区（一单两轮：倒序 / 结局 / 取消说明 / 登记人 / 上线快照 / 表态 / 默认展开；全结束默认收起；没登记过则不出）；
 *     C11 开始修复履历展开（撤回的表态 / 被重建为不涉及代码的成员 / 「·第N轮」）；C12 有未结束轮时作废（时间线 + 记录区「随作废结束」）；
 *     C13 待我处理（以分段「线上异常待处理」为主证：开发的卡含线上异常待处理的单、暂缓的不算、表态后计数减 1）；C6e 重取期间切走（A 的迟到 404 / 409 不误关当前抽屉）
 *   （R3c 修复批 1）C6d / C6e 完成信号改为页面自己的 siRenderDrawer 调用 promise（hookRenderDrawer 包装 window.siRenderDrawer）+ 页面侧把 A 的响应体解析推迟 SLOW_BODY_MS
 *     （slowDetailBody），断言放行后确实等过了被推迟的解析；C7 末尾展开「开始修复」行断言指定开发显示人名、不含 [object Object]、展开区行内；
 *     C10 / C12 登记人 / 结案人 / 时间按库里这一轮的真实值逐轮核对；C14 全员排除（两开发都表态 → 回已上线；记录区在、结局「全员排除，回到已上线」、默认收起、两条表态原文保留、pre-wrap）
 */
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

// 入口 ready() 之后赋值（顶层只放纯声明，守卫 R5 / R6）
let BASE_URL = null;
let DB_PATH = null;
let SCREENSHOT_DIR = null;
let RUN_TAG = null;

const ADMIN_ID = 1;
const DEV_A = { id: 8, name: '示例开发A' };
const DEV_B = { id: 3, name: '示例用户A' };
const DEV_Z = { id: 10, name: '示例开发C' };     // 零人代办用例里被停用的那位
const DEV_X = { id: 12, name: '示例开发D' };     // 零人代办用例里的开脱成员（在册、能看详情、但不可操作）
const LIAISON_ID = 13;                      // 示例对接人：受理人，能看详情，但不是建单人 / admin / 本单开发
const BTN = { report: '登记线上异常', state: '不是我的问题', fix: '开始修复', fixAssign: '开始修复并指定开发', cancel: '取消线上异常' };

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

async function signAs(userId) { return testEnv.signToken(userId); }

let pass = 0, fail = 0;
const failDetails = [];
function must(cond, msg) {
    if (cond) { console.log('  ✅ ' + msg); pass++; }
    else { console.log('  ❌ ' + msg); fail++; failDetails.push(msg); }
    return cond;
}
async function shotOnFail(page, cond, name, msg) {
    if (!must(cond, msg)) {
        const p = path.join(SCREENSHOT_DIR, `online-fault-fail-${name}.png`);
        try { await page.screenshot({ path: p }); console.log(`     📸 失败截图: ${p}`); }
        catch (_) { /* 截图失败不影响主流程 */ }
    }
}

// [平台测试铁律] JWT 注入 + login.html 中继跳转——鉴权页直接 goto 会被 checkAuth 销毁 context。
async function loginPage(browser, token) {
    const page = await browser.newPage();
    const pageErrors = [];
    page.on('pageerror', e => pageErrors.push('pageerror: ' + e.message));
    page.on('dialog', d => d.accept());
    // multipart 请求体（FormData 带文件）Playwright 的 postDataBuffer 抓不到：在页面里包一层 fetch，把 FormData 条目记到 window.__fdLog
    await page.addInitScript(() => {
        const orig = window.fetch;
        window.__fdLog = [];
        window.fetch = function (u, o) {
            try {
                if (o && o.body instanceof FormData) {
                    window.__fdLog.push({ url: String(u), entries: [...o.body.entries()].map(([k, v]) => [k, typeof v === 'string' ? v : 'FILE:' + v.name]) });
                }
            } catch (_) { /* 记录失败不影响请求 */ }
            return orig.apply(this, arguments);
        };
    });
    page._pageErrors = pageErrors;
    page._reqs = [];   // 抓到的写请求：{ method, url, body(Buffer|null) }
    page._detailGets = 0;   // 详情 GET（/api/sys-issues/<数字>）次数：用来证明「详情已刷新」
    page.on('request', (req) => {
        if (req.method() === 'GET') {
            if (/^\/api\/sys-issues\/\d+$/.test(new URL(req.url()).pathname)) page._detailGets++;
            return;
        }
        page._reqs.push({ method: req.method(), url: req.url(), buf: req.postDataBuffer() });
    });
    await page.goto(`${BASE_URL}/login.html`);
    await page.evaluate((t) => { localStorage.setItem('token', t); }, token);
    return page;
}
async function fetchJson(url, tok, opts = {}) {
    const r = await fetch(`${BASE_URL}${url}`, {
        method: opts.method || 'GET',
        headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
        body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    let body = null; try { body = await r.json(); } catch (_) { /* ignore */ }
    return { status: r.status, body };
}

// ── 夹具（同 verify-sys-online-fault-flow.js mkIssue / mkMember / mkOnline 的列与口径；intake_required=1 见 test-sys-bug-hold-frontend-playwright.js:117-118） ──
function futureEst(days) {
    const d = new Date(Date.now() + days * 86400000);
    const p = n => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}
let seq = 0;
async function mkIssue(type, status, title, extra = {}) {
    seq++;
    const oa = (type === 'feature' || type === 'improvement') ? '20260728300' : null;
    const effort = (type === 'feature' || type === 'improvement') ? 1 : null;
    const r = await dbRun(
        `INSERT INTO sys_issues (type, status, title, system_name, source, created_by, created_by_name, dev_estimated_at, oa_number, estimated_effort_days, intake_required)
         VALUES (?, ?, ?, 'BMS', '内部', ?, ?, ?, ?, ?, 1)`,
        [type, status, `OFPW-${RUN_TAG}-${seq}-${title}`, extra.creator || ADMIN_ID, extra.creatorName || '管理员', futureEst(30), oa, effort]
    );
    return r.lastID;
}
async function mkMember(issueId, dev, devStatus) {
    const r = await dbRun(
        `INSERT INTO sys_issue_dev_assignees (issue_id, user_id, user_name, is_primary, dev_status, resolved_at, no_code_reason, removed_at, round_no)
         VALUES (?, ?, ?, 0, ?, ?, ?, NULL, NULL)`,
        [issueId, dev.id, dev.name, devStatus, devStatus === 'pending' ? null : '2026-07-16 10:00:00', devStatus === 'no_code' ? '占位原因，测试用' : null]
    );
    if (devStatus === 'code_submitted') {   // P3 四态配对：code_submitted 须配 commit 行
        await dbRun(
            `INSERT INTO sys_issue_dev_commits (issue_id, dev_assignee_id, dev_user_id, component, commit_ref, created_at) VALUES (?, ?, ?, 'backend', ?, datetime('now'))`,
            [issueId, r.lastID, dev.id, `fix/ofpw-${r.lastID}`]
        );
    }
    return r.lastID;
}
// 已上线的变更流单：creator 缺省 admin；members = [[dev, dev_status], ...]；assigned = 第一个成员
async function mkOnline(title, members, extra = {}) {
    const id = await mkIssue('feature', '已上线', title, extra);
    const first = members[0][0];
    await dbRun(
        `UPDATE sys_issues SET assigned_to = ?, assigned_to_name = ?, released_at = '2026-12-10 10:00:00', release_id = NULL, online_source = NULL, post_release_acceptance = NULL WHERE id = ?`,
        [first.id, first.name, id]
    );
    for (const [dev, st] of members) await mkMember(id, dev, st);
    return id;
}
// 真实接口登记（multipart；同 flow reportTo）：返回 { status, body }
async function apiRegister(id, tok, symptom, expectedCount) {
    const fd = new FormData();
    fd.append('symptom', symptom || `接口登记现象-${id}`);
    fd.append('expected_fault_count', String(expectedCount === undefined ? 0 : expectedCount));
    const r = await fetch(`${BASE_URL}/api/sys-issues/${id}/online-fault`, { method: 'POST', headers: { Authorization: `Bearer ${tok}` }, body: fd });
    let body = null; try { body = await r.json(); } catch (_) { /* ignore */ }
    return { status: r.status, body };
}
async function mkFault(title, members, adminTok, extra = {}) {
    const id = await mkOnline(title, members, extra);
    const r = await apiRegister(id, adminTok);
    if (r.status !== 200 && r.status !== 201) throw new Error(`[夹具-登记] 应 2xx，实得 ${r.status} ${JSON.stringify(r.body)}`);
    const round = await dbGet('SELECT id, seq FROM sys_issue_online_faults WHERE issue_id = ? AND outcome IS NULL', [id]);
    if (!round) throw new Error('[夹具-登记] 登记后没有未结束轮');
    return { id, faultId: round.id };
}
const issueRow = (id) => dbGet('SELECT id, status FROM sys_issues WHERE id = ?', [id]);

// ── 页面小工具 ──
async function openDetail(page, id) {
    await page.goto(`${BASE_URL}/Sys_Iteration.html?issue=${id}`);
    await page.waitForFunction((i) => typeof siDetail !== 'undefined' && siDetail && siDetail.issue && siDetail.issue.id === i
        && document.getElementById('siDActions') && document.getElementById('siDActions').innerHTML.trim() !== '', id, { timeout: 15000 });
}
const actionBtn = (page, name) => page.locator('#siDActions').getByRole('button', { name, exact: true });
async function actionTexts(page) { return (await page.locator('#siDActions button').allTextContents()).map(s => s.trim()); }
const badgeText = async (page) => (await page.locator('#siDMeta .u-status-badge').first().textContent().catch(() => '')).trim();
// 等待条件：超时记失败（不吞）。返回是否等到。
async function waitCond(page, label, fn, arg) {
    const ok = await page.waitForFunction(fn, arg, { timeout: 10000 }).then(() => true).catch(() => false);
    await shotOnFail(page, ok, 'wait-' + label.replace(/[^\w一-龥]/g, '').slice(0, 24), `等待到：${label}`);
    return ok;
}
// 等详情徽章精确变为目标文字（等待绑目标徽章；超时计失败）
async function waitBadge(page, text) {
    return waitCond(page, `详情徽章变为「${text}」`, (t) => { const el = document.querySelector('#siDMeta .u-status-badge'); return !!el && el.textContent.trim() === t; }, text);
}
// 等详情 GET 次数超过 n（证明详情被重新拉取）；超时记失败
async function waitDetailGetsAbove(page, n, label) {
    const t0 = Date.now();
    while (page._detailGets <= n && Date.now() - t0 < 8000) await page.waitForTimeout(100);
    await shotOnFail(page, page._detailGets > n, 'wait-detail-gets', `${label}（基线 ${n}，现 ${page._detailGets}）`);
}
// ── 完成信号（codex 652 X-M3）：不靠 waitForResponse + rAF（响应头一到就放行，响应体 / 页面处理还没完），改等页面自己的 siRenderDrawer 调用 promise ──
//   hookRenderDrawer：把 window.siRenderDrawer（经典脚本里的函数声明，是 window 的可写属性，siOpenDrawer 按全局名调用，所以包一层即可截到所有调用）
//   换成记录每次调用 promise 的包装；drawerCallsDone(page)：无参数，等本场景记录到的全部 siRenderDrawer 调用（A、B 的每一次）settle，统一 10s 超时，返回等了多久、各次结果与事件数组。
//   slowDetailBody：把页面 fetch 返回的 Response 的 json() 推迟 ms（响应头先到、响应体晚到），只作用于 pathname 命中的 GET。
//   （修复批 2 / codex 653 C-M1）完成信号的判据是页面侧记录的事件顺序，不是等了多久：
//   window.__rdEv 按发生顺序追加 { ev: 'call-start' | 'call-end', id, result? }（hookRenderDrawer）与 { ev: 'parse-start' | 'parse-done', path, req }（slowDetailBody，req = 该路径第几次 GET）。
//   断言「目标请求的解析确实开始并完成，且完成先于对应 siRenderDrawer 调用结束」。等待毫秒数只作诊断输出。
//   （修复批 3 / codex 654）GET 序号在调用原始 fetch 之前、按发起顺序分配（另记 get-start 事件）；drawerCallsDone 等本场景全部 A、B 调用统一 10s 超时；
//   checkCompletion 按「每张单据 siRenderDrawer 预期调用数」断言 call-start = call-end = 成功结束数恰等于预期（C6d / C6e 都是 A 一次、B 一次，核实见调用处注释）。
const SLOW_BODY_MS = 400;
async function hookRenderDrawer(page) {
    await page.evaluate(() => {
        if (window.__rdCalls) return;
        window.__rdCalls = [];
        window.__rdEv = window.__rdEv || [];
        const orig = window.siRenderDrawer;
        window.siRenderDrawer = function () {
            const id = arguments[0];
            window.__rdEv.push({ ev: 'call-start', id });
            const p = orig.apply(this, arguments);
            const q = Promise.resolve(p).then(() => 'ok', (e) => 'rejected:' + (e && e.message));
            window.__rdCalls.push({ id, p: q });
            q.then((result) => { window.__rdEv.push({ ev: 'call-end', id, result }); });
            return p;
        };
    });
}
async function slowDetailBody(page, pathname, ms) {
    await page.evaluate(([pn, delay]) => {
        window.__rdEv = window.__rdEv || [];
        window.__slowReq = window.__slowReq || {};
        const of = window.fetch;
        window.fetch = async function (input, init) {
            // 请求序号在调用原始 fetch 之前、按发起顺序分配（codex 654 X-M1）：不依赖响应返回的先后
            let u = '';
            let method = 'GET';
            try {
                u = new URL(typeof input === 'string' ? input : input.url, location.href).pathname;
                method = String((init && init.method) || (input && typeof input === 'object' && input.method) || 'GET').toUpperCase();
            } catch (_) { u = ''; }
            const hit = method === 'GET' && u === pn;
            const req = hit ? (window.__slowReq[pn] = (window.__slowReq[pn] || 0) + 1) : 0;
            if (hit) window.__rdEv.push({ ev: 'get-start', path: pn, req });
            const res = await of.apply(this, arguments);
            if (hit && res && typeof res.json === 'function') {
                const oj = res.json.bind(res);
                res.json = async () => {
                    window.__rdEv.push({ ev: 'parse-start', path: pn, req, t: performance.now() });
                    await new Promise((r) => setTimeout(r, delay));
                    const v = await oj();
                    window.__rdEv.push({ ev: 'parse-done', path: pn, req, status: res.status, t: performance.now() });
                    return v;
                };
            }
            return res;
        };
    }, [pathname, ms]);
}
// 等本场景全部 siRenderDrawer 调用（A、B 的每一次）settle，统一 10s 超时（codex 654 X-L1）：超时的那次返回 'timeout'，不让用例挂住
async function drawerCallsDone(page) {
    const t0 = Date.now();
    const r = await page.evaluate(() => Promise.all(window.__rdCalls
        .map((c) => Promise.race([c.p, new Promise((res) => setTimeout(() => res('timeout'), 10000))]).then((result) => ({ id: c.id, result })))));
    const events = await page.evaluate(() => (window.__rdEv || []).slice());
    return { ms: Date.now() - t0, results: r, events };
}
// 顺序证据：目标请求（path 的第 req 次 GET，按发起顺序编号）的 发起 → 解析开始 → 解析完成 → 目标单（id）的 siRenderDrawer 调用结束；序号取自同一个事件数组。
//   id 的 call-end 恰好一次时「那一次」就是对应调用（恰好次数由 checkCompletion 另行断言）。
function orderEvidence(events, id, path, req) {
    const gs = events.findIndex((e) => e.ev === 'get-start' && e.path === path && e.req === req);
    const ps = events.findIndex((e) => e.ev === 'parse-start' && e.path === path && e.req === req);
    const pd = events.findIndex((e) => e.ev === 'parse-done' && e.path === path && e.req === req);
    const ends = [];
    events.forEach((e, i) => { if (e.ev === 'call-end' && e.id === id) ends.push(i); });
    const ce = ends.length ? ends[ends.length - 1] : -1;
    const first = ends.length ? ends[0] : -1;
    const tPs = ps >= 0 ? events[ps].t : null;
    const tPd = pd >= 0 ? events[pd].t : null;
    return { gs, ps, pd, ce, first, ends, ok: gs >= 0 && ps > gs && pd > ps && first > pd && ce > pd, slowMs: (tPs != null && tPd != null) ? tPd - tPs : -1 };
}
// 统一断言（A = 被拦住的单，B = 期间切过去的单）。expect = 每张单据 siRenderDrawer 的预期调用次数（已逐一核实，见调用处注释）。
//   ① -done-signal：全部调用 settle 且为 ok；目标 GET 的 发起 → 解析开始 → 解析完成 都发生在 A 的（全部）call-end 之前；
//   ② -call-counts：A、B 各自 call-start 数 = call-end 数 = 预期次数（>0），且所有 call-end 都是 ok（不只看 A，不只看 rejected）；
//   ③ -slow-effective：目标解析确实被推迟（前提检查，不是完成判据）。
async function checkCompletion(page, name, label, done, aId, bId, req, waitedMs, expect) {
    const exp = expect || { a: 1, b: 1 };
    const path = `/api/sys-issues/${aId}`;
    const ev = orderEvidence(done.events, aId, path, req);
    const allOk = done.results.length >= 1 && done.results.every((x) => x.result === 'ok');
    await shotOnFail(page, allOk && ev.ok, `${name}-done-signal`,
        `${label}全部 ${done.results.length} 次 siRenderDrawer 调用都已 settle 且为 ok（${JSON.stringify(done.results)}），且事件顺序为「第 ${req} 次 GET 发起(#${ev.gs}) → 解析开始(#${ev.ps}) → 解析完成(#${ev.pd}) → A 的调用结束：最早 #${ev.first}、最后 #${ev.ce}、全部序号 ${JSON.stringify(ev.ends)}」（诊断：放行后等了 ${waitedMs}ms，推迟 ${SLOW_BODY_MS}ms）`);
    const cnt = (kind, id) => done.events.filter((e) => e.ev === kind && e.id === id).length;
    const okEnds = (id) => done.events.filter((e) => e.ev === 'call-end' && e.id === id && e.result === 'ok').length;
    const c = { aS: cnt('call-start', aId), aE: cnt('call-end', aId), aOk: okEnds(aId), bS: cnt('call-start', bId), bE: cnt('call-end', bId), bOk: okEnds(bId) };
    await shotOnFail(page, c.aS === exp.a && c.aE === exp.a && c.aOk === exp.a && c.bS === exp.b && c.bE === exp.b && c.bOk === exp.b && exp.a > 0 && exp.b > 0, `${name}-call-counts`,
        `${label}每张单据的 siRenderDrawer 调用数恰为预期（A 预期 ${exp.a}、B 预期 ${exp.b}）：开始数 = 结束数 = 成功结束数（实得 ${JSON.stringify(c)}）`);
    await shotOnFail(page, ev.slowMs >= SLOW_BODY_MS * 0.8, `${name}-slow-effective`, `${label}目标解析确实被推迟（解析开始到完成 ${ev.slowMs.toFixed ? ev.slowMs.toFixed(0) : ev.slowMs}ms，推迟 ${SLOW_BODY_MS}ms）`);
}
// C6f 的完成信号与顺序证据（R3-V M-1）：同一张单有多次 siRenderDrawer 调用，被挂起的那一次（第 heldReq 次 GET）最晚返回。
//   ① -done-signal：全部调用 settle 且为 ok；挂起那次 GET 的 发起 → 解析开始 → 解析完成 都发生在 A 的最后一次 call-end 之前，
//      且解析开始之前 A 已有恰 exp.a - 1 次 call-end（其余调用都先于挂起那次结束 = 逆序回包成立）；
//   ② -call-counts：A / B 的 call-start = call-end = 成功结束数 = 预期；③ -slow-effective：挂起那次的解析确实被推迟。
async function checkHeldLate(page, name, label, done, aId, bId, heldReq, exp, waitedMs) {
    const path = `/api/sys-issues/${aId}`;
    const evs = done.events;
    const gs = evs.findIndex((e) => e.ev === 'get-start' && e.path === path && e.req === heldReq);
    const ps = evs.findIndex((e) => e.ev === 'parse-start' && e.path === path && e.req === heldReq);
    const pd = evs.findIndex((e) => e.ev === 'parse-done' && e.path === path && e.req === heldReq);
    const ends = [];
    evs.forEach((e, i) => { if (e.ev === 'call-end' && e.id === aId) ends.push(i); });
    const early = ends.filter((i) => i < ps).length;
    const last = ends.length ? ends[ends.length - 1] : -1;
    const allOk = done.results.length >= 1 && done.results.every((x) => x.result === 'ok');
    const ok = allOk && gs >= 0 && ps > gs && pd > ps && ps >= 0 && early === exp.a - 1 && ends.length === exp.a && last > pd;
    await shotOnFail(page, ok, `${name}-done-signal`,
        `${label}全部 ${done.results.length} 次调用 settle 且为 ok（${JSON.stringify(done.results)}）；挂起那次（第 ${heldReq} 次 GET）发起#${gs} → 解析开始#${ps} → 解析完成#${pd}，A 的全部 call-end 序号 ${JSON.stringify(ends)}（解析开始前已结束 ${early} 次，应为 ${exp.a - 1}；最后一次必须在解析完成之后）（诊断：放行后等了 ${waitedMs}ms，推迟 ${SLOW_BODY_MS}ms）`);
    const cnt = (kind, id) => evs.filter((e) => e.ev === kind && e.id === id).length;
    const okEnds = (id) => evs.filter((e) => e.ev === 'call-end' && e.id === id && e.result === 'ok').length;
    const c = { aS: cnt('call-start', aId), aE: cnt('call-end', aId), aOk: okEnds(aId), bS: cnt('call-start', bId), bE: cnt('call-end', bId), bOk: okEnds(bId) };
    await shotOnFail(page, c.aS === exp.a && c.aE === exp.a && c.aOk === exp.a && c.bS === exp.b && c.bE === exp.b && c.bOk === exp.b, `${name}-call-counts`,
        `${label}siRenderDrawer 调用数恰为预期（A ${exp.a}、B ${exp.b}）：开始数 = 结束数 = 成功结束数（实得 ${JSON.stringify(c)}）`);
    const slowMs = (ps >= 0 && pd >= 0) ? evs[pd].t - evs[ps].t : -1;
    await shotOnFail(page, slowMs >= SLOW_BODY_MS * 0.8, `${name}-slow-effective`, `${label}挂起那次的响应体解析确实被推迟（${slowMs.toFixed ? slowMs.toFixed(0) : slowMs}ms，推迟 ${SLOW_BODY_MS}ms）`);
}
// 用例末尾复读（修复批 3 预筛 L2）：最后一次状态 evaluate 之后再读一次 __rdEv，A、B 的 call-start 数仍等于预期——
//   晚到的额外 siRenderDrawer 调用（完成信号之后才发生的）在这里才会暴露。不加新的等待。
async function recheckCallStarts(page, name, label, aId, bId, expect) {
    const exp = expect || { a: 1, b: 1 };
    const ev = await page.evaluate(() => (window.__rdEv || []).filter((e) => e.ev === 'call-start').map((e) => e.id));
    const a = ev.filter((x) => x === aId).length;
    const b = ev.filter((x) => x === bId).length;
    await shotOnFail(page, a === exp.a && b === exp.b, `${name}-late-call-starts`, `${label}用例末尾复读：A 的 call-start 数 ${a}（预期 ${exp.a}）、B 的 ${b}（预期 ${exp.b}），完成信号之后没有多出调用`);
}
// 记录区「登记人 / 结案」行的库值全等（codex 653 C-L2）：按库里这一轮的真实值构造整行文字做全等比较（含管理员代办标注）；
//   姓名、原始时间、格式化后的时间各自排除空值与占位符「—」。prefix = '登记人：' | '结案：'；behalf 仅登记行传。
async function recordRowExpect(page, prefix, name, raw, behalf) {
    const f = raw ? await page.evaluate((x) => siFmtDT(x), raw) : '';
    const bad = (s) => !s || String(s).trim() === '' || String(s).trim() === '—';
    return { inputsOk: !bad(name) && !bad(raw) && !bad(f), text: `${prefix}${name}${behalf ? '（管理员代办）' : ''} · ${f}` };
}
const normRow = (t) => String(t || '').replace(/\s+/g, ' ').trim();
const openFaultId = async (issueId) => { const r = await dbGet('SELECT id FROM sys_issue_online_faults WHERE issue_id = ? AND outcome IS NULL', [issueId]); return r ? r.id : null; };
async function openModalAndFill(page, btnName, fills) {
    await actionBtn(page, btnName).click();
    await page.waitForSelector('#siModalOverlay.open', { timeout: 5000 });
    for (const [sel, val] of fills || []) await page.fill(sel, val);
}
async function confirmModal(page) {
    const before = await page.evaluate(() => window.__siTestHooks.modalConfirmSettleCount);
    await page.click('#siMConfirm');
    await page.waitForFunction((n) => window.__siTestHooks.modalConfirmSettleCount > n, before, { timeout: 10000 });
}
const modalOpen = (page) => page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open'));
// 抓到的写请求里找 url 匹配的最后一条，把 body 解成 JSON（非 multipart）
function lastJsonBody(page, re) {
    const hit = page._reqs.filter(r => re.test(r.url)).pop();
    if (!hit || !hit.buf) return null;
    try { return JSON.parse(hit.buf.toString('utf8')); } catch (_) { return null; }
}
let PNG_1PX = null;   // main() 里赋值（顶层只放纯声明，守卫 R6）
const PNG_1PX_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

async function main() {
    await testEnv.ready();
    BASE_URL = testEnv.env().baseUrl;
    DB_PATH = testEnv.env().dbPath;
    SCREENSHOT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'sys-online-fault-pw-'));
    RUN_TAG = Date.now();
    PNG_1PX = Buffer.from(PNG_1PX_B64, 'base64');

    const adminTok = await signAs(ADMIN_ID);
    const devATok = await signAs(DEV_A.id);
    const devBTok = await signAs(DEV_B.id);
    const liaisonTok = await signAs(LIAISON_ID);
    console.log('\n══════ #252 线上异常 R3b 详情页动作 Playwright 活体验证 ══════');

    let browser = null;
    let zOriginalStatus = null;
    try {
        browser = await chromium.launch();

        // ═══ C1：admin 登记（带 1 张截图）═══
        console.log('\n── C1：admin 登记线上异常（带截图）──');
        const c1 = await mkOnline('C1登记', [[DEV_A, 'code_submitted']], { creator: LIAISON_ID, creatorName: '示例对接人' });   // 建单人≠admin → 登记人显示「管理员代办」
        {
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c1);
            const texts0 = await actionTexts(page);
            await shotOnFail(page, texts0.includes(BTN.report), 'c1-report-btn', `已上线单上 admin 看到「${BTN.report}」（实得按钮：${JSON.stringify(texts0)}）`);
            await openModalAndFill(page, BTN.report, [['#f_of_symptom', 'C1 登录后白屏，控制台报错']]);
            await page.locator('#siPickerInput_online-fault-report').setInputFiles({ name: 'of-shot1.png', mimeType: 'image/png', buffer: PNG_1PX });
            await page.waitForFunction(() => siPickerFiles('online-fault-report').length === 1, null, { timeout: 5000 });
            await confirmModal(page);
            await waitBadge(page, '线上异常');
            const fd = (await page.evaluate(() => window.__fdLog)).filter(x => /\/sys-issues\/\d+\/online-fault$/.test(x.url)).pop();
            const ent = fd ? fd.entries : [];
            await shotOnFail(page, JSON.stringify(ent.filter(e => e[0] === 'expected_fault_count')) === JSON.stringify([['expected_fault_count', '0']]), 'c1-body-expected', `登记请求体 FormData 里 expected_fault_count = "0"（页面加载时 total_count；实得 ${JSON.stringify(ent)}）`);
            await shotOnFail(page, JSON.stringify(ent.filter(e => e[0] === 'symptom')) === JSON.stringify([['symptom', 'C1 登录后白屏，控制台报错']]) && JSON.stringify(ent.filter(e => e[0] === 'files')) === JSON.stringify([['files', 'FILE:of-shot1.png']]), 'c1-body-fields', '登记请求体含 symptom 与 files（of-shot1.png）各一项');
            await shotOnFail(page, (await badgeText(page)) === '线上异常', 'c1-badge', `登记后详情徽章 = 线上异常（实得「${await badgeText(page)}」）`);
            const alertTxt = await page.locator('.si-of-alert').first().innerText().catch(() => '');
            await shotOnFail(page, /第 1 轮/.test(alertTxt), 'c1-alert-seq', `提示条含「第 1 轮」（实得：${alertTxt.replace(/\s+/g, ' ').slice(0, 160)}）`);
            await shotOnFail(page, alertTxt.includes('C1 登录后白屏，控制台报错'), 'c1-alert-symptom', '提示条含现象文字');
            await shotOnFail(page, alertTxt.includes('管理员代办'), 'c1-alert-onbehalf', '提示条登记人标「管理员代办」（admin 登记、建单人是别人）');
            await shotOnFail(page, alertTxt.includes('of-shot1.png'), 'c1-alert-shot', '提示条含截图文件名 of-shot1.png');
            const respP = page.waitForResponse((r) => /\/online-fault-attachments\/\d+\/download$/.test(r.url()), { timeout: 8000 }).catch(() => null);
            const dlP = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
            await page.locator('.si-of-alert a', { hasText: 'of-shot1.png' }).click();
            const [dlResp, dl] = [await respP, await dlP];
            await shotOnFail(page, !!dlResp && dlResp.status() === 200, 'c1-shot-download', `点截图文件名 → 鉴权下载端点 200（实得 ${dlResp ? dlResp.status() : '无请求'}）`);
            await shotOnFail(page, !!dl && dl.suggestedFilename() === 'of-shot1.png', 'c1-shot-download-name', `浏览器 download 事件触发且文件名 = of-shot1.png（实得 ${dl ? dl.suggestedFilename() : '无 download 事件'}）`);
            await shotOnFail(page, page._pageErrors.length === 0, 'c1-no-pageerror', `C1 无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
            await page.close();
        }

        // ═══ C9（R3a 修复批 1）：线上异常单详情「上线方式」读快照 ═══
        console.log('\n── C9：线上异常单详情「上线方式」一行（读快照）──');
        {
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c1);
            const kvTxt = await page.locator('#siDBody .u-kv-item', { hasText: '上线方式' }).first().innerText().catch(() => '');
            await shotOnFail(page, kvTxt.includes('登记线上异常时的快照'), 'c9-online-source-snapshot', `线上异常单真实详情里「上线方式」一行可见且含「登记线上异常时的快照」（实得「${kvTxt.replace(/\s+/g, ' ')}」）`);
            await page.close();
        }

        // ═══ C2：单开发单——开发表态 → 自动回已上线 ═══
        console.log('\n── C2：单开发单，开发表态「不是我的问题」→ 自动回已上线 ──');
        const c2 = await mkFault('C2单开发表态', [[DEV_A, 'code_submitted']], adminTok);
        {
            const page = await loginPage(browser, devATok);
            await openDetail(page, c2.id);
            const t = await actionTexts(page);
            await shotOnFail(page, t.includes(BTN.state) && t.includes(BTN.fix), 'c2-dev-btns', `开发看到「${BTN.state}」与「${BTN.fix}」（实得 ${JSON.stringify(t)}）`);
            await shotOnFail(page, !t.includes(BTN.cancel) && !t.includes(BTN.report) && !t.includes(BTN.fixAssign), 'c2-dev-no-admin-btns', '开发看不到「取消 / 登记 / 指定开发」');
            await openModalAndFill(page, BTN.state, [['#f_of_note', 'C2 与我负责的模块无关']]);
            await confirmModal(page);
            await waitBadge(page, '已上线');
            const body = lastJsonBody(page, /\/online-fault\/statement$/);
            await shotOnFail(page, !!body && body.fault_id === c2.faultId && body.note === 'C2 与我负责的模块无关', 'c2-body', `表态请求体 = { fault_id: ${c2.faultId}, note }（实得 ${JSON.stringify(body)}）`);
            const row = await issueRow(c2.id);
            await shotOnFail(page, row.status === '已上线', 'c2-status', `单开发全员表态 → 主状态自动回「已上线」（DB 实得「${row.status}」）`);
            await shotOnFail(page, (await badgeText(page)) === '已上线' && (await page.locator('.si-of-alert').count()) === 0, 'c2-alert-gone', '详情刷新为已上线、顶部提示条消失');
            await page.close();
        }

        // ═══ C3：两开发单——甲表态后只剩「开始修复」+ 撤回提示；点开始修复 ═══
        console.log('\n── C3：两开发单，甲表态后「开始修复」撤回表态 ──');
        const c3 = await mkFault('C3两开发', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
        {
            const page = await loginPage(browser, devATok);
            await openDetail(page, c3.id);
            await openModalAndFill(page, BTN.state, [['#f_of_note', 'C3 甲：不是我的']]);
            await confirmModal(page);
            await waitCond(page, '表态后操作栏里「不是我的问题」消失', () => { const b = [...document.querySelectorAll('#siDActions button')].map(x => x.textContent.trim()); return !b.includes('不是我的问题'); });
            const t = await actionTexts(page);
            await shotOnFail(page, t.includes(BTN.fix) && !t.includes(BTN.state), 'c3-only-fix', `甲表态后只剩「${BTN.fix}」、没有「${BTN.state}」（实得 ${JSON.stringify(t)}）`);
            const barTxt = await page.locator('#siDActions').innerText();
            await shotOnFail(page, barTxt.includes('点开始修复会撤回你的排除表态'), 'c3-hint-bar', '按钮旁有「点开始修复会撤回你的排除表态」提示');
            await shotOnFail(page, (await badgeText(page)) === '线上异常', 'c3-still-fault', '乙还没表态 → 仍是线上异常');
            await actionBtn(page, BTN.fix).click();
            await page.waitForSelector('#siModalOverlay.open', { timeout: 5000 });
            const modalTxt = await page.locator('#siMBody').innerText();
            await shotOnFail(page, modalTxt.includes('点开始修复会撤回你的排除表态'), 'c3-hint-modal', '弹窗里也有撤回提示');
            await confirmModal(page);
            await waitBadge(page, '开发中');
            const body = lastJsonBody(page, /\/online-fault\/fix$/);
            await shotOnFail(page, !!body && body.fault_id === c3.faultId && !('note' in body) && !('assignee_ids' in body), 'c3-fix-body', `开始修复请求体只有 fault_id（说明为空不带 note、不带 assignee_ids；实得 ${JSON.stringify(body)}）`);
            const row = await issueRow(c3.id);
            await shotOnFail(page, row.status === '开发中' && (await badgeText(page)) === '开发中', 'c3-status-dev', `开始修复后 DB 与详情徽章都精确为「开发中」（夹具是变更流；DB 实得「${row.status}」，徽章「${await badgeText(page)}」）`);
            const st = await dbAll('SELECT user_id, withdrawn_at, withdrawn_reason FROM sys_issue_online_fault_statements WHERE issue_id = ? AND fault_id = ? ORDER BY id', [c3.id, c3.faultId]);
            await shotOnFail(page, st.length === 1 && st[0].user_id === DEV_A.id && !!st[0].withdrawn_at && st[0].withdrawn_reason === '开始修复（改判）', 'c3-statement-withdrawn', `甲本人的表态已撤回：withdrawn_at 非空、原因「开始修复（改判）」（实得 ${JSON.stringify(st)}）`);
            await page.close();
        }

        // ═══ C4：admin 取消 ═══
        console.log('\n── C4：admin 取消线上异常（带原因）──');
        const c4 = await mkFault('C4取消', [[DEV_A, 'code_submitted']], adminTok);
        {
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c4.id);
            await shotOnFail(page, (await page.locator('.si-of-alert').count()) === 1, 'c4-alert-before', '取消前顶部提示条在');
            // 原因必填：空提交不发请求
            await openModalAndFill(page, BTN.cancel, []);
            const nBefore = page._reqs.length;
            await confirmModal(page);
            await shotOnFail(page, (await modalOpen(page)) && page._reqs.length === nBefore, 'c4-reason-required', '取消原因留空 → 弹窗不关、不发请求');
            await page.fill('#f_of_reason', 'C4 误报，确认无问题');
            await confirmModal(page);
            await waitBadge(page, '已上线');
            const body = lastJsonBody(page, /\/online-fault\/cancel$/);
            await shotOnFail(page, !!body && body.fault_id === c4.faultId && body.reason === 'C4 误报，确认无问题', 'c4-body', `取消请求体 = { fault_id, reason }（实得 ${JSON.stringify(body)}）`);
            await shotOnFail(page, (await issueRow(c4.id)).status === '已上线', 'c4-status', '取消后 DB 主状态回「已上线」');
            await shotOnFail(page, (await badgeText(page)) === '已上线' && (await page.locator('.si-of-alert').count()) === 0, 'c4-alert-gone', '详情徽章 = 已上线、提示条消失');
            const t = await actionTexts(page);
            await shotOnFail(page, t.includes(BTN.report), 'c4-can-report-again', `取消后又能「${BTN.report}」`);
            // 第二轮：同一页面（取消后详情已刷新，total_count = 1）再登记一次
            await openModalAndFill(page, BTN.report, [['#f_of_symptom', 'C4 第二轮：又出现了']]);
            await confirmModal(page);
            await waitBadge(page, '线上异常');
            const fdLog = (await page.evaluate(() => window.__fdLog)).filter(x => /\/sys-issues\/\d+\/online-fault$/.test(x.url));
            const ent2 = fdLog.length ? fdLog[fdLog.length - 1].entries : [];
            await shotOnFail(page, fdLog.length === 1 && JSON.stringify(ent2.filter(e => e[0] === 'expected_fault_count')) === JSON.stringify([['expected_fault_count', '1']]), 'c4-round2-expected', `第二轮登记请求体 expected_fault_count = "1"（页面加载时已有 1 轮；实得 ${JSON.stringify(ent2)}，本页登记请求共 ${fdLog.length} 次）`);
            const alert2 = await page.locator('.si-of-alert').first().innerText().catch(() => '');
            await shotOnFail(page, /第 2 轮/.test(alert2) && alert2.includes('C4 第二轮：又出现了'), 'c4-round2-alert', `提示条含「第 2 轮」与第二轮现象（实得 ${alert2.replace(/\s+/g, ' ').slice(0, 120)}）`);
            await page.close();
        }

        // ═══ C5：暂缓请求体带不带 fault_id ═══
        console.log('\n── C5：暂缓请求体——有未结束轮带 fault_id，普通 bug 单不带这个键 ──');
        const c5 = await mkFault('C5暂缓', [[DEV_A, 'code_submitted']], adminTok);
        {
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c5.id);
            await openModalAndFill(page, '暂缓', [['#f_reason', 'C5 线上异常期间暂缓']]);
            await confirmModal(page);
            await waitBadge(page, '已暂缓');
            const body = lastJsonBody(page, /\/sys-issues\/\d+\/hold$/);
            await shotOnFail(page, !!body && body.fault_id === c5.faultId && body.reason === 'C5 线上异常期间暂缓', 'c5-hold-body-with-fault', `线上异常单暂缓请求体带 fault_id = ${c5.faultId}（实得 ${JSON.stringify(body)}）`);
            await shotOnFail(page, (await issueRow(c5.id)).status === '已暂缓', 'c5-hold-status', '暂缓成功（DB 主状态已暂缓）');
            const alertTxt = await page.locator('.si-of-alert').first().innerText().catch(() => '');
            await shotOnFail(page, /本单因线上异常第 1 轮暂缓中/.test(alertTxt), 'c5-hold-line', `已暂缓且有未结束轮 → 显示一行「本单因线上异常第 1 轮暂缓中」（实得「${alertTxt.replace(/\s+/g, ' ')}」）`);
            // 恢复：同样带 fault_id（页面加载时的未结束轮）
            await openModalAndFill(page, '恢复', [['#f_reason', 'C5 恢复线上异常单']]);
            await confirmModal(page);
            await waitBadge(page, '线上异常');
            const rbody = lastJsonBody(page, /\/sys-issues\/\d+\/resume$/);
            await shotOnFail(page, !!rbody && rbody.fault_id === c5.faultId && rbody.reason === 'C5 恢复线上异常单', 'c5-resume-body', `恢复请求体带 fault_id = ${c5.faultId}（实得 ${JSON.stringify(rbody)}）`);
            const rrow = await issueRow(c5.id);
            const rOpen = await openFaultId(c5.id);
            await shotOnFail(page, rrow.status === '线上异常' && rOpen === c5.faultId, 'c5-resume-status', `恢复后主状态精确为「线上异常」且未结束轮仍是原轮 ${c5.faultId}（实得「${rrow.status}」/ 未结束轮 ${rOpen}）`);
            await page.close();
        }
        // 作废：线上异常单走「作废」，请求体带 fault_id，DB 已作废，时间线可见「线上异常第 1 轮随作废结束」
        {
            const cv = await mkFault('C5作废', [[DEV_A, 'code_submitted']], adminTok);
            const page = await loginPage(browser, adminTok);
            await openDetail(page, cv.id);
            await openModalAndFill(page, '作废', [['#f_reason', 'C5 线上异常单作废']]);
            await confirmModal(page);
            await waitBadge(page, '已作废');
            const vbody = lastJsonBody(page, /\/sys-issues\/\d+\/void$/);
            await shotOnFail(page, !!vbody && vbody.fault_id === cv.faultId && vbody.reason === 'C5 线上异常单作废', 'c5-void-body', `作废请求体带 fault_id = ${cv.faultId}（实得 ${JSON.stringify(vbody)}）`);
            await shotOnFail(page, (await issueRow(cv.id)).status === '已作废', 'c5-void-status', '作废成功（DB 主状态已作废）');
            // 651-L1：作废后没有未结束轮，原轮记录已结案为 voided 且有结案时间
            const vOpen = await openFaultId(cv.id);
            const vRound = await dbGet('SELECT outcome, closed_at FROM sys_issue_online_faults WHERE id = ?', [cv.faultId]);
            await shotOnFail(page, vOpen === null && !!vRound && vRound.outcome === 'voided' && !!vRound.closed_at, 'c5-void-round-closed', `作废后无未结束轮（open=${vOpen}），原轮 outcome = voided 且 closed_at 非空（实得 ${JSON.stringify(vRound)}）`);
            const vOpenUi = await page.evaluate(() => (siDetail && siDetail.issue && siDetail.issue.online_fault) ? siDetail.issue.online_fault.open_fault_id : 'no-block');
            await shotOnFail(page, vOpenUi === null || vOpenUi === undefined || vOpenUi === 0, 'c5-void-open-null', `作废后详情块 open_fault_id 为空（实得 ${JSON.stringify(vOpenUi)}）`);
            // 后端写入的原文是「…｜线上异常第1轮随作废结束」（数字与「轮」之间无空格）
            const tl = await dbAll(`SELECT summary FROM sys_issue_timeline WHERE issue_id = ? AND summary LIKE '%线上异常第1轮随作废结束%'`, [cv.id]);
            await shotOnFail(page, tl.length === 1, 'c5-void-timeline-db', `时间线落库恰 1 条含「线上异常第1轮随作废结束」（实得 ${tl.length} 条）`);
            const bodyTxt = await page.locator('#siDBody').innerText().catch(() => '');
            await shotOnFail(page, bodyTxt.includes('线上异常第1轮随作废结束'), 'c5-void-timeline-ui', '详情时间线里可见「线上异常第1轮随作废结束」');
            await page.close();
        }
        // 恢复遇过期：页面停在「已暂缓（轮 F1）」，另一客户端（接口直调，用的是同一个 admin 令牌）把单子走成 恢复 F1 → 取消 F1 → 登记第 2 轮 F2 → 暂缓 F2；
        //   页面再点恢复（仍带 F1）→ 后端 409 ONLINE_FAULT_ROUND_STALE，弹窗关闭、详情重新拉取并显示第 2 轮暂缓。
        //   （取消只能在「线上异常」态做，所以不能「恢复→取消→再暂缓」：取消后是已上线，已上线不能暂缓。）
        {
            const cr = await mkFault('C5恢复过期', [[DEV_A, 'code_submitted']], adminTok);
            const page = await loginPage(browser, adminTok);
            await openDetail(page, cr.id);
            await openModalAndFill(page, '暂缓', [['#f_reason', 'C5r 先暂缓']]);
            await confirmModal(page);
            await waitBadge(page, '已暂缓');
            const s1 = await fetchJson(`/api/sys-issues/${cr.id}/resume`, adminTok, { method: 'POST', body: { reason: 'C5r 另一客户端恢复', fault_id: cr.faultId } });
            const s2 = await fetchJson(`/api/sys-issues/${cr.id}/online-fault/cancel`, adminTok, { method: 'POST', body: { fault_id: cr.faultId, reason: 'C5r 另一客户端取消' } });
            const s3 = await apiRegister(cr.id, adminTok, 'C5r 第二轮', 1);
            const f2 = await openFaultId(cr.id);
            const s4 = await fetchJson(`/api/sys-issues/${cr.id}/hold`, adminTok, { method: 'POST', body: { reason: 'C5r 另一客户端再暂缓', fault_id: f2 } });
            must(s1.status === 200 && s2.status === 200 && (s3.status === 200 || s3.status === 201) && !!f2 && f2 !== cr.faultId && s4.status === 200, `夹具：另一客户端经接口 恢复 / 取消 / 登记第 2 轮 / 暂缓 均成功（实得 ${s1.status} ${s2.status} ${s3.status} ${s4.status} 第 2 轮 ${f2}；${JSON.stringify([s1.body, s2.body, s3.body, s4.body]).slice(0, 300)}）`);
            await openModalAndFill(page, '恢复', [['#f_reason', 'C5r 页面恢复']]);
            const respP = page.waitForResponse((r) => /\/sys-issues\/\d+\/resume$/.test(r.url()), { timeout: 10000 });
            const getsBefore = page._detailGets;
            await page.click('#siMConfirm');
            const resp = await respP;
            let rb = null; try { rb = await resp.json(); } catch (_) { /* ignore */ }
            await shotOnFail(page, resp.status() === 409, 'c5r-409', `过期页点恢复 → 409（实得 ${resp.status()} ${JSON.stringify(rb)}）`);
            const staleCode = !!rb && rb.code === 'ONLINE_FAULT_ROUND_STALE';
            await shotOnFail(page, staleCode, 'c5r-code', `恢复遇过期返回 ONLINE_FAULT_ROUND_STALE（实得 ${rb && rb.code}）`);
            // 651-M2：本次恢复请求体带的就是页面加载时的旧轮 F1
            const resumeBody = lastJsonBody(page, /\/sys-issues\/\d+\/resume$/);
            await shotOnFail(page, !!resumeBody && resumeBody.fault_id === cr.faultId && resumeBody.fault_id !== f2, 'c5r-body-f1', `恢复请求体 fault_id === F1（${cr.faultId}，不是 F2=${f2}；实得 ${JSON.stringify(resumeBody)}）`);
            await waitCond(page, '过期类 409 后弹窗关闭', () => !document.getElementById('siModalOverlay').classList.contains('open'));
            await waitDetailGetsAbove(page, getsBefore, '过期类 409 后详情重新拉取（详情 GET 次数增加）');
            // 等目标单的详情已换成第 2 轮，再断言页面状态
            await waitCond(page, '详情已换成本单第 2 轮', (a) => !!siDetail && siDetail.issue && siDetail.issue.id === a.id && !!siDetail.issue.online_fault && siDetail.issue.online_fault.open_fault_id === a.f2, { id: cr.id, f2 });
            const seen = await page.evaluate(() => ({ id: siDetail.issue.id, open: siDetail.issue.online_fault.open_fault_id, status: siDetail.issue.status }));
            await shotOnFail(page, seen.id === cr.id && seen.open === f2 && seen.status === '已暂缓', 'c5r-detail-f2', `刷新后 siDetail.issue.id = 本单、online_fault.open_fault_id = F2（${f2}）、状态仍为已暂缓（实得 ${JSON.stringify(seen)}）`);
            const holdLine = await page.locator('.si-of-alert').first().innerText().catch(() => '');
            await shotOnFail(page, /本单因线上异常第 2 轮暂缓中/.test(holdLine), 'c5r-alert-round2', `提示条显示「本单因线上异常第 2 轮暂缓中」（实得「${holdLine.replace(/\s+/g, ' ')}」）`);
            await page.close();
        }
        {
            const bugId = await mkIssue('bug', '处理中', 'C5普通bug');
            await dbRun(`UPDATE sys_issues SET assigned_to = ?, assigned_to_name = ? WHERE id = ?`, [DEV_B.id, DEV_B.name, bugId]);
            await mkMember(bugId, DEV_B, 'pending');
            const page = await loginPage(browser, adminTok);
            await openDetail(page, bugId);
            await openModalAndFill(page, '暂缓', [['#f_reason', 'C5 普通 bug 暂缓']]);
            await confirmModal(page);
            await waitBadge(page, '已暂缓');
            const body = lastJsonBody(page, /\/sys-issues\/\d+\/hold$/);
            await shotOnFail(page, !!body && body.reason === 'C5 普通 bug 暂缓', 'c5-bug-hold-body', `普通 bug 暂缓请求体有 reason（实得 ${JSON.stringify(body)}）`);
            await shotOnFail(page, !!body && !Object.prototype.hasOwnProperty.call(body, 'fault_id'), 'c5-bug-hold-no-fault-key', '普通 bug 暂缓请求体里没有 fault_id 这个键（hasOwnProperty=false，不是 null）');
            await shotOnFail(page, (await issueRow(bugId)).status === '已暂缓', 'c5-bug-hold-status', '普通 bug 暂缓成功');
            await page.close();
        }

        // ═══ C6：过期页 ═══
        console.log('\n── C6：过期页——别人取消该轮后点「开始修复」──');
        const c6 = await mkFault('C6过期', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
        {
            const page = await loginPage(browser, devATok);
            await openDetail(page, c6.id);
            const t0 = await actionTexts(page);
            await shotOnFail(page, t0.includes(BTN.fix), 'c6-before', `过期前开发看到「${BTN.fix}」`);
            const cancel = await fetchJson(`/api/sys-issues/${c6.id}/online-fault/cancel`, adminTok, { method: 'POST', body: { fault_id: c6.faultId, reason: 'C6 另一账号先取消了' } });
            must(cancel.status === 200, `夹具：另一账号经接口取消该轮 → 200（实得 ${cancel.status} ${JSON.stringify(cancel.body)}）`);
            await actionBtn(page, BTN.fix).click();
            await page.waitForSelector('#siModalOverlay.open', { timeout: 5000 });
            const respP = page.waitForResponse((r) => /\/online-fault\/fix$/.test(r.url()), { timeout: 10000 });
            await page.click('#siMConfirm');
            const resp = await respP;
            let rb = null; try { rb = await resp.json(); } catch (_) { /* ignore */ }
            await shotOnFail(page, resp.status() === 409 && !!rb && rb.code === 'ONLINE_FAULT_ROUND_STALE', 'c6-409', `点开始修复 → 409 且错误码固定为 ONLINE_FAULT_ROUND_STALE（实得 ${resp.status()} ${JSON.stringify(rb)}）`);
            const errText = (rb && (rb.error || rb.code)) || '';
            const toastOk = await page.waitForFunction((s) => { const c = document.getElementById('toast-container'); return !!c && c.innerText.includes(s); }, errText, { timeout: 3000 }).then(() => true).catch(() => false);
            await shotOnFail(page, toastOk && errText !== '', 'c6-toast', `页面 toast 展示后端 409 文案「${errText}」`);
            await waitCond(page, '过期类 409 → 弹窗关闭', () => !document.getElementById('siModalOverlay').classList.contains('open'));
            await waitBadge(page, '已上线');
            await shotOnFail(page, (await badgeText(page)) === '已上线' && (await page.locator('.si-of-alert').count()) === 0, 'c6-refreshed', '详情已刷新：徽章已上线、提示条消失');
            await page.close();
        }

        // ═══ C6a：另一个过期码 DATA_CONFLICT（page.route 桩住「开始修复」POST）＋ 对照：普通 409 / 400、动作提交收到 SYS_DETAIL_STALE 都弹窗与输入保留 ═══
        //   桩体同时给 error 与 message（页面 toast 读 error，缺 error 才读 code；后端真实体是 error）。
        console.log('\n── C6a：DATA_CONFLICT 关弹窗并刷新；SYS_DETAIL_STALE（动作提交）/ 非过期类 409 / 400 弹窗保留 ──');
        const c6a = await mkFault('C6a桩', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
        const stubCases = [
            { code: 'ONLINE_FAULT_DATA_CONFLICT', status: 409, closes: true, text: '数据不一致（测试桩-DATA_CONFLICT）' },
            //   R3-V L-3：SYS_DETAIL_STALE 只由详情读取返回、写端点不返回——动作提交收到它按普通业务拒绝处理：弹窗保留、输入保留、不刷新详情、原样提示
            { code: 'SYS_DETAIL_STALE', status: 409, closes: false, text: '单据状态刚刚变化（测试桩-DETAIL_STALE）' },
            { code: 'SOME_OTHER_CONFLICT', status: 409, closes: false, text: '别的冲突（测试桩-OTHER）' },
            { code: 'VALIDATION', status: 400, closes: false, text: '校验不通过（测试桩-400）' },
            // 651-L2 交叉对照：过期类错误码但 HTTP 400（不是 409）→ 按非过期处理：弹窗与输入保留、不刷新详情（判据是「409 + 码」二者同时成立）
            { code: 'ONLINE_FAULT_DATA_CONFLICT', status: 400, closes: false, text: '过期码但 HTTP 400（测试桩-交叉）' },
        ];
        for (const sc of stubCases) {
            const page = await loginPage(browser, devATok);
            await openDetail(page, c6a.id);
            await page.route((u) => new URL(u).pathname === `/api/sys-issues/${c6a.id}/online-fault/fix`, (route) => route.fulfill({
                status: sc.status, contentType: 'application/json', body: JSON.stringify({ error: sc.text, message: sc.text, code: sc.code }),
            }));
            await openModalAndFill(page, BTN.fix, [['#f_of_note', `C6a ${sc.code}${sc.status === 400 ? '(400)' : ''} 输入保留`]]);
            const getsBefore = page._detailGets;
            await confirmModal(page);
            const toastOk = await page.waitForFunction((s) => { const c = document.getElementById('toast-container'); return !!c && c.innerText.includes(s); }, sc.text, { timeout: 3000 }).then(() => true).catch(() => false);
            await shotOnFail(page, toastOk, `c6a-toast-${sc.code}${sc.status === 400 ? '(400)' : ''}`, `[${sc.code}${sc.status === 400 ? '(400)' : ''}/${sc.status}] 页面 toast 展示响应里的文案「${sc.text}」`);
            if (sc.closes) {
                await waitCond(page, `[${sc.code}${sc.status === 400 ? '(400)' : ''}] 弹窗关闭`, () => !document.getElementById('siModalOverlay').classList.contains('open'));
                await waitDetailGetsAbove(page, getsBefore, `[${sc.code}${sc.status === 400 ? '(400)' : ''}] 详情刷新（详情 GET 次数增加）`);
            } else {
                await page.waitForTimeout(600);   // 给「错误地关弹窗 / 刷新详情」留出发生的时间，再断言它没有发生
                const kept = await page.inputValue('#f_of_note').catch(() => null);
                await shotOnFail(page, (await modalOpen(page)) && kept === `C6a ${sc.code}${sc.status === 400 ? '(400)' : ''} 输入保留`, `c6a-keep-${sc.code}${sc.status === 400 ? '(400)' : ''}`, `[${sc.code}${sc.status === 400 ? '(400)' : ''}/${sc.status}] 非过期类错误：弹窗保留、输入保留（实得 open=${await modalOpen(page)} 输入=${JSON.stringify(kept)}）`);
                await shotOnFail(page, page._detailGets === getsBefore, `c6a-noreload-${sc.code}${sc.status === 400 ? '(400)' : ''}`, `[${sc.code}${sc.status === 400 ? '(400)' : ''}/${sc.status}] 非过期类错误：不刷新详情（详情 GET 次数不变 ${getsBefore}→${page._detailGets}）`);
            }
            await page.close();   // 桩路由随页面一起销毁
        }

        // ═══ C6b / C6c：详情 GET 409 SYS_DETAIL_STALE（page.route 只拦这一单的详情 GET，用完 unroute）═══
        console.log('\n── C6b / C6c：详情 GET 返回 409 SYS_DETAIL_STALE ──');
        const c6b = await mkFault('C6b详情stale', [[DEV_A, 'code_submitted']], adminTok);
        const detailUrlOf = (id) => (u) => new URL(u).pathname === `/api/sys-issues/${id}`;
        {
            // (a) 第一次 409、第二次放行：共 2 次 GET，详情正常渲染，无错误 toast
            const page = await loginPage(browser, adminTok);
            let n = 0;
            const matcher = detailUrlOf(c6b.id);
            const handler = (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                n++;
                if (n === 1) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '单据状态刚刚变化', code: 'SYS_DETAIL_STALE' }) });
                return route.continue();
            };
            await page.route(matcher, handler);
            await openDetail(page, c6b.id);
            await shotOnFail(page, n === 2, 'c6b-two-gets', `第一次 409、第二次放行：详情 GET 共 2 次（实得 ${n}）`);
            await shotOnFail(page, (await badgeText(page)) === '线上异常' && (await page.locator('.si-of-alert').count()) === 1, 'c6b-rendered', '详情正常渲染（徽章线上异常、提示条在）');
            const toastTxt = await page.evaluate(() => { const c = document.getElementById('toast-container'); return c ? c.innerText.trim() : ''; });
            await shotOnFail(page, toastTxt === '', 'c6b-no-toast', `没有错误 toast（实得「${toastTxt}」）`);
            await page.unroute(matcher, handler);
            await page.close();
        }
        {
            // (b) 两次都 409：抽屉体出现提示与「刷新」按钮；取消拦截后点按钮，详情恢复
            const page = await loginPage(browser, adminTok);
            let n = 0;
            const matcher = detailUrlOf(c6b.id);
            const handler = (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                n++;
                return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '单据状态刚刚变化', code: 'SYS_DETAIL_STALE' }) });
            };
            await page.route(matcher, handler);
            await page.goto(`${BASE_URL}/Sys_Iteration.html?issue=${c6b.id}`);
            await waitCond(page, '抽屉体出现「单据状态刚刚变化，请点刷新重试」', () => { const b = document.getElementById('siDBody'); return !!b && b.innerText.includes('单据状态刚刚变化，请点刷新重试'); });
            await shotOnFail(page, n === 2, 'c6c-two-gets', `两次都 409：详情 GET 恰 2 次（实得 ${n}）`);
            const refreshBtn = page.locator('#siDBody').getByRole('button', { name: '刷新', exact: true });
            await shotOnFail(page, (await refreshBtn.count()) === 1, 'c6c-refresh-btn', '抽屉体里有「刷新」按钮');
            const toastTxt = await page.evaluate(() => { const c = document.getElementById('toast-container'); return c ? c.innerText.trim() : ''; });
            await shotOnFail(page, toastTxt === '' && await page.evaluate(() => document.getElementById('siDrawer').classList.contains('open')), 'c6c-no-toast-open', `没有错误 toast、抽屉没关（toast「${toastTxt}」）`);
            await page.unroute(matcher, handler);
            await refreshBtn.click();
            await waitCond(page, '取消拦截后点「刷新」，详情恢复渲染', (i) => typeof siDetail !== 'undefined' && siDetail && siDetail.issue && siDetail.issue.id === i && !!document.querySelector('#siDActions') && document.querySelector('#siDActions').innerHTML.trim() !== '', c6b.id);
            await shotOnFail(page, (await badgeText(page)) === '线上异常' && (await page.locator('.si-of-alert').count()) === 1, 'c6c-recovered', '刷新后徽章线上异常、提示条在');
            await page.close();
        }

        // ═══ C6d（codex 650 C-1）：A 的详情 GET 延迟后返回 404，期间切到 B：B 的抽屉不被误关、不弹 A 的错误 ═══
        console.log('\n── C6d：切走的单的 404 不误关当前抽屉 ──');
        {
            const a = await mkOnline('C6dA', [[DEV_A, 'code_submitted']]);
            const b = await mkOnline('C6dB', [[DEV_A, 'code_submitted']]);
            const page = await loginPage(browser, adminTok);
            await page.goto(`${BASE_URL}/Sys_Iteration.html`);
            await page.waitForFunction(() => typeof siOpenDrawer === 'function' && typeof siDetail !== 'undefined', null, { timeout: 15000 });
            let release = null;
            const gate = new Promise((r) => { release = r; });
            let aGets = 0;
            const matcher = detailUrlOf(a);
            const handler = async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                aGets++;
                await gate;
                return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: '单据不存在（A）', code: 'NOT_FOUND' }) });
            };
            await page.route(matcher, handler);
            await hookRenderDrawer(page);
            await slowDetailBody(page, `/api/sys-issues/${a}`, SLOW_BODY_MS);
            await page.evaluate((id) => { siOpenDrawer(id); }, a);   // 不 await：A 的详情 GET 被拦住
            const t0 = Date.now();
            while (aGets < 1 && Date.now() - t0 < 5000) await page.waitForTimeout(50);
            await shotOnFail(page, aGets === 1, 'c6d-a-get-held', `A 的详情 GET 已发出并被拦住（实得 ${aGets} 次）`);
            await page.evaluate((id) => { siOpenDrawer(id); }, b);   // 期间切到 B
            await waitCond(page, 'B 的详情渲染完成', (i) => siDetail && siDetail.issue && siDetail.issue.id === i && !!document.querySelector('#siDActions') && document.querySelector('#siDActions').innerHTML.trim() !== '', b);
            // 放行前先挂等待 A 的详情回包；完成信号 = 页面自己对 A 的 siRenderDrawer 调用 promise settle（含响应体解析与全部后续处理），不靠固定睡眠 / rAF
            const aRespP = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sys-issues/${a}` && r.request().method() === 'GET', { timeout: 10000 });
            const doneP = drawerCallsDone(page);
            const tRel = Date.now();
            release();   // 放行 A 的 404（页面侧 json() 再推迟 SLOW_BODY_MS）
            const aResp = await aRespP;
            await shotOnFail(page, aResp.status() === 404, 'c6d-a-resp-404', `A 的迟到回包确为 404（实得 ${aResp.status()}）`);
            const done = await doneP;
            const waitedMs = Date.now() - tRel;
            //   A 的迟到响应在 siRenderDrawer 首个 await 后的过期核对处（siOpenId 与 siDrawerGen 两项）直接返回，不弹错、不关抽屉、不再调 siRenderDrawer。
            //   预期调用数（逐一核实）：本例只有两次 siOpenDrawer 经全局名调用 siRenderDrawer——A 一次（挂起的 404）、B 一次；页面内没有别的触发点
            //   （siAfterAction / 刷新按钮 / 抽屉内重渲都没被触发）。上一批的日志也是 A 结束 1 次、B 结束 1 次。
            await checkCompletion(page, 'c6d', '', done, a, b, 1, waitedMs, { a: 1, b: 1 });
            const state = await page.evaluate(() => ({ open: document.getElementById('siDrawer').classList.contains('open'), id: siDetail && siDetail.issue && siDetail.issue.id, toast: (document.getElementById('toast-container') || { innerText: '' }).innerText, openId: siOpenId }));
            await shotOnFail(page, state.open && state.id === b && state.openId === b, 'c6d-b-kept', `B 的抽屉与详情仍在（open=${state.open} 详情单=${state.id} 打开单=${state.openId}，期望 ${b}）`);
            await shotOnFail(page, !state.toast.includes('单据不存在') && !state.toast.includes('加载详情失败'), 'c6d-no-a-toast', `没有 A 的错误 toast（实得「${state.toast.trim()}」）`);
            await recheckCallStarts(page, 'c6d', '', a, b, { a: 1, b: 1 });
            await page.unroute(matcher, handler);
            await page.close();
        }

        // ═══ C6e（R3b 修复批 1 预筛 LOW-1）：A 的详情 GET 第 1 次立即 409 SYS_DETAIL_STALE，第 2 次（重取）被挂起；
        //   重取挂起期间切到 B，再放行 A 的第 2 次回包——分两例：回 404 / 回 409。B 的抽屉、详情、操作栏都不受影响 ═══
        console.log('\n── C6e：重取期间切走——A 的迟到 404 / 409 不误关、不覆盖当前抽屉 ──');
        for (const late of [{ status: 404, code: 'NOT_FOUND', text: '单据不存在（A·重取）' }, { status: 409, code: 'SYS_DETAIL_STALE', text: '单据状态刚刚变化（A·重取）' }]) {
            const a = await mkOnline(`C6eA${late.status}`, [[DEV_A, 'code_submitted']]);
            const b = await mkOnline(`C6eB${late.status}`, [[DEV_A, 'code_submitted']]);
            const page = await loginPage(browser, adminTok);
            await page.goto(`${BASE_URL}/Sys_Iteration.html`);
            await page.waitForFunction(() => typeof siOpenDrawer === 'function' && typeof siDetail !== 'undefined', null, { timeout: 15000 });
            let release = null;
            const gate = new Promise((r) => { release = r; });
            let aGets = 0;
            const matcher = detailUrlOf(a);
            const handler = async (route) => {
                if (route.request().method() !== 'GET') return route.continue();
                aGets++;
                if (aGets === 1) return route.fulfill({ status: 409, contentType: 'application/json', body: JSON.stringify({ error: '单据状态刚刚变化', code: 'SYS_DETAIL_STALE' }) });
                await gate;   // 第 2 次（重取）挂起
                return route.fulfill({ status: late.status, contentType: 'application/json', body: JSON.stringify({ error: late.text, code: late.code }) });
            };
            await page.route(matcher, handler);
            await hookRenderDrawer(page);
            await slowDetailBody(page, `/api/sys-issues/${a}`, SLOW_BODY_MS);
            await page.evaluate((id) => { siOpenDrawer(id); }, a);
            const t0 = Date.now();
            while (aGets < 2 && Date.now() - t0 < 8000) await page.waitForTimeout(50);
            await shotOnFail(page, aGets === 2, `c6e-${late.status}-retry-held`, `[${late.status}] A 的第 1 次详情 GET 回 409、第 2 次（重取）已发出并被挂起（实得 ${aGets} 次）`);
            await page.evaluate((id) => { siOpenDrawer(id); }, b);   // 重取挂起期间切到 B
            await waitCond(page, `[${late.status}] B 的详情渲染完成`, (i) => siDetail && siDetail.issue && siDetail.issue.id === i && !!document.querySelector('#siDActions') && document.querySelector('#siDActions').innerHTML.trim() !== '', b);
            const aRespP = page.waitForResponse((r) => new URL(r.url()).pathname === `/api/sys-issues/${a}` && r.request().method() === 'GET' && r.status() === late.status, { timeout: 10000 });
            const doneP = drawerCallsDone(page);
            const tRel = Date.now();
            release();
            const aResp = await aRespP;
            await shotOnFail(page, aResp.status() === late.status, `c6e-${late.status}-resp`, `[${late.status}] A 的迟到回包状态 = ${late.status}（实得 ${aResp.status()}）`);
            const done = await doneP;   // 完成信号：A 的 siRenderDrawer 调用 settle（见 hookRenderDrawer），不靠 rAF
            const waitedMs = Date.now() - tRel;
            //   预期调用数（逐一核实）：A 的重取发生在 siRenderDrawer 内部（直接调 siApi，不经 window.siRenderDrawer），所以 404 / 409 两例都是 A 一次、B 一次；
            //   req=2：重取那一次 GET（按发起顺序编号，第 1 次是立即回 409 的首次请求）。
            await checkCompletion(page, `c6e-${late.status}`, `[${late.status}] `, done, a, b, 2, waitedMs, { a: 1, b: 1 });
            const st = await page.evaluate(() => ({
                open: document.getElementById('siDrawer').classList.contains('open'), id: siDetail && siDetail.issue && siDetail.issue.id, openId: siOpenId,
                toast: (document.getElementById('toast-container') || { innerText: '' }).innerText,
                body: (document.getElementById('siDBody') || { innerText: '' }).innerText, actions: (document.getElementById('siDActions') || { innerHTML: '' }).innerHTML.trim().length,
            }));
            await shotOnFail(page, st.open && st.id === b && st.openId === b, `c6e-${late.status}-b-kept`, `[${late.status}] B 的抽屉仍开、siDetail 与 siOpenId 都是 B（开=${st.open} 详情=${st.id} 打开=${st.openId}，期望 ${b}）`);
            await shotOnFail(page, !st.toast.includes('单据不存在') && !st.toast.includes('加载详情失败') && !st.toast.includes('单据状态刚刚变化'), `c6e-${late.status}-no-a-toast`, `[${late.status}] 没有 A 的提示（toast「${st.toast.trim()}」）`);
            await shotOnFail(page, !st.body.includes('单据状态刚刚变化，请点刷新重试') && st.actions > 0, `c6e-${late.status}-b-actions`, `[${late.status}] B 的抽屉体没被「请点刷新重试」覆盖，操作栏还在（操作栏 HTML ${st.actions} 字符）`);
            await recheckCallStarts(page, `c6e-${late.status}`, `[${late.status}] `, a, b, { a: 1, b: 1 });
            await page.unroute(matcher, handler);
            await page.close();
        }

        // ═══ C6f（R3-V M-1，codex 655）：同一张单的旧响应最晚返回——只靠 siOpenId 拦不住，要靠 siDrawerGen 代际 ═══
        //   六例（另加 retry404 / retry409 两例钉重取那一步的代际核对，见 c6fCases 里的注释）：A → B → A 三例（第一次 A 挂起，B 渲染，第二次 A 先返回并渲染，再放行第一次 A；放行的回包分别是 200（内容不同：标题改成旧响应标题）/ 404 / 两次 409 SYS_DETAIL_STALE），
        //   与同单连续刷新一例（A 已渲染后连续两次 siRenderDrawer(A)，第一次挂起，第二次先返回，再放行第一次；回包 200 内容不同）。
        //   断言：抽屉仍是第二次 A 的内容（标题 = 库里真实标题）、没被关闭或替换为「请点刷新重试」、没有旧请求的 toast、旧调用没有发出自动重取（A 的详情 GET 总数 = 预期）。
        console.log('\n── C6f：同单逆序回包——A→B→A / 同单连续刷新，旧响应不覆盖、不关闭较新一次渲染 ──');
        {
            const C6F_OLD_TITLE = 'C6f旧响应标题';
            const stale409 = JSON.stringify({ error: '单据状态刚刚变化', code: 'SYS_DETAIL_STALE' });
            const c6fCases = [
                { key: '200', kind: 'abA', gets: 2, plan: (n) => (n === 1 ? 'hold-200' : 'real') },
                { key: '404', kind: 'abA', gets: 2, plan: (n) => (n === 1 ? 'hold-404' : 'real') },
                { key: '409x2', kind: 'abA', gets: 2, plan: (n) => (n === 1 ? 'hold-409' : (n === 2 ? 'real' : 'stale409')) },
                { key: 'refresh200', kind: 'refresh', gets: 3, plan: (n) => (n === 2 ? 'hold-200' : 'real') },
                //   重取那一步的代际核对（第二处 await）：第一次 A 的首次 GET 立即回 409（触发自动重取），重取被挂起；期间同一张单再开一次（第二次 A，GET 放行并渲染）；再放行重取的回包（404 / 409）。
                //   只靠 siOpenId 时，旧调用的重取回包 404 会弹错并关抽屉、回包 409 会把抽屉体换成「请点刷新重试」。
                { key: 'retry404', kind: 'retryA', gets: 3, plan: (n) => (n === 1 ? 'stale409' : (n === 2 ? 'hold-404' : 'real')) },
                { key: 'retry409', kind: 'retryA', gets: 3, plan: (n) => (n === 1 ? 'stale409' : (n === 2 ? 'hold-409' : 'real')) },
            ];
            for (const cs of c6fCases) {
                const L = `[${cs.key}] `;
                const a = (await mkFault(`C6f${cs.key}A`, [[DEV_A, 'code_submitted']], adminTok)).id;
                const realTitle = (await dbGet('SELECT title FROM sys_issues WHERE id = ?', [a])).title;
                const b = cs.kind === 'abA' ? await mkOnline(`C6f${cs.key}B`, [[DEV_A, 'code_submitted']]) : -1;
                const page = await loginPage(browser, adminTok);
                await page.goto(`${BASE_URL}/Sys_Iteration.html`);
                await page.waitForFunction(() => typeof siOpenDrawer === 'function' && typeof siDetail !== 'undefined', null, { timeout: 15000 });
                let release = null;
                const gate = new Promise((r) => { release = r; });
                let n = 0;
                let held = 0;
                const matcher = detailUrlOf(a);
                const handler = async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    n++;
                    const p = cs.plan(n);
                    if (p === 'real') return route.continue();
                    if (p === 'stale409') return route.fulfill({ status: 409, contentType: 'application/json', body: stale409 });
                    held++;
                    await gate;
                    if (p === 'hold-404') return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: '单据不存在（旧响应）', code: 'NOT_FOUND' }) });
                    if (p === 'hold-409') return route.fulfill({ status: 409, contentType: 'application/json', body: stale409 });
                    const resp = await route.fetch();
                    const j = await resp.json();
                    j.issue = Object.assign({}, j.issue, { title: C6F_OLD_TITLE });
                    return route.fulfill({ response: resp, json: j });
                };
                await page.route(matcher, handler);
                await hookRenderDrawer(page);
                await slowDetailBody(page, `/api/sys-issues/${a}`, SLOW_BODY_MS);
                const waitHeld = async (k, tag) => {
                    const t0 = Date.now();
                    while (held < k && Date.now() - t0 < 8000) await page.waitForTimeout(50);
                    await shotOnFail(page, held === k, `c6f-${cs.key}-${tag}`, `${L}${tag}：被挂起的详情 GET 恰 ${k} 个（实得 ${held}，A 的详情 GET 共 ${n} 次）`);
                };
                const waitEnds = (id, k) => page.waitForFunction(([i, kk]) => window.__rdEv.filter((e) => e.ev === 'call-end' && e.id === i).length >= kk, [id, k], { timeout: 10000 }).then(() => true).catch(() => false);
                let heldReq = 1;
                if (cs.kind === 'abA') {
                    await page.evaluate((id) => { siOpenDrawer(id); }, a);                 // 第一次 A：GET 被挂起
                    await waitHeld(1, 'held-first-a');
                    await page.evaluate((id) => { siOpenDrawer(id); }, b);                 // 切到 B
                    await shotOnFail(page, await waitEnds(b, 1), `c6f-${cs.key}-b-rendered`, `${L}B 的渲染完成（B 的 siRenderDrawer 调用结束）`);
                    await page.evaluate((id) => { siOpenDrawer(id); }, a);                 // 第二次 A：不被拦，先返回并渲染
                    await shotOnFail(page, await waitEnds(a, 1), `c6f-${cs.key}-second-a-rendered`, `${L}第二次 A 先返回并渲染完成（A 的 siRenderDrawer 已有 1 次结束，被挂起的第一次还没结束）`);
                } else if (cs.kind === 'retryA') {
                    heldReq = 2;
                    await page.evaluate((id) => { siOpenDrawer(id); }, a);                 // 第一次 A：首次 GET 立即 409，自动重取（第 2 个 GET）被挂起
                    await waitHeld(1, 'held-retry');
                    await page.evaluate((id) => { siOpenDrawer(id); }, a);                 // 同一张单再开一次：第 3 个 GET 放行并渲染
                    await shotOnFail(page, await waitEnds(a, 1), `c6f-${cs.key}-second-a-rendered`, `${L}第二次 A 先返回并渲染完成（A 的 siRenderDrawer 已有 1 次结束，第一次的重取还挂着）`);
                } else {
                    heldReq = 2;
                    await page.evaluate((id) => { siOpenDrawer(id); }, a);                 // 打开 A（第 1 个 GET，放行）
                    await shotOnFail(page, await waitEnds(a, 1), `c6f-${cs.key}-open-rendered`, `${L}A 已打开并渲染完成`);
                    await page.evaluate((id) => { window.siRenderDrawer(id); }, a);        // 第一次刷新：第 2 个 GET 被挂起
                    await waitHeld(1, 'held-first-refresh');
                    await page.evaluate((id) => { window.siRenderDrawer(id); }, a);        // 第二次刷新：先返回并渲染
                    await shotOnFail(page, await waitEnds(a, 2), `c6f-${cs.key}-second-refresh-rendered`, `${L}第二次刷新先返回并渲染完成（A 已有 2 次结束，被挂起的那次还没结束）`);
                }
                const pre = await page.evaluate(() => ({ openId: siOpenId, title: siDetail && siDetail.issue && siDetail.issue.title, id: siDetail && siDetail.issue && siDetail.issue.id }));
                await shotOnFail(page, pre.openId === a && pre.id === a && pre.title === realTitle, `c6f-${cs.key}-pre-release`, `${L}放行前抽屉已是第二次 A 的内容（打开单 ${pre.openId}、详情单 ${pre.id}、标题 ${JSON.stringify(pre.title)}，期望 ${a} / ${JSON.stringify(realTitle)}）`);
                const doneP = drawerCallsDone(page);
                const tRel = Date.now();
                release();   // 放行被挂起的旧响应（页面侧 json() 再推迟 SLOW_BODY_MS）
                const done = await doneP;
                const waitedMs = Date.now() - tRel;
                await checkHeldLate(page, `c6f-${cs.key}`, L, done, a, b, heldReq, (cs.kind === 'abA' ? { a: 2, b: 1 } : (cs.kind === 'retryA' ? { a: 2, b: 0 } : { a: 3, b: 0 })), waitedMs);
                const st = await page.evaluate(() => ({
                    open: document.getElementById('siDrawer').classList.contains('open'), openId: siOpenId,
                    id: siDetail && siDetail.issue && siDetail.issue.id, title: siDetail && siDetail.issue && siDetail.issue.title,
                    domTitle: (document.getElementById('siDTitle') || { innerText: '' }).innerText,
                    toast: (document.getElementById('toast-container') || { innerText: '' }).innerText,
                    body: (document.getElementById('siDBody') || { innerText: '' }).innerText,
                    actions: (document.getElementById('siDActions') || { innerHTML: '' }).innerHTML.trim().length,
                }));
                await shotOnFail(page, st.open && st.openId === a && st.id === a && st.title === realTitle && st.domTitle.includes(realTitle) && !st.domTitle.includes(C6F_OLD_TITLE) && !st.title.includes(C6F_OLD_TITLE), `c6f-${cs.key}-kept`,
                    `${L}旧响应放行后抽屉仍开、仍是第二次 A 的内容（开=${st.open} 打开单=${st.openId} 详情单=${st.id} 标题=${JSON.stringify(st.title)} 抽屉标题=${JSON.stringify(st.domTitle)}，期望标题 ${JSON.stringify(realTitle)}）`);
                await shotOnFail(page, !st.toast.includes('单据不存在') && !st.toast.includes('加载详情失败') && !st.toast.includes('单据状态刚刚变化'), `c6f-${cs.key}-no-old-toast`, `${L}没有旧请求的 toast（实得「${st.toast.trim()}」）`);
                await shotOnFail(page, !st.body.includes('单据状态刚刚变化，请点刷新重试') && st.actions > 0, `c6f-${cs.key}-body-actions`, `${L}抽屉体没被「请点刷新重试」覆盖，操作栏还在（操作栏 HTML ${st.actions} 字符）`);
                await shotOnFail(page, n === cs.gets, `c6f-${cs.key}-no-retry`, `${L}旧调用没有发出自动重取：A 的详情 GET 共 ${n} 次（预期 ${cs.gets}）`);
                await recheckCallStarts(page, `c6f-${cs.key}`, L, a, b, (cs.kind === 'abA' ? { a: 2, b: 1 } : (cs.kind === 'retryA' ? { a: 2, b: 0 } : { a: 3, b: 0 })));
                await page.unroute(matcher, handler);
                await page.close();
            }
        }

        // ═══ C6g（R3-V 修复批 5 F5-1，预筛 8b0c8f15 LOW-1）：被后一次渲染取代的 siRenderDrawer，要等最新一次渲染结束再返回 ═══
        //   语义：`await siRenderDrawer(...)` 返回时抽屉至少与本次调用一样新。通知域哨兵（siRefreshAndDetectStale）靠「siAfterAction 返回后哨兵节点是否还挂在文档里」判刷新成败，
        //   被取代的调用若提前返回，后一次渲染还没落 DOM，哨兵仍在 → 误弹「详情刷新失败」。
        //   两例（同一张已登记线上异常的单，抽屉已打开）：
        //     [render]   页面里连续两次 siRenderDrawer(A)：第 1 次的详情 GET（#2）与第 2 次的 GET（#3）都被挂起；先放行 #2（第 1 次拿到响应、发现被取代），
        //                此时第 1 次的 promise 必须仍未结束（最新一次渲染还没完成）；再放行 #3（回包标题改成 C6G_NEW_TITLE，只有第二次渲染里才有）；
        //                断言第 1 次 promise 结束的那一刻，抽屉里已是第二次渲染的内容（siDetail 标题与抽屉标题都是新标题），且第 1 次的 call-end 在 #3 解析完成之后。
        //     [sentinel] 同样的交错，但两次调用都走真实通知刷新路径 siRefreshAfterNotify（哨兵 = 抽屉操作栏节点，渲染会整体替换它）：
        //                断言两次都返回 true（刷新生效）、没有弹「详情刷新失败」toast；第 1 次放行 #2 之后仍未返回。
        //   完成信号：页面侧 call-start / call-end（hookRenderDrawer）+ parse-done（slowDetailBody）事件序号；放行 #2 之后等 parse-done(第 2 次 GET) 再让出一个宏任务，才断言「第 1 次仍未结束」。
        console.log('\n── C6g：被取代的渲染等最新一次渲染结束再返回（render 直调 / 通知哨兵）──');
        {
            const C6G_NEW_TITLE = 'C6g第二次渲染标题';
            for (const kind of ['render', 'sentinel']) {
                const L = `[${kind}] `;
                const a = (await mkFault(`C6g${kind}A`, [[DEV_A, 'code_submitted']], adminTok)).id;
                const realTitle = (await dbGet('SELECT title FROM sys_issues WHERE id = ?', [a])).title;
                const page = await loginPage(browser, adminTok);
                await page.goto(`${BASE_URL}/Sys_Iteration.html`);
                await page.waitForFunction(() => typeof siOpenDrawer === 'function' && typeof siDetail !== 'undefined', null, { timeout: 15000 });
                let rel1 = null, rel2 = null;
                const gate1 = new Promise((r) => { rel1 = r; });
                const gate2 = new Promise((r) => { rel2 = r; });
                let n = 0;
                let held = 0;
                const matcher = detailUrlOf(a);
                const handler = async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    n++;
                    const k = n;
                    if (k === 1 || k > 3) return route.continue();   // #1 = 打开抽屉
                    held++;
                    await (k === 2 ? gate1 : gate2);
                    if (k === 2) return route.continue();            // 第 1 次调用的回包：原样
                    const resp = await route.fetch();                // 第 2 次调用的回包：标题改成新标题
                    const j = await resp.json();
                    j.issue = Object.assign({}, j.issue, { title: C6G_NEW_TITLE });
                    return route.fulfill({ response: resp, json: j });
                };
                await page.route(matcher, handler);
                await hookRenderDrawer(page);
                await slowDetailBody(page, `/api/sys-issues/${a}`, 100);
                const waitHeld = async (k, tag) => {
                    const t0 = Date.now();
                    while (held < k && Date.now() - t0 < 8000) await page.waitForTimeout(50);
                    await shotOnFail(page, held === k, `c6g-${kind}-${tag}`, `${L}${tag}：被挂起的详情 GET 恰 ${k} 个（实得 ${held}，A 的详情 GET 共 ${n} 次）`);
                };
                const waitStarts = (k) => page.waitForFunction(([i, kk]) => window.__rdEv.filter((e) => e.ev === 'call-start' && e.id === i).length >= kk, [a, k], { timeout: 10000 }).then(() => true).catch(() => false);
                const waitEnds = (k) => page.waitForFunction(([i, kk]) => window.__rdEv.filter((e) => e.ev === 'call-end' && e.id === i).length >= kk, [a, k], { timeout: 10000 }).then(() => true).catch(() => false);
                await page.evaluate((id) => { siOpenDrawer(id); }, a);                       // #1：打开抽屉（放行）
                await shotOnFail(page, await waitEnds(1), `c6g-${kind}-open-rendered`, `${L}A 已打开并渲染完成`);
                // 页面侧调用器：第 1 / 第 2 次调用；结束时抓一份「抽屉此刻的内容」
                await page.evaluate(([k, id]) => {
                    window.__g = { kind: k, p1done: false, p2done: false, r1: null, r2: null, atP1: null, atP2: null, err: [] };
                    window.__gSnap = () => ({ title: siDetail && siDetail.issue && siDetail.issue.title, dom: (document.getElementById('siDTitle') || { innerText: '' }).innerText, toast: (document.getElementById('toast-container') || { innerText: '' }).innerText });
                    window.__gCall = (which) => {
                        const lock = { btns: [document.getElementById('siDActions')], restore() {} };   // 哨兵：渲染会整体替换的操作栏节点
                        const p = k === 'render' ? window.siRenderDrawer(id) : window.siRefreshAfterNotify(lock, '测试行');
                        window.__g[which === 1 ? 'p1' : 'p2'] = Promise.resolve(p).then((v) => {
                            window.__g['r' + which] = v === undefined ? 'void' : v;
                            window.__g['p' + which + 'done'] = true;
                            window.__g['atP' + which] = window.__gSnap();
                        }, (e) => { window.__g.err.push('call' + which + ':' + (e && e.message)); window.__g['p' + which + 'done'] = true; });
                    };
                }, [kind, a]);
                await page.evaluate(() => window.__gCall(1));                                // 第 1 次调用：GET #2 被挂起
                await waitHeld(1, 'held-first');
                await shotOnFail(page, await waitStarts(2), `c6g-${kind}-first-started`, `${L}第 1 次调用的 siRenderDrawer 已开始（A 共 2 次 call-start）`);
                await page.evaluate(() => window.__gCall(2));                                // 第 2 次调用：GET #3 被挂起，第 1 次因此被取代
                await waitHeld(2, 'held-second');
                await shotOnFail(page, await waitStarts(3), `c6g-${kind}-second-started`, `${L}第 2 次调用的 siRenderDrawer 已开始（A 共 3 次 call-start）`);
                rel1();                                                                      // 放行第 1 次的回包：它发现被取代
                await waitCond(page, `${L}第 1 次调用的响应体解析完成（第 2 次 GET 的 parse-done）`, () => window.__rdEv.some((e) => e.ev === 'parse-done' && e.req === 2));
                await page.evaluate(() => new Promise((r) => setTimeout(r, 50)));            // 让出宏任务：第 1 次的 Body 与外壳的后续微任务都已跑完
                const mid = await page.evaluate(() => ({ p1done: window.__g.p1done, ends: window.__rdEv.filter((e) => e.ev === 'call-end').length, snap: window.__gSnap() }));
                await shotOnFail(page, mid.p1done === false, `c6g-${kind}-p1-pending`, `${L}放行第 1 次的回包后、最新一次渲染（GET #3）还没完成时，第 1 次调用不得返回（p1done=${mid.p1done}；抽屉标题此刻 ${JSON.stringify(mid.snap.title)}）`);
                await shotOnFail(page, mid.ends === 1, `c6g-${kind}-p1-call-not-ended`, `${L}此刻 siRenderDrawer 的 call-end 只有 1 个（打开抽屉那一次；第 1、2 次调用都未结束；实得 ${mid.ends} 个 call-end 事件）`);
                rel2();                                                                      // 放行第 2 次（最新一次）的回包
                const bothDone = await page.evaluate(() => Promise.race([Promise.all([window.__g.p1, window.__g.p2]).then(() => 'done'), new Promise((r) => setTimeout(() => r('timeout'), 10000))]));
                await shotOnFail(page, bothDone === 'done', `c6g-${kind}-both-done`, `${L}两次调用都在放行最新一次后结束（${bothDone}）`);
                const doneP = drawerCallsDone(page);
                const done = await doneP;
                const g = await page.evaluate(() => ({ p1done: window.__g.p1done, p2done: window.__g.p2done, r1: window.__g.r1, r2: window.__g.r2, atP1: window.__g.atP1, atP2: window.__g.atP2, err: window.__g.err, toast: (document.getElementById('toast-container') || { innerText: '' }).innerText }));
                const evs = done.events;
                const pd3 = evs.findIndex((e) => e.ev === 'parse-done' && e.path === `/api/sys-issues/${a}` && e.req === 3);
                const endIdx = [];
                evs.forEach((e, i) => { if (e.ev === 'call-end' && e.id === a) endIdx.push(i); });
                await shotOnFail(page, g.err.length === 0 && done.results.length >= 1 && done.results.every((x) => x.result === 'ok'), `c6g-${kind}-all-ok`, `${L}全部 siRenderDrawer 调用 ok、两次页面侧调用无异常（${JSON.stringify(done.results)} / ${JSON.stringify(g.err)}）`);
                await shotOnFail(page, g.atP1 && g.atP1.title === C6G_NEW_TITLE && g.atP1.dom.includes(C6G_NEW_TITLE), `c6g-${kind}-p1-sees-latest`, `${L}第 1 次调用返回的那一刻，抽屉已是第二次（最新一次）渲染的内容（siDetail 标题 ${JSON.stringify(g.atP1 && g.atP1.title)}、抽屉标题 ${JSON.stringify(g.atP1 && g.atP1.dom)}，期望含 ${JSON.stringify(C6G_NEW_TITLE)}；真实标题 ${JSON.stringify(realTitle)}）`);
                await shotOnFail(page, g.atP2 && g.atP2.title === C6G_NEW_TITLE && g.atP2.dom.includes(C6G_NEW_TITLE), `c6g-${kind}-p2-sees-latest`, `${L}第 2 次（最新一次）调用返回时抽屉是它自己的内容（${JSON.stringify(g.atP2 && g.atP2.dom)}）`);
                await shotOnFail(page, pd3 >= 0 && endIdx.length === 3 && endIdx[1] > pd3 && endIdx[2] > pd3, `c6g-${kind}-order`, `${L}事件顺序：第 1 次调用的 call-end(#${endIdx[1]}) 与第 2 次的(#${endIdx[2]}) 都在 #3 的解析完成(#${pd3}) 之后；A 的 call-end 共 ${endIdx.length} 个（预期 3：打开 + 两次调用）`);
                if (kind === 'sentinel') {
                    await shotOnFail(page, g.r1 === true && g.r2 === true, `c6g-${kind}-refresh-effective`, `${L}两次通知刷新都判刷新生效（siRefreshAfterNotify 返回 true；实得 r1=${JSON.stringify(g.r1)} r2=${JSON.stringify(g.r2)}）`);
                    await shotOnFail(page, !g.toast.includes('详情刷新失败'), `c6g-${kind}-no-stale-toast`, `${L}没有误弹「详情刷新失败」toast（实得「${g.toast.trim()}」）`);
                } else {
                    await shotOnFail(page, !g.toast.includes('加载详情失败') && !g.toast.includes('单据状态刚刚变化'), `c6g-${kind}-no-toast`, `${L}没有加载失败类 toast（实得「${g.toast.trim()}」）`);
                }
                await shotOnFail(page, page._pageErrors.length === 0, `c6g-${kind}-no-pageerror`, `${L}无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
                await shotOnFail(page, n === 3, `c6g-${kind}-get-count`, `${L}A 的详情 GET 共 3 次（打开 + 两次调用，没有多余重取；实得 ${n}）`);
                rel1(); rel2();
                await recheckCallStarts(page, `c6g-${kind}`, L, a, -1, { a: 3, b: 0 });
                await page.unroute(matcher, handler);
                await page.close();
            }
            //   [close] 关抽屉导致的过期：此时「最新一次渲染」就是这次调用自己（siDrawerLatestRender === run），外壳不能等自己（latest !== run 守卫）——否则永远挂住。
            //   siRenderDrawer(A) 的 GET 被挂起 → siCloseDrawer() → 放行回包：调用必须在 10s 内结束（不是 timeout），抽屉保持关闭、没有 toast。
            {
                const L = '[close] ';
                const a = (await mkFault('C6gcloseA', [[DEV_A, 'code_submitted']], adminTok)).id;
                const page = await loginPage(browser, adminTok);
                await page.goto(`${BASE_URL}/Sys_Iteration.html`);
                await page.waitForFunction(() => typeof siOpenDrawer === 'function' && typeof siDetail !== 'undefined', null, { timeout: 15000 });
                let rel = null;
                const gate = new Promise((r) => { rel = r; });
                let n = 0;
                let held = 0;
                const matcher = detailUrlOf(a);
                const handler = async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    n++;
                    if (n !== 2) return route.continue();   // #1 = 打开抽屉
                    held++;
                    await gate;
                    return route.continue();
                };
                await page.route(matcher, handler);
                await hookRenderDrawer(page);
                await page.evaluate((id) => { siOpenDrawer(id); }, a);
                await shotOnFail(page, await page.waitForFunction((i) => window.__rdEv.filter((e) => e.ev === 'call-end' && e.id === i).length >= 1, a, { timeout: 10000 }).then(() => true).catch(() => false), 'c6g-close-open-rendered', `${L}A 已打开并渲染完成`);
                await page.evaluate((id) => { window.__gClose = Promise.race([Promise.resolve(window.siRenderDrawer(id)).then(() => 'settled'), new Promise((r) => setTimeout(() => r('timeout'), 8000))]); }, a);   // GET #2 被挂起
                const t0 = Date.now();
                while (held < 1 && Date.now() - t0 < 8000) await page.waitForTimeout(50);
                await shotOnFail(page, held === 1, 'c6g-close-held', `${L}被挂起的详情 GET 恰 1 个（实得 ${held}）`);
                await page.evaluate(() => { siCloseDrawer(); });                              // 关抽屉：在飞的那次渲染因此过期，且它就是「最新一次」
                rel();
                const res = await page.evaluate(() => window.__gClose);
                await shotOnFail(page, res === 'settled', 'c6g-close-settles', `${L}关抽屉后放行回包，被取代的调用不挂住（实得 ${JSON.stringify(res)}；timeout = 外壳在等自己）`);
                const st = await page.evaluate(() => ({ open: document.getElementById('siDrawer').classList.contains('open'), openId: siOpenId, toast: (document.getElementById('toast-container') || { innerText: '' }).innerText }));
                await shotOnFail(page, st.open === false && st.openId === null && st.toast.trim() === '', 'c6g-close-stays-closed', `${L}抽屉保持关闭、没有 toast（开=${st.open} 打开单=${st.openId} toast=${JSON.stringify(st.toast.trim())}）`);
                await shotOnFail(page, page._pageErrors.length === 0, 'c6g-close-no-pageerror', `${L}无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
                rel();
                await page.unroute(matcher, handler);
                await page.close();
            }

            // ═══ C6g 扩展（修复批 6 F6-1·codex 656 M-1）：放行条件 = 「已了结代际 >= 本次代际」或「抽屉会话失效」，不再等某一个 promise ═══
            //   通用夹具 c6gScn：同一张已登记线上异常的单 A（可选 B），A 的第 k 次详情 GET 按 plan[k] 处理（k=1 是打开抽屉，恒放行）：
            //     { hold: true }  挂起到测试放行；{ title } 回包标题改成该值（区分「哪一次的内容落了 DOM」）；{ status } 直接回该状态码。
            //   页面侧调用器 __gRun(name, fn)：同步调用 fn，记录完成与完成瞬间的抽屉快照；断言「未结束」靠放行后让出 400ms 再读，只会假绿不会假红，
            //   「已结束」用 waitForFunction 等待，所以每条「应结束」的断言都是变异能抓到的。
            const C6G_OLD_TITLE = 'C6g旧响应标题';
            const c6gScn = async (tag, plan, withB) => {
                const a = (await mkFault(`C6g${tag}A`, [[DEV_A, 'code_submitted']], adminTok)).id;
                const b = withB ? (await mkFault(`C6g${tag}B`, [[DEV_A, 'code_submitted']], adminTok)).id : null;
                const realTitle = (await dbGet('SELECT title FROM sys_issues WHERE id = ?', [a])).title;
                const bTitle = b ? (await dbGet('SELECT title FROM sys_issues WHERE id = ?', [b])).title : null;
                const page = await loginPage(browser, adminTok);
                await page.goto(`${BASE_URL}/Sys_Iteration.html`);
                await page.waitForFunction(() => typeof siOpenDrawer === 'function' && typeof siDetail !== 'undefined', null, { timeout: 15000 });
                const S = { page, a, b, realTitle, bTitle, n: 0, gates: {}, L: `[${tag}] ` };
                S.gate = (k) => {
                    if (!S.gates[k]) { let rel; const p = new Promise((r) => { rel = r; }); S.gates[k] = { p, rel }; }
                    return S.gates[k];
                };
                Object.keys(plan).forEach((k) => { if (plan[k].hold) S.gate(k); });
                S.rel = (k) => S.gate(k).rel();
                const matcher = detailUrlOf(a);
                const handler = async (route) => {
                    if (route.request().method() !== 'GET') return route.continue();
                    S.n++;
                    const k = S.n;
                    const spec = plan[k];
                    if (!spec) return route.continue();
                    if (spec.hold) await S.gate(k).p;
                    try {
                        if (spec.abort) return await route.abort('failed');   // 网络失败：页面 fetch 抛 TypeError（siApi 不吞，reject 到 Body）
                        if (spec.status) return await route.fulfill({ status: spec.status, contentType: 'application/json', body: JSON.stringify({ error: 'c6g 桩：详情 GET 失败', code: spec.code }) });   // spec.code：409 SYS_DETAIL_STALE 时让 Body 走自动重取
                        if (spec.title) {
                            const resp = await route.fetch();
                            const j = await resp.json();
                            j.issue = Object.assign({}, j.issue, { title: spec.title });
                            return await route.fulfill({ response: resp, json: j });
                        }
                        return await route.continue();
                    } catch (_) { return undefined; /* 页面已关 */ }
                };
                await page.route(matcher, handler);
                await page.evaluate(() => {
                    window.__gs = {};
                    window.__gSnap = () => ({ title: siDetail && siDetail.issue && siDetail.issue.title, dom: (document.getElementById('siDTitle') || { innerText: '' }).innerText, toast: (document.getElementById('toast-container') || { innerText: '' }).innerText });
                    window.__gRun = (name, fn) => {
                        const o = window.__gs[name] = { done: false, snap: null, err: null, val: null, gen: null, errObj: null };
                        let p;
                        try { p = fn(); } catch (e) { p = Promise.reject(e); }
                        o.gen = siDrawerGen;   // 直接调 siRenderDrawer 的例子：外壳已同步自增，这就是本次调用的代际（F8-5 按它等待登记）
                        o.p = Promise.resolve(p).then((v) => { o.val = v === undefined ? 'void' : v; o.done = true; o.snap = window.__gSnap(); }, (e) => { o.err = String(e && e.message); o.errObj = e; o.done = true; });
                    };
                });
                await page.evaluate((id) => { siOpenDrawer(id); }, a);   // GET #1：打开抽屉（放行）
                await page.waitForFunction((t) => { const el = document.getElementById('siDTitle'); return !!el && el.innerText.includes(t); }, realTitle, { timeout: 10000 }).catch(() => null);
                S.run = (name, id) => page.evaluate(([nm, i]) => window.__gRun(nm, () => window.siRenderDrawer(i)), [name, id === undefined ? a : id]);
                S.arrive = async (k, tag2) => {
                    const t0 = Date.now();
                    while (S.n < k && Date.now() - t0 < 8000) await page.waitForTimeout(50);
                    await shotOnFail(page, S.n >= k, `c6g-${tag}-${tag2}`, `${S.L}${tag2}：A 的详情 GET 已到第 ${k} 次（实得 ${S.n}）`);
                };
                S.waitDone = (name, ms) => page.waitForFunction((n) => window.__gs[n] && window.__gs[n].done, name, { timeout: ms || 6000 }).then(() => true).catch(() => false);
                S.state = (name) => page.evaluate((n) => { const o = window.__gs[n]; return o ? { done: o.done, err: o.err, val: o.val, snap: o.snap } : null; }, name);
                S.stillPending = async (name, tag2, why) => {
                    await page.waitForTimeout(400);
                    const st = await S.state(name);
                    await shotOnFail(page, !!st && st.done === false, `c6g-${tag}-${tag2}`, `${S.L}${why}（done=${JSON.stringify(st && st.done)}）`);
                };
                //   [F8-5·codex 657 L-5 / F10-4·codex 658 L-4] 等「被取代的调用确实进了等待队列」：name 必须是 S.run / __gRun 已建立的调用记录，且记录里有有效代际（正整数）；
                //   名字不存在或代际无效直接判红（不再退化成「匹配任意等待者」，那样会掩盖名称拼写错误），有效时复用 waitRegisteredGen(<该记录的 gen>)。
                //   拿不到记录的调用（如通知域内部发起的渲染）：在它的刷新 GET 到达时读一次 siDrawerGen，直接用 waitRegisteredGen。
                //   400ms 的「仍未结束」判断保留作辅助，但「先挂住、再关抽屉 / 换单」类例子关抽屉前先用它，不靠时间碰运气。
                S.waitRegistered = async (name, tag2) => {
                    const gen = await page.evaluate((n) => { const o = window.__gs && window.__gs[n]; return o && Number.isInteger(o.gen) && o.gen > 0 ? o.gen : null; }, name);
                    if (gen === null) { await shotOnFail(page, false, `c6g-${tag}-${tag2}`, `${S.L}${tag2}：调用记录 ${JSON.stringify(name)} 不存在或没有有效代际（名称写错？）`); return; }
                    await S.waitRegisteredGen(gen, tag2);
                };
                //   [F9-2] 按具体代际等：拿得到被取代那次调用的代际时用（通知域内部发起的渲染，在它的刷新 GET 到达时读一次 siDrawerGen 即是）。
                S.waitRegisteredGen = async (gen, tag2) => {
                    const ok = await page.waitForFunction((g) => siDrawerWaiters.some((w) => w.gen === g), gen, { timeout: 6000 }).then(() => true).catch(() => false);
                    const ws = await page.evaluate(() => siDrawerWaiters.map((w) => w.gen));
                    await shotOnFail(page, ok, `c6g-${tag}-${tag2}`, `${S.L}${tag2}：代际 ${gen} 的调用已进入等待队列（队列代际 ${JSON.stringify(ws)}）`);
                };
                //   [F8-3·codex 657 L-3] 页面侧包装 siApi：把它抛出的原始异常对象记进 window.__rejOrig，再原样 rethrow；与外层 p 的 errObj 做 === 比对（身份，不只是文案）。
                S.wrapSiApi = () => page.evaluate(() => {
                    const orig = window.siApi;
                    window.__rejOrig = [];
                    window.siApi = async function () { try { return await orig.apply(this, arguments); } catch (e) { window.__rejOrig.push(e); throw e; } };
                });
                S.sameErr = (name) => page.evaluate((n) => ({ origCount: window.__rejOrig.length, same: window.__rejOrig.length === 1 && window.__gs[n].errObj === window.__rejOrig[0], msg: window.__rejOrig[0] && window.__rejOrig[0].message }), name);
                S.titles = () => page.evaluate(() => ({ dom: (document.getElementById('siDTitle') || { innerText: '' }).innerText, st: siDetail && siDetail.issue && siDetail.issue.title, toast: (document.getElementById('toast-container') || { innerText: '' }).innerText.trim() }));
                S.end = async () => {
                    Object.keys(S.gates).forEach((k) => S.gates[k].rel());
                    await page.unroute(matcher, handler).catch(() => null);
                    await shotOnFail(page, page._pageErrors.length === 0, `c6g-${tag}-no-pageerror`, `${S.L}无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
                    await page.close();
                };
                return S;
            };

            //   [mid] 两次调用，第 1 次的回包带「旧标题」：放行第 1 次的回包之后、放行最新一次之前，抽屉里既不是旧标题也不是新标题（被取代的调用不改 DOM）。
            {
                const S = await c6gScn('mid', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, title: C6G_NEW_TITLE } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.stillPending('p1', 'p1-waits', '放行第 1 次的回包（带旧标题）后，第 1 次调用不返回（最新一次的 GET 还挂着）');
                const t = await S.titles();
                await shotOnFail(page, t.dom.includes(S.realTitle) && !t.dom.includes(C6G_OLD_TITLE) && !t.dom.includes(C6G_NEW_TITLE) && t.st === S.realTitle, 'c6g-mid-title-neither', `${S.L}放行第 1 次回包后、放行最新一次前，抽屉标题既不是旧标题也不是新标题（抽屉 ${JSON.stringify(t.dom)}；siDetail ${JSON.stringify(t.st)}；真实 ${JSON.stringify(S.realTitle)}）`);
                S.rel(3);
                const okBoth = (await S.waitDone('p1')) && (await S.waitDone('p2'));
                const s1 = await S.state('p1'); const s2 = await S.state('p2');
                await shotOnFail(page, okBoth && s1.err === null && s2.err === null, 'c6g-mid-both-done', `${S.L}放行最新一次后两次调用都结束且无异常（p1 ${JSON.stringify(s1)} p2 ${JSON.stringify(s2)}）`);
                await shotOnFail(page, !!s1.snap && s1.snap.dom.includes(C6G_NEW_TITLE) && !s1.snap.dom.includes(C6G_OLD_TITLE) && !!s2.snap && s2.snap.dom.includes(C6G_NEW_TITLE), 'c6g-mid-final-new', `${S.L}两次调用返回时抽屉都是最新一次的内容（p1 ${JSON.stringify(s1.snap && s1.snap.dom)} p2 ${JSON.stringify(s2.snap && s2.snap.dom)}）`);
                await shotOnFail(page, S.n === 3, 'c6g-mid-get-count', `${S.L}A 的详情 GET 共 3 次（实得 ${S.n}）`);
                await S.end();
            }
            //   [chain] 三次调用 p1 / p2 / p3，回包按 1、2、3 的顺序放行：p1、p2 都要等到 p3 落地才返回；中间任一时刻抽屉都不是旧内容。
            {
                const S = await c6gScn('chain', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, title: 'C6g链第二次标题' }, 4: { hold: true, title: C6G_NEW_TITLE } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                await S.run('p3'); await S.arrive(4, 'p3-held');
                S.rel(2);
                await S.stillPending('p1', 'p1-waits-1', '放行 p1 的回包后 p1 不返回（p3 还没落地）');
                S.rel(3);
                await S.stillPending('p1', 'p1-waits-2', '再放行 p2 的回包后 p1 仍不返回（p3 还没落地）');
                await S.stillPending('p2', 'p2-waits', '放行 p2 的回包后 p2 也不返回（p3 还没落地）');
                const t = await S.titles();
                await shotOnFail(page, t.dom.includes(S.realTitle) && !t.dom.includes(C6G_OLD_TITLE) && !t.dom.includes('C6g链第二次标题') && !t.dom.includes(C6G_NEW_TITLE), 'c6g-chain-mid-title', `${S.L}p3 落地前，抽屉没被 p1 / p2 的回包改动（${JSON.stringify(t.dom)}）`);
                S.rel(4);
                const ok3 = (await S.waitDone('p1')) && (await S.waitDone('p2')) && (await S.waitDone('p3'));
                const s1 = await S.state('p1'); const s2 = await S.state('p2'); const s3 = await S.state('p3');
                await shotOnFail(page, ok3 && s1.err === null && s2.err === null && s3.err === null, 'c6g-chain-all-done', `${S.L}放行 p3 后三次调用都结束且无异常（${JSON.stringify([s1.err, s2.err, s3.err])}）`);
                await shotOnFail(page, [s1, s2, s3].every((s) => s.snap && s.snap.dom.includes(C6G_NEW_TITLE)), 'c6g-chain-all-new', `${S.L}三次调用返回的那一刻抽屉都已是 p3 的内容（${JSON.stringify([s1, s2, s3].map((s) => s.snap && s.snap.dom))}）`);
                await shotOnFail(page, S.n === 4, 'c6g-chain-get-count', `${S.L}A 的详情 GET 共 4 次（实得 ${S.n}）`);
                await S.end();
            }
            //   [latest-fails] 最新一次的详情 GET 返回 500：它按失败分支结束（弹错误提示、抽屉内容不动），被它取代的 p1 随之返回，不永远挂着。
            {
                const S = await c6gScn('fail', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, status: 500 } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.stillPending('p1', 'p1-waits', '放行 p1 的回包后，最新一次（p2）还没结束时 p1 不返回');
                S.rel(3);
                //   [F7-4] 先读 toast（失败分支弹出后只停留数秒），再等两次调用结束：p1 / p2 万一没结束时，toast 断言不受 waitDone 超时拖累而连带红
                const failToast = await page.waitForFunction(() => { const x = (document.getElementById('toast-container') || { innerText: '' }).innerText.trim(); return x || false; }, null, { timeout: 6000 }).then((h) => h.jsonValue()).catch(() => '');
                await shotOnFail(page, failToast !== '', 'c6g-fail-toast', `${S.L}最新一次返回 500 时弹了错误提示（toast ${JSON.stringify(failToast)}）`);
                const okBoth = (await S.waitDone('p1')) && (await S.waitDone('p2'));
                const s1 = await S.state('p1'); const s2 = await S.state('p2');
                await shotOnFail(page, okBoth && s1.err === null && s2.err === null, 'c6g-fail-both-done', `${S.L}最新一次返回 500 并结束后，p1 随之返回、两次都无异常（p1 ${JSON.stringify(s1)} p2 ${JSON.stringify(s2)}）`);
                const t = await S.titles();
                await shotOnFail(page, t.dom.includes(S.realTitle) && !t.dom.includes(C6G_OLD_TITLE), 'c6g-fail-drawer-untouched', `${S.L}最新一次失败时抽屉内容不动（不是 p1 的旧标题；抽屉 ${JSON.stringify(t.dom)}）`);
                await S.end();
            }
            //   [reject-latest]（修复批 7 F7-1 / F7-2）最新一次的详情 GET 网络失败（route.abort）：siApi 抛出的 reject 原样冒到调用方（p2 被拒绝），
            //   外壳 finally 仍结算它的代际，被它取代的 p1 随之返回；抽屉内容不动。
            {
                const S = await c6gScn('rejlatest', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, abort: true } });
                const { page } = S;
                await S.wrapSiApi();                                        // [F8-3] 捕获 siApi 抛出的原始异常对象
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.stillPending('p1', 'p1-waits', '放行 p1 的回包后，最新一次（p2）还没结束时 p1 不返回');
                S.rel(3);                                                   // p2 的 GET 被 abort
                const ok2 = await S.waitDone('p2');
                const ok1 = await S.waitDone('p1');
                const s1 = await S.state('p1'); const s2 = await S.state('p2');
                const idn = await S.sameErr('p2');
                await shotOnFail(page, ok2 && !!s2.err && s2.val === null, 'c6g-rejlatest-p2-rejected', `${S.L}最新一次（p2）的网络失败原样抛给调用方（p2 被拒绝；${JSON.stringify(s2)}）`);
                await shotOnFail(page, idn.same === true, 'c6g-rejlatest-same-error', `${S.L}p2 收到的异常就是 siApi 抛出的那个对象（身份 ===；siApi 抛出 ${idn.origCount} 次；${JSON.stringify(idn)}）`);
                await shotOnFail(page, /Failed to fetch/.test(idn.msg || '') && /Failed to fetch/.test(s2.err || ''), 'c6g-rejlatest-error-msg', `${S.L}辅助：异常消息匹配 /Failed to fetch/（原始 ${JSON.stringify(idn.msg)}；p2 ${JSON.stringify(s2.err)}）`);
                await shotOnFail(page, ok1 && s1.err === null, 'c6g-rejlatest-p1-released', `${S.L}p2 的 reject 也结算了它的代际：被取代的 p1 随之返回、不抛错（p1 ${JSON.stringify(s1)}）`);
                const t = await S.titles();
                await shotOnFail(page, t.dom.includes(S.realTitle) && !t.dom.includes(C6G_OLD_TITLE), 'c6g-rejlatest-drawer-untouched', `${S.L}抽屉内容不动（${JSON.stringify(t.dom)}）`);
                await S.end();
            }
            //   [reject-mid]（修复批 7 F7-1）同单三次重叠：p1 被取代并在等待；p2（已过期）的详情 GET 网络失败；p3 还没落地。
            //   p2 的 reject 发生在代际核对之前，必须按「被取代」处理（返回 true、不结算），p1 才不会被提前放行；p3 落地后 p1、p2 才都返回。
            {
                const S = await c6gScn('rejmid', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, abort: true }, 4: { hold: true, title: C6G_NEW_TITLE } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                await S.run('p3'); await S.arrive(4, 'p3-held');
                S.rel(2);
                await S.stillPending('p1', 'p1-waits-1', '放行 p1 的回包后 p1 不返回（p3 还没落地）');
                S.rel(3);                                                   // p2（已被 p3 取代）的 GET 被 abort
                await S.stillPending('p1', 'p1-waits-2', 'p2（已过期）网络失败后 p1 仍不返回（p3 还没落地；过期调用的 reject 不得结算自己的代际）');
                await S.stillPending('p2', 'p2-waits', 'p2（已过期）网络失败后 p2 自己按被取代处理、继续等待（不抛、不结束）');
                S.rel(4);
                const okAll = (await S.waitDone('p1')) && (await S.waitDone('p2')) && (await S.waitDone('p3'));
                const s1 = await S.state('p1'); const s2 = await S.state('p2'); const s3 = await S.state('p3');
                await shotOnFail(page, okAll && s1.err === null && s2.err === null && s3.err === null, 'c6g-rejmid-all-done', `${S.L}放行 p3 后三次调用都结束，过期的 p2 没有把网络失败抛给调用方（${JSON.stringify([s1.err, s2.err, s3.err])}）`);
                await shotOnFail(page, [s1, s2, s3].every((s) => s.snap && s.snap.dom.includes(C6G_NEW_TITLE)), 'c6g-rejmid-all-new', `${S.L}三次调用返回时抽屉都已是 p3 的内容（${JSON.stringify([s1, s2, s3].map((s) => s.snap && s.snap.dom))}）`);
                await S.end();
            }
            //   [reject-refetch-stale]（修复批 8 F8-4·codex 657 L-4）重取路径：p2 的首次 GET 回 409 SYS_DETAIL_STALE，Body 自动重取，重取时 p2 已被 p3 取代，重取的 GET 网络失败：
            //   过期调用的 reject 同样按被取代处理（不结算、不抛），p1 不被提前放行，p3 落地后三次都返回、无异常。
            //   时序：p2 的首次 GET 回 409 时它还是最新（过了首次核对才会重取），重取的 GET 发出后才出现 p3 取代它，之后重取的 GET 网络失败（此时 p2 已过期）。
            //   GET 序号：2 = p1，3 = p2 首次（409），4 = p2 的重取（挂起，放行时 abort），5 = p3。
            {
                const S = await c6gScn('refstale', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, status: 409, code: 'SYS_DETAIL_STALE' }, 4: { hold: true, abort: true }, 5: { hold: true, title: C6G_NEW_TITLE } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.waitRegistered('p1', 'p1-registered');
                S.rel(3);                                                   // p2 首次回 409 → 自动重取（第 4 次 GET，挂起）
                await S.arrive(4, 'p2-refetch-held');
                await S.run('p3'); await S.arrive(5, 'p3-held');            // p3 取代 p2（p2 的重取还在途）
                S.rel(4);                                                   // p2 的重取网络失败，此时 p2 已过期
                //   [F10-2·codex 658 L-2] 确定 p2 已登记（网络失败已传到页面、p2 已按被取代处理并进入等待队列），再放行 p3——不靠 400ms 碰运气；队列同时含 p1、p2 的代际。
                await S.waitRegistered('p2', 'p2-registered');
                const wq = await page.evaluate(() => ({ q: siDrawerWaiters.map((w) => w.gen).sort((x, y) => x - y), g1: window.__gs.p1.gen, g2: window.__gs.p2.gen }));
                await shotOnFail(page, wq.q.includes(wq.g1) && wq.q.includes(wq.g2) && wq.q.length === 2, 'c6g-refstale-queue-p1-p2', `${S.L}p3 落地前等待队列同时含 p1、p2 的代际（实得 ${JSON.stringify(wq)}）`);
                await S.stillPending('p1', 'p1-waits', 'p2 重取时网络失败（p2 已过期）后 p1 仍不返回（p3 还没落地）');
                await S.stillPending('p2', 'p2-waits', 'p2 重取时网络失败（已过期）按被取代处理、继续等待（不抛、不结束）');
                S.rel(5);
                const okAll = (await S.waitDone('p1')) && (await S.waitDone('p2')) && (await S.waitDone('p3'));
                const s1 = await S.state('p1'); const s2 = await S.state('p2'); const s3 = await S.state('p3');
                await shotOnFail(page, okAll && s1.err === null && s2.err === null && s3.err === null, 'c6g-refstale-all-done', `${S.L}p3 落地后三次调用都返回、过期的 p2 没有把重取的网络失败抛给调用方（${JSON.stringify([s1.err, s2.err, s3.err])}）`);
                await shotOnFail(page, [s1, s2, s3].every((s) => s.snap && s.snap.dom.includes(C6G_NEW_TITLE)), 'c6g-refstale-all-new', `${S.L}三次调用返回时抽屉都已是 p3 的内容（${JSON.stringify([s1, s2, s3].map((s) => s.snap && s.snap.dom))}）`);
                await shotOnFail(page, S.n === 5, 'c6g-refstale-get-count', `${S.L}A 的详情 GET 共 5 次（打开 + p1 + p2 首次 + p2 重取 + p3；实得 ${S.n}）`);
                await S.end();
            }
            //   [reject-refetch-latest]（F8-4）重取时仍是最新：重取的 GET 网络失败 → 原样抛给调用方（同 F8-3 的身份断言），外壳 finally 结算，被取代的 p1 随之放行；
            //   详情 GET 共 4 次（打开 + p1 + p2 首次 + p2 重取），抽屉不出现「刷新」按钮（那是两次 409 的分支）。
            {
                const S = await c6gScn('reflatest', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, status: 409, code: 'SYS_DETAIL_STALE' }, 4: { abort: true } });
                const { page } = S;
                await S.wrapSiApi();
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.waitRegistered('p1', 'p1-registered');
                await S.stillPending('p1', 'p1-waits', '放行 p1 的回包后，最新一次（p2）还没结束时 p1 不返回');
                S.rel(3);                                                   // p2 首次 409 → 重取（第 4 次 GET）被 abort，p2 仍是最新
                const ok2 = await S.waitDone('p2');
                const ok1 = await S.waitDone('p1');
                const s1 = await S.state('p1'); const s2 = await S.state('p2');
                const idn = await S.sameErr('p2');
                await shotOnFail(page, ok2 && !!s2.err && s2.val === null, 'c6g-reflatest-p2-rejected', `${S.L}重取时仍是最新的 p2：网络失败原样抛给调用方（p2 被拒绝；${JSON.stringify(s2)}）`);
                await shotOnFail(page, idn.same === true, 'c6g-reflatest-same-error', `${S.L}p2 收到的异常就是 siApi 抛出的那个对象（身份 ===；siApi 抛出 ${idn.origCount} 次；${JSON.stringify(idn)}）`);
                await shotOnFail(page, ok1 && s1.err === null, 'c6g-reflatest-p1-released', `${S.L}被取代的 p1 随 p2 的结算放行、不抛错（p1 ${JSON.stringify(s1)}）`);
                const st = await page.evaluate(() => ({ btn: document.querySelectorAll('#siDBody .si-empty button').length, dom: (document.getElementById('siDTitle') || { innerText: '' }).innerText }));
                await shotOnFail(page, st.btn === 0 && st.dom.includes(S.realTitle) && !st.dom.includes(C6G_OLD_TITLE), 'c6g-reflatest-drawer', `${S.L}抽屉不出现「刷新」按钮、内容不动（刷新按钮数 ${st.btn}；抽屉 ${JSON.stringify(st.dom)}）`);
                await shotOnFail(page, S.n === 4, 'c6g-reflatest-get-count', `${S.L}A 的详情 GET 共 4 次（实得 ${S.n}）`);
                await S.end();
            }
            //   [close-early]（F8-5）「响应未到达时会话已经失效」：p1 的 GET 还挂着就关抽屉，然后放行这个 GET：p1 在 Body 里判为被取代，会话已失效 → 直接返回、不登记等待。
            {
                const S = await c6gScn('closeearly', { 2: { hold: true, title: C6G_OLD_TITLE } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await page.evaluate(() => { siCloseDrawer(); });            // GET 还没回来，会话先失效
                const w0 = await page.evaluate(() => siDrawerWaiters.length);
                S.rel(2);
                const ok1 = await S.waitDone('p1');
                const w1 = await page.evaluate(() => siDrawerWaiters.length);
                const s1 = await S.state('p1');
                await shotOnFail(page, ok1 && s1.err === null && w0 === 0 && w1 === 0, 'c6g-closeearly-returns', `${S.L}会话已失效后放行 p1 的 GET：p1 直接返回、不抛、等待队列始终为空（p1 ${JSON.stringify(s1)}；队列 ${w0} → ${w1}）`);
                await S.end();
            }
            //   [entry-mismatch]（F8-1·codex 657 L-1）直接调用 siRenderDrawer(B) 而当前抽屉是 A：外壳入口拒绝——立即返回、不发详情 GET、不自增代际、抽屉仍是 A；之后 A 的正常渲染照常落地。
            {
                const S = await c6gScn('entry', { 2: { title: C6G_NEW_TITLE } }, true);
                const { page } = S;
                const before = await page.evaluate(() => ({ gen: siDrawerGen, waiters: siDrawerWaiters.length }));
                const gets0 = page._detailGets;
                await page.evaluate((id) => window.__gRun('em', () => window.siRenderDrawer(id)), S.b);
                const okEm = await S.waitDone('em', 3000);
                await page.waitForTimeout(300);                              // 给「错误地发出了 GET」留出时间
                const after = await page.evaluate(() => ({ gen: siDrawerGen, waiters: siDrawerWaiters.length, openId: siOpenId }));
                const sem = await S.state('em');
                await shotOnFail(page, okEm && sem.err === null, 'c6g-entry-returns', `${S.L}siRenderDrawer(B) 立即返回、不抛（em ${JSON.stringify(sem)}）`);
                await shotOnFail(page, page._detailGets === gets0, 'c6g-entry-no-get', `${S.L}没有发出详情 GET（详情 GET 计数 ${gets0} → ${page._detailGets}）`);
                await shotOnFail(page, after.gen === before.gen && after.waiters === 0 && after.openId === S.a, 'c6g-entry-gen-unchanged', `${S.L}siDrawerGen 不变、没有等待者、当前抽屉仍是 A（${JSON.stringify(before)} → ${JSON.stringify(after)}）`);
                const t0 = await S.titles();
                await shotOnFail(page, t0.dom.includes(S.realTitle) && !t0.dom.includes(S.bTitle), 'c6g-entry-still-a', `${S.L}抽屉内容仍是 A（${JSON.stringify(t0.dom)}）`);
                await S.run('p1');                                           // A 的正常渲染（第 2 次 GET，带新标题）
                const okP = await S.waitDone('p1');
                const sp = await S.state('p1');
                await shotOnFail(page, okP && sp.err === null && !!sp.snap && sp.snap.dom.includes(C6G_NEW_TITLE), 'c6g-entry-a-lands', `${S.L}此后 A 的一次正常渲染照常落地（p1 ${JSON.stringify(sp)}）`);
                await S.end();
            }
            //   [latest-hangs-p3] 最新一次（p2）一直挂着，之后又有一次（p3）落地：p1 在 p3 落地后返回，不等 p2；p2 自己最后放行时也能返回。
            {
                const S = await c6gScn('hang3', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true }, 4: { hold: true, title: C6G_NEW_TITLE } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                await S.run('p3'); await S.arrive(4, 'p3-held');
                S.rel(2);
                await S.waitRegistered('p1', 'p1-registered');
                await S.stillPending('p1', 'p1-waits', '放行 p1 的回包后、p3 落地前，p1 不返回');
                S.rel(4);
                const ok13 = (await S.waitDone('p1')) && (await S.waitDone('p3'));
                const s1 = await S.state('p1'); const s3 = await S.state('p3');
                await shotOnFail(page, ok13 && s1.err === null && s3.err === null && !!s1.snap && s1.snap.dom.includes(C6G_NEW_TITLE), 'c6g-hang3-p1-after-p3', `${S.L}p3 落地后 p1 返回（p2 的 GET 仍挂着），返回时抽屉已是 p3 的内容（p1 ${JSON.stringify(s1)}）`);
                const s2mid = await S.state('p2');
                await shotOnFail(page, !!s2mid && s2mid.done === false, 'c6g-hang3-p2-pending', `${S.L}p2 自己的 GET 还没放行，p2 仍在途（done=${JSON.stringify(s2mid && s2mid.done)}）`);
                S.rel(3);
                const ok2 = await S.waitDone('p2');
                const t = await S.titles();
                await shotOnFail(page, ok2 && t.dom.includes(C6G_NEW_TITLE), 'c6g-hang3-p2-after-release', `${S.L}最后放行 p2 的回包后 p2 返回，抽屉仍是 p3 的内容（${JSON.stringify(t.dom)}）`);
                await S.end();
            }
            //   [latest-hangs-close] 最新一次（p2）一直挂着，用户关抽屉：被取代的 p1 立即返回（会话失效），不等 p2 的 GET。
            {
                const S = await c6gScn('hangclose', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true } });
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.waitRegistered('p1', 'p1-registered');   // 关抽屉前，p1 确实已在等待队列里（关抽屉放行的是「已登记」的等待者）
                await S.stillPending('p1', 'p1-waits', '放行 p1 的回包后、关抽屉前，p1 不返回');
                await page.evaluate(() => { siCloseDrawer(); });
                const ok1 = await S.waitDone('p1');
                const s2mid = await S.state('p2');
                await shotOnFail(page, ok1 && !!s2mid && s2mid.done === false, 'c6g-hangclose-p1-released', `${S.L}关抽屉后 p1 立即返回、p2（GET 仍挂着）还在途（p1 done=${ok1}；p2 done=${JSON.stringify(s2mid && s2mid.done)}）`);
                const st = await page.evaluate(() => ({ open: document.getElementById('siDrawer').classList.contains('open'), openId: siOpenId }));
                await shotOnFail(page, st.open === false && st.openId === null, 'c6g-hangclose-closed', `${S.L}抽屉保持关闭（开=${st.open} 打开单=${st.openId}）`);
                S.rel(3);
                const ok2 = await S.waitDone('p2');
                await shotOnFail(page, ok2, 'c6g-hangclose-p2-released', `${S.L}最后放行 p2 的回包后 p2 也返回（会话已失效，不登记等待）`);
                await S.end();
            }
            //   [latest-hangs-open-other] 最新一次一直挂着，用户在抽屉里换开另一张单 B：p1 立即返回，抽屉显示 B，A 的旧回包落地后不覆盖 B。
            {
                const S = await c6gScn('hangother', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { hold: true, title: C6G_NEW_TITLE } }, true);
                const { page } = S;
                await S.run('p1'); await S.arrive(2, 'p1-held');
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                await S.waitRegistered('p1', 'p1-registered');   // 换单前，p1 确实已在等待队列里
                await S.stillPending('p1', 'p1-waits', '放行 p1 的回包后、换开 B 前，p1 不返回');
                //   B 的详情 GET 也挂起：p1 放行必须来自「换单 = 会话失效」，不能靠 B 的渲染落地（落地会走已了结代际，那条路径掩盖不了 siOpenDrawer 漏调会话失效）
                let relB = null;
                const gateB = new Promise((r) => { relB = r; });
                const hB = async (route) => { if (route.request().method() !== 'GET') return route.continue(); await gateB; try { return await route.continue(); } catch (_) { return undefined; } };
                const matcherB = detailUrlOf(S.b);
                await page.route(matcherB, hB);
                await page.evaluate((id) => { window.__gRun('ob', () => siOpenDrawer(id)); }, S.b);   // 换开 B（不等；B 的 GET 挂着）
                const ok1 = await S.waitDone('p1');
                const s2mid = await S.state('p2');
                const sob = await S.state('ob');
                await shotOnFail(page, ok1 && !!s2mid && s2mid.done === false && !!sob && sob.done === false, 'c6g-hangother-p1-released', `${S.L}换开 B 后 p1 立即返回（此时 B 的 GET 仍挂着、p2 的 A GET 也还挂着）（p1 done=${ok1}；p2 done=${JSON.stringify(s2mid && s2mid.done)}；换开 B 的 siOpenDrawer done=${JSON.stringify(sob && sob.done)}）`);
                relB();
                const okOb = await S.waitDone('ob');
                await shotOnFail(page, okOb, 'c6g-hangother-b-rendered', `${S.L}放行 B 的 GET 后 B 渲染完成（siOpenDrawer 返回）`);
                await page.unroute(matcherB, hB).catch(() => null);
                const t = await S.titles();
                await shotOnFail(page, t.dom.includes(S.bTitle) && !t.dom.includes(S.realTitle), 'c6g-hangother-shows-b', `${S.L}抽屉显示的是 B（抽屉 ${JSON.stringify(t.dom)}；B ${JSON.stringify(S.bTitle)}）`);
                S.rel(3);
                const ok2 = await S.waitDone('p2');
                const t2 = await S.titles();
                await shotOnFail(page, ok2 && t2.dom.includes(S.bTitle) && !t2.dom.includes(C6G_NEW_TITLE), 'c6g-hangother-b-kept', `${S.L}A 的旧回包最后落地后 p2 返回，抽屉仍是 B、没被 A 覆盖（${JSON.stringify(t2.dom)}）`);
                await S.end();
            }
            //   [notify-lock] 真实通知路径（siNotifyManual → siRefreshAfterNotify）：刷新被后一次渲染取代、而「最新一次」又一直挂着时，通知锁 siNotifyInflight 仍在后续一次渲染落地后释放。
            //   用真实的 siNotifyManual（页面里没有匹配的发送按钮，哨兵退到抽屉体首个子节点），发送端点 POST notify-relay 用桩应答 sent。
            {
                const S = await c6gScn('notify', { 2: { hold: true }, 3: { hold: true }, 4: { title: C6G_NEW_TITLE } });
                const { page } = S;
                await page.route((u) => new URL(u).pathname === `/api/sys-issues/${S.a}/notify-relay`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ relay_notify_status: 'sent' }) }));
                await page.evaluate(() => window.__gRun('nt', () => siNotifyManual('notify-relay', '对接人', 'relay_notify_status', 'relay_notify_error', '.c6g-no-such-btn')));
                await S.arrive(2, 'notify-refresh-started');
                const ntGen = await page.evaluate(() => siDrawerGen);   // [F9-2] 通知那次刷新渲染的代际：它的详情 GET 已到（第 2 次），此刻 siDrawerGen 就是它的代际
                const inf0 = await page.evaluate(() => siNotifyInflight);
                await shotOnFail(page, inf0 === true, 'c6g-notify-inflight-on', `${S.L}通知发送后刷新进行中，通知锁 siNotifyInflight 为 true（实得 ${inf0}）`);
                await S.run('p2'); await S.arrive(3, 'p2-held');
                S.rel(2);
                const p2Gen = await page.evaluate(() => window.__gs.p2.gen);
                await shotOnFail(page, p2Gen === ntGen + 1, 'c6g-notify-gen-adjacent', `${S.L}p2 的代际正好比通知那次刷新大 1（通知 ${ntGen}；p2 ${p2Gen}）`);
                await S.waitRegisteredGen(ntGen, 'nt-registered');   // [F9-2] 按通知那次渲染的代际等它进入等待队列（不是「队列非空」）
                const wq = await page.evaluate(() => siDrawerWaiters.map((w) => w.gen));
                await shotOnFail(page, wq.length === 1 && wq[0] === ntGen, 'c6g-notify-queue-only-nt', `${S.L}等待队列里恰是通知那次的代际（p2 一直挂着、不进队列；实得 ${JSON.stringify(wq)}，期望 [${ntGen}]）`);
                await S.stillPending('nt', 'nt-waits', '通知的刷新（第 1 次）回包后被 p2 取代，p2 还没结束时通知调用不返回');
                const inf1 = await page.evaluate(() => siNotifyInflight);
                await shotOnFail(page, inf1 === true, 'c6g-notify-inflight-still', `${S.L}此时通知锁仍占用（实得 ${inf1}；等待是有意的，释放靠后续渲染了结）`);
                await S.run('p3');   // GET #4：落地（p2 的 GET #3 仍挂着）
                const okNt = await S.waitDone('nt');
                const nt = await S.state('nt');
                const inf2 = await page.evaluate(() => siNotifyInflight);
                await shotOnFail(page, okNt && nt.err === null && inf2 === false, 'c6g-notify-lock-released', `${S.L}p3 落地后通知调用返回、通知锁释放为 false（p2 的 GET 仍挂着；nt ${JSON.stringify(nt)}；siNotifyInflight=${inf2}）`);
                const t = await S.titles();
                await shotOnFail(page, !t.toast.includes('详情刷新失败') && t.dom.includes(C6G_NEW_TITLE), 'c6g-notify-no-stale-toast', `${S.L}没有误弹「详情刷新失败」，抽屉已是 p3 的内容（toast ${JSON.stringify(t.toast)}；抽屉 ${JSON.stringify(t.dom)}）`);
                await S.end();
            }

            // ═══ F6-2（codex 656 M-2）：「加载最新交付」的预载响应回来时，期间已有更新的渲染落地 → 不用旧响应重绘抽屉 ═══
            //   用真实的 siCreateDeliveryRevFlow.loadLatest（验收弹层与对接测试通过弹层共用的那份）；不走 409 冲突链路，直接挂上 flow 并造一个候选区容器——
            //   本例只要证明两件事：旧回包不覆盖较新渲染；候选区照常出现、不另发 GET。
            {
                const S = await c6gScn('preload', { 2: { hold: true, title: C6G_OLD_TITLE }, 3: { title: C6G_NEW_TITLE } });
                const { page } = S;
                await page.evaluate((id) => {
                    const box = document.createElement('div');
                    box.id = 'siAcceptCandidateBox'; box.style.display = 'none';
                    document.body.appendChild(box);
                    const flow = siCreateDeliveryRevFlow({ issueId: id, initialBaselineRev: 'e0-a0-n0', dom: { bannerId: 'siAcceptConflictBanner', boxId: 'siAcceptCandidateBox', adoptBtnId: 'siAcceptAdoptBtn', loadBtnId: 'siAcceptLoadLatestBtn', confirmBtnId: 'siMConfirm' } });
                    siAcceptFlow = flow; flow.instance = siModalInstanceSeq; window.__f62 = flow;
                    window.__f62base = window.__siTestHooks.loadLatestResponseCount;
                    window.__gRun('ll', () => flow.loadLatest());
                }, S.a);
                await S.arrive(2, 'preload-held');
                await S.run('rd');   // GET #3：不挂起，带新标题，先于预载回包落地
                const okRd = await S.waitDone('rd');
                const t0 = await S.titles();
                await shotOnFail(page, okRd && t0.dom.includes(C6G_NEW_TITLE), 'c6g-preload-new-landed', `${S.L}预载回包之前，一次普通渲染已落地新标题（${JSON.stringify(t0.dom)}）`);
                S.rel(2);
                await page.waitForFunction(() => window.__siTestHooks.loadLatestResponseCount > window.__f62base, null, { timeout: 8000 }).catch(() => null);
                const okLl = await S.waitDone('ll');
                const t = await S.titles();
                const cand = await page.evaluate(() => { const b = document.getElementById('siAcceptCandidateBox'); return { display: b && b.style.display, len: b ? b.innerHTML.length : -1, adopted: window.__f62.candidateAdopted }; });
                await shotOnFail(page, okLl && t.dom.includes(C6G_NEW_TITLE) && !t.dom.includes(C6G_OLD_TITLE) && t.st === C6G_NEW_TITLE, 'c6g-preload-title-kept', `${S.L}预载回包（带旧标题）到达后，抽屉标题与 siDetail 仍是较新那次的内容（抽屉 ${JSON.stringify(t.dom)}；siDetail ${JSON.stringify(t.st)}）`);
                await shotOnFail(page, cand.display !== 'none' && cand.len > 0 && cand.adopted === false, 'c6g-preload-candidate-shown', `${S.L}候选区照常出现、仍待「采用」（display=${cand.display} 内容长度=${cand.len} candidateAdopted=${cand.adopted}）`);
                await shotOnFail(page, S.n === 3, 'c6g-preload-no-extra-get', `${S.L}A 的详情 GET 共 3 次（打开 + 预载 + 普通渲染；不为重绘另发 GET；实得 ${S.n}）`);
                await S.end();
            }

            // ═══ F6-3（codex 656 L-1）：siQueryReadStatus 追加「详情刷新失败」尾巴前核结果框节点身份 ═══
            //   查已读端点用桩应答 read=true；结果框按 siReadBoxId 的 id 手工挂进抽屉体（真实数据里该行不一定带按钮）。
            const c6gReadStub = (page, aId) => page.route((u) => new URL(u).pathname === `/api/sys-issues/${aId}/notify-read-status`, (route) => route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ read: true, read_at: '2026-12-14 10:00:00', read_status: 'read' }) }));
            //   [read-interleave] 两行「查询已读」交错刷新：第 1 行的详情 GET 先返回，两行都不得出现「（详情刷新失败，可重开抽屉）」。
            {
                const S = await c6gScn('readtwo', { 2: { hold: true }, 3: { hold: true, title: C6G_NEW_TITLE } });
                const { page } = S;
                await c6gReadStub(page, S.a);
                await page.evaluate(() => {
                    window.__boxes = {};
                    ['relay', 'creator'].forEach((t) => { const d = document.createElement('div'); d.id = siReadBoxId(t); document.getElementById('siDBody').appendChild(d); window.__boxes[t] = d; });
                });
                await page.evaluate(() => window.__gRun('q1', () => siQueryReadStatus('relay')));
                await S.arrive(2, 'q1-refresh-held');
                await page.evaluate(() => window.__gRun('q2', () => siQueryReadStatus('creator')));
                await S.arrive(3, 'q2-refresh-held');
                S.rel(2);                                       // 第 1 行的详情 GET 先返回
                await S.stillPending('q1', 'q1-waits', '第 1 行的详情 GET 先返回后，第 1 行查询调用等第 2 行的刷新落地才返回');
                S.rel(3);
                const okQ = (await S.waitDone('q1')) && (await S.waitDone('q2'));
                const r = await page.evaluate(() => ({ relay: window.__boxes.relay.textContent, creator: window.__boxes.creator.textContent, relayConn: window.__boxes.relay.isConnected, creatorConn: window.__boxes.creator.isConnected, live: [document.getElementById('siReadBox_relay'), document.getElementById('siReadBox_creator')].map((x) => !!x) }));
                await shotOnFail(page, okQ && !r.relay.includes('详情刷新失败') && !r.creator.includes('详情刷新失败'), 'c6g-readtwo-no-tail', `${S.L}两行都没有「详情刷新失败」尾巴（第 1 行 ${JSON.stringify(r.relay)}；第 2 行 ${JSON.stringify(r.creator)}）`);
                await shotOnFail(page, r.relayConn === false && r.creatorConn === false && r.live.every((x) => x === false), 'c6g-readtwo-rerendered', `${S.L}刷新确已落地（两个手工结果框都已随抽屉体重渲染而脱离文档；连接状态 ${JSON.stringify(r)}）`);
                const t = await S.titles();
                await shotOnFail(page, t.dom.includes(C6G_NEW_TITLE) && !t.toast.includes('详情刷新失败'), 'c6g-readtwo-drawer-new', `${S.L}抽屉是最新一次的内容，也没有刷新失败 toast（抽屉 ${JSON.stringify(t.dom)}；toast ${JSON.stringify(t.toast)}）`);
                await S.end();
            }
            //   [read-cross-issue] 等刷新期间切到另一张单 B，B 的同类型结果框也写着「📖 已读」：A 的查询调用返回时不得往 B 的结果框里追加尾巴。
            {
                const S = await c6gScn('readcross', { 2: { hold: true } }, true);
                const { page } = S;
                await c6gReadStub(page, S.a);
                await page.evaluate(() => {
                    const d = document.createElement('div'); d.id = siReadBoxId('relay'); document.getElementById('siDBody').appendChild(d); window.__boxA = d;
                });
                await page.evaluate(() => window.__gRun('q', () => siQueryReadStatus('relay')));
                await S.arrive(2, 'q-refresh-held');
                await page.evaluate((id) => siOpenDrawer(id), S.b);   // 换开 B（会话失效；A 的详情 GET 仍挂着）
                const BTXT = '📖 已读 · 于 2026-12-14 10:00:00';
                await page.evaluate((txt) => {
                    const d = document.createElement('div'); d.id = siReadBoxId('relay'); d.innerHTML = `<span class="u-nt-ok">${txt}</span>`;
                    document.getElementById('siDBody').appendChild(d); window.__boxB = d;
                }, BTXT);
                S.rel(2);                                       // A 的旧回包到达：被取代，调用返回，随后按 id 重新取结果框
                const okQ = await S.waitDone('q');
                const r = await page.evaluate(() => ({ b: window.__boxB.textContent, bLive: document.getElementById('siReadBox_relay') === window.__boxB, aConn: window.__boxA.isConnected }));
                await shotOnFail(page, okQ && r.bLive && r.aConn === false, 'c6g-readcross-premise', `${S.L}前提成立：A 的查询调用已返回；按 id 取到的是 B 的结果框；A 自己的结果框已脱离文档（q done=${okQ}；${JSON.stringify(r)}）`);
                await shotOnFail(page, r.b === BTXT, 'c6g-readcross-b-untouched', `${S.L}A 的查询调用没有往 B 的结果框里写「详情刷新失败」尾巴（B 的结果框文本 ${JSON.stringify(r.b)}，期望 ${JSON.stringify(BTXT)}）`);
                await S.end();
            }
            //   [readsame]（修复批 8 F8-2·codex 657 L-2）同一行连点两次「查询已读」：两次共用同一个结果框，两次的已读时间不同（10:01 / 10:02）。
            //   第 1 次先写 10:01、刷新 GET（第 2 次）挂起；第 2 次再写 10:02、刷新 GET（第 3 次）也挂起。先放行第 3 次（回 500，第 2 次刷新失败、写自己的失败尾巴），
            //   再放行第 2 次（第 1 次的刷新晚到，也是失败）：第 1 次此时仍能通过「节点身份 + 已读前缀」，但框已归第 2 次所有，不得把 10:01 连同失败尾巴写回。
            //   读状态端点用桩：第 1 次调用回 10:01，第 2 次回 10:02。
            //   firstMode（修复批 9 F9-1）：第 1 次调用的响应形态——'read'（默认，已读 10:01）/ 'unread'（{read:false, read_status:'unread'}）/ '500'（HTTP 500）/ 'abort'（route.abort，页面 fetch 抛错）；
            //   第 2 次调用恒回已读 10:02。
            const c6gReadTimes = (page, aId, gate1, firstMode) => {
                const st = { n: 0 };
                const times = ['2026-12-14 10:01:00', '2026-12-14 10:02:00'];
                const p = page.route((u) => new URL(u).pathname === `/api/sys-issues/${aId}/notify-read-status`, async (route) => {
                    const k = ++st.n;
                    if (k === 1 && gate1) await gate1;
                    try {
                        if (k === 1 && firstMode === 'abort') return await route.abort('failed');
                        if (k === 1 && firstMode === '500') return await route.fulfill({ status: 500, contentType: 'application/json', body: JSON.stringify({ error: 'c6g 桩：读状态失败' }) });
                        if (k === 1 && firstMode === 'unread') return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ read: false, read_status: 'unread' }) });
                        return await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ read: true, read_at: times[Math.min(k, 2) - 1], read_status: 'read' }) });
                    } catch (_) { return undefined; /* 页面已关 */ }
                });
                return { st, ready: p };
            };
            {
                const S = await c6gScn('readsame', { 2: { hold: true }, 3: { hold: true, status: 500 } });
                const { page } = S;
                const rs = c6gReadTimes(page, S.a, null);
                await rs.ready;
                await page.evaluate(() => { const d = document.createElement('div'); d.id = siReadBoxId('relay'); document.getElementById('siDBody').appendChild(d); window.__box = d; });
                await page.evaluate(() => window.__gRun('q1', () => siQueryReadStatus('relay')));
                await S.arrive(2, 'q1-refresh-held');
                await page.evaluate(() => window.__gRun('q2', () => siQueryReadStatus('relay')));
                await S.arrive(3, 'q2-refresh-held');
                const mid = await page.evaluate(() => window.__box.textContent);
                await shotOnFail(page, mid.includes('10:02') && !mid.includes('10:01'), 'c6g-readsame-premise', `${S.L}前提：两次查询都已写框，框里此刻是第 2 次的 10:02（${JSON.stringify(mid)}）`);
                S.rel(3);                                                   // 第 2 次的刷新 GET 回 500：第 2 次先结束
                const ok2 = await S.waitDone('q2');
                S.rel(2);                                                   // 第 1 次的刷新 GET 晚到：第 2 次已了结，第 1 次不登记等待、直接继续
                const ok1 = await S.waitDone('q1');
                const fin = await page.evaluate(() => ({ text: window.__box.textContent, conn: window.__box.isConnected }));
                await shotOnFail(page, ok1 && ok2 && fin.conn, 'c6g-readsame-both-done', `${S.L}两次查询都返回，结果框仍连在文档上（q1=${ok1} q2=${ok2} ${JSON.stringify(fin)}）`);
                await shotOnFail(page, fin.text.includes('10:02') && !fin.text.includes('10:01'), 'c6g-readsame-final-second', `${S.L}结果框最终是第 2 次的时间，没有第 1 次的 10:01 与它的失败尾巴（${JSON.stringify(fin.text)}）`);
                await S.end();
            }
            //   [readsame-late]（F8-2）读状态响应乱序：第 1 次的查询响应被挂住，第 2 次先回、先写框并刷新失败；第 1 次的响应晚到时，不得覆盖框里第 2 次的结果、也不得追加它自己的尾巴。
            {
                const S = await c6gScn('readlate', { 2: { status: 500 }, 3: { status: 500 } });
                const { page } = S;
                let relRead = null;
                const gateRead = new Promise((r) => { relRead = r; });
                const rs = c6gReadTimes(page, S.a, gateRead);
                await rs.ready;
                await page.evaluate(() => { const d = document.createElement('div'); d.id = siReadBoxId('relay'); document.getElementById('siDBody').appendChild(d); window.__box = d; });
                await page.evaluate(() => window.__gRun('q1', () => siQueryReadStatus('relay')));
                const t0 = Date.now();
                while (rs.st.n < 1 && Date.now() - t0 < 6000) await page.waitForTimeout(50);
                await page.evaluate(() => window.__gRun('q2', () => siQueryReadStatus('relay')));   // 第 2 次的读状态请求（桩的第 2 次调用）先回
                const ok2 = await S.waitDone('q2');
                const mid = await page.evaluate(() => window.__box.textContent);
                await shotOnFail(page, ok2 && mid.includes('10:02') && mid.includes('详情刷新失败'), 'c6g-readlate-premise', `${S.L}前提：第 2 次先结束，框里是 10:02 加它自己的失败尾巴（q2=${ok2}；${JSON.stringify(mid)}）`);
                //   [F10-1·codex 658 L-1] 记下此刻的详情 GET 次数与 afterActionCount：放行第 1 次后，它虽然失去框的所有权不写框，但已读固化刷新（siAfterAction）必须照做——各 +1。
                const getsMid = S.n;
                const aaMid = await page.evaluate(() => window.__siTestHooks.afterActionCount);
                relRead();                                                  // 第 1 次的查询响应（10:01）晚到
                const ok1 = await S.waitDone('q1');
                const fin = await page.evaluate(() => ({ text: window.__box.textContent, conn: window.__box.isConnected, aa: window.__siTestHooks.afterActionCount }));
                await shotOnFail(page, ok1 && fin.text.includes('10:02') && !fin.text.includes('10:01'), 'c6g-readlate-final-second', `${S.L}晚到的第 1 次不覆盖框、也不追加它的尾巴：最终仍是第 2 次的 10:02（q1=${ok1}；${JSON.stringify(fin.text)}）`);
                await shotOnFail(page, fin.aa === aaMid + 1 && S.n === getsMid + 1 && getsMid === 2 && S.n === 3, 'c6g-readlate-refresh-done', `${S.L}第 1 次失去框的所有权后固化刷新仍执行：afterActionCount ${aaMid} → ${fin.aa}（+1）、A 的详情 GET ${getsMid} → ${S.n}（+1，共 3 次）`);
                await shotOnFail(page, fin.text === mid && fin.conn, 'c6g-readlate-box-same', `${S.L}最终文本与第 1 次返回前（mid）逐字一致，结果框节点仍连在文档上（${JSON.stringify(fin)}；mid ${JSON.stringify(mid)}）`);
                relRead();
                await S.end();
            }
            //   [readsame-cross-refresh]（修复批 10 F10-5·codex 658 建议 3）同单交错：第 2 次查询的详情刷新还在途时，第 1 次查询才返回已读并发起它自己的刷新。
            //   取舍（写明，不是缺陷）：查询序号（qseq）只管**结果框写入**——框归第 2 次；详情刷新仍按渲染代际契约「后发起者优先」：较早的查询晚到后发起的刷新，
            //   可以取代较晚查询的在途刷新（它的代际更大），较晚查询的刷新回包因此被判为被取代、数据不上屏。所以最后一次刷新成功时抽屉是第 1 次查询那次刷新的内容；
            //   最后一次刷新失败时，先前（被取代的）成功回包也被丢弃，抽屉保持原样，框里是第 2 次的已读结论加它自己的「详情刷新失败」尾巴。
            //   时序：GET #2 = 第 2 次查询的刷新（挂起），GET #3 = 第 1 次查询晚到后发起的刷新（挂起）。先放行 #2（被取代，第 2 次调用继续等最新一次了结），再放行 #3：
            //   a = #3 成功（带新标题）：抽屉是新内容、框随重渲染脱离文档、里面没有第 1 次的 10:01 也没有失败尾巴；
            //   b = #3 回 500：抽屉不变、框仍连着，是第 2 次的 10:02 加它自己的失败尾巴，没有第 1 次的 10:01。两种都断言两次调用都返回、详情 GET 共 3 次。
            for (const v of [
                { tag: 'readcrossa', plan: { 2: { hold: true }, 3: { hold: true, title: C6G_NEW_TITLE } }, ok: true },
                { tag: 'readcrossb', plan: { 2: { hold: true }, 3: { hold: true, status: 500 } }, ok: false },
            ]) {
                const S = await c6gScn(v.tag, v.plan);
                const { page } = S;
                let relRead = null;
                const gateRead = new Promise((r) => { relRead = r; });
                const rs = c6gReadTimes(page, S.a, gateRead);
                await rs.ready;
                await page.evaluate(() => { const d = document.createElement('div'); d.id = siReadBoxId('relay'); document.getElementById('siDBody').appendChild(d); window.__box = d; });
                await page.evaluate(() => window.__gRun('q1', () => siQueryReadStatus('relay')));
                const t0 = Date.now();
                while (rs.st.n < 1 && Date.now() - t0 < 6000) await page.waitForTimeout(50);
                await page.evaluate(() => window.__gRun('q2', () => siQueryReadStatus('relay')));   // 第 2 次的读状态响应先回、先写框
                await S.arrive(2, 'q2-refresh-held');                                           // 第 2 次的详情刷新（GET #2）在途
                const mid = await page.evaluate(() => window.__box.textContent);
                await shotOnFail(page, mid.includes('10:02') && !mid.includes('10:01'), `c6g-${v.tag}-premise`, `${S.L}前提：第 2 次先写框（10:02），它的刷新在途，第 1 次的读状态响应仍挂着（${JSON.stringify(mid)}）`);
                relRead();                                                                      // 第 1 次的读状态响应晚到：已读 → 不写框，但发起自己的刷新（GET #3）
                await S.arrive(3, 'q1-refresh-held');
                S.rel(2);                                                                       // 第 2 次的刷新回包：已被第 1 次的刷新取代
                await S.stillPending('q2', 'q2-waits', '第 2 次的刷新回包被取代后，第 2 次调用等最新一次（第 1 次的刷新）了结，不提前返回');
                await S.stillPending('q1', 'q1-waits', '第 1 次的刷新还在途，第 1 次调用不返回');
                S.rel(3);
                const okBoth = (await S.waitDone('q1')) && (await S.waitDone('q2'));
                const s1 = await S.state('q1'); const s2 = await S.state('q2');
                const fin = await page.evaluate(() => ({ text: window.__box.textContent, conn: window.__box.isConnected }));
                const t = await S.titles();
                await shotOnFail(page, okBoth && s1.err === null && s2.err === null, `c6g-${v.tag}-both-done`, `${S.L}两次查询调用都返回、不抛（q1 ${JSON.stringify(s1.err)}、q2 ${JSON.stringify(s2.err)}）`);
                await shotOnFail(page, S.n === 3, `c6g-${v.tag}-get-count`, `${S.L}A 的详情 GET 共 3 次（打开 + 两次查询各一次刷新；实得 ${S.n}）`);
                await shotOnFail(page, !fin.text.includes('10:01'), `c6g-${v.tag}-no-first-time`, `${S.L}结果框里没有第 1 次的 10:01（${JSON.stringify(fin.text)}）`);
                if (v.ok) {
                    await shotOnFail(page, t.dom.includes(C6G_NEW_TITLE), `c6g-${v.tag}-detail-new`, `${S.L}最后一次刷新成功：抽屉是它的内容（${JSON.stringify(t.dom)}）`);
                    await shotOnFail(page, fin.conn === false && fin.text.includes('10:02') && !fin.text.includes('详情刷新失败'), `c6g-${v.tag}-box-gone`, `${S.L}框随重渲染脱离文档，文本仍是第 2 次的 10:02、没有失败尾巴（${JSON.stringify(fin)}）`);
                    await shotOnFail(page, !t.toast.includes('详情刷新失败'), `c6g-${v.tag}-no-toast`, `${S.L}没有「详情刷新失败」toast（${JSON.stringify(t.toast)}）`);
                } else {
                    await shotOnFail(page, t.dom.includes(S.realTitle) && !t.dom.includes(C6G_NEW_TITLE), `c6g-${v.tag}-detail-kept`, `${S.L}最后一次刷新失败：抽屉保持原样（${JSON.stringify(t.dom)}）`);
                    await shotOnFail(page, fin.conn === true && fin.text.includes('10:02') && fin.text.includes('详情刷新失败'), `c6g-${v.tag}-box-second-tail`, `${S.L}框仍连着，是第 2 次的 10:02 加它自己的失败尾巴（${JSON.stringify(fin)}）`);
                }
                relRead();
                await S.end();
            }
            //   [readsame-late 变体]（修复批 9 F9-1·预筛 d433e7e2 L-1）第 1 次读状态的响应晚到，且内容不是「已读」——页面里这三条写框路径各有一处 own()（F8-2），
            //   此前没有例子走到：unread → 非已读态收尾（未读 / 无法查询 / 收件人未解析）；500 → `!r.ok` 分支；abort → 网络失败 catch。
            //   三种情况下框都已归第 2 次所有（里面是第 2 次的「📖 已读 · 于 …10:02…」加它自己的失败尾巴），晚到的第 1 次不得写框：不出现「尚未读取 / 查询失败」，10:02 仍在。
            //   每个变体只对应一处 own()，定向变异（只去掉那一处）应只红在对应变体（见报告）。
            for (const v of [
                { mode: 'unread', tag: 'readlateunread', what: '非已读态收尾（尚未读取）', bad: /尚未读取|⏳/ },
                { mode: '500', tag: 'readlate500', what: '`!r.ok` 分支（查询失败）', bad: /查询失败|⚠️/ },
                { mode: 'abort', tag: 'readlateabort', what: '网络失败 catch（查询失败（网络异常））', bad: /查询失败|网络异常|⚠️/ },
            ]) {
                const S = await c6gScn(v.tag, { 2: { status: 500 } });
                const { page } = S;
                let relRead = null;
                const gateRead = new Promise((r) => { relRead = r; });
                const rs = c6gReadTimes(page, S.a, gateRead, v.mode);
                await rs.ready;
                await page.evaluate(() => { const d = document.createElement('div'); d.id = siReadBoxId('relay'); document.getElementById('siDBody').appendChild(d); window.__box = d; });
                await page.evaluate(() => window.__gRun('q1', () => siQueryReadStatus('relay')));
                const t0 = Date.now();
                while (rs.st.n < 1 && Date.now() - t0 < 6000) await page.waitForTimeout(50);
                await page.evaluate(() => window.__gRun('q2', () => siQueryReadStatus('relay')));
                const ok2 = await S.waitDone('q2');
                const mid = await page.evaluate(() => window.__box.textContent);
                await shotOnFail(page, ok2 && mid.includes('10:02') && mid.includes('详情刷新失败'), `c6g-${v.tag}-premise`, `${S.L}前提：第 2 次先结束，框里是 10:02 加它自己的失败尾巴（q2=${ok2}；${JSON.stringify(mid)}）`);
                relRead();                                                  // 第 1 次的响应（${v.what}）晚到
                const ok1 = await S.waitDone('q1');
                await page.waitForTimeout(200);
                const fin = await page.evaluate(() => ({ text: window.__box.textContent, conn: window.__box.isConnected }));
                await shotOnFail(page, ok1 && fin.conn && fin.text === mid, `c6g-${v.tag}-box-unchanged`, `${S.L}晚到的第 1 次（${v.what}）不写框：q1 返回后框内容与它返回前逐字相同（q1=${ok1}；前 ${JSON.stringify(mid)}；后 ${JSON.stringify(fin.text)}）`);
                await shotOnFail(page, fin.text.includes('10:02') && !fin.text.includes('10:01') && !v.bad.test(fin.text.replace('详情刷新失败', '')), `c6g-${v.tag}-final-second`, `${S.L}框里仍是第 2 次的 10:02，没有第 1 次写的「${v.what}」文案（${JSON.stringify(fin.text)}）`);
                relRead();
                await S.end();
            }

            // ═══ F6-6（codex 656 L-4 余项）：截图下载——回查已加载详情抛错时，下载照常发出、文件名取响应头、不弹错误 toast ═══
            //   真实登记（multipart 带 1 张截图）→ 打开详情 → 给第 1 轮的 screenshots 装一个会抛错的 getter（回查 siOfRoundItems(rd, 'screenshots') 必抛）→ 点截图链接。
            {
                const idS = await mkOnline('C6g截图下载', [[DEV_A, 'code_submitted']]);
                const fd = new FormData();
                fd.append('symptom', 'F6-6 截图下载回查抛错');
                fd.append('expected_fault_count', '0');
                //   文件名用中文：express 的 res.download 只有非 ASCII 文件名才带 filename*=UTF-8''…（页面按这一段解析响应头）；纯 ASCII 名只有 filename="…"，页面会退到 'screenshot'
                fd.append('files', new Blob([PNG_1PX], { type: 'image/png' }), '截图证据六.png');
                const rr = await fetch(`${BASE_URL}/api/sys-issues/${idS}/online-fault`, { method: 'POST', headers: { Authorization: `Bearer ${adminTok}` }, body: fd });
                const page = await loginPage(browser, adminTok);
                await shotOnFail(page, rr.status === 200 || rr.status === 201, 'c6g-shot-register', `[shot] 夹具：带截图登记线上异常成功（实得 ${rr.status}）`);
                await openDetail(page, idS);
                await page.waitForSelector('.si-of-alert a', { timeout: 8000 }).catch(() => null);
                const prem = await page.evaluate(() => {
                    const rd = siDetail.issue.online_fault.rounds.find((x) => Array.isArray(x.screenshots) && x.screenshots.length > 0);
                    if (!rd) return { found: false };
                    Object.defineProperty(rd, 'screenshots', { get() { throw new Error('c6g-lookup-boom'); }, configurable: true });
                    let threw = false;
                    try { void rd.screenshots; } catch (_) { threw = true; }
                    return { found: true, threw };
                });
                await shotOnFail(page, prem.found === true && prem.threw === true, 'c6g-shot-premise', `[shot] 前提：详情里有带截图的轮，且回查（读 screenshots）确实会抛错（${JSON.stringify(prem)}）`);
                const dlP = page.waitForEvent('download', { timeout: 8000 }).catch(() => null);
                await page.locator('.si-of-alert a', { hasText: '截图证据六.png' }).click();
                const dl = await dlP;
                await page.waitForTimeout(300);
                const toast = await page.evaluate(() => (document.getElementById('toast-container') || { innerText: '' }).innerText.trim());
                await shotOnFail(page, !!dl, 'c6g-shot-download-issued', `[shot] 回查抛错时下载仍发出（download 事件 ${dl ? '有' : '无'}）`);
                await shotOnFail(page, !!dl && dl.suggestedFilename() === '截图证据六.png', 'c6g-shot-name-from-header', `[shot] 文件名取自响应头 Content-Disposition（截图证据六.png；实得 ${dl ? dl.suggestedFilename() : '无 download 事件'}）`);
                await shotOnFail(page, !toast.includes('下载失败'), 'c6g-shot-no-error-toast', `[shot] 没有弹「下载失败」错误 toast（实得 ${JSON.stringify(toast)}）`);
                await shotOnFail(page, page._pageErrors.length === 0, 'c6g-shot-no-pageerror', `[shot] 无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
                await page.close();
            }
        }

        // ═══ C7：零人代办 ═══
        console.log('\n── C7：零人代办——唯一可操作开发被停用后 admin「开始修复并指定开发」──');
        const c7 = await mkFault('C7零人', [[DEV_Z, 'code_submitted'], [DEV_X, 'excused']], adminTok);
        {
            const u = await dbGet('SELECT status FROM users WHERE id = ?', [DEV_Z.id]);
            zOriginalStatus = u && u.status;
            await dbRun(`UPDATE users SET status = 'disabled' WHERE id = ?`, [DEV_Z.id]);   // finally 还原
            {
                // 同一张零人单上，在册的开脱成员（示例开发D，账号可用但不可操作）：提示条在、没有「指定开发」按钮
                const page12 = await loginPage(browser, await signAs(DEV_X.id));
                await openDetail(page12, c7.id);
                const t12 = await actionTexts(page12);
                await shotOnFail(page12, (await page12.locator('.si-of-alert').count()) === 1 && !t12.includes(BTN.fixAssign), 'c7-dev-no-assign-btn', `零人单上在册的开脱成员看不到「${BTN.fixAssign}」，提示条已渲染（在场证明；实得按钮 ${JSON.stringify(t12)}）`);
                await page12.close();
            }
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c7.id);
            const t = await actionTexts(page);
            await shotOnFail(page, t.includes(BTN.fixAssign) && !t.includes(BTN.fix) && !t.includes(BTN.state), 'c7-admin-btns', `admin 只看到「${BTN.fixAssign}」、没有「${BTN.fix}」「${BTN.state}」（实得 ${JSON.stringify(t)}）`);
            const barTxt7 = await page.locator('#siDActions').innerText();
            await shotOnFail(page, barTxt7.includes('本单当前没有可操作的开发，需要指定开发'), 'c7-hint-bar', '打开弹窗之前，按钮旁已有提示「本单当前没有可操作的开发，需要指定开发」');
            await actionBtn(page, BTN.fixAssign).click();
            await page.waitForSelector('#siModalOverlay.open', { timeout: 5000 });
            const modalTxt = await page.locator('#siMBody').innerText();
            await shotOnFail(page, modalTxt.includes('本单当前没有可操作的开发，需要指定开发后开始修复'), 'c7-reason-line', '弹窗先说明「本单当前没有可操作的开发，需要指定开发后开始修复」');
            // 不选人直接提交：前端提示、不发请求
            const nBefore = page._reqs.length;
            await confirmModal(page);
            await shotOnFail(page, (await modalOpen(page)) && page._reqs.length === nBefore, 'c7-pick-hint', '不选人 → 弹窗不关、不发请求（只是提示，真校验在后端）');
            await page.locator(`#siMBody .si-collab-chk[value="${DEV_A.id}"]`).check();
            await page.fill('#f_of_note', 'C7 指定示例开发A处理');
            await confirmModal(page);
            await waitBadge(page, '开发中');
            const body = lastJsonBody(page, /\/online-fault\/fix$/);
            await shotOnFail(page, !!body && body.fault_id === c7.faultId && Array.isArray(body.assignee_ids) && body.assignee_ids.length === 1 && body.assignee_ids[0] === DEV_A.id && body.note === 'C7 指定示例开发A处理', 'c7-body', `请求体 = { fault_id, assignee_ids:[${DEV_A.id}], note }（实得 ${JSON.stringify(body)}）`);
            const row = await issueRow(c7.id);
            await shotOnFail(page, row.status === '开发中' && (await badgeText(page)) === '开发中', 'c7-status', `指定开发并开始修复后 DB 与详情徽章都精确为「开发中」（DB 实得「${row.status}」，徽章「${await badgeText(page)}」）`);
            const roster = await dbAll('SELECT id FROM sys_issue_dev_assignees WHERE issue_id = ? AND user_id = ? AND removed_at IS NULL', [c7.id, DEV_A.id]);
            await shotOnFail(page, roster.length === 1, 'c7-roster', `所选开发（${DEV_A.name}）已在册（removed_at 为空，${roster.length} 行）`);
            // 零人代办的 payload.assignees 是 { user_id, user_name } 对象数组：展开「开始修复」那一行，指定的开发显示人名，不是 [object Object]
            const c7row = page.locator('.si-tl-item', { hasText: '开始修复' }).filter({ has: page.locator('.si-tl-of-fix') });
            await shotOnFail(page, (await c7row.count()) === 1, 'c7-fix-row', '开始修复那条履历带展开区（恰一条）');
            // 几何断言（收起态）：事件标签、展开区 summary、操作人三者顶边都在同一行——相差不超过半个行高。
            //   不看 display 取值：display:inline 的 <details> 里 summary 是块级，Chromium 会拆成匿名块，事件标签 / summary / 操作人仍分三行（修复批 2 M-1）。
            //   本行摘要文字 + 事件标签 + 展开区 + 操作人在 640px 抽屉里本来就放不进一行（自然折行），所以分两步量：
            //   ① 把本行临时撑宽到 1800px（排除自然折行），三者必须同一行——这一步只检验展开区的显示模型；
            //   ② 自然宽度下展开区与操作人必须在同一行（操作人不被展开区单独挤到下一行）。
            const geo = await c7row.evaluate((row) => {
                const evt = row.querySelector('.si-tl-evt');
                const sum = row.querySelector('.si-tl-of-fix > summary');
                const op = row.querySelector('.si-tl-op');
                const body = row.querySelector('.si-tl-body') || row;
                const cs = getComputedStyle(body);
                const lh = cs.lineHeight === 'normal' ? parseFloat(cs.fontSize) * 1.2 : parseFloat(cs.lineHeight);
                const top = (el) => el.getBoundingClientRect().top;
                const nat = { evt: top(evt), sum: top(sum), op: top(op), bodyW: body.getBoundingClientRect().width };
                const oldW = row.style.width;
                row.style.width = '1800px';
                const wide = { evt: top(evt), sum: top(sum), op: top(op), bodyW: body.getBoundingClientRect().width };   // 撑宽后的实际内容区宽度（codex 654 建议 1：撑宽是否真生效）
                row.style.width = oldW;
                return { nat, wide, half: lh / 2, lh };
            });
            const fmtG = (g) => `evt=${g.evt.toFixed(1)} summary=${g.sum.toFixed(1)} op=${g.op.toFixed(1)} 内容区宽度=${g.bodyW.toFixed(0)}px`;
            await shotOnFail(page, Math.abs(geo.wide.sum - geo.wide.evt) <= geo.half && Math.abs(geo.wide.op - geo.wide.evt) <= geo.half && geo.wide.bodyW > geo.nat.bodyW + 400, 'c7-fix-same-line',
                `收起态（行撑宽到 1800px，内容区须明显变宽）：事件标签 / 展开区 summary / 操作人顶边在同一行（半个行高 ${geo.half.toFixed(1)}px；撑宽后 ${fmtG(geo.wide)}；自然 ${fmtG(geo.nat)}）`);
            await shotOnFail(page, Math.abs(geo.nat.op - geo.nat.sum) <= geo.half, 'c7-fix-op-with-details',
                `收起态（自然宽度）：操作人与展开区 summary 在同一行（半个行高 ${geo.half.toFixed(1)}px；${fmtG(geo.nat)}）`);
            await c7row.locator('.si-tl-of-fix > summary').click();
            // 展开态（P-La）：自然宽度下操作人顶边与 summary 顶边相差不超过半个行高——展开内容变高后，操作人仍在展开区顶部那一行（vertical-align: top 的作用）
            const geoOpen = await c7row.evaluate((row) => {
                const sum = row.querySelector('.si-tl-of-fix > summary');
                const op = row.querySelector('.si-tl-op');
                const det = row.querySelector('.si-tl-of-fix');
                return { sum: sum.getBoundingClientRect().top, op: op.getBoundingClientRect().top, open: det.open, h: det.getBoundingClientRect().height };
            });
            await shotOnFail(page, geoOpen.open === true && geoOpen.h > geo.lh * 1.5 && Math.abs(geoOpen.op - geoOpen.sum) <= geo.half, 'c7-fix-open-op-top',
                `展开态（自然宽度）：展开区已展开且明显变高，操作人顶边与 summary 顶边相差不超过半个行高（半个行高 ${geo.half.toFixed(1)}px；summary=${geoOpen.sum.toFixed(1)} op=${geoOpen.op.toFixed(1)} 展开区高度=${geoOpen.h.toFixed(1)}px）`);
            const c7txt = await c7row.locator('.si-tl-of-fix').innerText();
            await shotOnFail(page, c7txt.includes(`指定的开发：${DEV_A.name}`) && !c7txt.includes('[object Object]'), 'c7-assignee-name', `展开区「指定的开发：${DEV_A.name}」，不含 [object Object]（实得：${c7txt.replace(/\s+/g, ' ')}）`);
            await page.close();
        }
        {
            // 开发账号看不到该按钮——在场证明：提示条已渲染。另一份对照在上面 C7 的 admin 操作前（在册的开脱成员 12 同一张单）
            const c7c = await mkFault('C7c对照', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
            const page = await loginPage(browser, devBTok);
            await openDetail(page, c7c.id);
            const t = await actionTexts(page);
            await shotOnFail(page, (await page.locator('.si-of-alert').count()) === 1 && !t.includes(BTN.fixAssign), 'c7-dev-no-assign-btn2', `开发账号（有可操作开发在册）看不到「${BTN.fixAssign}」，提示条已渲染（在场证明；实得按钮 ${JSON.stringify(t)}）`);
            await page.close();
        }

        // ═══ C8：无关账号看不到五个按钮 ═══
        console.log('\n── C8：非建单人 / 非 admin / 非开发的账号 ──');
        const c8 = await mkFault('C8无关账号', [[DEV_A, 'code_submitted']], adminTok);
        {
            const page = await loginPage(browser, liaisonTok);
            await openDetail(page, c8.id);
            const t = await actionTexts(page);
            const five = [BTN.report, BTN.state, BTN.fix, BTN.fixAssign, BTN.cancel];
            await shotOnFail(page, five.every(b => !t.includes(b)), 'c8-none', `受理人账号（非建单人 / admin / 本单开发）看不到五个线上异常按钮（实得 ${JSON.stringify(t)}）`);
            await shotOnFail(page, (await page.locator('.si-of-alert').count()) === 1, 'c8-alert-present', '在场证明：该账号的详情确实渲染出顶部提示条（不是页面没加载）');
            await page.close();
        }
        {
            const c8b = await mkOnline('C8b已上线', [[DEV_A, 'code_submitted']]);
            const page = await loginPage(browser, liaisonTok);
            await openDetail(page, c8b);
            const t = await actionTexts(page);
            await shotOnFail(page, !t.includes(BTN.report), 'c8-no-report', `已上线单上该账号也看不到「${BTN.report}」（实得 ${JSON.stringify(t)}）`);
            await page.close();
        }

        // ═══ C10（R3c）：线上异常记录区——一单两轮（第 1 轮取消、第 2 轮进行中）═══
        console.log('\n── C10：线上异常记录区（两轮）──');
        const c10 = await mkFault('C10两轮', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok, { creator: LIAISON_ID, creatorName: '示例对接人' });   // 建单人≠admin → 第 1 轮登记标「管理员代办」
        {
            const cx = await fetchJson(`/api/sys-issues/${c10.id}/online-fault/cancel`, adminTok, { method: 'POST', body: { fault_id: c10.faultId, reason: 'C10 第一轮取消说明' } });
            must(cx.status === 200, `夹具：取消第 1 轮 → 200（实得 ${cx.status} ${JSON.stringify(cx.body)}）`);
            const reg2 = await apiRegister(c10.id, adminTok, 'C10 第二轮现象', 1);
            must(reg2.status === 200 || reg2.status === 201, `夹具：登记第 2 轮 → 2xx（实得 ${reg2.status} ${JSON.stringify(reg2.body)}）`);
            const f2 = await openFaultId(c10.id);
            const st = await fetchJson(`/api/sys-issues/${c10.id}/online-fault/statement`, await signAs(DEV_A.id), { method: 'POST', body: { fault_id: f2, note: 'C10 甲：不是我的问题' } });
            must(st.status === 200 || st.status === 201, `夹具：开发甲在第 2 轮表态 → 2xx（实得 ${st.status} ${JSON.stringify(st.body)}）`);
            const srcKind = (await dbGet('SELECT last_online_source_kind AS k FROM sys_issue_online_faults WHERE id = ?', [c10.faultId])).k;
            const srcLabel = { release_publish: '批次发布', no_commit_acceptance: '免上线直翻', unknown_legacy: '历史存量' }[srcKind];
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c10.id);
            const sec = page.locator('#siDOnlineFaultRecords');
            await shotOnFail(page, (await sec.count()) === 1, 'c10-section', '详情里有「线上异常记录」区块（恰一个）');
            const rounds = await sec.locator('.si-ofr-round').evaluateAll((els) => els.map((e) => e.getAttribute('data-seq')));
            await shotOnFail(page, JSON.stringify(rounds) === JSON.stringify(['2', '1']), 'c10-two-rounds-desc', `两轮都在且倒序（第 2 轮在上；实得 ${JSON.stringify(rounds)}）`);
            await shotOnFail(page, await sec.locator('details.si-ofr').evaluate((d) => d.open === true), 'c10-default-open', '有未结束轮 → 记录区默认展开');
            const r1 = await sec.locator('.si-ofr-round[data-seq="1"]').innerText();
            const r2 = await sec.locator('.si-ofr-round[data-seq="2"]').innerText();
            await shotOnFail(page, r1.includes('结局：已取消') && r1.includes('说明：C10 第一轮取消说明'), 'c10-r1-outcome', `第 1 轮：结局「已取消」+ 取消说明（实得：${r1.replace(/\s+/g, ' ').slice(0, 200)}）`);
            await shotOnFail(page, /结案：\S+ · \S/.test(r1), 'c10-r1-closer', `第 1 轮：结案人与时间（实得：${r1.replace(/\s+/g, ' ').slice(0, 200)}）`);
            // X-L2：结案人 / 登记人 / 时间按库里这一轮的真实值逐轮核对（时间用页面自己的 siFmtDT 格式化库值，排除占位「—」）
            const SEL = 'SELECT reported_by_name, reported_at, reported_on_behalf, outcome_by_name, closed_at FROM sys_issue_online_faults WHERE id = ?';
            const dbR1 = await dbGet(SEL, [c10.faultId]);
            const dbR2 = await dbGet(SEL, [f2]);
            const r1Rows = await sec.locator('.si-ofr-round[data-seq="1"] .si-ofr-row').allInnerTexts();
            const r2Rows = await sec.locator('.si-ofr-round[data-seq="2"] .si-ofr-row').allInnerTexts();
            const closerRow = normRow(r1Rows.find((t) => t.startsWith('结案：')));
            const e1c = await recordRowExpect(page, '结案：', dbR1.outcome_by_name, dbR1.closed_at, 0);
            await shotOnFail(page, e1c.inputsOk && closerRow === e1c.text, 'c10-r1-closer-db', `第 1 轮结案行与库值全等（输入非空且非「—」：${e1c.inputsOk}；期望「${e1c.text}」；实得「${closerRow}」）`);
            const regRow1 = normRow(r1Rows.find((t) => t.startsWith('登记人：')));
            const regRow2 = normRow(r2Rows.find((t) => t.startsWith('登记人：')));
            const e1r = await recordRowExpect(page, '登记人：', dbR1.reported_by_name, dbR1.reported_at, dbR1.reported_on_behalf);
            const e2r = await recordRowExpect(page, '登记人：', dbR2.reported_by_name, dbR2.reported_at, dbR2.reported_on_behalf);
            await shotOnFail(page, e1r.inputsOk && Number(dbR1.reported_on_behalf) === 1 && regRow1 === e1r.text, 'c10-r1-reporter-db', `第 1 轮登记行与库值全等（库 reported_on_behalf=${dbR1.reported_on_behalf}；期望「${e1r.text}」；实得「${regRow1}」）`);
            await shotOnFail(page, e2r.inputsOk && regRow2 === e2r.text, 'c10-r2-reporter-db', `第 2 轮登记行与库值全等（库 reported_on_behalf=${dbR2.reported_on_behalf}；期望「${e2r.text}」；实得「${regRow2}」）`);
            await shotOnFail(page, !r2Rows.some((t) => t.startsWith('结案：')), 'c10-r2-no-closer-row', '第 2 轮（进行中）没有结案行');
            await shotOnFail(page, r1.includes('（管理员代办）'), 'c10-r1-onbehalf', '第 1 轮：登记人注明（管理员代办）');
            await shotOnFail(page, r1.includes('出问题的上线：') && !!srcLabel && r1.includes('上线方式 ' + srcLabel), 'c10-r1-snapshot', `第 1 轮：出问题的上线快照，上线方式「${srcLabel}」（库里 last_online_source_kind=${srcKind}；实得：${r1.replace(/\s+/g, ' ').slice(0, 220)}）`);
            await shotOnFail(page, /上线时间 \d{4}-\d{2}-\d{2}/.test(r1) || /上线时间 \S/.test(r1), 'c10-r1-released-at', '第 1 轮：出问题的上线带上线时间');
            await shotOnFail(page, r2.includes('结局：进行中') && r2.includes('C10 第二轮现象') && !r2.includes('结案：'), 'c10-r2-open', `第 2 轮：结局「进行中」、现象在、没有结案行（实得：${r2.replace(/\s+/g, ' ').slice(0, 200)}）`);
            await shotOnFail(page, r2.includes('示例开发A：C10 甲：不是我的问题'), 'c10-r2-statement', '第 2 轮：开发表态逐条列出（人名：原文）');
            await shotOnFail(page, page._pageErrors.length === 0, 'c10-no-pageerror', `C10 无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
            await page.close();
        }
        {
            // 全部轮都已结束（取消后回已上线）→ 区块仍在（不论当前状态），默认收起
            const c10b = await mkFault('C10全结束', [[DEV_A, 'code_submitted']], adminTok);
            const cx = await fetchJson(`/api/sys-issues/${c10b.id}/online-fault/cancel`, adminTok, { method: 'POST', body: { fault_id: c10b.faultId, reason: 'C10b 取消' } });
            must(cx.status === 200, `夹具：C10b 取消 → 200（实得 ${cx.status}）`);
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c10b.id);
            const sec = page.locator('#siDOnlineFaultRecords');
            await shotOnFail(page, (await sec.count()) === 1 && (await badgeText(page)) === '已上线', 'c10b-shown-when-online', '主状态已回已上线，记录区仍在');
            await shotOnFail(page, await sec.locator('details.si-ofr').evaluate((d) => d.open === false), 'c10b-default-collapsed', '没有未结束轮 → 默认收起');
            await page.close();
            // 从没登记过线上异常的单：整块不出
            const plain = await mkOnline('C10无异常', [[DEV_A, 'code_submitted']]);
            const page2 = await loginPage(browser, adminTok);
            await openDetail(page2, plain);
            await shotOnFail(page2, (await page2.locator('#siDOnlineFaultRecords').count()) === 0, 'c10c-absent', '从没登记过线上异常的单：不出记录区');
            await page2.close();
        }

        // ═══ C11（R3c）：开始修复履历展开——撤回的表态 + 被重建为不涉及代码的成员 ═══
        //   三个可操作开发：甲（示例开发A）与乙（示例用户A）先后表态排除，丙（示例开发D）未表态，所以单子仍是线上异常；
        //   乙点「开始修复」→ 乙自己的表态被撤回（规则 3），甲有未撤回表态 → 被重建为不涉及代码（规则 4），丙重建为待提交。
        console.log('\n── C11：开始修复履历展开 ──');
        {
            const c11 = await mkFault('C11履历', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code'], [DEV_X, 'code_submitted']], adminTok);
            const sa = await fetchJson(`/api/sys-issues/${c11.id}/online-fault/statement`, devATok, { method: 'POST', body: { fault_id: c11.faultId, note: 'C11 甲表态' } });
            const sb = await fetchJson(`/api/sys-issues/${c11.id}/online-fault/statement`, devBTok, { method: 'POST', body: { fault_id: c11.faultId, note: 'C11 乙表态' } });
            must((sa.status === 200 || sa.status === 201) && (sb.status === 200 || sb.status === 201), `夹具：甲、乙各表态 → 2xx（实得 ${sa.status} ${sb.status} ${JSON.stringify([sa.body, sb.body]).slice(0, 200)}）`);
            must((await issueRow(c11.id)).status === '线上异常', '夹具：丙未表态，单子仍是线上异常');
            const page = await loginPage(browser, devBTok);
            await openDetail(page, c11.id);
            await openModalAndFill(page, BTN.fix, []);
            await confirmModal(page);
            await waitBadge(page, '开发中');
            const wd = await dbAll('SELECT id, user_id, withdrawn_at, withdrawn_reason, note FROM sys_issue_online_fault_statements WHERE fault_id = ? ORDER BY id', [c11.faultId]);
            const wdB = wd.find((x) => x.user_id === DEV_B.id);
            const wdA = wd.find((x) => x.user_id === DEV_A.id);
            await shotOnFail(page, !!wdB && !!wdB.withdrawn_at && wdB.withdrawn_reason === '开始修复（改判）' && !!wdA && !wdA.withdrawn_at, 'c11-db', `乙的表态已撤回（原因「开始修复（改判）」），甲的未撤回（实得 ${JSON.stringify(wd)}）`);
            const row = page.locator('.si-tl-item', { hasText: '开始修复' }).filter({ has: page.locator('.si-tl-of-fix') });
            await shotOnFail(page, (await row.count()) === 1, 'c11-row', '开始修复那条履历带展开区（恰一条）');
            const label = await row.locator('.si-tl-evt').innerText();
            await shotOnFail(page, label.includes('开始修复') && label.includes('·第1轮'), 'c11-round-suffix', `履历标签带「·第1轮」（实得「${label}」）`);
            await row.locator('.si-tl-of-fix > summary').click();
            const detailTxt = await row.locator('.si-tl-of-fix').innerText();
            await shotOnFail(page, await row.locator('.si-tl-of-fix li').first().isVisible(), 'c11-expanded-visible', '点开后撤回的表态列表可见');
            await shotOnFail(page, detailTxt.includes('撤回的表态') && detailTxt.includes(`${wdB && DEV_B.name}：C11 乙表态`), 'c11-withdrawn-stmt', `展开区列出被撤回的表态（人名：原文）（实得：${detailTxt.replace(/\s+/g, ' ')}）`);
            await shotOnFail(page, /被重建为不涉及代码的成员：.*示例开发A/.test(detailTxt) && !/被重建为不涉及代码的成员：.*示例用户A/.test(detailTxt), 'c11-no-code-members', `展开区列出被重建为不涉及代码的成员（甲，不含触发人乙）（实得：${detailTxt.replace(/\s+/g, ' ')}）`);
            const ofRec = (await page.locator('#siDOnlineFaultRecords').textContent()) || '';
            await shotOnFail(page, ofRec.includes('已开始修复') && ofRec.includes('已撤回：开始修复（改判）'), 'c11-records', '记录区：结局「已开始修复」，乙的表态标「已撤回」+ 原因');
            // 混合轮（同轮既有撤回又有未撤回，codex 653 C-L2）：逐条核对各自样式，撤回样式不能作用到整轮
            const stm = await page.locator('#siDOnlineFaultRecords .si-ofr-round[data-seq="1"] .si-ofr-stmt').evaluateAll((els) => els.map((e) => ({ t: e.textContent.replace(/\s+/g, ' ').trim(), off: e.classList.contains('si-ofr-stmt-off') })));
            const stA = stm.find((x) => x.t.includes('C11 甲表态'));
            const stB = stm.find((x) => x.t.includes('C11 乙表态'));
            const nWithdrawnLines = await page.locator('#siDOnlineFaultRecords .si-ofr-round[data-seq="1"] .si-ofr-withdrawn').count();
            await shotOnFail(page, !!stA && !!stB && stA.off === false && stB.off === true && stm.filter((x) => x.off).length === 1 && nWithdrawnLines === 1, 'c11-mixed-styles', `混合轮：甲（未撤回）不带撤回样式，乙（已撤回）带撤回样式，整轮恰 1 条撤回样式与 1 行「已撤回」说明（实得 ${JSON.stringify(stm)}，说明行 ${nWithdrawnLines}）`);
            // 其他履历行：登记 / 表态 行也带轮次
            const regLabel = await page.locator('.si-tl-item', { hasText: '登记线上异常' }).first().locator('.si-tl-evt').innerText();
            await shotOnFail(page, regLabel.includes('·第1轮'), 'c11-report-suffix', `「登记线上异常」履历行带「·第1轮」（实得「${regLabel}」）`);
            await shotOnFail(page, page._pageErrors.length === 0, 'c11-no-pageerror', `C11 无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
            await page.close();
        }

        // ═══ C12（R3c）：作废——有未结束轮时 admin 作废，时间线与记录区都能看到 ═══
        console.log('\n── C12：作废（有未结束轮）──');
        {
            const c12 = await mkFault('C12作废', [[DEV_A, 'code_submitted']], adminTok);
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c12.id);
            await openModalAndFill(page, '作废', [['#f_reason', 'C12 作废原因']]);
            await confirmModal(page);
            await waitBadge(page, '已作废');
            const tlTxt = await page.locator('.si-timeline').innerText();
            await shotOnFail(page, tlTxt.includes('线上异常第1轮随作废结束'), 'c12-timeline', '时间线可见「线上异常第1轮随作废结束」');
            // 作废后记录区默认收起：折叠的 <details> 内容 innerText 取不到，读 textContent（再单独断言收起状态）
            const r1 = (await page.locator('#siDOnlineFaultRecords .si-ofr-round[data-seq="1"]').textContent().catch(() => '')) || '';
            await shotOnFail(page, r1.includes('结局：随作废结束'), 'c12-record-outcome', `记录区第 1 轮结局「随作废结束」（实得：${r1.replace(/\s+/g, ' ').slice(0, 160)}）`);
            await shotOnFail(page, /结案：\S+ · \S/.test(r1) && r1.includes('C12 作废原因'), 'c12-record-closer-note', '记录区第 1 轮有结案人 / 时间，说明里带作废原因');
            await shotOnFail(page, await page.locator('#siDOnlineFaultRecords details.si-ofr').evaluate((d) => d.open === false), 'c12-collapsed', '作废后没有未结束轮 → 记录区默认收起');
            // X-L2：结案人 / 结案时间 / 登记人按库里这一轮的真实值核对（折叠态读 textContent；排除占位「—」）
            const dbC12 = await dbGet('SELECT reported_by_name, reported_at, reported_on_behalf, outcome_by_name, closed_at FROM sys_issue_online_faults WHERE id = ?', [c12.faultId]);
            const rows12 = await page.locator('#siDOnlineFaultRecords .si-ofr-round[data-seq="1"] .si-ofr-row').evaluateAll((els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
            const closer12 = rows12.find((t) => t.startsWith('结案：')) || '';
            const reporter12 = rows12.find((t) => t.startsWith('登记人：')) || '';
            const e12c = await recordRowExpect(page, '结案：', dbC12.outcome_by_name, dbC12.closed_at, 0);
            const e12r = await recordRowExpect(page, '登记人：', dbC12.reported_by_name, dbC12.reported_at, dbC12.reported_on_behalf);
            await shotOnFail(page, e12c.inputsOk && closer12 === e12c.text, 'c12-closer-db', `作废的结案行与库值全等（输入非空且非「—」：${e12c.inputsOk}；期望「${e12c.text}」；实得「${closer12}」）`);
            await shotOnFail(page, e12r.inputsOk && Number(dbC12.reported_on_behalf) === 0 && reporter12 === e12r.text, 'c12-reporter-db', `登记行与库值全等（库 reported_on_behalf=${dbC12.reported_on_behalf}；期望「${e12r.text}」；实得「${reporter12}」）`);
            await page.close();
        }

        // ═══ C13（R3c）：待我处理——开发的「待我处理」卡含线上异常待处理的单；表态后计数减 1（以分段「线上异常待处理」为主证）═══
        console.log('\n── C13：待我处理（线上异常）──');
        {
            const readCard = async (page) => {
                const t = await page.locator(`.u-stat-card[onclick="siSetStatFilter('my_pending')"] .u-stat-num`).textContent().catch(() => null);
                return t == null ? null : Number(t.trim());
            };
            const loadList = async (page) => { await page.goto(`${BASE_URL}/Sys_Iteration.html`); await page.waitForLoadState('networkidle'); await page.waitForFunction(() => typeof siVisibleTypeList === 'function', null, { timeout: 15000 }); };
            const p0 = await loginPage(browser, devATok);
            await loadList(p0);
            const before = (await readCard(p0)) || 0;
            // 分段「线上异常待处理」的基线 N0：悬停说明里没有该段（计数为 0 时不列）就是 0。断言以分段为主证（只数线上异常单），总数卡只作辅证
            const readSeg = (page) => page.evaluate(() => {
                const c = document.querySelector(`.u-stat-card[onclick="siSetStatFilter('my_pending')"]`);
                const m = /线上异常待处理 (\d+)/.exec(c ? (c.getAttribute('title') || '') : '');
                return m ? Number(m[1]) : 0;
            });
            const segBefore = await readSeg(p0);
            await p0.close();
            const c13a = await mkFault('C13甲', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
            const c13b = await mkFault('C13乙', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
            const c13c = await mkFault('C13暂缓', [[DEV_A, 'code_submitted'], [DEV_B, 'no_code']], adminTok);
            const hold = await fetchJson(`/api/sys-issues/${c13c.id}/hold`, adminTok, { method: 'POST', body: { reason: 'C13 暂缓', fault_id: c13c.faultId } });
            must(hold.status === 200, `夹具：C13c 暂缓 → 200（实得 ${hold.status} ${JSON.stringify(hold.body)}）`);
            const page = await loginPage(browser, devATok);
            await loadList(page);
            const segIs = (n) => waitCond(page, `「线上异常待处理」分段 = ${n}`, (k) => { const c = document.querySelector(`.u-stat-card[onclick="siSetStatFilter('my_pending')"]`); const m = /线上异常待处理 (\d+)/.exec(c ? (c.getAttribute('title') || '') : ''); return (m ? Number(m[1]) : 0) === k; }, n);
            await segIs(segBefore + 2);
            await shotOnFail(page, (await readSeg(page)) === segBefore + 2, 'c13-seg', `「线上异常待处理」分段 = 基线 + 2（线上异常两单；暂缓那单不算）：基线 ${segBefore}，现 ${await readSeg(page)}`);
            await waitCond(page, '「待我处理」卡计数 = 基线 + 2', (n) => { const el = document.querySelector(`.u-stat-card[onclick="siSetStatFilter('my_pending')"] .u-stat-num`); return !!el && Number(el.textContent.trim()) === n; }, before + 2);
            await shotOnFail(page, (await readCard(page)) === before + 2, 'c13-count', `辅证：开发甲的「待我处理」总数卡比造数前多 2：基线 ${before}，现 ${await readCard(page)}`);
            await page.locator(`.u-stat-card[onclick="siSetStatFilter('my_pending')"]`).click();
            const rowOf = (id) => page.locator(`tr[onclick="siOpenDrawer(${id})"]`);
            await waitCond(page, '点卡后筛出两张线上异常单', (ids) => ids.every((i) => !!document.querySelector(`tr[onclick="siOpenDrawer(${i})"]`)), [c13a.id, c13b.id]);
            await shotOnFail(page, (await rowOf(c13a.id).count()) === 1 && (await rowOf(c13b.id).count()) === 1, 'c13-rows', '点卡筛出该两单');
            await shotOnFail(page, (await rowOf(c13c.id).count()) === 0, 'c13-hold-excluded', '暂缓中的线上异常单不在筛选结果里');
            const brk = await page.evaluate(() => { const c = document.querySelector(`.u-stat-card[onclick="siSetStatFilter('my_pending')"]`); return c ? (c.getAttribute('title') || '') : ''; });
            await shotOnFail(page, new RegExp(`线上异常待处理 ${segBefore + 2}(?!\\d)`).test(brk) && !brk.includes('线上异常待表态'), 'c13-breakdown', `卡片悬停分段含「线上异常待处理 ${segBefore + 2}」，没有旧名「待表态」（实得「${brk}」）`);
            // 在页面里对 c13a 表态 → 列表刷新后计数减 1、该单不再出现
            await rowOf(c13a.id).click();
            await waitCond(page, '打开 C13 甲 详情', (i) => siDetail && siDetail.issue && siDetail.issue.id === i && !!document.querySelector('#siDActions') && document.querySelector('#siDActions').innerHTML.trim() !== '', c13a.id);
            await openModalAndFill(page, BTN.state, [['#f_of_note', 'C13 甲：不是我的']]);
            await confirmModal(page);
            await segIs(segBefore + 1);
            await shotOnFail(page, (await readSeg(page)) === segBefore + 1, 'c13-seg-after', `表态后「线上异常待处理」分段减 1（基线 ${segBefore} + 1 = ${segBefore + 1}；现 ${await readSeg(page)}）`);
            await waitCond(page, '表态后「待我处理」卡计数 = 基线 + 1', (n) => { const el = document.querySelector(`.u-stat-card[onclick="siSetStatFilter('my_pending')"] .u-stat-num`); return !!el && Number(el.textContent.trim()) === n; }, before + 1);
            await shotOnFail(page, (await readCard(page)) === before + 1, 'c13-count-after', `辅证：表态后总数卡减 1（基线 ${before} + 1 = ${before + 1}；现 ${await readCard(page)}）`);
            await waitCond(page, '表态后 C13 甲 不在筛选结果里', (i) => !document.querySelector(`tr[onclick="siOpenDrawer(${i})"]`), c13a.id);
            await shotOnFail(page, (await rowOf(c13a.id).count()) === 0 && (await rowOf(c13b.id).count()) === 1, 'c13-rows-after', '表态后：C13 甲 不在筛选结果里，C13 乙 仍在');
            await shotOnFail(page, page._pageErrors.length === 0, 'c13-no-pageerror', `C13 无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
            await page.close();
        }

        // ═══ C14（codex 652 建议）：全员排除——两个开发都表态「不是我的问题」→ 自动回已上线；记录区仍在、结局「全员排除，回到已上线」、默认收起、两条表态原文都在 ═══
        console.log('\n── C14：全员排除后的记录区 ──');
        {
            const c14 = await mkFault('C14全员排除', [[DEV_A, 'code_submitted'], [DEV_B, 'code_submitted']], adminTok);
            const s1 = await fetchJson(`/api/sys-issues/${c14.id}/online-fault/statement`, devATok, { method: 'POST', body: { fault_id: c14.faultId, note: 'C14 甲：不是我的问题' } });
            must(s1.status === 200 || s1.status === 201, `夹具：甲表态 → 2xx（实得 ${s1.status} ${JSON.stringify(s1.body).slice(0, 160)}）`);
            must((await issueRow(c14.id)).status === '线上异常', '夹具：只有甲表态时单子仍是线上异常');
            const s2 = await fetchJson(`/api/sys-issues/${c14.id}/online-fault/statement`, devBTok, { method: 'POST', body: { fault_id: c14.faultId, note: 'C14 乙：也不是我的问题' } });
            must(s2.status === 200 || s2.status === 201, `夹具：乙表态 → 2xx（实得 ${s2.status} ${JSON.stringify(s2.body).slice(0, 160)}）`);
            const dbOut = await dbGet('SELECT outcome FROM sys_issue_online_faults WHERE id = ?', [c14.faultId]);
            await shotOnFail(null, (await issueRow(c14.id)).status === '已上线' && dbOut.outcome === 'excluded', 'c14-db', `库：单子自动回「已上线」且本轮结局 excluded（实得 ${(await issueRow(c14.id)).status} / ${dbOut.outcome}）`);
            const page = await loginPage(browser, adminTok);
            await openDetail(page, c14.id);
            const sec = page.locator('#siDOnlineFaultRecords');
            await shotOnFail(page, (await sec.count()) === 1 && (await badgeText(page)) === '已上线', 'c14-section', '主状态已回已上线，记录区仍在（恰一个）');
            await shotOnFail(page, await sec.locator('details.si-ofr').evaluate((d) => d.open === false), 'c14-collapsed', '没有未结束轮 → 默认收起');
            const rows = await sec.locator('.si-ofr-round[data-seq="1"] .si-ofr-row').evaluateAll((els) => els.map((e) => e.textContent.replace(/\s+/g, ' ').trim()));
            await shotOnFail(page, rows.some((t) => t === '结局：全员排除，回到已上线'), 'c14-outcome', `第 1 轮结局「全员排除，回到已上线」（实得 ${JSON.stringify(rows.slice(0, 2))}）`);
            await shotOnFail(page, rows.some((t) => t.includes(`${DEV_A.name}：C14 甲：不是我的问题`)) && rows.some((t) => t.includes(`${DEV_B.name}：C14 乙：也不是我的问题`)), 'c14-statements', `两位开发的表态原文都保留在记录区（实得 ${JSON.stringify(rows.filter((t) => t.includes('C14')))}）`);
            const ws = await sec.locator('.si-ofr-stmt').first().evaluate((el) => getComputedStyle(el).whiteSpace);
            await shotOnFail(page, ws === 'pre-wrap', 'c14-prewrap', `表态原文样式 white-space = pre-wrap（实得 ${ws}）`);
            await shotOnFail(page, page._pageErrors.length === 0, 'c14-no-pageerror', `C14 无 pageerror（实得 ${JSON.stringify(page._pageErrors)}）`);
            await page.close();
        }
    } catch (e) {
        fail++;
        failDetails.push('用例执行异常: ' + (e && e.message || e));
        console.log('  ❌ 用例执行异常:', e && e.stack || e);
    } finally {
        if (browser) { try { await browser.close(); } catch (_) { /* ignore */ } }
        if (zOriginalStatus !== null) {
            try { await dbRun(`UPDATE users SET status = ? WHERE id = ?`, [zOriginalStatus, DEV_Z.id]); }
            catch (e) { fail++; failDetails.push(`用户 ${DEV_Z.id} 状态还原失败: ${e.message}`); }
        }
    }
    // 失败截图目录：全部通过才清理（unlinkSync / rmdirSync，不用 fs.rmSync）
    if (fail === 0) {
        try {
            for (const f of fs.readdirSync(SCREENSHOT_DIR)) fs.unlinkSync(path.join(SCREENSHOT_DIR, f));
            fs.rmdirSync(SCREENSHOT_DIR);
        } catch (e) { console.warn('截图目录清理失败:', e.message); }
    } else {
        console.log(`  失败截图目录保留: ${SCREENSHOT_DIR}`);
    }
    try { await testEnv.teardown(); } catch (e) { fail++; failDetails.push('teardown 失败: ' + (e && e.message || e)); }
    console.log(`\n=== ${fail === 0 ? 'PASS' : 'FAIL'}：${pass} 项通过 / ${fail} 项失败 ===`);
    if (fail > 0) { console.log('失败清单：'); failDetails.forEach(m => console.log('  - ' + m)); }
    testEnv.finish(fail > 0 ? 1 : 0);
}

main().catch(async (e) => {
    console.error('顶层异常:', e && e.stack || e);
    try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

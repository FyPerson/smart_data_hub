/**
 * test-sys-rel-group-playwright.js — 系统迭代·单据关联组（#142）浏览器套件
 *   本批（C3）只含「列表」部分；详情区块 / 弹层 / 导出加列的用例由 C4 往本文件追加。
 *   方案 20261214 v1.3 §7.1、§7.4 最后一句、§八 浏览器套件一行。
 *
 * 循 test-sys-derive-numbering-playwright.js 范式：被测服务 / 库 / 令牌密钥由 scripts/lib/test-env.js 提供（自起临时隔离实例），
 *   JWT 注入登录；单据直接 SQL 造到实例库（含派生单的 derive_* 列），**关联组走 C1 的写端点**（POST/DELETE /api/sys-rel-groups）。
 *   造数标题 RGL-<标签>-<时间戳>，唯一；收尾先解散自己建的组，再逐个 id 清理，遗留计失败。
 *
 * 用法：node scripts/test-sys-rel-group-playwright.js
 *   可选参数 --shot-dir <目录>（或环境变量 RGL_SHOT_DIR）：给了就把截图（有组的整页 / 筛选后「当前显示 M 张」/ 1024 宽）存进该目录（默认不截图，仓库内零产物）。
 *
 * 夹具（id 升序 = 创建顺序；默认块序 = 块内最大 id 降序）：
 *   X01..X24 独立单（老、垫底）｜f0 + 派生 f0c（不在组里的派生族）｜
 *   G3「丙组」r1 r2（均已拒绝 → 进度分母 0）｜G2「乙组」d1 + 插队单 mid1 + e1（d1 已上线 / e1 已关闭 → 2/2）｜
 *   G1「甲组」a1 + 派生 a1c + 插队单 mid2 + b1 + c1（4 张、1 张已上线）｜G4（含 < " & 的组名）h1 i1｜S1 S2 独立单（最新）
 *   阶段 B 再造 Y01..Y18 独立单（比一切都新）把 G1 挤到跨页边界上。
 *   插队单（mid1/mid2）的 id 夹在组成员之间：没有组时它们夹在中间，建组后合并会把它们挪到组外 → 能证明「合并」真的发生。
 *
 * 用例：
 *   [B]  无组基线（建组之前）：行序 / 页码条 / 1280·1024 宽度的 scrollWidth，且与不依赖页面代码的预期（手写块序 + 库里计数）一致
 *   [T1] 聚组：同组相邻、上方恰一行标题行，内容含组名 / 「x/N 已完成」具体数字 / 涉及系统 / 进度条段数 / 各状态张数（且按列表状态序，不按后端键序）
 *   [T2] 标题行点击后行数不变、抽屉不开（正向对照：点普通行抽屉会开）
 *   [T3] 整组不拆页且标题行不计入条数：跨页数据逐页核单据编号与页码条「共 N 条」（阶段 B）
 *   [T4] 点表头排序后组内成员仍相邻（ID 升序给出逐行预期；标题排序核相邻）
 *   [T5] 筛选后只剩部分成员：「当前显示 M 张」+「看全组」，数字具体；点「看全组」打开的是本组当前显示的第一张；灰显补出的原单不计入 M
 *   [T6] 组名搜索：命中组名时成员行都在，高亮只在标题行的组名上；单据标题命中时高亮仍在单据行
 *   [T7] 含 < " & 的组名显示为字面文本，不多出元素 / 属性
 *   [T8] 导出取行不含标题行（行数、编号、18 列）
 *   [T9] 1280 / 1024 宽下表格容器不比建组之前更宽
 *   [N]  解散全部组后与基线逐字相同（无组时列表回到改前的样子）
 *   [U]  页面纯函数：装箱 / 比例条 / 状态序兜底
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

let BASE_URL = null;
let DB_PATH = null;
let ADMIN_TOK = null;

function openInstanceDb(dbPath) {
    return new Promise((resolve, reject) => {
        const d = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => (err ? reject(err) : resolve(d)));
    });
}
let db = null;
const closeDb = () => new Promise((res, rej) => { if (!db) return res(); const d = db; db = null; d.close((e) => (e ? rej(e) : res())); });
const run = (sql, p = []) => new Promise((res, rej) => db.run(sql, p, function (e) { e ? rej(e) : res(this); }));
const get = (sql, p = []) => new Promise((res, rej) => db.get(sql, p, (e, r) => e ? rej(e) : res(r)));
const all = (sql, p = []) => new Promise((res, rej) => db.all(sql, p, (e, r) => e ? rej(e) : res(r)));

let passed = 0, failed = 0;
let fatalError = null;
function must(cond, msg) {
    if (cond) { passed++; console.log('  ✅ ' + msg); return true; }
    failed++; console.log('  ❌ ' + msg); return false;
}
const J = (v) => JSON.stringify(v);

let RUN_TAG = null;
const createdIssueIds = [];
const createdGroupIds = [];

async function api(method, path, body) {
    const res = await fetch(`${BASE_URL}/api${path}`, {
        method,
        headers: { 'Authorization': `Bearer ${ADMIN_TOK}`, 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
    });
    let data = null;
    try { data = await res.json(); } catch (_) { data = null; }
    return { status: res.status, data };
}

const LABEL = {};   // 标签 → 单据 id
async function mkIssue(label, status, system, extra = {}) {
    const cols = ['type', 'status', 'title', 'system_name', 'source', 'created_by', 'created_by_name', 'intake_required'];
    const vals = [extra.type || 'bug', status, `RGL-${label}-${RUN_TAG}`, system, '内部', 1, '管理员', 1];
    for (const [k, v] of Object.entries(extra)) { if (k === 'type') continue; cols.push(k); vals.push(v); }
    const r = await run(`INSERT INTO sys_issues (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, vals);
    createdIssueIds.push(r.lastID);
    LABEL[label] = r.lastID;
    return r.lastID;
}
async function mkRoot(label, status, system) { return mkIssue(label, status, system); }
async function mkChild(label, rootLabel, seq, status, system) {
    const root = LABEL[rootLabel];
    const id = await mkIssue(label, status, system, { origin_issue_id: root, derive_root_id: root, derive_seq: seq, derive_reason: 'C3 套件夹具' });
    await run('UPDATE sys_issues SET derive_seq_alloc = ? WHERE id = ?', [seq, root]);
    return id;
}
const pad2 = (n) => String(n).padStart(2, '0');

// ───────────── 页面侧读取（在 page.evaluate 里运行） ─────────────
function readTbody() {
    const trs = [...document.querySelectorAll('#siTbody tr')];
    return trs.map((tr) => {
        if (tr.classList.contains('si-rg-head')) {
            const td = tr.querySelector('td');
            const nameEl = tr.querySelector('.si-rg-name');
            const bar = tr.querySelector('.si-rg-bar');
            const prog = tr.querySelector('.si-rg-prog');
            const cnt = tr.querySelector('.si-rg-count');
            const link = tr.querySelector('.si-rg-link');
            const sum = tr.querySelector('.si-rg-sum');
            return {
                kind: 'head',
                gid: tr.getAttribute('data-rg-id'),
                name: nameEl ? nameEl.textContent : null,
                nameHit: !!(nameEl && nameEl.classList.contains('si-rg-name-hit')),
                sys: [...tr.querySelectorAll('.si-rg-sys .u-sys-tag')].map((x) => x.textContent),
                sum: sum ? sum.textContent : null,
                prog: prog ? prog.textContent : null,
                barSegs: bar ? bar.querySelectorAll('i').length : 0,
                barOn: bar ? bar.querySelectorAll('i.on').length : 0,
                ratio: !!(bar && bar.classList.contains('si-rg-bar-ratio')),
                hasBar: !!bar,
                count: cnt ? cnt.textContent : null,
                link: link ? link.textContent : null,
                linkOnclick: link ? link.getAttribute('onclick') : null,
                onclick: tr.getAttribute('onclick'),
                colspan: td ? td.getAttribute('colspan') : null,
                tdCount: tr.querySelectorAll('td').length,
                elCount: tr.getElementsByTagName('*').length,
                attrs: tr.getAttributeNames().sort(),
                tdAttrs: td ? td.getAttributeNames().sort() : [],
                fullText: tr.textContent,
            };
        }
        const titleTd = tr.querySelector('td:nth-child(5)');
        const t = titleTd ? titleTd.textContent : '';
        const m = /RGL-([A-Za-z0-9]+)-\d{6,}/.exec(t);
        return {
            kind: 'row',
            label: m ? m[1] : null,
            cls: tr.className,
            onclick: tr.getAttribute('onclick'),
            hit: tr.classList.contains('si-row-search-hit'),
            ctx: tr.classList.contains('si-row-context'),
            inGroup: tr.classList.contains('si-rg-member'),
            groupLast: tr.classList.contains('si-rg-last'),
        };
    });
}
const readPagerText = () => { const e = document.querySelector('#sysIterationPagination .u-page-info'); return e ? e.textContent : null; };
// 统计卡（状态卡）与类型卡的数字：按卡片文字标签取（DOM 顺序无关）
function readCardNums() {
    const pick = (sel) => Object.fromEntries([...document.querySelectorAll(sel + ' .u-stat-card')].map((c) => [c.querySelector('.u-stat-label').textContent.trim(), Number(c.querySelector('.u-stat-num').textContent)]));
    return { stats: pick('#siStatsRow'), types: pick('#siTypeCardsRow') };
}
function readWidths() {
    const wrap = document.querySelector('#sysIterationListTable').closest('.u-corr-table-wrap');
    return { wrapSw: wrap.scrollWidth, wrapCw: wrap.clientWidth, docSw: document.documentElement.scrollWidth, docCw: document.documentElement.clientWidth };
}

// 详情「关联单据」区块（#siRelGroupSection）的结构化读数；区块不在页面里返回 null
function readRgBlock() {
    const sec = document.getElementById('siRelGroupSection');
    if (!sec) return null;
    // [#142 吸顶 2026-12-15] 成员行与作废提示在紧随其后的 #siRelGroupMembers（随正文滚动），组信息与组按钮在吸顶头 #siRelGroupSection
    const mem = document.getElementById('siRelGroupMembers');
    const txt = (el) => (el ? el.textContent : null);
    const chain = document.querySelector('#siDBody .si-chain');
    return {
        name: txt(sec.querySelector('.si-rg-name')),
        nameKids: sec.querySelector('.si-rg-name') ? sec.querySelector('.si-rg-name').children.length : -1,
        prog: txt(sec.querySelector('.si-rg-prog')),
        barSegs: sec.querySelector('.si-rg-bar') ? sec.querySelectorAll('.si-rg-bar i').length : 0,
        sum: txt(sec.querySelector('.si-rg-sum')),
        rows: [...(mem ? mem.querySelectorAll('.si-rg-mrow') : [])].map((r) => ({
            cur: r.classList.contains('cur'),
            no: txt(r.querySelector('b')),
            title: txt(r.querySelector('.si-rg-mtitle')),
            sys: txt(r.querySelector('.u-sys-tag')) || '',
            status: txt(r.querySelector('.u-status-badge')),
            go: !!r.querySelector('.si-rg-mgo'),
            main: !!r.querySelector('.si-rg-maintag'),
            rm: !!r.querySelector('.si-rg-mrm'),
            curMark: !!r.querySelector('.si-rg-mcur'),
            hasChainClass: r.classList.contains('si-chain-row'),
        })),
        voidNote: txt(mem ? mem.querySelector('.si-rg-voidnote') : null),
        memInHead: sec.querySelectorAll('.si-rg-mrow, .si-rg-voidnote').length,
        memAfterHead: !mem || sec.nextElementSibling === mem,
        acts: [...sec.querySelectorAll('[data-rg-act]')].map((b) => b.getAttribute('data-rg-act')),
        actLabels: [...sec.querySelectorAll('[data-rg-act]')].map((b) => b.textContent),
        noneText: txt(sec.querySelector('.si-rg-none span')),
        aboveChain: chain ? !!(sec.compareDocumentPosition(chain) & Node.DOCUMENT_POSITION_FOLLOWING) : null,
        usesChainClass: sec.classList.contains('si-chain') || sec.querySelectorAll('.si-chain-row').length > 0,
        sw: sec.scrollWidth, cw: sec.clientWidth,
    };
}
// [2026-12-15 吸顶] 详情抽屉吸顶测量：未吸顶时操作栏与上一块（成员区，没有成员区时是吸顶头）的留白；撑长正文滚到底后吸顶头与操作栏的位置。
//   只测布局：临时塞一个 3000px 的占位块，量完移除并滚回顶部。
async function readStick() {
    const body = document.getElementById('siDBody');
    const head = document.getElementById('siRelGroupSection');
    const mem = document.getElementById('siRelGroupMembers');
    const bar = document.getElementById('siDActions');
    if (!head || !bar) return { error: 'missing', head: !!head, mem: !!mem, bar: !!bar };
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const pad = parseFloat(getComputedStyle(body).paddingTop);
    const above = mem || head;
    body.scrollTop = 0; await frame();
    const barBefore = getComputedStyle(bar, '::before').display;
    const gapBelowMem = Math.round(bar.getBoundingClientRect().top - above.getBoundingClientRect().bottom);
    // 吸顶头的白色阴影向上伸 26px：头部前面有别的块（提醒条等）时，两者之间的留白须 ≥ 26px，阴影才不盖住那块的下边框
    const prev = head.previousElementSibling;
    const gapAboveHead = prev ? Math.round(head.getBoundingClientRect().top - prev.getBoundingClientRect().bottom) : null;
    const headShadow = getComputedStyle(head).boxShadow;
    const headPos = getComputedStyle(head).position, barPos = getComputedStyle(bar).position;
    const varH = body.style.getPropertyValue('--si-rg-stick-h');
    const pad2 = document.createElement('div'); pad2.style.height = '3000px'; body.appendChild(pad2);
    body.scrollTop = body.scrollHeight; await frame();
    const b = body.getBoundingClientRect(), h = head.getBoundingClientRect(), a = bar.getBoundingClientRect();
    const hit = document.elementFromPoint(h.left + 4, h.top + 4);
    const out = { hasMem: !!mem, scrolled: body.scrollTop > 0, pad, barBefore, gapBelowMem, gapAboveHead, headShadow, headPos, barPos, varH, headH: Math.round(h.height),
        headTop: Math.round(h.top - b.top), barTop: Math.round(a.top - b.top), headBottom: Math.round(h.bottom - b.top),
        barH: Math.round(a.height), barKids: bar.children.length, memGone: !mem || mem.getBoundingClientRect().bottom <= h.bottom + 1,
        hitHead: !!hit && head.contains(hit) };
    pad2.remove(); body.scrollTop = 0;
    return out;
}
async function openDetail(page, id) {
    await page.evaluate((x) => siOpenDrawer(x), id);
    await page.waitForFunction((x) => siDetail && siDetail.issue && Number(siDetail.issue.id) === x && !document.getElementById('siDBody').textContent.includes('加载中'), id, { timeout: 10000 });
}
async function waitModal(page, open) {
    await page.waitForFunction((o) => document.getElementById('siModalOverlay').classList.contains('open') === o, open, { timeout: 10000 });
}
async function waitToast(page, sub) {
    await page.waitForFunction((s) => [...document.querySelectorAll('#toast-container > *')].some((e) => e.textContent.includes(s)), sub, { timeout: 8000 });
}
async function resetUi(page) {
    await page.evaluate(() => { siCloseModal(); siCloseDrawer(); });
}

// ───────────── 套件侧助手 ─────────────
const tag = (e) => (e.kind === 'head' ? `H:${e.gid}` : e.label);
async function newLoggedPage(browser, viewport, token) {
    const ctx = await browser.newContext({ viewport: viewport || { width: 1440, height: 900 } });
    const page = await ctx.newPage();
    const consoleErrors = [];
    page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
    page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));
    page.on('dialog', (d) => d.accept());
    page._r409 = [];   // 状态码 409 的响应：方法 + 路径（收尾核对「放行的 409」确是故意造的那几个请求）
    page.on('response', (res) => { if (res.status() === 409) page._r409.push(`${res.request().method()} ${new URL(res.url()).pathname}`); });
    await page.goto(`${BASE_URL}/login.html`);
    await page.evaluate((t) => { localStorage.setItem('token', t); }, token || ADMIN_TOK);
    page._consoleErrors = consoleErrors;
    return page;
}
// 打开列表并等到「最新的夹具单」已进 siList（等信号绑在被断言的对象上）
async function loadList(page, newestId, wantGroups) {
    await page.goto(`${BASE_URL}/Sys_Iteration.html`);
    await page.waitForFunction((id) => typeof siList !== 'undefined' && siList.some((x) => Number(x.id) === id)
        && document.querySelector('#siTbody tr td') !== null, newestId, { timeout: 20000 });
    if (wantGroups) await page.waitForFunction((n) => document.querySelectorAll('#siTbody tr.si-rg-head').length >= n, wantGroups, { timeout: 10000 });
}
async function setSearch(page, q) {
    await page.fill('#siFSearch', q);
    await page.waitForFunction((v) => siActiveSearch === v.trim().toLowerCase(), q, { timeout: 5000 });
}
async function gotoPageNo(page, n) {
    for (let guard = 0; guard < 60; guard++) {
        const txt = await page.evaluate(readPagerText);
        const m = /第 (\d+) \/ (\d+) 页 · 共 (\d+) 条/.exec(txt || '');
        if (!m) throw new Error('页码条文本不可解析：' + txt);
        if (Number(m[1]) === n) return { page: n, pages: Number(m[2]), total: Number(m[3]) };
        if (Number(m[1]) > n) throw new Error('已越过目标页');
        await page.click('#sysIterationPagination [data-page-nav="next"]');
        await page.waitForFunction((cur) => { const e = document.querySelector('#sysIterationPagination .u-page-info'); return e && !e.textContent.startsWith(`第 ${cur} /`); }, Number(m[1]), { timeout: 5000 });
    }
    throw new Error('翻页超过 60 次');
}
async function readAllPages(page) {
    const out = [];
    await gotoPageNo(page, 1);
    for (let p = 1; p <= 60; p++) {
        const rows = await page.evaluate(readTbody);
        out.push({ page: p, rows });
        const next = await page.$('#sysIterationPagination [data-page-nav="next"]:not([disabled])');
        if (!next) break;
        await next.click();
        await page.waitForFunction((cur) => { const e = document.querySelector('#sysIterationPagination .u-page-info'); return e && e.textContent.startsWith(`第 ${cur + 1} /`); }, p, { timeout: 5000 });
    }
    return out;
}
async function setViewport(page, w, h) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
}
async function widthsAt(page, w) {
    await setViewport(page, w, 900);
    return page.evaluate(readWidths);
}
async function shot(page, name) {
    const i = process.argv.indexOf('--shot-dir');
    const dir = (i >= 0 && process.argv[i + 1]) || process.env.RGL_SHOT_DIR;
    if (!dir) return;
    fs.mkdirSync(dir, { recursive: true });
    await page.screenshot({ path: `${dir}/${name}`, fullPage: true });
}
// 抽屉截图：等抽屉滑入动画结束（右缘进到视口内）再对抽屉元素本身截图
async function shotDrawer(page, name) {
    const i = process.argv.indexOf('--shot-dir');
    const dir = (i >= 0 && process.argv[i + 1]) || process.env.RGL_SHOT_DIR;
    if (!dir) return;
    await page.waitForFunction(() => { const r = document.getElementById('siDrawer').getBoundingClientRect(); return r.right <= window.innerWidth + 1 && r.left >= 0; }, null, { timeout: 5000 });
    fs.mkdirSync(dir, { recursive: true });
    await page.locator('#siDrawer').screenshot({ path: `${dir}/${name}` });
}
// [2026-12-15 吸顶] 抽屉吸顶截图：未滚动一张，撑长正文后滚下 400px 一张，拍完移除占位并滚回顶部
async function shotStick(page, prefix) {
    const i = process.argv.indexOf('--shot-dir');
    const dir = (i >= 0 && process.argv[i + 1]) || process.env.RGL_SHOT_DIR;
    if (!dir) return;
    await shotDrawer(page, prefix + '-top.png');
    await page.evaluate(() => { const b = document.getElementById('siDBody'); const p = document.createElement('div'); p.id = '__shotPad'; p.style.height = '1500px'; b.appendChild(p); b.scrollTop = 400; });
    await page.waitForTimeout(100);
    await shotDrawer(page, prefix + '-scrolled.png');
    await page.evaluate(() => { const p = document.getElementById('__shotPad'); if (p) p.remove(); document.getElementById('siDBody').scrollTop = 0; });
}
// 一个组内：标题行紧贴成员上方，成员连续，成员之间没有别的行或标题行；返回错误说明（空串 = 通过）
function adjacencyProblem(seq, headTag, memberLabels) {
    const idx = seq.map(tag);
    const h = idx.indexOf(headTag);
    if (h < 0) return `没找到 ${headTag}`;
    const got = idx.slice(h + 1, h + 1 + memberLabels.length);
    const a = [...got].sort(), b = [...memberLabels].sort();
    if (J(a) !== J(b)) return `${headTag} 下方 ${memberLabels.length} 行应恰为 ${J(memberLabels)}（任意序），实得 ${J(got)}`;
    return '';
}

(async () => {
    await testEnv.ready();
    BASE_URL = testEnv.env().baseUrl;
    DB_PATH = testEnv.env().dbPath;
    RUN_TAG = Date.now();
    const T5 = String(RUN_TAG).slice(-5);
    let browser;
    try {
        db = await openInstanceDb(DB_PATH);
        const admin = await get(`SELECT id FROM users WHERE role = 'admin' AND status = 'active' ORDER BY id LIMIT 1`);
        if (!admin) throw new Error('实例库中无 active admin');
        ADMIN_TOK = await testEnv.signToken(admin.id);
        const me = await fetch(`${BASE_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${ADMIN_TOK}` } });
        must(me.status === 200, `[前置] 合法令牌打 /api/auth/me 应 200，实得 ${me.status}`);
        const sig = ADMIN_TOK.split('.');
        const bad = `${sig[0]}.${sig[1]}.${(sig[2][0] === 'A' ? 'B' : 'A') + sig[2].slice(1)}`;
        const meBad = await fetch(`${BASE_URL}/api/auth/me`, { headers: { Authorization: `Bearer ${bad}` } });
        must(meBad.status !== 200, `[前置] 篡改签名段的令牌应被拒（非 200），实得 ${meBad.status}`);
        const preGroups = await get('SELECT COUNT(*) AS c FROM sys_issue_rel_groups');
        must(preGroups.c === 0, `[前置] 实例库里原本没有关联组（实得 ${preGroups.c}）——无组基线才成立`);

        // ───────── 夹具（阶段 A）─────────
        for (let n = 1; n <= 24; n++) await mkRoot(`X${pad2(n)}`, '待受理', 'BMS');
        await mkRoot('f0', '已上线', 'BMS');
        await mkChild('f0c', 'f0', 1, '待处理', 'BMS');
        await mkRoot('r1', '已拒绝', 'BMS');
        await mkRoot('r2', '已拒绝', 'HRD');
        await mkRoot('d1', '已上线', 'HRD');
        await mkRoot('mid1', '待受理', 'BMS');
        await mkRoot('e1', '已关闭', 'BMS');
        await mkRoot('a1', '开发中', 'BMS');
        await mkChild('a1c', 'a1', 1, '待验证', 'BMS');
        await mkRoot('mid2', '待受理', 'BMS');
        await mkRoot('b1', '已上线', 'HRD');
        await mkRoot('c1', '待处理', '电子签');
        await mkRoot('h1', '待受理', 'BMS');
        await mkRoot('i1', '待受理', 'HRD');
        await mkRoot('S1', '待处理', 'BMS');
        await mkRoot('S2', '待处理', 'BMS');
        const NAMES = {
            G1: `RGL甲组-${T5}`, G2: `RGL乙组-${T5}`, G3: `RGL丙组-${T5}`,
            G4: '<b>"&</b><img src=x onerror=1>',   // 恰 30 字，含 < " &，且带一个会真执行的 <img onerror>
        };
        must(NAMES.G4.length === 30, `[前置] 特殊字符组名恰 30 字（组名上限），实得 ${NAMES.G4.length}`);
        const newestA = LABEL.S2;
        const totalLive = async () => (await get(`SELECT COUNT(*) AS c FROM sys_issues WHERE status <> '已作废'`)).c;

        browser = await chromium.launch();
        const page = await newLoggedPage(browser);
        await loadList(page, newestA, 0);

        // ═══ [B] 无组基线（建组之前）═══
        console.log('\n── [B] 无组基线：行序 / 页码条 / 宽度 ──');
        const noGroupExpected = ['S2', 'S1', 'i1', 'h1', 'c1', 'b1', 'mid2', 'a1', 'a1c', 'e1', 'mid1', 'd1', 'r2', 'r1', 'f0', 'f0c']
            .concat(Array.from({ length: 9 }, (_, k) => `X${pad2(24 - k)}`));
        await gotoPageNo(page, 1);
        const blRows = await page.evaluate(readTbody);
        const blPager = await page.evaluate(readPagerText);
        const blN = await totalLive();
        must(J(blRows.map(tag)) === J(noGroupExpected),
            `[B] 无组时第 1 页逐行预期（手写块序：独立单 / 派生族按块内最大 id 降序）：${J(noGroupExpected)}，实得 ${J(blRows.map(tag))}`);
        must(blRows.every((r) => r.kind === 'row'), '[B] 无组时表体里没有任何组标题行');
        must(new RegExp(`^第 1 / \\d+ 页 · 共 ${blN} 条$`).test(blPager || ''), `[B] 无组时页码条「共 N 条」N 等于库里非作废单张数 ${blN}，实得 "${blPager}"`);
        must(blRows.filter((r) => r.kind === 'row').length === 25, `[B] 第 1 页恰 25 行，实得 ${blRows.length}`);
        const blW1280 = await widthsAt(page, 1280);
        const blW1024 = await widthsAt(page, 1024);
        await setViewport(page, 1440, 900);
        const blRowsAfterResize = await page.evaluate(readTbody);
        must(J(blRowsAfterResize) === J(blRows), '[B] 改视口宽度不改变行内容（基线稳定）');
        const siRowsBeforeGroups = await page.evaluate(() => siList.length);
        must(await page.evaluate(() => Array.isArray(siRelGroups) && siRelGroups.length === 0), '[B] 无组时 siRelGroups 为空数组');
        must(siRowsBeforeGroups === blN, `[B] siList 行数等于库里非作废单张数（${siRowsBeforeGroups} vs ${blN}）`);

        // ───────── 建组（走 C1 写端点）─────────
        async function mkGroup(name, labels) {
            const r = await api('POST', '/sys-rel-groups', { name, issue_ids: labels.map((l) => LABEL[l]) });
            if (r.status !== 200 || !r.data || !r.data.id) throw new Error(`建组「${name}」失败：HTTP ${r.status} ${J(r.data)}`);
            createdGroupIds.push(r.data.id);
            return r.data.id;
        }
        const GID = {};
        GID.G1 = await mkGroup(NAMES.G1, ['a1', 'b1', 'c1']);
        GID.G2 = await mkGroup(NAMES.G2, ['d1', 'e1']);
        GID.G3 = await mkGroup(NAMES.G3, ['r1', 'r2']);
        GID.G4 = await mkGroup(NAMES.G4, ['h1', 'i1']);
        const GID_STR = Object.fromEntries(Object.entries(GID).map(([k, v]) => [k, String(v)]));
        await loadList(page, newestA, 4);
        await shot(page, 'rel-group-list-1440.png');

        // ═══ [T1] 聚组与标题行内容 ═══
        console.log('\n── [T1] 聚组：同组相邻、上方恰一行标题行、标题行内容 ──');
        await gotoPageNo(page, 1);
        const rows1 = await page.evaluate(readTbody);
        const groupedExpected = ['S2', 'S1', 'H:' + GID.G4, 'i1', 'h1', 'H:' + GID.G1, 'c1', 'b1', 'a1', 'a1c', 'mid2',
            'H:' + GID.G2, 'e1', 'd1', 'mid1', 'H:' + GID.G3, 'r2', 'r1', 'f0', 'f0c']
            .concat(Array.from({ length: 9 }, (_, k) => `X${pad2(24 - k)}`));
        must(J(rows1.map(tag)) === J(groupedExpected), `[T1] ⭐ 第 1 页逐行预期（同组并成一块、块位置取组内最靠前的族块、插队单被挤出组外、标题行在块首）：${J(groupedExpected)}，实得 ${J(rows1.map(tag))}`);
        for (const [g, members] of [['G1', ['c1', 'b1', 'a1', 'a1c']], ['G2', ['e1', 'd1']], ['G3', ['r2', 'r1']], ['G4', ['i1', 'h1']]]) {
            const p = adjacencyProblem(rows1, 'H:' + GID[g], members);
            must(p === '', `[T1] ${g} 标题行紧贴成员上方、成员连续${p ? '：' + p : ''}`);
        }
        must(rows1.filter((r) => r.kind === 'head').length === 4, `[T1] 第 1 页恰 4 行组标题行（每组一行），实得 ${rows1.filter((r) => r.kind === 'head').length}`);
        must(rows1.filter((r) => r.kind === 'row').length === 25, `[T1] 标题行不计入每页条数：第 1 页单据行恰 25 行，实得 ${rows1.filter((r) => r.kind === 'row').length}`);
        const headBy = (g) => rows1.find((r) => r.kind === 'head' && r.gid === GID_STR[g]);
        const h1x = headBy('G1'), h2x = headBy('G2'), h3x = headBy('G3'), h4x = headBy('G4');
        must(h1x && h1x.name === NAMES.G1 && h1x.prog === '1/4 已完成', `[T1] ⭐ G1 标题行：组名 + 「1/4 已完成」（a1 开发中、a1c 待验证、b1 已上线、c1 待处理），实得 ${J(h1x && [h1x.name, h1x.prog])}`);
        must(h1x && J(h1x.sys) === J(['BMS', 'HRD', '电子签']), `[T1] G1 涉及系统徽章 [BMS,HRD,电子签]，实得 ${J(h1x && h1x.sys)}`);
        must(h1x && h1x.hasBar && !h1x.ratio && h1x.barSegs === 4 && h1x.barOn === 1, `[T1] G1 进度条 4 段、绿 1 段，实得 段=${h1x && h1x.barSegs} 绿=${h1x && h1x.barOn}`);
        must(h1x && h1x.count === null && h1x.link === null, `[T1] G1 成员全部在列表里：没有「当前显示 M 张」与「看全组」，实得 ${J(h1x && [h1x.count, h1x.link])}`);
        must(h2x && h2x.prog === '2/2 已完成' && J(h2x.sys) === J(['HRD', 'BMS']) && h2x.barSegs === 4 - 2 && h2x.barOn === 2,
            `[T1] G2 标题行：「2/2 已完成」、系统 [HRD,BMS]（按编号升序首次出现）、进度条 2 段全绿，实得 ${J(h2x && [h2x.prog, h2x.sys, h2x.barSegs, h2x.barOn])}`);
        must(h3x && h3x.hasBar === false && h3x.prog === '暂无计入进度的单据' && !/\d+\/\d+/.test(h3x.fullText),
            `[T1] G3（两张都已拒绝，分母 0）：不画进度条，写「暂无计入进度的单据」，不出现 x/N，实得 ${J(h3x && [h3x.hasBar, h3x.prog])}`);
        must(h3x && h3x.sum === '已拒绝 2', `[T1] G3 各状态张数「已拒绝 2」，实得 ${J(h3x && h3x.sum)}`);
        must(h4x && h4x.prog === '0/2 已完成' && h4x.sum === '待受理 2', `[T1] G4 「0/2 已完成」「待受理 2」，实得 ${J(h4x && [h4x.prog, h4x.sum])}`);
        // 各状态张数的顺序：后端给的键序是「按单据编号升序、状态首次出现」（开发中、待验证、已上线、待处理），页面要按列表状态序重排
        const g1BackendOrder = await page.evaluate((gid) => Object.keys(siRelGroups.find((g) => Number(g.id) === gid).status_counts), GID.G1);
        must(J(g1BackendOrder) === J(['开发中', '待验证', '已上线', '待处理']), `[T1] 前置：后端 G1 的 status_counts 键序是编号序首次出现 ["开发中","待验证","已上线","待处理"]（编号小的单状态靠后、编号大的单 c1「待处理」状态靠前），实得 ${J(g1BackendOrder)}`);
        must(h1x && h1x.sum === '待处理 1 · 开发中 1 · 待验收 1 · 已上线 1',
            `[T1] ⭐ G1 各状态张数按列表状态排序表重排（待处理<开发中<待验证(显示待验收)<已上线），不是后端键序，实得 "${h1x && h1x.sum}"`);
        must(h2x && h2x.sum === '已上线 1 · 已归档 1', `[T1] G2 各状态张数「已上线 1 · 已归档 1」（已关闭显示为已归档），实得 "${h2x && h2x.sum}"`);
        const memberRows = rows1.filter((r) => r.kind === 'row' && r.inGroup);
        must(memberRows.length === 10 && memberRows.every((r) => r.onclick && /^siOpenDrawer\(\d+\)$/.test(r.onclick)),
            `[T1] 成员行（G1 4 + G2 2 + G3 2 + G4 2 = 10 行）带成员样式类且仍可点开详情，实得 ${memberRows.length}`);
        must(rows1.filter((r) => r.kind === 'row' && r.groupLast).length === 4, '[T1] 每个组的最后一个成员行带组尾样式类（共 4 个）');
        must(rows1.filter((r) => r.kind === 'row' && ['mid2', 'mid1', 'S1', 'S2', 'f0', 'f0c'].includes(r.label)).every((r) => !r.inGroup), '[T1] 不在组里的行（插队单、独立单、未入组的派生族）不带成员样式类');

        // ═══ [T2] 标题行点击后行数不变、抽屉不开 ═══
        console.log('\n── [T2] 组标题行不可点、不折叠 ──');
        const headRowShape = rows1.filter((r) => r.kind === 'head');
        must(headRowShape.every((r) => r.onclick === null && r.colspan === '17' && r.tdCount === 1),
            `[T2] 标题行 <tr> 不带 onclick、单元格 colspan=17 且只有 1 个 td，实得 ${J(headRowShape.map((r) => [r.onclick, r.colspan, r.tdCount]))}`);
        const trCountBefore = await page.evaluate(() => document.querySelectorAll('#siTbody tr').length);
        await page.click(`#siTbody tr.si-rg-head[data-rg-id="${GID.G1}"] .si-rg-name`);
        await page.click(`#siTbody tr.si-rg-head[data-rg-id="${GID.G2}"] td`, { position: { x: 600, y: 8 } });
        await page.evaluate(() => new Promise((r) => setTimeout(r, 400)));
        const afterClick = await page.evaluate(() => ({
            trs: document.querySelectorAll('#siTbody tr').length,
            open: document.getElementById('siDrawer').classList.contains('open'),
            overlay: document.getElementById('siOverlay').classList.contains('open'),
            openId: siOpenId,
        }));
        must(afterClick.trs === trCountBefore && afterClick.open === false && afterClick.overlay === false && afterClick.openId === null,
            `[T2] ⭐ 点两次标题行后表体行数不变（${trCountBefore}→${afterClick.trs}）、抽屉没有打开，实得 ${J(afterClick)}`);
        await page.click(`#siTbody tr:has(td:nth-child(5):text("RGL-b1-${RUN_TAG}"))`);
        await page.waitForFunction((id) => siOpenId === id && document.getElementById('siDrawer').classList.contains('open'), LABEL.b1, { timeout: 8000 });
        must(true, '[T2] 正向对照：点同组的普通成员行抽屉会打开（点击机制本身有效）');
        await page.evaluate(() => siCloseDrawer());

        // ═══ [T4] 排序后组内成员仍相邻 ═══
        console.log('\n── [T4] 点表头排序后同组成员仍相邻 ──');
        await setSearch(page, 'rgl-');
        await page.click('#sysIterationListTable th[data-sort-by="id"]');   // 第一下：id 降序
        await page.waitForFunction(() => sysIterationSorter.getState().sortBy === 'id', null, { timeout: 5000 });
        await page.click('#sysIterationListTable th[data-sort-by="id"]');   // 第二下：id 升序
        await page.waitForFunction(() => { const s = sysIterationSorter.getState(); return s.sortBy === 'id' && s.sortDir === 'asc'; }, null, { timeout: 5000 });
        const asc = (await readAllPages(page)).flatMap((p) => p.rows);
        const ascExpected = Array.from({ length: 24 }, (_, k) => `X${pad2(k + 1)}`)
            .concat(['f0', 'f0c', 'H:' + GID.G3, 'r1', 'r2', 'H:' + GID.G2, 'd1', 'e1', 'mid1', 'H:' + GID.G1, 'a1', 'a1c', 'b1', 'c1', 'mid2', 'H:' + GID.G4, 'h1', 'i1', 'S1', 'S2']);
        must(J(asc.map(tag)) === J(ascExpected), `[T4] ⭐ ID 升序：合并发生在排序之后——组块位置取组内最靠前的族块，成员相邻（手写预期）：${J(ascExpected)}，实得 ${J(asc.map(tag))}`);
        await page.click('#sysIterationListTable th[data-sort-by="title"]');
        await page.waitForFunction(() => sysIterationSorter.getState().sortBy === 'title', null, { timeout: 5000 });
        const byTitle = (await readAllPages(page)).flatMap((p) => p.rows);
        for (const [g, members] of [['G1', ['c1', 'b1', 'a1', 'a1c']], ['G2', ['e1', 'd1']], ['G3', ['r2', 'r1']], ['G4', ['i1', 'h1']]]) {
            const p = adjacencyProblem(byTitle, 'H:' + GID[g], members);
            must(p === '', `[T4] 按标题排序后 ${g} 标题行紧贴成员、成员连续${p ? '：' + p : ''}`);
        }
        must(byTitle.filter((r) => r.kind === 'head').length === 4, `[T4] 按标题排序后仍恰 4 行标题行，实得 ${byTitle.filter((r) => r.kind === 'head').length}`);

        // ═══ [T5] 筛选后只剩部分成员 ═══
        console.log('\n── [T5] 筛选后只剩部分成员：当前显示 M 张 / 看全组 ──');
        await loadList(page, newestA, 4);
        await page.click('#siStatsRow .u-stat-card:has-text("待验收")');
        await page.waitForFunction(() => siActiveStat === 'acceptance', null, { timeout: 5000 });
        const f1 = await page.evaluate(readTbody);
        const f1g1 = f1.find((r) => r.kind === 'head' && r.gid === GID_STR.G1);
        must(f1[0] && f1[0].kind === 'head' && f1[0].gid === GID_STR.G1 && J(f1.slice(1, 3).map(tag)) === J(['a1', 'a1c']),
            `[T5] 「待验收」卡筛选后第一块是 G1：标题行 + 灰显补出的原单 a1 + a1c，实得 ${J(f1.slice(0, 4).map(tag))}`);
        must(f1[1] && f1[1].ctx === true && f1[2] && f1[2].ctx === false, '[T5] a1 是灰显补出的原单（si-row-context），a1c 是真命中行');
        must(f1g1 && f1g1.prog === '1/4 已完成' && f1g1.sum === '待处理 1 · 开发中 1 · 待验收 1 · 已上线 1',
            `[T5] ⭐ 筛选后标题行各数字仍按整组（1/4、四种状态各 1），实得 ${J(f1g1 && [f1g1.prog, f1g1.sum])}`);
        must(f1g1 && f1g1.count === '当前显示 1 张' && f1g1.link === '看全组',
            `[T5] ⭐ 当前显示的本组单据只有 a1c 一张（灰显补出的 a1 不计）：「当前显示 1 张」+「看全组」，实得 ${J(f1g1 && [f1g1.count, f1g1.link])}`);
        must(f1.filter((r) => r.kind === 'head').length === 1 && !f1.some((r) => ['b1', 'c1', 'd1', 'e1', 'r1', 'r2'].includes(r.label)),
            '[T5] 不补灰显成员：b1 c1 等没命中的成员不出现，没有命中的组不出现标题行');
        await shot(page, 'rel-group-partial-1440.png');
        must(f1g1 && f1g1.linkOnclick === `siRelGroupSeeAll(${LABEL.a1c})`, `[T5] 「看全组」的事件参数只有数字编号（打开 a1c #${LABEL.a1c}），实得 ${J(f1g1 && f1g1.linkOnclick)}`);
        // 监视 scrollIntoView：只记录对 #siRelGroupSection 的调用（不改变其行为）
        await page.evaluate(() => {
            window.__rgScrollCalls = 0;
            if (!window.__rgOrigScroll) {
                window.__rgOrigScroll = Element.prototype.scrollIntoView;
                Element.prototype.scrollIntoView = function (...a) { if (this.id === 'siRelGroupSection') window.__rgScrollCalls++; return window.__rgOrigScroll.apply(this, a); };
            }
        });
        await page.click(`#siTbody tr.si-rg-head[data-rg-id="${GID.G1}"] .si-rg-link`);
        await page.waitForFunction((id) => siOpenId === id && document.getElementById('siDrawer').classList.contains('open')
            && !document.getElementById('siDBody').textContent.includes('加载中'), LABEL.a1c, { timeout: 10000 });
        await page.waitForFunction(() => window.__rgScrollCalls >= 1, null, { timeout: 5000 });
        const seeAllReal = await page.evaluate(() => {
            const sec = document.getElementById('siRelGroupSection');
            const r = sec ? sec.getBoundingClientRect() : null;
            return { has: !!sec, calls: window.__rgScrollCalls, top: r ? Math.round(r.top) : null, bottom: r ? Math.round(r.bottom) : null, vh: window.innerHeight,
                name: sec && sec.querySelector('.si-rg-name') ? sec.querySelector('.si-rg-name').textContent : null };
        });
        must(seeAllReal.has && seeAllReal.calls === 1 && seeAllReal.top >= 0 && seeAllReal.bottom <= seeAllReal.vh && seeAllReal.name === NAMES.G1,
            `[T5] ⭐ 点「看全组」打开的是本组当前显示的第一张真实单据 a1c 的详情，真实的「关联单据」区块（${NAMES.G1}）已在页面里、被定位（scrollIntoView 恰 1 次）且完全在可视区域内，实得 ${J(seeAllReal)}`);
        await page.evaluate(() => siCloseDrawer());
        // 区块存在时滚动到它：用替身 siOpenDrawer 渲染一个很高的抽屉体，里面放 #siRelGroupSection
        const scrolled = await page.evaluate(async (id) => {
            const orig = window.siOpenDrawer;
            window.siOpenDrawer = async function (x) {
                siOpenId = x;
                document.getElementById('siDrawer').classList.add('open');
                document.getElementById('siDBody').innerHTML = '<div style="height:2600px">占位</div><div id="siRelGroupSection" style="height:60px">区块</div><div style="height:900px"></div>';
            };
            try {
                await siRelGroupSeeAll(id);
                const body = document.getElementById('siDBody');
                const sec = document.getElementById('siRelGroupSection');
                const scroller = [body, body.parentElement, document.getElementById('siDrawer'), document.scrollingElement].find((e) => e && e.scrollTop > 0) || null;
                const r = sec.getBoundingClientRect();
                return { scrolled: !!scroller, top: Math.round(r.top), vh: window.innerHeight };
            } finally { window.siOpenDrawer = orig; siCloseDrawer(); }
        }, LABEL.a1c);
        must(scrolled.scrolled && scrolled.top >= 0 && scrolled.top < scrolled.vh, `[T5] 区块存在时「看全组」把它滚进可见区域（替身抽屉），实得 ${J(scrolled)}`);
        // 第二个部分命中：「进行中」卡 → G1 只剩 c1 a1（M=2），第一张是 c1
        await page.click('#siStatsRow .u-stat-card:has-text("进行中")');
        await page.waitForFunction(() => siActiveStat === 'active', null, { timeout: 5000 });
        const f2 = await page.evaluate(readTbody);
        const f2g1 = f2.find((r) => r.kind === 'head' && r.gid === GID_STR.G1);
        const f2i = f2.findIndex((r) => r.kind === 'head' && r.gid === GID_STR.G1);
        must(f2g1 && f2g1.count === '当前显示 2 张' && f2g1.linkOnclick === `siRelGroupSeeAll(${LABEL.c1})`, `[T5] 「进行中」卡：G1 当前显示 c1、a1 共 2 张，看全组指向本组当前显示的第一张 c1，实得 ${J(f2g1 && [f2g1.count, f2g1.linkOnclick])}`);
        must(J(f2.slice(f2i + 1, f2i + 3).map(tag)) === J(['c1', 'a1']), `[T5] G1 下方恰为 c1、a1，实得 ${J(f2.slice(f2i + 1, f2i + 4).map(tag))}`);
        const f2g4 = f2.find((r) => r.kind === 'head' && r.gid === GID_STR.G4);
        must(f2g4 && f2g4.count === null && f2g4.link === null, '[T5] G4 的两张都在「进行中」里：不出现「当前显示」与「看全组」');

        // ═══ [T6] 组名搜索 ═══
        console.log('\n── [T6] 组名搜索 ──');
        await loadList(page, newestA, 4);
        await setSearch(page, NAMES.G1);
        const s1 = await page.evaluate(readTbody);
        must(J(s1.slice(0, 5).map(tag)) === J(['H:' + GID.G1, 'c1', 'b1', 'a1', 'a1c']) && s1.length === 5,
            `[T6] ⭐ 搜组名「${NAMES.G1}」：只剩 G1 的标题行 + 4 个已加载成员（成员标题里并不含组名），实得 ${J(s1.map(tag))}`);
        must(s1[0].nameHit === true, '[T6] 高亮加在标题行的组名上（.si-rg-name-hit）');
        must(s1.filter((r) => r.kind === 'row').every((r) => r.hit === false), '[T6] 成员行不加高亮（单据行仍只按单据搜索规则：标题 / 系统 / 编号 / 建单人都没命中）');
        // 类型卡与状态卡「全部」的数字必须与列表同源（修订批 1：搜组名时类型卡曾全是 0）
        const cs1 = await page.evaluate(readCardNums);
        must(cs1.stats['全部'] === 4 && cs1.types['BUG'] === 4 && cs1.types['新功能'] === 0 && cs1.types['优化'] === 0 && cs1.types['配置变更'] === 0,
            `[T6] ⭐ 搜 G1 组名：状态卡「全部」4、类型卡 BUG 4 / 新功能 0 / 优化 0 / 配置变更 0（4 张成员都是 BUG，标题都不含组名），实得 ${J(cs1)}`);
        await page.click('#siTypeCardsRow .u-stat-card:has(.u-stat-label:text-is("BUG"))');
        await page.waitForFunction(() => siActiveType === 'bug', null, { timeout: 5000 });
        const cs1b = await page.evaluate(readCardNums);
        const cs1rows = (await page.evaluate(readTbody)).filter((r) => r.kind === 'row').length;
        must(cs1rows === 4 && cs1b.types['BUG'] === 4, `[T6] ⭐ 点 BUG 类型卡后表体 4 个单据行、BUG 卡仍是 4（卡上数字 = 切过去的行数），实得 行=${cs1rows} 卡=${cs1b.types['BUG']}`);
        await page.click('#siTypeCardsRow .u-stat-card:has(.u-stat-label:text-is("BUG"))');
        await page.waitForFunction(() => siActiveType === 'all', null, { timeout: 5000 });
        await setSearch(page, `rgl-a1-${RUN_TAG}`);
        const s2 = await page.evaluate(readTbody);
        must(J(s2.map(tag)) === J(['H:' + GID.G1, 'a1', 'a1c']), `[T6] 搜 a1 的标题：整族带出（a1 + a1c），G1 标题行在块首，实得 ${J(s2.map(tag))}`);
        must(s2[0].nameHit === false, '[T6] ⭐ 单据标题命中时组名不高亮（标题行高亮只认组名命中）');
        must(s2[1].hit === true && s2[2].hit === false, `[T6] 单据行高亮仍按原规则：命中的 a1 高亮、广播带出的 a1c 不高亮，实得 ${J([s2[1].hit, s2[2].hit])}`);
        must(s2[0].count === '当前显示 2 张', `[T6] 搜索后 G1 当前显示 a1 a1c 共 2 张，实得 ${J(s2[0].count)}`);
        await setSearch(page, '');

        // ═══ [T6b] 含两种类型的小组：搜组名 × 类型卡 / 状态卡 / 含已作废（用完即解散并删夹具，不影响后面的基线对比）═══
        console.log('\n── [T6b] 搜组名 × 类型卡 / 状态卡 / 含已作废 ──');
        await mkIssue('m1', '待处理', 'BMS', { type: 'bug' });
        await mkIssue('m2', '待验证', 'BMS', { type: 'bug' });
        await mkIssue('m3', '开发中', 'HRD', { type: 'feature' });   // 「开发中」在新功能类型的状态集里，也属「进行中」卡
        await mkIssue('m4', '待处理', 'BMS', { type: 'bug' });
        const G5_NAME = `RGL丁组-${T5}`;
        const G5 = await mkGroup(G5_NAME, ['m1', 'm2', 'm3', 'm4']);
        await run(`UPDATE sys_issues SET status = '已作废' WHERE id = ?`, [LABEL.m4]);
        await loadList(page, LABEL.m3, 5);
        await setSearch(page, G5_NAME);
        const t6rows = (await page.evaluate(readTbody)).filter((r) => r.kind === 'row').map(tag).sort();
        must(J(t6rows) === J(['m1', 'm2', 'm3']), `[T6b] 前置：搜 G5 组名，列表只剩 m1 m2 m3（m4 已作废、默认不返回），实得 ${J(t6rows)}`);
        const cs5 = await page.evaluate(readCardNums);
        must(cs5.stats['全部'] === 3 && cs5.types['BUG'] === 2 && cs5.types['新功能'] === 1 && cs5.types['优化'] === 0 && cs5.types['配置变更'] === 0,
            `[T6b] ⭐ 搜组名：状态卡「全部」3、类型卡 BUG 2 / 新功能 1 / 优化 0 / 配置变更 0（标题都不含组名），实得 ${J(cs5)}`);
        for (const [label, key, want, wantRows] of [['BUG', 'bug', 2, ['m1', 'm2']], ['新功能', 'feature', 1, ['m3']]]) {
            await page.click(`#siTypeCardsRow .u-stat-card:has(.u-stat-label:text-is("${label}"))`);
            await page.waitForFunction((k) => siActiveType === k, key, { timeout: 5000 });
            const rowsNow = (await page.evaluate(readTbody)).filter((r) => r.kind === 'row').map(tag).sort();
            const cardNow = (await page.evaluate(readCardNums)).types[label];
            must(J(rowsNow) === J(wantRows) && cardNow === want, `[T6b] ⭐ 点「${label}」类型卡：卡上 ${want}，切过去后表体单据行恰为 ${J(wantRows)}（卡上数字 = 行数），实得 卡=${cardNow} 行=${J(rowsNow)}`);
            await page.click(`#siTypeCardsRow .u-stat-card:has(.u-stat-label:text-is("${label}"))`);
            await page.waitForFunction(() => siActiveType === 'all', null, { timeout: 5000 });
        }
        // 搜组名 + 状态卡：「进行中」含待处理，「待验收」含待验证
        await page.click('#siStatsRow .u-stat-card:has(.u-stat-label:text-is("进行中"))');
        await page.waitForFunction(() => siActiveStat === 'active', null, { timeout: 5000 });
        const st1 = await page.evaluate(readTbody);
        const st1h = st1.find((r) => r.kind === 'head' && r.gid === String(G5));
        must(!!st1h && J(st1.filter((r) => r.kind === 'row').map(tag).sort()) === J(['m1', 'm3']),
            `[T6b] ⭐ 搜组名 + 点「进行中」状态卡：标题行还在，列表只剩本组里待处理的 m1 m3，实得 ${J(st1.map(tag))}`);
        must(st1h && st1h.count === '当前显示 2 张' && st1h.link === '看全组', `[T6b] ⭐ 搜组名 + 「进行中」：标题行「当前显示 2 张」+「看全组」（整组 3 张），实得 ${J(st1h && [st1h.count, st1h.link])}`);
        await page.click('#siStatsRow .u-stat-card:has(.u-stat-label:text-is("待验收"))');
        await page.waitForFunction(() => siActiveStat === 'acceptance', null, { timeout: 5000 });
        const st2 = await page.evaluate(readTbody);
        const st2h = st2.find((r) => r.kind === 'head' && r.gid === String(G5));
        must(!!st2h && J(st2.filter((r) => r.kind === 'row').map(tag)) === J(['m2']) && st2h.count === '当前显示 1 张',
            `[T6b] ⭐ 搜组名 + 点「待验收」状态卡：标题行还在，只剩 m2，「当前显示 1 张」，实得 ${J(st2.map(tag))} ${J(st2h && st2h.count)}`);
        await page.click('#siStatsRow .u-stat-card:has(.u-stat-label:text-is("全部"))');   // 状态卡不 toggle，点「全部」回到不限状态
        await page.waitForFunction(() => siActiveStat === '', null, { timeout: 5000 });
        // 含已作废：m4（BUG、已作废）出现在列表里，但标题行「当前显示 M 张」不把它算进去
        await page.check('#siFVoided');
        await page.waitForFunction((id) => siList.some((x) => Number(x.id) === id), LABEL.m4, { timeout: 10000 });
        const v1 = await page.evaluate(readTbody);
        must(J(v1.filter((r) => r.kind === 'row').map(tag).sort()) === J(['m1', 'm2', 'm3', 'm4']), `[T6b] 前置：勾「含已作废」后列表含作废的 m4，实得 ${J(v1.map(tag))}`);
        const v1h = v1.find((r) => r.kind === 'head' && r.gid === String(G5));
        must(v1h && v1h.count === null, `[T6b] 勾「含已作废」、四张全显示时：整组计入 3 张且显示 3 张，不出现「当前显示」，实得 ${J(v1h && v1h.count)}`);
        await page.click('#siTypeCardsRow .u-stat-card:has(.u-stat-label:text-is("BUG"))');
        await page.waitForFunction(() => siActiveType === 'bug', null, { timeout: 5000 });
        const v2 = await page.evaluate(readTbody);
        const v2h = v2.find((r) => r.kind === 'head' && r.gid === String(G5));
        must(J(v2.filter((r) => r.kind === 'row').map(tag).sort()) === J(['m1', 'm2', 'm4']) && v2h && v2h.count === '当前显示 2 张',
            `[T6b] ⭐ 勾「含已作废」+ BUG 类型：列表 m1 m2 m4（m4 作废单在列），标题行「当前显示 2 张」不把作废单算进去（整组 3 张），实得 ${J(v2.map(tag))} ${J(v2h && v2h.count)}`);
        // 收场：取消勾选，解散小组、删夹具，回到原来的数据面
        await page.uncheck('#siFVoided');
        await setSearch(page, '');
        const dis5 = await api('DELETE', `/sys-rel-groups/${G5}`);
        must(dis5.status === 200, `[T6b] 解散 G5（HTTP ${dis5.status}）`);
        for (const l of ['m1', 'm2', 'm3', 'm4']) await run('DELETE FROM sys_issues WHERE id = ?', [LABEL[l]]);

        // ═══ [T7] 含 < " & 的组名 ═══
        console.log('\n── [T7] 特殊字符组名显示为字面文本 ──');
        await page.evaluate(() => { window.__rgx = 0; });
        await loadList(page, newestA, 4);
        const r7 = await page.evaluate(readTbody);
        const g4h = r7.find((r) => r.kind === 'head' && r.gid === GID_STR.G4);
        const g2h = r7.find((r) => r.kind === 'head' && r.gid === GID_STR.G2);
        must(g4h && g4h.name === NAMES.G4, `[T7] ⭐ 标题行组名 textContent 逐字等于 ${NAMES.G4}，实得 ${J(g4h && g4h.name)}`);
        const noInject = await page.evaluate((gid) => {
            const tr = document.querySelector(`#siTbody tr.si-rg-head[data-rg-id="${gid}"]`);
            return { b: tr.querySelectorAll('b').length, img: tr.querySelectorAll('img').length, nameKids: tr.querySelector('.si-rg-name').children.length };
        }, GID.G4);
        must(noInject.b === 0 && noInject.img === 0 && noInject.nameKids === 0, `[T7] 组名里的 <b> <img> 没有变成元素，实得 ${J(noInject)}`);
        must(g4h && g2h && g4h.elCount === g2h.elCount && J(g4h.attrs) === J(g2h.attrs) && J(g4h.tdAttrs) === J(g2h.tdAttrs),
            `[T7] ⭐ 特殊字符组名的标题行与普通组名的标题行结构相同：元素数 ${g4h && g4h.elCount}=${g2h && g2h.elCount}、tr 属性 ${J(g4h && g4h.attrs)}、td 属性 ${J(g4h && g4h.tdAttrs)}（没有因组名多出元素或属性）`);
        must(g4h && J(g4h.attrs) === J(['class', 'data-rg-id']), `[T7] 标题行 tr 只有 class 与 data-rg-id 两个属性，实得 ${J(g4h && g4h.attrs)}`);
        await page.waitForTimeout(300);   // <img onerror> 若被当成元素会在这段时间里触发 error 事件
        const fired = await page.evaluate(() => document.querySelectorAll('img[src="x"]').length);
        must(fired === 0, `[T7] 页面里没有 src=x 的 img 元素，实得 ${fired}`);
        const apiBack = await api('GET', `/sys-issues/${LABEL.h1}`);
        must(apiBack.status === 200, `[T7] 前置：能读到 h1 详情（${apiBack.status}）`);
        const dbName = await get('SELECT name FROM sys_issue_rel_groups WHERE id = ?', [GID.G4]);
        must(dbName && dbName.name === NAMES.G4, `[T7] 组名原样落库，实得 ${J(dbName)}`);

        // ═══ [T8] 导出取行 ═══
        console.log('\n── [T8] 导出取行不含标题行 ──');
        await setSearch(page, 'rgl-');
        const exp = await page.evaluate(() => {
            const rows = siGetViewRows();
            const blocks = siRelGroupMergeBlocks(siClusterFamilyBlocks(siVisibleList(), siList, sysIterationSorter.getState().sortBy, sysIterationSorter.getState().sortDir));
            return {
                n: rows.length, ids: rows.map((r) => r && r.id), allObjects: rows.every((r) => r && typeof r === 'object' && r.id != null),
                headsInBlocks: blocks.reduce((a, b) => a + b.filter((r) => r.role === 'relGroupHead').length, 0),
                cols: SI_EXPORT_COLUMNS.length,
                labels: SI_EXPORT_COLUMNS.map((c) => c.label),
                origUntouched: siList.every((i) => !('rel_group_name' in i)),
            };
        });
        const expectedExportLabels = ['S2', 'S1', 'i1', 'h1', 'c1', 'b1', 'a1', 'a1c', 'mid2', 'e1', 'd1', 'mid1', 'r2', 'r1', 'f0', 'f0c']
            .concat(Array.from({ length: 24 }, (_, k) => `X${pad2(24 - k)}`));
        must(exp.headsInBlocks === 4, `[T8] 前置：聚类结果里确有 4 行标题行（导出取行必须跳过它们），实得 ${exp.headsInBlocks}`);
        must(exp.n === 40 && exp.allObjects, `[T8] ⭐ 导出取行 40 行（我造的单据总数）、每行都是单据对象（没有标题行混入），实得 ${exp.n}`);
        must(J(exp.ids) === J(expectedExportLabels.map((l) => LABEL[l])), `[T8] 导出行序与页面一致（含按组合并后的顺序），实得 ${J(exp.ids)}`);
        must(exp.cols === 19, `[T8] ⭐ 导出列 19 列（原 18 + 「关联组」），实得 ${exp.cols}`);
        must(exp.labels[exp.labels.indexOf('模块')] === '模块' && exp.labels[exp.labels.indexOf('模块') + 1] === '关联组' && exp.labels.length === 19,
            `[T8] ⭐ 表头里「模块」之后紧跟「关联组」，实得 ${J(exp.labels)}`);
        must(exp.origUntouched === true, '[T8] 取行用浅拷贝挂组名，siList 里的行对象没有被加字段');
        // 真实点导出按钮、接下载文件、用 xlsx 读回（走页面实际的导出路径，不复刻取值函数）
        const expDir = fs.mkdtempSync(path.join(os.tmpdir(), 'rgl-export-'));
        let expFile = null;
        try {
            const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 15000 }), page.click('#btnExportSi')]);
            expFile = path.join(expDir, 'export.xlsx');
            await dl.saveAs(expFile);
            const XLSX = require(path.join(__dirname, '..', 'node_modules', 'xlsx', 'dist', 'xlsx.mini.min.js'));   // 只在这一处用：放函数内，不在模块顶层（隔离静态守卫 R6）
            const wb = XLSX.read(fs.readFileSync(expFile), { type: 'buffer' });
            const sheet = XLSX.utils.sheet_to_json(wb.Sheets[wb.SheetNames[0]], { header: 1, defval: '' });
            const head = sheet[0], body = sheet.slice(1);
            const ci = head.indexOf('关联组'), ti = head.indexOf('标题');
            must(head.length === 19 && head[head.indexOf('模块') + 1] === '关联组', `[T8] ⭐ 真实下载的 xlsx：19 列，「关联组」紧跟「模块」，实得 ${J(head)}`);
            must(body.length === 40, `[T8] ⭐ 真实下载的 xlsx：40 个数据行（没有标题行混入），实得 ${body.length}`);
            const nameOfLabel = (l) => ({ c1: NAMES.G1, b1: NAMES.G1, a1: NAMES.G1, a1c: NAMES.G1, e1: NAMES.G2, d1: NAMES.G2, r2: NAMES.G3, r1: NAMES.G3, i1: NAMES.G4, h1: NAMES.G4 }[l] || '');
            const wantCells = expectedExportLabels.map((l) => [`RGL-${l}-${RUN_TAG}`, nameOfLabel(l)]);
            const gotCells = body.map((r) => [String(r[ti]), String(r[ci])]);
            must(J(gotCells) === J(wantCells), `[T8] ⭐ 导出「关联组」列逐行：组内行（含派生单 a1c）是组名、组外行为空串，行序与页面一致；${J(gotCells) === J(wantCells) ? '40 行逐行相同' : '实得 ' + J(gotCells.filter((c, k) => J(c) !== J(wantCells[k])).slice(0, 5))}`);
        } finally {
            try { if (expFile) fs.unlinkSync(expFile); } catch (_) { /* 已不在 */ }
            try { fs.rmdirSync(expDir); } catch (_) { /* 非空则留现场 */ }
        }
        await setSearch(page, '');

        // ═══ [T9] 窄宽度不横向溢出 ═══
        console.log('\n── [T9] 1280 / 1024 宽度 ──');
        const w1280 = await widthsAt(page, 1280);
        const w1024 = await widthsAt(page, 1024);
        must(w1280.wrapSw <= blW1280.wrapSw && w1280.docSw <= blW1280.docSw, `[T9] ⭐ 1280 宽：有组时表格容器 scrollWidth ${w1280.wrapSw} ≤ 建组之前 ${blW1280.wrapSw}，页面 ${w1280.docSw} ≤ ${blW1280.docSw}`);
        must(w1024.wrapSw <= blW1024.wrapSw && w1024.docSw <= blW1024.docSw, `[T9] ⭐ 1024 宽：有组时表格容器 scrollWidth ${w1024.wrapSw} ≤ 建组之前 ${blW1024.wrapSw}，页面 ${w1024.docSw} ≤ ${blW1024.docSw}`);
        await shot(page, 'rel-group-list-1024.png');
        await setViewport(page, 1440, 900);

        // ═══ [U] 页面纯函数 ═══
        console.log('\n── [U] 页面纯函数 ──');
        const unit = await page.evaluate(() => {
            const mk = (n) => Array.from({ length: n }, (_, k) => ({ role: 'standalone', item: { id: k + 1 } }));
            const head = { role: 'relGroupHead', group: {}, shown: 0, openId: null };
            const big = [head].concat(mk(30));
            const pagesA = siPackFamilyPages([big], 25);
            const pagesB = siPackFamilyPages([mk(20), [head].concat(mk(4)), [head].concat(mk(1))], 25);
            const pagesC = siPackFamilyPages([mk(24), [head].concat(mk(1))], 25);
            const htmlRatio = siRelGroupHeadRowHtml({ role: 'relGroupHead', group: { id: 9, name: 'n', member_count: 12, total: 12, done: 3, status_counts: { '已上线': 3 }, systems: [] }, shown: 12, openId: 5 });
            const htmlTen = siRelGroupHeadRowHtml({ role: 'relGroupHead', group: { id: 9, name: 'n', member_count: 10, total: 10, done: 3, status_counts: {}, systems: [] }, shown: 10, openId: 5 });
            const htmlOrder = siRelGroupHeadRowHtml({ role: 'relGroupHead', group: { id: 9, name: 'n', member_count: 4, total: 4, done: 1, status_counts: { '未知甲': 1, '已上线': 1, '未知乙': 1, '待受理': 1 }, systems: [] }, shown: 4, openId: 5 });
            const probe = (h) => { const t = document.createElement('tbody'); t.innerHTML = h; return t; };
            const ratio = probe(htmlRatio), ten = probe(htmlTen), ord = probe(htmlOrder);
            return {
                aPages: pagesA.map((p) => p.length), bPages: pagesB.map((p) => p.length), cPages: pagesC.map((p) => p.length),
                ratioCls: !!ratio.querySelector('.si-rg-bar-ratio'), ratioW: ratio.querySelector('.si-rg-bar-ratio i') && ratio.querySelector('.si-rg-bar-ratio i').style.width,
                tenSegs: ten.querySelectorAll('.si-rg-bar i').length, tenRatio: !!ten.querySelector('.si-rg-bar-ratio'),
                orderText: ord.querySelector('.si-rg-sum').textContent,
                emptyBlocks: siClusterFamilyBlocks([], [], null, null).length, emptyPack: siPackFamilyPages([], 25).map((p) => p.length),
            };
        });
        must(J(unit.aPages) === J([31]), `[U] 单个超大组（标题行 + 30 行）独占一页不拆，实得 ${J(unit.aPages)}`);
        must(J(unit.bPages) === J([27]), `[U] 装箱累计不计标题行：20 行 + 组（4 行）= 24，再来一组（1 行）= 25 恰满一页 → 单页 25 单据行 + 2 标题行 = 27 条目；实得 ${J(unit.bPages)}`);
        must(J(unit.cPages) === J([26]), `[U] 24 行 + 组（1 行 + 标题行）：单据行 25 恰满一页，实得 ${J(unit.cPages)}`);
        must(unit.ratioCls && unit.ratioW === '25%', `[U] 计入进度张数超过 10（12 张、3 张完成）改画定宽比例条，填充 25%，实得 ${J([unit.ratioCls, unit.ratioW])}`);
        must(unit.tenSegs === 10 && unit.tenRatio === false, `[U] 恰 10 张仍是分段条（10 段），实得 ${J([unit.tenSegs, unit.tenRatio])}`);
        must(unit.orderText === '待受理 1 · 已上线 1 · 未知甲 1 · 未知乙 1', `[U] ⭐ 状态序表里没有的状态排在最后、彼此保持后端给的先后（未知甲在未知乙前），实得 "${unit.orderText}"`);
        must(unit.emptyBlocks === 0 && J(unit.emptyPack) === J([0]), `[U] 聚类 / 装箱的空输入契约不变（[] 与 [[]]），实得 ${J([unit.emptyBlocks, unit.emptyPack])}`);

        // ═══ [N] 解散全部组后与基线逐字相同 ═══
        console.log('\n── [N] 解散全部组后回到基线 ──');
        for (const g of ['G1', 'G2', 'G3', 'G4']) {
            const r = await api('DELETE', `/sys-rel-groups/${GID[g]}`);
            must(r.status === 200 && r.data && r.data.dissolved === true, `[N] 解散 ${g}（HTTP ${r.status}）`);
        }
        await loadList(page, newestA, 0);
        await gotoPageNo(page, 1);
        const nRows = await page.evaluate(readTbody);
        const nPager = await page.evaluate(readPagerText);
        must(J(nRows) === J(blRows), `[N] ⭐ 同一份数据：解散全部组后第 1 页的行（含类名）与建组之前的基线逐字相同${J(nRows) === J(blRows) ? '' : '；实得 ' + J(nRows.map(tag))}`);
        must(nPager === blPager, `[N] ⭐ 页码条文本与基线相同："${nPager}" vs "${blPager}"`);
        must(nRows.every((r) => r.kind === 'row'), '[N] 没有任何标题行');
        const nW1280 = await widthsAt(page, 1280);
        const nW1024 = await widthsAt(page, 1024);
        must(J(nW1280) === J(blW1280) && J(nW1024) === J(blW1024), `[N] 1280 / 1024 宽度度量与基线相同，实得 ${J([nW1280, nW1024])} vs ${J([blW1280, blW1024])}`);
        await setViewport(page, 1440, 900);

        // ═══ [T3] 整组不拆页且标题行不计入条数（阶段 B）═══
        console.log('\n── [T3] 跨页：整组不拆页、标题行不计入条数 ──');
        for (let n = 1; n <= 18; n++) await mkRoot(`Y${pad2(n)}`, '待受理', 'BMS');
        GID.G1 = await mkGroup(NAMES.G1, ['a1', 'b1', 'c1']);
        GID.G2 = await mkGroup(NAMES.G2, ['d1', 'e1']);
        GID.G3 = await mkGroup(NAMES.G3, ['r1', 'r2']);
        GID.G4 = await mkGroup(NAMES.G4, ['h1', 'i1']);
        await loadList(page, LABEL.Y18, 0);
        const p1 = await gotoPageNo(page, 1);
        const pg1 = await page.evaluate(readTbody);
        const liveB = await totalLive();
        const ys = Array.from({ length: 18 }, (_, k) => `Y${pad2(18 - k)}`);
        const page1Expected = ys.concat(['S2', 'S1', 'H:' + GID.G4, 'i1', 'h1']);
        must(J(pg1.map(tag)) === J(page1Expected), `[T3] ⭐ 第 1 页：Y18..Y01、S2、S1、G4（标题行 + 2 行）共 22 个单据行——G1（标题行 + 4 行）放不下，整组顺延到第 2 页，实得 ${J(pg1.map(tag))}`);
        must(pg1.filter((r) => r.kind === 'row').length === 22, `[T3] 第 1 页单据行 22（< 25，因为整组不拆），实得 ${pg1.filter((r) => r.kind === 'row').length}`);
        must(p1.total === liveB, `[T3] ⭐ 页码条「共 N 条」不含标题行：N 等于库里非作废单张数 ${liveB}（若把 4 行标题行算进去会是 ${liveB + 4}），实得 ${p1.total}`);
        await gotoPageNo(page, 2);
        const pg2 = await page.evaluate(readTbody);
        const page2Expected = ['H:' + GID.G1, 'c1', 'b1', 'a1', 'a1c', 'mid2', 'H:' + GID.G2, 'e1', 'd1', 'mid1', 'H:' + GID.G3, 'r2', 'r1', 'f0', 'f0c']
            .concat(Array.from({ length: 13 }, (_, k) => `X${pad2(24 - k)}`));
        must(J(pg2.map(tag)) === J(page2Expected), `[T3] ⭐ 第 2 页：G1 整组（标题行 + c1 b1 a1 a1c）在页首，其后 mid2、G2、mid1、G3、f0 族、X24..X12，实得 ${J(pg2.map(tag))}`);
        must(pg2.filter((r) => r.kind === 'row').length === 25 && pg2.filter((r) => r.kind === 'head').length === 3,
            `[T3] ⭐ 第 2 页单据行恰 25 + 3 行标题行（标题行不占每页 25 条的名额），实得 ${pg2.filter((r) => r.kind === 'row').length} + ${pg2.filter((r) => r.kind === 'head').length}`);
        await gotoPageNo(page, 3);
        const pg3 = await page.evaluate(readTbody);
        must(J(pg3.slice(0, 11).map(tag)) === J(Array.from({ length: 11 }, (_, k) => `X${pad2(11 - k)}`)), `[T3] 第 3 页起头是 X11..X01，实得 ${J(pg3.slice(0, 11).map(tag))}`);
        const everywhere = [...pg1, ...pg2].filter((r) => r.kind === 'head').map((r) => r.gid);
        must(new Set(everywhere).size === 4 && everywhere.length === 4, `[T3] 4 个组的标题行各出现一次（没有被翻页拆出两份），实得 ${J(everywhere)}`);

        // ═══════════════ C4：详情「关联单据」区块 / 弹层 / 流程 ═══════════════
        const clearToasts = () => page.evaluate(() => { const c = document.getElementById('toast-container'); if (c) c.innerHTML = ''; });
        const waitBlock = (fn, arg) => page.waitForFunction(fn, arg, { timeout: 10000 });
        const U_LIA = (await get(`SELECT id FROM users WHERE role = 'user' AND status = 'active' ORDER BY id LIMIT 1 OFFSET 0`)).id;
        const U_DEV = (await get(`SELECT id FROM users WHERE role = 'user' AND status = 'active' AND id <> ? ORDER BY id LIMIT 1`, [U_LIA])).id;
        console.log('\n── [D0] C4 夹具 ──');
        const NAME_GA = `RGL详情组-${T5}`, NAME_GL = `RGL对接人组-${T5}`;
        await mkIssue('ca1', '开发中', 'BMS');
        await mkChild('ca1d', 'ca1', 1, '待验证', 'BMS');
        await mkIssue('cb1', '已上线', 'HRD');
        await mkIssue('cc1', '待处理', '电子签');
        await mkIssue('w1', '开发中', 'BMS');
        await mkIssue('w2', '开发中', 'BMS');
        await mkIssue('w3', '开发中', 'HRD');
        await mkChild('w3d', 'w3', 1, '开发中', 'HRD');
        await mkIssue('j1', '开发中', 'BMS');
        await mkIssue('x1', '开发中', 'BMS');
        await mkIssue('gb1', '开发中', 'BMS');
        await mkChild('gb1d', 'gb1', 1, '待验证', 'BMS');
        await mkIssue('gb2', '开发中', 'BMS');
        await mkIssue('dc1', '开发中', 'BMS');
        await mkIssue('dc2', '开发中', 'BMS');
        await mkIssue('ad1', '开发中', 'BMS');
        await mkChild('ad1d', 'ad1', 1, '开发中', 'BMS');
        await mkIssue('nd1', '开发中', 'BMS');                   // D7c：不在任何组里的原单 + 它的派生单 / 另一张不带派生单的原单
        await mkChild('nd1d', 'nd1', 1, '开发中', 'BMS');
        await mkIssue('no1', '开发中', 'BMS');
        await mkIssue('v1', '开发中', 'BMS');
        await mkIssue('v2', '开发中', 'BMS');
        await mkIssue('l1', '开发中', 'BMS', { intake_liaison_id: U_LIA });
        await mkIssue('l2', '开发中', 'BMS', { intake_liaison_id: U_LIA });
        await mkIssue('lf', '开发中', 'BMS', { intake_liaison_id: U_LIA });
        await mkIssue('dv1', '开发中', 'BMS', { assigned_to: U_DEV });
        await mkIssue('dv2', '开发中', 'BMS', { assigned_to: U_DEV });
        await mkIssue('dvf', '开发中', 'BMS', { assigned_to: U_DEV });
        const GA = await mkGroup(NAME_GA, ['ca1', 'cb1', 'cc1']);
        const GB = await mkGroup(`RGL自动解散组-${T5}`, ['gb1', 'gb2']);
        const GC = await mkGroup(`RGL解散组-${T5}`, ['dc1', 'dc2']);
        const GV = await mkGroup(`RGL全作废组-${T5}`, ['v1', 'v2']);
        const GL = await mkGroup(NAME_GL, ['l1', 'l2']);
        const GD = await mkGroup(`RGL开发组-${T5}`, ['dv1', 'dv2']);
        await run(`UPDATE sys_issues SET status = '已作废' WHERE id IN (?, ?)`, [LABEL.v1, LABEL.v2]);   // 建组之后再作废（建组时作废单会被拒）
        const members = async (gid) => (await all('SELECT root_issue_id FROM sys_issue_rel_group_members WHERE group_id = ? ORDER BY root_issue_id', [gid])).map((r) => r.root_issue_id);
        const dissolvedAt = async (gid) => (await get('SELECT dissolved_at FROM sys_issue_rel_groups WHERE id = ?', [gid])).dissolved_at;
        const tkL = await testEnv.signToken(U_LIA), tkD = await testEnv.signToken(U_DEV);
        await loadList(page, LABEL.dvf, 0);

        // ── [D1] 区块内容与顺序 ──
        console.log('\n── [D1] 详情区块：内容 / 顺序 / 当前单 / 查看 ──');
        await openDetail(page, LABEL.ca1);
        const b1 = await page.evaluate(readRgBlock);
        const dno = (l) => `#${LABEL[l]}`;
        const memberExpect = [
            [dno('ca1'), `RGL-ca1-${RUN_TAG}`, 'BMS', '开发中', true, false],
            [`#${LABEL.ca1}_1`, `RGL-ca1d-${RUN_TAG}`, 'BMS', '待验收', false, true],
            [dno('cb1'), `RGL-cb1-${RUN_TAG}`, 'HRD', '已上线', false, true],
            [dno('cc1'), `RGL-cc1-${RUN_TAG}`, '电子签', '待处理', false, true],
        ];
        must(!!b1 && b1.name === NAME_GA && b1.prog === '1/4 已完成' && b1.sum === '待处理 1 · 开发中 1 · 待验收 1 · 已上线 1',
            `[D1] ⭐ 区块标题行：组名 ${NAME_GA}、进度「1/4 已完成」、各状态张数「待处理 1 · 开发中 1 · 待验收 1 · 已上线 1」（按列表状态序，待验证显示为待验收），实得 ${J(b1 && [b1.name, b1.prog, b1.sum])}`);
        must(!!b1 && J(b1.rows.map((r) => [r.no, r.title, r.sys, r.status, r.cur, r.go])) === J(memberExpect),
            `[D1] ⭐ 成员逐行（编号 / 标题 / 系统 / 状态，顺序：原单、其派生单、其余族根）、当前单 ca1 高亮且没有「查看」、其余带「查看」，实得 ${J(b1 && b1.rows.map((r) => [r.no, r.title, r.sys, r.status, r.cur, r.go]))}`);
        must(!!b1 && b1.rows.filter((r) => r.cur).length === 1 && b1.rows[0].curMark === true && b1.rows.slice(1).every((r) => r.curMark === false), '[D1] 只有当前单带「（当前单）」标记');
        must(!!b1 && b1.aboveChain === true, '[D1] 区块在「派生链」区块上面');
        must(!!b1 && b1.usesChainClass === false && b1.rows.every((r) => r.hasChainClass === false), '[D1] 区块与成员行没有复用 .si-chain / .si-chain-row 类名（另起类名）');
        must(!!b1 && b1.memInHead === 0 && b1.memAfterHead === true, `[D1] 成员行不在吸顶头里，成员区紧跟在吸顶头后面（2026-12-15 吸顶拆分），实得 ${J(b1 && { memInHead: b1.memInHead, memAfterHead: b1.memAfterHead })}`);
        must(!!b1 && b1.barSegs === 4, `[D1] 进度条 4 段，实得 ${b1 && b1.barSegs}`);
        await shotDrawer(page, 'rel-group-detail-block.png');
        // 点「查看」跳到同组另一张：区块仍在，当前单换成它
        await page.click(`#siRelGroupMembers .si-rg-mrow:has(b:text-is("${dno('cb1')}")) .si-rg-mgo`);
        await page.waitForFunction((x) => siDetail && siDetail.issue && Number(siDetail.issue.id) === x && !document.getElementById('siDBody').textContent.includes('加载中'), LABEL.cb1, { timeout: 10000 });
        const b1b = await page.evaluate(readRgBlock);
        must(!!b1b && b1b.name === NAME_GA && J(b1b.rows.map((r) => [r.no, r.cur, r.go])) === J([[dno('ca1'), false, true], [`#${LABEL.ca1}_1`, false, true], [dno('cb1'), true, false], [dno('cc1'), false, true]]),
            `[D1] ⭐ 点「查看」打开 cb1 的详情：区块仍在、组名不变、当前单换成 cb1（高亮且无「查看」），实得 ${J(b1b && b1b.rows.map((r) => [r.no, r.cur, r.go]))}`);
        // 打开派生单：按族根归组，区块与打开原单时相同，当前单是派生单
        await openDetail(page, LABEL.ca1d);
        const b1c = await page.evaluate(readRgBlock);
        must(!!b1c && b1c.name === NAME_GA && b1c.rows.length === 4 && J(b1c.rows.map((r) => r.cur)) === J([false, true, false, false]),
            `[D1] 打开组内派生单 ca1d：区块同样显示本组，当前单是 ca1d，实得 ${J(b1c && b1c.rows.map((r) => r.cur))}`);
        await resetUi(page);

        // ── [D2] 按钮随 rel_group_can 显隐 ──
        console.log('\n── [D2] 按钮随 rel_group_can 显隐 ──');
        await openDetail(page, LABEL.ca1);
        const d2a = await page.evaluate(readRgBlock);
        must(J(d2a.acts) === J(['add', 'leave', 'rename', 'dissolve']) && J(d2a.actLabels) === J(['加入单据', '把本单移出', '改组名', '解散本组']),
            `[D2] ⭐ 管理员在组内单上：四个按钮「加入单据」「把本单移出」「改组名」「解散本组」，实得 ${J(d2a.actLabels)}`);
        await resetUi(page);
        await openDetail(page, LABEL.j1);
        const d2b = await page.evaluate(readRgBlock);
        must(!!d2b && d2b.noneText === '关联单据：无' && J(d2b.acts) === J(['start-create', 'start-join']) && J(d2b.actLabels) === J(['新建关联组', '加入已有关联组']) && d2b.rows.length === 0,
            `[D2] ⭐ 管理员在不在组里的单上：一行「关联单据：无」+ 两个入口「新建关联组」「加入已有关联组」，实得 ${J(d2b && [d2b.noneText, d2b.actLabels])}`);
        await shotDrawer(page, 'rel-group-detail-none.png');
        await resetUi(page);
        // 有资格的绑定对接人
        const pgL = await newLoggedPage(browser, null, tkL);
        await pgL.goto(`${BASE_URL}/Sys_Iteration.html`);
        await pgL.waitForFunction(() => typeof siList !== 'undefined' && document.querySelector('#siTbody tr') !== null, null, { timeout: 20000 });
        await openDetail(pgL, LABEL.l1);
        const d2c = await pgL.evaluate(readRgBlock);
        must(!!d2c && d2c.name === NAME_GL && J(d2c.acts) === J(['add', 'leave', 'rename', 'dissolve']),
            `[D2] ⭐ 有资格的绑定对接人在自己名下的组内单上：四个按钮都有（组管理权 + 本单操作权），实得 ${J(d2c && [d2c.name, d2c.acts])}`);
        await pgL.evaluate(() => siCloseDrawer());
        await openDetail(pgL, LABEL.lf);
        const d2d = await pgL.evaluate(readRgBlock);
        must(!!d2d && d2d.noneText === '关联单据：无' && J(d2d.acts) === J(['start-create', 'start-join']), `[D2] 有资格的绑定对接人在自己名下的组外单上：「关联单据：无」+ 两个入口，实得 ${J(d2d && [d2d.noneText, d2d.acts])}`);
        await pgL.context().close();
        // 能看详情但不是对接人（被指派的开发）：组内单区块照显示成员、一个按钮都没有；组外单整块不存在
        const pgD = await newLoggedPage(browser, null, tkD);
        await pgD.goto(`${BASE_URL}/Sys_Iteration.html`);
        await pgD.waitForFunction(() => typeof siList !== 'undefined' && document.querySelector('#siTbody tr') !== null, null, { timeout: 20000 });
        await openDetail(pgD, LABEL.dv1);
        const d2e = await pgD.evaluate(readRgBlock);
        must(!!d2e && d2e.rows.length === 2 && d2e.acts.length === 0 && d2e.noneText === null && (await pgD.$('#siRelGroupSection .si-rg-acts')) === null,
            `[D2] ⭐ 能看详情但不是对接人的账号在组内单上：看得到两个成员，一个按钮都没有，实得 成员=${d2e && d2e.rows.length} 按钮=${J(d2e && d2e.acts)}`);
        await pgD.evaluate(() => siCloseDrawer());
        await openDetail(pgD, LABEL.dvf);
        must(await pgD.evaluate(() => document.getElementById('siRelGroupSection') === null), '[D2] ⭐ 同一账号在组外单上（start 为假）：整块不存在');
        // [2026-12-15 吸顶·672 号审查 M] 没有关联单据区块时操作栏照旧：白布开着、top=0、不贴底；前面有块时白布只盖空白。只测布局：在操作栏前插一块带边框的占位。
        const noHead = await pgD.evaluate(async () => {
            const body = document.getElementById('siDBody'), bar = document.getElementById('siDActions');
            if (!bar) return { error: 'missing' };
            const blk = document.createElement('div'); blk.className = 'si-chain'; blk.textContent = '前一块占位'; body.insertBefore(blk, bar);
            body.scrollTop = 0; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const cs = getComputedStyle(bar), bf = getComputedStyle(bar, '::before');
            const out = { prevIsBlk: bar.previousElementSibling === blk, before: bf.display, beforeH: bf.height, top: cs.top, bottom: cs.bottom,
                gap: Math.round(bar.getBoundingClientRect().top - blk.getBoundingClientRect().bottom), barEmpty: bar.children.length === 0 };
            blk.remove();
            return out;
        });
        must(!noHead.error && noHead.prevIsBlk && noHead.before !== 'none' && noHead.top === '0px' && noHead.bottom === 'auto' && noHead.gap >= parseFloat(noHead.beforeH),
            `[D2] ⭐ 无关联单据区块：操作栏白布照常开着、top=0、不贴底，白布（高 ${noHead.beforeH}）只盖与上一块之间的空白，实得 ${J(noHead)}`);
        await pgD.context().close();

        // ── [D3] 新建关联组 ──
        console.log('\n── [D3] 新建关联组 ──');
        await setSearch(page, `rgl-w1-${RUN_TAG}`);   // 列表筛到只剩 w1：候选必须不受它影响
        await openDetail(page, LABEL.w1);
        // [2026-12-15 吸顶] 「关联单据：无」也吸顶：未吸顶时操作栏遮布不盖住它的下边框，滚到底时它和操作栏都贴在顶部
        const st0 = await page.evaluate(readStick);
        must(!st0.error && st0.hasMem === false && st0.headPos === 'sticky' && st0.barKids > 0 && st0.gapBelowMem >= 18 && st0.barBefore === 'none',
            `[D3] ⭐ 关联单据：无——未吸顶时操作栏与它之间留白 ≥ 18px、操作栏遮布关闭（不盖下边框），实得 ${J(st0)}`);
        must(st0.scrolled && Math.abs(st0.headTop - st0.pad) <= 1 && st0.hitHead && st0.varH === st0.headH + 'px' && Math.abs(st0.barTop - st0.headBottom) <= 1,
            `[D3] ⭐ 关联单据：无——滚到底时它贴在抽屉正文顶部、操作栏紧贴其下，实得 ${J(st0)}`);
        await shotStick(page, 'rel-group-none');
        await page.click('#siRelGroupSection [data-rg-act="start-create"]');
        await waitModal(page, true);
        const cands = await page.evaluate(() => [...document.querySelectorAll('#siMBody .si-rg-cand')].map((c) => ({ id: Number(c.value), text: c.closest('label').textContent })));
        const candIds = cands.map((c) => c.id);
        must(candIds.includes(LABEL.w2) && candIds.includes(LABEL.w3) && candIds.includes(LABEL.w3d) && candIds.includes(LABEL.x1),
            `[D3] ⭐ 候选不受当前列表筛选影响：列表只剩 w1 时候选里仍有筛选外的 w2 w3 w3d x1，实得 ${J(candIds.length)} 项`);
        must(!candIds.some((i) => [LABEL.w1, LABEL.ca1, LABEL.ca1d, LABEL.cb1, LABEL.cc1, LABEL.l1, LABEL.v1].includes(i)),
            '[D3] 候选里没有：当前单 w1、已在组里的单（ca1 ca1d cb1 cc1 l1）、已作废的单（v1）');
        const w3dText = cands.find((c) => c.id === LABEL.w3d).text, w3Text = cands.find((c) => c.id === LABEL.w3).text;
        must(w3dText.includes(`将连同原单 #${LABEL.w3} 及其派生单一起加入`) && !w3Text.includes('将连同原单'),
            `[D3] ⭐ 选到派生单 w3d 旁提示「将连同原单 #${LABEL.w3} 及其派生单一起加入」，原单 w3 旁没有这句`);
        await shot(page, 'rel-group-modal-create.png');
        // 候选搜索（2026-12-15 观察反馈）：只筛显示、不动勾选；多个词全部命中才算；搜不到给空结果提示；清空后全部恢复
        const pickStat = () => page.evaluate(() => {
            const rows = [...document.querySelectorAll('#siRgPickList .si-rg-pick-row')];
            const cnt = document.getElementById('siRgPickCount');
            return {
                total: rows.length,
                vis: rows.filter((r) => getComputedStyle(r).display !== 'none').map((r) => Number(r.querySelector('input').value)),
                empty: getComputedStyle(document.getElementById('siRgPickEmpty')).display !== 'none',
                count: cnt ? cnt.textContent : null,
                checked: [...document.querySelectorAll('#siRgPickList input:checked')].map((c) => Number(c.value)),
            };
        });
        const ps0 = await pickStat();
        must(ps0.total === candIds.length && ps0.vis.length === ps0.total && !ps0.empty && ps0.count === '', `[D3] 搜索前：候选 ${candIds.length} 行全部显示、没有空结果提示、已勾选提示为空，实得 ${J([ps0.total, ps0.vis.length, ps0.empty, ps0.count])}`);
        await page.fill('#siRgPickSearch', `RGL-W2-${RUN_TAG}`);   // 大写：搜索不分大小写
        const ps1 = await pickStat();
        must(J(ps1.vis) === J([LABEL.w2]) && !ps1.empty, `[D3] ⭐ 搜索框输入 w2 的标题（大写）：候选只剩 w2 一行，实得 ${J(ps1.vis)}`);
        await page.check(`.si-rg-cand[value="${LABEL.w2}"]`);
        must((await pickStat()).count === '已勾选 1 项', `[D3] 勾选后下方提示「已勾选 1 项」，实得 ${J((await pickStat()).count)}`);
        await page.fill('#siRgPickSearch', `#${LABEL.w3} rgl-w3-`);   // 两个词：真实编号 + 标题片段，都命中才算
        const ps2 = await pickStat();
        must(J(ps2.vis) === J([LABEL.w3]) && J(ps2.checked) === J([LABEL.w2]) && ps2.count === '已勾选 1 项（其中 1 项不在当前搜索结果里）',
            `[D3] ⭐ 换搜索词（两个词都要命中）：只剩 w3 一行；之前勾的 w2 仍是勾选状态，提示写明「其中 1 项不在当前搜索结果里」，实得 ${J([ps2.vis, ps2.checked, ps2.count])}`);
        await page.fill('#siRgPickSearch', `查不到-${RUN_TAG}-zz`);
        const ps3 = await pickStat();
        must(ps3.vis.length === 0 && ps3.empty && J(ps3.checked) === J([LABEL.w2]), `[D3] ⭐ 搜不到：0 行显示、出现「没有匹配的结果」，勾选不丢，实得 ${J([ps3.vis.length, ps3.empty, ps3.checked])}`);
        await page.fill('#siRgPickSearch', '');
        const ps4 = await pickStat();
        must(ps4.vis.length === ps0.total && !ps4.empty && ps4.count === '已勾选 1 项', `[D3] 清空搜索：${ps0.total} 行全部恢复显示，实得 ${J([ps4.vis.length, ps4.empty, ps4.count])}`);
        await page.uncheck(`.si-rg-cand[value="${LABEL.w2}"]`);
        must((await pickStat()).count === '', '[D3] 取消勾选后已勾选提示清空');
        // 失败分支一：什么都没选就提交 → 提示并留在弹层
        await clearToasts();
        await page.click('#siMConfirm');
        await waitToast(page, '请至少再选择一个单据');
        must(await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open')), '[D3] ⭐ 未勾选就提交：提示「请至少再选择一个单据」且弹层仍开着');
        // 失败分支二：服务端拒绝（组名重复）→ 提示是服务端的原文，弹层还在
        const dupExpect = await api('POST', '/sys-rel-groups', { name: NAME_GA, issue_ids: [LABEL.w1, LABEL.w2] });
        must(dupExpect.status === 409 && dupExpect.data && dupExpect.data.code === 'REL_GROUP_NAME_TAKEN' && !!dupExpect.data.error, `[D3] 前置：服务端对重名组返回 409 REL_GROUP_NAME_TAKEN，实得 ${dupExpect.status} ${J(dupExpect.data)}`);
        await page.fill('#f_gname', NAME_GA);
        await page.check(`.si-rg-cand[value="${LABEL.w2}"]`);
        await clearToasts();
        await page.click('#siMConfirm');
        await waitToast(page, dupExpect.data.error);
        must(await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open')) && (await page.evaluate(() => document.querySelectorAll('.si-rg-cand:checked').length)) === 1,
            `[D3] ⭐ 服务端拒绝（组名重复）：提示是服务端原文「${dupExpect.data.error}」，弹层还在、勾选还在`);
        // 成功：选派生单 w3d + w2，新组名
        const NAME_NEW = `RGL新建组-${T5}`;
        await page.fill('#f_gname', NAME_NEW);
        await page.check(`.si-rg-cand[value="${LABEL.w3d}"]`);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock((n) => { const e = document.querySelector('#siRelGroupSection .si-rg-name'); return !!e && e.textContent === n; }, NAME_NEW);
        const d3 = await page.evaluate(readRgBlock);
        const gNew = await get('SELECT id FROM sys_issue_rel_groups WHERE name = ? AND dissolved_at IS NULL', [NAME_NEW]);
        must(!!gNew && J(await members(gNew.id)) === J([LABEL.w1, LABEL.w2, LABEL.w3].sort((a, b) => a - b)), `[D3] ⭐ 库里新组成员恰为 w1 w2 w3（选的派生单 w3d 换成族根 w3；当前单 w1 自动计入），实得 ${J(gNew && await members(gNew.id))}`);
        const mainOfNew = (await get('SELECT main_root_issue_id AS m FROM sys_issue_rel_groups WHERE id = ?', [gNew.id])).m;
        must(mainOfNew === LABEL.w1 && J(d3.rows.map((r) => r.main)) === J([true, false, false, false]), `[D3] ⭐ 主单：从 w1 的详情发起建组，库里主单记的是 w1，区块里只有 w1 那一行带「主单」标记，实得 库=${mainOfNew} 标记=${J(d3.rows.map((r) => r.main))}`);
        must(d3.name === NAME_NEW && d3.prog === '0/4 已完成' && d3.sum === '开发中 4' && J(d3.rows.map((r) => [r.no, r.cur])) === J([[dno('w1'), true], [dno('w2'), false], [dno('w3'), false], [`#${LABEL.w3}_1`, false]]),
            `[D3] ⭐ 成功后弹层关闭、区块刷新成新组：「0/4 已完成」「开发中 4」，成员 w1(当前) w2 w3 w3d，实得 ${J([d3.name, d3.prog, d3.sum, d3.rows.map((r) => r.no)])}`);
        await setSearch(page, NAME_NEW);
        const d3l = await page.evaluate(readTbody);
        const d3h = d3l.find((r) => r.kind === 'head');
        must(!!d3h && d3h.name === NAME_NEW && d3h.prog === '0/4 已完成' && J(d3l.filter((r) => r.kind === 'row').map(tag).sort()) === J(['w1', 'w2', 'w3', 'w3d']),
            `[D3] 列表已刷新：新组的标题行「${NAME_NEW}」「0/4 已完成」，成员 w1 w2 w3 w3d，实得 ${J(d3l.map(tag))}`);
        await setSearch(page, '');
        await resetUi(page);

        // ── [D4] 加入已有关联组 / 加入单据 ──
        console.log('\n── [D4] 加入已有关联组 / 加入单据 ──');
        await openDetail(page, LABEL.j1);
        await page.click('#siRelGroupSection [data-rg-act="start-join"]');
        await waitModal(page, true);
        // 选项行（2026-12-15 观察反馈）：单选框与组名同一行；组名下面是张数 / 涉及系统 / 进度，再下面列组内单据
        const radios = await page.evaluate(() => [...document.querySelectorAll('#siMBody .si-rg-pick')].map((r) => {
            const row = r.closest('label');
            const nameEl = row.querySelector('.si-rg-pick-name');
            const rb = r.getBoundingClientRect(), nb = nameEl.getBoundingClientRect();
            return { id: Number(r.value), text: nameEl.textContent, nameKids: nameEl.children.length, radioW: Math.round(rb.width), sameLine: rb.top < nb.bottom && rb.bottom > nb.top && rb.right <= nb.left,
                count: row.querySelector('.si-rg-pick-meta .si-rg-count').textContent, prog: row.querySelector('.si-rg-pick-meta .si-rg-prog').textContent, subs: [...row.querySelectorAll('.si-rg-pick-sub')].map((s) => s.textContent) };
        }));
        must(radios.some((r) => r.id === GA && r.text === NAME_GA) && radios.some((r) => r.id === gNew.id && r.text === NAME_NEW), `[D4] ⭐ 单选列表来自取数响应里的 rel_groups：含 ${NAME_GA} 与刚新建的 ${NAME_NEW}，实得 ${J(radios.map((r) => r.text))}`);
        must(radios.every((r) => r.sameLine && r.radioW < 30 && r.nameKids === 0), `[D4] ⭐ 每个选项的单选框都在组名左边同一行、没有被撑宽（宽度小于 30），组名元素里没有子元素，实得 ${J(radios.map((r) => [r.sameLine, r.radioW, r.nameKids]))}`);
        const rNew = radios.find((r) => r.id === gNew.id);
        must(rNew.count === '4 张' && rNew.prog === '0/4 已完成' && J(rNew.subs) === J([`${dno('w1')} RGL-w1-${RUN_TAG}`, `${dno('w2')} RGL-w2-${RUN_TAG}`, `${dno('w3')} RGL-w3-${RUN_TAG}`, '…另有 1 张']),
            `[D4] ⭐ 选项里写明组的张数与进度（与区块同一套数字「4 张」「0/4 已完成」），下面按编号升序列前 3 张、其余写「…另有 1 张」，实得 ${J([rNew.count, rNew.prog, rNew.subs])}`);
        const joinVis = () => page.evaluate(() => [...document.querySelectorAll('#siRgPickList .si-rg-pick-row')].filter((r) => getComputedStyle(r).display !== 'none').map((r) => Number(r.querySelector('input').value)));
        await page.fill('#siRgPickSearch', `rgl-w2-${RUN_TAG}`);
        must(J(await joinVis()) === J([gNew.id]), `[D4] ⭐ 按组内单据的标题搜：只剩含 w2 的新建组，实得 ${J(await joinVis())}`);
        await page.fill('#siRgPickSearch', NAME_GA);
        must(J(await joinVis()) === J([GA]), `[D4] 按组名搜：只剩 ${NAME_GA}，实得 ${J(await joinVis())}`);
        await page.fill('#siRgPickSearch', '');
        must((await joinVis()).length === radios.length, '[D4] 清空搜索：全部选项恢复显示');
        await clearToasts();
        await page.click('#siMConfirm');
        await waitToast(page, '请选择一个关联组');
        must(await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open')), '[D4] 未选组就提交：提示「请选择一个关联组」且弹层仍开着');
        await page.check(`.si-rg-pick[value="${GA}"]`);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock((n) => { const e = document.querySelector('#siRelGroupSection .si-rg-name'); return !!e && e.textContent === n; }, NAME_GA);
        const d4 = await page.evaluate(readRgBlock);
        must(J(d4.rows.map((r) => [r.no, r.cur])) === J([[dno('ca1'), false], [`#${LABEL.ca1}_1`, false], [dno('cb1'), false], [dno('cc1'), false], [dno('j1'), true]]) && d4.prog === '1/5 已完成',
            `[D4] ⭐ 加入已有关联组成功：区块变成 ${NAME_GA}，成员多出当前单 j1，进度「1/5 已完成」，实得 ${J([d4.rows.map((r) => r.no), d4.prog])}`);
        must(J(await members(GA)) === J([LABEL.ca1, LABEL.cb1, LABEL.cc1, LABEL.j1].sort((a, b) => a - b)), '[D4] 库里 GA 的成员恰为 ca1 cb1 cc1 j1');
        await resetUi(page);
        await openDetail(page, LABEL.ca1);
        await page.click('#siRelGroupSection [data-rg-act="add"]');
        await waitModal(page, true);
        const addC = await page.evaluate(() => [...document.querySelectorAll('#siMBody .si-rg-cand')].map((c) => Number(c.value)));
        must(addC.includes(LABEL.x1) && addC.includes(LABEL.dvf) && !addC.includes(LABEL.j1) && !addC.includes(LABEL.ca1d) && !addC.includes(LABEL.w1),
            '[D4] 加入单据的候选：有未入组的 x1、dvf；没有已在本组的 j1 ca1d、已在别的组的 w1');
        await clearToasts();
        await page.click('#siMConfirm');
        await waitToast(page, '请至少选择一个单据');
        must(await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open')), '[D4] ⭐ 加入单据：未勾选就提交，提示「请至少选择一个单据」且弹层仍开着');
        await page.check(`.si-rg-cand[value="${LABEL.x1}"]`);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock((n) => document.querySelectorAll('#siRelGroupMembers .si-rg-mrow').length === n, 6);
        const d4b = await page.evaluate(readRgBlock);
        must(d4b.rows.length === 6 && d4b.rows.some((r) => r.no === dno('x1')) && d4b.prog === '1/6 已完成', `[D4] ⭐ 加入单据成功：成员 6 行含 x1，进度「1/6 已完成」，实得 ${J([d4b.rows.length, d4b.prog])}`);
        await resetUi(page);
        // 勾一张「带派生单的原单」加入：成员按族算（原单 + 派生单一起进组），成功提示里不写张数
        await openDetail(page, LABEL.dc1);
        await page.click('#siRelGroupSection [data-rg-act="add"]');
        await waitModal(page, true);
        await page.check(`.si-rg-cand[value="${LABEL.ad1}"]`);
        await clearToasts();
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitToast(page, '已加入');
        const addToasts = await page.evaluate(() => [...document.querySelectorAll('#toast-container > *')].map((e) => e.textContent.trim()).filter((t) => t.includes('已加入')));
        must(J(addToasts) === J(['已加入关联组']), `[D4] ⭐ 勾一张带派生单的原单 ad1 加入：成功提示文本恰为「已加入关联组」，不出现数字（勾 1 行实际进了 ad1 + 派生单 2 张），实得 ${J(addToasts)}`);
        must(J(await members(GC)) === J([LABEL.dc1, LABEL.dc2, LABEL.ad1].sort((a, b) => a - b)),
            '[D4] 库里 GC 的成员（按族根）恰为 dc1 dc2 ad1');
        // 派生单随原单一起归组：读刷新后的详情区块（成员按夹具写死 4 行：dc1 dc2 ad1 ad1_1），再核接口层 ad1d 的 rel_group_id
        await waitBlock((n) => [...document.querySelectorAll('#siRelGroupMembers .si-rg-mrow b')].some((b) => b.textContent === n), dno('ad1'));
        const d4c = await page.evaluate(readRgBlock);
        const d4cNos = d4c ? d4c.rows.map((r) => r.no) : [];
        must(!!d4c && d4cNos.length === 4 && d4cNos.includes(dno('ad1')) && d4cNos.includes(`#${LABEL.ad1}_1`),
            `[D4] ⭐ 勾原单 ad1 加入后详情区块的成员恰 4 行，且 ad1 与它的派生单 ad1d 都在其中（派生单随原单一起归组），实得 ${J(d4cNos)}`);
        const d4List = await api('GET', '/sys-issues');
        const d4Row = d4List.data && Array.isArray(d4List.data.items) ? d4List.data.items.find((i) => Number(i.id) === LABEL.ad1d) : null;
        must(d4List.status === 200 && !!d4Row && d4Row.rel_group_id === GC, `[D4] ⭐ 接口层：列表响应里 ad1d 那一行的 rel_group_id 等于 GC（${GC}），实得 ${J(d4Row && d4Row.rel_group_id)}`);
        await resetUi(page);

        // ── [D5] 改组名（含特殊字符字面显示）──
        console.log('\n── [D5] 改组名 ──');
        await openDetail(page, LABEL.ca1);
        await page.click('#siRelGroupSection [data-rg-act="rename"]');
        await waitModal(page, true);
        must((await page.inputValue('#f_gname')) === NAME_GA && (await page.evaluate(() => document.getElementById('f_gname').getAttribute('value'))) === null,
            '[D5] ⭐ 改名输入框初值是现组名（取 value 属性值，页面用脚本赋 DOM 属性，没有拼进 HTML 的 value=）');
        const nameDup = await api('PATCH', `/sys-rel-groups/${GA}`, { name: NAME_GL });
        must(nameDup.status === 409 && nameDup.data && nameDup.data.code === 'REL_GROUP_NAME_TAKEN', `[D5] 前置：服务端对重名改名返回 409，实得 ${nameDup.status}`);
        await page.fill('#f_gname', NAME_GL);
        await clearToasts();
        await page.click('#siMConfirm');
        await waitToast(page, nameDup.data.error);
        must(await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open')), `[D5] ⭐ 改名被服务端拒绝：提示是服务端原文「${nameDup.data.error}」，弹层还在`);
        const SPECIAL = '<i>"&</i><img src=x onerror=1>';
        await page.fill('#f_gname', SPECIAL);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock((n) => { const e = document.querySelector('#siRelGroupSection .si-rg-name'); return !!e && e.textContent === n; }, SPECIAL);
        const d5 = await page.evaluate(readRgBlock);
        must(d5.name === SPECIAL && d5.nameKids === 0 && (await page.evaluate(() => document.querySelectorAll('#siRelGroupSection img').length)) === 0,
            `[D5] ⭐ 含 < " & 的组名在详情区块里是字面文本：textContent 逐字等于 ${SPECIAL}，组名元素下没有子元素，区块里没有 img，实得 ${J([d5.name, d5.nameKids])}`);
        must((await get('SELECT name FROM sys_issue_rel_groups WHERE id = ?', [GA])).name === SPECIAL, '[D5] 新组名原样落库');
        await page.click('#siRelGroupSection [data-rg-act="rename"]');
        await waitModal(page, true);
        must((await page.inputValue('#f_gname')) === SPECIAL, '[D5] ⭐ 再次打开改名框：输入框 value 逐字等于含特殊字符的现组名');
        await page.evaluate(() => siCloseModal());
        await resetUi(page);

        // ── [D6] 把本单移出 / 解散本组 / 全组作废 ──
        console.log('\n── [D6] 移出 / 解散 / 全组作废 ──');
        await openDetail(page, LABEL.gb1d);
        await page.click('#siRelGroupSection [data-rg-act="leave"]');
        await waitModal(page, true);
        const leaveText = await page.evaluate(() => document.getElementById('siMBody').textContent);
        must(leaveText.includes('移出的是本单所在的整族（原单及其派生单）') && leaveText.includes('移出后本组只剩一个原单（含其派生单）时会自动解散') && !leaveText.includes('只剩一张'), `[D6] ⭐ 移出确认框写明整族与自动解散（按「一个原单（含其派生单）」说，不说「一张」），实得 ${J(leaveText)}`);
        await clearToasts();
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitToast(page, '已移出，本组已自动解散');
        await waitBlock(() => { const s = document.getElementById('siRelGroupSection'); return !!s && !!s.querySelector('.si-rg-none'); });
        must(!!(await dissolvedAt(GB)) && (await members(GB)).length === 0, '[D6] ⭐ 从派生单 b1d 移出：整族（b1 + b1d）被移出，组只剩一个原单族 → 自动解散（库里 dissolved_at 已写、成员行清零）');
        must((await page.evaluate(readRgBlock)).noneText === '关联单据：无', '[D6] 移出后详情区块变成「关联单据：无」（本单又是可新建的单）');
        await resetUi(page);
        // 移出但组还在：ca1d 所在整族（ca1）移出 GA，GA 还剩 cb1 cc1 j1 x1
        await openDetail(page, LABEL.ca1d);
        await page.click('#siRelGroupSection [data-rg-act="leave"]');
        await waitModal(page, true);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock(() => { const s = document.getElementById('siRelGroupSection'); return !!s && !!s.querySelector('.si-rg-none'); });
        must(J(await members(GA)) === J([LABEL.cb1, LABEL.cc1, LABEL.j1, LABEL.x1].sort((a, b) => a - b)) && !(await dissolvedAt(GA)), '[D6] 从 ca1d 移出：整族 ca1 离开，GA 仍在、成员恰为 cb1 cc1 j1 x1');
        await resetUi(page);
        await openDetail(page, LABEL.cb1);
        const d6b = await page.evaluate(readRgBlock);
        must(d6b.rows.length === 4 && !d6b.rows.some((r) => r.no === dno('ca1') || r.no === `#${LABEL.ca1}_1`), `[D6] 别的成员的详情里已看不到 ca1 与 ca1d，实得 ${J(d6b.rows.map((r) => r.no))}`);
        await resetUi(page);
        // 解散
        await openDetail(page, LABEL.dc1);
        await page.click('#siRelGroupSection [data-rg-act="dissolve"]');
        await waitModal(page, true);
        const disText = await page.evaluate(() => document.getElementById('siMBody').textContent);
        must(disText.includes('解散后各单据不受影响，只是不再归为一组'), `[D6] ⭐ 解散确认框写明「解散后各单据不受影响，只是不再归为一组」，实得 ${J(disText)}`);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock(() => { const s = document.getElementById('siRelGroupSection'); return !!s && !!s.querySelector('.si-rg-none'); });
        must(!!(await dissolvedAt(GC)) && (await members(GC)).length === 0 && (await get('SELECT COUNT(*) AS n FROM sys_issues WHERE id IN (?, ?)', [LABEL.dc1, LABEL.dc2])).n === 2,
            '[D6] ⭐ 解散成功：库里组已写解散时间、成员行清零，两张单据都还在');
        await resetUi(page);
        // 全组作废：管理员在作废单详情里仍看到区块、说明行与按钮，能解散
        await openDetail(page, LABEL.v1);
        const d6v = await page.evaluate(readRgBlock);
        must(!!d6v && d6v.voidNote === '本单已作废，不计入本组' && d6v.rows.length === 0 && d6v.prog === '暂无计入进度的单据' && J(d6v.acts) === J(['add', 'leave', 'rename', 'dissolve']),
            `[D6] ⭐ 全组作废：管理员在作废单 v1 详情里仍看到区块、「本单已作废，不计入本组」、「暂无计入进度的单据」与四个按钮，实得 ${J(d6v && [d6v.voidNote, d6v.rows.length, d6v.prog, d6v.acts])}`);
        await page.click('#siRelGroupSection [data-rg-act="dissolve"]');
        await waitModal(page, true);
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitBlock(() => document.getElementById('siRelGroupSection') === null);
        must(!!(await dissolvedAt(GV)), '[D6] ⭐ 全组作废的组能由管理员在作废单详情里解散（解散后该作废单不再显示区块）');
        await resetUi(page);

        // ── [D6m] 主单（2026-12-15）：标记 / 把本单移出后留在分组上 / 成员行「移出」/ 移出主单二次确认后整组解散 ──
        //   用 [D3] 从 w1 详情新建的组（主单 w1，成员 w1 w2 w3+w3d）。
        console.log('\n── [D6m] 主单 ──');
        const curId = () => page.evaluate(() => (siDetail && siDetail.issue ? Number(siDetail.issue.id) : null));
        const modalInfo = () => page.evaluate(() => ({ title: document.getElementById('siMTitle') ? document.getElementById('siMTitle').textContent : null, body: document.getElementById('siMBody').textContent, btn: document.getElementById('siMConfirm').textContent }));
        // 列表：组里只有主单那一行带「主单」标记
        await setSearch(page, NAME_NEW);
        const listMain = await page.evaluate(() => [...document.querySelectorAll('#siTbody tr')].filter((tr) => tr.querySelector('.si-rg-maintag')).map((tr) => tr.children[4].textContent));
        must(listMain.length === 1 && listMain[0].includes(`RGL-w1-${RUN_TAG}`) && listMain[0].includes('主单'), `[D6m] ⭐ 列表里新建组只有主单 w1 那一行在标题后带「主单」标记，实得 ${J(listMain)}`);
        await setSearch(page, '');
        // 把本单移出（非主单、移出后组里还有两个原单）：详情自动换到主单，区块仍是这个组
        await openDetail(page, LABEL.w3d);
        await page.click('#siRelGroupSection [data-rg-act="leave"]');
        await waitModal(page, true);
        must((await modalInfo()).body.includes('移出的是本单所在的整族（原单及其派生单）'), '[D6m] 非主单点「把本单移出」：确认文字是原来那一句（不是主单那一套）');
        await clearToasts();
        await page.click('#siMConfirm');
        await waitToast(page, '已移出关联组');
        await page.waitForFunction((x) => siDetail && siDetail.issue && Number(siDetail.issue.id) === x && !document.getElementById('siDBody').textContent.includes('加载中') && !!document.querySelector('#siRelGroupSection .si-rg-name'), LABEL.w1, { timeout: 10000 });
        const m1 = await page.evaluate(readRgBlock);
        must(m1.name === NAME_NEW && J(m1.rows.map((r) => [r.no, r.cur, r.main])) === J([[dno('w1'), true, true], [dno('w2'), false, false]]) && !(await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open'))),
            `[D6m] ⭐ 从 w3d 把本单移出（组里还剩 w1 w2）：弹层关闭，详情自动换到主单 w1，区块仍是「${NAME_NEW}」、成员 w1(当前·主单) w2，实得 ${J([m1.name, m1.rows.map((r) => [r.no, r.cur, r.main])])}`);
        must(J(await members(gNew.id)) === J([LABEL.w1, LABEL.w2].sort((a, b) => a - b)) && !(await dissolvedAt(gNew.id)), '[D6m] 库里该组还在，成员恰为 w1 w2');
        await resetUi(page);
        // 成员行「移出」：别的族的原单行才有；点了以后留在当前单
        const addBack = await api('POST', `/sys-rel-groups/${gNew.id}/members`, { issue_ids: [LABEL.w3] });
        must(addBack.status === 200, `[D6m] 前置：把 w3 加回组里，实得 ${addBack.status} ${J(addBack.data)}`);
        await openDetail(page, LABEL.w2);
        const m2 = await page.evaluate(readRgBlock);
        must(J(m2.rows.map((r) => [r.no, r.rm, r.main])) === J([[dno('w1'), true, true], [dno('w2'), false, false], [dno('w3'), true, false], [`#${LABEL.w3}_1`, false, false]]) && J(m2.acts) === J(['add', 'leave', 'rename', 'dissolve']),
            `[D6m] ⭐ 管理员在 w2 的详情里：「移出」只在别的族的原单行上（w1、w3），当前单 w2 与派生单 w3d 没有；下方四个按钮不变，实得 ${J([m2.rows.map((r) => [r.no, r.rm, r.main]), m2.acts])}`);
        await shotDrawer(page, 'rel-group-detail-main.png');
        await page.click(`#siRelGroupMembers .si-rg-mrm[data-rg-rm="${LABEL.w3}"]`);
        await waitModal(page, true);
        const mi2 = await modalInfo();
        must(mi2.body.includes(`${dno('w3')}「RGL-w3-${RUN_TAG}」`) && mi2.body.includes('整族（原单及其派生单）') && mi2.btn === '确定移出', `[D6m] 成员行「移出」的确认框写明移出的是哪张单与整族，按钮「确定移出」，实得 ${J(mi2)}`);
        await clearToasts();
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitToast(page, '已移出关联组');
        await waitBlock((n) => document.querySelectorAll('#siRelGroupMembers .si-rg-mrow').length === n, 2);
        const m3 = await page.evaluate(readRgBlock);
        must((await curId()) === LABEL.w2 && m3.name === NAME_NEW && J(m3.rows.map((r) => [r.no, r.cur])) === J([[dno('w1'), false], [dno('w2'), true]]),
            `[D6m] ⭐ 在 w2 的详情里把 w3 移出：详情仍是 w2，区块原地刷新成 w1 w2 两行，实得 ${J([await curId(), m3.rows.map((r) => [r.no, r.cur])])}`);
        // 移出主单：二次确认，取消不动；确认后整组解散
        await page.click(`#siRelGroupMembers .si-rg-mrm[data-rg-rm="${LABEL.w1}"]`);
        await waitModal(page, true);
        const mi3 = await modalInfo();
        must(mi3.body.includes('主单') && mi3.body.includes('整组解散') && mi3.body.includes(NAME_NEW) && mi3.body.includes('未作废的有 2 张') && mi3.body.includes('需要重新新建关联组') && mi3.btn === '移出并解散',
            `[D6m] ⭐ 移出主单的二次确认：写明它是主单、整组解散、涉及张数、要恢复只能重新新建关联组，按钮「移出并解散」，实得 ${J(mi3)}`);
        await shot(page, 'rel-group-modal-remove-main.png');
        await page.evaluate(() => siCloseModal());
        must(J(await members(gNew.id)) === J([LABEL.w1, LABEL.w2].sort((a, b) => a - b)) && !(await dissolvedAt(gNew.id)), '[D6m] ⭐ 二次确认里点取消：组与成员都没变');
        await resetUi(page);
        await openDetail(page, LABEL.w1);
        await page.click('#siRelGroupSection [data-rg-act="leave"]');
        await waitModal(page, true);
        const mi4 = await modalInfo();
        must(mi4.body.includes('本单是关联组') && mi4.body.includes('整组解散') && mi4.btn === '移出并解散', `[D6m] ⭐ 在主单 w1 的详情里点「把本单移出」：出的是同一套二次确认，实得 ${J(mi4)}`);
        await clearToasts();
        await page.click('#siMConfirm');
        await waitModal(page, false);
        await waitToast(page, '已移出主单，关联组已解散');
        await waitBlock(() => { const s = document.getElementById('siRelGroupSection'); return !!s && !!s.querySelector('.si-rg-none'); });
        must(!!(await dissolvedAt(gNew.id)) && (await members(gNew.id)).length === 0, '[D6m] ⭐ 确认移出主单：库里组已解散、成员行清零');
        await resetUi(page);
        await openDetail(page, LABEL.w2);
        must((await page.evaluate(readRgBlock)).noneText === '关联单据：无', '[D6m] 解散后原成员 w2 的详情变成「关联单据：无」，可以重新新建关联组');
        await resetUi(page);

        // ── [D7] 取数失败 / 候选为空 / 没有可选的组 ──
        console.log('\n── [D7] 取数分支（替身 siApi）──');
        const stubCase = async (reply, openSel, expectToast) => {
            await openDetail(page, LABEL.dvf);
            await page.evaluate((rep) => {
                window.__origSiApi = window.siApi;
                window.siApi = async (p, o) => (p === '/sys-issues' ? rep : window.__origSiApi(p, o));
            }, reply);
            await clearToasts();
            await page.click(openSel);
            await waitToast(page, expectToast);
            const modalOpen = await page.evaluate(() => document.getElementById('siModalOverlay').classList.contains('open'));
            await page.evaluate(() => { window.siApi = window.__origSiApi; });
            await resetUi(page);
            return modalOpen;
        };
        must((await stubCase({ ok: false, status: 500, data: { error: '取数失败测试串' } }, '#siRelGroupSection [data-rg-act="start-create"]', '取数失败测试串')) === false, '[D7] ⭐ 取数失败：走 siApiErr 提示服务端文案并返回，不弹层');
        must((await stubCase({ ok: true, data: { items: [] } }, '#siRelGroupSection [data-rg-act="start-create"]', '没有可选的单据')) === false, '[D7] ⭐ 候选为空：提示「没有可选的单据」并返回，不弹层');
        must((await stubCase({ ok: true, data: { items: [], rel_groups: [] } }, '#siRelGroupSection [data-rg-act="start-join"]', '没有可选的关联组')) === false, '[D7] ⭐ 没有可选的组：提示「没有可选的关联组」并返回，不弹层');

        // ── [D7c] 当前单是派生单时，新建 / 加入已有关联组两个弹层最前面有整族说明；原单没有 ──
        console.log('\n── [D7c] 派生单详情里的整族说明 ──');
        const DERIVE_NOTE = (rootId) => `本单是派生单，将连同原单 #${rootId} 及其派生单一起加入。`;
        const readNotes = () => page.evaluate(() => [...document.querySelectorAll('#siMBody .si-note-box')].map((e) => e.textContent));
        await openDetail(page, LABEL.nd1d);
        await page.click('#siRelGroupSection [data-rg-act="start-create"]');
        await waitModal(page, true);
        const n1 = await readNotes();
        must(J(n1) === J([DERIVE_NOTE(LABEL.nd1), `本单的原单 #${LABEL.nd1} 将作为这个关联组的主单。以后把主单移出，整组解散。`]), `[D7c] ⭐ 从派生单 nd1d 的详情点「新建关联组」：弹层里有整族说明（原单编号是它的原单 #${LABEL.nd1}）与主单说明（主单记在原单上），实得 ${J(n1)}`);
        await page.evaluate(() => siCloseModal());
        await page.click('#siRelGroupSection [data-rg-act="start-join"]');
        await waitModal(page, true);
        const n2 = await readNotes();
        must(J(n2) === J([DERIVE_NOTE(LABEL.nd1)]), `[D7c] ⭐ 从同一张派生单 nd1d 的详情点「加入已有关联组」：弹层里有同一句整族说明，原单编号 #${LABEL.nd1}，实得 ${J(n2)}`);
        await resetUi(page);
        await openDetail(page, LABEL.no1);
        await page.click('#siRelGroupSection [data-rg-act="start-create"]');
        await waitModal(page, true);
        const n3 = await readNotes();
        must(J(n3) === J([`本单 #${LABEL.no1} 将作为这个关联组的主单。以后把主单移出，整组解散。`]) && !(await page.evaluate(() => document.getElementById('siMBody').textContent.includes('本单是派生单'))), `[D7c] ⭐ 从原单 no1 的详情点「新建关联组」：弹层里没有整族说明，只有一句主单说明（本单作主单），实得 ${J(n3)}`);
        await resetUi(page);

        // ── [D7b] 打开弹层路径的会话核对：候选取数返回前抽屉已换 / 已关 / 关了又开同一张，弹层不能打开、不提示 ──
        console.log('\n── [D7b] 打开弹层路径的会话核对（route 卡住候选取数）──');
        const heldOpen = async (label, openerCall, issueLabel, swap) => {
            await openDetail(page, LABEL[issueLabel]);
            let release; const gate = new Promise((r) => { release = r; });
            let entered; const enteredP = new Promise((r) => { entered = r; });
            const routeHandler = async (route) => { entered(); await gate; await route.continue(); };
            await page.route('**/api/sys-issues', routeHandler);
            let st = null;
            try {
                await clearToasts();
                await page.evaluate((c) => { window.__heldOpen = (new Function('return ' + c))(); }, openerCall);   // 调用打开弹层的函数本身，保留它的 promise 作完成信号
                // 候选取数请求已发出并被卡住；入口若不再发请求，10 秒后明确失败（带用例名），不无限挂住
                let enterTimer;
                try {
                    await Promise.race([enteredP, new Promise((_, rej) => { enterTimer = setTimeout(() => rej(new Error(`[D7b] ${label}：10 秒内没有看到候选取数请求（/api/sys-issues）发出`)), 10000); })]);
                } finally { clearTimeout(enterTimer); }
                if (swap === 'other') await openDetail(page, LABEL.lf);
                else if (swap === 'close') await page.evaluate(() => siCloseDrawer());
                else { await page.evaluate(() => siCloseDrawer()); await openDetail(page, LABEL[issueLabel]); }   // 关了又开同一张：新会话
                release();
                await page.evaluate(() => window.__heldOpen);                                                     // 等被测函数本身跑完
                st = await page.evaluate(() => ({ modal: document.getElementById('siModalOverlay').classList.contains('open'), toasts: document.querySelectorAll('#toast-container > *').length }));
            } finally {
                release();                                                          // 中途抛错也放行被卡住的请求（重复调用无害）
                await page.unroute('**/api/sys-issues', routeHandler);              // 只解除本用例挂的这一个处理函数
            }
            must(st.modal === false && st.toasts === 0, `[D7b] ⭐ ${label}：候选取数返回时抽屉会话已变，弹层没有打开、也没有提示，实得 ${J(st)}`);
            await resetUi(page);
        };
        await heldOpen('新建关联组（取数期间换到另一张单）', `siRelGroupOpenCreate(${LABEL.dvf})`, 'dvf', 'other');
        await heldOpen('加入单据（取数期间关掉抽屉）', `siRelGroupOpenAdd(${GD})`, 'dv1', 'close');
        await heldOpen('加入已有关联组（取数期间关掉抽屉再重开同一张单）', `siRelGroupOpenJoin(${LABEL.dvf})`, 'dvf', 'reopen');

        // ── [D8] 会话核对 ──
        console.log('\n── [D8] 抽屉会话核对 ──');
        // (a)「看全组」：点后在详情返回前关抽屉，再从列表行打开同一张单，新抽屉不被滚动
        await loadList(page, LABEL.dvf, 0);
        await page.evaluate(() => {
            window.__rgScrollCalls = 0;
            if (!window.__rgOrigScroll) {
                window.__rgOrigScroll = Element.prototype.scrollIntoView;
                Element.prototype.scrollIntoView = function (...a) { if (this.id === 'siRelGroupSection') window.__rgScrollCalls++; return window.__rgOrigScroll.apply(this, a); };
            }
            window.__origSiApi = window.siApi;
            window.__rgHold = null;
            window.siApi = (p, o) => {
                if (p === '/sys-issues/' + window.__rgHoldId && !window.__rgHold) {
                    return new Promise((resolve) => { window.__rgHold = () => window.__origSiApi(p, o).then(resolve); });
                }
                return window.__origSiApi(p, o);
            };
        });
        await page.evaluate((id) => { window.__rgHoldId = id; }, LABEL.cb1);
        await page.evaluate((id) => { window.__seeAllP = siRelGroupSeeAll(id); }, LABEL.cb1);
        await page.waitForFunction(() => typeof window.__rgHold === 'function', null, { timeout: 5000 });
        await page.evaluate(() => siCloseDrawer());
        await setSearch(page, `rgl-cb1-${RUN_TAG}`);
        await page.click(`#siTbody tr[onclick="siOpenDrawer(${LABEL.cb1})"]`);
        await page.waitForFunction((x) => siDetail && siDetail.issue && Number(siDetail.issue.id) === x && !document.getElementById('siDBody').textContent.includes('加载中'), LABEL.cb1, { timeout: 10000 });
        const calls0 = await page.evaluate(() => window.__rgScrollCalls);
        await page.evaluate(() => window.__rgHold());
        await page.evaluate(() => window.__seeAllP);   // 等旧调用本身跑完（信号绑在被断言的对象上，不用固定等待）
        const calls1 = await page.evaluate(() => window.__rgScrollCalls);
        const sameDrawer = await page.evaluate((x) => siOpenId === x && document.getElementById('siRelGroupSection') !== null, LABEL.cb1);
        must(calls0 === 0 && calls1 === 0 && sameDrawer, `[D8] ⭐ 「看全组」在详情返回前关抽屉、再从列表行打开同一张单：旧调用返回后新抽屉不被滚动（scrollIntoView 次数 ${calls0} → ${calls1}），新抽屉仍是 cb1 且区块在`);
        await page.evaluate(() => { window.siApi = window.__origSiApi; });
        await setSearch(page, '');
        await resetUi(page);
        // (b) 弹层提交返回时抽屉已换：不动界面（不关弹层、不刷新），写入成功的提示照给
        await openDetail(page, LABEL.cb1);
        await page.click('#siRelGroupSection [data-rg-act="rename"]');
        await waitModal(page, true);
        await page.fill('#f_gname', `RGL会话组-${T5}`);
        await page.evaluate(() => {
            window.__origSiApi2 = window.siApi;
            window.__rgRelease = null;
            window.siApi = (p, o) => (o && o.method === 'PATCH' ? new Promise((resolve) => { window.__rgRelease = () => resolve({ ok: true, data: { id: 0, name: 'x', dissolved: false } }); }) : window.__origSiApi2(p, o));
            window.__afterBefore = window.__siTestHooks.afterActionCount;
            window.__settleBefore = window.__siTestHooks.modalConfirmSettleCount;
        });
        await page.click('#siMConfirm');
        await page.waitForFunction(() => typeof window.__rgRelease === 'function', null, { timeout: 5000 });
        await openDetail(page, LABEL.cc1);   // 换单：新会话
        await page.evaluate(() => window.__rgRelease());
        await page.waitForFunction(() => window.__siTestHooks.modalConfirmSettleCount > window.__settleBefore, null, { timeout: 5000 });
        const sess = await page.evaluate(() => ({ modal: document.getElementById('siModalOverlay').classList.contains('open'), id: siOpenId, after: window.__siTestHooks.afterActionCount - window.__afterBefore }));
        must(sess.modal === true && sess.id === LABEL.cc1 && sess.after === 0, `[D8] ⭐ 改名提交返回时抽屉已换成 cc1：不关弹层、不刷新抽屉（afterAction 次数增量 ${sess.after}），实得 ${J(sess)}`);
        await page.evaluate(() => { window.siApi = window.__origSiApi2; });
        await resetUi(page);

        // ── [D9] 1280 宽：详情抽屉不因本区块横向溢出（改视口，放最后）──
        console.log('\n── [D9] 1280 宽详情抽屉 ──');
        await setViewport(page, 1280, 900);
        await openDetail(page, LABEL.cb1);
        // [2026-12-15 吸顶] 区块拆成吸顶头 + 成员区，两块各量一次；另加量抽屉正文 #siDBody（真正的滚动容器）。
        const w9 = await page.evaluate(() => {
            const d = document.getElementById('siDrawer'); const b = document.getElementById('siDBody');
            const s = document.getElementById('siRelGroupSection'); const m = document.getElementById('siRelGroupMembers');
            return { dsw: d.scrollWidth, dcw: d.clientWidth, bsw: b.scrollWidth, bcw: b.clientWidth, ssw: s.scrollWidth, scw: s.clientWidth, msw: m ? m.scrollWidth : -1, mcw: m ? m.clientWidth : -1, docsw: document.documentElement.scrollWidth };
        });
        must(w9.dsw <= w9.dcw && w9.bsw <= w9.bcw && w9.ssw <= w9.scw && w9.msw >= 0 && w9.msw <= w9.mcw && w9.docsw <= 1280,
            `[D9] ⭐ 1280 宽：抽屉 scrollWidth ${w9.dsw} ≤ clientWidth ${w9.dcw}，抽屉正文 ${w9.bsw} ≤ ${w9.bcw}，吸顶头 ${w9.ssw} ≤ ${w9.scw}，成员区 ${w9.msw} ≤ ${w9.mcw}，页面 ${w9.docsw} ≤ 1280`);
        await resetUi(page);
        await setViewport(page, 1440, 900);

        // ── [D10] 吸顶（2026-12-15 用户定）：组信息与组按钮、操作栏下滑时始终可见；未吸顶时操作栏的白色遮布不盖住上一块的下边框 ──
        console.log('\n── [D10] 关联单据吸顶 ──');
        await openDetail(page, LABEL.cb1);
        const stick = await page.evaluate(readStick);
        must(!stick.error && stick.headPos === 'sticky' && stick.barPos === 'sticky', `[D10] 吸顶头与操作栏都是 sticky，实得 ${J(stick)}`);
        must(stick.barKids > 0 && stick.barH > 0 && stick.hasMem === true, `[D10] 本例操作栏有按钮、有成员区（否则吸顶断言无意义），实得 ${J(stick)}`);
        must(stick.gapBelowMem >= 18 && stick.barBefore === 'none' && (stick.gapAboveHead === null || stick.gapAboveHead >= 26) && /-26px/.test(stick.headShadow),`[D10] ⭐ 未吸顶：成员区下沿到操作栏留白 ≥ 18px、有吸顶头时操作栏遮布关闭（不盖上一块下边框），实得 ${J(stick)}`);
        must(stick.scrolled && Math.abs(stick.headTop - stick.pad) <= 1 && stick.hitHead && stick.memGone, `[D10] ⭐ 滚到底：组信息贴在抽屉正文顶部可见、成员列表已滚走，实得 ${J(stick)}`);
        must(stick.varH === stick.headH + 'px' && Math.abs(stick.barTop - stick.headBottom) <= 1, `[D10] ⭐ 滚到底：操作栏紧贴组信息下方（--si-rg-stick-h = 头部高度），实得 ${J(stick)}`);
        await shotStick(page, 'rel-group-members');
        // [D10b] 672 号审查 H：成员多或派生链长时，操作栏的正常位置在抽屉下方——先贴在抽屉底部，滚过后贴在组信息下方，全程可见。
        //   只测布局：在成员区末尾塞 1500px 占位（模拟长成员列表），逐个滚动位置量，量完移除。
        const long = await page.evaluate(async () => {
            const body = document.getElementById('siDBody'), head = document.getElementById('siRelGroupSection');
            const mem = document.getElementById('siRelGroupMembers'), bar = document.getElementById('siDActions');
            if (!head || !mem || !bar) return { error: 'missing' };
            const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const sp = document.createElement('div'); sp.style.height = '1500px'; mem.appendChild(sp);
            const tail = document.createElement('div'); tail.style.height = '1500px'; body.appendChild(tail);
            const samples = [];
            const max = body.scrollHeight - body.clientHeight;
            for (const y of [0, 40, 300, 800, 1300, 1700, max]) {
                body.scrollTop = y; await frame();
                const b = body.getBoundingClientRect(), h = head.getBoundingClientRect(), a = bar.getBoundingClientRect();
                samples.push({ y: body.scrollTop, headTop: Math.round(h.top - b.top), headBottom: Math.round(h.bottom - b.top),
                    barTop: Math.round(a.top - b.top), barBottom: Math.round(a.bottom - b.top), bodyH: Math.round(b.height),
                    barVisible: a.top >= h.bottom - 1 && a.bottom <= b.bottom + 1, headVisible: h.top >= b.top - 1 && h.bottom <= b.bottom + 1 });
            }
            sp.remove(); tail.remove(); body.scrollTop = 0;
            return { samples, pad: parseFloat(getComputedStyle(body).paddingTop) };
        });
        must(!long.error && long.samples.every((p) => p.barVisible && p.headVisible), `[D10b] ⭐ 长成员列表：每个滚动位置组信息与操作栏都完整可见、操作栏不压组信息，实得 ${J(long)}`);
        must(!long.error && Math.abs(long.samples[0].barBottom - long.samples[0].bodyH) <= 1, `[D10b] ⭐ 长成员列表、未滚动：操作栏贴在抽屉底边（正常位置在下方看不到），实得 ${J(long.samples && long.samples[0])}`);
        must(!long.error && long.samples.filter((p) => p.y >= 40).every((p) => Math.abs(p.headTop - long.pad) <= 1), `[D10b] 长成员列表：滚动后组信息始终贴在正文顶部，实得 ${J(long)}`);
        const lastS = !long.error && long.samples[long.samples.length - 1];
        must(lastS && Math.abs(lastS.barTop - lastS.headBottom) <= 1, `[D10b] ⭐ 长成员列表、滚到底：操作栏贴在组信息下方，实得 ${J(lastS)}`);
        // [D10c] 672 号审查 M：提醒条在关联单据前面时，头部白色阴影（向上 26px）不盖住提醒条下边框。只测布局：在头部前插一条提醒条样式的块。
        const alertGap = await page.evaluate(async () => {
            const body = document.getElementById('siDBody'), head = document.getElementById('siRelGroupSection');
            if (!head) return { error: 'missing' };
            const al = document.createElement('div'); al.className = 'si-notify-alert'; al.textContent = '提醒条占位'; body.insertBefore(al, body.firstChild);
            body.scrollTop = 0; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
            const prevIsAlert = head.previousElementSibling === al;
            const gap = Math.round(head.getBoundingClientRect().top - al.getBoundingClientRect().bottom);
            al.remove();
            return { prevIsAlert, gap };
        });
        must(alertGap.prevIsAlert === true && alertGap.gap >= 26, `[D10c] ⭐ 提醒条在关联单据前面：两者之间留白 ≥ 26px（头部白色阴影向上 26px，只盖空白），实得 ${J(alertGap)}`);
        await resetUi(page);

        // ── [P] 纯函数 ──
        console.log('\n── [P] 页面纯函数（C4）──');
        const pure = await page.evaluate(() => ({
            merged: siRelGroupStatusSumHtml({ 待验证: 2, 待验收: 3 }),
            order: siRelGroupStatusSumHtml({ 已上线: 1, 待处理: 1, 未知乙: 2, 未知甲: 1, 待验证: 1, 待验收: 1 }),
            zero: siRelGroupStatusSumHtml({ 开发中: 0, 已上线: 2 }),
            empty: siRelGroupStatusSumHtml(null),
            cands: siRelGroupCandidates([
                { id: 1, status: '开发中' }, { id: 2, status: '开发中', rel_group_id: 9 }, { id: 3, status: '已作废' },
                { id: 4, status: '开发中', derive_root_id: 1 }, { id: 5, status: '开发中', derive_root_id: 6 }, { id: 6, status: '开发中' },
            ], { id: 1, status: '开发中' }).map((i) => i.id),
        }));
        must(pure.merged === '待验收 5', `[P] ⭐ 各状态张数按显示名汇总：{待验证:2, 待验收:3} → 「待验收 5」，实得 "${pure.merged}"`);
        must(pure.order === '待处理 1 · 待验收 2 · 已上线 1 · 未知乙 2 · 未知甲 1', `[P] 各状态张数：同显示名加总、按状态排序表排、表里没有的排最后且保持接口给的先后（未知乙在未知甲前），实得 "${pure.order}"`);
        must(pure.zero === '已上线 2' && pure.empty === '', `[P] 张数为 0 的状态不列；空入参得空串，实得 ${J([pure.zero, pure.empty])}`);
        must(J(pure.cands) === J([5, 6]), `[P] 候选过滤：去掉当前单 1、已在组里的 2、已作废的 3、与当前单同族的派生单 4，留下 5（原单 6 的派生单）与 6，实得 ${J(pure.cands)}`);

        // ═══ 收尾：全程无 console error ═══
        const errs = page._consoleErrors || [];
        // 我自己故意造的两次服务端拒绝（D3 重名新建、D5 重名改名）会让浏览器记两条「409 Conflict」资源加载错误，恰好这两条放行
        const is409 = (m) => /status of 409 \(Conflict\)/.test(m);
        const other = errs.filter((m) => !is409(m));
        must(other.length === 0 && errs.filter(is409).length === 2, `[收尾] 全程无 console error（D3 / D5 故意造的两次 409 除外，恰 2 条），实得：${J(errs.slice(0, 5))}`);
        must(J(page._r409) === J(['POST /api/sys-rel-groups', `PATCH /api/sys-rel-groups/${GA}`]),
            `[收尾] ⭐ 页面收到的 409 响应恰是故意造的两个请求（D3 重名新建的 POST、D5 重名改名的 PATCH），实得 ${J(page._r409)}`);
    } catch (e) {
        failed++;
        fatalError = e;
        console.error('\n[异常] 套件中途抛出未捕获异常（完整堆栈）：\n', e && (e.stack || e));
    } finally {
        let cleanupErrs = [];
        if (browser) {
            try { await browser.close(); } catch (e) { cleanupErrs.push({ step: 'browser.close', message: e && e.message }); }
        }
        // 先解散还没解散的组（删单有「在组里拒删」守卫；这里是直连库清理，仍先解散以免留下悬空成员行）
        for (const gid of createdGroupIds) {
            try { await api('DELETE', `/sys-rel-groups/${gid}`); } catch (_) { /* 已解散或实例已停：下面直接删行 */ }
        }
        let left = null;
        let leftGroups = null;
        if (db) {
            // 经页面界面新建的组（C4 流程用例）没记进 createdGroupIds：实例库开场时没有任何组（前置已断言），所以这里把库里现有的组全部纳入清理
            try { for (const g of await all('SELECT id FROM sys_issue_rel_groups')) if (!createdGroupIds.includes(g.id)) createdGroupIds.push(g.id); } catch (_) { /* 查询失败：下面的残留断言会报 */ }
            const browserErrs = cleanupErrs.filter((x) => x.step === 'browser.close');
            const safe = async (sql, params, step) => { try { await run(sql, params); } catch (e) { cleanupErrs.push({ step, message: e && e.message }); } };
            for (let round = 0; round < 2; round++) {
                if (round > 0) await new Promise((r) => setTimeout(r, 200));
                cleanupErrs = browserErrs.slice();
                for (const gid of createdGroupIds) {
                    await safe('DELETE FROM sys_issue_rel_group_members WHERE group_id = ?', [gid], `members#${gid}`);
                    await safe('DELETE FROM sys_issue_rel_groups WHERE id = ?', [gid], `group#${gid}`);
                }
                for (const id of createdIssueIds) {
                    await safe('DELETE FROM sys_issue_rel_group_members WHERE root_issue_id = ?', [id], `member-root#${id}`);
                    await safe('DELETE FROM sys_issue_dev_events WHERE issue_id = ?', [id], `dev_events#${id}`);
                    await safe('DELETE FROM sys_issue_dev_commits WHERE issue_id = ?', [id], `dev_commits#${id}`);
                    await safe('DELETE FROM sys_issue_dev_assignees WHERE issue_id = ?', [id], `dev_assignees#${id}`);
                    await safe('DELETE FROM sys_issue_timeline WHERE issue_id = ?', [id], `timeline#${id}`);
                    await safe('DELETE FROM sys_issues WHERE id = ?', [id], `issues#${id}`);
                }
                try { left = await get(`SELECT COUNT(*) AS c FROM sys_issues WHERE title LIKE ?`, [`RGL-%-${RUN_TAG}`]); } catch (e) { cleanupErrs.push({ step: 'left-count', message: e && e.message }); left = null; }
                try { leftGroups = await get(`SELECT COUNT(*) AS c FROM sys_issue_rel_groups`); } catch (e) { cleanupErrs.push({ step: 'left-groups', message: e && e.message }); leftGroups = null; }
                if (cleanupErrs.length === browserErrs.length && left && left.c === 0 && leftGroups && leftGroups.c === 0) break;
            }
        } else if (createdIssueIds.length > 0) {
            cleanupErrs.push({ step: 'db-not-open', message: '实例库未打开，夹具无法清理' });
        }
        console.log(`\n  🧹 夹具已清理（残留 issue ${left ? left.c : '?'} 条、残留组 ${leftGroups ? leftGroups.c : '?'} 个，应均为 0；共造 ${createdIssueIds.length} 张单、${createdGroupIds.length} 个组）`);
        must(cleanupErrs.length === 0, `夹具清理 SQL 全部无错误，实得 errs=${J(cleanupErrs)}`);
        must(!!left && left.c === 0 && !!leftGroups && leftGroups.c === 0, `夹具清理后残留应为 0，实得 issue ${left ? left.c : '(查询失败)'} / 组 ${leftGroups ? leftGroups.c : '(查询失败)'}`);
        try { await closeDb(); } catch (e) { must(false, `关闭实例库失败：${e && e.message}`); }
    }
    try { await testEnv.teardown(); } catch (e) { must(false, `teardown：${e && e.message}`); }
    console.log(`\n  合计 ${passed} PASS / ${failed} FAIL${fatalError ? '  ⚠️ FATAL：套件中途抛出未捕获异常，见上方堆栈' : ''}`);
    testEnv.finish(failed === 0 && !fatalError ? 0 : 1);
})().catch(async (e) => {
    console.error('[顶层兜底]\n', e && (e.stack || e));
    try { await closeDb(); } catch (_) { /* 已在报错路径 */ }
    try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

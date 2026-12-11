/**
 * 故障记录 Playwright 冒烟——Incident_Record.html（#205 T2）
 * 方案 docs/local/故障记录/故障记录_方案_20261210_v3.0.md §六；后端 routes/incident/（T1，verify-incident-api.js 覆盖接口）。
 * 套件范式同 test-quick-log-playwright.js：test-env 自起临时隔离实例 + JWT 注入 + login.html 中继（鉴权页直接 goto 会被 checkAuth 销毁 context）。
 *
 * 用法：node scripts/test-incident-playwright.js
 * 前置：无服务前置——经 scripts/lib/test-env.js 自起临时实例；不碰 3000 与业务库。
 * 截图：每步一张，存 INCIDENT_PW_SHOTS（缺省 <仓库根>/tmp/t2）。
 *
 * 覆盖（断言都绑在被断言的对象上：等的是徽章 / 时间线条目 / 弹窗错误条的文字变化，不用固定 sleep）：
 *   M1  管理员登记事发故障（带一张图片附件）：抽屉出现、徽章「处理中」、时间线登记条目的缩略图经鉴权接口加载成功
 *   M2  跟进人账号回复：深链 ?incident=<id> 直接打开抽屉；跟进人看不到建单人动作；回复后时间线出现该条
 *   M3  建单人确认已解决：徽章「待填原因」
 *   M4  跟进人填原因：选「服务器或硬件故障」→ 具体对象必填提示出现；不填提交 → 后端 message 原样显示在弹窗内；填后徽章「待确认」
 *   M5  建单人归档：徽章「已归档」，列表行同步
 *   S1  深链：已在 M2 覆盖，另验 ?incident= 指向不存在的记录显示后端 message
 *   S2  只读账号（查看者）：看不到登记按钮与动作按钮，仍能打开抽屉
 *   S3  顶部导航栏所有登录用户（含查看者）都有「故障记录」入口（本页静态选中态 + 其他页 app.js 注入，紧跟「项目管理」），头像菜单里没有
 *   S4  全程 0 console error（M4 故意触发的 400 噪音、S1 的 404 噪音按 URL + 状态精确扣除）
 */
'use strict';
const path = require('path');
const os = require('os');
const fs = require('fs');
const zlib = require('zlib');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const testEnv = require('./lib/test-env');

let BASE_URL = null;
let DB_PATH = null;
let DATA_DIR = null;
let SHOT_DIR = null;
let TMP_DIR = null;
const TAG = '[INCPW]';
let SUFFIX = '';

let pass = 0, fail = 0;
function must(cond, msg) { if (cond) { console.log('  ✅ ' + msg); pass++; } else { console.log('  ❌ ' + msg); fail++; } return cond; }

function openInstanceDb(dbPath) {
    return new Promise((resolve, reject) => {
        const d = new sqlite3.Database(dbPath, sqlite3.OPEN_READWRITE, (err) => (err ? reject(err) : resolve(d)));
    });
}
const dbAll = async (sql, params = []) => {
    const d = await openInstanceDb(DB_PATH);
    await new Promise((r) => d.run('PRAGMA busy_timeout = 5000', () => r()));
    return new Promise((res, rej) => { d.all(sql, params, (e, rows) => { d.close((ce) => { const err = e || ce; err ? rej(err) : res(rows); }); }); });
};
const dbRun = async (sql, params = []) => {
    const d = await openInstanceDb(DB_PATH);
    await new Promise((r) => d.run('PRAGMA busy_timeout = 5000', () => r()));
    return new Promise((res, rej) => { d.run(sql, params, function (e) { const ctx = { lastID: this && this.lastID, changes: this && this.changes }; d.close((ce) => { const err = e || ce; err ? rej(err) : res(ctx); }); }); });
};

/** 删目录树：逐项 lstat，链接只删链接本身，文件 unlink、目录递归后 rmdir（不用 fs.rmSync：Node v24 对含中文路径静默不删）；目录不存在视为已清；删后确认，仍存在则抛错 */
function removeTreeChecked(dir) {
    let st;
    try { st = fs.lstatSync(dir); } catch (e) { if (e && e.code === 'ENOENT') return; throw e; }
    if (st.isSymbolicLink()) { try { fs.unlinkSync(dir); } catch (e) { if (e && (e.code === 'EPERM' || e.code === 'EISDIR')) fs.rmdirSync(dir); else throw e; } return; }
    if (st.isDirectory()) { for (const name of fs.readdirSync(dir)) removeTreeChecked(path.join(dir, name)); fs.rmdirSync(dir); } else { fs.unlinkSync(dir); }
    try { fs.lstatSync(dir); } catch (e) { if (e && e.code === 'ENOENT') return; throw e; }
    throw new Error(`删除后仍存在：${dir}`);
}

// 一张 200×120 的渐变 PNG（zlib + 手写 CRC，不依赖第三方包）：让缩略图 / 放大图肉眼可辨
function makePng() {
    const w = 200, h = 120;
    const raw = Buffer.alloc((w * 3 + 1) * h);
    for (let y = 0; y < h; y++) {
        raw[y * (w * 3 + 1)] = 0;
        for (let x = 0; x < w; x++) {
            const o = y * (w * 3 + 1) + 1 + x * 3;
            const inBar = y > 40 && y < 80 && x > 30 && x < 170;
            raw[o] = inBar ? 220 : 40 + Math.floor(x * 0.8); raw[o + 1] = inBar ? 38 : 90 + Math.floor(y * 0.9); raw[o + 2] = inBar ? 38 : 160;
        }
    }
    const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
    const crc = (buf) => { let c = 0xffffffff; for (const b of buf) c = crcTable[(c ^ b) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
    const chunk = (type, data) => {
        const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
        const td = Buffer.concat([Buffer.from(type), data]);
        const c = Buffer.alloc(4); c.writeUInt32BE(crc(td));
        return Buffer.concat([len, td, c]);
    };
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
    return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

async function shot(page, name) {
    try { fs.mkdirSync(SHOT_DIR, { recursive: true }); await page.screenshot({ path: path.join(SHOT_DIR, `incident-${name}.png`) }); } catch (_) { /* 截图失败不影响断言 */ }
}
async function loginPage(browser, token) {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const consoleErrors = [];
    page.on('console', (m) => {
        if (m.type() === 'error') { const loc = m.location() || {}; consoleErrors.push({ text: m.text(), url: loc.url || '' }); }
    });
    page.on('pageerror', (e) => consoleErrors.push({ text: 'pageerror: ' + e.message, url: '' }));
    if (process.argv.includes('--debug')) {
        page.on('console', (m) => console.log('     [console.' + m.type() + '] ' + m.text()));
        page.on('pageerror', (e) => console.log('     [pageerror] ' + e.message));
        page.on('response', (r) => { if (r.url().includes('/api/incidents')) console.log('     [resp ' + r.status() + '] ' + r.request().method() + ' ' + r.url()); });
    }
    page.on('dialog', (d) => d.accept());
    await page.goto(`${BASE_URL}/login.html`);
    await page.evaluate((t) => { localStorage.setItem('token', t); }, token);
    page._consoleErrors = consoleErrors;
    return page;
}
// 抽屉头部徽章文字 == want（等的是被断言的对象：徽章文字变化）
async function badgeIs(page, want, timeout = 8000) {
    try {
        await page.waitForFunction((w) => { const b = document.querySelector('#incDMeta .u-status-badge'); return !!b && b.textContent.trim() === w; }, want, { timeout });
        return true;
    } catch (_) { return false; }
}
async function openDeep(page, id) {
    await page.goto(`${BASE_URL}/Incident_Record.html?incident=${id}`);
    await page.waitForFunction(() => document.querySelector('#incDrawer.open') && !/加载中/.test(document.querySelector('#incDTitle').textContent), null, { timeout: 10000 });
}
async function actionButtons(page) {
    return page.$$eval('#incActionBar button', (els) => els.map((e) => e.textContent.trim()));
}
async function clickAction(page, label) {
    await page.click(`#incActionBar button:has-text("${label}")`);
    await page.waitForSelector('#incModalOverlay.open', { timeout: 5000 });
}
async function confirmModal(page) { await page.click('#incMConfirm'); }
async function modalClosed(page) {
    try { await page.waitForSelector('#incModalOverlay:not(.open)', { state: 'attached', timeout: 8000 }); return true; } catch (_) { return false; }
}

async function cleanup() {
    const errs = [];
    try {
        const incs = await dbAll('SELECT id FROM incidents WHERE title LIKE ?', [`${TAG}%`]);
        const incDir = path.resolve(DATA_DIR, 'uploads', 'incident');
        for (const i of incs) {
            const atts = await dbAll('SELECT file_name FROM incident_attachments WHERE incident_id = ?', [i.id]);
            for (const a of atts) {
                const p = path.resolve(DATA_DIR, 'uploads', a.file_name);
                if (!p.startsWith(incDir + path.sep)) { errs.push(`附件路径越界已跳过: ${p}`); continue; }
                try { fs.unlinkSync(p); } catch (e) { if (!e || e.code !== 'ENOENT') errs.push(`删附件失败 ${p}: ${e && e.message}`); }
            }
            for (const t of ['incident_attachments', 'incident_events', 'incident_notifications']) await dbRun(`DELETE FROM ${t} WHERE incident_id = ?`, [i.id]);
            await dbRun('DELETE FROM incidents WHERE id = ?', [i.id]);
        }
        await dbRun('DELETE FROM users WHERE username LIKE ?', [`incpw_%_${SUFFIX}`]);
        const left = await dbAll('SELECT COUNT(*) AS c FROM incidents WHERE title LIKE ?', [`${TAG}%`]);
        if (left[0].c !== 0) errs.push(`清理后仍剩 ${left[0].c} 条测试记录`);
    } catch (e) { errs.push('清理异常: ' + (e && e.message)); }
    return errs;
}

async function main() {
    await testEnv.ready();   // 入口第一条有副作用的语句：自起隔离实例（或核对 TEST_* 变量组）
    BASE_URL = testEnv.env().baseUrl;
    DB_PATH = testEnv.env().dbPath;
    DATA_DIR = testEnv.env().dataDir;
    if (!DATA_DIR) throw new Error('实例数据根（env().dataDir）未知：无法定位 uploads 目录');
    SHOT_DIR = process.env.INCIDENT_PW_SHOTS || path.resolve(__dirname, '..', '..', 'tmp', 't2');
    TMP_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'inc-pw-'));
    SUFFIX = String(Date.now()).slice(-7);
    const pngPath = path.join(TMP_DIR, '故障现场截图.png');
    fs.writeFileSync(pngPath, makePng());

    // 账号：建单人（管理员）、跟进人（开发者）、只读（查看者）
    const mk = async (key, role) => {
        const r = await dbRun('INSERT INTO users (username, password, display_name, role, status) VALUES (?,?,?,?,?)', [`incpw_${key}_${SUFFIX}`, 'x', `${TAG}${key}`, role, 'active']);
        return { id: r.lastID, token: await testEnv.signToken(r.lastID) };
    };
    const A = await mk('creator', 'admin');
    const D = await mk('handler', 'user');
    const V = await mk('viewer', 'viewer');
    console.log('\n══════ 故障记录 Playwright 冒烟（Incident_Record.html） ══════');

    const browser = await chromium.launch();
    let pa = null, pd = null, pv = null;
    const expected400 = [];   // M4 故意触发的后端 400（URL 含 /actions/fill_cause）
    try {
        // ═══ M1 登记 ═══
        console.log('\n── M1：管理员登记事发故障（带图片附件）──');
        pa = await loginPage(browser, A.token);
        await pa.goto(`${BASE_URL}/Incident_Record.html`);
        await pa.waitForSelector('#incRegisterBtn', { state: 'visible', timeout: 10000 });
        must(await pa.locator('#incRegisterBtn').isVisible() && (await pa.locator('#incRegisterBtn').textContent()).includes('登记故障'), 'M1 管理员打开页面：「登记故障」按钮可见');
        await shot(pa, 'm1-1-list-empty');
        await pa.click('#incRegisterBtn');
        await pa.waitForSelector('#incModalOverlay.open');
        const title = `${TAG}${SUFFIX} 订单系统无法访问`;
        await pa.fill('#incFTitle', title);
        await pa.fill('#incFPhen', '用户反馈订单页面白屏，接口超时');
        await pa.check('input[name="incSys"][value="BMS"]');
        await pa.selectOption('#incFHandler', String(D.id));
        await pa.setInputFiles('#incPickerInput', pngPath);
        await pa.waitForSelector('#incPreview_main img');
        must(await pa.locator('#incPreview_main .inc-file-item').count() === 1, 'M1 附件选择后预览区出现 1 个缩略图');
        await shot(pa, 'm1-2-register-modal');
        await confirmModal(pa);
        const m1ok = await badgeIs(pa, '处理中');
        if (!m1ok) { console.log('     登记弹窗错误条：' + JSON.stringify(await pa.textContent('#incMErr').catch(() => null))); await shot(pa, 'm1-fail'); }
        must(m1ok, 'M1 登记成功：抽屉头部徽章 = 处理中');
        const titleText = await pa.textContent('#incDTitle');
        const code = (/GZ-\d{4}/.exec(titleText) || [])[0];
        must(!!code && titleText.includes(title), `M1 抽屉标题含编号与标题（${titleText}）`);
        let incId = null;
        if (code) incId = Number(code.slice(3));
        must(await modalClosed(pa), 'M1 登记弹窗已关闭');
        let thumbOk = true;
        // 等待绑在 img 本身：图片真解码成功（complete 且 naturalWidth > 0）且来源是 blob 地址（经鉴权接口取回，不是 /uploads 直链）
        try { await pa.waitForFunction(() => { const i = document.querySelector('#incTimelineSection img.inc-thumb'); return !!i && i.complete && i.naturalWidth > 0 && i.src.startsWith('blob:'); }, null, { timeout: 8000 }); } catch (_) { thumbOk = false; }
        must(thumbOk, 'M1 时间线登记条目的缩略图经鉴权接口加载成功（img 已解码：complete 且 naturalWidth > 0，src 为 blob 地址）');
        must(await pa.locator('#incAttSection .inc-att-item').count() === 1, 'M1 附件区列出 1 个附件');
        must((await pa.$$eval('#incAttSection .inc-att-name', (e) => e.map((x) => x.textContent.trim()))).includes('故障现场截图.png'), 'M1 附件区显示原文件名');
        {   // 点附件名经鉴权接口下载（2026-12-11 补：此前浏览器层没有点过附件下载，下载函数重构时的变量遮蔽缺陷只能靠这条拦）
            const [adl] = await Promise.all([pa.waitForEvent('download', { timeout: 15000 }), pa.click('#incAttSection .inc-att-name:has-text("故障现场截图.png")')]);
            must(adl.suggestedFilename() === '故障现场截图.png', `M1 点附件名下载到原文件名（实得 ${adl.suggestedFilename()}）`);
        }
        await shot(pa, 'm1-3-drawer-after-register');
        // 列表行同步：关抽屉后列表第一行是它，状态徽章 = 处理中
        await pa.click('.inc-drawer-head .inc-close');
        const rowOk = await pa.waitForFunction((c) => { const tr = Array.from(document.querySelectorAll('#incTbody tr')).find((r) => r.textContent.includes(c)); return !!tr && !!tr.querySelector('.u-status-badge') && tr.querySelector('.u-status-badge').textContent.trim() === '处理中'; }, code, { timeout: 8000 }).then(() => true, () => false);
        must(rowOk, 'M1 列表出现该记录，状态徽章 = 处理中');
        await shot(pa, 'm1-4-list');
        if (!incId) throw new Error('取不到记录编号，后续步骤无法继续');

        // ═══ M2 跟进人回复（同时验深链）═══
        console.log('\n── M2：跟进人账号回复（深链打开抽屉）──');
        pd = await loginPage(browser, D.token);
        await openDeep(pd, incId);
        must((await pd.textContent('#incDTitle')).includes(code), 'M2 深链 ?incident= 直接弹出该记录抽屉');
        const dBtns = await actionButtons(pd);
        must(dBtns.includes('回复') && dBtns.includes('转交') && !dBtns.includes('确认已解决') && !dBtns.includes('编辑') && !dBtns.includes('作废'), `M2 跟进人只看到跟进人一侧的动作（实得：${dBtns.join('、')}）`);
        must(await pd.locator('#incRegisterBtn').isHidden(), 'M2 非管理员看不到「登记故障」按钮');
        await shot(pd, 'm2-1-handler-drawer');
        await clickAction(pd, '回复');
        const replyText = `已定位：数据库连接池耗尽，正在重启服务 ${SUFFIX}`;
        await pd.fill('#incFContent', replyText);
        await confirmModal(pd);
        let replyShown = true;
        try { await pd.waitForSelector(`#incTimelineSection .inc-tl-item[data-action="reply"]:has-text("${replyText}")`, { timeout: 8000 }); } catch (_) { replyShown = false; }
        must(replyShown, 'M2 回复提交后时间线出现该条回复原文');
        must(await modalClosed(pd), 'M2 回复弹窗已关闭');
        must(await badgeIs(pd, '处理中'), 'M2 回复不改变状态（仍为处理中）');
        await shot(pd, 'm2-2-after-reply');

        // 只读账号在记录仍活跃（处理中）时：同一条记录上没有任何动作按钮、没有登记按钮（归档之后的只读断言在 S2，那时按钮本来就少，判别力弱）
        pv = await loginPage(browser, V.token);
        await openDeep(pv, incId);
        must((await pv.textContent('#incDMeta')).includes('处理中'), 'M2b 查看者打开的是仍在「处理中」的记录');
        must(await pv.locator('#incActionBar button').count() === 0, 'M2b 查看者：活跃记录上抽屉操作栏没有任何动作按钮（同一条记录，跟进人在 M2 看到了回复 / 转交）');
        must(await pv.locator('#incRegisterBtn').isHidden(), 'M2b 查看者：看不到「登记故障」按钮');
        // 历史异常台账（2026-12-11）：所有登录用户都有按钮，点击经鉴权接口下载，浏览器拿到的文件名是中文原名
        //   pv 此刻开着详情抽屉（遮罩盖住筛选栏），另开一个查看者页面测，不动 pv 的后续断言
        {
            const ph = await loginPage(browser, V.token);
            await ph.goto(`${BASE_URL}/Incident_Record.html`);
            await ph.waitForSelector('#incHistoryBtn', { state: 'visible', timeout: 10000 });
            must(await ph.locator('#incHistoryBtn').isVisible(), 'M2b 查看者：「历史异常台账」按钮可见');
            const [dl] = await Promise.all([ph.waitForEvent('download', { timeout: 15000 }), ph.click('#incHistoryBtn')]);
            const p = await dl.path();
            const size = p ? fs.statSync(p).size : 0;
            const want = fs.statSync(path.join(__dirname, '..', 'downloads', 'incident', '系统运营异常记录_截止261210.xlsx')).size;
            must(dl.suggestedFilename() === '系统运营异常记录_截止261210.xlsx' && size === want, `M2b 点「历史异常台账」下载到原名文件且大小一致（实得 ${dl.suggestedFilename()} / ${size}，应为 ${want}）`);
            await ph.close();
        }
        await shot(pv, 'm2b-viewer-active-readonly');

        // ═══ M3 建单人确认已解决 ═══
        console.log('\n── M3：建单人确认已解决 ──');
        await openDeep(pa, incId);
        const aBtns = await actionButtons(pa);
        must(aBtns.includes('确认已解决') && aBtns.includes('编辑') && aBtns.includes('作废') && !aBtns.includes('填原因'), `M3 建单人看到建单人一侧的动作（实得：${aBtns.join('、')}）`);
        await clickAction(pa, '确认已解决');
        const recVal = await pa.inputValue('#incFRec');
        must(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(recVal), `M3 恢复时间默认当前时刻（${recVal}）`);
        await shot(pa, 'm3-1-resolve-modal');
        await confirmModal(pa);
        must(await badgeIs(pa, '待填原因'), 'M3 徽章 = 待填原因');
        must((await pa.textContent('#incDBody')).includes('持续时长'), 'M3 详情含持续时长');
        await shot(pa, 'm3-2-await-cause');

        // ═══ M4 跟进人填原因 ═══
        console.log('\n── M4：跟进人填原因（服务器或硬件故障，具体对象必填）──');
        await openDeep(pd, incId);
        must((await actionButtons(pd)).includes('填原因'), 'M4 跟进人此刻能看到「填原因」');
        await clickAction(pd, '填原因');
        must(await pd.locator('#incCauseObjWrap').isHidden(), 'M4 未选类别时不显示「具体对象」');
        await pd.check('input[name="incCause"][value="program_defect"]');
        must(await pd.locator('#incCauseObjWrap').isHidden(), 'M4 选「程序缺陷」（无需具体对象）时仍不显示');
        await pd.check('input[name="incCause"][value="server_hardware"]');
        const objVisible = await pd.locator('#incCauseObjWrap').isVisible();
        const objHint = objVisible ? await pd.textContent('#incCauseObjWrap .u-hint') : '';
        must(objVisible && objHint.includes('哪台服务器'), `M4 选「服务器或硬件故障」后出现必填的具体对象输入框，提示语取自 meta（${objHint}）`);
        await pd.fill('#incFCauseNote', '数据库服务器磁盘阵列故障，导致连接池阻塞');
        await pd.fill('#incFCauseHandling', '更换故障磁盘并重建阵列，重启应用服务');
        await shot(pd, 'm4-1-fill-cause-modal');
        const failedResp = pd.waitForResponse((r) => r.url().includes('/actions/fill_cause'));
        await confirmModal(pd);          // 不填具体对象直接提交：前端不拦，后端拒绝
        const fr = await failedResp;
        expected400.push(fr.url());
        must(fr.status() === 400, `M4 未填具体对象：后端返回 400（实得 ${fr.status()}）`);
        let errShown = true;
        try { await pd.waitForFunction(() => { const e = document.querySelector('#incMErr'); return !!e && e.classList.contains('show') && e.textContent.includes('具体对象必填'); }, null, { timeout: 5000 }); } catch (_) { errShown = false; }
        must(errShown, 'M4 后端 message「具体对象必填」原样显示在弹窗内');
        must(await pd.locator('#incMConfirm').isEnabled(), 'M4 失败后提交按钮恢复可点');
        await shot(pd, 'm4-2-backend-error-inline');
        await pd.fill('#incFCauseObj', '10.0.0.21（数据库主机），第 3 块磁盘离线');
        await confirmModal(pd);
        must(await badgeIs(pd, '待确认'), 'M4 填全后徽章 = 待确认');
        const causeText = await pd.textContent('#incCauseSection');
        must(causeText.includes('服务器或硬件故障') && causeText.includes('10.0.0.21') && causeText.includes('磁盘阵列故障'), 'M4 详情「故障原因」块显示已填内容');
        await shot(pd, 'm4-3-await-confirm');

        // ═══ M5 建单人归档 ═══
        console.log('\n── M5：建单人归档 ──');
        await openDeep(pa, incId);
        must((await actionButtons(pa)).includes('归档'), 'M5 建单人看到「归档」');
        await clickAction(pa, '归档');
        await confirmModal(pa);
        must(await badgeIs(pa, '已归档'), 'M5 徽章 = 已归档');
        const aBtns2 = await actionButtons(pa);
        must(!aBtns2.includes('回复') && !aBtns2.includes('编辑') && aBtns2.includes('重新打开'), `M5 归档后只剩重新打开 / 作废（实得：${aBtns2.join('、')}）`);
        must(await pa.locator('#incNotifySection .u-notify-row').count() === 2 && (await pa.locator('#incNotifySection .u-nb-btn').count()) === 0, 'M5 已归档：通知区两行（跟进人、建单人）仍显示状态，但没有发送 / 重试 / 查询已读按钮');
        const labels = await pa.$$eval('#incTimelineSection .inc-tl-evt', (e) => e.map((x) => x.textContent.trim()));
        must(['登记', '回复', '确认已解决', '填原因', '归档'].every((l) => labels.includes(l)), `M5 时间线含全部步骤（${labels.join(' → ')}）`);
        await shot(pa, 'm5-1-archived');
        await pa.click('.inc-drawer-head .inc-close');
        const rowArchived = await pa.waitForFunction((c) => { const tr = Array.from(document.querySelectorAll('#incTbody tr')).find((r) => r.textContent.includes(c)); return !!tr && tr.querySelector('.u-status-badge').textContent.trim() === '已归档'; }, code, { timeout: 8000 }).then(() => true, () => false);
        must(rowArchived, 'M5 列表行徽章同步为已归档');

        // ═══ M6 提交期间弹窗不可关 + 动作成功后按筛选重查列表 ═══
        console.log('\n── M6：登记请求加延迟，提交中 Esc / 取消 / 右上角关闭 / 点遮罩都不关弹窗；作废后按「处理中」筛选重查列表 ──');
        const title2 = `${TAG}${SUFFIX} 延迟登记`;
        let postCount = 0;
        const m6Match = (u) => u.pathname === '/api/incidents';
        const m6Handler = async (route) => {
            if (route.request().method() === 'POST') { postCount++; await new Promise((r) => setTimeout(r, 2000)); }
            await route.continue();
        };
        await pa.route(m6Match, m6Handler);
        await pa.click('#incRegisterBtn');
        await pa.waitForSelector('#incModalOverlay.open');
        await pa.fill('#incFTitle', title2);
        await pa.fill('#incFPhen', '登记请求被延迟 2 秒，用来验证提交中不可关闭弹窗');
        await pa.check('input[name="incSys"][value="BMS"]');
        await pa.selectOption('#incFHandler', String(D.id));
        await confirmModal(pa);
        let busyShown = true;
        try { await pa.waitForFunction(() => document.querySelector('#incMConfirm').textContent.includes('提交中') && document.querySelector('#incMConfirm').disabled, null, { timeout: 3000 }); } catch (_) { busyShown = false; }
        must(busyShown, 'M6 提交中：确认按钮显示「提交中…」且不可点');
        await pa.keyboard.press('Escape');
        must(await pa.locator('#incModalOverlay.open').count() === 1, 'M6 提交中按 Esc：弹窗仍在');
        await pa.click('.inc-modal-foot [data-inc="close-modal"]');
        must(await pa.locator('#incModalOverlay.open').count() === 1, 'M6 提交中点「取消」：弹窗仍在');
        await pa.click('.inc-modal-head .inc-close');
        must(await pa.locator('#incModalOverlay.open').count() === 1, 'M6 提交中点右上角关闭：弹窗仍在');
        await pa.mouse.click(4, 4);
        must(await pa.locator('#incModalOverlay.open').count() === 1, 'M6 提交中点遮罩：弹窗仍在');
        const m6ok = await badgeIs(pa, '处理中', 12000);
        must(m6ok && await modalClosed(pa), 'M6 回包后登记成功：弹窗关闭、抽屉徽章 = 处理中');
        const cnt2 = await dbAll('SELECT COUNT(*) AS c FROM incidents WHERE title = ?', [title2]);
        must(cnt2[0].c === 1 && postCount === 1, `M6 只产生 1 条记录、只发出 1 个登记请求（记录 ${cnt2[0].c} 条，请求 ${postCount} 个）`);
        await pa.unroute(m6Match, m6Handler);
        // 作废后列表按当前筛选重查：筛选「处理中」时，作废的这条应从列表消失（只就地改一行会留在列表里显示「已作废」）
        await pa.click('.inc-drawer-head .inc-close');
        await pa.selectOption('#incFStatus', 'handling');
        const inListHandling = await pa.waitForFunction((t) => Array.from(document.querySelectorAll('#incTbody tr')).some((r) => r.textContent.includes(t)), title2, { timeout: 8000 }).then(() => true, () => false);
        must(inListHandling, 'M6 筛选「处理中」：列表里有刚登记的这条');
        await pa.click(`#incTbody tr:has-text("${title2}")`);
        await pa.waitForFunction(() => document.querySelector('#incDrawer.open') && !/加载中/.test(document.querySelector('#incDTitle').textContent), null, { timeout: 8000 });
        await clickAction(pa, '作废');
        await pa.fill('#incFReason', 'M6 验证作废后列表重查');
        await confirmModal(pa);
        must(await badgeIs(pa, '已作废'), 'M6 作废成功：抽屉徽章 = 已作废');
        const gone = await pa.waitForFunction((t) => !Array.from(document.querySelectorAll('#incTbody tr')).some((r) => r.textContent.includes(t)), title2, { timeout: 8000 }).then(() => true, () => false);
        must(gone, 'M6 作废后按「处理中」筛选重查列表：这条已从列表消失');
        await pa.selectOption('#incFStatus', '');
        await pa.click('.inc-drawer-head .inc-close');

        // ═══ M7 候选人接口慢 + 连点「登记故障」：只出现一个弹窗、只发一个登记请求 ═══
        console.log('\n── M7：候选人接口加延迟，连点两次「登记故障」──');
        const title3 = `${TAG}${SUFFIX} 连点登记`;
        let candN = 0, registerPosts = 0;
        const onReq = (rq) => { if (rq.method() === 'POST' && new URL(rq.url()).pathname === '/api/incidents') registerPosts++; };
        pa.on('request', onReq);
        const m7Match = (u) => u.pathname === '/api/incidents/handler-candidates';
        const m7Handler = async (route) => {
            candN++;
            await new Promise((r) => setTimeout(r, candN === 1 ? 800 : 2500));   // 第 1 个回包早到、第 2 个晚到：旧写法会先开一个、再被晚到的覆盖重开
            await route.continue();
        };
        await pa.route(m7Match, m7Handler);
        await pa.evaluate(() => {
            window.__incModalRenders = 0;
            new MutationObserver((ms) => { for (const m of ms) for (const n of m.addedNodes) if (n.nodeType === 1 && (n.id === 'incFTitle' || n.querySelector('#incFTitle'))) window.__incModalRenders++; })
                .observe(document.getElementById('incMBody'), { childList: true, subtree: true });
        });
        await pa.click('#incRegisterBtn');
        await pa.click('#incRegisterBtn');
        await pa.waitForSelector('#incModalOverlay.open', { timeout: 8000 });
        await pa.waitForTimeout(3200);         // 等第 2 个候选人回包也到
        must(candN === 2, `M7 两次点击各发了 1 个候选人请求（实得 ${candN}）`);
        must(await pa.evaluate(() => window.__incModalRenders) === 1, `M7 弹窗内容只渲染 1 次（晚到的回包被丢弃，实得 ${await pa.evaluate(() => window.__incModalRenders)}）`);
        await pa.fill('#incFTitle', title3);
        await pa.fill('#incFPhen', '连点登记');
        await pa.check('input[name="incSys"][value="BMS"]');
        await pa.selectOption('#incFHandler', String(D.id));
        await confirmModal(pa);
        must(await badgeIs(pa, '处理中') && await modalClosed(pa), 'M7 登记成功：弹窗关闭、抽屉徽章 = 处理中');
        const cnt3 = await dbAll('SELECT COUNT(*) AS c FROM incidents WHERE title = ?', [title3]);
        must(cnt3[0].c === 1 && registerPosts === 1, `M7 只产生 1 条记录、只发出 1 个登记请求（记录 ${cnt3[0].c} 条，请求 ${registerPosts} 个）`);
        pa.off('request', onReq);
        await pa.unroute(m7Match, m7Handler);
        await pa.click('.inc-drawer-head .inc-close');

        // ═══ S1 深链指向不存在的记录 ═══
        console.log('\n── S1：深链指向不存在的记录 ──');
        const ghostResp = pa.waitForResponse((r) => /\/api\/incidents\/99999999$/.test(r.url()));
        await pa.goto(`${BASE_URL}/Incident_Record.html?incident=99999999`);
        const gr = await ghostResp;
        expected400.push(gr.url());
        let ghostShown = true;
        try { await pa.waitForFunction(() => document.querySelector('#incDBody') && document.querySelector('#incDBody').textContent.includes('故障记录不存在'), null, { timeout: 5000 }); } catch (_) { ghostShown = false; }
        must(gr.status() === 404 && ghostShown, `S1 不存在的记录：抽屉显示后端 message「故障记录不存在」（HTTP ${gr.status()}）`);

        // ═══ S2 / S3 只读账号 ═══
        console.log('\n── S2/S3：只读账号 + 导航栏入口 ──');
        await openDeep(pv, incId);   // pv 在 M2b 已登录；这里重新打开同一条记录（此刻已归档）
        must(await pv.locator('#incActionBar button').count() === 0, 'S2 查看者：抽屉操作栏没有任何动作按钮');
        must(await pv.locator('#incRegisterBtn').isHidden(), 'S2 查看者：看不到「登记故障」按钮');
        must((await pv.textContent('#incDMeta')).includes('已归档'), 'S2 查看者仍能看到记录详情（只读）');
        must(await pv.locator('#incNotifySection .u-notify-row').count() === 2 && (await pv.locator('#incNotifySection .u-nb-btn').count()) === 0, 'S2 查看者：通知区两行状态可见，但没有任何通知按钮');
        await shot(pv, 's2-viewer-readonly');
        // S3：入口在顶部导航栏（不在头像菜单）。本页静态写好选中态；三种身份都要有，且头像菜单里没有
        for (const [who, p] of [['查看者', pv], ['管理员', pa], ['开发者', pd]]) {
            const navLinks = p.locator('.navbar .nav-right > a[href="/Incident_Record.html"]');
            must(await navLinks.count() === 1, `S3 ${who}：导航栏「故障记录」入口恰好 1 个（实得 ${await navLinks.count()}）`);
            must((await navLinks.textContent()).trim() === '故障记录', `S3 ${who}：入口文字 = 故障记录`);
            must(await navLinks.getAttribute('aria-current') === 'page' && (await navLinks.getAttribute('class')).includes('active'), `S3 ${who}：本页入口带选中态（active + aria-current）`);
            must(await navLinks.locator('svg').count() === 1 && await navLinks.locator('svg').getAttribute('aria-hidden') === 'true', `S3 ${who}：入口内恰好 1 个 svg 图标且 aria-hidden`);
            must(await p.locator('.dropdown a[href="/Incident_Record.html"]').count() === 0, `S3 ${who}：头像菜单里没有「故障记录」`);
            must(await p.locator('.navbar .nav-right > a[href="/Sys_Build.html"] + a[href="/Incident_Record.html"]').count() === 1, `S3 ${who}：入口紧跟在「项目管理」之后`);
        }
        await shot(pv, 's3-navbar-entry');

        // ═══ S3b 其他页面：app.js 动态注入的入口（该页导航没有静态入口）═══
        //   放在 S4 之前：统计中心页上的 console 报错也进 S4 的检查
        console.log('\n── S3b：其他页面的导航栏入口由 app.js 注入 ──');
        for (const [who, p] of [['查看者', pv], ['管理员', pa]]) {
            await p.goto(`${BASE_URL}/Statistics.html`);
            let injected = true;
            try { await p.waitForSelector('.navbar .nav-right > a[href="/Sys_Build.html"] + a[href="/Incident_Record.html"]', { timeout: 8000 }); } catch (_) { injected = false; }
            must(injected, `S3b ${who}：统计中心页导航栏出现「故障记录」，且紧跟在「项目管理」之后`);
            const link = p.locator('.navbar .nav-right > a[href="/Incident_Record.html"]');
            must(await link.count() === 1 && await link.locator('svg').count() === 1 && await link.locator('svg').getAttribute('aria-hidden') === 'true', `S3b ${who}：恰好 1 个入口，图标 svg 带 aria-hidden`);
            must(!(await link.getAttribute('class')).includes('active') && await link.getAttribute('aria-current') === null, `S3b ${who}：非本页不带选中态`);
            must(await p.locator('.dropdown a[href="/Incident_Record.html"]').count() === 0, `S3b ${who}：头像菜单里没有「故障记录」`);
        }
        await shot(pv, 's3b-injected-entry');

        // ═══ S4 console 干净 ═══
        console.log('\n── S4：console 无意外报错 ──');
        for (const [name, p] of [['管理员页', pa], ['跟进人页', pd], ['查看者页', pv]]) {
            const unexpected = p._consoleErrors.filter((e) => !(e.url && expected400.includes(e.url) && /status of (400|404)/.test(e.text)));
            must(unexpected.length === 0, `S4 ${name}无意外 console 报错（实得 ${unexpected.length}，原始 ${p._consoleErrors.length}${unexpected.length ? '：' + unexpected.map((e) => e.text).slice(0, 3).join(' | ') : ''}）`);
        }
    } finally {
        try { await browser.close(); } catch (e) { must(false, `浏览器关闭失败：${e && e.message}`); }
        const errs = await cleanup();
        for (const e of errs) must(false, '清理：' + e);
        try { removeTreeChecked(TMP_DIR); } catch (e) { must(false, `临时目录清理失败 ${TMP_DIR}：${e && e.message}`); }
    }
    try { await testEnv.teardown(); } catch (e) { must(false, `teardown（收掉自起实例）：${e && e.message}`); }

    console.log(`\n  合计 ${pass} PASS / ${fail} FAIL`);
    if (fail > 0) console.log('  ❌ 故障记录 Playwright 冒烟存在失败项');
    else console.log('  🎉 故障记录 Playwright 冒烟全部通过');
    testEnv.finish(fail > 0 ? 1 : 0);
}

main().catch(async (e) => {
    console.error('❌ 脚本执行异常:', e && e.stack || e);
    try { if (TMP_DIR) removeTreeChecked(TMP_DIR); } catch (_) { /* 已在报错路径，尽力清理 */ }
    try { await testEnv.teardown(); } catch (_) { /* 已在报错路径 */ }
    process.exit(1);
});

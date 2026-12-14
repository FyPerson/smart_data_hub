'use strict';
// Intended destination: wbs-server/scripts/lib/sysbuild-browser-suite.js.
// Test only the browser-facing contract; permissions/state machines remain in the API suite.
const assert = require('assert');
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const sqlite3 = require('sqlite3');
const { chromium } = require('playwright');
const stage8 = require('./sysbuild-browser-stage8');
const traceSetup = require('./sysbuild-browser-trace-setup');
const traceForms = require('./sysbuild-browser-trace-forms');
const traceConfirm = require('./sysbuild-browser-trace-confirm');
const step3 = require('./sysbuild-browser-step3');
const step4 = require('./sysbuild-browser-step4');
const step5 = require('./sysbuild-browser-step5');
const step6 = require('./sysbuild-browser-step6');
const step7 = require('./sysbuild-browser-step7');
const taskChain = require('./sysbuild-browser-task-chain');
const rec = require('./sysbuild-mut-record'); // C1c：机器基线输出，只在 SYSBUILD_MUT_RECORD=1 时给失败记录多带一个 errorName（target() 改写了 message，Playwright 的栈首行也不带类名，从栈里取不到类名）
// 只标记单个目标断言 / 等待；长场景其他位置失败不能冒作该变异的目标失败。
// R1–R6：内容包版本页「已提交」提示在原句后追加了引导句（sysbuild-packages.js statusHint），exact 匹配须取整句。
const PENDING_HINT = '本版已提交，确认人按固定版本与冻结附件作决定。点击下方或上方按钮打开正式确认签署页。';
const CLOSE_DRAIN_MS = 10000; // FB-2r Q13：关闭页面 / 上下文之前排空本页路由回调的上限（与 run 收尾的 10 秒同一量级）
const RAW_CLOSE_MS = 10000; // FB-2u H1（338）：底层 page.close / context.close 本身的期限；超时记一条 closeFailures 继续，不再等
const BROWSER_CLOSE_MS = 10000; // FB-2u H1：run 结束时 browser.close() 的期限；FB-2y（341 H2）起超时与被拒都记为独立失败（见 run 末尾），不再只记日志
const SETTLE_MS = 10000; // FB-2y：本体通过后「解除路由 + 等在途回调」的整体期限（每页的 unrouteAll 另各有同样的期限）
const SHOT_MS = 10000; // FB-2y（341 H1）：失败截图的期限（超时 / 被拒只记日志，不影响判定）
const DIAG_MS = 5000; // FB-2y：本体失败后诊断收集的期限（仅诊断）
const SETUP_MS = 15000; // FB-2y-br2 L9（用户 Q16 已追认）：开页前准备调用（newContext / addInitScript / newPage）各自的期限；超时 = 本例失败，newContext 超时另结束跑批
// FB-2u 风险段（338）：本文件里「每一处等待都有上限」，一个用例收尾的总时长上限由下列各段相加构成：
//   用例本体失败时的诊断收集 ≤ 5 秒（collectDiagnostic）；本体通过后的解除路由 + 等在途回调 ≤ 10 秒（settle，不含截图）；失败截图 ≤ SHOT_MS（10 秒，最多两次）；
//   关闭页面 / 上下文前的排空：对每个仍开着的跟踪页顺序各 ≤ CLOSE_DRAIN_MS（10 秒）；底层关闭 ≤ RAW_CLOSE_MS（10 秒）；整个跑批结束时 browser.close() ≤ BROWSER_CLOSE_MS（10 秒）。
//   也就是说 CLOSE_DRAIN_MS 只约束「某一页的一次排空」，不约束从首次解除路由到页面关闭的总时长；总时长 = 上面各段上限之和（N 个跟踪页的上下文关闭最多 N × 10 + 10 秒）。
//   边界（FB-2z-br，342 notes）：这些期限都靠 Node 侧 setTimeout 竞速，依赖事件循环继续运行——同步阻塞（长时间同步循环、同步 IO）会同时推迟 boundedStep 的计时器与同进程的 b3 看门狗，期限在阻塞结束后才触发。
// FB-2y（用户 Q15 = (b)）：收尾里所有对 Playwright 的等待（失败截图、每页 unrouteAll、页面 / 上下文 close、browser.close()）一律经 boundedStep（下面），
//   静态守卫 verify-sysbuild-static.js 的 S14 禁止在本文件里绕开它（boundedStep / stepOrThrow 回调之外不得出现 .screenshot( / .unrouteAll( / .unroute( / .close( / .newContext( / .newPage( / .addInitScript( 的调用，唯一登记例外见 S14 注释与 sql() 里的 db.close）。
const activePhases = new Map(); // 登记「当前阶段」：id → 阶段名；b3 自检的看门狗在挂住时读它，打印卡在哪个收尾阶段（FB-2y M5）
let phaseSeq = 0;
function enterPhase(name) { phaseSeq += 1; const id = phaseSeq; activePhases.set(id, name); return () => { activePhases.delete(id); }; }
function currentPhases() { return [...activePhases.values()]; }
// 把任意被抛 / 被拒绝的值安全地变成 Error（FB-2y 341 M1）。读 instanceof / toString 标签 / message / stack / name 都包在 try 里：
//   恶意对象（getter 抛错、Symbol.toStringTag getter 抛错）读不出来时返回「异常对象无法读取」（phase + 该说明），调用方的收尾因此继续。
//   Error 值转成 message / stack / name 的快照（见下面 normalizeError 前的说明）；非 Error 值转成「phase + 说明 + 值的文字」（说明缺省「用例抛出了非 Error 值」）。
function reprOf(x) {
    try {
        if (x === undefined) return 'undefined';
        if (x === null) return 'null';
        if (x === '') return '（空字符串）';
        if (typeof x === 'string') return JSON.stringify(x);
        return typeof x + ' ' + String(x);
    } catch (_) { return '（值无法转成文字）'; }
}
//   FB-2z-br（342 M1）：返回的是「快照」——只含 message / stack / name 三个稳定字符串的普通对象（不是原 Error 对象）。三个属性在第一次归一化时一次性读出并转成字符串，
//   此后汇总、日志、截图文字都只用这些值，不再回头读原对象（message getter 第一次返回字符串、第二次抛错的 Error 因此不会在报告路径上炸掉跑批）。
//   同一个 Error 对象（同一个拒绝值被 boundedStep 与调用方各归一化一次）再次归一化时返回同一份快照（WeakMap 记着），所以第一次快照之后不再回头读原对象。
//   （FB-2z-br2 LOW-1：「第一次快照需要读几次 message getter」随引擎版本而异——Node v24.11.1 上读 stack 会再触发一次，共 2 次；b3 自检 26 / 27 用运行时标定值断言「恰好等于」，不再写死次数。）
const errorSnapshots = new WeakMap();
function plainError(message) { const err = new Error(message); return { message: err.message, stack: String(err.stack), name: 'Error' }; }
function normalizeError(e, phase, nonErrorText) {
    try {
        if (e instanceof Error || Object.prototype.toString.call(e) === '[object Error]') {
            const cached = errorSnapshots.get(e);
            if (cached) return cached;
            const message = String(e.message); // 读不出来 / 转不成字符串就落到下面的 catch
            let stack = message;
            // 读 stack 在 Node 24 上可能再触发一次 message getter（栈首行按 message 生成）：这次读取抛错不影响已拿到的 message，stack 退回 message 文字（实测：自检 26 / 27）
            try { if (typeof e.stack === 'string') stack = e.stack; } catch (_) { /* stack 读不出来 */ }
            const snapshot = { message, stack, name: String(e.name) };
            errorSnapshots.set(e, snapshot);
            return snapshot;
        }
        return plainError((phase ? phase + ' ' : '') + (nonErrorText || '用例抛出了非 Error 值') + '：' + reprOf(e));
    } catch (_) { return plainError((phase || '') + '：异常对象无法读取'); }
}
function firstLineOf(x) { try { return String(x && x.message ? x.message : x).split('\n')[0]; } catch (_) { return '（无法读取）'; } }
// boundedStep(phase, fn, ms) → { state: 'done' | 'timeout' | 'rejected', value, error, raw }，自身永不抛、永不无限等（FB-2y，用户 Q15 = (b)）。
//   fn 同步抛 / 返回被拒的 Promise / 返回非 Promise 都归一；拒绝值是 null / undefined / '' / 恶意对象也归到 'rejected'，error 一律是带 phase 的 Error（经 normalizeError，读不出来时用「异常对象无法读取」）；
//   raw = 原始拒绝值（只在 rejected 时有；用它时自己再过 normalizeError）。超时用 Node 侧 setTimeout 竞速，结束后清计时器；超时之后 fn 的迟到结果（成功或拒绝）被吞掉，不产生未处理拒绝。
async function boundedStep(phase, fn, ms) {
    const leave = enterPhase(phase);
    let timer;
    try {
        const rejectedResult = (raw) => {
            let error;
            try { const base = normalizeError(raw, '[' + phase + ']', '被拒绝的值不是 Error'); error = new Error(phase + '：' + firstLineOf(base), { cause: base }); }
            catch (_) { error = new Error(phase + '：异常对象无法读取'); }
            return { state: 'rejected', value: undefined, error, raw };
        };
        // 先起计时器、再调 fn：嵌套的 boundedStep（外层期限 = 内层期限）时外层先到期，不会因为内层先超时、结果沿微任务回到外层而把外层抢成 done
        const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ state: 'timeout', value: undefined, error: new Error(phase + '：超时（' + (ms / 1000) + ' 秒）'), raw: undefined }), ms); });
        const work = new Promise((resolve) => {
            let started;
            try { started = Promise.resolve(fn()); } catch (e) { resolve(rejectedResult(e)); return; }
            started.then((value) => resolve({ state: 'done', value, error: null, raw: undefined }), (e) => resolve(rejectedResult(e)));
        });
        return await Promise.race([work, timeout]);
    } catch (e) {
        return { state: 'rejected', value: undefined, error: new Error(phase + '：收尾步骤内部异常'), raw: e };
    } finally { clearTimeout(timer); leave(); }
}
// 用例本体里需要 await 的 Playwright 动作（截证据图、解除路由）也走 boundedStep：不是 done 就把带阶段名的错误抛给用例（本体失败）。这样 S14 守卫不需要为用例本体开白名单。
async function stepOrThrow(phase, fn, ms = 15000) {
    const r = await boundedStep(phase, fn, ms);
    if (r.state !== 'done') throw r.error;
    return r.value;
}
async function target(id, task) {
    try { return await task(); }
    catch (error) { error.message = '[' + id + '] ' + error.message; throw error; }
}

const FRONT_MUTATIONS = [
    // #278（12-13）
    { id: 'creator-edit-hidden', file: 'sysbuild-work.js', from: "if (actions.creator_edit) dialog('编辑任务','creator-edit',[", to: "if (false) dialog('编辑任务','creator-edit',[", expect: '提出人编辑任务', expectFailure: '[creator-edit-button]' },
    { id: 'creator-edit-history-label', file: 'sysbuild-item-view.js', from: "const changeLabels = {title:'标题',planned_on:'计划完成日',body:'任务内容',created_by:'提出人'};", to: "const changeLabels = {title:'标题',planned_on:'计划完成日',created_by:'提出人'};", expect: '提出人编辑任务', expectFailure: '[creator-edit-history]' },
    { id: 'text-sink', file: 'sysbuild-ui.js', from: 'n.textContent = String(text);', to: 'n.innerHTML = String(text);', expect: '文字按原文显示', expectFailure: '[literal-text]' },
    { id: 'session-clear', file: 'sysbuild-ui.js', from: "if (e.key !== 'token' && e.key !== 'user' && e.key !== null) return;\n        clearSession();", to: "if (e.key !== 'token' && e.key !== 'user' && e.key !== null) return;\n        void 0;", expect: '换号清理', expectFailure: '[session-cleared]' },
    { id: 'request-session-guard', file: 'sysbuild-ui.js', from: 'if (!valid(c)) throw new StaleView();', to: 'if (false) throw new StaleView();', expect: '旧表单不能跨登录提交', expectFailure: 'account change must be rejected before issuing a write' },
    { id: 'form-repeat', file: 'sysbuild-ui.js', from: "if (busy || f.dataset.submitting === 'true' || f.dataset.expired === 'true' || !f.reportValidity()) return;", to: 'if (!f.reportValidity()) return;', expect: '重复提交', expectFailure: 'only the first submit may issue a POST' },
    { id: 'query-link', file: 'sysbuild-ui.js', from: "if (!location.hash && location.search) history.replaceState(null, '', location.pathname + '#' + location.search.slice(1));", to: 'if (false) history.replaceState(null, "", location.pathname);', expect: '旧链接遵守项目可见性', expectFailure: '[retired-link-access]' },
    { id: 'new-project-capability', file: 'sysbuild-page.js', from: 'if (data.actions && data.actions.create === true) ops.appendChild', to: 'if (true) ops.appendChild', expect: '只读账号的入口', expectFailure: '[readonly-create]' },
    { id: 'platform-nav', file: 'app.js', from: "projectLink.textContent = '项目管理';", to: "projectLink.textContent = '项目管理（开发中）';", expect: '平台导航入口', expectFailure: '[platform-nav]' },
    // 动态入口的图标：两行必须一起替换，只删第一行会让第二行对 null 取属性而抛错，入口插不进去，失败会落到 [platform-nav]。
    { id: 'platform-nav-icon', file: 'app.js', from: "projectLink.insertAdjacentHTML('afterbegin', SVG_ICONS.clipboard);\n        projectLink.firstElementChild.setAttribute('aria-hidden', 'true');", to: 'void 0;', expect: '平台导航入口', expectFailure: '[platform-nav-icon]' },
    // 去重判据失效：静态入口之外再插一份动态入口，项目管理页的平台导航里会有两个同名链接。
    { id: 'platform-nav-duplicate', file: 'app.js', from: `if (projectNav && !projectNav.querySelector('a[href="/Sys_Build.html"], a[href="Sys_Build.html"]')) {`, to: 'if (projectNav) {', expect: '平台导航入口', expectFailure: '[platform-nav-selected]' },
    { id: 'proxy-drop-evidence', file: 'sysbuild-ui.js', from: 'ids.push(result.attachment.id);', to: 'void result.attachment.id;', expect: 'C8 粘贴截图预览与弹窗生命周期', expectFailure: '[paste-staged-request-body]' }, // FB-2f T20：改指保存请求体里的附件编号断言（原先靠后面「弹窗关闭 / 出错」的竞速才判红）
    { id: 'dialog-generation', file: 'sysbuild-ui.js', from: ' && (c.dialog === undefined || c.dialog === state.dialog)', to: '', expect: '异步弹窗不串参与方', expectFailure: '晚到的旧请求不能覆盖最后选择的参与方' },
    { id: 'dialog-close-while-submitting', file: 'sysbuild-ui.js', from: 'if (closeButton) closeButton.disabled = true;', to: 'if (closeButton) closeButton.disabled = false;', expect: '提交中保留弹窗', expectFailure: '[dialog-close-disabled]' },
    { id: 'readonly-member-description', file: 'sysbuild-page.js', from: '当前账号不提供登记与维护权限。', to: '可以登记事实与个人意见。', expect: '只读账号的入口', expectFailure: '[readonly-description]' },
    { id: 'g0-snapshot-content', file: 'sysbuild-packages.js', from: 'text: values.text, material_version_ids:', to: "text: '', material_version_ids:", expect: '新建立项卡片保存与恢复', expectFailure: '[g0-saved-content]' },
    { id: 'g0-submit-version', file: 'sysbuild-packages.js', from: "'/package-versions/' + data.version.id + '/submit'", to: "'/package-versions/' + (data.version.id + 999999) + '/submit'", expect: '新建立项卡片保存与恢复', expectFailure: '[g0-submitted]' },
    { id: 'g0-pending-hint', file: 'sysbuild-packages.js', from: '本版已提交，确认人按固定版本与冻结附件作决定。', to: '如需提交，请先补齐需求方现任负责人及服务端列明的前置条件。', expect: '新建立项卡片保存与恢复', expectFailure: '[g0-submitted]' },
    { id: 'g0-unsaved-submit', file: 'sysbuild-packages.js', from: 'assertSavedDraft(); const openRevision = requireRevision(data.version.revision); await guardRevision', to: 'const openRevision = requireRevision(data.version.revision); await guardRevision', expect: '未保存立项内容阻止发起', expectFailure: '[g0-unsaved-submit]' },
    { id: 'package-unsaved-submit', file: 'sysbuild-packages.js', from: 'assertSavedDraft(); const openRevision = requireRevision(data.version.revision); await guardRevision', to: 'const openRevision = requireRevision(data.version.revision); await guardRevision', expect: '未保存草稿正文与材料阻止发起', expectFailure: '[package-unsaved-text]' },
    { id: 'package-unsaved-materials', file: 'sysbuild-packages.js', from: 'ids: Array.from(new Set(ids.map(Number))).sort((a, b) => a - b)', to: 'ids: []', expect: '未保存草稿正文与材料阻止发起', expectFailure: '[package-unsaved-materials]' },
    ...stage8.MUTATIONS,
    ...traceSetup.MUTATIONS,
    ...traceForms.MUTATIONS,
    ...traceConfirm.MUTATIONS,
    ...step4.MUTATIONS,
    ...step6.MUTATIONS,
    ...step7.MUTATIONS,
];
function cleanupArtifacts(dir) {
    const resolved = path.resolve(dir);
    if (path.dirname(resolved).toLowerCase() !== path.resolve(os.tmpdir()).toLowerCase() || !/^sysbuild-browser-/.test(path.basename(resolved))) throw new Error('Refuse artifact cleanup outside the private test directory');
    for (const name of fs.readdirSync(resolved)) {
        const item = path.join(resolved, name);
        const st = fs.lstatSync(item);
        if (!st.isFile() || st.isSymbolicLink()) throw new Error('Unexpected artifact type: ' + name);
        fs.unlinkSync(item);
    }
    fs.rmdirSync(resolved);
}

function sql(dbFile, statement, values) {
    return new Promise((resolve, reject) => {
        const db = new sqlite3.Database(dbFile, sqlite3.OPEN_READWRITE, (openError) => {
            if (openError) return reject(openError);
            db.all(statement, values || [], (err, rows) => db.close((closeError) => err || closeError ? reject(err || closeError) : resolve(rows))); /* S14-allow: sqlite3 的回调式 db.close，不是 Playwright，没有 await */
        });
    });
}
async function run(options) {
    activePhases.clear(); // FB-2y-br2 MED-2：阶段登记只属于本次 run——上一次 run 里没返回的步骤留下的登记不带进来（看门狗读到的阶段列表只含本次 run）。前提（FB-2y-br3 L-4）：同一进程内 run 串行、上一个 run 返回之后不再登记新阶段；并发 run 或上一个 run 的迟到步骤在这之后才登记，清不掉也不属于本次
    const { fx, env } = options;
    const publicDir = path.resolve(__dirname, '../../public');
    const out = fs.mkdtempSync(path.join(os.tmpdir(), 'sysbuild-browser-'));
    const suffix = crypto.randomBytes(6).toString('hex');
    const people = {};
    for (const role of ['pm', 'owner', 'delegate', 'member', 'outsider', 'admin', 'fixtureOwner', 'fixtureDelegate']) {
        const name = 'sbui_' + role + '_' + suffix;
        await sql(env.dbPath, 'INSERT INTO users (username, password, display_name, role, status) VALUES (?, ?, ?, ?, ?)', [name, 'test-only-not-a-login-password', name, role === 'admin' ? 'admin' : 'user', 'active']);
        const rows = await sql(env.dbPath, 'SELECT id, username, display_name, role FROM users WHERE username = ?', [name]);
        people[role] = rows[0];
    }
    // A read-only leader is configured by platform id, not by role. Only change the private instance copy.
    await sql(env.dbPath, "INSERT OR IGNORE INTO users (id, username, password, display_name, role, status) VALUES (6, ?, 'test-only', 'sbui_readonly', 'viewer', 'active')", ['sbui_ro_' + suffix]);
    await sql(env.dbPath, "UPDATE users SET status = 'active', role = 'viewer', display_name = 'sbui_readonly' WHERE id = 6", []);
    people.readonly = (await sql(env.dbPath, 'SELECT id, username, display_name, role FROM users WHERE id = 6'))[0];
    // 平台管理员按账号编号认（routes/sysbuild/rules.js 的名单：编号 1），上面新建的 people.admin 是名单外的普通 admin 角色账号。
    people.superAdmin = (await sql(env.dbPath, "SELECT id, username, display_name, role FROM users WHERE id = 1 AND role = 'admin' AND status = 'active'"))[0];
    assert.ok(people.superAdmin, '实例库里编号 1 应是 active 的 admin（平台管理员）');
    const tokens = new Map();
    async function token(person) {
        if (!tokens.has(person.id)) tokens.set(person.id, await fx.signAs(person.id));
        return tokens.get(person.id);
    }
    // FB-2z-s4a（347 H1 / H2，用户 12-07 裁定）：草稿保存、发起、立项通知三个写入口的页面所见凭据在接口侧改为必带。夹具里这些调用是「按页面那样操作」，
    //   这里的 api() 替它们按页面的读法补齐（取自「此刻」读接口：版本详情 version.revision、项目计划卡片 plan_digest、立项通知读面 package_version / auto_source；先以本人读、读不到再以平台管理员读，
    //   仍读不到补占位值，让请求照旧走到原有的 403 / 404 / 409 判定）。已带的字段不动。页面自己发出的请求不经这里。与接口套件 sysbuild-api-suite.js 的 bindLikePage 同一口径。
    //   使用边界（主会话 12-07 裁定）：已带的字段一律不动（含只写了 expected_source_revision 没写来源编号这类畸形组合）；「缺字段 → 400 / 凭据不符 → 409」的断言不得依赖本助手（由页面自己发请求或显式写字段）；
    //   不得用于「旧页面 / 过期凭据」类用例——这类用例显式带旧值，助手只补没写的字段、不覆盖显式写出的值。
    const PLACEHOLDER_BINDING = 'shim-placeholder-binding';
    const isPlainBody = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
    async function readBinding(person, route) {
        for (const who of [person, people.superAdmin]) {
            if (!who) continue;
            const res = await fetch(env.baseUrl + '/api/sysbuild' + route, { method: 'GET', headers: { Authorization: 'Bearer ' + await token(who) } });
            if (res.status === 200) return res.json();
        }
        return null;
    }
    async function bindLikePage(person, method, route, body) {
        const ver = /^\/package-versions\/(\d+)$/.exec(route);
        const sub = /^\/package-versions\/(\d+)\/submit$/.exec(route);
        const notify = /^\/projects\/(\d+)\/initiation\/notify$/.exec(route);
        if (method === 'PATCH' && ver && isPlainBody(body) && !Object.hasOwn(body, 'expected_revision')) {
            const view = await readBinding(person, route);
            return { ...body, expected_revision: (view && view.version && view.version.revision) || PLACEHOLDER_BINDING };
        }
        if (method === 'POST' && sub && (body === undefined || isPlainBody(body))) {
            const out = { ...(body || {}) };
            const view = await readBinding(person, route.replace(/\/submit$/, ''));
            if (!Object.hasOwn(out, 'expected_revision')) out.expected_revision = (view && view.version && view.version.revision) || PLACEHOLDER_BINDING;
            if (!Object.hasOwn(out, 'expected_plan_digest') && view && view.package && view.package.type === 'overall') {
                const mats = await readBinding(person, '/projects/' + view.package.project_id + '/materials');
                const card = ((mats && mats.cards) || []).find((c) => c.key === 'project-plan');
                out.expected_plan_digest = (card && card.plan_digest) || PLACEHOLDER_BINDING;
            }
            return out;
        }
        if (method === 'POST' && notify && (body === undefined || isPlainBody(body))) {
            const out = { ...(body || {}) };
            const needPkg = !Object.hasOwn(out, 'expected_package_version_id');
            const needSrc = !Object.hasOwn(out, 'expected_source_version_id') && !Object.hasOwn(out, 'expected_source_revision');
            if (!needPkg && !needSrc) return out;
            const state = await readBinding(person, '/projects/' + notify[1] + '/initiation/notifications');
            if (needPkg) {
                out.expected_package_version_id = state && state.package_version && (state.package_version.status === 'pending' || state.package_version.status === 'effective') ? state.package_version.id : null;
            }
            if (needSrc && out.expected_package_version_id === null) {
                const src = state && state.auto_source ? state.auto_source : null;
                out.expected_source_version_id = src ? src.version_id : null;
                if (src) out.expected_source_revision = src.revision;
            }
            return out;
        }
        return body;
    }
    async function api(person, method, route, rawBody, expected) {
        const body = await bindLikePage(person, method, route, rawBody);
        const headers = { Authorization: 'Bearer ' + await token(person) };
        const init = { method, headers };
        if (body !== undefined) { init.headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(body); }
        const res = await fetch(env.baseUrl + '/api/sysbuild' + route, init);
        const data = await res.json();
        assert.strictEqual(res.status, expected === undefined ? 200 : expected, method + ' ' + route + ': ' + JSON.stringify(data));
        return data;
    }
    async function project(name) {
        return (await api(people.pm, 'POST', '/projects', {
            system_name: name, build_type: 'inhouse', goal: '只供浏览器检查的项目目标',
            demand_parties: [{ name: '浏览器预置需求部门', leader_user_id: people.fixtureOwner.id, representative_user_id: people.fixtureDelegate.id }],
        }, 201)).project.id;
    }
    async function addMember(pid, person, partyId) {
        return api(people.pm, 'POST', '/projects/' + pid + '/members', { user_id: person.id, party_id: partyId || null }, 201);
    }
    async function assignParty(pid, side, name, owner, representative) {
        const route = '/projects/' + pid;
        const projectView = await api(people.pm, 'GET', route);
        const fixture = side === 'demand' && projectView.parties.find((party) => party.owner?.user_id === people.fixtureOwner.id);
        const rep = representative || (side === 'demand' ? people.fixtureDelegate : null);
        const userIds = { leader_user_id: owner.id, representative_user_id: rep?.id ?? null };
        let partyId;
        if (fixture) {
            partyId = fixture.id;
            await api(people.pm, 'PATCH', '/parties/' + partyId, { name });
            await api(people.pm, 'PUT', '/parties/' + partyId + '/people', {
                ...userIds, expected_appointment_id: fixture.owner.appointment_id, expected_delegation_id: fixture.delegate.delegation_id, reason: '浏览器测试指定人员',
            });
        } else if (side === 'dev') {
            // R3/R5：开发方只有「开发方负责人」一个角色，同一账号同时持有主责与签认代表身份（需求与计划确认由其签认）。
            partyId = (await api(people.pm, 'POST', route + '/parties', { side, name, responsible_user_id: owner.id }, 201)).party.id;
        } else {
            partyId = (await api(people.pm, 'POST', route + '/parties', { side, name, ...userIds }, 201)).party.id;
        }
        return (await api(people.pm, 'GET', route)).parties.find((party) => party.id === partyId);
    }
    async function fillDemand(page, name, owner = people.owner, representative = people.delegate) {
        const dialog = page.locator('#sbuiDialog');
        await dialog.locator('[name="demand_name"]').first().fill(name);
        await dialog.locator('[name="demand_leader_user_id"]').first().selectOption(String(owner.id));
        await dialog.locator('[name="demand_representative_user_id"]').first().selectOption(String(representative.id));
    }
    async function openStageCard(page, name) {
        const card = page.locator('.sbui-stage-card').filter({ has: page.getByRole('heading', { name, exact: true }) });
        await card.getByRole('link', { name: '查看卡片', exact: true }).click();
        const drawer = page.locator('.sbui-drawer');
        await drawer.getByRole('heading', { name, exact: true }).waitFor();
        return drawer;
    }
    // R1–R6：立项必须上传带可用附件的书面依据，「无书面依据」声明整体取消（服务端对 initiation-basis 的 not-applicable 恒返回 409）。
    //   夹具改为经接口上传带附件的立项依据版本（写法同 API 套件 sysbuild-api-suite-cards.js 的 upload(initNode, 'initiation-basis', { body, attachment_ids })）。
    async function stageAttachment(pid, filename = 'browser-basis.txt', content = '供浏览器检查的书面立项依据附件') {
        const data = new FormData();
        data.append('file', new Blob([content], { type: 'text/plain' }), filename);
        const staged = await fetch(env.baseUrl + '/api/sysbuild/projects/' + pid + '/attachments/stage', {
            method: 'POST', headers: { Authorization: 'Bearer ' + await token(people.pm) }, body: data,
        });
        const attachment = await staged.json();
        assert.strictEqual(staged.status, 200, JSON.stringify(attachment));
        return attachment.attachment.id;
    }
    async function addBasis(pid, body = '本浏览器夹具的书面立项依据说明', filename = 'browser-basis.txt') {
        const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const node = plan.nodes.find((n) => n.template_key === 'p_initiation');
        const attachmentId = await stageAttachment(pid, filename, body);
        return (await api(people.pm, 'POST', '/nodes/' + node.id + '/materials/initiation-basis/versions', { name: '立项依据', body, attachment_ids: [attachmentId] }, 201)).version;
    }
    // 立项确认包草稿：带附件的立项依据 + 草稿正文，并把该依据版本选入草稿（服务端提交前要求草稿选入合格的立项依据版本）。
    async function addInitiationDraft(pid, text = '浏览器夹具的立项确认正文') {
        const basis = await addBasis(pid);
        const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
        const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
        await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: { text, material_version_ids: [basis.id] } });
        return { pid, vid, basis, text };
    }
    // 提交立项确认包：返回版本号、依据版本与第一个确认任务（需先指定需求方，任务才有确认人）。
    async function submitInitiation(pid, text = '浏览器核对的立项全文_' + suffix) {
        const draft = await addInitiationDraft(pid, text);
        await api(people.pm, 'POST', '/package-versions/' + draft.vid + '/submit', {});
        const tasks = await api(people.pm, 'GET', '/package-versions/' + draft.vid + '/confirm-tasks');
        return { pid, vid: draft.vid, basis: draft.basis, task: tasks.tasks[0] };
    }
    async function uploadPairMaterial(pid, type = 'overall') {
        const p = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
        const node = p.nodes.find((n) => n.template_key === (type === 'overall' ? 'p_overall' : 'b_golive') && (type === 'overall' || n.is_golive_milestone));
        const data = new FormData();
        data.append('file', new Blob(['供浏览器检查的材料附件'], { type: 'text/plain' }), 'browser-basis.txt');
        const staged = await fetch(env.baseUrl + '/api/sysbuild/projects/' + pid + '/attachments/stage', {
            method: 'POST', headers: { Authorization: 'Bearer ' + await token(people.pm) }, body: data,
        });
        const attachment = await staged.json();
        assert.strictEqual(staged.status, 200, JSON.stringify(attachment));
        const key = type === 'overall' ? 'requirements-document' : 'acceptance-record';
        return (await api(people.pm, 'POST', '/nodes/' + node.id + '/materials/' + key + '/versions', { attachment_ids: [attachment.attachment.id] }, 201)).version;
    }
    async function preparePairVersion(pid, vid, type) {
        const saved = await api(people.pm, 'GET', '/package-versions/' + vid);
        const material = await uploadPairMaterial(pid, type);
        await api(people.pm, 'PATCH', '/package-versions/' + vid, { snapshot_json: { text: '该测试路径的版本正文', ...saved.snapshot_json, material_version_ids: [material.id] } });
        return material;
    }
    async function initiationDraft(page) {
        const pid = await project('未保存内容检查_' + suffix);
        await assignParty(pid, 'demand', '草稿检查需求方', people.owner, people.delegate);
        const pkg = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
        const vid = (await api(people.pm, 'POST', '/packages/' + pkg + '/versions', {}, 201)).version.id;
        const text = '已保存并待确认的立项范围';
        // R1–R6：立项必须带附件的书面依据（无书面依据声明已取消）。依据经接口上传；选入草稿与保存正文仍经真实界面：
        //   草稿页「本版明确引用的材料版本」勾选依据版本、填写正文、点「保存本版草稿」。
        const basis = await addBasis(pid);
        await visit(page, '#project=' + pid + '&tab=packages&version=' + vid);
        await page.getByLabel(/^本版确认正文/).fill(text);
        await page.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '立项依据 · v' + basis.version_no, exact: true }).check();
        await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
        await page.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
        return { pid, vid, text, basis };
    }
    const bundled = fs.existsSync(chromium.executablePath());
    const browser = await chromium.launch(bundled ? { headless: true } : { headless: true, channel: 'chrome' });
    console.log('浏览器：' + (bundled ? 'Playwright Chromium' : '本机 Chrome 通道') + ' ' + browser.version());
    let passed = 0;
    const failures = [];
    const errors = [];
    // FB-2y：整个跑批只关一次浏览器（主路径在写 results.json 之前关；异常退出路径在 finally 里补关）；两处都经 boundedStep，browser.close 的调用只在这个闭包里
    let browserClosed = false;
    //   FB-2z-br（Q18-2 = (s1)）：回调里受监控的调用只能直接 await / return / 作箭头表达式体，不能放在条件表达式里，所以写成两个 return await 分支（options.closeBrowserWrap 是自检专用的替换口）。
    const closeBrowser = () => { browserClosed = true; return boundedStep('关闭浏览器', async () => { if (options.closeBrowserWrap) return await options.closeBrowserWrap(() => browser.close()); return await browser.close(); }, BROWSER_CLOSE_MS); };
    let tracked = []; // 本用例经 pageFor 开出的全部页面的 { routeErrors, inflight }，每个用例开始时清空
    let sessionBroken = null; // FB-2u H1：某个上下文的底层 close 超时之后浏览器会话不可再用——记原因，run 在该用例收尾后结束这次跑批（后续用例未跑）
    // FB-2y-br2 L9（用户 Q16 已追认）：开页前的准备调用（newContext / addInitScript / newPage）也有期限（SETUP_MS）：超时或被拒 = 本例失败（带阶段名）；
    //   newContext 超时视为浏览器会话不可再用——记进 sessionBroken，run 在该用例收尾后按「跑批提前结束」结束并列出未跑用例（迟到才完成的上下文由最后的 browser.close() 一并回收）。
    //   准备中途失败时已建出的上下文经单一清理入口尽力关闭（不抛、最多等 RAW_CLOSE_MS；关闭超时或被拒都记 sessionBroken 并把原因附进抛出的错误文字，见 pageFor）。options.newContextWrap(realFn, callIndex) 是自检专用的替换口（正常运行不传）。
    let newContextCalls = 0;
    async function pageFor(person, mutation) {
        newContextCalls += 1;
        const callIndex = newContextCalls;
        // FB-2z-br（Q18-2 = (s1)）：同上，不放条件表达式里——两个 return await 分支（options.newContextWrap 是自检专用的替换口，正常运行不传）
        const ctxStep = await boundedStep('准备：新建浏览器上下文', async () => { if (typeof options.newContextWrap === 'function') return await options.newContextWrap(() => browser.newContext({ viewport: { width: 1440, height: 1000 } }), callIndex); return await browser.newContext({ viewport: { width: 1440, height: 1000 } }); }, SETUP_MS);
        if (ctxStep.state === 'timeout') sessionBroken = sessionBroken || '新建浏览器上下文超时（' + (SETUP_MS / 1000) + ' 秒），浏览器会话不可再用';
        if (ctxStep.state !== 'done') throw ctxStep.error;
        const context = ctxStep.value;
        const originalContextClose = context.close; // 准备失败清理用：包装安装之前的 close
        // FB-2z-br（342 M2）：上下文创建之后的全部初始化（登录态 / 观察脚本 / 新建页面 / 事件监听 / 路由与关闭包装 / 变异资源路由，都在 buildPage 里）共用这一个失败清理入口：
        //   任何一步抛错（含已进跟踪表之后的同步抛错，例如 closeWrap 同步抛）都先尽力关掉已建出的上下文——恢复成包装之前的 close，经 boundedStep（RAW_CLOSE_MS）关闭，不再经排空包装——再把准备首错抛给调用方。
        //   关闭超时：记 sessionBroken 并把「上下文关不掉」附进错误文字；关闭被拒：无法确认上下文已关，同样记 sessionBroken，并把阶段与原因附进错误文字（准备首错保留在前）。
        try {
            return await buildPage(context, person, mutation);
        } catch (setupError) {
            const base = normalizeError(setupError, '', '准备阶段抛出了非 Error 值');
            context.close = originalContextClose;
            const cleanup = await boundedStep('准备失败后关闭上下文', () => context.close(), RAW_CLOSE_MS);
            let suffix = '';
            if (cleanup.state === 'timeout') {
                sessionBroken = sessionBroken || '准备失败后上下文关闭超时（' + (RAW_CLOSE_MS / 1000) + ' 秒），浏览器会话不可再用';
                suffix = '；另：准备失败后上下文关闭也超时（' + (RAW_CLOSE_MS / 1000) + ' 秒），上下文关不掉';
            } else if (cleanup.state === 'rejected') {
                const closeReason = firstLineOf(normalizeError(cleanup.raw, '[准备失败后关闭上下文]', '被拒绝的值不是 Error'));
                sessionBroken = sessionBroken || '准备失败后上下文关闭被拒（' + closeReason + '），无法确认上下文已关，浏览器会话不可再用';
                suffix = '；另：准备失败后关闭上下文被拒：' + closeReason + '（无法确认上下文已关）';
            }
            if (!suffix) throw setupError;
            throw new Error(base.message + suffix, { cause: base });
        }
    }
    async function buildPage(context, person, mutation) {
        let page;
        // 准备步骤（每一步都带期限）
        {
            await stepOrThrow('准备：写入登录态', async () => context.addInitScript(({ bearer, user }) => { localStorage.setItem('token', bearer); localStorage.setItem('user', JSON.stringify(user)); }, { bearer: await token(person), user: person }), SETUP_MS);
            // Observe the public registration lifecycle without replacing clipboard dispatch or file collection.
            await stepOrThrow('准备：写入页面观察脚本', () => context.addInitScript(() => {
            let current;
            window.c8PasteStats = { registered: 0, unregistered: 0, reset: 0 };
            Object.defineProperty(window, 'UPaste', { configurable: true, get: () => current, set: (api) => {
                current = api;
                const register = api.register;
                const reset = api.resetSeq;
                api.register = function () {
                    window.c8PasteStats.registered += 1;
                    const dispose = register.apply(this, arguments);
                    return () => { window.c8PasteStats.unregistered += 1; return dispose(); };
                };
                api.resetSeq = function () { window.c8PasteStats.reset += 1; return reset.apply(this, arguments); };
            } });
            }), SETUP_MS);
            page = await stepOrThrow('准备：新建页面', () => context.newPage(), SETUP_MS);
        }
        page.on('pageerror', (e) => errors.push(e.message));
        page.on('dialog', async (dialog) => { errors.push('unexpected native dialog: ' + dialog.type()); await dialog.dismiss(); });
        // FB-2h M1（预筛）：用例里登记的路由回调抛错，Playwright 不会重抛（unrouteAll 的 wait 只等回调收完，回调异常从页面内部成为未处理的拒绝）。
        //   所以在这里统一包装 page.route：回调抛错先记进本用例的 routeErrors，包装层自己不再抛，不产生新的未处理拒绝；用例收尾（run 里）断言 routeErrors 为空。unroute(url, handler) 的第二参数按原回调换成包装后的回调。
        //   FB-2i B3（323）：①包装在任何路由登记之前装好（含下面的变异资源路由，没有漏网的裸路由）；②每个回调的执行 Promise 记进 inflight（用例自己先 unroute、回调之后才结束并抛错的情形，收尾也等得到）；
        //   ③回调抛出意外异常时记「方法 + 实际 URL + 原始错误」，并默认 route.abort()（不再 fallback()：fallback 会让本该被拦下的写请求继续打到后端）；已处理过的请求 abort 会抛，吞掉。
        //   FB-2r Q13（用户 12-05 裁定，替换 FB-2j 起的「关闭序号 / 出处 / 目标关闭类容忍」整套判定）：新规则 = 关闭前先排空本页路由回调；排空之后关闭不会再打断回调；任何路由回调异常都判红（run 收尾里 routeErrors 不再过滤）；
        //   外部先关页（CDP / window.close() / 崩溃）导致的回调异常也判红。实现：pageFor 返回的 page.close() / context.close() 被包装，调用底层 close 之前对将被关闭的每个仍开着的跟踪页做 unrouteAll({ behavior: 'wait' }) 并等 inflight 收完，
        //   上限 CLOSE_DRAIN_MS（10 秒，与 run 收尾同一量级）；超时 / 解除路由被拒 → 该页记一条 closeFailures（「[收尾] 关闭前排空路由超时」/「[收尾] 关闭前解除路由失败」，带仍在途的请求标签），**不抛**、继续调用底层 close，由 run 收尾并入用例结果判红；
        //   页面已被外部关闭的跳过排空；context.close() 覆盖该上下文里的全部跟踪页。
        //   边界（FB-2r2 LOW-5）：排空期间本页路由已被 unrouteAll 解除，最多 10 秒（CLOSE_DRAIN_MS）内这个正在关闭的页面新发出的请求不经过替身，也不经过用例自己登记的路由回调，直接打到后端；
        //   后果有两面：既可能多出直达后端的写入导致误红，也看不到原本会被路由回调拦下的「不该发出的请求」（观测缺口）。断言都在关闭之前完成，此时只剩迟到的定时器类请求，接受此边界；不改「先排空、后关闭」的顺序。已删除：关闭序号计数器、closeInitSeq / closedBeforeInitiate / closedByCase、seqAtThrow、fromOwnRoute（route 对象包装与错误登记）、closedKind、toleratedError、前任判定开关 SYSBUILD_B3_PREDECESSOR_JUDGMENT。
        const rawRoute = page.route.bind(page);
        const rawUnroute = page.unroute.bind(page);
        const wrappedHandlers = new Map();
        const routeErrors = [];
        const inflight = new Map(); // 在途回调的 Promise → 「方法 URL」（超时报错时列出仍在途的是哪几个请求）
        const closeFailures = []; // 关闭前排空失败（见上），run 收尾并入用例结果
        const myTracked = tracked;
        // FB-2u M1（338）：reportedRoute / reportedClose = 本页已写进报告的 routeErrors / closeFailures 条数；每次报告只取各页「之后新增」的，不再按展平数组的总条数切片（跨页顺序不同会漏报 / 重报）
        // FB-2z-br（342 M4）：reportedInflight = 本页已写进报告的在途回调（按回调 Promise 的身份）；最终取样只列「还没报过」的在途回调，排空超时那条报过的同一回调不重复，别的页或别的回调照列
        // FB-2z-br2（MED-3）：drainReported = 本页被「关闭前排空」那条 closeFailures 文字已带出名称的在途回调（只由排空标记，不由诊断 / 解除路由超时报告推进）；最终判定读「仍在途且不在 drainReported 里」的回调，不依赖任何游标
        const trackedItem = { page, context, routeErrors, inflight, closeFailures, reportedRoute: 0, reportedClose: 0, reportedInflight: new Set(), drainReported: new Set(), main: myTracked.length === 0 }; // 在包装与变异路由登记之前就进跟踪表
        myTracked.push(trackedItem); // 用例里另开的页面（办理人页、管理员页等）也算本用例：它们的回调异常与在途回调一并在收尾核对
        // FB-2y（Q15 = (b)）：每页的「解除路由 + 等在途回调」整体经 boundedStep（CLOSE_DRAIN_MS），不再自己写竞速；超时 / 被拒各记一条 closeFailures，文字与此前相同
        const drainRoutesBeforeClose = async (items) => {
            for (const t of items) {
                if (t.page.isClosed()) continue; // 外部先关的页：没有可排空的了（它的回调异常照样记进 routeErrors、判红）
                const stuckLabels = () => [...t.inflight.values()].join(' / ') || '（无）';
                const drained = await boundedStep('关闭前排空路由', async () => {
                    await t.page.unrouteAll({ behavior: 'wait' });
                    while (t.inflight.size) await Promise.allSettled([...t.inflight.keys()]);
                    return 'drained';
                }, CLOSE_DRAIN_MS);
                if (drained.state === 'timeout') t.closeFailures.push('[收尾] 关闭前排空路由超时（' + (CLOSE_DRAIN_MS / 1000) + ' 秒）：仍在途 ' + t.inflight.size + ' 个：' + stuckLabels());
                else if (drained.state === 'rejected') t.closeFailures.push('[收尾] 关闭前解除路由失败：' + firstLineOf(normalizeError(drained.raw, '[关闭前解除路由]', '被拒绝的值不是 Error')) + '；仍在途 ' + t.inflight.size + ' 个：' + stuckLabels());
                if (drained.state !== 'done') for (const p of t.inflight.keys()) { t.reportedInflight.add(p); t.drainReported.add(p); } // 342 M4：上面那条失败文字已带出这批在途回调的名称，标记为已报告（按回调身份）；FB-2z-br2：同时记进 drainReported（最终判定只认这一张表）
            }
        };
        // FB-2u H1（338）：底层 close 也有期限（RAW_CLOSE_MS）。超时 → 记一条「[收尾] 底层关闭超时」到 closeFailures、不抛、不再等；上下文的底层 close 超时还意味着浏览器会话不可再用，记进 sessionBroken，由 run 在该用例收尾后结束这次跑批。
        //   closeWrap 是自检专用的替换口（options.closeWrap(kind, rawFn)，kind = 'page' | 'context'；正常运行不传）：b3 自检用它造「永不完成 / 拒绝空值」的底层 close。
        const wrapRaw = (kind, fn) => (typeof options.closeWrap === 'function' ? options.closeWrap(kind, fn) : fn);
        const rawPageClose = wrapRaw('page', page.close.bind(page));
        const rawContextClose = wrapRaw('context', context.close.bind(context));
        //   FB-2y：底层 close 经 boundedStep；被拒时把原始拒绝值原样抛给调用方（与此前一致，由调用方——run 的主上下文关闭或用例自己——归类）。外面再套一层 enterPhase 登记「当前阶段」，
        //   看门狗（b3 自检）挂住时读它：即使有人把里面的 boundedStep 改成裸等待，阶段名仍是「底层关闭」。
        const closeWithLimit = async (kind, rawFn, args, owner) => {
            const phaseName = '底层关闭（' + (kind === 'context' ? '上下文' : '页面') + '）';
            const leave = enterPhase(phaseName);
            try {
                const r = await boundedStep(phaseName, () => rawFn(...args), RAW_CLOSE_MS);
                if (r.state === 'timeout') {
                    owner.closeFailures.push('[收尾] 底层关闭超时（' + (RAW_CLOSE_MS / 1000) + ' 秒）：' + (kind === 'context' ? '上下文' : '页面') + '的 close 没有返回，已不再等待');
                    if (kind === 'context') sessionBroken = sessionBroken || '上下文底层关闭超时（' + (RAW_CLOSE_MS / 1000) + ' 秒），浏览器会话不可再用';
                } else if (r.state === 'rejected') throw r.raw;
            } finally { leave(); }
        };
        page.close = async (...closeArgs) => { await drainRoutesBeforeClose([trackedItem]); return closeWithLimit('page', rawPageClose, closeArgs, trackedItem); };
        context.close = async (...closeArgs) => { const mine = myTracked.filter((t) => t.context === context); await drainRoutesBeforeClose(mine); return closeWithLimit('context', rawContextClose, closeArgs, mine[0] || trackedItem); };
        page.route = (url, handler, routeOptions) => {
            if (typeof handler !== 'function') return rawRoute(url, handler, routeOptions);
            let wrapped = wrappedHandlers.get(handler);
            if (!wrapped) {
                wrapped = (route, request) => {
                    const running = (async () => {
                        try { return await handler(route, request); }
                        catch (e) {
                            let method = '?'; let actualUrl = '?';
                            try { const req = request || route.request(); method = req.method(); actualUrl = req.url(); } catch (_) { /* 请求对象已不可读 */ }
                            // FB-2y（341 M1）：读异常对象的任何属性都可能再抛（getter / toStringTag），读不出来时记「异常对象无法读取」，不让包装层自己抛出未处理拒绝
                            let errorName; let message;
                            try { errorName = e && e.name ? String(e.name) : typeof e; } catch (_) { errorName = '（无法读取）'; }
                            try { message = e && e.message ? String(e.message) : String(e); } catch (_) { message = '异常对象无法读取'; }
                            routeErrors.push({ request: method + ' ' + actualUrl, errorName, message });
                            try { await route.abort(); } catch (_) { /* 回调抛错前已处理过该请求 */ }
                        }
                    })();
                    let label = '?';
                    try { const req = request || route.request(); label = req.method() + ' ' + req.url(); } catch (_) { /* 请求对象已不可读 */ }
                    inflight.set(running, label);
                    running.finally(() => inflight.delete(running));
                    return running;
                };
                wrappedHandlers.set(handler, wrapped);
            }
            return rawRoute(url, wrapped, routeOptions);
        };
        page.unroute = (url, handler) => rawUnroute(url, typeof handler === 'function' && wrappedHandlers.has(handler) ? wrappedHandlers.get(handler) : handler);
        if (mutation) {
            const source = fs.readFileSync(path.join(publicDir, 'assets/js', mutation.file), 'utf8').replace(/\r\n/g, '\n');
            assert.strictEqual(source.split(mutation.from).length - 1, 1, mutation.id + ' anchor must occur once');
            await page.route('**/assets/js/' + mutation.file + '*', (route) => route.fulfill({ status: 200, contentType: 'application/javascript; charset=utf-8', body: source.replace(mutation.from, options.control === true ? mutation.from : mutation.to) }));
        }
        return { page, context, routeErrors, inflight, closeFailures, item: trackedItem };
    }
    async function visit(page, suffixPath) {
        await page.goto(env.baseUrl + '/Sys_Build.html' + (suffixPath || ''), { waitUntil: 'domcontentloaded' });
        await page.locator('#sbuiView[aria-busy="false"]').waitFor({ timeout: 30000 });
        const invalidLinks = await page.locator('a[href*="=undefined"], a[href*="=null"]')
            .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
        assert.deepStrictEqual(invalidLinks, [], '页面链接含未定义参数：' + suffixPath);
    }
    async function contains(page, text) { await page.getByText(text, { exact: true }).first().waitFor({ timeout: 15000 }); }
    const cases = [
        ['未保存立项内容阻止发起', async (page) => {
            const { pid, vid, text } = await initiationDraft(page);
            // R2：立项阶段卡片不再有「进入确认草稿」（立项改由卡片抽屉「发送通知」发起）；已存在的立项草稿经「对方确认」页签查阅与编辑。
            await visit(page, '#project=' + pid + '&tab=packages');
            await page.getByRole('link', { name: '查看该版原文与任务', exact: true }).click();
            let submits = 0;
            page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/package-versions/' + vid + '/submit')) submits += 1; });
            const field = page.getByLabel(/^本版确认正文/);
            await field.fill('尚未保存的立项范围');
            await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
            await target('g0-unsaved-submit', () => contains(page, '有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。'));
            assert.strictEqual(submits, 0, '[g0-unsaved-submit] 未保存立项编辑不能发POST');
            assert.strictEqual(await field.inputValue(), '尚未保存的立项范围', '[g0-unsaved-submit] 拦截后保留输入');
            assert.strictEqual((await api(people.pm, 'GET', '/package-versions/' + vid)).snapshot_json.text, text, '[g0-unsaved-submit] 拦截后保存快照不变');
            await field.fill(text); // 恢复到保存值后可直接发起。
            await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
            await contains(page, PENDING_HINT);
            assert.strictEqual(submits, 1, '恢复保存值后只提交一次');
        }],
        ['未保存草稿正文与材料阻止发起', async (page) => {
            const { pid, vid, text, basis } = await initiationDraft(page);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const made = await api(people.pm, 'POST', '/nodes/' + plan.nodes[0].id + '/materials/draft-check/versions', { name: '待保存引用的材料', body: '供本版明确引用的原始材料' }, 201);
            await visit(page, '#project=' + pid + '&tab=packages');
            await page.getByRole('link', { name: '查看该版原文与任务', exact: true }).click();
            let submits = 0;
            page.on('request', (req) => { if (req.method() === 'POST' && req.url().endsWith('/package-versions/' + vid + '/submit')) submits += 1; });
            const field = page.getByLabel(/^本版确认正文/);
            await field.fill('尚未保存的包正文');
            await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
            await target('package-unsaved-text', () => contains(page, '有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。'));
            assert.strictEqual(submits, 0, '[package-unsaved-text] 未保存正文不能发POST');
            assert.strictEqual(await field.inputValue(), '尚未保存的包正文', '[package-unsaved-text] 拦截后保留正文');
            await field.fill(text);
            const checkbox = page.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '待保存引用的材料 · v1', exact: true });
            await checkbox.check();
            // 清掉第一次提示，第二次必须是材料改动本身触发的新提示。
            await page.evaluate(() => document.getElementById('sbuiNotice').replaceChildren());
            await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
            await target('package-unsaved-materials', () => contains(page, '有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。'));
            assert.strictEqual(submits, 0, '[package-unsaved-materials] 未保存材料勾选不能发POST');
            assert.strictEqual(await checkbox.isChecked(), true, '[package-unsaved-materials] 拦截保留勾选');
            await field.fill('明确保存后的包正文');
            await page.getByRole('button', { name: '保存本版草稿', exact: true }).click();
            await page.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
            const saved = await api(people.pm, 'GET', '/package-versions/' + vid);
            assert.strictEqual(saved.snapshot_json.text, '明确保存后的包正文');
            // 草稿保存时已选入书面立项依据（立项必带），本次再勾选的材料版本追加在其后。
            assert.deepStrictEqual(saved.snapshot_json.material_version_ids, [basis.id, made.version.id]);
            await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
            await page.getByRole('heading', { name: '立项与授权 v1 · 待确认', exact: true }).waitFor();
            assert.strictEqual(submits, 1, '显式保存后发起一次');
        }],
        ['平台导航入口', async (page) => {
            await page.goto(env.baseUrl + '/Dashboard.html', { waitUntil: 'domcontentloaded' });
            const nav = page.getByRole('navigation').getByRole('link', { name: '项目管理', exact: true });
            await target('platform-nav', () => nav.waitFor());
            assert.ok((await nav.getAttribute('href')).endsWith('/Sys_Build.html'), '[platform-nav] 项目管理入口须指向模块页面');
            // 动态入口：恰好一个图标，且对读屏隐藏（先断言个数，再读属性，避免 0 个时等到超时而丢掉目标标记）。
            assert.strictEqual(await nav.locator('svg').count(), 1, '[platform-nav-icon] 动态项目管理入口内须恰好一个 svg 图标');
            assert.strictEqual(await nav.locator('svg').first().getAttribute('aria-hidden'), 'true', '[platform-nav-icon] 图标须带 aria-hidden="true"');
            await nav.click();
            await page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
            // 项目管理页：静态入口。要守的性质是「adjustNavbarForRole() 在本页不会多插一份入口」，所以直接显式调用它再数，不依赖任何加载期信号：
            //   sysbuild-ui.js 的 init() 与 app.js 各有一条 checkAuth() 链，头像渲染不能区分入口是否已调整。
            //   显式调用之后：去重判据正确时，不论页面自己那次是否已发生，再调一次都不会多插；判据失效时，这一次调用必然多插（页面自己那次若也发生则更多）。
            //   先决条件必须先核对：adjustNavbarForRole 在 currentUser 为空时直接返回，那样变异会存活。标题出现说明 sysbuild-ui.js 的 checkAuth() 已完成，
            //   它与 app.js 共用顶层 let currentUser，所以此时 currentUser 已赋值；任一条不满足就判失败，不静默继续。
            //   先决条件用独立标记 [platform-nav-precondition]，不包进目标标记：变异运行里它若失败，应被判成「变异异常」，不能冒充目标断言把变异「判红」。
            const precondition = await page.evaluate(() => ({ fn: typeof adjustNavbarForRole === 'function', user: typeof currentUser !== 'undefined' && !!currentUser }));
            assert.ok(precondition.fn, '[platform-nav-precondition] 全局没有 adjustNavbarForRole 函数');
            assert.ok(precondition.user, '[platform-nav-precondition] 全局 currentUser 为空，adjustNavbarForRole 会直接返回');
            await target('platform-nav-selected', () => page.evaluate(() => { adjustNavbarForRole(); }));
            const platform = page.getByRole('navigation', { name: '平台导航', exact: true });
            const own = platform.getByRole('link', { name: '项目管理', exact: true });
            assert.strictEqual(await own.count(), 1, '[platform-nav-selected] 平台导航里「项目管理」链接须恰好一个，不得重复');
            assert.strictEqual(await own.getAttribute('aria-current'), 'page', '[platform-nav-selected] 项目管理页的入口须标 aria-current="page"');
            assert.strictEqual(await own.locator('svg').count(), 1, '[platform-nav-selected] 项目管理页的入口内须恰好一个 svg 图标');
        }],
        ['新建立项卡片保存与恢复', async (page) => {
            await visit(page);
            await page.getByRole('button', { name: '新建项目', exact: true }).click();
            await page.getByLabel(/^系统名称/).fill('浏览器新建_' + suffix);
            await page.getByLabel(/^建设方式/).selectOption('inhouse');
            await fillDemand(page, '新建流程需求方');
            await page.getByRole('button', { name: '保存', exact: true }).click();
            // R2：立项阶段合并为一张「立项依据与确认」卡片。
            await page.getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
            const url = new URL(page.url());
            const pid = Number(new URLSearchParams(url.hash.slice(1)).get('project'));
            const detail = await api(people.pm, 'GET', '/projects/' + pid);
            assert.ok(!detail.project.goal, 'v1.3 建档弹窗不再填写建设目标');
            assert.strictEqual(new URLSearchParams(url.hash.slice(1)).get('stage'), 'initiation');
            assert.strictEqual(detail.project.pm_user_id, people.pm.id);
            assert.strictEqual(detail.members.length, 3, 'PM 和两位指定人员即时加入');
            await page.reload({ waitUntil: 'domcontentloaded' });
            // 立项依据只能在抽屉里新建，且必须带书面附件（R2：无书面依据立项已禁用）。
            const drawer = await openStageCard(page, '立项依据与确认');
            await drawer.getByRole('button', { name: '新建立项依据', exact: true }).click();
            const basisDialog = page.locator('#sbuiDialog');
            await basisDialog.locator('[name="body"]').fill('书面立项依据的文字说明_' + suffix);
            await basisDialog.getByRole('button', { name: '保存立项依据', exact: true }).click();
            await basisDialog.getByText('立项必须上传至少一份书面立项依据附件，不允许无书面依据立项', { exact: true }).waitFor();
            await basisDialog.locator('[name="files"]').setInputFiles({ name: '立项签报.txt', mimeType: 'text/plain', buffer: Buffer.from('立项签报原件') });
            await basisDialog.getByRole('button', { name: '保存立项依据', exact: true }).click();
            await basisDialog.waitFor({ state: 'hidden' });
            await drawer.getByRole('heading', { name: '项目人员与立项通知', exact: true }).waitFor();
            const basisMaterial = (await api(people.pm, 'GET', '/projects/' + pid + '/materials')).materials.find((m) => m.material_key === 'initiation-basis');
            assert.strictEqual(basisMaterial.versions.length, 1);
            assert.strictEqual(basisMaterial.versions[0].attachments.length, 1, '立项依据版本带一份书面附件');
            await visit(page, '#project=' + pid + '&tab=members');
            await contains(page, '需求方 · 新建流程需求方');
            // 立项确认草稿：立项卡片不再提供「建立确认草稿」入口，草稿页仍可编辑已有草稿（对方确认页签 → 查看该版原文与任务）。
            const pkgId = (await api(people.pm, 'POST', '/projects/' + pid + '/packages', { type: 'initiation' }, 201)).package.id;
            await api(people.pm, 'POST', '/packages/' + pkgId + '/versions', {}, 201);
            await visit(page, '#project=' + pid + '&tab=packages');
            await page.getByRole('link', { name: '查看该版原文与任务', exact: true }).click();
            await page.getByLabel(/^本版确认正文/).waitFor();
            await page.getByRole('group', { name: /^本版明确引用的材料版本/ }).getByRole('checkbox', { name: '立项依据 · v1', exact: true }).check();
            await page.getByLabel(/^本版确认正文/).fill('这份逐字保存的立项范围用于本次G0确认_' + suffix);
            await Promise.all([
                page.waitForResponse((res) => res.request().method() === 'PATCH' && /\/package-versions\/\d+$/.test(new URL(res.url()).pathname)),
                page.getByRole('button', { name: '保存本版草稿', exact: true }).click(),
            ]);
            await page.locator('form[data-submitting="true"]').waitFor({ state: 'detached' });
            const packages = await api(people.pm, 'GET', '/projects/' + pid + '/packages');
            const version = packages.packages.find((p) => p.type === 'initiation').versions[0];
            const saved = await api(people.pm, 'GET', '/package-versions/' + version.id);
            assert.strictEqual(saved.snapshot_json.text, '这份逐字保存的立项范围用于本次G0确认_' + suffix, '[g0-saved-content] 保存必须包含本次正文');
            await page.getByRole('button', { name: '发起本版确认', exact: true }).click();
            await target('g0-submitted', () => contains(page, PENDING_HINT));
            await target('g0-submitted', () => page.getByRole('heading', { name: '立项与授权 v1 · 待确认', exact: true }).waitFor());
            const submitted = await api(people.pm, 'GET', '/package-versions/' + version.id);
            assert.strictEqual(submitted.version.status, 'pending', '[g0-submitted] 发起后版本须待确认');
            const tasks = await sql(env.dbPath, "SELECT r.id, r.required_member_id, r.status FROM sysbuild_confirm_tasks t JOIN sysbuild_confirm_task_revisions r ON r.task_id = t.id WHERE t.project_id = ? AND t.object_type = 'package_version' AND t.object_version_id = ?", [pid, version.id]);
            assert.strictEqual(tasks.length, 1, 'G0只向本次需求方负责人生成确认任务');
            assert.strictEqual(tasks[0].required_member_id, detail.parties[0].owner.member_id);
            assert.strictEqual(tasks[0].status, 'pending', '发起不等于代负责人确认');
            const confirmations = await sql(env.dbPath, 'SELECT id FROM sysbuild_confirmations WHERE task_revision_id = ?', [tasks[0].id]);
            assert.strictEqual(confirmations.length, 0);
            assert.strictEqual(await page.getByText('如需提交，请先补齐需求方现任负责人及服务端列明的前置条件。', { exact: true }).count(), 0);
            await page.evaluate(() => window.scrollTo(0, 0));
            await stepOrThrow('用例内截图 new-project.png', () => page.screenshot({ path: path.join(out, 'new-project.png'), fullPage: true }));
        }],
        ['文字按原文显示', async (page) => {
            const literal = '<img src=x onerror="window.sbuiXss=1">_' + suffix;
            const pid = await project(literal);
            await visit(page, '#project=' + pid);
            await target('literal-text', async () => {
                assert.strictEqual(await page.locator('#sysbuildApp img').count(), 0, '[literal-text] 用户原文不得生成HTML节点');
                assert.strictEqual(await page.evaluate(() => window.sbuiXss), undefined);
                await page.getByRole('heading', { name: literal, exact: true }).waitFor();
            });
        }],
        ['只读账号的入口', async (page) => {
            await visit(page, '');
            assert.strictEqual(await page.getByRole('button', { name: '新建项目', exact: true }).count(), 0, '[readonly-create] 只读账号不得出现建项入口');
            await page.getByRole('heading', { name: '全部项目', exact: true }).waitFor();
            // F18：有权看全部项目的账号恢复「我参与的 / 全部项目」切换（actions.list_all），当前处于「全部项目」
            await target('scope-switch-restored', async () => {
                assert.strictEqual(await page.getByRole('link', { name: '我参与的', exact: true }).count(), 1, '[scope-switch-restored] 有 list_all 能力的账号应有「我参与的」切换');
                assert.strictEqual(await page.locator('nav.sbui-scope-switch a[aria-current="page"]').innerText(), '全部项目', '[scope-switch-restored] 当前范围应标记为「全部项目」');
            });
            const pid = await project('只读成员说明_' + suffix);
            await addMember(pid, people.readonly);
            await visit(page, '#project=' + pid);
            await page.getByRole('link',{name:'项目记录',exact:true}).click();
            const description = await page.locator('.sbui-identity').innerText();
            await target('readonly-description', async () => {
                assert.ok(description.includes('当前账号不提供登记与维护权限。'), '[readonly-description] 身份说明必须消费只读能力');
                assert.ok(!description.includes('登记事实与个人意见'));
            });
        }, 'readonly'],
        ['建档直接指定多个部门与开发方领导', async (page) => {
            await visit(page, '#new=1');
            const dialog = page.locator('#sbuiDialog');
            await dialog.locator('[name="system_name"]').fill('直接建档人员检查_' + suffix);
            await dialog.locator('[name="build_type"]').selectOption('procurement');
            await fillDemand(page, '甲需求部门');
            await dialog.getByRole('button', { name: '再添加一个需求部门', exact: true }).click();
            await dialog.locator('[name="demand_name"]').nth(1).fill('乙需求部门');
            await dialog.locator('[name="demand_leader_user_id"]').nth(1).selectOption(String(people.member.id));
            const secondRepresentative = dialog.locator('[name="demand_representative_user_id"]').nth(1);
            await secondRepresentative.selectOption(String(people.member.id));
            await dialog.locator('[name="dev_name"]').fill('开发侧');
            // R3：开发方统一为「开发方负责人 + 开发人员（可多名）」，不再有开发方领导 / 代表两个下拉。
            await dialog.locator('[name="dev_responsible_user_id"]').selectOption(String(people.fixtureOwner.id));
            const save = dialog.getByRole('button', { name: '保存', exact: true });
            await save.click();
            await dialog.getByText('领导与负责人须由不同账号担任', { exact: true }).waitFor();
            assert.strictEqual(await dialog.locator('[name="demand_name"]').nth(1).inputValue(), '乙需求部门');
            assert.strictEqual(await dialog.locator('[name="dev_responsible_user_id"]').inputValue(), String(people.fixtureOwner.id));
            await secondRepresentative.selectOption(String(people.outsider.id));
            await save.click();
            await page.getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
            const pid = Number(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project'));
            const snapshot = await api(people.pm, 'GET', '/projects/' + pid);
            // 开发方负责人同时是该方的主责人与签认代表（owner / delegate 同一账号），见 API 套件 R5「开发方负责人同时持有开发方签认代表身份」。
            assert.deepStrictEqual(snapshot.parties.map((party) => [party.name, party.owner.user_id, party.delegate?.user_id ?? null]), [
                ['甲需求部门', people.owner.id, people.delegate.id],
                ['乙需求部门', people.member.id, people.outsider.id],
                ['开发侧', people.fixtureOwner.id, people.fixtureOwner.id],
            ]);
        }],
        ['直接指定人员生效与历史', async (page) => {
            const pid = await project('直接指定人员_' + suffix);
            const party = await assignParty(pid, 'demand', '测试需求部门', people.owner, people.delegate);
            await visit(page, '#project=' + pid + '&tab=members');
            await contains(page, people.owner.display_name);
            await page.getByRole('button', { name: '指定或更换人员', exact: true }).click();
            await page.locator('#sbuiDialog select[name="leader_user_id"]').selectOption(String(people.member.id));
            await page.locator('#sbuiDialog textarea[name="reason"]').fill('浏览器检查：人员轮换');
            await page.locator('#sbuiDialog').getByRole('button', { name: '保存人员', exact: true }).click();
            await target('direct-people-saved', async () => {
                const former = page.getByRole('row').filter({ has: page.getByRole('cell', { name: '领导任职 #' + party.owner.appointment_id, exact: true }) });
                await former.getByRole('cell', { name: '已结束', exact: true }).waitFor();
                const detail = await api(people.pm, 'GET', '/projects/' + pid);
                const changed = detail.parties.find((row) => row.id === party.id);
                assert.strictEqual(changed.owner.user_id, people.member.id);
                assert.strictEqual(changed.delegate.user_id, people.delegate.id);
                assert.notStrictEqual(changed.delegate.delegation_id, party.delegate.delegation_id);
            });
        }],
        ['开发方负责人任职与授权合成一行', async (page) => {
            // 用户 12-14：同一人的开发方负责人任职与授权合成一行，操作只留「结束负责人任职」；换过人的历史每次任职一行。
            const pid = await project('开发方一行显示_' + suffix);
            await assignParty(pid, 'dev', '一行显示开发方', people.member);
            const before = (await api(people.pm, 'GET', '/projects/' + pid)).parties.find((row) => row.side === 'dev');
            await api(people.pm, 'PUT', '/parties/' + before.id + '/people', {
                leader_user_id: people.outsider.id, representative_user_id: people.outsider.id,
                expected_appointment_id: before.owner.appointment_id, expected_delegation_id: before.delegate.delegation_id, reason: '浏览器检查：更换开发方负责人',
            });
            const after = (await api(people.pm, 'GET', '/projects/' + pid)).parties.find((row) => row.side === 'dev');
            await visit(page, '#project=' + pid + '&tab=members');
            const panel = page.locator('section.sbui-panel').filter({ has: page.getByRole('heading', { name: '开发方 · 一行显示开发方', exact: true }) });
            const rows = panel.locator('table').first().locator('tbody tr');
            await rows.first().waitFor();
            assert.deepStrictEqual(await rows.locator('td:first-child').allTextContents(),
                ['开发方负责人 #' + before.owner.appointment_id, '开发方负责人 #' + after.owner.appointment_id]);
            const former = rows.filter({ has: page.getByRole('cell', { name: '开发方负责人 #' + before.owner.appointment_id, exact: true }) });
            await former.getByRole('cell', { name: '已结束', exact: true }).waitFor();
            const current = rows.filter({ has: page.getByRole('cell', { name: '开发方负责人 #' + after.owner.appointment_id, exact: true }) });
            await current.getByRole('cell', { name: people.outsider.display_name, exact: true }).waitFor();
            assert.strictEqual(await current.getByRole('button', { name: '结束负责人任职', exact: true }).count(), 1);
            assert.strictEqual(await panel.getByRole('button', { name: '撤销负责人资格', exact: true }).count(), 0);
            assert.strictEqual(await panel.getByText('开发方负责人授权', { exact: false }).count(), 0);
        }],
        ['旧链接遵守项目可见性', async (page) => {
            const pid = await project('旧链接访问检查_' + suffix);
            await visit(page, '?project=' + pid + '&invitation=1');
            await target('retired-link-access', async () => {
                assert.ok(!(await page.locator('#sbuiView').textContent()).includes('只供浏览器检查的项目目标'));
                assert.strictEqual(await page.getByRole('button', { name: /本人接受/ }).count(), 0);
                await addMember(pid, people.outsider);
                await visit(page, '?project=' + pid + '&invitation=1');
                await page.getByRole('heading', { name: '我在本项目中的身份', exact: true }).waitFor();
            });
        }, 'outsider'],
        ['换号清理', async (page) => {
            const pid = await project('换号前档案_' + suffix);
            await visit(page, '#project=' + pid);
            await page.evaluate(() => window.dispatchEvent(new StorageEvent('storage', { key: 'token', newValue: 'a-new-account-token' })));
            await target('session-cleared', async () => {
                await page.getByRole('heading', { name: '登录身份已变化', exact: true }).waitFor();
                assert.ok(!(await page.locator('#sbuiView').innerText()).includes('换号前档案_' + suffix));
                assert.strictEqual(await page.locator('#sbuiDialogContent').innerText(), '');
            });
        }],
        ['旧表单不能跨登录提交', async (page) => {
            const pid = await project('旧表单_' + suffix);
            await visit(page, '#project=' + pid);
            await page.getByText('更多', { exact: true }).click();
            await page.getByRole('button', { name: '修改基本信息', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.getByLabel(/^系统名称/).fill('不得跨身份保存');
            await page.evaluate((projectId) => {
                const original = window.fetch;
                window.sbuiWriteAttempts = 0;
                window.fetch = function (url, init) {
                    if (init && init.method === 'PATCH' && String(url).endsWith('/api/sysbuild/projects/' + projectId)) window.sbuiWriteAttempts += 1;
                    return original.apply(this, arguments);
                };
            }, pid);
            await page.evaluate(() => localStorage.setItem('token', 'changed-without-a-storage-event'));
            await dialog.getByRole('button', { name: '保存', exact: true }).click();
            await page.getByRole('heading', { name: '登录身份已变化', exact: true }).waitFor();
            assert.strictEqual(await page.evaluate(() => window.sbuiWriteAttempts), 0, 'account change must be rejected before issuing a write');
        }],
        ['重复提交', async (page) => {
            await visit(page, '#new=1');
            await page.getByLabel(/^系统名称/).fill('重复提交_' + suffix);
            await page.getByLabel(/^建设方式/).selectOption('inhouse');
            await fillDemand(page, '重复提交测试需求方');
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            let writes = 0;
            await page.route('**/api/sysbuild/projects', async (route) => {
                if (route.request().method() !== 'POST') return route.continue();
                writes += 1;
                await held;
                return route.continue();
            });
            const firstWrite = page.waitForRequest((req) => req.method() === 'POST' && req.url().endsWith('/api/sysbuild/projects'));
            await page.locator('#sbuiDialog form').evaluate((f) => { f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); f.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
            await firstWrite;
            release();
            await page.getByRole('heading', { name: '立项依据与确认', exact: true }).waitFor();
            assert.strictEqual(writes, 1, 'only the first submit may issue a POST');
            await stepOrThrow('用例内解除路由 projects', () => page.unroute('**/api/sysbuild/projects'));
        }],
        ['异步弹窗不串参与方', async (page) => {
            const pid = await project('弹窗意图_' + suffix);
            const firstParty = await assignParty(pid, 'demand', '先点击的部门', people.owner, people.delegate);
            const lastParty = await assignParty(pid, 'demand', '最后点击的部门', people.member, people.outsider);
            await visit(page, '#project=' + pid + '&tab=members');
            const firstPanel = page.locator('section.sbui-panel').filter({ has: page.getByRole('heading', { name: '需求方 · 先点击的部门', exact: true }) });
            const lastPanel = page.locator('section.sbui-panel').filter({ has: page.getByRole('heading', { name: '需求方 · 最后点击的部门', exact: true }) });
            const firstButton = firstPanel.getByRole('button', { name: '指定或更换人员', exact: true });
            let release; let seen = 0;
            const held = new Promise((resolve) => { release = resolve; });
            await page.route('**/api/users/active', async (route) => { seen += 1; if (seen === 1) await held; return route.continue(); });
            try {
                const requested = page.waitForRequest((r) => r.url().endsWith('/api/users/active'));
                await firstButton.click(); await requested;
                await lastPanel.getByRole('button', { name: '指定或更换人员', exact: true }).click();
                await page.locator('#sbuiDialog[open]').waitFor();
                const leader = page.locator('#sbuiDialog select[name="leader_user_id"]');
                assert.strictEqual(await leader.inputValue(), String(lastParty.owner.user_id));
                release();
                const firstHandle = await firstButton.elementHandle();
                await page.waitForFunction((n) => n && !n.disabled, firstHandle);
                assert.strictEqual(await leader.inputValue(), String(lastParty.owner.user_id), '晚到的旧请求不能覆盖最后选择的参与方');
                assert.notStrictEqual(firstParty.id, lastParty.id);
            } finally { release(); await stepOrThrow('用例内解除路由 users/active', () => page.unroute('**/api/users/active')); }
        }],
        ['提交中保留弹窗', async (page) => {
            const pid = await project('弹窗提交_' + suffix);
            await visit(page, '#project=' + pid);
            await page.getByText('更多', { exact: true }).click();
            await page.getByRole('button', { name: '修改基本信息', exact: true }).click();
            const dialog = page.locator('#sbuiDialog');
            await dialog.getByLabel(/^建设目标/).fill('提交完成后才可关闭，保留明确结果');
            let release;
            const held = new Promise((resolve) => { release = resolve; });
            await page.route('**/api/sysbuild/projects/' + pid, async (route) => { if (route.request().method() === 'PATCH') await held; return route.continue(); });
            try {
                const requested = page.waitForRequest((r) => r.method() === 'PATCH' && r.url().endsWith('/api/sysbuild/projects/' + pid));
                await dialog.getByRole('button', { name: '保存', exact: true }).click(); await requested;
                await target('dialog-close-disabled', async () => {
                    assert.strictEqual(await dialog.getByRole('button', { name: '关闭', exact: true }).isDisabled(), true, '[dialog-close-disabled] 提交在途必须禁用关闭');
                    await page.keyboard.press('Escape');
                    assert.strictEqual(await dialog.evaluate((d) => d.open), true, '在途提交不能被 Escape 误关');
                });
            } finally { release(); }
            await dialog.waitFor({ state: 'hidden' });
            assert.strictEqual((await api(people.pm, 'GET', '/projects/' + pid)).project.goal, '提交完成后才可关闭，保留明确结果');
            await stepOrThrow('用例内解除路由 projects/pid', () => page.unroute('**/api/sysbuild/projects/' + pid));
        }],
        ['B3.2 既有阶段页材料卡操作', async (page) => {
            const pid = await project('阶段卡片操作_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const range = plan.nodes.find((node) => node.template_key === 'p_overall');
            await visit(page, '#project=' + pid + '&tab=plan&node=' + range.id);
            const named = (name) => page.locator('section.sbui-panel').filter({ has: page.getByRole('heading', { name, exact: true }) }).last();
            const dialog = page.locator('#sbuiDialog');
            // R2：「需求文档」改为阶段页上的紧凑卡片（待传原始需求 / 文档已齐备…），上传在卡片抽屉里完成。
            const doc = named('需求文档');
            await doc.getByText('待传原始需求', { exact: true }).waitFor();
            assert.strictEqual(await doc.getByRole('button', { name: '标为不适用', exact: true }).count(), 0);
            const drawer = await openStageCard(page, '需求文档');
            assert.strictEqual(await drawer.getByRole('button', { name: '标为不适用', exact: true }).count(), 0, '需求文档卡抽屉里同样不提供标为不适用');
            await drawer.getByRole('button', { name: '上传完整需求文档', exact: true }).click();
            await dialog.locator('[name="files"]').setInputFiles({ name: '需求文档.txt', mimeType: 'text/plain', buffer: Buffer.from('阶段卡片上传的需求文档') });
            await dialog.getByRole('button', { name: '保存候选材料版本', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            await visit(page, '#project=' + pid + '&tab=plan&node=' + range.id);
            await named('需求文档').getByText('文档已齐备', { exact: true }).waitFor();
            // 用户 12-14：自建按钮放在必做事项标题行右侧，不再作为一格与必做卡片平行摆放；点按钮不展开 / 收起必做事项（399 L-2）。
            const mustFold = page.locator('details.sbui-must-fold');
            const createCard = mustFold.locator(':scope > summary').getByRole('button', { name: '＋ 自建必做材料', exact: true });
            assert.strictEqual(await createCard.count(), 1);
            assert.strictEqual(await page.locator('.sbui-stage-cards button', { hasText: '自建必做材料' }).count(), 0);
            const foldOpen = await mustFold.evaluate((el) => el.open);
            await createCard.click();
            await dialog.locator('[name="name"]').waitFor();
            assert.strictEqual(await mustFold.evaluate((el) => el.open), foldOpen, '点自建按钮不应展开或收起必做事项');
            await dialog.locator('[name="name"]').fill('部门自建材料卡');
            await dialog.getByRole('button', { name: '建立卡片', exact: true }).click();
            const custom = named('部门自建材料卡');
            await custom.getByRole('button', { name: '标为不适用', exact: true }).click();
            await dialog.locator('[name="reason"]').fill('此次范围确认不涉及该部门配套材料');
            await dialog.getByRole('button', { name: '标为不适用', exact: true }).click();
            await custom.getByText('不适用', { exact: true }).waitFor();
            const state = await api(people.pm, 'GET', '/projects/' + pid + '/materials');
            assert.strictEqual(state.cards.find((card) => card.name === '部门自建材料卡').complete, true);
        }],
        // #278（12-13）：提出人在任务从未被 PM 处理过之前，在抽屉里「编辑任务」改标题和描述；操作历史显示改前改后
        ['提出人编辑任务', async (page) => {
            const pid = await project('提出人编辑_' + suffix);
            const plan = await api(people.pm, 'GET', '/projects/' + pid + '/plan');
            const dev = plan.nodes.find((node) => node.template_key === 'b_dev');
            if (dev.status === 'not_started') await api(people.pm, 'POST', '/nodes/' + dev.id + '/start', {});
            const created = (await api(people.pm, 'POST', '/nodes/' + dev.id + '/tasks', { title: '浏览器提出的任务', body: '原始描述' }, 201)).task;
            await visit(page, '#project=' + pid + '&tab=plan&work_task=' + created.id);
            const dialog = page.locator('#sbuiDialog');
            await target('creator-edit-button', () => page.getByRole('button', { name: '编辑任务', exact: true }).click({ timeout: 15000 }));
            assert.strictEqual(await dialog.locator('[name="title"]').inputValue(), '浏览器提出的任务', '[creator-edit-prefill] 标题预填原值');
            assert.strictEqual(await dialog.locator('textarea[name="body"]').inputValue(), '原始描述', '[creator-edit-prefill] 描述预填原值');
            await dialog.locator('[name="title"]').fill('浏览器改后的标题');
            await dialog.locator('textarea[name="body"]').fill('改后的描述');
            await dialog.getByRole('button', { name: '编辑任务', exact: true }).click();
            await dialog.waitFor({ state: 'hidden' });
            await target('creator-edit-history', async () => {
                await page.getByRole('heading', { name: '浏览器改后的标题', exact: true }).waitFor();
                const saved = (await api(people.pm, 'GET', '/tasks/' + created.id)).task;
                assert.strictEqual(saved.body, '改后的描述');
                assert.strictEqual(saved.history[0].event_type, 'work_task_creator_edited');
                await page.getByText('操作历史（2）', { exact: true }).click(); // 历史默认折叠
                await contains(page, '提出人编辑');
                await contains(page, '标题 浏览器提出的任务 → 浏览器改后的标题 · 任务内容 原始描述 → 改后的描述');
            });
        }],
        ['新内容区窄宽不溢出', async (page) => {
            await page.setViewportSize({ width: 390, height: 844 });
            await visit(page, '');
            await page.getByRole('heading', { name: '我的项目', exact: true }).waitFor();
            assert.strictEqual(await page.locator('#sysbuildApp').evaluate((n) => n.scrollWidth > n.clientWidth + 1), false);
        }],
    ];
    const shared = { people, api, project, addMember, assignParty, fillDemand, pageFor, visit, contains, env, sql, suffix, options, out, token, target, PENDING_HINT, stageAttachment, addBasis, addInitiationDraft, submitInitiation, openStageCard, uploadPairMaterial, preparePairVersion };
    cases.unshift(...taskChain.defineCases(shared));
    cases.push(...stage8.defineCases(shared));
    for (const module of [traceSetup, traceForms, traceConfirm, step3, step4, step5, step6, step7]) cases.push(...module.defineCases(shared));
    try {
        const selectedName = options.caseName || (options.mutation && options.mutation.expect);
        const selectedNames = Array.isArray(options.caseNames) ? options.caseNames : (selectedName ? [selectedName] : null); // FB-2u：caseNames 只给自检用（一次跑多个指定用例，核对「会话不可用后后续用例未跑」）
        const selected = selectedNames ? selectedNames.map((n) => cases.filter(([name]) => name === n)).flat() : cases;
        assert.ok(selected.length, 'non-empty selected browser cases');
        if (selectedNames) assert.strictEqual(selected.length, selectedNames.length, '目标浏览器场景必须唯一');
        let aborted = null; // FB-2u H1：浏览器会话不可再用时结束跑批的原因
        const notRun = []; // 因此没有跑的用例名
        // FB-2z-br2（MED-4）：判定对账——每个被选中的用例必须恰好落在「通过 / 用例级失败 / 未跑」三类之一；循环里任何一条出口（continue / 提前返回）漏记，写 results.json 之前会对不上，追加独立失败
        const passedNames = new Set();
        const caseFailedNames = new Set();
        for (const [name, task, who] of selected) {
            if (aborted) { notRun.push(name); continue; }
            tracked = [];
            let page; let context;
            try { ({ page, context } = await pageFor(people[who || 'pm'], options.mutation)); }
            catch (setupError) {
                // FB-2y-br2 L9（用户 Q16 已追认）：开页前的准备调用超时 / 被拒 = 本例失败（带阶段名），不再无限等或让整个跑批抛出；newContext 超时已在 pageFor 里记 sessionBroken，下面按「跑批提前结束」处理。
                //   FB-2z-br（342 M2）：上下文建出之后的任何准备失败（含页已进跟踪表之后的同步抛错）都已在 pageFor 的单一清理入口里关过上下文（关不掉 / 被拒时已记 sessionBroken 并附进错误文字），这里不再另做清理
                const setupFailure = normalizeError(setupError, '[准备]', '准备阶段抛出了非 Error 值');
                const setupText = '[准备] 开页失败：' + firstLineOf(setupFailure);
                failures.push({ name, error: setupText, stack: setupText, screenshot: null });
                caseFailedNames.add(name);
                console.log('  ✗ ' + name + ': ' + setupText);
                if (sessionBroken && !aborted) aborted = sessionBroken;
                continue;
            }
            const caseTracked = tracked; // FB-2j M2（327）：本用例的跟踪表（同一个数组对象，用例里另开的页面继续 push 进来）；收尾与超时之后的工作只持有它，不再读可被下一用例重置的 tracked
            const errorsBefore = errors.length;
            let pageErrorCursor = errorsBefore; // FB-2z-br（342 H1）：页面错误按「自 errorsBefore 以来、尚未报告」取，含最终关闭期间新增的；早取的（settle 里的提前断言）推进游标，不重复
            const routeErrorText = (e) => e.request + ' · ' + e.errorName + ': ' + e.message;
            const messageOf = (x) => (x && x.message ? String(x.message) : String(x));
            // FB-2h T10 / M1：用例本体通过之后先 unrouteAll({ behavior: 'wait' }) 等在途的路由回调收完；回调里抛的错由 pageFor 的 page.route 包装记进 routeErrors，
            //   这里断言 routeErrors 为空，不空就按「[收尾] 路由回调异常」把该用例记为失败（通过的用例不吞异常，也不会因回调异常变成进程级未处理拒绝）。
            //   FB-2i B3：同一个 10 秒上限内依次做 unrouteAll('wait') → 等 pageFor 记下的全部在途回调（含用例自己先 unroute 之后才结束的）→ 再查 routeErrors。
            //   页面错误的核对放在收尾之后（回调里的页面错误也算本用例）。
            //   FB-2q M3（335）：主上下文 context.close() 的结果也算本用例的结果——关闭失败记为「[收尾] 主上下文关闭失败」，关闭结果明确之后才 passed += 1 并打印 ✓；本体已失败时附进原消息。
            //   解除路由逐页 allSettled 收集失败（unrouteFailures），不因一页拒绝跳过后面的在途与已记异常检查；用例本体抛错（phase === 'task'）时有限等待（collectDiagnostic，5 秒上限）后把仍在途 / 已记录的回调异常附进报告——仅诊断。
            //   FB-2r Q13：规则 = 关闭前先排空本页路由回调（pageFor 里的 page.close / context.close 包装）；排空之后关闭不会再打断回调；任何路由回调异常都判红（这里 routeErrors 不过滤）；外部先关页导致的回调异常也判红；
            //   关闭前排空超时 / 解除路由被拒记在各页的 closeFailures，一并判红（含收尾最后那次 context.close() 里发生的）。
            //   FB-2u（338）：H1 每一处等待都有上限（底层 close、解除路由）；H2 本体是否「进入过 catch」用独立布尔 bodyFailed 记，不再用 failure 的真假判断，非 Error 的拒绝值转成带阶段说明的 Error；
            //   M1 closeFailures / routeErrors 按页记已报告的条数（takeRoute / takeClose），最终关闭结束后再收一次新增的，各出现一次。
            let phase = 'task';
            let failure = null;
            let bodyFailed = false; // FB-2u H2：本体 / 收尾（try 块）进入过 catch——不看 failure 的真假（用例可能抛出 null / undefined / ''）
            let diagnostic = '';
            //   FB-2y（341 M1）：错误归类统一走模块级 normalizeError（读任何属性都有兜底，读不出来记「异常对象无法读取」），本体 catch、主上下文关闭 catch、boundedStep 共用；这里只留一个读 message 的壳
            const asError = (x, stage) => normalizeError(x, stage, '用例抛出了非 Error 值');
            const takeRoute = () => caseTracked.flatMap((t) => { const fresh = t.routeErrors.slice(t.reportedRoute); t.reportedRoute = t.routeErrors.length; return fresh; });
            const takeClose = () => caseTracked.flatMap((t) => { const fresh = t.closeFailures.slice(t.reportedClose); t.reportedClose = t.closeFailures.length; return fresh; });
            const takePageErrors = () => { const fresh = errors.slice(pageErrorCursor); pageErrorCursor = errors.length; return fresh; };
            // 在途回调（342 M4）：按页、按回调身份（Promise）取「还没报告过」的，取走即标记已报告；各处（诊断 / 解除路由超时报告 / 最终取样）都经它列出，同一回调只出现一次
            const takeInflight = () => caseTracked.flatMap((t) => { const fresh = [...t.inflight].filter(([p]) => !t.reportedInflight.has(p)); for (const [p] of fresh) t.reportedInflight.add(p); return fresh.map(([, label]) => label); });
            // 本例解除路由失败（settle 阶段逐页收集）与诊断阶段的解除路由拒绝 / 未完成（342 M3），各自带「已报告条数」游标
            const unrouteFailures = [];
            let unrouteReported = 0;
            const takeUnroute = () => { const fresh = unrouteFailures.slice(unrouteReported); unrouteReported = unrouteFailures.length; return fresh; };
            const diagUnroute = [];
            let diagUnrouteReported = 0;
            const takeDiagUnroute = () => { const fresh = diagUnroute.slice(diagUnrouteReported); diagUnrouteReported = diagUnroute.length; return fresh; };
            // FB-2y：诊断收集整体与每页的 unrouteAll 都经 boundedStep（DIAG_MS）；诊断只是附注，超时 / 被拒不改判定（本体已经失败），只在附注里写明
            //   FB-2z-br（342 M3）：每页诊断解除路由的结果逐页保存（pending / done / rejected / timeout），整体收集结束或到期后，拒绝与未完成的页面都记进 diagUnroute 并附进诊断，不再丢弃——
            //   否则「诊断里某页第一次被拒、关闭前重试成功」时那次拒绝会从报告里消失。
            const collectDiagnostic = async () => {
                const diagStates = new Map();
                const gathered = await boundedStep('失败诊断收集', async () => {
                    const openTracked = caseTracked.filter((t) => !t.page.isClosed());
                    openTracked.forEach((t) => diagStates.set(t, { state: 'pending', reason: '' }));
                    await Promise.all(openTracked.map(async (t) => {
                        const r = await boundedStep('诊断解除路由（第 ' + (caseTracked.indexOf(t) + 1) + ' 个页面）', () => t.page.unrouteAll({ behavior: 'wait' }), DIAG_MS);
                        diagStates.set(t, { state: r.state, reason: r.state === 'rejected' ? firstLineOf(normalizeError(r.raw, '[诊断解除路由]', '被拒绝的值不是 Error')) : '' });
                    }));
                    while (caseTracked.some((t) => t.inflight.size)) await Promise.allSettled(caseTracked.flatMap((t) => [...t.inflight.keys()]));
                }, DIAG_MS);
                for (const [t, s] of diagStates) {
                    const label = '第 ' + (caseTracked.indexOf(t) + 1) + ' 个页面';
                    if (s.state === 'rejected') diagUnroute.push('[诊断] 解除路由被拒：' + label + '：' + s.reason);
                    else if (s.state === 'pending' || s.state === 'timeout') diagUnroute.push('[诊断] 解除路由期限内没有结束：' + label);
                }
                const stuckList = takeInflight();
                const recorded = takeRoute().map(routeErrorText);
                const closing = takeClose();
                const diagUnrouteNotes = takeDiagUnroute();
                const gatherNote = gathered.state === 'done' ? '' : '；[诊断] 收集' + (gathered.state === 'timeout' ? '超时（' + (DIAG_MS / 1000) + ' 秒）' : '被拒：' + firstLineOf(gathered.error));
                return stuckList.length || recorded.length || closing.length || diagUnrouteNotes.length ? '；[诊断] 用例本体失败时仍在途的路由回调 ' + stuckList.length + ' 个：' + (stuckList.join(' / ') || '（无）') + '；已记录的回调异常 ' + recorded.length + ' 个：' + (recorded.join(' / ') || '（无）') + (closing.length ? '；' + closing.join(' / ') : '') + (diagUnrouteNotes.length ? '；' + diagUnrouteNotes.join(' / ') : '') + gatherNote : gatherNote;
            };
            // FB-2z-br（用户 Q18-1 = (b)）证据来源清单：本例收尾里**能被读取**的每一类证据登记一项（名字 + 读函数 + 取函数）。
            //   FB-2z-br3（MED-2 b）：判定的另一个输入不在清单里——本体与收尾（含收尾超时那条 throw）抛出的异常经 bodyFailed 判红（`await task(page)` 所在 try 的 catch 第一句 `bodyFailed = true` 是唯一写入，S15 ⑧ 钉住声明与写入位置）；
            //   收尾超时那条 throw 的行为侧由 b3 自检 30（收尾超时、随后最终关闭排空成功）守。takeRoute / settleProblems 等提前取走的部分保留，作用统一为「提前首错 + 截图，不影响判定」。
            //   FB-2z-br2（MED-3，结构性改法）：最终判定（主上下文关闭与最终取样之后）调用的是每项的 read——读「自本例开始以来的全部证据」，**不推进任何游标**，所以早先某处多取一次、
            //   或有人在收尾里加一个吞掉证据的 take，都不会让判定读到「空」；take 保留旧的游标语义，只服务于报告去重（早取的断言拿首错、本体已失败时附加的是「尚未报过」的新增证据）。
            //   S15 只钉 passed 判定用的那一份（read 函数体不得调用 take* / 动游标 / 动 reported*）；游标定义只钉 takeRoute / takeClose / takePageErrors 这 3 个，其余游标（reportedRoute / reportedClose / reportedInflight / unrouteReported / diagUnrouteReported 等）属报告去重残余，不影响判定；fb2r 只覆盖 reportedRoute（组 6）、reportedClose（组 5）。
//   「诊断解除路由」这一项在最终判定时恒为空：诊断只在本体失败（phase === 'task' 的 catch）时才跑，那时 bodyFailed 早已为真、用例本来就判红；保留这一项是为了让「每类证据一项」的约定统一，也防将来诊断被挪到本体通过的路径上。
            //   新增一类证据来源 = 在这里加一项（read 与 take 都要写）；静态守卫 S15 核清单内容（删一项、改名都判红）、passed += 1 全文件恰一处且条件全等登记原文、pageFor 里往未登记的数组 push 判红。
            let mainCloseNote = []; // 主上下文关闭结果（被拒 / 超时）；关闭结束后赋值（read 不清空；take 取走即清空，仅供报告去重）
            const evidenceSources = [
                { name: '主上下文关闭结果', read: () => mainCloseNote, take: () => { const notes = mainCloseNote; mainCloseNote = []; return notes; } },
                { name: '关闭失败', read: () => caseTracked.flatMap((t) => t.closeFailures), take: () => takeClose() },
                { name: '路由回调异常', read: () => { const all = caseTracked.flatMap((t) => t.routeErrors).map(routeErrorText); return all.length ? ['[收尾] 路由回调异常（最终关闭期间新增）：' + all.join(' / ')] : []; }, take: () => { const late = takeRoute().map(routeErrorText); return late.length ? ['[收尾] 路由回调异常（最终关闭期间新增）：' + late.join(' / ')] : []; } },
                { name: '解除路由失败', read: () => (unrouteFailures.length ? ['[收尾] 解除路由失败：' + unrouteFailures.join(' / ')] : []), take: () => { const fresh = takeUnroute(); return fresh.length ? ['[收尾] 解除路由失败：' + fresh.join(' / ')] : []; } },
                { name: '诊断解除路由', read: () => diagUnroute, take: () => takeDiagUnroute() },
                { name: '页面错误', read: () => { const all = errors.slice(errorsBefore); return all.length ? ['[收尾] 页面错误：' + all.join(' / ')] : []; }, take: () => { const fresh = takePageErrors(); return fresh.length ? ['[收尾] 页面错误：' + fresh.join(' / ')] : []; } },
                { name: '仍在途回调', read: () => { const all = caseTracked.flatMap((t) => [...t.inflight].filter(([p]) => !t.drainReported.has(p)).map(([, label]) => label)); return all.length ? ['[收尾] 最终取样时仍有 ' + all.length + ' 个路由回调在期限内没有结束：' + all.join(' / ')] : []; }, take: () => { const fresh = takeInflight(); return fresh.length ? ['[收尾] 最终取样时仍有 ' + fresh.length + ' 个路由回调在期限内没有结束：' + fresh.join(' / ')] : []; } },
            ];
            try {
                await task(page);
                phase = 'settle';
                // FB-2q M3：逐页收集 unrouteAll 的失败（unrouteFailures 在用例级声明，最终判定也读它——FB-2z-br）
                const unrouteText = () => (unrouteFailures.length ? '；[收尾] 解除路由失败：' + unrouteFailures.join(' / ') : '');
                // FB-2y（341 M2）：每页的 unrouteAll 各自经 boundedStep 并单独登记状态（pending / done / rejected / timeout），整体（解除路由 + 等在途回调）再经一层 boundedStep（SETTLE_MS）。
                //   整体期限届满时按登记的状态汇总：「已知拒绝」（某页明确拒绝了，哪怕另一页还在等）进 unrouteFailures，「期限内没有结束的页面」写进超时报告，
                //   再带上仍在途的回调与请求（数量 + 名称）。预筛二-E LOW-5 / FB-2j M2：本用例开出的每个页面（办理人页、管理员页等）并行解除，已关闭的页面跳过。
                const pageLabel = (t) => '第 ' + (caseTracked.indexOf(t) + 1) + ' 个页面';
                const unrouteStates = new Map();
                const leaveSettle = enterPhase('收尾：解除路由并等在途回调');
                let settled;
                try {
                    settled = await boundedStep('解除路由并等在途回调', async () => {
                        const openTracked = caseTracked.filter((t) => !t.page.isClosed());
                        openTracked.forEach((t) => unrouteStates.set(t, { state: 'pending', reason: '' }));
                        await Promise.all(openTracked.map(async (t) => {
                            const r = await boundedStep('解除路由（' + pageLabel(t) + '）', () => t.page.unrouteAll({ behavior: 'wait' }), SETTLE_MS);
                            unrouteStates.set(t, { state: r.state, reason: r.state === 'rejected' ? firstLineOf(normalizeError(r.raw, '[解除路由]', '被拒绝的值不是 Error')) : '' });
                        }));
                        while (caseTracked.some((t) => t.inflight.size)) await Promise.allSettled(caseTracked.flatMap((t) => [...t.inflight.keys()]));
                    }, SETTLE_MS);
                } finally { leaveSettle(); }
                for (const [t, s] of unrouteStates) if (s.state === 'rejected') unrouteFailures.push(pageLabel(t) + '：' + s.reason);
                const unfinished = [...unrouteStates].filter(([, s]) => s.state === 'pending' || s.state === 'timeout').map(([t]) => pageLabel(t)); // 某页自己的期限到了（timeout）也算「期限内没有结束」，不管整体那一层有没有同时到期
                if (settled.state !== 'done' || unfinished.length) {
                    // 预筛 L3：超时报错带出仍在途的回调（方法 URL）与此前已记下的回调异常，不只说「没收完」
                    const stuck = takeInflight(); // 342 M4：写进这条报告的在途回调标记为已报告（按回调身份），最终取样不再重复列
                    const recorded = takeRoute().map(routeErrorText); // FB-2u M1：写进这条报告的就标记为已报告，最终关闭之后不重复出现
                    const head = settled.state === 'rejected' ? '解除路由并等在途回调被拒：' + firstLineOf(settled.error) : (SETTLE_MS / 1000) + ' 秒内没有收完在途的路由回调';
                    const settleText = '[收尾] 路由回调异常：' + head + '；仍在途 ' + stuck.length + ' 个：' + (stuck.join(' / ') || '（无）') + '；已记录的回调异常 ' + recorded.length + ' 个：' + (recorded.join(' / ') || '（无）')
                        + '；期限内没有结束的解除路由页面 ' + unfinished.length + ' 个：' + (unfinished.join(' / ') || '（无）') + unrouteText();
                    takeUnroute(); // 解除路由失败已写进上面这条报告：标记为已报告
                    throw new Error(settleText);
                }
                // FB-2z-br3（预筛两问）：下面这段（takeRoute / takeClose / settleProblems / 提前页面错误）对通过与否已冗余——最终判定读证据清单的 read，不读这里取走的游标；
                //   保留它们是为了「提前首错 + 截图」（收尾 throw 使失败截图在主上下文关闭之前进行、首错消息与栈更早落定），不影响判定。上面收尾超时那条 throw 则是判定承重路径（经 bodyFailed），不可删。
                const routeErrors = takeRoute(); // FB-2r Q13：任何路由回调异常都判红，不再过滤；FB-2u M1：只取各页尚未报告的
                const closing = takeClose();
                const settleProblems = [];
                if (routeErrors.length) settleProblems.push('[收尾] 路由回调异常：' + routeErrors.map(routeErrorText).join(' / '));
                if (closing.length) settleProblems.push(closing.join(' / '));
                if (unrouteFailures.length) settleProblems.push(unrouteText().slice(1)); // 去掉开头的「；」
                if (settleProblems.length) { takeUnroute(); throw new Error(settleProblems.join('；')); } // 解除路由失败已进上面的报告：标记为已报告
                // 提前断言（只为更早拿到首错）：本体与解除路由之后立刻核一次页面错误；取走即推进游标，最终判定不重复报。最终关闭期间才新增的页面错误由最终判定（证据来源清单里的「页面错误」）收（FB-2z-br，342 H1）
                const earlyPageErrors = takePageErrors();
                if (earlyPageErrors.length) throw new Error('page errors: ' + earlyPageErrors.join(' / '));
            } catch (e) {
                bodyFailed = true;
                failure = asError(e, phase === 'task' ? '[本体]' : '[收尾]'); // FB-2u H2：非 Error 的拒绝值（null / undefined / ''…）转成带阶段说明的 Error
                if (phase === 'task') diagnostic = await collectDiagnostic(); // FB-2q M3：本体失败也尽力收一次在途 / 已记异常，附进报告（诊断用，不改判定）
            }
            // FB-2y（341 H1）：失败截图经 boundedStep（SHOT_MS）。超时 / 被拒只记日志、不影响判定（保留本例首错）；screenshot 字段只在成功生成时填写。
            let shot = null;
            const takeShot = async () => {
                const file = 'failure-' + selected.findIndex((item) => item[0] === name) + '.png';
                const r = await boundedStep('失败截图', () => page.screenshot({ path: path.join(out, file), fullPage: true }), SHOT_MS);
                if (r.state === 'done') shot = file;
                else console.log('  [收尾] 失败截图' + (r.state === 'timeout' ? '超时（' + (SHOT_MS / 1000) + ' 秒）' : '失败：' + firstLineOf(r.error)) + '：' + name);
            };
            if (bodyFailed) await takeShot();
            // FB-2u H1（338）：这里原有的 page.unrouteAll({ behavior: 'ignoreErrors' }) 已删除——它是无上限等待，且已被取代：下面的 context.close() 是 pageFor 里的包装，
            //   关闭前先对本上下文里每个仍开着的跟踪页做 unrouteAll('wait') + 等在途回调收完（各 ≤ CLOSE_DRAIN_MS），回调里在途的 route.fetch 不会再被关闭打断（原来补这一句要防的「未处理拒绝让进程退出」
            //   由 pageFor 的 page.route 包装保证：回调抛错一律记进 routeErrors、包装层不再抛）；解除路由被拒 / 超时记 closeFailures 并判红，而不是被 ignoreErrors 吞掉。
            // FB-2q M3：主上下文关闭结果纳入用例结果（不再在 catch / finally 之外直接 await 让拒绝中止整个跑批）；FB-2r Q13：这次关闭同样先排空，关闭里新增的排空失败也并入
            //   FB-2u H2：关闭是否被拒 / 超时看 boundedStep 的 state（FB-2z-br 起记进 mainCloseNote）；非 Error 的拒绝值转成带说明的 Error；H1：底层 close 另有期限，超时记进 closeFailures 且不抛
            //   FB-2y：主上下文关闭整体再经一层 boundedStep（最后一道兜底）：期限 = 仍开着的跟踪页数 × CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5 秒，必然大于里面（pageFor 包装）各段上限之和，所以正常情况下只有里面的期限会触发；
            //   关闭被拒 → 「主上下文关闭失败」（原始拒绝值经 normalizeError 归类）；外层超时 → 「主上下文关闭超时」。
            const leaveClose = enterPhase('收尾：解除路由并关闭主上下文'); // 先登记再做事：这一段里任何一步挂住，b3 的看门狗都能读到「卡在解除路由 / 关闭主上下文」
            const openForClose = caseTracked.filter((t) => t.context === context && !t.page.isClosed()).length;
            let closed;
            try { closed = await boundedStep('主上下文关闭', () => context.close(), openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); } finally { leaveClose(); }
            if (closed.state === 'rejected') { mainCloseNote = ['[收尾] 主上下文关闭失败：' + messageOf(normalizeError(closed.raw, '', '关闭的 Promise 被非 Error 值拒绝'))]; } else if (closed.state === 'timeout') { mainCloseNote = ['[收尾] 主上下文关闭失败：主上下文关闭超过 ' + ((openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000) / 1000) + ' 秒仍没有返回']; sessionBroken = sessionBroken || '主上下文关闭超时，浏览器会话不可再用'; }
            // FB-2z-br（用户 Q18-1 = (b)，342 H1）：统一判定点。主上下文关闭与最终取样之后，逐项调用证据来源清单（evidenceSources，定义在用例本体之前）的 read 收本例「自开始以来的全部」证据，合成 caseEvidence；
            //   passed += 1 全文件只此一处，条件 = 本体与收尾未进 catch、且 caseEvidence 为空。
            //   FB-2z-br2（MED-3）：判定只读 read，不推进任何游标；本体与解除路由里原有的提前断言保留（用 take，取走即推进游标），只为更早拿到首错与报告去重，不再影响通过与否。caseEvidence 在下面只允许被引用一次（`.length === 0`）。
            const caseEvidence = evidenceSources.flatMap((source) => source.read());
            if (sessionBroken && !aborted) aborted = sessionBroken; // FB-2u H1：上下文底层 close 超时之后浏览器会话不可再用——本例首错与关闭诊断照常记录，之后结束这次跑批
            if (!bodyFailed && caseEvidence.length === 0) { passed += 1; passedNames.add(name); console.log('  ✓ ' + name); continue; }
            const primary = bodyFailed ? failure : new Error(evidenceSources.flatMap((source) => source.read()).join('；')); // 本体没失败时没有任何游标推进过，read 与 take 同值；报告文字单独再读一次，不借用 caseEvidence
            const freshEvidence = bodyFailed ? evidenceSources.flatMap((source) => source.take()) : []; // 本体已失败：只附「尚未报过」的新增证据（报告去重）
            if (!bodyFailed && !page.isClosed()) await takeShot(); // 只有关闭阶段失败：页面多半已关（已关就不试），截图尽力而为
            const extra = diagnostic + (freshEvidence.length ? '；' + freshEvidence.join('；') : '');
            caseFailedNames.add(name);
            failures.push({ name, error: primary.message + extra, stack: primary.stack, screenshot: shot, ...(rec.enabled() ? { errorName: primary && primary.name } : {}) });
            console.log('  ✗ ' + name + ': ' + (primary.stack || primary.message) + extra);
        }
        if (aborted) {
            // FB-2v MED-3：跑批提前结束本身就算失败——追加一条独立失败，不依赖本例是否已因 closeFailures 判红（全量 verify-sysbuild-browser.js 只看 failures.length，提前结束时因此退出非零）
            // FB-2w LOW-5：没有后续用例时不写「未跑 0 个」（读起来像还有东西没跑）——改成「无后续用例」（aborted 原因里已含「浏览器会话不可再用」，不重复）；有后续用例时保持原文
            const abortedText = '（跑批提前结束）' + aborted + '；' + (notRun.length ? '未跑 ' + notRun.length + ' 个：' + notRun.join(' / ') : '无后续用例');
            failures.push({ name: '（跑批提前结束）', error: abortedText, stack: abortedText, screenshot: null });
            console.log('  ✗ ' + abortedText);
        }
        // FB-2y（341 H2）：browser.close() 挪到写 results.json 与返回之前，经 boundedStep（BROWSER_CLOSE_MS）；超时与被拒都追加独立失败「[收尾] 关闭浏览器超时（N 秒）/ 被拒：<原因>」，
        //   进 failures、results.json、是否保留证据目录与返回值（此前「超时只记日志」作废；被拒此前被转成字符串丢掉、全绿返回）。
        const browserOutcome = await closeBrowser();
        if (browserOutcome.state !== 'done') {
            const browserText = browserOutcome.state === 'timeout'
                ? '[收尾] 关闭浏览器超时（' + (BROWSER_CLOSE_MS / 1000) + ' 秒）：browser.close() 没有返回，已不再等待'
                : '[收尾] 关闭浏览器被拒：' + firstLineOf(normalizeError(browserOutcome.raw, '[关闭浏览器]', '被拒绝的值不是 Error'));
            failures.push({ name: '（关闭浏览器）', error: browserText, stack: browserText, screenshot: null });
            console.log('  ✗ ' + browserText);
        }
        {
            // FB-2z-br2（MED-4）判定对账：selected 里每个用例恰好属于 passed / 用例级失败 / notRun 之一，且 passed 计数与通过名单一致；对不上说明循环里有出口漏记（例如在判定之前 continue），追加独立失败，不让它悄悄变成「少一个用例但没人红」
            const notRunSet = new Set(notRun);
            const unreconciled = selected.map(([n]) => n).filter((n) => (passedNames.has(n) ? 1 : 0) + (caseFailedNames.has(n) ? 1 : 0) + (notRunSet.has(n) ? 1 : 0) !== 1);
            if (unreconciled.length || passed !== passedNames.size) {
                const recText = '（判定对账）' + (unreconciled.length ? unreconciled.length + ' 个用例不是恰好落在「通过 / 用例级失败 / 未跑」之一：' + unreconciled.join(' / ') : '') + (passed !== passedNames.size ? (unreconciled.length ? '；' : '') + '通过计数 ' + passed + ' 与通过名单 ' + passedNames.size + ' 个不一致' : '');
                failures.push({ name: '（判定对账）', error: recText, stack: recText, screenshot: null });
                console.log('  ✗ ' + recText);
            }
        }
        fs.writeFileSync(path.join(out, 'results.json'), JSON.stringify({ passed, failures, pageErrors: errors, selected: selected.map(([name]) => name), ...(aborted ? { aborted, notRun } : {}), mutation: options.mutation && { id: options.mutation.id, expect: options.mutation.expect, expectFailure: options.mutation.expectFailure }, control: options.control === true }, null, 2));
        const keep = options.keepArtifacts === true || failures.length > 0;
        if (!keep) cleanupArtifacts(out);
        const independentFailures = failures.filter((f) => f.name === '（跑批提前结束）' || f.name === '（关闭浏览器）' || f.name === '（判定对账）').length; // FB-2y-br2 L4：汇总行带独立失败条数（它们不在 selected 之内，不写会读成「N/N 通过」）
        console.log(`浏览器检查 ${passed}/${selected.length} 通过${independentFailures ? '；独立失败 ' + independentFailures + ' 条' : ''}；${keep ? '证据 ' + out : '成功后已清理进程私有临时目录'}`);
        return { passed, failures, out: keep ? out : null, pageErrors: errors, selected: selected.map(([name]) => name), ...(aborted ? { aborted, notRun } : {}) };
    } finally {
        // 上面的主路径已经关过浏览器；只有主路径中途抛出（例如目标用例不唯一）才走到这里再关一次——同样经 boundedStep，结果只记日志（此时本来就是异常退出）
        if (!browserClosed) { const late = await closeBrowser(); if (late.state !== 'done') console.log('  [收尾] 异常退出路径上关闭浏览器' + (late.state === 'timeout' ? '超时' : '被拒') + '：' + firstLineOf(late.error)); }
    }
}
module.exports = { run, FRONT_MUTATIONS, cleanupArtifacts, boundedStep, _test: { normalizeError, currentPhases } };

'use strict';
// #121 C3a-2：GET /api/models/:id/page-state 的验证。
//   A. 能力矩阵（打真实临时实例）：八行账号 / 模型组合 × edit / operate = 16 格，逐格断言确切的 true / false；再加三条口径断言。
//      八行 = 六类账号 + 「发布者同时是创建者」「发布者同时是技术负责人」两行（后两行防「发布者的 edit 恒为 false」这种写错）。
//   B. 与真实写接口对拍：edit 与「信息编辑 PUT 是否 403」相反，operate 与「go-online 是否 403」相反；对拍前后库不变。
//   C. 错误形态：无头 401、非法 id 400、不存在 / 软删除 404、伴生表与 ADS 按两个函数的结果（同样跑完整 16 格）。
//   E. 共用锁用法（普通运行，不需要真实实例）：checkLockUsage 直接断言「取锁 1 次、标签 page-state、第二个参数 === false、无预检、
//      模型查询 1 次且在持锁期间、判定函数在持锁期间调用」；两个故意写错的最小路由（先查库再取锁 / 开事务取锁）证明这条检查能判红；再加锁繁忙 503；
//      用真实临时库核对判定函数拿到的是请求编号对应的整行；读 server.js 文本钉住挂载行（传入的就是共用锁 mcWriteLock），并用一组改写证明它能判红。
//   G. （#121 C3g）权限函数 canEditModel 的 ID 类型真值表（E1–E20 加 E10 / ADM / PUB / TECH1 / TECH2，含 '03'、0、'null'、'undefined'）：对从 server.js 切出的真函数逐例断言独立期望；
//      --self-test 里在内存中改写函数源码（去 String() / Number() 比较 / 去两处保护 / 去 admin / 去负责人名归一化）证明每种改写的失败例子集合与预期精确相等（只有去负责人名归一化那条允许抛异常）。
//   D. --self-test：矩阵函数对五组错误注入（edit 恒真 / operate 恒真 / 两函数对调 / edit 恒假 / 发布者的 edit 恒假）各自报出预期格子；
//      对照组注入从 server.js 源码切出的真函数、16 格 0 失败。
//   F. C3f-2a 新增的三项（package / online_gate / latest_acceptance）：十一种状态（无版本包 / 未验收 / 通过 / 通过有提醒 / 未通过 / 缺阶段 / 需复验 / 只有迁移前记录 / 版本包失效 / 伴生表 / ADS）
//      各自的绝对期望（GATE_EXPECT），以及「能上线 ⇔ 紧接着调上线接口成功」的对拍；进程内私有内存库一套（变异打这里，可用 --unit-only 单跑），真实临时实例一套。
// 隔离：入口仍会先 ready() 初始化隔离环境（隔离守卫的要求），所以 --self-test 也会起一次隔离实例；
//      变异（错误注入）请求只发给「只挂本路由」的进程内临时应用，不会发给隔离实例。
// 用法：node scripts/verify-mc-page-state-http.js [--self-test]
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), vm = require('node:vm'), express = require('express'), jwt = require('jsonwebtoken');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const { openUnitDb } = require('./lib/mc-save-test-core');
const { createModelPageStateRouter } = require('../routes/model-center/model-page-state');
const { createPublishService } = require('../routes/model-center/publish');
const { seedCurrentPackage } = require('./lib/mc-version-fixture');
const { MC_CODES } = require('../routes/model-center/write-lock');
const { listenOnSafePort } = require('./lib/listen-safe-port');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }

// ───────────── 能力矩阵（八行 × 两种能力 = 16 格；期望值写死在这里） ─────────────
// model：main = 技术负责人是 owner、创建者是 creator 的模型；viewer = 把 viewer 同时设成创建者与技术负责人的模型；
//        pubCreator = 创建者是这位发布者（技术负责人是别人）；pubOwner = 技术负责人是这位发布者（创建者是别人）
const MATRIX = [
    { who: 'admin', model: 'main', edit: true, operate: true },
    { who: 'owner', model: 'main', edit: true, operate: true },
    { who: 'creator', model: 'main', edit: true, operate: false },
    { who: 'publisher', model: 'main', edit: false, operate: true },
    { who: 'viewer', model: 'viewer', edit: false, operate: false },
    { who: 'other', model: 'main', edit: false, operate: false },
    { who: 'publisher', model: 'pubCreator', edit: true, operate: true },
    { who: 'publisher', model: 'pubOwner', edit: true, operate: true },
];
/** 格子名：main / viewer 模型只写账号名（admin.edit），其余带上模型名（publisher@pubCreator.edit），与原有的 publisher.edit 区分 */
const rowLabel = row => (row.model === 'main' || row.model === 'viewer') ? row.who : `${row.who}@${row.model}`;
/** 16 格矩阵：入参是基址、各账号令牌 { admin, owner, creator, publisher, viewer, other } 与模型 id { main, viewer, pubCreator, pubOwner }；返回 { total, count（失败条数）, failed（失败格子名）, cells } */
async function runMatrix(base, tokens, models) {
    const cells = [];
    for (const row of MATRIX) {
        const id = models[row.model], label = rowLabel(row);
        let status = null, body = null;
        try {
            const r = await fetch(`${base}/api/models/${id}/page-state`, { headers: { Authorization: 'Bearer ' + tokens[row.who] } });
            status = r.status; body = await r.json();
        } catch (e) { body = { fetchError: String(e && e.message) }; }
        for (const ability of ['edit', 'operate']) {
            const got = body && body.abilities ? body.abilities[ability] : undefined;
            const ok = status === 200 && body.id === id && got === row[ability];
            cells.push({ cell: `${label}.${ability}`, ok, detail: `${label}.${ability} 期望 ${row[ability]}，实得 ${JSON.stringify(got)}（HTTP ${status}，body ${JSON.stringify(body)}）` });
        }
    }
    const failed = cells.filter(c => !c.ok).map(c => c.cell);
    return { total: cells.length, count: failed.length, failed, cells };
}

// ───────────── C3f-2a：上线判定三项（package / online_gate / latest_acceptance） ─────────────
// 绝对期望：每种状态下 online_gate 该是什么，写死在这里，不靠「与上线接口对拍」推出——共用函数被改坏时两边会一起变，对拍抓不到，绝对期望才抓得到。
// full / floor = 全集 / 下限判定对象的 state（null = 版本包无效或更早一步被拒，没有下限判定）；latest = 最近一条验收记录的 overall_result（null = 没有）。
const R_PKG = '请先保存当前配置为有效版本包，再上线', R_ACC = 'MC_ACCEPTANCE_REQUIRED';
const GATE_EXPECT = {
    noPackage: { can: false, ack: false, code: 'PACKAGE_MISSING_OR_STALE', reason: R_PKG, pkg: null, full: 'pass', floor: null, latest: 'pass' },
    none: { can: false, ack: false, code: R_ACC, reason: '尚无验收记录', pkg: true, full: 'none', floor: 'none', latest: null },
    pass: { can: true, ack: false, code: null, reason: null, pkg: true, full: 'pass', floor: 'pass', latest: 'pass' },
    warn: { can: true, ack: true, code: null, reason: null, pkg: true, full: 'warn', floor: 'warn', latest: 'warn' },
    fail: { can: false, ack: false, code: R_ACC, reason: '最近一次验收未通过', pkg: true, full: 'fail', floor: 'fail', latest: 'fail' },
    partial: { can: false, ack: false, code: R_ACC, reason: '缺少数据阶段验收', pkg: true, full: 'partial', floor: 'partial', latest: 'pass' },
    stale: { can: false, ack: false, code: R_ACC, reason: '模型配置在最近一次验收之后已变更，请重新验收', pkg: true, full: 'stale', floor: 'none', latest: 'pass' },
    beforePackage: { can: false, ack: false, code: 'ACCEPTANCE_BEFORE_PACKAGE', reason: '验收通过的是版本包建立前的记录，上线前请重新验收一次', pkg: true, full: 'pass', floor: 'none', latest: 'pass' },
    pkgInvalid: { can: false, ack: false, code: 'PACKAGE_MISSING_OR_STALE', reason: R_PKG, pkg: false, full: 'pass', floor: null, latest: 'pass' },
    companion: { can: false, ack: false, code: 'COMPANION_MANAGED_BY_PARENT', reason: '伴生表随主表上线和下线，不能单独操作', pkg: null, full: 'companion', floor: null, latest: null },
    ads: { can: false, ack: false, code: 'LAYER_NOT_SUPPORTED', reason: '该分层暂不支持上线和下线', pkg: null, full: 'none', floor: null, latest: null },
};
/** 响应形状：顶层恰好六个键（C4c 起多一个 legacy_package_id）；package 八个键（C4c 起多一个 table_comment）或 null；online_gate 六个键；latest_acceptance 六个键或 null；任何位置都不带验收记录明细全文 */
function assertGateShape(body) {
    assert.deepEqual(Object.keys(body).sort(), ['abilities', 'id', 'latest_acceptance', 'legacy_package_id', 'online_gate', 'package']);
    if (body.package !== null) assert.deepEqual(Object.keys(body.package).sort(), ['config_rev', 'created_at', 'created_by_name', 'id', 'origin', 'script_count', 'table_comment', 'valid']);
    assert.deepEqual(Object.keys(body.online_gate).sort(), ['acceptance', 'already_online', 'block_code', 'block_reason', 'can_online', 'config_rev', 'need_ack', 'package_acceptance']);
    assert.equal(typeof body.online_gate.already_online, 'boolean');
    if (body.latest_acceptance !== null) assert.deepEqual(Object.keys(body.latest_acceptance).sort(), ['config_rev', 'overall_result', 'phase', 'record_id', 'test_time', 'test_user']);
    const text = JSON.stringify(body);
    assert(!text.includes('detail_json') && !text.includes('"details"'), '不得回验收记录明细全文');
}
/** 某状态下的绝对期望 */
function assertGateExpect(kind, body, rev) {
    const e = GATE_EXPECT[kind], g = body.online_gate;
    assertGateShape(body);
    assert.equal(g.config_rev, rev, `${kind}: online_gate.config_rev 是判定所依据的模型行的配置版本号`);
    assert.equal(g.can_online, e.can, `${kind}: can_online`); assert.equal(g.need_ack, e.ack, `${kind}: need_ack`);
    assert.equal(g.block_code, e.code, `${kind}: block_code`); assert.equal(g.block_reason, e.reason, `${kind}: block_reason`);
    assert.equal(g.acceptance.state, e.full, `${kind}: 全集判定 state`);
    assert.equal(g.package_acceptance ? g.package_acceptance.state : null, e.floor, `${kind}: 下限判定 state`);
    if (e.pkg === null) assert.equal(body.package, null, `${kind}: package 应为 null`); else { assert(body.package, `${kind}: package 不应为 null`); assert.equal(body.package.valid, e.pkg, `${kind}: package.valid`); }
    assert.equal(body.latest_acceptance ? body.latest_acceptance.overall_result : null, e.latest, `${kind}: latest_acceptance`);
}
/** 与上线接口对拍：能上线 ⇔ 上线接口成功（带上 need_ack 对应的确认）；被拒时码与文案相同，409 里随带的两个判定对象与页面状态里的相同。attempt = { ok, code, msg, extra } */
function assertGateParity(kind, body, attempt) {
    const g = body.online_gate;
    assert.equal(attempt.ok, g.can_online, `${kind}: 「能上线」与上线接口是否成功必须一致（接口：${attempt.code} ${attempt.msg}）`);
    if (attempt.ok) return;
    assert.equal(attempt.code, g.block_code, `${kind}: 被拒的码`); assert.equal(attempt.msg, g.block_reason, `${kind}: 被拒的文案`);
    if (attempt.extra && attempt.extra.acceptance) {
        assert.deepEqual(JSON.parse(JSON.stringify(attempt.extra.acceptance)), g.acceptance, `${kind}: 409 里的全集判定对象`);
        assert.deepEqual(JSON.parse(JSON.stringify(attempt.extra.package_acceptance)), g.package_acceptance, `${kind}: 409 里的下限判定对象`);
    }
}

// ───────────── 从 server.js 源码切出真函数（不手抄判断逻辑） ─────────────
/** 在源码里切出恰好一处的顶层函数声明（行首 function 名(，到下一个行首的 }）；每个失败阶段的报错都写明函数名与阶段 */
function cutFunction(src, name) {
    const text = src.replace(/\r\n/g, '\n');
    const starts = [...text.matchAll(new RegExp('^function ' + name + '\\(', 'gm'))].map(m => m.index);
    if (starts.length !== 1) throw new Error(`切函数 ${name}【阶段：定位函数起点】server.js 里顶层 function ${name}( 应恰好 1 处，实得 ${starts.length}`);
    const end = text.indexOf('\n}\n', starts[0]);
    if (end < 0) throw new Error(`切函数 ${name}【阶段：找收尾括号】起点之后没有找到行首的收尾大括号`);
    return text.slice(starts[0], end + 2);
}
/** 把切出的函数文本放进 vm 求值并取出函数；求值失败 / 取不到函数分别报错 */
function evalFunction(ctx, name, text) {
    try { vm.runInContext(text, ctx); } catch (e) { throw new Error(`切函数 ${name}【阶段：vm 求值】${e && e.message}`); }
    if (typeof ctx[name] !== 'function') throw new Error(`切函数 ${name}【阶段：求值后取函数】求值之后上下文里没有名为 ${name} 的函数`);
    return ctx[name];
}
function realFunctionsFrom(src) {
    const ctx = vm.createContext({});
    return { canEditModel: evalFunction(ctx, 'canEditModel', cutFunction(src, 'canEditModel')), canOperateModel: evalFunction(ctx, 'canOperateModel', cutFunction(src, 'canOperateModel')) };
}
const readServerSource = () => fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');

// ───────────── 权限函数的 ID 类型真值表（#121 C3g：旧前端 P22 真值表 verify-model-permission-id-types.js 的 E1–E20 搬到现在的权威层） ─────────────
// 对从 server.js 切出的真实 canEditModel 逐例断言。期望值是旧前端真值表原样写死的独立期望（不用被测函数算）：
//   用户 id（数字 / 字符串）与模型创建者 id 按 String 精确比较；用户 id 为假值（0 / 空串 / undefined）一律不放行；模型侧 null / undefined 不放行（字符串 'null' / 'undefined' 也不等于 null / undefined）；
//   '03' 不等于 3（Number() 归一化会误放行）；'0'（真值字符串）等于 0。
const ID_OTHER = '他人';
const ID_USER = (id, extra = {}) => ({ id, role: 'user', display_name: '张三', username: 'zs', ...extra });
/** [编号, 用户 id, 模型创建者 id, 期望, 说明] */
const ID_TRUTH = [
    ['E1', 3, 3, true, '等价（数字 / 数字）'],
    ['E2', 3, '3', true, '用户数字、模型字符串'],
    ['E3', '3', 3, true, '用户字符串、模型数字'],
    ['E4', '3', '3', true, '字符串 / 字符串'],
    ['E5', 3, 4, false, '对照'],
    ['E6', 3, '4', false, '对照'],
    ['E7', '3', 4, false, '对照'],
    ['E8', 3, null, false, '模型侧 null'],
    ['E9', 3, undefined, false, '模型侧 undefined'],
    ['E11', 0, 0, false, '保留 id 真值保护'],
    ['E12', undefined, undefined, false, 'String(undefined) === String(undefined) 的陷阱'],
    ['E13', '0', 0, true, "用户 id 为字符串 '0'（真值）、模型 0 → String 相等"],
    ['E14', 0, '0', false, '用户 id 0 走真值保护'],
    ['E15', '0', '', false, "'0' 对空串"],
    ['E16', '', '', false, '空串对空串（用户 id 空串为假值）'],
    ['E17', '03', 3, false, "非规范字符串 '03' 不等于 3"],
    ['E18', 3, '03', false, "3 与 '03'"],
    ['E19', 'null', null, false, "字符串 'null' 与 null"],
    ['E20', 'undefined', undefined, false, "字符串 'undefined' 与 undefined"],
];
/** 跑完整张真值表（E1–E20 加 E10 / ADM / PUB / TECH1 / TECH2），返回 [{ id, detail }]（失败的例子；空 = 全过）。canEdit 抛异常记为实得 THROW */
function idTruthFailures(canEdit) {
    const bad = [];
    const expectEq = (id, got, want, desc) => { if (got !== want) bad.push({ id, detail: `${id} ${desc}：期望 ${want}，实得 ${got}` }); };
    const run = (user, model) => { try { return canEdit(user, model); } catch (e) { return 'THROW:' + e.message; } };
    for (const [id, uid, mid, want, desc] of ID_TRUTH) expectEq(id, run(ID_USER(uid), { tech_owner: ID_OTHER, created_by_id: mid }), want, 'canEditModel ' + desc);
    expectEq('E10', run(null, { tech_owner: ID_OTHER, created_by_id: 3 }), false, 'currentUser=null');
    expectEq('ADM', run(ID_USER(9, { role: 'admin' }), { tech_owner: ID_OTHER, created_by_id: 1 }), true, 'admin 恒 true');
    expectEq('PUB', run(ID_USER(9, { role: 'publisher' }), { tech_owner: ID_OTHER, created_by_id: 1 }), false, 'publisher 对编辑 false');
    expectEq('TECH1', run(ID_USER(9, { display_name: 'Zhang San' }), { tech_owner: '  zhang SAN ', created_by_id: 1 }), true, '技术负责人前后带空格 / 大小写不同仍 true');
    expectEq('TECH2', run(ID_USER(9), { tech_owner: 123, created_by_id: 1 }), false, 'tech_owner 为数字时不抛异常');
    return bad;
}
async function idTruthTable() {
    await check(`ID 真值表：服务端 canEditModel（从 server.js 切出的真函数）对 E1–E20 加 E10 / ADM / PUB / TECH1 / TECH2 共 ${ID_TRUTH.length + 5} 例全部等于独立期望`, async () => {
        const bad = idTruthFailures(realFunctionsFrom(readServerSource()).canEditModel);
        assert.equal(bad.length, 0, bad.map(b => b.detail).join('；'));
    });
}

// ───────────── 进程内临时应用（只挂本路由；矩阵自证、共用锁检查都用它，不发给隔离实例） ─────────────
const FAKE_USERS = {
    admin: { id: 1, username: 'admin', display_name: 'Admin A', role: 'admin' },
    owner: { id: 3, username: 'owner', display_name: 'Owner Zhang', role: 'user' },
    creator: { id: 19, username: 'creator', display_name: 'Creator Li', role: 'user' },
    publisher: { id: 7, username: 'publisher', display_name: 'Publisher Wang', role: 'publisher' },
    viewer: { id: 4, username: 'viewer', display_name: 'Viewer Zhao', role: 'viewer' },
    other: { id: 8, username: 'other', display_name: 'Other Sun', role: 'user' },
};
// 假鉴权器的令牌就是账号名
const tokenMap = { admin: 'admin', owner: 'owner', creator: 'creator', publisher: 'publisher', viewer: 'viewer', other: 'other' };
const fakeAuth = (req, res, next) => { const user = FAKE_USERS[(req.headers.authorization || '').split(' ')[1]]; if (!user) return res.status(403).json({ error: 'bad token' }); req.user = user; next(); };
const quietLogger = { error() {}, warn() {}, info() {} };
/** 起临时应用：mount(app) 里挂路由；返回基址，close() 关闭 */
async function listenApp(mount) {
    const app = express(); mount(app);
    const server = await listenOnSafePort(http.createServer(app));
    return { base: `http://127.0.0.1:${server.address().port}`, close: () => new Promise(r => server.close(r)) };
}
async function withUnitApp(canEditModel, canOperateModel, fn) {
    const u = await openUnitDb();
    let app;
    try {
        const models = {
            main: await u.insertModel({ table_name: 'ps_main', tech_owner: FAKE_USERS.owner.display_name, created_by_id: FAKE_USERS.creator.id }),
            viewer: await u.insertModel({ table_name: 'ps_viewer', tech_owner: FAKE_USERS.viewer.display_name, created_by_id: FAKE_USERS.viewer.id }),
            pubCreator: await u.insertModel({ table_name: 'ps_pub_creator', tech_owner: FAKE_USERS.owner.display_name, created_by_id: FAKE_USERS.publisher.id }),
            pubOwner: await u.insertModel({ table_name: 'ps_pub_owner', tech_owner: FAKE_USERS.publisher.display_name, created_by_id: FAKE_USERS.creator.id }),
        };
        app = await listenApp(a => a.use(createModelPageStateRouter({ writeLock: u.service().lock, get: u.get, authenticateToken: fakeAuth, canEditModel, canOperateModel, logger: quietLogger })));
        return await fn(app.base, models);
    } finally { if (app) await app.close(); await u.close(); }
}

// ───────────── --self-test：矩阵函数对五组错误注入判红，对照组 0 失败 ─────────────
async function selfTest() {
    const real = realFunctionsFrom(readServerSource());
    const always = v => () => v;
    // 预期失败格子按 MATRIX 的期望值重新推出并写死（16 格）：
    //   注入1 edit 恒真：期望 edit=false 的格子 = publisher / viewer / other 三个 edit 格；
    //   注入2 operate 恒真：期望 operate=false 的格子 = creator / viewer / other 三个 operate 格；
    //   注入3 对调：edit 与 operate 期望不同的行（creator、publisher@main）的两格都错；两个发布者新行 edit = operate = true，不受影响；
    //   注入4 edit 恒假：期望 edit=true 的格子 = admin / owner / creator + 两个发布者新行的 edit 共 5 格；
    //   注入5 edit 只对发布者恒假、其余用真函数：恰好是两个发布者新行的 edit 格（publisher.edit 本来就期望 false，不会红）。
    const injections = [
        ['注入1 canEditModel 恒返回 true', always(true), real.canOperateModel, ['publisher.edit', 'viewer.edit', 'other.edit']],
        ['注入2 canOperateModel 恒返回 true', real.canEditModel, always(true), ['creator.operate', 'viewer.operate', 'other.operate']],
        ['注入3 两个函数对调', real.canOperateModel, real.canEditModel, ['creator.edit', 'creator.operate', 'publisher.edit', 'publisher.operate']],
        ['注入4 canEditModel 恒返回 false', always(false), real.canOperateModel, ['admin.edit', 'owner.edit', 'creator.edit', 'publisher@pubCreator.edit', 'publisher@pubOwner.edit']],
        ['注入5 canEditModel 对发布者恒返回 false（其余账号用真函数）', (user, model) => user.role === 'publisher' ? false : real.canEditModel(user, model), real.canOperateModel, ['publisher@pubCreator.edit', 'publisher@pubOwner.edit']],
    ];
    for (const [label, edit, operate, want] of injections) {
        await check(label + '：矩阵报出失败，且恰落在预期格子', async () => {
            const r = await withUnitApp(edit, operate, (base, models) => runMatrix(base, tokenMap, models));
            console.log(`[self-test] ${label}：失败 ${r.count} 格 = ${r.failed.join(', ')}`);
            assert(r.count > 0, '注入后矩阵仍 0 失败（判别力不足）');
            assert.deepEqual([...r.failed].sort(), [...want].sort());
        });
    }
    await check('对照：注入从 server.js 源码切出的真函数，矩阵 0 失败（16 格）', async () => {
        const r = await withUnitApp(real.canEditModel, real.canOperateModel, (base, models) => runMatrix(base, tokenMap, models));
        console.log(`[self-test] 对照组（真函数）：失败 ${r.count} 格 / 共 ${r.total} 格`);
        assert.equal(r.total, 16); assert.equal(r.count, 0, r.failed.join(', '));
    });
    // ID 真值表的判别力：在内存里改写切出来的真函数源码再求值（不改磁盘上的 server.js），每种改写的失败例子集合必须与预期精确相等；对照（原样、只加注释）必须全过
    {
        const src = cutFunction(readServerSource(), 'canEditModel');
        const variant = (from, to) => { if (src.split(from).length !== 2) throw new Error('改写锚点没有恰好命中一处：' + from); return evalFunction(vm.createContext({}), 'canEditModel', src.replace(from, to)); };
        const STR = 'String(model.created_by_id) === String(user.id)';
        // 每种改写列全预期失败的编号（逐个判断过：改写后哪些例子的结果必然翻转，哪些不会），实际失败编号排序后与它精确相等；只有最后一条允许抛异常（TECH2），其余任何例子抛异常都判自检失败
        const mutations = [
            ['去掉创建者比较的 String()（改成严格相等）', () => variant(STR, 'model.created_by_id === user.id'), ['E13', 'E2', 'E3'], []],
            ['String() 比较换成 Number() 比较', () => variant(STR, 'Number(model.created_by_id) === Number(user.id)'), ['E15', 'E17', 'E18'], []],
            // 去掉 user.id 真值保护：E11（0 / 0）、E14（0 / '0'：String(0) === '0'）、E16（'' / ''）三个用户 id 为假值的例子被放行；E12 不受影响（模型侧 undefined 仍被 != null 挡住）
            ['去掉 user.id 真值保护', () => variant('user.id && model.created_by_id != null', 'model.created_by_id != null'), ['E11', 'E14', 'E16'], []],
            ['去掉模型侧 != null 保护', () => variant('model.created_by_id != null && ', ''), ['E19', 'E20'], []],
            ['同时去掉两处保护', () => variant('user.id && model.created_by_id != null && String(', 'String('), ['E11', 'E12', 'E14', 'E16', 'E19', 'E20'], []],
            ['去掉 admin 分支', () => variant("if (user.role === 'admin') return true;", ';'), ['ADM'], []],
            ['负责人名归一化去掉 String()（tech_owner 为数字时抛异常）', () => variant('value ? String(value).trim()', 'value ? value.trim()'), ['TECH2'], ['TECH2']],
        ];
        for (const [label, mk, want, mayThrow] of mutations) {
            await check('ID 真值表自证：' + label + ' → 失败例子恰为 ' + want.join(' / '), async () => {
                const bad = idTruthFailures(mk());
                const failedIds = bad.map(b => b.id).sort();
                console.log(`[self-test] ID 真值表 ${label}：失败 ${failedIds.length} 例 = ${failedIds.join(', ')}`);
                assert.deepEqual(failedIds, [...want].sort(), `失败例子与预期不相等（实得 ${failedIds.join(', ') || '无'}）`);
                const threw = bad.filter(b => /实得 THROW:/.test(b.detail)).map(b => b.id);
                assert.deepEqual(threw.filter(id => !mayThrow.includes(id)), [], `不该抛异常的例子抛了异常：${threw.join(', ')}`);
                for (const id of mayThrow) assert(threw.includes(id), `预期抛异常的例子 ${id} 没有抛异常`);
            });
        }
        await check('ID 真值表自证：对照——原样与只加注释的函数都 0 失败', async () => {
            assert.equal(idTruthFailures(variant('const norm = ', '/* c */\n    const norm = ')).length, 0);
            assert.equal(idTruthFailures(evalFunction(vm.createContext({}), 'canEditModel', src)).length, 0);
        });
    }
    await check('切函数自证：同名函数多于一处 / 找不到 / 无收尾括号 / vm 求值失败 / 求值后无函数，都判失败且报错写明函数名与阶段', async () => {
        const one = 'function canEditModel(u, m) {\n    return true;\n}\n';
        assert.equal(cutFunction(one, 'canEditModel'), one.trimEnd());
        assert.throws(() => cutFunction(one + one, 'canEditModel'), /canEditModel【阶段：定位函数起点】.*恰好 1 处，实得 2/);
        assert.throws(() => cutFunction(one, 'canOperateModel'), /canOperateModel【阶段：定位函数起点】.*实得 0/);
        assert.throws(() => cutFunction('  function canEditModel(u) {\n}\n', 'canEditModel'), /实得 0/);
        assert.throws(() => cutFunction('function canEditModel(u) {\n  return 1;', 'canEditModel'), /canEditModel【阶段：找收尾括号】/);
        assert.throws(() => evalFunction(vm.createContext({}), 'canEditModel', 'function canEditModel( {'), /canEditModel【阶段：vm 求值】/);
        assert.throws(() => evalFunction(vm.createContext({}), 'canEditModel', 'var x = 1;'), /canEditModel【阶段：求值后取函数】/);
    });
}

// ───────────── 共用锁用法：直接断言（不靠矩阵间接推断） ─────────────
/**
 * 用「可记录的锁替身」与「可记录的 get 替身」构造路由、发一次请求，返回观察到的事实：
 *   acquires：取锁次数（withLock 被调用次数）；calls：每次取锁的 { label, txn, hasPrecheck }；
 *   queries：每次模型查询 { held }（查询发生时是否正在持锁）；judges：每次判定函数调用 { name, held }；status：HTTP 状态码。
 * createRouter：形如 createModelPageStateRouter 的工厂，收 { writeLock, get, authenticateToken, canEditModel, canOperateModel, logger }。
 */
async function checkLockUsage(createRouter) {
    const facts = { acquires: 0, calls: [], queries: [], judges: [], status: null };
    let held = false;
    const writeLock = { scoped: () => async (label, txn, fn, precheck) => {
        facts.acquires++; facts.calls.push({ label, txn, hasPrecheck: !!precheck });   // 与真实锁同口径：write-lock.js 用 if (precheck) 判断，传 null 等于没有预检
        held = true; try { return await fn(); } finally { held = false; }
    } };
    const get = async () => { facts.queries.push({ held }); return { id: 1, tech_owner: 'x', created_by_id: 1, is_deleted: 0, companion_of: null }; };
    const judge = name => () => { facts.judges.push({ name, held }); return true; };
    const app = await listenApp(a => a.use(createRouter({ writeLock, get, authenticateToken: fakeAuth, canEditModel: judge('edit'), canOperateModel: judge('operate'), logger: quietLogger })));
    try { const r = await fetch(`${app.base}/api/models/1/page-state`, { headers: { Authorization: 'Bearer admin' } }); facts.status = r.status; await r.text(); } finally { await app.close(); }
    return facts;
}
/** 把观察到的事实逐条对照期望，返回不成立的条目名（空数组 = 全部成立） */
function lockUsageProblems(f) {
    const problems = [];
    if (f.status !== 200) problems.push('status-200');
    if (f.acquires !== 1) problems.push('acquire-once');
    if (!f.calls.length || f.calls.some(c => c.label !== 'page-state')) problems.push('label-page-state');
    if (!f.calls.length || f.calls.some(c => c.txn !== false)) problems.push('txn-false');
    if (!f.calls.length || f.calls.some(c => c.hasPrecheck)) problems.push('no-precheck');
    if (f.queries.length !== 1) problems.push('query-once');
    if (!f.queries.length || f.queries.some(q => !q.held)) problems.push('query-under-lock');
    if (f.judges.length !== 2 || f.judges.some(j => !j.held)) problems.push('judges-under-lock');
    return problems;
}
// 下面两个路由只用来证明「正常请求下的两项锁断言」能判红：鉴权包装、编号校验、模型不存在或已删除的处理、异常响应都没有照真实路由写，不能拿来比别的行为。
// 故意写错，用来证明检查有判别力：先查库、再取锁（查询发生时未持锁）。只在测试里用。
function createQueryBeforeLockRouter({ writeLock, get, authenticateToken, canEditModel, canOperateModel }) {
    const router = express.Router(), withReadLock = writeLock.scoped(MC_CODES, { logTag: 'wrong-1' });
    router.get('/api/models/:id/page-state', authenticateToken, async (req, res) => {
        const model = await get('SELECT * FROM data_models WHERE id = ?', [Number(req.params.id)]);
        res.json(await withReadLock('page-state', false, async () => ({ id: model.id, abilities: { edit: canEditModel(req.user, model) === true, operate: canOperateModel(req.user, model) === true } })));
    });
    return router;
}
// 故意写错，用来证明检查有判别力：以开事务的方式取锁（第二个参数是 true）。只在测试里用。
function createTxnLockRouter({ writeLock, get, authenticateToken, canEditModel, canOperateModel }) {
    const router = express.Router(), withReadLock = writeLock.scoped(MC_CODES, { logTag: 'wrong-2' });
    router.get('/api/models/:id/page-state', authenticateToken, async (req, res) => {
        res.json(await withReadLock('page-state', true, async () => { const model = await get('SELECT * FROM data_models WHERE id = ?', [Number(req.params.id)]); return { id: model.id, abilities: { edit: canEditModel(req.user, model) === true, operate: canOperateModel(req.user, model) === true } }; }));
    });
    return router;
}
/** 普通运行：共用锁用法 + 锁繁忙 503（进程内临时应用，不用真实实例） */
async function lockChecks() {
    await check('E 共用锁用法（真实路由）：取锁 1 次、标签 page-state、第二个参数 === false、无预检、模型查询 1 次且在持锁期间、判定函数在持锁期间调用', async () => {
        const f = await checkLockUsage(createModelPageStateRouter);
        const problems = lockUsageProblems(f);
        assert.deepEqual(problems, [], '不成立的条目：' + problems.join(',') + ' ｜事实：' + JSON.stringify(f));
        assert.equal(f.calls[0].txn, false); assert.deepEqual(f.judges.map(j => j.name).sort(), ['edit', 'operate']);
    });
    await check('E 判别力：故意先查库再取锁的路由，检查恰在「查询发生在持锁期间」上失败', async () => {
        const f = await checkLockUsage(createQueryBeforeLockRouter);
        assert.deepEqual(lockUsageProblems(f), ['query-under-lock'], JSON.stringify(f));
    });
    await check('E 判别力：故意以开事务方式取锁的路由，检查恰在「第二个参数 === false」上失败', async () => {
        const f = await checkLockUsage(createTxnLockRouter);
        assert.deepEqual(lockUsageProblems(f), ['txn-false'], JSON.stringify(f));
    });
    // 锁繁忙：真实锁的等锁超时可经 createWriteLock 的 waitTimeoutMs 配置（write-lock.js:131），所以用真实锁：先占住，再请求，断言 503 与真实错误码常量
    await check('E 锁繁忙：真实锁被占住（等锁超时 150 ms）时本接口返回 503 + MC_CODES.lockBusy，释放后恢复 200', async () => {
        const u = await openUnitDb();
        let app, release, holder;
        // 给一个等待加上限：超时就失败，不让脚本挂住
        const within = (p, ms, what) => { let t; return Promise.race([p, new Promise((_, rej) => { t = setTimeout(() => rej(new Error(`${what} 超过 ${ms} ms`)), ms); })]).finally(() => clearTimeout(t)); };
        const ask = id => fetch(`${app.base}/api/models/${id}/page-state`, { headers: { Authorization: 'Bearer admin' }, signal: AbortSignal.timeout(8000) });
        try {
            const id = await u.insertModel({ table_name: 'ps_busy', tech_owner: FAKE_USERS.owner.display_name, created_by_id: FAKE_USERS.creator.id });
            const lock = u.service({ waitTimeoutMs: 150 }).lock, hold = lock.scoped(MC_CODES, { logTag: 'test-hold' });
            let entered; const enteredP = new Promise(r => { entered = r; }), gate = new Promise(r => { release = r; });
            holder = hold('hold', false, async () => { entered(); await gate; });
            holder.catch(() => {});   // 从创建起就接住它的拒绝；真正的失败由下面的等待报出
            // 等占锁生效：占锁任务没进回调就结束（成功或失败）也算失败
            await within(Promise.race([enteredP, holder.then(() => { throw new Error('占锁任务没有进入回调就结束了'); })]), 5000, '等占锁生效');
            app = await listenApp(a => a.use(createModelPageStateRouter({ writeLock: lock, get: u.get, authenticateToken: fakeAuth, canEditModel: () => true, canOperateModel: () => true, logger: quietLogger })));
            const t0 = Date.now(), busy = await ask(id), waited = Date.now() - t0;
            assert.equal(busy.status, 503); const body = await busy.json(); assert.equal(body.code, MC_CODES.lockBusy); assert.equal(body.code, 'MC_LOCK_BUSY');
            // 等锁超时缺省是 5000 ms：远小于它才说明 150 ms 的配置确实传到了这把锁上
            assert(waited < 3000, `503 应在配置的 150 ms 等锁超时后很快返回，实际等了 ${waited} ms（缺省超时是 5000 ms）`);
            release(); await within(holder, 5000, '等占锁任务结束');
            const ok = await ask(id); assert.equal(ok.status, 200);
        } finally { if (release) release(); if (holder) await holder.catch(() => {}); if (app) await app.close(); await u.close(); }
    });
    // 锁替身只能看到「查询时是否持锁」，看不到查了哪些列、哪一行；这里用真实的临时库看判定函数实际拿到了什么
    await check('E 判定函数拿到的是请求编号对应的那一行，且是整行（列名集合与 data_models 表全等）', async () => {
        const u = await openUnitDb();
        let app; const seen = [];
        const judge = fn => (user, model) => { seen.push({ fn, id: model.id, name: model.table_name, keys: Object.keys(model).sort() }); return true; };
        try {
            await u.insertModel({ table_name: 'ps_row_a', tech_owner: FAKE_USERS.owner.display_name, created_by_id: FAKE_USERS.creator.id });
            const idB = await u.insertModel({ table_name: 'ps_row_b', tech_owner: FAKE_USERS.owner.display_name, created_by_id: FAKE_USERS.creator.id });
            const cols = (await u.get("SELECT group_concat(name, ',') AS names FROM pragma_table_info('data_models')")).names.split(',').sort();
            assert(cols.length > 10 && cols.includes('tech_owner') && cols.includes('created_by_id'), '前提：读到了 data_models 的列清单');
            app = await listenApp(a => a.use(createModelPageStateRouter({ writeLock: u.service().lock, get: u.get, authenticateToken: fakeAuth, canEditModel: judge('edit'), canOperateModel: judge('operate'), logger: quietLogger })));
            const r = await fetch(`${app.base}/api/models/${idB}/page-state`, { headers: { Authorization: 'Bearer admin' } });
            assert.equal(r.status, 200); assert.equal((await r.json()).id, idB);
            assert.deepEqual(seen.map(s => s.fn).sort(), ['edit', 'operate']);
            // 先比列集合、再比是哪一行：少选了列时失败信息直接指到「列不一致」
            for (const s of seen) { assert.deepEqual(s.keys, cols, `${s.fn} 拿到的列与表的列不一致`); assert.equal(s.id, idB); assert.equal(s.name, 'ps_row_b'); }
        } finally { if (app) await app.close(); await u.close(); }
    });
    // 上面几条用的都是注入的锁（替身或临时库自建的锁）；「路由拿到的就是模型中心那把共用锁」只由 server.js 的挂载参数决定，这里直接钉住它
    await check('E 共用锁：server.js 里工厂名与模块文件名各只出现一次，挂载行顶格、单行，参数逐项全等（共用锁 mcWriteLock、共用连接的 dbGetAsync、鉴权器、两个判定函数本身、日志）', async () => {
        const problems = mountProblems(readServerSource());
        assert.deepEqual(problems, [], '不成立的条目：' + problems.join(','));
    });
    await check('E 判别力：挂载行换一把锁 / 后面再写一个同名属性盖掉共用锁 / 用展开盖掉 / 判定函数对调 / 换连接 / 行被注释掉 / 挂载两次 / 没有挂载 / 用别名另挂一次 / 多一个空格另挂一次 / 放进条件分支，各自恰在对应条目上失败', async () => {
        const src = readServerSource().replace(/\r\n/g, '\n'), line = src.split('\n').find(l => l.includes('createModelPageStateRouter('));
        assert(line && line.includes('writeLock: mcWriteLock'), '前提：真实挂载行里有 writeLock: mcWriteLock');
        const swap = (from, to) => { assert.equal(line.split(from).length, 2, `前提：挂载行里「${from}」恰好出现一次`); return src.replace(line, () => line.replace(from, () => to)); };
        assert.deepEqual(mountProblems(swap('writeLock: mcWriteLock', 'writeLock: createWriteLock()')), ['shared-lock']);
        assert.deepEqual(mountProblems(swap(' logger }', ' logger, writeLock: otherLock }')), ['shared-lock']);
        assert.deepEqual(mountProblems(swap(' logger }', ' logger, ...overrides }')), ['unknown-arg']);
        assert.deepEqual(mountProblems(swap('canEditModel, canOperateModel', 'canEditModel: canOperateModel, canOperateModel: canEditModel')), ['judges-as-is']);
        assert.deepEqual(mountProblems(swap('get: dbGetAsync', 'get: otherGet')), ['shared-connection']);
        assert.deepEqual(mountProblems(src.replace(line, () => '// ' + line)), ['mount-shape']);
        assert.deepEqual(mountProblems(src.replace(line, () => line + '\n' + line)), ['mount-once']);
        assert.deepEqual(mountProblems(src.replace(line, () => '')), ['mount-once']);
        // 在真实挂载行之前另挂一次（先挂的会抢先处理请求）：用别名、或函数名与括号之间多一个空格
        const alias = "const { createModelPageStateRouter: mkPs } = require('./routes/model-center/model-page-state');\napp.use(mkPs({ writeLock: otherLock, get: dbGetAsync, authenticateToken, canEditModel, canOperateModel, logger }));";
        assert.deepEqual(mountProblems(src.replace(line, () => alias + '\n' + line)), ['mount-once']);
        assert.deepEqual(mountProblems(src.replace(line, () => line.replace('createModelPageStateRouter(', () => 'createModelPageStateRouter (').replace('mcWriteLock', () => 'otherLock') + '\n' + line)), ['mount-once']);
        assert.deepEqual(mountProblems(src.replace(line, () => 'if (process.env.X) {\n    ' + line + '\n}')), ['mount-top-level']);
    });
}
/**
 * 读 server.js 文本，核对本路由的挂载；返回不成立的条目名（空数组 = 全部成立）。
 * 参数按「逐项全等」核对，不是「包含」：每个属性名恰好出现一次、写法与期望逐字相同、没有期望之外的项
 * （同名属性写两次后一个会盖掉前一个；展开写法同理——这两种都要判红）。
 */
function mountProblems(serverSource) {
    const text = serverSource.replace(/\r\n/g, '\n'), lines = text.split('\n').filter(l => l.includes('createModelPageStateRouter('));
    // 整个文件里工厂名与模块文件名各恰好出现一次：用别名再挂一次、函数名后多一个空格再挂一次，都会让次数对不上
    const count = re => (text.match(re) || []).length;
    if (lines.length !== 1 || count(/\bcreateModelPageStateRouter\b/g) !== 1 || count(/model-page-state/g) !== 1) return ['mount-once'];
    // 挂载行顶格写（粗略拦住「放进代码块 / 条件分支 / 函数体」；顶格写的代码块里遮蔽同名变量这种写法文本检查拦不住）
    if (lines[0] !== lines[0].trimStart()) return ['mount-top-level'];
    const m =/^app\.use\(require\('\.\/routes\/model-center\/model-page-state'\)\.createModelPageStateRouter\(\{([^{}]*)\}\)\);$/.exec(lines[0].trim());
    if (!m) return ['mount-shape'];
    const want = { writeLock: ['writeLock: mcWriteLock', 'shared-lock'], get: ['get: dbGetAsync', 'shared-connection'], authenticateToken: ['authenticateToken', 'auth'], canEditModel: ['canEditModel', 'judges-as-is'], canOperateModel: ['canOperateModel', 'judges-as-is'], logger: ['logger', 'logger'] };
    const args = m[1].split(',').map(s => s.trim()).filter(Boolean), keyOf = a => a.split(':')[0].trim(), problems = [];
    for (const [key, [text, item]] of Object.entries(want)) {
        const hits = args.filter(a => keyOf(a) === key);
        if ((hits.length !== 1 || hits[0] !== text) && !problems.includes(item)) problems.push(item);
    }
    if (args.some(a => !Object.prototype.hasOwnProperty.call(want, keyOf(a)))) problems.push('unknown-arg');
    return problems;
}

// ───────────── C3f-2a：上线判定三项（进程内临时应用 + 私有内存库；变异只打这一组） ─────────────
async function gateRecord(u, id, { rev, result = 'pass', phase = 'all', time = '2026-11-10 12:00:00', invalidated = 0 } = {}) {
    const m = await u.get('SELECT config_rev FROM data_models WHERE id=?', [id]);
    return (await u.run('INSERT INTO model_test_records(model_id,config_rev,overall_result,detail_json,test_time,invalidated,total_rows,test_user) VALUES(?,?,?,?,?,?,?,?)', [id, rev === undefined ? m.config_rev : rev, result, JSON.stringify({ phase }), time, invalidated, 3, 'unit'])).lastID;
}
/** 在私有内存库里造出 GATE_EXPECT 的每种状态；返回 { id, rev }，rev = 上线时该带的 expected_config_rev */
async function gateFixture(u, kind) {
    const base = { status: 'DEVELOPING', source_system: null };
    if (kind === 'ads') return { id: await u.insertModel({ ...base, layer: 'ADS' }), rev: 1 };
    if (kind === 'companion') { const parent = await u.insertModel({ ...base, table_name: 'g_parent' }); return { id: await u.insertModel({ ...base, table_name: 'g_child', companion_of: parent }), rev: 1 }; }
    const id = await u.insertModel(base);
    if (kind === 'noPackage') { await gateRecord(u, id); return { id, rev: 1 }; }
    if (kind === 'beforePackage') { const rid = await gateRecord(u, id); await seedCurrentPackage(u.run, u.get, id, { floor: rid }); return { id, rev: 1 }; }
    if (kind === 'stale') {   // 与真实保存一致：新版本包的下限 = 保存时的最大记录号，旧记录在下限之外
        const old = await gateRecord(u, id); await seedCurrentPackage(u.run, u.get, id, { floor: old }); await u.run('UPDATE data_models SET config_rev=2 WHERE id=?', [id]); return { id, rev: 2 };
    }
    await seedCurrentPackage(u.run, u.get, id);
    if (kind === 'pass' || kind === 'warn' || kind === 'fail') await gateRecord(u, id, { result: kind });
    if (kind === 'partial') await gateRecord(u, id, { phase: 'structure' });
    if (kind === 'pkgInvalid') { await gateRecord(u, id); await u.run("UPDATE data_models SET source_table='changed' WHERE id=?", [id]); }
    return { id, rev: 1 };
}
/** 本路由 + 上线服务共用同一把锁、同一个私有内存库；两个判定函数恒真，权限不是本组要测的 */
async function withGateApp(fn) {
    const u = await openUnitDb(); let app;
    try {
        const s = u.service(), always = () => true;
        app = await listenApp(a => a.use(createModelPageStateRouter({ writeLock: s.lock, get: u.get, authenticateToken: fakeAuth, canEditModel: always, canOperateModel: always, logger: quietLogger })));
        const pub = createPublishService({ writeLock: s.lock, get: u.get, all: u.all, run: u.run, canOperateModel: always, logger: quietLogger });
        return await fn({ u, base: app.base, pub });
    } finally { if (app) await app.close(); await u.close(); }
}
async function pageStateOf(base, id) { const r = await fetch(`${base}/api/models/${id}/page-state`, { headers: { Authorization: 'Bearer admin' } }); assert.equal(r.status, 200); return r.json(); }
/** 页面确认提醒时带的记录集：取自 page-state 的 online_gate.package_acceptance（决定性记录、结构、数据三个编号，去空值、去重）；不需要确认时不带 */
function ackIdsOfGate(og) {
    if (!og || og.need_ack !== true) return undefined;
    const a = og.package_acceptance || {};
    return [...new Set([a.decisiveRecordId, a.stageDetail?.structure?.id, a.stageDetail?.data?.id].filter(v => v != null))];
}
/** 进程内上线服务：成功返回 { ok:true }；被拒返回 { ok:false, code, msg, extra } */
async function tryOnline(pub, id, rev, ack, ackRecordIds) {
    try { const r = await pub.goOnline({ id, expectedConfigRev: rev, user: FAKE_USERS.admin, userName: 'unit', ackWarn: ack, ackRecordIds }); return r.status === 200 ? { ok: true, already: !!(r.body && r.body.already_online === true) } : { ok: false, code: r.body.code, msg: r.body.error, extra: r.body }; }
    catch (e) { return { ok: false, code: e.code, msg: e.message, extra: e.extra }; }
}
async function gateUnitChecks() {
    for (const kind of Object.keys(GATE_EXPECT)) await check(`F 上线判定 ${kind}：三项取值与绝对期望相同、与上线接口对拍、读取不写库`, async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const { id, rev } = await gateFixture(u, kind), before = await u.state(); u.clear();
            const body = await pageStateOf(base, id);
            assert.equal(body.id, id); assertGateExpect(kind, body, rev);
            assert.equal(await u.state(), before, '读取不得改库'); assert.deepEqual(u.tx(), [], '读取不得开事务');
            assertGateParity(kind, body, await tryOnline(pub, id, rev, body.online_gate.need_ack, ackIdsOfGate(body.online_gate)));
        });
    });
    await check('F 通过有提醒：没带确认被拒（MC_ACK_WARN_REQUIRED），带确认成功；need_ack 与此一致', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const { id, rev } = await gateFixture(u, 'warn'), body = await pageStateOf(base, id);
            assert.equal(body.online_gate.need_ack, true);
            const refused = await tryOnline(pub, id, rev, false); assert.equal(refused.ok, false); assert.equal(refused.code, 'MC_ACK_WARN_REQUIRED');
            assert.equal((await tryOnline(pub, id, rev, true)).code, 'MC_ACK_RECORDS_MISMATCH');   // W1：确认了提醒但不带记录集，服务端不收
            assert.equal((await tryOnline(pub, id, rev, true, ackIdsOfGate(body.online_gate))).ok, true);
        });
    });
    await check('F package 各字段取自当前版本包行；script_count 是脚本条数；没有 scripts 正文', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'pass'), body = await pageStateOf(base, id), row = await u.get('SELECT * FROM model_versions WHERE model_id=?', [id]);
            assert.deepEqual(body.package, { id: row.id, config_rev: row.config_rev, valid: true, origin: row.origin, created_at: row.created_at, created_by_name: row.created_by_name, script_count: 1, table_comment: row.table_comment });
            assert.equal(body.package.origin, 'migration_files');
            assert(!JSON.stringify(body).includes('SELECT 1'), '不得带脚本正文');
        });
    });
    // ---- C4c：package.table_comment 与 legacy_package_id（模型页页头提醒 ③ ④ 用）
    const legacyRow = async (u, id, origin = 'migration_legacy_files') => {   // 往这个模型再写一条版本包，不动 current_package_id（seedCurrentPackage 会把它改指向新包，写完改回去）
        const keep = (await u.get('SELECT current_package_id AS p FROM data_models WHERE id=?', [id])).p;
        const pid = await seedCurrentPackage(u.run, u.get, id, { origin });
        await u.run('UPDATE data_models SET current_package_id=? WHERE id=?', [keep, id]);
        return pid;
    };
    await check('C4c package.table_comment 是当前版本包行的表描述原值：有值原样回、NULL 回 null、空串回空串；与模型行的表描述无关', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'pass'), pkgId = (await u.get('SELECT current_package_id AS p FROM data_models WHERE id=?', [id])).p;
            for (const v of ['包里的描述', null, '']) {
                await u.run('UPDATE model_versions SET table_comment=? WHERE id=?', [v, pkgId]);
                const body = await pageStateOf(base, id);
                assert.strictEqual(body.package.table_comment, v, `包的表描述 ${JSON.stringify(v)}`);
            }
            await u.run('UPDATE data_models SET table_comment=? WHERE id=?', ['模型行自己改过的描述', id]);
            assert.strictEqual((await pageStateOf(base, id)).package.table_comment, '', '改模型行不影响回的包表描述');
        });
    });
    await check('C4c 没有当前版本包：package 为 null（没有 table_comment 可读），legacy_package_id 为 null', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'noPackage'), body = await pageStateOf(base, id);
            assert.strictEqual(body.package, null); assert.strictEqual(body.legacy_package_id, null); assertGateShape(body);
        });
    });
    await check('C4c legacy_package_id：没有原样包为 null；有原样包回它的编号（与当前包不是同一条）；多条原样包取编号最大的；别的来源的包不算', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'pass'), cur = (await u.get('SELECT current_package_id AS p FROM data_models WHERE id=?', [id])).p;
            let body = await pageStateOf(base, id);
            assert.strictEqual(body.legacy_package_id, null, '只有当前包（migration_files）时没有原样包'); assertGateShape(body);
            await legacyRow(u, id, 'save'); await legacyRow(u, id, 'backfill');   // 单元库里的模型是登记实现（custom），migration_generated 对它不合法，这里用别的来源
            assert.strictEqual((await pageStateOf(base, id)).legacy_package_id, null, '来源不是 migration_legacy_files 的包不算');
            const first = await legacyRow(u, id);
            body = await pageStateOf(base, id);
            assert.strictEqual(body.legacy_package_id, first); assert.notEqual(body.legacy_package_id, cur); assert.equal(body.package.id, cur, '当前包不变');
            const second = await legacyRow(u, id);
            assert(second > first); body = await pageStateOf(base, id);
            assert.strictEqual(body.legacy_package_id, second, '多条取编号最大的');
            await legacyRow(u, id, 'migration_files');   // 编号更大但来源不同：不改变结果
            assert.strictEqual((await pageStateOf(base, id)).legacy_package_id, second);
        });
    });
    await check('C4c legacy_package_id 只看本模型自己的版本包：别的模型有原样包不串过来，没有当前包而有原样包时 package 为 null、legacy_package_id 照给', async () => {
        await withGateApp(async ({ u, base }) => {
            const a = await gateFixture(u, 'pass'), b = await u.insertModel({ table_name: 'g_other_legacy', status: 'DEVELOPING', source_system: null });
            const bLegacy = await legacyRow(u, b), aBefore = await pageStateOf(base, a.id);
            assert.strictEqual(aBefore.legacy_package_id, null, 'A 没有原样包，B 的不串过来');
            assert.strictEqual((await pageStateOf(base, b)).legacy_package_id, bLegacy);
            const bBody = await pageStateOf(base, b);
            assert.strictEqual(bBody.package, null, 'B 没有当前包');
            const aLegacy = await legacyRow(u, a.id);
            assert.strictEqual((await pageStateOf(base, a.id)).legacy_package_id, aLegacy); assert.strictEqual((await pageStateOf(base, b)).legacy_package_id, bLegacy);
            assert.notEqual(aLegacy, bLegacy);
        });
    });
    await check('C4c 有迁移原样包时 page-state 给出 legacy_package_id，读取不改库、不开事务', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'pass'); await legacyRow(u, id);
            const before = await u.state(); u.clear();
            const body = await pageStateOf(base, id);
            assert(body.legacy_package_id > 0); assert.equal(await u.state(), before, '读取不得改库'); assert.deepEqual(u.tx(), [], '读取不得开事务');
        });
    });
    await check('F latest_acceptance 取最近一条未失效且参与判定的记录：跳过已失效的、跳过语义确认记录；字段取自记录行', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'none');
            const r1 = await gateRecord(u, id, { time: '2026-11-10 12:00:00', result: 'pass' });
            await gateRecord(u, id, { time: '2026-11-10 13:00:00', result: 'fail', invalidated: 1 });
            await gateRecord(u, id, { time: '2026-11-10 14:00:00', result: 'pass', phase: 'semantic' });
            let body = await pageStateOf(base, id);
            assert.deepEqual(body.latest_acceptance, { record_id: r1, config_rev: 1, overall_result: 'pass', phase: 'all', test_time: '2026-11-10 12:00:00', test_user: 'unit' });
            const r4 = await gateRecord(u, id, { time: '2026-11-10 15:00:00', result: 'warn', phase: 'data' });
            body = await pageStateOf(base, id);
            assert.equal(body.latest_acceptance.record_id, r4); assert.equal(body.latest_acceptance.overall_result, 'warn'); assert.equal(body.latest_acceptance.phase, 'data');
        });
    });
    // ---- codex 112A 修订：already_online、跨模型引用的版本包、script_count 只对数组计数
    const aoModel = async (u, { child = null } = {}) => {   // 已上线的 v1（版本包有效、验收通过），可带一个伴生表
        const id = await u.insertModel({ status: 'ONLINE', source_system: null, online_rev: 1 });
        await seedCurrentPackage(u.run, u.get, id); await gateRecord(u, id, { result: 'pass' });
        if (child) await u.insertModel({ table_name: 'g_child', companion_of: id, status: child, online_rev: child === 'ONLINE' ? 1 : null });
        return id;
    };
    await check('F already_online ①：主表与伴生表都已上线同版本 → 真；紧接着 go-online 返回 200 already_online', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const id = await aoModel(u, { child: 'ONLINE' }), body = await pageStateOf(base, id);
            assertGateShape(body); assert.strictEqual(body.online_gate.already_online, true);
            const r = await tryOnline(pub, id, 1, false); assert.equal(r.ok, true); assert.strictEqual(r.already, true);
        });
    });
    await check('F already_online ②：主表已上线同版本、有一条伴生表是 OFFLINE → 假；go-online 不是 already_online（真的执行上线）', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const id = await aoModel(u, { child: 'OFFLINE' }), body = await pageStateOf(base, id);
            assert.strictEqual(body.online_gate.already_online, false);
            const r = await tryOnline(pub, id, 1, false); assert.equal(r.ok, true); assert.strictEqual(r.already, false);
        });
    });
    await check('F already_online ③：已上线同版本但版本包失效 → 假；go-online 返回 PACKAGE_MISSING_OR_STALE', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const id = await aoModel(u); await u.run("UPDATE data_models SET source_table='changed' WHERE id=?", [id]);
            const body = await pageStateOf(base, id);
            assert.strictEqual(body.online_gate.already_online, false); assert.equal(body.online_gate.block_code, 'PACKAGE_MISSING_OR_STALE');
            const r = await tryOnline(pub, id, 1, false); assert.equal(r.ok, false); assert.equal(r.code, 'PACKAGE_MISSING_OR_STALE');
        });
    });
    await check('F already_online ④：已上线后又保存了新版本（config_rev 已到 2、online_rev 仍是 1）→ 假；go-online 不是 already_online', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const id = await aoModel(u); await u.run('UPDATE data_models SET config_rev=2 WHERE id=?', [id]);
            const body = await pageStateOf(base, id);
            assert.strictEqual(body.online_gate.already_online, false);
            const r = await tryOnline(pub, id, 2, false); assert.notStrictEqual(r.already, true);
        });
    });
    await check('F already_online：没上线的模型（开发中）→ 假', async () => {
        await withGateApp(async ({ u, base }) => { const { id } = await gateFixture(u, 'pass'); assert.strictEqual((await pageStateOf(base, id)).online_gate.already_online, false); });
    });
    await check('F 跨模型引用：模型的 current_package_id 指向别的模型的版本包 → package 为 null、block_code 是 PACKAGE_MISSING_OR_STALE，go-online 得到同样的码', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const a = await gateFixture(u, 'pass'), pkgA = (await u.get('SELECT current_package_id AS p FROM data_models WHERE id=?', [a.id])).p;
            const b = await u.insertModel({ table_name: 'g_other', status: 'DEVELOPING', source_system: null }); await gateRecord(u, b);
            await u.run('UPDATE data_models SET current_package_id=? WHERE id=?', [pkgA, b]);
            const body = await pageStateOf(base, b);
            assert.strictEqual(body.package, null); assert.equal(body.online_gate.block_code, 'PACKAGE_MISSING_OR_STALE'); assert.equal(body.online_gate.can_online, false);
            assert(!JSON.stringify(body).includes('migration_files'), '别的模型的包信息（来源）不得出现在回包里');
            const r = await tryOnline(pub, b, 1, false); assert.equal(r.ok, false); assert.equal(r.code, 'PACKAGE_MISSING_OR_STALE');
        });
    });
    // 112A LOW：scripts 列有 CHECK(json_valid(scripts) AND json_type(scripts) = 'array')，库里造不出「合法 JSON 但不是数组」的行（下面第一条断言证明这一点），所以 SQL 里的「只对数组计数」是防御写法，这里只核数组的条数
    await check('F script_count 是数组的条数；库的 CHECK 约束不允许 scripts 不是数组（防御写法的前提）', async () => {
        await withGateApp(async ({ u, base }) => {
            const { id } = await gateFixture(u, 'pass');
            await assert.rejects(u.run("UPDATE model_versions SET scripts='{}' WHERE model_id=?", [id]), /CHECK constraint failed/);
            await u.run("UPDATE model_versions SET scripts='[{\"name\":\"a.sql\"},{\"name\":\"b.sql\"}]' WHERE model_id=?", [id]); assert.strictEqual((await pageStateOf(base, id)).package.script_count, 2);
        });
    });
    await check('F 对拍（只对拍、不设绝对期望）：同一个模型下有已失效的未通过记录、版本号为 NULL 的通过记录、detail_json 不是合法 JSON 的通过记录——page-state 与上线接口判定一致', async () => {
        await withGateApp(async ({ u, base, pub }) => {
            const { id, rev } = await gateFixture(u, 'none');
            await gateRecord(u, id, { result: 'fail', invalidated: 1, time: '2026-11-10 13:00:00' });
            await gateRecord(u, id, { rev: null, result: 'pass', time: '2026-11-10 14:00:00' });
            await u.run('INSERT INTO model_test_records(model_id,config_rev,overall_result,detail_json,test_time,invalidated,total_rows,test_user) VALUES(?,?,?,?,?,?,?,?)', [id, 1, 'pass', 'not json "phase":"all"', '2026-11-10 15:00:00', 0, 3, 'unit']);
            const body = await pageStateOf(base, id);
            assertGateShape(body);
            assertGateParity('mixed', body, await tryOnline(pub, id, rev, body.online_gate.need_ack, ackIdsOfGate(body.online_gate)));
        });
    });
    await check('F 没有验收记录：latest_acceptance 为 null，online_gate.acceptance 照样给出（none）', async () => {
        await withGateApp(async ({ u, base }) => { const { id } = await gateFixture(u, 'none'), body = await pageStateOf(base, id); assert.equal(body.latest_acceptance, null); assert.equal(body.online_gate.acceptance.state, 'none'); });
    });
}

// ───────────── 真实临时实例 ─────────────
async function httpChecks() {
    // 会抛错的初始化（随机前缀）放在打开实例库之前；打开之后到进入 try 之间只有函数定义，其后任何一步抛错都不会跳过清理与关库
    const ids = [], companionIds = [], prefix = 'mcps' + crypto.randomBytes(4).toString('hex');
    const db = await fx.openInstanceDb(fx.DB_PATH);
    const run = (sql, p = []) => new Promise((resolve, reject) => db.run(sql, p, function (e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const get = (sql, p = []) => new Promise((resolve, reject) => db.get(sql, p, (e, r) => e ? reject(e) : resolve(r)));
    const make = async (patch = {}) => {
        const m = { layer: 'DWD', status: 'CREATED', config_mode: 'custom', update_cycle: 'df', created_by_id: 1, tech_owner: null, companion_of: null, is_deleted: 0, ...patch };
        const keys = Object.keys(m).concat('table_name');
        const r = await run(`INSERT INTO data_models(${keys.join(',')}) VALUES(${keys.map(() => '?').join(',')})`, [...Object.values(m), prefix + '_' + ids.length]);
        ids.push(r.lastID); if (m.companion_of != null) companionIds.push(r.lastID); return r.lastID;
    };
    try {
        const BASE = fx.BASE, secret = testEnv.env().jwtSecret;
        const probeFile = path.join(testEnv.env().dataDir, PROBE_LOG_FILE), probeOffset = fs.statSync(probeFile).size;
        const call = (method, url, tok, body) => fx.apiCall(method, url, tok, body);
        const norm = v => v ? String(v).trim().toLowerCase() : '';
        const snap = async id => JSON.stringify([await get('SELECT * FROM data_models WHERE id=?', [id]), (await get('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id=?', [id])).n, (await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [id])).n]);
        // 账号：取夹具里现有用户；核对角色与显示名互不相同（口径是显示名 trim + 不区分大小写，名字撞了矩阵就不成立）
        const roster = { admin: fx.ADMIN_ID, owner: fx.CONTACT_ID, creator: fx.DEV1_ID, publisher: fx.PUBLISHER_ID, viewer: fx.VIEWER2_ID, other: fx.EXPORTER_ID };
        const wantRole = { admin: 'admin', owner: 'user', creator: 'user', publisher: 'publisher', viewer: 'viewer', other: 'user' };
        const users = {}, tokens = {};
        for (const [who, uid] of Object.entries(roster)) {
            const u = await get('SELECT id, username, display_name, role, status FROM users WHERE id=?', [uid]);
            assert(u, `实例库没有用户 ${uid}`); assert.equal(u.role, wantRole[who], `${who} 角色`); assert.equal(u.status, 'active', `${who} 状态`);
            users[who] = u; tokens[who] = await fx.signAs(uid);
        }
        const names = Object.values(users).map(u => norm(u.display_name || u.username));
        assert.equal(new Set(names).size, 6, '六个账号的显示名（trim + 小写）必须互不相同：' + names.join('|'));
        const nameOf = who => users[who].display_name || users[who].username;
        // 一组模型：覆盖 MATRIX 用到的四种模型；patch 用来造伴生表 / ADS 版本
        const makeSet = async (patch = {}) => ({
            main: await make({ ...patch, tech_owner: nameOf('owner'), created_by_id: users.creator.id, table_comment: 'ps' }),
            viewer: await make({ ...patch, tech_owner: nameOf('viewer'), created_by_id: users.viewer.id, table_comment: 'ps' }),
            pubCreator: await make({ ...patch, tech_owner: nameOf('owner'), created_by_id: users.publisher.id, table_comment: 'ps' }),
            pubOwner: await make({ ...patch, tech_owner: nameOf('publisher'), created_by_id: users.creator.id, table_comment: 'ps' }),
        });
        const models = await makeSet(), mainId = models.main;

        // A. 能力矩阵 16 格
        const matrix = await runMatrix(BASE, tokens, models);
        await check('A 矩阵：共 16 格', async () => assert.equal(matrix.total, 16));
        for (const c of matrix.cells) await check('A 矩阵 ' + c.cell, async () => assert(c.ok, c.detail));
        await check('A 响应的 id 与 abilities.{edit,operate} 不变，值是布尔；C3f-2a 起另有 package / online_gate / latest_acceptance 三个键，C4c 起再加 legacy_package_id（只此六个顶层键）', async () => {
            const r = await call('GET', `/api/models/${mainId}/page-state`, tokens.admin);
            assert.equal(r.status, 200); assert.deepEqual(Object.keys(r.body).sort(), ['abilities', 'id', 'latest_acceptance', 'legacy_package_id', 'online_gate', 'package']); assert.deepEqual(Object.keys(r.body.abilities).sort(), ['edit', 'operate']);
            assert.equal(typeof r.body.id, 'number'); assert.equal(typeof r.body.abilities.edit, 'boolean'); assert.equal(typeof r.body.abilities.operate, 'boolean');
        });
        // 口径：令牌里的 display_name / id 由测试自己签（用户行仍取现有活跃用户，满足鉴权器的实时校验）
        const mint = (id, display_name, username = 'ps_probe') => jwt.sign({ id, username, display_name, role: 'user' }, secret, { expiresIn: '1h' });
        await check('A 口径：tech_owner 前后带空格、大小写不同，技术负责人仍为 edit:true operate:true', async () => {
            const id = await make({ tech_owner: '  zhang SAN pagestate  ', created_by_id: 1 });
            const r = await call('GET', `/api/models/${id}/page-state`, mint(users.owner.id, 'Zhang San PageState'));
            assert.equal(r.status, 200); assert.deepEqual(r.body.abilities, { edit: true, operate: true });
        });
        await check('A 口径：created_by_id 在库里是数字、令牌里的 id 是字符串，创建者仍为 edit:true（operate:false）', async () => {
            const id = await make({ tech_owner: 'someone else', created_by_id: users.creator.id });
            assert.equal(typeof (await get('SELECT created_by_id FROM data_models WHERE id=?', [id])).created_by_id, 'number');
            const r = await call('GET', `/api/models/${id}/page-state`, mint(String(users.creator.id), 'no match name'));
            assert.equal(r.status, 200); assert.deepEqual(r.body.abilities, { edit: true, operate: false });
        });
        for (const [label, value] of [['空串', ''], ['NULL', null]]) {
            await check(`A 口径：tech_owner 为${label}时，无关用户两项都是 false`, async () => {
                const id = await make({ tech_owner: value, created_by_id: 1 });
                const r = await call('GET', `/api/models/${id}/page-state`, tokens.other);
                assert.equal(r.status, 200); assert.deepEqual(r.body.abilities, { edit: false, operate: false });
            });
        }

        // B. 与真实写接口对拍（两组请求都不得改库）
        const staleOf = async id => (await get('SELECT config_rev FROM data_models WHERE id=?', [id])).config_rev + 1000;
        for (const row of MATRIX) {
            const id = models[row.model], label = rowLabel(row);
            await check(`B 对拍 ${label}：edit / operate 与真实写接口的拒绝结果相反，库不变`, async () => {
                const before = await snap(id);
                const ps = await call('GET', `/api/models/${id}/page-state`, tokens[row.who]);
                assert.equal(ps.status, 200);
                const put = await call('PUT', `/api/models/${id}`, tokens[row.who], {});
                const goOnline = await call('POST', `/api/models/${id}/go-online`, tokens[row.who], { expected_config_rev: await staleOf(id) });
                if (ps.body.abilities.edit) { assert.equal(put.status, 200); assert.equal(put.body.noChange, true); } else { assert.equal(put.status, 403); if (row.who !== 'viewer') assert.equal(put.body.code, 'MC_INFO_FORBIDDEN'); }
                assert.equal(ps.body.abilities.edit, put.status !== 403, 'edit 必须与 PUT 是否 403 相反');
                if (ps.body.abilities.operate) { assert.equal(goOnline.status, 409); assert.equal(goOnline.body.code, 'CONFIG_REV_STALE'); } else { assert.equal(goOnline.status, 403); assert.equal(goOnline.body.code, 'MC_PUBLISH_FORBIDDEN'); }
                assert.equal(ps.body.abilities.operate, goOnline.status !== 403, 'operate 必须与 go-online 是否 403 相反');
                assert.equal(await snap(id), before, '对拍前后模型行 / 变更日志 / 版本包行数必须完全相同');
            });
        }

        // C. 错误形态
        await check('C 无 Authorization 头 401，含错误码', async () => {
            const r = await fetch(`${BASE}/api/models/${mainId}/page-state`); assert.equal(r.status, 401); assert.deepEqual(await r.json(), { error: '请先登录', code: 'MC_PAGE_STATE_AUTH_REQUIRED' });
        });
        await check('C 带头但令牌无效：由鉴权器决定（403）', async () => {
            const r = await fetch(`${BASE}/api/models/${mainId}/page-state`, { headers: { Authorization: 'Bearer not-a-token' } }); assert.equal(r.status, 403);
        });
        for (const bad of ['abc', '0', '-1', '1.5']) {
            await check(`C id=${bad} 返回 400 MC_PAGE_STATE_REQUEST_INVALID`, async () => {
                const r = await call('GET', `/api/models/${bad}/page-state`, tokens.admin); assert.equal(r.status, 400); assert.equal(r.body.code, 'MC_PAGE_STATE_REQUEST_INVALID');
            });
        }
        await check('C 不存在的 id 返回 404 MC_MODEL_NOT_FOUND', async () => {
            const r = await call('GET', '/api/models/999999999/page-state', tokens.admin); assert.equal(r.status, 404); assert.deepEqual(r.body, { error: '模型不存在', code: 'MC_MODEL_NOT_FOUND' });
        });
        await check('C 软删除后 404 MC_MODEL_NOT_FOUND', async () => {
            const id = await make({ tech_owner: nameOf('owner'), created_by_id: users.creator.id });
            assert.equal((await call('GET', `/api/models/${id}/page-state`, tokens.admin)).status, 200);
            await run('UPDATE data_models SET is_deleted=1 WHERE id=?', [id]);
            const r = await call('GET', `/api/models/${id}/page-state`, tokens.admin); assert.equal(r.status, 404); assert.equal(r.body.code, 'MC_MODEL_NOT_FOUND');
        });
        // 伴生表、ADS 不做特殊处理：期望值就是 MATRIX 里写死的两个函数结果，同样跑完整 16 格（含发布者是创建者 / 技术负责人两行）
        const companionSet = await makeSet({ companion_of: mainId, config_mode: 'companion' });
        for (const c of (await runMatrix(BASE, tokens, companionSet)).cells) await check('C 伴生表行 ' + c.cell, async () => assert(c.ok, c.detail));
        const adsSet = await makeSet({ layer: 'ADS' });
        for (const c of (await runMatrix(BASE, tokens, adsSet)).cells) await check('C ADS 行 ' + c.cell, async () => assert(c.ok, c.detail));
        // F. C3f-2a：真实实例上，同一份夹具先读 page-state、再调 go-online（真实的保存版本造包，直接往库里插验收记录）
        let gateN = 0;
        const apiModel = async () => { const r = await call('POST', '/api/models', tokens.admin, { table_name: `${prefix}_g${++gateN}`, layer: 'DWD', config_mode: 'custom', tech_owner: nameOf('owner') }); assert.equal(r.status, 200, JSON.stringify(r.body)); ids.push(r.body.id); return r.body.id; };
        const saveV = async (id, rev, sql) => { const r = await call('POST', `/api/models/${id}/save-version`, tokens.admin, { expected_config_rev: rev, config: {}, scripts: { 'a.sql': sql } }); assert.equal(r.status, 200, JSON.stringify(r.body)); };
        const rec = async (id, rev, { result = 'pass', phase = 'all', time = '2026-11-10 12:00:00' } = {}) => (await run('INSERT INTO model_test_records(model_id,table_name,config_rev,overall_result,detail_json,test_time,test_user) VALUES(?,?,?,?,?,?,?)', [id, 'x', rev, result, JSON.stringify({ phase }), time, 'http'])).lastID;
        const httpGate = async kind => {
            if (kind === 'ads') return { id: await make({ layer: 'ADS', tech_owner: nameOf('owner') }), rev: 1 };
            if (kind === 'companion') return { id: await make({ companion_of: mainId, config_mode: 'companion', tech_owner: nameOf('owner') }), rev: 1 };
            const id = await apiModel();
            if (kind === 'noPackage') { await rec(id, 1); return { id, rev: 1 }; }
            if (kind === 'beforePackage') { await rec(id, 2); await saveV(id, 1, 'SELECT 1'); return { id, rev: 2 }; }   // 记录先于版本包建立，且版本号恰是保存后的 2：全集通过、下限没有
            await saveV(id, 1, 'SELECT 1');
            if (kind === 'pass' || kind === 'warn' || kind === 'fail') await rec(id, 2, { result: kind });
            if (kind === 'partial') await rec(id, 2, { phase: 'structure' });
            if (kind === 'stale') { await rec(id, 2); await saveV(id, 2, 'SELECT 2'); return { id, rev: 3 }; }
            if (kind === 'pkgInvalid') { await rec(id, 2); await run("UPDATE data_models SET source_table='changed' WHERE id=?", [id]); }
            return { id, rev: 2 };
        };
        for (const kind of Object.keys(GATE_EXPECT)) await check(`F HTTP 上线判定 ${kind}：page-state 三项与绝对期望相同，紧接着 go-online 的结果与 can_online 一致`, async () => {
            const { id, rev } = await httpGate(kind), ps = await call('GET', `/api/models/${id}/page-state`, tokens.admin);
            assert.equal(ps.status, 200); assert.equal(ps.body.id, id); assertGateExpect(kind, ps.body, rev);
            if (ps.body.package) { const m = await get('SELECT current_package_id FROM data_models WHERE id=?', [id]); assert.equal(ps.body.package.id, m.current_package_id); assert.equal(ps.body.package.script_count, 1); const pk = await get('SELECT table_comment FROM model_versions WHERE id=?', [m.current_package_id]); assert.strictEqual(ps.body.package.table_comment, pk.table_comment, 'C4c：package.table_comment 取自版本包行（真实 save-version 建的包）'); }
            assert.strictEqual(ps.body.legacy_package_id, null, 'C4c：真实保存建的包没有迁移原样包');
            const r = await call('POST', `/api/models/${id}/go-online`, tokens.admin, { expected_config_rev: rev, ack_warn: ps.body.online_gate.need_ack, ...(ps.body.online_gate.need_ack ? { ack_record_ids: ackIdsOfGate(ps.body.online_gate) } : {}) });   // W1：需要确认时带 page-state 给出的记录集，证明它被上线接口接受
            assertGateParity(kind, ps.body, r.status === 200 ? { ok: true } : { ok: false, code: r.body.code, msg: r.body.error, extra: r.body });
        });
        await check('F HTTP online_gate 与能力无关：没有上线能力的账号读到的 online_gate 与管理员相同（能不能点由 abilities 说，不由 can_online 说）', async () => {
            const { id } = await httpGate('warn'), a = await call('GET', `/api/models/${id}/page-state`, tokens.admin), o = await call('GET', `/api/models/${id}/page-state`, tokens.other);
            assert.equal(o.status, 200); assert.equal(o.body.abilities.operate, false); assert.deepEqual(o.body.online_gate, a.body.online_gate); assert.deepEqual(o.body.package, a.body.package);
        });
        await check('C 全程运行时探针 0 条 violation（本接口只读、不写库）', async () => {
            const lines = fs.readFileSync(probeFile).subarray(probeOffset).toString('utf8').split('\n').filter(Boolean).map(x => JSON.parse(x));
            assert.equal(lines.filter(x => x.kind === 'violation').length, 0);
        });
    } finally {
        // 清理：先删伴生表行（companion_of 有值的）再删主表行；任何一条语句失败都记一次检查失败并继续后面的行；关库放在独立的内层 finally 里，一定执行
        try {
            const step = async (what, sql, p) => { try { await run(sql, p); } catch (e) { fail++; console.error(`FAIL 清理 ${what}: ${e && e.stack}`); } };
            const order = [...companionIds, ...ids.filter(id => !companionIds.includes(id))];
            for (const id of order) {
                await step(`model_test_records #${id}`, 'DELETE FROM model_test_records WHERE model_id=?', [id]);
                await step(`model_versions #${id}`, 'DELETE FROM model_versions WHERE model_id=?', [id]);
                await step(`model_change_logs #${id}`, 'DELETE FROM model_change_logs WHERE model_id=?', [id]);
                await step(`data_models #${id}`, 'DELETE FROM data_models WHERE id=?', [id]);
            }
        } finally {
            await new Promise(r => db.close(e => { if (e) { fail++; console.error('FAIL 关闭实例库: ' + (e && e.stack)); } r(); }));
        }
    }
}

async function main() {
    await fx.ready();
    // --unit-only：只跑进程内的部分（共用锁检查 + 上线判定三项），不跑真实临时实例上的部分；变异单跑时用它省时间
    try { if (process.argv.includes('--self-test')) await selfTest(); else { await lockChecks(); await idTruthTable(); await gateUnitChecks(); if (!process.argv.includes('--unit-only')) await httpChecks(); } } finally { await fx.teardown(); }
    console.log(`verify-mc-page-state-http PASS=${pass} FAIL=${fail}`); fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) {} process.exitCode = 1; });

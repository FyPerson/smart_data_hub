#!/usr/bin/env node
/**
 * #121 C3b-2：模型页「完整 SQL」页签的纯逻辑守卫（纯 node：不起服务、不连库、不开浏览器）。
 *
 * 被测：public/assets/js/model-page-sql.js（UMD，node 里 require 得到对外函数）。
 *   ① 现场生成与服务端逐字相同：ModelPageSql.generateFor(model, api) 与 routes/model-center/script-generator.js 的
 *      createScriptGenerator().generateOutputs(model, at) 逐键逐字相同。同一时刻：服务端用 at 参数，
 *      浏览器侧把生成器放进 vm 沙箱并用同样的 Date 替身（与服务端同一种做法；真浏览器里没有替身，生成日期 / 时间两行本来就随时刻变，页面测试里用固定时钟对齐）。
 *      「逐字相同」的计数只给两侧都成功、键相同、内容逐字相同的模型；任一侧抛错（含两侧抛同一个错）一律判红并打印模型标签与两侧错误，
 *      除非该夹具登记在 EXPECTED_GEN_FAILURE 里（预期失败，单独计数并打印；现在没有这样的夹具，表为空）。
 *      模型来源：scripts/fixtures/model-script-gen/ 下全部 DWD / DIM 夹具（real-* 与 syn-*），以及 model-workbench-baseline/models.json 里全部 DWD / DIM 标准配置模型。
 *   ② 来源色条（classifyLines）：对 real-* 夹具与基线模型（全量与增量两份语句；服务端生成失败的变体同样判红，不跳过），
 *      · 每个映射字段 / 派生字段在「全量」语句里至少着色一次（覆盖率，每个模型的数字打印在输出里；没着色的字段只有登记在 KNOWN_UNCOVERED 里并写明原因才不判红）；
 *      · 逐行绑定：每个带 f:<名> 的行，<名> 必须等于这一行的输出名（守卫自己在掩码行上解析：AS 之后的标识符，DIM 无 AS 时整条投影项就是「别名.标识符」），类别等于由配置独立算出的类别；
 *      · 派生段（CASE … END AS 名）由守卫自己按文本识别，段内整段是 der；段外的 FROM / JOIN / WHERE 行不许着 der；字段行由「ref 名 = 本行输出名 + 类别 = 配置类别」管；
 *      · 段外的 FROM / JOIN / WHERE 行分别是 src / join / rule（双向：着色的都满足条件、满足条件的都着色），注释行一律不着色；
 *      · 字典常量的正反两条：把夹具里的字典关联表名换成真实名 ods_base_data_item_df 后出现 dict 行；表名是脱敏名时这些行判为 jf；
 *      · 字段类（field / dict / jf / der）的行，段外的 ref 必须精确等于 f:<这一行独立解析出的输出名>（null 或别的前缀直接判红，color-ref-line-name）；
 *      · 分类结果的形状（getCls 在返回值上逐行校验，不折成空数组、不跳过）：必须是与输入行数同长的数组，每个元素是 null 或 { k, ref }（k 在 classifyLines 实际产出的类别集合 CLASS_KINDS 里，ref 是 null 或字符串），不合格判红 classify-shape；超时判红 classify-timeout；被测函数抛错判红 exec-fail；任何非正常结果都先判红再结束这个模型，不会静默跳过后面的断言。
 *      守卫自己写一份最小的「引号感知」扫描（GUARD 段：剥注释 / 掩码字符串 / 规整空白），不调用被测的词法器。
 *   ②′ 金样快照（集合级硬门）：scripts/fixtures/model-page-sql/ 下是 DWD 52、DIM 50、DIM 55 三个真实形态模型（脱敏字典表名与真实字典表名两种口径）全量与增量语句的分类结果，每行一条「行号<TAB>类别<TAB>ref」，
 *      普通运行时逐行全等比较，逐行差异判红 golden-classify 并打印前 10 处；金样文件读不到 / 对应的分类没有跑到判红 golden-missing；目录里多出应有名单之外的文件判红 golden-extra（三个标识互相独立，分类超时 / 形状不对记在 classify-timeout / classify-shape，不混进金样标识）。
 *      金样只能由 --write-golden 生成：该模式先跑完全部独立检查（① ② ③），任何一项不过就拒绝写；再与磁盘上已有的金样逐文件比较，有差异时打印差异并拒绝写，除非显式加 --accept-golden-diff（改动金样的提交说明里要列出差异）；写完打印每个文件的行数与着色行数。普通运行从不写文件。
 *   ③ 小函数与最小例：版本包文件名 → 子页（DDL 接变更追踪 DDL；非标准文件名 / 原样迁移 / 登记实现 / 空包 / 只有变更追踪 DDL / 四种语句一种都没有（如只有质量规则）→ 对应形态）、默认子页、词法（跨行字符串 / 块注释、
 *      方括号与双引号标识符及其转义、N 前缀字符串、行数与 splitLines 一致）、字符串字面量里的 JOIN / 过滤条件 / 空白、上一行开着块注释时本行 WHERE 的过滤匹配、DROP TABLE 识别（含方括号里的 -- 漏报例、跨行字符串里整行 DROP TABLE 的误报例）、
 *      无 AS 回退、对象写法的 stateFilter、空首行过滤条件等固定例子；平台生成判据 platformGenerated（C3b-5：各来源 / 配置方式的固定例子，加与服务端 version-codec.js 的 projectionOf 的 origin × config_mode 逐格互核 platform-vs-server：
 *      页面判「是」⇒ 服务端必须 generated；页面按种类展示且服务端 generated ⇒ 页面必须「是」；服务端抛错 ⇒ 页面「否」；唯一已接受的不一致是 kind custom + 标准 save）。
 *   时限：被测页面函数的每一次调用都经 vm 带超时地跑（防挂起，不挂住守卫）——分类（classifyLines，真实夹具与注释 / FROM / JOIN 例子用默认 5 秒，过滤条件与最小例子 3 秒）超时记 classify-timeout，现场生成（generateFor）超时记 gen-timeout，其余固定例子里的页面函数（dropsTable / lexSql / describePackage / defaultSub / platformGenerated / splitLines 与导出读取，每次 3 秒）超时记 fixed-timeout，第一次超时之后不再调用；被测函数抛错记 exec-fail（生成对拍里的抛错仍按 gen-throw-* 记）。
 *   期望侧的服务端生成（routes/model-center/script-generator.js 的 generateOutputs）放进子进程批量跑（本文件的 --server-gen-child 模式，整批限时 180 秒），超时记 server-gen-timeout 并点名卡住的第一个模型，子进程异常退出记 server-gen-child，该批结果作废、守卫不再往下查。
 *
 * 用法：node scripts/verify-model-page-sql.js [--write-golden [--accept-golden-diff]]（--accept-golden-diff 不带 --write-golden 是用法错误，退出码 2；金样目录不存在时是首次生成，不要求 accept）
 * 本守卫不含自写的变异判定（判别力的自证由浏览器套件 scripts/test-model-page-playwright.js 的 --self-test 承担）：它只剩逐字对拍 ① + 独立性质检查 ② ③ + 金样快照逐行全等 ②′ + 固定例子。
 */
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const child_process = require('child_process');
const assert = require('assert');

const ROOT = path.join(__dirname, '..');
const SQL_FILE = path.join(ROOT, 'public', 'assets', 'js', 'model-page-sql.js');
const GEN_FILE = path.join(ROOT, 'public', 'assets', 'js', 'model-script-gen.js');
const APP_FILE = path.join(ROOT, 'public', 'assets', 'js', 'app.js');
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'model-script-gen');
const BASELINE = path.join(__dirname, 'fixtures', 'model-workbench-baseline', 'models.json');
const GOLDEN_DIR = path.join(__dirname, 'fixtures', 'model-page-sql');
const GOLDEN_MODELS = Object.freeze(['baseline:52', 'baseline:50', 'baseline:55']);   // DWD 52、DIM 50、DIM 55 三个真实形态
const AT = new Date('2026-11-19T08:09:10Z');
const REAL_DICT = 'ods_base_data_item_df';
const MASKED_DICT = 'ods_w0006_w0004_w0047_df';   // 夹具里字典关联表的脱敏表名
// 已知未覆盖：{ 模型标签: { 字段名: 原因 } }。守卫只认这里登记的；没登记的未着色字段一律判红
const KNOWN_UNCOVERED = Object.freeze({});
// 已知着色不到的配置关联：{ 模型标签: { 别名: 原因 } }。守卫只认这里登记的；没登记的、配置里有却没着 join 的关联一律判红
const KNOWN_JOIN_UNCOVERED = Object.freeze({});
// 预期生成失败的夹具：{ 模型标签: 原因 }。登记的夹具必须两侧都抛同一个错（单独计数并打印）；没登记的夹具任一侧抛错一律判红。目前没有预期失败的夹具，表为空
const EXPECTED_GEN_FAILURE = Object.freeze({});

const readLf = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const clone = (v) => JSON.parse(JSON.stringify(v));
const cfgOf = (model) => (typeof model.dim_config === 'string' ? JSON.parse(model.dim_config) : clone(model.dim_config));

// ---------------------------------------------------------------- 加载与带时限的调用
const LOAD_MS = 5000, CALL_MS = 3000, SERVER_BATCH_MS = 180000;
const CLASS_KINDS = Object.freeze(['field', 'dict', 'jf', 'der', 'join', 'rule', 'src', 'sys']);   // classifyLines 实际产出的类别（出处：model-page-sql.js 的 categoryMap 给 field / dict / jf / der，结构行给 src / join / rule，dw_ 前缀的输出名给 sys）
const compiledSrc = new Map();   // 源码 / 调用表达式 → 已编译的 vm.Script（每次新建上下文，编译只做一次）
const script = (src, filename) => { if (!compiledSrc.has(src)) compiledSrc.set(src, new vm.Script(src, { filename })); return compiledSrc.get(src); };
/** 被测模块装进一个新的 vm 上下文（UMD 在没有 window 的上下文里只走 module.exports；gen = 浏览器侧生成器 API，给 generateFor 当第二个参数用）。加载超时 / 抛错直接抛出。 */
function newSqlCtx(src, gen) {
  const ctx = vm.createContext({ module: { exports: {} }, result: null, __args: null, __gen: gen || null, structuredClone });   // structuredClone：浏览器里有、新建的 vm 上下文里没有，generateFor 用它拷贝配置
  script(src, 'model-page-sql.limited.js').runInContext(ctx, { timeout: LOAD_MS });
  return ctx;
}
const statusOf = (e) => (e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT' ? { status: 'timeout', error: String(e.message) } : { status: 'threw', error: String(e && e.message) });
/**
 * 在上下文里带超时地算一个表达式（参数 a 是 args 的深拷贝：经 JSON 序列化进去，被测函数原地改它不会影响调用方），返回带状态的结果：
 *   { status: 'ok', value }      正常返回（value 可以是任何值，包括顶层的 undefined：是不是合法的返回值由调用方按形状检查判，不在这里当成「跳过」）。注意：数组元素里的 undefined 经 JSON 序列化往返会归成 null，与「无色」同义，守卫看不到它；顶层 undefined（函数没返回值 / 返回非 JSON 值）才是缺值；
 *   { status: 'timeout', error } 超时（node 的错误码 ERR_SCRIPT_EXECUTION_TIMEOUT）；
 *   { status: 'threw', error }   被测函数执行抛错（别的错误，如 TypeError）：不是超时，不混成超时。
 * 三种状态由调用方分别记账（见 checkAll 里的 getCls / fx），没有任何一种会让后面的断言被静默跳过。
 */
function callIn(ctx, expr, args, ms) {
  ctx.__args = JSON.stringify(args);
  ctx.result = null;
  try {
    script('result = JSON.stringify({ v: (function (a) { return (' + expr + '); })(JSON.parse(__args)) });', 'call.js').runInContext(ctx, { timeout: ms });
    return { status: 'ok', value: JSON.parse(ctx.result).v };
  } catch (e) { return statusOf(e); }
}
/** 每次调用都新建上下文地调被测模块的一个导出函数（带时限）：固定例子与分类用，彼此之间没有共享状态。 */
function callSql(src, fn, args, ms) {
  let ctx;
  try { ctx = newSqlCtx(src); } catch (e) { return statusOf(e); }
  return callIn(ctx, 'module.exports.' + fn + '.apply(null, a)', args, ms === undefined ? CALL_MS : ms);
}
const classifyLimited = (src, text, cfg, layer, ms) => callSql(src, 'classifyLines', [text, cfg, layer], ms);
/**
 * 期望侧的服务端生成（routes/model-center/script-generator.js 的 generateOutputs）：一批请求 [{ id, model }] 交给子进程（本文件的 --server-gen-child 模式）逐个生成，
 * 每生成一个就往输出文件追加一行 JSON，整批限时 SERVER_BATCH_MS；超时后输出文件里已有的行仍可读，没有结果的第一个请求就是卡住的那个。
 * 返回 { results: Map(id → { id, ok, outs | error }), timedOut, error, hung, dir }：error 是子进程没有正常退出的原因（超时除外）；dir 只在失败时返回（现场保留供取证），成功则清理。
 */
function serverGenBatch(reqs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpsql-gen-'));
  const inF = path.join(dir, 'in.json'), outF = path.join(dir, 'out.jsonl');
  let keep = true;   // 默认保留现场供取证；只有整批成功才清理（try / finally 收口：中途抛错也不会留下半清理的状态，抛错时现场路径写进错误信息）
  try {
    fs.writeFileSync(inF, JSON.stringify({ at: Number(AT), reqs }), 'utf8');
    fs.writeFileSync(outF, '', 'utf8');
    const r = child_process.spawnSync(process.execPath, [__filename, '--server-gen-child', inF, outF], { timeout: SERVER_BATCH_MS, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], maxBuffer: 1 << 24 });
    const results = new Map();
    for (const ln of fs.readFileSync(outF, 'utf8').split('\n')) { if (!ln) continue; try { const o = JSON.parse(ln); results.set(o.id, o); } catch (e) { /* 被终止时最后一行可能只写了一半：当没有结果 */ } }
    const timedOut = !!(r.error && r.error.code === 'ETIMEDOUT');
    const error = timedOut ? null : r.error ? String(r.error.message) : r.status !== 0 ? `子进程退出码 ${r.status}：${String(r.stderr || '').slice(0, 300)}` : null;
    const hung = reqs.find((q) => !results.has(q.id)) || null;
    const failed = timedOut || error !== null || hung !== null;
    keep = failed;
    return { results, timedOut, error, hung, dir: failed ? dir : null };
  } catch (e) {
    if (e && typeof e === 'object') e.message = String(e.message) + `（临时目录现场保留在 ${dir}）`;
    throw e;
  } finally {
    if (!keep) { fs.unlinkSync(inF); fs.unlinkSync(outF); fs.rmdirSync(dir); }
  }
}
/** --server-gen-child：读输入文件里的请求，逐个调用 generateOutputs，每个结果追加一行 JSON 到输出文件。 */
function serverGenChild(inF, outF) {
  const { at, reqs } = JSON.parse(fs.readFileSync(inF, 'utf8'));
  const server = require('../routes/model-center/script-generator').createScriptGenerator();
  for (const q of reqs) {
    let rec;
    try { rec = { id: q.id, ok: true, outs: server.generateOutputs(q.model, new Date(at)) }; } catch (e) { rec = { id: q.id, ok: false, error: String(e && e.message) }; }
    fs.appendFileSync(outF, JSON.stringify(rec) + '\n', 'utf8');
  }
  return 0;
}
/** 浏览器侧的生成器 API：与服务端同一种沙箱做法（vm + Date 替身），保证同一时刻。 */
function loadBrowserGen(at) {
  const instant = Number(at);
  class PreparedDate extends Date { constructor(...args) { super(...(args.length ? args : [instant])); } static now() { return instant; } }
  const context = vm.createContext({ window: {}, Date: PreparedDate });
  const fmt = readLf(APP_FILE).match(/^function formatDateTimeUnified\([\s\S]*?^}/gm);
  assert.strictEqual(fmt && fmt.length, 1, '找不到唯一的 formatDateTimeUnified');
  new vm.Script(fmt[0], { filename: 'fmt.js' }).runInContext(context, { timeout: 1000 });
  new vm.Script(readLf(GEN_FILE), { filename: GEN_FILE }).runInContext(context, { timeout: 5000 });
  return context.window.ModelScriptGen;
}

// ---------------------------------------------------------------- 模型清单
function fixtureModels() {
  const out = [];
  for (const f of fs.readdirSync(FIXTURE_DIR).filter((x) => /^(real|syn)-.*\.json$/.test(x) && !/expected/.test(x))) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8'));
    if (j.kind !== 'dwd' && j.kind !== 'dim') continue;
    for (const c of j.cases) {
      out.push({ label: 'fixture:' + f.replace(/\.json$/, '') + (f.startsWith('syn-') ? ':' + c.name : ''), real: f.startsWith('real-'),
        model: { id: null, layer: j.kind.toUpperCase(), table_name: c.config.tableName, table_comment: c.config.tableComment, dim_config: c.config, config_mode: 'standard' } });
    }
  }
  return out;
}
/**
 * ODS 的几个固定模型（#121 C4d）：没有 ods_config / 空快照 / 带快照与说明 / ods_config 是 JSON 字符串 / 主键含 MAX 列（生成器把主键标记全去掉并加一行注意）。
 * 快照覆盖：INT、NVARCHAR + 长度、NVARCHAR(-1)、VARCHAR、DECIMAL + 精度、NUMERIC 缺精度、BINARY / VARBINARY + 长度、VARBINARY(-1)、TIMESTAMP / ROWVERSION、
 * 带括号的类型原样、列名里带 ]、注释带换行、说明去空白后为空、说明带前后空白与换行、IDENTITY 列；
 * C4d 修订 R1 另加：带括号的写法（VARBINARY(16) / NVARCHAR(MAX) / DECIMAL(10,2)）、CHAR / NCHAR 加长度、FLOAT / TIME / NUMERIC 带精度、BINARY 加长度；
 * 一批主键口径的小模型（主键含 TEXT / XML / IMAGE / NTEXT / GEOGRAPHY、varchar 与 varbinary 的 -1、写成 NVARCHAR(MAX)、is_primary_key 取 1 / '1'、没有主键、不是主键的 MAX 列），
 * 逐个对生成器输出：审计三行的类型 / 可空 / 注释、「主键不建」（pkNotBuilt 非空 ⇔ 首行有那句说明、列名对上）、主键标记（页面标「主键」的列 == 脚本主键约束的列）。
 */
function odsModels() {
  const snap = () => [
    { column_name: 'id', data_type: 'int', max_length: 4, precision: 10, scale: 0, is_nullable: 'NO', is_primary_key: true, is_identity: true, column_comment: '主键' },
    { column_name: 'name', data_type: 'nvarchar', max_length: 50, is_nullable: 'YES', is_primary_key: false, column_comment: '源注释一' },
    { column_name: 'body', data_type: 'NVARCHAR', max_length: -1, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'code', data_type: 'varchar', max_length: 20, is_nullable: 'NO', is_primary_key: false, column_comment: '源注释二' },
    { column_name: 'amount', data_type: 'decimal', precision: 18, scale: 2, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'rate', data_type: 'numeric', is_nullable: 'YES', is_primary_key: false },
    { column_name: 'bin1', data_type: 'binary', max_length: 16, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'blob', data_type: 'varbinary', max_length: 50, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'blobmax', data_type: 'varbinary', max_length: -1, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'ts', data_type: 'timestamp', max_length: 8, is_nullable: 'NO', is_primary_key: false },
    { column_name: 'rv', data_type: 'ROWVERSION', max_length: 8, is_nullable: 'NO', is_primary_key: false },
    { column_name: 'paren', data_type: 'VARCHAR(30)', max_length: 30, is_nullable: 'YES', is_primary_key: false, column_comment: '第一行\r\n第二行' },
    { column_name: 'created', data_type: 'datetime2', is_nullable: 'YES', is_primary_key: false, column_comment: '源注释会被说明盖过' },
    { column_name: 'a]b', data_type: 'bit', is_nullable: 'YES', is_primary_key: false, column_comment: '列名里带右方括号' },
    // C4d 修订 R1：类型口径的样本（data_type 的写法都在服务端类型表 routes/model-center/prepare-output.js 的 TYPE_SPECS 里）——带括号的写法、字符类型加长度、FLOAT / TIME、DECIMAL / NUMERIC 带精度
    { column_name: 'vb16', data_type: 'VARBINARY(16)', max_length: 16, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'nvmax', data_type: 'NVARCHAR(MAX)', max_length: -1, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'dec102', data_type: 'DECIMAL(10,2)', precision: 10, scale: 2, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'ch8', data_type: 'char', max_length: 8, is_nullable: 'NO', is_primary_key: false },
    { column_name: 'nch10', data_type: 'NCHAR', max_length: 10, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'fl', data_type: 'float', precision: 53, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'tm', data_type: 'time', precision: 7, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'num3810', data_type: 'numeric', precision: 38, scale: 10, is_nullable: 'YES', is_primary_key: false },
    { column_name: 'bin8', data_type: 'binary', max_length: 8, is_nullable: 'YES', is_primary_key: false },
  ];
  const notes = { name: '  说明优先\n第二行  ', code: '   ', created: '说明覆盖源注释' };
  const base = { layer: 'ODS', table_name: 'ods_mp_verify_df', table_comment: '验证表', source_system: 'W0001', source_table: 'dbo.verify' };
  const withSnap = { source_columns_snapshot: snap(), column_notes: notes };
  const blockedSnap = snap();
  blockedSnap[2].is_primary_key = true;   // 主键列是 NVARCHAR(MAX)：SQL Server 不能建主键
  // 主键口径的样本（C4d 修订 R1）：「主键不建」的判定（pkNotBuilt）与主键标记（columnRows 的 pk）都要与生成器输出对上。
  //   每个样本是一个小模型；is_primary_key 取 true / 1 / '1'（'1' 服务端保存会拒绝，只有直接改库才会出现，生成器照样按真值建主键，页面必须跟着）。
  const col = (name, type, over) => ({ column_name: name, data_type: type, is_nullable: 'NO', is_primary_key: false, ...(over || {}) });
  const pkOf = (label, cols) => ({ label: 'ods:' + label, model: { ...base, ods_config: { source_columns_snapshot: cols, column_notes: {} } }, snapshot: cols });
  const pkSamples = [
    pkOf('主键含 TEXT 列', [col('id', 'int', { is_primary_key: true }), col('body', 'text', { is_primary_key: true, is_nullable: 'YES' })]),
    pkOf('主键含 VARCHAR 且 max_length 为 -1', [col('k', 'varchar', { max_length: -1, is_primary_key: true })]),
    pkOf('主键含 VARBINARY 且 max_length 为 -1（补全成 VARBINARY(MAX)）', [col('id', 'int', { is_primary_key: true }), col('k', 'varbinary', { max_length: -1, is_primary_key: true })]),
    pkOf('主键含写成 NVARCHAR(MAX) 的列', [col('k', 'NVARCHAR(MAX)', { max_length: -1, is_primary_key: true })]),
    pkOf('主键含 XML 列', [col('x', 'xml', { is_primary_key: true }), col('id', 'int', { is_primary_key: true })]),
    pkOf('主键含 IMAGE / NTEXT / GEOGRAPHY 列（首行说明列出全部）', [col('im', 'image', { is_primary_key: true }), col('nt', 'ntext', { is_primary_key: 1 }), col('geo', 'geography', { is_primary_key: true }), col('ok', 'int', { is_primary_key: true })]),
    pkOf('MAX 主键列的 is_primary_key 是 1', [col('id', 'int', { is_primary_key: 1 }), col('k', 'nvarchar', { max_length: -1, is_primary_key: 1 })]),
    pkOf('主键是定长 VARCHAR（建主键），另有不是主键的 MAX 列', [col('k', 'varchar', { max_length: 50, is_primary_key: true }), col('memo', 'nvarchar', { max_length: -1, is_nullable: 'YES' }), col('ch', 'char', { max_length: 8 })]),
    pkOf('没有主键列', [col('a', 'int'), col('b', 'varchar', { max_length: 20, is_nullable: 'YES' })]),
    pkOf('is_primary_key 是字符串 "1"（生成器按真值建主键）', [col('a', 'int', { is_primary_key: '1' }), col('b', 'varchar', { max_length: 20, is_primary_key: true }), col('c', 'int')]),
    pkOf('字符串 "1" 的 MAX 主键列（生成器的拦截只认 true / 1，照样建主键）', [col('a', 'int', { is_primary_key: true }), col('m', 'nvarchar', { max_length: -1, is_primary_key: '1' })]),
    pkOf('字符串 "1" 的 TEXT 主键列与 true 的 int 主键', [col('t', 'text', { is_primary_key: '1' }), col('id', 'int', { is_primary_key: true })]),
  ];
  return [
    { label: 'ods:没有 ods_config（不带字段的模板）', model: { ...base, ods_config: null }, snapshot: null },
    { label: 'ods:带快照与说明', model: { ...base, ods_config: withSnap }, snapshot: withSnap.source_columns_snapshot },
    { label: 'ods:ods_config 是 JSON 字符串', model: { ...base, ods_config: JSON.stringify(withSnap) }, snapshot: withSnap.source_columns_snapshot },
    { label: 'ods:主键含 MAX 列', model: { ...base, ods_config: { source_columns_snapshot: blockedSnap, column_notes: {} } }, snapshot: blockedSnap },
    { label: 'ods:空快照数组（按模板）', model: { ...base, ods_config: { source_columns_snapshot: [], column_notes: { x: 'y' } } }, snapshot: null },
    ...pkSamples,
  ];
}
function baselineModels() {
  const rows = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).rows;
  return rows.filter((r) => ['DWD', 'DIM'].includes(String(r.layer).toUpperCase()) && r.config_mode === 'standard' && !r.companion_of)
    .map((r) => ({ label: 'baseline:' + r.id, real: true, model: r }));
}

// ---------------------------------------------------------------- GUARD：守卫自己的最小「引号感知」扫描（不调用被测的分词器）
/**
 * 逐行扫描（块注释状态跨行）：每行返回 { code, mask }。
 *   code = 注释换成等长空格、字符串字面量原样保留（含 '' 转义）；mask = 注释换成等长空格、字符串换成等长的 ¤。
 * 只认单引号字符串、-- 行注释、块注释；引号之外才认注释标记。
 */
function gScan(lines) {
  let inBlock = false;
  return lines.map((line) => {
    let code = '', mask = '', i = 0;
    const pad = (n) => { code += ' '.repeat(n); mask += ' '.repeat(n); };
    while (i < line.length) {
      if (inBlock) {
        const e = line.indexOf('*/', i);
        if (e < 0) { pad(line.length - i); i = line.length; } else { pad(e + 2 - i); i = e + 2; inBlock = false; }
        continue;
      }
      const c = line[i];
      if (c === "'") {
        let j = i + 1;
        while (j < line.length) { if (line[j] === "'") { if (line[j + 1] === "'") { j += 2; continue; } j += 1; break; } j += 1; }
        code += line.slice(i, j); mask += '¤'.repeat(j - i); i = j;
        continue;
      }
      if (c === '-' && line[i + 1] === '-') { pad(line.length - i); i = line.length; continue; }
      if (c === '/' && line[i + 1] === '*') { inBlock = true; pad(2); i += 2; continue; }
      code += c; mask += c; i += 1;
    }
    return { code, mask };
  });
}
/** 规整一行 code（注释已换成空格）：引号之外的连续空白折叠成单个空格并去掉首尾，字符串字面量原样保留。返回 { s, lit }，lit[i] 为真 = s[i] 在某个字符串里（起始引号之后、含收尾引号）。 */
function gNorm(code) {
  let s = '', gap = false, i = 0;
  const lit = [];
  const put = (ch, inLit) => { s += ch; lit.push(inLit); };
  while (i < code.length) {
    const c = code[i];
    if (c === "'") {
      let j = i + 1;
      while (j < code.length) { if (code[j] === "'") { if (code[j + 1] === "'") { j += 2; continue; } j += 1; break; } j += 1; }
      if (gap && s) put(' ', false);
      gap = false;
      for (let k = i; k < j; k++) put(code[k], k > i);
      i = j;
      continue;
    }
    if (/\s/.test(c)) { gap = true; i += 1; continue; }
    if (gap && s) put(' ', false);
    gap = false;
    put(c, false);
    i += 1;
  }
  return { s, lit };
}
/** 配置里的过滤条件：先取首行、剥注释、规整，再判断非空；空的不返回（空片段不参与匹配）。 */
function gFilter(text) {
  const first = String(text).split(/\r?\n/)[0];
  const n = gNorm(gScan([first])[0].code);
  return n.s ? n : null;
}
/** 这一行的输出名（在掩码行上解析）：AS 之后的标识符；DIM 没有 AS 时，整条投影项就是「别名.标识符」（可带结尾逗号）才取它的标识符。取不到返回 null。 */
function gOutName(t, layer) {
  const a = /\bAS\s+([A-Za-z_]\w*)\s*,?\s*$/i.exec(t);
  if (a) return a[1];
  if (layer !== 'DIM') return null;
  const b = /^[A-Za-z_]\w*\.([A-Za-z_]\w*)\s*,?$/.exec(t);
  return b ? b[1] : null;
}
/**
 * 派生段（独立识别）：SELECT 段内、以 CASE 开头且没有输出名的行起，到以 END … AS <名> 收尾的行止（掩码行，已去首尾空白）。
 * 返回与行同长的数组，段内的行指向 { name, der }（der = 名字是配置里的派生字段）；没有收尾的段一直到末行，整段当无色。
 */
function gDerivedSpans(mt, derivedNames, layer) {
  const out = new Array(mt.length).fill(null);
  let inSel = false;
  for (let i = 0; i < mt.length; i++) {
    const t = mt[i];
    if (!t) continue;
    if (/^SELECT\b/.test(t)) { inSel = true; continue; }
    if (/^FROM\b/.test(t)) { inSel = false; continue; }
    if (/^WHERE\b/.test(t) || /\bJOIN\b/.test(t)) continue;
    if (!inSel || !/^CASE\b/.test(t) || gOutName(t, layer) !== null) continue;
    let end = -1, name = null;
    for (let x = i + 1; x < mt.length; x++) { const m = /^END\b.*\bAS\s+([A-Za-z_]\w*)\s*,?\s*$/i.exec(mt[x]); if (m) { end = x; name = m[1]; break; } }
    const last = end < 0 ? mt.length - 1 : end;
    for (let x = i; x <= last; x++) out[x] = { name, der: name !== null && derivedNames.has(name) };
    i = last;
  }
  return out;
}

// ---------------------------------------------------------------- 独立的期望计算（不调用被测函数）
/** 配置 → { 目标字段名: 类别 }。DWD：selectedFields / derivedFields；DIM：scdConfig.fieldMappings / derivedFields；字典表名取 REAL_DICT。 */
function expectedCategories(cfg, layer) {
  const tables = cfg.sourceTables || [];
  const primary = tables.find((t) => t.isPrimary);
  const pAlias = primary ? primary.alias : '';
  const kindOfAlias = (a) => { const t = tables.find((x) => x.alias === a); return t && t.name === REAL_DICT ? 'dict' : 'jf'; };
  const exp = {};
  if (layer === 'DWD') {
    for (const f of cfg.selectedFields || []) exp[f.targetField] = f.srcField.includes('.') ? kindOfAlias(f.srcField.split('.')[0]) : 'field';
    for (const d of cfg.derivedFields || []) exp[d.name] = 'der';
  } else {
    const sc = cfg.scdConfig || {};
    for (const m of sc.fieldMappings || []) exp[m.targetField] = (!m.sourceTable || m.sourceTable === pAlias) ? 'field' : kindOfAlias(m.sourceTable);
    for (const d of sc.derivedFields || []) exp[d.name] = 'der';
  }
  return exp;
}
const derivedNamesOf = (cfg, layer) => new Set((layer === 'DWD' ? (cfg.derivedFields || []) : ((cfg.scdConfig || {}).derivedFields || [])).map((d) => d.name));
/**
 * 结构行的期望判断（独立写一份，不调用被测函数；写法也不同：按空白切词再比较，不用被测的正则）。
 *   isPrimaryFrom(掩码行)：FROM [schema.]<主表名> [AS] <主表别名>，别名必须出现；
 *   configJoin(掩码行)：被 JOIN 的表名（去 schema）与别名同时等于配置里同一张非主表来源表时返回别名，否则 null；
 *   filters：过滤条件（首行、剥注释、规整后非空才算）。DWD 取 dwdConfig.filterCondition；DIM 取 scdConfig.options.stateFilter——
 *            字符串写法里的 c. 换成主表别名；对象写法 { field, value } 是「<主表别名>.<field> = <value>」（生成器 model-script-gen.js:823–827）；
 *   whereMatches(掩码行, code 行)：去掉 WHERE 之后，过滤条件出现在字符串之外的任意位置：前面是起点 / 空白 / 左括号，后面是行尾（可带分号）、空白后接 AND / OR（不分大小写）或右括号。
 *            循环有上限（空条件在 gFilter 里就被剔除，不进循环；上限防止以后改坏时挂起）。
 */
function structFacts(cfg, layer) {
  const tables = (cfg.sourceTables || []).filter((t) => t && typeof t === 'object');
  const primary = tables.find((t) => t.isPrimary) || null;
  const pAlias = primary && primary.alias ? primary.alias : '';
  const words = (t) => t.replace(/;\s*$/, '').trim().split(/\s+/);
  const bare = (x) => (x.includes('.') ? x.slice(x.lastIndexOf('.') + 1) : x);
  const isPrimaryFrom = (t) => {
    if (!primary) return false;
    const w = words(t);
    if (w[0] !== 'FROM') return false;
    const r = w.slice(1);
    const pair = r.length === 2 ? [r[0], r[1]] : (r.length === 3 && r[1].toUpperCase() === 'AS' ? [r[0], r[2]] : null);
    return pair !== null && bare(pair[0]) === primary.name && pair[1] === pAlias;
  };
  const configJoin = (t) => {
    const w = words(t), at = w.findIndex((x) => x.toUpperCase() === 'JOIN');
    if (at < 0) return null;
    const r = w.slice(at + 1);
    if (r.length < 2) return null;
    const name = bare(r[0]), alias = r[1].toUpperCase() === 'AS' ? r[2] : r[1];
    return tables.some((x) => !x.isPrimary && x.name === name && x.alias === alias) ? alias : null;
  };
  const joinAliases = new Set(tables.filter((t) => !t.isPrimary && t.alias).map((t) => t.alias));
  const filters = [];
  const addFilter = (text) => { const f = gFilter(text); if (f) filters.push(f); };
  if (layer === 'DWD') { const f = (cfg.dwdConfig || {}).filterCondition; if (typeof f === 'string') addFilter(f); }
  else {
    const sf = ((cfg.scdConfig || {}).options || {}).stateFilter;
    const alias = pAlias || 'src';
    if (typeof sf === 'string') addFilter(sf.replace(/\bc\./g, alias + '.'));
    else if (sf && typeof sf === 'object' && sf.field) addFilter(alias + '.' + sf.field + ' = ' + sf.value);
  }
  const whereMatches = (t, code) => {
    if (!/^WHERE\b/.test(t)) return false;
    const n = gNorm(code);
    const off = (/^WHERE ?/.exec(n.s) || [''])[0].length;
    const rest = n.s.slice(off), restLit = n.lit.slice(off);
    return filters.some((f) => {
      let at = rest.indexOf(f.s);
      for (let step = 0; at >= 0 && step <= rest.length; step++, at = rest.indexOf(f.s, at + 1)) {
        let layoutOk = true;
        for (let j = 0; j < f.lit.length; j++) if (restLit[at + j] !== f.lit[j]) { layoutOk = false; break; }
        if (!layoutOk) continue;
        const prev = at === 0 ? '' : rest[at - 1];
        if (!(prev === '' || prev === ' ' || prev === '(')) continue;
        const tail = rest.slice(at + f.s.length).trim();
        const word = tail.split(' ')[0].toUpperCase();
        if (tail === '' || tail === ';' || tail.startsWith(')') || ((word === 'AND' || word === 'OR') && rest[at + f.s.length] === ' ')) return true;
      }
      return false;
    });
  };
  return { primary, isPrimaryFrom, configJoin, joinAliases, filters, whereMatches };
}
const countMapped = (cfg, layer) => (layer === 'DWD' ? (cfg.selectedFields || []).length : ((cfg.scdConfig || {}).fieldMappings || []).length);
const countDerived = (cfg, layer) => (layer === 'DWD' ? (cfg.derivedFields || []).length : ((cfg.scdConfig || {}).derivedFields || []).length);

// ---------------------------------------------------------------- 检查
/**
 * 返回 { probs: [{ id, msg }], report, eqCount, expectedFailCount, total, loadError, golden }。每条问题带一个具体的检查标识 id。
 * golden = opts.writeGolden 时收集到的金样 Map（文件名 → 内容），普通运行为空 Map。
 */
function checkAll(sqlSrc, opts = {}) {
  // opts 只给写金样用：writeGolden = 收集金样而不与磁盘上的金样比较
  const probs = [];
  const report = [];
  const goldenOut = new Map();
  const bad = (id, msg) => probs.push({ id, msg });
  const early = (extra) => ({ probs, report, eqCount: 0, expectedFailCount: 0, total: 0, loadError: null, golden: goldenOut, ...extra });
  // 金样模型必须逐字对拍成功（金样来自它们的分类结果）：不许同时登记为「预期生成失败」
  for (const g of GOLDEN_MODELS) if (Object.prototype.hasOwnProperty.call(EXPECTED_GEN_FAILURE, g)) bad('golden-expected-fail-overlap', `GOLDEN_MODELS 里的 ${g} 同时登记在 EXPECTED_GEN_FAILURE 里（金样模型不许是预期生成失败的夹具）`);
  const genApi = loadBrowserGen(AT);
  let gctx;   // 装着被测模块的上下文（现场生成 generateFor 用，带着浏览器侧生成器 API；加载超时 / 抛错记 loadError）
  try { gctx = newSqlCtx(sqlSrc, genApi); } catch (e) { return early({ loadError: String(e && e.message) }); }
  const lists = [...fixtureModels(), ...baselineModels()];
  // 被测的 classifyLines 一律经 vm 带超时地跑（真实夹具那一遍、固定例子也是），逐项检查返回值，没有一种非正常结果会让后面的断言被静默跳过：
  //   超时 → classify-timeout；被测函数抛错 → exec-fail（执行故障，不是超时）；正常返回但不是「与输入行数同长、每个元素是 null 或 { k 在 CLASS_KINDS 里, ref 是 null 或字符串 }」的数组 → classify-shape（不折成空数组）。
  // 非正常结果返回 null，调用方判红之后结束这个模型 / 这个例子。
  const getCls = (text, cfg, layer, what, ms = 5000) => {
    const r = classifyLimited(sqlSrc, text, cfg, layer, ms);
    if (r.status === 'timeout') { bad('classify-timeout', `② ${what} 分类没能在限时内结束：${r.error}`); return null; }
    if (r.status === 'threw') { bad('exec-fail', `② ${what} 分类时被测函数执行抛错（不是超时）：${r.error}`); return null; }
    const wantLen = text.split(/\r\n|\n/).length;
    if (!Array.isArray(r.value) || r.value.length !== wantLen) { bad('classify-shape', `② ${what} 分类正常返回了，但结果不是与行同长（${wantLen} 行）的数组：${r.value === null ? 'null' : r.value === undefined ? 'undefined' : Array.isArray(r.value) ? '长度 ' + r.value.length : typeof r.value}`); return null; }
    // 数组元素的 undefined 经序列化归成 null，与无色同义（这里不存在 undefined 元素，不再写死条件）
    const badAt = r.value.findIndex((p) => !(p === null || (typeof p === 'object' && !Array.isArray(p) && CLASS_KINDS.includes(p.k) && (p.ref === null || typeof p.ref === 'string'))));
    if (badAt >= 0) { bad('classify-shape', `② ${what} 分类正常返回了，但第 ${badAt + 1} 个元素不是 null 或 { k: ${CLASS_KINDS.join(' / ')}, ref: null | 字符串 }：${JSON.stringify(r.value[badAt])}`); return null; }
    return r.value;
  };
  // 拿不到分类结果（getCls 已按超时 / 抛错 / 形状记了原因）时，依赖它的业务检查不算通过：记一条业务检查标识的失败，不跳过
  const noCls = (id, what) => bad(id, `② ${what}：没有拿到分类结果（原因见同轮的 classify-timeout / exec-fail / classify-shape 记录），这条检查不算通过`);
  // 固定例子里的页面函数调用（dropsTable / lexSql / describePackage / defaultSub / platformGenerated / splitLines 与导出读取）也都经 vm 带时限：超时记 fixed-timeout、抛错记 exec-fail，并返回 fallback（让调用方的断言按「拿到了错的东西」判红，不是跳过）。
  // 第一次 fixed-timeout 之后不再调用被测函数（否则每个固定例子各等一个超时）：后面的调用直接返回 fallback，断言照样判红
  let fxHalted = false;
  const fx = (fn, args, what, fallback) => {
    if (fxHalted) return fallback;
    const r = callSql(sqlSrc, fn, args);
    if (r.status === 'ok' && r.value !== undefined) return r.value;
    if (r.status === 'timeout') { fxHalted = true; bad('fixed-timeout', `③ ${what}：${fn} 没能在限时内结束：${r.error}（之后的固定例子不再调用被测函数）`); }
    else bad('exec-fail', `③ ${what}：${fn} ${r.status === 'threw' ? '执行抛错（不是超时）：' + r.error : '返回了 undefined'}`);
    return fallback;
  };
  // 固定例子用到的页面函数：下面 ③ 的各块照常写成 sql.xxx(...)，实际每次调用都经 fx 走 vm 带时限（拿不到结果时返回的 fallback 会让断言判红，不会放行）
  const pg = (fn, fallback) => (...args) => fx(fn, args, `${fn}(${String(JSON.stringify(args[0])).slice(0, 60)})`, fallback);
  const sql = { dropsTable: pg('dropsTable', undefined), lexSql: pg('lexSql', [[]]), splitLines: pg('splitLines', []), describePackage: pg('describePackage', { mode: '（没有结果）', tabs: [] }), defaultSub: pg('defaultSub', undefined), platformGenerated: pg('platformGenerated', undefined), describeGenerated: pg('describeGenerated', { mode: '（没有结果）', tabs: [] }), kindOfFileName: pg('kindOfFileName', undefined) };

  // 期望侧的服务端生成：所有要用到的模型（逐字对拍的全部模型 + 着色检查的变体）一次交给子进程批量生成，整批限时
  const variants = [];
  for (const m of lists.filter((x) => x.real)) variants.push({ label: m.label, tag: '脱敏字典表名', model: m.model, cfg: cfgOf(m.model), renamed: false });
  for (const m of lists.filter((x) => x.real)) {
    const cfg = cfgOf(m.model);
    for (const t of cfg.sourceTables || []) if (t.name === MASKED_DICT) t.name = REAL_DICT;
    variants.push({ label: m.label, tag: '字典表名换成真实名', model: { ...m.model, dim_config: cfg }, cfg, renamed: true });
  }
  // DIM 的映射字段带来源表别名（夹具里没有这种写法，造一份：第 1 个指向关联表、第 2 个指向另一个关联表、第 3 个指向主表别名；两种字典表名各一份）
  const dim50 = lists.find((x) => x.label === 'baseline:50');
  for (const renamed of [false, true]) {
    const cfg = cfgOf(dim50.model);
    for (const t of cfg.sourceTables) if (renamed && t.name === MASKED_DICT) t.name = REAL_DICT;
    const ms = cfg.scdConfig.fieldMappings;
    ms[0].sourceTable = 'w0046'; ms[1].sourceTable = 'm'; ms[2].sourceTable = cfg.sourceTables.find((t) => t.isPrimary).alias;
    variants.push({ label: 'baseline:50+来源别名', tag: renamed ? '字典表名换成真实名' : '脱敏字典表名', model: { ...dim50.model, dim_config: cfg }, cfg, renamed });
  }
  variants.forEach((v, i) => { v.id = 'V:' + i; });
  const batch = serverGenBatch([...lists.map((x) => ({ id: 'L:' + x.label, model: x.model })), ...variants.map((v) => ({ id: v.id, model: v.model }))]);
  if (batch.timedOut) { bad('server-gen-timeout', `期望侧的服务端生成整批 ${SERVER_BATCH_MS / 1000} 秒内没有结束，卡住的第一个模型：${batch.hung ? batch.hung.id : '（无）'}；现场保留在 ${batch.dir}`); return early({ total: lists.length }); }
  if (batch.error !== null || batch.hung) { bad('server-gen-child', `期望侧的服务端生成子进程没有正常结束：${batch.error || '没有结果的第一个请求 ' + batch.hung.id}；现场保留在 ${batch.dir}`); return early({ total: lists.length }); }

  // ① 逐字相同（计数只给两侧都成功、键相同、内容逐字相同的模型）
  let eqCount = 0, expectedFailCount = 0, genHalted = false;
  for (const { label, model } of lists) {
    if (genHalted) break;   // 页面侧生成第一次超时之后不再调用（否则每个模型各等一个超时）
    const sr = batch.results.get('L:' + label);
    const pr = callIn(gctx, 'module.exports.generateFor(a[0], __gen)', [model], CALL_MS);
    if (pr.status === 'timeout') { genHalted = true; bad('gen-timeout', `① ${label}：页面侧 generateFor 没能在限时内结束：${pr.error}（之后的模型不再调用）`); continue; }
    const a = pr.status === 'ok' ? { ok: true, v: pr.value } : { ok: false, e: pr.error };
    const b = sr.ok ? { ok: true, v: sr.outs } : { ok: false, e: sr.error };
    const expectedFail = Object.prototype.hasOwnProperty.call(EXPECTED_GEN_FAILURE, label);
    if (a.ok && (a.v === null || typeof a.v !== 'object')) { bad('gen-shape', `① ${label}：页面侧 generateFor 返回的不是对象（${a.v === undefined ? 'undefined' : a.v === null ? 'null' : typeof a.v}）`); continue; }
    if (!a.ok || !b.ok) {
      if (a.ok !== b.ok) { bad('gen-throw-side', `① ${label}：一边成功一边抛错（页面侧 ${a.ok ? '成功' : '抛 ' + a.e}；服务端 ${b.ok ? '成功' : '抛 ' + b.e}）`); continue; }
      if (a.e !== b.e) { bad('gen-throw-text', `① ${label}：两边都抛错但错误文字不同（页面侧 ${a.e}；服务端 ${b.e}）`); continue; }
      if (expectedFail) { expectedFailCount++; report.push(`预期生成失败（登记在 EXPECTED_GEN_FAILURE）${label}：${EXPECTED_GEN_FAILURE[label]}；两侧错误：${a.e}`); continue; }
      bad('gen-throw-both', `① ${label}：两侧都抛错（页面侧 ${a.e}；服务端 ${b.e}），不计入逐字相同；该夹具没有登记为预期失败`);
      continue;
    }
    if (expectedFail) { bad('gen-expected-fail-ok', `① ${label}：登记为预期生成失败，但两侧都成功了（登记已过期，删掉）`); continue; }
    const ka = Object.keys(a.v).sort().join(','), kb = Object.keys(b.v).sort().join(',');
    if (ka !== kb) { bad('gen-keys', `① ${label}：键不同（页面侧 ${ka}；服务端 ${kb}）`); continue; }
    let same = true;
    for (const k of Object.keys(b.v)) if (a.v[k] !== b.v[k]) { same = false; bad('gen-equal:' + k, `① ${label}：键 ${k} 的内容不逐字相同（页面侧 ${String(a.v[k]).length} 字符；服务端 ${b.v[k].length} 字符）`); }
    if (same) eqCount++;
  }
  const og = callIn(gctx, 'module.exports.generateFor(a[0], __gen)', [{ layer: 'ads', table_name: 'x', dim_config: {} }], CALL_MS);
  const outOfLayer = og.status === 'threw' ? og.error : null;
  if (og.status === 'timeout') bad('gen-timeout', '① 不支持的分层的 generateFor 没能在限时内结束：' + og.error);
  else if (outOfLayer !== '不支持脚本生成的分层：ads') bad('gen-out-of-layer', '① 不支持的分层应抛「不支持脚本生成的分层：ads」，实得 ' + outOfLayer);

  // ①′ ODS（#121 C4d）：页面侧 generateFor 的 ODS 分支与服务端 generateOutputs 逐字相同（键 ddl、sync），并把字段对照页签的类型文字钉在生成器写进建表脚本的类型上。
  //   ODS 模型单独一批（不并进上面的 145 个，那一份的计数与金样不变）；类型文字、可空与注释的口径来自 model-page-ods.js（node 里直接 require，纯函数不碰 DOM）。
  const odsList = odsModels();
  const odsBatch = serverGenBatch(odsList.map((x) => ({ id: 'O:' + x.label, model: x.model })));
  let odsEq = 0, odsRows = 0, odsAudit = 0, odsPkChecked = 0;
  if (odsBatch.timedOut || odsBatch.error !== null || odsBatch.hung) bad('server-gen-child', `① ODS 期望侧的服务端生成没有正常结束：${odsBatch.timedOut ? '超时' : odsBatch.error || '没有结果的第一个请求 ' + odsBatch.hung.id}`);
  else {
    const odsMod = require('../public/assets/js/model-page-ods.js');
    const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    for (const { label, model, snapshot } of odsList) {
      const sr = odsBatch.results.get('O:' + label);
      const pr = callIn(gctx, 'module.exports.generateFor(a[0], __gen)', [model], CALL_MS);
      if (pr.status !== 'ok' || !sr || !sr.ok) { bad('ods-gen', `① ${label}：页面侧或服务端没能生成（页面侧 ${pr.status === 'ok' ? '成功' : pr.error}；服务端 ${sr && sr.ok ? '成功' : sr && sr.error}）`); continue; }
      const a = pr.value, b = sr.outs;
      if (Object.keys(a).sort().join(',') !== 'ddl,sync' || Object.keys(b).sort().join(',') !== 'ddl,sync') { bad('ods-gen-keys', `① ${label}：ODS 的输出键应恰为 ddl、sync（页面侧 ${Object.keys(a).sort().join(',')}；服务端 ${Object.keys(b).sort().join(',')}）`); continue; }
      let same = true;
      for (const k of ['ddl', 'sync']) if (a[k] !== b[k]) { same = false; bad('ods-gen-equal:' + k, `① ${label}：ODS 键 ${k} 的内容不逐字相同`); }
      if (same) odsEq++;
      // 类型文字钉在生成器上：字段对照的每一行，建表脚本里都有「[列名] 类型 可空」这样一行，类型、可空、注释与页面一致（没有快照的模板没有字段行）
      const rows = odsMod.columnRows(model);
      if (!snapshot && rows.length !== 0) bad('ods-rows-template', `③ ${label}：没有字段快照时 columnRows 应为空，实得 ${rows.length} 行`);
      if (snapshot && rows.length !== snapshot.length) bad('ods-rows-count', `③ ${label}：columnRows 应有 ${snapshot.length} 行，实得 ${rows.length} 行`);
      for (const r of rows) {
        const re = new RegExp('^ {8}\\[' + escRe(r.name.replace(/]/g, ']]')) + '\\]\\s+' + escRe(r.type) + '\\s*(NOT NULL|NULL),(.*)$', 'm');
        const m = re.exec(a.ddl);
        odsRows++;
        if (!m) { bad('ods-type-sync', `③ ${label}：字段「${r.name}」的类型文字 ${r.type} 没有出现在生成器写的建表脚本的对应列定义里（类型口径与生成器不一致）`); continue; }
        if ((m[1] === 'NULL') !== r.nullable) bad('ods-null-sync', `③ ${label}：字段「${r.name}」页面可空 ${r.nullable}，脚本里是 ${m[1]}`);
        const col = snapshot.find((c) => c.column_name === r.name);
        const wantTail = r.effective !== '' || (col && col.is_identity) ? '  -- ' + [r.effective, col && col.is_identity ? '[源表IDENTITY]' : ''].filter(Boolean).join(' ') : '';
        if (m[2] !== wantTail) bad('ods-comment-sync', `③ ${label}：字段「${r.name}」脚本里的注释是「${m[2]}」，页面算出的生效注释应对应「${wantTail}」`);
      }
      // C4d 修订 R1：页面上的三处第二份写法，各用一条「对生成器输出」的检查钉住（每个模型都查，没有字段快照的模板也查审计三行）
      //   ① 审计三行（AUDIT_ROWS）的类型与可空：建表脚本里「    dw_xxx   类型   NOT NULL / NULL」那一行（带字段的脚本与不带字段的模板都是 4 个空格缩进），注释对上审计字段注释
      for (const au of odsMod.AUDIT_ROWS) {
        const are = new RegExp('^ {4}' + escRe(au.name) + '\\s+' + escRe(au.type) + '\\s+(NOT NULL|NULL)(?![A-Za-z])', 'm').exec(a.ddl);
        odsAudit++;
        if (!are) bad('ods-audit-sync', `③ ${label}：审计字段 ${au.name} 页面写的类型 ${au.type} 没有出现在生成器写的建表脚本的对应行里`);
        else if ((are[1] === 'NULL') !== au.nullable) bad('ods-audit-sync', `③ ${label}：审计字段 ${au.name} 页面可空 ${au.nullable}，脚本里是 ${are[1]}`);
        if (!a.ddl.includes(snapshot ? "@value=N'" + au.note + "'" : '-- ' + au.note)) bad('ods-audit-sync', `③ ${label}：审计字段 ${au.name} 页面写的说明「${au.note}」不在生成器写的${snapshot ? '字段注释语句' : '行尾注释'}里`);
      }
      //   ② 「主键不建」（pkNotBuilt，与生成器第 3 步同一口径）：返回非空 ⇔ 建表脚本首行有那句说明，列名对上；有说明时脚本里没有主键约束
      const nb = odsMod.pkNotBuilt(model);
      const note1 = /^-- 注意: 源表主键含大对象或 MAX 类型的列（(.*)），SQL Server 不能在这类列上建主键；本脚本未生成主键约束。$/.exec(String(a.ddl).split('\n')[0]);
      const brk = (n) => '[' + String(n).replace(/]/g, ']]') + ']';
      odsPkChecked++;
      if ((nb.length > 0) !== (note1 !== null)) bad('ods-pk-notbuilt', `③ ${label}：pkNotBuilt 返回 ${JSON.stringify(nb)}，生成器首行${note1 ? '有' : '没有'}「不建主键」的说明（两者必须同时有或同时没有）`);
      else if (note1 && note1[1] !== nb.map(brk).join(', ')) bad('ods-pk-notbuilt', `③ ${label}：生成器首行说明里的列是「${note1[1]}」，pkNotBuilt 返回 ${JSON.stringify(nb)}`);
      if (nb.length > 0 && /PRIMARY KEY CLUSTERED/.test(a.ddl)) bad('ods-pk-notbuilt', `③ ${label}：pkNotBuilt 非空时建表脚本不应有主键约束`);
      //   ③ 主键标记（columnRows 的 pk，真值口径）：脚本里主键约束的列 == 页面标了「主键」的列（按快照顺序）；没有主键约束 ⇔ 页面没有主键列，或生成器拦截了主键
      const pkm = /CONSTRAINT \[PK_[^\]]*\] PRIMARY KEY CLUSTERED \((.*)\)/.exec(a.ddl);
      const wantPk = nb.length > 0 ? '' : rows.filter((r) => r.pk).map((r) => brk(r.name)).join(', ');
      if ((pkm ? pkm[1] : '') !== wantPk) bad('ods-pk-sync', `③ ${label}：建表脚本主键约束的列是「${pkm ? pkm[1] : '（没有主键约束）'}」，页面标「主键」的列应对应「${wantPk}」`);
    }
    report.push(`ODS 现场生成与服务端逐字相同：${odsEq} / ${odsList.length} 个模型；字段对照的类型 / 可空 / 注释与建表脚本逐行对上：${odsRows} 行；审计三行的类型 / 可空 / 注释对上：${odsAudit} 次；「主键不建」与主键标记对生成器输出：${odsPkChecked} 个模型`);
  }
  // 生成器缺 ODS 函数时 generateFor 抛错（页面显示「生成失败：…」），错误文字点名缺的函数
  {
    const odsOne = odsList[1].model;
    const miss1 = callIn(gctx, 'module.exports.generateFor(a[0], { generateSyncScript: () => "" })', [odsOne], CALL_MS);
    const miss2 = callIn(gctx, 'module.exports.generateFor(a[0], { generateODSDDLForModel: () => "" })', [odsOne], CALL_MS);
    if (miss1.status !== 'threw' || !/generateODSDDLForModel/.test(miss1.error)) bad('ods-gen-missing', `① 生成器缺 generateODSDDLForModel 时 generateFor 应抛错并点名它，实得 ${miss1.status} ${miss1.error || ''}`);
    if (miss2.status !== 'threw' || !/generateSyncScript/.test(miss2.error)) bad('ods-gen-missing', `① 生成器缺 generateSyncScript 时 generateFor 应抛错并点名它，实得 ${miss2.status} ${miss2.error || ''}`);
  }

  // ② 来源色条
  const dictLines = { masked: 0, renamed: 0 };
  const structCounts = [];
  // 金样：DWD 52 / DIM 50 / DIM 55 × 两种字典表名口径 × 全量 / 增量 = 12 份（来源别名那个造出来的变体不在内）
  const goldenSeen = new Set();
  const goldenAborted = new Set();   // 这个模型的分类 / 生成已经判红（超时、形状不对、服务端生成失败）而没有跑完：不再追加「金样没跑到」的连带问题
  const goldenFileOf = (v, sub) => (GOLDEN_MODELS.includes(v.label) ? `${v.label.replace(':', '-')}.${v.renamed ? 'real' : 'masked'}.${sub}.tsv` : null);
  const abortGolden = (v) => { for (const s of ['full', 'incr']) { const f = goldenFileOf(v, s); if (f) goldenAborted.add(f); } };
  const goldenTextOf = (prov) => prov.map((p, i) => `${i + 1}\t${p ? p.k : ''}\t${p && p.ref ? p.ref : ''}`).join('\n') + '\n';
  const compareGolden = (file, got, where) => {
    let want;
    try { want = readLf(path.join(GOLDEN_DIR, file)); } catch (e) { bad('golden-missing', `②′ ${where}：读不到金样文件 ${file}（${String(e && e.code)}；确认分类结果无误后用 --write-golden 生成）`); return; }
    const g = got.split('\n'), w = want.split('\n');
    const diffs = [];
    let nd = 0;
    for (let i = 0; i < Math.max(g.length, w.length); i++) if (g[i] !== w[i]) { nd++; if (diffs.length < 10) diffs.push(`第 ${i + 1} 行 金样「${w[i] === undefined ? '（无）' : w[i]}」 实得「${g[i] === undefined ? '（无）' : g[i]}」`); }
    if (nd) bad('golden-classify', `②′ ${where}：分类结果与金样 ${file} 逐行不全等，共 ${nd} 处差异，前 ${diffs.length} 处：\n      ${diffs.join('\n      ')}`);
  };
  for (const v of variants) {
    const layer = String(v.model.layer).toUpperCase();
    const where = `${v.label}（${v.tag}）`;
    const sr = batch.results.get(v.id);
    if (!sr.ok) {
      // 服务端生成失败的变体不跳过：没登记为预期失败就判红
      abortGolden(v);
      if (!Object.prototype.hasOwnProperty.call(EXPECTED_GEN_FAILURE, v.label)) bad('color-server-gen-fail', `② ${where}：服务端生成失败（${sr.error}），着色检查没有语句可查`);
      continue;
    }
    const outs = sr.outs;
    const exp = expectedCategories(v.cfg, layer);
    const names = Object.keys(exp);
    const derived = derivedNamesOf(v.cfg, layer);
    for (const sub of ['full', 'incr']) {
      const text = outs[sub];
      const lines = text.split(/\r\n|\n/);
      const prov = getCls(text, v.cfg, layer, `模型 ${v.label}（${v.tag}）的 ${sub} 子页`);
      if (prov === null) { abortGolden(v); break; }   // 超时 / 抛错 / 形状不对：已经判红，这个模型到此为止（不是静默跳过）
      const gfile = goldenFileOf(v, sub);
      if (gfile) {
        goldenSeen.add(gfile);
        const gtext = goldenTextOf(prov);
        if (opts.writeGolden) goldenOut.set(gfile, gtext); else compareGolden(gfile, gtext, where + ' ' + sub);
      }
      const sc = gScan(lines);
      const mt = sc.map((x) => x.mask.trim());
      const commentOnly = lines.map((l, i) => l.trim() !== '' && mt[i] === '');
      const spans = gDerivedSpans(mt, derived, layer);
      const sf = structFacts(v.cfg, layer);
      const seen = new Map();
      const got = { src: 0, join: 0, rule: 0 }, joinSeen = new Set();
      lines.forEach((l, i) => {
        const p = prov[i], t = mt[i], sp = spans[i];
        if (p) {   // 类别在 CLASS_KINDS 里已由 getCls 的形状校验保证
          if (p.k === 'dict') dictLines[v.renamed ? 'renamed' : 'masked'] += 1;
          if (p.k === 'sys' && p.ref !== null) bad('color-sys-ref', `② ${where} ${sub} 第 ${i + 1} 行：sys 的 ref 应为 null`);
        }
        if (commentOnly[i]) { if (p) bad('struct-comment-line', `② ${where} ${sub} 第 ${i + 1} 行：注释行不该着色（${p.k}）`); return; }
        if (sp) {   // 派生段内：段内整段是 der（ref 指向收尾的名字），名字不是配置派生字段的段整段无色
          const want = sp.der ? 'der|f:' + sp.name : null;
          const have = p ? p.k + '|' + p.ref : null;
          if (want !== have) bad('color-der-span', `② ${where} ${sub} 第 ${i + 1} 行：派生段（收尾名 ${sp.name}）内应是 ${want}，实得 ${have}`);
          if (p && p.ref && p.ref.startsWith('f:')) seen.set(p.ref.slice(2), (seen.get(p.ref.slice(2)) || 0) + 1);
          return;
        }
        // 段外的结构行：着 src / join / rule 的每一行都满足配置条件，且满足条件的行都被着色；FROM / JOIN / WHERE 行不许着别的类别（含 der——不再读实际结果里的 der 来放过它）
        const isSrc = sf.isPrimaryFrom(t);
        const ja = sf.configJoin(t);
        const want = isSrc ? 'src' : ja !== null ? 'join' : sf.whereMatches(t, sc[i].code) ? 'rule' : null;
        const k = p && ['src', 'join', 'rule'].includes(p.k) ? p.k : null;
        if (p && k === null && (/^(FROM|WHERE)\b/.test(t) || /\bJOIN\b/.test(t))) bad('struct-line', `② ${where} ${sub} 第 ${i + 1} 行：段外的 FROM / JOIN / WHERE 行不许着 ${p.k}（${t.slice(0, 40)}）`);
        if (want !== k) bad('struct-line', `② ${where} ${sub} 第 ${i + 1} 行：这一行${want ? '满足 ' + want + ' 的条件（主表 FROM[带别名] / 表名与别名都对上配置来源表的 JOIN / 含过滤条件的 WHERE）' : '不满足任何结构行条件'}，实得 ${p ? p.k : '无'}`);
        if (k === 'join' && p.ref !== 'join:' + ja) bad('struct-join-ref', `② ${where} ${sub} 第 ${i + 1} 行：join 的 ref 应是 join:${ja}，实得 ${p.ref}`);
        const pa = sf.primary ? sf.primary.alias : '';
        if (k === 'src' && p.ref !== 'src:' + pa) bad('struct-src-ref', `② ${where} ${sub} 第 ${i + 1} 行：src 的 ref 应是 src:${pa}，实得 ${p.ref}`);
        if (k) { got[k]++; if (k === 'join') joinSeen.add(p.ref); }
        // 段外凡类别是字段类（field / dict / jf / der）的行：ref 必须精确等于 f:<这一行独立解析出的输出名>——ref 为 null、别的前缀、或名字对不上一律判红（不再以「实际结果带不带 f: 前缀」为触发条件）；
        // ref 正确时再核对类别等于配置算出的类别、并计入覆盖
        if (p && ['field', 'dict', 'jf', 'der'].includes(p.k)) {
          const own = gOutName(t, layer), wantRef = own === null ? null : 'f:' + own;
          if (wantRef === null || p.ref !== wantRef) bad('color-ref-line-name', `② ${where} ${sub} 第 ${i + 1} 行：字段类（${p.k}）的行 ref 必须精确等于 f:<这一行自己的输出名>（${wantRef === null ? '这一行解析不出输出名' : wantRef}），实得 ${JSON.stringify(p.ref)}（${t.slice(0, 40)}）`);
          else {
            if (!Object.prototype.hasOwnProperty.call(exp, own)) bad('color-ref-unknown-field', `② ${where} ${sub} 第 ${i + 1} 行：着色成字段 ${own}，但配置里没有这个字段`);
            else if (exp[own] !== p.k) bad('color-field-class', `② ${where} ${sub} 第 ${i + 1} 行：字段 ${own} 应是 ${exp[own]}，实得 ${p.k}`);
            seen.set(own, (seen.get(own) || 0) + 1);
          }
        }
        if (p && p.k === 'sys') { const own = gOutName(t, layer); if (own === null || !own.startsWith('dw_')) bad('color-sys-line', `② ${where} ${sub} 第 ${i + 1} 行：sys 行的输出名应以 dw_ 开头，实得 ${own}`); }
      });
      if (sub === 'full') {
        if (sf.primary && got.src === 0) bad('struct-src-missing', `② ${where} 全量：配置有主表 ${sf.primary.name}，但全量语句里没有着 src 的主表 FROM 行`);
        const knownJ = KNOWN_JOIN_UNCOVERED[v.label] || {};
        for (const a of sf.joinAliases) if (!joinSeen.has('join:' + a) && !Object.prototype.hasOwnProperty.call(knownJ, a)) bad('struct-join-missing', `② ${where} 全量：配置里的关联 ${a} 在全量语句里没有着 join 的行`);
        for (const a of Object.keys(knownJ)) if (joinSeen.has('join:' + a)) bad('struct-join-stale', `② ${where} 全量：登记为「着色不到」的关联 ${a} 其实着了 join（登记已过期，删掉）`);
        for (const a of Object.keys(knownJ)) if (!v.renamed) report.push(`未覆盖的关联 ${v.label} ${a}：${knownJ[a]}`);
        if (sf.filters.length && got.rule === 0) bad('struct-rule-missing', `② ${where} 全量：配置有过滤条件，但全量语句里没有着 rule 的 WHERE 行`);
        structCounts.push(`${v.label}（${v.tag}）：src ${got.src}、join ${got.join}、rule ${got.rule}（配置：关联 ${sf.joinAliases.size} 个，过滤条件${sf.filters.length ? '有' : '无'}）`);
        const miss = names.filter((n) => !seen.has(n));
        const known = KNOWN_UNCOVERED[v.label] || {};
        const unknown = miss.filter((n) => !Object.prototype.hasOwnProperty.call(known, n));
        if (unknown.length) bad('field-coverage', `② ${where} 全量：${unknown.length} 个字段没被着色（${unknown.slice(0, 6).join('、')}${unknown.length > 6 ? '…' : ''}）`);
        if (!v.renamed) report.push(`${v.label}：映射 ${countMapped(v.cfg, layer)}、派生 ${countDerived(v.cfg, layer)}，全量里着色 ${names.length - miss.length} / ${names.length}${miss.length ? '（未覆盖 ' + miss.length + '：' + miss.join('、') + '）' : ''}`);
      }
    }
  }
  // 字典常量的正反两条（基线 52 的 DWD 配置里有字典翻译字段）
  const hasDictFields = variants.some((v) => v.renamed && Object.values(expectedCategories(v.cfg, String(v.model.layer).toUpperCase())).includes('dict'));
  if (!hasDictFields) bad('dict-no-fields', '② 字典表名换成真实名之后，没有任何夹具模型出现字典翻译字段（守卫的字典用例没有对象）');
  if (dictLines.renamed === 0) bad('dict-renamed-zero', '② 字典表名换成真实名后应出现 dict 行，实得 0 行（DICT_TABLE 没起作用）');
  if (dictLines.masked !== 0) bad('dict-masked-nonzero', `② 字典表名是脱敏名时不该有 dict 行，实得 ${dictLines.masked} 行`);
  for (const s of structCounts.filter((x) => x.includes('（脱敏字典表名）'))) report.push('结构行 ' + s);
  report.push(`字典常量：脱敏表名时 dict 行 ${dictLines.masked}；换成真实表名 ${REAL_DICT} 后 dict 行 ${dictLines.renamed}（全部 real-* 与基线模型的全量 + 增量合计）`);

  // 注释里写着满足条件的 FROM / JOIN 文字也不着色（块注释、行注释、行尾注释）
  const b52 = lists.find((x) => x.label === 'baseline:52');
  const cfg52 = cfgOf(b52.model);
  const jt = cfg52.sourceTables.find((t) => !t.isPrimary);
  const prim = cfg52.sourceTables.find((t) => t.isPrimary);
  {
    const doc = ['/*', `FROM ${prim.name} ${prim.alias}`, `LEFT JOIN ${jt.name} ${jt.alias}`, '*/', `-- FROM ${prim.name} ${prim.alias}`, `SELECT 1 -- FROM ${prim.name} ${prim.alias}`].join('\n');
    const got = getCls(doc, cfg52, 'DWD', '注释里的 FROM / JOIN 例子');
    if (got === null) noCls('comment-text', '注释里的 FROM / JOIN 例子');
    else if (got.some((p) => p !== null)) bad('comment-text', '② 注释里的 FROM / JOIN 文字不该着色，实得 ' + JSON.stringify(got));
    const real = [`FROM dbo.${prim.name} ${prim.alias}`, `    LEFT JOIN ${jt.name} AS ${jt.alias}`, `FROM dbo.${prim.name}`, `FROM ${prim.name} other`, `    LEFT JOIN ${jt.name} other`, `    LEFT JOIN other_table ${jt.alias}`, `FROM ${prim.name} AS ${prim.alias};`].join('\n');
    const gr = getCls(real, cfg52, 'DWD', '带别名 / schema 的 FROM / JOIN 例子');
    const g2 = gr === null ? null : gr.map((p) => (p ? p.k : null)).join(',');
    if (g2 === null) noCls('from-join-forms', '带别名 / schema 的 FROM / JOIN 例子');
    else if (g2 !== 'src,join,,,,,src') bad('from-join-forms', '② 带别名的主表 FROM（可带 schema 前缀、AS、分号）与「表名 + 别名」都对上配置的 JOIN 才着色；不带别名的 FROM、别名不是主表别名的 FROM、只有表名或只有别名对上的 JOIN 都不着色；实得 ' + g2);
    // 字符串字面量里的 JOIN / FROM / WHERE 不算结构行（预筛：98A M1）
    const lit = [`    'LEFT JOIN ${jt.name} ${jt.alias}' AS note_a,`, `    'JOIN dbo.${jt.name} ${jt.alias}' AS note_b,`, `    LEFT JOIN ${jt.name} ${jt.alias} ON 1 = 1`].join('\n');
    const gl = getCls(lit, cfg52, 'DWD', '字符串里的 JOIN 例子');
    const g3 = gl === null ? null : gl.map((p) => (p ? p.k : null)).join(',');
    if (g3 === null) noCls('join-in-string', '字符串里的 JOIN 例子');
    else if (g3 !== ',,join') bad('join-in-string', '② 字符串字面量里的 JOIN（表名与别名碰巧对上配置）不该着 join，行首真正的 JOIN 才着；实得 ' + g3);
    // 方括号 / 双引号标识符里的 JOIN 同样不算结构行
    const lq = [`    [LEFT JOIN ${jt.name} ${jt.alias}] AS note_c,`, `    "JOIN ${jt.name} ${jt.alias}" AS note_d,`, `    LEFT JOIN ${jt.name} ${jt.alias} ON 1 = 1`].join('\n');
    const gq = getCls(lq, cfg52, 'DWD', '带引号标识符里的 JOIN 例子');
    const g4 = gq === null ? null : gq.map((p) => (p ? p.k : null)).join(',');
    if (g4 === null) noCls('join-in-quoted-ident', '带引号标识符里的 JOIN 例子');
    else if (g4 !== ',,join') bad('join-in-quoted-ident', '② 方括号 / 双引号标识符里的 JOIN（表名与别名碰巧对上配置）不该着 join，行首真正的 JOIN 才着；实得 ' + g4);
  }
  // DIM 55 的用户 CTE：`FROM ods_w0006_w0037_df`（不带别名）与 `INNER JOIN w0037_w0144 p`（只有别名恰好等于配置里 p 关联）按行内容定位，全量与增量里都必须无色（预筛 MED-1）
  {
    const b55 = lists.find((x) => x.label === 'baseline:55');
    const sr55 = batch.results.get('L:' + b55.label);   // 与 ① 同一份服务端生成结果（同一个模型）
    const outs55 = sr55.ok ? sr55.outs : null;
    if (outs55 === null) bad('dim55-cte', `② DIM 55：服务端生成失败（${sr55.error}），没有语句可查`);
    for (const sub of outs55 === null ? [] : ['full', 'incr']) {
      const ls = outs55[sub].split('\n');
      const prov = getCls(outs55[sub], cfgOf(b55.model), 'DIM', `DIM 55 ${sub}`);
      if (prov === null) { noCls('dim55-cte', `DIM 55 ${sub}`); continue; }   // 超时 / 抛错 / 形状不对：getCls 已经判红，这条专项也记一条失败（不再把 null 转成空数组后跳过逐行检查）
      const noAlias = ls.map((l, i) => (l.trim() === 'FROM ods_w0006_w0037_df' ? i : -1)).filter((i) => i >= 0);
      const cteJoin = ls.map((l, i) => (/^\s*INNER JOIN w0037_w0144 p\b/.test(l) ? i : -1)).filter((i) => i >= 0);
      if (!noAlias.length || !cteJoin.length) bad('dim55-cte', `② DIM 55 ${sub}：没找到用户 CTE 里的「FROM ods_w0006_w0037_df」或「INNER JOIN w0037_w0144 p」行，守卫的判断没有对象`);
      for (const i of [...noAlias, ...cteJoin]) if (prov[i] !== null) bad('dim55-cte', `② DIM 55 ${sub} 第 ${i + 1} 行（${ls[i].trim().slice(0, 40)}）应无色，实得 ${prov[i].k}`);
    }
  }
  // 过滤条件：边界（x = 1 不命中 WHERE x = 10 / WHERE ax = 1；命中行尾、分号、AND / OR、右括号前）、字符串字面量（里面的内容 / 空白）、空首行、对象写法的 stateFilter、引号里的 --
  {
    const dwd = (cond) => ({ dwdConfig: { filterCondition: cond }, sourceTables: [{ name: 't_main', alias: 'a', isPrimary: true }], selectedFields: [], derivedFields: [] });
    // 固定例子都在 vm 里带超时跑（3 秒）：被测的过滤条件匹配循环以后改坏（不前进）时，记 classify-timeout，不会把守卫自己挂住。
    // 超时 / 抛错 / 形状不对由 getCls 记成 classify-timeout / exec-fail / classify-shape，at 这时返回 undefined；null 是「这一行合法地没有着色」，不是缺值
    const at = (cfg, text, idx, layer) => { const v = getCls(text, cfg, layer || 'DWD', `固定例子「${text.replace(/\n/g, '\\n').slice(0, 50)}」`, 3000); return v === null ? undefined : (v[idx] ? v[idx].k : null); };
    const one = (cfg, text, layer) => at(cfg, text, 0, layer);
    // 拿到 undefined（没有分类结果）也记这条检查的失败，不跳过（只有合法的 null = 无色才能与「应无色」相等）
    const expectK = (g, want, id, msg) => { if (g === undefined) noCls(id, '过滤条件 / 结构行的固定例子'); else if (g !== want) bad(id, msg(g)); };
    const cfg = dwd('x = 1');
    const cases = [['WHERE x = 10', null, 'where-right-boundary'], ['WHERE ax = 1', null, 'where-left-boundary'], ['WHERE x = 1', 'rule', 'where-match'], ['WHERE x  =   1 ;', 'rule', 'where-match'],
      ['WHERE x = 1 AND y = 2', 'rule', 'where-match'], ['WHERE x = 1 or y = 2', 'rule', 'where-match'], ['WHERE (x = 1)', 'rule', 'where-match'], ['WHERE y = 2', null, 'where-match']];
    for (const [text, want, id] of cases) expectK(one(cfg, text), want, id, (g) => `② 过滤条件 x = 1 对「${text}」应是 ${want}，实得 ${g}`);
    expectK(one(dwd(''), 'WHERE x = 1'), null, 'where-match', () => '② 过滤条件为空时没有 rule 行');
    // 上一行开着块注释：本行 `s.status = 1 AND 注释 */ WHERE s.id > 0` 里的过滤条件文字在注释里，真正的 WHERE 后面没有它 → 不着 rule；对照：注释早已结束的同样条件着 rule；注释里的条件文字不因为「这一行有 WHERE」就被匹配
    {
      const cs = dwd('s.status = 1');
      expectK(at(cs, '/* 上一行开启块注释\ns.status = 1 AND 注释 */ WHERE s.id > 0', 1), null, 'where-block-comment-carry', (g) => `② 上一行开着块注释、本行「s.status = 1 AND 注释 */ WHERE s.id > 0」（条件 s.status = 1 只出现在注释里）应无色，实得 ${g}`);
      expectK(at(cs, '/* 注释 */\nWHERE s.status = 1 AND s.id > 0', 1), 'rule', 'where-match', (g) => `② 注释已结束的 WHERE s.status = 1 AND … 应是 rule，实得 ${g}`);
      expectK(at(cs, '/* 开启\n结束 */ WHERE s.status = 1', 1), 'rule', 'where-match', (g) => `② 上一行开着块注释、本行注释收尾后的 WHERE s.status = 1 应是 rule，实得 ${g}`);
    }
    // 字符串字面量
    const litCases = [
      [dwd('a.flag = 1'), "WHERE c = '前缀 a.flag = 1 AND 后缀'", null, 'where-in-string'],
      [dwd('a.flag = 1'), "WHERE a.flag = 1 AND c = 'x'", 'rule', 'where-match'],
      [dwd("x = 'A  B'"), "WHERE x = 'A B'", null, 'literal-space'],
      [dwd("x = 'A B'"), "WHERE x = 'A  B'", null, 'literal-space'],
      [dwd("x = 'A  B'"), "WHERE x = 'A  B'", 'rule', 'literal-space'],
      [dwd("x = 'A B'"), "WHERE   x   =   'A B'  ;", 'rule', 'literal-space'],
      [dwd("x = 'a -- b'"), "WHERE x = 'a -- b'", 'rule', 'filter-comment-quote'],
      [dwd('x = 1'), 'WHERE x = 1 -- 备注', 'rule', 'filter-comment-quote'],
      [dwd('x = 1'), 'WHERE /* 备注 */ x = 1', 'rule', 'filter-comment-quote'],
    ];
    for (const [c, text, want, id] of litCases) expectK(one(c, text), want, id, (g) => `② 过滤条件 ${JSON.stringify((c.dwdConfig || {}).filterCondition)} 对「${text}」应是 ${want}，实得 ${g}`);
    // 空首行：配置值是「换行 + x = 1」→ 首行为空，不登记；WHERE 行（含 WHERE y = 2、WHERE x = 1）都无色；整条检查在 vm 里带超时跑（防挂起：超时记 classify-timeout，不记成这条业务检查）
    const emptyFirst = dwd('\nx = 1');
    const sfE = structFacts(emptyFirst, 'DWD');
    if (sfE.filters.length !== 0 || sfE.whereMatches('WHERE y = 2', 'WHERE y = 2') !== false) bad('where-empty-first-line', '② 守卫自己的期望：首行为空的过滤条件不登记、WHERE y = 2 不命中');
    for (const text of ['WHERE y = 2', 'WHERE x = 1', 'WHERE']) expectK(one(emptyFirst, text), null, 'where-empty-first-line', (g) => `② 过滤条件首行为空（换行 + x = 1）时「${text}」应无色，实得 ${JSON.stringify(g)}`);
    // DIM 的 stateFilter：对象写法 { field, value } → <主表别名>.<field> = <value>；字符串写法 c. 换成主表别名
    const dimCfg = (sf) => ({ scdConfig: { fieldMappings: [], derivedFields: [], options: { stateFilter: sf } }, sourceTables: [{ name: 't_main', alias: 'a', isPrimary: true }] });
    const objCfg = dimCfg({ field: 'status', value: 3 });
    const sfO = structFacts(objCfg, 'DIM');
    if (sfO.filters.length !== 1 || sfO.filters[0].s !== 'a.status = 3') bad('dim-filter-object', '② 守卫自己的期望：对象写法 { field: status, value: 3 } 应得过滤条件 a.status = 3，实得 ' + JSON.stringify(sfO.filters.map((f) => f.s)));
    for (const [text, want] of [['WHERE a.status = 3', 'rule'], ['WHERE a.status = 4', null], ['WHERE a.status = 3 AND x = 1', 'rule']]) expectK(one(objCfg, text, 'DIM'), want, 'dim-filter-object', (g) => `② DIM 对象写法的 stateFilter 对「${text}」应是 ${want}，实得 ${g}`);
    for (const [text, want] of [['WHERE a.state = 3', 'rule'], ['WHERE c.state = 3', null]]) expectK(one(dimCfg('c.state = 3'), text, 'DIM'), want, 'dim-filter-string', (g) => `② DIM 字符串写法的 stateFilter（c. 换成主表别名 a.）对「${text}」应是 ${want}，实得 ${g}`);
    // 守卫自己的剥注释只剥引号之外的 --：引号里的 -- 不当注释
    const sfQ = structFacts(dwd("x = 'a -- b'"), 'DWD');
    const scQ = gScan(["WHERE x = 'a -- b' -- 备注"])[0];
    if (sfQ.filters.length !== 1 || sfQ.filters[0].s !== "x = 'a -- b'" || !sfQ.whereMatches(scQ.mask.trim(), scQ.code)) bad('guard-quote-aware', '② 守卫自己的剥注释应只剥引号之外的 --（引号里的 -- b 要留着）');
  }
  // 最小例子：同名字段的优先级（关联类盖过主表直取）、SELECT 之外的 AS 行不着色、无 AS 回退只用于 DIM 且只认整条投影项、sys 必须 dw_ 前缀、ref 与行的输出名一一对应、派生段
  {
    const dwd = (fields, derivedFields) => ({ dwdConfig: {}, sourceTables: [{ name: 't_main', alias: 'a', isPrimary: true }, { name: 't_other', alias: 'd' }], selectedFields: fields, derivedFields: derivedFields || [] });
    const dim = (maps) => ({ scdConfig: { fieldMappings: maps, derivedFields: [] }, sourceTables: [{ name: 't_main', alias: 'a', isPrimary: true }] });
    // 非正常结果（超时 / 抛错 / 形状不对）时 getCls 已判红，这里返回 null（合法的结果是字符串，空串也是字符串）；chk 拿到 null 同样记这条检查的失败，不跳过
    const ks = (text, cfg, layer) => { const v = getCls(text, cfg, layer, '最小例子「' + text.replace(/\n/g, '\\n').slice(0, 40) + '」', 3000); return v === null ? null : v.map((p) => (p ? p.k : null)).join(','); };
    const rs = (text, cfg, layer) => { const v = getCls(text, cfg, layer, '最小例子「' + text.replace(/\n/g, '\\n').slice(0, 40) + '」', 3000); return v === null ? null : v.map((p) => (p ? p.ref : null)).join(','); };
    const chk = (g, want, id, msg) => { if (g === null || g === undefined) noCls(id, '最小例子'); else if (g !== want) bad(id, msg(g)); };
    chk(ks('SELECT\n    a.k AS x,', dwd([{ targetField: 'x', srcField: 'k' }, { targetField: 'x', srcField: 'd.v' }]), 'DWD'), ',jf', 'prio-same-name', (g) => '② 同名字段（主表直取在先、关联取值在后）应着 jf（关联类盖过主表直取），实得 ' + g);
    chk(ks('a.k AS x,\nSELECT\n    a.k AS x,', dwd([{ targetField: 'x', srcField: 'k' }]), 'DWD'), ',,field', 'select-scope', (g) => '② SELECT 之前的 AS 行不该着色，实得 ' + g);
    const p7a = ks('SELECT\n    vc.x,', dwd([{ targetField: 'x', srcField: 'k' }]), 'DWD');
    const p7b = ks('SELECT\n    vc.x,', dim([{ targetField: 'x', srcField: 'k' }]), 'DIM');
    if (p7a === null || p7b === null) noCls('dim-fallback', '没有 AS 的「别名.名」最小例子');
    else if (p7a !== ',' || p7b !== ',field') bad('dim-fallback', `② 没有 AS 的「别名.名」行只在 DIM 里按输出名着色：DWD 应无色、DIM 应着 field，实得 DWD「${p7a}」、DIM「${p7b}」`);
    chk(ks('SELECT\n    COALESCE(vc.a, vc.code),\n    vc.code,\n    vc.code  -- 备注\n', dim([{ targetField: 'code', srcField: 'k' }]), 'DIM'), ',,field,field,', 'dim-fallback-expr', (g) => '② 无 AS 回退只认整条投影项就是「别名.标识符」：COALESCE(vc.a, vc.code), 这种表达式不着字段色，vc.code, 与带行尾注释的 vc.code 着 field；实得 ' + g);
    chk(ks('SELECT\n    NULL AS dw_hash_val,\n    NULL AS other_col,', dwd([]), 'DWD'), ',sys,', 'sys-prefix', (g) => '② 只有 dw_ 开头的输出名才着 sys，实得 ' + g);
    // 逐行绑定：两条类别相同、输出名不同的行，ref 必须各是自己的名字（互换 / 错位都判红）
    const bindCfg = dwd([{ targetField: 'x', srcField: 'k' }, { targetField: 'y', srcField: 'm' }, { targetField: 'z', srcField: 'n' }]);
    chk(rs('SELECT\n    a.k AS x,\n    a.m AS y,\n    a.n AS z', bindCfg, 'DWD'), ',f:x,f:y,f:z', 'ref-bind-rows', (g) => '② 三条类别相同、输出名不同的行，ref 必须各是自己的输出名（f:x / f:y / f:z），实得 ' + g);
    // 派生段：段内整段 der，段外的普通 FROM 无色（不因为「实际结果里有 der」就放过）、主表 FROM 着 src
    const derCfg = dwd([{ targetField: 'k', srcField: 'k' }], [{ name: 'flag' }]);
    const derText = ['SELECT', '    CASE', '        WHEN EXISTS (', '            SELECT 1', '            FROM dbo.other o', '            WHERE o.k = a.k', '        ) THEN 1', '        ELSE 0', '    END AS flag,', '    a.k AS k', 'FROM t_main a', 'FROM dbo.other o2'].join('\n');
    chk(ks(derText, derCfg, 'DWD'), ',der,der,der,der,der,der,der,der,field,src,', 'der-span-example', (g) => '② 派生段（CASE … END AS flag）内整段是 der（含里面 EXISTS 子查询的 FROM / WHERE），段外的主表 FROM 着 src、普通 FROM 无色；实得 ' + g);
    chk(ks(['SELECT', '    CASE', '        WHEN 1 = 1 THEN 1', '    END AS not_cfg,', '    a.k AS k'].join('\n'), derCfg, 'DWD'), ',,,,field', 'der-span-example', (g) => '② 收尾名不是配置派生字段的 CASE 段整段无色，实得 ' + g);
  }
  // DROP TABLE 识别：在代码标记上识别，注释 / 字符串 / 带引号标识符里的不算、只算可执行的真实表（删临时表不算）
  {
    const dropCases = [['DROP TABLE dbo.t;', true], ['  drop  table  dbo.t', true], ['IF OBJECT_ID(\'dbo.t\', \'U\') IS NOT NULL\n    DROP TABLE dbo.t;\nGO', true], ['DROP TABLE IF EXISTS dbo.t', true], ['DROP\nTABLE dbo.t', true],
      ['-- DROP TABLE dbo.t', false], ['/* DROP TABLE dbo.t */', false], ['/*\nDROP TABLE dbo.t\n*/', false], ["SELECT 'DROP TABLE dbo.t' AS x", false], ['SELECT 1 -- DROP TABLE dbo.t', false],
      ['DROP TABLE #changes;', false], ['IF OBJECT_ID(\'tempdb..#t\') IS NOT NULL DROP TABLE #t;', false], ['DROP TABLE IF EXISTS #t', false], ['CREATE TABLE t (a INT);', false],
      // 逗号分隔的多表清单：整张扫完，任一项不是临时表就算
      ['DROP TABLE #a, dbo.b;', true], ['DROP TABLE IF EXISTS #a, dbo.b', true], ['DROP TABLE #a,\n    dbo.b', true], ['DROP TABLE dbo.b, #a', true], ['DROP TABLE #a, #b', false], ['DROP TABLE IF EXISTS #a,#b;', false], ['DROP TABLE #a;\nSELECT dbo.b', false],
      // 方括号 / 双引号标识符里的内容不算（[#t] 仍是临时表；[dbo].[x] 是真实表）
      ['SELECT 1 AS [DROP TABLE x]', false], ['SELECT 1 AS "DROP TABLE x"', false], ['DROP TABLE [dbo].[x]', true], ['DROP TABLE [#t]', false], ['DROP TABLE "dbo"."x"', true],
      // 98R-A：方括号 / 双引号标识符里的 -- 不是注释（漏报例：其后的真实 DROP TABLE 必须仍被识别）；跨行字符串里整行的 DROP TABLE 不是语句（误报例）；带转义的标识符 / 字符串不提前收尾
      ['SELECT [--] FROM dbo.src; DROP TABLE dbo.dst;', true, 'drop-bracket-comment'], ['SELECT "--" FROM dbo.src; DROP TABLE dbo.dst;', true, 'drop-bracket-comment'],
      ["PRINT N'第一行\nDROP TABLE dbo.dst;\n末行';", false, 'drop-multiline-string'], ["PRINT 'it''s\nDROP TABLE dbo.dst;\nend';", false, 'drop-multiline-string'],
      ['SELECT [a]]b] FROM dbo.src; DROP TABLE dbo.dst;', true, 'drop-escape'], ['SELECT "a""b" FROM dbo.src; DROP TABLE dbo.dst;', true, 'drop-escape'], ["SELECT N'x''y' FROM dbo.src; DROP TABLE dbo.dst;", true, 'drop-escape'],
      ['SELECT [a]]DROP TABLE dbo.t]', false, 'drop-escape'], ['SELECT "a""DROP TABLE dbo.t"', false, 'drop-escape'], ["SELECT N'x''DROP TABLE dbo.t'", false, 'drop-escape'],
      ['/*\nDROP TABLE dbo.a\n*/\nDROP TABLE dbo.b', true, 'drop-block-multiline'], ['/*\nDROP TABLE dbo.a\n*/\nSELECT 1', false, 'drop-block-multiline']];
    for (const [text, want, id] of dropCases) { const g = sql.dropsTable(text); if (g !== want) bad(id || 'drop-table', `② DROP TABLE 识别：「${text.replace(/\n/g, '\\n')}」应是 ${want}，实得 ${g}`); }
  }
  // 词法：全文一遍扫描（字符串 / 块注释 / 方括号与双引号标识符可以跨行，带转义；N 前缀；行的切法与 splitLines 一致）
  {
    const lx = (text) => sql.lexSql(text);
    const has = (toks, t, s) => toks.some((x) => x.t === t && x.s === s);
    const ms = lx("PRINT N'第一行\nDROP TABLE dbo.dst;\n末行' + x");
    if (ms.length !== 3 || ms[1].length !== 1 || ms[1][0].t !== 's' || ms[1][0].s !== 'DROP TABLE dbo.dst;' || !ms[1][0].cont || ms[2][0].t !== 's' || ms[2][0].s !== "末行'" || !ms[2][0].cont || ms[2].length !== 2 || ms[2][1].t !== null) bad('lex-string-multiline', '③ 词法：跨行字符串应在每一行各留一段（后续行带 cont），收尾引号之后恢复成普通文字；实得 ' + JSON.stringify(ms));
    const mb = lx('/* a\nb */ c');
    if (mb.length !== 2 || mb[0].length !== 1 || mb[0][0].t !== 'c' || mb[1][0].t !== 'c' || mb[1][0].s !== 'b */' || !mb[1][0].cont || mb[1].length !== 2 || mb[1][1].t !== null) bad('lex-block-multiline', '③ 词法：跨行块注释应在每一行各留一段（后续行带 cont），收尾之后恢复成普通文字；实得 ' + JSON.stringify(mb));
    const q1 = lx('SELECT [--] FROM t')[0];
    if (!has(q1, 'q', '[--]') || q1.some((x) => x.t === 'c')) bad('lex-bracket', '③ 词法：方括号标识符 [--] 是一个整体（q），里面的 -- 不是注释；实得 ' + JSON.stringify(q1));
    const q2 = lx('SELECT [a]]b] AS x')[0];
    if (!has(q2, 'q', '[a]]b]') || q2.filter((x) => x.t === 'q').length !== 1) bad('lex-bracket-escape', '③ 词法：[a]]b] 里的 ]] 是转义，整个是一个标识符；实得 ' + JSON.stringify(q2));
    const q3 = lx('SELECT "a""b" AS x')[0];
    if (!has(q3, 'q', '"a""b"') || q3.filter((x) => x.t === 'q').length !== 1) bad('lex-dquote-escape', '③ 词法："a""b" 里的 "" 是转义，整个是一个双引号标识符；实得 ' + JSON.stringify(q3));
    const q4 = lx('SELECT "--" FROM t')[0];
    if (!has(q4, 'q', '"--"') || q4.some((x) => x.t === 'c')) bad('lex-dquote', '③ 词法：双引号标识符 "--" 是一个整体（q），里面的 -- 不是注释；实得 ' + JSON.stringify(q4));
    const s1 = lx("SELECT N'x''y' AS z")[0];
    if (!has(s1, 's', "N'x''y'") || s1.filter((x) => x.t === 's').length !== 1) bad('lex-nprefix', "③ 词法：N'x''y' 是一个字符串（N 前缀算在里面，'' 是转义）；实得 " + JSON.stringify(s1));
    const s2 = lx("SELECT 'x''y' AS z")[0];
    if (!has(s2, 's', "'x''y'")) bad('lex-string-escape', "③ 词法：'x''y' 是一个字符串（'' 是转义）；实得 " + JSON.stringify(s2));
    for (const t of ['a\r\nb', "x 'a\r\nb' y\r\n", '/* a\r\nb */\r\nc', 'a\nb\n', '', '[a\nb] c\n"d\ne"', "-- x\r\nSELECT 'p\r\nq'\r\nFROM t"]) {
      const lines = lx(t);
      if (lines.length !== sql.splitLines(t).length) bad('lex-line-count', `③ 词法：「${t.replace(/\r/g, '\\r').replace(/\n/g, '\\n')}」按行切开应与 splitLines 同样 ${sql.splitLines(t).length} 行，实得 ${lines.length} 行`);
      const back = lines.map((l) => l.map((x) => x.s).join('')).join('\n');
      if (back !== t.replace(/\r\n/g, '\n')) bad('lex-roundtrip', `③ 词法：「${t.replace(/\r/g, '\\r').replace(/\n/g, '\\n')}」各行标记的文字拼回去应等于原文（换行归一后），实得「${back.replace(/\n/g, '\\n')}」`);
    }
  }

  // ③ 外壳依赖检查用的清单 REQUIRED_GEN 与 generateFor 实际调用的生成器函数一致，且都是库导出的函数（页面没有内联脚本，单一源守卫 verify-model-script-gen-single-source.js 管不到这里）
  const reqR = callIn(gctx, 'module.exports.REQUIRED_GEN', [], CALL_MS);   // 导出读取也带时限：超时 / 抛错 / 不是数组都判红，不当成空清单放过
  if (reqR.status !== 'ok' || !Array.isArray(reqR.value)) bad(reqR.status === 'timeout' ? 'fixed-timeout' : 'req-gen-export', `③ 读取 REQUIRED_GEN 失败：${reqR.status === 'ok' ? '不是数组（' + typeof reqR.value + '）' : reqR.error}`);
  const req = reqR.status === 'ok' && Array.isArray(reqR.value) ? reqR.value : [];
  const used = [...new Set([...sqlSrc.matchAll(/\bapi\.([A-Za-z0-9_]+)\(/g)].map((m) => m[1]))];
  for (const n of req) if (typeof genApi[n] !== 'function') bad('req-gen-export', `③ REQUIRED_GEN 里的 ${n} 不是 model-script-gen.js 导出的函数`);
  for (const n of used) if (!req.includes(n)) bad('req-gen-used', `③ generateFor 调用了 ${n}，它不在 REQUIRED_GEN 里（外壳的依赖检查不会发现它缺失）`);
  for (const n of req) if (!used.includes(n)) bad('req-gen-listed', `③ REQUIRED_GEN 里的 ${n} 没有被 generateFor 调用（清单与实现不一致）`);

  // ③ 小函数
  const pkgOf = (files, origin) => ({ origin: origin || 'save', scripts: files.map(([name, content]) => ({ name, content })) });
  const txt = (d, key) => (d.tabs.find((t) => t.key === key) || {}).text;
  const d1 = sql.describePackage(pkgOf([['t_DDL.sql', 'A'], ['t_变更追踪DDL.sql', 'B'], ['t_全量初始化.sql', 'F'], ['t_增量加载.sql', 'I'], ['t_FDL节点.sql', 'N'], ['t_质量规则.sql', 'Q']]), false);
  if (d1.mode !== 'kinds' || txt(d1, 'ddl') !== 'A\n\nB') bad('pkg-ddl-companion', '③ 标准版本包：DDL 子页应是主 DDL + 空行 + 变更追踪 DDL（A\\n\\nB）');
  if (d1.mode !== 'kinds' || txt(d1, 'full') !== 'F' || txt(d1, 'incr') !== 'I' || txt(d1, 'fdl') !== 'N') bad('pkg-four-tabs', '③ 标准版本包：全量 / 增量 / FDL 子页不对');
  if (d1.tabs.length !== 4) bad('pkg-four-tabs', '③ 标准版本包：子切换应固定四个（质量规则不进子切换）');
  const d2 = sql.describePackage(pkgOf([['t_DDL.sql', 'A']]), false);
  if (d2.mode !== 'kinds' || txt(d2, 'full') !== null || d2.tabs.length !== 4) bad('pkg-missing', '③ 缺文件的包：子切换仍应是四个，缺的那个 text 为 null');
  if (sql.describePackage(pkgOf([['t_DDL.sql', 'A']], 'migration_legacy_files'), false).mode !== 'files') bad('pkg-migration-legacy', '③ migration_legacy_files 应按文件切换');
  if (sql.describePackage(pkgOf([['t_DDL.sql', 'A']], 'migration_files'), false).mode !== 'files') bad('pkg-migration-files', '③ migration_files 应按文件切换');
  if (sql.describePackage(pkgOf([['t_DDL.sql', 'A']]), true).mode !== 'files') bad('pkg-custom', '③ 登记实现的包应按文件切换');
  const d3 = sql.describePackage(pkgOf([['abc.sql', 'A'], ['t_DDL.sql', 'B']]), false);
  if (d3.mode !== 'files' || d3.tabs.map((t) => t.label).join('|') !== 'abc.sql|t_DDL.sql') bad('pkg-nonstd', '③ 任一文件名不是标准后缀时应按文件切换，按钮文字是文件名、顺序不变');
  if (sql.describePackage(pkgOf([['a_DDL.sql', 'A'], ['b_DDL.sql', 'B']]), false).mode !== 'files') bad('pkg-dup', '③ 同一种后缀出现两次应按文件切换');
  if (sql.defaultSub(d2.tabs) !== 'ddl' || sql.defaultSub(d1.tabs) !== 'full') bad('pkg-default-sub', '③ 默认子页：有全量取全量，否则取第一个存在的');
  // 包形态：空脚本数组 → 没有子页（包级空态）；只有变更追踪 DDL（没有主 DDL）→ 按文件切换，每个文件都能看到
  const dEmpty = sql.describePackage(pkgOf([]), false);
  if (dEmpty.tabs.length !== 0) bad('pkg-empty', `③ 空脚本数组应得没有子页的描述（让包级空态生效），实得 ${dEmpty.mode} ${dEmpty.tabs.length} 个子页`);
  if (sql.describePackage({ origin: 'save', scripts: [] }, true).tabs.length !== 0 || sql.describePackage({ origin: 'save' }, false).tabs.length !== 0) bad('pkg-empty', '③ 空脚本数组 / 没有 scripts 字段（custom 或标准）都应得没有子页的描述');
  const dComp = sql.describePackage(pkgOf([['t_变更追踪DDL.sql', 'B']]), false);
  if (dComp.mode !== 'files' || dComp.tabs.length !== 1 || dComp.tabs[0].label !== 't_变更追踪DDL.sql' || dComp.tabs[0].text !== 'B') bad('pkg-companion-only', '③ 只有变更追踪 DDL（没有主 DDL）应按文件切换，保证这个文件能看到');
  const dComp2 = sql.describePackage(pkgOf([['t_变更追踪DDL.sql', 'B'], ['t_全量初始化.sql', 'F']]), false);
  if (dComp2.mode !== 'files' || dComp2.tabs.map((t) => t.label).join('|') !== 't_变更追踪DDL.sql|t_全量初始化.sql') bad('pkg-companion-only', '③ 变更追踪 DDL + 全量（没有主 DDL）应按文件切换，两个文件都能看到');
  // 四种语句（全量 / 增量 / DDL / FDL 节点）一种都没有（例如只有质量规则文件、质量规则 + 变更追踪 DDL）：按文件切换，每个文件都能看到
  const dQ = sql.describePackage(pkgOf([['t_质量规则.sql', 'Q']]), false);
  if (dQ.mode !== 'files' || dQ.tabs.length !== 1 || dQ.tabs[0].label !== 't_质量规则.sql' || dQ.tabs[0].text !== 'Q') bad('pkg-no-sub-kinds', '③ 只有质量规则文件的包应按文件切换，保证这个文件能看到（不是四个空子页）');
  const dQ2 = sql.describePackage(pkgOf([['t_质量规则.sql', 'Q'], ['t_变更追踪DDL.sql', 'B']]), false);
  if (dQ2.mode !== 'files' || dQ2.tabs.length !== 2) bad('pkg-no-sub-kinds', '③ 质量规则 + 变更追踪 DDL（没有四种语句）应按文件切换，两个文件都能看到');
  if (sql.describePackage(pkgOf([['t_质量规则.sql', 'Q'], ['t_全量初始化.sql', 'F']]), false).mode !== 'kinds') bad('pkg-no-sub-kinds', '③ 质量规则 + 全量（有四种语句之一）仍按四个子页显示');
  // 「平台生成的语句」（platformGenerated，C3b-5）：与服务端 version-codec.js 的 projectionOf 同口径——现场生成是；版本包 kind 不是 custom、config_mode 不是 custom、origin 是 save / backfill / migration_generated、且按种类展示才是；其余（legacy_task / migration_files / migration_legacy_files / migration_empty、custom、按文件展示、没有来源）都不是
  {
    const std = [['t_DDL.sql', 'A'], ['t_全量初始化.sql', 'F'], ['t_增量加载.sql', 'I'], ['t_FDL节点.sql', 'N']];
    const pk = (origin, over, files) => ({ type: 'package', pkg: { ...pkgOf(files || std, origin), config_mode: 'standard', ...(over || {}) } });
    const pgCases = [
      [{ type: 'generated' }, 'standard', true, '没有版本包、现场生成'], [pk('save'), 'standard', true, 'origin save 且按种类展示'], [pk('backfill'), 'standard', true, 'origin backfill 且按种类展示'], [pk('migration_generated'), 'standard', true, 'origin migration_generated 且按种类展示'],
      [pk('save', { config_mode: 'custom' }), 'standard', false, 'pkg.config_mode 是 custom'], [pk('save'), 'custom', false, '登记实现（kind custom）'],
      [pk('legacy_task'), 'standard', false, 'origin legacy_task（即使标准文件名、按种类展示）'], [pk('migration_files'), 'standard', false, 'origin migration_files（即使文件名标准；服务端同样记 raw）'],
      [pk('migration_legacy_files'), 'standard', false, 'origin migration_legacy_files'], [pk('migration_empty', undefined, []), 'standard', false, 'origin migration_empty'],
      [pk('save', undefined, [['abc.sql', 'A'], ['t_DDL.sql', 'B']]), 'standard', false, 'origin save 但文件名不标准（按文件展示）'], [pk('unknown_origin'), 'standard', false, '不认识的 origin'],
      [{ type: 'none' }, 'custom', false, '没有版本包的登记实现'], [null, 'standard', false, '没有来源'],
    ];
    for (const [src, kind, want, what] of pgCases) {
      const g = sql.platformGenerated(src, kind);
      if (g !== want) bad('platform-generated', `③ platformGenerated（${what}）应是 ${want}，实得 ${g}`);
    }
    // pkg 缺 config_mode / config_mode 是空串：服务端 modeOf 把它们当 standard，页面同样不算 custom → 判「是」（origin save、按种类展示）
    const noMode = { type: 'package', pkg: pkgOf(std, 'save') };   // pkgOf 不带 config_mode
    const emptyMode = { type: 'package', pkg: { ...pkgOf(std, 'save'), config_mode: '' } };
    if (sql.platformGenerated(noMode, 'standard') !== true) bad('platform-generated', '③ platformGenerated（pkg 缺 config_mode、origin save）应是 true');
    if (sql.platformGenerated(emptyMode, 'standard') !== true) bad('platform-generated', '③ platformGenerated（pkg 的 config_mode 是空串、origin save）应是 true');
    // 与服务端 version-codec.js 的 projectionOf（纯函数，不读库，可直接 require）逐格互核：origin × config_mode 全部格子——
    //   页面判「是」⇒ 服务端必须是 generated；页面按种类展示（describePackage 给 kinds）且 kind 不是 custom、服务端是 generated ⇒ 页面必须判「是」；服务端抛错（不认识的 origin）⇒ 页面必须判「否」。
    //   已知且已接受的唯一不一致：kind 是 custom 而包是标准 save（页面「否」、服务端 generated，视图本来就按文件展示）——不在这个网格里（网格 kind 恒为 standard）。
    {
      const { projectionOf } = require('../routes/model-center/version-codec');
      const ORIGINS = ['save', 'backfill', 'migration_generated', 'migration_files', 'migration_legacy_files', 'legacy_task', 'migration_empty', 'x_unknown_origin'];
      const MODES = [['standard', 'standard'], ['custom', 'custom'], ['缺省', undefined], ['空串', '']];
      let cells = 0;
      for (const origin of ORIGINS) {
        for (const [modeLabel, modeVal] of MODES) {
          const pkg = pkgOf(std, origin);
          if (modeVal !== undefined) pkg.config_mode = modeVal;
          let server;
          try { server = projectionOf(origin, modeVal); } catch (e) { server = 'throws'; }
          const page = sql.platformGenerated({ type: 'package', pkg }, 'standard');
          const kinds = sql.describePackage(pkg, false).mode === 'kinds';
          cells++;
          const cell = `origin ${origin} × config_mode ${modeLabel}（服务端 ${server}，页面 ${page}，按种类展示 ${kinds}）`;
          if (page === true && server !== 'generated') bad('platform-vs-server', `③ ${cell}：页面判「是」但服务端不是 generated`);
          if (kinds && server === 'generated' && page !== true) bad('platform-vs-server', `③ ${cell}：服务端是 generated、页面按种类展示（kind 非 custom），页面应判「是」`);
          if (server === 'throws' && page !== false) bad('platform-vs-server', `③ ${cell}：服务端抛错，页面必须判「否」`);
        }
      }
      report.push(`platformGenerated 与服务端 projectionOf 互核：${cells} 格（origin ${ORIGINS.length} × config_mode ${MODES.length}）`);
    }
  }
  // ③ ODS（#121 C4d）：「同步脚本」认成 sync；子页按页面类型取（ODS 两个：建表脚本、同步后置脚本）；ODS 标准配置的版本包按种类展示的条件；DWD / DIM 的判定不变
  {
    const labels = (d) => d.tabs.map((t) => t.key + ':' + t.label).join('|');
    if (sql.kindOfFileName('t_同步脚本.sql') !== 'sync') bad('ods-kind-sync', '③ 文件名 t_同步脚本.sql 应认成 sync');
    if (sql.kindOfFileName('t_DDL.sql') !== 'ddl' || sql.kindOfFileName('t_变更追踪DDL.sql') !== 'companion' || sql.kindOfFileName('t_同步脚本.txt') !== null) bad('ods-kind-sync', '③ 认识同步脚本之后其余后缀的识别不变（DDL / 变更追踪DDL，不是 .sql 的文件不认）');
    const SYNC = [['t_DDL.sql', 'A'], ['t_同步脚本.sql', 'S']];
    // 子页：按页面类型取
    const og1 = sql.describeGenerated({ ddl: 'A', sync: 'S' }, '', true);
    if (og1.mode !== 'kinds' || labels(og1) !== 'ddl:建表脚本|sync:同步后置脚本' || txt(og1, 'ddl') !== 'A' || txt(og1, 'sync') !== 'S') bad('ods-describe-generated', `③ ODS 现场生成应是 ddl 建表脚本、sync 同步后置脚本两个子页（按这个顺序），实得 ${labels(og1)}`);
    const og2 = sql.describeGenerated(null, '失败原因', true);
    if (og2.tabs.length !== 2 || !og2.tabs.every((t) => t.text === null && t.error === '失败原因')) bad('ods-describe-generated', '③ ODS 生成失败时两个子页都带 error');
    const dg = sql.describeGenerated({ ddl: 'D', full: 'F', incr: 'I', fdl: 'N' }, '');
    if (labels(dg) !== 'full:全量|incr:增量|ddl:DDL|fdl:FDL 节点') bad('ods-dwd-unchanged', `③ 不带 ODS 标记时现场生成仍是 DWD / DIM 的四个子页（全量 / 增量 / DDL / FDL 节点），实得 ${labels(dg)}`);
    // ODS 版本包
    const o1 = sql.describePackage(pkgOf(SYNC), false, true);
    if (o1.mode !== 'kinds' || labels(o1) !== 'ddl:建表脚本|sync:同步后置脚本' || txt(o1, 'ddl') !== 'A' || txt(o1, 'sync') !== 'S') bad('ods-pkg-kinds', `③ ODS 标准配置的包（DDL + 同步脚本）应按两个子页展示，实得 ${o1.mode} ${labels(o1)}`);
    if (o1.mode === 'kinds' && (o1.tabs[0].files.map((f) => f.name).join('|') !== 't_DDL.sql' || o1.tabs[1].files.map((f) => f.name).join('|') !== 't_同步脚本.sql')) bad('ods-pkg-kinds', '③ ODS 两个子页各带自己的版本包文件（下载按钮用）');
    const o2 = sql.describePackage(pkgOf(SYNC.slice().reverse()), false, true);
    if (o2.mode !== 'kinds' || labels(o2) !== 'ddl:建表脚本|sync:同步后置脚本') bad('ods-pkg-kinds', '③ ODS 版本包里文件顺序反过来，子页顺序仍是建表脚本、同步后置脚本');
    const o3 = sql.describePackage(pkgOf([['t_DDL.sql', 'A']]), false, true);
    if (o3.mode !== 'kinds' || labels(o3) !== 'ddl:建表脚本|sync:同步后置脚本' || txt(o3, 'sync') !== null) bad('ods-pkg-kinds', '③ ODS 版本包只有 DDL：仍是两个子页，同步后置脚本缺文件（text 为 null）');
    const filesModes = [
      ['ODS 包多出全量初始化', pkgOf([...SYNC, ['t_全量初始化.sql', 'F']]), false, true],
      ['ODS 包多出质量规则', pkgOf([...SYNC, ['t_质量规则.sql', 'Q']]), false, true],
      ['ODS 包多出变更追踪DDL', pkgOf([...SYNC, ['t_变更追踪DDL.sql', 'B']]), false, true],
      ['ODS 包缺 DDL（只有同步脚本）', pkgOf([['t_同步脚本.sql', 'S']]), false, true],
      ['ODS 包同步脚本重名', pkgOf([...SYNC, ['u_同步脚本.sql', 'S2']]), false, true],
      ['ODS 包 DDL 重名', pkgOf([...SYNC, ['u_DDL.sql', 'A2']]), false, true],
      ['ODS 包有文件名不是标准写法', pkgOf([...SYNC, ['abc.sql', 'X']]), false, true],
      ['ODS 包来源是原样文件包 migration_files', pkgOf(SYNC, 'migration_files'), false, true],
      ['ODS 包来源是 migration_legacy_files', pkgOf(SYNC, 'migration_legacy_files'), false, true],
      ['ODS 登记实现的包（custom）', pkgOf(SYNC), true, true],
      ['DWD / DIM 的包里出现同步脚本文件（不带 ODS 标记）', pkgOf(SYNC), false],
      ['DWD / DIM 的包里出现同步脚本文件（带全量 / 增量）', pkgOf([['t_DDL.sql', 'A'], ['t_全量初始化.sql', 'F'], ['t_同步脚本.sql', 'S']]), false],
      ['DWD / DIM 的包只有同步脚本', pkgOf([['t_同步脚本.sql', 'S']]), false],
    ];
    for (const [what, pkg, custom, ods] of filesModes) {
      const d = sql.describePackage(pkg, custom, ods);
      if (d.mode !== 'files' || d.tabs.length !== pkg.scripts.length || d.tabs.some((t, i) => t.label !== pkg.scripts[i].name)) bad('ods-pkg-files', `③ ${what}：应按文件展示（每个文件一个子页，按钮文字是文件名），实得 ${d.mode} ${labels(d)}`);
    }
    // DWD / DIM 的判定与加入 sync 之前逐项相同：第三个参数缺省 / false 时，含同步脚本的包与不含的结果只差在多出的文件上
    const dw1 = sql.describePackage(pkgOf([['t_DDL.sql', 'A'], ['t_全量初始化.sql', 'F']]), false);
    if (dw1.mode !== 'kinds' || labels(dw1) !== 'full:全量|incr:增量|ddl:DDL|fdl:FDL 节点') bad('ods-dwd-unchanged', '③ DWD / DIM 的标准包仍按四个子页展示（全量 / 增量 / DDL / FDL 节点）');
    // 默认子页：ODS 是建表脚本（ODS 的子页里没有 full，取第一个有文本的；DDL 缺文本时取同步后置脚本）
    if (sql.defaultSub(o1.tabs) !== 'ddl' || sql.defaultSub(og1.tabs) !== 'ddl' || sql.defaultSub(og2.tabs) !== 'ddl') bad('ods-default-sub', '③ ODS 的默认子页应是 ddl（建表脚本），含生成失败时');
    // 平台生成判据：ODS 标准配置按种类展示的 save 包是；原样文件包、登记实现（kind odscustom / custom）、含同步脚本的 DWD 包都不是
    const odsPk = (origin, files, over) => ({ type: 'package', pkg: { ...pkgOf(files || SYNC, origin), config_mode: 'standard', ...(over || {}) } });
    for (const [src, kind, want, what] of [
      [{ type: 'generated' }, 'ods', true, 'ODS 没有版本包、现场生成'], [odsPk('save'), 'ods', true, 'ODS origin save 且按种类展示'], [odsPk('backfill'), 'ods', true, 'ODS origin backfill'], [odsPk('migration_generated'), 'ods', true, 'ODS origin migration_generated'],
      [odsPk('migration_files'), 'ods', false, 'ODS origin migration_files'], [odsPk('migration_legacy_files'), 'ods', false, 'ODS origin migration_legacy_files'], [odsPk('legacy_task'), 'ods', false, 'ODS origin legacy_task'],
      [odsPk('save', [...SYNC, ['t_全量初始化.sql', 'F']]), 'ods', false, 'ODS 包多出别的种类（按文件展示）'], [odsPk('save', [['t_同步脚本.sql', 'S']]), 'ods', false, 'ODS 包缺 DDL（按文件展示）'],
      [odsPk('save', undefined, { config_mode: 'custom' }), 'ods', false, 'ODS 包的 config_mode 是 custom'], [odsPk('save'), 'odscustom', false, '登记实现的 ODS（kind odscustom）'], [odsPk('save'), 'custom', false, 'kind custom'],
      [odsPk('save'), 'standard', false, 'DWD / DIM（kind standard）的包里有同步脚本文件：按文件展示，不是平台生成的语句'],
    ]) {
      const g = sql.platformGenerated(src, kind);
      if (g !== want) bad('ods-platform-generated', `③ platformGenerated（${what}）应是 ${want}，实得 ${g}`);
    }
    // 类型文字与字段对照的纯函数固定例子（口径钉在生成器上的逐行对拍在 ①′）
    const odsMod = require('../public/assets/js/model-page-ods.js');
    const T = (col) => odsMod.typeText(col);
    const typeCases = [
      [{ data_type: 'int', max_length: 4 }, 'INT'], [{ data_type: 'varchar', max_length: 50 }, 'VARCHAR(50)'], [{ data_type: 'NVARCHAR', max_length: -1 }, 'NVARCHAR(MAX)'], [{ data_type: 'char', max_length: 1 }, 'CHAR(1)'], [{ data_type: 'nchar', max_length: 10 }, 'NCHAR(10)'],
      [{ data_type: 'decimal', precision: 18, scale: 2 }, 'DECIMAL(18, 2)'], [{ data_type: 'numeric' }, 'NUMERIC(18, 0)'], [{ data_type: 'decimal', precision: 38, scale: 0 }, 'DECIMAL(38, 0)'],
      [{ data_type: 'binary', max_length: 16 }, 'BINARY(16)'], [{ data_type: 'binary' }, 'BINARY'], [{ data_type: 'varbinary', max_length: 50 }, 'VARBINARY(50)'], [{ data_type: 'varbinary', max_length: -1 }, 'VARBINARY(MAX)'], [{ data_type: 'varbinary' }, 'VARBINARY'],
      [{ data_type: 'timestamp', max_length: 8 }, 'BINARY(8)'], [{ data_type: 'rowversion' }, 'BINARY(8)'], [{ data_type: 'ROWVERSION' }, 'BINARY(8)'], [{ data_type: 'VARCHAR(30)', max_length: 30 }, 'VARCHAR(30)'], [{ data_type: 'datetime2' }, 'DATETIME2'], [{ data_type: 'bit' }, 'BIT'],
    ];
    for (const [col, want] of typeCases) if (T(col) !== want) bad('ods-type-text', `③ typeText(${JSON.stringify(col)}) 应是 ${want}，实得 ${T(col)}`);
    if (T(null) !== '' || T({}) !== '' || T({ data_type: 5 }) !== '') bad('ods-type-text', '③ typeText 对非对象 / 缺 data_type / 非字符串 data_type 返回空串，不抛错');
    const rowsOf = (cols, notes) => odsMod.columnRows({ ods_config: { source_columns_snapshot: cols, column_notes: notes || {} } });
    const r1 = rowsOf([{ column_name: 'ts', data_type: 'timestamp', is_nullable: 'NO', is_primary_key: false }, { column_name: 'v', data_type: 'varchar', max_length: 5, is_nullable: 'YES', is_primary_key: 1, column_comment: '源' }, 'x', null]);
    if (r1.length !== 2 || r1[0].type !== 'BINARY(8)' || r1[0].sourceType !== 'timestamp' || r1[0].nullable !== false || r1[1].type !== 'VARCHAR(5)' || r1[1].sourceType !== null || r1[1].pk !== true || r1[1].nullable !== true) bad('ods-column-rows', `③ columnRows：timestamp 显示 BINARY(8) 并保留源类型，varchar 加长度不算换名字（sourceType 为 null），不是对象的元素不出行；实得 ${JSON.stringify(r1)}`);
    const r2 = rowsOf([{ column_name: 'a', data_type: 'int', column_comment: '源 a' }, { column_name: 'b', data_type: 'int', column_comment: '' }, { column_name: 'c', data_type: 'int' }, { column_name: 'd', data_type: 'int', column_comment: ' 带空白\n注释 ' }], { a: '  说明 a  ', b: '   ', c: '说明 c', d: 7 });
    if (r2[0].note !== '  说明 a  ' || r2[0].effective !== '说明 a' || r2[1].note !== '' || r2[1].effective !== '' || r2[2].note !== '说明 c' || r2[2].effective !== '说明 c' || r2[3].note !== '' || r2[3].effective !== '带空白 注释') bad('ods-column-rows', `③ columnRows：说明去空白后非空才算（原文保留）；生效注释 = 说明（去空白）优先，否则源库注释（控制字符换成空格并去首尾空白）；非字符串的说明不算；实得 ${JSON.stringify(r2.map((r) => [r.note, r.effective]))}`);
    const model3 = { ods_config: { source_columns_snapshot: [{ column_name: 'a', data_type: 'int', is_primary_key: true, column_comment: '有' }, { column_name: 'b', data_type: 'int', is_primary_key: 1 }, { column_name: 'c', data_type: 'int', column_comment: '  ' }, { column_name: 'd', data_type: 'int', column_comment: 'x' }], column_notes: { d: '说明 d', c: '说明 c' } } };
    const s3 = odsMod.summaryOf(model3);
    if (s3.total !== 4 || s3.pk.join(',') !== 'a,b' || s3.noSourceComment !== 2 || s3.noted !== 2) bad('ods-summary', `③ summaryOf 应是 总数 4、主键 a,b、源库没有注释 2（b 缺、c 只有空白）、已补充说明 2，实得 ${JSON.stringify(s3)}`);
    const rows3 = odsMod.columnRows(model3);
    const names = (f, q) => odsMod.filterRows(rows3, f, q).map((r) => r.name).join(',');
    if (names('all', '') !== 'a,b,c,d' || names('nocomment', '') !== 'b,c' || names('noted', '') !== 'c,d' || names('all', ' 说明 ') !== 'c,d' || names('all', 'A') !== 'a' || names('all', '有') !== 'a' || names('nocomment', 'c') !== 'c' || names('noted', 'zzz') !== '' || names('不认识', '') !== 'a,b,c,d') bad('ods-filter', `③ filterRows：三种筛选与搜索（列名 / 源库注释 / 说明、不分大小写、去首尾空白、不认识的筛选当全部）不对；实得 all=${names('all', '')} nocomment=${names('nocomment', '')} noted=${names('noted', '')} 搜「说明」=${names('all', ' 说明 ')} 搜 A=${names('all', 'A')}`);
    const snapCases = [[{ ods_config: null }, null], [{ ods_config: '{}' }, null], [{ ods_config: '{"source_columns_snapshot":[]}' }, null], [{ ods_config: '{bad' }, null], [{}, null], [{ ods_config: { source_columns_snapshot: [{ column_name: 'a' }] } }, 1], [{ ods_config: JSON.stringify({ source_columns_snapshot: [{ column_name: 'a' }, { column_name: 'b' }] }) }, 2], [{ ods_config: JSON.stringify(JSON.stringify({ source_columns_snapshot: [{ column_name: 'a' }] })) }, null], [{ ods_config: '[1]' }, null], [{ ods_config: '"x"' }, null], [{ ods_config: [{ column_name: 'a' }] }, null], [null, null]];
    // 例子里 JSON.stringify 了两次的字符串（双重编码）不认：只解析一次，结果还是字符串，按没有配置——与生成器 generateODSDDLForModel 和服务端同一口径；ods_config 是数组 / 字符串 / null 也都按没有配置
    for (const [m, want] of snapCases) {
      const got = odsMod.snapshotOf(m).columns;
      if ((got === null ? null : got.length) !== want) bad('ods-snapshot-of', `③ snapshotOf(${JSON.stringify(m).slice(0, 80)}) 的字段数应是 ${want}，实得 ${got === null ? null : got.length}`);
    }
    if (Object.keys(odsMod.snapshotOf({ ods_config: { column_notes: { a: 'b' } } }).notes).join() !== 'a' || Object.keys(odsMod.snapshotOf({ ods_config: { column_notes: [1] } }).notes).length !== 0) bad('ods-snapshot-of', '③ snapshotOf 的 notes：column_notes 是对象才取，数组 / 缺失给空对象');
    {
      // 双重编码：快照与说明都当没有（notes 也是空对象）；行与摘要为空；生成器给的是不带字段的模板（第 ① ′ 段另有对拍）
      const dbl = { ods_config: JSON.stringify(JSON.stringify({ source_columns_snapshot: [{ column_name: 'a', data_type: 'int', is_nullable: 'NO' }], column_notes: { a: '说明' } })) };
      const so = odsMod.snapshotOf(dbl);
      if (so.columns !== null || Object.keys(so.notes).length !== 0 || so.unreadable !== 0 || odsMod.columnRows(dbl).length !== 0 || odsMod.summaryOf(dbl).total !== 0 || odsMod.pkNotBuilt(dbl).length !== 0) bad('ods-snapshot-of', '③ 双重编码的 ods_config：没有快照、没有说明、没有行（只解析一次）');
    }
  }
  // ③ ODS（#121 C4d 修订 R1）：残缺快照不抛错；读不出来的元素的个数与提醒；类型文字对非整数长度 / 精度按没有；「主键不建」的固定例子（与生成器的逐输出对拍在 ①′）
  {
    const odsMod = require('../public/assets/js/model-page-ods.js');
    const BAD_STR = { toString: null };   // 合法 JSON 写得出来的对象；String() / 拼接它会抛 TypeError
    const T = (col) => odsMod.typeText(col);
    let threw = null;
    let t1, t2, t3, t4, t5;
    try {
      t1 = T({ data_type: 'varchar', max_length: BAD_STR });
      t2 = T({ data_type: 'nvarchar', max_length: '50' });
      t3 = T({ data_type: 'decimal', precision: BAD_STR, scale: BAD_STR });
      t4 = T({ data_type: 'numeric', precision: 10, scale: 2.5 });
      t5 = T({ data_type: 'char', max_length: null });
    } catch (e) { threw = e; }
    if (threw) bad('ods-bad-snapshot', '③ typeText 遇到 max_length / precision / scale 是对象时抛错：' + threw.message);
    else if (t1 !== 'VARCHAR' || t2 !== 'NVARCHAR' || t3 !== 'DECIMAL(18, 0)' || t4 !== 'NUMERIC(10, 0)' || t5 !== 'CHAR') bad('ods-bad-snapshot', `③ typeText 的长度 / 精度 / 小数位不是整数时按没有（字符类型不带括号，精度 18、小数位 0），实得 ${[t1, t2, t3, t4, t5].join(' | ')}`);
    const cfgOf2 = (cols, notes) => ({ ods_config: { source_columns_snapshot: cols, column_notes: notes || {} } });
    const good = { column_name: 'ok', data_type: 'varchar', max_length: 5, is_nullable: 'YES', is_primary_key: true, column_comment: '注' };
    const weird = [
      { column_name: BAD_STR, data_type: 'int' },                         // 列名是对象
      { column_name: 'v', data_type: 'varchar', max_length: BAD_STR },     // 长度是对象：读得出来，类型写 VARCHAR
      { column_name: 'c', data_type: 'int', column_comment: BAD_STR },     // 注释是对象：当没有注释
      { column_name: '   ', data_type: 'int' },                            // 列名只有空白
      { column_name: 'd', data_type: BAD_STR },                            // data_type 是对象
      7, null, 'x', [],
    ];
    let info = null, rows = null, sumR = null;
    try { const m = cfgOf2([good, ...weird]); info = odsMod.snapshotInfo(m); rows = odsMod.columnRows(m); sumR = odsMod.summaryOf(m); odsMod.pkNotBuilt(m); } catch (e) { threw = e; }
    if (threw && info === null) bad('ods-bad-snapshot', '③ 快照里有列名 / data_type 是对象、元素不是对象的残缺内容时，snapshotInfo / columnRows / summaryOf / pkNotBuilt 抛错：' + threw.message);
    else {
      const names = rows.map((r) => r.name).join(',');
      if (names !== 'ok,v,c' || rows[1].type !== 'VARCHAR' || rows[2].sourceComment !== '' || info.unreadable !== 7 || info.snap.columns.length !== 10 || sumR.total !== 3) bad('ods-bad-snapshot', `③ 残缺快照（10 个元素）：只出读得出来的列（ok、v、c），读不出来的 7 个（列名是对象 / 列名只有空白 / data_type 是对象各 1 个，数字、null、字符串、数组各 1 个）；实得出行 ${names}、读不出来 ${info.unreadable}、总数 ${sumR.total}`);
    }
    // 元素都读不出来：有快照（columns 非空）、没有行；提醒句固定；headText 为 null
    const allBad = odsMod.snapshotInfo(cfgOf2([7, null, { column_name: '', data_type: 'int' }]));
    if (!allBad.snap.columns || allBad.rows.length !== 0 || allBad.unreadable !== 3 || allBad.warn !== '字段快照里有 3 个元素读不出来，建表脚本可能生成失败；请到开发视角重新获取源表结构' || odsMod.headText(allBad) !== null) bad('ods-bad-snapshot', `③ 元素都读不出来：有快照、没有行、提醒句固定、headText 为 null；实得 ${JSON.stringify({ rows: allBad.rows.length, unreadable: allBad.unreadable, warn: allBad.warn, head: odsMod.headText(allBad) })}`);
    const okInfo = odsMod.snapshotInfo(cfgOf2([good]));
    if (okInfo.warn !== null || okInfo.unreadable !== 0 || odsMod.headText(okInfo) !== '共 1 个字段 · 主键 ok') bad('ods-bad-snapshot', `③ 快照读得出来时没有提醒，headText 是「共 N 个字段 · 主键 …」；实得 ${odsMod.headText(okInfo)}`);
    // 三处说法一致：来源链 / 字段对照摘要 / 开发视角状态行用的都是 snapshotInfo 的同一个结果（pkText、warn）；这里钉住它给出的句子
    const blk = odsMod.snapshotInfo(cfgOf2([{ column_name: 'id', data_type: 'int', is_nullable: 'NO', is_primary_key: true }, { column_name: 'body', data_type: 'text', is_nullable: 'YES', is_primary_key: true }]));
    if (blk.pkText !== '主键 id, body（body 是大对象或 MAX 类型，建表脚本不建主键）' || odsMod.headText(blk) !== '共 2 个字段 · 主键 id, body（body 是大对象或 MAX 类型，建表脚本不建主键）') bad('ods-pk-notbuilt', `③ 主键不建时「主键」那一段后面加一句说明；实得 ${blk.pkText}`);
    const none = odsMod.snapshotInfo(cfgOf2([{ column_name: 'a', data_type: 'int', is_nullable: 'NO' }]));
    if (none.pkText !== '没有主键') bad('ods-pk-notbuilt', `③ 没有主键列时写「没有主键」；实得 ${none.pkText}`);
    // pkNotBuilt 的固定例子（逐输出对拍在 ①′）
    const nbCases = [
      [[{ column_name: 'a', data_type: 'int', is_primary_key: true }], []],
      [[{ column_name: 'a', data_type: 'TEXT', is_primary_key: true }], ['a']],
      [[{ column_name: 'a', data_type: 'ntext', is_primary_key: 1 }], ['a']],
      [[{ column_name: 'a', data_type: 'varchar', max_length: -1, is_primary_key: true }], ['a']],
      [[{ column_name: 'a', data_type: 'char', max_length: -1, is_primary_key: true }], []],
      [[{ column_name: 'a', data_type: 'varbinary', max_length: -1, is_primary_key: true }], ['a']],
      [[{ column_name: 'a', data_type: 'varbinary', max_length: 16, is_primary_key: true }], []],
      [[{ column_name: 'a', data_type: 'NVARCHAR(MAX)', is_primary_key: true }], ['a']],
      [[{ column_name: 'a', data_type: 'text', is_primary_key: false }], []],
      [[{ column_name: 'a', data_type: 'text', is_primary_key: '1' }], []],
      [[{ column_name: 'a', data_type: 'xml', is_primary_key: true }, { column_name: 'b', data_type: 'image', is_primary_key: 1 }, { column_name: 'c', data_type: 'int', is_primary_key: true }], ['a', 'b']],
      [[{ column_name: BAD_STR, data_type: 'text', is_primary_key: true }, { data_type: 'text', is_primary_key: true }], ['第 1 个字段', '第 2 个字段']],
    ];
    for (const [cols, want] of nbCases) {
      const got = odsMod.pkNotBuilt(cfgOf2(cols));
      if (JSON.stringify(got) !== JSON.stringify(want)) bad('ods-pk-notbuilt', `③ pkNotBuilt(${JSON.stringify(cols).slice(0, 100)}) 应是 ${JSON.stringify(want)}，实得 ${JSON.stringify(got)}`);
    }
  }
  const toks = sql.lexSql("SELECT 'a''b' AS x, 12 /* c */ -- d\ny */ z");
  const flat = toks[0].map((t) => (t.t || '_') + ':' + t.s).join('|');
  if (!flat.includes('k:SELECT') || !flat.includes("s:'a''b'") || !flat.includes('n:12') || !flat.includes('c:/* c */') || !flat.includes('c:-- d')) bad('tok-basic', '③ 分词：关键字 / 带转义的字符串 / 数字 / 块注释 / 行注释识别不对：' + flat);

  // ②′ 金样目录：恰好是应有的 12 份（缺文件在逐份比较时已判红；这里再查多出来的、与应有名单对不上的）
  const goldenWant = new Set();
  for (const label of GOLDEN_MODELS) for (const d of ['masked', 'real']) for (const sub of ['full', 'incr']) goldenWant.add(`${label.replace(':', '-')}.${d}.${sub}.tsv`);
  if (!opts.writeGolden) {
    for (const f of goldenWant) if (!goldenSeen.has(f) && !goldenAborted.has(f)) bad('golden-missing', `②′ 金样 ${f} 对应的分类没有跑到（模型 / 口径 / 子页缺了）`);
    let present = [];
    try { present = fs.readdirSync(GOLDEN_DIR); } catch (e) { bad('golden-missing', `②′ 读不到金样目录 ${GOLDEN_DIR}（${String(e && e.code)}）`); }
    for (const f of present) if (!goldenWant.has(f)) bad('golden-extra', `②′ 金样目录里有多余的文件 ${f}（应有的 12 份见 GOLDEN_MODELS × 两种字典表名口径 × 全量 / 增量）`);
  } else if (goldenOut.size !== goldenWant.size) bad('golden-missing', `②′ 收集到的金样 ${goldenOut.size} 份，应为 ${goldenWant.size} 份`);
  return { probs, report, eqCount, expectedFailCount, total: lists.length, loadError: null, golden: goldenOut };
}

/** --write-golden：先跑完全部独立检查（① ② ③），任何一项不过就拒绝写；全过才把 12 份金样写进 GOLDEN_DIR，打印每个文件的行数与着色行数。只有这个模式会写文件。 */
function writeGolden(src) {
  let r;
  try { r = checkAll(src, { writeGolden: true }); } catch (e) { console.log('[write-golden] 拒绝写金样：守卫执行失败：' + String(e && e.message)); return 1; }
  if (r.loadError) { console.log('[write-golden] 拒绝写金样：被测模块加载失败：' + r.loadError); return 1; }
  if (r.probs.length) {
    r.probs.slice(0, 20).forEach((p) => console.log(`[FAIL] [${p.id}] ${p.msg}`));
    console.log(`[write-golden] 拒绝写金样：独立检查（① ② ③）有 ${r.probs.length} 项不过，先修好再生成`);
    return 1;
  }
  // 写之前先与磁盘上已有的金样逐文件比较（预筛 L2：独立检查不是对每一行都双向的，回归代码上重写金样会把错固化）。
  // 有任何差异（含新增 / 缺少文件）时打印每个文件的差异行数与前 5 处，必须显式加 --accept-golden-diff 才写；改动金样的提交说明里要列出这些差异
  const accept = process.argv.includes('--accept-golden-diff');
  const firstTime = !fs.existsSync(GOLDEN_DIR);   // 金样目录不存在 = 首次生成：没有「已有金样」可比，不要求 accept；目录在、文件缺或有差异仍要 accept
  if (firstTime) console.log(`[write-golden] 首次生成：金样目录 ${GOLDEN_DIR} 不存在，不要求 --accept-golden-diff`);
  let diffFiles = 0;
  for (const [name, text] of [...r.golden].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    let old = null;
    try { old = readLf(path.join(GOLDEN_DIR, name)); } catch (e) { old = null; }
    if (old === text) continue;
    diffFiles++;
    if (old === null) { console.log(`[write-golden] ${name}：磁盘上没有这份金样（新增）`); continue; }
    const a = old.split('\n'), b = text.split('\n'), shown = [];
    let n = 0;
    for (let i = 0; i < Math.max(a.length, b.length); i++) if (a[i] !== b[i]) { n++; if (shown.length < 5) shown.push(`第 ${i + 1} 行：旧「${a[i] === undefined ? '（无）' : a[i]}」→ 新「${b[i] === undefined ? '（无）' : b[i]}」`); }
    console.log(`[write-golden] ${name}：与磁盘上的金样有 ${n} 行不同`);
    shown.forEach((s) => console.log('    ' + s));
  }
  let extra = [];
  try { extra = fs.readdirSync(GOLDEN_DIR).filter((f) => !r.golden.has(f)); } catch (e) { extra = []; }
  extra.forEach((f) => console.log(`[write-golden] ${f}：磁盘上有、这次不会生成（多余文件，需手工删除）`));
  if ((diffFiles || extra.length) && !accept && !firstTime) {
    console.log(`[write-golden] 拒绝写金样：与磁盘上的金样有差异（${diffFiles} 份不同、${extra.length} 份多余）。确认差异都是有意的改动后，加 --accept-golden-diff 重跑，并在提交说明里列出差异`);
    return 1;
  }
  if (!diffFiles && !extra.length) { console.log(`[write-golden] 与磁盘上的 ${r.golden.size} 份金样逐字相同，不需要写`); return 0; }
  fs.mkdirSync(GOLDEN_DIR, { recursive: true });
  for (const [name, text] of [...r.golden].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    fs.writeFileSync(path.join(GOLDEN_DIR, name), text, 'utf8');
    const rows = text.split('\n').filter((x) => x !== '');
    const colored = rows.filter((x) => x.split('\t')[1] !== '').length;
    console.log(`[write-golden] ${name}：${rows.length} 行，着色 ${colored} 行`);
  }
  console.log(`[write-golden] 写入 ${r.golden.size} 份金样到 ${GOLDEN_DIR}（独立检查 ① ② ③ 全部通过之后才写）`);
  return 0;
}

function main() {
  // 不认识的参数一律拒绝（旧的 --self-test 已经退役，不能被悄悄当成普通运行而显得「自检通过」）
  const unknownArgs = process.argv.slice(2).filter((a) => a !== '--write-golden' && a !== '--accept-golden-diff');
  if (unknownArgs.length) { console.log('[FAIL] 不认识的参数：' + unknownArgs.join(' ') + '（只认 --write-golden [--accept-golden-diff]；--self-test 已退役，判别力的自证在浏览器套件里）'); return 2; }
  if (process.argv.includes('--accept-golden-diff') && !process.argv.includes('--write-golden')) { console.log('[FAIL] 用法错误：--accept-golden-diff 只能与 --write-golden 一起用'); return 2; }
  const src = readLf(SQL_FILE);
  if (process.argv.includes('--write-golden')) return writeGolden(src);
  let r;
  try { r = checkAll(src); } catch (e) { console.log('[FAIL] 守卫执行失败：' + String(e && e.message)); return 1; }
  if (r.loadError) { console.log('[FAIL] 被测模块加载失败：' + r.loadError); return 1; }
  for (const line of r.report) console.log('  覆盖 ' + line);
  r.probs.forEach((p) => console.log(`[FAIL] [${p.id}] ${p.msg}`));
  console.log(`[model-page-sql] ${r.probs.length ? '失败：有 ' + r.probs.length + ' 项问题；' : ''}现场生成与服务端逐字相同：${r.eqCount} / ${r.total} 个模型（两侧都成功且同键同文才计入）；预期失败 ${r.expectedFailCount} 个；问题 ${r.probs.length}`);
  return r.probs.length ? 1 : 0;
}
process.exit(process.argv[2] === '--server-gen-child' ? serverGenChild(process.argv[3], process.argv[4]) : main());

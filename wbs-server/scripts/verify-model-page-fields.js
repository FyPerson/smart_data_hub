#!/usr/bin/env node
/**
 * #121 C3b-3：模型页「字段口径」页签的纯逻辑守卫（纯 node：不起服务、不连库、不开浏览器）。
 *
 * 被测：public/assets/js/model-page-fields.js（UMD；它依赖 model-page-sql.js 的 categoryMap / outputSpan / locateField 等，两个模块都在 vm 里加载并带超时地调用）。
 * 为什么新建一个守卫、不并进 verify-model-page-sql.js：那个守卫围绕 classifyLines 的金样快照硬门组织，字段口径页是另一个被测文件、另一套检查标识；
 *   分开之后各自的金样互不牵连。本守卫有自己的金样（scripts/fixtures/model-page-fields/，见 ②′），不碰 B2 的分类金样（B2 守卫的 golden-classify 照常守着）。
 * 不登记隔离注册表：它不用 test-env、没有 Tier-1 命中（verify-test-isolation-static 的扫描面里它落「其余」类），与 verify-model-page-sql.js 同理；登记进 run-verify-family.js 的 FAMILY。
 *
 * 骨架照 verify-model-page-sql.js（带状态的调用结果、vm 超时）：
 *   · 被测模块与每一次被测函数调用都在 vm 里跑（模块加载 5 秒、每次调用 3 秒）：返回 { status: 'ok' | 'timeout' | 'threw' }，三种状态分别记账——超时 / 抛错都判红（call-timeout / call-threw，带函数名、模型标签），模块加载失败判红 module-load，
 *     导出读取（REQUIRED_SQL / REQUIRED_GEN / 导出函数清单）超时 / 抛错判红 export-read（不当成空清单放过）；第一次超时之后不再继续调用（避免整轮卡在每个模型上各等 3 秒）；
 *     正常返回的值再按形状检查：lineageRows 的返回值必须是数组、每项是带必需字段的对象（rows-shape，固定例子里同样检查，不折成空数组）；任一被测调用返回 undefined 判红 call-shape，categoryMap / 定位结果的形状不对也判红 call-shape；不静默、不跳过。
 *   · 期望侧的生成器调用（派生表达式的 generateExpressionSQL）在 vm 里带时限；服务端生成（generateOutputs）放进子进程批量跑（本文件的 --server-gen-child 模式，整批限时 180 秒），超时判红 server-gen-timeout 并点名卡住的第一个模型，子进程异常退出判红 server-gen-child。
 *   · 输入隔离：每个夹具保留原始配置，期望一律从原始配置算；每次调用被测函数（含服务端生成与分类）都传独立的深拷贝（调用参数经 JSON 序列化进 vm），被测函数原地改参数不会污染期望，也不会带到下一轮。
 *
 *   ① 对全部 DWD / DIM 夹具（scripts/fixtures/model-script-gen 下 real-* 与 syn-*，加 model-workbench-baseline/models.json 里全部标准配置模型，共 145 个；再加 15 个造出来的变体：
 *      14 个是 real-* 夹具与基线模型里字典表名换成真实名 ods_base_data_item_df 的版本，1 个是 DIM 50 的映射带 sourceTable 的版本，共 160 个）逐个检查 lineageRows：
 *      · rows-names：行数与行名恰等于守卫自己从配置数出来的「映射目标名 + 派生名」（不多不少，顺序也一致：先映射后派生；同名的映射行与派生行各占一行）；
 *      · rows-cat：每一行 cat 等于守卫独立算出的、这一行自己形态的类别；不同名的行还要等于 categoryMap 的类别（唯一来源）；同名行（映射与派生同名）各按各的类别，不再要求等于 categoryMap（它按名字合并）；rows-dup：dup 标记等于「这个名字既有映射行又有派生行」；
 *      · rows-fields：每行的中文说明、类型、口径文字（how）等于守卫独立拼出的期望（字典翻译：等式恰有一侧是字典别名才取另一侧，否则写原始条件；关联取值的「经 <原始条件>」不裁剪；DIM 的来源别名；派生表达式复用生成器，期望侧用生成器的同一个函数）；
 *      · 双向定位（服务端按这份配置生成「全量」与「增量」语句，被测的分类与定位在 vm 里算）：
 *        locate-coverage：全量里每个字段行名都定位得到（找不到的只有登记在 KNOWN_UNCOVERED 里并写明原因才不判红；登记了却没用上的判红 known-uncovered-stale）；
 *        locate-in-span：每个定位到的行都落在「写进目标表的那段 SELECT」里——守卫自己写一份独立的判断（按语句切分 + 括号深度：INSERT INTO <目标表> 之后的最外层 SELECT、SELECT … INTO #ods_snapshot、MERGE … USING ( SELECT 里的那一段），不调用被测的 outputSpan；也要落在被测 outputSpan 返回的范围里；
 *        locate-fallback：全部夹具的每份全量 / 增量都识别得出最终输出投影，没有一个走「退回最后一个 f:<名> 行」；
 *        locate-via / locate-ref：定位的 via 只许是 span / fallback / none；via 为 span 的定位行，classifyLines 在这一行给的来源标记恰是 f:<这个字段名>；
 *        ref-has-row：反方向，语句里每个 f:<名> 的行，字段口径里都有这个名字的行。
 *   ② 小例子（固定配置）：dict 的关联条件各种写法（两种次序、解析不出、两侧都不是 / 都是字典别名、复合条件、带方括号、没有条件）；关联取值带条件（含首尾空白与换行，原样写出）与不带条件；DIM 的来源别名；派生表达式各形态（复用生成器；没有分支；没有 exprType 取 source；DWD 的 sqlExpression）；
 *      非法条目被跳过；同名映射与派生各占一行各用自己的类别并带 dup 标记；原型链同名的字段（constructor / toString / __proto__）；字典表名脱敏 / 真实两种口径；countByCat；filterRows；
 *      outputSpan / locateField 的固定语句例子（中间投影与最终投影同名、MERGE USING、INTO #ods_snapshot、退回、多行派生表达式、审计表 INSERT 不算、带引号别名不识别（C3b-5 收窄）、EXISTS 子查询、不支持的子页）。
 *   ③ 源码形态：字段口径文件里不出现字典表名常量（不许写第二份分类逻辑）；它用到的 ModelPage.sql 函数名都在 REQUIRED_SQL 里，REQUIRED_SQL 里每个名字都是 model-page-sql.js 的导出函数；用到的生成器函数名都在 REQUIRED_GEN 里，且都是生成器的导出函数。
 *
 *   ②′ 金样快照（集合级硬门）：scripts/fixtures/model-page-fields/ 下是 baseline:52（DWD）、baseline:50（DIM）、baseline:55（DIM）三个真实形态模型（脱敏字典表名与真实字典表名两种口径）共 6 份：
 *      「# rows」段是页面函数 lineageRows 的实际输出（每个字段行一条：序号 / 名字 / 类别 / dup / 类型 / 说明 / 口径文字，类型、说明、口径文字用 JSON 字符串写，换行不会拆行），
 *      「# locate-full」「# locate-incr」段是每个字段在全量 / 增量语句里的定位结果（字段名 / 行号 / via；行号 1 起，没定位到写 0）。普通运行逐行全等比较：逐行差异判红 golden-fields 并打印前 10 处，
 *      金样读不到 / 对应的模型没有跑到判红 golden-missing，目录里多出应有名单之外的文件判红 golden-extra（三个标识互相独立，被测函数超时 / 抛错 / 形状不对记在 call-* / rows-shape 里，不混进金样标识）。
 *      金样只能由 --write-golden 生成：该模式先跑完全部独立检查（① ② ③），任何一项不过就拒绝写；再与磁盘上已有的金样逐文件比较，有差异时打印差异并拒绝写，除非显式加 --accept-golden-diff（改动金样的提交说明里要列出差异）。普通运行从不写文件。
 *
 * 用法：node scripts/verify-model-page-fields.js [--write-golden [--accept-golden-diff]]（--accept-golden-diff 不带 --write-golden 是用法错误，退出码 2；金样目录不存在时是首次生成，不要求 accept）
 * 本守卫不含自写的变异判定（判别力的自证由浏览器套件 scripts/test-model-page-playwright.js 的 --self-test 承担）：它只剩独立期望逐行比对 ① + 固定例子 ② + 金样快照逐行全等 ②′ + 源码形态 ③。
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
const FIELDS_FILE = path.join(ROOT, 'public', 'assets', 'js', 'model-page-fields.js');
const GEN_FILE = path.join(ROOT, 'public', 'assets', 'js', 'model-script-gen.js');
const APP_FILE = path.join(ROOT, 'public', 'assets', 'js', 'app.js');
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'model-script-gen');
const BASELINE = path.join(__dirname, 'fixtures', 'model-workbench-baseline', 'models.json');
const AT = new Date('2026-11-19T08:09:10Z');
const REAL_DICT = 'ods_base_data_item_df';
const MASKED_DICT = 'ods_w0006_w0004_w0047_df';
const LOAD_MS = 5000, CALL_MS = 3000, SERVER_BATCH_MS = 180000;
const GOLDEN_DIR = path.join(__dirname, 'fixtures', 'model-page-fields');
const GOLDEN_MODELS = Object.freeze(['baseline:52', 'baseline:50', 'baseline:55']);   // DWD 52、DIM 50、DIM 55 三个真实形态（与 verify-model-page-sql.js 同一组）
const LOCATE_VIAS = Object.freeze(['span', 'fallback', 'none']);   // locateField 的 via 取值（model-page-sql.js 的 locateField 注释：span / fallback / none；带引号别名的 quoted 已随 C3b-5 页面收窄删掉）
const REAL_SUFFIX = '（字典表名换成真实名）';   // allModels 里字典表名换成真实名的变体标签后缀
// 已知未覆盖：Map { 模型标签 → Map { 字段名 → 原因 } }（全量语句里定位不到）。没登记的未覆盖一律判红；登记的原因必须非空，登记了却没用上的（字段已覆盖 / 模型不存在）判红
const KNOWN_UNCOVERED = new Map();
const CATS = new Set(['field', 'dict', 'jf', 'der']);

const readLf = (f) => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n');
const clone = (v) => JSON.parse(JSON.stringify(v));
const cfgOf = (model) => (typeof model.dim_config === 'string' ? JSON.parse(model.dim_config) : clone(model.dim_config));
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---------------------------------------------------------------- 浏览器侧生成器（与 verify-model-page-sql.js 同一种做法：vm + Date 替身）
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

// ---------------------------------------------------------------- 加载与调用（vm 带超时）
const compiled = new Map();   // 源码 / 调用表达式 → 已编译的 vm.Script（每个模块实例新建上下文，编译只做一次）
const script = (src, filename) => { if (!compiled.has(src)) compiled.set(src, new vm.Script(src, { filename })); return compiled.get(src); };
/** 被测模块：被测源码（model-page-fields.js 与 model-page-sql.js）→ 两个 vm 上下文。UMD 在没有 window 的上下文里只走 module.exports；fields 里的 require('./model-page-sql.js') 指向同一份 sql 导出。加载超时 / 抛错直接抛出。 */
function loadModules(fieldsSrc, sqlSrc, genApi) {
  const sqlCtx = vm.createContext({ module: { exports: {} }, result: null, __args: null });
  script(sqlSrc, 'model-page-sql.limited.js').runInContext(sqlCtx, { timeout: LOAD_MS });
  const sqlExports = sqlCtx.module.exports;
  const fieldsCtx = vm.createContext({ module: { exports: {} }, result: null, __args: null, __gen: genApi, require: (p) => { if (p === './model-page-sql.js') return sqlExports; throw new Error('不认识的 require：' + p); } });
  script(fieldsSrc, 'model-page-fields.limited.js').runInContext(fieldsCtx, { timeout: LOAD_MS });
  return { sqlCtx, fieldsCtx };
}
/**
 * 在上下文里算一个表达式（参数 a 是 args 的深拷贝：经 JSON 序列化进去，被测函数原地改它不会影响调用方，也带不到下一次调用），带超时。返回：
 *   { status: 'ok', value }      正常返回（value 可以是 undefined：是不是合法的返回值由调用方按形状检查判，不在这里当成「跳过」）；
 *   { status: 'timeout', error } 超时（node 的错误码 ERR_SCRIPT_EXECUTION_TIMEOUT）；
 *   { status: 'threw', error }   被测函数抛错（别的错误）：不是超时，不混成超时。
 */
function callIn(ctx, expr, args, ms) {
  ctx.__args = JSON.stringify(args);
  ctx.result = null;
  try {
    script('result = JSON.stringify({ v: (function (a) { return (' + expr + '); })(JSON.parse(__args)) });', 'call.js').runInContext(ctx, { timeout: ms });
    return { status: 'ok', value: JSON.parse(ctx.result).v };
  } catch (e) {
    if (e && e.code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') return { status: 'timeout', error: String(e.message) };
    return { status: 'threw', error: String(e && e.message) };
  }
}
/**
 * 期望侧的服务端生成（routes/model-center/script-generator.js 的 generateOutputs）：一批请求 [{ id, model }] 交给子进程（本文件的 --server-gen-child 模式）逐个生成，
 * 每生成一个就往输出文件追加一行 JSON，整批限时 SERVER_BATCH_MS；超时后输出文件里已有的行仍可读，没有结果的第一个请求就是卡住的那个。
 * 返回 { results: Map(id → { id, ok, outs | error }), timedOut, error, hung, dir }：error 是子进程没有正常退出的原因（超时除外）；dir 只在失败时返回（现场保留供取证），成功则清理。
 */
function serverGenBatch(reqs) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mpfields-gen-'));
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
function baselineModels() {
  const rows = JSON.parse(fs.readFileSync(BASELINE, 'utf8')).rows;
  return rows.filter((r) => ['DWD', 'DIM'].includes(String(r.layer).toUpperCase()) && r.config_mode === 'standard' && !r.companion_of)
    .map((r) => ({ label: 'baseline:' + r.id, real: true, model: r }));
}
/** 全部模型：{ label, real, model（原始，只用来给服务端生成 / 取表名，每次用都深拷贝）, cfg（原始配置，只算期望、只经深拷贝交给被测函数）, layer }。 */
function allModels() {
  const base = [...fixtureModels(), ...baselineModels()];
  const out = base.map((m) => ({ ...m, cfg: cfgOf(m.model), layer: String(m.model.layer).toUpperCase() }));
  // 造的变体：① 全部 real-* 与基线模型的字典表名换成真实名；② DIM 50 的映射带 sourceTable（第 1 个指向关联表、第 2 个指向另一个关联表、第 3 个指向主表别名）
  for (const m of base.filter((x) => x.real)) {
    const cfg = cfgOf(m.model);
    for (const t of cfg.sourceTables || []) if (t.name === MASKED_DICT) t.name = REAL_DICT;
    out.push({ label: m.label + REAL_SUFFIX, real: true, model: { ...m.model, dim_config: cfg }, cfg: clone(cfg), layer: String(m.model.layer).toUpperCase() });
  }
  const dim50 = base.find((x) => x.label === 'baseline:50');
  const cfg50 = cfgOf(dim50.model);
  const ms = cfg50.scdConfig.fieldMappings;
  ms[0].sourceTable = 'w0046'; ms[1].sourceTable = 'm'; ms[2].sourceTable = cfg50.sourceTables.find((t) => t.isPrimary).alias;
  out.push({ label: 'baseline:50+来源别名', real: true, model: { ...dim50.model, dim_config: cfg50 }, cfg: clone(cfg50), layer: 'DIM' });
  return out;
}

// ---------------------------------------------------------------- 独立的期望计算（不调用被测函数；字典表名取真实名 REAL_DICT；派生表达式调用生成器的同一个函数——它不是被测模块）
/** 映射与派生的原始条目（与被测函数同口径：目标名是字符串；DWD 的映射 srcField 也得是字符串）。 */
function entriesOf(cfg, layer) {
  const fields = layer === 'DWD' ? (cfg.selectedFields || []) : ((cfg.scdConfig || {}).fieldMappings || []);
  const derived = layer === 'DWD' ? (cfg.derivedFields || []) : ((cfg.scdConfig || {}).derivedFields || []);
  return {
    fields: fields.filter((f) => isObj(f) && typeof f.targetField === 'string' && (layer !== 'DWD' || typeof f.srcField === 'string')),
    derived: derived.filter((d) => isObj(d) && typeof d.name === 'string'),
  };
}
/** 期望的字段行（独立写一份）：[{ name, cn, cat, how, type, dup }]，先映射后派生；每行的类别取自己的形态。 */
function expectedRows(cfg, layer, genExpr) {   // genExpr(exprType, exprConfig)：生成器的 generateExpressionSQL，由调用方包成带时限的 vm 调用（抛错 = 生成器对这条配置抛错）
  const tables = (cfg.sourceTables || []).filter(isObj);
  const pAlias = (tables.find((t) => t.isPrimary) || {}).alias || '';
  const table = (a) => tables.find((t) => t.alias === a);
  const kindOfAlias = (a) => { const t = table(a); return t && t.name === REAL_DICT ? 'dict' : 'jf'; };
  const mainHow = (field) => (pAlias ? pAlias + '.' : '') + field;
  const joinedHow = (kind, alias, field) => {
    const t = table(alias);
    const raw = t && t.joinCondition != null ? String(t.joinCondition) : '';
    if (kind === 'dict') {
      const m = /^\s*(\w+)\.(\w+)\s*=\s*(\w+)\.(\w+)\s*$/.exec(raw);
      let code;
      if (m && ((m[1] === alias) !== (m[3] === alias))) code = m[1] === alias ? m[3] + '.' + m[4] : m[1] + '.' + m[2];
      else code = '编码来源无法判定（' + (raw.trim() !== '' ? '条件：' + raw : '没有关联条件') + '）';
      return '字典翻译：' + code + ' → ' + alias + '.' + field;
    }
    return (t && t.name ? t.name : alias) + '.' + field + (raw.trim() !== '' ? '（经 ' + raw + '）' : '');
  };
  const exprOf = (d) => {
    const c = d.exprConfig;
    if (d.exprType && c) {
      if (d.exprType === 'CASE' && isObj(c) && Array.isArray(c.branches) && c.branches.length === 0 && !c.field) return '（没有分支）';
      try { return String(genExpr(d.exprType, c)); } catch (e) { /* 生成器对这条配置抛错：退回下面的兜底 */ }
    }
    if (layer === 'DWD' && d.sqlExpression != null && String(d.sqlExpression).trim() !== '') return String(d.sqlExpression);
    return d.source == null ? '' : String(d.source);
  };
  const { fields, derived } = entriesOf(cfg, layer);
  const rows = [];
  for (const f of fields) {
    let how, cat;
    if (layer === 'DWD') {
      const i = f.srcField.indexOf('.');
      if (i < 0) { cat = 'field'; how = mainHow(f.srcField); } else { cat = kindOfAlias(f.srcField.slice(0, i)); how = joinedHow(cat, f.srcField.slice(0, i), f.srcField.slice(i + 1)); }
    } else {
      const alias = f.sourceTable != null && String(f.sourceTable).trim() !== '' ? String(f.sourceTable) : pAlias;
      const src = f.srcField == null ? '' : String(f.srcField);
      if (alias === pAlias) { cat = 'field'; how = mainHow(src); } else { cat = kindOfAlias(alias); how = joinedHow(cat, alias, src); }
    }
    rows.push({ name: f.targetField, cn: f.comment == null ? '' : String(f.comment), cat, how, type: f.dataType == null ? '' : String(f.dataType), dup: false });
  }
  for (const d of derived) rows.push({ name: d.name, cn: d.comment == null ? '' : String(d.comment), cat: 'der', how: exprOf(d), type: d.type == null ? '' : String(d.type), dup: false });
  const mapped = new Set(fields.map((f) => f.targetField)), der = new Set(derived.map((d) => d.name));
  for (const r of rows) r.dup = mapped.has(r.name) && der.has(r.name);
  return rows;
}
/** 返回值形状：必须是数组，每项是带必需字段的对象；不合格返回原因，合格返回 null。 */
function shapeProblem(rows) {
  if (!Array.isArray(rows)) return rows === undefined ? '返回了 undefined' : '返回值不是数组（' + (rows === null ? 'null' : typeof rows) + '）';
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    if (!isObj(r)) return '第 ' + (i + 1) + ' 项不是对象';
    for (const k of ['name', 'cn', 'how', 'type']) if (typeof r[k] !== 'string') return '第 ' + (i + 1) + ' 项的 ' + k + ' 不是字符串';
    if (!CATS.has(r.cat)) return '第 ' + (i + 1) + ' 项的 cat 不是 field / dict / jf / der';
    if (typeof r.dup !== 'boolean') return '第 ' + (i + 1) + ' 项的 dup 不是布尔值';
  }
  return null;
}

// ---------------------------------------------------------------- 独立的「最终输出投影」判断（不调用被测的 outputSpan）
/** 注释换成空格、单引号字符串换成 ¤（换行保留，行号不变）。 */
function maskText(text) {
  let out = '';
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i], d = text[i + 1];
    if (c === '-' && d === '-') { while (i < n && text[i] !== '\n' && !(text[i] === '\r' && text[i + 1] === '\n')) { out += ' '; i++; } continue; }
    if (c === '/' && d === '*') { const e = text.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; out += text.slice(i, end).replace(/[^\r\n]/g, ' '); i = end; continue; }
    if (c === "'") {
      let j = i + 1;
      for (;;) { const e = text.indexOf("'", j); if (e < 0) { j = n; break; } if (text[e + 1] === "'") { j = e + 2; continue; } j = e + 1; break; }
      out += text.slice(i, j).replace(/[^\r\n]/g, '¤');
      i = j;
      continue;
    }
    out += c; i++;
  }
  return out;
}
/**
 * 第 idx 行（0 起）是不是落在「写进目标表 table 的那段 SELECT」的投影里：按语句切分（括号外的分号收尾；行首的 ;WITH 属于下一条语句），语句里按括号深度判——
 *   · INSERT INTO <schema.>table ( … ) 之后、最外层（深度 0）的行；
 *   · SELECT … INTO #ods_snapshot 之前、最外层的行；
 *   · MERGE INTO <schema.>table … 之后、深度 1（USING ( 里面）的行。
 * 前面带的 CTE 里的行（在 INSERT / MERGE 之前，或深度大于 0）都不算。返回 'insert' / 'snapshot' / 'merge' / null。
 */
function oracleFinal(text, idx, table) {
  const lines = maskText(text).split(/\r\n|\n/);
  const stmts = [];
  let start = 0, depth = 0;
  for (let i = 0; i < lines.length; i++) {
    const startsWithSemi = /^\s*;/.test(lines[i]);
    for (const ch of lines[i]) {
      if (ch === '(') depth++; else if (ch === ')') depth--;
      else if (ch === ';' && depth === 0) { if (startsWithSemi && i > start) { stmts.push([start, i - 1]); start = i; } else if (!startsWithSemi) { stmts.push([start, i]); start = i + 1; } }
    }
  }
  stmts.push([start, lines.length - 1]);
  const st = stmts.find(([s, e]) => idx >= s && idx <= e);
  if (!st) return null;
  const [s, e] = st;
  let rel = 0;
  for (let i = s; i < idx; i++) for (const ch of lines[i]) { if (ch === '(') rel++; else if (ch === ')') rel--; }
  const T = table.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const findLine = (re) => { for (let i = s; i <= e; i++) if (re.test(lines[i])) return i; return -1; };
  const ins = findLine(new RegExp('\\bINSERT\\s+INTO\\s+(?:\\w+\\.)?' + T + '\\s*\\(', 'i'));
  if (ins >= 0 && idx > ins && rel === 0) return 'insert';
  const into = findLine(/\bINTO\s+#ods_snapshot\b/i);
  if (into >= 0 && idx < into && rel === 0) return 'snapshot';
  const mg = findLine(new RegExp('\\bMERGE\\s+INTO\\s+(?:\\w+\\.)?' + T + '\\b', 'i'));
  if (mg >= 0 && idx > mg && rel === 1) return 'merge';
  return null;
}

// ---------------------------------------------------------------- 全部检查
// 金样文件名：baseline:52 → baseline-52.masked.tsv（脱敏字典表名）/ baseline-52.real.tsv（字典表名换成真实名）；不是金样模型返回 null
const goldenFileOf = (label) => {
  for (const g of GOLDEN_MODELS) {
    if (label === g) return `${g.replace(':', '-')}.masked.tsv`;
    if (label === g + REAL_SUFFIX) return `${g.replace(':', '-')}.real.tsv`;
  }
  return null;
};
/** 金样正文（纯文本，行序固定）：字段行是页面函数 lineageRows 的实际输出，定位是每个字段在全量 / 增量语句里的定位结果；类型 / 说明 / 口径文字用 JSON 字符串写（换行、引号不会拆行或混淆）。 */
function goldenTextOf(rows, names, locsByKey) {
  const out = ['# rows：序号<TAB>名字<TAB>类别<TAB>dup(1/0)<TAB>类型<TAB>说明<TAB>口径（类型 / 说明 / 口径是 JSON 字符串）'];
  rows.forEach((r, i) => out.push([i + 1, r.name, r.cat, r.dup ? 1 : 0, JSON.stringify(r.type), JSON.stringify(r.cn), JSON.stringify(r.how)].join('\t')));
  for (const key of ['full', 'incr']) {
    out.push(`# locate-${key}：名字<TAB>行号（1 起，0 = 没定位到）<TAB>via`);
    for (const n of names) {
      const l = locsByKey[key].get(n);
      out.push([n, l && typeof l.idx === 'number' && l.idx >= 0 ? l.idx + 1 : 0, l && typeof l.via === 'string' ? l.via : 'none'].join('\t'));
    }
  }
  return out.join('\n') + '\n';
}
// 在 sql 上下文里一次算完一份语句：每个名字的定位结果、语句里全部 f:<名>、每个名字第一个 f:<名> 行（不管在哪段投影里）、被测 outputSpan 的范围
const LOCATE_ALL = '(function () { const S = module.exports; const text = a[0], cfg = a[1], layer = a[2], key = a[3], names = a[4]; const prov = S.classifyLines(text, cfg, layer); const refs = []; const firstAny = Object.create(null); prov.forEach((p, i) => { if (p && p.ref && p.ref.indexOf("f:") === 0) { const n = p.ref.slice(2); if (refs.indexOf(n) < 0) refs.push(n); if (!(n in firstAny)) firstAny[n] = i; } }); const locs = Object.create(null); const provs = Object.create(null); names.forEach((n) => { const l = S.locateField(text, prov, layer, key, n); locs[n] = l; provs[n] = l && typeof l.idx === "number" && l.idx >= 0 && prov[l.idx] ? prov[l.idx] : null; }); return { refs: refs, firstAny: firstAny, locs: locs, provs: provs, spans: S.outputSpan(text, layer, key) }; })()';

function checkAll(fieldsSrc, sqlSrc, opts = {}) {
  // opts 只给写金样用：writeGolden = 收集金样而不与磁盘上的金样比较
  const known = KNOWN_UNCOVERED;
  const probs = [], report = [];
  const goldenOut = new Map();
  const bad = (id, msg) => probs.push({ id, msg });
  const GEN = loadBrowserGen(AT);
  let mods;
  try { mods = loadModules(fieldsSrc, sqlSrc, GEN); } catch (e) { bad('module-load', `被测模块加载失败（超时 / 抛错）：${String(e && e.message)}`); return { probs, report, golden: goldenOut }; }
  const { sqlCtx, fieldsCtx } = mods;
  let halted = false;   // 第一次超时之后不再调用被测函数（否则每个模型各等一个超时）
  /** 一次被测函数调用：fn 是函数名、label 是模型 / 例子标签（进错误信息）；超时 / 抛错 / 返回 undefined 都判红并返回 { ok: false }，正常返回 { ok: true, value }。 */
  const call = (ctx, fn, label, expr, args) => {
    if (halted) return { ok: false };
    const r = callIn(ctx, expr, args, CALL_MS);
    if (r.status === 'ok') {
      if (r.value === undefined) { bad('call-shape', `${fn}（${label}）返回了 undefined`); return { ok: false }; }
      return { ok: true, value: r.value };
    }
    if (r.status === 'timeout') { halted = true; bad('call-timeout', `${fn}（${label}）没能在限时内结束（${CALL_MS} 毫秒）`); } else bad('call-threw', `${fn}（${label}）执行抛错：${String(r.error).slice(0, 140)}`);
    return { ok: false };
  };
  const F = (fn, label, expr, args) => call(fieldsCtx, fn, label, expr, args);
  const Q = (fn, label, expr, args) => call(sqlCtx, fn, label, expr, args);
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  // 期望侧的生成器调用（派生表达式的 generateExpressionSQL）也在 vm 里带时限：抛错 = 生成器对这条配置抛错（期望侧按它退回兜底）；超时判红
  const genCtx = vm.createContext({ result: null, __args: null, __gen: GEN });
  const genExpr = (type, cfg) => {
    const r = callIn(genCtx, '__gen.generateExpressionSQL(a[0], a[1])', [type, cfg], CALL_MS);
    if (r.status === 'ok') return r.value;
    if (r.status === 'timeout') bad('call-timeout', `期望侧 generateExpressionSQL（${type}）没能在限时内结束（${CALL_MS} 毫秒）`);
    throw new Error(String(r.error));
  };
  const MODELS = allModels();
  // 服务端生成：全部模型一次交给子进程批量生成，整批限时
  const batch = serverGenBatch(MODELS.map((m) => ({ id: 'M:' + m.label, model: m.model })));
  if (batch.timedOut) { bad('server-gen-timeout', `服务端生成整批 ${SERVER_BATCH_MS / 1000} 秒内没有结束，卡住的第一个模型：${batch.hung ? batch.hung.id : '（无）'}；现场保留在 ${batch.dir}`); return { probs, report, golden: goldenOut }; }
  if (batch.error !== null || batch.hung) { bad('server-gen-child', `服务端生成子进程没有正常结束：${batch.error || '没有结果的第一个请求 ' + batch.hung.id}；现场保留在 ${batch.dir}`); return { probs, report, golden: goldenOut }; }

  // 金样（6 份：3 个模型 × 脱敏 / 真实两种字典表名口径）：逐模型收集 lineageRows 与定位的实际输出，写金样时收集、普通运行时与磁盘上的逐行比较
  const goldenSeen = new Set();
  const goldenAborted = new Set();   // 这个模型的调用已经判红（超时、抛错、形状不对、服务端生成失败）而没有跑完：不再追加「金样没跑到」的连带问题
  const compareGolden = (file, got, where) => {
    let want;
    try { want = readLf(path.join(GOLDEN_DIR, file)); } catch (e) { bad('golden-missing', `②′ ${where}：读不到金样文件 ${file}（${String(e && e.code)}；确认字段口径与定位结果无误后用 --write-golden 生成）`); return; }
    const g = got.split('\n'), w = want.split('\n');
    const diffs = [];
    let nd = 0;
    for (let i = 0; i < Math.max(g.length, w.length); i++) if (g[i] !== w[i]) { nd++; if (diffs.length < 10) diffs.push(`第 ${i + 1} 行 金样「${w[i] === undefined ? '（无）' : w[i]}」 实得「${g[i] === undefined ? '（无）' : g[i]}」`); }
    if (nd) bad('golden-fields', `②′ ${where}：字段口径 / 定位结果与金样 ${file} 逐行不全等，共 ${nd} 处差异，前 ${diffs.length} 处：\n      ${diffs.join('\n      ')}`);
  };

  // ① 全部模型
  let nModels = 0, nRows = 0, nScripts = 0, nLocated = 0, nDiffFirst = 0, nFallback = 0;
  const catTotals = { field: 0, dict: 0, jf: 0, der: 0 };
  const uncoveredUsed = new Set();
  for (const m of MODELS) {
    if (halted) break;
    nModels++;
    const gfile = goldenFileOf(m.label);
    const abortG = () => { if (gfile) goldenAborted.add(gfile); };
    const R = F('lineageRows', m.label, 'module.exports.lineageRows(a[0], a[1], __gen)', [m.cfg, m.layer]);
    if (!R.ok) { abortG(); continue; }
    const shp = shapeProblem(R.value);
    if (shp) { abortG(); bad('rows-shape', `${m.label}：lineageRows 的返回值形状不对（${shp}），这个模型的下游检查跳过`); continue; }
    const rows = R.value;
    nRows += rows.length;
    const want = expectedRows(m.cfg, m.layer, genExpr);
    const C = Q('categoryMap', m.label, 'Array.from(module.exports.categoryMap(a[0], a[1]).cat.entries())', [m.cfg, m.layer]);
    if (!C.ok) { abortG(); continue; }
    if (!Array.isArray(C.value)) { abortG(); bad('call-shape', `categoryMap（${m.label}）的 cat 表不是数组（${typeof C.value}）`); continue; }
    const cm = new Map(C.value);
    const gotNames = rows.map((r) => r.name), wantNames = want.map((r) => r.name);
    const namesOk = same(gotNames, wantNames);
    // rows-names：行数与行名（含顺序）
    if (!namesOk) bad('rows-names', `${m.label}：行名与配置里的「映射目标名 + 派生名」不一致（得 ${rows.length} 行，应 ${want.length} 行；第一个差异：${gotNames.find((n, i) => n !== wantNames[i])} / ${wantNames.find((n, i) => n !== gotNames[i])}）`);
    if (namesOk) {
      // rows-cat：同名行各按各的类别（与独立期望的这一行比）；不同名的行还要等于 categoryMap（唯一来源）
      const count = new Map();
      for (const w of want) count.set(w.name, (count.get(w.name) || 0) + 1);
      const catBad = rows.filter((r, i) => (count.get(r.name) > 1 ? r.cat !== want[i].cat : (r.cat !== want[i].cat || r.cat !== cm.get(r.name))));
      if (catBad.length) { const r0 = catBad[0], at = rows.indexOf(r0); bad('rows-cat', `${m.label}：${catBad.length} 行的类别与独立期望 / categoryMap 不一致（例：第 ${at + 1} 行 ${r0.name} 得 ${r0.cat}，独立期望 ${want[at].cat}，categoryMap ${cm.get(r0.name)}${count.get(r0.name) > 1 ? '；这个名字有同名行，只按各自形态比' : ''}）`); }
      const dupBad = rows.findIndex((r, i) => r.dup !== want[i].dup);
      if (dupBad >= 0) bad('rows-dup', `${m.label}：第 ${dupBad + 1} 行（${rows[dupBad].name}）的 dup 标记应为 ${want[dupBad].dup}，得 ${rows[dupBad].dup}`);
      const diff = rows.findIndex((r, i) => r.cn !== want[i].cn || r.type !== want[i].type || r.how !== want[i].how);
      if (diff >= 0) bad('rows-fields', `${m.label}：第 ${diff + 1} 行（${rows[diff].name}）的 说明 / 类型 / 口径 与独立期望不一致：得 ${JSON.stringify({ cn: rows[diff].cn, type: rows[diff].type, how: rows[diff].how })}，应 ${JSON.stringify({ cn: want[diff].cn, type: want[diff].type, how: want[diff].how })}`);
    }
    for (const r of rows) if (r.cat in catTotals) catTotals[r.cat]++;
    // 双向定位：服务端生成的全量 / 增量语句
    const sr = batch.results.get('M:' + m.label);
    const outs = sr.ok ? { outs: sr.outs } : { error: sr.error };
    if (outs.error) { abortG(); bad('locate-server-gen', `${m.label}：服务端生成失败，双向定位没有语句可查：${outs.error}`); continue; }
    const nameSet = new Set(want.map((w) => w.name));
    const names = [...nameSet];
    const knownFor = known.get(m.label) || new Map();
    const gLocs = { full: null, incr: null };   // 金样用：这个模型全量 / 增量里每个字段的定位结果（页面函数的实际输出）
    for (const key of ['full', 'incr']) {
      if (halted) break;
      nScripts++;
      const L = Q('classifyLines / locateField', `${m.label} ${key}`, LOCATE_ALL, [outs.outs[key], m.cfg, m.layer, key, names]);
      if (!L.ok) continue;
      const res = L.value;
      if (!isObj(res) || !Array.isArray(res.refs) || !isObj(res.locs) || !isObj(res.provs) || !isObj(res.firstAny) || !Array.isArray(res.spans)) { bad('call-shape', `classifyLines / locateField（${m.label} ${key}）的结果形状不对（要有 refs 数组、locs / provs / firstAny 对象、spans 数组）`); continue; }
      const locs = new Map(Object.entries(res.locs)), firstAny = new Map(Object.entries(res.firstAny)), provs = new Map(Object.entries(res.provs));
      gLocs[key] = locs;
      const missing = [], notInSpan = [], viaOther = [], viaBad = [], refBad = [];
      for (const n of names) {
        const loc = locs.get(n);
        if (!loc || !LOCATE_VIAS.includes(loc.via)) viaBad.push(n);   // via 只许 span / fallback / none（带引号别名的 quoted 已随页面收窄删掉）
        if (!loc || typeof loc.idx !== 'number' || loc.idx < 0) { missing.push(n); continue; }
        nLocated++;
        // via === 'span' 的定位行，来源标记（classifyLines 在这一行给的 ref）必须恰是 f:<这个字段名>
        const pv = provs.get(n);
        if (loc.via === 'span' && !(pv && pv.ref === 'f:' + n)) refBad.push(n);
        if (loc.via === 'fallback') { nFallback++; viaOther.push(n); }
        if (loc.via === 'span' && firstAny.get(n) !== loc.idx) nDiffFirst++;
        const inSpan = res.spans.some((s) => loc.idx >= s.from && loc.idx <= s.to);
        const kindOk = oracleFinal(outs.outs[key], loc.idx, m.model.table_name || '');
        if (loc.via !== 'fallback' && (!inSpan || !kindOk)) notInSpan.push(n);
      }
      if (viaBad.length) bad('locate-via', `${m.label} ${key}：${viaBad.length} 个字段的定位 via 不在 {${LOCATE_VIAS.join(', ')}} 里（例：${viaBad.slice(0, 3).map((n) => n + ' → ' + JSON.stringify((locs.get(n) || {}).via)).join('、')}）`);
      if (refBad.length) bad('locate-ref', `${m.label} ${key}：${refBad.length} 个字段的 span 定位行的来源标记不是 f:<字段名>（例：${refBad.slice(0, 3).map((n) => n + ' 第 ' + (locs.get(n).idx + 1) + ' 行 ref=' + JSON.stringify((provs.get(n) || {}).ref)).join('、')}）`);
      if (viaOther.length) bad('locate-fallback', `${m.label} ${key}：${viaOther.length} 个字段走了「退回最后一个 f:<名> 行」（例：${viaOther.slice(0, 3).join('、')}），说明这份语句里认不出最终输出投影`);
      if (notInSpan.length) bad('locate-in-span', `${m.label} ${key}：${notInSpan.length} 个字段的定位行不在「写进目标表的那段 SELECT」里（例：${notInSpan.slice(0, 3).map((n) => n + ' 第 ' + (locs.get(n).idx + 1) + ' 行').join('、')}）`);
      {
        // 全量与增量都要定位得到每个字段（「SQL →」先试全量、再试增量；增量里认不出最终投影会让只在增量里有的字段落空）；豁免登记的是全量（标签就是模型标签），增量的豁免标签写成「<模型标签> 增量」
        const kf = key === 'full' ? knownFor : (known.get(m.label + ' 增量') || new Map());
        const unexempt = missing.filter((n) => { const why = kf.get(n); const ok = why !== undefined && String(why).trim() !== ''; if (ok) uncoveredUsed.add((key === 'full' ? m.label : m.label + ' 增量') + '\n' + n); return !ok; });
        if (unexempt.length) bad('locate-coverage', `${m.label}：${unexempt.length} 个字段在${key === 'full' ? '全量' : '增量'}语句里定位不到（例：${unexempt.slice(0, 4).join('、')}），「SQL →」会落空；确属着色不到的登记进 KNOWN_UNCOVERED 并写明原因`);
      }
      const orphan = res.refs.filter((n) => !nameSet.has(n));
      if (orphan.length) bad('ref-has-row', `${m.label} ${key}：语句里有 f:<名> 的行但字段口径里没有这个名字（例：${orphan.slice(0, 4).join('、')}）`);
    }
    if (gfile) {
      if (gLocs.full === null || gLocs.incr === null) abortG();   // 全量 / 增量某一份没拿到定位结果：已经判红，不追加金样的连带问题
      else {
        goldenSeen.add(gfile);
        const gtext = goldenTextOf(rows, names, gLocs);
        if (opts.writeGolden) goldenOut.set(gfile, gtext); else compareGolden(gfile, gtext, m.label);
      }
    }
  }
  if (!halted) for (const [label, mp] of known) for (const [n] of mp) if (!uncoveredUsed.has(label + '\n' + n)) bad('known-uncovered-stale', `KNOWN_UNCOVERED 登记了 ${label}:${n}，但这个字段已经被覆盖、理由是空的或模型不存在（登记已过期，删掉）`);
  report.push(`${nModels} 个模型（含 ${Math.max(0, nModels - 145)} 个造的变体 / 额外模型）共 ${nRows} 个字段行；类别合计：主表直取 ${catTotals.field}、字典翻译 ${catTotals.dict}、关联取值 ${catTotals.jf}、派生口径 ${catTotals.der}`);
  report.push(`${nScripts} 份全量 / 增量语句里定位到 ${nLocated} 个（模型 × 语句 × 字段）位置，都落在最终输出投影里；其中第一个 f:<名> 行与最终投影里的行不是同一行的有 ${nDiffFirst} 个（中间投影同名：版本链 CTE 等）；走「退回最后一个 f:<名> 行」的有 ${nFallback} 个`);

  // ② 固定例子
  const eq = (id, got, wantV, msg) => { if (got === undefined || !same(got, wantV)) bad(id, `${msg}：得 ${JSON.stringify(got)}，应 ${JSON.stringify(wantV)}`); };
  /** 调被测的 lineageRows：超时 / 抛错 / 返回 undefined 已由 call 判红；返回值不是合格的行数组（非数组、元素缺字段）判红 rows-shape——都不折成「正常的空数组」悄悄放过，返回 [] 只是让后面的断言继续（它们会因拿不到行而判红）。 */
  const rowsOf = (cfg, layer, label = '例子') => {
    const r = F('lineageRows', label, 'module.exports.lineageRows(a[0], a[1], __gen)', [cfg, layer]);
    if (!r.ok) return [];
    const shp = shapeProblem(r.value);
    if (shp) { bad('rows-shape', `固定例子（${layer}）：lineageRows 的返回值形状不对（${shp}）`); return []; }
    return r.value;
  };
  const dwdCfg = (over) => ({
    sourceTables: [{ name: 'ods_main_df', isPrimary: true, alias: 'c' }, { name: REAL_DICT, isPrimary: false, alias: 'd', joinType: 'LEFT JOIN', joinCondition: 'c.code = d.id' },
      { name: 'ods_other_df', isPrimary: false, alias: 'o', joinType: 'LEFT JOIN', joinCondition: 'c.oid = o.id' }],
    selectedFields: [
      { srcField: 'id', targetField: 'main_id', dataType: 'int', comment: '主表编号' },
      { srcField: 'd.name', targetField: 'code_name', dataType: 'nvarchar(32)', comment: '编码名称' },
      { srcField: 'o.title', targetField: 'other_title', dataType: 'nvarchar(64)', comment: '' },
    ],
    derivedFields: [], ...over,
  });
  const how = (rows, name) => (rows.find((r) => r.name === name) || {}).how;
  const UNJ = (cond, a) => '字典翻译：编码来源无法判定（' + cond + '） → ' + a;
  {
    const r = rowsOf(dwdCfg(), 'DWD');
    eq('how-main', how(r, 'main_id'), 'c.id', 'DWD 主表直取的口径是「主表别名.源字段」');
    eq('how-dict', how(r, 'code_name'), '字典翻译：c.code → d.name', 'DWD 字典翻译（条件写成 主表.字段 = 别名.字段）：「字典翻译：<另一侧> → <别名>.<字段>」');
    eq('how-jf', how(r, 'other_title'), 'ods_other_df.title（经 c.oid = o.id）', 'DWD 关联取值：「<关联表名>.<字段>（经 <关联条件>）」');
    eq('rows-cat-unit', r.map((x) => x.cat), ['field', 'dict', 'jf'], '类别（字典表名是真实名）');
    eq('rows-dup-unit', r.map((x) => x.dup), [false, false, false], '没有同名的映射与派生：dup 都是 false');
  }
  {
    // 字典关联条件的各种写法：等式恰有一侧是字典别名才取另一侧；其余写出原始条件（可被搜索），不猜
    const cfg = dwdCfg();
    const dictHow = (cond) => { cfg.sourceTables[1].joinCondition = cond; return how(rowsOf(cfg, 'DWD'), 'code_name'); };
    eq('how-dict-left', dictHow('d.id = c.code'), '字典翻译：c.code → d.name', '字典翻译（条件写成 别名.字段 = 主表.字段）：编码字段取另一侧');
    eq('how-dict-unparsed', dictHow('c.code = d.id -- 编码'), UNJ('条件：c.code = d.id -- 编码', 'd.name'), '字典翻译（条件带注释，解析不出）：写出原始条件');
    eq('how-dict-neither', dictHow('x.a = y.b'), UNJ('条件：x.a = y.b', 'd.name'), '字典翻译（条件两侧都不是字典别名）：写出原始条件，不把 ? 当答案');
    eq('how-dict-both', dictHow('d.id = d.code'), UNJ('条件：d.id = d.code', 'd.name'), '字典翻译（条件两侧都是字典别名）：不把字典自身的字段当编码来源，写出原始条件');
    eq('how-dict-composite', dictHow('c.code = d.id AND d.type = 1'), UNJ('条件：c.code = d.id AND d.type = 1', 'd.name'), '字典翻译（复合条件）：写出原始条件');
    eq('how-dict-bracket', dictHow('[c].code = d.id'), UNJ('条件：[c].code = d.id', 'd.name'), '字典翻译（条件带方括号）：写出原始条件');
    eq('how-dict-nocond', dictHow(''), UNJ('没有关联条件', 'd.name'), '字典翻译（没有关联条件）：写「没有关联条件」');
    eq('how-dict-raw-spaces', dictHow('  x.a = y.b  '), UNJ('条件：  x.a = y.b  ', 'd.name'), '字典翻译（无法判定）：原始条件不裁剪');
  }
  {
    const cfg = dwdCfg();
    cfg.sourceTables[2].joinCondition = 'c.oid = o.id -- 备注';
    eq('how-jf-commented', how(rowsOf(cfg, 'DWD'), 'other_title'), 'ods_other_df.title（经 c.oid = o.id -- 备注）', '关联取值（条件带注释）：原样写出条件文字');
    cfg.sourceTables[2].joinCondition = '  c.oid = o.id  ';
    eq('how-jf-trim', how(rowsOf(cfg, 'DWD'), 'other_title'), 'ods_other_df.title（经   c.oid = o.id  ）', '关联取值（条件首尾带空白）：原样写出，不裁剪（只用 trim() 判断有没有写）');
    cfg.sourceTables[2].joinCondition = 'c.oid = o.id\n  AND o.ok = 1\n';
    eq('how-jf-newline', how(rowsOf(cfg, 'DWD'), 'other_title'), 'ods_other_df.title（经 c.oid = o.id\n  AND o.ok = 1\n）', '关联取值（条件含换行、末尾也是换行）：原样写出，换行保留');
    cfg.sourceTables[2].joinCondition = '  ';
    eq('how-jf-nocond', how(rowsOf(cfg, 'DWD'), 'other_title'), 'ods_other_df.title', '关联取值（条件是空白）：不写「（经 …）」');
    cfg.selectedFields.push({ srcField: 'zz.col', targetField: 'zz_col', dataType: 'int', comment: 'x' });
    eq('how-jf-unknown-alias', how(rowsOf(cfg, 'DWD'), 'zz_col'), 'zz.col', '关联取值（别名在来源表里找不到）：写 别名.字段');
    const dots = dwdCfg({ selectedFields: [{ srcField: 'o.a.b', targetField: 'deep', dataType: 'int', comment: '' }] });
    eq('how-first-dot', how(rowsOf(dots, 'DWD'), 'deep'), 'ods_other_df.a.b（经 c.oid = o.id）', 'srcField 里有多个点：别名取第一个点之前，其余整体当字段');
  }
  {
    // 字典表名脱敏：不是 dict、是 jf
    const cfg = dwdCfg();
    cfg.sourceTables[1].name = MASKED_DICT;
    const r = rowsOf(cfg, 'DWD');
    eq('dict-masked', r.map((x) => x.cat), ['field', 'jf', 'jf'], '字典表名是脱敏名：没有 dict 类，字典关联字段是 jf');
    eq('dict-masked-how', how(r, 'code_name'), MASKED_DICT + '.name（经 c.code = d.id）', '字典表名是脱敏名：按关联取值写口径');
  }
  {
    // 派生口径：复用生成器的 generateExpressionSQL（期望是生成器同一个函数的结果，下面写成字面量再与它对一遍，防止生成器自己变了守卫还以为对）
    const cfg = dwdCfg({ derivedFields: [
      { name: 'is_ok', type: 'INT', comment: '是否有效', exprType: 'CASE', exprConfig: { branches: [{ field: 'c.st', whenValue: '1', thenValue: "N'是'" }, { field: 'c.st', whenValue: '2', thenValue: '否' }], elseValue: "N'空'" }, source: 'ignored' },
      { name: 'no_else', type: 'INT', comment: '', exprType: 'CASE', exprConfig: { branches: [{ field: 'c.st', whenValue: '1', thenValue: null }] } },
      { name: 'ref_x', type: 'INT', comment: '', exprType: 'REF', exprConfig: { expression: 'c.x' }, source: 'c.y' },
      { name: 'coal', type: 'INT', comment: '', exprType: 'COALESCE', exprConfig: { fields: ['a'] }, source: 'COALESCE(a, 0)' },
      { name: 'bad_branches', type: 'INT', comment: '', exprType: 'CASE', exprConfig: { branches: 'x' }, source: 'c.z' },
      { name: 'raw_none', type: 'INT', comment: '', exprType: 'RAW' },
      { name: 'empty_branches', type: 'INT', comment: '', exprType: 'CASE', exprConfig: { branches: [] }, source: 'c.q' },
      { name: 'src_only', type: 'INT', comment: '', source: 'COALESCE(a, 0)' },
      { name: 'sql_expr', type: 'INT', comment: '', sqlExpression: 'a + 1', source: 'zzz' },
      { name: 'empty_ref', type: 'INT', comment: '', exprType: 'REF', exprConfig: {}, source: 'zzz' },
    ] });
    const r = rowsOf(cfg, 'DWD');
    eq('how-der-case', how(r, 'is_ok'), "CASE WHEN c.st = 1 THEN N'是' WHEN c.st = 2 THEN N'否' ELSE N'空' END", '派生（条件映射）：与语句里同一个写法（数字不加引号、字符串值加 N 前缀、已带引号的原样）');
    eq('how-der-case-noelse', how(r, 'no_else'), 'CASE WHEN c.st = 1 THEN NULL ELSE NULL END', '派生（条件映射，值是 null、没有 ELSE）：与语句里同一个写法（NULL）');
    eq('how-der-ref', how(r, 'ref_x'), 'c.x', '派生：REF 取 exprConfig.expression');
    eq('how-der-coalesce', how(r, 'coal'), 'COALESCE(a)', '派生（COALESCE）：与语句里同一个写法（不是 source）');
    eq('how-der-bad-branches', how(r, 'bad_branches'), 'c.z', '派生（branches 不是数组，生成器会抛错）：退回 source');
    eq('how-der-raw-none', how(r, 'raw_none'), '', '派生（没有 exprConfig）：取 source，什么都没有写空串');
    eq('how-der-nobranch', how(r, 'empty_branches'), '（没有分支）', '派生（空分支数组）：写「（没有分支）」');
    eq('how-der-source', how(r, 'src_only'), 'COALESCE(a, 0)', '派生：没有 exprType 时取 source');
    eq('how-der-sqlexpr', how(r, 'sql_expr'), 'a + 1', 'DWD 派生：没有 exprType 时先取 sqlExpression（语句里同样）');
    eq('how-der-empty-ref', how(r, 'empty_ref'), 'NULL', '派生（REF 没有 expression）：生成器写 NULL，页面同样');
    eq('der-cat', r.slice(3).map((x) => x.cat), Array(10).fill('der'), '派生行的类别');
    eq('der-meta', [(r[3] || {}).cn, (r[3] || {}).type], ['是否有效', 'INT'], '派生行的说明与类型');
    const dim = { sourceTables: [{ name: 'ods_m', isPrimary: true, alias: 'm' }], scdConfig: { fieldMappings: [], derivedFields: [{ name: 'dsql', type: 'INT', comment: '', sqlExpression: 'a + 1', source: 'b + 1' }] } };
    eq('how-der-dim-source', how(rowsOf(dim, 'DIM'), 'dsql'), 'b + 1', 'DIM 派生：没有 exprType 时取 source（语句里 DIM 不看 sqlExpression）');
    // 期望侧的字面量与生成器自己对一遍
    const gens = [['CASE', { branches: [{ field: 'c.st', whenValue: '1', thenValue: "N'是'" }, { field: 'c.st', whenValue: '2', thenValue: '否' }], elseValue: "N'空'" }], ['CASE', { branches: [{ field: 'c.st', whenValue: '1', thenValue: null }] }], ['COALESCE', { fields: ['a'] }]];
    const genOrErr = (t, c) => { try { return genExpr(t, c); } catch (e) { return '（生成器抛错：' + String(e && e.message) + '）'; } };
    eq('gen-literal', gens.map(([t, c]) => genOrErr(t, c)), ["CASE WHEN c.st = 1 THEN N'是' WHEN c.st = 2 THEN N'否' ELSE N'空' END", 'CASE WHEN c.st = 1 THEN NULL ELSE NULL END', 'COALESCE(a)'], '生成器的 generateExpressionSQL 对这几条配置的结果（守卫的字面量期望依据）');
  }
  {
    // DIM：来源别名；映射 srcField 不带点
    const cfg = {
      sourceTables: [{ name: 'ods_m', isPrimary: true, alias: 'm' }, { name: REAL_DICT, isPrimary: false, alias: 'd', joinCondition: 'd.id = m.t' }, { name: 'ods_x', isPrimary: false, alias: 'x', joinCondition: 'x.k = m.k' }],
      scdConfig: { fieldMappings: [
        { srcField: 'a', targetField: 'a_col', dataType: 'int', comment: '甲' },
        { srcField: 'b', targetField: 'b_col', dataType: 'int', comment: '乙', sourceTable: 'm' },
        { srcField: 'name', targetField: 'c_name', dataType: 'nvarchar(8)', comment: '丙', sourceTable: 'd' },
        { srcField: 'v', targetField: 'x_v', dataType: 'int', comment: '丁', sourceTable: 'x' },
      ], derivedFields: [{ name: 'dd', type: 'INT', comment: '', exprType: 'REF', exprConfig: { expression: 'x.v + 1' } }] },
    };
    const r = rowsOf(cfg, 'DIM');
    eq('dim-how', r.map((x) => x.how), ['m.a', 'm.b', '字典翻译：m.t → d.name', 'ods_x.v（经 x.k = m.k）', 'x.v + 1'], 'DIM：别名缺省 / 等于主表别名 = 主表字段；其余按别名取关联');
    eq('dim-cat', r.map((x) => x.cat), ['field', 'field', 'dict', 'jf', 'der'], 'DIM 的类别');
  }
  {
    // 非法条目被跳过；映射与派生同名：各占一行、各用自己的类别、都带 dup 标记（同名的两个映射不带——它们不是「映射与派生同名」）
    const cfg = dwdCfg({ selectedFields: [null, 'x', { srcField: 'id' }, { targetField: 'no_src', dataType: 'int' }, { srcField: 'id', targetField: 'main_id', dataType: 'int', comment: '甲' }, { srcField: 'o.title', targetField: 'main_id', dataType: 'int', comment: '乙' }],
      derivedFields: [null, { comment: 'x' }, { name: 'main_id', type: 'INT', comment: '派生', exprType: 'REF', exprConfig: { expression: '1' } }] });
    const r = rowsOf(cfg, 'DWD');
    eq('skip-invalid', r.map((x) => x.name), ['main_id', 'main_id', 'main_id'], '非法条目（非对象 / 没有目标名 / DWD 没有 srcField / 派生没有名字）被跳过；同名的三条各占一行');
    eq('same-name-cat', r.map((x) => x.cat), ['field', 'jf', 'der'], '同名行各用自己的类别（主表直取 / 关联取值 / 派生），不按名字合并');
    eq('same-name-dup', r.map((x) => x.dup), [true, true, true], '名字既有映射行又有派生行：每一行都带 dup');
    eq('same-name-how', r.map((x) => x.how), ['c.id', 'ods_other_df.title（经 c.oid = o.id）', '1'], '同名行各写各的口径');
    const two = dwdCfg({ selectedFields: [{ srcField: 'id', targetField: 'x', dataType: 'int', comment: '' }, { srcField: 'o.title', targetField: 'x', dataType: 'int', comment: '' }] });
    const r2 = rowsOf(two, 'DWD');
    eq('same-name-maps-only', [r2.map((x) => x.cat), r2.map((x) => x.dup)], [['field', 'jf'], [false, false]], '两个映射同名（没有派生）：各用自己的类别，不带 dup（提示文字只说「映射字段与派生字段」）');
    eq('layer-lower', rowsOf(dwdCfg(), 'dwd').length, 3, '分层取值不分大小写');
    eq('layer-other', rowsOf(dwdCfg({ scdConfig: { fieldMappings: [{ srcField: 'a', targetField: 'a_col', dataType: 'int', comment: '' }] } }), 'ODS'), [], '不是 DWD / DIM 的分层：没有字段行（配置里 DWD 与 DIM 两种写法的字段都有，哪种都不该出行）');
    eq('config-null', [rowsOf(null, 'DWD'), rowsOf([], 'DWD'), rowsOf('x', 'DIM')], [[], [], []], '配置不是对象：没有字段行');
    eq('config-empty', rowsOf({}, 'DWD'), [], '空配置：没有字段行');
  }
  {
    // 原型链上有的名字（constructor / toString / __proto__）当字段名：类别表不能把它们当成已有的键
    const names = ['constructor', 'toString', 'hasOwnProperty', '__proto__'];
    const cfg = dwdCfg({ selectedFields: [
      { srcField: 'a', targetField: names[0], dataType: 'int', comment: '' }, { srcField: 'o.b', targetField: names[1], dataType: 'int', comment: '' },
      { srcField: 'c', targetField: names[2], dataType: 'int', comment: '' }, { srcField: 'd.e', targetField: names[3], dataType: 'int', comment: '' }], derivedFields: [] });
    const r = rowsOf(cfg, 'DWD');
    eq('proto-names', r.map((x) => [x.name, x.cat, x.dup]), [['constructor', 'field', false], ['toString', 'jf', false], ['hasOwnProperty', 'field', false], ['__proto__', 'dict', false]], '原型链同名的字段名：行与类别照常');
  }
  {
    // countByCat / filterRows
    const rows = [{ name: 'Sign_Date', cn: '签约日期', cat: 'field', how: 'c.SignDate', type: 'date' }, { name: 'renew_flag', cn: '是否续签', cat: 'der', how: 'CASE WHEN c.Renew = 1 THEN 1 END', type: 'int' }, { name: 'kind_name', cn: '类型名称', cat: 'dict', how: '字典翻译：c.k → d.n', type: 'x' }, { name: 'other', cn: '', cat: 'jf', how: 'ods_o.v', type: 'y' }];
    const fc = (fn, a, label) => { const r = F(fn, label, 'module.exports.' + fn + '(a[0], a[1], a[2])', a); return r.ok ? r.value : undefined; };
    eq('count', fc('countByCat', [rows], 'count'), { all: 4, der: 1, dict: 1, jf: 1, field: 1 }, 'countByCat');
    eq('count-empty', fc('countByCat', [[]], 'count-empty'), { all: 0, der: 0, dict: 0, jf: 0, field: 0 }, 'countByCat（空）');
    const names = (c, q) => { const r = fc('filterRows', [rows, c, q], 'filter'); return r === undefined ? undefined : r.map((x) => x.name); };
    eq('filter-cat', ['all', 'der', 'dict', 'jf', 'field'].map((c) => names(c, '')), [['Sign_Date', 'renew_flag', 'kind_name', 'other'], ['renew_flag'], ['kind_name'], ['other'], ['Sign_Date']], '分类过滤：每个分类只显示该类');
    eq('filter-cat-unknown', names('nope', ''), [], '分类不认识：一行都不显示');
    eq('filter-name', names('all', 'kind_'), ['kind_name'], '搜字段名');
    eq('filter-cn', names('all', '续签'), ['renew_flag'], '搜中文说明');
    eq('filter-how', names('all', 'signdate'), ['Sign_Date'], '搜口径文字');
    eq('filter-case', [names('all', 'SIGN_DATE'), names('all', 'case when')], [['Sign_Date'], ['renew_flag']], '搜索不区分大小写（词在名字里 / 口径里）');
    eq('filter-trim', names('all', '  续签  '), ['renew_flag'], '搜索词去首尾空白');
    eq('filter-blank', names('all', '   '), ['Sign_Date', 'renew_flag', 'kind_name', 'other'], '搜索词只有空白：等于没搜');
    eq('filter-both', [names('der', '续签'), names('field', '续签'), names('all', '没有这个词')], [['renew_flag'], [], []], '分类与搜索同时生效；无结果');
    eq('filter-null-q', [names('all', null), names('all', undefined)], [['Sign_Date', 'renew_flag', 'kind_name', 'other'], ['Sign_Date', 'renew_flag', 'kind_name', 'other']], '搜索词是 null / undefined：当空');
  }
  {
    // 定位：outputSpan / locateField 的固定语句例子（每份语句都配一个最小的 DWD / DIM 配置，字段 code / val / flag）
    const dwd = { sourceTables: [{ name: 'ods_x', isPrimary: true, alias: 'c' }], selectedFields: [{ srcField: 'a', targetField: 'code', dataType: 'int', comment: '' }, { srcField: 'b', targetField: 'val', dataType: 'int', comment: '' }],
      derivedFields: [{ name: 'flag', type: 'INT', comment: '', exprType: 'REF', exprConfig: { expression: '1' } }] };
    const dim = { sourceTables: [{ name: 'ods_x', isPrimary: true, alias: 'c' }], scdConfig: { fieldMappings: [{ srcField: 'a', targetField: 'code', dataType: 'int', comment: '' }], derivedFields: [] } };
    const loc = (id, text, cfg, layer, key, name, want, msg) => {
      const r = Q('classifyLines / locateField', id, '(function () { const S = module.exports; return S.locateField(a[0], S.classifyLines(a[0], a[1], a[2]), a[2], a[3], a[4]); })()', [text, cfg, layer, key, name]);
      if (r.ok) eq(id, r.value, want, msg);
    };
    const spans = (id, text, layer, key, want, msg) => { const r = Q('outputSpan', id, 'module.exports.outputSpan(a[0], a[1], a[2])', [text, layer, key]); if (r.ok) eq(id, r.value, want, msg); };
    const T1 = [';WITH mid AS (', '    SELECT', '        c.a AS code,', '        c.b AS val', '    FROM ods_x c', ')', 'INSERT INTO dbo.t_target (', '    code,', '    val', ')', 'SELECT', '    mid.code AS code,', '    mid.val AS val', 'FROM mid;'].join('\n');
    loc('span-mid-final', T1, dwd, 'DWD', 'full', 'code', { idx: 11, via: 'span' }, '中间投影（CTE 里的 AS code）与最终投影同名：定位到最终投影里的行，不是前面 CTE 里的');
    spans('span-mid-final-spans', T1, 'DWD', 'full', [{ from: 11, to: 12 }], 'INSERT INTO 之后的 SELECT 的投影行范围（CTE 里的 SELECT 不算）');
    const T2 = ['MERGE INTO dbo.t_target AS tgt', 'USING (', '    SELECT', '        c.a AS code', '    FROM ods_x c', ') AS src', '    ON tgt.code = src.code', 'WHEN MATCHED THEN', '    UPDATE SET tgt.code = src.code;'].join('\n');
    loc('span-merge', T2, dim, 'DIM', 'incr', 'code', { idx: 3, via: 'span' }, 'MERGE INTO <目标表> USING ( SELECT … ) 里的投影');
    const T3 = [';WITH x AS (SELECT 1 AS code)', 'SELECT', '    c.a AS code,', '    c.b AS val', 'INTO #ods_snapshot', 'FROM ods_x c;'].join('\n');
    loc('span-snapshot', T3, dwd, 'DWD', 'incr', 'val', { idx: 3, via: 'span' }, 'SELECT … INTO #ods_snapshot 的投影');
    const T4 = ['SELECT', '    c.a AS code,', '    c.b AS val', 'FROM ods_x c', 'UNION ALL', 'SELECT', '    c.a AS code,', '    c.b AS val', 'FROM ods_y c;'].join('\n');
    loc('span-fallback', T4, dwd, 'DWD', 'full', 'code', { idx: 6, via: 'fallback' }, '识别不出最终输出投影：退回最后一个 f:<名> 行（标明 via 是 fallback）');
    spans('span-fallback-spans', T4, 'DWD', 'full', [], '识别不出最终输出投影：范围是空');
    const T5 = ['INSERT INTO dbo.t_target (', '    code,', '    flag', ')', 'SELECT', '    c.a AS code,', '    CASE', '        WHEN c.b = 1 THEN 1', '        ELSE 0', '    END AS flag', 'FROM ods_x c;'].join('\n');
    loc('span-multiline-der', T5, dwd, 'DWD', 'full', 'flag', { idx: 6, via: 'span' }, '多行派生表达式：定位到表达式的第一行');
    const T6 = ['INSERT INTO dbo.dw_audit_log (table_name)', 'SELECT', '    c.a AS code', 'FROM ods_x c;', 'INSERT INTO dbo.t_target (', '    code', ')', 'SELECT', '    c.a AS code', 'FROM ods_x c;'].join('\n');
    loc('span-audit', T6, dwd, 'DWD', 'full', 'code', { idx: 8, via: 'span' }, '审计表（dw_ 开头）的 INSERT … SELECT 不算最终输出投影：定位到写目标表的那一段');
    const T7 = ['INSERT INTO dbo.t_target (', '    code', ')', 'SELECT', '    c.a AS [code],', '    c.b AS "va""l",', '    CASE', '        WHEN c.b = 1 THEN 1', '    END AS [fl]]ag]', 'FROM ods_x c;'].join('\n');
    // C3b-5 页面收窄：只认生成器的固定形态（别名是普通标识符），带引号的别名不识别——定位不到（via none），不再有 via quoted
    loc('span-quoted-bracket', T7, dwd, 'DWD', 'full', 'code', { idx: -1, via: 'none' }, '带方括号的别名（AS [code]）：不识别，找不到');
    loc('span-quoted-dquote', T7, dwd, 'DWD', 'full', 'va"l', { idx: -1, via: 'none' }, '带双引号的别名（AS "va""l"）：不识别，找不到');
    loc('span-quoted-multiline', T7, dwd, 'DWD', 'full', 'fl]ag', { idx: -1, via: 'none' }, '多行表达式的带引号别名（END AS [fl]]ag]）：不识别，找不到');
    loc('span-quoted-miss', T7, dwd, 'DWD', 'full', 'nope', { idx: -1, via: 'none' }, '带引号别名里没有这个名字：找不到');
    const T8 = ['INSERT INTO dbo.t_target (', '    code,', '    flag', ')', 'SELECT', '    c.a AS code,', '    CASE WHEN EXISTS (', '        SELECT 1', '        FROM ods_y y', '        WHERE y.k = c.a', '    ) THEN 1 ELSE 0 END AS flag', 'FROM ods_x c;'].join('\n');
    spans('span-exists', T8, 'DWD', 'full', [{ from: 5, to: 10 }], '投影里的 EXISTS 子查询（更深一层的 SELECT / FROM）不打断范围，也不另算一段');
    spans('span-key-ddl', T1, 'DWD', 'ddl', [], '不是全量 / 增量的子页（DDL）：没有范围');
    spans('span-layer-ods', T1, 'ODS', 'full', [], '不是 DWD / DIM 的分层：没有范围');
  }

  // ③ 源码形态
  if (/ods_base_data_item|DICT_TABLE/.test(fieldsSrc)) bad('no-second-classifier', '字段口径文件里出现了字典表名常量（ods_base_data_item / DICT_TABLE）：分类只许来自 model-page-sql.js 的 categoryMap，不许写第二份分类逻辑');
  // 导出读取：超时 / 抛错 / 返回的不是数组都判红 export-read（不折成空清单悄悄放过）
  const exp = (ctx, expr, what) => {
    const r = callIn(ctx, expr, [], 1000);
    if (r.status === 'ok' && Array.isArray(r.value)) return r.value;
    bad('export-read', `读取${what}失败：${r.status === 'ok' ? '返回的不是数组（' + (r.value === undefined ? 'undefined' : r.value === null ? 'null' : typeof r.value) + '）' : (r.status === 'timeout' ? '超时：' : '抛错：') + r.error}`);
    return [];
  };
  const declared = exp(fieldsCtx, 'module.exports.REQUIRED_SQL', '导出 REQUIRED_SQL');
  const used = [...fieldsSrc.matchAll(/sqlDep\(\)\.(\w+)/g)].map((m) => m[1]);
  const notDeclared = [...new Set(used)].filter((n) => !declared.includes(n));
  if (notDeclared.length) bad('required-sql', `字段口径文件调用了 ModelPage.sql.${notDeclared.join(' / ')}，但 REQUIRED_SQL 里没有登记（外壳的依赖检查看不到）`);
  const sqlFns = exp(sqlCtx, 'Object.keys(module.exports).filter((k) => typeof module.exports[k] === "function")', 'model-page-sql.js 的导出函数清单');
  const notExported = declared.filter((n) => !sqlFns.includes(n));
  if (notExported.length) bad('required-sql', `REQUIRED_SQL 里的 ${notExported.join(' / ')} 不是 model-page-sql.js 导出的函数`);
  if (!declared.includes('categoryMap')) bad('required-sql', 'REQUIRED_SQL 里没有 categoryMap：字段分类的唯一来源必须登记');
  const declGen = exp(fieldsCtx, 'module.exports.REQUIRED_GEN', '导出 REQUIRED_GEN');
  const usedGen = [...new Set([...fieldsSrc.matchAll(/\b(generate[A-Z]\w*)\b/g)].map((m) => m[1]))];
  const notDeclGen = usedGen.filter((n) => !declGen.includes(n));
  if (notDeclGen.length) bad('required-gen', `字段口径文件用到了生成器函数 ${notDeclGen.join(' / ')}，但 REQUIRED_GEN 里没有登记（外壳的依赖检查看不到）`);
  const notGen = declGen.filter((n) => typeof GEN[n] !== 'function');
  if (notGen.length) bad('required-gen', `REQUIRED_GEN 里的 ${notGen.join(' / ')} 不是 model-script-gen.js 导出的函数`);

  // ②′ 金样目录：恰好是应有的 6 份（缺文件在逐份比较时已判红；这里再查没跑到的、多出来的、与应有名单对不上的）
  const goldenWant = new Set();
  for (const g of GOLDEN_MODELS) for (const d of ['masked', 'real']) goldenWant.add(`${g.replace(':', '-')}.${d}.tsv`);
  if (!opts.writeGolden) {
    for (const f of goldenWant) if (!goldenSeen.has(f) && !goldenAborted.has(f) && !halted) bad('golden-missing', `②′ 金样 ${f} 对应的模型没有跑到（模型 / 口径缺了）`);
    let present = [];
    try { present = fs.readdirSync(GOLDEN_DIR); } catch (e) { bad('golden-missing', `②′ 读不到金样目录 ${GOLDEN_DIR}（${String(e && e.code)}）`); }
    for (const f of present) if (!goldenWant.has(f)) bad('golden-extra', `②′ 金样目录里有多余的文件 ${f}（应有的 6 份见 GOLDEN_MODELS × 两种字典表名口径）`);
    report.push(`金样：${goldenSeen.size} / ${goldenWant.size} 份对应的模型跑到并逐行比较（scripts/fixtures/model-page-fields/；比较结果见 golden-* 标识）`);
  } else if (goldenOut.size !== goldenWant.size) bad('golden-missing', `②′ 收集到的金样 ${goldenOut.size} 份，应为 ${goldenWant.size} 份`);
  return { probs, report, golden: goldenOut };
}

/** --write-golden：先跑完全部独立检查（① ② ③），任何一项不过就拒绝写；全过才把 6 份金样写进 GOLDEN_DIR，打印每个文件的字段行数与定位行数。只有这个模式会写文件。 */
function writeGolden(fieldsSrc, sqlSrc) {
  let r;
  try { r = checkAll(fieldsSrc, sqlSrc, { writeGolden: true }); } catch (e) { console.log('[write-golden] 拒绝写金样：守卫执行失败：' + String(e && e.message)); return 1; }
  if (r.probs.length) {
    r.probs.slice(0, 20).forEach((p) => console.log(`[FAIL] [${p.id}] ${p.msg}`));
    console.log(`[write-golden] 拒绝写金样：独立检查（① ② ③）有 ${r.probs.length} 项不过，先修好再生成`);
    return 1;
  }
  // 写之前先与磁盘上已有的金样逐文件比较：有任何差异（含新增 / 缺少文件）时打印每个文件的差异行数与前 5 处，必须显式加 --accept-golden-diff 才写；改动金样的提交说明里要列出这些差异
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
    const lines = text.split('\n').filter((x) => x !== '');
    const nRows = lines.filter((x) => !x.startsWith('#')).length;
    console.log(`[write-golden] ${name}：${lines.length} 行（含 3 行段标题；字段行 + 两段定位行共 ${nRows} 行）`);
  }
  console.log(`[write-golden] 写入 ${r.golden.size} 份金样到 ${GOLDEN_DIR}（独立检查 ① ② ③ 全部通过之后才写）`);
  return 0;
}

function main() {
  // 不认识的参数一律拒绝（旧的 --self-test 已经退役，不能被悄悄当成普通运行而显得「自检通过」）
  const unknownArgs = process.argv.slice(2).filter((a) => a !== '--write-golden' && a !== '--accept-golden-diff');
  if (unknownArgs.length) { console.log('[FAIL] 不认识的参数：' + unknownArgs.join(' ') + '（只认 --write-golden [--accept-golden-diff]；--self-test 已退役，判别力的自证在浏览器套件里）'); return 2; }
  if (process.argv.includes('--accept-golden-diff') && !process.argv.includes('--write-golden')) { console.log('[FAIL] 用法错误：--accept-golden-diff 只能与 --write-golden 一起用'); return 2; }
  const sqlSrc = readLf(SQL_FILE), fieldsSrc = readLf(FIELDS_FILE);
  if (process.argv.includes('--write-golden')) return writeGolden(fieldsSrc, sqlSrc);
  let r;
  try { r = checkAll(fieldsSrc, sqlSrc); } catch (e) { console.log('[FAIL] 守卫执行失败：' + String(e && e.message)); return 1; }
  for (const line of r.report) console.log('  覆盖 ' + line);
  r.probs.forEach((p) => console.log(`[FAIL] [${p.id}] ${p.msg}`));
  console.log(r.probs.length ? `[model-page-fields] 失败：有 ${r.probs.length} 项问题（字段行 / 双向定位 / 金样 / 固定例子 / 源码形态检查没有全部通过）` : '[model-page-fields] 字段行与独立期望逐行一致、双向定位都落在最终输出投影里、金样逐行全等；问题 0');
  return r.probs.length ? 1 : 0;
}
process.exit(process.argv[2] === '--server-gen-child' ? serverGenChild(process.argv[3], process.argv[4]) : main());

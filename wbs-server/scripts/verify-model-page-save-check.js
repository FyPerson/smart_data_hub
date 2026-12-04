'use strict';
/**
 * 模型页第 5 步「保存前检查」的真实样本守卫（#121 C3f-1 修订，主会话 Q126 / Q127）。
 *
 * 定位：保存前检查只拦「生成的语句一定出不来、一定执行不了、或有危险」的配置；生成器有退路、语句合法的一律是提醒。
 * 这条定位用真实样本钉住：对仓库里全部真实样本配置——
 *   ① scripts/fixtures/model-script-gen/real-*.json 里的 DWD / DIM 配置（ODS 不在第 5 步范围）；
 *   ② scripts/fixtures/model-workbench-baseline/models.json 里全部 DWD / DIM 的标准配置模型——
 * 逐个跑页面脚本里的检查函数 ModelPage.stepSave.compute，输出每个模型的「错误 / 提醒 / 通过」条数。
 * 判据：
 *   A. 除下面 EMPTY_SHELLS 名单（每个都注明原因的空壳模型）之外，任何真实样本都不得有「错误」；
 *   B. 名单里的模型必须仍然报出名单写的那类错误；不再报错的也判红（名单不许虚胖）；
 *   C. 样本数量与来源非空（防「扫描面空了却绿」）。
 * 页面脚本在 node 里的 vm 上下文加载（window = 上下文自己，document 是最小桩，页面脚本只在加载时登记监听、检查函数不碰 DOM）。
 * 不登记隔离注册表：纯 node、不用 test-env、不起服务不连库（与 verify-model-page-sql.js / verify-model-page-fields.js 同理）；登记进 run-verify-family.js 的 FAMILY。
 * 用法：node scripts/verify-model-page-save-check.js
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const JS = (n) => path.join(ROOT, 'public', 'assets', 'js', n);
const FIXTURE_DIR = path.join(__dirname, 'fixtures', 'model-script-gen');
const BASELINE = path.join(__dirname, 'fixtures', 'model-workbench-baseline', 'models.json');
const LOAD_ORDER = ['model-script-gen.js', 'model-page-core.js', 'model-page-sql.js', 'model-page-sources.js', 'model-page-draft.js', 'model-page-steps.js', 'model-page-step-fields.js', 'model-page-step-derived.js', 'model-page-step-rules.js', 'model-page-step-save.js'];

// 空壳模型名单：样本 → { 必须出现的错误关键词, 原因 }。每一项都是「这个样本本来就不是一份完整配置」，不是检查的误拦。
// kws = 这个空壳全部的错误关键词：判据是「错误条目与 kws 一一对应、不多不少」（多出一类或少了一类都判红）
const SHELL_DIM = { kws: ['没有设置业务标识', '一个已选字段都没有'], why: '维度表只登记了名字：没有业务标识、没有字段映射、没有来源表（配置里 scdConfig 是空壳）' };
const SHELL_DWD = { kws: ['一个已选字段都没有', '主键约束是空的'], why: '明细表只登记了名字：没有已选字段、没有派生字段、主键是空数组（生成的建表语句里主键约束是空的）' };
const EMPTY_SHELLS = {
  'fixture:real-dim-60': SHELL_DIM, 'fixture:real-dim-62': SHELL_DIM, 'fixture:real-dim-65': SHELL_DIM, 'fixture:real-dwd-59': SHELL_DWD,
  'baseline:60:dim_dim_w0156': SHELL_DIM, 'baseline:62:dim_w0157': SHELL_DIM, 'baseline:65:dim_w0158': SHELL_DIM, 'baseline:59:dwd_w0155_test_df': SHELL_DWD,
};

function loadPage({ inspectDerivedShape = false } = {}) {
  const noop = () => {};
  const doc = { addEventListener: noop, removeEventListener: noop, querySelector: () => null, querySelectorAll: () => [], getElementById: () => null, createElement: () => ({ setAttribute: noop, appendChild: noop, addEventListener: noop, style: {}, classList: { add: noop, remove: noop, toggle: noop } }), body: {} };
  const sandbox = { console, structuredClone, setTimeout, clearTimeout, document: doc, Event: function Event() {}, location: { search: '' }, navigator: {}, formatDateTimeUnified: (v) => String(v) };
  if (inspectDerivedShape) sandbox.console = { log: noop, info: noop, warn: noop, error: noop, debug: noop };
  sandbox.window = sandbox;
  sandbox.addEventListener = noop;
  vm.createContext(sandbox);
  for (const f of LOAD_ORDER) {
    let source = fs.readFileSync(JS(f), 'utf8').replace(/\r\n/g, '\n');
    if (inspectDerivedShape && f === 'model-page-step-derived.js') {
      // 离线预检在本次 VM 暴露真实的 Q124 编辑资格判定；页面文件和运行时 API 保持原样。
      const marker = 'NS.stepDerived = Object.freeze({ REQUIRED_GEN:';
      if (source.split(marker).length !== 2) throw new Error('Q124 页面检查入口已变，请复核离线预检');
      source = source.replace(marker, 'NS.stepDerived = Object.freeze({ isCanonical, REQUIRED_GEN:');
    }
    new vm.Script(source, { filename: f }).runInContext(sandbox, { timeout: 10000 });
  }
  const NS = sandbox.window.ModelPage;
  if (!NS || !NS.stepSave || typeof NS.stepSave.compute !== 'function') throw new Error('页面脚本没有加载出 ModelPage.stepSave.compute');
  return NS;
}

function samples() {
  const out = [];
  const b0 = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const baseRows = Array.isArray(b0) ? b0 : (b0.models || b0.rows || []);
  // real-*.json 里的 case.name 不是真实表名；伴生表名的判定（_df 结尾）要真实表名，所以按文件名里的模型编号取基线里同一个模型的表名（取不到再用一个 _df 结尾的占位名）
  const tableOf = (file, fallback) => { const m = /-(\d+)\.json$/.exec(file); const hit = m ? baseRows.find((r) => String(r.id) === m[1]) : null; return hit ? hit.table_name : fallback; };
  for (const f of fs.readdirSync(FIXTURE_DIR).filter((x) => /^real-.*\.json$/.test(x)).sort()) {
    const j = JSON.parse(fs.readFileSync(path.join(FIXTURE_DIR, f), 'utf8'));
    if (!['dwd', 'dim'].includes(String(j.kind).toLowerCase())) continue;
    for (const c of j.cases || []) out.push({ key: 'fixture:' + f.replace(/\.json$/, '') + (j.cases.length > 1 ? '#' + c.name : ''), model: { id: 0, layer: String(j.kind).toUpperCase(), table_name: tableOf(f, 'sample_x_df'), config_rev: 1 }, cfg: c.config });
  }
  const b = JSON.parse(fs.readFileSync(BASELINE, 'utf8'));
  const rows = Array.isArray(b) ? b : (b.models || b.rows || []);
  for (const m of rows) {
    if (!['DWD', 'DIM'].includes(String(m.layer).toUpperCase()) || m.config_mode !== 'standard' || m.companion_of) continue;
    const cfg = typeof m.dim_config === 'string' ? JSON.parse(m.dim_config) : m.dim_config;
    out.push({ key: 'baseline:' + m.id + ':' + m.table_name, model: { id: m.id, layer: String(m.layer).toUpperCase(), table_name: m.table_name, config_rev: 1 }, cfg });
  }
  return out;
}

function main() {
  let failed = 0;
  const NS = loadPage();
  const list = samples();
  const rows = [];
  const bad = [];
  const unusedShell = new Set(Object.keys(EMPTY_SHELLS));
  if (list.length < 10) { console.log('FAIL 样本太少（' + list.length + '）：扫描面可能空了'); failed++; }
  for (const s of list) {
    let r;
    try { r = NS.stepSave.compute(s.model, JSON.parse(JSON.stringify(s.cfg)), null); } catch (e) { console.log('FAIL ' + s.key + '：检查函数抛错 ' + e.message); failed++; continue; }
    const errs = r.items.filter((x) => x.level === 'err').map((x) => x.text);
    rows.push({ 样本: s.key, 层: s.model.layer, 错误: errs.length, 提醒: r.warns, 通过: r.items.filter((x) => x.level === 'ok').length });
    const shell = EMPTY_SHELLS[s.key];
    if (shell) {
      unusedShell.delete(s.key);
      // 一一对应：每个关键词恰好对上一条错误，没有名单之外的错误
      const left = errs.slice();
      for (const kw of shell.kws) {
        const at = left.findIndex((t) => t.includes(kw));
        if (at < 0) { console.log('FAIL 空壳名单里的 ' + s.key + ' 不再报「' + kw + '」类错误（名单虚胖，请从名单里去掉这一类）'); failed++; } else left.splice(at, 1);
      }
      for (const t of left) { console.log('FAIL 空壳名单里的 ' + s.key + ' 多出一条名单没写的错误：' + t); failed++; }
    } else if (errs.length) { bad.push({ key: s.key, errs }); failed++; }
  }
  for (const k of unusedShell) { console.log('FAIL 空壳名单里的 ' + k + ' 没有出现在样本里（名单过期）'); failed++; }
  console.table(rows);
  for (const b of bad) { console.log('FAIL 名单外的真实样本被判了错误：' + b.key); for (const t of b.errs) console.log('    - ' + t); }
  console.log(`verify-model-page-save-check 样本 ${list.length} 个，名单外错误 ${bad.length} 个，失败 ${failed}`);
  process.exitCode = failed ? 1 : 0;
}
if (require.main === module) {
  try { main(); } catch (e) { console.error(e.stack); process.exitCode = 1; }
}
module.exports = { loadPage, EMPTY_SHELLS };

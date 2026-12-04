#!/usr/bin/env node
/**
 * #77 C3b：模型中心两页「各留一份」的共用小工具函数同源守卫（纯 node，不起服务）。
 *
 * #121 C3g 收窄（旧配置台页面退役）：Model_Workbench.html 现在是新模型页（脚本全在 model-page-*.js，没有内联脚本，也不定义这几个共用函数），
 *   旧配置台那一页已删除，所以盯旧页面的那一半删除：② 两页 token 序列逐个相等、③ 两页同名标识符必须登记（DIFFERENT_BY_DESIGN 清单一并删除）、
 *   ① 里「配置台页里恰好定义 1 次」的分句，以及 ⑥ ⑧ 里「配置台页不得引用 catalog / 核心」两个分句。原来防的「只改一页造成两页行为悄悄分叉」，现在只剩一份实现，问题本身不存在了。
 *   目录页自己的那一半保留：① 按 EXPECTED 检查两个保留函数和五个已退役函数的定义数，以及 ⑤ ⑥ ⑦ ⑧ ⑨。
 *
 * 判据：
 *   ① （目录页一半）userCanEditModel / loadRegDomainOptions 在目录页（内联脚本 + model-catalog.js）里恰好定义 1 次。
 *      #121 C5c（2026-11-30）：脚本、行号和复制弹窗退役，EXPECTED 中对应五个函数的定义数下调为 0。
 *   ⑤目录页内联脚本顶层的函数声明不得同名重复（报出名字与两个行号）：后一个会静默覆盖前一个，前一个是死代码或行为分叉（30 H2）；
 *      目录页的「页面代码」= 内联脚本 + assets/js/model-catalog.js（C4a 起列表代码在其中），catalog 自身顶层函数同样不得重名。
 *   ⑥ （C4a）目录页必须恰好一次、未被注释地 `<script src>` 引用 assets/js/model-catalog.js：位置在 app.js 标签之后、第一个内联 <script> 之前，
 *      标签上除 src 外不得有任何属性（defer / async / type=module 都会改变求值时机）。
 *   ⑦ （C4a）catalog 顶层声明名 ∩（目录页内联顶层名 ∪ app.js 顶层名）必须为空：经典脚本共享一个全局环境，let / const 撞名会让后执行的脚本整段 SyntaxError，
 *      function 撞名会静默覆盖。
 *   ⑧ （#77 C4b）核心标签 model-catalog-core.js：恰一次、无属性、同源规范路径；顺序 model-detail-normalize.js → 核心 → model-catalog.js。
 *   ⑨（#121 C3a-3，来自 C3a-1 预筛 L3）目录页必须恰好一次、未被注释地 `<script src>` 引用 assets/js/model-status.js（状态对应表，目录页与新模型页共用）：标签除 src 外不得带属性，
 *      位置在 app.js 标签之后、model-catalog.js 标签与第一个内联 <script> 之前；model-status.js 的顶层声明名 ∩（目录页内联顶层名 ∪ model-catalog.js 顶层名 ∪ app.js 顶层名）必须为空
 *      （经典脚本共享一个全局环境：const 撞名会让后执行的脚本整段 SyntaxError，function 撞名静默覆盖）。顶层名提取函数照用；各判据共用的取标签函数 scriptTags 随这一条改成按属性解析（src 认双引号、单引号、不加引号，是否内联按有没有 src 属性判），
 *      原来单引号 / 不加引号写法的 src 会被当成内联脚本。对 ⑥ ⑧ 的影响：仓库现有页面解析结果不变；这类写法的外链脚本现在按外链参与 ⑥ ⑧ 的检查（变严）。
 *
 * 用法：node scripts/verify-model-page-shared-functions.js [--self-test]
 * 威胁模型：只防「诚实改动造成同页同名函数重复 / 脚本标签缺失、错位、撞名」，不防故意绕过（动态定义、字符串拼接定义）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const PUB = path.join(__dirname, '..', 'public');
const PAGE_A = 'Model_Center.html';
const CATALOG = 'assets/js/model-catalog.js';
const APP_JS = 'assets/js/app.js';
// 保留共用函数的定义数，已退役的目录页工具函数要求不存在。
const EXPECTED = { userCanEditModel: 1, loadRegDomainOptions: 1, copyToClipboard: 0, attachLineNumbers: 0, highlightSQL: 0, attachLineNumbersAndHighlight: 0, refreshHighlight: 0 };

function inlineScripts(html) {
  const out = []; const re = /<!--[\s\S]*?-->|<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html))) { if (m[0].startsWith('<!--')) continue; if (!/\ssrc\s*=/.test(m[1] || '')) out.push(m[2]); }
  return out;
}
/** 目录页顶层函数定义：funcs = Map<函数名, 源码[]>（内联脚本里的顶层 function 声明；HEAD 版本 topLevel 的函数那一半，原样） */
function topLevel(html) {
  const funcs = new Map();
  for (const s of inlineScripts(html)) {
    const ast = acorn.parse(s, { ecmaVersion: 2022, ranges: true, allowAwaitOutsideFunction: true });
    for (const n of ast.body) if (n.type === 'FunctionDeclaration') { const a = funcs.get(n.id.name) || []; a.push(s.slice(n.start, n.end)); funcs.set(n.id.name, a); }
  }
  return { funcs };
}
/** 页面里每个内联脚本顶层的函数声明：{ name, line }（line = 声明所在的 html 行号）；同名重复 = 后一个静默覆盖前一个（30 H2：目录页曾留着被覆盖的旧 openDimConfigViewModal 死代码） */
function topLevelFunctionDecls(html) {
  const out = []; const re = /<!--[\s\S]*?-->|<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--') || /\ssrc\s*=/.test(m[1] || '')) continue;
    const off = m.index + m[0].indexOf('>') + 1;
    const ast = acorn.parse(m[2], { ecmaVersion: 2022, ranges: true, allowAwaitOutsideFunction: true });
    for (const n of ast.body) if (n.type === 'FunctionDeclaration') out.push({ name: n.id.name, line: html.slice(0, off + n.start).split('\n').length });
  }
  return out;
}
/** 经典脚本源码的顶层声明名：[{ name, kind, line }]（kind: function / var；解构声明逐个取名） */
function scriptTopNames(src) {
  const out = [];
  const lineOf = (pos) => src.slice(0, pos).split('\n').length;
  const patNames = (p, acc) => {
    if (!p) return;
    if (p.type === 'Identifier') acc.push(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach(q => patNames(q.type === 'RestElement' ? q.argument : q.value, acc));
    else if (p.type === 'ArrayPattern') p.elements.forEach(e => patNames(e, acc));
    else if (p.type === 'AssignmentPattern') patNames(p.left, acc);
    else if (p.type === 'RestElement') patNames(p.argument, acc);
  };
  const ast = acorn.parse(src, { ecmaVersion: 2022, allowAwaitOutsideFunction: true });
  for (const n of ast.body) {
    if (n.type === 'FunctionDeclaration') out.push({ name: n.id.name, kind: 'function', line: lineOf(n.start) });
    else if (n.type === 'ClassDeclaration') out.push({ name: n.id.name, kind: 'var', line: lineOf(n.start) });
    else if (n.type === 'VariableDeclaration') for (const d of n.declarations) { const acc = []; patNames(d.id, acc); acc.forEach(name => out.push({ name, kind: 'var', line: lineOf(n.start) })); }
  }
  return out;
}
/** 页面内联脚本的顶层声明名（与 catalog / app.js 一侧同一个取名函数 scriptTopNames：收解构名与 class 名；⑦ 用）。
 */
function inlineTopNames(html) {
  const out = [];
  for (const sc of inlineScripts(html)) for (const d of scriptTopNames(sc)) out.push(d.name);
  return out;
}
/** src 规范化成同源 URL pathname（去 ?v= / 相对 / 绝对 / ./ 写法的差异）；外部 origin（含 //host 协议相对写法）或解析不了 → null（codex 33-R H：只认同源规范路径） */
function srcLocalPath(src) { try { const u = new URL(src, 'http://local/'); return u.origin === 'http://local' ? u.pathname : null; } catch (_) { return null; } }
/** 规范引用：同源且 pathname 恰为 /assets/js/model-catalog.js（硬门：不按文件名后缀放行） */
const isCatalogSrc = (src) => !!src && srcLocalPath(src) === '/' + CATALOG;
/** #77 C4b：核心与 normalize 的规范引用（同源 pathname 硬门，口径同 catalog） */
const CORE_JS = 'assets/js/model-catalog-core.js';
const KIT_JS = 'assets/js/model-detail-normalize.js';
const isCoreSrc = (src) => !!src && srcLocalPath(src) === '/' + CORE_JS;
/** #121 C3a-3：状态对应表脚本的规范引用（同源 pathname 硬门，口径同 catalog / 核心）；任意形式引用到名为 model-status.js 的脚本（外部主机 / 别的目录也算）单独识别 */
const STATUS_JS = 'assets/js/model-status.js';
const isStatusSrc = (src) => !!src && srcLocalPath(src) === '/' + STATUS_JS;
const mentionsStatus = (src) => !!src && /(^|[\/\\])model-status\.js([?#]|$)/i.test(String(src).trim());
const isKitSrc = (src) => !!src && srcLocalPath(src) === '/' + KIT_JS;
/** 任意形式引用到名为 model-catalog-core.js 的脚本（外部主机 / 别的目录也算） */
const mentionsCore = (src) => !!src && /(^|[\/\\])model-catalog-core\.js([?#]|$)/i.test(String(src).trim());
/** 任意形式引用到名为 model-catalog.js 的脚本（外部主机 / 别的目录也算）：目录页上出现非规范引用即判红（配置台已不是目录页之外的第二个读者，对它的分句已随旧配置台页面删除） */
const mentionsCatalog = (src) => !!src && /(^|[\/\\])model-catalog\.js([?#]|$)/i.test(String(src).trim());
const isAppSrc = (src) => !!src && srcLocalPath(src) === '/' + APP_JS;
/** 标签属性串 → [{ name（小写）, value }]：值认双引号、单引号、不加引号三种写法；没有值的属性 value 为 null。 */
function parseAttrList(s) {
  const out = []; const re = /([^\s=\/>"']+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/g; let m;
  while ((m = re.exec(String(s || '')))) out.push({ name: m[1].toLowerCase(), value: m[2] !== undefined ? m[2] : m[3] !== undefined ? m[3] : m[4] !== undefined ? m[4] : null });
  return out;
}
/** html 里按出现顺序的 <script> 标签（先剥掉 HTML 注释）：[{ attrs, attrList, src, inline }]。src 按属性解析（双引号 / 单引号 / 不加引号都认） */
function scriptTags(html) {
  const out = []; const re = /<!--[\s\S]*?-->|<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi; let m;
  while ((m = re.exec(html))) {
    if (m[0].startsWith('<!--')) continue;
    const attrs = m[1] || ''; const attrList = parseAttrList(attrs);
    const sa = attrList.find(a => a.name === 'src'); const src = sa && sa.value !== null ? sa.value : null;
    out.push({ attrs, attrList, src, inline: src === null });
  }
  return out;
}

/** 返回问题列表（空 = 全绿）。ctx = { cat: model-catalog.js 源码, app: app.js 源码 } */
function check(htmlA, ctx) {
  const probs = [];
  const catNames = scriptTopNames(ctx.cat);
  // ① 目录页内联与 catalog 合并计数，逐项对照 EXPECTED 中保留或已退役的定义数。
  const A = topLevel(htmlA);
  for (const d of catNames) { if (d.kind === 'function') { const a = A.funcs.get(d.name) || []; a.push('/*catalog*/'); A.funcs.set(d.name, a); } }
  for (const [name, expected] of Object.entries(EXPECTED)) {
    const a = A.funcs.get(name) || [];
    if (a.length !== expected) probs.push(`① ${PAGE_A} 里 ${name} 应恰好定义 ${expected} 次，实得 ${a.length}`);
  }
  // ⑤ 目录页顶层函数声明不得同名重复（后一个静默覆盖前一个，前一个就是死代码或行为分叉）
  { const seen = new Map();
    for (const d of topLevelFunctionDecls(htmlA)) {
      if (seen.has(d.name)) probs.push(`⑤ ${PAGE_A} 顶层函数 ${d.name} 重复声明（第 ${seen.get(d.name)} 行与第 ${d.line} 行）`);
      else seen.set(d.name, d.line);
    }
  }
  { const seen = new Map();
    for (const d of catNames) if (d.kind === 'function') { if (seen.has(d.name)) probs.push(`⑤ ${CATALOG} 顶层函数 ${d.name} 重复声明（第 ${seen.get(d.name)} 行与第 ${d.line} 行）`); else seen.set(d.name, d.line); } }
  // ⑥ 标签存在 / 位置 / 属性
  { const tags = scriptTags(htmlA);
    const idx = tags.map((t, i) => (isCatalogSrc(t.src) ? i : -1)).filter(i => i >= 0);
    const offCanon = tags.filter(t => mentionsCatalog(t.src) && !isCatalogSrc(t.src));
    if (offCanon.length) probs.push(`⑥ ${PAGE_A} 引用 model-catalog.js 必须是同源规范路径 /${CATALOG}（实得非规范引用：${offCanon.map(t => t.src).join('、')}）`);
    if (idx.length !== 1) probs.push(`⑥ ${PAGE_A} 应恰好一次、未被注释地引用 ${CATALOG}，实得 ${idx.length}`);
    else {
      const t = tags[idx[0]];
      if (t.attrs.replace(/\ssrc\s*=\s*"[^"]*"/, '').trim() !== '') probs.push(`⑥ ${CATALOG} 的 <script> 标签除 src 外不得带属性（实得「${t.attrs.trim()}」）：defer / async / type 会改变求值时机`);
      const iApp = tags.findIndex(x => isAppSrc(x.src));
      if (iApp < 0 || iApp > idx[0]) probs.push(`⑥ ${CATALOG} 必须在 ${APP_JS} 标签之后`);
      const iInline = tags.findIndex(x => x.inline);
      if (iInline >= 0 && iInline < idx[0]) probs.push(`⑥ ${CATALOG} 必须在第一个内联 <script> 之前（当前第 ${iInline + 1} 个标签是内联脚本，catalog 是第 ${idx[0] + 1} 个）`);
    }
  }
  // ⑧ #77 C4b：核心标签——恰一次、无属性、同源规范路径；顺序 model-detail-normalize.js → 核心 → model-catalog.js
  { const tags = scriptTags(htmlA);
    const idx = tags.map((t, i) => (isCoreSrc(t.src) ? i : -1)).filter(i => i >= 0);
    const offCanon = tags.filter(t => mentionsCore(t.src) && !isCoreSrc(t.src));
    if (offCanon.length) probs.push(`⑧ ${PAGE_A} 引用 model-catalog-core.js 必须是同源规范路径 /${CORE_JS}（实得非规范引用：${offCanon.map(t => t.src).join('、')}）`);
    if (idx.length !== 1) probs.push(`⑧ ${PAGE_A} 应恰好一次、未被注释地引用 ${CORE_JS}，实得 ${idx.length}`);
    else {
      const t = tags[idx[0]];
      if (t.attrs.replace(/\ssrc\s*=\s*"[^"]*"/, '').trim() !== '') probs.push(`⑧ ${CORE_JS} 的 <script> 标签除 src 外不得带属性（实得「${t.attrs.trim()}」）：defer / async / type 会改变求值时机`);
      const iKit = tags.findIndex(x => isKitSrc(x.src));
      const iCat = tags.findIndex(x => isCatalogSrc(x.src));
      if (iKit < 0 || iKit > idx[0]) probs.push(`⑧ ${CORE_JS} 必须在 ${KIT_JS} 标签之后（核心的 upstreamNames 依赖 ModelDetailKit）`);
      if (iCat < 0 || iCat < idx[0]) probs.push(`⑧ ${CORE_JS} 必须在 ${CATALOG} 标签之前（目录代码在调用时取 ModelCatalogCore）`);
    }
  }
  // ⑦ catalog 顶层名与（目录页内联 ∪ app.js）不得撞名
  { const inlNames = new Set(inlineTopNames(htmlA));
    const appNames = new Set(scriptTopNames(ctx.app).map(d => d.name));
    for (const d of catNames) {
      if (inlNames.has(d.name)) probs.push(`⑦ ${CATALOG} 第 ${d.line} 行的顶层名 ${d.name} 与 ${PAGE_A} 内联脚本顶层名撞名（let / const 撞名整段 SyntaxError，function 撞名静默覆盖）`);
      if (appNames.has(d.name)) probs.push(`⑦ ${CATALOG} 第 ${d.line} 行的顶层名 ${d.name} 与 ${APP_JS} 顶层名撞名`);
    } }
  // ⑨ #121 C3a-3：状态对应表脚本——目录页的引用：恰一次 / 无属性 / 同源规范路径，位置在 app.js 之后、catalog 与第一个内联 <script> 之前；顶层名不与（内联 ∪ catalog ∪ app.js）撞名
  { const tags = scriptTags(htmlA);
    const idx = tags.map((t, i) => (isStatusSrc(t.src) ? i : -1)).filter(i => i >= 0);
    const offCanon = tags.filter(t => mentionsStatus(t.src) && !isStatusSrc(t.src));
    if (offCanon.length) probs.push(`⑨ ${PAGE_A} 引用 model-status.js 必须是同源规范路径 /${STATUS_JS}（实得非规范引用：${offCanon.map(t => t.src).join('、')}）`);
    if (idx.length !== 1) probs.push(`⑨ ${PAGE_A} 应恰好一次、未被注释地引用 ${STATUS_JS}，实得 ${idx.length}`);
    else {
      const t = tags[idx[0]];
      const extraAttrs = t.attrList.filter(a => a.name !== 'src').map(a => a.name);
      if (extraAttrs.length) probs.push(`⑨ ${STATUS_JS} 的 <script> 标签除 src 外不得带属性（实得「${extraAttrs.join('、')}」）：defer / async / type 会改变求值时机`);
      const iApp = tags.findIndex(x => isAppSrc(x.src));
      if (iApp < 0 || iApp > idx[0]) probs.push(`⑨ ${STATUS_JS} 必须在 ${APP_JS} 标签之后`);
      const iCat = tags.findIndex(x => isCatalogSrc(x.src));
      if (iCat < 0 || iCat < idx[0]) probs.push(`⑨ ${STATUS_JS} 必须在 ${CATALOG} 标签之前（目录代码在调用时取状态对应表）`);
      const iInline = tags.findIndex(x => x.inline);
      if (iInline >= 0 && iInline < idx[0]) probs.push(`⑨ ${STATUS_JS} 必须在第一个内联 <script> 之前（当前第 ${iInline + 1} 个标签是内联脚本，状态对应表是第 ${idx[0] + 1} 个）`);
    }
    const stNames = scriptTopNames(ctx.status);
    const inlNames = new Set(inlineTopNames(htmlA));
    const catSet = new Set(catNames.map(d => d.name));
    const appSet = new Set(scriptTopNames(ctx.app).map(d => d.name));
    for (const d of stNames) {
      if (inlNames.has(d.name)) probs.push(`⑨ ${STATUS_JS} 第 ${d.line} 行的顶层名 ${d.name} 与 ${PAGE_A} 内联脚本顶层名撞名（let / const 撞名整段 SyntaxError，function 撞名静默覆盖）`);
      if (catSet.has(d.name)) probs.push(`⑨ ${STATUS_JS} 第 ${d.line} 行的顶层名 ${d.name} 与 ${CATALOG} 顶层名撞名`);
      if (appSet.has(d.name)) probs.push(`⑨ ${STATUS_JS} 第 ${d.line} 行的顶层名 ${d.name} 与 ${APP_JS} 顶层名撞名`);
    } }
  return probs;
}

function selfTest(htmlA, ctx0) {
  const base = check(htmlA, ctx0);
  if (base.length) { console.log('[self-test] 对照组（未变异）应全绿，实得：\n  ' + base.join('\n  ')); return 1; }
  console.log('[self-test] 对照组（未变异）全绿');
  const fnRange = (html, name) => {
    const s0 = html.indexOf('<script>'); const body = html.slice(s0 + 8, html.indexOf('</script>', s0));
    const ast = acorn.parse(body, { ecmaVersion: 2022, ranges: true, allowAwaitOutsideFunction: true });
    const n = ast.body.find(x => x.type === 'FunctionDeclaration' && x.id.name === name);
    return { a: s0 + 8 + n.start, b: s0 + 8 + n.end };
  };
  const L = (f) => (c) => { const [a] = f(c.a); return { ...c, a }; };   // 旧式 a=>[a] 变异的适配（C3g 起只有目录页一页）
  const muts0 = [
    // #121 C3g：原来这里还有 7 条针对「两页同源」与配置台页的变异（改一个字符 / 改成 async / 删函数 / 删一个空格 / 两页新增同名未登记函数），随判据 ②③ 与 ① 的配置台一半一起删除；
    //   下面两条控制（改空白 / 加注释仍全绿）是 ① 目录页一半的对照组，另有 ① 红例（删掉一个共用函数定义 → 判红）与两条 ⑤ 红例，都只针对目录页
    ['控制：只改函数内部空白 / 缩进，仍应全绿（空白不算差异）', (a) => { const r = fnRange(a, 'loadRegDomainOptions'); return [a.slice(0, r.a) + a.slice(r.a, r.b).replace(/\n/g, '\n  ') + a.slice(r.b)]; }, true],
    ['控制：函数内加注释 / 换行，仍应全绿（注释不算差异）', (a) => { const r = fnRange(a, 'loadRegDomainOptions'); const body = a.slice(r.a, r.b); const i = body.indexOf('{') + 1; return [a.slice(0, r.a) + body.slice(0, i) + ' /* 注释 */\n' + body.slice(i) + a.slice(r.b)]; }, true],
    ['目录页删掉 loadRegDomainOptions 的定义（① 恰好 1 次的目录页一半，实得 0）', (a) => { const r = fnRange(a, 'loadRegDomainOptions'); return [a.slice(0, r.a) + a.slice(r.b)]; }, false, '①', 'loadRegDomainOptions 应恰好定义 1 次，实得 0'],
    ['目录页再声明一次 openWorkbench（⑤ 同页同名重复）', (a) => { const r = fnRange(a, 'openWorkbench'); return [a.slice(0, r.b) + '\n' + a.slice(r.a, r.b) + a.slice(r.b)]; }, false, '⑤', 'openWorkbench 重复声明'],
    ['目录页重新定义已退役的 attachLineNumbers', (a) => [a.replace('<script>', '<script>\nfunction attachLineNumbers() {}\n')], false, '①', 'attachLineNumbers 应恰好定义 0 次，实得 1'],
  ];
  const muts = muts0.map(([label, f, g, crit, frag]) => [label, L(f), g, crit || null, frag]);
  const TAG = /[ \t]*<script src="assets\/js\/model-catalog\.js[^"]*"><\/script>\r?\n?/;
  const CORE_TAG = /[ \t]*<script src="assets\/js\/model-catalog-core\.js[^"]*"><\/script>\r?\n?/;
  const STATUS_TAG = /[ \t]*<script src="assets\/js\/model-status\.js[^"]*"><\/script>\r?\n?/;
  // [label, ctx => 变异后的 ctx, expectGreen, 期望判红的判据前缀]
  muts.push(
    ['C4a-b MC 内联里重新声明 let currentPage = 1;', (c) => ({ ...c, a: c.a.replace('<script>', '<script>\nlet currentPage = 1;\n') }), false, '⑦'],
    ['C4a-c MC 内联里重新声明 function goToPage(page) {}', (c) => ({ ...c, a: c.a.replace('<script>', '<script>\nfunction goToPage(page) {}\n') }), false, '⑦'],
    ['C4a-d 删掉 MC 的 catalog <script src>', (c) => { if (!TAG.test(c.a)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(TAG, '') }; }, false, '⑥'],
    ['C4a-e catalog 标签加 defer', (c) => { const k = '<script src="assets/js/model-catalog.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, '<script defer src="assets/js/model-catalog.js') }; }, false, '⑥'],
    ['C4a-f catalog 标签挪到第一个内联 <script> 之后', (c) => { const m = TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(TAG, ''); const i0 = a1.indexOf('<script>'); const i1 = a1.indexOf('</script>', i0) + 9; return { ...c, a: a1.slice(0, i1) + '\n' + m[0].trim() + a1.slice(i1) }; }, false, '⑥'],
    ['C4a-g catalog 里新增顶层 let currentUser;（与 app.js 撞名）', (c) => ({ ...c, cat: c.cat + '\nlet currentUser;\n' }), false, '⑦'],
    ['C4a-i catalog 里同名函数重复声明', (c) => ({ ...c, cat: c.cat + '\nfunction goToPage(page) {}\n' }), false, '⑤'],
    ['C4a-k catalog 与内联解构声明同一个名字', (c) => ({ ...c, a: c.a.replace('<script>', '<script>\nconst { duplicateProp } = {};\n'), cat: c.cat + '\nconst { duplicateProp } = {};\n' }), false, '⑦'],
    ['C4a-l catalog 与内联各加同名 class Foo {}', (c) => ({ ...c, a: c.a.replace('<script>', '<script>\nclass Foo {}\n'), cat: c.cat + '\nclass Foo {}\n' }), false, '⑦'],
    ['C4a-n catalog 标签移到 app.js 标签之前', (c) => { const m = TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(TAG, ''); const i = a1.indexOf('<script src="assets/js/app.js'); if (i < 0) throw new Error('变异锚点不存在：app.js'); return { ...c, a: a1.slice(0, i) + m[0].trim() + '\n    ' + a1.slice(i) }; }, false, '⑥'],
    ['C4b-a 删掉 MC 的核心 <script src>', (c) => { if (!CORE_TAG.test(c.a)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(CORE_TAG, '') }; }, false, '⑧'],
    ['C4b-b 核心标签挪到 model-catalog.js 标签之后', (c) => { const m = CORE_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(CORE_TAG, ''); const t = TAG.exec(a1); if (!t) throw new Error('变异锚点不存在：catalog 标签'); const at = a1.indexOf(t[0]) + t[0].length; return { ...c, a: a1.slice(0, at) + '    ' + m[0].trim() + '\n' + a1.slice(at) }; }, false, '⑧'],
    ['C4b-c 核心标签挪到 model-detail-normalize.js 标签之前', (c) => { const m = CORE_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(CORE_TAG, ''); const i = a1.indexOf('<script src="assets/js/model-detail-normalize.js'); if (i < 0) throw new Error('变异锚点不存在：normalize'); return { ...c, a: a1.slice(0, i) + m[0].trim() + '\n    ' + a1.slice(i) }; }, false, '⑧'],
    ['C4b-d 核心标签加 defer', (c) => { const k = '<script src="assets/js/model-catalog-core.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, '<script defer src="assets/js/model-catalog-core.js') }; }, false, '⑧'],
    ['C4b-f 核心标签改指外部主机', (c) => { const k = 'src="assets/js/model-catalog-core.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, 'src="https://cdn.example.com/assets/js/model-catalog-core.js') }; }, false, '⑧'],
    ['C4b-g 核心标签重复引用一次', (c) => { const m = CORE_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(m[0], m[0] + m[0]) }; }, false, '⑧'],
    ['控制：MC 的核心标签把 ?v=auto 换成别的值（W4 后页面一律 ?v=auto；改 ?v= 值不影响共享函数判定），仍应全绿', (c) => { const re = /(model-catalog-core\.js\?v=)[^"]+/; if (!re.test(c.a)) throw new Error('变异锚点不存在'); const a = c.a.replace(re, '$1other'); if (a === c.a) throw new Error('变异未生效（替换前后相同）'); return { ...c, a }; }, true, null],
    ['控制：catalog 里某函数内部加注释 / 空白，仍应全绿', (c) => { const k = 'function goToPage(page) {'; if (!c.cat.includes(k)) throw new Error('变异锚点不存在'); return { ...c, cat: c.cat.replace(k, k + ' /* 注释 */\n\n   ') }; }, true, null],
    ['控制：MC 的 catalog 标签把 ?v=auto 换成别的值，仍应全绿', (c) => { const re = /(model-catalog\.js\?v=)[^"]+/; if (!re.test(c.a)) throw new Error('变异锚点不存在'); const a = c.a.replace(re, '$1other'); if (a === c.a) throw new Error('变异未生效（替换前后相同）'); return { ...c, a }; }, true, null],
    ['C4a-o（33-R H）MC 的 catalog 标签改指外部主机 https://cdn.example.com/assets/js/model-catalog.js', (c) => { const k = 'src="assets/js/model-catalog.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, 'src="https://cdn.example.com/assets/js/model-catalog.js') }; }, false, '⑥'],
    ['C4a-p（33-R H）MC 的 catalog 标签改指别的目录 assets/js/legacy/model-catalog.js', (c) => { const k = 'src="assets/js/model-catalog.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, 'src="assets/js/legacy/model-catalog.js') }; }, false, '⑥'],
    ['C4a-q（33-R H）MC 的 app.js 标签改指外部主机（catalog 不变）', (c) => { const k = 'src="assets/js/app.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, 'src="//cdn.example.com/assets/js/app.js') }; }, false, '⑥'],
    ['控制：MC 的 catalog 标签改成 ./assets/js/model-catalog.js（同源规范路径的等价写法），仍应全绿', (c) => { const k = 'src="assets/js/model-catalog.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, 'src="./assets/js/model-catalog.js') }; }, true, null],
    // ⑨ #121 C3a-3：目录页对 model-status.js 的引用与顶层名（每个都必须判红；对照组全绿由上面的基线与下面的控制各证一次）
    ['C3a-3-a MC 的 model-status.js 标签加 defer', (c) => { const k = '<script src="assets/js/model-status.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, '<script defer src="assets/js/model-status.js') }; }, false, '⑨', '除 src 外不得带属性'],
    ['C3a-3-b MC 的 model-status.js 标签挪到第一个内联 <script> 之后', (c) => { const m = STATUS_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(STATUS_TAG, ''); const i0 = a1.indexOf('<script>'); const i1 = a1.indexOf('</script>', i0) + 9; return { ...c, a: a1.slice(0, i1) + '\n' + m[0].trim() + a1.slice(i1) }; }, false, '⑨', '必须在第一个内联'],
    ['C3a-3-c 删掉 MC 的 model-status.js 标签', (c) => { if (!STATUS_TAG.test(c.a)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(STATUS_TAG, '') }; }, false, '⑨', '应恰好一次'],
    ['C3a-3-d MC 内联脚本里再声明一个 const mdcWarnedStatuses', (c) => ({ ...c, a: c.a.replace('<script>', '<script>\nconst mdcWarnedStatuses = new Set();\n') }), false, '⑨', '内联脚本顶层名撞名'],
    ['C3a-3-e model-status.js 标签挪到 app.js 标签之前', (c) => { const m = STATUS_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(STATUS_TAG, ''); const i = a1.indexOf('<script src="assets/js/app.js'); if (i < 0) throw new Error('变异锚点不存在：app.js'); return { ...c, a: a1.slice(0, i) + m[0].trim() + '\n    ' + a1.slice(i) }; }, false, '⑨', '标签之后'],
    ['C3a-3-f MC 的 model-status.js 标签重复引用一次', (c) => { const m = STATUS_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(m[0], m[0] + m[0]) }; }, false, '⑨', '应恰好一次'],
    ['C3a-3-g MC 的 model-status.js 标签改指外部主机', (c) => { const k = 'src="assets/js/model-status.js'; if (!c.a.includes(k)) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(k, 'src="https://cdn.example.com/assets/js/model-status.js') }; }, false, '⑨', '非规范引用'],
    ['C3a-3-h catalog 里新增顶层 const MODEL_STATUS_MAP（与 model-status.js 撞名）', (c) => ({ ...c, cat: c.cat + '\nconst MODEL_STATUS_MAP = {};\n' }), false, '⑨', 'model-catalog.js 顶层名撞名'],
    ['C3a-3-i app.js 里新增顶层 let mdcStatusClass（与 model-status.js 撞名）', (c) => ({ ...c, app: c.app + '\nlet mdcStatusClass;\n' }), false, '⑨', 'app.js 顶层名撞名'],
    // E2 补红例（codex 96 B2-L1）
    ['C3a-3-j 保留规范引用，另加一个指向外部主机的 model-status.js 引用（应命中「非规范引用」）', (c) => { const m = STATUS_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(m[0], m[0] + '    <script src="https://cdn.example.com/assets/js/model-status.js"></script>\n') }; }, false, '⑨', '非规范引用'],
    ['C3a-3-k 把唯一的 model-status.js 引用注释掉（应命中「应恰好一次、未被注释地引用」）', (c) => { const m = STATUS_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); return { ...c, a: c.a.replace(m[0], '    <!-- ' + m[0].trim() + ' -->\n') }; }, false, '⑨', '未被注释地引用'],
    ['C3a-3-l 标签在 model-catalog.js 之后、第一个内联 <script> 之前（应命中「必须在 model-catalog.js 标签之前」）', (c) => { const m = STATUS_TAG.exec(c.a); if (!m) throw new Error('变异锚点不存在'); const a1 = c.a.replace(STATUS_TAG, ''); const t = TAG.exec(a1); if (!t) throw new Error('变异锚点不存在：catalog 标签'); const at = a1.indexOf(t[0]) + t[0].length; return { ...c, a: a1.slice(0, at) + '    ' + m[0].trim() + '\n' + a1.slice(at) }; }, false, '⑨', '标签之前（目录代码'],
    // 「在第一个内联 <script> 之后、却在 model-catalog.js 之前」：目录页的 catalog 标签本来就在第一个内联脚本之前，要做出这种结构必须把 catalog 与状态表标签都挪到内联脚本之后（状态表在前），⑥ 会一并判红；这里只要求 ⑨ 里有「必须在第一个内联」那一条
    ['C3a-3-m 状态表与 catalog 两个标签都挪到第一个内联 <script> 之后、状态表在前（⑥ 一并判红，⑨ 须命中「必须在第一个内联」）', (c) => { const m = STATUS_TAG.exec(c.a); const t = TAG.exec(c.a); if (!m || !t) throw new Error('变异锚点不存在'); const a1 = c.a.replace(STATUS_TAG, '').replace(TAG, ''); const i0 = a1.indexOf('<script>'); const i1 = a1.indexOf('</script>', i0) + 9; return { ...c, a: a1.slice(0, i1) + '\n    ' + m[0].trim() + '\n    ' + t[0].trim() + a1.slice(i1) }; }, false, '⑨', '必须在第一个内联'],
    ['控制：MC 的 model-status.js 标签把 ?v=auto 换成别的值，仍应全绿', (c) => { const re = /(model-status\.js\?v=)[^"]+/; if (!re.test(c.a)) throw new Error('变异锚点不存在'); const a = c.a.replace(re, '$1other'); if (a === c.a) throw new Error('变异未生效（替换前后相同）'); return { ...c, a }; }, true, null],
    ['控制：MC 的 model-status.js 标签的 src 写成单引号，仍应全绿（按属性解析，单引号写法的 src 也认）', (c) => { const re = /<script src="(assets\/js\/model-status\.js[^"]*)"><\/script>/; if (!re.test(c.a)) throw new Error('变异锚点不存在'); const a = c.a.replace(re, "<script src='$1'></script>"); if (a === c.a) throw new Error('变异未生效（替换前后相同）'); return { ...c, a }; }, true, null],
    ['控制：model-status.js 里某函数内部加注释 / 空白，仍应全绿', (c) => { const k = 'function mdcStatusClass(status) {'; if (!c.status.includes(k)) throw new Error('变异锚点不存在'); return { ...c, status: c.status.replace(k, k + ' /* 注释 */\n\n   ') }; }, true, null],
  );
  let bad = 0;
  for (const [label, fn, expectGreen, crit, frag] of muts) {
    let probs;
    try { const c = fn({ a: htmlA, cat: ctx0.cat, app: ctx0.app, status: ctx0.status }); probs = check(c.a, c); } catch (e) { console.log(`[self-test] FAIL ${label}：构造变异失败（${e.message}）`); bad++; continue; }
    if (expectGreen) { if (probs.length) { console.log(`[self-test] FAIL ${label}：不应判红，实得 ${probs[0]}`); bad++; } else console.log(`[self-test] OK   ${label}：全绿`); continue; }
    if (!probs.length) { console.log(`[self-test] FAIL ${label}：变异后仍全绿（判别力不足）`); bad++; }
    else if (crit && !probs.some(p => p.startsWith(crit))) { console.log(`[self-test] FAIL ${label}：判红了但不是预期判据 ${crit}（实得 ${probs[0].slice(0, 100)}）`); bad++; }
    // 带关键片段的红例：必须有一条 crit 判据的诊断文字含这个片段（命中的是它对应的那一条，不是「出现任意一条 ⑨」）
    else if (frag && !probs.some(p => p.startsWith(crit) && p.includes(frag))) { console.log(`[self-test] FAIL ${label}：判红了，但没有一条 ${crit} 诊断含关键片段「${frag}」（实得 ${probs.filter(p => p.startsWith(crit)).map(p => p.slice(0, 80)).join(' | ') || '无'}）`); bad++; }
    else console.log(`[self-test] OK   ${label}：判红${frag ? '，命中含「' + frag + '」的那条诊断' : ''}（${(frag ? probs.find(p => p.startsWith(crit) && p.includes(frag)) : probs[0]).slice(0, 120)}）`);
  }
  return bad ? 1 : 0;
}

function main() {
  const a = fs.readFileSync(path.join(PUB, PAGE_A), 'utf8');
  const ctx = { cat: fs.readFileSync(path.join(PUB, CATALOG), 'utf8'), app: fs.readFileSync(path.join(PUB, APP_JS), 'utf8'), status: fs.readFileSync(path.join(PUB, STATUS_JS), 'utf8') };
  if (process.argv.includes('--self-test')) return selfTest(a, ctx);
  const probs = check(a, ctx);
  probs.forEach(p => console.log('[FAIL] ' + p));
  console.log(`[shared-functions] ${PAGE_A}：⑤ 同名函数 / ⑥ catalog 标签 / ⑦ 撞名 / ⑧ 核心标签 / ⑨ 状态表标签；问题 ${probs.length}`);
  return probs.length ? 1 : 0;
}
process.exit(main());

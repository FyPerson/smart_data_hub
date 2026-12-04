#!/usr/bin/env node
/**
 * #121 C3a-3：新模型页（Model_Workbench.html；C3g 切换提交之前叫临时文件 Model_Workbench_next.html）的静态守卫（纯 node，不起服务，不碰库）。
 *
 * 读 public/Model_Workbench.html、public/assets/css/model-page.css、public/assets/js/model-page-core.js / model-page-sql.js / model-page-impl.js / model-page-fields.js / model-page-sources.js / model-page-history.js / model-page-ods.js / model-page-draft.js / model-page-steps.js / model-page-step-fields.js / model-page-step-derived.js / model-page-step-rules.js / model-page-step-save.js / model-page-step-accept.js / model-page-new.js / model-page-shell.js（读之前 CRLF 换 LF），断言 7 条（③④⑥ 对十六个 model-page-*.js 都适用；sql、impl、fields、sources、history、ods 文件是 UMD 写法，顶层仍是一条立即执行函数语句；draft、steps、四个步骤脚本、new 与 core、shell 一样是只用 window 的经典脚本）：
 *   ① 页面没有内联 <script> 块（<script> 没有 src 属性，或有 src 却带正文）、没有内联 <style> 块、没有 on[a-z]+= 属性；<main> 开标签到 </main> 之间没有元素带 style 属性（只看元素的真实属性，
 *      不看文字里出现的 style=；导航块是原样抄来的，它里面的 style= 不在此列）。① 与 ② 共用一次标签解析（标签名与属性名不分大小写；属性值认双引号、单引号、不加引号，带引号的值里可以有 >）；
 *   ② 本地脚本与样式引用的查询串必须整段恰是 ?v=auto（?v=auto?x、?v=auto&y 都判红）；本地脚本的 <script> 标签除 src 外不许带任何属性（defer / async / type 等都算）；
 *      带 src 属性却取不到值的 <script> 判红；脚本顺序是 app.js → model-script-gen.js → model-status.js → model-history.js → model-catalog-core.js → model-page-core.js → model-page-sql.js → model-page-impl.js → model-page-fields.js → model-page-sources.js → model-page-history.js → model-page-ods.js → model-page-draft.js → model-page-steps.js → model-page-step-fields.js → model-page-step-derived.js → model-page-step-rules.js → model-page-step-save.js → model-page-step-accept.js → model-page-new.js → model-page-shell.js，样式顺序是 style.css → components.css → model-page.css；
 *   ③ model-page-*.js 里不出现 innerHTML / outerHTML / insertAdjacentHTML / document.write（字符串与注释里出现也算），也不出现对 document 的计算属性访问 document[…]（不去分析方括号里是什么）；
 *   ④ （UMD 写法的补充：外层立即执行函数的第一个形参，若实参是 window / globalThis / self 或 typeof window !== 'undefined' ? window : … 这类条件表达式，该形参名同样当全局别名追踪；外层调用里作为实参传入的工厂函数，其第一个形参也一律当全局别名追踪（不靠两个形参同名），
 *      所以 model-page-sql.js 里 root.Leak = 1 / root.app = {} / root = … 与 window.Leak = 1 一样判红。）model-page-*.js 顶层只有一条立即执行函数语句（acorn 解析）；赋值目标沿成员链一路追到最左端，最左端是 window / globalThis / self 时，它下面第一个属性名必须静态可知且等于 ModelPage
 *      （window.ModelPage = … / window.ModelPage.x = … / window['ModelPage'] = … 允许；window.app.ready = … / window[name] = … 判红）。不防有意绕过：Object.assign(window, …)、Object.defineProperty(window, …)、先把 window 存进别名变量再赋值这类写法不处理；
 *   ⑤ model-page.css：每条规则的每个选择器分支（按顶层逗号拆分，跳过圆括号、方括号与引号里的逗号）都以 .mp- 开头或包含 .mp-root（后面跟空格）；选择器里不许有兄弟组合符（~ +）、
 *      :has( / :is( / :where( / :not( / :matches( / :-webkit-any( / :-moz-any( 与 :nth-*( … of … )，规则块必须闭合，规则体里不许再有 {（原生嵌套）；font-size 的取值只有 24 / 16 / 14 / 13 / 12 px（font 简写一律不许，它能夹带字号）；
 *      不出现 #94a3b8 / #9ca3af / #a0aec0（不分大小写）、gradient(、box-shadow；不出现 .u-status-badge 与 .sem-；不认识的 @ 规则判红（守卫读不进嵌套块）；
 *   ⑥ 两个脚本里以 sem- 开头的类名字面量出现次数为 0（状态类只能来自 mdcStatusClass）；唯一放行的是 ⑦ 通过的那一处声明里的三个值节点（⑦ 不通过时这三个字面量照常被 ⑥ 判红）；
 *   ⑦ 验收标记的类集中声明在 model-page-shell.js 的冻结对应表 MP_ACCEPT_CLASS：必须是 const 声明、恰好一处、初始化是 Object.freeze(对象字面量)、属性恰好是 pass / warn / fail 三个且没有重复键、
 *      值逐个等于 pass → sem-done、warn → sem-done、fail → sem-failed；core 里不声明。
 *
 * 用法：node scripts/verify-model-page-static.js [--self-test]
 * --self-test：对每一个红例，拿被测文件的内存副本做一个最小的违规改动，要求判红的判据编号集合恰好等于预期（大多数是只红那一条；⑥⑦ 联动的例子逐例写明期望集合）；
 *   绿例（写法合规但容易被误判的）要求全绿；再跑原文对照 1 次要求全绿。汇总行分别报「红例 N 个、绿例 N 个、原文对照 1 次」。变异的锚点必须在源文件里恰好出现一次。
 * 威胁模型：只防「诚实写偏」，不防故意绕过。本守卫防的是照常写代码时写偏；用字符串拼接出 innerHTML / sem- 这类写法（'inner' + 'HTML'、'se' + 'm-done'）、
 *   Object.assign(window, …)、别名变量赋值，都不在范围内。同样不在范围内（已知，照常写代码几乎不会这样写）：经 top / parent / frames 写全局属性（这三个名字太常被用作局部变量名，按名字认会误判）、经 document.defaultView 拿到全局对象再赋值、
 *   把全局对象的属性写在 for-of / for-in 的左侧、(0, window).x = … 这种逗号表达式、window.document['write'] 这种经 window 再取 document 的计算属性访问。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const PUB = path.join(__dirname, '..', 'public');
const FILES = Object.freeze({
  html: 'Model_Workbench.html',
  css: 'assets/css/model-page.css',
  core: 'assets/js/model-page-core.js',
  sql: 'assets/js/model-page-sql.js',
  impl: 'assets/js/model-page-impl.js',
  fields: 'assets/js/model-page-fields.js',
  sources: 'assets/js/model-page-sources.js',
  history: 'assets/js/model-page-history.js',
  ods: 'assets/js/model-page-ods.js',
  draft: 'assets/js/model-page-draft.js',
  steps: 'assets/js/model-page-steps.js',
  stepfields: 'assets/js/model-page-step-fields.js',
  stepderived: 'assets/js/model-page-step-derived.js',
  steprules: 'assets/js/model-page-step-rules.js',
  stepsave: 'assets/js/model-page-step-save.js',
  stepaccept: 'assets/js/model-page-step-accept.js',
  odssteps: 'assets/js/model-page-ods-steps.js',
  newpage: 'assets/js/model-page-new.js',
  shell: 'assets/js/model-page-shell.js',
});
const SCRIPT_ORDER = ['assets/js/app.js', 'assets/js/model-script-gen.js', 'assets/js/model-status.js', 'assets/js/model-history.js', 'assets/js/model-catalog-core.js', 'assets/js/model-page-core.js', 'assets/js/model-page-sql.js', 'assets/js/model-page-impl.js', 'assets/js/model-page-fields.js', 'assets/js/model-page-sources.js', 'assets/js/model-page-history.js', 'assets/js/model-page-ods.js', 'assets/js/model-page-draft.js', 'assets/js/model-page-steps.js', 'assets/js/model-page-step-fields.js', 'assets/js/model-page-step-derived.js', 'assets/js/model-page-step-rules.js', 'assets/js/model-page-step-save.js', 'assets/js/model-page-step-accept.js', 'assets/js/model-page-ods-steps.js', 'assets/js/model-page-new.js', 'assets/js/model-page-shell.js'];
const STYLE_ORDER = ['assets/css/style.css', 'assets/css/components.css', 'assets/css/model-page.css'];
const FONT_SIZES = ['24px', '16px', '14px', '13px', '12px'];
const ACCEPT_TABLE = Object.freeze({ pass: 'sem-done', warn: 'sem-done', fail: 'sem-failed' });
// 注释换成等长空白（保留换行），这样后面算出的行号就是原文的行号
const blankHtmlComments = (t) => t.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
const stripCssComments = (t) => t.replace(/\/\*[\s\S]*?\*\//g, '');
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;

// ---------------------------------------------------------------- HTML 标签解析（① 与 ② 共用）
/**
 * 把 HTML 切成标签列表：{ name（小写）, closing, attrs: [{ name（小写）, value }], index, end, body }。
 * 属性值认双引号、单引号、不加引号；带引号的值里可以有 >；没有值的属性 value 为 null（`src=` 后面什么都没有也是 null）。
 * <script> / <style> 的正文整段跳过（不当标签解析），放进 body。
 */
function parseTags(h) {
  const tags = [];
  const re = /<(\/?)([a-zA-Z][a-zA-Z0-9-]*)/g;
  let m;
  while ((m = re.exec(h))) {
    const len = h.length;
    let i = re.lastIndex;
    const attrs = [];
    for (;;) {
      while (i < len && /\s/.test(h[i])) i++;
      if (i >= len) break;
      if (h[i] === '>') { i++; break; }
      if (h[i] === '/') { i++; continue; }
      const s = i;
      while (i < len && !/[\s=>/]/.test(h[i])) i++;
      if (i === s) { i++; continue; }   // 以 = 开头之类的怪写法：跳过一个字符，保证向前走
      const name = h.slice(s, i).toLowerCase();
      while (i < len && /\s/.test(h[i])) i++;
      let value = null;
      if (h[i] === '=') {
        i++;
        while (i < len && /\s/.test(h[i])) i++;
        if (h[i] === '"' || h[i] === "'") {
          const q = h[i];
          const e = h.indexOf(q, i + 1);
          if (e < 0) { value = h.slice(i + 1); i = len; } else { value = h.slice(i + 1, e); i = e + 1; }
        } else {
          const s2 = i;
          while (i < len && !/[\s>]/.test(h[i])) i++;
          value = i > s2 ? h.slice(s2, i) : null;
        }
      }
      attrs.push({ name, value });
    }
    const tag = { name: m[2].toLowerCase(), closing: m[1] === '/', attrs, index: m.index, end: i, body: '' };
    tags.push(tag);
    re.lastIndex = i;
    if (!tag.closing && (tag.name === 'script' || tag.name === 'style')) {
      const close = new RegExp('</' + tag.name, 'gi');
      close.lastIndex = i;
      const c = close.exec(h);
      tag.body = h.slice(i, c ? c.index : len);
      re.lastIndex = c ? c.index : len;
    }
  }
  return tags;
}
const attrOf = (tag, name) => tag.attrs.find((a) => a.name === name);

// ---------------------------------------------------------------- AST 工具
function parseJs(src) {
  try { return { ok: true, ast: acorn.parse(src, { ecmaVersion: 2022, sourceType: 'script', locations: true }) }; } catch (e) { return { ok: false, error: e.message }; }
}
function walk(node, fn) {
  if (!node || typeof node.type !== 'string') return;
  fn(node);
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const v = node[key];
    if (Array.isArray(v)) v.forEach((x) => walk(x, fn));
    else if (v && typeof v.type === 'string') walk(v, fn);
  }
}
/** 赋值目标里所有的「成员表达式」（含解构模式里的）。 */
function memberTargets(target, out) {
  if (!target) return out;
  if (target.type === 'MemberExpression') out.push(target);
  else if (target.type === 'ObjectPattern') target.properties.forEach((p) => memberTargets(p.type === 'RestElement' ? p.argument : p.value, out));
  else if (target.type === 'ArrayPattern') target.elements.forEach((e) => memberTargets(e, out));
  else if (target.type === 'AssignmentPattern') memberTargets(target.left, out);
  else if (target.type === 'RestElement') memberTargets(target.argument, out);
  return out;
}
const isStrLit = (n) => n.type === 'Literal' && typeof n.value === 'string';
const SEM_RE = /(^|\s)sem-/;
// ④ 里「全局对象」的三种写法同等对待
// 不收 top / parent / frames：它们也是极常见的局部变量名（function f(parent) { parent.textContent = … }），按名字认会误判正常的 DOM 写法。
// self 保留：它是标准的全局对象别名；代价是这两个页面脚本里不能把局部变量起名叫 self（const self = this 这种写法在这里用不着，真要用就换个名字）
const GLOBAL_NAMES = ['window', 'globalThis', 'self'];
/** 成员链沿 .object 一路追到最左端：返回 { root, first }，first 是最靠近根的那一个成员表达式（root 之下的第一个属性）。 */
function chainRoot(member) {
  let node = member, first = member;
  while (node.type === 'MemberExpression') { first = node; node = node.object; }
  return { root: node, first };
}
/** 成员表达式的属性名：静态可知（标识符属性、字符串字面量下标）才返回字符串，否则 null。 */
function staticProp(m) {
  if (!m.computed) return m.property.type === 'Identifier' ? m.property.name : null;
  return isStrLit(m.property) ? m.property.value : null;
}

// ---------------------------------------------------------------- 各判据
function checkHtml(html) {
  const probs = [];
  const h = blankHtmlComments(html);
  const tags = parseTags(h);
  const opens = tags.filter((t) => !t.closing);
  // ① 内联 script / style / on*= / main 内 style=
  for (const t of opens) {
    if (t.name === 'script') {
      const src = attrOf(t, 'src');
      if (!src || t.body.trim() !== '') probs.push({ c: 1, msg: `页面里有内联 <script> 块（第 ${lineOf(h, t.index)} 行）：脚本必须放 assets/js/ 下的文件` });
    }
    if (t.name === 'style') probs.push({ c: 1, msg: `页面里有内联 <style> 块（第 ${lineOf(h, t.index)} 行）：样式必须放 assets/css/model-page.css` });
    for (const a of t.attrs) if (/^on[a-z]+$/.test(a.name)) probs.push({ c: 1, msg: `页面里有事件属性 ${a.name}=（第 ${lineOf(h, t.index)} 行）：事件一律在脚本里 addEventListener` });
  }
  const mainOpen = opens.find((t) => t.name === 'main');
  const mainClose = mainOpen ? tags.find((t) => t.closing && t.name === 'main' && t.index > mainOpen.index) : null;
  if (!mainOpen || !mainClose) probs.push({ c: 1, msg: '找不到 <main … </main>' });
  else {
    for (const t of opens) {
      if (t.index >= mainOpen.index && t.index < mainClose.index && attrOf(t, 'style')) probs.push({ c: 1, msg: `<main> 以内有元素带 style 属性（第 ${lineOf(h, t.index)} 行）：样式写进 model-page.css` });
    }
  }
  // ② 引用
  const local = (u) => !/^(?:[a-z][a-z0-9+.-]*:|\/\/)/i.test(u);
  const scripts = [];
  for (const t of opens.filter((x) => x.name === 'script')) {
    const src = attrOf(t, 'src');
    if (!src) continue;   // 内联块由 ① 报
    if (src.value === null) { probs.push({ c: 2, msg: `<script> 带 src 属性却取不到值（第 ${lineOf(h, t.index)} 行）：写成 src="assets/js/…?v=auto"` }); continue; }
    if (!local(src.value)) continue;
    scripts.push({ tag: t, url: src.value });
    const extra = t.attrs.filter((a) => a.name !== 'src').map((a) => a.name);
    if (extra.length) probs.push({ c: 2, msg: `本地脚本 ${src.value} 的 <script> 标签除 src 外不许带属性（实得 ${extra.join('、')}；第 ${lineOf(h, t.index)} 行）` });
  }
  const styles = [];
  for (const t of opens.filter((x) => x.name === 'link')) {
    const rel = attrOf(t, 'rel');
    if (!rel || !(rel.value || '').toLowerCase().split(/\s+/).includes('stylesheet')) continue;
    const href = attrOf(t, 'href');
    if (href && href.value !== null && local(href.value)) styles.push({ tag: t, url: href.value });
  }
  for (const r of [...scripts, ...styles]) {
    const qi = r.url.indexOf('?');
    const q = qi < 0 ? null : r.url.slice(qi + 1);
    if (q !== 'v=auto') probs.push({ c: 2, msg: `本地引用 ${r.url} 的查询串必须整段恰为 ?v=auto（缓存串由服务端按内容指纹注入，不手写）` });
  }
  const bare = (r) => r.url.split('?')[0].replace(/^\.\//, '').replace(/^\//, '');
  const sOrder = scripts.map(bare), cOrder = styles.map(bare);
  if (sOrder.join('|') !== SCRIPT_ORDER.join('|')) probs.push({ c: 2, msg: `脚本顺序应是 ${SCRIPT_ORDER.join(' → ')}，实得 ${sOrder.join(' → ') || '（无）'}` });
  if (cOrder.join('|') !== STYLE_ORDER.join('|')) probs.push({ c: 2, msg: `样式顺序应是 ${STYLE_ORDER.join(' → ')}，实得 ${cOrder.join(' → ') || '（无）'}` });
  return probs;
}

/** 按顶层逗号拆选择器：圆括号、方括号与引号里的逗号不算。 */
function splitSelectors(head) {
  const out = [];
  let paren = 0, bracket = 0, quote = null, cur = '';
  for (const ch of head) {
    if (quote) { if (ch === quote) quote = null; cur += ch; continue; }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === '(') paren++; else if (ch === ')') paren--; else if (ch === '[') bracket++; else if (ch === ']') bracket--;
    if (ch === ',' && paren === 0 && bracket === 0) { out.push(cur.trim()); cur = ''; } else cur += ch;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

function checkCss(css) {
  const probs = [];
  const text = stripCssComments(css);
  for (const re of [/#94a3b8/i, /#9ca3af/i, /#a0aec0/i]) if (re.test(text)) probs.push({ c: 5, msg: `出现了不许用的灰色 ${re.source.replace(/\\/g, '')}（可读文字不用它）` });
  if (/gradient\(/i.test(text)) probs.push({ c: 5, msg: '出现 gradient(：页面不用渐变' });
  if (/box-shadow/i.test(text)) probs.push({ c: 5, msg: '出现 box-shadow：静止不用阴影（浮层类需要阴影时再来改守卫）' });
  if (/\.u-status-badge/.test(text)) probs.push({ c: 5, msg: '出现 .u-status-badge：状态徽章的样式只在共享层，页面样式里不许定义它' });
  if (/\.sem-/.test(text)) probs.push({ c: 5, msg: '出现 .sem-：语义层样式只在共享层' });
  // 规则解析：selector { decls }；@ 规则只认 @media / @supports 并递归，其余判红（守卫读不进）；规则块没闭合判红
  const rules = [];
  const parse = (s) => {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf('{', i);
      if (open < 0) { if (s.slice(i).trim()) probs.push({ c: 5, msg: `样式文件末尾有解析不了的内容：${s.slice(i).trim().slice(0, 40)}` }); return; }
      const head = s.slice(i, open).trim();
      if (head.includes('}')) probs.push({ c: 5, msg: `规则前有多余的 }：${head.slice(0, 40)}` });
      let depth = 1, j = open + 1;
      while (j < s.length && depth > 0) { if (s[j] === '{') depth++; else if (s[j] === '}') depth--; j++; }
      if (depth > 0) { probs.push({ c: 5, msg: `规则块没有闭合（缺 }）：${head.slice(0, 40)}` }); return; }
      const body = s.slice(open + 1, j - 1);
      if (head.startsWith('@')) {
        if (/^@(media|supports)\b/.test(head)) parse(body); else probs.push({ c: 5, msg: `不认识的 @ 规则 ${head.slice(0, 40)}：守卫读不进它的内容，要么拆成顶层规则要么先改守卫` });
      } else rules.push({ head, body });
      i = j;
    }
  };
  parse(text);
  for (const r of rules) {
    for (const sel of splitSelectors(r.head)) {
      if (!(sel.startsWith('.mp-') || sel.includes('.mp-root '))) probs.push({ c: 5, msg: `选择器「${sel.slice(0, 60)}」不以 .mp- 开头，也不包含 .mp-root（通用类名会与 style.css / components.css 互相覆盖）` });
      // :is( / :where( / :not( / :has( 一律判红：它们里面的分支与后代方向不在这里分析
      const fn = sel.match(/:(is|where|not|has|matches|-webkit-any|-moz-any)\(/i);
      if (fn) probs.push({ c: 5, msg: `选择器「${sel.slice(0, 60)}」里有 :${fn[1].toLowerCase()}(：页面样式里不用它（改写成直接的类选择器 / :enabled 之类）` });
      // :nth-child(… of 选择器列表) 同理一律判红：of 后面的列表里可以写出作用到 .mp-root 之外的分支
      if (/:nth-[a-z-]+\([^)]*\sof\b/i.test(sel)) probs.push({ c: 5, msg: `选择器「${sel.slice(0, 60)}」里的 :nth-*( … of … )：页面样式里不用带 of 的写法` });
      // 兄弟组合符（~ +）：选择器可能借它作用到 .mp-root 之外的元素。属性选择器里的 ~= 和 :nth-*(2n+1) 里的 + 不是组合符，先抠掉
      const bare = sel.replace(/\[[^\]]*\]/g, '').replace(/:nth-[a-z-]+\([^)]*\)/gi, '');
      if (/[~+]/.test(bare)) probs.push({ c: 5, msg: `选择器「${sel.slice(0, 60)}」里有兄弟组合符（~ 或 +）：改写成后代选择器，或把效果放到元素自己的规则上（例如 :first-child 去掉首项的分隔线）` });
    }
    if (r.body.includes('{')) probs.push({ c: 5, msg: `规则 ${r.head.slice(0, 40)} 的规则体里还有 {（原生 CSS 嵌套）：守卫读不进它，拆成顶层规则` });
    for (const d of r.body.split(';')) {
      const k = d.split(':')[0].trim().toLowerCase();
      const v = d.slice(d.indexOf(':') + 1).trim().toLowerCase();
      if (k === 'font-size' && !FONT_SIZES.includes(v)) probs.push({ c: 5, msg: `font-size 取值「${v}」不在 ${FONT_SIZES.join(' / ')} 内（规则 ${r.head.slice(0, 40)}）` });
      if (k === 'font') probs.push({ c: 5, msg: `用了 font 简写（规则 ${r.head.slice(0, 40)}）：它能夹带字号，改成分开写 font-family / font-size / font-weight` });
    }
  }
  return probs;
}

/** 在一个脚本里找 MP_ACCEPT_CLASS 的声明：[{ declarator, kind }]（按 VariableDeclaration 节点找，带上 const / let / var）。 */
function acceptDecls(ast) {
  const out = [];
  walk(ast, (n) => {
    if (n.type !== 'VariableDeclaration') return;
    for (const d of n.declarations) if (d.id && d.id.type === 'Identifier' && d.id.name === 'MP_ACCEPT_CLASS') out.push({ declarator: d, kind: n.kind });
  });
  return out;
}
/** ⑦ 对一处声明按属性节点核对：返回 { ok, msg, valueNodes }。 */
function checkAcceptDecl(decl) {
  if (decl.kind !== 'const') return { ok: false, msg: `MP_ACCEPT_CLASS 必须用 const 声明，实得 ${decl.kind}` };
  const init = decl.declarator.init;
  if (!init || init.type !== 'CallExpression' || !init.callee || init.callee.type !== 'MemberExpression' || init.callee.computed
    || init.callee.object.type !== 'Identifier' || init.callee.object.name !== 'Object' || init.callee.property.name !== 'freeze'
    || init.arguments.length !== 1 || init.arguments[0].type !== 'ObjectExpression') return { ok: false, msg: 'MP_ACCEPT_CLASS 必须是 Object.freeze(对象字面量)' };
  const props = init.arguments[0].properties;
  const keys = [];
  for (const p of props) {
    if (p.type !== 'Property' || p.computed || p.kind !== 'init' || p.method || p.shorthand) return { ok: false, msg: 'MP_ACCEPT_CLASS 的每个属性必须是「键: 字符串字面量」' };
    if (!isStrLit(p.value)) return { ok: false, msg: 'MP_ACCEPT_CLASS 的值必须全是字符串字面量' };
    keys.push(p.key.type === 'Identifier' ? p.key.name : String(p.key.value));
  }
  const want = Object.keys(ACCEPT_TABLE).sort();
  if (keys.length !== want.length || [...keys].sort().join(',') !== want.join(',')) return { ok: false, msg: `MP_ACCEPT_CLASS 的属性应恰好是 ${want.join('、')} 三个且没有重复键，实得 ${keys.join('、') || '（空）'}` };
  for (let i = 0; i < props.length; i++) {
    if (props[i].value.value !== ACCEPT_TABLE[keys[i]]) return { ok: false, msg: `MP_ACCEPT_CLASS 的 ${keys[i]} 应是 ${ACCEPT_TABLE[keys[i]]}，实得 ${props[i].value.value}` };
  }
  return { ok: true, valueNodes: props.map((p) => p.value) };
}

function checkJs(name, src, isShell) {
  const probs = [];
  // ③ 禁用词（字符串与注释里也算）
  for (const m of src.matchAll(/innerHTML|outerHTML|insertAdjacentHTML|document\s*\.\s*write/g)) probs.push({ c: 3, msg: `${name} 第 ${lineOf(src, m.index)} 行出现 ${m[0].replace(/\s+/g, '')}：这几个词在 model-page-*.js 里不该有任何出现（DOM 一律 createElement + textContent）` });
  const parsed = parseJs(src);
  if (!parsed.ok) { probs.push({ c: 4, msg: `${name} 解析失败：${parsed.error}` }); return probs; }
  const ast = parsed.ast;
  // ③ 对 document 的计算属性访问（document['write'] 之类）一律判红
  walk(ast, (n) => {
    if (n.type === 'MemberExpression' && n.computed && n.object.type === 'Identifier' && n.object.name === 'document') probs.push({ c: 3, msg: `${name} 第 ${n.loc.start.line} 行有 document[…] 这种计算属性访问：一律不许（直接写 document.xxx）` });
  });
  // ④ 顶层只有一条立即执行函数语句；赋值目标沿成员链追到最左端，是 window / globalThis / self 时第一个属性名只能是 ModelPage。
  //    不防有意绕过：Object.assign(window, …)、Object.defineProperty(window, …)、先把 window 存进别名变量再赋值这类写法不处理
  const body = ast.body;
  const isIife = body.length === 1 && body[0].type === 'ExpressionStatement' && body[0].expression.type === 'CallExpression'
    && ['FunctionExpression', 'ArrowFunctionExpression'].includes(body[0].expression.callee.type);
  if (!isIife) probs.push({ c: 4, msg: `${name} 顶层应恰好是一条立即执行函数语句，实得 ${body.length} 条（${body.map((s) => s.type).join('、') || '空'}）` });
  // UMD 写法：外层立即执行函数的第一个形参接的是全局对象（实参是 window / globalThis / self，或 typeof window !== 'undefined' ? window : … 这类条件表达式），
  // 它在函数里就是全局别名，和 window 一样追踪（形参名取自代码，不写死 root）
  const aliases = new Set(GLOBAL_NAMES);
  if (isIife) {
    const call = body[0].expression, p0 = call.callee.params[0], a0 = call.arguments[0];
    const isGlobalRef = (e) => !!e && ((e.type === 'Identifier' && GLOBAL_NAMES.includes(e.name)) || (e.type === 'ConditionalExpression' && (isGlobalRef(e.consequent) || isGlobalRef(e.alternate))));
    if (p0 && p0.type === 'Identifier' && isGlobalRef(a0)) aliases.add(p0.name);
    // 工厂函数（外层调用里作为实参传入的函数）的第一个形参同样当全局别名：UMD 里外层把全局对象经 factory(root) 传进去，
    // 只追外层形参的话，两个形参改成不同的名字（例如工厂形参叫 g）时 g.Leak = 1 会漏掉（C3b-2 预筛复看 LOW-1）。
    // 按位置一律追踪，不去证明「外层确实把全局对象传给了工厂」：宁可多追（误红方向）也不靠两个形参碰巧同名
    for (const a of call.arguments) {
      if (a && ['FunctionExpression', 'ArrowFunctionExpression'].includes(a.type) && a.params[0] && a.params[0].type === 'Identifier') aliases.add(a.params[0].name);
    }
  }
  walk(ast, (n) => {
    const targets = [];
    if (n.type === 'AssignmentExpression') memberTargets(n.left, targets);
    else if (n.type === 'UpdateExpression') memberTargets(n.argument, targets);
    for (const t of targets) {
      const { root, first } = chainRoot(t);
      if (root.type === 'Identifier' && aliases.has(root.name)) {
        const prop = staticProp(first);
        if (prop !== 'ModelPage') probs.push({ c: 4, msg: `${name} 第 ${t.loc.start.line} 行对 ${root.name}.${prop === null ? '[…]' : prop} 往下的属性赋值：这个文件只许往 window.ModelPage 上挂东西` });
      }
    }
    if (n.type === 'AssignmentExpression' && n.left.type === 'Identifier' && aliases.has(n.left.name)) probs.push({ c: 4, msg: `${name} 第 ${n.loc.start.line} 行给 ${n.left.name} 本身赋值` });
  });
  // ⑥⑦ sem- 字面量（只放行 shell 里通过 ⑦ 的那一处 MP_ACCEPT_CLASS 声明的三个值节点）
  const decls = acceptDecls(ast);
  const exempt = new Set();
  if (isShell) {
    if (decls.length !== 1) probs.push({ c: 7, msg: `${name} 里 MP_ACCEPT_CLASS 应恰好声明 1 处，实得 ${decls.length}` });
    for (const d of decls) {
      const res = checkAcceptDecl(d);
      if (!res.ok) probs.push({ c: 7, msg: `${name}：${res.msg}` });
      else if (decls.length === 1) res.valueNodes.forEach((x) => exempt.add(x));
    }
  } else if (decls.length) probs.push({ c: 7, msg: `${name} 里不许声明 MP_ACCEPT_CLASS（验收标记的类只在 model-page-shell.js 声明一处）` });
  const bad = [];
  walk(ast, (n) => {
    if (exempt.has(n)) return;
    if (isStrLit(n) && SEM_RE.test(n.value)) bad.push({ line: n.loc.start.line, v: n.value });
    if (n.type === 'TemplateElement' && SEM_RE.test(n.value.cooked === null ? n.value.raw : n.value.cooked)) bad.push({ line: n.loc.start.line, v: n.value.raw });
  });
  for (const b of bad) probs.push({ c: 6, msg: `${name} 第 ${b.line} 行有以 sem- 开头的类名字面量「${b.v.slice(0, 30)}」：状态类只能来自 mdcStatusClass(…)，验收标记的类只能来自 MP_ACCEPT_CLASS` });
  return probs;
}

function checkAll(f) {
  return [...checkHtml(f.html), ...checkCss(f.css), ...checkJs('model-page-core.js', f.core, false), ...checkJs('model-page-sql.js', f.sql, false), ...checkJs('model-page-impl.js', f.impl, false), ...checkJs('model-page-fields.js', f.fields, false), ...checkJs('model-page-sources.js', f.sources, false), ...checkJs('model-page-history.js', f.history, false), ...checkJs('model-page-ods.js', f.ods, false), ...checkJs('model-page-draft.js', f.draft, false), ...checkJs('model-page-steps.js', f.steps, false), ...checkJs('model-page-step-fields.js', f.stepfields, false), ...checkJs('model-page-step-derived.js', f.stepderived, false), ...checkJs('model-page-step-rules.js', f.steprules, false), ...checkJs('model-page-step-save.js', f.stepsave, false), ...checkJs('model-page-step-accept.js', f.stepaccept, false), ...checkJs('model-page-ods-steps.js', f.odssteps, false), ...checkJs('model-page-new.js', f.newpage, false), ...checkJs('model-page-shell.js', f.shell, true)];
}

// ---------------------------------------------------------------- 自检
function selfTest(orig) {
  const base = checkAll(orig);
  if (base.length) { console.log('[self-test] 对照组（未变异）应全绿，实得：\n  ' + base.map((p) => `[${p.c}] ${p.msg}`).join('\n  ')); return 1; }
  console.log('[self-test] 对照组（未变异）全绿');
  const MAIN = '<main class="mp-root" data-mp="root">';
  const APP = '<script src="assets/js/app.js?v=auto"></script>';
  // 新建页脚本标签连同它前面的注释（steps 标签之后、外壳标签之前的那一段）：从页面原文里取，不写死注释文字（只改注释不会让顺序自检在锚点阶段失败）
  const SFTAG = '    <script src="assets/js/model-page-step-fields.js?v=auto"></script>\n';   // 第 3 步脚本标签：紧跟在 steps 标签之后（#121 C3e-1a）
  const DVTAG = '    <script src="assets/js/model-page-step-derived.js?v=auto"></script>\n';   // 派生口径脚本标签：紧跟在第 3 步脚本标签之后（#121 C3e-1b；仍在下面 NEWTAG 捕获的那一段里）
  const newTagMatch = orig.html.match(/model-page-steps\.js\?v=auto"><\/script>\n {4}<script src="assets\/js\/model-page-step-fields\.js\?v=auto"><\/script>\n([\s\S]*?)(?= {4}<script src="assets\/js\/model-page-shell\.js)/);
  if (!newTagMatch || !newTagMatch[1].includes('model-page-new.js?v=auto')) { console.log('[self-test] FAIL 页面里 steps 标签、第 3 步标签与外壳标签之间找不到新建页脚本标签'); return 1; }
  const NEWTAG = newTagMatch[1];
  // 脚本顺序红例的预期诊断（判据 ②：脚本顺序应是 SCRIPT_ORDER，实得 ……）：由 SCRIPT_ORDER 推出，不手抄
  const JS = (n) => 'assets/js/model-page-' + n + '.js';
  const iDraft = SCRIPT_ORDER.indexOf(JS('draft'));
  const orderMsg = (actual) => `脚本顺序应是 ${SCRIPT_ORDER.join(' → ')}，实得 ${actual.join(' → ')}`;
  const MSG_DRAFT_STEPS_AFTER_SHELL = orderMsg([...SCRIPT_ORDER.slice(0, iDraft), JS('step-fields'), JS('step-derived'), JS('step-rules'), JS('step-save'), JS('step-accept'), JS('ods-steps'), JS('new'), JS('shell'), JS('draft'), JS('steps')]);   // 草稿与第 1 步脚本移到外壳之后：第 3 步、派生口径、取数规则与新建页脚本跑到这两个依赖之前、外壳之前
  const MSG_NEW_BEFORE_DRAFT = orderMsg([...SCRIPT_ORDER.slice(0, iDraft), JS('new'), JS('draft'), JS('steps'), JS('step-fields'), JS('step-derived'), JS('step-rules'), JS('step-save'), JS('step-accept'), JS('ods-steps'), JS('shell')]);   // 新建页脚本移到草稿脚本之前（只移动新建页标签，第 3 步、派生口径与取数规则标签留在原处）
  const MSG_SF_BEFORE_DRAFT = orderMsg([...SCRIPT_ORDER.slice(0, iDraft), JS('step-fields'), JS('draft'), JS('steps'), JS('step-derived'), JS('step-rules'), JS('step-save'), JS('step-accept'), JS('ods-steps'), JS('new'), JS('shell')]);   // 第 3 步脚本移到草稿脚本之前
  const MSG_SF_AFTER_SHELL = orderMsg([...SCRIPT_ORDER.slice(0, SCRIPT_ORDER.indexOf(JS('step-fields'))), JS('step-derived'), JS('step-rules'), JS('step-save'), JS('step-accept'), JS('ods-steps'), JS('new'), JS('shell'), JS('step-fields')]);   // 第 3 步脚本移到外壳之后
  const ODSTAG = '    <script src="assets/js/model-page-ods.js?v=auto"></script>\n';   // ODS 页签脚本标签：紧跟在变更历史脚本标签之后、草稿脚本标签之前（#121 C4d；不在 steps 与第 3 步标签之间，不影响上面 NEWTAG 的捕获）
  const RLTAG = '    <script src="assets/js/model-page-step-rules.js?v=auto"></script>\n';   // 取数规则脚本标签：紧跟在派生口径脚本标签之后（#121 C3e-2；仍在 NEWTAG 捕获的那一段里）
  const SVTAG = '    <script src="assets/js/model-page-step-save.js?v=auto"></script>\n';   // 检查与保存脚本标签：紧跟在取数规则脚本标签之后（#121 C3f-1；仍在 NEWTAG 捕获的那一段里）
  const ACTAG = '    <script src="assets/js/model-page-step-accept.js?v=auto"></script>\n';   // 验收上线脚本标签：紧跟在检查与保存脚本标签之后（#121 C3f-2b；仍在 NEWTAG 捕获的那一段里）
  const OSTAG = '    <script src="assets/js/model-page-ods-steps.js?v=auto"></script>\n';   // ODS 开发步骤脚本标签：紧跟在验收上线脚本标签之后、新建页之前（#121 C4e；它前面有一行注释，所以与 ACTAG 之间隔着注释，不能用 ACTAG + OSTAG 拼；仍在 NEWTAG 捕获的那一段里）
  const SHELL_ACCEPT ="const MP_ACCEPT_CLASS = Object.freeze({ pass: 'sem-done', warn: 'sem-done', fail: 'sem-failed' });";
  // 每条：[标签, 文件键, 锚点, 替换成, 预期]；预期 = 判红的判据编号数组（恰好等于这个集合）；null = 绿例（应全绿）。
  // 锚点必须在文件里恰好出现一次（0 次或多次都是自检失败）。锚点为 null 表示追加到文件末尾
  const muts = [
    ['① 页面末尾加内联 <script> 块', 'html', '</body>', '<script>var a = 1;</script></body>', [1]],
    ['① 页头加内联 <style> 块', 'html', '</head>', '<style>.x{color:red}</style></head>', [1]],
    ['① <main> 标签上加 onclick 属性', 'html', MAIN, '<main class="mp-root" data-mp="root" onclick="x()">', [1]],
    ['① <main> 以内的元素带 style= 属性', 'html', MAIN, MAIN + '<div style="color:red"></div>', [1]],
    ['① <main> 标签上加大写开头的 onClick 属性', 'html', MAIN, '<main class="mp-root" data-mp="root" onClick="x()">', [1]],
    ['① <main> 标签上加全大写的 ONCLICK 属性', 'html', MAIN, '<main class="mp-root" data-mp="root" ONCLICK="x()">', [1]],
    ['① 属性值里含 > 之后再跟 onclick 属性', 'html', MAIN, '<main class="mp-root" data-mp="root" title="a>b" onclick="x()">', [1]],
    ['① <main> 里一个元素带大写 STYLE= 属性', 'html', MAIN, MAIN + '<div STYLE="color:red"></div>', [1]],
    ['① 绿例：大写 SRC 的外链脚本（有 src，不是内联块）', 'html', '</body>', '<script SRC="https://example.com/x.js"></script></body>', null],
    ['① 绿例：<main> 里一段文字包含 style=（不是元素属性）', 'html', MAIN, MAIN + '说明里写 style=x 的文字', null],
    ['① 绿例：</MAIN> 大写的闭合标签也认', 'html', '</main>', '</MAIN>', null],
    ['② 多加一个单引号写法的脚本（取值不带 ?v=auto）', 'html', '</body>', "<script src='assets/js/extra.js'></script></body>", [2]],
    ['② 多加一个不加引号写法的脚本（带 ?v=auto，只有顺序检查能抓到）', 'html', '</body>', '<script src=assets/js/extra.js?v=auto></script></body>', [2]],
    ['② 多加一个带 src= 却取不到值的脚本', 'html', '</body>', '<script src=></script></body>', [2]],
    ['② 位置不变，给 app.js 的标签加 defer', 'html', APP, '<script defer src="assets/js/app.js?v=auto"></script>', [2]],
    // 下面两个绿例证明解析器真的认单引号与不加引号的 src（上面两个「多加一个脚本」的红例不管认没认对都会因顺序或查询串而红，证明不了这一点）
    ['② 绿例：app.js 的标签改成单引号写法，仍被认成同一个脚本', 'html', APP, "<script src='assets/js/app.js?v=auto'></script>", null],
    ['② 绿例：app.js 的标签改成不加引号的写法，仍被认成同一个脚本', 'html', APP, '<script src=assets/js/app.js?v=auto></script>', null],
    ['② 核心脚本引用的查询串是 ?v=auto?x', 'html', 'assets/js/model-page-core.js?v=auto', 'assets/js/model-page-core.js?v=auto?x', [2]],
    ['② 核心脚本引用的查询串是 ?v=auto&y', 'html', 'assets/js/model-page-core.js?v=auto', 'assets/js/model-page-core.js?v=auto&y', [2]],
    ['② 核心脚本引用的 ?v=auto 换成别的值', 'html', 'assets/js/model-page-core.js?v=auto', 'assets/js/model-page-core.js?v=1', [2]],
    ['② components.css 引用去掉 ?v=auto', 'html', 'assets/css/components.css?v=auto', 'assets/css/components.css', [2]],
    ['② 两个页面脚本顺序对调（核心脚本与页签模块）', 'html', '    <script src="assets/js/model-page-core.js?v=auto"></script>\n    <script src="assets/js/model-page-sql.js?v=auto"></script>', '    <script src="assets/js/model-page-sql.js?v=auto"></script>\n    <script src="assets/js/model-page-core.js?v=auto"></script>', [2]],
    ['② 页签模块脚本放到外壳脚本之后', 'html', '    <script src="assets/js/model-page-fields.js?v=auto"></script>\n    <script src="assets/js/model-page-sources.js?v=auto"></script>\n    <script src="assets/js/model-page-history.js?v=auto"></script>\n' + ODSTAG + '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n' + SFTAG + NEWTAG + '    <script src="assets/js/model-page-shell.js?v=auto"></script>', '    <script src="assets/js/model-page-fields.js?v=auto"></script>\n    <script src="assets/js/model-page-sources.js?v=auto"></script>\n' + ODSTAG + '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n' + SFTAG + NEWTAG + '    <script src="assets/js/model-page-shell.js?v=auto"></script>\n    <script src="assets/js/model-page-history.js?v=auto"></script>', [2]],
    ['② 去掉 ODS 页签脚本的引用', 'html', ODSTAG, '', [2]],
    ['② ODS 页签脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-ods.js?v=auto', 'assets/js/model-page-ods.js?v=1', [2]],
    ['② ODS 页签脚本放到来源关联脚本之前（页面规定的加载顺序；它加载时依赖的是 core 的 registerCleanup，ModelPage.sources 是调用时才取用）', 'html', '    <script src="assets/js/model-page-sources.js?v=auto"></script>\n    <script src="assets/js/model-page-history.js?v=auto"></script>\n' + ODSTAG, ODSTAG + '    <script src="assets/js/model-page-sources.js?v=auto"></script>\n    <script src="assets/js/model-page-history.js?v=auto"></script>\n', [2]],
    ['② 去掉草稿脚本的引用', 'html', '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n', '', [2]],
    ['② 草稿脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-draft.js?v=auto', 'assets/js/model-page-draft.js?v=1', [2]],
    ['② 去掉第 1 步脚本的引用', 'html', '    <script src="assets/js/model-page-steps.js?v=auto"></script>\n', '', [2]],
    ['② 第 1 步脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-steps.js?v=auto', 'assets/js/model-page-steps.js?v=1', [2]],
    ['② 第 1 步脚本放到草稿脚本之前（它启动时要取用 ModelPage.draft）', 'html', '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>', '    <script src="assets/js/model-page-steps.js?v=auto"></script>\n    <script src="assets/js/model-page-draft.js?v=auto"></script>', [2]],
    ['② 草稿与第 1 步脚本放到外壳脚本之后（只移动这两个标签，新建页脚本留在外壳之前）', 'html', '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n' + SFTAG + NEWTAG + '    <script src="assets/js/model-page-shell.js?v=auto"></script>', SFTAG + NEWTAG + '    <script src="assets/js/model-page-shell.js?v=auto"></script>\n    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>', [2], MSG_DRAFT_STEPS_AFTER_SHELL],
    ['② 去掉变更历史脚本的引用', 'html', '    <script src="assets/js/model-page-history.js?v=auto"></script>\n', '', [2]],
    ['② 变更历史脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-history.js?v=auto', 'assets/js/model-page-history.js?v=1', [2]],
    ['② 去掉变更记录操作脚本（model-history.js）的引用', 'html', '    <script src="assets/js/model-history.js?v=auto"></script>\n', '', [2]],
    ['② 变更记录操作脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-history.js?v=auto', 'assets/js/model-history.js?v=1', [2]],
    ['② 去掉来源关联脚本的引用', 'html', '    <script src="assets/js/model-page-sources.js?v=auto"></script>\n', '', [2]],
    ['② 来源关联脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-sources.js?v=auto', 'assets/js/model-page-sources.js?v=1', [2]],
    ['② 去掉目录页核心脚本（实现对象徽章的文案表）的引用', 'html', '    <script src="assets/js/model-catalog-core.js?v=auto"></script>\n', '', [2]],
    ['② 目录页核心脚本放到页面核心脚本之后', 'html', '    <script src="assets/js/model-catalog-core.js?v=auto"></script>\n    <script src="assets/js/model-page-core.js?v=auto"></script>', '    <script src="assets/js/model-page-core.js?v=auto"></script>\n    <script src="assets/js/model-catalog-core.js?v=auto"></script>', [2]],
    ['② 字段口径脚本放到「完整 SQL」脚本之前（它启动时要取用 ModelPage.sql）', 'html', '    <script src="assets/js/model-page-sql.js?v=auto"></script>\n    <!-- 登记实现（custom）没有版本包时，「完整 SQL」页签按实现对象分别展示登记源码：由 model-page-sql.js 在渲染时调用（#121 C3c-3） -->\n    <script src="assets/js/model-page-impl.js?v=auto"></script>\n    <script src="assets/js/model-page-fields.js?v=auto"></script>', '    <script src="assets/js/model-page-fields.js?v=auto"></script>\n    <script src="assets/js/model-page-impl.js?v=auto"></script>\n    <script src="assets/js/model-page-sql.js?v=auto"></script>', [2]],
    ['② 去掉实现对象脚本的引用', 'html', '    <script src="assets/js/model-page-impl.js?v=auto"></script>\n', '', [2]],
    ['② 实现对象脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-impl.js?v=auto', 'assets/js/model-page-impl.js?v=1', [2]],
    ['② 实现对象脚本放到「完整 SQL」脚本之前（顺序固定）', 'html', '    <script src="assets/js/model-page-sql.js?v=auto"></script>\n    <!-- 登记实现（custom）没有版本包时，「完整 SQL」页签按实现对象分别展示登记源码：由 model-page-sql.js 在渲染时调用（#121 C3c-3） -->\n    <script src="assets/js/model-page-impl.js?v=auto"></script>', '    <script src="assets/js/model-page-impl.js?v=auto"></script>\n    <script src="assets/js/model-page-sql.js?v=auto"></script>', [2]],
    ['② 去掉字段口径脚本的引用', 'html', '    <script src="assets/js/model-page-fields.js?v=auto"></script>\n', '', [2]],
    ['② 字段口径脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-fields.js?v=auto', 'assets/js/model-page-fields.js?v=1', [2]],
    ['② 去掉脚本生成器的引用', 'html', '    <script src="assets/js/model-script-gen.js?v=auto"></script>\n', '', [2]],
    ['② 脚本生成器引用的查询串换成 ?v=1', 'html', 'assets/js/model-script-gen.js?v=auto', 'assets/js/model-script-gen.js?v=1', [2]],
    ['③ 页签模块里把行内容改成 innerHTML', 'sql', 'span.textContent = tok.s;', 'span.innerHTML = tok.s;', [3]],
    ['③ 页签模块里加一条含 document.write 的字符串', 'sql', 'const SUB_ORDER = ', "const w = 'document.write'; const SUB_ORDER = ", [3]],
    ['④ 页签模块里对 window.foo 赋值', 'sql', 'const coreOf = ', 'window.foo = 1; const coreOf = ', [4]],
    ['④ 页签模块里经 UMD 形参 root 写全局：root.Leak = 1', 'sql', 'const coreOf = ', 'root.Leak = 1; const coreOf = ', [4]],
    ['④ 页签模块里经 UMD 形参 root 写全局：root.app = {}', 'sql', 'const coreOf = ', 'root.app = {}; const coreOf = ', [4]],
    ['④ 页签模块里经 UMD 形参 root 写全局：root[nm] = 1（属性名不是静态的）', 'sql', 'const coreOf = ', "const nm = 'x'; root[nm] = 1; const coreOf = ", [4]],
    ['④ 页签模块里给 UMD 形参 root 本身赋值', 'sql', 'const coreOf = ', 'root = null; const coreOf = ', [4]],
    ['④ 绿例：root.ModelPage.x = 1 / root.ModelPage = …（UMD 形参，第一个属性是 ModelPage）', 'sql', 'const coreOf = ', 'root.ModelPage.x = 1; const coreOf = ', null],
    ['④ 工厂函数形参改名为 g 后经它写全局：g.Leak = 1（不靠外层形参与工厂形参同名）', 'sql', "null, function (root) {", "null, function (g) { g.Leak = 1;", [4]],
    ['④ 外层形参改名为 w 后经它写全局：w.Leak = 1', 'sql', '(function (root, factory) {', '(function (w, factory) { w.Leak = 1;', [4]],
    ['④ 页签模块顶层多一条语句', 'sql', null, '\nvar leaked = 1;\n', [4]],
    ['⑥ 页签模块里加一个 sem- 字面量', 'sql', "const DOWNLOAD_FAIL_TEXT = ", "const BAD = 'sem-wait'; const DOWNLOAD_FAIL_TEXT = ", [6]],
    ['⑦ 页签模块里不许声明 MP_ACCEPT_CLASS', 'sql', "const DOWNLOAD_FAIL_TEXT = ", "const MP_ACCEPT_CLASS = Object.freeze({}); const DOWNLOAD_FAIL_TEXT = ", [7]],
    ['④ 绿例：页签模块里对局部对象的属性赋值（不是全局对象）', 'sql', 'const coreOf = ', 'const probe = { x: 1 }; probe.x = 2; const coreOf = ', null],
    // ---- 字段口径页签模块（model-page-fields.js，#121 C3b-3）：③④⑥⑦ 同样适用
    ['③ 字段口径模块里把口径文字写成 innerHTML', 'fields', "const howCell = el('td', 'mp-fl-c2', r.how);", "const howCell = el('td', 'mp-fl-c2'); howCell.innerHTML = r.how;", [3]],
    ['④ 字段口径模块里对 window.foo 赋值', 'fields', 'const coreOf = ', 'window.foo = 1; const coreOf = ', [4]],
    ['④ 字段口径模块里经 UMD 形参 root 写全局：root.Leak = 1', 'fields', 'const coreOf = ', 'root.Leak = 1; const coreOf = ', [4]],
    ['④ 字段口径模块顶层多一条语句', 'fields', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：字段口径模块里 root.ModelPage.x = 1（第一个属性是 ModelPage）', 'fields', 'const coreOf = ', 'root.ModelPage.x = 1; const coreOf = ', null],
    ['⑥ 字段口径模块里加一个 sem- 字面量', 'fields', 'const SEARCH_PLACEHOLDER = ', "const BAD = 'sem-wait'; const SEARCH_PLACEHOLDER = ", [6]],
    ['⑦ 字段口径模块里不许声明 MP_ACCEPT_CLASS', 'fields', 'const SEARCH_PLACEHOLDER = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const SEARCH_PLACEHOLDER = ', [7]],
    // ---- 来源关联页签模块（model-page-sources.js，#121 C3c-1）：③④⑥⑦ 同样适用
    ['③ 来源关联模块里把说明文字写成 innerHTML', 'sources', "c.appendChild(mark(el('div', 'mp-src-hint', text), 'sources-impl-state'));", "const t2 = el('div', 'mp-src-hint'); t2.innerHTML = text; c.appendChild(t2);", [3]],
    ['④ 来源关联模块里对 window.foo 赋值', 'sources', 'const coreOf = ', 'window.foo = 1; const coreOf = ', [4]],
    ['④ 来源关联模块里经 UMD 形参 root 写全局：root.Leak = 1', 'sources', 'const coreOf = ', 'root.Leak = 1; const coreOf = ', [4]],
    ['④ 来源关联模块顶层多一条语句', 'sources', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：来源关联模块里 root.ModelPage.x = 1（第一个属性是 ModelPage）', 'sources', 'const coreOf = ', 'root.ModelPage.x = 1; const coreOf = ', null],
    ['⑥ 来源关联模块里加一个 sem- 字面量', 'sources', 'const CUSTOM_TEXT = ', "const BAD = 'sem-wait'; const CUSTOM_TEXT = ", [6]],
    ['⑦ 来源关联模块里不许声明 MP_ACCEPT_CLASS', 'sources', 'const CUSTOM_TEXT = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const CUSTOM_TEXT = ', [7]],
    // ---- 变更历史页签模块（model-page-history.js，#121 C3c-2）：③④⑥⑦ 同样适用
    ['③ 变更历史模块里把「显示 X / Y 条」写成 innerHTML', 'history', "ui.count.textContent = '显示 ' + n + ' / ' + cur.rows.length + ' 条';", "ui.count.innerHTML = '显示 ' + n + ' / ' + cur.rows.length + ' 条';", [3]],
    ['④ 变更历史模块里对 window.foo 赋值', 'history', 'const coreOf = ', 'window.foo = 1; const coreOf = ', [4]],
    ['④ 变更历史模块里经 UMD 形参 root 写全局：root.Leak = 1', 'history', 'const coreOf = ', 'root.Leak = 1; const coreOf = ', [4]],
    ['④ 变更历史模块顶层多一条语句', 'history', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：变更历史模块里 root.ModelPage.x = 1（第一个属性是 ModelPage）', 'history', 'const coreOf = ', 'root.ModelPage.x = 1; const coreOf = ', null],
    ['⑥ 变更历史模块里加一个 sem- 字面量', 'history', 'const TITLE_TEXT = ', "const BAD = 'sem-wait'; const TITLE_TEXT = ", [6]],
    ['⑦ 变更历史模块里不许声明 MP_ACCEPT_CLASS', 'history', 'const TITLE_TEXT = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const TITLE_TEXT = ', [7]],
    // ---- ODS 页签模块（model-page-ods.js，#121 C4d）：③④⑥⑦ 同样适用
    ['③ ODS 模块里把状态文字写成 innerHTML', 'ods', "const stateBox = (name, text) => mark(el('div', 'mp-src-state', text), name);", "const stateBox = (name, text) => { const n = mark(el('div', 'mp-src-state'), name); n.innerHTML = text; return n; };", [3]],
    ['④ ODS 模块里对 window.foo 赋值', 'ods', 'const coreOf = ', 'window.foo = 1; const coreOf = ', [4]],
    ['④ ODS 模块里经 UMD 形参 root 写全局：root.Leak = 1', 'ods', 'const coreOf = ', 'root.Leak = 1; const coreOf = ', [4]],
    ['④ ODS 模块顶层多一条语句', 'ods', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：ODS 模块里 root.ModelPage.x = 1（第一个属性是 ModelPage）', 'ods', 'const coreOf = ', 'root.ModelPage.x = 1; const coreOf = ', null],
    ['⑥ ODS 模块里加一个 sem- 字面量', 'ods', 'const NO_FILL_TEXT = ', "const BAD = 'sem-wait'; const NO_FILL_TEXT = ", [6]],
    ['⑦ ODS 模块里不许声明 MP_ACCEPT_CLASS', 'ods', 'const NO_FILL_TEXT = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const NO_FILL_TEXT = ', [7]],
    // ---- 实现对象模块（model-page-impl.js，#121 C3c-3，登记实现没有版本包时的「完整 SQL」）：③④⑥⑦ 同样适用
    ['③ 实现对象模块里把「没有登记源码」的一句话写成 innerHTML', 'impl', "if (o.source === null) { block.appendChild(mark(el('div', 'mp-impl-nosrc', NO_SOURCE_TEXT), 'impl-nosrc')); return block; }", "if (o.source === null) { const t2 = el('div', 'mp-impl-nosrc'); t2.innerHTML = NO_SOURCE_TEXT; block.appendChild(t2); return block; }", [3]],
    ['④ 实现对象模块里对 window.foo 赋值', 'impl', 'const coreOf = ', 'window.foo = 1; const coreOf = ', [4]],
    ['④ 实现对象模块里经 UMD 形参 root 写全局：root.Leak = 1', 'impl', 'const coreOf = ', 'root.Leak = 1; const coreOf = ', [4]],
    ['④ 实现对象模块顶层多一条语句', 'impl', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：实现对象模块里 root.ModelPage.x = 1（第一个属性是 ModelPage）', 'impl', 'const coreOf = ', 'root.ModelPage.x = 1; const coreOf = ', null],
    ['⑥ 实现对象模块里加一个 sem- 字面量', 'impl', 'const LOADING_TEXT = ', "const BAD = 'sem-wait'; const LOADING_TEXT = ", [6]],
    ['⑦ 实现对象模块里不许声明 MP_ACCEPT_CLASS', 'impl', 'const LOADING_TEXT = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const LOADING_TEXT = ', [7]],
    // ---- 草稿模块（model-page-draft.js，#121 C3d-1）与第 1 步模块（model-page-steps.js）：不是 UMD，只有 window；③④⑥⑦ 同样适用
    ['③ 草稿模块里把保存条文字写成 innerHTML', 'draft', "s.hint.textContent = d.busy === 'save' ? TEXT.saving : (infoDirty(d) ? TEXT.infoOpen : (dirty ? TEXT.dirty : (d.noPkg ? TEXT.firstSave : TEXT.clean)));", "s.hint.innerHTML = d.busy === 'save' ? TEXT.saving : (infoDirty(d) ? TEXT.infoOpen : (dirty ? TEXT.dirty : (d.noPkg ? TEXT.firstSave : TEXT.clean)));", [3]],
    ['④ 草稿模块里对 window.foo 赋值', 'draft', 'const isObj = ', 'window.foo = 1; const isObj = ', [4]],
    ['④ 草稿模块顶层多一条语句', 'draft', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：草稿模块里 window.ModelPage.x = 1（第一个属性是 ModelPage）', 'draft', 'const isObj = ', 'window.ModelPage.x = 1; const isObj = ', null],
    ['⑥ 草稿模块里加一个 sem- 字面量', 'draft', 'const PREVIEW_MS = ', "const BAD = 'sem-wait'; const PREVIEW_MS = ", [6]],
    ['⑦ 草稿模块里不许声明 MP_ACCEPT_CLASS', 'draft', 'const PREVIEW_MS = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const PREVIEW_MS = ', [7]],
    ['③ 第 1 步模块里把文字节点写成 innerHTML', 'steps', 'if (text !== undefined && text !== null) node.textContent = text;', 'if (text !== undefined && text !== null) node.innerHTML = text;', [3]],
    ['④ 第 1 步模块里对 window.foo 赋值', 'steps', 'const isObj = ', 'window.foo = 1; const isObj = ', [4]],
    ['④ 第 1 步模块顶层多一条语句', 'steps', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：第 1 步模块里 window.ModelPage.x = 1（第一个属性是 ModelPage）', 'steps', 'const isObj = ', 'window.ModelPage.x = 1; const isObj = ', null],
    ['⑥ 第 1 步模块里加一个 sem- 字面量', 'steps', 'const STRATEGIES = ', "const BAD = 'sem-wait'; const STRATEGIES = ", [6]],
    ['⑦ 第 1 步模块里不许声明 MP_ACCEPT_CLASS', 'steps', 'const STRATEGIES = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const STRATEGIES = ', [7]],
    // ---- 第 3 步模块（model-page-step-fields.js，#121 C3e-1a）：不是 UMD，只有 window；②③④⑥⑦ 同样适用
    ['② 去掉第 3 步脚本的引用', 'html', SFTAG, '', [2]],
    ['② 第 3 步脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-step-fields.js?v=auto', 'assets/js/model-page-step-fields.js?v=1', [2]],
    ['② 第 3 步脚本放到草稿脚本之前（它启动时要取用 ModelPage.draft）', 'html', '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n' + SFTAG, SFTAG + '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n', [2], MSG_SF_BEFORE_DRAFT],
    ['② 第 3 步脚本放到外壳脚本之后（外壳启动时要核对它）', 'html', SFTAG + NEWTAG + '    <script src="assets/js/model-page-shell.js?v=auto"></script>', NEWTAG + '    <script src="assets/js/model-page-shell.js?v=auto"></script>\n' + SFTAG.replace(/\n$/, ''), [2], MSG_SF_AFTER_SHELL],
    // ---- 派生口径模块（model-page-step-derived.js，#121 C3e-1b）：不是 UMD，只有 window；②③④⑥⑦ 同样适用
    ['② 去掉派生口径脚本的引用', 'html', DVTAG, '', [2]],
    ['② 派生口径脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-step-derived.js?v=auto', 'assets/js/model-page-step-derived.js?v=1', [2]],
    ['② 派生口径脚本放到第 3 步脚本之前', 'html', SFTAG + DVTAG, DVTAG + SFTAG, [2]],
    ['③ 派生口径模块里把文字节点写成 innerHTML', 'stepderived', 'const NS = (window.ModelPage = window.ModelPage || {});', 'const NS = (window.ModelPage = window.ModelPage || {}); document.body.innerHTML = "";', [3]],
    ['④ 派生口径模块里对 window.foo 赋值', 'stepderived', 'const COMMON_TYPES = ', 'window.foo = 1; const COMMON_TYPES = ', [4]],
    ['④ 派生口径模块顶层多一条语句', 'stepderived', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：派生口径模块里 window.ModelPage.x = 1（第一个属性是 ModelPage）', 'stepderived', 'const COMMON_TYPES = ', 'window.ModelPage.x = 1; const COMMON_TYPES = ', null],
    ['⑥ 派生口径模块里加一个 sem- 字面量', 'stepderived', 'const COMMON_TYPES = ', "const BAD = 'sem-wait'; const COMMON_TYPES = ", [6]],
    ['⑦ 派生口径模块里不许声明 MP_ACCEPT_CLASS', 'stepderived', 'const COMMON_TYPES = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const COMMON_TYPES = ', [7]],
    // ---- 取数规则模块（model-page-step-rules.js，#121 C3e-2）：不是 UMD，只有 window；②③④⑥⑦ 同样适用
    ['② 去掉取数规则脚本的引用', 'html', RLTAG, '', [2]],
    ['② 取数规则脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-step-rules.js?v=auto', 'assets/js/model-page-step-rules.js?v=1', [2]],
    ['② 取数规则脚本放到派生口径脚本之前', 'html', DVTAG + RLTAG, RLTAG + DVTAG, [2]],
    ['③ 取数规则模块里把文字节点写成 innerHTML', 'steprules', 'const NS = (window.ModelPage = window.ModelPage || {});', 'const NS = (window.ModelPage = window.ModelPage || {}); document.body.innerHTML = "";', [3]],
    ['④ 取数规则模块里对 window.foo 赋值', 'steprules', 'const AUDIT_FIELDS = ', 'window.foo = 1; const AUDIT_FIELDS = ', [4]],
    ['④ 取数规则模块顶层多一条语句', 'steprules', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：取数规则模块里 window.ModelPage.x = 1（第一个属性是 ModelPage）', 'steprules', 'const AUDIT_FIELDS = ', 'window.ModelPage.x = 1; const AUDIT_FIELDS = ', null],
    ['⑥ 取数规则模块里加一个 sem- 字面量', 'steprules', 'const AUDIT_FIELDS = ', "const BAD = 'sem-wait'; const AUDIT_FIELDS = ", [6]],
    ['⑦ 取数规则模块里不许声明 MP_ACCEPT_CLASS', 'steprules', 'const AUDIT_FIELDS = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const AUDIT_FIELDS = ', [7]],
    // ---- 检查与保存模块（model-page-step-save.js，#121 C3f-1）：不是 UMD，只有 window；②③④⑥⑦ 同样适用
    ['② 去掉检查与保存脚本的引用', 'html', SVTAG, '', [2]],
    ['② 检查与保存脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-step-save.js?v=auto', 'assets/js/model-page-step-save.js?v=1', [2]],
    ['③ 检查与保存模块里把文字节点写成 innerHTML', 'stepsave', 'const NS = (window.ModelPage = window.ModelPage || {});', 'const NS = (window.ModelPage = window.ModelPage || {}); document.body.innerHTML = "";', [3]],
    ['④ 检查与保存模块顶层多一条语句', 'stepsave', null, '\nvar leaked = 1;\n', [4]],
    ['② 检查与保存脚本放到取数规则脚本之前', 'html', RLTAG + SVTAG, SVTAG + RLTAG, [2]],
    ['④ 检查与保存模块里对 window.foo 赋值','stepsave', 'const STEP_LABEL = ', 'window.foo = 1; const STEP_LABEL = ', [4]],
    ['⑥ 检查与保存模块里加一个 sem- 字面量', 'stepsave', 'const STEP_LABEL = ', "const BAD = 'sem-wait'; const STEP_LABEL = ", [6]],
    ['⑦ 检查与保存模块里不许声明 MP_ACCEPT_CLASS', 'stepsave', 'const STEP_LABEL = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const STEP_LABEL = ', [7]],
    // ---- 验收上线模块（model-page-step-accept.js，#121 C3f-2b）：不是 UMD，只有 window；②③④⑥⑦ 同样适用
    ['② 去掉验收上线脚本的引用', 'html', ACTAG, '', [2]],
    ['② 验收上线脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-step-accept.js?v=auto', 'assets/js/model-page-step-accept.js?v=1', [2]],
    ['③ 验收上线模块里把文字节点写成 innerHTML', 'stepaccept', 'const NS = (window.ModelPage = window.ModelPage || {});', 'const NS = (window.ModelPage = window.ModelPage || {}); document.body.innerHTML = "";', [3]],
    ['④ 验收上线模块顶层多一条语句', 'stepaccept', null, '\nvar leaked = 1;\n', [4]],
    ['② 验收上线脚本放到检查与保存脚本之前', 'html', SVTAG + ACTAG, ACTAG + SVTAG, [2]],
    ['④ 验收上线模块里对 window.foo 赋值', 'stepaccept', 'const STEP_LABEL = ', 'window.foo = 1; const STEP_LABEL = ', [4]],
    ['⑥ 验收上线模块里加一个 sem- 字面量', 'stepaccept', 'const STEP_LABEL = ', "const BAD = 'sem-wait'; const STEP_LABEL = ", [6]],
    ['⑦ 验收上线模块里不许声明 MP_ACCEPT_CLASS', 'stepaccept', 'const STEP_LABEL = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const STEP_LABEL = ', [7]],
    // ---- ODS 开发步骤模块（model-page-ods-steps.js，#121 C4e）：不是 UMD，只有 window；②③④⑥⑦ 同样适用
    ['② 去掉 ODS 开发步骤脚本的引用', 'html', OSTAG, '', [2]],
    ['② ODS 开发步骤脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-ods-steps.js?v=auto', 'assets/js/model-page-ods-steps.js?v=1', [2]],
    ['③ ODS 开发步骤模块里把文字节点写成 innerHTML', 'odssteps', 'const NS = (window.ModelPage = window.ModelPage || {});', 'const NS = (window.ModelPage = window.ModelPage || {}); document.body.innerHTML = "";', [3]],
    ['④ ODS 开发步骤模块顶层多一条语句', 'odssteps', null, '\nvar leaked = 1;\n', [4]],
    ['④ ODS 开发步骤模块里对 window.foo 赋值', 'odssteps', 'const LIST_MAX = ', 'window.foo = 1; const LIST_MAX = ', [4]],
    ['⑥ ODS 开发步骤模块里加一个 sem- 字面量', 'odssteps', 'const LIST_MAX = ', "const BAD = 'sem-wait'; const LIST_MAX = ", [6]],
    ['⑦ ODS 开发步骤模块里不许声明 MP_ACCEPT_CLASS', 'odssteps', 'const LIST_MAX = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const LIST_MAX = ', [7]],
    ['③ 第 3 步模块里把文字节点写成 innerHTML', 'stepfields', 'if (text !== undefined && text !== null) node.textContent = text;', 'if (text !== undefined && text !== null) node.innerHTML = text;', [3]],
    ['④ 第 3 步模块里对 window.foo 赋值', 'stepfields', 'const isObj = ', 'window.foo = 1; const isObj = ', [4]],
    ['④ 第 3 步模块顶层多一条语句', 'stepfields', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：第 3 步模块里 window.ModelPage.x = 1（第一个属性是 ModelPage）', 'stepfields', 'const isObj = ', 'window.ModelPage.x = 1; const isObj = ', null],
    ['⑥ 第 3 步模块里加一个 sem- 字面量', 'stepfields', 'const SYSTEM_FIELDS = ', "const BAD = 'sem-wait'; const SYSTEM_FIELDS = ", [6]],
    ['⑦ 第 3 步模块里不许声明 MP_ACCEPT_CLASS', 'stepfields', 'const SYSTEM_FIELDS = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const SYSTEM_FIELDS = ', [7]],
    // ---- 新建页模块（model-page-new.js，#121 C3d-3）：不是 UMD，只有 window；③④⑥⑦ 同样适用
    ['② 去掉新建页脚本的引用', 'html', '    <script src="assets/js/model-page-new.js?v=auto"></script>\n', '', [2]],
    ['② 新建页脚本引用的查询串换成 ?v=1', 'html', 'assets/js/model-page-new.js?v=auto', 'assets/js/model-page-new.js?v=1', [2]],
    ['② 新建页脚本放到外壳脚本之后（外壳启动时要核对它）', 'html', '    <script src="assets/js/model-page-new.js?v=auto"></script>\n    <script src="assets/js/model-page-shell.js?v=auto"></script>', '    <script src="assets/js/model-page-shell.js?v=auto"></script>\n    <script src="assets/js/model-page-new.js?v=auto"></script>', [2]],
    ['② 新建页脚本放到草稿脚本之前（它启动时要取用 ModelPage.draft）', 'html', '    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n' + SFTAG + NEWTAG, '    <script src="assets/js/model-page-new.js?v=auto"></script>\n    <script src="assets/js/model-page-draft.js?v=auto"></script>\n    <script src="assets/js/model-page-steps.js?v=auto"></script>\n' + SFTAG + DVTAG + RLTAG + SVTAG + ACTAG + OSTAG, [2], MSG_NEW_BEFORE_DRAFT],
    ['③ 新建页模块里把文字节点写成 innerHTML', 'newpage', 'if (text !== undefined && text !== null) node.textContent = text;', 'if (text !== undefined && text !== null) node.innerHTML = text;', [3]],
    ['④ 新建页模块里对 window.foo 赋值', 'newpage', 'const isObj = ', 'window.foo = 1; const isObj = ', [4]],
    ['④ 新建页模块顶层多一条语句', 'newpage', null, '\nvar leaked = 1;\n', [4]],
    ['④ 绿例：新建页模块里 window.ModelPage.x = 1（第一个属性是 ModelPage）', 'newpage', 'const isObj = ', 'window.ModelPage.x = 1; const isObj = ', null],
    ['⑥ 新建页模块里加一个 sem- 字面量', 'newpage', 'const CHECK_MS = ', "const BAD = 'sem-wait'; const CHECK_MS = ", [6]],
    ['⑦ 新建页模块里不许声明 MP_ACCEPT_CLASS', 'newpage', 'const CHECK_MS = ', 'const MP_ACCEPT_CLASS = Object.freeze({}); const CHECK_MS = ', [7]],
    ['③ shell 里加一条含 insertAdjacentHTML 的注释', 'shell', "'use strict';", "'use strict';\n  // insertAdjacentHTML", [3]],
    ['③ core 里加一条含 document.write 的字符串', 'core', "'use strict';", "'use strict'; const w = 'document.write';", [3]],
    ["③ core 里写 document['write']('x')（计算属性访问）", 'core', "'use strict';", "'use strict'; document['write']('x');", [3]],
    ['④ shell 顶层多一条语句', 'shell', null, '\nvar leaked = 1;\n', [4]],
    ['④ core 里对 window.foo 赋值', 'core', "'use strict';", "'use strict'; window.foo = 1;", [4]],
    ['④ core 里对 globalThis.foo 赋值', 'core', "'use strict';", "'use strict'; globalThis.foo = 1;", [4]],
    ['④ core 里对 self.foo 赋值', 'core', "'use strict';", "'use strict'; self.foo = 1;", [4]],
    ['④ 绿例：函数参数叫 parent，对 parent.textContent 赋值（局部变量，不是全局对象）', 'core', "'use strict';", "'use strict'; function setText(parent, v) { parent.textContent = v; }", null],
    ['④ core 里写 window.app.ready = true（成员链的第一个属性不是 ModelPage）', 'core', "'use strict';", "'use strict'; window.app.ready = true;", [4]],
    ['④ core 里写 window[name] = 1（属性名不是静态的）', 'core', "'use strict';", "'use strict'; const name = 'x'; window[name] = 1;", [4]],
    ["④ 绿例：window['ModelPage'].y = 1 与 window.ModelPage.z = 2", 'core', "'use strict';", "'use strict'; window['ModelPage'].y = 1; window.ModelPage.z = 2;", null],
    ['⑤ 加一条通用类名的规则 .foo', 'css', null, '\n.foo { color: red; }\n', [5]],
    ['⑤ 把 .mp-root button 的 font-size 改成 15px', 'css', '.mp-root button { font-family: inherit; font-size: 14px; cursor: pointer; }', '.mp-root button { font-family: inherit; font-size: 15px; cursor: pointer; }', [5]],
    ['⑤ 加一条用 #94A3B8（大写）的规则', 'css', null, '\n.mp-x { color: #94A3B8; }\n', [5]],
    ['⑤ 加一条 box-shadow', 'css', null, '\n.mp-y { box-shadow: 0 0 0 1px red; }\n', [5]],
    ['⑤ 加一条 linear-gradient', 'css', null, '\n.mp-z { background: linear-gradient(red, blue); }\n', [5]],
    ['⑤ 加一条 .mp-root .u-status-badge 规则', 'css', null, '\n.mp-root .u-status-badge { color: red; }\n', [5]],
    ['⑤ 加一条 .mp-root .sem-done 规则', 'css', null, '\n.mp-root .sem-done { color: red; }\n', [5]],
    ['⑤ 加一条 font 简写', 'css', null, '\n.mp-w { font: 400 15px/1.6 sans-serif; }\n', [5]],
    ['⑤ 加一条通用兄弟组合符 ~（选择器含 .mp-root 所以前缀检查放行）', 'css', null, '\n.mp-root ~ nav { color: red; }\n', [5]],
    ['⑤ 加一条相邻兄弟组合符 +', 'css', null, '\n.mp-x + .navbar { color: red; }\n', [5]],
    ['⑤ 加一条 :has( 选择器', 'css', null, '\n.mp-x:has(.mp-y) { color: red; }\n', [5]],
    ['⑤ 加一条 :is( 选择器，括号里一个分支作用到根元素之外', 'css', null, '\n:is(.mp-root .mp-panel, .navbar) { color: red; }\n', [5]],
    ['⑤ 加一条 :where( 选择器', 'css', null, '\n.mp-x:where(.mp-y) { color: red; }\n', [5]],
    ['⑤ 加一条 :not( 选择器', 'css', null, '\n.mp-x:not(.mp-y) { color: red; }\n', [5]],
    ['⑤ 加一条 :nth-child(2n of 选择器列表)，列表里一个分支作用到根元素之外', 'css', null, '\n.mp-x :nth-child(2n of .mp-root .mp-panel, .navbar) { color: red; }\n', [5]],
    ['⑤ 加一条 :matches( 选择器（:is 的旧名）', 'css', null, '\n.mp-x:matches(.mp-y, .navbar) { color: red; }\n', [5]],
    ['⑤ 加一条 :-webkit-any( 选择器', 'css', null, '\n.mp-x:-webkit-any(.navbar) { color: red; }\n', [5]],
    ['⑤ 加一条原生嵌套（规则体里再有 {）', 'css', null, '\n.mp-x { .navbar & { color: red; } }\n', [5]],
    ['⑤ 末尾少一个 }（规则块没闭合）', 'css', null, '\n.mp-x { color: red;\n', [5]],
    ['⑤ 绿例：:nth-child(2n+1) 与属性选择器 [class~=] 不算兄弟组合符', 'css', null, '\n.mp-x:nth-child(2n+1) { color: red; }\n.mp-y[class~="z"] { color: red; }\n', null],
    ['⑤ 绿例：属性选择器里的逗号 [data-a="1,2"] 不拆选择器', 'css', null, '\n.mp-x[data-a="1,2"] { color: red; }\n', null],
    ['⑥ shell 里加一个 sem- 字面量', 'shell', "const CENTER_PATH = ", "const BAD = 'sem-wait'; const CENTER_PATH = ", [6]],
    ['⑥ core 里加一个 sem- 开头的类名串（带前缀的空格拼法）', 'core', "const hasOwn = ", "const BAD = 'mp-x sem-done'; const hasOwn = ", [6]],
    // ⑦ 不通过时，那一处声明里的三个字面量不再被 ⑥ 放行，所以这几例期望同时红 ⑥ 与 ⑦
    ['⑦ MP_ACCEPT_CLASS 的 fail 改成 sem-done（⑥⑦ 联动）', 'shell', "fail: 'sem-failed'", "fail: 'sem-done'", [6, 7]],
    ['⑦ 删掉 MP_ACCEPT_CLASS 的声明', 'shell', SHELL_ACCEPT, '', [7]],
    ['⑦ MP_ACCEPT_CLASS 去掉 Object.freeze（⑥⑦ 联动）', 'shell', SHELL_ACCEPT, "const MP_ACCEPT_CLASS = { pass: 'sem-done', warn: 'sem-done', fail: 'sem-failed' };", [6, 7]],
    ['⑦ MP_ACCEPT_CLASS 有重复键（⑥⑦ 联动）', 'shell', SHELL_ACCEPT, "const MP_ACCEPT_CLASS = Object.freeze({ pass: 'sem-done', warn: 'sem-done', fail: 'sem-failed', pass: 'sem-done' });", [6, 7]],
    ['⑦ MP_ACCEPT_CLASS 的 const 改成 let（⑥⑦ 联动）', 'shell', SHELL_ACCEPT, SHELL_ACCEPT.replace('const', 'let'), [6, 7]],
    ['⑦ MP_ACCEPT_CLASS 多一个键（⑥⑦ 联动）', 'shell', SHELL_ACCEPT, "const MP_ACCEPT_CLASS = Object.freeze({ pass: 'sem-done', warn: 'sem-done', fail: 'sem-failed', stale: 'sem-wait' });", [6, 7]],
  ];
  let bad = 0, red = 0, green = 0;
  for (const [label, key, from, to, want, wantMsg] of muts) {   // wantMsg（可选）：判据 ② 的诊断文字必须恰好是它（脚本顺序红例用：核对具体的依赖顺序，而不只是判据编号）
    if (want === null) green++; else red++;
    const src = orig[key];
    let next;
    if (from === null) next = src + to;
    else {
      const n = src.split(from).length - 1;
      if (n !== 1) { console.log(`[self-test] FAIL ${label}：变异锚点在 ${key} 里应恰好出现 1 次，实得 ${n}`); bad++; continue; }
      next = src.replace(from, () => to);
    }
    const probs = checkAll({ ...orig, [key]: next });
    const got = [...new Set(probs.map((p) => p.c))].sort((a, b) => a - b);
    const wantStr = want === null ? '' : [...want].sort((a, b) => a - b).join(',');
    if (got.join(',') === wantStr && wantMsg !== undefined && !probs.some((p) => p.c === 2 && p.msg === wantMsg)) { console.log(`[self-test] FAIL ${label}：判据 ② 的诊断文字不是预期的\n    预期 ${wantMsg}\n    实得 ${probs.filter((p) => p.c === 2).map((p) => p.msg).join(' | ')}`); bad++; continue; }
    if (got.join(',') === wantStr) console.log(`[self-test] OK   ${label}：${want === null ? '全绿' : '判红，红的判据恰为 ' + wantStr + '（' + probs[0].msg.slice(0, 80) + '）'}`);
    else { console.log(`[self-test] FAIL ${label}：预期${want === null ? '全绿' : '红的判据恰为 ' + wantStr}，实得红的判据：${got.join(',') || '（全绿）'}`); probs.slice(0, 3).forEach((p) => console.log('    ' + p.msg.slice(0, 120))); bad++; }
  }
  console.log(`[self-test] ${bad ? 'FAIL' : 'OK'}：红例 ${red} 个、绿例 ${green} 个、原文对照 1 次，失败 ${bad} 项`);
  return bad ? 1 : 0;
}

function main() {
  const read = (rel) => fs.readFileSync(path.join(PUB, rel), 'utf8').replace(/\r\n/g, '\n');
  const orig = { html: read(FILES.html), css: read(FILES.css), core: read(FILES.core), sql: read(FILES.sql), impl: read(FILES.impl), fields: read(FILES.fields), sources: read(FILES.sources), history: read(FILES.history), ods: read(FILES.ods), draft: read(FILES.draft), steps: read(FILES.steps), stepfields: read(FILES.stepfields), stepderived: read(FILES.stepderived), steprules: read(FILES.steprules), stepsave: read(FILES.stepsave), stepaccept: read(FILES.stepaccept), odssteps: read(FILES.odssteps), newpage: read(FILES.newpage), shell: read(FILES.shell) };
  if (process.argv.includes('--self-test')) return selfTest(orig);
  const probs = checkAll(orig);
  probs.forEach((p) => console.log(`[FAIL] ${'①②③④⑤⑥⑦'[p.c - 1]} ${p.msg}`));
  console.log(`[model-page-static] 判据 7 条；问题 ${probs.length}`);
  return probs.length ? 1 : 0;
}
process.exit(main());

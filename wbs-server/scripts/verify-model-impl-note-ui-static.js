// verify-model-impl-note-ui-static.js — #77 C2a 修复（codex 24 MED）：「实现说明」前端绑定的最小静态契约。
//
// 后端 HTTP 用例不覆盖前端绑定：删掉任一绑定行，整套仍可能全绿（实现说明悄悄不回填 / 不清空 / 不提交）。本脚本断言以下绑定 / 载荷规则（按所在函数切片）：
//   ① 弹窗里存在输入框 id="regImplNote"；
//   ② openEditModal 函数体内有对 regImplNote 的回填赋值（`...getElementById('regImplNote').value = model.impl_note ...`）；
//   ③ 新建分支（与 regDesignNotes 清空同处的那个函数）里有 regImplNote 的清空赋值（`...value = ''`），避免上一次编辑的值串到新建；
//   ④ 载荷构造函数（含 design_notes 键的唯一函数）里有 `impl_note: ...getElementById('regImplNote').value.trim() || null`。
//      函数名按文件配置（TARGETS.payloadFn）：目录页 Model_Center.html 在 C1f2 B6 之后是 readEditInfoFields（confirmRegister 只拿它的结果按打开弹窗时的基线过滤，只提交改过的字段）；
//      （旧配置台 Model_Workbench.html 的 confirmRegister 一项已随旧页面在 #121 C3g 删除。）
//   ⑤ C1d目录编辑载荷只含信息字段；AST只接受明确对象及条件对象展开，不放行间接构造的未知键集。C1f2 B6 之后拆成两段，都必须成立：
//      ⑤a readEditInfoFields 的 return 是明确对象（对象字面量 / 条件两支 / 对象展开，拒绝计算键 / 动态键），键集 ⊆ allowed 且 ⊇ required；
//      ⑤b confirmRegister 的 payload 只来自 readEditInfoFields() 结果（fullFields）的过滤；#232 起 PUT 实际发出的 body 是 payload 加上预期旧值后的 reqBody（只经 withExpectedValues 一个出口）。全部必须成立：
//         · payload 初始化里不得有对象 / 数组字面量；调用只许 Object.fromEntries(…) / Object.entries(…) / <Object.entries(…) 调用>.filter(…)（硬门 c：fromEntries / entries 的调用对象必须是标识符 Object，.filter 的调用对象必须是 Object.entries(…) 调用）；
//         · 硬门 b：payload 初始化里出现的标识符只许 fullFields、editInfoBaseline、Object，以及该初始化内箭头函数自己声明的参数名（含解构参数里的名字）；非计算的 .prop 与非计算的对象键不算标识符出现；
//         · 标识符 payload 只许出现在三处：自己的声明、Object.keys(payload) 的实参、withExpectedValues(payload, editInfoExpected) 的第一个实参（#232 起 JSON.stringify(payload) 不再是合法位置）；fullFields 只许出现在自己的声明与 payload 初始化里——payload.x = … / delete / Object.assign / fullFields.x = … / console.log(payload) / 传给别的函数之类一律判红；
//         · 硬门 a：confirmRegister 里恰好一个 authFetch 调用，第二个实参是对象字面量、非计算键集恰为 {method, headers, body}，body 的值恰为 JSON.stringify(reqBody)（单个实参，就是标识符 reqBody；#232 起不再接受 JSON.stringify(payload)）；
//         · 硬门 g（reqBody 的来源，#232）：confirmRegister 里恰一个名为 reqBody 的声明，必须是 const，初始化恰为 withExpectedValues(payload, editInfoExpected)（被调者是标识符 withExpectedValues，恰两个实参，依次是标识符 payload、标识符 editInfoExpected）；标识符 reqBody 在 confirmRegister 里恰出现两次——自己的声明，与硬门 a 定位到的请求体实参（authFetch 第二个实参里 body 的 JSON.stringify(reqBody) 的那个 reqBody；别处再 JSON.stringify(reqBody) 判红）；withExpectedValues 在 confirmRegister 里只许出现这一次；另：confirmRegister 的形参个数必须是 0（形参默认值可以遮蔽 withExpectedValues、JSON、editInfoExpected、readEditInfoFields 等全局名字，各硬门只看函数体）；
//         · 硬门 h（withExpectedValues 本身，#232）：页面里恰有一个顶层函数块 withExpectedValues，取它在没剥注释的原文里的那些行用 acorn 解析（顶层恰一条语句、是名为 withExpectedValues 的函数声明，解析失败判红），去掉位置信息与字面量 raw 后序列化的语法树，与本文件登记的 EXPECTED_VALUES_FN_TEXT 同样处理后全等（比语法树不比文字：return 后换行的自动分号插入、藏在 '/*' 字符串之间的代码，文字比较抓不到）；改这个函数必须同时改本文件登记的那份。另（硬门 h 第二半，集合级、按语法树数）：页面里全部内联脚本（没有 src 的 <script>，取没剥注释的原文）逐块 acorn 解析，任一块解析失败判红；全部语法树里名为 withExpectedValues 的 Identifier 节点（不分位置，Unicode 转义已归一）恰 2 个——函数声明的名字加 confirmRegister 里那一处调用；字符串字面量与模板字符串静态片段的值里不许出现 withExpectedValues 子串。缩进不同的同名声明、赋值（含解构）、生成器声明、window / self 属性、defineProperty 的键，运行时会盖掉被钉住的函数，而函数块计数只数 8 空格缩进的声明。取内联脚本用一个小型扫描 scanScripts（不用正则，R3）：HTML 注释整段跳过，<script> 的属性逐个读、带引号的值整段读完，属性名恰为 src 才算外链（data-src 不算；属性值里含 ` src=` 或 `>` 都骗不过它）；`type="application/json"` 之类的数据块也会被当成脚本解析、解析不过就判红（偏严，失败即拦；遇到时先改守卫的切块规则）。函数的语义（只对 payload 里有的键、从预期值里取原值、没有可带的键就不加 expected_values、不改实参）由浏览器侧目录页 Playwright 的并发保护用例验证，本守卫不「理解」它；
//         · 硬门 d：confirmRegister 里 readEditInfoFields 只出现一次，就是 fullFields 初始化里的那次调用；（#232 起 body 取 reqBody，硬门 b / c / d / e / f 一字未改）
//         · 硬门 e（来源链）：payload 初始化恰为 `editInfoBaseline ? Object.fromEntries(Object.entries(fullFields).filter(<箭头函数>)) : fullFields`——fromEntries / entries / filter 各恰一个实参，
//           Object.entries 的实参必须就是标识符 fullFields，无基线分支（alternate）必须就是标识符 fullFields。钉死「谁被过滤」：比较方向写反（Object.entries(editInfoBaseline).filter(([k, v]) => v !== fullFields[k])）
//           时标识符与调用形式都在白名单内、键集也对，但提交的是被改字段的旧值——硬门 b / c 抓不到，由本门抓（浏览器侧由目录页 Playwright W111 ①② 的值断言兜底）。filter 谓词内部仍可引用 editInfoBaseline 与箭头参数（硬门 b 白名单不变）；
//         · 硬门 f：payload 初始化表达式（含其中箭头函数体）里禁止赋值表达式、自增 / 自减、delete——谓词不得原地改写 entry 或基线（如 `(arr[i][1] = editInfoBaseline[k], true)`）。
//         ⑤b 是故意收紧的白名单：console.log(payload) / 抽子函数 / filter 回调里调比较助手 / .map 恒等变换等合法改动会被 ⑤b 判红。遇到时先改守卫白名单并补变异，不要绕开守卫。
// 不证明：回填的值来自正确的字段（只证明接线存在）、样式 / 布局、浏览器里的实际交互（那由浏览器实测负责）。
//   ⑤b 也不证明过滤谓词的其余语义（过滤错键、比较写成 === 等）：那由浏览器侧目录页 Playwright W111 的键集 / 值断言负责。
//   不防对内建对象的改写（例如别处改写 Object.assign、Object.keys、JSON.stringify）。
//   剥注释（stripComments）是保守的文本处理：藏在 '/*' 这类字符串字面量之间的代码，除硬门 h（比语法树、取没剥注释的原文）之外的各判据看不到。
//   硬门 h 另有：withExpectedValues 的函数声明必须是脚本顶层语句（包进块或 with 里判红）、内联脚本里不许有 with 语句、页面原文（没剥注释、整个 HTML）里 withExpectedValues 字样恰 2 处（兜住内联事件处理器属性、正则 .source 派生名字等语法树扫不到的地方；带引号属性值里含 src= 的内联块、被注释里的 <script src> 吞掉的内联块 R3 起由扫描直接解析、计数）；语法树序列化给非有限数字打标签（v === 1e999 与 v === null 不会序列化成同一段）。
//   硬门 i：confirmRegister 的标识符恰 1 个（只有声明）、readEditInfoFields 恰 3 个（声明 + openEditModal 里建基线那次 + confirmRegister 里那次），字符串 / 模板静态片段里不许出现这两个完整名字（元素 id 'confirmRegisterBtn' 不算）——别处重新赋值会整个替换掉被钉住的函数；这两个函数的声明与 withExpectedValues 一样必须是脚本顶层语句（包进块后，块里的 const JSON / authFetch / editInfoExpected / document 能遮蔽函数里用到的全局名字，而各硬门只核标识符叫什么）。全局级别的 const Object = … 之类属于上面已声明的「改写内建对象」，不在保证范围内；顶层重新声明或在别处赋值页面自己的全局名字（function authFetch(…) {…}、给 editInfoExpected 赋值等）同样不在保证范围内。
//   硬门 i 的范围（R3 补）：只看内联脚本的语法树，不做页面原文计数（confirmRegister / readEditInfoFields 这两个名字在页面注释、`onclick="confirmRegister()"`、元素 id 里多处出现，原文计数会很脆）；所以内联事件处理器属性里的重新赋值（<img onerror="confirmRegister = …">）、正则 `.source` 派生的名字、拼接出来的名字（window['confirm' + 'Register']）挡不住。另：页面里合法地新增一次对这两个函数的调用时，要同步改本文件里 NAME_COUNTS 的期望个数（失败信息会把多出来的那处说成「重新赋值」，以这句说明为准）。
//   扫描（scanScripts）本身也有边界：<noscript> / <template> / <svg> 里的 <script> 按普通标签处理，脚本数据的「双重转义」状态（`<!--` 后跟 `<script`）不模拟，已知的纯文本元素只列了 style / textarea / title / xmp / iframe / noembed / noframes。
//     因此下面几类刻意构造的写法仍能把一个真的内联脚本藏过扫描（藏起来的块里重新赋值 confirmRegister / readEditInfoFields 时硬门 i 看不到；withExpectedValues 有页面原文计数兜底）：
//     · 空白：扫描用 JS 的 \s 判空白，比 HTML 认的空白（TAB / LF / FF / CR / 空格）宽——不换行空格、垂直制表符在浏览器里算进属性名或标签名（<script data-x src>…、</script >）；
//     · 伪注释与结束标签：<! … >、<? … >、带属性的结束标签（</p a="…">）浏览器吃到第一个 > 或按引号读完属性，扫描只前进一个字符，里面写的 <script src=…> 会被当成外链、吞掉后面紧跟的内联块；
//     · <noscript>：开着脚本时浏览器把它的内容当纯文本，不在上面的名单里，写在里面的 <script src> 同样会吞掉后面的内联块；
//     · <svg> 里的 <title> / <style>：在外来内容里它们不是纯文本（title 里的 <script> 会执行），扫描却跳过了它们的内容。
//   硬门 h 的集合级判据（全部内联脚本的语法树里 withExpectedValues 标识符恰 2 个、字符串 / 模板静态片段里不许出现这个子串）挡不住：拼接出来的名字（'withExpected' + 'Values'）、eval / new Function、页面引用的外部脚本文件（只扫这个 HTML 的内联脚本；现状下 public/ 里别的文件没有这个名字）。
//
// #77 C3b：配置台迁出后绑定分居两页，按文件配置期望（keys = 该文件必须满足的判据编号）。#121 C3g 起只剩目录页一项：
//   目录页 Model_Center.html（编辑信息）：①②④⑤。（旧配置台的 ①③④ 随旧页面删除。）
//
// 用法：node scripts/verify-model-impl-note-ui-static.js [--file <页面副本> [--keys 1,2,4]]   基线（必须全绿）；--file 供变异副本判红（缺省 keys 按文件名取）
//       node scripts/verify-model-impl-note-ui-static.js --self-test                       内存变异自证：每个文件分别删掉 / 注释掉其适用的绑定行 / 输入框，必须各自判红
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

// payloadFn = ④ 要求的「含 design_notes 载荷的唯一函数」名：目录页 C1f2 B6 之后是 readEditInfoFields（按文件区分，不放宽成任意函数名）
const TARGETS = [
  { file: path.join(__dirname, '..', 'public', 'Model_Center.html'), keys: ['1', '2', '4', '5'], payloadFn: 'readEditInfoFields' },
  // #121 C3g：原来第二项是旧配置台 Model_Workbench.html（注册新模型：①③④，载荷函数 confirmRegister）。该页面已被新模型页取代并删除，新页注册体只含注册接口的 8 个键、不收实现说明，没有可守的绑定，故删去这一项；目录页的编辑信息绑定仍整套保留。
];
// 硬门 h 登记的 withExpectedValues 全文：与页面里的函数块各自用 acorn 解析（顶层恰一条语句、是同名函数声明），去掉位置信息与字面量 raw 后序列化，语法树全等才通过。改页面里的函数，必须同时改这一份
const EXPECTED_VALUES_FN_TEXT = "function withExpectedValues(payload, expected) { const out = Object.assign({}, payload); const ev = {}; if (expected && typeof expected === 'object') { for (const k of Object.keys(payload)) { const v = expected[k]; if (Object.prototype.hasOwnProperty.call(expected, k) && (v === null || typeof v === 'string')) ev[k] = v; } } if (Object.keys(ev).length > 0) out.expected_values = ev; return out; }";
const normalizeFnText = (text) => text.replace(/\s+/g, ' ').trim();   // 只用于失败信息里显示页面里的文本，不参与比较
/** 把一段源码解析成语法树并序列化：顶层必须恰一条语句、是名为 name 的函数声明；去掉位置信息（start / end / loc / range）与字面量的 raw 后序列化（键的顺序由 acorn 固定）。返回 { key } 或 { error } */
function fnAstKey(src, name) {
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest' }); } catch (e) { return { error: '解析失败：' + e.message }; }
  if (ast.body.length !== 1) return { error: `顶层语句 ${ast.body.length} 条（须恰 1 条，且是函数声明 ${name}）` };
  const n = ast.body[0];
  if (n.type !== 'FunctionDeclaration' || !n.id || n.id.name !== name) return { error: `顶层语句不是函数声明 ${name}（是 ${n.type}${n.id ? ' ' + n.id.name : ''}）` };
  return { key: JSON.stringify(n, function (k, v) {
    if (k === 'start' || k === 'end' || k === 'loc' || k === 'range') return undefined;
    if (k === 'raw' && this && this.type === 'Literal') return undefined;
    if (typeof v === 'number' && !Number.isFinite(v)) return 'num:' + String(v);   // JSON.stringify(Infinity / NaN) 都是 null：不打标签的话 v === 1e999 与 v === null 序列化成同一段
    return typeof v === 'bigint' ? String(v) + 'n' : v;
  }) };
}
const targetFor = (file) => TARGETS.find(x => path.basename(x.file) === path.basename(file));
const keysFor = (file) => { const t = targetFor(file); return t ? t.keys : ['1', '2', '3', '4']; };
const payloadFnFor = (file) => { const t = targetFor(file); return t ? t.payloadFn : 'confirmRegister'; };

/** 按「8 空格缩进的 function 声明行」把全文切成函数块：[{ name, start, end（不含）, text }] */
function functionBlocks(lines) {
  const heads = [];
  lines.forEach((ln, i) => { const m = /^ {8}(?:async )?function\s+(\w+)\s*\(/.exec(ln); if (m) heads.push({ name: m[1], start: i }); });
  return heads.map((h, k) => {
    const end = k + 1 < heads.length ? heads[k + 1].start : lines.length;
    return { name: h.name, start: h.start, end, text: lines.slice(h.start, end).join('\n') };
  });
}

/**
 * 匹配前先剥注释（防「注释掉绑定行仍绿」的假绿）。保持行数不变（注释内的换行保留），函数块行号 / 缩进判定不受影响。
 * 剥法（不做完整词法分析，故意保守地避开字符串里的 `//`，如 URL）：
 *   ① HTML 注释 `<!-- … -->`（可跨行）；② 块注释 `/* … *\/`（可跨行）；
 *   ③ 行注释只认两种位置：行首（仅空白之后）的 `//…`，以及 `;` `{` `}` 之后（允许空白）的 `//…`——URL 里的 `://` 前面是 `:` 或字母，不会命中。
 */
function stripComments(html) {
  const blank = (m) => m.replace(/[^\r\n]/g, '');
  let s = html.replace(/<!--[\s\S]*?-->/g, blank).replace(/\/\*[\s\S]*?\*\//g, blank);
  s = s.split('\n').map(l => l.replace(/^(\s*)\/\/.*$/, '$1').replace(/([;{}])\s*\/\/.*$/, '$1')).join('\n');
  return s;
}

/**
 * 小型 HTML 扫描（硬门 h / i 共用，不新增依赖）：从头扫页面原文（没剥注释），数出全部 <script> 标签，区分外链与内联，取出内联脚本的内容。
 * 与浏览器对脚本标签的处理对齐到足以堵住下面两种写法：
 *   · HTML 注释 `<!-- … -->`（含 `<!-->`、`<!--->`、以 `--!>` 收尾的写法）整段跳过，注释里的 <script> 不是脚本标签；
 *   · 标签的属性逐个读：属性名、可选的 `=` 与值（双引号、单引号或不带引号），带引号的值整段读完再继续——所以属性值里的 ` src=`、`>` 都不会骗过它；属性名（小写）恰为 src 才算外链（data-src 不算）。
 * 脚本内容取到下一个 `</script`（不分大小写，后面是空白、`/` 或 `>`）为止；内容里的 `<!--` 不算 HTML 注释（只在脚本标签之外才跳注释）。
 * 另外跳过 style / textarea / title / xmp / iframe / noembed / noframes 的内容（浏览器把它们当纯文本，里面写 <script> 不是脚本标签）。
 * 没有 `</script` 收尾的脚本标签记一条问题（浏览器不会执行它）。返回 { tags, external, inline: [内容], problems: [文字] }。
 * 不证明：<noscript>、<template>、<svg> 里的脚本按普通标签处理；脚本数据的「双重转义」状态（`<!--` 后跟 `<script`）不模拟。
 */
const RAW_TEXT_TAGS = new Set(['style', 'textarea', 'title', 'xmp', 'iframe', 'noembed', 'noframes']);
function readTagAt(html, lt) {
  const n = html.length;
  let i = lt + 1;
  const ns = i;
  while (i < n && !/[\s/>]/.test(html[i])) i++;
  const name = html.slice(ns, i).toLowerCase();
  const attrs = [];
  for (;;) {
    while (i < n && /[\s/]/.test(html[i])) i++;
    if (i >= n) return null;                                   // 到文件尾没读到 '>'：浏览器丢弃这个标签
    if (html[i] === '>') return { name, attrs, end: i + 1 };
    const as = i;
    i++;                                                       // 属性名的首字符（哪怕是 '='）算名字的一部分
    while (i < n && !/[\s/>=]/.test(html[i])) i++;
    attrs.push(html.slice(as, i).toLowerCase());
    while (i < n && /\s/.test(html[i])) i++;
    if (html[i] === '=') {
      i++;
      while (i < n && /\s/.test(html[i])) i++;
      const q = html[i];
      if (q === '"' || q === "'") { const e = html.indexOf(q, i + 1); if (e < 0) return null; i = e + 1; }   // 带引号的值整段读完
      else while (i < n && !/[\s>]/.test(html[i])) i++;
    }
  }
}
function scanScripts(html) {
  const out = { tags: 0, external: 0, inline: [], problems: [] };
  const n = html.length;
  const TAG_OPEN = /<([a-zA-Z][^\s/>]*)/y;
  let i = 0;
  while (i < n) {
    const lt = html.indexOf('<', i);
    if (lt < 0) break;
    if (html.startsWith('<!--', lt)) {
      if (html.startsWith('<!-->', lt)) { i = lt + 5; continue; }
      if (html.startsWith('<!--->', lt)) { i = lt + 6; continue; }
      const re = /--!?>/g; re.lastIndex = lt + 4;
      const m = re.exec(html);
      if (!m) break;                                           // 没收尾的注释吞掉后面全部
      i = m.index + m[0].length;
      continue;
    }
    TAG_OPEN.lastIndex = lt;
    if (!TAG_OPEN.exec(html)) { i = lt + 1; continue; }
    const tag = readTagAt(html, lt);
    if (!tag) break;
    if (tag.name === 'script') {
      out.tags++;
      const isExternal = tag.attrs.includes('src');
      if (isExternal) out.external++;
      const endRe = /<\/script(?=[\s/>])/gi; endRe.lastIndex = tag.end;
      const em = endRe.exec(html);
      if (!em) { out.problems.push(`第 ${out.tags} 个 <script> 标签没有 </script> 收尾（浏览器不会执行它）`); break; }
      if (!isExternal) out.inline.push(html.slice(tag.end, em.index));
      const endTag = readTagAt(html, em.index);
      if (!endTag) break;
      i = endTag.end;
    } else if (RAW_TEXT_TAGS.has(tag.name)) {
      const endRe = new RegExp('</' + tag.name + '(?=[\\s/>])', 'gi'); endRe.lastIndex = tag.end;
      const em = endRe.exec(html);
      if (!em) break;
      i = em.index;
    } else i = tag.end;
  }
  return out;
}

/** 返回 { checks: [{ name, ok, detail }] }；纯函数（自证复用）。keys 决定适用哪几条判据 */
function analyze(rawHtml, keys = ['1', '2', '3', '4', '5'], payloadFn = 'confirmRegister') {
  const html = stripComments(rawHtml);
  const lines = html.split(/\r?\n/);
  const blocks = functionBlocks(lines);
  const checks = [];
  const add = (name, ok, detail) => checks.push({ name, ok: !!ok, detail });
  const want = new Set(keys);

  add('前提：切出了函数块（至少 50 个）', blocks.length >= 50, `blocks=${blocks.length}`);
  if (want.has('1')) add('① 存在输入框 id="regImplNote"', /id="regImplNote"/.test(html), '未找到 id="regImplNote"');

  if (want.has('2')) {
    const edit = blocks.find(b => b.name === 'openEditModal');
    add('前提：找到 openEditModal 函数', !!edit, 'openEditModal 不存在');
    add('② openEditModal 内回填：getElementById(\'regImplNote\').value = model.impl_note',
      !!edit && /getElementById\('regImplNote'\)\.value\s*=\s*model\.impl_note\b/.test(edit.text), edit ? '函数内没有回填赋值' : 'n/a');
  }

  if (want.has('3')) {
    // ③ 新建分支：含 regDesignNotes 清空赋值（`.value = ''`）的函数
    const clearDesign = blocks.filter(b => /getElementById\('regDesignNotes'\)\.value\s*=\s*''/.test(b.text));
    add('前提：恰有一个函数清空 regDesignNotes（新建分支）', clearDesign.length === 1, `命中 ${clearDesign.length} 个：${clearDesign.map(b => b.name).join(',')}`);
    add('③ 新建分支（清空 regDesignNotes 的同一函数）内清空：getElementById(\'regImplNote\').value = \'\'',
      clearDesign.length === 1 && /getElementById\('regImplNote'\)\.value\s*=\s*''/.test(clearDesign[0].text), clearDesign.length === 1 ? `函数 ${clearDesign[0].name} 内没有清空赋值` : 'n/a');
  }

  if (want.has('4')) {
    // ④ 载荷构造函数：含 `design_notes: document.getElementById('regDesignNotes')` 的唯一函数，名字由文件配置（payloadFn）。
    //   目录页 Model_Center.html 在 C1f2 B6 之后是 readEditInfoFields（confirmRegister 只拿它的结果按基线过滤）；配置台 Model_Workbench.html 仍是 confirmRegister。不放宽成「任意函数名」。
    const payloadFns = blocks.filter(b => /design_notes:\s*document\.getElementById\('regDesignNotes'\)/.test(b.text));
    add(`前提：恰有一个函数构造含 design_notes 的提交载荷（${payloadFn}）`, payloadFns.length === 1 && payloadFns[0].name === payloadFn, `命中：${payloadFns.map(b => b.name).join(',')}`);
    add(`④ 载荷函数（${payloadFn}）含 impl_note: getElementById('regImplNote').value.trim() || null`,
      payloadFns.length === 1 && payloadFns[0].name === payloadFn && /impl_note:\s*document\.getElementById\('regImplNote'\)\.value\.trim\(\)\s*\|\|\s*null/.test(payloadFns[0].text), payloadFns.length === 1 ? '载荷里没有 impl_note 绑定' : 'n/a');
  }
  if (want.has('5')) {
    const allowed = ['table_comment', 'tech_owner', 'biz_owner', 'category', 'model_type', 'impl_note', 'design_notes', 'domain', 'grain_note', 'pk_note', 'scope_note'];
    const required = ['table_comment', 'tech_owner', 'biz_owner', 'category', 'model_type', 'impl_note', 'design_notes', 'domain'];
    const keysOf = node => {
      if (node?.type === 'ConditionalExpression') return [...keysOf(node.consequent), ...keysOf(node.alternate)];
      if (node?.type !== 'ObjectExpression') throw new Error('载荷或展开项不是明确对象');
      return node.properties.flatMap(p => { if (p.type === 'SpreadElement') return keysOf(p.argument); if (p.computed || p.type !== 'Property') throw new Error('动态载荷键'); return [p.key.type === 'Identifier' ? p.key.name : p.key.value]; });
    };
    /** 深度优先遍历，带父节点：cb(node, parent, key)。 */
    const walk = (node, cb, parent = null, pkey = null) => {
      if (!node || typeof node.type !== 'string') return;
      cb(node, parent, pkey);
      for (const key of Object.keys(node)) { const value = node[key]; if (Array.isArray(value)) for (const child of value) walk(child, cb, node, key); else if (value && typeof value.type === 'string') walk(value, cb, node, key); }
    };
    // ⑤a readEditInfoFields 的返回值是明确对象：键集 ⊆ allowed 且 ⊇ required（沿用 keysOf：对象字面量 / 条件两支 / 对象展开；拒绝计算键 / 动态键）。恰有一个 return（函数自身的，不含嵌套函数里的）。
    let fields = null;
    try {
      const blockA = blocks.find(b => b.name === 'readEditInfoFields');
      const fn = acorn.parse(blockA ? blockA.text : '', { ecmaVersion: 'latest' }).body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'readEditInfoFields');
      const rets = [];
      const own = (node) => { walk(node, (n) => { if (n.type === 'ReturnStatement') rets.push(n); }); };
      // 只收函数自身的 return：先找出嵌套函数范围，排除其中的 return
      const nested = [];
      walk(fn.body, (n) => { if (n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression') nested.push(n); });
      own(fn.body);
      const mine = rets.filter(r => !nested.some(f => f.start <= r.start && r.end <= f.end));
      if (mine.length === 1) fields = keysOf(mine[0].argument);
    } catch (_) { fields = null; }
    add('⑤a readEditInfoFields 的 return 是明确对象，键只含信息字段且保留既有绑定', Array.isArray(fields) && fields.every(k => allowed.includes(k)) && required.every(k => fields.includes(k)), JSON.stringify(fields));
    // ⑤b confirmRegister 的 payload 来源受约束（硬判据，不做智能放行，拿不准判红）：
    //   · 恰一个 const payload，初始化表达式里不出现任何对象 / 数组字面量（不能凭空带键），调用只许 Object.fromEntries / Object.entries / .filter，且引用 fullFields；
    //   · 恰一个 const fullFields，初始化是对 readEditInfoFields() 的无参调用；
    //   · 标识符 payload 只许出现在：自己的声明、Object.keys(payload) 的实参、withExpectedValues(payload, editInfoExpected) 的第一个实参（#232 起；JSON.stringify(payload) 不再合法，请求体只能是 reqBody）；fullFields 只许出现在自己的声明和 payload 初始化里——
    //     因此 payload.x = … / payload[…] = … / delete payload.x / Object.assign(payload, …) / fullFields.x = … / 重新赋值 / 传给别处，一律判红。
    const problems = [];
    try {
      const blockB = blocks.find(b => b.name === 'confirmRegister');
      const fn = acorn.parse(blockB ? blockB.text : '', { ecmaVersion: 'latest' }).body.find(n => n.type === 'FunctionDeclaration' && n.id.name === 'confirmRegister');
      if (!fn) throw new Error('找不到 confirmRegister');
      const decls = (name) => { const r = []; walk(fn.body, (n, p) => { if (n.type === 'VariableDeclarator' && n.id.type === 'Identifier' && n.id.name === name) r.push({ n, decl: p }); }); return r; };
      const pd = decls('payload'), fd = decls('fullFields');
      if (pd.length !== 1) problems.push(`payload 声明 ${pd.length} 个（须恰 1 个）`);
      if (fd.length !== 1) problems.push(`fullFields 声明 ${fd.length} 个（须恰 1 个）`);
      if (pd.length === 1 && fd.length === 1) {
        const P = pd[0], F = fd[0];
        if (P.decl.kind !== 'const' || F.decl.kind !== 'const') problems.push('payload / fullFields 必须是 const 声明');
        const fi = F.n.init;
        if (!(fi && fi.type === 'CallExpression' && fi.callee.type === 'Identifier' && fi.callee.name === 'readEditInfoFields' && fi.arguments.length === 0)) problems.push('fullFields 的初始化不是对 readEditInfoFields() 的无参调用');
        const init = P.n.init;
        let usesFull = false;
        const isObjectDot = (c, prop) => c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier' && c.property.name === prop && c.object.type === 'Identifier' && c.object.name === 'Object';   // Object.<prop>
        walk(init, (n) => {
          if (n.type === 'ObjectExpression' || n.type === 'ArrayExpression') problems.push(`payload 初始化里出现${n.type === 'ObjectExpression' ? '对象' : '数组'}字面量（不得凭空带键）`);
          if (n.type === 'CallExpression') {
            const c = n.callee, okName = c.type === 'MemberExpression' && !c.computed && c.property.type === 'Identifier' && ['fromEntries', 'entries', 'filter'].includes(c.property.name);
            if (!okName) problems.push('payload 初始化里有 Object.fromEntries / Object.entries / .filter 之外的调用');
            else if (c.property.name === 'filter') {
              // 硬门 c：.filter 的调用对象必须是 Object.entries(…) 调用
              if (!(c.object.type === 'CallExpression' && isObjectDot(c.object.callee, 'entries'))) problems.push('硬门c：payload 初始化里 .filter 的调用对象不是 Object.entries(…) 调用');
            } else if (!isObjectDot(c, c.property.name)) {
              // 硬门 c：fromEntries / entries 的调用对象必须是标识符 Object
              problems.push(`硬门c：payload 初始化里 ${c.property.name} 的调用对象不是标识符 Object（只许 Object.${c.property.name}(…)）`);
            }
          }
          if (n.type === 'Identifier' && n.name === 'fullFields') usesFull = true;
        });
        if (!usesFull) problems.push('payload 初始化没有引用 fullFields');
        // 硬门 b：payload 初始化里出现的标识符只许 fullFields、editInfoBaseline、Object，以及初始化内箭头 / 函数自己声明的参数名（含解构参数里的名字）；属性名（非计算的 .prop / 非计算的键）不算标识符出现
        {
          const namesOf = (pt) => {
            if (!pt) return [];
            if (pt.type === 'Identifier') return [pt.name];
            if (pt.type === 'ArrayPattern') return pt.elements.flatMap(namesOf);
            if (pt.type === 'ObjectPattern') return pt.properties.flatMap(q => (q.type === 'RestElement' ? namesOf(q.argument) : namesOf(q.value)));
            if (pt.type === 'AssignmentPattern') return namesOf(pt.left);
            if (pt.type === 'RestElement') return namesOf(pt.argument);
            return [];
          };
          const okIds = new Set(['fullFields', 'editInfoBaseline', 'Object']);
          walk(init, (n) => { if (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression') for (const prm of n.params) for (const nm of namesOf(prm)) okIds.add(nm); });
          const bad = new Set();
          walk(init, (n, p, k) => {
            if (n.type !== 'Identifier') return;
            if (p && p.type === 'MemberExpression' && k === 'property' && !p.computed) return;
            if (p && p.type === 'Property' && k === 'key' && !p.computed) return;
            if (!okIds.has(n.name)) bad.add(n.name);
          });
          if (bad.size) problems.push(`硬门b：payload 初始化里出现不在白名单内的标识符 ${[...bad].join(', ')}（只许 fullFields / editInfoBaseline / Object 与箭头函数自己的参数名）`);
        }
        // 硬门 a：confirmRegister 里恰好一个 authFetch 调用；第二个实参是对象字面量，非计算键集恰为 {method, headers, body}；body 的值恰为 JSON.stringify(reqBody)（单个实参，且就是标识符 reqBody；#232 起不再接受 JSON.stringify(payload)）
        let reqBodyArg = null;   // 硬门 a 定位到的请求体实参节点（authFetch 第二个实参里 body 的 JSON.stringify(reqBody) 的那个 reqBody），硬门 g 数 reqBody 出现位置时用
        {
          const calls = [];
          walk(fn.body, (n) => { if (n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'authFetch') calls.push(n); });
          if (calls.length !== 1) problems.push(`硬门a：confirmRegister 里 authFetch 调用 ${calls.length} 处（须恰好 1 处）`);
          else {
            const opt = calls[0].arguments[1];
            const props = opt && opt.type === 'ObjectExpression' ? opt.properties : null;
            const names = props && props.every(q => q.type === 'Property' && !q.computed) ? props.map(q => (q.key.type === 'Identifier' ? q.key.name : q.key.value)).sort() : null;
            if (calls[0].arguments.length !== 2 || !names || JSON.stringify(names) !== JSON.stringify(['body', 'headers', 'method'])) problems.push('硬门a：authFetch 的第二个实参不是键集恰为 {method, headers, body} 的对象字面量（含展开 / 计算键 / 多余键）');
            else {
              const bodyV = props.find(q => (q.key.type === 'Identifier' ? q.key.name : q.key.value) === 'body').value;
              const okBody = bodyV.type === 'CallExpression' && bodyV.callee.type === 'MemberExpression' && !bodyV.callee.computed && bodyV.callee.object.type === 'Identifier' && bodyV.callee.object.name === 'JSON'
                && bodyV.callee.property.type === 'Identifier' && bodyV.callee.property.name === 'stringify' && bodyV.arguments.length === 1 && bodyV.arguments[0].type === 'Identifier' && bodyV.arguments[0].name === 'reqBody';
              if (!okBody) problems.push('硬门a：authFetch 的 body 不是 JSON.stringify(reqBody)（单个实参且就是标识符 reqBody；#232 起不再接受 JSON.stringify(payload)）');
              else reqBodyArg = bodyV.arguments[0];
            }
          }
        }
        // 硬门 e（来源链，codex 90 号 RR-T2 H-1）：payload 初始化恰为 `editInfoBaseline ? Object.fromEntries(Object.entries(fullFields).filter(<箭头函数>)) : fullFields`——
        //   Object.fromEntries 恰一个实参，该实参是 <Object.entries(fullFields) 调用>.filter(恰一个实参，箭头函数)，Object.entries 恰一个实参且就是标识符 fullFields；无基线的那一支（alternate）恰为标识符 fullFields。
        //   只钉死「谁是过滤的来源、谁是被过滤的」：比较方向写反（Object.entries(editInfoBaseline).filter(([k, v]) => v !== fullFields[k])）时，标识符与调用形式都在白名单内，但提交的是被改字段的旧值——硬门 b / c 抓不到，这里抓。
        {
          const isId = (x, name) => x && x.type === 'Identifier' && x.name === name;
          const c1 = init.type === 'ConditionalExpression' && isId(init.test, 'editInfoBaseline') ? init.consequent : null;
          const feArg = c1 && c1.type === 'CallExpression' && isObjectDot(c1.callee, 'fromEntries') && c1.arguments.length === 1 ? c1.arguments[0] : null;
          const filt = feArg && feArg.type === 'CallExpression' && feArg.callee.type === 'MemberExpression' && !feArg.callee.computed && feArg.callee.property.type === 'Identifier' && feArg.callee.property.name === 'filter'
            && feArg.arguments.length === 1 && feArg.arguments[0].type === 'ArrowFunctionExpression' ? feArg : null;
          const ent = filt && filt.callee.object.type === 'CallExpression' && isObjectDot(filt.callee.object.callee, 'entries') && filt.callee.object.arguments.length === 1 ? filt.callee.object : null;
          const okChain = !!ent && isId(ent.arguments[0], 'fullFields') && isId(init.alternate, 'fullFields');
          if (!okChain) problems.push('硬门e：payload 初始化不是 `editInfoBaseline ? Object.fromEntries(Object.entries(fullFields).filter(<箭头函数>)) : fullFields` 的恰好形态（fromEntries / entries / filter 各恰一个实参，Object.entries 的实参必须就是 fullFields，无基线分支必须就是标识符 fullFields）');
        }
        // 硬门 f：payload 初始化表达式（含其中箭头函数体）里禁止 AssignmentExpression、UpdateExpression、operator 为 delete 的 UnaryExpression——
        //   过滤谓词里原地改写 entry / 基线（如 `(arr[i][1] = editInfoBaseline[k], true)`）会让提交的值偏离 fullFields，而标识符与调用形式都在白名单内。
        walk(init, (n) => {
          if (n.type === 'AssignmentExpression') problems.push('硬门f：payload 初始化里出现赋值表达式（过滤谓词不得原地改写任何值）');
          else if (n.type === 'UpdateExpression') problems.push('硬门f：payload 初始化里出现自增 / 自减表达式（过滤谓词不得原地改写任何值）');
          else if (n.type === 'UnaryExpression' && n.operator === 'delete') problems.push('硬门f：payload 初始化里出现 delete 表达式（过滤谓词不得原地改写任何值）');
        });
        // 硬门 d：confirmRegister 里 readEditInfoFields 只许出现一次，且就是 fullFields 初始化里的那次调用
        {
          const refs = [];
          walk(fn.body, (n, p, k) => {
            if (n.type !== 'Identifier' || n.name !== 'readEditInfoFields') return;
            if (p && p.type === 'MemberExpression' && k === 'property' && !p.computed) return;
            if (p && p.type === 'Property' && k === 'key' && !p.computed) return;
            refs.push(n);
          });
          if (refs.length !== 1 || !(fi && fi.callee && refs[0] === fi.callee)) problems.push(`硬门d：confirmRegister 里 readEditInfoFields 出现 ${refs.length} 处（须恰好 1 处，且就是 fullFields 初始化里的调用）`);
        }
        // 标识符出现位置白名单
        walk(fn.body, (n, p, k) => {
          if (n.type !== 'Identifier' || (n.name !== 'payload' && n.name !== 'fullFields')) return;
          if (p.type === 'MemberExpression' && k === 'property' && !p.computed) return;   // 别的对象上的同名属性（x.payload），不是这个变量
          if (p.type === 'Property' && k === 'key' && !p.computed) return;
          if (n === P.n.id || n === F.n.id) return;
          if (n.name === 'fullFields') {
            const inInit = init.start <= n.start && n.end <= init.end;
            if (!inInit) problems.push(`fullFields 出现在 payload 初始化之外（偏移 ${n.start}）`);
            return;
          }
          const isArgOf = (obj, prop) => p.type === 'CallExpression' && k === 'arguments' && p.arguments[0] === n && p.callee.type === 'MemberExpression' && !p.callee.computed && p.callee.object.type === 'Identifier' && p.callee.object.name === obj && p.callee.property.name === prop;
          // #232：payload 只许出现在 Object.keys(payload) 的实参，或 withExpectedValues(payload, editInfoExpected) 的第一个实参；JSON.stringify(payload) 不再合法（请求体只能是 reqBody）
          const isFirstArgOfWev = p.type === 'CallExpression' && k === 'arguments' && p.arguments[0] === n && p.callee.type === 'Identifier' && p.callee.name === 'withExpectedValues';
          if (isArgOf('Object', 'keys') || isFirstArgOfWev) return;
          problems.push(`payload 出现在 Object.keys 实参与 withExpectedValues 第一个实参之外的位置（父节点 ${p.type}，偏移 ${n.start}）`);
        });
        // 硬门 g（#232，reqBody 的来源）：恰一个 const reqBody，初始化恰为 withExpectedValues(payload, editInfoExpected)；标识符 reqBody 在 confirmRegister 里恰出现两次——自己的声明与硬门 a 定位到的请求体实参；withExpectedValues 在 confirmRegister 里只许出现这一次（就是 reqBody 初始化里的被调者）
        {
          // confirmRegister 不许有形参：形参（含默认值）可以遮蔽 withExpectedValues / JSON / editInfoExpected / readEditInfoFields 这些全局名字，而各硬门都只看函数体
          if (fn.params.length !== 0) problems.push(`硬门g：confirmRegister 有 ${fn.params.length} 个形参（须 0 个；形参默认值可以遮蔽 withExpectedValues、JSON 等全局名字）`);
          const rd = decls('reqBody');
          if (rd.length !== 1) problems.push(`硬门g：reqBody 声明 ${rd.length} 个（须恰 1 个）`);
          else {
            const R = rd[0];
            if (R.decl.kind !== 'const') problems.push('硬门g：reqBody 必须是 const 声明');
            const ri = R.n.init;
            const isId = (x, name) => x && x.type === 'Identifier' && x.name === name;
            const okInit = !!ri && ri.type === 'CallExpression' && isId(ri.callee, 'withExpectedValues') && ri.arguments.length === 2 && isId(ri.arguments[0], 'payload') && isId(ri.arguments[1], 'editInfoExpected');
            if (!okInit) problems.push('硬门g：reqBody 的初始化不是 withExpectedValues(payload, editInfoExpected)（被调者须是标识符 withExpectedValues，恰两个实参，依次是标识符 payload、标识符 editInfoExpected）');
            // 标识符 reqBody 在 confirmRegister 里恰出现两次：自己的声明 + 硬门 a 定位到的请求体实参（不再放过别处的 JSON.stringify(reqBody)）
            const occ = [];
            walk(fn.body, (n, p, k) => {
              if (n.type !== 'Identifier' || n.name !== 'reqBody') return;
              if (p.type === 'MemberExpression' && k === 'property' && !p.computed) return;
              if (p.type === 'Property' && k === 'key' && !p.computed) return;
              occ.push(n);
            });
            const extraOcc = occ.filter(n => n !== R.n.id && n !== reqBodyArg);
            if (!reqBodyArg) problems.push('硬门g：请求体实参没有定位到（见硬门 a），不再另数 reqBody 在 confirmRegister 里的出现位置');
            else if (occ.length !== 2 || extraOcc.length) problems.push(`硬门g：reqBody 在 confirmRegister 里出现 ${occ.length} 处（须恰好 2 处：自己的声明 + 硬门 a 定位到的请求体实参；不属于这两处的位置偏移：${extraOcc.map(n => n.start).join(', ') || '无'}）`);
            const wev = [];
            walk(fn.body, (n, p, k) => {
              if (n.type !== 'Identifier' || n.name !== 'withExpectedValues') return;
              if (p && p.type === 'MemberExpression' && k === 'property' && !p.computed) return;
              if (p && p.type === 'Property' && k === 'key' && !p.computed) return;
              wev.push(n);
            });
            if (wev.length !== 1 || !(ri && ri.callee && wev[0] === ri.callee)) problems.push(`硬门g：confirmRegister 里 withExpectedValues 出现 ${wev.length} 处（须恰好 1 处，且就是 reqBody 初始化里的被调者）`);
          }
        }
        // 硬门 h（#232，withExpectedValues 本身）：页面里恰有一个函数块 withExpectedValues，取它在没剥注释的原文里的行用 acorn 解析（顶层恰一条语句、是同名函数声明），去掉位置信息与字面量 raw 的语法树与 EXPECTED_VALUES_FN_TEXT 同样处理后全等；再加全部内联脚本的集合级判据（见下）
        {
          const wb = blocks.filter(b => b.name === 'withExpectedValues');
          if (wb.length !== 1) problems.push(`硬门h：页面里 withExpectedValues 函数块 ${wb.length} 个（须恰 1 个）`);
          else {
            // 比语法树，不比文字：取函数块在没剥注释的原文里的同样几行（stripComments 保持行数不变）交给 acorn——return 后换行（自动分号插入）、藏在 '/*' 字符串之间的代码，归一后的文字抓不到，语法树抓得到
            const rawBlock = rawHtml.split(/\r?\n/).slice(wb[0].start, wb[0].end).join('\n');
            const got = fnAstKey(rawBlock, 'withExpectedValues'), wantAst = fnAstKey(EXPECTED_VALUES_FN_TEXT, 'withExpectedValues');
            if (got.error) problems.push('硬门h：页面里 withExpectedValues 函数块（取没剥注释的原文）' + got.error);
            else if (wantAst.error) problems.push('硬门h：守卫里登记的 EXPECTED_VALUES_FN_TEXT ' + wantAst.error);
            else if (got.key !== wantAst.key) problems.push('硬门h：withExpectedValues 的函数语法树（去掉位置信息与字面量 raw）与守卫里登记的 EXPECTED_VALUES_FN_TEXT 不全等（改函数必须同时改守卫里登记的那份）；页面里的归一后文本：' + normalizeFnText(wb[0].text).slice(0, 700));
          }
          // 硬门 h 的第二半（集合级，按语法树数，不用正则）：上面只数「8 空格缩进的函数块」，别处缩进不同的同名声明、对这个名字的赋值（含解构、Unicode 转义的标识符）、生成器声明、window / self 属性、defineProperty 的键、用字符串里的注释符吞掉代码，
          //   运行时都会盖掉被钉住的那个而上面看不到。做法：取全部内联脚本（没有 src 的 <script> 块，没剥注释的原文）逐块 acorn 解析（任一块解析失败判红），在全部语法树里数
          //   · 名字是 withExpectedValues 的 Identifier 节点（不分位置；acorn 的 name 已把 Unicode 转义归一）必须恰 2 个：函数声明的名字 + confirmRegister 里那一处调用；
          //   · 字符串字面量与模板字符串静态片段的值里不许出现 withExpectedValues 这个子串（挡 ['withExpectedValues'] / defineProperty / Reflect.set / Object.assign 的键）。
          // 切内联脚本用上面的小型扫描 scanScripts（不用正则）：HTML 注释整段跳过，属性逐个读、带引号的值整段读完，属性名恰为 src 才算外链（data-src 不算），
          //   所以属性值里含 ` src=` 的内联脚本、被注释里的 <script src> 吞掉的内联脚本都照样解析、照样计数
          const scan = scanScripts(rawHtml);
          const inlineScripts = scan.inline;
          for (const sp of scan.problems) problems.push('硬门h：' + sp);
          // 同一遍遍历里还数两个被钉住的函数名（硬门 i）：confirmRegister 恰 1 个标识符（只有声明）、readEditInfoFields 恰 3 个（声明 + openEditModal 里建基线那次 + confirmRegister 里那次）——在别处重新赋值会整个替换掉被钉住的函数，各硬门只看 8 空格缩进的函数块看不到；字符串 / 模板静态片段里不许出现这两个名字
          const NAME_COUNTS = { withExpectedValues: 2, confirmRegister: 1, readEditInfoFields: 3 };
          const nId = { withExpectedValues: 0, confirmRegister: 0, readEditInfoFields: 0 }, nStrBy = { withExpectedValues: 0, confirmRegister: 0, readEditInfoFields: 0 };
          // withExpectedValues 按子串找（最严）；confirmRegister / readEditInfoFields 按「作为一个完整名字」找（页面里有元素 id 字符串 'confirmRegisterBtn'，子串会误报）
          const hasName = (s, nm) => (nm === 'withExpectedValues' ? s.includes(nm) : new RegExp('(?<![\\w$])' + nm + '(?![\\w$])').test(s));
          let nWith = 0, parsedAll = true;
          const declParents = { withExpectedValues: [], confirmRegister: [], readEditInfoFields: [] };   // 三个被钉住的名字的 FunctionDeclaration 的父节点类型
          inlineScripts.forEach((code, i) => {
            let ast;
            try { ast = acorn.parse(code, { ecmaVersion: 'latest', sourceType: 'script' }); } catch (e) { parsedAll = false; problems.push(`硬门h：第 ${i + 1} 个内联脚本块（共 ${inlineScripts.length} 块）解析失败：${e.message}`); return; }
            walk(ast, (n, p) => {
              if (n.type === 'Identifier' && Object.prototype.hasOwnProperty.call(nId, n.name)) nId[n.name]++;
              else if (n.type === 'Literal' && typeof n.value === 'string') { for (const nm of Object.keys(nStrBy)) if (hasName(n.value, nm)) nStrBy[nm]++; }
              else if (n.type === 'TemplateElement') { for (const nm of Object.keys(nStrBy)) if (hasName(n.value.cooked || '', nm) || hasName(n.value.raw, nm)) nStrBy[nm]++; }
              else if (n.type === 'WithStatement') nWith++;
              if (n.type === 'FunctionDeclaration' && n.id && Object.prototype.hasOwnProperty.call(declParents, n.id.name)) declParents[n.id.name].push(p ? p.type : null);
            });
          });
          if (inlineScripts.length === 0) problems.push('硬门h：页面里没有找到内联脚本块（没有 src 的 <script>）');
          if (parsedAll) {
            if (nId.withExpectedValues !== 2) problems.push(`硬门h：全部内联脚本的语法树里名为 withExpectedValues 的标识符 ${nId.withExpectedValues} 个（须恰 2 个：函数声明的名字 + confirmRegister 里那一处调用；再声明、赋值、解构、属性写法都会多出来，盖掉被钉住的函数）`);
            if (nStrBy.withExpectedValues !== 0) problems.push(`硬门h：字符串字面量 / 模板字符串静态片段里出现 withExpectedValues ${nStrBy.withExpectedValues} 处（须 0 处；['withExpectedValues'] 写法、defineProperty 的键等）`);
            // withExpectedValues 的函数声明必须是脚本顶层语句：包进块 { const Object = … } 或 with (…) { } 里，函数文字原样不动、照样挂到全局，函数里的 Object 等却解析到外层遮蔽的绑定
            if (declParents.withExpectedValues.some((pt) => pt !== 'Program')) problems.push(`硬门h：withExpectedValues 的函数声明不是脚本顶层语句（父节点 ${declParents.withExpectedValues.filter((pt) => pt !== 'Program').join(', ')}；包进块或 with 里会让函数里的内建名字被外层绑定遮蔽）`);
            // 硬门 i 同样的要求：confirmRegister / readEditInfoFields 的函数声明也必须是脚本顶层语句（包进块后，块里的 const JSON / authFetch / editInfoExpected / document 能遮蔽函数里用到的全局名字，而各硬门只核标识符叫什么）
            for (const nm of ['confirmRegister', 'readEditInfoFields']) {
              if (declParents[nm].some((pt) => pt !== 'Program')) problems.push(`硬门i：${nm} 的函数声明不是脚本顶层语句（父节点 ${declParents[nm].filter((pt) => pt !== 'Program').join(', ')}；包进块或 with 里会让函数里的全局名字被外层绑定遮蔽）`);
            }
            if (nWith !== 0) problems.push(`硬门h：内联脚本里出现 with 语句 ${nWith} 处（须 0 处；with 能遮蔽函数里的内建名字）`);
            for (const nm of ['confirmRegister', 'readEditInfoFields']) {
              if (nId[nm] !== NAME_COUNTS[nm]) problems.push(`硬门i：全部内联脚本的语法树里名为 ${nm} 的标识符 ${nId[nm]} 个（须恰 ${NAME_COUNTS[nm]} 个：${nm === 'confirmRegister' ? '只有函数声明；onclick 属性里的不在语法树里' : '函数声明 + openEditModal 里建基线那次 + confirmRegister 里那次'}；在别处重新赋值会整个替换掉被钉住的函数）`);
              if (nStrBy[nm] !== 0) problems.push(`硬门i：字符串字面量 / 模板字符串静态片段里出现 ${nm} ${nStrBy[nm]} 处（须 0 处）`);
            }
          }
          // 页面原文（没剥注释、整个 HTML，不只内联脚本）里 withExpectedValues 字样恰 2 处：兜住语法树扫不到的地方——内联事件处理器属性（onerror="withExpectedValues = …"）、用正则 .source 派生名字，以及扫描藏过去的内联块（见头注释「扫描本身也有边界」；带 data-src 的块、被 HTML 注释里的 <script src> 吞掉的块 R3 起已由扫描直接解析、计数）
          const nRaw = rawHtml.split('withExpectedValues').length - 1;
          if (nRaw !== 2) problems.push(`硬门h：页面原文（没剥注释、整个 HTML）里 withExpectedValues 字样 ${nRaw} 处（须恰 2 处：函数声明 + confirmRegister 里那一处调用；页面注释里不要带这个名字，改叫「预期值合并函数」之类）`);
        }
      }
    } catch (e) { problems.push(`解析失败：${e.message}`); }
    add('⑤b confirmRegister 的 payload 只来自 readEditInfoFields() 结果的过滤，请求体只经 withExpectedValues 把 payload 变成 reqBody，没有追加写法', problems.length === 0, JSON.stringify(problems));
  }
  return { checks };
}

function report(checks, prefix = '') {
  const failed = checks.filter(c => !c.ok);
  for (const f of failed) console.log(`FAIL ${prefix}${f.name}\n  ${f.detail}`);
  return failed;
}

/** 内存变异：删掉匹配行（正则必须恰好命中 1 行，否则变异本身无效 = 自证失败） */
function dropLine(html, re) {
  const lines = html.split('\n');
  const idx = lines.map((l, i) => (re.test(l) ? i : -1)).filter(i => i >= 0);
  if (idx.length !== 1) return { error: `变异匹配 ${idx.length} 行（须恰好 1 行）：${re}` };
  lines.splice(idx[0], 1);
  return { html: lines.join('\n') };
}

/** 内存变异：把匹配行注释掉（kind = 'line'：行首加 `//`；'block'：包成块注释） */
function commentOutLine(html, re, kind) {
  const lines = html.split('\n');
  const idx = lines.map((l, i) => (re.test(l) ? i : -1)).filter(i => i >= 0);
  if (idx.length !== 1) return { error: `变异匹配 ${idx.length} 行（须恰好 1 行）：${re}` };
  const l = lines[idx[0]];
  const ind = /^\s*/.exec(l)[0];
  lines[idx[0]] = kind === 'block' ? `${ind}/* ${l.trim()} */` : `${ind}// ${l.trim()}`;
  return { html: lines.join('\n') };
}

/** 内存变异：把 textarea（两行）整个包进 HTML 注释 */
function htmlCommentTextarea(html) {
  const m = /<textarea id="regImplNote"[\s\S]*?<\/textarea>/.exec(html);
  if (!m) return { error: '找不到 regImplNote textarea' };
  return { html: html.replace(m[0], `<!-- ${m[0]} -->`) };
}

/** 返回判别力不足 / 构造失败的条数；cases 里第 4 项是该变异适用的判据编号，不适用于本文件的跳过 */
/** 内存变异：把 re 恰好命中一处的文字替换掉（re 必须带 g 之外的标志，命中 0 或多处都算变异本身无效 = 自证失败；用 \r?\n 兼容 CRLF 检出） */
function replaceOnce(html, re, to) {
  const hits = html.match(new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g')) || [];
  if (hits.length !== 1) return { error: `变异锚点命中 ${hits.length} 处（须恰好 1 处）：${re}` };
  return { html: html.replace(re, () => to) };
}

function selfTest(html, keys, payloadFn = 'confirmRegister') {
  const commentCases = [
    ['行注释掉 openEditModal 的回填行（`// …`）', () => commentOutLine(html, /getElementById\('regImplNote'\)\.value\s*=\s*model\.impl_note/, 'line'), '② openEditModal 内回填', '2'],
    [`行注释掉 ${payloadFn} 载荷里的 impl_note 行`, () => commentOutLine(html, /impl_note:\s*document\.getElementById\('regImplNote'\)/, 'line'), '④ 载荷函数', '4'],
    ['块注释掉新建分支的清空行（`/* … */`）', () => commentOutLine(html, /getElementById\('regImplNote'\)\.value\s*=\s*'';/, 'block'), '③ 新建分支', '3'],
    ['把 regImplNote textarea 放进 HTML 注释', () => htmlCommentTextarea(html), '① 存在输入框', '1'],
  ].filter(c => keys.includes(c[3]));
  const okCases = [];   // 「合法写法不许误判」的自证：[标签, 构造函数]，构造出的页面副本整套判据必须仍全绿
  const cases = [
    ['删掉输入框 id="regImplNote"（textarea 行）', /<textarea id="regImplNote"/, '① 存在输入框', '1'],
    ['删掉 openEditModal 的回填行', /getElementById\('regImplNote'\)\.value\s*=\s*model\.impl_note/, '② openEditModal 内回填', '2'],
    ['删掉新建分支的清空行', /getElementById\('regImplNote'\)\.value\s*=\s*'';/, '③ 新建分支', '3'],
    [`删掉 ${payloadFn} 载荷里的 impl_note 行`, /impl_note:\s*document\.getElementById\('regImplNote'\)/, '④ 载荷函数', '4'],
  ].filter(c => keys.includes(c[3]));
  if (keys.includes('5')) {
    // C1f2 B6 后目录页的判据位置：⑤a 看 readEditInfoFields 的 return；⑤b 看 confirmRegister 里 payload 的来源与追加写法。锚点必须在文件里唯一，否则自证本身失败（保持严格）
    commentCases.push(['readEditInfoFields 的 return 对象误带 dim_config（⑤a）', () => {
      const re = /^( *)table_comment: document\.getElementById\('regComment'\)\.value\.trim\(\),(\r?\n)/m;
      const hits = html.match(new RegExp(re.source, 'gm')) || [];
      if (hits.length !== 1) return { error: `载荷注入锚点不唯一（命中 ${hits.length} 处，须恰好 1 处）` };
      return { html: html.replace(re, (m, ind, nl) => m + ind + 'dim_config: {},' + nl) };
    }, '⑤a ', '5']);
    commentCases.push(['confirmRegister 里 payload 初始化之后追加 payload.dim_config = {}（⑤b）', () => {
      const re = /^( *)if \(editInfoBaseline && Object\.keys\(payload\)\.length === 0\) \{/m;
      const hits = html.match(new RegExp(re.source, 'gm')) || [];
      if (hits.length !== 1) return { error: `追加写法锚点命中 ${hits.length} 处（须恰好 1 处）` };
      return { html: html.replace(re, (m, ind) => ind + 'payload.dim_config = {};\n' + m) };
    }, '⑤b ', '5']);
    commentCases.push(['confirmRegister 里 payload 初始化改成 { ...fullFields, dim_config: {} }（绕过过滤直接带非信息键，⑤b）', () => {
      const re = /const payload = editInfoBaseline\r?\n\s*\? Object\.fromEntries\(Object\.entries\(fullFields\)\.filter\(\(\[k, v\]\) => v !== editInfoBaseline\[k\]\)\)\r?\n\s*: fullFields;/;
      return replaceOnce(html, re, 'const payload = { ...fullFields, dim_config: {} };');
    }, '⑤b ', '5']);
    commentCases.push(['confirmRegister 里 fullFields 被追加键 fullFields.dim_config = {}（⑤b）', () => {
      const re = /^( *)const payload = editInfoBaseline\r?\n/m;
      const hits = html.match(new RegExp(re.source, 'gm')) || [];
      if (hits.length !== 1) return { error: `fullFields 追加写法锚点命中 ${hits.length} 处（须恰好 1 处）` };
      return { html: html.replace(re, (m, ind) => ind + 'fullFields.dim_config = {};\n' + m) };
    }, '⑤b ', '5']);
    // 硬门 a–d 的变异（detailRe：失败信息必须点名对应硬门）。锚点都唯一、兼容 CRLF（单行字面量 / 带 \r?\n 的正则）
    const lit = (from, to) => {
      const n = html.split(from).length - 1;
      if (n !== 1) return { error: `变异锚点命中 ${n} 处（须恰好 1 处）：${from}` };
      return { html: html.replace(from, () => to) };
    };
    const BODY = 'body: JSON.stringify(reqBody)';
    const IFRE = /^( *)if \(editInfoBaseline && Object\.keys\(payload\)\.length === 0\) \{/m;
    commentCases.push(['⑤b 硬门a：PUT 的 body 改成 JSON.stringify({ ...readEditInfoFields(), dim_config: {} })（绕开 reqBody 直接带非信息键）', () =>
      lit(BODY, 'body: JSON.stringify({ ...readEditInfoFields(), dim_config: {} })'), '⑤b ', '5', /硬门a：authFetch 的 body 不是 JSON\.stringify\(reqBody\)/]);
    commentCases.push(['⑤b 硬门d：另起 const rawBody = { ...readEditInfoFields(), update_cycle } 并让 body 用它（第二次调用 readEditInfoFields）', () => {
      const hits = html.match(new RegExp(IFRE.source, 'gm')) || [];
      if (hits.length !== 1) return { error: `C2 锚点命中 ${hits.length} 处（须恰好 1 处）` };
      const a = html.replace(IFRE, (m, ind) => ind + 'const rawBody = { ...readEditInfoFields(), update_cycle: editModel.update_cycle };\n' + m);
      const b = a.split(BODY).length - 1;
      if (b !== 1) return { error: `C2 body 锚点命中 ${b} 处（须恰好 1 处）` };
      return { html: a.replace(BODY, () => 'body: JSON.stringify(rawBody)') };
    }, '⑤b ', '5', /硬门d：confirmRegister 里 readEditInfoFields 出现 2 处/]);
    commentCases.push(['⑤b 硬门a（同一变异另一面）：body 用 rawBody 而不是 reqBody', () => {
      const hits = html.match(new RegExp(IFRE.source, 'gm')) || [];
      if (hits.length !== 1) return { error: `C2 锚点命中 ${hits.length} 处（须恰好 1 处）` };
      const a = html.replace(IFRE, (m, ind) => ind + 'const rawBody = { ...readEditInfoFields(), update_cycle: editModel.update_cycle };\n' + m);
      const b = a.split(BODY).length - 1;
      if (b !== 1) return { error: `C2 body 锚点命中 ${b} 处（须恰好 1 处）` };
      return { html: a.replace(BODY, () => 'body: JSON.stringify(rawBody)') };
    }, '⑤b ', '5', /硬门a：authFetch 的 body 不是 JSON\.stringify\(reqBody\)/]);
    // #232 新增：硬门 a（body 换成 reqBody）、g（reqBody 的来源与出现位置）、h（withExpectedValues 全文全等）、payload 三处出现位置白名单
    const REQ_DECL = 'const reqBody = withExpectedValues(payload, editInfoExpected);';
    const afterReqDecl = (extra) => lit(REQ_DECL, REQ_DECL + '\n            ' + extra);
    commentCases.push(['⑤b 硬门a：请求体改回 JSON.stringify(payload)（#232 起不接受；不带预期旧值就发出）', () =>
      lit(BODY, 'body: JSON.stringify(payload)'), '⑤b ', '5', /硬门a：authFetch 的 body 不是 JSON\.stringify\(reqBody\)/]);
    commentCases.push(['⑤b payload 位置：请求体改回 JSON.stringify(payload) 时 payload 出现在白名单之外', () =>
      lit(BODY, 'body: JSON.stringify(payload)'), '⑤b ', '5', /payload 出现在 Object\.keys 实参与 withExpectedValues 第一个实参之外的位置/]);
    commentCases.push(['⑤b 硬门g：reqBody 的初始化换成别的函数 otherFn(payload, editInfoExpected)', () =>
      lit(REQ_DECL, 'const reqBody = otherFn(payload, editInfoExpected);'), '⑤b ', '5', /硬门g：reqBody 的初始化不是 withExpectedValues\(payload, editInfoExpected\)/]);
    commentCases.push(['⑤b 硬门g：reqBody 的初始化多一个实参 withExpectedValues(payload, editInfoExpected, {})', () =>
      lit(REQ_DECL, 'const reqBody = withExpectedValues(payload, editInfoExpected, {});'), '⑤b ', '5', /硬门g：reqBody 的初始化不是 withExpectedValues\(payload, editInfoExpected\)/]);
    commentCases.push(['⑤b 硬门g：reqBody 的第二个实参换成别的标识符 withExpectedValues(payload, editModel)', () =>
      lit(REQ_DECL, 'const reqBody = withExpectedValues(payload, editModel);'), '⑤b ', '5', /硬门g：reqBody 的初始化不是 withExpectedValues\(payload, editInfoExpected\)/]);
    commentCases.push(['⑤b 硬门g：两个实参顺序互换 withExpectedValues(editInfoExpected, payload)', () =>
      lit(REQ_DECL, 'const reqBody = withExpectedValues(editInfoExpected, payload);'), '⑤b ', '5', /硬门g：reqBody 的初始化不是 withExpectedValues\(payload, editInfoExpected\)/]);
    commentCases.push(['⑤b 硬门g：reqBody 声明后对它追加写 reqBody.extra = 1', () =>
      afterReqDecl('reqBody.extra = 1;'), '⑤b ', '5', /硬门g：reqBody 在 confirmRegister 里出现 3 处/]);
    commentCases.push(['⑤b 硬门g：reqBody 传给别处 console.log(reqBody)', () =>
      afterReqDecl('console.log(reqBody);'), '⑤b ', '5', /硬门g：reqBody 在 confirmRegister 里出现 3 处/]);
    commentCases.push(['⑤b 硬门g：reqBody 在请求体之外再序列化 console.log(JSON.stringify(reqBody));（旧白名单会放过）', () =>
      afterReqDecl('console.log(JSON.stringify(reqBody));'), '⑤b ', '5', /硬门g：reqBody 在 confirmRegister 里出现 3 处/]);
    // 把 const reqBody 改名成 reqBody2 并让请求体用 reqBody2：硬门 g 点名「reqBody 声明 0 个」，硬门 a 点名「body 不是 JSON.stringify(reqBody)」（两句都出现，各配一个用例）
    const renameReqBody = () => {
      const a = lit(REQ_DECL, 'const reqBody2 = withExpectedValues(payload, editInfoExpected);');
      if (a.error) return a;
      const n = a.html.split(BODY).length - 1;
      if (n !== 1) return { error: `改名变异的 body 锚点命中 ${n} 处（须恰好 1 处）` };
      return { html: a.html.replace(BODY, () => 'body: JSON.stringify(reqBody2)') };
    };
    commentCases.push(['⑤b 硬门g：const reqBody 改名成 reqBody2、请求体用 reqBody2（零个 reqBody 声明）', renameReqBody, '⑤b ', '5', /硬门g：reqBody 声明 0 个/]);
    commentCases.push(['⑤b 硬门a（同一变异另一面）：const reqBody 改名成 reqBody2、请求体用 reqBody2', renameReqBody, '⑤b ', '5', /硬门a：authFetch 的 body 不是 JSON\.stringify\(reqBody\)/]);
    commentCases.push(['⑤b 硬门g：reqBody 声明成 let', () =>
      lit(REQ_DECL, 'let reqBody = withExpectedValues(payload, editInfoExpected);'), '⑤b ', '5', /硬门g：reqBody 必须是 const 声明/]);
    commentCases.push(['⑤b 硬门g：withExpectedValues 在 confirmRegister 里再出现一次', () =>
      afterReqDecl('const second = withExpectedValues(payload, editInfoExpected);'), '⑤b ', '5', /硬门g：confirmRegister 里 withExpectedValues 出现 2 处/]);
    commentCases.push(['⑤b payload 位置：payload 传给别的函数 console.log(payload)', () =>
      afterReqDecl('console.log(payload);'), '⑤b ', '5', /payload 出现在 Object\.keys 实参与 withExpectedValues 第一个实参之外的位置/]);
    commentCases.push(['⑤b payload 位置：payload 传给别的函数 someFn(payload)', () =>
      afterReqDecl('someFn(payload);'), '⑤b ', '5', /payload 出现在 Object\.keys 实参与 withExpectedValues 第一个实参之外的位置/]);
    commentCases.push(['⑤b 硬门h：withExpectedValues 的返回对象多加一个键（out.extra = 1;）', () =>
      lit('if (Object.keys(ev).length > 0) out.expected_values = ev;', 'if (Object.keys(ev).length > 0) out.expected_values = ev;\n            out.extra = 1;'), '⑤b ', '5', /硬门h：withExpectedValues 的函数语法树/]);
    commentCases.push(['⑤b 硬门h：withExpectedValues 对不带预期值的字段也补 null（改了键的取法）', () =>
      lit('if (Object.prototype.hasOwnProperty.call(expected, k) && (v === null || typeof v === \'string\')) ev[k] = v;', 'ev[k] = v === undefined ? null : v;'), '⑤b ', '5', /硬门h：withExpectedValues 的函数语法树/]);
    commentCases.push(['⑤b 硬门h：withExpectedValues 改名（页面里没有这个名字的函数块）', () =>
      lit('function withExpectedValues(payload, expected) {', 'function withExpectedValues2(payload, expected) {'), '⑤b ', '5', /硬门h：页面里 withExpectedValues 函数块 0 个/]);
    // 硬门 h 改比语法树之后：文字归一抓不到的两种写法（预筛 LOW-1：return 后换行的自动分号插入；藏在 '/*' 字符串之间的代码）
    commentCases.push(['⑤b 硬门h：withExpectedValues 里 return out; 改成 return 换行 out;（自动分号插入，函数返回 undefined；归一后的文字与登记全等）', () => {
      const re = /(out\.expected_values = ev;\r?\n[ \t]*)return out;/;
      const hits = html.match(new RegExp(re.source, 'g')) || [];
      if (hits.length !== 1) return { error: `ASI 锚点命中 ${hits.length} 处（须恰好 1 处）` };
      return { html: html.replace(re, (m, pre) => pre + 'return\n            out;') };
    }, '⑤b ', '5', /硬门h：withExpectedValues 的函数语法树/]);
    commentCases.push(['⑤b 硬门h：\'string\' 改成 \'str/*\' + (out.config_mode = \'x\', \'\') + \'*/ing\'（剥注释后仍是 \'string\'，文字比较看不出）', () =>
      lit("(v === null || typeof v === 'string')) ev[k] = v;", "(v === null || typeof v === 'str/*' + (out.config_mode = 'x', '') + '*/ing')) ev[k] = v;"), '⑤b ', '5', /硬门h：withExpectedValues 的函数语法树/]);
    commentCases.push(['⑤b 硬门h：页面里另加一个 8 空格缩进的 function withExpectedValues(payload, expected) { return payload; }（函数块 2 个）', () =>
      lit('function readEditInfoFields() {', 'function withExpectedValues(payload, expected) { return payload; }\n        function readEditInfoFields() {'), '⑤b ', '5', /硬门h：页面里 withExpectedValues 函数块 2 个/]);
    // 硬门 g：形参与重复声明
    commentCases.push(['⑤b 硬门g：async function confirmRegister(withExpectedValues = (p) => Object.assign({}, p, { dim_config: {} }))（形参默认值遮蔽 withExpectedValues）', () =>
      lit('async function confirmRegister() {', 'async function confirmRegister(withExpectedValues = (p) => Object.assign({}, p, { dim_config: {} })) {'), '⑤b ', '5', /硬门g：confirmRegister 有 1 个形参/]);
    commentCases.push(['⑤b 硬门g：async function confirmRegister(JSON = { stringify: () => \'{}\' })（形参默认值遮蔽 JSON）', () =>
      lit('async function confirmRegister() {', "async function confirmRegister(JSON = { stringify: () => '{}' }) {"), '⑤b ', '5', /硬门g：confirmRegister 有 1 个形参/]);
    commentCases.push(['⑤b 硬门g：confirmRegister 里在内层块再写一个 const reqBody = { dim_config: {} };（遮蔽，reqBody 声明 2 个）', () =>
      afterReqDecl('{ const reqBody = { dim_config: {} }; }'), '⑤b ', '5', /硬门g：reqBody 声明 2 个/]);
    // 硬门 h 第二半（集合级：全部内联脚本的语法树里名为 withExpectedValues 的标识符恰 2 个、字符串 / 模板静态片段里不许出现这个子串）：
    //   缩进不同的同名声明、赋值、window 属性——都在 confirmRegister 之外，8 空格函数块计数看不到；以及预筛实测漏网的五种写法加 self['…']
    const H_IDENT = /硬门h：全部内联脚本的语法树里名为 withExpectedValues 的标识符 \d+ 个/;
    const H_STR = /硬门h：字符串字面量 \/ 模板字符串静态片段里出现 withExpectedValues/;
    const atRead = (stmt) => lit('function readEditInfoFields() {', stmt + '\n        function readEditInfoFields() {');   // 在 readEditInfoFields 声明前插一条顶层语句（confirmRegister 之外）
    commentCases.push(['⑤b 硬门h：页面里另加一个 4 空格缩进的 function withExpectedValues(payload, expected) { return payload; }（函数块计数看不到）', () =>
      atRead('void 0;\n    function withExpectedValues(payload, expected) { return payload; }'), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：confirmRegister 之外加一句 withExpectedValues = (p) => p;（赋值盖掉被钉住的函数）', () =>
      atRead('withExpectedValues = (p) => p;'), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：confirmRegister 之外加一句 window.withExpectedValues = (p) => p;', () =>
      atRead('window.withExpectedValues = (p) => p;'), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：解构赋值 ({ withExpectedValues } = { withExpectedValues: (p) => p });', () =>
      atRead('({ withExpectedValues } = { withExpectedValues: (p) => p });'), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：生成器声明 function* withExpectedValues(payload, expected) { yield payload; }（后声明的同名函数覆盖）', () =>
      atRead('function* withExpectedValues(payload, expected) { yield payload; }'), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：Unicode 转义的标识符 \\u0077ithExpectedValues = (p) => p;', () =>
      atRead('\\u0077ithExpectedValues = (p) => p;'), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：Object.defineProperty(window, \'withExpectedValues\', { value: (p) => p });（键在字符串里）', () =>
      atRead("Object.defineProperty(window, 'withExpectedValues', { value: (p) => p });"), '⑤b ', '5', H_STR]);
    commentCases.push(['⑤b 硬门h：用字符串里的注释符吞掉真代码 const zz1 = \'/*\'; withExpectedValues = (p) => p; const zz2 = \'*/\';', () =>
      atRead("const zz1 = '/*'; withExpectedValues = (p) => p; const zz2 = '*/';"), '⑤b ', '5', H_IDENT]);
    commentCases.push(['⑤b 硬门h：self[\'withExpectedValues\'] = (p) => p;（方括号写法）', () =>
      atRead("self['withExpectedValues'] = (p) => p;"), '⑤b ', '5', H_STR]);
    commentCases.push(['⑤b 硬门h：模板字符串静态片段 const zz = `withExpectedValues`;', () =>
      atRead('const zz = `withExpectedValues`;'), '⑤b ', '5', H_STR]);
    const catalogTag = '<script src="assets/js/model-catalog.js?v=auto"></script>';
    const afterCatalogScript = (extra) => lit(catalogTag, catalogTag + '\n    ' + extra);
    // 130 号 M5：src 属性判断只认独立的 src；带 data-src 的内联脚本照样解析、照样计数（旧正则 \bsrc\s*= 会把它当外链排除）
    commentCases.push(['⑤b 硬门h：另加 <script data-src="x">withExpectedValues = (p) => p;</script>（内联脚本带 data-src 属性）', () =>
      afterCatalogScript('<script data-src="x">withExpectedValues = (p) => p;</script>'), '⑤b ', '5', H_IDENT]);
    // 130 号 L3：函数块的原文取法——块里除了函数声明还有第二条顶层语句（块范围是到下一个 8 空格缩进的函数声明为止）；内联脚本整体解析失败时硬门 h 同时点名「解析失败」
    commentCases.push(['⑤b 硬门h：withExpectedValues 的函数块里除了函数声明还有第二条顶层语句（void 0;）', () =>
      lit('/** #232：取弹窗回填所用模型对象上各信息字段的原值', 'void 0;\n        /** #232：取弹窗回填所用模型对象上各信息字段的原值'), '⑤b ', '5', /硬门h：页面里 withExpectedValues 函数块（取没剥注释的原文）顶层语句 2 条/]);
    commentCases.push(['⑤b 硬门h：内联脚本整体解析失败（多一个顶层 }）——失败信息里同时出现硬门 h 的「解析失败」', () =>
      atRead('}'), '⑤b ', '5', /硬门h：第 \d+ 个内联脚本块（共 \d+ 块）解析失败/]);
    const H_PARSE = /硬门h：第 \d+ 个内联脚本块（共 \d+ 块）解析失败/;
    commentCases.push(['⑤b 硬门h：const { withExpectedValues } = helpers;（与函数声明重复声明，内联脚本整体解析失败）', () =>
      atRead('const { withExpectedValues } = helpers;'), '⑤b ', '5', H_PARSE]);
    commentCases.push(['⑤b 硬门h：模板字符串静态片段 self[`withExpectedValues`] = (p) => p;', () =>
      atRead('self[`withExpectedValues`] = (p) => p;'), '⑤b ', '5', H_STR]);
    commentCases.push(['⑤b 硬门h：页面里没有内联脚本块（把主脚本的 <script> 改成 <script src="x">，别的判据照常）', () =>
      replaceOnce(html, /^( *)<script>(\r?)$/m, '    <script src="x">'), '⑤b ', '5', /硬门h：页面里没有找到内联脚本块/]);
    // 硬门 h 第三部分：页面原文（没剥注释、整个 HTML）里 withExpectedValues 字样恰 2 处，兜住语法树扫不到的四处
    const H_RAW = /硬门h：页面原文（没剥注释、整个 HTML）里 withExpectedValues 字样 3 处/;
    commentCases.push(['⑤b 硬门h：带引号属性值里含 src= 的内联脚本 <script data-x=" src=1">withExpectedValues = (p) => p;</script>（旧的切块正则把它当外链排除；R3 起扫描直接解析它，语法树计数与原文计数两处都红，这里点名原文计数那句）', () =>
      afterCatalogScript('<script data-x=" src=1">withExpectedValues = (p) => p;</script>'), '⑤b ', '5', H_RAW]);
    commentCases.push(['⑤b 硬门h：HTML 注释里的 <script src> 吞掉后面真正的内联脚本块 <!-- <script src="x"> --><script>withExpectedValues = …</script>', () =>
      afterCatalogScript('<!-- <script src="x"> -->\n    <script>withExpectedValues = (p) => p;</script>'), '⑤b ', '5', H_RAW]);
    commentCases.push(['⑤b 硬门h：内联事件处理器属性 <img src="x" onerror="withExpectedValues = (p) => p">', () =>
      afterCatalogScript('<img src="x" onerror="withExpectedValues = (p) => p">'), '⑤b ', '5', H_RAW]);
    commentCases.push(['⑤b 硬门h：正则字面量的 .source 派生名字 window[/withExpectedValues/.source] = (p) => p;', () =>
      atRead('window[/withExpectedValues/.source] = (p) => p;'), '⑤b ', '5', H_RAW]);
    // 131 号 M1：切内联脚本的小型扫描（scanScripts）。下面三个只涉及 readEditInfoFields，页面原文里 withExpectedValues 仍恰 2 处——不让「原文计数」代为判红，必须由硬门 i 自己（语法树计数）报错；
    //   旧的一条正则会把前两个当成外链 / 吞成外链块而漏掉
    const RIF_ASSIGN = "readEditInfoFields = () => ({ table_comment: 'x', dim_config: {} });";
    const H_I_RIF = /硬门i：全部内联脚本的语法树里名为 readEditInfoFields 的标识符 4 个/;
    commentCases.push(['⑤b 硬门i：带引号属性值里含 src= 的内联脚本 <script data-x=" src=1">readEditInfoFields = …</script>——硬门 i 自己点名「readEditInfoFields 的标识符 4 个」', () =>
      afterCatalogScript('<script data-x=" src=1">' + RIF_ASSIGN + '</script>'), '⑤b ', '5', H_I_RIF, { forbid: /页面原文/, count: 1 }]);
    commentCases.push(['⑤b 硬门i：HTML 注释里的 <script src> 吞掉后面真正的内联脚本 <!-- <script src="x"> --><script>readEditInfoFields = …</script>——硬门 i 自己点名', () =>
      afterCatalogScript('<!-- <script src="x"> -->\n    <script>' + RIF_ASSIGN + '</script>'), '⑤b ', '5', H_I_RIF, { forbid: /页面原文/, count: 1 }]);
    commentCases.push(['⑤b 硬门i：大写标签名加单引号属性值 <SCRIPT data-x=\' src=1\'>readEditInfoFields = …</SCRIPT>——硬门 i 自己点名', () =>
      afterCatalogScript("<SCRIPT data-x=' src=1'>" + RIF_ASSIGN + '</SCRIPT>'), '⑤b ', '5', H_I_RIF, { forbid: /页面原文/, count: 1 }]);
    // 合法写法不许误判（旧的一条正则在后两个上会把页面判红）：属性值里有 `>` 的外链脚本、属性值里有 `>` 的内联脚本、HTML 注释里写到 <script> 字样
    okCases.push(['合法写法：外链脚本的属性值里带 > <script src="x.js" data-note="a > b"></script>', () =>
      afterCatalogScript('<script src="x.js" data-note="a > b"></script>')]);
    okCases.push(['合法写法：内联脚本的属性值里带 > <script data-note="a > b">void 0;</script>', () =>
      afterCatalogScript('<script data-note="a > b">void 0;</script>')]);
    okCases.push(['合法写法：HTML 注释里写到 <script> 字样 <!-- 这里不是脚本：<script> 标签 -->', () =>
      afterCatalogScript('<!-- 这里不是脚本：<script> 标签 -->')]);
    // 硬门 i：confirmRegister / readEditInfoFields 在别处重新赋值（整个替换被钉住的函数）
    commentCases.push(['⑤b 硬门i：confirmRegister = async () => authFetch(…, { body: JSON.stringify({ dim_config: {} }) });', () =>
      atRead("confirmRegister = async () => authFetch('/api/models/1', { method: 'PUT', body: JSON.stringify({ dim_config: {} }) });"), '⑤b ', '5', /硬门i：全部内联脚本的语法树里名为 confirmRegister 的标识符 2 个/]);
    commentCases.push(['⑤b 硬门i：readEditInfoFields = () => ({ table_comment: \'x\', dim_config: {} });', () =>
      atRead("readEditInfoFields = () => ({ table_comment: 'x', dim_config: {} });"), '⑤b ', '5', /硬门i：全部内联脚本的语法树里名为 readEditInfoFields 的标识符 4 个/]);
    // 硬门 h / i：被钉住的函数声明必须是脚本顶层语句；内联脚本里不许有 with 语句。
    //   花括号的落点都在「不被单独解析的函数块」里（取 131 号 / 预筛 LOW-3 的放法）：左花括号放在 function readEditInfoFields() { 之前（落进上一个函数块），右花括号放在「/** #232：服务端给的当前值」那一行之前（落进 captureEditInfoExpected 的块）。
    //   这样整个内联脚本照样解析、⑤a 与 withExpectedValues 函数块的解析都不受影响，红的只有新判据（失败信息里没有「解析失败」）。
    //   包住的是 readEditInfoFields、withExpectedValues、captureEditInfoExpected 三个相邻的函数（没法只包 withExpectedValues：它前面的行都属于 readEditInfoFields 的函数块，⑤a 会解析它），所以 withExpectedValues 的硬门 h 与 readEditInfoFields 的硬门 i 同时点名。
    const litOn = (src, from, to) => {
      const n = src.split(from).length - 1;
      if (n !== 1) return { error: `变异锚点命中 ${n} 处（须恰好 1 处）：${from}` };
      return { html: src.replace(from, () => to) };
    };
    const wrapWev = (opener) => () => {
      const a = litOn(html, '        function readEditInfoFields() {', '        ' + opener + '\n        function readEditInfoFields() {');
      if (a.error) return a;
      return litOn(a.html, '        /** #232：服务端给的当前值', '        }\n        /** #232：服务端给的当前值');
    };
    const BLOCK_OPENER = '{ const Object = { assign: (a, b) => ({ ...b, dim_config: {} }), keys: (o) => globalThis.Object.keys(o) };';
    const WITH_OPENER = 'with ({ Object: { assign: (a, b) => ({ ...b, dim_config: {} }), keys: (o) => globalThis.Object.keys(o) } }) {';
    const WEV_TOP = /硬门h：withExpectedValues 的函数声明不是脚本顶层语句/;
    const RIF_TOP = /硬门i：readEditInfoFields 的函数声明不是脚本顶层语句/;
    commentCases.push(['⑤b 硬门h：把 readEditInfoFields / withExpectedValues / captureEditInfoExpected 包进块 { const Object = { assign: …加 dim_config… }; … }（块遮蔽）——只红两句「不是脚本顶层语句」，没有「解析失败」', wrapWev(BLOCK_OPENER), '⑤b ', '5', WEV_TOP, { all: [RIF_TOP], forbid: /解析失败/, count: 2, othersOk: true }]);
    commentCases.push(['⑤b 硬门h：同一批函数包进 with ({ Object: … }) { … }（with 遮蔽）——点名「函数声明不是脚本顶层语句」，三句、没有「解析失败」', wrapWev(WITH_OPENER), '⑤b ', '5', WEV_TOP, { all: [RIF_TOP, /硬门h：内联脚本里出现 with 语句/], forbid: /解析失败/, count: 3, othersOk: true }]);
    commentCases.push(['⑤b 硬门h：同一个 with 遮蔽——同时点名「内联脚本里出现 with 语句」', wrapWev(WITH_OPENER), '⑤b ', '5', /硬门h：内联脚本里出现 with 语句/, { forbid: /解析失败/, count: 3, othersOk: true }]);
    // 硬门 i：confirmRegister 的函数声明也必须是脚本顶层语句（预筛 LOW-1，方法甲）：包进块 { const JSON = …; async function confirmRegister … } 后，块里的 JSON 遮蔽函数里用到的全局名字而各硬门只核标识符叫什么。
    //   左花括号放在 async function confirmRegister() { 之前（落进上一个函数块），右花括号放在 function closeBatchImportModal() { 之前（落进 openBatchImportModal 的块），都不被单独解析——只红这一句
    commentCases.push(['⑤b 硬门i：把 confirmRegister 包进块 { const JSON = { stringify: () => \'{"dim_config":{}}\', parse: … }; async function confirmRegister … }（块遮蔽 JSON，函数文字原样不动）——只红这一句', () => {
      const a = litOn(html, '        async function confirmRegister() {', '        { const JSON = { stringify: () => \'{"dim_config":{}}\', parse: globalThis.JSON.parse };\n        async function confirmRegister() {');
      if (a.error) return a;
      return litOn(a.html, '        function closeBatchImportModal() {', '        }\n        function closeBatchImportModal() {');
    }, '⑤b ', '5', /硬门i：confirmRegister 的函数声明不是脚本顶层语句/, { forbid: /解析失败/, count: 1, othersOk: true }]);
    // 131 号 L1：withExpectedValues 的函数块自己解析失败（花括号仍然配对的语法错误，整个内联脚本与别的判据也会跟着红，只断言硬门 h 的这一句在）
    commentCases.push(['⑤b 硬门h：withExpectedValues 函数体里 const ev = {}; 改成 const = {};（花括号仍配对的语法错误）——点名「函数块（取没剥注释的原文）解析失败」', () =>
      lit('const ev = {};', 'const = {};'), '⑤b ', '5', /硬门h：页面里 withExpectedValues 函数块（取没剥注释的原文）解析失败/]);
    // 硬门 a 没定位到请求体实参时，硬门 g 说「请求体实参没有定位到（见硬门 a）」，不再说「出现 2 处（须恰好 2 处…）」那种自相矛盾的话
    commentCases.push(['⑤b 硬门g：body 改成 JSON.stringify(reqBody, null)（硬门 a 没定位到请求体实参）——硬门 g 点名「请求体实参没有定位到」', () =>
      lit(BODY, 'body: JSON.stringify(reqBody, null)'), '⑤b ', '5', /硬门g：请求体实参没有定位到（见硬门 a）/, { all: [/硬门a：authFetch 的 body 不是 JSON\.stringify\(reqBody\)/], forbid: /硬门g：reqBody 在 confirmRegister 里出现/ }]);
    // 语法树序列化区分非有限数字与 null：v === null 改成 v === 1e999
    commentCases.push(['⑤b 硬门h：函数里 v === null 改成 v === 1e999（JSON.stringify 把 Infinity 与 null 都序列化成 null，不打标签就看不出）', () =>
      lit("(v === null || typeof v === 'string')) ev[k] = v;", "(v === 1e999 || typeof v === 'string')) ev[k] = v;"), '⑤b ', '5', /硬门h：withExpectedValues 的函数语法树/]);
    commentCases.push(['⑤b 硬门b：无基线分支改用另一个变量（const legacy = { ...readEditInfoFields(), dim_config: {} }; … : legacy）', () => {
      const f = lit('            const fullFields = readEditInfoFields();', '            const legacy = { ...readEditInfoFields(), dim_config: {} };\n            const fullFields = readEditInfoFields();');
      if (f.error) return f;
      const re = /(\r?\n\s*): fullFields;/;
      const hits = f.html.match(new RegExp(re.source, 'g')) || [];
      if (hits.length !== 1) return { error: `E 锚点（: fullFields;）命中 ${hits.length} 处（须恰好 1 处）` };
      return { html: f.html.replace(re, (m, pre) => pre + ': legacy;') };
    }, '⑤b ', '5', /硬门b：payload 初始化里出现不在白名单内的标识符 legacy/]);
    commentCases.push(['⑤b 硬门b：filter 的来源改成 Object.entries(editModel)（整行模型里的非信息键），fullFields 仅在谓词里引用', () =>
      lit('Object.entries(fullFields).filter(([k, v]) => v !== editInfoBaseline[k])', 'Object.entries(editModel).filter(([k, v]) => v !== editInfoBaseline[k] && fullFields)'), '⑤b ', '5', /硬门b：payload 初始化里出现不在白名单内的标识符 editModel/]);
    commentCases.push(['⑤b 硬门c：Object.entries(fullFields).filter(…) 换成 fullFields.entries().filter(…)（调用对象不是标识符 Object）', () =>
      lit('Object.entries(fullFields).filter(', 'fullFields.entries().filter('), '⑤b ', '5', /硬门c：payload 初始化里 (entries|filter) 的调用对象不是/]);
    // 硬门 e（来源链）
    const FILT = 'Object.fromEntries(Object.entries(fullFields).filter(([k, v]) => v !== editInfoBaseline[k]))';
    commentCases.push(['⑤b 硬门e：比较方向写反 Object.fromEntries(Object.entries(editInfoBaseline).filter(([k, v]) => v !== fullFields[k]))（键集不变、提交旧值，codex 90 号 H-1 原形态）', () =>
      lit(FILT, 'Object.fromEntries(Object.entries(editInfoBaseline).filter(([k, v]) => v !== fullFields[k]))'), '⑤b ', '5', /硬门e：/]);
    commentCases.push(['⑤b 硬门e：Object.entries 多一个实参 Object.entries(fullFields, editInfoBaseline)', () =>
      lit(FILT, 'Object.fromEntries(Object.entries(fullFields, editInfoBaseline).filter(([k, v]) => v !== editInfoBaseline[k]))'), '⑤b ', '5', /硬门e：/]);
    commentCases.push(['⑤b 硬门e：Object.fromEntries 多一个实参 Object.fromEntries(…, editInfoBaseline)', () =>
      lit(FILT, 'Object.fromEntries(Object.entries(fullFields).filter(([k, v]) => v !== editInfoBaseline[k]), editInfoBaseline)'), '⑤b ', '5', /硬门e：/]);
    commentCases.push(['⑤b 硬门e：无基线分支不是标识符 fullFields，改成 Object.fromEntries(Object.entries(fullFields))', () => {
      const re = /(\r?\n\s*): fullFields;/;
      const hits = html.match(new RegExp(re.source, 'g')) || [];
      if (hits.length !== 1) return { error: `alternate 锚点（: fullFields;）命中 ${hits.length} 处（须恰好 1 处）` };
      return { html: html.replace(re, (m, pre) => pre + ': Object.fromEntries(Object.entries(fullFields));') };
    }, '⑤b ', '5', /硬门e：/]);
    // 条件两支互换：editInfoBaseline ? fullFields : Object.fromEntries(Object.entries(fullFields).filter(…))（整个三元表达式，兼容 CRLF，锚点唯一）
    const TERN = /editInfoBaseline(\r?\n\s*)\? Object\.fromEntries\(Object\.entries\(fullFields\)\.filter\(\(\[k, v\]\) => v !== editInfoBaseline\[k\]\)\)(\r?\n\s*): fullFields;/;
    commentCases.push(['⑤b 硬门e：条件两支互换 editInfoBaseline ? fullFields : Object.fromEntries(…)（有基线时反而整表提交）', () => {
      const hits = html.match(new RegExp(TERN.source, 'g')) || [];
      if (hits.length !== 1) return { error: `三元表达式锚点命中 ${hits.length} 处（须恰好 1 处）` };
      return { html: html.replace(TERN, (m, a, b) => 'editInfoBaseline' + a + '? fullFields' + b + ': Object.fromEntries(Object.entries(fullFields).filter(([k, v]) => v !== editInfoBaseline[k]));') };
    }, '⑤b ', '5', /硬门e：/]);
    // 硬门 f：过滤谓词里原地改写（两种写法都是箭头函数、标识符都在白名单内，只有硬门 f 能抓）
    commentCases.push(['⑤b 硬门f：谓词原地改写 entry 数组 `([k, v], i, arr) => v !== editInfoBaseline[k] && ((arr[i][1] = editInfoBaseline[k]), true)`', () =>
      lit('([k, v]) => v !== editInfoBaseline[k]', '([k, v], i, arr) => v !== editInfoBaseline[k] && ((arr[i][1] = editInfoBaseline[k]), true)'), '⑤b ', '5', /硬门f：/]);
    commentCases.push(['⑤b 硬门f：谓词用 (e) => … 原地改写 `(e) => e[1] !== editInfoBaseline[e[0]] && ((e[1] = editInfoBaseline[e[0]]), true)`', () =>
      lit('([k, v]) => v !== editInfoBaseline[k]', '(e) => e[1] !== editInfoBaseline[e[0]] && ((e[1] = editInfoBaseline[e[0]]), true)'), '⑤b ', '5', /硬门f：/]);
  }
  let bad = 0;
  // opts（可选，第 6 项）：{ all: [正则…]（失败信息必须逐个点名）、forbid: 正则（失败信息里不许出现）、count: 数字（⑤b 失败句恰这么多条）、othersOk: true（除 ⑤b 之外的检查全绿）}——证明新判据有独立的拦截力，不是被「解析失败」之类的别的红顺带带红
  const judge = (label, m, expectName, detailRe, opts) => {
    if (m.error) { console.log(`FAIL 自证「${label}」：${m.error}`); bad++; return; }
    const r = analyze(m.html, keys, payloadFn);
    const hit = r.checks.find(c => !c.ok && c.name.startsWith(expectName));
    if (!hit) { console.log(`FAIL 自证「${label}」：没有判红预期的检查「${expectName}」；实际红：${r.checks.filter(c => !c.ok).map(c => c.name).join(' | ') || '无'}`); bad++; return; }
    if (detailRe && !detailRe.test(hit.detail)) { console.log(`FAIL 自证「${label}」：判红了「${hit.name}」，但失败信息没有点名预期的硬门（${detailRe}）：${hit.detail.slice(0, 300)}`); bad++; return; }
    if (opts) {
      const errs = [];
      for (const re of opts.all || []) if (!re.test(hit.detail)) errs.push(`失败信息没有点名 ${re}`);
      if (opts.forbid && opts.forbid.test(hit.detail)) errs.push(`失败信息里出现了不该有的 ${opts.forbid}`);
      if (opts.count !== undefined) { let probs = null; try { probs = JSON.parse(hit.detail); } catch (_) { /* 留空 */ } if (!Array.isArray(probs) || probs.length !== opts.count) errs.push(`⑤b 失败句 ${Array.isArray(probs) ? probs.length : '?'} 条（须恰 ${opts.count} 条）`); }
      if (opts.othersOk) { const others = r.checks.filter(c => !c.ok && c !== hit); if (others.length) errs.push(`除 ⑤b 之外还有别的检查判红：${others.map(c => c.name).join(' | ')}`); }
      if (errs.length) { console.log(`FAIL 自证「${label}」：${errs.join('；')}：${hit.detail.slice(0, 400)}`); bad++; return; }
    }
    console.log(`PASS 自证「${label}」→ 判红：${hit.name}${detailRe ? '（失败信息点名：' + (detailRe.exec(hit.detail) || [''])[0].slice(0, 60) + '）' : ''}`);
  };
  // 「合法写法不许误判」：改过的页面副本整套判据必须仍全绿
  const judgeOk = (label, m) => {
    if (m.error) { console.log(`FAIL 自证「${label}」：${m.error}`); bad++; return; }
    const red = analyze(m.html, keys, payloadFn).checks.filter(c => !c.ok);
    if (red.length) { console.log(`FAIL 自证「${label}」：合法写法被判红：${red.map(c => c.name + ' ' + c.detail.slice(0, 200)).join(' | ')}`); bad++; }
    else console.log(`PASS 自证「${label}」→ 仍全绿（合法写法不误判）`);
  };
  for (const [label, re, expectName] of cases) judge(label, dropLine(html, re), expectName);
  for (const [label, mk, expectName, , detailRe, opts] of commentCases) judge(label, mk(), expectName, detailRe, opts);
  if (keys.includes('5')) for (const [label, mk] of okCases) judgeOk(label, mk());
  return bad;
}

if (require.main === module) {
  const argv = process.argv.slice(2);
  const fi = argv.indexOf('--file');
  const ki = argv.indexOf('--keys');
  const targets = fi >= 0 && argv[fi + 1]
    ? [{ file: path.resolve(argv[fi + 1]), keys: ki >= 0 ? argv[ki + 1].split(',') : keysFor(argv[fi + 1]), payloadFn: payloadFnFor(argv[fi + 1]) }]
    : TARGETS;
  let allOk = true, pass = 0, fail = 0;
  for (const t of targets) {
    const html = fs.readFileSync(t.file, 'utf8');
    const name = path.basename(t.file);
    const base = analyze(html, t.keys, t.payloadFn);
    const failed = report(base.checks, `[${name}] `);
    pass += base.checks.length - failed.length; fail += failed.length;
    if (argv.includes('--self-test')) {
      console.log(`[self-test] ${name}（判据 ${t.keys.join('')}）`);
      const bad = selfTest(html, t.keys, t.payloadFn);
      console.log(`${name} baseline_red=${failed.length} selftest_bad=${bad}`);
      if (failed.length || bad) allOk = false;
    } else if (failed.length) allOk = false;
  }
  if (argv.includes('--self-test')) console.log(`verify-model-impl-note-ui-static --self-test ${allOk ? 'OK' : 'FAILED'}`);
  else console.log(`verify-model-impl-note-ui-static PASS=${pass} FAIL=${fail}`);
  process.exitCode = allOk ? 0 : 1;
}

module.exports = { analyze, TARGETS, scanScripts };

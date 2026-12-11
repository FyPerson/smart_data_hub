#!/usr/bin/env node
/**
 * 「模型配置台」导航项已删除的静态守卫（纯 node，不起服务）。文件名沿用 #77 C3c 的旧名（run-verify-family.js 按这个名字登记）。
 *
 * 背景：#77 C3c 曾在每个带「数据中心」下拉的页面里，「模型中心」之后加了一项「模型配置台」。#121 C5b-2（2026-11-29，方案 v1.1 D27 / 冻结做法 F8）把这一项
 *   从 18 个页面整项删掉：模型页属于模型中心，不再单独占一个导航项；模型页（Model_Workbench.html）自己的导航把当前页高亮放在「模型中心」一项上，
 *   写法与目录页（Model_Center.html）逐字相同。导航是每页各抄一份的手写 HTML，删漏 / 多删 / 高亮放错都很容易，所以用本守卫钉死。
 *
 * 判据（只在每页 <nav class="navbar … </nav> 切片内判断，先去掉 HTML 注释；切片终点用结构锚 </nav>，不对全页做正则）：
 *   ① 页面集合：EXPECTED_PAGES（16 页）里每页都必须在 git 可见的 public/*.html 集合里（缺哪页报哪页）；git 可见集合里「数据中心」下拉（.nav-dropdown-menu）
 *      含 /Model_Center.html 链接的页面集合 必须等于 EXPECTED_PAGES（多一页少一页都红）；每页「含 /Model_Center.html 的下拉块」必须恰好 1 个；
 *   ② 没有这一项：每页整个 <nav> 切片内不出现模型页的文件名 Model_Workbench.html（不分大小写、不管 href 怎么写——相对路径、./ 前缀、带查询串、单引号都算；
 *      下拉里、下拉外都算）；整个 <nav> 切片内不出现「模型配置台」四个字（没带链接的文字也判红）；
 *   ③ 「模型中心」项的位置：它后面紧跟的那一项每页都必须是「指标中心」（/Metrics.html，写死的值——所有页面一起多删一项时页与页之间仍然一致，所以不用页间比较）；
 *      「模型中心」项与下一项之间只允许空白；另外各页「模型中心」项自身（去掉高亮样式属性、去空白后）与按文件名排序的第一页逐字相等；
 *   ④ 高亮：「模型中心」项带高亮样式的页面恰为 Model_Center.html 与 Model_Workbench.html 两个，其余 15 页都不带；这两页那一项（带高亮、去空白后）逐字相同；
 *      「数据中心」下拉触发器（<button class="nav-dropdown-trigger">）的高亮规则不变：属于这个分组的 5 页（TRIGGER_HIGHLIGHT_PAGES：资产中心 / 建设总览 / 指标中心 /
 *      模型中心 / 模型页）必须带且写法去空白后逐字相等，其余页不得带。
 *
 * 证明什么：当前 16 页的导航里都没有指向模型页的入口（导航切片里不出现它的文件名，也不出现「模型配置台」这几个字）；「模型中心」之后紧跟的是「指标中心」；
 *   模型页的当前页高亮落在「模型中心」上、与目录页同写法，其余页不带高亮。
 * 不证明什么：①不证明导航里其余各项（文字、图标、顺序、其余页的触发器之外的样式）正确——只钉「模型中心」项自身与它的下一项是哪一项；②不看导航之外的页面内容
 *   （注释、页面文案里提到「模型配置台」不在本守卫范围内）；③不防故意绕过（脚本动态生成导航、非 <a> 元素、<nav> 之外另放入口）；④不证明点「模型中心」之后的行为，浏览器里的
 *   跳转与高亮由目录页 / 模型页的浏览器套件看。
 *
 * 文件集合取 `git ls-files`，不扫磁盘全量（磁盘上被忽略 / 未跟踪的文件会让守卫随本机漂移，见 guard_static_analysis_gotchas 坑 32）。所以新加的页面在 `git add` 之前
 *   本守卫看不见；已跟踪而磁盘上被删掉的页面，读文件时直接抛错退出（非 0，不会假绿）。读页面后先把 CRLF 换成 LF，再做匹配。
 * 用法：node scripts/verify-model-workbench-nav-static.js [--self-test]
 * 威胁模型：只防「诚实漏改 / 多删 / 放错 / 写错」，不防故意绕过。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const CENTER = 'Model_Center.html';
const WORKBENCH = 'Model_Workbench.html';
const CENTER_HREF = '/Model_Center.html';
const WORKBENCH_HREF = '/Model_Workbench.html';
const WORKBENCH_LABEL = '模型配置台';
/** 模型页的文件名（不分大小写；导航切片里出现就算指向它的一处） */
const WORKBENCH_FILE_RE = /model_workbench\.html/i;
/** 「模型中心」后面紧跟的那一项：钉死是「指标中心」（16 页一起多删一项时，页与页之间互相一致也要判红；C5b-2 预筛 L1） */
const NEXT_AFTER_CENTER_HREF = '/Metrics.html';
const EXPECTED_PAGES = [
  'Asset_Center.html', 'Dashboard.html', 'Data_Collab.html', 'Data_Correction.html', 'Issue_Lite.html', 'Issue_Tracker.html', 'IT_Ledger.html',
  // 2026-12-11：Legacy_Archive.html 随历史台账归档页删除移出清单（清单现为 16 页）
  'Metrics.html', 'Model_Center.html', 'Periodic_Fetch.html', 'Quick_Log.html', 'Statistics.html',
  'Sys_Build.html', 'Sys_Iteration.html', 'Model_Workbench.html',
  // 2026-12-10：#205 故障记录新页（Incident_Record.html）带「数据中心」下拉，登记在此（页面进版本库后本守卫才看得见它）
  'Incident_Record.html',
  // #121 C3g（2026-11-26）：Model_Workbench.html 是新模型页（导航块原样抄自旧配置台）；C5b-2 起它的当前页高亮落在「模型中心」项上
];
/** 「数据中心」下拉触发器带高亮的页面：资产中心 / 建设总览 / 指标中心 / 模型中心 / 模型页这五页属于该分组（现状如此，写进清单锁住） */
const TRIGGER_HIGHLIGHT_PAGES = ['Asset_Center.html', 'Dashboard.html', 'Metrics.html', 'Model_Center.html', 'Model_Workbench.html'];
/** 「模型中心」项带当前页高亮的页面：目录页与模型页（C5b-2） */
const CENTER_HIGHLIGHT_PAGES = [CENTER, WORKBENCH];

const squash = (t) => t.replace(/\s+/g, '');
/** 高亮样式：目录页 / 模型页给「本页项」加的 style="color:#d97706; font-weight:600;" */
const HL_RE = /\sstyle="[^"]*(?:#d97706|font-weight:\s*600)[^"]*"/;
const stripHighlight = (tag) => tag.replace(HL_RE, '');

/** 取 <nav class="navbar … </nav> 切片（先去掉 HTML 注释）；没有 navbar 返回 null */
function navSlice(html) {
  const h = html.replace(/<!--[\s\S]*?-->/g, '');
  const s = h.indexOf('<nav class="navbar');
  if (s < 0) return null;
  const e = h.indexOf('</nav>', s);
  return e < 0 ? null : h.slice(s, e);
}
/** 从 start 处的 <div …> 起，按 <div> 深度配对到匹配的 </div>，返回 { inner, end }（inner 不含外层标签；end = </div> 之后的位置） */
function matchDiv(text, openStart, openLen) {
  let depth = 1; const tag = /<div\b|<\/div>/g; tag.lastIndex = openStart + openLen; let t;
  while ((t = tag.exec(text))) {
    if (t[0] === '</div>') { depth--; if (depth === 0) return { inner: text.slice(openStart + openLen, t.index), end: t.index + t[0].length }; } else depth++;
  }
  return null;
}
/** 切片里所有 .nav-dropdown-menu 块：{ inner, start }（start = 菜单起始标签在切片里的位置） */
function dropdownMenus(nav) {
  const out = [];
  const re = /<div\b[^>]*class="[^"]*\bnav-dropdown-menu\b[^"]*"[^>]*>/g; let m;
  while ((m = re.exec(nav))) { const b = matchDiv(nav, m.index, m[0].length); if (b) out.push({ inner: b.inner, start: m.index }); }
  return out;
}
/** 块里的 <a …>…</a> 列表：{ open, full, href, label, start, end }（start / end 是在块内的位置） */
function anchors(block) {
  const out = [];
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/g; let m;
  while ((m = re.exec(block))) {
    const href = (m[1].match(/\bhref="([^"]*)"/) || [])[1] || '';
    out.push({ open: '<a' + m[1] + '>', full: m[0], href, label: m[2].replace(/<[^>]*>/g, '').replace(/\s+/g, ' ').trim(), start: m.index, end: m.index + m[0].length });
  }
  return out;
}
/** 页面导航信息：{ nav, menus（含 /Model_Center.html 的下拉块列表，每个 { block, anchors, trigger }）}；没有 navbar 返回 null */
function pageNav(html) {
  const nav = navSlice(html);
  if (!nav) return null;
  const menus = [];
  for (const d of dropdownMenus(nav)) {
    const a = anchors(d.inner);
    if (!a.some(x => x.href === CENTER_HREF)) continue;
    // 触发器 = 该下拉块之前最近的 <button class="nav-dropdown-trigger …>
    const before = nav.slice(0, d.start); const ti = before.lastIndexOf('<button class="nav-dropdown-trigger');
    const trigger = ti < 0 ? null : before.slice(ti, before.indexOf('>', ti) + 1);
    menus.push({ block: d.inner, anchors: a, trigger });
  }
  return { nav, menus };
}

/** pages：{ 文件名: html }；返回问题列表 */
function check(pages) {
  const probs = [];
  const found = [];
  const centerPlain = {}; const centerFull = {}; const nextHref = {}; const triggers = {};
  for (const name of EXPECTED_PAGES) if (!(name in pages)) probs.push(`① ${name} 在清单里，但不在 git 可见的 public/*.html 集合里（页面被删 / 改名 / 未加入版本库）`);
  for (const name of Object.keys(pages).sort()) {
    const pn = pageNav(pages[name]);
    if (!pn || !pn.menus.length) continue;
    found.push(name);
    if (pn.menus.length !== 1) { probs.push(`① ${name}：含 ${CENTER_HREF} 的「数据中心」下拉块应恰好 1 个，实得 ${pn.menus.length}`); }
    const menu = pn.menus[0]; const a = menu.anchors;
    const ci = a.findIndex(x => x.href === CENTER_HREF);
    // ② 没有这一项：整个 <nav> 内（下拉里、下拉外）链接 0 个，文字也不出现
    //   不认「某一种 href 写法」：<nav> 切片里只要出现模型页的文件名（不分大小写）就算一处——相对路径、./ 前缀、带查询串、单引号、等号两边有空格都逃不掉（C5b-2 预筛 M1）
    const dropdownWb = a.filter(x => WORKBENCH_FILE_RE.test(x.open)).length;
    const navWbCount = (pn.nav.match(new RegExp(WORKBENCH_FILE_RE.source, 'gi')) || []).length;
    if (dropdownWb !== 0) probs.push(`② ${name}：下拉里 ${WORKBENCH_HREF} 链接应为 0 个，实得 ${dropdownWb}`);
    if (navWbCount !== 0) probs.push(`② ${name}：整个 <nav> 内 ${WORKBENCH_HREF} 链接总数应为 0，实得 ${navWbCount}`);
    if (pn.nav.includes(WORKBENCH_LABEL)) probs.push(`② ${name}：导航里不应出现文字「${WORKBENCH_LABEL}」（不带链接也不行）`);
    // ③ 「模型中心」项后面紧跟的那一项 + 项自身逐字相等
    const next = a[ci + 1];
    nextHref[name] = next ? next.href : '（没有下一项）';
    if (next && !/^\s*$/.test(menu.block.slice(a[ci].end, next.start))) probs.push(`③ ${name}：「模型中心」项与下一项之间只允许空白，实得「${menu.block.slice(a[ci].end, next.start).replace(/\s+/g, ' ').trim().slice(0, 60)}」`);
    centerPlain[name] = squash(stripHighlight(a[ci].full));
    centerFull[name] = squash(a[ci].full);
    // ④ 高亮：「模型中心」项只有目录页与模型页带
    const wantCenterHl = CENTER_HIGHLIGHT_PAGES.includes(name);
    const gotCenterHl = HL_RE.test(a[ci].open);
    if (gotCenterHl !== wantCenterHl) probs.push(`④ ${name}：「模型中心」项高亮应为 ${wantCenterHl}，实得 ${gotCenterHl}`);
    // ④ 触发器高亮
    const trig = menu.trigger;
    if (trig === null) probs.push(`④ ${name}：没找到「数据中心」下拉触发器（<button class="nav-dropdown-trigger">）`);
    else {
      const has = HL_RE.test(trig); const want = TRIGGER_HIGHLIGHT_PAGES.includes(name);
      if (has !== want) probs.push(`④ ${name}：「数据中心」下拉触发器高亮应为 ${want}，实得 ${has}`);
      if (has) triggers[name] = squash((trig.match(HL_RE) || [''])[0]);
    }
  }
  // ① 页面集合双向
  for (const n of EXPECTED_PAGES) if (n in pages && !found.includes(n)) probs.push(`① ${n} 在清单里，但没找到含 ${CENTER_HREF} 的「数据中心」下拉（页面缺失或导航被改）`);
  for (const n of found) if (!EXPECTED_PAGES.includes(n)) probs.push(`① ${n} 带有含 ${CENTER_HREF} 的导航下拉，却不在 EXPECTED_PAGES 清单里（新增了带导航的页面？请登记，并确认没有「${WORKBENCH_LABEL}」项）`);
  // ③ 下一项每页都必须是「指标中心」（钉死的值，不是页与页之间比）；「模型中心」项自身逐字相等（参照页取文件名排序的第一页）
  const names = Object.keys(nextHref).sort();
  if (names.length) {
    const refName = names[0];
    for (const n of names) {
      if (nextHref[n] !== NEXT_AFTER_CENTER_HREF) probs.push(`③ ${n}：「模型中心」后紧跟的那一项是 ${nextHref[n]}，应为 ${NEXT_AFTER_CENTER_HREF}（多删或少删了一项？）`);
      if (n !== refName && centerPlain[n] !== centerPlain[refName]) probs.push(`③ ${n}：「模型中心」项（去高亮、去空白后）与 ${refName} 不逐字相等`);
    }
  }
  // ④ 目录页与模型页的「模型中心」项（带高亮）逐字相同
  if (centerFull[CENTER] !== undefined && centerFull[WORKBENCH] !== undefined && centerFull[CENTER] !== centerFull[WORKBENCH]) probs.push(`④ ${CENTER} 与 ${WORKBENCH} 的「模型中心」项（带高亮、去空白后）不逐字相同`);
  // ④ 触发器高亮写法两页（目录页 / 模型页）一致，且五页互相一致
  if (triggers[CENTER] !== undefined && triggers[WORKBENCH] !== undefined && triggers[CENTER] !== triggers[WORKBENCH]) probs.push(`④ ${CENTER} 与 ${WORKBENCH} 的「数据中心」下拉触发器高亮写法不一致`);
  const tn = Object.keys(triggers).sort();
  for (const n of tn.slice(1)) if (triggers[n] !== triggers[tn[0]]) probs.push(`④ ${n}：「数据中心」下拉触发器高亮写法与 ${tn[0]} 不一致`);
  return probs;
}

function loadPages() {
  const r = spawnSync('git', ['ls-files', '--', 'public/*.html'], { cwd: ROOT, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('git ls-files 失败：' + (r.stderr || r.status));
  const files = r.stdout.split('\n').map(s => s.trim()).filter(Boolean).filter(f => /^public\/[^/]+\.html$/.test(f));
  if (!files.length) throw new Error('git ls-files 无输出，疑似不在仓库内运行（或 public/*.html 都没进版本库）');
  const pages = {};
  for (const f of files) pages[path.basename(f)] = fs.readFileSync(path.join(ROOT, f), 'utf8').replace(/\r\n/g, '\n');
  return pages;
}

function selfTest(pages) {
  const base = check(pages);
  if (base.length) { console.log('[self-test] 对照组（未变异）应全绿，实得：\n  ' + base.join('\n  ')); return 1; }
  console.log('[self-test] 对照组（未变异）全绿');
  const CENTER_A_RE = /<a href="\/Model_Center\.html"[^>]*>[\s\S]*?<\/a>/;
  const METRICS_A_RE = /\n?[ \t]*<a href="\/Metrics\.html"[^>]*>[\s\S]*?<\/a>/;
  const mut = (name, fn) => (p) => { const q = { ...p }; q[name] = fn(q[name]); if (q[name] === p[name]) throw new Error('变异没有改动 ' + name); return q; };
  const HLSTYLE = ' style="color:#d97706; font-weight:600;"';
  const SVG_ATTR = ' viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"';
  const WB_LINES = '<line x1="21" y1="4" x2="14" y2="4"/><line x1="10" y1="4" x2="3" y2="4"/><line x1="21" y1="12" x2="12" y2="12"/><line x1="8" y1="12" x2="3" y2="12"/><line x1="21" y1="20" x2="16" y2="20"/><line x1="12" y1="20" x2="3" y2="20"/><line x1="14" y1="2" x2="14" y2="6"/><line x1="8" y1="10" x2="8" y2="14"/><line x1="16" y1="18" x2="16" y2="22"/>';
  /** 被删掉的那一项原样（单行写法 / 多行写法），变异里加回去用 */
  const ITEM_ONE = '<a href="/Model_Workbench.html"><svg' + SVG_ATTR + '>' + WB_LINES + '</svg>' + WORKBENCH_LABEL + '</a>';
  const ITEM_MULTI = '<a href="/Model_Workbench.html">\n    <svg' + SVG_ATTR + '>\n        ' + WB_LINES.split('/>').filter(Boolean).map(s => s + '/>').join('\n        ') + '\n    </svg>\n    ' + WORKBENCH_LABEL + '\n</a>';
  /** 在「模型中心」项之后插入文本 */
  const afterCenter = (ins) => (h) => h.replace(CENTER_A_RE, (x) => x + '\n' + ins);
  /** 在「指标中心」项之后（下拉末尾）插入文本 */
  const afterMetrics = (ins) => (h) => h.replace(METRICS_A_RE, (x) => x + '\n' + ins);
  /** 给「模型中心」项加 / 去高亮 */
  const addCenterHl = (h) => h.replace('<a href="/Model_Center.html">', '<a href="/Model_Center.html"' + HLSTYLE + '>');
  const delCenterHl = (h) => h.replace('<a href="/Model_Center.html"' + HLSTYLE + '>', '<a href="/Model_Center.html">');
  /** 复制「数据中心」下拉容器（<div class="nav-dropdown"> … 匹配的 </div>，且其中含 Model_Center 链接）紧跟在原容器之后 */
  const dupDropdown = (h) => {
    const re = /<div class="nav-dropdown">/g; let m;
    while ((m = re.exec(h))) { const b = matchDiv(h, m.index, m[0].length); if (b && b.inner.includes('href="/Model_Center.html"')) return h.slice(0, b.end) + '\n' + h.slice(m.index, b.end) + h.slice(b.end); }
    throw new Error('没找到数据中心下拉容器');
  };
  // 每条：[标签, 变异函数, 预期判据前缀, 不应出现的前缀（可选）]
  //   判红时必须至少有一条问题以预期前缀开头（前缀带页面名与那一句的开头），否则自测失败并打印实际问题；给了第四项时，还必须没有以它开头的问题
  const muts = [
    // ② 没有这一项
    ['某页（多行页）把这一项加回下拉里', mut('Asset_Center.html', afterCenter(ITEM_MULTI)), '② Asset_Center.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['某页（单行页）把这一项加回下拉里', mut('Quick_Log.html', afterCenter(ITEM_ONE)), '② Quick_Log.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['某页在下拉外的导航顶层加回这一项', mut('Dashboard.html', h => { const i = h.indexOf('</nav>'); return h.slice(0, i) + ITEM_ONE + '\n' + h.slice(i); }), '② Dashboard.html：整个 <nav> 内', '② Dashboard.html：下拉里'],
    ['某页导航里只加回文字「模型配置台」不带链接', mut('Statistics.html', h => { const i = h.indexOf('</nav>'); return h.slice(0, i) + '<span>' + WORKBENCH_LABEL + '</span>\n' + h.slice(i); }), '② Statistics.html：导航里不应出现文字「模型配置台」', '② Statistics.html：整个 <nav> 内'],
    ['模型页把这一项加回下拉里', mut(WORKBENCH, afterCenter(ITEM_MULTI)), '② Model_Workbench.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    // ② 换个写法、不紧跟「模型中心」（放在指标中心之后，③ 判不到）、文字也不叫「模型配置台」（预筛 M1 实测旧判据全部判绿的六种）
    ['下拉末尾加一项：相对路径', mut('Dashboard.html', afterMetrics('<a href="Model_Workbench.html">建模</a>')), '② Dashboard.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['下拉末尾加一项：./ 前缀', mut('Dashboard.html', afterMetrics('<a href="./Model_Workbench.html">建模</a>')), '② Dashboard.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['下拉末尾加一项：带查询串', mut('Dashboard.html', afterMetrics('<a href="/Model_Workbench.html?mode=dev">新建模型</a>')), '② Dashboard.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['下拉末尾加一项：文件名小写', mut('Quick_Log.html', afterMetrics('<a href="/model_workbench.html">建模</a>')), '② Quick_Log.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['下拉末尾加一项：单引号', mut('Metrics.html', afterMetrics("<a href='/Model_Workbench.html'>建模</a>")), '② Metrics.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    ['下拉末尾加一项：等号两边有空格', mut('Statistics.html', afterMetrics('<a href = "/Model_Workbench.html">建模</a>')), '② Statistics.html：下拉里 /Model_Workbench.html 链接应为 0 个'],
    // ③ 16 页一起多删一项：页与页之间互相一致，靠钉死的「下一项应为指标中心」判红（预筛 L1）
    ['16 页一起把「指标中心」也删了', (p) => { const q = {}; for (const k of Object.keys(p)) q[k] = EXPECTED_PAGES.includes(k) ? p[k].replace(METRICS_A_RE, '') : p[k]; if (q['Asset_Center.html'] === p['Asset_Center.html']) throw new Error('变异没有改动'); return q; }, '③ Asset_Center.html：「模型中心」后紧跟的那一项是'],
    // ③ 「模型中心」后面的位置
    ['某页（多行页）「模型中心」后面多删了一项（指标中心也没了）', mut('Dashboard.html', h => h.replace(METRICS_A_RE, '')), '③ Dashboard.html：「模型中心」后紧跟的那一项是'],
    ['某页（单行页）「模型中心」后面多删了一项（指标中心也没了）', mut('Quick_Log.html', h => h.replace(METRICS_A_RE, '')), '③ Quick_Log.html：「模型中心」后紧跟的那一项是'],
    ['某页「模型中心」后面多了一项', mut('Dashboard.html', afterCenter('<a href="/Extra.html">额外</a>')), '③ Dashboard.html：「模型中心」后紧跟的那一项是'],
    ['某页「模型中心」与下一项之间夹了个 <span></span>', mut('Sys_Iteration.html', afterCenter('<span></span>')), '③ Sys_Iteration.html：「模型中心」项与下一项之间只允许空白'],
    ['某页「模型中心」项图标少一个属性', mut('Dashboard.html', h => h.replace(CENTER_A_RE, (x) => x.replace(' stroke-linecap="round"', ''))), '③ Dashboard.html：「模型中心」项（去高亮、去空白后）'],
    // ④ 高亮
    ['模型页的「模型中心」去掉高亮', mut(WORKBENCH, delCenterHl), '④ Model_Workbench.html：「模型中心」项高亮应为 true'],
    ['目录页的「模型中心」去掉高亮', mut(CENTER, delCenterHl), '④ Model_Center.html：「模型中心」项高亮应为 true'],
    ['第三个页面（单行页）的「模型中心」加上高亮', mut('Issue_Lite.html', addCenterHl), '④ Issue_Lite.html：「模型中心」项高亮应为 false'],
    ['第三个页面（多行页）的「模型中心」加上高亮', mut('Periodic_Fetch.html', addCenterHl), '④ Periodic_Fetch.html：「模型中心」项高亮应为 false'],
    ['模型页那一项的高亮写法与目录页不同', mut(WORKBENCH, h => h.replace('<a href="/Model_Center.html"' + HLSTYLE + '>', '<a href="/Model_Center.html" style="color:#d97706; font-weight:700;">')), '④ Model_Center.html 与 Model_Workbench.html 的「模型中心」项（带高亮、去空白后）不逐字相同'],
    ['模型页触发器去掉高亮', mut(WORKBENCH, h => h.replace('<button class="nav-dropdown-trigger"' + HLSTYLE + '>', '<button class="nav-dropdown-trigger">')), '④ Model_Workbench.html：「数据中心」下拉触发器高亮应为 true'],
    ['目录页触发器高亮写法与模型页不一致', mut(CENTER, h => h.replace('<button class="nav-dropdown-trigger"' + HLSTYLE + '>', '<button class="nav-dropdown-trigger" style="color:#d97706; font-weight:700;">')), '④ Model_Center.html 与 Model_Workbench.html 的「数据中心」下拉触发器高亮写法不一致'],
    ['某普通页（单行页）触发器带高亮', mut('Quick_Log.html', h => h.replace('<button class="nav-dropdown-trigger">', '<button class="nav-dropdown-trigger"' + HLSTYLE + '>')), '④ Quick_Log.html：「数据中心」下拉触发器高亮应为 false'],
    // ① 页面集合
    ['清单外的页面带这种下拉', (p) => ({ ...p, 'Fake_Page.html': p['Asset_Center.html'] }), '① Fake_Page.html 带有含 /Model_Center.html 的导航下拉，却不在 EXPECTED_PAGES'],
    ['清单页缺下拉（导航里的「模型中心」链接没了）', mut('Statistics.html', h => h.replace('<a href="/Model_Center.html">', '<a href="/Model_Center_x.html">')), '① Statistics.html 在清单里，但没找到含 /Model_Center.html 的「数据中心」下拉'],
    ['清单里的页面不在 git 可见集合里（缺哪页报哪页）', (p) => { const q = { ...p }; delete q['Statistics.html']; return q; }, '① Statistics.html 在清单里，但不在 git 可见的 public/*.html 集合里'],
    ['复制出第二个「数据中心」下拉块', mut('Metrics.html', dupDropdown), '① Metrics.html：含 /Model_Center.html 的「数据中心」下拉块应恰好 1 个'],
  ];
  let bad = 0;
  for (const [label, fn, expectPrefix, notPrefix] of muts) {
    let probs;
    try { probs = check(fn(pages)); } catch (e) { console.log(`[self-test] FAIL ${label}：构造变异失败（${e.message}）`); bad++; continue; }
    if (!probs.length) { console.log(`[self-test] FAIL ${label}：变异后仍全绿（判别力不足）`); bad++; continue; }
    if (!probs.some(p => p.startsWith(expectPrefix))) { console.log(`[self-test] FAIL ${label}：判红了，但不是预期的那一句「${expectPrefix}」；实际问题：\n    ${probs.join('\n    ')}`); bad++; continue; }
    if (notPrefix && probs.some(p => p.startsWith(notPrefix))) { console.log(`[self-test] FAIL ${label}：不该出现的一句「${notPrefix}」也出现了；实际问题：\n    ${probs.join('\n    ')}`); bad++; continue; }
    console.log(`[self-test] OK   ${label}：按预期的那一句判红（${probs.find(p => p.startsWith(expectPrefix)).slice(0, 110)}）`);
  }
  console.log(`[self-test] ${muts.length} 条变异；失败 ${bad}`);
  return bad ? 1 : 0;
}

function main() {
  const pages = loadPages();
  if (process.argv.includes('--self-test')) return selfTest(pages);
  const probs = check(pages);
  probs.forEach(p => console.log('[FAIL] ' + p));
  console.log(`[model-workbench-nav] 清单 ${EXPECTED_PAGES.length} 页；问题 ${probs.length}`);
  return probs.length ? 1 : 0;
}
process.exit(main());

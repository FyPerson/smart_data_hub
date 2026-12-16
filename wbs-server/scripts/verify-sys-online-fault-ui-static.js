// verify-sys-online-fault-ui-static.js — #252 线上异常 R3a：前端详情「上线方式」读快照（方案 v1.6 §9「上线方式在线上异常期间读快照」）
//
// 纯静态（不起实例、不连库、不写磁盘、不触达 3000）：只读 public/Sys_Iteration.html 源码，用 new Function 抽出
//   SI_ONLINE_SOURCE_LABEL + siOnlineSourceDisplay 求值（不手抄复刻）。不用 test-env / _test-fixture，
//   所以不登记 test-isolation-registry（判据同 verify-sys-online-fault-rules.js，是 test-isolation 的「其余」类）。
//   文件名 verify-sys-* → run-verify-family.js 自动纳入 FAMILY。
// 覆盖：
//   [U] siOnlineSourceDisplay 六例（已上线有 kind / 线上异常有未结束轮 / 已暂缓有未结束轮 / 线上异常但 rounds 里找不到
//       open 轮 / kind 不在字典 / online_fault 缺失）+ 边界（多轮选对轮、批次号可缺、open_fault_id 为空、字典原型键）
//   [S] 调用点静态核对：详情 kv 走 esc(siOnlineSourceDisplay(iss))，旧的 `iss.online_source_kind ? …` 单分支已移除
//   [S4] 接线：siRenderDrawer 内存在 `iss.online_fault = r.data.online_fault`（后端详情里 online_fault 与 issue 平级，不挂上则页面永远读不到）
//   [L] 前端标签与规则模块 online-fault-rules.js 同源静态对拍（时间线五码 + 按钮 / 弹窗标题三处；各配变异，抽不到 fail-closed）
//   [A] 顶部提示条 siOnlineFaultAlertHtml 查字典同样用 hasOwnProperty：原型键（constructor / toString）不命中（行为求值 + 1 种变异）
//   [M] 内存变异：对函数源码做 7 种改动（M1–M7）各自重新抽取求值，[U] 必须判红；另对页面源码文本做 2 种接线变异（M8 删行 / M8b 改读 issue 内），[S4] 必须判红（均不改磁盘）
//   [L8–L11] 规则侧多 / 少事件码与动作码（浅拷贝加键，不改磁盘）：已检查动作码从 ACTION_PAIRS 派生，登记为已检查却没有按钮 / 弹窗对拍同样判红
//   [O] 结局中文常量 SI_OF_OUTCOME_LABEL 键集 ≡ 后端 DDL CHECK 值集（双向全等，抽不到 fail-closed；O2–O7 变异）
//   [R] R3c 三个纯函数对页面真实函数求值：记录区（空 / 四种结局 / 倒序 / 默认展开 / 暂缓中显示「进行中（暂缓中）」/ 表态与撤回 / 整轮只有未撤回表态 /
//       null 等非法元素与非法截图 id / 转义）、时间线「开始修复」展开区（撤回表态只在 payload.fault_id 那一轮里找 / 重建成员 / 指定开发读对象的 user_name / 非法 id）、轮次后缀；R3–R35 内存变异各红在对应用例上
//   [W] 接线：记录区插在 chat 与时间线之间，时间线调用传 online_fault，展开区只挂 online_fault_fix 行（去注释后匹配；W2–W6 变异）
//   [C] 样式：表态原文 pre-wrap、展开区 display:inline-block 且 vertical-align:top（C2–C6 变异；是否真与操作人同行由浏览器套件 C7 几何断言承担）
//   [P] 待我处理：siIsMyPending 线上异常分支 + 分段计数「线上异常待处理」同口径（P2–P7 变异）
//   [A3] R3-V：提示条与本人表态查找的脏元素（null / 非法 id）+ 全员表态提示条新文案（A3-m1–m6 变异）；记录区 / 提示条 / 本人表态 / 展开区共用 siOfRoundItems（R26–R28、R34、R35）
//   [G] R3-V M-1：siRenderDrawer 详情渲染代际 siDrawerGen 接线（声明 / 外壳进入自增含预载路径 / Body 不自增 / 两处 await 后先核代际 / await 恰两处 / 关抽屉自增；G2–G9 变异）；行为证明在浏览器套件 C6f
//       修复批 5 F5-1：外壳 siRenderDrawer 被取代时 await 最新一次渲染再返回（Body 返回 superseded 布尔；siDrawerLatestRender；try 吞异常；G10–G17 变异）；行为证明在浏览器套件 C6g
//   [A4] 修复批 5 F5-3：截图下载回查 siOfRoundItems(rd, 'screenshots') 在 try 内且先于 authFetch（A4-m1 改回裸数组、A4-m2 去掉 try）
//   [K] R3-V L-3：动作提交过期码 = [ROUND_STALE, DATA_CONFLICT]，SYS_DETAIL_STALE 只属详情读取（前端两判定函数行为 + 后端 routes/ 全部 .js 递归扫描只有一处返回且在 sys-iteration/index.js；K2–K8 变异）
'use strict';

const fs = require('fs');
const path = require('path');

const HTML = path.join(__dirname, '..', 'public', 'Sys_Iteration.html');
const htmlSrc = fs.readFileSync(HTML, 'utf8').replace(/\r\n/g, '\n');

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  [OK] ${name}`); return; }
  fail++;
  console.log(`  [FAIL] ${name}${detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))}`);
}

function findFunctionEnd(text, startIdx) {
  const braceStart = text.indexOf('{', startIdx);
  if (braceStart < 0) return -1;
  let depth = 0;
  for (let i = braceStart; i < text.length; i++) {
    if (text[i] === '{') depth++;
    else if (text[i] === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

// 接线断言：只在 siRenderDrawerBody（详情渲染的内部函数，修复批 5 起 siRenderDrawer 是外壳）函数体内找（不是全文件任意位置），赋值右侧必须读 r.data.online_fault。
const WIRING_RE = /iss\.online_fault\s*=\s*r\.data\.online_fault\b/g;
function drawerBody(src) {
  const s = src.indexOf('async function siRenderDrawerBody(');
  if (s < 0) return '';
  const e = findFunctionEnd(src, s);
  return e < 0 ? '' : src.slice(s, e + 1);
}
// 先去注释再匹配：被注释掉的赋值（行注释 / 块注释）不算接线（codex 650 C-7）。行注释的正则避开 `://` 这类 URL 片段。
function stripJsComments(s) {
  return s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
}
function wiringCount(src) { return (stripJsComments(drawerBody(src)).match(WIRING_RE) || []).length; }
function wiringOk(src) { return wiringCount(src) === 1; }

// 抽出「字典常量声明 + 函数声明」两段源码文本（可对文本做变异后再编译）。
function extractSources(src) {
  const lm = src.match(/const SI_ONLINE_SOURCE_LABEL = \{[^}]*\};/);
  const fs0 = src.indexOf('function siOnlineSourceDisplay(');
  if (!lm || fs0 < 0) return null;
  const fe = findFunctionEnd(src, fs0);
  if (fe < 0) return null;
  return { labelDecl: lm[0], fnSrc: src.slice(fs0, fe + 1) };
}
function compile(parts) {
  // eslint-disable-next-line no-new-func -- 受控：本文件读到的页面源码片段，目的是对页面真实函数求值
  return new Function(parts.labelDecl + '\n' + parts.fnSrc + '\nreturn siOnlineSourceDisplay;')();
}

const real = extractSources(htmlSrc);
check('[U0] 能从 Sys_Iteration.html 抽出 SI_ONLINE_SOURCE_LABEL 与 siOnlineSourceDisplay（锚点漂移时先红）', !!real);
if (!real) { console.log(`\nPASS=${pass} FAIL=${fail}`); process.exit(1); }
check('[U0b] 两者各恰出现一次声明（防第二份副本漂移）', (htmlSrc.match(/const SI_ONLINE_SOURCE_LABEL = \{/g) || []).length === 1 && (htmlSrc.match(/function siOnlineSourceDisplay\(/g) || []).length === 1);

const round = (id, kind, no) => ({ id, seq: id, last_online_source_kind: kind, last_release_no: no === undefined ? null : no, outcome: null });
const SNAP = '（登记线上异常时的快照）';

// 用例表：[标签, iss, 期望]。期望是独立写出的字面文本，不从函数反推。
const CASES = [
  ['[U1] 已上线有 kind → 字典文案（既有口径）', { status: '已上线', online_source_kind: 'release_publish' }, '批次发布'],
  ['[U1b] 已上线 kind 不在字典 → 兜底原始 key（既有口径，宁可露出）', { status: '已上线', online_source_kind: 'new_kind_x' }, 'new_kind_x'],
  ['[U1c] 已上线 + 同时带 online_fault 块 → 单上的 kind 优先，不读快照', { status: '已上线', online_source_kind: 'no_commit_acceptance', online_fault: { open_fault_id: 5, rounds: [round(5, 'authorized_fastlane', 'R1')] } }, '免上线直翻'],
  ['[U2] 线上异常有未结束轮 → 快照文案 + 批次号', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 12, rounds: [round(12, 'release_publish', 'REL-20261201-1')] } }, '批次发布' + SNAP + ' · 批次 REL-20261201-1'],
  ['[U2b] 线上异常 + 无批次号 → 只有快照文案', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 12, rounds: [round(12, 'authorized_fastlane', null)] } }, '先行上线' + SNAP],
  ['[U2c] 多轮时取 open_fault_id 对应那一轮（不取第一轮、不取最后一轮）', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 12, rounds: [round(11, 'no_commit_acceptance', 'OLD'), round(12, 'release_publish', 'NEW'), round(13, 'unknown_legacy', 'LATER')] } }, '批次发布' + SNAP + ' · 批次 NEW'],
  ['[U3] 已暂缓但仍有未结束轮（暂缓来源为线上异常）→ 同样读快照（有意）', { status: '已暂缓', online_source_kind: null, online_fault: { open_fault_id: 7, rounds: [round(7, 'unknown_legacy', 'REL-9')] } }, '历史存量' + SNAP + ' · 批次 REL-9'],
  ['[U4] 线上异常但 rounds 里找不到 open 轮 → 空串', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 99, rounds: [round(1, 'release_publish', 'A')] } }, ''],
  ['[U4b] rounds 为空数组 → 空串', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 99, rounds: [] } }, ''],
  ['[U4c] rounds 缺失 → 空串（不报错）', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 99 } }, ''],
  ['[U5] 快照 kind 不在字典 → 空串（不显示、不露原始 key、无 undefined）', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 3, rounds: [round(3, 'brand_new_kind', 'R')] } }, ''],
  ['[U5b] 快照 kind 为空 → 空串', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 3, rounds: [round(3, null, 'R')] } }, ''],
  ['[U5c] 快照 kind 是对象原型键（constructor）→ 空串（不当字典命中）', { status: '线上异常', online_source_kind: null, online_fault: { open_fault_id: 3, rounds: [round(3, 'constructor', 'R')] } }, ''],
  ['[U6] online_fault 缺失 → 空串', { status: '线上异常', online_source_kind: null }, ''],
  ['[U6b] online_fault 为 null → 空串', { status: '线上异常', online_source_kind: null, online_fault: null }, ''],
  ['[U6c] iss 为 null → 空串', null, ''],
  ['[U7] open_fault_id 为空（无未结束轮，如已关闭/已上线后）→ 空串', { status: '已关闭', online_source_kind: null, online_fault: { open_fault_id: null, rounds: [round(2, 'release_publish', 'R')] } }, ''],
  ['[U7b] open_fault_id 缺失但 rounds 里有 id 缺失的脏轮 → 空串（不能 undefined===undefined 误命中）', { status: '线上异常', online_source_kind: null, online_fault: { rounds: [{ last_online_source_kind: 'release_publish', last_release_no: 'R' }] } }, ''],
];

function runCases(fn) {
  const bad = [];
  for (const [label, iss, expect] of CASES) {
    let got;
    try { got = fn(iss); } catch (e) { got = 'THROW:' + (e && e.message); }
    if (got !== expect) bad.push({ label, got, expect });
  }
  return bad;
}

const realFn = compile(real);
for (const [label, iss, expect] of CASES) {
  let got;
  try { got = realFn(iss); } catch (e) { got = 'THROW:' + (e && e.message); }
  check(`${label}（期望 ${JSON.stringify(expect)}）`, got === expect, { got, expect });
}
check('[U8] 返回值恒为字符串（无 undefined / null 漏出）', CASES.every(([, iss]) => typeof realFn(iss) === 'string'));
// 纯文本契约：函数不转义（转义由调用点负责），含 HTML 特殊字符的批次号原样返回
check('[U9] 函数返回未转义纯文本（批次号含 <>& 原样透出，由调用点 esc）', realFn({ online_fault: { open_fault_id: 1, rounds: [round(1, 'release_publish', '<b>&"x')] } }) === '批次发布' + SNAP + ' · 批次 <b>&"x');

// ── [S] 调用点静态核对 ──
{
  const m = htmlSrc.match(/\$\{siOnlineSourceDisplay\(iss\) \? `<div class="u-kv-item"><label>上线方式<\/label><div class="v">\$\{esc\(siOnlineSourceDisplay\(iss\)\)\}<\/div><\/div>` : ''\}/g) || [];
  check('[S1] 详情「上线方式」kv 恰一处，判空与输出都走 siOnlineSourceDisplay(iss)，输出经 esc()', m.length === 1, m.length);
  check('[S2] 旧单分支 `iss.online_source_kind ? <div …上线方式` 已移除（防两份判据并存）', !/\$\{iss\.online_source_kind \? `<div class="u-kv-item"><label>上线方式/.test(htmlSrc));
  check('[S3] 全页只有这一个「上线方式」kv 渲染点（label 字面出现 1 次）', (htmlSrc.match(/<label>上线方式<\/label>/g) || []).length === 1);
  // [S4] 接线：后端详情响应里 online_fault 与 issue 平级，页面必须在 siRenderDrawer 里把它挂到 iss 上，
  //   否则 siOnlineSourceDisplay / 动作按钮 / 顶部提示条在真实页面上永远读到 undefined（R3a 预筛 HIGH：纯函数单测用手造的 iss.online_fault 绿，接线缺失判不出）。
  check('[S4] siRenderDrawer（内部函数 siRenderDrawerBody）内存在 `iss.online_fault = r.data.online_fault` 接线赋值（恰一处）', wiringOk(htmlSrc), wiringCount(htmlSrc));
}

// ── [A] 顶部提示条「出问题的上线」查字典也不能把原型键当命中（R3b 修复批 1 L-3）──
//   siOnlineFaultAlertHtml 与 siOnlineSourceDisplay 各查一次 SI_ONLINE_SOURCE_LABEL，两处判据要一致：
//   快照 kind = 'constructor' 时，提示条里不能出现「出问题的上线」一行（更不能把 Object 构造函数的源码文本写进页面）。
function extractFn(src, name) {
  const s = src.indexOf('function ' + name + '(');
  if (s < 0) return null;
  const e = findFunctionEnd(src, s);
  return e < 0 ? null : src.slice(s, e + 1);
}
//   compileAlertApi 返回 { alert, myStmt }：提示条与「本人未撤回表态」查找（R3-V L-2：二者与记录区共用 siOfRoundItems）；currentUser 用页面同名全局的桩（id=8）
function compileAlertApi(src) {
  const parts = [extractSources(src), extractFn(src, 'siOfOpenRound'), extractFn(src, 'siOfRoundItems'), extractFn(src, 'siOfMyActiveStatement'), extractFn(src, 'siOnlineFaultAlertHtml')];
  if (parts.some((x) => !x)) return null;
  try {
    // eslint-disable-next-line no-new-func -- 受控：对页面真实函数求值；esc / siFmtDT 用最小桩（本断言只看「出问题的上线」一行是否出现）
    return new Function('esc', 'siFmtDT', 'currentUser', parts[0].labelDecl + '\n' + parts.slice(1).join('\n') + '\nreturn { alert: siOnlineFaultAlertHtml, myStmt: siOfMyActiveStatement };')(
      (v) => String(v == null ? '' : v), (v) => String(v), { id: 8 });
  } catch (_) { return null; }
}
function compileAlert(src) {
  const api = compileAlertApi(src);
  return api ? api.alert : null;
}
const alertIss = (kind) => ({ id: 1, status: '线上异常', online_fault: { open_fault_id: 9, rounds: [{ id: 9, seq: 1, symptom: 'x', reported_by_name: 'a', reported_on_behalf: 0, last_online_source_kind: kind, last_release_no: null, last_released_at: null, screenshots: [], statements: [] }] } });
function alertCases(fn) {
  const bad = [];
  const withProto = fn(alertIss('constructor'));
  if (/出问题的上线/.test(withProto) || /function Object/.test(withProto)) bad.push('constructor 被当字典命中');
  const toStr = fn(alertIss('toString'));
  if (/出问题的上线/.test(toStr) || /function toString/.test(toStr)) bad.push('toString 被当字典命中');
  if (!/出问题的上线：<\/b>批次发布/.test(fn(alertIss('release_publish')))) bad.push('正常 kind 不再显示');
  if (/出问题的上线/.test(fn(alertIss('brand_new_kind')))) bad.push('字典外 kind 露出');
  return bad;
}
const alertFn = compileAlert(htmlSrc);
check('[A0] 能从页面抽出 siOnlineFaultAlertHtml / siOfOpenRound 并求值', typeof alertFn === 'function');
if (alertFn) {
  const bad = alertCases(alertFn);
  check('[A1] 提示条：快照 kind 为原型键（constructor / toString）不命中字典、正常 kind 照常显示、字典外 kind 不露出', bad.length === 0, bad);
  const aSrc = extractFn(htmlSrc, 'siOnlineFaultAlertHtml');
  const aMut = aSrc.replace("Object.prototype.hasOwnProperty.call(SI_ONLINE_SOURCE_LABEL, round.last_online_source_kind)\n            ? SI_ONLINE_SOURCE_LABEL[round.last_online_source_kind] : ''", "SI_ONLINE_SOURCE_LABEL[round.last_online_source_kind] || ''");
  check('[A2] 变异锚点存在（提示条的 hasOwnProperty 写法确实被替换成裸下标）', aMut !== aSrc);
  const mutHtml = htmlSrc.replace(aSrc, aMut);
  const mutFn = aMut !== aSrc ? compileAlert(mutHtml) : null;
  check('[A2] 变异：提示条改回裸下标 → [A1] 的判据判红，且红在「原型键被当字典命中」上（不是别的原因）', !!mutFn && alertCases(mutFn).includes('constructor 被当字典命中') && alertCases(mutFn).includes('toString 被当字典命中'), mutFn ? alertCases(mutFn) : '变异后源码不可编译');
}

// ── [A3] 提示条与本人表态查找：statements / screenshots 混 null 等脏元素（R3-V L-2）+ 全员表态提示条文案（R3-V L-1）──
//   记录区、提示条、本人表态查找、截图下载回查都经 siOfRoundItems（元素须为对象、id 为正安全整数）；这里钉住前两项的行为。
const A3_NEW_WARN = '可表态的开发已全部表态，但单子没有自动回到已上线（可能有开发账号被停用或改为只读）。请建单人或管理员点「取消线上异常」收尾；需要修复则由开发点「开始修复」。';
const a3Iss = (extra) => ({ id: 1, status: '线上异常', online_fault: Object.assign({ open_fault_id: 9, all_operable_stated: false, rounds: [{ id: 9, seq: 1, symptom: 'x', reported_by_name: 'a', reported_on_behalf: 0, last_online_source_kind: null, last_release_no: null, last_released_at: null,
  screenshots: [null, 7, 'x', { id: 0, original_name: '零' }, { id: '5', original_name: '串' }, { id: 41, original_name: 'ok.png' }],
  statements: [null, undefined, 3, 'x', { id: 0, user_id: 8, user_name: '零号', note: '无效id', withdrawn_at: null }, { id: 1, user_id: 8, user_name: '开发甲', note: '有效表态', created_at: null, withdrawn_at: null }] }] }, extra || {}) });
function alertDirtyCases(api) {
  const bad = [];
  const T = (name, cond, extra) => { if (!cond) bad.push(name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 160))); };
  let html = '';
  let threw = '';
  try { html = api.alert(a3Iss()); } catch (e) { threw = e.message; }
  T('A-dirty-1 提示条的 statements / screenshots 混 null 等脏元素不抛', threw === '', threw);
  T('A-dirty-2 有效表态与有效截图（id 41）照常显示', html.includes('开发甲：有效表态') && html.includes('data-aid="41"') && html.includes('ok.png'), html);
  T('A-dirty-3 无效 id（0 / 字符串）的表态与截图被丢掉', !html.includes('零号') && !html.includes('>零<') && !html.includes('>串<') && !/data-aid="(0|5|NaN)"/.test(html), html);
  let mine = null;
  let mineThrew = '';
  try { mine = api.myStmt(a3Iss()); } catch (e) { mineThrew = e.message; }
  T('A-dirty-4 本人表态查找遇脏元素不抛', mineThrew === '', mineThrew);
  T('A-dirty-5 本人表态查找返回有效那条（id 1），不返回 id 非法的「零号」', !!mine && mine.id === 1 && mine.user_name === '开发甲', JSON.stringify(mine));
  let none;
  try { none = api.myStmt({ id: 1, online_fault: { open_fault_id: 9, rounds: [{ id: 9, statements: [null, { id: 0, user_id: 8, withdrawn_at: null }] }] } }); } catch (e) { none = 'THROW:' + e.message; }
  T('A-dirty-6 本人只有脏元素 / id 非法的表态时返回 null（不抛）', none === null, String(none));
  //   提示条文案用干净的轮（无脏元素），免得脏元素变异让这几条抛错而不是判红在文案上
  const cleanRounds = [{ id: 9, seq: 1, symptom: 'x', reported_by_name: 'a', reported_on_behalf: 0, screenshots: [], statements: [] }];
  const warnOn = api.alert(a3Iss({ all_operable_stated: true, rounds: cleanRounds }));
  T('A-warn-1 全员表态未回到已上线时的提示条文案是 L-1 的新文案（账号被停用或改为只读）', warnOn.includes(`<div class="si-of-warn">${A3_NEW_WARN}</div>`), warnOn);
  T('A-warn-2 旧文案（开发名单有变化）已去掉：花名册在异常期间冻结', !warnOn.includes('开发名单有变化'), warnOn);
  T('A-warn-3 all_operable_stated 为假时不出提示', !api.alert(a3Iss({ all_operable_stated: false, rounds: cleanRounds })).includes('si-of-warn'));
  return bad;
}
{
  const api = compileAlertApi(htmlSrc);
  check('[A3-0] 能从页面抽出 siOfRoundItems / siOfMyActiveStatement / siOnlineFaultAlertHtml 并求值', !!api);
  if (api) {
    const b = alertDirtyCases(api);
    check('[A3-1] 提示条 / 本人表态查找：脏元素不抛、有效照常、无效 id 丢弃；全员表态提示条文案为新文案', b.length === 0, b);
    const aSrc = extractFn(htmlSrc, 'siOnlineFaultAlertHtml');
    const mySrc = extractFn(htmlSrc, 'siOfMyActiveStatement');
    const itemsSrc = extractFn(htmlSrc, 'siOfRoundItems');
    const am = [
      ['A3-m1 提示条表态改回裸数组（不走 siOfRoundItems）', aSrc, (s) => s.replace("siOfRoundItems(round, 'statements')", "(Array.isArray(round.statements) ? round.statements : [])"), /A-dirty-1|A-dirty-3/],
      ['A3-m2 提示条截图改回裸数组', aSrc, (s) => s.replace("siOfRoundItems(round, 'screenshots')", "(Array.isArray(round.screenshots) ? round.screenshots : [])"), /A-dirty-1|A-dirty-3/],
      ['A3-m3 本人表态查找改回 (round.statements || [])', mySrc, (s) => s.replace("siOfRoundItems(round, 'statements')", '(round.statements || [])'), /A-dirty-4|A-dirty-5/],
      ['A3-m4 共用函数不核对象（null 元素进来）', itemsSrc, (s) => s.replace("x && typeof x === 'object' && ", ''), /A-dirty-1|A-dirty-4/],
      ['A3-m5 共用函数不核 id 为正安全整数', itemsSrc, (s) => s.replace(" && typeof x.id === 'number' && Number.isSafeInteger(x.id) && x.id > 0", ''), /A-dirty-3|A-dirty-5/],
      ['A3-m6 提示条文案改回旧文案', aSrc, (s) => s.replace('（可能有开发账号被停用或改为只读）', '（表态之后开发名单有变化）'), /A-warn-1|A-warn-2/],
    ];
    for (const [name, orig, mutate, expectRe] of am) {
      if (!orig) { check(`[${name}] 变异前抽到函数源码`, false); continue; }
      const m = mutate(orig);
      if (m === orig) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
      const mapi = compileAlertApi(htmlSrc.replace(orig, () => m));
      if (!mapi) { check(`[${name}] 变异后源码可编译`, false); continue; }
      const bad = alertDirtyCases(mapi);
      check(`[${name}] 判红且红在对应用例上（${bad.length} 条；首条：${(bad[0] || '').slice(0, 40)}）`, bad.length > 0 && bad.some((x) => expectRe.test(x)), bad.slice(0, 3));
    }
  }
}

// ── [L] 前端标签与规则模块同源（方案 §6.2；codex 650 C-2：不走 meta 下发，改静态对拍）──
//   ① 时间线标签：SI_TL_LABEL 里五个 online_fault_* 码的文字 ≡ online-fault-rules.js 的 ONLINE_FAULT_TIMELINE_LABELS 对应值。
//      online_fault_statement_withdrawn（撤回表态）排除：它没有独立写入点（§9「撤回不另立事件」，只出现在开始修复那条履历的 payload 里），前端时间线不会拿到这个码。
//   ② 动作文字：按钮与弹窗标题里的「登记线上异常」「开始修复」「取消线上异常」≡ ONLINE_FAULT_ACTION_LABELS 的 online_fault_report / online_fault_fix / online_fault_cancel。
//      「不是我的问题」「开始修复并指定开发」是方案 §9 指定的界面措辞，规则模块没有对应项，不对拍。
//   抽不到任何一处都 fail-closed（返回问题清单，不静默当通过）。
const OFR = require('../routes/sys-iteration/online-fault-rules');
const TL_CODES = ['online_fault_report', 'online_fault_statement', 'online_fault_excluded', 'online_fault_fix', 'online_fault_cancel'];
const TL_EXEMPT = ['online_fault_statement_withdrawn'];   // 撤回表态没有独立写入点（§9「撤回不另立事件」），前端时间线拿不到这个码
//   按钮 + 弹窗标题对拍的定义（[函数名后缀, 动作码]）——唯一的「已检查」来源：下面的已检查码集合从它派生，不另写一份清单（codex 652 X-L3）
const ACTION_PAIRS = [['Report', 'online_fault_report'], ['Fix', 'online_fault_fix'], ['Cancel', 'online_fault_cancel']];
//   豁免：statement 的界面措辞是方案 §9 指定的「不是我的问题」（规则模块的「表态排除」是时间线标签，已在上面时间线五码里对拍）；excluded 是后端自动写入、没有界面动作
const ACTION_EXEMPT = ['online_fault_statement', 'online_fault_excluded'];
function extractTlLabels(src) {
  const s = src.indexOf('const SI_TL_LABEL = {');
  if (s < 0) return null;
  const e = src.indexOf('\n    };', s);
  if (e < 0) return null;
  const body = src.slice(s + 'const SI_TL_LABEL = '.length, e + '\n    }'.length).replace(/^\s*\/\/.*$/gm, '');
  try {
    // eslint-disable-next-line no-new-func -- 受控：只含字符串字面量键值的对象字面量（整行注释已去掉）
    return new Function('return (' + body + ');')();
  } catch (_) { return null; }
}
function checkLabels(src, rules, pairs = ACTION_PAIRS) {
  const bad = [];
  const tl = extractTlLabels(src);
  if (!tl) return ['抽不到 SI_TL_LABEL 对象字面量'];
  // 应展示码集合从规则模块派生（codex 651 M1）：规则侧新增事件码时，这里自动要求前端也登记，不靠手写清单
  const expectedCodes = Object.keys(rules.ONLINE_FAULT_TIMELINE_LABELS).filter((k) => !TL_EXEMPT.includes(k));
  if (JSON.stringify(expectedCodes.slice().sort()) !== JSON.stringify(TL_CODES.slice().sort())) {
    bad.push(`规则模块派生的应展示码 ${JSON.stringify(expectedCodes)} ≠ 基线五码 ${JSON.stringify(TL_CODES)}（规则侧增删事件码要同步前端与本基线）`);
  }
  for (const code of expectedCodes) {
    if (typeof tl[code] !== 'string') { bad.push(`SI_TL_LABEL 缺规则模块的事件码 ${code}`); continue; }
    if (tl[code] !== rules.ONLINE_FAULT_TIMELINE_LABELS[code]) bad.push(`SI_TL_LABEL.${code}=${JSON.stringify(tl[code])} ≠ 规则模块 ${JSON.stringify(rules.ONLINE_FAULT_TIMELINE_LABELS[code])}`);
  }
  const extraOf = Object.keys(tl).filter((k) => k.startsWith('online_fault_') && !expectedCodes.includes(k));
  if (extraOf.length) bad.push(`SI_TL_LABEL 多出规则模块没有的 online_fault_* 码：${extraOf.join(',')}`);
  // 动作标签完整性：已对拍项 ∪ 明确豁免项 = ACTION_LABELS 键集（新增动作码时必须归到其中一边，不会悄悄漏对拍）
  const actionKeys = Object.keys(rules.ONLINE_FAULT_ACTION_LABELS).sort();
  const covered = pairs.map((p) => p[1]).concat(ACTION_EXEMPT).sort();   // 已检查码 = pairs 的第二列（即下面真正逐个对拍的那些），再并上豁免
  if (JSON.stringify(actionKeys) !== JSON.stringify(covered)) bad.push(`ACTION_LABELS 键集 ${JSON.stringify(actionKeys)} ≠ 已对拍 ∪ 豁免 ${JSON.stringify(covered)}`);
  const btns = extractFn(src, 'siOnlineFaultButtonsHtml');
  for (const [fn, code] of pairs) {
    const want = rules.ONLINE_FAULT_ACTION_LABELS[code];
    if (typeof want !== 'string') { bad.push(`规则模块缺 ${code}`); continue; }
    const mb = btns ? btns.match(new RegExp('onclick="siModalOnlineFault' + fn + '\\(siDetail\\.issue\\)">([^<]+)</button>')) : null;
    if (!mb) bad.push(`抽不到 ${fn} 按钮文字`);
    else if (mb[1] !== want) bad.push(`按钮 ${fn}=${JSON.stringify(mb[1])} ≠ ${JSON.stringify(want)}`);
    const body = extractFn(src, 'siModalOnlineFault' + fn);
    const mt = body ? body.match(/siModal\('([^']+?) ' \+ siIssueDisplayNoById/) : null;
    if (!mt) bad.push(`抽不到 ${fn} 弹窗标题`);
    else if (mt[1] !== want) bad.push(`弹窗标题 ${fn}=${JSON.stringify(mt[1])} ≠ ${JSON.stringify(want)}`);
  }
  return bad;
}
{
  const bad = checkLabels(htmlSrc, OFR);
  check('[L1] 前端标签与规则模块同源：时间线五码 + 按钮 / 弹窗标题三处文字全部一致（抽不到即红）', bad.length === 0, bad);
  const tlNow = extractTlLabels(htmlSrc);
  check('[L1b] 在场证明：SI_TL_LABEL 抽到的 online_fault_* 码恰为五个，对拍的是真实对象', !!tlNow && Object.keys(tlNow).filter((k) => k.startsWith('online_fault_')).length === 5);
  const lm = [
    ['L2 时间线 online_fault_fix 文字改一个字', (s) => s.replace("online_fault_fix: '开始修复'", "online_fault_fix: '开始修复中'")],
    ['L3 时间线 online_fault_cancel 文字改一个字', (s) => s.replace("online_fault_cancel: '取消线上异常'", "online_fault_cancel: '取消线上异常单'")],
    ['L4 按钮「登记线上异常」改一个字', (s) => s.replace('onclick="siModalOnlineFaultReport(siDetail.issue)">登记线上异常</button>', 'onclick="siModalOnlineFaultReport(siDetail.issue)">登记线上异常单</button>')],
    ['L5 弹窗标题「开始修复」改一个字', (s) => s.replace("siModal('开始修复 ' + siIssueDisplayNoById", "siModal('开始修复吗 ' + siIssueDisplayNoById")],
    ['L6 弹窗标题「取消线上异常」改一个字', (s) => s.replace("siModal('取消线上异常 ' + siIssueDisplayNoById", "siModal('取消线上异常单 ' + siIssueDisplayNoById")],
    ['L7 抽取锚点消失（SI_TL_LABEL 改名）→ fail-closed 判红', (s) => s.replace('const SI_TL_LABEL = {', 'const SI_TL_LABEL_X = {')],
  ];
  for (const [name, mutate] of lm) {
    const m = mutate(htmlSrc);
    if (m === htmlSrc) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const b = checkLabels(m, OFR);
    check(`[${name}] [L1] 判红：${b.length} 条（${b[0] || ''}）`, b.length > 0, b);
  }
}

// ── [L] 续（codex 651 M1）：规则侧多一个事件码 / 动作码 → 判红（内存里给 require 进来的对象做浅拷贝加键，不改磁盘）──
{
  const withTl = { ...OFR, ONLINE_FAULT_TIMELINE_LABELS: Object.freeze({ ...OFR.ONLINE_FAULT_TIMELINE_LABELS, online_fault_new_x: '新事件' }) };
  const b1 = checkLabels(htmlSrc, withTl);
  check('[L8] 变异：规则侧多一个事件码 online_fault_new_x → 判红，且红在「派生码集合 ≠ 基线」或「SI_TL_LABEL 缺该码」上', b1.length > 0 && b1.some((x) => /online_fault_new_x/.test(x)), b1);
  const withAct = { ...OFR, ONLINE_FAULT_ACTION_LABELS: Object.freeze({ ...OFR.ONLINE_FAULT_ACTION_LABELS, online_fault_new_y: '新动作' }) };
  const b2 = checkLabels(htmlSrc, withAct);
  check('[L9] 变异：规则侧多一个动作码 online_fault_new_y → 判红（已对拍 ∪ 豁免 ≠ ACTION_LABELS 键集）', b2.length > 0 && b2.some((x) => /ACTION_LABELS 键集/.test(x)), b2);
  const withoutTl = { ...OFR, ONLINE_FAULT_TIMELINE_LABELS: Object.freeze(Object.fromEntries(Object.entries(OFR.ONLINE_FAULT_TIMELINE_LABELS).filter(([k]) => k !== 'online_fault_excluded'))) };
  const b3 = checkLabels(htmlSrc, withoutTl);
  check('[L10] 变异：规则侧删一个事件码 online_fault_excluded → 判红（前端多出规则模块没有的码）', b3.length > 0 && b3.some((x) => /online_fault_excluded/.test(x)), b3);
  // [L11]（652 X-L3）规则侧新增动作，同时在「已检查」里登记它（pairs 加一项）但页面里没有对应按钮 / 弹窗 → 不能靠登记蒙混过关，必须红在「抽不到按钮 / 弹窗标题」上
  const b4 = checkLabels(htmlSrc, withAct, ACTION_PAIRS.concat([['Zed', 'online_fault_new_y']]));
  check('[L11] 变异：规则侧新增动作只登记为已检查、页面无对拍 → 判红，且红在「抽不到 Zed 按钮 / 弹窗标题」上（已检查码从 pairs 派生，登记即要求真对拍）',
    b4.some((x) => /抽不到 Zed 按钮文字/.test(x)) && b4.some((x) => /抽不到 Zed 弹窗标题/.test(x)) && !b4.some((x) => /ACTION_LABELS 键集/.test(x)), b4);
}

// ── [O] 结局中文常量 SI_OF_OUTCOME_LABEL ≡ 后端 DDL CHECK 值集（R3c）──
//   后端 sys_issue_online_faults.outcome 的 CHECK 是权威：从 index.js 抽取值集，与前端键集双向全等；抽不到 fail-closed。
const INDEX_JS = fs.readFileSync(path.join(__dirname, '..', 'routes', 'sys-iteration', 'index.js'), 'utf8').replace(/\r\n/g, '\n');
function ddlOutcomes(src) {
  const t = src.indexOf('CREATE TABLE IF NOT EXISTS sys_issue_online_faults (');
  if (t < 0) return null;
  const m = /outcome TEXT CHECK \(outcome IS NULL OR outcome IN \(([^)]*)\)\)/.exec(src.slice(t, t + 3000));
  if (!m) return null;
  const vals = [...m[1].matchAll(/'([^']+)'/g)].map((x) => x[1]);
  return vals.length ? vals : null;
}
function outcomeLabelKeys(src) {
  const m = /const SI_OF_OUTCOME_LABEL = (\{[^}]*\});/.exec(src);
  if (!m) return null;
  try { return Object.keys(new Function('return (' + m[1] + ');')()).sort(); } catch (_) { return null; }   // eslint-disable-line no-new-func
}
function outcomeCheck(html, idx) {
  const d = ddlOutcomes(idx);
  const k = outcomeLabelKeys(html);
  if (!d) return ['抽不到后端 DDL 的 outcome CHECK 值集'];
  if (!k) return ['抽不到前端 SI_OF_OUTCOME_LABEL'];
  return JSON.stringify(d.slice().sort()) === JSON.stringify(k) ? [] : [`前端键集 ${JSON.stringify(k)} ≠ DDL 值集 ${JSON.stringify(d.slice().sort())}`];
}
{
  check('[O1] SI_OF_OUTCOME_LABEL 键集 ≡ 后端 DDL CHECK 值集（cancelled / excluded / fix_started / voided）', outcomeCheck(htmlSrc, INDEX_JS).length === 0, outcomeCheck(htmlSrc, INDEX_JS));
  check('[O1b] 在场证明：DDL 抽到恰 4 个值', (ddlOutcomes(INDEX_JS) || []).length === 4, ddlOutcomes(INDEX_JS));
  const om = [
    ['O2 DDL 多一个值（后端新增结局、前端漏映射）', htmlSrc, INDEX_JS.replace("outcome IN ('cancelled','excluded','fix_started','voided')", "outcome IN ('cancelled','excluded','fix_started','voided','archived')")],
    ['O3 DDL 少一个值', htmlSrc, INDEX_JS.replace("outcome IN ('cancelled','excluded','fix_started','voided')", "outcome IN ('cancelled','excluded','fix_started')")],
    ['O4 前端多一个键', htmlSrc.replace("voided: '随作废结束' };", "voided: '随作废结束', ghost: '幽灵' };"), INDEX_JS],
    ['O5 前端少一个键', htmlSrc.replace("excluded: '全员排除，回到已上线', ", ''), INDEX_JS],
    ['O6 DDL 抽取锚点消失（表改名）→ fail-closed 判红', htmlSrc, INDEX_JS.replace('CREATE TABLE IF NOT EXISTS sys_issue_online_faults (', 'CREATE TABLE IF NOT EXISTS sys_issue_online_faults_x (')],
    ['O7 前端常量改名 → fail-closed 判红', htmlSrc.replace('const SI_OF_OUTCOME_LABEL = {', 'const SI_OF_OUTCOME_LABEL_X = {'), INDEX_JS],
  ];
  for (const [name, h, i] of om) {
    const changed = (h !== htmlSrc) || (i !== INDEX_JS);
    if (!changed) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const b = outcomeCheck(h, i);
    check(`[${name}] [O1] 判红：${b.length} 条（${b[0] || ''}）`, b.length > 0, b);
  }
}

// ── [R] 线上异常记录区 / 履历展开区 / 履历轮次后缀（R3c）：对页面真实函数求值（esc / siFmtDT 用最小桩，esc 转 < > & "）──
const ESC_STUB = (v) => String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
function compileRecords(src) {
  const s0 = extractSources(src);
  const outcomeDecl = /const SI_OF_OUTCOME_LABEL = \{[^}]*\};/.exec(src);
  const kindDecl = /const SI_OF_RELEASE_KIND_LABEL = \{[^}]*\};/.exec(src);
  const fns = ['siOfOutcomeText', 'siOfRoundItems', 'siOnlineFaultRecordsHtml', 'siOfFixDetailHtml', 'siOfTlRoundSuffix'].map((n) => extractFn(src, n));
  if (!s0 || !outcomeDecl || !kindDecl || fns.some((x) => !x)) return null;
  try {
    // eslint-disable-next-line no-new-func -- 受控：对页面真实函数求值
    return new Function('esc', 'siFmtDT', [s0.labelDecl, outcomeDecl[0], kindDecl[0], ...fns].join('\n')
      + '\nreturn { records: siOnlineFaultRecordsHtml, fix: siOfFixDetailHtml, suffix: siOfTlRoundSuffix, outcomeText: siOfOutcomeText };')(ESC_STUB, (v) => 'T(' + v + ')');
  } catch (_) { return null; }
}
const mkRound = (o) => Object.assign({ id: 1, seq: 1, symptom: '现象', reported_by: 3, reported_by_name: '登记人甲', reported_on_behalf: 0, reported_at: '2026-12-01 10:00:00',
  last_release_id: 5, last_release_no: 'REL-1', last_release_kind: 'emergency', last_released_at: '2026-11-30 09:00:00', last_online_source_kind: 'release_publish',
  outcome: null, outcome_by: null, outcome_by_name: null, outcome_note: null, closed_at: null, statements: [], screenshots: [] }, o);
const mkIss = (rounds) => ({ id: 77, status: '已上线', online_fault: { total_count: rounds.length, open_fault_id: null, rounds } });
function recordCases(api) {
  const bad = [];
  const T = (name, cond, extra) => { if (!cond) bad.push(name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 160))); };
  // 空
  T('R-empty-1 online_fault 缺失 → 空串', api.records({ id: 1 }) === '');
  T('R-empty-2 rounds 为空 → 空串', api.records(mkIss([])) === '');
  T('R-empty-3 iss 为 null → 空串', api.records(null) === '');
  // 四种结局 + null + 值域外
  const outs = [['cancelled', '已取消'], ['excluded', '全员排除，回到已上线'], ['fix_started', '已开始修复'], ['voided', '随作废结束']];
  for (const [k, txt] of outs) {
    const h = api.records(mkIss([mkRound({ outcome: k, outcome_by_name: '结案乙', closed_at: '2026-12-02 11:00:00', outcome_note: '说明丙' })]));
    T(`R-outcome-${k} 结局文字「${txt}」`, h.includes(`<span class="si-ofr-outcome">${txt}</span>`), h);
    T(`R-outcome-${k} 结案人与时间 + 说明`, h.includes('结案：</b>结案乙 · T(2026-12-02 11:00:00)') && h.includes('说明：</b><span class="si-ofr-sym">说明丙</span>'), h);
  }
  const hNull = api.records(mkIss([mkRound({ outcome: null })]));
  T('R-outcome-null 进行中', hNull.includes('<span class="si-ofr-outcome si-ofr-open">进行中</span>'), hNull);
  T('R-open-no-closer 进行中的轮不出「结案」「说明」行', !hNull.includes('结案：') && !hNull.includes('说明：'), hNull);
  T('R-open-expanded 有未结束轮 → 默认展开（details open）', /<details class="si-ofr" open>/.test(hNull), hNull);
  const hClosed = api.records(mkIss([mkRound({ outcome: 'cancelled', outcome_by_name: 'x', closed_at: '2026-12-02 11:00:00', outcome_note: 'n' })]));
  T('R-closed-collapsed 全部已结束 → 默认收起（无 open 属性）', /<details class="si-ofr">/.test(hClosed), hClosed);
  const hUnknown = api.records(mkIss([mkRound({ outcome: 'weird_x', outcome_by_name: 'x', closed_at: '2026-12-02 11:00:00' })]));
  T('R-outcome-unknown 值域外原样显示并加（未知结局）', hUnknown.includes('weird_x（未知结局）'), hUnknown);
  const hProto = api.records(mkIss([mkRound({ outcome: 'constructor', outcome_by_name: 'x', closed_at: '2026-12-02 11:00:00' })]));
  T('R-outcome-proto 原型键 constructor 不当字典命中 → 显示（未知结局）', hProto.includes('constructor（未知结局）') && !/function/.test(hProto), hProto);
  // 倒序 + 两轮都在
  const two = api.records(mkIss([mkRound({ id: 1, seq: 1, symptom: '第一轮现象', outcome: 'cancelled', outcome_by_name: 'x', closed_at: '2026-12-02 11:00:00', outcome_note: '取消说明' }), mkRound({ id: 2, seq: 2, symptom: '第二轮现象' })]));
  T('R-order 按轮倒序（第 2 轮在第 1 轮之前）', two.indexOf('第二轮现象') > 0 && two.indexOf('第二轮现象') < two.indexOf('第一轮现象'), two);
  T('R-both 两轮都在', two.includes('data-seq="1"') && two.includes('data-seq="2"') && two.includes('共 2 轮'), two);
  // 登记人 / 上线快照
  const reg = api.records(mkIss([mkRound({ reported_on_behalf: 1 })]));
  T('R-onbehalf 代办注明', reg.includes('登记人甲（管理员代办）'), reg);
  T('R-release 出问题的上线：批次 / 类型 / 时间 / 方式', reg.includes('批次 REL-1') && reg.includes('类型 应急上线') && reg.includes('上线时间 T(2026-11-30 09:00:00)') && reg.includes('上线方式 批次发布'), reg);
  const noKind = api.records(mkIss([mkRound({ last_release_kind: 'constructor', last_online_source_kind: 'constructor' })]));
  T('R-release-proto 上线类型 / 方式是原型键 → 不显示', !noKind.includes('类型 ') && !noKind.includes('上线方式'), noKind);
  // 表态
  const withStmt = api.records(mkIss([mkRound({ statements: [
    { id: 1, user_id: 8, user_name: '开发甲', note: '不是我的', created_at: '2026-12-01 11:00:00', withdrawn_at: null, withdrawn_reason: null },
    { id: 2, user_id: 9, user_name: '开发乙', note: '旧表态', created_at: '2026-12-01 12:00:00', withdrawn_at: '2026-12-01 13:00:00', withdrawn_reason: '开始修复（改判）' }] })]));
  T('R-stmt 未撤回表态逐条', withStmt.includes('开发甲：不是我的'), withStmt);
  // codex 653 C-L2：混合轮（同轮既有撤回又有未撤回）——逐条核对各自样式，撤回样式不能作用到整轮：甲（未撤回）一行不带 -off，乙（已撤回）带 -off 并紧跟「已撤回」说明行
  //   修复批 3 P-Lb：三条（甲未撤回 / 乙已撤回 / 丙未撤回），乙之后不是整轮末尾，才能区分「说明行紧跟乙」与「说明行挪到整轮末尾」；改为整串相邻匹配
  const mixed3 = api.records(mkIss([mkRound({ statements: [
    { id: 1, user_id: 8, user_name: '开发甲', note: '甲表态', created_at: '2026-12-01 11:00:00', withdrawn_at: null, withdrawn_reason: null },
    { id: 2, user_id: 9, user_name: '开发乙', note: '乙旧表态', created_at: '2026-12-01 12:00:00', withdrawn_at: '2026-12-01 13:00:00', withdrawn_reason: '开始修复（改判）' },
    { id: 3, user_id: 10, user_name: '开发丙', note: '丙表态', created_at: '2026-12-01 14:00:00', withdrawn_at: null, withdrawn_reason: null }] })]));
  const chain = '<div class="si-ofr-row si-ofr-stmt">· 开发甲：甲表态（T(2026-12-01 11:00:00)）</div>'
    + '<div class="si-ofr-row si-ofr-stmt si-ofr-stmt-off">· 开发乙：乙旧表态（T(2026-12-01 12:00:00)）</div>'
    + '<div class="si-ofr-row si-ofr-withdrawn">&nbsp;&nbsp;已撤回：开始修复（改判）（T(2026-12-01 13:00:00)）</div>'
    + '<div class="si-ofr-row si-ofr-stmt">· 开发丙：丙表态（T(2026-12-01 14:00:00)）</div>';
  T('R-stmt-mixed 混合轮（甲未撤回 / 乙已撤回 / 丙未撤回）：整串相邻——「已撤回」说明行紧跟乙、丙在其后；撤回样式恰 1 条、说明行恰 1 行',
    mixed3.includes(chain) && (mixed3.match(/si-ofr-stmt-off/g) || []).length === 1 && (mixed3.match(/si-ofr-withdrawn/g) || []).length === 1, mixed3);
  // 652 X-M2：整轮只有未撤回表态——有正常表态行，且不含任何撤回标记（原 R-stmt 的反向半句对「开发乙」前面的片段求值，恒真，已删，由本例承担）
  const onlyLive = api.records(mkIss([mkRound({ statements: [
    { id: 1, user_id: 8, user_name: '开发甲', note: '甲的表态', created_at: '2026-12-01 11:00:00', withdrawn_at: null, withdrawn_reason: null },
    { id: 2, user_id: 9, user_name: '开发乙', note: '乙的表态', created_at: '2026-12-01 12:00:00', withdrawn_at: null, withdrawn_reason: null }] })]));
  T('R-stmt-live 整轮只有未撤回表态：有正常表态行，没有撤回样式 / 「已撤回」', onlyLive.includes('<div class="si-ofr-row si-ofr-stmt">· 开发甲：甲的表态') && onlyLive.includes('<div class="si-ofr-row si-ofr-stmt">· 开发乙：乙的表态')
    && !onlyLive.includes('si-ofr-stmt-off') && !onlyLive.includes('si-ofr-withdrawn') && !onlyLive.includes('已撤回'), onlyLive);
  // 表态原文含换行：原样进 HTML（换行靠 CSS pre-wrap 显示，见 [R4]）
  const nl = api.records(mkIss([mkRound({ statements: [{ id: 1, user_name: '开发甲', note: '第一行\n第二行', created_at: null, withdrawn_at: null, withdrawn_reason: null }] })]));
  T('R-stmt-newline 表态原文的换行原样保留', nl.includes('开发甲：第一行\n第二行'), nl);
  // 652 X-L1：statements / screenshots 里混入 null / 非对象 / 非法 id → 不抛，有效元素照常显示，非法截图 id 不出链接
  let mixed = '';
  let mixedThrew = '';
  try {
    mixed = api.records(mkIss([mkRound({ screenshots: [null, 7, 'x', { id: 0, original_name: '零' }, { id: -3, original_name: '负' }, { id: 1.5, original_name: '小数' }, { id: '5', original_name: '串' }, { id: 41, original_name: 'ok.png' }],
      statements: [null, undefined, 3, 'x', { id: 0, user_name: '零号', note: '无效id零' }, { id: '7', user_name: '串号', note: '无效id串' }, { id: 1.5, user_name: '小数号', note: '无效id小数' },
        { id: 1, user_name: '开发甲', note: '有效表态', created_at: null, withdrawn_at: null, withdrawn_reason: null }] })]));
  } catch (e) { mixedThrew = e.message; }
  T('R-mixed-null 截图 / 表态数组混入 null 等非对象元素不抛', mixedThrew === '', mixedThrew);
  T('R-mixed-valid 有效表态与有效截图（id 41）照常显示', mixed.includes('开发甲：有效表态') && mixed.includes('data-aid="41"') && mixed.includes('ok.png'), mixed);
  T('R-mixed-shot-id 截图 id 为 0 / 负数 / 小数 / 字符串的元素不出链接', !/data-aid="(0|-3|1\.5|5|NaN)"/.test(mixed) && !mixed.includes('>零<') && !mixed.includes('>负<') && !mixed.includes('>小数<') && !mixed.includes('>串<'), mixed);
  T('R-mixed-stmt-id 表态 id 为 0 / 字符串 / 小数的元素不显示（与截图同口径：正安全整数；R3-V L-2 统一读取）', !mixed.includes('零号') && !mixed.includes('串号') && !mixed.includes('小数号'), mixed);
  let nonArr = ''; let nonArrThrew = '';
  try { nonArr = api.records(mkIss([mkRound({ statements: 'abc', screenshots: { id: 3 } })])); } catch (e) { nonArrThrew = e.message; }
  T('R-nonarray statements / screenshots 不是数组时当空：不抛、不出「开发表态」「截图」行', nonArrThrew === '' && !nonArr.includes('开发表态') && !nonArr.includes('截图：'), nonArrThrew || nonArr);
  // 裁定②：暂缓中的未结束轮显示「进行中（暂缓中）」；已结束轮不受影响；非暂缓态仍是「进行中」
  const heldOpen = api.records(Object.assign(mkIss([mkRound({ outcome: null })]), { status: '已暂缓' }));
  T('R-held-open 单据已暂缓 + 未结束轮 → 「进行中（暂缓中）」', heldOpen.includes('<span class="si-ofr-outcome si-ofr-open">进行中（暂缓中）</span>'), heldOpen);
  const heldClosed = api.records(Object.assign(mkIss([mkRound({ outcome: 'cancelled', outcome_by_name: 'x', closed_at: '2026-12-02 11:00:00' })]), { status: '已暂缓' }));
  T('R-held-closed 单据已暂缓 + 已结束轮 → 仍显示结局本身，不带「暂缓中」', heldClosed.includes('>已取消</span>') && !heldClosed.includes('暂缓中'), heldClosed);
  T('R-held-not 非暂缓态未结束轮 → 仍是「进行中」不带「暂缓中」', !hNull.includes('暂缓中') && hNull.includes('>进行中</span>'), hNull);
  T('R-summary-neutral 折叠摘要是中性的「各轮记录」（默认展开 / 收起两种状态文字不变）', hNull.includes('<summary>各轮记录</summary>') && hClosed.includes('<summary>各轮记录</summary>'), hNull);
  T('R-stmt-withdrawn 已撤回标「已撤回」+ 原因 + 撤回时间 + 划线', withStmt.includes('已撤回：开始修复（改判）（T(2026-12-01 13:00:00)）') && withStmt.includes('si-ofr-stmt-off">· 开发乙：旧表态'), withStmt);
  // 截图
  const noShot = api.records(mkIss([mkRound({ screenshots: [] })]));
  T('R-shots-empty 无读权（截图空数组）→ 不出「截图」行', !noShot.includes('截图：'), noShot);
  const shot = api.records(mkIss([mkRound({ screenshots: [{ id: 41, original_name: 'a.png' }] })]));
  T('R-shots 有截图 → 可点链接，id 走数字', shot.includes('data-iid="77" data-aid="41" onclick="siOfShotLinkClick(this)">a.png</a>'), shot);
  // 转义
  const xss = api.records(mkIss([mkRound({ symptom: '<script>alert(1)</script>', reported_by_name: '<img src=x onerror=1>', outcome: 'cancelled', outcome_by_name: '<b>结案</b>', closed_at: '2026-12-02 11:00:00', outcome_note: '<i>说明</i>',
    last_release_no: '<u>R</u>', screenshots: [{ id: '1" onmouseover="x', original_name: '"><svg onload=1>' }],
    statements: [{ id: 1, user_name: '<s>人</s>', note: '<em>原文</em>', created_at: null, withdrawn_at: '2026-12-01 13:00:00', withdrawn_reason: '<p>因</p>' }] })]));
  T('R-xss 现象含 <script> → 转义', !xss.includes('<script>') && xss.includes('&lt;script&gt;alert(1)&lt;/script&gt;'), xss);
  T('R-xss 登记人 / 结案人 / 说明 / 批次号 / 表态人名与原文 / 撤回原因均转义', !/<img src=x|<b>结案<\/b>|<i>说明|<u>R<\/u>|<s>人|<em>原文|<p>因/.test(xss) && xss.includes('&lt;b&gt;结案&lt;/b&gt;') && xss.includes('&lt;p&gt;因&lt;/p&gt;'), xss);
  T('R-xss 截图 id 非数字 → Number() 后为 NaN，不进属性；文件名转义', !xss.includes('onmouseover') && !xss.includes('<svg'), xss);
  return bad;
}
function fixCases(api) {
  const bad = [];
  const T = (name, cond, extra) => { if (!cond) bad.push(name + (extra === undefined ? '' : ' :: ' + String(extra).slice(0, 160))); };
  //   形状照后端：no_code_members 元素 { dev_assignee_id, user_id, user_name }，零人代办的 assignees 元素 { user_id, user_name }（verify-sys-online-fault-flow.js:1748），
  //   payload.fault_id = 本次开始修复的那一轮的 id（index.js:14000）。
  const ofb = { rounds: [{ id: 1, statements: [{ id: 11, user_name: '甲', note: '原文X' }, { id: 12, user_name: '乙', note: '原文Y' }] }] };
  const h = api.fix({ fault_id: 1, withdrawn_statement_ids: [11, 12], no_code_members: [{ dev_assignee_id: 1, user_id: 21, user_name: '丙' }, { dev_assignee_id: 2, user_id: 22, user_name: '丁' }], assignees: [{ user_id: 23, user_name: '戊' }] }, ofb);
  T('F-all 撤回表态（人名 + 原文）/ 重建成员 / 指定开发 都在', h.includes('<details class="si-tl-of-fix">') && h.includes('甲：原文X') && h.includes('乙：原文Y') && h.includes('被重建为不涉及代码的成员：丙、丁') && h.includes('指定的开发：戊'), h);
  T('F-assignees-object 指定开发取对象的 user_name：多人用顿号，不出 [object Object]', api.fix({ assignees: [{ user_id: 1, user_name: '戊' }, { user_id: 2, user_name: '己' }] }, ofb).includes('指定的开发：戊、己')
    && !/\[object Object\]/.test(h), h);
  T('F-assignees-bad 指定开发里的字符串 / null / 缺 user_name 元素被忽略（不再接受人名字符串）', api.fix({ assignees: ['字符串', null, {}, { user_id: 3 }] }, ofb) === '', api.fix({ assignees: ['字符串', null, {}, { user_id: 3 }] }, ofb));
  const miss = api.fix({ fault_id: 1, withdrawn_statement_ids: [99] }, ofb);
  T('F-missing 找不到表态 → 「表态 #99」', miss.includes('<li>表态 #99</li>'), miss);
  // 652 X-M1：表态只在 payload.fault_id 那一轮里找，不跨轮。第 2 轮开始修复，履历里的 id 11 只存在于第 1 轮 → 不能显示第 1 轮的人名 / 原文
  const ofb2 = { rounds: [{ id: 1, statements: [{ id: 11, user_name: '一轮甲', note: '一轮原文' }] }, { id: 2, statements: [{ id: 21, user_name: '二轮乙', note: '二轮原文' }] }] };
  const cross = api.fix({ fault_id: 2, withdrawn_statement_ids: [11, 21] }, ofb2);
  T('F-cross-round 目标轮（fault_id=2）里没有的表态 id 11 → 「表态 #11」，不显示第 1 轮的人名 / 原文', cross.includes('<li>表态 #11</li>') && !cross.includes('一轮甲') && !cross.includes('一轮原文'), cross);
  T('F-cross-round-hit 目标轮里有的 id 21 → 显示人名 + 原文', cross.includes('<li>二轮乙：二轮原文</li>'), cross);
  // 修复批 2 L-1：fault_id=1 是「非最后一轮」。「按 fault_id 选轮」与「取最后一轮」在 fault_id=2 的例子里分不开，这一例专门分开：
  //   按 fault_id 选 → id 11 显示一轮人名 / 原文，id 21（第 2 轮的表态）退回「表态 #21」；取最后一轮 → 恰好相反
  const first = api.fix({ fault_id: 1, withdrawn_statement_ids: [11, 21] }, ofb2);
  T('F-pick-by-fault-id fault_id=1（非最后一轮）：id 11 → 「一轮甲：一轮原文」，id 21 → 「表态 #21」', first.includes('<li>一轮甲：一轮原文</li>') && first.includes('<li>表态 #21</li>') && !first.includes('二轮乙'), first);
  T('F-no-target-round payload.fault_id 缺失 / 找不到对应轮 → 全部退回「表态 #id」', api.fix({ withdrawn_statement_ids: [11] }, ofb2).includes('<li>表态 #11</li>') && api.fix({ fault_id: 9, withdrawn_statement_ids: [11] }, ofb2).includes('<li>表态 #11</li>')
    && !api.fix({ fault_id: 9, withdrawn_statement_ids: [11] }, ofb2).includes('一轮甲'), api.fix({ fault_id: 9, withdrawn_statement_ids: [11] }, ofb2));
  // P-L5 + 修复批 2 L-2：表态 id 只认 number 且为正安全整数（1.5、空串、true、'abc'、null、1e21 都不命中，退回「表态 #id」）；字符串 '11' 也不命中（与后端 withdrawn_statement_ids 契约一致，主会话裁定）
  const strId = api.fix({ fault_id: 1, withdrawn_statement_ids: ['11'] }, ofb);
  T('F-id-string 字符串 id「11」不命中 → 「表态 #11」，不显示人名 / 原文', strId.includes('<li>表态 #11</li>') && !strId.includes('甲：原文X'), strId);
  const odd = api.fix({ fault_id: 1, withdrawn_statement_ids: [1.5, '', true, 'abc', null, 1e21] }, { rounds: [{ id: 1, statements: [{ id: 1, user_name: '甲', note: 'a' }, { id: 0, user_name: '零', note: 'z' }, { id: 1.5, user_name: '小数', note: 'f' }] }] });
  T('F-id-unsafe 非安全整数 / 空串 / 布尔 / null 的 id 不命中任何表态', !odd.includes('甲：a') && !odd.includes('零：z') && !odd.includes('小数：f'), odd);
  T('F-empty-1 三项全空 → 空串', api.fix({ withdrawn_statement_ids: [], no_code_members: [], assignees: [] }, ofb) === '');
  T('F-empty-2 字段非数组当空 → 空串', api.fix({ withdrawn_statement_ids: 'x', no_code_members: { a: 1 }, assignees: 5 }, ofb) === '');
  T('F-empty-3 payload 为 null / 数组 / 字符串 → 空串', api.fix(null, ofb) === '' && api.fix([1], ofb) === '' && api.fix('s', ofb) === '');
  T('F-noblock ofBlock 缺失 → 退回「表态 #id」不抛', api.fix({ withdrawn_statement_ids: [11] }, null).includes('表态 #11'));
  const x = api.fix({ fault_id: 1, withdrawn_statement_ids: [11], no_code_members: [{ user_name: '<b>丙</b>' }], assignees: [{ user_id: 5, user_name: '<i>戊</i>' }] }, { rounds: [{ id: 1, statements: [{ id: 11, user_name: '<s>甲</s>', note: '<em>X</em>' }] }] });
  T('F-xss 人名 / 原文 / 成员 / 指定开发均转义', !/<(b>|i>|s>|em>)/.test(x) && x.includes('&lt;s&gt;甲') && x.includes('&lt;i&gt;戊&lt;/i&gt;'), x);
  T('F-members-null user_name 缺失的成员被忽略（不出「null」「undefined」）', !/null|undefined/.test(api.fix({ no_code_members: [{ user_name: null }, {}, { user_name: '丙' }] }, ofb)), api.fix({ no_code_members: [{ user_name: null }, {}, { user_name: '丙' }] }, ofb));
  const sfx = api.suffix;
  T('S-suffix 正整数 → ·第N轮', sfx({ seq: 2 }) === '·第2轮');
  T('S-suffix-invalid 非正整数 / 字符串 / 小数 / null → 空串', sfx({ seq: 0 }) === '' && sfx({ seq: -1 }) === '' && sfx({ seq: '3' }) === '' && sfx({ seq: 1.5 }) === '' && sfx({ seq: null }) === '' && sfx(null) === '' && sfx({}) === '');
  return bad;
}
{
  const api = compileRecords(htmlSrc);
  check('[R0] 能从页面抽出记录区 / 履历展开区 / 轮次后缀 / 结局文字四个真实函数并求值', !!api);
  if (api) {
    const rb = recordCases(api);
    check('[R1] 记录区纯函数全部用例（空 / 四种结局 + null + 值域外 / 倒序 / 默认展开 / 登记人 / 上线快照 / 表态与撤回 / 截图 / 转义）', rb.length === 0, rb);
    const fb = fixCases(api);
    check('[R2] 履历展开区与轮次后缀全部用例（撤回表态 / 重建成员 / 指定开发 / 找不到 / 非数组 / 转义 / 后缀边界）', fb.length === 0, fb);
    // 每条断言配内存变异：改页面真实函数源码文本，重新求值，对应用例组必须判红
    const recSrc = extractFn(htmlSrc, 'siOnlineFaultRecordsHtml');
    const fixSrc = extractFn(htmlSrc, 'siOfFixDetailHtml');
    const sfxSrc = extractFn(htmlSrc, 'siOfTlRoundSuffix');
    const outSrc = extractFn(htmlSrc, 'siOfOutcomeText');
    const itemsSrc = extractFn(htmlSrc, 'siOfRoundItems');   // R3-V L-2：记录区 / 提示条 / 本人表态查找 / 展开区表态索引共用的有效元素读取
    const muts = [
      ['R3 现象不转义', recSrc, (s) => s.replace("esc(round.symptom || '')", "(round.symptom || '')"), 'rec', /R-xss 现象/],
      ['R4 登记人不转义', recSrc, (s) => s.replace("esc(round.reported_by_name || '—')", "(round.reported_by_name || '—')"), 'rec', /R-xss 登记人/],
      ['R5 结案说明不转义', recSrc, (s) => s.replace('esc(round.outcome_note)', 'round.outcome_note'), 'rec', /R-xss 登记人/],
      //   X-L1 之后截图 id 先过「正安全整数」闸，Number() 成为第二层；单删一层都挡得住，所以这条变异两层一起去掉
      //   R3-V 之后 id 闸在共用函数 siOfRoundItems 里、Number() 在记录区里：两处都去掉（整页源码级变异）
      ['R6 截图 id 既不过正整数闸也不走 Number()', htmlSrc, (s) => s.replace(" && typeof x.id === 'number' && Number.isSafeInteger(x.id) && x.id > 0", '').replace(/data-aid="\$\{Number\(a\.id\)\}"/g, 'data-aid="${a.id}"'), 'rec', /R-xss 截图/],
      ['R7 改成正序', recSrc, (s) => s.replace('Number(b.seq) - Number(a.seq)', 'Number(a.seq) - Number(b.seq)'), 'rec', /R-order/],
      ['R8 默认展开判据去掉', recSrc, (s) => s.replace("${hasOpen ? ' open' : ''}", ''), 'rec', /R-open-expanded/],
      ['R9 进行中的轮也出结案行', recSrc, (s) => s.replace('if (!open) {', 'if (true) {'), 'rec', /R-open-no-closer/],
      ['R10 已撤回标记去掉', recSrc, (s) => s.replace('已撤回${s.withdrawn_reason', '${s.withdrawn_reason'), 'rec', /R-stmt-withdrawn/],
      ['R11 空 rounds 仍出区块', recSrc, (s) => s.replace("if (!rounds.length) return '';", ''), 'rec', /R-empty-2/],
      ['R12 登记人代办注明去掉', recSrc, (s) => s.replace("'（管理员代办）'", "''"), 'rec', /R-onbehalf/],
      ['R13 上线类型字典改裸下标（原型键当命中）', recSrc, (s) => s.replace('Object.prototype.hasOwnProperty.call(SI_OF_RELEASE_KIND_LABEL, round.last_release_kind)', 'SI_OF_RELEASE_KIND_LABEL[round.last_release_kind] !== undefined'), 'rec', /R-release-proto/],
      ['R14 值域外结局不加（未知结局）', outSrc, (s) => s.replace("+ '（未知结局）'", "+ ''"), 'out', /R-outcome-unknown/],
      ['R15 结局字典改裸下标', outSrc, (s) => s.replace('Object.prototype.hasOwnProperty.call(SI_OF_OUTCOME_LABEL, outcome)', 'SI_OF_OUTCOME_LABEL[outcome] !== undefined'), 'out', /R-outcome-proto/],
      ['R16 展开区表态原文不转义', fixSrc, (s) => s.replace("${esc(s.note || '')}", "${s.note || ''}"), 'fix', /F-xss/],
      ['R17 展开区找不到表态的兜底去掉', fixSrc, (s) => s.replace('表态 #${esc(String(id))}', ''), 'fix', /F-missing/],
      ['R18 展开区三项全空仍出 details', fixSrc, (s) => s.replace("if (!parts.length) return '';", ''), 'fix', /F-empty-1/],
      ['R19 展开区字段非数组不当空', fixSrc, (s) => s.replace('Array.isArray(payload.no_code_members) ? payload.no_code_members : []', 'payload.no_code_members || []'), 'fix', /F-empty-2|F-members-null|F-all/],
      ['R20 轮次后缀不校验正整数', sfxSrc, (s) => s.replace('Number.isSafeInteger(n) && n > 0', 'true'), 'sfx', /S-suffix-invalid/],
      // —— 修复批 1（预筛 P-M1 / P-L2 / P-L5 / 裁定② + codex 652 X-M1 / X-M2 / X-L1）——
      ['R21 指定开发改回按字符串取（String(x)，对象数组变 [object Object]）', fixSrc, (s) => s.replace("(x && typeof x === 'object' && x.user_name != null ? String(x.user_name) : '')", "(x == null ? '' : String(x))"), 'fix', /F-all|F-assignees-object/],
      ['R22 表态索引改回所有轮（不按 payload.fault_id 圈定目标轮）', fixSrc, (s) => s.replace("siOfRoundItems(target, 'statements').forEach(", "rounds.reduce((a, r) => a.concat(siOfRoundItems(r, 'statements')), []).forEach("), 'fix', /F-cross-round /],
      ['R23 表态 id 查找前不核类型 / 安全整数（布尔 true 被 Number() 成 1 命中）', fixSrc, (s) => s.replace("typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? stmtIndex.get(id) : undefined", 'stmtIndex.get(Number(id))'), 'fix', /F-id-unsafe/],
      ['R30 表态 id 放回字符串分支（字符串 11 命中）', fixSrc, (s) => s.replace("typeof id === 'number' && Number.isSafeInteger(id) && id > 0 ? stmtIndex.get(id) : undefined", "(typeof id === 'number' || typeof id === 'string') && Number.isSafeInteger(Number(id)) && Number(id) > 0 ? stmtIndex.get(Number(id)) : undefined"), 'fix', /F-id-string/],
      ['R31 目标轮改为最后一轮（不按 payload.fault_id 选轮）', fixSrc, (s) => s.replace(/const target = rounds\.find\([^\n]*\n/, 'const target = rounds[rounds.length - 1] || null;\n'), 'fix', /F-pick-by-fault-id/],
      ['R24 暂缓中的未结束轮不加「（暂缓中）」', outSrc, (s) => s.replace("held ? '进行中（暂缓中）' : '进行中'", "'进行中'"), 'out', /R-held-open/],
      ['R25 未撤回表态被渲染成已撤回', recSrc, (s) => s.replace('if (!s.withdrawn_at) return', 'if (false) return'), 'rec', /R-stmt-live/],
      ['R32 撤回样式作用到整轮（未撤回表态也带 -off）', recSrc, (s) => s.replace('<div class="si-ofr-row si-ofr-stmt">· ${head}</div>', '<div class="si-ofr-row si-ofr-stmt si-ofr-stmt-off">· ${head}</div>'), 'rec', /R-stmt-mixed/],
      //   [修复批 6 F6-4·codex 656 L-2] R33 的三处替换逐处核命中（任何一处没命中就抛，循环里记「锚点逐处命中」失败，不带着 ReferenceError 假红）；
      //   声明插入锚点是当前写法 `const stmts = siOfRoundItems(round, 'statements');`（原 `const stmts = (` 已过时，导致 wl 未声明、变异靠引用异常红）。
      //   第 6 项 true = 只红在目标断言上：变异后样例必须渲染完成（不抛），且全部失败项都是 R-stmt-mixed
      ['R33 「已撤回」说明行挪到整轮末尾（不紧跟乙）', recSrc, (s) => {
        const steps = [
          ["const stmts = siOfRoundItems(round, 'statements');", "const wl = []; const stmts = siOfRoundItems(round, 'statements');"],
          ['return `<div class="si-ofr-row si-ofr-stmt si-ofr-stmt-off">· ${head}</div><div class="si-ofr-row si-ofr-withdrawn">', 'wl.push(`<div class="si-ofr-row si-ofr-withdrawn">'],
          ["${s.withdrawn_at ? '（' + esc(siFmtDT(s.withdrawn_at)) + '）' : ''}</div>`;\n                }).join(''));", "${s.withdrawn_at ? '（' + esc(siFmtDT(s.withdrawn_at)) + '）' : ''}</div>`); return `<div class=\"si-ofr-row si-ofr-stmt si-ofr-stmt-off\">· ${head}</div>`;\n                }).join('') + wl.join(''));"],
        ];
        let t = s;
        steps.forEach(([from, to], i) => { if (!t.includes(from)) throw new Error(`R33 第 ${i + 1} 处替换锚点未命中`); t = t.replace(from, () => to); });
        return t;
      }, 'rec', /R-stmt-mixed/, true],
      ['R26 共用函数不核 id 为正安全整数（截图 / 表态都受影响）', itemsSrc, (s) => s.replace(" && typeof x.id === 'number' && Number.isSafeInteger(x.id) && x.id > 0", ''), 'rec', /R-mixed-shot-id|R-xss 截图|R-mixed-stmt-id/],
      ['R27 记录区截图改回裸数组（不走共用函数）', recSrc, (s) => s.replace("siOfRoundItems(round, 'screenshots')", "(Array.isArray(round.screenshots) ? round.screenshots : [])"), 'rec', /R-mixed-null|THROW/],
      ['R28 记录区表态改回裸数组（不走共用函数）', recSrc, (s) => s.replace("siOfRoundItems(round, 'statements')", "(Array.isArray(round.statements) ? round.statements : [])"), 'rec', /R-mixed-null|THROW/],
      ['R34 共用函数不核对象（null 元素进来）', itemsSrc, (s) => s.replace("x && typeof x === 'object' && ", ''), 'rec', /R-mixed-null|THROW/],
      ['R35 共用函数把非数组字段当数组（去掉 Array.isArray）', itemsSrc, (s) => s.replace('Array.isArray(round[key]) ? round[key] : []', 'round[key] || []'), 'rec', /R-nonarray|THROW/],
      ['R29 折叠摘要改回「展开 / 收起」随状态变', recSrc, (s) => s.replace('<summary>各轮记录</summary>', "<summary>${hasOpen ? '收起' : '展开'}各轮记录</summary>"), 'rec', /R-summary-neutral/],
    ];
    for (const [name, orig, mutate, kind, expectRe, onlyTarget] of muts) {
      if (!orig) { check(`[${name}] 变异前抽到函数源码`, false); continue; }
      let m;
      try { m = mutate(orig); } catch (e) { check(`[${name}] 变异锚点逐处命中`, false, e && e.message); continue; }   // 多步替换的变异：任何一处没命中都在这里报，不让后面的假红掩盖
      if (m === orig) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
      const mapi = compileRecords(htmlSrc.replace(orig, () => m));   // 函数式替换：m 里的 $& 等不被当替换模式
      if (!mapi) { check(`[${name}] 变异后源码可编译`, false); continue; }
      let bad;
      let threw = false;
      try { bad = (kind === 'fix' || kind === 'sfx') ? fixCases(mapi) : recordCases(mapi); } catch (e) { threw = true; bad = ['THROW:' + (e && e.message)]; }   // 变异后函数直接抛错也算被抓到
      if (onlyTarget) {
        // 只红在目标断言上：变异后渲染必须完成（不抛，无引用异常），且每一条失败都命中目标用例
        check(`[${name}] 判红且只红在目标用例上、变异后渲染正常完成（${bad.length} 条${threw ? '，变异后函数抛错' : ''}；首条：${(bad[0] || '').slice(0, 40)}）`, !threw && bad.length > 0 && bad.every((b) => expectRe.test(b)), bad.slice(0, 3));
        continue;
      }
      check(`[${name}] 判红且红在对应用例上（${bad.length} 条${threw ? '，变异后函数抛错' : ''}；首条：${(bad[0] || '').slice(0, 40)}）`, bad.length > 0 && (threw || bad.some((b) => expectRe.test(b))), bad.slice(0, 3));
    }
  }
}

// ── [G] 详情渲染代际（R3-V M-1，codex 655）：siRenderDrawer 每个 await 之后除核 siOpenId 还要核 siDrawerGen ──
//   A → B → A 或同单连续刷新时，较早发出的响应可能最晚返回；单号相同过得了 siOpenId 检查，却会覆盖较新一次渲染 / 关掉新抽屉。
//   行为证明在浏览器套件 C6f；这里钉接线：声明、进入时自增（含 preloadedData 路径）、关抽屉自增、两处 await 后都核、函数里不许多出别的 await。
//   [修复批 5 F5-1] 结构改为「外壳 siRenderDrawer + 内部 siRenderDrawerBody」：自增只在外壳，
//   Body 不自增、两处过期核对返回 true（被取代）、其余路径返回 false（行为证明在浏览器套件 C6g）。
//   [修复批 6 F6-1·codex 656 M-1] 被取代的调用不再固定等某一个 promise，改为登记成等待者：「已了结代际 siDrawerDoneGen >= 本次代际」或「抽屉会话号 siDrawerSession 失效」时放行。
//     外壳：自增代际、读会话号；finally 里只有未被取代才结算；登记前双检（doneGen / session）且检查与 push 在同一个同步段；siOpenDrawer 与 siCloseDrawer 都调用会话失效。
//   [修复批 7 F7-1·预筛 d1a5a596 LOW-1] Body 两处 `await siApi(` 各包 try/catch：过期调用的网络 reject 按被取代处理（返回 true），最新一次的 reject 原样抛出（G32–G38）。
//   原 [G] 每条约束的对应：声明（G8）/ 进入自增含预载（G5 G6，现在落在外壳）/ 自增先于首个 await（外壳）/ await 恰两处（Body，G7）/ 两处 await 后先核代际再做副作用（G2 G3 G9）/ 关抽屉自增（G4）。
//   ⚠️ 范围声明（codex 656 L-4）：本段静态判据证明的是「写法存在」，证明不了「支配所有路径」（例如把 Body 两处核对改成 `if (false && …)` 的字面绕过由 G29–G31 抓，
//     但更隐蔽的绕过——条件被别处短路、await 之间多出的路径——静态判据抓不全）。「支配所有路径」由浏览器套件 C6f / C6g 的行为用例兜底。
const DRAWER_GEN_CHECK = 'if (siOpenId !== id || myGen !== siDrawerGen) return true;';
function drawerGenCheck(src) {
  const bad = [];
  const all = noComments(src);
  if ((all.match(/\blet siDrawerGen = 0;/g) || []).length !== 1) bad.push('页面没有恰一处 `let siDrawerGen = 0;` 声明');
  if ((all.match(/\blet siDrawerDoneGen = 0;/g) || []).length !== 1) bad.push('页面没有恰一处 `let siDrawerDoneGen = 0;` 声明');
  if ((all.match(/\blet siDrawerSession = 0;/g) || []).length !== 1) bad.push('页面没有恰一处 `let siDrawerSession = 0;` 声明');
  if ((all.match(/\blet siDrawerWaiters = \[\];/g) || []).length !== 1) bad.push('页面没有恰一处 `let siDrawerWaiters = [];` 声明');
  if (/\bsiDrawerLatestRender\b/.test(all)) bad.push('页面里还残留 siDrawerLatestRender（修复批 6 起改为 doneGen / session / waiters，不再固定等某一个 promise）');
  // ── 内部 Body ──
  const body = noComments(drawerBody(src));
  if (!body) return bad.concat('抽不到 siRenderDrawerBody');
  if (!/^async function siRenderDrawerBody\(id, preloadedData, myGen\) \{/.test(body)) bad.push('siRenderDrawerBody 签名应为 (id, preloadedData, myGen)（代际由外壳传入）');
  if (/(\+\+|--)\s*siDrawerGen|siDrawerGen\s*(\+\+|--|[-+]?=(?!=))/.test(body) || /\bconst myGen\b|\blet myGen\b/.test(body)) bad.push('siRenderDrawerBody 里不许自增 / 赋值 siDrawerGen 或自建 myGen（自增只在外壳 siRenderDrawer）');
  const nAwait = (body.match(/\bawait\b/g) || []).length;
  if (nAwait !== 2) bad.push(`siRenderDrawerBody 内 await 共 ${nAwait} 处，应恰 2 处（首次 GET 与自动重取）；新增 await 必须同步核代际并更新本断言`);
  const pieces = body.split('await siApi(');
  const segs = pieces.slice(1);
  if (segs.length !== 2) bad.push(`await siApi( 应恰 2 处，实得 ${segs.length}`);
  //   [修复批 7 F7-1·预筛 LOW-1] 两处 `await siApi(` 都要在 `try { r = await siApi(...); }` 里，紧跟 `catch (e) { <过期核对> return true; throw e; }`：
  //   过期调用的网络 reject 视同被取代（返回 true），最新一次的 reject 原样抛出。catch 之后才是原有的「核对先于副作用」检查。
  const CATCH_RE = /^'\/sys-issues\/' \+ id\);\s*\}\s*catch \(e\) \{ if \(siOpenId !== id \|\| myGen !== siDrawerGen\) return true; throw e; \}/;
  segs.forEach((seg, i) => {
    const tryOk = /try \{ r = $/.test(pieces[i]);
    const cm = CATCH_RE.exec(seg);
    if (!tryOk) bad.push(`第 ${i + 1} 个 await siApi 不在 \`try { r = await siApi(...); }\` 内（网络 reject 发生在代际核对之前，必须先核过期再决定抛不抛）`);
    if (!cm) bad.push(`第 ${i + 1} 个 await siApi 的 try 后没有 \`catch (e) { if (siOpenId !== id || myGen !== siDrawerGen) return true; throw e; }\`（catch 先核过期、过期返回 true、否则原样 throw）`);
    const rest = cm ? seg.slice(cm[0].length) : seg;
    const chk = rest.indexOf(DRAWER_GEN_CHECK);
    const se = rest.search(/siApiErr|siCloseDrawer\(|innerHTML|siDetail = |siRevokeAttThumbs\(|siCurTimeline = /);
    if (chk < 0) bad.push(`第 ${i + 1} 个 await 之后没有 \`${DRAWER_GEN_CHECK}\``);
    else if (se >= 0 && chk > se) bad.push(`第 ${i + 1} 个 await 之后的代际核对晚于副作用（siApiErr / siCloseDrawer / 改 DOM / 赋值）`);
  });
  // superseded 返回值：两处过期核对 true + 两处 catch 里的过期 true，其余三条路径（409 刷新按钮 / 403·404 / 正常渲染结束）false，没有裸 return
  //   （详情模板字符串里有个 HTML 注释写着字面的 return 一词，所以不数 `\breturn\b` 总数，数三种具体写法：true / false / 裸 return）
  const nBare = (body.match(/\breturn\s*[;}]/g) || []).length;
  const nTrue = (body.match(/\breturn true;/g) || []).length;
  const nFalse = (body.match(/\breturn false;/g) || []).length;
  const nThrow = (body.match(/\bthrow e;/g) || []).length;
  if (nTrue !== 4 || nFalse !== 3 || nBare !== 0 || nThrow !== 2) bad.push(`siRenderDrawerBody 的 return 应是 4 处 \`return true;\`（2 处过期核对 + 2 处 catch 里的过期视同被取代）+ 3 处 \`return false;\`（409 刷新按钮 / 403·404 / 渲染结束），没有裸 return，catch 里 \`throw e;\` 恰 2 处；实得 true ${nTrue}、false ${nFalse}、裸 return ${nBare}、throw e ${nThrow}`);
  if (!/siLoadAttThumbs\(\);\s*return false;\s*\}$/.test(body)) bad.push('siRenderDrawerBody 末尾应为 `siLoadAttThumbs(); return false;`（正常渲染完成不是被取代）');
  // ── 外壳 ──
  const shell = noComments(extractFn(src, 'siRenderDrawer') || '');
  if (!shell) bad.push('抽不到外壳 siRenderDrawer');
  else {
    if (!/^function siRenderDrawer\(id, preloadedData\) \{/.test(shell)) bad.push('外壳签名应为 function siRenderDrawer(id, preloadedData)（全局名与签名不变，测试包装的是 window.siRenderDrawer）');
    //   [修复批 8 F8-1·codex 657 L-1] 入口检查：外壳的第一条语句，且先于代际自增——不属于当前抽屉的调用不自增、不发 GET、立即返回。
    const ENTRY = 'if (siOpenId !== id) return Promise.resolve();';
    const entryIdx = shell.indexOf(ENTRY);
    const shellHead = shell.replace(/^function siRenderDrawer\(id, preloadedData\) \{\s*/, '');
    if ((shell.match(/if \(siOpenId !== id\) return Promise\.resolve\(\);/g) || []).length !== 1) bad.push('外壳没有恰一处入口检查 `if (siOpenId !== id) return Promise.resolve();`（不属于当前抽屉的调用不得自增代际、不得发 GET）');
    else if (!shellHead.startsWith(ENTRY)) bad.push('入口检查 `if (siOpenId !== id) return Promise.resolve();` 不是外壳的第一条语句');
    if (entryIdx >= 0 && shell.indexOf('const myGen = ++siDrawerGen;') >= 0 && entryIdx > shell.indexOf('const myGen = ++siDrawerGen;')) bad.push('入口检查晚于代际自增 `++siDrawerGen`（无效调用会先取代有效渲染）');
    //   [修复批 8 F8-6·codex 657 L-6] 外壳必须 `return (async () => {...})()`：调用方 await 的是这条 promise；漏掉 return 则外壳同步返回 undefined，等待者登记 / reject 都与调用方脱钩。
    if (!/\breturn \(async \(\) => \{/.test(shell) || !/\}\)\(\);\s*\}$/.test(shell)) bad.push('外壳没有 `return (async () => { … })();`（调用方 await 的就是它返回的 promise；漏掉 return 会让 await 外壳立即得到 undefined，登记等待与 reject 都与调用方脱钩）');
    const incIdx = shell.indexOf('const myGen = ++siDrawerGen;');
    if ((shell.match(/const myGen = \+\+siDrawerGen;/g) || []).length !== 1) bad.push('外壳 siRenderDrawer 没有恰一处无条件的 `const myGen = ++siDrawerGen;`（preloadedData 路径也是一次新渲染，不能跳过自增）');
    const firstAwait = shell.search(/\bawait\b/);
    if (incIdx < 0 || firstAwait < 0 || incIdx > firstAwait) bad.push('外壳的代际自增不在第一个 await 之前');
    if ((shell.match(/const mySession = siDrawerSession;/g) || []).length !== 1) bad.push('外壳没有恰一处 `const mySession = siDrawerSession;`（进入时记会话号）');
    const sessIdx = shell.indexOf('const mySession = siDrawerSession;');
    if (sessIdx < 0 || firstAwait < 0 || sessIdx > firstAwait) bad.push('外壳读会话号不在第一个 await 之前（会话号必须在进入的同步段里取）');
    const tryIdx = shell.indexOf('try {');
    const bodyAwait = shell.indexOf('superseded = await siRenderDrawerBody(id, preloadedData, myGen);');
    if (bodyAwait < 0 || tryIdx < 0 || bodyAwait < tryIdx) bad.push('外壳没有在 try 里 `superseded = await siRenderDrawerBody(id, preloadedData, myGen);`（把代际传给 Body 并取 superseded）');
    const finIdx = shell.indexOf('finally {');
    if (finIdx < 0 || bodyAwait < 0 || finIdx < bodyAwait || !/finally \{\s*if \(!superseded\) siDrawerSettle\(myGen\);\s*\}/.test(shell)) bad.push('外壳没有 `finally { if (!superseded) siDrawerSettle(myGen); }`（正常结束 / 失败分支 / reject 都结算，被取代的不结算）');
    const guardRe = /if \(superseded && siDrawerDoneGen < myGen && siDrawerSession === mySession\) \{\s*await new Promise\(\(resolve\) => \{ siDrawerWaiters\.push\(\{ gen: myGen, session: mySession, resolve \}\); \}\);\s*\}/;
    const gm0 = guardRe.exec(shell);
    if (!gm0) bad.push('外壳没有 `if (superseded && siDrawerDoneGen < myGen && siDrawerSession === mySession) { await new Promise((resolve) => { siDrawerWaiters.push({ gen: myGen, session: mySession, resolve }); }); }`（登记前双检：已有更新的渲染了结 / 会话已失效就直接返回；检查与 push 在同一个同步段，中间没有 await）');
    else if (gm0.index < finIdx) bad.push('登记等待必须在 finally 之后');
    //   [修复批 8 F8-6] 登记等待的同步性：从条件 `if (superseded && …` 开始到 `siDrawerWaiters.push(` 之间，除了紧挨 `new Promise` 的那个 await（先求值 Promise、同步跑 executor 里的 push，才挂起），
    //   不许有任何 await——否则检查与 push 之间出现挂起点，期间 settle / 会话失效可能已经放行过，等待者登记后再没人放行。（与上面的 await 总数断言互补：总数相等也可能是别处少一个、这里多一个。）
    const condIdx = shell.indexOf('if (superseded && siDrawerDoneGen < myGen');
    const pushIdx = shell.indexOf('siDrawerWaiters.push(');
    if (condIdx < 0 || pushIdx < 0 || pushIdx < condIdx) bad.push('登记等待的同步性：找不到条件到 push 的区段');
    else {
      const between = shell.slice(condIdx, pushIdx).replace(/await new Promise\(\(resolve\) => \{\s*$/, '');
      if (/\bawait\b/.test(between)) bad.push('登记等待的检查与 push 不在同一个同步段：条件成立后、创建等待 Promise 之前出现了 await（检查之后的挂起点期间，已了结代际 / 会话号可能已变，等待者登记后没人放行）');
    }
    const shellAwait = (shell.match(/\bawait\b/g) || []).length;
    if (shellAwait !== 2) bad.push(`外壳内 await 共 ${shellAwait} 处，应恰 2 处（Body 与登记等待）`);
    if (/\bsiDrawerLatestRender\b/.test(shell)) bad.push('外壳里不应再有 siDrawerLatestRender');
  }
  // ── 结算 / 会话失效 两个函数 ──
  const settleFn = noComments(extractFn(src, 'siDrawerSettle') || '');
  if (!settleFn) bad.push('抽不到 siDrawerSettle');
  else {
    if (!/if \(gen > siDrawerDoneGen\) siDrawerDoneGen = gen;/.test(settleFn)) bad.push('siDrawerSettle 没有 `if (gen > siDrawerDoneGen) siDrawerDoneGen = gen;`（已了结代际只增不减）');
    if (!/if \(w\.gen <= siDrawerDoneGen\) w\.resolve\(\); else keep\.push\(w\);/.test(settleFn)) bad.push('siDrawerSettle 放行条件应是 `w.gen <= siDrawerDoneGen`（任何不比我旧的了结都放行；不是只认紧挨着的下一次）');
    if (!/siDrawerWaiters = keep;/.test(settleFn)) bad.push('siDrawerSettle 没有保留未放行的等待者（siDrawerWaiters = keep）');
  }
  const invFn = noComments(extractFn(src, 'siDrawerInvalidateSession') || '');
  if (!invFn) bad.push('抽不到 siDrawerInvalidateSession');
  else {
    if (!/siDrawerSession\+\+;/.test(invFn)) bad.push('siDrawerInvalidateSession 没有 siDrawerSession++');
    if (!/all\.forEach\(\(w\) => w\.resolve\(\)\);/.test(invFn) || !/siDrawerWaiters = \[\];/.test(invFn)) bad.push('siDrawerInvalidateSession 没有放行并清空全部等待者');
  }
  // ── 打开 / 关闭抽屉：会话失效 ──
  const closeFn = noComments(extractFn(src, 'siCloseDrawer') || '');
  if (!/\bsiDrawerGen\+\+;/.test(closeFn)) bad.push('siCloseDrawer 没有 siDrawerGen++（关抽屉要让在飞的旧响应失效）');
  if (!/\bsiDrawerInvalidateSession\(\);/.test(closeFn)) bad.push('siCloseDrawer 没有调用 siDrawerInvalidateSession()（关抽屉要放行被取代、正在等待的调用）');
  const openFn = noComments(extractFn(src, 'siOpenDrawer') || '');
  const oi = openFn.indexOf('siOpenId = id;');
  const oinv = openFn.indexOf('siDrawerInvalidateSession();');
  const orender = openFn.indexOf('await siRenderDrawer(id);');
  if (oi < 0 || oinv < 0 || orender < 0 || !(oi < oinv && oinv < orender)) bad.push('siOpenDrawer 没有在 `siOpenId = id;` 之后、`await siRenderDrawer(id);` 之前调用 siDrawerInvalidateSession()（紧接着的渲染必须属于新会话）');
  return bad;
}
{
  const b = drawerGenCheck(htmlSrc);
  check('[G1] siRenderDrawer 外壳 + Body 结构接线全部在位（声明 / 外壳自增代际并读会话号且都先于首个 await / Body 不自增 / 两处 await 后先核代际再做副作用 / Body await 恰两处 / superseded 返回值 / finally 里未被取代才结算 / 登记等待前双检且同一同步段 / 结算与会话失效两个函数 / siOpenDrawer 与 siCloseDrawer 都调用会话失效）', b.length === 0, b);
  //   变异表项 [名, 变异函数, 期望红在哪（正则，须命中 drawerGenCheck 返回的某条消息）]：红必须落在目标约束上，不能红在无关处
  const gm = [
    ['G2 首次 GET 返回后只核 siOpenId', (s) => s.replace('        if (siOpenId !== id || myGen !== siDrawerGen) return true;   // 被取代', '        if (siOpenId !== id) return true;   // 被取代'), /第 1 个 await 之后没有/],
    ['G3 重取返回后只核 siOpenId', (s) => s.replace('if (siOpenId !== id || myGen !== siDrawerGen) return true;   // 重取返回后同样先核（单号 + 代际）', 'if (siOpenId !== id) return true;   // 重取返回后同样先核'), /第 2 个 await 之后没有/],
    ['G4 siCloseDrawer 不再自增', (s) => s.replace('        siDrawerGen++;   // [#252 R3-V·codex 655 M-1] 关抽屉', '        // [#252 R3-V·codex 655 M-1] 关抽屉'), /siCloseDrawer 没有 siDrawerGen\+\+/],
    ['G5 进入时不自增（只快照）', (s) => s.replace('const myGen = ++siDrawerGen;', 'const myGen = siDrawerGen;'), /外壳 siRenderDrawer 没有恰一处无条件的/],
    ['G6 预载路径跳过自增', (s) => s.replace('const myGen = ++siDrawerGen;', 'const myGen = preloadedData ? siDrawerGen : ++siDrawerGen;'), /外壳 siRenderDrawer 没有恰一处无条件的/],
    // [2026-12-16] v1.210.1（#142 吸顶热修）在 siRenderActions 与附件注释之间插了吸顶同步两行，原锚点失配；改锚在 siRenderActions 与吸顶注释之间
    ['G7 Body 里多出一个 await（渲染末尾）', (s) => s.replace('        siRenderActions(iss);\n        // [#142 吸顶 2026-12-15]', '        await 0;\n        siRenderActions(iss);\n        // [#142 吸顶 2026-12-15]'), /siRenderDrawerBody 内 await 共 3 处/],
    ['G8 代际变量声明删掉', (s) => s.replace('    let siDrawerGen = 0;\n', ''), /没有恰一处 `let siDrawerGen = 0;`/],
    ['G9 首次核对被行注释掉', (s) => s.replace('        if (siOpenId !== id || myGen !== siDrawerGen) return true;   // 被取代', '        // if (siOpenId !== id || myGen !== siDrawerGen) return true;   // 被取代'), /第 1 个 await 之后没有/],
    ['G11 Body 里再自增一次代际', (s) => s.replace('async function siRenderDrawerBody(id, preloadedData, myGen) {\n', 'async function siRenderDrawerBody(id, preloadedData, myGen) {\n        ++siDrawerGen;\n'), /siRenderDrawerBody 里不许自增/],
    ['G16 Body 被取代路径回到裸 return', (s) => s.replace('myGen !== siDrawerGen) return true;   // 被取代', 'myGen !== siDrawerGen) return;   // 被取代'), /siRenderDrawerBody 的 return 应是/],
    ['G17 Body 正常渲染结束误返回 true', (s) => s.replace('        siLoadAttThumbs();\n        return false;\n', '        siLoadAttThumbs();\n        return true;\n'), /siRenderDrawerBody 的 return 应是|末尾应为/],
    ['G20 外壳没有把代际传给 Body', (s) => s.replace('await siRenderDrawerBody(id, preloadedData, myGen);', 'await siRenderDrawerBody(id, preloadedData, siDrawerGen);'), /没有在 try 里 `superseded = await siRenderDrawerBody/],
    // —— 修复批 6 F6-1：doneGen / session / waiters ——
    ['G10 外壳 finally 去掉结算（失败分支 / reject 不结算，最新一次失败时旧调用永远挂着）', (s) => s.replace('if (!superseded) siDrawerSettle(myGen);', ''), /没有 `finally \{ if \(!superseded\) siDrawerSettle/],
    ['G12 外壳 finally 连被取代的也结算（被取代的不该推进已了结代际）', (s) => s.replace('if (!superseded) siDrawerSettle(myGen);', 'siDrawerSettle(myGen);'), /没有 `finally \{ if \(!superseded\) siDrawerSettle/],
    ['G13 登记前不查会话（关抽屉发生在 Body 返回之前时，登记的等待者永远没人放行）', (s) => s.replace(' && siDrawerSession === mySession) {\n                await new Promise', ') {\n                await new Promise'), /没有 `if \(superseded && siDrawerDoneGen < myGen && siDrawerSession === mySession\)/],
    ['G14 登记前不查 doneGen（已有更新的渲染了结，仍登记等待）', (s) => s.replace('if (superseded && siDrawerDoneGen < myGen && ', 'if (superseded && '), /没有 `if \(superseded && siDrawerDoneGen < myGen/],
    ['G15 放行条件改成只认紧挨着的下一次（doneGen === myGen + 1）', (s) => s.replace('if (w.gen <= siDrawerDoneGen) w.resolve();', 'if (w.gen + 1 === siDrawerDoneGen) w.resolve();'), /放行条件应是 `w\.gen <= siDrawerDoneGen`/],
    ['G18 条件成立后、创建等待 Promise 之前插入 await（检查与 push 之间有挂起点）', (s) => s.replace('siDrawerSession === mySession) {\n                await new Promise', 'siDrawerSession === mySession) {\n                await 0;\n                await new Promise'), /登记等待的检查与 push 不在同一个同步段/],
    ['G18b 条件之前插入 await（检查本身仍与 push 同段，只被总数断言抓）', (s) => s.replace('            if (superseded && siDrawerDoneGen < myGen', '            await 0;\n            if (superseded && siDrawerDoneGen < myGen'), /外壳内 await 共 3 处/],
    // —— 修复批 8：F8-1 入口检查 / F8-6 外壳 return ——
    ['G39 删掉外壳入口检查', (s) => s.replace('        if (siOpenId !== id) return Promise.resolve();\n', ''), /外壳没有恰一处入口检查/],
    ['G40 入口检查挪到代际自增之后', (s) => s.replace('        if (siOpenId !== id) return Promise.resolve();\n', '').replace('        const myGen = ++siDrawerGen;', '        const myGen = ++siDrawerGen;\n        if (siOpenId !== id) return Promise.resolve();'), /入口检查 .* 不是外壳的第一条语句|入口检查晚于代际自增/],
    ['G41 外壳漏掉 return（调用方 await 到 undefined）', (s) => s.replace('        return (async () => {\n            let superseded = false;', '        (async () => {\n            let superseded = false;'), /外壳没有 `return \(async/],
    ['G19 外壳不读会话号', (s) => s.replace('const mySession = siDrawerSession;', 'const mySession = 0;'), /没有恰一处 `const mySession = siDrawerSession;`/],
    ['G21 siOpenDrawer 不调用会话失效', (s) => s.replace('        siDrawerInvalidateSession();\n        // codex123 末次审 MED-1', '        // codex123 末次审 MED-1'), /siOpenDrawer 没有在 `siOpenId = id;` 之后/],
    ['G21b siOpenDrawer 的会话失效挪到 siRenderDrawer 之后（新渲染属于旧会话）', (s) => s.replace('        siDrawerInvalidateSession();\n        // codex123 末次审 MED-1', '        // codex123 末次审 MED-1').replace('        await siRenderDrawer(id);\n    }\n    function siCloseDrawer()', '        const _p = siRenderDrawer(id);\n        siDrawerInvalidateSession();\n        await _p;\n    }\n    function siCloseDrawer()'), /siOpenDrawer 没有在 `siOpenId = id;` 之后/],
    ['G22 siCloseDrawer 不调用会话失效', (s) => s.replace('        siDrawerInvalidateSession();   // [修复批 6·F6-1] 同时让会话失效', '        // [修复批 6·F6-1] 同时让会话失效'), /siCloseDrawer 没有调用 siDrawerInvalidateSession/],
    ['G23 会话失效不自增会话号', (s) => s.replace('        siDrawerSession++;\n', ''), /siDrawerInvalidateSession 没有 siDrawerSession\+\+/],
    ['G24 会话失效不放行等待者', (s) => s.replace('        all.forEach((w) => w.resolve());\n', ''), /没有放行并清空全部等待者/],
    ['G25 结算不推进已了结代际', (s) => s.replace('if (gen > siDrawerDoneGen) siDrawerDoneGen = gen;', ''), /没有 `if \(gen > siDrawerDoneGen\) siDrawerDoneGen = gen;`/],
    ['G26 声明 siDrawerDoneGen 删掉', (s) => s.replace('    let siDrawerDoneGen = 0;\n', ''), /没有恰一处 `let siDrawerDoneGen = 0;`/],
    ['G27 声明 siDrawerWaiters 删掉', (s) => s.replace('    let siDrawerWaiters = [];\n', ''), /没有恰一处 `let siDrawerWaiters = \[\];`/],
    ['G28 回到修复批 5 的固定等待某个 promise（残留 siDrawerLatestRender）', (s) => s.replace('    let siDrawerSession = 0;\n', '    let siDrawerSession = 0;\n    let siDrawerLatestRender = null;\n'), /残留 siDrawerLatestRender/],
    // —— codex 656 L-4：条件绕过代际检查（字面绕过；静态判据抓不全隐蔽绕过，见本段头注释）——
    ['G29 Body 首次核对被 `if (false && …)` 绕过', (s) => s.replace('        if (siOpenId !== id || myGen !== siDrawerGen) return true;   // 被取代', '        if (false && (siOpenId !== id || myGen !== siDrawerGen)) return true;   // 被取代'), /第 1 个 await 之后没有/],
    ['G30 Body 重取核对被 `if (false && …)` 绕过', (s) => s.replace('            if (siOpenId !== id || myGen !== siDrawerGen) return true;   // 重取返回后同样先核', '            if (false && (siOpenId !== id || myGen !== siDrawerGen)) return true;   // 重取返回后同样先核'), /第 2 个 await 之后没有/],
    ['G31 Body 两处核对都被绕过', (s) => s.split('if (siOpenId !== id || myGen !== siDrawerGen) return true;').join('if (false && (siOpenId !== id || myGen !== siDrawerGen)) return true;'), /第 1 个 await 之后没有/],
    // —— 修复批 7 F7-1：siApi 的网络 reject 先核过期再决定抛不抛 ——
    //   nthCatch(s, n, repl)：把第 n 处（从 0 起）`catch (e) { if (…) return true; throw e; }` 整段换成 repl；nthTry(s, n)：把第 n 处 try/catch 整段拆成裸的 `r = await siApi(…);`
    ['G32 首次 GET 的 catch 去掉过期核对直接 throw', (s) => nthCatch(s, 0, 'catch (e) { throw e; }'), /第 1 个 await siApi 的 try 后没有 `catch/],
    ['G33 重取的 catch 去掉过期核对直接 throw', (s) => nthCatch(s, 1, 'catch (e) { throw e; }'), /第 2 个 await siApi 的 try 后没有 `catch/],
    ['G34 首次 GET 的 catch 吞掉不抛（非过期的 reject 被吞）', (s) => nthCatch(s, 0, 'catch (e) { if (siOpenId !== id || myGen !== siDrawerGen) return true; }'), /第 1 个 await siApi 的 try 后没有 `catch/],
    ['G35 重取的 catch 吞掉不抛', (s) => nthCatch(s, 1, 'catch (e) { if (siOpenId !== id || myGen !== siDrawerGen) return true; }'), /第 2 个 await siApi 的 try 后没有 `catch/],
    ['G36 首次 GET 没有 try/catch', (s) => nthTry(s, 0), /第 1 个 await siApi 不在 `try/],
    ['G37 重取没有 try/catch', (s) => nthTry(s, 1), /第 2 个 await siApi 不在 `try/],
    ['G38 catch 里的过期核对被 `if (false && …)` 绕过', (s) => nthCatch(s, 0, 'catch (e) { if (false && (siOpenId !== id || myGen !== siDrawerGen)) return true; throw e; }'), /第 1 个 await siApi 的 try 后没有 `catch/],
  ];
  const CATCH_G = /catch \(e\) \{ if \(siOpenId !== id \|\| myGen !== siDrawerGen\) return true; throw e; \}/g;
  function nthCatch(s, n, repl) { let k = -1; return s.replace(CATCH_G, (m) => { k++; return k === n ? repl : m; }); }
  function nthTry(s, n) {
    let k = -1;
    return s.replace(/try \{ r = (await siApi\('\/sys-issues\/' \+ id\);) \}\n\s*catch \(e\) \{ if \(siOpenId !== id \|\| myGen !== siDrawerGen\) return true; throw e; \}/g, (m, a) => { k++; return k === n ? 'r = ' + a : m; });
  }
  for (const [name, mutate, expectRe] of gm) {
    const m = mutate(htmlSrc);
    if (m === htmlSrc) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const bb = drawerGenCheck(m);
    check(`[${name}] [G1] 判红且红在目标约束上：${bb.length} 条（${bb[0] || ''}）`, bb.length > 0 && bb.some((x) => expectRe.test(x)), bb);
  }
}

// ── [A4] 截图下载回查（修复批 5 F5-3，预筛 LOW-3）：siOfRoundItems(rd, 'screenshots') 必须在一个 try 块内，且在 authFetch 之前 ──
//   回查的是详情里的 online_fault.rounds[].screenshots；元素混 null / 非对象时 siOfRoundItems 不抛，但保险起见整段回查仍包在 try 里：回查抛错只是「取不到文件名」，
//   继续按响应头兜底，不能让异常冒出去把下载整个吞掉。检查的是去注释后的函数源码。
function shotLookupCheck(src) {
  const bad = [];
  const fn = noComments(extractFn(src, 'siDownloadOnlineFaultShot') || '');
  if (!fn) return ['抽不到 siDownloadOnlineFaultShot'];
  const idx = fn.indexOf("siOfRoundItems(rd, 'screenshots')");
  const authIdx = fn.indexOf('authFetch(');
  if (idx < 0) bad.push("siDownloadOnlineFaultShot 里没有 `siOfRoundItems(rd, 'screenshots')`（回查必须走共用读取函数，不能直接读 rd.screenshots）");
  if (authIdx < 0) bad.push('siDownloadOnlineFaultShot 里没有 authFetch(');
  if (idx >= 0 && authIdx >= 0) {
    if (idx > authIdx) bad.push("`siOfRoundItems(rd, 'screenshots')` 回查晚于 authFetch（应先回查文件名再发请求）");
    // 找包住回查的最内层 try：位置在 idx 之前、其结束花括号在 idx 之后，且后面紧跟 catch；它必须在 authFetch 之前结束（是一层独立的回查 try，不是下载那层）
    let enclosing = null;
    const tryRe = /\btry\s*\{/g;
    let tm;
    while ((tm = tryRe.exec(fn)) !== null) {
      if (tm.index > idx) break;
      const end = findFunctionEnd(fn, tm.index);
      if (end > idx) enclosing = { start: tm.index, end };
    }
    if (!enclosing) bad.push("`siOfRoundItems(rd, 'screenshots')` 不在任何 try 块内（回查抛错会把下载整个吞掉）");
    else {
      if (!/^\s*catch\b/.test(fn.slice(enclosing.end + 1))) bad.push('包住回查的 try 后面没有 catch');
      if (enclosing.end > authIdx) bad.push('包住回查的 try 把 authFetch 也包进去了（应是单独一层回查 try，在 authFetch 之前结束）');
    }
  }
  return bad;
}
{
  const b = shotLookupCheck(htmlSrc);
  check("[A4-1] 截图下载回查 `siOfRoundItems(rd, 'screenshots')` 在独立的 try 块内、先于 authFetch", b.length === 0, b);
  const sm = [
    ['A4-m1 回查改回 (rd.screenshots || [])', (s) => s.replace("siOfRoundItems(rd, 'screenshots')", '(rd.screenshots || [])'), /没有 `siOfRoundItems\(rd, 'screenshots'\)`/],
    ['A4-m2 回查去掉 try 这一层', (s) => s.replace('        try {\n            const rounds = siDetail && siDetail.issue && siDetail.issue.online_fault && siDetail.issue.online_fault.rounds;', '        {\n            const rounds = siDetail && siDetail.issue && siDetail.issue.online_fault && siDetail.issue.online_fault.rounds;').replace('} catch (_) { known = null; }', '}'), /不在任何 try 块内/],
  ];
  for (const [name, mutate, expectRe] of sm) {
    const m = mutate(htmlSrc);
    if (m === htmlSrc) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const bb = shotLookupCheck(m);
    check(`[${name}] [A4-1] 判红且红在目标约束上：${bb.length} 条（${bb[0] || ''}）`, bb.length > 0 && bb.some((x) => expectRe.test(x)), bb);
  }
}

// ── [K] 动作提交的「页面已过期」码范围（R3-V L-3，codex 655）──
//   SYS_DETAIL_STALE 只由详情读取（GET）返回，写端点不返回：动作提交只认 ROUND_STALE / DATA_CONFLICT；详情读取的过期重取走 siOfIsDetailStale（仅 SYS_DETAIL_STALE）。
//   动作提交收到 409 SYS_DETAIL_STALE（桩）按普通业务拒绝处理——浏览器套件 C6a 逐例。
function staleCodesCheck(src, backend) {
  const bad = [];
  const dm = /const SI_OF_STALE_CODES = (\[[^\]]*\]);/.exec(src);
  const f1 = extractFn(src, 'siOfIsStale');
  const f2 = extractFn(src, 'siOfIsDetailStale');
  if (!dm || !f1 || !f2) return ['抽不到 SI_OF_STALE_CODES / siOfIsStale / siOfIsDetailStale'];
  let codes = null;
  try { codes = new Function('return ' + dm[1])(); } catch (_) { codes = null; }   // eslint-disable-line no-new-func
  if (JSON.stringify(codes) !== JSON.stringify(['ONLINE_FAULT_ROUND_STALE', 'ONLINE_FAULT_DATA_CONFLICT'])) bad.push('SI_OF_STALE_CODES 应恰为 [ROUND_STALE, DATA_CONFLICT]，实得 ' + JSON.stringify(codes));
  let api = null;
  try { api = new Function(`${dm[0]}\n${f1}\n${f2}\nreturn { stale: siOfIsStale, detail: siOfIsDetailStale };`)(); } catch (e) { return bad.concat('抽出的函数不可编译：' + e.message); }   // eslint-disable-line no-new-func
  const r = (status, code) => ({ ok: false, status, data: { code } });
  const T = (name, cond) => { if (!cond) bad.push(name); };
  T('动作提交：409 ROUND_STALE 算过期', api.stale(r(409, 'ONLINE_FAULT_ROUND_STALE')) === true);
  T('动作提交：409 DATA_CONFLICT 算过期', api.stale(r(409, 'ONLINE_FAULT_DATA_CONFLICT')) === true);
  T('动作提交：409 SYS_DETAIL_STALE 不算过期（写端点不返回它，按普通业务拒绝）', api.stale(r(409, 'SYS_DETAIL_STALE')) === false);
  T('动作提交：过期码但 HTTP 400 不算过期（判据是 409 + 码同时成立）', api.stale(r(400, 'ONLINE_FAULT_ROUND_STALE')) === false);
  T('动作提交：成功 / null 不算过期', api.stale({ ok: true, status: 200, data: {} }) === false && api.stale(null) === false);
  T('详情读取：409 SYS_DETAIL_STALE 才触发自动重取', api.detail(r(409, 'SYS_DETAIL_STALE')) === true);
  T('详情读取：409 ROUND_STALE / 400 SYS_DETAIL_STALE 不触发', api.detail(r(409, 'ONLINE_FAULT_ROUND_STALE')) === false && api.detail(r(400, 'SYS_DETAIL_STALE')) === false);
  //   [修复批 5 F5-4 / 修复批 6 F6-5·codex 656 L-3] 声明范围 = 「wbs-server/routes/ 下全部 .js 源码（递归，先去掉注释）里、以 ' " ` 任一引号写成的错误码字面量 SYS_DETAIL_STALE」，
  //   不声明「全后端」（routes/ 之外的 server.js / 中间件不在扫描面内）。要求：恰 1 处、在 routes/sys-iteration/index.js、
  //   且位于详情 GET 路由注册调用范围内（修复批 10 F10-3 起的表述：`router.get('/sys-issues/:id', …)` 这次调用的括号配对范围之内，**包括处理函数之前的中间件参数与回调里嵌套的函数**，
  //   不是「确认位于详情处理函数体内」——后者需要把回调边界单独识别出来，不引入 acorn 的前提下不做这个声明；修复批 8 起是括号范围，此前是「到下一个 `router.` 注册之前」，会把回调之后的独立辅助函数也算进去）。
  //   命中按「内容恰为该码的整个字符串字面量」计（修复批 8 起），字符串里嵌引号码（'x "SYS_DETAIL_STALE" y'）不计。
  const SCAN_DESC = 'wbs-server/routes/ 下全部 .js 源码（递归，去注释后，覆盖 \' " ` 三种引号）';
  const IDXREL = 'routes/sys-iteration/index.js';
  //   [修复批 8 F8-7·codex 657 L-7] 命中 = 「内容恰为 SYS_DETAIL_STALE 的整个字符串字面量」（扫描器收集的字面量表里 value 全等），
  //   不再用正则在文本里找「引号 + 码 + 引号」——后者会把 'x "SYS_DETAIL_STALE" y' 这种普通字符串里嵌的引号码也数进去（K14 反向对照）。
  //   位置判定：用括号配对找到 `router.get('/sys-issues/:id'` 这次调用的结束位置，命中必须落在这对括号之间（不再用「到下一个 router. 注册之前」——
  //   详情回调结束后、下一个注册之前若放了独立的辅助函数并在里面写这个码，旧判据会误判成「在详情读取处理函数内」，K15）。
  //   仍未覆盖（已知边界）：写在 `router.get('/sys-issues/:id', …)` 括号内、但不在处理函数体里的位置——中间件参数（例如鉴权中间件工厂的参数）、回调体内再嵌套的辅助函数——都判为「在详情 GET 路由注册调用范围内」。
  //   要把它们区分开，得单独识别处理函数边界，本断言不做这个声明（K16 记录了这个边界：命中移进中间件参数仍通过）。
  const scanned = backend.map((f) => { const info = { lits: [], brackets: [] }; const text = stripCommentsScan(f.text, info); return { rel: f.rel, text, info }; });
  const hits = [];
  scanned.forEach((f) => { f.info.lits.forEach((l) => { if (l.value === 'SYS_DETAIL_STALE') hits.push({ rel: f.rel, pos: l.pos, text: f.text, info: f.info }); }); });
  const n = hits.length;
  const perFile = (() => { const o = {}; hits.forEach((h) => { o[h.rel] = (o[h.rel] || 0) + 1; }); return Object.keys(o).map((k) => k + '×' + o[k]).join('、') || '无'; })();
  if (!backend.some((f) => f.rel === IDXREL)) bad.push(`扫描面 ${SCAN_DESC} 里没有 ${IDXREL}（共扫到 ${backend.length} 个文件）；扫描面失效不能当作「恰一处」`);
  if (n !== 1) bad.push(`扫描面 ${SCAN_DESC}：错误码字面量 SYS_DETAIL_STALE 应恰 1 处（详情读取的 throw），实得 ${n} 处（${perFile}）；多出来说明写端点也开始返回它，前端动作提交的过期码范围要重新核`);
  else if (hits[0].rel !== IDXREL) bad.push(`扫描面 ${SCAN_DESC}：唯一一处 SYS_DETAIL_STALE 应在 ${IDXREL}，实在 ${hits[0].rel}`);
  else {
    const t = hits[0].text;
    const reg = /router\.get\(\s*(['"`])\/sys-issues\/:id\1/.exec(t);
    if (!reg) bad.push("扫描面里找不到详情 GET 路由的注册 `router.get('/sys-issues/:id'`（注册写法变了，先核再改本断言）");
    else {
      const openPos = reg.index + 'router.get'.length;   // `router.get(` 的 `(`
      const bs = hits[0].info.brackets;
      const k0 = bs.findIndex((b) => b.pos === openPos);
      let closePos = -1;
      if (k0 >= 0) {
        let dep = 0;
        for (let k = k0; k < bs.length; k++) {
          if (')]}'.includes(bs[k].ch)) dep--; else dep++;
          if (dep === 0) { closePos = bs[k].ch === ')' ? bs[k].pos : -1; break; }
        }
      }
      if (closePos < 0) bad.push("无法用括号配对找到 `router.get('/sys-issues/:id'` 调用的结束位置（括号扫描失效，先核再改本断言）");
      else if (!(hits[0].pos > openPos && hits[0].pos < closePos)) bad.push(`扫描面 ${SCAN_DESC}：唯一一处 SYS_DETAIL_STALE 不在详情 GET 路由注册调用范围内（应位于 router.get('/sys-issues/:id', …) 这次调用的括号之间；中间件参数与嵌套函数也算在范围内）`);
    }
  }
  return bad;
}
// 后端源码去注释（修复批 6 F6-5）：stripJsComments 的两条正则对 16000 行的 index.js 不安全（字符串 / 正则字面量里的 `/*`、`//` 会吞掉真实代码，实测把唯一的命中吞成 0 处），
//   这里用逐字符扫描：识别 ' " 字符串、模板字面量（含 ${} 嵌套）、正则字面量（按前一个有效字符 / 关键字判定是正则起点还是除号），只丢注释，其余原样保留。
//   [修复批 8 F8-7] 可选第 2 参 info：扫描时顺带收集（位置都是去注释后输出文本里的下标）——
//     info.lits：每个字符串字面量 { pos, value }（' " 字符串取引号内原文；模板字面量只收不含 ${ 的，取反引号内原文）；
//     info.brackets：不在字符串 / 正则 / 模板文本里的 ( ) { } [ ] 的 { pos, ch }（用来做括号配对，找函数调用的结束位置）。
function stripCommentsScan(src, info) {
  const out = { parts: [], len: 0, push(s) { this.parts.push(s); this.len += s.length; }, join(sep) { return this.parts.join(sep); } };
  const lits = info && info.lits;
  const brackets = info && info.brackets;
  const tplStack = [];
  const n = src.length;
  const REGEX_PREV = '(,=:[!&|?{};+-*%<>~^';
  const REGEX_KW = /^(return|typeof|case|do|else|in|of|new|delete|void|throw|yield|await)$/;
  let depth = 0;
  let prev = '';
  let word = '';
  let wordOpen = false;
  let i = 0;
  const readTemplate = () => {   // i 指向反引号之后 / 「}」之后：输出模板文本，直到闭合反引号或下一个 ${
    while (i < n) {
      const c = src[i];
      if (c === '\\') { out.push(src.substr(i, 2)); i += 2; continue; }
      if (c === '`') { out.push(c); i++; prev = '`'; word = ''; wordOpen = false; return; }
      if (c === '$' && src[i + 1] === '{') { out.push('${'); i += 2; tplStack.push(depth); depth++; prev = '{'; word = ''; wordOpen = false; return; }
      out.push(c); i++;
    }
  };
  while (i < n) {
    const c = src[i];
    const d = src[i + 1];
    if (c === '/' && d === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && d === '*') { const e = src.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; out.push(src.slice(i, end).replace(/[^\n]/g, ' ')); i = end; continue; }
    if (c === '"' || c === "'") {
      let j = i + 1;
      while (j < n && src[j] !== c && src[j] !== '\n') { if (src[j] === '\\') j++; j++; }
      if (lits && src[j] === c) lits.push({ pos: out.len, value: src.slice(i + 1, j) });
      out.push(src.slice(i, Math.min(j + 1, n))); i = Math.min(j + 1, n); prev = c; word = ''; wordOpen = false; continue;
    }
    if (c === '`') {
      if (lits) {   // 不含 ${ 的模板字面量：取到下一个未转义的反引号
        let j = i + 1;
        while (j < n && src[j] !== '`' && !(src[j] === '$' && src[j + 1] === '{')) { if (src[j] === '\\') j++; j++; }
        if (src[j] === '`') lits.push({ pos: out.len, value: src.slice(i + 1, j) });
      }
      out.push(c); i++; readTemplate(); continue;
    }
    if (c === '}' && tplStack.length && depth - 1 === tplStack[tplStack.length - 1]) { depth--; tplStack.pop(); out.push(c); i++; readTemplate(); continue; }
    if (c === '{') { depth++; if (brackets) brackets.push({ pos: out.len, ch: c }); out.push(c); i++; prev = c; word = ''; wordOpen = false; continue; }
    if (c === '}') { depth--; if (brackets) brackets.push({ pos: out.len, ch: c }); out.push(c); i++; prev = c; word = ''; wordOpen = false; continue; }
    if (c === '/') {
      const canRegex = prev === '' || REGEX_PREV.includes(prev) || (/[A-Za-z_$]/.test(prev) && REGEX_KW.test(word));
      if (canRegex) {
        let j = i + 1;
        let inClass = false;
        let ok = false;
        while (j < n && src[j] !== '\n') {
          const x = src[j];
          if (x === '\\') { j += 2; continue; }
          if (x === '[') inClass = true; else if (x === ']') inClass = false;
          else if (x === '/' && !inClass) { ok = true; break; }
          j++;
        }
        if (ok) {
          j++;
          while (j < n && /[a-z]/i.test(src[j])) j++;
          out.push(src.slice(i, j)); i = j; prev = 'a'; word = ''; wordOpen = false; continue;
        }
      }
      out.push(c); i++; prev = c; word = ''; wordOpen = false; continue;
    }
    if (brackets && '()[]'.includes(c)) brackets.push({ pos: out.len, ch: c });
    out.push(c); i++;
    if (/\s/.test(c)) { wordOpen = false; continue; }
    prev = c;
    if (/[A-Za-z0-9_$]/.test(c)) { word = wordOpen ? word + c : c; wordOpen = true; } else { word = ''; wordOpen = false; }
  }
  return out.join('');
}
// 递归读 routes/ 下全部 .js（相对 wbs-server 的路径用 / 分隔）；readdirSync 带类型，不跟随联接
function readRoutesJs() {
  const root = path.join(__dirname, '..', 'routes');
  const out = [];
  (function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (ent.isFile() && ent.name.endsWith('.js')) out.push({ rel: 'routes/' + path.relative(root, p).split(path.sep).join('/'), text: fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') });
    }
  })(root);
  return out;
}
{
  const ROUTES = readRoutesJs();
  const b = staleCodesCheck(htmlSrc, ROUTES);
  check('[K1] 动作提交过期码 = [ROUND_STALE, DATA_CONFLICT]；SYS_DETAIL_STALE 只属详情读取（前端两个判定函数行为 + 后端 routes/ 全部 .js 递归扫描只有一处返回且在 sys-iteration/index.js）', b.length === 0, b);
  check('[K1b] 在场证明：扫描面读到 routes/ 下 ≥ 2 个 .js 且含 routes/sys-iteration/index.js（防扫描面退化成单文件）', ROUTES.length >= 2 && ROUTES.some((f) => f.rel === 'routes/sys-iteration/index.js'), ROUTES.map((f) => f.rel));
  const swap = (rel, fn) => ROUTES.map((f) => (f.rel === rel ? { rel: f.rel, text: fn(f.text) } : f));
  const IDX = 'routes/sys-iteration/index.js';
  const sameRoutes = (x) => x === ROUTES;
  const km = [
    ['K2 动作提交过期码把 SYS_DETAIL_STALE 加回去', htmlSrc.replace("'ONLINE_FAULT_DATA_CONFLICT'];", "'ONLINE_FAULT_DATA_CONFLICT', 'SYS_DETAIL_STALE'];"), ROUTES, /SI_OF_STALE_CODES 应恰为|409 SYS_DETAIL_STALE 不算过期/],
    ['K3 动作提交过期码少一个（DATA_CONFLICT）', htmlSrc.replace("['ONLINE_FAULT_ROUND_STALE', 'ONLINE_FAULT_DATA_CONFLICT'];", "['ONLINE_FAULT_ROUND_STALE'];"), ROUTES, /SI_OF_STALE_CODES 应恰为|DATA_CONFLICT 算过期/],
    ['K4 详情读取判定放宽到整个过期码集合', htmlSrc.replace("r.data.code === 'SYS_DETAIL_STALE'", 'SI_OF_STALE_CODES.includes(r.data.code)'), ROUTES, /详情读取/],
    ['K5 动作提交判定去掉 409 状态核对', htmlSrc.replace('!r.ok && r.status === 409 && r.data && SI_OF_STALE_CODES', '!r.ok && r.data && SI_OF_STALE_CODES'), ROUTES, /HTTP 400 不算过期/],
    ['K6 后端 sys-iteration/index.js 写端点也开始返回 SYS_DETAIL_STALE', htmlSrc, swap(IDX, (t) => t.replace("throw new SysTransitionError(409, 'SYS_DETAIL_STALE',", "throw new SysTransitionError(409, 'SYS_DETAIL_STALE', 'x'); throw new SysTransitionError(409, 'SYS_DETAIL_STALE',")), /应恰 1 处.*实得 2 处/],
    // 修复批 5 F5-4：扫描面扩到 routes/ 全部 .js——别的路由文件返回它也要判红（原先只读 index.js，这种情况抓不到）
    ['K7 另一个路由文件（routes/ 下新增 .js）也返回 SYS_DETAIL_STALE', htmlSrc, ROUTES.concat([{ rel: 'routes/other-module/index.js', text: "throw new Error('x'); const e = { code: 'SYS_DETAIL_STALE' };\n" }]), /应恰 1 处.*other-module/],
    ['K8 唯一一处挪到了别的路由文件（index.js 里没有了）', htmlSrc, swap(IDX, (t) => t.replace("throw new SysTransitionError(409, 'SYS_DETAIL_STALE',", "throw new SysTransitionError(409, 'SYS_DETAIL_X',")).concat([{ rel: 'routes/other-module/index.js', text: "const e = { code: 'SYS_DETAIL_STALE' };\n" }]), /应在 routes\/sys-iteration\/index\.js，实在 routes\/other-module\/index\.js/],
    ['K9 扫描面里没有 sys-iteration/index.js（扫描面失效）', htmlSrc, ROUTES.filter((f) => f.rel !== IDX), /扫描面 .* 里没有 routes\/sys-iteration\/index\.js/],
    // 修复批 6 F6-5：三种引号 / 位置限定 / 注释不计数
    ['K10 双引号：index.js 新增一个写端点返回 "SYS_DETAIL_STALE"', htmlSrc, swap(IDX, (t) => t + "\nrouter.post('/sys-issues/:id/k10-probe', (req, res) => res.status(409).json({ code: \"SYS_DETAIL_STALE\" }));\n"), /应恰 1 处.*实得 2 处/],
    ['K11 反引号：另一个路由文件用模板字面量写 `SYS_DETAIL_STALE`', htmlSrc, ROUTES.concat([{ rel: 'routes/other-module/index.js', text: 'const e = { code: `SYS_DETAIL_STALE` };\n' }]), /应恰 1 处.*other-module/],
    ['K12 把唯一命中挪进写路由（提交端点内），详情 GET 路由注册调用里不再有', htmlSrc, swap(IDX, (t) => t
      .replace("throw new SysTransitionError(409, 'SYS_DETAIL_STALE',", "throw new SysTransitionError(409, 'SYS_DETAIL_X',")
      .replace("router.post('/sys-issues/:id/submit', authenticateToken, requireSysSchemaReady, async (req, res) => {", "router.post('/sys-issues/:id/submit', authenticateToken, requireSysSchemaReady, async (req, res) => {\n    const k12 = 'SYS_DETAIL_STALE';")), /不在详情 GET 路由注册调用范围内/],
    // 修复批 8 F8-7：位置判据收窄到调用括号内——回调结束后、下一个注册之前的独立辅助函数里写这个码，旧判据（到下一个 router. 之前）会把它算进详情注册范围
    ['K15 唯一命中挪进详情回调之后、提交端点注册之前的独立辅助函数', htmlSrc, swap(IDX, (t) => t
      .replace("throw new SysTransitionError(409, 'SYS_DETAIL_STALE',", "throw new SysTransitionError(409, 'SYS_DETAIL_X',")
      .replace("router.post('/sys-issues/:id/submit', authenticateToken, requireSysSchemaReady, async (req, res) => {", "function k15Helper() { return 'SYS_DETAIL_STALE'; }\n  router.post('/sys-issues/:id/submit', authenticateToken, requireSysSchemaReady, async (req, res) => {")), /不在详情 GET 路由注册调用范围内/],
  ];
  for (const [name, h, i, expectRe] of km) {
    if (h === htmlSrc && sameRoutes(i)) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const bb = staleCodesCheck(h, i);
    check(`[${name}] [K1] 判红且红在目标约束上：${bb.length} 条（${(bb[0] || '').slice(0, 60)}）`, bb.length > 0 && bb.some((x) => expectRe.test(x)), bb);
  }
  // 反向对照（必须不红）：注释里出现该字面量不计数——行注释、块注释各一处，加进 index.js 后判定结果与原样相同
  {
    const withComments = swap(IDX, (t) => t + "\n// 注释里的 'SYS_DETAIL_STALE' 与 \"SYS_DETAIL_STALE\" 不计数\n/* 块注释 `SYS_DETAIL_STALE` 也不计数 */\n");
    const bb = staleCodesCheck(htmlSrc, withComments);
    check('[K13] 反向对照：index.js 里新增含 SYS_DETAIL_STALE 字面量的行注释与块注释，判定仍通过（注释不计数）', bb.length === 0 && withComments !== ROUTES, bb);
  }
  // 修复批 8 F8-7：普通字符串里嵌引号码不是错误码字面量，不计数（旧写法 /(['"`])SYS_DETAIL_STALE\1/ 会把它数成一处，使判定误红）
  {
    const embedded = swap(IDX, (t) => t + "\nconst k14a = 'x \"SYS_DETAIL_STALE\" y';\nconst k14b = \"x 'SYS_DETAIL_STALE' y\";\nconst k14c = `x \"SYS_DETAIL_STALE\" ${1} y`;\nconst k14d = `x SYS_DETAIL_STALE y`;\n");
    const bb = staleCodesCheck(htmlSrc, embedded);
    check('[K14] 反向对照：index.js 里新增普通字符串嵌引号码（\'x "SYS_DETAIL_STALE" y\' 等 4 种写法），判定仍通过（只数内容恰为该码的整个字面量）', bb.length === 0 && embedded !== ROUTES, bb);
    //   对照组：同样的位置换成内容恰为该码的字面量（'SYS_DETAIL_STALE'）必须判红，证明上面的「通过」不是因为字面量表根本没收集到东西
    const exact = swap(IDX, (t) => t + "\nconst k14e = 'SYS_DETAIL_STALE';\n");
    const bx = staleCodesCheck(htmlSrc, exact);
    check('[K14b] 对照组：同位置写内容恰为该码的字面量，判红（应恰 1 处，实得 2 处）', bx.some((x) => /应恰 1 处.*实得 2 处/.test(x)), bx);
  }
  // 修复批 10 F10-3（codex 658 L-3）：已知边界的记录——唯一命中移进详情路由注册调用的中间件参数里（处理函数体里不再有），本断言按「路由注册调用范围内」判通过。
  //   这里钉的是**声明的范围**，不是理想行为：契约与诊断文案都只声称「位于详情 GET 路由注册调用范围内」，所以这个构造通过是符合声明的；若将来要收紧到处理函数体内，这条应改成判红。
  {
    const mw = swap(IDX, (t) => t
      .replace("throw new SysTransitionError(409, 'SYS_DETAIL_STALE',", "throw new SysTransitionError(409, 'SYS_DETAIL_X',")
      .replace("router.get('/sys-issues/:id', authenticateToken, requireSysSchemaReady, async (req, res) => {", "router.get('/sys-issues/:id', ((c) => (req, res, next) => next())('SYS_DETAIL_STALE'), authenticateToken, requireSysSchemaReady, async (req, res) => {"));
    const bb = staleCodesCheck(htmlSrc, mw);
    check('[K16] 边界记录（已知通过，按声明范围）：唯一命中移进详情路由注册调用的中间件参数，判定通过——声明的范围是「路由注册调用的括号内」，不含「处理函数体」的保证', bb.length === 0 && mw !== ROUTES, bb);
  }
}

// ── [W] 接线（R3c）：记录区插在开发成员与演进时间线之间；时间线调用传 online_fault；履历展开区只挂 online_fault_fix 行 ──
function noComments(s) { return stripJsComments(s); }
function wiringR3c(src) {
  const bad = [];
  const drawer = noComments(drawerBody(src));
  if (!/const ofRecords = siOnlineFaultRecordsHtml\(iss\);/.test(drawer)) bad.push('siRenderDrawer 内没有 ofRecords = siOnlineFaultRecordsHtml(iss)');
  if (!/\+ notify \+ chat \+ ofRecords \+ tl;/.test(drawer)) bad.push('ofRecords 没有拼进详情体（应在 chat 之后、tl 之前）');
  if (!/siRenderTimeline\(tlEvents, r\.data\.attachments \|\| \[\], iss && iss\.title, iss && iss\.online_fault\)/.test(drawer)) bad.push('siRenderTimeline 调用没有传 iss.online_fault');
  const tlFn = noComments(extractFn(src, 'siRenderTimeline') || '');
  if (!/function siRenderTimeline\(list, atts, currentTitle, ofBlock\)/.test(noComments(src))) bad.push('siRenderTimeline 签名缺 ofBlock 参数');
  if (!/const ofFixHtml = key === 'online_fault_fix' \? siOfFixDetailHtml\(parsedPayload, ofBlock\) : '';/.test(tlFn)) bad.push('履历展开区没有只挂在 online_fault_fix 行');
  if (!/\$\{esc\(label\)\}\$\{roundTxt\}\$\{esc\(ofRoundTxt\)\}<\/span>\$\{summaryHtml\}\$\{flow\}\$\{ofFixHtml\}/.test(tlFn)) bad.push('时间线行模板没有输出 ofRoundTxt / ofFixHtml');
  if (!/const ofRoundTxt = ofCode \? siOfTlRoundSuffix\(parsedPayload\) : '';/.test(tlFn)) bad.push('轮次后缀没有走 siOfTlRoundSuffix');
  return bad;
}
{
  const b = wiringR3c(htmlSrc);
  check('[W1] 记录区 / 时间线展开区 / 轮次后缀的接线全部在位（去注释后匹配）', b.length === 0, b);
  const wm = [
    ['W2 记录区没拼进详情体', (s) => s.replace('+ notify + chat + ofRecords + tl;', '+ notify + chat + tl;')],
    ['W3 时间线调用不传 online_fault', (s) => s.replace('iss && iss.title, iss && iss.online_fault)}</div>`;', 'iss && iss.title)}</div>`;')],
    ['W4 展开区挂到所有 online_fault_* 行', (s) => s.replace("key === 'online_fault_fix' ? siOfFixDetailHtml", "ofCode ? siOfFixDetailHtml")],
    ['W5 展开区没输出到行模板', (s) => s.replace('${summaryHtml}${flow}${ofFixHtml}', '${summaryHtml}${flow}')],
    ['W6 接线赋值被行注释掉', (s) => s.replace('        const ofRecords = siOnlineFaultRecordsHtml(iss);', '        // const ofRecords = siOnlineFaultRecordsHtml(iss);')],
  ];
  for (const [name, mutate] of wm) {
    const m = mutate(htmlSrc);
    if (m === htmlSrc) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const bb = wiringR3c(m);
    check(`[${name}] [W1] 判红：${bb.length} 条（${bb[0] || ''}）`, bb.length > 0, bb);
  }
}

// ── [C] 样式（修复批 1）：表态原文（记录区 + 履历展开区）pre-wrap；展开区行内 ──
function cssCheck(src) {
  const bad = [];
  const rule = (sel) => { const m = new RegExp('^\\s*' + sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\s*\\{([^}]*)\\}', 'm').exec(src); return m ? m[1] : null; };
  const a = rule('.si-ofr-stmt');
  if (a === null || !/white-space:\s*pre-wrap/.test(a)) bad.push('.si-ofr-stmt 缺 white-space: pre-wrap');
  const b = rule('.si-tl-of-fix li');
  if (b === null || !/white-space:\s*pre-wrap/.test(b)) bad.push('.si-tl-of-fix li 缺 white-space: pre-wrap');
  const c = rule('.si-tl-of-fix');
  if (c === null || !/display:\s*inline-block\b/.test(c)) bad.push('.si-tl-of-fix 缺 display: inline-block（display:inline 会被 summary 的块级拆成匿名块让操作人掉行）');
  else if (!/vertical-align:\s*top\b/.test(c)) bad.push('.si-tl-of-fix 缺 vertical-align: top（展开后操作人要留在展开区顶部那一行，baseline 会把它压到展开区底部）');
  return bad;
}
{
  const b = cssCheck(htmlSrc);
  check('[C1] .si-ofr-stmt / .si-tl-of-fix li 有 pre-wrap，.si-tl-of-fix 是 display: inline-block 且 vertical-align: top', b.length === 0, b);
  const cm = [
    ['C2 记录区表态去掉 pre-wrap', (s) => s.replace('.si-ofr-stmt { white-space: pre-wrap; }', '.si-ofr-stmt { }')],
    ['C3 展开区条目去掉 pre-wrap', (s) => s.replace('.si-tl-of-fix li { white-space: pre-wrap; }', '.si-tl-of-fix li { }')],
    ['C4 展开区去掉 display: inline-block', (s) => s.replace('.si-tl-of-fix { display: inline-block; ', '.si-tl-of-fix { ')],
    ['C6 展开区 vertical-align: top 改成 baseline', (s) => s.replace('.si-tl-of-fix { display: inline-block; vertical-align: top; ', '.si-tl-of-fix { display: inline-block; vertical-align: baseline; ')],
    ['C5 展开区改回 display: inline（假修形态）', (s) => s.replace('.si-tl-of-fix { display: inline-block; ', '.si-tl-of-fix { display: inline; ')],
  ];
  for (const [name, mutate] of cm) {
    const m = mutate(htmlSrc);
    if (m === htmlSrc) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const bb = cssCheck(m);
    check(`[${name}] [C1] 判红：${bb.length} 条（${bb[0] || ''}）`, bb.length > 0, bb);
  }
}

// ── [P] 待我处理（R3c）：siIsMyPending 与分段计数都读后端投影列 my_online_fault_pending，状态门前端叠加 ──
function pendingCheck(src) {
  const bad = [];
  const fnSrc = noComments(extractFn(src, 'siIsMyPending') || '');
  const brkSrc = noComments(extractFn(src, 'siMyPendingBreakdown') || '');
  const re = /\(item\.status === '线上异常' && Number\(item\.my_online_fault_pending\) === 1\)/;
  if (!fnSrc) bad.push('抽不到 siIsMyPending');
  else if (!re.test(fnSrc)) bad.push("siIsMyPending 缺 (item.status === '线上异常' && Number(item.my_online_fault_pending) === 1) 分支");
  if (!brkSrc) bad.push('抽不到 siMyPendingBreakdown');
  else if (!/\['线上异常待处理', vis\.filter\(i => i\.status === '线上异常' && Number\(i\.my_online_fault_pending\) === 1\)\.length\]/.test(brkSrc)) bad.push('siMyPendingBreakdown 缺「线上异常待处理」分段');
  return bad;
}
{
  const b = pendingCheck(htmlSrc);
  check('[P1] siIsMyPending 有线上异常分支（状态门 + 读 my_online_fault_pending），分段计数同口径', b.length === 0, b);
  const pm = [
    ['P2 谓词分支删掉', (s) => s.replace("            || (item.status === '线上异常' && Number(item.my_online_fault_pending) === 1)\n", '')],
    ['P3 谓词去掉状态门（暂缓中也计）', (s) => s.replace("(item.status === '线上异常' && Number(item.my_online_fault_pending) === 1)", '(Number(item.my_online_fault_pending) === 1)')],
    ['P4 谓词改读别的列', (s) => s.replace("Number(item.my_online_fault_pending) === 1)\n            // ③", "Number(item.my_dev_pending) === 1)\n            // ③")],
    ['P5 分段计数删掉', (s) => s.replace(/ *\['线上异常待处理'[^\n]*\n/, '')],
    ['P7 分段名改回「线上异常待表态」', (s) => s.replace("['线上异常待处理', vis", "['线上异常待表态', vis")],
    ['P6 谓词分支被行注释掉', (s) => s.replace("            || (item.status === '线上异常' && Number(item.my_online_fault_pending) === 1)", "            // || (item.status === '线上异常' && Number(item.my_online_fault_pending) === 1)")],
  ];
  for (const [name, mutate] of pm) {
    const m = mutate(htmlSrc);
    if (m === htmlSrc) { check(`[${name}] 变异锚点存在`, false, '替换未命中'); continue; }
    const bb = pendingCheck(m);
    check(`[${name}] [P1] 判红：${bb.length} 条（${bb[0] || ''}）`, bb.length > 0, bb);
  }
}

// ── [M] 内存变异：对函数源码改动后重新抽取求值，[U] 必须判红 ──
{
  const mutations = [
    ['M1 取第一轮而不是 open 轮', (s) => s.replace('x && x.id === of.open_fault_id', 'x'), '多轮'],
    ['M2 去掉单上 kind 优先分支', (s) => s.replace("if (iss.online_source_kind) return SI_ONLINE_SOURCE_LABEL[iss.online_source_kind] || iss.online_source_kind;", ''), '已上线'],
    ['M3 去掉快照 kind 的字典守卫（值域外露原始 key / 空文案）', (s) => s.replace("if (!label) return '';", ''), '字典'],
    ['M4 去掉「快照」注明', (s) => s.replace("'（登记线上异常时的快照）'", "''"), '快照注明'],
    ['M5 去掉 open_fault_id 空值守卫', (s) => s.replace('!of.open_fault_id || ', ''), 'open 为空'],
    ['M6 字典命中改用裸下标（原型键 constructor 当命中）', (s) => s.replace("Object.prototype.hasOwnProperty.call(SI_ONLINE_SOURCE_LABEL, round.last_online_source_kind)\n            ? SI_ONLINE_SOURCE_LABEL[round.last_online_source_kind] : ''", 'SI_ONLINE_SOURCE_LABEL[round.last_online_source_kind]'), '原型键'],
    ['M7 去掉批次号附注', (s) => s.replace("(round.last_release_no ? ' · 批次 ' + round.last_release_no : '')", "''"), '批次号'],
  ];
  for (const [name, mutate, hint] of mutations) {
    const mutated = { labelDecl: real.labelDecl, fnSrc: mutate(real.fnSrc) };
    if (mutated.fnSrc === real.fnSrc) { check(`[${name}] 变异锚点存在（替换确实改动了源码）`, false, '替换未命中'); continue; }
    let fn = null;
    try { fn = compile(mutated); } catch (e) { fn = null; }
    if (!fn) { check(`[${name}] 变异后源码可编译`, false); continue; }
    const bad = runCases(fn);
    check(`[${name}] [U] 用例判红（${hint}）：被判红 ${bad.length} 条`, bad.length > 0, bad.slice(0, 2));
  }
  // M8 接线变异（作用于页面源码文本而非函数源码）：删掉 iss.online_fault 接线赋值 → [S4] 必须判红；改读别处（r.data.issue.online_fault）同样判红
  const unwired = htmlSrc.replace(/ *iss\.online_fault = r\.data\.online_fault \|\| null;\n/, '');
  check('[M8] 变异锚点存在（接线赋值行确实被删掉）', unwired !== htmlSrc);
  check('[M8] [S4] 判红（删掉 `iss.online_fault = r.data.online_fault` 接线）', wiringOk(unwired) === false);
  const rewired = htmlSrc.replace('iss.online_fault = r.data.online_fault || null;', 'iss.online_fault = (r.data.issue || {}).online_fault || null;');
  check('[M8b] [S4] 判红（接线改读 issue 内的 online_fault，后端并不在那里）', rewired !== htmlSrc && wiringOk(rewired) === false);
  const lineCommented = htmlSrc.replace('        iss.online_fault = r.data.online_fault || null;', '        // iss.online_fault = r.data.online_fault || null;');
  check('[M8c] [S4] 判红（接线赋值被行注释掉：先去注释再匹配，注释里的赋值不算）', lineCommented !== htmlSrc && wiringOk(lineCommented) === false);
  const blockCommented = htmlSrc.replace('iss.online_fault = r.data.online_fault || null;', '/* iss.online_fault = r.data.online_fault || null; */');
  check('[M8d] [S4] 判红（接线赋值被块注释包住）', blockCommented !== htmlSrc && wiringOk(blockCommented) === false);
}

console.log(`\nPASS=${pass} FAIL=${fail}`);
if (fail > 0) process.exit(1);
console.log(`[全部通过] ${pass}/${pass} ✓ #252 线上异常 R3a–R3c 前端静态验证通过（上线方式读快照 / 标签对拍 / 结局字典 / 记录区与履历展开区 / 接线 / 样式 / 待我处理，均配内存变异）`);

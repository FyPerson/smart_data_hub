// scripts/verify-sys-rel-group-static.js — #142 系统迭代·关联组 C1 静态守卫（纯源码解析，不起服务、不建库、不依赖 node_modules）
//
//   用法：node scripts/verify-sys-rel-group-static.js
//
//   守的是「接口脚本测不到的写法约束」：
//     [1] 标记成对：routes/sys-iteration/index.js 里 REL-GROUP-BEGIN / REL-GROUP-END 成对、不嵌套、至少 1 段（后面几条都只在这些段里找）
//     [2] 两张新表既在必需表清单 SYS_REQUIRED_TABLES、也在就绪复查的 checks 数组里（两处缺一处会留「表在但列缺」或「列全但表缺」的口子）；
//         两份关键列常量写在 _internals 里导出（接口脚本从那里取，不手抄第二份清单）
//     [3] 新代码不引用 isSysCoordinator（该函数是旧口径的受理人∪管理员判据，关联组走绑定对接人精判）
//     [4] 关联组段里恰好 1 处 INSERT INTO sys_issue_timeline：event_type 是字面量 'note'；action_code 是 `?` 绑定到局部变量 actionCode；
//         该变量在其所属函数里的赋值只有 'rel_group_join' 与 'rel_group_leave' 两个字面量（动作码不从请求取）
//     [5] derive_root_id 的写入只在 utils/sys-derive-numbering.js 一处：routes/ 下没有任何语句改写 derive_root_id
//         （关联组靠「成员行只落族根」；谁能改族根，关联组的不变量就破）
//     [6] 关联组新增的响应字段名不带 group_ 前缀（与已有表的 group 字样脱钩）；成功响应恰为 { id, name, dissolved }
//
//   每条断言配一个对照样本：用同一份检查函数跑「故意改坏的文本」，必须判红，防检查本身失效变成永远绿。
'use strict';
const assert = require('assert');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const INDEX_JS = path.join(ROOT, 'routes', 'sys-iteration', 'index.js');
const read = (p) => fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n');   // 先把 CRLF 换成 LF 再匹配

let passed = 0;
const ok = (m) => { passed++; console.log('  ✓ ' + m); };

// ───────────────────────── 文本工具 ─────────────────────────

/** 去掉 // 行注释与块注释（简化版：只用于已知形态的源码片段；字符串里的 // 在本文件检查的片段里不出现，如 URL 不在关联组段内） */
function stripComments(src) {
  let out = '';
  let i = 0;
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === '/' && n === '/') { while (i < src.length && src[i] !== '\n') i++; continue; }
    if (c === '/' && n === '*') {   // 块注释去掉，但保留其中的换行（让后面按行号报站点位置时与源文件一致）
      const e = src.indexOf('*/', i + 2);
      const endI = e < 0 ? src.length : e + 2;
      out += src.slice(i, endI).replace(/[^\n]/g, '');
      i = endI;
      continue;
    }
    if (c === '\'' || c === '"') {
      const q = c; out += c; i++;
      while (i < src.length && src[i] !== q && src[i] !== '\n') { if (src[i] === '\\') { out += src[i++]; } out += src[i++]; }
      if (i < src.length && src[i] === q) { out += q; i++; }
      continue;
    }
    if (c === '`') {
      out += c; i++;
      while (i < src.length && src[i] !== '`') { if (src[i] === '\\') { out += src[i++]; } out += src[i++]; }
      if (i < src.length) { out += '`'; i++; }
      continue;
    }
    out += c; i++;
  }
  return out;
}

/** 取 REL-GROUP-BEGIN … REL-GROUP-END 之间的文本；标记不成对 / 嵌套 / 为零段 → 抛错 */
function extractSegments(src) {
  const lines = src.split('\n');
  const segs = [];
  let cur = null;
  lines.forEach((ln, idx) => {
    const isBegin = /\bREL-GROUP-BEGIN\b/.test(ln);
    const isEnd = /\bREL-GROUP-END\b/.test(ln);
    if (isBegin && isEnd) throw new Error(`第 ${idx + 1} 行同时含 BEGIN 与 END 标记`);
    if (isBegin) {
      if (cur) throw new Error(`第 ${idx + 1} 行 BEGIN 嵌套（上一段第 ${cur.start} 行开始还没结束）`);
      cur = { start: idx + 1, body: [] };
    } else if (isEnd) {
      if (!cur) throw new Error(`第 ${idx + 1} 行 END 前没有 BEGIN`);
      segs.push({ start: cur.start, end: idx + 1, text: cur.body.join('\n') });
      cur = null;
    } else if (cur) {
      cur.body.push(ln);
    }
  });
  if (cur) throw new Error(`第 ${cur.start} 行 BEGIN 没有对应的 END`);
  if (segs.length === 0) throw new Error('没有任何 REL-GROUP 标记段');
  return segs;
}

/** 从 startRe 命中处起配对花括号 / 方括号，返回括号内文本（不含外层括号） */
function balancedFrom(src, openIdx) {
  const open = src[openIdx];
  const close = open === '[' ? ']' : open === '{' ? '}' : ')';
  let depth = 0;
  for (let i = openIdx; i < src.length; i++) {
    const c = src[i];
    if (c === '\'' || c === '"' || c === '`') {
      const q = c; i++;
      while (i < src.length && src[i] !== q) { if (src[i] === '\\') i++; i++; }
      continue;
    }
    if (c === open) depth++;
    else if (c === close) { depth--; if (depth === 0) return src.slice(openIdx + 1, i); }
  }
  throw new Error('括号不配对');
}

function arrayBodyAfter(src, re, label) {
  const m = re.exec(src);
  if (!m) throw new Error(`找不到 ${label}`);
  const openIdx = src.indexOf('[', m.index + m[0].length - 1);
  return balancedFrom(src, openIdx);
}

// ───────────────────────── 各条检查（输入全是文本，便于喂对照样本） ─────────────────────────

/** [2] 两张表同时在 SYS_REQUIRED_TABLES 与 checks 数组里；关键列常量在 _internals 导出 */
function checkTablesRegistered(indexSrc) {
  const req = stripComments(arrayBodyAfter(indexSrc, /const SYS_REQUIRED_TABLES = \[/, 'SYS_REQUIRED_TABLES'));
  const checks = stripComments(arrayBodyAfter(indexSrc, /const checks = \[(?=\n\s*\['sys_issues')/, '就绪复查 checks 数组'));
  const problems = [];
  for (const t of ['sys_issue_rel_groups', 'sys_issue_rel_group_members']) {
    if (!req.includes(`'${t}'`)) problems.push(`SYS_REQUIRED_TABLES 缺 ${t}`);
  }
  if (!/\[\s*'sys_issue_rel_groups'\s*,\s*SYS_REL_GROUPS_KEY_COLS\s*\]/.test(checks)) problems.push('checks 缺 [sys_issue_rel_groups, SYS_REL_GROUPS_KEY_COLS]');
  if (!/\[\s*'sys_issue_rel_group_members'\s*,\s*SYS_REL_GROUP_MEMBERS_KEY_COLS\s*\]/.test(checks)) problems.push('checks 缺 [sys_issue_rel_group_members, SYS_REL_GROUP_MEMBERS_KEY_COLS]');
  // _internals 对象字面量从 `const _internals = {` 到文件尾：导出项都是独占一行的简写 `NAME,`
  const intIdx = indexSrc.indexOf('const _internals = {');
  if (intIdx < 0) problems.push('找不到 const _internals = {');
  const internalsText = intIdx < 0 ? '' : indexSrc.slice(intIdx);
  for (const n of ['SYS_REL_GROUPS_KEY_COLS', 'SYS_REL_GROUP_MEMBERS_KEY_COLS', 'SYS_REQUIRED_TABLES']) {
    if (!new RegExp(`^[ \\t]*${n},`, 'm').test(internalsText)) problems.push(`_internals 没导出 ${n}`);
  }
  return problems;
}

/** [3] 段里不含 isSysCoordinator（注释也算，防「注释里写着旧判据」被后人照抄） */
function checkNoCoordinator(segments) {
  const hits = [];
  for (const s of segments) if (/isSysCoordinator/.test(s.text)) hits.push(`第 ${s.start}–${s.end} 行段含 isSysCoordinator`);
  return hits;
}

/** [4] 时间线写入：段里恰 1 处；event_type 字面量 'note'；action_code 绑 actionCode；actionCode 只被赋两个字面量 */
function checkTimelineWrite(segments) {
  const problems = [];
  const joined = segments.map(s => s.text).join('\n');
  const code = stripComments(joined);
  const inserts = [...code.matchAll(/INSERT INTO sys_issue_timeline\s*\(([^)]*)\)\s*VALUES\s*\(([^)]*)\)/g)];
  const insertCount = (code.match(/INSERT INTO sys_issue_timeline/g) || []).length;
  if (insertCount !== 1) problems.push(`关联组段里 INSERT INTO sys_issue_timeline 应恰 1 处，实得 ${insertCount}`);
  if (inserts.length !== 1) { problems.push(`写入语句形态不是「(列) VALUES (值)」单语句，匹配到 ${inserts.length} 处`); return problems; }
  const cols = inserts[0][1].split(',').map(s => s.trim());
  const vals = inserts[0][2].split(',').map(s => s.trim());
  if (cols.length !== vals.length) { problems.push(`列数 ${cols.length} 与值数 ${vals.length} 不等`); return problems; }
  const val = (c) => vals[cols.indexOf(c)];
  if (val('event_type') !== '\'note\'') problems.push(`event_type 应为字面量 'note'，实得 ${val('event_type')}`);
  if (val('action_code') !== '?') problems.push(`action_code 应是 ? 占位，实得 ${val('action_code')}`);
  // 找出参数数组里 action_code 对应位置的实参标识符
  const callRe = /INSERT INTO sys_issue_timeline[\s\S]*?`\s*,\s*\[([^\]]*(?:\[[^\]]*\][^\]]*)*)\]/.exec(code);
  if (!callRe) { problems.push('找不到写入语句后面的参数数组'); return problems; }
  const args = splitTop(callRe[1]);
  const placeholderCols = cols.filter((c) => val(c) === '?');
  const argForCode = args[placeholderCols.indexOf('action_code')];
  if (argForCode !== 'actionCode') problems.push(`action_code 的绑定实参应是局部变量 actionCode，实得 ${argForCode}`);
  // actionCode 在所属函数里的赋值
  const fnStart = code.lastIndexOf('function relGroupWriteTimeline', code.indexOf('INSERT INTO sys_issue_timeline'));
  if (fnStart < 0) { problems.push('找不到所属函数 relGroupWriteTimeline'); return problems; }
  const fnText = code.slice(fnStart, code.indexOf('INSERT INTO sys_issue_timeline'));
  const assigns = [...fnText.matchAll(/\bactionCode\s*=\s*([^;\n]+);/g)].map(m => m[1].trim());
  const expected = ['\'rel_group_join\'', '\'rel_group_leave\''];
  if (JSON.stringify(assigns.slice().sort()) !== JSON.stringify(expected.slice().sort())) problems.push(`actionCode 的赋值应恰为 ${expected.join('、')}，实得 ${assigns.join('、') || '无'}`);
  return problems;
}
function splitTop(s) {
  const out = []; let depth = 0; let cur = '';
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '\'' || c === '"' || c === '`') { const q = c; cur += c; i++; while (i < s.length && s[i] !== q) { if (s[i] === '\\') cur += s[i++]; cur += s[i++]; } cur += q; continue; }
    if ('([{'.includes(c)) depth++;
    if (')]}'.includes(c)) depth--;
    if (c === ',' && depth === 0) { out.push(cur.trim()); cur = ''; continue; }
    cur += c;
  }
  if (cur.trim()) out.push(cur.trim());
  return out;
}

/** [5] derive_root_id 的改写语句：返回命中的 UPDATE … SET … derive_root_id 或 INSERT … derive_root_id 赋值位置 */
function findDeriveRootWrites(src, dynamicOut) {
  const code = stripComments(src);
  const hits = [];
  const dynamic = [];   // SET 之后到语句结束之间出现任何 ${…}（SET 列表开头、中间、末尾的动态片段）的语句：静态证明不了不含 derive_root_id，单独登记（见 [5] 的存量基线）
  // 「UPDATE sys_issues」到该语句结束之间出现 derive_root_id 就判红；语句结束 = 所在字符串字面量的收尾引号，或第一个分号（取先到的）。
  //   不再用「SET 之后不含引号」的窄正则（它跨不过 SET 列表里的字符串字面量，如 SET status = '已作废', derive_root_id = NULL）。
  //   动态片段登记为「动态站点」而不判红（存量代码里有，见 [5] 的基线）；${…} 里直接写出 derive_root_id 才判红。
  const re = /UPDATE\s+(?:OR\s+\w+\s+)?["`[]?sys_issues["`\]]?\s+SET\b/gi;
  for (const m of code.matchAll(re)) {
    let q = '`';
    let k = m.index - 1;
    while (k >= 0 && /\s/.test(code[k])) k--;
    if (k >= 0 && (code[k] === '`' || code[k] === '\'' || code[k] === '"')) q = code[k];
    let end = code.indexOf(q, m.index + m[0].length);
    if (end < 0) end = code.length;
    const semi = code.indexOf(';', m.index);
    if (semi >= 0 && semi < end) end = semi;
    const stmt = code.slice(m.index, end);
    const tail = code.slice(m.index + m[0].length, end);
    if (/\bderive_root_id\b/.test(stmt)) hits.push(stmt.replace(/\s+/g, ' ').slice(0, 80));   // 含 ${…} 里直接写出的 derive_root_id 也算
    else if (/\$\{/.test(tail)) dynamic.push({ line: code.slice(0, m.index).split('\n').length, text: stmt.replace(/\s+/g, ' ').slice(0, 60) });
  }
  if (dynamicOut) dynamicOut.push(...dynamic);
  // 只管「改写已有行」的 UPDATE：新建派生单时的 INSERT 带 derive_root_id 是正常取号写入（根在建单时就定），不在此列
  return hits;
}

/** [6] 成功响应键 + group_ 前缀 */
function checkResponseFields(segments) {
  const problems = [];
  const code = stripComments(segments.map(s => s.text).join('\n'));
  const returns = [...code.matchAll(/return \{ id: gid, ([^}]*)\};/g)];
  if (returns.length !== 5) problems.push(`成功响应 return { id: gid, … } 应恰 5 处（五个端点），实得 ${returns.length}`);
  for (const r of returns) {
    const keys = ['id', ...splitTop(r[1]).map(s => s.split(':')[0].trim())].sort();
    if (JSON.stringify(keys) !== JSON.stringify(['dissolved', 'id', 'name'])) problems.push(`成功响应键应恰为 id / name / dissolved，实得 ${keys.join(',')}`);
  }
  const bad = [...code.matchAll(/[{,]\s*(group_\w+)\s*:/g)].map(m => m[1]);
  if (bad.length) problems.push(`出现 group_ 前缀的字段名：${[...new Set(bad)].join('、')}`);
  return problems;
}

/** 取 `function NAME(` 或 `async function NAME(` 的函数体文本（配对花括号）；找不到返回 null */
function functionBody(code, name) {
  const m = new RegExp(`function ${name}\\s*\\(`).exec(code);
  if (!m) return null;
  const parenOpen = code.indexOf('(', m.index);
  const paramsEnd = code.indexOf(')', parenOpen);
  const braceOpen = code.indexOf('{', paramsEnd);
  return balancedFrom(code, braceOpen);
}

/** [7] 读侧：响应字段名（行 rel_group_id / 顶层 rel_groups / 详情 rel_group、rel_group_can）都在，且读侧代码里没有 group_ 前缀的字段；
 *      rel_group_can 的计算调用 C1 的两个判据函数，不另写一份判权 */
function checkReadSide(segments) {
  const problems = [];
  const code = stripComments(segments.map(s => s.text).join('\n'));
  const attach = functionBody(code, 'relGroupAttachToListRows');
  const detail = functionBody(code, 'relGroupBuildDetail');
  const summarize = functionBody(code, 'relGroupSummarize');
  if (attach === null) problems.push('找不到函数 relGroupAttachToListRows');
  if (detail === null) problems.push('找不到函数 relGroupBuildDetail');
  if (summarize === null) problems.push('找不到函数 relGroupSummarize');
  if (problems.length) return problems;
  const read = [attach, detail, summarize].join('\n');
  // 字段名：行字段、顶层键、详情两个键
  if (!/\br\.rel_group_id\s*=/.test(attach)) problems.push('列表行字段应是 r.rel_group_id = …');
  if (!/\brel_groups:\s*relGroupsOut\b/.test(code)) problems.push('列表响应顶层键应是 rel_groups: relGroupsOut');
  if (!/\brel_group:\s*relGroupDetail\.rel_group\b/.test(code) || !/\brel_group_can:\s*relGroupDetail\.rel_group_can\b/.test(code)) problems.push('详情响应应带 rel_group: relGroupDetail.rel_group 与 rel_group_can: relGroupDetail.rel_group_can');
  // group_ 前缀：对象字面量的键（`{ group_x:` / `, group_x:`）、点号赋值（`r.group_x =`）、字符串键（'group_x':）
  const bad = [
    ...[...read.matchAll(/[{,]\s*(group_\w+)\s*:/g)].map(m => m[1]),
    ...[...read.matchAll(/\.\s*(group_\w+)\s*=/g)].map(m => m[1]),
    ...[...read.matchAll(/['"`](group_\w+)['"`]\s*:/g)].map(m => m[1]),
  ];
  if (bad.length) problems.push(`读侧出现 group_ 前缀的字段名：${[...new Set(bad)].join('、')}`);
  // 判权：rel_group_can 由 C1 两个判据函数算出，读侧代码不自己调 isBoundLiaisonEligibleOrAdmin / 读 users 表另写判权
  if (!/\bawait relGroupCanOperateIssue\(/.test(detail)) problems.push('relGroupBuildDetail 没有调用 relGroupCanOperateIssue');
  if (!/\bawait relGroupCanManage\(/.test(detail)) problems.push('relGroupBuildDetail 没有调用 relGroupCanManage');
  if (/\bisBoundLiaisonEligibleOrAdmin\b|\bisBoundLiaisonOrAdmin\b|\bisIntakeLiaisonEligible\b|FROM users\b/.test(read)) problems.push('读侧代码里不得另写判权（出现 isBoundLiaison… / isIntakeLiaisonEligible / FROM users）');
  return problems;
}

// ───────────────────────── 读真实源码 ─────────────────────────

const indexSrc = read(INDEX_JS);
const segments = extractSegments(indexSrc);

// ───────────────────────── [1] 标记成对 ─────────────────────────
{
  assert.ok(segments.length >= 1);
  assert.ok(segments.every(s => s.text.trim().length > 0), '[1] 每段非空');
  // 对照：不成对 / 嵌套 / 零段必须抛错
  assert.throws(() => extractSegments('a\n// REL-GROUP-BEGIN\nb\n'), /没有对应的 END/, '[1] 对照：缺 END 要报错');
  assert.throws(() => extractSegments('a\n// REL-GROUP-END\nb\n'), /前没有 BEGIN/, '[1] 对照：缺 BEGIN 要报错');
  assert.throws(() => extractSegments('// REL-GROUP-BEGIN\n// REL-GROUP-BEGIN\n// REL-GROUP-END\n'), /嵌套/, '[1] 对照：嵌套要报错');
  assert.throws(() => extractSegments('nothing here'), /没有任何/, '[1] 对照：零段要报错');
  ok(`[1] REL-GROUP 标记成对且不嵌套（${segments.length} 段，起止行 ${segments.map(s => `${s.start}-${s.end}`).join(' / ')}）；缺 END / 缺 BEGIN / 嵌套 / 零段四种坏样本都抛错`);
}

// ───────────────────────── [2] 两张表登记 ─────────────────────────
{
  assert.deepStrictEqual(checkTablesRegistered(indexSrc), [], '[2] 真实源码应无问题');
  const noTable = indexSrc.replace(/'sys_issue_rel_groups', 'sys_issue_rel_group_members'\];/, '\'sys_issue_rel_groups\'];');
  assert.notStrictEqual(noTable, indexSrc, '[2] 对照样本 A 构造失败（SYS_REQUIRED_TABLES 里没找到 members 项）');
  assert.ok(checkTablesRegistered(noTable).some(p => p.includes('SYS_REQUIRED_TABLES 缺 sys_issue_rel_group_members')), '[2] 对照 A：必需表清单少一张要判红');
  const noCheck = indexSrc.replace("['sys_issue_rel_groups', SYS_REL_GROUPS_KEY_COLS],", '');
  assert.notStrictEqual(noCheck, indexSrc, '[2] 对照样本 B 构造失败');
  assert.ok(checkTablesRegistered(noCheck).some(p => p.includes('checks 缺 [sys_issue_rel_groups')), '[2] 对照 B：复查数组少一项要判红');
  const noInternal = indexSrc.replace(/SYS_REL_GROUP_MEMBERS_KEY_COLS,(\s*relGroupCanOperateIssue)/, '$1');
  assert.notStrictEqual(noInternal, indexSrc, '[2] 对照样本 C 构造失败（_internals 里没找到导出）');
  assert.ok(checkTablesRegistered(noInternal).some(p => p.includes('_internals 没导出 SYS_REL_GROUP_MEMBERS_KEY_COLS')), '[2] 对照 C：_internals 少导出要判红');
  ok('[2] 两张新表同时在 SYS_REQUIRED_TABLES 与就绪复查 checks 数组里，关键列常量与必需表清单都在 _internals 导出；三个对照（清单少一张 / 复查数组少一项 / 导出少一个）都判红');
}

// ───────────────────────── [3] 不引用 isSysCoordinator ─────────────────────────
{
  assert.deepStrictEqual(checkNoCoordinator(segments), [], '[3] 真实源码关联组段不含 isSysCoordinator');
  const bad = segments.map(s => ({ ...s, text: s.text + '\nif (isSysCoordinator(actor)) {}' }));
  assert.ok(checkNoCoordinator(bad).length === segments.length, '[3] 对照：任一段含 isSysCoordinator 都要判红');
  const badComment = [{ ...segments[0], text: '// 以前用 isSysCoordinator' }];
  assert.strictEqual(checkNoCoordinator(badComment).length, 1, '[3] 对照：注释里提到也判红');
  ok(`[3] 关联组 ${segments.length} 段（含注释）都不含 isSysCoordinator；对照（代码里引用 / 注释里提到）判红`);
}

// ───────────────────────── [4] 时间线写入 ─────────────────────────
{
  assert.deepStrictEqual(checkTimelineWrite(segments), [], '[4] 真实源码时间线写入合规');
  const mut = (fn) => segments.map(s => ({ ...s, text: fn(s.text) }));
  const extraInsert = mut(t => t + '\nawait dbRunAsync(`INSERT INTO sys_issue_timeline (issue_id, event_type) VALUES (?, \'note\')`, [1]);');
  assert.ok(checkTimelineWrite(extraInsert).some(p => p.includes('应恰 1 处')), '[4] 对照 A：多一处写入判红');
  const literalCode = mut(t => t.replace(/VALUES \(\?, 'note', \?, \?, \?, \?, \?\)/, 'VALUES (?, \'note\', ?, \'rel_group_join\', ?, ?, ?)'));
  assert.ok(checkTimelineWrite(literalCode).some(p => p.includes('action_code 应是 ? 占位')), '[4] 对照 B：action_code 写成 SQL 字面量判红（接口脚本守卫识别不到）');
  const fromRequest = mut(t => t.replace('[issueId, summary, actionCode,', '[issueId, summary, reason,'));
  assert.ok(checkTimelineWrite(fromRequest).some(p => p.includes('绑定实参应是局部变量 actionCode')), '[4] 对照 C：action_code 绑到别的变量判红');
  const extraAssign = mut(t => t.replace("actionCode = 'rel_group_join';", "actionCode = 'rel_group_join';\n      if (reason === 'x') actionCode = 'rel_group_edit';"));
  assert.ok(checkTimelineWrite(extraAssign).some(p => p.includes('actionCode 的赋值应恰为')), '[4] 对照 D：多一个赋值值判红');
  const wrongEvent = mut(t => t.replace("VALUES (?, 'note',", "VALUES (?, 'status_change',"));
  assert.ok(checkTimelineWrite(wrongEvent).some(p => p.includes("event_type 应为字面量 'note'")), '[4] 对照 E：event_type 改了判红');
  ok("[4] 关联组段恰 1 处 INSERT INTO sys_issue_timeline：event_type 字面量 'note'、action_code 是 ? 绑局部变量 actionCode、actionCode 只赋 'rel_group_join' 与 'rel_group_leave'；五个对照（多一处写入 / action_code 改 SQL 字面量 / 绑别的变量 / 多一个赋值 / event_type 改了）都判红");
}

// ───────────────────────── [5] derive_root_id 写入只在 utils ─────────────────────────
// 存量基线：routes/ 下「UPDATE sys_issues … SET」之后到语句结束之间出现任何 ${…} 的站点数（含 SET 列表开头、中间与末尾的动态片段，
//   也含 WHERE 里的 ${…}，以及 SET 列表里夹带的 ${…}）。2026-12-14 按这个口径实测 23 处（旧口径「紧跟 SET 的 ${」是 11 处；C2 改判据后重钉，含 SET 列表中间与末尾的动态片段）。
//   列表来源是 SYS_CLEAR_*_SQL 一类常量与局部 setFrags / setClause / effortSetFrag / col 等，本批没有逐个解析来源，只钉数量，新增即红（不钉具体是哪几处）。
const ROUTES_DYNAMIC_SET_BASELINE = 23;
{
  const routesDir = path.join(ROOT, 'routes');
  const utilsDir = path.join(ROOT, 'utils');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(path.join(d, e.name)) : (e.name.endsWith('.js') ? [path.join(d, e.name)] : []));
  const routeHits = [];
  for (const f of walk(routesDir)) { const h = findDeriveRootWrites(read(f)); if (h.length) routeHits.push(`${path.relative(ROOT, f)}: ${h.join(' | ')}`); }
  assert.deepStrictEqual(routeHits, [], `[5] routes/ 下不得有改写 derive_root_id 的语句，实得 ${routeHits.join('；')}`);
  const utilHits = [];
  for (const f of walk(utilsDir)) { const h = findDeriveRootWrites(read(f)); if (h.length) utilHits.push(path.relative(ROOT, f).replace(/\\/g, '/')); }
  assert.deepStrictEqual(utilHits, ['utils/sys-derive-numbering.js'], `[5] utils/ 下 derive_root_id 写入只应在 sys-derive-numbering.js 一个文件，实得 ${utilHits.join('、')}`);
  assert.ok(findDeriveRootWrites('await run(`UPDATE sys_issues SET status = ?, derive_root_id = ? WHERE id = ?`, [])').length > 0, '[5] 对照 A：UPDATE … SET … derive_root_id = 判红');
  assert.ok(findDeriveRootWrites('await run(`UPDATE sys_issues SET derive_root_id = NULL WHERE id = ?`, [])').length > 0, '[5] 对照 B：SET derive_root_id = NULL 判红');
  assert.ok(findDeriveRootWrites('await run(`UPDATE sys_issues SET status = \'已作废\', derive_root_id = NULL WHERE id = ?`, [])').length > 0, '[5] 对照 F：SET 列表里先有字符串字面量再改 derive_root_id 判红（旧正则的盲区）');
  {
    // SET ${cols} 动态拼列：静态证明不了不含 derive_root_id，登记为「动态站点」并钉存量基线（增加即红，须人工核列表来源）
    const dyn = [];
    findDeriveRootWrites('await run(`UPDATE sys_issues SET ${cols} WHERE id = ?`, [])', dyn);
    assert.strictEqual(dyn.length, 1, '[5] 对照 G：SET ${cols} 动态拼列登记为动态站点');
    const dyn2 = [];
    findDeriveRootWrites('await run(`UPDATE sys_issues SET status = ? WHERE id = ?`, [])', dyn2);
    assert.strictEqual(dyn2.length, 0, '[5] 对照 G2：静态列表不算动态站点');
    const dyn3 = [];
    findDeriveRootWrites('await run(`UPDATE sys_issues SET status = ?, ${cols} WHERE id = ?`, [])', dyn3);
    assert.strictEqual(dyn3.length, 1, '[5] 对照 G4：SET 列表末尾的动态片段登记为动态站点（旧判据只认紧跟 SET 的 ${）');
    const dyn4 = [];
    findDeriveRootWrites('await run(`UPDATE sys_issues SET status = ?, ${a}, title = ? WHERE id = ?`, [])', dyn4);
    assert.strictEqual(dyn4.length, 1, '[5] 对照 G5：SET 列表中间的动态片段登记为动态站点');
    const dyn5 = [];
    findDeriveRootWrites('await run(`UPDATE sys_issues SET status = ? WHERE id = ?`, [])\nawait run(`SELECT ${cols} FROM sys_issues`)', dyn5);
    assert.strictEqual(dyn5.length, 0, '[5] 对照 G6：语句结束之后别的语句里的 ${ 不算');
    assert.ok(findDeriveRootWrites('await run(`UPDATE sys_issues SET ${"derive_root_id = ?"} WHERE id = ?`, [])').length > 0, '[5] 对照 G3：${…} 里直接写出 derive_root_id 判红');
  }
  {
    const dynRoutes = [];
    for (const f of walk(routesDir)) findDeriveRootWrites(read(f), dynRoutes);
    assert.strictEqual(dynRoutes.length, ROUTES_DYNAMIC_SET_BASELINE, `[5] routes/ 下 UPDATE sys_issues … SET 之后含 \${…} 的动态站点数应为存量基线 ${ROUTES_DYNAMIC_SET_BASELINE}，实得 ${dynRoutes.length}（新增站点须人工核列表来源不含 derive_root_id 后再调基线）：${dynRoutes.map(d => `L${d.line} ${d.text}`).join(' | ')}`);
    console.log(`    [5] 动态站点（routes/ 合计 ${dynRoutes.length} 处，行号按 stripComments 后与源文件一致）：${dynRoutes.map(d => 'L' + d.line).join(' ')}`);
  }
  assert.ok(findDeriveRootWrites('await run("UPDATE sys_issues SET title = \'x\', derive_root_id = ? WHERE id = ?", [])').length > 0, '[5] 对照 H：双引号字符串里的写法判红');
  assert.strictEqual(findDeriveRootWrites('await run(`UPDATE sys_issues SET status = \'已作废\' WHERE id = ?`, [])\nawait run(`SELECT derive_root_id FROM sys_issues`)').length, 0, '[5] 对照 I：语句结束后的别的语句里出现 derive_root_id 不算（不误报）');
  assert.strictEqual(findDeriveRootWrites('await run(`INSERT INTO sys_issues (type, derive_root_id, derive_seq) VALUES (?, ?, ?)`, [])').length, 0, '[5] 对照 E：新建派生单的 INSERT 不算改写');
  assert.strictEqual(findDeriveRootWrites('// UPDATE sys_issues SET derive_root_id = ?\nconst x = 1;').length, 0, '[5] 对照 C：注释里的不算');
  assert.strictEqual(findDeriveRootWrites('SELECT id FROM sys_issues WHERE derive_root_id IS NULL OR derive_root_id = ?').length, 0, '[5] 对照 D：只读判空 / 比较不算');
  ok(`[5] routes/ 下没有任何「UPDATE sys_issues … derive_root_id」语句（到语句结束为止，跨得过 SET 列表里的字符串字面量）；utils/ 下只有 sys-derive-numbering.js 一个文件写它；SET 之后到语句结束之间含 \${…} 的动态站点（含 SET 列表开头、中间、末尾）钉存量基线 ${ROUTES_DYNAMIC_SET_BASELINE}；对照（UPDATE SET 赋值 / SET 为 NULL / 先有字符串字面量再改 / 双引号写法 / \${…} 里写出 derive_root_id）判红、动态站点登记（含末尾与中间的片段）、注释 / 只读判空与比较 / 新建派生单的 INSERT 不误报`);
}

// ───────────────────────── [6] 响应字段 ─────────────────────────
{
  assert.deepStrictEqual(checkResponseFields(segments), [], '[6] 真实源码响应字段合规');
  const mut = (fn) => segments.map(s => ({ ...s, text: fn(s.text) }));
  const addKey = mut(t => t.replace("return { id: gid, name, dissolved: false };", "return { id: gid, name, dissolved: false, group_members: [] };"));
  assert.ok(checkResponseFields(addKey).some(p => p.includes('成功响应键应恰为')), '[6] 对照 A：成功响应多一个键判红');
  const prefix = mut(t => t + '\nconst x = { group_count: 1 };');
  assert.ok(checkResponseFields(prefix).some(p => p.includes('group_count')), '[6] 对照 B：group_ 前缀字段名判红');
  const lost = mut(t => t.replace("return { id: gid, name: group.name, dissolved: true };", ''));
  assert.ok(checkResponseFields(lost).some(p => p.includes('应恰 5 处')), '[6] 对照 C：少一个端点的成功响应判红');
  ok('[6] 五个端点的成功响应键恰为 id / name / dissolved，关联组段里没有 group_ 前缀的字段名；对照（多一个键 / group_ 前缀 / 少一个端点）判红');
}

// ───────────────────────── [7] 读侧字段名与判权来源 ─────────────────────────
{
  assert.deepStrictEqual(checkReadSide(segments), [], '[7] 真实源码读侧合规');
  const mut = (fn) => segments.map(s => ({ ...s, text: fn(s.text) }));
  const swap = (from, to) => {
    const m = mut(t => t.split(from).join(to));
    assert.notStrictEqual(m.map(s => s.text).join('\n'), segments.map(s => s.text).join('\n'), `[7] 对照样本构造失败（没找到 ${from}）`);
    return m;
  };
  assert.ok(checkReadSide(swap('r.rel_group_id =', 'r.group_id =')).some(p => p.includes('r.rel_group_id') || p.includes('group_id')), '[7] 对照 A：行字段改成 group_id 判红');
  assert.ok(checkReadSide(swap('rel_groups: relGroupsOut', 'group_list: relGroupsOut')).some(p => p.includes('rel_groups') || p.includes('group_list')), '[7] 对照 B：顶层键改成 group_list 判红');
  assert.ok(checkReadSide(swap('rel_group_can: relGroupDetail.rel_group_can', 'group_can: relGroupDetail.rel_group_can')).length > 0, '[7] 对照 C：详情键改成 group_can 判红');
  assert.ok(checkReadSide(swap('await relGroupCanOperateIssue(', 'await somethingElse(')).some(p => p.includes('relGroupCanOperateIssue')), '[7] 对照 D：不调 relGroupCanOperateIssue 判红');
  assert.ok(checkReadSide(swap('await relGroupCanManage(', 'await somethingElse(')).some(p => p.includes('relGroupCanManage')), '[7] 对照 E：不调 relGroupCanManage 判红');
  assert.ok(checkReadSide(mut(t => t.replace('const canManage = await relGroupCanManage(actor, entry.id);', 'const canManage = await relGroupCanManage(actor, entry.id);\n    const sneaky = await isBoundLiaisonEligibleOrAdmin(actor, rootRow);'))).some(p => p.includes('不得另写判权')), '[7] 对照 F：读侧里另调 isBoundLiaisonEligibleOrAdmin 判红');
  assert.ok(checkReadSide(mut(t => t.replace('return { rel_group: null,', 'return { group_total: 0, rel_group: null,'))).some(p => p.includes('group_total')), '[7] 对照 G：读侧新增 group_total 字段判红');
  ok('[7] 读侧字段名：行字段 r.rel_group_id、顶层键 rel_groups、详情键 rel_group / rel_group_can 都在，读侧代码里没有 group_ 前缀的字段名；rel_group_can 的计算调用 relGroupCanOperateIssue 与 relGroupCanManage、读侧不另写判权；七个对照（行字段 / 顶层键 / 详情键改名、少调一个判据函数各一、另调 isBoundLiaisonEligibleOrAdmin、新增 group_ 字段）都判红');
}

console.log(`\n[全部通过] ${passed}/${passed} 项 ✓ #142 关联组 静态守卫通过（标记成对 / 两张表登记 / 不引用 isSysCoordinator / 时间线写入形态 / derive_root_id 写入范围 / 响应字段 / 读侧字段名与判权来源）`);

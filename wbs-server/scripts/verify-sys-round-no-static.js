/**
 * #252 线上异常状态 R1b：开发轮次号公式静态守卫（方案 20261212 v1.6 §7.3 末条「静态守卫」，R0 矩阵 1.6 行；
 * R1b 修复批按预筛 MED-1/MED-2/LOW-1 与 codex 636 M-2/M-3 加固；修复二批按预筛 ae5dd55c MED-1 / LOW-1 与 codex 638 M-2/M-3/M-4、L-1/L-2/L-3 再加固）
 *
 * 扫描面：routes/sys-iteration/*.js 全部文件（逐文件扫，命中报「文件:行」）。
 *
 * 口径：return_count / reopen_count / fault_fix_count 三个计数列除 computeDevRoundNo 函数体外，
 *   不得出现在 `+` 运算两侧（含 `+=`、`++`）。轮次号只能经 computeDevRoundNo(row) 取得
 *   （打回 / 重开用自增前快照时写 computeDevRoundNo(row) + 1，全扫描面只许这一处）。
 *
 * 判定方式（不按整段字符串匹配，换变量名、拆行、加 Number() / || 0 包装、局部变量中转都照样命中）：
 *   ① 代码层：用 acorn 解析（先 CRLF→LF），遍历 AST，对 `a + b` / `a += b` / `x++`，只要某一侧子树里
 *      出现计数列引用即命中。计数列引用 = 成员访问 row.return_count / row['return_count'] / row[`return_count`]、
 *      同名标识符、污点标识符、含计数列名字符串的数组字面量（动态取键）、以及值为计数列名的常量键变量作计算属性键
 *      （`const k = 'fault_fix_count'; row[k]`，含简单别名 `const k2 = k`；字符串本身不算数值污点）。注释天然不进 AST。
 *   ② 污点传播（预筛 MED-1）：VariableDeclarator 初值含计数列引用 → 左侧绑定名入污点集，迭代到不动点
 *      （局部变量再相加、解构改名、`['return_count','reopen_count'].reduce(...)` 都靠它或下一条命中）。
 *      **按函数作用域隔离**（codex 638 L-2）：声明归属最近的外层函数 / 程序作用域，内层同名声明遮蔽外层；
 *      两个独立函数复用变量名互不影响，同作用域多级中转与闭包引用外层污点仍命中。块级作用域不区分（同函数内按函数级处理）。
 *      初值里计数列只出现在比较运算 / 逻辑非 / 三元判定位时不传播。解构里以计数列为键的 Property 取出的绑定名也入污点集。
 *      另：对「含计数列的数组 / 污点值」调用 .reduce / .map / .forEach 等，回调参数里有 `+`，或 for-of 遍历这类数组
 *      且循环体里有 `+`，同样命中（动态取键）。
 *   ③ 声明绑定（预筛 MED-2 + codex 638 L-3）：legacyRoundNo / assignRoundNo / reassignRoundNo / currentRoundNo / supersedeRoundNo /
 *      faultFixRoundNo（#252 R2c 新增：线上异常开始修复专用事务，实参是主 UPDATE 之后的重读行 reread，fault_fix_count 已 +1，不再另加 1）
 *      六个声明初值恰为 computeDevRoundNo(<登记的实参名>)，newRoundNo 恰为 computeDevRoundNo(<登记的实参名>) + 1
 *      （实参名按现场登记，见 BOUND；换成别的标识符判红）；`computeDevRoundNo(...) + <任何>` 全扫描面只许 newRoundNo 这一处；
 *      调用点总数全等 7（R2 新增调用点须同提交改本数）。
 *   ③b 轮次污点（预筛 LOW-1）：七个绑定名 + 初值含 computeDevRoundNo( 调用的变量（迭代传播，同样按函数作用域）记为「轮次值」；
 *      对轮次值做二元 `+` / `+=` / `++` 一律判红（登记的 newRoundNo 声明那一处是 computeDevRoundNo(x) + 1，不是对轮次值运算）；
 *      比较（`reassignRoundNo > 0`）不算。
 *   ④ SQL 层（预筛 LOW-1 + codex 636 M-2/M-3 + 修复二批）：字符串 / 模板字面量按 SQL 扫描。
 *      · 一遍从左到右的词法扫描（单引号串、双引号 / 反引号 / 方括号标识符、`--` 行注释、`/* *\/` 块注释按出现先后识别，互不吞并）；
 *        引用标识符归一为其内容的标识符令牌（`s."return_count"` 归一为限定名 s + return_count）；单引号串归一为占位 `?`。
 *      · 模板串按 cooked（数据库实际收到的字符串）扫；只有 String.raw 标签模板按 raw 扫。
 *      · 「含中文视为说明文字跳过」收窄：只在**未加引号的标识符位置含中日韩字符**且**剥完后不以 SELECT / INSERT / UPDATE /
 *        DELETE / WITH / CREATE / ALTER / REPLACE 开头**时才跳过（sideEffects 标签、alterAddMissingCols 说明串仍跳过）；
 *        被跳过的串数在真实扫描里计数并设上界，防大面积静默跳过。以 SQL 关键字开头的串即使含中文也照扫。
 *      · 计数列紧邻（跳过括号、逗号、0、COALESCE / IFNULL / CAST）出现 `+` 即命中；CAST(… AS …) 按配对括号整体识别，
 *        先去掉其内的 `AS 类型` 再查外层运算符（codex 638 M-4）。
 *      · 自增豁免（codex 638 M-3）：只在 UPDATE 的 SET 赋值项里放行 `x = x + 1`（项按顶层逗号切分，恰为 同列 = 同列 + 1，
 *        且限定名两侧一致）；独立片段（setFrags 类，不以 SQL 关键字开头）只允许整段恰为该赋值形态；JOIN ON / WHERE 比较、
 *        `a.return_count = b.return_count + 1`、`x = x + 2`、`x = x + 1 + y` 都判红。
 *   ⑤ 投影：只看顶层 SELECT 列清单（SELECT 与同层 FROM 之间，括号内子查询跳过）；输出名同时有 return_count 与
 *      reopen_count 的，必须也有 fault_fix_count。计数列被 AS 改名视为没投影原名；WHERE 里出现不算。
 *      另（预筛 LOW-1）：输出别名等于三计数列之一时，AS 前表达式必须含同名列标识符
 *      （`COALESCE(fault_fix_count,0) AS fault_fix_count` 通过；`0 AS fault_fix_count`、`return_count AS fault_fix_count` 判缺）。
 *   ⑥ 结构：computeDevRoundNo 只声明一次、函数体含三个列名。
 *
 * 自带对照（脚本内构造内存样例，不改磁盘文件）：手写公式、拆开写法、局部变量中转、解构改名、动态取键、大小写、
 *   +2、+1 后续运算、WHERE 里出现 fault_fix_count、AS 改名、真实多行读单模板串去掉 fault_fix_count 均须判红；
 *   自增片段、正常 SELECT、注释、DDL、说明文字、共用函数体不得判红。
 *
 * 残余（不在本守卫覆盖内，靠 computeDevRoundNo 共用函数 + 缺键运行时报错 + 行为测试兜底；本批之后若再收到只涉及语法覆盖面的
 *   MEDIUM，不再扩口径，只登记残余）：
 *   · 纯赋值 `n = row.x`（非声明）后再相加；计数列作实参传入函数后在函数内相加；
 *   · 块级作用域内的同名遮蔽（按函数级处理）；`x * 2 + 1` 之类计数列与 `+` 之间隔着其他运算符的 SQL 写法；
 *   · 前端 Sys_Iteration.html 里的轮次公式（R3 范围）；
 *   · 不以 SQL 关键字开头、且含未加引号中文（别名 / 标识符）的片段，整串按「说明文字」跳过，不扫（以 SELECT 等关键字开头的含中文串照扫）；
 *   · 两个标识符组成的隐式别名（如 `assigned_to fault_fix_count`，省略 AS）只登记输出名，不查来源列——输出名等于计数列时
 *     不检查 AS 前表达式是否含同名列（带 AS 的写法才查）。
 *   以上两条是 修复三批（预筛 L1 / codex 639 L-4）登记的残余，本批只补说明、不改逻辑（收敛线：本守卫不再扩口径）。
 *
 * 运行面：纯 node 读源码，不起进程、不开库、不用 test-env、不碰端口。
 * 用法：node scripts/verify-sys-round-no-static.js
 * 输出末行：verify-sys-round-no-static PASS=<n> FAIL=<n>；红灯时逐条列出命中位置（文件:行、片段）。
 */
'use strict';
const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const TARGET_DIR = path.join(__dirname, '..', 'routes', 'sys-iteration');
const COUNTER_COLS = new Set(['return_count', 'reopen_count', 'fault_fix_count']);
const SHARED_FN = 'computeDevRoundNo';
// 声明绑定：名字 -> 初值形态（plain = computeDevRoundNo(x)；plus1 = computeDevRoundNo(x) + 1）与登记的实参名。
//   前六处现场的行变量名都叫 row（第七处 faultFixRoundNo 的行变量叫 reread，见下表注释）（2026-12-12 现场核对，所在位置不写行号免过期：迁移回填段 runSysMigration 的 legacyAssignedRows 循环、
//   R-6 引擎段 newRoundNo、/assign 端点、/reassign 端点、add-members 端点、supersede 端点）；以后某处换了变量名，须同提交改这里。
const BOUND = {
  legacyRoundNo: { kind: 'plain', arg: 'row' },
  assignRoundNo: { kind: 'plain', arg: 'row' },
  reassignRoundNo: { kind: 'plain', arg: 'row' },
  currentRoundNo: { kind: 'plain', arg: 'row' },
  supersedeRoundNo: { kind: 'plain', arg: 'row' },
  newRoundNo: { kind: 'plus1', arg: 'row' },
  // 2026-12-13 #252 R2c：线上异常「开始修复」专用事务。它在主 UPDATE（fault_fix_count + 1）之后重读主表行，行变量叫 reread（不是 row）；
  //   新一轮 round_no = computeDevRoundNo(reread)，**不再另加 1**（§7.3：计数列已在 UPDATE 里 +1；这里若写成 plus1 会让两轮并列出现同一个号）。
  faultFixRoundNo: { kind: 'plain', arg: 'reread' },
};
const EXPECTED_CALLS = Object.keys(BOUND).length;   // 7：R2 新增调用点须同提交改 BOUND 与本数
// 被「中文说明文字」规则跳过的串数上界：2026-12-12 现值登记 2432（routes/sys-iteration/*.js 九个文件里含中文、
//   且不以 SQL 关键字开头的字符串——错误提示、日志、标签、说明，大多是 JS 报错文案），防大面积静默跳过；
//   新增说明性中文串导致超界时，先确认新增的确是说明文字，再同提交上调并注明日期与原因。
//   2026-12-12 修复二批：2424 → 2432，增量来自本批新增的中文报错 / 问题描述文案（online-fault-rules.js 的入参形状与轮次硬门、
//   index.js 表态唯一索引「恰 1 条」），均为错误提示、不含 SQL。
//   2026-12-12 主会话裁定：上界留约 25% 余量 2432 → 3000。以 SQL 关键字开头的串已结构上不会被跳过（startsSql），
//   本上界只防「跳过规则整体失灵」这种量级异常；R2 会新增大量中文报错文案，逐条上调是无判别力的摩擦。
const SKIPPED_STRINGS_UPPER = 3000;
const CJK_RE = /[　-ヿ㐀-鿿가-힯＀-￯]/;
const COMPARE_OPS = new Set(['==', '===', '!=', '!==', '<', '<=', '>', '>=', 'in', 'instanceof']);
const SQL_START_KW = new Set(['select', 'insert', 'update', 'delete', 'with', 'create', 'alter', 'replace']);

let passed = 0;
let failed = 0;
const ok = (msg) => { passed++; console.log(`  PASS ${msg}`); };
const bad = (msg) => { failed++; console.log(`  FAIL ${msg}`); };
const check = (cond, msg) => (cond ? ok(msg) : bad(msg));

const toLF = (s) => String(s).replace(/\r\n/g, '\n');

// ───────────────────────── AST 工具 ─────────────────────────

function childNodes(node) {
  const out = [];
  for (const k of Object.keys(node)) {
    if (k === 'type' || k === 'start' || k === 'end' || k === 'loc' || k.charAt(0) === '_') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const x of v) if (x && typeof x.type === 'string') out.push(x); }
    else if (v && typeof v.type === 'string') out.push(v);
  }
  return out;
}

// 作用域：只分函数 / 程序级（块级不区分）。taint = 计数列污点；round = 轮次值；keys = 值为计数列名的常量键变量
class Scope {
  constructor(parent) { this.parent = parent; this.declared = new Set(); this.taint = new Set(); this.round = new Set(); this.keys = new Set(); }
}
const isFn = (n) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';

function lookupScope(sc, name) {
  for (let s = sc; s; s = s.parent) if (s.declared.has(name)) return s;
  return null;
}

function patternNames(p, out) {
  if (!p) return out;
  if (p.type === 'Identifier') out.add(p.name);
  else if (p.type === 'ObjectPattern') for (const pr of p.properties) patternNames(pr.type === 'RestElement' ? pr.argument : pr.value, out);
  else if (p.type === 'ArrayPattern') for (const e of p.elements) patternNames(e, out);
  else if (p.type === 'AssignmentPattern') patternNames(p.left, out);
  else if (p.type === 'RestElement') patternNames(p.argument, out);
  return out;
}

/** 给每个节点标注所属作用域（_sc），收集全部 VariableDeclarator（带所属作用域） */
function annotateScopes(ast) {
  const root = new Scope(null);
  const decls = [];
  const walk = (node, sc) => {
    node._sc = sc;
    if (isFn(node)) {
      if (node.type === 'FunctionDeclaration' && node.id) sc.declared.add(node.id.name);
      const inner = new Scope(sc);
      for (const p of node.params) patternNames(p, inner.declared);
      for (const p of node.params) walk(p, inner);
      walk(node.body, inner);
      return;
    }
    if (node.type === 'VariableDeclarator') { patternNames(node.id, sc.declared); decls.push({ d: node, sc }); }
    for (const c of childNodes(node)) walk(c, sc);
  };
  walk(ast, root);
  return { root, decls };
}

function isCounterStrLit(n) {
  if (!n) return false;
  if (n.type === 'Literal') return typeof n.value === 'string' && COUNTER_COLS.has(n.value);
  if (n.type === 'TemplateLiteral') return n.expressions.length === 0 && n.quasis.length === 1 && COUNTER_COLS.has(n.quasis[0].value.cooked);
  return false;
}
function isKeyVar(idNode) {
  const sc = lookupScope(idNode._sc, idNode.name);
  return !!(sc && sc.keys.has(idNode.name));
}

/**
 * 子树里是否引用了计数列。
 * valueOnly=true（污点传播用）：比较运算、逻辑非、三元判定位里的引用不算（那只产生布尔 / 选择，不传值）。
 */
function containsCounterRef(node, valueOnly) {
  if (!node) return false;
  if (node.type === 'MemberExpression') {
    if (!node.computed && node.property.type === 'Identifier' && COUNTER_COLS.has(node.property.name)) return true;
    if (node.computed && (isCounterStrLit(node.property) || (node.property.type === 'Identifier' && isKeyVar(node.property)))) return true;
  }
  if (node.type === 'Identifier') {
    if (COUNTER_COLS.has(node.name)) return true;
    const sc = lookupScope(node._sc, node.name);
    return !!(sc && sc.taint.has(node.name));
  }
  if (node.type === 'ArrayExpression' && node.elements.some(isCounterStrLit)) return true;   // 动态取键
  if (valueOnly) {
    if (node.type === 'BinaryExpression' && COMPARE_OPS.has(node.operator)) return false;
    if (node.type === 'UnaryExpression' && node.operator === '!') return false;
  }
  for (const c of childNodes(node)) {
    if (node.type === 'Property' && !node.computed && c === node.key) continue;
    if (node.type === 'MemberExpression' && !node.computed && c === node.property) continue;
    if (valueOnly && node.type === 'ConditionalExpression' && c === node.test) continue;
    if (containsCounterRef(c, valueOnly)) return true;
  }
  return false;
}

const isSharedCall = (n) => n && n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === SHARED_FN;
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/** 轮次值：七个绑定名（按名字，含未声明的自由变量）+ 按作用域传播的变量；includeCall 时 computeDevRoundNo(...) 调用本身也算 */
function containsRoundRef(node, valueOnly, includeCall) {
  if (!node) return false;
  if (node.type === 'Identifier') {
    if (has(BOUND, node.name)) return true;
    const sc = lookupScope(node._sc, node.name);
    return !!(sc && sc.round.has(node.name));
  }
  if (includeCall && isSharedCall(node)) return true;
  if (valueOnly) {
    if (node.type === 'BinaryExpression' && COMPARE_OPS.has(node.operator)) return false;
    if (node.type === 'UnaryExpression' && node.operator === '!') return false;
  }
  for (const c of childNodes(node)) {
    if (node.type === 'Property' && !node.computed && c === node.key) continue;
    if (node.type === 'MemberExpression' && !node.computed && c === node.property) continue;
    if (valueOnly && node.type === 'ConditionalExpression' && c === node.test) continue;
    if (containsRoundRef(c, valueOnly, includeCall)) return true;
  }
  return false;
}

function hasPlusOp(node) {
  if (!node) return false;
  if (node.type === 'BinaryExpression' && node.operator === '+') return true;
  if (node.type === 'AssignmentExpression' && node.operator === '+=') return true;
  if (node.type === 'UpdateExpression') return true;
  return childNodes(node).some(hasPlusOp);
}

/** 解构里以计数列为键的 Property 取出的绑定名 */
function counterKeyedBindings(p, out) {
  if (!p) return out;
  if (p.type === 'ObjectPattern') {
    for (const pr of p.properties) {
      if (pr.type !== 'Property') continue;
      const keyName = !pr.computed && pr.key.type === 'Identifier' ? pr.key.name : (pr.key.type === 'Literal' ? pr.key.value : null);
      if (COUNTER_COLS.has(keyName)) patternNames(pr.value, out);
      else counterKeyedBindings(pr.value, out);
    }
  }
  return out;
}

/** 污点 / 常量键 / 轮次值的不动点传播（按声明所属作用域落集） */
function computeTaints(decls) {
  let changed = true;
  const addAll = (set, names) => { for (const n of names) if (!set.has(n)) { set.add(n); changed = true; } };
  while (changed) {
    changed = false;
    for (const { d, sc } of decls) {
      const names = new Set();
      counterKeyedBindings(d.id, names);
      if (d.init && containsCounterRef(d.init, true)) patternNames(d.id, names);
      addAll(sc.taint, names);
      if (d.id.type === 'Identifier' && d.init && (isCounterStrLit(d.init) || (d.init.type === 'Identifier' && isKeyVar(d.init)))) addAll(sc.keys, [d.id.name]);
      if (d.init && containsRoundRef(d.init, true, true)) addAll(sc.round, patternNames(d.id, new Set()));
    }
  }
}

const matchPlain = (n, arg) => isSharedCall(n) && n.arguments.length === 1 && n.arguments[0].type === 'Identifier' && n.arguments[0].name === arg;
const matchPlus1 = (n, arg) => n && n.type === 'BinaryExpression' && n.operator === '+' && matchPlain(n.left, arg)
  && n.right.type === 'Literal' && n.right.value === 1;

// ───────────────────────── SQL 词法扫描 ─────────────────────────

const IDENT_START = /[A-Za-z_\u0080-￿]/;
const IDENT_PART = /[A-Za-z0-9_\u0080-￿]/;
const NUM_RE = /\d+(?:\.\d+)?/y;

function readQuoted(text, i, q) {
  let j = i + 1;
  let out = '';
  while (j < text.length) {
    if (text[j] === q) {
      if (text[j + 1] === q) { out += q; j += 2; continue; }
      return { end: j + 1, content: out };
    }
    out += text[j++];
  }
  return { end: text.length, content: out };
}

const isP = (tok, c) => !!tok && tok.k === 'p' && tok.t === c;
const kw = (tok, name) => !!tok && tok.k === 'id' && !tok.quoted && tok.q === null && tok.t === name;
const isCounterId = (tok) => !!tok && tok.k === 'id' && COUNTER_COLS.has(tok.t);
/** 令牌的「关键字比较值」：加引号标识符 / 单引号串不会撞上任何关键字或跳过集 */
const sv = (tok) => (tok.k === 'id' ? (tok.quoted ? '\u0000id' : tok.t) : (tok.k === 'str' ? '\u0000str' : tok.t));

/**
 * 单遍词法扫描：单引号串 → 占位令牌 str；双引号 / 反引号 / 方括号 → 加引号标识符（内容小写）；`--` 行注释到换行；
 * 块注释到 `*\/`；其余 ASCII / 非 ASCII 标识符、数字、单字符标点。返回 { toks, cjk }，cjk 只看**未加引号**的标识符。
 */
function lexSql(text) {
  const toks = [];
  let cjk = false;
  const n = text.length;
  let i = 0;
  while (i < n) {
    const c = text[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '-' && text[i + 1] === '-') { const e = text.indexOf('\n', i); i = e < 0 ? n : e + 1; continue; }
    if (c === '/' && text[i + 1] === '*') { const e = text.indexOf('*/', i + 2); i = e < 0 ? n : e + 2; continue; }
    if (c === "'") { const r = readQuoted(text, i, "'"); i = r.end; toks.push({ k: 'str', t: '?', q: null }); continue; }
    if (c === '"' || c === '`') { const r = readQuoted(text, i, c); i = r.end; toks.push({ k: 'id', t: r.content.toLowerCase(), quoted: true, q: null }); continue; }
    if (c === '[') { const e = text.indexOf(']', i + 1); toks.push({ k: 'id', t: text.slice(i + 1, e < 0 ? n : e).toLowerCase(), quoted: true, q: null }); i = e < 0 ? n : e + 1; continue; }
    if (IDENT_START.test(c)) {
      let j = i + 1;
      while (j < n && IDENT_PART.test(text[j])) j++;
      const w = text.slice(i, j);
      if (CJK_RE.test(w)) cjk = true;
      toks.push({ k: 'id', t: w.toLowerCase(), quoted: false, q: null });
      i = j;
      continue;
    }
    if (c >= '0' && c <= '9') { NUM_RE.lastIndex = i; const m = NUM_RE.exec(text); toks.push({ k: 'num', t: m[0], q: null }); i += m[0].length; continue; }
    toks.push({ k: 'p', t: c, q: null });
    i++;
  }
  return { toks: mergeQualified(toks), cjk };
}

/** `a . b` / `a . "b"` 合并成一个限定名令牌（t = 末段，q = 前缀） */
function mergeQualified(toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    let j = i;
    let q = null;
    while (toks[j].k === 'id' && isP(toks[j + 1], '.') && toks[j + 2] && toks[j + 2].k === 'id') { q = q === null ? toks[j].t : `${q}.${toks[j].t}`; j += 2; }
    if (j > i) { out.push({ k: 'id', t: toks[j].t, quoted: toks[j].quoted, q }); i = j; } else out.push(toks[i]);
  }
  return out;
}

function firstIdx(toks) {
  let i = 0;
  while (i < toks.length && isP(toks[i], '(')) i++;
  return i;
}
function startsSql(toks) {
  const f = toks[firstIdx(toks)];
  return !!f && f.k === 'id' && !f.quoted && f.q === null && SQL_START_KW.has(f.t);
}

/** 词法 + 说明文字判定：skipped = 未加引号处含中日韩字符 且 不以 SQL 关键字开头 */
function analyzeSql(text) {
  const { toks, cjk } = lexSql(text);
  return { toks, skipped: cjk && !startsSql(toks), head: toks.slice(0, 6).map((x) => x.t).join(' ') };
}

/** CAST(… AS 类型) 按配对括号整体识别，去掉其内的 `AS 类型`（递归处理嵌套） */
function flattenCast(toks) {
  const out = [];
  for (let i = 0; i < toks.length; i++) {
    if (kw(toks[i], 'cast') && isP(toks[i + 1], '(')) {
      let depth = 0;
      let j = i + 1;
      for (; j < toks.length; j++) {
        if (isP(toks[j], '(')) depth++;
        else if (isP(toks[j], ')')) { depth--; if (depth === 0) break; }
      }
      if (j < toks.length) {
        const inner = toks.slice(i + 2, j);
        let d = 0;
        let asIdx = -1;
        inner.forEach((t, idx) => { if (isP(t, '(')) d++; else if (isP(t, ')')) d--; else if (d === 0 && kw(t, 'as')) asIdx = idx; });
        out.push(toks[i], toks[i + 1], ...flattenCast(asIdx >= 0 ? inner.slice(0, asIdx) : inner), toks[j]);
        i = j;
        continue;
      }
    }
    out.push(toks[i]);
  }
  return out;
}

const SKIP_LEFT = new Set(['(', 'coalesce', 'ifnull', 'cast', ',']);
const SKIP_RIGHT = new Set([')', ',', '0']);

/**
 * 自增豁免的令牌下标集合（RHS 计数列的下标）：
 *   · 以 UPDATE 开头：只在 SET 子句（顶层 set 之后到顶层 where / from / returning / order / limit 之前，按顶层逗号切项）
 *     里，每项恰为 `<列> = <同列> + 1`（限定名两侧一致）才豁免；
 *   · 不以 SQL 关键字开头的独立片段：整段恰为该赋值形态才豁免；
 *   · 其余（SELECT 的 WHERE / JOIN ON、INSERT、WITH 等）一律不豁免。
 */
function selfIncrementExempt(toks) {
  const ex = new Set();
  const itemAt = (s, e) => {
    if (e - s !== 5) return;
    const [l, eq, r, pl, one] = toks.slice(s, e);
    if (isCounterId(l) && isCounterId(r) && l.t === r.t && l.q === r.q && isP(eq, '=') && isP(pl, '+') && one.k === 'num' && one.t === '1') ex.add(s + 2);
  };
  const f = firstIdx(toks);
  if (!startsSql(toks)) { itemAt(0, toks.length); return ex; }
  if (!kw(toks[f], 'update')) return ex;
  let depth = 0;
  let setIdx = -1;
  for (let i = f; i < toks.length; i++) {
    if (isP(toks[i], '(')) depth++;
    else if (isP(toks[i], ')')) depth--;
    else if (depth === 0 && kw(toks[i], 'set')) { setIdx = i; break; }
  }
  if (setIdx < 0) return ex;
  depth = 0;
  let start = setIdx + 1;
  for (let i = start; i <= toks.length; i++) {
    const t = toks[i];
    if (t && isP(t, '(')) { depth++; continue; }
    if (t && isP(t, ')')) { depth--; continue; }
    const end = i === toks.length || (depth === 0 && (kw(t, 'where') || kw(t, 'from') || kw(t, 'returning') || kw(t, 'order') || kw(t, 'limit')));
    if (end || (depth === 0 && isP(t, ','))) {
      itemAt(start, i);
      start = i + 1;
      if (end) break;
    }
  }
  return ex;
}

/** SQL 令牌里计数列紧邻 `+` 的位置（返回命中的列名数组） */
function sqlPlusHits(toks0) {
  const toks = flattenCast(toks0);
  // 豁免：整串恰为 `<计数列>++` 的自增说明标签（transitions.js sideEffects 里的 'reopen_count++' 等，不是 SQL、不参与轮次计算）。
  //   只放行整串精确形态；`reopen_count++ + 1`、`x = reopen_count++` 等仍命中。
  if (toks.length === 3 && isCounterId(toks[0]) && isP(toks[1], '+') && isP(toks[2], '+')) return [];
  const exempt = selfIncrementExempt(toks);
  const hits = [];
  for (let i = 0; i < toks.length; i++) {
    if (!isCounterId(toks[i])) continue;
    let r = i + 1;
    while (r < toks.length && SKIP_RIGHT.has(sv(toks[r]))) r++;
    const plusRight = isP(toks[r], '+');
    let l = i - 1;
    while (l >= 0 && SKIP_LEFT.has(sv(toks[l]))) l--;
    const plusLeft = l >= 0 && isP(toks[l], '+');
    if (!plusRight && !plusLeft) continue;
    if (plusRight && !plusLeft && exempt.has(i)) continue;
    hits.push(toks[i].t);
  }
  return hits;
}

/**
 * 顶层 SELECT 列清单：返回 { names, aliasBad }；不是 SELECT 开头返回 null。
 * names = 输出名集合：无 AS 的单个标识符取列名（含限定名 / 引用标识符归一后的列名）；`expr AS a` / `col a` 取别名 a；其余表达式无输出名。
 * aliasBad = 输出别名是三计数列之一、但 AS 前表达式不含同名列标识符的别名（`0 AS fault_fix_count`、`return_count AS fault_fix_count`）。
 */
function selectOutputInfo(toks) {
  if (!kw(toks[0], 'select')) return null;
  const segs = [[]];
  let depth = 0;
  for (let k = 1; k < toks.length; k++) {
    const t = toks[k];
    const cur = segs[segs.length - 1];
    if (isP(t, '(')) { cur.push({ t, d: depth }); depth++; continue; }
    if (isP(t, ')')) { depth--; cur.push({ t, d: depth }); continue; }
    if (depth === 0 && kw(t, 'from')) break;
    if (depth === 0 && isP(t, ',')) { segs.push([]); continue; }
    cur.push({ t, d: depth });
  }
  const names = new Set();
  const aliasBad = [];
  for (const seg of segs) {
    let asIdx = -1;
    seg.forEach((x, idx) => { if (x.d === 0 && kw(x.t, 'as')) asIdx = idx; });
    if (asIdx >= 0) {
      const a = seg[asIdx + 1];
      if (a && a.t.k === 'id') {
        names.add(a.t.t);
        if (COUNTER_COLS.has(a.t.t) && !seg.slice(0, asIdx).some((x) => x.t.k === 'id' && x.t.t === a.t.t)) aliasBad.push(a.t.t);
      }
      continue;
    }
    if (seg.length === 1 && seg[0].t.k === 'id') names.add(seg[0].t.t);
    else if (seg.length === 2 && seg[0].t.k === 'id' && seg[1].t.k === 'id') names.add(seg[1].t.t);
  }
  return { names, aliasBad };
}

// ───────────────────────── 扫描主体 ─────────────────────────

/** 返回 { hits, projMiss, projChecked, aliasBad, skipped, sqlItems, fnDecls, fnBodyCols, calls, bound, badBound } */
function scan(srcRaw) {
  const src = toLF(srcRaw);
  const ast = acorn.parse(src, { ecmaVersion: 'latest', allowHashBang: true, sourceType: 'script', locations: true });
  const { decls } = annotateScopes(ast);
  computeTaints(decls);
  const hits = [];
  const projMiss = [];
  const aliasBad = [];
  const sqlItems = [];
  let projChecked = 0;
  let skipped = 0;
  let fnDecls = 0;
  const fnBodyCols = new Set();
  let calls = 0;
  const bound = {};
  const badBound = [];
  const allowedPlus = new Set();
  const rawTemplates = new WeakSet();
  const snip = (n) => src.slice(n.start, Math.min(n.end, n.start + 110)).replace(/\s+/g, ' ');
  const refs = (n) => containsCounterRef(n, false);
  const roundRefs = (n) => containsRoundRef(n, false, false);

  // 模板串按 cooked（数据库实际收到的字符串）；只有 String.raw 标签模板按 raw
  const sqlTextOf = (node) => {
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type === 'TemplateLiteral') {
      const useRaw = rawTemplates.has(node);
      return node.quasis.map((q) => (useRaw || q.value.cooked == null ? q.value.raw : q.value.cooked)).join(' $ ');
    }
    return null;
  };

  const visit = (node) => {
    if (node.type === 'FunctionDeclaration' && node.id && node.id.name === SHARED_FN) {
      fnDecls++;
      const collect = (n) => {
        if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier' && COUNTER_COLS.has(n.property.name)) fnBodyCols.add(n.property.name);
        for (const c of childNodes(n)) collect(c);
      };
      collect(node.body);
      return;   // 合法区 1：共用函数体整体跳过
    }
    if (node.type === 'TaggedTemplateExpression' && node.tag.type === 'MemberExpression' && !node.tag.computed
      && node.tag.object.type === 'Identifier' && node.tag.object.name === 'String' && node.tag.property.name === 'raw') rawTemplates.add(node.quasi);
    if (isSharedCall(node)) calls++;
    if (node.type === 'VariableDeclarator' && node.id.type === 'Identifier' && has(BOUND, node.id.name)) {
      const spec = BOUND[node.id.name];
      const good = spec.kind === 'plain' ? matchPlain(node.init, spec.arg) : matchPlus1(node.init, spec.arg);
      if (good) {
        bound[node.id.name] = (bound[node.id.name] || 0) + 1;
        if (spec.kind === 'plus1') allowedPlus.add(node.init);
      } else {
        badBound.push({ line: node.loc.start.line, name: node.id.name });
      }
    }
    if (node.type === 'BinaryExpression' && node.operator === '+' && (isSharedCall(node.left) || isSharedCall(node.right)) && !allowedPlus.has(node)) {
      hits.push({ line: node.loc.start.line, kind: `${SHARED_FN}(...) 再加`, snippet: snip(node) });
    }
    if (node.type === 'BinaryExpression' && node.operator === '+' && (refs(node.left) || refs(node.right))) {
      hits.push({ line: node.loc.start.line, kind: '代码 +', snippet: snip(node) });
    } else if (node.type === 'BinaryExpression' && node.operator === '+' && (roundRefs(node.left) || roundRefs(node.right))) {
      hits.push({ line: node.loc.start.line, kind: '轮次值 +', snippet: snip(node) });
    } else if (node.type === 'AssignmentExpression' && node.operator === '+=' && (refs(node.left) || refs(node.right))) {
      hits.push({ line: node.loc.start.line, kind: '代码 +=', snippet: snip(node) });
    } else if (node.type === 'AssignmentExpression' && node.operator === '+=' && (roundRefs(node.left) || roundRefs(node.right))) {
      hits.push({ line: node.loc.start.line, kind: '轮次值 +=', snippet: snip(node) });
    } else if (node.type === 'UpdateExpression' && refs(node.argument)) {
      hits.push({ line: node.loc.start.line, kind: '代码 ++/--', snippet: snip(node) });
    } else if (node.type === 'UpdateExpression' && roundRefs(node.argument)) {
      hits.push({ line: node.loc.start.line, kind: '轮次值 ++/--', snippet: snip(node) });
    } else if (node.type === 'CallExpression' && node.callee.type === 'MemberExpression' && refs(node.callee.object)
      && node.arguments.some(hasPlusOp)) {
      hits.push({ line: node.loc.start.line, kind: '计数列数组 / 值迭代回调内 +', snippet: snip(node) });
    } else if ((node.type === 'ForOfStatement' || node.type === 'ForInStatement') && refs(node.right) && hasPlusOp(node.body)) {
      hits.push({ line: node.loc.start.line, kind: '遍历计数列数组循环内 +', snippet: snip(node) });
    }
    const sql = sqlTextOf(node);
    if (sql !== null) {
      const a = analyzeSql(sql);
      sqlItems.push({ line: node.loc.start.line, skipped: a.skipped, head: a.head });
      if (a.skipped) skipped++;
      else {
        const hs = sqlPlusHits(a.toks);
        if (hs.length) hits.push({ line: node.loc.start.line, kind: 'SQL +', snippet: `${hs.join(',')} ← ${sql.replace(/\s+/g, ' ').slice(0, 90)}` });
        const info = selectOutputInfo(a.toks);
        if (info) {
          if (info.names.has('return_count') && info.names.has('reopen_count')) {
            projChecked++;
            if (!info.names.has('fault_fix_count')) projMiss.push({ line: node.loc.start.line });
          }
          for (const alias of info.aliasBad) aliasBad.push({ line: node.loc.start.line, alias });
        }
      }
    }
    for (const c of childNodes(node)) visit(c);
  };
  visit(ast);
  return { hits, projMiss, projChecked, aliasBad, skipped, sqlItems, fnDecls, fnBodyCols, calls, bound, badBound };
}

// ───────────────────────── 内存对照样例 ─────────────────────────

function selfTest() {
  console.log('[对照] 内存样例');
  const hit = (src, n) => { const r = scan(src); return n === undefined ? r.hits.length >= 1 : r.hits.length === n; };
  // 把一段 SQL 文本放进 JS 字符串字面量再扫（JSON.stringify 保证 cooked 值就是原文）
  const sqlCase = (text) => scan(`const q = ${JSON.stringify(text)};`);
  const sqlHit = (text, n) => { const r = sqlCase(text); return n === undefined ? r.hits.length >= 1 : r.hits.length === n; };

  // ① 手写公式必须命中
  const s1 = scan('function f(row){ return row.return_count + row.reopen_count + 1; }');
  check(s1.hits.length >= 1 && s1.hits.every((h) => h.kind === '代码 +'), '① 手写 row.return_count + row.reopen_count + 1 命中');
  // ② 拆开写法必须命中
  const s2 = scan('function f(r){\n  const a = (Number(r.reopen_count) || 0) + 1;\n  return a;\n}');
  check(s2.hits.length === 1 && s2.hits[0].line === 2, '② (Number(r.reopen_count) || 0) + 1 命中且报对行号');
  check(hit("function f(x){ const n = Number(x['fault_fix_count']) ||\n 0; return n +\n 1 + Number(x.return_count); }"), '②b 方括号取列 + 换行拆开写法命中');
  // ③ 自增 UPDATE 与 SELECT 列清单不得命中
  const s3 = scan("const a = 'UPDATE sys_issues SET reopen_count = reopen_count + 1 WHERE id = ?';\n"
    + "const b = 'SELECT return_count, reopen_count, fault_fix_count FROM sys_issues WHERE id = ?';\n"
    + "const c = `UPDATE sys_issues SET return_count = return_count + 1, fault_fix_count = fault_fix_count + 1 WHERE id = ${1}`;\n"
    + "const d = ['reopen_count = reopen_count + 1', 'return_count = return_count + 1'];");
  check(s3.hits.length === 0 && s3.projMiss.length === 0, '③ 自增 UPDATE（含模板字面量与 setFrags 片段）与 SELECT 列清单不命中');
  // 补充
  const s4 = scan("const q = `SELECT id, return_count + reopen_count + 1 AS n FROM sys_issues`;");
  check(s4.hits.length >= 1 && s4.hits.every((h) => h.kind === 'SQL +'), '④ SQL 里手写 return_count + reopen_count + 1 命中');
  check(hit("const q = 'SELECT COALESCE(return_count, 0) + COALESCE(fault_fix_count, 0) FROM sys_issues';"), '④b SQL 里 COALESCE 包装后相加命中');
  check(scan('function f(row){ row.return_count += 1; row.reopen_count++; }').hits.length === 2, '⑤ `+=` 与 `++` 命中');
  check(hit('// return_count + reopen_count + 1\n/* row.reopen_count + 1 */\nconst q = `SELECT 1 -- return_count + reopen_count\n FROM t`;', 0), '⑥ 注释（JS 行注释 / 块注释 / SQL 内 -- 注释）不命中');
  check(hit("db.run('ALTER TABLE sys_issues ADD COLUMN fault_fix_count INTEGER NOT NULL DEFAULT 0 CHECK (fault_fix_count >= 0)');", 0), '⑦ DDL / ALTER 不命中');
  const s8 = scan('function computeDevRoundNo(row){ return (Number(row.return_count) || 0) + (Number(row.reopen_count) || 0) + (Number(row.fault_fix_count) || 0) + 1; }\n'
    + 'const newRoundNo = computeDevRoundNo(row) + 1; const currentRoundNo = computeDevRoundNo(row);');
  check(s8.hits.length === 0 && s8.fnDecls === 1 && s8.fnBodyCols.size === 3 && s8.calls === 2 && s8.badBound.length === 0
    && s8.bound.newRoundNo === 1 && s8.bound.currentRoundNo === 1, '⑧ 共用函数体不命中；newRoundNo / currentRoundNo 合法绑定不命中；声明 1、函数体三列、调用 2');
  const s9 = scan("const q = 'SELECT id, reopen_count, return_count FROM sys_issues WHERE id = ?';");
  check(s9.projMiss.length === 1 && s9.projChecked === 1, '⑨ SELECT 同时取 return_count / reopen_count 却漏 fault_fix_count 判缺投影');
  check(scan("const q = 'CREATE TABLE sys_issues (reopen_count INTEGER, return_count INTEGER)';").projMiss.length === 0, '⑨b DDL 不按「缺投影」判');
  check(hit("alterAddMissingCols('t', [['round_no', 'INTEGER']], 'D 组件①·成员区轮次序号（单据级 return_count+reopen_count+1，展示层用）');", 0), '⑪ 中文说明文字里的 return_count+reopen_count+1 不按 SQL 扫');
  check(hit('function f(r){ const total = r.created_at + r.title; return total; }', 0), '⑩ 与计数列无关的 + 不命中');
  check(hit("const e = ['reopen_count++', 'return_count++'];", 0), '⑩b 整串恰为 `<计数列>++` 的 sideEffects 说明标签不命中（对照组）');
  check(hit("const e = 'reopen_count++ + 1';"), '⑩c `reopen_count++ + 1` 仍命中');
  check(hit("const e = 'x = reopen_count++';"), '⑩d `x = reopen_count++` 仍命中');

  // ⑫ 污点传播（预筛 MED-1）：局部变量再相加 / 解构改名 / 动态取键必须命中
  const t1 = scan('function f(row){ const a = row.return_count; const b = a + 1; return b; }');
  check(t1.hits.length === 1 && t1.hits[0].line === 1, '⑫a 局部变量中转：const a = row.return_count; a + 1 命中');
  check(hit('function f(row){ const a = row.return_count; const b = a; const c = b + 2; return c; }', 1), '⑫b 两级中转（不动点迭代）命中');
  check(hit('function f(row){ const { return_count: rc, reopen_count: ro } = row; return rc + ro + 1; }'), '⑫c 解构改名后相加命中');
  check(hit('function f(row){ const { return_count, reopen_count } = row; return return_count + reopen_count; }'), '⑫d 解构同名后相加命中');
  check(hit("function f(row){ const n = ['return_count','reopen_count'].reduce((s,k)=>s+Number(row[k]||0),1); return n; }"), '⑫e 动态取键：计数列名数组 .reduce 内相加命中');
  check(hit("const KS = ['return_count','reopen_count'];\nfunction f(row){ let t = 1; for (const k of KS) t += row[k]; return t; }"), '⑫f 动态取键：数组变量 + for-of 内 += 命中');
  check(hit("function f(row){ const q = Number(row.return_count) || 0; return q + 1; }", 1), '⑫g Number(...) || 0 包装后中转命中');
  check(hit("function f(row){ const flag = row.return_count > 0 ? 1 : 0; const isZero = row.return_count === 0; const y = flag + 1; const z = isZero + 1; return y + z; }", 0),
    '⑫h 初值里计数列只在比较 / 三元判定位时不传播（对照组，不命中）');
  check(hit("function f(row){ const tag = row.return_count ? 'a' : 'b'; return tag + 'x'; }", 0), '⑫i 三元判定位里的计数列不传播');

  // ⑬ 声明绑定（预筛 MED-2）
  check(scan('const currentRoundNo = computeDevRoundNo(row.x);').badBound.length === 1, '⑬a 实参不是单个标识符判坏绑定');
  check(scan('const currentRoundNo = computeDevRoundNo(row) || 1;').badBound.length === 1, '⑬b 初值不是裸调用判坏绑定');
  check(scan('const newRoundNo = computeDevRoundNo(row);').badBound.length === 1, '⑬c newRoundNo 缺 + 1 判坏绑定');
  check(scan('const newRoundNo = computeDevRoundNo(row) + 2;').badBound.length === 1, '⑬d newRoundNo 写 + 2 判坏绑定');
  check(hit('const x = computeDevRoundNo(row) + 1;'), '⑬e computeDevRoundNo(...) + 1 出现在非 newRoundNo 声明处命中');
  check(hit('const newRoundNo = computeDevRoundNo(row) + 1; const y = computeDevRoundNo(r2) + 3;', 1), '⑬f 第二处 computeDevRoundNo(...) + n 命中（只许 newRoundNo 一处）');
  check(scan('foo(computeDevRoundNo(row));').calls === 1 && scan('foo(computeDevRoundNo(row));').bound.currentRoundNo === undefined, '⑬g 调用点计数不依赖声明名（裸调用计入 calls，不计入绑定）');
  // L-3：实参换成登记之外的标识符判红（七个绑定名各一例）
  for (const name of Object.keys(BOUND)) {
    const init = BOUND[name].kind === 'plus1' ? `${SHARED_FN}(row2) + 1` : `${SHARED_FN}(row2)`;
    check(scan(`const ${name} = ${init};`).badBound.length === 1, `⑬h ${name} 的实参换成 row2（登记为 ${BOUND[name].arg}）判坏绑定`);
  }

  // ⑭ SQL 层：大小写 / +2 / +1 后续运算 / 投影
  check(hit("const q = 'SELECT RETURN_COUNT + REOPEN_COUNT + 1 FROM sys_issues';"), '⑭a 全大写列名相加命中');
  check(hit("const q = 'SELECT Return_Count + Fault_Fix_Count FROM sys_issues';"), '⑭b 混合大小写命中');
  check(hit("const q = 'UPDATE sys_issues SET reopen_count = reopen_count + 2 WHERE id = ?';"), '⑭c 自增 +2 命中');
  check(hit("const q = 'UPDATE sys_issues SET reopen_count = reopen_count + 1 + fault_fix_count WHERE id = ?';"), '⑭d 自增 +1 后续再加别的列命中');
  check(hit("const q = 'UPDATE sys_issues SET REOPEN_COUNT = reopen_count + 1 WHERE id = ?';", 0), '⑭e 大小写不同的同列自增 + 1 不命中（归一后精确形态）');
  check(hit("const q = 'reopen_count = return_count + 1';"), '⑭f 自增右值是别的列（x = y + 1）命中');
  const p1 = scan("const q = 'SELECT id, return_count, reopen_count FROM sys_issues WHERE fault_fix_count = 0';");
  check(p1.projMiss.length === 1, '⑭g WHERE 里出现 fault_fix_count 不算投影（判缺）');
  const p2 = scan("const q = 'SELECT id, return_count, reopen_count, fault_fix_count AS f FROM sys_issues WHERE id = ?';");
  check(p2.projMiss.length === 1, '⑭h fault_fix_count AS f 视为没投影原名（判缺）');
  const p3 = scan("const q = 'SELECT id, RETURN_COUNT, REOPEN_COUNT FROM sys_issues WHERE id = ?';");
  check(p3.projMiss.length === 1, '⑭i 大写列名的投影同样按规则判缺');
  const p4 = scan("const q = 'SELECT id, return_count, reopen_count, (SELECT fault_fix_count FROM sys_issues x WHERE x.id = 1) AS g FROM sys_issues';");
  check(p4.projMiss.length === 1, '⑭j 子查询里的 fault_fix_count 不算顶层投影（判缺）');
  const p5 = scan("const q = 'SELECT s.return_count, s.reopen_count, s.fault_fix_count FROM sys_issues s';");
  check(p5.projChecked === 1 && p5.projMiss.length === 0, '⑭k 带表前缀的三列投影不判缺（对照组）');
  const p6 = scan("const q = 'SELECT id, return_count, reopen_count, COALESCE(fault_fix_count, 0) AS fault_fix_count FROM sys_issues';");
  check(p6.projMiss.length === 0 && p6.aliasBad.length === 0, '⑭l AS 同名别名且表达式含同名列仍算有该输出名（对照组）');
  check(scan("const q = `SELECT 1 AS x /* return_count, reopen_count */ FROM t`;").projChecked === 0, '⑭m 注释里的列名不触发投影规则');

  // ⑮ 真实多行读单模板串（index.js 引擎读单 R-6 那条 SELECT）去掉 fault_fix_count 必须判缺投影
  const realSrc = toLF(fs.readFileSync(path.join(TARGET_DIR, 'index.js'), 'utf8'));
  const anchor = 'first_submitted_at, reopen_count, return_count, fault_fix_count, origin_issue_id,';
  const at = realSrc.indexOf(anchor);
  check(at >= 0 && realSrc.indexOf(anchor, at + 1) === -1, '⑮a 真实 R-6 读单 SELECT 锚点存在且唯一');
  if (at >= 0) {
    const stripped = realSrc.slice(0, at) + 'first_submitted_at, reopen_count, return_count, origin_issue_id,' + realSrc.slice(at + anchor.length);
    const base = scan(realSrc);
    const mut = scan(stripped);
    check(mut.projMiss.length === base.projMiss.length + 1, `⑮b 真实多行模板串去掉 fault_fix_count 后缺投影数 +1（${base.projMiss.length} → ${mut.projMiss.length}）`);
  }

  // ⑯ 修复二批 A：单遍词法扫描 + 说明文字跳过收窄（预筛 MED-1 / codex 638 纠正）
  const a1 = sqlCase('SELECT return_count + reopen_count + 1 AS 轮次 FROM sys_issues');
  check(a1.hits.length >= 1 && a1.skipped === 0, '⑯a A：中文别名 `… + 1 AS 轮次`（以 SELECT 开头）判红且不被当说明文字跳过');
  check(hit('const q = `SELECT 1 -- 注意\\n转义说明 reopen_count + 1 FROM t`;') && scan('const q = `SELECT 1 -- 注意\\n转义说明 reopen_count + 1 FROM t`;').skipped === 0,
    '⑯b C：模板串 `--` 注释里的 `\\n` 按 cooked 变真换行，后接中文再接 reopen_count + 1 判红（以 SELECT 开头不按说明文字跳过）');
  check(hit('const q = String.raw`SELECT 1 -- 注意\\n转义说明 reopen_count + 1 FROM t`;', 0), '⑯b2 对照：String.raw 标签模板按 raw 扫，`\\n` 保持两个字符，行注释吞到串尾，不命中');
  check(hit('const q = `SELECT 1 -- x\\n, reopen_count + 1 FROM t`;') && hit('const q = String.raw`SELECT 1 -- x\\n, reopen_count + 1 FROM t`;', 0),
    '⑯b3 同一源码文本：普通模板串 cooked 命中，String.raw 不命中（cooked / raw 口径分界）');
  check(sqlHit('reopen_count + "说明" + 1') && sqlCase('reopen_count + "说明" + 1').skipped === 0, '⑯c H：非 SQL 开头的片段里双引号中文标识符不触发说明文字跳过，照扫判红');
  check(sqlHit('SELECT return_count + reopen_count + 1 AS "轮次" FROM t'), '⑯c2 H：`AS "轮次"` 双引号中文别名判红');
  check(sqlHit('SELECT 1 -- see /* here\n, return_count + reopen_count + 1 FROM t /* tail */'), '⑯d J：`--` 注释里含 `/*`，其后的真实代码仍被扫到（旧实现被块注释正则吞掉）');
  check(sqlHit("SELECT '--', return_count + reopen_count + 1 FROM t"), "⑯e K：单引号串里含 `--`，其后的真实代码仍被扫到（旧实现被行注释正则吞掉）");
  check(sqlHit("SELECT '/*', return_count + reopen_count + 1 FROM t /* c */"), '⑯e2 单引号串里含 `/*` 不开块注释');
  check(sqlHit('SELECT 说明 return_count+reopen_count+1 FROM t'), '⑯f 以 SELECT 开头的含中文串照扫（不按说明文字跳过）');
  const k1 = scan("alterAddMissingCols('t', [['round_no', 'INTEGER']], 'D 组件①·成员区轮次序号（单据级 return_count+reopen_count+1，展示层用）');");
  check(k1.skipped === 1 && k1.hits.length === 0, '⑯g alterAddMissingCols 说明串仍被跳过（计 1 串，0 命中）');
  const k2 = scan("const x = { sideEffects: ['reopen_count++（重开计数）', '重开失败：reopen_count + 1 溢出'] };");
  check(k2.skipped === 2 && k2.hits.length === 0, '⑯h sideEffects 标签 / 非 SQL 开头的中文说明仍被跳过（计 2 串，0 命中）');
  // 预筛 L2：后半样例含未加引号的中文，使 CJK 判定为真——此时「不被跳过」只能来自 startsSql 起作用（原样例无中文，无论 startsSql 是否生效都不跳过）
  check(sqlCase('select 1').sqlItems[0].head === 'select 1' && sqlCase('  ( SELECT 说明 1 )').skipped === 0 && sqlCase('\n\t(( select 说明 1 ))').skipped === 0
    && sqlCase('说明 SELECT 1').skipped === 1 && sqlCase('( 说明 SELECT 1 )').skipped === 1,
  '⑯i 以 SQL 关键字开头的判定忽略大小写与前导空白、括号（含未加引号中文的样例，确保 startsSql 真起作用）；非 SQL 开头的含中文串仍被跳过（对照）');
  check(scan("const q = '(  with x as (select 1) select 说明 return_count + 1 from x)';").hits.length >= 1, '⑯j WITH / 括号开头同样视为 SQL');

  // ⑰ 轮次污点（预筛 LOW-1）
  const r1 = scan('const x = currentRoundNo + 1;');
  check(r1.hits.length === 1 && r1.hits[0].kind === '轮次值 +', '⑰a `const x = currentRoundNo + 1` 判红（轮次值 +）');
  check(hit('const y = computeDevRoundNo(r); const z = y + 2;', 1), '⑰b `y = computeDevRoundNo(r); z = y + 2` 判红（初值含调用的变量是轮次值）');
  check(hit('const y = computeDevRoundNo(r); const w = y; const z = w + 1;', 1), '⑰c 两级中转（迭代传播）判红');
  check(hit('const y = computeDevRoundNo(r); if (reassignRoundNo > 0 && y >= 1) { foo(); }', 0), '⑰d 比较（`reassignRoundNo > 0`）不判红');
  check(hit('let n = 0; n += assignRoundNo;', 1) && hit('function f(){ supersedeRoundNo++; }', 1), '⑰e `+=` / `++` 作用在轮次值上判红');
  check(hit('const newRoundNo = computeDevRoundNo(row) + 1; foo(newRoundNo); bar(newRoundNo > 3);', 0), '⑰f 登记的 newRoundNo 声明本身与只读使用不判红（对照组）');
  check(hit('const newRoundNo = computeDevRoundNo(row) + 1; const q = newRoundNo + 1;', 1), '⑰g 对 newRoundNo 再做加法判红');
  check(hit('const y = computeDevRoundNo(r); const flag = y > 2; const t = flag + 1;', 0), '⑰h 轮次值只在比较里出现时不传播（对照组）');

  // ⑱ 投影别名（预筛 LOW-1）
  check(sqlCase('SELECT id, COALESCE(fault_fix_count, 0) AS fault_fix_count FROM t').aliasBad.length === 0, '⑱a `COALESCE(fault_fix_count,0) AS fault_fix_count` 通过');
  check(sqlCase('SELECT id, 0 AS fault_fix_count FROM t').aliasBad.length === 1, '⑱b `0 AS fault_fix_count` 判缺');
  check(sqlCase('SELECT id, return_count AS fault_fix_count FROM t').aliasBad.length === 1, '⑱c `return_count AS fault_fix_count` 判缺');
  check(sqlCase('SELECT id, return_count, reopen_count, 0 AS fault_fix_count FROM t').aliasBad.length === 1, '⑱d 三列清单里把 fault_fix_count 换成常量别名判缺');
  check(sqlCase('SELECT id, 0 AS other_col, s.return_count AS return_count FROM t s').aliasBad.length === 0, '⑱e 非计数列别名不查；限定名同名列 AS 同名通过（对照组）');

  // ⑲ 引用标识符（codex 638 M-2）
  check(sqlHit('SELECT "return_count" + 1 AS n FROM t') && sqlHit('SELECT `return_count` + 1 AS n FROM t') && sqlHit('SELECT [return_count] + 1 AS n FROM t'), '⑲a 双引号 / 反引号 / 方括号引用的计数列相加都判红');
  check(sqlHit('SELECT s."return_count" + 1 FROM t s') && sqlHit('SELECT 1 + s.`fault_fix_count` FROM t s') && sqlHit('SELECT "s"."reopen_count" + 1 FROM t "s"'), '⑲b 限定名 + 引用标识符相加判红');
  check(sqlCase('SELECT "return_count", [reopen_count] FROM t').projMiss.length === 1, '⑲c 引用标识符的两列清单缺 fault_fix_count 判缺');
  const q3 = sqlCase('SELECT s."return_count", s.`reopen_count`, [s].[fault_fix_count] FROM t s');
  check(q3.projChecked === 1 && q3.projMiss.length === 0 && q3.hits.length === 0, '⑲d 合法三列投影（三种引用 / 限定名混用）通过');
  check(sqlCase('SELECT 0 AS "fault_fix_count" FROM t').aliasBad.length === 1, '⑲e 引用标识符别名同样查表达式');
  check(sqlCase('SELECT "return_count" FROM t WHERE x = "Reopen_Count"').hits.length === 0, '⑲f 对照：引用标识符不相加不判红');
  check(sqlCase("SELECT 'return_count + reopen_count' AS label FROM t").hits.length === 0, '⑲g 对照：单引号字符串里的列名文字不是标识符，不判红');

  // ⑳ 自增上下文（codex 638 M-3）
  check(sqlHit('SELECT 1 FROM a JOIN b ON a.return_count = a.return_count + 1'), '⑳a JOIN ON 里的 x = x + 1 判红');
  check(sqlHit('SELECT 1 FROM t WHERE return_count = return_count + 1'), '⑳b WHERE 比较里的 x = x + 1 判红');
  check(sqlHit('UPDATE t SET reopen_count = reopen_count + 1 WHERE reopen_count = reopen_count + 1', 1), '⑳c UPDATE 的 WHERE 里的 x = x + 1 判红（SET 里那一处放行，只命中 WHERE 一处）');
  check(sqlHit('UPDATE sys_issues SET status = ?, reopen_count = reopen_count + 1, updated_at = datetime(\'now\', \'localtime\') WHERE id = ?', 0), '⑳d 合法 SET（多项、含函数调用逗号）通过');
  check(sqlHit('UPDATE t SET return_count = return_count + 1, fault_fix_count = fault_fix_count + 1 WHERE id = 1', 0), '⑳e 同一 SET 里两项合法自增通过');
  check(sqlHit('reopen_count = reopen_count + 1', 0) && sqlHit('Reopen_Count = reopen_count + 1', 0), '⑳f 合法独立片段（整段恰为该赋值）通过');
  check(sqlHit('reopen_count = reopen_count + 1 WHERE x = 1') && sqlHit('reopen_count = reopen_count + 1, y = 2'), '⑳g 独立片段后带尾巴判红（旧口径放行 WHERE / 逗号后缀）');
  check(sqlHit('a.return_count = b.return_count + 1') && sqlHit('UPDATE t SET return_count = x.return_count + 1 WHERE 1'), '⑳h 限定名两侧表别名不同判红（片段与 SET 内各一例）');
  check(sqlHit('UPDATE t SET return_count = t.return_count + 1 WHERE 1'), '⑳i 一侧带限定名一侧不带视为不同判红');
  check(sqlHit('INSERT INTO t (return_count) SELECT return_count + 1 FROM s') && sqlHit('SELECT return_count = return_count + 1 AS flag FROM t'), '⑳j INSERT / SELECT 列表里的 x = x + 1 判红');
  check(sqlHit('UPDATE t SET reopen_count = reopen_count + 1 + 1 WHERE id = 1') && sqlHit('UPDATE t SET reopen_count = (reopen_count + 1) WHERE id = 1'), '⑳k 变形的自增（+ 1 + 1 / 加括号）不在放行形态内，判红');

  // ㉑ CAST（codex 638 M-4）
  check(sqlHit('SELECT CAST(return_count AS INTEGER) + 1 FROM t'), '㉑a `CAST(return_count AS INTEGER) + 1` 判红');
  check(sqlHit('SELECT COALESCE(CAST(reopen_count AS INTEGER), 0) + 1 FROM t'), '㉑b 嵌套 `COALESCE(CAST(...), 0) + 1` 判红');
  check(sqlHit('SELECT 1 + CAST(fault_fix_count AS INTEGER) FROM t'), '㉑c 右侧包装判红');
  check(sqlHit('SELECT CAST(return_count AS INTEGER) + CAST(reopen_count AS INTEGER) FROM t'), '㉑d 左右两侧各自包装判红');
  check(sqlHit('SELECT CAST(CAST(return_count AS TEXT) AS INTEGER) + 1 FROM t'), '㉑e 双层 CAST 判红');
  check(sqlHit('SELECT id, CAST(return_count AS INTEGER) AS return_count FROM t', 0), '㉑f 只做类型转换不相加通过');
  check(sqlHit('SELECT CAST(return_count AS INTEGER), CAST(created_at AS TEXT) + 1 FROM t', 0), '㉑g 对照：CAST 两项逗号分隔，加法作用在非计数列上不判红');
  const c1 = sqlCase('SELECT CAST(return_count AS INTEGER) AS return_count, CAST(reopen_count AS INTEGER) AS reopen_count, CAST(fault_fix_count AS INTEGER) AS fault_fix_count FROM t');
  check(c1.projChecked === 1 && c1.projMiss.length === 0 && c1.aliasBad.length === 0 && c1.hits.length === 0, '㉑h CAST 包装的三列同名别名投影通过');

  // ㉒ 常量键（codex 638 L-1）
  check(hit("function f(row){ const k = 'fault_fix_count'; return row[k] + 1; }"), "㉒a `const k = 'fault_fix_count'; row[k] + 1` 判红");
  check(hit('function f(row){ return row[`return_count`] + 1; }'), '㉒b `row[`return_count`] + 1`（无插值模板串作键）判红');
  check(hit("function f(row){ const k = 'reopen_count'; const k2 = k; return row[k2] + 1; }"), '㉒c 简单别名 `const k2 = k` 判红');
  check(hit('function f(row){ const k = `reopen_count`; return 1 + row[k]; }'), '㉒d 无插值模板串赋给变量作键判红');
  check(hit("function f(row){ const k = 'fault_fix_count'; const label = k + '说明'; return label; }", 0), '㉒e 对照：说明性字符串本身不是数值污点（k + 文字 不判红）');
  check(hit("function f(row){ const k = 'created_at'; return row[k] + 1; }", 0), '㉒f 对照：值不是计数列名的常量键不判红');

  // ㉓ 函数作用域（codex 638 L-2）
  check(hit('function a(row){ const n = row.return_count; return n; }\nfunction b(rows){ const n = rows.length; return n + 1; }', 0), '㉓a 两个独立函数复用变量名 n（一个来自计数列、一个来自 rows.length），后者不判红');
  check(hit('function f(row){ const n = row.return_count; const m = n; return m + 1; }', 1), '㉓b 同作用域多级中转仍判红');
  check(hit('function f(row){ const n = row.return_count; function g(){ const n = 5; return n + 1; } return g() + n; }', 1), '㉓c 内层同名声明遮蔽外层（内层 n + 1 不红），外层 `g() + n` 仍红（共 1 处）');
  check(hit('function f(row){ const n = row.return_count; return () => n + 1; }', 1), '㉓d 闭包引用外层污点变量仍判红');
  check(hit('function f(row){ const n = row.return_count; return (n) => n + 1; }', 0), '㉓e 参数同名遮蔽外层污点不判红');
  check(hit('function a(){ const r = computeDevRoundNo(x); return r; }\nfunction b(){ const r = 5; return r + 1; }', 0), '㉓f 轮次值同样按函数作用域隔离');
  check(hit('function f(){ const r = computeDevRoundNo(x); const s = r; return s + 1; }', 1), '㉓g 轮次值同作用域多级中转仍判红');
}

// ───────────────────────── 真实文件 ─────────────────────────

function realScan() {
  const files = fs.readdirSync(TARGET_DIR).filter((f) => f.endsWith('.js')).sort();
  console.log(`[真实] routes/sys-iteration/*.js（${files.length} 个文件）`);
  const total = { hits: 0, projMiss: 0, projChecked: 0, aliasBad: 0, skipped: 0, strings: 0, fnDecls: 0, cols: new Set(), calls: 0, bound: {}, badBound: 0 };
  let createIssuesScanned = 0;
  let createIssuesSkipped = 0;
  for (const f of files) {
    const r = scan(fs.readFileSync(path.join(TARGET_DIR, f), 'utf8'));
    for (const h of r.hits) console.log(`    命中 ${f}:${h.line} [${h.kind}] ${h.snippet}`);
    for (const p of r.projMiss) console.log(`    缺投影 ${f}:${p.line}`);
    for (const p of r.aliasBad) console.log(`    别名无同名列 ${f}:${p.line} ${p.alias}`);
    for (const b of r.badBound) console.log(`    坏绑定 ${f}:${b.line} ${b.name}`);
    total.hits += r.hits.length;
    total.projMiss += r.projMiss.length;
    total.projChecked += r.projChecked;
    total.aliasBad += r.aliasBad.length;
    total.skipped += r.skipped;
    total.strings += r.sqlItems.length;
    total.fnDecls += r.fnDecls;
    r.fnBodyCols.forEach((c) => total.cols.add(c));
    total.calls += r.calls;
    for (const [k, v] of Object.entries(r.bound)) total.bound[k] = (total.bound[k] || 0) + v;
    total.badBound += r.badBound.length;
    if (f === 'index.js') {
      for (const it of r.sqlItems) if (it.head === 'create table if not exists sys_issues') { if (it.skipped) createIssuesSkipped++; else createIssuesScanned++; }
    }
  }
  check(total.hits === 0, `计数列不在 + / += / ++ 运算里手写（含污点传播、动态取键、SQL 层；命中 ${total.hits} 处）`);
  check(total.projMiss === 0, `取 return_count 与 reopen_count 的顶层 SELECT 列清单都带 fault_fix_count（缺 ${total.projMiss} 处）`);
  check(total.aliasBad === 0, `输出别名为三计数列之一的顶层 SELECT 项，AS 前表达式都含同名列（缺 ${total.aliasBad} 处）`);
  // 正向对照：投影规则确实扫到了真实 SELECT（防说明文字跳过 / 解析退化让规则静默失效）。下限随真实读单点增减同提交改。
  check(total.projChecked >= 7, `投影规则在真实文件里实际检查了 ≥ 7 条 SELECT（实际 ${total.projChecked}）`);
  // 说明文字跳过统计：上界防大面积静默跳过；真实 sys_issues 建表语句（旧口径因 :978 注释里的 `\n` 转义整段被跳过）必须被扫到
  console.log(`    扫描字符串 ${total.strings} 串，其中被「中文说明文字」规则跳过 ${total.skipped} 串`);
  check(total.skipped <= SKIPPED_STRINGS_UPPER, `被说明文字规则跳过的串数 ≤ ${SKIPPED_STRINGS_UPPER}（2026-12-12 现值登记；实际 ${total.skipped}）`);
  check(createIssuesScanned >= 1 && createIssuesSkipped === 0, `真实 index.js 的 CREATE TABLE sys_issues 被扫到、未被当说明文字跳过（扫到 ${createIssuesScanned} 条、跳过 ${createIssuesSkipped} 条）`);
  check(total.fnDecls === 1, `${SHARED_FN} 只声明一次（实际 ${total.fnDecls}）`);
  check(total.cols.size === 3, `${SHARED_FN} 函数体含三个计数列（实际 ${[...total.cols].join(',')}）`);
  check(total.badBound === 0, `六个 ${SHARED_FN}(x) 声明与 newRoundNo = ${SHARED_FN}(x) + 1 绑定形态全部合规（含登记的实参名；坏绑定 ${total.badBound} 处）`);
  const boundOk = Object.keys(BOUND).every((k) => total.bound[k] === 1);
  check(boundOk, `七个绑定名各恰好声明一次（实际 ${JSON.stringify(total.bound)}）`);
  check(total.calls === EXPECTED_CALLS, `${SHARED_FN} 调用点全等 ${EXPECTED_CALLS}（实际 ${total.calls}；R2 新增调用点须同提交改 BOUND 与 EXPECTED_CALLS）`);
}

function main() {
  selfTest();
  realScan();
  console.log(`verify-sys-round-no-static PASS=${passed} FAIL=${failed}`);
  process.exit(failed === 0 ? 0 : 1);
}

main();

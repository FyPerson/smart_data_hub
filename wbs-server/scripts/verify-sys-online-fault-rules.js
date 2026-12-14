// verify-sys-online-fault-rules.js — #252 线上异常 R1d：纯规则模块其余部分 + 静态守卫（方案 v1.6 §4.3 / §4.5 / §4.6 / §6.2 / §9）
//
// 纯函数直调（不起实例、不连库、不写磁盘、不触达 3000）：只 require online-fault-rules / transitions，
//   另只读 index.js 源码做「账号口径对齐」与「端点工厂不得注册线上异常动作」两项静态检查。
//   不用 test-env / _test-fixture，所以不登记 test-isolation-registry（判据同 verify-sys-online-fault-guard.js）。
// 静态守卫（§6.2）放在本文件而不是单独成文件：它与规则模块同依赖、同一次运行，且只读源码；放一起变异演练也只需跑一条命令。
// 覆盖：
//   [L] 标签：冻结、键集合与文案全等（期望在本文件独立写出，不从模块反推）
//   [O] 可操作判定：五个条件各一反例 + 正例；账号 null；role 大小写 / 空值照现行代码语义；与 index.js 重开段账号口径逐字对齐
//   [A] 自动排除：空集合、全表态、缺一人、撤回不算、不可操作的人不影响
//   [P] 重建计划：五行各一例、多行同时命中取第一条、no_code_reason 前缀与码点边界、零人代办各类错误、参数形状
//   [Q] 后置条件：三项各一个违反例 + 正例
//   [F] 轮次硬门（statements 混入别轮表态 → 抛错）与成员 / 用户 / 表态行必需键形状硬检查（预筛 M-1 / L-1）
//   [S] 静态守卫：真实 transitions.js / index.js 绿；内存样例加入 online_fault_ 动作即红；
//       makeTransitionEndpoint 注册为集合级硬门（每处必须恰为单字面量形状，其余写法一律红；预筛 L-2）
'use strict';

const assert = require('assert');
const path = require('path');
const fs = require('fs');
const acorn = require('acorn');

const ROUTES = path.join(__dirname, '..', 'routes', 'sys-iteration');
const R = require(path.join(ROUTES, 'online-fault-rules.js'));
const T = require(path.join(ROUTES, 'transitions.js'));

let pass = 0;
let fail = 0;
function check(name, cond, detail) {
  if (cond) { pass++; console.log(`  [OK] ${name}`); return; }
  fail++;
  console.log(`  [FAIL] ${name}${detail === undefined ? '' : ' :: ' + (typeof detail === 'string' ? detail : JSON.stringify(detail))}`);
}
function deepEq(a, b) { try { assert.deepStrictEqual(a, b); return true; } catch (e) { return false; } }
// 可选 msgRe：抛出的错误消息还必须匹配（防「别的校验顺带抛了同类错误」让断言假绿）
function throwsType(fn, Ctor = TypeError, msgRe = null) { try { fn(); return false; } catch (e) { return e instanceof Ctor && (msgRe === null || msgRe.test(String(e && e.message))); } }
function throwsAny(fn) { try { fn(); return false; } catch (e) { return true; } }
const cpLen = s => Array.from(s).length;

// ── 夹具 ──
const mem = (id, userId, devStatus = 'code_submitted', removedAt = null) => ({ id, user_id: userId, dev_status: devStatus, removed_at: removedAt });
const usr = (id, status = 'active', role = 'developer') => ({ id, status, role });
const FID = 77;   // 异常轮 id（sys_issue_online_faults.id，不是 sys_issues.id）；表态行 fault_id 默认带它，别轮表态显式传别的值
const stmt = (id, userId, note = '不是我这块', withdrawnAt = null, faultId = FID) => ({ id, user_id: userId, fault_id: faultId, note, withdrawn_at: withdrawnAt, withdrawn_reason: withdrawnAt ? '开始修复（改判）' : null });
const REASON_PREFIX = n => `线上异常第${n}轮表态：`;

function main() {
  // ══════════════ [L] 标签 ══════════════
  {
    const expectedAction = {
      online_fault_report: '登记线上异常',
      online_fault_statement: '表态排除',
      online_fault_excluded: '自动排除',
      online_fault_fix: '开始修复',
      online_fault_cancel: '取消线上异常',
    };
    const expectedTimeline = { ...expectedAction, online_fault_statement_withdrawn: '撤回表态' };
    check('[L1] 动作标签冻结', Object.isFrozen(R.ONLINE_FAULT_ACTION_LABELS));
    check('[L2] 时间线标签冻结', Object.isFrozen(R.ONLINE_FAULT_TIMELINE_LABELS));
    check('[L3] 动作标签键与文案与独立写出的期望全等（含键序）', deepEq(R.ONLINE_FAULT_ACTION_LABELS, expectedAction) && deepEq(Object.keys(R.ONLINE_FAULT_ACTION_LABELS), Object.keys(expectedAction)), R.ONLINE_FAULT_ACTION_LABELS);
    check('[L4] 时间线标签键与文案与独立写出的期望全等（六项）', deepEq(R.ONLINE_FAULT_TIMELINE_LABELS, expectedTimeline) && Object.keys(R.ONLINE_FAULT_TIMELINE_LABELS).length === 6, R.ONLINE_FAULT_TIMELINE_LABELS);
    check('[L5] 边表里每个 online_fault_ 动作都有动作标签', R.onlineFaultActions().filter(a => a.startsWith('online_fault_')).every(a => typeof R.ONLINE_FAULT_ACTION_LABELS[a] === 'string' && R.ONLINE_FAULT_ACTION_LABELS[a].length > 0));
    check('[L6] 标签表是普通对象不可改写（严格模式下赋值抛错）', throwsAny(() => { 'use strict'; R.ONLINE_FAULT_ACTION_LABELS.online_fault_fix = '改坏'; }) && R.ONLINE_FAULT_ACTION_LABELS.online_fault_fix === '开始修复');
    check('[L7] 改判撤回原因文字 = 方案 §4.6 第 3 行原文', R.ONLINE_FAULT_FIX_WITHDRAW_REASON === '开始修复（改判）');
    check('[L8] 上限常量：表态说明 480 / no_code_reason 500', R.ONLINE_FAULT_STATEMENT_NOTE_MAX === 480 && R.NO_CODE_REASON_MAX === 500);
    check('[L9] no_code_reason 前缀 = 「线上异常第N轮表态：」', R.onlineFaultNoCodeReasonPrefix(3) === '线上异常第3轮表态：' && R.onlineFaultNoCodeReasonPrefix(12) === '线上异常第12轮表态：');
  }

  // ══════════════ [O] 可操作判定 ══════════════
  // 现行重开段账号口径（逐字照抄 index.js 的判断，作为对照基准）
  const legacyInoperable = u => (!u || u.status !== 'active' || u.role === 'viewer');
  {
    const indexSrc = fs.readFileSync(path.join(ROUTES, 'index.js'), 'utf8').replace(/\r\n/g, '\n');
    const EXPECTED_TEST = "!u || u.status !== 'active' || u.role === 'viewer'";
    const normWs = s => s.replace(/\s+/g, ' ').trim();
    const parseSrc = s => acorn.parse(s, { ecmaVersion: 'latest', allowHashBang: true, sourceType: 'script' });
    const walkNodes = (n, fn) => {
      if (!n || typeof n.type !== 'string') return;
      fn(n);
      for (const k of Object.keys(n)) {
        const v = n[k];
        if (Array.isArray(v)) v.forEach(x => walkNodes(x, fn)); else if (v && typeof v.type === 'string') walkNodes(v, fn);
      }
    };
    // R2a（矩阵 2.2）：重建段已从引擎的 `if (action === 'return' || action === 'reopen')` 块里提成函数 rebuildDevRosterForNewRoundInTxn，
    //   账号口径的真实 IfStatement 随之搬进函数体，所以定位改为**按函数名**：
    //   · 整个 index.js 里恰 1 个 FunctionDeclaration 名为 rebuildDevRosterForNewRoundInTxn；
    //   · 在它的函数体内找**真实的 IfStatement 节点**，取其 test 节点源码、归一空白后与期望表达式全等（codex 639 L-3）：
    //     旧写法是在段文本里数字面量，保留在注释 / 字符串里的旧判断、或条件被删掉 viewer 后注释里还留着原文，都会让它绿；
    //   · 「账号资格前置判定」标记（函数体文本里）必须在该 IfStatement 之前；
    //   · 引擎块 `if (action === 'return' || action === 'reopen') { … }` 全文件恰 1 处，且块内恰有 1 次对该函数的调用
    //     （CallExpression 的 callee 是同名标识符；注释 / 字符串里写函数名不算）。引擎块里不得再留内联副本：块内不得再出现该判断的 IfStatement。
    //   修复批 1（codex 642 L-1 + 预筛 LOW-2）：「存在性」计数（函数体内账号判断 guardCount、引擎块里被直接 await 的调用、函数里至少有 1 个软删）
    //   **不进入嵌套函数作用域**（FunctionDeclaration / FunctionExpression / ArrowFunctionExpression 子节点不深入）——否则判断或调用放在
    //   一个从不被调用的内层函数里也会被数成「有」；引擎块里的调用还必须是被**直接 await** 的表达式（`await fn(...)`），去掉 await 就是
    //   fire-and-forget，异常与事务边界全变。
    //   修复批 2（预筛，主会话裁定）：「排他性」计数（引擎块内重建调用总数恰 1、引擎块内联账号判断副本 0、每一个软删都在资格判断之后）
    //   改回**全深度**遍历（含嵌套函数 / 立即调用闭包）——排他性要防的是「多出一份」，闭包里多出来的那份同样算数。
    //   [O0b] 的「先判断后软删」比较节点位置：函数体里每一个软删 UPDATE 调用（含 `removed_at = datetime(` 的 dbRunAsync 调用，全深度）的起点
    //   都不早于资格判断**整个 IfStatement 的终点**（软删在 if 体内、continue 之前也判红）。
    const FN_NAME = 'rebuildDevRosterForNewRoundInTxn';
    const FN_TYPES = ['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression'];
    const walkScope = (root, fn) => {
      const go = n => {
        if (!n || typeof n.type !== 'string') return;
        if (FN_TYPES.includes(n.type)) return;   // 嵌套函数作用域：不访问、不深入
        fn(n);
        for (const k of Object.keys(n)) {
          const v = n[k];
          if (Array.isArray(v)) v.forEach(go); else if (v && typeof v.type === 'string') go(v);
        }
      };
      go(root);
    };
    const isFnCall = n => n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === FN_NAME;
    const locateGuard = src => {
      const fns = [];
      const segs = [];
      walkNodes(parseSrc(src), n => {
        if (n.type === 'FunctionDeclaration' && n.id && n.id.name === FN_NAME) fns.push(n);
        if (n.type === 'IfStatement' && normWs(src.slice(n.test.start, n.test.end)) === "action === 'return' || action === 'reopen'") segs.push(n);
      });
      const guards = [];
      const softDeletes = [];       // 存在性：当前作用域（跳过嵌套函数）
      const allSoftDeletes = [];    // 排他性：全深度（含嵌套函数 / 立即调用闭包）
      // 修复批 1 追加 D：软删识别取 dbRunAsync 第一个参数（模板串 / 字符串字面量）的静态文本，去掉全部空白（并统一小写）后判断是否含 `removed_at=datetime(`——
      //   不再按原文里带空格的写法匹配，`removed_at=datetime(` 紧凑写法、多行折行、大小写不同都认；模板串里的 ${…} 插值不参与（只取静态片段）。
      const staticText = a => {
        if (!a) return '';
        if (a.type === 'Literal' && typeof a.value === 'string') return a.value;
        if (a.type === 'TemplateLiteral') return a.quasis.map(q => q.value.cooked == null ? q.value.raw : q.value.cooked).join('');
        return '';
      };
      const isSoftDelete = n => n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'dbRunAsync'
        && staticText(n.arguments[0]).replace(/\s+/g, '').toLowerCase().includes('removed_at=datetime(');
      if (fns.length === 1) {
        walkScope(fns[0].body, n => {
          if (n.type === 'IfStatement' && normWs(src.slice(n.test.start, n.test.end)) === EXPECTED_TEST) guards.push(n);
          if (isSoftDelete(n)) softDeletes.push(n);
        });
        walkNodes(fns[0].body, n => { if (isSoftDelete(n)) allSoftDeletes.push(n); });
      }
      const fnText = fns.length === 1 ? src.slice(fns[0].body.start, fns[0].body.end) : '';
      const fnBase = fns.length === 1 ? fns[0].body.start : 0;
      let callCount = 0;
      let awaitedCallCount = 0;
      let inlineCopies = 0;
      if (segs.length === 1) {
        // 存在性（直接 await 的调用）：当前作用域；排他性（调用总数、内联账号判断副本）：全深度，嵌套函数 / 立即调用闭包里多一份也算
        walkScope(segs[0].consequent, n => {
          if (n.type === 'AwaitExpression' && n.argument && isFnCall(n.argument)) awaitedCallCount++;
        });
        walkNodes(segs[0].consequent, n => {
          if (isFnCall(n)) callCount++;
          if (n.type === 'IfStatement' && normWs(src.slice(n.test.start, n.test.end)) === EXPECTED_TEST) inlineCopies++;
        });
      }
      return {
        fnCount: fns.length, segCount: segs.length, guardCount: guards.length, callCount, awaitedCallCount, inlineCopies,
        softDeleteCount: softDeletes.length, allSoftDeleteCount: allSoftDeletes.length,
        // 每个软删（全深度）都在资格判断整个 IfStatement 结束之后——不能在 if 体内、不能在判断之前、不能藏在立即调用闭包里
        guardBeforeSoftDelete: guards.length === 1 && softDeletes.length >= 1 && allSoftDeletes.every(d => d.start >= guards[0].end),
        markerBeforeGuard: guards.length === 1 && fnText.indexOf('账号资格前置判定') >= 0 && fnText.indexOf('账号资格前置判定') + fnBase < guards[0].start,
      };
    };
    const real = locateGuard(indexSrc);
    check(`[O0a] index.js 里恰有一个 FunctionDeclaration ${FN_NAME}；引擎 \`if (action === 'return' || action === 'reopen')\` 块恰 1 处，块内（全深度，含嵌套函数 / 立即调用闭包）恰调用该函数 1 次且是直接 await 的调用（当前作用域），块内（全深度）没有账号判断的内联副本`,
      real.fnCount === 1 && real.segCount === 1 && real.callCount === 1 && real.awaitedCallCount === 1 && real.inlineCopies === 0, `函数 ${real.fnCount} 个；引擎块 ${real.segCount} 处；块内调用 ${real.callCount} 次（其中直接 await ${real.awaitedCallCount} 次）；块内内联副本 ${real.inlineCopies} 个`);
    check(`[O0] ${FN_NAME} 函数体内（不含嵌套函数）恰有 1 个真实 IfStatement，其 test 节点源码（归一空白）与期望表达式全等（本函数对齐的锚点；原判断变了本条红，需同步 isOperableAccount）`, real.guardCount === 1, `函数体内真实 IfStatement ${real.guardCount} 个；全文件含该文字 ${indexSrc.split("if (" + EXPECTED_TEST + ") {").length - 1} 次`);
    check(`[O0b] ${FN_NAME} 函数体含「账号资格前置判定」前置注释块，且资格判断整个 IfStatement 的终点不晚于每一个软删 UPDATE（removed_at = datetime( 所在 dbRunAsync 调用，全深度）的起点；当前作用域至少有 1 个软删调用`, real.markerBeforeGuard === true && real.guardBeforeSoftDelete === true, `标记在判断前 ${real.markerBeforeGuard}；软删调用 ${real.softDeleteCount} 个（全深度 ${real.allSoftDeleteCount} 个）；判断在全部软删之前 ${real.guardBeforeSoftDelete}`);
    const rulesSrc = fs.readFileSync(path.join(ROUTES, 'online-fault-rules.js'), 'utf8').replace(/\r\n/g, '\n');
    // isOperableAccount 里的 return 语句：`return !( <test> );`——取其 UnaryExpression('!') 的参数节点源码，与期望表达式（u → user）全等
    const locateRulesReturn = src => {
      const out = [];
      walkNodes(parseSrc(src), n => {
        if (n.type === 'FunctionDeclaration' && n.id && n.id.name === 'isOperableAccount') {
          walkNodes(n.body, m => { if (m.type === 'ReturnStatement' && m.argument && m.argument.type === 'UnaryExpression' && m.argument.operator === '!') out.push(normWs(src.slice(m.argument.argument.start, m.argument.argument.end))); });
        }
      });
      return out;
    };
    const EXPECTED_RULES_TEST = EXPECTED_TEST.replace(/\bu\b/g, 'user');
    const realRet = locateRulesReturn(rulesSrc);
    check('[O0c] 规则模块 isOperableAccount 里 `return !(…)` 的参数节点源码与期望表达式（u → user）全等（取反同形）', realRet.length === 1 && realRet[0] === EXPECTED_RULES_TEST, realRet);
    // codex 639 L-3 内存变异样例：旧判断原文留在注释 / 字符串里，真实条件却删掉 viewer → 判红；对照组：真实条件原文 → 绿
    // 内存样例：一个重建函数（含注释 / 字符串里的旧判断原文 + 一个真实 IfStatement）+ 一个引擎块（默认调用函数 1 次）。
    //   opts：marker=false 去掉「账号资格前置判定」标记；markerAfter=true 把标记挪到真实 IfStatement 之后；
    //   engineBody 覆盖引擎块内容；fnCopies 多声明同名函数份数；inline=true 在引擎块里留内联副本。
    //   修复批 1 追加：guardNested=true 把判断挪进一个从不被调用的内层函数；deleteFirst=true 把软删 UPDATE 放到判断之前；
    //   noDelete=true 函数里没有软删 UPDATE。
    const mkIndexLike = (cond, o = {}) => {
      const marker = o.marker === false ? '' : '    // 账号资格前置判定\n';
      const del = o.noDelete ? '' : "    await dbRunAsync(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE id = ?`, [1]);\n";
      // 修复批 2：iifeDeleteFirst=true 在判断之前用立即调用闭包软删（其后仍有正常的软删）；deleteInGuard=true 把唯一的软删放进判断 if 体内、continue 之前
      const iifeDel = "    (async () => { await dbRunAsync(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE id = ?`, [2]); })();\n";
      const guardStmt = o.guardNested
        ? `    async function dead() {\n      if (${cond}) { return 1; }\n    }\n`
        : (o.deleteInGuard
          ? `    for (const m of [1]) {\n      if (${cond}) {\n${del}        continue;\n      }\n    }\n`
          : `    if (${cond}) { return 1; }\n`);
      // 修复批 1 追加 D：compactDeleteFirst=true 在判断之前用紧凑写法 `removed_at=datetime('now')` 软删（其后仍有标准写法的软删）
      const compactDel = "    await dbRunAsync(`UPDATE sys_issue_dev_assignees SET removed_at=datetime('now') WHERE id = ?`, [3]);\n";
      const tailDel = o.deleteInGuard ? '' : del;
      const notes = `    // if (!u || u.status !== 'active' || u.role === 'viewer') {\n    const note = "if (!u || u.status !== 'active' || u.role === 'viewer') {";\n`;
      const fnBody = `${o.markerAfter ? '' : marker}${notes}${o.iifeDeleteFirst ? iifeDel : ''}${o.compactDeleteFirst ? compactDel : ''}${o.deleteFirst ? del + guardStmt : guardStmt + tailDel}${o.markerAfter ? '    // 账号资格前置判定\n' : ''}`;
      const fn = `async function rebuildDevRosterForNewRoundInTxn(opts){\n${fnBody}}\n`;
      const engine = o.engineBody !== undefined ? o.engineBody : `    const rebuilt = await rebuildDevRosterForNewRoundInTxn({ a: 1 });\n${o.inline ? "    if (!u || u.status !== 'active' || u.role === 'viewer') { return 2; }\n" : ''}`;
      return `${fn.repeat(o.fnCopies || 1)}async function h(action){\n  if (action === 'return' || action === 'reopen') {\n${engine}  }\n}\n`;
    };
    const REAL_COND = "!u || u.status !== 'active' || u.role === 'viewer'";
    check('[O0d] 内存样例：真实条件原文 → 定位到 1 个真实 IfStatement（对照组，绿）', locateGuard(mkIndexLike(REAL_COND)).guardCount === 1 && locateGuard(mkIndexLike("!u ||\n      u.status !== 'active' ||\n      u.role === 'viewer'")).guardCount === 1);
    check('[O0e] 内存样例：注释与字符串里保留旧判断原文、真实条件删掉 viewer → 真实 IfStatement 0 个（判红）', locateGuard(mkIndexLike("!u || u.status !== 'active'")).guardCount === 0 && locateGuard(mkIndexLike("!u || u.status !== 'active' || u.role === 'viewerX'")).guardCount === 0);
    {
      // R2a 新增样例：按函数名定位的各条判红路径，各配一个对照组
      const good = locateGuard(mkIndexLike(REAL_COND));
      check('[O0g] 内存样例（对照组，绿）：函数 1 个、引擎块 1 处、块内调用 1 次且直接 await、无内联副本、标记在判断之前、判断在软删之前', good.fnCount === 1 && good.segCount === 1 && good.callCount === 1 && good.awaitedCallCount === 1 && good.inlineCopies === 0 && good.guardCount === 1 && good.markerBeforeGuard === true && good.softDeleteCount === 1 && good.guardBeforeSoftDelete === true, good);
      const noCall = locateGuard(mkIndexLike(REAL_COND, { engineBody: "    // rebuildDevRosterForNewRoundInTxn({ a: 1 });\n    const s = 'rebuildDevRosterForNewRoundInTxn(x)';\n" }));
      check('[O0h] 内存样例：引擎块里删掉对函数的调用（注释 / 字符串里写函数名不算调用）→ 块内调用 0 次（判红）', noCall.callCount === 0 && noCall.segCount === 1, noCall);
      const twoCalls = locateGuard(mkIndexLike(REAL_COND, { engineBody: "    await rebuildDevRosterForNewRoundInTxn({ a: 1 });\n    await rebuildDevRosterForNewRoundInTxn({ a: 2 });\n" }));
      check('[O0i] 内存样例：引擎块里调用 2 次 → 块内调用 2 次（判红：恰 1 次）', twoCalls.callCount === 2, twoCalls);
      const inline = locateGuard(mkIndexLike(REAL_COND, { inline: true }));
      check('[O0j] 内存样例：引擎块里又留了账号判断的内联副本 → 内联副本 1 个（判红）', inline.inlineCopies === 1 && inline.callCount === 1, inline);
      check('[O0k] 内存样例：重建函数声明两份 → fnCount 2（判红：定位锚点不唯一）；没有这个函数 → fnCount 0 且判断 0 个（判红）',
        locateGuard(mkIndexLike(REAL_COND, { fnCopies: 2 })).fnCount === 2
        && (() => { const r = locateGuard("function h(action){\n  if (action === 'return' || action === 'reopen') {\n    if (!u || u.status !== 'active' || u.role === 'viewer') { return 1; }\n  }\n}\n"); return r.fnCount === 0 && r.guardCount === 0 && r.inlineCopies === 1; })());
      check('[O0l] 内存样例：标记缺失、或标记挪到真实判断之后 → markerBeforeGuard 为 false（判红）', locateGuard(mkIndexLike(REAL_COND, { marker: false })).markerBeforeGuard === false && locateGuard(mkIndexLike(REAL_COND, { markerAfter: true })).markerBeforeGuard === false);
      // 修复批 1（codex 642 L-1 + 预筛 LOW-2）三条反例（各配对照组 [O0g]）
      const nestedGuard = locateGuard(mkIndexLike(REAL_COND, { guardNested: true }));
      check('[O0m] 内存样例（反例 1）：账号判断只存在于一个从不被调用的内层函数里 → 函数体内（不含嵌套函数）真实 IfStatement 0 个（[O0] 判红）、guardBeforeSoftDelete 为 false（[O0b] 判红）', nestedGuard.guardCount === 0 && nestedGuard.guardBeforeSoftDelete === false && nestedGuard.markerBeforeGuard === false, nestedGuard);
      const nestedCall = locateGuard(mkIndexLike(REAL_COND, { engineBody: "    const f = async () => { await rebuildDevRosterForNewRoundInTxn({ a: 1 }); };\n" }));
      const noAwait = locateGuard(mkIndexLike(REAL_COND, { engineBody: "    const rebuilt = rebuildDevRosterForNewRoundInTxn({ a: 1 });\n" }));
      check('[O0n] 内存样例（反例 2）：调用只藏在内层箭头函数里 → 总调用 1 次但当前作用域直接 await 0 次；调用处删掉 await → 调用 1 次、直接 await 0 次（两种都让 [O0a] 判红）',
        nestedCall.callCount === 1 && nestedCall.awaitedCallCount === 0 && noAwait.callCount === 1 && noAwait.awaitedCallCount === 0, { nestedCall, noAwait });
      const deleteFirst = locateGuard(mkIndexLike(REAL_COND, { deleteFirst: true }));
      const noDelete = locateGuard(mkIndexLike(REAL_COND, { noDelete: true }));
      check('[O0o] 内存样例（反例 3）：资格判断挪到软删 UPDATE 之后 → guardBeforeSoftDelete 为 false（[O0b] 判红）；函数里没有软删 UPDATE（无从比较）→ 同样判红',
        deleteFirst.guardCount === 1 && deleteFirst.softDeleteCount === 1 && deleteFirst.guardBeforeSoftDelete === false
        && noDelete.softDeleteCount === 0 && noDelete.guardBeforeSoftDelete === false, { deleteFirst, noDelete });
      // 修复批 2（预筛，主会话裁定）：排他性计数全深度——三条新反例 + [O0b] 的 if 体内软删反例，各对照 [O0g]
      const iifeCall = locateGuard(mkIndexLike(REAL_COND, { engineBody: "    const rebuilt = await rebuildDevRosterForNewRoundInTxn({ a: 1 });\n    (() => { rebuildDevRosterForNewRoundInTxn({ a: 2 }); })();\n" }));
      check('[O0p] 内存样例（反例 4）：引擎块里正常 await 调用 1 次，另在立即调用箭头函数里又调用 1 次 → 总调用 2 次（排他性全深度，[O0a] 判红）；直接 await 的仍是 1 次（存在性按当前作用域）',
        iifeCall.callCount === 2 && iifeCall.awaitedCallCount === 1, iifeCall);
      const iifeInline = locateGuard(mkIndexLike(REAL_COND, { engineBody: "    const rebuilt = await rebuildDevRosterForNewRoundInTxn({ a: 1 });\n    (() => { if (!u || u.status !== 'active' || u.role === 'viewer') { return 2; } })();\n" }));
      check('[O0q] 内存样例（反例 5）：引擎块里在立即调用闭包内留了一份账号判断副本 → 内联副本 1 个（全深度，[O0a] 判红）',
        iifeInline.inlineCopies === 1 && iifeInline.callCount === 1 && iifeInline.awaitedCallCount === 1, iifeInline);
      const iifeDelete = locateGuard(mkIndexLike(REAL_COND, { iifeDeleteFirst: true }));
      check('[O0r] 内存样例（反例 6）：函数里资格判断之前用立即调用闭包软删 → 全深度软删 2 个（当前作用域只数到判断之后那 1 个），guardBeforeSoftDelete 为 false（[O0b] 判红）',
        iifeDelete.guardCount === 1 && iifeDelete.softDeleteCount === 1 && iifeDelete.allSoftDeleteCount === 2 && iifeDelete.guardBeforeSoftDelete === false, iifeDelete);
      const compactDelete = locateGuard(mkIndexLike(REAL_COND, { compactDeleteFirst: true }));
      check('[O0t] 内存样例（反例 8）：资格判断之前用紧凑写法 removed_at=datetime(\'now\') 软删、判断之后保留标准写法 → 软删识别取 dbRunAsync 首参静态文本去空白，认出 2 个，guardBeforeSoftDelete 为 false（[O0b] 判红）；多行折行、大写写法同样认出',
        compactDelete.guardCount === 1 && compactDelete.softDeleteCount === 2 && compactDelete.allSoftDeleteCount === 2 && compactDelete.guardBeforeSoftDelete === false
        && locateGuard(mkIndexLike(REAL_COND).replace("SET removed_at = datetime('now','localtime')", "SET\n        REMOVED_AT   =\n   datetime('now','localtime')")).softDeleteCount === 1
        && locateGuard(mkIndexLike(REAL_COND).replace("dbRunAsync(`UPDATE sys_issue_dev_assignees SET removed_at = datetime('now','localtime') WHERE id = ?`", "dbRunAsync('UPDATE t SET removed_at=datetime(1) WHERE id = ?'")).softDeleteCount === 1, compactDelete);
      const deleteInGuard = locateGuard(mkIndexLike(REAL_COND, { deleteInGuard: true }));
      check('[O0s] 内存样例（反例 7）：软删放进资格判断的 if 体内、continue 之前 → 软删起点晚于判断起点但早于判断终点，guardBeforeSoftDelete 为 false（[O0b] 判红）；对照 [O0g]（软删在整个 if 之后）为 true',
        deleteInGuard.guardCount === 1 && deleteInGuard.softDeleteCount === 1 && deleteInGuard.guardBeforeSoftDelete === false && good.guardBeforeSoftDelete === true, deleteInGuard);
    }
    // R2b 修复批 1 项 8：登记函数必须过主状态守卫——sysPersistOnlineFaultReport 函数体内（当前作用域，跳过嵌套函数）恰 1 处
    //   `onlineFaultGuard('online_fault_report', …)` 调用，且位于改主表状态的条件 UPDATE（`UPDATE sys_issues SET status … WHERE … AND status = ?`）之前。
    //   这条补的是「登记去掉守卫调用」这个变异：flow 里只有 S7（排除）与 C2（取消）会撞守卫，登记路径上的守卫没有用例能单独触发。
    {
      const REPORT_FN = 'sysPersistOnlineFaultReport';
      // R2c 追加（R2b 修复批 2 LOW-1）：守卫调用必须**真执行**——除上面「恰 1 处、在条件 UPDATE 之前」外，这次调用还必须是函数主 try 块语句列表里的
      //   直接 ExpressionStatement（函数体顶层第一个 TryStatement 的 block.body 的直接子语句）。包在 if（可能不执行）/ 嵌套 try-catch（异常被吞，
      //   主状态照样改）/ 循环 / 嵌套块里的不算。主 try = 函数体顶层第一个 TryStatement：登记函数是 `try { await sysBeginImmediate(); … }`，
      //   开始修复函数是 `await sysBeginImmediate(); try { … }`，两种写法都满足；没有顶层 try 的函数直接判红。
      //   R2c 起本函数泛化为 locateStatusGuard(src, fnName, action)，登记函数（O0u）与开始修复函数（O0z）共用同一口径。
      const locateStatusGuard = (src, fnName, action) => {
        const fns = [];
        walkNodes(parseSrc(src), n => { if (n.type === 'FunctionDeclaration' && n.id && n.id.name === fnName) fns.push(n); });
        const guardCalls = [], updates = [];
        let directCount = 0, guardStmtIdx = -1, mainTryBlock = null;
        const isGuardCall = n => !!n && n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'onlineFaultGuard'
          && !!n.arguments[0] && n.arguments[0].type === 'Literal' && n.arguments[0].value === action;
        if (fns.length === 1) {
          const mainTry = fns[0].body.body.find(s => s.type === 'TryStatement') || null;
          if (mainTry) {
            mainTryBlock = mainTry.block.body;
            directCount = mainTryBlock.filter(s => s.type === 'ExpressionStatement' && isGuardCall(s.expression)).length;
            guardStmtIdx = mainTryBlock.findIndex(s => s.type === 'ExpressionStatement' && isGuardCall(s.expression));
          }
          walkScope(fns[0].body, n => {
            if (n.type !== 'CallExpression') return;
            if (isGuardCall(n)) guardCalls.push(n);
            if (n.callee.type === 'Identifier' && n.callee.name === 'dbRunAsync') {
              const a = n.arguments[0];
              const t = !a ? '' : (a.type === 'Literal' && typeof a.value === 'string') ? a.value : a.type === 'TemplateLiteral' ? a.quasis.map(q => q.value.cooked == null ? q.value.raw : q.value.cooked).join('') : '';
              if (/^updatesys_issuessetstatus=/.test(t.replace(/\s+/g, '').toLowerCase()) && /andstatus=\?$/.test(t.replace(/\s+/g, '').toLowerCase())) updates.push(n);
            }
          });
        }
        // R2c 修复批 2（L-3）：主状态 UPDATE 也必须落在**同一个**主 try 块的语句列表里（含在列表的某条直接语句里，如 `const upd = await dbRunAsync(…)`），
        //   且该语句的位置晚于守卫那条直接语句。只比源码先后不够：守卫放进独立的第一个顶层 try（异常被它自己的 catch 吞掉）、主更新放进后面另一个 try 时，
        //   「守卫在主 try 直接语句里 + 在 UPDATE 之前」两条都成立，但守卫拒绝根本拦不住后面的更新。
        const updStmtIdx = (mainTryBlock && updates.length === 1) ? mainTryBlock.findIndex(s => s.start <= updates[0].start && updates[0].end <= s.end) : -1;
        const sameTryOrdered = guardCalls.length === 1 && updates.length === 1 && directCount === 1 && guardStmtIdx >= 0 && updStmtIdx > guardStmtIdx;
        return { fnCount: fns.length, guardCount: guardCalls.length, updateCount: updates.length,
          guardBeforeUpdate: guardCalls.length === 1 && updates.length === 1 && guardCalls[0].end <= updates[0].start,
          directCount, guardInMainTry: guardCalls.length === 1 && directCount === 1, guardStmtIdx, updStmtIdx, sameTryOrdered };
      };
      const locateReportGuard = src => locateStatusGuard(src, REPORT_FN, 'online_fault_report');
      const realRep = locateReportGuard(indexSrc);
      check(`[O0u] index.js 里恰有一个 FunctionDeclaration ${REPORT_FN}；函数体内（当前作用域）恰 1 处 onlineFaultGuard('online_fault_report', …) 调用、恰 1 处主状态条件 UPDATE，守卫调用在 UPDATE 之前，且该调用是函数主 try 块语句列表里的直接 ExpressionStatement（真执行：不在 if / 嵌套 try / 循环 / 嵌套块里）`,
        realRep.fnCount === 1 && realRep.guardCount === 1 && realRep.updateCount === 1 && realRep.guardBeforeUpdate === true && realRep.guardInMainTry === true && realRep.sameTryOrdered === true, realRep);
      const UPD = "  await dbRunAsync(`UPDATE sys_issues SET status = ?, updated_at = datetime('now','localtime') WHERE id = ? AND status = ?`, [1, 2, 3]);\n";
      const GRD = "  onlineFaultGuard('online_fault_report', row.type, A, B, analysis);\n";
      // R2c：样例函数体统一包进一层主 try（与真实函数同形）；wrap 仍是 try 块内的尾部附加语句
      const mkRep = (pre, post, wrap) => `async function ${REPORT_FN}(a){\n  try {\n${pre || ''}${UPD}${post || ''}${wrap || ''}  } catch (e) { throw e; }\n}\n`;
      const repGood = locateReportGuard(mkRep(GRD));
      const repNone = locateReportGuard(mkRep(''));
      const repAfter = locateReportGuard(mkRep('', GRD));
      const repNested = locateReportGuard(mkRep('', '', `  const later = () => { ${GRD} };\n`));
      const repNestedBefore = locateReportGuard(`async function ${REPORT_FN}(a){\n  try {\n  const f = () => { ${GRD} };\n${UPD}  } catch (e) { throw e; }\n}\n`);
      const repTwice = locateReportGuard(mkRep(GRD + GRD));
      const repWrongAction = locateReportGuard(mkRep("  onlineFaultGuard('online_fault_cancel', row.type, A, B, analysis);\n"));
      const repComment = locateReportGuard(mkRep("  // onlineFaultGuard('online_fault_report', row.type, A, B, analysis);\n  const s = \"onlineFaultGuard('online_fault_report')\";\n"));
      check('[O0v] 内存样例（对照组，绿）：守卫在条件 UPDATE 之前、且是主 try 块里的直接语句 → 判通过', repGood.fnCount === 1 && repGood.guardCount === 1 && repGood.updateCount === 1 && repGood.guardBeforeUpdate === true && repGood.guardInMainTry === true && repGood.sameTryOrdered === true, repGood);
      check('[O0w] 内存样例（反例）：登记函数里没有守卫调用 / 守卫挪到 UPDATE 之后 / 守卫只在内层箭头函数里（之后或之前）→ 都判红',
        repNone.guardCount === 0 && repNone.guardBeforeUpdate === false
        && repAfter.guardCount === 1 && repAfter.guardBeforeUpdate === false
        && repNested.guardCount === 0 && repNested.guardBeforeUpdate === false
        && repNestedBefore.guardCount === 0 && repNestedBefore.guardBeforeUpdate === false, { repNone, repAfter, repNested, repNestedBefore });
      check('[O0x] 内存样例（反例）：守卫调用 2 次 → 判红（恰 1 次）；调用的是别的动作名（online_fault_cancel）→ 判红；注释 / 字符串里写守卫调用不算 → 判红',
        repTwice.guardCount === 2 && repTwice.guardBeforeUpdate === false
        && repWrongAction.guardCount === 0 && repWrongAction.guardBeforeUpdate === false
        && repComment.guardCount === 0 && repComment.guardBeforeUpdate === false, { repTwice, repWrongAction, repComment });
      // R2c（R2b 修复批 2 LOW-1）：守卫调用在源码顺序上「在 UPDATE 之前」、数量也是 1，但并不真执行 → 判红（guardInMainTry 为 false）
      const repSwallowed = locateReportGuard(mkRep("  try { onlineFaultGuard('online_fault_report', row.type, A, B, analysis); } catch (_) {}\n"));
      const repIfFalse = locateReportGuard(mkRep("  if (false) onlineFaultGuard('online_fault_report', row.type, A, B, analysis);\n"));
      const repInLoop = locateReportGuard(mkRep("  for (const _ of []) { onlineFaultGuard('online_fault_report', row.type, A, B, analysis); }\n"));
      const repInBlock = locateReportGuard(mkRep("  { onlineFaultGuard('online_fault_report', row.type, A, B, analysis); }\n"));
      const repNoTry = locateReportGuard(`async function ${REPORT_FN}(a){\n${GRD}${UPD}}\n`);
      check('[O0y] 内存样例（反例，LOW-1）：守卫调用写成 `try { … } catch (_) {}`（异常被吞）/ `if (false) …`（不执行）/ 循环体里 / 裸嵌套块里 / 函数根本没有主 try → 都是「恰 1 次、在 UPDATE 之前」却不是主 try 块里的直接语句，guardInMainTry 为 false（判红）；对照 [O0v] 为 true',
        [repSwallowed, repIfFalse, repInLoop, repInBlock].every(r => r.guardCount === 1 && r.guardBeforeUpdate === true && r.directCount === 0 && r.guardInMainTry === false)
        && repNoTry.guardCount === 1 && repNoTry.guardBeforeUpdate === true && repNoTry.directCount === 0 && repNoTry.guardInMainTry === false
        && repGood.guardInMainTry === true, { repSwallowed, repIfFalse, repInLoop, repInBlock, repNoTry });
      // 开始修复专用事务（sysStartOnlineFaultFix）：同口径——恰 1 处 onlineFaultGuard('online_fault_fix', …)、恰 1 处主状态条件 UPDATE、守卫在前、且是主 try 块里的直接语句
      const START_FN = 'sysStartOnlineFaultFix';
      const realStart = locateStatusGuard(indexSrc, START_FN, 'online_fault_fix');
      check(`[O0z] index.js 里恰有一个 FunctionDeclaration ${START_FN}；函数体内（当前作用域）恰 1 处 onlineFaultGuard('online_fault_fix', …) 调用、恰 1 处主状态条件 UPDATE，守卫调用在 UPDATE 之前，且是函数主 try 块语句列表里的直接 ExpressionStatement`,
        realStart.fnCount === 1 && realStart.guardCount === 1 && realStart.updateCount === 1 && realStart.guardBeforeUpdate === true && realStart.guardInMainTry === true && realStart.sameTryOrdered === true, realStart);
      // 样例：开始修复函数的形状（`await sysBeginImmediate(); try { … }`，主 UPDATE 带 ${…} 插值的模板串——只取静态片段）
      const mkStart = (body, tryWrap = true) => `async function ${START_FN}(a){\n  await sysBeginImmediate();\n${tryWrap ? '  try {\n' : ''}${body}${tryWrap ? '  } catch (e) { throw e; }\n' : ''}}\n`;
      const STARTUPD = "  await dbRunAsync(`UPDATE sys_issues SET status = ?, fault_fix_count = fault_fix_count + 1, ${X.join(', ')}, updated_at = datetime('now','localtime') WHERE id = ? AND status = ?`, [1, 2, 3]);\n";
      const STARTGRD = "  onlineFaultGuard('online_fault_fix', row.type, A, B, analysis);\n";
      const startGood = locateStatusGuard(mkStart(STARTGRD + STARTUPD), START_FN, 'online_fault_fix');
      const startSwallowed = locateStatusGuard(mkStart("  try { onlineFaultGuard('online_fault_fix', row.type, A, B, analysis); } catch (_) {}\n" + STARTUPD), START_FN, 'online_fault_fix');
      const startIf = locateStatusGuard(mkStart("  if (false) onlineFaultGuard('online_fault_fix', row.type, A, B, analysis);\n" + STARTUPD), START_FN, 'online_fault_fix');
      const startNone = locateStatusGuard(mkStart(STARTUPD), START_FN, 'online_fault_fix');
      const startAfter = locateStatusGuard(mkStart(STARTUPD + STARTGRD), START_FN, 'online_fault_fix');
      const startNoTry = locateStatusGuard(mkStart(STARTGRD + STARTUPD, false), START_FN, 'online_fault_fix');
      check('[O0za] 内存样例（开始修复守卫）：对照组（守卫在主 try 块直接语句、在带插值的主 UPDATE 之前）绿；反例——守卫被 try/catch 吞 / `if (false)` / 完全没有 / 挪到 UPDATE 之后 / 没有主 try → 都判红',
        startGood.guardCount === 1 && startGood.updateCount === 1 && startGood.guardBeforeUpdate === true && startGood.guardInMainTry === true
        && startSwallowed.guardInMainTry === false && startIf.guardInMainTry === false
        && startNone.guardCount === 0 && startNone.guardInMainTry === false
        && startAfter.guardCount === 1 && startAfter.guardBeforeUpdate === false
        && startNoTry.guardInMainTry === false
        && startGood.sameTryOrdered === true, { startGood, startSwallowed, startIf, startNone, startAfter, startNoTry });
      // R2c 修复批 2（L-3）：守卫与主状态 UPDATE 必须在**同一个**主 try 块的语句列表里、守卫在前。反例：守卫单独包进第一个顶层 try（catch 吞异常），
      //   主更新放进后面另一个 try / 放在 try 之外 → 「守卫是主 try 直接语句、源码上在 UPDATE 之前」都成立，但 sameTryOrdered 为 false（判红）
      const startTwoTries = locateStatusGuard(`async function ${START_FN}(a){\n  await sysBeginImmediate();\n  try {\n${STARTGRD}  } catch (_) { /* 吞掉守卫拒绝 */ }\n  try {\n${STARTUPD}  } catch (e) { throw e; }\n}\n`, START_FN, 'online_fault_fix');
      const startUpdOutside = locateStatusGuard(`async function ${START_FN}(a){\n  await sysBeginImmediate();\n  try {\n${STARTGRD}  } catch (_) { /* 吞掉守卫拒绝 */ }\n${STARTUPD}}\n`, START_FN, 'online_fault_fix');
      const startUpdNestedStmt = locateStatusGuard(mkStart(STARTGRD + '  if (x) {\n' + STARTUPD + '  }\n'), START_FN, 'online_fault_fix');   // 对照：UPDATE 在主 try 的某条直接语句里（if 体内）仍算同一块
      check('[O0zb] 内存样例（L-3 反例）：守卫在独立的第一个顶层 try 里（异常被吞）、主更新在后面另一个 try 里 / 在 try 之外 → 守卫仍是「主 try 直接语句且在 UPDATE 之前」，但 sameTryOrdered 为 false（判红）；对照：主更新在主 try 的 if 体内（同一语句列表的某条直接语句里）→ true，对照组 startGood 为 true',
        [startTwoTries, startUpdOutside].every(r => r.guardCount === 1 && r.updateCount === 1 && r.guardBeforeUpdate === true && r.guardInMainTry === true && r.sameTryOrdered === false)
        && startUpdNestedStmt.sameTryOrdered === true && startGood.sameTryOrdered === true && startAfter.sameTryOrdered === false, { startTwoTries, startUpdOutside, startUpdNestedStmt, startAfter });
    }
    // R2c（R2b 修复批 2 MED-1，主会话裁定用硬门）：重建函数体内（全深度，含嵌套函数 / 立即调用闭包）每一个 `dbRunAsync` 的第一个参数都必须是**纯静态字面量**
    //   （字符串字面量，或没有任何插值表达式的模板串）；SQL 先赋给变量再传入、字面量拼接、带 ${…} 的模板串、把 dbRunAsync 赋给别名 / 用 .call 调用（引用不是直接调用）
    //   一律判红。原因：上面 [O0b] 靠「取首参静态文本去空白小写、含 removed_at=datetime(」识别软删，首参只要不是纯字面量（拼接 / 变量）就识别不到，
    //   软删可以绕过「先判断后软删」检查；硬门把绕过口径整个堵死，不再靠识别逻辑越写越聪明。覆盖两个函数：rebuildDevRosterForNewRoundInTxn（return / reopen 与分发）
    //   和 R2c 新增的 rebuildDevRosterForOnlineFaultFixInTxn（online_fault_fix 的逐人处理）。
    {
      const locateRunCalls = (src, fnName) => {
        const fns = [];
        walkNodes(parseSrc(src), n => { if (n.type === 'FunctionDeclaration' && n.id && n.id.name === fnName) fns.push(n); });
        const out = { fnCount: fns.length, runCalls: 0, dynamic: [] };
        const isPureStatic = a => !!a && ((a.type === 'Literal' && typeof a.value === 'string') || (a.type === 'TemplateLiteral' && a.expressions.length === 0));
        const visit = (n, parent) => {
          if (!n || typeof n.type !== 'string') return;
          if (n.type === 'Identifier' && n.name === 'dbRunAsync') {
            if (parent && parent.type === 'CallExpression' && parent.callee === n) {
              out.runCalls++;
              if (!isPureStatic(parent.arguments[0])) out.dynamic.push(`@${parent.start} 首参不是纯静态字面量（${parent.arguments[0] ? parent.arguments[0].type : '缺失'}）`);
            } else {
              out.dynamic.push(`@${n.start} 引用 dbRunAsync 但不是直接调用（别名 / .call / 作值传递）`);
            }
          }
          for (const k of Object.keys(n)) {
            const v = n[k];
            if (Array.isArray(v)) v.forEach(x => visit(x, n)); else if (v && typeof v.type === 'string') visit(v, n);
          }
        };
        if (fns.length === 1) visit(fns[0].body, fns[0]);
        return out;
      };
      const FIX_FN = 'rebuildDevRosterForOnlineFaultFixInTxn';
      for (const name of [FN_NAME, FIX_FN]) {
        const real = locateRunCalls(indexSrc, name);
        check(`[O0aa] index.js 里恰有一个 FunctionDeclaration ${name}；函数体内（全深度）至少有 1 次 dbRunAsync 调用，且每一次的首参都是纯静态字面量（字符串字面量 / 无插值模板串），没有别名 / .call / 作值传递的引用`,
          real.fnCount === 1 && real.runCalls >= 1 && real.dynamic.length === 0, real);
      }
      const mkRun = body => `async function ${FN_NAME}(opts){\n${body}}\n`;
      const okStatic = locateRunCalls(mkRun("  await dbRunAsync(`UPDATE t SET removed_at = datetime('now') WHERE id = ?`, [1]);\n  await dbRunAsync('INSERT INTO t (a) VALUES (?)', [2]);\n"), FN_NAME);
      const concat = locateRunCalls(mkRun("  await dbRunAsync('UPDATE t SET removed_at = datetime(\\'now\\') ' + 'WHERE id = ?', [1]);\n"), FN_NAME);
      const viaVar = locateRunCalls(mkRun("  const sql = \"UPDATE t SET removed_at = datetime('now') WHERE id = ?\";\n  await dbRunAsync(sql, [1]);\n"), FN_NAME);
      const interp = locateRunCalls(mkRun("  await dbRunAsync(`UPDATE t SET ${col} = datetime('now') WHERE id = ?`, [1]);\n"), FN_NAME);
      const alias = locateRunCalls(mkRun("  const run = dbRunAsync;\n  await run('UPDATE t SET removed_at = datetime(\\'now\\')', []);\n"), FN_NAME);
      const viaCall = locateRunCalls(mkRun("  await dbRunAsync.call(null, 'UPDATE t SET a = 1', []);\n"), FN_NAME);
      const inClosure = locateRunCalls(mkRun("  (async () => { await dbRunAsync(sqlText, [1]); })();\n"), FN_NAME);
      const noArg = locateRunCalls(mkRun("  await dbRunAsync();\n"), FN_NAME);
      check('[O0ab] 内存样例（对照组，绿）：字符串字面量 / 无插值模板串各一个 → 2 次调用、0 个动态', okStatic.runCalls === 2 && okStatic.dynamic.length === 0, okStatic);
      check('[O0ac] 内存样例（反例，MED-1）：字面量拼接 `\'… \' + \'…\'` / SQL 先赋给变量再传入 / 带 ${…} 的模板串 / 别名 / .call 引用 / 嵌套闭包里的变量首参 / 无首参 → 各判红（dynamic 非空）',
        [concat, viaVar, interp, alias, viaCall, inClosure, noArg].every(r => r.dynamic.length >= 1)
        && concat.dynamic.length === 1 && viaVar.dynamic.length === 1 && interp.dynamic.length === 1 && inClosure.dynamic.length === 1 && noArg.dynamic.length === 1, { concat, viaVar, interp, alias, viaCall, inClosure, noArg });
      // 现场重演：资格判断之前用字面量拼接软删——旧的软删识别（首参静态文本）看不见这一条，[O0b] 仍然判绿；硬门把它抓出来
      const sneak = mkIndexLike(REAL_COND).replace('async function rebuildDevRosterForNewRoundInTxn(opts){\n',
        "async function rebuildDevRosterForNewRoundInTxn(opts){\n    await dbRunAsync('UPDATE sys_issue_dev_assignees SET removed_at = datetime(\\'now\\') ' + 'WHERE id = ?', [9]);\n");
      const sneakOld = locateGuard(sneak);
      const sneakGate = locateRunCalls(sneak, FN_NAME);
      check('[O0ad] 内存样例（MED-1 现场重演）：资格判断之前用字面量拼接软删 → 旧的软删识别看不到它（[O0b] 的 guardBeforeSoftDelete 仍为 true，即绕过成立），硬门抓到 1 个动态首参（判红）',
        sneakOld.guardBeforeSoftDelete === true && sneakOld.softDeleteCount === 1 && sneakGate.dynamic.length === 1, { sneakOld, sneakGate });
    }
    const mkRulesLike = body => `function isOperableAccount(user) {\n  // return !(!user || user.status !== 'active' || user.role === 'viewer');\n  ${body}\n}\n`;
    check('[O0f] 内存样例：规则模块注释里留着原文、真实 return 删掉 viewer → 与期望不等（判红）；真实原文 → 全等（对照组）',
      locateRulesReturn(mkRulesLike("return !(!user || user.status !== 'active');"))[0] !== EXPECTED_RULES_TEST
      && locateRulesReturn(mkRulesLike("return !(!user || user.status !== 'active' || user.role === 'viewer');"))[0] === EXPECTED_RULES_TEST);
  }
  const goodM = mem(1, 10, 'no_code');
  const goodU = usr(10);
  check('[O1] 全满足 → 可操作', R.isOperableDev(goodM, goodU) === true);
  check('[O2] 已软删（removed_at 非空）→ 否', R.isOperableDev(mem(1, 10, 'no_code', '2026-12-12 10:00:00'), goodU) === false);
  check('[O2b] removed_at 缺键（漏投影该列）→ 抛 TypeError（预筛 L-1：旧口径「按不在册」改为形状检查抛错，与重建计划一致）', throwsType(() => R.isOperableDev({ id: 1, user_id: 10, dev_status: 'no_code' }, goodU)));
  check('[O3] excused → 否', R.isOperableDev(mem(1, 10, 'excused'), goodU) === false);
  check('[O4] 账号不存在（null / undefined）→ 否', R.isOperableDev(goodM, null) === false && R.isOperableDev(goodM, undefined) === false);
  check('[O5] 账号停用（status ≠ active）→ 否', R.isOperableDev(goodM, usr(10, 'disabled')) === false && R.isOperableDev(goodM, usr(10, 'inactive')) === false && R.isOperableDev(goodM, usr(10, '')) === false);
  check('[O5b] status 为 null → 否；status 缺键 → 抛 TypeError（形状检查）', R.isOperableDev(goodM, { id: 10, status: null, role: 'developer' }) === false && throwsType(() => R.isOperableDev(goodM, { id: 10, role: 'developer' })));
  check('[O6] role = viewer → 否', R.isOperableDev(goodM, usr(10, 'active', 'viewer')) === false);
  check('[O7] member 为 null / undefined → 否', R.isOperableDev(null, goodU) === false && R.isOperableDev(undefined, goodU) === false);
  check('[O8] role 大小写不归一：Viewer / VIEWER 不是 viewer → 可操作（与现行代码 `u.role === \'viewer\'` 同语义）', R.isOperableDev(goodM, usr(10, 'active', 'Viewer')) === true && R.isOperableDev(goodM, usr(10, 'active', 'VIEWER')) === true);
  check('[O9] role 空值（null / undefined 值 / 空串）不是 viewer → 可操作；admin / developer 可操作', [
    { id: 10, status: 'active', role: null }, { id: 10, status: 'active', role: undefined }, { id: 10, status: 'active', role: '' },
    { id: 10, status: 'active', role: 'admin' }, { id: 10, status: 'active', role: 'developer' },
  ].every(u => R.isOperableDev(goodM, u) === true));
  check('[O9b] role 缺键（漏投影该列）→ 抛 TypeError，不当作「非 viewer 可操作」', throwsType(() => R.isOperableDev(goodM, { id: 10, status: 'active' })) && throwsType(() => R.isOperableAccount({ status: 'active' })));
  check('[O10] 返回值是严格布尔', typeof R.isOperableDev(goodM, goodU) === 'boolean' && typeof R.isOperableDev(null, null) === 'boolean' && typeof R.isOperableAccount(null) === 'boolean' && typeof R.isOperableAccount(goodU) === 'boolean');
  {
    // isOperableAccount 对照现行代码：status × role 全组合（含空值、大小写、缺键）
    const statuses = ['active', 'disabled', 'Active', '', null, undefined];
    const roles = ['viewer', 'Viewer', 'admin', 'developer', '', null, undefined];
    const diffs = [];
    for (const status of statuses) for (const role of roles) {
      const u = { id: 1, status, role };
      if (R.isOperableAccount(u) !== !legacyInoperable(u)) diffs.push(`${status}|${role}`);
    }
    for (const u of [null, undefined]) if (R.isOperableAccount(u) !== !legacyInoperable(u)) diffs.push(`falsy:${String(u)}`);
    check(`[O11] isOperableAccount 与现行重开段口径在 ${statuses.length * roles.length + 2} 个组合上完全一致（用户行带齐 status / role 键时）`, diffs.length === 0, diffs);
    check('[O11b] 用户行不是对象（0 / 空串 / 数组 / 字符串）→ 抛 TypeError（旧口径按「账号不存在」放过，现形状检查先抛）', [0, '', [], 'x'].every(u => throwsType(() => R.isOperableAccount(u))));
  }
  {
    // isOperableDev 对照独立公式：removed × dev_status × 账号
    const diffs = [];
    for (const removed of [null, '2026-12-12 10:00:00']) for (const ds of ['pending', 'code_submitted', 'no_code', 'excused']) {
      for (const u of [usr(10), usr(10, 'disabled'), usr(10, 'active', 'viewer'), null]) {
        const expected = removed === null && ds !== 'excused' && !!u && u.status === 'active' && u.role !== 'viewer';
        if (R.isOperableDev(mem(1, 10, ds, removed), u) !== expected) diffs.push(`${removed}|${ds}|${u && u.status}/${u && u.role}`);
      }
    }
    check('[O12] isOperableDev 与独立写出的五条件公式在 32 个组合上完全一致', diffs.length === 0, diffs);
  }
  {
    const members = [mem(1, 10, 'no_code'), mem(2, 11, 'excused'), mem(3, 12, 'no_code'), mem(4, 13, 'no_code', '2026-12-12 10:00:00'), mem(5, 14, 'no_code'), mem(6, 10, 'no_code', '2026-12-01 10:00:00')];
    const users = [usr(10), usr(11), usr(12, 'disabled'), usr(13), usr(14, 'active', 'viewer')];
    check('[O13] listOperableUserIds：只留在册 ∧ 非 excused ∧ 账号可操作（excused / 停用 / 已软删 / viewer 全排除）', deepEq(R.listOperableUserIds(members, users), [10]), R.listOperableUserIds(members, users));
    check('[O14] listOperableUserIds 接受 Map 且结果一致', deepEq(R.listOperableUserIds(members, new Map(users.map(u => [u.id, u]))), [10]));
    check('[O15] listOperableUserIds：账号缺失的成员不进集合；users 里 id 重复 → 抛错', deepEq(R.listOperableUserIds([mem(1, 99, 'no_code')], users), []) && throwsAny(() => R.listOperableUserIds(members, [usr(10), usr(10)])));
    // codex 639 M-1：Map 路径校验键类型与键 = 行 id；真正查无账号（Map 里没有该键）语义不变
    const planArgsFor = usersArg => ({ members: [mem(1, 2, 'no_code')], users: usersArg, statements: [], triggerUserId: 99, faultSeq: 1, faultId: FID });
    check('[O16] Map 字符串键 \'2\'（成员 user_id=2）→ listOperableUserIds 与 planOnlineFaultRebuild 都抛 TypeError，不当成「账号不存在」静默跳过',
      throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([['2', usr(2)]]))) && throwsType(() => R.planOnlineFaultRebuild(planArgsFor(new Map([['2', usr(2)]])))));
    check('[O17] Map 键与用户行 id 不一致（键 2 → 行 id=3）→ 两处都抛 TypeError，不把 3 号账号的状态套给 2 号',
      throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([[2, usr(3)]]))) && throwsType(() => R.planOnlineFaultRebuild(planArgsFor(new Map([[2, usr(3)]])))));
    check('[O17b] Map 键为 0 / 负数 / 小数 / null 也抛 TypeError', [0, -1, 1.5, null].every(k => throwsType(() => R.listOperableUserIds([], new Map([[k, usr(2)]])))));
    // 预筛 MED-1：用户行**不带 id 键**时，键与行 id 比对那一支不触发，抛错只能来自「键必须是正整数」这一条——
    //   单删该校验时上面带 id 的样例仍会被「键与行 id 不一致」那条接住而假绿，所以这里单独判别，并核消息。
    const NO_ID_ROW = { status: 'active', role: 'developer' };
    const KEY_RE = /键必须是正整数/;
    check('[O16b] 用户行不带 id 键、Map 字符串键 \'2\' → listOperableUserIds 与 planOnlineFaultRebuild 各抛 TypeError 且消息是「键必须是正整数」',
      throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([['2', NO_ID_ROW]])), TypeError, KEY_RE)
      && throwsType(() => R.planOnlineFaultRebuild(planArgsFor(new Map([['2', NO_ID_ROW]]))), TypeError, KEY_RE));
    check('[O17c] 用户行不带 id 键、Map 键为 0 / -1 / 1.5 / null → 两处各抛 TypeError 且消息是「键必须是正整数」',
      [0, -1, 1.5, null].every(k => throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([[k, NO_ID_ROW]])), TypeError, KEY_RE)
        && throwsType(() => R.planOnlineFaultRebuild(planArgsFor(new Map([[k, NO_ID_ROW]]))), TypeError, KEY_RE)));
    check('[O17d] 对照：键与行 id 不一致的消息是「不一致」而非「键必须是正整数」（两条校验消息可区分）', throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([[2, usr(3)]])), TypeError, /不一致/));
    // codex 640 L-1：成员数组含空行 → listOperableUserIds 抛 TypeError（与重建计划口径一致）；isOperableDev 单独调用接受空成员的契约不变
    check('[O19] 成员数组含 null / undefined 行 → listOperableUserIds 抛 TypeError（含「成员行」消息）；isOperableDev(null) 仍返回 false（契约不变）',
      throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code'), null], [usr(2)]), TypeError, /成员行/)
      && throwsType(() => R.listOperableUserIds([undefined], [usr(2)]), TypeError, /成员行/)
      && throwsType(() => R.listOperableUserIds([null, mem(1, 2, 'no_code')], new Map([[2, usr(2)]])), TypeError, /成员行/)
      && R.isOperableDev(null, usr(2)) === false && R.isOperableDev(undefined, null) === false);
    check('[O18] 对照：Map 键为正整数且行 id 一致 → 正常；行不带 id 键 → 允许；Map 里没有该成员的键 → 账号不存在，不抛、结果为空 / 规则 2',
      deepEq(R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([[2, usr(2)]])), [2])
      && deepEq(R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([[2, { status: 'active', role: 'developer' }]])), [2])
      && deepEq(R.listOperableUserIds([mem(1, 2, 'no_code')], new Map([[5, usr(5)]])), [])
      && R.planOnlineFaultRebuild(planArgsFor(new Map([[5, usr(5)]]))).dispositions[0].rule === 2
      && R.planOnlineFaultRebuild(planArgsFor(new Map([[2, usr(2)]]))).dispositions[0].rule === 5);
    check('[O18b] 数组路径口径一致：id 不是正整数（字符串 \'2\'）的行抛 TypeError', throwsType(() => R.listOperableUserIds([mem(1, 2, 'no_code')], [{ id: '2', status: 'active', role: 'developer' }])));
  }

  // ══════════════ [A] 自动排除 ══════════════
  check('[A1] 可操作集合为空 → false（即使有人表态）', R.shouldAutoExclude({ operableUserIds: [], activeStatementUserIds: [] }) === false && R.shouldAutoExclude({ operableUserIds: [], activeStatementUserIds: [1, 2] }) === false);
  check('[A2] 每个可操作的人都有未撤回表态 → true', R.shouldAutoExclude({ operableUserIds: [1, 2, 3], activeStatementUserIds: [3, 2, 1] }) === true);
  check('[A3] 缺一人 → false', R.shouldAutoExclude({ operableUserIds: [1, 2, 3], activeStatementUserIds: [1, 2] }) === false && R.shouldAutoExclude({ operableUserIds: [1], activeStatementUserIds: [] }) === false);
  check('[A4] 多出的表态人（账号已不可操作的人也表过态）不影响结果', R.shouldAutoExclude({ operableUserIds: [1, 2], activeStatementUserIds: [1, 2, 9] }) === true);
  check('[A5] 入参可以是 Set', R.shouldAutoExclude({ operableUserIds: new Set([1, 2]), activeStatementUserIds: new Set([2, 1]) }) === true && R.shouldAutoExclude({ operableUserIds: new Set([1, 2]), activeStatementUserIds: new Set([1]) }) === false);
  check('[A6] 单人场景：一人可操作且已表态 → true', R.shouldAutoExclude({ operableUserIds: [7], activeStatementUserIds: [7] }) === true);
  check('[A7] 入参缺失 / 类型不对 → 抛 TypeError（不静默返回 false）', throwsType(() => R.shouldAutoExclude()) && throwsType(() => R.shouldAutoExclude({ operableUserIds: [1] })) && throwsType(() => R.shouldAutoExclude({ operableUserIds: 'ab', activeStatementUserIds: [1] })) && throwsType(() => R.shouldAutoExclude({ operableUserIds: [1], activeStatementUserIds: null })));
  {
    const statements = [stmt(1, 1), stmt(2, 2, '说明', '2026-12-12 12:00:00'), stmt(3, 3, 'x', undefined), stmt(4, 1)];
    statements[2].withdrawn_at = undefined;   // 键在、值为 undefined：不是 null → 不算未撤回
    check('[A8] activeStatementUserIds：已撤回（withdrawn_at 非空）与值为 undefined 都不算，重复 user 去重', deepEq(R.activeStatementUserIds(statements, FID), [1]), R.activeStatementUserIds(statements, FID));
    check('[A9] 表态已撤回不算：可操作 [1, 2]，2 的表态已撤回 → false；撤回后重新表态才 true',
      R.shouldAutoExclude({ operableUserIds: [1, 2], activeStatementUserIds: R.activeStatementUserIds([stmt(1, 1), stmt(2, 2, '说明', '2026-12-12 12:00:00')], FID) }) === false
      && R.shouldAutoExclude({ operableUserIds: [1, 2], activeStatementUserIds: R.activeStatementUserIds([stmt(1, 1), stmt(2, 2)], FID) }) === true);
  }
  {
    // 端到端：花名册 + 账号 + 表态 → 自动排除判定。不可操作的人有没有表态都不影响
    const users = [usr(1), usr(2), usr(3, 'disabled'), usr(4, 'active', 'viewer')];
    const members = [mem(1, 1, 'no_code'), mem(2, 2, 'no_code'), mem(3, 3, 'no_code'), mem(4, 4, 'no_code'), mem(5, 5, 'excused')];
    const decide = statements => R.shouldAutoExclude({ operableUserIds: R.listOperableUserIds(members, users), activeStatementUserIds: R.activeStatementUserIds(statements, FID) });
    check('[A10] 端到端：可操作的 1、2 都表态，停用的 3 / viewer 4 / excused 5 没表态 → true', decide([stmt(1, 1), stmt(2, 2)]) === true);
    check('[A11] 端到端：停用的 3 与 viewer 4 表过态也不改变结果（仍 true）；只有 1 表态 → false', decide([stmt(1, 1), stmt(2, 2), stmt(3, 3), stmt(4, 4)]) === true && decide([stmt(1, 1), stmt(3, 3), stmt(4, 4)]) === false);
    check('[A12] 端到端：可操作的人全被停用（集合为空）→ false，哪怕他们都表过态', R.shouldAutoExclude({ operableUserIds: R.listOperableUserIds([mem(1, 3, 'no_code'), mem(2, 4, 'no_code')], users), activeStatementUserIds: R.activeStatementUserIds([stmt(1, 3), stmt(2, 4)], FID) }) === false);
  }

  // ══════════════ [P] 重建计划 ══════════════
  const baseArgs = (over = {}) => ({ members: [], users: [], statements: [], triggerUserId: 3, faultSeq: 2, faultId: FID, ...over });
  const planOf = over => R.planOnlineFaultRebuild(baseArgs(over));
  const dispOf = (plan, userId) => plan.dispositions.find(d => d.userId === userId);
  {
    // 五行各一例（一张单同时含五类成员 + 一条软删历史行）
    const users = [usr(1), usr(2, 'disabled'), usr(3), usr(4), usr(5), usr(6)];
    const members = [
      mem(11, 1, 'excused'),                      // 规则 1
      mem(12, 2, 'no_code'),                      // 规则 2（账号停用）
      mem(13, 3, 'code_submitted'),               // 规则 3（触发人）
      mem(14, 4, 'no_code'),                      // 规则 4（有未撤回表态）
      mem(15, 5, 'code_submitted'),               // 规则 5
      mem(16, 6, 'no_code', '2026-12-01 10:00:00'), // 软删历史行：不出现在输出
    ];
    const statements = [stmt(101, 3, '我先说不是我'), stmt(102, 4, '不是我这块'), stmt(103, 2, '停用的人也表过态')];
    const plan = planOf({ members, users, statements, triggerUserId: 3, faultSeq: 2 });
    check('[P1] 计划成功且是普通开始修复（zeroPerson=false，无新开发）', plan.ok === true && plan.zeroPerson === false && deepEq(plan.newAssignees, []) && plan.faultSeq === 2 && plan.triggerUserId === 3, plan);
    check('[P2] 软删历史行不出现在输出；其余 5 人按花名册顺序各一条', plan.dispositions.length === 5 && deepEq(plan.dispositions.map(d => d.memberId), [11, 12, 13, 14, 15]), plan.dispositions);
    check('[P3] 规则 1：excused 成员不动', deepEq(dispOf(plan, 1), { memberId: 11, userId: 1, rule: 1, action: 'keep_excused', withdrawStatementIds: [], noCodeReason: null }), dispOf(plan, 1));
    check('[P4] 规则 2：账号停用的成员跳过，其表态不撤回、不改写', deepEq(dispOf(plan, 2), { memberId: 12, userId: 2, rule: 2, action: 'skip_inoperable', withdrawStatementIds: [], noCodeReason: null }), dispOf(plan, 2));
    check('[P5] 规则 3：触发人重建 pending 并撤回其本轮表态 101', deepEq(dispOf(plan, 3), { memberId: 13, userId: 3, rule: 3, action: 'rebuild_pending', withdrawStatementIds: [101], noCodeReason: null }), dispOf(plan, 3));
    check('[P6] 规则 4：有未撤回表态的其他人重建 no_code，原因 =「线上异常第2轮表态：不是我这块」', deepEq(dispOf(plan, 4), { memberId: 14, userId: 4, rule: 4, action: 'rebuild_no_code', withdrawStatementIds: [], noCodeReason: '线上异常第2轮表态：不是我这块' }), dispOf(plan, 4));
    check('[P7] 规则 5：其余成员重建 pending', deepEq(dispOf(plan, 5), { memberId: 15, userId: 5, rule: 5, action: 'rebuild_pending', withdrawStatementIds: [], noCodeReason: null }), dispOf(plan, 5));
    check('[P8] 全计划只撤回触发人的表态（停用成员的表态 103 与 4 号的表态 102 都不在撤回清单）', deepEq(plan.dispositions.flatMap(d => d.withdrawStatementIds), [101]));
  }
  {
    // 触发人没有表态：规则 3 照常重建 pending，撤回清单为空
    const plan = planOf({ members: [mem(1, 3, 'code_submitted')], users: [usr(3)], statements: [] });
    check('[P9] 触发人无表态 → 规则 3，撤回清单为空', deepEq(dispOf(plan, 3), { memberId: 1, userId: 3, rule: 3, action: 'rebuild_pending', withdrawStatementIds: [], noCodeReason: null }));
  }
  {
    // 多行同时命中取第一条
    const users = [usr(1, 'disabled'), usr(3, 'disabled'), usr(4, 'disabled'), usr(5), usr(6), usr(7)];
    const plan = planOf({
      members: [mem(1, 1, 'excused'), mem(2, 3, 'no_code'), mem(3, 4, 'no_code'), mem(4, 5, 'excused'), mem(5, 6, 'no_code'), mem(6, 7, 'no_code'), mem(7, 8, 'no_code')],
      users,
      statements: [stmt(1, 1), stmt(2, 3), stmt(3, 4), stmt(4, 5), stmt(5, 6, '已撤回的表态', '2026-12-12 10:00:00'), stmt(6, 7)],
      triggerUserId: 3, faultSeq: 5,
    });   // baseArgs 已带 faultId
    check('[P10] excused 且账号停用（且有表态）→ 规则 1，不是规则 2', dispOf(plan, 1).rule === 1 && dispOf(plan, 1).action === 'keep_excused');
    check('[P11] 触发人账号停用 → 规则 2，不是规则 3：不重建、不撤回其表态', dispOf(plan, 3).rule === 2 && dispOf(plan, 3).action === 'skip_inoperable' && deepEq(dispOf(plan, 3).withdrawStatementIds, []));
    check('[P12] 有表态但账号停用 → 规则 2，不是规则 4（不写 no_code）', dispOf(plan, 4).rule === 2 && dispOf(plan, 4).noCodeReason === null);
    check('[P13] excused 且有表态（账号可操作）→ 规则 1，不是规则 4', dispOf(plan, 5).rule === 1);
    check('[P14] 只有已撤回的表态（不算本轮有表态）→ 规则 5，不是规则 4', dispOf(plan, 6).rule === 5 && dispOf(plan, 6).noCodeReason === null);
    check('[P15] 有未撤回表态的可操作成员 → 规则 4，原因带 faultSeq=5', dispOf(plan, 7).rule === 4 && dispOf(plan, 7).noCodeReason === '线上异常第5轮表态：不是我这块');
    check('[P16] 账号不存在于 users → 规则 2（与现行重开段对「用户不存在」同样跳过）', dispOf(plan, 8).rule === 2);
    check('[P17] 触发人是 excused 成员 → 规则 1（不被改成规则 3）', R.planOnlineFaultRebuild(baseArgs({ members: [mem(1, 3, 'excused')], users: [usr(3)], statements: [stmt(1, 3)] })).dispositions[0].rule === 1);
  }
  {
    // 规则序号与 isOperableDev 的关系：规则 ≥ 3 ⇔ 成员可操作；并对 5 行规则做穷举对照（独立写出的判定链）
    const diffs = [];
    let n = 0;
    for (const ds of ['code_submitted', 'no_code', 'excused'])
      for (const u of [usr(5), usr(5, 'disabled'), usr(5, 'active', 'viewer'), null])
        for (const isTrigger of [false, true])
          for (const stState of ['none', 'active', 'withdrawn']) {
            n++;
            const trig = isTrigger ? 5 : 9;
            const statements = stState === 'none' ? [] : [stmt(1, 5, '说明', stState === 'withdrawn' ? '2026-12-12 10:00:00' : null)];
            const members = [mem(1, 5, ds)];
            const plan = R.planOnlineFaultRebuild({ members, users: u ? [u] : [], statements, triggerUserId: trig, faultSeq: 1, faultId: FID });
            const d = plan.dispositions[0];
            let expected;
            if (ds === 'excused') expected = 1;
            else if (!(u && u.status === 'active' && u.role !== 'viewer')) expected = 2;
            else if (isTrigger) expected = 3;
            else if (stState === 'active') expected = 4;
            else expected = 5;
            if (d.rule !== expected) diffs.push(`${ds}|${u && u.status}/${u && u.role}|trigger=${isTrigger}|${stState}: 得 ${d.rule} 期望 ${expected}`);
            if ((d.rule >= 3) !== R.isOperableDev(members[0], u)) diffs.push(`${ds}|${u && u.status}|规则 ≥3 与 isOperableDev 不一致`);
          }
    check(`[P18] ${n} 个（dev_status × 账号 × 触发人 × 表态态）组合：规则序号与独立判定链全等，且规则 ≥3 ⇔ isOperableDev`, diffs.length === 0, diffs.slice(0, 5));
  }
  {
    // no_code_reason：前缀、trim、码点边界
    const mkNote = note => R.planOnlineFaultRebuild(baseArgs({ members: [mem(1, 4, 'no_code')], users: [usr(4)], statements: [stmt(1, 4, note)], faultSeq: 1 }));
    check('[P19] 说明前后空白被 trim', mkNote('  不是我这块\n').dispositions[0].noCodeReason === '线上异常第1轮表态：不是我这块');
    const astral = '\u{20BB7}'; // 增补平面字符：UTF-16 长度 2、码点长度 1
    const note480 = astral.repeat(480);
    const r480 = mkNote(note480);
    check('[P20] 说明 480 码点（增补平面字符，UTF-16 长度 960）→ 成功，no_code_reason 码点数 = 前缀 + 480 ≤ 500', r480.ok === true && cpLen(r480.dispositions[0].noCodeReason) === cpLen(REASON_PREFIX(1)) + 480 && cpLen(r480.dispositions[0].noCodeReason) <= 500 && note480.length === 960, r480.ok ? cpLen(r480.dispositions[0].noCodeReason) : r480);
    const r481 = mkNote(astral.repeat(481));
    check('[P21] 说明 481 码点 → ONLINE_FAULT_NO_CODE_REASON_INVALID（结构化返回，不抛）', r481.ok === false && r481.code === 'ONLINE_FAULT_NO_CODE_REASON_INVALID' && r481.memberId === 1 && r481.userId === 4, r481);
    // 直接构造表态行（不经 stmt()：它给 undefined 补默认说明，会掩盖缺值）
    const rawNote = n2 => R.planOnlineFaultRebuild(baseArgs({ members: [mem(1, 4, 'no_code')], users: [usr(4)], statements: [{ id: 1, user_id: 4, fault_id: FID, note: n2, withdrawn_at: null }], faultSeq: 1 }));
    check('[P22] 说明为空 / 全空白 / 缺失 / 非字符串 → ONLINE_FAULT_NO_CODE_REASON_INVALID', ['', '   \n', null, undefined, 123].every(n2 => { const r = rawNote(n2); return r.ok === false && r.code === 'ONLINE_FAULT_NO_CODE_REASON_INVALID'; }));
    const emoji480 = '😀'.repeat(480);
    const rEmoji = mkNote(emoji480);
    check('[P23] 说明 480 个 emoji 也成功（若按 UTF-16 长度 960 计会被误判超长），码点数 = 前缀 + 480', rEmoji.ok === true && emoji480.length === 960 && cpLen(rEmoji.dispositions[0].noCodeReason) === cpLen(REASON_PREFIX(1)) + 480, rEmoji.ok ? cpLen(rEmoji.dispositions[0].noCodeReason) : rEmoji);
    // 总长边界：faultSeq 11 位 → 前缀 20 码点，480 + 20 = 500 恰好通过；12 位 → 501 超限
    const seq11 = 99999999999;
    const seq12 = 999999999999;
    const mk2 = (seq, note) => R.planOnlineFaultRebuild(baseArgs({ members: [mem(1, 4, 'no_code')], users: [usr(4)], statements: [stmt(1, 4, note)], faultSeq: seq }));
    const rB = mk2(seq11, '字'.repeat(480));
    check('[P24] faultSeq 11 位：前缀 20 + 说明 480 = 500 码点 → 恰好通过', rB.ok === true && cpLen(rB.dispositions[0].noCodeReason) === 500 && cpLen(REASON_PREFIX(seq11)) === 20, rB.ok ? cpLen(rB.dispositions[0].noCodeReason) : rB);
    const rC = mk2(seq12, '字'.repeat(480));
    check('[P25] faultSeq 12 位：前缀 21 + 说明 480 = 501 码点 → 超限报错', rC.ok === false && rC.code === 'ONLINE_FAULT_NO_CODE_REASON_INVALID', rC);
    check('[P25b] faultSeq 12 位但说明 479 码点 → 500 恰好通过', mk2(seq12, '字'.repeat(479)).ok === true);
  }
  {
    // 参数形状
    const ok1 = { members: [mem(1, 3)], users: [usr(3)], statements: [], triggerUserId: 3, faultSeq: 1, faultId: FID };
    check('[P26] 基准入参可成功', R.planOnlineFaultRebuild(ok1).ok === true);
    const bads = {
      members非数组: { ...ok1, members: null },
      statements非数组: { ...ok1, statements: undefined },
      triggerUserId为0: { ...ok1, triggerUserId: 0 },
      triggerUserId为字符串: { ...ok1, triggerUserId: '3' },
      faultSeq为0: { ...ok1, faultSeq: 0 },
      faultSeq缺失: { ...ok1, faultSeq: undefined },
      faultId缺失: { ...ok1, faultId: undefined },
      faultId为0: { ...ok1, faultId: 0 },
      faultId为字符串: { ...ok1, faultId: String(FID) },
      faultId为小数: { ...ok1, faultId: 7.5 },
      faultId为null: { ...ok1, faultId: null },
      zeroPersonAssignees为对象: { ...ok1, zeroPersonAssignees: { 0: 7 } },
      users非数组: { ...ok1, users: 'x' },
      users重复id: { ...ok1, users: [usr(3), usr(3)] },
      users缺id: { ...ok1, users: [{ status: 'active' }] },
      同一人两条在册: { ...ok1, members: [mem(1, 3), mem(2, 3)] },
      同一人两条未撤回表态: { ...ok1, statements: [stmt(1, 3), stmt(2, 3)] },
    };
    for (const [name, a] of Object.entries(bads)) check(`[P27] 参数形状错误「${name}」→ 抛错（不静默出计划）`, throwsAny(() => R.planOnlineFaultRebuild(a)));
    check('[P27b] 不传参数 → 抛 TypeError', throwsType(() => R.planOnlineFaultRebuild()));
    check('[P28] users 可传 Map', R.planOnlineFaultRebuild({ ...ok1, users: new Map([[3, usr(3)]]) }).ok === true);
    check('[P29] 同一人一条软删历史 + 一条在册不算重复', R.planOnlineFaultRebuild({ ...ok1, members: [mem(1, 3, 'no_code', '2026-12-01 10:00:00'), mem(2, 3)] }).dispositions.length === 1);
    check('[P30] 计划不修改入参（members / statements 深度不变）', (() => {
      const a = { members: [mem(1, 3), mem(2, 4)], users: [usr(3), usr(4)], statements: [stmt(1, 4)], triggerUserId: 3, faultSeq: 1, faultId: FID };
      const snap = JSON.stringify(a);
      R.planOnlineFaultRebuild(a);
      return JSON.stringify(a) === snap;
    })());
  }
  {
    // 零人代办
    const users = [usr(1), usr(2, 'disabled'), usr(7), usr(8), usr(9, 'disabled'), usr(10, 'active', 'viewer'), usr(11)];
    const members = [mem(1, 1, 'excused'), mem(2, 2, 'no_code'), mem(3, 11, 'no_code', '2026-12-01 10:00:00')];   // 11 是软删历史，不算在册
    const zp = list => R.planOnlineFaultRebuild({ members, users, statements: [stmt(1, 2)], triggerUserId: 99, faultSeq: 4, faultId: FID, zeroPersonAssignees: list });
    const okPlan = zp([7, 8, 7]);
    check('[Z1] 零人代办成功：现有成员只命中规则 1、2；名单去重并保序；入册意图为 enroll_pending', okPlan.ok === true && okPlan.zeroPerson === true && deepEq(okPlan.dispositions.map(d => d.rule), [1, 2]) && deepEq(okPlan.newAssignees, [{ userId: 7, action: 'enroll_pending' }, { userId: 8, action: 'enroll_pending' }]), okPlan);
    check('[Z2] 零人代办：规则 2 成员的表态原样保留（不撤回）', deepEq(dispOf(okPlan, 2).withdrawStatementIds, []));
    check('[Z3] 名单里已软删的历史成员（11）不算已在册 → 可以再次指定', zp([11]).ok === true);
    const isErr = (r, reason, userId) => r.ok === false && r.code === 'ONLINE_FAULT_ASSIGNEE_INVALID' && r.reason === reason && (userId === undefined || r.userId === userId);
    check('[Z4] 空名单 → ONLINE_FAULT_ASSIGNEE_INVALID / EMPTY（传空数组 = 零人代办，名单为空）', isErr(zp([]), 'EMPTY'), zp([]));
    check('[Z5] 含停用账号 → ACCOUNT_NOT_OPERABLE，userId 指向第一个不合格的人', isErr(zp([7, 9]), 'ACCOUNT_NOT_OPERABLE', 9), zp([7, 9]));
    check('[Z6] 含 viewer 账号 → ACCOUNT_NOT_OPERABLE', isErr(zp([10]), 'ACCOUNT_NOT_OPERABLE', 10));
    check('[Z7] 含账号不存在的人 → ACCOUNT_NOT_OPERABLE', isErr(zp([12345]), 'ACCOUNT_NOT_OPERABLE', 12345));
    check('[Z8] 含已在册的 excused 成员（账号可操作）→ ALREADY_ROSTERED', isErr(zp([1]), 'ALREADY_ROSTERED', 1), zp([1]));
    check('[Z9] 含已在册但账号停用的成员 → 先按账号判 ACCOUNT_NOT_OPERABLE（与方案 §4.6 列项顺序一致）', isErr(zp([2]), 'ACCOUNT_NOT_OPERABLE', 2));
    check('[Z10] 名单元素不是正整数（字符串 / 0 / 小数 / null）→ INVALID_ID', ['7', 0, 7.5, null, -3].every(v => isErr(zp([v]), 'INVALID_ID')));
    check('[Z11] 去重后仍要逐人检查：[7, 7, 1] → ALREADY_ROSTERED(1)', isErr(zp([7, 7, 1]), 'ALREADY_ROSTERED', 1));
    check('[Z12] 零人代办但仍有可操作的在册开发 → NOT_ZERO_PERSON（不是零人场景）', (() => {
      const r = R.planOnlineFaultRebuild({ members: [mem(1, 1, 'no_code')], users, statements: [], triggerUserId: 99, faultSeq: 1, faultId: FID, zeroPersonAssignees: [7] });
      return isErr(r, 'NOT_ZERO_PERSON', 1);
    })());
    check('[Z13] 错误是返回的结构化对象，不抛（纯函数不碰 HTTP）', (() => { try { return zp([]).ok === false; } catch (e) { return false; } })());
    check('[Z14] 普通开始修复（不传名单 / null）下传入的是成员判定，不触发名单校验：全员不可操作时计划成功但没有 pending', (() => {
      const a = { members: [mem(1, 1, 'excused'), mem(2, 2, 'no_code')], users, statements: [], triggerUserId: 99, faultSeq: 1, faultId: FID };
      const r1 = R.planOnlineFaultRebuild(a);
      const r2 = R.planOnlineFaultRebuild({ ...a, zeroPersonAssignees: null });
      return r1.ok === true && r1.zeroPerson === false && r2.ok === true && r2.zeroPerson === false && deepEq(r1.newAssignees, []);
    })());
  }

  // ══════════════ [F] 轮次硬门与入参形状硬检查（R1d 预筛 M-1 / L-1）══════════════
  {
    const users = [usr(3), usr(4), usr(5)];
    // 复现例：成员 4 只在已取消的第 1 轮（fault_id=76）表过态，本轮（fault_id=77，faultSeq=2）没表态。
    //   旧实现收到混合列表会把 4 当成本轮表过态，重建成 no_code。
    const members = [mem(1, 3), mem(2, 4), mem(3, 5)];
    const mixed = [stmt(1, 4, '上一轮说不是我', '2026-12-10 09:00:00', 76), stmt(2, 5, '本轮说不是我')];
    const argsMixed = { members, users, statements: mixed, triggerUserId: 3, faultSeq: 2, faultId: FID };
    check('[F1] 重建计划：statements 混入别轮表态（fault_id ≠ faultId）→ 抛 TypeError（硬门，不静默过滤）', throwsType(() => R.planOnlineFaultRebuild(argsMixed)));
    check('[F2] 自动排除：activeStatementUserIds 收到混入别轮表态的列表 → 抛 TypeError', throwsType(() => R.activeStatementUserIds(mixed, FID)));
    check('[F2b] 别轮表态未撤回（会被当成本轮有效表态的最危险形态）同样抛 TypeError，重建与自动排除各一', (() => {
      const live = [stmt(1, 4, '上一轮说不是我', null, 76)];
      return throwsType(() => R.planOnlineFaultRebuild({ ...argsMixed, statements: live })) && throwsType(() => R.activeStatementUserIds(live, FID));
    })());
    check('[F3] 对照：调用方按本轮过滤后（只剩 fault_id = faultId 的行）→ 成员 4 是规则 5 pending，成员 5 是规则 4 no_code', (() => {
      const plan = R.planOnlineFaultRebuild({ ...argsMixed, statements: mixed.filter(s => s.fault_id === FID) });
      return plan.ok === true && dispOf(plan, 4).rule === 5 && dispOf(plan, 4).noCodeReason === null && dispOf(plan, 5).rule === 4 && deepEq(R.activeStatementUserIds(mixed.filter(s => s.fault_id === FID), FID), [5]);
    })());
    check('[F4] 全是别轮表态（整批 fault_id 都不是 faultId）同样抛错；fault_id 为字符串 / null 也不等于 faultId → 抛错', throwsType(() => R.activeStatementUserIds([stmt(1, 4, '说明', null, 99)], FID))
      && throwsType(() => R.activeStatementUserIds([{ ...stmt(1, 4), fault_id: String(FID) }], FID)) && throwsType(() => R.activeStatementUserIds([{ ...stmt(1, 4), fault_id: null }], FID)));
    check('[F5] faultId 缺失 / 0 / 负数 / 字符串 / 小数 / null → 两个函数都抛 TypeError', [undefined, 0, -1, String(FID), 7.5, null].every(v => throwsType(() => R.activeStatementUserIds([stmt(1, 4)], v)) && throwsType(() => R.planOnlineFaultRebuild({ ...argsMixed, statements: [], faultId: v }))));
    check('[F6] 空表态列表 + 合法 faultId 照常成功（硬门不误伤没人表态的普通情形）', R.activeStatementUserIds([], FID).length === 0 && R.planOnlineFaultRebuild({ ...argsMixed, statements: [] }).ok === true);
    // 入参形状：成员行 / 用户行 / 表态行的必需键缺一抛 TypeError；null 值合法
    const planWith = over => R.planOnlineFaultRebuild({ members: [mem(1, 3)], users: [usr(3)], statements: [stmt(1, 3)], triggerUserId: 3, faultSeq: 1, faultId: FID, ...over });
    for (const key of ['id', 'user_id', 'removed_at', 'dev_status']) {
      const bad = mem(1, 3); delete bad[key];
      check(`[F7] 成员行缺 ${key} → 重建计划抛 TypeError`, throwsType(() => planWith({ members: [bad] })));
    }
    check('[F7b] 软删历史行（removed_at 非空）缺 dev_status 同样抛错（形状检查先于「忽略软删行」）', (() => { const bad = mem(1, 3, 'no_code', '2026-12-01 10:00:00'); delete bad.dev_status; return throwsType(() => planWith({ members: [bad, mem(2, 3)] })); })());
    check('[F7c] 成员行是 null / 非对象 → 抛 TypeError（旧实现静默跳过 null）', throwsType(() => planWith({ members: [null] })) && throwsType(() => planWith({ members: ['x'] })));
    for (const key of ['status', 'role']) {
      const bad = usr(3); delete bad[key];
      check(`[F8] 用户行缺 ${key}（该用户是花名册成员）→ 重建计划抛 TypeError`, throwsType(() => planWith({ users: [bad] })));
    }
    for (const key of ['id', 'user_id', 'withdrawn_at', 'fault_id']) {
      const bad = stmt(1, 3); delete bad[key];
      check(`[F9] 表态行缺 ${key} → 重建计划与 activeStatementUserIds 都抛 TypeError`, throwsType(() => planWith({ statements: [bad] })) && throwsType(() => R.activeStatementUserIds([bad], FID)));
    }
    check('[F9b] 表态行是 null → 两处都抛 TypeError', throwsType(() => planWith({ statements: [null] })) && throwsType(() => R.activeStatementUserIds([null], FID)));
    check('[F10] 值为 null 的键合法：removed_at / withdrawn_at / role / status 为 null 照常出计划（不误伤）', (() => {
      const r = planWith({ users: [{ id: 3, status: null, role: null }], statements: [{ id: 1, user_id: 3, withdrawn_at: null, fault_id: FID }] });
      return r.ok === true && r.dispositions[0].rule === 2;
    })());
    // 零人代办分支缺键：名单里的新开发用户行缺 status / role 也要抛
    for (const key of ['status', 'role']) {
      const bad = usr(7); delete bad[key];
      check(`[F11] 零人代办：名单里的新开发用户行缺 ${key} → 抛 TypeError`, throwsType(() => R.planOnlineFaultRebuild({ members: [mem(1, 1, 'excused')], users: [usr(1), bad], statements: [], triggerUserId: 99, faultSeq: 1, faultId: FID, zeroPersonAssignees: [7] })));
    }
    check('[F11b] 零人代办：现有成员（规则 2 判定）的用户行缺 role 同样抛 TypeError', (() => { const bad = usr(2); delete bad.role; return throwsType(() => R.planOnlineFaultRebuild({ members: [mem(1, 2, 'no_code')], users: [bad, usr(7)], statements: [], triggerUserId: 99, faultSeq: 1, faultId: FID, zeroPersonAssignees: [7] })); })());
    check('[F12] listOperableUserIds：成员行缺键同样抛 TypeError（与 isOperableDev 口径一致）', throwsType(() => R.listOperableUserIds([{ id: 1, user_id: 3, dev_status: 'no_code' }], [usr(3)])));
  }

  // ══════════════ [Q] 后置条件 ══════════════
  {
    const users = [usr(3), usr(4), usr(5, 'disabled'), usr(7), usr(8)];
    const normalPlan = planOf({ members: [mem(1, 3), mem(2, 4)], users, statements: [stmt(1, 4)], triggerUserId: 3 });
    const post = (plan, o) => R.checkRebuildPostconditions(plan, { triggerIsDev: false, zeroPerson: false, representativeUserId: 3, ...o });
    check('[Q1] 正例：普通开始修复，触发人是开发且在 pending → ok', deepEq(post(normalPlan, { triggerIsDev: true }), { ok: true }), post(normalPlan, { triggerIsDev: true }));
    // 违反①：没有任何 pending（成员全是 excused / 停用 / 或只有 no_code 重建）
    const noPending = planOf({ members: [mem(1, 1, 'excused'), mem(2, 5, 'no_code')], users: [usr(1), usr(5, 'disabled')], statements: [], triggerUserId: 3 });
    const v1 = post(noPending, {});
    check('[Q2] 违反①：没有可操作账号处于 pending（全员 excused / 停用）→ NO_OPERABLE_PENDING', v1.ok === false && v1.code === 'ONLINE_FAULT_POSTCONDITION_FAILED' && deepEq(v1.violations, ['NO_OPERABLE_PENDING']), v1);
    const onlyNoCode = planOf({ members: [mem(1, 4)], users, statements: [stmt(1, 4)], triggerUserId: 3 });
    check('[Q3] 违反①：唯一的可操作成员被重建为 no_code（不是 pending）→ NO_OPERABLE_PENDING', deepEq(post(onlyNoCode, {}).violations, ['NO_OPERABLE_PENDING']), post(onlyNoCode, {}));
    // 违反②：触发人是开发却不在 pending 里（触发人账号停用 → 规则 2 跳过，另有其他人 pending）
    const trigSkipped = planOf({ members: [mem(1, 5), mem(2, 4)], users, statements: [], triggerUserId: 5 });
    const v2 = post(trigSkipped, { triggerIsDev: true });
    check('[Q4] 违反②：触发人是开发但不在 pending（被规则 2 跳过）→ TRIGGER_NOT_PENDING，且 ① 满足（别人 pending）', v2.ok === false && deepEq(v2.violations, ['TRIGGER_NOT_PENDING']), v2);
    check('[Q5] 同一计划触发人不是开发（triggerIsDev=false，如 admin 代办）时不查第②项 → ok', deepEq(post(trigSkipped, { triggerIsDev: false }), { ok: true }));
    // 违反③：零人代办代表不是新指定的开发
    const zpPlan = R.planOnlineFaultRebuild({ members: [mem(1, 5, 'no_code'), mem(2, 1, 'excused')], users: [...users, usr(1)], statements: [], triggerUserId: 99, faultSeq: 1, faultId: FID, zeroPersonAssignees: [7, 8] });
    check('[Q6] 正例：零人代办，代表是新指定名单之一 → ok', deepEq(post(zpPlan, { zeroPerson: true, representativeUserId: 8 }), { ok: true }), post(zpPlan, { zeroPerson: true, representativeUserId: 8 }));
    for (const [label, rep] of [['原负责人（停用、仍在册）', 5], ['excused 成员', 1], ['不存在的人', 12345], ['缺失', undefined], ['null', null]]) {
      const v3 = post(zpPlan, { zeroPerson: true, representativeUserId: rep });
      check(`[Q7] 违反③：零人代办代表是${label} → REPRESENTATIVE_NOT_NEW_ASSIGNEE`, v3.ok === false && deepEq(v3.violations, ['REPRESENTATIVE_NOT_NEW_ASSIGNEE']), v3);
    }
    check('[Q8] 计划自身是零人代办而调用方漏传 zeroPerson=true（传 false）→ 仍核第③项（往严偏）', post(zpPlan, { zeroPerson: false, representativeUserId: 5 }).ok === false);
    check('[Q9] 普通计划却被声明 zeroPerson=true：没有新指定开发，代表无处可属 → 违反③', post(normalPlan, { zeroPerson: true, representativeUserId: 3 }).violations.includes('REPRESENTATIVE_NOT_NEW_ASSIGNEE'));
    const vAll = post(noPending, { triggerIsDev: true, zeroPerson: true, representativeUserId: 7 });
    check('[Q10] 多项同时违反时全部列出（顺序：①②③）', deepEq(vAll.violations, ['NO_OPERABLE_PENDING', 'TRIGGER_NOT_PENDING', 'REPRESENTATIVE_NOT_NEW_ASSIGNEE']), vAll);
    check('[Q11] 两个开关缺失 / 非布尔 → 抛 TypeError（漏传不静默跳过检查）', throwsType(() => R.checkRebuildPostconditions(normalPlan, {})) && throwsType(() => R.checkRebuildPostconditions(normalPlan, { triggerIsDev: true })) && throwsType(() => R.checkRebuildPostconditions(normalPlan, { triggerIsDev: 'yes', zeroPerson: false })) && throwsType(() => R.checkRebuildPostconditions(normalPlan)));
    check('[Q12] 传入失败的计划 / 空 → 抛 TypeError', throwsType(() => R.checkRebuildPostconditions({ ok: false, code: 'X' }, { triggerIsDev: false, zeroPerson: false })) && throwsType(() => R.checkRebuildPostconditions(null, { triggerIsDev: false, zeroPerson: false })));
  }

  // ══════════════ [S] 静态守卫（§6.2）══════════════
  const PREFIX = 'online_fault_';
  // 扫描 TRANSITIONS：返回 `type:action` 形式的违规清单
  const findOnlineFaultTransitions = table => {
    const hits = [];
    for (const [type, list] of Object.entries(table)) for (const t of list) if (typeof t.action === 'string' && t.action.startsWith(PREFIX)) hits.push(`${type}:${t.action}`);
    return hits;
  };
  // 扫描 index.js 源码（集合级硬门，R1d 预筛 L-2）：用 acorn 词法分析取令牌（注释天然不进令牌流），
  //   除函数定义（前一令牌是 function）外，每一处出现的 makeTransitionEndpoint 都必须恰为
  //   `makeTransitionEndpoint('<[a-z_]+>')`：四个令牌依次是 名字 ( 单引号字符串 )，令牌之间只许空白（夹注释判红），
  //   字符串原文必须形如 'abc_def'（双引号 / 转义 / 拼接 / 模板串 / 变量 / 别名 / .call / .apply / 属性访问 / 多参数 / 循环注册一律判红）；
  //   另外任何字符串 / 模板串令牌里含 makeTransitionEndpoint 字样（computed 属性访问）也判红；再断言所有字面量都不以 online_fault_ 开头。
  //   不改 index.js 业务代码、不在 makeTransitionEndpoint 里加运行时拒绝。
  const NAME = 'makeTransitionEndpoint';
  const scanEndpointRegistrations = src => {
    const lf = src.replace(/\r\n/g, '\n');
    const toks = [];
    try {
      for (const t of acorn.tokenizer(lf, { ecmaVersion: 'latest', allowHashBang: true })) toks.push({ label: t.type.label, value: t.value, start: t.start, end: t.end });
    } catch (e) {
      return { defs: 0, literals: [], bad: [`词法分析失败：${e.message}`] };
    }
    const gapIsBlank = (a, b) => /^\s*$/.test(lf.slice(a.end, b.start));
    const out = { defs: 0, literals: [], bad: [] };
    toks.forEach((t, i) => {
      if ((t.label === 'string' || t.label === 'template') && typeof t.value === 'string' && t.value.includes(NAME)) out.bad.push(`字符串里含 ${NAME}（computed 访问？）@${t.start}`);
      if (t.label !== 'name' || t.value !== NAME) return;
      const prev = toks[i - 1];
      if (prev && prev.label === 'function') { out.defs++; return; }
      const [open, arg, close] = [toks[i + 1], toks[i + 2], toks[i + 3]];
      const viaProperty = !!prev && (prev.label === '.' || prev.label === '?.');
      const shapeOk = !viaProperty && !!open && open.label === '(' && !!arg && arg.label === 'string' && !!close && close.label === ')'
        && gapIsBlank(t, open) && gapIsBlank(open, arg) && gapIsBlank(arg, close) && /^'[a-z_]+'$/.test(lf.slice(arg.start, arg.end));
      if (shapeOk) out.literals.push(arg.value);
      else out.bad.push(`非单字面量注册形状 @${t.start}：${lf.slice(t.start, Math.min(lf.length, t.start + 60)).replace(/\s+/g, ' ')}`);
    });
    return out;
  };
  // 判红清单：形状违规 + 以 online_fault_ 开头的字面量
  const findOnlineFaultEndpointRegistrations = src => {
    const r = scanEndpointRegistrations(src);
    return [...r.bad, ...r.literals.filter(v => v.startsWith(PREFIX)).map(v => `字面量 ${v}`)];
  };
  const countLiteralRegistrations = src => scanEndpointRegistrations(src).literals.length;
  {
    const total = Object.values(T.TRANSITIONS).reduce((n, l) => n + l.length, 0);
    check('[S1] 扫描不是空转：TRANSITIONS 含四个 issue_type、共 ≥ 50 条动作且含 hold / resume / void', Object.keys(T.TRANSITIONS).length === 4 && total >= 50 && ['hold', 'resume', 'void'].every(a => Object.values(T.TRANSITIONS).every(l => l.some(t => t.action === a))), { total });
    check('[S2] 真实 transitions.js：没有任何 online_fault_ 开头的动作', deepEq(findOnlineFaultTransitions(T.TRANSITIONS), []), findOnlineFaultTransitions(T.TRANSITIONS));
    check('[S3] 通用引擎查表找不到线上异常动作：findTransition 对 4 类型 × 5 动作 × 各来源状态恒为 null', (() => {
      for (const type of Object.keys(T.TRANSITIONS)) for (const action of Object.keys(R.ONLINE_FAULT_ACTION_LABELS)) for (const from of [...T.ALLOWED_STATUSES[type], null]) if (T.findTransition(type, action, from) !== null) return false;
      return true;
    })());
    // 内存样例：每类型各加一条 online_fault_ 动作 → 判红；每个标签里的动作名都试一遍
    const clone = () => Object.fromEntries(Object.entries(T.TRANSITIONS).map(([k, v]) => [k, v.slice()]));
    //   预筛 L3：循环里只收集 bad 清单，末尾一次 check(bad.length === 0)——不在循环里 check(false) 再无条件 check(true)（失败时会既 FAIL 又多记一条 PASS）
    const s4Bad = [];
    let s4Combos = 0;
    for (const action of [...Object.keys(R.ONLINE_FAULT_ACTION_LABELS), 'online_fault_x']) {
      for (const type of Object.keys(T.TRANSITIONS)) {
        s4Combos++;
        const t = clone();
        t[type].push({ action, from: ['已上线'], to: '线上异常' });
        const preExisting = new Set(findOnlineFaultTransitions(T.TRANSITIONS));   // 真实表若已有违规，由 S2 报；这里只看新加的那一条
        const hits = findOnlineFaultTransitions(t).filter(h => !preExisting.has(h));
        if (!(hits.length === 1 && hits[0] === `${type}:${action}`)) s4Bad.push(`${type}:${action} → ${JSON.stringify(hits)}`);
      }
    }
    check(`[S4] 内存样例：4 类型 × 6 个动作名共 ${s4Combos} 组，各加一条 online_fault_ 动作都判红且只指出那一条`, s4Bad.length === 0 && s4Combos === 24, s4Bad);
    check('[S5] 对照组：加 resume / hold 等非前缀动作（已存在）、或前缀写成 onlinefault_ / Online_fault_ 不判红', (() => {
      const t = clone();
      t.feature.push({ action: 'onlinefault_x' }, { action: 'Online_fault_x' }, { action: 'x_online_fault_' });
      return findOnlineFaultTransitions(t).length === findOnlineFaultTransitions(T.TRANSITIONS).length;
    })());
  }
  {
    const indexSrc = fs.readFileSync(path.join(ROUTES, 'index.js'), 'utf8');
    const lit = countLiteralRegistrations(indexSrc);
    const realScan = scanEndpointRegistrations(indexSrc);
    check('[S6] 扫描不是空转：index.js 里识别出 ≥ 10 处单字面量注册、恰 1 处函数定义', lit >= 10 && realScan.defs === 1, { lit, defs: realScan.defs });
    check('[S7] 真实 index.js：每处 makeTransitionEndpoint 都是单字面量形状（形状违规 0）且没有以 online_fault_ 动作名注册', deepEq(findOnlineFaultEndpointRegistrations(indexSrc), []), findOnlineFaultEndpointRegistrations(indexSrc));
    // 样例拼在一段干净的基底上（不拼真实 index.js），真实源码里若已有违规只由 S7 报，不连带污染 S8 / S9
    const CLEAN_BASE = "function makeTransitionEndpoint(action) { return action; }\r\nrouter.post('/sys-issues/:id/hold', authenticateToken, makeTransitionEndpoint('hold'));\r\n";
    const sample = (arg, glue = '') => `router.post('/sys-issues/:id/x', authenticateToken, ${glue}makeTransitionEndpoint(${arg}));\r\n`;
    const red = tail => findOnlineFaultEndpointRegistrations(CLEAN_BASE + tail).length >= 1;
    check('[S8] 内存样例：单引号字面量注册 online_fault_ 动作（含括号后换行、前后空白、CRLF）判红', [
      sample("'online_fault_fix'"), sample("\n    'online_fault_excluded'"), sample(" 'online_fault_statement' "), sample("'online_fault_cancel'"),
    ].every(s => findOnlineFaultEndpointRegistrations(CLEAN_BASE + s).length === 1));
    check('[S8b] 内存样例：双引号 / 反引号包的 online_fault_ 动作也判红（形状不是单引号字面量）', red(sample('"online_fault_cancel"')) && red(sample('`online_fault_report`')));
    check('[S9] 对照组：干净基底 + 注册 hold / void 等现有动作不判红；注释（行注释 / 块注释 / 带括号的示例调用）里写 makeTransitionEndpoint 不判红；函数定义本身不判红',
      findOnlineFaultEndpointRegistrations(CLEAN_BASE) .length === 0
      && findOnlineFaultEndpointRegistrations(CLEAN_BASE + sample("'void'") + sample("'hold'") + "// 用 makeTransitionEndpoint 注册\n// 例 makeTransitionEndpoint(x + 'online_fault_fix')\n/* makeTransitionEndpoint(`a${1}`) */\n").length === 0);
    // L-2：每种绕过写法各一条内存样例判红（集合级硬门：任何非「单字面量」形状都红，不枚举绕过手法）
    const bypass = {
      变量传参: "const act = 'online_fault_fix';\r\nrouter.post('/x', makeTransitionEndpoint(act));\r\n",
      拼接: "router.post('/x', makeTransitionEndpoint('online_' + 'fault_fix'));\r\n",
      拼接成非前缀名也红: "router.post('/x', makeTransitionEndpoint('ho' + 'ld'));\r\n",
      模板串: 'router.post(\'/x\', makeTransitionEndpoint(`online_fault_fix`));\r\n',
      模板串带插值: 'const s = \'fix\';\r\nrouter.post(\'/x\', makeTransitionEndpoint(`online_fault_${s}`));\r\n',
      夹注释_括号后: "router.post('/x', makeTransitionEndpoint(/* c */ 'online_fault_fix'));\r\n",
      夹注释_字符串后: "router.post('/x', makeTransitionEndpoint('online_fault_fix' /* c */));\r\n",
      夹注释_名字后: "router.post('/x', makeTransitionEndpoint /* c */ ('hold'));\r\n",
      夹注释_良性动作也红: "router.post('/x', makeTransitionEndpoint('hold' // c\r\n));\r\n",
      别名赋值: "const mte = makeTransitionEndpoint;\r\nrouter.post('/x', mte('online_fault_fix'));\r\n",
      别名解构: "const { makeTransitionEndpoint: mte2 } = { makeTransitionEndpoint };\r\nrouter.post('/x', mte2('online_fault_fix'));\r\n",
      call: "router.post('/x', makeTransitionEndpoint.call(null, 'online_fault_fix'));\r\n",
      apply: "router.post('/x', makeTransitionEndpoint.apply(null, ['online_fault_fix']));\r\n",
      bind: "router.post('/x', makeTransitionEndpoint.bind(null)('online_fault_fix'));\r\n",
      属性访问: "router.post('/x', ctx.makeTransitionEndpoint('hold'));\r\n",
      可选链属性访问: "router.post('/x', ctx?.makeTransitionEndpoint('hold'));\r\n",
      字符串键访问: "router.post('/x', scope['makeTransitionEndpoint']('hold'));\r\n",
      多参数: "router.post('/x', makeTransitionEndpoint('hold', extra));\r\n",
      无参: "router.post('/x', makeTransitionEndpoint());\r\n",
      双引号良性动作: 'router.post(\'/x\', makeTransitionEndpoint("hold"));\r\n',
      转义写法: "router.post('/x', makeTransitionEndpoint('online\\x5ffault_fix'));\r\n",
      含大写或数字的字面量: "router.post('/x', makeTransitionEndpoint('Hold2'));\r\n",
      循环注册: "for (const a of ['online_fault_fix', 'online_fault_cancel']) router.post('/x/' + a, makeTransitionEndpoint(a));\r\n",
      forEach注册: "['online_fault_fix'].forEach(a => router.post('/x', makeTransitionEndpoint(a)));\r\n",
      再赋给对象成员: "const reg = { make: makeTransitionEndpoint };\r\n",
      作为实参传出: "register(makeTransitionEndpoint);\r\n",
      函数表达式重定义: "const makeTransitionEndpoint2 = function makeTransitionEndpoint(a) { return a; };\r\nrouter.post('/x', makeTransitionEndpoint('hold'));\r\n",
    };
    const notRed = [];
    for (const [name, tail] of Object.entries(bypass)) {
      // 「函数表达式重定义」这条前一令牌也是 function，属定义，不判红；它自己只是对照（下面单独断言），这里先剔除
      if (name === '函数表达式重定义') continue;
      if (!red(tail)) notRed.push(name);
    }
    check(`[S10] 内存样例：${Object.keys(bypass).length - 1} 种绕过写法（变量 / 拼接 / 模板串 / 夹注释 / 别名 / .call / .apply / .bind / 属性访问 / 字符串键 / 多参数 / 循环 / 实参传出等）各自判红`, notRed.length === 0, notRed);
    check('[S10b] 对照：多一处函数定义（function 表达式带名字）按「定义」处理，本身不判红，其后的单字面量注册也不判红（定义只认前一令牌是 function）', findOnlineFaultEndpointRegistrations(CLEAN_BASE + bypass.函数表达式重定义).length === 0);
    check('[S11] 以 online_fault_ 开头的字面量即使形状合规也判红（第二道：前缀检查）', (() => { const r = scanEndpointRegistrations(CLEAN_BASE + sample("'online_fault_fix'")); return r.bad.length === 0 && r.literals.includes('online_fault_fix') && findOnlineFaultEndpointRegistrations(CLEAN_BASE + sample("'online_fault_fix'")).length === 1; })());
    check('[S12] 词法分析失败（源码不合法）判红而不是静默放过', findOnlineFaultEndpointRegistrations(CLEAN_BASE + "router.post('/x', makeTransitionEndpoint('hold');\r\n" + 'const s = "未闭合').length >= 1);
  }

  console.log(`\nPASS=${pass} FAIL=${fail}`);
  if (fail > 0) process.exit(1);
  console.log(`[全部通过] ${pass}/${pass} ✓ #252 线上异常 R1d 纯规则（标签 / 可操作判定 / 自动排除 / 重建计划 / 后置条件）+ 静态守卫验证通过`);
}

try {
  main();
} catch (e) {
  console.error('verify-sys-online-fault-rules 异常退出：', e && e.stack || e);
  process.exit(1);
}

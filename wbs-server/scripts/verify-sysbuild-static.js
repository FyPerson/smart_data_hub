// 静态守卫：项目管理（系统建设记录）模块 routes/sysbuild/ 的写法约束
//   方案：docs/local/系统建设记录/系统建设记录_平台集成_方案_20261027_v1.1.md §12（verify-sysbuild-static.js 行）、
//         §6.1「只追加」、§10.2（R 系列：`.close(` 与 processExit 位置）。
//   派单：docs/local/系统建设记录/送审准备/C1c2_静态守卫与FAMILY登记_派单_20261028.md
//
// 用法：node scripts/verify-sysbuild-static.js                    扫描真实 routes/sysbuild/
//       node scripts/verify-sysbuild-static.js --root <目录>      扫描指定目录（变异自检用）
//       node scripts/verify-sysbuild-static.js --self-test        未变异基线 + 分类器自检 + 正例 + 逐条变异
//
// ── 威胁模型 ───────────────────────────────────────────────────────────────────────────
//   只证明「诚实实现写错会判红」：漏写条件、顺手加了 UPDATE 某列、误用共享连接、在别处 close 连接、
//   自己开事务。**不防**刻意绕过：运行时拼接 SQL（变量 / 非字面量拼接）、反射 / 计算成员调用
//   （`q[name](`）、eval、把 q 赋给别名再调用——这类由代码审查负责，登记为残余。
//   其余残余：S1/S2 只看字符串字面量（模板字符串、可静态折叠的 '+' 拼接）里的 UPDATE；
//   S5 对「变量绑定到正则」的识别只看同文件内 `const X = /re/` 或 `new RegExp(` 的变量名，不分作用域；
//   动态 `import()` 引入 sqlite 驱动不在 S4 扫描面内（脚本模式下 acorn 把它当 ImportExpression，未识别）；
//   `INSERT … ON CONFLICT DO NOTHING` 允许，`DO UPDATE` 一律禁用（不解析其 SET）。
//   扫描面 = routes/sysbuild/ 下全部 .js（fs.readdirSync 现取，含子目录；新增文件自动纳入）。
//   源码先把 CRLF 换成 LF（线 worktree 是 CRLF，主工作区常是 LF）。词法不靠正则扫源码，
//   用 acorn 解析成 AST（仓库已有依赖，acorn 8.15.0；没有装包）——注释里的关键词不会误报。
//
// ── 规则（编号即失败行里的 [Sx]）─────────────────────────────────────────────────────────
//   S0 扫描面前提：每个文件能解析；db.js、schema.js 存在；schema 导出 UPDATABLE_COLUMNS / CONDITIONAL_UPDATES。
//      R-2 硬门（codex 13 号）：CONDITIONAL_UPDATES 每张表的每个登记片段必须是非空字符串，且按 whereHasConjunct 同样的方式
//      归一（`\s+` 折叠 + trim + `=` 两侧补空格）后恰好匹配 WHERE_ITEM_RES 的某一项——含 AND 的片段、字面量含空白或 `=` 的片段登记时即判红。
//      预筛 LOW-1 再收紧：整表登记值必须是非 null、非数组的对象；表名必须是 UPDATABLE_COLUMNS 的键；列名必须在该表登记列内。
//   S1 只追加：每条 UPDATE 的表在 schema.UPDATABLE_COLUMNS，SET 的每一列在该表登记列内（schema.js 不扫）。
//      UPDATE 目标表或 SET 列不是静态标识符（含 ${...} 占位）也判红——守卫无法确认。
//      兜底（M1）：不分大小写匹配 `\bUPDATE\b[\s\S]{0,80}?\bSET\b`，凡命中而上面的句式解析不了的一律判 S1
//      「UPDATE 句式无法解析」（如 `update t set(a) = (?)`、大写 `'UPDATE t SET' + c`）；
//      不含 SET 的英文提示（`please update the record`）不误伤。
//   S2 条件更新：SET 含 schema.CONDITIONAL_UPDATES 登记列的 UPDATE，其 WHERE 必须是「白名单文法」的简单 AND 链（12-R M1 硬门）：
//      以引号外的 AND 连接若干项，每项只能是 `<标识符> = ?`、`<标识符> IS NULL`、`<标识符> IS NOT NULL`、
//      `<标识符> = '<字面量>'`（字面量不含引号、不含任何空白与 `=`，L-1 硬门）、`<标识符> = <整数>`，且登记的条件片段恰为其中一项。
//      L-1（codex 13 号）：比较前的 `\s+` 折叠与 `=` 两侧补空格作用于整个 WHERE（含引号内），所以引号内的空白与 `=` 会被归一化改写——
//      `kind = 'a=b'` 与 `kind = 'a = b'`、`'a  b'` 与 `'a b'` 归一后相同会被误判相等。用硬门收口：字面量项里禁掉空白与 `=`，
//      归一化就只会碰到引号外的字符，不需要区分引号内外（不做「只归一引号外」的智能处理）。S0 同时校验登记片段本身的形态（R-2）。
//      CASE / BETWEEN / OR / 括号（含 IN (…)）/ 函数调用 / 子查询 / 模板插值一律判 S2——
//      理由：片段「出现在 WHERE 深度 0」不等于它属于最外层合取链（`CASE WHEN 0 THEN 1 AND removed_at IS NULL AND 1 ELSE 1 END`、
//      `id BETWEEN 0 AND removed_at IS NULL AND 1 = 1` 都能骗过逐项判断），与其逐个追加特例，不如把文法收到只剩简单 AND 链。
//      本文法替代了第二、三批的「深度 0 / 顶层 OR / 顶层插值 / 引号对齐 / AND 运算符」逐项判断（二选一取白名单，那些情形全被覆盖）；
//      代价：条件更新的 WHERE 里不能再写 `IN (${…})` 之类，需要时改成多条语句或另议。
//   S3 无 DELETE / 无整行替换：M1 追加——不分大小写判红 `\bREPLACE\s+INTO\b`、`\bINSERT\s+OR\s+REPLACE\b`、
//      `\bDO\s+UPDATE\b`（upsert 一律禁用：它们都能在 UPDATE 白名单之外整行改写已有行）。
//      任何字符串里的 `DELETE FROM` 都判红（比派单的 `DELETE FROM sysbuild_` 宽：派单唯一例外的
//      `DELETE FROM ${TXN_MARK_TABLE}` 本身就不含 sysbuild_ 字样）；唯一例外 = db.js 里整串恰为
//      `DELETE FROM ${TXN_MARK_TABLE} WHERE seq = ?` 的那一条，恰好 1 条（多出或消失都判红），
//      且 db.js 里 TXN_MARK_TABLE 必须是字面量 'temp.sysbuild_txn_mark'（本连接临时表）。
//   S4 不用共享连接：不出现标识符 / 字符串 dbRunAsync、dbGetAsync、dbAllAsync；除 db.js 外不得 require 'sqlite3' /
//      'better-sqlite3' / 'node:sqlite'（含子路径）；任何文件不得 `module.require(`（绕过 require 名单的另一个入口）。
//   S5 SQL 只经 q 助手（db.js、schema.js 除外）：调用者口径——
//        · `.run(` / `.all(` / `.exec(` / `.prepare(` / `.each(` 的接收者必须是标识符 q；
//        · `.get(` 的接收者必须是标识符 q，或标识符 router 且首个实参是以 '/' 开头的路径字符串（express 路由）；
//        · 豁免：接收者是正则字面量（/re/.exec(s)），或同文件里 `const X = /re/` / `new RegExp(` 绑定的变量
//          （RE.exec(s)）——那是正则匹配，不是 SQL；
//        · 其余接收者（conn / db / this.db / 调用结果 / req / Map …）一律判红。明确举例：`Promise.all(`、`Map.get(`、
//          `req.get(` 都会判红——Promise.all 虽与 SQL 无关，`.all(` 与 sqlite3 的 all 同名，守卫看不出语义。
//          理由：加硬门不加智能放行，每多一条放行逻辑就多一个攻击面；遇到时改写法（如 for 循环里逐个 await、
//          `req.headers[...]`），或由主会话决定是否改规则，不在守卫里做「聪明放行」。
//        `.each(` 是在派单清单之外追加的（sqlite3 的逐行回调接口，同属绕过 q 的入口）。
//   S6 关闭与退出：`.close(` 只出现在 db.js 的 closeFaultedConnOnce 与 closeUnpublished 两个函数体内（两个函数
//      必须都在）；`processExit(` 调用只在 closeFaultedConnOnce 内。另追加：`process.exit(` 只允许出现在 db.js 里
//      `const processExit = …` 默认值的初始化表达式内（那一行是派单写明的例外，process.exit 其他位置同样绕过受控退出）。
//   S7 不自控事务：除 db.js 外，任何字符串（字面量 / 模板 / 可折叠拼接）跳过前导空白、分号、注释后不得以
//      BEGIN / COMMIT / END / ROLLBACK / SAVEPOINT / RELEASE 开头（不分大小写，要求词边界）。与 db.js 的运行时检查互为两道防线。
//      END 的唯一豁免（12 号审 M2 收窄）：字符串全文恰为小写 `end`（不 trim、不带分号）——attachments.js hashFile 的
//      stream 事件名 `s.on('end', …)` 与它同形，围栏不允许改那一行；`end;`、`eNd`、` end`、`END`、`end transaction` 一律判红。
//      M2 硬门：本守卫的关键字集合必须与 db.js 的 TXN_CONTROL_KEYWORDS 全等——从 db.js AST 里取该 Set 构造参数
//      数组的字面量元素（不 require db.js）；取不到或不全等都判红，防两边悄悄分叉。
//   S8 schema.js 只含 DDL（L4 硬门）：schema.js 里不得有 `.run( / .all( / .get( / .exec( / .prepare( / .each(` 调用，
//      不得有含 UPDATE…SET / DELETE / REPLACE INTO / INSERT 的字符串（CREATE TABLE / CREATE INDEX 的 DDL 串允许）。
//   S9 SQL 字符串不得含注释（H1，12 号审硬门）：任何静态字符串 / 模板静态片段里出现 `/*` 或 `--` 即判红。
//      理由：SQL 注释会让本守卫所有词法扫描失去可靠性（`DELETE /*说明*/ FROM …` 漏 S3；SET 里夹一段含 WHERE 的注释让 SET 扫描
//      提前结束漏 S1）。选硬门而不是教 scanSql 识别注释（加硬门不加智能放行）；sysbuild 的 SQL 不需要注释，说明写在 JS 注释里。
//      唯一例外：db.js 里全文恰为 '--' 与 '/*' 的两个字面量（isTxnControlSql 跳过注释用），各恰 1 处，多出或消失都判红。
//      误伤（含 `--` 的普通提示串）接受——改写措辞即可。schema.js 一并适用。
//   H2（12 号审）：可折叠的拼接 / 模板收集静态串后仍遍历全部子树（含 ${} 插值里的调用与字符串）。
//   S10 前端：Sys_Build.html 与 sysbuild-*.js 的直接 HTML 注入 / 动态代码出口由 lib/sysbuild-frontend-static.js 扫描。
//     硬门含任意对象 write / writeln、成员 eval / Function、字符串计时器、非字面量计算属性写入、HTML Blob 与注入方法 call / apply；每类均有正反例。
//       只管本模块直接 DOM 写法，不做污点分析，不证明共享 app.js 或反射调用安全。
//   S11 导航（lib/sysbuild-frontend-static.js 的 scanNav）：Sys_Build.html 手抄的平台导航，对 Quick_Log.html（2026-12-11 前为 Legacy_Archive.html）的标准导航只做三项归一
//     （去 aria-label="平台导航"、LOGO 渐变 id 换成参照页的、摘掉「项目管理」入口）后去空白逐字全等；被摘掉的入口另断言：恰好 1 个、紧跟「系统迭代」、
//     起始标签与 `<a href="/Sys_Build.html" class="nav-item active" aria-current="page" style="color:#d97706; font-weight:600;">` 逐字全等
//     （分项报 aria-current / 选中样式缺失，全等不成立另报）、恰好 1 个带 aria-hidden 的 svg 且去掉 aria-hidden 后与 app.js 里 SVG_ICONS.clipboard 字面量逐字相同
//     （取不到常量判红）、文字「项目管理」，以及入口整段（去空白）与「约定起始标签 + 带 aria-hidden 的图标 + 文字 + </a>」全等（只在前面各分项都没报问题时才另报）。
//     另查 assets/css/sysbuild.css：去掉 /* */ 注释后不得出现 .navbar / .nav-item / .nav-right / .nav-left / .nav-title /
//     .nav-logo / .nav-divider / .nav-dropdown(-*) / .fixed-header 类选择器（按点号开头的完整类名判，.sbui-nav-item 不误伤；文件读不到判红，命中给行号与该行内容；
//     类名黑名单，已知限制见 lib 里 navCssHits 的注释）。
//     自测对真实 HTML / css 在内存里做变异（不落盘）：HTML 反例必须真的改动内容（没改动就抛错）并命中预期失败信息；样式表反例断言命中的类名与条数（绿例为 0 条）。
//   S13 停用标识（#212 第一步 C1b 加的骨架；名单 RETIRED_IDENTIFIERS 随 C2–C8 的删除提交逐步填入，C2 已填入 17 个历史补录标识，C3 再填 11 个代录标识，C4 / C5 各填其名单，C6 填 141 个，C7 填 54 个）：
//     元素 { token, kind: 'table'|'action'|'event'|'path'|'file', from: 'C2'…'C8', lastClear?: { commit, where }, note }。
//     扫描面：routes/sysbuild/ 下全部 .js（跟随 --root）、public/assets/js/sysbuild-*.js、public/Sys_Build.html（公共目录取法与 S10 相同）。
//     RETIRED_SCHEMA_EXEMPT = true 时 schema.js 不扫（结构提交之前它还登记着旧表）；C8 结构提交把它改成 false。
//     匹配（JS 用 acorn tokenizer，注释不进 token）：table / action / event = 标识符 token 等值；字符串字面量、模板字面量静态片段与 HTML 文本
//     （先去掉 <!-- --> 与内联 <script> 的内容；内联脚本按 JS 分词）按词边界 (?<![A-Za-z0-9_])token(?![A-Za-z0-9_])——表名主要写在 SQL 串里，
//     字符串只做等值会漏掉 'INSERT INTO <表> …' 这类引用（主会话 C1b 收口改）；
//     path / file = 字符串字面量、模板静态片段按子串（HTML 文本同样按子串，否则 <script src="…"> 里的旧文件名漏扫）。
//     file 类的子串命中左侧加路径段边界：命中位置前一个字符必须是字符串开头或 '/'（'assets/js/x.js' 算；'sysbuild-x.js'、'a.x.js'、'a_x.js' 不算）；
//     .js 结尾的 file 类右侧不得紧跟标识符字符（'x.json' 里的 'x.js' 不算）。path 类仍是纯子串。
//     file 类 token 以 .js 结尾时再加一个判法（对应不带 .js 的 require）：只对以 ./ 或 ../ 开头的字符串 token 生效，去掉 .js 后的名字是它的
//     「完整最后一个路径段」才命中（'./x'、'../sysbuild/x' 算；裸写 'x'——如 registerTab('history')——、'/x'——如 URL 尾段——、'./x-y'、'./x.json'、'./xy' 不算）。
//     path 类覆盖完整字面量和静态路径段可恢复的直接拼接、模板字面量。路径段本身藏在变量或函数里时，由 xref-exports 调用方反查和浏览器用例覆盖。
//     已知局限：正则字面量不扫。
//     纯函数 scanRetired(名单, 文件内容表, schema 豁免) 单独可测；自检里有函数级正反例（不走子进程变异）。
//   S14 浏览器套件收尾等待（FB-2y，用户 Q15 = (b)；第 15 项）：scripts/lib/sysbuild-browser-suite.js 里 `.screenshot(` / `.unrouteAll(` / `.unroute(` / `.close(` / `.newContext(` / `.newPage(` / `.addInitScript(`（共 7 个名字）的调用只能出现在
//     boundedStep / stepOrThrow 的回调（第二实参的函数体）里（不论有无 await）；白名单只有 sql() 里 sqlite 的 `db.close(callback)` 一条（须带 `S14-allow:` 标记）。细则与残余见 scanBrowserSuite 上方的注释。
//     FB-2y-br2 追加：扫描名字加 `.newContext(` / `.newPage(` / `.addInitScript(`；boundedStep 体里须有 setTimeout( 与 Promise.race(；boundedStep / stepOrThrow 名字只许声明一次；
//     boundedStep / stepOrThrow 的期限实参 ≤ 120000 或登记的期限常量（常量本身须是顶层 const、≤ 120000 的数字字面量，且全文件无赋值）。
//     FB-2y-br3（MED-A）改成硬门：不再放行 `+` / `*` 组合与数量变量；唯一的组合期限是 `openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000`（token 序列全等、恰好出现 1 次，
//     openForClose 须单次 const 声明且初值 token 序列全等当前原文）；stepOrThrow 的定义与规范原文 token 序列全等（FB-2y-br4 MED-1：体内不许改写 / 遮蔽 ms，默认参数 ms = 15000 也在其中）。
//     FB-2y-br5：boundedStep 的定义在真实套件里同样钉成规范原文（J-2）；对 boundedStep / stepOrThrow 的赋值判红（J-1）；全等比较统一按 acorn token 序列（字符串里的空白保留）。
//     自检（selfTest 里的 S14 段）：真实文件全绿；在副本里加裸 `await page.close()` / `browser.close()` / `.screenshot(` / `.unrouteAll(` / `.unroute(`、先赋值再 await、Promise.race 里直接调、
//     computed 成员、借调 call / apply、非白名单行带 S14-allow 标记、boundedStep 定义缺失 / 重复，各自必须判红；boundedStep 回调体里的调用、白名单那一条必须是绿例。
//
// ── 自检 --self-test ───────────────────────────────────────────────────────────────────
//   ① 真实 routes/sysbuild/ 基线必须全绿；② 分类器自检：追加非法 JavaScript 的守卫副本必须判「异常」而不是检出；
//   ③ 正例：合规写法（含 S5 豁免、S2 合规条件、含 COMMIT 字样的中文提示）必须全绿，证明规则没有过严；
//   ④ 变异：把 routes/sysbuild/ 复制到私有临时目录，逐条注入违规，守卫以 --root 运行，只认「退出码 1 且输出含
//      该规则编号失败行（FAIL [Sx]）」为检出。汇总行格式 `N/M 通过`。
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const acorn = require('acorn');
const frontendStatic = require('./lib/sysbuild-frontend-static');

const argv = process.argv.slice(2);
const SELF_TEST = argv.includes('--self-test');
const DEFAULT_ROOT = path.join(__dirname, '..', 'routes', 'sysbuild');
const rootIdx = argv.indexOf('--root');
if (rootIdx >= 0 && (!argv[rootIdx + 1] || argv[rootIdx + 1].startsWith('--'))) {
  console.error('用法错误：--root 需要一个目录参数');
  process.exit(2);
}
const ROOT = rootIdx >= 0 ? path.resolve(argv[rootIdx + 1]) : DEFAULT_ROOT;

const RULES = [
  ['S0', '扫描面前提（可解析 / db.js 与 schema.js 在 / schema 导出 / 条件片段登记形态）'],
  ['S1', 'UPDATE 只写 UPDATABLE_COLUMNS 登记的表与列'],
  ['S2', '条件更新列的 UPDATE 带登记的 WHERE 条件片段'],
  ['S3', '无 DELETE / REPLACE INTO / INSERT OR REPLACE / DO UPDATE（唯一例外：db.js 删本连接临时表标记行）'],
  ['S4', '不用共享连接（dbXxxAsync / 非 db.js require sqlite 驱动 / module.require）'],
  ['S5', 'SQL 只经 q 助手（接收者白名单）'],
  ['S6', '.close( / processExit( / process.exit( 位置'],
  ['S7', '非 db.js 的字符串不得以事务控制关键字开头（关键字集合与 db.js 全等）'],
  ['S8', 'schema.js 只含 DDL'],
  ['S9', 'SQL 字符串不得含注释（/* 与 --）'],
  ['S10', '本模块前端采用 DOM / textContent，不直接写可执行 HTML 或动态代码'],
  ['S11', '项目管理页导航 = Quick_Log.html 的标准导航 + 「项目管理」一项（紧跟系统迭代、入口起始标签逐字全等、入口整段去空白全等、图标与 SVG_ICONS.clipboard 逐字相同）；sysbuild.css 不覆盖平台导航类名'],
  ['S12', '表单存储列只允许出现在 schema.js、entries-core.js、entry-forms.js'],
  ['S13', '停用标识与路由不再出现在 routes/sysbuild、本模块前端脚本和页面里'],
  ['S14', '浏览器套件里 .screenshot( / .unrouteAll( / .unroute( / .close( / .newContext( / .newPage( / .addInitScript( 只能出现在 boundedStep 的回调里（且位置只能是 await / return / 箭头表达式体，嵌套函数按位置继承）；boundedStep / stepOrThrow 实参不得展开、个数与回调形态固定；boundedStep 须有计时器竞速、名字只声明一次、期限实参受限（白名单：sql() 的 sqlite db.close 一条，标记只认真实注释；组合期限绑定主上下文关闭调用）'],
  ['S15', '浏览器套件里用例计通过只在唯一判定点：证据来源清单与登记原文全等、passed += 1 全文件恰一处且 if 条件全等、pageFor / buildPage 只往登记的证据载体 push、bodyFailed 恰一处声明与恰一处写入（await task(page) 所在 try 的 catch 第一句）'],
  ['S16', '发送意图只由登记的手动通知函数写入，每个调用显式给出 manual: true'],
];

// ── 文件清单与解析 ─────────────────────────────────────────────────────────────────────
function listJsFiles(root) {
  const out = [];
  (function rec(dir, rel) {
    const ents = fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const ent of ents) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) rec(path.join(dir, ent.name), r);
      else if (ent.isFile() && ent.name.endsWith('.js')) out.push(r);
    }
  }(root, ''));
  return out;
}

const PH = '\u0001'; // 模板字符串里 ${...} 在「视图文本」中的占位（单字符，下标与 SQL 扫描一致）

// 静态字符串：返回 { t, v }；t = 带 ${源码} 的文本（S3 白名单精确比较用），v = 带 PH 占位的文本（SQL 扫描用）。
function staticText(node, src) {
  if (node.type === 'Literal') return typeof node.value === 'string' ? { t: node.value, v: node.value } : null;
  if (node.type === 'TemplateLiteral') {
    let t = '';
    let v = '';
    node.quasis.forEach((q, i) => {
      const piece = q.value.cooked !== null && q.value.cooked !== undefined ? q.value.cooked : q.value.raw;
      t += piece;
      v += piece;
      if (i < node.expressions.length) {
        const e = node.expressions[i];
        t += `\${${src.slice(e.start, e.end)}}`;
        v += PH;
      }
    });
    return { t, v };
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const l = staticText(node.left, src);
    if (!l) return null;
    const r = staticText(node.right, src);
    return r ? { t: l.t + r.t, v: l.v + r.v } : null;
  }
  return null;
}

// 把一个已整体收集的静态字符串节点及其折叠成员（Binary '+' 的两侧、嵌套 Binary）标记为 folded；模板的插值表达式不标记。
function markFolded(node, folded) {
  folded.add(node);
  if (node.type === 'BinaryExpression') { markFolded(node.left, folded); markFolded(node.right, folded); }
}

function walk(node, visit) {
  if (visit(node) === false) return;
  for (const key of Object.keys(node)) {
    if (key === 'loc') continue;
    const val = node[key];
    if (Array.isArray(val)) {
      for (const c of val) if (c && typeof c.type === 'string') walk(c, visit);
    } else if (val && typeof val.type === 'string') {
      walk(val, visit);
    }
  }
}

// 解析一个文件，返回后续规则要用的信息；解析失败返回 { error }。
function parseFile(root, rel) {
  const src = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true });
  } catch (e) {
    return { rel, error: e.message, line: e.loc ? e.loc.line : 1 };
  }
  const info = { rel, src, ast, strings: [], calls: [], idents: [], fns: [], decls: [], regexNames: new Set() };
  const folded = new Set();
  walk(ast, (node) => {
    switch (node.type) {
      case 'Identifier':
        info.idents.push({ name: node.name, line: node.loc.start.line });
        break;
      case 'CallExpression':
        info.calls.push(node);
        break;
      case 'FunctionDeclaration':
        info.fns.push(node);
        break;
      case 'VariableDeclarator':
        info.decls.push(node);
        if (node.id.type === 'Identifier' && node.init) {
          const init = node.init;
          if ((init.type === 'Literal' && init.regex) || (init.type === 'NewExpression' && init.callee.type === 'Identifier' && init.callee.name === 'RegExp')) {
            info.regexNames.add(node.id.name);
          }
        }
        break;
      default:
        break;
    }
    if (node.type === 'Literal' || node.type === 'TemplateLiteral' || (node.type === 'BinaryExpression' && node.operator === '+')) {
      // H2（12 号审）：可折叠的拼接 / 模板整体只收集一次，但**子树照常遍历**——模板的 ${} 插值表达式里还有调用和别的字符串。
      //   已被整体收集的成员节点（folded）不再各自重复收集静态片段，其余节点（含插值里的）一律照常处理。
      //   本函数里不再有「收集后跳过子树」的分支（Literal 没有子树；原来对折叠 Binary 的 return false 就是 H2 的漏洞）。
      //   H2 的删分支证据（tmp/branch_check.js 的 H2 处理）是「重新引入整体收集后 return false 的退化」——把下面 BRANCH-H2 行改回
      //   `markFolded(node, folded); if (node.type !== 'TemplateLiteral') return false;` → H2 两条变异出现未判红；
      //   不是「删除一行」。单独删掉 markFolded 只会让成员节点被重复收集，不影响检出（只多报重复的失败行）。
      if (!folded.has(node)) {
        const st = staticText(node, src);
        if (st) {
          info.strings.push({ t: st.t, v: st.v, line: node.loc.start.line });
          markFolded(node, folded); // BRANCH-H2
        }
      }
    }
    return true;
  });
  return info;
}

// ── SQL 文本扫描（引号与括号层级）──────────────────────────────────────────────────────────
const QUOTE_CLOSE = { "'": "'", '"': '"', '`': '`', '[': ']' };
function scanSql(text) {
  const n = text.length;
  const depth = new Array(n).fill(0);
  const quoted = new Array(n).fill(false);
  let d = 0;
  let i = 0;
  while (i < n) {
    const ch = text[i];
    const close = QUOTE_CLOSE[ch];
    if (close) {
      let j = i + 1;
      for (;;) {
        if (j >= n) break;
        if (text[j] === close) {
          if (close !== ']' && text[j + 1] === close) { j += 2; continue; }
          break;
        }
        j += 1;
      }
      const end = Math.min(j, n - 1);
      for (let k = i; k <= end; k += 1) { quoted[k] = true; depth[k] = d; }
      i = end + 1;
      continue;
    }
    if (ch === '(') { depth[i] = d; d += 1; } else if (ch === ')') { d = Math.max(0, d - 1); depth[i] = d; } else { depth[i] = d; }
    i += 1;
  }
  return { depth, quoted };
}
const isWordChar = (c) => c !== undefined && /[A-Za-z0-9_]/.test(c);
// 从 from 起找第一个顶层（引号外、括号深度 0）的 ';' 或关键字 WHERE / RETURNING。
function findTopStop(text, sc, from) {
  for (let i = from; i < text.length; i += 1) {
    if (sc.quoted[i] || sc.depth[i] !== 0) continue;
    if (text[i] === ';') return { idx: i, word: ';' };
    if (isWordChar(text[i - 1])) continue;
    const m = /^(WHERE|RETURNING)\b/i.exec(text.slice(i, i + 10));
    if (m) return { idx: i, word: m[1].toUpperCase() };
  }
  return null;
}
function splitTopCommas(text, sc) {
  const items = [];
  let cur = 0;
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] === ',' && !sc.quoted[i] && sc.depth[i] === 0) { items.push(text.slice(cur, i)); cur = i + 1; }
  }
  items.push(text.slice(cur));
  return items;
}
const stripIdentQuotes = (s) => s.replace(/^["`[]/, '').replace(/["`\]]$/, '');
const UPDATE_RE = /\bUPDATE\s+(?:OR\s+(?:ROLLBACK|ABORT|REPLACE|FAIL|IGNORE)\s+)?(\S+?)(?:\s+(?:AS\s+)?\w+)?\s+SET\s/gi;

// 解析字符串视图里的全部 UPDATE，返回 [{ idx, table, cols, where, problems }]。
function analyseUpdates(v) {
  const out = [];
  const covered = [];
  for (const m of v.matchAll(UPDATE_RE)) {
    covered.push([m.index, m.index + 6]);
    const table = stripIdentQuotes(m[1]);
    const problems = [];
    const rest = v.slice(m.index + m[0].length);
    const sc = scanSql(rest);
    const stop = findTopStop(rest, sc, 0);
    const setEnd = stop ? stop.idx : rest.length;
    const cols = [];
    for (const item of splitTopCommas(rest.slice(0, setEnd), sc)) {
      const it = item.trim();
      const cm = /^("[^"]+"|`[^`]+`|\[[^\]]+\]|[A-Za-z_][A-Za-z0-9_]*)\s*=/.exec(it);
      if (cm) cols.push(stripIdentQuotes(cm[1]));
      else problems.push(`SET 项无法静态解析列名: ${it.slice(0, 40).replace(/\u0001/g, '${…}')}`); // BRANCH-B
    }
    let where = null;
    if (stop && stop.word === 'WHERE') {
      const part = rest.slice(stop.idx + 5);
      const sc2 = scanSql(part);
      const stop2 = findTopStop(part, sc2, 0);
      where = part.slice(0, stop2 ? stop2.idx : part.length);
    }
    out.push({ idx: m.index, table, cols, where, problems });
  }
  // 兜底（M1）：不分大小写的 `UPDATE … SET`（间隔 80 字符内），凡命中而上面的完整句式没覆盖的，写法无法解析 ⇒ 判红。
  //   不含 SET 的英文提示（please update the record）不命中。
  for (const m of v.matchAll(/\bUPDATE\b[\s\S]{0,80}?\bSET\b/gi)) {
    if (!covered.some(([a, b]) => m.index >= a && m.index < b)) out.push({ idx: m.index, table: null, cols: [], where: null, problems: [`UPDATE 句式无法解析: ${v.slice(m.index, m.index + 40).replace(/\u0001/g, '${…}')}`] }); // BRANCH-A
  }
  return out;
}

// 条件更新的 WHERE 白名单文法（12-R M1）。WHERE（引号外）必须能切成以顶层 AND 连接的若干项，每一项都是下列简单形态之一，
//   且登记的条件片段恰为其中一项。CASE / BETWEEN / OR / 括号 / 函数调用 / 子查询 / 模板插值 / 引号外的任何别的写法都不在文法里，
//   一律判红——不再逐个追加特例（12 号审的引号伪造、12-R 的 CASE 与 BETWEEN 吞 AND 都是同一类：深度 0 ≠ 属于最外层合取链）。
//   本文法替代了第二、三批的「深度 0 / 顶层 OR / 插值 / 引号对齐 / AND 运算符」逐项判断（二选一取白名单：白名单把那些情形全部覆盖，
//   且判定面更小）。
//   字面量项（第四项）不允许任何空白与 `=`（L-1）：比较前的归一化（`\s+` 折叠、`=` 两侧补空格）对整个 WHERE 生效，只有在
//   引号外才是安全的；字面量里禁掉会被归一化改写的字符，就不必区分引号内外。`[^'"\u0001\s=]` 里 `\s` 含 Unicode 空白。
//   字符类里的 `=` 在当前归一顺序（normEq 先把 `=` 补成 ` = `）下是冗余防线：补出来的空格已经让含 `=` 的字面量匹配不上字符类，
//   只禁空白就能拒掉含 `=` 的字面量，所以 `=` 这一项无法独立变异（去掉它任何用例都不会变红）；保留它是为了归一顺序将来变动时不放宽。
const SQL_IDENT = '[A-Za-z_][A-Za-z0-9_]*';
const WHERE_ITEM_RES = [
  new RegExp(`^${SQL_IDENT} = \\?$`),
  new RegExp(`^${SQL_IDENT} IS NULL$`, 'i'),
  new RegExp(`^${SQL_IDENT} IS NOT NULL$`, 'i'),
  new RegExp(`^${SQL_IDENT} = '[^'"\\u0001\\s=]*'$`),
  new RegExp(`^${SQL_IDENT} = -?\\d+$`),
];
// 归一化：whereHasConjunct 与 S0 的登记片段校验共用同一套（\s+ 折叠、trim、= 两侧补空格），保证两处口径一致。
const collapseWs = (s) => s.replace(/\s+/g, ' ').trim();
const normEq = (s) => s.replace(/\s*=\s*/g, ' = ');
// S0（R-2）：登记片段是否为非空字符串且归一后恰好匹配 WHERE_ITEM_RES 的某一项。
const conditionFragmentOk = (frag) => typeof frag === 'string' && frag.trim() !== '' && WHERE_ITEM_RES.some((re) => re.test(normEq(collapseWs(frag))));
// 返回 'ok' | 'missing'（没有 WHERE 或不含片段）| 'not-simple'（WHERE 不是白名单文法的简单 AND 链，或片段不是其中一项）。
function whereHasConjunct(where, fragment) {
  if (where === null) return 'missing';
  if (typeof fragment !== 'string') return 'not-simple'; // BRANCH-WF（纵深防御：非字符串片段直接判红结果，不抛异常；S0 才是权威判定）
  const w = collapseWs(where);
  const frag = collapseWs(fragment);
  const norm = normEq;
  if (!norm(w).includes(norm(frag))) return 'missing';
  // 按引号外的 AND 切项（引号里的 AND 字样属于字面量）。
  const sc = scanSql(w);
  const items = [];
  let cur = 0;
  for (let i = 0; i < w.length; i += 1) {
    if (sc.quoted[i] || isWordChar(w[i - 1]) || !/^AND\b/i.test(w.slice(i, i + 4))) continue;
    items.push(w.slice(cur, i).trim());
    cur = i + 3;
    i += 2;
  }
  items.push(w.slice(cur).trim());
  for (const it of items.map(norm)) if (!WHERE_ITEM_RES.some((re) => re.test(it))) return 'not-simple'; // BRANCH-W
  if (!items.some((it) => norm(it) === norm(frag))) return 'not-simple'; // BRANCH-WE
  return 'ok';
}

// ── 扫描主体 ─────────────────────────────────────────────────────────────────────────────
const lineAt = (s, idx) => s.line + (s.v.slice(0, idx).match(/\n/g) || []).length;
const TXN_WHITELIST_TEXT = 'DELETE FROM ${TXN_MARK_TABLE} WHERE seq = ?';
const SQL_METHODS = new Set(['run', 'all', 'exec', 'prepare', 'each', 'get']);
// 事务控制关键字集合：必须与 db.js 的 TXN_CONTROL_KEYWORDS 全等（M2 硬门在 scan 里按 db.js AST 核对）。
const TXN_KEYWORDS = ['begin', 'commit', 'end', 'rollback', 'savepoint', 'release'];
// END 的唯一豁免（M2 收窄，12 号审）：字符串全文恰为小写 `end`（不 trim、不带分号、不变大小写）——真实代码里 stream 的 'end'
//   事件名（attachments.js hashFile 的 s.on('end', …)）与它同形，无法区分，围栏又不允许改那一行。其余一切以 end 开头的
//   写法（`end;`、`eNd`、` end`、`END`、`end transaction`）跳过前导空白 / 分号 / 注释后一律判红。
const TXN_KEYWORD_RE = new RegExp(`^(${TXN_KEYWORDS.filter((k) => k !== 'end').join('|')})\\b`, 'i');
const txnKeywordAtStart = (t) => {
  const m = TXN_KEYWORD_RE.exec(t);
  if (m) return m[1];
  if (/^end\b/i.test(t)) return 'END'; // BRANCH-M2e
  return null;
};
const UPSERT_PATTERNS = [
  [/\bREPLACE\s+INTO\b/gi, 'REPLACE INTO'],
  [/\bINSERT\s+OR\s+REPLACE\b/gi, 'INSERT OR REPLACE'],
  [/\bDO\s+UPDATE\b/gi, 'ON CONFLICT … DO UPDATE'],
];
const SQLITE_DRIVER_RE = /^(better-sqlite3|sqlite3|node:sqlite)(\/|$)/;

function memberName(callee) {
  if (callee.type !== 'MemberExpression') return null;
  if (!callee.computed && callee.property.type === 'Identifier') return callee.property.name;
  if (callee.computed && callee.property.type === 'Literal' && typeof callee.property.value === 'string') return callee.property.value;
  return null;
}
const MANUAL_SEND_FUNCTIONS = Object.freeze({
  'work.js': ['notifyTaskAssignee', 'notifyTaskReviewer'],
  'initiation-notify.js': ['sendInitiationNotifications'],
  'manual-notify.js': ['enqueueManualProjectIntent'],
  'item-notify.js': ['enqueueManualItemIntent'],
});
function inspectManualSends(ast, rel) {
  const name = 'enqueueSendIntent';
  const allowed = MANUAL_SEND_FUNCTIONS[rel] || [];
  const issues = [];
  const issue = (node, msg) => issues.push({ rule:'S16', file:rel, line:node.loc.start.line, msg });
  function visit(node, parent, grand, owner) {
    if (!node || typeof node.type !== 'string') return;
    if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') && node.id) owner = node.id.name;
    const namedMember = memberName(node) === name;
    const namedId = node.type === 'Identifier' && node.name === name;
    if (namedMember || namedId) {
      if (parent?.type === 'CallExpression' && parent.callee === node) {
        if (!allowed.includes(owner)) issue(node, '发送意图调用位于手动函数白名单之外：' + (owner || '顶层'));
        const arg = parent.arguments[1];
        const props = arg?.type === 'ObjectExpression' ? arg.properties : [];
        let manual = false;
        for (const prop of props) {
          if (prop.type === 'SpreadElement' || prop.computed) manual = false;
          else if ((prop.key.name || prop.key.value) === 'manual') {
            manual = prop.kind === 'init' && prop.value.type === 'Literal' && prop.value.value === true;
          }
        }
        if (!manual) issue(node, '发送意图的对象实参须显式给出 manual: true，后续属性不能覆盖该值');
      } else {
        const memberKey = namedId && parent?.type === 'MemberExpression' && parent.property === node && !parent.computed;
        const declaration = rel === 'notify-core.js' && parent?.type === 'FunctionDeclaration' && parent.id === node;
        const shorthand = parent?.type === 'Property' && parent.shorthand;
        const binding = shorthand && grand?.type === 'ObjectPattern';
        const exported = rel === 'notify-core.js' && shorthand && grand?.type === 'ObjectExpression';
        if (!(memberKey || declaration || binding || exported)) issue(node, '发送意图函数只能直接调用，不得另取别名或转交');
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const child = node[key];
      if (Array.isArray(child)) for (const entry of child) visit(entry, node, parent, owner);
      else visit(child, node, parent, owner);
    }
  }
  visit(ast, null, null, '');
  return issues;
}
function leadingKeywordText(v) {
  let s = v;
  for (;;) {
    const t = s.replace(/^[\s;]+/, '');
    if (t.startsWith('--')) { const nl = t.indexOf('\n'); s = nl < 0 ? '' : t.slice(nl + 1); continue; }
    if (t.startsWith('/*')) { const end = t.indexOf('*/'); s = end < 0 ? '' : t.slice(end + 2); continue; }
    return t;
  }
}

function scan(root) {
  const findings = [];
  const add = (rule, file, line, msg) => findings.push({ rule, file, line, msg });
  const rels = listJsFiles(root);
  const files = [];
  for (const rel of rels) {
    // L1：列名出现位置采用源码文件白名单，含注释，新增读取必须经表单助手。
    if (!['schema.js', 'entries-core.js', 'entry-forms.js'].includes(rel)) {
      const source = fs.readFileSync(path.join(root, rel), 'utf8').replace(/\r\n/g, '\n');
      source.split('\n').forEach((line, i) => {
        if (line.includes('routing_json')) add('S12', rel, i + 1, '表单存储列必须经 entry-forms.js 读取');
      });
    }
    const f = parseFile(root, rel);
    if (f.error) add('S0', rel, f.line, `无法解析: ${f.error}`);
    else files.push(f);
  }
  if (!rels.includes('db.js')) add('S0', '.', 0, '扫描面缺 db.js'); // BRANCH-E2
  if (!rels.includes('schema.js')) add('S0', '.', 0, '扫描面缺 schema.js');

  let schema = null;
  if (rels.includes('schema.js')) {
    try {
      // eslint-disable-next-line global-require, import/no-dynamic-require
      schema = require(path.join(root, 'schema.js'));
      // codex 14 号 M-1：两个导出都必须是非 null、非数组的对象（导出 [] 会让 S1/S2 静默失效）；UPDATABLE_COLUMNS 每个表值须是字符串数组。
      const isPlainObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
      if (!isPlainObj(schema.UPDATABLE_COLUMNS)) throw new Error('缺 UPDATABLE_COLUMNS（必须是非 null、非数组的对象）'); // BRANCH-E1a
      if (!isPlainObj(schema.CONDITIONAL_UPDATES)) throw new Error('缺 CONDITIONAL_UPDATES（必须是非 null、非数组的对象）'); // BRANCH-E1b
      for (const [t, cols] of Object.entries(schema.UPDATABLE_COLUMNS)) if (!Array.isArray(cols) || !cols.every((c) => typeof c === 'string')) throw new Error(`UPDATABLE_COLUMNS.${t} 必须是字符串数组`); // BRANCH-E1c
    } catch (e) {
      schema = null;
      add('S0', 'schema.js', 0, `schema 加载失败: ${e.message}`);
    }
  }
  // ── S0 硬门（R-2，codex 13 号；预筛 LOW-1 收紧）：CONDITIONAL_UPDATES 的整表值必须是非 null、非数组的对象；
  //    表名必须是 UPDATABLE_COLUMNS 的键；列名必须在该表 UPDATABLE_COLUMNS 登记列内；登记片段必须是 WHERE_ITEM_RES 里的单个简单项 ──
  //    非法片段（非字符串 / 空 / 不在文法里）记进 badFrag，S2 对它们跳过（codex 14 号 M-2：不让 whereHasConjunct 在非字符串上抛异常，S0 照常输出）。
  const badFrag = new Set();
  if (schema) {
    for (const [table, cols] of Object.entries(schema.CONDITIONAL_UPDATES)) {
      const isObj = cols !== null && typeof cols === 'object' && !Array.isArray(cols);
      if (!isObj) add('S0', 'schema.js', 0, `CONDITIONAL_UPDATES.${table} 的整表登记值必须是对象（列名 → 条件片段），实际 ${Array.isArray(cols) ? '数组' : cols === null ? 'null' : typeof cols}`); // BRANCH-S0G
      const regs = isObj ? Object.entries(cols) : [];
      const registered = schema.UPDATABLE_COLUMNS[table];
      if (!Array.isArray(registered)) add('S0', 'schema.js', 0, `CONDITIONAL_UPDATES 的表 ${table} 不在 UPDATABLE_COLUMNS`); // BRANCH-S0T
      for (const [col, frag] of regs) {
        if (Array.isArray(registered) && !registered.includes(col)) add('S0', 'schema.js', 0, `CONDITIONAL_UPDATES.${table} 的列 ${col} 不在该表 UPDATABLE_COLUMNS 登记列内（登记: ${registered.join(', ')}）`); // BRANCH-S0C
        if (!conditionFragmentOk(frag)) badFrag.add(`${table}.${col}`);
        if (!conditionFragmentOk(frag)) add('S0', 'schema.js', 0, `CONDITIONAL_UPDATES.${table}.${col} 的登记片段 ${JSON.stringify(frag)} 不是单个白名单文法项（非空字符串，形如 <标识符> = ? / IS [NOT] NULL / = '<不含空白与 = 的字面量>' / = <整数>；含 AND、空白或 = 的字面量都不行）`); // BRANCH-S0F
      }
    }
  }
  const dbFile = files.find((f) => f.rel === 'db.js');

  for (const f of files) {
    findings.push(...inspectManualSends(f.ast, f.rel));
    // ── S1 / S2：UPDATE（schema.js 不扫）──
    if (f.rel !== 'schema.js' && schema) {
      for (const s of f.strings) {
        for (const u of analyseUpdates(s.v)) {
          const line = lineAt(s, u.idx);
          for (const p of u.problems) add('S1', f.rel, line, p);
          if (u.table === null) continue;
          const allowed = schema.UPDATABLE_COLUMNS[u.table];
          if (!Array.isArray(allowed)) {
            add('S1', f.rel, line, `UPDATE 目标表 ${u.table.replace(/\u0001/g, '${…}')} 不在 schema.UPDATABLE_COLUMNS`);
            continue;
          }
          for (const c of u.cols) {
            if (!allowed.includes(c)) add('S1', f.rel, line, `UPDATE ${u.table} SET 的列 ${c} 不在登记列内（登记: ${allowed.join(', ')}）`);
          }
          const cond = schema.CONDITIONAL_UPDATES[u.table] || {};
          const required = {
            sysbuild_tasks: 'rev',
            sysbuild_task_confirm_rounds: 'status',
            sysbuild_task_confirm_votes: 'status',
          }[u.table];
          if (u.table === 'sysbuild_tasks' && !u.cols.includes('rev')) {
            add('S2', f.rel, line, 'UPDATE sysbuild_tasks 必须更新 rev');
          }
          const conditionCols = required ? new Set([...u.cols, required]) : u.cols;
          for (const c of conditionCols) {
            if (!Object.prototype.hasOwnProperty.call(cond, c)) continue;
            if (badFrag.has(`${u.table}.${c}`)) continue; // BRANCH-S2S（与 BRANCH-WF 互为两层防线，成对删除自检；登记片段已在 S0 判红，S2 不重复）
            const r = whereHasConjunct(u.where, cond[c]);
            if (r === 'missing') add('S2', f.rel, line, `UPDATE ${u.table} SET ${c} 的 WHERE 缺登记条件片段 ${JSON.stringify(cond[c])}`);
            else if (r === 'not-simple') add('S2', f.rel, line, `UPDATE ${u.table} SET ${c}：条件更新的 WHERE 只允许简单 AND 链（白名单文法：<标识符> = ? / IS NULL / IS NOT NULL / = '<字面量，不含空白与 =>' / = <整数>，且恰含 ${JSON.stringify(cond[c])} 一项）: ${(u.where || '').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/\u0001/g, '${…}')}`);
          }
        }
      }
    }

    // ── S3：DELETE FROM / 整行替换（schema.js 也扫）──
    for (const s of f.strings) {
      for (const m of s.v.matchAll(/\bDELETE\s+FROM\b/gi)) {
        const whole = f.rel === 'db.js' && s.t.trim() === TXN_WHITELIST_TEXT;
        if (!whole) add('S3', f.rel, lineAt(s, m.index), `出现 DELETE FROM（只允许 db.js 里的 ${TXN_WHITELIST_TEXT}）: ${s.v.slice(m.index, m.index + 50).replace(/\u0001/g, '${…}')}`);
      }
      for (const [re, label] of UPSERT_PATTERNS) {
        for (const m of s.v.matchAll(re)) add('S3', f.rel, lineAt(s, m.index), `出现 ${label}（整行替换 / upsert 一律禁用）: ${s.v.slice(m.index, m.index + 50).replace(/\u0001/g, '${…}')}`);
      }
    }

    // ── S4 ──
    for (const id of f.idents) {
      if (id.name === 'dbRunAsync' || id.name === 'dbGetAsync' || id.name === 'dbAllAsync') add('S4', f.rel, id.line, `出现共享连接助手 ${id.name}`);
    }
    for (const s of f.strings) {
      if (s.t === 'dbRunAsync' || s.t === 'dbGetAsync' || s.t === 'dbAllAsync') add('S4', f.rel, s.line, `字符串里出现共享连接助手 ${s.t}`); // BRANCH-D
    }
    for (const c of f.calls) {
      if (c.callee.type === 'MemberExpression' && c.callee.object.type === 'Identifier' && c.callee.object.name === 'module' && memberName(c.callee) === 'require') add('S4', f.rel, c.loc.start.line, '不得 module.require(（绕过 require 名单）'); // BRANCH-L3b
      if (f.rel !== 'db.js' && c.callee.type === 'Identifier' && c.callee.name === 'require' && c.arguments[0]) {
        const st = staticText(c.arguments[0], f.src);
        if (st && SQLITE_DRIVER_RE.test(st.t)) add('S4', f.rel, c.loc.start.line, `非 db.js 不得 require('${st.t}')`); // BRANCH-L3a
      }
    }

    // ── S5：调用者口径见头注释（db.js、schema.js 除外）──
    if (f.rel !== 'db.js' && f.rel !== 'schema.js') {
      for (const c of f.calls) {
        const name = memberName(c.callee);
        if (!name || !SQL_METHODS.has(name)) continue;
        const obj = c.callee.object;
        if (obj.type === 'Literal' && obj.regex) continue;
        const recv = obj.type === 'Identifier' ? obj.name : null;
        if (recv !== null && f.regexNames.has(recv)) continue;
        const line = c.loc.start.line;
        if (name === 'get') {
          if (recv === 'q') continue;
          if (recv === 'router') {
            const a0 = c.arguments[0] ? staticText(c.arguments[0], f.src) : null;
            if (a0 && a0.t.startsWith('/')) continue;
            add('S5', f.rel, line, 'router.get( 首个实参不是以 / 开头的路径字符串');
            continue;
          }
        } else if (recv === 'q') {
          continue;
        }
        add('S5', f.rel, line, `.${name}( 的接收者是 ${recv === null ? `${obj.type} 表达式` : recv}，只允许 q${name === 'get' ? ' 或 router' : ''}`);
      }
    }

    // ── S6 ──
    const fnRange = (n) => { const d = f.fns.find((x) => x.id && x.id.name === n); return d ? [d.start, d.end] : null; };
    const inRange = (pos, r) => !!r && pos >= r[0] && pos < r[1];
    const rFault = f.rel === 'db.js' ? fnRange('closeFaultedConnOnce') : null;
    const rUnpub = f.rel === 'db.js' ? fnRange('closeUnpublished') : null;
    if (f.rel === 'db.js') {
      if (!rFault) add('S6', f.rel, 0, '缺函数 closeFaultedConnOnce'); // BRANCH-F1
      if (!rUnpub) add('S6', f.rel, 0, '缺函数 closeUnpublished'); // BRANCH-F2
    }
    const rExitDefault = (() => {
      if (f.rel !== 'db.js') return null;
      const d = f.decls.find((x) => x.id.type === 'Identifier' && x.id.name === 'processExit' && x.init);
      return d ? [d.init.start, d.init.end] : null;
    })();
    for (const c of f.calls) {
      const callee = c.callee;
      const line = c.loc.start.line;
      const name = callee.type === 'Identifier' ? callee.name : memberName(callee);
      if (name === 'close' && callee.type === 'MemberExpression') {
        if (!(inRange(c.start, rFault) || inRange(c.start, rUnpub))) add('S6', f.rel, line, '.close( 只允许出现在 db.js 的 closeFaultedConnOnce / closeUnpublished 函数体内');
      }
      if (name === 'processExit') {
        if (!inRange(c.start, rFault)) add('S6', f.rel, line, 'processExit( 只允许出现在 db.js 的 closeFaultedConnOnce 函数体内');
      }
      if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'process' && name === 'exit') {
        if (!inRange(c.start, rExitDefault)) add('S6', f.rel, line, 'process.exit( 只允许出现在 db.js 的 processExit 默认值初始化表达式内');
      }
    }

    // ── S7 ──
    if (f.rel !== 'db.js') {
      for (const s of f.strings) {
        if (s.v === 'end') continue; // 唯一豁免：全文恰为小写 end（stream 事件名）
        const kw = txnKeywordAtStart(leadingKeywordText(s.v));
        if (kw) add('S7', f.rel, s.line, `字符串以事务控制关键字 ${kw.toUpperCase()} 开头: ${s.v.slice(0, 40).replace(/\u0001/g, '${…}')}`);
      }
    }

    // ── S9：SQL 字符串不得含注释（H1，12 号审）──
    for (const s of f.strings) {
      if (f.rel === 'db.js' && (s.t === '--' || s.t === '/*')) continue; // 精确白名单（isTxnControlSql 跳过注释用），个数在下面核对
      const m = /\/\*|--/.exec(s.v);
      if (m) add('S9', f.rel, lineAt(s, m.index), `字符串含 SQL 注释标记 ${m[0]}（注释让词法扫描失去可靠性，说明写在 JS 注释里）: ${s.v.slice(Math.max(0, m.index - 10), m.index + 30).replace(/\u0001/g, '${…}')}`); // BRANCH-S9
    }

    // ── S8：schema.js 只含 DDL（L4）──
    if (f.rel === 'schema.js') {
      for (const c of f.calls) {
        const name = memberName(c.callee);
        if (name && SQL_METHODS.has(name)) add('S8', f.rel, c.loc.start.line, `schema.js 里不得有 .${name}( 调用（只含 DDL）`);
      }
      for (const s of f.strings) {
        const hit = [
          [/\bUPDATE\b[\s\S]{0,80}?\bSET\b/i, 'UPDATE…SET'], [/\bDELETE\b/i, 'DELETE'], [/\bREPLACE\s+INTO\b/i, 'REPLACE INTO'], [/\bINSERT\b/i, 'INSERT'],
        ].find(([re]) => re.test(s.v));
        if (hit) add('S8', f.rel, s.line, `schema.js 的字符串里不得有 ${hit[1]}（只含 DDL）: ${s.v.slice(0, 40).replace(/\u0001/g, '${…}')}`);
      }
    }
  }

  // ── S3 白名单：恰好 1 条 + 临时表常量 ──
  if (dbFile) {
    let n = 0;
    for (const s of dbFile.strings) if (/\bDELETE\s+FROM\b/i.test(s.v) && s.t.trim() === TXN_WHITELIST_TEXT) n += 1;
    if (n !== 1) add('S3', 'db.js', 0, `白名单例外（${TXN_WHITELIST_TEXT}）应恰好 1 条，实际 ${n} 条`);
    const d = dbFile.decls.find((x) => x.id.type === 'Identifier' && x.id.name === 'TXN_MARK_TABLE');
    if (!d || !d.init || d.init.type !== 'Literal' || d.init.value !== 'temp.sysbuild_txn_mark') {
      add('S3', 'db.js', d ? d.loc.start.line : 0, "白名单前提：db.js 的 TXN_MARK_TABLE 必须是字面量 'temp.sysbuild_txn_mark'（本连接临时表）");
    }
    // ── S9 白名单：db.js 里全文恰为 '--' 与 '/*' 的字面量各恰 1 处 ──
    for (const mark of ['--', '/*']) {
      const cnt = dbFile.strings.filter((s) => s.t === mark).length;
      if (cnt !== 1) add('S9', 'db.js', 0, `白名单字面量 ${JSON.stringify(mark)} 应恰好 1 处，实际 ${cnt} 处`); // BRANCH-S9W
    }
    // ── S7 硬门（M2）：守卫的事务控制关键字集合与 db.js 的 TXN_CONTROL_KEYWORDS 全等（取 AST 字面量，不 require）──
    const kd = dbFile.decls.find((x) => x.id.type === 'Identifier' && x.id.name === 'TXN_CONTROL_KEYWORDS');
    const arr = kd && kd.init && kd.init.type === 'NewExpression' && kd.init.callee.type === 'Identifier' && kd.init.callee.name === 'Set'
      && kd.init.arguments[0] && kd.init.arguments[0].type === 'ArrayExpression' ? kd.init.arguments[0].elements : null;
    const dbKw = arr && arr.every((e) => e && e.type === 'Literal' && typeof e.value === 'string') ? arr.map((e) => e.value.toLowerCase()) : null;
    if (!dbKw) add('S7', 'db.js', kd ? kd.loc.start.line : 0, '无法从 db.js 取 TXN_CONTROL_KEYWORDS（应为 new Set([字符串字面量…])），关键字全等核对做不了');
    else if (dbKw.length !== new Set(dbKw).size || dbKw.length !== TXN_KEYWORDS.length || !TXN_KEYWORDS.every((k) => dbKw.includes(k))) add('S7', 'db.js', kd.loc.start.line, `db.js 的 TXN_CONTROL_KEYWORDS [${dbKw.join(', ')}] 与守卫的关键字集合 [${TXN_KEYWORDS.join(', ')}] 不全等`); // BRANCH-M2
  }
  return { findings, fileCount: files.length, rels };
}

// ── S13 停用标识（#212 第一步 C1b 骨架）─────────────────────────────────────────────────
// 名单随删除提交逐步填入：元素 { token, kind, from, lastClear?, note }；名单为空时 S13 恒通过。lastClear / note 只给人看，不参与判定。
const RETIRED_KINDS = ['table', 'action', 'event', 'path', 'file'];
const RETIRED_FROM_RE = /^(?:C[2-8]|B2\.[23]|B3\.3)$/;
// 填名单注意：元素的 note / lastClear 里不要写字符序列 `]);`——自检的端到端块用正则截取这整段声明，遇到它会提前截断（会判红，不会假绿）。
const RETIRED_IDENTIFIERS = Object.freeze([
  { token: 'sysbuild_invitations', kind: 'table', from: 'B2.3', note: '#212 邀请表退出' },
  { token: 'invitationKind', kind: 'action', from: 'B2.3', note: '#212 邀请类型退出' },
  { token: 'invitationStatus', kind: 'action', from: 'B2.3', note: '#212 邀请状态退出' },
  { token: '/my/invitations', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/parties/:pid/appointments', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/parties/:pid/delegations', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/appointments/:apid/withdraw', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/delegations/:did/approve', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/delegations/:did/reject', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/delegations/:did/withdraw', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/delegations/:did/accept', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: '/sysbuild/delegations/:did/decline', kind: 'path', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'member_invited', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'member_joined', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'invitation_accepted', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'invitation_declined', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'invitation_withdrawn', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'appointment_proposed', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'appointment_rejected', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'appointment_withdrawn', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_proposed', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_approved', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_rejected', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_withdrawn', kind: 'event', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'appointment_propose', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'appointment_withdraw', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_propose', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_approve', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_reject', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_withdraw', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_accept', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'delegation_decline', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'invitation_accept', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'invitation_decline', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'myInvitationItems', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'INVITATION_SELECT', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'enqueueMemberIntent', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'pending_invitation_count', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'pendingInvitations', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'hasPendingProposal', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'pendingMemberRow', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  { token: 'withdrawInvitationsOfInviter', kind: 'action', from: 'B2.2', note: '#212 直接指定后退出' },
  // C2（删 S6 历史补录）：生效清单 v1.2 第六节的 17 个标识
  { token: 'sysbuild_history_imports', kind: 'table', from: 'C2', note: 'C2 后扫描面里只剩 schema.js（C8 前豁免）；C8 删表' },
  { token: 'history_window_open', kind: 'action', from: 'C2', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'history_window_close', kind: 'action', from: 'C2', note: '同上' },
  { token: 'history_window_reopen', kind: 'action', from: 'C2', note: '同上' },
  { token: 'history_confirmation_record', kind: 'action', from: 'C2', note: '同上' },
  { token: 'history_fact_import', kind: 'action', from: 'C2', note: '同上' },
  { token: 'history_window_opened', kind: 'event', from: 'C2', note: 'events.js 登记；前端 page.js 事件文案同删' },
  { token: 'history_window_closed', kind: 'event', from: 'C2', note: '同上' },
  { token: 'history_window_reopened', kind: 'event', from: 'C2', note: '同上' },
  { token: 'history_confirmation_recorded', kind: 'event', from: 'C2', note: '另一写点 confirm-core 的历史补录分支同提交删' },
  { token: 'history_fact_imported', kind: 'event', from: 'C2', note: '另一读点 confirm-core.submittedNodePlans 的后备同提交删' },
  { token: '/sysbuild/projects/:id/history-window', kind: 'path', from: 'C2', note: '原 history.js 的窗口端点' },
  { token: '/sysbuild/projects/:id/history-window/events', kind: 'path', from: 'C2', note: '原 history.js 的窗口事件读接口' },
  { token: '/sysbuild/projects/:id/history-confirmations', kind: 'path', from: 'C2', note: '原 history.js 的历史补录写读端点' },
  { token: '/sysbuild/projects/:id/history-imports', kind: 'path', from: 'C2', note: '原 history.js 的历史事实导入端点' },
  { token: 'history.js', kind: 'file', from: 'C2', note: 'routes/sysbuild/history.js 整文件删' },
  { token: 'sysbuild-history.js', kind: 'file', from: 'C2', note: '前端页签脚本；history.js 的左边界判定不会命中它，两个都登记' },
  // C3（删 S9 代录与无账号成员）：生效清单 v1.3 第六节的 11 个标识
  { token: 'confirm_proxy', kind: 'action', from: 'C3', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'appointment_proxy_accept', kind: 'action', from: 'C3', note: '同上' },
  { token: 'delegation_proxy', kind: 'action', from: 'C3', note: '同上' },
  { token: 'entry_conclusion_proxy', kind: 'action', from: 'C3', note: '同上（骨架判 C6，本清单提前）' },
  { token: 'confirm_proxy_recorded', kind: 'event', from: 'C3', note: 'events.js 登记；前端 sysbuild-page.js 事件文案同删' },
  { token: 'appointment_proxy_accepted', kind: 'event', from: 'C3', note: '同上' },
  { token: 'delegation_proxy_granted', kind: 'event', from: 'C3', note: '同上' },
  { token: 'delegation_proxy_accepted', kind: 'event', from: 'C3', note: '同上' },
  { token: '/sysbuild/confirm-tasks/:tid/proxy', kind: 'path', from: 'C3', note: '原 confirm.js 的代录端点' },
  { token: '/sysbuild/appointments/:apid/proxy-accept', kind: 'path', from: 'C3', note: '原 membership.js 的任职接受代录端点' },
  { token: '/sysbuild/delegations/:did/proxy', kind: 'path', from: 'C3', note: '原 membership.js 的授权代录端点' },
  // C4（删 S5 上线交接）：生效清单 v1.2 第六节的 4 个标识（不登记：GET /sysbuild/batches/:bid/handover、页签键 handover、确认用途 handover_accept_issue / handover_no_further、对象类型 handover、阻塞原因代码，见清单第六节）
  { token: 'handover_request', kind: 'action', from: 'C4', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'handover_requested', kind: 'event', from: 'C4', note: 'events.js 登记；前端 sysbuild-page.js 事件文案同删' },
  { token: 'handover_replied', kind: 'event', from: 'C4', note: '同上' },
  { token: '/sysbuild/batches/:bid/handover/requests', kind: 'path', from: 'C4', note: '原 golive.js 的发起交接确认端点' },
  // C5（删 S1 正式变更）：生效清单 v1.4 第六节名单（路由 4 条、文件 2 个、表单种类 2 个、事件 5 个、动作规则键与办理动作 4 个、待办类别 1 个、导出名 19 个）
  { token: '/sysbuild/projects/:id/changes', kind: 'path', from: 'C5', note: '原 changes.js 的建变更与列表端点' },
  { token: '/sysbuild/changes/:cid', kind: 'path', from: 'C5', note: '原 changes.js 的变更详情端点（子串口径同时覆盖 /new-version 与 /submit）' },
  { token: '/sysbuild/changes/:cid/new-version', kind: 'path', from: 'C5', note: '原 changes.js 的出新版本端点' },
  { token: '/sysbuild/changes/:cid/submit', kind: 'path', from: 'C5', note: '原 confirm.js 的变更提交端点' },
  { token: 'changes.js', kind: 'file', from: 'C5', note: 'routes/sysbuild/changes.js 整文件删' },
  { token: 'assessment-view.js', kind: 'file', from: 'C5', note: 'routes/sysbuild/assessment-view.js 整文件删' },
  { token: 'change_request', kind: 'action', from: 'C5', note: '需求变更申请表单种类（旧库遗留登记读成不可读，见清单 C5-RC37）' },
  { token: 'dev_assessment', kind: 'action', from: 'C5', note: '开发评估表单种类' },
  { token: 'change_created', kind: 'event', from: 'C5', note: 'events.js 登记同批删' },
  { token: 'change_submitted', kind: 'event', from: 'C5', note: '同上' },
  { token: 'change_withdrawn', kind: 'event', from: 'C5', note: '同上' },
  { token: 'change_new_version', kind: 'event', from: 'C5', note: '同上（动作规则键 change_new_version 同名，action 类同删）' },
  { token: 'change_effective', kind: 'event', from: 'C5', note: '同上；submittedNodePlans 的回退读点同批删' },
  { token: 'change_create', kind: 'action', from: 'C5', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_link_change', kind: 'action', from: 'C5', note: '同上' },
  { token: 'link_change', kind: 'action', from: 'C5', note: '办理动作名；ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'change_assess', kind: 'action', from: 'C5', note: '待办类别与前端标签同批删' },
  { token: 'createChangeRoutes', kind: 'action', from: 'C5', note: '导出名（以下 19 个：本体与全部使用点都在删除区间）' },
  { token: 'createChangeDraft', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'applyChangeEffect', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'submittedAssessmentView', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'devAssessmentOf', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'CHANGE_DRAFT_ABANDONED_REASON', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'CHANGE_FACT_UNKNOWN_MESSAGE', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'renderChangeRows', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'renderAssessmentRows', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'renderChangeImpact', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'assessmentView', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'changeForm', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'numberField', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'CHANGE_LABELS', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'FEASIBLE_LABELS', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'checkJsonValue', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'newVersionFacts', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'changeView', kind: 'action', from: 'C5', note: '导出名' },
  { token: 'loadChangeCtx', kind: 'action', from: 'C5', note: '导出名' },
  // C6（删 S4 结论确认 / 分流拆分、S7 异议、R2 / R3 / R5 / R6 / R9 退出键）：生效清单 v1.3 第六节名单（共 141 个：路由 1、文件 1、事件 4、动作规则键 14、办理动作名 7、待办与阻塞码 3、键 4、表 4、导出名与内部符号 103）
  // C6 路由（1）
  { token: '/sysbuild/notices/:nid/object', kind: 'path', from: 'C6', note: '原 entries.js 的改期知会 / 仅供参考知会异议端点' },
  // C6 文件（1）
  { token: 'entries-routing.js', kind: 'file', from: 'C6', note: 'routes/sysbuild/entries-routing.js 整文件删' },
  // C6 事件类型（4）
  { token: 'routing_decided', kind: 'event', from: 'C6', note: 'events.js 登记同批删；前端 sysbuild-page.js 事件文案同删（entry_split 同名动作规则键同删，登记一次）' },
  { token: 'routing_assigned', kind: 'event', from: 'C6', note: 'events.js 登记同批删；前端 sysbuild-page.js 事件文案同删（entry_split 同名动作规则键同删，登记一次）' },
  { token: 'entry_split', kind: 'event', from: 'C6', note: 'events.js 登记同批删；前端 sysbuild-page.js 事件文案同删（entry_split 同名动作规则键同删，登记一次）' },
  { token: 'notice_objected', kind: 'event', from: 'C6', note: 'events.js 登记同批删；前端 sysbuild-page.js 事件文案同删（entry_split 同名动作规则键同删，登记一次）' },
  // C6 动作规则键（14）
  { token: 'entry_conclude', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_for_reference', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_mark_commitment', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_unmark_commitment', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_mark_risk', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_unmark_risk', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_escalate', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_assign_items', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_link_sys_issue', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_object', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'notice_object', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'schedule_notice_object', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_conclusion_decide', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'entry_conclusion_reissue', kind: 'action', from: 'C6', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  // C6 办理动作名（7）
  { token: 'for_reference', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'mark_commitment', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'unmark_commitment', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'mark_risk', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'unmark_risk', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'assign_items', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  { token: 'link_sys_issue', kind: 'action', from: 'C6', note: 'ACTION_FIELDS / ACTION_FLAGS 去键，请求走通用动作表拒绝（schema.js 枚举留 C8）' },
  // C6 待办与阻塞码（3）
  { token: 'entry_unresolved', kind: 'action', from: 'C6', note: '待办 handle 类子项与收口阻塞码同批删' },
  { token: 'ENTRY_UNRESOLVED', kind: 'action', from: 'C6', note: '待办 handle 类子项与收口阻塞码同批删' },
  { token: 'ENTRY_FACTS_MISSING', kind: 'action', from: 'C6', note: '待办 handle 类子项与收口阻塞码同批删' },
  // C6 请求键 / 前端键 / 响应键（4）
  { token: 'self_confirm_text', kind: 'action', from: 'C6', note: '请求键、前端控件键与响应键同批删' },
  { token: 'self_ack', kind: 'action', from: 'C6', note: '请求键、前端控件键与响应键同批删' },
  { token: 'post_close_objections_open', kind: 'action', from: 'C6', note: '请求键、前端控件键与响应键同批删' },
  { token: 'to_change', kind: 'action', from: 'C6', note: '请求键、前端控件键与响应键同批删' },
  // C6 表（4）
  { token: 'sysbuild_notice_objections', kind: 'table', from: 'C6', note: 'C6 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  { token: 'sysbuild_routing_snapshots', kind: 'table', from: 'C6', note: 'C6 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  { token: 'sysbuild_entry_items', kind: 'table', from: 'C6', note: 'C6 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  { token: 'sysbuild_changes', kind: 'table', from: 'C6', note: 'C6 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  // C6 导出名与内部符号 · rules.js（23）
  { token: 'ENTRY_CONCLUSION_STATES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'EFFECTIVE_CONCLUSION_STATES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'CONCLUDE_FROM_STATES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'FOR_REFERENCE_FROM_STATES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_OPEN_OBJECTION_STATES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_HANDLED_TYPES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_DEV_PURPOSES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'DEV_CONFIRM_PROJECT_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_DEV_NOT_APPROVED_SPLIT_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'devConfirmProjectBlock', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_CONFIRMER_UNAVAILABLE_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_OUT_OF_PLAN_PROJECT_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_SYS_ITERATION_ROUTE_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_SYS_ITERATION_REFERENCE_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_SPLIT_FROM_STATES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_OBJECTOR_BASES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_TASK_OBJECT_TYPES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'ENTRY_SPLIT_CONTAINER_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'entryStateKnown', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'entryConfirmerState', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'NOTICE_OBJECTOR_BASES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'canObjectNotice', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  { token: 'CONCLUSION_KINDS_FINAL', kind: 'action', from: 'C6', note: '导出名 / 内部符号（rules.js；本体与全部使用点都在删除区间）' },
  // C6 导出名与内部符号 · entries-core.js（38）
  { token: 'to_change_lapsed', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'changeStatusOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'SNAPSHOT_COLS', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'SUPERSEDED_BY_NEW_CONCLUSION', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'ENTRY_VOIDED_REASON', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'ESCALATED_CLOSED_BY_TERMINATION_REASON', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'resolveConclusionConfirmer', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'resolveAdjudicator', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'confirmerView', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'CONCLUDE_STATE_OF_REVISION', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'ADJUDICATE_STATE_OF_REVISION', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'returnedToHandling', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'deriveContainerState', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'entryResolved', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'currentItemRowsOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'currentRoutingOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'unresolvedProcessEntriesOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'postCloseObjectionsOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'objectorBasisOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'ensureEntryFrozen', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'closePendingEntryRevisions', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'loadEntryTaskObject', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'entryTaskObjectView', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'DEV_CANCELLED_COMMITMENT_REASON', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'DEV_VOIDED_REASON', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'DEV_PURPOSES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'DEV_STATUS_OF_REVISION', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'entryNeedsDevConfirm', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'devConfirmOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'devApprovalUsable', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'devOwnerSelfSubmit', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'requestDevConfirm', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'invalidatePendingDevRevisions', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'loadDevTaskObject', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'devEntryTaskObjectView', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'entryVoidedOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'usedAsScheduleKey', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  { token: 'usedAsBasis', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries-core.js）' },
  // C6 导出名与内部符号 · entries.js（16）
  { token: 'LATER_ACTIONS', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'LATER_ACTION_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'ADJUDICATE_ACTION_MESSAGE', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'OBJECTION_KEYS', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'OBJECTION_TYPES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'DEV_CONFIRM_LABELS', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'devConfirmView', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'currentConclusionOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'noticeView', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'noticeTarget', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'recipientUserOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'scheduleNoticeTarget', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'SYS_ISSUE_MAX', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'ASSIGNEE_MAX', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'ITEM_IDS_MAX', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  { token: 'readFlag', kind: 'action', from: 'C6', note: '导出名 / 内部符号（entries.js）' },
  // C6 导出名与内部符号 · confirm.js / confirm-core.js（8）
  { token: 'ENTRY_TASK_PURPOSES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'ENTRY_TASK_DECISIONS', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'ENTRY_TASK_DECISION_MESSAGES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'assertEntryTaskDecision', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'isEntryTask', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'decideOpOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'reissueOpOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  { token: 'resolveEntryReissue', kind: 'action', from: 'C6', note: '导出名 / 内部符号（confirm.js / confirm-core.js）' },
  // C6 导出名与内部符号 · entries-routing.js（16）
  { token: 'GROUP_ORDER', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'CANCELLED_WITH_PARENT_TEXT', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'ASSIGN_BASES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'ASSIGN_ROUTES', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'liveGoliveOf', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'classifyItems', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'planParts', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'snapshotRowsOfPart', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'appendSnapshots', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'describeLiveItems', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'liveRejection', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'createChildEntry', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'splitIntoParts', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'planManualSplit', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'planAssignment', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  { token: 'objectionFacts', kind: 'action', from: 'C6', note: '导出名 / 内部符号（原 entries-routing.js，整文件已删）' },
  // C6 导出名与内部符号 · plan.js（2）
  { token: 'devKeyEntryId', kind: 'action', from: 'C6', note: '内部符号（plan.js）' },
  { token: 'entryUnresolved', kind: 'action', from: 'C6', note: '内部符号（plan.js）' },
  // C7（删 S3 需求条目流程、R1 范围包重核）：提交卡 v1.0 主表末节名单（共 54 个：表 4、动作规则键 7、导出名与内部符号 28、事件 9、路径 6）
  // C7 表（4）
  { token: 'sysbuild_modules', kind: 'table', from: 'C7', note: 'C7 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  { token: 'sysbuild_items', kind: 'table', from: 'C7', note: 'C7 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  { token: 'sysbuild_item_versions', kind: 'table', from: 'C7', note: 'C7 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  { token: 'sysbuild_package_item_revisions', kind: 'table', from: 'C7', note: 'C7 删全部读写点；schema.js 由 RETIRED_SCHEMA_EXEMPT 豁免，C8 删表' },
  // C7 动作规则键（7）
  { token: 'module_create', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'module_rename', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'item_create', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'item_version_create', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'item_set_module', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'package_item_add', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  { token: 'package_item_remove', kind: 'action', from: 'C7', note: 'OBJECT_OPS 与 OP_KIND 同提交删' },
  // C7 导出名与内部符号 · 后端（23）
  { token: 'canRegisterItem', kind: 'action', from: 'C7', note: '导出名 / 内部符号（rules.js）' },
  { token: 'canCreateItemVersion', kind: 'action', from: 'C7', note: '导出名 / 内部符号（rules.js）' },
  { token: 'moduleNameState', kind: 'action', from: 'C7', note: '导出名 / 内部符号（rules.js）' },
  { token: 'createItemRoutes', kind: 'action', from: 'C7', note: '导出名（原 items.js，整文件已删）' },
  { token: 'resolveCurrentPlan', kind: 'action', from: 'C7', note: '导出名（packages.js；读接口改用 effectiveOverallVersionId）' },
  { token: 'foldRevisions', kind: 'action', from: 'C7', note: '导出名 / 内部符号（packages.js）' },
  { token: 'loadFoldedSet', kind: 'action', from: 'C7', note: '导出名 / 内部符号（packages.js 与其延迟加载包装）' },
  { token: 'loadRevisionRows', kind: 'action', from: 'C7', note: '内部符号（packages.js）' },
  { token: 'recheckOverallSet', kind: 'action', from: 'C7', note: '导出名（submission-scope.js；R1 取消总体规划集合重核）' },
  { token: 'canonicalJson', kind: 'action', from: 'C7', note: '导出名（submission-scope.js；摘要随 R1 删）' },
  { token: 'evidenceCount', kind: 'action', from: 'C7', note: '内部符号（submission-scope.js）' },
  { token: 'liveFreezeBreaches', kind: 'action', from: 'C7', note: '导出名（entries-core.js；唯一调用方 recheckOverallSet 已删）' },
  { token: 'isFrozenLiveBatch', kind: 'action', from: 'C7', note: '导出名（entries-core.js）' },
  { token: 'createProposerTask', kind: 'action', from: 'C7', note: '导出名（confirm-core.js）' },
  { token: 'supersedeProposerRevisions', kind: 'action', from: 'C7', note: '导出名（confirm-core.js）' },
  { token: 'ITEM_SUPERSEDED_REASON', kind: 'action', from: 'C7', note: '导出名（confirm-core.js）' },
  { token: 'PROPOSER_DENIED_REISSUE_MESSAGE', kind: 'action', from: 'C7', note: '内部符号（rules.js）' },
  { token: 'itemFrozenViews', kind: 'action', from: 'C7', note: '内部符号（confirmation-sheet.js）' },
  { token: 'renderItem', kind: 'action', from: 'C7', note: '内部符号（confirmation-sheet.js）' },
  { token: 'proposerDetail', kind: 'action', from: 'C7', note: '内部符号（confirmation-sheet.js）' },
  { token: 'mapProposerStatus', kind: 'action', from: 'C7', note: '内部符号（confirmation-sheet.js）' },
  { token: 'scope_digest', kind: 'action', from: 'C7', note: '送审范围摘要（submission-scope.js；R1 删）' },
  { token: 'digestInput', kind: 'action', from: 'C7', note: '送审范围摘要入参（submission-scope.js；R1 删）' },
  // C7 前端内部符号（5）
  { token: 'itemForm', kind: 'action', from: 'C7', note: '前端内部符号（sysbuild-content.js）' },
  { token: 'itemsTab', kind: 'action', from: 'C7', note: '前端内部符号（sysbuild-content.js）' },
  { token: 'addItemToVersion', kind: 'action', from: 'C7', note: '前端内部符号（sysbuild-packages.js）' },
  { token: 'evidenceDeclaration', kind: 'action', from: 'C7', note: '前端内部符号（sysbuild-confirm.js）' },
  { token: 'proposerStates', kind: 'action', from: 'C7', note: '前端内部符号（sysbuild-content.js）' },
  // C7 事件类型（9）
  { token: 'module_created', kind: 'event', from: 'C7', note: 'events.js 登记同批删' },
  { token: 'module_renamed', kind: 'event', from: 'C7', note: '同上' },
  { token: 'item_created', kind: 'event', from: 'C7', note: '同上' },
  { token: 'item_version_created', kind: 'event', from: 'C7', note: '同上' },
  { token: 'item_module_changed', kind: 'event', from: 'C7', note: '同上' },
  { token: 'package_item_added', kind: 'event', from: 'C7', note: '同上' },
  { token: 'package_item_removed', kind: 'event', from: 'C7', note: '同上' },
  { token: 'item_proposer_status_changed', kind: 'event', from: 'C7', note: '唯一写入点 confirm.js 随删' },
  { token: 'confirm_revision_superseded', kind: 'event', from: 'C7', note: '唯一写入点 supersedeProposerRevisions 随删（不在方案条目 8 种之内，提交卡 main-gaps 第 3 条）' },
  // C7 路径（6）
  { token: '/sysbuild/projects/:id/modules', kind: 'path', from: 'C7', note: '原 items.js 的建模块与列表端点' },
  { token: '/sysbuild/modules/:mid', kind: 'path', from: 'C7', note: '原 items.js 的改模块名端点' },
  { token: '/sysbuild/projects/:id/items', kind: 'path', from: 'C7', note: '原 items.js 的登记条目与列表端点' },
  { token: '/sysbuild/items/:iid', kind: 'path', from: 'C7', note: '原 items.js 的条目详情与改模块端点（子串口径同时覆盖 /versions）' },
  { token: '/sysbuild/items/:iid/versions', kind: 'path', from: 'C7', note: '原 items.js 的条目出新版本端点' },
  { token: '/sysbuild/package-versions/:vid/items', kind: 'path', from: 'C7', note: '原 packages.js 的条目集合修订端点' },
  { token: 'proposer_confirm', kind: 'action', from: 'C8', note: '结构收口时退出' },
  { token: 'handover_accept', kind: 'action', from: 'C8', note: '旧确认用途及前端标签已退役' },
  { token: 'accept_invitation', kind: 'action', from: 'C8', note: '旧确认用途退役，邀请使用独立入口' },
  { token: 'delegation_grant', kind: 'action', from: 'C8', note: '旧确认用途退役，授权使用独立入口' },
  { token: 'batch_req', kind: 'action', from: 'C8', note: '批次需求包旧类型退役' },
  { token: 'handover_snapshot_json', kind: 'action', from: 'C8', note: '结构收口时退出' },
  { token: 'HANDOVER_SNAPSHOT_PLACEHOLDER', kind: 'action', from: 'C8', note: '结构收口时退出' },
  { token: 'sysbuild_batch_relations', kind: 'table', from: 'C8', note: '结构收口时退出' },
  { token: 'sysbuild_notice_receipts', kind: 'table', from: 'C8', note: '结构收口时退出' },
  { token: 'sysbuild_comments', kind: 'table', from: 'C8', note: '结构收口时退出' },
  { token: 'setup', kind: 'action', from: 'B3.3', note: '项目详情旧三步页签' },
  { token: 'stepper', kind: 'action', from: 'B3.3', note: '旧步骤导航' },
  { token: 'basisStep', kind: 'action', from: 'B3.3', note: '旧立项依据步骤' },
  { token: 'preparationPanel', kind: 'action', from: 'B3.3', note: '旧立项准备概览' },
  { token: 'initiationPreparation', kind: 'action', from: 'B3.3', note: '旧立项准备概览调用' },
  { token: '保存并进入立项准备', kind: 'action', from: 'B3.3', note: '旧建档按钮' },
]);
const RETIRED_SCHEMA_EXEMPT = false;

const retiredWordRe = (token) => new RegExp(`(?<![A-Za-z0-9_])${token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9_])`);
function retiredLineOf(text, offset) {
  let n = 1;
  for (let i = 0; i < offset; i += 1) if (text.charCodeAt(i) === 10) n += 1;
  return n;
}
// acorn tokenizer：注释不进 token；只留标识符 / 关键字（k=name）、字符串（k=string）、模板静态片段（k=template）
function retiredJsTokens(text, lineBase) {
  const out = [];
  for (const t of acorn.tokenizer(text, { ecmaVersion: 'latest', allowHashBang: true, locations: true })) {
    let k = null;
    let v = null;
    if (t.type === acorn.tokTypes.name || t.type.keyword) { k = 'name'; v = t.value !== undefined && t.value !== null ? t.value : t.type.keyword; } else if (t.type === acorn.tokTypes.string) { k = 'string'; v = t.value; } else if (t.type === acorn.tokTypes.template) { k = 'template'; v = t.value !== null && t.value !== undefined ? t.value : text.slice(t.start, t.end); }
    if (k) out.push({ k, v: String(v), line: t.loc.start.line + lineBase });
  }
  return out;
}
// HTML：<!-- --> 整段换成空白（保留换行，行号对齐）；内联 <script>（无 src、类型为空或 JS）的内容另取出按 JS 分词，在文本里同样换成空白；开始 / 结束标签留在文本里（src 等属性要能被扫到）。
function retiredSplitHtml(text) {
  const re = /<!--[\s\S]*?-->|(<script\b[^>]*>)([\s\S]*?)(<\/script\s*>)/gi;
  const blank = (s) => s.replace(/[^\n]/g, ' ');
  const scripts = [];
  let plain = '';
  let last = 0;
  let m;
  while ((m = re.exec(text)) !== null) {
    plain += text.slice(last, m.index);
    if (m[0].startsWith('<!--')) plain += blank(m[0]);
    else {
      const typeMatch = /\btype\s*=\s*["']?([^"'\s>]+)/i.exec(m[1]);
      const type = typeMatch ? typeMatch[1].toLowerCase() : '';
      const isJs = (type === '' || /javascript|ecmascript|^module$/.test(type)) && !/\bsrc\s*=/i.test(m[1]);
      plain += m[1];
      if (isJs) { scripts.push({ text: m[2], line: retiredLineOf(text, m.index + m[1].length) }); plain += blank(m[2]); } else plain += m[2];
      plain += m[3];
    }
    last = m.index + m[0].length;
  }
  plain += text.slice(last);
  return { plain, scripts };
}
// 纯函数：名单 + 文件内容表（[{ rel, kind: 'js'|'html', text }]）+ schema 豁免开关 → findings（[{ rule: 'S13', file, line, msg }]）。名单为空直接返回，不分词。
function retiredFrontendPaths(text, lineBase) {
  const paths = [];
  function shape(node) {
    if (node.type === 'Literal' && typeof node.value === 'string') return node.value;
    if (node.type === 'TemplateLiteral') return node.quasis.map((q) => q.value.cooked ?? '').join(':dynamic');
    if (node.type === 'BinaryExpression' && node.operator === '+') return shape(node.left) + shape(node.right);
    return ':dynamic';
  }
  walk(acorn.parse(text, { ecmaVersion: 'latest', sourceType: 'module', locations: true }), (node) => {
    if (node.type !== 'TemplateLiteral' && !(node.type === 'BinaryExpression' && node.operator === '+')) return;
    const value = shape(node).replace(/^(?::dynamic)+(?=\/)/, '');
    if (value.startsWith('/')) paths.push({ v: value.replace(/^\/(?:api\/)?sysbuild\//, '/'), line: lineBase + node.loc.start.line });
  });
  return paths;
}

function scanRetired(list, files, schemaExempt) {
  const findings = [];
  if (!Array.isArray(list) || list.length === 0) return findings;
  list.forEach((it, i) => {
    if (!it || typeof it.token !== 'string' || it.token === '' || !RETIRED_KINDS.includes(it.kind) || typeof it.from !== 'string' || !RETIRED_FROM_RE.test(it.from)) {
      findings.push({ rule: 'S13', file: 'verify-sysbuild-static.js', line: 0, msg: `RETIRED_IDENTIFIERS[${i}] 形态不合法（要求 token 非空字符串、kind 为 ${RETIRED_KINDS.join(' / ')}、from 为已登记的退役批次）` });
    }
  });
  if (findings.length > 0) return findings;
  const seen = new Set();
  const add = (f, line, it) => {
    const key = `${f.rel}\u0000${line}\u0000${it.token}`;
    if (seen.has(key)) return;
    seen.add(key);
    findings.push({ rule: 'S13', file: f.rel, line, msg: `停用标识 ${it.token}（${it.kind}，自 ${it.from} 起）` });
  };
  for (const f of files) {
    if (schemaExempt && f.rel === 'schema.js') continue;
    let tokens;
    let plain = null;
    const frontendPaths = [];
    try {
      if (f.kind === 'html') {
        const sp = retiredSplitHtml(f.text.replace(/\r\n/g, '\n'));
        plain = sp.plain;
        tokens = [];
        for (const s of sp.scripts) {
          tokens.push(...retiredJsTokens(s.text, s.line - 1));
          frontendPaths.push(...retiredFrontendPaths(s.text, s.line - 1));
        }
      } else {
        const source = f.text.replace(/\r\n/g, '\n');
        tokens = retiredJsTokens(source, 0);
        if (f.rel.startsWith('assets/js/')) frontendPaths.push(...retiredFrontendPaths(source, 0));
      }
    } catch (e) {
      findings.push({ rule: 'S13', file: f.rel, line: e.loc ? e.loc.line : 0, msg: `无法分词，停用标识扫描做不了：${e.message}` });
      continue;
    }
    for (const it of list) {
      const loose = it.kind === 'path' || it.kind === 'file'; // path / file 按子串；其余按等值 / 词边界
      const re = loose ? null : retiredWordRe(it.token);
      // file 类 token 以 .js 结尾时再加一个判法（对应不带 .js 的 require）：只对以 ./ 或 ../ 开头的字符串 token 生效，
      //   去掉 .js 后的名字是它的完整最后一个路径段才命中（'./x'、'../sysbuild/x' 算；裸写 'x'、'/x'、'./x-y'、'./x.json'、'./xy' 不算）
      const stem = it.kind === 'file' && it.token.endsWith('.js') && it.token.length > 3 ? it.token.slice(0, -3) : null;
      // 子串口径：path 类纯子串；file 类左侧加路径段边界（命中位置前一个字符必须是开头或 '/'，'sysbuild-x.js' 里的 'x.js' 不算），
      //   且 .js 结尾的 file 类右侧不得紧跟标识符字符（'./x.json' 里的 'x.js' 不算）
      // 左边界含引号、'='、空白：<script src="x.js"> 与 src='x.js' 也要命中（预筛复看 LOW-1）
      const looseRe = loose ? new RegExp((it.kind === 'file' ? '(?<![^/"\'=\\s])' : '') + it.token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + (stem !== null ? '(?![A-Za-z0-9_])' : ''), 'g') : null;
      const looseFirst = (text) => { looseRe.lastIndex = 0; const m = looseRe.exec(text); return m ? m.index : -1; };
      if (it.kind === 'path' && it.token.startsWith('/sysbuild/') && frontendPaths.length) {
        const shape = it.token.slice('/sysbuild'.length).split('/').map((segment) =>
          segment.startsWith(':') ? '[^/?#]+' : segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
        ).join('/');
        const endpoint = new RegExp('^' + shape + '(?:[/?#]|$)');
        for (const candidate of frontendPaths) {
          if (endpoint.test(candidate.v)) add(f, candidate.line, it);
        }
      }
      for (const t of tokens) {
        if (t.k === 'name') { if (!loose && t.v === it.token) add(f, t.line, it); } else if (t.k === 'string') { if (loose ? (looseFirst(t.v) >= 0 || (stem !== null && /^\.\.?\//.test(t.v) && t.v.split('/').pop() === stem)) : re.test(t.v)) add(f, t.line, it); } else if (t.k === 'template') {
          const at = loose ? looseFirst(t.v) : (() => { const m = re.exec(t.v); return m ? m.index : -1; })();
          if (at >= 0) add(f, t.line + (t.v.slice(0, at).match(/\n/g) || []).length, it);
        }
      }
      if (plain !== null) {
        if (loose) {
          looseRe.lastIndex = 0;
          for (let m = looseRe.exec(plain); m !== null; m = looseRe.exec(plain)) add(f, retiredLineOf(plain, m.index), it);
        } else {
          const g = new RegExp(re.source, 'g');
          for (let m = g.exec(plain); m !== null; m = g.exec(plain)) add(f, retiredLineOf(plain, m.index), it);
        }
      }
    }
  }
  return findings;
}
// 真实扫描面：routes/sysbuild/ 全部 .js（rel 相对 root，同 S0–S9）+ public/Sys_Build.html + public/assets/js/sysbuild-*.js（枚举方式同 S10 的 lib/sysbuild-frontend-static.js）。
// 页面或脚本目录读不到由 S10 报，这里不重复。
function collectRetiredFiles(root, publicDir) {
  const files = listJsFiles(root).map((rel) => ({ rel, kind: 'js', text: fs.readFileSync(path.join(root, rel), 'utf8') }));
  try { files.push({ rel: 'Sys_Build.html', kind: 'html', text: fs.readFileSync(path.join(publicDir, 'Sys_Build.html'), 'utf8') }); } catch (e) { /* S10 报 */ }
  try {
    const dir = path.join(publicDir, 'assets', 'js');
    for (const ent of fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
      if (ent.isFile() && /^sysbuild-.*\.js$/.test(ent.name)) files.push({ rel: `assets/js/${ent.name}`, kind: 'js', text: fs.readFileSync(path.join(dir, ent.name), 'utf8') });
    }
  } catch (e) { /* S10 报 */ }
  return files;
}

// ── S14 浏览器套件：收尾里对 Playwright 的等待一律经 boundedStep（FB-2y，用户 Q15 = (b)）──────────────────────────
// 扫描面 = scripts/lib/sysbuild-browser-suite.js（固定这一份，不跟随 --root）。规则：除下面登记的白名单外，文件里任何位置都不得调用
//   `.screenshot(` / `.unrouteAll(` / `.unroute(` / `.close(` / `.newContext(` / `.newPage(` / `.addInitScript(`（共 7 个名字；不论接收者是 page / context / browser / 任何变量，也不论有没有 await），除非该调用整个位于
//   `boundedStep(phase, fn, ms)`（或它的薄壳 `stepOrThrow(phase, fn, ms)` = boundedStep + 不是 done 就抛，用例本体用；定义须恰好一次且函数体里真的调用 boundedStep）的第二个实参（函数表达式 fn）的函数体里
//   ——fn 在里面被限时执行，不会无限等。比「不得直接 await」更严：先赋给变量再 await、塞进 Promise.race、放进别的辅助函数，都在判红之列。
//   同时判红：computed 成员调用其键不是字符串字面量（`page[name](`，无法确认调的是什么）、`['close'](` 这类字面量下标写法按同名处理、`x.close.call(` / `.apply(` 这类借调。
//   boundedStep 必须恰好定义一次（FunctionDeclaration）。定义体本身也扫（里面只调 fn，不该有这 7 个名字）。
//   残余（登记）：`const f = page.close.bind(page); f()`、把方法引用存进变量后再调、别名 / 解构后调用、eval，不在扫描面内——由代码审查负责；pageFor 里的 rawPageClose / rawContextClose / rawUnroute 就是这种
//   「先取引用、只在 boundedStep 回调里调用」的写法，其调用点由 b3 自检与 fb2r 变异（组 8 / 9 / 12）从行为上守住。
//   白名单（S14_ALLOWED，逐条登记，条数与内容都由本守卫核对，多出或消失都判红）：
//     1) sql() 里的 `db.close(callback)`——sqlite3 的回调式关闭，不是 Playwright 对象，没有 await；调用所在行必须带注释标记 `S14-allow:`，标记出现在白名单之外的行上同样判红。
//   用例本体里的 `page.screenshot(` / `page.unroute(` 已改走 stepOrThrow（= boundedStep + 不是 done 就抛），所以白名单里没有用例本体条目。
//   扫描范围（FB-2y-br2 L3）：只扫 lib/sysbuild-browser-suite.js 这一份；其他用例模块（step3-7、stage8、trace* 等）里的 page.screenshot / page.unroute / context.close 等属于用例本体，不在 S14 范围。
//   FB-2y-br2 加的硬门：
//     MED-1  boundedStep 函数体里必须同时有 `setTimeout(` 与 `Promise.race(` 调用（去掉计时器竞速改成 `return await work` 即判红；行为侧由 b3 单元自检 + fb2r「boundedStep 去掉计时器竞速」组守）。
//     L2①   boundedStep / stepOrThrow 这两个名字在文件内（任何作用域的 function / const / let / var / 参数 / catch 参数 / class）只允许声明一次——不许用同名局部变量 / 参数遮蔽。
//     L2②   boundedStep / stepOrThrow 调用的期限实参（FB-2y-br3 MED-A 改成硬门，不做「智能放行」：不再递归放行 `+` / `*` 组合，也没有「数量变量」白名单）：
//            · 数字字面量须 ≤ 120000；
//            · 标识符只认登记的期限常量（S14_LIMIT_CONSTS），以及 stepOrThrow 函数体里的裸 `ms`——这条放行只因为 stepOrThrow 的整个定义被钉成规范原文（FB-2y-br4 MED-1：token 序列全等，
//              体内不许有 `ms = …` / `ms *= …` / 块级 `const ms` 遮蔽等任何改写；不等即红）；`ms * ms` 之类的组合一律红；
//            · 唯一允许的组合期限是主上下文关闭那一处 `openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000`——按 token 序列**全等**放行，真实套件里须恰好出现 1 次；
//              `openForClose` 全文件只声明一次、必须是 `const`、初值 token 序列全等当前原文（FB-2y-br4 LOW-1：只以 `.length` 结尾挡不住 `Array(1e6).length`）；
//            · stepOrThrow 的默认参数（`ms = 15000` 的右侧）同样走这条期限判定；boundedStep 必须带第三个实参；
//            · 登记的期限常量必须是顶层 `const`、各声明一次、值为 ≤ 120000 的数字字面量，且全文件没有对它们（及 openForClose）的赋值 / 自增自减表达式（`let` 声明后再赋值判红）。
//   S14 扫描名字（FB-2y-br2 待裁 L9）：`.screenshot(` / `.unrouteAll(` / `.unroute(` / `.close(` / `.newContext(` / `.newPage(` / `.addInitScript(`——开页前的准备调用也可能挂住，须在 boundedStep / stepOrThrow 回调里（pageFor 里已改）。
//   已知残余（登记，守卫不扫、靠代码审查与 b3 / fb2r 从行为上守）：标签模板调用 page.close`` 、`Reflect.apply(page.close, …)`、（FB-2z-br：「回调内定义、回调外调用」已由位置规则 + 嵌套函数继承规则覆盖，不再是残余）、`.bind` 取方法引用后调用、解构后的 `.call`、别名与 eval。
//     计时器形态残余（FB-2y-br3 L-7，br4 LOW-2、br5 J-2 改写）：真实套件里 boundedStep 与 stepOrThrow 的定义都已整体钉成规范原文（S14_BS / S14_SOT，token 序列全等；改这两个函数必须同步更新常量），
//     体内对 ms 的任何改写、`setTimeout(…, ms * 1000)`、`Promise.race([work])` 之类形态在真实套件里都会因不等而红。残余只剩**合成片段模式**（不带 expectCombined 的 scanBrowserSuite 调用，即自检里的合成源码）：
//     那里 boundedStep 只核「体内有 setTimeout( 与 Promise.race( 调用」，不核怎么用；这些写法行为上等于没有限时 / 放大期限，由 b3 单元自检（永不完成项外套 Node 侧期限、期限约 300 毫秒的计时断言）与 fb2r 组 15（去掉竞速 → 退出码 7）从行为侧守。
//     另登记两类残余（FB-2y-br5 预筛 P-1 / LOW-4，主会话 12-06 04:4x 裁定不加门：属蓄意改写，超出「一人一机诚实编码」的威胁模型）：
//       ① 定义体外改全局计时与竞速：顶层 `const setTimeout = …` / `function setTimeout(){}`、`Promise.race = …`、`Object.defineProperty(Promise, 'race', …)`、`globalThis.setTimeout = …`、
//          从 timers/promises 解构 setTimeout——S14 判绿；模块作用域内的遮蔽由 b3 看门狗（b3 自己的全局计时器）以退出码 7 判出，改全局对象的会让 b3 看门狗一起失效，只能靠 fb2r 的进程超时杀掉。
//          （FB-2z-br：「模块作用域内的遮蔽由 b3 看门狗以退出码 7 判出」这半句**未实测**——没有对应的 b3 用例或 fb2r 组跑过这种遮蔽，属推断；改全局对象那半句同样未实测。）
//       ② token 序列不含换行：`return⏎expr` 之类受自动分号插入影响的换行改写能过全等门。boundedStep 里这样改会让 boundedStep 返回 undefined，调用方读 r.state 抛错，属响亮失败；
//          stepOrThrow 里 `return⏎r.value` 同样返回 undefined，只影响用到返回值的准备步骤（例如新建上下文 / 新建页面取返回值），限时本身不受影响（计时器竞速在 boundedStep 里）；`throw⏎r.error` 是语法错误，解析不过，响亮失败。
//   FB-2z-br（用户 Q18-2 = (s1)，codex 344 H1 / H2 / M1 / M2）：S14 改成「按调用所在的语法位置判」的硬门，不推断 Promise 去向：
//     ① 调用形状：boundedStep / stepOrThrow 的任何实参是展开（...）→ 红；boundedStep 恰好 3 个实参、stepOrThrow 2 或 3 个；第二实参必须是函数字面量。唯一豁免 = stepOrThrow 定义体里转发 fn 的那一处（按定义位置，定义整体由 S14_SOT 全等门钉住）。
//     ② 位置规则：限时回调里的受监控调用，父节点只能是 await、箭头函数的表达式体、return；赋值 / 变量初值 / 数组元素 / 别的调用的实参 / 不带 await 的语句 / 条件与逻辑表达式一律红。`x = await page.close()` 合规。
//     ③ 嵌套函数：限时回调里的嵌套函数，只有「函数是 `.map(` 的第一个实参、该 map 调用是 `Promise.all(` 的唯一实参、终点是 await 或 return」（例如 `await Promise.all(xs.map(async (t) => …))`），或是登记替换口调用的第一个实参，才继承「已限时」；其余按未限时扫描（FB-2z-br3：不再认数组字面量中转，也不认 Promise.all 的第二个及以后的实参）。
//     ④ 344 M1：白名单标记只认 acorn 收集的真实注释（字符串里的伪标记不算）；白名单那一条还要核实参形态（恰好一个函数字面量的回调式 close）；全文件标记注释总数必须等于白名单条数，多出的逐条红。
//     ⑤ 344 M2：唯一的组合期限只绑定在登记的主上下文关闭调用上（boundedStep + 阶段名「主上下文关闭」+ 回调 `() => context.close()` 全等）；挪到别的调用判红。
//        登记例外：该期限按仍开着的页数放大，不受 S14_MAX_MS 的单常量上限约束——无数值上界，登记例外（FB-2z-br2 LOW-5：此前写的「间接守上界」不准确；守的只是公式原文全等 + openForClose 初值原文全等，页数本身没有数值上限）。
//   FB-2y-br5：J-1 对 boundedStep / stepOrThrow 的赋值（含解构 / 逗号表达式里的赋值、for-in / for-of 头）也判红；J-2 boundedStep 定义钉成规范原文；全等比较统一按 acorn token 序列（s14TokKey，字符串字面量里的空白保留）。
const BROWSER_SUITE_FILE = path.join(__dirname, 'lib', 'sysbuild-browser-suite.js');
const S14_NAMES = Object.freeze(['screenshot', 'unrouteAll', 'unroute', 'close', 'newContext', 'newPage', 'addInitScript']);
const S14_MAX_MS = 120000;
const S14_LIMIT_CONSTS = Object.freeze(['CLOSE_DRAIN_MS', 'RAW_CLOSE_MS', 'BROWSER_CLOSE_MS', 'SETTLE_MS', 'SHOT_MS', 'DIAG_MS', 'SETUP_MS']);
// 全等比较统一走 s14TokKey（FB-2y-br5）：按 acorn token 序列比较（每个 token 取源码原文；token 之间的空白与注释不算——注释不是代码；字符串字面量里的空白保留，所以 'do ne' ≠ 'done'）。
//   改 boundedStep / stepOrThrow / openForClose 的初值 / 组合期限，必须同步更新下面对应的常量。
function s14TokKey(code) {
  let toks;
  try { toks = [...acorn.tokenizer(code, { ecmaVersion: 'latest' })]; } catch (e) { return '<<token-error:' + e.message + '>>'; }
  return toks.map((t) => code.slice(t.start, t.end)).join('\u0001');
}
const S14_COMBINED = 'openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000'; // 唯一允许的组合期限（token 序列全等）；主上下文关闭按仍开着的页数放大期限
const S14_COMBINED_KEY = s14TokKey(S14_COMBINED);
const S14_COMBINED_PHASE = '主上下文关闭'; // FB-2z-br（344 M2）：组合期限绑定的调用（阶段名 + 回调原文；包装函数固定是 boundedStep）
const S14_COMBINED_CB = '() => context.close()';
const S14_COMBINED_CB_KEY = s14TokKey(S14_COMBINED_CB);
const S14_COUNT_NAME = 'openForClose';
// FB-2z-br2（MED-1）：自检专用的两个替换口（options.closeBrowserWrap / options.newContextWrap）把「真实调用」作为实参传进去——它们是限时回调里的嵌套函数，不是 Promise.all / .map 形态，
//   所以按原文逐条登记（token 序列全等的整个调用表达式）。真实套件里各出现且被识别恰好 1 次；改了写法 / 多一处 / 少一处，嵌套函数就按未限时扫描（里面的 browser.close( / browser.newContext( 判红）。
const S14_WRAP_SLOTS = Object.freeze([
  'options.closeBrowserWrap(() => browser.close())',
  'options.newContextWrap(() => browser.newContext({ viewport: { width: 1440, height: 1000 } }), callIndex)',
]);
const S14_WRAP_KEYS = new Set(S14_WRAP_SLOTS.map(s14TokKey));
const S14_OFC_INIT = 'caseTracked.filter((t) => t.context === context && !t.page.isClosed()).length'; // openForClose 的初值原文（token 序列全等；FB-2y-br4 LOW-1）
const S14_OFC_KEY = s14TokKey(S14_OFC_INIT);
const S14_SOT = "async function stepOrThrow(phase, fn, ms = 15000) { const r = await boundedStep(phase, fn, ms); if (r.state !== 'done') throw r.error; return r.value; }"; // stepOrThrow 定义的规范原文（token 序列全等；FB-2y-br4 MED-1）
const S14_SOT_KEY = s14TokKey(S14_SOT);
// boundedStep 定义的规范原文（FB-2y-br5 J-2，真实套件模式下 token 序列全等；合成片段模式不比，仍只核「体内有 setTimeout( 与 Promise.race(」）。取自 lib/sysbuild-browser-suite.js 当前的 boundedStep 定义（注释不进比较）。
const S14_BS = String.raw`async function boundedStep(phase, fn, ms) {
    const leave = enterPhase(phase);
    let timer;
    try {
        const rejectedResult = (raw) => {
            let error;
            try { const base = normalizeError(raw, '[' + phase + ']', '被拒绝的值不是 Error'); error = new Error(phase + '：' + firstLineOf(base), { cause: base }); }
            catch (_) { error = new Error(phase + '：异常对象无法读取'); }
            return { state: 'rejected', value: undefined, error, raw };
        };
        const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve({ state: 'timeout', value: undefined, error: new Error(phase + '：超时（' + (ms / 1000) + ' 秒）'), raw: undefined }), ms); });
        const work = new Promise((resolve) => {
            let started;
            try { started = Promise.resolve(fn()); } catch (e) { resolve(rejectedResult(e)); return; }
            started.then((value) => resolve({ state: 'done', value, error: null, raw: undefined }), (e) => resolve(rejectedResult(e)));
        });
        return await Promise.race([work, timeout]);
    } catch (e) {
        return { state: 'rejected', value: undefined, error: new Error(phase + '：收尾步骤内部异常'), raw: e };
    } finally { clearTimeout(timer); leave(); }
}`;
const S14_BS_KEY = s14TokKey(S14_BS);
const S14_ALLOWED = Object.freeze([Object.freeze({ fn: 'sql', receiver: 'db', method: 'close', why: 'sqlite3 的回调式 db.close，不是 Playwright，没有 await' })]);
function s14MemberName(callee) {
  if (!callee || callee.type !== 'MemberExpression') return null;
  if (!callee.computed) return callee.property.type === 'Identifier' ? callee.property.name : null;
  if (callee.property.type === 'Literal' && typeof callee.property.value === 'string') return callee.property.value;
  if (callee.property.type === 'TemplateLiteral' && callee.property.expressions.length === 0) return callee.property.quasis.map((q) => q.value.cooked).join('');
  return '<computed>';
}
function scanBrowserSuite(text, rel, opts = {}) { // opts.expectCombined：真实套件必须恰好出现 1 次组合期限（合成片段不要求）
  const src = text.replace(/\r\n/g, '\n');
  const lines = src.split('\n');
  const findings = [];
  const comments = []; // FB-2z-br（344 M1）：acorn 收集的真实注释（字符串里的伪标记不在其中）
  let ast;
  try {
    ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true, onComment: (block, commentText, start, end, startLoc, endLoc) => { comments.push({ text: commentText, start, end, line: startLoc.line, endLine: endLoc.line }); } });
  } catch (e) {
    return [{ rule: 'S14', file: rel, line: e.loc ? e.loc.line : 1, msg: `无法解析，收尾等待扫描做不了：${e.message}` }];
  }
  const hits = [];
  const extra = []; // FB-2y-br2：L2 / MED-1 的附加判红（期限实参、名字重复声明、计时器竞速、期限常量值）
  let boundedDefs = 0;
  let stepOrThrowDefs = 0;
  let stepOrThrowUsesBounded = false;
  let stepOrThrowText = null;
  let boundedStepKey = null;
  let boundedStepLine = 1;
  let stepOrThrowLine = 1;
  let bsHasTimeout = false;
  let bsHasRace = false;
  const declCount = new Map(); // 任何作用域里的声明（function / const·let·var / 参数 / catch 参数 / class）按名字计数，只关心 boundedStep、stepOrThrow 与登记的期限常量
  const noteDecl = (name) => declCount.set(name, (declCount.get(name) || 0) + 1);
  const declPat = (p) => {
    if (!p) return;
    if (p.type === 'Identifier') noteDecl(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((pr) => declPat(pr.type === 'RestElement' ? pr.argument : pr.value));
    else if (p.type === 'ArrayPattern') p.elements.forEach(declPat);
    else if (p.type === 'RestElement') declPat(p.argument);
    else if (p.type === 'AssignmentPattern') declPat(p.left);
  };
  let combinedCount = 0; // 唯一允许的组合期限出现次数
  const declKinds = new Map(); // 名字 → [{ kind, init }]（只记 Identifier 声明；kind = const / let / var；init = 去空白后的初值源码）
  const assignedNames = []; // 被赋值 / 自增自减的登记名字（登记的期限常量与 openForClose 不许有）
  const patNames = (p, out) => {
    if (!p) return out;
    if (p.type === 'Identifier') out.push(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((pr) => patNames(pr.type === 'RestElement' ? pr.argument : pr.value, out));
    else if (p.type === 'ArrayPattern') p.elements.forEach((e) => patNames(e, out));
    else if (p.type === 'RestElement') patNames(p.argument, out);
    else if (p.type === 'AssignmentPattern') patNames(p.left, out);
    return out;
  };
  // FB-2z-br（344 M2）：唯一的组合期限只绑定在登记的主上下文关闭调用上——包装函数 boundedStep + 阶段名 '主上下文关闭' + 回调 `() => context.close()` 三者都核；
  //   把同一条公式移到别的调用（截图 / 诊断 / 别的 close）会因绑定不符判红（计数仍为 1 也不放行）。
  //   登记例外（写明）：这个期限按仍开着的页数放大（openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000），所以不受 S14_MAX_MS 的单常量上限约束；无数值上界，登记例外（FB-2z-br2 LOW-5）——守的只是公式原文全等 + openForClose 初值原文全等，页数本身没有数值上限。
  const combinedBound = (callNode) => callNode && callNode.callee.type === 'Identifier' && callNode.callee.name === 'boundedStep' && callNode.arguments.length === 3
    && callNode.arguments[0].type === 'Literal' && callNode.arguments[0].value === S14_COMBINED_PHASE
    && s14TokKey(src.slice(callNode.arguments[1].start, callNode.arguments[1].end)) === S14_COMBINED_CB_KEY;
  const limitProblem = (n, fnName, callNode) => {
    if (n.type === 'Literal') return typeof n.value === 'number' && n.value >= 0 && n.value <= S14_MAX_MS ? null : `期限字面量 ${n.raw} 须是 0 到 ${S14_MAX_MS} 之间的数字`;
    if (n.type === 'Identifier') return (S14_LIMIT_CONSTS.includes(n.name) || (n.name === 'ms' && fnName === 'stepOrThrow')) ? null : `期限实参 ${n.name} 不是登记的期限常量（${S14_LIMIT_CONSTS.join(' / ')}；裸 ms 只在 stepOrThrow 函数体里原样透传时放行）`;
    if (s14TokKey(src.slice(n.start, n.end)) === S14_COMBINED_KEY) { // 唯一的组合期限：token 序列全等才放行（不做 + / * 的递归放行），并且必须绑定在登记的主上下文关闭调用上
      combinedCount += 1; // 绑定不符也计数（出现次数与 openForClose 的核对照常做），同时判红
      if (!combinedBound(callNode)) return `组合期限 ${S14_COMBINED} 只能用在登记的主上下文关闭调用上：boundedStep('${S14_COMBINED_PHASE}', ${S14_COMBINED_CB}, …)（包装函数、阶段名、回调都须全等）`;
      return null;
    }
    return `期限实参的写法不被识别（只认 ≤ ${S14_MAX_MS} 的数字字面量、登记的期限常量、stepOrThrow 体内裸 ms，以及唯一一处原文全等的 ${S14_COMBINED}）`;
  };
  const isFn = (n) => n && (n.type === 'ArrowFunctionExpression' || n.type === 'FunctionExpression');
  const anc = []; // 祖先栈（visit 进入时 push 自己、离开时 pop；parent = anc[anc.length - 2]）
  // FB-2z-br（Q18-2 = (s1)）：限时回调里的嵌套函数是否继承「已限时」——只看语法位置，不推断 Promise 去向：
  //   从该函数起向上，只认下面两种形态，且都必须以 await 或 return 收尾（或「就是 boundedStep 回调」的表达式体）；其余一律不继承（按未限时扫描）。
  //   FB-2z-br2（MED-1）/ FB-2z-br3（MED-1，预筛 de4ad444）收紧：只认「调用的第一个实参」位置，不认被调者位置与成员访问，也不认数组字面量中转——
  //     (a) 函数是 `.map(` 的第一个实参，且该 map 调用是 `Promise.all(` 的唯一实参（例：await Promise.all(xs.map(async (t) => …))）；`Promise.all([xs.map(…)])`、`Promise.all([], xs.map(…))` 里内层 Promise 没人等，判红；
  //     (b) 函数是登记的替换口调用（S14_WRAP_SLOTS，按整个调用表达式的 token 序列全等）的第一个实参。
  //     forEach / allSettled / race / any / setTimeout / 立即调用的函数表达式（IIFE）/ .then / .catch / 任何成员访问（`….catch(`）一律按未限时扫描。
  const isPromiseAllCall = (n) => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.object.type === 'Identifier' && n.callee.object.name === 'Promise' && n.callee.property.type === 'Identifier' && n.callee.property.name === 'all';
  const isMapCall = (n) => n.type === 'CallExpression' && n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.type === 'Identifier' && n.callee.property.name === 'map';
  const wrapUsed = new Map();
  const inheritsBounded = (ctx) => {
    let cur = anc[anc.length - 1];
    let i = anc.length - 2;
    const first = anc[i];
    if (!first || first.type !== 'CallExpression' || first.arguments[0] !== cur) return false; // 函数必须是某个调用的第一个实参（被调者位置、成员访问、IIFE 都不认）
    const slotKey = s14TokKey(src.slice(first.start, first.end));
    if (isMapCall(first)) {
      cur = first; i -= 1;
      const q = anc[i]; // FB-2z-br3（MED-1）：map 的结果必须是 Promise.all( 的唯一实参——不经数组字面量，也不是第二个及以后的实参（那样内层 Promise 没人等）
      if (!q || !isPromiseAllCall(q) || q.arguments.length !== 1 || q.arguments[0] !== cur) return false;
      cur = q; i -= 1;
    } else if (S14_WRAP_KEYS.has(slotKey)) { wrapUsed.set(slotKey, (wrapUsed.get(slotKey) || 0) + 1); cur = first; i -= 1; } else return false;
    const t = anc[i];
    if (!t) return false;
    if ((t.type === 'AwaitExpression' && t.argument === cur) || (t.type === 'ReturnStatement' && t.argument === cur)) return true;
    return t.type === 'ArrowFunctionExpression' && t.body === cur && t === ctx.boundedFn; // 就是 boundedStep 回调的表达式体
  };
  const visit = (node, ctx) => {
    if (!node || typeof node.type !== 'string') return;
    anc.push(node);
    const parent = anc[anc.length - 2] || null;
    let next = ctx;
    if (ctx.bounded && ctx.boundedFn !== node && (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') && !inheritsBounded(ctx)) next = { ...ctx, bounded: false }; // 嵌套函数不满足继承条件 → 按未限时扫描
    if (node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression' || node.type === 'ArrowFunctionExpression') { if (node.id) noteDecl(node.id.name); node.params.forEach(declPat); }
    else if (node.type === 'VariableDeclaration') node.declarations.forEach((d) => { if (d.id.type === 'Identifier') { const arr = declKinds.get(d.id.name) || []; arr.push({ kind: node.kind, init: d.init ? src.slice(d.init.start, d.init.end).replace(/\s+/g, '') : '', initKey: d.init ? s14TokKey(src.slice(d.init.start, d.init.end)) : '' }); declKinds.set(d.id.name, arr); } });
    else if (node.type === 'AssignmentExpression') patNames(node.left, assignedNames);
    else if (node.type === 'UpdateExpression') patNames(node.argument, assignedNames);
    else if ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left && node.left.type !== 'VariableDeclaration') patNames(node.left, assignedNames); // for (SETUP_MS of …) 也是赋值
    if (node.type === 'VariableDeclarator') declPat(node.id);
    else if (node.type === 'CatchClause') declPat(node.param);
    else if ((node.type === 'ClassDeclaration' || node.type === 'ClassExpression') && node.id) noteDecl(node.id.name);
    if (node.type === 'FunctionDeclaration' && node.id) {
      if (node.id.name === 'boundedStep') { boundedDefs += 1; boundedStepKey = s14TokKey(src.slice(node.start, node.end)); boundedStepLine = node.loc.start.line; } // J-2（br5）：真实套件模式下定义整体 token 序列全等
      if (node.id.name === 'stepOrThrow') {
        stepOrThrowDefs += 1;
        stepOrThrowText = s14TokKey(src.slice(node.start, node.end)); // MED-1（br4）：定义整体按 token 序列与规范原文全等
        stepOrThrowLine = node.loc.start.line;
        for (const prm of node.params) { // MED-A：stepOrThrow 的默认参数（`ms = 15000` 的右侧）也走期限判定；这里不放行裸 ms（默认值里引用自己没有意义）
          if (prm.type === 'AssignmentPattern') { const problem = limitProblem(prm.right, null); if (problem) extra.push({ line: prm.loc.start.line, msg: `stepOrThrow 默认参数的期限：${problem}` }); }
        }
      }
      next = { ...next, fn: node.id.name };
    }
    let boundedCall = false;
    if (node.type === 'CallExpression') {
      const callee = node.callee;
      boundedCall = callee.type === 'Identifier' && (callee.name === 'boundedStep' || callee.name === 'stepOrThrow'); // stepOrThrow = boundedStep + 不是 done 就抛（用例本体用），定义体必须真的调用 boundedStep（下面核对）
      if (callee.type === 'Identifier' && callee.name === 'boundedStep' && ctx.fn === 'stepOrThrow') stepOrThrowUsesBounded = true;
      if (ctx.fn === 'boundedStep') { // MED-1：boundedStep 函数体里必须有 setTimeout( 与 Promise.race(——去掉计时器竞速（return await work）就判红
        if (callee.type === 'Identifier' && callee.name === 'setTimeout') bsHasTimeout = true;
        if (callee.type === 'MemberExpression' && callee.object.type === 'Identifier' && callee.object.name === 'Promise' && s14MemberName(callee) === 'race') bsHasRace = true;
      }
      if (boundedCall) {
        const args = node.arguments;
        // FB-2z-br2（MED-2，预筛 P4 / P5 / P9）：boundedStep / stepOrThrow 这个调用本身也按语法位置判——父节点只能是 await、return、箭头函数的表达式体；
        //   不带 await 的语句（`boundedStep(…);`）、赋值（`closed = boundedStep(…)`）、变量初值、别的调用的实参等一律红（没人等它，或等的是回调之外的 Promise，限时就没有意义）。
        {
          const okPos = parent && (parent.type === 'AwaitExpression' || parent.type === 'ReturnStatement' || (parent.type === 'ArrowFunctionExpression' && parent.body === node));
          if (!okPos) extra.push({ line: node.loc.start.line, msg: `${callee.name}( 调用的位置不合规（父节点 ${parent ? parent.type : '无'}）：boundedStep / stepOrThrow 的调用只能直接 await、return，或作为箭头函数的表达式体；不带 await 的语句 / 赋值 / 变量初值 / 别的调用的实参都不行（限时只在被等待时才有意义）` });
        }
        // FB-2z-br（344 H1，Q18-2 = (s1)）：调用形状硬门——任何实参是展开 → 红（`...[fn, 99999999]` 会让语法树上的实参数与运行时不一致）；boundedStep 恰好 3 个实参、stepOrThrow 2 或 3 个；第二实参必须是函数字面量。
        //   唯一豁免：stepOrThrow 定义体里转发 `fn` 的那一处（按定义位置 ctx.fn === 'stepOrThrow' 豁免，不加名字放行；定义整体由 S14_SOT 全等门钉住）
        const forwarding = callee.name === 'boundedStep' && ctx.fn === 'stepOrThrow';
        if (args.some((a) => a.type === 'SpreadElement')) extra.push({ line: node.loc.start.line, msg: `${callee.name}( 的实参里有展开（...）：展开会让语法树上的实参个数、位置与运行时不一致，期限与回调无法核对` });
        else if (!forwarding) {
          // boundedStep 少于 3 个实参由下面的「必须带第三个实参（期限）」报，这里只报多出的
          const badCount = callee.name === 'boundedStep' ? args.length > 3 : !(args.length === 2 || args.length === 3);
          if (badCount) extra.push({ line: node.loc.start.line, msg: `${callee.name}( 的实参个数必须是 ${callee.name === 'boundedStep' ? '恰好 3 个（阶段名、回调、期限）' : '2 或 3 个（阶段名、回调、可选期限）'}，实际 ${args.length} 个` });
          if (args.length >= 2 && !isFn(args[1])) extra.push({ line: node.loc.start.line, msg: `${callee.name}( 的第二个实参必须是函数字面量（箭头函数或 function 表达式）：传变量 / 调用结果 / 其他表达式，回调里的内容无法扫描` });
        }
        if (args.length >= 3 && !args.some((a) => a.type === 'SpreadElement')) { // L2：期限实参
          const problem = limitProblem(args[2], ctx.fn, node);
          if (problem) extra.push({ line: node.loc.start.line, msg: `${callee.name}( 的期限：${problem}` });
        } else if (callee.name === 'boundedStep' && args.length < 3 && !args.some((a) => a.type === 'SpreadElement')) extra.push({ line: node.loc.start.line, msg: 'boundedStep( 必须带第三个实参（期限）' });
      }
      let method = s14MemberName(callee);
      let eff = callee;
      // 借调：<x>.close.call( / .apply( —— 方法名与接收者取被借的那一级（x.close 的 x）
      if ((method === 'call' || method === 'apply') && callee.object && callee.object.type === 'MemberExpression') {
        const inner = s14MemberName(callee.object);
        if (inner && (S14_NAMES.includes(inner) || inner === '<computed>')) { method = inner; eff = callee.object; }
      }
      if (method !== null && (S14_NAMES.includes(method) || method === '<computed>')) {
        if (!next.bounded) {
          hits.push({ line: node.loc.start.line, endLine: node.loc.end.line, method, receiver: src.slice(eff.object.start, eff.object.end).replace(/\s+/g, ' ').slice(0, 40), fn: ctx.fn || null, callbackArg: node.arguments.length === 1 && isFn(node.arguments[0]) });
        } else {
          // FB-2z-br（344 H2，Q18-2 = (s1)）：限时回调内部的受监控调用按语法位置判——父节点只能是 await、箭头函数的表达式体、return；
          //   赋值 / 变量初值 / 数组元素 / 别的调用的实参 / 没有 await 的表达式语句 / 条件与逻辑表达式……一律红（回调返回 undefined 而 Promise 在回调外被等待，竞速立即按完成处理）。`x = await page.close()` 合规（await 在回调内）。
          const posOk = parent && (parent.type === 'AwaitExpression' || parent.type === 'ReturnStatement' || (parent.type === 'ArrowFunctionExpression' && parent.body === node));
          if (!posOk) extra.push({ line: node.loc.start.line, msg: `${src.slice(eff.object.start, eff.object.end).replace(/\s+/g, ' ').slice(0, 40)}.${method === '<computed>' ? '[计算成员](' : method + '('} 在 boundedStep 回调里，但位置不合规（父节点 ${parent ? parent.type : '无'}）：限时回调里的受监控调用只能直接 await、return，或作为箭头函数的表达式体；赋值 / 变量初值 / 数组元素 / 别的调用的实参 / 不带 await 的语句 / 条件表达式都不行（回调返回后 Promise 在回调外被等待就不再限时）` });
        }
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const val = node[key];
      const kids = Array.isArray(val) ? val : [val];
      for (const kid of kids) {
        if (!kid || typeof kid.type !== 'string') continue;
        // boundedStep(phase, fn, ms)：第二个实参若是函数表达式，它的函数体里的调用算「已限时」；其余实参（含非函数的第二实参）照常扫
        const inBoundedFn = boundedCall && key === 'arguments' && node.arguments[1] === kid && isFn(kid);
        visit(kid, inBoundedFn ? { ...next, bounded: true, boundedFn: kid } : next);
      }
    }
    anc.pop();
  };
  visit(ast, { bounded: false, fn: null });
  if (boundedDefs !== 1) findings.push({ rule: 'S14', file: rel, line: 1, msg: `boundedStep 必须恰好定义一次（FunctionDeclaration），实际 ${boundedDefs} 个` });
  if (boundedDefs === 1 && (!bsHasTimeout || !bsHasRace)) findings.push({ rule: 'S14', file: rel, line: 1, msg: `boundedStep 函数体里必须同时有 setTimeout( 与 Promise.race(（计时器竞速），实际 setTimeout ${bsHasTimeout ? '有' : '无'}、Promise.race ${bsHasRace ? '有' : '无'}` });
  for (const name of ['boundedStep', 'stepOrThrow']) { // L2①：名字在任何作用域里只允许一次声明（局部变量 / 参数 / 内层函数不得同名遮蔽）
    if ((declCount.get(name) || 0) > 1) findings.push({ rule: 'S14', file: rel, line: 1, msg: `${name} 这个名字在文件内只允许声明一次（任何作用域的 function / const / let / var / 参数 / catch 参数 / class 都算），实际 ${declCount.get(name)} 次` });
  }
  // L2②：登记的期限常量必须各声明一次、在顶层以 `const` + ≤ 120000 的数字字面量声明（防止把常量本身改成超大值 / 非数字 / let 后再赋值）
  const topConsts = new Map();
  for (const st of ast.body) if (st.type === 'VariableDeclaration') for (const d of st.declarations) if (d.id.type === 'Identifier' && d.init && d.init.type === 'Literal' && typeof d.init.value === 'number') topConsts.set(d.id.name, { value: d.init.value, kind: st.kind });
  for (const name of S14_LIMIT_CONSTS) {
    const c = topConsts.get(name);
    if (!c || c.kind !== 'const' || (declCount.get(name) || 0) !== 1 || c.value < 0 || c.value > S14_MAX_MS) findings.push({ rule: 'S14', file: rel, line: 1, msg: `期限常量 ${name} 必须在顶层以 const + 0 到 ${S14_MAX_MS} 之间的数字字面量声明恰好一次，实际 ${!c ? '没有顶层数字字面量声明' : '值 ' + c.value + '、' + c.kind}、声明 ${declCount.get(name) || 0} 次` });
  }
  for (const name of [...S14_LIMIT_CONSTS, S14_COUNT_NAME, 'boundedStep', 'stepOrThrow']) { // FB-2y-br5 J-1：对 boundedStep / stepOrThrow 重新赋值（含解构 / 逗号表达式里的赋值）也判红
    if (assignedNames.includes(name)) findings.push({ rule: 'S14', file: rel, line: 1, msg: `${name} 被赋值 / 自增自减（登记的期限常量、${S14_COUNT_NAME}、boundedStep、stepOrThrow 全文件不许有赋值表达式）` });
  }
  // 唯一的组合期限：真实套件里恰好出现 1 次（expectCombined）；出现多于 1 次一律红；出现时 openForClose 必须只声明一次、const、初值（真实套件：token 序列全等 S14_OFC_INIT；合成片段：以 .length 结尾）
  if (combinedCount > 1 || (opts.expectCombined && combinedCount !== 1)) findings.push({ rule: 'S14', file: rel, line: 1, msg: `组合期限 ${S14_COMBINED} 必须${opts.expectCombined ? '恰好' : '至多'}出现 1 次，实际 ${combinedCount} 次` });
  if (combinedCount > 0 || opts.expectCombined) {
    const infos = declKinds.get(S14_COUNT_NAME) || [];
    const ofcExact = opts.expectCombined ? (infos[0] && infos[0].initKey === S14_OFC_KEY) : (infos[0] && infos[0].init.endsWith('.length')); // 真实套件全等 S14_OFC_INIT（token 序列）；合成片段以 .length 结尾（片段里没有 caseTracked）
    if ((declCount.get(S14_COUNT_NAME) || 0) !== 1 || infos.length !== 1 || infos[0].kind !== 'const' || !ofcExact) findings.push({ rule: 'S14', file: rel, line: 1, msg: `${S14_COUNT_NAME} 必须全文件只声明一次、const、初值${opts.expectCombined ? '全等当前原文（token 序列）：' + S14_OFC_INIT : '以 .length 结尾'}，实际声明 ${declCount.get(S14_COUNT_NAME) || 0} 次：${infos.map((i) => i.kind + ' = ' + i.init.slice(0, 40)).join(' | ') || '（无）'}` });
  }
  if (opts.expectCombined) for (const slot of S14_WRAP_SLOTS) { // FB-2z-br2：两个登记的替换口在真实套件里各被识别恰好 1 次（改写法 / 删 / 多一处都红）
    const used = wrapUsed.get(s14TokKey(slot)) || 0;
    if (used !== 1) findings.push({ rule: 'S14', file: rel, line: 1, msg: `登记的替换口调用 ${slot} 在限时回调里必须恰好被识别 1 次，实际 ${used} 次（写法与登记原文全等才继承「已限时」）` });
  }
  for (const e of extra) findings.push({ rule: 'S14', file: rel, line: e.line, msg: e.msg });
  if (stepOrThrowDefs === 1 && stepOrThrowText !== S14_SOT_KEY) findings.push({ rule: 'S14', file: rel, line: stepOrThrowLine, msg: `stepOrThrow 的定义必须与规范原文全等（按 token 序列比较；体内不许改写 / 遮蔽 ms，不许多一句少一句，字符串字面量里的空白也算）：规范 ${S14_SOT}` });
  if (opts.expectCombined && boundedDefs === 1 && boundedStepKey !== S14_BS_KEY) findings.push({ rule: 'S14', file: rel, line: boundedStepLine, msg: 'boundedStep 的定义必须与规范原文全等（按 token 序列比较；定义体内不许改写 ms、不许遮蔽 setTimeout / Promise、不许加条件分支；规范原文见 verify-sysbuild-static.js 的 S14_BS）' });
  if (opts.expectCombined && stepOrThrowDefs !== 1) findings.push({ rule: 'S14', file: rel, line: 1, msg: `真实套件里 stepOrThrow 必须是恰好一个 FunctionDeclaration（用 const 箭头函数等写法会绕开定义全等门），实际 ${stepOrThrowDefs} 个` });
  if (stepOrThrowDefs > 1 || (stepOrThrowDefs === 1 && !stepOrThrowUsesBounded)) findings.push({ rule: 'S14', file: rel, line: 1, msg: `stepOrThrow 若存在必须恰好定义一次且函数体里调用 boundedStep（它只是「boundedStep + 不是 done 就抛」的壳），实际定义 ${stepOrThrowDefs} 个、调用 boundedStep：${stepOrThrowUsesBounded}` });
  // FB-2z-br（344 M1）：白名单标记只认 acorn 收集的真实注释（字符串里的 'S14-allow:' 不算）。一条白名单要同时满足：位置（所在函数 + 接收者 + 方法）全等登记、实参形态 = 恰好一个函数字面量（回调式 close）、
  //   有一条标记注释落在该调用占的行范围内；另外全文件的标记注释总数必须等于白名单条数——多出的标记（独立一行 / 落在别的合规调用上 / 重复）逐条判红。
  const markerComments = comments.filter((c) => /S14-allow:/.test(c.text));
  const usedMarkers = new Set();
  const markerOnLines = (from, to) => markerComments.filter((c) => c.line <= to && c.endLine >= from);
  const matched = new Map();
  for (const h of hits) {
    const idx = S14_ALLOWED.findIndex((a) => a.method === h.method && a.receiver === h.receiver && a.fn === h.fn);
    const marks = markerOnLines(h.line, h.endLine);
    if (idx >= 0 && h.callbackArg && marks.length === 1 && !usedMarkers.has(marks[0])) { usedMarkers.add(marks[0]); matched.set(idx, (matched.get(idx) || 0) + 1); continue; }
    marks.forEach((c) => usedMarkers.add(c));
    findings.push({ rule: 'S14', file: rel, line: h.line, msg: `${h.receiver}.${h.method === '<computed>' ? '[计算成员](' : h.method + '('} 在 boundedStep 回调之外：收尾 / 用例里对 Playwright 的等待一律经 boundedStep（或 stepOrThrow），不得裸调用${marks.length ? '（该调用带了 S14-allow 标记，但不是白名单登记的那一条）' : ''}${idx >= 0 && !h.callbackArg ? '（位置虽是白名单登记的，但实参形态不是「恰好一个函数字面量」的回调式 close）' : ''}` });
  }
  S14_ALLOWED.forEach((a, i) => { if (matched.get(i) !== 1) findings.push({ rule: 'S14', file: rel, line: 1, msg: `白名单条目「${a.fn}() 里的 ${a.receiver}.${a.method}( ——${a.why}」必须恰好出现 1 次（回调式调用，且调用占的行里有 S14-allow: 标记注释），实际 ${matched.get(i) || 0} 次` }); });
  for (const c of markerComments) if (!usedMarkers.has(c)) findings.push({ rule: 'S14', file: rel, line: c.line, msg: `多余的 S14-allow 标记注释（第 ${c.line} 行）：标记只许出现在白名单登记的那一条调用上，字符串里的伪标记不算，独立一行 / 落在别处的标记一律判红` });
  return findings;
}

// ── S15 浏览器套件：用例通过与否只在唯一判定点、凭证据来源清单决定（FB-2z-br，用户 Q18-1 = (b)，codex 342 H1）────────────────────────
// 背景：用例「计通过」原先散落在多处检查之后，最终关闭期间才出现的页面错误没有任何判定读到它（342 H1：results.json 里能同时出现「全部通过」与非空 pageErrors）。
//   现在套件里 run 的用例循环有一张证据来源清单 evidenceSources（一个数组，每项 = 名字 + 「取本例新增证据」的函数），主上下文关闭与最终取样之后逐项调用合成 caseEvidence，
//   `passed += 1` 全文件只此一处、条件 = 本体与收尾未进 catch 且 caseEvidence 为空。本规则守这个结构不被改回去 / 绕开（威胁模型同 S14：防诚实编码下的遗漏与回退，不防蓄意改写）：
//   ① 清单数组字面量与登记原文 token 序列全等（删一项、改名、改取数函数都红）；evidenceSources 全文件只声明一次，除 `evidenceSources.flatMap(…)` 之外不许再被引用
//      （防 push / splice / length = 0 / 起别名；FB-2z-br2 起恰好 3 次，见下面 ⑥）；`const caseEvidence = evidenceSources.flatMap((source) => source.read())` 的初值与登记原文全等；
//   ② 登记的三个取数游标（takeRoute / takeClose / takePageErrors：把 routeErrors / closeFailures / errors 这三个证据载体变成「本例新增」的唯一出口）的定义与登记原文全等；
//      （FB-2z-br2 LOW-3：S15 只钉这 3 个游标；takeInflight / takeUnroute / takeDiagUnroute 及 reportedInflight / unrouteReported / diagUnrouteReported 等其余游标不在钉住范围，属残余——
//       它们只服务于报告去重，最终判定读 read、不依赖它们，所以改坏它们只会让报告多 / 少一条重复文字，不会让带证据的用例计通过。）
//   ③ `passed` 全文件声明一次、只有一处写入，写入形态必须是 `passed += 1`，且位于 if 的 consequent 里，该 if 的条件与登记原文 token 序列全等
//      （含 passed++ / ++passed / passed = passed + 1 / 解构赋值 / for-of 头等任何写入都算；多一处、少一处、换写法、条件被放宽都红）；
//   ④ pageFor / buildPage（页面开出与事件监听、路由 / 关闭包装都在这两个函数里）往里 push（及 unshift）的数组，接收者必须是登记的载体：
//      errors（页面错误）、routeErrors（路由回调异常）、t.closeFailures / owner.closeFailures（关闭失败）都是证据载体（由 ② 的游标消费）；myTracked 是跟踪表（不是证据）。往未登记的数组 push 判红——
//      新增一类证据载体必须同时在清单里加一项、在这里登记。
//   残余（登记）：证据载体里的内容被改写成「看起来没有证据」（例如把 errors 清空）、take 函数本身逻辑被改坏（清单数组全等门已钉住它们的写法，游标定义也钉住）、b3 自检与 fb2r 从行为侧守；
//     通过计数以外的返回值（passed 以外的字段）不在本规则内。
//   FB-2z-br2（MED-3，结构性改法）：最终判定不再依赖游标。清单每项 = 名字 + read（读自本例开始以来的全部证据，不推进任何游标）+ take（旧的游标取数，只供报告去重）；caseEvidence 由每项的 read 合成，
//   通过与否只看它是否为空。相应收紧 / 新增的硬门：
//   ⑤ 清单每一项都必须有 read，且 read 的函数体里不得出现 take* / *Reported / *Cursor 这类名字、不得有赋值 / 自增自减、不得调用 add / push / splice / pop / shift / unshift / clear / delete / set（读函数不许推进游标或改证据载体；
//      清单整体已被登记原文钉住，这一条是「改清单时同步改登记原文也不能把游标推进塞进 read」的第二道门）；
//   ⑥ `evidenceSources` 声明之后恰好被引用 3 次，都必须是 `evidenceSources.flatMap(…)`：2 次的实参是 `(source) => source.read()`（判定一次、未通过时的报告文字一次），1 次是 `(source) => source.take()`（本体已失败时附加「尚未报过」的新增证据）；
//   ⑦ caseEvidence 声明之后只许被引用一次，形态必须是 `caseEvidence.length === 0`（不许拿它拼报告、不许 .length = 0、不许起别名）。
//   ⑧（FB-2z-br3，预筛 de4ad444 MED-2）：判定还依赖证据清单之外的一个输入——本体与收尾抛出的异常（含收尾超时那条 throw）经 bodyFailed 判红，所以 bodyFailed 也钉住：
//      全文件恰好一处 `let bodyFailed = false` 声明；恰好一处写入，且是 `bodyFailed = true`，位于 `await task(page)`（全文件恰好一处）所在 try 的 catch 子句第一句
//      （判定前清零、删掉写入、条件写入、写到别的 try 都判红）。收尾超时那条 throw 本身的行为侧由 b3 单元自检「收尾超时、随后最终关闭排空成功」一例守。
//   残余（登记）：证据载体之外的游标（reportedRoute / reportedClose / reportedInflight / drainReported 的维护、pageErrorCursor 以外的游标）属于 take 的报告去重，S15 只钉判定用的 read；
//     「诊断解除路由」这一项在最终判定时恒为空（诊断只在本体失败时才跑，那时已经 bodyFailed），保留在清单里是为了让「新增一类证据」的约定统一。
const S15_SOURCES = String.raw`[
                { name: '主上下文关闭结果', read: () => mainCloseNote, take: () => { const notes = mainCloseNote; mainCloseNote = []; return notes; } },
                { name: '关闭失败', read: () => caseTracked.flatMap((t) => t.closeFailures), take: () => takeClose() },
                { name: '路由回调异常', read: () => { const all = caseTracked.flatMap((t) => t.routeErrors).map(routeErrorText); return all.length ? ['[收尾] 路由回调异常（最终关闭期间新增）：' + all.join(' / ')] : []; }, take: () => { const late = takeRoute().map(routeErrorText); return late.length ? ['[收尾] 路由回调异常（最终关闭期间新增）：' + late.join(' / ')] : []; } },
                { name: '解除路由失败', read: () => (unrouteFailures.length ? ['[收尾] 解除路由失败：' + unrouteFailures.join(' / ')] : []), take: () => { const fresh = takeUnroute(); return fresh.length ? ['[收尾] 解除路由失败：' + fresh.join(' / ')] : []; } },
                { name: '诊断解除路由', read: () => diagUnroute, take: () => takeDiagUnroute() },
                { name: '页面错误', read: () => { const all = errors.slice(errorsBefore); return all.length ? ['[收尾] 页面错误：' + all.join(' / ')] : []; }, take: () => { const fresh = takePageErrors(); return fresh.length ? ['[收尾] 页面错误：' + fresh.join(' / ')] : []; } },
                { name: '仍在途回调', read: () => { const all = caseTracked.flatMap((t) => [...t.inflight].filter(([p]) => !t.drainReported.has(p)).map(([, label]) => label)); return all.length ? ['[收尾] 最终取样时仍有 ' + all.length + ' 个路由回调在期限内没有结束：' + all.join(' / ')] : []; }, take: () => { const fresh = takeInflight(); return fresh.length ? ['[收尾] 最终取样时仍有 ' + fresh.length + ' 个路由回调在期限内没有结束：' + fresh.join(' / ')] : []; } },
            ]`;
const S15_REG = Object.freeze({
  sourcesKey: s14TokKey(S15_SOURCES),
  sourcesText: S15_SOURCES,
  readFlatKey: s14TokKey('(source) => source.read()'),
  takeFlatKey: s14TokKey('(source) => source.take()'),
  caseEvidenceKey: s14TokKey('evidenceSources.flatMap((source) => source.read())'),
  condText: '!bodyFailed && caseEvidence.length === 0',
  condKey: s14TokKey('!bodyFailed && caseEvidence.length === 0'),
  takers: Object.freeze({
    takeRoute: s14TokKey('() => caseTracked.flatMap((t) => { const fresh = t.routeErrors.slice(t.reportedRoute); t.reportedRoute = t.routeErrors.length; return fresh; })'),
    takeClose: s14TokKey('() => caseTracked.flatMap((t) => { const fresh = t.closeFailures.slice(t.reportedClose); t.reportedClose = t.closeFailures.length; return fresh; })'),
    takePageErrors: s14TokKey('() => { const fresh = errors.slice(pageErrorCursor); pageErrorCursor = errors.length; return fresh; }'),
  }),
  pushFns: Object.freeze(['pageFor', 'buildPage']),
  pushReceivers: Object.freeze(['errors', 'routeErrors', 't.closeFailures', 'owner.closeFailures', 'myTracked']),
});
function scanEvidenceGate(text, rel, reg) {
  const src = text.replace(/\r\n/g, '\n');
  let ast;
  try { ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, locations: true }); }
  catch (e) { return [{ rule: 'S15', file: rel, line: e.loc ? e.loc.line : 1, msg: `无法解析，证据判定扫描做不了：${e.message}` }]; }
  const findings = [];
  const note = (line, msg) => findings.push({ rule: 'S15', file: rel, line, msg });
  const decls = new Map(); // 名字 → [{ node: VariableDeclarator, kind }]
  const fnDecls = new Map(); // FunctionDeclaration 名字 → 个数
  const counterWrites = []; // 对 passed 的写入：{ node, stack }
  const bodyWrites = []; // 对 bodyFailed 的写入：{ node, stack }（FB-2z-br3 MED-2 a）
  const taskAwaits = []; // `await task(page)`：{ node, stack }
  const pushCalls = []; // { call, enclosing: FunctionDeclaration 名字列表, receiver }
  const sourceRefs = []; // evidenceSources 的引用：{ node, parent, grand }
  const caseEvidenceRefs = []; // caseEvidence 的引用（不含声明处）：FB-2z-br2 ⑦
  const namesOf = (p, out) => {
    if (!p) return out;
    if (p.type === 'Identifier') out.push(p.name);
    else if (p.type === 'ObjectPattern') p.properties.forEach((pr) => namesOf(pr.type === 'RestElement' ? pr.argument : pr.value, out));
    else if (p.type === 'ArrayPattern') p.elements.forEach((el) => namesOf(el, out));
    else if (p.type === 'RestElement') namesOf(p.argument, out);
    else if (p.type === 'AssignmentPattern') namesOf(p.left, out);
    return out;
  };
  const isFn = (n) => n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression';
  const visit = (node, stack) => {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'VariableDeclaration') for (const d of node.declarations) if (d.id.type === 'Identifier') { const arr = decls.get(d.id.name) || []; arr.push({ node: d, kind: node.kind }); decls.set(d.id.name, arr); }
    if (node.type === 'FunctionDeclaration' && node.id) fnDecls.set(node.id.name, (fnDecls.get(node.id.name) || 0) + 1);
    let written = null;
    if (node.type === 'AssignmentExpression') written = namesOf(node.left, []);
    else if (node.type === 'UpdateExpression') written = namesOf(node.argument, []);
    else if ((node.type === 'ForInStatement' || node.type === 'ForOfStatement') && node.left && node.left.type !== 'VariableDeclaration') written = namesOf(node.left, []);
    if (written && written.includes('passed')) counterWrites.push({ node, stack: stack.slice() });
    if (written && written.includes('bodyFailed')) bodyWrites.push({ node, stack: stack.slice() }); // FB-2z-br3（MED-2 a）
    if (node.type === 'AwaitExpression' && node.argument && node.argument.type === 'CallExpression' && node.argument.callee.type === 'Identifier' && node.argument.callee.name === 'task'
      && node.argument.arguments.length === 1 && node.argument.arguments[0].type === 'Identifier' && node.argument.arguments[0].name === 'page') taskAwaits.push({ node, stack: stack.slice() });
    if (written && written.includes('evidenceSources')) note(node.loc.start.line, 'evidenceSources 被赋值（清单只许在声明处以数组字面量给出）');
    if (node.type === 'CallExpression') {
      const method = s14MemberName(node.callee);
      if (method === 'push' || method === 'unshift') {
        const enclosing = stack.filter((a) => a.type === 'FunctionDeclaration' && a.id).map((a) => a.id.name);
        pushCalls.push({ call: node, enclosing, receiver: src.slice(node.callee.object.start, node.callee.object.end).replace(/\s+/g, '') });
      }
    }
    if (node.type === 'Identifier' && node.name === 'evidenceSources') {
      const parent = stack[stack.length - 1];
      const isDeclId = parent && parent.type === 'VariableDeclarator' && parent.id === node;
      const isPropName = parent && parent.type === 'MemberExpression' && parent.property === node && !parent.computed;
      const isKey = parent && parent.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand;
      if (!isDeclId && !isPropName && !isKey) sourceRefs.push({ node, parent, grand: stack[stack.length - 2] });
    }
    if (node.type === 'Identifier' && node.name === 'caseEvidence') {
      const parent = stack[stack.length - 1];
      const isDeclId = parent && parent.type === 'VariableDeclarator' && parent.id === node;
      const isPropName = parent && parent.type === 'MemberExpression' && parent.property === node && !parent.computed;
      const isKey = parent && parent.type === 'Property' && parent.key === node && !parent.computed && !parent.shorthand;
      if (!isDeclId && !isPropName && !isKey) caseEvidenceRefs.push({ node, parent, grand: stack[stack.length - 2] });
    }
    stack.push(node);
    for (const key of Object.keys(node)) {
      if (key === 'loc') continue;
      const val = node[key];
      for (const kid of Array.isArray(val) ? val : [val]) if (kid && typeof kid.type === 'string') visit(kid, stack);
    }
    stack.pop();
  };
  visit(ast, []);
  // ① 清单与 caseEvidence
  const srcDecls = decls.get('evidenceSources') || [];
  if (srcDecls.length !== 1 || srcDecls[0].kind !== 'const') note(srcDecls[0] ? srcDecls[0].node.loc.start.line : 1, `evidenceSources 必须恰好声明一次且是 const，实际声明 ${srcDecls.length} 次${srcDecls[0] ? '（' + srcDecls[0].kind + '）' : ''}`);
  else {
    const init = srcDecls[0].node.init;
    if (!init || init.type !== 'ArrayExpression' || s14TokKey(src.slice(init.start, init.end)) !== reg.sourcesKey) note(srcDecls[0].node.loc.start.line, `证据来源清单的内容必须与登记原文全等（按 token 序列比较：删一项、改名、改取数函数都判红；新增证据来源须同时更新本守卫的 S15_SOURCES）`);
  }
  // ⑥（FB-2z-br2）evidenceSources 声明之后恰好 3 次引用，都是 evidenceSources.flatMap(<实参>)：实参 (source) => source.read() 两次（判定、未通过时的报告文字），(source) => source.take() 一次（本体已失败时附加新增证据）
  const flatRefs = sourceRefs.filter((r) => r.parent && r.parent.type === 'MemberExpression' && r.parent.object === r.node && !r.parent.computed && r.parent.property.name === 'flatMap' && r.grand && r.grand.type === 'CallExpression' && r.grand.callee === r.parent);
  const flatArgKey = (r) => (r.grand.arguments.length === 1 ? s14TokKey(src.slice(r.grand.arguments[0].start, r.grand.arguments[0].end)) : null);
  const readRefs = flatRefs.filter((r) => flatArgKey(r) === reg.readFlatKey);
  const takeRefs = flatRefs.filter((r) => flatArgKey(r) === reg.takeFlatKey);
  if (srcDecls.length === 1 && (sourceRefs.length !== 3 || flatRefs.length !== 3 || readRefs.length !== 2 || takeRefs.length !== 1)) note(sourceRefs[0] ? sourceRefs[0].node.loc.start.line : 1, `evidenceSources 声明之后必须恰好被引用 3 次，且都是 evidenceSources.flatMap(…)：(source) => source.read() 两次、(source) => source.take() 一次（不许 push / splice / length = 0 / 起别名 / 传给别的函数 / 判定改用 take），实际引用 ${sourceRefs.length} 次、其中 flatMap 调用 ${flatRefs.length} 次（read ${readRefs.length}、take ${takeRefs.length}）`);
  const ceDecls = decls.get('caseEvidence') || [];
  if (ceDecls.length !== 1 || ceDecls[0].kind !== 'const' || !ceDecls[0].node.init || s14TokKey(src.slice(ceDecls[0].node.init.start, ceDecls[0].node.init.end)) !== reg.caseEvidenceKey) note(ceDecls[0] ? ceDecls[0].node.loc.start.line : 1, 'caseEvidence 必须恰好声明一次、const、初值与登记原文全等（evidenceSources.flatMap((source) => source.read())；判定读 read，不读 take）');
  // ⑦ caseEvidence 声明之后只许被引用一次：caseEvidence.length === 0
  if (ceDecls.length === 1) {
    const ceRefs = caseEvidenceRefs;
    const okShape = (r) => r.parent && r.parent.type === 'MemberExpression' && r.parent.object === r.node && !r.parent.computed && r.parent.property.name === 'length'
      && r.grand && r.grand.type === 'BinaryExpression' && r.grand.operator === '===' && r.grand.left === r.parent && r.grand.right.type === 'Literal' && r.grand.right.value === 0;
    if (ceRefs.length !== 1 || !okShape(ceRefs[0])) note(ceRefs[0] ? ceRefs[0].node.loc.start.line : 1, `caseEvidence 声明之后只许被引用一次，且必须是 caseEvidence.length === 0（不许拿它拼报告、.length = 0、起别名、传给别的函数），实际引用 ${ceRefs.length} 次`);
  }
  // ⑤ 清单每项都有 read，且 read 函数体不得推进游标 / 改证据载体
  if (srcDecls.length === 1 && srcDecls[0].node.init && srcDecls[0].node.init.type === 'ArrayExpression') {
    const READ_BAD_NAME = /^take|^reported|Cursor$|^(?!drainReported$)\w+Reported$/; // drainReported 只在 read 里 .has 读，不算（它只由排空写入）
    const READ_BAD_CALL = new Set(['add', 'push', 'splice', 'pop', 'shift', 'unshift', 'clear', 'delete', 'set', 'fill', 'sort', 'reverse', 'copyWithin']);
    const readProblems = (n, out) => {
      if (!n || typeof n.type !== 'string') return;
      if (n.type === 'Identifier' && READ_BAD_NAME.test(n.name)) out.push(`引用了 ${n.name}`);
      if (n.type === 'MemberExpression' && !n.computed && n.property.type === 'Identifier' && READ_BAD_NAME.test(n.property.name)) out.push(`引用了 .${n.property.name}`);
      if (n.type === 'AssignmentExpression' || n.type === 'UpdateExpression') out.push('有赋值 / 自增自减');
      if (n.type === 'CallExpression') { const m = s14MemberName(n.callee); if (m && READ_BAD_CALL.has(m)) out.push(`调用了 .${m}(`); }
      for (const key of Object.keys(n)) { if (key === 'loc') continue; const val = n[key]; for (const kid of Array.isArray(val) ? val : [val]) if (kid && typeof kid.type === 'string') readProblems(kid, out); }
    };
    for (const el of srcDecls[0].node.init.elements) {
      const props = el && el.type === 'ObjectExpression' ? el.properties : [];
      const rd = props.find((pr) => pr.type === 'Property' && !pr.computed && ((pr.key.type === 'Identifier' && pr.key.name === 'read') || (pr.key.type === 'Literal' && pr.key.value === 'read')));
      if (!rd || !isFn(rd.value)) { note(el ? el.loc.start.line : 1, '证据来源清单的每一项都必须有 read 函数（判定读 read，不读 take）'); continue; }
      const probs = []; readProblems(rd.value.body, probs);
      if (probs.length) note(rd.loc.start.line, `清单里 read 函数体不得推进游标 / 改证据载体（read 是最终判定读的「全部证据」，不许有副作用）：${[...new Set(probs)].join('；')}`);
    }
  }
  // ② 取数游标
  for (const name of Object.keys(reg.takers)) {
    const ds = decls.get(name) || [];
    const key = ds.length === 1 && ds[0].node.init ? s14TokKey(src.slice(ds[0].node.init.start, ds[0].node.init.end)) : null;
    if (ds.length !== 1 || ds[0].kind !== 'const' || key !== reg.takers[name]) note(ds[0] ? ds[0].node.loc.start.line : 1, `${name} 的定义必须与登记原文全等（恰好声明一次、const；它是证据载体变成「本例新增」的唯一出口，改写会让载体里的证据读不到）`);
  }
  // ③ passed 的写入
  const passedDecls = decls.get('passed') || [];
  if (passedDecls.length !== 1) note(passedDecls[1] ? passedDecls[1].node.loc.start.line : 1, `passed 必须恰好声明一次（不许在内层重声明遮蔽），实际 ${passedDecls.length} 次`);
  if (counterWrites.length !== 1) note(counterWrites[0] ? counterWrites[0].node.loc.start.line : 1, `passed 的写入必须恰好 1 处（用例计通过只在唯一判定点；passed += 1 / passed++ / passed = passed + 1 / 解构赋值都算写入），实际 ${counterWrites.length} 处`);
  else {
    const { node, stack } = counterWrites[0];
    const canonical = node.type === 'AssignmentExpression' && node.operator === '+=' && node.left.type === 'Identifier' && node.left.name === 'passed' && node.right.type === 'Literal' && node.right.value === 1;
    if (!canonical) note(node.loc.start.line, 'passed 的写入形态必须是 `passed += 1`（passed++ / passed = passed + 1 / += 别的数 / 解构赋值都不认）');
    let host = null;
    for (let i = stack.length - 1; i >= 0; i -= 1) { if (isFn(stack[i])) break; if (stack[i].type === 'IfStatement') { host = stack[i]; break; } }
    if (!host || !(node.start >= host.consequent.start && node.end <= host.consequent.end)) note(node.loc.start.line, 'passed += 1 必须位于某个 if 语句的 consequent 里（同一函数内最近的 if），不许裸写在别处或写在 alternate / 条件里');
    else if (s14TokKey(src.slice(host.test.start, host.test.end)) !== reg.condKey) note(host.loc.start.line, `passed += 1 所在 if 的条件必须与登记原文全等（token 序列）：${reg.condText}`);
  }
  // ⑧（FB-2z-br3，MED-2 a）bodyFailed：本体 / 收尾抛出的异常（含收尾超时那条 throw）不在证据清单里，只经 bodyFailed 判红，所以 bodyFailed 的声明与写入也要钉住
  {
    const bd = decls.get('bodyFailed') || [];
    if (bd.length !== 1 || bd[0].kind !== 'let' || !bd[0].node.init || bd[0].node.init.type !== 'Literal' || bd[0].node.init.value !== false) note(bd[0] ? bd[0].node.loc.start.line : 1, `bodyFailed 必须全文件恰好声明一次、let、初值 false（本体与收尾抛出的异常只经它判红），实际声明 ${bd.length} 次`);
    if (taskAwaits.length !== 1) note(taskAwaits[0] ? taskAwaits[0].node.loc.start.line : 1, `\`await task(page)\` 必须全文件恰好 1 处（用例本体的唯一入口，bodyFailed 的写入锚在它所在 try 的 catch 上），实际 ${taskAwaits.length} 处`);
    if (bodyWrites.length !== 1) note(bodyWrites[0] ? bodyWrites[0].node.loc.start.line : 1, `bodyFailed 的写入必须全文件恰好 1 处（不许判定前清零、不许多处写入、不许删掉），实际 ${bodyWrites.length} 处`);
    else {
      const { node, stack } = bodyWrites[0];
      const n = stack.length;
      const st = stack[n - 1]; const blk = stack[n - 2]; const cc = stack[n - 3]; const ts = stack[n - 4];
      const canonical = node.type === 'AssignmentExpression' && node.operator === '=' && node.left.type === 'Identifier' && node.left.name === 'bodyFailed' && node.right.type === 'Literal' && node.right.value === true;
      if (!canonical) note(node.loc.start.line, 'bodyFailed 的写入形态必须是 `bodyFailed = true`（false / 条件值 / 自增 / 解构都不认）');
      const first = st && st.type === 'ExpressionStatement' && st.expression === node && blk && blk.type === 'BlockStatement' && blk.body[0] === st && cc && cc.type === 'CatchClause' && cc.body === blk && ts && ts.type === 'TryStatement' && ts.handler === cc;
      if (!first) note(node.loc.start.line, 'bodyFailed = true 必须是某个 try 的 catch 子句的第一条语句（不许条件写入、不许写在别处）');
      else if (taskAwaits.length === 1) {
        const tk = taskAwaits[0];
        let host = null;
        for (let i = tk.stack.length - 1; i >= 0; i -= 1) { const a = tk.stack[i]; if (isFn(a)) break; if (a.type === 'TryStatement' && tk.node.start >= a.block.start && tk.node.end <= a.block.end) { host = a; break; } }
        if (host !== ts) note(node.loc.start.line, 'bodyFailed = true 所在的 catch 必须属于 `await task(page)` 所在的 try（本体抛错才置位）');
      }
    }
  }
  // ④ pageFor / buildPage 里的 push
  for (const fn of reg.pushFns) if (fnDecls.get(fn) !== 1) note(1, `${fn} 必须恰好是一个 FunctionDeclaration（扫描锚点），实际 ${fnDecls.get(fn) || 0} 个`);
  for (const p of pushCalls) {
    if (!p.enclosing.some((n) => reg.pushFns.includes(n))) continue;
    if (!reg.pushReceivers.includes(p.receiver)) note(p.call.loc.start.line, `${reg.pushFns.join(' / ')} 里往未登记的数组 ${p.receiver} 追加（push / unshift）：证据载体只能是登记的 ${reg.pushReceivers.join(' / ')}；新增载体要同时在清单里加来源、在本守卫登记`);
  }
  return findings;
}

function report(root) {
  const { findings, rels } = scan(root);
  const front = frontendStatic.scan(path.join(__dirname, '..', 'public'));
  findings.push(...front.findings);
  findings.push(...frontendStatic.scanNav(path.join(__dirname, '..', 'public')));
  try { findings.push(...scanBrowserSuite(fs.readFileSync(BROWSER_SUITE_FILE, 'utf8'), 'lib/sysbuild-browser-suite.js', { expectCombined: true })); }
  catch (e) { findings.push({ rule: 'S14', file: 'lib/sysbuild-browser-suite.js', line: 0, msg: `读不到浏览器套件，S14 扫描做不了：${e.message}` }); }
  try { findings.push(...scanEvidenceGate(fs.readFileSync(BROWSER_SUITE_FILE, 'utf8'), 'lib/sysbuild-browser-suite.js', S15_REG)); }
  catch (e) { findings.push({ rule: 'S15', file: 'lib/sysbuild-browser-suite.js', line: 0, msg: `读不到浏览器套件，S15 扫描做不了：${e.message}` }); }
  const retiredFiles = collectRetiredFiles(root, path.join(__dirname, '..', 'public'));
  if (RETIRED_IDENTIFIERS.length > 0) findings.push(...scanRetired(RETIRED_IDENTIFIERS, retiredFiles, RETIRED_SCHEMA_EXEMPT));
  console.log(`扫描 ${root}（${rels.length} 个文件: ${rels.join(', ')}）`);
  let passed = 0;
  for (const [id, title] of RULES) {
    const mine = findings.filter((f) => f.rule === id);
    if (mine.length === 0) { passed += 1; console.log(`  PASS [${id}] ${title}`); continue; }
    for (const f of mine) console.log(`  FAIL [${id}] ${f.file}:${f.line} ${f.msg}`);
  }
  console.log(`  前端：Sys_Build.html 与 ${front.files.length} 个本模块脚本（共享脚本不在 S10 扫描范围）`);
  console.log(`  S13：核对 ${RETIRED_IDENTIFIERS.length} 个停用标识；库结构${RETIRED_SCHEMA_EXEMPT ? '豁免' : '纳入'}扫描`);
  console.log(`\n${passed}/${RULES.length} 通过`);
  return passed === RULES.length ? 0 : 1;
}

// ── 自检 ───────────────────────────────────────────────────────────────────────────────
const BT = '`';
const HEAD = "'use strict';\n";

// 注入文件 / 锚点替换。create：在副本里新建文件；from/to：对已有文件做唯一锚点替换。
const MUTATIONS = [
  { id: '#212 B2.3 成员加入时间可被更新', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_members SET joined_at = ? WHERE id = ?', [1, 2]);\n` }] },
  { id: '#212 B2.3 任职生效时间可被更新', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_appointments SET effective_at = ? WHERE id = ? AND status = 'active'", [1, 2]);\n` }] },
  { id: '#212 B2.3 授权生效时间可被更新', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_delegations SET effective_at = ? WHERE id = ? AND status = 'active'", [1, 2]);\n` }] },
  { id: '#212 B2.3 结束任职不检查原状态', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_appointments SET status = 'ended' WHERE id = ?", [1]);\n` }] },
  { id: '#212 B2.3 撤销授权不检查原状态', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_delegations SET status = 'revoked' WHERE id = ?", [1]);\n` }] },
  { id: '#212 B2.3 移出原因不检查原状态', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_members SET removed_reason = ? WHERE id = ?', [1, 2]);\n` }] },
  { id: 'L1 S12 白名单外出现表单存储列', rule: 'S12', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = (row) => row.routing_json;\n" }] },
  { id: 'S0 语法错误的文件', rule: 'S0', edits: [{ create: 'zz_bad.js', text: `${HEAD}module.exports = (;\n` }] },
  { id: 'C5 S13：停用标识名单漏表单种类', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = 'dev_assessment';\n" }] },
  { id: 'C5 S13：停用标识名单漏路由字面量', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = '/sysbuild/changes/:cid';\n" }] },
  { id: 'C6 S13：停用标识名单漏办理规则名', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = 'entry_conclude';\n" }] },
  { id: 'C6 S13：停用标识名单漏异议路由字面量', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = '/sysbuild/notices/:nid/object';\n" }] },
  { id: 'C6 S13：停用标识名单漏事件类型字面量', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = 'routing_decided';\n" }] },
  { id: 'C7 S13：停用标识名单漏表名', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = 'sysbuild_items';\n" }] },
  { id: 'C7 S13：停用标识名单漏动作键', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = 'item_create';\n" }] },
  { id: 'C7 S13：停用标识名单漏内部符号', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = { recheckOverallSet };\n" }] },
  { id: 'C7 S13：停用标识名单漏事件类型', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = 'item_created';\n" }] },
  { id: 'C7 S13：停用标识名单漏路径字面量', rule: 'S13', edits: [{ create: 'zz_mut.js', text: "'use strict';\nmodule.exports = '/sysbuild/items/:iid';\n" }] },
  { id: 'S1 UPDATE 未登记列', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_projects SET created_by = ? WHERE id = ?", [1, 2]);\n` }] },
  { id: 'S1 UPDATE 未登记表', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_events SET payload_json = ? WHERE id = ?", [1, 2]);\n` }] },
  { id: 'S1 多列 SET 中第二列未登记（第一列含带逗号的函数）', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_projects SET status = datetime('now','localtime'), created_by = ? WHERE id = ?", [1, 2]);\n` }] },
  { id: 'S1 模板字符串里的动态表名', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, t) => q.run(${BT}UPDATE \${t} SET name = ? WHERE id = ?${BT}, [1, 2]);\n` }] },
  { id: 'S1 小写 update 语句', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('update sysbuild_projects set created_by = ? where id = ?', [1, 2]);\n` }] },
  { id: 'S1 拼接字符串里的 UPDATE 未登记列', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_projects ' + 'SET created_by = ? WHERE id = ?', [1, 2]);\n` }] },
  { id: 'S2 snapshot_json 缺 status = draft', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET snapshot_json = ?, updated_at = datetime('now','localtime') WHERE id = ?", [1, 2]);\n` }] },
  { id: 'S2 条件片段在 OR 分支里', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id = ? OR status = 'draft'", [1, 2]);\n` }] },
  { id: 'S2 条件片段在括号内的 OR 里', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id = ? AND (status = 'draft' OR 1 = 1)", [1, 2]);\n` }] },
  { id: 'S2 joined_at 缺 joined_at IS NULL', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_members SET removed_at = datetime('now','localtime') WHERE id = ?", [1]);\n` }] },
  { id: 'S2 完全没有 WHERE', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_members SET removed_at = datetime('now','localtime')");\n` }] },
  // C4a：新登记的条件更新（任务修订的终态只从待确认转入；提出人状态只在待确认时改写）
  { id: 'C4a S2 任务修订 status 缺 status = pending', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_confirm_task_revisions SET status = ?, updated_at = datetime('now','localtime') WHERE id = ?", [1, 2]);\n` }] },
  { id: 'C4a S2 任务修订 status_reason 缺 status = pending', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_confirm_task_revisions SET status_reason = ? WHERE id = ? AND rev_no = 1", [1, 2]);\n` }] },
  { id: 'C4a P32 S2 提交回写 form / parent 缺 status = draft', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET form = ?, parent_overall_version_id = ?, updated_at = datetime('now','localtime') WHERE id = ?", [1, 2, 3]);\n` }] },
  { id: 'C4a P32 S2 只改 parent 缺 status = draft', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET parent_overall_version_id = ? WHERE id = ? AND status <> 'effective'", [1, 2]);\n` }] },
  { id: 'C4a 修订批三 M-1 S2 批次 status 缺 status = planning', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_batches SET status = 'active' WHERE id = ?", [1]);\n` }] },
  { id: 'C4a 修订批三 M-1 S2 批次 status 条件在 OR 分支里', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_batches SET status = 'active' WHERE id = ? OR status = 'planning'", [1]);\n` }] },
  { id: 'C6a S2 批次 status 登记片段是 status = ?（旧状态写成字面量不算）', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_batches SET status = 'live' WHERE id = ? AND status = 'active'", [1]);\n` }] },
  { id: 'C6a S2 批次 status 上线 / 撤销的旧状态条件在 OR 分支里', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_batches SET status = ? WHERE id = ? OR status = ?", ['live', 1, 'active']);\n` }] },
  { id: 'C4a S1 确认记录无可更新列', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_confirmations SET decision = ? WHERE id = ?", [1, 2]);\n` }] },
  { id: 'C4a S3 删除确认记录', rule: 'S3', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("DELETE FROM sysbuild_confirmations WHERE id = ?", [1]);\n` }] },
  { id: 'S3 新增 DELETE FROM sysbuild_x', rule: 'S3', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('DELETE FROM sysbuild_items WHERE id = ?', [1]);\n` }] },
  { id: 'S3 白名单那条 DELETE 改文本', rule: 'S3', edits: [{ file: 'db.js', from: `${BT}DELETE FROM \${TXN_MARK_TABLE} WHERE seq = ?${BT}`, to: `${BT}DELETE FROM \${TXN_MARK_TABLE} WHERE 1 = 1${BT}` }] },
  { id: 'S3 白名单例外多出一条（db.js 内重复）', rule: 'S3', edits: [{ file: 'db.js', from: 'module.exports = {\n  createSysbuildDb,', to: `const dupDelete = ${BT}DELETE FROM \${TXN_MARK_TABLE} WHERE seq = ?${BT};\nmodule.exports = {\n  createSysbuildDb,` }] },
  { id: 'S3 白名单例外消失', rule: 'S3', edits: [{ file: 'db.js', from: `await runOn(conn, ${BT}DELETE FROM \${TXN_MARK_TABLE} WHERE seq = ?${BT}, [markSeq]);`, to: "await runOn(conn, 'SELECT 1', [markSeq]);" }] },
  { id: 'S3 白名单文本出现在非 db.js 文件', rule: 'S3', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, TXN_MARK_TABLE) => q.run(${BT}DELETE FROM \${TXN_MARK_TABLE} WHERE seq = ?${BT}, [1]);\n` }] },
  { id: 'S3 TXN_MARK_TABLE 改指业务表', rule: 'S3', edits: [{ file: 'db.js', from: "const TXN_MARK_TABLE = 'temp.sysbuild_txn_mark';", to: "const TXN_MARK_TABLE = 'sysbuild_events';" }] },
  { id: 'S4 dbRunAsync(', rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (dbRunAsync) => dbRunAsync('SELECT 1');\n` }] },
  { id: 'S4 deps.dbAllAsync 属性', rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (deps) => deps.dbAllAsync;\n` }] },
  { id: 'S4 非 db.js require sqlite3', rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}const sqlite3 = require('sqlite3');\nmodule.exports = sqlite3;\n` }] },
  { id: 'S5 conn.run(', rule: 'S5', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (conn) => conn.run('SELECT 1');\n` }] },
  { id: 'S5 db.get(', rule: 'S5', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (db) => db.get('SELECT 1');\n` }] },
  { id: 'S5 this.db.all( 复合接收者', rule: 'S5', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = { f() { return this.db.all('SELECT 1'); } };\n` }] },
  { id: 'S5 x.prepare(', rule: 'S5', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (stmtSource) => stmtSource.prepare('SELECT 1');\n` }] },
  { id: 'S5 router.get 首参不是路径', rule: 'S5', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (router, sqlText) => router.get(sqlText);\n` }] },
  { id: 'S5 q 之外的 exec', rule: 'S5', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (database) => database.exec('PRAGMA user_version');\n` }] },
  { id: 'S6 非 db.js 文件里 .close(', rule: 'S6', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (c) => c.close(() => {});\n` }] },
  { id: 'S6 db.js 其他函数里 .close(', rule: 'S6', edits: [{ file: 'db.js', from: 'function markFault(reason) {', to: 'function markFault(reason) {\n    if (sbDb) sbDb.close(() => {});' }] },
  { id: 'S6 非 db.js 文件里 processExit(1)', rule: 'S6', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (processExit) => processExit(1);\n` }] },
  { id: 'S6 db.js 其他函数里 processExit(1)', rule: 'S6', edits: [{ file: 'db.js', from: 'function markFault(reason) {', to: 'function markFault(reason) {\n    processExit(1);' }] },
  { id: 'S6 process.exit( 在别处', rule: 'S6', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = () => process.exit(1);\n` }] },
  { id: 'S6 closeUnpublished 被改名（函数缺失）', rule: 'S6', edits: [{ file: 'db.js', from: 'function closeUnpublished(conn, reason) {', to: 'function closeUnpublishedRenamed(conn, reason) {' }] },
  { id: "S7 'COMMIT' 字面量", rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('COMMIT');\n` }] },
  { id: 'S7 前导分号 + 注释 + 小写 begin', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run(' ; /* x */ begin immediate');\n` }] },
  { id: 'S7 模板字符串 SAVEPOINT', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, n) => q.run(${BT}SAVEPOINT sp_\${n}${BT});\n` }] },
  { id: 'S7 拼接字符串 ; ROLLBACK', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('; ROLL' + 'BACK');\n` }] },
  // ── 预筛修订（第二批）新增 ──
  // M1：整行替换 / upsert / 不分大小写兜底
  { id: 'M1 S3 INSERT OR REPLACE INTO', rule: 'S3', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('INSERT OR REPLACE INTO sysbuild_projects (id, system_name) VALUES (?, ?)', [1, 'x']);\n` }] },
  { id: 'M1 S3 REPLACE INTO（小写）', rule: 'S3', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('replace into sysbuild_projects (id, system_name) values (?, ?)', [1, 'x']);\n` }] },
  { id: 'M1 S3 小写 insert … on conflict(id) do update set …', rule: 'S3', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('insert into sysbuild_projects (id, system_name) values (?, ?) on conflict(id) do update set created_by = excluded.created_by', [1, 'x']);\n` }] },
  { id: 'M1 S1 小写 update … set(col) = (?) 行值写法', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('update sysbuild_projects set(created_by) = (?) where id = ?', [1, 2]);\n` }] },
  // M2：END + 关键字集合与 db.js 全等
  { id: 'M2 S7 大写 END', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('END');\n` }] },
  { id: 'M2 S7 end transaction（小写）', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('end  transaction');\n` }] },
  { id: 'M2 S7 END TRANSACTION', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('END TRANSACTION');\n` }] },
  { id: 'M2 S7 db.js 的 TXN_CONTROL_KEYWORDS 删一项（全等硬门）', rule: 'S7', edits: [{ file: 'db.js', from: "new Set(['begin', 'commit', 'end', 'rollback', 'savepoint', 'release'])", to: "new Set(['begin', 'commit', 'rollback', 'savepoint', 'release'])" }] },
  { id: 'M2 S7 db.js 的 TXN_CONTROL_KEYWORDS 增一项（全等硬门）', rule: 'S7', edits: [{ file: 'db.js', from: "new Set(['begin', 'commit', 'end', 'rollback', 'savepoint', 'release'])", to: "new Set(['begin', 'commit', 'end', 'rollback', 'savepoint', 'release', 'vacuum'])" }] },
  { id: 'M2 S7 db.js 的 TXN_CONTROL_KEYWORDS 不再是字面量数组（取不到）', rule: 'S7', edits: [{ file: 'db.js', from: "new Set(['begin', 'commit', 'end', 'rollback', 'savepoint', 'release'])", to: 'new Set(Object.keys({}))' }] },
  // M3：只走单个分支的变异（「删分支自检」逐个删掉对应代码，这些变异必须随之出现未判红）
  { id: 'M3-A 大写 UPDATE … SET 兜底（只被兜底分支拦）', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, c) => q.run('UPDATE sysbuild_projects SET' + c);\n` }] },
  { id: 'M3-B SET 项是模板插值（只被「SET 项无法解析」分支拦）', rule: 'S1', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, cols) => q.run(${BT}UPDATE sysbuild_projects SET \${cols} WHERE id = ?${BT}, [1]);\n` }] },
  { id: "M3-C 条件片段在括号内、括号内的 OR 在深度 1（12-R 起由白名单文法拦）", rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id = ? AND (0 OR 1 AND status = 'draft' AND 1)", [1, 2]);\n` }] },
  { id: 'U1 S2 事项只改标题仍须推进版本', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_tasks SET title = ? WHERE id = ? AND rev = ?", ['改名', 1, 1]);\n` }] },
  { id: 'U1 S2 更正确认轮次原因也须限定轮次状态', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_task_confirm_rounds SET close_reason = ? WHERE id = ?", ['更正', 1]);\n` }] },
  { id: 'U1 S2 更正部门表态说明也须限定原状态', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_task_confirm_votes SET decision_text = ? WHERE id = ?", ['更正', 1]);\n` }] },
  { id: "M3-D deps['dbRunAsync'] 字符串键（只被 S4 字符串分支拦）", rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (deps) => deps['dbRunAsync']('SELECT 1');\n` }] },
  { id: 'M3-E1a schema.js 副本缺 UPDATABLE_COLUMNS 导出', rule: 'S0', edits: [{ file: 'schema.js', from: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, CONDITIONAL_UPDATES, dateCheck };', to: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, CONDITIONAL_UPDATES, dateCheck };' }] },
  { id: 'M3-E1b schema.js 副本缺 CONDITIONAL_UPDATES 导出', rule: 'S0', edits: [{ file: 'schema.js', from: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, CONDITIONAL_UPDATES, dateCheck };', to: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, dateCheck };' }] },
  { id: 'M3-E2 副本缺 db.js', rule: 'S0', edits: [{ remove: 'db.js' }] },
  { id: 'M3-F1 closeUnpublished 只改名且其 .close( 一并去掉（只剩「缺函数」一条因果）', rule: 'S6', edits: [
    { file: 'db.js', from: 'function closeUnpublished(conn, reason) {', to: 'function closeUnpublishedRenamed(conn, reason) {' },
    { file: 'db.js', from: '      conn.close((err) => {\n        if (settled) return;\n        settled = true;\n        clearTimeout(timer);\n        if (err) logger.error(', to: '      conn.closeQuietly((err) => {\n        if (settled) return;\n        settled = true;\n        clearTimeout(timer);\n        if (err) logger.error(' },
  ] },
  { id: 'M3-F2 closeFaultedConnOnce 只改名且其 .close( / processExit( 一并去掉（只剩「缺函数」一条因果）', rule: 'S6', edits: [
    { file: 'db.js', from: 'function closeFaultedConnOnce(conn) {', to: 'function closeFaultedConnOnceRenamed(conn) {' },
    { file: 'db.js', from: '      conn.close((err) => {\n        if (settled) return;\n        settled = true;\n        clearTimeout(timer);\n        resolve(err ?', to: '      conn.closeQuietly((err) => {\n        if (settled) return;\n        settled = true;\n        clearTimeout(timer);\n        resolve(err ?' },
    { file: 'db.js', from: '        processExit(1);', to: '        exitHook(1);' },
  ] },
  // L1 / L3 / L4
  { id: 'L1 S2 WHERE 顶层插值 AND ${extra}', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, extra) => q.run(${BT}UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE status = 'draft' AND \${extra}${BT}, [1]);\n` }] },
  { id: "L3 S4 require('better-sqlite3')", rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = require('better-sqlite3');\n` }] },
  { id: "L3 S4 require('node:sqlite')", rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = require('node:sqlite');\n` }] },
  { id: "L3 S4 module.require('sqlite3')", rule: 'S4', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = module.require('sqlite3');\n` }] },
  { id: 'L4 S8 schema.js 里有 x.run(…) 调用', rule: 'S8', edits: [{ file: 'schema.js', from: 'const TABLE_NAMES = Object.freeze(TABLES.map(([name]) => name));', to: "const TABLE_NAMES = Object.freeze(TABLES.map(([name]) => name));\nconst x8 = { run() {} };\nx8.run('UPDATE sysbuild_projects SET created_by = 1');" }] },
  // ── 12 号审修订（第三批）：H1 / H2 / M1 / M2 ──
  { id: 'H1a S9 DELETE /*说明*/ FROM（夹注释）', rule: 'S9', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('DELETE /*说明*/ FROM sysbuild_events WHERE id = ?', [1]);\n` }] },
  { id: 'H1b S9 SET 里夹含 WHERE 的注释', rule: 'S9', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_projects SET status = ? /* WHERE 条件 */, created_by = ? WHERE id = ?', [1, 2, 3]);\n` }] },
  { id: 'H1c S9 行注释 --', rule: 'S9', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('SELECT 1 -- 说明');\n` }] },
  { id: 'H1d S9 非 db.js 的普通提示串含 --（接受误伤）', rule: 'S9', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = () => '-- x';\n` }] },
  { id: 'H1e S9 db.js 白名单字面量多一处', rule: 'S9', edits: [{ file: 'db.js', from: 'module.exports = {\n  createSysbuildDb,', to: "const dupDash = '--';\nmodule.exports = {\n  createSysbuildDb," }] },
  { id: 'H1f S9 db.js 白名单字面量消失', rule: 'S9', edits: [{ file: 'db.js', from: "t.startsWith('--')", to: "t.startsWith('-')" }] },
  { id: 'H2 S3+S5 折叠串里的模板插值调用', rule: 'S3', also: ['S5'], edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (conn) => '结果：' + ${BT}\${conn.run('DELETE FROM sysbuild_events')}${BT};\n` }] },
  { id: 'H2b S3+S5 多层拼接里嵌套的模板插值调用', rule: 'S3', also: ['S5'], edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (conn) => 'a' + ('b' + ${BT}x\${conn.run('DELETE FROM sysbuild_events')}${BT}) + 'c';\n` }] },
  // ── 12-R M1：白名单文法硬门（以下三条只靠白名单检查拦；删掉白名单检查后 CASE / BETWEEN 两条须出现未判红）──
  { id: '12R-M1 S2 CASE 吞 AND（sysbuild_members）', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_members SET removed_at = ? WHERE CASE WHEN 0 THEN 1 AND removed_at IS NULL AND 1 ELSE 1 END', [1]);\n` }] },
  { id: '12R-M1 S2 标识符前缀伪造（xjoined_at IS NULL 子串含片段但不是登记的那一项）', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_members SET removed_at = ? WHERE id = ? AND xremoved_at IS NULL', [1, 2]);\n` }] },
  { id: '12R-M1 S2 BETWEEN 吞 AND（sysbuild_members）', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('UPDATE sysbuild_members SET removed_at = ? WHERE id BETWEEN 0 AND removed_at IS NULL AND 1 = 1', [1]);\n` }] },
  { id: '12R-M1 S2 条件更新 WHERE 里的 IN (${…})（白名单之外，收紧后判红）', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q, ids) => q.run(${BT}UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id IN (\${ids}) AND status = 'draft'${BT}, [1]);\n` }] },
  { id: 'M1 S2 片段只出现在 SQL 字符串字面量里（sysbuild_members）', rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_members SET removed_at = ? WHERE 'AND removed_at IS NULL AND' = 'AND removed_at IS NULL AND'", [1]);\n` }] },
  { id: 'M2 S7 end;', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('end;');\n` }] },
  { id: 'M2 S7 eNd', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run('eNd');\n` }] },
  { id: 'M2 S7 前导空白 end', rule: 'S7', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run(' end');\n` }] },
  { id: 'L4 S8 schema.js 里有 INSERT 字符串', rule: 'S8', edits: [{ file: 'schema.js', from: 'const TABLE_NAMES = Object.freeze(TABLES.map(([name]) => name));', to: "const TABLE_NAMES = Object.freeze(TABLES.map(([name]) => name));\nconst sql8 = 'INSERT INTO sysbuild_events (id) VALUES (1)';" }] },
  // ── C2-0（codex 13 号 L-1 / R-2）：字面量项禁空白与 =；S0 校验登记片段形态 ──
  { id: 'C2-0 S0 登记片段字面量含 =（status = \'a=b\'）', rule: 'S0', edits: [{ file: 'schema.js', from: `snapshot_json: "status = 'draft'"`, to: `snapshot_json: "status = 'a=b'"` }] },
  { id: 'C2-0 S0 登记片段含 AND（status = \'draft\' AND id = ?）', rule: 'S0', edits: [{ file: 'schema.js', from: `snapshot_json: "status = 'draft'"`, to: `snapshot_json: "status = 'draft' AND id = ?"` }] },
  { id: 'C2-0 S0 登记片段字面量含空白（status = \'dr aft\'）', rule: 'S0', edits: [{ file: 'schema.js', from: `snapshot_json: "status = 'draft'"`, to: `snapshot_json: "status = 'dr aft'"` }] },
  { id: "C2-0 S2 条件更新 WHERE 追加非登记项 note = 'x=y'（字面量含 =）", rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_members SET removed_at = ? WHERE removed_at IS NULL AND note = 'x=y'", [1]);\n` }] },
  { id: 'C2-0 S0 整表登记值改成字符串（\'joined_at IS NULL\'）', rule: 'S0', edits: [{ file: 'schema.js', from: "sysbuild_members: Object.freeze({ removed_at: 'removed_at IS NULL', removed_reason: 'removed_at IS NULL' })", to: "sysbuild_members: 'removed_at IS NULL'" }] },
  { id: 'C2-0 S0 整表登记值改成数组', rule: 'S0', edits: [{ file: 'schema.js', from: "sysbuild_members: Object.freeze({ removed_at: 'removed_at IS NULL', removed_reason: 'removed_at IS NULL' })", to: "sysbuild_members: Object.freeze(['removed_at IS NULL'])" }] },
  { id: 'C2-0 S0 登记列名写错（joinedat 不在 UPDATABLE_COLUMNS 登记列内）', rule: 'S0', edits: [{ file: 'schema.js', from: "Object.freeze({ removed_at: 'removed_at IS NULL', removed_reason: 'removed_at IS NULL' })", to: "Object.freeze({ joinedat: 'removed_at IS NULL' })" }] },
  { id: 'C2-0 S0 登记表名写错（sysbuild_member 不在 UPDATABLE_COLUMNS）', rule: 'S0', edits: [{ file: 'schema.js', from: "sysbuild_members: Object.freeze({ removed_at: 'removed_at IS NULL', removed_reason: 'removed_at IS NULL' })", to: "sysbuild_member: Object.freeze({ removed_at: 'removed_at IS NULL', removed_reason: 'removed_at IS NULL' })" }] },
  // ── codex 14 号 M-1：schema 顶层导出形态 ──
  { id: 'C14 S0 CONDITIONAL_UPDATES 导出为空数组 []', rule: 'S0', edits: [{ file: 'schema.js', from: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, CONDITIONAL_UPDATES, dateCheck };', to: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, CONDITIONAL_UPDATES: [], dateCheck };' }] },
  { id: 'C14 S0 UPDATABLE_COLUMNS 导出为空数组 []', rule: 'S0', edits: [{ file: 'schema.js', from: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, CONDITIONAL_UPDATES, dateCheck };', to: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS: [], CONDITIONAL_UPDATES: {}, dateCheck };' }] }, // CONDITIONAL_UPDATES 同时置空：否则 S0T（登记表不在 UPDATABLE_COLUMNS）会遮蔽 E1a 分支
  { id: 'C14 S0 UPDATABLE_COLUMNS 某表值改为字符串', rule: 'S0', edits: [{ file: 'schema.js', from: 'module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS, CONDITIONAL_UPDATES, dateCheck };', to: "module.exports = { SCHEMA_OBJECTS, TABLE_NAMES, ENUMS, UPDATABLE_COLUMNS: Object.assign({}, UPDATABLE_COLUMNS, { sysbuild_projects: 'status' }), CONDITIONAL_UPDATES, dateCheck };" }] }, // 选条件登记之外的表：否则 S0T 会遮蔽 E1c 分支
  // ── codex 14 号 M-2：登记片段非字符串——必须落在「检出且命中 S0」，不能是异常（带一条真实 UPDATE 去触发 S2 路径）──
  { id: 'C14 S0 登记片段改 null（并有对应 UPDATE 走到 S2 路径）', rule: 'S0', edits: [
    { file: 'schema.js', from: `snapshot_json: "status = 'draft'"`, to: 'snapshot_json: null' },
    { create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id = ? AND status = 'draft'", [1, 2]);\n` },
  ] },
  { id: 'C14 S0 登记片段改数字 1（并有对应 UPDATE 走到 S2 路径）', rule: 'S0', edits: [
    { file: 'schema.js', from: `snapshot_json: "status = 'draft'"`, to: 'snapshot_json: 1' },
    { create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id = ? AND status = 'draft'", [1, 2]);\n` },
  ] },
  { id: 'C14 S0 登记片段删掉值（joined_at: undefined，并有对应 UPDATE 走到 S2 路径）', rule: 'S0', edits: [
    { file: 'schema.js', from: "removed_at: 'removed_at IS NULL'", to: 'removed_at: undefined' },
    { create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_members SET removed_at = ? WHERE id = ? AND removed_at IS NULL", [1, 2]);\n` },
  ] },
  { id: "C2-0 S2 条件更新 WHERE 追加非登记项 note = 'x y'（字面量含空白）", rule: 'S2', edits: [{ create: 'zz_mut.js', text: `${HEAD}module.exports = (q) => q.run("UPDATE sysbuild_members SET removed_at = ? WHERE removed_at IS NULL AND note = 'x y'", [1]);\n` }] },
];

// 正例：合规写法必须全绿（证明规则没有过严，也让变异的「判红」有对照）。
const CONTROLS = [
  {
    id: '合规写法：q 助手 / router.get 路径 / 正则 exec / 条件齐全的 UPDATE / 中间含 COMMIT 字样的提示',
    text: [
      "'use strict';",
      'const RE = /a(b)/;',
      'const RE2 = new RegExp("x");',
      'module.exports = async (q, router) => {',
      "  /c/.exec('c'); RE.exec('ab'); RE2.exec('x');",
      "  router.get('/sysbuild/ok', () => {});",
      "  await q.get('SELECT 1');",
      "  await q.all('SELECT 1');",
      '  await q.run("UPDATE sysbuild_projects SET status = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ?", [1, 2]);',
      '  await q.run("UPDATE sysbuild_package_versions SET snapshot_json = ?, updated_at = datetime(\'now\',\'localtime\') WHERE id = ? AND status = \'draft\'", [1, 2]);',
      '  await q.run("UPDATE sysbuild_members SET removed_at = datetime(\'now\',\'localtime\') WHERE removed_at IS NULL AND id = ?", [1]);',
      "  await q.run(\"UPDATE sysbuild_appointments SET status = 'ended', ended_at = datetime('now','localtime'), end_reason = ? WHERE id = ? AND status = 'active'\", ['结束', 1]);",
      "  await q.run(\"UPDATE sysbuild_delegations SET status = 'revoked', revoked_at = datetime('now','localtime'), revoke_reason = ? WHERE id = ? AND status = 'active'\", ['撤销', 1]);",
      "  await q.run('UPDATE sysbuild_members SET removed_reason = ? WHERE removed_at IS NULL AND id = ?', ['移出', 1]);",
      "  await q.run(`UPDATE sysbuild_nodes SET name = ?, status = ? WHERE id = ? AND project_id IN (${[1].map(() => '?').join(',')})`, [1]);",
      "  return '业务查询不得自行 COMMIT，please update the record';",
      '};',
      '',
    ].join('\n'),
  },
  {
    id: '合规写法（修订批）：INSERT … ON CONFLICT DO NOTHING / 条件更新 WHERE 的白名单各形态 / 英文提示 / endpoint 开头的词',
    text: [
      "'use strict';",
      'module.exports = async (q, ids) => {',
      '  await q.run("INSERT INTO sysbuild_guide_state (user_id, guide_key) VALUES (?, ?) ON CONFLICT(user_id, guide_key) DO NOTHING", [1, \'k\']);',
      "  await q.run(`UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE id = ? AND status = 'draft'`, [1]);",
      "  await q.run(\"UPDATE sysbuild_package_versions SET snapshot_json = ? WHERE status='draft' and id = 3 AND deleted IS NOT NULL and kind = 'x_y' AND pkg_id=?\", [1]);",
      "  await q.run('UPDATE sysbuild_members SET removed_at = datetime(\\'now\\',\\'localtime\\') WHERE\\n    id = ?\\n    AND removed_at IS NULL', [1]);",
      "  await q.run('UPDATE sysbuild_projects SET status = ? WHERE id = ?', [1, 2]);",
      "  const stream = { on() {} }; stream.on('end', () => {});",
      "  return ['endpoint ok', 'Please update the record'];",
      '};',
      '',
    ].join('\n'),
  },
];

function copyTree(src, dst) {
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name);
    const d = path.join(dst, ent.name);
    if (ent.isDirectory()) { fs.mkdirSync(d); copyTree(s, d); } else if (ent.isFile()) fs.copyFileSync(s, d);
  }
}
function removeTree(dir) {
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, ent.name);
    if (ent.isDirectory()) removeTree(p); else fs.unlinkSync(p);
  }
  fs.rmdirSync(dir);
}

// 子进程结果分三类：red（退出码 1 且汇总 passed<total）/ green / abnormal（没有汇总行、被信号终止等）。
function runGuard(scriptPath, args) {
  // 守卫副本（分类器自检 / 删分支自检）不在 scripts/ 下，acorn 靠 NODE_PATH 找；保留调用方已有的 NODE_PATH。
  const env = Object.assign({}, process.env, { NODE_PATH: [path.join(__dirname, '..', 'node_modules'), process.env.NODE_PATH].filter(Boolean).join(path.delimiter) });
  const r = spawnSync(process.execPath, [scriptPath, ...args], { encoding: 'utf8', timeout: 120000, env });
  const out = r.stdout || '';
  const m = /^(\d+)\/(\d+) 通过\s*$/m.exec(out);
  const fails = out.split('\n').filter((l) => /^\s*FAIL \[S\d+\]/.test(l));
  if (r.error || r.signal || m === null) {
    return { kind: 'abnormal', fails, detail: (r.error && r.error.message) || r.signal || ((r.stderr || '').split('\n').filter(Boolean).slice(0, 2).join(' | ') || '无汇总行') };
  }
  const p = Number(m[1]);
  const t = Number(m[2]);
  if (r.status === 1 && p < t) return { kind: 'red', fails, detail: `${p}/${t}` };
  if (r.status === 0 && p === t) return { kind: 'green', fails, detail: `${p}/${t}` };
  return { kind: 'abnormal', fails, detail: `退出码 ${r.status} 与汇总 ${p}/${t} 不一致` };
}

function selfTest() {
  const mutRec = require('./lib/sysbuild-mut-record'); // C1c：机器基线输出（只在 SYSBUILD_MUT_RECORD=1 时多打 @@MUT 行）；放在函数内，守卫副本（不进自检）不依赖它
  let total = 0;
  let ok = 0;
  const check = (pass, label) => { total += 1; if (pass) ok += 1; console.log(`  ${pass ? '✓' : '✗'} ${label}`); return pass; };
  {
    const source = fs.readFileSync(path.join(DEFAULT_ROOT,'manual-notify.js'),'utf8');
    const inspect = (copy, rel) => inspectManualSends(acorn.parse(copy,{ecmaVersion:'latest',locations:true}),rel);
    check(inspect(source,'manual-notify.js').length === 0, 'S16 手动入口原文件允许显式 manual:true');
    const appended = source + '\nfunction submitBusiness(q) { return core.enqueueSendIntent(q,{manual:true}); }';
    check(inspect(appended,'manual-notify.js').some(r=>r.msg.includes('白名单之外')), 'S16 向业务函数副本追加带 manual:true 的属性调用仍判红');
    const flag = source.replace(/manual\s*:\s*true/, 'manual:false');
    check(flag !== source && inspect(flag,'manual-notify.js').some(r=>r.msg.includes('对象实参')), 'S16 合法手动入口去掉真值判红');
    const direct = 'function business(q) { enqueueSendIntent(q,{manual:true}); }';
    check(inspect(direct,'work.js').some(r=>r.msg.includes('白名单之外')), 'S16 白名单外直接调用判红');
    const indirect = "const sender = core['enqueueSendIntent'];";
    check(inspect(indirect,'work.js').some(r=>r.msg.includes('别名')), 'S16 另取发送函数引用判红');
  }

  const base = runGuard(__filename, ['--root', DEFAULT_ROOT]);
  const baseOk = check(base.kind === 'green', `未变异基线（真实 routes/sysbuild/）${base.kind === 'green' ? `${base.detail} 全绿` : `不是全绿（${base.kind}: ${base.detail}${base.fails.length ? ` | ${base.fails.join(' | ')}` : ''}），变异结果不可信，终止`}`);
  if (!baseOk) { console.log(`\n${ok}/${total} 通过`); return 1; }

  // 函数级断言（C2-0，codex 13 号 L-1）：直接调用 whereHasConjunct，不经文件扫描；期望值手写，不从被测函数取。
  check(whereHasConjunct("kind = 'a = b'", "kind = 'a=b'") !== 'ok', "函数级：引号内 = 不被归一化抹平（WHERE kind = 'a = b' vs 登记 kind = 'a=b' 不得为 ok）");
  check(whereHasConjunct("kind = 'a  b'", "kind = 'a b'") !== 'ok', "函数级：引号内空白不被折叠抹平（WHERE kind = 'a  b' vs 登记 kind = 'a b' 不得为 ok）");
  check(whereHasConjunct("status = 'draft'", "status = 'draft'") === 'ok', "函数级：正例 status = 'draft' 仍为 ok");
  check(whereHasConjunct('id = ? AND removed_at IS NULL', 'removed_at IS NULL') === 'ok', '函数级：正例 id = ? AND removed_at IS NULL 仍为 ok');
  // codex 14 号 M-2 纵深防御：非字符串片段不抛异常，且不为 ok（期望手写：只要求「不抛、不是 ok」）。
  for (const [label, bad] of [['null', null], ['数字 1', 1], ['undefined', undefined]]) {
    let threw = false;
    let got = null;
    try { got = whereHasConjunct('id = ? AND removed_at IS NULL', bad); } catch (e) { threw = true; }
    check(!threw && got !== 'ok', `函数级：片段为 ${label} 时 whereHasConjunct 不抛异常且不为 ok（${threw ? '抛了异常' : `返回 ${got}`}）`);
  }

  // 函数级断言（#212 C1b，S13 停用标识骨架）：直接调用 scanRetired，不走子进程变异；名单与文件内容都是合成的，期望值手写。
  const RT = [{ token: 'sysbuild_zz_retired', kind: 'table', from: 'C2' }];
  const rJs = (text, rel) => ({ rel: rel || 'zz_r.js', kind: 'js', text });
  const retiredFixture = [{ token: '/sysbuild/projects/:id/items', kind: 'path', from: 'C7' }];
  const scanFront = (source) => scanRetired(retiredFixture, [rJs(source, 'assets/js/sysbuild-probe.js')], false);
  check(scanFront('A.request("/projects/" + pid + "/items");').length === 1, 'S13：前端拼接的停用路由判红');
  check(scanFront('A.request(`/projects/${pid}/items`);').length === 1, 'S13：前端模板的停用路由判红');
  check(scanFront('A.request("/projects/" + pid + "/materials");').length === 0, 'S13：保留材料路由仍通过');
  const rHtml = (text) => ({ rel: 'Sys_Build.html', kind: 'html', text });
  check(scanFront('A.request(API + "/projects/" + pid + "/items");').length === 1, 'S13：变量前缀与静态停用路径拼接判红');
  check(scanFront('A.request(`${API}/api/sysbuild/projects/${pid}/items`);').length === 1, 'S13：变量前缀的停用路径模板判红');
  check(scanFront('A.request(API + "/projects/" + pid + "/materials");').length === 0, 'S13：变量前缀的保留路径不受影响');
  check(scanRetired(retiredFixture, [rHtml('<script>A.request(API + "/projects/" + pid + "/items");</script>')], false).length === 1,
    'S13：HTML 内联脚本内的停用路由判红');
  const c8Actions = RETIRED_IDENTIFIERS.filter((it) => it.from === 'C8' && it.kind === 'action');
  const oldC8Values = ['proposer_confirm', 'handover_accept', 'accept_invitation', 'delegation_grant', 'batch_req', 'handover_snapshot_json', 'HANDOVER_SNAPSHOT_PLACEHOLDER'];
  for (const value of oldC8Values) {
    check(scanRetired(c8Actions, [rJs('const value = ' + JSON.stringify(value) + ';')], false).length === 1, 'S13：C8 退役值 ' + value + ' 判红');
  }
  check(scanRetired(c8Actions, [rJs("const kept = ['overall_batch_req', 'delegation_accept'];")], false).length === 0,
    'S13：保留的合并形态及授权接受均通过');
  const rRun = (files, list, exempt) => scanRetired(list || RT, files, exempt === undefined ? true : exempt);
  // C5（生效清单第六节）：名单里每个 C5 标识放回扫描面都必须判红（路径 / 文件类按字符串字面量，其余按字符串词边界；名单只增不改，这里逐个对照）
  {
    const c5List = RETIRED_IDENTIFIERS.filter((it) => it.from === 'C5');
    const missed = c5List.filter((it) => scanRetired([it], [rJs(`module.exports = ${JSON.stringify(it.kind === 'file' ? `assets/js/${it.token}` : it.token)};\n`)], true).length !== 1).map((it) => it.token);
    check(c5List.length === 36 && missed.length === 0, `S13 C5 名单：36 个标识（路由 4、文件 2、表单种类 2、事件 5（含同名动作规则键 change_new_version）、动作规则键与办理动作 3、待办类别 1、导出名 19）逐个放回扫描面都判红（名单 ${c5List.length} 个；漏判：${missed.join('、') || '无'}）`);
    // 151-M1：独立的预期名单——手写自清单第六节（标识 + 类别，路由 / 文件 / 表单种类 / 事件类型 / 动作规则键与办理动作 / 待办类别 / 导出名），不从被测的 RETIRED_IDENTIFIERS 生成；
    //   上面的逐个判红只证明「名单里的每一项都能判红」，证明不了名单就是清单第六节：把 loadChangeCtx 误换成已登记的 changeView，总数仍是 36、每项各自仍命中一次，只有与独立名单比对才报缺项 / 多项 / 重复。
    const EXPECT_C5 = Object.freeze([
      ['path', '/sysbuild/projects/:id/changes'], ['path', '/sysbuild/changes/:cid'], ['path', '/sysbuild/changes/:cid/new-version'], ['path', '/sysbuild/changes/:cid/submit'],
      ['file', 'changes.js'], ['file', 'assessment-view.js'],
      ['action', 'change_request'], ['action', 'dev_assessment'],
      ['event', 'change_created'], ['event', 'change_submitted'], ['event', 'change_withdrawn'], ['event', 'change_new_version'], ['event', 'change_effective'],
      ['action', 'change_create'], ['action', 'entry_link_change'], ['action', 'link_change'],
      ['action', 'change_assess'],
      ['action', 'createChangeRoutes'], ['action', 'createChangeDraft'], ['action', 'applyChangeEffect'], ['action', 'submittedAssessmentView'], ['action', 'devAssessmentOf'],
      ['action', 'CHANGE_DRAFT_ABANDONED_REASON'], ['action', 'CHANGE_FACT_UNKNOWN_MESSAGE'], ['action', 'renderChangeRows'], ['action', 'renderAssessmentRows'], ['action', 'renderChangeImpact'],
      ['action', 'assessmentView'], ['action', 'changeForm'], ['action', 'numberField'], ['action', 'CHANGE_LABELS'], ['action', 'FEASIBLE_LABELS'], ['action', 'checkJsonValue'],
      ['action', 'newVersionFacts'], ['action', 'changeView'], ['action', 'loadChangeCtx'],
    ]);
    const nameKey = (kind, token) => `${kind} ${token}`;
    const expectKeys = EXPECT_C5.map(([kind, token]) => nameKey(kind, token));
    const diffNames = (list) => {
      const seen = new Map();
      for (const it of list) seen.set(nameKey(it.kind, it.token), (seen.get(nameKey(it.kind, it.token)) || 0) + 1);
      return {
        missing: expectKeys.filter((k) => !seen.has(k)),
        extra: Array.from(seen.keys()).filter((k) => !expectKeys.includes(k)),
        duplicated: Array.from(seen.entries()).filter(([, n]) => n > 1).map(([k]) => k),
      };
    };
    const dReal = diffNames(c5List);
    check(EXPECT_C5.length === 36 && new Set(expectKeys).size === 36 && dReal.missing.length === 0 && dReal.extra.length === 0 && dReal.duplicated.length === 0,
      `S13 C5 名单与独立预期名单（清单第六节手写 ${EXPECT_C5.length} 项，标识 + 类别）全等（缺项：${dReal.missing.join('、') || '无'}；多项：${dReal.extra.join('、') || '无'}；重复：${dReal.duplicated.join('、') || '无'}）`);
    // 比对函数自身的判别力：合成名单（期望值手写）——把 loadChangeCtx 换成 changeView（总数仍 36、两项各命中一次）、少一项、多一项、类别写错，各自必须被报出
    const swapped = c5List.map((it) => (it.token === 'loadChangeCtx' ? { ...it, token: 'changeView' } : it));
    const dSwap = diffNames(swapped);
    check(swapped.length === 36 && dSwap.missing.join('|') === 'action loadChangeCtx' && dSwap.duplicated.join('|') === 'action changeView' && dSwap.extra.length === 0, `S13 名单比对函数级：loadChangeCtx 误换成已登记的 changeView（总数仍 36）→ 报缺项 loadChangeCtx 与重复 changeView（实际缺项 ${dSwap.missing.join('、') || '无'}；重复 ${dSwap.duplicated.join('、') || '无'}）`);
    // 152-L3：缺项样本改为按标识与类别从名单里删指定项（不再用 slice(1) 写死「第一项是项目变更路由」），每个样本分别比 missing / extra / duplicated 三个集合；类别写错样本同时核多出项与缺项
    const dropOne = diffNames(c5List.filter((it) => !(it.kind === 'path' && it.token === '/sysbuild/projects/:id/changes')));
    const addOne = diffNames(c5List.concat([{ token: 'zzExtra', kind: 'action', from: 'C5' }]));
    const wrongKind = diffNames(c5List.map((it) => (it.token === 'change_assess' ? { ...it, kind: 'event' } : it)));
    check(dropOne.missing.join('|') === 'path /sysbuild/projects/:id/changes' && dropOne.extra.length === 0 && dropOne.duplicated.length === 0
      && addOne.extra.join('|') === 'action zzExtra' && addOne.missing.length === 0 && addOne.duplicated.length === 0
      && wrongKind.extra.join('|') === 'event change_assess' && wrongKind.missing.join('|') === 'action change_assess' && wrongKind.duplicated.length === 0,
    'S13 名单比对函数级：少一项报缺项（三集合逐个核）、多一项报多项、类别写错（change_assess 写成 event）报多项与缺项');
    // 151-L1：导出名以代码标识符出现的形态（具名导出 / 解构导入）也必须判红——上面的逐个判红只放了字符串字面量，扫描器若只认 'createChangeRoutes' 这种字面量、漏掉标识符形态，那组断言仍会通过
    const identTokens = c5List.filter((it) => /^[A-Za-z_$][\w$]*$/.test(it.token));
    const missedIdent = identTokens.filter((it) => scanRetired([it], [rJs(`module.exports = { ${it.token} };\n`)], true).length !== 1 || scanRetired([it], [rJs(`const { ${it.token} } = require('./zz_x');\n`)], true).length !== 1).map((it) => it.token);
    check(identTokens.length === 30 && missedIdent.length === 0, `S13 C5 名单：30 个标识符形态的标识（${identTokens.length} 个，除去 4 条路由与 2 个文件名）以具名导出 \`module.exports = { x }\` 与解构导入 \`const { x } = require(…)\` 的代码标识符形态放回扫描面也都判红（漏判：${missedIdent.join('、') || '无'}）`);
  }
  // C6（生效清单 v1.3 第六节）：141 个标识逐个放回判红、与独立预期名单全等、比对函数判别力、标识符形态、对照组（保留标识放进扫描面不报）
  {
    const c6List = RETIRED_IDENTIFIERS.filter((it) => it.from === 'C6');
    const missed6 = c6List.filter((it) => scanRetired([it], [rJs(`module.exports = ${JSON.stringify(it.kind === 'file' ? `assets/js/${it.token}` : it.token)};\n`)], true).length !== 1).map((it) => it.token);
    check(c6List.length === 141 && missed6.length === 0, `S13 C6 名单：141 个标识（路由 1、文件 1、事件 4、动作规则键 14、办理动作名 7、待办与阻塞码 3、键 4、表 4、导出名与内部符号 103）逐个放回扫描面都判红（名单 ${c6List.length} 个；漏判：${missed6.join('、') || '无'}）`);
    // 独立的预期名单：手写自清单第六节（标识 + 类别），不从被测的 RETIRED_IDENTIFIERS 生成；逐个判红只证明「名单里每一项都能判红」，证明不了名单就是第六节
    const EXPECT_C6 = Object.freeze([
      // 路由（1）
      ['path', '/sysbuild/notices/:nid/object'],
      // 文件（1）
      ['file', 'entries-routing.js'],
      // 事件类型（4）
      ['event', 'routing_decided'], ['event', 'routing_assigned'], ['event', 'entry_split'], ['event', 'notice_objected'],
      // 动作规则键（14）
      ['action', 'entry_conclude'], ['action', 'entry_for_reference'], ['action', 'entry_mark_commitment'], ['action', 'entry_unmark_commitment'],
      ['action', 'entry_mark_risk'], ['action', 'entry_unmark_risk'], ['action', 'entry_escalate'], ['action', 'entry_assign_items'],
      ['action', 'entry_link_sys_issue'], ['action', 'entry_object'], ['action', 'notice_object'], ['action', 'schedule_notice_object'],
      ['action', 'entry_conclusion_decide'], ['action', 'entry_conclusion_reissue'],
      // 办理动作名（7）
      ['action', 'for_reference'], ['action', 'mark_commitment'], ['action', 'unmark_commitment'], ['action', 'mark_risk'],
      ['action', 'unmark_risk'], ['action', 'assign_items'], ['action', 'link_sys_issue'],
      // 待办与阻塞码（3）
      ['action', 'entry_unresolved'], ['action', 'ENTRY_UNRESOLVED'], ['action', 'ENTRY_FACTS_MISSING'],
      // 请求键 / 前端键 / 响应键（4）
      ['action', 'self_confirm_text'], ['action', 'self_ack'], ['action', 'post_close_objections_open'], ['action', 'to_change'],
      // 表（4）
      ['table', 'sysbuild_notice_objections'], ['table', 'sysbuild_routing_snapshots'], ['table', 'sysbuild_entry_items'], ['table', 'sysbuild_changes'],
      // 导出名与内部符号 · rules.js（23）
      ['action', 'ENTRY_CONCLUSION_STATES'], ['action', 'EFFECTIVE_CONCLUSION_STATES'], ['action', 'CONCLUDE_FROM_STATES'], ['action', 'FOR_REFERENCE_FROM_STATES'],
      ['action', 'ENTRY_OPEN_OBJECTION_STATES'], ['action', 'ENTRY_HANDLED_TYPES'], ['action', 'ENTRY_DEV_PURPOSES'], ['action', 'DEV_CONFIRM_PROJECT_MESSAGE'],
      ['action', 'ENTRY_DEV_NOT_APPROVED_SPLIT_MESSAGE'], ['action', 'devConfirmProjectBlock'], ['action', 'ENTRY_CONFIRMER_UNAVAILABLE_MESSAGE'], ['action', 'ENTRY_OUT_OF_PLAN_PROJECT_MESSAGE'],
      ['action', 'ENTRY_SYS_ITERATION_ROUTE_MESSAGE'], ['action', 'ENTRY_SYS_ITERATION_REFERENCE_MESSAGE'], ['action', 'ENTRY_SPLIT_FROM_STATES'], ['action', 'ENTRY_OBJECTOR_BASES'],
      ['action', 'ENTRY_TASK_OBJECT_TYPES'], ['action', 'ENTRY_SPLIT_CONTAINER_MESSAGE'], ['action', 'entryStateKnown'], ['action', 'entryConfirmerState'],
      ['action', 'NOTICE_OBJECTOR_BASES'], ['action', 'canObjectNotice'], ['action', 'CONCLUSION_KINDS_FINAL'],
      // 导出名与内部符号 · entries-core.js（38）
      ['action', 'to_change_lapsed'], ['action', 'changeStatusOf'], ['action', 'SNAPSHOT_COLS'], ['action', 'SUPERSEDED_BY_NEW_CONCLUSION'],
      ['action', 'ENTRY_VOIDED_REASON'], ['action', 'ESCALATED_CLOSED_BY_TERMINATION_REASON'], ['action', 'resolveConclusionConfirmer'], ['action', 'resolveAdjudicator'],
      ['action', 'confirmerView'], ['action', 'CONCLUDE_STATE_OF_REVISION'], ['action', 'ADJUDICATE_STATE_OF_REVISION'], ['action', 'returnedToHandling'],
      ['action', 'deriveContainerState'], ['action', 'entryResolved'], ['action', 'currentItemRowsOf'], ['action', 'currentRoutingOf'],
      ['action', 'unresolvedProcessEntriesOf'], ['action', 'postCloseObjectionsOf'], ['action', 'objectorBasisOf'], ['action', 'ensureEntryFrozen'],
      ['action', 'closePendingEntryRevisions'], ['action', 'loadEntryTaskObject'], ['action', 'entryTaskObjectView'], ['action', 'DEV_CANCELLED_COMMITMENT_REASON'],
      ['action', 'DEV_VOIDED_REASON'], ['action', 'DEV_PURPOSES'], ['action', 'DEV_STATUS_OF_REVISION'], ['action', 'entryNeedsDevConfirm'],
      ['action', 'devConfirmOf'], ['action', 'devApprovalUsable'], ['action', 'devOwnerSelfSubmit'], ['action', 'requestDevConfirm'],
      ['action', 'invalidatePendingDevRevisions'], ['action', 'loadDevTaskObject'], ['action', 'devEntryTaskObjectView'], ['action', 'entryVoidedOf'],
      ['action', 'usedAsScheduleKey'], ['action', 'usedAsBasis'],
      // 导出名与内部符号 · entries.js（16）
      ['action', 'LATER_ACTIONS'], ['action', 'LATER_ACTION_MESSAGE'], ['action', 'ADJUDICATE_ACTION_MESSAGE'], ['action', 'OBJECTION_KEYS'],
      ['action', 'OBJECTION_TYPES'], ['action', 'DEV_CONFIRM_LABELS'], ['action', 'devConfirmView'], ['action', 'currentConclusionOf'],
      ['action', 'noticeView'], ['action', 'noticeTarget'], ['action', 'recipientUserOf'], ['action', 'scheduleNoticeTarget'],
      ['action', 'SYS_ISSUE_MAX'], ['action', 'ASSIGNEE_MAX'], ['action', 'ITEM_IDS_MAX'], ['action', 'readFlag'],
      // 导出名与内部符号 · confirm.js / confirm-core.js（8）
      ['action', 'ENTRY_TASK_PURPOSES'], ['action', 'ENTRY_TASK_DECISIONS'], ['action', 'ENTRY_TASK_DECISION_MESSAGES'], ['action', 'assertEntryTaskDecision'],
      ['action', 'isEntryTask'], ['action', 'decideOpOf'], ['action', 'reissueOpOf'], ['action', 'resolveEntryReissue'],
      // 导出名与内部符号 · entries-routing.js（16）
      ['action', 'GROUP_ORDER'], ['action', 'CANCELLED_WITH_PARENT_TEXT'], ['action', 'ASSIGN_BASES'], ['action', 'ASSIGN_ROUTES'],
      ['action', 'liveGoliveOf'], ['action', 'classifyItems'], ['action', 'planParts'], ['action', 'snapshotRowsOfPart'],
      ['action', 'appendSnapshots'], ['action', 'describeLiveItems'], ['action', 'liveRejection'], ['action', 'createChildEntry'],
      ['action', 'splitIntoParts'], ['action', 'planManualSplit'], ['action', 'planAssignment'], ['action', 'objectionFacts'],
      // 导出名与内部符号 · plan.js（2）
      ['action', 'devKeyEntryId'], ['action', 'entryUnresolved'],
    ]);
    const nameKey6 = (kind, token) => `${kind} ${token}`;
    const expectKeys6 = EXPECT_C6.map(([kind, token]) => nameKey6(kind, token));
    const diffNames6 = (list) => {
      const seen = new Map();
      for (const it of list) seen.set(nameKey6(it.kind, it.token), (seen.get(nameKey6(it.kind, it.token)) || 0) + 1);
      return {
        missing: expectKeys6.filter((k) => !seen.has(k)),
        extra: Array.from(seen.keys()).filter((k) => !expectKeys6.includes(k)),
        duplicated: Array.from(seen.entries()).filter(([, n]) => n > 1).map(([k]) => k),
      };
    };
    const dReal6 = diffNames6(c6List);
    const kindCount6 = (list) => ['path', 'file', 'event', 'action', 'table'].map((k) => list.filter((it) => it.kind === k).length).join('/');
    check(EXPECT_C6.length === 141 && new Set(expectKeys6).size === 141 && dReal6.missing.length === 0 && dReal6.extra.length === 0 && dReal6.duplicated.length === 0,
      `S13 C6 名单与独立预期名单（清单第六节手写 ${EXPECT_C6.length} 项，标识 + 类别）全等（缺项：${dReal6.missing.join('、') || '无'}；多项：${dReal6.extra.join('、') || '无'}；重复：${dReal6.duplicated.join('、') || '无'}）`);
    check(kindCount6(c6List) === '1/1/4/131/4' && kindCount6(EXPECT_C6.map(([kind, token]) => ({ kind, token }))) === '1/1/4/131/4', `S13 C6 名单按类别计数 path 1 / file 1 / event 4 / action 131 / table 4（九组里五组共用 action，不按组断言；实际 ${kindCount6(c6List)}）`);
    // 比对函数自身的判别力（期望值手写）：①少一项报缺项；②多一项报多项；③总数不变但把 entry_conclude 误写成已登记的 entry_for_reference 报缺项与重复；④类别写错（notice_objected 写成 action）报多项与缺项
    const swapped6 = c6List.map((it) => (it.token === 'entry_conclude' ? { ...it, token: 'entry_for_reference' } : it));
    const dSwap6 = diffNames6(swapped6);
    check(swapped6.length === 141 && dSwap6.missing.join('|') === 'action entry_conclude' && dSwap6.duplicated.join('|') === 'action entry_for_reference' && dSwap6.extra.length === 0, `S13 C6 名单比对函数级：entry_conclude 误换成已登记的 entry_for_reference（总数仍 141）→ 报缺项 entry_conclude 与重复 entry_for_reference（实际缺项 ${dSwap6.missing.join('、') || '无'}；重复 ${dSwap6.duplicated.join('、') || '无'}）`);
    const dropOne6 = diffNames6(c6List.filter((it) => !(it.kind === 'path' && it.token === '/sysbuild/notices/:nid/object')));
    const addOne6 = diffNames6(c6List.concat([{ token: 'zzExtra6', kind: 'action', from: 'C6' }]));
    check(dropOne6.missing.join('|') === 'path /sysbuild/notices/:nid/object' && dropOne6.extra.length === 0 && dropOne6.duplicated.length === 0
      && addOne6.extra.join('|') === 'action zzExtra6' && addOne6.missing.length === 0 && addOne6.duplicated.length === 0, 'S13 C6 名单比对函数级：按标识与类别删一项报缺项、多一项报多项（三集合逐个核）');
    const wrongKind6 = diffNames6(c6List.map((it) => (it.token === 'notice_objected' ? { ...it, kind: 'action' } : it)));
    check(wrongKind6.extra.join('|') === 'action notice_objected' && wrongKind6.missing.join('|') === 'event notice_objected' && wrongKind6.duplicated.length === 0, 'S13 C6 名单比对函数级：类别写错（notice_objected 写成 action）报多项与缺项');
    // 导出名以代码标识符出现的形态（具名导出 / 解构导入）也必须判红：除去 1 条路由与 1 个文件名，其余 139 个都是标识符形态
    const identTokens6 = c6List.filter((it) => /^[A-Za-z_$][\w$]*$/.test(it.token));
    const missedIdent6 = identTokens6.filter((it) => scanRetired([it], [rJs(`module.exports = { ${it.token} };\n`)], true).length !== 1 || scanRetired([it], [rJs(`const { ${it.token} } = require('./zz_x');\n`)], true).length !== 1).map((it) => it.token);
    check(identTokens6.length === 139 && missedIdent6.length === 0, `S13 C6 名单：139 个标识符形态的标识（${identTokens6.length} 个，除去 1 条路由与 1 个文件名）以具名导出 module.exports = { x } 与解构导入 const { x } = require(…) 的代码标识符形态放回扫描面也都判红（漏判：${missedIdent6.join('、') || '无'}）`);
    // 规则键 entry_split 与事件类型同名、只登记一次：对象键形态（OBJECT_OPS 里 entry_split: Object.freeze({…})）也必须命中（写法同 C6 子进程变异的合成文件）
    check(scanRetired(c6List.filter((it) => it.token === 'entry_split'), [rJs("const OBJECT_OPS = { entry_split: Object.freeze({ can: () => true }) };\n")], true).length === 1, 'S13 C6 名单：entry_split 的对象键形态（OBJECT_OPS 里 entry_split: Object.freeze({…})）放回扫描面判红');
    // 对照组（必须绿）：保留标识放进扫描面都不报，防名单误收保留标识
    const keep6 = ['entry_create_dev', 'entry_void', 'entry_correct', 'milestone_warning', 'routing_json', 'dev_key_entry_id', 'commitment_flag', 'is_risk', 'change_id', 'purpose', 'conclusion_confirm', 'adjudicate', 'dev_key_confirm', 'RETAINED_ON_TERMINATE_PURPOSES', 'INVALIDATED_ON_TERMINATE_PURPOSES', 'myNoticeItems', 'scheduleNoticeView', 'createScheduleNotices', 'scheduleNoticeObjectorFacts'];
    const keepText6 = keep6.map((t) => `const o_${t} = { ${t}: 1 }; const s_${t} = '${t}'; module.exports.${t} = ${t};`).join('\n') + "\nrouter.get('/sysbuild/my/notices', h);\nrouter.get('/sysbuild/notices/:nid', h);\nconst parts = text.split(',');\n";
    const keepHit6 = scanRetired(c6List, [rJs(keepText6)], true);
    check(keepHit6.length === 0, `S13 C6 对照组：保留标识（${keep6.length} 个标识、/sysbuild/my/notices、/sysbuild/notices/:nid、.split( 属性访问）放进扫描面都不报（误报：${keepHit6.map((h) => h.msg).join('；') || '无'}）`);
  }
  // C7（提交卡 v1.0 主表末节）：54 个标识逐个放回判红、与独立预期名单全等、比对函数判别力、标识符形态、对照组（保留标识放进扫描面不报）
  {
    const c7List = RETIRED_IDENTIFIERS.filter((it) => it.from === 'C7');
    const missed7 = c7List.filter((it) => scanRetired([it], [rJs(`module.exports = ${JSON.stringify(it.kind === 'file' ? `assets/js/${it.token}` : it.token)};\n`)], true).length !== 1).map((it) => it.token);
    check(c7List.length === 54 && missed7.length === 0, `S13 C7 名单：54 个标识（表 4、动作规则键 7、导出名与内部符号 28、事件 9、路径 6）逐个放回扫描面都判红（名单 ${c7List.length} 个；漏判：${missed7.join('、') || '无'}）`);
    // 独立的预期名单：手写自提交卡主表末节（标识 + 类别），不从被测的 RETIRED_IDENTIFIERS 生成
    const EXPECT_C7 = Object.freeze([
      // 表（4）
      ['table', 'sysbuild_modules'], ['table', 'sysbuild_items'], ['table', 'sysbuild_item_versions'], ['table', 'sysbuild_package_item_revisions'],
      // 动作规则键（7）
      ['action', 'module_create'], ['action', 'module_rename'], ['action', 'item_create'], ['action', 'item_version_create'],
      ['action', 'item_set_module'], ['action', 'package_item_add'], ['action', 'package_item_remove'],
      // 导出名与内部符号 · 后端（23）
      ['action', 'canRegisterItem'], ['action', 'canCreateItemVersion'], ['action', 'moduleNameState'], ['action', 'createItemRoutes'],
      ['action', 'resolveCurrentPlan'], ['action', 'foldRevisions'], ['action', 'loadFoldedSet'], ['action', 'loadRevisionRows'],
      ['action', 'recheckOverallSet'], ['action', 'canonicalJson'], ['action', 'evidenceCount'], ['action', 'liveFreezeBreaches'],
      ['action', 'isFrozenLiveBatch'], ['action', 'createProposerTask'], ['action', 'supersedeProposerRevisions'], ['action', 'ITEM_SUPERSEDED_REASON'],
      ['action', 'PROPOSER_DENIED_REISSUE_MESSAGE'], ['action', 'itemFrozenViews'], ['action', 'renderItem'], ['action', 'proposerDetail'],
      ['action', 'mapProposerStatus'], ['action', 'scope_digest'], ['action', 'digestInput'],
      // 前端内部符号（5）
      ['action', 'itemForm'], ['action', 'itemsTab'], ['action', 'addItemToVersion'], ['action', 'evidenceDeclaration'], ['action', 'proposerStates'],
      // 事件类型（9）
      ['event', 'module_created'], ['event', 'module_renamed'], ['event', 'item_created'], ['event', 'item_version_created'],
      ['event', 'item_module_changed'], ['event', 'package_item_added'], ['event', 'package_item_removed'], ['event', 'item_proposer_status_changed'],
      ['event', 'confirm_revision_superseded'],
      // 路径（6）
      ['path', '/sysbuild/projects/:id/modules'], ['path', '/sysbuild/modules/:mid'], ['path', '/sysbuild/projects/:id/items'],
      ['path', '/sysbuild/items/:iid'], ['path', '/sysbuild/items/:iid/versions'], ['path', '/sysbuild/package-versions/:vid/items'],
    ]);
    const nameKey7 = (kind, token) => `${kind} ${token}`;
    const expectKeys7 = EXPECT_C7.map(([kind, token]) => nameKey7(kind, token));
    const diffNames7 = (list) => {
      const seen = new Map();
      for (const it of list) seen.set(nameKey7(it.kind, it.token), (seen.get(nameKey7(it.kind, it.token)) || 0) + 1);
      return {
        missing: expectKeys7.filter((k) => !seen.has(k)),
        extra: Array.from(seen.keys()).filter((k) => !expectKeys7.includes(k)),
        duplicated: Array.from(seen.entries()).filter(([, n]) => n > 1).map(([k]) => k),
      };
    };
    const dReal7 = diffNames7(c7List);
    const kindCount7 = (list) => ['path', 'file', 'event', 'action', 'table'].map((k) => list.filter((it) => it.kind === k).length).join('/');
    check(EXPECT_C7.length === 54 && new Set(expectKeys7).size === 54 && dReal7.missing.length === 0 && dReal7.extra.length === 0 && dReal7.duplicated.length === 0 && kindCount7(c7List) === '6/0/9/35/4' && kindCount7(EXPECT_C7.map(([kind, token]) => ({ kind, token }))) === '6/0/9/35/4',
      `S13 C7 名单与独立预期名单（提交卡手写 ${EXPECT_C7.length} 项，标识 + 类别）全等，类别计数 path 6 / file 0 / event 9 / action 35 / table 4（缺项：${dReal7.missing.join('、') || '无'}；多项：${dReal7.extra.join('、') || '无'}；重复：${dReal7.duplicated.join('、') || '无'}；实际计数 ${kindCount7(c7List)}）`);
    // 比对函数自身的判别力（期望值手写）：①少一项报缺项；②多一项报多项；③总数不变但把 module_create 误写成已登记的 module_rename 报缺项与重复；④类别写错（module_created 写成 action）报多项与缺项
    const swapped7 = c7List.map((it) => (it.token === 'module_create' ? { ...it, token: 'module_rename' } : it));
    const dSwap7 = diffNames7(swapped7);
    const dropOne7 = diffNames7(c7List.filter((it) => !(it.kind === 'path' && it.token === '/sysbuild/items/:iid')));
    const addOne7 = diffNames7(c7List.concat([{ token: 'zzExtra7', kind: 'action', from: 'C7' }]));
    const wrongKind7 = diffNames7(c7List.map((it) => (it.token === 'module_created' ? { ...it, kind: 'action' } : it)));
    check(swapped7.length === 54 && dSwap7.missing.join('|') === 'action module_create' && dSwap7.duplicated.join('|') === 'action module_rename' && dSwap7.extra.length === 0
      && dropOne7.missing.join('|') === 'path /sysbuild/items/:iid' && dropOne7.extra.length === 0 && dropOne7.duplicated.length === 0
      && addOne7.extra.join('|') === 'action zzExtra7' && addOne7.missing.length === 0 && addOne7.duplicated.length === 0
      && wrongKind7.extra.join('|') === 'action module_created' && wrongKind7.missing.join('|') === 'event module_created' && wrongKind7.duplicated.length === 0,
    'S13 C7 名单比对函数级：module_create 误换成已登记的 module_rename（总数仍 54）报缺项与重复；删一项报缺项、多一项报多项（三集合逐个核）；类别写错（module_created 写成 action）报多项与缺项');
    // 标识符形态（具名导出 / 解构导入）也必须判红：除去 6 条路径，其余 48 个都是标识符形态
    const identTokens7 = c7List.filter((it) => /^[A-Za-z_$][\w$]*$/.test(it.token));
    const missedIdent7 = identTokens7.filter((it) => scanRetired([it], [rJs(`module.exports = { ${it.token} };\n`)], true).length !== 1 || scanRetired([it], [rJs(`const { ${it.token} } = require('./zz_x');\n`)], true).length !== 1).map((it) => it.token);
    check(identTokens7.length === 48 && missedIdent7.length === 0, `S13 C7 名单：48 个标识符形态的标识（${identTokens7.length} 个，除去 6 条路径）以具名导出 module.exports = { x } 与解构导入 const { x } = require(…) 的代码标识符形态放回扫描面也都判红（漏判：${missedIdent7.join('、') || '无'}）`);
    // 对照组（必须绿）：保留标识放进扫描面都不报，防名单误收保留标识（attachment_referenced 另有材料写入点；proposer_confirm / item_version 到 C8 才清；附件视图助手与现行版本编号函数仍有使用方）
    const keep7 = ['attachment_referenced', 'package_created', 'package_version_created', 'package_version_edited', 'proposer_confirm', 'item_version', 'attachmentDisplayName', 'attachmentStateFields',
      'effectiveOverallVersionId', 'closePendingRevision', 'eligibleMember', 'batchLiveState', 'package_create', 'package_version_create', 'package_version_edit', 'material_version_create', 'confirm_task_created', 'confirm_task_reissued'];
    const keepText7 = keep7.map((t) => `const o_${t} = { ${t}: 1 }; const s_${t} = '${t}'; module.exports.${t} = ${t};`).join('\n') + "\nrouter.get('/sysbuild/package-versions/:vid', h);\nrouter.post('/sysbuild/packages/:pkid/versions', h);\nrouter.get('/sysbuild/projects/:id/materials', h);\n";
    const keepHit7 = scanRetired(c7List, [rJs(keepText7)], true);
    check(keepHit7.length === 0, `S13 C7 对照组：保留标识（${keep7.length} 个标识、/sysbuild/package-versions/:vid、/sysbuild/packages/:pkid/versions、/sysbuild/projects/:id/materials）放进扫描面都不报（误报：${keepHit7.map((h) => h.msg).join('；') || '无'}）`);

    const b33List = RETIRED_IDENTIFIERS.filter((item) => item.from === 'B3.3');
    const s8Tokens = ['setup', 'stepper', 'basisStep', 'preparationPanel', 'initiationPreparation', '保存并进入立项准备'];
    check(b33List.map((item) => item.token).join('|') === s8Tokens.join('|')
      && s8Tokens.every((token) => scanRetired(b33List, [rJs(JSON.stringify(token))], true).length === 1),
      'S13 B3.3：旧三步路由、函数和文案逐个放回均判红');
    check(scanRetired(b33List, [rJs("location.hash = '#project=1&tab=setup&step=3';")], true).length === 1
      && scanRetired(b33List, [rJs("const hint = '点击保存并进入立项准备继续';")], true).length === 1,
      'S13 B3.3：旧路由嵌入 URL 或旧按钮名嵌入中文时仍判红');
    check(scanRetired(b33List, [rJs("const setupKeyboard = () => 'setupKeyboard'; A.registerTab('plan', () => '立项确认');")], true).length === 0,
      'S13 B3.3：通用 setupKeyboard、现有排期页与立项确认卡均不误报');
  }
  const r1 = rRun([rJs("const a = 1;\nmodule.exports = 'sysbuild_zz_retired';\n")]);
  check(r1.length === 1 && r1[0].rule === 'S13' && r1[0].file === 'zz_r.js' && r1[0].line === 2 && r1[0].msg === '停用标识 sysbuild_zz_retired（table，自 C2 起）', 'S13 函数级：字符串字面量命中停用标识 → 红，行号与失败信息格式（FAIL [S13] 文件:行 停用标识 <token>（<kind>，自 <from> 起））正确');
  check(rRun([rJs('// sysbuild_zz_retired\n/* sysbuild_zz_retired */\nconst a = 1;\n')]).length === 0, 'S13 函数级：只出现在 JS 注释里 → 绿');
  check(rRun([rJs("const sysbuild_zz_retired_x = 'sysbuild_zz_retired_x';\n")]).length === 0, 'S13 函数级：作为更长标识符 / 字符串的一部分（sysbuild_zz_retired_x）→ 绿');
  const rSql = rRun([rJs("const a = 1;\nq.run('INSERT INTO sysbuild_zz_retired (a) VALUES (?)', [1]);\n")]);
  check(rSql.length === 1 && rSql[0].line === 2, 'S13 函数级：单引号 SQL 串里按词边界嵌着表名 → 红（字符串不只做整串等值）');
  check(rRun([rJs("q.run('INSERT INTO sysbuild_zz_retired_x (a) VALUES (?)');\n")]).length === 0, 'S13 函数级：SQL 串里是更长表名（sysbuild_zz_retired_x）→ 绿');
  check(rRun([rJs('const sysbuild_zz_retired = 1;\n')]).length === 1, 'S13 函数级：标识符 token 与停用标识等值 → 红');
  const r2 = rRun([rJs('const s = `SELECT 1\nFROM sysbuild_zz_retired WHERE id = ${x}`;\n')]);
  check(r2.length === 1 && r2[0].line === 2, 'S13 函数级：模板字面量静态片段里的词边界命中 → 红（行号按片段内换行折算）');
  check(rRun([rJs('const s = `FROM sysbuild_zz_retired_x WHERE id = ${x}`;\n')]).length === 0, 'S13 函数级：模板字面量里是更长标识符 → 绿');
  const r3 = rRun([rHtml('<p>a</p>\n<p>sysbuild_zz_retired</p>\n')]);
  check(r3.length === 1 && r3[0].file === 'Sys_Build.html' && r3[0].line === 2, 'S13 函数级：HTML 文本里的词边界命中 → 红');
  check(rRun([rHtml('<!-- sysbuild_zz_retired -->\n<p>x</p>\n')]).length === 0, 'S13 函数级：只出现在 HTML 注释里 → 绿');
  const r4 = rRun([rHtml('<p>a</p>\n<script>\nvar q = "sysbuild_zz_retired";\n</script>\n')]);
  check(r4.length === 1 && r4[0].line === 3, 'S13 函数级：HTML 内联 <script> 按 JS 处理，字符串命中 → 红且行号对齐页面');
  check(rRun([rJs("module.exports = 'sysbuild_zz_retired';\n", 'schema.js')], RT, true).length === 0, 'S13 函数级：RETIRED_SCHEMA_EXEMPT=true 时 schema.js 不扫 → 绿');
  check(rRun([rJs("module.exports = 'sysbuild_zz_retired';\n", 'schema.js')], RT, false).length === 1, 'S13 函数级：RETIRED_SCHEMA_EXEMPT=false 时 schema.js 扫到 → 红');
  const rPath = [{ token: 'routes/zz_old', kind: 'path', from: 'C3' }];
  check(rRun([rJs("require('./routes/zz_old/x.js');\n")], rPath).length === 1 && rRun([rJs("require('./routes/zz_new/x.js');\n")], rPath).length === 0, 'S13 函数级：path 类按子串命中字符串字面量（zz_old 红、zz_new 绿）');
  const rFile = [{ token: 'sysbuild-zz-old.js', kind: 'file', from: 'C8' }];
  check(rRun([rJs("const f = 'assets/js/sysbuild-zz-old.js';\n")], rFile).length === 1 && rRun([rHtml('<script src="assets/js/sysbuild-zz-old.js?v=auto"></script>\n')], rFile).length === 1, 'S13 函数级：file 类按子串命中字符串字面量与 HTML 里 <script src> 属性');
  const rAct = [{ token: 'entry_zz', kind: 'action', from: 'C4' }, { token: 'ev_zz', kind: 'event', from: 'C5' }];
  check(rRun([rJs("const a = 'entry_zz'; x.ev_zz();\n")], rAct).length === 2, 'S13 函数级：action / event 类同 table（字符串词边界、标识符等值）各命中一处 → 红');
  check(rRun([rJs("'sysbuild_zz_retired';\n")], []).length === 0 && rRun([rJs("'sysbuild_zz_retired';\n")], Object.freeze([])).length === 0, 'S13 函数级：名单为空 → 绿（不扫描）');
  check(rRun([rJs('x\n')], [{ token: '', kind: 'table', from: 'C2' }]).length === 1 && rRun([rJs('x\n')], [{ token: 'a', kind: 'zzz', from: 'C2' }]).length === 1 && rRun([rJs('x\n')], [{ token: 'a', kind: 'table', from: 'C9' }]).length === 1, 'S13 函数级：名单元素形态不合法（空 token / 未知 kind / from 不在 C2–C8）→ 红');
  check(rRun([rJs("const s = 'unterminated;\n")]).length === 1, 'S13 函数级：文件无法分词 → 红（无法确认没有停用标识）');
  // L-1：前置下划线属于词的一部分，x_ 开头的更长标识符 / 字符串不算命中（词边界的左侧）
  check(rRun([rJs("const x_sysbuild_zz_retired = 'x_sysbuild_zz_retired';\nq.run('SELECT 1 FROM x_sysbuild_zz_retired');\n")]).length === 0, 'S13 函数级：x_sysbuild_zz_retired（前置下划线的更长标识符 / 字符串 / SQL 串）→ 绿');
  // L-2：path 类是子串口径（routes/zz_older 含 routes/zz_old）
  check(rRun([rJs("require('./routes/zz_older/x.js');\n")], rPath).length === 1, 'S13 函数级：path 类是子串口径——routes/zz_older 对 token routes/zz_old 必须命中');
  // M-1：不带 .js 的 require（file 类、token 以 .js 结尾）按完整最后一个路径段判
  const rStem = [{ token: 'zz-old.js', kind: 'file', from: 'C8' }];
  check(rRun([rJs("const a = require('./zz-old');\n")], rStem).length === 1 && rRun([rJs("const a = require('../sysbuild/zz-old');\n")], rStem).length === 1, 'S13 函数级：require(\'./zz-old\') / (\'../sysbuild/zz-old\') 对 token zz-old.js → 红（不带 .js 的 require，以 ./ 或 ../ 开头）');
  check(rRun([rJs("const a = require('./zz-old-y');\nconst b = require('./zz-old.json');\nconst c = require('./zz-oldy');\n")], rStem).length === 0, 'S13 函数级：require(\'./zz-old-y\') / (\'./zz-old.json\') / (\'./zz-oldy\') 对 token zz-old.js → 绿（不是完整的最后一个路径段）');
  check(rRun([rJs("const a = require('zz-old');\nconst b = '/zz-old';\n")], rStem).length === 0, 'S13 函数级：裸写 \'zz-old\'、URL 尾段 \'/zz-old\' 对 token zz-old.js → 绿（路径段判法只对 ./ 或 ../ 开头的字符串生效）');
  check(rRun([rJs("const f = 'assets/js/zz-old.js';\n")], rStem).length === 1 && rRun([rHtml('<script src="assets/js/zz-old.js?v=auto"></script>\n')], rStem).length === 1, 'S13 函数级：\'assets/js/zz-old.js\'（左边是 /）与 <script src="assets/js/zz-old.js?v=auto"> 对 token zz-old.js → 红');
  check(rRun([rHtml('<script src="zz-old.js"></script>\n')], rStem).length === 1 && rRun([rJs("const h = \"<script src='zz-old.js'>\";\n")], rStem).length === 1 && rRun([rJs("const h = 'x zz-old.js';\n")], rStem).length === 1, 'S13 函数级：文件名左边紧挨引号、= 或空白（<script src="zz-old.js">、src=\'zz-old.js\'、空格后）→ 红（预筛复看 LOW-1）');
  // MED-2：真实树上的误报形态必须是绿例
  const rReal = [{ token: 'history.js', kind: 'file', from: 'C3' }, { token: 'confirm.js', kind: 'file', from: 'C3' }, { token: 'invitations.js', kind: 'file', from: 'C3' }];
  check(rRun([rJs("A.registerTab('history', fn);\n")], rReal).length === 0, 'S13 函数级：A.registerTab(\'history\', …) 对 token history.js → 绿');
  check(rRun([rJs("const s = 'assets/js/sysbuild-confirm.js';\n"), rHtml('<script src="assets/js/sysbuild-history.js"></script>\n')], rReal).length === 0, 'S13 函数级：\'assets/js/sysbuild-confirm.js\' 对 token confirm.js、<script src="assets/js/sysbuild-history.js"> 对 history.js → 绿（左边是 -，不是路径段边界）');
  check(rRun([rJs("const u = '/projects/:id/invitations';\n")], rReal).length === 0, 'S13 函数级：\'/projects/:id/invitations\' 对 token invitations.js → 绿');
  check(rRun([rJs("const a = 'a.history.js'; const b = 'a_confirm.js';\n")], rReal).length === 0, 'S13 函数级：前一个字符是 . 或 _（a.history.js、a_confirm.js）→ 绿');
  // 真实扫描面（只读，内存里扫，不落盘）：用真实存在的标识符当「合成停用标识」，证明 routes / 页面 / 脚本都被读到，且 schema.js 豁免开关起作用。
  const realFiles = collectRetiredFiles(DEFAULT_ROOT, path.join(__dirname, '..', 'public'));
  const realRels = realFiles.map((f) => f.rel);
  check(['db.js', 'schema.js', 'Sys_Build.html'].every((r) => realRels.includes(r)) && realRels.some((r) => /^assets\/js\/sysbuild-.*\.js$/.test(r)) && realFiles.every((f) => f.text.length > 0), 'S13 真实扫描面：routes/sysbuild 的 .js（含 db.js、schema.js）、Sys_Build.html、assets/js/sysbuild-*.js 都读到了内容');
  const realHit = scanRetired([{ token: 'createSysbuildDb', kind: 'action', from: 'C2' }], realFiles, true);
  check(realHit.some((h) => h.file === 'db.js') && realHit.every((h) => h.rule === 'S13'), 'S13 真实扫描面：用真实标识符 createSysbuildDb 当合成停用标识，db.js 被扫到并判红');
  const schemaOff = scanRetired([{ token: 'SCHEMA_OBJECTS', kind: 'action', from: 'C2' }], realFiles, false);
  const schemaOn = scanRetired([{ token: 'SCHEMA_OBJECTS', kind: 'action', from: 'C2' }], realFiles, true);
  check(schemaOff.some((h) => h.file === 'schema.js') && !schemaOn.some((h) => h.file === 'schema.js'), 'S13 真实扫描面：schema.js 在 RETIRED_SCHEMA_EXEMPT=false 时扫到、=true 时不扫');

  // S14（FB-2y，浏览器套件收尾等待）：函数级正反例（合成源码，期望值手写）+ 真实文件基线 + 在真实文件副本（内存里）上加一行裸调用必须判红
  {
    const s14 = (code) => scanBrowserSuite(code, 'zz-suite.js');
    // 合成基线（FB-2y-br2：boundedStep 体里带 setTimeout + Promise.race；登记的期限常量各声明一次）
    const CONSTS = 'const CLOSE_DRAIN_MS = 10000; const RAW_CLOSE_MS = 10000; const BROWSER_CLOSE_MS = 10000; const SETTLE_MS = 10000; const SHOT_MS = 10000; const DIAG_MS = 5000; const SETUP_MS = 15000;\n';
    const BS = 'async function boundedStep(phase, fn, ms) { let t; const timeout = new Promise((r) => { t = setTimeout(r, ms); }); const work = Promise.resolve(fn()); try { return await Promise.race([work, timeout]); } finally { clearTimeout(t); } }\n';
    const SOT = "async function stepOrThrow(phase, fn, ms = 15000) { const r = await boundedStep(phase, fn, ms); if (r.state !== 'done') throw r.error; return r.value; }\n"; // FB-2y-br4：合成基线里的 stepOrThrow 也必须是规范原文（定义全等门）
    const DEF = CONSTS + BS + SOT;
    const WL = 'function sql() { return new Promise((resolve) => { db.all(1, [], (err) => db.close((e) => resolve())); /* S14-allow: ok */ }); }\n'; // 白名单那一条（单行，带标记）
    const has = (code, re) => { const r = s14(DEF + WL + code); return r.length === 1 && r[0].rule === 'S14' && re.test(r[0].msg); };
    const real = fs.readFileSync(BROWSER_SUITE_FILE, 'utf8');
    check(scanBrowserSuite(real, 'lib/sysbuild-browser-suite.js', { expectCombined: true }).length === 0, 'S14 真实文件基线：lib/sysbuild-browser-suite.js 全绿（boundedStep 恰好定义一次；白名单恰好 sql() 里 db.close 一条）');
    const injected = real.replace(/\r\n/g, '\n').replace('async function run(options) {\n', 'async function run(options) {\n    await page.close();\n');
    const injectedFindings = scanBrowserSuite(injected, 'lib/sysbuild-browser-suite.js');
    check(injected !== real && injectedFindings.length === 1 && /page\.close\(/.test(injectedFindings[0].msg), `S14 对照：在真实文件副本（内存里）的 run() 开头加一行裸 await page.close() → 判红且恰 1 条（实际 ${injectedFindings.length} 条：${injectedFindings.map((f) => f.msg).join(' | ') || '无'}）`);
    const noMarker = real.replace(/\r\n/g, '\n').replace(' /* S14-allow: sqlite3 的回调式 db.close，不是 Playwright，没有 await */', '');
    const noMarkerFindings = scanBrowserSuite(noMarker, 'x.js');
    check(noMarker !== real && noMarkerFindings.length >= 1, `S14 对照：删掉白名单那行的 S14-allow 标记 → 判红（实际 ${noMarkerFindings.length} 条）`);
    check(has('async function f() { await page.close(); }', /page\.close\(/), 'S14：裸 await page.close() → 红');
    check(has('async function f() { await context.close(); }', /context\.close\(/), 'S14：裸 await context.close() → 红');
    check(has('async function f() { await browser.close(); }', /browser\.close\(/), 'S14：裸 await browser.close() → 红（run 最后的关闭改回裸等待）');
    check(has("async function f() { await page.screenshot({ path: 'a.png' }); }", /page\.screenshot\(/), 'S14：裸 await page.screenshot( → 红');
    check(has("async function f() { await page.unrouteAll({ behavior: 'wait' }); }", /page\.unrouteAll\(/), 'S14：裸 await page.unrouteAll( → 红');
    check(has("async function f() { await page.unroute('**/x'); }", /page\.unroute\(/), 'S14：裸 await page.unroute( → 红');
    check(has('async function f() { const p = page.close(); await p; }', /page\.close\(/), 'S14：先赋给变量再 await → 红（不只看「直接 await」）');
    check(has('async function f() { await Promise.race([page.close(), sleep(1)]); }', /page\.close\(/), 'S14：塞进 Promise.race 里调 → 红');
    check(has("async function f() { await page['close'](); }", /page\.close\(/), "S14：page['close']() 下标写法按同名处理 → 红");
    check(has('async function f(n) { await page[n](); }', /计算成员/), 'S14：computed 成员调用且键不是字面量（无法确认调的是什么）→ 红');
    check(has('async function f() { await page.close.call(page); }', /page\.close\(/), 'S14：借调 x.close.call( → 红');
    check(has('async function f() { await page?.close(); }', /page\.close\(/), 'S14：可选链 page?.close() → 红');
    check(s14(DEF + WL + 'async function f() { await boundedStep(\'x\', page.close(), 1000); }').some((f) => /page\.close\(/.test(f.msg)) && s14(DEF + WL + 'async function f() { await boundedStep(\'x\', page.close(), 1000); }').some((f) => /第二个实参必须是函数字面量/.test(f.msg)), 'S14：boundedStep 的第二实参不是函数而是立即调用的结果（等于没限时）→ 红（裸调用 + 第二实参不是函数字面量两条）');
    check(has('async function f() { await boundedStep(page.close(), () => 1, 1000); }', /page\.close\(/), 'S14：boundedStep 的第一实参（阶段名位置）里调用 → 红（只有第二实参函数体算已限时）');
    check(has('async function helper() { await page.close(); }\nasync function f() { await boundedStep(\'x\', () => helper(), 1000); }', /page\.close\(/), 'S14：绕进别的辅助函数里裸调 → 红（辅助函数体本身在 boundedStep 回调之外）');
    check(has('async function f() { await page.close(); } /* S14-allow: 想蒙混 */', /S14-allow 标记，但不是白名单登记的那一条/), 'S14：非白名单的行带 S14-allow 标记 → 仍红');
    check(s14(DEF + WL + "async function f() { await boundedStep('x', () => page.close(), 1000); }").length === 0, 'S14 绿例：boundedStep 的函数实参里调 page.close() → 绿');
    check(s14(DEF + WL + "async function f() { const r = await boundedStep('x', async () => { await page.unrouteAll({ behavior: 'wait' }); while (a) await b; }, 1000); return r; }").length === 0, 'S14 绿例：boundedStep 的 async 函数体里（含 unrouteAll）→ 绿');
    check(s14(DEF + WL + "async function f() { await stepOrThrow('x', () => page.screenshot({}), 1); }").length === 0, 'S14 绿例：stepOrThrow（= boundedStep + 不是 done 就抛，用例本体用）的函数实参里 page.screenshot( → 绿');
    check(has("async function f() { await retry('x', () => page.screenshot({}), 1); }", /page\.screenshot\(/), 'S14：别的名字的壳（retry）里的调用 → 红（只认 boundedStep / stepOrThrow）');
    check(s14(DEF + WL).length === 0, 'S14 绿例：白名单那一条（sql() 里的 db.close，带 S14-allow 标记）+ 两个壳的定义 → 绿');
    check(s14(DEF + WL.replace(' /* S14-allow: ok */', '')).length >= 1, 'S14：白名单那一条去掉标记 → 红（该行没有标记，白名单条目也找不到）');
    check(s14(DEF + WL + WL).length >= 1, 'S14：白名单那一条出现 2 次（多出）→ 红');
    check(s14(CONSTS + SOT + WL).some((f) => /恰好定义一次/.test(f.msg)), 'S14：boundedStep 没有定义 → 红');
    check(s14(DEF + BS + WL).some((f) => /恰好定义一次/.test(f.msg)), 'S14：boundedStep 定义两次 → 红');
    // ── FB-2y-br2 新硬门：MED-1 计时器竞速、L2① 名字只声明一次、L2② 期限实参与期限常量、S14 新增扫描名字 ──
    check(s14(CONSTS + BS.replace('Promise.race([work, timeout])', 'work') + SOT + WL).some((f) => /setTimeout\( 与 Promise\.race\(/.test(f.msg) && /Promise\.race 无/.test(f.msg)), 'S14 MED-1：boundedStep 体里去掉 Promise.race（return await work）→ 红');
    check(s14(CONSTS + BS.replace('t = setTimeout(r, ms)', 't = null') + SOT + WL).some((f) => /setTimeout 无/.test(f.msg)), 'S14 MED-1：boundedStep 体里去掉 setTimeout → 红');
    check(s14(DEF + WL + "function g() { const boundedStep = () => 1; return boundedStep; }").some((f) => /boundedStep 这个名字在文件内只允许声明一次/.test(f.msg)), 'S14 L2①：内层 const boundedStep 遮蔽 → 红');
    check(s14(DEF + WL + "function g(boundedStep) { return boundedStep; }").some((f) => /boundedStep 这个名字在文件内只允许声明一次/.test(f.msg)), 'S14 L2①：参数名 boundedStep 遮蔽 → 红');
    check(s14(DEF + WL + "function g() { try { return 1; } catch (stepOrThrow) { return stepOrThrow; } }").some((f) => /stepOrThrow 这个名字在文件内只允许声明一次/.test(f.msg)), 'S14 L2①：catch 参数 stepOrThrow 遮蔽 → 红');
    check(s14(DEF + WL + "function g() { const { boundedStep } = x; return boundedStep; }").some((f) => /boundedStep 这个名字在文件内只允许声明一次/.test(f.msg)), 'S14 L2①：解构出 boundedStep 遮蔽 → 红');
    check(has("async function f() { await boundedStep('x', () => 1, 120001); }", /期限字面量 120001/), 'S14 L2②：期限字面量 120001（> 120000）→ 红');
    check(has("async function f() { await boundedStep('x', () => 1, 99999999); }", /期限字面量 99999999/), 'S14 L2②：期限字面量 99999999 → 红');
    check(has("async function f() { await boundedStep('x', () => 1, Infinity); }", /期限实参 Infinity 不是登记的期限常量/), 'S14 L2②：期限实参 Infinity → 红');
    check(has("async function f(limit) { await stepOrThrow('x', () => 1, limit); }", /期限实参 limit 不是登记的期限常量/), 'S14 L2②：期限实参是未登记的变量 → 红');
    check(has("async function f() { await boundedStep('x', () => 1); }", /必须带第三个实参/), 'S14 L2②：boundedStep 缺期限实参 → 红');
    check(has("async function f() { await boundedStep('x', () => 1, '5'); }", /期限字面量 '5'/), "S14 L2②：期限是字符串字面量 → 红");
    check(has("async function f() { await boundedStep('x', () => 1, -1 + 5); }", /期限实参的写法不被识别/), 'S14 L2②：期限里出现一元负号等不被识别的写法 → 红');
    const OFC = 'const openForClose = tracked.filter((t) => !t.closed).length;\n'; // 组合期限的合法声明形态（const、初值以 .length 结尾）
    check(s14(DEF + WL + OFC + "async function f() { await boundedStep('x', () => 1, 120000); await boundedStep('x', () => 1, SETUP_MS); await boundedStep('主上下文关闭', () => context.close(), openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); await stepOrThrow('x', () => 1); await stepOrThrow('x', () => 1, SETUP_MS); }").length === 0, 'S14 L2② 绿例（FB-2y-br3 MED-A 后；FB-2z-br：组合期限绑定主上下文关闭调用）：120000 / 登记常量 / 唯一原文全等且绑定登记调用的组合期限 / stepOrThrow 缺省期限 → 绿');
    // ── FB-2y-br3 MED-A：期限门是硬门，组合表达式只认唯一一处原文全等 ──
    const NOTREC = /期限实参的写法不被识别/;
    check(has("async function f() { await boundedStep('x', () => 1, CLOSE_DRAIN_MS * CLOSE_DRAIN_MS); }", NOTREC), 'S14 MED-A：CLOSE_DRAIN_MS * CLOSE_DRAIN_MS → 红（不再递归放行 *）');
    check(has("async function f() { await boundedStep('x', () => 1, SETUP_MS * 1000); }", NOTREC), 'S14 MED-A：SETUP_MS * 1000 → 红');
    check(has("async function f() { await boundedStep('x', () => 1, 40000 * 40000); }", NOTREC), 'S14 MED-A：40000 * 40000 → 红（字面量相乘越过 120000）');
    check(has("async function f() { await boundedStep('x', () => 1, SETUP_MS + SETUP_MS); }", NOTREC), 'S14 MED-A：SETUP_MS + SETUP_MS → 红（不再递归放行 +）');
    check(has("async function f(openForClose) { await boundedStep('x', () => 1, openForClose); }", /期限实参 openForClose 不是登记的期限常量/), 'S14 MED-A：裸 openForClose 作期限 → 红（没有数量变量白名单了）');
    check(has("async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5001); }", NOTREC), 'S14 MED-A：组合期限改动一个数字（5001）→ 红（必须原文全等）');
    check(has("async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS * 2 + RAW_CLOSE_MS + 5000); }", NOTREC), 'S14 MED-A：组合期限多乘一个 2 → 红');
    check(s14(DEF.replace('fn, ms = 15000)', 'fn, ms = 99999999)') + WL).some((f) => /stepOrThrow 默认参数的期限：期限字面量 99999999/.test(f.msg)), 'S14 MED-A：stepOrThrow 默认参数 ms = 99999999 → 红');
    check(s14(DEF + WL).length === 0, 'S14 MED-A 绿例：规范原文的 stepOrThrow（默认参数 ms = 15000）→ 绿');
    // ── FB-2y-br4 MED-1：stepOrThrow 定义整体钉成规范原文，体内对 ms 的任何改写 / 遮蔽都红 ──
    const SOTRED = /stepOrThrow 的定义必须与规范原文全等/;
    check(s14(DEF.replace('const r = await', 'ms *= 1000; const r = await') + WL).some((f) => SOTRED.test(f.msg)), 'S14 MED-1（N1）：stepOrThrow 体内 ms *= 1000 → 红');
    check(s14(DEF.replace('const r = await', 'ms = ms === undefined ? 99999999 : ms; const r = await') + WL).some((f) => SOTRED.test(f.msg)), 'S14 MED-1（N2）：stepOrThrow 体内 ms = ms === undefined ? 99999999 : ms → 红');
    check(s14(DEF.replace('const r = await boundedStep(phase, fn, ms);', 'const r = await (() => { const ms = 1e9; return boundedStep(phase, fn, ms); })();') + WL).some((f) => SOTRED.test(f.msg)), 'S14 MED-1（N3）：stepOrThrow 体内块级 const ms = 1e9 遮蔽 → 红');
    check(s14(DEF.replace("if (r.state !== 'done') throw r.error; ", '') + WL).some((f) => SOTRED.test(f.msg)), 'S14 MED-1：stepOrThrow 少了「不是 done 就抛」那一句 → 红');
    check(s14(DEF.replace('fn, ms = 15000)', 'fn, ms = 20000)') + WL).some((f) => SOTRED.test(f.msg)), 'S14 MED-1：默认参数从 15000 改成 20000（仍 ≤ 120000）→ 红（定义必须原文全等，不只是期限受限）');
    check(s14(DEF.replace(' return r.value;', ' /* 注释 */ return r.value;') + WL).length === 0, 'S14 br5 绿例：定义里夹注释不影响全等（比较按 token 序列，注释不是代码）');
    check(s14(DEF.replace("'done'", "'do ne'") + WL).some((f) => SOTRED.test(f.msg)), "S14 br5：字符串字面量里的空白也算——'done' 改成 'do ne' → 红（去空白比较会漏）");
    check(s14(DEF + WL + 'function g() { stepOrThrow = async (p, f) => f(); }').some((f) => /stepOrThrow 被赋值/.test(f.msg)), 'S14 J-1：stepOrThrow = async (p, f) => f()（重新赋值）→ 红');
    check(s14(DEF + WL + 'function g(f) { [boundedStep] = [f]; }').some((f) => /boundedStep 被赋值/.test(f.msg)), 'S14 J-1：[boundedStep] = [f]（解构赋值）→ 红');
    check(s14(DEF + WL + 'function g(f) { return (0, stepOrThrow = f); }').some((f) => /stepOrThrow 被赋值/.test(f.msg)), 'S14 J-1：(0, stepOrThrow = f)（逗号表达式里的赋值）→ 红');
    check(s14(DEF + WL + 'function g(o) { for (SETUP_MS in o) { void SETUP_MS; } }').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 br5 §7：for (SETUP_MS in o) → 红');
    check(scanBrowserSuite(DEF.replace('async function stepOrThrow', 'const stepOrThrow = async function') + WL, 'zz.js', { expectCombined: true }).some((f) => /stepOrThrow 必须是恰好一个 FunctionDeclaration/.test(f.msg)), 'S14 MED-1：真实套件模式下 stepOrThrow 改成 const 函数表达式（绕开定义全等门）→ 红');
    check(s14(DEF.replace('await boundedStep(phase, fn, ms)', 'await boundedStep(phase, fn, ms * ms)') + WL).some((f) => /boundedStep\( 的期限：期限实参的写法不被识别/.test(f.msg)), 'S14 MED-A：stepOrThrow 体内透传 ms * ms → 红（只许裸 ms）');
    check(s14(DEF.replace('const SETUP_MS = 15000;', 'let SETUP_MS = 15000;') + WL).some((f) => /期限常量 SETUP_MS .*const/.test(f.msg)), 'S14 MED-A：期限常量用 let 声明 → 红');
    check(s14(DEF + WL + 'function g() { SETUP_MS = 1e9; }').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 MED-A：对期限常量赋值 → 红');
    check(s14(DEF + WL + 'function g() { SETUP_MS += 1; }').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 MED-A：对期限常量复合赋值 → 红');
    check(s14(DEF.replace('const SETUP_MS = 15000;', 'let SETUP_MS = 15000;') + WL + 'function g() { SETUP_MS = 1e9; }').filter((f) => /SETUP_MS/.test(f.msg)).length >= 2, 'S14 MED-A：let 声明后再赋值 1e9 → 两处都红（非 const + 被赋值）');
    check(s14(DEF + WL + OFC.replace('const', 'let') + "async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); }").some((f) => /openForClose 必须全文件只声明一次、const/.test(f.msg)), 'S14 MED-A：openForClose 用 let 声明 → 红');
    check(s14(DEF + WL + OFC + 'function g() { const openForClose = 1e9; return openForClose; }\n' + "async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); }").some((f) => /openForClose 必须全文件只声明一次/.test(f.msg)), 'S14 MED-A：openForClose 在内层作用域重声明为 1e9（遮蔽）→ 红');
    check(s14(DEF + WL + 'const openForClose = 1e9;\n' + "async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); }").some((f) => /openForClose 必须全文件只声明一次、const、初值以 \.length 结尾/.test(f.msg)), 'S14 MED-A：openForClose = 1e9（初值不以 .length 结尾）→ 红');
    // ── FB-2y-br4 LOW-3：自增 / 数组解构赋值 / 对 openForClose 赋值 / for-of 头也算赋值 ──
    check(s14(DEF + WL + 'function g() { SETUP_MS++; }').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 LOW-3：SETUP_MS++ → 红');
    check(s14(DEF + WL + 'function g() { [SETUP_MS] = [1]; }').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 LOW-3：[SETUP_MS] = [1]（数组解构赋值）→ 红');
    check(s14(DEF + WL + '({ SETUP_MS } = { SETUP_MS: 1 });').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 LOW-3：({ SETUP_MS } = …)（对象解构赋值）→ 红');
    check(s14(DEF + WL + 'function g() { for (SETUP_MS of [1]) { void SETUP_MS; } }').some((f) => /SETUP_MS 被赋值/.test(f.msg)), 'S14 LOW-3：for (SETUP_MS of …) → 红');
    check(s14(DEF + WL + OFC + 'function g() { openForClose = 1e9; }\n' + "async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); }").some((f) => /openForClose 被赋值/.test(f.msg)), 'S14 LOW-3：openForClose = 1e9（对 openForClose 赋值）→ 红');
    check(s14(DEF + WL + OFC + "async function f() { await boundedStep('x', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); await boundedStep('y', () => 1, openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000); }").some((f) => /组合期限 .*至多出现 1 次，实际 2 次/.test(f.msg)), 'S14 MED-A：组合期限在文件里出现 2 次 → 红');
    check(scanBrowserSuite(DEF + WL + OFC + "async function f() { await boundedStep('x', () => 1, SETUP_MS); }", 'zz.js', { expectCombined: true }).some((f) => /组合期限 .*恰好出现 1 次，实际 0 次/.test(f.msg)), 'S14 MED-A：真实套件模式下组合期限消失（0 次）→ 红');
    check(s14(DEF.replace('SETUP_MS = 15000', 'SETUP_MS = 900000') + WL).some((f) => /期限常量 SETUP_MS/.test(f.msg)), 'S14 L2②：登记的期限常量被改成 900000（> 120000）→ 红');
    check(s14(DEF.replace(' const SHOT_MS = 10000;', '') + WL).some((f) => /期限常量 SHOT_MS/.test(f.msg)), 'S14 L2②：登记的期限常量 SHOT_MS 不再声明 → 红');
    check(s14(DEF + WL + 'function g() { const SETTLE_MS = 1; return SETTLE_MS; }').some((f) => /期限常量 SETTLE_MS/.test(f.msg)), 'S14 L2②：期限常量在内层被同名重新声明（声明 2 次）→ 红');
    check(has('async function f() { await browser.newContext({}); }', /browser\.newContext\(/), 'S14（L9）：裸 await browser.newContext( → 红');
    check(has('async function f() { await context.newPage(); }', /context\.newPage\(/), 'S14（L9）：裸 await context.newPage( → 红');
    check(has('async function f() { await context.addInitScript(() => 1); }', /context\.addInitScript\(/), 'S14（L9）：裸 await context.addInitScript( → 红');
    check(s14(DEF + WL + "async function f() { await stepOrThrow('x', () => browser.newContext({}), SETUP_MS); await stepOrThrow('y', () => context.newPage(), SETUP_MS); await boundedStep('z', () => context.addInitScript(() => 1), SETUP_MS); }").length === 0, 'S14（L9）绿例：newContext / newPage / addInitScript 在 stepOrThrow / boundedStep 回调里 → 绿');
    // ── FB-2z-br（Q18-2 = (s1)，codex 344 H1 / H2 / M1 / M2）：按语法位置的硬门 ──
    const any = (code, re) => s14(DEF + WL + code).some((f) => re.test(f.msg));
    const clean = (code) => s14(DEF + WL + code).length === 0;
    // 344 H1：展开实参、实参个数、第二实参形态
    check(any('async function f(phase, fn) { await stepOrThrow(phase, ...[fn, 99999999]); }', /stepOrThrow\( 的实参里有展开/), 'S14 344 H1 反例：stepOrThrow(phase, ...[fn, 99999999]) → 红（展开实参，语法树上只有两项却在运行时传入超长期限）');
    check(any("async function f() { await boundedStep('x', ...[() => 1, 1000]); }", /boundedStep\( 的实参里有展开/), 'S14：boundedStep 的实参里有展开 → 红');
    check(any("async function f(args) { await boundedStep(...args); }", /boundedStep\( 的实参里有展开/), 'S14：boundedStep(...args) → 红');
    check(any("async function f() { await boundedStep('x', () => 1, SETUP_MS, 5); }", /boundedStep\( 的实参个数必须是 恰好 3 个/), 'S14：boundedStep 带 4 个实参 → 红');
    check(any("async function f() { await stepOrThrow('x'); }", /stepOrThrow\( 的实参个数必须是 2 或 3 个/), 'S14：stepOrThrow 只有 1 个实参 → 红');
    check(any("async function f() { await stepOrThrow('x', () => 1, SETUP_MS, 5); }", /stepOrThrow\( 的实参个数必须是 2 或 3 个/), 'S14：stepOrThrow 带 4 个实参 → 红');
    check(any("async function f(fn) { await stepOrThrow('x', fn, SETUP_MS); }", /第二个实参必须是函数字面量/), 'S14：stepOrThrow 的第二实参是变量 → 红（回调内容无法扫描）');
    check(any("async function f() { await boundedStep('x', makeFn(), SETUP_MS); }", /第二个实参必须是函数字面量/), 'S14：boundedStep 的第二实参是调用结果 → 红');
    check(clean("async function f() { await boundedStep('x', function () { return 1; }, SETUP_MS); await stepOrThrow('y', async function () { return 2; }); }"), 'S14 绿例：第二实参是 function 表达式 → 绿；stepOrThrow 缺省期限 → 绿');
    // 344 H2：位置规则
    check(any("async function f() { let pending; await boundedStep('关闭', () => { pending = page.close(); }, RAW_CLOSE_MS); await pending; }", /page\.close\( 在 boundedStep 回调里，但位置不合规（父节点 AssignmentExpression）/), 'S14 344 H2 反例：回调里 pending = page.close()，回调外 await pending → 红（赋值）');
    check(any("async function f() { await boundedStep('x', () => Promise.all([page.close(), ctx.close()]), SETUP_MS); }", /位置不合规（父节点 ArrayExpression）/), 'S14 位置规则：数组元素 → 红');
    check(any("async function f() { await boundedStep('x', () => wrap(page.close()), SETUP_MS); }", /位置不合规（父节点 CallExpression）/), 'S14 位置规则：作为别的调用的实参 → 红');
    check(any("async function f() { await boundedStep('x', async () => { const p = page.close(); return p; }, SETUP_MS); }", /位置不合规（父节点 VariableDeclarator）/), 'S14 位置规则：变量初值 → 红');
    check(any("async function f() { await boundedStep('x', async () => { page.close(); }, SETUP_MS); }", /位置不合规（父节点 ExpressionStatement）/), 'S14 位置规则：不带 await 的表达式语句 → 红');
    check(any("async function f() { await boundedStep('x', () => (ok ? page.close() : ctx.close()), SETUP_MS); }", /位置不合规（父节点 ConditionalExpression）/), 'S14 位置规则：条件表达式的两个分支 → 红');
    check(any("async function f() { await boundedStep('x', () => ok && page.close(), SETUP_MS); }", /位置不合规（父节点 LogicalExpression）/), 'S14 位置规则：逻辑表达式 → 红');
    check(any("async function f() { await boundedStep('x', () => page.close().catch(() => 1), SETUP_MS); }", /位置不合规（父节点 MemberExpression）/), 'S14 位置规则：后接 .catch( 的成员访问 → 红（先改成 await 再处理）');
    check(clean("async function f() { await boundedStep('x', () => page.close(), SETUP_MS); }"), 'S14 位置规则绿例：箭头函数表达式体');
    check(clean("async function f() { await boundedStep('x', async () => { return await page.close(); }, SETUP_MS); }"), 'S14 位置规则绿例：return await');
    check(clean("async function f() { await boundedStep('x', async () => { return page.close(); }, SETUP_MS); }"), 'S14 位置规则绿例：return 直接返回');
    check(clean("async function f() { await boundedStep('x', async () => { let r; r = await page.close(); return r; }, SETUP_MS); }"), 'S14 位置规则绿例：x = await page.close()（await 在回调内）');
    check(clean("async function f() { await boundedStep('x', async () => { const r = await page.close(); void r; }, SETUP_MS); }"), 'S14 位置规则绿例：const r = await page.close()');
    // 344 H2：嵌套函数继承规则
    check(any("async function f() { let h; await boundedStep('x', async () => { h = async () => { await page.close(); }; }, SETUP_MS); await h(); }", /page\.close\( 在 boundedStep 回调之外/), 'S14 嵌套函数：回调里把定义赋给外层变量、回调外调用 → 红（赋值不继承「已限时」，里面的调用按回调外裸调用扫）');
    check(any("async function f(xs) { await boundedStep('x', async () => { xs.map(async (t) => { await t.page.close(); }); }, SETUP_MS); }", /page\.close\( 在 boundedStep 回调之外/), 'S14 嵌套函数：xs.map(…) 结果被丢弃（既不 await 也不 return）→ 红');
    check(any("async function f(xs) { await boundedStep('x', async () => { const ps = xs.map(async (t) => { await t.page.close(); }); void ps; }, SETUP_MS); }", /page\.close\( 在 boundedStep 回调之外/), 'S14 嵌套函数：xs.map(…) 结果存进变量 → 红');
    check(any("async function f() { await boundedStep('x', async () => { async function inner() { await page.close(); } void inner; }, SETUP_MS); }", /page\.close\( 在 boundedStep 回调之外/), 'S14 嵌套函数：回调里的 function 声明（可被回调外引用）→ 红');
    check(clean("async function f(xs) { await boundedStep('x', async () => { await Promise.all(xs.map(async (t) => { await t.page.close(); })); }, SETUP_MS); }"), 'S14 嵌套函数绿例：await Promise.all(xs.map(async (t) => …))');
    check(clean("async function f(xs) { await boundedStep('x', async () => { return await Promise.all(xs.map((t) => t.page.close())); }, SETUP_MS); }"), 'S14 嵌套函数绿例：return await Promise.all(xs.map((t) => t.page.close()))（箭头表达式体）');
    check(clean("async function f(xs) { await boundedStep('x', () => Promise.all(xs.map((t) => t.page.close())), SETUP_MS); }"), 'S14 嵌套函数绿例：boundedStep 回调本身是表达式体，里面 Promise.all(xs.map(…))');
    // FB-2z-br2（MED-1，预筛 P1 / P2 / P3 / P6 / P7 / P8）：继承只认「调用实参」位置、被调者限 Promise.all( 与 .map(；预期文字取自上面几条的同一句
    const OUT = /page\.close\( 在 boundedStep 回调之外/;
    check(any("async function f(xs) { await boundedStep('x', async () => { await xs.forEach(async (t) => { await t.page.close(); }); }, SETUP_MS); }", /t\.page\.close\( 在 boundedStep 回调之外|page\.close\( 在 boundedStep 回调之外/), 'S14 MED-1 P1：await xs.forEach(async (t) => …)（forEach 不返回 Promise，回调没人等）→ 红');
    check(any("async function f(xs) { await boundedStep('x', () => xs.forEach((t) => t.page.close()), SETUP_MS); }", OUT), 'S14 MED-1 P2：表达式体 xs.forEach((t) => t.page.close()) → 红');
    check(any("async function f() { await boundedStep('x', async () => { await setTimeout(() => page.close(), 0); }, SETUP_MS); }", OUT), 'S14 MED-1 P3：await setTimeout(() => page.close(), 0)（被调者位置之外的实参不认）→ 红');
    check(any("async function f() { await boundedStep('x', async () => { await (async () => { await page.close(); })().catch(() => {}); }, SETUP_MS); }", OUT), 'S14 MED-1 P6：IIFE 后接 .catch(() => {})（被调者位置 + 成员访问不认）→ 红');
    check(any("async function f() { await boundedStep('x', async () => { await Promise.allSettled([(async () => page.close())()]); }, SETUP_MS); }", OUT), 'S14 MED-1 P7：Promise.allSettled([IIFE])（被调者不是 Promise.all / .map）→ 红');
    check(any("async function f() { await boundedStep('x', async () => { await Promise.race([(async () => { await page.close(); })(), Promise.resolve()]); }, SETUP_MS); }", OUT), 'S14 MED-1 P8：Promise.race([IIFE, …])（race 丢掉输家，回调没人等）→ 红');
    check(any("async function f(xs) { await boundedStep('x', async () => { await xs.map(async (t) => { await t.page.close(); }); }, SETUP_MS); }", /page\.close\( 在 boundedStep 回调之外/), 'S14 MED-1：await xs.map(…) 不套 Promise.all（等的是数组不是 Promise）→ 红');
    check(any("async function f(xs) { await boundedStep('x', async () => { return [async () => { await page.close(); }]; }, SETUP_MS); }", OUT), 'S14 MED-1：return 一个装着函数的数组（没人调用）→ 红');
    check(any("async function f(xs) { await boundedStep('x', async () => { await Promise.all([async () => { await page.close(); }]); }, SETUP_MS); }", OUT), 'S14 MED-1：Promise.all([函数]) 数组里直接放函数（不是 .map 结果、没人调用）→ 红');
    check(any("async function f(xs) { await boundedStep('x', async () => { await Promise.all(xs.map(async (t) => { await t.page.close(); })).catch(() => {}); }, SETUP_MS); }", OUT), 'S14 MED-1：Promise.all(…).catch(…) 成员访问吞掉拒绝 → 红（不再认成员访问）');
    // FB-2z-br3（MED-1，预筛 de4ad444）：Promise.all 只认「map 结果是唯一实参」；数组中转 / 非唯一实参里的内层 Promise 没人等
    const OUT2 = /unrouteAll\( 在 boundedStep 回调之外/;
    check(any("async function f(t) { await boundedStep('x', async () => { await Promise.all([[t].map(async (x) => { await x.page.unrouteAll({ behavior: 'wait' }); })]); }, SETUP_MS); }", OUT2), 'S14 br3 MED-1 ①：await Promise.all([[t].map(…)])（数组包一层）→ 红');
    check(any("async function f(t) { await boundedStep('x', async () => { await Promise.all([Promise.resolve(), [t].map(async (x) => { await x.page.unrouteAll({ behavior: 'wait' }); })]); }, SETUP_MS); }", OUT2), 'S14 br3 MED-1 ②：await Promise.all([Promise.resolve(), [t].map(…)])（数组里并列）→ 红');
    check(any("async function f(t) { await boundedStep('x', async () => { await Promise.all([], [t].map(async (x) => { await x.page.unrouteAll({ behavior: 'wait' }); })); }, SETUP_MS); }", OUT2), 'S14 br3 MED-1 ③：await Promise.all([], [t].map(…))（map 结果是第二实参）→ 红');
    check(clean("async function f(t) { await boundedStep('x', async () => { await Promise.all([t].map(async (x) => { await x.page.unrouteAll({ behavior: 'wait' }); })); }, SETUP_MS); }"), 'S14 br3 MED-1 绿例：await Promise.all([t].map(…))（唯一实参）');
    // FB-2z-br2（MED-2，预筛 P4 / P5 / P9）：boundedStep / stepOrThrow 调用自身的位置规则
    const POS = /调用的位置不合规/;
    check(any("async function f() { boundedStep('x', () => page.close(), SETUP_MS); }", POS), 'S14 MED-2 P4：boundedStep 不带 await 的语句 → 红（没人等它）');
    check(any("async function f() { let closed; closed = boundedStep('主上下文关闭', () => context.close(), SETUP_MS); }", POS), 'S14 MED-2 P5：closed = boundedStep(…)（赋值、没有 await）→ 红');
    check(any("async function f() { stepOrThrow('x', () => page.unroute('a')); }", POS), 'S14 MED-2 P9：stepOrThrow 不带 await 的语句 → 红');
    check(any("async function f() { const p = boundedStep('x', () => page.close(), SETUP_MS); await p; }", POS), 'S14 MED-2：const p = boundedStep(…); await p（变量初值）→ 红');
    check(any("async function f() { await Promise.all([boundedStep('x', () => page.close(), SETUP_MS)]); }", POS), 'S14 MED-2：boundedStep 放进数组 → 红');
    check(clean("async function f() { return boundedStep('x', () => page.close(), SETUP_MS); }"), 'S14 MED-2 绿例：return boundedStep(…)');
    check(clean("async function f() { const g = () => boundedStep('x', () => page.close(), SETUP_MS); return g; }"), 'S14 MED-2 绿例：箭头函数表达式体 boundedStep(…)');
    check(clean("async function f() { const r = await boundedStep('x', () => page.close(), SETUP_MS); void r; }"), 'S14 MED-2 绿例：const r = await boundedStep(…)');
    // 344 M1：白名单标记只认真实注释；核实参形态；多余标记判红
    const WLS = 'function sql() { return new Promise((resolve) => { db.all(1, [], (err) => db.close((e) => resolve())); }); }\n';
    check(s14(DEF + WLS.replace('}); }', "}); const s = 'S14-allow: 伪标记'; }")).some((f) => /白名单条目.*实际 0 次/.test(f.msg)), "S14 344 M1：字符串里的 'S14-allow:' 伪标记不算（白名单那一条没有真实注释标记 → 红）");
    check(any('/* S14-allow: 独立一行的多余标记 */\n', /多余的 S14-allow 标记注释/), 'S14 344 M1：独立的多余标记注释 → 红');
    check(any("async function f() { await boundedStep('x', () => page.close() /* S14-allow: 想蒙混 */, SETUP_MS); }", /多余的 S14-allow 标记注释/), 'S14 344 M1：合规调用上带多余标记 → 红');
    check(s14(DEF + WL.replace('db.close((e) => resolve())', 'db.close()')).some((f) => /实参形态不是「恰好一个函数字面量」/.test(f.msg)), 'S14 344 M1：白名单那一条缺回调（db.close() 无实参，带着标记）→ 红');
    check(s14(DEF + WL.replace('/* S14-allow: ok */', '/* S14-allow: a */ /* S14-allow: b */')).some((f) => /白名单条目|多余的 S14-allow/.test(f.msg)), 'S14 344 M1：同一调用上两个标记（多出一个）→ 红');
    // 344 M2：组合期限绑定登记的主上下文关闭调用
    const OFCX = 'const openForClose = tracked.filter((t) => !t.closed).length;\n';
    const COMB = 'openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000';
    const BIND = /组合期限 .* 只能用在登记的主上下文关闭调用上/;
    check(s14(DEF + WL + OFCX + `async function f() { await boundedStep('主上下文关闭', () => context.close(), ${COMB}); }`).length === 0, 'S14 344 M2 绿例：boundedStep(\'主上下文关闭\', () => context.close(), 组合期限)');
    check(s14(DEF + WL + OFCX + `async function f() { await boundedStep('主上下文关闭', () => context.close(), RAW_CLOSE_MS); await boundedStep('截图', () => page.screenshot({}), ${COMB}); }`).some((f) => BIND.test(f.msg)), 'S14 344 M2：主上下文关闭改成固定期限、公式挪到截图调用（计数仍为 1）→ 红');
    check(s14(DEF + WL + OFCX + `async function f() { await boundedStep('主上下文关闭', () => page.close(), ${COMB}); }`).some((f) => BIND.test(f.msg)), 'S14 344 M2：阶段名对、回调不是 () => context.close() → 红');
    check(s14(DEF + WL + OFCX + `async function f() { await boundedStep('别的阶段', () => context.close(), ${COMB}); }`).some((f) => BIND.test(f.msg)), 'S14 344 M2：回调对、阶段名不是「主上下文关闭」→ 红');
    check(s14(DEF + WL + OFCX + `async function f() { await stepOrThrow('主上下文关闭', () => context.close(), ${COMB}); }`).some((f) => BIND.test(f.msg)), 'S14 344 M2：包装函数换成 stepOrThrow → 红');
    check(s14(DEF + WL + OFCX + `async function f() { await boundedStep('主上下文关闭', () => { void 0; return context.close(); }, ${COMB}); }`).some((f) => BIND.test(f.msg)), 'S14 344 M2：回调体多了一句 → 红（回调须与登记原文全等）');
    {
      const realLf = real.replace(/\r\n/g, '\n');
      const noRace = realLf.replace('return await Promise.race([work, timeout]);', 'return await work;');
      check(noRace !== realLf && scanBrowserSuite(noRace, 'lib/sysbuild-browser-suite.js').some((f) => /Promise\.race 无/.test(f.msg)), 'S14 MED-1 真实文件对照：真实套件里的 boundedStep 去掉 Promise.race 竞速 → 判红');
      const hugeConst = realLf.replace('const SETTLE_MS = 10000;', 'const SETTLE_MS = 99999999;');
      check(hugeConst !== realLf && scanBrowserSuite(hugeConst, 'lib/sysbuild-browser-suite.js').some((f) => /期限常量 SETTLE_MS/.test(f.msg)), 'S14 L2② 真实文件对照：把 SETTLE_MS 改成 99999999 → 判红');
      const shadow = realLf.replace('async function stepOrThrow(phase, fn, ms = 15000) {', 'async function stepOrThrow(phase, fn, ms = 15000, boundedStep = 0) {');
      check(shadow !== realLf && scanBrowserSuite(shadow, 'lib/sysbuild-browser-suite.js').some((f) => /boundedStep 这个名字在文件内只允许声明一次/.test(f.msg)), 'S14 L2① 真实文件对照：给 stepOrThrow 加一个同名参数 boundedStep → 判红');
      const bareNewCtx = realLf.replace('const bundled = fs.existsSync(chromium.executablePath());', 'const bundled = fs.existsSync(chromium.executablePath());\n    void browser.newContext;\n    await browser.newContext({});');
      check(bareNewCtx !== realLf && scanBrowserSuite(bareNewCtx, 'lib/sysbuild-browser-suite.js').some((f) => /browser\.newContext\(/.test(f.msg)), 'S14（L9）真实文件对照：在真实套件里加一行裸 await browser.newContext( → 判红');
    }
    {
      // FB-2y-br3 MED-A 真实文件对照（预筛在真实套件上实测过的绿漏洞，现在都必须红）
      const realLf = real.replace(/\r\n/g, '\n');
      const mut = (from, to, re, label) => { const m = realLf.replace(from, to); check(m !== realLf && scanBrowserSuite(m, 'lib/sysbuild-browser-suite.js', { expectCombined: true }).some((f) => re.test(f.msg)), `S14 MED-A 真实文件对照：${label} → 判红`); };
      mut('openForClose * CLOSE_DRAIN_MS + RAW_CLOSE_MS + 5000);', 'openForClose * CLOSE_DRAIN_MS * CLOSE_DRAIN_MS + 5000);', /期限实参的写法不被识别/, '主上下文关闭期限改成 openForClose * CLOSE_DRAIN_MS * CLOSE_DRAIN_MS + 5000');
      mut('const SETUP_MS = 15000;', 'const SETUP_MS = 15000;\nconst zzLimit = SETUP_MS * 1000;\nvoid boundedStep("zz", () => 1, SETUP_MS * 1000);', /期限实参的写法不被识别/, '追加 boundedStep(…, SETUP_MS * 1000)');
      mut('const SETUP_MS = 15000;', 'const SETUP_MS = 15000;\nvoid boundedStep("zz", () => 1, CLOSE_DRAIN_MS * CLOSE_DRAIN_MS);', /期限实参的写法不被识别/, '追加 boundedStep(…, CLOSE_DRAIN_MS * CLOSE_DRAIN_MS)');
      mut('async function stepOrThrow(phase, fn, ms = 15000) {', 'async function stepOrThrow(phase, fn, ms = 99999999) {', /stepOrThrow 默认参数的期限/, 'stepOrThrow 默认参数改成 99999999');
      mut('const SETUP_MS = 15000;', 'let SETUP_MS = 15000;', /期限常量 SETUP_MS .*const/, '期限常量 SETUP_MS 改用 let 声明');
      mut('const SETUP_MS = 15000;', 'const SETUP_MS = 15000;\nfunction zzAssign() { SETUP_MS = 1e9; }', /SETUP_MS 被赋值/, '追加对 SETUP_MS 的赋值');
      mut('const openForClose = caseTracked.filter((t) => t.context === context && !t.page.isClosed()).length;', 'const openForClose = 1e9;', /openForClose 必须全文件只声明一次、const、初值全等当前原文/, 'openForClose 改成 1e9');
      mut('const openForClose = caseTracked.filter((t) => t.context === context && !t.page.isClosed()).length;', 'const openForClose = Array(1e6).length;', /openForClose 必须全文件只声明一次、const、初值全等当前原文/, 'openForClose 改成 Array(1e6).length（以 .length 结尾也不行）');
      // FB-2y-br5 J-2：boundedStep 定义钉成规范原文（真实文件副本）
      const BSRED = /boundedStep 的定义必须与规范原文全等/;
      mut('    const leave = enterPhase(phase);\n    let timer;', '    const leave = enterPhase(phase);\n    if (ms > 20000) ms = 1e9;\n    let timer;', BSRED, 'A5 boundedStep 体内加 if (ms > 20000) ms = 1e9');
      mut('    const leave = enterPhase(phase);\n    let timer;', '    const leave = enterPhase(phase);\n    const setTimeout = () => 0;\n    let timer;', BSRED, 'A6 boundedStep 体内 const setTimeout = () => 0（遮蔽计时器）');
      mut("raw: undefined }), ms); });\n        const work", "raw: undefined }), ms * 1000); });\n        const work", BSRED, 'A7 boundedStep 里 setTimeout(…, ms * 1000)');
      mut('    const leave = enterPhase(phase);\n    let timer;', '    const leave = enterPhase(phase);\n    ms = ms * 1000;\n    let timer;', BSRED, 'N5 boundedStep 体内 ms = ms * 1000');
      mut('async function stepOrThrow(phase, fn, ms = 15000) {', 'const stepOrThrow = async function (phase, fn, ms = 15000) {', /stepOrThrow 必须是恰好一个 FunctionDeclaration/, '§7 stepOrThrow 改成 const stepOrThrow = async function(（绕开定义全等门）');
      mut("if (r.state !== 'done') throw r.error;", "if (r.state !== 'do ne') throw r.error;", /stepOrThrow 的定义必须与规范原文全等/, "stepOrThrow 里 'done' 改成 'do ne'（字符串里的空白）");
      mut('async function stepOrThrow(phase, fn, ms = 15000) {', 'stepOrThrow = async (p, f) => f();\nasync function stepOrThrow(phase, fn, ms = 15000) {', /stepOrThrow 被赋值/, 'J-1 真实文件里追加 stepOrThrow = async (p, f) => f()');
      mut('const r = await boundedStep(phase, fn, ms);\n', 'ms = ms === undefined ? 99999999 : ms;\n    const r = await boundedStep(phase, fn, ms);\n', /stepOrThrow 的定义必须与规范原文全等/, 'stepOrThrow 体内加 ms = ms === undefined ? 99999999 : ms');
      mut('const r = await boundedStep(phase, fn, ms);\n', 'ms *= 1000;\n    const r = await boundedStep(phase, fn, ms);\n', /stepOrThrow 的定义必须与规范原文全等/, 'stepOrThrow 体内加 ms *= 1000');
      // FB-2z-br（Q18-2 = (s1)）真实文件对照：344 的两个反例与位置规则 / 展开 / 嵌套函数 / 标记 / 组合期限绑定，各一条（期望文字手写）
      mut("page = await stepOrThrow('准备：新建页面', () => context.newPage(), SETUP_MS);", "page = await stepOrThrow('准备：新建页面', ...[() => context.newPage(), 99999999]);", /stepOrThrow\( 的实参里有展开/, '344 H1 反例：stepOrThrow(phase, ...[fn, 99999999])（展开实参传入超长期限）');
      mut("await stepOrThrow('用例内解除路由 projects', () => page.unroute('**/api/sysbuild/projects'));", "let zzPending; await boundedStep('用例内解除路由 projects', () => { zzPending = page.unroute('**/api/sysbuild/projects'); }, RAW_CLOSE_MS); await zzPending;", /位置不合规（父节点 AssignmentExpression）/, '344 H2 反例：回调里 pending = page.unroute(…)、回调外 await pending');
      mut('return await browser.close(); }, BROWSER_CLOSE_MS);', 'return Promise.all([browser.close()]); }, BROWSER_CLOSE_MS);', /位置不合规（父节点 ArrayExpression）/, '位置规则：关闭浏览器的调用放进数组');
      mut('return await browser.close(); }, BROWSER_CLOSE_MS);', 'const zzHelper = async () => { await browser.close(); }; void zzHelper; return 1; }, BROWSER_CLOSE_MS);', /browser\.close\( 在 boundedStep 回调之外/, '嵌套函数：回调里把调用 close 的函数赋给变量（不继承已限时）');
      mut("boundedStep('主上下文关闭', () => context.close(),", "boundedStep('主上下文关闭X', () => context.close(),", /组合期限 .* 只能用在登记的主上下文关闭调用上/, '344 M2：主上下文关闭的阶段名改动（组合期限绑定不符）');
      mut("boundedStep('主上下文关闭', () => context.close(),", "boundedStep('主上下文关闭', () => { void 0; return context.close(); },", /组合期限 .* 只能用在登记的主上下文关闭调用上/, '344 M2：主上下文关闭的回调体多一句（绑定不符）');
      mut('const SETUP_MS = 15000;', 'const SETUP_MS = 15000; /* S14-allow: 多余的独立标记 */', /多余的 S14-allow 标记注释/, '344 M1：套件里多一个独立的 S14-allow 标记注释');
      mut(' /* S14-allow: sqlite3 的回调式 db.close，不是 Playwright，没有 await */', ' /* 标记被换成别的注释 */', /白名单条目.*实际 0 次/, '344 M1：白名单那一条的标记注释被换掉（只在字符串里留伪标记也不算，见下一条）');
      // FB-2z-br2：MED-2 删主上下文关闭那一行的 await；MED-1 两个登记的替换口各改一处写法
      mut("try { closed = await boundedStep('主上下文关闭',", "try { closed = boundedStep('主上下文关闭',", /boundedStep\( 调用的位置不合规（父节点 AssignmentExpression）/, 'MED-2：主上下文关闭那一行删掉 await（boundedStep 没人等）');
      mut('options.closeBrowserWrap(() => browser.close())', 'options.closeBrowserWrap(() => { return browser.close(); })', /browser\.close\( 在 boundedStep 回调之外/, 'MED-1：替换口 closeBrowserWrap 的写法与登记原文不一致（不再继承已限时）');
      mut('options.newContextWrap(() => browser.newContext(', 'options.newContextWrap2(() => browser.newContext(', /browser\.newContext\( 在 boundedStep 回调之外/, 'MED-1：替换口 newContextWrap 改名（登记原文不符）');
    }
    check(s14(DEF.replace('await boundedStep(phase, fn, ms)', 'await fn()') + WL).some((f) => /stepOrThrow 若存在/.test(f.msg)), 'S14：stepOrThrow 的函数体里不再调用 boundedStep（成了不限时的壳）→ 红');
    check(s14(DEF + WL + 'const x = ;').length === 1 && /无法解析/.test(s14(DEF + WL + 'const x = ;')[0].msg), 'S14：文件无法解析 → 红（无法确认没有裸等待）');
    check(s14(DEF + WL + "const rawClose = page.close.bind(page);\npage.close = async () => 1;\nconst ref = () => page.close;\n").length === 0, 'S14：只取方法引用（.bind / 赋值 / 成员读取）不算调用 → 绿（登记的残余：先取引用再调用不在扫描面内）');
  }

  // S15（FB-2z-br，用户 Q18-1 = (b)）：证据来源清单 / passed 唯一写入 / pageFor 载体登记。合成源码用合成登记表（期望值手写）+ 真实文件基线 + 真实文件副本上的变异
  {
    const ARR = "[ { name: 'a', read: () => [], take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]";
    const SYNREG = {
      sourcesKey: s14TokKey(ARR), readFlatKey: s14TokKey('(source) => source.read()'), takeFlatKey: s14TokKey('(source) => source.take()'), caseEvidenceKey: s14TokKey('evidenceSources.flatMap((source) => source.read())'), condText: '!bodyFailed && caseEvidence.length === 0', condKey: s14TokKey('!bodyFailed && caseEvidence.length === 0'),
      takers: { takeClose: s14TokKey('() => 1'), takePageErrors: s14TokKey('() => 2') }, pushFns: ['pageFor'], pushReceivers: ['errors', 't.closeFailures', 'myTracked'],
    };
    const PAGEFOR = "function pageFor() { errors.push(1); t.closeFailures.push(2); myTracked.push(3); page.on('x', () => { errors.push(4); }); }\n";
    const RUN = (arr, body, passedBlock) => `${PAGEFOR}async function run() { let passed = 0; let bodyFailed = false; try { await task(page); } catch (e) { bodyFailed = true; } const takeClose = () => 1; const takePageErrors = () => 2; const evidenceSources = ${arr}; const caseEvidence = evidenceSources.flatMap((source) => source.read()); ${body || ''} ${passedBlock === undefined ? 'if (!bodyFailed && caseEvidence.length === 0) { passed += 1; }' : passedBlock} const rep = evidenceSources.flatMap((source) => source.read()); const fresh = evidenceSources.flatMap((source) => source.take()); failures.push(rep, fresh); }\n`;
    const s15 = (code) => scanEvidenceGate(code, 'zz-suite.js', SYNREG);
    const hasS15 = (code, re) => { const r = s15(code); return r.length >= 1 && r.every((f) => f.rule === 'S15') && r.some((f) => re.test(f.msg)); };
    check(s15(RUN(ARR)).length === 0, 'S15 绿例：清单与登记原文全等、passed += 1 恰一处且条件全等、pageFor 只往登记的载体 push（含嵌套箭头里的 errors.push）、run 里别的 push（failures.push）不受限');
    check(hasS15(RUN("[ { name: 'a', read: () => [], take: () => takeClose() } ]"), /证据来源清单的内容必须与登记原文全等/), 'S15 ①：清单少一项 → 红');
    check(hasS15(RUN("[ { name: 'a', read: () => [], take: () => takeClose() }, { name: 'c', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /证据来源清单的内容必须与登记原文全等/), 'S15 ①：清单里一项改名 → 红');
    check(hasS15(RUN("[ { name: 'a', read: () => [], take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => [] } ]"), /证据来源清单的内容必须与登记原文全等/), 'S15 ①：清单里一项的取数函数改成永远返回空 → 红');
    check(hasS15(RUN(ARR).replace('const evidenceSources', 'const evidenceSourcesX').replace('evidenceSources.flatMap', 'evidenceSourcesX.flatMap'), /evidenceSources 必须恰好声明一次/), 'S15 ①：清单变量被改名（原名不再声明）→ 红');
    check(hasS15(RUN(ARR, 'evidenceSources.push({ name: "z", take: () => [] });'), /evidenceSources 声明之后必须恰好被引用 3 次/), 'S15 ①⑥：声明之后 evidenceSources.push(…) → 红');
    check(hasS15(RUN(ARR, 'const alias = evidenceSources; alias.length = 0;'), /evidenceSources 声明之后必须恰好被引用 3 次/), 'S15 ①⑥：给清单起别名再清空 → 红');
    check(hasS15(RUN(ARR).replace('const caseEvidence = evidenceSources.flatMap((source) => source.read());', 'const caseEvidence = [];'), /caseEvidence 必须恰好声明一次/), 'S15 ①：caseEvidence 不再由清单合成（改成空数组）→ 红');
    // FB-2z-br2（MED-3）：判定读 read、不读 take；read 不得推进游标；caseEvidence 只许 .length === 0 一处引用
    check(hasS15(RUN(ARR).replace('const caseEvidence = evidenceSources.flatMap((source) => source.read());', 'const caseEvidence = evidenceSources.flatMap((source) => source.take());'), /caseEvidence 必须恰好声明一次.*判定读 read/), 'S15 ⑥：判定改读 take（游标语义，被早取的证据读不到）→ 红');
    check(hasS15(RUN(ARR, 'caseEvidence.length = 0;'), /caseEvidence 声明之后只许被引用一次/), 'S15 ⑦：caseEvidence.length = 0 → 红');
    check(hasS15(RUN(ARR, 'const msg = caseEvidence.join(1);'), /caseEvidence 声明之后只许被引用一次/), 'S15 ⑦：拿 caseEvidence 拼报告文字（多一处引用）→ 红');
    check(hasS15(RUN(ARR, 'const ce2 = caseEvidence;'), /caseEvidence 声明之后只许被引用一次/), 'S15 ⑦：给 caseEvidence 起别名 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 1) { passed += 1; }'), /caseEvidence 声明之后只许被引用一次/), 'S15 ⑦：唯一引用的形态被改成 === 1 → 红');
    check(hasS15(RUN("[ { name: 'a', take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /每一项都必须有 read 函数/), 'S15 ⑤：清单里某一项没有 read → 红');
    check(hasS15(RUN("[ { name: 'a', read: () => takeClose(), take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /read 函数体不得推进游标.*引用了 takeClose/), 'S15 ⑤：read 里调用 take* → 红（判定读到的是「只剩新增」）');
    check(hasS15(RUN("[ { name: 'a', read: () => { pageErrorCursor = errors.length; return []; }, take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /read 函数体不得推进游标.*有赋值 \/ 自增自减/), 'S15 ⑤：read 里推进游标（赋值）→ 红');
    check(hasS15(RUN("[ { name: 'a', read: () => { t.reportedClose += 1; return []; }, take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /read 函数体不得推进游标.*引用了 \.reportedClose/), 'S15 ⑤：read 里改 reported* 游标 → 红');
    check(hasS15(RUN("[ { name: 'a', read: () => { t.reportedInflight.add(p); return []; }, take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /read 函数体不得推进游标.*(调用了 \.add\(|引用了 \.reportedInflight)/), 'S15 ⑤：read 里 reportedInflight.add( → 红');
    check(hasS15(RUN("[ { name: 'a', read: () => { errors.length = 0; return []; }, take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /read 函数体不得推进游标.*有赋值/), 'S15 ⑤：read 里清空证据载体（errors.length = 0）→ 红');
    check(hasS15(RUN("[ { name: 'a', read: () => unrouteFailures.splice(0), take: () => takeClose() }, { name: 'b', read: () => errors.slice(errorsBefore), take: () => takePageErrors() } ]"), /read 函数体不得推进游标.*调用了 \.splice\(/), 'S15 ⑤：read 里 splice 证据载体 → 红');
    check(hasS15(RUN(ARR).replace('const takeClose = () => 1;', 'const takeClose = () => 0;'), /takeClose 的定义必须与登记原文全等/), 'S15 ②：取数游标 takeClose 的定义被改 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { passed += 1; passed += 1; }'), /passed 的写入必须恰好 1 处/), 'S15 ③：passed += 1 出现两处 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { passed += 1; }\n if (x) { passed += 1; }'), /passed 的写入必须恰好 1 处/), 'S15 ③：另一个 if 里再有一处 passed += 1 → 红');
    check(hasS15(RUN(ARR, '', ''), /passed 的写入必须恰好 1 处.*实际 0 处/), 'S15 ③：没有任何 passed 写入（用例永不计通过）→ 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { passed++; }'), /写入形态必须是 `passed \+= 1`/), 'S15 ③：passed++ → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { passed = passed + 1; }'), /写入形态必须是 `passed \+= 1`/), 'S15 ③：passed = passed + 1 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { passed += 2; }'), /写入形态必须是 `passed \+= 1`/), 'S15 ③：passed += 2 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { [passed] = [passed + 1]; }'), /写入形态必须是 `passed \+= 1`/), 'S15 ③：[passed] = […] 解构赋值 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed) { passed += 1; }'), /所在 if 的条件必须与登记原文全等/), 'S15 ③：if 条件去掉 caseEvidence.length === 0 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length < 2) { passed += 1; }'), /所在 if 的条件必须与登记原文全等/), 'S15 ③：if 条件放宽成 caseEvidence.length < 2 → 红');
    check(hasS15(RUN(ARR, '', 'passed += 1;'), /必须位于某个 if 语句的 consequent 里/), 'S15 ③：passed += 1 不在任何 if 里 → 红');
    check(hasS15(RUN(ARR, '', 'if (!bodyFailed && caseEvidence.length === 0) { } else { passed += 1; }'), /必须位于某个 if 语句的 consequent 里/), 'S15 ③：passed += 1 写在 else 分支里 → 红');
    check(hasS15(RUN(ARR, 'function g() { let passed = 5; return passed; }'), /passed 必须恰好声明一次/), 'S15 ③：内层重新声明 passed（遮蔽）→ 红');
    check(hasS15(RUN(ARR).replace("function pageFor() { errors.push(1);", 'function pageFor() { errors.push(1); staleList.push(9);'), /往未登记的数组 staleList 追加/), 'S15 ④：pageFor 里往未登记的数组 push → 红');
    check(hasS15(RUN(ARR).replace("page.on('x', () => { errors.push(4); });", "page.on('x', () => { staleList.unshift(4); });"), /往未登记的数组 staleList 追加/), 'S15 ④：pageFor 的嵌套箭头里往未登记的数组 unshift → 红');
    check(hasS15(RUN(ARR).replace('function pageFor()', 'function pageFor2()'), /pageFor 必须恰好是一个 FunctionDeclaration/), 'S15 ④：pageFor 不再是扫描锚点（改名）→ 红');
    check(hasS15('this is not js(', /无法解析/), 'S15：文件无法解析 → 红');
    // FB-2z-br3（MED-2 a）：bodyFailed 的声明与写入（本体与收尾抛出的异常只经它判红）
    const BF_WRITES = /bodyFailed 的写入必须全文件恰好 1 处/;
    const BF_FIRST = /必须是某个 try 的 catch 子句的第一条语句/;
    const BFC = 'try { await task(page); } catch (e) { bodyFailed = true; }';
    check(hasS15(RUN(ARR, 'bodyFailed = false;'), BF_WRITES), 'S15 ⑧：判定前加 bodyFailed = false（第二处写入）→ 红');
    check(hasS15(RUN(ARR).replace(BFC, 'try { await task(page); } catch (e) { }'), BF_WRITES), 'S15 ⑧：删掉 catch 里的 bodyFailed = true（0 处写入）→ 红');
    check(hasS15(RUN(ARR).replace(BFC, 'try { await task(page); } catch (e) { if (e.x) { bodyFailed = true; } }'), BF_FIRST), 'S15 ⑧：catch 里条件写入 → 红');
    check(hasS15(RUN(ARR).replace(BFC, 'try { await task(page); } catch (e) { log(e); bodyFailed = true; }'), BF_FIRST), 'S15 ⑧：写入不是 catch 的第一句 → 红');
    check(hasS15(RUN(ARR).replace(BFC, 'try { await task(page); } catch (e) { bodyFailed = false; }'), /bodyFailed 的写入形态必须是 `bodyFailed = true`/), 'S15 ⑧：catch 里写成 bodyFailed = false → 红');
    check(hasS15(RUN(ARR).replace(BFC, 'try { await task(page); } catch (e) { } try { x(); } catch (e) { bodyFailed = true; }'), /必须属于 `await task\(page\)` 所在的 try/), 'S15 ⑧：写入在别的 try 的 catch 里 → 红');
    check(hasS15(RUN(ARR).replace('let bodyFailed = false;', 'let bodyFailed = true;'), /bodyFailed 必须全文件恰好声明一次、let、初值 false/), 'S15 ⑧：初值不是 false → 红');
    check(hasS15(RUN(ARR).replace('let bodyFailed = false;', 'var bodyFailed = false;'), /bodyFailed 必须全文件恰好声明一次、let、初值 false/), 'S15 ⑧：声明不是 let → 红');
    check(hasS15(RUN(ARR).replace(BFC, 'await task(page);'), /await task\(page\)` 必须全文件恰好 1 处|bodyFailed 的写入必须全文件恰好 1 处/), 'S15 ⑧：本体不在 try 里（写入随之消失）→ 红');
    check(hasS15(RUN(ARR).replace(BFC, 'try { await task(page); await task(page); } catch (e) { bodyFailed = true; }'), /await task\(page\)` 必须全文件恰好 1 处/), 'S15 ⑧：await task(page) 出现两处 → 红');
    {
      const realText = fs.readFileSync(BROWSER_SUITE_FILE, 'utf8').replace(/\r\n/g, '\n');
      check(scanEvidenceGate(realText, 'lib/sysbuild-browser-suite.js', S15_REG).length === 0, 'S15 真实文件基线：lib/sysbuild-browser-suite.js 全绿（清单 / caseEvidence / 三个游标 / passed 唯一写入 / pageFor+buildPage 的 push 接收者都与登记全等）');
      const mutS15 = (from, to, re, label) => { const m = realText.replace(from, to); const r = scanEvidenceGate(m, 'lib/sysbuild-browser-suite.js', S15_REG); check(m !== realText && r.some((f) => re.test(f.msg)), `S15 真实文件对照：${label} → 判红（实际 ${r.length} 条）`); };
      mutS15("{ name: '关闭失败', read: () => caseTracked.flatMap((t) => t.closeFailures), take: () => takeClose() },", '', /证据来源清单的内容必须与登记原文全等/, '清单里删掉「关闭失败」一项');
      mutS15("{ name: '页面错误',", "{ name: '页面报错',", /证据来源清单的内容必须与登记原文全等/, '清单里「页面错误」改名');
      mutS15("take: () => { const fresh = takeInflight();", "take: () => { const fresh = [];", /证据来源清单的内容必须与登记原文全等/, '「仍在途回调」的取数函数改成永远空');
      mutS15("const all = errors.slice(errorsBefore);", "const all = errors.slice(errors.length);", /证据来源清单的内容必须与登记原文全等/, '「页面错误」的读函数改成永远空（slice(errors.length)）');
      mutS15("{ name: '主上下文关闭结果', read: () => mainCloseNote,", "{ name: '主上下文关闭结果', read: () => takeClose(),", /read 函数体不得推进游标/, 'MED-3：读函数改成调用 take*（清单全等门与 read 纯度门同时判红）');
      mutS15('const caseEvidence = evidenceSources.flatMap((source) => source.read());', 'const caseEvidence = evidenceSources.flatMap((source) => source.take());', /caseEvidence 必须恰好声明一次/, 'MED-3：判定改读 take（游标语义）');
      mutS15('const caseEvidence = evidenceSources.flatMap((source) => source.read());', 'const caseEvidence = evidenceSources.flatMap((source) => source.read()).slice(0, 0);', /caseEvidence 必须恰好声明一次/, 'caseEvidence 合成后被 slice(0, 0) 清空');
      mutS15("const primary = bodyFailed ? failure : new Error(evidenceSources.flatMap((source) => source.read()).join('；'));", "const primary = bodyFailed ? failure : new Error(caseEvidence.join('；'));", /caseEvidence 声明之后只许被引用一次/, 'MED-3：报告文字改用 caseEvidence（多一处引用）');
      mutS15("if (!bodyFailed && caseEvidence.length === 0) { passed += 1; passedNames.add(name); console.log('  ✓ ' + name); continue; }", "if (!bodyFailed && caseEvidence.length === 0) { passed += 1; passedNames.add(name); console.log('  ✓ ' + name); continue; }\n            if (!bodyFailed) { passed += 1; continue; }", /passed 的写入必须恰好 1 处/, '在唯一判定点之后再加一处 if (!bodyFailed) { passed += 1 }');
      mutS15("if (!bodyFailed && caseEvidence.length === 0) { passed += 1;", 'if (!bodyFailed && caseEvidence.length === 0) { passed++;', /写入形态必须是 `passed \+= 1`/, '唯一判定点改写成 passed++');
      mutS15('if (!bodyFailed && caseEvidence.length === 0) {', 'if (!bodyFailed) {', /所在 if 的条件必须与登记原文全等/, '唯一判定点的条件去掉 caseEvidence.length === 0（旧的只看本体）');
      mutS15('myTracked.push(trackedItem);', 'staleList.push(trackedItem); myTracked.push(trackedItem);', /往未登记的数组 staleList 追加/, 'buildPage 里往未登记的数组 staleList push（新增证据载体却没登记）');
      mutS15('bodyFailed = true;\n                failure = asError(', 'failure = asError(', /bodyFailed 的写入必须全文件恰好 1 处.*实际 0 处/, 'FB-2z-br3 MED-2：删掉 catch 里的 bodyFailed = true');
      mutS15('catch (e) {\n                bodyFailed = true;', 'catch (e) {\n                if (e) bodyFailed = true;', BF_FIRST, 'FB-2z-br3 MED-2：catch 里条件写入 bodyFailed');
      mutS15('if (sessionBroken && !aborted) aborted = sessionBroken;', 'bodyFailed = false; if (sessionBroken && !aborted) aborted = sessionBroken;', BF_WRITES, 'FB-2z-br3 MED-2：判定前加 bodyFailed = false');
      mutS15('t.reportedClose = t.closeFailures.length; return fresh; });\n            const takePageErrors', 'return fresh; });\n            const takePageErrors', /takeClose 的定义必须与登记原文全等/, 'takeClose 游标不再推进已报告条数');
    }
  }

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'sysbuild-static-'));
  try {
    // 分类器自检：追加非法 JavaScript 的守卫副本必须判异常，不能被算作检出。
    const brokenGuard = path.join(tmpRoot, 'broken-guard.js');
    fs.writeFileSync(brokenGuard, `${fs.readFileSync(__filename, 'utf8')}\n这一行不是合法的 JavaScript(\n`);
    const broken = runGuard(brokenGuard, ['--root', DEFAULT_ROOT]);
    fs.unlinkSync(brokenGuard);
    if (!check(broken.kind === 'abnormal', `分类器自检：语法错误的守卫副本判为 ${broken.kind}（应为 abnormal）${broken.kind === 'abnormal' ? `（${broken.detail}）` : ''}`)) {
      console.log(`\n${ok}/${total} 通过`);
      return 1;
    }

    const fresh = () => { const d = fs.mkdtempSync(path.join(tmpRoot, 'copy-')); copyTree(DEFAULT_ROOT, d); return d; };
    // L1 正对照：三个白名单文件分别出现列名均不应被 S12 拦截。
    for (const name of ['schema.js', 'entries-core.js', 'entry-forms.js']) {
      const d = fresh();
      fs.appendFileSync(path.join(d, name), '\n// routing_json 白名单正对照\n');
      const r = runGuard(__filename, ['--root', d]);
      check(r.kind === 'green', `L1 S12 白名单 ${name} 出现列名应绿（${r.kind}: ${r.detail}）`);
      removeTree(d);
    }
    // S13 接入 report 的端到端（#212 C1b M-3）：守卫副本里把名单换成合成 table token，用 --root 指向「真实 routes/sysbuild 的副本 + zz_retired_probe.js」；
    //   副本的 schema.js 末尾追加一处同 token 的字符串（RETIRED_SCHEMA_EXEMPT=true 时不得报）。前端目录用真实 public（只读）。
    //   副本里替换了三处：① RETIRED_IDENTIFIERS 的空名单声明换成含合成 token 的名单；② 对 lib/sysbuild-frontend-static 的相对 require 换成绝对路径；
    //   ③ 全部 __dirname（DEFAULT_ROOT、前端 public 目录、runGuard 的 NODE_PATH）换成真实 scripts 目录的绝对路径。
    //   替换锚点在本文件里必须恰好出现 1 次，所以下面的锚点串用拼接写，避免自检代码自己制造第二处命中。
    {
      const gdir = fs.mkdtempSync(path.join(tmpRoot, 'retired-'));
      const rootCopy = path.join(gdir, 'routes-copy');
      fs.mkdirSync(rootCopy);
      copyTree(DEFAULT_ROOT, rootCopy);
      fs.writeFileSync(path.join(rootCopy, 'zz_retired_probe.js'), "'use strict';\nmodule.exports = 'sysbuild_zz_retired_e2e';\n");
      fs.appendFileSync(path.join(rootCopy, 'schema.js'), "\nconst zzRetiredSchemaProbe = 'sysbuild_zz_retired_e2e';\n");
      const own = fs.readFileSync(__filename, 'utf8');
      // 替换锚点用正则匹配整段声明（不管名单当前是空还是已填、一行还是多行），要求在文本里恰好匹配 1 次（LOW-1：C2 一填名单也不会抛错）。
      //   正则字面量里的 `\.`、`\(` 等转义让这段自检代码自己不会成为第二处匹配；require 锚点用拼接写，理由同上。
      const swapRe = (text, re, to, label) => {
        const n = (text.match(re) || []).length;
        if (n !== 1) throw new Error(`S13 端到端自检：守卫副本替换锚点 ${label} 匹配了 ${n} 次（应恰好 1 次）`);
        return text.replace(re, () => to);
      };
      const makeGuardCopy = (text, exempt) => {
        let c = swapRe(text, /const RETIRED_IDENTIFIERS = Object\.freeze\(\[[\s\S]*?\]\);/g, 'const RETIRED_IDENTIFIERS = ' + "Object.freeze([{ token: 'sysbuild_zz_retired_e2e', kind: 'table', from: 'C2' }]);", 'RETIRED_IDENTIFIERS 声明');
        c = swapRe(c, /const RETIRED_SCHEMA_EXEMPT = (?:true|false);/g, `const RETIRED_SCHEMA_EXEMPT = ${exempt ? 'true' : 'false'};`, 'RETIRED_SCHEMA_EXEMPT 声明');
        const reqFrom = "require('./lib/" + "sysbuild-frontend-static')";
        if (c.split(reqFrom).length - 1 !== 1) throw new Error('S13 端到端自检：守卫副本替换锚点 sysbuild-frontend-static 的 require 不是恰好 1 处');
        c = c.replace(reqFrom, () => `require(${JSON.stringify(path.join(__dirname, 'lib', 'sysbuild-frontend-static'))})`);
        return c.split('__dirname').join(JSON.stringify(__dirname));
      };
      const copyExempt = path.join(gdir, 'guard-exempt.js');
      fs.writeFileSync(copyExempt, makeGuardCopy(own, true));
      const re1 = runGuard(copyExempt, ['--root', rootCopy]);
      check(re1.kind === 'red' && re1.fails.some((l) => l.includes('FAIL [S13] zz_retired_probe.js')), `S13 端到端：守卫副本带合成名单，--root 副本里的 zz_retired_probe.js 判红且输出含 FAIL [S13] zz_retired_probe.js（${re1.kind}: ${re1.fails.join(' | ') || re1.detail}）`);
      check(!re1.fails.some((l) => l.includes('FAIL [S13] schema.js')) && re1.fails.every((l) => l.includes('FAIL [S13]')), 'S13 端到端：RETIRED_SCHEMA_EXEMPT=true 时副本 schema.js 里的同 token 不报，且没有别的规则连带判红');
      const copyOpen = path.join(gdir, 'guard-open.js');
      fs.writeFileSync(copyOpen, makeGuardCopy(own, false));
      const re2 = runGuard(copyOpen, ['--root', rootCopy]);
      check(re2.kind === 'red' && re2.fails.some((l) => l.includes('FAIL [S13] schema.js')) && re2.fails.some((l) => l.includes('FAIL [S13] zz_retired_probe.js')), `S13 端到端：RETIRED_SCHEMA_EXEMPT=false 时副本 schema.js 那处也判红（豁免开关接到了 report）（${re2.kind}: ${re2.fails.join(' | ') || re2.detail}）`);
      // LOW-1：把真实守卫源码里的名单在内存里换成非空（多行、多元素，模拟 C2 之后的样子）后，端到端块仍能生成副本并判红。
      //   替换文本用拼接写，免得它在本文件源码里自成第二处「名单声明」匹配。
      const filledDecl = 'const RETIRED_IDENTIFIERS = ' + "Object.freeze([\n  { token: 'zz_filled_other', kind: 'file', from: 'C3', note: '名单已填' },\n  { token: 'zz_filled_two', kind: 'action', from: 'C4', lastClear: { commit: 'x', where: 'y' } },\n]);";
      const ownFilled = own.replace(/const RETIRED_IDENTIFIERS = Object\.freeze\(\[[\s\S]*?\]\);/, () => filledDecl);
      let filledOk = ownFilled !== own;
      let filledMsg = '';
      try {
        const copyFilled = path.join(gdir, 'guard-filled.js');
        fs.writeFileSync(copyFilled, makeGuardCopy(ownFilled, true));
        const re3 = runGuard(copyFilled, ['--root', rootCopy]);
        filledOk = filledOk && re3.kind === 'red' && re3.fails.some((l) => l.includes('FAIL [S13] zz_retired_probe.js'));
        filledMsg = `${re3.kind}: ${re3.fails.join(' | ') || re3.detail}`;
      } catch (e) { filledOk = false; filledMsg = e.message; }
      check(filledOk, `S13 端到端：真实守卫的名单（内存里）已填成多行非空时，替换锚点仍恰好匹配 1 次、副本照样生成并对 zz_retired_probe.js 判红（${filledMsg}）`);
    }
    for (const c of CONTROLS) {
      const d = fresh();
      fs.writeFileSync(path.join(d, 'zz_ok.js'), c.text);
      const r = runGuard(__filename, ['--root', d]);
      check(r.kind === 'green', `正例 [${c.id}] ${r.kind === 'green' ? '全绿' : `被判 ${r.kind}: ${r.fails.join(' | ') || r.detail}`}`);
      removeTree(d);
    }
    for (const mu of MUTATIONS) {
      const d = fresh();
      let anchorOk = true;
      for (const e of mu.edits) {
        if (e.create) { fs.writeFileSync(path.join(d, e.create), e.text); continue; }
        if (e.remove) { fs.unlinkSync(path.join(d, e.remove)); continue; }
        const file = path.join(d, e.file);
        const src = fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
        const count = src.split(e.from).length - 1;
        if (count !== 1) { anchorOk = false; break; }
        fs.writeFileSync(file, src.replace(e.from, () => e.to));
      }
      if (!anchorOk) { check(false, `[${mu.id}] 变异锚点出现次数不是 1`); if (mutRec.enabled()) console.log(mutRec.mutLine('static', mu.id, mutRec.VERDICT.ANCHOR, [], '变异锚点出现次数不是 1')); removeTree(d); continue; }
      const r = runGuard(__filename, ['--root', d]);
      const need = [mu.rule].concat(mu.also || []);
      const hit = r.kind === 'red' && need.every((rule) => r.fails.some((l) => l.includes(`FAIL [${rule}]`)));
      const other = [...new Set(r.fails.map((l) => /\[(S\d+)\]/.exec(l)[1]))].filter((x) => !need.includes(x));
      check(hit, `[${mu.id}] ${hit ? `命中 ${mu.rule}${other.length ? `（另命中 ${other.join('/')}）` : ''}` : `未检出（${r.kind}: ${r.detail}${r.fails.length ? ` | ${r.fails.join(' | ')}` : ''}）`}`);
      // C1c 机器基线：守卫类失败不是异常，每条 FAIL 行记一条 GuardFail（case = 规则号，message = FAIL 行原文）
      if (mutRec.enabled()) console.log(mutRec.mutLine('static', mu.id, hit ? mutRec.VERDICT.RED : (r.kind === 'abnormal' ? mutRec.VERDICT.ABNORMAL : mutRec.VERDICT.WEAK), r.fails.map((l) => ({ case: /\[(S\d+)\]/.exec(l)[1], errorClass: 'GuardFail', message: l.trim(), site: null, label: null })), hit ? null : (r.kind === 'abnormal' ? r.detail : (r.kind === 'red' ? '红但未命中期望规则' : null))));
      removeTree(d);
    }
    for (const entry of frontendStatic.selfTest().results) check(entry.ok, `S10 前端正反例：${entry.name}`);
    for (const entry of frontendStatic.navSelfTest(path.join(__dirname, '..', 'public'))) check(entry.ok, entry.name);
  } finally {
    try { removeTree(tmpRoot); } catch (e) { console.error(`  [清理] 临时目录未删除（保留现场）: ${tmpRoot} — ${e.message}`); }
  }
  console.log(`\n${ok}/${total} 通过`);
  return ok === total ? 0 : 1;
}

// 只读导出（#212 C1b，供 scripts/sysbuild-step1/mutation-check.js 读取）：变异登记、规则清单、S13 纯函数；入口只在直接运行本脚本时执行。
module.exports = { MUTATIONS, RULES, scanRetired, collectRetiredFiles, scanBrowserSuite, scanEvidenceGate };
if (require.main === module) {
  if (SELF_TEST) {
    process.exitCode = selfTest();
  } else {
    process.exitCode = report(ROOT);
  }
}

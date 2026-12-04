// verify-model-write-classification.js — 静态守卫：data_models 写入点分类（#77 C1c，方案 v0.9 §4.1.1「写入点分类守卫」）
//
// 做什么：扫描「所有写 data_models 的 SQL」与「所有写 model_test_records 的 INSERT」，强制每一处都登记在
//   下方 REGISTRY（A = 触发 config_rev + 1 / B = 不触发，逐条带理由）。新增了 data_models 写入点却忘了分类 → 判红。
//
// ┌──────────────────────────── 覆盖声明表（守卫证明什么 / 不证明什么）────────────────────────────┐
// │ 证明（硬门）                                                                                    │
// │  ① 双向相等：扫描面里每一处 data_models 写语句都在 REGISTRY 里；REGISTRY 每一条都能在源码里找到。  │
// │     登记键 = 文件相对路径 + 所在路由「方法 + 路径」（非路由写入 = 语句上方 `// mc-write: 标签`）   │
// │     + 规范化 SQL 哈希（去 JS / SQL 注释、压缩空白、占位符 ? :x @x $1 统一；`${…}` 插值保留原文）。│
// │     不用行号、不用函数名。                                                                       │
// │  ② 只证：A 类写点所在最内层函数内，引用了绑定正确的递增常量（inline：本字面量某插值恰为该标识符）     │
// │     或助手调用（call）。不证插值在 SQL 中的有效位置（可能被放进 SQL 注释 / 字符串，或同一模板的另一条 │
// │     语句）、不证单语句归属——是否真的递增由 verify-model-config-rev-http.js 对每个 A 类写点发真实请求、 │
// │     断言 config_rev 恰好 +1 来保证（见 ③⁺）。判定细则（绑定级，AST + 作用域分析，注释 / 字符串里的    │
// │     同名文字不算）：路由写点的作用域 = 包含该字面量的最内层函数，且该函数须位于路由注册调用之内（同一   │
// │     路由的兄弟中间件里的递增调用不算）；带标签写点同为最内层函数体。                                   │
// │     · call = 作用域内有调用 `bumpConfigRev(...)`，且      │
// │       callee 是裸标识符 bumpConfigRev（或 `x.bumpConfigRev`，x 为整个模块的命名空间绑定），该标识符   │
// │       的词法绑定是文件顶层 `const` 对 `require('<config-rev 模块>')` 的解构 / 赋值（require 路径按     │
// │       本文件相对路径解析后须等于 wbs-server/routes/model-center/config-rev）。`obj.bumpConfigRev(...)`、│
// │       被局部同名变量 / 函数 / 形参遮蔽、来自别的模块、同名被重复声明 → 都不算。                       │
// │     · inline = 本字面量（整个模板，不区分其中哪条语句）里，某个插值表达式的 AST 恰为 Identifier(CONFIG_REV_BUMP_SQL)，│
// │       且绑定同上（来自 config-rev 模块对 CONFIG_REV_BUMP_SQL 的导出）。`${CONFIG_REV_BUMP_SQL && ''}`、 │
// │       `${String(CONFIG_REV_BUMP_SQL).slice(0,0)}`、局部同名遮蔽 → 都不算。                            │
// │     （递增助手自身单设 MECH 类机制豁免，只允许登记 config-rev.js 的 bump-helper 一条，不归 A / B。）    │
// │  ③ 每一处 `INSERT [OR x] INTO model_test_records` 的列清单必须含 config_rev（无列清单也判红）。表名   │
// │     匹配统一：可选 schema 前缀（裸词或 "x" / `x` / [x] / 'x'）+ 可选空白 + `.` + 可选空白 + 表名     │
// │     （裸词或 "x" / `x` / [x] / 'x'），故 "main"."data_models"、`main`.`model_test_records`、         │
// │     [main].[data_models]、main . "data_models" 等同样被识别。                                        │
// │  ③⁺ A 类覆盖契约（结构硬门）：读取 wbs-server/scripts/fixtures/model-gate-contract/a-class-coverage.json， │
// │     登记表里 A 类条目的 (file, route, hash) 多重集必须与其 entries 全等，缺一条或多一条都判红并打印差异； │
// │     文件不存在 / 解析失败 / entries 为空 / 条目缺字段 → 判红（前提硬门）。HTTP 套件另断言契约每条都被  │
// │     真实请求用例覆盖，新增 / 删除 A 类写点须登记表、契约文件、HTTP 用例三处同改。                       │
// │  ④ 扫描面自检（坑 10）：在整条字面量里全局搜「写动词 + 上述表名形态」                                  │
// │     （动词：UPDATE[ OR x] / INSERT[ OR x] INTO / REPLACE INTO / DELETE FROM）                        │
// │     （model_test_records 同理，只取 INSERT / REPLACE 两形态），凡命中却未被五类主模式在同一位置命中的 │
// │     （带别名、WITH 前缀、多语句里的后一条…）判 SCAN_HOLE；匹配用字符串**求值后的值**（Literal.value /   │
// │     TemplateElement.cooked），源码原文只用于哈希，二者不一致（含 \n 转义、行续接、\uXXXX）且该字面量    │
// │     是写点时判 SCAN_HOLE；孤立的 mc-write 标签判红；标签重名判红；                                     │
// │     扫描面必须非空且含 server.js，文件必须可被 acorn 解析（解析失败 = 判红，不静默跳过）。          │
// │  ⑤ 扫描面 = git 可见集合（已跟踪 + 未跟踪未忽略，坑 32），git 取不到判红，不回退磁盘全扫。          │
// │     前提「未开启稀疏检出」只在以下两种情形才算通过：`git config --get --bool core.sparseCheckout`     │
// │     退出 0 且输出 false；或退出码恰为 1、stderr 为空、无 spawn 异常、且 `git rev-parse                │
// │     --is-inside-work-tree` 输出 true（= 配置项不存在）。其他（有 stderr、异常、非 0/1 状态、输出 true   │
// │     或其他值）一律判红；自证 S1–S7 用合成 git 结果覆盖。                                              │
// │  ⑥ 有意的保守判红：写 data_models / model_test_records 的字符串字面量若含转义（`\'`、`\n`、`\u`     │
// │     等）或行续接，一律判 SCAN_HOLE（对应 ④ 的「求值后值 ≠ 源码原文」）。遇到时请改写语句（换引号 /  │
// │     模板字面量 / 去掉续接），不要改守卫去放行；自证用例 H3 / H4 / H5 / H6 覆盖 \n、续接、\u、\'。  │
// │ 不证明                                                                                          │
// │  · 第二道硬门只证明「处理器引用了助手」，不证明每条控制流分支都执行了它——分支覆盖由运行时性质      │
// │    断言 verify-model-config-rev-http.js 负责（方案 §4.1.1 边界声明）。                            │
// │  · 不证明「递增条件判得对」（哪些字段变了才 +1）——同样由 HTTP 套件逐字段证明。                     │
// │  · 只认字符串字面量 / 模板字面量里的静态 SQL；跨多个字面量用 + 拼出来的语句、动态表名、            │
// │    `UPDATE data_models AS m` 这类别名写法（由④兜底判红而非放行）看不到前者；本仓 SQL 均为静态      │
// │    字符串（方案 §4.1.1 核实）。不引入 AST 之上的 SQL 解析 / trace。                              │
// │  · 不覆盖扫描面以外的文件（scripts/ 下测试夹具、public/、其他 routes/ 目录）：方案规定忽略它们；   │
// │    routes/ 其他模块目前不写 data_models（N0 核实），若将来写，需把目录加进 SCAN_PATTERNS。        │
// │  · 门②的 A 类判定是「存在性」：处理器里同时有 B 类写点时，不区分 bump 是为哪条语句服务。            │
// │  · 绑定解析是保守的简化作用域分析（Program / 函数 / 块 / for / catch / switch 作用域；只认顶层 const  │
// │    的 require 解构或整体赋值；不处理 `require` 自身被遮蔽、eval / with、赋值改写绑定、解构里的计算键）。│
// │    不核对 config-rev 模块真的导出了这两个名字——那由 verify-model-config-rev-http.js 运行时证明。      │
// └─────────────────────────────────────────────────────────────────────────────────────────────────┘
//
// ⑦ 持锁断言框架（#121 C1a1，方案 §3.0；C1a2 起有实际判例）。每条 REGISTRY 带 lock：'locked'（写语句在共用写锁内）或 'pending'（暂未入锁，必带 until）。
//    · LOCK_OUTSIDE：lock: 'locked' 的条目，写语句所在位置必须满足其一——(a) 词法上位于 withWriteLock(…) 调用的回调实参（fn 或 precheck）之内，
//      withWriteLock 指本文件里 `const X = <任意>.scoped(…)` 绑定的标识符（或直接 `<任意>.scoped(…)(…)` 的调用）；(b) 位于登记在 TX_FUNCTIONS 的具名事务内函数里。
//      TX_FUNCTIONS 的持锁证明走完整调用图（修复批 3 · M-2），对**每个**登记函数（含没有直接 SQL 写点的中转函数）：同一文件内每个调用点要么在有效的锁回调内、要么在某个 TX_FUNCTIONS 函数体内（图里的一条边），
//      否则是锁外的外部入口 → LOCK_OUTSIDE；每个 TX 函数必须能从某个锁内入口沿边到达（循环调用按整体：外部入口都在锁内且至少一个）；不得被当作值引用（传参 / 赋值 / 导出）、必须有调用点。
//      「在锁回调内 / 在 TX 函数体内」一律取位置所属的**最近一层函数**（修复批 4 · M-2）：它必须恰好是那个锁回调 / 那个 TX 函数本身；位于其中嵌套的函数表达式 / 箭头函数里的写语句或调用点
//      不继承外层的持锁证明，按锁外的外部入口处理（保守判红）。
//    · 编码约定（修复批 4 · M-2，C1a2 起写锁内代码时遵守）：锁回调与 TX 函数里，写库调用和对 TX 函数的调用直接写在函数体里，用 `for…of` + `await`；
//      不放进 `forEach` / `map` / `setTimeout` / Promise 回调（含 `new Promise((resolve) => { db.run(…) })` 的执行器）等嵌套函数里。需要并发的，把并发体抽成登记在 TX_FUNCTIONS 的具名函数，
//      在锁回调里 `await` 它（该具名函数自己的函数体里照样遵守本约定）。回调风格的 db.run(…, cb) 如要放进锁内，改用 await 风格的助手（runExpect / 助手里的 promisified 调用）。
//    · REGISTRY_BAD 另含：lock 缺失或不在枚举内、pending 缺 until 或 until 不在枚举内、locked 却带 until。
//    · PENDING_MISMATCH：write-lock-pending.js（测试实例探针的待入锁名单）与静态侧互相核对——名单里每个路由键都须有静态侧宿主
//      （REGISTRY 里 lock: 'pending' 的路由条目；tag 写点经 TAG_HOSTS 登记的宿主路由；model_test_records 的 INSERT 所在路由；`insertModelChangeLog(` 调用点所在路由），
//      静态侧每个宿主路由也都须在名单里（整条入锁的路由登记进 LOCKED_ROUTES 才可免）；名单不得含实现对象模块路由、裸 no-request、重复键、非法 until。
//    · lock 的第三种状态 'derived'（只给 MECH 条目，即 bumpConfigRev 助手；不带 until）：从 `bumpConfigRev(` 的调用点推导，不靠手写——每个锁外调用点所在路由必须在 TAG_HOSTS['tag:bump-helper']（否则 LOCK_OUTSIDE），
//      TAG_HOSTS 与「锁外调用点所在路由」集合双向相等（否则 PENDING_MISMATCH）；derived 要求没有任何锁外调用点（否则 LOCK_OUTSIDE），对称地 bump-helper 仍标 pending 而调用点已全部入锁 → REGISTRY_BAD 要求改 derived。
//    · LOCKED_ROUTES 名实相符：登记在里面的路由不得再推出任何 pending 宿主（REGISTRY pending 条目 / 锁外的 model_test_records 写 / 锁外的 insertModelChangeLog( 调用 / tag 宿主），否则 REGISTRY_BAD。
//    · C1a2 起的变更日志 / 验收记录持锁规则（7b2）：① 回调式 insertModelChangeLog( 出现在锁回调 / TX 函数内 → LOCK_OUTSIDE（它的写逃出锁与回滚，要改用 await writeModelChangeLog）；
//      ② LOCK_ONLY_CALLEES（跨文件，writeModelChangeLog）的每个调用点须在锁回调 / TX 函数体内、且至少有一个调用点，否则 LOCK_OUTSIDE——TX_FUNCTIONS 的调用图只认同文件，所以单列；
//      （②按裸标识符名与非计算属性的成员名 x.writeModelChangeLog( 匹配，不做绑定核对；LOCKED_ROUTES 每条须是扫描面里真实注册的路由，否则 REGISTRY_BAD。）
//      ③ LOCKED_ROUTES 里的路由出现锁外的 model_test_records INSERT / insertModelChangeLog( 调用 → LOCK_OUTSIDE（先于「名不副实」的 REGISTRY_BAD 报）。
//      ④ PRECHECK_WRITE（硬门）：锁的 precheck（第 4 个实参）的词法范围内出现 data_models 写 / model_test_records INSERT / writeModelChangeLog( / bumpConfigRev( / insertModelChangeLog( / buildModelChangeLogInsert(，
//        或任何去前导空白与注释后以 INSERT / UPDATE / DELETE / REPLACE 开头的字符串 / 模板字面量（不按表名放行）→ PRECHECK_WRITE（预检只读，方案 §3.0.2 第 1 条）。
//      model_change_logs 不是被扫描的表（只有调用点规则），所以 change-log.js 里的 INSERT 字面量没有 REGISTRY 条目；它的持锁靠 ②，运行时靠探针（PROBE_TABLES 含 model_change_logs）。
//      ⑤ C1b1 起 PRECHECK_FUNCTIONS：登记的具名预检函数（register.js 的 registerModelPrecheck / registerBatchPrecheck）函数体视同 precheck 实参的词法范围，同样只读（写语句字面量 / 写助手调用 → PRECHECK_WRITE）。
//        因此预检函数里的字符串字面量不得以 INSERT / UPDATE / DELETE / REPLACE 开头（含分支名这类非 SQL 用途）——分支名写成模块顶层常量（register.js 的 BRANCH）再引用。
//      ⑥ C1b1 起 LOCK_REENTRANT（⑦(e)）：持锁代码（锁回调 / precheck / TX 函数体）里不得调用会再次取锁的路由级助手（LOCK_REENTRANT_CALLEES，名单见该表）——
//        它们内部取的是同一把不可重入互斥量，锁内调用会自锁 5 秒后 LOCK_BUSY；要清实现对象关系用事务内层 purgeLinksOfModelTx（LOCK_ONLY_CALLEES）。按名字匹配，不做绑定核对。
//        判定口径是「词法包含」（修复批 MED-1，与「必须在锁内」的最近函数规则相反——禁止规则要宽）：调用点位于任一锁回调（fn / 内联 precheck）、precheckRanges（含 PRECHECK_FUNCTIONS 具名预检函数体）
//        或同文件任一 TX_FUNCTIONS 函数体的词法范围内，任意嵌套深度（map / then / Promise 回调里也算）。残余：经中转函数间接调用（含按引用传入的具名锁回调），以及别名、`.call`、改名解构等绕开名字匹配的写法（威胁模型：诚实实现）。
//        修复批 LOW-1：precheck 范围内禁止调用的名字 = PRECHECK_FORBIDDEN_CALLS ∪ LOCK_ONLY_CALLEES 的名字 ∪ 同文件 TX_FUNCTIONS 的名字（它们都只许在事务体里调用）。
//      ⑦ C1b1 起 TX_FUNCTIONS 有了真实登记（register.js 的 registerModelTx / registerBatchRowTx）。其调用点（取锁的 withWriteLock）必须与它们同文件，所以 register.js 自己用 writeLock.scoped(MC_CODES) 派生取锁函数；
//        TX 函数不得被当作值引用（含 module.exports 导出）。
//        C1b2 起：lifecycle.js（删除 / 恢复）同构——TX_FUNCTIONS 登记 deleteModelTx / restoreModelTx / restoreCompanionRowTx / createCompanionRowTx / writeCompanionIdToParentTx，PRECHECK_FUNCTIONS 登记 deleteModelPrecheck / restoreModelPrecheck；
//        impl-objects.js 的 purge-account 拆层：purgeAccountPrecheck 登记 PRECHECK_FUNCTIONS，purgeAccountTx（函数体里有 bumpConfigRev( 调用，该调用点必须在锁回调或 TX 函数体内）登记 TX_FUNCTIONS 而不是 LOCK_ONLY_CALLEES，所以不导出；
//        removeLinksForDeletedModelTx（无 bump，跨文件被 lifecycle.js 的 TX 函数调用）登记 LOCK_ONLY_CALLEES。
//    · until 一致：REGISTRY 中 pending 路由条目的 until 必须等于待入锁名单同键的 until；tag 条目的 until 必须等于其每个 TAG_HOSTS 宿主的 until（否则 PENDING_MISMATCH）。
//    · 威胁模型（修复批 2 起写明）：只证「诚实实现写错会判红」；故意绕过（别名、计算属性、换名 require、把函数当值传递）登记为残余，不追。
//    · C7 封闭清单（只减不增）：待入锁名单里 until: 'C7' 的键恰为 C7_KEYS 的 8 个，REGISTRY 里 until: 'C7' 的写点 (where, hash) 恰为 C7_WRITES 的 10 个；
//      多出 / 缺少 / 把别的条目写成 C7 → 名单侧报 PENDING_MISMATCH，REGISTRY 侧报 REGISTRY_BAD。
//    · 作用域声明（不证明的）：
//      - 锁函数的识别用本文件的绑定级作用域分析（buildScopes）：只认「声明器初值是 <任意>.scoped(…) 调用」的标识符，局部同名遮蔽 / 重复声明不算；TX 函数名仍按文件内名字匹配（不做作用域分析），不支持跨文件调用点（须同文件）。
//      - 不做静态宿主推导的写点类别：model_test_records 的 UPDATE / DELETE（任务池旧路由里的失效置位，靠 REGISTRY 的宿主路由条目覆盖，没有独立推导）、
//        直接写 `INSERT INTO model_change_logs` 的字面量（只认 insertModelChangeLog( 调用点；C1b2 起恢复日志改走 writeModelChangeLog，utils/model-restore.js 已删除）、mc_*（C2 加表时须同批扩本守卫）。
//      - C1f2 A7 的 model_impl_objects / model_impl_links、在线 mc_migrations 与在线 model_test_records UPDATE / DELETE 仍由测试期八表探针兜底。
//        C2g / Q36：mc_protected_paths 只准固定离线迁移入口普通 INSERT，逐条哈希登记、只增不删；固定离线入口的验收 / 标记 / 日志 DML 也登记。
//      - C1f2 A2：TX_FUNCTIONS 里每个函数的每个调用点还须被等待（TX_CALL_NOT_AWAITED）：调用表达式是 await 的参数，或是 return 语句 / 箭头函数表达式体的直接值。
//        只核调用点自身的形态，不追 return 出去的 Promise 由谁等待。
//      - C1f2 Q33-A1（codex 85 H-1）：TX_FUNCTIONS 登记的每个函数必须声明为 async（含中转函数），否则 TX_FN_NOT_ASYNC——同步函数无法证明其调用者等待了内部的写，
//        所以上一条的「调用点须被等待」对全部登记函数成立（不再有「同步函数不适用」的豁免）。
//        残余（C1f2 LOW-2）：A2 只核同文件 TX_FUNCTIONS 的调用点；跨文件 LOCK_ONLY_CALLEES（如 writeModelChangeLog、purgeLinksOfModelTx）的调用点不核是否被等待。
//    · C1c1：model_versions 普通 INSERT 与 data_models 共用登记 / 持锁检查，必须显式写 config_snapshot / config_mode；其他 DML 与 UPSERT 判 VERSION_APPEND_ONLY。快照内配置方式由数据库 CHECK 约束。
//      - 锁外直接用 buildModelChangeLogInsert 拿 SQL、再用任意 run / db.run 写 model_change_logs（C1a2 登记）：model_change_logs 不是被扫描的表，writeModelChangeLog 的调用点规则也看不到这条旁路，
//        静态侧发现不了，只靠运行时探针（PROBE_TABLES 含 model_change_logs，锁外写 = violation）。precheck 规则只看 precheck 实参的词法范围，precheck 里调用的别处函数里的写同样看不到。
//      - 故意绕过类残余（威胁模型只证诚实实现）：解构改名后调用（`const { writeModelChangeLog: wml } = require(…); wml(…)`）、计算属性调用（`changeLog['writeModelChangeLog'](…)`）按名字匹配不到，
//        LOCK_ONLY_CALLEES / PRECHECK_FORBIDDEN_CALLS 都看不到这类调用；同样登记为残余，靠运行时探针（锁外写 model_change_logs = violation）兜底。
//      - 运行时是否真有锁外写：不由本守卫证明。证明靠测试实例的探针（write-lock-probe.js）把锁外写拒掉并记入 <数据根>/mc-write-probe.jsonl，
//        实例停止时由 scripts/lib/test-instance.js 的 stop()（以及 test-env.js 的退出清理）读这份日志，有 violation 即让测试失败（TI_PROBE_VIOLATION）。只有真正被请求驱动到的路径才会被探针看到。
//    · C2g / Q36（用户批准）：offline 只允许 OFFLINE_FILE 的 B 类 migration-* 标签，仍须 REGISTRY 哈希 / 多重集全等；SQL 单条无插值无转义。
//      writeModelChangeLog 的每个离线调用独立登记调用文本哈希；其他文件的锁规则不变。固定入口不得 exports / 挂路由，扫描面内引用它判红。
//      不证明停服与独占（迁移入口运行验证负责），不覆盖扫描面外 / 动态 require 等对抗写法；绝不按 migrate-* 整体豁免。
//
// 用法：node scripts/verify-model-write-classification.js            基线（必须全绿）
//       node scripts/verify-model-write-classification.js --self-test 变异自证（内存改源码文本，不写磁盘；
//                                                                     六个必答变异 + 若干加固变异，任一例「跳过」= 失败）
//       node scripts/verify-model-write-classification.js --list      打印扫描到的全部写入点（维护登记表用）
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const acorn = require('acorn');

const REPO_ROOT = path.resolve(__dirname, '..', '..');

// 扫描面（相对仓库根，正斜杠）。`wbs-server/scripts/migrate-*.js` 只取迁移脚本，不含测试夹具。
const SCAN_PATTERNS = [
  /^wbs-server\/server\.js$/,
  /^wbs-server\/utils\/.+\.js$/,
  /^wbs-server\/routes\/model-center\/.+\.js$/,
  /^wbs-server\/scripts\/migrate-[^/]*\.js$/,
];

// ───────────────────────────── 登记表 ─────────────────────────────
// where：'METHOD /path'（路由）或 'tag:<mc-write 标签>'。hash：规范化 SQL 的 sha1 前 12 位（--list 打印）。
// A 类「递增形态」：inline = 递增并入该语句（SQL 含 ${CONFIG_REV_BUMP_SQL}，哈希已锁住）；call = 处理器内另有 bumpConfigRev( 调用。
const SRV = 'wbs-server/server.js';
// #121 C2g / Q36：只给这个停服独占 CLI 离线登记，不按 migrate-* 通配豁免。
const OFFLINE_FILE = 'wbs-server/scripts/migrate-retire-task-pool.js';
const REG = 'wbs-server/routes/model-center/register.js';   // #121 C1b1：注册 / 批量注册（预检 + 事务内函数 + 取锁调用同文件）
const LC = 'wbs-server/routes/model-center/lifecycle.js';   // #121 C1b2：删除 / 恢复（预检 + 事务内函数 + 取锁调用同文件）
const PUB = 'wbs-server/routes/model-center/publish.js';
const IMPL = 'wbs-server/routes/model-center/impl-objects.js';   // C1b2：purge-account 拆层后的预检函数（PRECHECK_FUNCTIONS）与事务内层（LOCK_ONLY_CALLEES）
// 理由末尾括号里的数字是 N0 复核（2026-10-01）时的 server.js 行号，仅供对账，不参与任何判定。
const REGISTRY = [
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-insert-package', hash: '1d03f4a6b7fc', why: '停服独占迁移追加版本包；不增版，包与指针/历史/标记同事务' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-task-log', hash: 'cc17c0cf3f80', why: '离线旧任务日志逐调用登记，保留归档时间与轮次；同事务失败阻断' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-model-log', hash: '1ee48a3b417a', why: '离线模型迁移日志逐调用登记，after为SELECT真实模型行，含D26双包引用' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-base-model', hash: '038ce30abf89', why: '离线P3/REVIEWING/伴生历史修正，条件绑定实际模型快照，不改config_rev/上线字段' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-current-pointer', hash: 'e9a62c27e2cc', why: '离线建包后条件设置current与CREATED状态，绑定配置/状态/旧指针，核1行' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-invalidate-record', hash: '22e44080236c', why: '离线在途模型验收只失效，不改记录其它字段或ID，核1行' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-protected-path', hash: 'a33671dfdd46', why: '唯一离线入口普通INSERT持久保护清单，不更新/删除/替换；与标记计数同事务' },
  { cls: 'B', lock: 'offline', file: OFFLINE_FILE, where: 'tag:migration-marker', hash: '619a1c27a098', why: '全部迁移数据及产物摘要与retire_task_pool_v1标记同事务，检查后才能COMMIT' },
  { cls: 'B', lock: 'locked', file: PUB, where: 'tag:publish-parent-online', hash: 'f8f7c61bb801', why: '上线首写，绑定父 / 包 / 子集合与验收全集快照，不递增配置版本；同事务写上线信息和历史' },
  { cls: 'B', lock: 'locked', file: PUB, where: 'tag:publish-parent-offline', hash: '7265171dd456', why: '下线首写，绑定ONLINE状态、完整父与活跃子快照，保留上线版本和包信息' },
  { cls: 'B', lock: 'locked', file: PUB, where: 'tag:publish-companion-online', hash: '239e50420dba', why: '随主表上线，逐行绑定预检伴生快照、核1行；仅改状态及随主表online_rev' },
  { cls: 'B', lock: 'locked', file: PUB, where: 'tag:publish-companion-offline', hash: 'f1be72c5fdc4', why: '随主表下线，逐行绑定预检伴生快照、核1行；仅改状态，不改版本或包' },
  { cls: 'B', lock: 'locked', file: LC, where: 'tag:model-info-update', hash: '84eaefc3d102', why: 'C1d 信息类编辑的首条条件写，完整父与活跃伴生快照；不改产出或config_rev，伴生元信息及历史同事务' },
  { cls: 'B', lock: 'locked', file: LC, where: 'tag:save-companion-off', hash: '197010b849fc', why: '保存关闭追踪，严格按预检集合软删，保留伴生上线版本' },
  { cls: 'B', lock: 'locked', file: LC, where: 'tag:save-companion-convert', hash: '4069cf84c53b', why: '保存将合资格独立模型转为伴生，绑定目标 / 原父快照及实现关系，状态按保存后父映射；条件写继续拒绝目标自带伴生行' },
  { cls: 'B', lock: 'locked', file: LC, where: 'tag:save-companion-meta', hash: 'ecdc15e12457', why: '保持追踪只同步四业务列，绑定实际目标快照，不改变状态或上线信息' },
  { cls: 'A', lock: 'locked', file: LC, where: 'tag:save-version-output', hash: '1dec81c2f95e', form: 'inline', why: 'C1c3 保存产出首条条件 UPDATE，锁外准备 / 锁内复核的全部模型与包快照及验收 floor 绑定，原子增版一次' },
  { cls: 'B', lock: 'locked', file: LC, where: 'tag:save-version-insert', hash: '9e8c663a000b', why: 'C1c3 追加不可变版本包；仅保存事务内调用，增版由首条模型写承担' },
  { cls: 'B', lock: 'locked', file: LC, where: 'tag:save-version-pointer', hash: '60338cdbf455', why: 'C1c3 保存事务内条件设置当前包指针，绑定增版后的版本与旧指针，不再增版' },
  { cls: 'MECH', lock: 'derived', file: "wbs-server/routes/model-center/config-rev.js", where: "tag:bump-helper", hash: '6eabcf2e0670', why: "机制豁免：递增助手 bumpConfigRev 本身（递增机制的实现，不是业务写入点，也不是「不触发」的 B 类；调用它的处理器才是 A 类）。锁状态按「被调用处」推导（lock: derived）：C5f 后保留的调用点位于实现对象模块及事务代码的持锁范围，TAG_HOSTS 无锁外宿主；本条不单独判持锁" },
  { cls: 'B', lock: 'locked', file: REG, where: "tag:register-replace-delete", hash: 'bd05c0514dd7', why: "同名重注册（REPLACE 分支）的首写条件 DELETE：旧行已软删除、不被主表保留，条件（is_deleted = 1 / 表名 / companion_of / delete_reason / config_rev，以及参与「保留」判定的主表快照：主表是否存在 / table_name / dim_config，两个 COUNT 子查询）绑定预检快照；随后在同一事务里清旧行关系、以新 id 插入，旧 id 的验收记录不再关联在册模型。C1b1 起在 registerModelTx（事务内函数）里，由 POST /api/models 的共用写锁事务体调用" },
  { cls: 'B', lock: 'locked', file: REG, where: "tag:register-insert", hash: '7c1c0f6bc7e0', why: "注册新模型（单条）：config_rev 取列默认 1，无既有验收；INSERT 与 REPLACE 分支共用，行数核对 1、随后同事务写 CREATE 变更日志。C1b1 起在 registerModelTx 里" },
  { cls: 'B', lock: 'locked', file: LC, where: "tag:delete-parent-softdelete", hash: 'd834a411d91a', why: "软删除主模型的首条条件写，绑定删除标记、非伴生、版本、技术负责人和创建者、活跃伴生数与关系数；恢复时递增版本。由共用写锁事务体调用" },
  { cls: 'B', lock: 'locked', file: LC, where: "tag:delete-companion-cascade", hash: '3047c0612613', why: "级联软删除活跃伴生表（期望行数 N 在预检确定，runExpect 核对）；伴生表不独立验收。C1b2 起在 deleteModelTx 里，与软删主表同一事务" },
  { cls: 'B', lock: 'locked', file: SRV, where: "PUT /api/models/:id/comment-split",hash: 'a5195bd7c422', why: "表注释拆分迁移专用原子条件写：只改 table_comment / impl_note（描述字段，不影响产出）与 updated_at，旧值 / 未删除 / 伴生归属 / 父行（parent_only）/ 可选版本（expected_config_rev）条件并入同一条 UPDATE，不递增 config_rev（C2a 修复 F1 / 修复 3 X1）" },
  { cls: 'B', lock: 'locked', file: REG, where: "tag:register-batch-insert", hash: 'b4fa3578b6d3', why: "批量导入新模型（每行一次锁、逐行事务）：config_rev 取默认 1，无既有验收；行数核对 1，不写变更日志（现状）。C1b1 起在 registerBatchRowTx（事务内函数）里，由 POST /api/models/batch 的逐行锁事务体调用" },
  { cls: 'A', lock: 'locked', file: LC, where: "tag:model-restore", hash: 'a3d9eaccd718', why: "恢复软删除模型：删除期间的状态不可知，恒递增；与恢复并入同一条 UPDATE（CONFIG_REV_BUMP_SQL，参数恒 1）。C1b2 起在 restoreModelTx 里，首条条件写绑定预检快照（config_rev / 表名 / dim_config / 复制给伴生行的列 / 关系数 / 预期伴生名上的行数与被保留伴生行快照）", form: 'inline' },
  { cls: 'B', lock: 'locked', file: LC, where: "tag:restore-companion-row", hash: 'c5b8be555721', why: "同事务恢复伴生行，条件绑定该行快照，期望 1 行；保存路径另绑定原父归属及目标没有伴生行。不增伴生版本，状态按主表映射" },
  { cls: 'B', lock: 'locked', file: LC, where: "tag:restore-companion-create", hash: 'd6f45490ff5b', why: "主表恢复时同事务按「新建」规则建伴生行（方案 §3.1.1「预期表名上没有任何行」）：INSERT … SELECT … WHERE NOT EXISTS（同名不区分大小写），期望 1 行；新行 config_rev 取默认 1。在 createCompanionRowTx 里" },
  { cls: 'B', lock: 'locked', file: LC, where: "tag:restore-companion-id-writeback", hash: '9b829b4bc8f6', why: "主表恢复新建 / 恢复伴生行后，把伴生行 id 簿记写回主表 dim_config 的 changeTracking.companionModelId（同 updateCompanionModelId 的 JSON 改法），不改产出，不增版（主表本事务已增版）；条件 dim_config 绑定本事务内已知的主表当前值。在 writeCompanionIdToParentTx 里" },
];

// ───────────────────────────── 持锁断言框架的登记（#121 C1a1）─────────────────────────────
const LOCK_STATES = ['locked', 'pending', 'derived', 'offline'];
const UNTIL_ENUM = ['C1e2', 'C7'];   // 旧阶段标识仅供合成自证。
// C7 封闭清单：旧路由和锁外写点均已退役，禁止新增 C7 登记。
const C7_KEYS = [];
const C7_WRITES = [];
// 事务内函数登记表（见 ⑦(b)）：{ file, name, why }。把「只在锁内被调用」的写函数（如 C1c4 的伴生维护）登记在这里（TX 函数与它的全部调用点须同文件）。
//   C1b1：注册 / 批量注册的两个事务体函数。它们的调用点（取锁的 withWriteLock 回调）也在 register.js 里——这是 register.js 自己调 writeLock.scoped(…) 的原因（TX_FUNCTIONS 不支持跨文件调用点）。
const TX_FUNCTIONS = [
  { file: PUB, name: 'onlineTx', why: '上线同文件锁事务：父首写 / 子同步 / 回读 / 历史' },
  { file: PUB, name: 'offlineTx', why: '下线同文件锁事务：父首写 / 子同步 / 回读 / 历史' },
  { file: PUB, name: 'publishChildrenTx', why: '同事务按预检逐行条件写活跃伴生，0个不发SQL' },
  { file: PUB, name: 'publishReadbackTx', why: '主表和全部活跃伴生最终回读，与预检+本事务写值核对' },
  { file: PUB, name: 'publishHistoryTx', why: '同事务await父与实际改变子历史，记录真行和上线证据 / 下线原因' },
  { file: LC, name: 'updateInfoTx', why: '信息编辑同事务写父、同步伴生元信息、回读和历史' },
  { file: LC, name: 'syncCompanionMetadataTx', why: '保存和信息编辑共用四列伴生元同步，绑定目标快照并实际回读' },
  { file: LC, name: 'syncCompanionSaveTx', why: '保存事务内伴生维护，与首写 / 包 / 指针 / 日志同事务，直接复用三个既有伴生 TX' },
  { file: LC, name: 'saveVersionTx', why: '保存事务首写 / 建包 / 指针 / 变更历史，同文件锁回调调用' },
  { file: LC, name: 'appendVersionTx', why: '保存事务的包追加与指针，供后续同文件补录事务复用；不取锁 / 不开事务 / 不导出' },
  { file: REG, name: 'registerModelTx', why: '单条注册的事务体（REPLACE 分支的条件 DELETE + 清旧行关系 + INSERT + CREATE 日志）；唯一调用点是 registerModel 的 withWriteLock(\'register\', true, …) 回调' },
  { file: REG, name: 'registerBatchRowTx', why: '批量注册一行的事务体（13 列 INSERT）；唯一调用点是 registerBatchRow 的 withWriteLock(\'register-batch\', true, …) 回调' },
  // C1b2：删除 / 恢复。取锁调用同在 lifecycle.js 的 createLifecycle 里。后三个是伴生维护的事务内函数（冻结记录十一 C1b2 行：本段建立，C1c4 复用——TX 函数不得导出，C1c4 把保存事务放进同一模块即可，不放宽守卫）。
  { file: LC, name: 'deleteModelTx', why: '删除的事务体（首条条件软删主表 + 级联软删活跃伴生行 + 清关系 + DELETE 日志）；唯一调用点是 deleteModel 的 withWriteLock(\'model-delete\', true, …) 回调' },
  { file: LC, name: 'restoreModelTx', why: '恢复的事务体（首条条件恢复主表恒增版 + 清残留关系 + 伴生行恢复 / 新建 + 簿记回写 + RESTORE 日志）；唯一调用点是 restoreModel 的 withWriteLock(\'model-restore\', true, …) 回调' },
  { file: LC, name: 'restoreCompanionRowTx', why: '同事务恢复被主表保留的伴生行（条件 UPDATE 绑定预检快照 + 清其残留关系）；只被 restoreModelTx 调用' },
  { file: LC, name: 'createCompanionRowTx', why: '同事务按新建规则建伴生行（INSERT … SELECT … WHERE NOT EXISTS）；只被 restoreModelTx 调用' },
  { file: LC, name: 'writeCompanionIdToParentTx', why: '主表簿记回写 companionModelId（条件 dim_config 绑定本事务内已知值）；只被 restoreModelTx 调用' },
  // C1b2：purge-account 拆层后的事务内层。里面有 bumpConfigRev( 调用，该调用点必须在锁回调或 TX 函数体内（bump-helper derived 推导），所以登记在这里而不是 LOCK_ONLY_CALLEES（TX 函数与取锁调用同文件、不导出）
  { file: LC, name: 'purgeAccountTx', why: 'purge-account（转伴生后的带记账清理）的事务体（条件 DELETE + bumpConfigRev + 变更日志）；唯一调用点是 purgeLinksOfModel 的 account 分支 withWriteLock(\'purge-account\', true, …) 回调' },
];
// 只许在共用写锁内调用的具名函数（C1a2，⑦(c)，**跨文件**）：函数定义在 file，调用点在扫描面的任何文件里（按裸标识符名或非计算属性的成员名 x.f( 匹配）；
//   每个调用点必须在 withWriteLock(…) 的事务体（fn）内，或在 TX_FUNCTIONS 函数体内，否则 LOCK_OUTSIDE（出现在 precheck 实参里算「在锁内」但判 PRECHECK_WRITE：预检只读）；至少要有一个调用点（防登记过期）。
//   与 TX_FUNCTIONS 的区别：TX_FUNCTIONS 的持锁证明走同文件调用图，不支持跨文件；writeModelChangeLog 定义在 change-log.js、调用点在 server.js 的锁回调里，所以单列一张表。
const LOCK_ONLY_CALLEES = [
  { file: 'wbs-server/routes/model-center/change-log.js', name: 'writeModelChangeLog', why: '可等待的变更日志写入（方案 §3.0.2 第 6 条）：在事务内失败要让整体回滚、在锁内要和同请求的其他写一起被锁序列化，所以调用点必须在锁内' },
  { file: 'wbs-server/routes/model-center/impl-objects.js', name: 'purgeLinksOfModelTx', why: '清实现对象关系的事务内层（方案 §3.0.3，C1b1）：不取锁、不开事务，调用点必须已持有共用写锁——impl-objects.js 的路由级包装 purgeLinksOfModel 在 withWriteLock(\'purge\') 回调里调它，注册的 REPLACE 分支在 registerModelTx（TX 函数）里调它，恢复在 restoreModelTx / restoreCompanionRowTx 里调它' },
  { file: 'wbs-server/routes/model-center/impl-objects.js', name: 'removeLinksForDeletedModelTx', why: '模型软删除后删关系的事务内层（C1b2）：条件依赖「此刻 is_deleted = 1」，调用点必须已持有共用写锁、且已在同一事务里软删主表与伴生行——lifecycle.js 的 deleteModelTx（TX 函数）里调它，impl-objects.js 的路由级包装 removeLinksForDeletedModel 在 withWriteLock(\'model-delete\') 回调里调它' },
];
// 不得在持锁代码里调用的「会再次取锁」的路由级助手（C1b1，方案 §3.0.3，⑦(e)，**跨文件**）：它们内部取 server.js mcWriteLock 同一把不可重入互斥量（impl-objects 的 withWriteLock），
//   在共用写锁回调 / precheck / TX 函数体内调用会自锁 5 秒后报 LOCK_BUSY → LOCK_REENTRANT。按裸标识符名或非计算属性的成员名匹配（x.purgeLinksOfModel(…)），不做绑定核对（多判红只会让人去改写法）。
//   持锁代码里要清实现对象关系，用 purgeLinksOfModelTx（LOCK_ONLY_CALLEES）。
const LOCK_REENTRANT_CALLEES = [
  { name: 'purgeAccount', why: '内部取同一把不可重入锁；保存事务直接调用同文件 purgeAccountTx' },
  { name: 'purgeLinksOfModel', why: '内部 withWriteLock(\'purge\' / \'purge-account\') 取同一把不可重入互斥量；持锁代码里用事务内层 purgeLinksOfModelTx' },
  { name: 'removeLinksForDeletedModel', why: '内部 withWriteLock(\'model-delete\') 取同一把不可重入互斥量' },
];
// 预检函数登记（C1b1，⑦(d) 的扩展）：这些具名函数的函数体视同 precheck 实参的词法范围——只读，里面出现写语句字面量 / 写助手调用一律 PRECHECK_WRITE。
//   原因：注册的预检（registerModelPrecheck）要被补录新建（C8）共用，写成具名函数而不是内联箭头，「precheck 里调用的别处函数里的写」这个残余在这几个函数上不再成立。
const PRECHECK_FUNCTIONS = [
  { file: PUB, name: 'publishBasePrecheck', why: '只读能力 / 主表资格 / 版本 / 活跃子快照' },
  { file: PUB, name: 'onlinePrecheck', why: '只读有效包 / 已上线重放 / 同次读取的全集及下限门禁' },
  { file: PUB, name: 'offlinePrecheck', why: '只读ONLINE状态及基础资格' },
  { file: 'wbs-server/routes/model-center/online-gate.js', name: 'evaluateOnlineGate', why: '#121 C3f-2a：上线判定共用函数，上线接口的预检与 page-state 只读接口都调它，纯函数、不读库不写库' },
  { file: 'wbs-server/routes/model-center/online-gate.js', name: 'isOnlinePackageValid', why: '#121 C3f-2a：版本包是否可用于上线的判定，纯函数' },
  { file: LC, name: 'infoModelPrecheck' },
  { file: 'wbs-server/routes/model-center/companion-plan.js', name: 'companionSavePrecheck' },
  { file: LC, name: 'saveVersionPrecheck' },
  { file: REG, name: 'registerModelPrecheck' },
  { file: REG, name: 'registerBatchPrecheck' },
  { file: LC, name: 'deleteModelPrecheck' },    // C1b2：删除的预检（404 / 403 / 伴生目标 409 / 关联任务 409 / 活跃伴生数 N / 关系数 L）
  { file: LC, name: 'restoreModelPrecheck' },   // C1b2：恢复的预检（404 / 已恢复 / 伴生目标 409 / 同名活跃 409 / 预期伴生行五种情形）
  { file: LC, name: 'purgeAccountPrecheck' }, // C1b2：purge-account 拆层后的预检（目标状态复核；转伴生清理）
];
// tag 写点（`// mc-write:` 标签）所在函数的宿主路由：运行时探针按「请求键」放行，所以 tag 写点要映射回路由。键必须真的是源码里注册的路由（核对在 analyze 里）。
const TAG_HOSTS = {
  'tag:bump-helper': [],   // bumpConfigRev 的锁外调用点，C5f 后仍为空；须与「锁外调用点所在路由」集合双向相等，现为空
};
// 宿主路由已整条入锁（不再需要出现在待入锁名单里）的登记（C1a2：本提交入锁的七个路由；其中 change-log / validate / semantic-review 没有 REGISTRY 条目，全靠调用点 / model_test_records 写推导；
//   C1b1：再加注册 / 批量注册两个路由，写点在 register.js，REGISTRY 条目以 tag 宿主形态登记为 locked，不再推出 pending 宿主）。
//   名实相符核对：登记在这里的路由下，锁外出现 model_test_records 写 / insertModelChangeLog( 调用 → LOCK_OUTSIDE，并且不得再推出任何 pending 宿主（REGISTRY_BAD）。
const LOCKED_ROUTES = [
  'POST /api/models/:id/go-online',
  'POST /api/models/:id/go-offline',
  'PUT /api/models/:id',
  'POST /api/models/:id/save-version',
  'PUT /api/models/:id/comment-split',
  'POST /api/models/:id/change-log',
  'POST /api/models/:id/validate',
  'POST /api/models/:id/semantic-review',
  'POST /api/models',         // C1b1：注册（写点在 register.js 的 registerModelTx）
  'POST /api/models/batch',   // C1b1：批量注册（写点在 register.js 的 registerBatchRowTx）
  'DELETE /api/models/:id',   // C1b2：删除（写点在 lifecycle.js 的 deleteModelTx）
  'POST /api/models/:id/restore',   // C1b2：恢复（写点在 lifecycle.js 的 restoreModelTx / restoreCompanionRowTx / createCompanionRowTx / writeCompanionIdToParentTx）
];
const PENDING_REL = 'wbs-server/routes/model-center/write-lock-pending.js';
let pendingCache = null;
function loadPending() {
  if (pendingCache) return pendingCache;
  try {
    const arr = require(path.join(REPO_ROOT, PENDING_REL));
    if (!Array.isArray(arr)) pendingCache = { error: `${PENDING_REL} 导出的不是数组` };
    else pendingCache = { list: arr.map(e => ({ key: e.key, until: e.until, reason: e.reason })) };
  } catch (e) { pendingCache = { error: `${PENDING_REL} 读取失败：${e.message}` }; }
  return pendingCache;
}
function defaultLockCfg() { return { pending: loadPending(), txFunctions: TX_FUNCTIONS, tagHosts: TAG_HOSTS, lockedRoutes: LOCKED_ROUTES, lockOnly: LOCK_ONLY_CALLEES }; }

// ───────────────────────────── 分析核心（纯函数，自证复用）─────────────────────────────
// 表名匹配：可选 schema 前缀（裸词或 "x" / `x` / [x] / 'x'）+ 可选空白 + `.` + 可选空白 + 表名（同四种形态）。全部用非捕获组。
const SCH = '(?:[A-Za-z_]\\w*|"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|\'[^\']+\')';
const tblRe = (n) => `(?:${SCH}\\s*\\.\\s*)?(?:${n}(?![\\w])|"${n}"|\`${n}\`|\\[${n}\\]|'${n}')`;
const TBL = tblRe('data_models');
const TEST_TBL = tblRe('model_test_records');
const VERSION_TBL = tblRe('model_versions');
const VERSION_WRITE_RE = new RegExp(`\\b(UPDATE(?:\\s+OR\\s+\\w+)?|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+${VERSION_TBL}`, 'gi');
const VERSION_INSERT_RE = new RegExp(`\\bINSERT\\s+INTO\\s+${VERSION_TBL}\\s*\\(([^)]*)\\)`, 'gi');
const PROTECTED_TBL = tblRe('mc_protected_paths');
const PROTECTED_WRITE_RE = new RegExp(`\\b(UPDATE(?:\\s+OR\\s+\\w+)?|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+${PROTECTED_TBL}`, 'gi');
// 固定离线入口的其余 DML 也逐条登记；在线扫描原语义保持。
const OFFLINE_WRITE_RE = new RegExp(`\\b(UPDATE(?:\\s+OR\\s+\\w+)?|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+(?:${tblRe('model_change_logs')}|${TEST_TBL}|${tblRe('mc_migrations')})`, 'gi');
const WRITE_PATTERNS = [
  ['UPDATE', new RegExp(`\\bUPDATE\\s+(?:OR\\s+\\w+\\s+)?${TBL}\\s+SET\\b`, 'gi')],
  ['INSERT', new RegExp(`\\bINSERT\\s+(?:OR\\s+\\w+\\s+)?INTO\\s+(?:${TBL}|${VERSION_TBL}|${PROTECTED_TBL})`, 'gi')],
  ['REPLACE', new RegExp(`\\bREPLACE\\s+INTO\\s+${TBL}`, 'gi')],
  ['DELETE', new RegExp(`\\bDELETE\\s+FROM\\s+${TBL}`, 'gi')],
];
const UPSERT_RE = /\bON\s+CONFLICT\b[\s\S]*?\bDO\s+UPDATE\b/i;
// 扫描面兜底（④）：整条字面量里全局搜「写动词 + data_models」——命中却未被上面五类主模式在同一位置命中的，判 SCAN_HOLE
// （带别名 / WITH 前缀 / 多语句里的后一条等）。model_test_records 同理，只取 INSERT / REPLACE 两种形态（它的 UPDATE 是合法的失效置位）。
const HOLE_DM_RE = new RegExp(`\\b(UPDATE(?:\\s+OR\\s+\\w+)?|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+${TBL}`, 'gi');
const HOLE_TR_RE = new RegExp(`\\b(INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO)\\s+${TEST_TBL}`, 'gi');
function findHoles(sql, holeRe, strictRes) {
  const strictAt = new Set();
  for (const re of strictRes) { re.lastIndex = 0; let m; while ((m = re.exec(sql))) strictAt.add(m.index); }
  const holes = [];
  holeRe.lastIndex = 0;
  let m;
  while ((m = holeRe.exec(sql))) if (!strictAt.has(m.index)) holes.push(sql.slice(m.index, m.index + 100).replace(/\s+/g, ' '));
  return holes;
}
const TEST_INSERT_RE = new RegExp(`\\b(?:INSERT\\s+(?:OR\\s+\\w+\\s+)?INTO|REPLACE\\s+INTO)\\s+${TEST_TBL}\\s*(?:\\(([^)]*)\\))?`, 'gi');
const TAG_RE = /^\s*mc-write:\s*(\S.*?)\s*$/;
const ROUTE_METHODS = new Set(['get', 'post', 'put', 'delete', 'patch']);
const ROUTE_OBJECTS = new Set(['app', 'router']);

function buildLineIndex(text) {
  const starts = [0];
  for (let i = 0; i < text.length; i++) if (text[i] === '\n') starts.push(i + 1);
  return (pos) => {
    let lo = 0, hi = starts.length - 1;
    while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= pos) lo = mid; else hi = mid - 1; }
    return lo + 1;
  };
}

function parseSource(src) {
  const comments = [];
  const opts = { ecmaVersion: 'latest', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true, onComment: (block, text, start, end) => comments.push({ block, text, start, end }) };
  let ast;
  try { ast = acorn.parse(src, { ...opts, sourceType: 'script' }); }
  catch (e1) {
    comments.length = 0;
    try { ast = acorn.parse(src, { ...opts, sourceType: 'module' }); }
    catch (_e2) { return { error: e1.message }; }
  }
  // 注释等长掩码成空格（保留换行）——SQL 里的 `--` 不是 JS 注释，不受影响
  const chars = src.split('');
  for (const c of comments) for (let i = c.start; i < c.end; i++) if (chars[i] !== '\n' && chars[i] !== '\r') chars[i] = ' ';
  return { ast, comments, masked: chars.join('') };
}

// ── 绑定级作用域分析：只为回答「这个标识符的词法绑定是不是 config-rev 模块的某个导出」──
const CONFIG_REV_MODULE = 'wbs-server/routes/model-center/config-rev';
function buildScopes(ast, rel) {
  const scopes = [];
  const mk = (kind, node, parent) => { const s = { kind, start: node.start, end: node.end, parent, decls: new Map() }; scopes.push(s); return s; };
  const declare = (scope, name, cfg) => { let a = scope.decls.get(name); if (!a) { a = []; scope.decls.set(name, a); } a.push({ cfg }); };
  const fnScope = (s) => { while (s.kind === 'block') s = s.parent; return s; };
  const patNames = (p, out) => {
    if (!p) return out;
    switch (p.type) {
      case 'Identifier': out.push(p.name); break;
      case 'ObjectPattern': for (const q of p.properties) patNames(q.type === 'RestElement' ? q.argument : q.value, out); break;
      case 'ArrayPattern': for (const q of p.elements) patNames(q, out); break;
      case 'AssignmentPattern': patNames(p.left, out); break;
      case 'RestElement': patNames(p.argument, out); break;
      default:
    }
    return out;
  };
  const isConfigRevRequire = (init) => {
    if (!init || init.type !== 'CallExpression' || init.callee.type !== 'Identifier' || init.callee.name !== 'require') return false;
    const a0 = init.arguments[0];
    if (init.arguments.length !== 1 || !a0 || a0.type !== 'Literal' || typeof a0.value !== 'string') return false;
    const resolved = path.posix.normalize(path.posix.join(path.posix.dirname(rel), a0.value)).replace(/\.js$/, '');
    return resolved === CONFIG_REV_MODULE;
  };
  // 顶层 const 的 require(config-rev) 解构 / 整体赋值 → 每个局部名 → { exp: 导出名 | '*'（整个模块命名空间） }
  const cfgMap = (d) => {
    const m = new Map();
    if (!isConfigRevRequire(d.init)) return m;
    if (d.id.type === 'Identifier') m.set(d.id.name, { exp: '*' });
    else if (d.id.type === 'ObjectPattern') {
      for (const q of d.id.properties) {
        if (q.type !== 'Property' || q.computed || q.value.type !== 'Identifier') continue;
        const exp = q.key.type === 'Identifier' ? q.key.name : (q.key.type === 'Literal' ? String(q.key.value) : null);
        if (exp !== null) m.set(q.value.name, { exp });
      }
    }
    return m;
  };
  const walk = (n, scope) => {
    if (!n || typeof n.type !== 'string') return;
    let next = scope;
    switch (n.type) {
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression': {
        if (n.type === 'FunctionDeclaration' && n.id) declare(scope, n.id.name, null);
        next = mk('function', n, scope);
        if (n.type === 'FunctionExpression' && n.id) declare(next, n.id.name, null);
        for (const p of n.params) { for (const nm of patNames(p, [])) declare(next, nm, null); walk(p, next); }
        if (n.body && n.body.type === 'BlockStatement') for (const s of n.body.body) walk(s, next); else walk(n.body, next);
        return;
      }
      case 'BlockStatement': case 'ForStatement': case 'ForInStatement': case 'ForOfStatement': case 'SwitchStatement':
        next = mk('block', n, scope); break;
      case 'CatchClause':
        next = mk('block', n, scope);
        if (n.param) for (const nm of patNames(n.param, [])) declare(next, nm, null);
        break;
      case 'ClassDeclaration': if (n.id) declare(scope, n.id.name, null); break;
      case 'ImportDeclaration': for (const sp of n.specifiers) declare(scope, sp.local.name, null); return;
      case 'VariableDeclaration': {
        const target = n.kind === 'var' ? fnScope(scope) : scope;
        for (const d of n.declarations) {
          const cm = (scope.kind === 'program' && n.kind === 'const') ? cfgMap(d) : new Map();
          // ⑦ 锁函数绑定：声明器初值是 <任意>.scoped(…) 调用的标识符（任意作用域）；resolve() 对它返回 { exp: '@scoped' }，遮蔽 / 重复声明照常返回 null
          const scopedInit = d.id.type === 'Identifier' && !!d.init && d.init.type === 'CallExpression' && d.init.callee.type === 'MemberExpression' && !d.init.callee.computed && d.init.callee.property.name === 'scoped';
          for (const nm of patNames(d.id, [])) declare(target, nm, cm.get(nm) || (scopedInit ? { exp: '@scoped' } : null));
          walk(d.id, scope); walk(d.init, scope);
        }
        return;
      }
      default:
    }
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) walk(c, next); }
      else if (v && typeof v.type === 'string') walk(v, next);
    }
  };
  const root = mk('program', ast, null);
  walk(ast, root);
  // 解析：pos 处名为 name 的标识符 → 最近声明；恰好一条声明且带 cfg 才返回 cfg，否则 null（遮蔽 / 重复声明 / 未绑定 / 非 config-rev 来源）
  return (name, pos) => {
    let best = null;
    for (const s of scopes) if (s.start <= pos && pos < s.end && (!best || s.start > best.start || (s.start === best.start && s.end < best.end))) best = s;
    for (let s = best; s; s = s.parent) {
      const a = s.decls.get(name);
      if (a) return a.length === 1 ? a[0].cfg : null;
    }
    return null;
  };
}

function collectNodes(ast, masked, rel) {
  const literals = [], routes = [], functions = [], bumpCalls = [];
  const calls = [], namedFns = [], idRefs = [];   // ⑦ 持锁断言用
  const awaitedCalls = new Set(), returnedCalls = new Set();   // C1f2 A2：被 await 的表达式 / return 语句与箭头函数表达式体的直接值，键 = start:end（精确到节点，`await f().then(…)` 里的 f() 不算被等待）
  const spanKey = (x) => `${x.start}:${x.end}`;
  const isScopedCall = (x) => !!x && x.type === 'CallExpression' && x.callee.type === 'MemberExpression' && !x.callee.computed && x.callee.property.name === 'scoped';
  const resolve = buildScopes(ast, rel);
  const stack = [ast];
  while (stack.length) {
    const n = stack.pop();
    if (!n || typeof n.type !== 'string') continue;
    switch (n.type) {
      case 'Literal':
        // pieces = 源码原文（只用于哈希）；vpieces = 求值后的字符串值（用于匹配）。二者不一致 = 含转义 / 行续接（见 analyze 的 escaped 判红）
        if (typeof n.value === 'string') literals.push({ start: n.start, end: n.end, pieces: [masked.slice(n.start + 1, n.end - 1)], vpieces: [n.value], exprs: [], inlineBump: false });
        break;
      case 'TemplateLiteral':
        literals.push({
          start: n.start, end: n.end,
          pieces: n.quasis.map(q => q.value.raw),
          vpieces: n.quasis.map(q => (q.value.cooked == null ? q.value.raw : q.value.cooked)),
          exprs: n.expressions.map(e => masked.slice(e.start, e.end)),
          // inline 递增（绑定级）：某个插值表达式的 AST 恰为 Identifier(CONFIG_REV_BUMP_SQL)，且绑定来自 config-rev 模块的同名导出
          inlineBump: n.expressions.some(e => {
            if (e.type !== 'Identifier' || e.name !== 'CONFIG_REV_BUMP_SQL') return false;
            const b = resolve(e.name, e.start);
            return !!b && b.exp === 'CONFIG_REV_BUMP_SQL';
          }),
        });
        break;
      case 'FunctionDeclaration': case 'FunctionExpression': case 'ArrowFunctionExpression':
        functions.push({ start: n.start, end: n.end });
        if (n.type === 'FunctionDeclaration' && n.id) namedFns.push({ name: n.id.name, start: n.start, end: n.end, declId: n.id.start, isAsync: !!n.async });
        if (n.type === 'ArrowFunctionExpression' && n.expression && n.body) returnedCalls.add(spanKey(n.body));
        break;
      case 'AwaitExpression':
        if (n.argument) awaitedCalls.add(spanKey(n.argument));
        break;
      case 'ReturnStatement':
        if (n.argument) returnedCalls.add(spanKey(n.argument));
        break;
      case 'Identifier':
        idRefs.push({ name: n.name, start: n.start });
        break;
      case 'VariableDeclarator':
        if (n.id.type === 'Identifier' && n.init) {
          if (n.init.type === 'FunctionExpression' || n.init.type === 'ArrowFunctionExpression') namedFns.push({ name: n.id.name, start: n.init.start, end: n.init.end, declId: n.id.start, isAsync: !!n.init.async });
        }
        break;
      case 'CallExpression': {
        const c = n.callee;
        calls.push({
          start: n.start, end: n.end, name: c && c.type === 'Identifier' ? c.name : null, scopedInline: isScopedCall(c),
          // 非计算属性的成员调用 x.f(…) 的属性名（LOCK_ONLY_CALLEES / precheck 规则按它匹配 x.writeModelChangeLog(…) 这类诚实写法；不做绑定核对，只会多判红）
          memberName: c && c.type === 'MemberExpression' && !c.computed && c.property && c.property.type === 'Identifier' ? c.property.name : null,
          // 绑定级：callee 标识符的词法绑定是 .scoped(…) 的返回值（局部同名遮蔽 / 重复声明 → 不算锁）
          isLock: !!c && c.type === 'Identifier' && (() => { const b = resolve(c.name, c.start); return !!b && b.exp === '@scoped'; })(),
          args: n.arguments.map(a => ({ start: a.start, end: a.end, fn: a.type === 'FunctionExpression' || a.type === 'ArrowFunctionExpression' })),
        });
        // call 递增（绑定级）：裸标识符 bumpConfigRev 绑定到 config-rev 的同名导出；或 x.bumpConfigRev，x 绑定到整个模块（命名空间）
        if (c && c.type === 'Identifier' && c.name === 'bumpConfigRev') {
          const b = resolve(c.name, c.start);
          if (b && b.exp === 'bumpConfigRev') bumpCalls.push({ start: n.start, end: n.end });
        } else if (c && c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier' && c.property.name === 'bumpConfigRev') {
          const b = resolve(c.object.name, c.object.start);
          if (b && b.exp === '*') bumpCalls.push({ start: n.start, end: n.end });
        }
        if (c && c.type === 'MemberExpression' && !c.computed && c.object.type === 'Identifier'
          && ROUTE_OBJECTS.has(c.object.name) && ROUTE_METHODS.has(c.property.name)) {
          const a0 = n.arguments[0];
          let routePath = null;
          if (a0 && a0.type === 'Literal' && typeof a0.value === 'string') routePath = a0.value;
          else if (a0 && a0.type === 'TemplateLiteral' && a0.expressions.length === 0) routePath = a0.quasis[0].value.cooked;
          if (routePath !== null) routes.push({ start: n.start, end: n.end, key: `${c.property.name.toUpperCase()} ${routePath}` });
        }
        break;
      }
      default:
    }
    for (const k of Object.keys(n)) {
      if (k === 'type' || k === 'start' || k === 'end') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') stack.push(c); }
      else if (v && typeof v.type === 'string') stack.push(v);
    }
  }
  return { literals, routes, functions, bumpCalls, calls, namedFns, idRefs, awaitedCalls, returnedCalls, rel };
}

// ── ⑦ 持锁证据：写点是否在共用写锁内（见文件头 ⑦）──
const inRanges = (ranges, pos) => ranges.some(r => r.start <= pos && pos < r.end);
// 「最近函数」规则（修复批 4 · M-2）：判一个位置（写语句 / 调用点）是否「在锁回调内」或「在 TX 函数体内」，取该位置所属的**最近一层函数**——
//   它必须恰好是那个锁回调 / 那个 TX 函数本身。位于其中嵌套的函数表达式 / 箭头函数里（forEach / map / setTimeout / Promise 执行器与回调等）不继承外层的持锁证明：
//   这些嵌套函数何时、在哪个异步上下文里执行，静态上看不出来（可能已出锁），保守按锁外处理。编码约定见文件头 ⑦。
const innermostFn = (nodes, pos) => {
  let b = null;
  for (const f of nodes.functions) if (f.start <= pos && pos < f.end && (!b || f.start > b.start || (f.start === b.start && f.end < b.end))) b = f;
  return b;
};
const LOCK_CB_CACHE = new WeakMap();
const lockCallbackRanges = (nodes) => {
  let r = LOCK_CB_CACHE.get(nodes);
  if (!r) { r = nodes.calls.filter(c => c.isLock || c.scopedInline).flatMap(c => c.args.filter(a => a.fn)); LOCK_CB_CACHE.set(nodes, r); }
  return r;
};
// ⑦(d) 锁的 precheck 实参（withWriteLock / mcLock / .scoped(…)(…) 调用的第 4 个实参，函数字面量）的范围：方案 §3.0.2 第 1 条——预检只读，
//   precheck 在 BEGIN 之前执行，写在里面既不在事务里（txn = true 时回滚不到它），失败也不会让事务整体回滚。
const PRECHECK_CACHE = new WeakMap();
const precheckRanges = (nodes) => {
  let r = PRECHECK_CACHE.get(nodes);
  if (!r) {
    r = nodes.calls.filter(c => c.isLock || c.scopedInline).map(c => c.args[3]).filter(a => a && a.fn);
    // C1b1：PRECHECK_FUNCTIONS 登记的具名预检函数，函数体视同 precheck 实参
    for (const f of nodes.namedFns) if (PRECHECK_FUNCTIONS.some(p => p.file === nodes.rel && p.name === f.name)) r.push({ start: f.start, end: f.end, fn: true });
    PRECHECK_CACHE.set(nodes, r);
  }
  return r;
};
const PRECHECK_FORBIDDEN_CALLS = new Set(['writeModelChangeLog', 'bumpConfigRev', 'insertModelChangeLog', 'buildModelChangeLogInsert']);   // buildModelChangeLogInsert + 任意 run = 绕过 writeModelChangeLog 写 model_change_logs
// precheck 实参词法范围内，去前导空白与 SQL 注释后以写动词开头的字符串 / 模板字面量一律判 PRECHECK_WRITE（硬门，不按表名放行：实现对象表、model_change_logs、model_test_records 的 UPDATE / DELETE 都在内）
const PRECHECK_WRITE_LITERAL_RE = /^\s*(?:INSERT|UPDATE|DELETE|REPLACE)\b/i;
const inLockCallback = (nodes, pos) => { const f = innermostFn(nodes, pos); return !!f && lockCallbackRanges(nodes).some(r => r.start === f.start && r.end === f.end); };
const namedFnAt = (nodes, f) => (f ? nodes.namedFns.find(n => n.start === f.start && n.end === f.end) || null : null);
const NESTED_HINT = '（位于嵌套的函数表达式 / 箭头函数里——forEach / map / setTimeout / Promise 回调等——不继承外层锁回调或 TX 函数的持锁证明；按约定把写调用直接写在锁回调或 TX 函数体里，用 for…of + await，确需并发的把并发体抽成登记的 TX 函数再在锁回调里 await）';
function lockEvidence(h, nodes, txFns) {
  if (inLockCallback(nodes, h.litStart)) return { ok: true, via: 'lock-callback' };
  const f = innermostFn(nodes, h.litStart);
  const inOuterLock = inRanges(lockCallbackRanges(nodes), h.litStart);   // 仅用于挑提示文字：最近函数不是锁回调，但更外层有锁回调
  if (!f) return { ok: false, why: '写语句不在任何 withWriteLock(…) 回调之内，也不在任何函数里' };
  const fn = namedFnAt(nodes, f);
  if (!fn) return { ok: false, why: inOuterLock ? `写语句不在 withWriteLock(…) 回调本身，而在其内嵌套的匿名函数里${NESTED_HINT}` : '写语句不在 withWriteLock(…) 回调之内，所在的最近函数是匿名函数（不是具名的 TX 函数）' };
  if (!txFns.some(t => t.file === h.file && t.name === fn.name)) return { ok: false, why: `写语句不在 withWriteLock(…) 回调${inOuterLock ? '本身（它在回调内嵌套的具名函数里）' : '之内'}；所在函数 ${fn.name} 也没有登记在 TX_FUNCTIONS` };
  // 已登记的事务内函数：它是否真的只在锁内被调用，不在这里（只看一层）判，而由 txGraphIssues 对每个 TX_FUNCTIONS 条目走完整调用图统一核对（C1a1 修复批 3 · M-2）；
  //   图核对不通过会单独报 LOCK_OUTSIDE，所以这里只确认「写点的最近函数就是登记过的事务内函数」。
  return { ok: true, via: 'tx-function' };
}

/**
 * 事务内函数的完整调用图核对（修复批 3 · M-2）。对本文件里登记的**每个** TX_FUNCTIONS 条目（含没有直接 SQL 写点的中转函数）：
 *   · 必须是本文件里唯一的具名函数声明；不得被当作值引用（传参 / 赋值 / 导出）；必须至少有一个调用点；
 *   · 每个调用点要么在有效的锁回调内（isLock / 内联 .scoped(…)(…) 的回调），要么在另一个（或自己的）TX_FUNCTIONS 函数体内（图里的一条边），否则它是锁外的外部入口 → 判红；
 *   · 可达性：从「在锁回调内被调用」的函数出发沿边传播，每个 TX_FUNCTIONS 函数都必须被到达——否则它只被锁外代码或互相调用的闭环（没有任何锁内入口）调用。
 *   循环调用（强连通分量）因此按整体核对：分量里每个函数的外部入口都在锁内、且至少一个入口在锁内。返回问题文字数组。
 */
function txGraphIssues(rel, nodes, txFns, lineOf) {
  const mine = txFns.filter(t => t.file === rel);
  const out = [];
  if (mine.length === 0) return out;
  const names = mine.map(t => t.name);
  const bodyOf = (pos) => {   // pos 的最近函数若恰是某个 TX 函数本身，返回它的名字；位于其中嵌套的匿名 / 其他函数里返回 null（不继承，修复批 4 · M-2）
    const nf = namedFnAt(nodes, innermostFn(nodes, pos));
    return nf && names.includes(nf.name) ? nf.name : null;
  };
  const nestedUnderTx = (pos) => nodes.namedFns.some(f => names.includes(f.name) && f.start <= pos && pos < f.end);   // 仅用于挑提示文字
  const reached = new Set();
  const edges = new Map();   // 调用者 TX 函数 → 被调 TX 函数集合
  for (const t of mine) {
    const decls = nodes.namedFns.filter(f => f.name === t.name);
    if (decls.length !== 1) { out.push({ code: 'LOCK_OUTSIDE', msg: `TX_FUNCTIONS 登记的 ${t.name} 在 ${rel} 里${decls.length === 0 ? '找不到具名函数声明' : `有 ${decls.length} 处声明（须唯一）`}` }); continue; }
    // C1f2 Q33-A1（codex 85 H-1）：登记的事务内函数必须声明为 async（中转函数也一样），不论有没有直接 SQL 写点。
    //   非 async 的 Promise 转发写法（function relay() { return tx(); }）里，relay() 的调用点不受 TX_CALL_NOT_AWAITED 约束，
    //   外层裸调 relay() 就能在内部异步写完成前 COMMIT 并放锁；硬门：同步函数不许登记，从源头消掉这条逃逸路径。
    if (!decls[0].isAsync) out.push({ code: 'TX_FN_NOT_ASYNC', msg: `TX_FUNCTIONS 登记的 ${t.name}（${rel}:${lineOf(decls[0].start)}）没有声明为 async：登记的事务内函数必须是 async 函数（中转函数也一样），同步函数无法证明其调用者等待了内部的写；改成 async function / async 箭头函数，调用点写 await` });
    const sites = nodes.calls.filter(c => c.name === t.name);
    if (sites.length === 0) out.push({ code: 'LOCK_OUTSIDE', msg: `事务内函数 ${t.name}（${rel}）没有任何调用点，无法证明它只在锁内被调用` });
    const valueRefs = nodes.idRefs.filter(r => r.name === t.name && r.start !== decls[0].declId && !sites.some(c => c.start === r.start));
    if (valueRefs.length > 0) out.push({ code: 'LOCK_OUTSIDE', msg: `事务内函数 ${t.name}（${rel}）被当作值引用（传参 / 赋值 / 导出，共 ${valueRefs.length} 处），无法枚举调用点` });
    for (const c of sites) {
      const caller = bodyOf(c.start);
      if (caller) { if (!edges.has(caller)) edges.set(caller, new Set()); edges.get(caller).add(t.name); }
      if (inLockCallback(nodes, c.start)) reached.add(t.name);
      else if (!caller) out.push({ code: 'LOCK_OUTSIDE', msg: `事务内函数 ${t.name} 在 ${rel}:${lineOf(c.start)} 有一个锁外的外部调用入口（既不在 withWriteLock(…) 回调本身之内，也不在任何 TX_FUNCTIONS 函数体本身之内）${inRanges(lockCallbackRanges(nodes), c.start) || nestedUnderTx(c.start) ? NESTED_HINT : ''}` });
      // C1f2 A2：异步事务内函数的每个调用点必须被等待（调用表达式是 await 的参数，或是 return 语句 / 箭头函数表达式体的直接值）。
      //   漏 await ⇒ 外层可以在它的写语句还没执行完时 COMMIT 并放锁，后续写语句落在提交之后（自动提交）——静态上「在锁回调里」不等于「在锁的生命周期内」。
      //   同步函数已由上面的 TX_FN_NOT_ASYNC 拒绝登记，所以这条对全部登记函数成立；残余：return 出去的 Promise 由谁等待，不逐层追到锁回调（威胁模型：诚实实现）。
      const key = `${c.start}:${c.end}`;
      if (!nodes.awaitedCalls.has(key) && !nodes.returnedCalls.has(key)) {
        out.push({ code: 'TX_CALL_NOT_AWAITED', msg: `事务内函数 ${t.name} 在 ${rel}:${lineOf(c.start)} 的调用没有被等待（调用表达式既不是 await 的参数，也不是 return 语句 / 箭头函数表达式体的直接值）：外层可能在它的写语句完成前 COMMIT 并放锁；写成 await ${t.name}(…)` });
      }
    }
  }
  const queue = [...reached];
  while (queue.length) { const f = queue.pop(); for (const g of (edges.get(f) || [])) if (!reached.has(g)) { reached.add(g); queue.push(g); } }
  for (const t of mine) if (!reached.has(t.name)) out.push({ code: 'LOCK_OUTSIDE', msg: `事务内函数 ${t.name}（${rel}）从任何锁内入口都到达不了：它只被锁外代码，或互相调用且没有锁内入口的闭环调用` });
  return out;
}

// SQL 注释剥离：单引号字符串内的 `--` `/*` 不算注释
function stripSqlComments(sql) {
  let out = '';
  for (let i = 0; i < sql.length;) {
    const ch = sql[i];
    if (ch === "'") {
      let j = i + 1;
      while (j < sql.length) { if (sql[j] === "'") { if (sql[j + 1] === "'") { j += 2; continue; } break; } j++; }
      out += sql.slice(i, j + 1); i = j + 1; continue;
    }
    if (ch === '-' && sql[i + 1] === '-') { while (i < sql.length && sql[i] !== '\n') i++; continue; }
    if (ch === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); i = e < 0 ? sql.length : e + 2; out += ' '; continue; }
    out += ch; i++;
  }
  return out;
}

function unifyPlaceholders(s) {
  return s.replace(/(?<![\w'])[:@][A-Za-z_]\w*/g, '?').replace(/\$\d+(?![\w])/g, '?');
}

// 匹配用：插值表达式换成中性占位；哈希用：插值保留表达式原文（空白压缩）
function sqlForMatch(lit) {
  let s = '';
  lit.vpieces.forEach((p, i) => { s += stripSqlComments(p); if (i < lit.exprs.length) s += ' \u0001 '; });
  return s;
}
function normalizedSql(lit) {
  let s = '';
  lit.pieces.forEach((p, i) => {
    s += unifyPlaceholders(stripSqlComments(p));
    if (i < lit.exprs.length) s += '${' + lit.exprs[i].replace(/\s+/g, ' ').trim() + '}';
  });
  return s.replace(/\s+/g, ' ').trim();
}
function hashOf(norm) { return crypto.createHash('sha1').update(norm).digest('hex').slice(0, 12); }

function smallestEnclosing(list, pos) {
  let best = null;
  for (const r of list) if (r.start <= pos && pos < r.end && (!best || r.start > best.start)) best = r;
  return best;
}
function largestEnclosing(list, pos) {
  let best = null;
  for (const r of list) if (r.start <= pos && pos < r.end && (!best || r.end - r.start > best.end - best.start)) best = r;
  return best;
}
const inRange = (list, r) => list.some(x => x.start >= r.start && x.end <= r.end);

/**
 * files: Map<relPath, text>；registry 默认用本文件 REGISTRY。
 * 返回 { issues:[{code,msg,key?}], hits:[{file,line,kind,where,hash,cls,scope,sqlHead}], testInserts, stats }
 */
function analyze(files, registry = REGISTRY, coverage = loadCoverage(), lockCfg = defaultLockCfg()) {
  const issues = [];
  const hits = [];
  const testInserts = [];
  const changeLogCalls = [], bumpSites = [], allRoutes = new Set();   // ⑦ 待入锁名单的静态侧宿主（见文件头）
  const lockOnlyCalls = [];   // ⑦(c) LOCK_ONLY_CALLEES 的调用点（跨文件，按裸标识符名或非计算属性的成员名）
  const precheckIssues = [];  // ⑦(d) 锁的 precheck 实参内出现的写（PRECHECK_WRITE）
  const lockOnlyNames = new Set((lockCfg.lockOnly || []).map(s => s.name));
  const reentrantNames = new Set(LOCK_REENTRANT_CALLEES.map(s => s.name));
  const reentrantCalls = [];  // ⑦(e) LOCK_REENTRANT_CALLEES 的调用点（会再次取锁的路由级助手）
  const relList = [...files.keys()];
  if (relList.length < 1) issues.push({ code: 'SCAN_FACE', msg: '扫描面为空' });
  if (!files.has(SRV)) issues.push({ code: 'SCAN_FACE', msg: `扫描面缺少 ${SRV}` });

  for (const rel of relList) {
    const src = files.get(rel);
    const p = parseSource(src);
    if (p.error) { issues.push({ code: 'PARSE', msg: `${rel} 无法解析（不静默跳过）：${p.error}` }); continue; }
    const nodes = collectNodes(p.ast, p.masked, rel);
    const lineOf = buildLineIndex(src);
    if (rel === OFFLINE_FILE && (/\bexports\b/.test(p.masked) || nodes.routes.length)) {
      issues.push({ code: 'OFFLINE_ENTRY', msg: `${rel} 离线入口不得导出或注册服务路由` });
    }
    if (rel !== OFFLINE_FILE && nodes.literals.some(l => sqlForMatch(l).includes('migrate-retire-task-pool'))) {
      issues.push({ code: 'OFFLINE_ENTRY', msg: `${rel} 在线扫描面不得引用固定离线迁移入口` });
    }
    for (const r of nodes.routes) allRoutes.add(r.key);
    const inLockAt = (pos) => lockEvidence({ file: rel, litStart: pos }, nodes, lockCfg.txFunctions).ok;   // 该位置是否在共用写锁内（回调或 TX 函数）
    for (const c of nodes.calls) {
      if (c.name !== 'insertModelChangeLog') continue;
      const rt = smallestEnclosing(nodes.routes, c.start);
      changeLogCalls.push({ file: rel, line: lineOf(c.start), where: rt ? rt.key : null, inLock: inLockAt(c.start) });
    }
    for (const c of nodes.calls) {
      // 裸标识符调用 f(…) 与非计算属性的成员调用 x.f(…) 都按名字匹配（不做绑定核对：多判红只会让人去改写法，不会放行）
      const calleeName = c.name || c.memberName;
      if (!calleeName || !lockOnlyNames.has(calleeName)) continue;
      const rt = smallestEnclosing(nodes.routes, c.start);
      lockOnlyCalls.push({ name: calleeName, file: rel, start: c.start, line: lineOf(c.start), where: rt ? rt.key : null, inLock: inLockAt(c.start) });
    }
    for (const c of nodes.calls) {   // ⑦(e) 持锁代码里调用「会再次取锁」的路由级助手（自锁）
      const calleeName = c.name || c.memberName;
      if (!calleeName || !reentrantNames.has(calleeName)) continue;
      // 词法包含（C1b1 修复批 MED-1）：「禁止在锁内调用」是否命中要按「宽」判，不能用 inLockAt 的「最近一层函数」（那是为「必须在锁内」的证明设计的，嵌套函数当锁外是保守方向；
      //   用在禁止规则上方向反了，嵌套的 map / then 回调与具名预检函数都会漏判）。命中 = 位于任一锁回调（fn / 内联 precheck）、precheckRanges（含 PRECHECK_FUNCTIONS 具名预检函数体）、
      //   或同文件任一 TX_FUNCTIONS 函数体的词法范围内，任意嵌套深度。
      const txBodies = nodes.namedFns.filter(f => lockCfg.txFunctions.some(t => t.file === rel && t.name === f.name));
      const lexIn = inRanges(lockCallbackRanges(nodes), c.start) || inRanges(precheckRanges(nodes), c.start) || inRanges(txBodies, c.start);
      reentrantCalls.push({ name: calleeName, file: rel, line: lineOf(c.start), inLock: lexIn });
    }
    for (const pf of PRECHECK_FUNCTIONS) {   // ⑦(d) PRECHECK_FUNCTIONS 登记的函数必须是该文件里唯一的具名函数声明（否则登记过期 / 判不了）
      if (pf.file !== rel) continue;
      const decls = nodes.namedFns.filter(f => f.name === pf.name);
      if (decls.length !== 1) issues.push({ code: 'REGISTRY_BAD', msg: `PRECHECK_FUNCTIONS 登记的 ${pf.name} 在 ${rel} 里${decls.length === 0 ? '找不到具名函数声明' : `有 ${decls.length} 处声明（须唯一）`}` });
    }
    // ⑦(d) precheck 里禁止调用的名字 = PRECHECK_FORBIDDEN_CALLS ∪ LOCK_ONLY_CALLEES 的名字 ∪ 同文件 TX_FUNCTIONS 的名字（C1b1 修复批 LOW-1：这些函数都「只许在事务体里调用」，预检在 BEGIN 之前、事务之外）
    const precheckForbidden = new Set([...PRECHECK_FORBIDDEN_CALLS, ...lockOnlyNames, ...lockCfg.txFunctions.filter(t => t.file === rel).map(t => t.name)]);
    for (const c of nodes.calls) {   // ⑦(d) precheck 实参内的变更日志 / 递增调用（按裸标识符名或非计算属性的成员名）
      const calleeName = c.name || c.memberName;
      if (!calleeName || !precheckForbidden.has(calleeName) || !inRanges(precheckRanges(nodes), c.start)) continue;
      precheckIssues.push(`${rel}:${lineOf(c.start)} ${calleeName}( 出现在共用写锁的 precheck（第 4 个实参）里`);
    }
    for (const m of txGraphIssues(rel, nodes, lockCfg.txFunctions, lineOf)) issues.push({ code: m.code, msg: m.msg });   // TX_FUNCTIONS 完整调用图（M-2）+ 调用点须被等待（C1f2 A2）
    // bumpConfigRev( 调用点（绑定到 config-rev 模块的那些）：MECH 助手的"被调用处"，用来推导 TAG_HOSTS['tag:bump-helper'] 与 derived（MED-3a）
    for (const c of nodes.bumpCalls) {
      const rt = smallestEnclosing(nodes.routes, c.start);
      bumpSites.push({ file: rel, line: lineOf(c.start), where: rt ? rt.key : null, inLock: inLockAt(c.start) });
    }
    const tags = p.comments
      .filter(c => !c.block)
      .map(c => { const m = TAG_RE.exec(c.text); return m ? { label: m[1], start: c.start, line: lineOf(c.start), used: false } : null; })
      .filter(Boolean);
    const labelSeen = new Set();
    for (const t of tags) {
      if (labelSeen.has(t.label)) issues.push({ code: 'TAG_DUP', msg: `${rel}:${t.line} mc-write 标签重名：${t.label}` });
      labelSeen.add(t.label);
    }

    const fileHits = [];
    for (const lit of nodes.literals) {
      const sql = sqlForMatch(lit);
      const protectedWrites = [...sql.matchAll(PROTECTED_WRITE_RE)];
      for (const m of protectedWrites) {
        if (rel !== OFFLINE_FILE) issues.push({ code: 'PROTECTED_PATH_WRITER', msg: `${rel}:${lineOf(lit.start)} mc_protected_paths 只允许固定离线迁移入口写入` });
        if (m[1].toUpperCase().replace(/\s+/g, ' ') !== 'INSERT INTO' || UPSERT_RE.test(sql)) {
          issues.push({ code: 'PROTECTED_APPEND_ONLY', msg: `${rel}:${lineOf(lit.start)} mc_protected_paths 只准普通 INSERT，禁止改写或删除` });
        }
      }
      // #121 C1c1：版本包只追加。普通 INSERT 也必须登记、持锁；拒绝所有冲突改写 / 替换 / 更新 / 删除。
      VERSION_WRITE_RE.lastIndex = 0;
      const vw = [...sql.matchAll(VERSION_WRITE_RE)];
      for (const m of vw) {
        if (m[1].toUpperCase().replace(/\s+/g, ' ') !== 'INSERT INTO' || UPSERT_RE.test(sql)) {
          issues.push({ code: 'VERSION_APPEND_ONLY', msg: `${rel}:${lineOf(lit.start)} model_versions 只允许普通 INSERT，不允许 ${m[1]} / UPSERT` });
        } else {
          VERSION_INSERT_RE.lastIndex = 0;
          const vm = VERSION_INSERT_RE.exec(sql.slice(m.index));
          const cols = vm && vm[1].split(',').map(s => s.trim().replace(/["'`\[\]]/g, '').toLowerCase());
          if (!cols || !cols.includes('config_snapshot') || !cols.includes('config_mode')) issues.push({ code: 'VERSION_SNAPSHOT', msg: `${rel}:${lineOf(lit.start)} model_versions INSERT 必须写 config_snapshot 与 config_mode` });
        }
      }
      if (PRECHECK_WRITE_LITERAL_RE.test(sql) && inRanges(precheckRanges(nodes), lit.start)) {   // ⑦(d) 硬门：precheck 内任何以写动词开头的字面量
        const prt = smallestEnclosing(nodes.routes, lit.start);
        precheckIssues.push(`${rel}:${lineOf(lit.start)} 以写动词开头的 SQL 字面量（${sql.trim().slice(0, 40).replace(/\s+/g, ' ')}…）出现在共用写锁的 precheck（第 4 个实参）里${prt ? `（路由 ${prt.key}）` : ''}`);
      }

      // model_test_records INSERT 列清单
      TEST_INSERT_RE.lastIndex = 0;
      let tm;
      while ((tm = TEST_INSERT_RE.exec(sql))) {
        const cols = tm[1] === undefined ? null : tm[1].split(',').map(s => s.trim().replace(/["'`\[\]]/g, '').toLowerCase());
        const tr = smallestEnclosing(nodes.routes, lit.start);
        testInserts.push({ file: rel, line: lineOf(lit.start), hasConfigRev: !!cols && cols.includes('config_rev'), noList: cols === null, where: tr ? tr.key : null, inLock: inLockAt(lit.start) });
        if (inRanges(precheckRanges(nodes), lit.start)) precheckIssues.push(`${rel}:${lineOf(lit.start)} INSERT INTO model_test_records 出现在共用写锁的 precheck（第 4 个实参）里`);
      }

      // data_models 写语句
      const kinds = [];
      for (const [kind, re] of WRITE_PATTERNS) {
        re.lastIndex = 0;
        let m;
        while ((m = re.exec(sql))) kinds.push(kind);
      }
      const offlineWrites = rel === OFFLINE_FILE ? [...sql.matchAll(OFFLINE_WRITE_RE)] : [];
      for (const m of offlineWrites) kinds.push(m[1].toUpperCase().split(/\s+/)[0]);
      if (rel === OFFLINE_FILE && (kinds.length || protectedWrites.length || vw.length) &&
          (lit.pieces.length !== 1 || /;\s*\S/.test(sql.trim().replace(/;$/, '')) || lit.pieces.join('\u0000') !== lit.vpieces.join('\u0000'))) {
        issues.push({ code: 'OFFLINE_SQL_FORM', msg: `${rel}:${lineOf(lit.start)} 离线写只认单条无插值、无转义的 SQL 字面量` });
      }
      if (kinds.length === 0 && /\bdata_models\b/i.test(sql) && UPSERT_RE.test(sql)) kinds.push('UPSERT');
      // ④ 兜底：写动词 + data_models 命中、却不在五类主模式的同一位置 → 扫描面有洞（别名 / WITH 前缀 / 多语句等）
      const holes = findHoles(sql, HOLE_DM_RE, WRITE_PATTERNS.map(x => x[1]))
        .concat(findHoles(sql, HOLE_TR_RE, [TEST_INSERT_RE]));
      for (const snippet of holes) {
        issues.push({ code: 'SCAN_HOLE', msg: `${rel}:${lineOf(lit.start)} 写动词 + data_models / model_test_records 出现在五类匹配模式之外（如带别名 / WITH 前缀 / 多语句）——扫描面有洞，须改写或扩充模式：${snippet}` });
      }
      // ④ 求值后的字符串值用于匹配、源码原文只用于哈希；二者不一致（含转义 / 行续接）且该字面量是写点 → 判红（原文哈希与真实语句脱钩）
      const lit_is_write = kinds.length > 0 || vw.length > 0 || holes.length > 0 || testInserts.some(t => t.file === rel && t.line === lineOf(lit.start));
      if (lit_is_write && lit.pieces.join('\u0000') !== lit.vpieces.join('\u0000')) {
        issues.push({ code: 'SCAN_HOLE', msg: `${rel}:${lineOf(lit.start)} 写 data_models / model_test_records 的字符串字面量含转义或行续接（求值后与源码原文不一致，登记哈希与真实语句脱钩）——须改写成无转义形式：${sql.trim().slice(0, 80).replace(/\s+/g, ' ')}` });
      }
      if (kinds.length === 0) continue;
      const norm = normalizedSql(lit);
      const hash = hashOf(norm);
      for (const kind of kinds) fileHits.push({ file: rel, lit, kind, hash, norm, line: lineOf(lit.start) });
    }

    // 离线日志仍复用 await writeModelChangeLog；每个调用是单独的哈希登记项，绝不整文件放过 helper。
    if (rel === OFFLINE_FILE) for (const c of nodes.calls) {
      if ((c.name || c.memberName) !== 'writeModelChangeLog') continue;
      const norm = src.slice(c.start, c.end).replace(/\s+/g, ' ').trim();
      fileHits.push({ file: rel, lit: { start: c.start, end: c.end }, kind: 'CALL', hash: hashOf(norm), norm, line: lineOf(c.start) });
    }

    // 标签关联：每个写点取「其上方、上一个写点之后、8 行以内」最近的一条未用标签
    fileHits.sort((a, b) => a.lit.start - b.lit.start);
    let prevStart = -1;
    for (const h of fileHits) {
      const route = smallestEnclosing(nodes.routes, h.lit.start);
      let tag = null;
      for (const t of tags) if (!t.used && t.start < h.lit.start && t.start > prevStart && h.line - t.line <= 8) tag = t;
      if (tag) tag.used = true;
      prevStart = Math.max(prevStart, h.lit.start);
      let where, scope;
      if (route) {
        // 作用域 = 包含该字面量的最内层函数（与带标签写点一致），且该函数须位于路由注册调用之内；
        // 找不到这样的函数 → 空作用域（A 类必判红），不退回「整个路由调用」（那会让兄弟中间件里的递增调用放行本处理器）
        where = route.key;
        const fn = smallestEnclosing(nodes.functions, h.lit.start);
        scope = (fn && fn.start >= route.start && fn.end <= route.end) ? { start: fn.start, end: fn.end } : { start: route.start, end: route.start };
      }
      else if (tag) {
        where = `tag:${tag.label}`;
        const fn = smallestEnclosing(nodes.functions, h.lit.start);   // 最内层函数（方案：带标签写点「所在函数体」）
        scope = fn ? { start: fn.start, end: fn.end } : { start: 0, end: src.length };
      } else {
        where = null; scope = null;
      }
      hits.push({ file: rel, line: h.line, kind: h.kind, where, hash: h.hash, scope, sqlHead: h.norm.slice(0, 90), inlineBump: h.lit.inlineBump, litStart: h.lit.start, litEnd: h.lit.end, nodes });
    }
    for (const t of tags) if (!t.used) issues.push({ code: 'ORPHAN_TAG', msg: `${rel}:${t.line} mc-write 标签「${t.label}」没有对应的写点（其下 8 行内无 data_models 写语句，或已被更近的标签占用）` });
  }

  for (const t of lockCfg.txFunctions) if (!files.has(t.file)) issues.push({ code: 'LOCK_OUTSIDE', msg: `TX_FUNCTIONS 登记的文件 ${t.file}（函数 ${t.name}）不在扫描面里` });
  for (const pf of PRECHECK_FUNCTIONS) if (!files.has(pf.file)) issues.push({ code: 'REGISTRY_BAD', msg: `PRECHECK_FUNCTIONS 登记的文件 ${pf.file}（函数 ${pf.name}）不在扫描面里` });
  // ① 双向相等（多重集）
  const pool = registry.map((e, i) => ({ e, i, used: false }));
  for (const h of hits) {
    if (h.where === null) {
      h.entry = null;
      issues.push({ code: 'UNREGISTERED', key: `${h.file}|<无路由无标签>|${h.hash}`, msg: `${h.file}:${h.line} ${h.kind} data_models 写入点既不在路由处理器内、上方也没有 \`// mc-write: <标签>\` 注释，无法登记（hash=${h.hash}）：${h.sqlHead}` });
      continue;
    }
    const slot = pool.find(s => !s.used && s.e.file === h.file && s.e.where === h.where && s.e.hash === h.hash);
    if (!slot) {
      h.entry = null;
      issues.push({ code: 'UNREGISTERED', key: `${h.file}|${h.where}|${h.hash}`, msg: `${h.file}:${h.line} 未登记的 ${h.kind} data_models 写入点 [${h.where}] hash=${h.hash}：${h.sqlHead}` });
      continue;
    }
    slot.used = true; h.entry = slot.e;
  }
  for (const s of pool) {
    if (!s.used) issues.push({ code: 'REGISTRY_STALE', key: `${s.e.file}|${s.e.where}|${s.e.hash}`, msg: `登记表第 ${s.i + 1} 条在源码中找不到：${s.e.file} [${s.e.where}] hash=${s.e.hash}（${s.e.why}）` });
  }
  for (const s of pool) {
    if (!['A', 'B', 'MECH'].includes(s.e.cls)) issues.push({ code: 'REGISTRY_BAD', msg: `登记表第 ${s.i + 1} 条分类必须是 A / B / MECH` });
    // MECH（机制豁免）只留给递增助手自己，且至多 1 条：防止把任意写点标成 MECH 绕过 A 类门②
    if (s.e.cls === 'MECH' && !(s.e.file === 'wbs-server/routes/model-center/config-rev.js' && s.e.where === 'tag:bump-helper')) issues.push({ code: 'REGISTRY_BAD', msg: `登记表第 ${s.i + 1} 条：MECH 只允许登记 config-rev.js 的 tag:bump-helper` });
    if (!s.e.why || !String(s.e.why).trim()) issues.push({ code: 'REGISTRY_BAD', msg: `登记表第 ${s.i + 1} 条缺理由` });
  }

  // ② A 类：作用域内必须出现 bumpConfigRev( 调用或 CONFIG_REV_BUMP_SQL 引用
  for (const h of hits) {
    if (!h.entry || h.entry.cls !== 'A') continue;
    // 递增形态（绑定级）：inline = 本语句模板字面量的某个插值恰为 Identifier(CONFIG_REV_BUMP_SQL) 且绑定来自 config-rev 模块；
    // call = 处理器内有 callee 绑定到 config-rev 模块导出的 bumpConfigRev( 调用
    const form = h.entry.form;
    let ok, need;
    if (form === 'inline') { ok = h.inlineBump === true; need = '本语句内插入 ${CONFIG_REV_BUMP_SQL}（插值恰为该标识符，且绑定来自 config-rev 模块的 require / 解构）'; }
    else if (form === 'call') { ok = inRange(h.nodes.bumpCalls, h.scope); need = 'bumpConfigRev( 调用（裸标识符，绑定来自 config-rev 模块的 require / 解构；成员调用 / 局部同名 / 遮蔽不算）'; }
    else { ok = false; need = '登记 form（inline / call）'; }
    h.bumped = ok;
    if (!ok) issues.push({ code: 'A_NO_BUMP', key: `${h.file}|${h.where}`, msg: `${h.file}:${h.line} A 类写入点 [${h.where}]（form=${form}）所在处理器 / 函数体内缺少：${need}` });
  }

  // ③ model_test_records INSERT 必须写 config_rev
  for (const t of testInserts) {
    if (!t.hasConfigRev) issues.push({ code: 'TEST_RECORD_NO_REV', msg: `${t.file}:${t.line} INSERT INTO model_test_records ${t.noList ? '没有列清单' : '的列清单不含 config_rev'}` });
  }

  // ③⁺ A 类覆盖契约：登记表 A 类 (file, route, hash) 多重集与契约文件 entries 全等（缺一条或多一条都判红）
  if (coverage.error) issues.push({ code: 'A_COVERAGE', msg: `A 类覆盖契约文件不可用（前提硬门）：${coverage.error}` });
  else {
    const count = (arr) => { const m = new Map(); for (const k of arr) m.set(k, (m.get(k) || 0) + 1); return m; };
    const reg = count(registry.filter(e => e.cls === 'A').map(e => `${e.file}|${e.where}|${e.hash}`));
    const cov = count(coverage.entries.map(e => `${e.file}|${e.route}|${e.hash}`));
    const onlyReg = [], onlyCov = [];
    for (const [k, n] of reg) for (let i = 0; i < n - (cov.get(k) || 0); i++) onlyReg.push(k);
    for (const [k, n] of cov) for (let i = 0; i < n - (reg.get(k) || 0); i++) onlyCov.push(k);
    if (onlyReg.length) issues.push({ code: 'A_COVERAGE', msg: `登记表有 A 类条目但覆盖契约（a-class-coverage.json）没有（须同步补契约与 HTTP 用例）：${onlyReg.join('；')}` });
    if (onlyCov.length) issues.push({ code: 'A_COVERAGE', msg: `覆盖契约（a-class-coverage.json）有条目但登记表没有对应 A 类条目：${onlyCov.join('；')}` });
  }

  // ⑦ 持锁断言框架
  // 7a. REGISTRY 的 lock / until 字段合法
  registry.forEach((e, i) => {
    const tag = `登记表第 ${i + 1} 条（${e.file} [${e.where}]）`;
    if (!LOCK_STATES.includes(e.lock)) issues.push({ code: 'REGISTRY_BAD', msg: `${tag} lock 必须是 ${LOCK_STATES.join(' / ')}，实际 ${JSON.stringify(e.lock)}` });
    else if (e.lock === 'pending' && !UNTIL_ENUM.includes(e.until)) issues.push({ code: 'REGISTRY_BAD', msg: `${tag} lock: 'pending' 必须带 until（${UNTIL_ENUM.join(' / ')}），实际 ${JSON.stringify(e.until)}` });
    else if (e.lock !== 'pending' && e.until !== undefined) issues.push({ code: 'REGISTRY_BAD', msg: `${tag} lock: '${e.lock}' 不应再带 until（${JSON.stringify(e.until)}）` });
    else if (e.lock === 'derived' && e.cls !== 'MECH') issues.push({ code: 'REGISTRY_BAD', msg: `${tag} lock: 'derived' 只给 MECH 条目（由宿主路由的锁状态推导），实际 cls=${e.cls}` });
    if (e.lock === 'offline' && (e.file !== OFFLINE_FILE || e.cls !== 'B' || !/^tag:migration-[\w-]+$/.test(e.where || ''))) {
      issues.push({ code: 'OFFLINE_REGISTRY', msg: `${tag} offline 只准固定离线入口的 B 类 migration-* 标签及逐条 SQL / 调用哈希登记` });
    }
    if (e.file === OFFLINE_FILE && e.lock !== 'offline') issues.push({ code: 'OFFLINE_REGISTRY', msg: `${tag} 固定离线入口须如实登记 offline，不准伪装在线持锁 / pending` });
  });
  // 7a'. C7 封闭清单（M3）：REGISTRY 里 until: 'C7' 的写点 (where|hash) 恰为 C7_WRITES
  {
    const got = registry.filter(e => e.lock === 'pending' && e.until === 'C7').map(e => `${e.where}|${e.hash}`).sort();
    const want = C7_WRITES.slice().sort();
    if (JSON.stringify(got) !== JSON.stringify(want)) {
      const extra = got.filter(x => !want.includes(x));
      const missing = want.filter(x => !got.includes(x));
      issues.push({ code: 'REGISTRY_BAD', msg: `until: 'C7' 是封闭清单（只减不增，随 C7 删除任务池旧路径）：REGISTRY 里 C7 的写点必须恰为 C7_WRITES 的 ${want.length} 个；多出 [${extra.join('；')}]，缺少 [${missing.join('；')}]（共 ${got.length} 个）` });
    }
  }
  // 7b'. MECH（bumpConfigRev 助手）的推导（修复批 2 · MED-3a）：从 `bumpConfigRev(` 调用点推导，不靠手写的 TAG_HOSTS 自证
  //   · 每个锁外调用点（不在 withWriteLock 回调 / TX 函数内）所在路由必须登记在 TAG_HOSTS['tag:bump-helper']，否则 LOCK_OUTSIDE；不在任何路由内的锁外调用点同样 LOCK_OUTSIDE；
  //   · TAG_HOSTS['tag:bump-helper'] 与「锁外调用点所在路由」的集合双向相等（多出 = 过期登记，缺少 = 上一条），否则 PENDING_MISMATCH；
  //   · lock: 'derived'（只给 bump-helper）要求没有任何锁外调用点；对称地，bump-helper 仍标 pending 而已没有锁外调用点 → REGISTRY_BAD 要求改 derived（防止标记滞后，C1f1 验收用）。
  {
    const unlockedBump = bumpSites.filter(s => !s.inLock);
    const hostsBump = lockCfg.tagHosts['tag:bump-helper'] || [];
    for (const s of unlockedBump) {
      if (!s.where) issues.push({ code: 'LOCK_OUTSIDE', msg: `${s.file}:${s.line} bumpConfigRev( 调用点不在共用写锁内，也不在任何路由处理器内（无法登记宿主）` });
      else if (!hostsBump.includes(s.where)) issues.push({ code: 'LOCK_OUTSIDE', msg: `${s.file}:${s.line} bumpConfigRev( 调用点不在共用写锁内，所在路由 ${s.where} 也没有登记在 TAG_HOSTS['tag:bump-helper']（运行时探针按请求键放行，须登记并进待入锁名单）` });
    }
    const want = [...new Set(unlockedBump.map(s => s.where).filter(Boolean))].sort();
    const got = hostsBump.slice().sort();
    if (JSON.stringify(want) !== JSON.stringify(got)) issues.push({ code: 'PENDING_MISMATCH', msg: `TAG_HOSTS['tag:bump-helper'] 与 bumpConfigRev( 锁外调用点所在路由的集合不相等：多出 [${got.filter(k => !want.includes(k)).join('；')}]，缺少 [${want.filter(k => !got.includes(k)).join('；')}]` });
    registry.forEach((e, i) => {
      const tag = `登记表第 ${i + 1} 条（${e.file} [${e.where}]）`;
      if (e.cls === 'MECH' && e.lock === 'pending' && unlockedBump.length === 0) issues.push({ code: 'REGISTRY_BAD', msg: `${tag} MECH 仍标 lock: 'pending'，但 bumpConfigRev( 的调用点已全部在共用写锁内：请改成 lock: 'derived'（去掉 until）` });
      if (e.lock !== 'derived') return;
      if (e.where !== 'tag:bump-helper') issues.push({ code: 'REGISTRY_BAD', msg: `${tag} lock: 'derived' 目前只支持 tag:bump-helper（推导依据是 bumpConfigRev( 的调用点）` });
      else if (unlockedBump.length > 0) issues.push({ code: 'LOCK_OUTSIDE', msg: `${tag} lock: 'derived' 要求 bumpConfigRev( 的调用点全部在共用写锁内，现在还有 ${unlockedBump.length} 个锁外调用点：${unlockedBump.map(s => `${s.file}:${s.line}`).join('；')}` });
    });
  }
  // 7b. lock: 'locked' 的写点必须在共用写锁内
  for (const h of hits) {
    if (!h.entry || h.entry.lock !== 'locked') continue;
    const ev = lockEvidence(h, h.nodes, lockCfg.txFunctions);
    h.lockVia = ev.ok ? ev.via : null;
    if (!ev.ok) issues.push({ code: 'LOCK_OUTSIDE', key: `${h.file}|${h.where}|${h.hash}`, msg: `${h.file}:${h.line} 登记为 lock: 'locked' 的写点 [${h.where}] 不在共用写锁内：${ev.why}` });
  }
  // 7b2. C1a2：变更日志写入的持锁规则（locked / pending 之外的第三类写点——model_change_logs 不是被扫描的表，靠调用点判）
  //   · insertModelChangeLog( 是回调式的「尽力写」：失败不抛、写落在回调里，在锁 / 事务内用它会让这条写逃出锁与回滚——锁回调或 TX 函数内出现 → LOCK_OUTSIDE，改用 await writeModelChangeLog；
  //   · LOCK_ONLY_CALLEES（跨文件）：writeModelChangeLog 的每个调用点必须在锁回调 / TX 函数体内，且至少有一个调用点；
  //   · LOCKED_ROUTES 里的路由：锁外的 model_test_records INSERT / insertModelChangeLog( 调用 → LOCK_OUTSIDE（先于 7c 的「名不副实」REGISTRY_BAD 报，让首条原因是「写点在锁外」）。
  //   · ⑦(d) PRECHECK_WRITE：锁的 precheck（withWriteLock 的第 4 个实参）只许读：里面出现任何 data_models 写语句（不论登记与否）/ model_test_records INSERT / writeModelChangeLog( / bumpConfigRev( / insertModelChangeLog( → PRECHECK_WRITE。
  //     （新 issue 码，不并入 LOCK_OUTSIDE：它们词法上就在锁回调里，LOCK_OUTSIDE 的「不在锁内」说法对不上；预检在 BEGIN 之前、事务之外，写在里面回滚不到它。）
  for (const h of hits) {
    if (inRanges(precheckRanges(h.nodes), h.litStart)) issues.push({ code: 'PRECHECK_WRITE', msg: `${h.file}:${h.line} ${h.kind} data_models 写语句 [${h.where || '无路由'}] 出现在共用写锁的 precheck（第 4 个实参）里：预检在 BEGIN 之前、事务之外，只许读；把写挪进事务体（fn）` });
  }
  for (const m of precheckIssues) issues.push({ code: 'PRECHECK_WRITE', msg: `${m}：预检在 BEGIN 之前、事务之外，只许读；把写挪进事务体（fn）` });
  for (const c of changeLogCalls) {
    if (c.inLock) issues.push({ code: 'LOCK_OUTSIDE', msg: `${c.file}:${c.line} insertModelChangeLog( 是回调式的「尽力写」（失败不抛、写落在回调里），不得出现在共用写锁回调 / 事务内函数里：请改用 await writeModelChangeLog(run, params)（失败抛出，事务内整体回滚）` });
  }
  for (const spec of (lockCfg.lockOnly || [])) {
    if (!files.has(spec.file)) issues.push({ code: 'LOCK_OUTSIDE', msg: `LOCK_ONLY_CALLEES 登记的文件 ${spec.file}（函数 ${spec.name}）不在扫描面里` });
    const sites = lockOnlyCalls.filter(s => s.name === spec.name);
    if (sites.length === 0) issues.push({ code: 'LOCK_OUTSIDE', msg: `LOCK_ONLY_CALLEES 登记的 ${spec.name} 在扫描面里没有任何调用点，无法证明它只在锁内被调用（登记过期？）` });
    for (const s of sites) {
      const offlineLog = s.file === OFFLINE_FILE && spec.name === 'writeModelChangeLog' && hits.some(h => h.file === s.file && h.litStart === s.start && h.kind === 'CALL' && h.entry?.lock === 'offline');
      if (!s.inLock && !offlineLog) issues.push({ code: 'LOCK_OUTSIDE', msg: `${s.file}:${s.line} ${spec.name}( 调用点不在共用写锁回调 / 事务内函数里${s.where ? `（所在路由 ${s.where}）` : ''}：${spec.why}` });
    }
  }
  for (const s of reentrantCalls) {   // ⑦(e) C1b1：持锁代码（锁回调 / precheck / TX 函数体）里调用会再次取锁的路由级助手 → 自锁
    if (!s.inLock) continue;
    const spec = LOCK_REENTRANT_CALLEES.find(x => x.name === s.name);
    issues.push({ code: 'LOCK_REENTRANT', msg: `${s.file}:${s.line} ${s.name}( 出现在共用写锁回调 / precheck / 事务内函数里：它内部再次取同一把不可重入互斥量（自锁，5 秒后报 LOCK_BUSY）——${spec.why}` });
  }
  for (const r of lockCfg.lockedRoutes) {   // LOW-2：登记的路由必须真的在扫描面里注册着（路由改名 / 删除后登记过期，否则该路由的锁外写会从此无人核对）
    if (!allRoutes.has(r)) issues.push({ code: 'REGISTRY_BAD', msg: `LOCKED_ROUTES 登记的路由 ${r} 在源码里找不到（路由改名 / 删除后须同批改 LOCKED_ROUTES）` });
  }
  for (const r of lockCfg.lockedRoutes) {
    for (const t of testInserts) if (t.where === r && !t.inLock) issues.push({ code: 'LOCK_OUTSIDE', msg: `${t.file}:${t.line} 已登记为整条入锁的路由 ${r} 里有锁外的 INSERT INTO model_test_records（写点不在 withWriteLock(…) 回调内）` });
    for (const c of changeLogCalls) if (c.where === r && !c.inLock) issues.push({ code: 'LOCK_OUTSIDE', msg: `${c.file}:${c.line} 已登记为整条入锁的路由 ${r} 里有锁外的 insertModelChangeLog( 调用` });
  }
  // 7c. 待入锁名单（运行时探针放行用）与静态侧互相核对
  {
    const P = (msg) => issues.push({ code: 'PENDING_MISMATCH', msg });
    const pend = lockCfg.pending;
    if (!pend || pend.error) P(`待入锁名单不可用：${pend ? pend.error : '未提供'}`);
    else {
      const keys = pend.list.map(e => e.key);
      keys.forEach((k, i) => { if (keys.indexOf(k) !== i) P(`待入锁名单键重复：${k}`); });
      {   // C7 封闭清单（M3）：名单里 until: 'C7' 的键恰为 C7_KEYS
        const c7 = pend.list.filter(e => e.until === 'C7').map(e => e.key).sort();
        const wantKeys = C7_KEYS.slice().sort();
        if (JSON.stringify(c7) !== JSON.stringify(wantKeys)) P(`待入锁名单的 until: 'C7' 是封闭清单（只减不增）：必须恰为 C7_KEYS 的 ${wantKeys.length} 个键；多出 [${c7.filter(k => !wantKeys.includes(k)).join('；')}]，缺少 [${wantKeys.filter(k => !c7.includes(k)).join('；')}]`);
      }
      for (const e of pend.list) {
        if (typeof e.key !== 'string' || !e.key) { P('待入锁名单有条目缺 key'); continue; }
        if (e.key === 'no-request') P('待入锁名单含裸 no-request（无请求上下文的写不得作为通配放行；要登记写成 no-request:<说明>）');
        if (!UNTIL_ENUM.includes(e.until)) P(`待入锁名单 ${e.key} 的 until 不在枚举内：${JSON.stringify(e.until)}`);
        if (typeof e.reason !== 'string' || !e.reason.trim()) P(`待入锁名单 ${e.key} 缺 reason`);
        if (/model-impl-objects|impl-links/.test(e.key)) P(`待入锁名单含实现对象模块路由 ${e.key}（它们的写入已全部在共用写锁内，不得出现在名单里）`);
      }
      // 静态侧宿主路由：REGISTRY pending 的路由条目 + tag 条目经 TAG_HOSTS 的宿主 + model_test_records INSERT 所在路由 + insertModelChangeLog( 调用点所在路由
      const rawHosts = new Map();   // 不先按 LOCKED_ROUTES 过滤：LOCKED_ROUTES 名实相符要靠它核（MED-3b）
      const addHost = (k, why) => { if (!rawHosts.has(k)) rawHosts.set(k, why); };
      for (const e of registry) {
        if (e.lock !== 'pending') continue;
        if (typeof e.where === 'string' && e.where.startsWith('tag:')) {
          const hs = lockCfg.tagHosts[e.where];
          if (!hs || hs.length === 0) { if (e.where !== 'tag:bump-helper') P(`tag 写点 ${e.where} 没有登记宿主路由（TAG_HOSTS）：运行时探针按请求键放行，无法映射回路由`); }   // bump-helper 的宿主由 bumpConfigRev( 调用点推导并双向核对（7b'），空 = 调用点已全部入锁
          else for (const k of hs) { addHost(k, `${e.where} 的宿主`); if (!allRoutes.has(k)) P(`TAG_HOSTS 登记的宿主路由 ${k}（${e.where}）在源码里找不到`); }
        } else addHost(e.where, 'REGISTRY lock: pending 的路由条目');
      }
      // 推导出的宿主只算锁外的写点：写点已在共用写锁内（回调 / TX 函数）的，不再是 pending 宿主
      for (const t of testInserts) { if (t.inLock) continue; if (t.where) addHost(t.where, 'model_test_records INSERT'); else P(`${t.file}:${t.line} model_test_records INSERT 不在任何路由处理器内，无法映射宿主路由`); }
      for (const c of changeLogCalls) { if (c.inLock) continue; if (c.where) addHost(c.where, 'insertModelChangeLog( 调用点'); else P(`${c.file}:${c.line} insertModelChangeLog( 调用点不在任何路由处理器内，无法映射宿主路由`); }
      // MED-3b：LOCKED_ROUTES 名实相符——登记在里面的路由不得再推出任何 pending 宿主（REGISTRY pending 条目 / 锁外 test-records 写 / 锁外 change-log 调用 / tag 宿主）
      for (const r of lockCfg.lockedRoutes) {
        if (rawHosts.has(r)) issues.push({ code: 'REGISTRY_BAD', msg: `LOCKED_ROUTES 里的 ${r} 名不副实：它仍推出 pending 宿主（${rawHosts.get(r)}）；整条入锁的路由下 REGISTRY 条目必须全部 lock: 'locked'，且没有锁外的 model_test_records 写 / insertModelChangeLog( 调用` });
      }
      const hosts = new Map([...rawHosts].filter(([k]) => !lockCfg.lockedRoutes.includes(k)));
      // LOW-1：REGISTRY 的 until 与待入锁名单同键的 until 一致；tag 条目与其每个 TAG_HOSTS 宿主的 until 一致
      {
        const untilOf = new Map(pend.list.map(e => [e.key, e.until]));
        for (const e of registry) {
          if (e.lock !== 'pending') continue;
          const targets = typeof e.where === 'string' && e.where.startsWith('tag:') ? (lockCfg.tagHosts[e.where] || []) : [e.where];
          for (const k of targets) if (untilOf.has(k) && untilOf.get(k) !== e.until) P(`REGISTRY 条目 [${e.where}] 的 until（${e.until}）与待入锁名单 ${k} 的 until（${untilOf.get(k)}）不一致：同一路由的入锁时点只能有一个口径`);
        }
      }
      for (const k of keys) { if (k.startsWith('no-request:')) continue; if (!hosts.has(k)) P(`待入锁名单的 ${k} 在静态侧找不到对应的 pending 宿主路由（REGISTRY pending 条目 / TAG_HOSTS / model_test_records INSERT / insertModelChangeLog( 调用点）`); }
      for (const [k, why] of hosts) { if (!keys.includes(k)) P(`静态侧有 pending 宿主路由 ${k}（${why}）没有登记在待入锁名单（write-lock-pending.js）里；整条入锁的路由请登记进 LOCKED_ROUTES`); }
    }
  }

  for (const h of hits) delete h.nodes;
  return { issues, hits, testInserts };
}

// A 类覆盖契约文件（②/③⁺）：缺失 / 解析失败 / entries 为空 → error（前提硬门）
const COVERAGE_REL = 'wbs-server/scripts/fixtures/model-gate-contract/a-class-coverage.json';
let coverageCache = null;
function loadCoverage() {
  if (coverageCache) return coverageCache;
  try {
    const j = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, COVERAGE_REL), 'utf8'));
    if (!j || !Array.isArray(j.entries) || j.entries.length === 0) coverageCache = { error: `${COVERAGE_REL} 的 entries 缺失或为空` };
    else if (!j.entries.every(e => e && typeof e.file === 'string' && typeof e.route === 'string' && typeof e.hash === 'string')) coverageCache = { error: `${COVERAGE_REL} 有 entries 条目缺 file / route / hash` };
    else coverageCache = { entries: j.entries };
  } catch (e) { coverageCache = { error: `${COVERAGE_REL} 读取或解析失败：${e.message}` }; }
  return coverageCache;
}

// ───────────────────────────── 读取 git 可见集合 ─────────────────────────────
// 返回 { status, out, stderr, spawnError, error }：status 为进程退出码（异常 / 被信号终止时为 null）；error 非空 = 调用没有成功
function git(args) {
  const r = spawnSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  const stderr = typeof r.stderr === 'string' ? r.stderr : '';
  const out = typeof r.stdout === 'string' ? r.stdout : '';
  const res = { status: r.status, out, stderr, spawnError: r.error ? r.error.message : null };
  if (r.error) res.error = r.error.message;
  else if (r.status !== 0) res.error = `git ${args.join(' ')} 退出码 ${r.status}${stderr ? '：' + stderr.trim() : ''}`;
  return res;
}
// 稀疏检出前提（纯函数，自证复用）：仅两种情形算「未开启」——
//   ① config 退出 0 且输出 false；② config 退出码恰为 1、stderr 为空、无 spawn 异常（= 配置项不存在），且确认在工作树内。
function judgeSparseOff(cfg, inside) {
  if (cfg.spawnError) return { ok: false, detail: `git config 调用异常：${cfg.spawnError}` };
  if (cfg.status === 0) {
    const v = (cfg.out || '').trim();
    return { ok: v === 'false', detail: `core.sparseCheckout=${v}` };
  }
  if (cfg.status === 1) {
    if ((cfg.stderr || '').trim() !== '') return { ok: false, detail: `git config 退出码 1 但有 stderr：${cfg.stderr.trim()}` };
    const insideOk = !!inside && !inside.spawnError && inside.status === 0 && (inside.out || '').trim() === 'true';
    return { ok: insideOk, detail: insideOk ? '配置项不存在（退出码 1、stderr 为空、在工作树内）' : 'git config 退出码 1 但无法确认在工作树内（rev-parse --is-inside-work-tree 非 true）' };
  }
  return { ok: false, detail: `git config 退出码 ${cfg.status}（非 0 / 1）：${(cfg.stderr || '').trim()}` };
}
function loadScanFace() {
  const pre = [];
  const top = git(['rev-parse', '--show-toplevel']);
  const actual = top.out ? path.resolve(top.out.trim()) : null;
  pre.push({ label: '前提：git 仓库根 = 本项目根', ok: !!actual && actual.toLowerCase() === REPO_ROOT.toLowerCase(), detail: top.error || `${actual} vs ${REPO_ROOT}` });
  const sparse = git(['config', '--get', '--bool', 'core.sparseCheckout']);
  const inside = git(['rev-parse', '--is-inside-work-tree']);
  const sj = judgeSparseOff(sparse, inside);
  pre.push({ label: '前提：未开启稀疏检出（仅「退出 0 输出 false」或「退出 1 + stderr 空 + 在工作树内」算通过）', ok: sj.ok, detail: sj.detail });
  const ls = git(['ls-files', '-z', '-c', '-o', '--exclude-standard', '--', 'wbs-server']);
  if (ls.error) return { pre, error: `git ls-files 失败：${ls.error}` };
  const files = new Map();
  for (const rel of ls.out.split('\0')) {
    if (!rel || !SCAN_PATTERNS.some(re => re.test(rel))) continue;
    const full = path.join(REPO_ROOT, rel);
    if (!fs.existsSync(full)) continue; // 已跟踪但工作区已删
    files.set(rel, fs.readFileSync(full, 'utf8'));
  }
  return { pre, files };
}

// ───────────────────────────── 变异自证 ─────────────────────────────
const MUT_ROUTE = "app.get('/__mc_selftest__', (req, res) => { %BODY% });";
function appendRoute(files, body) {
  const m = new Map(files);
  m.set(SRV, files.get(SRV) + '\n' + MUT_ROUTE.replace('%BODY%', body) + '\n');
  return m;
}
function runSelfTest(faceFiles, baseline) {
  const pendingUntil = UNTIL_ENUM.find(x => x !== 'C7');
  const results = [];
  const record = (name, expectCode, filesMut, extra) => {
    let r;
    try { r = analyze(filesMut); } catch (e) { results.push({ name, ok: false, detail: `分析抛异常：${e.message}` }); return; }
    const hit = r.issues.filter(i => i.code === expectCode && (!extra || extra(i)));
    results.push({ name, ok: hit.length > 0, detail: hit.length ? hit[0].msg.slice(0, 160) : `未出现预期的 ${expectCode} 判红；实际 issues=${JSON.stringify(r.issues.map(i => i.code))}` });
  };
  const selfKey = i => (i.key || '').includes('__mc_selftest__') || i.msg.includes('__mc_selftest__') || /hash=/.test(i.msg);

  // C2g：真实在线基线之上构造独立离线入口，既证合法登记能绿，也逐项撤门判红。
  {
    const sql = 'INSERT INTO mc_protected_paths (rel_path, kind, source) VALUES (?, ?, ?)';
    const dmSql = 'UPDATE data_models SET status = ? WHERE id = ?';
    const fixture = (statement = sql, rel = OFFLINE_FILE, suffix = '', entryPatch = {}, useLog = false) => {
      const files = new Map(faceFiles);
      files.delete(OFFLINE_FILE);
      const body = useLog ? 'await writeModelChangeLog(run, entry);' : `await run(${JSON.stringify(statement)});`;
      files.set(rel, `async function migrationTx(run, entry) {\n// mc-write: migration-selftest\n${body}\n}\n${suffix}`);
      const target = analyze(files, REGISTRY.filter(e => e.file !== OFFLINE_FILE)).hits.find(h => h.file === rel && h.where === 'tag:migration-selftest');
      const reg = REGISTRY.filter(e => e.file !== OFFLINE_FILE).concat(target ? [{ file: rel, where: target.where, hash: target.hash, cls: 'B', lock: 'offline', why: 'C2g 合成离线登记', ...entryPatch }] : []);
      return { files, reg, target, result: analyze(files, reg) };
    };
    const expect = (name, value, code) => results.push({ name: `C2g ${name}`, ok: !!value.target && (code ? value.result.issues.some(i => i.code === code) : value.result.issues.length === 0), detail: JSON.stringify(value.result.issues.map(i => i.code)) });
    expect('固定入口已登记普通清单INSERT应绿', fixture());
    expect('固定入口已登记模型状态SQL应绿', fixture(dmSql));
    expect('逐调用登记日志helper应绿', fixture('', OFFLINE_FILE, '', {}, true));
    expect('别的迁移脚本不能登记offline', fixture(dmSql, 'wbs-server/scripts/migrate-other.js'), 'OFFLINE_REGISTRY');
    expect('在线模型模块不能登记offline', fixture(dmSql, 'wbs-server/routes/model-center/offline-selftest.js'), 'OFFLINE_REGISTRY');
    expect('固定入口不能伪装locked', fixture(dmSql, OFFLINE_FILE, '', { lock: 'locked' }), 'OFFLINE_REGISTRY');
    expect('离线登记必须B类', fixture(dmSql, OFFLINE_FILE, '', { cls: 'A', form: 'call' }), 'OFFLINE_REGISTRY');
    expect('离线标签不能借在线标签', fixture(dmSql, OFFLINE_FILE, '', { where: 'tag:publish-parent-online' }), 'OFFLINE_REGISTRY');
    expect('离线入口不导出', fixture(sql, OFFLINE_FILE, 'module.exports = { migrationTx };'), 'OFFLINE_ENTRY');
    expect('离线入口不挂服务路由', fixture(sql, OFFLINE_FILE, "app.get('/__offline__', () => {});"), 'OFFLINE_ENTRY');
    {
      const f = fixture();
      f.files.set(OFFLINE_FILE, f.files.get(OFFLINE_FILE).replace('VALUES (?, ?, ?)', 'VALUES (1, 2, 3)'));
      f.result = analyze(f.files, f.reg);
      expect('离线SQL改动必须重登记哈希', f, 'UNREGISTERED');
    }
    {
      const f = fixture('', OFFLINE_FILE, '', {}, true);
      f.result = analyze(f.files, REGISTRY.filter(e => e.file !== OFFLINE_FILE));
      expect('未登记日志调用仍被持锁门拒绝', f, 'LOCK_OUTSIDE');
    }
    {
      const f = fixture();
      f.files.set(SRV, f.files.get(SRV) + "\nrequire('./scripts/migrate-retire-task-pool');\n");
      f.result = analyze(f.files, f.reg);
      expect('扫描面在线源码不能引用离线入口', f, 'OFFLINE_ENTRY');
    }
    for (const statement of ['DELETE FROM mc_protected_paths', 'UPDATE mc_protected_paths SET source = 1', 'REPLACE INTO mc_protected_paths (rel_path) VALUES (1)', 'INSERT OR REPLACE INTO mc_protected_paths (rel_path) VALUES (1)', sql + ' ON CONFLICT(rel_path) DO UPDATE SET source = 1']) {
      record(`C2g 清单只增不删：${statement}`, 'PROTECTED_APPEND_ONLY', appendRoute(faceFiles, `db.run(${JSON.stringify(statement)});`));
    }
    record('C2g 在线持锁仍不能写保护清单', 'PROTECTED_PATH_WRITER', appendRoute(faceFiles, `return mcLock('protected-self', true, async () => { await dbRunAsync(${JSON.stringify(sql)}); });`));
    for (const statement of ['UPDATE model_test_records SET invalidated = 1', 'INSERT INTO mc_migrations (name) VALUES (?)', 'INSERT INTO model_change_logs (model_id) VALUES (?)']) expect('离线其它DML须登记：' + statement, fixture(statement));
    {
      const f = fixture();
      f.files.set(OFFLINE_FILE, f.files.get(OFFLINE_FILE).replace(JSON.stringify(sql), '`INSERT INTO mc_protected_paths (${cols}) VALUES (?, ?, ?)`'));
      f.result = analyze(f.files, f.reg);
      expect('离线写SQL不得插值', f, 'OFFLINE_SQL_FORM');
    }
    expect('离线写SQL不得多语句', fixture(sql + '; DELETE FROM mc_protected_paths'), 'OFFLINE_SQL_FORM');
  }

  // 六个必答变异
  record('M1 新增未登记的单行 UPDATE data_models SET', 'UNREGISTERED', appendRoute(faceFiles, "db.run(\"UPDATE data_models SET domain = 'x' WHERE id = 1\");"), i => i.key && i.key.includes('__mc_selftest__'));
  record('M2 新增未登记的跨行 UPDATE data_models SET', 'UNREGISTERED', appendRoute(faceFiles, 'db.run(`UPDATE\n      data_models\n      SET domain = ?\n      WHERE id = ?`, [1, 2]);'), i => i.key && i.key.includes('__mc_selftest__'));
  record('M3 新增未登记的 INSERT INTO data_models', 'UNREGISTERED', appendRoute(faceFiles, "db.run(\"INSERT INTO data_models (table_name) VALUES ('x')\");"), i => i.key && i.key.includes('__mc_selftest__'));
  record('M4 新增未登记的 DELETE FROM data_models', 'UNREGISTERED', appendRoute(faceFiles, "db.run('DELETE FROM data_models WHERE id = 1');"), i => i.key && i.key.includes('__mc_selftest__'));

  // #121 C5f：旧路由退役后，在内存副本中保留 call 形态的绑定与持锁自证。
  const withBumpBinding = (src) => src + "\nconst { bumpConfigRev } = require('./routes/model-center/config-rev');\n";
  {
    const where = 'POST /__mc_call_form__';
    const bump = 'await bumpConfigRev(db, [1]);';
    const write = 'await dbRunAsync("UPDATE data_models SET domain = ? WHERE id = ?", ["x", 1]);';
    const fixture = (inside, outside = '') => {
      const files = new Map(faceFiles);
      files.set(SRV, withBumpBinding(faceFiles.get(SRV)) + "\napp.post('/__mc_call_form__', async (req, res) => {" + outside
        + " await mcLock('call-selftest', false, async () => {" + inside + write + "}); });\n");
      return files;
    };
    const good = fixture(bump);
    const hit = analyze(good).hits.find(h => h.file === SRV && h.where === where);
    if (!hit) results.push({ name: '合成 call 写点前提', ok: false, detail: '未找到合成写点' });
    else {
      const entry = { cls: 'A', lock: 'locked', file: SRV, where, hash: hit.hash, form: 'call', why: '自证合成写点' };
      const cfg = { ...defaultLockCfg(), lockedRoutes: [...LOCKED_ROUTES, where] };
      const coverage = { entries: [...loadCoverage().entries, { file: SRV, route: where, hash: hit.hash }] };
      const checkFixture = (name, files, form, expected) => {
        const r = analyze(files, [...REGISTRY, { ...entry, form }], coverage, cfg);
        const codes = r.issues.map(issue => issue.code);
        const ok = expected.length ? codes[0] === expected[0] && expected.every(code => codes.includes(code)) : codes.length === 0;
        results.push({ name, ok, detail: r.issues.map(issue => issue.code + ' ' + issue.msg).slice(0, 3).join(' | ') || '零 issue' });
      };
      checkFixture('合成 call 写点在锁内调用递增助手', good, 'call', []);
      checkFixture('M5 删掉 A 类 call 写点的递增助手', fixture(''), 'call', ['A_NO_BUMP']);
      checkFixture('X12 将 call 写点误登记为 inline', good, 'inline', ['A_NO_BUMP']);
      checkFixture('C1 把正确绑定的递增助手改为成员调用', fixture('await db.bumpConfigRev(db, [1]);'), 'call', ['A_NO_BUMP']);
      checkFixture('C2 局部同名函数遮蔽递增助手', fixture('function bumpConfigRev() {} ' + bump), 'call', ['A_NO_BUMP']);
      checkFixture('C1a2-③a 递增助手移到锁外且离开写点作用域', fixture('', bump), 'call', ['A_NO_BUMP', 'LOCK_OUTSIDE']);
      checkFixture('C1a2-③b 递增助手放进未持锁的嵌套函数', fixture('await (async () => { ' + bump + ' })();'), 'call', ['LOCK_OUTSIDE']);
    }
  }
  // M6：某个 model_test_records INSERT 去掉 config_rev 列
  {
    const src = faceFiles.get(SRV);
    const re = new RegExp(`(\\bINSERT\\s+INTO\\s+${TEST_TBL}\\s*\\()([^)]*)(\\))`, 'i');
    const mm = re.exec(src);
    if (!mm) results.push({ name: 'M6 model_test_records INSERT 去掉 config_rev', ok: false, detail: '跳过：源码里找不到 INSERT INTO model_test_records（跳过 = 失败）' });
    else {
      const cols = mm[2].split(',').map(s => s.trim()).filter(s => s.toLowerCase() !== 'config_rev');
      if (cols.length === mm[2].split(',').length) results.push({ name: 'M6 model_test_records INSERT 去掉 config_rev', ok: false, detail: '跳过：首个 INSERT 列清单本来就没有 config_rev（跳过 = 失败）' });
      else {
        const m = new Map(faceFiles);
        m.set(SRV, src.slice(0, mm.index) + mm[1] + cols.join(', ') + mm[3] + src.slice(mm.index + mm[0].length));
        record('M6 model_test_records INSERT 去掉 config_rev 列', 'TEST_RECORD_NO_REV', m);
      }
    }
  }

  // 加固变异
  record('X1 UPSERT（ON CONFLICT … DO UPDATE）写 data_models', 'UNREGISTERED', appendRoute(faceFiles, "db.run(\"INSERT INTO data_models (id, domain) VALUES (1, 'x') ON CONFLICT(id) DO UPDATE SET domain = 'y'\");"), i => i.key && i.key.includes('__mc_selftest__'));
  record('X2 REPLACE INTO data_models', 'UNREGISTERED', appendRoute(faceFiles, "db.run(\"REPLACE INTO data_models (id, domain) VALUES (1, 'x')\");"), i => i.key && i.key.includes('__mc_selftest__'));
  record('X3 带别名的 UPDATE data_models AS m SET（扫描面洞 → 判红而非放行）', 'SCAN_HOLE', appendRoute(faceFiles, "db.run(\"UPDATE data_models AS m SET domain = 'x' WHERE m.id = 1\");"));
  record('X4 写点在路由之外且没有 mc-write 标签', 'UNREGISTERED', (() => { const m = new Map(faceFiles); m.set(SRV, faceFiles.get(SRV) + "\nfunction __mcSelfTestHelper() { db.run(\"UPDATE data_models SET domain = 'x'\"); }\n"); return m; })(), i => /无路由无标签/.test(i.key || ''));
  record('X5 孤立的 mc-write 标签', 'ORPHAN_TAG', (() => { const m = new Map(faceFiles); m.set(SRV, faceFiles.get(SRV) + '\n// mc-write: orphan-selftest\n'); return m; })());
  record('X6 model_test_records INSERT 没有列清单', 'TEST_RECORD_NO_REV', appendRoute(faceFiles, "db.run('INSERT INTO model_test_records SELECT * FROM model_test_records');"));
  // X7 反向对照：注释里的写语句必须被忽略——问题数不得增加（剥注释先行，坑 9）
  {
    const m = new Map(faceFiles);
    m.set(SRV, faceFiles.get(SRV) + '\n// db.run("UPDATE data_models SET domain = \'x\'")\n/* INSERT INTO data_models (a) VALUES (1) */\n');
    const r = analyze(m);
    results.push({ name: 'X7 注释里的写语句被忽略（对照：问题数不增）', ok: r.issues.length === baseline.issues.length, detail: `issues ${baseline.issues.length} -> ${r.issues.length}` });
  }
  // X8：登记表某条对应的源码消失（改路由路径）→ 登记表过期 + 新路径未登记
  {
    const src = faceFiles.get(SRV);
    const from = "app.put('/api/models/:id/comment-split'";
    if (!src.includes(from)) results.push({ name: 'X8 路由改名 → 登记表过期', ok: false, detail: '跳过：锚点 comment-split 路由不存在（跳过 = 失败）' });
    else {
      const m = new Map(faceFiles); m.set(SRV, src.replace(from, () => "app.put('/api/models/:id/comment-split-renamed'"));
      record('X8 路由改名 → 登记表「在源码中找不到」判红', 'REGISTRY_STALE', m);
    }
  }
  // X9：扫描面缺 server.js / 文件无法解析 / 改 SQL 文字（哈希变化）
  { const m = new Map(faceFiles); m.delete(SRV); record('X9 扫描面缺 server.js', 'SCAN_FACE', m); }
  { const m = new Map(faceFiles); m.set(LC, faceFiles.get(LC) + '\n}}}{{{ syntax error'); record('X10 文件无法解析', 'PARSE', m); }
  {
    const src = faceFiles.get(SRV);
    const from = 'SET table_comment = ?, impl_note = ?, updated_at';
    if (!src.includes(from)) results.push({ name: 'X11 改 SQL 文字 → 哈希变化', ok: false, detail: '跳过：锚点 SQL 不存在（跳过 = 失败）' });
    else { const m = new Map(faceFiles); m.set(SRV, src.replace(from, () => "SET table_comment = ?, impl_note = ?, domain = 'z', updated_at")); record('X11 改已登记写语句的 SQL 文字（哈希变化）→ 未登记', 'UNREGISTERED', m); }
  }
  // X13：MECH 只留给递增助手——把一条 A 类登记改成 MECH 必须判红（防止用 MECH 绕过门②）
  {
    let swapped = false;
    const reg = REGISTRY.map(e => { if (!swapped && e.cls === 'A') { swapped = true; return Object.assign({}, e, { cls: 'MECH' }); } return e; });
    const r = analyze(faceFiles, reg);
    const hit = r.issues.filter(i => i.code === 'REGISTRY_BAD' && /MECH/.test(i.msg));
    results.push({ name: 'X13 把 A 类登记改成 MECH（机制豁免只留给递增助手）', ok: swapped && hit.length >= 1, detail: hit.length ? hit[0].msg.slice(0, 160) : '未出现 REGISTRY_BAD(MECH)' });
  }
  // 预筛修复批新增：④兜底的全局搜索（别名 / WITH 前缀 / 多语句）与「求值后匹配」（转义 / 行续接 / \u 转义）
  const holeCase = (name, body, re) => record(name, 'SCAN_HOLE', appendRoute(faceFiles, body), i => re.test(i.msg));
  holeCase('H1 WITH 前缀的 UPDATE data_models AS m SET', 'db.run("WITH x AS (SELECT 1) UPDATE data_models AS m SET domain = \'x\' WHERE m.id = 1");', /UPDATE data_models AS m SET domain = 'x' WHERE m.id/);
  holeCase('H2 多语句字面量里的后一条 UPDATE data_models AS m SET（db.exec）', 'db.exec("SELECT 1; UPDATE data_models AS m SET domain = \'x\'");', /UPDATE data_models AS m SET domain = 'x'$/);
  holeCase('H3 \\n 转义把 UPDATE 与表名隔开（求值后是写语句，原文不是）', 'db.run("UPDATE\\ndata_models SET domain = \'x\'");', /转义/);
  holeCase('H4 反斜杠 + 换行的行续接拆开表名（data_\\<换行>models）', 'db.run("UPDATE data_\\\nmodels SET domain = \'x\'");', /转义/);
  holeCase('H5 \\u005f 转义拼出表名（data\\u005fmodels）', 'db.run("UPDATE data\\u005fmodels SET domain = \'x\'");', /转义/);
  holeCase('H6 \\\' 转义引号（单引号字符串里的 \\\'x\\\'，求值后与原文不一致——有意保守判红）', "db.run('UPDATE data_models SET domain = \\'x\\'');", /转义/);

  // codex 22G 修复：带引号 / 带 schema 限定 / 点号两侧空白的表名（主模式与④兜底都要识别）
  for (const statement of ['UPDATE model_versions SET scripts = 1', 'DELETE FROM model_versions', 'REPLACE INTO model_versions (id) VALUES (1)', 'INSERT OR REPLACE INTO model_versions (id) VALUES (1)', 'INSERT INTO model_versions (config_snapshot, config_mode) VALUES (1, 1) ON CONFLICT(id) DO UPDATE SET scripts = 1']) {
    record(`C1c1 只追加：${statement}`, 'VERSION_APPEND_ONLY', appendRoute(faceFiles, `db.run(${JSON.stringify(statement)});`));
  }
  record('C1c1 版本包未写快照 / 配置方式', 'VERSION_SNAPSHOT', appendRoute(faceFiles, 'db.run("INSERT INTO model_versions (model_id) VALUES (1)");'));
  record('C1c1 版本包 INSERT 必须登记', 'UNREGISTERED', appendRoute(faceFiles, 'db.run("INSERT INTO model_versions (model_id, config_snapshot, config_mode) VALUES (1, 1, 1)");'));
  for (const locked of [false, true]) {
    const statement = 'dbRunAsync("INSERT INTO model_versions (model_id, config_snapshot, config_mode) VALUES (1, 1, 1)");';
    const files = appendRoute(faceFiles, locked ? `return mcLock('version-self', true, async () => { await ${statement} });` : statement);
    const target = analyze(files).hits.find(h => h.where && h.where.includes('__mc_selftest__'));
    const r = target && analyze(files, REGISTRY.concat([{ file: target.file, where: target.where, hash: target.hash, cls: 'B', lock: 'locked', why: 'C1c1 合成版本包写点' }]));
    results.push({ name: `C1c1 已登记版本包 INSERT ${locked ? '锁内应绿' : '锁外必须判 LOCK_OUTSIDE'}`,
      ok: !!r && (locked ? r.issues.length === 0 : r.issues[0]?.code === 'LOCK_OUTSIDE'),
      detail: r ? JSON.stringify(r.issues.map(i => i.code)) : '没有解析到合成写点（失败）' });
  }
  const selfRoute = i => i.key && i.key.includes('__mc_selftest__');
  record('Q1 UPDATE "main"."data_models" SET（双引号 schema + 表名）', 'UNREGISTERED', appendRoute(faceFiles, "db.run(`UPDATE \"main\".\"data_models\" SET domain = 'x' WHERE id = 1`);"), selfRoute);
  record('Q2 INSERT INTO `main`.`data_models`（反引号）', 'UNREGISTERED', appendRoute(faceFiles, "db.run(\"INSERT INTO `main`.`data_models` (table_name) VALUES ('x')\");"), selfRoute);
  record('Q3 DELETE FROM [main].[data_models]（方括号）', 'UNREGISTERED', appendRoute(faceFiles, "db.run('DELETE FROM [main].[data_models] WHERE id = 1');"), selfRoute);
  record('Q4 REPLACE INTO main . "data_models"（点号两侧空白 + 裸 schema）', 'UNREGISTERED', appendRoute(faceFiles, "db.run('REPLACE INTO main . \"data_models\" (id) VALUES (1)');"), selfRoute);
  record('Q5 UPDATE "main"."data_models" AS m SET（带引号 + 别名 → 扫描面洞）', 'SCAN_HOLE', appendRoute(faceFiles, "db.run(`UPDATE \"main\".\"data_models\" AS m SET domain = 'x'`);"), i => /"data_models" AS m SET/.test(i.msg));
  record('Q6 INSERT INTO `main`.`model_test_records` 缺 config_rev 列', 'TEST_RECORD_NO_REV', appendRoute(faceFiles, "db.run(\"INSERT INTO `main`.`model_test_records` (model_id, status) VALUES (1, 'x')\");"), i => /列清单不含 config_rev/.test(i.msg));
  record('Q7 INSERT INTO "main" . "model_test_records" 无列清单', 'TEST_RECORD_NO_REV', appendRoute(faceFiles, "db.run('INSERT INTO \"main\" . \"model_test_records\" SELECT * FROM model_test_records');"), i => /没有列清单/.test(i.msg));

  // inline 绑定级检查用真实 A 类写点。call 形态由前面的合成夹具验证。
  {
    const inlineTarget = baseline.hits.find(h => h.entry && h.entry.cls === 'A' && h.entry.form === 'inline');
    const skip = (name, why) => results.push({ name, ok: false, detail: `跳过：${why}（跳过 = 失败）` });
    // 写点所在处理器 / 函数体：取 scope 内最大的函数节点，返回其 BlockStatement body 起点 + 1（在体首插声明，遮蔽体内全部引用）
    const handlerBodyStart = (src, scope) => {
      const p = parseSource(src);
      if (p.error) return -1;
      let best = null;
      const st = [p.ast];
      while (st.length) {
        const n = st.pop();
        if (!n || typeof n.type !== 'string') continue;
        if ((n.type === 'FunctionDeclaration' || n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression')
          && n.start >= scope.start && n.end <= scope.end && n.body.type === 'BlockStatement' && (!best || n.end - n.start > best.end - best.start)) best = n;
        for (const k of Object.keys(n)) {
          if (k === 'type' || k === 'start' || k === 'end') continue;
          const v = n[k];
          if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') st.push(c); }
          else if (v && typeof v.type === 'string') st.push(v);
        }
      }
      return best ? best.body.start + 1 : -1;
    };
    // 改了字面量内文本 → 哈希变化；先取新哈希重登记，再断言 A_NO_BUMP（否则只会报 UNREGISTERED，看不到绑定判定）
    const rehashRecord = (name, filesMut, target) => {
      const r1 = analyze(filesMut);
      const un = r1.issues.find(i => i.code === 'UNREGISTERED' && i.key && i.key.startsWith(`${target.file}|${target.where}|`));
      if (!un) { results.push({ name, ok: false, detail: `变异后哈希未变化，无法重登记：${JSON.stringify(r1.issues.map(i => i.code))}` }); return; }
      const newHash = un.key.split('|').pop();
      const reg = REGISTRY.map(e => (e.file === target.file && e.where === target.where && e.hash === target.hash ? Object.assign({}, e, { hash: newHash }) : e));
      const r2 = analyze(filesMut, reg);
      const hit = r2.issues.filter(i => i.code === 'A_NO_BUMP' && (i.key || '').includes(target.where));
      results.push({ name, ok: hit.length > 0, detail: hit.length ? hit[0].msg.slice(0, 160) : `未出现 A_NO_BUMP；实际 issues=${JSON.stringify(r2.issues.map(i => i.code))}` });
    };
    if (!inlineTarget) skip('I1–I3 inline 绑定级变异', '登记表里没有 inline 形态的 A 类条目');
    else {
      const src = faceFiles.get(inlineTarget.file);
      const seg = src.slice(inlineTarget.litStart, inlineTarget.litEnd);
      const from = '${CONFIG_REV_BUMP_SQL}';
      const variants = [
        ['I1 inline：插值改成 `${CONFIG_REV_BUMP_SQL && \'\'}`（非恰为标识符）', "${CONFIG_REV_BUMP_SQL && ''}"],
        ['I2 inline：插值改成 `${String(CONFIG_REV_BUMP_SQL).slice(0,0)}`', '${String(CONFIG_REV_BUMP_SQL).slice(0,0)}'],
      ];
      for (const [name, to] of variants) {
        if (!seg.includes(from)) { skip(name, `目标写点 [${inlineTarget.where}] 字面量里没有 ${from}`); continue; }
        const m = new Map(faceFiles);
        m.set(inlineTarget.file, src.slice(0, inlineTarget.litStart) + seg.replace(from, () => to) + src.slice(inlineTarget.litEnd));
        rehashRecord(name, m, inlineTarget);
      }
      const at = handlerBodyStart(src, inlineTarget.scope);
      if (at < 0) skip('I3 inline：局部 const CONFIG_REV_BUMP_SQL 遮蔽', `找不到目标处理器 [${inlineTarget.where}] 的函数体`);
      else {
        const m = new Map(faceFiles);
        m.set(inlineTarget.file, src.slice(0, at) + " const CONFIG_REV_BUMP_SQL = ''; " + src.slice(at));
        record('I3 inline：处理器体内局部 `const CONFIG_REV_BUMP_SQL = \'\'` 遮蔽（表达式文字不变，仍须判红）', 'A_NO_BUMP', m, i => (i.key || '').includes(inlineTarget.where));
      }
    }
    // 绑定来源：require 路径改成别的模块 / 改成非 require 的对象字面量 → 全部 A 类判红
    {
      const src = faceFiles.get(LC);
      const reqFrom = "require('./config-rev')";
      if (!src.includes(reqFrom)) skip('B1/B2 绑定来源变异', `lifecycle.js 里找不到 ${reqFrom}`);
      else {
        const m1 = new Map(faceFiles); m1.set(LC, src.replace(reqFrom, () => "require('./config-rev-other')"));
        record('B1 lifecycle.js 的 config-rev require 路径改成别的模块 → A 类递增不被认可', 'A_NO_BUMP', m1);
        const m2 = new Map(faceFiles); m2.set(LC, src.replace(reqFrom, () => '{}'));
        record('B2 lifecycle.js 的 config-rev require 换成对象字面量（绑定不来自 require）→ A 类递增不被认可', 'A_NO_BUMP', m2);
      }
    }
  }

  // codex 22R-G：A 类覆盖契约（③⁺）与路由写点作用域收窄
  {
    const cov = loadCoverage();
    const firstA = REGISTRY.find(e => e.cls === 'A');
    const addCase = (name, r, re) => {
      const hit = r.issues.filter(i => i.code === 'A_COVERAGE' && re.test(i.msg));
      results.push({ name, ok: hit.length > 0, detail: hit.length ? hit[0].msg.slice(0, 200) : `未出现预期的 A_COVERAGE；实际 issues=${JSON.stringify(r.issues.map(i => i.code))}` });
    };
    if (cov.error || !firstA) results.push({ name: 'V1/V2 覆盖契约变异', ok: false, detail: `跳过：${cov.error || '登记表没有 A 类条目'}（跳过 = 失败）` });
    else {
      // V1：登记表新增一条 A 类（覆盖契约里没有）
      addCase('V1 登记表新增一条 A 类（覆盖契约没有）→ 判红', analyze(faceFiles, REGISTRY.concat([Object.assign({}, firstA, { hash: 'ffffffffffff' })])), /登记表有 A 类条目但覆盖契约.*ffffffffffff/);
      // V2：覆盖契约多一条不存在的
      addCase('V2 覆盖契约多一条登记表里没有的 → 判红', analyze(faceFiles, REGISTRY, { entries: cov.entries.concat([{ file: firstA.file, route: 'GET /__nonexistent__', hash: 'eeeeeeeeeeee' }]) }), /覆盖契约.*有条目但登记表没有.*eeeeeeeeeeee/);
      // V3：覆盖契约少一条
      addCase('V3 覆盖契约少一条 → 判红', analyze(faceFiles, REGISTRY, { entries: cov.entries.slice(1) }), /登记表有 A 类条目但覆盖契约/);
      // V4：契约文件不可用（前提硬门）
      addCase('V4 覆盖契约文件不可用 / entries 为空 → 判红', analyze(faceFiles, REGISTRY, { error: '合成：entries 为空' }), /前提硬门/);
    }
    // W：同一路由的兄弟中间件里有 bumpConfigRev、写点所在处理器没有 → 判红；对照：递增调用在写点所在处理器里 → 不判红
    {
      const sibWhere = 'POST /__mc_sib__';
      const mk = (mw, handler) => {
        const m = new Map(faceFiles);
        m.set(SRV, withBumpBinding(faceFiles.get(SRV)) + `\napp.post('/__mc_sib__', async (req, res, next) => { ${mw} next(); }, async (req, res) => { ${handler} db.run("UPDATE data_models SET domain = 'x' WHERE id = 1"); });\n`);
        return m;
      };
      const regFor = (m) => {
        const un = analyze(m).issues.find(i => i.code === 'UNREGISTERED' && (i.key || '').includes('__mc_sib__'));
        if (!un) return null;
        return REGISTRY.concat([{ cls: 'A', file: SRV, where: sibWhere, hash: un.key.split('|').pop(), why: '自证合成条目', form: 'call' }]);
      };
      const bad = mk('await bumpConfigRev(db, [1]);', '');
      const regBad = regFor(bad);
      if (!regBad) results.push({ name: 'W1 兄弟中间件里的 bumpConfigRev 不能让写点所在处理器通过', ok: false, detail: '跳过：合成路由未被扫到（跳过 = 失败）' });
      else {
        const r = analyze(bad, regBad);
        const hit = r.issues.filter(i => i.code === 'A_NO_BUMP' && (i.key || '').includes('__mc_sib__'));
        results.push({ name: 'W1 同一路由的兄弟中间件里有 bumpConfigRev、写点所在处理器没有 → 判红', ok: hit.length > 0, detail: hit.length ? hit[0].msg.slice(0, 200) : `未出现 A_NO_BUMP；实际 issues=${JSON.stringify(r.issues.map(i => i.code))}` });
      }
      const good = mk('', 'await bumpConfigRev(db, [1]);');
      const regGood = regFor(good);
      if (!regGood) results.push({ name: 'W2 对照：递增调用在写点所在处理器内 → 不判红', ok: false, detail: '跳过：合成路由未被扫到（跳过 = 失败）' });
      else {
        const r = analyze(good, regGood);
        const hit = r.issues.filter(i => i.code === 'A_NO_BUMP' && (i.key || '').includes('__mc_sib__'));
        results.push({ name: 'W2 对照：递增调用在写点所在处理器内 → 不判红', ok: hit.length === 0, detail: hit.length ? hit[0].msg.slice(0, 200) : '无 A_NO_BUMP（符合预期）' });
      }
    }
  }

  // codex 22G 修复：稀疏检出前提判定（合成 git 结果，不动真实 git 配置）
  {
    const inT = { status: 0, out: 'true\n', stderr: '' };
    const sp = (name, cfg, inside, wantOk) => {
      const j = judgeSparseOff(cfg, inside);
      results.push({ name, ok: j.ok === wantOk, detail: `${j.ok ? '通过' : '判红'}：${j.detail}` });
    };
    sp('S1 退出 0 且输出 false → 未开启（通过）', { status: 0, out: 'false\n', stderr: '' }, inT, true);
    sp('S2 退出 1 + stderr 空 + 在工作树内（配置项不存在）→ 通过', { status: 1, out: '', stderr: '' }, inT, true);
    sp('S3 退出 0 且输出 true → 判红', { status: 0, out: 'true\n', stderr: '' }, inT, false);
    sp('S4 退出 1 但有 stderr → 判红', { status: 1, out: '', stderr: 'error: bad config\n' }, inT, false);
    sp('S5 退出 128（非 0 / 1）→ 判红', { status: 128, out: '', stderr: 'fatal: not a git repository\n' }, inT, false);
    sp('S6 spawn 异常（status=null）→ 判红', { status: null, out: '', stderr: '', spawnError: 'spawn git ENOENT' }, inT, false);
    sp('S7 退出 1 + stderr 空 但不在工作树内 → 判红', { status: 1, out: '', stderr: '' }, { status: 0, out: 'false\n', stderr: '' }, false);
  }

  // ⑦ 持锁断言框架（#121 C1a1）。每一例要求「首条 issue 恰是预期代码」（合成登记保证没有别的噪声）；对照例要求零 issue。
  {
    const WHERE = 'POST /__mc_lock__';
    const TXN = '__mcTxFn';
    const SQL = "db.run(\"UPDATE data_models SET domain = 'x' WHERE id = 1\");";
    const LOCK_DECL = 'const withWriteLock = mcWriteLock.scoped(MC_CODES);';
    const mkRoute = (top, body) => { const m = new Map(faceFiles); m.set(SRV, withBumpBinding(faceFiles.get(SRV)) + `\n${LOCK_DECL}\n${top}\napp.post('/__mc_lock__', async (req, res) => { ${body} });\n`); return m; };
    /** 先用基线登记表跑一遍取出合成写点的哈希，再造含它的登记表；cfg 里的 txFunctions 可覆盖 */
    const withEntry = (m, entry) => {
      const un = analyze(m).issues.find(i => i.code === 'UNREGISTERED' && (i.key || '').includes(entry.where));
      if (!un) return null;
      return REGISTRY.concat([Object.assign({ cls: 'B', file: SRV, hash: un.key.split('|').pop(), why: '自证合成条目' }, entry)]);
    };
    const firstIs = (name, r, code, re) => results.push({ name, ok: r.issues.length > 0 && r.issues[0].code === code && (!re || re.test(r.issues[0].msg)), detail: r.issues.length ? `首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 180)}` : '没有任何 issue' });
    const clean = (name, r) => results.push({ name, ok: r.issues.length === 0, detail: r.issues.length ? `${r.issues.length} 条 issue，首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 160)}` : '零 issue（符合预期）' });
    const tx = [{ file: SRV, name: TXN, why: '自证合成' }];
    const txFnDecl = `async function ${TXN}() {\n  // mc-write: selftest-tx\n  ${SQL}\n}`;
    const synth = (name, m, entry, cfgOver, expect, re) => {
      const reg = m && withEntry(m, entry);
      if (!reg) { results.push({ name, ok: false, detail: '跳过：合成写点未被扫到或哈希取不到（跳过 = 失败）' }); return; }
      const cfg = Object.assign(defaultLockCfg(), cfgOver || {});
      if (cfgOver && cfgOver.txFunctions) cfg.txFunctions = TX_FUNCTIONS.concat(cfgOver.txFunctions);   // 合成的 TX 登记叠加在真实登记之上（真实源码里 register.js 的 locked 写点还要靠真实登记证明）
      const r = analyze(m, reg, loadCoverage(), cfg);
      if (expect === null) clean(name, r); else firstIs(name, r, expect, re);
    };
    const lockedEntry = { where: WHERE, lock: 'locked' };
    // 对照与锁外
    synth('K0 对照：写点位于 withWriteLock(…) 回调内（lock: locked）→ 零 issue', mkRoute('', `await withWriteLock('x', false, async () => { ${SQL} });`), lockedEntry, null, null);
    // 修复批 LOW-4 起：precheck（第四个实参）仍算「在锁回调内」（不报 LOCK_OUTSIDE），但里面不许写——报 PRECHECK_WRITE（原先这里是「对照零 issue」）
    synth('K0b precheck 回调（第四个实参）内的写：仍算在锁内，但预检只读 → 首条 PRECHECK_WRITE', mkRoute('', `await withWriteLock('x', false, async () => {}, async () => { ${SQL} });`), lockedEntry, null, 'PRECHECK_WRITE', /precheck/);
    synth('K1 lock: locked 的写点放到锁外（withWriteLock 调用之后）→ LOCK_OUTSIDE', mkRoute('', `await withWriteLock('x', false, async () => {}); ${SQL}`), lockedEntry, null, 'LOCK_OUTSIDE');
    synth('K2 回调包在不是 .scoped(…) 绑定出来的同形函数里（notLock）→ LOCK_OUTSIDE', mkRoute('const notLock = async (l, t, f) => f();', `await notLock('x', false, async () => { ${SQL} });`), lockedEntry, null, 'LOCK_OUTSIDE');
    synth('K2b 直接调用 X.scoped(…)(…) 的回调内 → 零 issue（内联形态）', mkRoute('', `await mcWriteLock.scoped(MC_CODES)('x', false, async () => { ${SQL} });`), lockedEntry, null, null);
    // 事务内函数
    const txEntry = { where: 'tag:selftest-tx', lock: 'locked' };
    synth('K3 对照：TX_FUNCTIONS 函数只在锁内被调用 → 零 issue', mkRoute(txFnDecl, `await withWriteLock('x', false, async () => { await ${TXN}(); });`), txEntry, { txFunctions: tx }, null);
    synth('K3b TX_FUNCTIONS 函数在锁外被调用一次 → LOCK_OUTSIDE', mkRoute(txFnDecl, `await withWriteLock('x', false, async () => { await ${TXN}(); }); await ${TXN}();`), txEntry, { txFunctions: tx }, 'LOCK_OUTSIDE');
    synth('K3c 函数没有登记在 TX_FUNCTIONS（调用点都在锁内）→ LOCK_OUTSIDE', mkRoute(txFnDecl, `await withWriteLock('x', false, async () => { await ${TXN}(); });`), txEntry, { txFunctions: [] }, 'LOCK_OUTSIDE');
    synth('K3d TX_FUNCTIONS 函数被当作值引用（赋给变量，无法枚举调用点）→ LOCK_OUTSIDE', mkRoute(txFnDecl, `await withWriteLock('x', false, async () => { await ${TXN}(); }); const keep = ${TXN};`), txEntry, { txFunctions: tx }, 'LOCK_OUTSIDE');
    synth('K3e TX_FUNCTIONS 函数没有任何调用点 → LOCK_OUTSIDE', mkRoute(txFnDecl, ''), txEntry, { txFunctions: tx }, 'LOCK_OUTSIDE');
    {   // M-2：完整调用图——两层助手、互相调用
      const A = '__mcTxA', B = '__mcTxB', RELAY = '__mcTxRelay';
      const txAB = [{ file: SRV, name: A, why: '自证合成' }, { file: SRV, name: B, why: '自证合成' }];
      const declWriter = `async function ${A}(n) {\n  // mc-write: selftest-tx\n  ${SQL}\n  if (n) await ${B}(n - 1);\n}`;   // 甲：有写点；转调乙
      const declCycle = `${declWriter}\nasync function ${B}(n) { if (n) await ${A}(n - 1); }`;   // 乙：只转调甲（与甲互相调用）
      const declRelay = `async function ${A}() {\n  // mc-write: selftest-tx\n  ${SQL}\n}\nasync function ${RELAY}() { await ${A}(); }`;   // 乙只转调甲（无直接 SQL）
      const txAR = [{ file: SRV, name: A, why: '自证合成' }, { file: SRV, name: RELAY, why: '自证合成' }];
      synth('K3f 写函数甲 + 只转调甲的乙，路由在锁外调乙 → LOCK_OUTSIDE（预筛"两层助手最外层锁外"形态）', mkRoute(declRelay, `await ${RELAY}();`), txEntry, { txFunctions: txAR }, 'LOCK_OUTSIDE');
      synth('K3f2 对照：同一结构，乙在锁内被调 → 零 issue', mkRoute(declRelay, `await withWriteLock('x', false, async () => { await ${RELAY}(); });`), txEntry, { txFunctions: txAR }, null);
      synth('K3g 甲乙互相调用、外部入口在锁内 → 零 issue', mkRoute(declCycle, `await withWriteLock('x', false, async () => { await ${A}(1); });`), txEntry, { txFunctions: txAB }, null);
      synth('K3h 甲乙互相调用、外部入口在锁外 → LOCK_OUTSIDE', mkRoute(declCycle, `await ${A}(1);`), txEntry, { txFunctions: txAB }, 'LOCK_OUTSIDE');
      synth('K3i 甲乙互相调用、没有任何外部入口（死闭环）→ LOCK_OUTSIDE', mkRoute(declCycle, ''), txEntry, { txFunctions: txAB }, 'LOCK_OUTSIDE');
      synth('K3j 甲乙互相调用，外部入口一个在锁内、一个在锁外 → LOCK_OUTSIDE', mkRoute(declCycle, `await withWriteLock('x', false, async () => { await ${A}(1); }); await ${B}(1);`), txEntry, { txFunctions: txAB }, 'LOCK_OUTSIDE');
      // 修复批 4 · M-2：最近函数规则——嵌套的函数表达式 / 箭头函数不继承外层的持锁证明
      const declRelayEach = `async function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}\nasync function ${RELAY}(items) { items.forEach(async x => { await ${A}(x); }); }`;   // 乙把甲的调用放进 forEach 回调
      const declRelayOf = `async function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}\nasync function ${RELAY}(items) { for (const x of items) await ${A}(x); }`;   // 对照：for…of + await 直接写在函数体里
      const declA = `async function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}`;   // 只有写函数甲，路由直接调它
      const txA = [{ file: SRV, name: A, why: '自证合成' }];
      synth('K3k TX 中转函数里 items.forEach(async x => { await 写函数(x) })（调用点在嵌套箭头函数里）→ LOCK_OUTSIDE，提示嵌套', mkRoute(declRelayEach, `await withWriteLock('x', false, async () => { await ${RELAY}([1, 2]); });`), txEntry, { txFunctions: txAR }, 'LOCK_OUTSIDE', /嵌套/);
      synth('K3l 锁回调里 arr.map(async x => 写函数(x)) 再 await Promise.all(…)（调用点在嵌套箭头函数里）→ LOCK_OUTSIDE，提示嵌套（约定要求改写成 for…of）', mkRoute(declA, `await withWriteLock('x', false, async () => { const ps = [1, 2].map(async x => ${A}(x)); await Promise.all(ps); });`), txEntry, { txFunctions: txA }, 'LOCK_OUTSIDE', /嵌套/);
      synth('K3m 对照：TX 中转函数里 for (const x of items) await 写函数(x) → 零 issue', mkRoute(declRelayOf, `await withWriteLock('x', false, async () => { await ${RELAY}([1, 2]); });`), txEntry, { txFunctions: txAR }, null);
      synth('K3n 对照：锁回调里 for (const x of items) await 写函数(x) → 零 issue', mkRoute(declA, `await withWriteLock('x', false, async () => { for (const x of [1, 2]) await ${A}(x); });`), txEntry, { txFunctions: txA }, null);
      // C1f2 A2：异步事务内函数的调用点必须被等待。正例（现有写法：await / return 直接值）零 issue；反例首条（或出现）TX_CALL_NOT_AWAITED
      const synthHas = (name, m, entry, cfgOver, code, re) => {
        const reg = m && withEntry(m, entry);
        if (!reg) { results.push({ name, ok: false, detail: '跳过：合成写点未被扫到或哈希取不到（跳过 = 失败）' }); return; }
        const cfg = Object.assign(defaultLockCfg(), cfgOver || {});
        if (cfgOver && cfgOver.txFunctions) cfg.txFunctions = TX_FUNCTIONS.concat(cfgOver.txFunctions);
        const r = analyze(m, reg, loadCoverage(), cfg);
        const hit = r.issues.filter(i => i.code === code && (!re || re.test(i.msg)));
        results.push({ name, ok: hit.length > 0, detail: hit.length ? `出现 ${code}：${hit[0].msg.slice(0, 160)}` : `未出现 ${code}；实际 issues=${JSON.stringify(r.issues.map(i => i.code))}` });
      };
      synth('C1f2-A2-p1 对照：锁回调里 return 事务内函数的调用（return 语句的直接值）→ 零 issue', mkRoute(declA, `await withWriteLock('x', false, async () => { return ${A}(1); });`), txEntry, { txFunctions: txA }, null);
      synth('C1f2-A2-p2 对照：TX 中转函数里 return await 写函数（await 的参数）→ 零 issue', mkRoute(`async function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}\nasync function ${RELAY}(x) { return await ${A}(x); }`, `await withWriteLock('x', false, async () => { await ${RELAY}(1); });`), txEntry, { txFunctions: txAR }, null);
      synth('C1f2-A2-n1 锁回调里调用事务内函数漏 await（调用语句直接丢掉 Promise）→ 首条 TX_CALL_NOT_AWAITED', mkRoute(declA, `await withWriteLock('x', false, async () => { ${A}(1); });`), txEntry, { txFunctions: txA }, 'TX_CALL_NOT_AWAITED', new RegExp(A));
      synth('C1f2-A2-n2 TX 中转函数里调用写函数漏 await → 首条 TX_CALL_NOT_AWAITED', mkRoute(`async function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}\nasync function ${RELAY}(x) { ${A}(x); }`, `await withWriteLock('x', false, async () => { await ${RELAY}(1); });`), txEntry, { txFunctions: txAR }, 'TX_CALL_NOT_AWAITED', new RegExp(A));
      synth('C1f2-A2-n3 锁回调里 写函数(x).then(…) 链（Promise 链没有被 await / return，调用表达式不是 await 的直接参数）→ 首条 TX_CALL_NOT_AWAITED', mkRoute(declA, `await withWriteLock('x', false, async () => { ${A}(1).then(() => {}); });`), txEntry, { txFunctions: txA }, 'TX_CALL_NOT_AWAITED', new RegExp(A));
      synthHas('C1f2-A2-n4 锁回调里 Promise.resolve().then(() => { 写函数(x); })（嵌套回调里调用且没有 return）→ 出现 TX_CALL_NOT_AWAITED（同时仍报嵌套 LOCK_OUTSIDE）', mkRoute(declA, `await withWriteLock('x', false, async () => { await Promise.resolve().then(() => { ${A}(1); }); });`), txEntry, { txFunctions: txA }, 'TX_CALL_NOT_AWAITED', new RegExp(A));
      synthHas('C1f2-A2-n5 锁回调里 const p = 写函数(x)（只拿到 Promise，没有等待）→ 出现 TX_CALL_NOT_AWAITED', mkRoute(declA, `await withWriteLock('x', false, async () => { const p = ${A}(1); void p; });`), txEntry, { txFunctions: txA }, 'TX_CALL_NOT_AWAITED', new RegExp(A));
      // Q33-A1 起「登记的函数不是 async」不再豁免（原 C1f2-A2-p3 期望零 issue，随新门反转为 TX_FN_NOT_ASYNC，见下方 C1f2-A2-p3r）。
      synth('C1f2-A2-p3r 原 p3 反转：登记的函数不是 async（同步函数）→ 不再豁免，首条 TX_FN_NOT_ASYNC（Q33-A1）', mkRoute(`function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}`, `await withWriteLock('x', false, async () => { ${A}(1); });`), txEntry, { txFunctions: txA }, 'TX_FN_NOT_ASYNC', new RegExp(A));
      // C1f2 Q33-A1（codex 85 H-1）：登记的事务内函数必须是 async，含只转发 Promise 的中转函数。
      const declAsyncA = `async function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}`;
      synth('C1f2-Q33-n1 非 async 中转函数 function relay(x) { return 写函数(x); } 登记为 TX、锁回调裸调 relay(1)（85 号原形态）→ 首条 TX_FN_NOT_ASYNC', mkRoute(`${declAsyncA}\nfunction ${RELAY}(x) { return ${A}(x); }`, `await withWriteLock('x', false, async () => { ${RELAY}(1); });`), txEntry, { txFunctions: txAR }, 'TX_FN_NOT_ASYNC', new RegExp(RELAY));
      synth('C1f2-Q33-n2 非 async 写函数直接登记、锁内 await 写函数(1) → 首条 TX_FN_NOT_ASYNC（await 不能替同步函数证明等待了内部的写）', mkRoute(`function ${A}(x) {\n  // mc-write: selftest-tx\n  ${SQL}\n}`, `await withWriteLock('x', false, async () => { await ${A}(1); });`), txEntry, { txFunctions: txA }, 'TX_FN_NOT_ASYNC', new RegExp(A));
      synth('C1f2-Q33-n3 箭头函数 const 写函数 = (x) => { …写… } 登记为 TX（非 async）、锁内 await 调用 → 首条 TX_FN_NOT_ASYNC', mkRoute(`const ${A} = (x) => {\n  // mc-write: selftest-tx\n  ${SQL}\n};`, `await withWriteLock('x', false, async () => { await ${A}(1); });`), txEntry, { txFunctions: txA }, 'TX_FN_NOT_ASYNC', new RegExp(A));
      synth('C1f2-Q33-p3 对照：同结构全部 async（async 写函数 + async 中转函数 return 写函数(x)）且调用点 await → 零 issue', mkRoute(`${declAsyncA}\nasync function ${RELAY}(x) { return ${A}(x); }`, `await withWriteLock('x', false, async () => { await ${RELAY}(1); });`), txEntry, { txFunctions: txAR }, null);
      synth('C1f2-Q33-p4 对照：async 箭头函数 const 写函数 = async (x) => { …写… } 登记 + await 调用 → 零 issue', mkRoute(`const ${A} = async (x) => {\n  // mc-write: selftest-tx\n  ${SQL}\n};`, `await withWriteLock('x', false, async () => { await ${A}(1); });`), txEntry, { txFunctions: txA }, null);
      synth('K3o 登记为 locked 的写语句放在锁回调内嵌套的 forEach 箭头函数里 → LOCK_OUTSIDE，提示嵌套（写点的最近函数不是锁回调）', mkRoute('', `await withWriteLock('x', false, async () => { [1].forEach(async () => { ${SQL} }); });`), lockedEntry, null, 'LOCK_OUTSIDE', /嵌套/);
      synth('K3p 登记为 locked 的写语句放在锁回调内的 new Promise 执行器箭头函数里 → LOCK_OUTSIDE，提示嵌套（Promise 包装也算嵌套）', mkRoute('', `await withWriteLock('x', false, async () => { await new Promise((resolve) => { ${SQL} resolve(); }); });`), lockedEntry, null, 'LOCK_OUTSIDE', /嵌套/);
      synth('K3q TX 函数体内嵌套 forEach 箭头函数里的写语句 → LOCK_OUTSIDE（写点的最近函数是匿名箭头函数，不是 TX 函数本身）', mkRoute(`async function ${TXN}() {\n  [1].forEach(async () => {\n    // mc-write: selftest-tx\n    ${SQL}\n  });\n}`, `await withWriteLock('x', false, async () => { await ${TXN}(); });`), txEntry, { txFunctions: tx }, 'LOCK_OUTSIDE');
    }
    // 登记字段
    {
      const bad = (mut, idx = 0) => REGISTRY.map((e, i) => (i === idx ? Object.assign({}, e, mut) : e));
      firstIs('K4 REGISTRY 条目 lock 写成枚举外的值 → REGISTRY_BAD', analyze(faceFiles, bad({ lock: 'bogus' })), 'REGISTRY_BAD');
      firstIs('K4b REGISTRY 条目缺 lock → REGISTRY_BAD', analyze(faceFiles, bad({ lock: undefined })), 'REGISTRY_BAD');
      firstIs('K4c lock: pending 缺 until → REGISTRY_BAD', analyze(faceFiles, bad({ lock: 'pending', until: undefined })), 'REGISTRY_BAD');
      firstIs('K4d lock: pending 的 until 不在枚举内 → REGISTRY_BAD', analyze(faceFiles, bad({ lock: 'pending', until: 'C99' })), 'REGISTRY_BAD');
    }
    // 待入锁名单与静态侧互相核对
    {
      const base = defaultLockCfg();
      const cfgWith = (list, over) => Object.assign({}, base, { pending: { list } }, over || {});
      const L = base.pending.list || [];
      // C1c4 真实伴生 tag 已全部入锁；用独立合成 pending tag 保留宿主推导 / 缺登记 / until 四个自证。
      const pendingUntil = UNTIL_ENUM.find(x => x !== 'C7');
      if (!pendingUntil) throw new Error('合成pending验证缺合法阶段枚举');
      const otherUntil = pendingUntil === 'C1e1' ? 'C1e2' : 'C7';
      const tagHost = 'POST /__mc_tag_host__';
      const tagList = L.concat([{ key: tagHost, until: pendingUntil, reason: '合成tag宿主' }]);
      const tagFiles = new Map(faceFiles);
      tagFiles.set(SRV, faceFiles.get(SRV) + "\nasync function __mcPendingTag() {\n // mc-write: selftest-pending-tag\n db.run(\"UPDATE data_models SET domain = 'self' WHERE id = 1\");\n}\napp.post('/__mc_tag_host__', (req, res) => res.json({}));\n");
      const tagHit = analyze(tagFiles).issues.find(i => i.code === 'UNREGISTERED' && (i.key || '').includes('tag:selftest-pending-tag'));
      if (!tagHit) throw new Error('合成 pending tag 未被扫描到');
      const tagRegistry = REGISTRY.concat([{ cls: 'B', lock: 'pending', until: pendingUntil, file: SRV, where: 'tag:selftest-pending-tag', hash: tagHit.key.split('|').pop(), why: '自证合成' }]);
      const tagHosts = { ...TAG_HOSTS, 'tag:selftest-pending-tag': [tagHost] };
      const tagPend = (name, list, re, hosts) => {
        const out = analyze(tagFiles, tagRegistry, loadCoverage(), cfgWith(list.some(e => e.key === tagHost) ? list : list.concat(tagList[tagList.length - 1]), { tagHosts: hosts }));
        results.push({ name, ok: out.issues.length > 0 && out.issues.every(i => i.code === 'PENDING_MISMATCH') && re.test(out.issues.map(i => i.msg).join('\n')), detail: JSON.stringify(out.issues) });
      };
      clean('K5tag 对照：合成 pending tag 宿主与名单一致 → 零 issue', analyze(tagFiles, tagRegistry, loadCoverage(), cfgWith(tagList, { tagHosts })));
      const pend = (name, list, expectRe, over) => {
        const r = analyze(faceFiles, REGISTRY, loadCoverage(), cfgWith(list, over));
        results.push({ name, ok: r.issues.length > 0 && r.issues.every(i => i.code === 'PENDING_MISMATCH') && (!expectRe || expectRe.test(r.issues.map(i => i.msg).join('\n'))), detail: r.issues.length ? `${r.issues.length} 条，首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 170)}` : '没有任何 issue' });
      };
      {
        const routeKey = 'GET /__mc_selftest__';
        const routeFiles = appendRoute(faceFiles, "db.run(\"UPDATE data_models SET status = 'DEVELOPING' WHERE id = 1\");");
        const routeHit = analyze(routeFiles).hits.find(hit => hit.file === SRV && hit.where === routeKey);
        if (!routeHit) throw new Error('合成 pending 路由未被扫描到');
        const routeRegistry = REGISTRY.concat([{ cls: 'B', lock: 'pending', until: pendingUntil, file: SRV, where: routeKey, hash: routeHit.hash, why: '自证合成' }]);
        const routeEntry = { key: routeKey, until: pendingUntil, reason: '合成路由宿主' };
        const routeList = L.concat(routeEntry);
        clean('K5 对照：合成 pending 路由宿主与名单一致 → 零 issue', analyze(routeFiles, routeRegistry, loadCoverage(), cfgWith(routeList)));
        const missingRoute = analyze(routeFiles, routeRegistry, loadCoverage(), cfgWith(L));
        results.push({ name: 'K5 删除合成待入锁路由项 → PENDING_MISMATCH（宿主来自 REGISTRY）', ok: missingRoute.issues.length === 1 && missingRoute.issues[0].code === 'PENDING_MISMATCH' && /__mc_selftest__.*REGISTRY lock: pending/.test(missingRoute.issues[0].msg), detail: JSON.stringify(missingRoute.issues) });
        tagPend('K5d tag 宿主推导：合成 tag 指向名单外真实路由 → PENDING_MISMATCH', L, /GET \/api\/models\/check（tag:selftest-pending-tag 的宿主）没有登记在待入锁名单/, { ...tagHosts, 'tag:selftest-pending-tag': ['GET /api/models/check'] });
        // dim-acceptance已删除，以独立合成INSERT保留“仅从验收记录写推导宿主”的性质。
        const recFiles = new Map(faceFiles); recFiles.set(SRV, faceFiles.get(SRV) + "\napp.post('/__mc_records__', async (req, res) => { await dbRunAsync(`INSERT INTO model_test_records (model_id, config_rev) VALUES (?, ?)`, [1, 1]); });\n");
        const recList = L.concat([{ key: 'POST /__mc_records__', until: pendingUntil, reason: '合成记录宿主' }]);
        clean('K5b正控：合成记录宿主在名单内 → 零issue', analyze(recFiles, REGISTRY, loadCoverage(), cfgWith(recList)));
        const missingRec = analyze(recFiles, REGISTRY, loadCoverage(), cfgWith(L));
        results.push({ name: 'K5b 删掉仅由model_test_records INSERT推导的合成宿主 → PENDING_MISMATCH', ok: missingRec.issues.length > 0 && missingRec.issues.every(i => i.code === 'PENDING_MISMATCH') && /__mc_records__.*model_test_records INSERT/.test(missingRec.issues.map(i => i.msg).join('\n')), detail: JSON.stringify(missingRec.issues) });
        pend('K6 名单多一条静态侧找不到宿主的键（路由改名漏改）→ PENDING_MISMATCH', L.concat([{ key: 'PUT /api/models/:id/renamed-away', until: pendingUntil, reason: '自证' }]), /renamed-away.*找不到对应的 pending 宿主路由/);
        pend('K7 名单含实现对象模块路由 → PENDING_MISMATCH', L.concat([{ key: 'PUT /api/model-impl-objects/:id/source', until: pendingUntil, reason: '自证' }]), /实现对象模块路由/);
        pend('K8 名单含裸 no-request → PENDING_MISMATCH', L.concat([{ key: 'no-request', until: pendingUntil, reason: '自证' }]), /裸 no-request/);
        pend('K9 名单键重复 → PENDING_MISMATCH', L.concat(routeEntry, routeEntry), /键重复/);
        pend('K10 名单 until 不在枚举内 → PENDING_MISMATCH', L.concat({ ...routeEntry, until: 'C99' }), /until 不在枚举内/);
        pend('K11 名单缺 reason → PENDING_MISMATCH', L.concat({ ...routeEntry, reason: '' }), /缺 reason/);
        tagPend('K12 tag 写点没有登记宿主路由 → PENDING_MISMATCH', L, /没有.*宿主/, TAG_HOSTS);
        tagPend('K13 tag 宿主路由在源码里不存在 → PENDING_MISMATCH', L, /在源码里找不到/, { ...tagHosts, 'tag:selftest-pending-tag': ['PUT /api/models/:id/renamed-away'] });
        // 名单不可用
        const r = analyze(faceFiles, REGISTRY, loadCoverage(), Object.assign({}, base, { pending: { error: '合成：读取失败' } }));
        results.push({ name: 'K14 待入锁名单不可用 → PENDING_MISMATCH（前提硬门）', ok: r.issues.length > 0 && r.issues[0].code === 'PENDING_MISMATCH', detail: r.issues.length ? r.issues[0].msg.slice(0, 120) : '没有任何 issue' });
        // 合成路由里的 insertModelChangeLog( 调用点：名单里没有它 → PENDING_MISMATCH（推导对未来新增路由同样有效）
        const m = new Map(faceFiles); m.set(SRV, faceFiles.get(SRV) + "\napp.post('/__mc_log__', async (req, res) => { insertModelChangeLog({ modelId: 1 }); });\n");
        const r2 = analyze(m);
        results.push({ name: 'K15 新增只调 insertModelChangeLog( 的路由、名单里没有它 → PENDING_MISMATCH', ok: r2.issues.length > 0 && r2.issues.every(i => i.code === 'PENDING_MISMATCH') && /__mc_log__/.test(r2.issues[0].msg), detail: r2.issues.length ? r2.issues[0].msg.slice(0, 150) : '没有任何 issue' });
        {
          const inLockM = new Map(faceFiles); inLockM.set(SRV, faceFiles.get(SRV) + "\napp.post('/__mc_log__', async (req, res) => { await mcWriteLock.scoped(MC_CODES)('x', false, async () => { insertModelChangeLog({ modelId: 1 }); }); });\n");
          // C1a2：回调式 insertModelChangeLog( 进锁 = 写逃出锁与回滚（原先这里是「对照零 issue」，现在判红；这也是 C1a2 必答变异 ⑥ 的合成版）
          const rIn = analyze(inLockM);
          results.push({ name: 'K15b 回调式 insertModelChangeLog( 出现在共用写锁回调内 → LOCK_OUTSIDE（要求改用 await writeModelChangeLog）', ok: rIn.issues.length > 0 && rIn.issues[0].code === 'LOCK_OUTSIDE' && /writeModelChangeLog/.test(rIn.issues[0].msg), detail: rIn.issues.length ? `${rIn.issues[0].code}：${rIn.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
          const wlLock = new Map(faceFiles); wlLock.set(SRV, faceFiles.get(SRV) + "\napp.post('/__mc_log__', async (req, res) => { await mcWriteLock.scoped(MC_CODES)('x', false, async () => { await writeModelChangeLog(dbRunAsync, { modelId: 1 }); }); });\n");
          clean('K15c 对照：await writeModelChangeLog( 调用在共用写锁内 → 零 issue（不是 pending 宿主，名单里没有它也不报）', analyze(wlLock));
          const wlOut = new Map(faceFiles); wlOut.set(SRV, faceFiles.get(SRV) + "\napp.post('/__mc_log__', async (req, res) => { await writeModelChangeLog(dbRunAsync, { modelId: 1 }); });\n");
          const rOut = analyze(wlOut);
          results.push({ name: 'K15d writeModelChangeLog( 在锁外被调用 → LOCK_OUTSIDE（LOCK_ONLY_CALLEES，跨文件）', ok: rOut.issues.length > 0 && rOut.issues[0].code === 'LOCK_OUTSIDE' && /writeModelChangeLog/.test(rOut.issues[0].msg) && /__mc_log__/.test(rOut.issues[0].msg), detail: rOut.issues.length ? `${rOut.issues[0].code}：${rOut.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
          const noSite = new Map(faceFiles); for (const [k, v] of faceFiles) if (v.includes('writeModelChangeLog(')) noSite.set(k, v.split('writeModelChangeLog(').join('writeModelChangeLogX('));   // C1b1：调用点现在也在 register.js 里，全部文件一起改名
          const rNo = analyze(noSite);
          results.push({ name: 'K15e writeModelChangeLog( 在扫描面里没有任何调用点（登记过期）→ LOCK_OUTSIDE', ok: rNo.issues.some(i => i.code === 'LOCK_OUTSIDE' && /没有任何调用点/.test(i.msg)), detail: JSON.stringify(rNo.issues.map(i => i.code)) });
        }
        // M3：C7 封闭清单
        pend('K16 非C7合成宿主冒充C7 → PENDING_MISMATCH封闭清单', L.concat([{ key: 'POST /__mc_records__', until: 'C7', reason: '自证' }]), /封闭清单/);
        {
          const r = analyze(faceFiles, REGISTRY.map(e => e.where === 'tag:model-info-update' ? { ...e, lock: 'pending', until: 'C7' } : e));
          results.push({ name: 'K16c REGISTRY 里把别的写点（PUT /api/models/:id）写成 until: C7 → REGISTRY_BAD（C7 封闭清单）', ok: r.issues.length > 0 && r.issues[0].code === 'REGISTRY_BAD' && /封闭清单/.test(r.issues[0].msg), detail: r.issues.length ? `${r.issues[0].code}：${r.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
        }
        // M4：MECH 推导状态 derived
        {
          // C5f：保留的真实调用点均持锁，另外用合成调用覆盖锁外与绑定形态。
          //   原来靠真实源码里的锁外调用点触发的 K17 / K17e，改用合成路由造出锁外调用点。
          const derivedReg = REGISTRY;
          const pendingReg = REGISTRY.map(e => (e.cls === 'MECH' ? Object.assign({}, e, { lock: 'pending', until: pendingUntil }) : e));
          const srvTxt = faceFiles.get(SRV);
          const e3 = new Map(faceFiles); e3.set(SRV, withBumpBinding(srvTxt) + "\napp.post('/__mc_bump__', async (req, res) => { await bumpConfigRev(db, [1]); });\n");
          const withBumpHost = Object.assign({}, base, { tagHosts: Object.assign({}, TAG_HOSTS, { 'tag:bump-helper': ['POST /__mc_bump__'] }) });
          const rd = analyze(e3, derivedReg, loadCoverage(), withBumpHost);
          results.push({ name: 'K17 MECH 标 derived 而 bumpConfigRev( 仍有锁外调用点（合成路由，已登记 TAG_HOSTS）→ LOCK_OUTSIDE', ok: rd.issues.length > 0 && rd.issues.every(i => i.code === 'LOCK_OUTSIDE') && /锁外调用点/.test(rd.issues[0].msg), detail: rd.issues.length ? `${rd.issues[0].code}：${rd.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
          clean('K17b 对照：真实源码 bumpConfigRev( 调用点全部在锁内、TAG_HOSTS 为空，且 MECH 标 derived → 零 issue', analyze(faceFiles, derivedReg, loadCoverage(), base));
          // 模拟"调用点包进嵌套 scoped 锁"的源码：仍全部在锁内，结论不变
          const bumpLocked = new Map(faceFiles);
          const implSrc = faceFiles.get(IMPL);
          const target = 'await bumpConfigRev(conn, [modelId]);';
          const wrapped = implSrc.replace(target, () => "await withWriteLock('bump-selftest', false, async () => { " + target + ' });');
          bumpLocked.set(IMPL, wrapped);
          if (wrapped === implSrc) results.push({ name: 'K17b2 bumpConfigRev( 嵌套入锁模拟', ok: false, detail: '实现对象源码没有预期调用锚点' });
          else clean('K17b2 对照：实现对象的调用再包一层锁回调 → 仍零 issue', analyze(bumpLocked, derivedReg, loadCoverage(), base));
          // C1a2 必答变异 ⑤：bump-helper 改回 pending 而调用点已全部在锁内 → REGISTRY_BAD（要求改 derived）
          const rp = analyze(faceFiles, pendingReg, loadCoverage(), base);
          results.push({ name: 'K17c MECH 仍标 pending 而 bumpConfigRev( 调用点已全部在锁内 → REGISTRY_BAD（要求改 derived）', ok: rp.issues.length > 0 && rp.issues[0].code === 'REGISTRY_BAD' && rp.issues.every(i => i.code === 'REGISTRY_BAD') && /改成 lock: 'derived'/.test(rp.issues[0].msg), detail: rp.issues.length ? `${rp.issues[0].code}：${rp.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
          // TAG_HOSTS 还留着已没有锁外调用点的宿主 ⇒ 过期登记（双向相等）
          const staleHosts = Object.assign({}, base, { tagHosts: Object.assign({}, TAG_HOSTS, { 'tag:bump-helper': ['POST /__mc_retired_bump_host__'] }) });
          const rs = analyze(faceFiles, derivedReg, loadCoverage(), staleHosts);
          results.push({ name: 'K17e TAG_HOSTS[bump-helper] 里留着已没有锁外调用点的宿主 → PENDING_MISMATCH（双向相等）', ok: rs.issues.length > 0 && rs.issues.every(i => i.code === 'PENDING_MISMATCH') && /不相等/.test(rs.issues[0].msg), detail: rs.issues.length ? `${rs.issues[0].code}：${rs.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
          // 预筛 E3 形态：新路由在锁外调 bumpConfigRev( → 判红
          const r3 = analyze(e3);
          results.push({ name: 'K17f 新路由在锁外调 bumpConfigRev(（没登记 TAG_HOSTS）→ LOCK_OUTSIDE', ok: r3.issues.length > 0 && r3.issues[0].code === 'LOCK_OUTSIDE' && /__mc_bump__/.test(r3.issues[0].msg), detail: r3.issues.length ? `${r3.issues[0].code}：${r3.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
          // 预筛 E3 的另一形态：宿主写语句入锁，bumpConfigRev( 留在锁外
          synth('K17g 写语句入锁、bumpConfigRev( 留在锁外 → LOCK_OUTSIDE', mkRoute('', `await withWriteLock('x', false, async () => { ${SQL} }); await bumpConfigRev(db, [1]);`), lockedEntry, null, 'LOCK_OUTSIDE');
          // MED-3b / 预筛 E6：LOCKED_ROUTES 名不副实
          const lockedWith = (key) => Object.assign({}, base, { pending: { list: L.filter(e => e.key !== key) }, lockedRoutes: LOCKED_ROUTES.concat([key]) });
          const rl = analyze(routeFiles, routeRegistry, loadCoverage(), cfgWith(routeList, { lockedRoutes: LOCKED_ROUTES.concat(routeKey) }));
          results.push({ name: 'K17h 合成 pending 路由登记 LOCKED_ROUTES → REGISTRY_BAD（名不副实）', ok: rl.issues.length > 0 && rl.issues[0].code === 'REGISTRY_BAD' && /名不副实/.test(rl.issues[0].msg), detail: JSON.stringify(rl.issues) });
          const recLocked = Object.assign({}, lockedWith('POST /__mc_records__'), { pending: { list: recList } });
          const rl2 = analyze(recFiles, REGISTRY, loadCoverage(), recLocked);
          results.push({ name: 'K17i 合成锁外model_test_records写登记LOCKED_ROUTES → LOCK_OUTSIDE在先且REGISTRY_BAD名不副实', ok: rl2.issues.length > 0 && rl2.issues[0].code === 'LOCK_OUTSIDE' && /model_test_records/.test(rl2.issues[0].msg) && rl2.issues.some(i => i.code === 'REGISTRY_BAD' && /名不副实/.test(i.msg)), detail: JSON.stringify(rl2.issues) });
          // LOW-1 / 预筛 E1：REGISTRY 与名单的 until 必须一致
          const wrongUntil = analyze(routeFiles, routeRegistry, loadCoverage(), cfgWith(L.concat({ ...routeEntry, until: otherUntil })));
          results.push({ name: 'K17j 合成路由 REGISTRY 与名单 until 不一致 → PENDING_MISMATCH', ok: wrongUntil.issues.some(i => i.code === 'PENDING_MISMATCH' && /__mc_selftest__.*until.*不一致/.test(i.msg)), detail: JSON.stringify(wrongUntil.issues) });
          tagPend('K17k tag与宿主的until不一致 → PENDING_MISMATCH', tagList.map(e => e.key === tagHost ? { ...e, until: otherUntil } : e), /\[tag:selftest-pending-tag\].*until.*不一致/, tagHosts);
          const rn = analyze(faceFiles, REGISTRY.map((e, i) => (i === 1 ? Object.assign({}, e, { lock: 'derived', until: undefined }) : e)), loadCoverage(), base);
          results.push({ name: 'K17d derived 用在非 MECH 条目上 → REGISTRY_BAD', ok: rn.issues.length > 0 && rn.issues[0].code === 'REGISTRY_BAD' && /只给 MECH/.test(rn.issues[0].msg), detail: rn.issues.length ? `${rn.issues[0].code}：${rn.issues[0].msg.slice(0, 120)}` : '没有任何 issue' });
        }
        // L1：局部同名遮蔽不算锁
        synth('K18 对照：真正绑定到 .scoped(…) 的 withWriteLock → 零 issue', mkRoute('', `await withWriteLock('x', false, async () => { ${SQL} });`), lockedEntry, null, null);
        synth('K18b 路由处理器内局部 const withWriteLock = 假锁（遮蔽顶层的真锁）→ LOCK_OUTSIDE', mkRoute('', `const withWriteLock = async (l, t, f) => f(); await withWriteLock('x', false, async () => { ${SQL} });`), lockedEntry, null, 'LOCK_OUTSIDE');
        synth('K18c 形参同名遮蔽（handler 参数叫 withWriteLock）→ LOCK_OUTSIDE', (() => { const m = new Map(faceFiles); m.set(SRV, faceFiles.get(SRV) + `\n${LOCK_DECL}\napp.post('/__mc_lock__', async (req, res, withWriteLock) => { await withWriteLock('x', false, async () => { ${SQL} }); });\n`); return m; })(), lockedEntry, null, 'LOCK_OUTSIDE');
      }
    }
  }
  // ⑧ C1a2 必答变异（七个路由入锁后）：在内存副本上把写点挪出锁 / 回退登记，每条都要真的判红，且「首条」原因是预期的那条（不是别的原因碰巧红）。
  //   写点挪动用 AST 取最小语句：挪到路由处理器函数体开头（= 锁回调之外）；挪完 SQL 字面量文字不变，所以不会因「哈希变了」先报 UNREGISTERED。
  {
    const srv = faceFiles.get(SRV);
    const ps = parseSource(srv);
    const skipC = (name, why) => results.push({ name, ok: false, detail: `跳过：${why}（跳过 = 失败）` });
    if (ps.error) skipC('C1a2 必答变异 ①–⑥', `server.js 无法解析：${ps.error}`);
    else {
      const walkAll = (pred) => {
        const out = []; const st = [ps.ast];
        while (st.length) {
          const n = st.pop();
          if (!n || typeof n.type !== 'string') continue;
          if (pred(n)) out.push(n);
          for (const k of Object.keys(n)) {
            if (k === 'type' || k === 'start' || k === 'end') continue;
            const v = n[k];
            if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') st.push(c); }
            else if (v && typeof v.type === 'string') st.push(v);
          }
        }
        return out;
      };
      const routesSrv = collectNodes(ps.ast, ps.masked, SRV).routes;
      const routeRange = (key) => routesSrv.find(r => r.key === key);
      const isFnNode = (n) => n.type === 'FunctionExpression' || n.type === 'ArrowFunctionExpression' || n.type === 'FunctionDeclaration';
      const stmtAt = (pos) => walkAll(n => /(Statement|Declaration)$/.test(n.type) && n.type !== 'BlockStatement' && n.start <= pos && pos < n.end).sort((a, b) => (a.end - a.start) - (b.end - b.start))[0] || null;
      const handlerBodyOf = (key) => {
        const r = routeRange(key);
        if (!r) return null;
        const fns = walkAll(n => isFnNode(n) && n.body && n.body.type === 'BlockStatement' && n.start >= r.start && n.end <= r.end);
        return fns.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0] || null;
      };
      /** 路由 key 的范围内第 idx 处匹配 re 的位置（re 须带 g） */
      const posIn = (key, re, idx) => {
        const r = routeRange(key);
        if (!r) return -1;
        const seg = srv.slice(r.start, r.end);
        let m; let i = 0; re.lastIndex = 0;
        while ((m = re.exec(seg))) { if (i === idx) return r.start + m.index; i++; }
        return -1;
      };
      /** 把 pos 所在的最小语句挪到路由处理器函数体开头（锁回调之外）；wrap 可改写被挪的语句文本；返回新的 server.js 文本或 null */
      const moveOut = (key, pos, wrap) => {
        const st = pos >= 0 ? stmtAt(pos) : null; const hb = handlerBodyOf(key);
        if (!st || !hb) return null;
        const text = srv.slice(st.start, st.end);
        const ins = hb.body.start + 1;
        return srv.slice(0, ins) + '\n' + (wrap ? wrap(text) : text) + '\n' + srv.slice(ins, st.start) + srv.slice(st.end);
      };
      const asFiles = (txt) => { const m = new Map(faceFiles); m.set(SRV, txt); return m; };
      /** 首条 issue 的 code 必须是 code 且信息匹配 re；mustAlso 给出时，所有 issue 里还须有这些 code */
      const firstMust = (name, txt, code, re, mustAlso) => {
        if (txt === null || txt === undefined) { skipC(name, '变异锚点没找到'); return; }
        let r; try { r = analyze(asFiles(txt)); } catch (e) { results.push({ name, ok: false, detail: `分析抛异常：${e.message}` }); return; }
        const first = r.issues[0];
        const ok = !!first && first.code === code && (!re || re.test(first.msg)) && (mustAlso || []).every(c => r.issues.some(i => i.code === c));
        results.push({ name, ok, detail: first ? `首条 ${first.code}：${first.msg.slice(0, 150)}（共 ${r.issues.length} 条：${[...new Set(r.issues.map(i => i.code))].join('/')}）` : '没有任何 issue' });
      };
      const CS = 'PUT /api/models/:id/comment-split', VAL = 'POST /api/models/:id/validate', CL = 'POST /api/models/:id/change-log';
      // ① comment-split 的条件 UPDATE（所在语句 `const sql = "UPDATE data_models …"`）挪到锁外 → LOCK_OUTSIDE
      const csHit = baseline.hits.find(h => h.where === CS);
      firstMust('C1a2-① comment-split 的条件 UPDATE 挪到锁外 → LOCK_OUTSIDE', csHit ? moveOut(CS, csHit.litStart) : null, 'LOCK_OUTSIDE', /comment-split/);
      // ② validate 段二的三处 INSERT（DIM / DWD / ODS）任一挪到锁外 → LOCK_OUTSIDE
      ['DIM', 'DWD', 'ODS'].forEach((layer, i) => firstMust(`C1a2-②${'abc'[i]} validate 段二的 ${layer} INSERT model_test_records 挪到锁外 → LOCK_OUTSIDE`, moveOut(VAL, posIn(VAL, /INSERT INTO model_test_records/g, i)), 'LOCK_OUTSIDE', /model_test_records/));
      // ④ writeModelChangeLog 在锁外被调用一次（change-log 路由里的那条调用挪到处理器函数体开头）→ LOCK_OUTSIDE
      firstMust('C1a2-④ change-log 路由里的 await writeModelChangeLog( 挪到锁外 → LOCK_OUTSIDE（LOCK_ONLY_CALLEES）', moveOut(CL, posIn(CL, /await writeModelChangeLog\(/g, 0)), 'LOCK_OUTSIDE', /writeModelChangeLog/);
      // ⑤ bump-helper 改回 pending（调用点已全部在锁内）→ REGISTRY_BAD
      {
        const pendingReg = REGISTRY.map(e => (e.cls === 'MECH' ? Object.assign({}, e, { lock: 'pending', until: pendingUntil }) : e));
        const r = analyze(faceFiles, pendingReg);
        results.push({ name: 'C1a2-⑤ bump-helper 改回 pending（调用点已全部在锁内）→ REGISTRY_BAD', ok: r.issues.length > 0 && r.issues[0].code === 'REGISTRY_BAD' && /改成 lock: 'derived'/.test(r.issues[0].msg), detail: r.issues.length ? `首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 150)}` : '没有任何 issue' });
      }
      // ⑥ 锁回调里把 writeModelChangeLog 换回 insertModelChangeLog( → 判红（首条 LOCK_OUTSIDE，要求改用 await writeModelChangeLog）
      {
        const r = routeRange(CS);
        const seg = r ? srv.slice(r.start, r.end) : '';
        const from = 'await writeModelChangeLog(dbRunAsync, {';
        firstMust('C1a2-⑥ comment-split 锁回调里的 writeModelChangeLog 换回 insertModelChangeLog( → LOCK_OUTSIDE', seg.includes(from) ? srv.slice(0, r.start) + seg.replace(from, () => 'insertModelChangeLog({') + srv.slice(r.end) : null, 'LOCK_OUTSIDE', /insertModelChangeLog|writeModelChangeLog/);
      }
      // ⑨ C1a2 修复批：成员调用匹配 / LOCKED_ROUTES 真实存在 / precheck 只读
      {
        const anyIssue = (name, txt, code, re) => {
          if (txt === null || txt === undefined) { skipC(name, '变异锚点没找到'); return; }
          let r; try { r = analyze(asFiles(txt)); } catch (e) { results.push({ name, ok: false, detail: `分析抛异常：${e.message}` }); return; }
          const hit = r.issues.filter(i => i.code === code && (!re || re.test(i.msg)));
          results.push({ name, ok: hit.length > 0, detail: hit.length ? `${hit[0].code}：${hit[0].msg.slice(0, 150)}（首条 ${r.issues[0].code}，共 ${r.issues.length} 条）` : `没有 ${code}；实际 ${JSON.stringify(r.issues.map(i => i.code))}` });
        };
        const zeroIssue = (name, txt) => {
          const r = analyze(asFiles(txt));
          results.push({ name, ok: r.issues.length === 0, detail: r.issues.length ? `${r.issues.length} 条，首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 150)}` : '零 issue（符合预期）' });
        };
        // MED-3：x.writeModelChangeLog( 成员调用同样按名字匹配
        firstMust('C1a2-⑦a 锁外 changeLog.writeModelChangeLog( 成员调用 → LOCK_OUTSIDE（LOCK_ONLY_CALLEES 按成员名匹配）', srv + "\napp.post('/__mc_log__', async (req, res) => { await changeLog.writeModelChangeLog(dbRunAsync, { modelId: 1 }); });\n", 'LOCK_OUTSIDE', /writeModelChangeLog.*__mc_log__/);
        zeroIssue('C1a2-⑦b 对照：锁内 changeLog.writeModelChangeLog( 成员调用 → 零 issue', srv + "\napp.post('/__mc_log__', async (req, res) => { await mcWriteLock.scoped(MC_CODES)('x', false, async () => { await changeLog.writeModelChangeLog(dbRunAsync, { modelId: 1 }); }); });\n");
        // LOW-2：LOCKED_ROUTES 登记的路由改名后 → REGISTRY_BAD
        {
          const from = "app.put('/api/models/:id/comment-split'";
          anyIssue('C1a2-⑧ 已入锁路由（comment-split）改名而 LOCKED_ROUTES 没跟着改 → REGISTRY_BAD（登记的路由在源码里找不到）', srv.includes(from) ? srv.replace(from, () => "app.put('/api/models/:id/comment-split-renamed'") : null, 'REGISTRY_BAD', /LOCKED_ROUTES 登记的路由.*comment-split/);
        }
        // LOW-4：precheck 只读
        {
          const call = walkAll(n => n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'mcLock' && n.arguments[0] && n.arguments[0].value === 'comment-split')[0];
          const pre = call && call.arguments[3];
          const st = csHit ? stmtAt(csHit.litStart) : null;
          if (!pre || !st || !pre.body || pre.body.type !== 'BlockStatement') skipC('C1a2-⑨a comment-split 的条件 UPDATE 挪进它的 precheck → PRECHECK_WRITE', '找不到 comment-split 的 precheck 或条件 UPDATE 语句');
          else {
            const text = srv.slice(st.start, st.end);
            const ins = pre.body.start + 1;   // precheck 是第 4 个实参，在事务体 fn 之后，所以先删后插：插入点在被删语句之后
            const moved = srv.slice(0, st.start) + srv.slice(st.end, ins) + '\n' + text + '\n' + srv.slice(ins);
            firstMust('C1a2-⑨a comment-split 的条件 UPDATE 挪进它的 precheck（预检在 BEGIN 之前、事务之外）→ 首条 PRECHECK_WRITE', ins > st.end ? moved : null, 'PRECHECK_WRITE', /comment-split/);
          }
          const PRE = (body) => srv + `\napp.post('/__mc_pre__', async (req, res) => { await mcWriteLock.scoped(MC_CODES)('x', false, async () => {}, async () => { ${body} }); });\n`;
          anyIssue('C1a2-⑨b precheck 里 await writeModelChangeLog( → PRECHECK_WRITE', PRE('await writeModelChangeLog(dbRunAsync, { modelId: 1 });'), 'PRECHECK_WRITE', /writeModelChangeLog/);
          anyIssue('C1a2-⑨c precheck 里 await bumpConfigRev( → PRECHECK_WRITE', PRE('await bumpConfigRev(db, [1]);'), 'PRECHECK_WRITE', /bumpConfigRev/);
          anyIssue('C1a2-⑨d precheck 里 INSERT INTO model_test_records → PRECHECK_WRITE', PRE("await dbRunAsync('INSERT INTO model_test_records (model_id, config_rev) VALUES (1, 1)');"), 'PRECHECK_WRITE', /model_test_records/);
          anyIssue('C1a2-⑨e precheck 里 insertModelChangeLog( → PRECHECK_WRITE', PRE('insertModelChangeLog({ modelId: 1 });'), 'PRECHECK_WRITE', /insertModelChangeLog/);
          anyIssue('C1a2-⑨f precheck 里成员调用 changeLog.writeModelChangeLog( → PRECHECK_WRITE', PRE('await changeLog.writeModelChangeLog(dbRunAsync, { modelId: 1 });'), 'PRECHECK_WRITE', /writeModelChangeLog/);
          anyIssue('C1a2-⑨g precheck 里 data_models 写语句 → PRECHECK_WRITE', PRE("await dbRunAsync(\"UPDATE data_models SET domain = 'x' WHERE id = 1\");"), 'PRECHECK_WRITE', /data_models/);
          // 修复批 2 LOW-a：硬门——precheck 内任何以写动词开头的字面量 / buildModelChangeLogInsert( 调用，不按表名放行；每例首条都是 PRECHECK_WRITE
          firstMust('C1a2-⑨i（C4）precheck 里 INSERT INTO model_change_logs 字面量 → 首条 PRECHECK_WRITE', PRE("await dbRunAsync('INSERT INTO model_change_logs (model_id) VALUES (1)');"), 'PRECHECK_WRITE', /INSERT INTO model_change_logs/);
          firstMust('C1a2-⑨j（C5）precheck 里 buildModelChangeLogInsert + run → 首条 PRECHECK_WRITE', PRE('const b = buildModelChangeLogInsert({ modelId: 1 }); await dbRunAsync(b.sql, b.params);'), 'PRECHECK_WRITE', /buildModelChangeLogInsert/);
          firstMust('C1a2-⑨k（C7）precheck 里 UPDATE model_impl_objects（实现对象表）→ 首条 PRECHECK_WRITE', PRE("await dbRunAsync(\"UPDATE model_impl_objects SET reg_source = 'x' WHERE id = 1\");"), 'PRECHECK_WRITE', /UPDATE model_impl_objects/);
          firstMust('C1a2-⑨l precheck 里 UPDATE model_test_records → 首条 PRECHECK_WRITE', PRE("await dbRunAsync('UPDATE model_test_records SET invalidated = 1 WHERE model_id = 1');"), 'PRECHECK_WRITE', /UPDATE model_test_records/);
          firstMust('C1a2-⑨m precheck 里以注释开头的 DELETE 字面量（去前导空白与注释后判）→ 首条 PRECHECK_WRITE', PRE("await dbRunAsync('/* x */ DELETE FROM model_impl_links WHERE id = 1');"), 'PRECHECK_WRITE', /DELETE FROM model_impl_links/);
          zeroIssue('C1a2-⑨h 对照：precheck 里只读（SELECT）→ 零 issue', PRE("await dbGetAsync('SELECT 1');"));
        }
      }
    }
  }
  // ⑩ C1b1 必答变异（注册 / 批量注册入锁后，写点在 register.js）：内存副本，每条要真的判红，且「首条」是预期的那条（除注明「出现」的三例用 anyIssue 判存在）。
  {
    const REGSRC = faceFiles.get(REG);
    const srv = faceFiles.get(SRV);
    const skipC = (name, why) => results.push({ name, ok: false, detail: `跳过：${why}（跳过 = 失败）` });
    const pr = REGSRC === undefined ? { error: '扫描面里没有 register.js' } : parseSource(REGSRC);
    if (pr.error) skipC('C1b1 必答变异 ①–⑤', `register.js 无法解析：${pr.error}`);
    else {
      const walkR = (pred) => {
        const out = []; const st = [pr.ast];
        while (st.length) {
          const n = st.pop();
          if (!n || typeof n.type !== 'string') continue;
          if (pred(n)) out.push(n);
          for (const k of Object.keys(n)) {
            if (k === 'type' || k === 'start' || k === 'end') continue;
            const v = n[k];
            if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') st.push(c); }
            else if (v && typeof v.type === 'string') st.push(v);
          }
        }
        return out;
      };
      const asReg = (txt) => { const m = new Map(faceFiles); m.set(REG, txt); return m; };
      const asSrv = (txt) => { const m = new Map(faceFiles); m.set(SRV, txt); return m; };
      const run1 = (name, files) => { try { return analyze(files); } catch (e) { results.push({ name, ok: false, detail: `分析抛异常：${e.message}` }); return null; } };
      /** 首条 issue 的 code 必须是 code 且信息匹配 re */
      const first = (name, files, code, re) => {
        if (!files) { skipC(name, '变异锚点没找到'); return; }
        const r = run1(name, files); if (!r) return;
        const f = r.issues[0];
        results.push({ name, ok: !!f && f.code === code && (!re || re.test(f.msg)), detail: f ? `首条 ${f.code}：${f.msg.slice(0, 150)}（共 ${r.issues.length} 条：${[...new Set(r.issues.map(i => i.code))].join('/')}）` : '没有任何 issue' });
      };
      /** 任一 issue 是 code 且信息匹配 re */
      const some = (name, files, code, re) => {
        if (!files) { skipC(name, '变异锚点没找到'); return; }
        const r = run1(name, files); if (!r) return;
        const hit = r.issues.filter(i => i.code === code && (!re || re.test(i.msg)));
        results.push({ name, ok: hit.length > 0, detail: hit.length ? `${hit[0].code}：${hit[0].msg.slice(0, 150)}（首条 ${r.issues[0].code}，共 ${r.issues.length} 条）` : `没有 ${code}；实际 ${JSON.stringify(r.issues.map(i => i.code))}` });
      };
      /** 带 `// mc-write: label` 标签的写语句：返回 { from（标签注释起点）, to（语句终点）, text }；标签后第一条语句即写语句 */
      const taggedStmt = (label) => {
        const i = REGSRC.indexOf(`// mc-write: ${label}`);
        if (i < 0) return null;
        const st = walkR(n => /(Statement|Declaration)$/.test(n.type) && n.type !== 'BlockStatement' && n.start >= i).sort((a, b) => a.start - b.start)[0];
        return st ? { from: i, to: st.end, text: REGSRC.slice(i, st.end) } : null;
      };
      /** withWriteLock(label, …) 调用节点 */
      const lockCall = (label) => walkR(n => n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'withWriteLock' && n.arguments[0] && n.arguments[0].value === label)[0] || null;
      /** 把带标签的写语句从原处挪到文件末尾一个不是 TX 函数的具名函数里（锁外） */
      const moveOutside = (label) => {
        const t = taggedStmt(label);
        if (!t) return null;
        return REGSRC.slice(0, t.from) + REGSRC.slice(t.to) + `\nasync function __mcSelfTestOutside(run, s, f, params) {\n${t.text}\n}\n`;
      };

      // ① registerModelTx 的条件 DELETE 挪出事务内函数、在锁外执行 → LOCK_OUTSIDE
      first('C1b1-① registerModelTx 的条件 DELETE 挪出事务内函数（锁外执行）→ 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('register-replace-delete'); return t && asReg(t); })(), 'LOCK_OUTSIDE', /register-replace-delete/);
      // ② 批量注册的 INSERT 挪到锁外 → LOCK_OUTSIDE
      first('C1b1-② 批量注册的 INSERT 挪出事务内函数（锁外执行）→ 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('register-batch-insert'); return t && asReg(t); })(), 'LOCK_OUTSIDE', /register-batch-insert/);
      // ②b 单条注册的 INSERT 同样
      first('C1b1-②b 单条注册的 INSERT 挪出事务内函数（锁外执行）→ 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('register-insert'); return t && asReg(t); })(), 'LOCK_OUTSIDE', /register-insert/);
      // ③ 在注册的锁回调里直接调用路由级 purgeLinksOfModel( → LOCK_REENTRANT（会自锁）
      first('C1b1-③ 注册的锁回调里直接调用路由级 implObjectsModule.purgeLinksOfModel( → 首条 LOCK_REENTRANT（自锁）', (() => {
        const c = lockCall('register'); const fn = c && c.arguments[2];   // withWriteLock(label, txn, fn, precheck)
        if (!fn || !fn.body || fn.body.type !== 'BlockStatement') return null;
        return asReg(REGSRC.slice(0, fn.body.start + 1) + ' await implObjectsModule.purgeLinksOfModel(1); ' + REGSRC.slice(fn.body.start + 1));
      })(), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      first('C1b1-③b registerModelTx（TX 函数体）里直接调用路由级 purgeLinksOfModel( → 首条 LOCK_REENTRANT', (() => {
        const fn = walkR(n => n.type === 'FunctionDeclaration' && n.id && n.id.name === 'registerModelTx')[0];
        if (!fn) return null;
        return asReg(REGSRC.slice(0, fn.body.start + 1) + ' await purgeLinksOfModel(1); ' + REGSRC.slice(fn.body.start + 1));
      })(), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      first('C1b1-③c server.js 里某路由的锁回调直接调用 removeLinksForDeletedModel( → 首条 LOCK_REENTRANT', asSrv(srv + "\napp.post('/__mc_re__', async (req, res) => { await mcWriteLock.scoped(MC_CODES)('x', false, async () => { await implObjectsModule.removeLinksForDeletedModel(1); }); });\n"), 'LOCK_REENTRANT', /removeLinksForDeletedModel/);
      {   // 对照：同一调用在锁外（server.js 现有的 restore / syncCompanionTable 就是这样）→ 零 issue
        const r = run1('C1b1-③d', asSrv(srv + "\napp.post('/__mc_re__', async (req, res) => { await implObjectsModule.purgeLinksOfModel(1); });\n"));
        if (r) results.push({ name: 'C1b1-③d 对照：路由级 purgeLinksOfModel( 在锁外调用 → 零 issue', ok: r.issues.length === 0, detail: r.issues.length ? `${r.issues.length} 条，首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 150)}` : '零 issue（符合预期）' });
      }
      // ③e purgeLinksOfModelTx（LOCK_ONLY_CALLEES）在锁外被调用 → LOCK_OUTSIDE
      first('C1b1-③e purgeLinksOfModelTx( 在锁外被调用 → 首条 LOCK_OUTSIDE（LOCK_ONLY_CALLEES）', asSrv(srv + "\napp.post('/__mc_re__', async (req, res) => { await purgeLinksOfModelTx(dbRunAsync, 1); });\n"), 'LOCK_OUTSIDE', /purgeLinksOfModelTx.*__mc_re__/);
      // ④ 注册 precheck 里出现 DELETE FROM data_models 字面量 → PRECHECK_WRITE。变异方式：把已登记的条件 DELETE（带标签）原样挪进 withWriteLock('register') 的内联 precheck 箭头（挪后哈希 / 标签不变，不会先报 UNREGISTERED；precheck 仍在锁回调范围内，不报 LOCK_OUTSIDE）
      first('C1b1-④ 条件 DELETE FROM data_models 挪进注册的 precheck → 首条 PRECHECK_WRITE', (() => {
        const t = taggedStmt('register-replace-delete'); const c = lockCall('register'); const pre = c && c.arguments[3];
        if (!t || !pre || !pre.body || pre.body.type !== 'BlockStatement' || pre.body.start < t.to) return null;
        const ins = pre.body.start + 1;
        return asReg(REGSRC.slice(0, t.from) + REGSRC.slice(t.to, ins) + '\n' + t.text + '\n' + REGSRC.slice(ins));
      })(), 'PRECHECK_WRITE', /data_models|DELETE/);
      // ④b 具名预检函数（PRECHECK_FUNCTIONS）体内的写：registerModelPrecheck 里出现写语句字面量 / 写助手调用 → PRECHECK_WRITE
      const fnBody = (name) => { const f = walkR(n => n.type === 'FunctionDeclaration' && n.id && n.id.name === name)[0]; return f && f.body && f.body.type === 'BlockStatement' ? f.body.start + 1 : -1; };
      const injectInto = (name, code) => { const at = fnBody(name); return at < 0 ? null : asReg(REGSRC.slice(0, at) + ` ${code} ` + REGSRC.slice(at)); };
      some('C1b1-④b registerModelPrecheck（具名预检函数）里出现 DELETE FROM data_models 字面量 → PRECHECK_WRITE', injectInto('registerModelPrecheck', "await all('DELETE FROM data_models WHERE id = 1');"), 'PRECHECK_WRITE', /DELETE/);
      some('C1b1-④c registerBatchPrecheck 里出现 INSERT INTO model_change_logs 字面量 → PRECHECK_WRITE', injectInto('registerBatchPrecheck', "await all('INSERT INTO model_change_logs (model_id) VALUES (1)');"), 'PRECHECK_WRITE', /INSERT INTO model_change_logs/);
      some('C1b1-④d registerModelPrecheck 里调用 writeModelChangeLog( → PRECHECK_WRITE', injectInto('registerModelPrecheck', 'await writeModelChangeLog(all, { modelId: 1 });'), 'PRECHECK_WRITE', /writeModelChangeLog/);
      some('C1b1-④e registerModelPrecheck 声明被改名（PRECHECK_FUNCTIONS 登记过期）→ REGISTRY_BAD', asReg(REGSRC.split('async function registerModelPrecheck(').join('async function registerModelPrecheckRenamed(')), 'REGISTRY_BAD', /PRECHECK_FUNCTIONS/);
      // 修复批 MED-1：LOCK_REENTRANT 词法包含（具名预检函数体 / 锁回调里嵌套的 map、then 回调）——原先按最近一层函数判，这三种形态 0 issue
      first('C1b1-A 具名预检函数 registerModelPrecheck 体内调用路由级 purgeLinksOfModel( → 首条 LOCK_REENTRANT', injectInto('registerModelPrecheck', 'await implObjectsModule.purgeLinksOfModel(1);'), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      first('C1b1-B 注册锁回调里 Promise.all([1].map((id) => purgeLinksOfModel(id)))（嵌套箭头函数）→ 首条 LOCK_REENTRANT', (() => {
        const c = lockCall('register'); const fn = c && c.arguments[2];
        if (!fn || !fn.body || fn.body.type !== 'BlockStatement') return null;
        return asReg(REGSRC.slice(0, fn.body.start + 1) + ' await Promise.all([1].map((id) => implObjectsModule.purgeLinksOfModel(id))); ' + REGSRC.slice(fn.body.start + 1));
      })(), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      first('C1b1-D server.js mcLock 回调里 Promise.resolve().then(() => purgeLinksOfModel(1)) → 首条 LOCK_REENTRANT', asSrv(srv + "\napp.post('/__mc_re2__', async (req, res) => { await mcLock('x', false, async () => { await Promise.resolve().then(() => implObjectsModule.purgeLinksOfModel(1)); }); });\n"), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      // 修复批 LOW-1：precheck 禁用集合 = PRECHECK_FORBIDDEN_CALLS ∪ LOCK_ONLY_CALLEES 名 ∪ 同文件 TX_FUNCTIONS 名
      const injectPre = (label, code) => { const c = lockCall(label); const pre = c && c.arguments[3]; return pre && pre.body && pre.body.type === 'BlockStatement' ? asReg(REGSRC.slice(0, pre.body.start + 1) + ` ${code} ` + REGSRC.slice(pre.body.start + 1)) : null; };
      first('C1b1-G 注册的内联 precheck 里调用 purgeLinksOfModelTx(run, 1)（LOCK_ONLY_CALLEES 名）→ 首条 PRECHECK_WRITE', injectPre('register', 'await purgeLinksOfModelTx(run, 1);'), 'PRECHECK_WRITE', /purgeLinksOfModelTx/);
      first('C1b1-I 批量的内联 precheck 里调用 registerBatchRowTx(run, params)（同文件 TX_FUNCTIONS 名）→ 首条 PRECHECK_WRITE', injectPre('register-batch', 'await registerBatchRowTx(run, params);'), 'PRECHECK_WRITE', /registerBatchRowTx/);
      {
        const r = run1('C1b1-④f', faceFiles);
        if (r) results.push({ name: 'C1b1-④f 对照：真实源码（预检函数只读）→ 零 issue', ok: r.issues.length === 0, detail: r.issues.length ? `${r.issues.length} 条，首条 ${r.issues[0].code}` : '零 issue（符合预期）' });
      }
      // ⑤ POST /api/models / POST /api/models/batch 回到待入锁名单 → PENDING_MISMATCH（名单键在静态侧找不到 pending 宿主）
      for (const key of ['POST /api/models', 'POST /api/models/batch']) {
        const base = defaultLockCfg();
        const L = (base.pending && base.pending.list) || [];
        const r = analyze(faceFiles, REGISTRY, loadCoverage(), Object.assign({}, base, { pending: { list: L.concat([{ key, until: pendingUntil, reason: '自证' }]) } }));
        const f = r.issues[0];
        results.push({ name: `C1b1-⑤ ${key} 回到待入锁名单 → 首条 PENDING_MISMATCH`, ok: !!f && f.code === 'PENDING_MISMATCH' && r.issues.every(i => i.code === 'PENDING_MISMATCH') && new RegExp(`${key.replace(/[/:]/g, '\\$&')}.*找不到对应的 pending 宿主路由`).test(f.msg), detail: f ? `首条 ${f.code}：${f.msg.slice(0, 150)}` : '没有任何 issue' });
      }
      // ⑤b 反向：REGISTRY 里这三个写点改回 pending（until 不在枚举内 / 已入锁）→ 判红（登记与代码一致性）
      {
        const r = analyze(faceFiles, REGISTRY.map(e => (e.file === REG ? Object.assign({}, e, { lock: 'pending', until: 'C1b1' }) : e)));
        const f = r.issues[0];
        results.push({ name: 'C1b1-⑤b REGISTRY 把 register.js 的写点改写成 pending + until: C1b1（枚举已删）→ 首条 REGISTRY_BAD', ok: !!f && f.code === 'REGISTRY_BAD' && /until/.test(f.msg), detail: f ? `首条 ${f.code}：${f.msg.slice(0, 150)}` : '没有任何 issue' });
      }
    }
  }
  // ⑪ C1b2 必答变异（删除 / 恢复入锁后，写点在 lifecycle.js；purge-account 拆层在 impl-objects.js）：内存副本，每条要真的判红，且「首条」是预期的那条（注明「出现」的用 some 判存在）。
  {
    const LCSRC = faceFiles.get(LC);
    const IMPLSRC = faceFiles.get(IMPL);
    const srv = faceFiles.get(SRV);
    const skipC = (name, why) => results.push({ name, ok: false, detail: `跳过：${why}（跳过 = 失败）` });
    const plc = LCSRC === undefined ? { error: '扫描面里没有 lifecycle.js' } : parseSource(LCSRC);
    const pim = IMPLSRC === undefined ? { error: '扫描面里没有 impl-objects.js' } : parseSource(IMPLSRC);
    if (plc.error || pim.error) skipC('C1b2 必答变异 ①–⑤', `lifecycle.js / impl-objects.js 无法解析：${plc.error || pim.error}`);
    else {
      const walkOf = (p) => (pred) => {
        const out = []; const st = [p.ast];
        while (st.length) {
          const n = st.pop();
          if (!n || typeof n.type !== 'string') continue;
          if (pred(n)) out.push(n);
          for (const k of Object.keys(n)) {
            if (k === 'type' || k === 'start' || k === 'end') continue;
            const v = n[k];
            if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') st.push(c); }
            else if (v && typeof v.type === 'string') st.push(v);
          }
        }
        return out;
      };
      const walkL = walkOf(plc);
      const walkI = walkOf(pim);
      const asL = (txt) => { const m = new Map(faceFiles); m.set(LC, txt); return m; };
      const asI = (txt) => { const m = new Map(faceFiles); m.set(IMPL, txt); return m; };
      const asS = (txt) => { const m = new Map(faceFiles); m.set(SRV, txt); return m; };
      const first = (name, files, code, re) => {
        if (!files) { skipC(name, '变异锚点没找到'); return; }
        let r; try { r = analyze(files); } catch (e) { results.push({ name, ok: false, detail: `分析抛异常：${e.message}` }); return; }
        const f = r.issues[0];
        results.push({ name, ok: !!f && f.code === code && (!re || re.test(f.msg)), detail: f ? `首条 ${f.code}：${f.msg.slice(0, 150)}（共 ${r.issues.length} 条：${[...new Set(r.issues.map(i => i.code))].join('/')}）` : '没有任何 issue' });
      };
      const some = (name, files, code, re) => {
        if (!files) { skipC(name, '变异锚点没找到'); return; }
        let r; try { r = analyze(files); } catch (e) { results.push({ name, ok: false, detail: `分析抛异常：${e.message}` }); return; }
        const hit = r.issues.filter(i => i.code === code && (!re || re.test(i.msg)));
        results.push({ name, ok: hit.length > 0, detail: hit.length ? `${hit[0].code}：${hit[0].msg.slice(0, 150)}（首条 ${r.issues[0].code}，共 ${r.issues.length} 条）` : `没有 ${code}；实际 ${JSON.stringify(r.issues.map(i => i.code))}` });
      };
      /** 带 `// mc-write: label` 标签的写语句：返回 { from, to, text } */
      const taggedStmt = (label) => {
        const i = LCSRC.indexOf(`// mc-write: ${label}`);
        if (i < 0) return null;
        const st = walkL(n => /(Statement|Declaration)$/.test(n.type) && n.type !== 'BlockStatement' && n.start >= i).sort((a, b) => a.start - b.start)[0];
        return st ? { from: i, to: st.end, text: LCSRC.slice(i, st.end) } : null;
      };
      const lockCallL = (label) => walkL(n => n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'withWriteLock' && n.arguments[0] && n.arguments[0].value === label)[0] || null;
      const moveOutside = (label) => {
        const t = taggedStmt(label);
        if (!t) return null;
        return LCSRC.slice(0, t.from) + LCSRC.slice(t.to) + `\nasync function __mcSelfTestOutside(run, pre, input, parent) {\n${t.text}\n}\n`;
      };
      const bodyStart = (walk, name) => { const f = walk(n => n.type === 'FunctionDeclaration' && n.id && n.id.name === name)[0]; return f && f.body && f.body.type === 'BlockStatement' ? f.body.start + 1 : -1; };
      const injectL = (name, code) => { const at = bodyStart(walkL, name); return at < 0 ? null : asL(LCSRC.slice(0, at) + ` ${code} ` + LCSRC.slice(at)); };
      const injectI = (name, code) => { const at = bodyStart(walkI, name); return at < 0 ? null : asI(IMPLSRC.slice(0, at) + ` ${code} ` + IMPLSRC.slice(at)); };

      // ① 删除的级联软删除挪到锁外 → LOCK_OUTSIDE
      first('C1b2-① 删除事务的级联软删除（delete-companion-cascade）挪出事务内函数（锁外执行）→ 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('delete-companion-cascade'); return t && asL(t); })(), 'LOCK_OUTSIDE', /delete-companion-cascade/);
      first('C1b2-①b 删除事务的首条软删主表（delete-parent-softdelete）挪出事务内函数 → 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('delete-parent-softdelete'); return t && asL(t); })(), 'LOCK_OUTSIDE', /delete-parent-softdelete/);
      first('C1b2-①c 恢复事务的首条恢复主表（model-restore，A 类 inline）挪出事务内函数 → 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('model-restore'); return t && asL(t); })(), 'LOCK_OUTSIDE', /model-restore/);
      // ② 恢复事务体里调用路由级 purgeLinksOfModel( → LOCK_REENTRANT
      first('C1b2-② restoreModelTx（TX 函数体）里直接调用路由级 purgeLinksOfModel( → 首条 LOCK_REENTRANT（自锁）', injectL('restoreModelTx', 'await purgeLinksOfModel(1);'), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      first('C1b2-②b 删除事务 deleteModelTx 里直接调用路由级 implObjectsModule.removeLinksForDeletedModel( → 首条 LOCK_REENTRANT', injectL('deleteModelTx', 'await implObjectsModule.removeLinksForDeletedModel(1);'), 'LOCK_REENTRANT', /removeLinksForDeletedModel/);
      first('C1b2-②c 恢复的锁回调里 Promise.all([1].map((id) => purgeLinksOfModel(id)))（嵌套箭头函数）→ 首条 LOCK_REENTRANT', (() => {
        const c = lockCallL('model-restore'); const fn = c && c.arguments[2];
        if (!fn || !fn.body || fn.body.type !== 'BlockStatement') return null;
        return asL(LCSRC.slice(0, fn.body.start + 1) + ' await Promise.all([1].map((id) => implObjectsModule.purgeLinksOfModel(id))); ' + LCSRC.slice(fn.body.start + 1));
      })(), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      // ③ 恢复的具名预检函数里出现写语句字面量 → PRECHECK_WRITE
      first('C1b2-③ restoreModelPrecheck（具名预检函数）里出现 INSERT INTO model_change_logs 字面量 → 首条 PRECHECK_WRITE', injectL('restoreModelPrecheck', "await all('INSERT INTO model_change_logs (model_id) VALUES (1)');"), 'PRECHECK_WRITE', /INSERT INTO model_change_logs/);
      some('C1b2-③b restoreModelPrecheck 里出现 DELETE FROM data_models 字面量 → PRECHECK_WRITE（同时多一条未登记写点，用「出现」判）', injectL('restoreModelPrecheck', "await all('DELETE FROM data_models WHERE id = 1');"), 'PRECHECK_WRITE', /DELETE/);
      first('C1b2-③c deleteModelPrecheck 里调用 writeModelChangeLog( → 首条 PRECHECK_WRITE', injectL('deleteModelPrecheck', 'await writeModelChangeLog(all, { modelId: 1 });'), 'PRECHECK_WRITE', /writeModelChangeLog/);
      some('C1b2-③d restoreModelPrecheck 里调用同文件 TX 函数 createCompanionRowTx( → PRECHECK_WRITE（TX 调用图同时报一条 LOCK_OUTSIDE 在前，用「出现」判）', injectL('restoreModelPrecheck', 'await createCompanionRowTx(run, {});'), 'PRECHECK_WRITE', /createCompanionRowTx/);
      first('C1b2-③e impl-objects 的 purgeAccountPrecheck 里出现 INSERT INTO model_change_logs 字面量 → 首条 PRECHECK_WRITE', injectL('purgeAccountPrecheck', "await all('INSERT INTO model_change_logs (model_id) VALUES (1)');"), 'PRECHECK_WRITE', /INSERT INTO model_change_logs/);
      some('C1b2-③f lifecycle.js 的预检函数声明被改名（PRECHECK_FUNCTIONS 登记过期）→ REGISTRY_BAD', asL(LCSRC.split('async function deleteModelPrecheck(').join('async function deleteModelPrecheckRenamed(')), 'REGISTRY_BAD', /PRECHECK_FUNCTIONS/);
      // ④ createCompanionRowTx 的 INSERT 挪到 TX 函数外锁外执行 → LOCK_OUTSIDE
      first('C1b2-④ createCompanionRowTx 的 INSERT（restore-companion-create）挪出 TX 函数（锁外执行）→ 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('restore-companion-create'); return t && asL(t); })(), 'LOCK_OUTSIDE', /restore-companion-create/);
      first('C1b2-④b restoreCompanionRowTx 的 UPDATE（restore-companion-row）挪出 TX 函数 → 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('restore-companion-row'); return t && asL(t); })(), 'LOCK_OUTSIDE', /restore-companion-row/);
      first('C1b2-④c writeCompanionIdToParentTx 的簿记回写（restore-companion-id-writeback）挪出 TX 函数 → 首条 LOCK_OUTSIDE', (() => { const t = moveOutside('restore-companion-id-writeback'); return t && asL(t); })(), 'LOCK_OUTSIDE', /restore-companion-id-writeback/);
      first('C1b2-④d 恢复的锁回调之外调用 createCompanionRowTx（TX 函数在锁外被调用）→ 首条 LOCK_OUTSIDE', asL(LCSRC + '\nasync function __mcSelfTestCaller(run) { await createCompanionRowTx(run, {}); }\n'), 'LOCK_OUTSIDE', /createCompanionRowTx/);
      first('C1b2-④e restoreModelTx 里把 restoreCompanionRowTx 放进 forEach 回调（嵌套箭头函数不继承持锁证明）→ 首条 LOCK_OUTSIDE', (() => {
        const re = /await restoreCompanionRowTx\(run, get, \{ row: c, parent: p, status, linkCount: pre\.companionLinks \}\);/;
        const m = re.exec(LCSRC);
        return m ? asL(LCSRC.slice(0, m.index) + '[1].forEach(async () => { ' + m[0] + ' });' + LCSRC.slice(m.index + m[0].length)) : null;
      })(), 'LOCK_OUTSIDE', /restoreCompanionRowTx/);
      // ⑤ 删除 / 恢复任一键回到待入锁名单 → PENDING_MISMATCH
      for (const key of ['DELETE /api/models/:id', 'POST /api/models/:id/restore']) {
        const base = defaultLockCfg();
        const L = (base.pending && base.pending.list) || [];
        const r = analyze(faceFiles, REGISTRY, loadCoverage(), Object.assign({}, base, { pending: { list: L.concat([{ key, until: pendingUntil, reason: '自证' }]) } }));
        const f = r.issues[0];
        results.push({ name: `C1b2-⑤ ${key} 回到待入锁名单 → 首条 PENDING_MISMATCH`, ok: !!f && f.code === 'PENDING_MISMATCH' && r.issues.every(i => i.code === 'PENDING_MISMATCH') && new RegExp(`${key.replace(/[/:]/g, '\\$&')}.*找不到对应的 pending 宿主路由`).test(f.msg), detail: f ? `首条 ${f.code}：${f.msg.slice(0, 150)}` : '没有任何 issue' });
      }
      {   // ⑤b 反向：REGISTRY 里 lifecycle.js 的写点改写成 pending + until: C1b2（枚举已删）→ 首条 REGISTRY_BAD
        const r = analyze(faceFiles, REGISTRY.map(e => (e.file === LC ? Object.assign({}, e, { lock: 'pending', until: 'C1b2' }) : e)));
        const f = r.issues[0];
        results.push({ name: 'C1b2-⑤b REGISTRY 把 lifecycle.js 的写点改写成 pending + until: C1b2（枚举已删）→ 首条 REGISTRY_BAD', ok: !!f && f.code === 'REGISTRY_BAD' && /until/.test(f.msg), detail: f ? `首条 ${f.code}：${f.msg.slice(0, 150)}` : '没有任何 issue' });
      }
      // ⑥ impl-objects 的 purge-account 拆层：事务内层 / 删关系事务内层在锁外被调用 → LOCK_OUTSIDE
      first('C1b2-⑥ removeLinksForDeletedModelTx( 在锁外被调用 → 首条 LOCK_OUTSIDE（LOCK_ONLY_CALLEES，跨文件）', asS(srv + "\napp.post('/__mc_re__', async (req, res) => { await removeLinksForDeletedModelTx(dbRunAsync, 1); });\n"), 'LOCK_OUTSIDE', /removeLinksForDeletedModelTx.*__mc_re__/);
      first('C1b2-⑥b purgeAccountTx（impl-objects 的 TX 函数）在锁外被调用 → 首条 LOCK_OUTSIDE', asL(LCSRC + '\nasync function __mcSelfTestCaller() { await purgeAccountTx({ rows: [] }, 1, 2, null); }\n'), 'LOCK_OUTSIDE', /purgeAccountTx/);
      first('C1b2-⑥c purge-account 的锁回调里直接调用路由级 purgeLinksOfModel( → 首条 LOCK_REENTRANT', (() => {
        const c = walkL(n => n.type === 'CallExpression' && n.callee.type === 'Identifier' && n.callee.name === 'withAccountLock' && n.arguments[0] && n.arguments[0].value === 'purge-account')[0]; const fn = c && c.arguments[2];
        if (!fn || !fn.body || fn.body.type !== 'BlockStatement') return null;
        return asL(LCSRC.slice(0, fn.body.start + 1) + ' await purgeLinksOfModel(1); ' + LCSRC.slice(fn.body.start + 1));
      })(), 'LOCK_REENTRANT', /purgeLinksOfModel/);
      {
        const r = analyze(faceFiles);
        results.push({ name: 'C1b2-⑦ 对照：真实源码（lifecycle.js / impl-objects.js 拆层后）→ 零 issue', ok: r.issues.length === 0, detail: r.issues.length ? `${r.issues.length} 条，首条 ${r.issues[0].code}：${r.issues[0].msg.slice(0, 150)}` : '零 issue（符合预期）' });
      }
    }
  }
  return results;
}

// ───────────────────────────── 主流程 ─────────────────────────────
function main() {
  const argv = process.argv.slice(2);
  const face = loadScanFace();
  let pass = 0, fail = 0;
  const check = (label, cond, detail) => {
    if (cond) { pass++; return; }
    fail++;
    console.log(`FAIL ${label}${detail === undefined ? '' : '\n' + detail}`);
  };
  for (const p of face.pre) check(p.label, p.ok, p.detail);
  check('git 可见文件列表可取', !face.error, face.error);
  if (face.error) { console.log(`verify-model-write-classification PASS=${pass} FAIL=${fail}`); process.exit(1); }

  check('扫描面非空且含 server.js（硬门）', face.files.size >= 1 && face.files.has(SRV), `files=${face.files.size}`);
  const base = analyze(face.files);

  if (argv.includes('--list')) {
    for (const h of base.hits) console.log(`${h.file}\t${h.where}\t${h.kind}\t${h.hash}\tL${h.line}\t${h.entry ? h.entry.cls : '-'}\t${h.sqlHead}`);
    console.log(`writes=${base.hits.length} testInserts=${base.testInserts.length} issues=${base.issues.length}`);
    for (const i of base.issues) console.log(`ISSUE ${i.code} ${i.msg}`);
    return;
  }

  const nA = REGISTRY.filter(e => e.cls === 'A').length, nB = REGISTRY.filter(e => e.cls === 'B').length, nM = REGISTRY.filter(e => e.cls === 'MECH').length;
  check(`登记表结构：A=${nA} B=${nB} MECH=${nM}，总数 = 扫描到的写入点数 ${base.hits.length}`, REGISTRY.length === base.hits.length, `registry=${REGISTRY.length} hits=${base.hits.length}`);
  for (const i of base.issues) check(`${i.code}`, false, i.msg);
  check('model_test_records INSERT 全部带 config_rev（且至少扫到 1 处，防扫描面落空）', base.testInserts.length >= 1 && base.testInserts.every(t => t.hasConfigRev), `testInserts=${base.testInserts.length}`);
  check('A 类条目全部判定为「处理器内有递增助手」', base.hits.filter(h => h.entry && h.entry.cls === 'A').every(h => h.bumped === true));

  if (argv.includes('--self-test')) {
    if (base.issues.length) { check('自证前提：基线必须全绿（否则变异判红无意义）', false, `基线 issues=${base.issues.length}`); }
    else {
      const results = runSelfTest(face.files, base);
      for (const r of results) {
        check(`变异自证 ${r.name} → 判红`, r.ok, r.detail);
        if (argv.includes('--verbose')) console.log(`  [${r.ok ? 'RED-OK' : 'NOT-RED'}] ${r.name} :: ${r.detail}`);
      }
      check(`变异自证共 ${results.length} 例，六个必答 M1–M6 均已执行`, ['M1', 'M2', 'M3', 'M4', 'M5', 'M6'].every(p => results.some(r => r.name.startsWith(p + ' '))), results.map(r => r.name.slice(0, 3)).join(','));
    }
  }
  console.log(`verify-model-write-classification files=${face.files.size} writes=${base.hits.length} A=${nA} B=${nB} MECH=${nM} PASS=${pass} FAIL=${fail}${argv.includes('--self-test') ? ' (self-test)' : ''}`);
  process.exitCode = fail === 0 ? 0 : 1;
}

if (require.main === module) main();
module.exports = { analyze, REGISTRY, TX_FUNCTIONS, TAG_HOSTS, UNTIL_ENUM };

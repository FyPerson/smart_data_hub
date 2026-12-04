// verify-mc-write-lock.js — #121 C1a1：模型中心共用写锁（routes/model-center/write-lock.js）+ 测试期运行时持锁探针（write-lock-probe.js）
//
// 运行面：进程内，临时目录里建 sqlite 库，不起服务、不碰业务库、不连网。被测源码一律取「临时目录里的副本」（routes/model-center/*.js 整目录复制），
//   变异只改副本（--mutation=<id>），不改仓库文件；依赖（express、sqlite3）经 NODE_PATH 解析。
//
// 覆盖（编号即断言名前缀）：
//   L0 常量与工厂校验 · L1 FIFO · L2 等锁超时码（IMPL / MC 各一例，且两套码共用同一个互斥量）· L3 precheck 在 BEGIN 之前 / SKIP_TXN
//   L4 BEGIN 被占 ⇒ txBusy（且没有发 ROLLBACK）· L5 COMMIT / ROLLBACK 报 no transaction ⇒ txLost（§7 第 20 条助手层）
//   L6 impl-objects 工厂缺 writeLock 即抛错 · L7 runExpect（期望 0 跳过 / 期望 N 不符 ⇒ 500 MC_INVARIANT 且整体回滚，§7 第 41 条助手层）
//   L8 createWriteLock( 在非 scripts 源码里恰好一处调用（进程内唯一实例）· L9 writeLock.boundDb 与 impl-objects 的连接一致 · L10 5xx 的 ApiError 记 ERROR
//   P1–P12 探针：P1 锁内写放行 · P2 锁外写被拒（语句未执行、日志一行）· P3 名单内放行 · P4 prepare 形态 · P5 exec 形态 · P6 回调链嵌套写 · P7 no-request 不是通配 ·
//   P8 令牌释放后失效 · P9 判定函数（含单引号表名）· P10 对照 · P11 日志字段 / 重复安装 / 中间件 · P12 待入锁名单自身合法
//   P13 真实 express + multer 下请求上下文仍在 · P14 db.map / Statement#map 形态
//   R1 实例停止时读探针日志的收口点（scripts/lib/probe-log.js）：有 violation 判红、只有 pending 不判红、坏行判红 · R2 收口点接线的静态核对（stop() 先读后删再抛；test-env 退出清理同口径）
//   C1f2 修复批 1 新增：L11 ROLLBACK 自己失败一律 503 txLost（A3：原错误是 ApiError / MC_INVARIANT / 普通 Error 都一样，原错误挂 cause、日志带原 code）· L12 同一调用链重入同一实例写锁立即 500 WRITE_LOCK_REENTRANT（A4）·
//     P16 锁释放时仍有未完成语句记 violation（A1：forEach 里不 await / prepare 后 / 无回调 / exec）· P17 预检阶段写八张表判违规（A5）· P18 触发器间接写（A6：执行 CREATE TRIGGER 与安装时扫描 main / temp 已有触发器；Q33：含 CREATE TRIGGER 的 exec 整体判定、扫描失败判违规）
//
// 运行：node scripts/verify-mc-write-lock.js            基线（失败时保留临时目录并打印路径）
//       node scripts/verify-mc-write-lock.js --self-test  逐个变异起子进程跑本脚本；须判红，且「首条」失败断言按完整断言名命中（编号 + 空格开头、含登记的特征文字、不是「异常」行）
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { AsyncLocalStorage, AsyncResource } = require('node:async_hooks');

const SRC_DIR = path.join(__dirname, '..', 'routes', 'model-center');

// ───────────────────────────── 变异表（只改临时目录里的源码副本）─────────────────────────────
const LK = 'write-lock.js';
const PB = 'write-lock-probe.js';
const MUTATIONS = [
  { id: 'fifo-lifo', label: 'M-1 互斥量移交改成后进先出', expectPrefix: 'L1', file: LK, from: 'const next = waiters.shift();', to: 'const next = waiters.pop();' },
  { id: 'codes-mc-lost-wrong', label: 'M-2 MC 码表的 txLost 写成 IMPL 的码', expectPrefix: 'L0', file: LK, from: "txLost: 'MC_TX_LOST'", to: "txLost: 'IMPL_TX_LOST'" },
  { id: 'timeout-code-swapped', label: 'M-3 等锁超时一律报 IMPL 码（不看 codes）', expectPrefix: 'L2', file: LK, from: 'throw new ApiError(503, codes.lockBusy,', to: "throw new ApiError(503, 'IMPL_OBJECTS_MUTEX_BUSY'," },
  { id: 'precheck-after-begin', label: 'M-4 预检挪到 BEGIN 之后才执行', expectPrefix: 'L3', edits: [
    { file: LK, from: 'pre = await precheck();', to: 'pre = precheck;' },
    { file: LK, from: 'const out = await fn(pre);', to: "const out = await fn(typeof pre === 'function' ? await pre() : pre);" }] },
  { id: 'begin-busy-unmapped', label: 'M-5 BEGIN 失败不映射成 txBusy', expectPrefix: 'L4', file: LK, from: '/within a transaction|SQLITE_BUSY|database is locked/i', to: '/zzz_never_matches/' },
  { id: 'commit-lost-unmapped', label: 'M-6 COMMIT 报 no transaction 不映射成 txLost', expectPrefix: 'L5', file: LK, from: 'if (/no transaction is active/i.test(commitErr && commitErr.message)) {', to: 'if (false) {' },
  { id: 'rollback-lost-unmapped', label: 'M-7 ROLLBACK 报 no transaction 时不识别（日志退成「状态未知」；C1f2 A3 后两种失败都映射 txLost，只剩日志文字可区分）', expectPrefix: 'L11', file: LK, from: 'if (/no transaction is active/i.test(rbErr && rbErr.message)) {', to: 'if (false) {' },
  { id: 'runexpect-no-check', label: 'M-8 runExpect 不核对影响行数', expectPrefix: 'L7', file: LK, from: 'if (changes !== expected) {', to: 'if (false) {' },
  { id: 'runexpect-zero-runs', label: 'M-9 runExpect 期望 0 仍然发语句', expectPrefix: 'L7', file: LK, from: 'if (expected === 0) return { changes: 0, lastID: null, skipped: true };', to: '' },
  { id: 'writelock-optional', label: 'M-10 impl-objects 工厂不再要求 writeLock', expectPrefix: 'L6', file: 'impl-objects.js', from: 'requireNonViewer, canEditModel, writeLock })) {', to: 'requireNonViewer, canEditModel })) {' },
  { id: 'als-mark-off', label: 'M-11 去掉锁内 ALS 持锁标记', expectPrefix: 'P1', file: LK, from: 'if (token) return await als.run({ ...(als.getStore() || {}), mcWriteLock: token }, inner);', to: 'if (token) return await inner();' },
  { id: 'violation-still-executes', label: 'M-12 探针判违规后仍执行语句', expectPrefix: 'P2', file: PB, from: "if (err) return reject(this, bindFns(args), err);\n            return invoke(orig, this, sql, [sql], args, name === 'each' ? 'each' : 'last');", to: "if (err) { invoke(orig, this, sql, [sql], args, 'last'); return reject(this, bindFns(args), err); }\n            return invoke(orig, this, sql, [sql], args, name === 'each' ? 'each' : 'last');" },
  { id: 'pending-ignored', label: 'M-13 探针不认待入锁名单', expectPrefix: 'P3', file: PB, from: 'if (entry) {', to: 'if (false) {' },
  { id: 'probe-no-prepare', label: 'M-14 探针不包装 prepare', expectPrefix: 'P4', file: PB, from: "wrapMethod(db, 'prepare',", to: "wrapMethod(db, 'prepare_off'," },
  { id: 'probe-no-exec', label: 'M-15 探针不包装 exec', expectPrefix: 'P5', file: PB, from: "wrapMethod(db, 'exec',", to: "wrapMethod(db, 'exec_off'," },
  { id: 'probe-no-bind', label: 'M-16 探针不把回调绑到调用方的异步上下文', expectPrefix: 'P6', file: PB, from: "const bindFns = (args) => args.map((a) => (typeof a === 'function' ? AsyncResource.bind(a) : a));", to: 'const bindFns = (args) => args;' },
  { id: 'noreq-wildcard', label: 'M-17 无请求上下文的写被 no-request:* 名单条目放行（通配）', expectPrefix: 'P7', file: PB, from: 'const entry = pendingMap.get(key);', to: "const entry = pendingMap.get(key) || (key === 'no-request' ? pending.find((e) => e.key.startsWith('no-request:')) : undefined);" },
  { id: 'token-never-released', label: 'M-18 持锁令牌释放后仍有效（写锁不置 released）', expectPrefix: 'P8', file: LK, from: 'if (token) token.released = true;', to: '' },
  { id: 'probe-ignores-released', label: 'M-19 探针不看令牌是否已释放', expectPrefix: 'P8', file: PB, from: 'if (tok && !tok.released) {', to: 'if (tok) {' },
  { id: 'classify-misses-with', label: 'M-20 判定函数不认以 WITH 开头的写语句', expectPrefix: 'P9', file: PB, from: "'REPLACE', 'WITH']", to: "'REPLACE']" },
  { id: 'bare-no-request-allowed', label: 'M-21 pending 允许裸 no-request', expectPrefix: 'P7', file: PB, from: "if (e.key === 'no-request') throw", to: "if (false) throw" },
  { id: 'boundDb-unchecked', label: 'M-22 impl-objects 不核对 writeLock.boundDb 与自己的连接', expectPrefix: 'L9', file: 'impl-objects.js', from: 'if (writeLock.boundDb !== conn) throw', to: 'if (false) throw' },
  { id: 'invariant-not-logged', label: 'M-23 5xx 的 ApiError（含 MC_INVARIANT）不记 ERROR', expectPrefix: 'L10', file: LK, from: 'if (err instanceof ApiError && err.status === 500) logger.error(', to: 'if (false) logger.error(' },
  { id: 'status500-widened', label: 'M-23b 回到 status >= 500（503 的 txBusy / txLost 也重复记 ERROR）', expectPrefix: 'L10', file: LK, from: 'if (err instanceof ApiError && err.status === 500) logger.error(', to: 'if (err instanceof ApiError && err.status >= 500) logger.error(' },
  { id: 'second-createWriteLock', label: 'M-24 非 scripts 源码里多出一处 createWriteLock(', expectPrefix: 'L8', file: 'acceptance.js', from: "'use strict';", to: "'use strict';\nrequire('./write-lock').createWriteLock({ db: {}, logger: {} });" },
  { id: 'multer-not-bound', label: 'M-25 bindMulterForProbe 不绑定 next', expectPrefix: 'P13', file: PB, from: "typeof next === 'function' ? AsyncResource.bind(next) : next", to: 'next' },
  { id: 'quote-single-missed', label: 'M-26 判定函数不认单引号表名', expectPrefix: 'P9', file: PB, from: String.raw`\\['"]?(`, to: String.raw`\\["]?(` },
  { id: 'map-not-wrapped', label: 'M-27 探针不包装 db.map', expectPrefix: 'P14', file: PB, from: "for (const name of ['run', 'get', 'all', 'each', 'map']) {\n        wrapMethod(db, name,", to: "for (const name of ['run', 'get', 'all', 'each']) {\n        wrapMethod(db, name," },
  { id: 'probelog-ignores-violation', label: 'M-28 停止时读探针日志，但忽略 violation 行', expectPrefix: 'R1', file: '../../scripts/lib/probe-log.js', from: "if (rec.kind === 'violation') out.violations.push(rec);", to: '' },
  { id: 'probelog-own-filename', label: 'M-30 probe-log.js 另存一份日志文件名（与探针写的不是同一个）', expectPrefix: 'R1', file: '../../scripts/lib/probe-log.js', from: "const { PROBE_LOG_FILE, PROBE_FATAL_EXIT_CODE } = require('../../routes/model-center/write-lock-probe');", to: "const { PROBE_FATAL_EXIT_CODE } = require('../../routes/model-center/write-lock-probe');\nconst PROBE_LOG_FILE = 'mc-write-probe-renamed.jsonl';" },
  { id: 'split-single-quote-only', label: 'M-31 exec 拆句退回只认单引号（不认注释 / 双引号 / 反引号 / 方括号；只改 splitStatements 的开关，stripSqlComments 不变）', expectPrefix: 'P5', file: PB, from: 'const SPLIT_LEX_ALL = true;', to: 'const SPLIT_LEX_ALL = false;' },
  { id: 'probe-install-no-create', label: 'M-32 安装探针时不创建 / 不校验日志文件', expectPrefix: 'P15', edits: [
    { file: PB, from: "fs.appendFileSync(logFile, '');", to: 'void 0;' },
    { file: PB, from: "if (!fs.statSync(logFile).isFile()) throw new Error('路径存在但不是普通文件');", to: 'void 0;' }] },
  { id: 'probe-append-failure-silent', label: 'M-33 日志追加失败只记 stderr、进程不退出', expectPrefix: 'P15', file: PB, from: '            process.exit(PROBE_FATAL_EXIT_CODE);', to: '            void 0;' },
  { id: 'probe-append-failure-delayed', label: 'M-34 日志追加失败后延迟 200 毫秒才退出（留出窗口）', expectPrefix: 'P15', file: PB, from: '            process.exit(PROBE_FATAL_EXIT_CODE);', to: '            setTimeout(() => process.exit(PROBE_FATAL_EXIT_CODE), 200);' },
  { id: 'probelog-ignores-bad-line', label: 'M-29 停止时读探针日志，解析不了的行当作没有', expectPrefix: 'R1', file: '../../scripts/lib/probe-log.js', from: 'catch (_) { out.bad += 1; continue; }', to: 'catch (_) { continue; }' },
  { id: 'probelog-ignores-unknown-kind', label: '未知 kind 被忽略', expectPrefix: 'R1', file: '../../scripts/lib/probe-log.js', from: "(rec.kind !== 'violation' && rec.kind !== 'pending')", to: "typeof rec.kind !== 'string'" },
  // ── C1f2 修复批 1（A1 / A3 / A4 / A5 / A6：每条修复一条以上变异，还原修复 ⇒ 指定断言判红）──
  { id: 'unfinished-not-reported', label: 'M-35 A1 写锁释放前不核对未完成语句数', expectPrefix: 'P16', file: LK, from: "if (token && token.inflight > 0 && typeof token.onReleaseUnfinished === 'function') {", to: 'if (false) {' },
  { id: 'unfinished-stmt-not-tracked', label: 'M-36 A1 Statement（prepare 之后）的执行不统计', expectPrefix: 'P16', file: PB, from: "return invoke(orig, this, sql, [], args, name === 'each' ? 'each' : 'last');", to: 'return orig.apply(this, bindFns(args));' },
  { id: 'unfinished-nocb-not-tracked', label: 'M-37 A1 没有回调的语句不统计（不追加完成回调）', expectPrefix: 'P16', file: PB, from: "out.push(function (err) { done(); if (err && self && typeof self.emit === 'function') self.emit('error', err); });", to: 'done();' },
  { id: 'each-single-fn-tracked', label: 'M-49 LOW-1 each 只有行回调时也追加完成回调并计入 inflight', expectPrefix: 'P16', file: PB, from: '            done(); return out;\n        } else if', to: '            if (fnIdx.length === 1) { out.push(function (err) { done(); if (err && self && typeof self.emit === \'function\') self.emit(\'error\', err); }); return out; }\n            done(); return out;\n        } else if' },
  { id: 'rollback-apierror-not-overridden', label: 'M-38 A3 ROLLBACK 失败时原错误是 ApiError 则保持原错误（回到旧口径）', expectPrefix: 'L5', file: LK, from: 'err = lost;', to: 'if (!(err instanceof ApiError)) err = lost;' },
  { id: 'rollback-other-failure-swallowed', label: 'M-39 A3 ROLLBACK 因其他原因失败只记日志、不映射 txLost', expectPrefix: 'L11', file: LK, from: 'if (rbErr) {', to: 'if (rbErr && /no transaction is active/i.test(rbErr.message)) {' },
  { id: 'reentrant-not-checked', label: 'M-40 A4 不检查重入（内层进等待队列）', expectPrefix: 'L12', file: LK, from: 'if (outer && !outer.released) {', to: 'if (false) {' },
  { id: 'reentrant-ignores-released', label: 'M-41 A4 重入判定不看持有标记是否已释放', expectPrefix: 'L12', file: LK, from: 'if (outer && !outer.released) {', to: 'if (outer) {' },
  { id: 'precheck-phase-not-set', label: 'M-42 A5 预检期间不把令牌阶段置为 precheck', expectPrefix: 'P17', file: LK, from: "if (token) token.phase = 'precheck';", to: 'void 0;' },
  { id: 'probe-ignores-precheck-phase', label: 'M-43 A5 探针不看令牌阶段', expectPrefix: 'P17', file: PB, from: "if (tok.phase === 'precheck') {", to: 'if (false) {' },
  { id: 'precheck-phase-not-reset', label: 'M-44 A5 预检结束后令牌阶段不恢复 body', expectPrefix: 'P17', file: LK, from: "finally { if (token) token.phase = 'body'; }", to: 'finally { void 0; }' },
  { id: 'trigger-not-judged', label: 'M-45 A6 执行 CREATE TRIGGER 时不判触发器间接写', expectPrefix: 'P18', file: PB, from: 'const trig = indirectTriggerWrite(sql);', to: 'const trig = null;' },
  { id: 'trigger-exec-skipped', label: 'M-46 Q33-A2 去掉「含 CREATE TRIGGER 的 exec 整体判定」，回到拆句逐句判（85 号原形态的触发器体写漏过）', expectPrefix: 'P18', file: PB, from: 'if (execContainsTrigger(text)) {', to: 'if (false) {' },
  { id: 'trigger-exec-on-probe-table-exempt', label: 'M-50 Q33-A2 含触发器的 exec 整体判定只看触发器所在表不在八张表（加回所在表豁免）', expectPrefix: 'P18', file: PB, from: 'const w = execWholeTextWrite(text);', to: String.raw`const w = [...text.matchAll(/\bON\s+(\w+)/gi)].some((m) => PROBE_TABLE_SET.has(m[1].toLowerCase())) ? null : execWholeTextWrite(text);` },
  { id: 'trigger-exec-detect-no-lex', label: 'M-52 Q33-A2 含触发器的检测不做词法（在原文里找，字符串 / 引号标识符 / 注释里的 CREATE TRIGGER 也算）', expectPrefix: 'P18', file: PB, from: 'return TRIGGER_HEAD_ANYWHERE_RE.test(plain);', to: 'return TRIGGER_HEAD_ANYWHERE_RE.test(sql);' },
  { id: 'trigger-scan-failure-silent', label: 'M-51 Q33-A3 安装时触发器扫描失败只 resolve、不记 violation（当作没有触发器）', expectPrefix: 'P18', file: PB, from: 'const scanFailed = (reason) => recordViolation({', to: 'const scanFailed = (reason) => void ({' },
  { id: 'trigger-scan-skipped', label: 'M-47 A6 安装时不判已有触发器', expectPrefix: 'P18', file: PB, from: 'const bad = indirectTriggerWrite(r.sql, r.tbl_name);', to: 'const bad = null;' },
  { id: 'trigger-on-probe-table-flagged', label: 'M-48 A6 建在八张表上的触发器也判间接写（去掉所在表豁免）', expectPrefix: 'P18', file: PB, from: 'if (on && PROBE_TABLE_SET.has(String(on).toLowerCase())) return null;', to: 'void 0;' },
];
const mutArg = process.argv.find((x) => x.startsWith('--mutation='));
const MUTATION = mutArg ? MUTATIONS.find((m) => m.id === mutArg.slice('--mutation='.length)) : null;
if (mutArg && !MUTATION) { console.log('FAIL 未知变异：' + mutArg); process.exit(1); }

// 每个变异期望的「首条失败断言」：完整断言名里的一段特征文字（expectPrefix 是断言编号，必须以「编号 + 空格」开头，所以 P1 不会误中 P10；特征文字再钉死具体是哪一条）。
//   「异常」行（section 捕获的未预期抛错）不算命中：变异必须让某条断言按它自己的判据变红，而不是靠一个异常把整段打断。
const EXPECT_NAME = {
  'probelog-ignores-unknown-kind': '未知 kind 各计一条坏记录',
  'fifo-lifo': 'FIFO：持锁者结束后按排队顺序', 'codes-mc-lost-wrong': '常量：IMPL_CODES 与 MC_CODES', 'timeout-code-swapped': '等锁超时（MC 码）',
  'precheck-after-begin': '预检在 BEGIN 之前，其返回值', 'begin-busy-unmapped': 'BEGIN 撞上他模块事务（IMPL）', 'commit-lost-unmapped': '而 ROLLBACK 正常（IMPL，只注入 COMMIT 失败）',
  'rollback-lost-unmapped': 'ERROR 日志写明「ROLLBACK 报 no transaction is active」', 'runexpect-no-check': 'runExpect 期望 1 实际 2', 'runexpect-zero-runs': 'runExpect 期望 0：不发语句',
  'writelock-optional': '工厂缺 writeLock', 'als-mark-off': '锁内写放行（txn = false 与 txn = true 各一例）', 'violation-still-executes': '锁外写（键不在名单）被拒',
  'pending-ignored': '名单内的请求键放行', 'probe-no-prepare': 'prepare().run 形态在锁外被拒', 'probe-no-exec': 'db.exec 多语句里含目标表写入',
  'probe-no-bind': '回调链里嵌套发出的写在锁内放行', 'noreq-wildcard': '无请求上下文的写（名单里有 no-request:startup 也一样）被拒', 'token-never-released': '持锁令牌在锁释放后失效',
  'probe-ignores-released': '持锁令牌在锁释放后失效', 'classify-misses-with': '判定函数：写动词 + 八张目标表', 'bare-no-request-allowed': 'pending 里写裸 no-request',
  'boundDb-unchecked': 'writeLock 绑定的连接（boundDb）与 db 不是同一个', 'invariant-not-logged': 'status 500 的 ApiError（含 MC_INVARIANT）记 ERROR', 'status500-widened': '对照：4xx 业务错误、503（txLost）', 'second-createWriteLock': 'createWriteLock( 在非 scripts 源码里恰好出现一次',
  'multer-not-bound': 'multer 解析后请求上下文仍在', 'quote-single-missed': '判定函数：写动词 + 八张目标表', 'map-not-wrapped': 'db.map 形态在锁外被拒',
  'probelog-ignores-violation': '日志里有一条 violation', 'probelog-ignores-bad-line': '无法解析的行', 'probelog-own-filename': '日志文件名单一来源', 'split-single-quote-only': 'db.exec 拆句按 SQL 词法', 'probe-install-no-create': '安装探针时日志文件不可写', 'probe-append-failure-silent': '日志追加失败 ⇒ 测试实例进程以退出码', 'probe-append-failure-delayed': '日志追加失败 ⇒ 立即退出（没有延迟窗口）',
  'unfinished-not-reported': 'forEach 里不 await 的写', 'unfinished-stmt-not-tracked': 'prepare().run 不 await', 'unfinished-nocb-not-tracked': '没有回调的 db.run 不等待',
  'each-single-fn-tracked': 'LOW-1：db.each 只有行回调', 'rollback-apierror-not-overridden': '同上但原错误已是 ApiError（IMPL）', 'rollback-other-failure-swallowed': 'ROLLBACK 以其他错误失败（IMPL',
  'reentrant-not-checked': '同一异步调用链在持锁期间重入同一实例的写锁（IMPL）', 'reentrant-ignores-released': '对照：锁释放之后才执行的延迟回调（还带着旧上下文）取锁不算重入（IMPL）',
  'precheck-phase-not-set': '预检（precheck）阶段写八张表之一', 'probe-ignores-precheck-phase': '预检（precheck）阶段写八张表之一', 'precheck-phase-not-reset': '正例：只读预检 + 事务体写',
  'trigger-not-judged': '执行 CREATE TRIGGER（普通表上、体里写 data_models）', 'trigger-exec-skipped': '85 号原形态：持锁上下文里 db.exec 的触发器体含 CASE', 'trigger-exec-on-probe-table-exempt': '含触发器的 exec 建在八张表上、体里写八张表', 'trigger-exec-detect-no-lex': 'execContainsTrigger 词法', 'trigger-scan-failure-silent': '触发器扫描失败（db.all 的回调收到 err）', 'trigger-scan-skipped': '安装探针时扫描 main 与 temp 里已有的触发器',
  'trigger-on-probe-table-flagged': '判定函数：建在八张表上的触发器',
};
function selfTest() {
  let pass = 0, fail = 0;
  for (const m of MUTATIONS) {
    const r = spawnSync(process.execPath, [__filename, '--mutation=' + m.id], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 120000 });
    if (r.error || r.signal) { fail++; console.log('FAIL 变异 ' + m.label + '：超时或被杀（' + ((r.error && r.error.code) || r.signal) + '），不计为判红'); continue; }
    const out = (r.stdout || '') + (r.stderr || '');
    const fails = out.split('\n').filter((l) => l.startsWith('FAIL '));
    const want = EXPECT_NAME[m.id];
    // 首条失败必须就是预期断言：编号 + 空格开头、含特征文字、不是「异常」行（不是「存在失败」）
    const causal = !!want && fails.length > 0 && fails[0].startsWith('FAIL ' + m.expectPrefix + ' ') && fails[0].includes(want) && !/^FAIL \S+ 异常：/.test(fails[0]);
    if (r.status !== 0 && causal) { pass++; console.log('  变异 ' + m.label + ' → 判红（' + fails.length + ' 条失败；首条因果断言：' + fails[0].slice(0, 160) + '）'); }
    else { fail++; console.log('FAIL 变异 ' + m.label + '：' + (r.status === 0 ? '没有任何断言变红' : '变红了但首条失败不是预期的「' + m.expectPrefix + ' … ' + want + '」断言（或是异常行）：' + (fails[0] || out.slice(-300)).slice(0, 200))); }
  }
  console.log(`verify-mc-write-lock --self-test PASS=${pass} FAIL=${fail}`);
  process.exitCode = fail === 0 ? 0 : 1;
}

// ───────────────────────────── 小工具 ─────────────────────────────
const deferred = () => { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; };
const expectReject = async (fn) => { try { await fn(); return null; } catch (e) { return e; } };
function replaceExactlyOnce(file, from, to, label) {
  const raw = fs.readFileSync(file, 'utf8');
  const eol = raw.includes('\r\n') ? '\r\n' : '\n';
  const text = raw.replace(/\r\n/g, '\n');
  const needle = from.replace(/\r\n/g, '\n');
  const first = text.indexOf(needle);
  if (first < 0 || text.indexOf(needle, first + 1) >= 0) throw new Error(`变异锚点${first < 0 ? '找不到' : '不唯一'}：${label} / ${needle.slice(0, 60)}`);
  const changed = text.slice(0, first) + to.replace(/\r\n/g, '\n') + text.slice(first + needle.length);
  // 匹配只看LF，副本写回仍沿用目标文件的CRLF / LF，不把检出差异带进变异语义。
  fs.writeFileSync(file, eol === '\r\n' ? changed.replace(/\n/g, '\r\n') : changed);
}
/** 不用 fs.rmSync（Node v24 对中文路径静默不删）：逐个 unlink / rmdir，lstat 不跟随联接 */
function removeTree(dir) {
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name);
    const st = fs.lstatSync(p);
    if (st.isDirectory() && !st.isSymbolicLink()) removeTree(p); else fs.unlinkSync(p);
  }
  fs.rmdirSync(dir);
}

async function main() {
  let pass = 0, fail = 0;
  const check = (name, cond, detail) => { if (cond) pass++; else { fail++; console.log(`FAIL ${name}${detail === undefined ? '' : '\n  ' + detail}`); } };
  const info = (s) => console.log('  [info] ' + s);
  const section = async (prefix, fn) => { try { await fn(); } catch (e) { fail++; console.log(`FAIL ${prefix} 异常：${(e && e.stack) || e}`); } };

  // 被测代码取临时目录里的副本；变异只改副本
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-write-lock-'));
  // 副本目录保持与仓库同构：<work>/routes/model-center 与 <work>/scripts/lib（probe-log.js 用相对路径 ../../routes/model-center/write-lock-probe 取日志文件名常量）
  const mcDir = path.join(work, 'routes', 'model-center');
  const libDir = path.join(work, 'scripts', 'lib');
  fs.mkdirSync(mcDir, { recursive: true });
  fs.mkdirSync(libDir, { recursive: true });
  for (const f of fs.readdirSync(SRC_DIR)) if (f.endsWith('.js')) fs.copyFileSync(path.join(SRC_DIR, f), path.join(mcDir, f));
  fs.copyFileSync(path.join(__dirname, 'lib', 'probe-log.js'), path.join(libDir, 'probe-log.js'));   // 探针日志读取（实例停止时的收口点用）：副本，变异 M-28 / M-29 改它
  if (MUTATION) for (const e of (MUTATION.edits || [MUTATION])) replaceExactlyOnce(path.join(mcDir, e.file), e.from, e.to, MUTATION.label);
  process.env.NODE_PATH = path.join(__dirname, '..', 'node_modules');   // 副本在临时目录里，依赖（express）经 NODE_PATH 解析
  require('node:module')._initPaths();
  const sqlite3 = require('sqlite3');
  const WL = require(path.join(mcDir, 'write-lock.js'));
  const PR = require(path.join(mcDir, 'write-lock-probe.js'));
  const { createWriteLock, runExpect, ApiError, skipTxn, IMPL_CODES, MC_CODES } = WL;
  const logger = { warn() {}, error() {}, info() {} };

  const openDb = (file) => new Promise((res, rej) => { const d = new sqlite3.Database(file, (e) => (e ? rej(e) : res(d))); });
  const pRun = (db, sql, params = []) => new Promise((res, rej) => db.run(sql, params, function (e) { if (e) rej(e); else res({ changes: this.changes, lastID: this.lastID }); }));
  const pAll = (db, sql, params = []) => new Promise((res, rej) => db.all(sql, params, (e, rows) => (e ? rej(e) : res(rows))));
  const pClose = (db) => new Promise((res) => db.close(() => res()));

  const dbA = await openDb(path.join(work, 'lock.db'));
  const dbB = await openDb(path.join(work, 'probe.db'));
  try {
    // ═════════ 一、锁语义（无 ALS、无探针）═════════
    await section('L0', async () => {
      check('L0 常量：IMPL_CODES 与 MC_CODES 手写期望全等且已冻结（对外错误码不变）',
        JSON.stringify(IMPL_CODES) === '{"lockBusy":"IMPL_OBJECTS_MUTEX_BUSY","txBusy":"IMPL_TX_BUSY","txLost":"IMPL_TX_LOST"}'
        && JSON.stringify(MC_CODES) === '{"lockBusy":"MC_LOCK_BUSY","txBusy":"MC_TX_BUSY","txLost":"MC_TX_LOST"}' && Object.isFrozen(IMPL_CODES) && Object.isFrozen(MC_CODES),
        JSON.stringify([IMPL_CODES, MC_CODES]));
      const thrown = (fn) => { try { fn(); return null; } catch (e) { return e; } };
      check('L0 工厂：缺 db / 缺 logger / 钩子非函数 / waitTimeoutMs 非正数 / als 不是 AsyncLocalStorage ⇒ 抛错，消息点名该项',
        /db/.test(String((thrown(() => createWriteLock({ logger })) || {}).message))
        && /logger/.test(String((thrown(() => createWriteLock({ db: dbA })) || {}).message))
        && /onLockQueued/.test(String((thrown(() => createWriteLock({ db: dbA, logger, onLockQueued: 'x' })) || {}).message))
        && /onTxBegun/.test(String((thrown(() => createWriteLock({ db: dbA, logger, onTxBegun: null })) || {}).message))
        && /waitTimeoutMs/.test(String((thrown(() => createWriteLock({ db: dbA, logger, waitTimeoutMs: 0 })) || {}).message))
        && /als/.test(String((thrown(() => createWriteLock({ db: dbA, logger, als: {} })) || {}).message)));
      check('L0 工厂：全部可选项缺省 ⇒ 正常构造，返回 scoped / runExpect', typeof createWriteLock({ db: dbA, logger }).scoped === 'function' && typeof createWriteLock({ db: dbA, logger }).runExpect === 'function');
    });

    await section('L1', async () => {
      const lock = createWriteLock({ db: dbA, logger });
      const w = lock.scoped(IMPL_CODES);
      const order = [];
      const gate = deferred(), started = deferred();
      const first = w('first', false, async () => { order.push('first-start'); started.resolve(); await gate.promise; order.push('first-end'); });
      await started.promise;
      const second = w('second', false, async () => { order.push('second'); });
      const third = w('third', false, async () => { order.push('third'); });
      gate.resolve();
      await Promise.all([first, second, third]);
      check('L1 FIFO：持锁者结束后按排队顺序依次执行（first → second → third），互不交错', JSON.stringify(order) === '["first-start","first-end","second","third"]', JSON.stringify(order));
      check('L1 fn 抛错也释放锁：下一个调用照常执行', await w('after-throw-1', false, async () => { throw new Error('boom'); }).then(() => false, (e) => e.message === 'boom') && (await w('after-throw-2', false, async () => 'ok')) === 'ok');
    });

    await section('L2', async () => {
      for (const [name, codes, want, holderCodes] of [['IMPL', IMPL_CODES, 'IMPL_OBJECTS_MUTEX_BUSY', MC_CODES], ['MC', MC_CODES, 'MC_LOCK_BUSY', IMPL_CODES]]) {
        const lock = createWriteLock({ db: dbA, logger, waitTimeoutMs: 30 });
        const waiter = lock.scoped(codes);
        const holder = lock.scoped(holderCodes);   // 持锁者来自另一套码：同一个互斥量，才会让 waiter 排队超时
        const gate = deferred(), started = deferred();
        const held = holder('hold', false, async () => { started.resolve(); await gate.promise; });
        await started.promise;
        const e = await expectReject(() => waiter('waiter', false, async () => 'never'));
        check(`L2 等锁超时（${name} 码）：${want}，503，ApiError，文案沿用`, e instanceof ApiError && e.status === 503 && e.code === want && e.message === '系统繁忙，请稍后重试', String(e && e.code));
        gate.resolve(); await held;
        check(`L2 超时后互斥量未损坏（${name}）：持锁者释放后新调用照常执行`, (await waiter('again', false, async () => 'ok')) === 'ok');
      }
    });

    await section('L3', async () => {
      const trace = [];
      const traced = { run(sql, params, cb) { trace.push(String(sql).trim().split(/\s+/).slice(0, 2).join(' ')); dbA.run(sql, params, cb); } };
      const w = createWriteLock({ db: traced, logger }).scoped(MC_CODES);
      let got = await w('p', true, async (pre) => { trace.push('FN:' + pre); return 'done'; }, async () => { trace.push('PRECHECK'); return 'pre-value'; });
      check('L3 预检在 BEGIN 之前，其返回值作为 fn 的参数：PRECHECK → BEGIN IMMEDIATE → FN → COMMIT', got === 'done' && JSON.stringify(trace) === '["PRECHECK","BEGIN IMMEDIATE","FN:pre-value","COMMIT"]', JSON.stringify(trace));
      trace.length = 0;
      const e1 = await expectReject(() => w('p', true, async () => { trace.push('FN'); }, async () => { trace.push('PRECHECK'); throw new ApiError(409, 'X', 'x'); }));
      check('L3 预检抛错：原样抛出，不发 BEGIN、不发 ROLLBACK、不执行 fn', e1 instanceof ApiError && e1.status === 409 && JSON.stringify(trace) === '["PRECHECK"]', JSON.stringify(trace));
      trace.length = 0;
      got = await w('p', true, async () => { trace.push('FN'); return 'no'; }, async () => { trace.push('PRECHECK'); return skipTxn('skipped-value'); });
      check('L3 预检返回 skipTxn(value)：不开事务、不执行 fn，直接返回 value', got === 'skipped-value' && JSON.stringify(trace) === '["PRECHECK"]', JSON.stringify(trace));
      trace.length = 0;
      await w('p', false, async () => { trace.push('FN'); });
      check('L3 txn = false：不发 BEGIN / COMMIT', JSON.stringify(trace) === '["FN"]', JSON.stringify(trace));
      trace.length = 0;
      const e2 = await expectReject(() => w('p', true, async () => { throw new Error('db-error'); }));
      check('L3 事务体抛错：整体 ROLLBACK 后原样抛出（BEGIN IMMEDIATE → ROLLBACK）', e2 && e2.message === 'db-error' && JSON.stringify(trace) === '["BEGIN IMMEDIATE","ROLLBACK"]', JSON.stringify(trace));
    });

    await section('L4', async () => {
      for (const [name, codes, want] of [['IMPL', IMPL_CODES, 'IMPL_TX_BUSY'], ['MC', MC_CODES, 'MC_TX_BUSY']]) {
        const w = createWriteLock({ db: dbA, logger }).scoped(codes);
        await pRun(dbA, 'BEGIN');   // 他模块已开的事务
        const e = await expectReject(() => w('x', true, async () => 'never'));
        let commitOk = true;
        try { await pRun(dbA, 'COMMIT'); } catch (_) { commitOk = false; }   // 他模块的事务还活着 ⇔ 本模块没有发 ROLLBACK
        check(`L4 BEGIN 撞上他模块事务（${name}）：503 ${want}，且没有发 ROLLBACK（他模块事务仍可 COMMIT）`, e instanceof ApiError && e.status === 503 && e.code === want && commitOk, `${e && e.code} commitOk=${commitOk}`);
      }
    });

    await section('L5', async () => {
      for (const [name, codes, want] of [['IMPL', IMPL_CODES, 'IMPL_TX_LOST'], ['MC', MC_CODES, 'MC_TX_LOST']]) {
        const w = createWriteLock({ db: dbA, logger }).scoped(codes);
        await pRun(dbA, 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, grp TEXT, v TEXT)');
        // 只让 COMMIT 报错（其余语句真实执行）：ROLLBACK 能成功，所以 COMMIT 这条映射缺失时错误会原样漏出（真实 sqlite 上 ROLLBACK 也会报 no transaction，会经另一条路径被映射，区分不出来）
        const commitFails = { run(sql, params, cb) { if (/^\s*COMMIT/i.test(sql)) return cb.call({ changes: 0, lastID: 0 }, new Error('SQLITE_ERROR: cannot commit - no transaction is active')); return dbA.run(sql, params, cb); } };
        let e = await expectReject(() => createWriteLock({ db: commitFails, logger }).scoped(codes)('x', true, async () => {}));
        check(`L5 COMMIT 报 no transaction is active 而 ROLLBACK 正常（${name}，只注入 COMMIT 失败）：503 ${want}，不把原始错误漏给调用方`, e instanceof ApiError && e.status === 503 && e.code === want, `${e && e.code} ${e && e.message}`);
        await pRun(dbA, 'ROLLBACK').catch(() => {});   // 注入的 COMMIT 失败并没有真的结束事务（映射成功时锁也不会再发 ROLLBACK）：收掉它，免得污染下面的真实 sqlite 用例
        e = await expectReject(() => w('x', true, async () => { await pRun(dbA, 'ROLLBACK'); }));   // 他模块在本事务期间无条件 ROLLBACK
        check(`L5 COMMIT 报 no transaction is active（${name}）：503 ${want}（结果未知）`, e instanceof ApiError && e.status === 503 && e.code === want, `${e && e.code} ${e && e.message}`);
        e = await expectReject(() => w('x', true, async () => { await pRun(dbA, 'ROLLBACK'); throw new Error('body-failed'); }));
        check(`L5 事务体失败后 ROLLBACK 报 no transaction is active（${name}，原错误不是 ApiError）：503 ${want}`, e instanceof ApiError && e.status === 503 && e.code === want, `${e && e.code} ${e && e.message}`);
        e = await expectReject(() => w('x', true, async () => { await pRun(dbA, 'ROLLBACK'); throw new ApiError(409, 'BIZ', 'biz'); }));
        check(`L5 同上但原错误已是 ApiError（${name}）：ROLLBACK 报 no transaction ⇒ 一律 503 ${want}（结果未知），原业务错误挂在 cause 上（C1f2 A3：不再被原错误覆盖）`, e instanceof ApiError && e.status === 503 && e.code === want && e.cause instanceof ApiError && e.cause.code === 'BIZ', `${e && e.status} ${e && e.code} cause=${e && e.cause && e.cause.code}`);
        check(`L5 TX_LOST 之后锁与连接可继续使用（${name}）`, (await w('after', true, async () => { await pRun(dbA, "INSERT INTO items (grp, v) VALUES ('l5', 'ok')"); return 'ok'; })) === 'ok');
      }
    });

    await section('L6', async () => {
      const createImplObjects = require(path.join(mcDir, 'impl-objects.js'));
      const fn = () => {};
      const base = { db: dbA, logger, authenticateToken: fn, requireAdmin: fn, requireNonViewer: fn, canEditModel: fn };
      const thrown = (deps) => { try { createImplObjects(deps); return null; } catch (e) { return e; } };
      const e1 = thrown(base);
      check('L6 impl-objects 工厂缺 writeLock ⇒ 抛错（fail-closed，不自己建一个），消息点名 writeLock', !!e1 && /writeLock/.test(e1.message), String(e1 && e1.message));
      const e2 = thrown({ ...base, writeLock: {} });
      check('L6 writeLock 不是 createWriteLock 的返回对象 ⇒ 抛错', !!e2 && /writeLock/.test(e2.message), String(e2 && e2.message));
      const ok = thrown({ ...base, writeLock: createWriteLock({ db: dbA, logger }) });
      check('L6 对照：传入真实 writeLock ⇒ 正常构造', ok === null, String(ok && ok.message));
    });

    await section('L7', async () => {
      await pRun(dbA, "DELETE FROM items");
      await pRun(dbA, "INSERT INTO items (id, grp, v) VALUES (1, 'g', 'orig'), (3, 'h', 'orig3')");
      // a. 期望 0：不发语句
      const calls = [];
      const r0 = await runExpect(async (sql) => { calls.push(sql); return { changes: 1 }; }, 'UPDATE items SET v = 1', [], 0).catch((err) => ({ err: String(err && err.message) }));   // 发了语句会因影响行数不符抛 MC_INVARIANT：这里收成断言失败，不让它变成异常行
      check('L7 runExpect 期望 0：不发语句，直接返回 { changes: 0, skipped: true }', calls.length === 0 && !r0.err && r0.changes === 0 && r0.skipped === true, JSON.stringify([calls, r0]));
      // b. 期望 N 相符
      let armed = false;
      const lock = createWriteLock({ db: dbA, logger, onLockAcquired: async () => { if (armed) { armed = false; await pRun(dbA, "INSERT INTO items (id, grp, v) VALUES (2, 'g', 'outsider')"); } } });
      const w = lock.scoped(MC_CODES);
      const run = (sql, p = []) => pRun(dbA, sql, p);
      const okRes = await w('ok', true, async () => lock.runExpect(run, "UPDATE items SET v = 'new' WHERE id = 1", [], 1));
      check('L7 runExpect 期望 1 且恰好影响 1 行：返回结果，事务提交', okRes.changes === 1 && (await pAll(dbA, 'SELECT v FROM items WHERE id = 1'))[0].v === 'new');
      // c. 不符：锁外插一条（锁已取得、事务未开之前有人插了第二条 g 行），期望 1 实际 2
      await pRun(dbA, "UPDATE items SET v = 'orig' WHERE id = 1");
      armed = true;
      const e = await expectReject(() => w('mismatch', true, async () => {
        await lock.runExpect(run, "UPDATE items SET v = 'first-write' WHERE id = 3", [], 1);
        await lock.runExpect(run, "UPDATE items SET v = 'changed' WHERE grp = 'g'", [], 1);
      }));
      const rows = await pAll(dbA, 'SELECT id, v FROM items ORDER BY id');
      check('L7 runExpect 期望 1 实际 2：500 MC_INVARIANT（ApiError，文案含「内部不变量被破坏」）', e instanceof ApiError && e.status === 500 && e.code === 'MC_INVARIANT' && /内部不变量被破坏/.test(e.message), `${e && e.code} ${e && e.message}`);
      check('L7 不符之后整个事务回滚：同事务里先成功的写（id=3）与不符的写（g 组）都没有留下', rows.find((x) => x.id === 3).v === 'orig3' && rows.find((x) => x.id === 1).v === 'orig' && rows.find((x) => x.id === 2).v === 'outsider', JSON.stringify(rows));
      const bad = await expectReject(() => runExpect(run, 'SELECT 1', [], 1.5));
      check('L7 expected 不是非负整数 ⇒ TypeError', bad instanceof TypeError, String(bad));
      check('L7 模块级 runExpect 与 lock.runExpect 是同一个函数', lock.runExpect === runExpect);
    });

    // ═════════ 一·二、进程内唯一实例 / 绑定连接 / 5xx 留痕（修复批 L4 / L3 / L7）═════════
    await section('L8', async () => {
      // 静态：非 scripts 源码里 createWriteLock( 恰好一处调用（server.js 的 mcWriteLock）。routes/model-center 取临时副本（变异改的是副本），其余取真实文件
      const acorn = require('acorn');
      const root = path.join(__dirname, '..');
      const SKIP = new Set(['node_modules', 'scripts', 'public', 'tmp', 'uploads', 'archive', '.git']);
      const files = [];
      const walk = (dir) => {
        for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
          const p = path.join(dir, ent.name);
          if (ent.isDirectory()) { if (!SKIP.has(ent.name) && p !== SRC_DIR) walk(p); } else if (ent.name.endsWith('.js')) files.push(p);
        }
      };
      walk(root);
      for (const f of fs.readdirSync(mcDir)) if (f.endsWith('.js')) files.push(path.join(mcDir, f));
      const found = [];
      for (const f of files) {
        const ast = acorn.parse(fs.readFileSync(f, 'utf8'), { ecmaVersion: 'latest', sourceType: 'script', allowHashBang: true, allowReturnOutsideFunction: true, allowAwaitOutsideFunction: true });
        const st = [ast];
        while (st.length) {
          const n = st.pop();
          if (!n || typeof n.type !== 'string') continue;
          if (n.type === 'CallExpression' && ((n.callee.type === 'Identifier' && n.callee.name === 'createWriteLock') || (n.callee.type === 'MemberExpression' && !n.callee.computed && n.callee.property.name === 'createWriteLock'))) found.push(path.basename(f));
          for (const k of Object.keys(n)) { const v = n[k]; if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') st.push(c); } else if (v && typeof v.type === 'string') st.push(v); }
        }
      }
      check('L8 createWriteLock( 在非 scripts 源码里恰好出现一次（进程内唯一实例，就是服务入口文件的 mcWriteLock）', found.length === 1 && found[0] === 'server' + '.js', JSON.stringify({ scanned: files.length, found }));
    });

    await section('L9', async () => {
      const createImplObjects = require(path.join(mcDir, 'impl-objects.js'));
      const fn = () => {};
      const spare = new sqlite3.Database(':memory:');
      const other = createWriteLock({ db: spare, logger });
      const deps = { db: dbA, logger, authenticateToken: fn, requireAdmin: fn, requireNonViewer: fn, canEditModel: fn };
      let err = null; try { createImplObjects({ ...deps, writeLock: other }); } catch (e) { err = e; }
      await new Promise((res) => spare.close(() => res()));
      check('L9 writeLock 绑定的连接（boundDb）与 db 不是同一个连接对象 ⇒ impl-objects 工厂抛错（BEGIN / COMMIT 与事务体语句不得落在不同连接上）', !!err && /boundDb/.test(err.message), String(err && err.message));
      const same = createWriteLock({ db: dbA, logger });
      let err2 = null; try { createImplObjects({ ...deps, writeLock: same }); } catch (e) { err2 = e; }
      check('L9 对照：writeLock.boundDb 就是 db ⇒ 正常构造；createWriteLock 返回的 boundDb 即传入的连接', same.boundDb === dbA && err2 === null, String(err2 && err2.message));
    });

    await section('L10', async () => {
      const errs = [];
      const lg = { warn() {}, info() {}, error: (m) => errs.push(String(m)) };
      const lock = createWriteLock({ db: dbA, logger: lg });
      const w = lock.scoped(MC_CODES, { logTag: 'tagx' });
      const run = (sql, p = []) => pRun(dbA, sql, p);
      await pRun(dbA, 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, grp TEXT, v TEXT)');
      await pRun(dbA, "DELETE FROM items"); await pRun(dbA, "INSERT INTO items (id, grp, v) VALUES (1, 'g', 'a'), (2, 'g', 'b')");
      await expectReject(() => w('inv-label', true, async () => lock.runExpect(run, "UPDATE items SET v = 'z' WHERE grp = 'g'", [], 1)));
      check('L10 status 500 的 ApiError（含 MC_INVARIANT）记 ERROR 日志，带 label 与 code（方案 §3.0.2 不变量被破坏必须留痕）', errs.length === 1 && /tagx:inv-label/.test(errs[0]) && /MC_INVARIANT/.test(errs[0]), JSON.stringify(errs));
      errs.length = 0;
      await expectReject(() => w('biz', true, async () => { throw new ApiError(409, 'BIZ', 'biz'); }));
      await expectReject(() => w('plain', true, async () => { throw new Error('db-error'); }));
      // 503（lockBusy / txBusy / txLost）在各自分支已有 warn / error，这里不再重复记：用 COMMIT 丢失（txLost，分支内本来就 logger.error 一条）验证总数恰为 1，不是 2
      const errs503 = [];
      const lock503 = createWriteLock({ db: { run(sql, params, cb) { if (/^\s*COMMIT/i.test(sql)) return cb.call({ changes: 0, lastID: 0 }, new Error('SQLITE_ERROR: cannot commit - no transaction is active')); return dbA.run(sql, params, cb); } }, logger: { warn() {}, info() {}, error: (m) => errs503.push(String(m)) } });
      const e503 = await expectReject(() => lock503.scoped(MC_CODES, { logTag: 'tagy' })('lost-label', true, async () => {}));
      await pRun(dbA, 'ROLLBACK').catch(() => {});
      check('L10 对照：4xx 业务错误、503（txLost）与非 ApiError 的普通错误不重复记 ERROR（txLost 只有它自己分支那一条）', errs.length === 0 && !!e503 && e503.status === 503 && errs503.length === 1 && /no transaction is active/.test(errs503[0]), JSON.stringify([errs, errs503]));
    });

    // ═════════ 一·三、C1f2 修复批 1：ROLLBACK 失败一律 txLost（A3）· 重入立即报错（A4）═════════
    await section('L11', async () => {
      await pRun(dbA, 'CREATE TABLE IF NOT EXISTS items (id INTEGER PRIMARY KEY, grp TEXT, v TEXT)');
      for (const [name, codes, want] of [['IMPL', IMPL_CODES, 'IMPL_TX_LOST'], ['MC', MC_CODES, 'MC_TX_LOST']]) {
        // a. 原错误是 500 MC_INVARIANT：事务期间他模块 ROLLBACK，之后 runExpect 的 UPDATE 以自动提交落库（影响 2 行，期望 1）→ MC_INVARIANT → 清理时 ROLLBACK 报 no transaction
        await pRun(dbA, 'DELETE FROM items'); await pRun(dbA, "INSERT INTO items (id, grp, v) VALUES (1, 'g', 'a'), (2, 'g', 'b')");
        const errsA = [];
        const lockA = createWriteLock({ db: dbA, logger: { warn() {}, info() {}, error: (m) => errsA.push(String(m)) } });
        const runA = (sql, p = []) => pRun(dbA, sql, p);
        const e1 = await expectReject(() => lockA.scoped(codes)('inv-lost', true, async () => { await pRun(dbA, 'ROLLBACK'); await lockA.runExpect(runA, "UPDATE items SET v = 'z' WHERE grp = 'g'", [], 1); }));
        check(`L11 原错误是 500 MC_INVARIANT 而 ROLLBACK 报 no transaction is active（${name}）：对外 503 ${want}（结果未知），不再返回 MC_INVARIANT，原错误挂在 cause 上`, e1 instanceof ApiError && e1.status === 503 && e1.code === want && e1.cause instanceof ApiError && e1.cause.code === 'MC_INVARIANT', `${e1 && e1.status} ${e1 && e1.code} cause=${e1 && e1.cause && e1.cause.code}`);
        check(`L11 同上（${name}）：ERROR 日志写明「ROLLBACK 报 no transaction is active」并带原 code 与 message（MC_INVARIANT）`, errsA.some((m) => /inv-lost/.test(m) && /ROLLBACK 报 no transaction is active/.test(m) && /MC_INVARIANT/.test(m) && /内部不变量被破坏/.test(m)), JSON.stringify(errsA));
        // b. ROLLBACK 以别的原因失败（连接上的事务其实还开着）：同样 503 txLost，日志写明「ROLLBACK 失败，连接事务状态未知」
        const errsB = [];
        const rbFails = { run(sql, params, cb) { if (/^\s*ROLLBACK/i.test(sql)) return cb.call({ changes: 0, lastID: 0 }, new Error('SQLITE_IOERR: disk I/O error')); return dbA.run(sql, params, cb); } };
        const lockB2 = createWriteLock({ db: rbFails, logger: { warn() {}, info() {}, error: (m) => errsB.push(String(m)) } });
        const e2 = await expectReject(() => lockB2.scoped(codes)('rb-other', true, async () => { throw new ApiError(409, 'BIZ', 'biz'); }));
        await pRun(dbA, 'ROLLBACK').catch(() => {});   // 注入的 ROLLBACK 失败没有真的结束连接上的事务：收掉，免得下一例的 BEGIN 撞上它（报 txBusy）
        const e3 = await expectReject(() => lockB2.scoped(codes)('rb-other2', true, async () => { throw new Error('db-error'); }));
        await pRun(dbA, 'ROLLBACK').catch(() => {});
        check(`L11 ROLLBACK 以其他错误失败（${name}，原错误是 ApiError / 普通 Error 各一例）：都是 503 ${want}，原错误挂在 cause 上`, e2 instanceof ApiError && e2.status === 503 && e2.code === want && e2.cause && e2.cause.code === 'BIZ' && e3 instanceof ApiError && e3.status === 503 && e3.code === want && e3.cause && e3.cause.message === 'db-error', `${e2 && e2.code}/${e3 && e3.code}`);
        check(`L11 同上（${name}）：ERROR 日志写明「ROLLBACK 失败，连接事务状态未知」，带原 code / message`, errsB.some((m) => /rb-other/.test(m) && /ROLLBACK 失败，连接事务状态未知/.test(m) && /BIZ/.test(m)) && errsB.some((m) => /rb-other2/.test(m) && /db-error/.test(m)), JSON.stringify(errsB));
        check(`L11 对照：ROLLBACK 成功时原错误原样抛出（${name}，409 BIZ 与普通 Error），不被包成 txLost`, await (async () => {
          const w = createWriteLock({ db: dbA, logger }).scoped(codes);
          const a = await expectReject(() => w('ok-rb', true, async () => { throw new ApiError(409, 'BIZ', 'biz'); }));
          const b = await expectReject(() => w('ok-rb2', true, async () => { throw new Error('plain'); }));
          return a instanceof ApiError && a.status === 409 && a.code === 'BIZ' && b && b.message === 'plain';
        })());
      }
    });

    await section('L12', async () => {
      for (const [name, codes] of [['IMPL', IMPL_CODES], ['MC', MC_CODES]]) {
        const queued = [];
        const lock = createWriteLock({ db: dbA, logger, waitTimeoutMs: 50, onLockQueued: (label) => { queued.push(label); } });   // 等锁超时缩到 50ms：没有重入检查时内层会在 50ms 后报 lockBusy，码不对
        const w = lock.scoped(codes);
        const e = await expectReject(() => w('outer', false, async () => { await w('inner', false, async () => 'x'); }));
        check(`L12 同一异步调用链在持锁期间重入同一实例的写锁（${name}）：立即 500 WRITE_LOCK_REENTRANT，不进等待队列（onLockQueued 只见到 outer）`, e instanceof ApiError && e.status === 500 && e.code === 'WRITE_LOCK_REENTRANT' && JSON.stringify(queued) === '["outer"]', `${e && e.status} ${e && e.code} queued=${JSON.stringify(queued)}`);
        queued.length = 0;
        const helper = () => w('inner2', false, async () => 'x');   // 经助手函数的间接重入
        const e2 = await expectReject(() => w('outer2', true, async () => { await pRun(dbA, 'SELECT 1').catch(() => {}); await helper(); }));
        check(`L12 间接重入（外层回调 await 助手函数，助手里再取同一实例的锁，${name}）同样立即报 WRITE_LOCK_REENTRANT；外层事务照常回滚释放锁`, e2 instanceof ApiError && e2.code === 'WRITE_LOCK_REENTRANT' && JSON.stringify(queued) === '["outer2"]' && (await w('after-reentrant', false, async () => 'ok')) === 'ok', `${e2 && e2.code} queued=${JSON.stringify(queued)}`);
        let later;
        await w('capture', false, async () => { later = AsyncResource.bind(() => w('deferred', false, async () => 'deferred-ok')); });
        const late = await expectReject(() => later());   // 锁已释放，函数还带着当时的异步上下文（含旧持有标记）
        check(`L12 对照：锁释放之后才执行的延迟回调（还带着旧上下文）取锁不算重入（${name}）`, late === null && (await later()) === 'deferred-ok', String(late && late.message));
        const other = createWriteLock({ db: dbA, logger, waitTimeoutMs: 50 }).scoped(codes);
        const cross = await expectReject(() => w('own', false, async () => { await other('other-instance', false, async () => 'x'); }));
        check(`L12 对照：持有的是另一个实例的锁不算重入（${name}，每个实例自带持有标记）`, cross === null, String(cross && cross.code));
      }
    });

    // ═════════ 二、探针（ALS + 共享连接包装）═════════
    const als = new AsyncLocalStorage();
    const logFile = path.join(work, 'mc-write-probe.jsonl');
    const pendingList = [
      { key: 'POST /pending-route', until: 'C1a2', reason: '自测：名单内的键' },
      { key: 'no-request:startup', until: 'C1a2', reason: '自测：带说明的 no-request 条目，不得被当成通配' },
    ];
    for (const sql of [
      'CREATE TABLE data_models (id INTEGER PRIMARY KEY AUTOINCREMENT, table_name TEXT)',
      'CREATE TABLE model_change_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)',
      'CREATE TABLE model_versions (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)',
      'CREATE TABLE model_test_records (id INTEGER PRIMARY KEY AUTOINCREMENT, v TEXT)',
      'CREATE TABLE other_tbl (x INTEGER)',
    ]) await pRun(dbB, sql);
    const lockB = createWriteLock({ db: dbB, logger, als });
    const wB = lockB.scoped(MC_CODES);
    const probe = PR.installWriteProbe(dbB, { als, pending: pendingList, logFile, logger });
    const inReq = (method, route, fn, baseUrl = '') => als.run({ req: { method, baseUrl, route: { path: route } } }, fn);
    const count = async (table, where = '1 = 1') => (await pAll(dbB, `SELECT COUNT(*) AS c FROM ${table} WHERE ${where}`))[0].c;
    const logLines = () => (fs.existsSync(logFile) ? fs.readFileSync(logFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

    await section('P1', async () => {
      const e1 = await expectReject(() => inReq('PUT', '/x', () => wB('t', false, async () => { await pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p1')"); })));
      const e2 = await expectReject(() => inReq('PUT', '/x', () => wB('t', true, async () => { await pRun(dbB, "UPDATE data_models SET table_name = 'p1b' WHERE table_name = 'p1'"); })));
      check('P1 锁内写放行（txn = false 与 txn = true 各一例）：写入生效，无违规，持锁计数增加', !e1 && !e2 && (await count('data_models', "table_name = 'p1b'")) === 1 && probe.stats.violations.length === 0 && probe.stats.locked >= 2, JSON.stringify({ e1: e1 && e1.message, e2: e2 && e2.message, v: probe.stats.violations.length, l: probe.stats.locked }));
    });

    await section('P2', async () => {
      const before = logLines().length;
      const e = await expectReject(() => inReq('PUT', '/x', () => pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p2')")));
      const lines = logLines();
      const last = lines[lines.length - 1];
      check('P2 锁外写（键不在名单）被拒：以 MC_WRITE_LOCK_PROBE 错误回调，语句未执行（表里没有这一行）', !!e && e.code === 'MC_WRITE_LOCK_PROBE' && (await count('data_models', "table_name = 'p2'")) === 0, String(e && e.message));
      check('P2 违规记入日志恰好一行：kind = violation、请求键 PUT /x、表 data_models、动词 INSERT INTO', lines.length === before + 1 && last.kind === 'violation' && last.key === 'PUT /x' && last.table === 'data_models' && last.verb === 'INSERT INTO', JSON.stringify(last));
      check('P2 同一次违规进了内存统计 violations', probe.stats.violations.length === 1 && probe.stats.violations[0].key === 'PUT /x');
    });

    await section('P3', async () => {
      const before = logLines().length;
      const e0 = await expectReject(() => inReq('POST', '/pending-route', () => pRun(dbB, "INSERT INTO model_change_logs (v) VALUES ('p3')")));
      const lines = logLines();
      const last = lines[lines.length - 1];
      check('P3 名单内的请求键放行：写入生效，记一条 kind = pending（带 until）', !e0 && (await count('model_change_logs', "v = 'p3'")) === 1 && lines.length === before + 1 && !!last && last.kind === 'pending' && last.key === 'POST /pending-route' && last.until === 'C1a2', JSON.stringify([e0 && e0.message, last]));
      const e = await expectReject(() => inReq('GET', '/pending-route', () => pRun(dbB, "INSERT INTO model_change_logs (v) VALUES ('p3b')")));
      check('P3 方法不同的同路径（GET /pending-route）不在名单内 ⇒ 被拒（键是方法 + 路径，不是路径）', !!e && e.code === 'MC_WRITE_LOCK_PROBE');
      const e2 = await expectReject(() => inReq('POST', '/p', () => pRun(dbB, "INSERT INTO model_change_logs (v) VALUES ('p3c')"), '/pending-route'));
      check('P3 baseUrl 参与请求键（baseUrl /pending-route + 路径 /p ⇒ POST /pending-route/p）⇒ 被拒', !!e2 && e2.code === 'MC_WRITE_LOCK_PROBE');
    });

    await section('P4', async () => {
      const outside = await inReq('PUT', '/x', () => new Promise((resolve) => {
        const st = dbB.prepare('INSERT INTO model_versions (v) VALUES (?)');
        st.run('p4-out', function (err) { st.finalize(); resolve(err); });
      }));
      check('P4 prepare().run 形态在锁外被拒（错误回调），语句未执行', !!outside && outside.code === 'MC_WRITE_LOCK_PROBE' && (await count('model_versions', "v = 'p4-out'")) === 0, String(outside && outside.message));
      const inside = await inReq('PUT', '/x', () => wB('t', false, () => new Promise((resolve) => {
        const st = dbB.prepare('INSERT INTO model_versions (v) VALUES (?)');
        st.run('p4-in', function (err) { st.finalize(); resolve(err || null); });
      })));
      check('P4 对照：prepare().run 在锁内放行', inside === null && (await count('model_versions', "v = 'p4-in'")) === 1, String(inside && inside.message));
    });

    await section('P5', async () => {
      const outside = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.exec("INSERT INTO other_tbl (x) VALUES (5); INSERT INTO model_test_records (v) VALUES ('p5-out');", (err) => resolve(err)); }));
      check('P5 db.exec 多语句里含目标表写入：整个调用在锁外被拒，一条都没执行（含非目标表那条）', !!outside && outside.code === 'MC_WRITE_LOCK_PROBE' && (await count('model_test_records', "v = 'p5-out'")) === 0 && (await count('other_tbl', 'x = 5')) === 0, String(outside && outside.message));
      const only = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.exec('INSERT INTO other_tbl (x) VALUES (51);', (err) => resolve(err)); }));
      check('P5 对照：db.exec 只含非目标表 ⇒ 锁外也放行', only === null && (await count('other_tbl', 'x = 51')) === 1);
      const inside = await inReq('PUT', '/x', () => wB('t', false, () => new Promise((resolve) => { dbB.exec("INSERT INTO other_tbl (x) VALUES (52); INSERT INTO model_test_records (v) VALUES ('p5-in');", (err) => resolve(err)); })));
      // 拆句按 SQL 词法（修复批 3 · M-1）：注释 / 引号 / 标识符里的分号或撇号不能让真正的写语句从判定里漏掉。种子行 seed 不得被改
      await inReq('PUT', '/x', () => wB('t', false, async () => { await pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('seed')"); }));
      const lexCases = [
        ['块注释里有分号', "/* 说明; */ UPDATE data_models SET table_name = 'blk' WHERE table_name = 'seed';"],
        ['行注释里有分号', "-- a; b\nUPDATE data_models SET table_name = 'ln' WHERE table_name = 'seed';"],
        ['双引号标识符里有撇号', "SELECT 1 AS \"it's\" FROM other_tbl; UPDATE data_models SET table_name = 'dq' WHERE table_name = 'seed';"],
        ['方括号标识符里有撇号', "SELECT 1 AS [it's]; UPDATE data_models SET table_name = 'br' WHERE table_name = 'seed';"],
        ['反引号标识符里有分号与撇号', "SELECT 1 AS `a;it's`; UPDATE data_models SET table_name = 'bq' WHERE table_name = 'seed';"],
      ];
      const lexBad = [];
      for (const [label, sql] of lexCases) {
        const er = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.exec(sql, (err) => resolve(err)); }));
        if (!er || er.code !== 'MC_WRITE_LOCK_PROBE') lexBad.push(label + '：未被拒（' + (er ? er.message : '无错误') + '）');
      }
      const seedStill = await count('data_models', "table_name = 'seed'");
      const changed = await count('data_models', "table_name IN ('blk', 'ln', 'dq', 'br', 'bq')");
      check('P5 db.exec 拆句按 SQL 词法：块注释 / 行注释 / 双引号 / 方括号 / 反引号标识符里的分号或撇号不影响判定，锁外写仍被拒、数据未改', lexBad.length === 0 && seedStill === 1 && changed === 0, JSON.stringify({ lexBad, seedStill, changed }));
      const lexInside = await inReq('PUT', '/x', () => wB('t', false, () => new Promise((resolve) => { dbB.exec("/* 说明; */ UPDATE data_models SET table_name = 'blk-in' WHERE table_name = 'seed';", (err) => resolve(err)); })));
      check('P5 对照：块注释含分号的 exec 在锁内放行并生效', lexInside === null && (await count('data_models', "table_name = 'blk-in'")) === 1, String(lexInside && lexInside.message));
      check('P5 对照：db.exec 多语句在锁内放行', inside === null && (await count('model_test_records', "v = 'p5-in'")) === 1 && (await count('other_tbl', 'x = 52')) === 1, String(inside && inside.message));
    });

    await section('P6', async () => {
      const result = await inReq('PUT', '/x', () => wB('t', false, () => new Promise((resolve) => {
        dbB.run('INSERT INTO other_tbl (x) VALUES (61)', function (e1) {
          if (e1) return resolve(e1);
          dbB.run("INSERT INTO data_models (table_name) VALUES ('p6a')", function (e2) {   // 回调里再发写：sqlite3 原生回调默认丢 ALS 上下文，靠探针的绑定保持
            if (e2) return resolve(e2);
            dbB.run("INSERT INTO data_models (table_name) VALUES ('p6b')", function (e3) { resolve(e3 || null); });
          });
        });
      })));
      check('P6 回调链里嵌套发出的写在锁内放行（回调已绑定调用方的异步上下文）：两条都落库', result === null && (await count('data_models', "table_name IN ('p6a', 'p6b')")) === 2, String(result && result.message));
      // 前提探测（只报告，不判红）：不经探针的裸连接上，回调里读不到 ALS 上下文
      const raw = new sqlite3.Database(':memory:');
      const lost = await new Promise((resolve) => als.run({ marker: 1 }, () => { raw.run('SELECT 1', function () { resolve(als.getStore() === undefined); }); }));
      await new Promise((res) => raw.close(() => res()));
      info(`ALS 前提探测（${process.version}，sqlite3 ${require('sqlite3/package.json').version}）：未经绑定的原生回调里读不到 ALS 上下文 = ${lost}`);
    });

    await section('P7', async () => {
      const before = probe.stats.violations.length;
      const e = await expectReject(() => pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p7')"));
      const last = logLines().pop();
      check('P7 无请求上下文的写（名单里有 no-request:startup 也一样）被拒，请求键恰为 no-request——no-request 不是通配', !!e && e.code === 'MC_WRITE_LOCK_PROBE' && last.key === 'no-request' && probe.stats.violations.length === before + 1 && (await count('data_models', "table_name = 'p7'")) === 0, JSON.stringify(last));
      const spare = new sqlite3.Database(':memory:');
      const bare = (() => { try { PR.installWriteProbe(spare, { als, pending: [{ key: 'no-request', until: 'C1a2', reason: 'x' }], logger }); return null; } catch (err) { return err; } })();
      await new Promise((res) => spare.close(() => res()));
      check('P7 pending 里写裸 no-request ⇒ 安装探针时直接抛错', !!bare && /no-request/.test(bare.message), String(bare && bare.message));
    });

    await section('P8', async () => {
      let later;
      await inReq('PUT', '/x', () => wB('t', false, async () => { later = AsyncResource.bind(() => pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p8')")); }));
      const e = await expectReject(() => later());   // 锁已释放，但这个函数还带着当时的异步上下文（含旧令牌）
      check('P8 持锁令牌在锁释放后失效：延迟到锁之外执行的写即使带着旧上下文也被拒', !!e && e.code === 'MC_WRITE_LOCK_PROBE' && (await count('data_models', "table_name = 'p8'")) === 0, String(e && e.message));
    });

    await section('P9', async () => {
      const C = PR.classifyWriteSql;
      const pos = [
        ["INSERT INTO data_models (a) VALUES (1)", 'INSERT INTO', 'data_models'], ['  update model_versions set a = 1', 'UPDATE', 'model_versions'],
        ['DELETE FROM model_test_records WHERE id = 1', 'DELETE FROM', 'model_test_records'], ['REPLACE INTO model_change_logs (a) VALUES (1)', 'REPLACE INTO', 'model_change_logs'],
        ['INSERT OR REPLACE INTO model_impl_objects (a) VALUES (1)', 'INSERT OR REPLACE INTO', 'model_impl_objects'], ['UPDATE OR IGNORE model_impl_links SET a = 1', 'UPDATE OR IGNORE', 'model_impl_links'],
        ['-- 注释\nUPDATE data_models SET a = 1', 'UPDATE', 'data_models'], ['/* c */ INSERT INTO "main"."data_models" (a) VALUES (1)', 'INSERT INTO', 'data_models'],
        ['DELETE FROM `data_models` WHERE 1', 'DELETE FROM', 'data_models'], ['UPDATE [main].[mc_protected_paths] SET a = 1', 'UPDATE', 'mc_protected_paths'],
        ['INSERT INTO main . mc_migrations (a) VALUES (1)', 'INSERT INTO', 'mc_migrations'],
        ['WITH x AS (SELECT 1) UPDATE data_models SET a = (SELECT * FROM x)', 'UPDATE', 'data_models'], ['WITH x AS (SELECT 1) INSERT INTO model_versions SELECT * FROM x', 'INSERT INTO', 'model_versions'],
        ["INSERT INTO 'data_models' (a) VALUES (1)", 'INSERT INTO', 'data_models'], ["UPDATE 'main'.'model_versions' SET a = 1", 'UPDATE', 'model_versions'],   // 单引号表名（与写点分类守卫的表名匹配同形）
      ];
      const neg = ['SELECT * FROM data_models', 'UPDATE other_tbl SET a = 1', 'INSERT INTO other_tbl SELECT * FROM data_models', 'BEGIN IMMEDIATE', 'COMMIT',
        'CREATE TRIGGER t AFTER UPDATE ON data_models BEGIN UPDATE other_tbl SET a = 1; END', 'PRAGMA table_info(data_models)', "SELECT 'UPDATE data_models SET a = 1'", 'DELETE FROM data_models_archive WHERE 1', '-- UPDATE data_models SET a = 1\nSELECT 1'];
      const posBad = pos.filter(([sql, verb, table]) => { const r = C(sql); return !r || r.verb !== verb || r.table !== table; }).map((x) => x[0]);
      const negBad = neg.filter((sql) => C(sql) !== null);
      check('P9 判定函数：写动词 + 八张目标表（含 main. 前缀、" \' ` [] 引号、注释前缀、INSERT OR x、WITH 前缀）逐条识别', posBad.length === 0, JSON.stringify(posBad));
      check('P9 判定函数：只读 / 非目标表 / 事务语句 / 触发器 DDL / 近似表名 / 注释里的写语句 都不算写', negBad.length === 0, JSON.stringify(negBad));
      const split = PR.splitStatements("INSERT INTO a VALUES ('x;y'); UPDATE data_models SET a = 1;").map((s) => s.trim());
      check("P9 exec 拆句：引号内的分号不切（Q33-A2 起拆句不再解析 CREATE TRIGGER … END 边界；含触发器的 exec 整体判定，见 P18）", JSON.stringify(split) === JSON.stringify(["INSERT INTO a VALUES ('x;y')", 'UPDATE data_models SET a = 1']), JSON.stringify(split));
    });

    await section('P10', async () => {
      const e = await expectReject(() => pRun(dbB, 'INSERT INTO other_tbl (x) VALUES (100)'));
      const rows = await pAll(dbB, 'SELECT COUNT(*) AS c FROM data_models');
      check('P10 对照：非目标表的写、目标表的读在锁外照常执行', e === null && rows[0].c >= 1);
    });

    await section('P11', async () => {
      const v = logLines().find((x) => x.kind === 'violation');
      check('P11 违规日志行含 t / kind / key / table / verb / sql（≤200 字）/ stack（首个非 node_modules 帧，指向调用点）', !!v && ['t', 'kind', 'key', 'table', 'verb', 'sql', 'stack'].every((k) => typeof v[k] === 'string' && v[k].length > 0) && v.sql.length <= 200 && /verify-mc-write-lock/.test(v.stack), JSON.stringify(v));
      const twice = (() => { try { PR.installWriteProbe(dbB, { als, pending: [], logger }); return null; } catch (err) { return err; } })();
      check('P11 同一连接重复安装探针 ⇒ 抛错', !!twice && /已安装/.test(twice.message), String(twice && twice.message));
      const mw = PR.requestContextMiddleware(als);
      let seen = null;
      als.run({ mcWriteLock: { released: false } }, () => mw({ method: 'GET' }, {}, () => { seen = als.getStore(); }));
      check('P11 请求上下文中间件：把 req 放进 ALS，并保留已有存储（不覆盖持锁令牌）', !!seen && seen.req.method === 'GET' && !!seen.mcWriteLock);
    });

    await section('P12', async () => {
      const names = require(path.join(mcDir, 'write-lock-pending.js'));
      const UNTIL = ['C7'];   // C1f1真实pending只允许冻结C7封闭组；分类器C1e2标识仅用于合成自证
      const keys = names.map((e) => e.key);
      check('P12 待入锁名单：已冻结、key 不重复、每条有 until（枚举内）与非空 reason、没有裸 no-request', Object.isFrozen(names) && names.every((e) => Object.isFrozen(e)) && new Set(keys).size === keys.length && names.every((e) => UNTIL.includes(e.until) && typeof e.reason === 'string' && e.reason.trim() !== '' && e.key !== 'no-request'), JSON.stringify(keys));
      check('P12 待入锁名单不含实现对象模块的路由（它们已全部在锁内）', names.every((e) => !/model-impl-objects|impl-links/.test(e.key)), JSON.stringify(keys.filter((k) => /impl/.test(k))));
      check('P12 待入锁名单里每个键都是「方法 + 空格 + 以 / 开头的路径」或 no-request:<说明>', names.every((e) => /^(GET|POST|PUT|DELETE|PATCH) \/\S*$/.test(e.key) || /^no-request:\S+/.test(e.key)), JSON.stringify(keys));
      const pendingWrites = require('./verify-model-write-classification').REGISTRY.filter(e => e.lock === 'pending');
      check('P12 C7 收口：真实待入锁请求和写点均为空', keys.length === 0 && pendingWrites.length === 0, JSON.stringify({ keys, pendingWrites }));
    });

    await section('P13', async () => {
      // 真实 express + multer：无文件的 multipart、upload.none() 等，next() 在 multer 的流式回调里被调用，ALS 上下文默认会丢（预筛实测）。bindMulterForProbe 绑定 next 之后，处理器里读到的是路由键
      const express = require('express');
      const multer = require('multer');
      const http = require('node:http');
      const app = express();
      app.use(PR.requestContextMiddleware(als));
      const upB = PR.bindMulterForProbe(multer({ storage: multer.memoryStorage() }));
      const upU = multer({ storage: multer.memoryStorage() });   // 对照：不包装
      const keyOf = (req, res) => res.json({ key: PR.requestKey(als.getStore()) });
      app.post('/m-array', upB.array('files'), keyOf);
      app.post('/m-none', upB.none(), keyOf);
      app.post('/m-single', upB.single('f'), keyOf);
      app.post('/m-fields', upB.fields([{ name: 'a' }]), keyOf);
      app.post('/m-any', upB.any(), keyOf);
      app.post('/u-none', upU.none(), keyOf);
      const srv = http.createServer(app);
      await require('./lib/listen-safe-port').listenOnSafePort(srv);   // scripts/ 下不用 listen(0)：取安全端口段（verify-no-listen-zero）
      try {
        const base = `http://127.0.0.1:${srv.address().port}`;
        const post = async (p) => { const fd = new FormData(); fd.append('x', '1'); const r = await fetch(base + p, { method: 'POST', body: fd }); return (await r.json()).key; };
        const got = {};
        for (const p of ['/m-array', '/m-none', '/m-single', '/m-fields', '/m-any']) got[p] = await post(p);
        check('P13 multer 解析后请求上下文仍在：array / none / single / fields / any 五种中间件下，处理器读到的请求键都是路由键（不是 no-request）', Object.entries(got).every(([p, k]) => k === 'POST ' + p), JSON.stringify(got));
        info(`multer 前提探测（未包装的 upload.none()）：请求键 = ${await post('/u-none')}（预筛实测为 no-request）`);
        const again = PR.bindMulterForProbe(upB);
        check('P13 重复包装是空操作（同一实例返回自身，不叠加 bind）', again === upB);
      } finally { await new Promise((res) => srv.close(() => res())); }
    });

    await section('P14', async () => {
      const viaMap = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.map("INSERT INTO data_models (table_name) VALUES ('p14-db')", (err) => resolve(err)); }));
      check('P14 db.map 形态在锁外被拒（错误回调），语句未执行', !!viaMap && viaMap.code === 'MC_WRITE_LOCK_PROBE' && (await count('data_models', "table_name = 'p14-db'")) === 0, String(viaMap && viaMap.message));
      const viaStmtMap = await inReq('PUT', '/x', () => new Promise((resolve) => {
        const st = dbB.prepare("INSERT INTO data_models (table_name) VALUES ('p14-st')");
        st.map(function (err) { st.finalize(); resolve(err); });
      }));
      check('P14 prepare().map 形态在锁外被拒，语句未执行', !!viaStmtMap && viaStmtMap.code === 'MC_WRITE_LOCK_PROBE' && (await count('data_models', "table_name = 'p14-st'")) === 0, String(viaStmtMap && viaStmtMap.message));
    });

    await section('P15', async () => {
      // 违规日志写失败不得静默（修复批 3 · M-3）：安装即创建并确认可写；追加失败 → 测试实例进程以专用退出码退出
      const spare = new sqlite3.Database(':memory:');
      const tryInstall = (logFile2) => { try { PR.installWriteProbe(spare, { als, pending: [], logFile: logFile2, logger }); return null; } catch (err) { return err; } };
      const eDir = tryInstall(path.join(work, 'no-such-dir', 'x.jsonl'));
      const asDir = path.join(work, 'log-is-dir'); fs.mkdirSync(asDir);
      const eIsDir = tryInstall(asDir);
      await new Promise((res) => spare.close(() => res()));
      check('P15 安装探针时日志文件不可写（目录不存在 / 路径是目录）⇒ 安装抛错（测试实例启动失败）', !!eDir && !!eIsDir && /不可写/.test(eDir.message) && /不可写/.test(eIsDir.message), JSON.stringify([eDir && eDir.message, eIsDir && eIsDir.message]));
      const okLog = path.join(work, 'created-on-install.jsonl');
      const spare2 = new sqlite3.Database(':memory:');
      PR.installWriteProbe(spare2, { als, pending: [], logFile: okLog, logger });
      await new Promise((res) => spare2.close(() => res()));
      check('P15 安装即创建日志文件（还没有任何写入时文件就已存在，读取端的 ENOENT=无记录因此只会出现在实例没起来时）', fs.existsSync(okLog) && fs.statSync(okLog).size === 0);
      // 追加失败：子进程里装探针，再把日志文件换成同名目录，触发一次写入 → 追加失败 → 进程应以 PROBE_FATAL_EXIT_CODE 退出（不是 0）。对照：不破坏日志文件时子进程自然以 0 退出
      const childFile = path.join(work, 'probe-child.js');
      fs.writeFileSync(childFile, [
        "'use strict';",
        "const { AsyncLocalStorage } = require('node:async_hooks');",
        "const fs = require('node:fs');",
        `const sqlite3 = require(${JSON.stringify(require.resolve('sqlite3'))});`,
        `const PR = require(${JSON.stringify(path.join(mcDir, 'write-lock-probe.js'))});`,
        "const als = new AsyncLocalStorage();",
        "const db = new sqlite3.Database(':memory:');",
        "const logFile = process.argv[2]; const breakIt = process.argv[3] === 'break';",
        "db.run('CREATE TABLE data_models (id INTEGER PRIMARY KEY, table_name TEXT)', () => {",
        "  PR.installWriteProbe(db, { als, pending: [], logFile, logger: { error: (m) => process.stderr.write(m + '\\n') } });",
        "  if (breakIt) { fs.unlinkSync(logFile); fs.mkdirSync(logFile); }",
        "  als.run({ req: { method: 'PUT', baseUrl: '', route: { path: '/x' } } }, () => { db.run(\"INSERT INTO data_models (table_name) VALUES ('v')\", () => {}); fs.writeSync(1, 'AFTER-WRITE\\n'); });",
        "  setTimeout(() => process.exit(0), 2000);",
        "});",
      ].join('\n'));
      const runChild = (name, mode) => spawnSync(process.execPath, [childFile, path.join(work, name), mode], { encoding: 'utf8', timeout: 30000 });
      const rOk = runChild('child-ok.jsonl', 'ok');
      const rBad = runChild('child-bad.jsonl', 'break');
      check('P15 日志追加失败 ⇒ 测试实例进程以退出码 ' + PR.PROBE_FATAL_EXIT_CODE + ' 退出，stderr 记「写日志失败」和丢失的记录（对照：日志正常时子进程自然退出码 0）', rOk.status === 0 && rBad.status === PR.PROBE_FATAL_EXIT_CODE && /写日志失败/.test(rBad.stderr || '') && /MC_WRITE|POST|PUT \/x/.test(rBad.stderr || ''), JSON.stringify({ ok: rOk.status, bad: rBad.status, err: (rBad.stderr || '').slice(0, 300) }));
      // 修复批 4 · M-1：追加失败当场退出，没有延迟窗口——触发写入的那次 db.run 调用之后的代码一行都不能再跑（对照：日志正常时那一行照常输出）
      check('P15 日志追加失败 ⇒ 立即退出（没有延迟窗口）：触发写入的调用之后的同步代码不再执行（对照：日志正常时照常执行）', /AFTER-WRITE/.test(rOk.stdout || '') && !/AFTER-WRITE/.test(rBad.stdout || ''), JSON.stringify({ okOut: rOk.stdout, badOut: rBad.stdout }));
    });

    // ═════════ 二·二、C1f2 修复批 1：锁释放时未完成语句（A1）· 预检阶段写（A5）· 触发器间接写（A6）═════════
    const nextTick = () => new Promise((res) => setImmediate(res));
    const waitUntil = async (pred) => { for (let i = 0; i < 2000; i++) { if (await pred()) return true; await nextTick(); } return false; };   // 以信号（行出现）为准，不 sleep

    await section('P16', async () => {
      await inReq('PUT', '/x', () => wB('seed', false, async () => { await pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p16-seed')"); }));
      const vioCount = () => probe.stats.violations.length;
      const lastVio = () => probe.stats.violations[probe.stats.violations.length - 1];
      // 反例 1：锁回调里 forEach 里不 await 的写（回调风格），锁释放时语句还没返回
      let v0 = vioCount();
      const d1 = deferred();
      await inReq('PUT', '/x', () => wB('a1-foreach', false, async () => { [1].forEach(() => { dbB.run("UPDATE data_models SET table_name = table_name WHERE table_name = 'p16-seed'", () => d1.resolve()); }); }));
      await d1.promise;
      const r1 = lastVio();
      check('P16 锁回调里 forEach 里不 await 的写：锁释放时仍有未完成语句 ⇒ 记一条 violation（verb「锁释放时仍有未完成语句」，带 label、请求键、首个未完成语句头、数量）', vioCount() === v0 + 1 && r1.kind === 'violation' && r1.verb === '锁释放时仍有未完成语句' && r1.label === 'a1-foreach' && r1.key === 'PUT /x' && /UPDATE data_models/.test(r1.sql) && r1.count === 1, JSON.stringify(r1));
      check('P16 该违规同时写进了日志文件（kind = violation，实例停止时的收口点据此判红）', (() => { const l = logLines().filter((x) => x.verb === '锁释放时仍有未完成语句'); return l.length >= 1 && l[l.length - 1].kind === 'violation' && l[l.length - 1].label === 'a1-foreach'; })());
      // 反例 2：prepare 之后的 Statement 执行不 await
      v0 = vioCount();
      const d2 = deferred();
      await inReq('PUT', '/x', () => wB('a1-prepare', false, async () => { const st = dbB.prepare('INSERT INTO model_versions (v) VALUES (?)'); st.run('p16-st', () => { st.finalize(); d2.resolve(); }); }));
      await d2.promise;
      check('P16 prepare().run 不 await（Statement 执行也算未完成语句）⇒ 记 violation', vioCount() === v0 + 1 && lastVio().label === 'a1-prepare' && /INSERT INTO model_versions/.test(lastVio().sql), JSON.stringify(lastVio()));
      // 反例 3：没有回调的 db.run（探针追加完成回调统计，写照常执行）
      v0 = vioCount();
      await inReq('PUT', '/x', () => wB('a1-nocb', false, async () => { dbB.run("INSERT INTO data_models (table_name) VALUES ('p16-nocb')"); }));
      const nocbDone = await waitUntil(async () => (await count('data_models', "table_name = 'p16-nocb'")) === 1);
      check('P16 没有回调的 db.run 不等待 ⇒ 记 violation，语句本身照常执行（追加的完成回调不改写入语义）', vioCount() === v0 + 1 && lastVio().label === 'a1-nocb' && nocbDone, JSON.stringify([lastVio(), nocbDone]));
      // 反例 4：db.exec 不 await
      v0 = vioCount();
      const d4 = deferred();
      await inReq('PUT', '/x', () => wB('a1-exec', false, async () => { dbB.exec("INSERT INTO other_tbl (x) VALUES (160)", () => d4.resolve()); }));
      await d4.promise;
      check('P16 db.exec 不 await ⇒ 记 violation（读写不论，只要是本令牌上下文发出且未返回）', vioCount() === v0 + 1 && lastVio().label === 'a1-exec', JSON.stringify(lastVio()));
      // 正例
      v0 = vioCount();
      await inReq('PUT', '/x', () => wB('a1-ok-await', true, async () => {
        await pRun(dbB, "UPDATE data_models SET table_name = table_name WHERE table_name = 'p16-seed'");
        await new Promise((resolve) => { dbB.run("INSERT INTO other_tbl (x) VALUES (161)", function (e1) { dbB.run("INSERT INTO data_models (table_name) VALUES ('p16-chain')", function () { resolve(); }); }); });   // 回调链里嵌套发出的写，全部返回后才让回调结束
        const st = dbB.prepare('INSERT INTO model_versions (v) VALUES (?)');
        await new Promise((resolve) => st.run('p16-ok-st', () => { st.finalize(); resolve(); }));
      }));
      check('P16 正例：锁内每条语句（await 的 run / 回调链里嵌套的写 / prepare 后 await 的执行）都在释放前返回 ⇒ 没有新增 violation', vioCount() === v0 && (await count('data_models', "table_name = 'p16-chain'")) === 1);
      // C1f2 LOW-1：each 只有行回调（单个函数实参）不计入 inflight、不追加完成回调（保持原错误去向）：行回调里 resolve 之后锁就释放，不应记 violation
      v0 = vioCount();
      let eachInflight = null, eachRows = 0;
      await inReq('PUT', '/x', () => wB('a1-each-single', false, async () => {
        // 完成信号（Q33-A5，codex 87 L-1）：node-sqlite3 的 Database#serialize 文档保证「同一时刻至多一条语句在执行，其余语句排队等前面的执行完」，
        //   所以在 serialize 块里先发被测的单回调 each，再发一条带回调的 get，后者的回调触发 ⇒ 前面的 each 语句已执行完（这是文档保证）；
        //   行回调先于 get 回调送达属实现层时序（行回调走 each 自己的异步通道），不是文档保证，由下面的 eachRows === 1 断言兜住（不成立时判红）。被测对象不变：each 仍只有一个函数实参。
        await new Promise((resolve) => {
          dbB.serialize(() => {
            dbB.each('SELECT 1 AS x', () => { eachRows++; });
            eachInflight = als.getStore().mcWriteLock.inflight;   // each 调用返回的当场读令牌上的 inflight（此时 get 还没发，没有任何别的语句）
            dbB.get('SELECT 1 AS done', () => resolve());   // 完成信号；这条 get 自己被探针计入 inflight，回调在锁释放之前返回，所以不产生 violation
          });
        });
      }));
      check('P16 LOW-1：db.each 只有行回调（单个函数实参）不计入未完成语句 ⇒ 调用当场令牌 inflight 仍为 0，没有新增 violation；完成信号（serialize 内排在它后面的 get 回调）触发时行回调已执行', eachInflight === 0 && eachRows === 1 && vioCount() === v0, JSON.stringify({ eachInflight, eachRows, newViolations: vioCount() - v0 }));
      v0 = vioCount();
      await inReq('PUT', '/x', () => pAll(dbB, 'SELECT COUNT(*) AS c FROM data_models'));
      await inReq('PUT', '/x', () => wB('a1-nowrite', false, async () => 'no-statements'));
      check('P16 正例：锁外的读、锁内一条语句都没发 ⇒ 没有新增 violation（锁外语句不统计，只有令牌上下文里的才统计）', vioCount() === v0);
    });

    await section('P17', async () => {
      const vioCount = () => probe.stats.violations.length;
      const v0 = vioCount();
      const e = await expectReject(() => inReq('PUT', '/x', () => wB('a5-pre-write', true, async () => 'never', async () => { await pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p17-pre')"); })));
      const rec = probe.stats.violations[probe.stats.violations.length - 1];
      check('P17 预检（precheck）阶段写八张表之一 ⇒ 违规：语句未执行（错误回调，表里没有这一行），记 violation（phase = precheck、带锁标签）', !!e && e.code === 'MC_WRITE_LOCK_PROBE' && /预检阶段写入/.test(e.message) && (await count('data_models', "table_name = 'p17-pre'")) === 0 && vioCount() === v0 + 1 && rec.phase === 'precheck' && rec.label === 'a5-pre-write' && rec.verb === 'INSERT INTO', JSON.stringify([e && e.message, rec]));
      const v1 = vioCount();
      let okRes = null;
      const okErr = await expectReject(async () => { okRes = await inReq('PUT', '/x', () => wB('a5-ok', true, async (pre) => { await pRun(dbB, "INSERT INTO data_models (table_name) VALUES ('p17-body')"); return pre; }, async () => (await pAll(dbB, 'SELECT COUNT(*) AS c FROM data_models'))[0].c >= 0 ? 'pre-ok' : 'x')); });
      check('P17 正例：只读预检 + 事务体写 ⇒ 不报（预检结束后令牌阶段恢复为 body，事务体的写放行）', !okErr && okRes === 'pre-ok' && (await count('data_models', "table_name = 'p17-body'")) === 1 && vioCount() === v1, String(okErr && okErr.message));
      const v2 = vioCount();
      const skipRes = await inReq('PUT', '/x', () => wB('a5-skip', true, async () => 'never', async () => skipTxn((await pAll(dbB, 'SELECT 1 AS one'))[0].one)));
      check('P17 正例：只读预检返回 skipTxn ⇒ 不报', skipRes === 1 && vioCount() === v2);
      const v3 = vioCount();
      const nonTbl = await expectReject(() => inReq('PUT', '/x', () => wB('a5-nontbl', true, async () => 'ok', async () => { await pRun(dbB, 'INSERT INTO other_tbl (x) VALUES (170)'); })));
      check('P17 对照：预检里写非八张表不判违规（探针只管八张表；预检只读的完整约束靠静态守卫 PRECHECK_WRITE）', nonTbl === null && vioCount() === v3 && (await count('other_tbl', 'x = 170')) === 1, String(nonTbl && nonTbl.message));
    });

    await section('P18', async () => {
      const vioCount = () => probe.stats.violations.length;
      const trigCount = async (name) => (await pAll(dbB, 'SELECT COUNT(*) AS c FROM sqlite_master WHERE type = ? AND name = ?', ['trigger', name]))[0].c;
      await pRun(dbB, 'CREATE TABLE IF NOT EXISTS other_tbl2 (y INTEGER)');
      // 判定函数
      const T = PR.indirectTriggerWrite;
      const bad = [
        ['普通表上、体里写 data_models', 'CREATE TRIGGER t1 AFTER INSERT ON other_tbl BEGIN UPDATE data_models SET table_name = 1 WHERE id = NEW.x; END', 'UPDATE', 'data_models'],
        ['TEMP + IF NOT EXISTS + schema 前缀 + 引号表名、体里写 model_versions', 'CREATE TEMP TRIGGER IF NOT EXISTS t2 AFTER UPDATE OF x ON "main"."other_tbl" FOR EACH ROW WHEN NEW.x > 0 BEGIN INSERT INTO model_versions (v) VALUES (1); END', 'INSERT INTO', 'model_versions'],
        ['体里第二条语句才写 model_change_logs', 'CREATE TRIGGER t3 BEFORE DELETE ON `other_tbl` BEGIN SELECT 1; DELETE FROM model_change_logs WHERE 1; END', 'DELETE FROM', 'model_change_logs'],
        ['注释前缀 + 方括号表名 + 体里 REPLACE INTO mc_migrations', '/* c */ CREATE TRIGGER t4 AFTER INSERT ON [other_tbl] BEGIN REPLACE INTO mc_migrations (a) VALUES (1); END', 'REPLACE INTO', 'mc_migrations'],
      ];
      const good = [
        ['建在 data_models 上、体里写 data_models（外层写已被判过，不算间接写）', 'CREATE TRIGGER g1 AFTER INSERT ON data_models BEGIN UPDATE data_models SET table_name = table_name WHERE id = NEW.id; END'],
        ['建在 main.model_versions 上、体里写 model_change_logs', 'CREATE TRIGGER g2 AFTER INSERT ON main.model_versions BEGIN INSERT INTO model_change_logs (v) VALUES (1); END'],
        ['建在普通表上、体里写另一张普通表', 'CREATE TRIGGER g3 AFTER INSERT ON other_tbl BEGIN UPDATE other_tbl2 SET y = 1; END'],
        ['建在普通表上、体里只有 RAISE / SELECT', "CREATE TRIGGER g4 BEFORE INSERT ON other_tbl WHEN NEW.x IS NULL BEGIN SELECT RAISE(ABORT, 'x'); END"],
        ['体里只读 data_models', 'CREATE TRIGGER g5 AFTER INSERT ON other_tbl BEGIN SELECT * FROM data_models; END'],
        ['体里只有注释里的写语句', 'CREATE TRIGGER g6 AFTER INSERT ON other_tbl BEGIN -- UPDATE data_models SET a = 1\n SELECT 1; END'],
        ['不是建触发器的语句', 'UPDATE other_tbl SET x = 1'],
      ];
      const badBad = bad.filter(([, sql, verb, table]) => { const r = T(sql); return !r || r.verb !== verb || r.table !== table; }).map((x) => x[0]);
      const goodBad = good.filter(([, sql]) => T(sql) !== null).map((x) => x[0]);
      check('P18 判定函数：触发器所在表不在八张表、体里写八张表之一 ⇒ 违规（含 TEMP / IF NOT EXISTS / schema 与引号表名 / 注释前缀 / 体里后一条语句）', badBad.length === 0, JSON.stringify(badBad));
      check('P18 判定函数：建在八张表上的触发器、只写普通表、只读 / RAISE、注释里的写、非触发器语句 ⇒ 不算间接写', goodBad.length === 0, JSON.stringify(goodBad));
      // 运行时：db.run 形态
      const v0 = vioCount();
      const e1 = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.run('CREATE TRIGGER trg_bad_run AFTER INSERT ON other_tbl BEGIN UPDATE data_models SET table_name = table_name WHERE id = NEW.x; END', (err) => resolve(err)); }));
      const rec = probe.stats.violations[probe.stats.violations.length - 1];
      check('P18 执行 CREATE TRIGGER（普通表上、体里写 data_models）⇒ 违规：语句未执行（触发器没建出来），记 violation（verb 点名间接写、表 data_models）', !!e1 && e1.code === 'MC_WRITE_LOCK_PROBE' && /触发器间接写入/.test(e1.message) && (await trigCount('trg_bad_run')) === 0 && vioCount() === v0 + 1 && /间接写 UPDATE/.test(rec.verb) && rec.table === 'data_models', JSON.stringify([e1 && e1.message, rec]));
      // exec 形态：触发器夹在多语句里，整个调用被拒，其余语句也不执行
      const v1 = vioCount();
      const e2 = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.exec('INSERT INTO other_tbl2 (y) VALUES (181); CREATE TRIGGER trg_bad_exec AFTER INSERT ON other_tbl BEGIN INSERT INTO model_versions (v) VALUES (NEW.x); END; INSERT INTO other_tbl2 (y) VALUES (182);', (err) => resolve(err)); }));
      check('P18 db.exec 多语句里夹着这样的触发器 ⇒ 整个调用被拒，一条都没执行（含前后两条普通表写）', !!e2 && e2.code === 'MC_WRITE_LOCK_PROBE' && (await trigCount('trg_bad_exec')) === 0 && (await count('other_tbl2', 'y IN (181, 182)')) === 0 && vioCount() === v1 + 1, JSON.stringify([e2 && e2.message, vioCount() - v1]));
      // C1f2 Q33-A2（codex 85 H-2）：含 CREATE TRIGGER 的 exec 不拆句、不解析触发器边界，整段对八张表有任何写 ⇒ 整个调用被拒（不看触发器所在表、不看锁状态）；整段没有八张表的写 ⇒ 放行
      const execIn = (sql) => inReq('PUT', '/x', () => wB('q33-exec', false, () => new Promise((resolve) => { dbB.exec(sql, (err) => resolve(err)); })));   // 持锁上下文：拆句找 END 的旧实现会把触发器体里的写当成「锁内普通写」放行
      const v1b = vioCount();
      const e85 = await execIn('INSERT INTO other_tbl2 (y) VALUES (183); CREATE TRIGGER trg_case_exec AFTER INSERT ON other_tbl BEGIN SELECT CASE WHEN 1 THEN 1 ELSE 0 END; UPDATE data_models SET table_name = table_name WHERE id = NEW.x; END;');
      const rec85 = probe.stats.violations[probe.stats.violations.length - 1];
      const made85 = await trigCount('trg_case_exec');
      await pRun(dbB, 'DROP TRIGGER IF EXISTS trg_case_exec');
      check('P18 85 号原形态：持锁上下文里 db.exec 的触发器体含 CASE WHEN … THEN 1 ELSE 0 END、CASE 之后再写 data_models ⇒ 整个调用被拒，一条都没执行（前面的普通表写、触发器都没落库），只记 1 条 violation（verb 点名含触发器的 exec 整体判定）', !!e85 && e85.code === 'MC_WRITE_LOCK_PROBE' && made85 === 0 && (await count('other_tbl2', 'y = 183')) === 0 && vioCount() === v1b + 1 && rec85.kind === 'violation' && rec85.table === 'data_models' && /db\.exec 含 CREATE TRIGGER/.test(rec85.verb), JSON.stringify([e85 && e85.message, made85, vioCount() - v1b, rec85]));
      const v1c = vioCount();
      const e8t = await execIn('CREATE TRIGGER trg_dm_exec AFTER INSERT ON data_models BEGIN UPDATE data_models SET table_name = table_name WHERE id = NEW.id; END;');
      const made8t = await trigCount('trg_dm_exec');
      await pRun(dbB, 'DROP TRIGGER IF EXISTS trg_dm_exec');
      check('P18 含触发器的 exec 建在八张表上、体里写八张表 ⇒ 同样整体被拒（新规则不设所在表豁免，这是有意的保守判定；run 形态的所在表豁免不变）', !!e8t && e8t.code === 'MC_WRITE_LOCK_PROBE' && made8t === 0 && vioCount() === v1c + 1, JSON.stringify([e8t && e8t.message, made8t, vioCount() - v1c]));
      const v1d = vioCount();
      const eOk = await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.exec('INSERT INTO other_tbl2 (y) VALUES (184); CREATE TRIGGER trg_exec_ok AFTER INSERT ON other_tbl BEGIN UPDATE other_tbl2 SET y = y; END;', (err) => resolve(err)); }));
      const madeOk = await trigCount('trg_exec_ok');
      await pRun(dbB, 'DROP TRIGGER IF EXISTS trg_exec_ok');
      check('P18 含触发器的 exec、整段只写普通表 ⇒ 放行并建出（锁外也一样），不记 violation', eOk === null && madeOk === 1 && (await count('other_tbl2', 'y = 184')) === 1 && vioCount() === v1d, JSON.stringify([eOk && eOk.message, madeOk, vioCount() - v1d]));
      {   // 词法：字符串 / 引号标识符 / 注释里的 CREATE TRIGGER 不算；大小写 / TEMP / TEMPORARY / IF NOT EXISTS / 注释夹在中间都算
        const Ct = PR.execContainsTrigger;
        const yes = ['CREATE TRIGGER t AFTER INSERT ON x BEGIN SELECT 1; END', 'create temp trigger t after insert on x begin select 1; end', 'SELECT 1; CREATE TEMPORARY TRIGGER IF NOT EXISTS t AFTER INSERT ON x BEGIN SELECT 1; END;', 'CREATE /* c */ TRIGGER t AFTER INSERT ON x BEGIN SELECT 1; END'];
        const no = ["SELECT 'CREATE TRIGGER t'", 'SELECT 1 AS "CREATE TRIGGER"', '-- CREATE TRIGGER t\nSELECT 1', '/* CREATE TRIGGER t */ SELECT 1', 'SELECT 1 AS `CREATE TRIGGER`', 'SELECT 1 AS [CREATE TRIGGER]', 'CREATE TABLE trigger_log (x INTEGER)', 'DROP TRIGGER t'];
        const yesBad = yes.filter((s) => !Ct(s)), noBad = no.filter((s) => Ct(s));
        check('P18 execContainsTrigger 词法：CREATE [TEMP|TEMPORARY] TRIGGER（大小写 / IF NOT EXISTS / 注释夹在中间）都算；字符串 / 双引号 / 反引号 / 方括号 / 注释里的、CREATE TABLE trigger_log、DROP TRIGGER 都不算', yesBad.length === 0 && noBad.length === 0, JSON.stringify({ yesBad, noBad }));
      }
      // 正例：合法触发器放行并生效，不记 violation
      const v2 = vioCount();
      const okErrs = [];
      for (const [sql, nm] of [
        ['CREATE TRIGGER trg_ok_dm AFTER INSERT ON data_models BEGIN UPDATE data_models SET table_name = table_name WHERE id = NEW.id; END', 'trg_ok_dm'],
        ['CREATE TRIGGER trg_ok_plain AFTER INSERT ON other_tbl BEGIN UPDATE other_tbl2 SET y = y; END', 'trg_ok_plain'],
        ["CREATE TRIGGER trg_ok_raise BEFORE INSERT ON other_tbl WHEN NEW.x = -999 BEGIN SELECT RAISE(ABORT, 'no'); END", 'trg_ok_raise'],
      ]) okErrs.push(await inReq('PUT', '/x', () => new Promise((resolve) => { dbB.run(sql, (err) => resolve(err)); })));
      const okMade = (await trigCount('trg_ok_dm')) + (await trigCount('trg_ok_plain')) + (await trigCount('trg_ok_raise'));
      for (const nm of ['trg_ok_dm', 'trg_ok_plain', 'trg_ok_raise']) await pRun(dbB, `DROP TRIGGER IF EXISTS ${nm}`);
      check('P18 正例：建在八张表上的触发器 / 体里写普通表 / 只有 RAISE ⇒ 放行并建出，不记 violation', okErrs.every((x) => x === null) && okMade === 3 && vioCount() === v2, JSON.stringify([okErrs.map((x) => x && x.message), okMade, vioCount() - v2]));
      // 安装时扫描已有触发器（main 与 temp 各一条违规、一条合法）
      const dbC = await openDb(path.join(work, 'trigger-scan.db'));
      try {
        for (const sql of [
          'CREATE TABLE other_tbl (x INTEGER)', 'CREATE TABLE data_models (id INTEGER PRIMARY KEY, table_name TEXT)', 'CREATE TABLE model_change_logs (v TEXT)',
          'CREATE TRIGGER pre_bad_main AFTER INSERT ON other_tbl BEGIN INSERT INTO model_change_logs (v) VALUES (NEW.x); END',
          'CREATE TEMP TRIGGER pre_bad_temp AFTER DELETE ON other_tbl BEGIN DELETE FROM data_models WHERE id = OLD.x; END',
          'CREATE TRIGGER pre_ok AFTER INSERT ON data_models BEGIN UPDATE data_models SET table_name = table_name WHERE id = NEW.id; END',
        ]) await pRun(dbC, sql);
        const probeC = PR.installWriteProbe(dbC, { als, pending: [], logger });
        await probeC.scanDone;
        const keys = probeC.stats.violations.map((x) => x.key).sort();
        check('P18 安装探针时扫描 main 与 temp 里已有的触发器：违规的两条（main 一条、temp 一条）各记一条 violation，合法的不记', JSON.stringify(keys) === JSON.stringify(['trigger:pre_bad_main', 'trigger:pre_bad_temp']) && probeC.stats.violations.every((x) => x.kind === 'violation' && /已有触发器/.test(x.verb)), JSON.stringify(probeC.stats.violations));
        probeC.uninstall();
      } finally { await pClose(dbC).catch(() => {}); }
      // C1f2 Q33-A3（codex 85 M-2）：安装时的触发器扫描失败 ⇒ 记 violation（key = trigger-scan），不当作「没有危险触发器」。假 db 只有被测的 all（探针只包装存在的方法）
      const scanFake = async (all) => {
        const fake = all === undefined ? {} : { all };
        const lg = { error() {} };
        const pr = PR.installWriteProbe(fake, { als, pending: [], logger: lg });
        await pr.scanDone;
        const vs = pr.stats.violations.slice();
        pr.uninstall();
        return vs;
      };
      const vsErr = await scanFake((sql, cb) => { setImmediate(() => cb(new Error('扫描自测：回调 err'))); });
      check('P18 安装探针时触发器扫描失败（db.all 的回调收到 err）⇒ 记 1 条 violation（kind = violation、key = trigger-scan、verb 点名扫描失败与原因），不当作没有触发器', vsErr.length === 1 && vsErr[0].kind === 'violation' && vsErr[0].key === 'trigger-scan' && /安装探针时扫描已有触发器失败/.test(vsErr[0].verb) && /回调 err/.test(vsErr[0].verb), JSON.stringify(vsErr));
      const vsThrow = await scanFake(() => { throw new Error('扫描自测：同步抛错'); });
      check('P18 安装探针时触发器扫描失败（db.all 同步抛错）⇒ 同样记 1 条 trigger-scan violation', vsThrow.length === 1 && vsThrow[0].kind === 'violation' && vsThrow[0].key === 'trigger-scan' && /同步抛错/.test(vsThrow[0].verb), JSON.stringify(vsThrow));
      const vsNoAll = await scanFake(undefined);
      check('P18 安装探针时触发器扫描失败（db 没有 all 方法）⇒ 同样记 1 条 trigger-scan violation', vsNoAll.length === 1 && vsNoAll[0].kind === 'violation' && vsNoAll[0].key === 'trigger-scan' && /db\.all 不是函数/.test(vsNoAll[0].verb), JSON.stringify(vsNoAll));
      const vsOk = await scanFake((sql, cb) => { setImmediate(() => cb(null, [])); });
      check('P18 对照：触发器扫描成功且没有触发器 ⇒ 不记 violation', vsOk.length === 0, JSON.stringify(vsOk));
    });

    // ═════════ 三、实例停止时读探针日志的收口点（修复批 M1）═════════
    await section('R1', async () => {
      const PL = require(path.join(libDir, 'probe-log.js'));
      check('R1 日志文件名单一来源：probe-log.js 读的文件名就是探针模块导出的 PROBE_LOG_FILE（不另存一份）', typeof PR.PROBE_LOG_FILE === 'string' && PR.PROBE_LOG_FILE.endsWith('.jsonl') && PL.PROBE_LOG_FILE === PR.PROBE_LOG_FILE, JSON.stringify([PR.PROBE_LOG_FILE, PL.PROBE_LOG_FILE]));
      const dir = (name, lines) => { const d = path.join(work, name); fs.mkdirSync(d); if (lines !== null) fs.writeFileSync(path.join(d, PL.PROBE_LOG_FILE), lines.join('\n') + '\n'); return d; };
      const viol = JSON.stringify({ t: 'x', kind: 'violation', key: 'POST /api/zzz', table: 'data_models', verb: 'UPDATE', sql: 'UPDATE data_models SET a = 1', stack: 'at f (x.js:1:1)' });
      const pend = JSON.stringify({ t: 'x', kind: 'pending', key: 'PUT /api/models/:id', table: 'data_models', verb: 'UPDATE', sql: 's', until: 'C1d' });
      const d1 = PL.describeProbeProblems(PL.readProbeViolations(dir('r1a', [pend, viol, pend])));
      check('R1 日志里有一条 violation（夹在 pending 之间）⇒ 判红，说明文字点名请求键 / 动词 / 表', !!d1 && /POST \/api\/zzz/.test(d1) && /UPDATE data_models/.test(d1) && /1 次/.test(d1), String(d1));
      const d2 = PL.describeProbeProblems(PL.readProbeViolations(dir('r1b', [pend, pend])));
      check('R1 只有 pending（名单内放行）⇒ 不判红', d2 === null, String(d2));
      const d3 = PL.describeProbeProblems(PL.readProbeViolations(dir('r1c', null)));
      check('R1 日志文件不存在（探针没记过任何写）⇒ 不判红', d3 === null, String(d3));
      const d4 = PL.describeProbeProblems(PL.readProbeViolations(dir('r1d', [pend, '{not json'])));
      check('R1 日志里有无法解析的行 ⇒ 判红（fail-closed，不当作没有）', !!d4 && /无法解析/.test(d4), String(d4));
      const d5 = PL.describeProbeProblems(PL.readProbeViolations(dir('r1e', [JSON.stringify({ t: 'x' })])));
      check('R1 日志行缺 kind ⇒ 同样按无法解析判红', !!d5 && /无法解析/.test(d5), String(d5));
      const mixed = PL.readProbeViolations(dir('r1f', [pend, JSON.stringify({ kind: 'unexpected' }), viol, JSON.stringify({ kind: '' })]));
      check('R1 未知 kind 各计一条坏记录，pending 放行，violation 单独计数', mixed.bad === 2 && mixed.violations.length === 1 && mixed.violations[0].kind === 'violation', JSON.stringify(mixed));
      const serviceLog = path.join(work, 'r1-service.log');
      const fatal = `[mc-write-probe] 写日志失败（测试实例以退出码 ${PR.PROBE_FATAL_EXIT_CODE} 立即退出）: fixture-only\n`;
      fs.writeFileSync(serviceLog, fatal);
      check('R1 未分派退出事件只采信本次服务末行的致命标记，不回显记录正文', !!PL.describeProbeExit(null, serviceLog, 0) && !PL.describeProbeExit(null, serviceLog, 0).includes('fixture-only') && PL.describeProbeExit(null, serviceLog, Buffer.byteLength(fatal)) === null && PL.describeProbeExit(0, serviceLog, 0) === null);
      fs.appendFileSync(serviceLog, '普通日志 ' + fatal);
      check('R1 较早的致命标记或普通末行中引用该标记不能判红', PL.describeProbeExit(null, serviceLog, 0) === null);
    });

    await section('R2', async () => {
      // 接线的静态核对（读真实文件）：实例的 stop() 在进程退出之后、删数据根之前读日志，有问题就 TI_PROBE_VIOLATION；失败不得靠重试洗掉；test-env 的退出清理同口径。
      //   行为证明在「起真实测试实例」的运行里（修复批报告：verify-h0-metadata-e2e 无违规通过；人为注入一行 violation 时 teardown 拒绝）；这里钉住代码形状，并用内存变异证明这个检查能判红。
      const wiringOk = (instText, envText) => {
        const i0 = instText.indexOf('stop() {');
        const body = i0 < 0 ? '' : instText.slice(i0, i0 + 4200);
        const rd = body.indexOf('describeProbeProblems(readProbeViolations(dataDir))');
        const rm = body.indexOf('removeDataRoot(dataDir)');
        const th = body.indexOf("throw new TestInstanceError('TI_PROBE_VIOLATION'");
        const keep = /e\.code === 'TI_PROBE_VIOLATION'/.test(body);
        const j0 = envText.indexOf('function syncExitCleanup()');
        const eb = j0 < 0 ? '' : envText.slice(j0, j0 + 3200);
        const er = eb.indexOf('describeProbeProblems(');
        const em = eb.indexOf('removeDataRoot(h.dataDir)');
        const ex = /process\.exitCode = 1/.test(eb);
        const alive = eb.indexOf('if (!procLib.isAlive(h.pid)) {');   // LOW-3：读日志在存活判断之前（进程还活着、数据根保留时也读）
        const exCatch = /退出清理异常[\s\S]{0,200}process\.exitCode = 1/.test(eb);   // 清理 / 读取抛错时退出码为 0 也改 1
        const sticky = /let stickyProbe = null;/.test(instText) && /if \(stickyProbe\) throw new TestInstanceError\('TI_PROBE_VIOLATION', stickyProbe/.test(body);   // LOW-2：粘性
        const exitOk = /describeProbeExit\(rec\.exitCode\)/.test(body) && /if \(probeExit && !stickyProbe\) stickyProbe = probeExit;/.test(body);   // M-3：服务进程以探针专用退出码退出 → stop() 同样拒绝
        const syncCode = eb.indexOf('describeProbeExit(h.serviceExitCode, h.logFile, h.serviceLogOffset)');
        return rd >= 0 && rm > rd && th > rm && keep && er >= 0 && syncCode > er && em > syncCode && ex && alive > syncCode && exCatch && sticky && exitOk;
      };
      const instText = fs.readFileSync(path.join(__dirname, 'lib', 'test-instance.js'), 'utf8');
      const envText = fs.readFileSync(path.join(__dirname, 'lib', 'test-env.js'), 'utf8');
      check('R2 接线：stop() 先读探针日志、再删数据根、再抛 TI_PROBE_VIOLATION，且这次拒绝不被重试清掉；test-env 退出清理同样先读后删并把退出码改 1', wiringOk(instText, envText));
      check('R2 自证：stop() 不再读探针日志 ⇒ 接线核对判红', !wiringOk(instText.replace('describeProbeProblems(readProbeViolations(dataDir))', 'null'), envText));
      {   // 顺序：把读日志的那一行搬到 removeDataRoot 之后
        const readLine = 'const probeProblems = describeProbeProblems(readProbeViolations(dataDir));';
        const moved = instText.replace(readLine, 'const probeProblems = null;').replace('const left = removeDataRoot(dataDir);', 'const left = removeDataRoot(dataDir); const probeProblemsLate = describeProbeProblems(readProbeViolations(dataDir));');
        check('R2 自证：stop() 先删数据根、后读日志 ⇒ 接线核对判红', moved !== instText && !wiringOk(moved, envText));
      }
      check('R2 自证：去掉 TI_PROBE_VIOLATION 的抛出 ⇒ 接线核对判红', !wiringOk(instText.replace("throw new TestInstanceError('TI_PROBE_VIOLATION'", "void new TestInstanceError('TI_PROBE_VIOLATION'"), envText));
      check('R2 自证：重试清缓存不再排除 TI_PROBE_VIOLATION ⇒ 接线核对判红', !wiringOk(instText.replace("e.code === 'TI_PROBE_VIOLATION'", "e.code === 'x'"), envText));
      check('R2 自证：test-env 退出清理不改退出码 ⇒ 接线核对判红', !wiringOk(instText, envText.split('process.exitCode = 1').join('void 1')));
      check('R2 自证：stop() 不再识别探针的专用退出码 ⇒ 接线核对判红', !wiringOk(instText.replace('describeProbeExit(rec.exitCode)', 'null'), envText));
      check('R2 自证：同步退出只读探针日志、忽略专用退出码 ⇒ 接线核对判红', !wiringOk(instText, envText.replace('describeProbeExit(h.serviceExitCode, h.logFile, h.serviceLogOffset)', 'null')));
      check('R2 自证：stop() 的探针问题不再粘性（去掉 stickyProbe 的最终抛出）⇒ 接线核对判红', !wiringOk(instText.replace('if (stickyProbe) throw new TestInstanceError', 'if (false) throw new TestInstanceError'), envText));
      {   // LOW-3：test-env 退出清理里把读日志挪到存活判断之后 ⇒ 判红
        const readStmt = 'const probeProblems = testInstance._internals.describeProbeProblems(testInstance._internals.readProbeViolations(h.dataDir)) || describeProbeExit(h.serviceExitCode, h.logFile, h.serviceLogOffset);';
        const late = envText.replace(readStmt, '').replace('if (!procLib.isAlive(h.pid)) {', 'if (!procLib.isAlive(h.pid)) {\n            ' + readStmt);
        check('R2 自证：test-env 退出清理的读日志挪到存活判断之后 ⇒ 接线核对判红', late !== envText && !wiringOk(instText, late));
      }
      check('R2 自证：test-env 退出清理异常分支不改退出码 ⇒ 接线核对判红', !wiringOk(instText, envText.replace(/(退出清理异常[^\n]*\n)\s*if \(!process\.exitCode\) process\.exitCode = 1;/, '$1')));
      // 出口层：服务进程写日志的文件名与停止时读的文件名必须同源。服务入口文件里装探针处的 logFile 恰为 path.join(INSTANCE_CONFIG.dataRoot, <探针模块导出的 PROBE_LOG_FILE>)，
      //   且 mcProbeLib 就是对探针模块的 require；探针模块里该常量只定义一次、probe-log.js 里没有文件名字面量
      const entryText = fs.readFileSync(path.join(__dirname, '..', 'server' + '.js'), 'utf8');
      const probeSrc = fs.readFileSync(path.join(SRC_DIR, 'write-lock-probe.js'), 'utf8');
      const logSrc = fs.readFileSync(path.join(__dirname, 'lib', 'probe-log.js'), 'utf8');
      const logFileOk = (entry, probeText, logText) => /\bconst mcProbeLib = mcAls \? require\('\.\/routes\/model-center\/write-lock-probe'\) : null;/.test(entry)
        && (() => { const i = entry.indexOf('mcProbeLib.installWriteProbe('); const blk = i < 0 ? '' : entry.slice(i, i + 700).split('\n').filter((l) => !/^\s*\/\//.test(l)).join('\n').replace(/\/\/.*$/gm, ''); return /logFile: path\.join\(INSTANCE_CONFIG\.dataRoot, mcProbeLib\.PROBE_LOG_FILE\)/.test(blk) && !/\.jsonl/.test(blk); })()
        && (probeText.match(/^const PROBE_LOG_FILE = '[^']+\.jsonl';/gm) || []).length === 1 && !/\.jsonl/.test(logText.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*(\/\/|\*).*$/gm, ''));
      check('R2 出口层：服务入口文件装探针处的 logFile 恰为 path.join(INSTANCE_CONFIG.dataRoot, mcProbeLib.PROBE_LOG_FILE)（mcProbeLib 即探针模块），探针模块里文件名常量只定义一次，入口文件与 probe-log.js 里没有 .jsonl 字面量', logFileOk(entryText, probeSrc, logSrc));
      check('R2 自证：入口文件的 logFile 改成字面量文件名 ⇒ 判红', !logFileOk(entryText.replace('mcProbeLib.PROBE_LOG_FILE)', "'mc-write-probe.jsonl')"), probeSrc, logSrc));
      check('R2 自证：入口文件的 logFile 改引别的常量 ⇒ 判红', !logFileOk(entryText.replace('mcProbeLib.PROBE_LOG_FILE)', 'OTHER_LOG_FILE)'), probeSrc, logSrc));
      check('R2 自证：probe-log.js 里另写一份 .jsonl 文件名常量 ⇒ 判红', !logFileOk(entryText, probeSrc, logSrc + "\nconst X = 'a.jsonl';\n"));
      check('R2 自证：探针模块里文件名常量定义两次 ⇒ 判红', !logFileOk(entryText, probeSrc + "\nconst PROBE_LOG_FILE = 'b.jsonl';\n", logSrc));
    });
  } finally {
    await pClose(dbA).catch(() => {});
    await pClose(dbB).catch(() => {});
    // 失败时保留临时目录供取证（路径打印出来），成功才清理
    if (fail > 0 && !MUTATION) console.log('  [info] 有断言失败：临时目录保留供取证：' + work);   // 变异子进程本来就要失败，照常清理
    else { try { removeTree(work); } catch (e) { console.log('  [warn] 临时目录未清理干净：' + work + ' ' + e.message); } }
  }

  console.log(`verify-mc-write-lock PASS=${pass} FAIL=${fail}`);
  process.exitCode = fail === 0 ? 0 : 1;
}

if (process.argv.includes('--self-test')) selfTest();
else main().catch((e) => { console.log('FAIL 未捕获异常：' + ((e && e.stack) || e)); process.exitCode = 1; });

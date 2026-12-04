// verify-model-config-rev-http.js — config_rev记账、新模型上线门禁 / CAS、C7旧路径纵深回归。
// （#77 C1c，方案 v0.9 §7.1「性质断言 / 记账点 / 失效与旧路径」）
//
// 运行面（自包含、零本机库、零真实外发）：
//   · 不读不写仓库内的 wbs-server/task_pool.db，也不复制它：库是临时目录里的**空库**，由被测代码自己启动一次建出全部表
//     （等启动日志静默、校验关键表与列到位）→ 停服务 → 写夹具 → 再启动做测试。干净检出（无本机库）同样可跑。
//   · 被测服务 = 把 server.js / utils / routes 复制到临时目录（scripts/_test-it-asset-ledger-server-wrapper.js
//     通用 sqlite 重定向 wrapper 一并复制过去）后自起的独立进程：server.js 里写死的 `__dirname/uploads`、
//     依赖走 NODE_PATH 指向仓库 node_modules（不建 junction）。
//   · [#106 S4b2b] 自隔离套件登记（lib/test-isolation-registry.js 的 SELF_ISOLATED）：守卫对本文件的硬规则——起进程只许 F1 `__filename`（出网拦截探针：`node <本文件> --net-probe`，NODE_OPTIONS 加载副本里的 net-guard）/ F2 副本里的 wrapper /
//     taskkill·powershell；不再出现业务库文件名（「库在检出目录之外的临时根里」改由 tmpBaseOutsideCheckout 判定：临时根与检出目录互不包含——字面路径与 realpath 各判两个方向，且临时根本身或其上级不得有 .git；
//     判定函数的纯函数用例 runTmpBaseCases（--only=tmpbase）；副本里的空占位文件改由 wrapper 在无 .git 的源码副本里自建，并有 wrapper 占位用例 runWrapperPlaceholderCases 守着）；
//     .exec( 调用一律不许（require 了 child_process 的文件里它会被当成 sink），所以正则用 match；写连接上原来没有任何调用点的多语句 exec 已删除。
//   · 端口：先用 scripts/lib/listen-safe-port.js 在 20000–49999 占一个端口再释放给被测服务（绑定失败自动换端口重试）。
//   · 外发：空库里没有钉钉凭证 / 通知开关行，也没有系统迭代 #73 到期扫描的候选行（库是新建的，运行时打印核对）；
//     出网统一拦截：被测服务进程以 `node --require net-guard.js` 启动，非回环地址的 TCP 连接（MSSQL / MySQL / 钉钉…）一律 ECONNREFUSED
//     并留日志，套件开头用同一预加载脚本起探针进程自证（外部地址被拒、回环放行）；
//     拦截范围：TCP connect、UDP send / connect、dns.lookup、以及全部 dns.resolve* / reverse / lookupService（dns.X、dns.promises.X、
//     dns.Resolver.prototype.X、dns.promises.Resolver.prototype.X 四处都封，回环 / localhost 放行）；探针共 11 项（udp / dns.lookup / 外部 tcp / 回环 tcp /
//     dns.resolve4 / dns.promises.resolve4 / new dns.Resolver().resolve4 / new dns.promises.Resolver().resolve4 / dns.resolve6 / dns.reverse / dns.lookupService），要求探针 status 0、无 signal / error / TIMEOUT、11 个结果各出现一次。
//     **不覆盖**：非 node 子进程（NODE_OPTIONS 只对 node 进程生效）——被测服务里会起外部程序的只有 inspection-collector，它仅由 API 触发，本套件不调用；
//     JS 层猴子补丁是「证据」不是网络沙箱（进程 / 系统级隔离不在本套件范围）。
//     清理复查：removeTree / killPid 之后复查目录不存在、pid 不存在，失败输出 [cleanup-check] 诊断并置退出码 1；信号处理防重入。
//     预加载脚本加载时往 stderr 写 `[net-guard] loaded pid=<pid>`，startInstance 在服务起来后断言服务日志里有该行且 pid 与所起进程一致（否则判失败）。不碰 db_connections（该表直写点由 verify-db-connections-writers 统管）。
//   · 「服务运行期间测试进程不写库」（根治 SQLITE_BUSY 让服务整进程退出）：所有夹具在服务启动前一次性写好（每个用例各用独立的
//     模型 / 任务 id，脚本文件也预先放进临时 uploads 目录）；服务运行期间测试进程只持有 OPEN_READONLY 连接做断言；
//     需要「改库再请求」的 reopen 用例走「停服务 → 写库 → 重启」。写连接只能经 openWriter 取得，并挂计数闸：服务运行期间一旦写库就抛错并计数，
//     收尾断言计数 = 0。库切 WAL（写夹具时设置）。结束时按自己起的 pid 精确停止（taskkill /T /F /PID），整目录删除。
//
// 覆盖面（断言期望值全部手写）：
//   §1记账点：save-version保存产出+1；PUT产出异值400、同值忽略，簿记不回写；信息类与上线 / 下线不增版。
//      B 类字段（table_comment / design_notes / domain / tech_owner / biz_owner / category / status / model_type）
//      各一次不变，并覆盖恢复、软删除与伴生表管理。
//      每个用例都预先造「当前版本的 pass 验收记录」，写入后读 GET /api/models/:id/validation-status 的 state：
//      A 类写入之后不再是 pass / warn，B 类写入之后仍是 pass。
//   §2核心门禁无任务：go-online的版本包 / 下限、pass / warn确认 / fail / none / stale / 迁移前记录。
//   N1模型上线：在私有副本首写前注入模型 / 包 / 记录 / 失效 / 子集合变化，须409且零上线状态与历史。
//   C7 已退役旧归档门禁。时区组检查启动诊断及其与验收状态读接口的独立性。
//   §2b validation-status（单个 / 批量）的 state 与 gatePass 值断言：fail / none / partial / companion 四种不通过态，
//      state 恒等于期望值且 gatePass 是布尔 false（期望手写）。
//   A 类写点覆盖（与守卫的契约）：scripts/fixtures/model-gate-contract/a-class-coverage.json 的每一条 entry 都必须被至少一个「通过的」用例覆盖——
//      用例用 covers 声明覆盖哪条（hash），且须：本用例全部断言通过 + config_rev 恰好 +1 + 证据断言成立（那条 SQL 确实执行：写点独有的列被写，
//      如 script_saved_by / script_modified_by / dim_config / is_deleted）；套件结束时逐条断言并打印「entry → 用例名」映射；用例声明了契约里没有的 hash 也判失败。
//   写点级运行时归因（codex 22-R2）：被测服务经 NODE_OPTIONS 另预加载 sql-trace.js，包装 sqlite3 的 run / get / all / each / exec / prepare（及 prepare 出的 Statement），
//      把实际执行的 data_models 写语句（UPDATE / INSERT / REPLACE / DELETE，先剥 SQL 注释再判）连同绑定参数与单调序号写进追踪日志（首行是带 pid 的加载标记，startInstance 断言）。
//      每个 §1 用例记录请求前后的序号窗口：窗口内「config_rev 自增量为 1」的语句必须恰好 1 条（A 类）/ 0 条（B 类）；契约 7 条各有归因判据（ATTRIBUTION，套件结束时打印）：
//      inline 形态须是同一条 UPDATE 写目标独有列并含 config_rev = config_rev + ?（绑定 1），call 形态须是助手单语句 + 窗口内恰好 1 条目标 SQL +
//      按 server.js 实际顺序固定的相对顺序与邻接（二者之间无其他 data_models 写语句；允许的中间语句为空）+ 助手参数与目标 SQL 的模型 id 相同（codex 22-R3：从「同窗存在」收紧到「顺序 + 邻接」）。
//      变异 M-D（递增插值挪进 SQL 注释 + 同请求另发 bumpConfigRev，整请求 +1 仍成立）须被归因断言判红；变异 M-E / M-F / M-G（三个 call 形态写点的助手调用迁位，请求级 +1 仍成立）须被「顺序与邻接」断言判红。
//      call形态归因靠顺序与邻接；旧一次性门禁快照工具已退役，新契约见verify-mc-publish-http。
//      A 类覆盖硬门与分组解耦：默认执行，分组不含 accounting 直接判失败；只有变异自证运行显式豁免。每个覆盖用例的证据回调读取请求前后的整行，断言目标列由旧值变成预期新值，夹具每用例独立。
//   两条验收状态读取都忽略既有失效记录。
//   变异自证（在临时目录的源码副本上改，服务从副本起）：M-A 保存版本增版参数恒为0→ §1 的 A 类记账断言须判红；
//      模型上线六条CAS变异须由指定N1模型上线断言判红；任务时间相关旧变异已退役，未命中与未红均为失败。
//
// 不证明：分支级覆盖由各用例的真实请求决定，未列出的写入路径（如 quick-submit 推进状态）由静态守卫
//   verify-model-write-classification.js 登记为 B 类，不在本套件逐个打请求；MSSQL 验收执行本身不在本套件范围。
//
// 运行：node scripts/verify-model-config-rev-http.js        （--tmp=<目录> 或环境变量 MC_C1C_TMP 可指定临时根目录，默认系统临时目录下的 mc-c1c）
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawn, spawnSync, execFileSync } = require('node:child_process');
const sqlite3 = require('sqlite3');
const jwt = require('jsonwebtoken');
const { listenOnSafePort } = require('./lib/listen-safe-port');

const ROOT = path.resolve(__dirname, '..');
const tmpArg = process.argv.find(x => x.startsWith('--tmp='));
const TMP_BASE = path.resolve(tmpArg ? tmpArg.slice(6) : (process.env.MC_C1C_TMP || path.join(os.tmpdir(), 'mc-c1c')));
// [#106 S4b2] 不再加载真实 .env：被测服务（源码副本 + 空库）用的 JWT 秘钥与 DB 加密键是每次运行随机生成的模块常量（48 位十六进制 ASCII，满足服务端 ≥32 字节的校验）。
//   导出给兄弟隔离脚本使用；空库无既有密文，不使用真实凭证。
const JWT_SECRET_RUN = crypto.randomBytes(24).toString('hex');
const DB_KEY_RUN = crypto.randomBytes(24).toString('hex');

// [#106 S4b2b] 「临时根与检出目录互不包含」判定（取代原来拿库路径跟业务库文件名比对的做法）：检出目录 = 仓库根 path.resolve(ROOT, '..')；两个方向都要判——
//   临时根在检出目录里面（库与副本会落进仓库工作区）、临时根是检出目录的上级（检出目录里的路径也满足各调用点的 startsWith(TMP_BASE + sep)，等于没有隔离）都不通过。
//   顺序（全部判定在建任何目录之前完成，通过才 mkdir）：① 字面路径两个方向 → ② 预判真实路径：从临时根向上找最近的已存在祖先（lstat，ENOENT / ENOTDIR 继续向上，其他错误 fail-closed），对它取 fs.realpathSync.native 再拼回
//   尚不存在的剩余路径段，与检出目录的 realpath 做两向包含判断（外部 junction 指进检出目录、临时根是 junction 下尚不存在的子目录，在这一步就被拦住，mkdir 不会穿过 junction 在检出目录里建东西）→
//   ③ .git 查找（字面路径的祖先链 + 预判真实路径的祖先链，lstat，同样 fail-closed）→ ④ 全部通过才 mkdir 临时根，mkdir 之后保留 realpath 两向复核（防判定与创建之间的变化）。
//   「a 包含 b」= path.relative(a, b) 为空串，或既不是上级（不等于 '..'、不以 '..' + 分隔符开头）也不是绝对路径（跨盘时 relative 返回绝对路径）；名为 `..foo` 的子目录因此判「在里面」。
//   另：临时根本身或其任一上级存在 .git（文件或目录）也不通过——wrapper 看到上层有 .git 就不会在源码副本里建占位库，套件第二次起服务会失败（本机 E:/tmp/.git 就是目录）。
//   realpath / mkdir 失败也算不通过（fail-closed）。判定函数参数化 (tmpBase, checkout)，默认取 TMP_BASE / CHECKOUT_ROOT，只有默认参数的结果缓存一次（整个进程里临时根不变）。
//   库、日志、副本、-journal 全都在 TMP_BASE 之下（各调用点另查 startsWith(TMP_BASE + sep)），所以临时根与检出目录互不包含 ⇒ 它们都不在检出目录里。
const CHECKOUT_ROOT = path.resolve(ROOT, '..');
function pathContains(outer, inner) {
  const rel = path.relative(outer, inner);
  if (rel === '') return true;
  return !(rel === '..' || rel.startsWith('..' + path.sep) || path.isAbsolute(rel));
}
function judgeTmpBaseOutsideCheckout(tmpBase = TMP_BASE, checkout = CHECKOUT_ROOT) {
  const no = (why) => ({ outside: false, why });
  const inside = (t, c, how) => `临时根 ${t} 在检出目录 ${c} 里面或就是检出目录（${how}）：库与副本会落进仓库工作区`;
  const parentOf = (t, c, how) => `临时根 ${t} 是检出目录 ${c} 的上级（${how}）：检出目录里的路径也满足 startsWith(临时根 + 分隔符)，等于没有隔离`;
  try {
    const lt = path.resolve(tmpBase);
    const lc = path.resolve(checkout);
    if (pathContains(lc, lt)) return no(inside(lt, lc, '字面路径'));
    if (pathContains(lt, lc)) return no(parentOf(lt, lc, '字面路径'));
    // ② 建目录之前预判真实路径：最近的已存在祖先取 realpath，再拼回尚不存在的剩余段
    const rc = fs.realpathSync.native(lc);
    const rest = [];
    let anc = lt;
    for (;;) {
      try { fs.lstatSync(anc); break; } catch (e) { if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e; }
      const up = path.dirname(anc);
      if (up === anc) throw new Error(`临时根 ${lt} 一路向上都不存在（连根都没有）`);
      rest.unshift(path.basename(anc));
      anc = up;
    }
    const pt = path.join(fs.realpathSync.native(anc), ...rest);
    if (pathContains(rc, pt)) return no(inside(pt, rc, 'realpath，建目录前'));
    if (pathContains(pt, rc)) return no(parentOf(pt, rc, 'realpath，建目录前'));
    // ③ .git 查找（lstat；ENOENT / ENOTDIR 继续向上，其他错误抛出 → fail-closed）：字面路径的祖先链 + 预判真实路径的祖先链
    const gitAbove = (start) => {
      for (let d = start; ; d = path.dirname(d)) {
        try { fs.lstatSync(path.join(d, '.git')); return path.join(d, '.git'); } catch (e) { if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e; }
        if (path.dirname(d) === d) return null;
      }
    };
    for (const start of new Set([lt, pt])) {
      const g = gitAbove(start);
      if (g !== null) return no(`临时根在某个 git 工作树之下：${g} 存在（临时根 ${start}）：wrapper 不会在源码副本里建占位，套件第二次起服务会失败`);
    }
    // ④ 全部通过才建目录；建完保留 realpath 两向复核与 .git 复核（防判定与创建之间路径被换）
    fs.mkdirSync(lt, { recursive: true });
    const rt = fs.realpathSync.native(lt);
    if (pathContains(rc, rt)) return no(inside(rt, rc, 'realpath'));
    if (pathContains(rt, rc)) return no(parentOf(rt, rc, 'realpath'));
    if (rt !== pt) {
      const g = gitAbove(rt);
      if (g !== null) return no(`临时根在某个 git 工作树之下：${g} 存在（临时根 ${rt}）：wrapper 不会在源码副本里建占位，套件第二次起服务会失败`);
    }
    return { outside: true, why: '' };
  } catch (e) {
    return no(`无法判定临时根与检出目录是否互不包含（fail-closed）：${e && e.message}`);
  }
}
let tmpBaseVerdict = null;
/** TMP_BASE 与检出目录互不包含、且不在 git 工作树之下 → true（缓存一次）。导出给兄弟脚本的前提断言用 */
function tmpBaseOutsideCheckout() {
  if (tmpBaseVerdict === null) tmpBaseVerdict = judgeTmpBaseOutsideCheckout();
  return tmpBaseVerdict.outside;
}
/** 不通过就抛错（带原因）；通过返回 true */
function requireTmpBaseOutsideCheckout() {
  if (!tmpBaseOutsideCheckout()) throw new Error(tmpBaseVerdict.why);
  return true;
}

const SAME_SECOND_TEXT = '验收时间与任务创建时间在同一秒，请重新验收';
const EARLIER_TEXT = '当前版本的验收记录早于任务创建时间，请重新验收';   // 手写期望，不从 acceptance.js 导入（导入就成了测自己）

// ───────────────────────────── 通用：临时目录 / 清理 ─────────────────────────────
const cleanups = [];
function registerCleanup(fn) { cleanups.push(fn); }
// 清理复查失败的诊断（removeTree / killPid / worktree 清理之后复查路径与 pid 是否真的没了）：非空 ⇒ 输出诊断并把退出码置 1，不静默吞掉
const cleanupFailures = [];
function noteCleanupFailure(msg) { cleanupFailures.push(msg); console.error(`[cleanup-check] ${msg}`); process.exitCode = 1; }
function runCleanupsSync() {
  while (cleanups.length) { const fn = cleanups.pop(); try { fn(); } catch (e) { noteCleanupFailure(`清理动作抛错：${e && e.message}`); } }
}
process.on('exit', runCleanupsSync);
let shuttingDown = false;   // 信号处理防重入：第二次信号直接忽略，不在清理途中再进一遍
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { if (shuttingDown) return; shuttingDown = true; runCleanupsSync(); process.exit(130); });

function makeRunDir(tag) {
  requireTmpBaseOutsideCheckout();   // 先判临时根在检出目录之外（判定里会把 TMP_BASE 建出来）
  fs.mkdirSync(TMP_BASE, { recursive: true });
  const dir = path.join(TMP_BASE, `${tag}-${process.pid}-${Date.now()}`);
  fs.mkdirSync(dir, { recursive: true });
  registerCleanup(() => removeTree(dir));
  return dir;
}
// 只删 TMP_BASE 之下的目录（且不是 TMP_BASE 本身）；本目录树内没有符号链接 / junction
function removeTree(dir) {
  requireTmpBaseOutsideCheckout();   // 递归删除之前先确认临时根与检出目录互不包含（只删 TMP_BASE 之下的目录，这一道防的是 TMP_BASE 本身指到检出目录或其上级）
  const target = path.resolve(dir);
  if (!target.startsWith(TMP_BASE + path.sep)) throw new Error(`removeTree 拒绝删除临时根之外的路径：${target}`);
  try { fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 150 }); } catch (_) { /* 下面复查 */ }
  if (!fs.existsSync(target)) return;
  try {
    execFileSync('powershell', ['-NoProfile', '-Command', 'Remove-Item -LiteralPath $env:MC_RM_TARGET -Recurse -Force -ErrorAction Stop'],
      { env: { ...process.env, MC_RM_TARGET: target } });
  } catch (_) { /* 下面复查 */ }
  if (fs.existsSync(target)) noteCleanupFailure(`临时目录删除后仍存在：${target}`);
}

// ───────────────────────────── 被测服务：复制源码 / 起停 ─────────────────────────────
// 手写递归复制（fs.cpSync 在本机上会让进程静默退出，exit 127，不用）
function copyTree(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const from = path.join(src, ent.name), to = path.join(dst, ent.name);
    if (ent.isDirectory()) copyTree(from, to);
    else if (ent.isFile()) fs.copyFileSync(from, to);
  }
}

// 被测服务进程的出网拦截（node --require 预加载）：net.Socket.prototype.connect 只放行回环 / IPC，
// 其余（MSSQL / MySQL / 钉钉 / 任何外部主机，tls.connect 与 http(s) 最终也走这里）直接以 ECONNREFUSED 拒绝并写日志。
const NET_GUARD_SRC = [
  "'use strict';",
  // 加载标记：服务日志里出现「本进程 pid」的这一行，才证明被测服务真的加载了 guard（startInstance 与快照工具据此断言）
  "console.error('[net-guard] loaded pid=' + process.pid);",
  "const net = require('net');",
  "const LOOPBACK = new Set(['localhost', '127.0.0.1', '::1', '0.0.0.0', '::']);",
  "const orig = net.Socket.prototype.connect;",
  "net.Socket.prototype.connect = function (...args) {",
  "  let a0 = args[0];",
  "  if (Array.isArray(a0)) a0 = a0[0];",
  "  let host; let ipc = false;",
  "  if (a0 && typeof a0 === 'object') { host = a0.host; ipc = !!a0.path && !a0.port; }",
  "  else if (typeof a0 === 'number' || (typeof a0 === 'string' && /^\\d+$/.test(a0))) host = typeof args[1] === 'string' ? args[1] : undefined;",
  "  else if (typeof a0 === 'string') ipc = true;",
  "  if (!ipc && host !== undefined && host !== null && !LOOPBACK.has(String(host))) {",
  "    const err = new Error('net-guard: blocked outbound connect to ' + host);",
  "    err.code = 'ECONNREFUSED';",
  "    console.error('[net-guard] blocked outbound connect to ' + host + ':' + (a0 && a0.port !== undefined ? a0.port : ''));",
  "    process.nextTick(() => this.destroy(err));",
  "    return this;",
  "  }",
  "  return orig.apply(this, args);",
  "};",
  // UDP 与 DNS 同样只放行回环 / localhost（被测服务的子进程经 NODE_OPTIONS 继承同一份预加载）
  "const dgram = require('dgram');",
  "const dns = require('dns');",
  "const isLo = (h) => h === undefined || h === null || h === '' || LOOPBACK.has(String(h));",
  "function block(what, host) { const e = new Error('net-guard: blocked outbound ' + what + ' to ' + host); e.code = 'ECONNREFUSED'; console.error('[net-guard] blocked outbound ' + what + ' to ' + host); return e; }",
  "const origSend = dgram.Socket.prototype.send;",
  "dgram.Socket.prototype.send = function (...args) {",
  "  const strs = args.slice(1).filter((a) => typeof a === 'string');",
  "  const host = strs.length ? strs[strs.length - 1] : undefined;",
  "  if (!isLo(host)) { const e = block('udp send', host); const cb = args.find((a) => typeof a === 'function'); if (cb) process.nextTick(cb, e); else process.nextTick(() => this.emit('error', e)); return; }",
  "  return origSend.apply(this, args);",
  "};",
  "const origUdpConnect = dgram.Socket.prototype.connect;",
  "dgram.Socket.prototype.connect = function (port, address) {",
  "  if (typeof address === 'string' && !isLo(address)) { const e = block('udp connect', address); process.nextTick(() => this.emit('error', e)); return; }",
  "  return origUdpConnect.apply(this, arguments);",
  "};",
  "const origLookup = dns.lookup;",
  "dns.lookup = function (hostname, ...rest) {",
  "  if (!isLo(hostname)) { const e = block('dns lookup', hostname); const cb = rest.find((a) => typeof a === 'function'); if (cb) { process.nextTick(cb, e); return {}; } throw e; }",
  "  return origLookup.call(this, hostname, ...rest);",
  "};",
  "const origPLookup = dns.promises.lookup;",
  "dns.promises.lookup = async function (hostname, ...rest) { if (!isLo(hostname)) throw block('dns lookup', hostname); return origPLookup.call(dns.promises, hostname, ...rest); };",
  // 其余全部 DNS 入口：resolve* / reverse / lookupService 走原生 c-ares，不经上面的 lookup。
  // 逐个封 dns.X、dns.promises.X、dns.Resolver.prototype.X、dns.promises.Resolver.prototype.X（首参是主机名 / IP，回环放行）
  "const RESOLVE_METHODS = ['resolve', 'resolve4', 'resolve6', 'resolveAny', 'resolveCaa', 'resolveCname', 'resolveMx', 'resolveNaptr', 'resolveNs', 'resolvePtr', 'resolveSoa', 'resolveSrv', 'resolveTxt', 'reverse', 'lookupService'];",
  "function wrapCb(obj, m, isPromises) {",
  "  const orig = obj[m];",
  "  if (typeof orig !== 'function') return;",
  "  obj[m] = isPromises",
  "    ? async function (host, ...rest) { if (!isLo(host)) throw block('dns ' + m, host); return orig.call(this, host, ...rest); }",
  "    : function (host, ...rest) {",
  "        if (!isLo(host)) { const e = block('dns ' + m, host); const cb = rest.find((a) => typeof a === 'function'); if (cb) { process.nextTick(cb, e); return {}; } throw e; }",
  "        return orig.call(this, host, ...rest);",
  "      };",
  "}",
  "for (const m of RESOLVE_METHODS) {",
  "  wrapCb(dns, m, false);",
  "  wrapCb(dns.promises, m, true);",
  "  if (dns.Resolver && dns.Resolver.prototype) wrapCb(dns.Resolver.prototype, m, false);",
  "  if (dns.promises.Resolver && dns.promises.Resolver.prototype) wrapCb(dns.promises.Resolver.prototype, m, true);",
  "}",
  "",
].join('\n');

// 被测服务进程内的 SQL 追踪器（node --require 预加载，与 net-guard 同一注入方式）：包装 sqlite3 的 Database.prototype.run / get / all / each / exec / prepare
// 以及 prepare 出来的 Statement.prototype.run / get / all / each，把「实际发出的、目标表为 data_models 的写语句（UPDATE / INSERT / REPLACE / DELETE）」
// 连同绑定参数与单调序号逐行写入 MC_SQL_TRACE_FILE（每行一条 JSON）；先写一行加载标记 {loaded:true,pid}。
// 判断「是不是写 data_models」前先剥掉块注释与行注释——SQL 里被注释掉的片段不算数（SQLite 同样忽略注释）。
// node-sqlite3 的 Database#run/get/all/each 内部会 new 一个内部 Statement 再调 Statement#run，所以 Statement 方法只记「经 prepare 得到的」
// （带 __mcSql 标记），避免同一条语句记两次。
const SQL_TRACE_SRC = [
  "'use strict';",
  "const fs = require('fs');",
  "const file = process.env.MC_SQL_TRACE_FILE;",
  "if (file) {",
  "  let seq = 0;",
  "  const write = (o) => { try { fs.appendFileSync(file, JSON.stringify(o) + '\\n'); } catch (_) { /* 追踪失败不影响服务 */ } };",
  "  write({ loaded: true, pid: process.pid });",
  "  const sqlite3 = require('sqlite3');",
  "  const strip = (s) => String(s).replace(/\\/\\*[\\s\\S]*?\\*\\//g, ' ').replace(/--[^\\n]*/g, ' ');",
  "  const WRITE_RE = /^\\s*(UPDATE(\\s+OR\\s+\\w+)?|INSERT(\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|DELETE\\s+FROM)\\s+[\"`\\[]?(main\\.)?data_models\\b/i;",
  "  const paramsOf = (rest) => { const r = rest.filter((a) => typeof a !== 'function'); if (r.length === 1 && Array.isArray(r[0])) return r[0]; if (r.length === 1 && r[0] && typeof r[0] === 'object') return Object.values(r[0]); return r; };",
  "  const rec = (kind, sql, rest, multi) => {",
  "    try {",
  "      if (typeof sql !== 'string') return;",
  "      const hit = multi ? sql.split(';').some((part) => WRITE_RE.test(strip(part))) : WRITE_RE.test(strip(sql));",
  "      if (!hit) return;",
  "      write({ seq: ++seq, pid: process.pid, kind, sql, params: paramsOf(rest).map((p) => (typeof p === 'string' && p.length > 2000 ? p.slice(0, 2000) + '…' : p)) });",
  "    } catch (_) { /* ignore */ }",
  "  };",
  "  const D = sqlite3.Database.prototype;",
  "  for (const m of ['run', 'get', 'all', 'each']) { const o = D[m]; D[m] = function (sql, ...rest) { rec(m, sql, rest, false); return o.apply(this, arguments); }; }",
  "  { const o = D.exec; D.exec = function (sql, ...rest) { rec('exec', sql, rest, true); return o.apply(this, arguments); }; }",
  "  { const o = D.prepare; D.prepare = function (sql, ...rest) { const st = o.apply(this, arguments); try { st.__mcSql = sql; } catch (_) { /* ignore */ } return st; }; }",
  "  const S = sqlite3.Statement.prototype;",
  "  for (const m of ['run', 'get', 'all', 'each']) { const o = S[m]; S[m] = function (...a) { if (this && this.__mcSql !== undefined) rec('stmt-' + m, this.__mcSql, a, false); return o.apply(this, arguments); }; }",
  "}",
  "",
].join('\n');
/** 追踪日志：读出全部记录（加载标记单列）；文件不存在返回空 */
function readTrace(tracePath) {
  let text = '';
  try { text = fs.readFileSync(tracePath, 'utf8'); } catch (_) { return { marker: null, records: [] }; }
  let marker = null; const records = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch (_) { continue; }
    if (o.loaded) marker = o; else records.push(o);
  }
  return { marker, records };
}
/** 剥掉 SQL 块注释与行注释并压缩空白（供归因判据用；SQLite 同样忽略注释） */
function stripSql(sql) { return String(sql).replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/--[^\n]*/g, ' ').replace(/\s+/g, ' ').trim(); }

function copyCode(codeRoot, dest, label, opts) {
  fs.mkdirSync(path.join(dest, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(codeRoot, 'server.js'), path.join(dest, 'server.js'));
  fs.copyFileSync(path.join(codeRoot, 'package.json'), path.join(dest, 'package.json'));
  for (const d of ['utils', 'routes']) copyTree(path.join(codeRoot, d), path.join(dest, d));
  // wrapper 一律取当前仓库的（基线工作树里的旧 wrapper 语义相同，取一份免得版本差异）
  fs.copyFileSync(path.join(ROOT, 'scripts', '_test-it-asset-ledger-server-wrapper.js'), path.join(dest, 'scripts', '_test-it-asset-ledger-server-wrapper.js'));
  fs.writeFileSync(path.join(dest, 'net-guard.js'), NET_GUARD_SRC);
  fs.writeFileSync(path.join(dest, 'sql-trace.js'), SQL_TRACE_SRC);
  // [#106 S4b2b] 不再在副本里预放「真实库路径」的空占位文件：wrapper 启动校验要求它存在（realpath / inode 比对），改由 wrapper 自己在「没有任何上层 .git 的源码副本」里建空占位
  //   （检出目录里它什么都不做，后面的三层校验照旧 fail-closed 拒绝）。
  // 浏览器类套件（Playwright）需要静态页面：opts.withPublic 时一并复制 public/（约 5MB）
  if (opts && opts.withPublic) copyTree(path.join(codeRoot, 'public'), path.join(dest, 'public'));
  else {
    // #77 C2b-3：服务端 routes/model-center/model-relations.js 直接 require 前端 UMD 模块（上游与抽屉血缘卡同源），副本里必须带上这一个文件
    const umd = ['public', 'assets', 'js', 'model-detail-normalize.js'];
    if (fs.existsSync(path.join(codeRoot, ...umd))) {
      fs.mkdirSync(path.dirname(path.join(dest, ...umd)), { recursive: true });
      fs.copyFileSync(path.join(codeRoot, ...umd), path.join(dest, ...umd));
    }
  }
  return { label, copyRoot: dest };
}

function replaceExactlyOnce(file, from, to, what) {
  let text = fs.readFileSync(file, 'utf8');
  const eol = text.includes('\r\n') ? '\r\n' : '\n';           // 坑 23：锚点按目标文件行尾规格化
  const f = from.split('\n').join(eol);
  const parts = text.split(f);
  if (parts.length !== 2) throw new Error(`变异锚点命中 ${parts.length - 1} 次（必须恰 1 次）：${what}`);
  text = parts[0] + to.split('\n').join(eol) + parts[1];
  fs.writeFileSync(file, text);
}

// ───────────────────────────── 库连接：写连接（带计数闸）/ 只读连接 ─────────────────────────────
function wrapDb(db, { readonly, gate }) {
  const p = (m, sql, params) => new Promise((resolve, reject) => {
    db[m](sql, params || [], function (err, rows) { if (err) reject(err); else resolve(m === 'run' ? { lastID: this.lastID, changes: this.changes } : rows); });
  });
  const api = {
    get: (s, a) => p('get', s, a), all: (s, a) => p('all', s, a),
    close: () => new Promise(r => db.close(() => r())),
  };
  if (!readonly) {
    // 写连接的 run / get / all 一律过闸：服务运行期间任何使用都计数并拒绝（读也不行——写连接会持有锁 / 触发检查点）
    const guarded = (m, fn) => (s, a) => {
      if (gate && gate.up) { gate.writes++; return Promise.reject(new Error(`测试进程在服务运行期间使用写连接 ${m}（已计数并拒绝）：` + String(s).slice(0, 80))); }
      if (gate && m === 'run') gate.fixtureWrites++;
      return fn(s, a);
    };
    api.run = guarded('run', (s, a) => p('run', s, a));
    api.get = guarded('get', (s, a) => p('get', s, a));
    api.all = guarded('all', (s, a) => p('all', s, a));
    // [#106 S4b2b] 原 api.exec（sqlite 的多语句 exec）整个文件没有任何调用点（已 grep 兄弟脚本 IO / LX / RL / SN / table-comment-migration / impl-verify），且 SELF_ISOLATED 文件里 .exec( 调用一律不许
    //   （require 了 child_process 的文件里它会被当成 sink）：直接删除；万一有遗留调用点会 TypeError，不会悄悄只执行第一条语句。
  }
  return api;
}
/** 写连接：只能在服务停止时用；gate.up 为真时任何 run 都计数并抛错 */
async function openWriter(dbPath, gate) {
  const w = wrapDb(new sqlite3.Database(dbPath), { readonly: false, gate });
  await w.run('PRAGMA busy_timeout = 8000');
  return w;
}
/** 只读连接（OPEN_READONLY）：没有 run 方法，结构上不可能写 */
function openReader(dbPath) {
  return new Promise((resolve, reject) => {
    const raw = new sqlite3.Database(dbPath, sqlite3.OPEN_READONLY, (err) => {
      if (err) return reject(err);
      const r = wrapDb(raw, { readonly: true });
      raw.run('PRAGMA busy_timeout = 8000', () => resolve(r));
    });
  });
}

async function pickPort() {
  const holder = http.createServer();
  const srv = await listenOnSafePort(holder);
  const port = srv.address().port;
  await new Promise(r => srv.close(r));
  return port;
}

function pidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}
/** 强杀进程树并复查 pid 已不存在（最多同步等 3 秒）；仍存在 ⇒ 记清理失败 */
function killPid(pid) {
  try { spawnSync('taskkill', ['/T', '/F', '/PID', String(pid)], { stdio: 'ignore' }); } catch (_) { /* 下面复查 */ }
  for (let i = 0; i < 15 && pidAlive(pid); i++) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200);
  if (pidAlive(pid)) noteCleanupFailure(`taskkill 之后进程 ${pid} 仍存在`);
}

/** NODE_OPTIONS 里加载一个预加载脚本的写法：`--require "<正斜杠路径>"`（被测服务与出网拦截探针共用同一种拼法） */
function nodeRequireOption(file) { return `--require "${file.split(path.sep).join('/')}"`; }

/** 服务日志里是否有 net-guard 的加载标记（pid 必须等于所起进程；pid 后用非数字边界，避免 12 匹配 123） */
function guardMarkerPresent(logText, pid) {
  return new RegExp(`\\[net-guard\\] loaded pid=${pid}(?!\\d)`).test(logText);
}

// 冷启动「建表完成」的明确信号：只读查询这些关键表与列全部存在（不靠日志静默）
const CORE_TABLES = ['data_models', 'model_test_records', 'users', 'system_configs', 'sys_issues', 'model_change_logs', 'model_impl_objects', 'model_impl_links'];
const CORE_COLUMNS = [['data_models', ['config_rev', 'companion_of', 'script_path', 'is_deleted', 'impl_note']], ['model_test_records', ['config_rev', 'invalidated']], ['sys_issues', ['fast_release_auth_at']]];
const RETIRED_TABLES = ['task_pool', 'task_transfers', 'task_operation_logs', 'task_attachments', 'task_tips'];
const RETIRED_TABLE_PLACEHOLDERS = RETIRED_TABLES.map(() => '?').join(', ');

async function snapshotLegacyTaskTables(db) {
  const schema = await db.all(`SELECT type, name, sql FROM sqlite_master WHERE tbl_name IN (${RETIRED_TABLE_PLACEHOLDERS}) ORDER BY type, name`, RETIRED_TABLES);
  const rows = {};
  for (const name of RETIRED_TABLES) rows[name] = await db.all(`SELECT * FROM ${name} ORDER BY id`);
  return { schema, rows };
}

// 只在服务停止期间构造旧库夹具。file_path 特意非空，若启动还在搬旧附件就会产生差异。
async function seedLegacyTaskTables(db) {
  await db.run('CREATE TABLE task_pool (id INTEGER PRIMARY KEY, status TEXT, linked_model_id INTEGER, file_path TEXT)');
  await db.run('CREATE TABLE task_transfers (id INTEGER PRIMARY KEY, task_id INTEGER, status TEXT)');
  await db.run('CREATE TABLE task_operation_logs (id INTEGER PRIMARY KEY, task_id INTEGER, operation_type TEXT)');
  await db.run('CREATE TABLE task_attachments (id INTEGER PRIMARY KEY, task_id INTEGER, file_name TEXT, original_name TEXT)');
  await db.run('CREATE TABLE task_tips (id INTEGER PRIMARY KEY, category TEXT, tips TEXT)');
  await db.run("INSERT INTO task_pool VALUES (92, 'ARCHIVED', 72, 'historical.sql')");
  await db.run("INSERT INTO task_transfers VALUES (1, 92, 'ACCEPTED')");
  await db.run("INSERT INTO task_operation_logs VALUES (1, 92, 'ARCHIVE')");
  await db.run("INSERT INTO task_attachments VALUES (1, 92, 'previous.sql', 'previous.sql')");
  await db.run("INSERT INTO task_tips VALUES (1, 'ODS_SYNC', 'legacy')");
  return await snapshotLegacyTaskTables(db);
}
const COLD_START_MAX_ATTEMPTS = 4;

/** 只读探测库里关键表与列是否都已建好；库不存在 / 被占用 / 读失败一律返回 false（调用方继续轮询） */
async function schemaReady(dbPath) {
  if (!fs.existsSync(dbPath)) return false;
  let rd = null;
  try {
    rd = await openReader(dbPath);
    const tables = (await rd.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map(r => r.name);
    if (CORE_TABLES.some(t => !tables.includes(t))) return false;
    for (const [t, cols] of CORE_COLUMNS) {
      const have = (await rd.all(`PRAGMA table_info(${t})`)).map(c => c.name);
      if (cols.some(c => !have.includes(c))) return false;
    }
    return true;
  } catch (_) { return false; }
  finally { if (rd) { try { await rd.close(); } catch (_) { /* ignore */ } } }
}

/**
 * 冷启动失败后、对同一库重启之前，处理崩溃进程的残留：有 -journal（热日志）/ -wal / -shm 就用读写连接打开一次让 SQLite 自己恢复
 * （回滚热日志 / 回放 WAL；不能直接删 -journal，删了会让半写的页留在主库里）。恢复失败才丢弃整个临时库（调用方随后从空库重来）。
 * 只处理 TMP_BASE 之下的文件。返回一行给日志的说明。
 */
async function recoverDbAfterCrash(dbPath) {
  const base = path.resolve(dbPath);
  requireTmpBaseOutsideCheckout();
  if (!base.startsWith(TMP_BASE + path.sep)) throw new Error(`recoverDbAfterCrash 拒绝处理临时根之外的文件：${base}`);
  const left = ['-journal', '-wal', '-shm'].filter(s => fs.existsSync(base + s));
  if (!fs.existsSync(base)) return '库文件尚未生成，无需恢复';
  if (!left.length) return '无 -journal / -wal / -shm 残留';
  try {
    await new Promise((resolve, reject) => { const d = new sqlite3.Database(base, (e) => { if (e) return reject(e); d.get('SELECT count(*) AS c FROM sqlite_master', (e2) => d.close(() => (e2 ? reject(e2) : resolve()))); }); });
    const still = ['-journal', '-wal', '-shm'].filter(s => fs.existsSync(base + s));
    return `发现残留 ${left.join(',')}，读写连接恢复后仍剩 ${still.join(',') || '（无）'}`;
  } catch (e) {
    const removed = removeDbFiles(base);
    return `发现残留 ${left.join(',')}，恢复失败（${e.code || e.message}），已丢弃 ${removed.join(',')} 从空库重来`;
  }
}

/** 删掉一个临时库及其 -journal / -wal / -shm（只允许删 TMP_BASE 之下的文件；仅作恢复失败时的兜底） */
function removeDbFiles(dbPath) {
  const base = path.resolve(dbPath);
  requireTmpBaseOutsideCheckout();
  if (!base.startsWith(TMP_BASE + path.sep)) throw new Error(`removeDbFiles 拒绝处理临时根之外的文件：${base}`);
  const removed = [];
  for (const suffix of ['', '-journal', '-wal', '-shm']) {
    const f = base + suffix;
    if (fs.existsSync(f)) { try { fs.unlinkSync(f); removed.push(path.basename(f)); } catch (_) { /* 仍被占用：下一轮 existsSync 复查 */ } }
  }
  return removed;
}

// 冷启动「建表启动」的已知 Uncaught 白名单（既有债：空库首次启动时启动扫描 / 巡检在建表前查表，logger 把错误打成 `[Error: SQLITE_ERROR: no such table: main.xxx] {` 一行加 errno / code 两行，
// 且每条同时出现在裸输出与 `[ERROR] <时间戳> ` 前缀两处；服务随后 1 秒内 process.exit(1)）。按错误原文精确匹配；白名单以外的 Uncaught 一律判失败。
// 表名限定 collab_ 前缀（2026-10-01 实测仅 collab_requests / collab_dev_plan_items / collab_operation_logs / collab_attachments 四张，来自数据协作模块启动扫描）。
const BUILD_START_UNCAUGHT_WHITELIST = [/^\[Error: SQLITE_ERROR: no such table: (?:main\.)?collab_[A-Za-z0-9_]*\] \{\s*$/];
/** 把服务日志里每一处 `Uncaught Exception:` 之后的首行原文按白名单分类：{ total, known: Map<原文,次数>, unknown: string[] } */
function classifyUncaught(logText) {
  const known = new Map(); const unknown = []; let total = 0;
  for (const m of String(logText).matchAll(/Uncaught Exception:[ \t]*(.*)/g)) {
    total++;
    const line = m[1].replace(/\r$/, '');
    if (BUILD_START_UNCAUGHT_WHITELIST.some(re => re.test(line))) known.set(line, (known.get(line) || 0) + 1);
    else unknown.push(line);
  }
  return { total, known, unknown };
}
const fmtUncaught = (c) => `已知(no such table) ×${[...c.known.values()].reduce((a, b) => a + b, 0)}（${[...c.known.keys()].map(k => k.replace(/^\[Error: SQLITE_ERROR: /, '').replace(/\] \{\s*$/, '')).join('；') || '无'}）、白名单外 ×${c.unknown.length}${c.unknown.length ? '：' + c.unknown.join(' | ') : ''}`;

/**
 * 起被测服务；copyRoot 已含源码。返回 { baseUrl, port, pid, logPath, stop, guardLoaded, attempts, state }
 * coldStart=true（空库首次启动）：先等「关键表与列全部存在」的只读探测信号，再做静默确认；任一环节进程退出（已知的冷启动竞态：
 *   启动扫描在建表前查表 → 未捕获异常 → 约 1 秒后 process.exit(1)，可能留下热日志 -journal；实测空库首次启动几乎必崩一次，第二次在已建表的库上稳定）
 *   → 记一行日志、用读写连接恢复该进程残留（recoverDbAfterCrash）、对同一库重启，最多 COLD_START_MAX_ATTEMPTS 次，仍失败则带每次诊断抛错。
 * injectCrashOnAttempt1（仅测试用故障注入）：第 1 次冷启动在服务起来后 0.3 秒强杀进程，证明重试路径能恢复。
 */
async function startInstance({ copyRoot, dbPath, tag, coldStart, injectCrashOnAttempt1, extraEnv }) {
  const logPath = path.join(copyRoot, `${tag}.server.log`);
  const tracePath = path.join(copyRoot, `${tag}.sqltrace.jsonl`);
  let lastErr = null;
  const attemptsLog = [];
  const maxAttempts = coldStart ? COLD_START_MAX_ATTEMPTS : 3;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    if (coldStart && attempt > 1) {
      const note = await recoverDbAfterCrash(dbPath);
      console.log(`[cold-start] 第 ${attempt - 1} 次失败（${attemptsLog[attempt - 2]}）；${note}；对同一库第 ${attempt} 次重启`);
    }
    const port = await pickPort();
    if (port === 3000) { attemptsLog.push('端口为 3000，跳过'); continue; }
    fs.writeFileSync(tracePath, '');   // 每次启动一份干净的追踪日志（序号从 1 起，加载标记在首行）
    const fd = fs.openSync(logPath, 'w');
    // 出网拦截经 NODE_OPTIONS=--require 注入：被测服务的子进程（若有）也继承同一份预加载
    const child = spawn(process.execPath, [path.join(copyRoot, 'scripts', '_test-it-asset-ledger-server-wrapper.js')], {
      cwd: copyRoot,
      stdio: ['ignore', fd, fd],
      env: {
        ...process.env,
        NODE_OPTIONS: `${nodeRequireOption(path.join(copyRoot, 'net-guard.js'))} ${nodeRequireOption(path.join(copyRoot, 'sql-trace.js'))}`,
        MC_SQL_TRACE_FILE: tracePath,
        NODE_PATH: path.join(ROOT, 'node_modules'),
        PORT: String(port),
        IA_TEST_DB_PATH: dbPath,
        JWT_SECRET: JWT_SECRET_RUN,
        DB_ENCRYPTION_KEY: DB_KEY_RUN,
        SYS_FASTLANE_ENABLE: '0',
        ...(extraEnv || {}),   // G1：时区实例用 { TZ: 'UTC' }（Windows 上对 Node 与 SQLite localtime 都生效，已探测）
        LOG_LEVEL: 'INFO',
      },
    });
    fs.closeSync(fd);
    let exited = false;
    let exitInfo = null;
    child.on('exit', (code, sig) => { exited = true; exitInfo = `exit code=${code} signal=${sig}`; });
    // 必须确认进程真的退出（事件 + pid 不存在）；超时判失败而不是继续（调用方据此才放开写闸）
    const stop = async () => {
      if (!exited) { killPid(child.pid); for (let i = 0; i < 50 && !exited; i++) await new Promise(r => setTimeout(r, 100)); }
      if (!exited) {
        let alive = true;
        try { process.kill(child.pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
        if (alive) throw new Error(`被测服务进程 ${child.pid} 未能在 5 秒内退出（不放开写闸）`);
      }
    };
    registerCleanup(() => { if (!exited) killPid(child.pid); });
    const deadline = Date.now() + 40000;
    let up = false;
    while (Date.now() < deadline) {
      const log = fs.readFileSync(logPath, 'utf8');
      if (/(?:Smart Data Hub|Task Pool Server) running/.test(log)) { up = true; break; }
      if (exited) break;
      await new Promise(r => setTimeout(r, 200));
    }
    let schemaOk = true;
    if (up && coldStart) {
      // 冷启动：以「关键表与列全部存在」的只读探测为建表完成信号（不靠日志静默）；进程在此之前退出 = 本次失败
      if (injectCrashOnAttempt1 && attempt === 1) { await new Promise(r => setTimeout(r, 300)); killPid(child.pid); }
      schemaOk = false;
      const tr = Date.now();
      while (Date.now() - tr < 30000 && !exited) {
        if (await schemaReady(dbPath)) { schemaOk = true; break; }
        await new Promise(r => setTimeout(r, 250));
      }
    }
    if (up && schemaOk) {
      // 等启动期的 ALTER / initSchema / 3 秒延迟的迁移标记检查全部落定：日志连续 1.5 秒无新增且距启动满 4.5 秒
      // （冷启动竞态导致的退出在这里或上面的建表信号阶段被发现：退出则判本次失败，冷启动路径清理后从空库重来）
      const t0 = Date.now();
      let lastSize = -1, lastChange = Date.now();
      while (Date.now() - t0 < 15000 && !exited) {
        const size = fs.statSync(logPath).size;
        if (size !== lastSize) { lastSize = size; lastChange = Date.now(); }
        if (Date.now() - lastChange >= 1500 && Date.now() - t0 >= 4500) break;
        await new Promise(r => setTimeout(r, 200));
      }
      if (!exited) {
        // 证明「服务加载了 guard」：日志里必须有带本进程 pid 的加载标记；没有即判失败（不重试——guard 没加载意味着出网拦截不成立）
        const guardLoaded = guardMarkerPresent(fs.readFileSync(logPath, 'utf8'), child.pid);
        if (!guardLoaded) {
          const tailLog = fs.readFileSync(logPath, 'utf8').slice(0, 400);
          await stop();
          throw new Error(`被测服务日志里没有 net-guard 加载标记 "[net-guard] loaded pid=${child.pid}"（出网拦截未加载，判失败）。日志开头：${tailLog}`);
        }
        // SQL 追踪器同样要证明加载：追踪日志首行的加载标记存在且 pid 与所起进程一致，否则判失败（不重试）
        const trMark = readTrace(tracePath).marker;
        const traceLoaded = !!(trMark && trMark.pid === child.pid);
        if (!traceLoaded) { await stop(); throw new Error(`被测服务的 SQL 追踪日志里没有加载标记（pid=${child.pid}；marker=${JSON.stringify(trMark)}），写点级归因不成立，判失败`); }
        // 冷启动重试不得掩盖真实的启动期异常：被采用的这一次启动（日志按次 'w' 重开）里 Uncaught Exception 必须为 0（预筛 LOW-3）
        const okCls = classifyUncaught(fs.readFileSync(logPath, 'utf8'));
        if (okCls.total > 0) {
          // 空库第 1 次启动 = 建表启动：Uncaught 全部属于白名单（no such table）⇒ 停掉重启（被采用的那次启动仍须 0）；白名单以外 ⇒ 判失败
          if (coldStart && attempt === 1 && okCls.unknown.length === 0) {
            console.log(`[cold-start] 建表启动（第 1 次，报了就绪但日志里有 Uncaught）分类：${fmtUncaught(okCls)}；停掉并重启`);
            attemptsLog.push(`建表启动：就绪后崩溃前被停；Uncaught ${fmtUncaught(okCls)}`);
            await stop();
            continue;
          }
          await stop(); throw new Error(`被测服务第 ${attempt} 次启动虽已就绪，但日志里有 Uncaught Exception ×${okCls.total}（启动期异常不得被重试掩盖；${fmtUncaught(okCls)}），判失败`);
        }
        return { baseUrl: `http://127.0.0.1:${port}`, port, pid: child.pid, logPath, tracePath, traceLoaded, stop, guardLoaded, attempts: attempt, state: () => (exited ? exitInfo || 'exited' : 'running') };
      }
    }
    const failLog = fs.readFileSync(logPath, 'utf8');
    lastErr = failLog.slice(-600);
    if (coldStart && attempt === 1) {
      // 建表启动（空库第 1 次启动）：打印 Uncaught 分类；出现白名单以外的 Uncaught ⇒ 判失败（不重试掩盖）
      const bc = classifyUncaught(failLog);
      console.log(`[cold-start] 建表启动（第 1 次）Uncaught 分类：${fmtUncaught(bc)}`);
      if (bc.unknown.length > 0) { await stop(); throw new Error(`建表启动出现白名单以外的 Uncaught Exception ×${bc.unknown.length}：${bc.unknown.join(' | ')}`); }
    }
    attemptsLog.push(`${exited ? '进程退出（' + exitInfo + '）' : (up ? (schemaOk ? '静默确认期间未稳定' : '30 秒内建表信号未出现') : '服务未起来')}；日志里 Uncaught Exception ×${(failLog.match(/Uncaught Exception/g) || []).length}`);
    await stop();
  }
  throw new Error(`被测服务启动失败（${coldStart ? '冷启动' : '普通启动'}，共 ${maxAttempts} 次）：\n  ${attemptsLog.map((x, i) => `第 ${i + 1} 次：${x}`).join('\n  ')}\n  最后一次日志尾部：${lastErr}`);
}

/** 服务控制器：start / stop 同步维护写闸（gate.up） */
function makeService({ copyRoot, dbPath, tag, gate, extraEnv }) {
  const svc = { inst: null, gate, copyRoot, dbPath };
  svc.start = async (opts) => { svc.inst = await startInstance({ copyRoot, dbPath, tag, extraEnv, ...(opts || {}) }); gate.up = true; };
  svc.stop = async () => { if (svc.inst) await svc.inst.stop(); gate.up = false; svc.inst = null; };
  Object.defineProperty(svc, 'baseUrl', { get: () => svc.inst.baseUrl });
  Object.defineProperty(svc, 'port', { get: () => svc.inst.port });
  return svc;
}

/**
 * 在临时目录建空库：用被测代码启动一次让它自建全部表 → 停服务 → 只读校验关键表与列 → 写库切 WAL。
 * 返回 { report }。全程不读本机业务库。
 */
async function createFreshDb(svc, opts) {
  const dest = path.resolve(svc.dbPath);
  requireTmpBaseOutsideCheckout();
  if (!dest.startsWith(TMP_BASE + path.sep)) throw new Error(`库必须位于临时根内：${dest}`);
  if (fs.existsSync(dest)) throw new Error(`期望是全新空库，但文件已存在：${dest}`);
  // 冷启动走确定性流程（startInstance coldStart）：建表信号 + 失败清理重来；MC_COLD_INJECT_CRASH=1 或 opts.injectCrash 是仅测试用的故障注入（首次冷启动必退出一次）
  await svc.start({ coldStart: true, injectCrashOnAttempt1: !!(opts && opts.injectCrash) || process.env.MC_COLD_INJECT_CRASH === '1' });
  const coldAttempts = svc.inst.attempts;
  await svc.stop();
  // 被强杀的进程若留下热日志 / WAL，只读连接读库会 SQLITE_READONLY（回滚需要写权限）：先用读写连接打开一次让 SQLite 自己恢复
  const leftovers = ['-journal', '-wal', '-shm'].filter(s => fs.existsSync(dest + s));
  if (leftovers.length) {
    await new Promise((resolve, reject) => { const d = new sqlite3.Database(dest, (e) => { if (e) return reject(e); d.get('SELECT count(*) AS c FROM sqlite_master', (e2) => d.close(() => (e2 ? reject(e2) : resolve()))); }); });
    console.log(`[cold-start] 停服后发现残留 ${leftovers.join(',')}，已用读写连接恢复后再只读校验`);
  }
  const rd = await openReader(dest);
  const report = [];
  try {
    const tables = (await rd.all("SELECT name FROM sqlite_master WHERE type = 'table'")).map(r => r.name);
    const need = CORE_TABLES;
    const missing = need.filter(t => !tables.includes(t));
    if (missing.length) throw new Error(`被测代码自建库后缺表：${missing.join(', ')}（已有表 ${tables.length} 张）`);
    for (const [t, cols] of CORE_COLUMNS) {
      const have = (await rd.all(`PRAGMA table_info(${t})`)).map(c => c.name);
      const miss = cols.filter(c => !have.includes(c));
      if (miss.length) throw new Error(`${t} 缺列：${miss.join(', ')}`);
    }
    const cfg = await rd.get('SELECT COUNT(*) AS c FROM system_configs');
    const cand = await rd.get('SELECT COUNT(*) AS c FROM sys_issues WHERE fast_release_auth_at IS NOT NULL');
    report.push(`空库由被测代码自建：${tables.length} 张表（关键表与 config_rev / invalidated 列已核对）；冷启动第 ${coldAttempts} 次成功（建表信号=只读探测关键表与列）；不读本机业务库`);
    report.push(`system_configs 行数 = ${cfg.c}（无钉钉凭证 / 通知开关）；sys_issues 中 fast_release_auth_at 非空的行 = ${cand.c}（#73 到期扫描候选恒空）`);
    if (cfg.c !== 0 || cand.c !== 0) throw new Error('新建空库里出现了预期外的种子数据（凭证 / 到期扫描候选），不能启动做测试');
  } finally { await rd.close(); }
  return { report };
}

function signToken(user) {
  return jwt.sign({ id: user.id, username: user.username, role: user.role, display_name: user.display_name }, JWT_SECRET_RUN, { expiresIn: '2h' });
}

function makeApi(baseUrlOrGetter) {
  return async function api(method, urlPath, { token, body } = {}) {
    const baseUrl = typeof baseUrlOrGetter === 'function' ? baseUrlOrGetter() : baseUrlOrGetter;
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    let res;
    try { res = await fetch(baseUrl + urlPath, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined }); }
    catch (e) { throw new Error(`${method} ${urlPath}: ${e.message}${e.cause ? ' cause=' + (e.cause.code || e.cause.message) : ''}`); }
    const text = await res.text();
    let json = null;
    try { json = JSON.parse(text); } catch (_) { /* 非 JSON */ }
    return { status: res.status, json, text };
  };
}

// ───────────────────────────── 夹具（只在服务停止时，经写连接使用）─────────────────────────────
function makeFixtures(db) {
  let seq = 0;
  const nextName = (tag) => `mc_${tag}_${Date.now().toString(36)}_${++seq}`;
  return {
    nextName,
    async user(username, role) {
      const r = await db.run("INSERT INTO users (username, password, display_name, role, status) VALUES (?, 'not-used-jwt-only', ?, ?, 'active')", [`${username}_${Date.now().toString(36)}`, `${username}${seq++}`, role]);
      const row = await db.get('SELECT id, username, display_name, role FROM users WHERE id = ?', [r.lastID]);
      return { ...row, token: signToken(row) };
    },
    async model(f) {
      const row = {
        layer: 'ODS', domain: 'MCDOM', table_name: nextName('m'), table_comment: 'mc 夹具', tech_owner: 'mc_tech', biz_owner: 'mc_biz',
        update_cycle: 'di', status: 'DEVELOPING', source_table: 'src_a', source_system: 'SYS_A', model_type: 'TABLE', created_by_id: 1,
        category: 'general', dim_config: null, config_mode: 'standard', design_notes: null, companion_of: null, is_deleted: 0, ...f,
      };
      if (row.dim_config && typeof row.dim_config !== 'string') row.dim_config = JSON.stringify(row.dim_config);
      const cols = Object.keys(row);
      const r = await db.run(`INSERT INTO data_models (${cols.join(',')}) VALUES (${cols.map(() => '?').join(',')})`, cols.map(c => row[c]));
      return r.lastID;
    },
    /** 验收记录：phase=null 表示 ODS 无 phase；config_rev 缺省取模型当前版本 */
    async record(modelId, { phase = null, result = 'pass', time = '2026-01-01 00:00:00', rev, invalidated = 0 } = {}) {
      const m = await db.get('SELECT table_name, config_rev FROM data_models WHERE id = ?', [modelId]);
      const detail = phase ? JSON.stringify({ phase }) : JSON.stringify({ summary: {} });
      const r = await db.run(
        `INSERT INTO model_test_records (model_id, table_name, test_time, test_user, overall_result, total_rows, detail_json, invalidated, config_rev)
         VALUES (?, ?, ?, 'mc_tester', ?, 10, ?, ?, ?)`,
        [modelId, m.table_name, time, result, detail, invalidated, rev === undefined ? m.config_rev : rev]);
      return r.lastID;
    },
  };
}

/** P1：等被测实例日志出现时区一致性自检的结论行（通过 / [TZ-MISMATCH] 告警 / 重试耗尽失败）；超时抛错并带日志尾部 */
async function waitTzConclusion(inst, what) {
  const re = /时区一致性自检通过|\[TZ-MISMATCH\]|时区一致性自检失败/;
  const ok = await waitFor(() => re.test(fs.readFileSync(inst.logPath, 'utf8')), 15000, 50);
  if (!ok) throw new Error(`时区自检结论行 15s 内未出现（${what}）：${fs.readFileSync(inst.logPath, 'utf8').slice(-600)}`);
}

async function waitFor(fn, timeoutMs = 4000, intervalMs = 60) {
  const end = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) return v;
    await new Promise(r => setTimeout(r, intervalMs));
  }
}
const settle = (ms = 500) => new Promise(r => setTimeout(r, ms));

// ───────────────────────────── 测试主体 ─────────────────────────────
// [#106 S4b2b] 出网拦截探针：原来是一段 `node --require net-guard.js -e <源码串>` 的内联脚本；改成本文件自己的一个函数——被测进程用 `node <本文件> --net-probe` 起，
//   NODE_OPTIONS 加载副本里的 net-guard（与起被测服务同一种拼法 nodeRequireOption）。逻辑逐行等价：11 项探针、完成计数 = 11 时打印 out.join('|') 并 exit(0)，8 秒超时打印 '|TIMEOUT' 并 exit(2)。
function runNetProbe() {
  const net = require('net');
  const out = []; let n = 0;
  function step() { if (++n === 11) { console.log(out.join('|')); process.exit(0); } }
  const dgram = require('dgram'); const dns = require('dns');
  const u = dgram.createSocket('udp4');
  u.send(Buffer.from('x'), 9, '192.0.2.1', (e) => { out.push('udp:' + (e ? e.message : 'SENT')); u.close(); step(); });
  dns.lookup('mc-blocked.example', (e) => { out.push('dns:' + (e ? e.message : 'RESOLVED')); step(); });
  // DNS 其余入口：dns.resolve4 / dns.promises.resolve4 / new dns.Resolver().resolve4（探针共 11 项，完成计数 = 11）
  dns.resolve4('mc-blocked.example', (e) => { out.push('r4:' + (e ? e.message : 'RESOLVED')); step(); });
  dns.promises.resolve4('mc-blocked.example').then(() => { out.push('pr4:RESOLVED'); step(); }, (e) => { out.push('pr4:' + e.message); step(); });
  new dns.Resolver().resolve4('mc-blocked.example', (e) => { out.push('rs4:' + (e ? e.message : 'RESOLVED')); step(); });
  new dns.promises.Resolver().resolve4('mc-blocked.example').then(() => { out.push('prs4:RESOLVED'); step(); }, (e) => { out.push('prs4:' + e.message); step(); });
  dns.resolve6('mc-blocked.example', (e) => { out.push('r6:' + (e ? e.message : 'RESOLVED')); step(); });
  dns.reverse('192.0.2.1', (e) => { out.push('rev:' + (e ? e.message : 'RESOLVED')); step(); });
  dns.lookupService('192.0.2.1', 80, (e) => { out.push('ls:' + (e ? e.message : 'RESOLVED')); step(); });
  const a = net.connect({ host: '192.0.2.1', port: 1433 });
  a.on('error', (e) => { out.push('ext:' + e.message); step(); });
  a.on('connect', () => { out.push('ext:CONNECTED'); a.destroy(); step(); });
  const b = net.connect({ host: '127.0.0.1', port: Number(process.env.PROBE_PORT) });
  b.on('connect', () => { out.push('lo:CONNECTED'); b.destroy(); step(); });
  b.on('error', (e) => { out.push('lo:' + e.message); step(); });
  setTimeout(() => { console.log(out.join('|') + '|TIMEOUT'); process.exit(2); }, 8000);
}
// 入口最前面识别 --net-probe：本进程只做探针，不进主流程（文件底部的 main 入口也据此跳过）
const NET_PROBE_MODE = require.main === module && process.argv.includes('--net-probe');
if (NET_PROBE_MODE) runNetProbe();

// ───────────────────────────── wrapper 占位文件用例（S4b2b）─────────────────────────────
/** 目录树快照：相对路径 → 字节数（文件）/ -1（目录）。只读，用来判「运行前后目录条目差集」 */
function snapshotTree(dir) {
  const out = new Map();
  const walk = (d, rel) => {
    for (const ent of fs.readdirSync(d, { withFileTypes: true })) {
      const r = rel ? `${rel}/${ent.name}` : ent.name;
      if (ent.isDirectory()) { out.set(r, -1); walk(path.join(d, ent.name), r); } else out.set(r, fs.lstatSync(path.join(d, ent.name)).size);
    }
  };
  walk(dir, '');
  return out;
}
/**
 * wrapper 的「源码副本占位」行为（_test-it-asset-ledger-server-wrapper.js）：在 run 目录里建「wrapper + 桩 server 入口」的迷你副本——
 *   (a) 上层放一个 .git 目录（模拟检出目录）：wrapper 不得建任何文件，三层校验照旧 fail-closed 退出 1（IA_TEST_DB_PATH 已存在，realpath 真实库路径抛错 → 拒绝），桩入口没有被执行；
 *   (d) 上层有 .git、真实库与临时库都不存在：wrapper 不建任何文件，临时库不存在使 realpath / inode 两项校验都被跳过，桩入口照常被执行（与改前行为一致；(a) 与 (d) 合起来界定「拒绝」成立的条件 = 临时库已存在）；
 *   (b) 上层没有 .git（源码副本）：wrapper 建出恰好一个 0 字节文件作占位（用运行前后目录树的差集判断，不写业务库文件名），桩入口被执行（退出 0）。
 *   (c) 上层没有 .git 且临时库已存在（服务第二次启动的形态：三层校验要读真实库路径）：占位照建、校验走完、退出 0、桩入口被执行。
 * 起 wrapper 用 F2 写法（脚本参数是 path.join(…, '<wrapper 文件名>')）。
 */
function runWrapperPlaceholderCases() {
  const results = [];
  const rec = (name, ok, detail) => {
    const d = ok ? '' : String(detail === undefined ? '' : detail).slice(0, 600);
    results.push({ name, ok: !!ok, detail: d });
    if (!ok) console.log(`FAIL ${name}\n  ${d}`);
  };
  const STUB_MARK = 'STUB_ENTRY_RAN';
  const build = (tag, withGit) => {
    const base = makeRunDir(`wrapper-ph-${tag}`);
    const app = path.join(base, 'app');
    fs.mkdirSync(path.join(app, 'scripts'), { recursive: true });
    fs.copyFileSync(path.join(ROOT, 'scripts', '_test-it-asset-ledger-server-wrapper.js'), path.join(app, 'scripts', '_test-it-asset-ledger-server-wrapper.js'));
    fs.writeFileSync(path.join(app, 'server.js'), `console.log('${STUB_MARK}');\n`);
    if (withGit) fs.mkdirSync(path.join(base, '.git'));
    const tempDb = path.join(app, 'mini-temp.db');
    return { base, app, tempDb };
  };
  const runWrapper = (m) => spawnSync(process.execPath, [path.join(m.app, 'scripts', '_test-it-asset-ledger-server-wrapper.js')], {
    cwd: m.app, encoding: 'utf8', timeout: 30000,
    env: { ...process.env, IA_TEST_DB_PATH: m.tempDb, NODE_PATH: path.join(ROOT, 'node_modules') },
  });
  // (a) 上层有 .git
  const a = build('a', true);
  fs.writeFileSync(a.tempDb, '');   // 临时库已存在：这样三层校验才会走到「读真实库路径的 realpath」，缺文件时 fail-closed 退出 1
  const aBefore = snapshotTree(a.base);
  const ra = runWrapper(a);
  const aAfter = snapshotTree(a.base);
  const aNew = [...aAfter.keys()].filter(k => !aBefore.has(k));
  rec('wrapper 占位 (a)：上层有 .git → 退出 1（三层校验 fail-closed 拒绝）', ra.status === 1, `status=${ra.status} signal=${ra.signal} stderr=${String(ra.stderr).slice(0, 300)}`);
  rec('wrapper 占位 (a)：上层有 .git → 运行前后目录树没有任何新增条目（不在「检出目录」里建文件）', aNew.length === 0 && aAfter.size === aBefore.size, `新增=${aNew.join(',')}`);
  rec('wrapper 占位 (a)：上层有 .git → 桩入口没有被执行', !String(ra.stdout).includes(STUB_MARK) && !String(ra.stderr).includes(STUB_MARK), `stdout=${String(ra.stdout).slice(0, 200)}`);
  // (b) 上层没有 .git
  const b = build('b', false);
  const bBefore = snapshotTree(b.base);
  const rb = runWrapper(b);
  const bAfter = snapshotTree(b.base);
  const bNew = [...bAfter.keys()].filter(k => !bBefore.has(k));
  rec('wrapper 占位 (b)：上层没有 .git（源码副本）→ 退出 0', rb.status === 0, `status=${rb.status} signal=${rb.signal} stderr=${String(rb.stderr).slice(0, 300)}`);
  rec('wrapper 占位 (b)：运行前后目录条目差集恰为一个 0 字节文件，且在副本根（app/）下', bNew.length === 1 && bAfter.get(bNew[0]) === 0 && /^app\/[^/]+$/.test(bNew[0]), `新增=${JSON.stringify(bNew.map(k => [k, bAfter.get(k)]))}`);
  rec('wrapper 占位 (b)：桩入口被执行（require 到了副本里的入口）', String(rb.stdout).includes(STUB_MARK), `stdout=${String(rb.stdout).slice(0, 200)}`);
  // (c) 上层没有 .git 且临时库已存在（服务第二次启动的真实形态：三层校验要读真实库路径）：占位照建，校验通过，桩入口被执行
  const c = build('c', false);
  fs.writeFileSync(c.tempDb, '');
  const cBefore = snapshotTree(c.base);
  const rc = runWrapper(c);
  const cAfter = snapshotTree(c.base);
  const cNew = [...cAfter.keys()].filter(k => !cBefore.has(k));
  rec('wrapper 占位 (c)：源码副本 + 临时库已存在 → 退出 0（占位使 realpath / inode 校验能走完）且桩入口被执行', rc.status === 0 && String(rc.stdout).includes(STUB_MARK), `status=${rc.status} stdout=${String(rc.stdout).slice(0, 200)} stderr=${String(rc.stderr).slice(0, 300)}`);
  rec('wrapper 占位 (c)：运行前后目录条目差集恰为一个 0 字节文件，且在副本根（app/）下', cNew.length === 1 && cAfter.get(cNew[0]) === 0 && /^app\/[^/]+$/.test(cNew[0]), `新增=${JSON.stringify(cNew.map(k => [k, cAfter.get(k)]))}`);
  // (d) 上层有 .git，真实库路径与临时库都不存在：wrapper 什么都不建；②③ 两项校验都因临时库不存在被跳过，照常 require 入口——与改前行为一致（拒绝只在临时库已存在时才成立，见 (a)）
  const d = build('d', true);
  const dBefore = snapshotTree(d.base);
  const rd = runWrapper(d);
  const dAfter = snapshotTree(d.base);
  const dNew = [...dAfter.keys()].filter(k => !dBefore.has(k));
  rec('wrapper 占位 (d)：上层有 .git、真实库与临时库都不存在 → 退出 0 且桩入口被执行（校验被跳过，与改前行为一致）', rd.status === 0 && String(rd.stdout).includes(STUB_MARK), `status=${rd.status} signal=${rd.signal} stdout=${String(rd.stdout).slice(0, 200)} stderr=${String(rd.stderr).slice(0, 300)}`);
  rec('wrapper 占位 (d)：上层有 .git → 检出侧没有建占位文件（运行前后目录树没有任何新增条目）', dNew.length === 0 && dAfter.size === dBefore.size && !fs.existsSync(d.tempDb), `新增=${dNew.join(',')}`);
  return results;
}

// ───────────────────────────── 临时根判定用例（S4b2b M1）─────────────────────────────
/**
 * judgeTmpBaseOutsideCheckout(tmpBase, checkout) 的纯函数用例：在 run 目录里造「假检出目录」co，逐个方向判。
 *   不通过：里面（含不存在的子目录：字面预判，不得 mkdir）· 相等 · 父级 · 祖父级 · 名为 ..foo 的子目录（判「在里面」）· 经 junction 才暴露的包含（建目录前的 realpath 预判，两个方向；含「外部 junction 指进检出目录、临时根是其下尚不存在的子目录」，检出目录里不得建出任何东西）·
 *     临时根本身 / 上级有 .git（目录与文件两种；临时根尚不存在时一层都不得建出来）· 检出目录不存在（fail-closed）；
 *   通过：兄弟目录 · 名为 ..foo 的兄弟目录 · 名字以检出目录名开头的兄弟（co2）；跨盘只对纯函数 pathContains 断言（不碰另一个盘）。
 */
function runTmpBaseCases() {
  const results = [];
  const rec = (name, ok, detail) => {
    const d = ok ? '' : String(detail === undefined ? '' : detail).slice(0, 600);
    results.push({ name, ok: !!ok, detail: d });
    if (!ok) console.log(`FAIL ${name}\n  ${d}`);
  };
  const J = judgeTmpBaseOutsideCheckout;
  const base = makeRunDir('tmpbase');
  const co = path.join(base, 'co');
  fs.mkdirSync(co);
  const expectNo = (name, tb, ck, re) => { const v = J(tb, ck); rec(name, v.outside === false && re.test(v.why), JSON.stringify(v)); return v; };
  const expectYes = (name, tb, ck) => { const v = J(tb, ck); rec(name, v.outside === true, JSON.stringify(v)); return v; };

  const tbIn = path.join(co, 'tmp');
  expectNo('临时根判定：临时根在检出目录里面 → 不通过（原因写「里面」，且是字面预判拒绝的）', tbIn, co, /里面.*（字面路径）/);
  rec('临时根判定：在里面时字面预判先拒绝，没有 mkdir 出临时根', !fs.existsSync(tbIn), tbIn);
  expectNo('临时根判定：临时根就是检出目录（相等）→ 不通过', co, co, /里面或就是.*（字面路径）/);
  expectNo('临时根判定：临时根是检出目录的父级 → 不通过（原因写「上级」，字面预判）', base, co, /上级（字面路径）/);
  const deep = path.join(base, 'a', 'b', 'deep-co');
  fs.mkdirSync(deep, { recursive: true });
  expectNo('临时根判定：临时根是检出目录的祖父级以上 → 不通过（原因写「上级」，字面预判）', base, deep, /上级（字面路径）/);
  const tbDots = path.join(co, '..foo');
  expectNo('临时根判定：名为 ..foo 的子目录是「在里面」（不能被当成 .. 开头的外部路径）', tbDots, co, /里面.*（字面路径）/);
  rec('临时根判定：..foo 子目录同样是字面预判拒绝，没有 mkdir', !fs.existsSync(tbDots), tbDots);
  expectYes('临时根判定：兄弟目录 → 通过', path.join(base, 'tb-sibling'), co);
  expectYes('临时根判定：名为 ..foo 的兄弟目录 → 通过', path.join(base, '..foo'), co);
  expectYes('临时根判定：名字以检出目录名开头的兄弟（co2 vs co）→ 通过（不是字符串前缀比较）', path.join(base, 'co2'), co);
  expectNo('临时根判定：检出目录不存在（realpath 抛错）→ fail-closed 不通过，不当成「在外面」', path.join(base, 'tb-failclosed'), path.join(base, 'no-such-checkout'), /fail-closed/);
  rec('临时根判定：默认参数的判定与缓存结果一致（当前运行的临时根与检出目录互不包含）', J().outside === true && tmpBaseOutsideCheckout() === true, JSON.stringify(J()));

  // realpath 才暴露的包含：junction（不依赖管理员权限）。两个 junction 在函数结尾先拆掉，再让 run 目录的清理去删普通目录
  const links = [];
  const mkJunction = (target, link) => { fs.symlinkSync(target, link, 'junction'); links.push({ target, link }); };
  try {
    const realCo = path.join(base, 'real-co');
    fs.mkdirSync(realCo);
    const coLink = path.join(base, 'colnk');
    mkJunction(realCo, coLink);
    expectNo('临时根判定：检出目录经 junction 指到真实目录，临时根在真实目录里面（尚不存在）→ 建目录前的 realpath 预判「里面」不通过', path.join(realCo, 'tmp'), coLink, /里面.*（realpath，建目录前）/);
    rec('临时根判定：上一条被拒绝时没有建出临时根', !fs.existsSync(path.join(realCo, 'tmp')), path.join(realCo, 'tmp'));
    // 19b-M1：外部 junction 指向检出目录，临时根是 junction 下尚不存在的子目录——字面路径看起来在检出目录之外，mkdir 会穿过 junction 在检出目录里建目录；必须在建目录之前拒绝，检出目录里不得出现新目录
    const jIn = path.join(base, 'jl-into-co');
    mkJunction(co, jIn);
    const coBefore = fs.readdirSync(co).sort().join('|');
    expectNo('临时根判定：外部 junction 指向检出目录，临时根是 junction 下尚不存在的子目录 → 建目录前预判「里面」不通过', path.join(jIn, 'newsub', 'deeper'), co, /里面.*（realpath，建目录前）/);
    rec('临时根判定：上一条被拒绝时检出目录里没有建出任何新条目（mkdir 没有穿过 junction）', fs.readdirSync(co).sort().join('|') === coBefore && !fs.existsSync(path.join(co, 'newsub')), `前=${coBefore} 后=${fs.readdirSync(co).sort().join('|')}`);
    const deepRoot = path.join(base, 'deep-root');
    const deepCo = path.join(deepRoot, 'co3');
    fs.mkdirSync(deepCo, { recursive: true });
    const tbLink = path.join(base, 'tblnk');
    mkJunction(deepRoot, tbLink);
    expectNo('临时根判定：临时根经 junction 指到检出目录的上级 → 建目录前的 realpath 预判「上级」不通过', tbLink, deepCo, /上级（realpath，建目录前）/);
    // .git 只出现在 realpath 之后的祖先链上（字面路径的祖先链上没有）：junction 指向 git 工作树的**子目录**（.git 在上一层），临时根是其下尚不存在的子目录——
    //   lstat 穿过 junction 只能看到 sub 这一层，看不到上一层的 .git；只查字面链的实现（变异 H5c）判通过
    const gw = path.join(base, 'gw');
    fs.mkdirSync(path.join(gw, '.git'), { recursive: true });
    fs.mkdirSync(path.join(gw, 'sub'));
    const gwLink = path.join(base, 'jl-into-gw');
    mkJunction(path.join(gw, 'sub'), gwLink);
    expectNo('临时根判定：.git 只在 realpath 之后的祖先链上（junction 指向 git 工作树的子目录，临时根是其下尚不存在的子目录）→ 不通过', path.join(gwLink, 'tb-new'), co, /git 工作树/);
    rec('临时根判定：上一条被拒绝时没有穿过 junction 建出临时根', !fs.existsSync(path.join(gw, 'sub', 'tb-new')), path.join(gw, 'sub', 'tb-new'));
    // .git 只出现在字面路径的祖先链上（realpath 之后没有）：字面路径在 git 工作树 G 里，经 G/j junction 跳到树外——只查 realpath 链的实现（变异 H5d）判通过
    const gB = path.join(base, 'gB');
    fs.mkdirSync(path.join(gB, '.git'), { recursive: true });
    const outB = path.join(base, 'outB');
    fs.mkdirSync(outB);
    const gbLink = path.join(gB, 'j');
    mkJunction(outB, gbLink);
    expectNo('临时根判定：.git 只在字面路径的祖先链上（字面路径在 git 工作树里、经 junction 跳到树外）→ 不通过', path.join(gbLink, 'tb'), co, /git 工作树/);
    rec('临时根判定：上一条被拒绝时没有穿过 junction 建出临时根', !fs.existsSync(path.join(outB, 'tb')), path.join(outB, 'tb'));
  } catch (e) {
    rec('临时根判定：junction 用例造链接失败（本机不允许建 junction 时需要显式处理，不能静默跳过）', false, e && e.message);
  } finally {
    for (const { target, link } of links) {
      try { fs.rmdirSync(link); } catch (e) { noteCleanupFailure(`junction 拆除失败：${link}：${e && e.message}`); }
      if (fs.existsSync(link) || !fs.existsSync(target)) noteCleanupFailure(`junction 拆除后状态不对（链接仍在或目标丢失）：${link} -> ${target}`);
    }
  }

  // 临时根本身或上级有 .git
  const gr = path.join(base, 'gr');
  fs.mkdirSync(path.join(gr, '.git'), { recursive: true });
  expectNo('临时根判定：临时根的上级有 .git 目录 → 不通过（原因写「git 工作树」）', path.join(gr, 'tb'), co, /git 工作树/);
  rec('临时根判定：上一条被拒绝时没有建出临时根（.git 查找在建目录之前完成）', !fs.existsSync(path.join(gr, 'tb')), path.join(gr, 'tb'));
  expectNo('临时根判定：临时根在 git 工作树下且尚不存在（多层）→ 不通过，且一层都没建出来', path.join(gr, 'not-yet', 'deeper', 'tb'), co, /git 工作树/);
  rec('临时根判定：上一条被拒绝时没有建出 not-yet 目录', !fs.existsSync(path.join(gr, 'not-yet')), path.join(gr, 'not-yet'));
  const gr2 = path.join(base, 'gr2');
  fs.mkdirSync(gr2);
  fs.writeFileSync(path.join(gr2, '.git'), 'gitdir: elsewhere\n');
  expectNo('临时根判定：临时根的上级有 .git 文件（worktree 形态）→ 不通过', path.join(gr2, 'x', 'tb'), co, /git 工作树/);
  const gr3 = path.join(base, 'gr3');
  fs.mkdirSync(path.join(gr3, '.git'), { recursive: true });
  expectNo('临时根判定：临时根本身含 .git → 不通过', gr3, co, /git 工作树/);
  expectYes('临时根判定：对照——同样的兄弟目录结构，上层没有 .git → 通过', path.join(base, 'no-git-parent', 'tb'), co);

  // 跨盘
  if (process.platform === 'win32') {
    // 纯函数断言（19b N3）：只对 pathContains 用另一个盘符的虚构路径做断言，不再对另一个盘的真实目录调用判定函数（判定函数会 mkdir / 读真实目录）
    const mine = path.parse(path.resolve(base)).root.slice(0, 1).toUpperCase();
    const otherLetter = mine === 'D' ? 'E' : 'D';
    const other = `${otherLetter}:\\any\\dir`;
    rec('临时根判定：跨盘的路径互不包含（path.relative 返回绝对路径，不被当成「在里面」；纯函数断言，不碰另一个盘）', pathContains(other, co) === false && pathContains(co, other) === false, `${other} vs ${co}`);
  } else {
    console.log('  [tmpbase] 非 Windows，跨盘断言跳过');
  }
  return results;
}

// K1 / L1 写入点的变异锚点表：pre = 前置查询的 [from, to]；stmt = 语句级条件的 [from, to]（stmtAll = [from, to, 命中次数]：同形语句多处时整体替换）
/**
 * @param {object} cfg { groups:Set<string>, mutation:null|'bump0'|'gate-task', quiet:boolean }
 * @returns {Promise<{results:Array<{name,ok,detail}>, neutralized:string[], writeEvidence:object}>}
 */
async function runSuite(cfg) {
  const results = [];
  const check = (name, cond, detail) => { results.push({ name, ok: !!cond, detail: cond ? '' : detail }); if (!cond && !cfg.quiet) console.log(`FAIL ${name}${detail === undefined ? '' : '\n  ' + detail}`); };
  const runDir = makeRunDir(cfg.mutation ? `http-${cfg.mutation.replace(/[^\w.-]/g, '_')}` : 'http');
  const { copyRoot } = copyCode(ROOT, path.join(runDir, 'svc'), 'after');
  if (cfg.mutation && cfg.mutation.startsWith('publish-cas-')) {
    const pub = path.join(copyRoot, 'routes/model-center/publish.js');
    const patches = {
      'publish-cas-parent-off': ['AND ${MODEL_SNAPSHOT_SQL} IS ?\n        AND (SELECT', 'AND (${MODEL_SNAPSHOT_SQL} IS ? OR 1)\n        AND (SELECT'],
      'publish-cas-rev-off': ['AND ${MODEL_SNAPSHOT_SQL} IS ?\n        AND (SELECT', "AND json_remove(${MODEL_SNAPSHOT_SQL}, '$.config_rev') IS json_remove(?, '$.config_rev')\n        AND (SELECT"],
      'publish-cas-record-off': ['WHERE model_id=? AND id>?)', 'WHERE model_id=? AND id>? AND 0)'],
      'publish-cas-inv-off': ['AND (SELECT COUNT(*) FROM model_test_records WHERE model_id=? AND invalidated=1)=?', 'AND ((SELECT COUNT(*) FROM model_test_records WHERE model_id=? AND invalidated=1)=? OR 1)'],
      'publish-cas-package-off': ['AND (SELECT ${VERSION_SNAPSHOT_SQL} FROM model_versions WHERE id=?) IS ?', 'AND ((SELECT ${VERSION_SNAPSHOT_SQL} FROM model_versions WHERE id=?) IS ? OR 1)'],
      'publish-cas-children-off': ['AND ${INFO_CHILDREN_SQL} IS ?\n        AND NOT EXISTS', 'AND (${INFO_CHILDREN_SQL} IS ? OR 1)\n        AND NOT EXISTS'],
    };
    const pair = patches[cfg.mutation]; if (!pair) throw new Error('未知模型上线变异');
    replaceExactlyOnce(pub, pair[0], pair[1], cfg.mutation);
  } else if (cfg.mutation === 'bump0') {
    replaceExactlyOnce(path.join(copyRoot, 'routes/model-center/lifecycle.js'), 'pre.nextStatus, 1,', 'pre.nextStatus, 0,', 'save-version增版参数计算');
  } else if (cfg.mutation === 'comment-bump') {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "status = ?, ${CONFIG_REV_BUMP_SQL},", "status = ?, /* ${CONFIG_REV_BUMP_SQL}, */", "保存版本：移除同句增版");
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "pre.nextStatus, 1,", "pre.nextStatus,", "保存版本：去对应增版绑定");
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "const packageId = await appendVersionTx(run, pre, input);", "await bumpConfigRev(conn, [m.id]);\n        const packageId = await appendVersionTx(run, pre, input);", "保存版本：独立助手顶替inline");
  } else if (cfg.mutation === 'info-extra-bump') {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "    return { model: after };", "    await run('UPDATE data_models SET config_rev = config_rev + 1 WHERE id = ?', [m.id]);\n    return { model: after };", "信息编辑在回读后错误递增");
  } else if (cfg.mutation === 'summary-key-off') {
    // M-I（#77 C2a，C1d迁锚）：只破坏摘要输入，保留真实落库 / 日志行，必须由摘要性质检出。
    replaceExactlyOnce(path.join(copyRoot, 'routes/model-center/lifecycle.js'), 'changeSummary: infoSummary(m, after)', 'changeSummary: infoSummary(m, { ...after, impl_note: undefined })', 'PUT摘要：漏掉impl_note键');
  } else if (cfg.mutation === 'summary-raw-off') {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "infoSummary(m, after)", "infoSummary(m, input.patch)", "信息摘要错误使用请求原值");
  } else if (cfg.mutation === 'basic-raw-off') {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/info-fields.js"), "normForSummary(key, incoming) !== normForSummary(key, value)", "incoming !== value", "信息编辑退回原始值比较");
  } else if (cfg.mutation === 'cs-noop-early') {
    // M-CS（codex 24-R R4）：comment-split 的空操作（expected 与 set 全等）改回查模型之前提前返回 noChange（R4 前的旧写法）——不存在 / 已删除 / 归属不符 / 旧值不符的空操作也会被当成「已满足」
    //   #121 C1a2：comment-split 入共用写锁后，「查模型 → 404 → 空操作判定」在锁的 precheck 回调里（缩进 +4，回复改成 skipTxn(lockReply(…))）；变异仍是把空操作判定提到查模型之前
    replaceExactlyOnce(path.join(copyRoot, 'server.js'),
      "            const pre = await dbGetAsync('SELECT * FROM data_models WHERE id = ?', [modelId]);\n            if (!pre) return skipTxn(lockReply(404, { error: '模型不存在' }));\n            // R4（codex 24-R）",
      "            if (expected.table_comment === set.table_comment && expected.impl_note === setImplNote) return skipTxn(lockReply(200, { message: '无变化', noChange: true }));   // 变异：R4 前的旧写法\n            const pre = await dbGetAsync('SELECT * FROM data_models WHERE id = ?', [modelId]);\n            if (!pre) return skipTxn(lockReply(404, { error: '模型不存在' }));\n            // R4（codex 24-R）", 'comment-split：空操作提前返回');
  } else if (cfg.mutation === 'cs-rev-sql-only-off') {
    // M-CR3（codex 68-M1）：只删 SQL 层的版本条件、预检保留。运行时用例被预检先挡成 409，看不出来——由 runCommentSplitStatic 的「SQL 层版本条件（静态）」断言判红
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), ' AND (? IS NULL OR config_rev = ?)";', ' AND (? IS NULL OR ? IS NOT NULL)";', 'comment-split：只去 SQL 层的 config_rev 条件');
  } else if (cfg.mutation === 'cs-rev-sql-off') {
    // M-CR（codex 24-R2 X1）：comment-split 条件写 SQL 去掉 config_rev 条件（占位符个数不变、恒真）——「expected_config_rev 不符 ⇒ 409」「revert 版本不符」类用例须判红
    //   codex 67-M1 之后预检也统一核对版本（挡在 BEGIN 之前），事务体 SQL 的版本条件只兜预检之后条件又变的情形；两层各自独立生效，所以这条变异把两层的版本条件一起去掉
    //   （同 h3-guard-off 的做法），否则 expected_config_rev 不符的用例会被预检先挡成 409，SQL 层单独被去掉时不红。
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), ' AND (? IS NULL OR config_rev = ?)";', ' AND (? IS NULL OR ? IS NOT NULL)";', 'comment-split：SQL 去掉 config_rev 条件');
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), ' && (!hasRevCond || pre.config_rev === body.expected_config_rev);', ';', 'comment-split：预检同时去掉版本条件');
  } else if (cfg.mutation === 'cs-rev-noop-off') {
    // M-CR2：空操作（noChange）路径的前置校验去掉版本条件——「空操作 + expected_config_rev 不符 ⇒ 409」须判红
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), ' && (!hasRevCond || pre.config_rev === body.expected_config_rev);', ';', 'comment-split：空操作前置去掉版本条件');
  } else if (cfg.mutation === 'task-ddl-return') {
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), 'function initTable() {', "function initTable() {\n    db.run('CREATE TABLE IF NOT EXISTS task_pool(id INTEGER PRIMARY KEY)');", '让旧建表重新出现在冷库');
  } else if (cfg.mutation === 'no-same-name-check') {
    replaceExactlyOnce(path.join(copyRoot, 'routes/model-center/companion-plan.js'), "if (name !== null && String(name).toLowerCase() === String(model.table_name).toLowerCase()) reject(", 'if (false) reject(', 'save：去掉主伴同名硬校验');
  } else if (cfg.mutation === 'tz-error-log-off') {
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), '时区一致性自检失败: ', '省略时区自检失败标记: ', '时区自检：遗漏耗尽重试后的失败标记');
  } else if (cfg.mutation === 'impl-link-bump-off') {
    // M-IL（#77 C2b-1）：impl-links 整组替换里去掉挂接集合变化的 bumpConfigRev——「挂接集合变化 +1」「解挂 +1」用例须判红
    replaceExactlyOnce(path.join(copyRoot, 'routes', 'model-center', 'impl-objects.js'), '                    await bumpConfigRev(conn, [modelId]);\n                    const hashOf', '                    /* 变异：去掉挂接集合变化的递增 */\n                    const hashOf', 'impl-links：去掉集合变化的 bumpConfigRev');
  } else if (cfg.mutation === 'impl-src-first-bump') {
    // M-IS（#77 C2b-1）：源码变化的递增条件改成「哈希变化即递增」（首次登记，旧值为空，也递增）——「首次登记 0」用例须判红
    replaceExactlyOnce(path.join(copyRoot, 'routes', 'model-center', 'impl-objects.js'), 'if (!isBlank(oldHash) && oldHash !== newHash) {', 'if (oldHash !== newHash) {', 'impl-source：首次登记也递增');
  } else if (cfg.mutation === 'h2-guard-off') {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "AND ${INFO_PARENT_SQL} IS ?", "AND (${INFO_PARENT_SQL} IS ? OR 1)", "统一信息写的父快照条件失效");
  } else if (cfg.mutation === 'h2-404-writes') {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "if (!first || first.changes === 0) return { conflict: true };\n    if (first.changes !== 1) throw invariantError('编辑主表信息', 1, first.changes);", "if (!first || first.changes === 0) {\n        if (input.patch.table_comment === 'INJECT_H2_DEL') await run('UPDATE data_models SET table_comment = ? WHERE id = ?', [input.patch.table_comment, m.id]);\n        return { conflict: true };\n    }\n    if (first.changes !== 1) throw invariantError('编辑主表信息', 1, first.changes);", "冲突409之前错误写信息");
  }
  if (cfg.tzBroken) {
    // K4：被测实例的启动时区自检 SQL 必然报错（环境时区钉为北京时间，加载时 JS 判定为一致——拒绝只能来自「自检失败 ⇒ fail-closed」）
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), `const row = await dbGetAsync("SELECT datetime('now','localtime') AS t");`, `const row = await dbGetAsync("SELECT datetime('now','localtime') AS t FROM k4_no_such_table");`, '时区自检：SQL 改为必然报错');
  }
  if (cfg.injectPublish) {
    const injected = [
      "    const __mark = String(pre.model.impl_note || '').replace(/^PUBLISH_N1_/, '');",
      "    if (__mark === 'REV') await run('UPDATE data_models SET config_rev=config_rev+1 WHERE id=?', [pre.model.id]);",
      "    if (__mark === 'FAIL') await run('INSERT INTO model_test_records(model_id,table_name,config_rev,overall_result,detail_json,test_time) VALUES(?,?,?,?,?,?)', [pre.model.id, pre.model.table_name, pre.model.config_rev, 'fail', JSON.stringify(pre.model.layer === 'ODS' ? {} : { phase: 'all' }), '2099-01-01 00:00:00']);",
      "    if (__mark === 'INV') await run('UPDATE model_test_records SET invalidated=1 WHERE model_id=? AND (invalidated=0 OR invalidated IS NULL)', [pre.model.id]);",
      "    if (__mark === 'STATUS') await run(\"UPDATE data_models SET status='OFFLINE' WHERE id=?\", [pre.model.id]);",
      "    if (__mark === 'DEL') await run('UPDATE data_models SET is_deleted=1 WHERE id=?', [pre.model.id]);",
      "    if (__mark === 'COMP') await run('UPDATE data_models SET companion_of=999999 WHERE id=?', [pre.model.id]);",
      "    if (__mark === 'LAYER') await run(\"UPDATE data_models SET layer=CASE WHEN layer='ODS' THEN 'DIM' ELSE 'ODS' END WHERE id=?\", [pre.model.id]);",
      "    if (__mark === 'PACKAGE') await run('UPDATE model_versions SET accept_floor_record_id=99 WHERE id=?', [pre.pkg.id]);",
      "    if (__mark === 'CHILD') await run(\"INSERT INTO data_models(table_name,layer,status,config_mode,companion_of) VALUES(?,'DWD','DEVELOPING','companion',?)\", ['mc_n1_child_' + pre.model.id, pre.model.id]);",
      '    // mc-write: publish-parent-online'
    ].join('\n');
    replaceExactlyOnce(path.join(copyRoot, 'routes/model-center/publish.js'), '    // mc-write: publish-parent-online', injected, 'go-online首写前注入并发变化（仅私有副本）');
  }
  if (cfg.injectH2) {
    replaceExactlyOnce(path.join(copyRoot, "routes/model-center/lifecycle.js"), "    // mc-write: model-info-update", "    if (input.patch.table_comment === 'INJECT_H2_BUMP') await run(\"UPDATE data_models SET source_table = 'src_injected', config_rev = config_rev + 1 WHERE id = ?\", [m.id]);\n    if (input.patch.table_comment === 'INJECT_H2_DEL') await run('UPDATE data_models SET is_deleted = 1, config_rev = config_rev + 1 WHERE id = ?', [m.id]);\n    // mc-write: model-info-update", "信息预检后、首写前模拟他人变更");
  }
  const holdFile = path.join(runDir, 'tz-hold.flag');
  if (cfg.tzRetry) {
    // N3 注入（仅副本）：自检第一次尝试先等 holdFile 出现（让测试在「自检未完成」期间发请求），且前两次尝试抛错（第三次才成功）
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), `const row = await dbGetAsync("SELECT datetime('now','localtime') AS t");`,
      `const row = await (async () => { const hf = process.env.MC_TZ_HOLD; if (hf && attempt === 0) { while (!require('fs').existsSync(hf)) await new Promise(r => setTimeout(r, 50)); } if (attempt < 2) throw new Error('injected tz check failure ' + attempt); return dbGetAsync("SELECT datetime('now','localtime') AS t"); })();`,
      '时区自检：注入暂停 + 前两次失败');
  }
  if (cfg.mutation === 'tz-no-retry') {
    replaceExactlyOnce(path.join(copyRoot, 'server.js'), 'const retryDelaysMs = [1000, 2000, 4000];', 'const retryDelaysMs = [];', '时区自检：去掉退避重试');
  }
  const dbPath = path.join(runDir, 'fixture.db');
  const gate = { up: false, writes: 0, fixtureWrites: 0 };
  const svc = makeService({ copyRoot, dbPath, tag: 'svc', gate, extraEnv: cfg.tzRetry ? { ...(cfg.extraEnv || {}), MC_TZ_HOLD: holdFile } : cfg.extraEnv });
  const api = makeApi(() => svc.baseUrl);
  let rd = null;
  const ctx = { api, check, svc, copyRoot, results, coverage: new Map(), tzBroken: !!cfg.tzBroken };
  try {
    // 阶段 0：空库 → 被测代码自建全部表
    const fresh = await createFreshDb(svc);
    // 阶段 1：服务停止，写全部夹具（一次性）
    const w = await openWriter(dbPath, gate);
    try {
      await w.get('PRAGMA journal_mode = WAL');
      const fx = makeFixtures(w);
      if (cfg.groups.has('coldContract')) {
        const old = await w.all(`SELECT name FROM sqlite_master WHERE type='table' AND name IN (${RETIRED_TABLE_PLACEHOLDERS}) ORDER BY name`, RETIRED_TABLES);
        check('C7 冷库未建五张旧任务表', old.length === 0, JSON.stringify(old));
      }
      if (cfg.groups.has('legacyTables')) ctx.legacyTasks = await seedLegacyTaskTables(w);
      ctx.admin = await fx.user('mc_admin', 'admin');
      ctx.owner = await fx.user('mc_owner', 'user');
      const env = { w, fx, admin: ctx.admin, owner: ctx.owner, copyRoot };
      if (cfg.groups.has('accounting')) ctx.accPlan = await planAccounting(env);
      if (cfg.groups.has('gates')) ctx.gatePlan = await planGates(env);
      if (cfg.groups.has('states')) ctx.statesPlan = await planStates(env);
      if (cfg.groups.has('n1')) ctx.n1Plan = await planN1(env);
      if (cfg.groups.has('h2x')) ctx.h2xPlan = await planH2x(env);
      if (cfg.groups.has('tz') || cfg.groups.has('tzr')) ctx.timezoneModel = await planTimezoneProbe(fx);
      await w.run('PRAGMA wal_checkpoint(TRUNCATE)');
    } finally { await w.close(); }
    // 阶段 2：启动服务，测试进程只读
    await svc.start();
    rd = await openReader(dbPath);
    ctx.rd = rd;
    if (ctx.legacyTasks) {
      const after = await snapshotLegacyTaskTables(rd);
      check('C7 旧库重启后五张任务表的结构及原始行逐值保持', JSON.stringify(after) === JSON.stringify(ctx.legacyTasks), JSON.stringify(after));
    }
    // P1：先等时区一致性自检出结论（通过 / 不一致 / 失败），再发任何门禁请求——否则门禁请求先于自检到达会被 unknown 拒绝造成偶发红。
    //   故意延迟或失败自检的实例（tzRetry / tzBroken）按各自的等待逻辑豁免。
    if (!cfg.tzRetry && !cfg.tzBroken) await waitTzConclusion(svc.inst, `${cfg.mutation || 'real'}`);
    ctx.traceRecords = () => readTrace(svc.inst.tracePath).records;
    ctx.traceLastSeq = () => { const r = ctx.traceRecords(); return r.length ? r[r.length - 1].seq : 0; };
    ctx.rev = async (id) => (await rd.get('SELECT config_rev FROM data_models WHERE id = ?', [id])).config_rev;
    ctx.row = (id) => rd.get('SELECT * FROM data_models WHERE id = ?', [id]);
    check('前提：被测服务端口不是 3000，库在检出目录之外的临时根里', svc.port !== 3000 && tmpBaseOutsideCheckout() && path.resolve(dbPath).startsWith(TMP_BASE + path.sep), `port=${svc.port} tmpBaseOutside=${tmpBaseOutsideCheckout()}`);
    check('前提：被测服务日志里有 net-guard 加载标记（pid 与所起进程一致）——服务确实加载了出网拦截',
      svc.inst.guardLoaded === true && guardMarkerPresent(fs.readFileSync(svc.inst.logPath, 'utf8'), svc.inst.pid), `pid=${svc.inst.pid}`);
    // 出网拦截探针：用与被测服务进程同一份预加载脚本起一个探针进程——外部地址（TEST-NET-1 保留段）必须被拒，回环必须放行
    //   [#106 S4b2b] 探针进程 = 本文件自己带 --net-probe 再起一次（node <本文件> --net-probe），预加载经 NODE_OPTIONS 注入副本里的 net-guard（与起被测服务同一种拼法）
    const probe = spawnSync(process.execPath, [__filename, '--net-probe'], { encoding: 'utf8', timeout: 20000, env: { ...process.env, NODE_OPTIONS: nodeRequireOption(path.join(copyRoot, 'net-guard.js')), PROBE_PORT: String(svc.port) } });
    const probeOut = `${probe.stdout || ''}`.trim();
    // 探针完成计数 = 11 项；进程必须正常退出（status 0、无 signal、无 error、输出不含 TIMEOUT），且 11 个结果标签各恰好出现一次
    const probeTags = probeOut.split('|').map(x => x.split(':')[0]);
    const tagsOnce = ['udp', 'dns', 'ext', 'lo', 'r4', 'pr4', 'rs4', 'prs4', 'r6', 'rev', 'ls'].every(t => probeTags.filter(x => x === t).length === 1) && probeTags.length === 11;
    check('前提：net-guard 探针进程正常退出且 11 个结果各出现一次（status 0 / 无 signal / 无 error / 无 TIMEOUT）',
      probe.status === 0 && probe.signal == null && !probe.error && !/TIMEOUT/.test(probeOut) && tagsOnce,
      `status=${probe.status} signal=${probe.signal} error=${probe.error && probe.error.message} out=${probeOut}`);
    check('前提：net-guard 预加载生效（TCP / UDP / DNS lookup / dns.resolve4 / promises.resolve4 / Resolver.resolve4 外部目标被拒、回环放行）',
      /ext:net-guard: blocked outbound connect to 192\.0\.2\.1/.test(probeOut) && /lo:CONNECTED/.test(probeOut)
      && /udp:net-guard: blocked outbound udp send to 192\.0\.2\.1/.test(probeOut) && /dns:net-guard: blocked outbound dns lookup to mc-blocked\.example/.test(probeOut)
      && /r4:net-guard: blocked outbound dns resolve4 to mc-blocked\.example/.test(probeOut) && /pr4:net-guard: blocked outbound dns resolve4 to mc-blocked\.example/.test(probeOut)
      && /rs4:net-guard: blocked outbound dns resolve4 to mc-blocked\.example/.test(probeOut) && /prs4:net-guard: blocked outbound dns resolve4 to mc-blocked\.example/.test(probeOut)
      && /r6:net-guard: blocked outbound dns resolve6 to mc-blocked\.example/.test(probeOut) && /rev:net-guard: blocked outbound dns reverse to 192\.0\.2\.1/.test(probeOut)
      && /ls:net-guard: blocked outbound dns lookupService to 192\.0\.2\.1/.test(probeOut),
      probeOut + ' ' + (probe.stderr || '').slice(0, 200));
    if (ctx.accPlan) { await runAccounting(ctx); await runImplNoteEntry(ctx); await runCommentSplit(ctx); runCommentSplitStatic(ctx); }
    if (ctx.gatePlan) await runGates(ctx);
    if (cfg.groups.has('tz')) await runTz(ctx);
    if (!cfg.extraEnv) check('G1 时区自检：正常实例日志无 [TZ-MISMATCH] 告警', !/\[TZ-MISMATCH\]/.test(fs.readFileSync(svc.inst.logPath, 'utf8')), '正常实例出现了时区不一致告警');
    if (ctx.statesPlan) await runStates(ctx);
    if (ctx.n1Plan) await runN1(ctx);
    if (ctx.h2xPlan) await runH2x(ctx);
    if (cfg.groups.has('tzr')) { ctx.holdFile = holdFile; await runTzr(ctx); }
    if (ctx.tzjsPlan) await runTzjs(ctx);
    // A 类覆盖硬门与分组解耦：默认执行；调用方选的分组不含 accounting ⇒ 直接判失败，不得静默跳过；只有变异自证运行（工具内部、故意只跑一组）显式豁免
    let coverageTable = null;
    if (cfg.coverageExempt) check('A 类覆盖：本次为变异自证运行（工具内部显式豁免 coverageExempt），不断言', true);
    else if (!cfg.groups.has('accounting')) check('A 类覆盖：所选分组不含 accounting，无法断言「契约每条 A 类写点都被通过的用例覆盖」——判失败（不得静默跳过）', false, `groups=${[...cfg.groups].join(',')}`);
    else coverageTable = assertAClassCoverage(ctx, check);
    check('服务运行期间测试进程写库次数 = 0（写连接只在服务停止时使用，写闸计数）', gate.writes === 0, `writes=${gate.writes}`);
    return { results, coverageTable, neutralized: fresh.report, writeEvidence: { writesWhileUp: gate.writes, fixtureWrites: gate.fixtureWrites } };
  } catch (e) {
    // 偶发失败先留证据（服务是否还活着、日志尾部），再向上抛
    let tail = '';
    try { tail = fs.readFileSync(svc.inst ? svc.inst.logPath : path.join(copyRoot, 'svc.server.log'), 'utf8').slice(-1800); } catch (_) { /* ignore */ }
    e.message = `${e.message}\n  [诊断] 被测服务状态=${svc.inst ? svc.inst.state() : '未运行'}；服务日志尾部：\n${tail}`;
    throw e;
  } finally {
    try { if (ctx.rd) await ctx.rd.close(); } catch (_) { /* ignore */ }
    await svc.stop();
    removeTree(runDir);
  }
}

// ───────── §1 记账 + 性质：计划（服务启动前写夹具）与执行（只读断言）─────────

async function planAccounting(env) {
  const { w, fx } = env;
  const cases = [];
  // 每个用例各用独立模型 + 当前版本（rev 1）的 pass 记录
  async function mk(name, o) {
    const layer = o.layer || 'ODS';
    const id = await fx.model({ layer, ...(o.model || {}) });
    if (o.prep) await o.prep(id);
    await fx.record(id, layer === 'ODS' ? { phase: null } : { phase: 'all' });
    cases.push({ name, id, ...o });
    return id;
  }
  const call = (ctx, m, p, body) => ctx.api(m, p, { token: ctx.admin.token, body });
  const put = (ctx, id, body) => call(ctx, 'PUT', `/api/models/${id}`, body);

  // §1.1 PUT 的 A 类字段
  await mk('save-version 保存产出', {
    cls: 'A', layer: 'DWD', expectDelta: 1, expectStatus: 200, model: { config_mode: 'custom' },
    act: (c, id) => call(c, 'POST', `/api/models/${id}/save-version`, { expected_config_rev: 1, config: {}, scripts: { 'a.sql': 'SELECT 1' } }),
    verify: async (c, id, response) => { const m = await c.row(id); c.check('save-version：包指针在响应时已落库', response.json && response.json.current_package_id === m.current_package_id && m.current_package_id > 0, JSON.stringify(response.json)); },
    covers: ['1dec81c2f95e'], evidence: async (c, before, after) => before.current_package_id == null && after.current_package_id > 0 && after.config_rev === 2
  });
  // C1d：原PUT的产出 / 不可改字段变化改为400，保留整行零写入的反例。
  for (const online of [true, false]) await mk(online ? 'go-online 状态与上线信息（B类）' : 'go-offline 状态（B类）', {
    cls: 'B', layer: 'DWD', expectDelta: 0, expectStatus: 200, model: { config_mode: 'custom', status: online ? 'DEVELOPING' : 'ONLINE', online_rev: online ? null : 1 },
    prep: async id => require('./lib/mc-version-fixture').seedCurrentPackage(w.run, w.get, id),
    act: (c, id) => call(c, 'POST', `/api/models/${id}/${online ? 'go-online' : 'go-offline'}`, { expected_config_rev: 1, ...(online ? {} : { reason: 'HTTP记账验证' }) }),
    verify: async (c, id) => { const m = await c.row(id); c.check('上线下线：真实状态已改变且不增版', m.status === (online ? 'ONLINE' : 'OFFLINE') && m.config_rev === 1, JSON.stringify(m)); if (online) c.check('go-online：online_rev与上线包实际落库', m.online_rev === 1 && m.online_package_id === m.current_package_id, JSON.stringify(m)); }
  });
  const rejectedPut = [
    ['dim_config', { version: 1, fields: [{ name: 'a' }, { name: 'b' }] }, { layer: 'DIM', dim_config: { version: 1, fields: [{ name: 'a' }] } }],
    ['table_name', 'mc_c1d_forbidden_name', {}], ['layer', 'DWD', {}], ['status', 'ONLINE', {}],
    ['source_system', 'SYS_B', {}], ['source_table', 'src_b', {}], ['update_cycle', 'da', {}], ['config_mode', 'custom', {}], ['ods_config', { column_notes: { id: 'new' } }, {}]
  ];
  for (const [field, value, model] of rejectedPut) {
    let beforeRow;
    await mk('PUT ' + field + '异值拒绝', { cls: 'B', layer: model.layer || 'ODS', model, expectDelta: 0, expectStatus: 400,
      act: async (c, id) => { beforeRow = await c.row(id); return put(c, id, { [field]: value }); },
      verify: async (c, id) => c.check('PUT ' + field + '拒绝后整行保持', JSON.stringify(await c.row(id)) === JSON.stringify(beforeRow))
    });
  }
  for (const [label, layer, cfg] of [
    ['顶层', 'DIM', { version: 1, fields: [{ name: 'a' }], changeTracking: { enabled: false, companionModelId: 11 } }],
    ['dwdConfig', 'DWD', { version: 1, dwdConfig: { changeTracking: { enabled: false, companionModelId: 11 } } }]
  ]) await mk('PUT 只改伴生簿记（' + label + '）忽略', {
    cls: 'B', layer, model: { dim_config: cfg }, expectDelta: 0, expectStatus: 200,
    act: (c, id) => { const next = JSON.parse(JSON.stringify(cfg)); (next.dwdConfig?.changeTracking || next.changeTracking).companionModelId = 12; return put(c, id, { dim_config: next }); },
    verify: async (c, id) => { const got = JSON.parse((await c.row(id)).dim_config); c.check('簿记' + label + '仍为11，不能经PUT回写', (got.dwdConfig?.changeTracking || got.changeTracking).companionModelId === 11); }
  });

  // §1.3 B 类字段
  for (const [field, value] of [['table_comment', 'mc 新注释'], ['design_notes', 'mc 设计说明'], ['domain', 'NEWDOM'], ['tech_owner', 'mc_new_tech'], ['biz_owner', 'mc_new_biz'], ['category', 'core'], ['grain_note', 'grain'], ['pk_note', 'pk'], ['scope_note', 'scope']]) {
    await mk(`PUT ${field}`, {
      cls: 'B', expectDelta: 0, expectStatus: 200,
      act: (c, id) => put(c, id, { [field]: value }),
      verify: async (c, id) => c.check(`PUT ${field}：新值确已写库（不是空操作才算「不变」）`, (await c.row(id))[field] === value, String((await c.row(id))[field])),
    });
  }
  // model_type：PUT 的变化判定（hasBasicInfoChange）不含 model_type，单独改它走 noChange 分支、根本不写库（既有行为，非 C1 引入）；
  // 所以与 table_comment 同时提交，保证 UPDATE 真的执行，再断言 model_type 已写库而 config_rev 不变
  await mk('PUT model_type（随 table_comment 一并提交）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    act: (c, id) => put(c, id, { model_type: 'DICT', table_comment: 'mc 新注释（随 model_type）' }),
    verify: async (c, id) => c.check('PUT model_type：新值确已写库', (await c.row(id)).model_type === 'DICT', String((await c.row(id)).model_type)),
  });
  // §1.3b #77 C2a：impl_note（B 类）。变更日志经 insertModelChangeLog 异步写入，读侧用 waitFor 等行出现；期望摘要手写
  const changeLogs = (c, id) => c.rd.all("SELECT change_type, change_summary FROM model_change_logs WHERE model_id = ? AND action = 'UPDATE' ORDER BY id", [id]);
  const waitLogs = async (c, id, n) => { await waitFor(async () => (await changeLogs(c, id)).length >= n); await settle(150); return changeLogs(c, id); };
  // 带全当前值的请求体（让摘要里只剩「真正改动的字段」）。PUT 的 afterValue 已全部取 final 值（C2a 补修），部分字段请求体同样不误报（见「只发 {table_comment}」用例）。
  const fullBody = (extra) => ({ table_comment: 'mc 夹具', tech_owner: 'mc_tech', biz_owner: 'mc_biz', status: 'DEVELOPING', source_system: 'SYS_A', source_table: 'src_a', category: 'general', domain: 'MCDOM', update_cycle: 'di', config_mode: 'standard', ...extra });
  await mk('PUT 只改 impl_note（B 类，delta 0，写变更日志）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { impl_note: '旧实现说明' },
    act: (c, id) => put(c, id, fullBody({ impl_note: '新实现说明：每天全量覆盖' })),   // 全字段请求体：摘要只剩真正改动的字段（部分字段请求体的既有摘要误报见下方说明）
    verify: async (c, id) => {
      const r = await c.row(id);
      c.check('PUT impl_note：新值确已写库（不是空操作才算「不变」）', r.impl_note === '新实现说明：每天全量覆盖', String(r.impl_note));
      const logs = await waitLogs(c, id, 1);
      c.check('PUT impl_note：恰好 1 条 UPDATE 变更日志，change_type = basic_info，摘要 = 「修改: 实现说明」', logs.length === 1 && logs[0].change_type === 'basic_info' && logs[0].change_summary === '修改: 实现说明', JSON.stringify(logs));
    },
  });
  await mk('PUT impl_note 置空串（B 类，清空落库为 NULL）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { impl_note: '待清空' },
    act: (c, id) => put(c, id, fullBody({ impl_note: '' })),
    verify: async (c, id) => {
      const r = await c.row(id);
      c.check('PUT impl_note 空串：库里为 NULL', r.impl_note === null, JSON.stringify(r.impl_note));
      const logs = await waitLogs(c, id, 1);
      c.check('PUT impl_note 空串：摘要 = 「修改: 实现说明」', logs.length === 1 && logs[0].change_summary === '修改: 实现说明', JSON.stringify(logs));
    },
  });
  await mk('PUT 请求未带 impl_note（B 类：保留旧值，摘要不含实现说明）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { impl_note: '保留我', design_notes: '保留设计' },
    act: (c, id) => put(c, id, fullBody({ table_comment: 'mc 夹具（改）' })),
    verify: async (c, id) => {
      const r = await c.row(id);
      c.check('PUT 未带 impl_note / design_notes：两列保留旧值', r.impl_note === '保留我' && r.design_notes === '保留设计', JSON.stringify([r.impl_note, r.design_notes]));
      const logs = await waitLogs(c, id, 1);
      c.check('B-摘要 PUT 未带 impl_note / design_notes：摘要 = 「修改: 表注释」，不得误报实现说明 / 设计说明', logs.length === 1 && logs[0].change_summary === '修改: 表注释', JSON.stringify(logs));
    },
  });
  await mk('PUT 其它字段变化、impl_note / design_notes / 表名 / 业务域 / 更新周期 / 配置方式原样带回（假阳性回归）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { impl_note: '原样实现说明', design_notes: '原样设计说明' },
    act: async (c, id) => put(c, id, fullBody({ table_name: (await c.row(id)).table_name, table_comment: 'mc 夹具（再改）', impl_note: '原样实现说明', design_notes: '原样设计说明' })),
    verify: async (c, id) => {
      const logs = await waitLogs(c, id, 1);
      c.check('B-摘要 PUT 原样带回：摘要 = 「修改: 表注释」，不含实现说明 / 设计说明 / 表名 / 业务域 / 更新周期 / 配置方式', logs.length === 1 && logs[0].change_summary === '修改: 表注释', JSON.stringify(logs));
    },
  });
  await mk('PUT 只发 {table_comment} 部分字段（迁移脚本的请求形态）：摘要不得把未带字段报为变化', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { impl_note: '部分字段保留', design_notes: '部分字段设计' },
    act: (c, id) => put(c, id, { table_comment: 'mc 夹具（部分字段）' }),
    verify: async (c, id) => {
      const r = await c.row(id);
      c.check('部分字段 PUT：表注释落库，其余字段（负责人 / 状态 / 源系统 / 源表 / 分类 / 两个说明）保持旧值', r.table_comment === 'mc 夹具（部分字段）' && r.tech_owner === 'mc_tech' && r.biz_owner === 'mc_biz' && r.status === 'DEVELOPING' && r.source_system === 'SYS_A' && r.source_table === 'src_a' && r.category === 'general' && r.impl_note === '部分字段保留' && r.design_notes === '部分字段设计', JSON.stringify(r));
      const logs = await waitLogs(c, id, 1);
      c.check('B-摘要 部分字段 PUT：摘要 = 「修改: 表注释」（不含技术负责人 / 业务负责人 / 状态 / 源系统 / 源表 / 分类等）', logs.length === 1 && logs[0].change_summary === '修改: 表注释', JSON.stringify(logs));
    },
  });
  // P2：变化判定与摘要同口径。遗留形态：category 在库里是 NULL（前端编辑弹窗回填 `model.category || 'general'`，保存时发规范默认值 'general'）
  const uiPayload = async (c, id, extra) => ({ layer: 'ODS', domain: 'MCDOM', table_name: (await c.row(id)).table_name, table_comment: 'mc 夹具', tech_owner: 'mc_tech', biz_owner: 'mc_biz', update_cycle: 'di', status: 'DEVELOPING', category: 'general', source_system: 'SYS_A', source_table: 'src_a', design_notes: null, impl_note: null, ...extra });
  await mk('PUT 遗留 NULL 的 category 按前端 confirmRegister 真实载荷原样回写 → noChange、零日志、库值仍为 NULL', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { category: null },
    act: async (c, id) => put(c, id, await uiPayload(c, id)),
    verify: async (c, id, res) => {
      c.check('B-判定 遗留 NULL 回写：响应标记 noChange', res.json && res.json.noChange === true, JSON.stringify(res.json));
      await settle(400);
      const logs = await changeLogs(c, id);
      c.check('B-判定 遗留 NULL 回写：没有任何 UPDATE 变更日志', logs.length === 0, JSON.stringify(logs));
      const r = await c.row(id);
      c.check('B-判定 遗留 NULL 回写：库里 category 仍为 NULL（没有被规范化写成 general）', r.category === null, JSON.stringify(r.category));
    },
  });
  await mk('PUT 遗留 NULL 的 category 真实改成 core → 写库、摘要点名「分类」', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { category: null },
    act: async (c, id) => put(c, id, await uiPayload(c, id, { category: 'core' })),
    verify: async (c, id) => {
      const r = await c.row(id);
      c.check('category 真实修改：新值落库', r.category === 'core', JSON.stringify(r.category));
      const logs = await waitLogs(c, id, 1);
      c.check('B-判定 category 真实修改：恰 1 条日志，摘要 = 「修改: 分类」', logs.length === 1 && logs[0].change_summary === '修改: 分类', JSON.stringify(logs));
    },
  });
  await mk('PUT 同时改 设计说明 与 业务域（补缺对照表字段各出一项）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { design_notes: '旧设计' },
    act: (c, id) => put(c, id, fullBody({ design_notes: '新设计', domain: 'NEWDOM2' })),
    verify: async (c, id) => {
      const logs = await waitLogs(c, id, 1);
      c.check('PUT 设计说明 + 业务域：摘要 = 「修改: 设计说明, 业务域」（按对照表顺序）', logs.length === 1 && logs[0].change_summary === '修改: 设计说明, 业务域', JSON.stringify(logs));
    },
  });
  await mk('PUT 全部字段（含 impl_note / design_notes）与当前值相同 → noChange、不写变更日志', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { impl_note: '一致实现说明', design_notes: '一致设计说明' },
    act: async (c, id) => put(c, id, fullBody({ table_name: (await c.row(id)).table_name, impl_note: '一致实现说明', design_notes: '一致设计说明' })),
    verify: async (c, id, res) => {
      c.check('noChange（含 impl_note）：响应标记 noChange', res.json && res.json.noChange === true, JSON.stringify(res.json));
      await settle(400);
      const logs = await changeLogs(c, id);
      c.check('noChange（含 impl_note）：没有任何 UPDATE 变更日志', logs.length === 0, JSON.stringify(logs));
    },
  });
  await mk('PUT impl_note 空串而库里本就是 NULL → noChange（空值等价，不产生假变更日志）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    act: (c, id) => put(c, id, { impl_note: '' }),
    verify: async (c, id, res) => {
      c.check('impl_note 空串 vs NULL：响应标记 noChange', res.json && res.json.noChange === true, JSON.stringify(res.json));
      await settle(400);
      const logs = await changeLogs(c, id);
      c.check('impl_note 空串 vs NULL：没有任何 UPDATE 变更日志', logs.length === 0, JSON.stringify(logs));
    },
  });
  await mk('PUT 全部字段值不变（noChange）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    act: (c, id) => put(c, id, { table_comment: 'mc 夹具', domain: 'MCDOM', source_system: 'SYS_A', source_table: 'src_a', update_cycle: 'di', config_mode: 'standard' }),
    verify: async (c, id, res) => c.check('noChange：响应标记 noChange', res.json && res.json.noChange === true, JSON.stringify(res.json)),
  });

  // §1.3c #77 C2a 修复 F1：表注释拆分专用原子条件写接口 PUT /api/models/:id/comment-split（B 类，登记在写入点分类守卫里）。
  //   成功路径走 mk（B 类 delta 0 + 写点归因窗口 0 条递增）；409 / 403 / 400 / 404 / 伴生归属等负向与边界用例在 runCommentSplit（用 cases.cs 里预建的夹具）。
  const csFull = {};
  await mk('PUT comment-split 成功（B 类，delta 0）：只改 table_comment / impl_note 两列，写 1 条 basic_info 变更日志', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    model: { table_comment: 'mc 拆分旧注释（含括号的实现细节）', impl_note: null },
    act: async (c, id) => {
      csFull.before = await c.row(id);
      return call(c, 'PUT', `/api/models/${id}/comment-split`, { expected: { table_comment: 'mc 拆分旧注释（含括号的实现细节）', impl_note: null }, set: { table_comment: 'mc 拆分短名', impl_note: '（含括号的实现细节）' } });
    },
    verify: async (c, id) => {
      const r = await c.row(id);
      c.check('comment-split：table_comment / impl_note 确已落库', r.table_comment === 'mc 拆分短名' && r.impl_note === '（含括号的实现细节）', JSON.stringify([r.table_comment, r.impl_note]));
      const diffCols = Object.keys(csFull.before).filter(k => csFull.before[k] !== r[k]).sort();
      c.check('comment-split：整行只有 impl_note / table_comment / updated_at 三列变化（其余列包括 config_rev、category、dim_config 逐列相同）', JSON.stringify(diffCols) === JSON.stringify(['impl_note', 'table_comment', 'updated_at']), JSON.stringify(diffCols));
      const logs = await waitLogs(c, id, 1);
      c.check('comment-split：恰好 1 条 UPDATE 变更日志，change_type = basic_info，摘要 = 「修改: 表注释, 实现说明」', logs.length === 1 && logs[0].change_type === 'basic_info' && logs[0].change_summary === '修改: 表注释, 实现说明', JSON.stringify(logs));
    },
  });
  cases.cs = {
    mismatch: await fx.model({ table_comment: 'mc cs 旧注释', impl_note: null }),
    implMismatch: await fx.model({ table_comment: 'mc cs 注释B', impl_note: null }),
    nonAdmin: await fx.model({ table_comment: 'mc cs 注释C', impl_note: null }),
    deleted: await fx.model({ table_comment: 'mc cs 已删除模型注释', impl_note: null, is_deleted: 1 }),
    compParent: null, compOther: null, comp: null,
    blankImpl: await fx.model({ table_comment: 'mc cs 注释D', impl_note: '待清空的实现说明' }),
    noop: await fx.model({ table_comment: 'mc cs 注释E', impl_note: '原实现说明' }),
    parentOk: await fx.model({ table_comment: 'mc cs 注释F', impl_note: null }),
  };
  cases.cs.compParent = await fx.model({ layer: 'DWD', table_comment: 'mc cs 父表注释' });
  cases.cs.compOther = await fx.model({ layer: 'DWD', table_comment: 'mc cs 另一个父表注释' });
  cases.cs.comp = await fx.model({ layer: 'DWD', table_comment: 'mc cs 父表注释 - 变更追踪', companion_of: cases.cs.compParent, config_mode: 'companion' });

  // §1.4 保存版本的伴生表边界。保留从旧脚本段取出的现行用例。

  const saveCompanion = async (c, id, body) => call(c, 'POST', `/api/models/${id}/save-version`, { expected_config_rev: (await c.row(id)).config_rev, config: { ...body, config_mode: 'custom' }, scripts: { 'fixture.sql': 'SELECT 1' } });
  // 真实空库中的三个伴生入口继续沿用原事务和增版判定。
  const variants = [
    { tag: 'link-existing', parentEnabled: false, deleted: 0, version: 1 },
    { tag: 'link-by-name', parentEnabled: true, deleted: 0, version: 2 },
    { tag: 'restore', parentEnabled: false, deleted: 1, version: 1 },
  ];
  for (const item of variants) {
    const name = fx.nextName('c7child');
    let target;
    const body = { dim_config: { version: item.version, dwdConfig: { changeTracking: { enabled: true, changeTableName: name } } } };
    await mk(`companion-${item.tag}：独立同名模型纳入伴生`, {
      layer: 'DWD', cls: 'A', expectDelta: 1, expectStatus: 200,
      model: { dim_config: { version: 1, dwdConfig: { changeTracking: { enabled: item.parentEnabled, changeTableName: name } } } },
      prep: async () => { target = await fx.model({ layer: 'DWD', table_name: name, config_mode: 'standard', is_deleted: item.deleted }); },
      act: (c, id) => saveCompanion(c, id, body),
      verify: async (c, id) => {
        const child = await c.row(target);
        c.check(`companion-${item.tag}：原独立模型 id 保留，归属正确且已恢复`, child.companion_of === id && child.config_mode === 'companion' && child.is_deleted === 0, JSON.stringify(child));
      },
    });
  }

  // 已有活跃伴生时，修改追踪表名必须先关闭再开启。
  {
    const oldName = fx.nextName('f2chgoldA'); const newName = fx.nextName('f2chgnewA'); let otherId;
    await mk('companion (a)：已有活跃伴生时改名必须关闭再开启（P4，409）', {
      layer: 'DWD', cls: 'B', expectDelta: 0, expectStatus: 409,
      model: { dim_config: { version: 1, dwdConfig: { changeTracking: { enabled: true, changeTableName: oldName } } } },
      prep: async (id) => {
        await fx.model({ layer: 'DWD', table_name: oldName, config_mode: 'companion', companion_of: id });
        otherId = await fx.model({ layer: 'DWD', table_name: newName, config_mode: 'standard' });
      },
      act: (c, id) => saveCompanion(c, id, { dim_config: { version: 2, dwdConfig: { changeTracking: { enabled: true, changeTableName: newName } } } }),
      verify: async (c, id, res) => { c.check('companion (a)：P4错误码', res.json?.code === 'COMPANION_RENAME_REQUIRES_TOGGLE'); const o = await c.row(otherId); c.check('companion (a)：另一条同名行 companion_of 仍为空、config_mode 未变', o.companion_of == null && o.config_mode === 'standard', JSON.stringify({ companion_of: o.companion_of, config_mode: o.config_mode })); },
    });
  }

  // Q2（既有缺陷）：主表名不以 _df 结尾且未设 changeTableName ⇒ 派生伴生名 = 主表名；显式 changeTableName 与主表名仅大小写不同同理。
  //   ① 硬校验 400「变更追踪表名不能与主表同名」，零写入，与有无任务无关；② syncCompanionTable 取到的行就是主表自己时不写（兜底，M-N 去掉 ① 后由本用例的「companion_of 仍为空」证明）
  for (const v of [{ tag: '派生名 = 主表名（无 changeTableName）', explicit: false }, { tag: '显式 changeTableName = 主表名（大小写不同）', explicit: true }]) {
    await mk(`companion-同名：${v.tag} → 400、零写入`, {
      layer: 'DWD', cls: 'B', expectDelta: 0, expectStatus: 400,
      model: { dim_config: { version: 1, dwdConfig: { changeTracking: { enabled: false } } } },
      act: async (c, id) => {
        const s0 = c.traceLastSeq();
        const tbl = (await c.row(id)).table_name;
        const ct = v.explicit ? { enabled: true, changeTableName: tbl.toUpperCase() } : { enabled: true };
        const res = await saveCompanion(c, id, { dim_config: { version: 2, dwdConfig: { changeTracking: ct } } });
        await settle(500);
        const writes = c.traceRecords().filter(r => r.seq > s0);
        c.check(`companion-同名 ${v.tag}：请求窗口内 data_models 写语句 = 0（零写入）`, writes.length === 0, JSON.stringify(writes.map(r => r.sql.slice(0, 100))));
        return res;
      },
      verify: async (c, id, res) => {
        c.check(`companion-同名 ${v.tag}：错误文案为「变更追踪表名不能与主表同名」`, res.json && res.json.error === '变更追踪表名不能与主表同名', JSON.stringify(res.json));
        const r = await c.row(id);
        c.check(`companion-同名 ${v.tag}：主表 dim_config 未改（version 仍为 1）、config_mode 未变`, JSON.parse(r.dim_config).version === 1 && r.config_mode === 'standard', JSON.stringify({ dim_config: r.dim_config, config_mode: r.config_mode }));
        // S2：显式大写变体只验 ① 的大小写不敏感；SQLite `table_name = ?` 区分大小写，sync 用大写名查不到主表行，② 兜底在此变体下不会被触发（断言恒绿），
        //   所以它不用「Q2② 兜底」前缀、不参与 M-N 的 mustPass；② 的行为级证明只来自「派生名 = 主表名」变体。
        c.check(`${v.explicit ? 'Q2① 大小写变体（非 ② 证明）' : 'Q2② 兜底'} ${v.tag}：主表 companion_of 仍为空（不是自身 id）`, r.companion_of == null, String(r.companion_of));
      },
    });
  }

  // 无变化 PUT 不改同名独立行归属。
  {
    const name = fx.nextName('c7noop'); let otherId;
    const cfg0 = { version: 1, dwdConfig: { changeTracking: { enabled: true, changeTableName: name } } };
    await mk('companion 无变化 PUT：同名独立行 companion_of 仍为空', {
      layer: 'DWD', cls: 'B', expectDelta: 0, expectStatus: 200,
      model: { dim_config: cfg0 },
      prep: async () => { otherId = await fx.model({ layer: 'DWD', table_name: name, config_mode: 'standard' }); },
      act: async (c, id) => { const res = await put(c, id, { dim_config: cfg0 }); await settle(500); return res; },
      verify: async (c, id, res) => {
        const o = await c.row(otherId);
        c.check('companion 无变化 PUT：响应 noChange，同名行 companion_of 仍为空、config_mode 未变', res.json && res.json.noChange === true && o.companion_of == null && o.config_mode === 'standard', JSON.stringify({ res: res.json, companion_of: o.companion_of, config_mode: o.config_mode }));
      },
    });
  }
  // 保存接口继续拒绝更名，现有两个可能派生名上的独立行均不写。
  for (const suffix of ['old', 'new']) {
    const base = fx.nextName('c7rename');
    const oldName = base + '_old_df';
    const newName = base + '_new_df';
    let target;
    await mk('companion 改主表名拒绝（' + suffix + ' 独立候选）', {
      layer: 'DWD', cls: 'B', expectDelta: 0, expectStatus: 400,
      model: { table_name: oldName, dim_config: { version: 1, dwdConfig: { changeTracking: { enabled: false } } } },
      prep: async () => { target = await fx.model({ layer: 'DWD', table_name: base + '_' + suffix + '_change_di', config_mode: 'standard' }); },
      act: (c, id) => saveCompanion(c, id, { table_name: newName, dim_config: { version: 2, dwdConfig: { changeTracking: { enabled: true } } } }),
      verify: async (c, id, res) => {
        const child = await c.row(target);
        c.check('companion 改主表名被拒且候选行未改归属', res.json?.code === 'MC_SAVE_CONFIG_INVALID' && (await c.row(id)).table_name === oldName && child.companion_of == null && child.config_mode === 'standard', JSON.stringify(res.json));
      },
    });
  }

  // §1.6 软删除（B）/ 恢复（A，夹具里预先是已删除态）
  await mk('DELETE 软删除模型', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    act: (c, id) => call(c, 'DELETE', `/api/models/${id}`, { force: true, reason: 'mc' }),
    verify: async (c, id) => c.check('软删除：is_deleted 确已置 1', (await c.row(id)).is_deleted === 1),
  });
  await mk('POST restore 恢复软删除模型', {
    cls: 'A', expectDelta: 1, expectStatus: 200,
    model: { is_deleted: 1, deleted_at: '2026-01-01 00:00:00' },
    act: (c, id) => call(c, 'POST', `/api/models/${id}/restore`),
    verify: async (c, id) => c.check('restore：is_deleted 确已置 0', (await c.row(id)).is_deleted === 0),
    covers: ['a3d9eaccd718'], evidence: async (c, before, after) => before.is_deleted === 1 && after.is_deleted === 0,   // 恢复软删除模型的 UPDATE（routes/model-center/lifecycle.js 的 restoreModelTx，#121 C1b2 起）：is_deleted 1 → 0
  });

  // §1.7 删伴生表（#121 C1b2：目标是伴生表 → 409 COMPANION_MANAGED_BY_PARENT，零写入，主表 dim_config 与 config_rev 不变）。
  //   原用例是「删伴生表回写主表 changeTracking.enabled = false 并增版」（A 类写点 964a6ce5f613；enabled 为假时 B 类不变）——该写点随删除入锁一并删除（方案 §3.0.1 删除一行 / D19：伴生表完全从属主表，不能单独删除），
  //   用例的意图（「删伴生表这个动作对主表 config_rev 的影响」）改成「伴生目标 409，主表 dim_config 与 config_rev 都不动、窗口内 data_models 写语句 = 0」，enabled 真假两个夹具都保留；不静默删用例。
  for (const enabled of [true, false]) {
    let companionId;
    await mk(`DELETE 伴生表 409 零写入（主表 changeTracking.enabled=${enabled}；原「回写主表并增版」写点已删除）`, {
      cls: 'B', layer: 'DWD', expectDelta: 0, async: true, expectStatus: 409,
      model: { dim_config: { version: 1, dwdConfig: { changeTracking: { enabled, changeTableName: 'mc_comp_chg' } } } },
      prep: async (id) => { companionId = await fx.model({ layer: 'DWD', config_mode: 'companion', companion_of: id, status: 'DEVELOPING' }); },
      act: async (c) => {
        const s0 = c.traceLastSeq();
        const res = await call(c, 'DELETE', `/api/models/${companionId}`, { force: true, reason: 'mc' });
        await settle(500);
        const writes = c.traceRecords().filter(r => r.seq > s0);
        c.check(`删伴生表 409（enabled=${enabled}）：请求窗口内 data_models 写语句 = 0（零写入；「回写主表」写点已删）`, writes.length === 0, JSON.stringify(writes.map(r => r.sql.slice(0, 100))));
        return res;
      },
      verify: async (c, id, res) => {
        const row = await c.row(id);
        const cfg = JSON.parse(row.dim_config);
        const comp = await c.row(companionId);
        c.check(`删伴生表 409（enabled=${enabled}）：响应 code = COMPANION_MANAGED_BY_PARENT 且 message 可读`, res.json && res.json.code === 'COMPANION_MANAGED_BY_PARENT' && typeof res.json.message === 'string' && res.json.message.includes('变更追踪表') && res.json.message === res.json.error, JSON.stringify(res.json));
        c.check(`删伴生表 409（enabled=${enabled}）：主表 changeTracking.enabled 保持 ${enabled}（不再回写为 false）、伴生行未被软删除`, cfg.dwdConfig.changeTracking.enabled === enabled && comp.is_deleted === 0, JSON.stringify({ cfg, is_deleted: comp.is_deleted }));
      },
    });
  }
  // §1.8 实现对象（#77 C2b-1，方案 v0.9 §4.1.1 A 表末两行 + §4.3）：挂接 / 解挂（关系集合变化）与已挂接对象的登记源码变化递增；
  //   这两处递增都由 impl-objects 模块在其互斥锁内的事务里调 bumpConfigRev（助手单语句，目标「写点」是 model_impl_* 表而非 data_models，
  //   所以没有契约 hash、不进 a-class-coverage.json）；归因判据 = 窗口内恰好 expectDelta 条助手递增语句且绑定参数含受影响模型 id（expectKind: 'helper'）。
  //   夹具里的对象 / 关系行直接写表（服务停止期间）；PROC 的 db_connection_id 留 NULL（源码端点不校验连接，连接校验由 verify-model-impl-objects.js 覆盖）。
  const sha = (t) => require('node:crypto').createHash('sha256').update(Buffer.from(t, 'utf8')).digest('hex');   // 手写期望，不引用被测模块
  const implObj = async (type, o) => (await w.run(
    `INSERT INTO model_impl_objects (obj_type, db_connection_id, schema_name, obj_name, summary, reg_source, reg_hash, hash_algo, is_deleted, created_at, updated_at, created_by, updated_by)
     VALUES (?, NULL, NULL, ?, NULL, ?, ?, ?, 0, datetime('now','localtime'), datetime('now','localtime'), 'mc_fx', 'mc_fx')`,
    [type, fx.nextName('impl'), (o && o.src) || null, (o && o.src) ? sha(o.src) : null, (o && o.src) ? ((o && o.algo) || 'norm_v1') : null])).lastID;
  const implLink = (mid, oid, role, sortNo) => w.run(
    `INSERT INTO model_impl_links (model_id, object_id, role, sort_no, created_at, created_by) VALUES (?, ?, ?, ?, datetime('now','localtime'), 'mc_fx')`, [mid, oid, role || 'r', sortNo || 0]);
  const linksOf = (c, mid) => c.rd.all('SELECT object_id, role, sort_no FROM model_impl_links WHERE model_id = ? ORDER BY object_id', [mid]);
  const putLinks = (c, id, links) => call(c, 'PUT', `/api/models/${id}/impl-links`, { links });
  const putSource = (c, oid, text) => call(c, 'PUT', `/api/model-impl-objects/${oid}/source`, { reg_source: text });
  let implO = {};
  await mk('impl-links 挂接集合变化（新增一条关系）', {
    cls: 'A', expectDelta: 1, expectKind: 'helper', expectStatus: 200,
    prep: async (id) => { implO.add = await implObj('FDL_TASK'); implO.addId = id; },
    act: (c, id) => putLinks(c, id, [{ object_id: implO.add, role: '主流程', sort_no: 1 }]),
    verify: async (c, id) => { const l = await linksOf(c, id); c.check('impl-links 新增：关系行确已写库（role / sort_no 正确）', l.length === 1 && l[0].object_id === implO.add && l[0].role === '主流程' && l[0].sort_no === 1, JSON.stringify(l)); },
  });
  await mk('impl-links 解挂（对已有关系整组替换为空）', {
    cls: 'A', expectDelta: 1, expectKind: 'helper', expectStatus: 200,
    prep: async (id) => { const o = await implObj('FDL_TASK'); await implLink(id, o, '旧职责', 0); },
    act: (c, id) => putLinks(c, id, []),
    verify: async (c, id) => { const l = await linksOf(c, id); c.check('impl-links 解挂：关系行已清空', l.length === 0, JSON.stringify(l)); },
  });
  await mk('impl-links 只改 role / sort_no（object_id 集合不变）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.keep = await implObj('FDL_TASK'); await implLink(id, implO.keep, '旧职责', 0); },
    act: (c, id) => putLinks(c, id, [{ object_id: implO.keep, role: '新职责', sort_no: 7 }]),
    verify: async (c, id) => { const l = await linksOf(c, id); c.check('impl-links 只改 role / sort_no：新值确已写库，集合仍是原对象', l.length === 1 && l[0].object_id === implO.keep && l[0].role === '新职责' && l[0].sort_no === 7, JSON.stringify(l)); },
  });
  await mk('impl-links 挂接同集合重放（内容也相同）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.same = await implObj('FDL_TASK'); await implLink(id, implO.same, '职责', 3); },
    act: (c, id) => putLinks(c, id, [{ object_id: implO.same, role: '职责', sort_no: 3 }]),
    verify: async (c, id) => { const l = await linksOf(c, id); c.check('impl-links 同集合重放：关系行原样保留', l.length === 1 && l[0].object_id === implO.same && l[0].role === '职责' && l[0].sort_no === 3, JSON.stringify(l)); },
  });
  await mk('impl-source 登记源码（首次登记，旧值为空）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.first = await implObj('PROC'); await implLink(id, implO.first, '主过程', 0); },
    act: (c) => putSource(c, implO.first, 'abc'),
    verify: async (c) => { const o = await c.rd.get('SELECT reg_source, reg_hash, hash_algo FROM model_impl_objects WHERE id = ?', [implO.first]); c.check('impl-source 首次登记：源码与 reg_hash（sha256("abc")）确已写库', o.reg_source === 'abc' && o.reg_hash === 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' && o.hash_algo === 'norm_v1', JSON.stringify(o)); },
  });
  await mk('impl-source 源码变化（非空 → 另一非空）：每个挂接模型各 +1，已软删除模型不递增', {
    cls: 'A', expectDelta: 1, expectKind: 'helper', expectStatus: 200,
    prep: async (id) => {
      implO.chg = await implObj('PROC', { src: 'v1' });
      await implLink(id, implO.chg, '主过程', 0);
      implO.chgM2 = await fx.model({ layer: 'ODS' });          // 第二个挂接模型（不另造验收记录，只看 config_rev）
      implO.chgDel = await fx.model({ layer: 'ODS', is_deleted: 1, deleted_at: '2026-01-01 00:00:00' });   // 已软删除的挂接模型（历史脏关系，不应被递增）
      await implLink(implO.chgM2, implO.chg, '备用过程', 0);
      await implLink(implO.chgDel, implO.chg, '历史', 0);
    },
    act: (c) => putSource(c, implO.chg, 'v2'),
    verify: async (c) => {
      c.check('impl-source 源码变化：第二个挂接模型 config_rev 恰好 1 → 2', (await c.rev(implO.chgM2)) === 2, `rev=${await c.rev(implO.chgM2)}`);
      c.check('impl-source 源码变化：已软删除的挂接模型 config_rev 不变（仍为 1）', (await c.rev(implO.chgDel)) === 1, `rev=${await c.rev(implO.chgDel)}`);
      const o = await c.rd.get('SELECT reg_source, reg_hash FROM model_impl_objects WHERE id = ?', [implO.chg]);
      c.check('impl-source 源码变化：新源码与新 reg_hash（sha256("v2")）确已写库', o.reg_source === 'v2' && o.reg_hash === sha('v2'), JSON.stringify(o));
    },
  });
  await mk('impl-source 源码相同重放（旧值非空且哈希相同）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.rep = await implObj('PROC', { src: 'same' }); await implLink(id, implO.rep, '主过程', 0); },
    act: (c) => putSource(c, implO.rep, 'same'),
    verify: async (c) => { const o = await c.rd.get('SELECT reg_hash FROM model_impl_objects WHERE id = ?', [implO.rep]); c.check('impl-source 相同重放：reg_hash 不变', o.reg_hash === sha('same'), JSON.stringify(o)); },
  });
  // §1.8b #77 C2b-2：reg_hash 改走 norm_v1（规范化后求哈希），比较口径同步；启动重算不算源码变化
  const implLogCount = (c, id) => c.rd.get("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ? AND change_type = 'impl_object'", [id]);
  await mk('impl-source norm_v1：只改空白 / 换行风格 / 对象头大小写的重登记（规范化后哈希相同）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.ws = await implObj('PROC', { src: 'CREATE PROCEDURE p\nAS\nSELECT 1;' }); await implLink(id, implO.ws, '主过程', 0); },
    act: (c) => putSource(c, implO.ws, 'create  or  alter  procedure p  \r\nAS \r\nSELECT 1;\r\n\r\n'),
    verify: async (c, id) => {
      const o = await c.rd.get('SELECT reg_source, reg_hash, hash_algo FROM model_impl_objects WHERE id = ?', [implO.ws]);
      c.check('impl-source norm_v1 重登记：reg_hash 仍是规范化文本的 SHA-256（手写文本现算），hash_algo = norm_v1，源码原文确已更新为新提交（含 CRLF）', o.reg_hash === sha('CREATE PROCEDURE p\nAS\nSELECT 1;') && o.hash_algo === 'norm_v1' && o.reg_source.includes('\r\n'), JSON.stringify(o));
      c.check('impl-source norm_v1 重登记：config_rev 仍为 1、没有 impl_object 变更日志', (await c.rev(id)) === 1 && (await implLogCount(c, id)).n === 0, `rev=${await c.rev(id)}`);
    },
  });
  await mk('impl-source norm_v1：正文改变（同时带换行 / 大小写噪声）⇒ 挂接模型 +1', {
    cls: 'A', expectDelta: 1, expectKind: 'helper', expectStatus: 200,
    prep: async (id) => { implO.bodyChg = await implObj('PROC', { src: 'CREATE PROCEDURE p\nAS\nSELECT 1;' }); await implLink(id, implO.bodyChg, '主过程', 0); },
    act: (c) => putSource(c, implO.bodyChg, 'create or alter procedure p\r\nAS\r\nSELECT 2;'),
    verify: async (c, id) => {
      const o = await c.rd.get('SELECT reg_hash FROM model_impl_objects WHERE id = ?', [implO.bodyChg]);
      c.check('impl-source norm_v1 正文改变：新 reg_hash = 规范化后新正文的 SHA-256，config_rev 恰 1 → 2，写 1 条 impl_object 日志', o.reg_hash === sha('CREATE PROCEDURE p\nAS\nSELECT 2;') && (await c.rev(id)) === 2 && (await implLogCount(c, id)).n === 1, `${JSON.stringify(o)} rev=${await c.rev(id)}`);
    },
  });
  await mk('impl-object norm_v1 启动重算（夹具里是 raw_v0 行，服务启动时幂等重算）：config_rev 与变更日志都不变', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => {
      const raw = 'create or alter proc p\r\nAS  \r\nSELECT 1;\r\n';
      implO.rc = await implObj('PROC', { src: raw, algo: 'raw_v0' });
      await w.run("UPDATE model_impl_objects SET doc_path = 'sql/p.sql', doc_hash = ? WHERE id = ?", [sha('doc-raw'), implO.rc]);
      await implLink(id, implO.rc, '主过程', 0);
    },
    act: (c, id) => c.api('GET', `/api/model-impl-objects/${implO.rc}`, { token: c.admin.token }),
    verify: async (c, id) => {
      // L6：重算在服务启动序列里异步执行，先有界等待到 hash_algo = norm_v1 再断言（不靠固定延时）
      await waitFor(async () => ((await c.rd.get('SELECT hash_algo FROM model_impl_objects WHERE id = ?', [implO.rc])) || {}).hash_algo === 'norm_v1', 10000, 100);
      const o = await c.rd.get('SELECT reg_hash, hash_algo, doc_hash, doc_path FROM model_impl_objects WHERE id = ?', [implO.rc]);
      c.check('启动重算：raw_v0 行已按 norm_v1 重算 reg_hash（手写规范化文本现算）、hash_algo = norm_v1，旧算法 doc_hash 置空（原文不落库无从重算）、doc_path 保留', o.reg_hash === sha('CREATE PROC p\nAS\nSELECT 1;') && o.hash_algo === 'norm_v1' && o.doc_hash === null && o.doc_path === 'sql/p.sql', JSON.stringify(o));
      c.check('启动重算：该模型 config_rev 仍为夹具初值 1、没有任何 impl_object 变更日志（重算不递增、不留痕）', (await c.rev(id)) === 1 && (await implLogCount(c, id)).n === 0, `rev=${await c.rev(id)}`);
    },
  });
  await mk('impl-doc 文档上报（不递增）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.doc = await implObj('PROC', { src: 'v1' }); await implLink(id, implO.doc, '主过程', 0); },
    act: (c) => call(c, 'PUT', `/api/model-impl-objects/${implO.doc}/doc`, { doc_path: 'sql/procs/usp_x.sql', doc_source: 'doc-text' }),
    verify: async (c) => { const o = await c.rd.get('SELECT doc_path, doc_hash, doc_reported_at, reg_hash FROM model_impl_objects WHERE id = ?', [implO.doc]); c.check('impl-doc 上报：doc_path / doc_hash 确已写库，登记源码哈希不变', o.doc_path === 'sql/procs/usp_x.sql' && o.doc_hash === sha('doc-text') && !!o.doc_reported_at && o.reg_hash === sha('v1'), JSON.stringify(o)); },
  });
  await mk('impl-object 对象软删除：对原挂接模型 +1，关系同事务删除', {
    cls: 'A', expectDelta: 1, expectKind: 'helper', expectStatus: 200,
    prep: async (id) => { implO.del = await implObj('FDL_TASK'); await implLink(id, implO.del, '待删', 0); },
    act: (c) => call(c, 'DELETE', `/api/model-impl-objects/${implO.del}`),
    verify: async (c, id) => {
      const o = await c.rd.get('SELECT is_deleted FROM model_impl_objects WHERE id = ?', [implO.del]);
      c.check('impl-object 对象软删除：is_deleted = 1，关系行全部删除', o.is_deleted === 1 && (await linksOf(c, id)).length === 0, JSON.stringify(o));
    },
  });
  await mk('impl-object 模型软删除只删关系（对象保留且变为未归属）', {
    cls: 'B', expectDelta: 0, expectStatus: 200,
    prep: async (id) => { implO.own = await implObj('FDL_TASK'); await implLink(id, implO.own, '唯一挂接', 0); },
    act: (c, id) => call(c, 'DELETE', `/api/models/${id}`, { force: true, reason: 'mc' }),
    verify: async (c, id) => {
      const o = await c.rd.get('SELECT is_deleted FROM model_impl_objects WHERE id = ?', [implO.own]);
      c.check('impl-object 模型软删除：该模型的关系行已删除，对象本身保留（is_deleted = 0）', (await linksOf(c, id)).length === 0 && o.is_deleted === 0, JSON.stringify(o));
      const un = await c.api('GET', '/api/model-impl-objects?unowned=1', { token: c.admin.token });
      c.check('impl-object 模型软删除后：GET /api/model-impl-objects?unowned=1 能看到该对象', un.status === 200 && Array.isArray(un.json) && un.json.some((x) => x.id === implO.own), JSON.stringify(un.json && un.json.length));
    },
  });
  return cases;
}

// ───────── A 类写点的「归因判据」（写点级运行时归因，codex 22-R2 H）─────────
// 被测服务内的 SQL 追踪器（sql-trace.js）记录窗口内实际执行的 data_models 写语句；每个契约 entry 的判据如下（先剥掉 SQL 注释再判）。
//   form = inline：递增并入写目标的同一条 UPDATE（config_rev = config_rev + ?，绑定的递增参数必须为 1），且这条语句本身必须写目标独有列；
//   窗口 = 请求前后追踪日志序号之间；窗口内「递增语句」（递增量为 1 的 config_rev 自增，不论 inline / 助手 / 字面量）必须恰好 1 条（A 类）或 0 条（B 类）。
//   两层防线分工（预筛 LOW-1）：sameStmt 只看「同句出现目标列赋值」，同列自赋值（如 dim_config = dim_config）这类刻意拆句写法本层不拦；
//   这类改写必然改变登记过的规范化 SQL 哈希，由静态守卫 verify-model-write-classification.js 的登记表双向相等硬门判红（预筛实测 D2：守卫报 UNREGISTERED + REGISTRY_STALE）。
const ATTRIBUTION = {
  '1dec81c2f95e': { route: 'tag:save-version-output（POST save-version）', form: 'inline', sameStmt: [/\bdim_config\s*=/, /\bods_config\s*=/, /\bconfig_mode\s*=/], notStmt: [], criterion: '保存产出的同一条 UPDATE 写配置、状态并递增 config_rev（绑定1）' },
  'a3d9eaccd718': { route: 'tag:model-restore（POST /api/models/:id/restore，lifecycle.js 的 restoreModelTx）', form: 'inline', sameStmt: [/\bis_deleted\s*=\s*0/], notStmt: [], criterion: '同一条 UPDATE 含 is_deleted = 0 且 config_rev = config_rev + ?（绑定 1）' },
};
/** 把窗口里的每条追踪记录分类：inline（config_rev = config_rev + ?）/ helper（助手单语句）/ literal（其他字面量自增）/ 无递增 */
function classifyWindow(win) {
  return win.map((r) => {
    const s = stripSql(r.sql);
    const m = String(s).match(/config_rev\s*=\s*config_rev\s*\+\s*(\?|\d+)/i);   // [#106 S4b2b] 原 .exec(s)：非全局正则的 match 结果同形；SELF_ISOLATED 文件里 .exec( 一律不许
    let kind = null, amount = null;
    if (m) {
      if (m[1] === '?') { kind = 'inline'; amount = Number(r.params[(s.slice(0, m.index).match(/\?/g) || []).length]); }
      else { amount = Number(m[1]); kind = /^UPDATE data_models SET config_rev = config_rev \+ 1 WHERE id IN \(\?(,\?)*\)$/i.test(s) ? 'helper' : 'literal'; }
    }
    return { r, s, kind, amount };
  });
}
function attributeWindow(c0, win, id, check) {
  const cl = classifyWindow(win);
  const incs = cl.filter(x => x.kind && x.amount === 1);
  const label = `${c0.cls === 'A' ? 'A' : 'B'}-归因 ${c0.name}`;
  const dump = JSON.stringify(cl.map(x => ({ seq: x.r.seq, kind: x.kind, amount: x.amount, sql: x.s.slice(0, 140), params: x.r.params.slice(-3) })));
  check(`${label}：窗口内（${win.length} 条 data_models 写语句）恰好 ${c0.expectDelta} 条递增语句（config_rev 自增量 1）`, incs.length === c0.expectDelta, `实际 ${incs.length} 条：${dump}`);
  if (c0.expectDelta !== 1 || incs.length !== 1) return;
  const inc = incs[0];
  check(`${label}：递增语句的绑定参数含本用例模型 id ${id}`, inc.r.params.some(p => Number(p) === id), dump);
  if (c0.expectKind) check(`${label}：递增语句形态为 ${c0.expectKind}`, inc.kind === c0.expectKind, `递增语句 kind=${inc.kind}；窗口：${dump}`);
  for (const h of (c0.covers || [])) {
    const a = ATTRIBUTION[h];
    if (!a) { check(`${label}：契约 hash ${h} 有归因判据`, false, `ATTRIBUTION 里没有 ${h}`); continue; }
    const cols = [...a.sameStmt, ...(c0.attrCol ? [c0.attrCol] : [])];
    check(`${label}：[${h}] 递增语句是 inline 形态且同句写目标独有列（${a.criterion}）`,
      inc.kind === 'inline' && cols.every(re => re.test(inc.s)) && !(a.notStmt || []).some(re => re.test(inc.s)), `递增语句 kind=${inc.kind}；窗口：${dump}`);
  }
}

async function runAccounting(ctx) {
  const { api, check, admin } = ctx;
  for (const c0 of ctx.accPlan) {
    const c = { ...ctx, check };
    const { name, id } = c0;
    const startIdx = ctx.results.length;
    const pre = await api('GET', `/api/models/${id}/validation-status`, { token: admin.token });
    check(`${name}：前置——当前版本 pass 记录下 state=pass`, pre.json && pre.json.state === 'pass' && pre.json.gatePass === true, JSON.stringify(pre.json));
    const rev0 = await ctx.rev(id);
    const beforeRow = (c0.covers && c0.covers.length) ? await ctx.row(id) : null;   // 覆盖用例：请求前读目标列旧值
    const seq0 = ctx.traceLastSeq();
    const actRes = await c0.act(c, id);
    if (c0.expectStatus !== undefined) check(`${name}：写入请求返回 ${c0.expectStatus}`, actRes && actRes.status === c0.expectStatus, JSON.stringify(actRes && (actRes.json || actRes.text)));
    let rev1;
    if (c0.expectDelta > 0) rev1 = await waitFor(async () => { const r = await ctx.rev(id); return r !== rev0 ? r : null; }) || await ctx.rev(id);
    else { await settle(c0.async ? 700 : 100); rev1 = await ctx.rev(id); }
    const seq1 = ctx.traceLastSeq();
    check(`${c0.cls === 'A' ? 'A-记账' : 'B-记账'} ${name}：config_rev 恰好 +${c0.expectDelta}`, rev1 - rev0 === c0.expectDelta, `before=${rev0} after=${rev1}`);
    attributeWindow(c0, ctx.traceRecords().filter(r => r.seq > seq0 && r.seq <= seq1), id, check);   // 写点级归因：窗口内递增语句恰好 expectDelta 条且来自契约声明的那条写点
    if (c0.verify) await c0.verify(c, id, actRes);
    const post = await api('GET', `/api/models/${id}/validation-status`, { token: admin.token });
    const passing = post.json && ['pass', 'warn'].includes(post.json.state);
    // A 类写入后：当前版本已无候选、存在更早版本的 pass 记录 ⇒ 状态必须正好是 stale（不是 none / fail 之类的别的「不通过」）
    if (c0.expectDelta > 0) check(`A-性质 ${name}：写入后 state === 'stale'（不再是 pass / warn）`, post.json && !passing && post.json.state === 'stale' && post.json.gatePass === false, JSON.stringify(post.json));
    else check(`B-性质 ${name}：写入后 state 仍是 pass`, post.json && post.json.state === 'pass' && post.json.gatePass === true, JSON.stringify(post.json));
    // 列表接口同一模型那一行的 acceptance.state 必须与上面一致（A → 'stale'、B → 'pass'；期望手写）；已软删除的模型不在列表里，跳过
    const after = await ctx.row(id);
    if (after && after.is_deleted !== 1) {
      const list = await api('GET', `/api/models?keyword=${encodeURIComponent(after.table_name)}`, { token: admin.token });
      const row = Array.isArray(list.json) ? list.json.find(x => x.id === id) : null;
      const want = c0.expectDelta > 0 ? 'stale' : 'pass';
      check(`${c0.cls === 'A' ? 'A' : 'B'}-性质（列表）${name}：GET /api/models 该行 acceptance.state === '${want}'`, row && row.acceptance && row.acceptance.state === want, JSON.stringify(row ? row.acceptance : { status: list.status, rows: Array.isArray(list.json) ? list.json.length : typeof list.json }));
    }
    // A 类覆盖登记：该用例声明覆盖某些写点（covers），只有「本用例的全部断言都通过」且「config_rev 恰好 +1」且「证据断言成立（那条 SQL 确实执行了）」才算覆盖
    if (c0.covers && c0.covers.length) {
      const failedHere = ctx.results.slice(startIdx).some(r => !r.ok);
      let ev = false;
      try { ev = !!(await c0.evidence(c, beforeRow, after)); } catch (_) { ev = false; }
      const ok = !failedHere && c0.expectDelta === 1 && rev1 - rev0 === 1 && ev;
      for (const h of c0.covers) { if (!ctx.coverage.has(h)) ctx.coverage.set(h, []); ctx.coverage.get(h).push({ name, ok }); }
    }
  }
}

// #77 C2a：注册 / 批量导入入口接收 impl_note 与 design_notes 并落库（INSERT 路径，不属于「已有模型 + 验收记录」的 mk 用例形态，单独执行）
async function runImplNoteEntry(ctx) {
  const { api, check, admin } = ctx;
  const nm = (tag) => `mc_c2a_${tag}_${Date.now().toString(36)}`;
  const regName = nm('reg');
  const reg = await api('POST', '/api/models', { token: admin.token, body: { layer: 'ODS', table_name: regName, table_comment: '注册用例', domain: 'MCDOM', tech_owner: 'mc_tech', biz_owner: 'mc_biz', update_cycle: 'di', impl_note: '注册时的实现说明', design_notes: '注册时的设计说明' } });
  check('C2a 注册：POST /api/models 返回 200 并给出 id', reg.status === 200 && reg.json && Number.isInteger(reg.json.id), JSON.stringify(reg.json || reg.text));
  const regRow = reg.json && reg.json.id ? await ctx.row(reg.json.id) : null;
  check('C2a 注册：impl_note 与 design_notes 确已落库', regRow && regRow.impl_note === '注册时的实现说明' && regRow.design_notes === '注册时的设计说明', JSON.stringify(regRow && [regRow.impl_note, regRow.design_notes]));
  const regName2 = nm('reg2');
  const reg2 = await api('POST', '/api/models', { token: admin.token, body: { layer: 'ODS', table_name: regName2, table_comment: '注册用例（不带实现说明）', domain: 'MCDOM', tech_owner: 'mc_tech', biz_owner: 'mc_biz', update_cycle: 'di' } });
  const reg2Row = reg2.json && reg2.json.id ? await ctx.row(reg2.json.id) : null;
  check('C2a 注册：不带 impl_note 时落库为 NULL（不是字符串 "undefined"）', reg2.status === 200 && reg2Row && reg2Row.impl_note === null, JSON.stringify(reg2Row && reg2Row.impl_note));
  const bn1 = nm('b1'); const bn2 = nm('b2');
  const bat = await api('POST', '/api/models/batch', { token: admin.token, body: [
    { layer: 'ods', table_name: bn1, table_comment: '批量一', impl_note: '批量实现说明', design_notes: '批量设计说明' },
    { layer: 'ods', table_name: bn2, table_comment: '批量二' },
  ] });
  check('C2a 批量导入：POST /api/models/batch 成功 2 条', bat.status === 200 && bat.json && bat.json.success === 2 && bat.json.failed === 0, JSON.stringify(bat.json || bat.text));
  const bRow1 = await ctx.rd.get('SELECT impl_note, design_notes FROM data_models WHERE table_name = ?', [bn1]);
  const bRow2 = await ctx.rd.get('SELECT impl_note, design_notes FROM data_models WHERE table_name = ?', [bn2]);
  check('C2a 批量导入：带 impl_note / design_notes 的行确已落库', bRow1 && bRow1.impl_note === '批量实现说明' && bRow1.design_notes === '批量设计说明', JSON.stringify(bRow1));
  check('C2a 批量导入：不带的行两列均为 NULL', bRow2 && bRow2.impl_note === null && bRow2.design_notes === null, JSON.stringify(bRow2));
}

// #77 C2a 修复 F1：PUT /api/models/:id/comment-split 的负向 / 边界用例（成功路径在 planAccounting 的 mk 里）。
//   每个 409 / 403 / 400 / 404 用例都断言：整行逐列不变（含 updated_at、config_rev）、变更日志条数不变；期望值全部手写。
async function runCommentSplit(ctx) {
  const { api, check, admin, owner, rd } = ctx;
  const cs = ctx.accPlan && ctx.accPlan.cs;
  if (!cs) { check('comment-split：夹具计划存在', false, 'accPlan.cs 缺失'); return; }
  const put = (token, id, body) => api('PUT', `/api/models/${id}/comment-split`, { token, body });
  const rowJson = async (id) => JSON.stringify(await ctx.row(id));
  const logCount = async (id) => (await rd.get("SELECT COUNT(*) AS c FROM model_change_logs WHERE model_id = ?", [id])).c;
  const untouched = async (name, id, fn) => {
    const r0 = await rowJson(id), l0 = await logCount(id);
    const res = await fn();
    await settle(250);
    check(`${name}：整行逐列不变（含 updated_at / config_rev），变更日志条数不变`, (await rowJson(id)) === r0 && (await logCount(id)) === l0, `before=${r0} after=${await rowJson(id)}`);
    return res;
  };

  // 409：expected.table_comment 与现值不符
  let r = await untouched('comment-split expected.table_comment 不符', cs.mismatch, () => put(admin.token, cs.mismatch, { expected: { table_comment: '不是现值', impl_note: null }, set: { table_comment: '短', impl_note: '说明' } }));
  check('comment-split expected.table_comment 不符 ⇒ 409 precondition_failed，current 带当前值', r.status === 409 && r.json && r.json.error === 'precondition_failed' && r.json.current && r.json.current.table_comment === 'mc cs 旧注释' && r.json.current.impl_note === null, JSON.stringify(r.json || r.text));
  // 409：expected.impl_note 与现值不符（库里 NULL，期望 'x'）——NULL 安全比较
  r = await untouched('comment-split expected.impl_note 不符（库里 NULL）', cs.implMismatch, () => put(admin.token, cs.implMismatch, { expected: { table_comment: 'mc cs 注释B', impl_note: 'x' }, set: { table_comment: '短B', impl_note: null } }));
  check('comment-split expected.impl_note 不符 ⇒ 409', r.status === 409 && r.json && r.json.error === 'precondition_failed', JSON.stringify(r.json || r.text));
  // 403：非 admin（owner 为普通用户）
  r = await untouched('comment-split 非 admin', cs.nonAdmin, () => put(owner.token, cs.nonAdmin, { expected: { table_comment: 'mc cs 注释C', impl_note: null }, set: { table_comment: '短C', impl_note: null } }));
  check('comment-split 非 admin ⇒ 403（条件本来匹配也不写）', r.status === 403, JSON.stringify(r.json || r.text));
  // 无 token
  r = await api('PUT', `/api/models/${cs.nonAdmin}/comment-split`, { body: { expected: { table_comment: 'mc cs 注释C', impl_note: null }, set: { table_comment: '短C', impl_note: null } } });
  check('comment-split 无 token ⇒ 401 / 403（不写）', r.status === 401 || r.status === 403, `${r.status}`);
  // 409：已软删除模型（expected 与现值完全一致也不写）
  r = await untouched('comment-split 已删除模型', cs.deleted, () => put(admin.token, cs.deleted, { expected: { table_comment: 'mc cs 已删除模型注释', impl_note: null }, set: { table_comment: '短D', impl_note: null } }));
  check('comment-split 已删除模型 ⇒ 409，current.is_deleted = 1', r.status === 409 && r.json && r.json.current && r.json.current.is_deleted === 1, JSON.stringify(r.json || r.text));
  // 404 / 400
  r = await put(admin.token, 99999999, { expected: { table_comment: 'a', impl_note: null }, set: { table_comment: 'b', impl_note: null } });
  check('comment-split 不存在的模型 ⇒ 404', r.status === 404, `${r.status} ${JSON.stringify(r.json)}`);
  for (const [label, body] of [['缺 expected', { set: { table_comment: 'b', impl_note: null } }], ['缺 set', { expected: { table_comment: 'a', impl_note: null } }],
    ['expected 缺 impl_note', { expected: { table_comment: 'a' }, set: { table_comment: 'b', impl_note: null } }],
    ['set.table_comment 为空串', { expected: { table_comment: 'mc cs 注释B', impl_note: null }, set: { table_comment: '  ', impl_note: null } }],
    ['set.impl_note 类型不对', { expected: { table_comment: 'mc cs 注释B', impl_note: null }, set: { table_comment: 'b', impl_note: 5 } }],
    ['companion_of 不是正整数', { expected: { table_comment: 'mc cs 注释B', impl_note: null }, set: { table_comment: 'b', impl_note: null }, companion_of: 'x' }]]) {
    r = await untouched(`comment-split 请求体非法（${label}）`, cs.implMismatch, () => put(admin.token, cs.implMismatch, body));
    check(`comment-split 请求体非法（${label}）⇒ 400`, r.status === 400, `${r.status} ${JSON.stringify(r.json)}`);
  }
  // 伴生归属：companion_of 与实际不符 ⇒ 409，行不变；与实际相符 ⇒ 200，只改两列、config_rev 不变
  const compBody = (companionOf) => ({ expected: { table_comment: 'mc cs 父表注释 - 变更追踪', impl_note: null }, set: { table_comment: 'mc cs 短名 - 变更追踪', impl_note: null }, companion_of: companionOf });
  r = await untouched('comment-split 带 companion_of 不符', cs.comp, () => put(admin.token, cs.comp, compBody(cs.compOther)));
  check('comment-split 带 companion_of 不符（行实际挂在另一个父表）⇒ 409，current.companion_of = 实际父表', r.status === 409 && r.json && r.json.current && r.json.current.companion_of === cs.compParent, JSON.stringify(r.json || r.text));
  const compRev0 = await ctx.rev(cs.comp);
  const compBefore = await ctx.row(cs.comp);
  r = await put(admin.token, cs.comp, compBody(cs.compParent));
  await settle(250);
  const compAfter = await ctx.row(cs.comp);
  const compDiff = Object.keys(compBefore).filter(k => compBefore[k] !== compAfter[k]).sort();
  check('comment-split 带 companion_of 相符 ⇒ 200，只改 table_comment / updated_at 两列（impl_note 保持 NULL），companion_of 不变，config_rev 不变', r.status === 200 && JSON.stringify(compDiff) === JSON.stringify(['table_comment', 'updated_at']) && compAfter.table_comment === 'mc cs 短名 - 变更追踪' && compAfter.companion_of === cs.compParent && (await ctx.rev(cs.comp)) === compRev0, `${r.status} ${JSON.stringify(compDiff)}`);
  // S3：parent_only —— 对伴生行带 parent_only ⇒ 409（行不变）；对父行带 ⇒ 200；与 companion_of 同时给 ⇒ 400；非布尔 ⇒ 400
  r = await untouched('comment-split parent_only 作用在伴生行', cs.comp, () => put(admin.token, cs.comp, { expected: { table_comment: 'mc cs 短名 - 变更追踪', impl_note: null }, set: { table_comment: 'x - 变更追踪', impl_note: null }, parent_only: true }));
  check('S3 comment-split parent_only 作用在伴生行（companion_of 非 NULL）⇒ 409，current.companion_of = 实际父表', r.status === 409 && r.json && r.json.current && r.json.current.companion_of === cs.compParent, JSON.stringify(r.json || r.text));
  r = await untouched('comment-split parent_only 与 companion_of 同时给', cs.comp, () => put(admin.token, cs.comp, { expected: { table_comment: 'a', impl_note: null }, set: { table_comment: 'b', impl_note: null }, parent_only: true, companion_of: cs.compParent }));
  check('S3 comment-split parent_only 与 companion_of 同时给 ⇒ 400', r.status === 400, `${r.status} ${JSON.stringify(r.json)}`);
  r = await untouched('comment-split parent_only 非布尔', cs.parentOk, () => put(admin.token, cs.parentOk, { expected: { table_comment: 'mc cs 注释F', impl_note: null }, set: { table_comment: 'b', impl_note: null }, parent_only: 'yes' }));
  check('S3 comment-split parent_only 非布尔 ⇒ 400', r.status === 400, `${r.status} ${JSON.stringify(r.json)}`);
  const pRev0 = await ctx.rev(cs.parentOk);
  r = await put(admin.token, cs.parentOk, { expected: { table_comment: 'mc cs 注释F', impl_note: null }, set: { table_comment: 'mc cs 注释F（改）', impl_note: null }, parent_only: true });
  await settle(250);
  check('S3 comment-split parent_only 作用在父行 ⇒ 200，落库，config_rev 不变', r.status === 200 && (await ctx.row(cs.parentOk)).table_comment === 'mc cs 注释F（改）' && (await ctx.rev(cs.parentOk)) === pRev0, `${r.status} ${JSON.stringify(r.json)}`);
  // S4：expected 与 set 两列全等 ⇒ 200 noChange，不执行 UPDATE（整行含 updated_at 不变）、不写日志；窗口内无 data_models 写语句
  const nSeq0 = ctx.traceLastSeq();
  r = await untouched('comment-split expected 与 set 全等（空操作）', cs.noop, () => put(admin.token, cs.noop, { expected: { table_comment: 'mc cs 注释E', impl_note: '原实现说明' }, set: { table_comment: 'mc cs 注释E', impl_note: '原实现说明' } }));
  const nWin = ctx.traceRecords().filter(x => x.seq > nSeq0 && x.seq <= ctx.traceLastSeq());
  check('S4 comment-split 空操作 ⇒ 200 { noChange: true }，窗口内没有任何 data_models 写语句（不执行 UPDATE）', r.status === 200 && r.json && r.json.noChange === true && nWin.length === 0, `${r.status} ${JSON.stringify(r.json)} win=${nWin.length}`);
  // R4（codex 24-R）：空操作（expected 与 set 全等）也必须先过存在性 / 删除 / 归属 / 旧值校验，不能绕过条件检查
  const sameBody = (tc, impl, extra) => ({ expected: { table_comment: tc, impl_note: impl }, set: { table_comment: tc, impl_note: impl }, ...(extra || {}) });
  r = await put(admin.token, 99999999, sameBody('a', null));
  check('R4 comment-split 空操作 + 不存在的模型 ⇒ 404（不再提前返回 noChange）', r.status === 404 && !(r.json && r.json.noChange), `${r.status} ${JSON.stringify(r.json)}`);
  r = await untouched('R4 comment-split 空操作 + 已删除模型', cs.deleted, () => put(admin.token, cs.deleted, sameBody('mc cs 已删除模型注释', null)));
  check('R4 comment-split 空操作 + 已删除模型 ⇒ 409，current.is_deleted = 1，不返回 noChange', r.status === 409 && r.json && r.json.error === 'precondition_failed' && r.json.current && r.json.current.is_deleted === 1 && !r.json.noChange, JSON.stringify(r.json || r.text));
  r = await untouched('R4 comment-split 空操作 + companion_of 与实际不符', cs.comp, () => put(admin.token, cs.comp, sameBody('mc cs 短名 - 变更追踪', null, { companion_of: cs.compOther })));
  check('R4 comment-split 空操作 + companion_of 与实际不符 ⇒ 409，current.companion_of = 实际父表，不返回 noChange', r.status === 409 && r.json && r.json.current && r.json.current.companion_of === cs.compParent && !r.json.noChange, JSON.stringify(r.json || r.text));
  r = await untouched('R4 comment-split 空操作 + parent_only 作用在伴生行', cs.comp, () => put(admin.token, cs.comp, sameBody('mc cs 短名 - 变更追踪', null, { parent_only: true })));
  check('R4 comment-split 空操作 + parent_only 作用在伴生行 ⇒ 409，不返回 noChange', r.status === 409 && r.json && r.json.current && r.json.current.companion_of === cs.compParent && !r.json.noChange, JSON.stringify(r.json || r.text));
  r = await untouched('R4 comment-split 空操作 + 旧值与现值不符', cs.noop, () => put(admin.token, cs.noop, sameBody('不是现值的注释', null)));
  check('R4 comment-split 空操作但 expected 不是现值 ⇒ 409，current 带当前值，不返回 noChange', r.status === 409 && r.json && r.json.current && r.json.current.table_comment === 'mc cs 注释E' && !r.json.noChange, JSON.stringify(r.json || r.text));
  r = await untouched('R4 comment-split 空操作 + companion_of 与实际相符', cs.comp, () => put(admin.token, cs.comp, sameBody('mc cs 短名 - 变更追踪', null, { companion_of: cs.compParent })));
  check('R4 comment-split 空操作 + 条件全部满足（归属相符）⇒ 200 noChange（条件满足才返回 noChange）', r.status === 200 && r.json && r.json.noChange === true, JSON.stringify(r.json || r.text));
  // set.impl_note 空串 ⇒ 落库为 NULL（与 PUT 同口径）；expected 为现值
  r = await put(admin.token, cs.blankImpl, { expected: { table_comment: 'mc cs 注释D', impl_note: '待清空的实现说明' }, set: { table_comment: 'mc cs 注释D', impl_note: '' } });
  await settle(250);
  check('comment-split set.impl_note 空串 ⇒ 200，库里为 NULL', r.status === 200 && (await ctx.row(cs.blankImpl)).impl_note === null, `${r.status} ${JSON.stringify(r.json)}`);
  // 重放同一请求（expected 已不再是现值）⇒ 409：幂等 / 防重复覆盖
  const replay = await put(admin.token, cs.blankImpl, { expected: { table_comment: 'mc cs 注释D', impl_note: '待清空的实现说明' }, set: { table_comment: 'mc cs 注释D', impl_note: '' } });
  check('comment-split 重放同一请求 ⇒ 409（expected 已不是现值）', replay.status === 409, `${replay.status} ${JSON.stringify(replay.json)}`);

  // X1（codex 24-R2）：可选 expected_config_rev —— 版本不符 ⇒ 409（带当前 config_rev）、整行不变；相符 ⇒ 200 且 config_rev 仍不变（B 类）；缺省 ⇒ 行为不变；非整数 ⇒ 400；空操作也先过版本条件
  const revNow = await ctx.rev(cs.parentOk);
  const pBody = (extra) => ({ expected: { table_comment: 'mc cs 注释F（改）', impl_note: null }, set: { table_comment: 'mc cs 注释F（再改）', impl_note: null }, ...(extra || {}) });
  r = await untouched('X1 comment-split expected_config_rev 不符', cs.parentOk, () => put(admin.token, cs.parentOk, pBody({ parent_only: true, expected_config_rev: revNow + 1 })));
  check('X1 comment-split expected_config_rev 不符 ⇒ 409 precondition_failed，current.config_rev = 实际版本（其余条件本来都满足也不写）', r.status === 409 && r.json && r.json.error === 'precondition_failed' && r.json.current && r.json.current.config_rev === revNow, JSON.stringify(r.json || r.text));
  for (const [label, v] of [['字符串 "1"', '1'], ['小数 1.5', 1.5], ['null', null]]) {
    r = await untouched(`X1 comment-split expected_config_rev 非整数（${label}）`, cs.parentOk, () => put(admin.token, cs.parentOk, pBody({ expected_config_rev: v })));
    check(`X1 comment-split expected_config_rev 非整数（${label}）⇒ 400`, r.status === 400, `${r.status} ${JSON.stringify(r.json)}`);
  }
  const noopRev = await ctx.rev(cs.noop);
  r = await untouched('X1 comment-split 空操作 + expected_config_rev 不符', cs.noop, () => put(admin.token, cs.noop, sameBody('mc cs 注释E', '原实现说明', { expected_config_rev: noopRev + 5 })));
  check('X1 comment-split 空操作 + expected_config_rev 不符 ⇒ 409，不返回 noChange', r.status === 409 && r.json && r.json.error === 'precondition_failed' && !r.json.noChange, JSON.stringify(r.json || r.text));
  r = await put(admin.token, cs.noop, sameBody('mc cs 注释E', '原实现说明', { expected_config_rev: noopRev }));
  check('X1 comment-split 空操作 + expected_config_rev 相符 ⇒ 200 noChange', r.status === 200 && r.json && r.json.noChange === true, JSON.stringify(r.json || r.text));
  r = await put(admin.token, cs.parentOk, pBody({ parent_only: true, expected_config_rev: revNow }));
  await settle(250);
  check('X1 comment-split expected_config_rev 相符 ⇒ 200，落库，config_rev 仍不变（B 类）', r.status === 200 && (await ctx.row(cs.parentOk)).table_comment === 'mc cs 注释F（再改）' && (await ctx.rev(cs.parentOk)) === revNow, `${r.status} ${JSON.stringify(r.json)}`);
  r = await put(admin.token, cs.parentOk, { expected: { table_comment: 'mc cs 注释F（再改）', impl_note: null }, set: { table_comment: 'mc cs 注释F（三改）', impl_note: null }, parent_only: true });
  await settle(250);
  check('X1 comment-split 缺省 expected_config_rev ⇒ 行为不变（200，落库）', r.status === 200 && (await ctx.row(cs.parentOk)).table_comment === 'mc cs 注释F（三改）', `${r.status} ${JSON.stringify(r.json)}`);
  // X7（codex 24-R2）：expected / set 两列必须存在且为字符串或 null（缺失 / 类型不对 ⇒ 400，不靠 undefined 当 NULL 混过去）
  for (const [label, body] of [['expected 缺 table_comment', { expected: { impl_note: null }, set: { table_comment: 'b', impl_note: null } }],
    ['expected.table_comment 是数字', { expected: { table_comment: 5, impl_note: null }, set: { table_comment: 'b', impl_note: null } }],
    ['expected.impl_note 是对象', { expected: { table_comment: 'mc cs 注释B', impl_note: {} }, set: { table_comment: 'b', impl_note: null } }],
    ['set 缺 impl_note', { expected: { table_comment: 'mc cs 注释B', impl_note: null }, set: { table_comment: 'b' } }],
    ['expected 是数组', { expected: [], set: { table_comment: 'b', impl_note: null } }]]) {
    r = await untouched(`X7 comment-split 请求体非法（${label}）`, cs.implMismatch, () => put(admin.token, cs.implMismatch, body));
    check(`X7 comment-split 请求体非法（${label}）⇒ 400`, r.status === 400, `${r.status} ${JSON.stringify(r.json)}`);
  }
}

// A 类写点覆盖断言：契约文件（a-class-coverage.json，由主会话与守卫共用）的每一条都必须被至少一个「通过的」用例覆盖
const A_CLASS_COVERAGE_FILE = path.join(__dirname, 'fixtures', 'model-gate-contract', 'a-class-coverage.json');
function assertAClassCoverage(ctx, check) {
  let entries;
  try { entries = JSON.parse(fs.readFileSync(A_CLASS_COVERAGE_FILE, 'utf8')).entries; } catch (e) { check('A 类覆盖：契约文件可读', false, `${A_CLASS_COVERAGE_FILE}：${e.message}`); return []; }
  const table = [];
  for (const en of entries) {
    const hits = (ctx.coverage.get(en.hash) || []);
    const passed = hits.filter(h => h.ok).map(h => h.name);
    table.push({ hash: en.hash, route: en.route, passed, all: hits.map(h => `${h.name}${h.ok ? '' : '（未通过）'}`) });
    check(`A 类覆盖 ${en.route} ${en.hash}（${en.what}）：至少一个通过的用例让该条 SQL 执行且 config_rev 恰好 +1`, passed.length >= 1, `覆盖登记：${hits.length ? hits.map(h => h.name + (h.ok ? '' : '（未通过）')).join('；') : '（无用例声明覆盖）'}`);
  }
  // 反向：用例声明了契约文件里没有的 hash ⇒ 契约与套件不一致
  const known = new Set(entries.map(e => e.hash));
  for (const h of ctx.coverage.keys()) check(`A 类覆盖：用例声明的 hash ${h} 必须在契约文件里`, known.has(h), `契约文件没有 ${h}`);
  return table;
}

// 当前模型上线门禁不依赖任务。
async function planGates(env) {
  const { w, fx, owner } = env, cells = [];
  for (const layer of ['ODS', 'DIM', 'DWD']) for (const kind of ['pass', 'warn', 'warn-ack', 'fail', 'none', 'stale', 'before-package', 'missing-package']) {
    const modelId = await fx.model({ layer, status: 'DEVELOPING', config_mode: 'custom', tech_owner: owner.display_name, config_rev: kind === 'stale' ? 2 : 1 });
    let floor = 0, recId = null;
    if (!['none', 'missing-package'].includes(kind)) {
      const rid = recId = await fx.record(modelId, { phase: layer === 'ODS' ? null : 'all', rev: kind === 'stale' ? 1 : undefined, result: kind.startsWith('warn') ? 'warn' : kind === 'fail' ? 'fail' : 'pass' });
      if (kind === 'before-package') floor = rid;
    }
    if (kind !== 'missing-package') await require('./lib/mc-version-fixture').seedCurrentPackage(w.run, w.get, modelId, { floor });
    const code = { warn: 'MC_ACK_WARN_REQUIRED', fail: 'MC_ACCEPTANCE_REQUIRED', none: 'MC_ACCEPTANCE_REQUIRED', stale: 'MC_ACCEPTANCE_REQUIRED', 'before-package': 'ACCEPTANCE_BEFORE_PACKAGE', 'missing-package': 'PACKAGE_MISSING_OR_STALE' }[kind];
    cells.push({ modelId, layer, kind, rev: kind === 'stale' ? 2 : 1, code, want: code ? 409 : 200, recId });
  }
  return cells;
}
async function runGates(ctx) {
  for (const c of ctx.gatePlan) {
    const before = await ctx.row(c.modelId), n0 = (await ctx.rd.get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [c.modelId])).n;
    const r = await ctx.api('POST', '/api/models/' + c.modelId + '/go-online', { token: ctx.owner.token, body: { expected_config_rev: c.rev, ack_warn: c.kind === 'warn-ack', ...(c.kind === 'warn-ack' ? { ack_record_ids: [c.recId] } : {}) } });   // W1：需要确认时带所确认的记录集（单条 phase=all / 无 phase 的记录，三个编号恰为这一条）
    const label = '模型门禁 ' + c.layer + '/' + c.kind;
    ctx.check(label + '：状态码及拒绝原因', r.status === c.want && (!c.code || r.json?.code === c.code), JSON.stringify(r.json));
    const after = await ctx.row(c.modelId), n1 = (await ctx.rd.get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [c.modelId])).n;
    if (c.want === 200) ctx.check(label + '：实际上线 / 不增版 / 1条go_online历史', after.status === 'ONLINE' && after.online_rev === c.rev && after.online_package_id === after.current_package_id && after.config_rev === before.config_rev && n1 === n0 + 1, JSON.stringify(after));
    else ctx.check(label + '：整行 / 历史零写', JSON.stringify(after) === JSON.stringify(before) && n1 === n0, JSON.stringify(after));
    if (c.kind === 'stale') ctx.check(label + '：普通增版原因stale，不误报none或迁移提醒', r.json?.state === 'stale', JSON.stringify(r.json));
  }
}

// ───────── H2x（末次合并审 H2）：PUT /api/models/:id 的版本条件写（WHERE id = ? AND config_rev IS <读到旧行时的版本>）─────────
//   读旧行与最终 UPDATE 之间别的请求改了同一行时，本请求的 A 类判定与递增都基于过期旧行：UPDATE changes = 0 → 整请求不落库、不记日志，重读分流：行不存在 / 已删除 404，否则 409。
//   被测副本里（正式代码无钩子）按 table_comment 标记在「读旧行之后、UPDATE 之前」模拟另一个请求的写入：BUMP = 改 source_table 并把 config_rev +1；DEL = 软删除并把 config_rev +1（「删除同时递增」；真实软删除 server.js DELETE /api/models/:id 不递增 config_rev，纯软删时 UPDATE 照常命中、不走 404，与 main 同为既有行为，本批不改 SQL）。不用 sleep。
const H2X_409_TEXT = '该模型已被他人修改，请刷新后重试';   // 手写期望
async function planH2x(env) {
  const { fx } = env;
  const cfgA = { version: 1, fields: [{ name: 'a' }] };
  const out = {};
  for (const k of ['bumpNoDim', 'bumpDim', 'delNoDim', 'delDim', 'ctlNoDim', 'ctlDim']) {
    const dim = ['bumpDim', 'delDim', 'ctlDim'].includes(k);   // 复审 47C-MED：旧写法 /Dim$/ 对 bumpNoDim / delNoDim / ctlNoDim 也为真，六个用例全走带 dim_config 分支——显式集合
    out[k] = { dim, id: await fx.model(dim ? { layer: 'DIM', status: 'DEVELOPING', dim_config: cfgA } : { layer: 'ODS', status: 'DEVELOPING' }) };
  }
  return out;
}
async function runH2x(ctx) {
  const { api, rd, admin, check } = ctx;
  const p = ctx.h2xPlan;
  const put = (id, body) => api('PUT', `/api/models/${id}`, { token: admin.token, body });
  const row = (id) => rd.get('SELECT table_comment, source_system, source_table, config_rev, is_deleted, dim_config FROM data_models WHERE id = ?', [id]);
  const rowAll = (id) => rd.get('SELECT * FROM data_models WHERE id = ?', [id]);
  const logCount = async (id) => (await rd.get('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id = ?', [id])).n;
  // 预筛 F47 MED-1：请求体断言的期望取手写表，不能用 c.dim 自证（c.dim 正是被守护的分支选择——退回 /Dim$/ 时 c.dim 与请求体同步出错，断言恒真）
  const EXPECT_DIM = { bumpNoDim: false, bumpDim: true, delNoDim: false, delDim: true, ctlNoDim: false, ctlDim: true };
  const bodyFor = (c, comment) => (c.dim ? { table_comment: comment, source_system: 'SYS_A', dim_config: { version: 1, fields: [{ name: 'a' }] } } : { table_comment: comment });
  for (const [key, label] of [['bumpNoDim', '不带 dim_config 分支'], ['bumpDim', '带 dim_config 分支']]) {
    const c = p[key];
    const b0 = await row(c.id);
    const l0 = await logCount(c.id);
    const bodyB = bodyFor(c, 'INJECT_H2_BUMP');
    check(`H2x ${label}：请求体${EXPECT_DIM[key] ? '含' : '不含'} dim_config 键（用例确实走${EXPECT_DIM[key] ? '带' : '不带'} dim_config 的 UPDATE 分支；${key}）`, c.dim === EXPECT_DIM[key] && Object.prototype.hasOwnProperty.call(bodyB, 'dim_config') === EXPECT_DIM[key], JSON.stringify(Object.keys(bodyB)));
    const r = await put(c.id, bodyB);
    const a = await row(c.id);
    const l1 = await logCount(c.id);
    check(`H2x ${label}：读旧行之后他人改了同一行（版本 +1）→ 本请求 409「该模型已被他人修改…」`, r.status === 409 && r.json && r.json.error === H2X_409_TEXT, `${r.status} ${r.text.slice(0, 200)}`);
    check(`H2x ${label}：409 时本请求零落库——table_comment / source_system${c.dim ? ' / dim_config' : ''} 均未变，只剩他人的写入（source_table = src_injected、config_rev 恰好 +1，本请求没有再递增），也没写变更日志`,
      a.table_comment === b0.table_comment && a.source_system === b0.source_system && a.source_table === 'src_injected' && a.config_rev === b0.config_rev + 1 && (!c.dim || a.dim_config === b0.dim_config) && l1 === l0,
      `before=${JSON.stringify(b0)} after=${JSON.stringify(a)} logs ${l0}→${l1}`);
  }
  for (const [key, label] of [['delNoDim', '不带 dim_config 分支'], ['delDim', '带 dim_config 分支']]) {
    const c = p[key];
    const bodyD = bodyFor(c, 'INJECT_H2_DEL');
    check(`H2x ${label}：请求体${EXPECT_DIM[key] ? '含' : '不含'} dim_config 键（${key}）`, c.dim === EXPECT_DIM[key] && Object.prototype.hasOwnProperty.call(bodyD, 'dim_config') === EXPECT_DIM[key], JSON.stringify(Object.keys(bodyD)));
    const full0 = await rowAll(c.id);
    const dl0 = await logCount(c.id);
    const r = await put(c.id, bodyD);
    const a = await row(c.id);
    const full1 = await rowAll(c.id);
    const dl1 = await logCount(c.id);
    // 复审 47C-LOW：404 分流必须是「整请求零落库」——除注入的软删除（is_deleted 0→1）与注入带来的一次版本递增（config_rev +1）外，整行其余列（table_comment / dim_config / updated_at …）与变更日志条数全部不变
    const strip = (x) => { const y = Object.assign({}, x); delete y.is_deleted; delete y.config_rev; return JSON.stringify(y); };
    check(`H2x ${label}：409 时本请求零落库——整行除 is_deleted（0→1）与 config_rev（恰好 +1，注入带来的）外所有列不变（含 table_comment / source_system${c.dim ? ' / dim_config' : ''} / updated_at），变更日志条数不变`,
      !!full0 && !!full1 && full0.is_deleted === 0 && full1.is_deleted === 1 && full1.config_rev === full0.config_rev + 1 && strip(full1) === strip(full0) && dl1 === dl0,
      `before=${JSON.stringify(full0)} after=${JSON.stringify(full1)} logs ${dl0}→${dl1}`);
    check(`H2x ${label}：预检后他人删除并增版 → 409冲突，本请求零落库`, r.status === 409 && r.json && r.json.code === 'MC_INFO_CONFLICT' && a.is_deleted === 1 && a.source_system === full0.source_system, `${r.status} ${r.text.slice(0, 200)} ${JSON.stringify(a)}`);
  }
  for (const [key, label] of [['ctlNoDim', '不带 dim_config 分支'], ['ctlDim', '带 dim_config 分支']]) {
    const c = p[key];
    const b0 = await row(c.id);
    const bodyC = bodyFor(c, 'h2x 对照');
    check(`H2x 对照（${label}）：请求体${EXPECT_DIM[key] ? '含' : '不含'} dim_config 键（${key}）`, c.dim === EXPECT_DIM[key] && Object.prototype.hasOwnProperty.call(bodyC, 'dim_config') === EXPECT_DIM[key], JSON.stringify(Object.keys(bodyC)));
    const r = await put(c.id, bodyC);
    const a = await row(c.id);
    check(`H2x 对照（${label}）：无并发写入同样信息请求200，不增版，新值已写库`, r.status === 200 && a.table_comment === 'h2x 对照' && a.source_system === b0.source_system && a.config_rev === b0.config_rev, `${r.status} ${r.text.slice(0, 200)} ${JSON.stringify(a)}`);
  }
}

// ───────── comment-split SQL 层版本条件的静态覆盖（codex 68-M1）─────────
//   codex 67-M1 之后预检统一核对 expected_config_rev，运行时的「版本不符 ⇒ 409」用例都被预检先挡住，事务体里条件 UPDATE 的 `config_rev = ?` 条件单独被删时用例仍全绿。
//   SQL 层条件的运行时可达窗口：预检通过到 BEGIN 之间 config_rev 被别人改——C1d（PUT 入锁）之前只来自仍在锁外的写者（PUT / restore / 任务池旧路径），C1d 之后是纵深防御。
//   主会话口径：不为这个窗口在生产路径加测试钩子，运行时窗口用例不做，改用静态等价覆盖：读被测副本里 comment-split 的锁 fn（`mcLock('comment-split', true, async (pre) => {` 到 precheck 实参之前），断言
//   ① 条件 UPDATE 的 SQL 含 `AND (? IS NULL OR config_rev = ?)`；② 参数数组以 `revCond, revCond` 结尾，且 revCond 取自 body.expected_config_rev（`hasRevCond ? body.expected_config_rev : null`）。
//   变异 cs-rev-sql-only-off 只删 SQL 层条件（预检保留）→ 必须由 ① 判红。
function runCommentSplitStatic(ctx) {
  const { check, copyRoot } = ctx;
  const src = fs.readFileSync(path.join(copyRoot, 'server.js'), 'utf8').replace(/\r\n/g, '\n');
  const start = src.indexOf("mcLock('comment-split', true, async (pre) => {");
  const end = start >= 0 ? src.indexOf('\n        }, async () => {', start) : -1;
  const h = start >= 0 && end > start ? src.slice(start, end) : '';
  check('X1 comment-split SQL 层版本条件（静态）：前提——取到 comment-split 的锁 fn 源码', h.length > 500 && h.includes('const upd = await dbRunAsync(sql, params);'), `start=${start} end=${end} len=${h.length}`);
  check('X1 comment-split SQL 层版本条件（静态）：条件 UPDATE 的 SQL 含 `AND (? IS NULL OR config_rev = ?)`（与预检的版本核对各自独立生效）',
    /const sql = "UPDATE data_models SET [^"\n]*\bAND \(\? IS NULL OR config_rev = \?\)";/.test(h), h.split('\n').filter((l) => /const sql =/.test(l)).join('|').slice(0, 300));
  check('X1 comment-split SQL 层版本条件（静态）：参数数组以 revCond, revCond 结尾，且 revCond 取自 body.expected_config_rev',
    /const revCond = hasRevCond \? body\.expected_config_rev : null;/.test(h) && /const params = \[[^\]\n]*revCond, revCond\];/.test(h), h.split('\n').filter((l) => /revCond/.test(l)).join('|').slice(0, 300));
}

// C1f1：新的N1只调用go-online，夹具无任务。注入在副本onlineTx首写之前，正式代码无钩子。
async function planN1(env) {
  const cells = [], { fx, w, owner } = env;
  for (const layer of ['ODS', 'DIM', 'DWD']) for (const mark of ['REV', 'FAIL', 'INV', 'STATUS', 'DEL', 'COMP', 'LAYER', 'PACKAGE', 'CHILD', 'NONE']) {
    const modelId = await fx.model({ layer, status: 'DEVELOPING', config_mode: 'custom', tech_owner: owner.display_name, impl_note: 'PUBLISH_N1_' + mark });
    await require('./lib/mc-version-fixture').seedCurrentPackage(w.run, w.get, modelId);
    await fx.record(modelId, { phase: layer === 'ODS' ? null : 'all', result: 'pass' });
    cells.push({ modelId, mark, layer, want: mark === 'NONE' ? 200 : 409 });
  }
  return cells;
}
async function runN1(ctx) {
  for (const c of ctx.n1Plan) {
    const before = await ctx.row(c.modelId), l0 = (await ctx.rd.get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [c.modelId])).n;
    const r = await ctx.api('POST', '/api/models/' + c.modelId + '/go-online', { token: ctx.owner.token, body: { expected_config_rev: before.config_rev } });
    const after = await ctx.row(c.modelId), l1 = (await ctx.rd.get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [c.modelId])).n;
    const labels = { REV: '配置变更(REV)', FAIL: '新 fail 记录(FAIL)', INV: '记录被置失效(INV)', PACKAGE: '版本包(PACKAGE)', CHILD: '伴生集合(CHILD)', NONE: '无注入对照' };
    const label = 'N1模型上线 ' + (labels[c.mark] || '模型字段(' + c.mark + ')') + '/' + c.layer;
    ctx.check(label + '：首写冲突409 ACCEPTANCE_CHANGED或对照成功', r.status === c.want && (c.want === 200 || r.json?.code === 'ACCEPTANCE_CHANGED'), JSON.stringify(r.json));
    if (c.want === 409) {
      ctx.check(label + '：零上线状态 / 零主历史 / 版本包指针不动', after.status === (c.mark === 'STATUS' ? 'OFFLINE' : before.status) && after.online_rev === before.online_rev && after.online_package_id === before.online_package_id && after.current_package_id === before.current_package_id && l1 === l0, JSON.stringify(after));
      ctx.check(label + '：不误改配置版本', after.config_rev === before.config_rev + (c.mark === 'REV' ? 1 : 0), JSON.stringify(after));
    } else ctx.check(label + '：真实ONLINE / online_rev / 包 / 历史', after.status === 'ONLINE' && after.online_rev === before.config_rev && after.online_package_id === before.current_package_id && l1 === l0 + 1, JSON.stringify(after));
  }
}

// 时区自检只给出启动诊断，模型验收读接口在自检等待、偏差和失败时都可读。
async function planTimezoneProbe(fx) {
  const modelId = await fx.model({ layer: 'ODS', status: 'DEVELOPING' });
  await fx.record(modelId, { phase: null, result: 'pass', time: '2026-03-10 12:00:05' });
  return modelId;
}

async function readTimezoneAcceptance(ctx, label) {
  const r = await ctx.api('GET', `/api/models/${ctx.timezoneModel}/validation-status`, { token: ctx.admin.token });
  ctx.check(label, r.status === 200 && r.json?.state === 'pass' && r.json?.gatePass === true, JSON.stringify(r.json));
}

async function runTzr(ctx) {
  const { svc, check } = ctx;
  const readLog = () => fs.readFileSync(svc.inst.logPath, 'utf8');
  await readTimezoneAcceptance(ctx, 'N3 启动时区自检等待中，验收状态仍为 pass');
  fs.writeFileSync(ctx.holdFile, 'go');
  const ok = await waitFor(() => /时区一致性自检通过（第 3 次）/.test(readLog()), 15000, 100);
  check('N3 自检首两次失败、第三次成功：日志逐次可见', !!ok && /第 1 次失败/.test(readLog()) && /第 2 次失败/.test(readLog()), readLog().slice(-500));
}

async function runTz(ctx) {
  const readLog = () => fs.readFileSync(ctx.svc.inst.logPath, 'utf8');
  const name = ctx.tzBroken ? 'K4 自检SQL报错' : 'G1 TZ=UTC';
  await readTimezoneAcceptance(ctx, name + '：验收状态仍为 pass');
  if (ctx.tzBroken) {
    const failure = await waitFor(() => /时区一致性自检失败|省略时区自检失败标记/.test(readLog()), 11000, 100);
    const log = readLog();
    ctx.check('K4 自检SQL报错：耗尽后发布失败标记，不误报偏差', !!failure && /时区一致性自检失败/.test(log) && !/\[TZ-MISMATCH\]/.test(log), log.slice(-500));
  } else {
    const log = readLog();
    ctx.check('G1 TZ=UTC：偏差告警含 SQLite 与北京时间', /\[TZ-MISMATCH\].*SQLite datetime.*JS 北京时间=.*阈值 120 秒/.test(log), log.slice(-500));
  }
}

// ───────── §2b validation-status 的 state / gatePass 值断言（fail / none / partial / companion；期望手写）─────────
// gatePass 恒等于 state ∈ {pass, warn}：这四种不通过态的 gatePass 必须是布尔 false（不是缺键 / null / 0）
async function planStates(env) {
  const { fx } = env;
  const items = [];
  const odsFail = await fx.model({ layer: 'ODS', status: 'REVIEWING' });
  await fx.record(odsFail, { phase: null, result: 'fail' });
  items.push({ name: 'fail（ODS 最新一条 fail）', id: odsFail, state: 'fail', gatePass: false, layer: 'ODS' });
  const odsNone = await fx.model({ layer: 'ODS', status: 'REVIEWING' });
  items.push({ name: 'none（ODS 无验收记录）', id: odsNone, state: 'none', gatePass: false, layer: 'ODS' });
  const legacyInvalid = await fx.model({ layer: 'ODS', status: 'DEVELOPING' });
  await fx.record(legacyInvalid, { invalidated: 1 });
  items.push({ name: 'none（ODS 只有历史失效验收）', id: legacyInvalid, state: 'none', gatePass: false, layer: 'ODS' });
  const legacyMixed = await fx.model({ layer: 'ODS', status: 'DEVELOPING' });
  await fx.record(legacyMixed);
  await fx.record(legacyMixed, { time: '2026-01-02 00:00:00', invalidated: 1, result: 'fail' });
  items.push({ name: 'pass（跳过较新的历史失效记录）', id: legacyMixed, state: 'pass', gatePass: true, layer: 'ODS' });
  const odsLower = await fx.model({ layer: 'ods', status: 'REVIEWING' });   // 库里存小写：响应的 layer 须是大写规范化值
  items.push({ name: 'none（ODS，layer 存库为小写 ods）', id: odsLower, state: 'none', gatePass: false, layer: 'ODS' });
  const dimPartial = await fx.model({ layer: 'DIM', status: 'REVIEWING' });
  await fx.record(dimPartial, { phase: 'structure', result: 'pass' });
  items.push({ name: 'partial（DIM 只有 structure pass、缺 data）', id: dimPartial, state: 'partial', gatePass: false, layer: 'DIM' });
  const parent = await fx.model({ layer: 'DWD', status: 'REVIEWING' });
  const comp = await fx.model({ layer: 'DWD', status: 'REVIEWING', config_mode: 'companion', companion_of: parent });
  await fx.record(comp, { phase: 'all', result: 'pass' });   // 伴生表即使有 pass 记录也不独立验收
  items.push({ name: 'companion（DWD 伴生表，带 pass 记录也不通过）', id: comp, state: 'companion', gatePass: false, layer: 'DWD' });
  return items;
}

async function runStates(ctx) {
  const { api, admin, check } = ctx;
  for (const it of ctx.statesPlan) {
    const r = await api('GET', `/api/models/${it.id}/validation-status`, { token: admin.token });
    check(`状态值 validation-status ${it.name}：state === '${it.state}' 且 gatePass === ${it.gatePass}（布尔）`,
      r.status === 200 && r.json && r.json.state === it.state && r.json.gatePass === it.gatePass, `${r.status} ${JSON.stringify(r.json)}`);
    check(`状态值 validation-status ${it.name}：响应含 layer === '${it.layer}'（大写规范化）`, r.json && r.json.layer === it.layer, JSON.stringify(r.json));
    const b = await api('GET', `/api/models/validation-status/batch?ids=${it.id}`, { token: admin.token });
    const node = b.json && b.json[String(it.id)];
    check(`状态值 validation-status/batch ${it.name}：state === '${it.state}' 且 gatePass === ${it.gatePass}（布尔）`,
      b.status === 200 && node && node.state === it.state && node.gatePass === it.gatePass, `${b.status} ${JSON.stringify(b.json)}`);
    check(`状态值 validation-status/batch ${it.name}：响应含 layer === '${it.layer}'（大写规范化）`, node && node.layer === it.layer, JSON.stringify(b.json));
  }
}

// ───────────────────────────── 主流程 ─────────────────────────────
async function main() {
  let pass = 0, fail = 0;
  const count = (r) => { for (const x of r) { if (x.ok) pass++; else fail++; } };

  // 调试用过滤（缺省全跑）：--only=real,tz,tzBroken,n1,tzr,h2x,wrapper,tmpbase 只跑所列的基础套件（不带 --mut 时不跑变异）；--mut=<id,id> 只跑所列变异
  const argOf = (k) => { const a = process.argv.find(x => x.startsWith(`--${k}=`)); return a ? a.slice(k.length + 3).split(',').filter(Boolean) : null; };
  const ONLY = argOf('only');
  const MUTF = argOf('mut');
  const want = (k) => !ONLY || ONLY.includes(k);
  // 收口批 2 LOW-6：过滤名拼错不得静默空转出绿——--only 的套件名必须在已知集合内（空值也不行），--mut 的变异名在变异清单建好后同样核对；未知一律 exit 2
  const ONLY_KNOWN = ['real', 'tz', 'tzBroken', 'n1', 'h2x', 'tzr', 'wrapper', 'tmpbase', 'legacyTables'];
  if (ONLY && (ONLY.length === 0 || ONLY.some(x => !ONLY_KNOWN.includes(x)))) { console.log(`FAIL 未知的 --only 套件名：${ONLY.filter(x => !ONLY_KNOWN.includes(x)).join(',') || '（空）'}（已知：${ONLY_KNOWN.join(',')}）`); process.exit(2); }
  if (MUTF && MUTF.length === 0) { console.log('FAIL --mut 没有给出变异名'); process.exit(2); }

  // 0. [#106 S4b2b] wrapper 占位文件用例（迷你副本，不起被测服务）
  if (want('wrapper')) count(runWrapperPlaceholderCases());
  // 0b. [#106 S4b2b] 临时根判定的纯函数用例（假检出目录，不起服务）
  if (want('tmpbase')) count(runTmpBaseCases());

  // 1. 真实套件
  const real = want('real') ? await runSuite({ groups: new Set(['accounting', 'gates', 'states', 'coldContract']), mutation: null, quiet: false }) : null;
  if (real) {
  count(real.results);
  console.log(`  库与外发中和：\n${real.neutralized.map(x => '    - ' + x).join('\n')}`);
  console.log('  A 类写点归因判据（写点级运行时归因；窗口内追踪到的 data_models 写语句逐条核）：');
  for (const [h, a] of Object.entries(ATTRIBUTION)) console.log(`    - ${h} ${a.route}［${a.form}］${a.criterion}`);
  if (real.coverageTable) { console.log('  A 类写点覆盖（契约文件 a-class-coverage.json → 通过的用例）：'); for (const r of real.coverageTable) console.log(`    - ${r.hash} ${r.route} → ${r.passed.length ? r.passed.join('；') : '（未覆盖）'}`); }
  }
  // G1：时区不一致实例（TZ=UTC）
  if (want('tz')) { const tzRun = await runSuite({ groups: new Set(['tz']), mutation: null, quiet: false, coverageExempt: true, extraEnv: { TZ: 'UTC' } }); count(tzRun.results); }
  // K4：启动时区自检 SQL 必然报错的实例（环境时区钉北京时间）
  if (want('tzBroken')) { const tzBrokenRun = await runSuite({ groups: new Set(['tz']), mutation: null, quiet: false, coverageExempt: true, tzBroken: true, extraEnv: { TZ: 'Asia/Shanghai' } }); count(tzBrokenRun.results); }
  // N1：判定与模型上线之间注入变化（副本里插 await 点；正式代码无钩子）
  if (want('n1')) { const n1Run = await runSuite({ groups: new Set(['n1']), mutation: null, quiet: false, coverageExempt: true, injectPublish: true }); count(n1Run.results); }
  // H2x（末次合并审 H2）：PUT 读旧行与 UPDATE 之间注入他人写入，版本条件写须拦住并分流 409 / 404
  if (want('h2x')) { const h2xRun = await runSuite({ groups: new Set(['h2x']), mutation: null, quiet: false, coverageExempt: true, injectH2: true }); count(h2xRun.results); }
  if (want('legacyTables')) count((await runSuite({ groups: new Set(['legacyTables']), mutation: null, quiet: false, coverageExempt: true })).results);
  // 启动时区自检重试时，验收状态读接口继续服务。
  if (want('tzr')) { const tzrRun = await runSuite({ groups: new Set(['tzr']), mutation: null, quiet: false, coverageExempt: true, tzRetry: true }); count(tzrRun.results); }   // 不钉 TZ：Windows 上 TZ=Asia/Shanghai 只影响 Node、不影响 SQLite localtime（实测差 7 小时），本机即北京时间，与其余「正常实例」套件同口径
  if (real) console.log(`  服务运行期间测试进程写库次数 = ${real.writeEvidence.writesWhileUp}（夹具写入 ${real.writeEvidence.fixtureWrites} 次，全部发生在服务停止期间；运行期只持只读连接）；不读本机业务库`);

  // 2. 变异自证：须判红，且红灯与变异有因果（首条失败断言名按前缀核对）
  const mutations = [
    { id: 'bump0', label: 'M-A 删掉 PUT 的 config_rev 参数计算（恒传 0）', groups: ['accounting'], expectPrefix: 'A-记账 save-version 保存产出' },
    // C1e1退役gate-task / early-text：第三参数与任务时间原因不再参与判定；新纯判定组逐结果核任务无关。
    { id: 'publish-cas-parent-off', label: '模型上线父快照CAS取消', groups: ['n1'], expectPrefix: 'N1模型上线 配置变更(REV)', runCfg: { injectPublish: true } },
    { id: 'publish-cas-rev-off', label: '模型上线父快照仅忽略config_rev', groups: ['n1'], expectPrefix: 'N1模型上线 配置变更(REV)', runCfg: { injectPublish: true } },
    { id: 'publish-cas-record-off', label: '模型上线取消无新记录条件', groups: ['n1'], expectPrefix: 'N1模型上线 新 fail 记录(FAIL)', runCfg: { injectPublish: true } },
    { id: 'publish-cas-inv-off', label: '模型上线取消失效数条件', groups: ['n1'], expectPrefix: 'N1模型上线 记录被置失效(INV)', runCfg: { injectPublish: true } },
    { id: 'publish-cas-package-off', label: '模型上线取消包快照条件', groups: ['n1'], expectPrefix: 'N1模型上线 版本包(PACKAGE)', runCfg: { injectPublish: true } },
    { id: 'publish-cas-children-off', label: '模型上线取消伴生集合条件', groups: ['n1'], expectPrefix: 'N1模型上线 伴生集合(CHILD)', runCfg: { injectPublish: true } },
    { id: 'comment-bump', label: 'M-D 保存版本inline增版改用独立助手，仍+1但归因须红', groups: ['accounting'], expectPrefix: 'A-归因 save-version 保存产出' },
    { id: 'info-extra-bump', label: 'M-D2 信息类编辑错误递增', groups: ['accounting'], expectPrefix: 'B-记账 PUT table_comment' },
    // #77 C2b-1：实现对象两处递增的变异自证
    { id: 'impl-link-bump-off', label: 'M-IL impl-links 整组替换去掉挂接集合变化的 bumpConfigRev（挂接 / 解挂须判红）', groups: ['accounting'], expectPrefix: 'A-记账 impl-links ' },
    { id: 'impl-src-first-bump', label: 'M-IS 源码变化递增条件改成「哈希变化即递增」（首次登记也递增；「首次登记 0」须判红）', groups: ['accounting'], expectPrefix: 'B-记账 impl-source 登记源码（首次登记' },
    { id: 'summary-key-off', label: 'M-I PUT 构造 afterValue 时漏掉 impl_note 键（对照表已补该字段，每次编辑都会误报「实现说明」）', groups: ['accounting'], expectPrefix: 'B-摘要 ' },
    { id: 'summary-raw-off', label: 'M-K PUT 构造 afterValue 时 tech_owner 改回取请求体原值（部分字段请求体会误报「技术负责人」）', groups: ['accounting'], expectPrefix: 'B-摘要 部分字段 PUT' },
    { id: 'basic-raw-off', label: 'M-NC PUT 的 hasBasicInfoChange 改回原始 !== 比较（遗留 NULL 与规范默认值被判为变化）', groups: ['accounting'], expectPrefix: 'B-判定 遗留 NULL 回写' },
    { id: 'cs-noop-early', label: 'M-CS comment-split 空操作改回查模型之前提前返回 noChange（R4 前的旧写法）', groups: ['accounting'], expectPrefix: 'R4 comment-split 空操作' },
    { id: 'cs-rev-sql-only-off', label: 'M-CR3 comment-split 只去 SQL 层的 config_rev 条件、预检保留（codex 68-M1：运行时用例被预检挡住，须由静态断言判红）', groups: ['accounting'], expectPrefix: 'X1 comment-split SQL 层版本条件（静态）' },
    { id: 'cs-rev-sql-off', label: 'M-CR comment-split 条件写 SQL 去掉 config_rev 条件（codex 24-R2 X1）', groups: ['accounting'], expectPrefix: 'X1 comment-split' },
    { id: 'cs-rev-noop-off', label: 'M-CR2 comment-split 空操作前置校验去掉版本条件（codex 24-R2 X1）', groups: ['accounting'], expectPrefix: 'X1 comment-split 空操作' },
    { id: 'task-ddl-return', label: 'C7 旧任务建表回流', groups: ['coldContract'], expectPrefix: 'C7 冷库未建五张旧任务表' },
    { id: 'no-same-name-check', label: 'M-N 删掉「伴生名 = 主表名」硬校验（兜底 ② 仍须让主表 companion_of 为空）', groups: ['accounting'], expectPrefix: 'companion-同名：', mustPass: 'Q2② 兜底 ' },
    // 修复批 3（C1 对抗审 23-R2）
    { id: 'tz-no-retry', label: 'M-V 时区自检去掉退避重试（首次失败即置 mismatch；「首两次失败、第三次成功」须判红）', groups: ['tzr'], expectPrefix: 'N3 自检首两次失败', runCfg: { tzRetry: true } },
    { id: 'tz-error-log-off', label: '重试失败后的诊断记录丢失', groups: ['tz'], expectPrefix: 'K4 自检SQL报错：耗尽后', runCfg: { tzBroken: true, extraEnv: { TZ: 'Asia/Shanghai' } } },
    // 模型信息写仍保留并发条件的两条变异。
    { id: 'h2-guard-off', label: 'M-H2 统一信息UPDATE父快照条件改成恒真，两种输入都须判红', groups: ['h2x'], expectPrefix: 'H2x ', runCfg: { injectH2: true } },
    { id: 'h2-404-writes', label: 'M-H2c 信息冲突先错误写列再回409，完整行零落库断言须红', groups: ['h2x'], expectPrefix: 'H2x 不带 dim_config 分支：409 时本请求零落库', runCfg: { injectH2: true } },
  ];
  if (MUTF) {
    const unknown = MUTF.filter(x => !mutations.some(m => m.id === x));
    if (unknown.length) { console.log(`FAIL 未知的 --mut 变异名：${unknown.join(',')}（已知：${mutations.map(m => m.id).join(',')}）`); process.exitCode = 2; return; }
  }
  for (const m of (MUTF ? mutations.filter(x => MUTF.includes(x.id)) : (ONLY ? [] : mutations))) {
    let res;
    try { res = await runSuite({ groups: new Set(m.groups), mutation: m.id, quiet: true, coverageExempt: true, ...(m.runCfg || {}) }); }
    catch (e) { fail++; console.log(`FAIL 变异 ${m.label}：执行失败（跳过 = 失败）：${e.message}`); continue; }
    const failed = res.results.filter(x => !x.ok);
    const causal = failed.filter(x => x.name.startsWith(m.expectPrefix));
    if (m.mustPass) {
      const prefixes = [].concat(m.mustPass);
      const must = res.results.filter(x => prefixes.some(pf => x.name.startsWith(pf)));
      const missingPrefix = prefixes.filter(pf => !res.results.some(x => x.name.startsWith(pf)));
      if (must.length === 0 || missingPrefix.length > 0 || must.some(x => !x.ok)) { fail++; console.log(`FAIL 变异 ${m.label}：兜底断言「${prefixes.join(' / ')}」缺失或失败（${must.length} 条，失败 ${must.filter(x => !x.ok).length} 条，缺失前缀 ${missingPrefix.join(',') || '无'}）`); continue; }
    }
    if (m.expectNoRed) {
      if (failed.length === 0) { pass++; console.log(`  变异 ${m.label} → 未判红（符合预期；兜底断言「${[].concat(m.mustPass).join(' / ')}」全部通过）`); }
      else { fail++; console.log(`FAIL 变异 ${m.label}：预期不红但有 ${failed.length} 条失败：${failed[0].name} :: ${failed[0].detail}`); }
      continue;
    }
    if (failed.length > 0 && causal.length > 0) { pass++; console.log(`  变异 ${m.label} → 判红（${failed.length} 条失败；首条因果断言：${causal[0].name}${causal[0].detail ? ' :: ' + causal[0].detail : ''}）`); }
    else { fail++; console.log(`FAIL 变异 ${m.label}：${failed.length === 0 ? '没有任何断言变红' : '变红了但没有预期的「' + m.expectPrefix + '」类断言（红灯与变异无因果）：' + failed[0].name}`); }
  }
  if (pass === 0 && fail === 0) { fail = 1; console.log('FAIL 没有运行任何断言（pass 与 fail 都为 0）——过滤条件空转不算通过'); }   // 收口批 2 LOW-6
  console.log(`verify-model-config-rev-http PASS=${pass} FAIL=${fail}`);
  process.exitCode = fail === 0 ? 0 : 1;
}

if (require.main === module && !NET_PROBE_MODE) {
  main().catch((e) => { console.log(`FAIL 套件异常：${e && e.stack || e}`); process.exitCode = 1; }).finally(() => {
    runCleanupsSync();
    if (cleanupFailures.length) { console.log(`FAIL 清理复查：${cleanupFailures.length} 项未通过（临时目录 / 进程仍在）\n  ${cleanupFailures.join('\n  ')}`); process.exitCode = 1; }
  });
}
module.exports = { JWT_SECRET_RUN, DB_KEY_RUN, waitTzConclusion, cleanupFailures, noteCleanupFailure, pidAlive, guardMarkerPresent, ROOT, tmpBaseOutsideCheckout, TMP_BASE, makeRunDir, removeTree, copyTree, copyCode, replaceExactlyOnce, startInstance, makeService, createFreshDb, openWriter, openReader, makeApi, makeFixtures, signToken, registerCleanup, runCleanupsSync, waitFor, settle };

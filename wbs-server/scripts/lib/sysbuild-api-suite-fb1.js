'use strict';

// 修复批 FB-1（后端修复）的接口断言与变异登记：每项都有正向断言 + 反向断言，变异打在被改的那个判断上。
//   用例名前缀「FB1 」；变异 id 前缀「FB1-」。与旧套件的断言分工：Q1、B16、B25、B27（上传 409）等在原用例里就地改了断言（见报告）。

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const T_TASK = 'FB1 任务：建任务资格、复核人资格、复核绑定本轮、直接完成与终态投影（Q2 / Q3 / Q5 / B2 / B4）';
const T_G10 = 'FB2g G10 任务直接完成绑定页面所见的复核轮次，撤销绑定事项版本（expected_review_event_id，314 H4）';
const T_ARCHIVE = 'FB1 历史归档：建立权限、读标志、重复上锁与绑定版本（Q4 / B23 / B33）';
const T_ARCHIVE_ADMIN = 'FB1 历史归档：本项目 PM 是普通 admin 时不能改动归档附件与登记（Q1）';
const T_FROZEN = 'FB1 立项通知复用旧包：读标志与写端点按冻结依据同判（B10 / B11 同源）';
const T_TESTENV = 'FB1 测试环境：维护资格与地址规范化（B1 / B6）';
const T_B1 = 'FB2e 立项通知发送绑定页面所见的确认版本（expected_package_version_id，308 H1）';
const T_G1 = 'FB2g 立项通知自动发起绑定草稿来源（expected_source_version_id / expected_source_revision，313 H1）';
const T_B2 = 'FB2e 复核提醒绑定页面所见的那一轮提交（expected_submission_event_id，310 H1）';
const T_INITIATION_LIST = 'FB1 立项通知名单：确认人变更不写意图、查已读按意图已发送算、项目只读被动作闸门拒（B13 / B15 / B17 / B18）';
const T_PEOPLE ='FB1 开发方单一负责人与任职编号保留（B26 / B28）';
const T_H1 = 'FB1d 立项通知首次逐人发送只投递指定的人：其他确认人没有意图也没有外发（H1）';
const T_L1D = 'FB1d 立项通知汇总：另一轮已先发出的计已发送过，不计本次发送（L1，进程内）';
const T_M2 = 'FB1d 立项通知读写契约：发送标志与发起阻塞同判、错误回包带 block_code、草稿保留已删除自建卡的预估（M2）';
const T_M3 = 'FB1d 原始需求收悉与退回：写端点重核当前审核状态（M3）';
const T_M4 = 'FB1d 材料可新增版本：详情、列表、上传同一个判定（M4）';
const T_M6 = 'FB1d 立项通知名单：已处理任务领导换人后按原确认人呈现（M6）';
const T_M1E = 'FB1e 立项通知名单：原确认人历史单独呈现，不挤掉现任收件人（306 M1）';
const T_M1E_CROSS_LEADER = 'FB1e 立项通知名单：甲方现任领导不能被任命为乙方领导（307 M1，FB-2f 拆分）';
const T_M1E_CROSS_RESPONSIBLE = 'FB1e 立项通知名单：甲方现任负责人不能被任命为乙方负责人（307 M1，FB-2f 拆分）';
const T_MS1 = 'FB1e 立项通知发起预估与写端点同一份「将要提交的快照」（M-1）';
const T_W1 = 'FB2g W1 立项通知自动发起继承来源快照：正文与非依据材料原样继承、依据换成最新绑定的那一版（317 M3，草稿与撤回版两条来源）';
const T_GUARD = 'FB1e 立项通知逐人发送的事务内兜底：自动提交写入意图时整个事务回滚（M-2，进程内）';
const T_REF = 'FB1e 发送意图展示映射：关联不上提交事件时不把事件编号当任务编号（306 L2）';
const T_READ = 'FB1 读面：必做卡片始终计算、附件缺失标志、草稿修订绑定、待办截断（B24 / B30 / B31 / B35）';

// FB-2r Q12（用户 12-05 裁定）：被拒步骤的外发核对改成「静止 + 差值必须为 0」，删掉连续多轮出漏洞的归因体系。
//   规则：被拒步骤开跑前，等本项目没有 pending、failed 意图；失败的通知只能从手动补发入口重试。
//   此处不调用补发；起点有失败记录则不能据此证明本步未产生外发。
//   钉钉替身三类计数（发送 / 取令牌·反查 / 未知）读数稳定（stableCountsFrom：初读 + 连续三次复读相同）。等不到（QUIET_WAIT_MS）→ 该步不发被拒请求，记「未核：未进入静止状态」。
//   静止后读 before（稳定读数）→ 发被拒请求 → 等本项目 pending 清空 + 读 after（稳定读数）→ 查库：窗口内全表没有新增任何意图（floor = 全表意图最大编号，不限本项目）、本项目没有新增任何事件（不限事件类型）。
//   prepare 应当只读（FB-2r2 LOW-2，FB-2t M2 收窄说法，FB-2y L2 改诊断措辞）：步骤在 prepare 前后各取一次全表意图最大编号与本项目事件最大编号，不相等 = 准备阶段前后最大编号发生变化，该步判红（不跑被拒请求）。
//     红灯文字只陈述「最大编号发生变化」并保留两组前后值，不断言是 prepare 新增了行：删除当前最大编号的行会让最大值下降、别的会话 / 后台写入也会让它变，仅凭两次查询归因不了（判红照旧严格：任何不等都红）。
//     这只比较两个最大编号：prepare 更新已有行、删除非最大编号的行、改别的表，这个检查看不到（不做只读数据库句柄）；其中「prepare 把已有意图改成 pending / failed」会被下面请求前的最终闸门抓到。
//   请求前最终闸门（FB-2t M1）：prepare 之后、发被拒请求之前，必须同时满足——本项目 openIntentsOf（pending / failed）为空、before 稳定读数可读且稳定；任一不满足 → 该步记「未核：请求前基线失效：…」、不发被拒请求。
//     预算是分项预算而不是总预算：静止意图轮询用 QUIET_WAIT_MS，计数稳定读各自有自己的上限，彼此不共享：静止闸门一次、before 一次各最多 3 秒，after 一次最多 max(剩余等待预算, 3 秒)（FB-2v LOW-1：与 after 读数处的 Math.max(waitDeadline, now + 3000) 一致）。
//   请求后在途检查（FB-2t H1）：等 pending 清空、读 after 之后再查一次本项目 openIntentsOf：请求发出前项目是静止的，之后出现 pending / failed = 窗口内观测到的副作用，直接判红（不降为未核）。
//   请求后轮询证据（FB-2y H1，340 号；FB-2y-api2 待裁 1 扩到 failed）：「等 pending 清空」的轮询每次读本项目 pending + failed（openIntentsOf），读到的未落定意图编号累计进 seenOpenAfter（id → 状态集合），
//     不随末次复查丢弃（退出条件仍只看 pending）——轮询读到过、末次复查前又恢复成 sent 的意图，同样是窗口内观测到的写入，判 red
//     （judgeRejected 的 pendingSeen 输入——名字沿用，含义 = 轮询中读到过的未落定意图编号个数（pending / failed 都算），与 openAfter 同口径；原因另列「轮询中读到」，与末次复查读到的分开；
//     末次复查仍在、但轮询中读到过不同状态的编号，在末次复查那条里注明「（轮询中曾为 X）」）。
//   判定（judgeRejected）：三类差值全为 0 且库里无新增 → ok；任一差值非 0 或库里有新增 → red；读数取不到 / 不稳定 → 未核。每个用例的被拒步骤全部必须是 ok，出现任何未核该用例判红。
//   保证边界（用户已认可）：只观察到窗口之内——after 稳定读数之后才发生的副作用，任何有限测试都看不到；窗口内先插入又删除的行两点取样看不到。
//   边界（FB-2v LOW-6）：record 里的 rejectionCalls 是套件自己在调用 rejection() 之前累加的计数，驱动按它核对「请求是否发出」，但它不是请求落在网络上的独立证据（没有在发送入口另记标记）；
//     请求是否真的出去，由差值与库内核对间接体现。
let externalSkippedTotal = 0; // 未核的步数（每步只计一次，全量汇总时输出）
let externalCheckedTotal = 0; // 已核（ok）的步数
// 被拒请求之后等本项目 pending 意图清空的预算（毫秒）；测试参数 SYSBUILD_EXTERNAL_WAIT_MS 可临时改小以制造等待超时（不改产品）
const EXTERNAL_WAIT_MS = Number(process.env.SYSBUILD_EXTERNAL_WAIT_MS) > 0 ? Number(process.env.SYSBUILD_EXTERNAL_WAIT_MS) : 30000;
// 步骤开跑前等「静止」的预算（沿用原步骤开头 10 秒在途等待的量级；测试参数把 EXTERNAL_WAIT_MS 调小时跟着缩短，好让驱动造「等不到静止」不必干等 10 秒）
const QUIET_WAIT_MS = Math.min(10000, EXTERNAL_WAIT_MS);
// 外发计数的口径：发送类 / 取令牌·反查类 / 未知接口（SEND_APIS 与 TOKEN_OR_LOOKUP_APIS 定义见下）。进程内读钉钉替身 kit.ding.calls 的 api，真实实例读 <数据根>/external-calls.jsonl 每行的 api 字段。
//   before / after 任一为 null（取不到替身记录）或不稳定 → 未核；库里有新增（newIntents / deliveries 非零）不依赖读数，直接 red。
//   FB-2t H1：openAfter = 请求之后（等 pending 清空、读 after 之后）本项目仍有或新出现的 pending / failed 意图条数——大于 0 同样直接 red，不依赖读数。
//   FB-2v LOW-4：openAfter 必须由调用方给出数值——缺省（undefined / null / 非数）不再当 0 放行：读数与差值都正常时也只判 'unchecked'（红灯条件仍先判，缺省不掩盖已观察到的红）。
//   FB-2w LOW-7：newIntents / deliveries 与 openAfter 同口径（按模式全扫）——三个计数都必须由调用方给出数值：数值且 > 0 → red（先判，缺省的另一个计数不掩盖已观察到的红）；
//   非数值（undefined / null / NaN / 字符串等非 number）→ 只判 'unchecked'，不因非数值而放行（旧写法 undefined > 0 为假，缺省的 newIntents / deliveries 会一路判到 ok）。
//   FB-2y H1：pendingSeen = 请求之后「等 pending 清空」的轮询里读到过的未落定（pending / failed，FB-2y-api2 待裁 1）意图编号个数（去重），与 openAfter 同口径（数值且 > 0 → red，先判；非数值 → 'unchecked'）。
//     为什么单列一个输入而不并进 openAfter：openAfter 是「末次复查」读到的条数（record.openAfter、驱动逐场景断言它为 0 / 非 0），轮询读到后又恢复的场景里两者必须能分开看；
//     并进去会让「末次 openAfter 为 0」这条断言失去意义。单列后调用点必须显式给值（缺省不当 0 放行），不会被漏接。
function judgeRejected({ before, after, stable, newIntents, deliveries, openAfter, pendingSeen }) {
  const positive = (v) => typeof v === 'number' && v > 0;
  const valid = (v) => typeof v === 'number' && v >= 0; // NaN 不满足
  if (positive(newIntents) || positive(deliveries) || positive(openAfter) || positive(pendingSeen)) return 'red';
  if (before === null || before === undefined || after === null || after === undefined) return 'unchecked';
  const diff = (k) => after[k] - before[k];
  if (diff('send') !== 0 || diff('other') !== 0 || diff('unknown') !== 0) return 'red';
  if (!(valid(newIntents) && valid(deliveries) && valid(openAfter) && valid(pendingSeen))) return 'unchecked';
  return stable === true ? 'ok' : 'unchecked';
}

// FB-2m M-2 / FB-2n M3（332 M3）：稳定性判据抽成纯函数（读数函数 / 时钟 / 睡眠都由调用方注入），驱动用受控时钟独立验证。
//   口径（定死）：「初读 + 连续三次复读，每次复读都与前一次读数相同」——共 4 次读数、3 次间隔，stable = true；读数一直在变直到预算耗尽 → stable = false 并返回最后一次**采纳的**读数。
//   截止时间：每次睡眠之后、读数之前再查一次——睡醒时已晚于 deadline 的那次读数不读、不采纳（不能拿超时之后的读数判稳定）；恰好等于 deadline 的读数算数（deadline 含边界）。
//   key 取发送类 / 取令牌类 / 未知类三个计数（读不到 = null）。读数间隔由注入的 sleep 决定（生产用 100 毫秒）。
async function stableCountsFrom({ read, now, sleep, deadline }) {
  const key = (c) => JSON.stringify(c === null ? null : { send: c.send, other: c.other, unknown: c.unknown });
  let lastCounts = read();
  let last = key(lastCounts);
  let same = 0;
  while (same < 3 && now() <= deadline) {
    await sleep(100);
    if (now() > deadline) break; // 睡醒已超时：这次读数不采纳
    const nowCounts = read();
    const k = key(nowCounts);
    lastCounts = nowCounts;
    if (k === last) same += 1; else { same = 0; last = k; }
  }
  return { counts: lastCounts, stable: same >= 3 };
}
// FB-2z-api2（345 M1 / M4）：请求后观测窗口的纯函数（采样函数 / 时钟 / 睡眠都由调用方注入，驱动用受控读数独立验证），生产里由 stableExternalCount 传入真实采样。
//   sample() 每次返回一次采样的结果：{ status: 'ok', counts } 读到有效计数 / { status: 'missing' } 读不到记录（日志不存在）/ { status: 'error', code } 读取层错误（EBUSY 一类）；读取之外的异常由 sample 原样抛出，不经过这里。
//   established = 请求前已读到可比较的 before 基线（只有请求后的 after 读取传 true），baseline = before 的三类计数；窗口内分别记录：
//     sawValid（读到过有效计数）、sawMissing（遇到过读不到）、首个读取层错误码、sawDrop（任一次读数在任一类上低于 before 基线、或低于本窗口已读到的该类最大值——先升后回、截断成空后恢复都算）。
//   返回规则（只收紧不放宽，用户 Q12 = (c)；日志只追加，读数回落 / 记录消失都是观测中断，不是正常波动）：
//     - 有读取层错误 → { counts: null, stable: false, error: <首个错误码>, interrupted? }；窗口内同时有读不到或回落（established）时再带 interrupted: true，缺失记录不因错误码丢掉；
//     - established 且 sawMissing && sawValid（含「恢复后再缺失」「末段才缺失」，不论末次读数是否为空）→ { counts: null, stable: false, error: 'ENOENT', interrupted: true }；
//       恢复后的读数和基线不可比，记中断、不判红（FB-2z M1 已有的裁定，维持）；
//     - established 且 sawDrop（没有缺失）：最终稳定读数与基线相同 → 同样记中断（counts: null、error: 'ENOENT'、interrupted: true）；最终读数与基线不同（含最终仍低于基线）→ 保留 counts 让 judgeRejected 按差值判红（不降为未核），并带 interrupted: true；
//     - 整窗持续缺失、从没读到有效计数 → 沿用现状（counts: null，不带错误码、不带 interrupted）；
//     - lastCounts：窗口内最后一次采纳的读数（驱动用它证明「瞬断之后确实重新读到了与基线相同的计数」）。库内新增优先判红，否则未核由调用方照旧处理。
const COUNT_KEYS = ['send', 'other', 'unknown'];
const BASELINE_UNRELIABLE_TEXT = '{w}读数窗口内出现计数回落或出现过缺失（日志不是只追加）'; // FB-2z-api3 待裁①：请求前窗口（静止闸门 / before）基线失效的原因文字，{w} = 窗口名；FB-2z-api4（A21）：「记录消失后恢复」改成「出现过缺失」——判据是同窗口内既读到过有效计数又读不到过记录，不分先后
// FB-2z-api4 追加第 11 项（用户 12-07 裁定 P2 = 纳入）：静止闸门窗口与 before 窗口之间的计数回落。两个请求前窗口各自只看窗口内部，闸门稳定在 X、before 稳定在 Y < X 时两边各自都「稳定、无回落」，
//   但日志在两窗口之间回落过（不是只追加）——runStep 在 before 返回后、发请求前，用本函数逐类比较「静止闸门最终读数」与「before 读数」，任一类 before 低于闸门（或任一值不是数值，fail-closed）即请求前基线失效、判未核、不发请求。
//   返回低于闸门读数的类名数组（空数组 = 没有回落）；任一份计数缺失 / 非对象时返回全部类名（fail-closed）。只收紧：正常只追加写（before >= 闸门）不受影响。
const BETWEEN_WINDOWS_DROP_TEXT = '静止闸门与请求前读数之间计数回落（日志不是只追加）';
const countsBelowGate = (gateCounts, beforeCounts) => {
  if (gateCounts === null || gateCounts === undefined || typeof gateCounts !== 'object' || beforeCounts === null || beforeCounts === undefined || typeof beforeCounts !== 'object') return COUNT_KEYS.slice();
  return COUNT_KEYS.filter((k) => !(beforeCounts[k] >= gateCounts[k]));
};
const compactCounts = (c) => (c === null || c === undefined ? null : { send: c.send, other: c.other, unknown: c.unknown }); // 记录里只留三类计数（不带接口名列表）
const sameCounts = (a, b) => a !== null && a !== undefined && b !== null && b !== undefined && COUNT_KEYS.every((k) => a[k] === b[k]);
//   FB-2z-api3（预筛 MED-1）：established 为真而 baseline 不是「三类都为有限数值的对象」（缺失 / null / 缺键 / 非数值）时，基线证明不了任何东西——函数入口算一次 baselineOk，
//     不成立时所有返回路径一律 { counts: null, stable: false, error: 'ENOENT', interrupted: true, lastCounts }（含只有读取层错误的窗口、读数一直不变的窗口：不保留读数、不带别的错误码），回落分支也只在 baselineOk 时才可能保留读数。
//   FB-2z-api3（待裁①）：established 为假（请求前的静止闸门 / before 读数窗口）时也记 sawDrop 与 sawMissing && sawValid：任一成立返回里加 baselineUnreliable: true（counts / stable 照旧，不记 interrupted）——
//     请求前窗口内日志回落、或窗口内出现过缺失（同一窗口既读到过有效计数、又读不到过记录），说明日志不是只追加，而只追加是 after 比较的前提；调用方（runStep）据此按「请求前基线失效」处理（判未核、不发请求）。只收紧。
//   FB-2z-api4（A21，主会话裁定保留现行更严判法）：这里的「缺失」判据不分先后——先读不到、后读到（例如日志文件第一次被创建）、先读到、后读不到，都算「窗口内出现过缺失」、都判基线失效；
//     比原先注释写的「记录消失后恢复」更严（只收紧，fail-closed，不漏报）。FB-2z-api4（346 L1）：窗口里同时有读取层错误（EBUSY 一类）时，错误返回也带 baselineUnreliable: true（诊断用：该步本来就因读数不可用判未核、不发请求，标记只让诊断信息不丢）。
async function observeWindow({ sample, now, sleep, deadline, established, baseline }) {
  const baselineOk = baseline !== null && baseline !== undefined && typeof baseline === 'object' && COUNT_KEYS.every((k) => Number.isFinite(baseline[k]));
  const errors = [];
  let sawValid = false; let sawMissing = false; let sawDrop = false;
  const maxSeen = {};
  const read = () => {
    const s = sample();
    if (s.status === 'error') { errors.push(s.code); return null; }
    if (s.status === 'missing') { sawMissing = true; return null; }
    sawValid = true;
    for (const k of COUNT_KEYS) {
      const v = s.counts[k];
      if (baselineOk && v < baseline[k]) sawDrop = true;
      if (maxSeen[k] !== undefined && v < maxSeen[k]) sawDrop = true;
      if (maxSeen[k] === undefined || v > maxSeen[k]) maxSeen[k] = v;
    }
    return s.counts;
  };
  const res = await stableCountsFrom({ read, now, sleep, deadline });
  const lastCounts = res.counts;
  if (established === true && !baselineOk) return { counts: null, stable: false, error: 'ENOENT', interrupted: true, lastCounts }; // 基线前置条件缺失：fail-closed（见上方注释）
  const broken = established === true && (sawMissing || sawDrop);
  const preWindowUnreliable = established !== true && (sawDrop || (sawMissing && sawValid)); // FB-2z-api3 待裁① / FB-2z-api4 L1：请求前窗口里日志回落或出现过缺失
  if (errors.length > 0) return Object.assign({ counts: null, stable: false, error: errors[0] }, broken ? { interrupted: true } : {}, preWindowUnreliable ? { baselineUnreliable: true } : {}, { lastCounts });
  if (established === true && sawMissing && sawValid) return { counts: null, stable: false, error: 'ENOENT', interrupted: true, lastCounts };
  if (established === true && sawDrop) {
    if (res.counts !== null && sameCounts(res.counts, baseline)) return { counts: null, stable: false, error: 'ENOENT', interrupted: true, lastCounts };
    return Object.assign({}, res, { interrupted: true, lastCounts });
  }
  return Object.assign({}, res, { lastCounts }, preWindowUnreliable ? { baselineUnreliable: true } : {});
}
const SEND_APIS = new Set(['sendMarkdownToUser', '/v1.0/robot/oToMessages/batchSend']);
const TOKEN_OR_LOOKUP_APIS = new Set(['getAccessToken', 'getUserIdByMobile', '/gettoken', '/user/get_by_mobile']);

function defineFb1Cases(T) {
  const { test, U, api, upload, sqlAll, sqlGet, sqlRun, addParty, addMember, addAppointment, addDelegation, expectErr, confirm: H } = T;
  const get = (user, tail) => api(user, 'GET', '/sysbuild' + tail);
  const post = async (user, tail, body = {}) => {
    // 旧用例的拒绝条件（权限、轮次、在途等）各自独立；其他请求带上页面可见的当前任务版本。
    const task = /^\/tasks\/(\d+)\//.exec(tail);
    if (task && !Object.hasOwn(body, 'expected_rev')) {
      const row = await sqlGet('SELECT rev FROM sysbuild_tasks WHERE id = ?', [Number(task[1])]);
      if (row) body = { ...body, expected_rev: row.rev };
    }
    return api(user, 'POST', '/sysbuild' + tail, body);
  };
  const put = (user, tail, body) => api(user, 'PUT', '/sysbuild' + tail, body);
  const patch = (user, tail, body) => api(user, 'PATCH', '/sysbuild' + tail, body);
  async function seedDev(pid) { // 与 work 套件同一个夹具：开发组 = 领导 x1 + 负责人 x2（存量两人记录，直接落库，不经 HTTP）
    const party = await addParty(pid, '开发组', 'dev');
    const leader = await addMember(pid, U.x1, { party });
    const responsible = await addMember(pid, U.x2, { party });
    const apt = await addAppointment(party, leader, 'active');
    const delegation = await addDelegation(party, responsible, apt, 'active');
    return { party, delegation, appointment: apt };
  }
  const nodesOf = async (pid) => (await get(U.pm, '/projects/' + pid + '/plan')).body.nodes;
  async function startDevNode(pid) {
    const node = (await nodesOf(pid)).find(n => n.template_key === 'b_dev');
    await H.prepareDevStart(pid, node.id);
    const started = await post(U.pm, '/nodes/' + node.id + '/start');
    assert.strictEqual(started.status, 200, started.text);
    return node;
  }
  function testItemDelivery(name, recipients, run) {
    test(name, async () => {
      const users = [];
      for (const id of recipients()) users.push(await sqlGet('SELECT id, dingtalk_user_id FROM users WHERE id=?', [id]));
      try {
        await prepDing(...users.map(u => u.id));
        await run();
      } finally {
        for (const user of users) await sqlRun('UPDATE users SET dingtalk_user_id=? WHERE id=?', [user.dingtalk_user_id, user.id]);
      }
    });
  }
  testItemDelivery('U4 N3 N4 N7 操作人、当前收件人、手动发送结果与摘要', () => [U.pm,U.del,U.x2], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await H.seedParty(pid, '需求部门', U.own, U.del);
    await startDevNode(pid);
    const created = await post(U.del, '/projects/' + pid + '/tasks', { title: '请评估采购接口调整' });
    assert.strictEqual(created.status, 201, created.text);
    const id = created.body.task.id;
    const url = '/tasks/' + id;
    const intents = () => sqlAll("SELECT purpose, recipient_user_id, status FROM sysbuild_send_intents WHERE project_id=? AND ref_type='work_task' AND ref_id=? ORDER BY id", [pid,id]);
    assert.deepStrictEqual(await intents(), [], '提任务没有自动产生意图');
    const data = async uid => (await get(uid,url)).body.task.item_notifications;
    const request = (await data(U.pm)).impact_request;
    assert.strictEqual(request.allowed,true);
    assert.deepStrictEqual(request.recipients.map(r=>r.user_id),[U.x2], '未指派时提醒开发方负责人');
    const n3 = await post(U.pm,url+'/notify-impact');
    assert.strictEqual(n3.status,200,n3.text);
    assert.strictEqual(n3.body.summary.sent,1);
    const report = await post(U.x2,url+'/impact',{work_hours:2,delay_node_id:null,delay_days:null});
    assert.strictEqual(report.status,200,report.text);
    assert.strictEqual((await intents()).length,1, '报影响本身没有发送意图');
    const n4 = await post(U.x2,url+'/notify-pm',{kind:'impact_ready'});
    assert.strictEqual(n4.status,200,n4.text);
    assert.strictEqual(n4.body.summary.sent,1);
    const next = await post(U.pm,url+'/classify',{kind:'feature',scope_impact:'increase',disposition:'next',disposition_text:'列入下期'});
    assert.strictEqual(next.status,200,next.text);
    assert.strictEqual((await intents()).length,2, '改去向没有发送意图');
    const n7 = await post(U.pm,url+'/notify-result');
    assert.strictEqual(n7.status,200,n7.text);
    assert.strictEqual(n7.body.summary.sent,1);
    assert.deepStrictEqual((await intents()).map(r=>[r.purpose,r.recipient_user_id,r.status]),[
      ['task_impact_request',U.x2,'sent'], ['task_impact_ready',U.pm,'sent'], ['task_result_notice',U.del,'sent'],
    ]);
    assert.strictEqual((await data(U.pm)).result.summary.sent_count,1);
  });

  testItemDelivery('U4 R1 同一任务提醒重试只送达一次，旧失败与超时不再进入待办或项目补发', () => [U.x2], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await startDevNode(pid);
    const created = await post(U.pm,'/projects/'+pid+'/tasks',{title:'补报迁移工时',assignee_user_id:U.x2});
    assert.strictEqual(created.status,201,created.text);
    const taskId = created.body.task.id;
    const seed = (purpose,uid,status) => sqlRun(
      `INSERT INTO sysbuild_send_intents(project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,created_at,last_error)
       VALUES(?,?,'work_task',?,?,'dingtalk',?,?,datetime('now','localtime','-10 minutes'),?)`,
      [pid,purpose,taskId,uid,status,status === 'failed' ? 1 : 0,status === 'failed' ? '限流' : null]);
    await seed('task_impact_request',U.x2,'failed');
    await seed('task_impact_request',U.x2,'pending');
    const existing = await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents WHERE project_id=?',[pid]);
    const retry = await post(U.pm,'/tasks/'+taskId+'/notify-impact');
    assert.strictEqual(retry.status,200,retry.text);
    assert.strictEqual(retry.body.summary.sent,1);
    const endpoint = '/projects/'+pid+'/send-intents';
    const queue = await get(U.pm,endpoint);
    assert.strictEqual(queue.body.failed_count,0,'成功重试后，较早的失败与超时记录不应占项目补发队列');
    assert.strictEqual((await get(U.pm,'/my/todo')).body.items.send_failed.filter(r=>r.project_id===pid).length,0);
    const success = await sqlGet("SELECT id FROM sysbuild_send_intents WHERE project_id=? AND status='sent' AND last_error IS NULL",[pid]);
    assert.strictEqual(success.id,existing.id,'沿用已有的最近一次待发送意图');
    const calls = await externalCount();
    const resend = await post(U.pm,endpoint+'/resend');
    assert.strictEqual(resend.status,200,resend.text);
    assert.deepStrictEqual(resend.body.results,[],'项目补发不可再投递已完成的同一提醒');
    assert.ok(Number.isInteger(calls),'需要记录真实测试通道的发送次数');
    assert.strictEqual(await externalCount(),calls,'项目补发没有再次调用测试通道');
    await seed('task_impact_request',U.pm,'failed');
    await seed('work_task_notify',U.x2,'failed');
    await seed('task_impact_request',U.x2,'failed');
    assert.strictEqual((await get(U.pm,endpoint)).body.failed_count,3,'其他收件人、用途和成功后的新失败均独立可补发');
  });

  // 380 建议①：确认结果（告知 PM）的意图引用的是某一轮确认。该轮已同意、意图还没发出去时任务又开了新一轮 → 补发时跳过，钉钉通道不能收到这条过期的结论
  testItemDelivery('U4 380 开新一轮确认后旧轮次的确认结果通知发送前被跳过，通道没有发送', () => [U.pm,U.del,U.x2], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const party = await H.seedParty(pid, '需求部门', U.own, U.del);
    await H.produceEffectiveOverall(pid);
    const node = await startDevNode(pid);
    const created = await post(U.del,'/projects/'+pid+'/tasks',{title:'新增换货接口',assignee_user_id:U.x2});
    assert.strictEqual(created.status,201,created.text);
    const taskId = created.body.task.id, taskUrl = '/tasks/'+taskId;
    assert.strictEqual((await post(U.pm,taskUrl+'/classify',{kind:'feature',scope_impact:'increase',disposition:'now'})).status,200);
    const impact = await post(U.x2,taskUrl+'/impact',{work_hours:12,delay_node_id:node.id,delay_days:2});
    assert.strictEqual(impact.status,200,impact.text);
    const first = await sqlGet("SELECT id FROM sysbuild_task_confirm_rounds WHERE project_id=? AND task_id=? AND status='pending'",[pid,taskId]);
    assert.ok(first,'生成第一轮待确认');
    const voted = await post(U.del,'/task-confirm-rounds/'+first.id+'/decide',{expected_rev:impact.body.task.rev,party_id:party.party,decision:'agree'});
    assert.strictEqual(voted.status,200,voted.text);
    // 第一轮已同意；告知 PM 的确认结果意图停在 pending（造在 10 分钟前，补发扫描才会捡）
    await sqlRun(
      `INSERT INTO sysbuild_send_intents(project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,created_at)
       VALUES(?,'task_confirm_result_notice','task_confirm_round',?,?,'dingtalk','pending',0,datetime('now','localtime','-10 minutes'))`,
      [pid,first.id,U.pm]);
    // 改顺延天数 → 快照变化，开第二轮
    const revised = await post(U.x2,taskUrl+'/impact',{delay_node_id:node.id,delay_days:3});
    assert.strictEqual(revised.status,200,revised.text);
    const second = await sqlGet("SELECT id FROM sysbuild_task_confirm_rounds WHERE project_id=? AND task_id=? AND round_no=2",[pid,taskId]);
    assert.ok(second && second.id !== first.id,'已开第二轮确认');
    const calls = await externalCount();
    assert.ok(Number.isInteger(calls),'需要记录真实测试通道的发送次数');
    const resend = await post(U.pm,'/projects/'+pid+'/send-intents/resend');
    assert.strictEqual(resend.status,200,resend.text);
    const row = await sqlGet("SELECT status, attempts, last_error FROM sysbuild_send_intents WHERE project_id=? AND purpose='task_confirm_result_notice' AND ref_id=?",[pid,first.id]);
    assert.strictEqual(row.status,'sent');
    assert.strictEqual(row.attempts,0,'跳过没有真正调用通道');
    assert.ok(String(row.last_error).startsWith('无需发送：') && String(row.last_error).includes('新一轮确认'),'旧轮次的结论被跳过：'+row.last_error);
    assert.strictEqual(await externalCount(),calls,'补发没有调用测试通道');
  });

  // 380 建议②：验收被退回后，由 PM 直接标为完成——这时最近一次验收决定是「退回」不是「通过」，告知提出人的结果要照常发出（提出人没有自己验收通过）
  testItemDelivery('U4 380 验收退回后由 PM 直接标为完成，告知提出人的结果实际发出', () => [U.pm,U.del,U.x2], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await H.seedParty(pid, '需求部门', U.own, U.del);
    await startDevNode(pid);
    const created = await post(U.del,'/projects/'+pid+'/tasks',{title:'退回后直接完成',assignee_user_id:U.x2});
    assert.strictEqual(created.status,201,created.text);
    const taskId = created.body.task.id, url = '/tasks/'+taskId;
    const sub = await post(U.x2,url+'/submit-review',{text:'已处理，请核对。'});
    assert.strictEqual(sub.status,200,sub.text);
    const rej = await post(U.del,url+'/review',{decision:'reject',text:'还有一处没改到位',expected_submission_event_id:sub.body.task.review.latest_submission.event_id});
    assert.strictEqual(rej.status,200,rej.text);
    const done = await post(U.pm,url+'/result',{status:'done',text:'线下已核对，直接标为完成',expected_review_event_id:rej.body.task.review.latest_review_event_id});
    assert.strictEqual(done.status,200,done.text);
    assert.strictEqual(done.body.task.handle_status,'done');
    const result = (await get(U.pm,url)).body.task.item_notifications.result;
    assert.deepStrictEqual([result.allowed,result.recipients.map(r=>[r.user_id,r.may_send])],[true,[[U.del,true]]],'退回后直接完成：仍要告知提出人');
    const calls = await externalCount();
    assert.ok(Number.isInteger(calls),'需要记录真实测试通道的发送次数');
    const sent = await post(U.pm,url+'/notify-result');
    assert.strictEqual(sent.status,200,sent.text);
    assert.strictEqual(sent.body.summary.sent,1,'result 实际发出');
    assert.deepStrictEqual(sent.body.intents.map(i=>[i.purpose,i.recipient_user_id,i.status]),[['task_result_notice',U.del,'sent']]);
    assert.ok(await externalCount() > calls,'测试通道收到了这次发送');
  });

  // 383 C-M6：平台管理员（不是项目成员）提出的任务，办理人提交后——办理人详情「提醒提出人验收」可点，意图收件人就是平台管理员，实际外发一条
  testItemDelivery('U4 383 平台管理员提出的任务，办理人提交后可提醒提出人（平台管理员）验收并实际发出', () => [U.superAdmin,U.x2], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await startDevNode(pid);
    const created = await post(U.superAdmin,'/projects/'+pid+'/tasks',{title:'平台管理员提出',assignee_user_id:U.x2});
    assert.strictEqual(created.status,201,created.text);
    const url = '/tasks/'+created.body.task.id;
    const sub = await post(U.x2,url+'/submit-review',{text:'已处理，请核对。'});
    assert.strictEqual(sub.status,200,sub.text);
    const actions = (await get(U.x2,url)).body.task.actions;
    assert.deepStrictEqual([actions.notify_review,actions.notify_review_block],[true,null],'办理人详情：可提醒提出人验收、没有阻塞码');
    const calls = await externalCount();
    assert.ok(Number.isInteger(calls),'需要记录真实测试通道的发送次数');
    const sent = await post(U.x2,url+'/notify-review',{});
    assert.strictEqual(sent.status,200,sent.text);
    assert.deepStrictEqual(sent.body.intents.map(i=>[i.recipient_user_id,i.status]),[[U.superAdmin,'sent']],'意图收件人是平台管理员账号、已送达');
    assert.strictEqual(await externalCount(),calls + 1,'测试通道恰好多收到一条');
  });

  // 380 H-1 / 382 C-M1：在途判重与汇总、已送达判重同一环节界线——交回之前遗留的在途 pending 不挡交回之后的新发送，且这次发送真的送达一次；交回之后才产生的在途仍然挡
  testItemDelivery('U4 380 H-1 在途判重带环节界线：交回前遗留的在途不挡交回后的发送且只送达一次，交回后的在途仍挡', () => [U.pm,U.x2], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await startDevNode(pid);
    const create = async title => {
      const r = await post(U.pm,'/projects/'+pid+'/tasks',{title,assignee_user_id:U.x2});
      assert.strictEqual(r.status,201,r.text);
      return r.body.task.id;
    };
    const seedPending = async (taskId,ago) => {
      await sqlRun(
        "INSERT INTO sysbuild_send_intents (project_id,purpose,ref_type,ref_id,recipient_user_id,channel,status,attempts,created_at,updated_at) VALUES (?,'task_triage_notice','work_task',?,?,'dingtalk','pending',0,datetime('now','localtime',?),datetime('now','localtime',?))",
        [pid,taskId,U.pm,ago,ago]);
      return (await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents')).id;
    };
    const triageOf = async (uid,taskId) => (await get(uid,'/tasks/'+taskId)).body.task.item_notifications.triage;

    // 交回前（上一环节）就在途的 pending P：交回事件晚于它 30 秒，不算当前环节的在途
    const t = await create('交回前遗留在途');
    const P = await seedPending(t,'-30 seconds');
    const ret = await post(U.x2,'/tasks/'+t+'/return',{reason:'needs_classification'});
    assert.strictEqual(ret.status,200,ret.text);
    assert.strictEqual((await triageOf(U.x2,t)).summary.status,'none','汇总已按交回界线不算它');
    const calls = await externalCount();
    assert.ok(Number.isInteger(calls),'需要记录真实测试通道的发送次数');
    const sent = await post(U.x2,'/tasks/'+t+'/notify-pm',{kind:'triage'});
    assert.strictEqual(sent.status,200,'上一环节遗留的在途不能把交回后的发送挡成「还在发送中」：'+sent.text);
    assert.deepStrictEqual(sent.body.intents.map(i=>[i.id,i.status]),[[P,'sent']],'本次实际使用的就是遗留的那条在途意图（同一编号沿用），最终 sent');
    assert.strictEqual(sent.body.summary.sent,1);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_send_intents WHERE id=?',[P])).status,'sent');
    assert.strictEqual(await externalCount(),calls + 1,'通道恰好送达一次');
    assert.strictEqual((await triageOf(U.x2,t)).summary.last_sent_intent_id,P,'详情摘要的最近送达指向它');

    // 对照：交回之后才产生的在途 pending 仍然挡（界线只排除交回之前的），且不外发
    const u = await create('交回后在途');
    assert.strictEqual((await post(U.x2,'/tasks/'+u+'/return',{reason:'needs_classification'})).status,200);
    await seedPending(u,'+0 seconds');
    const callsBefore = await externalCount();
    const blocked = await post(U.x2,'/tasks/'+u+'/notify-pm',{kind:'triage'});
    assert.strictEqual(blocked.status,409,blocked.text);
    assert.strictEqual(blocked.body.code,'SYSBUILD_ALREADY_NOTIFIED');
    assert.ok(blocked.body.message.includes('正在发送中'),blocked.body.message);
    assert.strictEqual(await externalCount(),callsBefore,'被挡的请求没有外发');
  });

  testItemDelivery('U4 N5 待确认多部门可逐人或批量提醒，换任重核、去重和本人待办均按现任负责人', () => [U.del,U.m2,U.cand], async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await H.seedParty(pid, '甲需求部', U.own, U.del);
    const second = await H.seedParty(pid, '乙需求部', U.m1, U.m2);
    await H.produceEffectiveOverall(pid);
    const node = await startDevNode(pid);
    const created = await post(U.del,'/projects/'+pid+'/tasks',{title:'新增换货接口',assignee_user_id:U.x2});
    assert.strictEqual(created.status,201,created.text);
    const taskId = created.body.task.id, taskUrl = '/tasks/'+taskId;
    const now = await post(U.pm,taskUrl+'/classify',{kind:'feature',scope_impact:'increase',disposition:'now'});
    assert.strictEqual(now.status,200,now.text);
    const impact = await post(U.x2,taskUrl+'/impact',{work_hours:12,delay_node_id:node.id,delay_days:2});
    assert.strictEqual(impact.status,200,impact.text);
    const pending = await sqlGet("SELECT id FROM sysbuild_task_confirm_rounds WHERE project_id=? AND task_id=? AND status='pending'",[pid,taskId]);
    assert.ok(pending,'本期新增且顺延生成待确认轮次');
    const rev = impact.body.task.rev, roundUrl = '/task-confirm-rounds/'+pending.id+'/notify';
    const remind = (uid,userId) => post(uid,roundUrl,{expected_rev:rev,...(userId ? {user_id:userId} : {})});
    const todo = async (uid,kind) => (await get(uid,'/my/todo')).body.items[kind].filter(r=>r.work_task_id===taskId);
    const results = () => sqlAll("SELECT recipient_user_id,status FROM sysbuild_send_intents WHERE project_id=? AND purpose='task_confirm_request' AND ref_type='task_confirm_round' AND ref_id=? ORDER BY id",[pid,pending.id]);
    assert.deepStrictEqual(await results(),[],'建轮本身不写通知意图');
    assert.strictEqual((await todo(U.pm,'task_confirm_unnotified')).length,1);
    const confirmTodo = await todo(U.del,'task_confirm');
    assert.deepStrictEqual(confirmTodo.map(t=>[t.node_id,t.round_id,t.section]),[[node.id,pending.id,'confirm']]);
    const first = await remind(U.x2,U.del);
    assert.strictEqual(first.status,200,first.text);
    assert.strictEqual(first.body.summary.sent,1);
    assert.strictEqual((await todo(U.pm,'task_confirm_unnotified')).length,1,'乙部尚未通知，PM 待办仍存在');
    const member = await addMember(pid,U.cand,{party:second.party});
    const scope = await sqlGet('SELECT scope_version_id AS id FROM sysbuild_task_confirm_rounds WHERE id=?',[pending.id]);
    await sqlRun("UPDATE sysbuild_package_versions SET status='superseded' WHERE id=?",[scope.id]);
    assert.strictEqual((await todo(U.pm,'task_confirm_unnotified')).length,0,'范围失效时不显示无法发送的 N5 待办');
    await sqlRun("UPDATE sysbuild_package_versions SET status='effective' WHERE id=?",[scope.id]);
    await sqlRun("UPDATE sysbuild_delegations SET status='revoked',revoked_at=datetime('now','localtime'),revoke_reason='夹具换任' WHERE id=? AND status='active'",[second.dlg]);
    assert.strictEqual((await todo(U.pm,'task_confirm_unnotified')).length,0,'剩余待表态部门尚无现任负责人，不显示无法发送的 N5 待办');
    await addDelegation(second.party,member,second.apt,'active');
    assert.deepStrictEqual((await todo(U.pm,'task_confirm_unnotified')).map(t=>[t.section,t.round_id]),[['notifications',pending.id]],'新负责人上任后待办恢复，直接打开通知区');
    await sqlRun('UPDATE sysbuild_projects SET pm_user_id=? WHERE id=?',[U.cand,pid]);
    assert.strictEqual((await todo(U.cand,'task_confirm_unnotified')).length,0,'唯一待提醒人是 PM 本人时不要求提醒自己');
    assert.strictEqual((await todo(U.cand,'task_confirm')).length,1,'兼任负责人的 PM 仍有本人表态入口');
    await sqlRun('UPDATE sysbuild_projects SET pm_user_id=? WHERE id=?',[U.pm,pid]);
    const changed = await remind(U.pm,U.m2);
    assert.strictEqual(changed.status,200,changed.text);
    assert.strictEqual(changed.body.summary.confirm_changed,1);
    assert.deepStrictEqual((await results()).map(r=>r.recipient_user_id),[U.del], '前任没有新意图');
    const all = await remind(U.pm);
    assert.strictEqual(all.status,200,all.text);
    assert.deepStrictEqual([all.body.summary.sent,all.body.summary.already_sent],[1,1], '只向未成功通知的现任负责人投递');
    assert.deepStrictEqual((await results()).map(r=>[r.recipient_user_id,r.status]),[[U.del,'sent'],[U.cand,'sent']]);
    assert.strictEqual((await todo(U.pm,'task_confirm_unnotified')).length,0);
    assert.strictEqual((await todo(U.m2,'task_confirm')).length,0);
    assert.strictEqual((await todo(U.cand,'task_confirm')).length,1);
  });
  // FB-2g 第三节 X6：外发替身累计次数。进程内读钉钉替身的调用记录，真实实例读平台钉钉替身日志 <数据根>/external-calls.jsonl 的行数（两边都是只增不减，被拒的请求前后差值必须为 0）
  //   预筛 M3：既没有进程内替身、也取不到数据根时返回 null（外发未核），不伪装成 0——两次都读到 0 的比较恒等，看起来像核过了。
  //   FB-2h L5（预筛）：opts.missingAsZero——只给「取外发前基线、随后断言外发确实发生」的调用点用（T_B2 第一次复核提醒前）。数据根在、日志文件还不存在时，单独跑本用例（此前没有任何外发）
  //   文件本来就不存在，返回 null 会让下面「第一次提醒确实经外发替身发出」的前置静默跳过；这个调用点按 0 作基线，随后的断言（外发之后次数 > 0）本身就是在确认替身已启用、日志已出现——
  //   替身没启用时断言会判红而不是跳过。其余调用点（被拒前后整体状态比较）仍把「文件不存在」当作外发未核（null），不拿两次 0 的恒等比较冒充核过。
  //   FB-2j 补遗四 MED-1 / MED-2：externalCount 只数发送类调用（进程内 api === 'sendMarkdownToUser'；真实实例日志行 api === '/v1.0/robot/oToMessages/batchSend'），取令牌 / 反查另计在 externalCounts().other；
  //   日志里解析不出 JSON 的行或没有 api 字段的行按「非发送类」计，不计入发送。
  //   FB-2y M3（340 M3）：不再先 existsSync 再 readFileSync（两次调用之间文件消失会抛）——直接读，ENOENT 才按「文件还不存在」处理，其余读取错误（EBUSY / EACCES / 共享冲突等）原样抛出，
  //   由观测入口 stableExternalCount 接住转成「不可读观测」（{ counts: null, stable: false, error: <错误码> }）；非观测调用（externalCount 的前置断言）仍直接抛出，不静默跳过。
  //   readFault：驱动钩子（READ_THROW_BEFORE / READ_THROW_AFTER / READ_THROW_GATE / READ_ENOENT_AFTER）装入的「接下来 remaining 次观测读取抛错」，错误码取 readFault.code（默认 EBUSY，ENOENT 场景改成 ENOENT）——
  //   抛在读取函数里，不是在返回值上覆盖；只作用于观测读取（opts.observe）。FB-2y-api2 MED-b：注入点放在 readFileSync 外层的同一个 try 里（injectReadFault 与 readFileSync 同属 try 块），
  //   这样钩子抛出的错误会真正走到下面的 catch（ENOENT 分支返回 null、其余原样抛出），而不是绕过它。进程内没有文件可读（读数来自 kit.ding.calls），所以在读 kit 读数处用同一个 try / catch 结构注入，
  //   ENOENT 的处理与文件分支一致（返回 null = 取不到记录），其余错误原样抛出——这样进程内路径也经过同一套 catch 逻辑。
  //   FB-2z-api2（345 M1 / M4）：readFault.plan = 按「本窗口第几次读取」逐次给出脚本（驱动钩子 READ_MISSING_* / READ_RISE_THEN_BACK / READ_TRUNCATE_*）：
  //     plan(i) 返回字符串 = 这一次读取抛该错误码（ENOENT 走「取不到记录」分支，其余走读取层错误）；返回函数 = 读到的接口名列表交给它改写（模拟计数回落 / 截断成空）；返回 null = 正常读取。
  //     plan 与 n（已读取次数）只在驱动钩子装入后生效，步骤结束一律清零（见 step 的 finally 与 after 读取之后）；只作用于观测读取（opts.observe）。
  const readFault = { remaining: 0, code: 'EBUSY', plan: null, n: 0 };
  //   FB-2z-api3（预筛 LOW-1）：staleFault（驱动钩子 READ_STALE_ERROR，只进程内）——跨采样登记表隔离的判别力反例：第 0 次采样读取层抛 EBUSY（由 readFault.plan 给出）并把这个错误对象存进 saved，
  //     第 1 次采样在入口（读取 try 之外）原样抛出同一个对象——登记表若跨采样持续存在，这个旧对象会被当成「日志不可读」吞掉；每次采样新建登记表时必须照常抛出（目标步骤无 [ext-step] 行）。
  const staleFault = { armed: false, n: 0, saved: null };
  const injectStaleFault = (opts) => { // 在 externalApis 入口、读取 try 之外：第 1 次采样原样抛出第 0 次采样存下的错误对象
    if (opts.observe !== true || !staleFault.armed) return;
    const i = staleFault.n;
    staleFault.n += 1;
    if (i === 1 && staleFault.saved !== null) throw staleFault.saved;
  };
  const injectReadFault = (opts) => { // 抛错类故障直接抛；改写类故障返回改写函数（调用方在读取 try 之外应用），没有故障返回 null
    if (opts.observe !== true) return null;
    if (readFault.plan !== null) {
      const step = readFault.plan(readFault.n);
      readFault.n += 1;
      if (typeof step === 'function') return step;
      if (typeof step === 'string') { const fault = new Error('模拟读取外发日志失败（驱动钩子）'); fault.code = step; if (staleFault.armed && staleFault.saved === null) staleFault.saved = fault; throw fault; }
      return null;
    }
    if (readFault.remaining > 0) {
      readFault.remaining -= 1;
      const fault = new Error('模拟读取外发日志失败（驱动钩子）');
      fault.code = readFault.code;
      throw fault;
    }
    return null;
  };
  //   FB-2z M2（343 M2）/ FB-2z-api2（345 M2）：「不可读观测」只接文件读取层自己的错误，并且只认「本次采样」里登记的错误——
  //   externalApis 里 try 包住的只有故障注入点与取原始读数（进程内取 kit.ding.calls 数组；真实实例 readFileSync），记录转换（calls.map / 按行解析）在 try 之外；
  //   在这个 try 的 catch 里抛出的非 ENOENT 错误登记进本次采样自己的登记表 opts.readLayer（每次采样新建的 WeakSet，不跨采样、不跨调用持续存在）；
  //   观测入口 stableExternalCount 只把本次采样登记过的错误转成不可读观测——读取之外原样抛出的旧错误对象（哪怕带字符串 code、哪怕以前登记过）照常抛出。
  //   路径构造（getDataDir / path.join）与记录转换里抛出的错误（哪怕带字符串 code，如 ERR_INVALID_ARG_TYPE / ENOENT）不登记，照常抛出，不被记成「日志不可读」。
  //   outsideFault：驱动钩子（READ_OUTSIDE_THROW）——在函数入口（读取 try 之外）抛一个带字符串 code 的错误；
  //   transformFault：驱动钩子（READ_TRANSFORM_THROW / READ_TRANSFORM_THROW_ENOENT，进程内）——在记录转换位置（kit 调用记录取出之后、map 之前，读取 try 之外）抛带字符串 code（含 ENOENT）的错误；
  //   pathFault：驱动钩子（READ_PATH_INVALID，真实实例）——让 getDataDir 的返回值变成「真值但类型无效」（数字），path.join 在路径构造位置抛 ERR_INVALID_ARG_TYPE；
  //   三个钩子都证明上面这条边界，各自覆盖不同的位置（入口 / 进程内记录转换 / 真实实例路径构造）。
  const rethrowReadLayer = (e, opts) => { if (opts.readLayer && e !== null && typeof e === 'object' && typeof e.code === 'string') opts.readLayer.add(e); throw e; };
  const outsideFault = { remaining: 0 };
  const transformFault = { remaining: 0, code: 'ERR_TRANSFORM' };
  const pathFault = { remaining: 0 };
  //   dirCallFault：驱动钩子（READ_GETDATADIR_THROW，FB-2z-api4 346 M4，真实实例）——T.getDataDir() 这次调用本身抛带字符串 code 的错误（pathFault 是「返回值类型无效、path.join 才抛」，两者覆盖不同位置）；
  //   异常边界若只把 getDataDir 之后的路径构造移进读取层，这条仍要照常抛出：目标步骤没有 [ext-step] 行
  const dirCallFault = { remaining: 0 };
  const injectOutsideFault = (opts) => {
    if (opts.observe === true && outsideFault.remaining > 0) {
      outsideFault.remaining -= 1;
      const fault = new Error('模拟读取之外的异常（驱动钩子）');
      fault.code = 'ERR_INVALID_ARG_TYPE';
      throw fault;
    }
  };
  const injectTransformFault = (opts) => {
    if (opts.observe === true && transformFault.remaining > 0) {
      transformFault.remaining -= 1;
      const fault = new Error('模拟记录转换抛错（驱动钩子）');
      fault.code = transformFault.code;
      throw fault;
    }
  };
  const resetObserveFaults = () => {
    readFault.remaining = 0; readFault.code = 'EBUSY'; readFault.plan = null; readFault.n = 0;
    outsideFault.remaining = 0; transformFault.remaining = 0; transformFault.code = 'ERR_TRANSFORM'; pathFault.remaining = 0; dirCallFault.remaining = 0;
    staleFault.armed = false; staleFault.n = 0; staleFault.saved = null;
  };
  const externalApis = (opts = {}) => {
    injectOutsideFault(opts); // 读取之外（函数入口，读取 try 之外）：错误不登记为读取层错误
    injectStaleFault(opts); // FB-2z-api3 LOW-1：同上，抛的是上一次采样存下的旧错误对象
    const kit = T.getKit();
    if (kit) {
      let calls; let adjust = null;
      try { adjust = injectReadFault(opts); calls = kit.ding.calls; } catch (e) { // try 里只有故障注入与取原始调用数组；记录转换在下面、try 之外
        if (e && e.code === 'ENOENT') return opts.missingAsZero === true ? [] : null;
        return rethrowReadLayer(e, opts);
      }
      injectTransformFault(opts);
      const apis = calls.map((c) => c.api);
      return adjust ? adjust(apis) : apis;
    }
    if (opts.observe === true && dirCallFault.remaining > 0) { dirCallFault.remaining -= 1; const fault = new Error('模拟 getDataDir 调用本身抛错（驱动钩子）'); fault.code = 'ERR_GETDATADIR'; throw fault; } // 驱动钩子（READ_GETDATADIR_THROW，FB-2z-api4 346 M4，真实实例）：T.getDataDir() 这一次调用本身抛带字符串 code 的错误，在读取 try 之外、不登记
    let dir = T.getDataDir ? T.getDataDir() : null;
    if (opts.observe === true && pathFault.remaining > 0) { pathFault.remaining -= 1; dir = 12345; } // 驱动钩子（READ_PATH_INVALID）：真值但类型无效，下面的路径构造必须抛 ERR_INVALID_ARG_TYPE
    if (!dir) return null;
    const file = path.join(dir, 'external-calls.jsonl'); // 路径构造：读取 try 之外
    // FB-2h T24（321 M4）：数据根在、日志文件还不存在 = 替身还没写过任何一行，这时「次数」没有可比较的基线——返回 null（外发未核），不返回 0（两次都 0 的比较恒等，看起来像核过了）。
    //   日志是平台钉钉替身按接口逐次写的（逐字段脱敏、只记正文长度，见 verify-instance-external.js），行里没有收件人 / 业务引用，所以没有「按本用例过滤」的依据，统计的是整份日志；
    //   本文件的用例各自独占临时实例里的新建项目，被拒请求前后的差值仍是「这次请求有没有外发」的判据。
    let text; let adjustReal = null;
    try { adjustReal = injectReadFault(opts); text = fs.readFileSync(file, 'utf8'); } catch (e) {
      if (e && e.code === 'ENOENT') return opts.missingAsZero === true ? [] : null;
      return rethrowReadLayer(e, opts);
    }
    const realApis = text.split('\n').filter(Boolean).map((line) => { try { return JSON.parse(line).api; } catch (_) { return undefined; } });
    return adjustReal ? adjustReal(realApis) : realApis;
  };
  //   FB-2k M3（331 M3）：三类分开计——发送类（SEND_APIS）、取令牌 / 反查（TOKEN_OR_LOOKUP_APIS）、其余的未知接口与解析失败的行（unknown，并记下接口名）。
  //   FB-2r2：现行判定规则 = 步骤开跑前本项目静止 + 三类差值都为 0 + 库内无新增（见文件头 FB-2r Q12 注释）；三类计数只是差值判定的输入，不再有「只按某一类判」或按意图归因的做法（已删除）。
  const externalCounts = (opts = {}) => {
    const apis = externalApis(opts);
    if (apis === null) return null;
    const unknownApis = apis.filter((a) => !SEND_APIS.has(a) && !TOKEN_OR_LOOKUP_APIS.has(a)).map((a) => (a === undefined ? '<解析失败或无 api 字段>' : String(a)));
    return { send: apis.filter((a) => SEND_APIS.has(a)).length, other: apis.filter((a) => TOKEN_OR_LOOKUP_APIS.has(a)).length, unknown: unknownApis.length, unknownApis };
  };
  const externalCount = (opts = {}) => { const c = externalCounts(opts); return c === null ? null : c.send; };
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  // FB-2r2 LOW-1：新增意图的 floor 取全表最大编号（不限本项目）——被拒请求若在别的项目名下写了意图，同样是被拒路径的副作用
  const maxIntentId = async () => ((await sqlGet('SELECT COALESCE(MAX(id), 0) AS m FROM sysbuild_send_intents')).m);
  const pendingIdsOf = async (pid) => (await sqlAll("SELECT id FROM sysbuild_send_intents WHERE project_id = ? AND status = 'pending' ORDER BY id", [pid])).map((r) => r.id);
  // FB-2k M1：返回 { counts, stable }——「初读 + 连续三次复读，每次与前一次相同」才 stable = true（口径见 stableCountsFrom 上方；FB-2p L2 把本条旧注释的「连续三次读数相同」改为同一口径），
  //   预算耗尽返回最后读数且 stable = false（调用方据此把「观测未完成」记成未核，不再静默当稳定）。
  //   FB-2y M3：读取抛错不退出步骤——窗口内任何一次读取抛错，整次观测按「不可读」返回 { counts: null, stable: false, error: <首个错误码> }（counts 为 null 与「取不到记录」同一处理：
  //   请求前按闸门规则记未核、不发请求；请求后继续执行库内查询与判定，库内已发现的副作用优先判红，否则未核）。
  //   FB-2y-api2 LOW-c：只接「带字符串 code 的错误」（文件系统类错误：EBUSY / EACCES / EPERM 等）；没有字符串 code 的错误（程序缺陷、TypeError 等）照旧抛出，不当成「日志不可读」吞掉。
  //   FB-2z M2（343 M2）/ FB-2z-api2（345 M2）：上一条的捕获范围收窄到「本次采样里文件读取层自己的错误」——只接本次采样的登记表（每次采样新建的 WeakSet，经 opts.readLayer 传给 externalApis）里登记过的错误，
  //     路径构造 / 记录转换里带字符串 code 的错误（如 ERR_INVALID_ARG_TYPE）与读取之外原样抛出的旧错误对象照常抛出。
  //   FB-2z M1（343 M1）/ FB-2z-api2（345 M1 / M4）：opts.baselineEstablished（只有请求后的 after 读取传 true——请求前已读到可比较的 before 基线，基线计数由 opts.baseline 传入）时，
  //     窗口内曾读不到记录（日志消失）、或读数在任一类上回落（低于基线或低于本窗口已读到的最大值）都记为「观测中断」，规则见 observeWindow 上方的注释；
  //     即使之后日志恢复、后续读数连续稳定且与基线相同，也不被稳定读数覆盖（库内检查照旧执行，库内证据优先判红，否则未核）。
  //     区分保持：请求前就持续缺失（没有基线）→ counts 为 null、未核；窗口内整段都读不到（没有读到过有效计数）→ counts 为 null、不带错误码、未核；真实空文件 → 三类零计数（不是缺失）；EBUSY 一类 → 带错误码的不可读观测。
  const stableExternalCount = async (deadline, opts = {}) => {
    const sample = () => {
      const readLayer = new WeakSet(); // 每次采样新建：分类只限本次采样
      try { const c = externalCounts({ observe: true, readLayer }); return c === null ? { status: 'missing' } : { status: 'ok', counts: c }; } catch (e) {
        if (!(e && typeof e.code === 'string' && readLayer.has(e))) throw e;
        return { status: 'error', code: e.code };
      }
    };
    return observeWindow({ sample, now: () => Date.now(), sleep, deadline, established: opts.baselineEstablished === true, baseline: opts.baseline });
  };
  const maxEventId = async (pid) => ((await sqlGet('SELECT COALESCE(MAX(id), 0) AS m FROM sysbuild_events WHERE project_id = ?', [pid])).m);
  // 本项目还没落定的意图：pending（在途发送）与 failed（补发 / 扫描可重试）——静止状态要求两者都为 0（口径见文件头 FB-2r Q12 注释）
  const openIntentsOf = async (pid) => sqlAll("SELECT id, status FROM sysbuild_send_intents WHERE project_id = ? AND status IN ('pending', 'failed') ORDER BY id", [pid]);
  // 测试参数 SYSBUILD_FB2J_SIMULATE_*（驱动 tmp/fb2/api-ext-check.js 用）：只有同时设了 SYSBUILD_FB2J_SIMULATE_STEP（步骤标签）与 SYSBUILD_FB2J_SIMULATE_CASE（T_B1 / T_B2）、且与当前步骤一致时才作用于这一步；
  //   单设某个模拟开关而不指定目标步骤不起作用（防止遗留环境变量污染正常运行）。为什么用替身层注入、不改路由造变异：被拒的 400 在进入写事务之前就拒绝，被拒的 409 在写事务内、写入之前抛出（整笔回滚），路由里没有单处 from / to 能让被拒路径外发，只能在测试替身层补记。
  //   进程内往钉钉替身调用记录追加一条，真实实例往 external-calls.jsonl 追加一行；记录带真实接口名，才会被三类计数数到。
  const simulateCall = (apiName) => {
    const kit = T.getKit();
    if (kit) { kit.ding.calls.push({ api: apiName, simulated: 'FB-2j' }); return; }
    const dir = T.getDataDir ? T.getDataDir() : null;
    if (dir) fs.appendFileSync(path.join(dir, 'external-calls.jsonl'), JSON.stringify({ api: apiName, simulated: 'FB-2j', outcome: 'stubbed' }) + '\n');
  };
  const simulateLeak = () => simulateCall(T.getKit() ? 'sendMarkdownToUser' : '/v1.0/robot/oToMessages/batchSend');
  const simulateTokenCall = () => simulateCall(T.getKit() ? 'getAccessToken' : '/gettoken');
  let stuckSeq = 0;
  const extGuard = (caseTag, pid) => {
    const steps = [];
    // FB-2p M2（334 M2）：清理可重试——每一类删除成功之后才把对应编号从清单里移除；一类失败不挡另一类（事件删除失败时意图仍会尝试删除）；
    //   失败的编号留在清单里，步骤的 finally 再调一次；仍失败则抛出带剩余编号的错误（step 的 finally 把它附进原步骤异常、不顶替主失败）。幂等：清单空时什么都不做。
    //   synthetic.failOnce / failAlways（SYSBUILD_FB2J_SIMULATE_CLEANUP_FAIL_ONCE / CLEANUP_FAIL_ALWAYS 钩子设置）：让删除语句抛错的故障注入，只在驱动场景里出现。
    const cleanupSynthetic = async (synthetic) => {
      const failures = [];
      const simulatedFailure = () => {
        if (synthetic.failAlways) return true;
        if (synthetic.failOnce) { synthetic.failOnce = false; return true; }
        return false;
      };
      if (synthetic.events.length) {
        const evs = synthetic.events.slice();
        try {
          if (simulatedFailure()) throw new Error('模拟删除失败（事件）');
          await sqlRun('DELETE FROM sysbuild_events WHERE id IN (' + evs.map(() => '?').join(',') + ')', evs);
          synthetic.events = synthetic.events.filter((id) => !evs.includes(id));
        } catch (e) { failures.push('事件 [' + evs.join(',') + ']：' + String(e && e.message).split('\n')[0]); }
      }
      if (synthetic.intents.length || synthetic.cleanupOnly.length) {
        const ownIntents = synthetic.intents.slice();
        const onlyIntents = synthetic.cleanupOnly.slice();
        const its = ownIntents.concat(onlyIntents);
        try {
          if (simulatedFailure()) throw new Error('模拟删除失败（意图）');
          await sqlRun('DELETE FROM sysbuild_send_intents WHERE id IN (' + its.map(() => '?').join(',') + ')', its);
          synthetic.intents = synthetic.intents.filter((id) => !ownIntents.includes(id));
          synthetic.cleanupOnly = synthetic.cleanupOnly.filter((id) => !onlyIntents.includes(id));
        } catch (e) { failures.push('意图 [' + its.join(',') + ']：' + String(e && e.message).split('\n')[0]); }
      }
      if (failures.length) throw new Error('合成数据清理失败，剩余 ' + failures.join('；'));
    };
    // FB-2t M4：每次清理尝试都计数（synthetic.attempts），第 1 次失败记 firstAttemptFailed；调用方（runStep 判定之后 / step 的 finally）据此保证总共最多尝试 2 次
    const attemptCleanup = async (synthetic) => {
      synthetic.attempts += 1;
      try { await cleanupSynthetic(synthetic); } catch (e) { if (synthetic.attempts === 1) synthetic.firstAttemptFailed = true; throw e; }
    };
    const hooksFor = (label) => {
      const hookOn = process.env.SYSBUILD_FB2J_SIMULATE_STEP === label && process.env.SYSBUILD_FB2J_SIMULATE_CASE === caseTag;
      return (name) => hookOn && process.env['SYSBUILD_FB2J_SIMULATE_' + name] === '1';
    };
    return {
      steps,
      // prepare（可选）在静止确认之后、取 floor 与 before 之前执行——用例的库快照基线放在这里取，不会把等待期间才落定的前序合法投递事件记进基线
      async step(label, rejection, prepare) {
        const synthetic = { intents: [], events: [], cleanupOnly: [], failOnce: false, failAlways: false, attempts: 0, firstAttemptFailed: false };
        // FB-2y L1（340 L1）：用独立布尔记录「捕获过主异常」——主异常本身可能是假值（throw null / undefined / false / ''），不能靠 if (primary) 判断，否则清理异常会顶替原始抛出值。
        let primary = null;
        let hadPrimary = false;
        try { return await runStep(label, rejection, prepare, synthetic); } catch (e) { primary = e; hadPrimary = true; throw e; } finally {
          resetObserveFaults(); // FB-2y M3：驱动钩子装入的读取故障只作用于本步骤，步骤结束一律清零并恢复默认（FB-2z-api2 预筛 LOW-3：读取之外 / 记录转换 / 路径构造 / 逐次脚本的钩子一并清零，不泄漏到下一步）
          // FB-2t M4：清理在两条路径上都至少有两次机会——正常路径：判定之后 runStep 里尝试第 1 次（失败不抛），这里是第 2 次；
          //   提前抛错路径（prepare / rejection / 查询抛错）：runStep 没走到清理，这里的第 1 次失败后在本处立刻再试第 2 次。尝试次数记在 synthetic.attempts，总共最多 2 次，日志按实际次数写。
          //   清单为空时尝试是空操作（成功、不计入失败）。两次都失败 → 原步骤异常（primary）仍是主失败，清理失败附进它的消息并记一行；没有主失败时抛出（遗留夹具数据本身就是缺陷）。
          let lastError = null;
          for (;;) {
            try { await attemptCleanup(synthetic); lastError = null; break; } catch (e2) { lastError = e2; }
            if (synthetic.attempts >= 2) break;
          }
          const remaining = { events: synthetic.events, intents: synthetic.intents.concat(synthetic.cleanupOnly) };
          if (lastError === null) {
            if (synthetic.firstAttemptFailed) console.log('[ext-cleanup] ' + JSON.stringify({ case: caseTag, step: label, firstFailed: true, retried: 'ok', attempts: synthetic.attempts, remaining }));
          } else {
            const text = '合成数据清理失败（共尝试 ' + synthetic.attempts + ' 次仍失败）：' + String(lastError && lastError.message).split('\n')[0];
            // FB-2y-api2 LOW-a：失败日志带 error（最后一次清理失败的消息首行）——主异常是 null 等假值、没法往它的消息里追加时，清理失败详情只靠这一行留存
            console.log('[ext-cleanup] ' + JSON.stringify({ case: caseTag, step: label, firstFailed: synthetic.firstAttemptFailed, retried: 'failed', attempts: synthetic.attempts, remaining, error: String(lastError && lastError.message).split('\n')[0] }));
            // 有主异常：保留原始抛出值（哪怕是假值 / 非对象），只在它是对象且消息可写时往消息里追加；追加不了（null / 原始值 / 冻结对象）就只留结构化清理日志（上一行 [ext-cleanup]），不抛新异常顶替
            if (hadPrimary) { if (primary !== null && typeof primary === 'object') { try { primary.message += '；另外' + text; } catch (_) { /* 消息不可写时保留原失败 */ } } }
            else throw new Error(caseTag + ' 步骤「' + label + '」' + text);
          }
        }
      },
      // 每个被拒步骤都必须已核；任何未核都让用例判红（原因列出步骤与理由）。至少要有一步，否则这条核对什么都没证明。
      summary() {
        const unchecked = steps.filter((s) => s.verdict === 'unchecked');
        console.log('  [' + caseTag + ' 子项] 外发核对：共 ' + steps.length + ' 步，已核 ' + (steps.length - unchecked.length) + ' 步，外发未核 ' + unchecked.length + ' 步' + (unchecked.length ? '（' + unchecked.map((s) => s.label + '：' + s.reason).join('；') + '）' : ''));
        assert.ok(steps.length > 0, caseTag + ' 至少核了一个被拒步骤的外发');
        assert.strictEqual(unchecked.length, 0, caseTag + ' 存在外发未核的被拒步骤（每个被拒步骤都必须已核）：' + unchecked.map((s) => s.label + '：' + s.reason).join('；'));
      },
    };
    async function runStep(label, rejection, prepare, synthetic) {
      const sim = hooksFor(label);
      if (sim('CLEANUP_FAIL_ONCE')) synthetic.failOnce = true;
      if (sim('CLEANUP_FAIL_ALWAYS')) synthetic.failAlways = true;
      // 起点夹具（驱动钩子，静止确认之前造）：STUCK = 一条没人会发的 pending 意图、FAILED_START = 一条 failed 意图——静止状态必须等不到；
      //   LEGIT_INFLIGHT = 一条合法在途的 pending 意图，800 毫秒后转 sent——静止确认必须等它落定，之后被拒请求照常核对、判 ok。夹具都登记进 synthetic.intents，判定之后清理。
      const seedOpen = async (status, attempts) => {
        stuckSeq += 1;
        const ins = await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts) VALUES (?, 'initiation_notice', 'package_version', ?, ?, 'dingtalk', ?, ?)", [pid, 990000000 + stuckSeq, U.del, status, attempts]);
        synthetic.intents.push(ins.lastID); // 插入后立即登记
        return ins.lastID;
      };
      if (sim('STUCK')) await seedOpen('pending', 0);
      if (sim('FAILED_START')) await seedOpen('failed', 1);
      let legitId = null;
      if (sim('LEGIT_INFLIGHT')) {
        legitId = await seedOpen('pending', 0);
        const legit = legitId;
        setTimeout(() => { sqlRun("UPDATE sysbuild_send_intents SET status = 'sent', attempts = 1 WHERE id = ?", [legit]).catch(() => {}); }, 800);
      }
      // FB-2t H1 / M2 钩子夹具：一条本项目已有的合成 sent 意图（起点就在、不新增意图编号）；之后由 PREPARE_FLIP（prepare 之后）/ PENDING_AFTER / FAILED_AFTER（被拒请求之后）改成 pending / failed，
      //   各自证明请求前最终闸门 / 请求后在途检查会拦下「既不新增意图、也不加事件、也不动外发计数」的状态改动。夹具登记进 synthetic.intents，判定之后清理。
      let seededSent = null;
      //   FB-2y：PENDING_RESTORED（请求之后改成 pending、等被拒后轮询读到它之后再恢复成 sent）、THROW_NULL（在调用被拒回调的位置注入空值拒绝，原回调不被调用；需要一条合成意图让清理有事可做）也用这条夹具。
      //   FB-2y-api2 待裁 1：FAILED_RESTORED 同理，改成 failed（轮询只读 pending 时看不到、现在轮询读 pending + failed 能读到），读到之后恢复成 sent。
      if (sim('PREPARE_FLIP') || sim('PENDING_AFTER') || sim('FAILED_AFTER') || sim('PENDING_RESTORED') || sim('FAILED_RESTORED') || sim('PENDING_THEN_FAILED') || sim('THROW_NULL')) seededSent = await seedOpen('sent', 1);
      const flipSeeded = (status) => sqlRun('UPDATE sysbuild_send_intents SET status = ? WHERE id = ?', [status, seededSent]);
      // ① 等静止：本项目没有 pending / failed 意图，且三类外发计数连续三次读数相同
      const quietDeadline = Date.now() + QUIET_WAIT_MS;
      let open = await openIntentsOf(pid);
      while (open.length > 0 && Date.now() <= quietDeadline) { await sleep(50); open = await openIntentsOf(pid); }
      let quietReason = null;
      let gateCounts = null; // FB-2z-api4 第 11 项：静止闸门窗口最终读数，before 返回后逐类比较（回落判基线失效）
      let gateUnreliable = false; // FB-2z-api4 346 L1：静止闸门窗口带请求前基线失效标记（含与读取错误同窗的情形），只用于记录诊断
      if (open.length > 0) quietReason = '本项目仍有 ' + open.length + ' 条未落定的意图（' + open.map((r) => '#' + r.id + ' ' + r.status).join('、') + '）';
      else {
        if (sim('READ_THROW_GATE')) readFault.remaining = 1; // 驱动钩子（FB-2y-api2 LOW-b）：静止闸门读取时读取函数实际抛一次 EBUSY——应记「未进入静止状态：取不到钉钉替身记录（读取日志出错：EBUSY）」、不发被拒请求
        if (sim('READ_GATE_RISE_THEN_BACK')) readFault.plan = (i) => ((i === 1 || i === 2) ? ((apis) => apis.concat(['sendMarkdownToUser'])) : null); // 驱动钩子（FB-2z-api3 待裁①）：静止闸门读数窗口内先升后回到基线并稳定——日志不是只追加，请求前基线失效
        if (sim('READ_GATE_MISSING_RECOVER')) readFault.plan = (i) => (i === 1 ? 'ENOENT' : null); // 同上：静止闸门窗口内曾读不到、随后恢复（sawMissing && sawValid）
        if (sim('READ_GATE_EBUSY_RISE')) readFault.plan = (i) => (i === 0 ? 'EBUSY' : ((i === 1 || i === 2) ? ((apis) => apis.concat(['sendMarkdownToUser'])) : null)); // 驱动钩子（FB-2z-api4 346 L1）：静止闸门窗口里读取层错误（EBUSY）与先升后回同窗——错误返回也要带 baselineUnreliable（诊断用），原因文字仍是读取错误
        if (sim('GATE_ABOVE_BEFORE')) readFault.plan = () => ((apis) => apis.concat(['sendMarkdownToUser'])); // 驱动钩子（FB-2z-api4 第 11 项）：静止闸门窗口里每次读数都比真实日志多一次发送类调用（闸门稳定在 X、窗口内无回落），随后 before 读真实日志（Y < X）——两窗口之间计数回落，请求前基线失效
        let gate = await stableExternalCount(Date.now() + 3000);
        readFault.remaining = 0; readFault.plan = null; readFault.n = 0;
        gateUnreliable = gate.baselineUnreliable === true;
        gateCounts = gate.counts;
        // 驱动钩子（FB-2r2 LOW-3）：静止闸门的两条读数分支——读不到 / 读数一直在变；各自应让该步记「未进入静止状态：…」、不跑被拒请求
        if (sim('GATE_NULL')) gate = { counts: null, stable: true };
        if (sim('GATE_UNSTABLE')) gate = { counts: gate.counts, stable: false };
        if (gate.counts === null) quietReason = '取不到钉钉替身记录' + (gate.error ? '（读取日志出错：' + gate.error + '）' : '');
        else if (gate.baselineUnreliable === true) quietReason = BASELINE_UNRELIABLE_TEXT.replace('{w}', '静止闸门'); // FB-2z-api3 待裁①：静止闸门读数窗口内日志回落 / 出现过缺失（FB-2z-api4 A21 改措辞）
        else if (!gate.stable) quietReason = '外发计数在 3 秒内没有连续三次读数相同';
      }
      let record;
      let result;
      let rejectionCalls = 0; // FB-2t M3：本步骤调用 rejection() 的次数（闸门失败 / prepare 判红 / 请求前基线失效为 0，正常核对为 1），写进 record 供驱动逐场景核对
      if (quietReason !== null) {
        record = Object.assign({ case: caseTag, step: label, label, quiet: false, verdict: 'unchecked', reason: '未进入静止状态：' + quietReason, rejectionCalls: 0, sendDiff: null, otherDiff: null, unknownDiff: null, newIntents: null, deliveries: null, stable: null }, gateUnreliable ? { baselineUnreliable: true } : {});
      } else {
        // ② prepare（rebase / 断言不变）→ floor → before（稳定读数）→ 请求前最终闸门 → 被拒请求
        //   prepare 应当只读（FB-2r2 LOW-2 / FB-2t M2 / FB-2y L2）：prepare 前后各取一次全表意图最大编号与本项目事件最大编号，不相等 = 准备阶段前后最大编号发生变化，
        //   否则 prepare 若写了行，它写下的行会落在 floor 之外、被当成被拒请求的副作用（或反过来被吞进基线）；这一步判红，不跑被拒请求。只比较这两个最大编号，范围与措辞见文件头注释。
        const preFloor = await maxIntentId();
        const preEventFloor = await maxEventId(pid);
        if (typeof prepare === 'function') await prepare();
        if (sim('PREPARE_WRITE')) { // 驱动钩子（FB-2r2 LOW-2）：模拟 prepare 写了库——补一条合成意图（判定之后清理）
          stuckSeq += 1;
          const pw = await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts) VALUES (?, 'initiation_notice', 'package_version', ?, ?, 'dingtalk', 'sent', 1)", [pid, 960000000 + stuckSeq, U.del]);
          synthetic.intents.push(pw.lastID);
        }
        if (sim('EARLY_THROW')) { // 驱动钩子（FB-2t M4）：夹具已插入、prepare 之后提前抛错——走「提前抛错路径」的清理（step 的 finally 里第 1 次、失败后立刻第 2 次）
          stuckSeq += 1;
          const et = await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts) VALUES (?, 'initiation_notice', 'package_version', ?, ?, 'dingtalk', 'sent', 1)", [pid, 930000000 + stuckSeq, U.del]);
          synthetic.intents.push(et.lastID);
          throw new Error('模拟提前抛错（夹具已插入）');
        }
        if (sim('PREPARE_FLIP')) await flipSeeded('pending'); // 驱动钩子（FB-2t M2）：prepare 把已有意图改成 pending（不新增编号）——prepare 前后最大编号比较看不到，请求前最终闸门必须拦下
        const floor = await maxIntentId();
        const eventFloor = await maxEventId(pid);
        if (floor !== preFloor || eventFloor !== preEventFloor) {
          record = { case: caseTag, step: label, label, quiet: true, floor, eventFloor, verdict: 'red', reason: '准备阶段前后最大编号发生变化（只比较两个最大编号）：全表意图 floor ' + preFloor + ' → ' + floor + '、本项目事件 floor ' + preEventFloor + ' → ' + eventFloor + '；被拒请求未发出', prepareWrote: true, // prepareWrote 字段名保留（驱动依赖）：只表示「准备阶段前后最大编号发生变化」，不归因于 prepare 写了库（FB-2y-api2 LOW-d）
 rejectionCalls: 0, sendDiff: null, otherDiff: null, unknownDiff: null, newIntents: null, deliveries: null, stable: null };
        } else {
        if (sim('READ_THROW_BEFORE')) readFault.remaining = 1; // 驱动钩子（FB-2y M3）：before 读取时读取函数实际抛一次 EBUSY（不是在返回值上覆盖）——请求前闸门应记未核、不发被拒请求
        if (sim('READ_BEFORE_RISE_THEN_BACK')) readFault.plan = (i) => ((i === 1 || i === 2) ? ((apis) => apis.concat(['sendMarkdownToUser'])) : null); // 驱动钩子（FB-2z-api3 待裁①）：before 读数窗口内先升后回到基线并稳定
        if (sim('READ_BEFORE_MISSING_RECOVER')) readFault.plan = (i) => (i === 1 ? 'ENOENT' : null); // 同上：before 读数窗口内曾读不到、随后恢复
        if (sim('READ_BEFORE_EBUSY_RISE')) readFault.plan = (i) => (i === 0 ? 'EBUSY' : ((i === 1 || i === 2) ? ((apis) => apis.concat(['sendMarkdownToUser'])) : null)); // 驱动钩子（FB-2z-api4 346 L1）：before 读数窗口里 EBUSY 与先升后回同窗——错误返回带 baselineUnreliable（诊断用），原因文字仍是读取错误
        let beforeRead = await stableExternalCount(Date.now() + 3000);
        readFault.remaining = 0; readFault.plan = null; readFault.n = 0;
        if (sim('UNSTABLE')) beforeRead = { counts: beforeRead.counts, stable: false }; // 模拟「读数一直在变」（stableCountsFrom 自身由驱动的受控时钟单测覆盖）
        if (sim('NULL_BEFORE')) beforeRead = { counts: null, stable: true }; // 模拟 before 读不到
        if (sim('BEFORE_GATE_OPEN')) await seedOpen('pending', 0); // 驱动钩子（FB-2t M1）：before 读完之后、最终闸门之前本项目又出现一条 pending 意图（编号在 floor 之后）
        // ②b 请求前最终闸门（FB-2t M1）：本项目没有 pending / failed 意图，且 before 可读且稳定——否则基线已失效，不发被拒请求、记未核
        const openBeforeRequest = await openIntentsOf(pid);
        const gateReasons = [];
        if (openBeforeRequest.length > 0) gateReasons.push('本项目有 ' + openBeforeRequest.length + ' 条未落定的意图（' + openBeforeRequest.map((r) => '#' + r.id + ' ' + r.status).join('、') + '）');
        if (beforeRead.counts === null) gateReasons.push('取不到钉钉替身记录（before 读不到' + (beforeRead.error ? '：读取日志出错 ' + beforeRead.error : '') + '）');
        else if (beforeRead.baselineUnreliable === true) gateReasons.push(BASELINE_UNRELIABLE_TEXT.replace('{w}', 'before')); // FB-2z-api3 待裁①：before 读数窗口内日志回落 / 出现过缺失（FB-2z-api4 A21 改措辞）
        else if (beforeRead.stable !== true) gateReasons.push('外发计数没有连续三次读数相同（before）');
        let betweenDrop = []; // FB-2z-api4 第 11 项：静止闸门最终读数与 before 读数之间回落的类名
        if (beforeRead.counts !== null) {
          betweenDrop = countsBelowGate(gateCounts, beforeRead.counts);
          if (betweenDrop.length > 0) gateReasons.push(BETWEEN_WINDOWS_DROP_TEXT + '：' + betweenDrop.map((k) => k + ' ' + gateCounts[k] + ' → ' + beforeRead.counts[k]).join('、'));
        }
        if (gateReasons.length > 0) {
          record = { case: caseTag, step: label, label, quiet: true, floor, eventFloor, verdict: 'unchecked', reason: '请求前基线失效：' + gateReasons.join('；') + '；被拒请求未发出', baselineInvalid: true, readError: beforeRead.error || null, rejectionCalls: 0, sendDiff: null, otherDiff: null, unknownDiff: null, newIntents: null, deliveries: null, stable: beforeRead.stable === true };
          if (beforeRead.baselineUnreliable === true || betweenDrop.length > 0) record.baselineUnreliable = true; // FB-2z-api4 346 L1：诊断标记（含与读取错误同窗的情形）；第 11 项：闸门与 before 之间回落也带
        } else {
        // FB-2t M3：LEGIT_INFLIGHT 钩子下，发请求之前读合成的合法在途意图当前状态记进 record——证明请求确实等到它落定（sent）之后才发出
        const legitStatusAtRequest = legitId === null ? undefined : (await sqlGet('SELECT status FROM sysbuild_send_intents WHERE id = ?', [legitId])).status;
        rejectionCalls += 1; // FB-2t M3：调用 rejection() 的次数进 record，驱动逐场景核对 0 / 1
        result = sim('THROW_NULL') ? await Promise.reject(null) : await rejection(); // 驱动钩子（FB-2y L1，FB-2z L1 改说明）：在调用被拒回调的位置注入空值拒绝（Promise.reject(null)），原回调 rejection() 不被调用（上一行的调用计数已累加）；原始值是假值，配合清理两次都失败，用例失败原因必须仍是原始值
        if (sim('PENDING_RESTORED')) await flipSeeded('pending'); // 驱动钩子（FB-2y H1）：同 PENDING_AFTER，但下面等 pending 的轮询读到它之后立刻恢复成 sent——末次复查看不到，轮询读到的编号必须仍判红
        if (sim('PENDING_THEN_FAILED')) await flipSeeded('pending'); // 驱动钩子（FB-2y-api2 LOW-d）：请求之后改成 pending，轮询读到 pending 之后改成 failed（不恢复）——末次复查读到 failed，原因里要注明「（轮询中曾为 pending）」
        if (sim('FAILED_RESTORED')) await flipSeeded('failed'); // 驱动钩子（FB-2y-api2 待裁 1）：请求之后改成 failed——轮询读到之后立刻恢复成 sent（轮询退出条件只看 pending，所以第一次轮询读完就退出）
        if (sim('PENDING_AFTER')) await flipSeeded('pending'); // 驱动钩子（FB-2t H1）：请求之后把本项目已有意图改回 pending（不新增意图 / 事件、不动外发计数）——请求后在途检查必须判红
        if (sim('FAILED_AFTER')) await flipSeeded('failed'); // 同上，改成 failed
        // 驱动钩子（被拒请求之后）：往替身层 / 库里补一条副作用，只用来证明对应分支判红；合成数据判定之后删除
        if (sim('LEAK')) simulateLeak();
        if (sim('TOKEN_ONLY')) simulateTokenCall();
        if (sim('UNKNOWN_API')) simulateCall('/some/unknown/api');
        if (sim('NEW_REAL_INTENT')) { // 非合成意图（已发送、没有投递事件）：只用 cleanupOnly 登记清理，不进 synthetic.intents（不被排除）
          stuckSeq += 1;
          const nri = await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts) VALUES (?, 'initiation_notice', 'package_version', ?, ?, 'dingtalk', 'sent', 1)", [pid, 950000000 + stuckSeq, U.del]);
          synthetic.cleanupOnly.push(nri.lastID);
        }
        if (sim('DELIVERY_EVENT')) { // 一条投递事件（不新增意图、不动外发计数）
          const ev = await sqlRun("INSERT INTO sysbuild_events (project_id, object_type, object_id, event_type, payload_json, operator_id, operator_name) VALUES (?, 'send_intent', 0, 'send_intent_attempted', '{}', 1, 'fb2r')", [pid]);
          synthetic.events.push(ev.lastID);
        }
        if (sim('OTHER_EVENT')) { // FB-2r2 LOW-1：本项目的非投递类事件（事件类型不是 send_intent_attempted）同样算被拒请求的库内新增
          const ev2 = await sqlRun("INSERT INTO sysbuild_events (project_id, object_type, object_id, event_type, payload_json, operator_id, operator_name) VALUES (?, 'project', 0, 'fb_other_event', '{}', 1, 'fb2r')", [pid]);
          synthetic.events.push(ev2.lastID);
        }
        if (sim('OTHER_PROJECT_INTENT')) { // FB-2r2 LOW-1：别的项目名下新增的意图（全表 floor 才看得到）；非合成（不排除），只登记清理
          const other = await H.newProject('inhouse');
          stuckSeq += 1;
          const opi = await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts) VALUES (?, 'initiation_notice', 'package_version', ?, ?, 'dingtalk', 'sent', 1)", [other, 940000000 + stuckSeq, U.del]);
          synthetic.cleanupOnly.push(opi.lastID);
        }
        // ③ 等本项目 pending 清空，读 after（稳定读数），查库
        //   FB-2y H1 / FB-2y-api2 待裁 1：轮询每次读本项目 pending + failed（openIntentsOf），读到的未落定意图编号累计进 seenOpenAfter（id → 读到过的状态集合，不丢）；
        //   循环退出条件仍只看 pending（读到的 pending 为空，或超过等待预算）——failed 不会自己变好，不拿它拖长等待。
        const waitDeadline = Date.now() + EXTERNAL_WAIT_MS;
        const seenOpenAfter = new Map();
        for (;;) {
          const polled = await openIntentsOf(pid);
          for (const r of polled) { if (!seenOpenAfter.has(r.id)) seenOpenAfter.set(r.id, new Set()); seenOpenAfter.get(r.id).add(r.status); }
          if (sim('PENDING_THEN_FAILED') && polled.some((r) => r.id === seededSent && r.status === 'pending')) await flipSeeded('failed');
          if ((sim('PENDING_RESTORED') || sim('FAILED_RESTORED')) && polled.some((r) => r.id === seededSent)) await flipSeeded('sent'); // 驱动钩子（FB-2y H1）：轮询读到之后才恢复，保证「读到过、末次复查没有」的时序是确定的
          if (!(polled.some((r) => r.status === 'pending') && Date.now() <= waitDeadline)) break;
          await sleep(50);
        }
        if (sim('READ_THROW_AFTER')) readFault.remaining = 1; // 驱动钩子（FB-2y M3）：after 读取时读取函数实际抛一次 EBUSY——不退出步骤，继续库内查询与判定
        if (sim('READ_ENOENT_AFTER')) { readFault.code = 'ENOENT'; readFault.remaining = 1000; } // 驱动钩子（FB-2y-api2 MED-b）：after 读取窗口内日志「一直不存在」（ENOENT 持续命中，走 externalApis 的 ENOENT 分支返回 null）——after 为 null、不带错误码、判未核
        if (sim('READ_THROW_NOCODE')) { readFault.code = undefined; readFault.remaining = 1; } // 驱动钩子（FB-2y-api3 LOW-3）：after 读取抛一个没有 code 的错误（模拟程序缺陷）——stableExternalCount 只接带字符串 code 的错误，这个必须照旧抛出：该步没有 [ext-step] 行、用例在此步中止、失败文字是注入的错误消息
        if (sim('READ_ENOENT_ONCE_AFTER')) { readFault.code = 'ENOENT'; readFault.remaining = 1; } // 驱动钩子（FB-2z M1）：after 读取窗口内日志只消失一次（第一次读 ENOENT 返回 null），之后恢复、读数与基线相同——必须仍记观测中断（ENOENT）、判未核，不被之后的稳定读数覆盖
        if (sim('READ_OUTSIDE_THROW')) outsideFault.remaining = 1; // 驱动钩子（FB-2z M2）：after 读取窗口内在函数入口（读取 try 之外）抛一个带字符串 code（ERR_INVALID_ARG_TYPE）的错误——必须照常抛出，不被记成日志不可读：该步没有 [ext-step] 行、失败文字是注入的错误消息
        if (sim('READ_TRANSFORM_THROW')) { transformFault.remaining = 1; transformFault.code = 'ERR_TRANSFORM'; } // 驱动钩子（FB-2z-api2 M2，进程内）：after 读取窗口内记录转换位置（读取 try 之外）抛带字符串 code 的错误——必须照常抛出
        if (sim('READ_TRANSFORM_THROW_ENOENT')) { transformFault.remaining = 1; transformFault.code = 'ENOENT'; } // 同上，错误码恰为 ENOENT：记录转换若在读取 try 内会被当成「取不到记录」，必须照常抛出
        if (sim('READ_GETDATADIR_THROW')) dirCallFault.remaining = 1; // 驱动钩子（FB-2z-api4 346 M4，真实实例）：after 读取时 T.getDataDir() 这次调用本身抛带字符串 code（ERR_GETDATADIR）的错误——必须照常抛出：目标步骤没有 [ext-step] 行
        if (sim('READ_PATH_INVALID')) pathFault.remaining = 1; // 驱动钩子（FB-2z-api2 M3，真实实例）：after 读取时 getDataDir 返回真值但类型无效的值，路径构造（path.join）抛 ERR_INVALID_ARG_TYPE——必须照常抛出
        // 驱动钩子（FB-2z-api2 M1 / M4）：after 读取窗口内的逐次读取脚本（plan(i) = 本窗口第 i 次读取；字符串 = 抛该错误码；函数 = 改写读到的接口名列表；null = 正常）。
        //   故障之外的读取都读到与基线相同的计数；「读到与基线相同的计数」由 record.afterLast 证明（见驱动）。
        if (sim('READ_MISSING_LATE')) readFault.plan = (i) => (i >= 3 ? 'ENOENT' : null); // 前三次正常读到、之后日志一直读不到（末段才缺失、末次读数为空）
        if (sim('READ_MISSING_RECOVER_MISS')) readFault.plan = (i) => (i === 0 || i >= 3 ? 'ENOENT' : null); // 缺失 → 恢复（第 1、2 次读到）→ 再缺失（第 3 次起一直读不到）
        if (sim('READ_MISSING_WITH_EBUSY')) readFault.plan = (i) => (i === 0 ? 'ENOENT' : (i === 1 ? 'EBUSY' : null)); // 缺失与 EBUSY 同窗，之后恢复读到与基线相同的计数
        if (sim('READ_RISE_THEN_BACK')) readFault.plan = (i) => ((i === 1 || i === 2) ? ((apis) => apis.concat(['sendMarkdownToUser'])) : null); // 先升（第 1、2 次多一条发送类）后回到基线并稳定
        if (sim('READ_TRUNCATE_RECOVER')) readFault.plan = (i) => ((i === 1 || i === 2) ? (() => []) : null); // 截断成空（第 1、2 次读到空列表）后恢复为基线
        if (sim('READ_TRUNCATE_STAY')) readFault.plan = (i) => (i >= 1 ? (() => []) : null); // 截断成空后一直为空（最终读数低于基线）：必须仍按差值判红，不降为未核
        if (sim('READ_STALE_ERROR')) { staleFault.armed = true; staleFault.n = 0; staleFault.saved = null; readFault.plan = (i) => (i === 0 ? 'EBUSY' : null); } // 驱动钩子（FB-2z-api3 LOW-1，进程内）：第 0 次采样读取层抛 EBUSY 并存下该对象，第 1 次采样在入口原样抛出同一对象——必须照常抛出（登记表每次采样新建），目标步骤无 [ext-step] 行
        let afterRead = await stableExternalCount(Math.max(waitDeadline, Date.now() + 3000), { baselineEstablished: beforeRead.counts !== null, baseline: beforeRead.counts });
        resetObserveFaults();
        if (sim('NULL_AFTER')) afterRead = { counts: null, stable: true }; // 模拟 after 读不到（真实实例里日志读不到的形态）
        if (sim('BASELINE_UNRELIABLE_AFTER')) afterRead = { counts: beforeRead.counts, stable: true, baselineUnreliable: true, lastCounts: beforeRead.counts }; // 驱动钩子（FB-2z-api4 预筛 LOW-7）：模拟 after 结果带请求前基线失效标记、读数与基线相同——判定本应是 ok，必须被强制改为未核
        if (sim('INTERRUPTED_OK')) afterRead = { counts: beforeRead.counts, stable: true, interrupted: true, lastCounts: beforeRead.counts }; // 驱动钩子（FB-2z-api3 MED-1 调用方不变量）：模拟观测中断却带着与基线相同的读数（本应只可能是判 ok 的组合）——记录里 interrupted && ok 必须被强制改为未核
        // FB-2t H1：请求后在途检查——等 pending 的轮询可能是超时退出的，读 after 之后再查一次本项目 pending / failed：请求发出前项目是静止的（②b 闸门），
        //   这时又有未落定的意图 = 窗口内观测到的副作用，不论是新增的还是已有意图被改回去的，一律 red（不降为未核）。
        const openAfterRows = await openIntentsOf(pid);
        const syntheticIntentIds = new Set(synthetic.intents);
        // FB-2r2 LOW-1：新增意图 = 全表 id > floor（不限本项目，合成夹具按编号排除）；新增事件 = 本项目 id > eventFloor 的任何事件（不限事件类型）。
        //   记录字段名 deliveries 沿用（驱动按它核对），含义是「本项目窗口内新增事件数」。
        const newIntentRows = (await sqlAll('SELECT id FROM sysbuild_send_intents WHERE id > ? ORDER BY id', [floor])).filter((r) => !syntheticIntentIds.has(r.id));
        const deliveries = (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id = ? AND id > ?', [pid, eventFloor])).n;
        const bc = beforeRead.counts; const ac = afterRead.counts;
        const readable = bc !== null && ac !== null;
        const stable = beforeRead.stable === true && afterRead.stable === true;
        let verdict = judgeRejected({ before: bc, after: ac, stable, newIntents: newIntentRows.length, deliveries, openAfter: openAfterRows.length, pendingSeen: seenOpenAfter.size });
        //   FB-2z-api3（预筛 MED-1）调用方不变量：观测中断（interrupted）的记录不得判已核——interrupted && verdict === 'ok' 时强制改为未核（unchecked），原因里写明「观测中断不得判已核」；
        //   red 保持（库内 / 差值证据不降级）。正常路径里 observeWindow 对中断窗口只会给出 counts: null 或与基线不同的读数，这条是防止窗口函数日后改动让中断窗口悄悄判成已核的第二道闸。
        let forcedUnchecked = false;
        let forcedReason = null;
        if (afterRead.interrupted === true && verdict === 'ok') { verdict = 'unchecked'; forcedUnchecked = true; forcedReason = '观测中断不得判已核（after 观测中断（窗口内曾读不到记录或计数回落），读数与基线相同也不判已核）'; }
        //   FB-2z-api4（预筛 LOW-7）：after 读取带着请求前基线失效标记（baselineUnreliable，正常路径里 after 恒传 established = true、标记不可达）却判了 ok 时同样强制改未核——
        //   与上一条同写法：red 保持，只拦「ok」；标记不可达不等于可以不拦（窗口函数日后改动时的第二道闸）。
        else if (afterRead.baselineUnreliable === true && verdict === 'ok') { verdict = 'unchecked'; forcedUnchecked = true; forcedReason = '基线失效不得判已核（after 观测结果带请求前基线失效标记，读数与基线相同也不判已核）'; }
        //   FB-2z-api2（预筛 LOW-1）：观测中断时原因写「观测中断（窗口内曾读不到记录或计数回落）」，不再写成「读取日志出错 ENOENT」（ENOENT 在这里是「记录读不到」的占位码，不是读取错误）；
        //   真有读取层错误码（EBUSY 一类）时附在后面。after 读不到的说明按「中断 / 读不到」分写。
        const interruptedAfter = afterRead.interrupted === true;
        const realReadError = afterRead.error && !(interruptedAfter && afterRead.error === 'ENOENT') ? afterRead.error : null;
        const readErrorNote = realReadError ? '：读取日志出错 ' + realReadError : '';
        const unreadableWord = interruptedAfter && bc !== null ? '观测中断（窗口内曾读不到记录或计数回落）' : '读不到';
        const openAfterIds = new Set(openAfterRows.map((r) => r.id));
        const pendingSeenOnly = [...seenOpenAfter.keys()].filter((id) => !openAfterIds.has(id)); // 轮询读到过、末次复查已不在的编号（仍在的编号已在下面「末次复查」原因里列出）
        // 末次复查仍在、但轮询中读到过不同状态的编号（例如轮询读到 pending、末次复查已是 failed）：在末次复查那条里注明（FB-2y-api2 LOW-d）
        const seenAs = (r) => { const was = [...(seenOpenAfter.get(r.id) || [])].filter((s) => s !== r.status); return was.length ? '（轮询中曾为 ' + was.join(' / ') + '）' : ''; };
        const sendDiff = readable ? ac.send - bc.send : null;
        const otherDiff = readable ? ac.other - bc.other : null;
        const unknownDiff = readable ? ac.unknown - bc.unknown : null;
        const unknownNames = readable ? ac.unknownApis.slice(bc.unknown) : [];
        const reasons = [];
        if (verdict === 'red') {
          if (readable && (sendDiff !== 0 || otherDiff !== 0 || unknownDiff !== 0)) reasons.push('窗口内观测到外发：发送类差值 ' + sendDiff + '、取令牌 / 反查类差值 ' + otherDiff + '、未知接口差值 ' + unknownDiff + (unknownNames.length ? '（' + unknownNames.join(' / ') + '）' : ''));
          if (newIntentRows.length > 0 || deliveries > 0) reasons.push('窗口内观测到库内新增：全表窗口内新增意图 ' + newIntentRows.length + ' 条（#' + newIntentRows.map((r) => r.id).join('、#') + '）、本项目新增事件 ' + deliveries + ' 条');
          if (openAfterRows.length > 0) reasons.push('窗口内观测到请求之后本项目出现未落定的意图：' + openAfterRows.map((r) => '#' + r.id + ' ' + r.status + seenAs(r)).join('、'));
          if (pendingSeenOnly.length > 0) reasons.push('窗口内观测到请求之后本项目出现未落定的意图（轮询中读到）：' + pendingSeenOnly.map((id) => '#' + id + ' ' + [...seenOpenAfter.get(id)].join(' / ')).join('、'));
          if (!readable) reasons.push('外发读数不可用（' + (bc === null ? 'before' : 'after') + ' ' + unreadableWord + readErrorNote + '），以上为库内证据');
        } else if (verdict === 'unchecked') {
          if (forcedUnchecked) reasons.push(forcedReason);
          else reasons.push(!readable ? '取不到钉钉替身记录（' + (bc === null ? 'before' : 'after') + ' ' + unreadableWord + readErrorNote + '）' : '外发计数未连续三次读数相同（' + (beforeRead.stable ? '' : 'before') + (afterRead.stable ? '' : (beforeRead.stable ? '' : '、') + 'after') + '）');
        }
        record = { case: caseTag, step: label, label, quiet: true, floor, eventFloor, verdict, reason: reasons.length ? reasons.join('；') + (verdict === 'red' && interruptedAfter && readable ? '（观测中断：窗口内计数回落）' : '') : null, rejectionCalls, openAfter: openAfterRows.length, pendingSeen: seenOpenAfter.size, pendingSeenIds: [...seenOpenAfter.keys()], readError: afterRead.error || null, interrupted: interruptedAfter, beforeCounts: compactCounts(bc), afterLast: compactCounts(afterRead.lastCounts), legitStatusAtRequest, sendDiff, otherDiff, unknownDiff, newIntents: newIntentRows.length, deliveries, stable };
        if (afterRead.baselineUnreliable === true) record.baselineUnreliable = true; // FB-2z-api4 预筛 LOW-7：记录里留下标记，驱动据此核对（正常路径不可达，只有钩子 BASELINE_UNRELIABLE_AFTER 能造出）
        }
        }
      }
      steps.push(record);
      // 合成数据在判定之后立刻删除（红 / 未核 / 已核都先清理再抛错或返回），后续步骤与用例自己的整体状态比较不受污染。
      //   这一次是第 1 次尝试，失败不抛（会顶替下面要抛的判红断言）——失败的编号留在清单里，step 的 finally 立刻再试第 2 次；仍失败时附进原异常
      try { await attemptCleanup(synthetic); } catch (e) { console.log('  [合成数据清理失败，稍后重试] ' + caseTag + ' 步骤「' + label + '」：' + String(e && e.message).split('\n')[0]); }
      // 每步一行结构化判定，驱动按用例与步骤解析它逐项核对
      console.log('[ext-step] ' + JSON.stringify(record));
      if (record.verdict === 'red') throw new assert.AssertionError({ message: caseTag + ' 步骤「' + label + '」' + record.reason + ' ' + JSON.stringify(record) });
      if (record.verdict === 'unchecked') {
        externalSkippedTotal += 1;
        console.log('  [外发未核] ' + caseTag + ' 步骤「' + label + '」：' + record.reason);
      } else externalCheckedTotal += 1;
      return result;
    }
  };
  // 立项通知被拒前后的整体状态：内容包与版本（编号、状态、快照）、确认任务及其修订、发送意图关键字段（不含会随投递变化的状态 / 次数）、外发次数
  const initiationState = async (pid) => ({
    packages: await sqlAll('SELECT id, type FROM sysbuild_packages WHERE project_id = ? ORDER BY id', [pid]),
    // FB-2h T23（321 M3）：版本带 updated_at（被拒的请求原地改了版本行、哪怕快照文本没变也能看出来），另纳入本项目全部事件（被拒请求不得写任何事件）
    versions: await sqlAll('SELECT v.id, v.package_id, v.version_no, v.status, v.snapshot_json, v.updated_at FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ? ORDER BY v.id', [pid]),
    events: await sqlAll('SELECT id, object_type, object_id, event_type, operator_id FROM sysbuild_events WHERE project_id = ? ORDER BY id', [pid]),
    tasks: await sqlAll('SELECT id, object_type, object_id, object_version_id, purpose, party_id FROM sysbuild_confirm_tasks WHERE project_id = ? ORDER BY id', [pid]),
    revisions: await sqlAll('SELECT r.id, r.task_id, r.rev_no, r.required_member_id, r.status FROM sysbuild_confirm_task_revisions r JOIN sysbuild_confirm_tasks t ON t.id = r.task_id WHERE t.project_id = ? ORDER BY r.id', [pid]),
    intents: await sqlAll('SELECT id, purpose, ref_type, ref_id, recipient_user_id FROM sysbuild_send_intents WHERE project_id = ? ORDER BY id', [pid]),
    // FB-2j 328 H1：外发次数不再放进这份快照（快照整体比较时一份在途发送会让它误红、而超时置 null 又会静默放过）；外发由 extGuard.step 按步骤单独核对
  });

  test(T_TASK, async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const devNode = await startDevNode(pid);
    const mkTask = (uid, assignee, title) => post(uid, '/nodes/' + devNode.id + '/tasks', { title: title || '修正导出表头', assignee_user_id: assignee });
    const submit = (uid, id, extra) => post(uid, '/tasks/' + id + '/submit-review', { text: '已修正导出表头并部署到测试环境，请核对。', ...extra });
    const review = (uid, id, sid, body) => post(uid, '/tasks/' + id + '/review', { expected_submission_event_id: sid, ...body });
    const sidOf = (r) => r.body.task.review.latest_submission.event_id;

    // Q5：建任务 = PM / 平台管理员，或非只读的本项目成员；非成员的普通 admin、只读账号不能建
    expectErr(await mkTask(U.admin, U.x2), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await mkTask(U.ro, U.x2), 403, 'SYSBUILD_FORBIDDEN');
    const byMember = await mkTask(U.m1, U.x2);
    assert.strictEqual(byMember.status, 201, byMember.text);
    const byDev = await mkTask(U.x1, U.x2);
    assert.strictEqual(byDev.status, 201, byDev.text);
    const byPm = await mkTask(U.pm, U.x2);
    assert.strictEqual(byPm.status, 201, byPm.text);

    // B2：首次提交可不带复核事件；待复核期间不能重提，退回后须绑定最新的复核事件。
    const t1 = byMember.body.task.id;
    const s1 = await submit(U.x2, t1);
    assert.strictEqual(s1.status, 200, s1.text);
    const sid1 = sidOf(s1);
    assert.strictEqual(s1.body.task.review.latest_review_event_id, sid1, 'H2：首次提交后「最新复核状态事件」就是这次提交');
    const dup = await submit(U.x2, t1);
    expectErr(dup, 409, 'SYSBUILD_STATE', '待复核期间不能再次提交');
    expectErr(await submit(U.x2, t1, { expected_review_event_id: sid1 }), 409, 'SYSBUILD_STATE', '即使带当前事件也须先完成复核');
    expectErr(await submit(U.x2, t1, { expected_review_event_id: sid1 + 1000 }), 409, 'SYSBUILD_STATE');
    expectErr(await submit(U.x2, t1, { expected_review_event_id: null }), 409, 'SYSBUILD_STATE'); // 显式传 null = 声称「还没有复核事件」，已有事件时一样不一致
    const oldName = await submit(U.x2, t1, { expected_submission_event_id: sid1 });
    assert.deepStrictEqual([oldName.status, oldName.body.code], [400, 'SYSBUILD_INVALID_INPUT'], '再提交不再接受旧字段名');
    const missingSid = await post(U.del, '/tasks/' + t1 + '/review', { decision: 'approve' });
    assert.deepStrictEqual([missingSid.status, missingSid.body.code, missingSid.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_submission_event_id'], '复核必带本轮提交事件编号');
    expectErr(await review(U.m1, t1, sid1 + 1000, { decision: 'approve' }), 409, 'SYSBUILD_STATE');
    const rejected1 = await review(U.m1, t1, sid1, { decision: 'reject', text: '测试环境导出仍缺部门名称列，请补齐后再提交' });
    assert.strictEqual(rejected1.status, 200);
    const rejEvent1 = rejected1.body.task.review.latest_review_event_id;
    assert.ok(rejEvent1 > sid1, 'H2：退回推进「最新复核状态事件」，而提交事件编号不变');
    assert.strictEqual(rejected1.body.task.review.latest_submission.event_id, sid1);
    // H2：待复核期间打开的表单、退回之后才发出的再提交（还带着退回前的编号）→ 409，不开新一轮；省略编号同样不行；带最新编号才成
    expectErr(await submit(U.x2, t1, { expected_review_event_id: sid1 }), 409, 'SYSBUILD_STATE');
    const omitted = await submit(U.x2, t1);
    assert.deepStrictEqual([omitted.status, omitted.body.code, omitted.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_review_event_id'], '退回之后再提交也必带最新复核状态事件编号');
    assert.strictEqual((await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_events WHERE object_type = 'work_task' AND object_id = ? AND event_type = 'work_task_review_submitted'", [t1])).n, 1, '被拒的再提交不新增提交事件');
    const s2 = await submit(U.x2, t1, { expected_review_event_id: rejEvent1 });
    assert.strictEqual(s2.status, 200, s2.text);
    const sid2 = sidOf(s2);
    assert.notStrictEqual(sid2, sid1);
    assert.strictEqual(s2.body.task.review.latest_review_event_id, sid2);
    expectErr(await review(U.m1, t1, sid1, { decision: 'approve' }), 409, 'SYSBUILD_STATE'); // 旧页面的验收不能落到新一轮上
    const view1 = await get(U.m1, '/tasks/' + t1);
    assert.strictEqual(view1.body.task.actions.review, true, 'F12：提出人可验收');
    assert.strictEqual((await get(U.del, '/tasks/' + t1)).body.task.actions.review, false, 'F12：需求方其他成员不能验收');

    // F12（补充方案 v1.1，用户 12-10）：只有提出人验收；办理人、PM、需求方其他成员、开发方、普通 admin、只读账号都不能
    for (const [who, label] of [[U.x2, '办理人本人'], [U.x1, '开发方领导'], [U.admin, '非成员普通 admin'], [U.ro, '只读账号'], [U.pm, 'PM'], [U.del, '需求方其他成员'], [U.own, '需求方领导'], [U.superAdmin, '平台管理员']]) {
      expectErr(await review(who, t1, sid2, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN');
      void label;
    }
    assert.strictEqual((await get(U.x1, '/tasks/' + t1)).body.task.actions.review, false);
    const approved = await review(U.m1, t1, sid2, { decision: 'approve', text: '已核对导出表头与部门列' });
    assert.strictEqual(approved.status, 200, approved.text);
    assert.strictEqual(approved.body.task.handle_status, 'done');

    // F12：开发方成员提出的任务同样由提出人本人验收；PM 代办理人提交后，PM 自己不能验收（本轮提交人）
    const t2 = byDev.body.task.id;
    const sid3 = sidOf(await submit(U.x2, t2, { expected_review_event_id: null })); // 从未有复核事件时传 null 与省略等价
    expectErr(await review(U.m1, t2, sid3, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN');
    assert.strictEqual((await review(U.x1, t2, sid3, { decision: 'approve' })).status, 200, '开发方提出人验收自己提的任务');
    const t3 = byPm.body.task.id;
    const proxy = await submit(U.pm, t3);
    assert.strictEqual(proxy.status, 200, proxy.text);
    const sid4 = sidOf(proxy);
    expectErr(await review(U.pm, t3, sid4, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN');
    assert.strictEqual((await get(U.pm, '/tasks/' + t3)).body.task.actions.review, false, 'PM 代提交后读标志同样为假');
    expectErr(await review(U.m1, t3, sid4, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN'); // PM 提出、PM 代提交：无人可验收，由 PM 直接标为完成
    // 办理人 x2 看：提出人 PM 是本轮提交人、按验收资格被挡——提醒无收件人（B5：收件人逐个核验收资格）
    assert.strictEqual((await get(U.x2, '/tasks/' + t3)).body.task.actions.notify_review_block, 'NO_QUALIFIED_RECIPIENT', '无人可验收时提醒被挡');
    // PM 自建自提自批：PM 作为办理人提交后同样不能自批
    const pmOwn = await mkTask(U.pm, U.pm);
    if (pmOwn.status === 201) {
      const sidOwn = sidOf(await submit(U.pm, pmOwn.body.task.id));
      expectErr(await review(U.pm, pmOwn.body.task.id, sidOwn, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN');
    }

    // Q3：办理人本人永远不能复核——m1 自己提出、自己办理，由 PM 代为提交（本轮提交人是 PM，不是 m1），m1 满足「提出人」，只被「办理人本人」一条挡住
    const asg = await mkTask(U.m1, U.m1, '需求方成员办理的任务');
    assert.strictEqual(asg.status, 201, asg.text);
    const sidAsg = sidOf(await submit(U.pm, asg.body.task.id));
    expectErr(await review(U.m1, asg.body.task.id, sidAsg, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN');
    assert.strictEqual((await get(U.m1, '/tasks/' + asg.body.task.id)).body.task.actions.review, false);
    expectErr(await review(U.own, asg.body.task.id, sidAsg, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN'); // F12：同为需求方的领导也不能代提出人验收
    // F12（用户 12-10 裁定②）：平台管理员自己提出的任务，办理人提交后平台管理员作为提出人可以验收（不因「不是项目成员」被挡）
    const bySuper = await mkTask(U.superAdmin, U.x2, '平台管理员提出的任务');
    assert.strictEqual(bySuper.status, 201, bySuper.text);
    const sidSuper = sidOf(await submit(U.x2, bySuper.body.task.id));
    assert.strictEqual((await get(U.superAdmin, '/tasks/' + bySuper.body.task.id)).body.task.actions.review, true, 'F12：平台管理员作为提出人读标志为真');
    expectErr(await review(U.pm, bySuper.body.task.id, sidSuper, { decision: 'approve' }), 403, 'SYSBUILD_FORBIDDEN'); // PM 不是提出人
    const superApproved = await review(U.superAdmin, bySuper.body.task.id, sidSuper, { decision: 'approve', text: '平台管理员作为提出人验收' });
    assert.strictEqual(superApproved.status, 200, superApproved.text);
    assert.strictEqual(superApproved.body.task.handle_status, 'done');

    // Q2/K7：办理人可在办理时交回；提交后既不能撤销、交回，也不能自己直接完成。
    const t4 = (await mkTask(U.pm, U.x2)).body.task.id;
    const sid5 = sidOf(await submit(U.x2, t4));
    const asDev = (await get(U.x2, '/tasks/' + t4)).body.task.actions;
    assert.deepStrictEqual([asDev.complete, asDev.return, asDev.withdraw], [false, false, false]);
    expectErr(await post(U.x2, '/tasks/' + t4 + '/result', { status: 'done' }), 403, 'SYSBUILD_FORBIDDEN');
    assert.strictEqual((await get(U.pm, '/tasks/' + t4)).body.task.actions.complete, true);
    // B4：待复核期间任务被 PM 直接完成后，复核投影为 closed，不再显示待复核、不可再提醒 / 复核
    assert.strictEqual((await post(U.pm, '/tasks/' + t4 + '/result', { status: 'done', text: '线下已核对', expected_review_event_id: sid5 })).status, 200); // FB-2g G10：已有复核记录必带最新复核事件编号
    const closed = (await get(U.m1, '/tasks/' + t4)).body.task;
    assert.strictEqual(closed.review.status, 'closed');
    assert.deepStrictEqual([closed.actions.review, closed.actions.notify_review], [false, false]);
    void sid5;
  });

  test(T_G10, async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const devNode = await startDevNode(pid);
    const mkTask = async (title) => {
      const r = await post(U.pm, '/nodes/' + devNode.id + '/tasks', { title, assignee_user_id: U.x2 });
      assert.strictEqual(r.status, 201, r.text);
      return r.body.task.id;
    };
    const submit = (id, extra) => post(U.x2, '/tasks/' + id + '/submit-review', { text: '已修正并部署到测试环境，请核对。', ...extra });
    const result = (id, body) => post(U.pm, '/tasks/' + id + '/result', body);
    const taskOf = async (id) => (await get(U.pm, '/tasks/' + id)).body.task;
    // 页面看到「没有复核记录」→ 办理人随后提交了一轮 → 旧页面按 null 直接完成：409，任务仍待复核、那一轮还在
    const t1 = await mkTask('G10 直接完成');
    assert.strictEqual((await taskOf(t1)).review.latest_review_event_id, null);
    const sub = await submit(t1);
    assert.strictEqual(sub.status, 200, sub.text);
    const sid = sub.body.task.review.latest_submission.event_id;
    const before = await taskOf(t1);
    const stale = await result(t1, { status: 'done', text: '按旧页面直接完成', expected_review_event_id: null });
    expectErr(stale, 409, 'SYSBUILD_STATE');
    assert.ok(stale.body.message.includes('验收'), stale.body.message);
    const after = await taskOf(t1);
    assert.deepStrictEqual([after.handle_status, after.rev, after.review.status, after.review.latest_review_event_id], [before.handle_status, before.rev, before.review.status, sid], '任务仍是原状态、那一轮没被盖掉');
    // 不是最新编号 → 409；有记录却不带 → 400（字段名同提交复核）；类型错误 400
    expectErr(await result(t1, { status: 'done', text: '编号不符', expected_review_event_id: sid + 1000 }), 409, 'SYSBUILD_STATE');
    const omitted = await result(t1, { status: 'done', text: '漏带编号' });
    assert.deepStrictEqual([omitted.status, omitted.body.code, omitted.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_review_event_id']);
    for (const bad of ['abc', 0, -3]) { // 解析规则与提交复核端点同一个（readExpectedReviewEvent）
      const r = await result(t1, { status: 'done', text: '类型错误', expected_review_event_id: bad });
      assert.deepStrictEqual([r.status, r.body.code, r.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_review_event_id'], JSON.stringify(bad));
    }
    assert.strictEqual((await taskOf(t1)).review.status, before.review.status, '被拒绝的请求都没动任务');
    const staleWithdraw = await post(U.pm, '/tasks/' + t1 + '/withdraw', { expected_rev: before.rev - 1, reason: '按过期页面撤销' });
    expectErr(staleWithdraw, 409, 'SYSBUILD_STATE');
    // 已退役的取消动作不能借直接完成端点绕过撤销资格或版本条件。
    expectErr(await result(t1, { status: 'cancelled', text: '旧取消操作', expected_review_event_id: sid }), 400, 'SYSBUILD_INVALID_INPUT');
    // 正确编号 → 成功
    const ok = await result(t1, { status: 'done', text: '线下已核对', expected_review_event_id: sid });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual(ok.body.task.handle_status, 'done');
    // 没有复核记录：省略与显式 null 等价（现状），带了数字 → 409（页面声称有记录而实际没有）
    const t2 = await mkTask('G10 无记录省略');
    assert.strictEqual((await result(t2, { status: 'done', text: '线下完成，不带编号' })).status, 200);
    const t3 = await mkTask('G10 无记录 null');
    assert.strictEqual((await result(t3, { status: 'done', text: '线下完成', expected_review_event_id: null })).status, 200);
    const t4 = await mkTask('G10 无记录带编号');
    expectErr(await result(t4, { status: 'done', text: '虚假编号', expected_review_event_id: sid }), 409, 'SYSBUILD_STATE');
    assert.notStrictEqual((await taskOf(t4)).handle_status, 'done');
    // FB-2h T3（319 M2）：「提交后被退回」的任务——最新复核事件是退回事件（编号 ≠ 提交事件编号）。上面 t1 的夹具里最新复核事件就是提交事件，服务端误取提交编号也能通过；这里区分两者：
    //   旧的提交事件编号 → 409，正确退回事件编号 → 完成；另一条同样造法的任务通过撤销端点验证旧事项版本会被拒绝。
    const rejectOne = async (title) => {
      const id = await mkTask(title);
      const s = await submit(id);
      assert.strictEqual(s.status, 200, s.text);
      const submitEvent = s.body.task.review.latest_submission.event_id;
      const rj = await post(U.pm, '/tasks/' + id + '/review', { expected_submission_event_id: submitEvent, decision: 'reject', text: '退回：请补充核对结果后再提交' });
      assert.strictEqual(rj.status, 200, rj.text);
      const rejectEvent = rj.body.task.review.latest_review_event_id;
      assert.ok(rejectEvent > submitEvent, '退回事件编号晚于提交事件编号');
      assert.strictEqual((await taskOf(id)).review.latest_review_event_id, rejectEvent, '读接口给的最新复核事件是退回事件');
      return { id, submitEvent, rejectEvent };
    };
    const r1 = await rejectOne('G10 退回后完成');
    const staleSubmitId = await result(r1.id, { status: 'done', text: '按提交事件编号完成', expected_review_event_id: r1.submitEvent });
    expectErr(staleSubmitId, 409, 'SYSBUILD_STATE', '提交事件编号不是最新复核事件');
    assert.notStrictEqual((await taskOf(r1.id)).handle_status, 'done', '被拒绝的完成没有写入');
    assert.strictEqual((await taskOf(r1.id)).review.latest_review_event_id, r1.rejectEvent, '退回记录还在');
    const doneAfterReject = await result(r1.id, { status: 'done', text: '线下补充核对后完成', expected_review_event_id: r1.rejectEvent });
    assert.strictEqual(doneAfterReject.status, 200, doneAfterReject.text);
    assert.strictEqual(doneAfterReject.body.task.handle_status, 'done');
    const r2 = await rejectOne('G10 退回后取消');
    const staleVersion = (await taskOf(r2.id)).rev - 1;
    expectErr(await post(U.pm, '/tasks/' + r2.id + '/withdraw', { reason: '不再需要', expected_rev: staleVersion }), 409, 'SYSBUILD_STATE');
    const cancelAfterReject = await post(U.pm, '/tasks/' + r2.id + '/withdraw', { reason: '不再需要' });
    assert.strictEqual(cancelAfterReject.status, 200, cancelAfterReject.text);
    assert.deepStrictEqual([cancelAfterReject.body.task.handle_status, cancelAfterReject.body.task.close_kind], ['closed', 'withdrawn']);
  });

  test(T_ARCHIVE, async () => {
    const pid = await H.newProject('inhouse');
    await addMember(pid, U.m1);
    const body = (title, extra) => ({
      type: 'note', purpose: 'general', title, body: '历史会议要点留痕。', no_written_evidence: true, no_evidence_reason: '口头历史纪要确无额外书面附件需要补充说明', ...extra,
    });
    // Q4：建登记即上锁（historical_archive）只许 PM / 平台管理员；读接口标志同源
    expectErr(await post(U.m1, '/projects/' + pid + '/entries', body('成员建归档', { historical_archive: true })), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.admin, '/projects/' + pid + '/entries', body('普通 admin 建归档', { historical_archive: true })), 403, 'SYSBUILD_FORBIDDEN');
    assert.strictEqual((await get(U.m1, '/projects/' + pid + '/entries')).body.actions.create_archived, false);
    assert.strictEqual((await get(U.pm, '/projects/' + pid + '/entries')).body.actions.create_archived, true);
    const archived = await post(U.pm, '/projects/' + pid + '/entries', body('PM 建归档', { historical_archive: true }));
    assert.strictEqual(archived.status, 201, archived.text);
    const normal = await post(U.m1, '/projects/' + pid + '/entries', body('成员的普通登记'));
    assert.strictEqual(normal.status, 201, normal.text);
    assert.strictEqual((await get(U.pm, '/projects/' + pid + '/entries')).body.historical_archive_ids.includes(archived.body.entry.id), true);
    // B23：已是历史留痕的登记再上锁 409（不再返回 200 空操作）
    const archivedLatest = (await get(U.pm, '/entries/' + archived.body.entry.id)).body.latest_event_id;
    expectErr(await post(U.pm, '/entries/' + archived.body.entry.id + '/archive-lock', { expected_event_id: archivedLatest }), 409, 'SYSBUILD_STATE');
    // B33：上锁绑定看到的那一版——缺 400、旧编号 409，对的才 200
    const lockId = normal.body.entry.id;
    const latest = (await get(U.pm, '/entries/' + lockId)).body.latest_event_id;
    const noEvent = await post(U.pm, '/entries/' + lockId + '/archive-lock', {});
    assert.deepStrictEqual([noEvent.status, noEvent.body.code], [400, 'SYSBUILD_INVALID_INPUT']);
    expectErr(await post(U.pm, '/entries/' + lockId + '/archive-lock', { expected_event_id: latest + 1000 }), 409, 'SYSBUILD_STATE');
    assert.strictEqual((await get(U.pm, '/entries/' + lockId)).body.historical_archive, false, '被拒的上锁不改登记');
    const locked = await post(U.pm, '/entries/' + lockId + '/archive-lock', { expected_event_id: latest });
    assert.strictEqual(locked.status, 200, locked.text);
    assert.strictEqual(locked.body.historical_archive, true);
    assert.ok(locked.body.latest_event_id > latest, '上锁后最新事件编号前进');
  });

  test(T_ARCHIVE_ADMIN, async () => {
    // Q1：「管理员」只指平台管理员。U.admin 是角色 admin、编号不是 1，这里让它在本项目当 PM——它仍不能改动历史留痕的附件与登记
    assert.notStrictEqual(U.admin, U.superAdmin, '夹具：admin 与平台管理员是两个账号');
    const pid = await H.newProject('inhouse');
    assert.strictEqual((await post(U.admin, '/projects/' + pid + '/pm', { pm_user_id: U.admin, reason: '普通 admin 接管为本项目 PM' })).status, 200);
    assert.strictEqual((await sqlGet('SELECT pm_user_id FROM sysbuild_projects WHERE id = ?', [pid])).pm_user_id, U.admin);
    const mk =async (att) => {
      const r = await post(U.admin, '/projects/' + pid + '/entries', { type: 'material', purpose: 'general', title: '归档留痕', body: '历史材料。', attachment_ids: [att], historical_archive: true });
      assert.strictEqual(r.status, 201, r.text);
      return r.body.entry.id;
    };
    const a1 = await H.stageAtt(pid, U.admin, 'a');
    const a2 = await H.stageAtt(pid, U.admin, 'b');
    const e1 = await mk(a1);
    const e2 = await mk(a2);
    const attOf = async (uid, aid) => (await get(uid, '/attachments/' + aid)).body.attachment;
    // 读标志：本项目 PM（普通 admin）看不到遮蔽 / 删除；平台管理员能看到
    const asPm = await attOf(U.admin, a1);
    assert.deepStrictEqual([asPm.actions.mask, asPm.actions.delete], [false, false]);
    const asSuper = await attOf(U.superAdmin, a1);
    assert.deepStrictEqual([asSuper.actions.mask, asSuper.actions.delete], [true, true]);
    // 写端点：403，附件不变
    expectErr(await post(U.admin, '/attachments/' + a1 + '/mask', { reason: '普通管理员试图遮蔽' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.admin, '/attachments/' + a1 + '/delete'), 403, 'SYSBUILD_FORBIDDEN');
    const row = await sqlGet('SELECT masked_at, deleted_at FROM sysbuild_attachments WHERE id = ?', [a1]);
    assert.deepStrictEqual([row.masked_at, row.deleted_at], [null, null], '被拒后附件没有被动过');
    // 登记更正 / 作废
    expectErr(await post(U.admin, '/entries/' + e1 + '/actions', { action: 'correct', text: '普通管理员试图更正' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(U.admin, '/entries/' + e1 + '/actions', { action: 'void', reason: '普通管理员试图作废该登记' }), 403, 'SYSBUILD_FORBIDDEN');
    // 对照：平台管理员同样的操作成功
    assert.strictEqual((await post(U.superAdmin, '/attachments/' + a1 + '/mask', { reason: '平台管理员遮蔽' })).status, 200);
    assert.strictEqual((await post(U.superAdmin, '/attachments/' + a2 + '/delete')).status, 200);
    assert.strictEqual((await post(U.superAdmin, '/entries/' + e1 + '/actions', { action: 'correct', text: '平台管理员更正' })).status, 201);
    assert.strictEqual((await post(U.superAdmin, '/entries/' + e2 + '/actions', { action: 'void', reason: '平台管理员作废该登记' })).status, 201);
  });

  test(T_TESTENV, async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const path = '/projects/' + pid + '/test-env';
    // B1：维护测试环境 = PM / 平台管理员 / 开发方成员；非成员普通 admin 与需求方成员不能，读标志同源
    assert.strictEqual((await get(U.admin, path)).body.actions.update, false);
    expectErr(await put(U.admin, path, { url: 'http://example.com/a' }), 403, 'SYSBUILD_FORBIDDEN');
    assert.strictEqual((await get(U.x2, path)).body.actions.update, true);
    // B6：带用户名 / 密码、控制字符的地址 400；存规范化后的地址
    for (const bad of ['http://user:pass@example.com/a', 'http://user@example.com/a', 'http://example.com/\u0001a']) {
      const r = await put(U.x2, path, { url: bad });
      assert.deepStrictEqual([r.status, r.body.code, r.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'url'], bad);
    }
    assert.strictEqual((await get(U.pm, path)).body.test_env, null, '被拒的地址不落库');
    const ok = await put(U.x2, path, { url: 'HTTP://Example.COM:80/a/../b c'.replace(' ', '%20') });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.strictEqual(ok.body.test_env.url, 'http://example.com/b%20c', '存 new URL 规范化后的地址');
    // B6（FB-1b）：中文路径规范化后每字变 9 个字符——原串 200 字（未超 500），规范化后 1800+ 字，必须 400；短的中文路径对照放行
    const longZh = await put(U.x2, path, { url: 'http://example.com/' + '中'.repeat(200) });
    assert.deepStrictEqual([longZh.status, longZh.body.code, longZh.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'url'], longZh.text);
    const shortZh = await put(U.x2, path, { url: 'http://example.com/测试' });
    assert.strictEqual(shortZh.status, 200, shortZh.text);
    assert.strictEqual(shortZh.body.test_env.url, 'http://example.com/%E6%B5%8B%E8%AF%95');
  });

  test(T_PEOPLE, async () => {
    // B26：开发方只设一名负责人——旧字段（leader / representative）给两个不同账号 → 400；同一账号 = 单一负责人
    const mk = (extra) => post(U.pm, '/projects', {
      system_name: 'FB1 开发方单一负责人 ' + Math.random().toString(36).slice(2, 8), build_type: 'inhouse',
      demand_parties: [{ name: '甲部', leader_user_id: U.own, representative_user_id: U.del }], ...extra,
    });
    const two = await mk({ dev_party: { name: '开发方', leader_user_id: U.x1, representative_user_id: U.x2 } });
    assert.deepStrictEqual([two.status, two.body.code, two.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'dev_party.representative_user_id']);
    const single = await mk({ dev_party: { name: '开发方', leader_user_id: U.x1, representative_user_id: U.x1 } });
    assert.strictEqual(single.status, 201, single.text);
    const view = (await get(U.pm, '/projects/' + single.body.project.id)).body;
    const dev = view.parties.find((p) => p.side === 'dev');
    assert.deepStrictEqual([dev.owner.user_id, dev.delegate.user_id], [U.x1, U.x1]);
    const pid = single.body.project.id;
    const swap = (party, leader, representative) => ({
      leader_user_id: leader, representative_user_id: representative,
      expected_appointment_id: party.owner.appointment_id, expected_delegation_id: party.delegate.delegation_id, reason: '换人核对',
    });
    const twoPut = await put(U.pm, '/parties/' + dev.id + '/people', swap(dev, U.x2, U.x3));
    assert.deepStrictEqual([twoPut.status, twoPut.body.code], [400, 'SYSBUILD_INVALID_INPUT'], '换人也不能改成两人配置');
    // FB-1b：旧载荷只填领导、负责人留空 = 单一负责人（该人即生效负责人），建档与换人两条路径都一样；不再出现「只有领导、没有授权」
    const leaderOnly = await mk({ dev_party: { name: '开发方', leader_user_id: U.x2 } });
    assert.strictEqual(leaderOnly.status, 201, leaderOnly.text);
    const onlyDev = (await get(U.pm, '/projects/' + leaderOnly.body.project.id)).body.parties.find((p) => p.side === 'dev');
    assert.deepStrictEqual([onlyDev.owner.user_id, onlyDev.delegate && onlyDev.delegate.user_id], [U.x2, U.x2], '只填领导：领导即生效负责人');
    const leaderOnlyPut = await put(U.pm, '/parties/' + dev.id + '/people', swap(dev, U.x2, null));
    assert.strictEqual(leaderOnlyPut.status, 200, leaderOnlyPut.text);
    const afterPut = (await get(U.pm, '/projects/' + pid)).body.parties.find((p) => p.side === 'dev');
    assert.deepStrictEqual([afterPut.owner.user_id, afterPut.delegate && afterPut.delegate.user_id], [U.x2, U.x2], '换人只填领导：同样落成单一负责人');
    dev.owner = afterPut.owner; dev.delegate = afterPut.delegate;
    // FB-1d M1：旧换人载荷连 representative_user_id 这个键都不带（不是传 null）——开发方不再因缺代表字段先收 400，落成单一负责人
    const keyless = (party, extra) => ({ leader_user_id: U.x1, expected_appointment_id: party.owner.appointment_id, expected_delegation_id: party.delegate.delegation_id, reason: '旧载荷缺省代表字段', ...extra });
    const keylessPut = await put(U.pm, '/parties/' + dev.id + '/people', keyless(dev));
    assert.strictEqual(keylessPut.status, 200, keylessPut.text);
    const afterKeyless = (await get(U.pm, '/projects/' + pid)).body.parties.find((p) => p.side === 'dev');
    assert.deepStrictEqual([afterKeyless.owner.user_id, afterKeyless.delegate && afterKeyless.delegate.user_id], [U.x1, U.x1], 'M1：缺省代表字段 = 领导本人单一负责人');
    dev.owner = afterKeyless.owner; dev.delegate = afterKeyless.delegate;
    // 两个 expected 字段仍必须显式提供（缺哪个 400 哪个字段）；缺省代表字段不顺带放过它们
    for (const missing of ['expected_appointment_id', 'expected_delegation_id']) {
      const body = keyless(dev, { leader_user_id: U.x2 });
      delete body[missing];
      const rejected = await put(U.pm, '/parties/' + dev.id + '/people', body);
      assert.deepStrictEqual([rejected.status, rejected.body.code, rejected.body.field], [400, 'SYSBUILD_INVALID_INPUT', missing], 'M1：' + missing + ' 仍必须显式提供');
    }
    const two2 = await post(U.pm, '/projects/' + pid + '/parties', { side: 'dev', name: '第二开发方', leader_user_id: U.x2, representative_user_id: U.x3 });
    assert.ok([400, 409].includes(two2.status), '已有开发方 / 两人配置都拒绝：' + two2.text);
    // 需求方不受影响：仍要求领导与负责人是两个不同账号，换人时给同一账号 400
    const demandParty = view.parties.find((p) => p.side === 'demand');
    const same = await put(U.pm, '/parties/' + demandParty.id + '/people', swap(demandParty, U.own, U.own));
    assert.deepStrictEqual([same.status, same.body.code, same.body.field, same.body.message], [400, 'SYSBUILD_INVALID_INPUT', 'representative_user_id', '领导与负责人须由不同账号担任'], '换人时给同一账号 400，字段与文案固定（这是该入口唯一的同账号判定，见 membership-people.js replacePeople 需求方分支）');
    // FB-1d M1：需求方缺省代表字段仍 400（代表字段是否必填由参与方类别决定），字段指向 representative_user_id；原有任职不变
    const demandKeyless = await put(U.pm, '/parties/' + demandParty.id + '/people', keyless(demandParty, { leader_user_id: U.own }));
    assert.deepStrictEqual([demandKeyless.status, demandKeyless.body.code, demandKeyless.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'representative_user_id'], demandKeyless.text);
    const demandAfter = (await get(U.pm, '/projects/' + pid)).body.parties.find((p) => p.id === demandParty.id);
    assert.deepStrictEqual([demandAfter.owner.user_id, demandAfter.delegate.user_id], [U.own, U.del], '被拒后需求方人员不变');

    // B28：存量两人记录（x1 领导 + x2 负责人，直接落库）收敛为单一负责人
    //   目标 = 现任领导本人（x1）：保留任职编号，只重建授权；目标 = 别人（x3）：任职换新
    const pid2 = await H.newProject('inhouse');
    const seeded = await seedDev(pid2);
    const before = (await get(U.pm, '/projects/' + pid2)).body.parties.find((p) => p.side === 'dev');
    assert.deepStrictEqual([before.owner.user_id, before.delegate.user_id], [U.x1, U.x2], '存量两人记录照常可读');
    assert.strictEqual(before.owner.appointment_id, seeded.appointment);
    const collapse = await put(U.pm, '/parties/' + before.id + '/people', { responsible_user_id: U.x1, expected_appointment_id: before.owner.appointment_id, expected_delegation_id: before.delegate.delegation_id, reason: '收敛为单一负责人' });
    assert.strictEqual(collapse.status, 200, collapse.text);
    const kept = (await get(U.pm, '/projects/' + pid2)).body.parties.find((p) => p.side === 'dev');
    assert.strictEqual(kept.owner.appointment_id, before.owner.appointment_id, 'B28：任职属于目标本人，编号保留');
    assert.notStrictEqual(kept.delegate.delegation_id, before.delegate.delegation_id, '授权重建');
    assert.deepStrictEqual([kept.owner.user_id, kept.delegate.user_id], [U.x1, U.x1]);
    const moved = await put(U.pm, '/parties/' + kept.id + '/people', { responsible_user_id: U.x3, expected_appointment_id: kept.owner.appointment_id, expected_delegation_id: kept.delegate.delegation_id, reason: '换给别人' });
    assert.strictEqual(moved.status, 200, moved.text);
    const changed = (await get(U.pm, '/projects/' + pid2)).body.parties.find((p) => p.side === 'dev');
    assert.notStrictEqual(changed.owner.appointment_id, kept.owner.appointment_id, '目标是别人时任职编号换新');
    assert.deepStrictEqual([changed.owner.user_id, changed.delegate.user_id], [U.x3, U.x3]);
  });

  test(T_READ, async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    // B24：必做卡片未完成清单始终计算（新项目所有阶段都未开始时也要给）
    const nodes = await nodesOf(pid);
    assert.ok(nodes.every((n) => Array.isArray(n.incomplete_required_cards)), '每个节点都带 incomplete_required_cards');
    const initiation = nodes.find((n) => n.template_key === 'p_initiation');
    assert.strictEqual(initiation.status, 'not_started');
    assert.ok(initiation.incomplete_required_cards.some((c) => c.key === 'initiation-basis'), '未开始的立项阶段也列出缺的立项依据卡');
    // B30 / B31：内容包列表带附件缺失标志与草稿修订标识；保存 / 发起绑定修订
    const pk = await H.mkPackage(pid, 'initiation');
    const vid = await H.mkVersion(pk);
    const att = await H.stageAtt(pid, U.pm, 'f');
    const mat = await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] });
    assert.strictEqual(mat.status, 201, mat.text);
    const detail0 = (await get(U.pm, '/package-versions/' + vid)).body;
    const rev0 = detail0.version.revision;
    assert.match(rev0, /^[0-9a-f]{16}$/);
    const saved = await patch(U.pm, '/package-versions/' + vid, { snapshot_json: { material_version_ids: [mat.body.version.id], text: '立项正文' }, expected_revision: rev0 });
    assert.strictEqual(saved.status, 200, saved.text);
    const rev1 = saved.body.version.revision;
    assert.notStrictEqual(rev1, rev0, '内容变了修订标识跟着变');
    const listed = (await get(U.pm, '/projects/' + pid + '/packages')).body.packages.find((p) => p.type === 'initiation').versions.find((v) => v.id === vid);
    assert.strictEqual(listed.revision, rev1);
    assert.ok(listed.documents.length >= 1 && listed.documents.every((d) => d.kind === 'material' || d.missing === false), 'B30：附件文档带 missing 标志（正常附件为假）');
    assert.ok(listed.documents.some((d) => d.kind === 'attachment' && d.missing === false));
    // 旧修订再保存 / 再发起 → 409，内容不变（FB-2z-s4a 起 expected_revision 必带：缺 → 400 由 FB2z-s4a 用例断言，下面不带修订的保存经 api() 按页面读法补齐）
    const stale = await patch(U.pm, '/package-versions/' + vid, { snapshot_json: { material_version_ids: [mat.body.version.id], text: '被旧页面覆盖' }, expected_revision: rev0 });
    expectErr(stale, 409, 'SYSBUILD_VERSION_CHANGED');
    assert.strictEqual((await get(U.pm, '/package-versions/' + vid)).body.snapshot_json.text, '立项正文', '被拒的保存不改草稿');
    const badType = await patch(U.pm, '/package-versions/' + vid, { snapshot_json: { text: 'x' }, expected_revision: 123 });
    assert.deepStrictEqual([badType.status, badType.body.field], [400, 'expected_revision']);
    expectErr(await post(U.pm, '/package-versions/' + vid + '/submit', { expected_revision: rev0 }), 409, 'SYSBUILD_VERSION_CHANGED');
    assert.strictEqual((await get(U.pm, '/package-versions/' + vid)).body.version.status, 'draft', '被拒的发起不改状态');
    const noBind = await patch(U.pm, '/package-versions/' + vid, { snapshot_json: { material_version_ids: [mat.body.version.id], text: '页面照常保存（修订标识由 api() 补齐）' } });
    assert.strictEqual(noBind.status, 200, noBind.text);

    // B35：/my/todo 回显每类上限、被截断的类别与各项目被截掉的条数
    const todo = (await get(U.pm, '/my/todo')).body;
    assert.strictEqual(typeof todo.item_cap, 'number');
    assert.ok(todo.truncated && typeof todo.truncated === 'object' && todo.omitted_by_project && typeof todo.omitted_by_project === 'object', '截断信息是对象（是否截断取决于库内其他项目的待办量，这里只核形状；超限场景见下一条用例）');
  });

  test('FB1 立项通知读面：依据合格但缺必需确认人时给出 block_code 且不可发起（B32）', async () => {
    const pid = await H.newProject('inhouse'); // 空项目：没有需求部门参与方
    const initiation = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const att = await H.stageAtt(pid, U.pm, 'b');
    assert.strictEqual((await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] })).status, 201);
    const view = (await get(U.pm, '/projects/' + pid + '/initiation/notifications')).body;
    assert.strictEqual(view.has_basis, true);
    assert.strictEqual(view.submit_block.block_code, 'NO_DEMAND_PARTY');
    assert.strictEqual(view.can_submit, false, '有依据但缺确认人：发送通知的权限在，但发起被挡住 → 不可发起');
    // 对照：补上需求部门后同一读面不再被挡、可发起
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const ok = (await get(U.pm, '/projects/' + pid + '/initiation/notifications')).body;
    assert.deepStrictEqual([ok.submit_block, ok.can_submit], [null, true]);
  });

  test('FB1 材料与卡片读取：完整需求文档必带有效附件、卡片读取可收到单个节点（B34 / B29）', async () => {
    const pid = await H.newProject('inhouse');
    const nodes = await nodesOf(pid);
    const overall = nodes.find((n) => n.template_key === 'p_overall');
    const path = '/nodes/' + overall.id + '/materials/requirements-document/versions';
    // B34：服务端强制「至少一个有效附件」（不靠前端）；带附件才 201
    const noAtt = await post(U.pm, path, { body: '只有文字的需求文档' });
    assert.deepStrictEqual([noAtt.status, noAtt.body.code, noAtt.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'attachment_ids']);
    assert.strictEqual((await post(U.pm, path, { body: '需求文档', attachment_ids: [] })).status, 400, '空数组同样拒绝');
    assert.strictEqual((await sqlAll('SELECT v.id FROM sysbuild_material_versions v JOIN sysbuild_materials m ON m.id = v.material_id WHERE m.node_id = ?', [overall.id])).length, 0, '被拒不新增版本');
    const att = await H.stageAtt(pid, U.pm, 'a');
    assert.strictEqual((await post(U.pm, path, { body: '需求文档', attachment_ids: [att] })).status, 201);
    // B29：stage-cards.loadProjectCards 的 nodeId 选项把读取范围收到该节点；不带选项仍读全项目
    const stageCards = require(require('node:path').join(T.getModuleDir(), 'stage-cards.js'));
    const q = { get: sqlGet, all: sqlAll };
    const project = await sqlGet('SELECT id, build_type FROM sysbuild_projects WHERE id = ?', [pid]);
    const scoped = await stageCards.loadProjectCards(q, project, { nodeId: overall.id });
    const whole = await stageCards.loadProjectCards(q, project);
    assert.ok(scoped.length > 0 && scoped.every((c) => c.node_id === overall.id), '只含指定节点的卡片');
    assert.ok(whole.some((c) => c.node_id !== overall.id) && whole.length > scoped.length, '不带 nodeId 读全项目（对照）');
  });

  test('FB1 手动通知与复核提醒：在途防重、统计口径、收件人资格、文案、按码点截断（B3 / B5 / B7 / B8 / B9）', async () => {
    const kit = T.getKit();
    if (kit) kit.ding.reset();
    for (const uid of [U.pm, U.own, U.del, U.m1, U.m2, U.x1, U.x2]) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const devNode = await startDevNode(pid);
    const mk = async (uid, assignee, title) => { const r = await post(uid, '/nodes/' + devNode.id + '/tasks', { title, assignee_user_id: assignee }); assert.strictEqual(r.status, 201, r.text); return r.body.task.id; };
    const seedIntent = (purpose, tid, recipient, status, attempts, ageMinutes) => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, created_at) VALUES (?, ?, 'work_task', ?, ?, 'dingtalk', ?, ?, datetime('now','localtime', ?))",
      [pid, purpose, tid, recipient, status, attempts, '-' + ageMinutes + ' minutes']
    );
    // FB-1c H1：复核提醒意图绑定提交事件（ref_type = task_review_submission、ref_id = 提交事件编号）；refType 参数可造旧形态（work_task + 任务编号）
    const seedReviewIntent = (refId, recipient, status, attempts, ageMinutes, refType = 'task_review_submission') => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, created_at) VALUES (?, 'work_task_review_notify', ?, ?, ?, 'dingtalk', ?, ?, datetime('now','localtime', ?))",
      [pid, refType, refId, recipient, status, attempts, '-' + ageMinutes + ' minutes']
    );

    // B3：同一任务同一收件人已有未超时的 pending（正在发送）→ 409，force_resend 也不绕过；超时的 pending 不挡
    const tA = await mk(U.m1, U.x2, '在途发送防重');
    await seedIntent('work_task_notify', tA, U.x2, 'pending', 0, 0);
    expectErr(await post(U.m1, '/tasks/' + tA + '/notify', {}), 409, 'SYSBUILD_ALREADY_NOTIFIED');
    const forced = await post(U.m1, '/tasks/' + tA + '/notify', { force_resend: true });
    expectErr(forced, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.ok(forced.body.message.includes('还在发送中'), forced.body.message);
    await sqlRun("UPDATE sysbuild_send_intents SET created_at = datetime('now','localtime','-10 minutes') WHERE project_id = ? AND ref_id = ? AND purpose = 'work_task_notify'", [pid, tA]);
    assert.strictEqual((await post(U.m1, '/tasks/' + tA + '/notify', {})).status, 200, '对照：超时的 pending 不算在途，可以再发');

    // B8：attempt_count 按各意图实际尝试次数之和（sent 2 + failed 3 + 还没试过的 pending 0 = 5），不是意图条数（3）；sent_count 只计已送达
    const tB = await mk(U.m1, U.x2, '统计口径');
    await seedIntent('work_task_notify', tB, U.x2, 'sent', 2, 30);
    await seedIntent('work_task_notify', tB, U.x2, 'failed', 3, 20);
    await seedIntent('work_task_notify', tB, U.x2, 'pending', 0, 10);
    const summary = (await get(U.pm, '/tasks/' + tB)).body.task.notify_summary;
    assert.deepStrictEqual([summary.attempt_count, summary.sent_count], [5, 1]);

    // F12（补充方案 v1.1）：验收提醒的收件人只有提出人 m1——需求方负责人 del、领导 own 都不在；办理人 x2 自己不在
    const tD = await mk(U.m1, U.x2, '验收提醒收件人');
    const subD = await post(U.x2, '/tasks/' + tD + '/submit-review', { text: '已修正导出表头并部署到测试环境，请核对。' });
    assert.strictEqual(subD.status, 200, subD.text);
    const sidD = subD.body.task.review.latest_submission.event_id;
    const sent = await post(U.x2, '/tasks/' + tD + '/notify-review', {});
    assert.strictEqual(sent.status, 200, sent.text);
    assert.deepStrictEqual(sent.body.intents.map((i) => i.recipient_user_id), [U.m1], '只有提出人 m1');
    assert.deepStrictEqual(sent.body.intents.map((i) => [i.ref_type, i.ref_id]), [['task_review_submission', sidD]], 'H1：提醒意图绑定本轮提交事件编号');
    // H1：意图列表仍按所属任务呈现（ref_type = work_task、ref_id = 任务编号、ref_node_id = 所在阶段），前端不必认新类型
    const listed = (await get(U.pm, '/projects/' + pid + '/send-intents')).body.items.find((i) => i.id === sent.body.intents[0].id);
    assert.deepStrictEqual([listed.ref_type, listed.ref_id, listed.ref_node_id], ['work_task', tD, devNode.id]);
    // B7 / FB-1c M4：文案按本轮实际提交写——只有文字说明，不写「已提交截图」；办理人本人提交时不写「代办理人」，也不固定写「开发方」
    if (kit) {
      const msg = kit.ding.sends().find((r) => r.markdown.includes('work_task=' + tD) && r.markdown.includes('请前往测试环境验收'));
      assert.ok(msg, '复核提醒钉钉卡片已发送');
      assert.ok(/已提交自测说明，请前往/.test(msg.markdown), msg.markdown);
      assert.ok(!msg.markdown.includes('截图'), '没有附件时不写截图');
      assert.ok(!msg.markdown.includes('开发方已提交') && !msg.markdown.includes('代办理人'), '办理人本人提交：不固定写开发方、不写代办理人');
      assert.deepStrictEqual(msg.userIds, ['ding-u' + U.m1]);
    }
    // B3：复核提醒按收件人判在途——del 有本轮未超时 pending 时，force_resend 也不重复发
    await seedReviewIntent(sidD, U.m1, 'pending', 0, 0);
    const reviewForced = await post(U.x2, '/tasks/' + tD + '/notify-review', { force_resend: true });
    expectErr(reviewForced, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.ok(reviewForced.body.message.includes('还在发送中'), reviewForced.body.message);
    assert.strictEqual(reviewForced.body.block_code, 'ALL_IN_FLIGHT');

    // B9：复核确认的结果文本超长时按码点截断（499 个 emoji + 复核备注 → 截成 499 个完整 emoji + 「…」，不留半个代理对）
    const tC = await mk(U.m1, U.x2, '截断');
    const sub = await post(U.x2, '/tasks/' + tC + '/submit-review', { text: '😀'.repeat(499) });
    assert.strictEqual(sub.status, 200, sub.text);
    const approved = await post(U.m1, '/tasks/' + tC + '/review', { decision: 'approve', text: '好', expected_submission_event_id: sub.body.task.review.latest_submission.event_id });
    assert.strictEqual(approved.status, 200, approved.text);
    assert.strictEqual((await sqlGet('SELECT result_text FROM sysbuild_tasks WHERE id = ?', [tC])).result_text, '😀'.repeat(499) + '…');

    // B5 后半（发送前复核）：复核提醒入队后任务被退回（最新复核事件不再是「提交」）→ 补发时跳过，不再外发。
    //   夹具：提醒意图造在 10 分钟前（补发扫描只捡超过 5 分钟的 pending），再退回。不挪事件时间——轮次靠提交事件编号，不靠秒级时间。
    const tE = await mk(U.m1, U.x2, '提醒后被退回');
    const subE = await post(U.x2, '/tasks/' + tE + '/submit-review', { text: '已处理，请核对。' });
    assert.strictEqual(subE.status, 200, subE.text);
    await seedReviewIntent(subE.body.task.review.latest_submission.event_id, U.m1, 'pending', 0, 10);
    const rejected = await post(U.m1, '/tasks/' + tE + '/review', { decision: 'reject', text: '还有一处没改到位', expected_submission_event_id: subE.body.task.review.latest_submission.event_id });
    assert.strictEqual(rejected.status, 200, rejected.text);
    const sendsBefore = kit ? kit.ding.sends().length : 0;
    assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
    const skippedRow = await sqlGet("SELECT status, last_error FROM sysbuild_send_intents WHERE project_id = ? AND ref_id = ? AND purpose = 'work_task_review_notify'", [pid, subE.body.task.review.latest_submission.event_id]);
    assert.strictEqual(skippedRow.status, 'sent');
    assert.ok(String(skippedRow.last_error).startsWith('无需发送：'), '被跳过的提醒记「无需发送」：' + skippedRow.last_error);
    if (kit) assert.ok(!kit.ding.sends().slice(sendsBefore).some((r) => r.markdown.includes('work_task=' + tE)), '退回后的提醒没有外发');
    //   （「最新复核事件是提交」这条与 work_task_review 的状态判定重叠，退回后两处都会拒，上面只证明结果；下面的「被新提交取代」只有提交事件编号条件能判。）
    //   再来一轮：提醒绑定上一轮提交，退回并重新提交后，旧提醒不再外发（任务此刻仍是待复核，复核资格也还在，只剩「提醒绑定的提交已不是最新一次」这一条）。
    const tF = await mk(U.m1, U.x2, '提醒后重新提交');
    const subF = await post(U.x2, '/tasks/' + tF + '/submit-review', { text: '第一轮说明，请核对。' });
    assert.strictEqual(subF.status, 200, subF.text);
    const sidF1 = subF.body.task.review.latest_submission.event_id;
    await seedReviewIntent(sidF1, U.m1, 'pending', 0, 10);
    const rejF = await post(U.m1, '/tasks/' + tF + '/review', { decision: 'reject', text: '请补充后重新提交', expected_submission_event_id: sidF1 });
    assert.strictEqual(rejF.status, 200, rejF.text);
    const subF2 = await post(U.x2, '/tasks/' + tF + '/submit-review', { text: '第二轮说明，已补充，请核对。', expected_review_event_id: rejF.body.task.review.latest_review_event_id });
    assert.strictEqual(subF2.status, 200, subF2.text);
    const sendsBeforeF = kit ? kit.ding.sends().length : 0;
    assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
    const supersededRow = await sqlGet("SELECT status, last_error FROM sysbuild_send_intents WHERE project_id = ? AND ref_id = ? AND purpose = 'work_task_review_notify'", [pid, sidF1]);
    assert.strictEqual(supersededRow.status, 'sent');
    assert.ok(String(supersededRow.last_error).includes('无需发送：') && String(supersededRow.last_error).includes('取代'), '旧提醒被新提交取代而跳过：' + supersededRow.last_error);
    if (kit) assert.ok(!kit.ding.sends().slice(sendsBeforeF).some((r) => r.markdown.includes('work_task=' + tF)), 'H1：第一轮未发的提醒在第二轮不会被外发');

    // FB-1c H1：第一轮提醒还在途（本轮之前的 pending）时，第二轮可以正常发起；第一轮的在途、已送达都不计入第二轮。全程不挪事件时间——所有事件在同一秒内也一样判对。
    const tG = await mk(U.m1, U.x2, '第一轮在途第二轮发起');
    const subG1 = await post(U.x2, '/tasks/' + tG + '/submit-review', { text: '第一轮说明，请核对。' });
    const sidG1 = subG1.body.task.review.latest_submission.event_id;
    await seedReviewIntent(sidG1, U.m1, 'pending', 0, 0); // 第一轮在途
    await seedReviewIntent(sidG1, U.m1, 'sent', 1, 1); // 第一轮另有一条已送达（同一收件人，同一秒内造出，对照「已送达不跨轮」）
    const rejG = await post(U.m1, '/tasks/' + tG + '/review', { decision: 'reject', text: '请补充后重新提交', expected_submission_event_id: sidG1 });
    assert.strictEqual(rejG.status, 200, rejG.text);
    const subG2 = await post(U.x2, '/tasks/' + tG + '/submit-review', { text: '第二轮说明，已补充，请核对。', expected_review_event_id: rejG.body.task.review.latest_review_event_id });
    assert.strictEqual(subG2.status, 200, subG2.text);
    const sidG2 = subG2.body.task.review.latest_submission.event_id;
    assert.deepStrictEqual([subG2.body.task.review.notify_summary.status, subG2.body.task.review.notify_summary.sent_count], ['none', 0], '本轮摘要不带第一轮的在途 / 已送达');
    assert.deepStrictEqual([subG2.body.task.actions.notify_review, subG2.body.task.actions.notify_review_block], [true, null], '第一轮在途不挡第二轮：读标志可发送');
    const roundTwo = await post(U.x2, '/tasks/' + tG + '/notify-review', {});
    assert.strictEqual(roundTwo.status, 200, '第一轮在途不挡第二轮：' + roundTwo.text);
    assert.ok(roundTwo.body.intents.length >= 1 && roundTwo.body.intents.every((i) => i.ref_type === 'task_review_submission' && i.ref_id === sidG2), '第二轮意图绑定第二轮提交事件');
    assert.ok(roundTwo.body.intents.some(i => i.recipient_user_id === U.m1), '第一轮收到过通知的提出人仍应收到第二轮提醒');
    // FB-2f T23：重复请求被挡的前提要先钉住——①本轮首次发送的意图确实已送达（status = sent，是否「已送达」不靠 409 反推）②本轮没有在途（pending）意图
    //   ③任务编号与本轮提交事件编号不相等（相等时「判重不按提交事件而按任务编号」的变异会碰巧判对而存活）；重复请求的回包要带 CONFIRM_RESEND（不只是 409 与错误码）。
    const roundTwoRows = await sqlAll("SELECT status FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'work_task_review_notify' AND ref_type = 'task_review_submission' AND ref_id = ?", [pid, sidG2]);
    assert.ok(roundTwoRows.length >= 1 && roundTwoRows.every((r) => r.status === 'sent'), '重复请求之前：本轮首次发送的意图都已送达：' + JSON.stringify(roundTwoRows));
    assert.strictEqual(roundTwoRows.filter((r) => r.status === 'pending').length, 0, '重复请求之前：本轮没有在途意图');
    assert.notStrictEqual(tG, sidG2, '夹具前提：任务编号与本轮提交事件编号不能相等，否则按任务编号判重的变异会碰巧判对');
    const roundTwoRepeat = await post(U.x2, '/tasks/' + tG + '/notify-review', {});
    expectErr(roundTwoRepeat, 409, 'SYSBUILD_ALREADY_NOTIFIED'); // 同一轮再发才被挡（本轮已送达）
    assert.strictEqual(roundTwoRepeat.body.block_code, 'CONFIRM_RESEND', '同一轮重复请求的阻塞码是「需确认重发」，不是在途（ALL_IN_FLIGHT）');

    // FB-1c H1：历史上旧形态（ref_type = work_task、ref_id = 任务编号）写入的复核提醒无法确定轮次——不挡新发起、不计入本轮摘要，补发时一律跳过，保留历史记录
    const tI = await mk(U.m1, U.x2, '旧形态复核提醒');
    const subI = await post(U.x2, '/tasks/' + tI + '/submit-review', { text: '已处理，请核对。' });
    assert.strictEqual(subI.status, 200, subI.text);
    await seedReviewIntent(tI, U.m1, 'pending', 0, 0, 'work_task'); // 旧形态且未超时：按旧规则会算「在途」
    await seedReviewIntent(tI, U.m1, 'sent', 1, 30, 'work_task'); // 旧形态已送达：按旧规则会算「本轮已提醒」
    const afterLegacy = await get(U.x2, '/tasks/' + tI);
    assert.deepStrictEqual([afterLegacy.body.task.review.notify_summary.sent_count, afterLegacy.body.task.actions.notify_review], [0, true], '旧形态记录不计入本轮摘要、不挡发起');
    const legacyRound = await post(U.x2, '/tasks/' + tI + '/notify-review', {});
    assert.strictEqual(legacyRound.status, 200, '旧形态在途 / 已送达都不挡本轮发起：' + legacyRound.text);
    await sqlRun("UPDATE sysbuild_send_intents SET created_at = datetime('now','localtime','-10 minutes') WHERE project_id = ? AND ref_type = 'work_task' AND ref_id = ? AND purpose = 'work_task_review_notify' AND status = 'pending'", [pid, tI]);
    const sendsBeforeI = kit ? kit.ding.sends().length : 0;
    assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
    const legacyRow = await sqlGet("SELECT status, last_error FROM sysbuild_send_intents WHERE project_id = ? AND ref_type = 'work_task' AND ref_id = ? AND purpose = 'work_task_review_notify' AND status = 'sent' AND last_error IS NOT NULL", [pid, tI]);
    assert.ok(legacyRow && String(legacyRow.last_error).includes('旧形态'), '旧形态待发提醒被跳过并写明原因：' + JSON.stringify(legacyRow));
    if (kit) assert.ok(!kit.ding.sends().slice(sendsBeforeI).some((r) => r.markdown.includes('work_task=' + tI)), '旧形态提醒没有外发');
    assert.strictEqual((await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ? AND ref_type = 'work_task' AND ref_id = ? AND purpose = 'work_task_review_notify'", [pid, tI])).n, 2, '历史记录保留不删');

    // FB-1c M4：PM 代办理人提交时，提醒按本轮提交事件的操作人写提交人，并标出办理人
    const tK = await mk(U.m1, U.x2, '代提交的提醒文案');
    const subK = await post(U.pm, '/tasks/' + tK + '/submit-review', { text: '已代办理人提交并核对，请复核。' });
    assert.strictEqual(subK.status, 200, subK.text);
    const kNotice = await post(U.pm, '/tasks/' + tK + '/notify-review', {});
    assert.strictEqual(kNotice.status, 200, kNotice.text);
    if (kit) {
      const kMsg = kit.ding.sends().find((r) => r.markdown.includes('work_task=' + tK) && r.markdown.includes('请前往测试环境验收'));
      assert.ok(kMsg, '代提交的复核提醒已发送');
      const kName = (await sqlGet('SELECT operator_name AS n FROM sysbuild_events WHERE id = ?', [subK.body.task.review.latest_submission.event_id])).n; // 本轮提交事件的操作人名
      const xName = subK.body.task.assignee_name;
      assert.ok(kName && xName && kName !== xName, '夹具：操作人与办理人是两个人');
      assert.ok(kMsg.markdown.includes(`提交人：${kName}（代办理人${xName}提交）`), kMsg.markdown);
      assert.ok(kMsg.markdown.includes(`${kName}已代办理人${xName}提交`), kMsg.markdown);
    }
  });

  test('FB1 定性提醒按现任 PM 判重：换 PM 后旧 PM 收到过的记录不挡新 PM（B3）', async () => {
    for (const uid of [U.pm, U.cand]) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    await startDevNode(pid);
    const op = await post(U.m1, '/projects/' + pid + '/tasks', { title: '换 PM 前提的任务', body: '请记录接口联调发现的内容与预期结果。' });
    assert.strictEqual(op.status, 201, op.text);
    const oid = op.body.task.id;
    const remind = () => post(U.m1, '/tasks/' + oid + '/notify-pm', { kind: 'triage' });
    const first = await remind();
    assert.strictEqual(first.status, 200, first.text);
    const kit = T.getKit();
    if (kit) {
      const project = await sqlGet('SELECT system_name FROM sysbuild_projects WHERE id=?',[pid]);
      const message = kit.ding.sends().find(row => row.markdown.includes('work_task=' + oid + '&section=classify'));
      assert.ok(message, '现任 PM 收到直达事项定性区的消息');
      assert.ok(message.markdown.includes(project.system_name) && message.markdown.includes('任务待定性') && message.markdown.includes('查看任务'), message.markdown);
    }
    expectErr(await remind(), 409, 'SYSBUILD_ALREADY_NOTIFIED');
    // FB-1c M1：确认重发后那一次失败了（最新一条意图是 failed），下一次未确认的请求仍要求确认——判重看「该 PM 有没有收到过任何一条」，不看最新一条的状态
    await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, last_error) VALUES (?, 'task_triage_notice', 'work_task', ?, ?, 'dingtalk', 'failed', 1, '钉钉渠道返回失败（夹具）')", [pid, oid, U.pm]);
    const afterFailedResend = await remind();
    expectErr(afterFailedResend, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.ok(afterFailedResend.body.message.includes('确认重发'), '仍是「请确认重发」而不是「在途」：' + afterFailedResend.body.message);
    assert.strictEqual((await post(U.admin, '/projects/' + pid + '/pm', { pm_user_id: U.cand, reason: '换 PM 核对提醒判重' })).status, 200);
    const afterChange = await remind();
    assert.strictEqual(afterChange.status, 200, '旧 PM 的已发送记录不挡新 PM：' + afterChange.text);
    assert.deepStrictEqual(afterChange.body.intents.map(i => i.recipient_user_id), [U.cand], '新提醒发给现任 PM');
    expectErr(await remind(), 409, 'SYSBUILD_ALREADY_NOTIFIED');
  });

  test('FB1c 任务通知判重按当前办理人查任何送达记录：确认重发失败后仍要求确认、跳过记录不算送达（M1）', async () => {
    for (const uid of [U.pm, U.x2, U.m1]) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const devNode = await startDevNode(pid);
    const mk = async (title) => { const r = await post(U.m1, '/nodes/' + devNode.id + '/tasks', { title, assignee_user_id: U.x2 }); assert.strictEqual(r.status, 201, r.text); return r.body.task.id; };
    const seed = (tid, recipient, status, attempts, ageMinutes, lastError) => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, last_error, created_at) VALUES (?, 'work_task_notify', 'work_task', ?, ?, 'dingtalk', ?, ?, ?, datetime('now','localtime', ?))",
      [pid, tid, recipient, status, attempts, lastError, '-' + ageMinutes + ' minutes']
    );
    // 已送达过 → 未确认的重复通知 409（要求确认重发）；确认重发后那次失败 → 最新一条是 failed，下一次未确认请求仍要求确认
    const tJ = await mk('确认重发失败');
    await seed(tJ, U.x2, 'sent', 1, 30, null);
    expectErr(await post(U.m1, '/tasks/' + tJ + '/notify', {}), 409, 'SYSBUILD_ALREADY_NOTIFIED');
    await seed(tJ, U.x2, 'failed', 1, 20, '钉钉渠道返回失败（夹具）');
    const again = await post(U.m1, '/tasks/' + tJ + '/notify', {});
    expectErr(again, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.ok(again.body.message.includes('确认重发'), '仍是「请确认重发」：' + again.body.message);
    const shown = (await get(U.m1, '/tasks/' + tJ)).body.task.notify_summary;
    assert.deepStrictEqual([shown.status, shown.sent_count], ['failed', 1], '列表 / 详情仍显示最近一次尝试的结果（失败），同时记着送达过一次');
    assert.strictEqual((await post(U.m1, '/tasks/' + tJ + '/notify', { force_resend: true })).status, 200, '确认重发照常可发');
    // 反向：只有「无需发送」的跳过记录（status 也是 sent）不算送达，不要求确认
    const tL = await mk('只有跳过记录');
    await seed(tL, U.x2, 'sent', 0, 30, '无需发送：任务已完成或已取消');
    assert.strictEqual((await post(U.m1, '/tasks/' + tL + '/notify', {})).status, 200, '跳过记录不算送达');
    // 反向：别人（非当前办理人）收到过的不挡当前办理人
    const tM = await mk('前任办理人收到过');
    await seed(tM, U.m1, 'sent', 1, 30, null);
    assert.strictEqual((await post(U.m1, '/tasks/' + tM + '/notify', {})).status, 200, '只按当前办理人查送达记录');
  });

  test('FB1c 复核提醒读写同源：唯一候选人是点击者本人时读标志为假、写端点同一 block_code（M2）', async () => {
    for (const uid of [U.pm, U.x2]) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    const pid = await H.newProject('outsource');
    await seedDev(pid); // 没有需求方参与方：复核提醒的候选人只有任务发起人 PM
    const devNode = await startDevNode(pid);
    const mk = async (title) => { const r = await post(U.pm, '/nodes/' + devNode.id + '/tasks', { title, assignee_user_id: U.x2 }); assert.strictEqual(r.status, 201, r.text); return r.body.task.id; };
    const flags = async (uid, tid) => { const a = (await get(uid, '/tasks/' + tid)).body.task.actions; return [a.notify_review, a.notify_review_block]; };
    const t = await mk('唯一候选人');
    assert.deepStrictEqual(await flags(U.x2, t), [false, null], '未提交前：不可发，没有阻塞码');
    const sub = await post(U.x2, '/tasks/' + t + '/submit-review', { text: '已处理并部署到测试环境，请核对。' });
    assert.strictEqual(sub.status, 200, sub.text);
    assert.deepStrictEqual(await flags(U.x2, t), [true, null], '办理人点：候选人 = PM，可发送');
    // PM 本人点：PM 就是提出人，发送人就是收件人——读标志为假，写端点同一 block_code（SENDER_IS_CREATOR：请直接验收，不与「提出人无法验收」混用）
    assert.deepStrictEqual(await flags(U.pm, t), [false, 'SENDER_IS_CREATOR']);
    const blocked = await post(U.pm, '/tasks/' + t + '/notify-review', {});
    expectErr(blocked, 409, 'SYSBUILD_STATE');
    assert.strictEqual(blocked.body.block_code, 'SENDER_IS_CREATOR');
    assert.ok(blocked.body.message.includes('你就是提出人'), blocked.body.message);
    const listed = (await get(U.pm, '/projects/' + pid + '/tasks')).body.tasks.find((x) => x.id === t);
    assert.deepStrictEqual([listed.actions.notify_review, listed.actions.notify_review_block], [false, 'SENDER_IS_CREATOR'], '列表与详情同源');
    // 办理人点 → 发出（发给 PM）；之后本轮已送达：读标志为假且给 CONFIRM_RESEND，写端点同码
    const ok = await post(U.x2, '/tasks/' + t + '/notify-review', {});
    assert.strictEqual(ok.status, 200, ok.text);
    assert.deepStrictEqual(ok.body.intents.map((i) => i.recipient_user_id), [U.pm]);
    assert.deepStrictEqual(await flags(U.x2, t), [false, 'CONFIRM_RESEND']);
    const repeat = await post(U.x2, '/tasks/' + t + '/notify-review', {});
    expectErr(repeat, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.strictEqual(repeat.body.block_code, 'CONFIRM_RESEND');
    // 在途：全部候选人都有未超时的本轮 pending → ALL_IN_FLIGHT（读写同码）
    const t2 = await mk('全部在途');
    const sub2 = await post(U.x2, '/tasks/' + t2 + '/submit-review', { text: '已处理并部署到测试环境，请核对。' });
    await sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts) VALUES (?, 'work_task_review_notify', 'task_review_submission', ?, ?, 'dingtalk', 'pending', 0)",
      [pid, sub2.body.task.review.latest_submission.event_id, U.pm]
    );
    assert.deepStrictEqual(await flags(U.x2, t2), [false, 'ALL_IN_FLIGHT']);
    const inflight = await post(U.x2, '/tasks/' + t2 + '/notify-review', { force_resend: true });
    expectErr(inflight, 409, 'SYSBUILD_ALREADY_NOTIFIED');
    assert.strictEqual(inflight.body.block_code, 'ALL_IN_FLIGHT');
  });

  test('FB1c 立项通知发送前核验依据：业务判定记跳过，临时读取异常不标跳过、恢复后可补发（M3，进程内）', async () => {
    // 靠进程内替换 materials-core.initiationBasisOfSnapshot 注入读取异常；真实实例是另一个进程，替身不生效 → 实例模式跳过（与 getFixedToday 同一个进程内判据）
    if (!(T.getFixedToday && T.getFixedToday())) return T.SKIP;
    const kit = T.getKit();
    if (kit) kit.ding.reset();
    for (const uid of [U.pm, U.own, U.del]) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const initiation = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const att = await H.stageAtt(pid, U.pm, 'c');
    const basis = await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] });
    assert.strictEqual(basis.status, 201, basis.text);
    assert.strictEqual((await post(U.pm, '/projects/' + pid + '/initiation/notify', { user_id: U.del, basis_version_id: basis.body.version.id })).status, 200, '首次发送，自动建包并提交');
    const verId = (await sqlGet("SELECT ref_id FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'initiation_notice' AND ref_type = 'package_version' ORDER BY id DESC LIMIT 1", [pid])).ref_id;
    const seedPending = async () => {
      await sqlRun(
        "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, created_at) VALUES (?, 'initiation_notice', 'package_version', ?, ?, 'dingtalk', 'pending', 0, datetime('now','localtime','-10 minutes'))",
        [pid, verId, U.own]
      );
      return (await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents')).id;
    };
    const rowOf = (id) => sqlGet('SELECT status, attempts, last_error FROM sysbuild_send_intents WHERE id = ?', [id]);
    const materialsCore = require(require('node:path').join(T.getModuleDir(), 'materials-core.js'));
    const original = materialsCore.initiationBasisOfSnapshot;
    const sendsOf = () => (kit ? kit.ding.sends().length : 0);
    let idA;
    try {
      // ① 依据确认不可用（核验函数自己抛的带 status 的业务错误）：记跳过，不外发
      const idB = await seedPending();
      materialsCore.initiationBasisOfSnapshot = async () => { throw Object.assign(new Error('材料版本不存在'), { status: 400, code: 'SYSBUILD_INVALID_INPUT' }); };
      const beforeB = sendsOf();
      assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
      const skipped = await rowOf(idB);
      assert.ok(skipped.status === 'sent' && String(skipped.last_error).startsWith('无需发送：') && String(skipped.last_error).includes('无法核验'), '业务判定：记跳过：' + JSON.stringify(skipped));
      assert.strictEqual(sendsOf(), beforeB);
      // ② 临时读取异常（没有 status 的数据库类错误）：不标 sent / 跳过，意图仍待发、attempts 不变，不外发
      idA = await seedPending();
      materialsCore.initiationBasisOfSnapshot = async () => { throw Object.assign(new Error('SQLITE_BUSY: database is locked'), { code: 'SQLITE_BUSY' }); };
      const beforeA = sendsOf();
      assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
      const pendingRow = await rowOf(idA);
      assert.deepStrictEqual([pendingRow.status, pendingRow.attempts, pendingRow.last_error], ['pending', 0, null], '临时异常：不标 sent、不写「无需发送」、不计尝试');
      assert.strictEqual(sendsOf(), beforeA, '核验失败一律不外发');
    } finally {
      materialsCore.initiationBasisOfSnapshot = original;
    }
    // ③ 读取恢复后补发：②那条正常送出
    assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
    const recovered = await rowOf(idA);
    assert.deepStrictEqual([recovered.status, recovered.last_error], ['sent', null], '读取恢复后补发成功');
    if (kit) assert.ok(kit.ding.sends().some((r) => r.userIds.includes('ding-u' + U.own)), '恢复后确实外发给了收件人');
  });

  test('FB1c 通知摘要的尝试口径：跳过不清零此前的尝试、从未尝试没有最近尝试时间（L1）', async () => {
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const devNode = await startDevNode(pid);
    const mk = async (title) => { const r = await post(U.m1, '/nodes/' + devNode.id + '/tasks', { title, assignee_user_id: U.x2 }); assert.strictEqual(r.status, 201, r.text); return r.body.task.id; };
    const seed = (tid, status, attempts, ageMinutes, lastError) => sqlRun(
      "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, last_error, created_at, updated_at) VALUES (?, 'work_task_notify', 'work_task', ?, ?, 'dingtalk', ?, ?, ?, datetime('now','localtime', ?), datetime('now','localtime', ?))",
      [pid, tid, U.x2, status, attempts, lastError, '-' + (ageMinutes + 5) + ' minutes', '-' + ageMinutes + ' minutes']
    );
    const summaryOf = async (tid) => (await get(U.pm, '/tasks/' + tid)).body.task.notify_summary;
    // 先试过 2 次失败、后来因资格变化被跳过：次数保留（跳过不清零）
    const tN = await mk('失败后被跳过');
    await seed(tN, 'failed', 3, 30, '钉钉渠道返回失败（夹具）');
    await seed(tN, 'sent', 2, 20, '无需发送：任务已完成或已取消'); // 编号更大 = 更新的一条，带着此前的尝试次数被跳过
    const skippedAfterFail = await summaryOf(tN);
    assert.strictEqual(skippedAfterFail.attempt_count, 5, '各意图 attempts 之和，含已被跳过的那条此前发生的尝试');
    const failedAt = (await sqlGet("SELECT updated_at FROM sysbuild_send_intents WHERE project_id = ? AND ref_id = ? AND status = 'failed'", [pid, tN])).updated_at;
    assert.strictEqual(skippedAfterFail.last_attempt_at, failedAt, '最近尝试时间取最近一次发生尝试的意图，不取后来记跳过（也带着此前 attempts）的那条的更新时间');
    // 从未尝试过（只有刚入库的 pending）：没有最近尝试时间，不拿创建 / 更新时间充数
    const tO = await mk('从未尝试');
    await seed(tO, 'pending', 0, 1, null);
    const untried = await summaryOf(tO);
    assert.deepStrictEqual([untried.attempt_count, untried.last_attempt_at], [0, null]);
    // 有过尝试：最近尝试时间 = 最近一次有尝试、且不是被跳过的意图的更新时刻（比后来的纯跳过记录更早，不被它顶掉）
    const tP = await mk('尝试后又被跳过');
    await seed(tP, 'failed', 1, 30, '钉钉渠道返回失败（夹具）');
    await seed(tP, 'sent', 0, 2, '无需发送：任务已完成或已取消');
    const tried = await summaryOf(tP);
    assert.strictEqual(tried.attempt_count, 1);
    const failedUpdated = (await sqlGet("SELECT updated_at FROM sysbuild_send_intents WHERE project_id = ? AND ref_id = ? AND status = 'failed'", [pid, tP])).updated_at;
    assert.strictEqual(tried.last_attempt_at, failedUpdated, '最近尝试时间取有过尝试的那条，不取后来的纯跳过记录');

    // FB-1e L1（306）：旧意图后补发——编号较小的旧意图在编号较大的新意图之后才送达，时间字段取最大值，不取「编号最大那条」的时刻；状态仍按最新创建的意图
    const tQ = await mk('旧意图后补发');
    await seed(tQ, 'sent', 1, 1, null); // 旧意图（编号小）：1 分钟前才送达（补发）
    await seed(tQ, 'sent', 1, 20, null); // 新意图（编号大）：20 分钟前送达
    const late = await summaryOf(tQ);
    const lateAt = (await sqlGet("SELECT updated_at FROM sysbuild_send_intents WHERE project_id = ? AND ref_id = ? ORDER BY id ASC LIMIT 1", [pid, tQ])).updated_at;
    assert.deepStrictEqual([late.status, late.sent_count, late.attempt_count], ['sent', 2, 2]);
    assert.strictEqual(late.last_sent_at, lateAt, '最近送达时间 = 各次送达的最大时刻（旧意图后补发的那次），不是编号最大那条的时刻');
    assert.strictEqual(late.last_attempt_at, lateAt, '最近尝试时间同取最大时刻');

    // FB-1e L-1（预筛）：先失败后被跳过的意图——跳过那次覆盖了意图自己的 updated_at，真实的最后一次尝试时刻取自 send_intent_attempted 事件；事件里没有就是不可得（null），不拿被覆盖的更新时间充数
    const evAt = async (pid2, intentId, outcome, at) => sqlRun(
      "INSERT INTO sysbuild_events (project_id, object_type, object_id, event_type, payload_json, operator_id, operator_name, created_at) VALUES (?, 'send_intent', ?, 'send_intent_attempted', ?, ?, '系统', ?)",
      [pid2, intentId, JSON.stringify({ intent_id: intentId, outcome }), U.pm, at]
    );
    const lastIntentId = async () => (await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents')).id;
    const tR = await mk('失败后被跳过且有尝试事件');
    await seed(tR, 'sent', 2, 5, '无需发送：任务已完成或已取消');
    const idR = await lastIntentId();
    await evAt(pid, idR, 'failed', '2026-12-03 09:00:00');
    await evAt(pid, idR, 'skipped', '2026-12-03 09:30:00');
    const withEvents = await summaryOf(tR);
    assert.strictEqual(withEvents.last_attempt_at, '2026-12-03 09:00:00', '取事件里最后一次非跳过尝试的时刻，不取跳过那次（也不取被跳过覆盖的更新时间）');
    // FB-1f L3（307）：只有写入方真实写下的计入尝试的结果值（sent / failed）才算尝试；缺 outcome、未知值的事件跳过，保留此前有效的时刻（不被较新的这类事件覆盖）
    const tT = await mk('失败后被跳过且有缺字段与未知结果的事件');
    await seed(tT, 'sent', 2, 5, '无需发送：任务已完成或已取消');
    const idT = await lastIntentId();
    await evAt(pid, idT, 'sent', '2026-12-03 08:00:00');
    await evAt(pid, idT, undefined, '2026-12-03 09:10:00'); // 缺 outcome
    await evAt(pid, idT, 'unknown_outcome', '2026-12-03 09:20:00'); // 未知结果值
    await evAt(pid, idT, 'skipped', '2026-12-03 09:30:00');
    assert.strictEqual((await summaryOf(tT)).last_attempt_at, '2026-12-03 08:00:00', '缺 outcome / 未知结果值的较新事件不覆盖更早的有效尝试时刻');
    const tS = await mk('失败后被跳过但无尝试事件');
    await seed(tS, 'sent', 2, 5, '无需发送：任务已完成或已取消');
    const noEvents = await summaryOf(tS);
    assert.strictEqual(noEvents.attempt_count, 2);
    assert.strictEqual(noEvents.last_attempt_at, null, '事件里取不到：记为不可得（null），不用被覆盖的更新时间充数');
  });

  test('FB1c 全量待办不回上限（L3）：item_cap 只在截断模式回，全量模式回 null', async () => {
    // 全量模式（uncapped）只供 project-cards 内部使用，没有接口回传它——静态核对源码里 item_cap 的取值随模式；截断模式的实测值见 B35 用例
    const src = require('node:fs').readFileSync(require('node:path').join(T.getModuleDir(), 'notify.js'), 'utf8').replace(/\r\n/g, '\n');
    assert.ok(src.includes('item_cap: uncapped ? null : TODO_ITEM_CAP'), '全量模式 item_cap 回 null');
    const todo = (await get(U.pm, '/my/todo')).body;
    assert.strictEqual(typeof todo.item_cap, 'number', '截断模式仍回每类上限');
  });

  test('FB1 立项通知名单：确认人变更不写意图、查已读按意图已发送算、项目只读被动作闸门拒（B13 / B15 / B17 / B18）', async () => {
    const kit = T.getKit();
    if (kit) kit.ding.reset();
    for (const uid of [U.pm, U.own, U.del]) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
    const pid = await H.newProject('inhouse');
    const party = await H.seedParty(pid, '业务协作部', U.own, U.del);
    const initiation = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const att = await H.stageAtt(pid, U.pm, 'd');
    assert.strictEqual((await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] })).status, 201);
    const base = '/projects/' + pid + '/initiation';
    const view = async (uid = U.pm) => (await get(uid, base + '/notifications')).body;
    const basisId = (await view()).latest_basis_version_id;
    const intentCount = async () => (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ?', [pid])).n;

    // B13：非 PM 走「自动建包 + 建草稿 + 提交」路径被动作规则拒（403），不建包、不写意图；读标志同样为假
    for (const outsider of [U.own, U.del]) {
      expectErr(await post(outsider, base + '/notify', { basis_version_id: basisId }), 403, 'SYSBUILD_FORBIDDEN');
    }
    assert.strictEqual((await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_packages WHERE project_id = ? AND type = 'initiation'", [pid])).n, 0, '被拒后没有建出立项包');
    assert.strictEqual(await intentCount(), 0, '被拒后没有写意图');
    expectErr(await post(U.own, base + '/read-status', {}), 403, 'SYSBUILD_FORBIDDEN');

    // B15：查已读的资格 = 名单行「这条意图已发送」。没发过的人（del）不可查；发过的人（own）可查
    assert.strictEqual((await view()).recipients.find((r) => r.user_id === U.own).can_query_read, false, '还没发送：不可查');
    const first = await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: basisId });
    assert.strictEqual(first.status, 200, first.text);
    let rows = (await view()).recipients;
    assert.deepStrictEqual([rows.find((r) => r.user_id === U.own).can_query_read, rows.find((r) => r.user_id === U.del).can_query_read], [true, false]);

    // B18：确认任务的必需确认人被改成别人（夹具直接改库）后，名单提示「确认人已变更，请改发」，单发 409、全员发送跳过且不写意图
    const delMember = (await sqlGet('SELECT id FROM sysbuild_members WHERE project_id = ? AND user_id = ?', [pid, U.del])).id;
    await sqlRun("UPDATE sysbuild_confirm_task_revisions SET required_member_id = ? WHERE task_id IN (SELECT id FROM sysbuild_confirm_tasks WHERE project_id = ? AND party_id = ?)", [delMember, pid, party.party]);
    rows = (await view()).recipients;
    const own = rows.find((r) => r.user_id === U.own);
    assert.deepStrictEqual([own.confirm_owner_changed, own.confirm_note, own.can_send], [true, '确认人已变更，请改发', false]);
    assert.strictEqual(rows.find((r) => r.user_id === U.del).confirm_owner_changed, false, '对照：没有确认任务的人不受影响');
    const before = await intentCount();
    expectErr(await post(U.pm, base + '/notify', { user_id: U.own }), 409, 'SYSBUILD_STATE');
    const bulk = await post(U.pm, base + '/notify', {});
    assert.strictEqual(bulk.status, 200, bulk.text);
    assert.strictEqual(bulk.body.summary.confirm_changed, 1, '全员发送跳过确认人已变更的一人');
    assert.ok(['in_flight', 'conflict', 'gone', 'already_sent'].every((k) => typeof bulk.body.summary[k] === 'number'), 'B17：汇总里 in_flight / conflict / gone / already_sent 单列');
    const own2 = (await sqlAll("SELECT id FROM sysbuild_send_intents WHERE project_id = ? AND recipient_user_id = ?", [pid, U.own])).length;
    assert.strictEqual(own2, 1, '确认人已变更的人没有新增意图');
    assert.ok(await intentCount() >= before);

    // B17：查已读汇总只统计「意图已发送」的选中人员——全员发送后已送达的是 del 一人（own 确认人已变更被跳过），queried = 1
    const rs = await post(U.pm, base + '/read-status', {});
    assert.strictEqual(rs.status, 200, rs.text);
    assert.strictEqual(rs.body.summary.queried, 1);
    assert.strictEqual(rs.body.summary.read + rs.body.summary.unread + rs.body.summary.unqueryable + rs.body.summary.failed, 1, '已查询的一人归入且只归入一类');

    // B15 续：依据被遮蔽（项目已无合格依据）后，已发送的人仍可查已读，不看依据
    assert.strictEqual((await post(U.pm, '/attachments/' + att + '/mask', { reason: '立项依据含受控信息，先遮蔽' })).status, 200);
    const noBasis = await view();
    assert.strictEqual(noBasis.has_basis, false);
    assert.strictEqual(noBasis.recipients.find((r) => r.user_id === U.del).can_query_read, true, '已发送的人不因依据失效而不可查');
    assert.strictEqual((await post(U.pm, base + '/read-status', {})).status, 200);

    // B13：发送与查已读走统一动作闸门——项目已终止（只读）时发送被拒 409 SYSBUILD_PROJECT_READONLY
    await sqlRun("UPDATE sysbuild_projects SET status = 'terminated' WHERE id = ?", [pid]);
    expectErr(await post(U.pm, base + '/notify', {}), 409, 'SYSBUILD_PROJECT_READONLY');
    assert.strictEqual((await view()).actions.send_notify, false, '读标志与写端点同源');
  });

  // ── FB-1d（codex 305 收口）──────────────────────────────────────────────────────────────────────────────────────────────
  async function prepDing(...uids) { for (const uid of uids) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]); }
  async function upBasis(pid, hex) {
    const initiation = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const att = await H.stageAtt(pid, U.pm, hex);
    const r = await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] });
    assert.strictEqual(r.status, 201, r.text);
    return r.body.version.id;
  }

  test(T_H1, async () => {
    // H1：项目里有两个需求方（两位必需确认人 own / m2）。首次逐人发送会自动提交立项确认、为两位确认人都建确认任务；但只有被指定的人收到通知，另一位确认人既没有发送意图、也没有外发。
    //   两种首次指定：甲 = 非确认人（需求方负责人 del）；乙 = 确认人本人（own）。进程内夹具在手动补发后再核钉钉替身的调用记录。
    const kit = T.getKit();
    await prepDing(U.pm, U.own, U.del, U.m2, U.x3);
    const sendTargets = () => (kit ? kit.ding.sends().flatMap((r) => r.userIds).sort() : null);
    const intentsOf = (pid) => sqlAll('SELECT recipient_user_id AS uid, purpose, status FROM sysbuild_send_intents WHERE project_id = ? ORDER BY id', [pid]);
    const afterResend = async (pid) => { // 手动补发也不能把未指定的确认人加入本次发送
      assert.strictEqual((await post(U.pm, '/projects/' + pid + '/send-intents/resend')).status, 200);
    };
    const run = async (first, label) => {
      if (kit) kit.ding.reset();
      const pid = await H.newProject('inhouse');
      await H.seedParty(pid, '业务协作部', U.own, U.del);
      await H.seedParty(pid, '第二业务部', U.m2, U.x3);
      const basisId = await upBasis(pid, label === 'del' ? 'a' : 'b');
      const base = '/projects/' + pid + '/initiation';
      const firstSend = await post(U.pm, base + '/notify', { user_id: first, basis_version_id: basisId });
      assert.strictEqual(firstSend.status, 200, firstSend.text);
      assert.deepStrictEqual([firstSend.body.submitted, firstSend.body.summary.sent, firstSend.body.summary.failed], [true, 1, 0], label + '：首次逐人发送自动发起并只发出 1 条');
      const pvId = firstSend.body.package_version.id;
      assert.deepStrictEqual((await H.tasksOf(pvId)).map((t) => t.user_id).sort((a, b) => a - b), [U.own, U.m2].sort((a, b) => a - b), label + '：两位必需确认人的确认任务都建了');
      const expectedPurpose = first === U.own ? 'confirm_request' : 'initiation_notice';
      assert.deepStrictEqual((await intentsOf(pid)).map((r) => [r.uid, r.purpose, r.status]), [[first, expectedPurpose, 'sent']], label + '：只有被指定的人有发送意图，其他确认人一条也没有');
      if (kit) assert.deepStrictEqual(sendTargets(), ['ding-u' + first], label + '：钉钉替身只收到指定的人');
      await afterResend(pid);
      // 扫描是全库的（会把别的用例留下的待发 / 失败意图也发出去，替身记录里混进它们的收件人），所以这里只核本项目的意图：补发与扫描之后本项目仍没有别人的意图、指定的人没有被重发
      assert.deepStrictEqual((await intentsOf(pid)).map((r) => [r.uid, r.status]), [[first, 'sent']], label + '：补发与扫描之后本项目仍没有别人的意图');
      if (kit) kit.ding.reset(); // 之后只看第二次逐人发送本身的外发
      // 其他确认人 m2：读面是「未发送、可发送」，之后由 PM 逐人发送才收到
      const rowOf = async (uid) => (await get(U.pm, base + '/notifications')).body.recipients.find((r) => r.user_id === uid);
      const m2Row = await rowOf(U.m2);
      assert.deepStrictEqual([m2Row.notify_status, m2Row.can_send], ['not_sent', true], label + '：另一位确认人尚未收到');
      const second = await post(U.pm, base + '/notify', { user_id: U.m2 });
      assert.strictEqual(second.status, 200, second.text);
      assert.deepStrictEqual([second.body.submitted, second.body.summary.sent], [false, 1]);
      assert.deepStrictEqual((await intentsOf(pid)).map((r) => [r.uid, r.status]), [[first, 'sent'], [U.m2, 'sent']], label + '：再给 m2 逐人发送，m2 才有意图');
      if (kit) assert.deepStrictEqual(sendTargets(), ['ding-u' + U.m2], label + '：m2 正常收到（且只发了 m2）');
      return { pid, base };
    };
    await run(U.del, 'del');
    const { pid, base } = await run(U.own, 'own');
    // 全员发送（不带 user_id）行为不变：补齐还没发的人
    const bulk = await post(U.pm, base + '/notify', {});
    assert.strictEqual(bulk.status, 200, bulk.text);
    const purposes = (await intentsOf(pid)).map((r) => r.purpose);
    assert.strictEqual(purposes.filter((p) => p === 'confirm_request').length, 2, '全员发送：两位确认人各一条确认请求');
    assert.strictEqual(bulk.body.summary.already_sent, 2, '全员发送：own / m2 已发过，计 already_sent');
  });

  test(T_L1D, async () => {
    // L1：本轮要投递的意图被另一轮抢先发出（投递器回 already_sent）→ 汇总计「已发送过」，不计本次发送成功。靠进程内替换投递器入口制造先发出，实例模式没有对应手段 → 跳过。
    if (!(T.getFixedToday && T.getFixedToday())) return T.SKIP;
    const kit = T.getKit();
    await prepDing(U.pm, U.own, U.del, U.x1, U.x2);
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    await seedDev(pid);
    const basisId = await upBasis(pid, 'f');
    const base = '/projects/' + pid + '/initiation';
    assert.strictEqual((await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basisId })).status, 200);
    const original = kit.notifier.deliverIntent;
    try {
      kit.notifier.deliverIntent = async (id, opts) => {
        await sqlRun("UPDATE sysbuild_send_intents SET status = 'sent' WHERE id = ?", [id]); // 另一轮在事务提交后、本轮投递前先把它发出去
        return original(id, opts);
      };
      const raced = await post(U.pm, base + '/notify', { user_id: U.x1 });
      assert.strictEqual(raced.status, 200, raced.text);
      assert.deepStrictEqual([raced.body.summary.sent, raced.body.summary.already_sent], [0, 1], '被抢先发出的意图计 already_sent，不计 sent');
    } finally {
      kit.notifier.deliverIntent = original;
    }
  });

  test(T_M2, async () => {
    // M2：通知 GET 的发送标志与 submit_block 同一判定；发送时自动发起被拦，错误回包带同一个 block_code；草稿保留已删除自建卡的引用时预估与实际送审同拒。
    const pid = await H.newProject('inhouse');
    await seedDev(pid); // 有开发方、没有需求方参与方：缺必需确认人
    const basisId = await upBasis(pid, 'a');
    const base = '/projects/' + pid + '/initiation';
    const blocked = (await get(U.pm, base + '/notifications')).body;
    assert.deepStrictEqual([blocked.submit_block.block_code, blocked.can_submit, blocked.actions.send_notify], ['NO_DEMAND_PARTY', false, false], '有阻塞原因：发送标志为假');
    assert.ok(blocked.recipients.length > 0 && blocked.recipients.every((r) => r.can_send === false), '名单行 can_send 同样为假');
    for (const body of [{ basis_version_id: basisId }, { user_id: U.x2, basis_version_id: basisId }]) {
      const r = await post(U.pm, base + '/notify', body);
      expectErr(r, 409, 'SYSBUILD_STATE');
      assert.strictEqual(r.body.block_code, blocked.submit_block.block_code, '立项通知的错误回包带同一个 block_code：' + JSON.stringify(r.body));
    }
    assert.strictEqual((await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_packages WHERE project_id = ? AND type = 'initiation'", [pid])).n, 0, '被拦不建包');
    // 补上需求方：阻塞消失，标志放开
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const open = (await get(U.pm, base + '/notifications')).body;
    assert.deepStrictEqual([open.submit_block, open.can_submit, open.actions.send_notify], [null, true, true]);
    assert.ok(open.recipients.some((r) => r.can_send === true));

    // 草稿保留已删除自建卡的引用：预估被拒（同 B20 送审拒绝的判定与文案）、发送标志为假、立项卡 can_submit 为假；移除引用后恢复
    const pid2 = await H.newProject('inhouse');
    await H.seedParty(pid2, '业务协作部', U.own, U.del);
    const basis2 = await upBasis(pid2, 'b');
    const init = (await nodesOf(pid2)).find((n) => n.template_key === 'p_initiation');
    const pv = await H.mkVersion(await H.mkPackage(pid2, 'initiation'));
    const card = await post(U.pm, '/nodes/' + init.id + '/material-cards', { name: '立项补充必做项' });
    assert.strictEqual(card.status, 201, card.text);
    const key = card.body.material.material_key;
    const mv = await post(U.pm, '/nodes/' + init.id + '/materials/' + key + '/versions', { body: '补充正文', attachment_ids: [await H.stageAtt(pid2, U.pm, 'c')] });
    assert.strictEqual(mv.status, 201, mv.text);
    const snap = (await get(U.pm, '/package-versions/' + pv)).body.snapshot_json;
    assert.strictEqual((await patch(U.pm, '/package-versions/' + pv, { snapshot_json: { ...snap, material_version_ids: [...(snap.material_version_ids || []), mv.body.version.id] } })).status, 200);
    const base2 = '/projects/' + pid2 + '/initiation';
    const initCard = async () => (await get(U.pm, '/projects/' + pid2 + '/materials')).body.cards.find((c) => c.key === 'initiation');
    const before = (await get(U.pm, base2 + '/notifications')).body;
    assert.deepStrictEqual([before.submit_block, before.can_submit, before.actions.send_notify, (await initCard()).can_submit], [null, true, true, true], '对照：卡片未删时可发起');
    assert.strictEqual((await post(U.pm, '/nodes/' + init.id + '/materials/' + key + '/remove-card', { reason: '误建卡片，确认删除' })).status, 201);
    const after = (await get(U.pm, base2 + '/notifications')).body;
    assert.deepStrictEqual([after.submit_block.block_code, after.can_submit, after.actions.send_notify], ['SCOPE_REJECTED', false, false]);
    assert.ok(after.recipients.every((r) => r.can_send === false));
    const cardAfter = await initCard();
    assert.deepStrictEqual([cardAfter.submit_block.block_code, cardAfter.can_submit], ['SCOPE_REJECTED', false], '立项卡与通知读面同一判定');
    const real = await post(U.pm, base2 + '/notify', { basis_version_id: basis2 });
    expectErr(real, 409, 'SYSBUILD_STATE');
    assert.strictEqual(real.body.message, after.submit_block.message, '预估的原因文案 = 实际送审被拒的文案');
    assert.ok(real.body.message.includes('已删除的自建材料卡片'), real.body.message);
    assert.strictEqual((await get(U.pm, '/package-versions/' + pv)).body.version.status, 'draft', '被拒后草稿仍是草稿');
    const snapNow = (await get(U.pm, '/package-versions/' + pv)).body.snapshot_json;
    assert.strictEqual((await patch(U.pm, '/package-versions/' + pv, { snapshot_json: { ...snapNow, material_version_ids: (snapNow.material_version_ids || []).filter((id) => id !== mv.body.version.id) } })).status, 200);
    const cleared = (await get(U.pm, base2 + '/notifications')).body;
    assert.deepStrictEqual([cleared.submit_block, cleared.can_submit, cleared.actions.send_notify], [null, true, true], '移除引用后恢复');
    assert.strictEqual((await post(U.pm, base2 + '/notify', { user_id: U.del, basis_version_id: basis2 })).status, 200);
  });

  test(T_M3, async () => {
    // M3（B25）：写端点在事务内重核当前审核状态——已收悉的版本再次收悉 / 退回 409（旧页面的按钮），与材料列表的 ack / return_raw 标志同一个判定；退回后仍可收悉；新版本使审核状态重置。
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const overall = (await nodesOf(pid)).find((n) => n.template_key === 'p_overall');
    const base = '/nodes/' + overall.id + '/materials/raw-requirements';
    const flags = async () => { const a = (await get(U.pm, '/projects/' + pid + '/materials')).body.cards.find((c) => c.key === 'requirements-document').raw_requirements.actions; return [a.ack, a.return_raw]; };
    const reviewEvents = async () => (await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id = ? AND event_type IN ('raw_requirements_acked', 'raw_requirements_returned')", [pid])).n;
    const v1 = await post(U.pm, base + '/versions', { body: '原始业务痛点与核心场景说明' });
    assert.strictEqual(v1.status, 201, v1.text);
    const vid1 = v1.body.version.id;
    assert.deepStrictEqual(await flags(), [true, true]);
    const returned = await post(U.pm, base + '/return', { reason: '请补充审批角色清单与历史数据迁移口径', version_id: vid1 });
    assert.strictEqual(returned.status, 201, returned.text);
    assert.deepStrictEqual(await flags(), [true, true], '退回之后仍可收悉 / 再退回');
    const acked = await post(U.pm, base + '/ack', { note: '已收悉并开始梳理完整需求文档', version_id: vid1 });
    assert.strictEqual(acked.status, 201, acked.text);
    assert.deepStrictEqual(await flags(), [false, false], '已收悉：两个动作都禁用');
    const events = await reviewEvents();
    // 旧页面（已收悉之前打开的）再点收悉 / 退回：409，不追加事件
    expectErr(await post(U.pm, base + '/ack', { note: '再次收悉', version_id: vid1 }), 409, 'SYSBUILD_STATE');
    expectErr(await post(U.pm, base + '/return', { reason: '请补充审批角色清单与历史数据迁移口径', version_id: vid1 }), 409, 'SYSBUILD_STATE');
    assert.strictEqual(await reviewEvents(), events, '被拒的再次收悉 / 退回不追加审核事件');
    // 补传新版本后审核状态重置：新版本可收悉
    const v2 = await post(U.pm, base + '/versions', { body: '补充审批角色与历史迁移口径后的版本' });
    assert.strictEqual(v2.status, 201, v2.text);
    assert.deepStrictEqual(await flags(), [true, true]);
    assert.strictEqual((await post(U.pm, base + '/ack', { note: '收悉新版本', version_id: v2.body.version.id })).status, 201);
  });

  test(T_M4, async () => {
    // M4（B27）：材料「可新增版本」由同一个函数判定，版本详情、材料列表、上传端点一致——已标为不适用、已删除的自建卡都不可新增；恢复适用后放开。
    const pid = await H.newProject('outsource');
    const contract = (await nodesOf(pid)).find((n) => n.template_key === 'p_contract');
    const listItem = async (key) => (await get(U.pm, '/projects/' + pid + '/materials')).body.materials.find((m) => m.material_key === key);
    const detailFlag = async (vid) => (await get(U.pm, '/material-versions/' + vid)).body.actions.new_version;
    const upload1 = (key, extra) => post(U.pm, '/nodes/' + contract.id + '/materials/' + key + '/versions', { body: '正文版', ...extra });
    const v1 = await upload1('contract-order');
    assert.strictEqual(v1.status, 201, v1.text);
    const vid = v1.body.version.id;
    assert.deepStrictEqual([await detailFlag(vid), (await listItem('contract-order')).actions.new_version], [true, true], '对照：未声明不适用时可新增');
    assert.strictEqual((await post(U.pm, '/nodes/' + contract.id + '/materials/contract-order/not-applicable', { reason: '此测试场景不涉及合同或实际运维移交' })).status, 201);
    assert.deepStrictEqual([await detailFlag(vid), (await listItem('contract-order')).actions.new_version], [false, false], '已标为不适用：详情与列表都不可新增');
    expectErr(await upload1('contract-order'), 409, 'SYSBUILD_STATE');
    assert.strictEqual((await post(U.pm, '/nodes/' + contract.id + '/materials/contract-order/restore-applicable', { reason: '补材料前先恢复适用' })).status, 201);
    assert.deepStrictEqual([await detailFlag(vid), (await listItem('contract-order')).actions.new_version], [true, true], '恢复适用后放开');
    assert.strictEqual((await upload1('contract-order')).status, 201);
    // 已删除的自建卡：列表（有历史版本才列出）、详情、上传三处一致
    const card = await post(U.pm, '/nodes/' + contract.id + '/material-cards', { name: '合同补充资料' });
    assert.strictEqual(card.status, 201, card.text);
    const key = card.body.material.material_key;
    const cv = await upload1(key, { attachment_ids: [await H.stageAtt(pid, U.pm, 'c')] });
    assert.strictEqual(cv.status, 201, cv.text);
    assert.deepStrictEqual([await detailFlag(cv.body.version.id), (await listItem(key)).actions.new_version], [true, true]);
    assert.strictEqual((await post(U.pm, '/nodes/' + contract.id + '/materials/' + key + '/remove-card', { reason: '误建卡片，确认删除' })).status, 201);
    assert.deepStrictEqual([await detailFlag(cv.body.version.id), (await listItem(key)).actions.new_version], [false, false], '已删除的自建卡：详情与列表都不可新增');
    expectErr(await upload1(key), 409, 'SYSBUILD_STATE');
  });

  test(T_M6, async () => {
    // M6（B18）：确认任务已处理（已确认、版本已生效）后该方领导换人——名单按原确认人与原意图呈现历史，不提示「请改发」，也不把确认 / 回执归到现任领导名下；
    //   对照：任务仍待确认时换人照旧提示改发（另见 B18 用例）。
    const kit = T.getKit();
    await prepDing(U.pm, U.own, U.del, U.m2, U.x3);
    const pid = await H.newProject('inhouse');
    const party = await H.seedParty(pid, '业务协作部', U.own, U.del);
    const basisId = await upBasis(pid, 'a');
    const base = '/projects/' + pid + '/initiation';
    assert.strictEqual((await post(U.pm, base + '/notify', { basis_version_id: basisId })).status, 200, '全员发送：自动发起并通知确认人');
    const rows = async () => (await get(U.pm, base + '/notifications')).body.recipients;
    const pvId = (await get(U.pm, base + '/notifications')).body.package_version.id;
    await H.confirmAll(pvId);
    const leaderRow = async () => (await rows()).find((r) => r.role_key === 'demand_leader');
    const sentRow = await leaderRow();
    assert.deepStrictEqual([sentRow.user_id, sentRow.confirm_status, sentRow.notify_status], [U.own, 'confirmed', 'sent'], '换人前：原领导已确认、已发送');
    assert.deepStrictEqual((await get(U.pm, base + '/notifications')).body.former_confirmations, [], '换人前没有原确认人历史');
    // 换人：m2 任领导、x3 任负责人
    const demand = (await get(U.pm, '/projects/' + pid)).body.parties.find((p) => p.id === party.party);
    const swap = await put(U.pm, '/parties/' + party.party + '/people', { leader_user_id: U.m2, representative_user_id: U.x3, expected_appointment_id: demand.owner.appointment_id, expected_delegation_id: demand.delegate.delegation_id, reason: '该方领导调整' });
    assert.strictEqual(swap.status, 200, swap.text);
    const afterBody = (await get(U.pm, base + '/notifications')).body;
    const after = afterBody.recipients;
    // FB-1e M1：原确认人的历史单独放在 former_confirmations，不占名单行；名单只由现任人员生成
    assert.strictEqual(afterBody.former_confirmations.length, 1);
    const former = afterBody.former_confirmations[0];
    assert.deepStrictEqual(
      [former.user_id, former.confirm_owner_changed, former.confirm_note, former.confirm_status, former.notify_status, former.can_send],
      [U.own, false, '原确认人（该方领导此后已变更）', 'confirmed', 'sent', false],
      '已处理任务：按原确认人与原意图呈现历史，不提示改发：' + JSON.stringify(former)
    );
    assert.ok(!after.some((r) => r.user_id === U.own), '原确认人不在发送名单里（他不是现任人员）');
    const newLeader = after.find((r) => r.role_key === 'demand_leader');
    assert.deepStrictEqual([newLeader.user_id, newLeader.needs_confirm, newLeader.confirm_status, newLeader.confirm_owner_changed, newLeader.notify_status], [U.m2, false, null, false, 'not_sent'], '现任领导名下没有这份历史确认，按普通知会对象呈现：' + JSON.stringify(newLeader));
    assert.ok(after.every((r) => r.confirm_owner_changed === false));
    const bulk = await post(U.pm, base + '/notify', {});
    assert.strictEqual(bulk.status, 200, bulk.text);
    assert.strictEqual(bulk.body.summary.confirm_changed, 0, '已处理任务不计「确认人已变更」');
    void kit;
  });

  // ── FB-1e（codex 306 + 预筛）──────────────────────────────────────────────────────────────────────────────────────────────
  test(T_M1E, async () => {
    // 306 M1：发送名单只由现任人员生成；原确认人（历史）放进 former_confirmations，不占名单行。
    //   场景 A：原领导 own 确认后改任同方代表（m2 任领导）——own 作为现任代表的知会项仍在名单、可发送，原确认历史仍可见；场景 B：领导位空缺——历史照样可见、名单里没有领导行。
    await prepDing(U.pm, U.own, U.del, U.m2, U.x3);
    const intentsOf = (pid, uid) => sqlAll('SELECT purpose, status FROM sysbuild_send_intents WHERE project_id = ? AND recipient_user_id = ? ORDER BY id', [pid, uid]);
    // 场景 A
    const pidA = await H.newProject('inhouse');
    const partyA = await H.seedParty(pidA, '业务协作部', U.own, U.del);
    const basisA = await upBasis(pidA, 'a');
    const baseA = '/projects/' + pidA + '/initiation';
    assert.strictEqual((await post(U.pm, baseA + '/notify', { basis_version_id: basisA })).status, 200, '全员发送：自动发起并通知确认人 own 与负责人 del');
    await H.confirmAll((await get(U.pm, baseA + '/notifications')).body.package_version.id);
    const demandA = (await get(U.pm, '/projects/' + pidA)).body.parties.find((p) => p.id === partyA.party);
    const swap = await put(U.pm, '/parties/' + partyA.party + '/people', { leader_user_id: U.m2, representative_user_id: U.own, expected_appointment_id: demandA.owner.appointment_id, expected_delegation_id: demandA.delegate.delegation_id, reason: '原领导改任代表' });
    assert.strictEqual(swap.status, 200, swap.text);
    const viewA = (await get(U.pm, baseA + '/notifications')).body;
    const ownRow = viewA.recipients.find((r) => r.user_id === U.own);
    assert.ok(ownRow, '原领导作为现任代表仍在发送名单里：' + JSON.stringify(viewA.recipients.map((r) => [r.user_id, r.role_key])));
    assert.deepStrictEqual([ownRow.role_key, ownRow.needs_confirm, ownRow.confirm_status, ownRow.notify_status, ownRow.can_send], ['demand_delegate', false, null, 'not_sent', true], '他的现任代表知会项可发送，不挂历史确认状态');
    assert.deepStrictEqual(viewA.recipients.filter((r) => r.user_id === U.own).length, 1, '同一人在名单里只有一行');
    const m2Row = viewA.recipients.find((r) => r.user_id === U.m2);
    assert.deepStrictEqual([m2Row.role_key, m2Row.needs_confirm, m2Row.confirm_status, m2Row.notify_status], ['demand_leader', false, null, 'not_sent'], '现任领导不挂原领导已处理的确认任务，按普通知会对象呈现');
    assert.strictEqual(viewA.former_confirmations.length, 1);
    const hist = viewA.former_confirmations[0];
    assert.deepStrictEqual([hist.user_id, hist.confirm_status, hist.notify_status, hist.can_send, hist.can_query_read], [U.own, 'confirmed', 'sent', false, true], '历史行：原确认、原意图与回执资格保留，不可发送');
    assert.ok(viewA.recipients.every((r) => r.former_confirmer === undefined), '名单行不再带 former_confirmer 标记');
    const sendOwn = await post(U.pm, baseA + '/notify', { user_id: U.own });
    assert.strictEqual(sendOwn.status, 200, sendOwn.text);
    assert.strictEqual(sendOwn.body.summary.sent, 1, '逐人发送给他的现任代表知会项');
    assert.deepStrictEqual((await intentsOf(pidA, U.own)).map((r) => [r.purpose, r.status]), [['confirm_request', 'sent'], ['initiation_notice', 'sent']], '原确认请求意图原样保留，另有一条立项通知意图');
    const afterSend = (await get(U.pm, baseA + '/notifications')).body;
    assert.deepStrictEqual([afterSend.recipients.find((r) => r.user_id === U.own).notify_status, afterSend.former_confirmations[0].notify_status], ['sent', 'sent']);
    // 原确认人的回执仍可按 user_id 查（逐人查询的对象 = 名单 + 历史）
    assert.strictEqual((await post(U.pm, baseA + '/read-status', { user_id: U.own })).status, 200);
    // 场景 B：领导位空缺
    const pidB = await H.newProject('inhouse');
    const partyB = await H.seedParty(pidB, '业务协作部', U.own, U.del);
    const basisB = await upBasis(pidB, 'b');
    const baseB = '/projects/' + pidB + '/initiation';
    assert.strictEqual((await post(U.pm, baseB + '/notify', { basis_version_id: basisB })).status, 200);
    await H.confirmAll((await get(U.pm, baseB + '/notifications')).body.package_version.id);
    const demandB = (await get(U.pm, '/projects/' + pidB)).body.parties.find((p) => p.id === partyB.party);
    await sqlRun("UPDATE sysbuild_appointments SET status = 'ended', ended_at = '2026-12-03 10:00:00', end_reason = '领导离任（测试）' WHERE id = ?", [demandB.owner.appointment_id]);
    const viewB = (await get(U.pm, baseB + '/notifications')).body;
    assert.ok(!viewB.recipients.some((r) => r.role_key === 'demand_leader'), '领导位空缺：名单里没有领导行');
    assert.strictEqual(viewB.former_confirmations.length, 1, '领导位空缺：原确认历史仍可见');
    assert.deepStrictEqual([viewB.former_confirmations[0].user_id, viewB.former_confirmations[0].confirm_status, viewB.former_confirmations[0].notify_status], [U.own, 'confirmed', 'sent']);
    assert.ok(viewB.recipients.some((r) => r.user_id === U.del && r.role_key === 'demand_delegate' && r.notify_status === 'sent'), '现任负责人的知会项不受影响');
    assert.strictEqual((await post(U.pm, baseB + '/read-status', { user_id: U.own })).status, 200, '原确认人已不在名单里，他收到的确认请求回执仍可按 user_id 查（查已读的对象 = 名单 + 历史）');
  });

  // FB-1f（307 M1 固化）：立项通知名单「按人去重」成立的前提 = 同一项目里一个账号只属于一个参与方。把甲方现任领导 / 负责人任命为乙方领导或负责人，
  //   在人员更换入口（membership-people.js eligibleMember）被 409 拒绝，所以跨方兼任领导的名单行不会出现，去重只会发生在同一方内（领导改任同方代表，上面场景 A）。
  //   FB-2f T22：领导、负责人两条请求拆成两个独立用例（原先放在同一个用例里，前一条被放开时后一条根本不执行，两条变异无法各自判红）；
  //   期望的状态码与文案取自 eligibleMember 的拒绝文案（手写，不取自实际回包）；每个用例末尾核甲乙两方四个现任岗位都没变。
  const CROSS_MSG = '该账号已有其他项目内归属，请先移出后再添加';
  async function crossPartyFixture() {
    const pid = await H.newProject('inhouse');
    const jia = await H.seedParty(pid, '甲部', U.own, U.del);
    const yi = await H.seedParty(pid, '乙部', U.x1, U.x2);
    const posts = async () => {
      const parties = (await get(U.pm, '/projects/' + pid)).body.parties;
      const j = parties.find((p) => p.id === jia.party);
      const y = parties.find((p) => p.id === yi.party);
      // FB-2g 第三节 Y9：快照里加上甲方领导的任职编号与负责人的授权编号——被拒的任命若悄悄把甲方任职结束再重开，用户编号不变而这两个编号会变
      return { jiaLeader: j.owner.user_id, jiaResponsible: j.delegate.user_id, jiaAppointment: j.owner.appointment_id, jiaDelegation: j.delegate.delegation_id, yiLeader: y.owner.user_id, yiResponsible: y.delegate.user_id, yiAppointment: y.owner.appointment_id, yiDelegation: y.delegate.delegation_id };
    };
    const original = await posts();
    assert.deepStrictEqual([original.jiaLeader, original.jiaResponsible, original.yiLeader, original.yiResponsible], [U.own, U.del, U.x1, U.x2], '前置：四个现任岗位');
    assert.ok(Number.isSafeInteger(original.jiaAppointment) && original.jiaAppointment > 0 && Number.isSafeInteger(original.jiaDelegation) && original.jiaDelegation > 0, '前置：甲方领导的任职编号与负责人的授权编号都读得到：' + JSON.stringify(original));
    return { pid, jia, yi, posts, original };
  }
  test(T_M1E_CROSS_LEADER, async () => {
    const { yi, posts, original } = await crossPartyFixture();
    const toLeader = await put(U.pm, '/parties/' + yi.party + '/people', { leader_user_id: U.own, representative_user_id: U.x2, expected_appointment_id: original.yiAppointment, expected_delegation_id: original.yiDelegation, reason: '把甲部现任领导任命为乙部领导（应被拒）' });
    assert.deepStrictEqual([toLeader.status, toLeader.body.code, toLeader.body.message], [409, 'SYSBUILD_STATE', CROSS_MSG], '甲部现任领导不能被任命为乙部领导：' + toLeader.text);
    assert.deepStrictEqual(await posts(), original, '被拒后甲乙两方四个现任岗位与任职 / 授权编号都不变');
  });
  test(T_M1E_CROSS_RESPONSIBLE, async () => {
    const { yi, posts, original } = await crossPartyFixture();
    const toRep = await put(U.pm, '/parties/' + yi.party + '/people', { leader_user_id: U.x1, representative_user_id: U.del, expected_appointment_id: original.yiAppointment, expected_delegation_id: original.yiDelegation, reason: '把甲部现任负责人任命为乙部负责人（应被拒）' });
    assert.deepStrictEqual([toRep.status, toRep.body.code, toRep.body.message], [409, 'SYSBUILD_STATE', CROSS_MSG], '甲部现任负责人不能被任命为乙部负责人：' + toRep.text);
    assert.deepStrictEqual(await posts(), original, '被拒后甲乙两方四个现任岗位与任职 / 授权编号都不变');
  });

  test(T_MS1, async () => {
    // M-1：发起预估（立项卡 / 通知 GET 的 submit_block）与写端点用同一个「将要提交的快照」构造 + 同一份送审取数。
    //   ①撤回 v1 之后没有草稿，写端点按最新一版（v1）的快照建新草稿；v1 里引用的自建卡被删后，预估同样被拒。②草稿保留的非依据材料附件被遮蔽：预估与写端点一致被拒。
    const mkCardMaterial = async (pid, init, hex) => {
      const card = await post(U.pm, '/nodes/' + init.id + '/material-cards', { name: '立项补充必做项' });
      assert.strictEqual(card.status, 201, card.text);
      const key = card.body.material.material_key;
      const att = await H.stageAtt(pid, U.pm, hex);
      const mv = await post(U.pm, '/nodes/' + init.id + '/materials/' + key + '/versions', { body: '补充正文', attachment_ids: [att] });
      assert.strictEqual(mv.status, 201, mv.text);
      return { key, att, mv: mv.body.version.id };
    };
    const sameAsEstimate = (real, block, label) => {
      assert.deepStrictEqual([real.body.code, real.body.message, real.body.block_code], [block.code, block.message, block.block_code], label + '：写端点的拒绝与预估同码同文：' + JSON.stringify([real.body, block]));
    };
    // ①
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const basis = await upBasis(pid, 'a');
    const init = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const base = '/projects/' + pid + '/initiation';
    const cm = await mkCardMaterial(pid, init, 'c');
    const draftId = await H.mkVersion(await H.mkPackage(pid, 'initiation'));
    const draftSnap = (await get(U.pm, '/package-versions/' + draftId)).body.snapshot_json;
    assert.strictEqual((await patch(U.pm, '/package-versions/' + draftId, { snapshot_json: { ...draftSnap, material_version_ids: [...(draftSnap.material_version_ids || []), cm.mv] } })).status, 200);
    assert.strictEqual((await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basis })).status, 200, '首次逐人发送：提交 v1（带着自建卡材料）');
    assert.strictEqual((await post(U.pm, '/package-versions/' + draftId + '/withdraw', { reason: '撤回后重新调整立项材料' })).status, 200);
    const noDraft = (await get(U.pm, base + '/notifications')).body;
    assert.deepStrictEqual([noDraft.package_version, noDraft.submit_block, noDraft.can_submit], [null, null, true], '对照：撤回后没有草稿，自建卡未删时可再次发起');
    assert.strictEqual((await post(U.pm, '/nodes/' + init.id + '/materials/' + cm.key + '/remove-card', { reason: '误建卡片，确认删除' })).status, 201);
    const rejected = (await get(U.pm, base + '/notifications')).body;
    assert.deepStrictEqual([rejected.submit_block && rejected.submit_block.block_code, rejected.can_submit, rejected.actions.send_notify], ['SCOPE_REJECTED', false, false], '没有草稿：预估按最新一版（v1）的快照判，被删自建卡的引用被拒');
    assert.ok(rejected.recipients.every((r) => r.can_send === false));
    // FB-1f L-g：写端点被拒时整笔回滚——它在同一事务里先建了新草稿再送审被拒，所以拒绝前后版本 / 确认任务 / 发送意图 / 事件的计数都要不变
    const rows1 = () => sqlGet(
      `SELECT (SELECT COUNT(*) FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ?) AS vers,
              (SELECT COUNT(*) FROM sysbuild_confirm_tasks WHERE project_id = ?) AS tasks,
              (SELECT COUNT(*) FROM sysbuild_send_intents WHERE project_id = ?) AS intents,
              (SELECT COUNT(*) FROM sysbuild_events WHERE project_id = ?) AS events`,
      [pid, pid, pid, pid]
    );
    const before1 = await rows1();
    const real = await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basis });
    expectErr(real, 409, 'SYSBUILD_STATE');
    sameAsEstimate(real, rejected.submit_block, '①');
    assert.ok(real.body.message.includes('已删除的自建材料卡片'), real.body.message);
    assert.deepStrictEqual(await rows1(), before1, '①被拒后没有新版本行、确认任务、发送意图和新事件（整笔回滚）');
    // ②
    const pid2 = await H.newProject('inhouse');
    await H.seedParty(pid2, '业务协作部', U.own, U.del);
    const basis2 = await upBasis(pid2, 'b');
    const init2 = (await nodesOf(pid2)).find((n) => n.template_key === 'p_initiation');
    const base2 = '/projects/' + pid2 + '/initiation';
    const cm2 = await mkCardMaterial(pid2, init2, 'd');
    const draft2 = await H.mkVersion(await H.mkPackage(pid2, 'initiation'));
    const snap2 = (await get(U.pm, '/package-versions/' + draft2)).body.snapshot_json;
    // FB-2g 第三节 Y7：草稿里引用的是第一版依据 basis2，随后又传了第二版 basis2b——写端点会把草稿改写成引用最新依据 basis2b（被拒时这次改写必须整笔回滚）。
    //   两个编号必须不同，否则「被拒前后草稿不变」在替换目标与原引用相同的情形下什么也证明不了
    assert.strictEqual((await patch(U.pm, '/package-versions/' + draft2, { snapshot_json: { ...snap2, material_version_ids: [...(snap2.material_version_ids || []), basis2, cm2.mv] } })).status, 200);
    const basis2b = await upBasis(pid2, 'e');
    assert.notStrictEqual(basis2b, basis2, '前置：自动替换的目标（最新依据）与草稿原先引用的依据不是同一个版本');
    const okView = (await get(U.pm, base2 + '/notifications')).body;
    assert.deepStrictEqual([okView.submit_block, okView.can_submit], [null, true], '对照：附件可用时可发起');
    assert.strictEqual((await post(U.pm, '/attachments/' + cm2.att + '/mask', { reason: '补充材料含受控信息，先遮蔽该附件' })).status, 200);
    const maskedView = (await get(U.pm, base2 + '/notifications')).body;
    assert.deepStrictEqual([maskedView.submit_block && maskedView.submit_block.block_code, maskedView.can_submit, maskedView.actions.send_notify], ['SCOPE_REJECTED', false, false], '草稿保留的非依据材料附件被遮蔽：预估被拒');
    // FB-2f T24：写端点被拒要整笔回滚——草稿的原始 snapshot_json、updated_at 和本项目事件条数都不变（它在同一事务里会按「最新合格依据」改写草稿快照，被拒时必须一并撤销）
    const draftRow = () => sqlGet('SELECT status, snapshot_json, updated_at FROM sysbuild_package_versions WHERE id = ?', [draft2]);
    const eventCount2 = async () => (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_events WHERE project_id = ?', [pid2])).n;
    const draftBefore = await draftRow();
    const eventsBefore2 = await eventCount2();
    assert.strictEqual(draftBefore.status, 'draft', '前置：被拒前是草稿');
    const refsBefore = JSON.parse(draftBefore.snapshot_json).material_version_ids;
    assert.deepStrictEqual([refsBefore.includes(basis2), refsBefore.includes(basis2b)], [true, false], '前置：草稿引用的是旧依据、不含最新依据（写端点会把它改写成引用最新依据）：' + JSON.stringify(refsBefore));
    const real2 = await post(U.pm, base2 + '/notify', { basis_version_id: basis2b });
    assert.strictEqual(real2.status, 400, real2.text);
    sameAsEstimate(real2, maskedView.submit_block, '②');
    assert.strictEqual((await get(U.pm, '/package-versions/' + draft2)).body.version.status, 'draft', '被拒后草稿仍是草稿');
    const draftAfter = await draftRow();
    assert.deepStrictEqual([draftAfter.snapshot_json, draftAfter.updated_at, draftAfter.status], [draftBefore.snapshot_json, draftBefore.updated_at, 'draft'], '②被拒后草稿的原始快照与更新时间都没变（整笔回滚）');
    assert.strictEqual(await eventCount2(), eventsBefore2, '②被拒后没有新增事件');
    const refsAfter = JSON.parse(draftAfter.snapshot_json).material_version_ids;
    assert.deepStrictEqual([refsAfter.includes(basis2), refsAfter.includes(basis2b)], [true, false], '②被拒后草稿仍引用旧依据，没有被改写成引用最新依据：' + JSON.stringify(refsAfter));
  });

  // FB-2g 第三节 W1（317 M3）：自动发起的快照 = 来源快照（有草稿取草稿，否则取最新一版）里的正文与非依据材料原样继承，立项依据换成此刻绑定的最新一版。
  //   两条来源路径各给一份可区分的正文与一张自建卡材料；项目 A 里先有一版被撤回的版本、后有一份草稿，两者正文不同——自动发起必须取草稿的，不取撤回版的。
  test(T_W1, async () => {
    const mkCard = async (pid, init, name, hex) => {
      const card = await post(U.pm, '/nodes/' + init.id + '/material-cards', { name });
      assert.strictEqual(card.status, 201, card.text);
      const att = await H.stageAtt(pid, U.pm, hex);
      const mv = await post(U.pm, '/nodes/' + init.id + '/materials/' + card.body.material.material_key + '/versions', { body: name + '正文', attachment_ids: [att] });
      assert.strictEqual(mv.status, 201, mv.text);
      return mv.body.version.id;
    };
    const snapOf = async (vid) => (await get(U.pm, '/package-versions/' + vid)).body.snapshot_json;
    const sorted = (ids) => [...ids].map(Number).sort((a, b) => a - b);
    const setDraft = async (vid, text, ids) => {
      const cur = await snapOf(vid);
      const r = await patch(U.pm, '/package-versions/' + vid, { snapshot_json: { ...cur, text, material_version_ids: ids } });
      assert.strictEqual(r.status, 200, r.text);
    };

    // ── 项目 A：来源 = 草稿（先有一版撤回版，正文不同）──
    const pidA = await H.newProject('inhouse');
    await H.seedParty(pidA, '业务协作部', U.own, U.del);
    const initA = (await nodesOf(pidA)).find((n) => n.template_key === 'p_initiation');
    const baseA = '/projects/' + pidA + '/initiation';
    const a1 = await upBasis(pidA, 'a');
    const cardOld = await mkCard(pidA, initA, 'W1 撤回版自建卡', 'd');
    const pkgA = await H.mkPackage(pidA, 'initiation');
    const vOld = await H.mkVersion(pkgA);
    await setDraft(vOld, 'W1 撤回版正文 A', [a1, cardOld]);
    assert.strictEqual((await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: a1 })).status, 200, '前置：撤回版先发起');
    assert.strictEqual((await post(U.pm, '/package-versions/' + vOld + '/withdraw', { reason: 'W1 撤回后改用新草稿' })).status, 200);
    const a2 = await upBasis(pidA, 'b');
    const cardDraft = await mkCard(pidA, initA, 'W1 草稿自建卡', 'e');
    const vDraft = await H.mkVersion(pkgA);
    await setDraft(vDraft, 'W1 草稿正文 A', [a1, cardDraft]);
    const a3 = await upBasis(pidA, 'c');
    assert.deepStrictEqual([new Set([a1, a2, a3]).size, vDraft !== vOld], [3, true], '前置：三版依据、撤回版与草稿是两个版本');
    const sentA = await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: a3 });
    assert.strictEqual(sentA.status, 200, sentA.text);
    const verA = (await get(U.pm, baseA + '/notifications')).body.package_version;
    assert.deepStrictEqual([verA.id, verA.status], [vDraft, 'pending'], '草稿路径：发起的就是这份草稿');
    const snapA = await snapOf(verA.id);
    assert.strictEqual(snapA.text, 'W1 草稿正文 A', '草稿路径：正文原样继承草稿的（不取撤回版的，也不取依据正文）');
    assert.deepStrictEqual(sorted(snapA.material_version_ids), sorted([cardDraft, a3]), '草稿路径：非依据材料（草稿自建卡）原样保留，草稿里引用的旧依据 a1 去掉（a2 本就不在草稿里），只剩最新绑定的依据 a3；撤回版的自建卡不进来：' + JSON.stringify(snapA.material_version_ids));

    // ── 项目 B：来源 = 最新一版（撤回版），没有草稿 ──
    const pidB = await H.newProject('inhouse');
    await H.seedParty(pidB, '业务协作部', U.own, U.del);
    const initB = (await nodesOf(pidB)).find((n) => n.template_key === 'p_initiation');
    const baseB = '/projects/' + pidB + '/initiation';
    const b1 = await upBasis(pidB, 'a');
    const cardB = await mkCard(pidB, initB, 'W1 撤回版自建卡 B', 'd');
    const pkgB = await H.mkPackage(pidB, 'initiation');
    const vB1 = await H.mkVersion(pkgB);
    await setDraft(vB1, 'W1 撤回版正文 B', [b1, cardB]);
    assert.strictEqual((await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: b1 })).status, 200, '前置：第一次发起');
    assert.strictEqual((await post(U.pm, '/package-versions/' + vB1 + '/withdraw', { reason: 'W1 撤回后依据换版' })).status, 200);
    // FB-2h T21（321 M1）：再准备第二份撤回版（正文与材料都与第一份不同）——两份撤回版并存时，必须继承较新的那份（versions[0]），第一份的正文与自建卡不得进来
    const b2 = await upBasis(pidB, 'b');
    const cardB2 = await mkCard(pidB, initB, 'W1 较新撤回版自建卡 B', 'f');
    const vB2 = await H.mkVersion(pkgB);
    assert.notStrictEqual(vB2, vB1, '前置：第二份撤回版是另一个版本');
    await setDraft(vB2, 'W1 较新撤回版正文 B', [b2, cardB2]);
    assert.strictEqual((await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: b2 })).status, 200, '前置：第二份撤回版发起');
    assert.strictEqual((await post(U.pm, '/package-versions/' + vB2 + '/withdraw', { reason: 'W1 第二次撤回' })).status, 200);
    const b3 = await upBasis(pidB, 'c');
    const viewB = (await get(U.pm, baseB + '/notifications')).body;
    assert.strictEqual(viewB.package_version, null, '前置：撤回后没有草稿也没有活动版本');
    assert.deepStrictEqual([viewB.auto_source.version_id, viewB.auto_source.status], [vB2, 'superseded'], '前置：来源 = 较新的撤回版');
    const sentB = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: b3 });
    assert.strictEqual(sentB.status, 200, sentB.text);
    const verB = (await get(U.pm, baseB + '/notifications')).body.package_version;
    assert.deepStrictEqual([verB.id !== vB1 && verB.id !== vB2, verB.status], [true, 'pending'], '撤回版路径：按最新一版新建了草稿并发起（不是两份撤回版中的任何一份）');
    const snapB = await snapOf(verB.id);
    assert.strictEqual(snapB.text, 'W1 较新撤回版正文 B', '撤回版路径：正文原样继承较新撤回版的（不取较早那份的）');
    assert.deepStrictEqual(sorted(snapB.material_version_ids), sorted([cardB2, b3]), '撤回版路径：较新撤回版的自建卡原样保留，旧依据 b2 换成最新绑定的 b3，较早撤回版的自建卡不进来：' + JSON.stringify(snapB.material_version_ids));
    // FB-2h T21：项目 A「草稿早于最新历史版本」：版本编号随建立顺序递增，同一个包里新建版本一定排在已有撤回版之后（mkVersion 只在没有草稿时才能再建），
    //   所以「草稿的版本号小于某个历史版本」在业务流程里造不出来（草稿永远是版本号最大的一份）；来源判定 `find(草稿) || versions[0]` 的先后取舍只能由「有草稿取草稿」一种形态体现，由上面项目 A 的断言覆盖。
  });

  test(T_GUARD, async () => {
    // M-2：在进程内注入待自动派发编号，验证立项通知的事务内兜底仍会抛错并整体回滚。
    //   逐人首发必须 500 SYSBUILD_INTERNAL、整个事务回滚（没有包 / 版本 / 确认任务 / 意图 / 新事件），钉钉替身也没有任何调用。实例模式没有对应手段 → 跳过。
    if (!(T.getFixedToday && T.getFixedToday())) return T.SKIP;
    const kit = T.getKit();
    await prepDing(U.pm, U.own, U.del, U.m2, U.x3);
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const basisId = await upBasis(pid, 'e');
    const base = '/projects/' + pid + '/initiation';
    const counts = () => sqlGet(
      `SELECT (SELECT COUNT(*) FROM sysbuild_packages WHERE project_id = ?) AS pkgs,
              (SELECT COUNT(*) FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ?) AS vers,
              (SELECT COUNT(*) FROM sysbuild_confirm_tasks WHERE project_id = ?) AS tasks,
              (SELECT COUNT(*) FROM sysbuild_send_intents WHERE project_id = ?) AS intents,
              (SELECT COUNT(*) FROM sysbuild_events WHERE project_id = ?) AS events`,
      [pid, pid, pid, pid, pid]
    );
    const before = await counts();
    assert.deepStrictEqual([before.pkgs, before.vers, before.tasks, before.intents], [0, 0, 0, 0], '前置：尚未发起');
    const core = require(require('node:path').join(T.getModuleDir(), 'confirm-core.js'));
    const original = core.createTaskWithRevision;
    let insertedPendingId = false;
    if (kit) kit.ding.reset();
    try {
      core.createTaskWithRevision = async (q, user, o) => {
        const created = await original(q, user, o);
        q.sendIntentIds.push(1); // 模拟上游误登记待自动投递编号，事务内守卫须在投递前回滚。
        insertedPendingId = true;
        return created;
      };
      expectErr(await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basisId }), 500, 'SYSBUILD_INTERNAL');
      assert.ok(insertedPendingId, '测试确实将待投递编号登记到本事务');
      await new Promise((resolve) => setTimeout(resolve, 150)); // 给事务后的自动派发留出时间：它不该有东西可派
      assert.deepStrictEqual(await counts(), before, '整个事务回滚：没有包 / 版本 / 确认任务 / 发送意图 / 新事件');
      if (kit) assert.strictEqual(kit.ding.sends().length, 0, '钉钉替身没有任何调用');
    } finally {
      core.createTaskWithRevision = original;
    }
    const ok = await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basisId });
    assert.strictEqual(ok.status, 200, '对照：恢复正常提交后同一请求成功：' + ok.text);
    assert.deepStrictEqual([ok.body.submitted, ok.body.summary.sent], [true, 1]);
  });

  test(T_REF, async () => {
    // 306 L2：复核提醒意图的展示映射按「同项目 + work_task + work_task_review_submitted」关联提交事件；关联不上时不把事件编号当任务编号，返回空任务引用。
    const pid = await H.newProject('outsource');
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const devNode = await startDevNode(pid);
    const created = await post(U.m1, '/nodes/' + devNode.id + '/tasks', { title: '展示映射用任务', assignee_user_id: U.x2 });
    assert.strictEqual(created.status, 201, created.text);
    const taskId = created.body.task.id;
    const submitted = await post(U.x2, '/tasks/' + taskId + '/submit-review', { text: '已处理并部署到测试环境，请核对。' });
    assert.strictEqual(submitted.status, 200, submitted.text);
    const submissionId = submitted.body.task.review.latest_submission.event_id;
    const otherEvent = await sqlGet("SELECT id FROM sysbuild_events WHERE project_id = ? AND event_type = 'work_task_created' ORDER BY id DESC LIMIT 1", [pid]);
    assert.ok(otherEvent && otherEvent.id !== submissionId);
    const seedIntent = async (refId) => {
      await sqlRun(
        "INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, channel, status, attempts, last_error) VALUES (?, 'work_task_review_notify', 'task_review_submission', ?, ?, 'dingtalk', 'failed', 1, '夹具失败')",
        [pid, refId, U.own]
      );
      return (await sqlGet('SELECT MAX(id) AS id FROM sysbuild_send_intents')).id;
    };
    const good = await seedIntent(submissionId);
    const wrongType = await seedIntent(otherEvent.id); // 事件存在、同项目，但不是提交事件
    const gone = await seedIntent(987654321); // 事件不存在
    const items = (await get(U.pm, '/projects/' + pid + '/send-intents')).body.items;
    const pick = (id) => items.find((i) => i.id === id);
    assert.deepStrictEqual([pick(good).ref_type, pick(good).ref_id, pick(good).ref_node_id], ['work_task', taskId, devNode.id], '对照：提交事件映射成所属任务');
    for (const [id, label] of [[wrongType, '不是提交事件'], [gone, '事件不存在']]) {
      assert.deepStrictEqual([pick(id).ref_type, pick(id).ref_id, pick(id).ref_node_id], ['task_review_submission', null, null], label + '：引用失效，不把事件编号当任务编号：' + JSON.stringify(pick(id)));
    }
  });

  test(T_FROZEN, async () => {
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    await H.seedParty(pid, '第二业务部', U.m2, U.x3); // 第二个需求方：整个过程中始终有没发过的人，读标志才有可区分的对象
    const initiation = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const upBasis = async (hex) => {
      const att = await H.stageAtt(pid, U.pm, hex);
      const r = await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] });
      assert.strictEqual(r.status, 201, r.text);
      return { att, mv: r.body.version.id };
    };
    const base = '/projects/' + pid + '/initiation';
    const view = async () => (await get(U.pm, base + '/notifications')).body;
    const b1 = await upBasis('d');
    assert.strictEqual((await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: b1.mv })).status, 200, '首次发送自动建包并提交，冻结依据 = b1');
    // 复用路径、依据完好：读面给出冻结依据编号，可发送
    let v = await view();
    assert.deepStrictEqual([v.frozen_basis_ok, v.frozen_basis_version_id, v.frozen_basis_version_ids], [true, b1.mv, [b1.mv]]);
    assert.strictEqual(v.actions.send_notify, true);
    // 补传了更新的依据：最新依据 ≠ 冻结依据；复用路径带最新编号 409，带冻结编号才行
    const b2 = await upBasis('e');
    v = await view();
    assert.deepStrictEqual([v.latest_basis_version_id, v.frozen_basis_version_id], [b2.mv, b1.mv], '读面分开给最新依据与冻结依据');
    expectErr(await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: b2.mv }), 409, 'SYSBUILD_STATE');
    assert.strictEqual((await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: b1.mv })).status, 200, '带冻结依据编号成功');
    // 冻结依据的附件被遮蔽（失效），项目另有新的合格依据：读标志与写端点都按冻结依据判——不能发
    assert.strictEqual((await post(U.pm, '/attachments/' + b1.att + '/mask', { reason: '立项依据含受控信息，先遮蔽' })).status, 200);
    v = await view();
    assert.strictEqual(v.has_basis, true, '项目仍有合格的新依据');
    assert.deepStrictEqual([v.frozen_basis_ok, v.frozen_basis_version_id, v.frozen_basis_version_ids], [false, null, []]);
    assert.strictEqual(v.actions.send_notify, false, '读标志并入冻结依据');
    assert.ok(v.recipients.every((r) => r.can_send === false), '名单行 can_send 同样为假');
    expectErr(await post(U.pm, base + '/notify', { basis_version_id: b2.mv }), 409, 'SYSBUILD_STATE');
    // 还没有活动版本时（自动建包路径）这三个字段为空
    const pid2 = await H.newProject('inhouse');
    await H.seedParty(pid2, '业务协作部', U.own, U.del);
    const v2 = (await get(U.pm, '/projects/' + pid2 + '/initiation/notifications')).body;
    assert.deepStrictEqual([v2.frozen_basis_ok, v2.frozen_basis_version_id, v2.frozen_basis_version_ids], [null, null, []]);
  });

  // FB-2e B1（308 H1）：立项通知发送带页面所见的确认版本编号 expected_package_version_id；写事务内选出 activeVer 之后、任何写入之前比对。
  test(T_B1, async () => {
    // FB-2r2 MUST：本用例的合法发送收件人是 U.del / U.own。真实实例里他们取自本地库快照的普通用户，多数没有钉钉号——没有钉钉号又没有手机号或反查失败时意图落成 failed
    //   （routes/sysbuild/notify.js 的收件人解析），而静止规则把 failed 算作未静止，T_B1 就会每次因「未进入静止状态」判红。进程内夹具给每个用户都配了 ding-u<id>，所以进程内看不出来。
    //   做法同 T_B2：只给这两人绑钉钉号，改之前记下原值，无论本体通过与否都在真正的 finally 里还原；不放宽静止规则（failed 仍算未静止）。
    const dingUsers = [U.del, U.own];
    const dingOriginals = new Map();
    for (const uid of dingUsers) dingOriginals.set(uid, (await sqlGet('SELECT dingtalk_user_id AS d FROM users WHERE id = ?', [uid])).d);
    let bodyFailed = false;
    let bodyError;
    try {
      for (const uid of dingUsers) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
      await notifyVersionBody(dingUsers);
    } catch (e) {
      bodyFailed = true;
      bodyError = e;
      throw e;
    } finally {
      const restoreFailures = [];
      for (const [uid, original] of dingOriginals) {
        try { await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', [original, uid]); } catch (e) { restoreFailures.push(uid + '：' + (e && e.message ? e.message : String(e))); }
      }
      if (restoreFailures.length) {
        const note = '[另：还原钉钉号失败 ' + restoreFailures.join('；') + ']';
        if (bodyFailed) {
          try { bodyError.message += '\n' + note; } catch (_) { console.error(note); }
        } else {
          throw new Error('还原钉钉号失败：' + restoreFailures.join('；'));
        }
      }
    }
  });
  async function notifyVersionBody(dingUsers) {
    const pid = await H.newProject('inhouse');
    const ext = extGuard('T_B1', pid); // 每个被拒步骤各自核外发：步骤开跑前等静止，差值必须为 0，库内无新增（FB-2r Q12 规则；不再共用用例级 floor）
    // FB-2r2 MUST 的前置断言：每次合法发送之后，该次发送产生的意图（本项目 id 大于发送前的最大编号）都必须是 sent——不是 failed / pending。
    //   为什么要这条：合法发送落成 failed 时，后面每个被拒步骤都会因「静止状态等不到」判红，红的原因却写在别处；这里在源头直接说明白。requireNew = 这次发送必须产生新意图。
    const projectIntentFloor = async () => ((await sqlGet('SELECT COALESCE(MAX(id), 0) AS m FROM sysbuild_send_intents WHERE project_id = ?', [pid])).m);
    const assertLegitSent = async (label, floorBefore, requireNew) => {
      const deadline = Date.now() + 10000;
      let rows;
      for (;;) {
        rows = await sqlAll('SELECT id, recipient_user_id AS u, status, attempts, last_error FROM sysbuild_send_intents WHERE project_id = ? AND id > ? ORDER BY id', [pid, floorBefore]);
        if (!rows.some((r) => r.status === 'pending') || Date.now() > deadline) break;
        await sleep(50);
      }
      // 驱动钩子（FB-2r2）：把该次发送产生的第一条意图改成 failed，证明下面的断言会拦下「合法发送没有成功」
      if (process.env.SYSBUILD_FB2R2_SIMULATE_LEGIT_FAILED === label && rows.length > 0) {
        await sqlRun("UPDATE sysbuild_send_intents SET status = 'failed' WHERE id = ?", [rows[0].id]);
        rows = await sqlAll('SELECT id, recipient_user_id AS u, status, attempts, last_error FROM sysbuild_send_intents WHERE project_id = ? AND id > ? ORDER BY id', [pid, floorBefore]);
      }
      if (requireNew) assert.ok(rows.length > 0, '前置（' + label + '）：合法发送没有成功——这次发送没有产生任何意图，静止规则无从落定');
      // 口径：sent = 已落成终态。「无需发送」的跳过也落成 sent（last_error 以「无需发送」开头，见 routes/sysbuild/notify.js:534-536），同样算落定——它不挡静止；所以这里不要求 last_error 为空
      const bad = rows.filter((r) => r.status !== 'sent');
      assert.strictEqual(bad.length, 0, '前置（' + label + '）：合法发送没有成功，静止规则会因此等不到（该次发送的意图必须都是 sent）：' + JSON.stringify(bad.map((r) => ({ id: r.id, recipient: r.u, status: r.status, attempts: r.attempts, last_error: r.last_error, 已绑钉钉号: dingUsers.includes(r.u) }))));
    };
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const initiation = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const att = await H.stageAtt(pid, U.pm, 'f');
    const basisRes = await post(U.pm, '/nodes/' + initiation.id + '/materials/initiation-basis/versions', { body: '立项批复', attachment_ids: [att] });
    assert.strictEqual(basisRes.status, 201, basisRes.text);
    const basis = basisRes.body.version.id;
    const base = '/projects/' + pid + '/initiation';
    const view = async () => (await get(U.pm, base + '/notifications')).body;
    const counts = () => sqlGet(
      `SELECT (SELECT COUNT(*) FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ?) AS vers,
              (SELECT COUNT(*) FROM sysbuild_confirm_tasks WHERE project_id = ?) AS tasks,
              (SELECT COUNT(*) FROM sysbuild_send_intents WHERE project_id = ?) AS intents`,
      [pid, pid, pid]
    );
    // 断言 4：页面所见没有活动版本（显式 null）且确实没有 → 自动建包路径，成功并发起 v1
    const floorFirst = await projectIntentFloor();
    const first = await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basis, expected_package_version_id: null });
    assert.strictEqual(first.status, 200, first.text);
    await assertLegitSent('首次发送', floorFirst, true);
    const v1 = (await view()).package_version;
    assert.strictEqual(v1.status, 'pending', '带 null 且没有活动版本：成功并发起待确认版本');
    // v1 撤回，同一份依据重新发起 v2
    const floorWithdraw = await projectIntentFloor();
    assert.strictEqual((await post(U.pm, '/package-versions/' + v1.id + '/withdraw', { reason: '撤回后用同一份依据重新发起' })).status, 200);
    await assertLegitSent('撤回 v1', floorWithdraw, false); // 撤回本身可能不产生意图；有就必须是 sent
    // FB-2g 第三节 X6：v1 撤回之后、v2 建立之前，旧页面（停在 v1 上）带 v1 的编号发送 → 409，不建新包、不建新版本、不建确认任务与意图、不外发
    let stateWithdrawn = await initiationState(pid); // FB-2j 328 H1：外发不在这份快照里，由下面的 ext.step 按步骤核（步骤开始时先等前面成功的发送落定）；FB-2k M2：这里取的只用于下面的前置断言，被拒步骤用的基线在 ext.step 的前置等待之后重取（prepare）
    // FB-2n M4（332 M4）：本段依赖的前提（只有 v1、没有活动版本）写成函数，对初次快照和 prepare 在前置等待之后重取的基线各验一次——等待期间若版本状态变了，旧快照上的前置断言仍成立、新基线却带着变化进入拒绝断言
    //   FB-2p M4（334 M4）：v1 的状态按撤回接口实际落库的值明确断言——POST /sysbuild/package-versions/:vid/withdraw 在写事务内执行
    //   `UPDATE sysbuild_package_versions SET status = 'superseded' … WHERE id = ? AND status = 'pending'`（routes/sysbuild/confirm.js:289），回包的 version.status 也是 'superseded'（:300）；
    //   所以撤回后 v1 的确切状态是 'superseded'，不再只用「不在活动集合」排除法（那样 v1 进入任何别的非活动状态也会通过）。排除法断言保留（只收紧）。
    const assertWithdrawnPremise = (st, where) => {
      assert.deepStrictEqual(st.versions.map((v) => [v.id, v.status]), [[v1.id, 'superseded']], '前置（' + where + '）：撤回之后只有 v1 一个版本，且状态是撤回接口落库的 superseded：' + JSON.stringify(st.versions.map((v) => [v.id, v.status])));
      assert.deepStrictEqual([st.versions.map((v) => v.id), st.versions.some((v) => ['draft', 'pending', 'effective'].includes(v.status))], [[v1.id], false], '前置（' + where + '）：撤回之后只有 v1 一个版本且不再是草稿 / 待确认 / 已生效（没有活动版本）：' + JSON.stringify(st.versions.map((v) => [v.id, v.status])));
    };
    assertWithdrawnPremise(stateWithdrawn, '步骤开始前的快照');
    await ext.step('撤回后建 v2 之前带 v1 的编号', async () => {
      const staleBeforeV2 = await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basis, expected_package_version_id: v1.id });
      expectErr(staleBeforeV2, 409, 'SYSBUILD_STATE');
      assert.ok(staleBeforeV2.body.message.includes('立项确认版本已变化'), staleBeforeV2.body.message);
      //   X6 不单配变异（预筛 L5）：这条 409 在写事务内抛出，整笔写入随事务一起回滚，所以被拒后的整体状态与原来的条数比较重合（同一个事务回滚同时让两种比较都成立）；
      //   要让整体比较单独变红，得把写入挪到事务之外，而那样的改动在本文件里没有对应的变异落点，所以这里的整体比较是补强，不配变异；拒绝本身（状态码 / 错误码）由上面的 expectErr 与各编号比较变异守住。
      assert.deepStrictEqual(await initiationState(pid), stateWithdrawn, '撤回后建 v2 之前带 v1 的编号被拒：没有新包 / 新版本 / 确认任务 / 意图');
    }, async () => { stateWithdrawn = await initiationState(pid); assertWithdrawnPremise(stateWithdrawn, '前置等待之后重取的基线'); }); // FB-2k M2：基线在前置等待之后、被拒请求之前取；FB-2n M4：重取后重新验证前提
    const floorSecond = await projectIntentFloor();
    const second = await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basis });
    assert.strictEqual(second.status, 200, second.text);
    await assertLegitSent('v2 发送', floorSecond, true);
    const v2 = (await view()).package_version;
    assert.deepStrictEqual([v2.status, v2.id !== v1.id], ['pending', true], '对照：v2 是另一个版本、待确认');
    // 断言 1：旧页面所见是 v1 → 409，整笔不写（版本 / 确认任务 / 发送意图条数不变）
    let before = await counts();
    let stateBefore = await initiationState(pid); // FB-2g 第三节 X6：比条数之外，还比版本内容 / 确认任务及修订 / 意图关键字段（外发由 ext.step 按步骤核）；FB-2k M2：每个被拒步骤的 prepare 里重取，这里取的只是初值
    // FB-2m H-1（预筛）：库基线只在「合法写入之后的第一个被拒步骤」的 prepare 里重取（rebase，FB-2k M2 的做法：等待期间才落定的前序合法投递事件不吸进基线之外）；
    //   两次合法写入之间后面的被拒步骤不再 rebase，prepare 只断言「上一被拒步骤之后、前置等待之后没有迟到写入」——否则第 k 步被拒请求的迟到异步写入会被第 k+1 步的 rebase 收进新基线。
    //   汇总断言（下面 counts() 与 before 比）比对的是第一份基线。
    //   本例的合法写入位置：v2 的建立（上面 second）之后第一个被拒步骤 = 「带旧版本编号 v1」（rebase）；v1 撤回之后的「撤回后建 v2 之前带 v1 的编号」同样 rebase（见上）。
    //   FB-2r Q12：每个被拒步骤开跑前由 extGuard 等本项目进入静止（没有在途 / 可重试的意图、外发计数稳定），合法发送落定之后才跑它。
    // FB-2n M4：本段依赖的前提（版本只有 v1、v2，v1 已撤回，活动版本恰为待确认的 v2）；初值与 rebase 重取之后各验一次
    const assertV2Premise = (st, where) => {
      assert.deepStrictEqual(st.versions.map((v) => v.id), [v1.id, v2.id], '前置（' + where + '）：版本恰为 v1、v2：' + JSON.stringify(st.versions.map((v) => [v.id, v.status])));
      assert.deepStrictEqual(st.versions.filter((v) => ['draft', 'pending', 'effective'].includes(v.status)).map((v) => [v.id, v.status]), [[v2.id, 'pending']], '前置（' + where + '）：活动版本只有待确认的 v2');
      // FB-2p M4：v1 按撤回接口落库的状态明确断言（confirm.js:289 把 pending 改为 superseded），v2 是待确认——两个版本的确切状态一起断言
      assert.deepStrictEqual(st.versions.map((v) => [v.id, v.status]), [[v1.id, 'superseded'], [v2.id, 'pending']], '前置（' + where + '）：v1 是撤回后的 superseded、v2 是待确认');
    };
    assertV2Premise(stateBefore, '段首初值');
    const rebase = async () => { before = await counts(); stateBefore = await initiationState(pid); assertV2Premise(stateBefore, '前置等待之后重取的基线'); };
    const unchanged = (label) => async () => {
      assert.deepStrictEqual(await counts(), before, label + '：上一被拒步骤之后、前置等待之后没有迟到写入（计数与该段第一份基线一致）');
      assert.deepStrictEqual(await initiationState(pid), stateBefore, label + '：上一被拒步骤之后、前置等待之后没有迟到写入（整体状态与该段第一份基线一致）');
    };
    await ext.step('带旧版本编号 v1', async () => {
      const stale = await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: basis, expected_package_version_id: v1.id });
      expectErr(stale, 409, 'SYSBUILD_STATE');
      assert.ok(stale.body.message.includes('立项确认版本已变化'), stale.body.message);
      assert.deepStrictEqual(await counts(), before, '带旧版本编号被拒后，版本 / 确认任务 / 发送意图条数不变');
      assert.deepStrictEqual(await initiationState(pid), stateBefore, '带旧版本编号被拒后，版本（编号 / 状态 / 快照）、确认任务及修订、意图关键字段都不变');
    }, rebase);
    // 断言 2：页面所见没有活动版本（null）而实际已有待确认版本 → 409，计数不变
    await ext.step('带 null 而已有活动版本', async () => {
      expectErr(await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: basis, expected_package_version_id: null }), 409, 'SYSBUILD_STATE');
      assert.deepStrictEqual(await counts(), before, '带 null 而已有活动版本被拒后计数不变');
      assert.deepStrictEqual(await initiationState(pid), stateBefore, '带 null 而已有活动版本被拒后整体状态不变');
    }, unchanged('带 null 而已有活动版本'));
    // 断言 5（FB-2g 第三节 X5）：非法值逐项过表——JSON 数字才算数：数字字符串（含当前版本编号的字符串形态）、单元素数组、布尔、小数、零、负数、超出安全整数、对象一律 400，字段名指向 expected_package_version_id；
    //   每一行被拒后整体状态都不变（同一张表里先看状态码 / 错误码 / 字段，再看没有任何写入）
    const badTable = [
      ['数字字符串', '5'], ['当前版本编号的数字字符串', String(v2.id)], ['单元素数组', [v2.id]], ['布尔 true', true], ['布尔 false', false],
      ['小数', 1.5], ['当前版本编号加小数', v2.id + 0.5], ['零', 0], ['负数', -1], ['当前版本编号的负数', -v2.id],
      ['超出安全整数', 9007199254740993], ['科学计数大数', 1e21], ['空对象', {}], ['空字符串', ''],
    ];
    for (const [name, bad] of badTable) {
      await ext.step('非法值 ' + name, async () => {
        const r = await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: basis, expected_package_version_id: bad });
        assert.deepStrictEqual([r.status, r.body.code, r.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_package_version_id'], '非法值 ' + name + ' ' + JSON.stringify(bad) + '：' + r.text);
        assert.ok(String(r.body.message).includes('不合法'), name + '：提示写明不合法：' + r.body.message);
        assert.deepStrictEqual(await initiationState(pid), stateBefore, '非法值 ' + name + ' 被拒后整体状态不变');
      }, unchanged('非法值 ' + name));
    }
    assert.deepStrictEqual(await counts(), before, '非法值被拒后计数不变（与该段第一份基线比：「带旧版本编号 v1」步骤的基线）');
    assert.deepStrictEqual(await initiationState(pid), stateBefore, '非法值全部被拒后整体状态仍与该段第一份基线一致（按段比，不只比最后一步）');
    // 断言 3：带正确的 v2 编号 → 成功（确认人的确认请求意图随之建立）
    const floorOk = await projectIntentFloor();
    const ok = await post(U.pm, base + '/notify', { user_id: U.own, basis_version_id: basis, expected_package_version_id: v2.id });
    assert.strictEqual(ok.status, 200, ok.text);
    assert.ok((await counts()).intents > before.intents, '带正确版本编号：发送写入了意图');
    await assertLegitSent('带正确版本编号发送', floorOk, true);
    // FB-2z-s4a：该字段已必带（缺 → 400，见 B3.4 用例的 apiUnbound 断言）；这里是「页面照常发送」，凭据由 api() 补齐
    const floorPlain = await projectIntentFloor();
    assert.strictEqual((await post(U.pm, base + '/notify', { user_id: U.del, basis_version_id: basis })).status, 200, '页面照常发送（凭据由 api() 补齐）');
    await assertLegitSent('不带版本编号发送', floorPlain, false); // 对同一版本同一收件人可能是重复发送、不新建意图；有新意图就必须是 sent
    // FB-2r Q12：汇总——每个被拒步骤都必须已核（任何未核都让用例判红，原因列出步骤与理由）
    ext.summary();
  }

  // FB-2g G1（313 H1）：自动发起绑定来源版本——读接口 auto_source；写端点 expected_source_version_id / expected_source_revision 在写事务内、建包 / 建草稿 / 改写草稿 / 发起之前比对。
  test(T_G1, async () => {
    const sha16 = (text) => crypto.createHash('sha256').update(String(text === null || text === undefined ? '' : text)).digest('hex').slice(0, 16);
    const countsOf = (pid) => sqlGet(
      `SELECT (SELECT COUNT(*) FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ?) AS vers,
              (SELECT COUNT(*) FROM sysbuild_confirm_tasks WHERE project_id = ?) AS tasks,
              (SELECT COUNT(*) FROM sysbuild_send_intents WHERE project_id = ?) AS intents,
              (SELECT COUNT(*) FROM sysbuild_events WHERE project_id = ?) AS events`,
      [pid, pid, pid, pid]
    );
    const snapRow = (vid) => sqlGet('SELECT status, snapshot_json, updated_at FROM sysbuild_package_versions WHERE id = ?', [vid]);

    // ── 项目 B：已有草稿 ──
    const pidB = await H.newProject('inhouse');
    await H.seedParty(pidB, '业务协作部', U.own, U.del);
    const basisB = await upBasis(pidB, 'a');
    const baseB = '/projects/' + pidB + '/initiation';
    const viewB = async () => (await get(U.pm, baseB + '/notifications')).body;
    assert.strictEqual((await viewB()).auto_source, null, '①一个版本都没有：auto_source = null');
    const vid = await H.mkVersion(await H.mkPackage(pidB, 'initiation'));
    const srcB = (await viewB()).auto_source;
    const detailB = (await get(U.pm, '/package-versions/' + vid)).body;
    assert.deepStrictEqual([srcB.version_id, srcB.version_no, srcB.status], [vid, 1, 'draft'], '①有草稿：来源 = 这份草稿');
    assert.match(srcB.revision, /^[0-9a-f]{16}$/);
    assert.strictEqual(srcB.revision, detailB.version.revision, '①来源修订 = 版本详情接口给的修订');
    // ④ 页面说没有版本，而此刻已有草稿 → 409，整笔不写
    const cB0 = await countsOf(pidB);
    const nullVsDraft = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_package_version_id: null, expected_source_version_id: null });
    expectErr(nullVsDraft, 409, 'SYSBUILD_STATE');
    assert.ok(nullVsDraft.body.message.includes('立项草稿已变化'), nullVsDraft.body.message);
    assert.deepStrictEqual(await countsOf(pidB), cB0, '④被拒后版本 / 确认任务 / 意图 / 事件条数不变');
    // ⑤ 类型校验：每种非法值 400，字段名指向出错的那个
    const okRev = srcB.revision;
    for (const bad of ['5', 0, -1, 1.5, true, [vid], {}]) {
      const r = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_source_version_id: bad, expected_source_revision: okRev });
      assert.deepStrictEqual([r.status, r.body.code, r.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_source_version_id'], '来源编号非法值 ' + JSON.stringify(bad));
    }
    const noRev = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_source_version_id: vid });
    assert.deepStrictEqual([noRev.status, noRev.body.field], [400, 'expected_source_revision'], '有来源编号缺修订 → 400');
    for (const bad of [123, true, ['x'], '']) {
      const r = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_source_version_id: vid, expected_source_revision: bad });
      assert.deepStrictEqual([r.status, r.body.field], [400, 'expected_source_revision'], '修订非法值 ' + JSON.stringify(bad));
    }
    const revWithNull = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_source_version_id: null, expected_source_revision: okRev });
    assert.deepStrictEqual([revWithNull.status, revWithNull.body.field], [400, 'expected_source_revision'], '来源编号为 null 时不得带修订 → 400');
    const revAlone = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_source_revision: okRev });
    assert.deepStrictEqual([revAlone.status, revAlone.body.field], [400, 'expected_source_revision'], '键不存在时不得带修订 → 400');
    assert.deepStrictEqual(await countsOf(pidB), cB0, '⑤非法值被拒后计数不变');
    // 来源编号对不上（草稿编号不是此刻的来源）→ 409
    const wrongId = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_source_version_id: vid + 100000, expected_source_revision: okRev });
    expectErr(wrongId, 409, 'SYSBUILD_STATE');
    // ③ 草稿被另一请求改过（编号不变、内容变）→ 带旧修订 409，草稿没有被改写，也没有建新意图
    const saved = await patch(U.pm, '/package-versions/' + vid, { snapshot_json: { ...detailB.snapshot_json, text: '另一页面改过的立项正文' }, expected_revision: okRev });
    assert.strictEqual(saved.status, 200, saved.text);
    const rowAfterEdit = await snapRow(vid);
    const cB1 = await countsOf(pidB);
    const staleRev = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_package_version_id: null, expected_source_version_id: vid, expected_source_revision: okRev });
    expectErr(staleRev, 409, 'SYSBUILD_STATE');
    assert.ok(staleRev.body.message.includes('立项草稿已变化'), staleRev.body.message);
    assert.deepStrictEqual(await snapRow(vid), rowAfterEdit, '③被拒后草稿的快照、更新时间、状态都没被改写');
    assert.deepStrictEqual(await countsOf(pidB), cB1, '③被拒后没有新版本、确认任务、意图、事件');
    const srcB1 = (await viewB()).auto_source;
    assert.deepStrictEqual([srcB1.version_id, srcB1.revision === okRev, srcB1.revision === saved.body.version.revision], [vid, false, true], '③读接口的修订随草稿内容变了');
    // ② 带对的来源 → 成功，发起了立项确认
    const okB = await post(U.pm, baseB + '/notify', { user_id: U.del, basis_version_id: basisB, expected_package_version_id: null, expected_source_version_id: vid, expected_source_revision: srcB1.revision });
    assert.strictEqual(okB.status, 200, okB.text);
    assert.strictEqual(okB.body.submitted, true, '②带对的来源：自动发起了立项确认');
    assert.strictEqual((await get(U.pm, '/package-versions/' + vid)).body.version.status, 'pending');
    assert.strictEqual((await viewB()).auto_source, null, '有待确认版本（复用路径）：auto_source 恒为 null');

    // ── 项目 A：一个版本都没有；上一版被撤回且没有草稿 ──
    const pidA = await H.newProject('inhouse');
    await H.seedParty(pidA, '业务协作部', U.own, U.del);
    const basisA = await upBasis(pidA, 'b');
    const baseA = '/projects/' + pidA + '/initiation';
    const viewA = async () => (await get(U.pm, baseA + '/notifications')).body;
    assert.strictEqual((await viewA()).auto_source, null);
    const firstA = await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: basisA, expected_package_version_id: null, expected_source_version_id: null });
    assert.strictEqual(firstA.status, 200, '页面说没有版本且确实没有：成功 ' + firstA.text);
    const v1 = (await viewA()).package_version;
    assert.strictEqual((await post(U.pm, '/package-versions/' + v1.id + '/withdraw', { reason: '撤回后没有草稿' })).status, 200);
    const viewNoDraft = await viewA();
    assert.strictEqual(viewNoDraft.package_version, null, '前置：撤回后没有草稿也没有活动版本');
    const srcA = viewNoDraft.auto_source;
    const rowV1 = await snapRow(v1.id);
    assert.notStrictEqual(rowV1.status, 'draft');
    assert.deepStrictEqual([srcA.version_id, srcA.version_no, srcA.status, srcA.revision], [v1.id, 1, rowV1.status, sha16(rowV1.snapshot_json)], '①上一版被撤回且无草稿：来源 = 该版，修订照算');
    const cA0 = await countsOf(pidA);
    expectErr(await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: basisA, expected_package_version_id: null, expected_source_version_id: null }), 409, 'SYSBUILD_STATE');
    expectErr(await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: basisA, expected_package_version_id: null, expected_source_version_id: v1.id, expected_source_revision: 'ffffffffffffffff' }), 409, 'SYSBUILD_STATE');
    assert.deepStrictEqual(await countsOf(pidA), cA0, '没有草稿时对不上的来源被拒：不建新草稿、不发起');
    const secondA = await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: basisA, expected_package_version_id: null, expected_source_version_id: v1.id, expected_source_revision: srcA.revision });
    assert.strictEqual(secondA.status, 200, '带对的来源（上一版）：成功 ' + secondA.text);
    const v2 = (await viewA()).package_version;
    assert.deepStrictEqual([v2.status, v2.id !== v1.id], ['pending', true], '按上一版新建草稿并发起');
    // 复用分支（有活动版本）不核来源字段
    const reuse = await post(U.pm, baseA + '/notify', { user_id: U.own, basis_version_id: basisA, expected_package_version_id: v2.id, expected_source_version_id: 999999, expected_source_revision: '0000000000000000' });
    assert.strictEqual(reuse.status, 200, '复用分支不核来源字段：' + reuse.text);
    // FB-2z-s4a：自动发起分支的来源字段已必带（缺 → 400，见 B3.4 用例的 apiUnbound 断言）；这里是「页面照常发送」，凭据由 api() 补齐
    assert.strictEqual((await post(U.pm, '/package-versions/' + v2.id + '/withdraw', { reason: '再撤回一次' })).status, 200);
    const plain = await post(U.pm, baseA + '/notify', { user_id: U.del, basis_version_id: basisA });
    assert.strictEqual(plain.status, 200, '⑥页面照常发送（来源字段由 api() 补齐）：' + plain.text);
  });

  // FB-2e B2（310 H1）：复核提醒带页面所见那一轮的提交事件编号 expected_submission_event_id，写事务内与当前轮比对；不带 = 沿用现状。
  test(T_B2, async () => {
    // FB-2g 第三节 X7：钉钉号只绑给本用例里真正会收到复核提醒的人（任务发起人 PM 与需求方负责人 del），改之前记下原值，无论断言是否通过都在 finally 里还原；
    //   收件人是否真的落在这两人之内，下面在第一次提醒之后用意图的收件人核实，不靠假设
    const dingUsers = [U.pm, U.del];
    const dingOriginals = new Map();
    for (const uid of dingUsers) dingOriginals.set(uid, (await sqlGet('SELECT dingtalk_user_id AS d FROM users WHERE id = ?', [uid])).d);
    // FB-2h T27（321 L1）：还原放进真正的 finally（本体里再抛出任何东西、或以后在本体前后加代码，都不会漏掉还原）；用独立标志记「本体是否失败」，
    //   不靠「异常变量非空」判断（本体抛出的值可能是假值）；每条还原异常稳妥格式化（异常不一定是 Error）；本体失败优先——还原失败只作为说明附在本体异常上、本体异常照常抛出，本体通过时还原失败才单独报错。
    let bodyFailed = false;
    let bodyError;
    try {
      for (const uid of dingUsers) await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', ['ding-u' + uid, uid]);
      await reviewRemindBody(dingUsers);
    } catch (e) {
      bodyFailed = true;
      bodyError = e;
      throw e;
    } finally {
      const restoreFailures = [];
      for (const [uid, original] of dingOriginals) {
        try { await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', [original, uid]); } catch (e) { restoreFailures.push(uid + '：' + (e && e.message ? e.message : String(e))); }
      }
      if (restoreFailures.length) {
        const note = '[另：还原钉钉号失败 ' + restoreFailures.join('；') + ']';
        if (bodyFailed) {
          try { bodyError.message += '\n' + note; } catch (_) { console.error(note); }
        } else {
          throw new Error('还原钉钉号失败：' + restoreFailures.join('；'));
        }
      }
    }
  });
  async function reviewRemindBody(dingUsers) {
    const pid = await H.newProject('outsource');
    const ext = extGuard('T_B2', pid); // FB-2j 328 H1 / M1：每个被拒步骤各自核外发
    await seedDev(pid);
    const demand = await H.seedParty(pid, '业务协作部', U.own, U.del);
    await addMember(pid, U.m1, { party: demand.party });
    const devNode = await startDevNode(pid);
    const created = await post(U.pm, '/nodes/' + devNode.id + '/tasks', { title: '复核提醒绑定本轮', assignee_user_id: U.x2 });
    assert.strictEqual(created.status, 201, created.text);
    const tid = created.body.task.id;
    const reviewIntents = () => sqlGet("SELECT COUNT(*) AS n FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'work_task_review_notify'", [pid]);
    const s1 = await post(U.x2, '/tasks/' + tid + '/submit-review', { text: '第一轮说明：已修正导出表头，请核对。' });
    assert.strictEqual(s1.status, 200, s1.text);
    const sid1 = s1.body.task.review.latest_submission.event_id;
    const externalBeforeN1 = externalCount({ missingAsZero: true }); // FB-2h L5：日志文件还不存在也按 0 作基线，下面的外发前置不再静默跳过
    // FB-2h T25（321 M5）：第一次复核提醒之前先记下本项目已有的复核提醒意图，之后只核「本次新增」的那几条（不拿历史意图凑数）
    const reviewIntentRows = () => sqlAll("SELECT id, recipient_user_id AS u, status FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'work_task_review_notify' ORDER BY id", [pid]);
    const knownIntentIds = new Set((await reviewIntentRows()).map((r) => r.id));
    const n1 = await post(U.x2, '/tasks/' + tid + '/notify-review', { expected_submission_event_id: sid1 });
    assert.strictEqual(n1.status, 200, '带当前轮编号：成功 ' + n1.text);
    // FB-2g 第三节 X7：核实上面只绑给 PM 与需求方负责人的钉钉号确实覆盖了真实收件人——本次新增的意图非空、收件人都在这两人之内、状态都是 sent，并且这一次提醒确实走到了外发替身
    const newIntents = (await reviewIntentRows()).filter((r) => !knownIntentIds.has(r.id));
    assert.ok(newIntents.length > 0 && newIntents.every((r) => dingUsers.includes(r.u) && r.status === 'sent'), '前置：本次新增的复核提醒意图收件人都在已绑钉钉号的两人之内、状态都是 sent：' + JSON.stringify([newIntents, dingUsers]));
    // 预筛 M3：取不到钉钉替身记录（既无进程内替身、也无数据根）时跳过这条外发前置，不拿 null 与数字比；其余前置（收件人、意图 sent）照核
    if (externalBeforeN1 !== null) {
      assert.ok(externalCount() > externalBeforeN1, '前置：第一次提醒确实经外发替身发出（钉钉号绑定生效）：' + JSON.stringify({
        before: externalBeforeN1,
        after: externalCount(),
        reply: { ok: n1.body.ok, deliveries: n1.body.deliveries },
        intents: await sqlAll("SELECT id, recipient_user_id, status, attempts, last_error FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'work_task_review_notify' ORDER BY id", [pid]),
      }));
    }
    const rej = await post(U.pm, '/tasks/' + tid + '/review', { decision: 'reject', text: '请补充后重新提交', expected_submission_event_id: sid1 }); // F12：提出人（PM）验收
    assert.strictEqual(rej.status, 200, rej.text);
    const s2 = await post(U.x2, '/tasks/' + tid + '/submit-review', { text: '第二轮说明：已补充，请核对。', expected_review_event_id: rej.body.task.review.latest_review_event_id });
    assert.strictEqual(s2.status, 200, s2.text);
    const sid2 = s2.body.task.review.latest_submission.event_id;
    assert.notStrictEqual(sid1, sid2);
    const n2 = await post(U.x2, '/tasks/' + tid + '/notify-review', { expected_submission_event_id: sid2 });
    assert.strictEqual(n2.status, 200, '第二轮首次提醒：' + n2.text);
    // 旧弹窗（第 1 轮）确认重发 → 409，意图条数不变
    let before = await reviewIntents(); // FB-2k M2：每个被拒步骤的 prepare（rebase）里在前置等待之后重取，这里取的是初值
    // FB-2g 第三节 X6：被拒前后的整体状态——任务行、任务事件（提交 / 复核）、本项目全部发送意图的关键字段、外发替身次数
    //   FB-2h T27（321 建议②）X6 注释改正：整体比较不只与「意图条数」重合——它还守护三类意图条数看不到的东西：被拒请求原地修改任务 / 事件 / 意图行（条数不变、内容变）、
    //   事务外的写入（409 之后才补写，回滚管不到）、以及外发（钉钉发出去了，数据库回滚也收不回）。写入在事务内抛出时整笔回滚，这几类才与条数比较重合；
    //   没有单处 from / to 的变异能配「保留 409、只追加一条副作用写入」：409 的 throw（work.js notify-review）本身在写事务内，在它前面加的任何数据库写入都随事务回滚（整体状态不变），
    //   要让写入逃出回滚只能在事务外另开连接 / 外发，那是多处改动、不是单处替换，所以整体比较仍是补强、不单配变异（与预筛 L5 一致）。
    const stateOf = async () => ({
      task: await sqlGet('SELECT id, rev, handle_status, assignee_user_id, result_text FROM sysbuild_tasks WHERE id = ?', [tid]),
      // FB-2h T23（321 M3）：本任务的事件带操作人与载荷（提交 / 复核相关的内容本身），另纳入本项目全部事件（被拒的提醒不得写任何事件）
      events: await sqlAll("SELECT id, event_type, operator_id, payload_json FROM sysbuild_events WHERE object_type = 'work_task' AND object_id = ? ORDER BY id", [tid]),
      projectEvents: await sqlAll('SELECT id, object_type, object_id, event_type FROM sysbuild_events WHERE project_id = ? ORDER BY id', [pid]),
      intents: await sqlAll('SELECT id, purpose, ref_type, ref_id, recipient_user_id FROM sysbuild_send_intents WHERE project_id = ? ORDER BY id', [pid]),
      // 外发次数不放进这份快照，由 ext.step 按被拒步骤核（步骤开跑前先等本项目静止，被拒前后三类外发差值必须为 0，库内无新增意图 / 事件）
    });
    let stateBefore = await stateOf();
    // FB-2m H-1（预筛）：同 T_B1——库基线只在「合法写入之后的第一个被拒步骤」的 prepare 里重取（rebase，FB-2k M2），两次合法写入之间后面的被拒步骤 prepare 只断言「没有迟到写入」，汇总断言比第一份基线。
    //   本例的合法写入位置（逐个）：① 第 2 轮首次提醒 n2（上面）之后第一个被拒步骤 =「旧一轮 sid1 的确认重发」→ rebase；
    //   ② 其后「显式 null」「非法值 …」「旧一轮的数字字符串」只断言不变（与第一份基线比，汇总 :reviewIntents 与 stateOf 都与它比）；
    //   ③ 当前轮数字字符串重发 goodString 与带当前轮编号重发 good 两次合法写入之后的第一个被拒步骤 =「任务提醒不收 expected_submission_event_id」→ rebase。
    //   FB-2r Q12：每个被拒步骤开跑前由 extGuard 等本项目进入静止（没有在途 / 可重试的意图、外发计数稳定），上面两次合法重发的发送落定之后才会跑它。
    // FB-2n M4（332 M4）：本例依赖的事件前提写成函数，对初次快照和每次 prepare 在前置等待之后重取的基线各验一次（等待期间事件若变了，旧快照上的前置断言仍成立、新基线却带着变化进入拒绝断言）
    const rejectEventId = rej.body.task.review.latest_review_event_id;
    const assertEventPremise = (st, where) => {
      // 事件查询确实命中了夹具（非空）：两轮提交、一次退回都在里面，整体比较才不是拿空数组比空数组
      assert.ok(st.events.some((e) => e.event_type === 'work_task_review_submitted') && st.events.length >= 3, '前置（' + where + '）：任务事件查询命中夹具（至少含提交与复核事件）：' + JSON.stringify(st.events.map((e) => e.event_type)));
      assert.ok(st.projectEvents.length >= st.events.length, '前置（' + where + '）：项目事件查询命中夹具');
      // FB-2i A4（324 M2）：任务事件与项目事件查询的命中范围用 sid1、sid2 与退回事件编号核实——两轮提交事件、这次退回事件都真的在两个查询结果里，并且项目事件是任务事件的超集（编号层面）
      const taskEventIds = st.events.map((e) => e.id);
      const projectEventIds = st.projectEvents.map((e) => e.id);
      // FB-2j 328 L1：三个事件编号两两不同（同一个编号被三个标签共用时，上面「命中」检查会各自通过却什么都没分清），并且按编号查任务事件的类型——提交事件是 work_task_review_submitted，退回事件是 work_task_review_rejected
      assert.strictEqual(new Set([sid1, sid2, rejectEventId]).size, 3, '前置（' + where + '）：sid1、sid2、退回事件编号两两不同：' + JSON.stringify([sid1, sid2, rejectEventId]));
      const eventTypeOf = (id) => (st.events.find((e) => e.id === id) || {}).event_type;
      assert.deepStrictEqual([eventTypeOf(sid1), eventTypeOf(sid2), eventTypeOf(rejectEventId)], ['work_task_review_submitted', 'work_task_review_submitted', 'work_task_review_rejected'], '前置（' + where + '）：按编号查任务事件类型——sid1 / sid2 是提交事件、退回事件编号是退回事件');
      for (const [label, id] of [['第 1 轮提交事件 sid1', sid1], ['第 2 轮提交事件 sid2', sid2], ['退回事件', rejectEventId]]) {
        assert.ok(taskEventIds.includes(id), `前置（${where}）：任务事件查询命中${label}（${id}）：${JSON.stringify(taskEventIds)}`);
        assert.ok(projectEventIds.includes(id), `前置（${where}）：项目事件查询命中${label}（${id}）：${JSON.stringify(projectEventIds)}`);
      }
      assert.ok(taskEventIds.every((id) => projectEventIds.includes(id)), '前置（' + where + '）：任务事件的编号全都在项目事件查询范围内');
    };
    assertEventPremise(stateBefore, '段首初值');
    const rebase = async () => { before = await reviewIntents(); stateBefore = await stateOf(); assertEventPremise(stateBefore, '前置等待之后重取的基线'); };
    const unchanged = (label) => async () => {
      assert.deepStrictEqual(await reviewIntents(), before, label + '：上一被拒步骤之后、前置等待之后没有迟到写入（意图与该段第一份基线一致）');
      assert.deepStrictEqual(await stateOf(), stateBefore, label + '：上一被拒步骤之后、前置等待之后没有迟到写入（整体状态与该段第一份基线一致）');
    };
    await ext.step('旧一轮 sid1 的确认重发', async () => {
      const stale = await post(U.x2, '/tasks/' + tid + '/notify-review', { force_resend: true, expected_submission_event_id: sid1 });
      expectErr(stale, 409, 'SYSBUILD_STATE');
      assert.deepStrictEqual([stale.body.field, stale.body.message.includes('提交已更新')], ['expected_submission_event_id', true], stale.text);
      assert.deepStrictEqual(await reviewIntents(), before, '旧一轮的重发被拒后意图条数不变');
      assert.deepStrictEqual(await stateOf(), stateBefore, '旧一轮的重发被拒后整体状态不变（任务 / 事件 / 意图关键字段）');
    }, rebase);
    await ext.step('显式 null', async () => {
      expectErr(await post(U.x2, '/tasks/' + tid + '/notify-review', { force_resend: true, expected_submission_event_id: null }), 409, 'SYSBUILD_STATE');
      assert.deepStrictEqual(await stateOf(), stateBefore, '显式 null 被拒后整体状态不变');
    }, unchanged('显式 null'));
    // 断言（FB-2g 第三节 X5）：非法值逐项过表。这个字段走 rules.parseId（work.js 的 readExpectedSubmission）：JSON 数字须是正的安全整数，字符串须是不带前导零的十进制正整数；
    //   单元素数组、布尔、小数、零、负数、超出安全整数、带前导零 / 带空格 / 带负号的字符串、对象一律 400，字段名指向 expected_submission_event_id；每行被拒后整体状态不变
    const badTable = [
      ['单元素数组', [sid2]], ['布尔 true', true], ['布尔 false', false], ['小数', sid2 + 0.5], ['零', 0], ['负数', -sid2],
      ['超出安全整数', 9007199254740993], ['超出安全整数的十进制字符串', '9007199254740993'], ['字母字符串', 'abc'], ['空字符串', ''], ['零字符串', '0'], ['前导零字符串', '0' + sid2],
      ['带空格字符串', ' ' + sid2], ['负号字符串', '-' + sid2], ['小数字符串', sid2 + '.5'], ['空对象', {}],
    ];
    for (const [name, badValue] of badTable) {
      await ext.step('非法值 ' + name, async () => {
        const bad = await post(U.x2, '/tasks/' + tid + '/notify-review', { force_resend: true, expected_submission_event_id: badValue });
        assert.deepStrictEqual([bad.status, bad.body.code, bad.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_submission_event_id'], '非法值 ' + name + ' ' + JSON.stringify(badValue) + '：' + bad.text);
        assert.deepStrictEqual(await stateOf(), stateBefore, '非法值 ' + name + ' 被拒后整体状态不变');
      }, unchanged('非法值 ' + name));
    }
    assert.deepStrictEqual(await reviewIntents(), before, '非法 / 不一致都不写意图（与该段第一份基线比）');
    assert.deepStrictEqual(await stateOf(), stateBefore, '非法值全部被拒后整体状态仍与该段第一份基线一致（按段比，不只比最后一步）');
    // 字符串形态的编号（走 parseId）：旧一轮的数字字符串 → 409（与数字形态同一个判定）；当前轮的数字字符串 → 成功
    await ext.step('旧一轮的数字字符串', async () => {
      const staleString = await post(U.x2, '/tasks/' + tid + '/notify-review', { force_resend: true, expected_submission_event_id: String(sid1) });
      expectErr(staleString, 409, 'SYSBUILD_STATE');
      assert.deepStrictEqual([staleString.body.field, staleString.body.message.includes('提交已更新')], ['expected_submission_event_id', true], '旧一轮的数字字符串：' + staleString.text);
      assert.deepStrictEqual(await stateOf(), stateBefore, '旧一轮的数字字符串被拒后整体状态不变');
    }, unchanged('旧一轮的数字字符串'));
    const goodString =await post(U.x2, '/tasks/' + tid + '/notify-review', { force_resend: true, expected_submission_event_id: String(sid2) });
    assert.strictEqual(goodString.status, 200, '当前轮的数字字符串：成功 ' + goodString.text);
    assert.ok((await reviewIntents()).n > before.n, '当前轮的数字字符串：重发写入了意图');
    // 带第 2 轮编号 + 确认重发 → 成功
    const beforeGood = await reviewIntents();
    const good = await post(U.x2, '/tasks/' + tid + '/notify-review', { force_resend: true, expected_submission_event_id: sid2 });
    assert.strictEqual(good.status, 200, good.text);
    assert.ok((await reviewIntents()).n > beforeGood.n, '带当前轮编号：重发写入了意图');
    // 任务提醒（notify）不收这个字段
    // FB-2k L1（331 L1）：这条任务提醒拒绝也纳入 ext.step——两次成功重发之后重新取该步库基线（rebase），被拒后整体状态不变、且不外发
    await ext.step('任务提醒不收 expected_submission_event_id', async () => {
      const taskNotify = await post(U.pm, '/tasks/' + tid + '/notify', { expected_submission_event_id: sid2 });
      assert.deepStrictEqual([taskNotify.status, taskNotify.body.code], [400, 'SYSBUILD_INVALID_INPUT'], '任务提醒不收该字段');
      assert.deepStrictEqual(await stateOf(), stateBefore, '任务提醒带该字段被拒后整体状态不变');
    }, rebase);
    // FB-2r Q12：汇总——每个被拒步骤都必须已核（任何未核都让用例判红）
    ext.summary();
  }

  test('FB1 已删除自建卡：草稿引用后不能送审、版本详情不再可新增（B20）', async () => {
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    const init = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
    const pv = await H.mkVersion(await H.mkPackage(pid, 'initiation'));
    await H.declareInitiationBasis(pv);
    const card = await post(U.pm, '/nodes/' + init.id + '/material-cards', { name: '立项补充必做项' });
    assert.strictEqual(card.status, 201, card.text);
    const key = card.body.material.material_key;
    const att = await H.stageAtt(pid, U.pm, 'c');
    const mv = await post(U.pm, '/nodes/' + init.id + '/materials/' + key + '/versions', { body: '补充正文', attachment_ids: [att] });
    assert.strictEqual(mv.status, 201, mv.text);
    const mvId = mv.body.version.id;
    const snap = (await get(U.pm, '/package-versions/' + pv)).body.snapshot_json;
    const saved = await patch(U.pm, '/package-versions/' + pv, { snapshot_json: { ...snap, material_version_ids: [...(snap.material_version_ids || []), mvId] } });
    assert.strictEqual(saved.status, 200, saved.text);
    assert.strictEqual((await get(U.pm, '/material-versions/' + mvId)).body.actions.new_version, true, '对照：卡片未删时版本详情可新增');
    assert.strictEqual((await post(U.pm, '/nodes/' + init.id + '/materials/' + key + '/remove-card', { reason: '误建卡片，确认删除' })).status, 201, '草稿引用不拦删除');
    // 删除后：版本详情不可新增（与上传写端点同一删除判定）；草稿仍引用其材料，送审被拒、版本仍是草稿
    assert.strictEqual((await get(U.pm, '/material-versions/' + mvId)).body.actions.new_version, false);
    expectErr(await post(U.pm, '/nodes/' + init.id + '/materials/' + key + '/versions', { body: '删后再传', attachment_ids: [await H.stageAtt(pid, U.pm, 'e')] }), 409, 'SYSBUILD_STATE');
    const sub = await post(U.pm, '/package-versions/' + pv + '/submit');
    expectErr(sub, 409, 'SYSBUILD_STATE');
    assert.ok(sub.body.message.includes('已删除的自建材料卡片'), sub.body.message);
    assert.strictEqual((await get(U.pm, '/package-versions/' + pv)).body.version.status, 'draft');
  });

  test('FB1 自动完结与重开：提交之后阶段被重开过，确认生效不再替人关一次（B21）', async () => {
    const run = async (reopen) => {
      const pid = await H.newProject('inhouse');
      await H.seedParty(pid, '丙部', U.own, U.del);
      const pv = await H.mkVersion(await H.mkPackage(pid, 'initiation'));
      await H.declareInitiationBasis(pv);
      assert.strictEqual((await post(U.pm, '/package-versions/' + pv + '/submit')).status, 200);
      const node = (await nodesOf(pid)).find((n) => n.template_key === 'p_initiation');
      if (reopen) await sqlRun("INSERT INTO sysbuild_events (project_id, object_type, object_id, event_type, payload_json, operator_id, operator_name) VALUES (?, 'node', ?, 'node_reopened', '{}', ?, '夹具')", [pid, node.id, U.pm]);
      await H.confirmAll(pv);
      assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_package_versions WHERE id = ?', [pv])).status, 'effective');
      return (await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [node.id])).status;
    };
    assert.strictEqual(await run(false), 'closed', '对照：没有重开事件时生效自动完结立项阶段');
    assert.notStrictEqual(await run(true), 'closed', '提交之后有重开事件：生效不自动完结');
  });

  test('FB1 版本详情 can_decide：只读的必需确认人本人可确认，其他人不行（B19）', async () => {
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '丙部', U.ro, null); // 只读账号作需求方负责人（必需确认人）
    const pv = await H.mkVersion(await H.mkPackage(pid, 'initiation'));
    await H.declareInitiationBasis(pv);
    assert.strictEqual((await post(U.pm, '/package-versions/' + pv + '/submit')).status, 200);
    const pending = async (uid) => (await get(uid, '/projects/' + pid + '/packages')).body.packages.find((p) => p.type === 'initiation').versions.find((v) => v.id === pv).tasks;
    const asRo = await pending(U.ro);
    assert.deepStrictEqual([asRo.length, asRo[0].can_decide, asRo[0].decide_mode], [1, true, 'self'], '只读的必需确认人本人 can_decide 为真（方案 §5.1）');
    const asM1 = await pending(U.pm);
    assert.strictEqual(asM1[0].can_decide, false, '不是必需确认人且不是平台管理员代办：假');
    const asSuper = await pending(U.superAdmin);
    assert.deepStrictEqual([asSuper[0].can_decide, asSuper[0].decide_mode], [true, 'admin'], '平台管理员可代办');
  });

  test('FB1 待办截断：超过每类上限时给出被截类别与各项目被截掉的条数（B35）', async () => {
    const pid = await H.newProject('inhouse');
    await H.seedParty(pid, '业务协作部', U.own, U.del);
    // 造 52 条发送失败的意图（PM 的 send_failed 类）：每类上限 50，应截掉 2 条且都属于本项目
    for (let i = 0; i < 52; i += 1) {
      await sqlRun("INSERT INTO sysbuild_send_intents (project_id, purpose, ref_type, ref_id, recipient_user_id, status, attempts, last_error) VALUES (?, 'confirm_request', 'revision', ?, ?, 'failed', 1, '夹具失败')", [pid, 900000 + i, U.own]);
    }
    const todo = (await get(U.pm, '/my/todo')).body;
    assert.strictEqual(todo.counts.send_failed >= 52, true, JSON.stringify(todo.counts));
    assert.strictEqual(todo.items.send_failed.length, todo.item_cap);
    assert.strictEqual(todo.truncated.send_failed, true);
    const omitted = Object.values(todo.omitted_by_project.send_failed).reduce((a, b) => a + b, 0);
    assert.strictEqual(omitted, todo.counts.send_failed - todo.item_cap, '被截掉的条数 = 总数 - 上限');
    assert.ok(Object.keys(todo.omitted_by_project.send_failed).length >= 1);
    void sqlAll; void sqlGet; void upload;
  });
}

const mu = (id, expect, file, from, to) => ({ id: 'FB1-' + id, expect: Array.isArray(expect) ? expect : [expect], edits: [{ file, from, to }] });
const FB1_MUTATIONS = [
  mu('Q5 建任务放开给任意 admin', T_TASK, 'rules.js', "work_task_create: Object.freeze({\n    can: (identity) => canActAsPm(identity) || !!(!identity.isReadonly && identity.isMember),", "work_task_create: Object.freeze({\n    can: (identity) => canActAsPm(identity) || identity.isAdmin === true || !!(!identity.isReadonly && identity.isMember),"),
  mu('Q2 办理人也能直接标完成', T_TASK, 'rules.js', "work_task_complete: Object.freeze({\n    can: (identity) => canActAsPm(identity),", "work_task_complete: Object.freeze({\n    can: (identity, project, t) => canActAsPm(identity) || (!identity.isReadonly && identity.isMember && identity.userId === t.assigneeUserId),"),
  mu('Q3 办理人可复核自己的任务', T_TASK, 'rules.js', 'if (Number(t.assigneeUserId) === uid) return false;', ''),
  mu('Q3 本轮提交人可复核自己提交的', T_TASK, 'rules.js', 'if (t.submissionOperatorId !== null && Number(t.submissionOperatorId) === uid) return false;', ''),
  mu('F12 验收不限提出人', T_TASK, 'rules.js', "t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;", 'true;'),
  mu('F12 验收放开给 PM', T_TASK, 'rules.js', "return t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;", "if (canActAsPm(identity)) return true;\n      return t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;"),
  mu('F12 验收放开给需求方成员', T_TASK, 'rules.js', "return t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;", "if (identity.isMember && t.memberSide === 'demand') return true;\n      return t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;"),
  mu('F12 验收放开给平台管理员', T_TASK, 'rules.js', "return t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;", "if (canProxyAsSuperAdmin(identity)) return true;\n      return t.creatorUserId !== undefined && Number(t.creatorUserId) === uid;"),
  mu('F4 告知结果：完成后仍走确认轮次条件', 'F4 / F8 / F5 / F12 流转通知', 'item-notify.js', "if (task.handle_status === 'done') {", "if (false) {"),
  mu('F4 triage 汇总不按交回时刻划界', 'F4 环节界线', 'item-notify.js', "if (kind === 'triage' && task.handle_status === 'returned') {", "if (false) {"),
  mu('F4 result 汇总不按完成时刻划界', 'F4 环节界线', 'item-notify.js', "if (kind === 'result' && task.handle_status === 'done') return task.resolved_at || null;", "if (false) return null;"),
  mu('F4 事项通知判重不带环节界线', 'F4 环节界线', 'item-notify.js', "{ since: await intentFloor(q, kind, task) }", "{}"),
  mu('F4 任务通知详情汇总不按现任办理人', 'F4 环节界线', 'work.js', "{ recipientOfRef: { [task.id]: task.assignee_user_id } }", "{}"),
  mu('F4 任务通知列表汇总不按现任办理人', 'F4 环节界线', 'work.js', "{ recipientOfRef: Object.fromEntries(tasks.map((t) => [t.id, t.assignee_user_id])) }", "{}"),
  mu('F5 查询已读缺收件人不报 400', 'F4 环节界线', 'work.js', "if (only.length !== 1 || !only[0].user_id) throw invalid('请指定收件人', 'user_id');", ""),
  mu('F12 提醒验收：发送人是提出人不单列阻塞码', 'FB1c 复核提醒读写同源', 'work.js', "(await creatorIsQualifiedReviewer(q, project, task, review)) ? 'SENDER_IS_CREATOR' : 'NO_QUALIFIED_RECIPIENT';", "(await creatorIsQualifiedReviewer(q, project, task, review)) ? 'NO_QUALIFIED_RECIPIENT' : 'NO_QUALIFIED_RECIPIENT';"),
  // 380 批：H-1 在途判重带环节界线 / M-2 查已读 result 加载最近一轮 / M-3 最近送达同一选法 / M-4 提出人本人发提醒先核资格 / 两条补测（旧轮次结论跳过、退回后直接完成仍告知提出人）
  mu('380 M-4 发送人是提出人不核资格一律叫直接验收', '380 M-4', 'work.js', "const block = (await creatorIsQualifiedReviewer(", "const block = true || (await creatorIsQualifiedReviewer("),
  mu('380 H-1 在途判重不带环节界线', 'U4 380 H-1', 'work.js', "const floor = opts.since ?? null;", "const floor = null;"),
  mu('380 M-2 查已读 result 不加载最近一轮确认', '380 M-2 M-3', 'work.js', "const round = byRound || body.kind === 'result' ? await itemLastRound(q, task) : null;", "const round = byRound ? await itemLastRound(q, task) : null;"),
  mu('380 M-3 最近送达选法按编号不按送达时刻', '380 M-2 M-3', 'work.js', "if (at > bestAt || (at === bestAt && Number(row.id) > Number(best.id))) best = row;", "if (Number(row.id) > Number(best.id)) best = row;"),
  mu('382 C-L1 最近送达选法按创建时刻不按送达时刻', '380 M-2 M-3', 'work.js', "const at = row.updated_at || row.created_at || '';\n    const bestAt = best.updated_at || best.created_at || '';", "const at = row.created_at || '';\n    const bestAt = best.created_at || '';"),
  mu('380 M-3 摘要不用共用函数、取编号最大的送达', '380 M-2 M-3', 'work.js', "const latestDelivered = pickLatestDelivered(rows);", "const latestDelivered = rows.filter(isDeliveredIntent).sort((a, b) => b.id - a.id)[0] || null;"),
  mu('380 M-3 查已读不用共用函数、取编号最大的送达', '380 M-2 M-3', 'work.js', "const latest = pickLatestDelivered(found);", "const latest = found.filter(isDeliveredIntent).sort((a, b) => b.id - a.id)[0] || null;"),
  mu('383 P-L1 轮次详情不带结论人', '380 M-2 M-3', 'task-rounds.js', "round.concluded_by = concludedBy[round.id] ?? null;", "round.concluded_by = null;"),
  mu('380 旧轮次的确认结果通知不因新一轮而跳过', 'U4 380 开新一轮确认后', 'work-notify.js', "if (kind === 'confirm_result' && (await itemNotify.lastRound(q, task))?.id !== round.id) return skip(", "if (false) return skip("),
  mu('380 退回后直接完成不告知提出人', 'U4 380 验收退回后', 'item-notify.js', "latest_decision?.type === 'approved'", "latest_decision?.type !== undefined"),
  mu('新增任务放开已结束阶段', 'U2 无进行中阶段', 'work.js', "if (node && !['in_progress', 'not_started'].includes(node.status))", "if (node?.status === 'cancelled')"),
  mu('B2 复核不核本轮提交编号', T_TASK, 'work.js', 'if (current.latest_submission === null || expectedSubmission !== current.latest_submission.event_id) {', 'if (current.latest_submission === null) {'),
  mu('B3 任务通知不挡在途发送', 'FB1 手动通知与复核提醒', 'work.js', 'if (await inFlightIntent(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id))) {', 'if (false) {'),
  mu('B3 在途判定不看创建时间窗', 'FB1 手动通知与复核提醒', 'work.js', "AND status = 'pending' AND created_at > datetime('now','localtime', ?) AND (? IS NULL OR updated_at >= ?) LIMIT 1", "AND status = 'pending' AND (created_at > datetime('now','localtime', ?) OR 1 = 1) AND (? IS NULL OR updated_at >= ?) LIMIT 1"),
  mu('L-e 复核提醒已送达判重被去掉', 'FB1 手动通知与复核提醒', 'work.js', '!forceResend && await deliveredBefore(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY', 'false && await deliveredBefore(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY'),
  mu('L-e 复核提醒已送达判重不按本轮提交事件', 'FB1 手动通知与复核提醒', 'work.js', 'notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION, submissionEventId, uid)) { alreadyCount += 1; continue; }', 'notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION, task.id, uid)) { alreadyCount += 1; continue; }'),
  mu('B3 复核提醒不挡在途发送', 'FB1 手动通知与复核提醒', 'work.js', 'if (await inFlightIntent(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_REVIEW_NOTIFY, notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION, submissionEventId, uid)) { inFlightCount += 1; continue; }', ''),
  mu('B3 定性提醒判重不按现任 PM', 'FB1 定性提醒按现任 PM 判重', 'item-notify.js', "!body.force_resend && await deliveredBefore(...args)", "!body.force_resend && await deliveredBefore(q,task.project_id,p.purpose,p.refType,p.refId,kind === \"triage\" ? ((await q.get(\"SELECT recipient_user_id AS uid FROM sysbuild_send_intents WHERE project_id=? AND purpose=? AND ref_id=? ORDER BY id LIMIT 1\",[task.project_id,p.purpose,p.refId]))?.uid || uid) : uid)"),
  mu('B8 尝试次数按意图条数计', 'FB1 手动通知与复核提醒', 'work.js', 'attemptCount += Number.isFinite(Number(row.attempts)) ? Number(row.attempts) : 0;', 'attemptCount += 1;'),
  mu('B5 验收提醒收件人不核验收资格', T_TASK, 'work.js', 'return !!u && (await work.isQualifiedReviewer(q, accessOptions, project.id, task, review, u));', 'return !!u;'),
  mu('H1 发送前不核提醒绑定的提交是最新一次', 'FB1 手动通知与复核提醒', 'work-notify.js', "if (intent.ref_id !== review.latest_submission.event_id) return skip(", "if (false) return skip("),
  mu('H1 复核提醒入队不绑本轮提交事件', 'FB1 手动通知与复核提醒', 'work.js', 'refType: notifyCore.REF_TYPES.TASK_REVIEW_SUBMISSION,\n          refId: plan.submissionEventId,', 'refType: notifyCore.REF_TYPES.WORK_TASK,\n          refId: task.id,'),
  mu('H1 在途判定跨轮', 'FB1 手动通知与复核提醒', 'work.js', "WHERE project_id = ? AND purpose = ? AND ref_type = ? AND ref_id = ? AND recipient_user_id = ?\n          AND status = 'pending'", "WHERE project_id = ? AND purpose = ? AND ref_type = ? AND (ref_id = ? OR ref_type = 'task_review_submission') AND recipient_user_id = ?\n          AND status = 'pending'"),
  mu('H1 已送达判重跨轮', 'FB1 手动通知与复核提醒', 'work.js',
    'TASK_REVIEW_SUBMISSION, submissionEventId, uid)) { alreadyCount',
    "TASK_REVIEW_SUBMISSION, review.history.find(h => h.type === 'submitted').event_id, uid)) { alreadyCount"),
  mu('N3 未指派时遗漏开发方负责人', 'U4 N3 N4 N7', 'item-notify.js',
    'uid = task.assignee_user_id ?? (await work.developerResponsible(q, task.project_id, structural))?.userId;',
    'uid = task.assignee_user_id;'),
  mu('N5 第一位已收到即消去整轮未通知待办', 'U4 N5', 'work-notify.js',
    "!notified.has(vote.round_id + ':' + owner)", '!delivered.some(row => row.ref_id === vote.round_id)'),
  mu('R1 重试为未完成提醒另建意图', 'U4 R1 同一任务提醒', 'notify-core.js',
    "if (last && (last.status === 'failed' || last.status === 'pending')) return last.id;", "if (false) return last.id;"),
  mu('R1 旧重复提醒仍可补发', 'U4 R1 同一任务提醒', 'notify-core.js',
    'AND newer.recipient_user_id=i.recipient_user_id AND newer.id>i.id', 'AND newer.recipient_user_id=i.recipient_user_id AND 0'),
  mu('R4 生效范围变化仍显示待通知', 'U4 N5', 'work-notify.js',
    'if (!task || vote.scope_version_id !== scope) continue;', 'if (!task) continue;'),
  mu('R4 部门无人仍显示待通知', 'U4 N5', 'work-notify.js',
    'if (isPm && owner && owner !== uid && !notified.has', 'if (isPm && owner !== uid && !notified.has'),
  mu('H1 旧形态提醒发送前不跳过', 'FB1 手动通知与复核提醒', 'work-notify.js', "if (intent.ref_type === REF_TYPES.WORK_TASK) return skip('这条验收提醒是旧形态记录", "if (false) return skip('这条验收提醒是旧形态记录"),
  mu('M4 提交人固定写办理人', 'FB1 手动通知与复核提醒', 'work-notify.js', 'const byProxy = Number(review.latest_submission.operator_id) !== Number(task.assignee_user_id);', 'const byProxy = false;'),
  mu('M4 提交人取办理人名', 'FB1 手动通知与复核提醒', 'work-notify.js', "const submitterName = review.latest_submission.operator_name || '提交人';", 'const submitterName = assigneeName;'),
  mu('H2 再提交不核最新复核状态事件', T_TASK, 'work.js', "if (expectedReview !== undefined && expectedReview !== latestReviewId) {\n        throw invalidState('这条任务的验收状态已变化（可能已被提交、退回或处理），请刷新后再提交'", "if (false) {\n        throw invalidState('这条任务的验收状态已变化（可能已被提交、退回或处理），请刷新后再提交'"),
  mu('H2 已有复核事件时允许省略编号', T_TASK, 'work.js', "if (latestReviewId !== null && expectedReview === undefined) {\n        throw invalid('任务已有验收记录，再次提交须带", "if (false) {\n        throw invalid('任务已有验收记录，再次提交须带"),
  mu('H2 退回不推进最新复核状态事件', T_TASK, 'work.js', 'latest_review_event_id: last ? last.event_id : null,', 'latest_review_event_id: latestSubmission ? latestSubmission.event_id : null,'),
  mu('M1 任务通知判重看最新一条意图状态', 'FB1c 任务通知判重', 'work.js', "WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id)) && !forceResend", "WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id, Number(task.assignee_user_id)) && ((await loadIntentSummaries(q, task.project_id, notifyCore.PURPOSES.WORK_TASK_NOTIFY, notifyCore.REF_TYPES.WORK_TASK, task.id))[task.id] || {}).status === 'sent' && !forceResend"),
  mu('M1 定性提醒判重看最新一条意图状态', 'FB1 定性提醒按现任 PM 判重', 'item-notify.js', "!body.force_resend && await deliveredBefore(...args)", "!body.force_resend && await deliveredBefore(...args) && (kind !== \"triage\" || (await loadIntentSummaries(...args))[p.refId]?.status === \"sent\")"),
  mu('M1 判重把无需发送的跳过算送达', 'FB1c 任务通知判重', 'work.js', "AND status = 'sent' AND (last_error IS NULL OR last_error NOT LIKE '无需发送：%') AND (? IS NULL OR updated_at >= ?) LIMIT 1", "AND status = 'sent' AND (? IS NULL OR updated_at >= ?) LIMIT 1"),
  mu('M1 判重不按当前办理人', 'FB1c 任务通知判重', 'work.js', "AND ref_id = ? AND recipient_user_id = ?\n          AND status = 'sent'", "AND ref_id = ? AND (recipient_user_id = ? OR 1 = 1)\n          AND status = 'sent'"),
  mu('M2 读标志不并发送阻塞判断', 'FB1c 复核提醒读写同源', 'work.js', "notify_review: canRemind && review.status === 'submitted' && reminderBlock === null,", "notify_review: canRemind && review.status === 'submitted',"),
  mu('M2 写端点回包不带 block_code', 'FB1c 复核提醒读写同源', 'work.js', 'if (error.block_code) response.block_code = error.block_code;', ''),
  mu('M2 写端点用另一份阻塞判断', 'FB1c 复核提醒读写同源', 'work.js', "throw Object.assign(makeError(blocked.status, blocked.code, blocked.message), { block_code: plan.block });", "throw Object.assign(makeError(blocked.status, blocked.code, blocked.message), { block_code: plan.block === 'CONFIRM_RESEND' ? 'ALL_IN_FLIGHT' : plan.block });"),
  mu('M3 临时读取异常记跳过', 'FB1c 立项通知发送前核验依据', 'notify.js', 'if (!e || !Number.isInteger(e.status)) throw e;', ''),
  mu('M3 业务判定也外抛', 'FB1c 立项通知发送前核验依据', 'notify.js', 'if (!e || !Number.isInteger(e.status)) throw e;', 'throw e;'),
  mu('L1 跳过的意图此前的尝试不计', 'FB1c 通知摘要的尝试口径', 'work.js', 'attemptCount += Number.isFinite(Number(row.attempts)) ? Number(row.attempts) : 0;', 'if (!isSkipped(row)) attemptCount += Number.isFinite(Number(row.attempts)) ? Number(row.attempts) : 0;'),
  mu('L1 从未尝试的意图也计最近尝试时间', 'FB1c 通知摘要的尝试口径', 'work.js', 'if (Number(row.attempts) > 0) {\n      const attemptedAt', 'if (true) {\n      const attemptedAt'),
  mu('L1 最近尝试时间被后来的跳过记录顶掉', 'FB1c 通知摘要的尝试口径', 'work.js', "const attemptedAt = isSkipped(row) ? ((skippedAttemptAt && skippedAttemptAt[row.id]) || null) : (row.updated_at || row.created_at || null);", "const attemptedAt = row.updated_at || row.created_at || null;"),
  // FB-1e L1（306）/ L-1：时间字段按时刻取最大值；被跳过的意图取事件里的最后一次非跳过尝试，取不到记不可得
  mu('L1e 最近送达时间按意图编号取首条', 'FB1c 通知摘要的尝试口径', 'work.js', 'const lastSentAt = latestDelivered ? (latestDelivered.updated_at || latestDelivered.created_at || null) : null;', 'const lastSentAt = (rows.find(isDeliveredIntent) || {}).updated_at || null;'),
  mu('L1e 最近尝试时间按意图编号取首条', 'FB1c 通知摘要的尝试口径', 'work.js', 'lastAttemptAt = later(lastAttemptAt, attemptedAt);', 'if (lastAttemptAt === null) lastAttemptAt = attemptedAt;'),
  mu('L1e 被跳过的意图不取事件里的尝试时刻', 'FB1c 通知摘要的尝试口径', 'work.js', '((skippedAttemptAt && skippedAttemptAt[row.id]) || null)', 'null'),
  mu('L3 缺字段或未知结果的事件也算尝试', 'FB1c 通知摘要的尝试口径', 'work.js', "(payload.outcome === 'sent' || payload.outcome === 'failed')) out[ev.object_id]", "payload.outcome !== 'skipped') out[ev.object_id]"),
  mu('L1e 事件里把跳过那次也当尝试', 'FB1c 通知摘要的尝试口径', 'work.js', "(payload.outcome === 'sent' || payload.outcome === 'failed')) out[ev.object_id]", "(payload.outcome === 'sent' || payload.outcome === 'failed' || payload.outcome === 'skipped')) out[ev.object_id]"),
  mu('L3 全量模式仍回上限', 'FB1c 全量待办不回上限', 'notify.js', 'item_cap: uncapped ? null : TODO_ITEM_CAP', 'item_cap: TODO_ITEM_CAP'),
  mu('B7 验收提醒固定写截图', 'FB1 手动通知与复核提醒', 'work-notify.js', "const evidence = ['自测说明', ...(images > 0 ? ['截图'] : []), ...(others > 0 ? ['附件'] : [])].join('与');", "const evidence = '自测说明与截图';"),
  mu('B9 超长结果文本按 UTF-16 截断', 'FB1 手动通知与复核提醒', 'work.js', "combinedChars.slice(0, REASON_MAX - 1).join('')", 'combined.slice(0, REASON_MAX - 1)'),
  { id: 'FB1-B13 立项通知三步动作闸门放开给任意成员', expect: [T_INITIATION_LIST], edits: [
    { file: 'rules.js', from: "initiation_notify_send: Object.freeze({\n    can: canActAsPm,", to: "initiation_notify_send: Object.freeze({\n    can: () => true," },
    { file: 'rules.js', from: "package_create: Object.freeze({\n    can: canActAsPm,", to: "package_create: Object.freeze({\n    can: () => true," },
    { file: 'rules.js', from: "package_version_create: Object.freeze({\n    can: canActAsPm,", to: "package_version_create: Object.freeze({\n    can: () => true," },
    { file: 'rules.js', from: 'package_version_edit: Object.freeze({ can: canActAsPm, state: draftVersionState })', to: 'package_version_edit: Object.freeze({ can: () => true, state: draftVersionState })' },
    { file: 'rules.js', from: "package_version_submit: Object.freeze({\n    can: canActAsPm,", to: "package_version_submit: Object.freeze({\n    can: () => true," },
  ] },
  mu('B13 查已读闸门放开给任意成员', T_INITIATION_LIST, 'rules.js', "initiation_read_query: Object.freeze({ can: canActAsPm, state: noStateLimit })", "initiation_read_query: Object.freeze({ can: () => true, state: noStateLimit })"),
  mu('B15 名单行可查标志要求项目有合格依据', T_INITIATION_LIST, 'initiation-notify.js', "rec.can_query_read = canQueryOp && rec.notify_status === 'sent' && !!rec.intent_id;", "rec.can_query_read = canQueryOp && hasBasis && rec.notify_status === 'sent' && !!rec.intent_id;"),
  mu('B15 查已读不按已发送筛选', T_INITIATION_LIST, 'initiation-notify.js', 'const queriedRecs = preTargets.filter((r) => r.can_query_read === true);', 'const queriedRecs = preTargets;'),
  mu('B17 全员发送汇总不计确认人变更', T_INITIATION_LIST, 'initiation-notify.js', 'confirm_changed: txnOut.confirmChanged }', 'confirm_changed: 0 }'),
  mu('B18 确认人变更标志恒假', T_INITIATION_LIST, 'initiation-notify.js', 'rec.confirm_owner_changed = !isFormer && !!(rec.needs_confirm && task && Number(task.required_user_id) !== Number(rec.user_id) && reissuable(task));', 'rec.confirm_owner_changed = false;'),
  mu('B18 全员发送不跳过确认人变更', T_INITIATION_LIST, 'initiation-notify.js', 'if (rec.confirm_owner_changed) { confirmChanged += 1; continue; }', ''),
  mu('B18 单发不拒确认人变更', T_INITIATION_LIST, 'initiation-notify.js', "if (preRec.confirm_owner_changed) throw stateError('该需求方领导的确认人已变更，请先在确认任务上改发');", ''),
  mu('B20 送审不拦已删除自建卡的引用', 'FB1 已删除自建卡', 'submission-scope.js', "if (typeof m.material_key === 'string' && m.material_key.startsWith(stageCards.CUSTOM_PREFIX) && await stageCards.isCustomCardRemoved(q, projectId, m.material_id)) {", 'if (false) {'),
  mu('B20 版本详情不看自建卡是否已删除', 'FB1 已删除自建卡', 'materials.js', "const versionBlock = await newVersionBlock(q, record.project_id, record.node_id, descriptor, { id: record.material_id });", 'const versionBlock = null;'),
  mu('Q1 归档登记更正作废放开给普通 admin', T_ARCHIVE_ADMIN, 'rules.js', 'return canProxyAsSuperAdmin(identity); // 用户 12-02 Q1', 'return identity.isAdmin === true || identity.isSuper === true; // 用户 12-02 Q1'),
  mu('Q1 归档附件读标志放开给普通 admin', T_ARCHIVE_ADMIN, 'attachments.js', 'const archivedLocked = await isHistoricalArchiveAttachment(q, aid) && !rules.canProxyAsSuperAdmin(access);', 'const archivedLocked = await isHistoricalArchiveAttachment(q, aid) && !(access.isAdmin === true || access.isSuper === true);'),
  mu('Q1 归档附件删除放开给普通 admin', T_ARCHIVE_ADMIN, 'attachments.js', "if (await isHistoricalArchiveAttachment(q, aid) && !rules.canProxyAsSuperAdmin(access)) {\n        throw makeError(403, 'SYSBUILD_FORBIDDEN', '历史归档留痕记录的附件仅平台管理员可删除或调整');", "if (await isHistoricalArchiveAttachment(q, aid) && !(access.isAdmin === true || access.isSuper === true)) {\n        throw makeError(403, 'SYSBUILD_FORBIDDEN', '历史归档留痕记录的附件仅平台管理员可删除或调整');"),
  mu('Q1 归档附件遮蔽放开给普通 admin', T_ARCHIVE_ADMIN, 'attachments.js', "if (await isHistoricalArchiveAttachment(q, aid) && !rules.canProxyAsSuperAdmin(access)) {\n        throw makeError(403, 'SYSBUILD_FORBIDDEN', '历史归档留痕记录的附件仅平台管理员可遮蔽或调整');", "if (await isHistoricalArchiveAttachment(q, aid) && !(access.isAdmin === true || access.isSuper === true)) {\n        throw makeError(403, 'SYSBUILD_FORBIDDEN', '历史归档留痕记录的附件仅平台管理员可遮蔽或调整');"),
  mu('MED2 读标志不并冻结依据', T_FROZEN, 'initiation-notify.js', "{ hasBasis }) && (frozen === null || frozen.ok) && submitBlock === null;", "{ hasBasis }) && submitBlock === null;"),
  mu('MED2 冻结依据可用判成恒真', T_FROZEN, 'initiation-notify.js', 'return { ok: frozen.qualifiedIds.length > 0, ids: frozen.qualifiedIds };', 'return { ok: true, ids: frozen.qualifiedIds };'),
  mu('MED2 复用路径按最新依据核编号', T_FROZEN, 'initiation-notify.js', 'if (givenBasisVersionId !== null && !frozen.ids.includes(givenBasisVersionId)) {', 'if (givenBasisVersionId !== null && givenBasisVersionId !== basis.version.id) {'),
  mu('B4 终态任务仍显示待复核', T_TASK, 'work-core.js', "return lastType === 'submitted' && taskStatus !== 'in_review' ? 'closed' : lastType;", "return lastType;"),
  mu('Q4 建登记即上锁放开给成员', T_ARCHIVE, 'entries.js', "if (input.historicalArchive === true) rules.assertOp('entry_create_archived', identity, access.project, {});", ''),
  mu('B23 重复上锁放行', T_ARCHIVE, 'entries.js', "if (facts.historicalArchive) throw stateError('这条登记已是历史留痕归档，不能重复上锁');", ''),
  mu('B33 上锁不核最新事件编号', T_ARCHIVE, 'entries.js', 'if ((await latestEntryEventId(q, entry)) !== expectedEventId) throw', 'if (false) throw'),
  mu('B1 测试环境维护放开给任意 admin', T_TESTENV, 'rules.js', "can: (identity, project, t) => !identity.isReadonly && !!(canActAsPm(identity) || (identity.isMember && t.memberSide === 'dev')),", "can: (identity, project, t) => !identity.isReadonly && !!(canActAsPm(identity) || identity.isAdmin === true || (identity.isMember && t.memberSide === 'dev')),"),
  mu('B6 测试地址放行 userinfo', T_TESTENV, 'work.js', 'if (parsed.username || parsed.password || authority.includes(\'@\')) {', 'if (false) {'),
  mu('B6 规范化后不再核长度', T_TESTENV, 'work.js', "if (Array.from(parsed.href).length > TEST_ENV_URL_MAX) throw invalid(", 'if (false) throw invalid('),
  mu('B6 测试地址不规范化', T_TESTENV, 'work.js', 'return parsed.href; // 存规范化后的地址（new URL 的结果），不存原串', 'return url;'),
  mu('B26 开发方允许两个不同账号', T_PEOPLE, 'membership-people.js', "if (representativeId !== null && representativeId !== leaderId) throw invalid('开发方只设一名负责人，领导账号与负责人账号须为同一人', representativeField);", ''),
  mu('B26 换人时开发方允许两个不同账号', T_PEOPLE, 'membership-people.js', "if (values.representativeId !== null && values.representativeId !== values.leaderId) throw invalid(", "if (false) throw invalid("),
  mu('B26 建档只填领导不按单一负责人', T_PEOPLE, 'membership-people.js', 'return { leaderId, representativeId: leaderId, leaderField, representativeField, single: true };', 'return { leaderId, representativeId, leaderField, representativeField, single: representativeId === leaderId };'),
  mu('B26 换人只填领导不按单一负责人', T_PEOPLE, 'membership-people.js', 'if (values.representativeId === null || values.representativeId === values.leaderId) values = {', 'if (values.representativeId === values.leaderId) values = {'),
  mu('B28 收敛为一人时总是换任职', T_PEOPLE, 'membership-people.js', 'if (appointment && appointment.user_id === values.leaderId) {', 'if (false) {'),
  mu('B24 必做卡片清单只在有节点开始后才算', T_READ, 'plan.js', "const allCards = await stageCards.loadProjectCards(q, project);\n      for (const card of allCards) {\n        if (!card.required || card.complete) continue;", "const allCards = await stageCards.loadProjectCards(q, project);\n      for (const card of allCards) {\n        if (!card.required || card.complete || !nodes.some((n) => n.status !== 'not_started')) continue;"),
  mu('B30 缺失标志丢失', T_READ, 'packages.js', 'missing: att.missing === true, // B30', '// B30'),
  mu('B31 草稿保存不核修订标识', T_READ, 'packages.js', 'if (expectedRevision !== draftRevision(ver.snapshot_json)) {', 'if (false) {'), // FB-2z-s4a：expected_revision 必带后，比对不再带「!== undefined」前缀
  mu('B31 发起不核修订标识', T_READ, 'confirm.js', 'if (opts && opts.expectedRevision !== undefined && opts.expectedRevision !== draftRevision(ver.snapshot_json)) {', 'if (false) {'),
  mu('B31 修订标识不随内容变化', T_READ, 'packages.js', ".update(String(snapshotText === null || snapshotText === undefined ? '' : snapshotText))", ".update('x')"),
  mu('B10 复用旧包不核冻结依据', 'B3.4 ', 'initiation-notify.js', "if (!frozen.ok) throw stateError('当前立项确认引用的依据已失效，请重新提交');", ''),
  mu('B11 自动建包不要求带依据版本', 'B3.4 ', 'initiation-notify.js', "if (givenBasisVersionId === null) throw invalid('须带 basis_version_id（您核对的立项依据版本编号）', 'basis_version_id');", ''),
  mu('B11 自动建包不核依据版本是否最新', 'B3.4 ', 'initiation-notify.js', 'if (givenBasisVersionId !== basis.version.id) throw stateError(', 'if (false) throw stateError('),
  mu('B12 非 JSON 请求体不拒', 'B3.4 ', 'initiation-notify.js', "if (hasBody && !req.is('application/json')) {", 'if (false) {'),
  mu('B32 可发起标志不看被什么挡住', 'FB1 立项通知读面', 'initiation-notify.js', 'can_submit: !submittedVer && canSendOp, // canSendOp 已含「发起没被阻塞」（submitBlock === null）', 'can_submit: !submittedVer, // canSendOp 已含「发起没被阻塞」（submitBlock === null）'),
  mu('B22 收口标志不看前置阻塞', '收口前置：无必做卡的执行阶段', 'plan.js', 'if (blockers.length > 0) actions.close = false;', ''),
  mu('B34 完整需求文档不强制附件', 'FB1 材料与卡片读取', 'materials.js', "if (descriptor?.attachments && attachmentIds.length + refIds.length === 0) throw invalid(", 'if (false) throw invalid('),
  mu('B29 卡片读取不收到节点', 'FB1 材料与卡片读取', 'stage-cards.js', 'AND (? IS NULL OR n.id = ?)', 'AND (? IS NULL OR n.id = ? OR 1 = 1)'),
  mu('B19 can_decide 不认必需确认人', 'FB1 版本详情 can_decide', 'packages.js', 'isRequired, currentRevisionId: row.revision_id,', 'isRequired: false, currentRevisionId: row.revision_id,'),
  mu('B25 收悉不核版本', 'B3.3 需求阶段原始需求交接', 'materials.js', "if (latest.id !== readId(body.version_id, 'version_id')) throw cardError('原始需求说明已有新版本，请刷新后核对新版本再确认');", ''),
  mu('B25 退回不核版本', 'B3.3 需求阶段原始需求交接', 'materials.js', "if (latest.id !== readId(body.version_id, 'version_id')) throw cardError('原始需求说明已有新版本，请刷新后核对新版本再退回');", ''),
  mu('B27 已不适用仍可上传新版本', 'B3.2 卡片合格版本与声明生效顺序', 'materials.js', "return '该材料已标为不适用，请先恢复适用后再上传新版本';", "return null;"),
  mu('B27 已不适用仍可重复声明', 'B3.2 卡片合格版本与声明生效顺序', 'materials.js', "if (state.declaration) throw cardError('该材料已标为不适用，请先恢复适用');", ''),
  mu('B16 无阅读时间时拿查证时刻冒充', 'B3.4 ', 'notify.js', 'const readAt = ts > 1e9 ? formatLocalTimestamp(ts > 1e12 ? ts : ts * 1000) : null;', 'const readAt = ts > 1e9 ? formatLocalTimestamp(ts > 1e12 ? ts : ts * 1000) : formatLocalTimestamp(nowMs);'),
  mu('B16 不记查证时刻', 'B3.4 ', 'initiation-notify.js', 'rec.read_verified_at = readVerifiedAt;', ''),
  mu('B21 重开过的节点生效时仍自动完结', 'FB1 自动完结与重开', 'confirm-core.js', 'if (reopened) return [];', ''),
  mu('B35 截断后不记录被截条数', 'FB1 待办截断：', 'notify.js', 'omittedByProject[k][pid] = (omittedByProject[k][pid] || 0) + 1;', ''),
  // ── FB-1d（305）──
  mu('H1 首次逐人发送误通知全部确认人', T_H1, 'initiation-notify.js', "currentState.recipients.filter((r) => r.user_id === targetUserId)", "currentState.recipients"),
  mu('M1 换人旧载荷仍要求代表字段', T_PEOPLE, 'membership-people.js', "const pair = readPair(body, 'any');", "if (!hasKey(body, 'representative_user_id')) throw invalid('必须提供当前身份或明确留空', 'representative_user_id');\n  const pair = readPair(body, 'any');"),
  mu('M1 换人旧载荷不要求并发校验字段', T_PEOPLE, 'membership-people.js', "for (const field of ['expected_appointment_id', 'expected_delegation_id']) { // 旧载荷的两个并发校验字段必须显式提供", "for (const field of ['expected_appointment_id']) { // 旧载荷的两个并发校验字段必须显式提供"),
  mu('M2 发送标志不并发起阻塞', T_M2, 'initiation-notify.js', "{ hasBasis }) && (frozen === null || frozen.ok) && submitBlock === null;", "{ hasBasis }) && (frozen === null || frozen.ok);"),
  mu('M2 立项通知回包丢 block_code', T_M2, 'initiation-notify.js', 'if (err.block_code) body.block_code = err.block_code;', ''),
  mu('M2 预估不看草稿保留的已删除自建卡', T_M2, 'packages.js', 'scopeRejection: await initiationScopeRejection(q, projectId, basis),', ''),
  mu('M2 预估取数不走送审同一份（不核已删除自建卡）', T_M2, 'packages.js', 'await readSubmissionMaterials(q, projectId, snap);', 'await materialsCore.selectedMaterials(q, projectId, snap, { usable: true });'),
  mu('M3 收悉不重核审核状态', T_M3, 'materials.js', "if (!cards.rawRequirementsReviewable(await cards.loadRawRequirementsState(q, c.node.project_id, nodeId))) throw cardError('该版原始需求说明已确认收悉，无需重复确认');", ''),
  mu('M3 退回不重核审核状态', T_M3, 'materials.js', "if (!cards.rawRequirementsReviewable(await cards.loadRawRequirementsState(q, c.node.project_id, nodeId))) throw cardError('该版原始需求说明已确认收悉，不能再退回');", ''),
  mu('M3 列表标志不看审核状态', T_M3, 'materials.js', 'const canReviewRaw = !overallLocked && canMaintain && cards.rawRequirementsReviewable(rawReq);', 'const canReviewRaw = !overallLocked && canMaintain && rawReq.latest_version !== null;'),
  mu('M3 退回之后也算不可再审', T_M3, 'stage-cards.js', "!(rawState.review && rawState.review.status === 'acked');", '!rawState.review;'),
  mu('M4 材料列表不用同源判定', T_M4, 'materials.js', 'const versionBlock = await newVersionBlock(q, projectId, n.id, descriptor, m);', 'const versionBlock = null;'),
  mu('M4 上传端点不用同源判定', T_M4, 'materials.js', 'if (versionBlock !== null) throw cardError(versionBlock);', ''),
  mu('M4 同源判定漏掉不适用声明', T_M4, 'materials.js', "if (descriptor?.declare && (await cards.materialState(q, projectId, nodeId, descriptor, material)).declaration) return", "if (false) return"),
  mu('M4 同源判定漏掉已删除自建卡', T_M4, 'materials.js', "if (descriptor?.custom && await cards.isCustomCardRemoved(q, projectId, material.id)) return '该自建材料卡片已删除';", ''),
  // M6：已处理任务的「按原确认人呈现」与「不提示改发」是两个判断，各打一个；还有可改发任务不能被误当成已处理（B18 用例判红）
  mu('M6 已处理任务归到现任领导名下', T_M6, 'initiation-notify.js', '&& Number(ownerTask.required_user_id) !== currentLeaderId && !reissuable(ownerTask);', '&& false;'),
  { id: 'FB1-M6 已处理任务也提示改发', expect: [T_M6], edits: [
    { file: 'initiation-notify.js', from: '&& Number(ownerTask.required_user_id) !== currentLeaderId && !reissuable(ownerTask);', to: '&& false;' },
    { file: 'initiation-notify.js', from: 'Number(task.required_user_id) !== Number(rec.user_id) && reissuable(task));', to: 'Number(task.required_user_id) !== Number(rec.user_id));' },
  ] },
  mu('M6 可改发的任务也按原确认人呈现', T_INITIATION_LIST, 'initiation-notify.js', '&& Number(ownerTask.required_user_id) !== currentLeaderId && !reissuable(ownerTask);', '&& Number(ownerTask.required_user_id) !== currentLeaderId;'),
  mu('M6 可改发判定恒假', T_INITIATION_LIST, 'initiation-notify.js', "const reissuable = (task) => !!submittedVer && submittedVer.status === 'pending' && rules.REISSUABLE_REVISION_STATUSES.includes(task.status);", "const reissuable = (task) => !!submittedVer && rules.REISSUABLE_REVISION_STATUSES.includes(task.status) && false;"),
  mu('L1 已发送过的计入本次发送成功', T_L1D, 'initiation-notify.js', "else if (resDeliver.outcome === 'already_sent') summary.already_sent += 1;", "else if (resDeliver.outcome === 'already_sent') summary.sent += 1;"),
  // ── FB-1e ──
  // M-1：预估与写端点共用「将要提交的快照」。预估不走共用快照（只看草稿）→ 没有草稿时撤回的 v1 里的引用漏判；写端点不走共用快照（只认草稿）→ 预估拒绝而写端点放行；预估取数不用送审同一份 → 遮蔽附件漏判
  mu('M-1 预估只看草稿的快照（没有草稿时漏判）', T_MS1, 'packages.js', 'const snap = initiationAutoSnapshot(versions, basis);', 'const snap = initiationAutoSnapshot(versions.filter((v) => v.status === \'draft\'), basis);'), // FB-2f T24：仍调原快照构造函数（保留依据替换逻辑），只把非草稿来源过滤掉；没有草稿时先命中 ①「没有草稿：预估按最新一版（v1）的快照判」那条断言
  mu('M-1 写端点建草稿不取最新一版的快照', T_MS1, 'initiation-notify.js', 'initiationAutoSnapshot(versions, basis, {', 'initiationAutoSnapshot(versions.filter((v) => v.status === \'draft\'), basis, {'),
  mu('M-1 预估取数不拒绝已遮蔽附件（usable: false）', T_MS1, 'packages.js', 'await readSubmissionMaterials(q, projectId, snap);', 'await materialsCore.selectedMaterials(q, projectId, snap, { usable: false });'),
  // M-2：即使上游错误登记了待自动投递编号，立项逐人发送仍须回滚整笔事务。
  mu('M-2 删除事务内 fail-closed 兜底', T_GUARD, 'initiation-notify.js', "if (targetUserId !== null && Array.isArray(q.sendIntentIds) && q.sendIntentIds.length > 0) {", "if (false) {"),
  // 306 M1：发送名单只由现任人员生成，原确认人历史单独呈现
  mu('M1e 原确认人占用现任人员的去重（挤掉现任代表）', T_M1E, 'initiation-notify.js', 'formerRows.push({', 'seenUsers[Number(ownerTask.required_user_id)] = true; formerRows.push({'),
  mu('M1e 领导位空缺时不呈现原确认人历史', T_M1E, 'initiation-notify.js', 'if (handledByFormer) {', 'if (handledByFormer && currentLeaderId !== null) {'),
  mu('M1e 现任领导仍挂已处理的确认任务', [T_M6, T_M1E], 'initiation-notify.js', 'needs_confirm: !handledByFormer,', 'needs_confirm: true,'),
  // FB-2f T22：整条放开（两个新用例都红）拆成只放开领导位 / 只放开负责人位两条，各指各的用例；字段名是 PUT /parties/:id/people 的请求字段
  mu('M1e 跨方兼任：甲方现任人员可被任命为乙方领导', T_M1E_CROSS_LEADER, 'membership-people.js', 'if (member.party_id !== partyId) throw stateError(', "if (member.party_id !== partyId && field !== 'leader_user_id') throw stateError("),
  mu('M1e 跨方兼任：甲方现任人员可被任命为乙方负责人', T_M1E_CROSS_RESPONSIBLE, 'membership-people.js', 'if (member.party_id !== partyId) throw stateError(', "if (member.party_id !== partyId && field !== 'representative_user_id') throw stateError("),
  mu('B26 换人需求方分支同账号判定不拦', T_PEOPLE, 'membership-people.js', '} else if (values.representativeId === values.leaderId) {', '} else if (false) {'),
  mu('M1e 查已读不含原确认人历史', T_M1E, 'initiation-notify.js', 'const preAll = [...pre.recipients, ...pre.former_confirmations];', 'const preAll = [...pre.recipients];'),
  // 306 L2：展示映射
  mu('L2 展示映射不限提交事件类型', T_REF, 'notify-core.js', "AND rev.object_type = 'work_task' AND rev.event_type = 'work_task_review_submitted'\"", '"'),
  mu('L2 关联不上仍把事件编号当任务编号', T_REF, 'notify-core.js', "THEN rev.object_id WHEN i.ref_type = 'task_confirm_round' THEN rnd.task_id", "THEN COALESCE(rev.object_id,i.ref_id) WHEN i.ref_type = 'task_confirm_round' THEN rnd.task_id"),
  // ── FB-2e：B1 立项通知发送绑定页面所见的确认版本；B2 复核提醒绑定页面所见的那一轮提交 ──
  // FB-2z-s4a：expected_package_version_id 必带后，比对条件不再带 hasExpectedPkgVer 前缀（锚点随之改写，变异内容不变）
  mu('FB2e B1 正整数分支不比版本编号', T_B1, 'initiation-notify.js', "if (expectedPkgVerId === null ? activeVer !== null : (!activeVer || Number(activeVer.id) !== expectedPkgVerId)) {", "if (expectedPkgVerId === null ? activeVer !== null : false) {"),
  mu('FB2e B1 null 分支不核已有活动版本', T_B1, 'initiation-notify.js', "if (expectedPkgVerId === null ? activeVer !== null : (!activeVer || Number(activeVer.id) !== expectedPkgVerId)) {", "if (expectedPkgVerId === null ? false : (!activeVer || Number(activeVer.id) !== expectedPkgVerId)) {"),
  mu('FB2e B1 新字段不进字段白名单', T_B1, 'initiation-notify.js', " && k !== 'expected_package_version_id' && k !== 'expected_source_version_id'", " && k !== 'expected_source_version_id'"), // FB-2g G1：白名单后面又加了来源两项，所以只摘掉版本编号这一项
  mu('FB2e B1 非法值不拒', T_B1, 'initiation-notify.js', "if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) throw invalid('页面所见的立项确认版本编号不合法'", "if (false) throw invalid('页面所见的立项确认版本编号不合法'"), // FB-2g G1：同样的判断式在来源编号处又出现一次，靠错误文案定位到原来那处
  mu('FB2e B2 复核提醒不核本轮提交编号', T_B2, 'work.js', "if (expectedSubmission !== undefined && expectedSubmission !== current.latest_submission?.event_id) {", "if (false) {"),
  // FB-2g 第三节 X5：两个编号字段的类型契约。B1 只收 JSON 数字（数字字符串 / 单元素数组 / 布尔都按 Number 宽松放过 → 参数表第一行判红）；B2 走 parseId（宽松转换放过数组 / 布尔 / 小数 → 参数表判红；不收字符串形态 → 当前轮字符串成功那条判红）
  mu('FB2e B1 编号按 Number 宽松转换', T_B1, 'initiation-notify.js', "if (typeof raw !== 'number' || !Number.isSafeInteger(raw) || raw <= 0) throw invalid('页面所见的立项确认版本编号不合法'", "if (!Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) throw invalid('页面所见的立项确认版本编号不合法'"),
  mu('FB2e B2 复核提醒编号按 Number 宽松转换', T_B2, 'work.js', "const id = rules.parseId(value);\n  if (id === null) throw invalid('expected_submission_event_id 不合法', field);", "const id = (() => { const n = Number(value); return Number.isSafeInteger(n) && n > 0 ? n : null; })();\n  if (id === null) throw invalid('expected_submission_event_id 不合法', field);"), // FB-2h T26（321 M6）：收窄——仍先 Number 转换、仍保留「正的安全整数」约束，只丢掉类型回退（单元素数组 / 前导零 / 带空格的字符串会被转成当前轮编号而放行）
  mu('FB2e B2 复核提醒编号不收数字字符串', T_B2, 'work.js', "const id = rules.parseId(value);\n  if (id === null) throw invalid('expected_submission_event_id 不合法', field);", "const id = typeof value === 'number' ? rules.parseId(value) : null;\n  if (id === null) throw invalid('expected_submission_event_id 不合法', field);"),
  // FB-2g 第三节 W1：自动发起快照的三个继承点
  mu('W1 自动发起正文取依据正文而不是来源正文', T_W1, 'packages.js', 'snap.text = o.givenText || existingText || basisText || goalText || DEFAULT_INITIATION_TEXT;', 'snap.text = o.givenText || basisText || existingText || goalText || DEFAULT_INITIATION_TEXT;'),
  mu('W1 自动发起不替换旧依据', T_W1, 'packages.js', '.filter((id) => Number.isSafeInteger(id) && id > 0 && !oldBasisIds.has(id));', '.filter((id) => Number.isSafeInteger(id) && id > 0);'),
  mu('W1 自动发起不继承来源的非依据材料', T_W1, 'packages.js', 'const snap = source ? materialsCore.snapshotObject(source.snapshot_json) : {};', 'const snap = source ? { ...materialsCore.snapshotObject(source.snapshot_json), material_version_ids: [] } : {};'), // FB-2h T22：收窄为只清来源的材料引用，正文与其他字段仍继承——首个失败点是非依据材料断言
  // ── FB-2g：G1 自动发起绑定草稿来源（313 H1）──
  mu('FB2g G1 去掉来源比对', T_G1, 'initiation-notify.js', 'if (hasExpectedSource) {', 'if (false) {'),
  mu('FB2g G1 只比来源编号不比修订', T_G1, 'initiation-notify.js', ' && draftRevision(nowSource.snapshot_json) === expectedSourceRevision;', ';'),
  // 比对挪到改写草稿之后：先按此刻的版本表建草稿 / 改写草稿，再在事务里重读来源比对——改写后草稿的修订、或没有草稿时新建的草稿都不是页面所见的来源，带对来源的请求也被拒
  {
    id: 'FB1-FB2g G1 来源比对挪到改写草稿之后',
    expect: [T_G1],
    edits: [
      {
        file: 'initiation-notify.js',
        from: "        if (hasExpectedSource) {\n          const nowSource = initiationAutoSource(versions);\n          const same = expectedSourceVerId === null\n            ? nowSource === null\n            : !!nowSource && Number(nowSource.id) === expectedSourceVerId && draftRevision(nowSource.snapshot_json) === expectedSourceRevision;\n          if (!same) throw stateError('立项草稿已变化，请刷新后重试');\n        }\n",
        to: '',
      },
      {
        file: 'initiation-notify.js',
        from: "        if (up.changes === 0) throw stateError('立项草稿状态已变化，请刷新后重试');\n",
        to: "        if (up.changes === 0) throw stateError('立项草稿状态已变化，请刷新后重试');\n        if (hasExpectedSource) {\n          const freshVersions = await q.all('SELECT id, version_no, status, snapshot_json FROM sysbuild_package_versions WHERE package_id = ? ORDER BY version_no DESC, id DESC', [pkg.id]);\n          const nowSource = initiationAutoSource(freshVersions);\n          const same = expectedSourceVerId === null\n            ? nowSource === null\n            : !!nowSource && Number(nowSource.id) === expectedSourceVerId && draftRevision(nowSource.snapshot_json) === expectedSourceRevision;\n          if (!same) throw stateError('立项草稿已变化，请刷新后重试');\n        }\n",
      },
    ],
  },
  mu('FB2g G1 来源编号字段不进白名单', T_G1, 'initiation-notify.js', " && k !== 'expected_source_version_id' && k !== 'expected_source_revision') throw invalid(", ") throw invalid("),
  mu('FB2g G1 来源判定不共用 initiationAutoSource（读接口自算）', T_G1, 'initiation-notify.js', 'const src = initiationAutoSource(versions);', 'const src = versions.find((v) => v.status === \'draft\') || null;'),
  mu('FB2g G10 直接完成不核对复核轮次', T_G10, 'work.js', "if (expected !== undefined && expected !== review.latest_review_event_id)", "if (false)"),
  mu('FB2g G10 有复核记录漏带编号不拒', T_G10, 'work.js', "if (review.latest_review_event_id !== null && expected === undefined)", "if (false)"),
  mu('FB2g G10 编号字段不进 result 白名单', T_G10, 'work.js', "work.onlyFields(body, ['status', 'text', 'attachment_ids', 'expected_rev', 'expected_review_event_id']);", "work.onlyFields(body, ['status', 'text', 'attachment_ids', 'expected_rev']);"),
  mu('FB2h T3 复核编号取成最近一次提交事件（退回后不是最新复核事件）', T_G10, 'work.js', "const review = await work.latestReviewState(q,task.project_id,task);", "const review = await work.latestReviewState(q,task.project_id,task); review.latest_review_event_id = review.latest_submission?.event_id ?? null;"),
  mu('FB2g G10 复核编号取错（恒取 null）', T_G10, 'work.js', "const review = await work.latestReviewState(q,task.project_id,task);", "const review = await work.latestReviewState(q,task.project_id,task); review.latest_review_event_id = null;"),
  mu('L2 关联不上仍映射成任务引用', T_REF, 'notify-core.js', "i.ref_type = 'task_review_submission' AND rev.object_id IS NOT NULL THEN 'work_task'", "i.ref_type = 'task_review_submission' THEN 'work_task'"),
];

module.exports = { defineFb1Cases, FB1_MUTATIONS, externalSkippedTotal: () => externalSkippedTotal, externalCheckedTotal: () => externalCheckedTotal, judgeRejected, stableCountsFrom, observeWindow, countsBelowGate };

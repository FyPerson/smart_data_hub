// ==================== 模型页：查看视角「变更历史」页签（变更记录与验收记录合并的时间线、版本包在行下方展开）====================
// #121 C3c-2：新模型页（Model_Workbench.html）的第六个脚本，在 model-page-sources.js 之后、model-page-shell.js 之前加载；它取用 model-history.js 的 ModelHistory（类型名 LABELS、旧任务信息 / 附件下载 / 版本包的操作 appendActions）。
// 写法：UMD。浏览器里只往 window.ModelPage.history 上挂东西；node 里 require 得到同一份对外函数（纯逻辑部分不碰 DOM、不取数）。
// 纯逻辑：normTime / typeLabelOf / resultTextOf / buildRows / filterRows / typeCounts / validLogs / validRecords。
//   · 两个来源（方案 §3.6 / §3.7.2，用户 11-19 定「验收事件页面读取时合并」）：GET /api/models/:id/change-logs（服务端固定最多 100 条、created_at 倒序）与 GET /api/models/:id/test-records?limit=100（服务端已过滤作废记录、test_time 倒序）；页面不再二次过滤作废记录，也不分页（生产单模型最多约 79 条变更记录）。说明行只写「各最多显示 100 条」：服务端验收接口按 test_time 排序后截取，页面按「test_time 为空用 created_at」重排，两者口径不同，不说「最近」。
//   · 时间：变更记录用 created_at，验收记录用 test_time（为空或纯空白用 created_at）；都是本地时间字符串，整串严格解析（日期 + 空格或 T + 时分秒，可带小数秒与 Z / ±HH:MM 后缀，后缀按钟面时间处理、不换算，口径与出处见 parseTime 的注释；校验月日时分秒的范围）：显示到秒，排序键保留小数秒；
//     解析不了的行排在末尾（保持原有顺序，变更记录在前）并照常显示；可比较的行按时间倒序，同一时刻变更记录在前，同类同刻保持服务端给的顺序。
//   · 类型：变更记录取 ModelHistory.LABELS 里的名字，映射外原值原样（没有类型显示「（未标类型）」）；验收记录的类型是「验收」。
//   · 验收行摘要 = 结果（pass 通过 / fail 未通过 / pending 待定 / warn 通过（有提醒），映射外原值原样）+ 数据量 + 耗时，不做详情展开。
// 页面部分（只在浏览器里用）：mount(args) 返回一个根元素，内部自己取数并画出来；
//   · 取数：打开页签时才请求，两个请求并发；同一代次内缓存、同一个请求在途时共用（打开—切走—再打开只发一次）；每个回包先各自做结构校验（结构错误是这个请求自己的确定失败），第一个确定失败（401 / 非 2xx / 网络错 / 结构错）到达就收场，不等另一个；点「重试」一律新发请求并替换在途任务；
//   · 代次：每个 await 之后、应用结果之前核对 ModelPage.core.currentGen() 与当前挂载；过期的结果丢弃，缓存也不写；401 由 authFetch 交外壳登出，这里不画；渲染 / 取用期间抛错走错误恢复（清缓存、显示错误 + 重试）；
//   · 筛选（类型按钮 + 关键字）只在已取到的行里筛（行节点只建一次，筛选改 hidden，行下方已展开的版本包不丢）；筛选状态按模型记在模块内存里，clearState 时清掉；
//   · DOM 一律 createElement + textContent，摘要 / 操作人 / 类型当文字，不当标签。
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.ModelPage = root.ModelPage || {};
    root.ModelPage.history = api;
    if (typeof root.ModelPage.registerCleanup === 'function') root.ModelPage.registerCleanup(api.resetForClear);
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ---------------------------------------------------------------- 常量
  const TITLE_TEXT = '变更历史';
  const LIMIT_NOTE = '变更记录与验收记录各最多显示 100 条';
  const EMPTY_TEXT = '暂无变更记录';
  const NO_MATCH_TEXT = '没有符合条件的记录';
  const SHAPE_TEXT = '变更历史的内容格式不对，没能读取。';
  const TEST_TYPE_TEXT = '验收';
  const NO_TYPE_TEXT = '（未标类型）';
  const NO_TIME_TEXT = '时间未记录';
  const SYSTEM_OPERATOR = '系统';
  const NO_OPERATOR = '未记录';
  const NO_RESULT_TEXT = '未记录';
  const NO_SUMMARY = '-';
  const RESULT_TEXT = Object.freeze({ pass: '通过', fail: '未通过', pending: '待定', warn: '通过（有提醒）' });
  const SEARCH_PLACEHOLDER = '搜索摘要、操作人';
  const BAD_ACTIONS_TEXT = '旧记录详情暂不可用';
  const ALL_KEY = 'all';
  // 页面用到的 ModelHistory 导出名（外壳的依赖检查按这个清单核对）
  const REQUIRED_HISTORY = Object.freeze(['appendActions']);

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasVal = (v) => v !== null && v !== undefined && String(v).trim() !== '';
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  /** 仅 ASCII 字母转小写（关键字不分大小写，不用 toLowerCase：它会改动非 ASCII 字符）。 */
  const asciiLower = (s) => String(s).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  /** ModelHistory（model-history.js）：浏览器里是 window.ModelHistory，node 里取不到（纯逻辑只在取类型名时用到它的 LABELS，取不到按空表）。 */
  function historyLabels() {
    const h = root && root.ModelHistory ? root.ModelHistory : null;
    return h && isObj(h.LABELS) ? h.LABELS : {};
  }

  // ---------------------------------------------------------------- 纯逻辑：时间
  /**
   * 时间串 → { text: 'YYYY-MM-DD HH:MM:SS'（显示用，到秒）, key: 'YYYY-MM-DD HH:MM:SS.fffffffff'（排序用，保留小数秒，补零到 9 位）}；解析不了或越界返回 null。
   * 整串严格解析（与目录页 mdcNormTime 同口径）：日期 + 空格或 'T' + 时分秒，可选小数秒，可选 Z 或 ±HH:MM / ±HHMM 后缀；范围：月 1–12、日不超过该月实际天数（含闰年 2 月）、时 0–23、分 0–59、秒 0–59。
   * 时区口径（codex 103A M2）：两张表的时间都是 SQLite datetime('now', 'localtime') 写入的本地时间（server.js:1283 model_change_logs.created_at、:1515 model_test_records.test_time / created_at 的列默认值），
   * 迁移写入的旧任务 / 迁移记录同为本地时间，所以一律按「本地钟面时间」比较；带 Z / ±HH:MM 后缀的写法只是同一钟面时间的另一种写法，后缀丢掉、不做时区换算。
   */
  function parseTime(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:?\d{2})?$/.exec(str(s).trim());
    if (!m) return null;
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dim = [31, (y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
    if (mo < 1 || mo > 12 || d < 1 || d > dim[mo - 1] || Number(m[4]) > 23 || Number(m[5]) > 59 || Number(m[6]) > 59) return null;
    const text = m[1] + '-' + m[2] + '-' + m[3] + ' ' + m[4] + ':' + m[5] + ':' + m[6];
    return { text, key: text + '.' + (m[7] || '').slice(0, 9).padEnd(9, '0') };
  }
  /** 时间串 → 显示用的 'YYYY-MM-DD HH:MM:SS'，解析不了返回 ''。 */
  function normTime(s) { const t = parseTime(s); return t ? t.text : ''; }

  // ---------------------------------------------------------------- 纯逻辑：行
  /** 变更记录的类型文字：LABELS 里有就用名字，映射外原值原样，没有类型显示「（未标类型）」。 */
  function typeLabelOf(changeType) {
    const labels = historyLabels();
    const raw = str(changeType);
    if (raw !== '' && hasOwn(labels, raw)) return String(labels[raw]);
    return raw.trim() !== '' ? raw : NO_TYPE_TEXT;
  }
  /** 验收结果的文字：映射里有就用名字，映射外原值原样，空值显示「未记录」。 */
  function resultTextOf(result) {
    const raw = str(result);
    if (hasOwn(RESULT_TEXT, raw)) return RESULT_TEXT[raw];
    return raw.trim() !== '' ? raw : NO_RESULT_TEXT;
  }
  /** 变更记录 → 行；order = 在合并前序列里的位置（排序的最后一道比较）。 */
  function logRow(log, order) {
    const t = parseTime(log.created_at);
    return {
      kind: 'log', order, id: log.id, time: t ? t.text : '', key: t ? t.key : '', rawTime: str(log.created_at).trim(),
      type: typeLabelOf(log.change_type), typeKey: 'log:' + str(log.change_type),
      operator: hasVal(log.operator_name) ? String(log.operator_name).trim() : SYSTEM_OPERATOR,
      summary: hasVal(log.change_summary) ? String(log.change_summary) : NO_SUMMARY, log,
    };
  }
  /** 验收记录 → 行：时间取 test_time（为空用 created_at；不为空但解析不了就是「时间不可比较」，不回退到 created_at）；摘要 = 结果 · 数据量 · 耗时（取不到的项不写）。 */
  function recordRow(rec, order) {
    const raw = hasVal(rec.test_time) ? str(rec.test_time).trim() : str(rec.created_at).trim();
    const parts = [resultTextOf(rec.overall_result)];
    if (typeof rec.total_rows === 'number') parts.push('数据量 ' + rec.total_rows + ' 行');
    if (typeof rec.execution_time_ms === 'number') parts.push('耗时 ' + rec.execution_time_ms + ' ms');
    const t = parseTime(raw);
    return { kind: 'test', order, id: rec.id, time: t ? t.text : '', key: t ? t.key : '', rawTime: raw, type: TEST_TYPE_TEXT, typeKey: 'test', operator: hasVal(rec.test_user) ? String(rec.test_user).trim() : NO_OPERATOR, summary: parts.join(' · '), log: null };
  }
  /**
   * 两个来源 → 合并后的行（倒序）：可比较的行按时间倒序，同一时刻变更记录在前，其余保持原有顺序（变更记录整体在验收记录之前）；时间解析不了的行排在最后、保持原有顺序。
   * 不二次过滤作废记录（服务端已过滤），不丢行。
   */
  function buildRows(logs, records) {
    const rows = [];
    (Array.isArray(logs) ? logs : []).forEach((l) => rows.push(logRow(l, rows.length)));
    (Array.isArray(records) ? records : []).forEach((r) => rows.push(recordRow(r, rows.length)));
    const rank = (r) => (r.kind === 'log' ? 0 : 1);
    return rows.sort((a, b) => {
      const ta = a.time !== '', tb = b.time !== '';
      if (ta !== tb) return ta ? -1 : 1;
      if (ta && a.key !== b.key) return a.key < b.key ? 1 : -1;
      if (ta && rank(a) !== rank(b)) return rank(a) - rank(b);
      return a.order - b.order;
    });
  }
  /** 类型按钮：按「在合并后的行里第一次出现」的顺序，每个出现过的类型一项 { key, label, n }。 */
  function typeCounts(rows) {
    const out = [];
    for (const r of rows) {
      const hit = out.find((x) => x.key === r.typeKey);
      if (hit) hit.n += 1; else out.push({ key: r.typeKey, label: r.type, n: 1 });
    }
    return out;
  }
  /** 筛选：类型（all 或某个 typeKey）且关键字（不分大小写、去首尾空白，空 = 不筛）命中摘要或操作人。 */
  function filterRows(rows, typeKey, keyword) {
    const kw = asciiLower(str(keyword).trim());
    return rows.filter((r) => (typeKey === ALL_KEY || r.typeKey === typeKey) && (kw === '' || asciiLower(r.summary).includes(kw) || asciiLower(r.operator).includes(kw)));
  }

  // ---------------------------------------------------------------- 纯逻辑：回包的形状校验
  const posInt = (v) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  const strOrNull = (v) => v === undefined || v === null || typeof v === 'string';
  const numOrNull = (v) => v === undefined || v === null || (typeof v === 'number' && Number.isFinite(v));
  /** 变更记录回包：数组；每项是对象，id 正整数，change_type / action / change_summary / operator_name / created_at 为字符串或空（after_value 由 ModelHistory 自己处理）。不符合一律按加载失败处理，不渲染半截数据。 */
  function validLogs(list) {
    return Array.isArray(list) && list.every((m) => isObj(m) && posInt(m.id) && strOrNull(m.change_type) && strOrNull(m.action) && strOrNull(m.change_summary) && strOrNull(m.operator_name) && strOrNull(m.created_at));
  }
  /** 验收记录回包：数组；每项是对象，id 正整数，test_time / created_at / test_user / overall_result 为字符串或空，total_rows / execution_time_ms 为有限数字或空。 */
  function validRecords(list) {
    return Array.isArray(list) && list.every((m) => isObj(m) && posInt(m.id) && strOrNull(m.test_time) && strOrNull(m.created_at) && strOrNull(m.test_user) && strOrNull(m.overall_result) && numOrNull(m.total_rows) && numOrNull(m.execution_time_ms));
  }

  // ---------------------------------------------------------------- 页面部分（浏览器）：取数与缓存
  // cache.done = 本代次内已读到的结果（模型编号 → { logs, records }）；cache.inflight = 在途的请求（同一个请求共用）；tasks 不随 clearState 清空，测试用 whenIdle 等它们结束
  const cache = { gen: -1, done: new Map(), inflight: new Map() };
  const tasks = new Set();
  const memory = new Map();   // 模型编号 → { type, keyword }：筛选状态（只在内存里，clearState 清掉）
  const S = { current: null };
  /** clearState 时登记的清理函数：缓存与筛选记忆清掉，当前挂载作废（进行中的取数回来后不再画）。 */
  function resetForClear() { cache.gen = -1; cache.done = new Map(); cache.inflight = new Map(); memory.clear(); S.current = null; }
  const coreOf = () => (root && root.ModelPage ? root.ModelPage.core : null);
  const curGen = () => coreOf().currentGen();
  /** 点击与回包的统一核对：这次挂载仍是当前的、代次没变（页面没有清理 / 重新取数）、被操作的节点还在文档里。 */
  const live = (cur, node) => S.current === cur && cur.gen === curGen() && !!node && node.isConnected;
  function syncCache() { const g = curGen(); if (cache.gen !== g) { cache.gen = g; cache.done = new Map(); cache.inflight = new Map(); } }
  /** 测试用：缓存里现在有什么（已读到的模型编号与两个来源各自的条数、在途的模型编号）。 */
  function peekCache() { return { gen: cache.gen, doneKeys: [...cache.done.keys()], inflightKeys: [...cache.inflight.keys()], doneN: [...cache.done.entries()].map(([k, v]) => [k, Array.isArray(v.logs) ? v.logs.length : null, Array.isArray(v.records) ? v.records.length : null]) }; }
  /** 测试用：筛选记忆里现在有什么（模型编号 → 类型、关键字）。 */
  function peekMemory() { return [...memory.entries()].map(([k, v]) => [k, v.type, v.keyword]); }
  /** 测试用：所有实际发出的请求（聚合任务、每一个 GET，含已过期、被丢弃、提前收场之后才落定的）都结束之后落定。 */
  function whenIdle() { return Promise.all([...tasks]).then(() => undefined); }

  /** 每个实际发出的请求都登记进 tasks，直到它自己落定（getJson 从不 reject）。 */
  function getJson(url, gen) {
    const p = fetchJson(url, gen);
    tasks.add(p);
    const done = () => tasks.delete(p);
    p.then(done, done);
    return p;
  }
  async function fetchJson(url, gen) {
    try {
      const res = await authFetch(url);
      if (gen !== curGen()) return { stale: true };   // 读取响应体之前先丢弃已过期的任务（401 的登出已在 authFetch 里发生，这里只是不再往下读）
      if (res === null) return { unauthorized: true };
      if (!res.ok) return { ok: false, status: res.status };
      try { return { ok: true, status: res.status, body: await res.json() }; } catch (e) { return { ok: false, status: res.status, bad: true }; }
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  function failText(res) {
    if (res.status === 403) return '没有权限查看变更历史。';
    if (res.status === 404) return '没有找到这个模型的变更历史。';
    if (res.networkError) return '网络连接失败，没能读取变更历史。';
    if (res.bad) return SHAPE_TEXT;
    return '没能读取变更历史（' + (res.status || '无响应') + '）。';
  }
  /**
   * 并行的几件事：任何一件先给出「到此为止」的结果（ends 判定为真：401、确定的失败）就立刻用它收场，不等其余的；都正常才按原顺序返回全部结果。
   * 其余还在途的请求照常落定、结果没人用（它们回来时代次 / 挂载已经对不上，也不会写缓存或覆盖重试之后的结果）。
   */
  function firstEndOrAll(jobs, ends) {
    return new Promise((resolve, reject) => {
      const out = new Array(jobs.length);
      let left = jobs.length;
      jobs.forEach((p, i) => Promise.resolve(p).then((r) => {
        if (ends(r, i)) { resolve({ end: r }); return; }
        out[i] = r;
        left -= 1;
        if (left === 0) resolve({ all: out });
      }, reject));
    });
  }
  /** 每个请求的回包在交给聚合器之前先独立做结构校验：结构错误是这个请求自己的确定失败（bad），不用等另一路。 */
  const checked = (p, valid) => p.then((x) => (x.ok && !valid(x.body) ? { ok: false, status: x.status, bad: true } : x));
  /**
   * 取这个模型的变更记录与验收记录。返回 Promise：{ stale } / { unauthorized } / { error } / { data: { logs, records } }。
   * fresh = 用户点「重试」：一律新发请求、替换旧的在途任务（同代次内切页签再回来才复用在途请求）；回包回来之后先核对代次（过期的回包不写缓存、不画），被重试换掉的旧任务同样不写缓存，出错不缓存。
   */
  function requestData(modelId, fresh) {
    syncCache();
    const key = String(modelId);
    if (fresh) { cache.done.delete(key); cache.inflight.delete(key); }
    if (cache.done.has(key)) return Promise.resolve({ data: cache.done.get(key) });
    if (cache.inflight.has(key)) return cache.inflight.get(key);
    const gen = curGen();
    const task = (async () => {
      const base = '/api/models/' + encodeURIComponent(key);
      const fin = await firstEndOrAll([checked(getJson(base + '/change-logs', gen), validLogs), checked(getJson(base + '/test-records?limit=100', gen), validRecords)], (x) => !!(x.unauthorized || !x.ok));
      if (gen !== curGen() || cache.gen !== gen || cache.inflight.get(key) !== task) return { stale: true };   // 回包回来之后、写缓存与应用之前，三者同时匹配才算数：当前代次、缓存代次（resetForClear 把它置 -1）、在途任务（被重试换掉 / 被清空的旧任务迟到了也不写缓存、不渲染）
      if (fin.end && fin.end.unauthorized) return { unauthorized: true };
      if (fin.end) return { error: failText(fin.end) };
      const [l, r] = fin.all;
      const data = { logs: l.body, records: r.body };
      cache.done.set(key, data);
      return { data };
    })();
    cache.inflight.set(key, task);
    tasks.add(task);
    const settle = () => { tasks.delete(task); if (cache.inflight.get(key) === task) cache.inflight.delete(key); };
    task.then(settle, settle);
    return task;
  }

  // ---------------------------------------------------------------- 页面部分：DOM
  function el(tag, cls, text) {
    const node = root.document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  const append = (parent, ...kids) => { for (const k of kids) if (k) parent.appendChild(k); return parent; };
  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  const stateBox = (name, text) => mark(el('div', 'mp-his-state', text), name);
  function memoryFor(modelId) {
    const key = String(modelId);
    if (!memory.has(key)) memory.set(key, { type: ALL_KEY, keyword: '' });
    return memory.get(key);
  }

  /** 一行：时间 · 类型 · 操作人 · 摘要；变更记录行下方是旧任务信息 / 附件下载 / 版本包的操作（ModelHistory.appendActions），版本包在宿主里展开（不弹窗）。 */
  function rowNode(row, model) {
    const li = mark(el('li', 'mp-his-row'), 'history-row');
    li.setAttribute('data-kind', row.kind);
    li.setAttribute('data-type', row.typeKey);
    li.setAttribute('data-id', String(row.id));
    const line = el('div', 'mp-his-line');
    const time = mark(el('span', 'mp-his-time', row.time !== '' ? row.time : (row.rawTime !== '' ? row.rawTime : NO_TIME_TEXT)), 'history-time');
    time.setAttribute('data-time', row.time);
    append(line, time, mark(el('span', 'mp-his-type', row.type), 'history-type'), mark(el('span', 'mp-his-op', row.operator), 'history-op'), mark(el('span', 'mp-his-sum', row.summary), 'history-sum'));
    li.appendChild(line);
    if (row.kind === 'log') {
      const acts = mark(el('div', 'mp-his-acts'), 'history-acts');
      const pkg = mark(el('div', 'mp-his-pkg'), 'history-pkg');
      const hist = root.ModelHistory;
      // 每一行的操作区单独兜底（codex 103A M1）：一条畸形旧记录让 appendActions 抛错时，只有这一行显示「旧记录详情暂不可用」，基础行与其余记录照常
      try { hist.appendActions(acts, model.id, row.log, { request: authFetch, notify: typeof showToast === 'function' ? showToast : undefined, inlineHost: pkg }); } catch (e) { acts.replaceChildren(); pkg.replaceChildren(); acts.appendChild(mark(el('span', 'mp-his-bad', BAD_ACTIONS_TEXT), 'history-acts-bad')); }
      append(li, acts, pkg);
    }
    return li;
  }
  /** 类型按钮 / 关键字 → 行节点的显示与隐藏、按钮的按下态、「显示 X / Y 条」与「没有符合条件的记录」。 */
  function applyFilter(cur) {
    const ui = cur.ui;
    const mem = memoryFor(cur.args.model.id);
    const typeKey = ui.counts.some((c) => c.key === mem.type) ? mem.type : ALL_KEY;   // 记着的类型这次没有了（数据变了）就当「全部」，不改记忆
    const shown = new Set(filterRows(cur.rows, typeKey, mem.keyword));
    let n = 0;
    cur.rows.forEach((r, i) => { const vis = shown.has(r); ui.nodes[i].hidden = !vis; if (vis) n += 1; });
    for (const b of ui.chips) { const on = b.getAttribute('data-type') === typeKey; b.setAttribute('aria-pressed', on ? 'true' : 'false'); b.className = on ? 'mp-his-chip mp-on' : 'mp-his-chip'; }
    ui.count.textContent = '显示 ' + n + ' / ' + cur.rows.length + ' 条';
    ui.nomatch.hidden = n > 0;
  }
  function readyNode(cur) {
    const model = cur.args.model;
    const rows = buildRows(cur.data.logs, cur.data.records);
    cur.rows = rows;
    const body = mark(el('div', 'mp-his-body'), 'history-body');
    body.appendChild(mark(el('div', 'mp-his-note', LIMIT_NOTE), 'history-note'));
    if (!rows.length) { body.appendChild(mark(el('div', 'mp-his-empty', EMPTY_TEXT), 'history-empty')); cur.ui = null; return body; }
    const counts = typeCounts(rows);
    const mem = memoryFor(model.id);
    const tool = mark(el('div', 'mp-his-tool'), 'history-tool');
    const chips = [];
    const chip = (key, label, n) => {
      const b = mark(el('button', 'mp-his-chip'), 'history-chip');
      b.type = 'button';
      b.setAttribute('data-type', key);
      b.setAttribute('data-count', String(n));
      append(b, root.document.createTextNode(label + ' '), el('small', '', String(n)));
      b.addEventListener('click', () => { if (!live(cur, b)) return; memoryFor(model.id).type = key; applyFilter(cur); });
      chips.push(b);
      tool.appendChild(b);
    };
    chip(ALL_KEY, '全部', rows.length);
    for (const c of counts) chip(c.key, c.label, c.n);
    const search = mark(el('input', 'mp-his-search'), 'history-search');
    search.type = 'search';
    search.placeholder = SEARCH_PLACEHOLDER;
    search.setAttribute('aria-label', '搜索摘要或操作人');
    search.value = mem.keyword;
    search.addEventListener('input', () => { if (!live(cur, search)) return; memoryFor(model.id).keyword = search.value; applyFilter(cur); });
    tool.appendChild(search);
    const count = mark(el('div', 'mp-his-count'), 'history-count');
    count.setAttribute('role', 'status');
    const list = mark(el('ul', 'mp-his-list'), 'history-list');
    const nodes = rows.map((r) => rowNode(r, model));
    for (const n of nodes) list.appendChild(n);
    const nomatch = mark(el('div', 'mp-his-empty', NO_MATCH_TEXT), 'history-nomatch');
    append(body, tool, count, list, nomatch);
    cur.ui = { counts, chips, nodes, count, nomatch };
    applyFilter(cur);
    return body;
  }

  function paint(cur) {
    const host = cur.host;
    clearNode(host);
    host.setAttribute('data-state', cur.state);
    host.appendChild(el('h3', 'mp-panel-title', TITLE_TEXT));
    if (cur.state === 'loading') { append(host, stateBox('history-loading', '正在读取变更历史…')); return; }
    if (cur.state === 'error') {
      const box = mark(el('div', 'mp-his-state'), 'history-error');
      const retry = mark(el('button', 'mp-his-retry', '重试'), 'history-retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;   // 这次挂载已被取代 / 页面已重新取数 / 宿主已不在文档里：不再发请求
        cur.state = 'loading'; paint(cur);
        cur.host.focus();   // 点了重试之后焦点放到加载期间保留的变更历史面板上（不留在 body 上）
        run(cur, true).catch(() => onFault(cur)).then(() => afterRetry(cur));
      });
      append(box, el('span', '', cur.error), retry);
      host.appendChild(box);
      return;
    }
    host.appendChild(readyNode(cur));
  }
  /**
   * 点「重试」、结果出来之后：经外壳的播报区写一句结果（args.announce），并（只有焦点还在加载期间保留的面板或 body 上时）移动焦点。
   * 读到了 → 焦点仍在面板上不再动（等待期间落到了 body 才放回面板），播报「已重新读取」；仍然失败 → 焦点到新的「重试」按钮，播报「仍然没能读取：<原因>」。
   */
  function afterRetry(cur) {
    const valid = () => live(cur, cur.host);
    if (!valid()) return;
    const say = (text) => { if (typeof cur.args.announce === 'function') cur.args.announce(text, valid); };
    const a = root.document.activeElement;
    const atRest = !a || a === root.document.body || a === cur.host;
    if (cur.state === 'error') {
      say('仍然没能读取：' + cur.error);
      const again = cur.host.querySelector('[data-mp="history-retry"]');
      if (atRest && again) again.focus();
    } else if (cur.state !== 'loading') {
      say('已重新读取');
      if (atRest && a !== cur.host) cur.host.focus();
    }
  }
  function onFault(cur) {
    // 渲染 / 取用期间抛错：把这个模型在这一代次里缓存的读取结果清掉，「重试」才会重新取数（不是又拿同一份缓存再抛一次）；这一步不看挂载是否仍是当前的——缓存本身可能有问题
    if (cache.gen === cur.gen) cache.done.delete(String(cur.args.model.id));
    if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;
    cur.state = 'error'; cur.error = '页面渲染出错，请重试。'; paint(cur);
  }
  /** 取两个来源，都回来之后画出来；任何一个先给出过期 / 401 / 错误就立刻收场，不等另一个。 */
  async function run(cur, fresh) {
    const res = await requestData(cur.args.model.id, fresh);
    if (cur.gen !== curGen() || S.current !== cur) return;   // 应用结果之前核对：页面已清理 / 重新取数、这次挂载已被取代，丢弃
    if (!cur.host.isConnected) return;                       // 宿主已不在文档里（取数期间离开了页签）：不画；读到的结果已在缓存里，下次挂载直接取用
    if (res.stale || res.unauthorized) return;
    if (res.error) { cur.state = 'error'; cur.error = res.error; paint(cur); return; }
    cur.data = res.data;
    cur.state = 'ready';
    paint(cur);
  }

  /** 外壳调用：args = { model, kind, goTab, announce }（announce 是外壳的结果播报函数，「重试」之后用）。返回根元素，内容随取数结果自己更新。 */
  function mount(args) {
    const host = mark(el('div', 'mp-his'), 'history');
    host.setAttribute('tabindex', '-1');   // 重试成功后焦点放到变更历史面板上（不进 Tab 顺序）
    const cur = { host, args, gen: curGen(), state: 'loading', error: '', data: null, rows: [], ui: null };
    S.current = cur;
    paint(cur);
    run(cur).catch(() => onFault(cur));
    return host;
  }

  return Object.freeze({
    TITLE_TEXT, LIMIT_NOTE, EMPTY_TEXT, NO_MATCH_TEXT, SHAPE_TEXT, REQUIRED_HISTORY,
    normTime, typeLabelOf, resultTextOf, buildRows, typeCounts, filterRows, validLogs, validRecords,
    mount, resetForClear, peekCache, peekMemory, whenIdle,
  });
});

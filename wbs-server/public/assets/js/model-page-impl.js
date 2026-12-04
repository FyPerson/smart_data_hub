// ==================== 模型页：登记实现（custom）没有版本包时的「完整 SQL」——按实现对象分别展示登记源码 ====================
// #121 C3c-3：新模型页（Model_Workbench.html）的第三个页面脚本，在 model-page-sql.js 之后、model-page-fields.js 之前加载；只由 model-page-sql.js 在「登记实现、没有版本包」时挂进语句区（mount），自己不被外壳直接挂载。
// 写法：UMD。浏览器里只往 window.ModelPage.impl 上挂东西；node 里 require 得到同一份对外函数（纯逻辑 validObjects / validDetail 不碰 DOM、不取数）。
// 方案读取规则 L432：custom（登记实现）的完整语句 =「版本包里的手写脚本；无则按实现对象分别展示（对象名、职责、登记源码，经实现对象详情接口读取 reg_source），不拼成一条语句；都没有显示『未登记实现语句』」。
//   · 清单：GET /api/models/:id/relations 的 objects（id / obj_type / schema_name / obj_name / summary / role / has_reg_source；不含源码正文，顺序就是服务端给的 sort_no、对象 id 顺序）；
//   · 源码：对 has_reg_source 为真的对象逐个 GET /api/model-impl-objects/:id（只用 reg_source 与 id 核对；标题 / 职责 / 说明取清单里的），并发请求，每个对象一个分块：类型 + schema.名称 / 职责 · 说明 / 只读代码块（行号、词法高亮、复制）；没有登记源码的对象（has_reg_source 为假，含 TABLE / FDL_TASK）也列出标题，正文一句「这个对象没有登记源码」；一个对象都没有 →「未登记实现语句」；
//   · 不拼成一条语句、不做来源色条、不做 DROP TABLE 逐句识别：每个有源码的分块只给一句常驻提示（手写脚本，执行前请自行检查是否删表）；
//   · 代码块与复制按钮由 model-page-sql.js 经 mount 的参数交进来（renderCode / renderCopy / manualWarn），本文件不重复实现词法高亮与复制；
//   · 取数（写法同「来源关联」「变更历史」）：打开时才请求；同一代次内缓存、同一个请求在途时共用；两段请求（清单 → 各对象详情）每个 await 之后、应用结果之前核对代次与「这个任务仍是在途任务」；每个回包在交给聚合器之前先独立做结构校验（结构错误是这个请求自己的确定失败），
//     第一个确定失败（401 / 非 2xx / 网络错 / 结构错）到达就收场，不等其余请求；点「重试」一律新发请求并替换在途任务；读响应体之前先丢弃已过期的任务；写缓存要求当前代次、缓存代次、在途任务三者同时匹配；
//     whenIdle 跟踪每个实际发出的请求；渲染 / 取用期间抛错走错误恢复（清缓存、显示错误 + 重试）；401 由 authFetch 交外壳登出，这里不画；403 写在这块里；
//   · DOM 一律 createElement + textContent，对象名 / 职责 / 说明 / 登记源码当文字，不当标签。
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.ModelPage = root.ModelPage || {};
    root.ModelPage.impl = api;
    if (typeof root.ModelPage.registerCleanup === 'function') root.ModelPage.registerCleanup(api.resetForClear);
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ---------------------------------------------------------------- 常量
  const LOADING_TEXT = '正在读取实现对象…';
  const EMPTY_TEXT = '未登记实现语句';
  const NO_SOURCE_TEXT = '这个对象没有登记源码';
  const SHAPE_TEXT = '实现对象的内容格式不对，没能读取。';
  const NO_TYPE_TEXT = '（未标类型）';

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasVal = (v) => v !== null && v !== undefined && String(v).trim() !== '';
  const str = (v) => (v === null || v === undefined ? '' : String(v));

  // ---------------------------------------------------------------- 纯逻辑：回包的形状校验
  const posInt = (v) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  const strOrNull = (v) => v === undefined || v === null || typeof v === 'string';
  const flag = (v) => v === 0 || v === 1 || v === true || v === false;
  /** 清单回包（relations）：对象；objects 是数组，每项是对象，id 正整数、obj_name 非空字符串、obj_type / schema_name / summary / role 为字符串或空、has_reg_source 是 0 / 1 / 布尔。不符合一律按加载失败处理，不渲染半截数据。 */
  function validObjects(d) {
    return isObj(d) && Array.isArray(d.objects) && d.objects.every((o) => isObj(o) && posInt(o.id) && typeof o.obj_name === 'string' && o.obj_name !== '' && strOrNull(o.obj_type) && strOrNull(o.schema_name) && strOrNull(o.summary) && strOrNull(o.role) && flag(o.has_reg_source));
  }
  /** 详情回包（GET /api/model-impl-objects/:id）：对象；id 与请求的对象编号严格相等（number）；reg_source 是字符串或 null（缺这个字段 = undefined，不算）。 */
  function validDetail(d, id) {
    return isObj(d) && d.id === id && (d.reg_source === null || typeof d.reg_source === 'string');
  }

  // ---------------------------------------------------------------- 页面部分（浏览器）：取数与缓存
  // cache.done = 本代次内已读到的结果（模型编号 → { objects: [{ id, type, schema, name, role, summary, source }] }）；cache.inflight = 在途的任务（同一个任务共用）；tasks 不随 clearState 清空，测试用 whenIdle 等它们结束
  const cache = { gen: -1, done: new Map(), inflight: new Map() };
  const tasks = new Set();
  const S = { current: null };
  /** clearState 时登记的清理函数：缓存清掉，当前挂载作废（进行中的取数回来后不再画）。 */
  function resetForClear() { cache.gen = -1; cache.done = new Map(); cache.inflight = new Map(); S.current = null; }
  const coreOf = () => (root && root.ModelPage ? root.ModelPage.core : null);
  const curGen = () => coreOf().currentGen();
  /** 点击与回包的统一核对：这次挂载仍是当前的、代次没变（页面没有清理 / 重新取数）、被操作的节点还在文档里。 */
  const live = (cur, node) => S.current === cur && cur.gen === curGen() && !!node && node.isConnected;
  function syncCache() { const g = curGen(); if (cache.gen !== g) { cache.gen = g; cache.done = new Map(); cache.inflight = new Map(); } }
  /** 测试用：缓存里现在有什么（已读到的模型编号与对象数、在途的模型编号）。 */
  function peekCache() { return { gen: cache.gen, doneKeys: [...cache.done.keys()], inflightKeys: [...cache.inflight.keys()], doneN: [...cache.done.entries()].map(([k, v]) => [k, v.objects.length, v.objects.filter((o) => o.source !== null).length]) }; }
  /** 测试用：所有实际发出的请求（聚合任务、每一个 GET，含已过期、被丢弃、提前收场之后才落定的）都结束之后落定。 */
  async function whenIdle() { while (tasks.size) await Promise.all([...tasks]); }   // 循环到空：详情请求要等清单回来才发，只拍一次快照会漏掉之后才登记的请求（C3c-3 预筛 LOW-1）

  /** 每个实际发出的请求都登记进 tasks，直到它自己落定（fetchJson 从不 reject）。 */
  // isCurrent = requestData 里的 current()（当前代次、缓存代次、仍是在途任务）：同一代次内被重试换掉的旧批次也算过期，它晚到的回包不读响应体、读完正文也不再交给结构校验（C3c-3 codex 104A L1）
  function getJson(url, isCurrent) {
    const p = fetchJson(url, isCurrent);
    tasks.add(p);
    const done = () => tasks.delete(p);
    p.then(done, done);
    return p;
  }
  async function fetchJson(url, isCurrent) {
    try {
      const res = await authFetch(url);
      if (!isCurrent()) return { stale: true };   // 读取响应体之前先丢弃已过期的任务（401 的登出已在 authFetch 里发生，这里只是不再往下读）
      if (res === null) return { unauthorized: true };
      if (!res.ok) return { ok: false, status: res.status };
      let body;
      try { body = await res.json(); } catch (e) { return { ok: false, status: res.status, bad: true }; }
      if (!isCurrent()) return { stale: true };   // 正文读完之后、结构校验之前再核一次（读正文期间任务被作废）
      return { ok: true, status: res.status, body };
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  function failText(res) {
    if (res.status === 403) return '没有权限查看实现对象。';
    if (res.status === 404) return '没有找到这个模型的实现对象。';
    if (res.networkError) return '网络连接失败，没能读取实现对象。';
    if (res.bad) return SHAPE_TEXT;
    return '没能读取实现对象（' + (res.status || '无响应') + '）。';
  }
  /**
   * 并行的几件事：任何一件先给出「到此为止」的结果（ends 判定为真：401、确定的失败、过期）就立刻用它收场，不等其余的；都正常才按原顺序返回全部结果（没有任务时直接返回空）。
   * 其余还在途的请求照常落定、结果没人用（它们回来时代次 / 任务已经对不上，也不会写缓存或覆盖重试之后的结果）。
   */
  function firstEndOrAll(jobs, ends) {
    return new Promise((resolve, reject) => {
      const out = new Array(jobs.length);
      let left = jobs.length;
      if (left === 0) { resolve({ all: out }); return; }
      jobs.forEach((p, i) => Promise.resolve(p).then((r) => {
        if (ends(r, i)) { resolve({ end: r }); return; }
        out[i] = r;
        left -= 1;
        if (left === 0) resolve({ all: out });
      }, reject));
    });
  }
  /** 每个请求的回包在交给聚合器之前先独立做结构校验：结构错误是这个请求自己的确定失败（bad），不用等另一路。 */
  const checked = (p, valid) => p.then((x) => (x.stale || x.unauthorized || !x.ok || valid(x.body) ? x : { ok: false, status: x.status, bad: true }));
  const endsHere = (x) => !!(x.stale || x.unauthorized || !x.ok);
  /**
   * 取这个模型的实现对象清单与各对象的登记源码。返回 Promise：{ stale } / { unauthorized } / { error } / { data: { objects } }。
   * fresh = 用户点「重试」：一律新发请求、替换旧的在途任务（同代次内切页签再回来才复用在途任务）；每个 await 之后核对「当前代次、缓存代次、仍是在途任务」，不符就是过期（不发后面的请求、不写缓存、不渲染）；出错不缓存。
   */
  function requestData(modelId, fresh) {
    syncCache();
    const key = String(modelId);
    if (fresh) { cache.done.delete(key); cache.inflight.delete(key); }
    if (cache.done.has(key)) return Promise.resolve({ data: cache.done.get(key) });
    if (cache.inflight.has(key)) return cache.inflight.get(key);
    const gen = curGen();
    const task = (async () => {
      const current = () => gen === curGen() && cache.gen === gen && cache.inflight.get(key) === task;
      const rel = await checked(getJson('/api/models/' + encodeURIComponent(key) + '/relations', current), validObjects);
      if (!current() || rel.stale) return { stale: true };
      if (rel.unauthorized) return { unauthorized: true };
      if (!rel.ok) return { error: failText(rel) };
      const list = rel.body.objects.map((o) => ({ id: o.id, type: str(o.obj_type), schema: str(o.schema_name), name: o.obj_name, role: str(o.role), summary: str(o.summary), hasSource: o.has_reg_source === 1 || o.has_reg_source === true }));
      const ids = [...new Set(list.filter((o) => o.hasSource).map((o) => o.id))];   // 同一个对象在清单里出现两次也只请求一次
      const fin = await firstEndOrAll(ids.map((id) => checked(getJson('/api/model-impl-objects/' + id, current), (b) => validDetail(b, id))), endsHere);
      if (!current()) return { stale: true };
      if (fin.end && fin.end.stale) return { stale: true };
      if (fin.end && fin.end.unauthorized) return { unauthorized: true };
      if (fin.end) return { error: failText(fin.end) };
      const sources = new Map(ids.map((id, i) => [id, fin.all[i].body.reg_source]));
      const data = { objects: list.map((o) => ({ id: o.id, type: o.type, schema: o.schema, name: o.name, role: o.role, summary: o.summary, source: o.hasSource && typeof sources.get(o.id) === 'string' && sources.get(o.id) !== '' ? sources.get(o.id) : null })) };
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
  const stateBox = (name, text) => mark(el('div', 'mp-impl-state', text), name);

  /** 一个对象一个分块：标题（类型 + schema.名称，复制按钮在右）/ 职责 · 说明 / 有登记源码：常驻手写提示 + 只读代码块，没有：一句话。 */
  function blockNode(o, cur) {
    const a = cur.args;
    const block = mark(el('section', 'mp-impl-block'), 'impl-block');
    block.setAttribute('data-id', String(o.id));
    block.setAttribute('data-type', o.type);
    block.setAttribute('data-has-source', o.source !== null ? '1' : '0');
    const hd = el('div', 'mp-impl-hd');
    const title = el('h3', 'mp-impl-title');
    append(title, mark(el('span', 'mp-impl-type', hasVal(o.type) ? o.type : NO_TYPE_TEXT), 'impl-type'), mark(el('span', 'mp-impl-name', (hasVal(o.schema) ? o.schema + '.' : '') + o.name), 'impl-name'));
    hd.appendChild(title);
    if (o.source !== null) append(hd, el('span', 'mp-impl-sp'), a.renderCopy(() => o.source));
    block.appendChild(hd);
    const sub = el('div', 'mp-impl-sub');
    if (hasVal(o.role)) sub.appendChild(mark(el('span', 'mp-impl-role', o.role), 'impl-role'));
    if (hasVal(o.role) && hasVal(o.summary)) sub.appendChild(root.document.createTextNode(' · '));
    if (hasVal(o.summary)) sub.appendChild(mark(el('span', 'mp-impl-summary', o.summary), 'impl-summary'));
    if (sub.firstChild) block.appendChild(sub);
    if (o.source === null) { block.appendChild(mark(el('div', 'mp-impl-nosrc', NO_SOURCE_TEXT), 'impl-nosrc')); return block; }
    block.appendChild(mark(el('div', 'mp-sql-manual', a.manualWarn), 'impl-warn-manual'));   // 中性提示：与「完整 SQL」手写脚本同一句同一样式
    const code = a.renderCode(o.source);
    code.classList.add('mp-impl-code');
    block.appendChild(code);
    return block;
  }
  function readyNode(cur) {
    const objects = cur.data.objects;
    if (!objects.length) return stateBox('impl-empty', EMPTY_TEXT);
    const list = mark(el('div', 'mp-impl-list'), 'impl-list');
    for (const o of objects) list.appendChild(blockNode(o, cur));
    return list;
  }
  function paint(cur) {
    const host = cur.host;
    clearNode(host);
    host.setAttribute('data-state', cur.state);
    if (cur.state === 'loading') { host.appendChild(stateBox('impl-loading', LOADING_TEXT)); return; }
    if (cur.state === 'error') {
      const box = mark(el('div', 'mp-impl-state'), 'impl-error');
      const retry = mark(el('button', 'mp-impl-retry', '重试'), 'impl-retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;   // 这次挂载已被取代 / 页面已重新取数 / 宿主已不在文档里：不再发请求
        cur.state = 'loading'; paint(cur);
        cur.host.focus();   // 点了重试之后焦点放到加载期间保留的实现对象面板上（不留在 body 上）
        run(cur, true).catch(() => onFault(cur)).then(() => afterRetry(cur));
      });
      append(box, el('span', '', cur.error), retry);
      host.appendChild(box);
      return;
    }
    host.appendChild(readyNode(cur));
  }
  /** 点「重试」、结果出来之后：经外壳的播报区写一句结果（args.announce），并（只有焦点还在加载期间保留的面板或 body 上时）移动焦点。 */
  function afterRetry(cur) {
    const valid = () => live(cur, cur.host);
    if (!valid()) return;
    const say = (text) => { if (typeof cur.args.announce === 'function') cur.args.announce(text, valid); };
    const a = root.document.activeElement;
    const atRest = !a || a === root.document.body || a === cur.host;
    if (cur.state === 'error') {
      say('仍然没能读取：' + cur.error);
      const again = cur.host.querySelector('[data-mp="impl-retry"]');
      if (atRest && again) again.focus();
    } else if (cur.state !== 'loading') {
      say('已重新读取');
      if (atRest && a !== cur.host) cur.host.focus();
    }
  }
  function onFault(cur) {
    // 渲染 / 取用期间抛错：把这个模型在这一代次里缓存的读取结果清掉，「重试」才会重新取数；这一步不看挂载是否仍是当前的——缓存本身可能有问题
    if (cache.gen === cur.gen) cache.done.delete(String(cur.args.model.id));
    if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;
    cur.state = 'error'; cur.error = '页面渲染出错，请重试。'; paint(cur);
  }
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

  /**
   * model-page-sql.js 调用：args = { model, announce, renderCode(text) → 只读代码块节点, renderCopy(getText) → 复制按钮节点, manualWarn: 手写脚本常驻提示的文字 }。返回根元素，内容随取数结果自己更新。
   */
  function mount(args) {
    const host = mark(el('div', 'mp-impl'), 'impl');
    host.setAttribute('tabindex', '-1');   // 重试成功后焦点放到实现对象面板上（不进 Tab 顺序）
    const cur = { host, args, gen: curGen(), state: 'loading', error: '', data: null };
    S.current = cur;
    paint(cur);
    run(cur).catch(() => onFault(cur));
    return host;
  }

  return Object.freeze({
    EMPTY_TEXT, NO_SOURCE_TEXT, SHAPE_TEXT,
    validObjects, validDetail,
    mount, resetForClear, peekCache, whenIdle,
  });
});

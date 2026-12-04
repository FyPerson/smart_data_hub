// ==================== 模型页：新建（选分层 / 命名与基本信息 / 查重 / 注册并继续）====================
// #121 C3d-3：新模型页（Model_Workbench.html）的脚本，在 model-page-steps.js 之后、model-page-shell.js 之前加载（它取用 ModelPage.core / ModelPage.draft / ModelPage.shell / authFetch，外壳的 renderNew 调它的 mount）。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 newPage。地址里没有 id（?mode=dev 或没有 mode）= 新建，本脚本把整块页面画进 [data-mp="root"]。
// 流程（方案 §3.7.3 :454、§3.7.6 :478、补充示例 new-1 / new-2，锚点 Q97）：
//   · 先选分层：ODS / DWD / DIM 可选（ODS 自 #121 C4e 起可选）；ADS 灰显并说明「这类模型的注册在后续提供」。选中后同一页直接出表单，没有「下一步」；步骤条第 1 步当前，其余步骤不可点（ODS 是它自己的五步）；
//   · ODS 的表单（#121 C4e）：来源（源系统下拉 GET /api/source-systems，必填；源表名，提示性检查照服务端 validateSourceTable；同步方式 df / di，默认 df）、业务域（只记录、不进表名）、实体名（没手改过就跟着源表名最后一段）、表名（ods_<实体名>_<同步方式>）、中文描述、技术负责人；
//     没有粒度、主键、更新策略、保留历史；请求体恰好九个键（table_name / layer / domain / table_comment / tech_owner / update_cycle / config_mode / source_system / source_table），不带 dim_config 与 ods_config；注册成功落在 ?id=<新>&mode=dev&step=source；
//     换到别的分层时 ODS 专有的输入（源系统、源表名、同步方式；没手改过的实体名）清空，不带进别的分层的请求体，换回 ODS 要重新填（选了清空而不是保留，免得离开提醒指着页面上看不见的输入）；
//   · 表单：业务域（来源与旧页 genDomain 一致：GET /api/domains）、实体名（只收 [a-z0-9_]，大写转小写，其他字符不收并在页内说明，规则同旧页 generateName）、更新策略（DWD 三项，决定表名后缀）/ 保留历史的方式（DIM 三项，决定更新周期，表名不带后缀）、
//     表名（按「<分层>_<业务域>_<实体名>_<后缀>」自动生成，可手改，「恢复自动生成」）、粒度（只有 DWD，写进 dim_config.dwdConfig.dataGranularity）、中文描述（选填）、主键（只提示，注册后在后面设置）、配置方式（只读「标准配置」）、技术负责人（默认当前登录人）；
//     右侧表名预览标出每一段的来源；
//   · 查重：表名失焦或停顿 400 毫秒后 GET /api/models/check?name=，已存在写「该表名已存在」；这只是提示，不拦截注册（前端预判不拦截，服务端的 400 / 409 才是权威）；
//   · 「注册并继续」：POST /api/models，体只含注册接口接受的字段（table_name / layer / domain / table_comment / tech_owner / update_cycle / config_mode / dim_config）；成功（{ id }）→ 地址改成 ?id=<新>&mode=dev&step=sources（replaceState）→ shell.reload() 进入第 2 步，页内提示「已注册…」（经草稿模块的提示寄存；取数失败 / 降为查看视角时放页头；地址切换抛错时留在本页显示提示与前往链接）；
//     唯一的前端拦截：表名由页面自动生成而实体名还是空的（占位名）→ 页内提示、不发请求（注册后表名不能改）；手改的名字、实体名本身带 xxx 的名字都照常查重与注册；
//     失败：服务端的 error 原文页内显示（400 同名 / 409 NAME_HELD_BY_COMPANION / 409 MC_NAME_AMBIGUOUS / 409 MC_REGISTER_CONFLICT / 403 / 其他），401 写「登录已失效」，网络错误与回包形状不对写「没能确认是否注册成功」；表单都保留；在途时所有控件禁用、不重复发；
//   · 离开提醒：表单有任何输入（选分层本身不算）即视为有未保存内容；判定只依据 ModelPage.state.newForm（isDirty）。本脚本自己管一个 beforeunload 监听（有输入才挂、没有就摘，清理时摘掉），不动核心脚本登记的判定函数（那是开发视角草稿的，新建页没有草稿，两者互不相干）；
//   · 「取消，返回模型中心」：有输入时页内二次确认；返回目录并尝试恢复列表上下文。
// 规则：每个 await 之后核对代次与「状态里仍是发起时的那份表单」（core.currentGen() / ModelPage.state.newForm），对不上（clearState / 重新取数）就丢弃回包；写请求（注册）与读请求（业务域 / 查重）都经 draft.track 计入「在跑的回调处理」（ModelPage.draft.whenSettled 等它们落定），
//   本脚本自己记跟踪记录（ModelPage.newPage.traceLog：{ op, method, url, seq, done }）；DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const CHECK_MS = 400;   // 表名停顿多久之后查重
  const REGISTER_URL = '/api/models';
  const DOMAINS_URL = '/api/domains';
  const centerPath = 'Model_Center.html?return=1';
  const LAYERS = Object.freeze([
    Object.freeze({ key: 'ODS', name: '贴源层', desc: '与源表结构一致，一行一条源记录。', enabled: true }),
    Object.freeze({ key: 'DWD', name: '明细层', desc: '按业务过程整理的明细宽表。', enabled: true }),
    Object.freeze({ key: 'DIM', name: '维度层', desc: '客户、组织这类维度，可保留历史。', enabled: true }),
    Object.freeze({ key: 'ADS', name: '应用层', desc: '面向应用的汇总结果表。', enabled: false }),   // 灰显的卡片只留这一句说明 + 「这类模型的注册在后续提供」（TEXT.notYet）；原来的「暂不支持在平台配置与验收」与它自相矛盾，去掉
  ]);
  const LAYER_CLASS = Object.freeze({ DWD: 'mp-lyr mp-lyr-dwd', DIM: 'mp-lyr mp-lyr-dim', ODS: 'mp-lyr mp-lyr-ods', ADS: 'mp-lyr mp-lyr-ads' });
  const STRATEGIES = Object.freeze([
    Object.freeze({ value: 'FULL_OVERWRITE', suffix: 'df', name: '每日全量覆盖', label: '每日全量覆盖（_df）' }),
    Object.freeze({ value: 'INCREMENTAL_APPEND', suffix: 'di', name: '增量追加', label: '增量追加（_di）' }),
    Object.freeze({ value: 'PARTITION_OVERWRITE', suffix: 'dp', name: '分区覆盖', label: '分区覆盖（_dp）' }),
  ]);
  const SCD_OPTIONS = Object.freeze([
    Object.freeze({ value: 'SCD1', label: '只保留最新（SCD1）' }),
    Object.freeze({ value: 'SCD2', label: '保留全部历史（SCD2）' }),
    Object.freeze({ value: 'HYBRID', label: '按字段混合（HYBRID）' }),
  ]);
  const SYNC_OPTIONS = Object.freeze([   // ODS 的同步方式（#121 C4e）：生产里的 ODS 只有这两种；update_cycle 就是它的值，表名后缀也是它
    Object.freeze({ value: 'df', label: '每日全量（df）' }),
    Object.freeze({ value: 'di', label: '每日增量（di）' }),
  ]);
  const DEFAULT_SYNC = 'df';
  const SYSTEMS_URL = '/api/source-systems';
  const DEFAULT_STRATEGY = 'FULL_OVERWRITE';
  const DEFAULT_SCD = 'SCD2';   // 旧页 genScdType 的默认选中项
  const TEXT = Object.freeze({
    pickTitle: '这张表属于哪一层',
    notYet: '这类模型的注册在后续提供',
    lead: '先选分层并注册，再逐步配置。注册后表名与分层不能修改。',
    entityNote: '实体名只收小写字母、数字和下划线（大写会转成小写，其他字符已去掉）。',
    exists: '该表名已存在',
    free: '表名可用',
    checking: '正在核对表名…',
    emptyName: '表名是空的，注册会被服务端拒绝。',
    placeholderName: '还没有填实体名，表名里的 xxx 只是占位。',
    needEntity: '请先填写实体名，表名注册后不能修改',
    regenNote: '已按新分层重新生成表名',
    registered: '已注册，模型进入『规划中』。首次保存版本后变为『开发中』。',
    goStep2: '前往该模型第 2 步',
    registeredBtn: '已注册',
    registering: '正在注册…',
    authLost: '登录已失效，请重新登录',
    network: '没能确认是否注册成功。请先到模型中心搜索这个表名核对；你填的内容还在页面上。',
    badBody: '没能确认注册结果（服务端回包的格式不对）。请先到模型中心搜索这个表名核对；你填的内容还在页面上。',
    cancelAsk: '放弃已填的内容并返回模型中心？',
    domainsLoading: '正在读取业务域…',
    domainsFail: '没能读取业务域列表，可以先不选业务域。',
    domainsAuth: '登录状态失效，重新登录后点重试',
    pkText: '选好主表后回来设置',
    pkWhyDwd: '注册后在第 2 步选主表，字段加载出来才能选主键。',
    pkTextDim: '注册后在第 1 步设置业务标识与版本键',
    grainDimText: '注册后在第 1 步「编辑信息」里填',
    modeNote: '改为登记实现请联系管理员经接口处理',
    after: '注册后会发生什么：模型进入「规划中」；表名与分层锁定；本页进入第 2 步。首次保存版本后状态变为「开发中」。',
    afterOds: '注册后会发生什么：模型进入「规划中」；表名、分层、源系统与源表锁定；本页进入第 1 步「来源登记」，在那里获取源表结构。首次保存版本后状态变为「开发中」。',
    goStep1: '前往该模型第 1 步',
    sourceHelp: '接受的写法：表名 或 schema.表名（MySQL 源是 库名.表名）。',
    srcEmpty: '请填写源表名',
    srcForbidden: '源表名不能含引号、反引号、分号、方括号、连续两个减号或控制字符',
    srcSegments: '源表名最多两段（schema.表名）',
    srcSegEmpty: '源表名的每一段都不能是空的',
    srcLong: '源表名的每一段最多 128 个字符',
    needSystem: '请先选择源系统',
    systemsLoading: '正在读取源系统…',
    systemsFail: '没能读取源系统列表，请重试。',
    systemsAuth: '登录状态失效，重新登录后点重试',
    systemsNotReady: '源系统列表还没读到，不能注册',
    entityFollowNote: '默认取源表名的最后一段（转小写）；手改之后不再跟着源表名变。',
  });

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const core = () => NS.core;
  const draft = () => NS.draft;
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  function append(parent) { for (let i = 1; i < arguments.length; i++) { if (arguments[i]) parent.appendChild(arguments[i]); } return parent; }
  function btn(cls, text, onClick, name) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (name) mark(b, name);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  /** 可改的控件打上 data-lock：注册在途时统一禁用。 */
  const lock = (node) => { node.setAttribute('data-lock', '1'); return node; };
  function labelRow(label, valueNode, note) {
    const row = el('div', 'mp-gr-row');
    row.appendChild(el('div', 'mp-gr-lab', label));
    const val = el('div', 'mp-gr-val');
    val.appendChild(valueNode);
    if (note) val.appendChild(el('span', 'mp-gr-note', note));
    row.appendChild(val);
    return row;
  }
  const strategyOf = (value) => STRATEGIES.find((s) => s.value === value) || STRATEGIES[0];
  const layerInfo = (key) => LAYERS.find((l) => l.key === key) || null;
  const cleanEntity = (raw) => String(raw).toLowerCase().replace(/[^a-z0-9_]/g, '');   // 旧页 generateName：先转小写，再去掉 [a-z0-9_] 以外的字符
  function currentUserName() {
    try {
      const u = JSON.parse(localStorage.getItem('user') || '{}');
      return u && typeof u.display_name === 'string' ? u.display_name : '';
    } catch (e) { return ''; }
  }

  // ---------------------------------------------------------------- 状态
  // ModelPage.state.newForm（核心脚本的 clearState 之后由本脚本登记的清理函数置空）：
  //   { gen, layer, prevLayer, domain, entity, entityDropped, strategy, scd, name, nameEdited, relayerNote, desc, grain, owner, ownerInit, busy, registeredId, notice, confirmCancel, check, domains, sourceSystem, sourceTable, cycle, entityEdited, systems }
//   · ODS 专有（#121 C4e）：sourceSystem（源系统代码）/ sourceTable / cycle（同步方式 df | di）/ entityEdited（实体名手改过，之后不再跟着源表名走）/ systems = { state: idle | loading | ok | error | auth, list }（选了 ODS 才读源系统）；
  //   · layer = 'DWD' | 'DIM' | null（没选）；prevLayer = 上一次选定的分层（切到不同分层时按新分层重新生成表名）；domain = 业务域编码；entity = 已清洗的实体名；entityDropped = 最近一次输入里有字符被去掉（页内说明用）；
  //   · name = 表名输入框里现在的文字，nameEdited = 用户手改过（改过就不再随上面几项自动变，直到「恢复自动生成」或切到不同分层）；relayerNote = 切分层时丢掉了手改的表名（页内说明用）；
  //   · check = { name, state: idle | checking | exists | free | unknown, text }：查重的结果只对 check.name 这个表名有效；domains = { state: loading | ok | error | auth, list }；
  //   · notice = { kind: 'err' | 'hint' | 'ok', text, href? }（err = 注册失败的原文；hint = 前端提示，表单一改就收起；ok = 已注册但地址没能切换时的「已注册 + 前往链接」）；confirmCancel = 「取消」的页内二次确认是否展开；
  //   · registeredId = 已经注册成功的模型编号（地址切换失败时留在本页：控件锁住、不再算有未保存的输入）。
  let ui = null;   // { root }：当前这块页面的根节点（clearState 时清掉）
  let checkTimer = null;
  let checkToken = 0;
  const form = () => (NS.state ? NS.state.newForm || null : null);
  const alive = (gen, f) => core().currentGen() === gen && !!NS.state && NS.state.newForm === f;
  function newForm() {
    const owner = currentUserName();
    return { gen: core().currentGen(), layer: null, prevLayer: null, domain: '', entity: '', entityDropped: false, strategy: DEFAULT_STRATEGY, scd: DEFAULT_SCD, name: '', nameEdited: false, relayerNote: false, desc: '', grain: '', owner, ownerInit: owner, busy: false, registeredId: null, notice: null, confirmCancel: false, check: { name: '', state: 'idle', text: '' }, domains: { state: 'loading', list: [] },
      sourceSystem: '', sourceTable: '', cycle: DEFAULT_SYNC, entityEdited: false, systems: { state: 'idle', list: [] } };
  }
  /** 表单里有没有任何输入（选分层本身不算）：离开提醒与「取消」的二次确认都读它。ODS 专有的三项（源系统、源表名、同步方式不是默认）也算；换到别的分层时这三项已被清掉。 */
  function anyInput(f) {
    return !!f && !f.registeredId && (f.domain !== '' || f.entity !== '' || f.nameEdited || f.desc !== '' || f.grain !== '' || f.owner !== f.ownerInit || f.strategy !== DEFAULT_STRATEGY || f.sourceSystem !== '' || f.sourceTable !== '' || f.cycle !== DEFAULT_SYNC || f.scd !== DEFAULT_SCD);
  }
  /** 离开提醒的判定：只依据 ModelPage.state.newForm（clearState 之后表单为空，自然为假）。 */
  const isDirty = () => anyInput(NS.state ? NS.state.newForm : null);
  function onBeforeUnload(ev) {
    if (!isDirty()) return;
    ev.preventDefault(); ev.returnValue = '';   // 两句都写（旧浏览器认 returnValue，新浏览器认 preventDefault，核心脚本的 onBeforeUnload 同写法）
  }
  /** 按当前表单状态挂 / 摘 beforeunload 监听（表单变了、重画了、清掉了都要过一遍；同一个函数引用，重复挂不会叠加）。 */
  function refreshLeaveGuard() {
    window.removeEventListener('beforeunload', onBeforeUnload);
    if (isDirty()) window.addEventListener('beforeunload', onBeforeUnload);
  }

  // ---------------------------------------------------------------- 表名
  /**
   * 实体名里是否已经带着业务域这一段：业务域编码作为完整的一段出现在实体名里（前后都是下划线或实体名的两端），位置不限。
   * 出处：旧页面（已删除；见本次切换提交之前的版本，如 ef762254）里 generateName 的 Smart Deduplication V2 用 `object.includes(domain)`——任意位置的子串，业务域 hr + 实体名 three 会被误判成「已包含」（codex 107A MED）；
   * 本页与旧页一致（位置不限，旧页注释里的例子：域 contract + 实体名 biz_contract 仍不重复拼业务域），只是加了下划线边界（主会话 Q108）：ord 对 order / ordx 不算已包含，对 ord / ord_x / x_ord / biz_ord_x 算。预览与提交共用 nameParts，只有这一处判断。
   */
  const hasDomainSegment = (entity, domain) => domain !== '' && ('_' + entity + '_').includes('_' + domain + '_');
  /** 表名的各段：业务域已被实体名包含时不重复；没填实体名用占位 xxx；只有 DWD 带更新周期后缀。 */
  function nameParts(f) {
    if (f.layer === 'ODS') return { layer: 'ods', domain: '', domainDup: false, entity: f.entity || 'xxx', suffix: f.cycle };   // ODS（#121 C4e）：ods_<实体名>_<同步方式>，不带业务域段
    const dup = hasDomainSegment(f.entity, f.domain);
    return { layer: f.layer.toLowerCase(), domain: f.domain && !dup ? f.domain : '', domainDup: dup, entity: f.entity || 'xxx', suffix: f.layer === 'DWD' ? strategyOf(f.strategy).suffix : '' };
  }
  /**
   * 源表名的提示性检查（规则照服务端 validateSourceTable，server.js:197–209；服务端才是权威，这里只提示、不放行也不替服务端拒绝别的）：返回空串（合规）或一句原因。
   * 首尾空白去掉后：不能为空；不含单引号 / 双引号 / 反引号 / 分号 / 方括号 / 连续两个减号 / 控制字符；最多两段（schema.表名，MySQL 源是 库名.表名），每段 1–128 个字符。
   */
  const SRC_FORBIDDEN = /['"`;\[\]]|--|[\x00-\x1F]/;
  function sourceTableProblem(raw) {
    const t = String(raw).trim();
    if (t === '') return TEXT.srcEmpty;
    if (SRC_FORBIDDEN.test(t)) return TEXT.srcForbidden;
    const parts = t.split('.');
    if (parts.length > 2) return TEXT.srcSegments;
    if (parts.some((p) => p === '')) return TEXT.srcSegEmpty;
    if (parts.some((p) => p.length > 128)) return TEXT.srcLong;
    return '';
  }
  /** 实体名默认值：源表名最后一段，转小写，只留 [a-z0-9_]（cleanEntity）。 */
  const entityFromSource = (raw) => { const t = String(raw).trim(); return cleanEntity(t.slice(t.lastIndexOf('.') + 1)); };
  const autoName = (f) => { const p = nameParts(f); return [p.layer, p.domain, p.entity, p.suffix].filter(Boolean).join('_'); };
  /** 占位名：表名由页面自动生成、而实体名还是空的（名字里的 xxx 是页面填的占位）。手改的名字、实体名本身带 xxx（如 xxx_archive）都不算。注册拦截、查重、提示共用这一个判断。 */
  const isPlaceholder = (f) => !f.nameEdited && f.entity === '';
  const checkable = (f, name) => name !== '' && !isPlaceholder(f);
  const domainNameOf = (f) => { const d = f.domains.list.find((x) => x.code === f.domain); return d ? d.name : ''; };

  // ---------------------------------------------------------------- 请求与跟踪
  const TRACE_KEEP = 200;
  let traceSeq = 0;
  const trace = [];
  const newEntry = (op) => ({ op, method: null, url: null, seq: -1, done: false });
  function traceBegin(entry, method, url) {
    entry.method = method; entry.url = url; entry.seq = traceSeq++;
    trace.push(entry);
    if (trace.length > TRACE_KEEP) trace.splice(0, trace.length - TRACE_KEEP);
  }
  /** 跑一个被跟踪的异步处理：fn(entry) 里通过守卫之后调 traceBegin(entry, …)；计入 ModelPage.draft 的「在跑的回调处理」，ModelPage.draft.whenSettled 等它落定。 */
  function runTracked(op, fn) {
    const entry = newEntry(op);
    let release;
    const hold = new Promise((r) => { release = r; });
    const tracked = draft().track(hold, entry);   // 先递增再调用处理函数（draft.js 的 runTracked 同口径）：处理函数的同步前缀里调 whenSettled 也看得到这次处理
    let p;
    try { p = fn(entry); } catch (e) { p = Promise.reject(e); }
    Promise.resolve(p).then(release, (e) => { console.error('[model-page] 新建页处理出错', e); release(); });
    return tracked;
  }
  const traceLog = () => trace.map((e) => ({ op: e.op, method: e.method, url: e.url, seq: e.seq, done: e.done }));
  /** 发请求并分类结果：{ unauthorized } / { ok, status, json, bad } / { networkError }。 */
  async function request(method, url, bodyObj) {
    try {
      const res = await authFetch(url, method === 'GET' ? {} : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyObj) });
      if (res === null) return { unauthorized: true };
      let json = null, bad = false;
      try { json = await res.json(); } catch (e) { bad = true; }
      return { ok: res.ok, status: res.status, json, bad };
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  const errText = (res, fallback) => (isObj(res.json) && typeof res.json.error === 'string' && res.json.error.trim() ? res.json.error : fallback + '（' + (res.status || '无响应') + '）');

  // ---------------------------------------------------------------- 业务域（旧页 loadDomains：只取启用的，选项「名称 (编码)」）
  function startDomains() {
    const f = form();
    if (!f) return;
    const gen = core().currentGen();
    f.domains = { state: 'loading', list: [] };
    refreshDomains();
    runTracked('domains', async (entry) => {
      traceBegin(entry, 'GET', DOMAINS_URL);
      const res = await request('GET', DOMAINS_URL);
      if (!alive(gen, f)) return;   // 业务域回包：页面已清理 / 重新取数（表单已不是发起时的那份）就丢弃——回调里的 nameInputsChanged 会动「当前」表单
      if (res.unauthorized) f.domains = { state: 'auth', list: [] };
      else if (res.ok && Array.isArray(res.json) && res.json.every((d) => isObj(d) && typeof d.code === 'string' && d.code !== '' && typeof d.name === 'string')) {
        f.domains = { state: 'ok', list: res.json.filter((d) => d.status !== 'deprecated').map((d) => ({ code: d.code, name: d.name })) };
      } else f.domains = { state: 'error', list: [] };
      if (f.domains.state === 'ok' && f.domain !== '' && !f.domains.list.some((d) => d.code === f.domain)) { f.domain = ''; nameInputsChanged(); }   // 防御分支：界面上走不到（读取失败 / 读取中时下拉里只有「(无)」，选不出业务域），用例靠直接写 ModelPage.state.newForm.domain 造前置。选中的业务域不在读到的列表里：清掉并重算表名（下拉里选不中它，留着会生成带这个域的表名）
      refreshDomains();
      refreshUi();
    });
  }

  // ---------------------------------------------------------------- 源系统（ODS，#121 C4e：GET /api/source-systems，选项「代码 - 名称」，值是代码）
  function startSystems() {
    const f = form();
    if (!f) return;
    const gen = core().currentGen();
    f.systems = { state: 'loading', list: [] };
    refreshSystems();
    runTracked('systems', async (entry) => {
      traceBegin(entry, 'GET', SYSTEMS_URL);
      const res = await request('GET', SYSTEMS_URL);
      if (!alive(gen, f)) return;   // 页面已清理 / 重新取数：回包作废
      if (res.unauthorized) f.systems = { state: 'auth', list: [] };
      else if (res.ok && Array.isArray(res.json) && res.json.every((s) => isObj(s) && typeof s.code === 'string' && s.code.trim() !== '')) {
        f.systems = { state: 'ok', list: res.json.map((s) => ({ code: s.code, name: typeof s.name === 'string' ? s.name : '' })) };
      } else f.systems = { state: 'error', list: [] };
      if (f.systems.state === 'ok' && f.sourceSystem !== '' && !f.systems.list.some((s) => s.code === f.sourceSystem)) f.sourceSystem = '';   // 选中的源系统不在读到的列表里：清掉（下拉里选不中它）
      refreshSystems();
      refreshUi();
    });
  }

  // ---------------------------------------------------------------- 查重
  function onNameChanged() {
    const f = form();
    if (!f) return;
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    checkToken += 1;   // 表名变了：在途的查重结果不再适用
    f.check = { name: '', state: 'idle', text: '' };
    refreshCheck();
    if (checkable(f, f.name.trim())) checkTimer = setTimeout(() => { checkTimer = null; startCheck(); }, CHECK_MS);
  }
  function onNameBlur() {
    const f = form();
    if (!f) return;
    const name = f.name.trim();
    if (!checkable(f, name)) return;
    if (f.check.name === name && ['checking', 'exists', 'free'].includes(f.check.state)) return;   // 这个表名已经查过（或正在查）；上次没读到结果（unknown）的，失焦再查一次
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    startCheck();
  }
  function startCheck() {
    const f = form();
    if (!f) return;
    const name = f.name.trim();
    if (!checkable(f, name)) return;
    const gen = core().currentGen();
    const token = ++checkToken;
    f.check = { name, state: 'checking', text: TEXT.checking };
    refreshCheck();
    const url = '/api/models/check?name=' + encodeURIComponent(name);
    runTracked('check', async (entry) => {
      traceBegin(entry, 'GET', url);
      const res = await request('GET', url);
      if (!alive(gen, f) || token !== checkToken) return;   // 页面已清理（clearState / 重新取数）/ 表名变过或又发起了新的一次查重（token 每次表名变化与每次发起都加一）：这次的结果作废
      if (res.unauthorized) f.check = { name, state: 'unknown', text: '' };
      else if (res.ok && isObj(res.json) && typeof res.json.exists === 'boolean') {
        if (!res.json.exists) f.check = { name, state: 'free', text: TEXT.free };
        else if (res.json.reason === 'HELD') f.check = { name, state: 'exists', text: TEXT.exists + '：它是主表' + (isObj(res.json.held_by) && typeof res.json.held_by.table_name === 'string' ? ' ' + res.json.held_by.table_name + ' ' : '') + '已删除的变更追踪表，被保留着' };
        else if (res.json.reason === 'AMBIGUOUS') f.check = { name, state: 'exists', text: TEXT.exists + '：库里有只差大小写的同名记录' };
        else f.check = { name, state: 'exists', text: TEXT.exists };
      } else f.check = { name, state: 'unknown', text: '' };   // 读不到结果：不提示（注册时服务端照样会核对）
      refreshCheck();
    });
  }

  // ---------------------------------------------------------------- 改表单
  /** 表名由上面几项决定的部分变了：没手改过就重新生成并写进输入框。 */
  function nameInputsChanged() {
    const f = form();
    if (!f || !f.layer) return;
    if (!f.nameEdited) {
      f.name = autoName(f);
      const input = q('nw-name');
      if (input) input.value = f.name;
      onNameChanged();
    }
    touched();
  }
  /** 表单变了之后的统一收尾：收起「取消」的确认、刷新页面上依赖表单的部分、刷新离开提醒。 */
  function touched() {
    const f = form();
    if (!f) return;
    f.confirmCancel = false;
    if (f.notice && f.notice.kind === 'hint') f.notice = null;   // 前端提示（如「请先填写实体名」）表单一改就收起；服务端的失败原文留着
    refreshUi();
    refreshLeaveGuard();
  }
  function pickLayer(key) {
    const f = form();
    if (!f || f.busy) return;
    const info = layerInfo(key);
    if (!info || !info.enabled) return;
    // 切到不同的分层：手改的表名带着上一层的前缀，不能沿用（注册后表名与分层都锁定）——丢掉手改、按新分层重新生成，并在页内说一句；同一分层（重选又选回来）保留手改值
    if (f.prevLayer !== null && f.prevLayer !== key && f.nameEdited) { f.nameEdited = false; f.relayerNote = true; }
    // 离开 ODS：ODS 专有的输入（源系统、源表名、同步方式）清掉，不带进别的分层的请求体，换回 ODS 要重新填；实体名没手改过时它是跟着源表名来的，一并清掉
    if (f.prevLayer === 'ODS' && key !== 'ODS') {
      f.sourceSystem = ''; f.sourceTable = ''; f.cycle = DEFAULT_SYNC;
      if (!f.entityEdited) { f.entity = ''; f.entityDropped = false; }   // 只有这个分支清掉实体名（它本来就是跟着源表名来的，entityEdited 此刻本就为假）；手改过的实体名保留，「手改过」的标记也跟着保留，换回 ODS 后不会被源表名覆盖
    }
    f.prevLayer = key;
    f.layer = key;
    f.notice = null;
    if (!f.nameEdited) f.name = autoName(f);
    onNameChanged();
    paint();
    if (key === 'ODS' && f.systems.state === 'idle') startSystems();
    const first = q(key === 'ODS' ? 'nw-system' : 'nw-domain');
    if (first) first.focus();
  }
  function relayer() {
    const f = form();
    if (!f || f.busy) return;
    const was = f.layer;
    f.layer = null;
    f.notice = null;
    f.confirmCancel = false;
    paint();
    const b = was ? q('nw-layer:' + was) : null;
    if (b) b.focus();
  }

  // ---------------------------------------------------------------- 注册
  function buildBody(f) {
    const grain = f.grain.trim();
    const dimConfig = f.layer === 'DWD'
      ? { dwdConfig: { ...(grain ? { dataGranularity: grain } : {}), updateStrategy: f.strategy } }
      : { scdConfig: { scdType: f.scd } };
    const cycle = f.layer === 'DWD' ? strategyOf(f.strategy).suffix : (f.scd === 'SCD1' ? 'df' : 'di');   // 与服务端 deriveUpdateCycle 一致（DIM：SCD1 → df，其余 → di；DWD 按更新策略）；ODS 的更新周期是同步方式（下面直接取 f.cycle）
    // ODS（#121 C4e）：恰好九个键，来源两项代替 dim_config；不带 dim_config 与 ods_config（注册接口不收 ods_config，配置在第 1 步获取源表结构后随「保存版本」写入）
    return { table_name: f.name.trim(), layer: f.layer.toLowerCase(), domain: f.domain || null, table_comment: f.desc.trim() || null, tech_owner: f.owner.trim() || null, update_cycle: f.layer === 'ODS' ? f.cycle : cycle, config_mode: 'standard', ...(f.layer === 'ODS' ? { source_system: f.sourceSystem, source_table: f.sourceTable.trim() } : { dim_config: dimConfig }) };
  }
  function submit() { return runTracked('register', doRegister); }
  async function doRegister(entry) {
    const f = form();
    if (!f || f.busy || !f.layer || f.registeredId) return;
    // ODS 的前端提示性拦截（#121 C4e）：源系统没读到 / 没选、源表名不合规（含空）→ 页内提示、不发请求；规则只是提示，服务端才是权威
    if (f.layer === 'ODS') {
      const problem = f.systems.state !== 'ok' ? TEXT.systemsNotReady : (f.sourceSystem === '' ? TEXT.needSystem : sourceTableProblem(f.sourceTable));
      if (problem) {
        f.notice = { kind: 'hint', text: problem }; f.confirmCancel = false;
        refreshUi();
        const target = q(f.systems.state === 'ok' && f.sourceSystem !== '' ? 'nw-source-table' : 'nw-system');
        if (target) target.focus();
        return;
      }
    }
    // 占位名拦截（Q107①，主会话裁定）：表名由页面生成、实体名还是空的——注册后表名不能改，先让用户填实体名；不发请求。只拦这一种：手改的名字、实体名带 xxx 的名字都照常注册（服务端是权威）
    if (isPlaceholder(f)) {
      f.notice = { kind: 'hint', text: TEXT.needEntity }; f.confirmCancel = false;
      refreshUi();
      const ent = q('nw-entity');
      if (ent) ent.focus();
      return;
    }
    const gen = core().currentGen();
    f.busy = true; f.notice = null; f.confirmCancel = false;
    traceBegin(entry, 'POST', REGISTER_URL);
    refreshUi();
    const res = await request('POST', REGISTER_URL, buildBody(f));
    if (!alive(gen, f)) return;   // 第一个 await 之后：页面已清理 / 重新取数，回包作废
    f.busy = false;
    if (res.unauthorized) f.notice = { kind: 'err', text: TEXT.authLost };   // 401：authFetch 已登出；表单还在页面上时按钮恢复、给一句说明
    else if (res.networkError) f.notice = { kind: 'err', text: TEXT.network };
    else if (res.ok) {
      const id = !res.bad && isObj(res.json) && typeof res.json.id === 'number' ? core().positiveId(res.json.id) : null;
      if (id !== null) { await registered(id, f); return; }
      f.notice = { kind: 'err', text: TEXT.badBody };
    } else f.notice = { kind: 'err', text: errText(res, '注册失败') };   // 400 / 403 / 409 / 5xx：服务端给的原因原样显示（没有 error 字段时写状态码），表单保留
    refreshUi();
    refreshLeaveGuard();
    const b = q('nw-register');
    if (b && (!document.activeElement || document.activeElement === document.body)) b.focus();
  }
  /**
   * 注册成功（模型已经落库）：先记下「已注册」（控件锁住、不再算有未保存的输入）；地址改成 ?id=<新>&mode=dev&step=sources（replaceState，不增加历史），再重新取数进入第 2 步（clearState 同时清掉新建表单与离开提醒）。
   *   · 地址切换抛错：留在本页，显示「已注册」与「前往该模型第 2 步」的链接，不让用户把跳转失败当成注册失败；
   *   · 「已注册」提示交给草稿模块的提示寄存（draft.rememberNotice，按模型编号 + 取数代次匹配，第 2 步的保存条创建草稿时取走，不额外重画）；
   *   · 重新取数没有走到草稿（取数失败、只有查看权限降为查看视角）：提示放到页头（没有页头就放页面最上面），不静默丢失。
   */
  async function registered(id, f) {
    const c = core();
    f.registeredId = id; f.busy = true;
    refreshLeaveGuard();
    const next = c.setQueryParam(c.setQueryParam(c.setQueryParam(location.search, 'id', String(id)), 'mode', 'dev'), 'step', f.layer === 'ODS' ? 'source' : 'sources');   // ODS 落在第 1 步「来源登记」（step=source），DWD / DIM 落在第 2 步
    try { history.replaceState(history.state, '', location.pathname + next + location.hash); } catch (e) {
      f.notice = { kind: 'ok', text: TEXT.registered, href: next };
      refreshUi();
      return;
    }
    const re = newEntry('reload');
    traceBegin(re, 'GET', '/api/models/' + id);
    const pending = NS.shell.reload();   // 同步走到 fetchPage（代次已加 1）才返回：此刻登记提示，匹配的就是这次取数的代次
    draft().rememberNotice(id, 'ok', TEXT.registered);
    const regGen = c.currentGen();   // 这次重新取数的代次：等待期间页面又被清理 / 重新取数（代次变了），页头已经不是这次的页面，不再往里插提示
    try { await draft().track(pending, re); } catch (e) { console.error('[model-page] 注册后重新取数出错', e); }
    const d = NS.state ? NS.state.draft : null;
    if (c.currentGen() === regGen && !(d && d.modelId === id && d.notice && d.notice.text === TEXT.registered)) showLooseNote(next, f.layer);
  }
  /** 已注册的提示放到页头（取数失败 / 降为查看视角时第 2 步没有保存条）：带「前往该模型第 2 步」链接。 */
  function showLooseNote(href, layer) {
    const root = document.querySelector('[data-mp="root"]');
    if (!root) return;
    const box = mark(el('div', 'mp-nw-notice'), 'nw-registered');
    box.setAttribute('role', 'status');
    append(box, el('span', '', TEXT.registered + ' '), linkTo(href, layer));
    const hd = root.querySelector('[data-mp="header"]');
    if (hd) hd.appendChild(box); else root.insertBefore(box, root.firstChild);
  }
  function linkTo(href, layer) {
    const a = el('a', '', layer === 'ODS' ? TEXT.goStep1 : TEXT.goStep2);
    a.href = href;
    return a;
  }

  // ---------------------------------------------------------------- 取消
  function goCenter() { location.href = centerPath; }
  function askCancel() {
    const f = form();
    if (f && f.registeredId) { goCenter(); return; }   // 已注册但地址没能切换（留在本页）：模型已落库、没有未保存的输入（anyInput 为假），busy 只是锁着控件——页头链接直接走，不能点了没反应
    if (!f || f.busy) return;   // 在途：「取消」与页头「模型中心」链接都不让走（已发出的请求可能落库，成功跳转与结果提示会随页面离开而丢）
    if (!anyInput(f)) { goCenter(); return; }
    f.confirmCancel = true;
    refreshUi();
  }
  function keepFilling() {
    const f = form();
    if (!f) return;
    f.confirmCancel = false;
    refreshUi();
  }
  function onCenterClick(ev) {
    if (ev.defaultPrevented || ev.button !== 0 || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
    ev.preventDefault(); askCancel();   // 在途时 askCancel 直接返回（什么都不发生）；没有输入直接跳；有输入页内确认
  }
  /** 放弃已填的内容：先清掉表单（离开提醒随之为假，否则跳转会被 beforeunload 拦下），再跳转。 */
  function discardAndLeave() {
    const f = form();
    if (!f || f.busy || !f.confirmCancel) return;
    NS.state.newForm = null;
    refreshLeaveGuard();
    goCenter();
  }

  // ---------------------------------------------------------------- 页面
  const q = (name) => (ui && ui.root ? ui.root.querySelector('[data-mp="' + name + '"]') : null);
  function stepsBar(layer) {
    const bar = mark(el('div', 'mp-steps'), 'steps');
    (layer === 'ODS' ? core().STEPS.ods : core().STEPS.standard).forEach((s, i) => {   // ODS 的步骤条是它自己的五步（来源登记 / 字段对照 / 同步设置 / 检查与保存 / 验收上线）
      const b = btn(i === 0 ? 'mp-st mp-on' : 'mp-st', '', null, 'step:' + s.key);
      b.setAttribute('data-key', 'step:' + s.key);
      b.setAttribute('aria-current', i === 0 ? 'step' : 'false');
      if (i > 0) b.disabled = true;   // 注册之前第 2–6 步不能点
      const icon = el('span', 'mp-ico');
      icon.setAttribute('aria-hidden', 'true');
      append(b, icon, document.createTextNode((i + 1) + ' ' + s.label));
      bar.appendChild(b);
    });
    return bar;
  }
  function header(f) {
    const hd = mark(el('div', 'mp-hd'), 'header');
    const crumb = el('div', 'mp-crumb');
    const center = mark(el('a', '', '模型中心'), 'nw-center-link');
    center.href = centerPath;
    center.addEventListener('click', onCenterClick);   // 同页的普通点击也走「取消」的页内确认；在途时不让走（修饰键 / 中键仍是浏览器默认的新开标签）
    append(crumb, center, document.createTextNode(' / 新建模型'));
    const l1 = el('div', 'mp-l1');
    const title = mark(el('h1', 'mp-title', '新建模型'), 'title');
    append(l1, title);
    if (f.layer) {
      l1.appendChild(mark(el('span', LAYER_CLASS[f.layer] || 'mp-lyr mp-lyr-other', f.layer), 'layer'));
      l1.appendChild(lock(btn('mp-link', '重选分层', relayer, 'nw-relayer')));
    }
    append(hd, crumb, l1, mark(el('div', 'mp-l2', TEXT.lead), 'nw-lead'), el('div', 'mp-pad'));
    return hd;
  }
  function footnav(f) {
    const nav = el('div', 'mp-footnav');
    const left = el('span', 'mp-nw-foot');
    left.appendChild(lock(btn('mp-btn', '取消，返回模型中心', askCancel, 'nw-cancel')));
    const ask = mark(el('span', 'mp-nw-ask'), 'nw-cancel-ask');
    ask.setAttribute('role', 'alert');
    ask.hidden = true;
    append(ask, el('span', 'mp-notice-text', TEXT.cancelAsk), lock(btn('mp-btn', '放弃并返回', discardAndLeave, 'nw-cancel-confirm')), lock(btn('mp-btn', '继续填写', keepFilling, 'nw-cancel-keep')));
    left.appendChild(ask);
    const right = el('span', '');
    if (f.layer) right.appendChild(lock(btn('mp-btn mp-btn-pri', '注册并继续', submit, 'nw-register')));
    return append(nav, left, right);
  }
  function pickPanel() {
    const panel = mark(el('div', 'mp-panel'), 'nw-pick');
    panel.appendChild(el('h3', 'mp-panel-title', TEXT.pickTitle));
    const grid = el('div', 'mp-nw-pick');
    for (const l of LAYERS) {
      const b = btn('mp-nw-opt', '', () => pickLayer(l.key), 'nw-layer:' + l.key);
      const h = el('span', 'mp-nw-opt-h');
      append(h, el('span', LAYER_CLASS[l.key], l.key), document.createTextNode(l.name));
      append(b, h, el('span', 'mp-nw-opt-d', l.desc));
      if (!l.enabled) {
        b.disabled = true;
        append(b, mark(el('span', 'mp-nw-opt-n', TEXT.notYet), 'nw-layer-note:' + l.key));
      } else lock(b);
      grid.appendChild(b);
    }
    panel.appendChild(grid);
    return panel;
  }
  function radios(name, options, current, onPick) {
    const group = mark(el('div', 'mp-gr-radios'), name);
    group.setAttribute('role', 'radiogroup');
    for (const o of options) {
      const lab = el('label', 'mp-gr-radio');
      const r = lock(el('input'));
      r.type = 'radio'; r.name = 'mp-nw-' + name; r.value = o.value; r.checked = o.value === current;
      mark(r, name + ':' + o.value);
      r.addEventListener('change', () => { if (r.checked) onPick(o.value); });
      append(lab, r, el('span', '', o.label));
      group.appendChild(lab);
    }
    return group;
  }
  function textInput(name, label, value, onInput, extraCls) {
    const input = lock(el('input', 'mp-gr-input' + (extraCls ? ' ' + extraCls : '')));
    input.type = 'text';
    input.value = value;
    input.setAttribute('aria-label', label);
    mark(input, name);
    input.addEventListener('input', () => onInput(input));
    return input;
  }
  function namingPanel(f) {
    const panel = el('div', 'mp-panel');
    panel.appendChild(el('h3', 'mp-panel-title', '命名'));
    // 业务域
    const dom = lock(el('select', 'mp-gr-select'));
    mark(dom, 'nw-domain');
    dom.setAttribute('aria-label', '业务域');
    dom.addEventListener('change', () => { const x = form(); if (!x) return; x.domain = dom.value; nameInputsChanged(); });
    const domBox = el('div', 'mp-nw-col');
    append(domBox, dom, mark(el('span', 'mp-gr-hint'), 'nw-domains-state'));
    panel.appendChild(labelRow('业务域', domBox, f.layer === 'ODS' ? 'ODS 的表名不带业务域，这里只记录这张表属于哪个域。' : '表名的第二段。'));
    // 实体名
    const entBox = el('div', 'mp-nw-col');
    const ent = textInput('nw-entity', '实体名', f.entity, (input) => {
      const x = form();
      if (!x) return;
      const raw = input.value;
      const clean = cleanEntity(raw);
      x.entityDropped = clean !== raw;
      if (clean !== raw) input.value = clean;   // 不收的字符直接去掉，并在页内说明
      x.entity = clean;
      x.entityEdited = clean !== '';   // ODS：手改过就不再跟着源表名变；清空表示回到「跟随」（下一次改源表名时重新取）
      nameInputsChanged();
    }, 'mp-mono');
    ent.placeholder = 'payment_plan';
    ent.autocomplete = 'off';
    append(entBox, ent, mark(el('span', 'mp-gr-hint', TEXT.entityNote), 'nw-entity-note'));
    if (f.layer === 'ODS') entBox.appendChild(mark(el('span', 'mp-gr-hint', TEXT.entityFollowNote), 'nw-entity-follow'));
    panel.appendChild(labelRow('实体名（英文）', entBox, '小写字母、数字、下划线。'));
    // 更新策略 / 保留历史的方式（ODS 没有这一项：同步方式在上面的「来源」里）
    if (f.layer === 'DWD') {
      panel.appendChild(labelRow('更新策略', radios('nw-strategy', STRATEGIES, f.strategy, (v) => { const x = form(); if (!x) return; x.strategy = v; nameInputsChanged(); }), '决定表名后缀。'));
    } else if (f.layer === 'DIM') {
      const box = el('div', 'mp-nw-col');
      append(box, radios('nw-scd', SCD_OPTIONS, f.scd, (v) => { const x = form(); if (!x) return; x.scd = v; touched(); }), mark(el('span', 'mp-gr-text'), 'nw-cycle'));
      panel.appendChild(labelRow('保留历史的方式', box, '决定更新周期；维度表的表名不带更新周期后缀。'));
    }
    // 表名
    const nameBox = el('div', 'mp-nw-col');
    const nameRow = el('div', 'mp-nw-inline');
    const name = textInput('nw-name', '表名', f.name, (input) => {
      const x = form();
      if (!x) return;
      x.name = input.value;
      x.nameEdited = true; x.relayerNote = false;
      onNameChanged();
      touched();
    }, 'mp-mono');
    name.autocomplete = 'off';
    name.addEventListener('blur', onNameBlur);
    const reset = lock(btn('mp-link', '恢复自动生成', () => {
      const x = form();
      if (!x || x.busy) return;
      x.nameEdited = false; x.relayerNote = false;
      x.name = autoName(x);
      const input = q('nw-name');
      if (input) input.value = x.name;
      onNameChanged();
      onNameBlur();
      touched();
    }, 'nw-name-reset'));
    append(nameRow, name, reset);
    const chk = mark(el('div', 'mp-gr-hint'), 'nw-name-check');
    chk.setAttribute('role', 'status');
    append(nameBox, nameRow, chk, mark(el('div', 'mp-gr-hint'), 'nw-name-hint'), mark(el('div', 'mp-gr-hint', TEXT.regenNote), 'nw-regen-note'));
    panel.appendChild(labelRow('表名', nameBox, '按上面几项自动生成，可以手改。'));
    return panel;
  }
  /** ODS 的「来源」面板（#121 C4e）：源系统（下拉，必填）、源表名（文本，必填，提示性检查）、同步方式（单选，默认每日全量）；三项注册后都不能修改。 */
  function odsSourcePanel(f) {
    const panel = el('div', 'mp-panel');
    panel.appendChild(el('h3', 'mp-panel-title', '来源'));
    const sel = lock(el('select', 'mp-gr-select'));
    mark(sel, 'nw-system');
    sel.setAttribute('aria-label', '源系统');
    sel.addEventListener('change', () => { const x = form(); if (!x) return; x.sourceSystem = sel.value; touched(); });
    const sysBox = el('div', 'mp-nw-col');
    append(sysBox, sel, mark(el('span', 'mp-gr-hint'), 'nw-systems-state'));
    panel.appendChild(labelRow('源系统', sysBox, '必填；注册后不能修改。'));
    const tblBox = el('div', 'mp-nw-col');
    const tbl = textInput('nw-source-table', '源表名', f.sourceTable, (input) => {
      const x = form();
      if (!x) return;
      x.sourceTable = input.value;
      if (!x.entityEdited) {   // 实体名没手改过：跟着源表名走（最后一段、转小写、只留 a-z 0-9 _）
        x.entity = entityFromSource(input.value);
        x.entityDropped = false;
        const ent = q('nw-entity');
        if (ent) ent.value = x.entity;
      }
      nameInputsChanged();
    }, 'mp-mono');
    tbl.autocomplete = 'off';
    tbl.placeholder = 'dbo.t_order';
    append(tblBox, tbl, mark(el('span', 'mp-gr-hint', TEXT.sourceHelp), 'nw-source-hint'));
    panel.appendChild(labelRow('源表名', tblBox, '必填；注册后不能修改。'));
    panel.appendChild(labelRow('同步方式', radios('nw-sync', SYNC_OPTIONS, f.cycle, (v) => { const x = form(); if (!x) return; x.cycle = v; nameInputsChanged(); }), '决定表名后缀；注册后不能修改。'));
    return panel;
  }
  function basicPanel(f) {
    const panel = el('div', 'mp-panel');
    if (f.layer === 'ODS') {   // ODS 没有粒度 / 主键：只有中文描述、配置方式、技术负责人
      panel.appendChild(el('h3', 'mp-panel-title', '基本信息'));
      panel.appendChild(labelRow('中文描述', textInput('nw-desc', '中文描述', f.desc, (input) => { const x = form(); if (!x) return; x.desc = input.value; touched(); }), '选填。'));
      panel.appendChild(modeRow());
      panel.appendChild(labelRow('技术负责人', textInput('nw-owner', '技术负责人', f.owner, (input) => { const x = form(); if (!x) return; x.owner = input.value; touched(); })));
      return panel;
    }
    panel.appendChild(el('h3', 'mp-panel-title', '粒度与主键'));
    if (f.layer === 'DWD') {
      const grain = textInput('nw-grain', '粒度', f.grain, (input) => { const x = form(); if (!x) return; x.grain = input.value; touched(); });
      grain.placeholder = '例如：一行一份合同';
      panel.appendChild(labelRow('粒度', grain, '写成「一行一笔付款计划」这种句子；可以注册后再填。'));
    } else {
      panel.appendChild(labelRow('粒度', mark(el('span', 'mp-gr-text', TEXT.grainDimText), 'nw-grain-text')));
    }
    const desc = textInput('nw-desc', '中文描述', f.desc, (input) => { const x = form(); if (!x) return; x.desc = input.value; touched(); });
    panel.appendChild(labelRow('中文描述', desc, '选填。'));
    const pk = el('span', 'mp-gr-text');
    pk.appendChild(mark(el('span', 'mp-na', f.layer === 'DWD' ? TEXT.pkText : TEXT.pkTextDim), 'nw-pk'));
    panel.appendChild(labelRow('主键', pk, f.layer === 'DWD' ? TEXT.pkWhyDwd : ''));
    panel.appendChild(modeRow());
    panel.appendChild(labelRow('技术负责人', textInput('nw-owner', '技术负责人', f.owner, (input) => { const x = form(); if (!x) return; x.owner = input.value; touched(); })));
    return panel;
  }
  /** 配置方式（只读「标准配置」）一行：三个分层共用。 */
  const modeRow = () => labelRow('配置方式', mark(el('span', 'mp-gr-text', '标准配置'), 'nw-mode'), TEXT.modeNote);
  const SEG_KEYS = Object.freeze(['layer', 'domain', 'entity', 'suffix']);
  function previewSide(f) {
    const side = mark(el('aside', 'mp-nw-side'), 'nw-preview');
    side.appendChild(el('h3', 'mp-panel-title', '表名预览'));
    side.appendChild(mark(el('div', 'mp-nw-name'), 'nw-preview-name'));
    side.appendChild(mark(el('div', 'mp-gr-hint', '表名已手动修改；下面的分段仍是按左边几项自动生成的样子。'), 'nw-preview-note'));
    const table = el('table', 'mp-nw-segs');
    const body = el('tbody');
    for (const k of SEG_KEYS) {
      const tr = mark(el('tr'), 'nw-seg:' + k);
      append(tr, el('td', 'mp-nw-v mp-nw-s' + (SEG_KEYS.indexOf(k) + 1)), el('td', '', { layer: '分层', domain: '业务域', entity: '实体名', suffix: '更新策略' }[k]), el('td', 'mp-nw-src'));
      body.appendChild(tr);
    }
    table.appendChild(body);
    side.appendChild(table);
    if (f.layer === 'ODS') {   // ODS：表名之外再列源系统、源表、同步方式（没填的项不显示）
      const ods = mark(el('div', 'mp-nw-ods'), 'nw-preview-ods');
      for (const k of ['system', 'table', 'sync']) append(ods, mark(el('div', 'mp-gr-hint'), 'nw-preview-ods:' + k));
      side.appendChild(ods);
    }
    side.appendChild(el('div', 'mp-callout mp-nw-after', f.layer === 'ODS' ? TEXT.afterOds : TEXT.after));
    return side;
  }
  function paint() {
    const f = form();
    if (!f || !ui) return;
    const root = ui.root;
    while (root.firstChild) root.removeChild(root.firstChild);
    root.setAttribute('data-mode', 'new');
    root.appendChild(header(f));
    root.appendChild(stepsBar(f.layer));
    const body = mark(el('div', 'mp-body'), 'content');
    const pane = el('div', 'mp-pane');
    if (!f.layer) {
      pane.appendChild(pickPanel());
      pane.appendChild(footnav(f));
    } else {
      const grid = el('div', 'mp-nw-grid');
      const main = el('div', 'mp-nw-main');
      const notice = mark(el('div', 'mp-nw-notice mp-nw-notice-err'), 'nw-notice');
      notice.setAttribute('role', 'alert');
      notice.hidden = true;
      append(main, f.layer === 'ODS' ? odsSourcePanel(f) : null, namingPanel(f), basicPanel(f), notice, footnav(f));
      append(grid, main, previewSide(f));
      pane.appendChild(grid);
    }
    body.appendChild(pane);
    root.appendChild(body);
    refreshDomains();
    if (f.layer === 'ODS') refreshSystems();
    refreshUi();
    refreshLeaveGuard();
  }

  // ---------------------------------------------------------------- 刷新（就地更新，不重画页面：输入框里的焦点不丢）
  function refreshDomains() {
    const f = form();
    const sel = q('nw-domain');
    if (!f || !sel) return;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    sel.appendChild(Object.assign(el('option', '', '(无)'), { value: '' }));
    for (const d of f.domains.list) sel.appendChild(Object.assign(el('option', '', d.name + ' (' + d.code + ')'), { value: d.code }));
    sel.value = f.domain;
    const st = q('nw-domains-state');
    if (!st) return;
    while (st.firstChild) st.removeChild(st.firstChild);
    if (f.domains.state === 'ok') return;
    st.appendChild(document.createTextNode(f.domains.state === 'loading' ? TEXT.domainsLoading : (f.domains.state === 'auth' ? TEXT.domainsAuth : TEXT.domainsFail)));
    if (f.domains.state !== 'loading') st.appendChild(lock(btn('mp-link', '重试', () => { const x = form(); if (x && !x.busy) startDomains(); }, 'nw-domains-retry')));
  }
  /** 源系统下拉与状态行（ODS）：选项「代码 - 名称」，值是代码；读不到时下拉里只有「请选择」，状态行写原因与「重试」。 */
  function refreshSystems() {
    const f = form();
    const sel = q('nw-system');
    if (!f || !sel) return;
    while (sel.firstChild) sel.removeChild(sel.firstChild);
    sel.appendChild(Object.assign(el('option', '', '（请选择源系统）'), { value: '' }));
    for (const s of f.systems.list) sel.appendChild(Object.assign(el('option', '', s.name ? s.code + ' - ' + s.name : s.code), { value: s.code }));
    sel.value = f.sourceSystem;
    const st = q('nw-systems-state');
    if (!st) return;
    while (st.firstChild) st.removeChild(st.firstChild);
    if (f.systems.state === 'ok') return;
    st.appendChild(document.createTextNode(f.systems.state === 'loading' || f.systems.state === 'idle' ? TEXT.systemsLoading : (f.systems.state === 'auth' ? TEXT.systemsAuth : TEXT.systemsFail)));
    if (f.systems.state !== 'loading' && f.systems.state !== 'idle') st.appendChild(lock(btn('mp-link', '重试', () => { const x = form(); if (x && !x.busy) startSystems(); }, 'nw-systems-retry')));
  }
  function refreshCheck() {
    const f = form();
    const node = q('nw-name-check');
    if (!f || !node) return;
    node.textContent = f.check.state === 'checking' ? '' : f.check.text;   // 「正在核对」不单独显示（停顿之后才出结果，闪一下反而打扰）
    node.setAttribute('data-state', f.check.state);
    node.className = f.check.state === 'exists' ? 'mp-gr-hint mp-nw-bad' : 'mp-gr-hint';
  }
  function refreshHints(f) {
    const note = q('nw-entity-note');
    if (note) note.hidden = !f.entityDropped;
    const hint = q('nw-name-hint');
    if (hint) {
      const name = f.name.trim();
      hint.textContent = name === '' ? TEXT.emptyName : (isPlaceholder(f) ? TEXT.placeholderName : '');
      hint.hidden = hint.textContent === '';
    }
    const regen = q('nw-regen-note');
    if (regen) regen.hidden = !f.relayerNote;
    const cycle = q('nw-cycle');
    if (cycle) cycle.textContent = f.scd === 'SCD1' ? '更新周期：每日全量（df）' : '更新周期：每日增量（di）';
    const srcHint = q('nw-source-hint');
    if (srcHint) {   // ODS：源表名有输入而不合规时，在接受的写法前面加一句原因；空值不在这里报（注册时才提示）
      const p = f.sourceTable.trim() === '' ? '' : sourceTableProblem(f.sourceTable);
      srcHint.textContent = (p ? p + '。' : '') + TEXT.sourceHelp;
      srcHint.className = p ? 'mp-gr-hint mp-nw-bad' : 'mp-gr-hint';
      srcHint.setAttribute('data-state', p ? 'bad' : 'ok');
    }
  }
  function refreshPreview(f) {
    const line = q('nw-preview-name');
    if (!line) return;
    while (line.firstChild) line.removeChild(line.firstChild);
    const p = nameParts(f);
    if (f.nameEdited) line.appendChild(el('span', 'mp-mono', f.name));
    else {
      const parts = [['mp-nw-s1', p.layer], ['mp-nw-s2', p.domain], ['mp-nw-s3', p.entity], ['mp-nw-s4', p.suffix]].filter((x) => x[1] !== '');
      parts.forEach((x, i) => {
        if (i > 0) line.appendChild(document.createTextNode('_'));
        line.appendChild(el('span', 'mp-mono ' + x[0], x[1]));
      });
    }
    const note = q('nw-preview-note');
    if (note) note.hidden = !f.nameEdited;
    const info = layerInfo(f.layer);
    const dn = domainNameOf(f);
    const ods = f.layer === 'ODS';
    const rows = {
      layer: [p.layer, '你选的分层（' + (info ? info.name : f.layer) + '）'],
      domain: ods ? ['（无）', 'ODS 的表名不带业务域段'] : [p.domain || '（无）', !f.domain ? '没有选业务域' : (p.domainDup ? '实体名里已含「' + f.domain + '」，不重复' : (dn || '你选的业务域'))],
      entity: [p.entity, f.entity ? (ods && !f.entityEdited ? '取自源表名最后一段' : '你填的实体名') : '还没填，先用占位 xxx'],
      suffix: ods ? [p.suffix, '同步方式：' + (SYNC_OPTIONS.find((o) => o.value === f.cycle) || SYNC_OPTIONS[0]).label] : (f.layer === 'DWD' ? [p.suffix, '更新策略：' + strategyOf(f.strategy).name] : ['（无）', '维度表的表名不带更新周期后缀']),
    };
    if (ods) {   // 表名之外再列源系统、源表、同步方式；没填的项不显示
      const sys = f.systems.list.find((s) => s.code === f.sourceSystem);
      const shown = { system: f.sourceSystem === '' ? '' : '源系统：' + (sys && sys.name ? sys.code + ' - ' + sys.name : f.sourceSystem), table: f.sourceTable.trim() === '' ? '' : '源表：' + f.sourceTable.trim(), sync: '同步方式：' + (SYNC_OPTIONS.find((o) => o.value === f.cycle) || SYNC_OPTIONS[0]).label };
      for (const k of ['system', 'table', 'sync']) {
        const n = q('nw-preview-ods:' + k);
        if (n) { n.textContent = shown[k]; n.hidden = shown[k] === ''; }
      }
    }
    for (const k of SEG_KEYS) {
      const tr = q('nw-seg:' + k);
      if (!tr) continue;
      tr.children[0].textContent = rows[k][0];
      tr.children[2].textContent = rows[k][1];
    }
    const suffixRow = q('nw-seg:suffix');
    if (suffixRow) suffixRow.children[1].textContent = f.layer === 'DWD' ? '更新策略' : (ods ? '同步方式' : '后缀');
  }
  function refreshUi() {
    const f = form();
    if (!f || !ui || !ui.root.isConnected) return;
    for (const n of ui.root.querySelectorAll('[data-lock]')) n.disabled = !!f.busy;
    const reg = q('nw-register');
    if (reg) reg.textContent = f.registeredId ? TEXT.registeredBtn : (f.busy ? TEXT.registering : '注册并继续');
    const notice = q('nw-notice');
    if (notice) {
      notice.hidden = !f.notice;
      // 文案与链接目标都没变就保留现有节点（地址切换失败后业务域回包触发的刷新不能删掉重建「前往该模型第 2 步」链接：键盘焦点在链接上时会丢，codex 107RA LOW）
      const noticeKey = f.notice ? f.notice.text + '\u0000' + (f.notice.href || '') : '';
      if (notice.__key !== noticeKey) {
        notice.__key = noticeKey;
        notice.textContent = f.notice ? f.notice.text : '';
        if (f.notice && f.notice.href) { notice.appendChild(document.createTextNode(' ')); notice.appendChild(linkTo(f.notice.href, f.layer)); }
      }
      notice.className = f.notice && f.notice.kind === 'ok' ? 'mp-nw-notice' : 'mp-nw-notice mp-nw-notice-err';
      notice.setAttribute('role', f.notice && f.notice.kind === 'ok' ? 'status' : 'alert');
    }
    const ask = q('nw-cancel-ask');
    if (ask) ask.hidden = !f.confirmCancel;
    const cancel = q('nw-cancel');
    if (cancel) cancel.disabled = !!f.busy || f.confirmCancel;
    if (f.layer) { refreshPreview(f); refreshHints(f); refreshCheck(); }
  }

  // ---------------------------------------------------------------- 外壳入口
  /** 外壳（renderNew）调用：root 已清空；创建新建表单状态，把整块页面画进去，并开始读业务域。 */
  function mount(root) {
    if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; }
    NS.state.newForm = newForm();
    ui = { root };
    paint();
    startDomains();
  }

  // ---------------------------------------------------------------- 清理与离开提醒
  // 清理：查重计时器、页面引用与新建表单状态（核心脚本的 clearState 之后表单为空，离开提醒的判定随之为假、监听摘掉；在途的查重 / 业务域 / 注册回包回来时 alive 核对到状态里已不是发起时的那份表单，丢弃）。
  if (typeof NS.registerCleanup === 'function') NS.registerCleanup(() => { if (checkTimer) { clearTimeout(checkTimer); checkTimer = null; } ui = null; if (NS.state) NS.state.newForm = null; refreshLeaveGuard(); });

  NS.newPage = Object.freeze({ TEXT, CHECK_MS, mount, submit, traceLog, isDirty });
})();

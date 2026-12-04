// ==================== 模型页：草稿 / 脏判定 / 保存版本 / 编辑信息 / 保存条 / 离开提醒（开发视角）====================
// #121 C3d-1：新模型页（Model_Workbench.html）的脚本，在 model-page-fields.js 之后、model-page-shell.js 之前加载（它取用 ModelPage.core / ModelPage.sql / authFetch，外壳取用它的 saveBar / ensure / previewModel / editInfo）。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 draft。
// 草稿（ModelPage.state.draft，核心脚本 clearState 时一起清掉）：
//   { modelId, gen, rev, bad, base, cur, baseMode, curMode, noPkg, busy, notice, confirmCancel, switchAsk, info }（switchAsk：null 或 { mode, tab }，tab 是调用方想落的页签或 null）
//   · base / cur = 载入模型时配置列（标准配置读 dim_config，ODS 读 ods_config，见下面的 carrierOf）解析后的两份深拷贝（base 是基线，cur 是用户正在改的），baseMode / curMode = config_mode（页面没有改配置方式的控件，curMode 恒等于载入时的值；改为登记实现要联系管理员经接口处理；ODS 的保存请求体不带 config_mode）；bad = 配置读不出来（base / cur 是空对象，只给「编辑信息」用，配置表单与保存版本停用）；
//     另有 carrier（草稿载体，见 carrierOf）与 wasNull（载入时配置列是不是空值，null / 缺省 / 空串同一种：ODS 的草稿是空对象而库里原值是 null 时，保存请求发 null，不把 null 平白改成 {}）两个键；
//   · info = 「编辑信息」小表单的状态 { field, base, text, err, ask } 或 null（codex 105：未提交的文字算「有未保存的修改」——保存条 / 视角切换提醒 / 离开提醒都读它；脏判定 anyDirty = 配置草稿有修改 || 小表单里文字与打开时不同）；
//   · rev = 载入时的 config_rev（保存时作 expected_config_rev）；gen = 创建草稿时核心脚本的代次；busy = 'save' | 'info' | 'fetch' | 'sync' | null（保存 / 编辑信息 / ODS 获取源表结构 / ODS 同步设置的挂接与登记在途，期间互相禁用；'fetch' 只经 beginFetch / endFetch、'sync' 只经 beginSync / endSync 占用与释放）；
//   · notice = { kind: 'ok' | 'err' | 'stale' | 'forbidden', text, rev? }（保存条下方的一句话）；confirmCancel = 「取消修改」的页内二次确认是否展开；
//   形状选 base + cur 而不是只存 cur 加一个 dirty 标记：脏判定是「规范化 JSON（键排序）与基线不同」，改回原值自然不脏，取消修改 = cur 回到 base。
// 规则（C3c 四轮审查的经验，从第一版写齐）：
//   · 每个 await（保存、编辑信息）之后、改页面或状态之前，核对代次（core.currentGen()）与状态里的草稿还是发起时的那一份；对不上（重新取数、切换模型、clearState）就丢弃回包，不写状态、不画；
//   · 保存与编辑信息在途时按钮不可点、点了也不重复发（点击处理里再核对 busy）；
//   · 失败分流：401 交 authFetch（登出，这里不画）；403 页内提示 + 「放弃修改并重新加载」（重新读取能力后视角按 resolveView 重判）；400 / 404 / 其他显示服务端 error 原文；409 CONFIG_REV_STALE 提示「已被别人保存过」+「放弃修改并重新加载」，不自动合并；
//     网络错误 / 回包不是 JSON / 形状不对：页内提示、可重试；不吞掉业务拒绝；
//   · 回调处理完成信号：save() / editInfo() / submitInfo()（步骤里经 track）从发请求到每个退出分支都计入「在跑的回调处理」，保存成功触发的重新取数也计入；NS.draft.whenSettled() 在计数归零时兑现，NS.draft.traceLog() 给测试看每次处理的跟踪记录（方法 + 路径 + 序号 + done）；
//   · 以落库结果为准：保存成功后 shell.reload()，页面不显示本地推测的版本号；编辑信息成功只用「已发送且服务端 200 确认」的值更新页面状态里的该字段，不整页重新取数（会清掉草稿）；
//   · 保存前拦截（#121 C3f-1，用户 2026-11-25 裁定，取代原来的「前端预判不拦截」）：第 5 步脚本（model-page-step-save.js）登记一个检查函数（registerSaveCheck，登记一次长期有效），保存入口在发请求之前调它；
//     有「错误」（哪些算错误、哪些只是提醒，见 model-page-step-save.js 头注释的现行分档，这里不再列一遍）就不发请求、不进入在途状态、切到第 5 步、保存条提示行写「有 N 处错误，处理后才能保存」；「提醒」不拦；保存按钮本身不因有错误而禁用（点了才带过去）；
//     没有登记检查函数（脚本没加载）时不拦。服务端拒绝（401 / 403 / 409 / 其他）的处理不变，仍以服务端为准——本地检查只提前说清，不替服务端拒绝或放行；
//   · 离开提醒的判定函数只读 ModelPage.state.draft（核心脚本的契约：登记一次长期有效，clearState 之后自然为假）；
//   · DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt（二次确认在页内）。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const PREVIEW_MS = 300;   // 草稿预览：输入停顿多久之后再用草稿重新生成语句
  const TEXT = Object.freeze({
    clean: '没有未保存的修改',
    dirty: '有未保存的修改',
    saving: '正在保存…',
    fetching: '正在获取源表结构…',   // ODS 第 1 步「获取源表结构」在途（busy = 'fetch'）：保存条的提示行写这句，保存与取消修改都不可点
    syncing: '正在更新同步任务…',   // ODS 第 3 步「同步设置」的挂接 / 解除 / 登记在途（busy = 'sync'，#121 C4f-1）：同上
    noEdit: '这个模型的配置没能读取，不能编辑',
    unchanged: '配置没有变化，没有产生新版本',
    saved: '已保存为新版本',
    cancelAsk: '放弃全部未保存的修改？',
    switchAsk: '有未保存的修改。',
    firstSave: '还没有版本包，可以直接保存为第一个版本',
    authLost: '登录已失效，请重新登录',
    network: '没能确认是否保存成功，请重新加载核对。你的修改还在页面上。',   // 网络失败可能发生在服务端提交之后：不说「没能保存」，也不暗示可以放心重试
    badBody: '没能确认保存结果，请重新加载核对。你的修改还在页面上。',
    infoNetwork: '没能确认是否保存成功，请重新加载核对。',
    infoBad: '没能确认保存结果，请重新加载核对。',
    infoStaleHead: '别人已把这项改成「',   // 编辑信息遇到「别人先改过」（409 MC_INFO_VALUE_STALE）：头 + 当前值 + 尾
    infoStaleTail: '」。你的输入还在，确认后再点保存。',
    infoStaleEmpty: '别人已把这项清空了。你的输入还在，确认后再点保存。',
    infoOpen: '请先保存或收起「编辑信息」',   // 编辑信息的小表单里有没提交的文字时，保存条写这句（「保存版本」不可点）
  });

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const core = () => NS.core;
  /** 规范化 JSON：对象键排序，数组保持顺序；脏判定用它比较（键的先后顺序不算修改）。 */
  function canon(v) {
    if (Array.isArray(v)) return '[' + v.map(canon).join(',') + ']';
    if (isObj(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canon(v[k])).join(',') + '}';
    return JSON.stringify(v);
  }
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  function btn(cls, text, onClick, name) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (name) mark(b, name);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function parseCfg(v) {
    if (v === null || v === undefined || v === '') return {};
    let c = v;
    if (typeof c === 'string') { try { c = JSON.parse(c); } catch (e) { return null; } }
    return isObj(c) ? clone(c) : null;
  }

  // ---------------------------------------------------------------- 草稿载体（#121 C4c）
  // 按页面类型决定草稿读写模型行的哪一列（col）、有没有配置方式的切换（mode：保存请求体里是否可能带 config_mode）、「草稿是空对象而库里原值是 null」时请求体是否发 null（keepNull）。
  // 读（ensure / configFor）、预览（previewModel）、保存请求体（configBody）四处都经它取列名，按分层的散装判断不在别处再出现。
  const CARRIER_STANDARD = Object.freeze({ col: 'dim_config', mode: true, keepNull: false });
  const CARRIER_ODS = Object.freeze({ col: 'ods_config', mode: false, keepNull: true });
  const carrierOf = (model) => (core().classify(model) === 'ods' ? CARRIER_ODS : CARRIER_STANDARD);
  /** 保存请求体里的 config：{ [列名]: 草稿 }，配置方式只在载体支持且草稿里改过时才带；ODS 的草稿是空对象、库里原值是 null 时这一列发 null。 */
  function configBody(d) {
    const emptyOnNull = d.carrier.keepNull && d.wasNull && isObj(d.cur) && Object.keys(d.cur).length === 0;
    const config = { [d.carrier.col]: emptyOnNull ? null : clone(d.cur) };
    if (d.carrier.mode && d.curMode !== d.baseMode) config.config_mode = d.curMode;
    return config;
  }

  // ---------------------------------------------------------------- 草稿的创建与读取
  /**
   * 保存成功后重新取数发起时记下的一句话（{ modelId, gen, kind, text }）：clearState 会清掉草稿，所以放在模块变量里，由重新取数之后创建的那份草稿（同一个模型、同一个代次）取走；
   * gen = 重新取数发起之后核心脚本的代次，创建草稿时代次对不上（取数之后又重新取过数 / 清理过）就丢弃，不把陈旧的「已保存」提示带到别的页面状态上。
   */
  let pending = null;
  /**
   * 只增导出（#121 C3d-3 修订）：新建页「注册并继续」在 shell.reload() 同步返回之后（此刻核心脚本的代次就是这次取数的代次）登记一句提示，第 2 步的保存条创建草稿时按「模型编号 + 代次」取走——与保存成功后的提示同一条路径（pending 的取用与丢弃规则见 ensure）。
   * 不改既有契约：save 的行为、ensure 的匹配规则都不变。
   */
  function rememberNotice(modelId, kind, text) { pending = { modelId, gen: core().currentGen(), kind, text }; }
  let previewTimer = null;
  let ui = null;   // 当前这条保存条 { d, hint, cancel, save, box }（clearState 时清掉）
  let swUi = null; // 页头里「有未保存的修改。放弃修改并切到查看 / 继续编辑」的提醒 { box }（clearState 时清掉）
  const busyListeners = [];
  const dirtyOf = (d) => !!d && (canon(d.cur) !== canon(d.base) || d.curMode !== d.baseMode);
  /** 编辑信息拟提交的值：submitInfo 与脏判定共用的规范化（去首尾空格，null / 缺省按空串）。 */
  const infoNorm = (t) => str(t).trim();
  /**
   * 「编辑信息」小表单里有没提交的文字（终版，codex 105R2）：输入框里的原文与打开时的原始基线 base 不同，**并且**拟提交的值（infoNorm 规范化）也与 base 不同——
   * 服务端比较保留历史值的首尾空白，所以 base 不去空格（null 记为空串）。读数：历史 "  abc  " 原样不动 = 干净；删掉空白 = 脏；基线 "abc" 只加首尾空格 = 干净（提交值相同）；
   * 基线 null / 空串，输入空串 / 纯空白 = 干净（提交的都是空值）；历史纯空白被清空 = 脏（服务端把纯空白与空串视为不同）。
   */
  const infoDirty = (d) => !!d && !!d.info && d.info.text !== d.info.base && infoNorm(d.info.text) !== d.info.base;
  /** 有任何没保存的东西：配置草稿有修改，或编辑信息小表单里有没提交的文字（页内提醒与离开提醒用它；保存条的取消修改 / 草稿预览只看配置草稿 dirtyOf）。 */
  /**
   * 其他步骤登记的「有没提交成功的输入」判定（Q109①）：第 2 步字段框里没提交成功的输入也算有未保存的内容（切视角的页内提醒、核心脚本的离开提醒都读 anyDirty）。
   * 只读函数，登记一次长期有效；依赖方向是登记方（model-page-steps.js）→ 本脚本，本脚本不认识登记方的内部；函数只依据 ModelPage.state（clearState / 草稿的 cur 换了之后自然为假）。
   */
  const dirtySources = [];
  function registerDirtySource(fn) { if (typeof fn === 'function' && !dirtySources.includes(fn)) dirtySources.push(fn); }
  const sourcesDirty = () => dirtySources.some((fn) => { try { return !!fn(); } catch (e) { return false; } });
  const anyDirty = (d) => dirtyOf(d) || infoDirty(d) || (!!d && sourcesDirty());
  /** 能保存：有未保存的修改；或模型还没有当前版本包（方案 §3.3 :348：无有效版本包时首次保存一律视为有变化，不改也可以保存第一个版本）；配置读不出来、或编辑信息小表单里有没提交的文字时不能（保存成功会重新取数、清掉那段文字）。 */
  const canSave = (d) => !!d && !d.bad && !infoDirty(d) && (dirtyOf(d) || d.noPkg);
  /** 判定「有未保存修改」：只读 ModelPage.state.draft（核心脚本的离开提醒契约）。 */
  function isDirty() { return anyDirty(NS.state ? NS.state.draft : null); }
  /**
   * 取（必要时创建）这个模型的草稿。只有标准配置与 ODS 的开发视角、有「编辑配置」能力时才应该调用；配置读不出来（载体列不是合法 JSON 对象）返回的草稿 bad 为真。
   * 草稿是载入时的快照：同一份 state.model 之后不会再被「取数」改写（重新取数先 clearState），所以同一代次内重复调用拿到同一份。
   */
  function ensure(model) {
    const st = NS.state;
    if (!isObj(model) || !st) return null;
    const gen = core().currentGen();
    const have = st.draft;
    if (have && have.modelId === model.id && have.gen === gen) return have;
    const carrier = carrierOf(model);
    const cfg = parseCfg(model[carrier.col]);   // 空值（null / 缺省 / 空串）读作空对象；字符串就解析；解析失败或不是普通对象 → null
    const bad = cfg === null;   // 配置读不出来（载体列不是合法 JSON 对象）：草稿照样建（编辑信息只看模型身份与权限），配置表单与保存版本停用（bad）
    const mode = model.config_mode === undefined ? null : model.config_mode;   // 配置方式存原值：只有 curMode 与它不同才会写进保存体（页面没有改配置方式的控件，所以实际不会带；ODS 的保存体不带它）
    const d = { modelId: model.id, gen, rev: model.config_rev, bad, base: bad ? {} : cfg, cur: bad ? {} : clone(cfg), baseMode: mode, curMode: mode, noPkg: !core().hasValue(model.current_package_id), busy: null, notice: null, confirmCancel: false, switchAsk: null, info: null, carrier, wasNull: model[carrier.col] === null || model[carrier.col] === undefined || model[carrier.col] === '' };
    if (pending && pending.modelId === model.id && pending.gen === gen) { d.notice = { kind: pending.kind, text: pending.text }; }
    pending = null;
    st.draft = d;
    return d;
  }
  /** 草稿里的配置（只读用）：有草稿给 cur，没有（只有验收上线能力的只读页面）给模型当前配置的解析结果。 */
  function configFor(model) {
    const d = NS.state && NS.state.draft;
    if (d && d.modelId === model.id) return d.bad ? null : d.cur;
    return parseCfg(model[carrierOf(model).col]);
  }

  // ---------------------------------------------------------------- 改草稿
  /** 草稿变了之后统一收尾：清掉不再适用的提示、刷新保存条、安排草稿预览、刷新离开提醒。 */
  function changed() {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    if (d.notice && d.notice.kind !== 'stale' && d.notice.kind !== 'forbidden') d.notice = null;
    d.confirmCancel = false;
    d.switchAsk = null;   // 继续改了，「切到查看」的提醒收起
    refreshBar();
    refreshSwitch();
    schedulePreview();
    core().refreshLeaveGuard();
  }
  /** 改 cur：mutator(cur) 里直接改；改完统一 changed()。 */
  function edit(mutator) {
    const d = NS.state && NS.state.draft;
    if (!d || d.busy) return false;
    mutator(d.cur);
    changed();
    return true;
  }
  const shownRaw = (raw) => (raw === null || raw === undefined ? '' : raw);   // 控件对基线原值的默认读法：null / 缺省都显示成空
  /**
   * 把值写进 cur[section][key]。三条「回到基线就不脏」的规则（控件回到基线显示的值，就恢复基线的原样，不留下显式值）：
   *   · 基线里有这个键，而 value 等于控件对基线原值的显示（displayOf(原值)，缺省把 null 读作空串）：恢复基线原值（含 null）——例如 updateStrategy 为 null 时控件显示全量覆盖，切到增量再切回全量，写回的是 null 不是 'FULL_OVERWRITE'；
   *   · 值是空串 / 空数组、或等于「没写时的隐含默认」implicitDefault，而基线里本来没有这个键：删掉它（不因为「敲了又删」「选了又选回默认」把基线里没有的键变成空值）；主键数组的「缺省键」与「显式空数组」因此保留区别：基线有数组、删光 = 显式空数组；基线没有、加了又删光 = 回到缺省；
   *   · 编辑临时建出的空子对象（cur[section] 是 {}）而基线里的 section 不是对象（缺省 / null / 别的）：恢复基线原形（缺省就删掉、null 就写回 null）。
   */
  function setValue(section, key, value, implicitDefault, displayOf) {
    const d = NS.state && NS.state.draft;
    if (!d) return false;
    return edit((cur) => {
      if (!isObj(cur[section])) cur[section] = {};
      const hadSection = isObj(d.base[section]);
      const had = hadSection && hasOwn(d.base[section], key);
      const empty = value === '' || (Array.isArray(value) && value.length === 0) || (implicitDefault !== undefined && value === implicitDefault);
      if (had && canon((displayOf || shownRaw)(d.base[section][key])) === canon(value)) cur[section][key] = clone(d.base[section][key]);
      else if (empty && !had) delete cur[section][key]; else cur[section][key] = value;
      if (!hadSection && Object.keys(cur[section]).length === 0) { if (hasOwn(d.base, section)) cur[section] = clone(d.base[section]); else delete cur[section]; }
    });
  }
  /** 草稿预览用的模型：没有修改返回 null（右栏回到原来的来源）；有修改返回「当前模型行 + 草稿配置」（右栏用它现场生成）。 */
  function previewModel(model) {
    const d = NS.state && NS.state.draft;
    if (!d || !isObj(model) || d.modelId !== model.id || !dirtyOf(d)) return null;
    return { ...model, [d.carrier.col]: clone(d.cur), ...(d.carrier.mode ? { config_mode: d.curMode } : {}) };   // ODS：只换 ods_config，模型行的 config_mode 不动
  }
  function schedulePreview() {
    if (previewTimer) clearTimeout(previewTimer);
    const gen = core().currentGen();
    previewTimer = setTimeout(() => {
      previewTimer = null;
      if (core().currentGen() !== gen) return;   // 节流期间页面已经清理 / 重新取数：不再刷新
      if (NS.sql && typeof NS.sql.refreshDraft === 'function') NS.sql.refreshDraft();
    }, PREVIEW_MS);
  }

  // ---------------------------------------------------------------- 编辑信息小表单的状态（放在草稿里，离开提醒 / 保存条 / 视角切换提醒都看得见）
  // d.info = { field, base, text, err, ask }：field = 正在编辑的字段（table_comment / grain_note），base = 打开时该字段的值，text = 输入框里现在的文字，err = 上次提交失败的原因，ask = 小表单里有没提交的文字时点了另一个字段的「编辑信息」、等用户选「放弃这段文字 / 继续编辑」的目标字段。
  /** 这个模型当前展开的小表单状态（没有草稿 / 不是这个模型 / 没展开返回 null）。 */
  function info(model) {
    const d = NS.state && NS.state.draft;
    return d && isObj(model) && d.modelId === model.id && d.info ? d.info : null;
  }
  /** 小表单状态变了之后统一收尾：收起「切到查看」的提醒（继续输入就是继续编辑）、刷新保存条与提醒、刷新离开提醒。 */
  function infoChanged() {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    d.switchAsk = null;
    refreshBar();
    refreshSwitch();
    core().refreshLeaveGuard();
  }
  /**
   * 展开某个字段的小表单（基线值取模型里该字段此刻的值）。返回 'open'（已展开）/ 'ask'（现有小表单里有没提交的文字、点的又是另一个字段：不替换，记下目标等用户选）/ 'no'（不能展开：没有草稿、在途、不是这个模型）。
   * force = 用户已经选了「放弃这段文字」：直接替换。
   */
  function openInfo(model, field, force) {
    const d = NS.state && NS.state.draft;
    if (!d || d.busy || !isObj(model) || d.modelId !== model.id) return 'no';
    if (!force && d.info && d.info.field !== field && infoDirty(d)) { d.info.ask = field; infoChanged(); return 'ask'; }
    d.info = { field, base: str(model[field]), text: str(model[field]), err: '', ask: null };
    infoChanged();
    return 'open';
  }
  function setInfoText(text) {
    const d = NS.state && NS.state.draft;
    if (!d || !d.info) return;
    d.info.text = String(text);
    infoChanged();
  }
  function setInfoError(text) {
    const d = NS.state && NS.state.draft;
    if (d && d.info) d.info.err = String(text);
  }
  /** 用户选了「继续编辑」：撤掉「放弃这段文字」的询问。 */
  function keepInfo() {
    const d = NS.state && NS.state.draft;
    if (d && d.info) d.info.ask = null;
  }
  function closeInfo() {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    d.info = null;
    infoChanged();
  }

  // ---------------------------------------------------------------- 取消修改
  function askCancel() {
    const d = NS.state.draft;
    if (!d || d.busy || !dirtyOf(d) || d.confirmCancel) return;
    d.confirmCancel = true;
    refreshBar();
  }
  function keepEditing() {
    const d = NS.state.draft;
    if (!d) return;
    d.confirmCancel = false;
    refreshBar();
  }
  /** 放弃修改：草稿回到基线（整页重画：步骤里的控件按基线重新生成）。 */
  function discard() {
    const d = NS.state.draft;
    if (!d || d.busy || !d.confirmCancel) return;
    d.cur = clone(d.base);
    d.curMode = d.baseMode;
    d.confirmCancel = false;
    d.notice = null;
    schedulePreview();
    if (NS.shell && typeof NS.shell.repaint === 'function') NS.shell.repaint('');   // repaint 里会刷新离开提醒
    else core().refreshLeaveGuard();
  }
  // ---------------------------------------------------------------- 有未保存修改时切换视角（页内提醒，不用浏览器弹窗）
  // 提醒放在页头视角切换旁的一个节点里（data-mp=switch-ask，页头每次重画都会重新接进文档），不依赖保存条：第 6 步没有保存条时同样看得见。
  /** 外壳在有未保存修改时拦下视角切换：不切换，展开「有未保存的修改。放弃修改并切到查看 / 继续编辑」；没有未保存的修改（或没有草稿）返回 false，外壳照常切换。 */
  function askSwitch(mode, tab) {
    const d = NS.state && NS.state.draft;
    if (!d || !anyDirty(d)) return false;
    d.switchAsk = { mode, tab: typeof tab === 'string' ? tab : null };   // 询问与调用方想落的页签放在一起：继续编辑、草稿清理时随它一起消失（第 6 步「查看变更历史」要落在变更历史页签）
    refreshSwitch();
    return true;
  }
  function keepFromSwitch() {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    d.switchAsk = null;
    refreshSwitch();
  }
  /** 放弃修改并切换：草稿回到基线（不用重画：切换视角会整页重画），再请外壳切到目标视角。 */
  function discardAndSwitch() {
    const d = NS.state && NS.state.draft;
    if (!d || d.busy || !d.switchAsk) return;
    const mode = d.switchAsk.mode, tab = d.switchAsk.tab;
    d.cur = JSON.parse(JSON.stringify(d.base));
    d.curMode = d.baseMode;
    d.info = null;   // 编辑信息小表单里没提交的文字一并放弃
    d.confirmCancel = false;
    d.notice = null;
    d.switchAsk = null;
    core().refreshLeaveGuard();
    if (NS.shell && typeof NS.shell.setMode === 'function') NS.shell.setMode(mode, tab === null ? undefined : tab);
  }
  /** 把页头里的提醒刷新成当前草稿的样子（就地更新）。 */
  function fillSwitch(box) {
    const d = NS.state && NS.state.draft;
    while (box.firstChild) box.removeChild(box.firstChild);
    const on = !!d && !!d.switchAsk && anyDirty(d);
    box.hidden = !on;
    if (!on) return;
    box.appendChild(el('span', 'mp-notice-text', TEXT.switchAsk));
    const discardBtn = btn('mp-btn', '放弃修改并切到查看', discardAndSwitch, 'switch-discard');
    discardBtn.disabled = !!d.busy;   // 保存 / 编辑信息在途时不能放弃（回包还要落到这份草稿上）
    box.appendChild(discardBtn);
    box.appendChild(btn('mp-btn', '继续编辑', keepFromSwitch, 'switch-keep'));
  }
  function refreshSwitch() { if (swUi && swUi.box.isConnected) fillSwitch(swUi.box); }
  /** 页头视角切换旁的提醒节点（外壳在开发视角、有「编辑配置」能力的标准配置页头里放它）：每次页头重画都新建一个，内容按当前草稿状态。 */
  function switchAskNode() {
    const box = mark(el('div', 'mp-switchask'), 'switch-ask');
    box.setAttribute('role', 'status');
    swUi = { box };
    fillSwitch(box);
    return box;
  }

  // ---------------------------------------------------------------- 请求
  /** 发请求并分类结果：{ unauthorized } / { ok, status, json, bad } / { networkError }。 */
  async function send(method, url, bodyObj) {
    try {
      const res = await authFetch(url, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyObj) });
      if (res === null) return { unauthorized: true };
      let json = null, bad = false;
      try { json = await res.json(); } catch (e) { bad = true; }
      return { ok: res.ok, status: res.status, json, bad };
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  const errText = (res, fallback) => (isObj(res.json) && typeof res.json.error === 'string' && res.json.error.trim() ? res.json.error : fallback + '（' + (res.status || '无响应') + '）');
  /** 这次请求的回包还算数吗：代次没变、状态里仍是发起时的那份草稿（clearState / 重新取数 / 切换模型之后都不算数）。 */
  const alive = (gen, d) => core().currentGen() === gen && !!NS.state && NS.state.draft === d;
  function emitBusy() { for (const fn of busyListeners.slice()) { try { fn(); } catch (e) { console.error('[model-page] 草稿状态监听出错', e); } } refreshBar(); refreshSwitch(); }
  /** 监听「保存 / 编辑信息在途」状态的变化（步骤里的「编辑信息」按钮据此禁用 / 恢复）；登记一次长期有效，回调只读 ModelPage.state.draft。 */
  function onBusy(fn) { if (typeof fn === 'function') busyListeners.push(fn); }
  const isBusy = () => { const d = NS.state && NS.state.draft; return !!d && !!d.busy; };
  /**
   * 在途槽位的第三个值 'fetch'（#121 C4e，ODS 第 1 步「获取源表结构」）：其他步骤模块不直接改 d.busy，经这一对函数占用 / 释放，保存、编辑信息、取消修改、放弃并切换、重新加载都读同一个 d.busy，所以互相锁住。
   * beginFetch()：当前草稿存在、配置读得出来（不是 bad）、此刻没有别的在途（busy 为空）时占用并返回这份草稿，否则返回 null；占用时通知保存条与步骤里的控件（emitBusy）；通知抛错时先清掉这次占用（busy 回到空）再把错误抛出去，不留下没人释放的占用。
   * endFetch(d)：释放 beginFetch 返回的那份草稿的占用（只清自己占的 'fetch'，别人占的 'save' / 'info' 不动；草稿已被换掉也安全：只改传进来的那个对象），再通知。每条出口（成功、各种失败、回包作废）都要调。
   */
  // 第四个值 'sync'（#121 C4f-1，ODS 第 3 步「同步设置」的挂接 / 解除 / 登记并挂接三个动作）：与 'fetch' 同一种占用写法，只是种类不同、保存条的提示文字不同（正在更新同步任务…）；两个种类共用下面这一对内部函数，别处不直接改 d.busy。
  function claimBusy(kind) {
    const d = NS.state && NS.state.draft;
    if (!d || d.bad || d.busy) return null;
    d.busy = kind; d.confirmCancel = false;
    try { emitBusy(); } catch (e) {
      // 通知抛错（emitBusy 末尾的 refreshBar / refreshSwitch 没有保护）：调用方拿不到草稿、进不了自己的 finally，占用会永远留着——先把这次占用清掉再把错误抛出去；清掉之后再通知一次让控件恢复（这次再抛就吞掉，以第一次的错误为准）
      d.busy = null; try { emitBusy(); } catch (e2) { /* 以第一次的错误为准 */ }
      throw e;
    }
    return d;
  }
  function releaseBusy(d, kind) {
    if (!d || d.busy !== kind) return;
    d.busy = null;
    emitBusy();
  }
  const beginFetch = () => claimBusy('fetch');
  const endFetch = (d) => releaseBusy(d, 'fetch');
  /** beginSync / endSync：同步设置三个动作的占用与释放，规则同 beginFetch / endFetch（占用后调用方立刻进 try / finally，每条出口都调 endSync）。 */
  const beginSync = () => claimBusy('sync');
  const endSync = (d) => releaseBusy(d, 'sync');

  // ---------------------------------------------------------------- 保存版本
  /**
   * 保存成功回包（服务端 lifecycle.js 的 save-version 回包形状，两个成功分支都带 id / unchanged / config_rev / current_package_id）：
   * id 是这个模型，unchanged 是布尔，current_package_id 是正安全整数；config_rev 在 unchanged 时等于提交的 expected_config_rev（d.rev），新建版本时等于它加一。不满足就不能当成「保存成功」（保留原基线与草稿）。
   */
  function saveShapeOk(res, d) {
    const b = res.json;
    if (res.bad || !isObj(b)) return false;
    if (b.id !== d.modelId) return false;
    if (typeof b.unchanged !== 'boolean') return false;
    if (!Number.isSafeInteger(b.current_package_id) || b.current_package_id < 1) return false;
    if (!b.unchanged && !(Number.isSafeInteger(b.config_rev) && b.config_rev > 0)) return false;   // 新版本的 config_rev 要是正安全整数（提交值已是最大安全整数时 +1 会越界，等值检查本身挡不住）
    return b.config_rev === (b.unchanged ? d.rev : d.rev + 1);
  }
  // ---- 回调处理完成信号（C3d-2 开头小修第 0 条，codex 105RB 连续两轮在 U77 时序上出 HIGH → 集合级做法）
  // 「在跑的回调处理」计数：save() / editInfo() / submitInfo()（步骤里，经 track）从发请求起到每一个退出分支（过期丢弃 / 401 / 失败 / 成功）止都计入；
  // 保存成功分支触发的 shell.reload() 也计入（等它的取数落定）。whenSettled() 返回计数归零时兑现的 Promise（现在就是零则立即兑现）；
  // traceLog() 给测试看：每次 save / editInfo 一条 { op, method, url, seq, done }，done 在这次处理的所有退出分支都走完之后才置真——测试按方法 + 路径 + 序号确认「目标请求确实经过跟踪」、放行前 done 为假、whenSettled 之后 done 为真。
  // 重入安全（codex 105R2A）：runTracked 在调用处理函数**之前**递增计数（处理函数的同步前缀里——例如忙碌监听器——调 whenSettled / 重入 editInfo 都看得到这次处理），
  // 跟踪记录是本次调用自己的对象（作为参数传给处理函数，不经模块级变量），处理结束统一递减并置 done；内层重入被忙碌守卫拦下时不登记记录、也不影响外层。
  // 生产页面的跟踪记录只留最近 TRACE_KEEP 条（seq 单调递增）。
  const TRACE_KEEP = 200;
  let active = 0;
  let waiters = [];
  let traceSeq = 0;
  const trace = [];
  function enter() { active += 1; }
  function leave() {
    active -= 1;
    if (active === 0) { const w = waiters; waiters = []; for (const f of w) f(); }
  }
  const newEntry = (op) => ({ op, method: null, url: null, seq: -1, done: false });
  /** 处理通过各道守卫、真正要发请求时才把记录挂进跟踪表（被忙碌守卫拦下的重入调用不留记录）。 */
  function traceBegin(entry, method, url) {
    entry.method = method; entry.url = url; entry.seq = traceSeq++;
    trace.push(entry);
    if (trace.length > TRACE_KEEP) trace.splice(0, trace.length - TRACE_KEEP);
  }
  function settle(promise, entry) {
    const finish = () => { if (entry) entry.done = true; leave(); };
    return Promise.resolve(promise).then((v) => { finish(); return v; }, (e) => { finish(); throw e; });
  }
  /** 登记一次被跟踪的处理（计数此刻就加一）：promise 兑现 / 拒绝之后才算结束（entry 可空）。 */
  function track(promise, entry) {
    enter();
    return settle(promise, entry);
  }
  /** 跑一个被跟踪的异步处理：fn(entry) 里在通过守卫之后调 traceBegin(entry, …) 登记请求；同步抛错也照样递减。 */
  function runTracked(op, fn) {
    enter();   // 先递增再调用
    const entry = newEntry(op);
    let p;
    try { p = fn(entry); } catch (e) { p = Promise.reject(e); }
    return settle(p, entry);
  }
  function whenSettled() { return active === 0 ? Promise.resolve() : new Promise((res) => { waiters.push(res); }); }
  const traceLog = () => trace.map((e) => ({ op: e.op, method: e.method, url: e.url, seq: e.seq, done: e.done }));
  /** 保存前检查（第 5 步脚本登记，只留最近登记的一个）：函数返回草稿里的错误条数；登记一次长期有效，只依据 ModelPage.state。 */
  let saveCheck = null;
  function registerSaveCheck(fn) { if (typeof fn === 'function') saveCheck = fn; }
  function save() { return runTracked('save', doSave); }
  async function doSave(entry) {
    const d = NS.state.draft;
    if (!d || d.busy || !canSave(d)) return;
    // 保存前拦截：登记的检查函数返回草稿里的错误条数；有错误就不发请求、不进在途状态，切到第 5 步并在保存条写原因（提示留在草稿的 notice 里，切步骤重画保存条后仍在）
    if (saveCheck) {
      let errs = 0;
      try { errs = Number(saveCheck()) || 0; } catch (e) { errs = 0; }
      if (errs > 0) {
        d.notice = { kind: 'err', text: '有 ' + errs + ' 处错误，处理后才能保存' };
        d.confirmCancel = false;
        refreshBar();
        if (NS.shell && typeof NS.shell.setStep === 'function') NS.shell.setStep('save');
        return;
      }
    }
    const gen = core().currentGen();
    d.busy = 'save'; d.notice = null; d.confirmCancel = false;
    traceBegin(entry, 'POST', '/api/models/' + encodeURIComponent(String(d.modelId)) + '/save-version');
    emitBusy();
    // 体：expected_config_rev = 载入时的 config_rev；config 带载体列（标准配置 dim_config、ODS ods_config，见 configBody），config_mode 只在载体支持且草稿里改过它时才带（页面没有改配置方式的控件，配置方式恒为载入时的值，所以不带；ODS 恒不带）；不传 update_cycle（服务端按 scdType / updateStrategy 推导覆盖，传了也无效）
    const config = configBody(d);
    const res = await send('POST', '/api/models/' + encodeURIComponent(String(d.modelId)) + '/save-version', { expected_config_rev: d.rev, config });
    if (!alive(gen, d)) return;   // 第一个 await 之后：页面已清理 / 重新取数 / 切换了模型，回包作废
    if (res.unauthorized) { d.busy = null; d.notice = { kind: 'err', text: TEXT.authLost }; emitBusy(); return; }   // 401：authFetch 已登出；这份草稿若还在页面上，按钮恢复、给一句说明（不留在「正在保存…」）
    d.busy = null;
    const body = res.json;
    if (res.networkError) d.notice = { kind: 'err', text: TEXT.network };
    else if (res.ok) {
      if (!saveShapeOk(res, d)) d.notice = { kind: 'err', text: TEXT.badBody };
      else if (body.unchanged) {
        // 服务端确认「没有变化」：当前内容与已保存的版本一致，草稿作为新的基线（不再算有未保存的修改）；config_rev 不变
        d.base = clone(d.cur); d.baseMode = d.curMode;
        d.notice = { kind: 'ok', text: TEXT.unchanged };
        schedulePreview();
      } else {
        // 保存成功：以服务端为准重新取数（页面不显示本地推测的版本号）；提示语留到重新取数之后的新草稿上（pending 记下取数发起之后的代次，对不上就丢弃）
        emitBusy();
        core().refreshLeaveGuard();
        if (NS.shell && typeof NS.shell.reload === 'function') { const re = newEntry('reload'); traceBegin(re, 'GET', '/api/models/' + encodeURIComponent(String(d.modelId))); track(NS.shell.reload(), re).catch(() => {}); }   // 重新取数也计入：whenSettled 等它的取数落定
        pending = { modelId: d.modelId, gen: core().currentGen(), kind: 'ok', text: TEXT.saved };   // reload 同步走到 fetchPage（代次已加 1）才返回，此刻的代次就是这次取数的代次
        return;
      }
    } else if (res.status === 409 && isObj(body) && body.code === 'CONFIG_REV_STALE') {
      const cur = Number.isSafeInteger(body.current_config_rev) ? body.current_config_rev : null;
      d.notice = { kind: 'stale', text: '这个模型已被别人保存过' + (cur !== null ? '（当前配置版本 ' + cur + '）' : '') + '。你的修改还在页面上，可以先记下再重新加载。' };
    } else if (res.status === 403) {
      d.notice = { kind: 'forbidden', text: errText(res, '没有保存权限').replace(/[。.]$/, '') + '。你的修改还在页面上；重新加载会重新读取你的权限。' };
    } else d.notice = { kind: 'err', text: errText(res, '保存失败') };   // 400 / 404 / 其他 409 / 5xx：服务端给的原因原样显示（没有 error 字段时写状态码），修改还在页面上、可以重试
    emitBusy();   // 提示与按钮状态就地刷新（保存条）；不整页重画，焦点不丢
    core().refreshLeaveGuard();
  }
  function reloadDiscard() {
    if (isBusy()) return;   // 保存 / 编辑信息在途：重新加载会让在途回包失去当前页面代次，等回包落定再说（按钮此时也是禁用的，这里再核对一次）
    if (NS.shell && typeof NS.shell.reload === 'function') NS.shell.reload();
  }

  // ---------------------------------------------------------------- 编辑信息（PUT /api/models/:id，体只含被改的字段）
  /**
   * 返回 Promise：{ stale: true }（代次变了，调用方什么都不画）/ { ok: true } / { ok: false, text } / { ok: false, stale: 'value', text }（别人先改过这一项：已把模型行与小表单基线更新成服务器当前值、整页重画，小表单保持打开）。
   * 请求体 { [field]: value, expected_values: { [field]: 小表单基线 } }。
   * 成功：只用已发送、服务端 200 确认的值更新 ModelPage.state.model 的该字段，再整页重画页头与第 1 步（不重新取数：重新取数会清掉草稿）；草稿不受影响。
   */
  function editInfo(model, field, value, beforeRepaint) { return runTracked('info', (entry) => doEditInfo(entry, model, field, value, beforeRepaint)); }
  async function doEditInfo(entry, model, field, value, beforeRepaint) {
    const d = NS.state.draft;
    if (!d || d.busy || d.modelId !== model.id) return { ok: false, text: '现在不能编辑信息，请稍后再试。' };
    const gen = core().currentGen();
    d.busy = 'info';
    traceBegin(entry, 'PUT', '/api/models/' + encodeURIComponent(String(d.modelId)));
    emitBusy();
    // 预期旧值 = 小表单打开 / 上次收到「别人已改过」时的基线（d.info.base）在发请求这一刻的值；小表单已不在时退回页面上的模型行
    const expected = d.info && d.info.field === field ? d.info.base : str(model[field]);
    const res = await send('PUT', '/api/models/' + encodeURIComponent(String(d.modelId)), { [field]: value, expected_values: { [field]: expected } });
    if (!alive(gen, d)) return { stale: true };
    if (res.unauthorized) { d.busy = null; emitBusy(); return { ok: false, text: TEXT.authLost }; }   // 401：authFetch 已登出；按钮恢复、小表单里给一句说明
    d.busy = null;
    let out;
    if (res.networkError) out = { ok: false, text: TEXT.infoNetwork };
    else if (!res.ok && res.status === 409 && isObj(res.json) && res.json.code === 'MC_INFO_VALUE_STALE' && isObj(res.json.current_values) && hasOwn(res.json.current_values, field)
      && (res.json.current_values[field] === null || typeof res.json.current_values[field] === 'string') && Array.isArray(res.json.fields) && res.json.fields.length === 1 && res.json.fields[0] === field) {
      // 别人先改过这一项：输入框文字不动；页面上的模型行与小表单基线更新成服务器当前值，等用户确认后再点保存（不重新取数：会清掉草稿）
      if (!NS.state.model || NS.state.model.id !== d.modelId) out = { stale: true };
      else {
        const current = res.json.current_values[field];
        NS.state.model[field] = current;
        if (NS.sql && NS.sql.invalidateGenerated) NS.sql.invalidateGenerated(d.modelId);   // 表描述进脚本预览：缓存里的语句是别人改之前的
        const text = str(current) === '' ? TEXT.infoStaleEmpty : TEXT.infoStaleHead + str(current) + TEXT.infoStaleTail;
        if (d.info && d.info.field === field) { d.info.base = str(current); d.info.err = text; }
        out = { ok: false, stale: 'value', text };
      }
    } else if (res.ok) {
      if (res.bad || !isObj(res.json) || typeof res.json.message !== 'string') out = { ok: false, text: TEXT.infoBad };   // 服务端成功回包是 { message: '…' }（lifecycle.js 的 PUT）：缺 message 的 2xx 不能当成保存成功
      else if (!NS.state.model || NS.state.model.id !== d.modelId) out = { stale: true };   // 再核对一次：写页面状态之前，状态里的模型必须仍是发起时的这个；对不上就静默返回，不往任何表单里写文字
      else {
        NS.state.model[field] = value;
        if (NS.sql && typeof NS.sql.invalidateGenerated === 'function') NS.sql.invalidateGenerated(d.modelId);   // 现场生成的语句缓存里带着旧的中文描述 / 粒度：失效，右栏随整页重画重新生成
        out = { ok: true };
      }
    } else out = { ok: false, text: errText(res, '保存信息失败') };
    emitBusy();
    if (out.stale === true) return out;
    if (out.ok) {
      if (typeof beforeRepaint === 'function') beforeRepaint();   // 调用方先收起自己的展开状态，再整页重画
      if (NS.shell && typeof NS.shell.repaint === 'function') NS.shell.repaint('');
    } else if (out.stale === 'value' && NS.shell && typeof NS.shell.repaint === 'function') NS.shell.repaint('');   // 页头名称 / 表描述变了：整页重画（小表单保持打开，输入框文字取自草稿里的 info.text）
    return out;
  }

  // ---------------------------------------------------------------- 保存条
  /** 草稿忙碌（保存 / 编辑信息在途）时按钮不可点：重新加载会让在途回包失去页面代次。 */
  const lockedWhenBusy = (b, d) => { b.disabled = !!d.busy; return b; };
  function noticeContent(d) {
    const box = [];
    if (d.confirmCancel) {
      box.push(el('span', 'mp-notice-text', TEXT.cancelAsk));
      box.push(btn('mp-btn', '放弃', discard, 'cancel-confirm'));
      box.push(btn('mp-btn', '继续编辑', keepEditing, 'cancel-keep'));
      return box;
    }
    if (d.notice) {
      box.push(el('span', 'mp-notice-text', d.notice.text));
      if (d.notice.kind === 'stale' || d.notice.kind === 'forbidden') box.push(lockedWhenBusy(btn('mp-btn', '放弃修改并重新加载', reloadDiscard, 'stale-reload'), d));
    }
    return box;
  }
  /** 把保存条的文字、按钮可用状态与提示行刷新成当前草稿的样子（就地更新，不重画页面：输入框里的焦点不丢）。 */
  function refreshBar() {
    const s = ui;
    const d = NS.state && NS.state.draft;
    if (!s || !d || s.d !== d || !s.hint.isConnected) return;
    applyBar(s, d);
  }
  function applyBar(s, d) {
    const dirty = dirtyOf(d);
    s.hint.textContent = d.busy === 'save' ? TEXT.saving : (infoDirty(d) ? TEXT.infoOpen : (dirty ? TEXT.dirty : (d.noPkg ? TEXT.firstSave : TEXT.clean)));
    if (d.busy === 'fetch') s.hint.textContent = TEXT.fetching;   // ODS 获取源表结构在途（#121 C4e）
    if (d.busy === 'sync') s.hint.textContent = TEXT.syncing;   // ODS 同步设置的挂接 / 解除 / 登记在途（#121 C4f-1）
    s.save.disabled = !canSave(d) || !!d.busy;
    s.cancel.disabled = !dirty || !!d.busy || d.confirmCancel;
    while (s.box.firstChild) s.box.removeChild(s.box.firstChild);
    const items = noticeContent(d);
    for (const n of items) s.box.appendChild(n);
    s.box.hidden = items.length === 0;
    // 失败类提示（错误 / 版本已被别人推进 / 没有权限）用错误色并按 role=alert 播报；成功类与确认行是中性色、role=status
    const bad = !d.confirmCancel && !!d.notice && (d.notice.kind === 'err' || d.notice.kind === 'stale' || d.notice.kind === 'forbidden');
    s.box.className = bad ? 'mp-notice mp-notice-err' : 'mp-notice';
    s.box.setAttribute('role', bad ? 'alert' : 'status');
  }
  /**
   * 保存条（外壳在步骤条下方放它）：返回 DocumentFragment = 条本身（data-mp=savebar：文字 + 取消修改 + 保存版本）+ 其下的一行提示（data-mp=save-notice：保存结果 / 失败原因 / 取消确认）。
   * 标准配置与 ODS 有草稿，保存条随草稿变化；登记实现（没有草稿）、或配置读不出来（草稿 bad）时是静态的条（登记实现写「没有未保存的修改」，读不出来写「这个模型的配置没能读取，不能编辑」），两个按钮都禁用。
   */
  function saveBar(model, kind) {
    const frag = document.createDocumentFragment();
    const hasDraft = kind === 'standard' || kind === 'ods';   // 有草稿的页面类型（登记实现还没有草稿，仍是静态的条）
    const d0 = hasDraft ? ensure(model) : null;
    const d = d0 && !d0.bad ? d0 : null;   // 配置读不出来的草稿只给编辑信息用：保存条是静态的「不能编辑」
    const bar = mark(el('div', 'mp-savebar'), 'savebar');
    const hint = el('span', 'mp-hint', TEXT.clean);
    const cancelBtn = btn('mp-btn', '取消修改', d ? askCancel : null, d ? 'save-cancel' : '');
    const saveBtn = btn('mp-btn mp-btn-pri', '保存版本', d ? () => { save(); } : null, d ? 'save-version' : '');
    append(bar, hint, el('span', 'mp-sp'), cancelBtn, saveBtn);
    frag.appendChild(bar);
    if (!d) {
      cancelBtn.disabled = true; saveBtn.disabled = true;
      if (hasDraft) hint.textContent = TEXT.noEdit;
      ui = null;
      return frag;
    }
    const box = mark(el('div', 'mp-notice'), 'save-notice');
    box.setAttribute('role', 'status');
    frag.appendChild(box);
    ui = { d, hint, cancel: cancelBtn, save: saveBtn, box };
    applyBar(ui, d);   // 创建时条还没接进文档（refreshBar 会因 isConnected 跳过），直接按当前草稿状态设一次
    return frag;
  }
  function append(parent) { for (let i = 1; i < arguments.length; i++) { if (arguments[i]) parent.appendChild(arguments[i]); } return parent; }

  // ---------------------------------------------------------------- 清理与离开提醒
  // 清理：节流计时器、当前保存条与页头提醒；pending（保存成功后的提示）不在这里清——保存成功时 reload 先清理、之后才写 pending，下一份草稿创建时按代次取用或丢弃（ensure）。草稿本身由核心脚本的 clearState 置空（state.draft = null）。
  if (typeof NS.registerCleanup === 'function') NS.registerCleanup(() => { if (previewTimer) { clearTimeout(previewTimer); previewTimer = null; } ui = null; swUi = null; });
  // 离开提醒的判定函数：登记一次长期有效，只依据 ModelPage.state.draft（clearState 之后 draft 为空，自然为假）
  if (NS.core && typeof NS.core.setDirtyCheck === 'function') NS.core.setDirtyCheck(isDirty);

  NS.draft = Object.freeze({
    PREVIEW_MS, TEXT,
    canon, ensure, configFor, isDirty, isBusy, edit, setValue, changed, previewModel,
    saveBar, switchAskNode, askSwitch, editInfo, onBusy, beginFetch, endFetch, beginSync, endSync,
    info, openInfo, setInfoText, setInfoError, keepInfo, closeInfo, infoNorm,
    track, whenSettled, traceLog, rememberNotice, registerDirtySource, registerSaveCheck,
    reloadDiscard,   // 「放弃修改并重新加载」（保存条版本冲突提示里的同一个函数）；第 6 步在草稿有未保存修改时的「重新加载」走它（#121 C3f-2b）
    refreshBar,   // 只读刷新保存条（第 3 步默认勾选放回保存失败的提示之后用，#121 C3e-1a 修订 5）
  });
})();

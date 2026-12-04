// ==================== 模型页：核心（地址参数 / 取数 / 分支 / 状态对象 / 摘要 / 提醒）====================
// #121 C3a-3：新模型页（Model_Workbench.html）的第一个脚本。经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂东西：
//   ModelPage.core            本文件的全部对外函数（shell 取用）
//   ModelPage.state           状态对象 { model, abilities, draft, gen }（draft 由 model-page-draft.js 在开发视角创建 / 写入，形状见该文件头；clearState 置空；离开提醒的判定函数 isDirty 只读它）；
//                             新建页（model-page-new.js，#121 C3d-3）另在它上面挂 newForm（新建表单的状态，形状见该文件「状态」一节）：不在下面 state 的初始对象里，由它自己登记的清理函数在 clearState 时置空，它自己管 beforeunload 监听
//   ModelPage.clearState()    状态对象恢复初始值，gen 加 1（让进行中的取数作废），并让各模块登记的清理函数依次执行（本文件登记的那一个只移除 beforeunload 监听，不动离开提醒的判定函数）
//   ModelPage.registerCleanup 登记清理函数
// 规则：
//   · 能力（edit / operate）只决定「显示什么、禁用什么」，不替服务端拒绝请求；写接口各自在服务端判权。
//   · 每次取数 gen 加 1；异步结果回来时与发起时的 gen 不同就丢弃（两道：fetchPage 返回前一道；外壳应用结果之前再核对返回对象里的 gen 一道）。clearState 也把 gen 加 1：请求进行中被清理（重新取数、进入「未找到」、以后别的模块调用）时，旧结果回来代次对不上就被丢弃。
//     gen 只增不归零：归零后「清理 → 再取数」会让新旧两次取数拿到同一个代次，过期比对就失效了。
//   · 离开提醒：setDirtyCheck 登记的判定函数长期有效、不随 clearState 重置，它只依据 ModelPage.state 判断（状态清空后自然为假）。
//   · 页面里展示用的文字一律交给 shell 用 textContent 写入；本文件只产出字符串与数据，不碰 DOM（离开提醒的 beforeunload 监听除外）。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const MODE_ALIAS = Object.freeze({ edit: 'dev' });
  const freezeAll = (list) => Object.freeze(list.map((x) => Object.freeze(x)));
  const TABS = Object.freeze({
    full: freezeAll([{ key: 'sql', label: '完整 SQL' }, { key: 'fields', label: '字段口径' }, { key: 'sources', label: '来源关联' }, { key: 'history', label: '变更历史' }]),
    placeholder: freezeAll([{ key: 'info', label: '占位说明' }, { key: 'history', label: '变更历史' }]),
    ods: freezeAll([{ key: 'source', label: '来源' }, { key: 'columns', label: '字段对照' }, { key: 'script', label: '脚本' }, { key: 'history', label: '变更历史' }]),   // #121 C4c：ods 与 odscustom 共用
  });
  const STEPS = Object.freeze({
    standard: freezeAll([{ key: 'grain', label: '粒度与主键' }, { key: 'sources', label: '来源与关联' }, { key: 'fields', label: '字段口径' }, { key: 'rules', label: '取数规则' }, { key: 'save', label: '检查与保存' }, { key: 'accept', label: '验收上线' }]),
    custom: freezeAll([{ key: 'info', label: '基本信息' }, { key: 'scripts', label: '脚本' }, { key: 'save', label: '检查与保存' }, { key: 'accept', label: '验收上线' }]),
    ods: freezeAll([{ key: 'source', label: '来源登记' }, { key: 'columns', label: '字段对照' }, { key: 'sync', label: '同步设置' }, { key: 'save', label: '检查与保存' }, { key: 'accept', label: '验收上线' }]),   // #121 C4c：只有 ods（登记实现的 ODS 没有开发视角，也就没有步骤）
  });
  const ACCEPT_TEXT = Object.freeze({ pass: '验收通过', warn: '验收通过（有提醒）', stale: '需复验', none: '未验收', fail: '验收未通过' });
  const DWD_UPDATE_NAME = Object.freeze({ FULL_OVERWRITE: '每日全量覆盖', INCREMENTAL_APPEND: '增量追加', PARTITION_OVERWRITE: '分区覆盖' });
  const CYCLE_NAME = Object.freeze({ df: '每日全量覆盖', di: '增量追加', dp: '分区覆盖' });
  const DIM_CYCLE_NAME = Object.freeze({ df: '每日全量', di: '每日增量', dp: '分区覆盖' });
  const ODS_SYNC_NAME = Object.freeze({ df: '每日全量', di: '每日增量', da: '每日累积' });
  const SCD_NAME = Object.freeze({ SCD1: '覆盖更新', SCD2: '保留历史', HYBRID: '按字段混合保留历史' });

  // ---------------------------------------------------------------- 小工具
  const hasOwn = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
  const hasValue = (v) => v !== null && v !== undefined && String(v).trim() !== '';
  const pick = (map, key) => (hasValue(key) && hasOwn(map, key) ? map[key] : null);
  const isFlagOn = (v) => v === true || Number(v) === 1;

  // ---------------------------------------------------------------- 状态对象与清理
  const state = { model: null, abilities: null, draft: null, pageState: null, gen: 0 };
  const cleanups = [];
  function registerCleanup(fn) { if (typeof fn === 'function') cleanups.push(fn); }
  // 调用方的责任：clearState 之后要接着重新取数或重画。进行中的取数被它作废后不会再画任何东西（shell 的 reload 拿到 stale 就返回），
  // 只清理不重画的话，页面会停在清理前的样子（取数进行中则停在加载骨架）。
  function clearState() {
    state.model = null; state.abilities = null; state.draft = null; state.pageState = null;
    state.gen += 1;   // 只增不归零：进行中的取数结果回来时代次对不上，会被丢弃
    for (const fn of cleanups.slice()) {
      try { fn(); } catch (e) { console.error('[model-page] 清理函数出错', e); }
    }
  }

  // ---------------------------------------------------------------- 离开提醒的挂点（C3d 起有可编辑控件，这里只留挂点：有未保存修改时才注册 beforeunload）
  // 契约：判定函数登记一次长期有效，clearState 不会重置它（每次取数前都会 clearState，重置的话脚本加载时登记的函数第一次取数就丢了）。
  // 所以它必须只依据 ModelPage.state（例如 state.draft）来判断：clearState 把状态清空后它自然返回假。
  let dirtyCheck = () => false;
  function setDirtyCheck(fn) { dirtyCheck = typeof fn === 'function' ? fn : () => false; }
  function hasUnsaved() { try { return !!dirtyCheck(); } catch (e) { return false; } }
  function onBeforeUnload(ev) {
    if (!hasUnsaved()) return;
    ev.preventDefault();
    ev.returnValue = '';
  }
  function refreshLeaveGuard() {
    window.removeEventListener('beforeunload', onBeforeUnload);
    if (hasUnsaved()) window.addEventListener('beforeunload', onBeforeUnload);
  }
  registerCleanup(() => { window.removeEventListener('beforeunload', onBeforeUnload); });

  // ---------------------------------------------------------------- 地址参数
  /** 查询串 → [[键, 值]]（保持出现顺序，键与值都按 URL 规则解码）。 */
  function queryPairs(search) {
    const raw = String(search || '').replace(/^\?/, '');
    if (!raw) return [];
    return raw.split('&').filter(Boolean).map((piece) => {
      const i = piece.indexOf('=');
      const dec = (s) => { try { return decodeURIComponent(s.replace(/\+/g, ' ')); } catch (e) { return s; } };
      return i < 0 ? [dec(piece), ''] : [dec(piece.slice(0, i)), dec(piece.slice(i + 1))];
    });
  }
  function queryGet(search, key) {
    const hit = queryPairs(search).find((p) => p[0] === key);
    return hit ? hit[1] : null;
  }
  /** 改写（或追加）一个参数，其余片段原样保留（不重新编码；连续 & 之间与末尾的空片段也保留），重复的同名参数只留第一处。 */
  function setQueryParam(search, key, value) {
    const raw = String(search || '').replace(/^\?/, '');
    const pieces = raw ? raw.split('&') : [];
    const keyOf = (piece) => { const i = piece.indexOf('='); const k = i < 0 ? piece : piece.slice(0, i); try { return decodeURIComponent(k.replace(/\+/g, ' ')); } catch (e) { return k; } };
    const out = [];
    let done = false;
    for (const piece of pieces) {
      if (keyOf(piece) !== key) { out.push(piece); continue; }
      if (!done) { out.push(encodeURIComponent(key) + '=' + encodeURIComponent(value)); done = true; }
    }
    if (!done) out.push(encodeURIComponent(key) + '=' + encodeURIComponent(value));
    return '?' + out.join('&');
  }
  /** 用 history.replaceState 改地址里的一个参数：不产生历史记录，id 与不认识的参数原样留着。 */
  function replaceQueryParam(key, value) {
    const next = setQueryParam(location.search, key, value);
    if (next !== location.search) history.replaceState(history.state, '', location.pathname + next + location.hash);
  }
  /** 模型编号的校验：纯数字、正的安全整数 → 数值，否则 null（地址里的 id 与伴生表的主表链接共用这一条）。 */
  function positiveId(raw) {
    const s = String(raw === null || raw === undefined ? '' : raw);
    const n = Number(s);
    return /^\d+$/.test(s) && Number.isSafeInteger(n) && n >= 1 ? n : null;
  }
  /** 解析地址：id 没有 = 新建；不是正整数 = 非法（页面按「未找到」处理）；mode 的别名在这里折算。 */
  function parseLocation(search) {
    const idRaw = queryGet(search, 'id');
    let idState = 'new'; let id = null;
    if (idRaw !== null) {
      const n = positiveId(idRaw);
      if (n !== null) { idState = 'ok'; id = n; } else idState = 'invalid';
    }
    const modeRaw = queryGet(search, 'mode');
    const modeNorm = hasOwn(MODE_ALIAS, modeRaw) ? MODE_ALIAS[modeRaw] : modeRaw;
    return { idState, id, modeRaw, wantMode: modeNorm === 'dev' ? 'dev' : 'view', tab: queryGet(search, 'tab'), step: queryGet(search, 'step') };
  }

  // ---------------------------------------------------------------- 取数
  async function getJson(url) {
    try {
      const res = await authFetch(url);
      if (res === null) return { unauthorized: true };
      if (!res.ok) return { ok: false, status: res.status };
      try { return { ok: true, status: res.status, body: await res.json() }; } catch (e) { return { ok: false, status: res.status, bad: true }; }
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  /**
   * 并行取模型与本人对它的两种能力。返回 { stale } / { status: 'unauthorized' | 'notfound' | 'error', gen } / { status: 'ok', model, abilities, permFailed, gen }（gen = 本次取数的代次）。
   * 代次比对有两道：core 在返回前一道（过期返回 { stale: true }）；外壳在拿到结果、应用之前再核对 res.gen 与当前代次一道（返回之后到外壳恢复之间别的回调可能已发起新一轮取数）。
   *   · 模型接口 404 或行已软删除 → notfound（此时不看能力接口的结果）；其他失败（含 200 但回包不是对象、或 id 与请求不一致）→ error；
   *   · 模型正常而能力接口没读到 → 按「两种能力都没有」处理，permFailed 为真，不整页报错。「读到了」要同时满足：
   *     回包是非数组对象且 id 与请求一致；abilities 是非数组对象；abilities.edit 与 abilities.operate 都是布尔值；
   *   · authFetch 在 401 时返回 null 并登出：拿到就停止（unauthorized），不报错。
   */
  const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  // 严格相等：两个接口返回的 id 都是 JSON 数字，请求的 id 也是数字；不做类型转换（true、'1'、[1] 这类值不算）
  const bodyIdIs = (body, id) => isPlainObject(body) && body.id === id;
  /** 当前代次（只读）：外壳发起取数后立即记下，供「应用结果之前」的第二道比对用。 */
  const currentGen = () => state.gen;
  async function fetchPage(id) {
    const gen = ++state.gen;
    const out = (r) => ({ ...r, gen });   // 每一种非过期的返回都带上本次的代次，外壳在应用结果之前再核对一次
    const base = '/api/models/' + id;
    const [m, p] = await Promise.all([getJson(base), getJson(base + '/page-state')]);
    if (gen !== state.gen) return { stale: true };   // 第一道比对：返回之前（外壳还有第二道：拿到结果、应用之前，见 model-page-shell.js 的 reload）
    if (m.unauthorized || p.unauthorized) return out({ status: 'unauthorized' });
    if (m.status === 404) return out({ status: 'notfound' });
    if (!m.ok || !bodyIdIs(m.body, id)) return out({ status: 'error' });
    if (isFlagOn(m.body.is_deleted)) return out({ status: 'notfound' });
    const ab = p.ok && bodyIdIs(p.body, id) && isPlainObject(p.body.abilities) ? p.body.abilities : null;
    const permFailed = !(ab && typeof ab.edit === 'boolean' && typeof ab.operate === 'boolean');
    const abilities = permFailed ? { edit: false, operate: false } : { edit: ab.edit === true, operate: ab.operate === true };
    // 第 6 步「验收上线」读的整份 page-state（package / online_gate / latest_acceptance）：只在回包是这个模型的普通对象时放进页面状态，读不到就是 null（第 6 步据此写「没能读取上线状态」）；这里不解释、不推算
    const pageState = p.ok && bodyIdIs(p.body, id) ? p.body : null;
    state.model = m.body;
    state.abilities = abilities;
    state.pageState = pageState;
    return out({ status: 'ok', model: m.body, abilities, permFailed, pageState });
  }

  // ---------------------------------------------------------------- 分支
  /**
   * standard / custom / ods / odscustom / ads / companion / unsupported。顺序：伴生表（companion_of 有值）→ 分层（转大写后比较）→ 配置方式。
   * 伴生表只看 companion_of（服务端拒绝对伴生表写入看的也只是它）：companion_of 为空的 DWD / DIM 行，config_mode 不是 custom 就一律按标准配置，
   * 不管 config_mode 写的是 companion 还是别的值。
   * ODS（#121 C4c）：config_mode 是 custom（登记实现）→ odscustom，其余（含空、standard、别的值）→ ods。
   */
  function layerOf(model) { return String(model.layer === null || model.layer === undefined ? '' : model.layer).toUpperCase(); }
  function classify(model) {
    if (hasValue(model.companion_of)) return 'companion';
    const layer = layerOf(model);
    if (layer === 'ODS') return model.config_mode === 'custom' ? 'odscustom' : 'ods';
    if (layer === 'ADS') return 'ads';
    if (layer === 'DWD' || layer === 'DIM') {
      if (model.config_mode === 'custom') return 'custom';
      return 'standard';
    }
    return 'unsupported';
  }
  // 按用途拆开的判定（#121 C4c：原来的 isConfigKind 在五处各表示一个意思，ods 进来之后各处的答案不同，所以拆成下面几个，每个调用点按自己的意思取用）：
  //   hasFullTabs     查看视角用「完整 SQL / 字段口径 / 来源关联 / 变更历史」这套页签（DWD / DIM 的标准配置与登记实现）
  //   isOdsKind       ODS 的两种页面（标准 / 登记实现）：用 ODS 的页签表、ODS 的摘要
  //   hasDevView      有开发视角（有步骤、有保存条的可能）：标准配置、DWD / DIM 登记实现、ODS 标准；登记实现的 ODS 没有
  //   hasAcceptMark   页头有验收标记（能验收上线）：上面三种加登记实现的 ODS
  //   hasConfigSummary 摘要是「粒度 / 主键 / 行数 / 最近数据写入 / 更新方式」那一套（DWD / DIM）
  const hasFullTabs = (kind) => kind === 'standard' || kind === 'custom';
  const isOdsKind = (kind) => kind === 'ods' || kind === 'odscustom';
  const hasDevView = (kind) => hasFullTabs(kind) || kind === 'ods';
  const hasAcceptMark = (kind) => hasDevView(kind) || kind === 'odscustom';
  const hasConfigSummary = (kind) => hasFullTabs(kind);
  const tabsFor = (kind) => (hasFullTabs(kind) ? TABS.full : (isOdsKind(kind) ? TABS.ods : TABS.placeholder));
  const stepsFor = (kind) => (hasDevView(kind) ? STEPS[kind] : []);
  const firstValid = (items, key) => (items.find((x) => x.key === key) || items[0] || { key: '' }).key;

  /**
   * 算出这个模型这次该怎么显示：视角、页签、步骤，以及地址里的 mode 是否要改写。
   *   · 占位类页面（ads / companion / unsupported）与登记实现的 ODS（odscustom）一律只有查看；
   *   · 标准 / 登记实现（DWD / DIM）与 ODS：有任一种能力才能进开发视角，两种都没有就降为查看（ODS 的规则与标准配置相同）；
   *   · 地址里要的是开发（含别名 edit）而实际落在别的视角，或写的是别名 edit，就要把地址里的 mode 改写成实际视角；
   *     例外：能力接口没读到时不按「实际视角」改写，只把别名 edit 改写成 dev（见 rewriteMode 处的说明）；这条例外只对有开发视角的页面类型，odscustom 不管有没有读到能力都按查看改写；
   *   · devUnsupported：地址里要开发视角、但这个页面类型根本没有开发视角（现在只有 odscustom）——外壳据此在页头写一行说明；和 downgraded（有开发视角、只是这个人没有能力）分开。
   */
  function resolveView(info, model, abilities, permFailed) {
    const kind = classify(model);
    const canDev = hasDevView(kind) && !!(abilities.edit || abilities.operate);
    const requestedDev = info.wantMode === 'dev';
    const mode = requestedDev && canDev ? 'dev' : 'view';
    const tabs = tabsFor(kind), steps = stepsFor(kind);
    return {
      kind, mode, canDev,
      tab: firstValid(tabs, info.tab), step: steps.length ? firstValid(steps, info.step) : '',
      tabs, steps,
      // 能力没读到（permFailed）时不按「实际视角」改写地址：这是一次读取失败，不是「没有权限」的结论；地址里写的是 dev 就留着，
      // 点「重试」读到能力后就回到开发视角。写的是别名 edit 时仍改写成 dev（保留「要的是开发」这个意图，别名不留在地址里）。
      rewriteMode: permFailed && hasDevView(kind)
        ? (requestedDev && info.modeRaw === 'edit' ? 'dev' : null)
        : (requestedDev && info.modeRaw !== mode ? mode : null),
      downgraded: requestedDev && hasDevView(kind) && !canDev && !permFailed,
      devUnsupported: requestedDev && kind === 'odscustom',
    };
  }

  // ---------------------------------------------------------------- 页头文字
  /** 状态徽章的文字：基础部分取 MODEL_STATUS_MAP（model-status.js），再拼版本号或「迁移前」字样。样式类由 shell 经 mdcStatusClass 取，不在这里拼。 */
  function statusText(model) {
    const status = model.status;
    const base = hasValue(status) && hasOwn(MODEL_STATUS_MAP, status) ? MODEL_STATUS_MAP[status] : String(status === null || status === undefined ? '' : status);
    if (status !== 'ONLINE') return base;
    if (!hasValue(model.online_rev)) return base + '（迁移前，版本未记录）';
    return hasValue(model.companion_of) ? '随主表 v' + model.online_rev + ' 上线' : base + ' v' + model.online_rev;
  }
  /** 验收标记：{ state, text, style: 'badge' | 'tag' }；acceptance 为 null（服务端计算失败）、不是五个取值之一、或不是能验收上线的页面（DWD / DIM / ODS，含登记实现；ADS、伴生表、不认识的分层没有）→ null。 */
  function acceptanceMark(model, kind) {
    if (!hasAcceptMark(kind)) return null;
    const acc = model.acceptance;
    const st = acc && typeof acc === 'object' ? acc.state : null;
    if (!hasValue(st) || !hasOwn(ACCEPT_TEXT, st)) return null;
    return { state: st, text: ACCEPT_TEXT[st], style: st === 'stale' || st === 'none' ? 'tag' : 'badge' };
  }
  const titleOf = (model) => (hasValue(model.table_comment) ? String(model.table_comment) : String(model.table_name === null || model.table_name === undefined ? '' : model.table_name));

  // ---------------------------------------------------------------- 摘要行
  function configOf(model) {
    let c = model.dim_config;
    if (typeof c === 'string') { try { c = JSON.parse(c); } catch (e) { c = null; } }
    return c && typeof c === 'object' ? c : null;
  }
  const textOrNull = (v) => (hasValue(v) ? String(v).trim() : null);
  const na = (label, text) => ({ label, value: null, na: text });
  /**
   * 摘要行各项：{ label, value, mono, na }。value 为 null 时显示 na 里的字（「未填写」「未取到」），用次要文字色。
   *   DWD 标准：粒度 = dwdConfig.dataGranularity，主键 = dwdConfig.primaryKeys（「 + 」连接），更新方式 = dwdConfig.updateStrategy 的中文名；
   *   DIM 标准：粒度 = grain_note，主键 = scdConfig.businessKey + scdConfig.versionKey（源字段名；转目标字段名的规则未定），更新方式 = 更新周期 + SCD 类型；
   *   登记实现：粒度 = grain_note，主键 = pk_note，更新方式 = update_cycle；
   *   ADS（#121 C3c-3）：只有「粒度」（grain_note）「主键」（pk_note）两项，没填显示「未填写」，不显示行数与最近数据写入（ADS 不在平台验收）；
   *   ODS（#121 C4c，标准与登记实现相同）：源系统（source_system）、源表（source_table，等宽）、同步方式（update_cycle：df 每日全量、di 每日增量、da 每日累积，其余原样）、最近数据写入、行数；前三项没填显示「未填写」，后两项这一段取不到，固定「未取到」；
   *   其余（伴生表 / 不认识的分层）：只有「行数」「最近数据写入」两项；行数与最近写入这一段取不到，固定「未取到」。
   */
  function summaryItems(model, kind) {
    const rows = na('行数', '未取到'), last = na('最近数据写入', '未取到');
    // ADS 只在平台登记、不在平台验收：摘要只有「粒度」「主键」（grain_note / pk_note，没填显示「未填写」），不显示行数与最近数据写入
    if (kind === 'ads') return [{ label: '粒度', value: textOrNull(model.grain_note), mono: false, na: '未填写' }, { label: '主键', value: textOrNull(model.pk_note), mono: true, na: '未填写' }];
    if (isOdsKind(kind)) {
      return [
        { label: '源系统', value: textOrNull(model.source_system), mono: false, na: '未填写' },
        { label: '源表', value: textOrNull(model.source_table), mono: true, na: '未填写' },
        { label: '同步方式', value: pick(ODS_SYNC_NAME, model.update_cycle) || textOrNull(model.update_cycle), mono: false, na: '未填写' },
        last, rows,
      ];
    }
    if (!hasConfigSummary(kind)) return [rows, last];
    const cfg = configOf(model);
    let grain = null, pk = null, update = null;
    if (kind === 'custom') {
      grain = textOrNull(model.grain_note); pk = textOrNull(model.pk_note); update = pick(CYCLE_NAME, model.update_cycle) || textOrNull(model.update_cycle);
    } else if (layerOf(model) === 'DWD') {
      const dc = cfg && cfg.dwdConfig && typeof cfg.dwdConfig === 'object' ? cfg.dwdConfig : null;
      grain = dc ? textOrNull(dc.dataGranularity) : null;
      pk = dc && Array.isArray(dc.primaryKeys) ? textOrNull(dc.primaryKeys.map((k) => String(k).trim()).filter(Boolean).join(' + ')) : null;
      const strategy = dc ? (hasValue(dc.updateStrategy) ? dc.updateStrategy : 'FULL_OVERWRITE') : null;
      update = (strategy !== null ? pick(DWD_UPDATE_NAME, strategy) || String(strategy) : null) || pick(CYCLE_NAME, model.update_cycle) || textOrNull(model.update_cycle);
    } else {
      const sc = cfg && cfg.scdConfig && typeof cfg.scdConfig === 'object' ? cfg.scdConfig : null;
      grain = textOrNull(model.grain_note);
      pk = sc ? textOrNull([sc.businessKey, sc.versionKey].filter(hasValue).map((k) => String(k).trim()).join(' + ')) : null;
      const parts = [pick(DIM_CYCLE_NAME, model.update_cycle) || textOrNull(model.update_cycle), sc ? pick(SCD_NAME, sc.scdType) || textOrNull(sc.scdType) : null].filter(Boolean);
      update = parts.length ? parts.join('，') : null;
    }
    return [
      { label: '粒度', value: grain, mono: false, na: '未填写' },
      { label: '主键', value: pk, mono: true, na: '未填写' },
      rows, last,
      { label: '更新方式', value: update, mono: false, na: '未填写' },
    ];
  }

  // ---------------------------------------------------------------- 提醒条
  // 前两条规则（范围说明首句、验收状态）与目录页抽屉速览共用，只写一份在 ModelCatalogCore（model-catalog-core.js：scopeFirstSentence / scopeNoteAlert / recheckAlertByState）；
  // 下面三个函数名字、参数、导出不变，函数体改为调用共享的那一份。页面里 model-catalog-core.js 排在本文件之前（verify-model-page-static.js 钉着顺序）；
  // 取用放在调用时而不是加载时（别的守卫在没有目录页核心的沙箱里加载本文件）；取不到就抛出说明原因的错误，不静默。
  function sharedCore() {
    const c = typeof window !== 'undefined' ? window.ModelCatalogCore : undefined;
    if (!c || typeof c.scopeFirstSentence !== 'function' || typeof c.scopeNoteAlert !== 'function' || typeof c.recheckAlertByState !== 'function') {
      throw new Error('[model-page] 没有加载 model-catalog-core.js（或版本过旧）：页头提醒规则取自 ModelCatalogCore，页面须先加载它再加载 model-page-core.js');
    }
    return c;
  }
  /** 首句：到第一个句号（含）、分号或换行为止。切法在 ModelCatalogCore.scopeFirstSentence。 */
  function firstSentence(text) {
    return sharedCore().scopeFirstSentence(text);
  }
  // 规则按优先级排成列表，取第一条成立的；后续提交（迁移不一致、版本包缺失等）往列表里追加规则即可。
  function scopeNoteAlert(model) {
    return sharedCore().scopeNoteAlert(model);
  }
  // 先用本页的 acceptanceMark 判这一页有没有验收标记（hasAcceptMark），文字与 { text, need } 的构造来自共享的那一份。
  function recheckAlert(model, kind) {
    const mark = acceptanceMark(model, kind);
    if (!mark) return null;
    return sharedCore().recheckAlertByState(mark.state);
  }
  // ③ 表描述已改（#121 C4c，方案 §3.7.2）：标准配置（DWD / DIM）与 ODS 的当前版本包记录了表描述（page-state 的 package.table_comment，非空），而且与模型行现在的表描述不同。
  //   两边都按「null 与空串相同」比较；包里的表描述为空 = 来源未知，不提醒；page-state 没读到（null）不提醒。登记实现（custom / odscustom）、ADS、伴生表不适用。
  const commentOf = (v) => (v === null || v === undefined ? '' : String(v));
  //   ③ ④ 都先核 page-state 的当前包编号等于模型行的当前包编号（两边都是数字才比；不等或任一不是数字不提醒）：page-state 与模型行是两次取数，包指针在两次之间换过时，不拿别的包的信息给这一版配提醒。
  const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
  const samePackage = (model, pkg) => isNum(pkg.id) && isNum(model.current_package_id) && pkg.id === model.current_package_id;
  function commentChangedAlert(model, kind, pageState) {
    if (kind !== 'standard' && kind !== 'ods') return null;
    const pkg = isPlainObject(pageState) && isPlainObject(pageState.package) ? pageState.package : null;
    if (!pkg || !samePackage(model, pkg) || typeof pkg.table_comment !== 'string' || pkg.table_comment === '') return null;
    return pkg.table_comment !== commentOf(model.table_comment) ? { text: '表描述已修改，下次保存版本时写入脚本', need: false } : null;
  }
  // ④ 迁移时另存了旧文件原样包（#121 C4c）：当前包是迁移时按配置生成的（package.origin = migration_generated），且这个模型有 migration_legacy_files 的版本包（page-state 的 legacy_package_id）。不分页面类型；page-state 没读到不提醒。
  function legacyFilesAlert(model, kind, pageState) {
    const pkg = isPlainObject(pageState) && isPlainObject(pageState.package) ? pageState.package : null;
    if (!pkg || !samePackage(model, pkg) || pkg.origin !== 'migration_generated' || !Number.isSafeInteger(pageState.legacy_package_id) || pageState.legacy_package_id <= 0) return null;
    return { text: '迁移前的脚本文件与按配置生成的结果不同，旧文件已另存，可在变更历史查看', need: false };
  }
  const ALERT_RULES = [scopeNoteAlert, recheckAlert, commentChangedAlert, legacyFilesAlert];
  /** pageState：页面状态里的整份 page-state 回包（外壳传 ui.pageState）；没读到是 null，③ ④ 不成立，不报错。 */
  function pickAlert(model, kind, pageState) {
    for (const rule of ALERT_RULES) {
      const hit = rule(model, kind, pageState);
      if (hit) return hit;
    }
    return null;
  }

  // ---------------------------------------------------------------- 导出
  NS.state = state;
  NS.clearState = clearState;
  NS.registerCleanup = registerCleanup;
  NS.core = Object.freeze({
    TABS, STEPS,
    parseLocation, positiveId, replaceQueryParam, setQueryParam, queryGet,
    fetchPage, currentGen, classify, resolveView,
    statusText, acceptanceMark, titleOf, layerOf, summaryItems, pickAlert, firstSentence,
    setDirtyCheck, hasUnsaved, refreshLeaveGuard,
    hasValue,
  });
})();

// ==================== 模型页：开发视角第 3 步「字段口径」（#121 C3e，本文件目前是「字段映射」；「派生口径」在后续提交接入）====================
// #121 C3e-1a：新模型页（Model_Workbench.html）的脚本，在 model-page-steps.js 之后、model-page-new.js 之前加载（外壳取用 ModelPage.stepFields.mount）。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 stepFields。
// 数据位置（配置里的数组，条目顺序就是数组顺序）：
//   · DWD：顶层 selectedFields；DIM：scdConfig.fieldMappings，同时维护 scdConfig.trackFields（已选字段的 srcField 列表，顺序同 fieldMappings）；
//   · 条目键 srcField / targetField / dataType / comment / scdStrategy（旧页面的 getSelectedFieldMappings，旧页面已删除；见本次切换提交之前的版本，如 ef762254；N0 生产样本另有记录）；addedAt / modifiedAt 是服务端保存时重盖的（field-timestamps.js），页面不写也不删；不认识的键原样保留。
// srcField 的写法（先核再定，依据）：
//   · 主表字段：不带别名前缀（N0 生产样本 selectedFields 106 项全是 "ContractID" 这类光秃秃的列名，N0:468–1308；DWD 生成器 resolveFieldExpr，model-script-gen.js:404–407：srcField 不含「.」时补主表别名）；
//   · DWD 关联表字段：写成「别名.列名」（srcField 含「.」时生成器原样使用；本机库旧快照里模型 52 的 9 项都是这样写的，如 di_sign.DataItemName；查看视角的分类 model-page-sql.js categoryMap :292–293 也只认 srcField 里的「.」）；
//     生成器另认条目上的 sourceAlias 键（model-script-gen.js:405），但没有任何样本、categoryMap 也不读它，所以新勾选的字段不写它；读到已有的 sourceAlias 时只把它当关联表字段显示、原样保留；
//   · DIM：生成器只对主表字段稳妥——全量 / 增量脚本按条目的 sourceTable 键取别名（model-script-gen.js:854、967、1210、1261、1462），但 FDL 脚本一律写 c. / nc. 主表别名（:1629、:1788、:1869），不认 sourceTable；
//     所以 DIM 只加载主表字段，不提供关联表字段勾选（硬要求 11：生成器不完整消费的键不做控件）；已有条目带 sourceTable 时按关联表字段显示、原样保留。
// 规则：控件改的是草稿（ModelPage.state.draft.cur），每次改动经 ModelPage.draft.edit 统一收尾（保存条、草稿预览、离开提醒）；草稿是唯一状态——这里的界面状态（分段、搜索、筛选、已加载的来源表字段）不进配置，放在模块里按草稿对象存（草稿一换自然作废）；
//   · 回到基线就不脏：改了又改回、取消勾选又勾回（内容与基线条目相同时放回基线原位置）都要让草稿与基线逐字相同；基线里缺的键不因为「显示了默认值」就写进去；
//   · 取来源表字段不写草稿（唯一例外：默认勾选，「待做」再落地——主表回包到达时只标记，第 3 步挂载且草稿不在保存途中时才做；基线与当前草稿都没有已选字段、且这份草稿没做过才做，至多一次；见 runPendingDefault）；每个回包先核对代次、草稿身份与这次请求还是当前的；
//   · 本次编辑里取消勾选的基线条目留一行未勾选的行，勾回时恢复基线里那一项的全部键、放回基线原位置（不看来源表注释）；基线里没有的字段勾选才追加到末尾；
//   · 字段配置形状不对、或 DIM 旧格式（只有 trackFields）时整步只读（shapeProblem）；
//   · 本地提示（目标字段为空 / 重名 / 格式不对）只提示不拦保存（硬要求 6）；保存 / 编辑信息在途时所有可改的控件（data-lock）禁用；
//   · DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const SYSTEM_FIELDS = Object.freeze(['CreateDate', 'UpdateDate', 'CreateUserID', 'UpdateUserID', 'State', 'FlowTypeID', 'ChangeID']);   // 业务系统的审计字段名单（旧页 renderTrackFields :4094；F2：新加载字段时默认不勾）
  const ETL_PREFIXES = Object.freeze(['dw_', 'etl_']);   // 数仓自动生成的字段前缀（旧页 :4097）
  const TARGET_RE = /^[a-z_][a-z0-9_]*$/;
  const DEFAULT_SCD = 'SCD2';   // 新勾选字段的「值变化时」（旧页 getSelectedFieldMappings :4539–4541 缺省）
  const DEFAULT_TYPE = 'NVARCHAR(128)';   // 取字段回包没写类型时的缺省（旧页 :4533）
  const BASE_SCD = '\u0001base';   // 「值变化时」下拉里代表基线原值（缺省 / null）的选项值
  const SCD_LABELS =Object.freeze({ SCD2: '追踪历史', SCD1: '覆盖' });
  const REQUIRED_GEN = Object.freeze(['toSnakeCase']);   // 外壳启动时核对：新勾选字段的默认目标字段名用生成器的 toSnakeCase（model-script-gen.js:29，导出 :3461）
  const NO_CONFIG_TEXT = '这个模型的配置没能读取，没法显示这一步。';
  const FOOT_NOTE = '默认勾选只从可新增的主表字段里选，排除系统审计与 ETL 字段；已有模型的勾选保持不动。';
  const SHAPE_TEXT = '这个模型的字段配置格式不对（字段列表不是数组，或里面有不是对象的条目），这里没法编辑。';
  const LEGACY_TEXT = '这个模型是旧格式：只有 trackFields（跟踪字段）、没有 fieldMappings（字段映射）。生成脚本时按 trackFields 取数，在这里改字段会改变取数路径，所以这里不能编辑。';
  const DER_PLACEHOLDER = '这一部分在后续提交接入。';
  const DIM_LOAD_NOTE = '维度表的脚本只按主表字段取数；关联表里的字段请在派生口径里引用。';
  const NO_MAIN_NOTE = '还没有设置主表，先到「来源与关联」设置主表，再加载来源表字段。';
  const NO_ROWS_RO_TEXT = '没有字段。';   // 只读页没有「加载来源表字段」按钮，不提它
  const NO_ROWS_TEXT ='还没有字段。点「加载来源表字段」从来源表选择。';
  const AUTH_TEXT = '登录状态失效，重新登录后点重试';
  const ETL_TITLE = 'ETL 元数据字段（由数仓自动生成，一般无需选择）';
  const FILTERS = Object.freeze([['all', '全部'], ['main', '主表'], ['rel', '关联 · 字典'], ['sel', '只看已选']]);

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasVal = (v) => str(v).trim() !== '';
  const lower = (v) => str(v).trim().toLowerCase();
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const D = () => NS.draft;
  const core = () => NS.core;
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
  /** 可改的控件打上 data-lock：保存 / 编辑信息在途时统一禁用。 */
  const lock = (node) => { node.setAttribute('data-lock', '1'); return node; };
  function applyBusyTo(rootNode) {
    const busy = D().isBusy();
    for (const n of rootNode.querySelectorAll('[data-lock]')) n.disabled = busy;
  }
  const findMp = (root, key) => { for (const n of root.querySelectorAll('[data-mp]')) { if (n.getAttribute('data-mp') === key) return n; } return null; };
  const toSnake = (s) => { try { return ModelScriptGen.toSnakeCase(String(s)); } catch (e) { return String(s).toLowerCase(); } };
  const isEtl = (name) => ETL_PREFIXES.some((p) => lower(name).startsWith(p));
  const layerOf = (model) => (core().layerOf(model) === 'DIM' ? 'DIM' : 'DWD');
  const dictName = () => (NS.sql && typeof NS.sql.DICT_TABLE === 'string' ? NS.sql.DICT_TABLE : '');

  // ---------------------------------------------------------------- 配置里的数组（fields = 已选字段，derived = 派生字段；DWD 在顶层，DIM 在 scdConfig 下）
  const KEYS = Object.freeze({ DWD: { fields: [null, 'selectedFields'], derived: [null, 'derivedFields'] }, DIM: { fields: ['scdConfig', 'fieldMappings'], derived: ['scdConfig', 'derivedFields'] } });
  function arrOf(cfg, layer, which) {
    const [sec, key] = KEYS[layer][which];
    const holder = sec ? (isObj(cfg) ? cfg[sec] : null) : cfg;
    return isObj(holder) && Array.isArray(holder[key]) ? holder[key] : [];
  }
  /**
   * 改某个数组：mutator(arr, cur) 在草稿的 cur 上直接改（数组不存在就先建空的）；改完把形状收回基线的样子——基线里没有这个数组 / 这一层而改完又是空的，恢复基线原形（缺省就删掉、null 就写回 null），不留下空数组。
   * 经 ModelPage.draft.edit 统一收尾；返回是否真的改了（在途 / 没有草稿时为假）。
   */
  function editArr(layer, which, mutator) {
    return D().edit((cur) => {
      const d = NS.state.draft;
      const [sec, key] = KEYS[layer][which];
      let holder = cur;
      if (sec) { if (!isObj(cur[sec])) cur[sec] = {}; holder = cur[sec]; }
      if (!Array.isArray(holder[key])) holder[key] = [];
      mutator(holder[key], cur);
      const baseHolder = sec ? (isObj(d.base[sec]) ? d.base[sec] : null) : d.base;
      if (holder[key].length === 0 && !(baseHolder && Array.isArray(baseHolder[key]))) {
        if (baseHolder && hasOwn(baseHolder, key)) holder[key] = clone(baseHolder[key]); else delete holder[key];
      }
      if (sec && !isObj(d.base[sec]) && Object.keys(cur[sec]).length === 0) { if (hasOwn(d.base, sec)) cur[sec] = clone(d.base[sec]); else delete cur[sec]; }
    });
  }

  // ---- 条目与基线条目的对应（按草稿里的 cur 对象存：放弃修改换了 cur、保存提示 unchanged 换了基线，都重新对应；只在两边逐字相同时才按位置对应——宁可不恢复也不恢复错）
  const ORIG = new WeakMap();
  function origRec(d, layer) {
    let rec = ORIG.get(d.cur);
    if (!rec) { rec = { baseRef: null, byEl: new WeakMap() }; ORIG.set(d.cur, rec); }
    if (rec.baseRef !== d.base) {
      rec.baseRef = d.base;
      rec.byEl = new WeakMap();
      const cur = arrOf(d.cur, layer, 'fields'), base = arrOf(d.base, layer, 'fields');
      if (D().canon(cur) === D().canon(base)) cur.forEach((e, i) => { if (isObj(e)) rec.byEl.set(e, base[i]); });
    }
    return rec;
  }
  /** 这个条目在基线里的原样（新勾选的、对应不上的没有）。 */
  function origOf(entry, layer) {
    const d = NS.state && NS.state.draft;
    if (!d) return null;
    const o = origRec(d, layer).byEl.get(entry);
    return isObj(o) ? o : null;
  }
  /** 写条目的一个键：有基线条目、且要写的值等于控件对基线原值的读法（same）→ 恢复基线原样（缺键就删键）；否则直接写。 */
  function putKey(entry, layer, key, value, same) {
    const o = origOf(entry, layer);
    if (o && same(o[key], value)) { if (hasOwn(o, key)) entry[key] = clone(o[key]); else delete entry[key]; return; }
    entry[key] = value;
  }
  const sameTarget = (raw, v) => str(raw).trim() === v;
  const sameText = (raw, v) => str(raw) === v;

  // ---------------------------------------------------------------- 取来源表字段的状态（不进配置）
  // 界面状态按草稿对象存（草稿一换——保存成功后重新取数、切换模型、clearState——旧的自然不可达）；只读页面没有草稿，按模型对象存。
  const UI = new WeakMap();
  function uiOf(key) {
    let u = UI.get(key);
    if (!u) { u = { seg: 'map', q: '', filter: 'all', loads: new Map(), note: '' }; UI.set(key, u); }
    return u;
  }
  const logList = [];   // 测试用：每次取来源表字段的请求一条 { seq, gen, name, done, outcome }；outcome = applied / discarded（过期或被取代，回包什么都没写）/ auth / failed / empty / error（处理本身出错）
  let logSeq = 0;
  const activeLoads = new Set();
  /** 测试用：所有发出过的取字段任务（含已过期的）都处理完之后落定。 */
  const whenIdle = () => Promise.all([...activeLoads]).then(() => undefined);
  const loadLog = () => logList.map((e) => ({ seq: e.seq, gen: e.gen, name: e.name, done: e.done, outcome: e.outcome, prevDone: e.prevDone }));

  /** 取一张表的字段：{ unauthorized } / { ok: true, fields } / { ok: false, text }。字段回包是 [{ column_name, data_type, is_nullable, column_comment }]（server.js:9041–9113）。 */
  async function fetchFields(table) {
    try {
      const res = await authFetch('/api/warehouse/describe-table?table=' + encodeURIComponent(table));
      if (res === null) return { unauthorized: true };
      let body = null, bad = false;
      try { body = await res.json(); } catch (e) { bad = true; }
      if (!res.ok) return { ok: false, text: isObj(body) && hasVal(body.error) ? str(body.error) : '服务端返回 ' + res.status };
      if (bad || !Array.isArray(body)) return { ok: false, text: '回包格式不对' };
      const out = [], seen = new Set();
      for (const f of body) {
        if (!isObj(f) || typeof f.column_name !== 'string' || f.column_name.trim() === '') return { ok: false, text: '回包格式不对' };
        if (seen.has(f.column_name)) continue;
        seen.add(f.column_name);
        out.push({ name: f.column_name, type: hasVal(f.data_type) ? str(f.data_type) : DEFAULT_TYPE, comment: str(f.column_comment) });
      }
      return { ok: true, fields: out };
    } catch (e) { return { ok: false, text: '网络出错，没能读取' }; }
  }

  // ---------------------------------------------------------------- 来源表与行
  /** 来源表：主表（第一个 isPrimary）与其余条目（只留有别名和表名的，DWD 才能从里面勾字段）。 */
  function sourcesOf(cfg) {
    const tables = isObj(cfg) && Array.isArray(cfg.sourceTables) ? cfg.sourceTables.filter(isObj) : [];
    const mainAt = tables.findIndex((t) => t.isPrimary);
    const main = mainAt >= 0 ? tables[mainAt] : null;
    const rels = tables.filter((t, i) => i !== mainAt && hasVal(t.alias) && hasVal(t.name));
    return { main, mainName: main ? str(main.name).trim() : '', mainAlias: main ? str(main.alias).trim() : '', rels };
  }
  /** 要取字段的表名（去重，主表在前）：DWD = 主表 + 已声明的关联表；DIM 只有主表。 */
  function loadNames(layer, cfg) {
    const s = sourcesOf(cfg), out = [];
    if (!s.mainName) return out;   // 没有有效主表：加载列表为空（不加载关联表、不出新候选）
    out.push(s.mainName);
    if (layer === 'DWD') for (const t of s.rels) { const n = str(t.name).trim(); if (!out.some((x) => lower(x) === lower(n))) out.push(n); }
    return out;
  }
  /** 已选条目属于哪张来源表：{ alias（空 = 主表）, col（列名） }。 */
  function refOf(e, layer, mainAlias) {
    const src = str(e.srcField).trim();
    if (layer === 'DIM') {
      const st = str(e.sourceTable).trim();
      return st && lower(st) !== lower(mainAlias) ? { alias: st, col: src } : { alias: '', col: src };
    }
    const dot = src.indexOf('.');
    if (dot > 0) {
      const a = src.slice(0, dot).trim(), col = src.slice(dot + 1);
      return mainAlias && lower(a) === lower(mainAlias) ? { alias: '', col } : { alias: a, col };
    }
    const sa = str(e.sourceAlias).trim();
    return sa && lower(sa) !== lower(mainAlias) ? { alias: sa, col: src } : { alias: '', col: src };
  }
  const groupKey = (alias) => (alias === '' ? 'main' : 'rel:' + lower(alias));
  /**
   * 业务标识 / 版本键标签（DIM）。认法与生成器一致（model-script-gen.js:805–808、:817–820）：srcField 等于键名（不分大小写），或 targetField 等于 toSnakeCase(键名)，都算。
   * col = 列名（srcField 去掉别名前缀后），target = 目标字段名（没有就空）。
   */
  function keyTags(layer, cfg, col, target) {
    if (layer !== 'DIM') return [];
    const sc = isObj(cfg.scdConfig) ? cfg.scdConfig : {};
    const hit = (key) => hasVal(key) && (lower(key) === lower(col) || (hasVal(target) && lower(target) === lower(toSnake(str(key).trim()))));
    const tags = [];
    if (hit(sc.businessKey)) tags.push('业务标识');
    if (hit(sc.versionKey)) tags.push('版本键');
    return tags;
  }
  /**
   * 这一步能不能编辑：形状不对或旧格式时整步只读（不提供任何能写草稿的控件）。返回 ''（可以编辑）/ 'shape' / 'legacy'。
   *   · shape：字段数组存在但不是数组、元素不是对象，或 DIM 的 scdConfig 存在但不是对象；
   *   · legacy：DIM 的 fieldMappings 为空或缺失而 trackFields 非空（生成器这时按 trackFields 回退取数，model-script-gen.js:255–257，页面一动就会改变取数路径）。
   */
  function shapeProblem(layer, cfg) {
    const [sec, key] = KEYS[layer].fields;
    let holder = cfg;
    if (sec) {
      if (cfg[sec] !== undefined && cfg[sec] !== null && !isObj(cfg[sec])) return 'shape';
      holder = isObj(cfg[sec]) ? cfg[sec] : {};
    }
    const arr = holder[key];
    if (arr !== undefined && arr !== null && (!Array.isArray(arr) || arr.some((e) => !isObj(e)))) return 'shape';
    if (layer === 'DIM' && !(Array.isArray(arr) && arr.length > 0) && Array.isArray(holder.trackFields) && holder.trackFields.length > 0) return 'legacy';
    return '';
  }
  const isHybrid = (layer, cfg) => layer === 'DIM' && isObj(cfg.scdConfig) && cfg.scdConfig.scdType === 'HYBRID';
  const stratLabel = (v) => (hasOwn(SCD_LABELS, v) ? SCD_LABELS[v] : (hasVal(v) ? str(v) : '未设置'));

  /**
   * 算出这一屏要显示的东西：groups = [{ key, kind, title, name（要取字段的表名，没有就空）, rec（取字段的状态）, rows }]、etl = 放在表尾的 ETL 行、visible = 过了搜索与筛选的行（平铺，批量操作的范围）。
   * 行 = { entry（已选条目，没选是 null）, selected, kind: 'main' | 'rel', gkey, alias, col, writeSrc（勾选时写进 srcField 的值）, type, srcComment（来源表上的注释，没加载是 null）, etl, tags, locked }。
   * 某张表加载成功时按来源表的列顺序排（已选的原地显示，已选但来源表里找不到的追加在后面）；没加载就只有已选的，按数组顺序。
   */
  // 新增字段的统一资格判断（一道门：单行勾选、批量全选、默认勾选都经 applyToggle 里的 addBlock；渲染候选行时也用它决定这一行能不能勾）。
  // 已在草稿里的条目与本次取消的基线条目（row.baseEl）不受影响。下面任一条成立，这一列不能新增（行不可勾、写一句原因）：
  //   · 没有有效主表；DIM 里不属于主表分组的列（DIM 的 FDL 脚本只认主表，且同表别名会把「别名.列名」写进 srcField）；列名里带「.」（生成器把带点的 srcField 当成已限定的表达式 model-script-gen.js:403–407，页面又会把点前当关联别名）。
  const BLOCK_NO_MAIN = '还没有有效主表，不能新增字段';
  const BLOCK_DIM_REL = '维度表的脚本只按主表字段取数，这一列不属于主表';
  const BLOCK_DOT = '列名里带点，当前格式无法无歧义表示';
  function addBlock(layer, cfg, row) {
    if (row.baseEl || row.selected) return '';
    if (!sourcesOf(cfg).mainName) return BLOCK_NO_MAIN;
    if (layer === 'DIM' && row.kind !== 'main') return BLOCK_DIM_REL;
    if (str(row.col).includes('.')) return BLOCK_DOT;
    return '';
  }
  function computeView(layer, cfg, u, base, byEl) {
    const s = sourcesOf(cfg);
    const sel = arrOf(cfg, layer, 'fields').filter(isObj);
    // 被取消勾选的基线条目按对象身份判（byEl：当前条目 → 基线条目）：当前条目经 byEl 对应到的基线对象算「还在」；对应不上基线对象的当前条目（对应关系建不出来的异常情况）退回按 srcField 相同兜底排除，免得冒出重复行
    const present = new Set();
    const unmapped = new Set();
    for (const e of sel) { const o = byEl ? byEl.get(e) : null; if (isObj(o)) present.add(o); else unmapped.add(e.srcField); }
    // 本次编辑里被取消勾选的基线条目（基线里有、草稿里已经没有同一个 srcField）：留一行未勾选、可重新勾选的行，勾回时恢复基线原样原位置（不看来源表此刻的注释；不论来源表有没有加载、是不是 dw_ / etl_ 字段）
    const removed = base ? arrOf(base, layer, 'fields').filter((b) => isObj(b) && !present.has(b) && !unmapped.has(b.srcField)) : [];
    const groups = new Map();
    const dict = dictName();
    const addGroup = (key, kind, alias, name) => {
      if (groups.has(key)) return groups.get(key);
      const rel = kind === 'rel';
      const title = rel ? ((dict && lower(name) === lower(dict) ? '字典翻译 ' : '关联 ') + alias + (name ? ' · ' + name : '')) : '主表' + (name ? ' ' + name : '') + (alias ? '（' + alias + '）' : '');
      const g = { key, kind, alias, title, name, rec: name ? u.loads.get(lower(name)) || null : null, rows: [] };
      groups.set(key, g);
      return g;
    };
    addGroup('main', 'main', s.mainAlias, s.mainName);
    for (const t of s.rels) addGroup(groupKey(str(t.alias).trim()), 'rel', str(t.alias).trim(), str(t.name).trim());
    const used = new Set();
    const selByKey = new Map();
    for (const e of sel) {
      const r = refOf(e, layer, s.mainAlias);
      const k = groupKey(r.alias);
      if (!groups.has(k)) addGroup(k, 'rel', r.alias, '');
      selByKey.set(k + '|' + lower(r.col), selByKey.get(k + '|' + lower(r.col)) || e);
    }
    const remByKey = new Map();
    for (const b of removed) {
      const r = refOf(b, layer, s.mainAlias);
      const k = groupKey(r.alias);
      if (!groups.has(k)) addGroup(k, 'rel', r.alias, '');
      if (!remByKey.has(k + '|' + lower(r.col))) remByKey.set(k + '|' + lower(r.col), b);
    }
    const usedBase = new Set();
    const etl = [];
    const tagsOf = (kind, col, target) => (kind === 'main' ? keyTags(layer, cfg, col, target) : []);
    const rowOfEntry = (g, e, srcInfo) => {
      const r = refOf(e, layer, s.mainAlias);
      const tags = tagsOf(g.kind, r.col, e.targetField);
      return { entry: e, selected: true, kind: g.kind, gkey: g.key, alias: g.alias, col: r.col, writeSrc: str(e.srcField), type: str(e.dataType), srcComment: srcInfo ? srcInfo.comment : null, etl: false, tags, locked: tags.length > 0 };
    };
    // 未勾选行：baseEl = 它对应的被取消勾选的基线条目（有就按基线原样恢复，显示基线里的目标字段与注释）
    const rowOfBase = (g, b, f) => {
      const r = refOf(b, layer, s.mainAlias);
      return { entry: null, selected: false, baseEl: b, kind: g.kind, gkey: g.key, alias: g.alias, col: r.col, writeSrc: str(b.srcField), type: str(b.dataType), srcComment: f ? f.comment : null, etl: false, tags: tagsOf(g.kind, r.col, b.targetField), locked: false };
    };
    for (const g of groups.values()) {
      const loaded = g.rec && g.rec.state === 'ok' ? g.rec.fields : null;
      if (loaded) {
        for (const f of loaded) {
          const k = g.key + '|' + lower(f.name);
          const e = selByKey.get(k);
          if (e && !used.has(e)) { used.add(e); g.rows.push(rowOfEntry(g, e, f)); continue; }
          const b = remByKey.get(k);
          if (b && !usedBase.has(b)) { usedBase.add(b); g.rows.push(rowOfBase(g, b, f)); continue; }
          const row = { entry: null, selected: false, kind: g.kind, gkey: g.key, alias: g.alias, col: f.name, writeSrc: g.kind === 'main' ? f.name : g.alias + '.' + f.name, type: f.type, srcComment: f.comment, etl: isEtl(f.name), tags: tagsOf(g.kind, f.name, toSnake(f.name)), locked: false };
          row.blocked = addBlock(layer, cfg, row);
          (row.etl ? etl : g.rows).push(row);
        }
      }
      for (const e of sel) {
        if (used.has(e)) continue;
        const r = refOf(e, layer, s.mainAlias);
        if (groupKey(r.alias) !== g.key) continue;
        used.add(e);
        g.rows.push(rowOfEntry(g, e, null));
      }
      for (const b of removed) {
        if (usedBase.has(b)) continue;
        const r = refOf(b, layer, s.mainAlias);
        if (groupKey(r.alias) !== g.key || remByKey.get(g.key + '|' + lower(r.col)) !== b) continue;
        usedBase.add(b);
        g.rows.push(rowOfBase(g, b, null));
      }
    }
    const q = lower(u.q);
    const match = (row) => {
      if (q === '') return true;
      // 未选行的目标字段是「勾上后会写成的名字」：有基线条目按基线里的，没有按 toSnakeCase(列名)（与表格里显示的一致）
      const hay = row.selected ? [row.writeSrc, row.entry.targetField, row.entry.comment] : [row.writeSrc, row.baseEl ? row.baseEl.targetField : toSnake(row.col), row.baseEl ? row.baseEl.comment : row.srcComment];
      return hay.some((x) => lower(x).includes(q));
    };
    const pass = (row) => (u.filter === 'main' ? row.kind === 'main' : (u.filter === 'rel' ? row.kind === 'rel' : (u.filter === 'sel' ? row.selected : true))) && match(row);
    const visible = [];
    for (const g of groups.values()) { g.vis = g.rows.filter(pass); visible.push(...g.vis); }
    const etlVis = etl.filter(pass);
    visible.push(...etlVis);
    return { groups: [...groups.values()], etl, etlVis, visible, sel, mainName: s.mainName, hybrid: isHybrid(layer, cfg) };
  }

  // ---------------------------------------------------------------- 勾选 / 取消勾选 / 批量
  function makeEntry(row) {
    return { srcField: row.writeSrc, targetField: toSnake(row.col), dataType: hasVal(row.type) ? row.type : DEFAULT_TYPE, comment: str(row.srcComment), scdStrategy: DEFAULT_SCD };
  }
  /**
   * 把基线条目放回数组里：插到「基线里排在它后面、此刻还在数组里的第一个基线条目」之前；没有这样的后继时，插到第一个新增条目（基线里没有的条目）之前；没有新增条目才追加到末尾。
   * 新增条目之间的相对顺序不变。例：基线 [甲, 乙]，两项都取消、新增丙，再勾回甲、乙，得到 [甲, 乙, 丙]。
   */
  function insertAtBasePosition(arr, baseArr, baseIdx, entry, byEl) {
    // 找后继、认新增条目都按「条目对基线条目的对应」（byEl，按对象身份），不按 srcField 比：基线里可以有两条 srcField 同名的映射（主表与关联表都有 Id）
    const at = (b) => arr.findIndex((x) => isObj(x) && isObj(b) && byEl.get(x) === b);
    for (let k = baseIdx + 1; k < baseArr.length; k++) { const i = at(baseArr[k]); if (i >= 0) { arr.splice(i, 0, entry); return; } }
    const j = arr.findIndex((x) => isObj(x) && !baseArr.includes(byEl.get(x)));
    if (j >= 0) arr.splice(j, 0, entry); else arr.push(entry);
  }
  /**
   * 勾上一行（在 arr 里改）：这一行对应本次编辑里被取消勾选的基线条目（row.baseEl）→ 恢复基线里那一项的全部键（含用户改过的目标字段与注释、时间戳），放回基线原位置，不看来源表上的注释现在是什么；
   * 基线里没有的字段 → 按新字段追加到数组末尾（目标字段 toSnakeCase(列名)、类型与注释取来源表、值变化时 SCD2）。
   */
  function addRow(arr, row, layer, d) {
    if (row.baseEl) {
      const baseArr = arrOf(d.base, layer, 'fields');
      const bi = baseArr.indexOf(row.baseEl);
      if (bi < 0) return null;   // 这一行引用的基线条目已不属于当前基线（页面是旧的）：不当新字段写进草稿
      const byEl = origRec(d, layer).byEl;
      if (arr.some((x) => isObj(x) && byEl.get(x) === row.baseEl)) return null;   // 这条基线条目已经在数组里
      const back = clone(row.baseEl);
      insertAtBasePosition(arr, baseArr, bi, back, byEl);
      byEl.set(back, row.baseEl);   // 放回去的就是基线条目：之后改它的目标字段 / 注释再改回，仍能恢复基线原样
      return back;
    }
    const fresh = makeEntry(row);
    arr.push(fresh);
    return fresh;
  }
  /**
   * DIM：trackFields 的两条规则——已选成员（按 srcField 集合）与基线相同 → 恢复基线原样（基线没有这个键就删掉）；与基线不同 → 等于当前 fieldMappings 的 srcField 按顺序列出，不保留映射里没有的历史项
   * （不再出现「映射为空而名单非空」：生成器那时按名单取数 model-script-gen.js:255–257，重新打开后页面又判成旧格式）。
   */
  function syncTrack(cur, d) {
    const sc = cur.scdConfig;
    if (!isObj(sc) || !Array.isArray(sc.fieldMappings)) return;
    const want = [];
    for (const m of sc.fieldMappings) { if (isObj(m) && typeof m.srcField === 'string' && !want.includes(m.srcField)) want.push(m.srcField); }
    const baseSc = isObj(d.base.scdConfig) ? d.base.scdConfig : {};
    // 先处理清空：基线映射数组非空而当前为空时，成员集合比较会因两边都是空集而误判「与基线相同」恢复原名单，得到「映射为空、名单非空」
    if (sc.fieldMappings.length === 0 && Array.isArray(baseSc.fieldMappings) && baseSc.fieldMappings.length > 0) { sc.trackFields = []; return; }
    const baseWant =Array.isArray(baseSc.fieldMappings) ? baseSc.fieldMappings.filter((m) => isObj(m) && typeof m.srcField === 'string').map((m) => m.srcField) : [];
    if (D().canon([...want].sort()) === D().canon([...baseWant].filter((x, i, a) => a.indexOf(x) === i).sort())) {
      if (hasOwn(baseSc, 'trackFields')) sc.trackFields = clone(baseSc.trackFields); else delete sc.trackFields;
      return;
    }
    sc.trackFields = want;
  }
  /** 一次编辑里勾上 / 取消勾选若干行；全部在 d.cur 上改完再统一收尾。 */
  function applyToggle(layer, adds, removes) {
    const d = NS.state && NS.state.draft;
    if (!d) return false;
    origRec(d, layer);   // 条目与基线条目的对应要在任何改动之前建好（改动之后 cur 与基线不再逐字相同，建不出来）
    const baseFields = arrOf(d.base, layer, 'fields');
    const ok = adds.filter((row) => (row.baseEl ? baseFields.includes(row.baseEl) : !addBlock(layer, d.cur, row)));   // 只放行仍属于当前基线的基线条目；新增字段的统一资格判断（所有会把新字段写进草稿的入口都经这里）
    if (!ok.length && !removes.length) return false;
    return editArr(layer, 'fields', (arr, cur) => {
      for (const e of removes) { const i = arr.indexOf(e); if (i >= 0) arr.splice(i, 1); }
      for (const row of ok) addRow(arr, row, layer, d);
      if (layer === 'DIM') syncTrack(cur, d);
    });
  }
  /** 在草稿里改某个条目的一个键（目标字段 / 注释 / 值变化时）；条目不在草稿里（页面是旧的）什么都不改。 */
  function setEntryKey(layer, entry, key, value, same) {
    const d = NS.state && NS.state.draft;
    if (d) origRec(d, layer);   // 同上：先建对应
    return D().edit((cur) => {
      if (!arrOf(cur, layer, 'fields').includes(entry)) return;
      if (value === '' && key === 'scdStrategy') { const o = origOf(entry, layer); if (o && hasOwn(o, key)) entry[key] = clone(o[key]); else delete entry[key]; return; }
      putKey(entry, layer, key, value, same);
    });
  }

  // ---------------------------------------------------------------- 本地提示（只提示，不拦保存）
  function targetNames(layer, cfg) {
    const names = [];
    // 重名比较用解码后的名字（id 与 [id]、x 与 [X] 是同一个标识符）；显示与定位仍用原始名字
    for (const e of arrOf(cfg, layer, 'fields')) if (isObj(e)) names.push(lower(nameDecode(e.targetField)));
    for (const e of arrOf(cfg, layer, 'derived')) if (isObj(e)) names.push(lower(nameDecode(e.name)));
    return names;
  }
  // 名字格式的两档（第 3 步的格子提示与第 5 步的检查共用这一处，step-derived.js / step-save.js 都调 kit.nameGrade，不再各写正则），规则按 T-SQL 的标识符语法写：
  //   常规标识符：首字符是字母（含中文等 Unicode 字母）、下划线、#（@ 开头一律表示局部变量或参数，不能作列名）；后续字符是字母、十进制数字（\p{Nd}，²、①、Ⅻ 不算）、下划线、@、$、#；
  //   定界标识符：一对方括号包住、里面非空（去掉空白后也要非空）、右方括号必须成对转义（]]）。
  //   硬（两种都不是——如 2abc、a-b、a b、@x、[a]b]、[ ]；或定界标识符里含单引号，会把建表脚本里 N'…' 形式的列名拼坏，危险）→ 'hard'；
  //   是合法标识符但不符合小写规范（大写、中文、$ @ #）→ 'soft'；定界标识符（生成器原样拼 AS [x]，取数语句可以执行，但建表脚本里用 @level2name=N'列名' 给列加注释的语句找不到这一列、会执行失败）→ 'soft'（专门的文案）；
  //   常规标识符是 T-SQL 保留字（生成器不加方括号，语句可能执行不了）→ 'soft'（专门的文案，只提醒不拦）；符合小写规范 → ''。
  const NAME_REGULAR_RE = /^[\p{L}_#][\p{L}\p{Nd}_@$#]*$/u;
  // T-SQL 保留字（只收确定是保留关键字的常见词；拿不准的不加）
  const RESERVED = new Set('ADD ALL ALTER AND ANY AS ASC BEGIN BETWEEN BY CASE CHECK COLUMN CREATE CROSS CURRENT DATABASE DEFAULT DELETE DESC DISTINCT DROP ELSE END EXEC EXECUTE EXISTS FILE FOR FOREIGN FROM FULL FUNCTION GROUP HAVING IDENTITY IF IN INDEX INNER INSERT INTO IS JOIN KEY LEFT LIKE NOT NULL OF ON OPEN OPTION OR ORDER OUTER OVER PERCENT PRIMARY PROC PROCEDURE PUBLIC REFERENCES RIGHT ROWCOUNT RULE SCHEMA SELECT SET TABLE THEN TO TOP TRAN TRANSACTION TRIGGER UNION UNIQUE UPDATE USE USER VALUES VIEW WHEN WHERE WHILE WITH'.split(' '));
  const isReserved = (name) => RESERVED.has(trimName(name).toUpperCase());
  const NAME_BRACKET_RE = /^\[(?:[^\]]|\]\])+\]$/;
  const NAME_HARD_TEXT = '只能用字母、数字、下划线，且不能以数字开头';
  const NAME_SOFT_TEXT = '不符合命名规范（小写字母、数字、下划线），不影响保存';
  const NAME_BRACKET_TEXT = '名字带方括号：取数语句可以执行，但建表脚本里给这一列加注释的语句会执行失败';
  const trimName = (name) => String(name === null || name === undefined ? '' : name).trim();
  const isBracketName = (name) => NAME_BRACKET_RE.test(trimName(name));
  /** 解码：定界标识符去掉外层方括号并把 ]] 还原成 ]；常规标识符（及其它）原样（去首尾空白）。 */
  function nameDecode(name) {
    const t = trimName(name);
    return NAME_BRACKET_RE.test(t) ? t.slice(1, -1).replace(/\]\]/g, ']') : t;
  }
  function nameGrade(name) {
    const t = trimName(name);
    if (NAME_BRACKET_RE.test(t)) return t.includes("'") || nameDecode(t).trim() === '' ? 'hard' : 'soft';
    if (!NAME_REGULAR_RE.test(t)) return 'hard';
    if (isReserved(t)) return 'soft';
    return TARGET_RE.test(t) ? '' : 'soft';
  }
  /** 'soft' 档的提醒文字：方括号包住的名字、保留字各用专门那一句，其余（大写字母、中文）用 NAME_SOFT_TEXT。 */
  const softTextOf = (name) => (isBracketName(name) ? NAME_BRACKET_TEXT : (isReserved(name) ? trimName(name) + ' 是 SQL Server 的保留字，生成器不加方括号，语句可能执行不了' : NAME_SOFT_TEXT));
  /** 目标字段的提示分两档：{ hard: [...], soft: [...] }（hard = 错误样式：为空、格式硬错误、重名；soft = 提醒样式：只是不符合命名规范）。 */
  function hintTiers(entry, names) {
    const t = str(entry.targetField).trim();
    if (t === '') return { hard: ['目标字段名不能为空'], soft: [] };
    const hard = [], soft = [];
    const g = nameGrade(t);
    if (g === 'hard') hard.push(NAME_HARD_TEXT); else if (g === 'soft') soft.push(softTextOf(t));
    if (names.filter((n) => n === nameDecode(t).toLowerCase()).length > 1) hard.push('与其它字段重名（不分大小写）');
    return { hard, soft };
  }
  function hintsOf(entry, names) { const r = hintTiers(entry, names); return [...r.hard, ...r.soft]; }

  // ---------------------------------------------------------------- 取字段
  const alive = (gen, d) => core().currentGen() === gen && !!NS.state && NS.state.draft === d;
  /**
   * 默认勾选（F2）是「待做」再落地：主表回包到达时只在该来源表的记录上标 pendingDefault，真正勾选发生在
   *   · 第 3 步处于挂载状态（页面上有第 3 步的面板；挂载函数里调用时面板就是正要挂上的这一份）、且草稿不在保存 / 编辑信息途中；回包到达时满足就立刻做，不满足就等第 3 步下一次挂载时做（mount 里调用）；
   *   · 做之前重新判断三个条件，同时成立才做：①基线里一个已选字段都没有；②当前草稿里一个已选字段都没有；③这份草稿还没做过默认勾选（u.defaultDone，每份草稿至多一次——「全不选」之后再加载不再触发）。
   * 勾「不是系统审计字段、且不以 dw_ / etl_ 开头」的主表字段；DIM 的业务标识、版本键对应的主表字段不受名单影响，一律勾上（认法同 keyTags）。
   */
  function runPendingDefault(layer, d, mounted) {
    const u = uiOf(d);
    const s = sourcesOf(d.cur);
    const rec = s.mainName ? u.loads.get(lower(s.mainName)) : null;
    if (!rec || !rec.pendingDefault) return false;
    if (rec.state !== 'ok') { rec.pendingDefault = false; return false; }
    if (!mounted || d.busy) return false;   // 等第 3 步下一次挂载（或保存结束）再做，记号保留
    rec.pendingDefault = false;
    if (u.defaultDone || arrOf(d.base, layer, 'fields').some(isObj) || arrOf(d.cur, layer, 'fields').some(isObj)) return false;
    const adds = rec.fields.filter((f) => (!SYSTEM_FIELDS.includes(f.name) && !isEtl(f.name)) || keyTags(layer, d.cur, f.name, toSnake(f.name)).length > 0).map((f) => ({ kind: 'main', col: f.name, writeSrc: f.name, type: f.type, srcComment: f.comment }));
    // 勾选是一次草稿修改，draft.changed() 会清掉保存失败的提示：统一入口里把它放回去并刷新保存条（回包到达、重新挂载、在途结束三条路径同一做法）
    const keep = d.notice;
    if (!adds.length || !applyToggle(layer, adds, [])) return false;
    if (keep && keep.kind === 'err' && !d.notice) { d.notice = keep; if (typeof D().refreshBar === 'function') D().refreshBar(); }   // 只放回保存失败类的提示（不把「配置没有变化」之类放回去）
    u.defaultDone = true;
    return true;
  }
  /** 按顺序一张一张取：每张表的回包先核对代次、草稿身份与这次请求还是当前的（被新的请求取代、页面清理、换了模型都丢弃），某张表失败只记在它自己名下。 */
  function startLoads(model, layer, names) {
    const d = NS.state && NS.state.draft;
    if (!d || d.bad) return Promise.resolve();
    const u = uiOf(d);
    const gen = core().currentGen();
    const recs = [];
    for (const n of names) {
      const prev = u.loads.get(lower(n));
      if (prev && prev.state === 'loading') continue;
      const rec = { name: n, state: 'loading', fields: [], err: '' };
      u.loads.set(lower(n), rec);
      recs.push(rec);
    }
    if (!recs.length) return Promise.resolve();
    redraw('');
    const task = (async () => {
      for (const rec of recs) {
        if (!alive(gen, d)) return;
        const prevLog = logList[logList.length - 1];
        const log = { seq: (logSeq += 1), gen, name: rec.name, done: false, outcome: null, prevDone: !prevLog || prevLog.done };   // prevDone：这张表的请求开始时，记录里上一条请求是否已完成（逐表顺序取的证据）
        logList.push(log);
        if (logList.length > 80) logList.shift();
        try {
          const out = await fetchFields(rec.name);
          if (!alive(gen, d) || u.loads.get(lower(rec.name)) !== rec) { log.outcome = 'discarded'; continue; }
          if (out.unauthorized) { rec.state = 'error'; rec.err = AUTH_TEXT; log.outcome = 'auth'; }
          else if (!out.ok) { rec.state = 'error'; rec.err = out.text; log.outcome = 'failed'; }
          else if (!out.fields.length) { rec.state = 'empty'; log.outcome = 'empty'; }
          else { rec.state = 'ok'; rec.fields = out.fields; log.outcome = 'applied'; }
          if (rec.state === 'ok' && lower(rec.name) === lower(sourcesOf(d.cur).mainName)) rec.pendingDefault = true;
          runPendingDefault(layer, d, !!document.querySelector('[data-mp="step-fields"]'));
          redraw('');
        } catch (e) { log.outcome = 'error'; console.error('[model-page] 取来源表字段之后的处理出错', e); } finally { log.done = true; }
      }
    })();
    activeLoads.add(task);
    const done = () => activeLoads.delete(task);
    task.then(done, done);
    return D().track(task);
  }

  // ---------------------------------------------------------------- 绘制
  function paintCount(root, view, layer) {
    const node = findMp(root, 'fm-count');
    if (!node) return;
    const n = view.sel.length;
    let text = '已选 ' + n + ' 个';
    if (view.hybrid) {
      const x = view.sel.filter((e) => e.scdStrategy === 'SCD2').length, y = view.sel.filter((e) => e.scdStrategy === 'SCD1').length;
      text += '，其中 ' + x + ' 个追踪历史、' + y + ' 个覆盖';
    }
    node.textContent = text;
  }
  /** 输入时就地刷新：目标字段的提示与错误样式（重名要连带别的行）、计数。不重画表格，输入框里的焦点不丢。 */
  function paintLive(root, layer, cfg) {
    const names = targetNames(layer, cfg);
    for (const tr of root.querySelectorAll('[data-mp="fm-row"]')) {
      const e = tr.__entry;
      if (!e) continue;
      const box = tr.querySelector('[data-mp="fm-hints"]');
      const input = tr.querySelector('[data-mp="fm-target"]');
      if (!box) continue;
      const tiers = hintTiers(e, names);
      while (box.firstChild) box.removeChild(box.firstChild);
      for (const h of tiers.hard) box.appendChild(el('div', 'mp-fm-hint', h));
      for (const h of tiers.soft) box.appendChild(el('div', 'mp-fm-hint mp-fm-hint-warn', h));
      box.hidden = tiers.hard.length + tiers.soft.length === 0;
      if (input) { input.classList.toggle('mp-fm-bad', tiers.hard.length > 0); input.classList.toggle('mp-fm-warn', tiers.hard.length === 0 && tiers.soft.length > 0); }
    }
    const sel = arrOf(cfg, layer, 'fields').filter(isObj);
    const hybrid = isHybrid(layer, cfg);
    paintCount(root, { sel, hybrid }, layer);
  }
  /** 打开 / 收起批量菜单（写法同目录页菜单 model-catalog.js:960–979、1539–1558：触发按钮 aria-haspopup + aria-expanded + aria-controls，菜单 role=menu、条目 role=menuitem）。 */
  function setMenu(trigger, menu, open) {
    if (open) menu.removeAttribute('hidden'); else menu.setAttribute('hidden', '');
    trigger.setAttribute('aria-expanded', open ? 'true' : 'false');
  }
  function closeMenus() {
    for (const t of document.querySelectorAll('[data-mp="fm-bulk"]')) {
      const menu = document.getElementById(t.getAttribute('aria-controls'));
      if (menu) setMenu(t, menu, false);
    }
  }
  const MENU_ID = 'mp-fm-bulk-menu';
  function bulkMenu(onPick, hybrid) {
    const wrap = el('span', 'mp-fm-menuwrap');
    const trigger = lock(btn('mp-btn', '批量选择 ▾', null, 'fm-bulk'));
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.setAttribute('aria-controls', MENU_ID);
    const menu = mark(el('div', 'mp-fm-menu'), 'fm-bulk-menu');
    menu.id = MENU_ID;
    menu.setAttribute('role', 'menu');
    menu.setAttribute('hidden', '');
    const items = [['all', '全选'], ['none', '全不选'], ['comment', '空注释取源注释']];
    if (hybrid) items.push(['track', '已选字段设为「追踪历史」'], ['over', '已选字段设为「覆盖」']);
    const itemNodes = [];
    for (const [act, label] of items) {
      const it = lock(btn('mp-fm-item', label, () => { setMenu(trigger, menu, false); onPick(act); }, 'fm-bulk:' + act));
      it.setAttribute('role', 'menuitem');
      itemNodes.push(it);
      menu.appendChild(it);
    }
    trigger.addEventListener('click', () => { const was = !menu.hasAttribute('hidden'); closeMenus(); if (!was) { setMenu(trigger, menu, true); if (itemNodes[0]) itemNodes[0].focus(); } });
    menu.addEventListener('keydown', (ev) => {
      const i = itemNodes.indexOf(document.activeElement);
      if (ev.key === 'Escape') { ev.preventDefault(); setMenu(trigger, menu, false); trigger.focus(); }
      else if (ev.key === 'ArrowDown') { ev.preventDefault(); itemNodes[(i + 1) % itemNodes.length].focus(); }
      else if (ev.key === 'ArrowUp') { ev.preventDefault(); itemNodes[(i + itemNodes.length - 1) % itemNodes.length].focus(); }
    });
    append(wrap, trigger, menu);
    return wrap;
  }
  // 点菜单之外的地方收起菜单：登记一次长期有效，只读文档，不依赖页面状态
  document.addEventListener('click', (ev) => { const t = ev.target; if (t instanceof Element && (t.closest('[data-mp="fm-bulk-menu"]') || t.closest('[data-mp="fm-bulk"]'))) return; closeMenus(); });

  function buildRow(ctx, g, row) {
    const { layer, editable, cfg, view } = ctx;
    const tr = mark(el('tr', 'mp-fm-tr'), 'fm-row');
    tr.setAttribute('data-src', row.writeSrc);
    tr.setAttribute('data-sel', row.selected ? '1' : '0');
    if (!row.selected) tr.classList.add('mp-fm-off');
    if (row.etl) tr.classList.add('mp-fm-etl');
    tr.__entry = row.selected ? row.entry : null;
    // 勾选
    const c1 = el('td', 'mp-fm-c1');
    const chk = el('input');
    chk.type = 'checkbox';
    chk.checked = row.selected;
    mark(chk, 'fm-chk:' + row.writeSrc);
    chk.setAttribute('aria-label', '选择 ' + row.writeSrc);
    // 只读页面、ETL 字段、业务标识 / 版本键行的勾选框恒不可用（不带 data-lock：保存在途结束时的恢复不能把它们放开）
    if (editable && !row.etl && !row.locked && !row.blocked) { lock(chk); chk.addEventListener('change', () => ctx.toggle(row, chk.checked)); } else chk.disabled = true;
    if (row.blocked) chk.title = row.blocked;
    c1.appendChild(chk);
    tr.appendChild(c1);
    // 来源
    const c2 = el('td', 'mp-fm-c2');
    c2.appendChild(el('span', 'mp-mono', row.writeSrc));
    for (const t of row.tags) c2.appendChild(mark(el('span', 'mp-tag mp-fm-tag', t), 'fm-tag'));
    if (row.etl) c2.appendChild(mark(el('span', 'mp-tag mp-fm-tag', 'ETL'), 'fm-tag'));
    if (row.kind === 'rel') c2.appendChild(mark(el('span', 'mp-tag mp-fm-tag', dictName() && lower(g.name) === lower(dictName()) ? '字典' : '关联'), 'fm-tag'));
    if (row.blocked) c2.appendChild(mark(el('div', 'mp-fm-hint', row.blocked), 'fm-blocked'));   // 这一列不能新增：写一句原因
    tr.appendChild(c2);
    // 目标字段
    const c3 = el('td', 'mp-fm-c3');
    if (row.selected) {
      if (editable) {
        const input = lock(el('input', 'mp-fm-in mp-mono'));
        input.type = 'text';
        input.value = str(row.entry.targetField);
        mark(input, 'fm-target');
        input.setAttribute('aria-label', '目标字段 ' + row.writeSrc);
        input.addEventListener('input', () => { ctx.write(row.entry, 'targetField', input.value.trim(), sameTarget); });
        c3.appendChild(input);
        c3.appendChild(mark(el('div', 'mp-fm-hints'), 'fm-hints'));
      } else c3.appendChild(mark(el('span', 'mp-mono', str(row.entry.targetField)), 'fm-target-text'));
    } else c3.appendChild(el('span', 'mp-mono mp-fm-dim', row.baseEl ? str(row.baseEl.targetField) : toSnake(row.col)));   // 本次编辑里取消的基线条目：显示勾回时会恢复的目标字段
    tr.appendChild(c3);
    // 类型（只读）
    tr.appendChild(mark(el('td', 'mp-fm-c4', row.type), 'fm-type'));
    // 中文注释
    const c5 = el('td', 'mp-fm-c5');
    if (row.selected) {
      if (editable) {
        const input = lock(el('input', 'mp-fm-in'));
        input.type = 'text';
        input.value = str(row.entry.comment);
        mark(input, 'fm-comment');
        input.setAttribute('aria-label', '中文注释 ' + row.writeSrc);
        input.addEventListener('input', () => { ctx.write(row.entry, 'comment', input.value, sameText); });
        c5.appendChild(input);
      } else c5.appendChild(mark(el('span', '', str(row.entry.comment)), 'fm-comment-text'));
    } else c5.appendChild(el('span', 'mp-fm-dim', row.baseEl ? str(row.baseEl.comment) : str(row.srcComment)));
    tr.appendChild(c5);
    // 值变化时（DIM 按字段混合）
    if (view.hybrid) {
      const c6 = el('td', 'mp-fm-c6');
      if (row.selected) {
        const cur = hasOwn(row.entry, 'scdStrategy') ? str(row.entry.scdStrategy) : '';
        if (editable && !row.locked) {
          const sel = lock(el('select', 'mp-fm-sel'));
          mark(sel, 'fm-scd');
          sel.setAttribute('aria-label', '值变化时 ' + row.writeSrc);
          // 基线值缺省 / null / 空串时多一个「未设置」选项代表基线原样（选它恢复基线：缺省就删键、null 写回 null）；基线是别的历史值时有一个显示原文的选项；批量设置之后仍能逐行选回
          const o = origOf(row.entry, ctx.layer);
          const baseVal = o && hasOwn(o, 'scdStrategy') ? o.scdStrategy : undefined;
          const baseMissing = !!o && (baseVal === undefined || baseVal === null || str(baseVal) === '');
          const opts = [['SCD2', SCD_LABELS.SCD2], ['SCD1', SCD_LABELS.SCD1]];
          const addOpt = (v, label) => { if (!opts.some((x) => x[0] === v)) opts.unshift([v, label]); };
          if (baseMissing) addOpt(BASE_SCD, '未设置');
          else if (o && !hasOwn(SCD_LABELS, str(baseVal))) addOpt(str(baseVal), str(baseVal));
          let shown = cur;
          if (cur === '') { if (baseMissing) shown = BASE_SCD; else addOpt('', '未设置'); } else if (!hasOwn(SCD_LABELS, cur)) addOpt(cur, cur);
          for (const [v, label] of opts) sel.appendChild(Object.assign(el('option', '', label), { value: v }));
          sel.value = shown;
          sel.addEventListener('change', () => { ctx.write(row.entry, 'scdStrategy', sel.value === BASE_SCD ? '' : sel.value, sameText); });
          c6.appendChild(sel);
        } else c6.appendChild(mark(el('span', '', stratLabel(cur)), 'fm-scd-text'));
      } else c6.appendChild(el('span', 'mp-fm-dim', '—'));
      tr.appendChild(c6);
    }
    return tr;
  }

  function buildTable(ctx) {
    const { view, editable, u } = ctx;
    const cols = view.hybrid ? 6 : 5;
    const table = mark(el('table', 'mp-fm-tbl'), 'fm-table');
    const head = el('tr');
    for (const [label, cls] of [['勾选', 'mp-fm-c1'], ['来源', 'mp-fm-c2'], ['目标字段', 'mp-fm-c3'], ['类型', 'mp-fm-c4'], ['中文注释', 'mp-fm-c5']]) head.appendChild(el('th', cls, label));
    if (view.hybrid) head.appendChild(el('th', 'mp-fm-c6', '值变化时'));
    const thead = el('thead');
    thead.appendChild(head);
    table.appendChild(thead);
    const body = el('tbody');
    const noFilter = u.q.trim() === '' && u.filter === 'all';
    const groupRow = (title, rec, name) => {
      const tr = mark(el('tr', 'mp-fm-grp'), 'fm-group');
      const td = el('td');
      td.colSpan = cols;
      td.appendChild(el('span', 'mp-fm-gtitle', title));
      if (rec) {
        const st = mark(el('span', 'mp-fm-gstate'), 'fm-gstate');
        st.setAttribute('role', 'status');
        if (rec.state === 'loading') st.textContent = '正在加载字段…';
        else if (rec.state === 'error') { st.textContent = '加载失败：' + rec.err; st.classList.add('mp-fm-gerr'); }
        else if (rec.state === 'empty') st.textContent = '未找到该表或表无字段';
        else st.textContent = '来源表共 ' + rec.fields.length + ' 个字段';
        td.appendChild(st);
        if (editable && (rec.state === 'error' || rec.state === 'empty')) td.appendChild(lock(btn('mp-link', '重试', () => ctx.retry(name), 'fm-retry:' + name)));
      }
      tr.appendChild(td);
      return tr;
    };
    let any = false;
    for (const g of view.groups) {
      const rec = g.rec;
      const showHead = g.vis.length > 0 || (noFilter && !!rec && rec.state !== 'ok');
      if (!showHead) continue;
      any = true;
      body.appendChild(groupRow(g.title, rec, g.name));
      for (const row of g.vis) body.appendChild(buildRow(ctx, g, row));
    }
    if (view.etlVis.length) {
      any = true;
      const tr = mark(el('tr', 'mp-fm-grp'), 'fm-group-etl');
      const td = el('td', '', '');
      td.colSpan = cols;
      td.appendChild(el('span', 'mp-fm-gtitle', ETL_TITLE));
      tr.appendChild(td);
      body.appendChild(tr);
      for (const row of view.etlVis) { const g = view.groups.find((x) => x.key === row.gkey) || { name: '' }; body.appendChild(buildRow(ctx, g, row)); }
    }
    if (!any) {
      const tr = el('tr');
      const td = mark(el('td', 'mp-fm-none', view.sel.length === 0 && noFilter ? (editable ? NO_ROWS_TEXT : NO_ROWS_RO_TEXT) : '没有符合条件的字段'), 'fm-none');
      td.colSpan = cols;
      tr.appendChild(td);
      body.appendChild(tr);
    }
    table.appendChild(body);
    return table;
  }

  // ---------------------------------------------------------------- 重画（只重画这一步的面板；草稿与保存条不动）
  /** 重画之后把焦点放回原来的控件（按 data-mp 找；输入框同时恢复光标位置）。 */
  function redraw(focusKey) {
    const cur = document.querySelector('[data-mp="step-fields"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    const act = document.activeElement;
    let key = focusKey, sel = null;
    const inside = !!act && cur.contains(act) && !!act.getAttribute;
    if (!key && inside) key = act.getAttribute('data-mp') || '';
    if (inside && act.getAttribute('data-mp') === key && typeof act.selectionStart === 'number') sel = [act.selectionStart, act.selectionEnd];
    const next = mount(arg);
    cur.parentNode.replaceChild(next, cur);
    if (key) {
      // 同一个 data-mp 在表格里有很多行（fm-target 等）：焦点原来在某一行里时，只在按 data-src 找到同一行的同类控件时才恢复焦点；找不到（那一行已经不显示了）就不移焦点，不落到别的行
      let target = null;
      const fromRow = !focusKey && inside && act.closest ? act.closest('[data-mp="fm-row"]') : null;
      if (fromRow) {
        const src = fromRow.getAttribute('data-src');
        for (const r of next.querySelectorAll('[data-mp="fm-row"]')) { if (r.getAttribute('data-src') === src) { for (const n of r.querySelectorAll('[data-mp]')) { if (n.getAttribute('data-mp') === key) target = n; } } }
      } else target = findMp(next, key);
      if (target && !target.disabled) { target.focus(); if (sel && typeof target.setSelectionRange === 'function') { try { target.setSelectionRange(sel[0], sel[1]); } catch (e) { /* 类型不支持光标 */ } } }
    }
  }

  // ---------------------------------------------------------------- 第 3 步
  /**
   * 外壳调用：args = { model, view, abilities }（标准配置的开发视角，view.step === 'fields'）。返回这一步的面板。
   * 有「编辑配置」能力且配置读得出来：控件改草稿；没有这个能力（只有验收上线）：整步是文字与禁用控件（没有加载按钮、批量菜单、可改的格子）。面板节点上带着 args（__mpArgs），局部重画时用它。
   */
  function mount(args) {
    const { model, abilities } = args;
    const layer = layerOf(model);
    const canEdit = !!abilities.edit;
    const d = canEdit ? D().ensure(model) : null;
    const editable = canEdit && !!d && !d.bad;
    const cfg = canEdit ? (editable ? d.cur : null) : D().configFor(model);
    const root = mark(el('div', 'mp-panel mp-fm'), 'step-fields');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', '字段口径'));
    if (cfg === null) { root.appendChild(mark(el('p', 'mp-panel-text', NO_CONFIG_TEXT), 'fm-no-config')); return root; }
    // 形状不对与旧格式：有编辑能力的账号整步只读，给一句说明、不提供任何能写草稿的控件；只读账号照常显示表格，上方给同一句说明（只影响显示）。
    // 一律按基线判（有草稿时看 d.base，没有草稿的只读页看模型当前配置）：在这一步里勾掉 / 勾回字段不会让一份本来正常的配置变成旧格式
    const bad = shapeProblem(layer, editable ? d.base : cfg);
    const badNote = bad ? mark(el('p', 'mp-panel-text', bad === 'legacy' ? LEGACY_TEXT : SHAPE_TEXT), 'fm-bad-' + bad) : null;
    if (bad && editable) { root.appendChild(badNote); return root; }
    if (badNote) root.appendChild(badNote);
    const u = uiOf(d || model);
    if (editable) { origRec(d, layer); runPendingDefault(layer, d, true); }   // 条目与基线条目的对应：渲染时就建好（此刻 cur 与基线的关系是干净的）；待做的默认勾选在第 3 步挂载时落地
    const view = computeView(layer, cfg, u, editable ? d.base : null, editable ? origRec(d, layer).byEl : null);
    const derivedN = arrOf(cfg, layer, 'derived').length;
    const ctx = {
      layer, editable, cfg, view, u,
      toggle: (row, on) => {
        let ok;
        if (on) ok = applyToggle(layer, [row], []); else ok = applyToggle(layer, [], row.entry ? [row.entry] : []);
        redraw('fm-chk:' + row.writeSrc);
        return ok;
      },
      write: (entry, key, value, same) => { setEntryKey(layer, entry, key, value, same); paintLive(root, layer, d.cur); },
      retry: (name) => { startLoads(model, layer, [name]); },
    };
    // 顶部分段
    const seg = el('div', 'mp-seg mp-fm-seg');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '字段口径');
    for (const [key, label, n] of [['map', '字段映射', view.sel.length], ['der', '派生口径', derivedN]]) {
      const b = btn(u.seg === key ? 'mp-on' : '', label + ' ' + n, () => { u.seg = key; redraw('fm-seg:' + key); }, 'fm-seg:' + key);
      b.setAttribute('aria-pressed', u.seg === key ? 'true' : 'false');
      seg.appendChild(b);
    }
    root.appendChild(seg);
    if (u.seg === 'der') {
      // 派生口径（#121 C3e-1b）在 model-page-step-derived.js 里：用本文件导出的 kit 里的小函数；没加载到时退回占位
      root.appendChild(NS.stepDerived && typeof NS.stepDerived.mount === 'function' ? NS.stepDerived.mount({ model, layer, d, editable, cfg }) : mark(el('p', 'mp-panel-text', DER_PLACEHOLDER), 'fm-der-placeholder'));
      applyBusyTo(root);
      return root;
    }
    // 工具行：搜字段 / 筛选 / 加载 / 批量
    const tool = el('div', 'mp-fm-tool');
    const search = el('input', 'mp-fm-search');
    search.type = 'search';
    search.placeholder = '搜字段';
    search.value = u.q;
    mark(search, 'fm-search');
    search.setAttribute('aria-label', '搜字段');
    search.addEventListener('input', () => { u.q = search.value; redraw('fm-search'); });
    tool.appendChild(search);
    for (const [key, label] of FILTERS) {
      const b = btn(u.filter === key ? 'mp-fm-pill mp-on' : 'mp-fm-pill', label, () => { u.filter = key; redraw('fm-filter:' + key); }, 'fm-filter:' + key);
      b.setAttribute('aria-pressed', u.filter === key ? 'true' : 'false');
      tool.appendChild(b);
    }
    tool.appendChild(el('span', 'mp-sp'));
    tool.appendChild(mark(el('span', 'mp-hint'), 'fm-count'));
    if (editable) {
      const names = loadNames(layer, cfg);
      const loading = names.some((n) => { const r = u.loads.get(lower(n)); return !!r && r.state === 'loading'; });
      // 加载途中按钮不用 disabled（焦点不丢）：aria-disabled 告诉读屏软件，处理函数里再按此刻的状态拒绝重入（在途不重发）；没有主表时才是真正的 disabled
      const isLoading = () => loadNames(layer, d.cur).some((n) => { const r = u.loads.get(lower(n)); return !!r && r.state === 'loading'; });
      const load = lock(btn('mp-btn', '加载来源表字段', () => { const now = loadNames(layer, d.cur); if (!now.length || isLoading()) return; startLoads(model, layer, now); }, 'fm-load'));
      if (!names.length) load.setAttribute('data-hold', '1');
      if (loading) load.setAttribute('aria-disabled', 'true');
      load.disabled = !names.length;
      tool.appendChild(load);
      tool.appendChild(bulkMenu((act) => bulk(ctx, act), view.hybrid));
    }
    root.appendChild(tool);
    if (editable && !view.mainName) root.appendChild(mark(el('div', 'mp-gr-hint', NO_MAIN_NOTE), 'fm-no-main'));
    if (editable && layer === 'DIM') root.appendChild(mark(el('div', 'mp-gr-hint', DIM_LOAD_NOTE), 'fm-dim-note'));
    const card = el('div', 'mp-fm-card');
    card.appendChild(buildTable(ctx));
    root.appendChild(card);
    root.appendChild(mark(el('p', 'mp-fm-foot', FOOT_NOTE), 'fm-foot'));
    paintLive(root, layer, cfg);
    applyBusyTo(root);
    // 加载按钮在「没有主表 / 正在加载」时保持禁用：applyBusyTo 只在草稿忙碌状态变化时重算，这里按各自条件再设一次
    const lb = findMp(root, 'fm-load');
    if (lb && lb.getAttribute('data-hold') === '1') lb.disabled = true;
    return root;
  }

  // ---------------------------------------------------------------- 批量选择（只作用于当前筛选后看得见、且可操作的行）
  function bulk(ctx, act) {
    const { layer, view } = ctx;
    const rows = view.visible;
    if (act === 'all') applyToggle(layer, rows.filter((r) => !r.selected && !r.etl && !r.blocked), []);
    else if (act === 'none') applyToggle(layer, [], rows.filter((r) => r.selected && !r.locked && !r.etl).map((r) => r.entry));
    else if (act === 'comment') {
      D().edit((cur) => {
        const arr = arrOf(cur, layer, 'fields');
        for (const r of rows) {
          if (!r.selected || r.etl || !arr.includes(r.entry) || hasVal(r.entry.comment) || !hasVal(r.srcComment)) continue;
          putKey(r.entry, layer, 'comment', r.srcComment, sameText);
        }
      });
    } else if (act === 'track' || act === 'over') {
      const v = act === 'track' ? 'SCD2' : 'SCD1';
      D().edit((cur) => {
        const arr = arrOf(cur, layer, 'fields');
        for (const r of rows) {
          if (!r.selected || r.locked || r.etl || !arr.includes(r.entry)) continue;
          putKey(r.entry, layer, 'scdStrategy', v, sameText);
        }
      });
    }
    redraw('fm-bulk');
  }

  // 保存 / 编辑信息在途时，文档里第 3 步的可改控件统一禁用 / 恢复（登记一次长期有效，回调只读 ModelPage.state.draft）；加载按钮在没有主表 / 正在加载时仍保持禁用
  if (NS.draft && typeof NS.draft.onBusy === 'function') NS.draft.onBusy(() => {
    for (const n of document.querySelectorAll('[data-mp="step-fields"]')) { applyBusyTo(n); const lb = findMp(n, 'fm-load'); if (lb && lb.getAttribute('data-hold') === '1') lb.disabled = true; }
    // 保存 / 编辑信息在途时到达的主表回包留着「待默认勾选」记号：在途刚结束（保存失败、回「没有变化」）且页面上有第 3 步面板时立刻补做，不等下一次重画或用户操作
    const panel = document.querySelector('[data-mp="step-fields"]');
    const d = NS.state && NS.state.draft;
    if (!panel || !panel.__mpArgs || !panel.__mpArgs.abilities.edit || !d || d.bad || d.busy) return;
    if (runPendingDefault(layerOf(panel.__mpArgs.model), d, true)) redraw('');   // 保存失败的提示与保存条的刷新由 runPendingDefault 统一处理
  });

  // 给第 3 步「派生口径」（model-page-step-derived.js，#121 C3e-1b）共用的小函数：不含字段映射自己的状态；派生口径只经这里读写草稿里的数组（editArr）、重画这一步（redraw）
  /** 第 5 步检查用（只读）：DIM 的已选字段里有没有对得上这个键名的——认法同 keyTags（srcField 等于键名，或 targetField 等于 toSnakeCase(键名)，不分大小写）。 */
  function keyHit(cfg, key) {
    if (!hasVal(key)) return false;
    return arrOf(cfg, 'DIM', 'fields').filter(isObj).some((e) => lower(key) === lower(e.srcField) || (hasVal(e.targetField) && lower(e.targetField) === lower(toSnake(str(key).trim()))));
  }
  const kit = Object.freeze({ el, mark, append, btn, lock, applyBusyTo, findMp, arrOf, editArr, isObj, hasOwn, str, hasVal, lower, clone, toSnake, TARGET_RE, nameGrade, nameDecode, softTextOf, NAME_HARD_TEXT, NAME_SOFT_TEXT, NAME_BRACKET_TEXT, targetNames, hintsOf, hintTiers, keyHit, redraw, draft: () => NS.draft, core });
  NS.stepFields = Object.freeze({ REQUIRED_GEN, SYSTEM_FIELDS, mount, whenIdle, loadLog, kit });
})();

// ==================== 模型页：开发视角第 3 步「字段口径」的「派生口径」（#121 C3e-1b）====================
// 新模型页（Model_Workbench.html）的脚本，在 model-page-step-fields.js 之后、model-page-new.js 之前加载；由第 3 步在「派生口径」分段里挂载（NS.stepDerived.mount），
// 小函数取自 model-page-step-fields.js 导出的 kit（不为此重构字段映射）。经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 stepDerived。
// 数据位置：DWD = 顶层 derivedFields；DIM = scdConfig.derivedFields。元素键 name / type / comment / exprType / exprConfig / source（N0:1317–1337；旧页 getDerivedFields :3994–4025）。
//   每次改动之后 source 重算为 generateExpressionSQL(exprType, exprConfig)（旧页 :4012；生成器 model-script-gen.js:42–46，空结果是字面量 NULL）；addedAt / modifiedAt 不动（服务端保存时重盖）；不认识的键原样保留。
// 总门（#121 Q124 = A）：只有「规范写法」（isCanonical：exprType 是六种之一的字符串，exprConfig 是键恰好齐全、值类型对的普通对象——就是本页自己写出来的形状）才能逐格编辑；
//   其余（新旧键并存、默认值是数字、exprConfig 不是对象、没有 exprType、不认识的类型、多出别的键……）一律只读：显示「生成器实际会拼进脚本的表达式」（与生成器同条件：exprType && exprConfig 为真值时是
//   generateExpressionSQL，否则明细表取 sqlExpression || source、维度表取 source，gen:863、976、1271、1884、2685、2782、2929），给两个按钮——「改为原生 SQL」「转成当前写法后编辑」，用户点了才改写，转换后的语句与现在不同要标出来。
//   规范写法下编辑直接在存储的配置上改被编辑的键；没有「读成新形状」的兼容编辑分支（readCfg / cfgOfItem 只给转换、只读提示与第 5 步的 check 用）。
// 表达式类型与 exprConfig 的规范形状（旧页 collectExprConfig :3947–3991、生成器 :47–147）：
//   · REF / RAW { expression }；CASE { branches: [{ field, whenValue, thenValue }], elseValue }；COALESCE { fields: [...], defaultValue }；DATE_CONVERT { sourceField, targetFormat }（缺省 DATE）；DEFAULT_VALUE { field, defaultValue }；值都是字符串；
//   · 切到「原生 SQL」把当前生成的语句带过去作初值，其余切换清空表达式配置（旧页 :3489–3497 的行为），编辑区里写明。
// 「值变化时」（派生字段的 scdStrategy）先到生成器里找消费行（硬要求 11）：model-script-gen.js:1137–1140、:1195、:1687–1690 只按 fieldMappings 的 scdStrategy 分组，derivedFields 的 scdStrategy 没有任何消费行，所以不做这个控件。
// 规则同字段映射：草稿是唯一状态（界面状态——选中项、展开、删除确认——放在本模块里按草稿对象存）；回到基线就不脏；本地提示只提示（硬要求 6）；DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt（删除两步确认在页内）。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const COMMON_TYPES = Object.freeze(['NVARCHAR(64)', 'NVARCHAR(128)', 'NVARCHAR(256)', 'NVARCHAR(MAX)', 'VARCHAR(64)', 'VARCHAR(128)', 'INT', 'BIGINT', 'DECIMAL(18,2)', 'DECIMAL(18,4)', 'DATETIME', 'DATE', 'BIT']);   // 旧页 commonDataTypes :3097–3111
  const EXPR_TYPES = Object.freeze([['REF', '字段引用'], ['CASE', '条件映射'], ['COALESCE', '空值兜底'], ['DATE_CONVERT', '日期转换'], ['DEFAULT_VALUE', '默认值'], ['RAW', '原生 SQL']]);
  const DATE_FORMATS = Object.freeze([['DATE', 'DATE（日期）'], ['DATETIME', 'DATETIME（日期时间）'], ['YEAR', 'YEAR（年）'], ['MONTH', 'MONTH（月）'], ['YEARMONTH', 'YEARMONTH（年月）']]);   // 旧页五个选项 :3380–3402
  const KNOWN = Object.freeze(EXPR_TYPES.map((t) => t[0]));
  const SWITCH_NOTE = '切换后当前表达式内容会清空，可用保存条的取消修改恢复（切到原生 SQL 时会把当前生成的语句带过去）。';
  const NONCANON_NOTE = '这个字段的表达式不是当前页面的标准写法，不能直接逐格编辑。';
  const GEN_FAIL_TEXT = '生成器无法处理这份配置';
  const GEN_FAIL_HINT = '生成器无法处理这个派生字段的配置（保存时脚本生成会失败）';
  const CANON_FAIL_TEXT = '这份配置无法转成当前写法，可以改为原生 SQL。';
  const EMPTY_STMT_TEXT = '（空，生成的语句不完整）';
  const FDL_NULL_NOTE = '全量与增量脚本用上面这段；FDL 脚本里这一列现在是 NULL（生成器对这种写法不取 source）。';
  const CANON_KEYS = Object.freeze({ REF: ['expression'], RAW: ['expression'], CASE: ['branches', 'elseValue'], COALESCE: ['fields', 'defaultValue'], DATE_CONVERT: ['sourceField', 'targetFormat'], DEFAULT_VALUE: ['field', 'defaultValue'] });
  const NO_ITEMS_TEXT = '还没有派生字段。';
  const SHAPE_TEXT = '这个模型的派生字段配置格式不对（派生字段列表不是数组，或里面有不是对象的条目），这里没法编辑。';
  const LOCATE_NONE = '右侧语句还没有生成，没法定位。';

  const K = () => NS.stepFields.kit;
  const typeLabel = (t) => { const hit = EXPR_TYPES.find((x) => x[0] === t); return hit ? hit[1] : (t === undefined || t === null || t === '' ? '字段引用' : String(t)); };
  const gen = () => (typeof ModelScriptGen !== 'undefined' ? ModelScriptGen : null);

  // ---------------------------------------------------------------- 表达式配置：读（兼容旧形状）与空形状
  /** 读成新形状（不改配置本身）：旧单分支、primary / fallback 都读成新形状；缺的键读作空串（DATE_CONVERT 的 targetFormat 缺省 DATE）。 */
  function readCfg(type, cfg) {
    const k = K();
    const c = k.isObj(cfg) ? cfg : {};
    const s = (v) => sstr(v);   // 不抛错的转字符串：配置里什么都可能有（如 { toString: null }），转不出来当空串
    if (type === 'CASE') {
      let br = Array.isArray(c.branches) ? c.branches : [];
      if (br.length === 0 && hasVal(c.field)) br = [{ field: c.field, whenValue: c.whenValue, thenValue: c.thenValue }];
      return { branches: br.filter(k.isObj).map((b) => ({ field: s(b.field), whenValue: s(b.whenValue), thenValue: s(b.thenValue) })), elseValue: s(c.elseValue) };
    }
    if (type === 'COALESCE') {
      let fs = Array.isArray(c.fields) ? c.fields : [];
      if (fs.length === 0 && hasVal(c.primary)) fs = hasVal(c.fallback) ? [c.primary, c.fallback] : [c.primary];
      return { fields: fs.map(s), defaultValue: s(c.defaultValue) };
    }
    if (type === 'DATE_CONVERT') return { sourceField: s(c.sourceField), targetFormat: hasVal(c.targetFormat) ? s(c.targetFormat) : 'DATE' };
    if (type === 'DEFAULT_VALUE') return { field: s(c.field), defaultValue: s(c.defaultValue) };
    return { expression: s(c.expression) };   // REF / RAW
  }
  /** 不抛错的转字符串：null / undefined 是空串；String() 抛类型错误（如 { toString: null }、Symbol）也是空串。 */
  let STRICT = false;   // 算「转成当前写法」时置真：转不成字符串就抛错（canonicalOf 的调用方据此不给转换按钮），其余场合一律当空串
  function sstr(v) { if (v === null || v === undefined) return ''; try { return String(v); } catch (e) { if (STRICT) throw e; return ''; } }
  const hasVal = (v) => sstr(v).trim() !== '';
  const emptyCfg = (type) => readCfg(type, {});
  // 当前挂载的是哪一层（mount 里设置）：生成器在没有「类型加配置」时的退路按层不同——明细表取 sqlExpression || source（gen:2685、2782、2929），维度表全量 / 增量只取 source（gen:863–864、976–980、1272–1276，不读 sqlExpression），维度表的 FDL 脚本不取 source、直接写 NULL（gen:1882–1893）
  let LAYER = 'DWD';
  const fallbackSrc = (item) => (LAYER === 'DIM' ? sstr(item.source) : sstr(item.sqlExpression || item.source));
  /** 一项现在的表达式配置读成规范形状（不改配置本身；只给只读提示、「转成当前写法」与第 5 步的 check 用，不用来编辑）：REF / RAW 且 exprConfig 不是对象时当作 { expression: 退路文字 }。 */
  function cfgOfItem(item) {
    const t = exprTypeOf(item);
    if ((t === 'REF' || t === 'RAW') && !K().isObj(item.exprConfig)) return { expression: fallbackSrc(item) };
    return readCfg(t, item.exprConfig);
  }
  const isKnown = (t) => KNOWN.includes(t === undefined || t === null || t === '' ? 'REF' : t);
  /** 生效的表达式类型：空值缺省按 REF；字符串原样；不是字符串的（数组、数字、对象……）不被 String() 悄悄转成认识的类型，返回一个不在六种里的标记（只有「改为原生 SQL」）。 */
  const NON_TEXT_TYPE = '（类型不是文字）';
  const exprTypeOf = (item) => (item.exprType === undefined || item.exprType === null || item.exprType === '' ? 'REF' : (typeof item.exprType === 'string' ? item.exprType : NON_TEXT_TYPE));
  /**
   * 这一项现在的生成语句（预览、只读显示、「改为原生 SQL」带过去的文字共用）：与生成器逐字同条件（model-script-gen.js:863、976、1271、1884、2685、2782、2929）——
   * exprType && exprConfig 为真值（不是「是对象」）→ generateExpressionSQL(exprType, exprConfig)（字面量 NULL 也照用，不退回旧 source）；否则明细表取 sqlExpression || source、维度表取 source。
   * 生成器抛错返回 null（页面显示「生成器无法处理这份配置」）。
   */
  function generated(item) {
    const g = gen();
    if (item.exprType && item.exprConfig) { try { return g ? g.generateExpressionSQL(item.exprType, item.exprConfig) : ''; } catch (e) { return null; } }
    return fallbackSrc(item);
  }
  const sourceOf = (type, cfg) => { const g = gen(); return g ? g.generateExpressionSQL(type, cfg) : ''; };
  /** 带去原生 SQL 的文字：生成器实际会拼的表达式（生成器抛错时是空串；维度表的生成器对空结果写 NULL，所以空也带成 NULL）。 */
  const carriedText = (item) => { const t = generated(item); const s = t === null ? '' : sstr(t); return s || (t !== null && LAYER === 'DIM' ? 'NULL' : ''); };
  /**
   * 规范写法（总门）：exprType 是六种之一的字符串；exprConfig 是普通对象，键恰好是该类型的那几个、值的类型符合——就是本页自己写出来的形状（emptyCfg 与各编辑控件写入的结果）。
   * item.source / item.sqlExpression 不参与判定。
   */
  function isCanonical(item) {
    const k = K(), s = (v) => typeof v === 'string';
    const t = item.exprType, c = item.exprConfig;
    if (typeof t !== 'string' || !KNOWN.includes(t) || !k.isObj(c)) return false;
    const keys = Object.keys(c).sort(), want = CANON_KEYS[t].slice().sort();
    if (keys.length !== want.length || keys.some((x, i) => x !== want[i])) return false;
    if (t === 'REF' || t === 'RAW') return s(c.expression);
    if (t === 'CASE') return Array.isArray(c.branches) && s(c.elseValue) && c.branches.every((b) => k.isObj(b) && Object.keys(b).sort().join() === 'field,thenValue,whenValue' && s(b.field) && s(b.whenValue) && s(b.thenValue));
    if (t === 'COALESCE') return Array.isArray(c.fields) && c.fields.every(s) && s(c.defaultValue);
    if (t === 'DATE_CONVERT') return s(c.sourceField) && s(c.targetFormat);
    return s(c.field) && s(c.defaultValue);   // DEFAULT_VALUE
  }
  /** 「转成当前写法」会写出的配置：生效类型（缺省 / null / 空串按 REF）是六种之一才有；REF / RAW 且配置不是对象时用退路文字（sqlExpression || source，维度表只取 source）作 expression。 */
  function canonicalOf(item) {
    const t = exprTypeOf(item);
    if (!KNOWN.includes(t)) return null;
    STRICT = true;
    try { return { type: t, cfg: (t === 'REF' || t === 'RAW') && !K().isObj(item.exprConfig) ? { expression: fallbackSrc(item) } : readCfg(t, item.exprConfig) }; } finally { STRICT = false; }
  }

  // ---------------------------------------------------------------- 界面状态与基线对应（按草稿对象存；草稿一换自然作废）
  const UI = new WeakMap();
  function uiOf(key) {
    let u = UI.get(key);
    if (!u) { u = { sel: null, expand: false, confirmDel: null, locateMsg: '', moveFocus: '', pend: new WeakMap() }; UI.set(key, u); }
    return u;
  }
  const ORIG = new WeakMap();
  function origRec(d, layer) {
    const k = K();
    let rec = ORIG.get(d.cur);
    if (!rec) { rec = { baseRef: null, byEl: new WeakMap() }; ORIG.set(d.cur, rec); }
    if (rec.baseRef !== d.base) {
      rec.baseRef = d.base;
      rec.byEl = new WeakMap();
      const cur = k.arrOf(d.cur, layer, 'derived'), base = k.arrOf(d.base, layer, 'derived');
      if (k.draft().canon(cur) === k.draft().canon(base)) cur.forEach((e, i) => { if (k.isObj(e)) rec.byEl.set(e, base[i]); });
    }
    return rec;
  }
  const origOf = (d, layer, item) => { const o = origRec(d, layer).byEl.get(item); return K().isObj(o) ? o : null; };
  const canon = (v) => K().draft().canon(v);

  /**
   * 改完一项之后把它收回基线的样子（回到基线就不脏）：单行键（name / type / comment）与基线相同（比较文字）就恢复基线原值、基线没有这个键而现在是空串就删键；表达式部分的恢复规则见下。
   */
  function settle(d, layer, item) {
    const k = K();
    const o = origOf(d, layer, item);
    if (!o) return;
    for (const key of ['name', 'type', 'comment']) {
      if (hasOwnKey(o, key) ? k.str(o[key]) === k.str(item[key]) : (item[key] === '' || item[key] === undefined)) { if (hasOwnKey(o, key)) item[key] = k.clone(o[key]); else delete item[key]; }
    }
    // 表达式部分只在基线那一项本身是规范写法时才自动恢复：规范写法、exprType 相同、exprConfig 的规范化文本逐字相同，就把 exprType、exprConfig、source 三个键恢复成基线原样（基线的 source 可能是早期生成器的写法，不要求相同）。
    // 基线不是规范写法时什么都不恢复——「转成当前写法」之后草稿就是脏的，想回去用保存条的「取消修改」。
    if (isCanonical(o) && isCanonical(item) && item.exprType === o.exprType && canon(item.exprConfig) === canon(o.exprConfig)) {
      for (const key of ['exprType', 'exprConfig', 'source']) { if (hasOwnKey(o, key)) item[key] = k.clone(o[key]); else delete item[key]; }
    }
  }
  const hasOwnKey = (o, key) => Object.prototype.hasOwnProperty.call(o, key);

  /** 改某一项：fn(item) 在草稿里的条目上直接改，改完收回基线形状；条目不在草稿里（页面是旧的）什么都不改。 */
  function commit(layer, item, fn) {
    const k = K();
    const d = NS.state && NS.state.draft;
    if (d) origRec(d, layer);
    return k.editArr(layer, 'derived', (arr) => { if (!arr.includes(item)) return; fn(item); settle(NS.state.draft, layer, item); });
  }
  /** 写表达式：exprType（当前生效的类型）、exprConfig、source 三个键一次写齐（生成器看到 exprType 与 exprConfig 才现算，缺 exprType 会继续用旧 sqlExpression）；历史的 sqlExpression 键保留不删。 */
  function setCfg(item, type, cfg) { item.exprType = type; item.exprConfig = cfg; item.source = sourceOf(type, cfg); }

  // ---------------------------------------------------------------- 本地提示（只提示，不拦保存）
  /** 字段名的提示（命名格式、重名）。 */
  function nameTiers(item, names) {
    const k = K();
    const hard = [], soft = [];
    const nm = k.str(item.name).trim();
    if (nm === '') hard.push('字段名不能为空');
    else {
      const g = k.nameGrade(nm);   // 名字格式的判定只在字段映射的 kit 里写一处（第 3 步两个分段与第 5 步共用）
      if (g === 'hard') hard.push(k.NAME_HARD_TEXT); else if (g === 'soft') soft.push(k.softTextOf(nm));
      if (names.filter((n) => n === k.nameDecode(nm).toLowerCase()).length > 1) hard.push('与其它字段重名（不分大小写）');
    }
    return { hard, soft };
  }
  /**
   * 表达式的提示（只提示、不拦保存、不改生成器）：
   *   · 表达式为空；
   *   · 空值兜底的有效实参（字段加非空默认值）不足两个——生成器出 COALESCE(单个实参)，数据库不接受（model-script-gen.js:88–101）；
   *   · 「等于」「则输出」「其余情况输出」「默认值」里是不带引号包裹的普通文本且含单引号——生成器直接拼成 N'…'，单引号不转义（gen:61–70、:114–119）；
   *   · 条件映射某个分支填了字段、「等于」留空——生成器写成 = NULL，永远不匹配（gen:62–76）。
   */
  const QUOTED = /^N?'.*'$/i;
  function exprHints(item) {
    const k = K();
    const out = [];
    if (!isKnown(item.exprType)) return out;
    const t = exprTypeOf(item);
    const g = generated(item);
    if (g === 'NULL' || g === '') out.push('表达式为空（生成结果是 NULL）');
    const c = cfgOfItem(item);
    if (t === 'COALESCE') {
      const raw = k.isObj(item.exprConfig) ? item.exprConfig.defaultValue : undefined;
      const n = c.fields.length + (raw ? 1 : 0);
      if (n === 1) out.push('空值兜底至少要两个取值（字段或默认值），否则生成的语句无法执行');
    }
    const plain = [];
    if (t === 'CASE') { for (const b of c.branches) plain.push(b.whenValue, b.thenValue); plain.push(c.elseValue); }
    if (t === 'DEFAULT_VALUE') plain.push(c.defaultValue);
    if (plain.some((v) => v !== '' && isNaN(v) && !QUOTED.test(v) && v.includes("'"))) out.push("含单引号的文本请自己写成 N'O''Brien' 这样的字符串");
    if (t === 'CASE' && c.branches.some((b) => b.field.trim() !== '' && b.whenValue === '')) out.push('『等于』为空时生成的是 = NULL，不会匹配任何行');
    return out;
  }
  const freshName = (names) => { for (let n = 1; ; n++) { const nm = 'new_field_' + n; if (!names.includes(nm)) return nm; } };

  // ---------------------------------------------------------------- 绘制
  function field(label, node) {
    const k = K();
    const box = k.el('div', 'mp-dv-f');
    box.appendChild(k.el('span', 'mp-dv-lab', label));
    box.appendChild(node);
    return box;
  }
  function textInput(ctx, key, value, label, onInput, cls) {
    const k = K();
    const input = k.lock(k.el('input', 'mp-dv-in' + (cls ? ' ' + cls : '')));
    input.type = 'text';
    input.value = value;
    k.mark(input, key);
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => { onInput(input.value); });
    return input;
  }
  function selectOf(ctx, key, options, value, label, onChange) {
    const k = K();
    const sel = k.lock(k.el('select', 'mp-dv-sel'));
    k.mark(sel, key);
    sel.setAttribute('aria-label', label);
    for (const [v, text] of options) sel.appendChild(Object.assign(k.el('option', '', text), { value: v }));
    sel.value = value;
    sel.addEventListener('change', () => onChange(sel.value));
    return sel;
  }
  const roText = (text, key) => { const k = K(); return k.mark(k.el('span', 'mp-dv-ro', text), key); };

  /**
   * 一段表达式在界面上的写法（预览框与只读区共用）：生成器抛错 = 「生成器无法处理这份配置」；空串——维度表写 NULL（生成器对空结果写 NULL），明细表退路文字为空时拼出的是「  AS 字段名」（gen:2685，语句不完整），显示成专门的一句。
   * 非字符串（生成器对 { expression: 5 } 原样返回数字）先转成字符串。
   */
  const shownOf = (t, item) => {
    if (t === null) return GEN_FAIL_TEXT;
    const s = sstr(t);
    if (item && incomplete(item, s)) return EMPTY_STMT_TEXT;   // 预览框、只读区与第 5 步的 broken 用同一个判断
    return s === '' ? (LAYER === 'DIM' ? 'NULL' : EMPTY_STMT_TEXT) : s;
  };
  /**
   * 生成的语句不完整（第 5 步报错误；shownOf 显示「（空，生成的语句不完整）」）：s = 生成器对这一项给出的表达式文字。
   *   没有「类型加配置」（走退路文字）时：明细表退路文字去掉空白后为空一律不完整（生成器拼出「  AS 字段名」，gen:2685–2686）；维度表的真正空串生成器写 NULL（gen:865，不算），
   *   「非空但全是空白」是真值、生成器原样拼进去得到「   AS 字段名」，不完整。有「类型加配置」时生成器对空结果写 NULL，明细表只在结果恰为空串时才算（保持原判断）。
   */
  function incomplete(item, s) {
    if (item.exprType && item.exprConfig) return (LAYER === 'DWD' && s === '') || (s !== '' && s.trim() === '');   // 有「类型加配置」：生成结果非空但去掉空白后为空（如字段引用的 expression 是空白）两层都不完整
    return LAYER === 'DWD' ? s.trim() === '' : (s !== '' && s.trim() === '');
  }
  const BLANK_CELL_TEXT = '有只含空白的格子，生成的语句不完整';
  /**
   * 结构化写法里「非空但全是空白」的格子（生成器把它当真值原样拼进去，model-script-gen.js:73、90–101、104、112）：条件映射分支的「当字段」→ WHEN    = …；空值兜底的字段项 → COALESCE(  )；
   * 日期转换的来源字段 → CAST(   AS DATE)；默认值的字段 → ISNULL(  , …)。真正为空的格子保持原处理（生成器跳过或给 NULL）。字段引用 / 原生 SQL 的 expression 整个是空白由 incomplete 判。
   */
  function hasBlankCell(item) {
    if (!(item.exprType && item.exprConfig) || !isKnown(item.exprType)) return false;
    const t = exprTypeOf(item);
    if (t === 'REF' || t === 'RAW') return false;
    const c = cfgOfItem(item), ws = (v) => v !== '' && v.trim() === '';
    if (t === 'CASE') return c.branches.some((b) => ws(b.field));
    if (t === 'COALESCE') return c.fields.some(ws);
    if (t === 'DATE_CONVERT') return ws(c.sourceField);
    if (t === 'DEFAULT_VALUE') return ws(c.field);
    return false;
  }
  // 比较「转换前后」用的全部脚本：generateFor 返回哪些就比哪些（DIM = ddl / full / incr / fdl；DWD 另有 quality，开了变更追踪还有 companion）
  const SCRIPT_LABEL = Object.freeze({ full: '全量', incr: '增量', ddl: 'DDL', fdl: 'FDL 节点', quality: '质量规则', companion: '变更追踪 DDL' });
  const SCRIPT_ORDER = Object.freeze(['full', 'incr', 'ddl', 'fdl', 'quality', 'companion']);
  /** 用页面已有的生成入口（第 5 步 afterSaveLines 同一个）对一份配置生成全部脚本；抛错返回 null。 */
  function generateAll(ctx, cfg) {
    try { return NS.sql.generateFor({ ...ctx.model, dim_config: cfg }, gen()); } catch (e) { return null; }
  }
  /**
   * 逐字符的词法扫描（四个状态：普通、字符串字面量、行注释、块注释）：只有在普通状态下才进入注释或字符串。
   *   字符串字面量（单引号，两个连续单引号是转义）原样保留，里面的「--」、块注释的开头与结尾记号和连续空白都不动；行注释去到行尾、保留换行；块注释去到它的结尾记号（换成一个空格）；
   *   普通状态下的连续空白并成一个空格；最后按行去首尾空白、去空行。注释里带着 source 的文字，转换必然改写 source，不算语句变化。
   *   不能先用正则删块注释再逐行删行注释：行注释里的块注释开头会与后面真正块注释的结尾配成一对，吞掉中间有效的 SQL。
   */
  function plainLines(text) {
    const s = text === undefined || text === null ? '' : String(text);
    let out = '';
    let i = 0;
    while (i < s.length) {
      const c = s[i], n = s[i + 1];
      if (c === "'") {
        let j = i + 1;
        while (j < s.length) { if (s[j] === "'") { if (s[j + 1] === "'") { j += 2; continue; } j += 1; break; } j += 1; }
        out += s.slice(i, j); i = j;
      } else if (c === '-' && n === '-') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i += 1; }
      else if (c === '/' && n === '*') { const j = s.indexOf('*/', i + 2); i = j < 0 ? s.length : j + 2; if (!out.endsWith(' ')) out += ' '; }
      else if (c === ' ' || c === '\t') { if (!out.endsWith(' ')) out += ' '; i += 1; }
      else { out += c; i += 1; }
    }
    return out.split(/\r\n|\n|\r/).map((l) => l.trim()).filter((l) => l !== '');
  }
  const clip = (s) => (s.length > 160 ? s.slice(0, 160) + '…' : s);
  /**
   * 转换前后的脚本比较：before = 现在配置的全部脚本（null = 生成器抛错）。把配置深拷贝一份，在副本里找到这一项，写上这个按钮点击时会写的三个键（setCfg），对副本再生成一遍全部脚本，
   * 去注释后逐份比较；返回 { differs, lines }：lines 是要显示的说明行（哪一边生成不了；每份不同的脚本一行：「转换后新增：…」「现在有、转换后没有：…」按归一后的行做多重集合差，各最多 3 行，只有顺序不同写「行的顺序不同」）。
   * 结果只在画这一块时算：改字段名之后说明里写出的字段名要到下次重画才更新。
   */
  function compareScripts(ctx, item, type, cfg, before) {
    const k = K();
    const lines = [];
    let after = null;
    try {
      const copy = structuredClone(ctx.cfg);
      const idx = k.arrOf(ctx.cfg, ctx.layer, 'derived').indexOf(item), arr = k.arrOf(copy, ctx.layer, 'derived');
      if (idx >= 0 && k.isObj(arr[idx])) { setCfg(arr[idx], type, k.clone(cfg)); after = generateAll(ctx, copy); }
    } catch (e) { after = null; }
    if (before === null) lines.push('生成器无法处理现在的配置');
    if (after === null) lines.push('生成器无法处理转换后的配置');
    if (before === null || after === null) return { differs: true, lines };
    for (const key of SCRIPT_ORDER) {
      const x = plainLines(before[key]), y = plainLines(after[key]);
      if (x.length === y.length && x.every((l, i) => l === y[i])) continue;
      const added = multisetDiff(y, x), removed = multisetDiff(x, y);
      const parts = [];
      if (added.length) parts.push('转换后新增：' + listLines(added));
      if (removed.length) parts.push('现在有、转换后没有：' + listLines(removed));
      if (!parts.length) parts.push('行的顺序不同');   // 两边的行集合相同、只是顺序不同
      lines.push(SCRIPT_LABEL[key] + '脚本不同。' + parts.join('；'));
    }
    return { differs: lines.length > 0, lines };
  }
  /** 多重集合差：a 里有、b 里没有的行（同一行 a 里出现的次数比 b 多几次就留几份），保持 a 里的顺序。不做行配对：插入或删除一行、后面还有别的变化时，逐行配对会把两行不相干的拼在一起。 */
  function multisetDiff(a, b) {
    const left = new Map();
    for (const l of b) left.set(l, (left.get(l) || 0) + 1);
    const out = [];
    for (const l of a) { const n = left.get(l) || 0; if (n > 0) left.set(l, n - 1); else out.push(l); }
    return out;
  }
  /** 最多列 3 行（每行超过 160 字截断），用「 ｜ 」隔开；超出的写「等 N 行」（N = 超出的行数）。 */
  const listLines = (arr) => arr.slice(0, 3).map(clip).join(' ｜ ') + (arr.length > 3 ? ' 等 ' + (arr.length - 3) + ' 行' : '');

  /**
   * 不是规范写法时的表达式区：只读显示生成器实际会拼进脚本的表达式 + 两个转换按钮（只读页面没有按钮）；每个按钮旁显示「转换后生成的语句」，与现在不同就标出来、两段都显示。
   * 两个按钮点了才改写（经 ctx.edit 写草稿）；改写之后条目就是规范写法，整块重画成可编辑的样子。
   */
  function nonCanonicalBlock(ctx, item, box) {
    const k = K();
    const cur = generated(item);
    // 「与现在不同」不再照抄生成器的消费条件，而是让生成器对「现在的配置」和「按钮改写后的配置副本」各生成一遍全部脚本、去注释后逐份比较（compareScripts）；生成器才是真相源
    box.appendChild(k.mark(k.el('div', 'mp-gr-hint', NONCANON_NOTE), 'dv-noncanon-note'));
    box.appendChild(k.mark(k.el('pre', 'mp-dv-pre', shownOf(cur, item)), 'dv-noncanon-text'));
    // 只是一句事实说明（维度表没有「类型加配置」时 FDL 脚本直接写 NULL、不取 source，gen:1882–1893），不参与任何「与现在不同」的判定
    if (LAYER === 'DIM' && !(item.exprType && item.exprConfig)) box.appendChild(k.mark(k.el('div', 'mp-gr-hint', FDL_NULL_NOTE), 'dv-noncanon-fdl'));
    const before = generateAll(ctx, ctx.cfg);   // 「现在的配置」生成一次；每个按钮再各生成一份「转换后」的
    const conv = (key, label, type, cfg, hint) => {
      const row = k.el('div', 'mp-dv-conv');
      let after = '';
      try { after = sourceOf(type, cfg); } catch (e) { after = null; }
      let cmp;
      try { cmp = compareScripts(ctx, item, type, cfg, before); } catch (e) { cmp = { differs: true, lines: ['这两份配置没能比较'] }; }   // 画转换区时什么都不许抛错（只读页面也画）
      const differs = cmp.differs;
      if (ctx.editable) row.appendChild(k.lock(k.btn('mp-btn', label, () => { ctx.edit(item, (it) => { setCfg(it, type, cfg); }); ctx.redraw('dv-expr'); }, key)));
      else row.appendChild(k.mark(k.el('span', 'mp-dv-lab', label), key + '-label'));
      const info = k.mark(k.el('div', 'mp-gr-hint' + (differs ? ' mp-dv-diff' : '')), key + '-info');
      info.appendChild(k.el('div', '', hint));
      info.appendChild(k.el('div', 'mp-mono', '转换后生成的语句：' + shownOf(after)));
      if (differs) {
        info.appendChild(k.el('b', '', '与现在不同'));
        info.appendChild(k.el('div', 'mp-mono', '现在生成的语句：' + shownOf(cur, item)));
        for (const line of cmp.lines) info.appendChild(k.mark(k.el('div', 'mp-mono', line), key + '-script'));
      }
      row.appendChild(info);
      box.appendChild(row);
    };
    conv('dv-to-raw', '改为原生 SQL', 'RAW', { expression: carriedText(item) }, '把上面生成器实际会拼的表达式原样带过去，之后按原生 SQL 编辑。');
    let c = null, canonFail = false;
    try { c = canonicalOf(item); } catch (e) { canonFail = true; }   // 读配置转不出来（值转不成字符串等）：不给这个按钮，写一句说明；只读表达式与「改为原生 SQL」照常
    if (c) conv('dv-to-canon', '转成当前写法后编辑', c.type, c.cfg, '把配置读成当前页面的写法（' + typeLabel(c.type) + '），之后可以逐格编辑。');
    else if (canonFail) box.appendChild(k.mark(k.el('div', 'mp-gr-hint', CANON_FAIL_TEXT), 'dv-canon-fail'));
  }

  /** 表达式编辑区（按类型）。规范写法直接在存储的配置上读写；不是规范写法见 nonCanonicalBlock。 */
  function exprEditor(ctx, item) {
    const k = K();
    const t = item.exprType;
    const box = k.mark(k.el('div', 'mp-dv-expr'), 'dv-expr');
    if (!isCanonical(item)) { nonCanonicalBlock(ctx, item, box); return box; }
    const cfg = item.exprConfig;
    const ed = ctx.editable;
    if (t === 'REF' || t === 'RAW') {
      const key = t === 'REF' ? 'dv-ref' : 'dv-raw';
      if (!ed) { box.appendChild(roText(cfg.expression, key)); return box; }
      let node;
      if (t === 'RAW') { node = k.lock(k.el('textarea', 'mp-dv-ta')); node.rows = 4; } else { node = k.lock(k.el('input', 'mp-dv-in mp-mono')); node.type = 'text'; }
      node.value = cfg.expression;
      k.mark(node, key);
      node.setAttribute('aria-label', t === 'REF' ? '字段引用' : '原生 SQL');
      node.addEventListener('input', () => { ctx.editCfg(item, t, (c) => { c.expression = node.value; }); });
      box.appendChild(field(t === 'REF' ? '来源（别名.列名）' : 'SQL 表达式', node));
      return box;
    }
    if (t === 'CASE') {
      const tbl = k.mark(k.el('div', 'mp-dv-cases'), 'dv-cases');
      const head = k.el('div', 'mp-dv-crow mp-dv-chead');
      for (const h of ['当字段', '等于', '则输出', '']) head.appendChild(k.el('span', '', h));
      tbl.appendChild(head);
      cfg.branches.forEach((b, i) => {
        const row = k.mark(k.el('div', 'mp-dv-crow'), 'dv-cb:' + i);
        for (const [prop, label] of [['field', '当字段'], ['whenValue', '等于'], ['thenValue', '则输出']]) {
          if (!ed) { row.appendChild(roText(b[prop], 'dv-cb-' + prop + ':' + i)); continue; }
          row.appendChild(textInput(ctx, 'dv-cb-' + prop + ':' + i, b[prop], label + '（第 ' + (i + 1) + ' 个分支）', (v) => { ctx.editCfg(item, t, (c) => { c.branches[i][prop] = v; }); }, 'mp-mono'));
        }
        if (ed) row.appendChild(k.lock(k.btn('mp-link', '×', () => { ctx.editCfg(item, t, (c) => { c.branches.splice(i, 1); }); ctx.redraw('dv-cb-add'); }, 'dv-cb-del:' + i)));
        else row.appendChild(k.el('span'));
        tbl.appendChild(row);
      });
      box.appendChild(tbl);
      if (ed) box.appendChild(k.lock(k.btn('mp-btn', '添加分支', () => { ctx.editCfg(item, t, (c) => { c.branches.push({ field: '', whenValue: '', thenValue: '' }); }); ctx.redraw('dv-cb-field:' + cfg.branches.length); }, 'dv-cb-add')));
      const elseNode = ed ? textInput(ctx, 'dv-else', cfg.elseValue, '其余情况输出', (v) => { ctx.editCfg(item, t, (c) => { c.elseValue = v; }); }, 'mp-mono') : roText(cfg.elseValue, 'dv-else');
      box.appendChild(field('其余情况输出', elseNode));
      return box;
    }
    if (t === 'COALESCE') {
      const list = k.mark(k.el('div', 'mp-dv-colist'), 'dv-colist');
      cfg.fields.forEach((f, i) => {
        const row = k.mark(k.el('div', 'mp-dv-corow'), 'dv-co:' + i);
        row.appendChild(k.mark(k.el('span', 'mp-mono', f), 'dv-co-text:' + i));
        if (ed) {
          const mv = (to) => { ctx.editCfg(item, t, (c) => { const x = c.fields.splice(i, 1)[0]; c.fields.splice(to, 0, x); }); ctx.redraw(''); };
          const up = k.btn('mp-link', '上移', () => mv(i - 1), 'dv-co-up:' + i), dn = k.btn('mp-link', '下移', () => mv(i + 1), 'dv-co-down:' + i);
          if (i === 0) up.disabled = true; else k.lock(up);   // 到头的按钮恒不可用（不带 data-lock：保存在途结束时的恢复不能把它放开）
          if (i === cfg.fields.length - 1) dn.disabled = true; else k.lock(dn);
          const del = k.lock(k.btn('mp-link', '删除', () => { ctx.editCfg(item, t, (c) => { c.fields.splice(i, 1); }); ctx.redraw('dv-co-new'); }, 'dv-co-del:' + i));
          k.append(row, up, dn, del);
        }
        list.appendChild(row);
      });
      if (!cfg.fields.length) list.appendChild(k.el('span', 'mp-na', '还没有字段'));
      box.appendChild(list);
      if (ed) {
        const addRow = k.el('div', 'mp-dv-corow');
        const nf = k.lock(k.el('input', 'mp-dv-in mp-mono'));
        nf.type = 'text'; nf.placeholder = '字段（别名.列名）'; k.mark(nf, 'dv-co-new'); nf.setAttribute('aria-label', '添加字段');
        nf.value = ctx.u.pend.get(item) || '';   // 待添加的文字按草稿里的条目存在界面状态里，重画后恢复（不进草稿，也不算未提交输入）
        nf.addEventListener('input', () => { ctx.u.pend.set(item, nf.value); });
        const doAdd = () => { const v = nf.value.trim(); if (!v) return; ctx.u.pend.delete(item); ctx.editCfg(item, t, (c) => { c.fields.push(v); }); ctx.redraw('dv-co-new'); };
        nf.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') { if (ev.isComposing || ev.keyCode === 229) return; ev.preventDefault(); doAdd(); } });   // 输入法组字中的回车是选词，不触发添加
        k.append(addRow, nf, k.lock(k.btn('mp-btn', '添加字段', doAdd, 'dv-co-add')));
        box.appendChild(addRow);
      }
      const dnode = ed ? textInput(ctx, 'dv-co-default', cfg.defaultValue, '默认值', (v) => { ctx.editCfg(item, t, (c) => { c.defaultValue = v; }); }, 'mp-mono') : roText(cfg.defaultValue, 'dv-co-default');
      box.appendChild(field('默认值', dnode));
      return box;
    }
    if (t === 'DATE_CONVERT') {
      const src = ed ? textInput(ctx, 'dv-dc-src', cfg.sourceField, '来源字段', (v) => { ctx.editCfg(item, t, (c) => { c.sourceField = v; }); }, 'mp-mono') : roText(cfg.sourceField, 'dv-dc-src');
      box.appendChild(field('来源字段', src));
      const opts = DATE_FORMATS.slice();
      if (!opts.some((o) => o[0] === cfg.targetFormat)) opts.unshift([cfg.targetFormat, cfg.targetFormat]);
      const fmt = ed ? selectOf(ctx, 'dv-dc-fmt', opts, cfg.targetFormat, '目标格式', (v) => { ctx.editCfg(item, t, (c) => { c.targetFormat = v; }); }) : roText(cfg.targetFormat, 'dv-dc-fmt');
      box.appendChild(field('目标格式', fmt));
      return box;
    }
    // DEFAULT_VALUE
    const fnode = ed ? textInput(ctx, 'dv-dv-field', cfg.field, '字段', (v) => { ctx.editCfg(item, t, (c) => { c.field = v; }); }, 'mp-mono') : roText(cfg.field, 'dv-dv-field');
    const dnode = ed ? textInput(ctx, 'dv-dv-default', cfg.defaultValue, '默认值', (v) => { ctx.editCfg(item, t, (c) => { c.defaultValue = v; }); }, 'mp-mono') : roText(cfg.defaultValue, 'dv-dv-default');
    box.appendChild(field('字段', fnode));
    box.appendChild(field('默认值', dnode));
    return box;
  }

  /** 在右侧语句中定位：用右栏此刻显示的这一子页的文字，经 ModelPage.sql 的 classifyLines + locateField 找这一列的投影行（口径与「完整 SQL」页签的定位同源），滚到那一行并高亮；找不到写原因。 */
  function locate(ctx, name) {
    const pane = document.querySelector('[data-mp="split-pv"]');
    const lines = pane ? Array.from(pane.querySelectorAll('.mp-sql-code .mp-sql-ln')) : [];
    if (!lines.length || !NS.sql || typeof NS.sql.locateField !== 'function') return LOCATE_NONE;
    const subBtn = pane.querySelector('[data-mp^="sql-sub:"][aria-pressed="true"]');
    const key = subBtn ? subBtn.getAttribute('data-mp').slice('sql-sub:'.length) : 'full';
    const text = lines.map((n) => n.textContent).join('\n');
    let r;
    try { r = NS.sql.locateField(text, NS.sql.classifyLines(text, ctx.cfg, ctx.layer), ctx.layer, key, name); } catch (e) { r = { idx: -1 }; }
    if (!r || r.idx < 0 || !lines[r.idx]) return '在右侧语句里没有找到 ' + name;
    for (const n of pane.querySelectorAll('.mp-sql-ln.mp-sql-hl')) n.classList.remove('mp-sql-hl');
    lines[r.idx].classList.add('mp-sql-hl');
    const code = lines[r.idx].closest('.mp-sql-code');
    if (code) code.scrollTop += lines[r.idx].getBoundingClientRect().top - code.getBoundingClientRect().top - 60;
    return '';
  }

  /**
   * 第 3 步调用：args = { model, layer, d, editable, cfg }。返回「派生口径」面板（左列表 + 右编辑区）。
   * editable = 有编辑能力且配置读得出来；否则整块是文字与禁用控件（没有新增 / 删除 / 排序、没有可改的格子）。
   */
  function mount(args) {
    const k = K();
    const { model, layer, d, editable, cfg } = args;
    LAYER = layer === 'DIM' ? 'DIM' : 'DWD';
    const root = k.mark(k.el('div', 'mp-dv'), 'step-derived');
    const raw = [];
    const holderRaw = layer === 'DIM' ? (k.isObj(cfg.scdConfig) ? cfg.scdConfig.derivedFields : undefined) : cfg.derivedFields;
    if (holderRaw !== undefined && holderRaw !== null && (!Array.isArray(holderRaw) || holderRaw.some((e) => !k.isObj(e)))) { root.appendChild(k.mark(k.el('p', 'mp-panel-text', SHAPE_TEXT), 'dv-bad-shape')); return root; }
    const items = k.arrOf(cfg, layer, 'derived');
    const u = uiOf(d || model);
    if (editable) origRec(d, layer);
    for (const it of items) raw.push(it);
    // 只读页面每次挂载都把配置重新解析成一份新对象，u.sel 存的是上一份对象里的条目、恒不在当前列表里：这时按点选时记下的下标取（只读页面不能增删排序，下标稳定）；可编辑页面行为不变
    let sel = u.sel && items.includes(u.sel) ? u.sel : (!editable && Number.isInteger(u.selIdx) && items[u.selIdx] ? items[u.selIdx] : (items[0] || null));
    u.sel = sel;
    if (sel) u.selIdx = items.indexOf(sel);
    const names = () => k.targetNames(layer, editable ? d.cur : cfg);
    const ctx = {
      model, layer, u, cfg: editable ? d.cur : cfg, editable, live: () => paintLive(root, ctx),
      redraw: (focus) => k.redraw(focus),
      edit: (item, fn) => { commit(layer, item, fn); ctx.live(); },   // 每次编辑只刷新一次面板（输入框的监听里不再另调 live）
      editCfg: (item, t, fn) => { ctx.edit(item, (it) => { const c = k.clone(it.exprConfig); fn(c); setCfg(it, t, c); }); },   // 规范写法：在存储配置的副本上只改被编辑的键，写回 exprType、exprConfig、source 三个键
    };
    root.__ctx = ctx;
    // 左列表
    const left = k.el('div', 'mp-dv-left');
    const list = k.mark(k.el('div', 'mp-dv-list'), 'dv-list');
    items.forEach((it, i) => {
      const row = k.mark(k.el('div', 'mp-dv-item' + (it === sel ? ' mp-on' : '')), 'dv-item');
      row.setAttribute('data-idx', String(i));
      row.__item = it;
      const pick = k.btn('mp-dv-pick', '', () => { u.sel = it; u.selIdx = i; u.confirmDel = null; u.locateMsg = ''; ctx.redraw('dv-item-pick:' + i); }, 'dv-item-pick:' + i);
      pick.appendChild(k.mark(k.el('span', 'mp-dv-iname mp-mono', k.str(it.name)), 'dv-iname'));
      pick.appendChild(k.mark(k.el('span', 'mp-dv-isub', ''), 'dv-isub'));
      pick.setAttribute('aria-pressed', it === sel ? 'true' : 'false');
      row.appendChild(pick);
      if (editable) {
        const up = k.btn('mp-link', '上移', () => { moveItem(layer, it, i - 1); u.sel = it; ctx.redraw(i - 1 === 0 ? 'dv-down:0' : 'dv-up:' + (i - 1)); }, 'dv-up:' + i);   // 到了第一位，「上移」会被禁用：焦点改放同一项的「下移」
        const dn = k.btn('mp-link', '下移', () => { moveItem(layer, it, i + 1); u.sel = it; ctx.redraw(i + 1 === items.length - 1 ? 'dv-up:' + (i + 1) : 'dv-down:' + (i + 1)); }, 'dv-down:' + i);   // 到了末位，「下移」会被禁用：焦点改放同一项的「上移」
        if (i === 0) up.disabled = true; else k.lock(up);
        if (i === items.length - 1) dn.disabled = true; else k.lock(dn);
        row.appendChild(up); row.appendChild(dn);
      }
      list.appendChild(row);
    });
    if (!items.length) list.appendChild(k.mark(k.el('p', 'mp-na', NO_ITEMS_TEXT), 'dv-none'));
    left.appendChild(list);
    if (editable) left.appendChild(k.lock(k.btn('mp-btn', '添加派生字段', () => {
      const nm = freshName(names());
      const item = { name: nm, type: 'NVARCHAR(64)', comment: '', exprType: 'REF', exprConfig: { expression: '' }, source: 'NULL' };
      k.editArr(layer, 'derived', (arr) => { arr.push(item); });
      u.sel = item; u.confirmDel = null; u.locateMsg = '';
      ctx.redraw('dv-name');
    }, 'dv-add')));
    root.appendChild(left);
    // 右编辑区
    const right = k.mark(k.el('div', 'mp-dv-right'), 'dv-editor');
    if (!sel) { right.appendChild(k.el('p', 'mp-na', '选一个派生字段，或添加一个。')); root.appendChild(right); paintLive(root, ctx); k.applyBusyTo(root); return root; }
    ctx.item = sel;
    const ed = editable;
    const nameNode = ed ? textInput(ctx, 'dv-name', k.str(sel.name), '字段名', (v) => { ctx.edit(sel, (it) => { it.name = v.trim(); }); }, 'mp-mono') : roText(k.str(sel.name), 'dv-name');
    right.appendChild(field('字段名', nameNode));
    const curType = k.str(sel.type);
    const typeOpts = COMMON_TYPES.map((x) => [x, x]);
    if (!COMMON_TYPES.includes(curType)) typeOpts.unshift([curType, curType === '' ? '（未填写）' : curType]);
    right.appendChild(field('类型', ed ? selectOf(ctx, 'dv-type', typeOpts, curType, '类型', (v) => { ctx.edit(sel, (it) => { it.type = v; }); }) : roText(curType, 'dv-type')));
    const canonical = isCanonical(sel), et = exprTypeOf(sel);
    // 表达式类型下拉只给规范写法；不是规范写法时只读显示类型（认识的显示中文名，不认识的显示原代码），下拉不可用，说明与转换按钮在下面的表达式区
    right.appendChild(field('表达式类型', ed && canonical ? selectOf(ctx, 'dv-etype', EXPR_TYPES.slice(), et, '表达式类型', (v) => { switchType(ctx, sel, v); }) : roText(isKnown(sel.exprType) ? typeLabel(et) : et, 'dv-etype')));
    right.appendChild(field('中文口径', ed ? textInput(ctx, 'dv-comment', k.str(sel.comment), '中文口径', (v) => { ctx.edit(sel, (it) => { it.comment = v; }); }) : roText(k.str(sel.comment), 'dv-comment')));
    if (ed && canonical) right.appendChild(k.mark(k.el('div', 'mp-gr-hint', SWITCH_NOTE), 'dv-switch-note'));
    right.appendChild(exprEditor(ctx, sel));
    right.appendChild(k.mark(k.el('div', 'mp-dv-hints'), 'dv-hints'));
    // 语句预览：默认两行，可展开；旁边「在右侧语句中定位」
    const pv = k.el('div', 'mp-dv-pvbox');
    pv.appendChild(k.mark(k.el('pre', 'mp-dv-pv' + (u.expand ? ' mp-open' : '')), 'dv-preview'));
    const acts = k.el('div', 'mp-dv-acts');
    acts.appendChild(k.btn('mp-link', u.expand ? '收起' : '展开', () => { u.expand = !u.expand; ctx.redraw('dv-expand'); }, 'dv-expand'));
    acts.appendChild(k.btn('mp-link', '在右侧语句中定位', () => { u.locateMsg = locate(ctx, k.str(sel.name).trim()); paintLive(root, ctx); }, 'dv-locate'));
    acts.appendChild(k.mark(k.el('span', 'mp-gr-hint'), 'dv-locate-msg'));
    pv.appendChild(acts);
    right.appendChild(pv);
    if (editable) {
      const del = k.el('div', 'mp-dv-del');
      if (u.confirmDel === sel) {
        del.appendChild(k.el('span', 'mp-notice-text', '删除「' + k.str(sel.name) + '」？'));
        del.appendChild(k.lock(k.btn('mp-btn', '删除', () => {
          const i = items.indexOf(sel);
          k.editArr(layer, 'derived', (arr) => { const j = arr.indexOf(sel); if (j >= 0) arr.splice(j, 1); });
          u.confirmDel = null; u.sel = items[i] || items[i - 1] || null;   // 删完之后原下标上是下一项
          ctx.redraw('dv-add');
        }, 'dv-del-ok')));
        del.appendChild(k.lock(k.btn('mp-btn', '取消', () => { u.confirmDel = null; ctx.redraw('dv-del'); }, 'dv-del-cancel')));
      } else del.appendChild(k.lock(k.btn('mp-link', '删除这个派生字段', () => { u.confirmDel = sel; ctx.redraw('dv-del-ok'); }, 'dv-del')));
      right.appendChild(del);
    }
    root.appendChild(right);
    paintLive(root, ctx);
    k.applyBusyTo(root);
    return root;
  }

  /** 列表项第二行、预览、本地提示、定位说明：输入时就地刷新（输入框里的焦点不丢）。 */
  function paintLive(root, ctx) {
    const k = K();
    for (const row of root.querySelectorAll('[data-mp="dv-item"]')) {
      const it = row.__item;
      const nm = row.querySelector('[data-mp="dv-iname"]'), sub = row.querySelector('[data-mp="dv-isub"]');
      if (nm) nm.textContent = k.str(it.name);
      if (sub) sub.textContent = (isKnown(it.exprType) ? typeLabel(exprTypeOf(it)) : exprTypeOf(it)) + ' · ' + k.str(it.comment);
    }
    const item = ctx.item;
    if (!item) return;
    const pv = k.findMp(root, 'dv-preview');
    if (pv) pv.textContent = shownOf(generated(item), item);
    const hb = k.findMp(root, 'dv-hints');
    if (hb) {
      while (hb.firstChild) hb.removeChild(hb.firstChild);
      const tiers = nameTiers(item, k.targetNames(ctx.layer, ctx.cfg));
      for (const h of tiers.hard) hb.appendChild(k.mark(k.el('div', 'mp-fm-hint', h), 'dv-hint'));
      for (const h of tiers.soft) hb.appendChild(k.mark(k.el('div', 'mp-fm-hint mp-fm-hint-warn', h), 'dv-hint'));
      if (generated(item) === null) hb.appendChild(k.mark(k.el('div', 'mp-fm-hint', GEN_FAIL_HINT), 'dv-hint'));   // 生成器处理不了这一项：第 5 步报错误，这里先说
      if (generated(item) !== null && hasBlankCell(item)) hb.appendChild(k.mark(k.el('div', 'mp-fm-hint', BLANK_CELL_TEXT), 'dv-hint'));   // 第 5 步报错误，这里先说
      for (const h of exprHints(item)) hb.appendChild(k.mark(k.el('div', 'mp-fm-hint', h), 'dv-hint'));
    }
    const nm = k.findMp(root, 'dv-name');
    if (nm && nm.classList) { const tt = nameTiers(item, k.targetNames(ctx.layer, ctx.cfg)); nm.classList.toggle('mp-fm-bad', tt.hard.length > 0); nm.classList.toggle('mp-fm-warn', tt.hard.length === 0 && tt.soft.length > 0); }
    const lm = k.findMp(root, 'dv-locate-msg');
    if (lm) lm.textContent = ctx.u.locateMsg || '';
  }

  /** 列表里上移 / 下移：改数组顺序（相邻交换，其余项不动）。 */
  function moveItem(layer, item, to) {
    const k = K();
    k.editArr(layer, 'derived', (arr) => {
      const i = arr.indexOf(item);
      if (i < 0 || to < 0 || to >= arr.length) return;
      arr.splice(i, 1); arr.splice(to, 0, item);
    });
  }
  /** 切换表达式类型：切到「原生 SQL」带当前生成的语句，其余清空表达式配置。 */
  function switchType(ctx, item, to) {
    if (to === item.exprType || !isCanonical(item)) return;   // 只有规范写法有类型下拉
    const carried = carriedText(item);
    ctx.edit(item, (it) => { setCfg(it, to, to === 'RAW' ? { expression: carried } : emptyCfg(to)); });
    ctx.redraw('dv-etype');
  }

  /**
   * 第 5 步检查用（只读，不改配置、不画面）：这一项派生字段的本地提示分成「错误」与「提醒」——nameErrors = 字段名为空 / 格式不对 / 重名（nameTiers 同一份判定）；broken = 明细表表达式是空串（语句不完整，第 5 步报错误）；
   * empty = 表达式为空（生成结果是 NULL，exprHints 的第一条）；warns = 其余表达式提示（空值兜底不足两个、含单引号、条件映射「等于」为空）。layer 用来选「没有类型加配置时」的退路写法（与挂载时一致）。
   */
  function check(layer, item, names) {
    const prev = LAYER;
    LAYER = layer === 'DIM' ? 'DIM' : 'DWD';
    try {
      const ex = exprHints(item);
      const empty = ex.length > 0 && ex[0].startsWith('表达式为空');
      // refs = 结构化写法里引用到的字段文字（字段引用的表达式、条件映射分支的「当字段」、空值兜底的各字段、日期转换的来源字段、默认值的字段）；原生 SQL 与不认识的类型不判断
      // 取引用的口径跟生成器走：exprType && exprConfig 为真才按配置取（认得出的结构化类型）；否则生成器拿退路文字当表达式，这里把它当作一个 REF 表达式取引用
      const t = exprTypeOf(item), refs = [];
      if (!(item.exprType && item.exprConfig)) refs.push(fallbackSrc(item));
      else if (isKnown(item.exprType) && t !== 'RAW') {
        const c = readCfg(t, item.exprConfig);   // 生成器这时按配置取、不看 source：exprConfig 是非对象的真值（如字符串）时读出来是空形状，不退回取 source
        if (t === 'REF') refs.push(c.expression);
        else if (t === 'CASE') for (const b of c.branches) refs.push(b.field);
        else if (t === 'COALESCE') for (const f of c.fields) refs.push(f);
        else if (t === 'DATE_CONVERT') refs.push(c.sourceField);
        else if (t === 'DEFAULT_VALUE') refs.push(c.field);
      }
      // 名字分两档（第 3 步的格子样式与第 5 步共用 nameTiers，判定函数在字段映射的 kit 里 nameGrade 一处）：硬的 = 为空 / 以数字开头 / 含空格连字符标点引号等 / 重名（语句一定坏或有危险）→ nameErrors；软的 = 只是有大写字母、中文或整个名字被方括号包住（不符合小写规范，语句仍可执行）→ nameWarns。
      const tiers = nameTiers(item, names), nameErrors = tiers.hard, nameWarns = tiers.soft.map((s) => (s === K().NAME_SOFT_TEXT ? '不符合命名规范（小写字母、数字、下划线），生成的语句仍可执行' : s));   // 第 5 步的提醒文字与目标字段那一条同一句；方括号包住的名字、保留字用专门那一句（与第 3 步格子的提醒一致）
      // broken：语句不完整，判断见 incomplete（明细表退路文字去掉空白后为空——生成器拼出「  AS 字段名」（model-script-gen.js:2685）；维度表退路文字是「非空但全是空白」；维度表真正的空串生成器写 NULL，不算）
      // genFail：生成器处理不了这一项（generated 返回 null，例如 CASE 的 branches 里有 null）——保存时脚本生成会失败，第 5 步报错误
      const g = generated(item), genFail = g === null, broken = g !== null && incomplete(item, sstr(g));
      const blankCell = g !== null && hasBlankCell(item);   // 生成器处理不了的（genFail）先报那一条
      return { nameErrors, nameWarns, empty, broken, blankCell, genFail, warns: empty ? ex.slice(1) : ex, refs };
    } finally { LAYER = prev; }
  }
  NS.stepDerived = Object.freeze({ REQUIRED_GEN: Object.freeze(['generateExpressionSQL', '_generateExpressionSQLInner']), mount, check });
})();

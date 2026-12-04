// ==================== 模型页：开发视角第 4 步「取数规则」（#121 C3e-2）====================
// 新模型页（Model_Workbench.html）的脚本，在 model-page-step-derived.js 之后、model-page-new.js 之前加载；外壳在 view.step === 'rules' 时调 NS.stepRules.mount。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 stepRules；小函数取自 model-page-step-fields.js 导出的 kit（不重构前两节的代码）。
// 数据位置与键（生成器消费行见各条）：
//   · DWD：dwdConfig.filterCondition（gen:2695 / 2789 / 2936 拼 WHERE）；dwdConfig.hashConfig.enabled（缺失按「关」：gen:2568、2728、2741、3221 都是 ?.enabled 判真）、excludeFields（固定七个审计字段并上用户的，缺省值同样是这七个，gen:2656 / 2753 / 2900）、
//     userExcludeFields（生成器不读，只有旧页恢复排除字段输入框用，旧页 3.17）；dwdConfig.changeTracking.enabled（gen:2754）；changeTableName 缺省表名 _df 换 _change_di（gen:2588 / 2755 / 2902 / 3177），companionModelId 由服务端保存时维护，页面一律不写；
//   · DIM：scdConfig.options.{ stateFilter（字符串或 { field, value }，gen:823–827、1697、1725–1727；增量脚本不读它）, deleteDetection / modifyDetection / consistencyAlert / auditLog, versionOrderField（gen:829、1698）, effDtExpr（gen:830、1749）,
//     consistencySourceTable { name, alias, joinField }（gen:1699）, consistencyExcludeFields[]（gen:1451、1700）, additionalIndexes[{ name, columns, where }]（gen:311–313、631–633）}；业务标识 / 版本键 / 保留历史的方式在第 1 步，这里只读引用；
//   · 两层共用：advancedSql { type, types[], applyContent, cteContent, cteAlias, customFromContent }。
// 先核再定（硬要求 11 与派单第三节三处「先核再定」）：
//   ① 一致性告警：生成器里 options.consistencyAlert 只出现在两处头部注释（model-script-gen.js:197、:512），没有任何脚本分支读它，与 scdType 无关；所以 SCD1 时这个开关本来就不改变脚本——页面照派单只读显示、旁注「只保留最新时不适用」、值不动；
//   ② 高级取数是否使用：生成器按 types 判断（buildFromClause gen:716–723、buildCtePrefix gen:746–752，另有 :775、:1151、:1904–1912 只读 types），并且还要对应内容非空才生效——所以关掉某项时只改 types / type、内容保留（与旧页关掉就清空不同）；
//   ③ 哈希开关基线缺键：gen:2568、2728、2741、3221 都是 hashConfig?.enabled，缺失按关；页面基线缺键显示「关」，不因为显示了默认值就写进去。
// 规则：草稿是唯一状态（折叠、开关「开着但没填」、添加索引小表单、对比源表三格等界面状态放在本模块里按草稿的 cur 对象存，放弃修改换了 cur 自然作废）；回到基线就不脏（经 put 统一：值等于基线显示值就恢复基线原样、
//   空值而基线没有就删键、基线没有的空容器收回）；本地提示只提示（硬要求 6）；只有两处「写全才进草稿」（添加索引、对比源表三格），半截输入各登记一个只读的按状态判定函数给 draft.registerDirtySource（登记一次），不记事件、不存历史；
//   DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const AUDIT_FIELDS = Object.freeze(['dw_create_ts', 'dw_update_ts', 'dw_hash_val', 'dw_etl_job', 'dw_load_ts', 'dw_src_sys', 'dw_batch_id']);   // 哈希固定排除的七个审计字段（旧页 getDwdHashExcludeFields :5180–5186、生成器缺省 gen:2656）
  const SCD_NAMES = Object.freeze({ SCD1: '只保留最新（SCD1）', SCD2: '保留全部历史（SCD2）', HYBRID: '按字段混合（HYBRID）' });
  const DETECTS = Object.freeze([
    ['deleteDetection', '删除检测', '源表删除时同步删除 DIM 记录，变更记录到审计表'],
    ['modifyDetection', '修改检测', '源表修改时同步更新 DIM 记录，变更记录到审计表'],
    ['consistencyAlert', '一致性告警', '数据不一致时记录告警（不自动修复，需人工处理）'],
    ['auditLog', '审计日志', '记录所有变更到 dw_audit_log 表（推荐启用）'],
  ]);
  const VERS = Object.freeze({
    versionOrderField: '版本链排序字段：全量脚本里版本链的排序字段，没填时在有版本键的情况下用业务标识对应的源字段排序（gen:829–840）；FDL 脚本里 Step 3 按它再按业务标识对应的源字段排序（没填就只按业务标识对应的源字段），Step 4 的 LEAD / ROW_NUMBER 按它再按 dw_eff_dt, dw_load_ts 排序（没填就只按这两个，gen:1730–1741）',
    effDtExpr: '生效日期表达式：Step 3 INSERT 中 dw_eff_dt 的计算表达式，默认为 CAST(GETDATE() AS DATE)',
    consistencySourceTable: '对比源表：Step 5 一致性告警使用的源表，默认与主源表相同',
    consistencyExcludeFields: '排除字段：Step 5 一致性检测中排除的源字段（如变更表独有字段）',
  });
  const VER_LABELS = Object.freeze({ versionOrderField: '版本链排序', effDtExpr: '生效日期', consistencySourceTable: '对比源表', consistencyExcludeFields: '排除字段' });
  const ADV_TYPES = Object.freeze(['APPLY', 'CTE', 'CUSTOM_FROM']);   // 写进 types 的顺序（旧页 getAdvancedSqlConfig :2399–2426）
  const ADV_LABELS = Object.freeze({ APPLY: 'APPLY', CTE: 'CTE', CUSTOM_FROM: '自定义 FROM' });
  const NO_FILTER_DWD = '当前没有过滤：主表的全部记录都会进表。';
  const NO_FILTER_DIM = '不填则主表的全部记录进表。';
  const LOCK_NOTE = '已锁定：开启了检测或告警时必须记录审计日志。';
  const LOCK_OPEN_NOTE = '检测或告警已开启而审计日志还是关的：可以打开；打开后会按「开启了检测或告警时必须记录审计日志」锁定。';
  const SCD1_NOTE ='只保留最新时不适用';
  const IDX_EMPTY = '不能为空；不需要这条索引请删除';
  const NEED_FILL = '填写后生效';
  // 伴生表名的四种「得不出可用名字」：nodf = 没有显式名称、主表名不是 _df 结尾（得到主表原名）；blank = 有显式名称但只有空白；illegal = 显式名称不是字符串或不符合服务端规则；same = 显式名称与主表同名
  const TRACK_TEXT = Object.freeze({
    nodf: '这张表的表名不是 _df 结尾，伴生表名无法自动得出；开启前请先确认',
    blank: '伴生表名是空白，保存后服务端会按这个名字建表；请先改正',
    illegal: '变更追踪表名不合法：只能字母开头，由字母、数字、下划线组成（服务端会拒绝保存）',
    same: '伴生表名与主表同名，保存后会生成指向主表的建表语句；请先改正',
  });
  // 服务端对变更追踪表名的规则（routes/model-center/model-names.js:3–12：必须是字符串、字母开头、字母数字下划线、至多 128 位；不符合保存时 400「变更追踪表名 … 不合法」）。页面里写一份，两处要一起改
  const SERVER_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
  // 变更追踪开关的说明（第 4 步与第 5 步共用，第 5 步经 NS.stepRules.TRACK_ON_TEXT / TRACK_OFF_TEXT 取）：关闭时保存做的是把伴生表模型软删除（原因「主表取消变更追踪」），重新开启时恢复；数据库里的表要等执行建表脚本后才有
  const TRACK_ON_TEXT = '变更追踪已开启：保存后会新建或恢复伴生表模型（数据库里的表要等执行建表脚本后才有）。';
  const TRACK_OFF_TEXT = '变更追踪已关闭：保存后伴生表模型会被删除（重新开启变更追踪时恢复）。';
  /**
   * 伴生表名（与生成器 gen:2588 的 || 取值、服务端 register.js:46 同一个算法）：显式名称（任何非空字符串）按原值用、不去空白；没有显式名称时是主表名结尾的 _df 换成 _change_di。
   * 返回 { name, bad }：bad = ''（名字可用）/ 'nodf' / 'blank' / 'illegal' / 'same'。第 5 步的检查与保存前拦截也用它（导出为 companionName）。
   */
  function companionName(tableName, ct) {
    const main = str(tableName);
    // 与主表名比较：去掉首尾空白、不分大小写（SQL Server 默认排序规则下 ORDERS_DF 与 orders_df 是同一张表，生成的伴生表删表语句会删到主表）
    const sameName = (a) => a.trim().toLowerCase() === main.trim().toLowerCase();
    // 显式名称是真值时按服务端自己的规则校验（不是字符串、或不符合 SERVER_NAME_RE → 保存时服务端以 400 拒绝）；[] 与 [''] 转成文字是空串，所以先看类型、不能先转文字再判真假，更不落到自动推名。只有空白的字符串单列一类（blank）
    const rawName = isObj(ct) ? ct.changeTableName : undefined;
    if (rawName) {
      if (typeof rawName !== 'string') return { name: '', bad: 'illegal' };   // 不去转换：{ toString: null } 这类对象转文字会抛错
      if (rawName.trim() === '') return { name: rawName, bad: 'blank' };
      if (!SERVER_NAME_RE.test(rawName)) return { name: rawName, bad: 'illegal' };
      return { name: rawName, bad: sameName(rawName) ? 'same' : '' };
    }
    const name = main.replace(/_df$/, '_change_di');
    return { name, bad: name.trim() === '' || sameName(name) ? 'nodf' : '' };
  }
  /**
   * 这一处变更追踪配置里的显式名称是不是服务端会拒绝的（与追踪开没开无关：服务端每次保存都校验 dwdConfig.changeTracking 与顶层 changeTracking 两处，routes/model-center/model-names.js:7–15）：
   * 真值且（不是字符串，或不是只含空白的字符串而又不符合规则）。只含空白的字符串归 blank（追踪开着时才报，文案不同）。ct 不是普通对象（服务端也跳过）返回假；不抛错。
   */
  function companionNameIllegal(ct) {
    if (!isObj(ct)) return false;
    const raw = ct.changeTableName;
    if (!raw) return false;
    if (typeof raw !== 'string') return true;
    return raw.trim() !== '' && !SERVER_NAME_RE.test(raw);
  }
  const SHAPE_TEXT = '这个模型的取数规则配置格式不对（有的配置块存在但不是对象，或索引列表不是对象数组），这里没法编辑。';
  const ADV_NOTE_CUSTOM = '自定义 FROM 将完全替换源表配置和 JOIN；CTE 仍会添加到脚本开头';
  const ADV_NOTE_MULTI = '可组合使用：CTE 会添加到脚本开头，APPLY 会追加到 FROM 后';

  // ---------------------------------------------------------------- 小工具
  const K = () => NS.stepFields.kit;
  const D = () => NS.draft;
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasVal = (v) => str(v).trim() !== '';
  const clone = (v) => JSON.parse(JSON.stringify(v));
  const canon = (v) => D().canon(v);
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  function getPath(o, path) {
    let c = o;
    for (const p of path) { if (!isObj(c) || !hasOwn(c, p)) return { has: false, val: undefined }; c = c[p]; }
    return { has: true, val: c };
  }
  const val = (cfg, path) => getPath(cfg, path).val;
  const bool = (v) => v === true || v === 1 || v === 'true';
  const truthy = (v) => !!v;   // 哈希开关：与生成器 hashConfig?.enabled 同一个真值判定（字符串 "false"、数字 1 都算开）
  const list = (v) => (Array.isArray(v) ? v.map(str) : []);
  const IDX_PATH = Object.freeze(['scdConfig', 'options', 'additionalIndexes']);

  // ---------------------------------------------------------------- 写草稿（统一入口）
  /**
   * 一次编辑里写若干个键：entries = [{ path, value, implicit?, same? }]。value 为 undefined = 删这个键。
   * 回到基线就不脏：值等于「控件对基线原值的显示」（same(基线原值, value)，缺省 canon 全等）就恢复基线原样；等于 implicit（没写时的隐含默认）而基线里没有这个键就删键；基线没有的空容器收回。
   */
  function put(entries) {
    return D().edit((cur) => {
      const d = NS.state.draft;
      for (const e of entries) {
        const path = e.path;
        let o = cur;
        for (let i = 0; i < path.length - 1; i++) { if (!isObj(o[path[i]])) o[path[i]] = {}; o = o[path[i]]; }
        const last = path[path.length - 1];
        const b = getPath(d.base, path);
        const v = e.value;
        const implicit = v === undefined || (e.implicit !== undefined && canon(v) === canon(e.implicit));
        if (v === undefined) delete o[last];
        else if (implicit && !b.has) delete o[last];
        else if (b.has && (e.same ? e.same(b.val, v) : canon(b.val) === canon(v))) o[last] = clone(b.val);
        else o[last] = v;
        for (let i = path.length - 2; i >= 0; i--) {
          const sub = path.slice(0, i + 1);
          const c = getPath(cur, sub);
          if (c.has && isObj(c.val) && Object.keys(c.val).length === 0 && !getPath(d.base, sub).has) {
            const par = sub.length === 1 ? cur : getPath(cur, sub.slice(0, -1)).val;
            if (isObj(par)) delete par[sub[sub.length - 1]];
          }
        }
      }
    });
  }

  // ---------------------------------------------------------------- 界面状态（按草稿里的 cur 对象存）
  const UI = new WeakMap();
  function uiOf(key, cfg) {
    let u = UI.get(key);
    if (!u) {
      const cs = val(cfg, ['scdConfig', 'options', 'consistencySourceTable']);
      u = { open: {}, on: {}, alRec: null, idx: { name: '', cols: '', where: '' }, idxNote: {}, idxFocus: {}, cs: { name: str(isObj(cs) ? cs.name : ''), alias: str(isObj(cs) ? cs.alias : ''), joinField: str(isObj(cs) ? cs.joinField : '') } };
      UI.set(key, u);
    }
    return u;
  }
  const committedCs = (cfg) => { const cs = val(cfg, ['scdConfig', 'options', 'consistencySourceTable']); return { name: str(isObj(cs) ? cs.name : ''), alias: str(isObj(cs) ? cs.alias : ''), joinField: str(isObj(cs) ? cs.joinField : '') }; };
  /** 添加索引小表单里有没提交的输入（三个框任一有内容；点「添加」之后框清空自然为假）。只读，登记一次长期有效；只依据 ModelPage.state.draft.cur 的那份界面状态。 */
  function pendingIndex() {
    const d = NS.state && NS.state.draft;
    const u = d && d.cur ? UI.get(d.cur) : null;
    return !!u && (str(u.idx.name) + str(u.idx.cols) + str(u.idx.where)).trim() !== '';
  }
  /** 对比源表三个框里有没提交的输入（框内文字与草稿里已写入的三项不同；三格写全才进草稿，所以没写全的就是未提交）。只读，登记一次长期有效。 */
  function pendingCompare() {
    const d = NS.state && NS.state.draft;
    const u = d && d.cur ? UI.get(d.cur) : null;
    if (!u) return false;
    const c = committedCs(d.cur);
    return ['name', 'alias', 'joinField'].some((k) => str(u.cs[k]).trim() !== c[k].trim());
  }
  if (NS.draft && typeof NS.draft.registerDirtySource === 'function') {
    NS.draft.registerDirtySource(pendingIndex);
    NS.draft.registerDirtySource(pendingCompare);
  }
  // 离开页面提醒：核心脚本只收一个判定函数（草稿脚本登记了），所以这里与第 2 步一样自己登记 beforeunload：登记一次长期有效，判定只依据 ModelPage.state
  if (typeof window !== 'undefined') window.addEventListener('beforeunload', (ev) => { if (pendingIndex() || pendingCompare()) { ev.preventDefault(); ev.returnValue = ''; } });

  // ---------------------------------------------------------------- 控件
  function row(title, desc, control, name) {
    const k = K();
    const r = k.mark(k.el('div', 'mp-rl-row'), name || 'rl-row');
    const left = k.el('div', 'mp-rl-left');
    left.appendChild(k.el('div', 'mp-rl-title', title));
    if (desc) left.appendChild(k.el('div', 'mp-gr-hint', desc));
    const right = k.el('div', 'mp-rl-right');
    right.appendChild(control);
    r.appendChild(left);
    r.appendChild(right);
    return r;
  }
  const secBox = (title, content) => { const k = K(); const s = k.el('div', 'mp-gr-sec'); s.appendChild(k.el('h4', 'mp-gr-h', title)); s.appendChild(content); return s; };
  /** 开关：复选框（role=switch）加「已开启 / 已关闭」文字；disabled = 恒不可用（锁定 / 互斥 / 不适用）；没有编辑能力时也是禁用的。 */
  function sw(ctx, key, label, on, onChange, disabled) {
    const k = K();
    const wrap = k.el('label', 'mp-rl-sw');
    const input = k.el('input');
    input.type = 'checkbox';
    input.setAttribute('role', 'switch');
    input.checked = on;
    k.mark(input, key);
    input.setAttribute('aria-label', label);
    if (disabled || !ctx.editable) input.disabled = true; else { k.lock(input); input.addEventListener('change', () => onChange(input.checked)); }
    wrap.appendChild(input);
    wrap.appendChild(k.el('span', 'mp-rl-swt', on ? '已开启' : '已关闭'));
    return wrap;
  }
  function textInput(ctx, key, value, label, onInput, cls) {
    const k = K();
    if (!ctx.editable) return k.mark(k.el('span', 'mp-gr-text mp-rl-ro' + (cls ? ' ' + cls : ''), value), key + '-text');
    const input = k.lock(k.el('input', 'mp-gr-input' + (cls ? ' ' + cls : '')));
    input.type = 'text';
    input.value = value;
    k.mark(input, key);
    input.setAttribute('aria-label', label);
    input.addEventListener('input', () => onInput(input.value, input));
    return input;
  }
  function textArea(ctx, key, value, label, onInput) {
    const k = K();
    if (!ctx.editable) return k.mark(k.el('pre', 'mp-rl-pre', value), key + '-text');
    const ta = k.lock(k.el('textarea', 'mp-rl-ta'));
    ta.rows = 3;
    ta.value = value;
    k.mark(ta, key);
    ta.setAttribute('aria-label', label);
    ta.addEventListener('input', () => onInput(ta.value));
    return ta;
  }
  /** 折叠区：标题按钮（aria-expanded）+ 内容；展开状态放在界面状态里，重画保留。 */
  function fold(ctx, key, title, body) {
    const k = K();
    const box = k.mark(k.el('div', 'mp-rl-fold'), 'rl-fold:' + key);
    const open = !!ctx.u.open[key];
    const head = k.btn('mp-rl-foldhead', '', () => { ctx.u.open[key] = !ctx.u.open[key]; ctx.redraw('rl-foldhead:' + key); }, 'rl-foldhead:' + key);
    head.setAttribute('aria-expanded', open ? 'true' : 'false');
    head.appendChild(k.mark(k.el('span', 'mp-rl-foldt', title), 'rl-foldtitle:' + key));
    head.appendChild(k.el('span', 'mp-rl-foldmark', open ? '收起' : '展开'));
    box.appendChild(head);
    const content = k.mark(k.el('div', 'mp-rl-foldbody'), 'rl-foldbody:' + key);
    content.hidden = !open;
    content.appendChild(body);
    box.appendChild(content);
    return box;
  }

  // ---------------------------------------------------------------- DWD
  function dwdSection(ctx, root) {
    const k = K();
    const dc = isObj(ctx.cfg.dwdConfig) ? ctx.cfg.dwdConfig : {};
    // 取数过滤
    const fbox = k.el('div');
    fbox.appendChild(textArea(ctx, 'rl-filter', str(dc.filterCondition), '取数过滤', (v) => { put([{ path: ['dwdConfig', 'filterCondition'], value: v, implicit: '' }]); paintLive(root, ctx); }));
    fbox.appendChild(k.mark(k.el('div', 'mp-gr-hint'), 'rl-filter-hint'));
    root.appendChild(secBox('取数过滤', row('取数过滤', 'WHERE 条件，不带 WHERE 字样（例如 c.Status <> -1）', fbox)));
    // 哈希变更检测
    const hc = isObj(dc.hashConfig) ? dc.hashConfig : {};
    const hashOn = truthy(hc.enabled);
    const hbox = k.el('div', 'mp-rl-stack');
    // same：基线原值按同一个真值判定与开关状态比较，一致就恢复基线原值（"false" 显示为开，拨一下再拨回仍是 "false"）；真改变状态时写布尔值
    hbox.appendChild(sw(ctx, 'rl-hash', '哈希变更检测', hashOn, (on) => { put([{ path: ['dwdConfig', 'hashConfig', 'enabled'], value: on, implicit: false, same: (raw, x) => truthy(raw) === x }]); ctx.redraw('rl-hash'); }));
    if (hashOn) {
      const userList = Array.isArray(hc.userExcludeFields) ? list(hc.userExcludeFields) : list(hc.excludeFields).filter((x) => !AUDIT_FIELDS.includes(x));
      hbox.appendChild(k.el('div', 'mp-gr-hint', '排除字段（不参与哈希计算，逗号分隔）'));
      hbox.appendChild(textInput(ctx, 'rl-hash-exclude', userList.join(', '), '排除字段', (v) => {
        const user = v.split(',').map((x) => x.trim()).filter((x, idx, arr) => x !== '' && arr.indexOf(x) === idx);   // 去重（保留第一次出现的顺序）
        // 基线没有 userExcludeFields 键时，它的隐含默认是基线 excludeFields 里去掉固定七个之后剩下的名字（页面就是这样显示的）：改了又改回不会多出这个键
        const bh = val(NS.state.draft.base, ['dwdConfig', 'hashConfig']);
        const bUser = isObj(bh) && !hasOwn(bh, 'userExcludeFields') ? list(bh.excludeFields).filter((x) => !AUDIT_FIELDS.includes(x)) : [];
        put([{ path: ['dwdConfig', 'hashConfig', 'userExcludeFields'], value: user, implicit: bUser }, { path: ['dwdConfig', 'hashConfig', 'excludeFields'], value: [...AUDIT_FIELDS, ...user.filter((x) => !AUDIT_FIELDS.includes(x))], implicit: AUDIT_FIELDS.slice() }]);
        paintLive(root, ctx);
      }));
      hbox.appendChild(k.mark(k.el('div', 'mp-fm-hint'), 'rl-hash-hint'));
    }
    root.appendChild(secBox('哈希变更检测', row('哈希变更检测', '自动排除 dw_* 审计字段，对其余业务字段计算 SHA-256 哈希值用于增量变更检测（只更新内容变了的行）', hbox)));
    // 变更追踪表
    const ct = isObj(dc.changeTracking) ? dc.changeTracking : {};
    const ctOn = bool(ct.enabled);
    // 伴生表名与生成器（gen:2588 的 || 取值）、服务端（register.js:46）同一个算法：显式名称（任何非空字符串）按原值用、不去空白；没有显式名称时是主表名结尾的 _df 换成 _change_di。
    // 算出来是空白、或与主表同名（主表名不是 _df 结尾）时，名字无法自动得出：不写「保存后会新建或恢复伴生表 …」，改写下面这句。
    const cn = companionName(ctx.model.table_name, ct);
    const tname = cn.name, tnameBad = cn.bad !== '', TRACK_NAME_BAD = TRACK_TEXT[cn.bad] || '';
    const cbox = k.el('div', 'mp-rl-stack');
    cbox.appendChild(sw(ctx, 'rl-track', '变更追踪表', ctOn, (on) => { put([{ path: ['dwdConfig', 'changeTracking', 'enabled'], value: on, implicit: false }]); ctx.redraw('rl-track'); }));
    cbox.appendChild(k.mark(k.el('div', 'mp-gr-text mp-mono mp-rl-ro', tnameBad ? '（无法自动得出）' : tname), 'rl-track-name'));
    cbox.appendChild(k.mark(k.el('div', 'mp-gr-hint', tnameBad ? TRACK_NAME_BAD : (ctOn ? TRACK_ON_TEXT : TRACK_OFF_TEXT)), 'rl-track-note'));   // 与第 5 步「保存后会发生什么」同一句（服务端保存时新建 / 恢复 / 删除的是伴生表「模型」登记，routes/model-center/lifecycle.js:530–534）
    root.appendChild(secBox('变更追踪表', row('变更追踪表', tnameBad ? TRACK_NAME_BAD : '开启后保存时由服务端建立伴生表（生成 _change_di 伴生表），表名只读显示', cbox)));
  }

  // ---------------------------------------------------------------- DIM
  const sfShown = (v) => (isObj(v) && hasVal(v.field) ? 'c.' + str(v.field) + ' = ' + str(v.value) : (typeof v === 'string' ? v : ''));
  function dimSection(ctx, root) {
    const k = K();
    const sc = isObj(ctx.cfg.scdConfig) ? ctx.cfg.scdConfig : {};
    const op = isObj(sc.options) ? sc.options : {};
    const O = (key) => ['scdConfig', 'options', key];
    // 取数过滤
    const fbox = k.el('div');
    fbox.appendChild(textArea(ctx, 'rl-filter', sfShown(op.stateFilter), '取数过滤', (v) => { put([{ path: O('stateFilter'), value: v, implicit: '', same: (raw, x) => sfShown(raw) === x }]); paintLive(root, ctx); }));
    fbox.appendChild(k.mark(k.el('div', 'mp-gr-hint'), 'rl-filter-hint'));
    root.appendChild(secBox('取数过滤', row('取数过滤', '应用于 ETL 脚本全量脚本的 WHERE 条件，使用主表别名 c', fbox)));
    // 变更检测
    const anyDetect = bool(op.deleteDetection) || bool(op.modifyDetection) || bool(op.consistencyAlert);
    const det = k.el('div');
    for (const [key, label, desc] of DETECTS) {
      let disabled = false, note = '';
      // 审计日志：检测开着而它已开 → 锁住；检测开着而它关着（历史配置）→ 允许用户打开，打开后再锁，旁注说明
      if (key === 'auditLog' && anyDetect) { if (bool(op.auditLog)) { disabled = true; note = LOCK_NOTE; } else note = LOCK_OPEN_NOTE; }
      if (key === 'consistencyAlert' && sc.scdType === 'SCD1') { disabled = true; note = SCD1_NOTE; }
      const ctl = k.el('div', 'mp-rl-stack');
      ctl.appendChild(sw(ctx, 'rl-det:' + key, label, bool(op[key]), (v) => {
        const entries = [{ path: O(key), value: v, implicit: false }];
        const dd = NS.state.draft, co = val(dd.cur, ['scdConfig', 'options']), cOpt = isObj(co) ? co : {};
        if (key === 'auditLog') ctx.u.alRec = null;   // 用户亲手拨过审计日志：以用户的为准，作废联动记录
        else if (v) {
          // 任一检测或告警开启：审计日志写成开。联动第一次把它写成开之前，把当时草稿里它的值与键是否存在记下来（只记联动写入的这一次），检测都关回去时据此恢复
          if (!bool(cOpt.auditLog)) {
            if (!ctx.u.alRec) ctx.u.alRec = { has: hasOwn(cOpt, 'auditLog'), val: hasOwn(cOpt, 'auditLog') ? clone(cOpt.auditLog) : undefined };
            entries.push({ path: O('auditLog'), value: true });
          }
        } else if (ctx.u.alRec && ['deleteDetection', 'modifyDetection', 'consistencyAlert'].every((k2) => (k2 === key ? false : bool(cOpt[k2])) === false)) {
          // 三项检测都关回去了：只在有联动记录时把审计日志恢复成记录的值（记录时没有这个键就删键），并清掉记录；没有记录（用户自己开的、或联动没写过）就保持现状
          entries.push({ path: O('auditLog'), value: ctx.u.alRec.has ? ctx.u.alRec.val : undefined });
          ctx.u.alRec = null;
        }
        put(entries);
        ctx.redraw('rl-det:' + key);
      }, disabled));
      if (note) ctl.appendChild(k.mark(k.el('div', 'mp-gr-hint', note), 'rl-det-note:' + key));
      det.appendChild(row(label, desc, ctl, 'rl-detrow:' + key));
    }
    root.appendChild(secBox('变更检测', det));
    // 主键（只读，回第 1 步改）
    const pk = k.el('div');
    const jump = () => { const b = document.querySelector('[data-key="step:grain"]'); if (b) b.click(); };
    const pkc = k.el('div', 'mp-rl-stack');
    pkc.appendChild(k.mark(k.el('span', 'mp-gr-text mp-mono mp-rl-ro', str(sc.businessKey) + (hasVal(sc.versionKey) ? ' + ' + str(sc.versionKey) : '')), 'rl-pk'));
    pkc.appendChild(k.btn('mp-link', '在第 1 步修改', jump, 'rl-jump:pk'));
    pk.appendChild(row('业务标识 + 版本键', '只读，在第 1 步修改', pkc));
    const scc = k.el('div', 'mp-rl-stack');
    scc.appendChild(k.mark(k.el('span', 'mp-gr-text mp-rl-ro', hasVal(sc.scdType) ? (SCD_NAMES[sc.scdType] || str(sc.scdType)) : '未选择'), 'rl-scd'));
    scc.appendChild(k.btn('mp-link', '在第 1 步修改', jump, 'rl-jump:scd'));
    pk.appendChild(row('保留历史的方式', '只读，在第 1 步修改', scc));
    root.appendChild(secBox('主键', pk));
    root.appendChild(indexSection(ctx, root, op));
    root.appendChild(versionSection(ctx, root, op));
  }

  /** 当前草稿里的索引数组（每次读最新的 cur，不用渲染时的快照）。 */
  const curIdx = () => { const d = NS.state && NS.state.draft; const a = d ? val(d.cur, IDX_PATH) : undefined; return Array.isArray(a) ? a : []; };
  function indexSection(ctx, root, op) {
    const k = K();
    const items = Array.isArray(op.additionalIndexes) ? op.additionalIndexes : [];
    const sec = k.el('div', 'mp-gr-sec');
    sec.appendChild(k.mark(k.el('h4', 'mp-gr-h', '索引 ' + items.length + ' 个（写进 DDL）'), 'rl-idx-title'));
    const tbl = k.mark(k.el('div', 'mp-rl-idx'), 'rl-idx');
    const head = k.el('div', 'mp-rl-idxrow mp-rl-idxhead');
    for (const h of ['索引名', '字段', '条件（可选）', '']) head.appendChild(k.el('span', '', h));
    tbl.appendChild(head);
    const write = (i, prop, v) => {
      const arr = clone(curIdx());
      if (!isObj(arr[i])) return;
      const baseItem = (() => { const b = val(NS.state.draft.base, IDX_PATH); return Array.isArray(b) && isObj(b[i]) ? b[i] : null; })();
      if (prop === 'where' && v === '' && !(baseItem && hasOwn(baseItem, 'where'))) delete arr[i].where; else arr[i][prop] = v;
      put([{ path: IDX_PATH, value: arr, implicit: [] }]);
    };
    items.forEach((it, i) => {
      const r = k.mark(k.el('div', 'mp-rl-idxrow'), 'rl-idxrow:' + i);
      for (const [prop, label, must, key] of [['name', '索引名', true, 'rl-idx-name:' + i], ['columns', '字段', true, 'rl-idx-cols:' + i], ['where', '条件', false, 'rl-idx-where:' + i]]) {
        if (!ctx.editable) { r.appendChild(k.mark(k.el('span', 'mp-gr-text mp-mono mp-rl-ro', str(it[prop])), key + '-text')); continue; }
        const inp = textInput(ctx, key, str(it[prop]), label + '（第 ' + (i + 1) + ' 行）', (v) => {
          if (must && v.trim() === '') {   // 空的索引名 / 字段：草稿写回聚焦时这一格的值（逐字退格时前面每个中间值都已写进草稿，不能把截断的值留下），失焦时框里也显示这个值，并提示
            const rec = ctx.u.idxFocus[key];
            if (rec !== undefined && rec.trim() !== '') write(i, prop, rec.trim());
            ctx.u.idxNote[i] = true; setNote(root, i, true); return;
          }
          ctx.u.idxNote[i] = false; setNote(root, i, false);
          write(i, prop, must ? v.trim() : v);
        }, 'mp-mono');
        if (must) inp.addEventListener('focus', () => { ctx.u.idxFocus[key] = inp.value; });
        if (must) inp.addEventListener('change',() => { const cur = curIdx()[i]; if (inp.value.trim() === '' && isObj(cur)) { inp.value = str(cur[prop]); } });
        r.appendChild(inp);
      }
      if (ctx.editable) r.appendChild(k.lock(k.btn('mp-link', '删除', () => { const arr = clone(curIdx()); arr.splice(i, 1); ctx.u.idxNote = {}; put([{ path: IDX_PATH, value: arr, implicit: [] }]); ctx.redraw('rl-idx-new-name'); }, 'rl-idx-del:' + i)));
      else r.appendChild(k.el('span'));
      tbl.appendChild(r);
      const note = k.mark(k.el('div', 'mp-fm-hint', ctx.u.idxNote[i] ? IDX_EMPTY : ''), 'rl-idx-note:' + i);
      note.hidden = !ctx.u.idxNote[i];
      tbl.appendChild(note);
    });
    if (!items.length) tbl.appendChild(k.mark(k.el('p', 'mp-na', '还没有索引。'), 'rl-idx-none'));
    sec.appendChild(tbl);
    if (ctx.editable) {
      const form = k.mark(k.el('div', 'mp-rl-idxrow mp-rl-idxform'), 'rl-idx-form');
      const addBtn = k.lock(k.btn('mp-btn', '添加', () => {
        const ix = ctx.u.idx;
        if (!ix.name.trim() || !ix.cols.trim()) return;
        const arr = clone(curIdx());
        arr.push({ name: ix.name.trim(), columns: ix.cols.trim(), where: ix.where });
        ctx.u.idx = { name: '', cols: '', where: '' };
        put([{ path: IDX_PATH, value: arr, implicit: [] }]);
        ctx.redraw('rl-idx-new-name');
      }, 'rl-idx-add'));
      for (const [prop, ph, key] of [['name', '索引名', 'rl-idx-new-name'], ['cols', '字段（逗号分隔）', 'rl-idx-new-cols'], ['where', '条件（可选）', 'rl-idx-new-where']]) {
        const inp = k.lock(k.el('input', 'mp-gr-input mp-mono'));
        inp.type = 'text'; inp.placeholder = ph; inp.value = ctx.u.idx[prop]; k.mark(inp, key); inp.setAttribute('aria-label', '添加索引：' + ph);
        inp.addEventListener('input', () => { ctx.u.idx[prop] = inp.value; paintLive(root, ctx); });   // 半截输入只记在界面状态里（离开提醒按状态判定），不写草稿
        form.appendChild(inp);
      }
      form.appendChild(addBtn);
      sec.appendChild(form);
    }
    return sec;
  }
  function setNote(root, i, on) {
    const n = K().findMp(root, 'rl-idx-note:' + i);
    if (n) { n.textContent = on ? IDX_EMPTY : ''; n.hidden = !on; }
  }

  function versionSection(ctx, root, op) {
    const k = K();
    const O = (key) => ['scdConfig', 'options', key];
    const body = k.el('div');
    const cs = isObj(op.consistencySourceTable) ? op.consistencySourceTable : null;
    const csFull = !!cs && hasVal(cs.name) && hasVal(cs.alias) && hasVal(cs.joinField);
    const exList = list(op.consistencyExcludeFields);
    const enabled = { versionOrderField: hasVal(op.versionOrderField), effDtExpr: hasVal(op.effDtExpr), consistencySourceTable: csFull, consistencyExcludeFields: exList.length > 0 };
    const isOn = (key) => enabled[key] || !!ctx.u.on[key];
    for (const key of Object.keys(VERS)) {
      const ctl = k.el('div', 'mp-rl-stack');
      ctl.appendChild(sw(ctx, 'rl-ver:' + key, VER_LABELS[key], isOn(key), (on) => {
        ctx.u.on[key] = on;
        if (!on) {
          put([{ path: O(key), value: undefined }]);   // 关掉开关 = 删这个键
          if (key === 'consistencySourceTable') ctx.u.cs = { name: '', alias: '', joinField: '' };
        } else {
          // 再打开：基线里有这个键就把基线值写回（恢复原样、不脏）；基线没有才是「开着但没填」
          const b = getPath(NS.state.draft.base, O(key));
          if (b.has && !hasOwn(isObj(val(NS.state.draft.cur, ['scdConfig', 'options'])) ? val(NS.state.draft.cur, ['scdConfig', 'options']) : {}, key)) {
            put([{ path: O(key), value: clone(b.val) }]);
            if (key === 'consistencySourceTable') ctx.u.cs = committedCs(NS.state.draft.cur);
          }
        }
        ctx.redraw('rl-ver:' + key);
      }));
      if (isOn(key)) {
        if (key === 'versionOrderField' || key === 'effDtExpr') ctl.appendChild(textInput(ctx, 'rl-' + key, str(op[key]), VER_LABELS[key], (v) => { put([{ path: O(key), value: v.trim() === '' ? undefined : v.trim() }]); paintLive(root, ctx); }, 'mp-mono'));
        else if (key === 'consistencyExcludeFields') ctl.appendChild(textInput(ctx, 'rl-excl', exList.join(', '), '排除字段（逗号分隔）', (v) => { const a = v.split(',').map((x) => x.trim()).filter((x) => x !== ''); put([{ path: O(key), value: a.length ? a : undefined }]); paintLive(root, ctx); }, 'mp-mono'));
        else {
          const trio = k.el('div', 'mp-rl-trio');
          for (const [prop, ph, mk] of [['name', '源表名', 'rl-cs-name'], ['alias', '别名', 'rl-cs-alias'], ['joinField', '关联字段', 'rl-cs-join']]) {
            const inp = textInput(ctx, mk, ctx.u.cs[prop], ph, (v) => {
              ctx.u.cs[prop] = v;
              const c = ctx.u.cs;
              if (c.name.trim() && c.alias.trim() && c.joinField.trim()) put([{ path: O(key), value: { name: c.name.trim(), alias: c.alias.trim(), joinField: c.joinField.trim() } }]);   // 三格写全才进草稿
              paintLive(root, ctx);
            }, 'mp-mono');
            if (ctx.editable) inp.placeholder = ph;
            trio.appendChild(inp);
          }
          ctl.appendChild(trio);
        }
        ctl.appendChild(k.mark(k.el('div', 'mp-gr-hint'), 'rl-ver-hint:' + key));
      }
      body.appendChild(row(VER_LABELS[key], VERS[key], ctl, 'rl-verrow:' + key));
    }
    const sec = k.el('div', 'mp-gr-sec');
    sec.appendChild(fold(ctx, 'ver', versionTitle(op), body));
    return sec;
  }
  function versionTitle(op) {
    const cs = isObj(op.consistencySourceTable) ? op.consistencySourceTable : null;
    const on = [];
    if (hasVal(op.versionOrderField)) on.push('版本链排序');
    if (hasVal(op.effDtExpr)) on.push('生效日期');
    if (cs && hasVal(cs.name) && hasVal(cs.alias) && hasVal(cs.joinField)) on.push('对比源表');
    if (list(op.consistencyExcludeFields).length) on.push('排除字段');
    return '版本链与一致性　' + (on.length ? '已启用 ' + on.length + ' 项：' + on.join('、') : '未启用');
  }

  // ---------------------------------------------------------------- 高级取数（DWD / DIM 共用）
  function advSection(ctx) {
    const k = K();
    const adv = isObj(ctx.cfg.advancedSql) ? ctx.cfg.advancedSql : {};
    const types = Array.isArray(adv.types) ? adv.types.map(str) : (hasVal(adv.type) && adv.type !== 'NONE' ? [str(adv.type)] : []);
    const has = (t) => types.includes(t);
    const body = k.el('div');
    const A = (key) => ['advancedSql', key];
    // type 与 types 的写法照旧页 getAdvancedSqlConfig（:2399–2426）：types 按 APPLY、CTE、CUSTOM_FROM 的顺序，type 取优先级最高的一个（CUSTOM_FROM > APPLY > CTE），都没有是 NONE。关掉某项只改这两个键、内容保留（先核再定 ②）
    const setTypes = (next) => {
      const ord = ADV_TYPES.filter((t) => next.includes(t));
      const type = ord.includes('CUSTOM_FROM') ? 'CUSTOM_FROM' : (ord.includes('APPLY') ? 'APPLY' : (ord.includes('CTE') ? 'CTE' : 'NONE'));
      // 基线只有 type、没有 types 时，types 的隐含默认是由基线 type 推出的那一项：开一项再关回去不留下基线里没有的 types 键
      const bAdv = val(NS.state.draft.base, ['advancedSql']);
      const bTypes = isObj(bAdv) && !hasOwn(bAdv, 'types') && hasVal(bAdv.type) && bAdv.type !== 'NONE' ? [str(bAdv.type)] : [];
      put([{ path: A('types'), value: ord, implicit: bTypes }, { path: A('type'), value: type, implicit: 'NONE' }]);
    };
    const put1 = (key, v) => { put([{ path: A(key), value: v, implicit: '' }]); };
    for (const t of ADV_TYPES) {
      const ctl = k.el('div', 'mp-rl-stack');
      // 互斥只拦「打开」：另一项开着时，当前关着的这一项不能打开；两项都开着的历史组合，任一项都能关（关后 type 按剩余类型推）
      const exclusive = !has(t) && ((t === 'APPLY' && has('CUSTOM_FROM')) || (t === 'CUSTOM_FROM' && has('APPLY')));
      ctl.appendChild(sw(ctx, 'rl-adv-sw:' + t, ADV_LABELS[t], has(t), (on) => { setTypes(on ? [...types, t] : types.filter((x) => x !== t)); ctx.redraw('rl-adv-sw:' + t); }, exclusive));
      if (has(t)) {
        if (t === 'APPLY') ctl.appendChild(textArea(ctx, 'rl-adv-apply', str(adv.applyContent), 'APPLY 内容', (v) => put1('applyContent', v)));
        if (t === 'CUSTOM_FROM') ctl.appendChild(textArea(ctx, 'rl-adv-from', str(adv.customFromContent), '自定义 FROM 内容', (v) => put1('customFromContent', v)));
        if (t === 'CTE') {
          ctl.appendChild(textArea(ctx, 'rl-adv-cte', str(adv.cteContent), 'CTE 内容', (v) => put1('cteContent', v)));
          ctl.appendChild(textInput(ctx, 'rl-adv-alias', str(adv.cteAlias), 'CTE 别名', (v) => put1('cteAlias', v), 'mp-mono'));
        }
      }
      body.appendChild(row(ADV_LABELS[t], t === 'APPLY' ? '追加到 FROM 之后（与自定义 FROM 互斥）' : (t === 'CTE' ? '添加到脚本开头' : '完全替换源表配置和 JOIN（与 APPLY 互斥）'), ctl, 'rl-advrow:' + t));
    }
    if (has('CUSTOM_FROM')) body.appendChild(k.mark(k.el('div', 'mp-gr-hint', ADV_NOTE_CUSTOM), 'rl-adv-note'));
    else if (types.length >= 2) body.appendChild(k.mark(k.el('div', 'mp-gr-hint', ADV_NOTE_MULTI), 'rl-adv-note'));
    const sec = k.el('div', 'mp-gr-sec');
    const names = ADV_TYPES.filter(has).map((t) => ADV_LABELS[t]);
    sec.appendChild(fold(ctx, 'adv', '高级取数　' + (names.length ? '已启用 ' + names.length + ' 项：' + names.join('、') : '未启用'), body));
    return sec;
  }

  // ---------------------------------------------------------------- 本地提示与标题的就地刷新（输入时不重画，焦点不丢）
  function paintLive(root, ctx) {
    const k = K();
    const cfg = ctx.cfg;
    const fh = k.findMp(root, 'rl-filter-hint');
    if (fh) { const v = ctx.layer === 'DIM' ? sfShown(val(cfg, ['scdConfig', 'options', 'stateFilter'])) : str(val(cfg, ['dwdConfig', 'filterCondition'])); fh.textContent = v.trim() === '' ? (ctx.layer === 'DIM' ? NO_FILTER_DIM : NO_FILTER_DWD) : ''; }
    const hh = k.findMp(root, 'rl-hash-hint');
    if (hh) {
      const hc = val(cfg, ['dwdConfig', 'hashConfig']);
      const user = isObj(hc) && Array.isArray(hc.userExcludeFields) ? list(hc.userExcludeFields) : [];
      const have = new Set([...k.arrOf(cfg, 'DWD', 'fields'), ...k.arrOf(cfg, 'DWD', 'derived')].filter(isObj).map((e) => str(e.targetField || e.name).trim().toLowerCase()));
      const miss = user.filter((x) => !have.has(x.toLowerCase()));
      hh.textContent = miss.length ? '这些名字不在已选字段里：' + miss.join('、') : '';
    }
    if (ctx.layer === 'DIM') {
      const o = isObj(val(cfg, ['scdConfig', 'options'])) ? val(cfg, ['scdConfig', 'options']) : {};
      const t = k.findMp(root, 'rl-foldtitle:ver');
      if (t) t.textContent = versionTitle(o);
      for (const key of Object.keys(VERS)) {
        const h = k.findMp(root, 'rl-ver-hint:' + key);
        if (!h) continue;
        let filled;
        if (key === 'consistencySourceTable') { const c = ctx.u.cs; filled = c.name.trim() && c.alias.trim() && c.joinField.trim(); } else if (key === 'consistencyExcludeFields') filled = list(o[key]).length > 0; else filled = hasVal(o[key]);
        h.textContent = filled ? '' : NEED_FILL;
      }
      const ab = k.findMp(root, 'rl-idx-add');
      if (ab) ab.disabled = D().isBusy() || !(ctx.u.idx.name.trim() && ctx.u.idx.cols.trim());
    }
  }

  // ---------------------------------------------------------------- 重画与挂载
  function redraw(focusKey) {
    const cur = document.querySelector('[data-mp="step-rules"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    const next = mount(arg);
    cur.parentNode.replaceChild(next, cur);
    if (focusKey) { const t = K().findMp(next, focusKey); if (t && !t.disabled) t.focus(); }
  }
  /**
   * 外壳调用：args = { model, view, abilities }（标准配置的开发视角，view.step === 'rules'）。有「编辑配置」能力且配置读得出来：控件改草稿；没有这个能力（只有验收上线）：整步是文字与禁用控件。
   */
  function mount(args) {
    const k = K();
    const { model, abilities } = args;
    const layer = k.core().layerOf(model) === 'DIM' ? 'DIM' : 'DWD';
    const canEdit = !!abilities.edit;
    const d = canEdit ? D().ensure(model) : null;
    const editable = canEdit && !!d && !d.bad;
    const cfg = canEdit ? (editable ? d.cur : null) : D().configFor(model);
    const root = k.mark(k.el('div', 'mp-panel mp-rl'), 'step-rules');
    root.__mpArgs = args;
    root.appendChild(k.el('h3', 'mp-panel-title', '取数规则'));
    if (cfg === null) { root.appendChild(k.mark(k.el('p', 'mp-panel-text', '这个模型的配置没能读取，没法显示这一步。'), 'rl-no-config')); return root; }
    // 形态检查只看当前分层：明细表只查 dwdConfig 相关块，维度表只查 scdConfig.options 相关块与索引列表，两者都查 advancedSql；另一层的残留配置原样留在草稿里，格式不对也不挡这一步
    const blocks = layer === 'DIM' ? [['scdConfig'], ['scdConfig', 'options'], ['scdConfig', 'options', 'consistencySourceTable'], ['advancedSql']] : [['dwdConfig'], ['dwdConfig', 'hashConfig'], ['dwdConfig', 'changeTracking'], ['advancedSql']];
    const badBlock = blocks.some((p) => { const g = getPath(cfg, p); return g.has && g.val !== null && !isObj(g.val); });
    const idxRaw = layer === 'DIM' ? getPath(cfg, IDX_PATH) : { has: false };
    const badIdx = idxRaw.has && idxRaw.val !== null && (!Array.isArray(idxRaw.val) || idxRaw.val.some((x) => !isObj(x)));
    if (badBlock || badIdx) { root.appendChild(k.mark(k.el('p', 'mp-panel-text', SHAPE_TEXT), 'rl-bad-shape')); return root; }
    const ctx = { model, layer, cfg, editable, u: uiOf(editable ? d.cur : model, cfg), redraw };
    root.__ctx = ctx;
    if (layer === 'DIM') dimSection(ctx, root); else dwdSection(ctx, root);
    root.appendChild(advSection(ctx));
    k.applyBusyTo(root);
    paintLive(root, ctx);
    return root;
  }

  // 保存 / 编辑信息在途时，第 4 步的可改控件统一禁用 / 恢复（登记一次长期有效，回调只读文档里现有的面板）
  if (NS.draft && typeof NS.draft.onBusy === 'function') NS.draft.onBusy(() => { for (const n of document.querySelectorAll('[data-mp="step-rules"]')) { K().applyBusyTo(n); if (n.__ctx) paintLive(n, n.__ctx); } });

  NS.stepRules = Object.freeze({ mount, pendingIndex, pendingCompare, companionName, companionNameIllegal, TRACK_TEXT, TRACK_ON_TEXT, TRACK_OFF_TEXT });
})();

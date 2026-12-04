// ==================== 模型页：开发视角各步的表单（目前有第 1 步「粒度与主键」、第 2 步「来源与关联」）====================
// #121 C3d-1：新模型页（Model_Workbench.html）的脚本，在 model-page-draft.js 之后、model-page-shell.js 之前加载。经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 steps。
// #121 C3d-2 起另有第 2 步「来源与关联」（mountSources，规则见下方「第 2 步」一节的注释）；第 3–5 步仍是外壳里的占位面板。
// 第 1 步（DWD / DIM，方案 §3.7.3 :445、p2 第三节 ①–③）：
//   · DWD：粒度（dwdConfig.dataGranularity，文本框）、主键（dwdConfig.primaryKeys，多选：候选 = 当前配置里的输出字段名，取法与「字段口径」页签同源——model-page-sql.js 的 categoryMap 的 entries：映射字段的目标名 + 派生字段名；
//     没有候选时一句「选好主表与字段后回来设置」，已有的主键照样显示、可以删）、更新策略三项（全量覆盖 FULL_OVERWRITE → _df、增量追加 INCREMENTAL_APPEND → _di、分区覆盖 PARTITION_OVERWRITE → _dp）；
//   · DIM：保留历史的方式（scdConfig.scdType：SCD1 / SCD2 / HYBRID）、业务标识（scdConfig.businessKey）、版本键（scdConfig.versionKey）——字段名与形状照旧页面（已删除；见本次切换提交之前的版本，如 ef762254）的 getScdConfig 与生成器 generateDimDDLFromConfig（model-script-gen.js:151–233）；
//     更新周期只读显示推导结果（SCD1 → 每日全量 df，其余 → 每日增量 di，与服务端 prepare-output.js 的 deriveUpdateCycle 一致），草稿改了 SCD 类型时同步变；
//   · 基础信息区（这张表）独立于配置渲染：dim_config 解析失败时它照常显示、「编辑信息」可用，只有配置表单（与保存版本）停用；
//   · 两层共有：中文描述（table_comment）只读 +「编辑信息」；DIM 的粒度（grain_note）只读 +「编辑信息」；表名、分层只读并注明「注册后不能修改」（方案 §3.7.6 :477）；配置方式只读（旁注：改为登记实现请联系管理员经接口处理）。
// 规则：控件改的是草稿（model-page-draft.js 的 ModelPage.state.draft.cur），每次改动经 draft.setValue / draft.edit 统一收尾（保存条、草稿预览、离开提醒）；编辑信息直接 PUT、成功后用服务端确认的值更新页面状态，草稿不受影响；
//   保存 / 编辑信息在途时所有可改的控件（data-lock）禁用；只有「验收上线」能力（没有「编辑配置」）时全部是文字，没有控件、没有「编辑信息」；DOM 一律 createElement + textContent。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 常量
  const STRATEGIES = Object.freeze([
    { value: 'FULL_OVERWRITE', label: '全量覆盖（表名后缀 _df：每日全量覆盖）' },
    { value: 'INCREMENTAL_APPEND', label: '增量追加（表名后缀 _di）' },
    { value: 'PARTITION_OVERWRITE', label: '分区覆盖（表名后缀 _dp）' },
  ]);
  const SCD_OPTIONS = Object.freeze([
    { value: 'SCD1', label: '只保留最新（SCD1）' },
    { value: 'SCD2', label: '保留全部历史（SCD2）' },
    { value: 'HYBRID', label: '按字段混合（HYBRID）' },
  ]);
  /** 业务标识 / 版本键控件对基线原值的读法：去首尾空格后的文字（null / 缺省读作空串）——输入写草稿时本来就去空格，所以基线带空格时输入「去掉空格后相同」的值算回到基线（恢复基线原值，不脏）。 */
  const trimShown = (raw) => String(raw === null || raw === undefined ? '' : raw).trim();
  const DEFAULT_STRATEGY = 'FULL_OVERWRITE';   // 配置里没写更新策略时，服务端 deriveUpdateCycle 与摘要行都按全量覆盖
  /** 控件对基线里 updateStrategy 原值的读法：null / 空 / 缺省都显示成全量覆盖（草稿回到这个显示值时恢复基线原值，不写显式值）。 */
  const strategyShown = (raw) => (raw === null || raw === undefined || String(raw).trim() === '' ? DEFAULT_STRATEGY : String(raw));
  const READ_ONLY_NOTE = '你没有编辑配置的权限，这里只能查看';
  const NO_CONFIG_TEXT = '这个模型的配置没能读取，没法显示这一步。';
  const NO_CAND_TEXT = '选好主表与字段后回来设置';
  // 缺省值写明（不是一句「未设置」）：DWD 没有主键时生成器按 ['id']（model-script-gen.js:2490）；DIM 没选保留历史的方式时服务端按每日增量 di 推导（prepare-output.js:41，只有 SCD1 才是 df）
  const NO_PK_TEXT = '未设置，生成时按 id';
  // 显式空数组（primaryKeys: []）与缺省键不同：生成器 primaryKeys || ['id'] 里 [] 是真值，生成的表没有主键（model-script-gen.js:2490 / :2589 同写法）
  const NO_PK_EMPTY_TEXT = '未设置（生成的建表语句执行不了）';
  const NO_PK_EMPTY_HINT = '还没有设置主键，保存前需要设置';
  const NO_PK_MISSING_HINT = '还没有设置主键：保存时按 id 作主键';
  const NO_SCD_TEXT = '未选择，保存时按每日增量（di）';

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasVal = (v) => str(v).trim() !== '';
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
  /** 可改的控件打上 data-lock：保存 / 编辑信息在途时统一禁用（onBusy 监听 + 创建时按当时状态设一次）。 */
  const lock = (node) => { node.setAttribute('data-lock', '1'); return node; };
  function applyBusyTo(rootNode) {
    const busy = draft().isBusy();
    for (const n of rootNode.querySelectorAll('[data-lock]')) n.disabled = busy;
  }

  // 展开中的「编辑信息」小表单的状态（{ field, base, text, err, ask }）放在草稿里（ModelPage.state.draft.info，见 model-page-draft.js）：
  // 同一时刻只开一个；离开提醒 / 保存条 / 视角切换提醒都读它；随草稿一起由 clearState 清掉。

  // ---------------------------------------------------------------- 行
  function labelRow(label, valueNode, note) {
    const row = el('div', 'mp-gr-row');
    row.appendChild(el('div', 'mp-gr-lab', label));
    const val = el('div', 'mp-gr-val');
    val.appendChild(valueNode);
    if (note) val.appendChild(el('span', 'mp-gr-note', note));
    row.appendChild(val);
    return row;
  }
  function textValue(text, name) {
    const node = hasVal(text) ? el('span', 'mp-gr-text', str(text)) : el('span', 'mp-na', '未填写');
    if (name) mark(node, name);
    return node;
  }

  // ---------------------------------------------------------------- 编辑信息（页内展开，不弹窗）
  /**
   * 一行带「编辑信息」的基础信息。redrawFn 是这一行所在的步骤面板的重画函数（展开 / 收起小表单、提交失败后调用）；不给就用本文件第 1 步的 redraw（只重画 step-grain 面板，标准配置第 1 步的行为就是这条路径，逐字不变）。
   * #121 C4e 起导出给 ODS 的「来源登记」步骤复用（model-page-ods-steps.js 传自己的重画函数）：小表单、提交、冲突处理只有这一份实现。
   */
  function infoRow(model, label, field, canInfo, redrawFn) {
    const rd = typeof redrawFn === 'function' ? redrawFn : redraw;
    const wrap = el('div', 'mp-gr-inforow');
    mark(wrap, 'info-row:' + field);
    const row = labelRow(label, textValue(model[field], 'info-value:' + field));
    const D = draft();
    const inf = canInfo ? D.info(model) : null;
    if (canInfo) {
      const b = lock(btn('mp-link', '编辑信息', () => { const r = D.openInfo(model, field); rd(); if (r === 'open') focusInput(field); }, 'info-edit:' + field));
      if (inf && inf.field === field) b.hidden = true;
      row.lastChild.appendChild(b);
    }
    wrap.appendChild(row);
    if (inf && inf.field === field) wrap.appendChild(infoForm(model, field, inf, rd));
    return wrap;
  }
  const INFO_LABELS = Object.freeze({ table_comment: '中文描述', grain_note: '粒度', tech_owner: '技术负责人' });
  function infoForm(model, field, inf, rd) {
    const D = draft();
    const form = mark(el('div', 'mp-gr-infoform'), 'info-form:' + field);
    const input = lock(el('input', 'mp-gr-input'));
    input.type = 'text';
    input.value = inf.text;
    mark(input, 'info-input:' + field);
    input.setAttribute('aria-label', INFO_LABELS[field] || field);
    input.addEventListener('input', () => { D.setInfoText(input.value); });
    const save = lock(btn('mp-btn', '保存', () => submitInfo(model, field, rd), 'info-save:' + field));   // 次按钮：每屏只有保存条的「保存版本」一个琥珀主按钮
    const cancel = lock(btn('mp-btn', '取消', () => { D.closeInfo(); rd(); }, 'info-cancel:' + field));
    append(form, input, save, cancel);
    if (inf.err) { const err = mark(el('div', 'mp-gr-err', inf.err), 'info-error:' + field); err.setAttribute('role', 'alert'); form.appendChild(err); }
    if (inf.ask) {
      // 点了另一个字段的「编辑信息」而这里还有没提交的文字：不替换，页内问一句
      const ask = mark(el('div', 'mp-gr-ask'), 'info-ask:' + field);
      ask.setAttribute('role', 'alert');
      ask.appendChild(el('span', 'mp-notice-text', '这段文字还没有保存，要放弃它去编辑「' + (INFO_LABELS[inf.ask] || inf.ask) + '」吗？'));
      ask.appendChild(lock(btn('mp-btn', '放弃这段文字', () => { const target = inf.ask; D.openInfo(model, target, true); rd(); focusInput(target); }, 'info-ask-discard:' + field)));
      ask.appendChild(lock(btn('mp-btn', '继续编辑', () => { D.keepInfo(); rd(); focusInput(field); }, 'info-ask-keep:' + field)));
      form.appendChild(ask);
    }
    form.appendChild(el('div', 'mp-gr-hint', '编辑信息直接保存，不产生新版本。'));
    return form;
  }
  function focusInput(field) {
    const input = document.querySelector('[data-mp="info-input:' + field + '"]');
    if (input) input.focus();
  }
  /** 提交也计入草稿脚本的「在跑的回调处理」（D.track）：editInfo 返回之后这里还有写错误文字、重画、移焦点的收尾，测试的 whenSettled 要等到它们也走完。 */
  function submitInfo(model, field, rd) { return draft().track(doSubmitInfo(model, field, rd)); }
  async function doSubmitInfo(model, field, rd) {
    const D = draft();
    const inf = D.info(model);
    if (!inf || inf.field !== field || D.isBusy()) return;
    const value = D.infoNorm(inf.text);   // 与脏判定同一规范化
    const out = await D.editInfo(model, field, value, () => { D.closeInfo(); });
    if (out.stale === true) return;   // 页面已清理 / 重新取数 / 换了模型：什么都不画
    if (!out.ok) {   // out.stale === 'value'（别人先改过）也走这里：小表单不关，提示文字与基线 draft.js 已写好，这里重画并把焦点放回输入框；用户再点保存就是带新预期值的再次提交
      const now = D.info(model);
      if (!now || now.field !== field) return;
      D.setInfoError(out.text);
      rd();
      focusInput(field);
    }
  }
  /** 只重画第 1 步这块面板（草稿与保存条不动）；面板不在文档里（用户已切走）就什么都不做。 */
  function redraw() {
    const cur = document.querySelector('[data-mp="step-grain"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    const next = mount(arg);
    cur.parentNode.replaceChild(next, cur);
  }

  // ---------------------------------------------------------------- DWD
  function dwdKeys(cfg) { return isObj(cfg.dwdConfig) && Array.isArray(cfg.dwdConfig.primaryKeys) ? cfg.dwdConfig.primaryKeys.map((k) => str(k)) : []; }
  /** 配置里写了 primaryKeys 且是空数组（显式空）；缺省键 / null 不算——它们生成时按 id。 */
  function pkExplicitEmpty(cfg) { return isObj(cfg.dwdConfig) && Array.isArray(cfg.dwdConfig.primaryKeys) && cfg.dwdConfig.primaryKeys.length === 0; }
  /** 主键候选 =当前配置里的输出字段名（映射字段的目标名 + 派生字段名，同名只留一个，顺序同配置）；取不出来按没有。 */
  function candidates(cfg) {
    try {
      const { entries } = NS.sql.categoryMap(cfg, 'DWD');
      const out = [];
      for (const [name] of entries.fields) if (!out.includes(name)) out.push(name);
      for (const d of entries.derived) if (!out.includes(d.name)) out.push(d.name);
      return out;
    } catch (e) { return []; }
  }
  /** 主键控件对基线里 primaryKeys 原值的读法：数组按字符串列表读；null / 其他（非数组）读作空列表——草稿回到这个显示值时恢复基线原值（null 加了又删光恢复 null，缺省键 / 显式空数组的区别不受影响）。 */
  const pkShown = (raw) => (Array.isArray(raw) ? raw.map((k) => String(k)) : []);
  function setKeys(keys) { draft().setValue('dwdConfig', 'primaryKeys', keys, undefined, pkShown); }
  function keysBlock(cfg, editable) {
    const box = mark(el('div', 'mp-gr-keys'), 'pk-box');
    const keys = dwdKeys(cfg);
    const list = mark(el('div', 'mp-gr-chips'), 'pk-list');
    if (!keys.length) list.appendChild(el('span', 'mp-na', pkExplicitEmpty(cfg) ? NO_PK_EMPTY_TEXT : NO_PK_TEXT));
    for (const k of keys) {
      const chip = el('span', 'mp-gr-chip');
      chip.appendChild(el('span', 'mp-mono', k));
      if (editable) {
        const rm = lock(btn('mp-gr-chip-x', '×', () => { setKeys(dwdKeys(draft().configFor(arg0.model)).filter((x) => x !== k)); refreshKeys(); }, 'pk-remove:' + k));
        rm.setAttribute('aria-label', '移除主键 ' + k);
        chip.appendChild(rm);
      }
      list.appendChild(chip);
    }
    box.appendChild(list);
    if (editable) {
      const cands = candidates(cfg).filter((n) => !keys.includes(n));
      if (cands.length) {
        const sel = lock(el('select', 'mp-gr-select'));
        mark(sel, 'pk-add');
        sel.setAttribute('aria-label', '添加主键');
        sel.appendChild(Object.assign(el('option', '', '添加主键…'), { value: '' }));
        for (const n of cands) sel.appendChild(Object.assign(el('option', '', n), { value: n }));
        sel.addEventListener('change', () => {
          if (!sel.value) return;
          const now = dwdKeys(draft().configFor(arg0.model));
          if (!now.includes(sel.value)) setKeys([...now, sel.value]);
          refreshKeys();
        });
        box.appendChild(sel);
      } else if (!candidates(cfg).length) box.appendChild(el('div', 'mp-gr-hint', NO_CAND_TEXT));
      if (!keys.length) box.appendChild(mark(el('div', 'mp-gr-hint', pkExplicitEmpty(cfg) ? NO_PK_EMPTY_HINT : NO_PK_MISSING_HINT), 'pk-hint'));   // 显式空数组：生成的建表语句执行不了，保存前要设置；缺键：生成器按 id 作主键
    }
    return box;
  }
  let arg0 = null;   // 当前这块面板的挂载参数（keys 块局部重画要用）
  function refreshKeys() {
    const box = document.querySelector('[data-mp="step-grain"] [data-mp="pk-box"]');
    if (!box || !box.isConnected || !arg0) return;
    const next = keysBlock(draft().configFor(arg0.model) || {}, true);
    box.parentNode.replaceChild(next, box);
    applyBusyTo(next);
  }
  function dwdSection(root, model, cfg, editable) {
    const D = draft();
    const dc = isObj(cfg.dwdConfig) ? cfg.dwdConfig : {};
    // 粒度
    let gran;
    if (editable) {
      gran = lock(el('input', 'mp-gr-input'));
      gran.type = 'text';
      gran.value = str(dc.dataGranularity);
      gran.setAttribute('aria-label', '粒度');
      mark(gran, 'grain-input');
      gran.addEventListener('input', () => { D.setValue('dwdConfig', 'dataGranularity', gran.value); });
    } else gran = textValue(dc.dataGranularity, 'grain-text');
    root.appendChild(labelRow('粒度', gran, editable ? '例如：一行一份合同' : ''));
    // 主键
    root.appendChild(labelRow('主键', keysBlock(cfg, editable)));
    // 更新策略
    const cur = hasVal(dc.updateStrategy) ? str(dc.updateStrategy) : DEFAULT_STRATEGY;
    const group = mark(el('div', 'mp-gr-radios'), 'strategy');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', '更新策略');
    for (const s of STRATEGIES) {
      if (!editable) { if (s.value === cur) group.appendChild(el('span', 'mp-gr-text', s.label)); continue; }
      const lab = el('label', 'mp-gr-radio');
      const r = lock(el('input'));
      r.type = 'radio'; r.name = 'mp-gr-strategy'; r.value = s.value; r.checked = s.value === cur;
      mark(r, 'strategy:' + s.value);
      r.addEventListener('change', () => { if (r.checked) D.setValue('dwdConfig', 'updateStrategy', s.value, DEFAULT_STRATEGY, strategyShown); });
      append(lab, r, el('span', '', s.label));
      group.appendChild(lab);
    }
    if (!editable && !STRATEGIES.some((s) => s.value === cur)) group.appendChild(el('span', 'mp-gr-text', cur));
    root.appendChild(labelRow('更新策略', group, '更新周期保存时由服务端按更新策略确定'));
  }

  // ---------------------------------------------------------------- DIM
  /** 更新周期只读文案：与服务端 deriveUpdateCycle 一致（SCD1 → df，其余 → di）；没选保留历史的方式时还没法确定。 */
  function cycleText(cfg) {
    const sc = isObj(cfg.scdConfig) ? cfg.scdConfig : {};
    if (!hasVal(sc.scdType)) return NO_SCD_TEXT;
    return sc.scdType === 'SCD1' ? '每日全量（df）' : '每日增量（di）';
  }
  function dimSection(root, model, cfg, editable) {
    const D = draft();
    const sc = isObj(cfg.scdConfig) ? cfg.scdConfig : {};
    const cycle = mark(el('span', 'mp-gr-text', cycleText(cfg)), 'cycle');
    // 保留历史的方式
    const group = mark(el('div', 'mp-gr-radios'), 'scd');
    group.setAttribute('role', 'radiogroup');
    group.setAttribute('aria-label', '保留历史的方式');
    for (const o of SCD_OPTIONS) {
      if (!editable) { if (o.value === sc.scdType) group.appendChild(el('span', 'mp-gr-text', o.label)); continue; }
      const lab = el('label', 'mp-gr-radio');
      const r = lock(el('input'));
      r.type = 'radio'; r.name = 'mp-gr-scd'; r.value = o.value; r.checked = o.value === sc.scdType;
      mark(r, 'scd:' + o.value);
      r.addEventListener('change', () => {
        if (!r.checked) return;
        D.setValue('scdConfig', 'scdType', o.value);
        cycle.textContent = cycleText(D.configFor(model) || {});   // 更新周期同步变
      });
      append(lab, r, el('span', '', o.label));
      group.appendChild(lab);
    }
    if (!editable && !group.firstChild) group.appendChild(el('span', 'mp-na', hasVal(sc.scdType) ? str(sc.scdType) : '未设置'));
    root.appendChild(labelRow('保留历史的方式', group));
    // 业务标识 / 版本键
    for (const [label, key, name, hint] of [['业务标识', 'businessKey', 'business-key', '源表里能唯一确定一个业务对象的字段'], ['版本键', 'versionKey', 'version-key', '源表里标记版本先后的字段（可以不填）']]) {
      let node;
      if (editable) {
        node = lock(el('input', 'mp-gr-input'));
        node.type = 'text';
        node.value = str(sc[key]);
        node.setAttribute('aria-label', label);
        mark(node, name);
        // 业务标识 / 版本键写草稿时去首尾空格（旧页面的 getScdConfig 同做法：.trim()；旧页面已删除；见本次切换提交之前的版本，如 ef762254）；失焦时把控件里的值也回填成去掉空格的
        node.addEventListener('input', () => { D.setValue('scdConfig', key, node.value.trim(), undefined, trimShown); });
        node.addEventListener('blur', () => { node.value = node.value.trim(); });
      } else node = textValue(sc[key], name + '-text');
      root.appendChild(labelRow(label, node, editable ? hint : ''));
    }
    root.appendChild(labelRow('更新周期', cycle, '只读：由保留历史的方式推出，保存时由服务端确定'));
  }

  // ---------------------------------------------------------------- 第 1 步
  /**
   * 外壳调用：args = { model, view, abilities }（标准配置的开发视角）。返回这一步的面板。
   * 有「编辑配置」能力且配置读得出来：控件改草稿；没有这个能力（只有验收上线）：全部是文字。面板节点上带着 args（__mpArgs），局部重画时用它。
   */
  function mount(args) {
    const { model, abilities } = args;
    arg0 = args;
    const D = draft();
    const core = NS.core;
    const layer = core.layerOf(model);
    const canEdit = !!abilities.edit;
    const d = canEdit ? D.ensure(model) : null;
    const editable = canEdit && !!d && !d.bad;
    const cfg = canEdit ? (editable ? d.cur : null) : D.configFor(model);
    const root = mark(el('div', 'mp-panel mp-gr'), 'step-grain');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', '粒度与主键'));
    // 这张表：中文描述 / 粒度（DIM）/ 表名 / 分层 / 配置方式（基础信息区独立于配置：配置读不出来时它照样渲染，「编辑信息」按模型身份、权限与在途状态判断）
    const t = el('div', 'mp-gr-sec');
    t.appendChild(el('h4', 'mp-gr-h', '这张表'));
    t.appendChild(infoRow(model, '中文描述', 'table_comment', canEdit));
    if (layer === 'DIM') t.appendChild(infoRow(model, '粒度', 'grain_note', canEdit));
    t.appendChild(labelRow('表名', el('span', 'mp-gr-text mp-mono', str(model.table_name)), '注册后不能修改'));
    t.appendChild(labelRow('分层', el('span', 'mp-gr-text', layer), '注册后不能修改'));
    t.appendChild(labelRow('配置方式', el('span', 'mp-gr-text', '标准配置'), '改为登记实现请联系管理员经接口处理'));
    root.appendChild(t);
    if (cfg === null) { root.appendChild(mark(el('p', 'mp-panel-text', NO_CONFIG_TEXT), 'step-no-config')); applyBusyTo(root); return root; }   // 配置读不出来：只停用配置表单（与保存版本）
    // 主键与历史 / 粒度与主键
    const body = el('div', 'mp-gr-sec');
    body.appendChild(el('h4', 'mp-gr-h', layer === 'DIM' ? '主键与历史' : '粒度、主键与更新方式'));
    if (layer === 'DIM') dimSection(body, model, cfg, editable); else dwdSection(body, model, cfg, editable);
    root.appendChild(body);
    applyBusyTo(root);
    return root;
  }

  // ================================================================ 第 2 步「来源与关联」（#121 C3d-2，方案 §3.7.3 :446、补充示例 dim-2、v0.3 第 2 步）
  // 来源表条目 = dim_config.sourceTables 里的 { name, alias, isPrimary, joinType, joinCondition }（DWD / DIM 同一个位置，旧页面的同一结构，旧页面已删除；见本次切换提交之前的版本，如 ef762254）；关联条件服务端只存字符串。
  //   · 主表（第一个 isPrimary 的条目，生成器 buildFromClause 同口径）：表名 + 别名；「设为主表」= 该条目 isPrimary:true、其余 isPrimary:false，不自动改写别的条件（页内说明）；
  //   · 字典翻译：右表名等于字典表常量（ModelPage.sql.DICT_TABLE，与「完整 SQL」「来源关联」同一个常量，Q66）的关联集中成一组，「＋ 新增字典翻译」按「<主表别名>.<编码字段> = <别名>.DataItemID」的模板起手；
  //   · 其他关联：表名 / 别名 / 关联方式 / 条件；条件能被 ModelPage.sources.parseJoinCondition 解析成纯「别名.列 = 别名.列」等式（AND 连接、没有注释和字面量）的显示成逐行两个字段框（候选 = 已声明别名 + 该别名对应表在目录里能取到的字段，取不到只能手填），
  //     改字段框时按「a.x = b.y AND …」重写文本（Q98）；解析不了的保留文本框、逐字不动；字段框 ↔ 文本框可以互切（文本切回字段框只在能拆时允许）；
  //   · 基数徽章：直接调 ModelPage.sources.describeSources（与「来源关联」页签同一份判定，文案一致），对草稿配置现场判，不另写一套解析或判定；本地提示（别名为空 / 重名 / 条件引用未声明别名等）只提示不拦保存（硬要求 6）；
  //   · 草稿：所有改动经 ModelPage.draft.edit（保存条、离开提醒、右栏草稿预览自动生效）；「关联表字段勾选」属字段映射，放 C3e（Q98）。
  // codex 106 审查修订（2026-11-22）的口径：
  //   · 已有条件行（从条件文本拆出来的行）在编辑中没写完整时，草稿与预览仍用它「最近一次完整的等式」（pair.ok），行旁提示「这一行还没写完整，暂按原来的「a.x = b.y」」；写完整就替换，点「删除条件」才移除；新加的半成品行不进草稿；
  //   · 「有未提交输入」（离开提醒）按状态判定（Q106-A）：任一字段框的框内文字 ≠ 这一行上次提交成功（两边写完整的 change）的文字就算；没写完整的失焦（change）不更新「上次提交」的文字、不写草稿、不清除这条记录，
  //     只有提交成功、改回原样（新行改回空）、删这一行、改为手写 / 字段框、删整条关联、放弃修改 / 重新取数才会清；
  //   · 回到基线就恢复基线原样：单行输入框（表名 / 别名 / 关联方式）比较前去首尾空格；手写条件文本框按文本框的换行归一化（CRLF → LF）比较、保留首尾空白；字段框按原始字符串全等；关联方式下拉的选项含基线里的值；设为主表往返之后其余条目的 isPrimary 恢复基线原值；
  //   · 分组 / 主表：表名提交（change）之后条目类别变了（改成字典表常量）立即重画；「设为主表」点的时候按条目此刻类别重新判断；
  //   · 关联区顶部显示 describeSources 的 note；DIM 只有 FDL 脚本在拼关联时关联方式旁注明按 LEFT 判；
  //   · 重名提示只算进语句的条目（主表 + 有关联条件的关联，与 describeSources 声明别名的集合同口径），没进语句的条目与别的条目同名时另提示「补齐条件后会重名」。
  //   · 标黄的关联文案在整页提醒（概览）与行内（定位）各出现一次——保留（codex 106 预筛复看，登记）。
  const JOIN_TYPES = Object.freeze(['LEFT JOIN', 'INNER JOIN', 'LEFT OUTER JOIN', 'JOIN']);
  const DICT_KEY_COL = 'DataItemID';   // 字典表的编码列（v0.3 示例 :4099：ON c.编码字段 = 别名.DataItemID）
  const REF_RE = /^[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*$/;   // 字段框的值：别名.列（与 parseJoinCondition 的标识符口径一致）
  const NO_SHAPE_TEXT = '来源表的格式不对，这里没法编辑。';
  const COND_TEXT_NOTE = '不能拆成左 = 右的条件保留为文本';
  const PAIR_HINT = '有条件没写完整（左右两边都要写成「别名.字段名」），没写完整的不会进语句';
  const TO_TEXT_NOTE = '没写完整的行会被丢弃';
  const heldToTextNote = (eqs) => '没写完整的行按「' + eqs.join('」「') + '」写入文本';
  const NO_MAIN_TEXT = '还没有设置主表';
  const NO_JOIN_TEXT = '还没有其他关联';
  const NO_DICT_TEXT = '还没有字典翻译';
  const MODELS_LOADING = '正在读取已登记的模型（表名候选、字段候选和关联基数要用）…';
  const MODELS_FAIL = '没能读取已登记的模型：表名候选和字段候选不全，关联基数按「右表主键未知」显示；仍然可以手填。';
  // 401（authFetch 已调 logout，登出会跳转登录页；跳转没发生 / 还没完成时面板还在）：结束「读取中」，写明原因并给「重试」（codex 106A L-2）
  const MODELS_AUTH = '登录状态失效，重新登录后点重试';
  const FDL_JOIN_NOTE = 'FDL 脚本按 LEFT JOIN 拼接，基数按 LEFT 判断';   // DIM 只有 FDL 脚本在拼关联（自定义 FROM / 没有主表）：关联方式旁说明徽章按 LEFT 判（codex 106A M-6）
  const holdText = (eq) => '暂按「' + eq + '」（上次写完整的样子）';
  const dupLaterText = (alias) => '别名「' + alias + '」与语句里已有的别名重名（不分大小写）；这一行补齐关联条件进入语句后，引用它会说不清是哪张表';
  const dupLaterGroupText = (alias) => '别名「' + alias + '」被几条还没有关联条件的条目同时使用；它们同时补齐关联条件后会重名，引用它会说不清是哪张表';
  const NAME_LIST_ID = 'mp-sx-names';
  const REF_LIST_ID = 'mp-sx-refs';
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  const uniq = (list) => list.filter((x, i) => list.indexOf(x) === i);
  const asciiLower = (s) => String(s).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));   // 与 model-page-sources.js 的重名分组同一个折叠函数
  const dictName = () => (NS.sql && typeof NS.sql.DICT_TABLE === 'string' ? NS.sql.DICT_TABLE : '');
  const refOk = (v) => REF_RE.test(String(v).trim());

  // ---- 已登记的模型列表（候选与基数判定要用；同一代次内只取一次，出错可点「重试」；与「来源关联」页签的缓存互不相干）
  const MODELS = { gen: -1, state: 'idle', list: [], task: null };   // state：idle / loading / ok / error / auth（401）
  const modelTasks = new Set();
  const modelLogList = [];   // 测试用：每次发出的请求一条 { seq, gen, done, outcome }；outcome = applied / discarded（过期或被取代，回包什么都没写）/ auth / failed / error（处理本身出错）
  let modelSeq = 0;
  function resetModels() { MODELS.gen = -1; MODELS.state = 'idle'; MODELS.list = []; MODELS.task = null; }
  const modelList = () => (MODELS.state === 'ok' ? MODELS.list : []);
  async function fetchModels() {
    try {
      const res = await authFetch('/api/models');
      if (res === null) return { unauthorized: true };
      if (!res.ok) return { ok: false };
      let body;
      try { body = await res.json(); } catch (e) { return { ok: false }; }
      if (!NS.sources.validModelList(body)) return { ok: false };
      return { ok: true, list: body };
    } catch (e) { return { ok: false }; }
  }
  /** 取模型列表：idle 时发请求；loading 时不重复发；ok / error 时只有 force（点「重试」）才再发。回包回来先核对代次与这次任务还是当前的，过期的什么都不写。 */
  function startModels(force) {
    const gen = NS.core.currentGen();
    if (MODELS.gen !== gen) { resetModels(); MODELS.gen = gen; }
    if (MODELS.state === 'loading' || (MODELS.state !== 'idle' && !force)) return;
    MODELS.state = 'loading';
    const entry = { seq: modelSeq += 1, gen, done: false, outcome: null };
    modelLogList.push(entry);
    if (modelLogList.length > 50) modelLogList.shift();
    const task = fetchModels().then((r) => {
      if (MODELS.task !== task || MODELS.gen !== NS.core.currentGen()) { entry.outcome = 'discarded'; return; }
      MODELS.task = null;
      if (r.unauthorized) { MODELS.state = 'auth'; MODELS.list = []; entry.outcome = 'auth'; }   // 401：authFetch 已登出；面板可能还在（登出的跳转没完成 / 被拦）：不能停在「读取中」，写明原因、给「重试」
      else if (r.ok) { MODELS.state = 'ok'; MODELS.list = r.list; entry.outcome = 'applied'; } else { MODELS.state = 'error'; MODELS.list = []; entry.outcome = 'failed'; }
      const p = livePanel();
      if (p) p.__sx.update(true);
    }).catch((e) => { entry.outcome = 'error'; console.error('[model-page] 读取模型列表之后的处理出错', e); }).then(() => { entry.done = true; });
    MODELS.task = task;
    modelTasks.add(task);
    const done = () => modelTasks.delete(task);
    task.then(done, done);
  }
  /** 测试用：所有发出过的模型列表请求（含过期的、已被新代次取代的旧任务）都处理完（每个任务的 task = 取数 + 回包处理 + 记录收尾）之后落定。任务在自己落定之前一直留在 modelTasks 里，被取代也不例外。 */
  const whenIdle = () => Promise.all([...modelTasks]).then(() => undefined);
  /** 测试用：最近 50 次模型列表请求的记录（序号 / 发出时的代次 / 是否处理完 / 结局）——旧任务的回包被丢弃也看得见（done = true，outcome = discarded）。 */
  const modelLog = () => modelLogList.map((e) => ({ seq: e.seq, gen: e.gen, done: e.done, outcome: e.outcome }));
  if (typeof NS.registerCleanup === 'function') NS.registerCleanup(resetModels);

  // ---- 候选
  function parseObj(v) {
    if (isObj(v)) return v;
    if (typeof v !== 'string' || !v.trim()) return null;
    try { const c = JSON.parse(v); return isObj(c) ? c : null; } catch (e) { return null; }
  }
  /** 某张表在目录里能取到的字段名：按表名找到唯一的模型——ODS 取 ods_config 的字段快照，DWD / DIM 取配置里的输出字段（与第 1 步主键候选同源，model-page-sql.js 的 categoryMap）；登记实现 / 伴生表 / 找不到 / 取不出来按没有。 */
  function fieldsOf(name) {
    const row = NS.sources.findModelByName(modelList(), name);
    if (!row || row.config_mode === 'custom' || hasVal(row.companion_of)) return [];
    const layer = str(row.layer).toUpperCase();
    try {
      if (layer === 'ODS') {
        const oc = parseObj(row.ods_config);
        const snap = oc && Array.isArray(oc.source_columns_snapshot) ? oc.source_columns_snapshot : [];
        return uniq(snap.filter((c) => isObj(c) && typeof c.column_name === 'string' && c.column_name.trim() !== '').map((c) => c.column_name.trim()));
      }
      if (layer === 'DWD' || layer === 'DIM') {
        const cfg = parseObj(row.dim_config);
        if (!cfg) return [];
        const { entries } = NS.sql.categoryMap(cfg, layer);
        return uniq([...entries.fields.map((f) => f[0]), ...entries.derived.map((x) => x.name)]);
      }
    } catch (e) { return []; }
    return [];
  }
  /** 表名候选：已登记的 ODS / DWD / DIM 表名（不含伴生表和本表自己），不强制。 */
  function tableNameCandidates(model) {
    return uniq(modelList().filter((m) => isObj(m) && m.id !== model.id && typeof m.table_name === 'string' && m.table_name.trim() !== '' && !hasVal(m.companion_of) && ['ODS', 'DWD', 'DIM'].includes(str(m.layer).toUpperCase())).map((m) => m.table_name));
  }
  /** 字段框候选：每个已声明的条目一组「别名.字段」（主表别名为空时生成器用 src，也算已声明，codex 106A L-1）；该表在目录里取不到字段时只给「别名.」（已声明别名，字段手填）。 */
  function refCandidates(tables) {
    const mainAt = tables.findIndex((t) => t.isPrimary);
    const out = [];
    tables.forEach((t, i) => {
      const alias = str(t.alias).trim() || (i === mainAt ? 'src' : '');
      if (!alias) return;
      const fs = fieldsOf(t.name);
      if (!fs.length) out.push(alias + '.'); else for (const f of fs) out.push(alias + '.' + f);
    });
    return uniq(out);
  }

  // ---- 条件文本 ↔ 字段框
  /** 条件能不能拆成字段框：空条件（新加的关联）可以；有注释的不行（重写会丢掉旧页面常写的行尾注释）；能被 parseJoinCondition 解析、且每个等式两侧都是「别名.列」（没有字面量）的可以。 */
  function splittable(text) {
    const t = str(text);
    if (t.trim() === '') return true;
    if (/--|\/\*/.test(t)) return false;
    const eqs = NS.sources.parseJoinCondition(t);
    return !!eqs && eqs.every((e) => !e.l.lit && !e.r.lit);
  }
  /**
   * 条件文本 → 字段框里的行 { l, r, ok, cl, cr }。字段框行的草稿规则（codex 106A / 106RA 同源 HIGH 之后的集合级规则）：
   *   · 每行写进草稿的内容 = ok（这一行「上次提交（字段框 change：失焦 / 回车）时写完整的等式」），只在提交时更新；编辑中途（input）一律沿用 ok，不实时写中间状态
   *     （逐键退格经过的 b.customer_i 这类「别名.前缀」也算写完整，写进草稿就把约束悄悄改了）；
   *   · 从已有条件拆出来的行一开始就有 ok；新加的行（空行 / 字典翻译模板 / 「＋ 添加条件」）首次提交写完整之前没有 ok、不进草稿，首次提交之后同样有 ok；点「删除条件」才移除；
   *   · cl / cr = 上次提交成功（两边写完整的 change）时两个框里的文字（新行 = 创建时框里的文字，通常是空）；和现在的文字不同 = 有未提交的输入，离开提醒要算（Q106-A：按状态判定，
   *     没写完整的 change / 失焦不更新 cl / cr、不清除记录，只在提交成功、改回原样、删行、改为手写 / 字段框、删除整条关联、放弃修改 / 重新取数时自然消失）。
   */
  function pairsFromText(text) {
    if (str(text).trim() === '') return [{ l: '', r: '', ok: null }];
    const eqs = NS.sources.parseJoinCondition(str(text));
    if (!eqs) return [{ l: '', r: '', ok: null }];
    return eqs.map((e) => { const l = e.l.alias + '.' + e.l.col, r = e.r.alias + '.' + e.r.col; return { l, r, ok: l + ' = ' + r }; });
  }
  const pairDone = (p) => refOk(p.l) && refOk(p.r);
  const pairEq = (p) => (pairDone(p) ? p.l.trim() + ' = ' + p.r.trim() : null);
  /** 这一行进条件文本的样子：上次提交的等式（没有 = 新加的行还没提交过完整的，不进文本）。 */
  const pairLine = (p) => p.ok || '';
  /** 字段框 → 条件文本：按「a.x = b.y AND …」连接。 */
  const pairsText = (pairs) => pairs.map(pairLine).filter((t) => t !== '').join(' AND ');
  /** 新加的行提交过但没写完整（不进语句）。 */
  const pairDropped = (p) => !p.ok && !pairDone(p) && (hasVal(p.l) || hasVal(p.r));
  /** 这一行现在框里的样子与上次提交的等式不同（没写完整，或写了新值还没提交）：草稿暂按 ok。 */
  const pairHeld = (p) => !!p.ok && pairEq(p) !== p.ok;
  const pairsDropped = (pairs) => pairs.some(pairDropped);
  /** 第一次用到时补上 cl / cr（创建行的地方不用都写）：当时框里的文字就是「上次提交」的文字。 */
  const syncCommitted = (p) => { if (p.cl === undefined) { p.cl = p.l; p.cr = p.r; } return p; };
  const uncommitted = (p) => { syncCommitted(p); return p.l.trim() !== str(p.cl).trim() || p.r.trim() !== str(p.cr).trim(); };
  /**
   * 有未提交输入的字段框行：记在 SRC_UI 里「当前 d.cur 的那份界面状态」的 pending 集合上（下面 srcUi）。记录按 d.cur 的身份推导：d.cur 一换（放弃修改、切视角时放弃修改、重新取数换整份草稿）
   * 旧集合随旧 cur 一起不可达，hasPending 读到的是新 cur 的（空）集合——不写「清除再恢复」，也不依赖谁记得去清（codex 合并批预筛 MED-1：记录原先挂在草稿对象上，只有挂第 2 步时才重置）。
   * 判定只依据 ModelPage.state（clearState 之后草稿为空，自然为假）。
   */
  function setPending(p, on) {
    const d = NS.state && NS.state.draft;
    if (!d || !d.cur) return;
    const u = on ? srcUi(d) : SRC_UI.get(d.cur);
    if (!u) return;
    if (on) u.pending.add(p); else u.pending.delete(p);
  }
  const pendingCount = () => { const d = NS.state && NS.state.draft; const u = d && d.cur ? SRC_UI.get(d.cur) : null; return u ? u.pending.size : 0; };
  const hasPending = () => pendingCount() > 0;

  // ---- 界面状态（不进配置）：每个条目的条件显示方式与字段框里的行、主表切换后的说明。按草稿里的 cur 对象存：放弃修改（cur 换成基线的新副本）、重新取数（整份草稿换新）都从头来；保存提示 unchanged 时 cur 不变、状态保留
  const SRC_UI = new WeakMap();
  function srcUi(d) { let u = SRC_UI.get(d.cur); if (!u) { u = { rows: new WeakMap(), note: null, orig: new WeakMap(), baseRef: null, pending: new Set() }; SRC_UI.set(d.cur, u); } syncOrig(u, d); return u; }
  /**
   * 条目与基线的对应（u.orig：cur 里的条目 → 它在基线 sourceTables 里的下标）：草稿刚建（或保存提示 unchanged、基线换成 cur 的副本）时 cur 与基线逐字相同，按位置对应；
   * 此后新增的条目没有对应的基线条目。基线对象换了就重新对应（只在两边逐字相同时才对应，不同就一个也不对应——宁可不恢复也不恢复错）。
   */
  function syncOrig(u, d) {
    if (u.baseRef === d.base) return;
    u.baseRef = d.base;
    u.orig = new WeakMap();
    const cur = Array.isArray(d.cur.sourceTables) ? d.cur.sourceTables : [], base = Array.isArray(d.base.sourceTables) ? d.base.sourceTables : [];
    if (draft().canon(cur) !== draft().canon(base)) return;
    cur.forEach((e, i) => { if (isObj(e)) u.orig.set(e, i); });
  }
  /** 这个条目在基线里的原样（新增的条目没有、对应不上也没有）。 */
  function origOf(entry) {
    const d = NS.state && NS.state.draft;
    if (!d) return null;
    const i = srcUi(d).orig.get(entry);
    const base = Array.isArray(d.base.sourceTables) ? d.base.sourceTables : [];
    return i !== undefined && isObj(base[i]) ? base[i] : null;
  }
  function rowState(u, entry) {
    let st = u.rows.get(entry);
    if (!st) { const can = splittable(entry.joinCondition); st = { mode: can ? 'fields' : 'text', pairs: can ? pairsFromText(entry.joinCondition) : [{ l: '', r: '' }] }; u.rows.set(entry, st); }
    return st;
  }

  // ---- 改草稿
  const shown = (v) => str(v).trim();   // 单行输入框（表名 / 别名 / 关联方式）对基线原值的读法：缺键 / null 读作空串，比较前去首尾空格（与第 1 步 setValue 同一规则）
  const taShown = (v) => str(v).replace(/\r\n?/g, '\n');   // 手写条件文本框对基线原值的读法：缺键 / null 读作空串；浏览器的文本框把 CRLF / CR 统一读成 LF，首尾空白保留（codex 106A M-2：不去空白，否则只增删末尾换行会被当成没改）
  /**
   * 写一个字段：same(基线原值, 要写的值) 为真（控件回到了基线显示的样子）时恢复基线原样（缺键就删键、null 写回 null、原值写回原值——含原来的 CRLF，敲了又删 / 改了又改回不留下空值或改写过的值）；
   * 不是基线条目（新增的，键都是建出来时就有的）、或不相同，直接写。
   */
  function putWith(entry, key, value, same) {
    const o = origOf(entry);
    if (o && same(o[key], value)) { if (hasOwn(o, key)) entry[key] = JSON.parse(JSON.stringify(o[key])); else delete entry[key]; return; }
    entry[key] = value;
  }
  /** 单行输入框：比较前两边都去首尾空格。 */
  const putText = (entry, key, value) => putWith(entry, key, value, (raw, v) => shown(raw) === shown(v));
  /** 手写条件文本框：按文本框的换行归一化（CRLF → LF）得到基线显示值，保留首尾空白逐字比较；相同恢复原始值，否则逐字写入文本框的值。 */
  const putCond = (entry, value) => putWith(entry, 'joinCondition', value, (raw, v) => taShown(raw) === v);
  const baseTables = () => { const d = NS.state && NS.state.draft; return d && Array.isArray(d.base.sourceTables) ? d.base.sourceTables : []; };
  /** 条目此刻在草稿里的类别（与 mountSources 的分组同口径）：第一个 isPrimary = main；右表名等于字典表常量 = dict；其余 join；不在草稿里 = null。 */
  function kindNow(entry) {
    const d = NS.state && NS.state.draft;
    const arr = d && d.cur && Array.isArray(d.cur.sourceTables) ? d.cur.sourceTables : [];
    const i = arr.indexOf(entry);
    if (i < 0) return null;
    if (i === arr.findIndex((t) => t.isPrimary)) return 'main';
    return dictName() !== '' && str(entry.name) === dictName() ? 'dict' : 'join';
  }
  /** 改 sourceTables：经草稿的统一入口（保存条 / 离开提醒 / 右栏草稿预览自动生效）；基线里没有这个数组而改完又是空的，恢复成基线的样子（不留下空数组）。 */
  function editSrc(mutator) {
    return draft().edit((cur) => {
      if (!Array.isArray(cur.sourceTables)) cur.sourceTables = [];
      mutator(cur.sourceTables);
      const d = NS.state && NS.state.draft;
      if (cur.sourceTables.length === 0 && d && !Array.isArray(d.base.sourceTables)) {
        if (hasOwn(d.base, 'sourceTables')) cur.sourceTables = JSON.parse(JSON.stringify(d.base.sourceTables)); else delete cur.sourceTables;
      }
    });
  }
  /** 不撞名的新别名：prefix + 最小的没人用的序号（不分大小写）；bare 为真时先试不带序号的 prefix。 */
  function freshAlias(arr, prefix, bare) {
    const used = new Set(arr.map((e) => asciiLower(str(e.alias).trim())));
    if (bare && !used.has(asciiLower(prefix))) return prefix;
    for (let n = bare ? 2 : 1; ; n++) { if (!used.has(asciiLower(prefix + n))) return prefix + n; }
  }

  // ---- 基数与提示（判定全部来自 ModelPage.sources.describeSources，这里只把结果对应到每一行）
  const DICT_MASK = '\u0000dict-as-join';   // 字典翻译行不出基数徽章，但「条件里有没声明的别名 / 别名重名 / 关联方式不对」这类说明照样要有：再用 describeSources 把字典行当普通关联（右表名换成一个不会登记的占位）判一遍，只取这类说明
  /** 草稿配置的判定：view = describeSources 的原样结果（徽章 / 未参与关联用它），asJoin = 字典行当普通关联的那一遍（只给字典行的说明用；没有字典行时没有）。 */
  function describe(model, cfg) {
    try {
      const view = NS.sources.describeSources(cfg, modelList(), model.id, model.layer);
      const tables = cfg && Array.isArray(cfg.sourceTables) ? cfg.sourceTables : [];
      const dict = dictName();
      const hasDict = dict !== '' && tables.some((t) => isObj(t) && str(t.name) === dict);
      const asJoin = hasDict ? NS.sources.describeSources({ ...cfg, sourceTables: tables.map((t) => (isObj(t) && str(t.name) === dict ? { ...t, name: DICT_MASK } : t)) }, modelList(), model.id, model.layer) : null;
      return { view, asJoin };
    } catch (e) { return null; }
  }
  /**
   * describeSources 把条目分到 main / ignored / dict / others 四处（按 sourceTables 顺序各自成队）：这里按同一个顺序把每个条目对上它的那一项，
   * 对上之后再核一次别名与表名，对不上（口径漂移）就不给基数（宁可没有徽章，不拿别人的结果）。字典行（kind = dict）的 info 来自 asJoin 那一遍（名字是占位）。
   */
  function statusOf(tables, judged) {
    if (!judged) return tables.map(() => ({ kind: 'none', info: null }));
    const { view, asJoin } = judged;
    const others = view.others.slice(), ignored = view.ignored.slice(), asOthers = asJoin ? asJoin.others.slice() : [];
    const mainAt = tables.findIndex((t) => t.isPrimary);
    const dict = dictName();
    return tables.map((t, i) => {
      if (i === mainAt) return { kind: 'main', info: null };
      const isDict = dict !== '' && str(t.name) === dict;
      let info = null, kind;
      if (t.isPrimary || !t.joinCondition) { kind = 'ignored'; info = ignored.shift() || null; } else {
        const viaJoin = asJoin ? (asOthers.shift() || null) : null;   // 每个进语句的关联（含字典行）在 asJoin 那一遍里各占一项，顺序同 sourceTables
        if (isDict) { kind = 'dict'; info = viaJoin; } else { kind = 'join'; info = others.shift() || null; }
      }
      if (info && !(info.alias === str(t.alias) && info.name === (kind === 'dict' ? DICT_MASK : str(t.name)))) info = null;
      return { kind, info };
    });
  }
  const pill = (tone, text, title) => {
    const p = mark(el('span', 'mp-src-pill mp-src-t-' + tone, text), 'src-card');
    if (title) p.title = title;
    return p;
  };
  /** dupKind：'now' = 这一行进语句、语句里有别的进语句的条目用同一个别名；'later' = 这一行没进语句（还没有关联条件）、补齐它就会和当前进语句的别名重名；'later-group' = 待补齐的几行共用别名、语句里还没人用，它们同时补齐后才会重名；'' = 不重名。fdl = DIM 只有 FDL 脚本在拼关联（view.note 非空）。 */
  function paintRow(rowNode, st, dupKind, u, fdl) {
    const entry = rowNode.__entry;
    const cardHost = rowNode.__card, hintHost = rowNode.__hints;
    if (!cardHost || !hintHost) return;
    while (cardHost.firstChild) cardHost.removeChild(cardHost.firstChild);
    while (hintHost.firstChild) hintHost.removeChild(hintHost.firstChild);
    const hint = (kind, text) => { const h = mark(el('div', 'mp-gr-hint mp-sx-hint', text), 'src-hint'); h.setAttribute('data-kind', kind); hintHost.appendChild(h); };
    const alias = str(entry.alias).trim();
    if (alias === '') hint('alias-empty', rowNode.getAttribute('data-kind') === 'main' ? '别名为空：语句里这张表按 src 处理' : '别名为空：这张表在语句里没有别名，条件和字段没法引用它');
    else if (dupKind === 'now') hint('alias-dup', '别名「' + alias + '」与其他条目重名（不分大小写），语句里引用它会说不清是哪张表');
    else if (dupKind === 'later') hint('alias-dup-later', dupLaterText(alias));
    else if (dupKind === 'later-group') hint('alias-dup-later-group', dupLaterGroupText(alias));
    const fdlNote = rowNode.querySelector('[data-mp="src-fdl-note"]');   // 关联方式旁：DIM 只有 FDL 脚本在拼关联时说明徽章按 LEFT 判（只给进语句的关联行）
    if (fdlNote) { const on = !!fdl && (st.kind === 'join' || st.kind === 'dict'); fdlNote.hidden = !on; fdlNote.textContent = on ? FDL_JOIN_NOTE : ''; }
    if (st.kind === 'join' && st.info) {
      const c = st.info.card;
      cardHost.appendChild(pill(c.level === 'ok' ? 'ok' : (c.level === 'warn' ? 'warn' : 'muted'), c.short, c.hint ? c.text + '（' + c.hint + '）' : c.text));
      if (c.level === 'warn') hint('card', c.text);
    } else if (st.kind === 'dict' && st.info) {
      // 字典翻译不出徽章，也不判基数；只放行「条件里有没声明的别名 / 别名重名」两种说明与关联方式的结论（普通的「复杂条件，无法判断」不算：字典条件本来就不判）
      const c = st.info.card;
      if (c.level === 'warn' && (c.code === 'jointype' || c.code === 'jointype-empty' || (c.code === 'complex' && c.text !== NS.sources.COMPLEX_TEXT))) hint('card', c.text);
    } else if (st.kind === 'ignored' && st.info) {
      cardHost.appendChild(pill('muted', '未参与关联', st.info.reason));
      cardHost.appendChild(mark(el('span', 'mp-gr-note', st.info.reason), 'src-reason'));
    }
    const rs = u ? u.rows.get(entry) : null;
    if (rs && rs.mode === 'fields' && pairsDropped(rs.pairs)) hint('cond-incomplete', PAIR_HINT);
    const lose = rowNode.querySelector('[data-mp="src-to-text-note"]');   // 「改为手写条件」旁：有没写完整的行时说明切过去会丢掉它们
    if (lose) {
      // 新加的半成品行切过去会被丢弃；暂按原等式的行切过去，文本里写的是那条原等式（预筛复看 LOW-1）
      const live = rs && rs.mode === 'fields' ? rs.pairs : [];
      const parts = [];
      if (pairsDropped(live)) parts.push(TO_TEXT_NOTE);
      const held = live.filter(pairHeld).map((x) => x.ok);
      if (held.length) parts.push(heldToTextNote(held));
      lose.hidden = parts.length === 0;
      lose.textContent = parts.join('；');
    }
  }
  /** 整页提醒（describeSources 的 warns，与「来源关联」页签同一份文案：别名加说明）；没有提醒就收起。 */
  function paintWarns(host, view) {
    if (!host) return;
    while (host.firstChild) host.removeChild(host.firstChild);
    const warns = view && Array.isArray(view.warns) ? view.warns : [];
    host.hidden = warns.length === 0;
    for (const w of warns) {
      const row = mark(el('div', 'mp-src-warn-row'), 'src-warn-item');
      row.setAttribute('data-alias', w.alias);
      if (w.alias) { row.appendChild(el('b', 'mp-src-mono', w.alias)); row.appendChild(document.createTextNode('：')); }
      row.appendChild(mark(el('span', '', w.text), 'src-warn-text'));
      host.appendChild(row);
    }
  }
  /** 关联区顶部的一句话：describeSources 的 note（与「来源关联」页签同一份文案，说明这页的徽章适用于哪些脚本）；没有就收起（codex 106A M-6）。 */
  function paintViewNote(host, view) {
    if (!host) return;
    const note = view && typeof view.note === 'string' && view.note !== '' ? view.note : '';
    host.hidden = note === '';
    host.textContent = note;
  }
  /** 全部行的基数徽章与提示刷新成当前草稿的样子（就地更新，输入框里的焦点不丢）。 */
  function refreshStatus(panel) {
    const sx = panel.__sx;
    const cfg = sx.editable ? draft().configFor(sx.model) : sx.cfg;
    const tables = cfg && Array.isArray(cfg.sourceTables) ? cfg.sourceTables : [];
    const judged = describe(sx.model, cfg || {});
    const sts = statusOf(tables, judged);
    paintViewNote(panel.querySelector('[data-mp="src-view-note"]'), judged && judged.view);
    paintWarns(panel.querySelector('[data-mp="src-warns"]'), judged && judged.view);
    const fdl = !!judged && str(sx.model.layer).toUpperCase() === 'DIM' && typeof judged.view.note === 'string' && judged.view.note !== '';   // DIM：note 非空 = 全量 / 增量脚本不拼关联、只有 FDL 脚本在拼（describeSources 的 fdlOnly）
    const mainAt = tables.findIndex((t) => t.isPrimary);
    const inStmt = (t, i) => i === mainAt || (!t.isPrimary && !!t.joinCondition);   // 进语句的条目：主表 + 有关联条件的关联（与 describeSources 声明别名的集合同口径；codex 106A L-1）
    const aliasOf = (t, i) => asciiLower(str(t.alias).trim() || (i === mainAt ? 'src' : ''));   // 主表别名为空时生成器用 src，也算占着
    const countBy = (pred) => { const m = new Map(); tables.forEach((t, i) => { if (!pred(t, i)) return; const a = aliasOf(t, i); if (a !== '') m.set(a, (m.get(a) || 0) + 1); }); return m; };
    const pending = (t, i) => i !== mainAt && !t.isPrimary && !t.joinCondition;   // 还没有关联条件、补齐之后会进语句的条目（多出来的主表标记补齐条件也进不了语句，不算）
    const stmtCount = countBy(inStmt), pendCount = countBy(pending);
    const d = NS.state && NS.state.draft;
    const u = sx.editable && d ? srcUi(d) : null;
    for (const node of panel.querySelectorAll('[data-mp="src-row"]')) {
      const i = tables.indexOf(node.__entry);
      if (i < 0) continue;
      const a = aliasOf(tables[i], i);
      // now：进语句、语句里别的进语句的条目用同一个别名；later：待补齐的行，补齐这一行就会和当前进语句的别名重名；later-group：待补齐的几行共用别名、语句里还没人用，它们同时补齐后才会重名
      const dupKind = a === '' ? '' : (inStmt(tables[i], i) ? ((stmtCount.get(a) || 0) >= 2 ? 'now' : '') : (pending(tables[i], i) ? ((stmtCount.get(a) || 0) >= 1 ? 'later' : ((pendCount.get(a) || 0) >= 2 ? 'later-group' : '')) : ''));
      paintRow(node, sts[i], dupKind, u, fdl);
    }
  }
  function refreshLists(panel) {
    const sx = panel.__sx;
    if (!sx.editable) return;
    const cfg = draft().configFor(sx.model);
    const tables = cfg && Array.isArray(cfg.sourceTables) ? cfg.sourceTables : [];
    const fill = (id, values) => {
      const dl = panel.querySelector('#' + id);
      if (!dl) return;
      const key = values.join('\n');
      if (dl.__key === key) return;   // 候选内容没变（模型列表没到 / 没变、别名没变）就不重建：每次按键重建一千多个 option 没有必要
      dl.__key = key;
      while (dl.firstChild) dl.removeChild(dl.firstChild);
      for (const v of values) dl.appendChild(Object.assign(document.createElement('option'), { value: v }));
    };
    fill(NAME_LIST_ID, tableNameCandidates(sx.model));
    fill(REF_LIST_ID, refCandidates(tables));
  }
  function paintModelsNote(panel) {
    const box = panel.querySelector('[data-mp="src-models-note"]');
    if (!box) return;
    while (box.firstChild) box.removeChild(box.firstChild);
    const s = MODELS.state;
    box.hidden = s === 'ok' || s === 'idle';
    box.setAttribute('data-state', s);
    if (s === 'loading') box.appendChild(el('span', 'mp-notice-text', MODELS_LOADING));
    if (s === 'error' || s === 'auth') {
      box.appendChild(el('span', 'mp-notice-text', s === 'auth' ? MODELS_AUTH : MODELS_FAIL));
      box.appendChild(lock(btn('mp-btn', '重试', () => { startModels(true); const p = livePanel(); if (p) paintModelsNote(p); }, 'src-models-retry')));
      applyBusyTo(box);
    }
  }
  function livePanel() {
    const p = document.querySelector('[data-mp="step-sources"]');
    return p && p.isConnected && p.__sx ? p : null;
  }
  /** 只重画第 2 步这块面板（草稿与保存条不动），focusSel = 重画之后要把焦点放到的控件。 */
  function redrawSources(focusSel) {
    const cur = document.querySelector('[data-mp="step-sources"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    const next = mountSources(arg);
    cur.parentNode.replaceChild(next, cur);
    if (focusSel) { const t = next.querySelector(focusSel); if (t && !t.disabled) t.focus(); }
  }

  // ---- 控件
  function field(label, node) {
    const box = el('div', 'mp-sx-f');
    box.appendChild(el('span', 'mp-sx-lab', label));
    box.appendChild(node);
    return box;
  }
  /** 条目的一个文本字段（表名 / 别名）：写草稿时去首尾空格，失焦时把控件里的也回填成去掉空格的；表名与别名变了，候选与基数跟着刷新。 */
  function entryInput(entry, key, label, name, listId) {
    const n = lock(el('input', 'mp-gr-input mp-sx-in'));
    n.type = 'text';
    n.value = str(entry[key]);
    n.setAttribute('aria-label', label);
    mark(n, name);
    if (listId) n.setAttribute('list', listId);
    n.addEventListener('input', () => {
      editSrc((arr) => { if (arr.includes(entry)) putText(entry, key, n.value.trim()); });
      const p = livePanel();
      if (p) { refreshStatus(p); refreshLists(p); }
    });
    n.addEventListener('blur', () => { n.value = n.value.trim(); });
    // 表名提交（失焦 / 回车 = change）之后条目的类别变了（普通关联的表名改成字典表常量 = 它现在是字典翻译）：立即重画分组与行操作，焦点跟到它的新位置（codex 106A M-5）
    // 只迁移变了分组的这一行（不整块重画：失焦发生在点击别的控件的 mousedown 里，整块重画会让那次点击落空，codex 106RA M）；焦点只在按回车提交时才移到它的新位置（点别处提交时焦点归用户点的那个控件）
    if (key === 'name') {
      n.addEventListener('keydown', (ev) => { if (ev.key === 'Enter') n.__enter = true; });
      n.addEventListener('change', () => { const viaEnter = !!n.__enter; n.__enter = false; const row = n.closest('[data-mp="src-row"]'); const drawn = row ? row.getAttribute('data-kind') : null; if (drawn && kindNow(entry) !== drawn) afterPointer(() => migrateRow(entry, row, viaEnter)); });
    }
    return n;
  }
  // 点击别处引起的失焦提交：失焦发生在 mousedown 里，这时换掉 / 挪动面板里的节点会让那次点击落空（mouseup 落在别的元素上，或布局移位后落在别的控件上）。所以按住鼠标期间只记下要做的迁移，鼠标抬起（click 之后）再做；
  // 键盘（回车 / Tab）提交没有按住鼠标，当场做。按住鼠标但一直没有抬起事件的兜底：1 秒后做。
  let pointerDown = false;
  let afterPointerQueue = [];
  function flushAfterPointer() { const q = afterPointerQueue; afterPointerQueue = []; setTimeout(() => { for (const f of q) { try { f(); } catch (e) { console.error('[model-page] 鼠标抬起之后的迁移出错', e); } } }, 0); }
  if (typeof document !== 'undefined') {
    document.addEventListener('pointerdown', () => { pointerDown = true; }, true);
    for (const type of ['pointerup', 'pointercancel']) document.addEventListener(type, () => { pointerDown = false; if (afterPointerQueue.length) flushAfterPointer(); }, true);
  }
  function afterPointer(fn) {
    if (!pointerDown) { fn(); return; }
    afterPointerQueue.push(fn);
    setTimeout(() => { const i = afterPointerQueue.indexOf(fn); if (i >= 0) { afterPointerQueue.splice(i, 1); fn(); } }, 1000);
  }
  /**
   * 条目的类别变了（表名改成字典表常量）：只把这一行换成新类别的样子并放进对应分组里（按位置序），其余节点原样不动；分组里没有行了就写空态、有行了就去掉空态。
   * 行的位置序号（data-idx）不变，因为条目在 sourceTables 里的位置没变。
   */
  function migrateRow(entry, oldRow, focus) {
    const panel = livePanel(), d = NS.state && NS.state.draft;
    if (!panel || !d || !oldRow || !oldRow.isConnected) return;
    const kind = kindNow(entry), idx = rowIdx(entry);
    if (kind !== 'dict' && kind !== 'join') { redrawSources(''); return; }   // 类别变成主表等其他情形：整块重画
    const sx = panel.__sx, row = buildRow(sx, entry, idx, kind, srcUi(d));
    const section = panel.querySelector(kind === 'dict' ? '[data-mp="src-dict"]' : '[data-mp="src-joins"]');
    const oldSection = oldRow.parentNode;
    oldRow.remove();
    if (!section) { redrawSources(''); return; }
    const place = (sec, rowNode, i) => {
      const rows = Array.from(sec.querySelectorAll('[data-mp="src-row"]'));
      const next = rows.find((r) => Number(r.getAttribute('data-idx')) > i);
      const anchor = next || sec.querySelector('[data-mp="src-dict-add"], [data-mp="src-join-add"]');
      sec.insertBefore(rowNode, anchor || null);
    };
    for (const ph of section.querySelectorAll('[data-mp="src-no-dict"], [data-mp="src-no-join"]')) ph.remove();
    place(section, row, idx);
    if (oldSection && oldSection !== section && !oldSection.querySelector('[data-mp="src-row"]')) {
      const emptyKind = oldSection.getAttribute('data-mp') === 'src-dict' ? ['src-no-dict', NO_DICT_TEXT] : ['src-no-join', NO_JOIN_TEXT];
      const holder = mark(el('p', 'mp-na', emptyKind[1]), emptyKind[0]);
      oldSection.insertBefore(holder, oldSection.querySelector('[data-mp="src-dict-add"], [data-mp="src-join-add"]'));
    }
    refreshStatus(panel);
    applyBusyTo(row);
    if (focus) { const t = row.querySelector('[data-mp="src-name"], [data-mp="src-alias"]'); if (t && !t.disabled) t.focus(); }
  }
  /** 重画之后焦点放到这个条目的表名框；字典翻译行的表名是文字没有框，放到它的别名框。 */
  const rowFocus = (entry) => '[data-mp="src-row"][data-idx="' + rowIdx(entry) + '"] [data-mp="src-name"], [data-mp="src-row"][data-idx="' + rowIdx(entry) + '"] [data-mp="src-alias"]';
  function joinTypeSelect(entry) {
    const sel = lock(el('select', 'mp-gr-select'));
    mark(sel, 'src-jointype');
    sel.setAttribute('aria-label', '关联方式');
    const cur = str(entry.joinType);
    const o = origOf(entry), base = o ? str(o.joinType) : '';
    // 选项 = 标准四项 ∪ 当前值 ∪ 这个条目基线里的值（含「未填写」）：改过之后重画，基线里的非标准写法 / 空值仍能选回来，经 putText 恢复原始值（codex 106A M-3）
    const extra = [];
    for (const v of [cur, base]) { if (hasVal(v) && !JOIN_TYPES.includes(v) && !extra.includes(v)) extra.push(v); }
    const opts = [...JOIN_TYPES, ...extra];
    if (!hasVal(cur) || (o && !hasVal(base))) sel.appendChild(Object.assign(el('option', '', '（未填写）'), { value: '' }));
    for (const v of opts) sel.appendChild(Object.assign(el('option', '', v), { value: v }));
    sel.value = hasVal(cur) ? cur : '';
    sel.addEventListener('change', () => {
      editSrc((arr) => { if (arr.includes(entry)) putText(entry, 'joinType', sel.value); });
      const p = livePanel();
      if (p) refreshStatus(p);
    });
    return sel;
  }
  function pairInput(entry, st, pair, side, label, name, after) {
    const n = lock(el('input', 'mp-gr-input mp-sx-in mp-mono'));
    n.type = 'text';
    n.value = pair[side];
    n.setAttribute('aria-label', label);
    n.setAttribute('list', REF_LIST_ID);
    mark(n, name);
    // 编辑中途（input）不写草稿、不动 ok：逐键退格时每个「别名.前缀」都算写完整，写进草稿就把约束悄悄改成截断的等式；只更新行旁提示与「有未提交输入」的记录（离开提醒）
    n.addEventListener('input', () => { pair[side] = n.value; setPending(pair, uncommitted(pair)); after(); });
    // 提交（失焦 / 回车 = change）：只有两边都写完整才算提交成功——记下这一行的等式（ok，新加的行也一样）与提交时框里的文字（cl / cr），再写进草稿（保存条 / 右栏预览随之刷新）；
    // 没写完整的 change 什么都不记、不写草稿，「有未提交输入」按状态重算（Q106-A）。blur 只去首尾空白，不影响判定（uncommitted 比较前本来就去空白；change 先于 blur）
    n.addEventListener('change', () => { commitPair(entry, st, pair); after(); });
    n.addEventListener('blur', () => { n.value = n.value.trim(); pair[side] = n.value; });
    return n;
  }
  /**
   * 提交这一行（Q106-A，用户裁定：「有未提交输入」按状态判定）：
   *   · 提交成功 = 两边写完整（pairDone）：更新 ok、cl / cr（框里的文字就是「上次提交」的文字），清除「有未提交输入」，写进草稿；
   *   · 没写完整：不动 ok、cl / cr，不写草稿（草稿与预览仍用上次提交的等式）；「有未提交输入」按框内文字与 cl / cr 的差异重算——失焦不清除，只在提交成功、改回原样（含新行改回空）、删行等动作时自然消失。
   */
  function commitPair(entry, st, pair) {
    if (pairDone(pair)) {
      settlePair(pair);
      pair.cl = pair.l; pair.cr = pair.r;
      setPending(pair, false);
      writePairs(entry, st);
    } else setPending(pair, uncommitted(pair));
    const p = livePanel();
    if (p) refreshStatus(p);
  }
  /** 提交时两边都写完整：这一行的等式更新成它。 */
  const settlePair = (p) => { if (pairDone(p)) p.ok = p.l.trim() + ' = ' + p.r.trim(); };
  /**
   * 字段框里的行 → 条件文本，写进草稿（每行用它上次提交的等式 ok，见 pairsFromText；提交时调）。基线原文不是规整写法（没有空格的 =、小写 and、换行……）而字段框拆出的内容与它相同时，写回基线原文（改了又改回不脏）。
   */
  function writePairs(entry, st) {
    const apply = editSrc;   // 草稿统一入口：提交时写，保存条 / 右栏草稿预览 / 离开提醒随之刷新
    apply((arr) => {
      if (!arr.includes(entry)) return;
      const text = pairsText(st.pairs), o = origOf(entry), ot = o ? str(o.joinCondition) : '';
      putWith(entry, 'joinCondition', o && splittable(ot) && text === pairsText(pairsFromText(ot)) ? ot : text, (raw, v) => str(raw) === v);
    });
  }
  /** 条件区：字段框（逐行两个框 +「添加条件」+「改为手写条件」）或文本框（旁注 +「改为字段框」，只有能拆时可点）。 */
  function condNode(entry, st) {
    const box = mark(el('div', 'mp-sx-cond'), 'src-cond');
    box.setAttribute('data-mode', st.mode);
    if (st.mode === 'fields') {
      const pairs = mark(el('div', 'mp-sx-pairs'), 'src-pairs');
      st.pairs.forEach((p, n) => {
        const line = mark(el('div', 'mp-sx-pair'), 'src-pair');
        line.setAttribute('data-n', String(n));
        syncCommitted(p);
        const hold = mark(el('span', 'mp-gr-hint mp-sx-hold'), 'src-pair-hold');   // 这一行框里的样子与上次提交的等式不同（没写完整 / 新值还没提交）：草稿与预览暂按上次提交的等式
        const syncHold = () => { const on = pairHeld(p); hold.hidden = !on; hold.textContent = on ? holdText(p.ok) : ''; };
        syncHold();
        const left = pairInput(entry, st, p, 'l', '条件 ' + (n + 1) + ' 左侧', 'src-left', syncHold);
        const right = pairInput(entry, st, p, 'r', '条件 ' + (n + 1) + ' 右侧', 'src-right', syncHold);
        const del = lock(btn('mp-link', '删除条件', () => {
          setPending(st.pairs[n], false);
          st.pairs.splice(n, 1);
          if (!st.pairs.length) st.pairs.push({ l: '', r: '' });
          writePairs(entry, st);
          redrawSources('[data-mp="src-row"][data-idx="' + rowIdx(entry) + '"] [data-mp="src-pair-add"]');
        }, 'src-pair-del'));
        const eq = el('span', 'mp-sx-eq', '=');
        eq.setAttribute('aria-hidden', 'true');
        append(line, left, eq, right, del, hold);
        pairs.appendChild(line);
      });
      box.appendChild(pairs);
      const acts = el('div', 'mp-sx-acts');
      acts.appendChild(lock(btn('mp-link', '＋ 添加条件', () => {
        st.pairs.push({ l: '', r: '' });
        redrawSources('[data-mp="src-row"][data-idx="' + rowIdx(entry) + '"] [data-mp="src-pair"][data-n="' + (st.pairs.length - 1) + '"] [data-mp="src-left"]');
      }, 'src-pair-add')));
      acts.appendChild(lock(btn('mp-link', '改为手写条件', () => {
        for (const old of st.pairs) setPending(old, false);
        st.mode = 'text';
        redrawSources('[data-mp="src-row"][data-idx="' + rowIdx(entry) + '"] [data-mp="src-cond-text"]');
      }, 'src-to-text')));
      const lose = mark(el('span', 'mp-gr-hint', TO_TEXT_NOTE), 'src-to-text-note');
      lose.hidden = true;   // 显不显示由 paintRow 按字段框当前状态定（创建之后马上刷新一次）
      acts.appendChild(lose);
      box.appendChild(acts);
      return box;
    }
    const ta = lock(el('textarea', 'mp-gr-input mp-sx-ta mp-mono'));
    ta.rows = 2;
    ta.value = str(entry.joinCondition);
    ta.setAttribute('aria-label', '关联条件');
    mark(ta, 'src-cond-text');
    const note = mark(el('div', 'mp-gr-hint'), 'src-cond-note');
    const toFields = lock(btn('mp-link', '改为字段框', () => {
      if (!splittable(entry.joinCondition)) return;
      st.mode = 'fields';
      for (const old of st.pairs) setPending(old, false);
      st.pairs = pairsFromText(entry.joinCondition);
      redrawSources('[data-mp="src-row"][data-idx="' + rowIdx(entry) + '"] [data-mp="src-left"]');
    }, 'src-to-fields'));
    const syncText = () => {
      const can = splittable(entry.joinCondition);
      note.textContent = can ? '' : COND_TEXT_NOTE;
      note.hidden = can;
      toFields.setAttribute('aria-disabled', can ? 'false' : 'true');
      toFields.title = can ? '' : COND_TEXT_NOTE;
      toFields.classList.toggle('mp-sx-off', !can);
    };
    ta.addEventListener('input', () => {
      editSrc((arr) => { if (arr.includes(entry)) putCond(entry, ta.value); });   // 逐字写入文本框的值（不去空白、不改写）；文本框显示值与基线的显示值相同时恢复基线原值（含原来的 CRLF / null / 缺键）
      syncText();
      const p = livePanel();
      if (p) refreshStatus(p);
    });
    append(box, ta, note, toFields);
    syncText();
    return box;
  }
  const rowIdx = (entry) => { const d = NS.state && NS.state.draft; const arr = d && d.cur && Array.isArray(d.cur.sourceTables) ? d.cur.sourceTables : []; return arr.indexOf(entry); };

  // ---- 行
  function buildRow(sx, entry, idx, kind, u) {
    const editable = sx.editable;
    const row = mark(el('div', 'mp-sx-row'), 'src-row');
    row.setAttribute('data-kind', kind);
    row.setAttribute('data-idx', String(idx));
    row.__entry = entry;
    const head = el('div', 'mp-sx-head');
    const textOf = (v, name) => mark(hasVal(v) ? el('span', 'mp-gr-text mp-mono', str(v)) : el('span', 'mp-na', '未填写'), name);
    if (kind === 'dict') head.appendChild(field('表名', mark(el('span', 'mp-gr-text mp-mono', str(entry.name)), 'src-name-text')));
    else head.appendChild(field('表名', editable ? entryInput(entry, 'name', '表名', 'src-name', NAME_LIST_ID) : textOf(entry.name, 'src-name-text')));
    head.appendChild(field('别名', editable ? entryInput(entry, 'alias', '别名', 'src-alias', null) : textOf(entry.alias, 'src-alias-text')));
    if (kind !== 'main') {
      const jf = field('关联方式', editable ? joinTypeSelect(entry) : textOf(entry.joinType, 'src-jointype-text'));
      const fdlNote = mark(el('span', 'mp-gr-note'), 'src-fdl-note');   // 显不显示由 paintRow 按判定结果定（创建之后马上刷新一次）
      fdlNote.hidden = true;
      jf.appendChild(fdlNote);
      head.appendChild(jf);
    }
    const card = mark(el('span', 'mp-sx-cardhost'), 'src-card-host');
    row.__card = card;
    head.appendChild(card);
    if (editable) {
      const acts = el('div', 'mp-sx-acts');
      if (kind !== 'main' && kind !== 'dict') acts.appendChild(lock(btn('mp-link', '设为主表', () => setMain(entry), 'src-set-main')));
      acts.appendChild(lock(btn('mp-link', '删除', () => removeEntry(entry, kind), 'src-del')));
      head.appendChild(acts);
    }
    row.appendChild(head);
    if (kind !== 'main') {
      if (editable) row.appendChild(field('关联条件', condNode(entry, rowState(u, entry))));
      else row.appendChild(field('关联条件', mark(el('div', 'mp-gr-text mp-mono mp-sx-condtext', hasVal(entry.joinCondition) ? str(entry.joinCondition) : '—'), 'src-cond-text')));
    }
    const hints = mark(el('div', 'mp-sx-hints'), 'src-hints');
    row.__hints = hints;
    row.appendChild(hints);
    return row;
  }
  function addEntry(make, focusKey) {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    const u = srcUi(d);
    u.note = null;
    let created = null;
    const ok = editSrc((arr) => { created = make(arr); arr.push(created.entry); });
    if (!ok || !created) { redrawSources(''); return; }
    u.rows.set(created.entry, { mode: 'fields', pairs: created.pairs });
    redrawSources('[data-mp="src-row"][data-idx="' + rowIdx(created.entry) + '"] [data-mp="' + focusKey + '"]');
  }
  function addJoin() {
    addEntry((arr) => ({ entry: { name: '', alias: freshAlias(arr, 't', false), isPrimary: false, joinType: 'LEFT JOIN', joinCondition: '' }, pairs: [{ l: '', r: '' }] }), 'src-name');
  }
  function addDict() {
    addEntry((arr) => {
      const alias = freshAlias(arr, 'd', false);
      const main = arr.find((e) => e.isPrimary);
      const mainAlias = main ? (str(main.alias).trim() || 'src') : '';
      return { entry: { name: dictName(), alias, isPrimary: false, joinType: 'LEFT JOIN', joinCondition: '' }, pairs: [{ l: mainAlias ? mainAlias + '.' : '', r: alias + '.' + DICT_KEY_COL }] };
    }, 'src-left');
  }
  function addMain() {
    addEntry((arr) => ({ entry: { name: '', alias: freshAlias(arr, 'src', true), isPrimary: true }, pairs: [{ l: '', r: '' }] }), 'src-name');
  }
  function removeEntry(entry, kind) {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    const u = srcUi(d);
    u.note = null;
    const gone = u.rows.get(entry);
    editSrc((arr) => { const i = arr.indexOf(entry); if (i >= 0) arr.splice(i, 1); });
    // 整条关联删除：它各条件行的「有未提交输入」记录一并清掉（Q106-A 4b；用户明确放弃这条关联）。条目没有字段框状态 = 没渲染过条件行，没有记录可清；
    // 草稿里已经没有这个条目才清（editSrc 没有真的删掉它，界面上条件行还在，记录要留着）
    if (gone && Array.isArray(gone.pairs) && rowIdx(entry) < 0) for (const p of gone.pairs) setPending(p, false);
    redrawSources(kind === 'main' ? '[data-mp="src-main-add"]' : (kind === 'dict' ? '[data-mp="src-dict-add"]' : '[data-mp="src-join-add"]'));
  }
  /**
   * 设为主表：该条目 isPrimary:true、其余 isPrimary:false；不改写任何关联条件，页内说明里点明原主表别名。
   * 已知限制（Q109②）：这条关联当了主表期间，主表行没有条件区，它的条件行（字段框里没提交成功的输入）看不见，但记录保留、仍计入离开提醒与切视角提醒——
   * 条目换回关联时同一份行与半截文字原样回来，清掉记录会让半截输入悄悄丢失（理由同上面「保留」的判断）。
   */
  function setMain(entry) {
    const d = NS.state && NS.state.draft;
    if (!d) return;
    const u = srcUi(d);
    // 点的时候按条目此刻的类别重新判断（codex 106A M-5：表名刚改成字典表常量、界面还没重画时，它已经是字典翻译，不能设为主表）：不是普通关联就不动草稿，只把界面重画成当前的分组
    if (kindNow(entry) !== 'join') { redrawSources(rowFocus(entry)); return; }
    let prior = null;
    const ok = editSrc((arr) => {
      if (!arr.includes(entry)) return;
      prior = arr.find((e) => e !== entry && e.isPrimary) || null;
      for (const e of arr) if (e !== entry && e.isPrimary) e.isPrimary = false;
      entry.isPrimary = true;
      // 最终主表回到基线主表：其余条目的 isPrimary 恢复各自基线原值（缺键删键、null 写回 null），不留下 false；基线里有多个主表标记的，用户已清理掉的重复标记保持清理结果（codex 106A M-4）
      const oe = origOf(entry), bm = baseTables().find((t) => isObj(t) && t.isPrimary);
      if (oe && bm && oe === bm) {
        entry.isPrimary = JSON.parse(JSON.stringify(oe.isPrimary));
        for (const e of arr) {
          if (e === entry) continue;
          const o = origOf(e);
          if (!o || o.isPrimary) continue;
          if (hasOwn(o, 'isPrimary')) e.isPrimary = JSON.parse(JSON.stringify(o.isPrimary)); else delete e.isPrimary;
        }
      }
    });
    u.note = ok && prior ? { text: '已把「' + (str(entry.alias).trim() || str(entry.name)) + '」设为主表。其余关联条件里引用' + (str(prior.alias).trim() ? '原主表别名「' + str(prior.alias).trim() + '」' : '原主表') + '的地方需要你自己改，这里不会自动改写。' } : null;
    redrawSources('[data-mp="src-main"] [data-mp="src-name"]');
  }

  // ---- 第 2 步
  /**
   * 外壳调用：args = { model, view, abilities }（标准配置的开发视角）。返回这一步的面板。
   * 有「编辑配置」能力且配置读得出来：控件改草稿；没有这个能力（只有验收上线）：全部是文字，没有控件。面板节点上带着 args（__mpArgs），局部重画时用它。
   */
  function mountSources(args) {
    const { model, abilities } = args;
    const D = draft();
    const canEdit = !!abilities.edit;
    const d = canEdit ? D.ensure(model) : null;
    const editable = !!d && !d.bad;   // d 只有在有「编辑配置」能力时才建（没有这个能力的只读页面：全部是文字，没有控件）
    const cfg = canEdit ? (editable ? d.cur : null) : D.configFor(model);
    const root = mark(el('div', 'mp-panel mp-sx'), 'step-sources');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', '来源与关联'));
    if (cfg === null) { root.appendChild(mark(el('p', 'mp-panel-text', NO_CONFIG_TEXT), 'src-no-config')); return root; }
    const raw = cfg.sourceTables;
    if (!(raw === undefined || raw === null || (Array.isArray(raw) && raw.every(isObj)))) { root.appendChild(mark(el('p', 'mp-panel-text', NO_SHAPE_TEXT), 'src-bad-shape')); return root; }
    const tables = Array.isArray(raw) ? raw : [];
    startModels(false);
    const u = d ? srcUi(d) : { rows: new WeakMap(), note: null };   // 只读页面没有草稿：一份用完即弃的界面状态
    const sx = { model, editable, cfg, update: null };
    root.__sx = sx;
    const dict = dictName();
    const mainAt = tables.findIndex((t) => t.isPrimary);
    const isDictRow = (t, i) => i !== mainAt && dict !== '' && str(t.name) === dict;
    const modelsNote = mark(el('div', 'mp-notice mp-sx-modelsnote'), 'src-models-note');
    modelsNote.setAttribute('role', 'status');
    modelsNote.hidden = true;
    root.appendChild(modelsNote);
    if (u && u.note) {
      const note = mark(el('div', 'mp-callout'), 'src-switch-note');
      note.setAttribute('role', 'status');
      note.textContent = u.note.text;
      root.appendChild(note);
    }
    const viewNote = mark(el('div', 'mp-callout'), 'src-view-note');   // 判定的适用范围（describeSources 的 note：自定义 FROM / 没有主表 / DIM 只有 FDL 脚本在拼关联……），在整页提醒上方
    viewNote.hidden = true;
    root.appendChild(viewNote);
    const warnHost = mark(el('div', 'mp-src-warn'), 'src-warns');   // 整页提醒（describeSources 的 warns，在关联表上方）
    warnHost.hidden = true;
    root.appendChild(warnHost);
    if (editable) {
      for (const id of [NAME_LIST_ID, REF_LIST_ID]) { const dl = el('datalist'); dl.id = id; mark(dl, id === NAME_LIST_ID ? 'src-name-list' : 'src-ref-list'); root.appendChild(dl); }
    }
    // 主表
    const mainSec = mark(el('div', 'mp-gr-sec'), 'src-main');
    mainSec.appendChild(el('h4', 'mp-gr-h', '主表'));
    if (mainAt >= 0) mainSec.appendChild(buildRow(sx, tables[mainAt], mainAt, 'main', u));
    else {
      mainSec.appendChild(mark(el('p', 'mp-na', NO_MAIN_TEXT), 'src-no-main'));
      if (editable) mainSec.appendChild(lock(btn('mp-btn', '＋ 新增主表', addMain, 'src-main-add')));
    }
    root.appendChild(mainSec);
    // 字典翻译
    const dictSec = mark(el('div', 'mp-gr-sec'), 'src-dict');
    dictSec.appendChild(el('h4', 'mp-gr-h', '字典翻译'));
    if (dict !== '') dictSec.appendChild(el('div', 'mp-gr-hint', '右表是 ' + dict + ' 的关联集中在这里；条件模板：主表别名.编码字段 = 字典别名.' + DICT_KEY_COL));
    const dictRows = tables.map((t, i) => [t, i]).filter(([t, i]) => isDictRow(t, i));
    for (const [t, i] of dictRows) dictSec.appendChild(buildRow(sx, t, i, 'dict', u));
    if (!dictRows.length) dictSec.appendChild(mark(el('p', 'mp-na', NO_DICT_TEXT), 'src-no-dict'));
    if (editable && dict !== '') dictSec.appendChild(lock(btn('mp-btn', '＋ 新增字典翻译', addDict, 'src-dict-add')));
    root.appendChild(dictSec);
    // 其他关联
    const joinSec = mark(el('div', 'mp-gr-sec'), 'src-joins');
    joinSec.appendChild(el('h4', 'mp-gr-h', '其他关联'));
    const joinRows = tables.map((t, i) => [t, i]).filter(([t, i]) => i !== mainAt && !isDictRow(t, i));
    for (const [t, i] of joinRows) joinSec.appendChild(buildRow(sx, t, i, 'join', u));
    if (!joinRows.length) joinSec.appendChild(mark(el('p', 'mp-na', NO_JOIN_TEXT), 'src-no-join'));
    if (editable) joinSec.appendChild(lock(btn('mp-btn', '＋ 新增关联', addJoin, 'src-join-add')));
    root.appendChild(joinSec);
    sx.update = (lists) => { paintModelsNote(root); if (lists) refreshLists(root); refreshStatus(root); };
    sx.update(true);
    applyBusyTo(root);
    return root;
  }

  // 保存 / 编辑信息在途时，文档里第 1 步 / 第 2 步的可改控件统一禁用 / 恢复（登记一次长期有效，回调只读 ModelPage.state.draft）
  if (NS.draft && typeof NS.draft.onBusy === 'function') NS.draft.onBusy(() => { for (const n of document.querySelectorAll('[data-mp="step-grain"], [data-mp="step-sources"]')) applyBusyTo(n); });

  // 离开提醒：字段框里有没提交的输入（框内文字 ≠ 这一行上次提交成功的文字，Q106-A 按状态判定，失焦不清除）也算有未保存的修改。核心脚本只收一个判定函数（草稿脚本登记了，这里不去覆盖它），所以这里自己登记一个 beforeunload：登记一次长期有效，判定只依据 ModelPage.state（当前 d.cur 的那份界面状态里的 pending，d.cur 一换 / clearState 之后自然为假）；切视角的页内提醒与核心脚本的判定函数也要算它：登记给草稿脚本（registerDirtySource，依赖方向 steps → draft，草稿脚本不认识这里的内部）
  if (typeof window !== 'undefined') window.addEventListener('beforeunload', (ev) => { if (hasPending()) { ev.preventDefault(); ev.returnValue = ''; } });

  // 切视角的页内提醒（draft.askSwitch）与核心脚本的离开提醒判定（draft.isDirty）也算「有未提交输入」：把只读判定函数登记给草稿脚本（Q109①，主会话自决）。
  // 依赖方向 steps → draft（本脚本在草稿脚本之后加载，已经在用它的导出）；反过来让草稿脚本去读 steps 的内部、或让外壳在 hasUnsaved 里再 OR 一个 steps 的判定，都会让「什么算未保存」散在两处。
  if (NS.draft && typeof NS.draft.registerDirtySource === 'function') NS.draft.registerDirtySource(hasPending);

  /**
   * 第 5 步检查用（只读，不画面、不改配置）：对一份配置现场判第 2 步的本地提示，口径与第 2 步页面一致——
   * warns = describeSources 的整页提醒（可能扩行、复杂条件、条件里引用了没声明的别名等，同一份文案）；aliases = 别名为空 / 重名（与 refreshStatus 同一个分组口径）；idx = 条目在 sourceTables 里的位置。
   */
  function sourceHints(model, cfg) {
    const tables = cfg && Array.isArray(cfg.sourceTables) ? cfg.sourceTables : [];
    const judged = describe(model, cfg || {});
    const warns = [], aliases = [];
    if (judged) for (const w of judged.view.warns) warns.push({ alias: w.alias, text: w.text, idx: tables.findIndex((t) => isObj(t) && str(t.alias) === w.alias) });
    const mainAt = tables.findIndex((t) => isObj(t) && t.isPrimary);
    const inStmt = (t, i) => i === mainAt || (!t.isPrimary && !!t.joinCondition);
    const aliasOf = (t, i) => asciiLower(str(t.alias).trim() || (i === mainAt ? 'src' : ''));
    const pending = (t, i) => i !== mainAt && !t.isPrimary && !t.joinCondition;
    const countBy = (pred) => { const m = new Map(); tables.forEach((t, i) => { if (!isObj(t) || !pred(t, i)) return; const a = aliasOf(t, i); if (a !== '') m.set(a, (m.get(a) || 0) + 1); }); return m; };
    const stmtCount = countBy(inStmt), pendCount = countBy(pending);
    tables.forEach((t, i) => {
      if (!isObj(t) || !hasVal(t.name)) return;
      const alias = str(t.alias).trim();
      if (alias === '') { aliases.push({ idx: i, text: (i === mainAt ? '主表' : '「' + str(t.name).trim() + '」') + (i === mainAt ? '别名为空：语句里这张表按 src 处理' : '别名为空：这张表在语句里没有别名，条件和字段没法引用它') }); return; }
      const a = aliasOf(t, i);
      if (inStmt(t, i)) { if ((stmtCount.get(a) || 0) >= 2) aliases.push({ idx: i, text: '别名「' + alias + '」与其他条目重名（不分大小写），语句里引用它会说不清是哪张表' }); }
      else if (pending(t, i)) {
        if ((stmtCount.get(a) || 0) >= 1) aliases.push({ idx: i, text: dupLaterText(alias) });
        else if ((pendCount.get(a) || 0) >= 2) aliases.push({ idx: i, text: dupLaterGroupText(alias) });
      }
    });
    return { warns, aliases };
  }
  NS.steps = Object.freeze({ READ_ONLY_NOTE, NO_CONFIG_TEXT, STRATEGIES, SCD_OPTIONS, DICT_KEY_COL, mount, mountSources, whenIdle, modelLog, hasPending, pendingCount, outputNames: candidates, sourceHints, infoRow, labelRow, textValue });   // infoRow / labelRow / textValue / NO_CONFIG_TEXT：ODS 的「来源登记」步骤复用（#121 C4e）
})();

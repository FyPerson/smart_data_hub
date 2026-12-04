// ==================== 模型页：ODS 开发视角第 1 步「来源登记」、第 2 步「字段对照」（#121 C4e）与第 3 步「同步设置」（#121 C4f-1）====================
// 新模型页（Model_Workbench.html）的脚本，在 model-page-step-accept.js 之后、model-page-new.js 之前加载；外壳在 ODS（view.kind === 'ods'）开发视角的 source / columns / sync 三步调 NS.odsSteps.mountSource / mountColumns / mountSync。
// 第 3 步「同步设置」（登记这张表由哪个 FDL 同步任务灌数：列出已挂接的、挂接已有的、管理员登记新的并挂接、解除挂接）的说明在下面「第 3 步」一节开头；本段到「第 2 步」为止只讲第 1、2 步。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 odsSteps。纯逻辑（快照归一 normalizeColumns、差异 diffSnapshots、说明清理 pruneNotes / noteText、快照比较 snapshotsEqual）在 model-page-ods.js，这里只管页面与请求。
// 第 1 步（三个分区）：
//   · 这张表：中文描述、技术负责人两行带「编辑信息」（与标准配置第 1 步同一份实现：ModelPage.steps.infoRow，重画函数由这里给），表名 / 分层 / 配置方式只读；
//   · 来源：源系统（代码，取到中文名时「代码 名称」）、源表（等宽）、同步方式三行只读（注册后不能在这里修改）；源系统或源表为空的老数据写「未填写」并提醒不能获取源表结构；
//   · 源表结构：状态行 +「获取源表结构 / 重新获取」次按钮；GET /api/db-connections/table-columns?source_system=…&table_name=…，成功后把列归一成快照写进草稿（source_columns_snapshot，column_notes 同步清理；结构没有变化（等价写法算相同）、说明里没有残留键、说明格式没问题（不是数组、字符串等）且快照里没有标记不合规的列就不写草稿），面板给出结果说明，第 2 步的表若已挂在文档里也按新快照重画；失败一句错误，草稿不动（回包里有不是对象的元素算回包不完整）。获取前后焦点在面板里的，重画后放回获取按钮。
// 在途互锁：获取在途占用草稿的 d.busy = 'fetch'（只经 ModelPage.draft.beginFetch / endFetch，本脚本不直接改 busy），保存条、编辑信息、取消修改、说明输入因此都被锁住；保存在途时 beginFetch 返回 null、按钮也是禁用的。
//   拿到草稿之后一切（票据生成、界面状态、首次重画）都在 try 里，每条出口（成功、空 / 形状不对、各种失败、网络错误、回包作废、重画抛错）都经 finally 释放；占用时通知抛错由 beginFetch 自己清占用再抛出。晚到的回包一律作废：代次、模型编号、请求序号三样都核（fetchAlive），另核草稿仍是发起时的那份、页面仍在开发视角。
// 第 2 步：开发视角的字段表与查看视角的「字段对照」页签同一套画法（ModelPage.ods.mountColumns，多传 editor 让「ODS 说明」列变成输入框，输入只写草稿、不重画表格）；没有快照时空态 + 「去来源登记」。
// 规则：只有「验收上线」能力（没有「编辑配置」）时全部是文字，没有按钮与输入框；配置读不出来（草稿 bad）时基本信息照常，配置部分写现有的那句说明；DOM 一律 createElement + textContent。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // ---------------------------------------------------------------- 文案
  const TEXT = Object.freeze({
    titleSource: '来源登记',
    titleColumns: '字段对照',
    secTable: '这张表',
    secSource: '来源',
    secStruct: '源表结构',
    noEdit: '注册后不能修改',
    srcNote: '注册后不能在这里修改；填错了请联系管理员',
    missing: '缺少源系统或源表，不能获取源表结构，保存版本也会被拒绝',
    noSnapshot: '还没有获取源表结构',
    notSaved: '（还没保存）',
    fetchBtn: '获取源表结构',
    refetchBtn: '重新获取',
    fetching: '正在获取…',
    structNote: '获取的是源库此刻的结构；保存版本后写进建表脚本。源库以后加了字段，回到这里重新获取。',
    problemHead: '源表结构里有保存时会被拒绝的内容（这里只提醒，不拦）：',
    network: '没能连上服务器，请重试',
    badShape: '没能读到字段（源表没有列，或回包不完整）',
    unchanged: '源表结构没有变化',
    unchangedOther: '源表结构没有变化，源库注释等其他内容有更新，保存版本后生效',
    noColumns: '还没有源表结构。先到「来源登记」获取。',
    toSource: '去来源登记',
    columnsNote: '说明会写进建表脚本的列注释；不填的列沿用源库注释。',
    unreadableTail: '读不出来，保存时会被拒绝，见下方的问题说明',   // 前面接「其中 N 个」或「字段快照里的 N 个」；只在下方确实画着这次获取的结果说明时用（statusText 的 showsResult）
    unreadableFix: '读不出来，保存时会被拒绝；重新获取源表结构可以修复',   // 下方没有结果说明（直接打开页面没有获取过、获取之后又重新取数）的编辑者
    unreadableRead: '读不出来',   // 只读用户：不提保存与重新获取
    notesFixed: '字段说明的格式不对，已清空',   // 获取时草稿里的 column_notes 不是对象（也不是 null）：换成空对象之后在结果说明里加这一句
  });
  const LIST_MAX = 20;
  const PROBLEM_MAX = 10;

  // ---------------------------------------------------------------- 小工具
  const D = () => NS.draft;
  const O = () => NS.ods;
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  function append(parent) { for (let i = 1; i < arguments.length; i++) { if (arguments[i]) parent.appendChild(arguments[i]); } return parent; }
  /** 可改的控件打上 data-lock：保存 / 编辑信息 / 获取在途时统一禁用；data-off = 本来就不能用（缺源系统或源表），在途结束也不恢复。 */
  const lock = (node) => { node.setAttribute('data-lock', '1'); return node; };
  function btn(cls, text, onClick, name) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (name) mark(b, name);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  function applyBusyTo(rootNode) {
    const busy = D().isBusy();
    for (const n of rootNode.querySelectorAll('[data-lock]')) n.disabled = busy || n.hasAttribute('data-off');
  }
  const trimmed = (v) => str(v).trim();
  const modelOf = () => (NS.state && NS.state.model) || null;
  const inDevView = () => { const r = document.querySelector('[data-mp="root"]'); return !!r && r.getAttribute('data-mode') === 'dev'; };
  const listNames = (names) => names.slice(0, LIST_MAX).map((n) => O().flatText(n)).join('、') + (names.length > LIST_MAX ? '等 ' + names.length + ' 个' : '');

  // ---------------------------------------------------------------- 界面状态（跨重画保留：结果说明、错误）
  // 按「模型编号 + 代次」隔离：页面重新取数 / 换模型之后自然是一份新的。result.ref 是写入时的草稿配置对象（d.cur）：取消修改会换掉它，之后结果说明不再算数。
  let UI = null;
  function uiOf(model) {
    const gen = NS.core.currentGen();
    if (!UI || UI.modelId !== model.id || UI.gen !== gen) UI = { modelId: model.id, gen, result: null, error: null };
    return UI;
  }
  let lastSeq = 0;   // 最近一次发出的获取请求的序号：只有最新的一次回包算数

  // ---------------------------------------------------------------- 请求
  /** 发 GET 并分类结果：{ unauthorized } / { ok, status, json, bad } / { networkError }。 */
  async function get(url) {
    try {
      const res = await authFetch(url);
      if (res === null) return { unauthorized: true };
      let json = null, bad = false;
      try { json = await res.json(); } catch (e) { bad = true; }
      return { ok: res.ok, status: res.status, json, bad };
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  /**
   * 回包还算数吗：代次没变、状态里的模型仍是发起时的这个、这次请求仍是最新发出的一次（seq），并且草稿仍是发起时的那份、页面仍在开发视角。
   * 三样（代次、模型编号、请求序号）各自独立核对，任何一样对不上都作废；t = { gen, modelId, seq, d }。
   */
  function fetchAlive(t) {
    if (!t) return false;
    if (NS.core.currentGen() !== t.gen) return false;
    const m = modelOf();
    if (!m || m.id !== t.modelId) return false;
    if (t.seq !== lastSeq) return false;
    return !!NS.state && NS.state.draft === t.d && inDevView();
  }

  // ---------------------------------------------------------------- 获取源表结构
  function errorLines(res) {
    if (res.unauthorized) return [D().TEXT.authLost];
    if (res.networkError) return [TEXT.network];
    const j = isObj(res.json) ? res.json : {};
    const lines = [typeof j.error === 'string' && j.error.trim() ? j.error : '获取失败（' + (res.status || '无响应') + '）'];
    if (typeof j.hint === 'string' && j.hint.trim()) lines.push(j.hint);
    return lines;
  }
  const flagsFixedText = (n) => '字段快照里有 ' + n + ' 个字段的主键或自增标记写法不合规，已按源表重新写入';
  function resultOf(d, prev, norm, dropped, notesFixed, flagCols) {
    const next = norm.columns;
    const lists = [];
    let head;
    if (!prev.length) {
      const bad = O().snapshotOf({ ods_config: { source_columns_snapshot: next } }).unreadable;   // 状态行的字段数只数读得出来的列：两个数不同时说明差了几个
      head = '已获取 ' + next.length + ' 个字段' + (bad > 0 ? '（其中 ' + bad + ' 个读不出来）' : '') + '，保存版本后生效';
    }
    else {
      const diff = O().diffSnapshots(prev, next);
      if (!diff.added.length && !diff.removed.length && !diff.changed.length) head = TEXT.unchangedOther;
      else {
        head = '与上次相比：新增 ' + diff.added.length + ' 个、去掉 ' + diff.removed.length + ' 个、类型、可空或主键变了 ' + diff.changed.length + ' 个';   // 比较的六项里有主键（diffSnapshots）
        if (diff.added.length) lists.push('新增：' + listNames(diff.added));
        if (diff.removed.length) lists.push('去掉：' + listNames(diff.removed));
        if (diff.changed.length) lists.push('类型、可空或主键变了：' + listNames(diff.changed));
      }
    }
    if (dropped.length) lists.push('去掉的字段里有 ' + dropped.length + ' 个带说明，说明已一并移除：' + listNames(dropped));
    if (notesFixed) lists.push(TEXT.notesFixed);
    if (flagCols > 0) lists.push(flagsFixedText(flagCols));
    return { ref: d.cur, head, lists, problems: norm.problems };
  }
  function startFetch(model) { return D().track(doFetch(model)); }
  /** 焦点此刻在「来源登记」面板里（获取按钮或面板内别的控件）：重画前问一次，重画后据此决定要不要把焦点放回获取按钮。 */
  const inSourcePanel = (node) => !!node && node !== document.body && typeof node.closest === 'function' && !!node.closest('[data-mp="step-ods-source"]');
  function focusFetchButton() {
    const b = document.querySelector('[data-mp="step-ods-source"] [data-mp="ods-struct-fetch"]');
    if (b && !b.disabled) b.focus();
  }
  /** 重画「来源登记」面板；重画前焦点在面板里（keep）、重画后焦点落在 body 上或仍在面板里（用户没有把它移到面板之外，例如保存条、步骤条）时，把焦点放到新的获取按钮上（按钮是禁用的就不动：获取在途时重画出来的按钮是禁用的，结束时再放）。 */
  function redrawSourceKeepFocus(keep) {
    redrawSource();
    if (!keep) return;
    const a = document.activeElement;
    if (!a || a === document.body || inSourcePanel(a)) focusFetchButton();
  }
  /**
   * 获取成功之后：草稿里写入的变更只在有变化时才写。四件事分别判断，任一成立就在同一次改草稿里写入：
   *   · 源表结构有没有变化（snapshotsEqual，等价写法算相同）；
   *   · 草稿当前的快照里有没有标记不合规的列（O().badFlags：is_primary_key 不在 true / false / 0 / 1 里，或有 is_identity 而不在里面；直接改库才会有，清单里是错误项、保存被服务端拒绝）——snapshotsEqual 的等价归一把任何不合规的标记都当成「否」，所以这样的快照与新回包「等价」、光比结构发现不了；有就即使结构相同也写一次归一后的快照（norm.columns），结果说明加一句 flagsFixed；
   *   · 说明里有没有指向新快照里不存在的列的键（pruneNotes 的 dropped）——快照没变而说明里有残留键（库里直接改过的数据）时也要清；
   *   · 说明（column_notes）本身的格式：键在、值不是普通对象也不是 null（数组、字符串等，只有直接改库才会有；清单里是「字段说明的格式不对」的错误项，保存会被服务端拒绝）时，换成空对象，结果说明加一句 TEXT.notesFixed。
   * column_notes 是 null 时保持 null、不清理：pruneNotes(null) 会返回空对象，那样第一次「结构变了」的获取就把基线的 null 改成 {}，之后再获取回基线结构时快照写回了基线、说明却仍是 {}，草稿与基线不同、一直是脏的。
   * 要写快照时，新结构与基线里的快照等价（snapshotsEqual）且基线快照里没有标记不合规的列，就写回基线快照的拷贝、不写归一后的写法：重新获取回到与基线等价的结构时，草稿在这一项上与基线逐键相同，不显示「有未保存的修改」；基线快照有不合规的标记时写归一后的（不把坏标记带回来）。
   * 返回 { result, wrote }：result = 结果说明（ui.result）；wrote = 这次有没有写草稿（四件事都没有变化时不写，草稿不变脏）。
   */
  function applyFetched(d, norm) {
    const prevRaw = isObj(d.cur) && Array.isArray(d.cur.source_columns_snapshot) ? d.cur.source_columns_snapshot : [];
    const same = O().snapshotsEqual(prevRaw, norm.columns);
    const hasNotes = isObj(d.cur) && hasOwn(d.cur, 'column_notes');
    const stale = hasNotes && isObj(d.cur.column_notes) ? O().pruneNotes(d.cur.column_notes, norm.columns).dropped : [];
    const badNotes = hasNotes && d.cur.column_notes !== null && !isObj(d.cur.column_notes);   // 数组、字符串等
    const flagCols = new Set(O().badFlags(prevRaw).map((b) => b.i)).size;   // 草稿当前快照里标记不合规的列数
    if (same && !stale.length && !badNotes && flagCols === 0) return { wrote: false, result: { ref: d.cur, head: TEXT.unchanged, lists: [], problems: norm.problems } };   // 草稿不变脏
    const baseSnap = isObj(d.base) && Array.isArray(d.base.source_columns_snapshot) ? d.base.source_columns_snapshot : null;
    const backToBase = !same && !!baseSnap && O().snapshotsEqual(baseSnap, norm.columns) && O().badFlags(baseSnap).length === 0;   // 基线快照有不合规的标记时不写回它的拷贝
    let dropped = [], notesFixed = false;
    D().edit((cur) => {
      if (!same || flagCols > 0) cur.source_columns_snapshot = backToBase ? cloneJson(baseSnap) : norm.columns;
      if (isObj(cur.column_notes)) { const r = O().pruneNotes(cur.column_notes, norm.columns); cur.column_notes = r.notes; dropped = r.dropped; }   // 只清理普通对象：null 保持原样，格式不对的下一句换成空对象
      else if (hasOwn(cur, 'column_notes') && cur.column_notes !== null) { cur.column_notes = {}; notesFixed = true; }
    });
    if (!same) return { wrote: true, result: resultOf(d, prevRaw, norm, dropped, notesFixed, flagCols) };
    const lists = [];
    if (dropped.length) lists.push('有 ' + dropped.length + ' 个带说明的字段已不在源表里，说明已一并移除：' + listNames(dropped));
    if (notesFixed) lists.push(TEXT.notesFixed);
    if (flagCols > 0) lists.push(flagsFixedText(flagCols));
    return { wrote: true, result: { ref: d.cur, head: TEXT.unchanged, lists, problems: norm.problems } };
  }
  async function doFetch(model) {
    const code = trimmed(model.source_system), table = trimmed(model.source_table);
    if (code === '' || table === '') return;
    const keepFocus = inSourcePanel(document.activeElement);   // 要在 beginFetch 之前读：占用时通知会把获取按钮禁用，被禁用的按钮立刻失去焦点
    const d = D().beginFetch();   // 草稿不存在 / 配置读不出来 / 别的请求在途：返回 null，什么都不做；通知抛错时 beginFetch 已清掉占用并把错误抛出（这里没有占用要释放）
    if (!d) return;
    let released = false;
    const release = () => { if (!released) { released = true; D().endFetch(d); } };
    try {   // 拿到草稿之后一切都在 try 里：票据生成、界面状态更新、首次重画抛错也经 finally 释放
      const ticket = { gen: NS.core.currentGen(), modelId: model.id, seq: ++lastSeq, d };
      const ui = uiOf(model);
      ui.result = null; ui.error = null;
      redrawSourceKeepFocus(keepFocus);
      const res = await get('/api/db-connections/table-columns?source_system=' + encodeURIComponent(str(model.source_system)) + '&table_name=' + encodeURIComponent(str(model.source_table)));   // 判空时去空白，发请求用模型行上的原值（与注册时发的一致）
      if (!fetchAlive(ticket)) return;   // 作废：不写草稿、不画（finally 释放占用）
      let err = null;
      if (res.unauthorized || res.networkError || !res.ok) err = errorLines(res);
      else if (res.bad || !isObj(res.json) || !Array.isArray(res.json.columns) || !res.json.columns.length) err = [TEXT.badShape];
      else if (res.json.columns.some((c) => !isObj(c))) err = [TEXT.badShape];   // 有不是对象的元素 = 回包不完整：不拿缺了列的快照覆盖草稿（normalizeColumns 本身仍是跳过并记提示）
      let norm = null;
      if (!err) { norm = O().normalizeColumns(res.json.columns); if (!norm.columns.length) err = [TEXT.badShape]; }
      let relErr = null, relFailed = false;
      try { release(); } catch (e) { relErr = e; relFailed = true; }   // 先释放再改草稿：占用期间 draft.edit 会拒绝。释放时的通知抛错：槽位已经释放（endFetch 先清占用再通知），回包照常往下处理，最后把这个错误再抛出去（进控制台）
      try {
        if (err) { ui.error = err; redrawSourceKeepFocus(keepFocus); announce(err[0]); return; }
        const ap = applyFetched(d, norm);
        ui.result = ap.result;
        redrawSourceKeepFocus(keepFocus);
        if (ap.wrote) redrawColumns();   // 获取期间用户可能已经切到「字段对照」：写了草稿才要按新快照重画那张表（没写就不动，搜索框里正在打字的人不丢焦点）
        announce(ui.result.head);
      } finally {
        if (relFailed) {
          // 释放时的通知抛错发生在刷新保存条的那一步（监听器已经跑完，控件已恢复，但保存条没刷完）：写了草稿的路径随后会被改草稿再刷一次，回包失败与回包没写草稿这两条路不会，保存条会停在「正在获取…」、保存与取消保持禁用——抛出之前补刷一次（它再抛就以先前记下的错误为准）
          try { D().refreshBar(); } catch (e3) { /* 以先前记下的错误为准 */ }
          throw relErr;   // 释放时的错误优先于这一段里可能出现的别的错误（别的错误在这里被它取代）
        }
      }
    } finally {
      release();
    }
  }
  function announce(text) {
    if (NS.shell && typeof NS.shell.announce === 'function') NS.shell.announce(text);
  }

  // ---------------------------------------------------------------- 第 1 步
  function labelRow(label, valueNode, note) { return NS.steps.labelRow(label, valueNode, note); }
  const textValue = (text, name) => NS.steps.textValue(text, name);
  /** 只重画「来源登记」这块面板（草稿与保存条不动）；面板不在文档里（用户已切走）什么都不做。 */
  function redrawSource() {
    const cur = document.querySelector('[data-mp="step-ods-source"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    cur.parentNode.replaceChild(mountSource(arg), cur);
  }
  /** 只重画「字段对照」这块面板（第 2 步）：获取回包写进草稿之后，用户若已经切到第 2 步，那张表要按新快照重画；面板不在文档里什么都不做。照 redrawSource 的写法，用面板上带着的 args 重新挂载。 */
  function redrawColumns() {
    const cur = document.querySelector('[data-mp="step-ods-columns"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    const a = document.activeElement;
    const inSearch = !!a && a !== document.body && typeof a.getAttribute === 'function' && a.getAttribute('data-mp') === 'ods-columns-search' && cur.contains(a);   // 重画前焦点在搜索框里：搜索词本来就按模型记着，新面板的搜索框里是同一个词，把焦点放回去
    const from = inSearch && typeof a.selectionStart === 'number' ? a.selectionStart : null, to = inSearch && typeof a.selectionEnd === 'number' ? a.selectionEnd : null;
    cur.parentNode.replaceChild(mountColumns(arg), cur);
    if (!inSearch) return;
    const s = document.querySelector('[data-mp="step-ods-columns"] [data-mp="ods-columns-search"]');
    if (!s) return;
    s.focus();
    if (from !== null && to !== null) { try { s.setSelectionRange(from, to); } catch (e) { /* 光标位置放不回去就留在默认处 */ } }
  }
  function sourceSection(model, canEdit) {
    const sec = el('div', 'mp-gr-sec');
    sec.appendChild(el('h4', 'mp-gr-h', TEXT.secSource));
    const code = trimmed(model.source_system), table = trimmed(model.source_table);
    const systemNode = code === '' ? textValue('', 'ods-src-system') : mark(el('span', 'mp-gr-text'), 'ods-src-system');
    if (code !== '') {
      const codeNode = el('span', 'mp-mono', code);
      systemNode.appendChild(codeNode);
      const gen = NS.core.currentGen();
      O().loadSourceNames().then((names) => {
        const name = names && names[code];
        if (name && systemNode.isConnected && NS.core.currentGen() === gen && !systemNode.querySelector('[data-mp="ods-src-system-name"]')) systemNode.appendChild(mark(el('span', '', ' ' + name), 'ods-src-system-name'));
      });
    }
    sec.appendChild(labelRow('源系统', systemNode, TEXT.srcNote));
    sec.appendChild(labelRow('源表', table === '' ? textValue('', 'ods-src-table') : mark(el('span', 'mp-gr-text mp-mono', table), 'ods-src-table'), TEXT.srcNote));
    const sync = NS.core.summaryItems(model, 'ods').find((x) => x.label === '同步方式');
    sec.appendChild(labelRow('同步方式', textValue(sync && sync.value !== null ? sync.value : '', 'ods-src-sync'), TEXT.srcNote));
    if (code === '' || table === '') sec.appendChild(mark(el('div', 'mp-src-warn', TEXT.missing), 'ods-src-missing'));
    return sec;
  }
  /** showsResult：下方确实画着这次获取的结果说明与问题列表（structSection 的 ui.result 存在且 ref === d.cur）。 */
  function statusText(model, cfg, d, showsResult) {
    const info = O().snapshotInfo({ ods_config: cfg });   // 与「来源」页签的源表节点、「字段对照」的摘要行同一份说法（主键不建的说明、读不出来的元素的提醒都在里面）
    const cols = info.snap.columns;
    if (!cols) return TEXT.noSnapshot;
    const head = O().headText(info);
    // 读不出来的元素：开发视角的状态行不写「请到开发视角重新获取」（用户此刻就在这里）。下方画着这次获取的结果说明时指向它的问题说明；没有获取过（直接打开页面、获取后又重新取数）下方没有问题说明，改说怎么修；只读用户（d 为空）不提保存与重新获取。查看视角两个页签的提醒句不变（snapshotInfo.warn）
    const tail = showsResult ? TEXT.unreadableTail : (d ? TEXT.unreadableFix : TEXT.unreadableRead);
    const warn = info.unreadable > 0 ? (head === null ? '字段快照里的 ' : '其中 ') + info.unreadable + ' 个' + tail : null;
    let t = head === null ? warn : head + (warn ? ' · ' + warn : '');
    const saved = O().snapshotOf(model).columns;
    if (d && !O().snapshotsEqual(cols, saved)) t += ' ' + TEXT.notSaved;
    return t;
  }
  function resultBlock(r) {
    const box = mark(el('div', 'mp-gr-result'), 'ods-struct-result');
    box.setAttribute('role', 'status');
    box.appendChild(el('div', 'mp-gr-text', r.head));
    for (const line of r.lists) box.appendChild(el('div', 'mp-gr-hint', line));
    if (r.problems.length) {
      const warn = mark(el('div', 'mp-src-warn'), 'ods-struct-problems');
      warn.appendChild(el('div', '', TEXT.problemHead));
      for (const p of r.problems.slice(0, PROBLEM_MAX)) warn.appendChild(el('div', 'mp-src-warn-row', p));
      if (r.problems.length > PROBLEM_MAX) warn.appendChild(el('div', 'mp-src-warn-row', '另有 ' + (r.problems.length - PROBLEM_MAX) + ' 条没有列出'));
      box.appendChild(warn);
    }
    return box;
  }
  function structSection(model, cfg, d, canEdit, ui) {
    const sec = el('div', 'mp-gr-sec');
    sec.appendChild(el('h4', 'mp-gr-h', TEXT.secStruct));
    const showsResult = canEdit && !!ui.result && !!d && ui.result.ref === d.cur;   // 下面 resultBlock 画不画，与这里同一个条件
    const status = mark(el('span', 'mp-gr-text', statusText(model, cfg, canEdit ? d : null, showsResult)), 'ods-struct-status');
    const line = el('div', 'mp-gr-row');
    line.appendChild(el('div', 'mp-gr-lab', '状态'));
    const val = el('div', 'mp-gr-val');
    val.appendChild(status);
    if (canEdit) {   // 获取按钮：只有「编辑配置」能力才有
      const hasCols =!!O().snapshotOf({ ods_config: cfg }).columns;
      const busyFetch = !!d && d.busy === 'fetch';
      const b = lock(btn('mp-btn', busyFetch ? TEXT.fetching : (hasCols ? TEXT.refetchBtn : TEXT.fetchBtn), () => { startFetch(model).catch((e) => { console.error('[model-page] 获取源表结构出错', e); }); }, 'ods-struct-fetch'));   // 次按钮：每屏只有保存条的「保存版本」一个琥珀主按钮
      if (trimmed(model.source_system) === '' || trimmed(model.source_table) === '') b.setAttribute('data-off', '1');
      val.appendChild(b);
    }
    line.appendChild(val);
    sec.appendChild(line);
    if (canEdit && ui.error) {
      const err = mark(el('div', 'mp-gr-err'), 'ods-struct-error');
      err.setAttribute('role', 'alert');
      for (const l of ui.error) err.appendChild(el('div', '', l));
      sec.appendChild(err);
    }
    if (showsResult) sec.appendChild(resultBlock(ui.result));
    sec.appendChild(mark(el('div', 'mp-gr-hint', TEXT.structNote), 'ods-struct-note'));
    return sec;
  }
  /** 外壳调用：args = { model, view, abilities }（ODS 的开发视角第 1 步）。返回这一步的面板；面板节点上带着 args（__mpArgs），局部重画时用它。 */
  function mountSource(args) {
    const { model, abilities } = args;
    const canEdit = !!abilities.edit;
    const d = canEdit ? D().ensure(model) : null;
    const editable = canEdit && !!d && !d.bad;
    const cfg = canEdit ? (editable ? d.cur : null) : D().configFor(model);
    const ui = uiOf(model);
    const root = mark(el('div', 'mp-panel mp-gr'), 'step-ods-source');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', TEXT.titleSource));
    const t = el('div', 'mp-gr-sec');
    t.appendChild(el('h4', 'mp-gr-h', TEXT.secTable));
    const rd = redrawSource;
    t.appendChild(NS.steps.infoRow(model, '中文描述', 'table_comment', canEdit, rd));
    t.appendChild(NS.steps.infoRow(model, '技术负责人', 'tech_owner', canEdit, rd));
    t.appendChild(labelRow('表名', el('span', 'mp-gr-text mp-mono', str(model.table_name)), TEXT.noEdit));
    t.appendChild(labelRow('分层', el('span', 'mp-gr-text', 'ODS'), TEXT.noEdit));
    t.appendChild(labelRow('配置方式', el('span', 'mp-gr-text', '标准配置'), '改为登记实现请联系管理员经接口处理'));
    root.appendChild(t);
    root.appendChild(sourceSection(model, canEdit));
    if (cfg === null) root.appendChild(mark(el('p', 'mp-panel-text', NS.steps.NO_CONFIG_TEXT), 'step-no-config'));   // 配置读不出来（草稿 bad，或只读用户看到的配置解析失败）：基本信息与来源照常，只停用源表结构部分
    else root.appendChild(structSection(model, cfg, d, canEdit, ui));
    applyBusyTo(root);
    return root;
  }

  // ---------------------------------------------------------------- 第 2 步
  const cloneJson = (v) => JSON.parse(JSON.stringify(v));
  /** 说明对象里「实际生效」的说明：键 → 清理后的非空文字（非字符串、清理后为空的都不算）。 */
  function effectiveNotes(notes) {
    const m = new Map();
    if (isObj(notes)) for (const k of Object.keys(notes)) if (typeof notes[k] === 'string') { const t = O().noteText(notes[k]); if (t !== '') m.set(k, t); }
    return m;
  }
  const sameNotes = (a, b) => a.size === b.size && Array.from(a).every(([k, v]) => b.get(k) === v);
  /**
   * 把输入框里的说明写进草稿：换行与控制字符换成空格再去首尾空白（O().noteText）。规则（「改了再改回去」草稿恢复基线的原样、不脏——有一个例外，见最后一条）：
   *   · 这一列：清理后的文字等于「基线里这一列的说明按同样规则清理后的文字」（基线没有这一列、或不是字符串时当空）→ 恢复基线里这一列的原样（基线有这个键就写回基线的原值，含空串、含首尾空白的原文；基线没有这个键就删掉键）；
   *     否则清理后非空 → column_notes[列名] = 文字，为空 → 删掉这个键；
   *   · 整个说明对象：此刻生效的说明与基线生效的说明相同 → 容器恢复基线的原样（基线没有 column_notes 这个键 → 删掉键；基线是 null 或别的非对象 → 写回基线的原值；基线是对象 → 基线对象的拷贝）；否则容器是对象（没有就新建）。
   *   · 基线是对象时，先按草稿「此刻」的快照过滤（O().pruneNotes：只留列名还在的键）再用：重新获取已经去掉的列，它在基线里的说明键（含空串、纯空白这类不算「生效」的值）不会因为「改回原样」又回来（回来了保存时服务端 400：说明的键不在快照的列名里）；列已不在快照里时这一列也不写回。
   *   · 例外（保留的行为）：基线的说明里本来就有残留键（键不在基线自己的快照里：只有直接改库的数据才有），又没有重新获取过时，「改了再改回去」之后草稿的说明少了那个残留键，所以与基线不同、草稿是脏的——保存之后服务端收得下（不按快照过滤的话草稿是干净的，但保存必被服务端拒绝）。
   * 返回 draft.edit 的结果（在途时 false；草稿不存在或配置读不出来也是 false）。
   */
  function setNote(name, raw) {
    const d = NS.state && NS.state.draft;
    if (!d || d.bad) return false;
    const text = O().noteText(raw);
    return D().edit((cur) => {
      const baseHas = hasOwn(d.base, 'column_notes');
      const baseObj = baseHas && isObj(d.base.column_notes) ? d.base.column_notes : null;
      const baseNotes = baseObj ? O().pruneNotes(baseObj, cur.source_columns_snapshot).notes : null;   // 基线按草稿此刻的快照过滤
      const colHas = !!baseNotes && hasOwn(baseNotes, name);
      const baseText = colHas && typeof baseNotes[name] === 'string' ? O().noteText(baseNotes[name]) : '';
      const notes = isObj(cur.column_notes) ? cur.column_notes : {};
      const put = (v) => Object.defineProperty(notes, name, { value: v, enumerable: true, writable: true, configurable: true });   // 列名可以叫 __proto__：不走赋值语句
      if (text === baseText) { if (colHas) put(cloneJson(baseNotes[name])); else delete notes[name]; }
      else if (text === '') delete notes[name];
      else put(text);
      if (sameNotes(effectiveNotes(notes), effectiveNotes(baseNotes))) {
        if (baseObj) cur.column_notes = cloneJson(baseNotes);
        else if (baseHas) cur.column_notes = cloneJson(d.base.column_notes);   // null 或别的非对象：写回基线的原值
        else delete cur.column_notes;
      } else cur.column_notes = notes;
    });
  }
  /** 外壳调用：args = { model, view, abilities }（ODS 的开发视角第 2 步）。 */
  function mountColumns(args) {
    const { model, abilities } = args;
    const canEdit = !!abilities.edit;
    const d = canEdit ? D().ensure(model) : null;
    const editable = canEdit && !!d && !d.bad;
    const cfg = canEdit ? (editable ? d.cur : null) : D().configFor(model);
    const root = mark(el('div', 'mp-panel mp-gr'), 'step-ods-columns');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', TEXT.titleColumns));
    if (cfg === null) { root.appendChild(mark(el('p', 'mp-panel-text', NS.steps.NO_CONFIG_TEXT), 'step-no-config')); applyBusyTo(root); return root; }
    const view = { ...model, ods_config: cfg };
    if (!O().snapshotOf(view).columns) {
      const empty = mark(el('div', 'mp-gr-empty'), 'ods-columns-none');
      empty.appendChild(el('p', 'mp-panel-text', TEXT.noColumns));
      empty.appendChild(btn('mp-btn', TEXT.toSource, () => { if (NS.shell && typeof NS.shell.setStep === 'function') NS.shell.setStep('source'); }, 'ods-columns-to-source'));
      root.appendChild(empty);
      applyBusyTo(root);
      return root;
    }
    root.appendChild(mark(el('div', 'mp-gr-hint', TEXT.columnsNote), 'ods-columns-note'));
    const editor = editable ? { model: () => ({ ...model, ods_config: d.cur }), setNote } : null;
    root.appendChild(O().mountColumns({ model: view, kind: 'ods', editor }));
    applyBusyTo(root);
    return root;
  }

  // ---------------------------------------------------------------- 第 3 步「同步设置」（#121 C4f-1）
  // 登记这张表由哪个 FDL 同步任务灌数：列出已挂接的 FDL 任务、挂接已有的、（管理员）登记新的并挂接、解除挂接。
  // 写入只有一个出口：PUT /api/models/:id/impl-links，它是整组替换（体 { links: [{ object_id, role, sort_no }] }，没有版本校验参数），所以每次提交前重新取一次 relations，
  //   以刚取到的清单为底、现有每一项（含不是 FDL 的对象）原样带上 object_id / role / sort_no，再加上或去掉这一次要改的那一项（buildLinks）；不用页面打开时取的旧清单。
  //   已知并接受的限制：重取清单与提交之间仍有极短的窗口，别人恰好在这中间改了挂接时，后提交的会盖掉先提交的（接口没有版本校验）。
  // 有未保存的修改时不许挂接或解除（挂接会让配置版本加 1，草稿的版本基线就过期了）；三个动作与保存、获取源表结构互锁（草稿模块的 beginSync / endSync，d.busy = 'sync'），占用后立刻进 try / finally，每条出口都释放；
  //   晚到的回包按代次、模型编号、请求序号三样作废（syncAlive）。成功（changed 为真）整页重新取数，提示经草稿模块的提示寄存带到重新取数之后的保存条下方；changed 为假不重新取数。
  //   服务端整组替换一次最多 500 条：已读到的清单有 500 条时，挂接与「登记并挂接」动手之前先拦（不发请求，解除不受限）；提交前重读到的清单同样核一次。
  //   提交挂接的结果分三类：明确成功（changed 为布尔）、明确失败（非 2xx：400 / 403 / 别的 503 等，页面照服务端的话说）、结果未知（网络错误、200 但回包解析不了或没有布尔的 changed、503 IMPL_TX_LOST）。
  //     结果未知与 409 MODEL_STATE_CHANGED 同样处理：释放占用后整页重新取数，提示写清核对清单；登记分支里不再说「挂接没有成功」。409 MODEL_STATE_CHANGED 的回包 partial 严格等于 true（中途模型状态变了、此前已有语句生效）时，提示改说「部分挂接变更已生效，请核对当前清单」（登记过的前面保留「同步任务「名」已登记；」），不引导再挂一次。
  //   释放占用时通知抛错（保存条的刷新抛错）：槽位已经释放（草稿模块先清占用再通知），不能因此跳过重新取数与提示登记——释放抛错先记下，照常往下做，最后补刷一次保存条再把记下的错误抛出去（照 doFetch 的做法）。
  //   两路读数（挂接清单、下拉候选）各用各的读取序号、各自落地：清单回来就画清单，下拉回来只重画下拉那一行，单路重试不作废另一路；没有编辑能力（或草稿读不出来）的用户只读清单、不读下拉。
  // 来自数据的文字（任务名、调度说明）一律 textContent；解除挂接用页内二次确认；新增的按钮都是次按钮。
  const SYNC_ROLE = '同步任务';
  const SYNC_NOTICE = '同步任务已更新，配置版本加 1，需要重新验收';
  const ST = Object.freeze(Object.assign({}, TEXT, {
    titleSync: '同步设置',
    secMode: '同步方式',
    secTasks: '同步任务',
    modeNote: '注册后不能在这里修改',
    noTasks: '还没有登记同步任务',
    noSummary: '未填写',
    unlinkBtn: '解除挂接',
    unlinkYes: '确认解除',
    unlinkNo: '取消',
    attachLabel: '挂接已有的同步任务',
    attachBtn: '挂接',
    attachNone: '没有可挂接的同步任务',
    attachPick: '请选择…',
    registerLabel: '登记新的同步任务',
    registerName: '任务名',
    registerSummary: '调度说明（可不填）',
    registerBtn: '登记并挂接',
    adminOnly: '新的同步任务需要管理员登记；登记后可以在上面选择挂接',
    footNote: '挂接或解除同步任务会让配置版本加 1，之后需要重新验收。',
    dirtyHint: '有未保存的修改，先保存或取消后再改同步任务',
    noConfigSync: '这个模型的配置没能读取，不能修改同步任务。',
    retry: '重试',
    loading: '正在读取…',
    relBad: '同步任务清单读取不完整，请重试',
    poolBad: '可挂接的同步任务读取不完整，请重试',
    unchangedLinks: '挂接没有变化',
    alreadyHere: '这个同步任务已经挂在这个模型上',
    alreadyGone: '这个同步任务已经不在这个模型上',
    sameNameAttached: '同名的同步任务已登记，已改为挂接它',
    nameEmpty: '请填写任务名',
    nameEdge: '任务名首尾不能有空白',
    nameCtl: '任务名不能含换行或控制字符',
    nameLong: '任务名不能超过 200 个字符',
    sumCtl: '调度说明不能含控制字符',
    sumLong: '调度说明不能超过 500 个字符',
    changedByOther: '别人同时改了这个模型，页面已重新读取，请核对后再操作',
    changedPartial: '这个模型刚被别人改过，部分挂接变更已生效，请核对当前清单',   // 409 MODEL_STATE_CHANGED 带 partial: true（impl-objects.js：中途模型状态变了、此前已有语句生效）：不再说挂接没有完成，也不引导再挂一次
    registerBad: '没能确认登记结果，请重新打开本步核对',
    linksFull: '这个模型的实现对象已有 500 个（上限），先解除一个再挂接',
    unknownResult: '没能确认同步任务是否已更新，已重新读取，请核对下面的清单',
  }));
  /** 登记已经成功、挂接遇到「别人刚改过这个模型」：对象已经在库里，只是没挂上。 */
  const registeredButChanged = (name) => '同步任务「' + name + '」已登记；这个模型刚被别人改过，挂接没有完成，请核对后在下拉里选它再挂接';
  /** 同上，但服务端说部分挂接变更已生效（partial 严格等于 true）：对象已登记，挂接部分生效，请核对清单（不引导再挂接）。 */
  const registeredPartiallyChanged = (name) => '同步任务「' + name + '」已登记；' + ST.changedPartial;
  const MAX_LINKS = 500;   // 服务端整组替换一次最多 500 条（routes/model-center/impl-objects.js 的 MAX_LINKS_PER_REPLACE）
  const CC = (n) => String.fromCharCode(n);
  // 与服务端 impl-objects.js 的 CONTROL_RE / CONTROL_EXCEPT_NEWLINE_RE 同一个字符集合（只用来提前提示；服务端照样校验）；用 fromCharCode 拼，避免源码里出现原始的行分隔符
  const NAME_CTL = new RegExp('[\\u0000-\\u001f\\u007f-\\u009f' + CC(0x2028) + CC(0x2029) + CC(0x202a) + '-' + CC(0x202e) + CC(0x2066) + '-' + CC(0x2069) + ']');
  const SUM_CTL = new RegExp('[\\u0000-\\u0009\\u000b\\u000c\\u000e-\\u001f\\u007f-\\u009f' + CC(0x2028) + CC(0x2029) + CC(0x202a) + '-' + CC(0x202e) + CC(0x2066) + '-' + CC(0x2069) + ']');
  const NAME_MAX_SYNC = 200, SUMMARY_MAX_SYNC = 500;
  const posInt = (v) => typeof v === 'number' && Number.isInteger(v) && v > 0;
  const isAdminUser = () => typeof currentUser !== 'undefined' && !!currentUser && currentUser.role === 'admin';   // 与目录页取角色同一办法（全局 currentUser，来自 app.js 的 checkAuth）；真正的权限检查在服务端，这里只决定显示
  const codeLen = (s) => Array.from(s).length;

  // 界面与数据状态：按「模型编号 + 代次」隔离（重新取数 / 换模型之后是新的一份）
  // { modelId, gen, rel: { state: 'idle' | 'loading' | 'ok' | 'error', objects, error }, pool: { state, list, error }, confirm: 要解除的对象编号或 null, pick: 下拉选中的值, form: { name, summary }, formErr, msg: { kind, text } | null, relSeq / poolSeq: 两路读取各自最近一次发出的序号 }
  let SY = null;
  function syOf(model) {
    const gen = NS.core.currentGen();
    if (!SY || SY.modelId !== model.id || SY.gen !== gen) SY = { modelId: model.id, gen, rel: { state: 'idle', objects: [], error: '' }, pool: { state: 'idle', list: [], error: '' }, confirm: null, pick: '', form: { name: '', summary: '' }, formErr: '', msg: null, relSeq: 0, poolSeq: 0 };
    return SY;
  }
  let syncSeq = 0;   // 最近一次发出的写入（挂接 / 解除 / 登记）的序号：只有最新的一次回包算数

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
  /** 失败时给人看的一句话：服务端的 error 原文优先；503 补「请稍后重试」；没有原文写状态码。 */
  function failText(res, fallback) {
    if (res.unauthorized) return D().TEXT.authLost;
    if (res.networkError) return ST.network;
    const j = isObj(res.json) ? res.json : {};
    const base = typeof j.error === 'string' && j.error.trim() ? j.error.trim() : fallback + '（' + (res.status || '无响应') + '）';
    return res.status === 503 ? base.replace(/[。.]$/, '') + '，请稍后重试' : base;
  }
  /** 一个挂接项能不能原样带进整组替换：对象编号是正整数、role 是非空字符串、sort_no 是 0 到 999 的整数（读不出来的项不猜，整份清单当读取不完整）。 */
  const carryable = (o) => isObj(o) && posInt(o.id) && typeof o.role === 'string' && o.role !== '' && Number.isInteger(o.sort_no) && o.sort_no >= 0 && o.sort_no <= 999;
  /**
   * 取这个模型当前的挂接清单（GET /api/models/:id/relations 的 objects；回包经 ModelPage.sources.validRelations 校验，每一项另要能原样带回写入体）。
   * 每次提交前都调它（不用页面打开时取的旧清单），第 4 步的检查清单也调它；不缓存。返回 { unauthorized } / { error } / { objects }。
   */
  async function fetchRelations(modelId) {
    const res = await get('/api/models/' + encodeURIComponent(String(modelId)) + '/relations');
    if (res.unauthorized) return { unauthorized: true };
    if (res.networkError) return { error: ST.network };
    if (!res.ok) return { error: failText(res, '读取同步任务失败') };
    if (res.bad || !NS.sources.validRelations(res.json) || !res.json.objects.every(carryable)) return { error: ST.relBad };
    return { objects: res.json.objects };
  }
  /** 可挂接的已有任务：GET /api/model-impl-objects，只取 FDL_TASK。先按类型过滤、再对留下的项做形状校验：别的类型（过程、视图等）的对象形状不对，不该让下拉整体不可用。 */
  async function fetchPool() {
    const res = await get('/api/model-impl-objects');
    if (res.unauthorized) return { unauthorized: true };
    if (res.networkError) return { error: ST.network };
    if (!res.ok) return { error: failText(res, '读取同步任务失败') };
    const ok = (o) => isObj(o) && posInt(o.id) && typeof o.obj_type === 'string' && typeof o.obj_name === 'string' && o.obj_name !== '' && (o.summary === null || o.summary === undefined || typeof o.summary === 'string') && (o.link_count === undefined || o.link_count === null || (typeof o.link_count === 'number' && Number.isInteger(o.link_count) && o.link_count >= 0));
    if (res.bad || !Array.isArray(res.json)) return { error: ST.poolBad };
    const tasks = res.json.filter((o) => isObj(o) && o.obj_type === 'FDL_TASK');
    if (!tasks.every(ok)) return { error: ST.poolBad };
    return { list: tasks };
  }
  /** 写入类回包还算数吗：代次、模型编号、写入序号三样各自独立核对；另核草稿仍是发起时的那份。 */
  function syncAlive(t) {
    if (!t) return false;
    if (t.gen !== NS.core.currentGen()) return false;
    const m = modelOf();
    if (!m || t.modelId !== m.id) return false;
    if (t.seq !== syncSeq) return false;
    return !!NS.state && NS.state.draft === t.d;
  }
  const syncPanel = () => document.querySelector('[data-mp="step-ods-sync"]');
  function redrawSync() {
    const cur = syncPanel();
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    cur.parentNode.replaceChild(mountSync(arg), cur);
  }
  /** 下拉候选回来之后只重画「挂接已有的」那一行（清单还没读到时那一行本来就不在面板里：清单回来整块重画时会按此刻的下拉状态画）。 */
  function redrawAttach(model, sy) {
    const panel = syncPanel(), row = panel && panel.querySelector('[data-mp="ods-sync-attach-row"]');
    if (!panel || !panel.isConnected || !row || sy.rel.state !== 'ok') return;
    row.parentNode.replaceChild(attachBlock(model, sy, sy.rel.objects), row);
    applySyncLock(panel);
  }
  /**
   * 读两块数据（清单与下拉）：各自独立成败、各用各的读取序号（relSeq / poolSeq，单路重试不作废另一路）、各自落地——清单回来整块重画，下拉回来只重画下拉那一行，不等对方。
   * which = 'rel' 只读清单、'pool' 只读下拉、不传两样都读。
   */
  function loadSyncData(model, which) {
    const sy = syOf(model);
    const jobs = [];
    if (which !== 'pool') {
      const seq = ++sy.relSeq;
      const alive = () => SY === sy && sy.relSeq === seq && NS.core.currentGen() === sy.gen;
      sy.rel = { state: 'loading', objects: sy.rel.objects, error: '' };
      jobs.push(fetchRelations(model.id).then((r) => {
        if (!alive()) return;
        sy.rel = r.objects ? { state: 'ok', objects: r.objects, error: '' } : { state: 'error', objects: [], error: r.unauthorized ? D().TEXT.authLost : r.error };
        redrawSync();
      }));
    }
    if (which !== 'rel') {
      const seq = ++sy.poolSeq;
      const alive = () => SY === sy && sy.poolSeq === seq && NS.core.currentGen() === sy.gen;
      sy.pool = { state: 'loading', list: sy.pool.list, error: '' };
      jobs.push(fetchPool().then((r) => {
        if (!alive()) return;
        sy.pool = r.list ? { state: 'ok', list: r.list, error: '' } : { state: 'error', list: [], error: r.unauthorized ? D().TEXT.authLost : r.error };
        redrawAttach(model, sy);
      }));
    }
    return D().track(Promise.all(jobs));
  }
  const reloadSyncData = (model, which) => { loadSyncData(model, which).then(() => {}, () => {}); };   // 不等结果的重读（出口提示已经写好，重读只为让下拉 / 清单是最新的）
  const fdlOf = (objects) => objects.filter((o) => o.obj_type === 'FDL_TASK');
  /**
   * 整组替换的写入体：以刚取到的清单为底，**现有每一项（含不是 FDL 的对象）原样带上 object_id / role / sort_no**，再加上（add = { id }）或去掉（remove = 对象编号）这一次要改的那一项。
   * 新挂接的任务 role 固定「同步任务」、sort_no 取现有最大值加 1（清单为空取 0；超过 999 取 999）。已经在清单里的再挂接 / 不在清单里的再解除返回 null（调用方给提示、不发请求）。
   */
  function buildLinks(objects, change) {
    const links = objects.map((o) => ({ object_id: o.id, role: o.role, sort_no: o.sort_no }));
    if (change.remove !== undefined) {
      if (!links.some((l) => l.object_id === change.remove)) return null;
      return links.filter((l) => l.object_id !== change.remove);
    }
    if (links.some((l) => l.object_id === change.add)) return null;
    const next = links.length ? Math.min(999, Math.max(...links.map((l) => l.sort_no)) + 1) : 0;
    return links.concat([{ object_id: change.add, role: SYNC_ROLE, sort_no: next }]);
  }
  /** 写入类动作共用的外壳：占用 → try / finally（每条出口释放）→ 取最新清单 → 组写入体 → PUT。opts = { add | remove, register: { name, summary }, prefix }。 */
  function startSync(model, opts) { return D().track(doSync(model, opts)); }
  async function doSync(model, opts) {
    const sy = syOf(model);
    if (D().isDirty()) { sy.msg = { kind: 'err', text: ST.dirtyHint }; redrawSync(); return; }   // 按钮在有未保存修改时本来就是禁用的，这里再核对一次
    const adding = opts.remove === undefined;   // 挂接（含「登记并挂接」）；解除不受 500 条的限制
    if (adding && sy.rel.state === 'ok' && sy.rel.objects.length >= MAX_LINKS) { sy.msg = { kind: 'err', text: ST.linksFull }; redrawSync(); return; }   // 已读到的清单满了：不占用、不登记、不发任何请求
    const d = D().beginSync();   // 草稿不存在 / 配置读不出来 / 别的请求在途：返回 null，什么都不做；通知抛错时 beginSync 已清掉占用再抛出
    if (!d) return;
    let released = false;
    // 释放占用：槽位先清、再通知（草稿模块的 releaseBusy），通知抛错时槽位已经释放。这里把错误记下、照常往下走（重新取数、登记提示、重画），最后在 finally 里补刷一次保存条再抛出去；全部出口都经它，不直接调 D().endSync
    let relErr = null, relFailed = false;
    const release = () => {
      if (released) return;
      released = true;
      try { D().endSync(d); } catch (e) { if (!relFailed) { relFailed = true; relErr = e; } }
    };
    try {   // 拿到草稿之后一切都在 try 里，每条出口（各种失败、作废、没有变化、成功）都经 finally 释放
      const t = { gen: NS.core.currentGen(), modelId: model.id, seq: ++syncSeq, d };
      sy.msg = null;
      redrawSync();
      let prefix = opts.prefix || '';
      let addId = opts.add;
      if (opts.register) {   // 第一步：登记对象（POST）；成功拿到编号后走和「挂接已有的」同一条路
        const reg = await send('POST', '/api/model-impl-objects', { obj_type: 'FDL_TASK', obj_name: opts.register.name, summary: opts.register.summary === '' ? null : opts.register.summary });
        if (!syncAlive(t)) return;
        if (reg.unauthorized || reg.networkError || !reg.ok) {
          const j = isObj(reg.json) ? reg.json : {};
          if (!reg.unauthorized && !reg.networkError && reg.status === 409 && j.code === 'OBJECT_IDENTITY_CONFLICT' && posInt(j.existing_id)) { addId = j.existing_id; prefix = ST.sameNameAttached; }
          else if (!reg.unauthorized && !reg.networkError && reg.status === 409) { sy.msg = { kind: 'err', text: failText(reg, '登记失败').replace(/[。.]$/, '') + '。请从上面的下拉里选择已登记的同步任务。' }; release(); redrawSync(); reloadSyncData(model, 'pool'); return; }   // 同名冲突但回包没有可用的 existing_id：提示里说「从上面的下拉里选」，所以把下拉刷新一遍（别人刚登记的同名任务才找得到）
          else { sy.msg = { kind: 'err', text: failText(reg, '登记失败') }; release(); redrawSync(); return; }
        } else if (reg.bad || !isObj(reg.json) || !posInt(reg.json.id)) { sy.msg = { kind: 'err', text: ST.registerBad }; release(); redrawSync(); reloadSyncData(model, 'pool'); return; }
        else addId = reg.json.id;
      }
      // 登记新对象成功之后挂接没做成：对象已经在库里，提示里要说清（同名冲突改挂已有对象的不算新登记）
      const failedPrefix = opts.register && addId !== undefined && !prefix ? '同步任务已登记，但挂接没有成功：' : '';
      const failedSuffix = failedPrefix ? '。可以在上面的下拉里选它再挂接' : '';
      // 释放占用之后整页重新取数，提示经草稿模块的提示寄存带到重新取数之后的保存条下方（成功、结果未知、别人刚改过三处共用）
      const reloadWithNotice = async (kind, text) => {
        release();   // 先释放再重新取数：重新取数会清掉草稿（释放时通知抛错也照常往下走，错误留到 finally 里抛）
        const p = NS.shell && typeof NS.shell.reload === 'function' ? NS.shell.reload() : null;   // 同步走到 fetchPage（代次已加 1）才返回：此刻登记提示，匹配的就是这次取数的代次
        D().rememberNotice(model.id, kind, text);
        if (p) await p;
      };
      // 提交前重新取一次清单（整组替换：不用旧清单）
      const rel = await fetchRelations(model.id);
      if (!syncAlive(t)) return;
      if (!rel.objects) { sy.msg = { kind: 'err', text: failedPrefix + (rel.unauthorized ? D().TEXT.authLost : rel.error) + failedSuffix }; release(); redrawSync(); if (opts.register) reloadSyncData(model, 'pool'); return; }
      sy.rel = { state: 'ok', objects: rel.objects, error: '' };
      const fail = (text) => { sy.msg = { kind: 'err', text: failedPrefix + text.replace(/[。.]$/, failedPrefix ? '' : '$&') + failedSuffix }; sy.confirm = null; release(); redrawSync(); if (opts.register) reloadSyncData(model, 'pool'); };
      const links = buildLinks(rel.objects, opts.remove !== undefined ? { remove: opts.remove } : { add: addId });
      if (links === null) {   // 已经是目标状态：不发请求
        sy.msg = { kind: 'info', text: opts.remove !== undefined ? ST.alreadyGone : ST.alreadyHere };
        sy.confirm = null; release(); redrawSync(); if (opts.register) reloadSyncData(model, 'pool'); return;
      }
      if (adding && rel.objects.length >= MAX_LINKS) { fail(ST.linksFull); return; }   // 提交前重读到的清单满了（登记已经发出之后才发现的，按「已登记但挂接没有成功」说）
      const put = await send('PUT', '/api/models/' + encodeURIComponent(String(model.id)) + '/impl-links', { links });
      if (!syncAlive(t)) return;
      const body = put.json;
      if (put.unauthorized) { fail(failText(put, '挂接失败')); return; }
      if (!put.ok && put.status === 409 && isObj(body) && body.code === 'MODEL_STATE_CHANGED') {   // 别人同时改了：提示并重新取数；提示按回包的 partial 区分是否已有挂接变更生效，登记刚成功的保留「已登记」那半句
        const partial = body.partial === true;   // 只认严格等于 true
        await reloadWithNotice('err', partial ? (failedPrefix ? registeredPartiallyChanged(opts.register.name) : ST.changedPartial) : (failedPrefix ? registeredButChanged(opts.register.name) : ST.changedByOther));
        return;
      }
      // 结果未知（请求也许已经生效）：网络错误、200 但回包解析不了或没有布尔的 changed、503 IMPL_TX_LOST（服务端明说「可能部分落库」）——不当作失败，重新取数让人核对
      const unknown = put.networkError || (put.ok && (put.bad || !isObj(body) || typeof body.changed !== 'boolean')) || (!put.ok && put.status === 503 && isObj(body) && body.code === 'IMPL_TX_LOST');
      if (unknown) { await reloadWithNotice('err', ST.unknownResult); return; }
      if (!put.ok) { fail(failText(put, '挂接失败')); return; }   // 其余非 2xx 是明确失败
      if (!body.changed) {   // 服务端判定清单没变：不重新取数
        sy.msg = { kind: 'info', text: ST.unchangedLinks }; sy.confirm = null;
        release(); redrawSync(); if (opts.register) reloadSyncData(model, 'pool'); else reloadSyncData(model, 'rel');
        return;
      }
      await reloadWithNotice('ok', (prefix ? prefix + '。' : '') + SYNC_NOTICE);
    } finally {
      release();
      if (relFailed) {
        // 释放时的通知抛错发生在刷新保存条的那一步：这条出口若没有随后的改草稿再刷一次（重新取数换了草稿、失败路径没有写草稿），保存条会停在「正在更新同步任务…」——抛出之前补刷一次（它再抛就以先前记下的错误为准）
        try { D().refreshBar(); } catch (e4) { /* 以先前记下的错误为准 */ }
        throw relErr;
      }
    }
  }

  function syncRow(label, node, note) { return labelRow(label, node, note); }
  /** 已挂接的 FDL 任务一行：任务名（等宽）、调度说明、「解除挂接」（有编辑能力时）；二次确认展开时换成「确认解除 / 取消」。 */
  function taskRow(model, sy, o, canEdit) {
    const row = mark(el('div', 'mp-gr-row mp-sy-task'), 'ods-sync-task');
    row.setAttribute('data-id', String(o.id));
    row.appendChild(el('div', 'mp-gr-lab', '任务'));
    const val = el('div', 'mp-gr-val');
    val.appendChild(mark(el('span', 'mp-gr-text mp-mono', str(o.obj_name)), 'ods-sync-task-name'));
    val.appendChild(mark(el('span', 'mp-gr-note', trimmed(o.summary) === '' ? ST.noSummary : str(o.summary)), 'ods-sync-task-sum'));
    if (canEdit) {
      if (sy.confirm === o.id) {
        const ask = mark(el('div', 'mp-gr-ask'), 'ods-sync-confirm');
        ask.setAttribute('role', 'group');
        ask.appendChild(el('span', '', '确认解除「' + str(o.obj_name) + '」的挂接？'));
        ask.appendChild(lock(btn('mp-btn', ST.unlinkYes, () => { startSync(model, { remove: o.id }).catch((e) => { console.error('[model-page] 解除挂接出错', e); }); }, 'ods-sync-unlink-yes')));
        ask.appendChild(lock(btn('mp-btn', ST.unlinkNo, () => { sy.confirm = null; redrawSync(); }, 'ods-sync-unlink-no')));
        val.appendChild(ask);
      } else {
        val.appendChild(lock(btn('mp-btn', ST.unlinkBtn, () => { sy.confirm = o.id; sy.msg = null; redrawSync(); }, 'ods-sync-unlink')));
      }
    }
    row.appendChild(val);
    return row;
  }
  function blockError(text, name, onRetry) {
    const box = mark(el('div', 'mp-gr-err'), name);
    box.setAttribute('role', 'alert');
    box.appendChild(el('span', '', text));
    if (onRetry) { box.appendChild(document.createTextNode(' ')); box.appendChild(btn('mp-link', ST.retry, onRetry, name + '-retry')); }
    return box;
  }
  /** 按钮的统一禁用：在途 / 有未保存的修改 / 本来就不能用（data-off）。输入框同样。 */
  function applySyncLock(rootNode) {
    const busy = D().isBusy();
    const dirty = D().isDirty();
    for (const n of rootNode.querySelectorAll('[data-lock]')) n.disabled = busy || dirty || n.hasAttribute('data-off');
    const hint = rootNode.querySelector('[data-mp="ods-sync-dirty"]');
    if (hint) hint.hidden = !dirty;
  }
  function validName(name) {
    if (name === '') return ST.nameEmpty;
    if (name !== name.trim()) return ST.nameEdge;
    if (NAME_CTL.test(name)) return ST.nameCtl;
    if (codeLen(name) > NAME_MAX_SYNC) return ST.nameLong;
    return '';
  }
  function validSummary(s) {
    if (SUM_CTL.test(s)) return ST.sumCtl;
    if (codeLen(s.trim()) > SUMMARY_MAX_SYNC) return ST.sumLong;
    return '';
  }
  function registerBlock(model, sy) {
    const wrap = mark(el('div', 'mp-gr-row'), 'ods-sync-register-row');
    wrap.appendChild(el('div', 'mp-gr-lab', ST.registerLabel));
    const val = el('div', 'mp-gr-val');
    const name = lock(mark(el('input', 'mp-gr-input'), 'ods-sync-new-name'));
    name.type = 'text'; name.value = sy.form.name; name.setAttribute('aria-label', ST.registerName); name.placeholder = ST.registerName;
    name.addEventListener('input', () => { sy.form.name = name.value; if (sy.formErr) { sy.formErr = ''; const e = syncPanel() && syncPanel().querySelector('[data-mp="ods-sync-new-err"]'); if (e) { e.textContent = ''; e.hidden = true; } } });
    const sum = lock(mark(el('input', 'mp-gr-input'), 'ods-sync-new-sum'));
    sum.type = 'text'; sum.value = sy.form.summary; sum.setAttribute('aria-label', '调度说明'); sum.placeholder = ST.registerSummary;
    sum.addEventListener('input', () => { sy.form.summary = sum.value; });
    const go = lock(btn('mp-btn', ST.registerBtn, () => {
      const n = sy.form.name, s = sy.form.summary;
      const bad = validName(n) || validSummary(s);
      sy.formErr = bad;
      if (bad) { sy.msg = null; redrawSync(); const again = syncPanel() && syncPanel().querySelector('[data-mp="ods-sync-new-name"]'); if (again) again.focus(); return; }
      startSync(model, { register: { name: n, summary: s.trim() } }).catch((e) => { console.error('[model-page] 登记同步任务出错', e); });
    }, 'ods-sync-register'));
    val.appendChild(name); val.appendChild(sum); val.appendChild(go);
    const err = mark(el('div', 'mp-gr-err', sy.formErr), 'ods-sync-new-err');
    err.hidden = sy.formErr === '';
    err.setAttribute('role', 'alert');
    val.appendChild(err);
    wrap.appendChild(val);
    return wrap;
  }
  function attachBlock(model, sy, attached) {
    const row = mark(el('div', 'mp-gr-row'), 'ods-sync-attach-row');
    row.appendChild(el('div', 'mp-gr-lab', ST.attachLabel));
    const val = el('div', 'mp-gr-val');
    if (sy.pool.state === 'error') { val.appendChild(blockError(sy.pool.error, 'ods-sync-pool-error', () => { loadSyncData(model, 'pool').then(() => {}, () => {}); redrawSync(); })); row.appendChild(val); return row; }
    if (sy.pool.state !== 'ok') { val.appendChild(el('span', 'mp-gr-note', ST.loading)); row.appendChild(val); return row; }
    const taken = new Set(attached.map((o) => o.id));
    const options = sy.pool.list.filter((o) => !taken.has(o.id));
    const sel = lock(mark(el('select', 'mp-gr-select'), 'ods-sync-pick'));
    sel.setAttribute('aria-label', ST.attachLabel);
    if (!options.length) {
      const only = el('option', '', ST.attachNone); only.value = '';
      sel.appendChild(only);
      sel.setAttribute('data-off', '1');
    } else {
      const first = el('option', '', ST.attachPick); first.value = '';
      sel.appendChild(first);
      for (const o of options) {
        const opt = el('option', '', [str(o.obj_name), trimmed(o.summary) === '' ? null : str(o.summary), '已被 ' + (o.link_count || 0) + ' 个模型使用'].filter((x) => x !== null).join(' · '));
        opt.value = String(o.id);
        sel.appendChild(opt);
      }
      if (options.some((o) => String(o.id) === sy.pick)) sel.value = sy.pick; else sy.pick = '';
    }
    const go = lock(btn('mp-btn', ST.attachBtn, () => {
      const id = Number(sel.value);
      if (!posInt(id)) return;
      startSync(model, { add: id }).catch((e) => { console.error('[model-page] 挂接同步任务出错', e); });
    }, 'ods-sync-attach'));
    const syncGo = () => { if (sel.value === '') go.setAttribute('data-off', '1'); else go.removeAttribute('data-off'); };
    syncGo();
    sel.addEventListener('change', () => { sy.pick = sel.value; syncGo(); applySyncLock(syncPanel() || row); });
    val.appendChild(sel); val.appendChild(go);
    row.appendChild(val);
    return row;
  }
  /** 外壳调用：args = { model, view, abilities }（ODS 的开发视角第 3 步）。面板节点上带着 args（__mpArgs），局部重画时用它。 */
  function mountSync(args) {
    const { model, abilities } = args;
    const canEdit = !!abilities.edit;
    const d = canEdit ? D().ensure(model) : null;
    const editable = canEdit && !!d && !d.bad;
    const sy = syOf(model);
    if (sy.msg && sy.msg.text === ST.dirtyHint && !D().isDirty()) sy.msg = null;   // 「有未保存的修改」的拒绝提示：修改放弃或保存之后不再有效
    const root = mark(el('div', 'mp-panel mp-gr'), 'step-ods-sync');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', ST.titleSync));
    const modeSec = el('div', 'mp-gr-sec');
    modeSec.appendChild(el('h4', 'mp-gr-h', ST.secMode));
    const sync = NS.core.summaryItems(model, 'ods').find((x) => x.label === '同步方式');
    modeSec.appendChild(syncRow('同步方式', textValue(sync && sync.value !== null ? sync.value : '', 'ods-sync-mode'), ST.modeNote));
    root.appendChild(modeSec);
    const sec = el('div', 'mp-gr-sec');
    sec.appendChild(el('h4', 'mp-gr-h', ST.secTasks));
    if (sy.msg) { const m = mark(el('div', sy.msg.kind === 'err' ? 'mp-gr-err' : 'mp-gr-hint', sy.msg.text), 'ods-sync-msg'); m.setAttribute('role', sy.msg.kind === 'err' ? 'alert' : 'status'); sec.appendChild(m); }
    if (canEdit && !editable) sec.appendChild(mark(el('p', 'mp-panel-text', ST.noConfigSync), 'step-no-config'));
    if (sy.rel.state === 'idle') loadSyncData(model, editable ? undefined : 'rel').then(() => {}, () => {});   // 第一次进来：读清单与下拉（各自读完在面板还在时各自重画）；没有编辑能力（或草稿读不出来）的用户只读清单，不读下拉
    if (sy.rel.state === 'error') sec.appendChild(blockError(sy.rel.error, 'ods-sync-rel-error', () => { loadSyncData(model, 'rel').then(() => {}, () => {}); redrawSync(); }));
    else if (sy.rel.state !== 'ok') sec.appendChild(el('div', 'mp-gr-hint', ST.loading));
    if (sy.rel.state === 'ok') {
      const tasks = fdlOf(sy.rel.objects);
      const others = sy.rel.objects.length - tasks.length;
      const list = mark(el('div', 'mp-sy-list'), 'ods-sync-list');
      if (!tasks.length) list.appendChild(mark(el('div', 'mp-gr-text', ST.noTasks), 'ods-sync-empty'));
      for (const o of tasks) list.appendChild(taskRow(model, sy, o, editable));
      sec.appendChild(list);
      if (others > 0) sec.appendChild(mark(el('div', 'mp-gr-hint', '另有 ' + others + ' 个其他实现对象，在查看视角的「来源」页签查看'), 'ods-sync-others'));
      if (editable) {
        sec.appendChild(attachBlock(model, sy, sy.rel.objects));
        if (isAdminUser()) sec.appendChild(registerBlock(model, sy));
        else sec.appendChild(mark(el('div', 'mp-gr-hint', ST.adminOnly), 'ods-sync-admin-only'));
      }
    }
    if (editable) { const dirty = mark(el('div', 'mp-gr-hint', ST.dirtyHint), 'ods-sync-dirty'); dirty.hidden = true; sec.appendChild(dirty); }
    sec.appendChild(mark(el('div', 'mp-gr-hint', ST.footNote), 'ods-sync-foot'));
    root.appendChild(sec);
    applySyncLock(root);
    return root;
  }

  // 页面清理（clearState）时清空模块级的界面状态；请求序号 lastSeq / syncSeq 不归零（保持单调，清理前后发出的票据不会撞号）
  if (typeof NS.registerCleanup === 'function') NS.registerCleanup(() => { UI = null; SY = null; });

  // 获取源表结构 / 同步设置在途 / 结束时：面板里的控件按在途状态禁用 / 恢复（登记一次长期有效，回调只读 ModelPage.state）
  if (NS.draft && typeof NS.draft.onBusy === 'function') NS.draft.onBusy(() => {
    for (const n of document.querySelectorAll('[data-mp="step-ods-source"], [data-mp="step-ods-columns"]')) applyBusyTo(n);
    for (const n of document.querySelectorAll('[data-mp="step-ods-sync"]')) applySyncLock(n);
  });

  /** 当前最新的请求序号（测试用：照它造「同一次请求 / 旧的一次」的票据去问 fetchAlive / syncAlive）。 */
  const seqNow = () => lastSeq;
  const syncSeqNow = () => syncSeq;
  NS.odsSteps = Object.freeze({ TEXT: ST, mountSource, mountColumns, mountSync, setNote, fetchAlive, seqNow, startFetch, fetchRelations, buildLinks, syncAlive, syncSeqNow, startSync });
})();

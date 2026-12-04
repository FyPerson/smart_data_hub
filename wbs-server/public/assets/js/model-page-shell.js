// ==================== 模型页：外壳渲染（页头 / 提醒条 / 视角切换 / 页签与步骤条 / 保存条 / 占位页 / 加载与出错）====================
// #121 C3a-3：新模型页（Model_Workbench.html）的第二个脚本，在 model-page-core.js 之后加载。经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 shell。
// 规则：
//   · DOM 一律 createElement + textContent 构造，事件用 addEventListener；文字（含数据库里的说明）当文字，不当标签；
//   · 状态徽章的类名只能经 mdcStatusClass(…) 取得（model-status.js）；验收标记用到的两个语义层类集中声明在 MP_ACCEPT_CLASS 一处；
//   · 页面启动的第一步是检查依赖的全局名都在：缺任何一个就在页内写出「页面脚本没有加载完整」并列出缺的文件，不再往下执行；
//   · 各页签 / 步骤里的真实内容在后续提交接入，这里每一项放一个统一的占位面板；查看视角的「完整 SQL」页签（#121 C3b-2）已接入 model-page-sql.js、「字段口径」页签（#121 C3b-3）已接入 model-page-fields.js、「来源关联」页签（#121 C3c-1）已接入 model-page-sources.js、「变更历史」页签（#121 C3c-2，含 ADS / 伴生表等占位类页面与 ODS 页面的同名页签）已接入 model-page-history.js；「完整 SQL」里登记实现没有版本包时的实现对象展示（#121 C3c-3）在 model-page-impl.js，由 sql 模块调用（外壳只调各页签的 mount，并把切页签函数 goTab 传给它们用于互相定位；取数 / 渲染都在各自的文件里）。
//   · #121 C3d-3：地址里没有 id = 新建，renderNew 把整块页面交给 model-page-new.js 的 mount（选分层 / 命名与基本信息 / 查重 / 注册并继续；注册成功后改地址为 ?id=<新>&mode=dev&step=sources 并回到本文件的 reload）；
//   · #121 C3b-4：查看视角的页签是完整的页签模式（tablist / tab / tabpanel：每个页签一个面板 id，只有当前面板里有内容、其余是隐藏的空容器；只有当前项进 Tab 顺序、方向键与 Home / End 切换并激活）；整页「重试」与两个页签里的「重试」之后，焦点与一句结果播报（role=status 的播报区，每页一个，由外壳提供 announce 给两个页签；点重试后焦点放到加载期间保留的容器，结果出来时焦点还在那里才迁移）；
//     开发视角（标准配置，不看具体能力）内容区是左右两栏：左栏是步骤内容占位，右栏是常驻的完整语句区（复用 ModelPage.sql.mount，args.dev 区分视角；不可收起，可放大 / 还原），两栏之间有分栏拖动手柄（整数像素宽度，记在浏览器本地，存取都包 try / catch；容器窄于 800 像素时上下堆叠、不读不写宽度存储）。
//   · #121 C4d：ODS 的查看视角四个页签接入真实内容（来源 / 字段对照 = model-page-ods.js，脚本 = model-page-sql.js 的 ODS 分支，变更历史同 DWD / DIM）；ODS 的开发视角也是左右两栏（右栏「脚本预览」可放大，并且只有 ODS 可收起：收起状态记在浏览器本地，收起后左栏占满、左栏右上角有「显示脚本」；窄于 800 像素堆叠时不提供收起）。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  // 验收标记的语义层类：这是本文件里唯一允许出现 sem- 字面量的地方（scripts/verify-model-page-static.js 按 AST 定位到这一处放行）
  const MP_ACCEPT_CLASS = Object.freeze({ pass: 'sem-done', warn: 'sem-done', fail: 'sem-failed' });

  const CENTER_PATH = 'Model_Center.html?return=1';

  /** 当前页面的显示状态；重新取数前由 clearState 的清理函数置空，避免旧结果被点击事件继续用。 */
  let ui = null;
  /** 用户刚点过整页的「重试」：reload 在结果出来时据此移动焦点并播报；首次加载不置位，所以不抢焦点。 */
  let retryPending = false;
  /** 开发视角右栏是否放大（只存内存，不进地址栏，不进浏览器存储）；切步骤、切视角保留，clearState（重新取数、切换模型、403 / 404）时复位为未放大。 */
  let zoomed = false;

  // ---------------------------------------------------------------- DOM 小工具
  function el(tag, cls, text) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  function mark(node, name) { node.setAttribute('data-mp', name); return node; }
  function append(parent) {
    for (let i = 1; i < arguments.length; i++) { if (arguments[i]) parent.appendChild(arguments[i]); }
    return parent;
  }
  function button(cls, text, onClick, key) {
    const b = el('button', cls, text);
    b.type = 'button';
    if (key) b.setAttribute('data-key', key);
    if (onClick) b.addEventListener('click', onClick);
    return b;
  }
  const rootEl = () => document.querySelector('[data-mp="root"]');
  function resetRoot(root) {
    while (root.firstChild) root.removeChild(root.firstChild);
    root.removeAttribute('data-kind');
    root.removeAttribute('data-mode');
    root.removeAttribute('data-state');
  }
  function focusKey(key) {
    if (!key) return;
    const target = rootEl().querySelector('[data-key="' + key + '"]');
    if (target) target.focus();
  }
  /** 让一个本来不能获得焦点的元素（标题、面板）能被程序移动焦点（不进 Tab 顺序），再把焦点放上去。 */
  function focusNode(node) {
    if (!node) return;
    if (!node.hasAttribute('tabindex')) node.setAttribute('tabindex', '-1');
    node.focus();
  }

  // ---------------------------------------------------------------- 结果播报区（每页只有一个，放在 main 之外，换页重绘时不被清掉；clearState 时清空）
  function liveRegion() {
    let live = document.querySelector('[data-mp="announce"]');
    if (!live) {
      live = mark(el('div', 'mp-sr'), 'announce');
      live.setAttribute('role', 'status');
      live.setAttribute('aria-live', 'polite');
      live.setAttribute('aria-atomic', 'true');
      document.body.appendChild(live);
    }
    return live;
  }
  /**
   * 写一句结果（模块经 mount 参数里的 announce 调用）。先清空、到下一个任务再写：连续两次相同的结果（例如两次「仍然没能读取：同一原因」）也是一次「文字变化」，读屏软件才会再读一遍；
   * 写入前核对两件事：clearState 的代次没变（清理之后晚到的写入作废，播报区保持被清空的样子）；调用方传来的有效性检查 valid（可选，例如「这个面板仍是当前挂载、仍在文档里」）仍然成立——
   * 结果状态写好之后、定时写入之前用户切走了页签，这句话就不该再出现。
   */
  function announce(text, valid) {
    const live = liveRegion();
    const gen = NS.core.currentGen();
    live.textContent = '';   // 先清空，下一个任务里再写
    setTimeout(() => { if (NS.core.currentGen() === gen && (typeof valid !== 'function' || valid())) liveRegion().textContent = String(text); }, 0);
  }
  function clearAnnounce() {
    const live = document.querySelector('[data-mp="announce"]');
    if (live) live.textContent = '';
  }

  // ---------------------------------------------------------------- 开发视角的分栏拖动手柄
  // 右栏宽度（CSS 变量 --mp-pvw，整数像素）：左栏不小于 480、右栏不小于 320；双击或在手柄上按 Enter 恢复默认（右栏 40%，同样过一次夹取）；方向键每次 24 像素；
  // 宽度一律是整数像素：可用上限向下取整，同一个夹取结果用于布局、aria-valuenow 与存储；存储值按整串数字校验（带杂字符的视为无效）。
  // 用户设定的宽度记在浏览器本地（读写都包 try / catch，存取失败只影响本次）；窗口变窄时按当前宽度再夹一次（不改存储里的值），窗口变宽又恢复用户设定的宽度。
  // 分栏容器窄于 800 像素（左栏下限 + 右栏下限）时两栏上下堆叠（右栏在下方、全宽），手柄隐藏，不读也不写宽度存储。
  const SPLIT_MIN_L = 480, SPLIT_MIN_R = 320, SPLIT_STEP = 24, SPLIT_KEY = 'model-page-pvw', SPLIT_STACK_BELOW = SPLIT_MIN_L + SPLIT_MIN_R;
  let splitW = null;          // 用户设定的右栏宽度；null = 默认（右栏 40%）
  let splitLoaded = false;    // 浏览器本地的设定只读一次（容器够宽、真要用到它的时候才读）
  let splitResizeBound = false;
  let splitDocBound = false;  // document / window 上的拖动收尾监听只注册一次
  let dragPointer = null;     // 本次拖动的指针编号（取得捕获之后才有值）；null = 没有在拖动
  function splitRead() {
    try {
      const raw = localStorage.getItem(SPLIT_KEY);
      if (typeof raw !== 'string') return null;
      const n = /^\d+$/.test(raw) ? Number(raw) : NaN;   // 整串都是数字才算（带杂字符的视为无效）
      return Number.isSafeInteger(n) && n >= SPLIT_MIN_R ? n : null;
    } catch (e) { return null; }
  }
  function splitWrite(w) {
    try { if (w === null) localStorage.removeItem(SPLIT_KEY); else localStorage.setItem(SPLIT_KEY, String(w)); } catch (e) { /* 存不了就只在本次生效 */ }
  }
  const splitMax = (total) => Math.max(SPLIT_MIN_R, Math.floor(total) - SPLIT_MIN_L);
  const splitClamp = (px, total) => Math.min(splitMax(total), Math.max(SPLIT_MIN_R, Math.round(px)));
  const splitBox = () => { const r = rootEl(); return r ? r.querySelector('[data-mp="split"]') : null; };
  /** 把设定的宽度（夹过之后）写到当前这块分栏上，并刷新手柄的 aria 数值；没有分栏（单栏页面）时什么都不做；容器窄于 800 像素时改为上下堆叠。 */
  function syncSplit() {
    const box = splitBox();
    if (!box) return;
    const total = box.getBoundingClientRect().width;
    if (total < SPLIT_STACK_BELOW) {   // 堆叠：右栏全宽在下方，手柄隐藏；不读也不写宽度存储
      endSplitDrag();
      // 堆叠时样式表把手柄设为 display:none；焦点还停在手柄上的话会被浏览器丢到 body 上（键盘用户当场失去位置）。
      // 所以设 data-stack 之前先把焦点交出去：优先当前步骤按钮（步骤条在分栏的上方，是分栏左栏内容的步骤导航），找不到就交给右栏语句区宿主（它本来就带 tabindex=-1，不新加）。焦点不在本分栏的手柄上时不动焦点。
      // 堆叠时被样式表藏起来的控件有三个：拖动手柄、ODS 的「显示脚本」（左栏右上角）与「收起」（右栏头部）；焦点在其中任何一个上都一样交出去（去向同一个）。焦点不在本分栏的这三个控件上时不动焦点。
      const act = document.activeElement;
      const hiddenWhenStacked = ['split-handle', 'split-show', 'sql-collapse'];
      if (act && act.getAttribute && hiddenWhenStacked.includes(act.getAttribute('data-mp')) && box.contains(act)) {
        const next = rootEl().querySelector('[data-mp="steps"] [data-key^="step:"][aria-current="step"]') || box.querySelector('[data-mp="sql"]');
        if (next && typeof next.focus === 'function') next.focus();
      }
      box.setAttribute('data-stack', '1');
      box.style.removeProperty('--mp-pvw');
      return;
    }
    // 退出堆叠：已收起（ODS）时右栏随之藏起来，焦点还在右栏里（例如「复制」「放大」按钮）的话会被丢到 body 上；先交给左栏右上角的「显示脚本」（它在样式表里随 data-stack 去掉才出现，所以先去标记再移焦点）
    const wasStacked = box.hasAttribute('data-stack');
    box.removeAttribute('data-stack');
    if (wasStacked && box.getAttribute('data-pv') === 'off') {
      const act = document.activeElement, pv = box.querySelector('[data-mp="split-pv"]'), show = box.querySelector('[data-mp="split-show"]');
      if (act && pv && pv.contains(act) && show && typeof show.focus === 'function') show.focus();
    }
    if (!splitLoaded) { splitLoaded = true; splitW = splitRead(); }
    const w = splitClamp(splitW === null ? total * 0.4 : splitW, total);   // 夹取结果（整数）只算一次，布局、aria-valuenow 都用它；默认的 40% 也过一次夹取
    box.style.setProperty('--mp-pvw', w + 'px');
    const handle = box.querySelector('[data-mp="split-handle"]');
    if (!handle) return;
    handle.setAttribute('aria-valuemax', String(splitMax(total)));
    if (!zoomed) handle.setAttribute('aria-valuenow', String(w));   // 放大时手柄隐藏，数值不动
  }
  function setSplit(px) {
    const box = splitBox();
    if (!box) return;
    const total = box.getBoundingClientRect().width;
    if (total < SPLIT_STACK_BELOW) return;   // 堆叠时没有手柄，不写存储
    splitW = splitClamp(px, total);
    splitWrite(splitW);
    syncSplit();
  }
  /** 恢复默认宽度（双击与手柄上按 Enter 共用）：清掉存储里的设定，按容器宽度的 40% 重新计算。 */
  function resetSplit() {
    const box = splitBox();
    if (!box || box.getBoundingClientRect().width < SPLIT_STACK_BELOW) return;
    splitW = null;
    splitWrite(null);
    syncSplit();
  }
  /** 拖动收尾的唯一入口：指针抬起 / 取消、捕获丢失（本次拖动的指针）、窗口失焦、放大隐藏手柄、整页重绘移除手柄、容器变窄堆叠都走这里。 */
  function endSplitDrag() { dragPointer = null; document.body.classList.remove('mp-splitting'); }
  function splitHandle() {
    const h = mark(el('div', 'mp-split-handle'), 'split-handle');
    h.tabIndex = 0;
    h.setAttribute('role', 'separator');
    h.setAttribute('aria-orientation', 'vertical');
    h.setAttribute('aria-label', '调整左右两栏的宽度');
    h.setAttribute('aria-valuemin', String(SPLIT_MIN_R));
    h.setAttribute('aria-keyshortcuts', 'ArrowLeft ArrowRight Enter');
    h.title = '拖动调整两栏宽度；双击或按 Enter 恢复默认';
    const pvWidth = () => { const pv = h.parentNode; return pv ? Math.round(pv.getBoundingClientRect().width) : SPLIT_MIN_R; };
    h.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      let captured = false;
      try { h.setPointerCapture(ev.pointerId); captured = h.hasPointerCapture(ev.pointerId); } catch (e) { captured = false; }
      if (!captured) return;   // 确认取得了指针捕获才进入拖动状态：没有捕获，抬起发生在手柄外时收不到 pointerup，拖动类会一直卡着
      dragPointer = ev.pointerId;
      document.body.classList.add('mp-splitting');
    });
    h.addEventListener('pointermove', (ev) => {
      if (dragPointer === null || ev.pointerId !== dragPointer) return;   // 只认本次拖动的指针
      const box = splitBox();
      if (box) setSplit(box.getBoundingClientRect().right - ev.clientX);
    });
    for (const type of ['pointerup', 'pointercancel']) h.addEventListener(type, (ev) => { if (ev.pointerId === dragPointer) endSplitDrag(); });
    h.addEventListener('dblclick', resetSplit);
    h.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') { ev.preventDefault(); resetSplit(); return; }
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      setSplit(pvWidth() + (ev.key === 'ArrowLeft' ? SPLIT_STEP : -SPLIT_STEP));
    });
    return h;
  }
  /** 右栏放大 / 还原（右栏里的按钮经 mount 参数 dev.toggleZoom 调它）；返回放大之后的状态。 */
  function toggleZoom() {
    endSplitDrag();   // 放大隐藏手柄：拖动状态先收掉
    const box = splitBox();
    // 要放大时若右栏正收起着（ODS；堆叠时右栏在下方仍有「放大」按钮，可以在收起状态下点到）：先恢复显示再放大，与「收起时先还原放大」对称。
    // 否则变宽之后「放大」藏起左栏、「收起」藏起右栏，两栏都看不见，只能刷新恢复。恢复后焦点不动（还在右栏的「放大 / 还原」上）。
    if (!zoomed && box && box.getAttribute('data-pv') === 'off') showPv(box);
    zoomed = !zoomed;
    if (box) { if (zoomed) box.setAttribute('data-zoom', '1'); else box.removeAttribute('data-zoom'); }
    syncSplit();
    return zoomed;
  }

  // ---------------------------------------------------------------- ODS 右栏「脚本预览」的收起 / 显示（只有 ODS 有，#121 C4d；DWD / DIM 的右栏不可收起）
  // 收起状态记在浏览器本地（键名与宽度键同一前缀 model-page-pvw，读写都包 try / catch，存取失败只影响本次）；它是用户的偏好，clearState 不复位，刷新页面后读回。
  // 收起 = 分栏容器带 data-pv="off"：右栏与拖动手柄隐藏、左栏占满，左栏右上角出现「显示脚本」按钮；窄窗口堆叠（data-stack）时不提供收起（右栏在下方、不占左栏的宽，收起按钮与「显示脚本」都藏起来，保存的状态不改）。
  // 键盘可达：两个按钮都带 aria-expanded；收起后焦点落在「显示脚本」，恢复后焦点落在右栏头部的「收起」；放大状态下点收起先还原再收起；收起状态下点放大（堆叠时右栏在下方还点得到）先恢复显示再放大（toggleZoom）。
  // 放大与收起互斥：任何时候分栏不会同时带 data-zoom 与 data-pv；splitLayout 画分栏时若本地存着收起，放大状态不带进来（zoomed 清掉）。
  const PV_OFF_KEY = SPLIT_KEY + '-off';
  let pvOff = null;   // 用户设定的收起状态；null = 还没读过浏览器本地（用到时才读一次）
  function pvOffRead() { try { return localStorage.getItem(PV_OFF_KEY) === '1'; } catch (e) { return false; } }
  function pvOffWrite(on) { try { if (on) localStorage.setItem(PV_OFF_KEY, '1'); else localStorage.removeItem(PV_OFF_KEY); } catch (e) { /* 收起状态存不了：只在本次生效 */ } }
  function isPvOff() { if (pvOff === null) pvOff = pvOffRead(); return pvOff; }
  /** 收起右栏（ODS）：返回是否真的收起了；没有分栏 / 堆叠时什么都不做。放大状态先还原。收起之后焦点放到「显示脚本」上。 */
  function collapsePv() {
    const box = splitBox();
    if (!box || box.hasAttribute('data-stack')) return false;
    if (zoomed) toggleZoom();
    pvOff = true; pvOffWrite(true);
    box.setAttribute('data-pv', 'off');
    const show = box.querySelector('[data-mp="split-show"]');
    if (show) { show.setAttribute('aria-expanded', 'false'); show.focus(); }
    return true;
  }
  /** 恢复右栏的显示（不动焦点）：清掉收起状态与本地记录、去掉分栏上的属性，两个按钮的 aria-expanded 回到「右栏展开」的样子（「显示脚本」false、「收起」true）。返回右栏头部的「收起」按钮（没有则 null）。 */
  function showPv(box) {
    pvOff = false; pvOffWrite(false);
    box.removeAttribute('data-pv');
    const show = box.querySelector('[data-mp="split-show"]');
    if (show) show.setAttribute('aria-expanded', 'false');
    const fold = box.querySelector('[data-mp="sql-collapse"]');
    if (fold) fold.setAttribute('aria-expanded', 'true');
    return fold;
  }
  /** 恢复右栏（ODS，点「显示脚本」）：焦点放到右栏头部的「收起」上。 */
  function expandPv() {
    const box = splitBox();
    if (!box) { pvOff = false; pvOffWrite(false); return; }
    const fold = showPv(box);
    if (fold) fold.focus();
  }

  // ---------------------------------------------------------------- 加载 / 出错 / 依赖缺失
  function renderLoading(root) {
    resetRoot(root);
    root.setAttribute('data-state', 'loading');
    root.setAttribute('aria-busy', 'true');
    const wrap = mark(el('div', 'mp-skel'), 'loading');
    append(wrap, el('div', 'mp-skel-bar mp-skel-bar-wide'), el('div', 'mp-skel-bar'), el('div', 'mp-skel-bar mp-skel-bar-block'));
    root.appendChild(wrap);
  }
  function errorBlock(title, text, extra) {
    const box = mark(el('div', 'mp-err'), 'error');
    append(box, el('h3', 'mp-err-title', title));
    if (text) append(box, el('p', 'mp-err-text', text));
    if (extra) append(box, extra);
    return box;
  }
  function renderError(root, text) {
    resetRoot(root);
    root.setAttribute('data-state', 'error');
    root.removeAttribute('aria-busy');
    const act = el('div', 'mp-err-act');
    act.appendChild(mark(button('mp-btn', '重试', retryReload), 'retry'));
    root.appendChild(errorBlock('没能加载这个模型', text, act));
  }
  function renderBroken(root, missing) {
    resetRoot(root);
    root.setAttribute('data-state', 'broken');
    const list = el('ul', 'mp-err-list');
    for (const m of missing) list.appendChild(el('li', '', m.file + '（缺少 ' + m.names.join('、') + '）'));
    root.appendChild(errorBlock('页面脚本没有加载完整，请刷新重试', '下面这些文件没有加载成功：', list));
  }
  // 本文件调用到的 core 导出（新增调用时在这里补名字）
  const CORE_USED = Object.freeze(['fetchPage', 'currentGen', 'parseLocation', 'resolveView', 'replaceQueryParam', 'positiveId', 'hasValue', 'titleOf', 'layerOf',
    'statusText', 'acceptanceMark', 'summaryItems', 'pickAlert', 'refreshLeaveGuard', 'hasUnsaved',
    'setQueryParam']);   // setQueryParam：新建页（model-page-new.js，#121 C3d-3）注册成功后改地址
  // 本文件调用到的 ModelPage.sql 导出（model-page-sql.js）
  const SQL_USED = Object.freeze(['mount', 'refreshDraft', 'categoryMap', 'invalidateGenerated']);   // refreshDraft：草稿预览（model-page-draft.js 节流之后调它）；categoryMap：第 1 步主键候选（model-page-steps.js）；invalidateGenerated：编辑信息成功后让现场生成的缓存失效（model-page-draft.js）
  // 本文件（与第 1 步 model-page-steps.js）调用到的 ModelPage.draft / ModelPage.steps 导出（model-page-draft.js / model-page-steps.js，#121 C3d-1）
  const DRAFT_USED = Object.freeze(['saveBar', 'switchAskNode', 'askSwitch', 'previewModel', 'ensure', 'configFor', 'isBusy', 'setValue', 'edit', 'editInfo', 'onBusy', 'beginFetch', 'endFetch', 'beginSync', 'endSync', 'info', 'openInfo', 'setInfoText', 'setInfoError', 'keepInfo', 'closeInfo', 'infoNorm', 'track', 'whenSettled', 'traceLog', 'canon', 'rememberNotice', 'registerDirtySource', 'refreshBar']);   // beginFetch / endFetch：ODS 第 1 步获取源表结构占用 / 释放在途槽位（model-page-ods-steps.js，#121 C4e）；edit：第 2 步（#121 C3d-2）改 sourceTables 的统一入口；canon：第 2 步比较条目与基线是否逐字相同（syncOrig）；rememberNotice：新建页（#121 C3d-3）登记「已注册」提示；registerDirtySource：第 2 步（model-page-steps.js）登记「字段框里有没提交成功的输入」判定（切视角提醒与离开提醒用，Q109①）
  const STEPS_USED = Object.freeze(['mount', 'mountSources', 'infoRow', 'labelRow', 'textValue']);   // 后三个：ODS 的「来源登记」步骤复用（model-page-ods-steps.js，#121 C4e）
  // 第 3 步「字段口径」（model-page-step-fields.js，#121 C3e-1a）：外壳调它的 mount；它自己用到的生成器函数名由它导出的 REQUIRED_GEN 列出，下面一并核对
  const STEPFIELDS_USED = Object.freeze(['mount']);
  // 新建页（model-page-new.js，#121 C3d-3）：外壳的 renderNew 调它的 mount；submit / traceLog 是它给「注册并继续」与跟踪记录留的入口，缺了也算脚本没加载完整（isDirty 只给测试读，不在这里核对）
  const NEWPAGE_USED = Object.freeze(['mount', 'submit', 'traceLog']);
  // 「完整 SQL」页签在登记实现没有版本包时调用的 ModelPage.impl 导出（model-page-impl.js，#121 C3c-3；外壳自己不挂它，这里替 model-page-sql.js 核对）
  const IMPL_USED = Object.freeze(['mount']);
  // 本文件调用到的 ModelPage.fields 导出（model-page-fields.js）；字段口径页自己用到的 ModelPage.sql 函数名由它导出的 REQUIRED_SQL 列出，下面一并核对
  const FIELDS_USED = Object.freeze(['mount']);
  // 本文件调用到的 ModelPage.sources 导出（model-page-sources.js，#121 C3c-1）；它自己用到的 ModelPage.sql 函数名由它导出的 REQUIRED_SQL 列出，实现对象徽章的文案与色调表取自 model-catalog-core.js 的 ModelCatalogCore
  const SOURCES_USED = Object.freeze(['mount', 'describeSources', 'parseJoinCondition', 'findModelByName', 'validModelList']);   // 后四个：开发视角第 2 步（model-page-steps.js，#121 C3d-2）的基数徽章 / 条件拆分 / 候选 / 模型列表校验直接调它们
  // 本文件调用到的 ModelPage.history 导出（model-page-history.js，#121 C3c-2）；它自己用到的 ModelHistory 导出名由它导出的 REQUIRED_HISTORY 列出（model-history.js 的类型名表 LABELS 与操作函数 appendActions）
  const HISTORY_USED = Object.freeze(['mount']);
  // 本文件调用到的 ModelPage.ods 导出（model-page-ods.js，#121 C4d：ODS 查看视角的「来源」「字段对照」页签）；它自己用到的 ModelPage.sources 函数 / 文案名由它导出的 REQUIRED_SOURCES / REQUIRED_SOURCES_TEXT 列出，「脚本」页签里 model-page-sql.js 用到的 ods 导出名由 ModelPage.sql.REQUIRED_ODS 列出，下面一并核对
  const ODS_USED = Object.freeze(['mountSource', 'mountColumns', 'summaryOf', 'snapshotOf', 'snapshotInfo', 'headText', 'normalizeColumns', 'snapshotErrors', 'badFlags', 'orphanNotes', 'diffSnapshots', 'pruneNotes', 'snapshotsEqual', 'noteText', 'flatText', 'loadSourceNames']);   // snapshotInfo 起的各项：开发视角的两步（model-page-ods-steps.js，#121 C4e）直接调；snapshotInfo / headText 让来源登记的状态行与「来源」「字段对照」两个页签用同一份说法（#121 C4d 修订 R1）
  // 本文件调用到的 ModelPage.odsSteps 导出（model-page-ods-steps.js，#121 C4e：ODS 开发视角第 1 步「来源登记」与第 2 步「字段对照」）
  const ODSSTEPS_USED = Object.freeze(['mountSource', 'mountColumns', 'mountSync', 'fetchRelations']);   // mountSync：第 3 步「同步设置」（#121 C4f-1）；fetchRelations：第 4 步 ODS 检查清单取同步任务用
  /** 依赖的全局名都在才往下走：返回 [{ file, names }]（空 = 齐全）。 */
  function findMissingDeps() {
    const missing = [];
    const add = (file, name) => {
      let item = missing.find((m) => m.file === file);
      if (!item) { item = { file, names: [] }; missing.push(item); }
      item.names.push(name);
    };
    if (typeof checkAuth !== 'function') add('assets/js/app.js', 'checkAuth');
    if (typeof authFetch !== 'function') add('assets/js/app.js', 'authFetch');
    if (typeof formatDateTimeUnified !== 'function') add('assets/js/app.js', 'formatDateTimeUnified');   // 脚本生成器在调用时取用它
    if (typeof mdcStatusClass !== 'function') add('assets/js/model-status.js', 'mdcStatusClass');
    if (typeof MODEL_STATUS_MAP === 'undefined') add('assets/js/model-status.js', 'MODEL_STATUS_MAP');
    // 脚本生成器（完整 SQL 页签里「尚未保存为版本」时在浏览器端现场生成）与页签模块：页面用到的函数名逐个核对
    if (typeof ModelScriptGen === 'undefined') add('assets/js/model-script-gen.js', 'ModelScriptGen');
    else for (const name of (NS.sql && NS.sql.REQUIRED_GEN) || []) { if (typeof ModelScriptGen[name] !== 'function') add('assets/js/model-script-gen.js', 'ModelScriptGen.' + name); }
    if (!NS.sql) add('assets/js/model-page-sql.js', 'ModelPage.sql');
    else for (const name of SQL_USED) { if (typeof NS.sql[name] !== 'function') add('assets/js/model-page-sql.js', 'ModelPage.sql.' + name); }
    if (!NS.impl) add('assets/js/model-page-impl.js', 'ModelPage.impl');
    else for (const name of IMPL_USED) { if (typeof NS.impl[name] !== 'function') add('assets/js/model-page-impl.js', 'ModelPage.impl.' + name); }
    if (!NS.fields) add('assets/js/model-page-fields.js', 'ModelPage.fields');
    else {
      for (const name of FIELDS_USED) { if (typeof NS.fields[name] !== 'function') add('assets/js/model-page-fields.js', 'ModelPage.fields.' + name); }
      if (NS.sql) for (const name of NS.fields.REQUIRED_SQL || []) { if (typeof NS.sql[name] !== 'function') add('assets/js/model-page-sql.js', 'ModelPage.sql.' + name); }
      if (typeof ModelScriptGen !== 'undefined') for (const name of NS.fields.REQUIRED_GEN || []) { if (typeof ModelScriptGen[name] !== 'function') add('assets/js/model-script-gen.js', 'ModelScriptGen.' + name); }   // 字段口径页的派生口径文字复用生成器的表达式函数
    }
    if (typeof ModelCatalogCore === 'undefined') add('assets/js/model-catalog-core.js', 'ModelCatalogCore');
    else {
      for (const name of ['IMPL_BADGE_LABELS', 'IMPL_BADGE_TONE']) { if (!ModelCatalogCore[name] || typeof ModelCatalogCore[name] !== 'object') add('assets/js/model-catalog-core.js', 'ModelCatalogCore.' + name); }
      // 页头提醒经 model-page-core.js 的三个包装函数调用核心里这三个函数（#121 C5d-1）；缺（加载到缓存的旧核心）时走「缺依赖」提示，不要等渲染页头时才抛异常
      for (const name of ['scopeFirstSentence', 'scopeNoteAlert', 'recheckAlertByState']) { if (typeof ModelCatalogCore[name] !== 'function') add('assets/js/model-catalog-core.js', 'ModelCatalogCore.' + name); }
    }
    if (!NS.sources) add('assets/js/model-page-sources.js', 'ModelPage.sources');
    else {
      for (const name of SOURCES_USED) { if (typeof NS.sources[name] !== 'function') add('assets/js/model-page-sources.js', 'ModelPage.sources.' + name); }
      if (typeof NS.sources.COMPLEX_TEXT !== 'string') add('assets/js/model-page-sources.js', 'ModelPage.sources.COMPLEX_TEXT');   // 不是函数、是文案：第 2 步字典行说明的放行判断用它比对（#121 C3d-2 预筛复看）
      if (NS.sql) for (const name of NS.sources.REQUIRED_SQL || []) { if (typeof NS.sql[name] !== 'function') add('assets/js/model-page-sql.js', 'ModelPage.sql.' + name); }
      if (typeof ModelScriptGen !== 'undefined') for (const name of NS.sources.REQUIRED_GEN || []) { if (typeof ModelScriptGen[name] !== 'function') add('assets/js/model-script-gen.js', 'ModelScriptGen.' + name); }   // DIM 右表主键列名的推导复用生成器的 toSnakeCase
    }
    if (!NS.ods) add('assets/js/model-page-ods.js', 'ModelPage.ods');
    else {
      for (const name of ODS_USED) { if (typeof NS.ods[name] !== 'function') add('assets/js/model-page-ods.js', 'ModelPage.ods.' + name); }
      if (NS.sources) {
        for (const name of NS.ods.REQUIRED_SOURCES || []) { if (typeof NS.sources[name] !== 'function') add('assets/js/model-page-sources.js', 'ModelPage.sources.' + name); }
        for (const name of NS.ods.REQUIRED_SOURCES_TEXT || []) { if (typeof NS.sources[name] !== 'string') add('assets/js/model-page-sources.js', 'ModelPage.sources.' + name); }   // 文案常量不是函数
      }
      if (NS.sql) for (const name of NS.sql.REQUIRED_ODS || []) { if (typeof NS.ods[name] !== 'function') add('assets/js/model-page-ods.js', 'ModelPage.ods.' + name); }
      if (NS.stepAccept) for (const name of NS.stepAccept.ODS_NEEDS || []) { if (typeof NS.ods[name] !== 'function') add('assets/js/model-page-ods.js', 'ModelPage.ods.' + name); }   // 「验收上线」步骤（model-page-step-accept.js）用到的 ods 导出：ODS 验收结果清单（#121 C4f-2）
    }
    if (!NS.draft) add('assets/js/model-page-draft.js', 'ModelPage.draft');
    else for (const name of DRAFT_USED) { if (typeof NS.draft[name] !== 'function') add('assets/js/model-page-draft.js', 'ModelPage.draft.' + name); }
    if (!NS.steps) add('assets/js/model-page-steps.js', 'ModelPage.steps');
    else for (const name of STEPS_USED) { if (typeof NS.steps[name] !== 'function') add('assets/js/model-page-steps.js', 'ModelPage.steps.' + name); }
    if (!NS.odsSteps) add('assets/js/model-page-ods-steps.js', 'ModelPage.odsSteps');
    else for (const name of ODSSTEPS_USED) { if (typeof NS.odsSteps[name] !== 'function') add('assets/js/model-page-ods-steps.js', 'ModelPage.odsSteps.' + name); }
    if (!NS.stepRules) add('assets/js/model-page-step-rules.js', 'ModelPage.stepRules');   // 第 4 步「取数规则」（#121 C3e-2）：外壳在 view.step === 'rules' 时挂载
    else if (typeof NS.stepRules.mount !== 'function') add('assets/js/model-page-step-rules.js', 'ModelPage.stepRules.mount');
    if (!NS.stepSave) add('assets/js/model-page-step-save.js', 'ModelPage.stepSave');   // 第 5 步「检查与保存」（#121 C3f-1）：外壳在 view.step === 'save' 时挂载；保存前拦截也靠它向草稿脚本登记检查函数
    else if (typeof NS.stepSave.mount !== 'function') add('assets/js/model-page-step-save.js', 'ModelPage.stepSave.mount');
    if (!NS.stepAccept) add('assets/js/model-page-step-accept.js', 'ModelPage.stepAccept');   // 第 6 步「验收上线」（#121 C3f-2b）：外壳在标准配置的 view.step === 'accept' 时挂载
    else if (typeof NS.stepAccept.mount !== 'function') add('assets/js/model-page-step-accept.js', 'ModelPage.stepAccept.mount');
    if (!NS.stepDerived) add('assets/js/model-page-step-derived.js', 'ModelPage.stepDerived');   // 第 3 步「派生口径」（#121 C3e-1b）：由第 3 步脚本在「派生口径」分段里挂载
    else {
      if (typeof NS.stepDerived.mount !== 'function') add('assets/js/model-page-step-derived.js', 'ModelPage.stepDerived.mount');
      if (typeof ModelScriptGen !== 'undefined') for (const name of NS.stepDerived.REQUIRED_GEN || []) { if (typeof ModelScriptGen[name] !== 'function') add('assets/js/model-script-gen.js', 'ModelScriptGen.' + name); }
    }
    if (!NS.stepFields) add('assets/js/model-page-step-fields.js', 'ModelPage.stepFields');
    else {
      for (const name of STEPFIELDS_USED) { if (typeof NS.stepFields[name] !== 'function') add('assets/js/model-page-step-fields.js', 'ModelPage.stepFields.' + name); }
      if (typeof ModelScriptGen !== 'undefined') for (const name of NS.stepFields.REQUIRED_GEN || []) { if (typeof ModelScriptGen[name] !== 'function') add('assets/js/model-script-gen.js', 'ModelScriptGen.' + name); }
    }
    if (!NS.newPage) add('assets/js/model-page-new.js', 'ModelPage.newPage');
    else for (const name of NEWPAGE_USED) { if (typeof NS.newPage[name] !== 'function') add('assets/js/model-page-new.js', 'ModelPage.newPage.' + name); }
    if (typeof ModelHistory === 'undefined') add('assets/js/model-history.js', 'ModelHistory');
    else if (!ModelHistory.LABELS || typeof ModelHistory.LABELS !== 'object') add('assets/js/model-history.js', 'ModelHistory.LABELS');
    if (!NS.history) add('assets/js/model-page-history.js', 'ModelPage.history');
    else {
      for (const name of HISTORY_USED) { if (typeof NS.history[name] !== 'function') add('assets/js/model-page-history.js', 'ModelPage.history.' + name); }
      if (typeof ModelHistory !== 'undefined') for (const name of NS.history.REQUIRED_HISTORY || []) { if (typeof ModelHistory[name] !== 'function') add('assets/js/model-history.js', 'ModelHistory.' + name); }
    }
    // 核心脚本：本文件实际调用的 core 导出逐个核对，加上 clearState / registerCleanup；缺哪个就把名字记到核心脚本名下。adjustNavbarForRole 是可选的，不检查
    const core = NS.core;
    if (!core) add('assets/js/model-page-core.js', 'ModelPage.core');
    else for (const name of CORE_USED) { if (typeof core[name] !== 'function') add('assets/js/model-page-core.js', 'ModelPage.core.' + name); }
    for (const name of ['clearState', 'registerCleanup']) { if (typeof NS[name] !== 'function') add('assets/js/model-page-core.js', 'ModelPage.' + name); }
    if (!NS.shell || typeof NS.shell.start !== 'function') add('assets/js/model-page-shell.js', 'ModelPage.shell');
    return missing;
  }

  // ---------------------------------------------------------------- 占位页
  function placeholderBlock(title, text, extra) {
    const box = mark(el('div', 'mp-empty'), 'placeholder');
    append(box, el('h3', 'mp-empty-title', title), text ? el('p', 'mp-empty-text', text) : null, extra);
    return box;
  }
  function bodyWrap(child) {
    const body = mark(el('div', 'mp-body'), 'content');
    body.appendChild(append(el('div', 'mp-pane'), child));
    return body;
  }
  function backToCenter() {
    const a = el('a', '', '返回模型中心');
    a.href = CENTER_PATH;
    return a;
  }
  function renderMissing(root) {
    NS.clearState();
    resetRoot(root);
    root.setAttribute('data-kind', 'missing');
    root.setAttribute('data-mode', 'view');
    root.removeAttribute('aria-busy');
    const act = el('div', 'mp-empty-act');
    act.appendChild(backToCenter());
    root.appendChild(bodyWrap(placeholderBlock('没有找到这个模型', '它可能已被删除，或地址不对。', act)));
  }
  function renderNew(root) {
    resetRoot(root);
    root.setAttribute('data-mode', 'new');
    root.removeAttribute('aria-busy');
    NS.newPage.mount(root);   // 新建（地址里没有 id）：选分层 → 命名与基本信息 → 注册并继续（model-page-new.js，#121 C3d-3；依赖检查在 findMissingDeps）
  }

  // ---------------------------------------------------------------- 页头
  const LAYER_CLASS = Object.freeze({ DIM: 'mp-lyr mp-lyr-dim', DWD: 'mp-lyr mp-lyr-dwd', ODS: 'mp-lyr mp-lyr-ods', ADS: 'mp-lyr mp-lyr-ads' });

  function statusBadge(model) {
    const badge = mark(el('span', ''), 'status');
    badge.className = 'u-status-badge ' + mdcStatusClass(model.status);
    badge.textContent = NS.core.statusText(model);
    return badge;
  }
  function acceptanceNode(model, kind) {
    const m = NS.core.acceptanceMark(model, kind);
    if (!m) return null;
    if (m.style === 'tag') return mark(el('span', 'mp-tag mp-tag-need', m.text), 'acceptance');
    const accState = m.state;
    const badge = mark(el('span', ''), 'acceptance');
    badge.className = 'u-status-badge ' + MP_ACCEPT_CLASS[accState];
    badge.textContent = m.text;
    return badge;
  }
  function modeSwitch(view) {
    const seg = mark(el('div', 'mp-seg'), 'mode-switch');
    seg.setAttribute('role', 'group');
    seg.setAttribute('aria-label', '视角');
    for (const [m, label] of [['view', '查看'], ['dev', '开发']]) {
      const b = button(view.mode === m ? 'mp-on' : '', label, () => setMode(m), 'mode:' + m);
      b.setAttribute('aria-pressed', view.mode === m ? 'true' : 'false');
      seg.appendChild(b);
    }
    return seg;
  }
  function summaryLine(model, kind) {
    const line = mark(el('div', 'mp-l2'), 'summary');
    NS.core.summaryItems(model, kind).forEach((item, i) => {
      if (i > 0) line.appendChild(document.createTextNode(' · '));
      line.appendChild(document.createTextNode(item.label + ' '));
      if (item.value === null) line.appendChild(el('span', 'mp-na', item.na));
      else line.appendChild(el('b', item.mono ? 'mp-mono' : '', item.value));
    });
    return line;
  }
  function header(model, view, switchAsk) {
    const core = NS.core;
    const hd = mark(el('div', 'mp-hd'), 'header');
    const titleText = core.titleOf(model);
    const crumb = el('div', 'mp-crumb');
    const center = el('a', '', '模型中心');
    center.href = CENTER_PATH;
    append(crumb, center, document.createTextNode(' / ' + titleText));
    const l1 = el('div', 'mp-l1');
    const title = mark(el('h1', 'mp-title'), 'title');
    title.textContent = core.titleOf(model);
    const tableName = mark(el('span', 'mp-tn', String(model.table_name === null || model.table_name === undefined ? '' : model.table_name)), 'table-name');
    const layer = core.layerOf(model);
    const layerTag = mark(el('span', Object.prototype.hasOwnProperty.call(LAYER_CLASS, layer) ? LAYER_CLASS[layer] : 'mp-lyr mp-lyr-other', layer), 'layer');
    append(l1, title, tableName, layerTag);
    if (view.kind === 'custom' || view.kind === 'odscustom') append(l1, mark(el('span', 'mp-tag', '登记实现'), 'custom-tag'));   // #121 C4c：登记实现的 ODS 与 DWD / DIM 登记实现同一个标记
    append(l1, statusBadge(model), acceptanceNode(model, view.kind));
    if (view.canDev) append(l1, append(el('div', 'mp-r'), modeSwitch(view)));
    append(hd, crumb, l1, switchAsk, summaryLine(model, view.kind));   // switchAsk：有未保存修改时点「查看」的页内提醒，紧挨着视角切换那一行（只在有草稿的开发视角里有，见 paint）
    return hd;
  }
  function permWarning() {
    const line = mark(el('div', 'mp-note mp-note-warn'), 'perm-warning');
    append(line, el('span', '', '没能读取你的权限，当前按只读显示'), mark(button('mp-link', '重试', retryReload), 'perm-retry'));
    return line;
  }
  function noteWithText(text, name) { const n = mark(el('div', 'mp-note'), name || 'ability-note'); n.textContent = text; return n; }
  const ODS_CUSTOM_NOTE = '登记实现的 ODS 模型暂不支持在页面上修改，脚本的变更请联系管理员经接口处理';   // 与登记实现的 DWD / DIM 第 1 步旁注（「改为登记实现请联系管理员经接口处理」）同一口径

  // ---------------------------------------------------------------- 页签 / 步骤 / 保存条 / 内容
  // 查看视角的页签是完整的页签模式（WAI-ARIA Tabs，自动激活）：tablist / tab / tabpanel，只有当前页签进 Tab 顺序，左右方向键在当前集合内循环、Home / End 到首个 / 末个，移动即切换（走 setTab：地址栏 tab= 同步、不增加历史条目），切换后焦点留在新激活的页签上。
  const tabId = (key) => 'mp-tab-' + key;
  const panelId = (key) => 'mp-tabpanel-' + key;   // 每个页签一个稳定的面板 id；非当前页签的面板是隐藏的空容器（只在当前面板里挂业务组件，保留按需取数）
  function onTabKey(ev, view) {
    if (ev.altKey || ev.ctrlKey || ev.metaKey || ev.shiftKey) return;
    const keys = view.tabs.map((t) => t.key);
    const at = keys.indexOf(view.tab);
    let to = -1;
    if (ev.key === 'ArrowRight') to = (at + 1) % keys.length;
    else if (ev.key === 'ArrowLeft') to = (at - 1 + keys.length) % keys.length;
    else if (ev.key === 'Home') to = 0;
    else if (ev.key === 'End') to = keys.length - 1;
    if (to < 0) return;
    ev.preventDefault();
    if (to !== at) setTab(keys[to]);
  }
  function tabsBar(view) {
    const bar = mark(el('div', 'mp-tabs'), 'tabs');
    bar.setAttribute('role', 'tablist');
    bar.setAttribute('aria-label', '内容');
    for (const t of view.tabs) {
      const on = view.tab === t.key;
      const b = button(on ? 'mp-tab mp-on' : 'mp-tab', t.label, () => setTab(t.key), 'tab:' + t.key);
      b.id = tabId(t.key);
      b.setAttribute('role', 'tab');
      b.setAttribute('aria-selected', on ? 'true' : 'false');
      b.setAttribute('aria-controls', panelId(t.key));
      b.tabIndex = on ? 0 : -1;
      bar.appendChild(b);
    }
    bar.addEventListener('keydown', (ev) => onTabKey(ev, view));
    return bar;
  }
  function stepsBar(view) {
    const bar = mark(el('div', 'mp-steps'), 'steps');
    view.steps.forEach((s, i) => {
      const b = button(view.step === s.key ? 'mp-st mp-on' : 'mp-st', '', () => setStep(s.key), 'step:' + s.key);
      b.setAttribute('aria-current', view.step === s.key ? 'step' : 'false');
      const icon = el('span', 'mp-ico');
      icon.setAttribute('aria-hidden', 'true');
      append(b, icon, document.createTextNode((i + 1) + ' ' + s.label));
      bar.appendChild(b);
    });
    return bar;
  }
  /**
   * 保存条：开发视角、有「编辑配置」能力、且不在最后一步时显示（条件在 paint）。#121 C3d-1 起由 model-page-draft.js 按草稿状态给出（无修改「没有未保存的修改」、两个按钮不可点；
   * 有修改「有未保存的修改」、「取消修改」「保存版本」可点；其下一行是保存结果 / 失败原因 / 取消确认）；登记实现（custom）还没有草稿，仍是静态的条。
   */
  function saveBar(model, view) { return NS.draft.saveBar(model, view.kind); }
  function panel(title) {
    const p = mark(el('div', 'mp-panel'), 'placeholder');
    append(p, el('h3', 'mp-panel-title', title), el('p', 'mp-panel-text', '这一部分在后续提交接入。'));
    return p;
  }
  function footNav(view) {
    const idx = view.steps.findIndex((s) => s.key === view.step);
    const nav = el('div', 'mp-footnav');
    const prev = idx > 0 ? view.steps[idx - 1] : null, next = idx >= 0 && idx < view.steps.length - 1 ? view.steps[idx + 1] : null;
    const left = el('span', '');
    const right = el('span', '');
    if (prev) left.appendChild(button('mp-btn', '← ' + prev.label, () => setStep(prev.key), 'prev'));
    if (next) right.appendChild(button('mp-btn', '下一步：' + next.label + ' →', () => setStep(next.key), 'next'));
    return append(nav, left, right);
  }
  function placeholderPage(model, view) {
    const core = NS.core;
    const toHistory = () => {
      const act = el('div', 'mp-empty-act');
      act.appendChild(button('mp-btn', '查看变更历史', () => setTab('history'), 'to-history'));
      return act;
    };
    if (view.kind === 'ads') return placeholderBlock('ADS 暂不支持在平台配置与验收', '这张表只在平台登记。脚本、验收和上线都不在这里做；需要记录为已上线时，由管理员带证据补录。', toHistory());
    if (view.kind === 'companion') {
      const act = el('div', 'mp-empty-act');
      const mainId = core.hasValue(model.companion_of) ? core.positiveId(String(model.companion_of).trim()) : null;
      if (mainId !== null) {
        const link = el('a', '', '查看主表');
        link.href = '?id=' + mainId;   // 只带查询串的相对链接，浏览器按当前页面路径解析
        act.appendChild(link);
      }
      return placeholderBlock('这是一张伴生表', '它由主表管理，不能单独配置、验收或上线。', act);
    }
    return placeholderBlock('暂不支持这种类型', '分层取值：' + (core.hasValue(model.layer) ? String(model.layer) : '（空）'), null);
  }
  function labelOf(items, key) { const hit = items.find((x) => x.key === key); return hit ? hit.label : ''; }
  /** 开发视角的两栏：左栏是步骤内容（main），右栏是常驻的完整语句区（复用 ModelPage.sql.mount，args.dev 区分视角）；右栏左边缘是拖动手柄。 */
  function splitLayout(main, model, view) {
    if (!splitResizeBound) { splitResizeBound = true; window.addEventListener('resize', syncSplit); }
    // 拖动收尾的兜底监听（只注册一次）：捕获丢失（手柄被换掉 / 隐藏时 lostpointercapture 只发到 document；只认本次拖动的指针）、窗口失焦
    if (!splitDocBound) {
      splitDocBound = true;
      document.addEventListener('lostpointercapture', (ev) => { if (ev.pointerId === dragPointer) endSplitDrag(); });
      window.addEventListener('blur', endSplitDrag);
    }
    const box = mark(el('div', 'mp-split'), 'split');
    // ODS（#121 C4d）的右栏可收起：closable 只有 ODS 为真，DWD / DIM 的右栏仍不可收起；收起状态按浏览器记住，左栏右上角的「显示脚本」在收起时才出现（样式表控制显示）
    const closable = view.kind === 'ods';
    if (closable && isPvOff()) zoomed = false;   // 防御写法，正常路径走不到（收起会先还原放大、放大会先恢复显示、页面清理会把放大清掉）；放大与收起互斥：本地存着收起的 ODS 分栏不带放大进来（否则左栏被放大藏起、右栏被收起藏起，两栏都看不见）
    if (zoomed) box.setAttribute('data-zoom', '1');
    const left = mark(el('div', 'mp-split-main'), 'split-main');
    if (closable) {
      const bar = el('div', 'mp-split-showbar');
      const show = mark(button('mp-btn mp-split-show', '显示脚本', expandPv), 'split-show');
      show.setAttribute('aria-expanded', 'false');
      left.appendChild(append(bar, show));
      if (isPvOff()) box.setAttribute('data-pv', 'off');
    }
    left.appendChild(main);
    const right = mark(el('div', 'mp-split-pv'), 'split-pv');
    right.setAttribute('role', 'region');
    right.setAttribute('aria-label', closable ? '脚本预览' : '完整语句');
    right.appendChild(splitHandle());
    // draftModel：有草稿修改时右栏用草稿现场生成（#121 C3d-1，model-page-sql.js 的 refreshDraft 在草稿节流之后重画）；没有修改 / 没有草稿 / 登记实现返回 null，右栏保持原来的来源
    right.appendChild(NS.sql.mount({ model, kind: view.kind, announce, dev: { isZoomed: () => zoomed, toggleZoom, draftModel: () => NS.draft.previewModel(model), closable, collapse: collapsePv } }));
    return append(box, left, right);
  }
  /** 非当前页签的面板：隐藏的空容器（hidden），id 与页签的 aria-controls 对应，aria-labelledby 指回各自的页签；不挂内容，所以切到那个页签时才取数。 */
  function idlePanel(t) {
    const p = mark(el('div', 'mp-body'), 'content-idle');
    p.id = panelId(t.key);
    p.setAttribute('role', 'tabpanel');
    p.setAttribute('aria-labelledby', tabId(t.key));
    p.hidden = true;
    return p;
  }
  function content(model, view, abilities) {
    const body = mark(el('div', 'mp-body'), 'content');
    const pane = el('div', 'mp-pane');
    const placeholderKind = !(view.kind === 'standard' || view.kind === 'custom' || view.kind === 'ods' || view.kind === 'odscustom');   // 占位页（ADS / 伴生表 / 不认识的分层）；ODS 两种页面（C4c）有自己的页签表与步骤表：查看视角的四个页签都是真内容（C4d），开发视角的「来源登记」「字段对照」「验收上线」是真的（C4e），「同步设置」「检查与保存」也是真的（C4f-1）
    // 查看视角（含占位类页面）的内容区就是当前页签的面板（其余页签的面板见 idlePanel）；开发视角的步骤条不是页签，内容区不带页签角色
    const isTabbed = view.mode === 'view';
    if (isTabbed) {
      body.id = panelId(view.tab);
      body.setAttribute('role', 'tabpanel');
      body.setAttribute('aria-labelledby', tabId(view.tab));
      body.tabIndex = 0;
    }
    let twoCol = false;
    // goTab 是切页签函数（两个页签互相定位时用），announce 是外壳的结果播报函数（各页签里的「重试」用）
    const mountArgs = { model, kind: view.kind, goTab: setTab, announce };
    if (placeholderKind) {
      // 占位类页面（ADS / 伴生表 / 不认识的分层，ODS 不在其中）的「变更历史」页签与标准配置页用同一个模块；「占位说明」页签是占位页本身
      if (view.tab === 'info') pane.appendChild(placeholderPage(model, view));
      else pane.appendChild(view.tab === 'history' ? NS.history.mount(mountArgs) : panel(labelOf(view.tabs, view.tab)));
    } else if (view.mode === 'view') {
      // 「完整 SQL」（model-page-sql.js）、「字段口径」（model-page-fields.js）、「来源关联」（model-page-sources.js）与「变更历史」（model-page-history.js）页签接入真实内容，其余页签仍是占位面板
      const mod = view.tab === 'sql' ? NS.sql : (view.tab === 'fields' ? NS.fields : (view.tab === 'sources' ? NS.sources : (view.tab === 'history' ? NS.history : null)));
      // ODS 的四个页签（#121 C4d）：来源 / 字段对照在 model-page-ods.js，脚本是 model-page-sql.js（kind 是 ods / odscustom，由它折叠）、变更历史与 DWD / DIM 同一个模块；两种 ODS 页面（标准 / 登记实现）的页签内容相同
      const odsMount = view.kind === 'ods' || view.kind === 'odscustom' ? { source: NS.ods.mountSource, columns: NS.ods.mountColumns, script: NS.sql.mount, history: NS.history.mount }[view.tab] : null;
      const mounter = odsMount || (mod ? (a) => mod.mount(a) : null);
      pane.appendChild(mounter ? mounter(mountArgs) : panel(labelOf(view.tabs, view.tab)));
    } else {
      twoCol = view.kind === 'standard';   // 标准配置（DWD / DIM）的开发视角一律两栏（方案 §3.7.3：左侧配置、右侧常驻完整语句），不看具体能力；custom 与占位类保持单栏
      if (view.kind === 'ods') twoCol = true;   // ODS（#121 C4d）同样一律两栏：右栏是「脚本预览」，可放大、可收起（登记实现的 ODS 没有开发视角）
      // 只有「验收上线」能力（没有「编辑配置」）：第 1–5 步控件只读，步骤顶部一句说明（方案 §3.5 :390）；ODS 的开发视角同样（#121 C4c）
      const std = view.kind === 'standard', ods = view.kind === 'ods';
      if ((std || ods) && !abilities.edit && view.step !== 'accept') pane.appendChild(mark(el('div', 'mp-callout'), 'readonly-note')).textContent = NS.steps.READ_ONLY_NOTE;
      // 第 1 步「粒度与主键」（#121 C3d-1）、第 2 步「来源与关联」（#121 C3d-2）、第 3 步「字段口径」（#121 C3e-1a，model-page-step-fields.js）接入真实表单；第 4–5 步仍是占位面板
      // ODS 的开发视角：第 1 步「来源登记」与第 2 步「字段对照」（#121 C4e，model-page-ods-steps.js）、第 5 步「验收上线」（它不按分层分支）是真的，「同步设置」与「检查与保存」（C4f-1，model-page-ods-steps.js 的 mountSync 与 model-page-step-save.js 按页面类型分派）也是真的
      const stepNode = std && view.step === 'grain' ? NS.steps.mount({ model, view, abilities }) : (std && view.step === 'sources' ? NS.steps.mountSources({ model, view, abilities }) : (std && view.step === 'fields' ? NS.stepFields.mount({ model, view, abilities }) : (std && view.step === 'rules' ? NS.stepRules.mount({ model, view, abilities }) : ((std || ods) && view.step === 'save' ? NS.stepSave.mount({ model, view, abilities }) : (ods && view.step === 'source' ? NS.odsSteps.mountSource({ model, view, abilities }) : (ods && view.step === 'columns' ? NS.odsSteps.mountColumns({ model, view, abilities }) : (ods && view.step === 'sync' ? NS.odsSteps.mountSync({ model, view, abilities }) : ((std || ods) && view.step === 'accept' ? NS.stepAccept.mount({ model, view, abilities, pageState: ui ? ui.pageState : null }) : panel(labelOf(view.steps, view.step))))))))));   // 第 6 步「验收上线」（#121 C3f-2b）：只读 page-state，不自己推算能否上线
      pane.appendChild(stepNode);
      if (view.step === 'accept' && abilities.edit && !abilities.operate) {
        const callout = mark(el('div', 'mp-callout mp-callout-need'), 'ability-note');
        append(callout, el('b', '', '你可以编辑配置，但没有验收上线的权限。'), document.createTextNode('验收与上线由技术负责人、发布人或管理员操作。'));
        pane.appendChild(callout);
      }
      pane.appendChild(footNav(view));
    }
    body.appendChild(twoCol ? splitLayout(pane, model, view) : pane);
    return body;
  }

  // ---------------------------------------------------------------- 绘制
  function paint(focus) {
    const root = rootEl();
    if (!ui || !root) return;
    const { model, abilities, view } = ui;
    endSplitDrag();   // 整页重绘会把手柄换成新元素：拖动状态先收掉
    resetRoot(root);
    root.removeAttribute('aria-busy');
    root.setAttribute('data-kind', view.kind);
    root.setAttribute('data-mode', view.mode);
    // 开发视角、有「编辑配置」能力的标准配置与 ODS：页头里放「有未保存的修改」的切换提醒节点（始终接入文档，不依赖保存条；第 6 步没有保存条时同样看得见）
    const hd = header(model, view, view.mode === 'dev' && (view.kind === 'standard' || view.kind === 'ods') && abilities.edit ? NS.draft.switchAskNode() : null);
    if (ui.permFailed) hd.appendChild(permWarning());
    const alertInfo = NS.core.pickAlert(model, view.kind, ui.pageState);   // pageState 是整份 page-state 回包（没读到是 null）：提醒 ③ ④ 要用
    if (alertInfo) hd.appendChild(mark(el('div', alertInfo.need ? 'mp-alert mp-alert-need' : 'mp-alert', alertInfo.text), 'alert'));
    if (view.mode === 'dev' && abilities.operate && !abilities.edit) hd.appendChild(noteWithText('你可以验收和上线，不能修改配置'));
    if (view.downgraded) hd.appendChild(noteWithText('你没有修改或验收这个模型的权限，已按查看显示'));
    if (view.devUnsupported) hd.appendChild(noteWithText(ODS_CUSTOM_NOTE, 'dev-unsupported-note'));
    if (view.mode === 'view') hd.appendChild(tabsBar(view)); else hd.appendChild(el('div', 'mp-pad'));
    root.appendChild(hd);
    if (view.mode === 'dev') {
      root.appendChild(stepsBar(view));
      if (abilities.edit && view.step !== 'accept') root.appendChild(saveBar(model, view));
    }
    if (view.mode === 'view' && view.tabs.some((t) => t.key === view.tab)) {
      for (const t of view.tabs) root.appendChild(t.key === view.tab ? content(model, view, abilities) : idlePanel(t));   // 每个页签一个面板，只有当前页签的面板里有内容
    } else {
      root.appendChild(content(model, view, abilities));
    }
    syncSplit();   // 分栏要接进文档才量得出宽度：这时把设定的宽度夹一次再写上去
    NS.core.refreshLeaveGuard();
    focusKey(focus);
  }
  function resolve() {
    ui.view = NS.core.resolveView(ui.info, ui.model, ui.abilities, ui.permFailed);
  }
  /** tab 是可选的（第 6 步「查看变更历史」用）：被未保存修改拦下时交给草稿脚本的询问一起存着（draft.switchAsk = { mode, tab }），用户选「放弃修改并切到查看」时由它再调一次 setMode(mode, tab)；不带 tab 的调用与原来完全一样。 */
  function setMode(mode, tab) {
    if (!ui || ui.view.mode === mode) return;
    // 有未保存修改：不切换，页头里展开「有未保存的修改。放弃修改并切到查看 / 继续编辑」（页内提醒，不用浏览器弹窗）；离开页面的提醒走 beforeunload（core.refreshLeaveGuard）。切步骤 / 页签不检查、不丢草稿
    if (NS.core.hasUnsaved()) { NS.draft.askSwitch(mode, tab); return; }
    if (typeof tab === 'string') NS.core.replaceQueryParam('tab', tab);
    NS.core.replaceQueryParam('mode', mode);
    ui.info = NS.core.parseLocation(location.search);
    resolve();
    paint('mode:' + mode);
  }
  function setTab(key) {
    if (!ui) return;
    NS.core.replaceQueryParam('tab', key);
    ui.info = NS.core.parseLocation(location.search);
    resolve();
    paint('tab:' + key);
  }
  function setStep(key) {
    if (!ui) return;
    NS.core.replaceQueryParam('step', key);
    ui.info = NS.core.parseLocation(location.search);
    resolve();
    paint('step:' + key);
  }

  // ---------------------------------------------------------------- 取数与启动
  /** 整页的「重试」（取数失败的错误块里的、能力没读到的提示行里的）：记下「是用户点的」再重新取数；首次加载与别的重新取数不走这里。 */
  function retryReload() {
    retryPending = true;
    focusNode(rootEl());   // 点了重试之后焦点放到加载期间保留的整页内容区（被点的按钮马上会被换掉，焦点不留在 body 上）
    reload();
  }
  /**
   * 点了整页「重试」、结果出来之后：播报一句结果，并（只有焦点还在加载期间保留的内容区或 body 上时）移动焦点。result：'ok'（读到了，焦点到页头标题）/ 'fail'（仍然没读到，焦点到新的「重试」按钮，播报带原因）/ 'missing'（读到了但没有这个模型，焦点到说明标题）。
   * 重绘把被点的按钮整个换掉了，焦点本来会落到页面上，所以焦点还留在原处时这里一定要放一次；用户在加载期间已经把焦点移到别的控件上，就不拉走它（播报照常）。
   * 结果处理完之后移除内容区根节点上为「加载期间留住焦点」临时加的 tabindex：留着的话，之后用鼠标点内容区空白处焦点会落到根节点上（而不是页面），
   * 页签内的「重试」据此判断「焦点已被移走」就不会把焦点放到新的「重试」按钮上。
   */
  function afterRetry(result, reason) {
    const root = rootEl();
    if (!root) return;
    const a = document.activeElement;
    const atRest = !a || a === document.body || a === root;
    if (result === 'fail') {
      announce('仍然没能读取：' + reason);
      const again = root.querySelector('[data-mp="retry"], [data-mp="perm-retry"]');
      if (atRest && again) again.focus();
    } else if (result === 'missing') {
      announce('没有找到这个模型');
      if (atRest) focusNode(root.querySelector('[data-mp="placeholder"] h3'));
    } else {
      announce('已重新读取');
      if (atRest) focusNode(root.querySelector('[data-mp="title"]'));
    }
    root.removeAttribute('tabindex');
  }
  async function reload() {
    const root = rootEl();
    const core = NS.core;
    const wasRetry = retryPending;   // 在 clearState 之前取走（清理函数会清空播报区，结果出来之后再写）
    retryPending = false;
    NS.clearState();
    renderLoading(root);
    const info = core.parseLocation(location.search);
    if (info.idState === 'new') { renderNew(root); return; }
    if (info.idState === 'invalid') { renderMissing(root); return; }
    let startGen = null;
    try {
      const pending = core.fetchPage(info.id);
      startGen = core.currentGen();   // 同步地记下本次取数的代次（fetchPage 的第一句就是代次加 1），供 catch 分支用
      const res = await pending;
      // 第二道代次比对（core 在返回前还有一道）：拿到结果之后、做任何渲染或清理之前再核对一次，
      // 因为 fetchPage 返回之后到这里恢复之前，别的回调可能已发起新一轮取数；旧结果（尤其是 404 的 renderMissing 会再清理一次）不能再应用
      if (res.stale || res.status === 'unauthorized' || res.gen !== core.currentGen()) return;
      if (res.status === 'notfound') { renderMissing(root); if (wasRetry) afterRetry('missing'); return; }
      if (res.status === 'error') {
        const reason = '请稍后重试；问题持续出现时请联系管理员。';
        renderError(root, reason);
        if (wasRetry) afterRetry('fail', reason);
        return;
      }
      ui = { info, model: res.model, abilities: res.abilities, permFailed: res.permFailed, pageState: res.pageState || null, view: null };
      resolve();
      if (ui.view.rewriteMode) {
        core.replaceQueryParam('mode', ui.view.rewriteMode);
        ui.info = core.parseLocation(location.search);
      }
      paint('');
      if (wasRetry) { if (ui.permFailed) afterRetry('fail', '没能读取你的权限，当前按只读显示'); else afterRetry('ok'); }
    } catch (e) {
      if (startGen !== null && core.currentGen() !== startGen) return;   // 这次取数已被新一轮取代：不画错误块
      console.error('[model-page] 渲染失败', e);
      renderError(root, '页面渲染出错，请重试。');
      if (wasRetry) afterRetry('fail', '页面渲染出错，请重试。');
    }
  }
  async function start() {
    const root = rootEl();
    if (!root) return;
    const missing = findMissingDeps();
    if (missing.length) { renderBroken(root, missing); return; }
    liveRegion();   // 播报区在页面一开始就建好（读屏软件要先看到这个区域，之后往里写的文字才会被读出来）
    const authed = await checkAuth();
    if (!authed) return;
    if (typeof adjustNavbarForRole === 'function') adjustNavbarForRole();
    await reload();
  }

  /** 整页按当前状态重画（草稿放弃修改、编辑信息成功之后用；不重新取数）。没有页面状态时什么都不做。 */
  function repaint(focus) { if (ui) paint(focus || ''); }

  NS.shell = Object.freeze({ start, reload, announce, repaint, setMode, setStep });   // setStep：第 5 步「去处理」与保存前拦截切步骤用（#121 C3f-1）
  // 核心脚本没加载到时 registerCleanup 不存在：这里不抛错，由启动时的依赖检查在页内说明缺哪个文件
  if (typeof NS.registerCleanup === 'function') NS.registerCleanup(() => { ui = null; clearAnnounce(); endSplitDrag(); zoomed = false; });
  document.addEventListener('DOMContentLoaded', () => {
    start().catch((e) => { console.error('[model-page] 启动失败', e); });
  });
})();

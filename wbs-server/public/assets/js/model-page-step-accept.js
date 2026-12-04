// ==================== 模型页：开发视角第 6 步「验收上线」（#121 C3f-2b）====================
// 新模型页（Model_Workbench.html）的脚本，在 model-page-step-save.js 之后、model-page-new.js 之前加载；外壳在 view.step === 'accept' 时调 NS.stepAccept.mount（标准配置的第 6 步，ODS 开发视角的第 5 步，同一个模块；能否上线的判定全部由服务端 page-state 给出；验收回包 / 验收记录按形状分两条路：有 structure、data 两个数组 = DWD / DIM（不看页面类型，在前面）；有 details 对象 = ODS，#121 C4f-2，且只对 ODS 页面走——「是不是 ODS」取外壳传进来的 view.kind，与外壳分派同源，这里不另写分层规则，标准模型收到只有 details 的回包仍按「结果不明」处理）。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 stepAccept。
// 原则：页面不自己推算能否上线。数据来源只有两处——外壳传进来的 GET /api/models/:id（状态、config_rev、online_rev）与 GET /api/models/:id/page-state（package / online_gate / latest_acceptance，由 model-page-core.js 取数时一并放进页面状态）；
//   「有没有上线按钮」先看 online_gate.already_online，再看 online_gate.config_rev 是否与模型的 config_rev 一致，然后才看 can_online / need_ack；这里不复制任何一条门禁判断，不用 status / online_rev 推「已上线同版本」。
// 内容：
//   · 四张版本卡（配置版本 / 版本包 / 最近验收 / 已上线），每张卡下一句说明；
//   · 验收卡：针对版本包 vN，按钮「验收 vN」（已有本版本的验收记录时叫「重新验收」），POST /validate（体 { expected_config_rev: 页面上的配置版本 }，服务端版本已变就拒绝、不产生验收记录），回来后把结构与数据两组检查项逐条列出（ODS 的回包没有这两组，列 details 里各检查项，ModelPage.ods.odsResultRows），再重新取数；
//   · 上线卡：一行条件说明（照 online_gate 写，原因用 block_reason 原文）；需要确认提醒时出现勾选行并列出提醒条目；主按钮「上线 vN」（已下线时「重新上线 vN」），POST go-online（体 expected_config_rev、ack_warn；需要确认且已勾选时另带 ack_record_ids = 判定里的记录编号，服务端算出的记录集对不上就拒绝）；
//     上线卡标题右侧「下线…」（已上线时）：页内展开，原因必填、至多 200 个码点，POST go-offline；
//   · 底部「查看变更历史」链接：切到查看视角的变更历史页签。
//   主按钮唯一：整步同一时刻至多一个主按钮——没有本版本的通过验收时是验收，可以上线时是上线，已上线且没有待上线的新版本时没有。
//   能力：只有「编辑配置」时验收、上线、下线全部禁用（外壳另有一条说明）；草稿有未保存修改（用草稿脚本的 isDirty）时验收与上线禁用。
// 服务端拒绝（409 / 403 / 400 / 500 / 503）一律把服务端 error 原文显示在对应的卡里；409 与结果未知的 503（MC_TX_LOST）同时重新取数，让卡片回到服务端的最新判定；401 交 authFetch；回包晚到（代次或模型编号对不上）一律丢弃。
// 验收、上线、下线成功或被拒之后都经外壳的 reload 整页重新取数；需要跨过重新取数保留的东西（提示、最近一次验收回包、勾选、下线表单）放在本文件的模块变量里，按模型编号隔离。
// 草稿规则（HIGH）：第 6 步在草稿有未保存修改时绝不自己调整页重新取数（外壳的 reload 第一步就清掉页面状态，草稿随之无提示丢弃）：写请求完成时草稿脏（含在途期间用户去别的步骤改了字段）就不刷新，只在卡里写结果加一句说明，面板顶部常驻「状态可能不是最新的」；
//   验收、上线、下线按钮在草稿脏时都禁用；「重新加载」草稿脏时改成「放弃修改并重新加载」，走草稿脚本已有的 reloadDiscard（保存条版本冲突时用的同一个函数）。
// 规则：DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  const STEP_LABEL = '验收上线';
  const K = () => NS.stepFields.kit;
  const D = () => NS.draft;
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasVal = (v) => str(v).trim() !== '';
  const ver = (n) => (n === null || n === undefined || n === '' ? '版本未记录' : 'v' + n);
  const mid = (model) => encodeURIComponent(String(model.id));
  const OFFLINE_MAX = 200;
  const WAIT_TEXT = '验收会连接数仓检查，通常需要几秒到几十秒。';
  const NETWORK_TEXT = '网络出了问题，请求没有完成。可以重试。';
  const BAD_BODY_TEXT = '服务端的回包格式不对，请重新加载后再看当前状态。';
  const NO_STATE_TEXT = '没能读取这个模型的上线状态（page-state），验收与上线先不可用。';
  const SCOPE_TEXT = Object.freeze({ validate: '验收', online: '上线', offline: '下线' });
  const RESULT_TEXT = Object.freeze({ pass: '通过', warn: '提醒', fail: '未通过', skip: '跳过' });
  // ODS 验收结果（#121 C4f-2）：条目的状态文字与样式沿用上面三种（通过 / 未通过 / 提醒），另加中性的「跳过」「信息」；missing（审计字段不存在）与 error（源表对比查询出错）按提醒样式。样式类只用已有的 pass / fail / warn / skip，不新造颜色
  const ODS_LABEL = Object.freeze({ pass: '通过', fail: '未通过', warn: '提醒', missing: '提醒', error: '提醒', skip: '跳过', info: '信息' });
  const ODS_CLASS = Object.freeze({ pass: 'pass', fail: 'fail', warn: 'warn', missing: 'warn', error: 'warn', skip: 'skip', info: 'skip' });
  const ODS_WARN_STATUS = Object.freeze(['warn', 'missing', 'error']);   // 上线前提醒条目：ODS 记录里这三种状态的条目（与上面按提醒样式显示的一致）
  const ODS_NEEDS = Object.freeze(['odsResultRows']);   // 本文件用到的 ModelPage.ods 导出名（外壳的依赖检查按这个清单核对）
  /** details → 条目清单；ModelPage.ods 或它的 odsResultRows 缺失（页面脚本没加载完整）时返回 null，调用方当结果读不出来。 */
  const odsRows = (details) => (NS.ods && typeof NS.ods.odsResultRows === 'function' ? NS.ods.odsResultRows(details) : null);
  /** 这个页面是 ODS 的开发视角：与外壳分派第 6 步（标准配置与 ODS 共用本模块）用的是同一个来源——外壳传进来的 view.kind（NS.core.resolveView → classify 的结果），外壳按 view.kind === 'ods' 决定走 ODS 的步骤表；这里不另写分层判断，没有 view 当作不是 ODS。 */
  const isOdsPage = (args) => !!args && isObj(args.view) && args.view.kind === 'ods';

  // ---------------------------------------------------------------- 跨重新取数保留的界面状态（按模型编号隔离）
  // ackKey：勾选「我已看过这条提醒」时它确认的那几条验收记录（记录编号排序后拼成的文字）；画面上的勾选 = 已勾且与当前判定用到的记录集相同（服务端只收一个布尔值，确认的是哪几条只能靠页面守住）。
  // held：上一次写请求完成时因为草稿有未保存修改而没有刷新页面的那一代（NS.core.currentGen()）；那一代之内面板顶部常驻「状态可能不是最新的」，页面重新取数（代次变了）之后自然消失。
  const fresh = (modelId) => ({ modelId, notice: null, running: null, lastValidate: null, ackKey: '', held: 0, offlineOpen: false, offlineReason: '', warns: new Map() });
  let UI = fresh(null);
  function uiOf(modelId) { if (UI.modelId !== modelId) UI = fresh(modelId); return UI; }
  /** 在途的请求：只有发起时的代次仍是当前代次才算数（重新取数 / 清理之后这条在途请求的回包会被丢弃，界面不能因此一直停在「执行中」）。 */
  const isRunning = (u) => !!u.running && u.running.gen === NS.core.currentGen();
  const alive = (gen, modelId) => NS.core.currentGen() === gen && !!NS.state && !!NS.state.model && NS.state.model.id === modelId;

  // ---------------------------------------------------------------- 请求
  /** 发请求并分类结果：{ unauthorized } / { ok, status, json, bad } / { networkError }。 */
  async function send(method, url, bodyObj) {
    try {
      const init = bodyObj === undefined ? { method } : { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(bodyObj) };
      const res = await authFetch(url, init);
      if (res === null) return { unauthorized: true };
      let json = null, bad = false;
      try { json = await res.json(); } catch (e) { bad = true; }
      return { ok: res.ok, status: res.status, json, bad };
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  const errText = (res, fallback) => (isObj(res.json) && typeof res.json.error === 'string' && res.json.error.trim() ? res.json.error : fallback + '（' + (res.status || '无响应') + '）');
  const codeOf = (res) => (isObj(res.json) && typeof res.json.code === 'string' ? res.json.code : '');
  /** 整页重新取数（外壳的 reload）；计入草稿脚本的「在跑的回调处理」，whenSettled 会等它落定。 */
  function reloadPage() {
    if (!NS.shell || typeof NS.shell.reload !== 'function') return Promise.resolve();
    return NS.shell.reload();
  }
  const tracked = (promise) => { const p = D() && typeof D().track === 'function' ? D().track(promise) : promise; p.catch(() => {}); return p; };

  // ---------------------------------------------------------------- 读 page-state（只做取值，不做判断）
  function readState(pageState) {
    if (!isObj(pageState) || !isObj(pageState.online_gate)) return null;
    return { gate: pageState.online_gate, pkg: isObj(pageState.package) ? pageState.package : null, latest: isObj(pageState.latest_acceptance) ? pageState.latest_acceptance : null };
  }
  /** 判定对象里的验收记录编号（决定性记录与结构 / 数据两个阶段各自那条）；不用 latest_acceptance.record_id（它可能是另一个阶段或版本包建立之前的记录）。 */
  function recordIdsOf(acc) {
    if (!isObj(acc)) return [];
    const ids = [acc.decisiveRecordId];
    if (isObj(acc.stageDetail)) for (const s of [acc.stageDetail.structure, acc.stageDetail.data]) ids.push(isObj(s) ? s.id : null);
    return [...new Set(ids.filter((x) => Number.isSafeInteger(x) && x > 0))];
  }
  /**
   * 取这些记录里状态为提醒的检查项（GET /test-records/:recordId 的 details）。每条记录只取一次，结果放在 u.warns 里；取回之后就地重画。
   * 已知取舍：某条记录取失败（网络、404）之后，在同一个模型的这次页面生命周期里不再重试，条目区一直写「提醒内容未取到」，用户可以整页重新加载（重新取数不清这张表，换模型才清）；不挡勾选。
   */
  function loadWarns(args, ids) {
    const { model } = args, u = uiOf(model.id), gen = NS.core.currentGen(), odsPage = isOdsPage(args);
    for (const id of ids) {
      // 已完成（成功或失败）的条目照旧复用；「正在读」的条目带发起时的代次，旧代次留下的要重新发请求（旧回包只清理它自己创建的那个条目）
      const cur = u.warns.get(id);
      if (cur && (cur.state !== 'loading' || cur.gen === gen)) continue;
      const mine = { state: 'loading', gen, items: [] };
      u.warns.set(id, mine);
      send('GET', '/api/models/' + mid(model) + '/test-records/' + encodeURIComponent(String(id))).then((res) => {
        const rec = { state: 'fail', items: [] };
        if (res.ok && isObj(res.json) && isObj(res.json.details)) {
          rec.state = 'ok';
          const dt = res.json.details;
          if (Array.isArray(dt.structure) || Array.isArray(dt.data)) {   // DWD / DIM 的记录：有结构 / 数据两个数组，取法不变
            for (const g of ['structure', 'data']) for (const it of Array.isArray(dt[g]) ? dt[g] : []) if (isObj(it) && it.status === 'warn') rec.items.push({ name: str(it.name), detail: str(it.detail) });
          } else if (odsPage) {   // ODS 的记录（只对 ODS 页面取，isOdsPage；标准模型两个数组都没有时取 0 条，与认识 ODS 之前相同）：details 是各检查项的对象（防御：服务端真实产生的 ODS 总体结论只有通过 / 未通过，走不到要确认提醒；万一以后有，确认行下面列得出每一条）
            for (const r of odsRows(dt) || []) if (ODS_WARN_STATUS.includes(r.status)) rec.items.push({ name: str(r.name), detail: str(r.text) });
          }
        }
        if (!alive(gen, model.id)) { if (u.warns.get(id) === mine) u.warns.delete(id); return; }
        if (u.warns.get(id) !== mine) return;
        u.warns.set(id, rec);
        redraw();
      });
    }
  }
  const warnItems = (u, ids) => {
    const out = []; let loading = false, failed = false;
    for (const id of ids) { const r = u.warns.get(id); if (!r || r.state === 'loading') loading = true; else if (r.state === 'fail') failed = true; else out.push(...r.items); }
    return { items: out, loading, failed, count: loading || failed ? null : out.length };
  };

  // ---------------------------------------------------------------- 文字
  function acceptStatus(args, st, wc) {
    const { model } = args, gate = st.gate, a = isObj(gate.acceptance) ? gate.acceptance : null;
    if (gate.block_code === 'ACCEPTANCE_BEFORE_PACKAGE') return '通过（迁移前的记录）· 上线前需重新验收一次';
    const s = a ? a.state : null;
    if (s === 'stale') return '需复验：配置版本已到 ' + ver(model.config_rev);
    if (s === 'fail') return '未通过';
    if (s === 'pass') return '通过';
    if (s === 'warn') return '通过，有' + (wc !== null ? wc + ' 条' : '') + '提醒';
    if (s === 'partial') return '未完成：' + (hasVal(a.reason) ? a.reason : '缺少一个阶段的验收');
    if (s === 'none' || !a) return '未验收';
    return hasVal(a.reason) ? a.reason : '—';
  }
  function pkgNote(pkg) {
    const o = str(pkg.origin);
    if (o === 'migration_generated') return '迁移时按配置生成并打包';
    if (o.startsWith('migration') || o === 'legacy_task') return '迁移时按原脚本文件打包';
    if (o === 'backfill') return '平台补建的版本包';
    return '最近一次保存的配置和脚本';
  }
  /** 变更追踪开着（明细表）时「上线后」那句里要写伴生表同步上线；读不出配置就不写。 */
  function trackText(model) {
    try {
      const cfg = D().configFor(model);
      const ct = cfg && cfg.dwdConfig && cfg.dwdConfig.changeTracking;
      if (!isObj(ct) || !ct.enabled) return '';
      const cn = NS.stepRules && typeof NS.stepRules.companionName === 'function' ? NS.stepRules.companionName(model.table_name, ct) : null;
      return cn && !cn.bad ? ' 变更追踪伴生表 ' + cn.name + ' 同步上线。' : ' 变更追踪伴生表同步上线。';
    } catch (e) { return ''; }
  }
  function isDirty() { try { return !!(D() && D().isDirty()); } catch (e) { return false; } }
  function isDraftBusy() { try { return !!(D() && D().isBusy()); } catch (e) { return false; } }

  // ---------------------------------------------------------------- 动作
  /** held：上一次写请求完成时因为草稿脏而没有刷新的那一代还没过去——页面上的状态可能是旧的，三个写入口一律不可用，直到刷新成功（代次变了）。 */
  const heldNow = (u) => !!u.held && u.held === NS.core.currentGen();
  const canAct = (args, u) => !!args.abilities.operate && !isDirty() && !isDraftBusy() && !isRunning(u) && !heldNow(u);
  const HOLD_TEXT = '页面上有未保存的修改，所以没有自动刷新。';
  const HOLD_GUIDE = '处理之后点上方提示里的「重新加载」。';   // 只在 held 还在时才跟在提示后面（刷新成功之后代次变了，不再带这句指引）
  const CHANGED_TEXT = '状态已经变化，没有提交。';
  const NOCHECK_TEXT = '没能确认当前状态，没有提交。可以重试。';
  const DIRTY_TEXT = '页面上有了未保存的修改，没有提交。';
  /** 结果不明时的提示按当下的状态写：草稿干净就会整页重新取数核对；草稿脏时不会核对（不重新取数），只写没收到。 */
  const unknownText = () => (isDirty() ? '请求的结果没有收到。' : '请求的结果没有收到，正在核对当前状态。');
  /** 请求到没到服务端不确定：网络错误、成功状态码但回包不对、5xx 且回包不是 JSON（网关的 502 / 504 之类）；服务端自己返回的带 error 的 5xx（JSON）不算。 */
  const resultUnknown = (res, needObj) => !!res.networkError || (res.ok && (needObj ? !isObj(res.json) : false)) || (!res.ok && res.status >= 500 && !!res.bad);
  const cfgInt = (model) => Number.isSafeInteger(model.config_rev);   // 两边都是空时 null === null 不该放行
  const pkgIdOf = (st) => (st.pkg && st.pkg.id !== undefined ? st.pkg.id : null);
  /**
   * 提交前回读：三个写动作（验收、上线、下线）发请求之前，单独取一次 GET /page-state（只取这一个接口，不走整页重新取数），与页面当前显示所依据的那份比对：
   *   配置版本（online_gate.config_rev 要等于页面上模型的 config_rev，也要等于页面依据的那份）、版本包编号；上线再加 can_online / need_ack / already_online 与（需要确认时）判定用到的记录集。
   * 返回 'ok' / 'changed' / 'fail'（回读本身失败）/ 'dead'（回包晚到，已丢弃）/ 'auth'。
   * 回读之后、写请求到达服务端之前仍有一小段时间窗，页面消不掉：这段时间由服务端的前置条件兜住——验收请求带 expected_config_rev（版本变了服务端回 CONFIG_REV_STALE，不产生验收记录），上线请求在需要确认时带 ack_record_ids（记录集对不上服务端回 MC_ACK_RECORDS_MISMATCH，不上线）；被拒之后的显示走 afterWrite / runValidate 的通用路径。
   * 兜住的只有验收与上线两条。下线没有对应的前置条件（服务端只核版本号与「当前是已上线」）：回读之后「已上线同版本」由假变真（别人刚把页面上这一版上线）时服务端不拦，这段时间窗仍在（已登记）；不需要确认的上线也只靠版本号。
   */
  async function recheck(args, st, scope) {
    const { model } = args, gen = NS.core.currentGen();
    const res = await send('GET', '/api/models/' + mid(model) + '/page-state');
    if (!alive(gen, model.id)) return 'dead';
    if (res.unauthorized) return 'auth';
    if (!res.ok || !isObj(res.json) || res.json.id !== model.id) return 'fail';
    const now = readState(res.json);
    if (!now) return 'fail';
    // already_online 三个动作都比：页面显示配置 v2 / 已上线 v1、展开了下线表单，这期间别人把 v2 上线——配置版本与版本包编号都没变，只有这个标志由假变真（别把刚上线的 v2 下线）
    let same = now.gate.config_rev === model.config_rev && now.gate.config_rev === st.gate.config_rev && pkgIdOf(now) === pkgIdOf(st) && now.gate.already_online === st.gate.already_online;
    if (same && scope === 'online') {
      // 页面依据的那份需要确认时，新回包也必须给得出有效的记录编号（先过 ackRecordsOk，再比记录集；不能只比过滤之后的集合）
      same = now.gate.can_online === st.gate.can_online && now.gate.need_ack === st.gate.need_ack
        && (st.gate.need_ack !== true || (ackRecordsOk(now.gate) && ackKeyOf(now.gate) === ackKeyOf(st.gate)));
    }
    return same ? 'ok' : 'changed';
  }
  /**
   * 提交前回读的结果统一处理；返回 true 表示可以发写请求。回读是异步的，放行之后发写请求之前同步再核一次：
   * 代次与模型仍有效、在途标记仍是自己的（token）、草稿没有未保存修改、草稿不忙；不满足就不发，清掉自己的在途标记（代次或模型已变则什么都不写）。
   */
  async function gateWrite(args, st, scope, u, gen, token) {
    const chk = await recheck(args, st, scope);
    if (chk === 'dead') return false;
    if (!alive(gen, args.model.id)) return false;
    if (chk === 'ok') {
      if (u.running !== token) return false;
      if (isDirty() || isDraftBusy()) { u.running = null; u.notice = { scope, kind: 'err', text: DIRTY_TEXT }; redraw(); return false; }
      return true;
    }
    if (u.running !== token) return false;
    u.running = null;
    if (chk === 'auth') u.notice = { scope, kind: 'err', text: '登录已失效，请重新登录。' };
    else if (chk === 'fail') u.notice = { scope, kind: 'err', text: NOCHECK_TEXT };
    else { u.ackKey = ''; u.notice = { scope, kind: 'err', text: CHANGED_TEXT }; }
    if (chk === 'changed') await settleView(u, scope); else redraw();
    return false;
  }
  /**
   * 写请求（验收、上线、下线）完成之后的统一收尾——第 6 步在草稿有未保存修改时绝不自己调整页重新取数（外壳的 reload 第一步就清掉页面状态，草稿随之无提示丢弃）：
   * 草稿干净 → 整页重新取数；草稿有未保存修改（含请求在途期间用户去别的步骤改了字段）→ 不重新取数，给对应的卡里的提示补一句说明，面板顶部常驻「状态可能不是最新的」直到下次重新取数。
   */
  async function settleView(u, scope, doneText) {
    if (!isDirty()) { u.held = 0; await reloadPage(); return; }
    u.held = NS.core.currentGen();
    if (u.notice && u.notice.scope === scope) u.notice = Object.assign({}, u.notice, { text: u.notice.text + ' ' + HOLD_TEXT, heldGen: u.held });
    else u.notice = { scope, kind: 'ok', text: (doneText || SCOPE_TEXT[scope] + '已完成。') + HOLD_TEXT, heldGen: u.held };
    redraw();
  }
  async function runValidate(args) {
    const { model } = args, u = uiOf(model.id);
    if (!canAct(args, u) || !cfgInt(model)) return;
    const st0 = readState(args.pageState);
    if (!st0 || !st0.pkg || st0.pkg.valid !== true || st0.gate.config_rev !== model.config_rev) return;   // 验收入口要求版本包有效（服务端 acceptance-entry.js 也拒），页面不发这个必被拒的请求；版本号不一致时验的可能不是页面上写的那一版
    const gen = NS.core.currentGen();
    const token = { kind: 'validate', gen };
    u.running = token; u.notice = null;
    redraw();
    if (!(await gateWrite(args, st0, 'validate', u, gen, token))) return;
    const res = await send('POST', '/api/models/' + mid(model) + '/validate', { expected_config_rev: model.config_rev });
    if (!alive(gen, model.id)) return;   // 回包晚到：页面已重新取数 / 清理 / 换了模型，丢弃（先判活，再动界面状态）
    u.running = null;
    if (res.unauthorized) { u.notice = { scope: 'validate', kind: 'err', text: '登录已失效，请重新登录。' }; redraw(); return; }
    const b = res.json;
    if (res.ok && isObj(b) && Array.isArray(b.structure) && Array.isArray(b.data)) {
      // 已知取舍：「本次验收结果」只在回包里的记录就是页面重新取数之后的「最近一条」时才列出（见 mount）；不是（例如另一个人刚验收过）就不列
      u.lastValidate = { modelId: model.id, record_id: Number.isSafeInteger(b.record_id) ? b.record_id : null, overall: str(b.overall_result), structure: b.structure, data: b.data };
      u.notice = null; u.ackKey = '';   // 新的验收结果出来了，之前勾的「已看过提醒」不再算数
      await settleView(u, 'validate', '验收已完成：' + (RESULT_TEXT[str(b.overall_result)] || str(b.overall_result)) + '。');
      return;
    }
    // ODS 的回包：{ record_id, overall_result, total_rows, details: {…} }，没有 structure / data 两个数组（有一个数组而另一个不是的回包仍按下面的「结果不明」处理）；record_id 的要求与上面一致
    // 只对 ODS 页面走（isOdsPage）：标准模型（DWD / DIM）收到只有 details 的回包不当成功，落到下面的「结果不明」，与认识 ODS 之前的走向相同
    if (isOdsPage(args) && res.ok && isObj(b) && isObj(b.details) && !Array.isArray(b.structure) && !Array.isArray(b.data)) {
      u.lastValidate = { modelId: model.id, record_id: Number.isSafeInteger(b.record_id) ? b.record_id : null, overall: str(b.overall_result), ods: { details: b.details, total_rows: Number.isFinite(b.total_rows) ? b.total_rows : null } };
      u.notice = null; u.ackKey = '';
      await settleView(u, 'validate', '验收已完成：' + (RESULT_TEXT[str(b.overall_result)] || str(b.overall_result)) + '。');
      return;
    }
    // 结果不明（网络错误、成功状态码但回包不对）：服务端可能已经写成了，不让用户直接重试，先核对当前状态
    if (resultUnknown(res, false) || res.ok) { u.notice = { scope: 'validate', kind: 'err', text: unknownText() }; await settleView(u, 'validate'); return; }
    u.notice = { scope: 'validate', kind: 'err', text: errText(res, '验收请求失败'), code: codeOf(res), stale: codeOf(res) === 'CONFIG_REV_STALE' };
    if (res.status === 409) await settleView(u, 'validate'); else redraw();
  }

  /** 上线与下线共用的收尾：错误显示服务端 error 原文；409 与结果未知的 503 同时重新取数（让卡片回到服务端的最新判定）。 */
  async function afterWrite(scope, model, res, gen, okText) {
    if (!alive(gen, model.id)) return;   // 先判活，再取界面状态：晚到的回包不许把模块里别的模型的界面状态换掉
    const u = uiOf(model.id);
    u.running = null;
    if (res.unauthorized) { u.notice = { scope, kind: 'err', text: '登录已失效，请重新登录。' }; redraw(); return; }
    // 结果不明（网络错误、成功状态码但回包不是对象）：服务端可能已经写成了，不让用户直接重试，先核对当前状态
    if (resultUnknown(res, true)) { u.ackKey = ''; u.notice = { scope, kind: 'err', text: unknownText() }; await settleView(u, scope); return; }
    if (res.ok && isObj(res.json)) {
      u.notice = { scope, kind: 'ok', text: typeof okText === 'function' ? okText(res.json) : okText };
      u.ackKey = '';
      if (scope === 'offline') { u.offlineOpen = false; u.offlineReason = ''; }
      await settleView(u, scope);
      return;
    }
    const code = codeOf(res);
    u.ackKey = '';   // 上线被拒之后判定可能已经换了记录：勾选作废
    u.notice = { scope, kind: 'err', text: res.ok ? BAD_BODY_TEXT : errText(res, SCOPE_TEXT[scope] + '失败'), code, stale: code === 'CONFIG_REV_STALE' };
    if (res.status === 409 || code === 'MC_TX_LOST') await settleView(u, scope); else redraw();
  }
  async function runOnline(args, st) {
    const { model } = args, u = uiOf(model.id);
    if (!canAct(args, u) || !cfgInt(model) || st.gate.config_rev !== model.config_rev) return;
    if (st.gate.need_ack === true && !ackRecordsOk(st.gate)) return;
    const gen = NS.core.currentGen();
    const token = { kind: 'online', gen };
    u.running = token; u.notice = null;
    redraw();
    if (!(await gateWrite(args, st, 'online', u, gen, token))) return;
    const acked = !!(st.gate.need_ack && ackChecked(u, st.gate));
    const body = { expected_config_rev: model.config_rev, ack_warn: acked };
    if (acked) body.ack_record_ids = recordIdsOf(st.gate.package_acceptance);   // 带上用户确认时看到的那几条记录，服务端与自己当前算出的记录集比对
    const res = await send('POST', '/api/models/' + mid(model) + '/go-online', body);
    await afterWrite('online', model, res, gen, (j) => (j.already_online === true ? '已经是上线状态，没有变化。' : '已上线 ' + ver(j.online_rev) + '。'));
  }
  async function runOffline(args) {
    const { model } = args, u = uiOf(model.id);
    const reason = u.offlineReason.trim();
    const st0 = readState(args.pageState);
    if (!args.abilities.operate || !cfgInt(model) || !st0 || st0.gate.config_rev !== model.config_rev || isDirty() || isRunning(u) || isDraftBusy() || heldNow(u) || reason === '' || [...reason].length > OFFLINE_MAX) return;
    const gen = NS.core.currentGen();
    const token = { kind: 'offline', gen };
    u.running = token; u.notice = null;
    redraw();
    if (!(await gateWrite(args, st0, 'offline', u, gen, token))) return;
    const res = await send('POST', '/api/models/' + mid(model) + '/go-offline', { expected_config_rev: model.config_rev, reason });
    await afterWrite('offline', model, res, gen, '已下线。');
  }
  /** 先切视角、切成了再写页签：草稿有未保存修改时外壳先在页头询问（页签随询问存在草稿脚本的 switchAsk 里），用户选「继续编辑」就什么都不留；选「放弃修改并切到查看」才带着页签切。 */
  function goHistory() {
    if (!NS.shell || typeof NS.shell.setMode !== 'function') return;
    NS.shell.setMode('view', 'history');
  }
  /** 勾选是否还算数：已勾且勾选时记下的记录集与现在判定用到的相同。记录集为空（取不到有效的记录编号）时没有键，勾不上。 */
  const ackKeyOf = (gate) => recordIdsOf(gate.package_acceptance).sort((a, b) => a - b).join(',');
  const ackChecked = (u, gate) => u.ackKey !== '' && u.ackKey === ackKeyOf(gate);
  /** 需要确认时，判定用到的记录编号要能确定：至少一条有效编号，决定性记录若有值必须是有效编号；否则当作状态回包不完整。 */
  function ackRecordsOk(gate) {
    const a = gate.package_acceptance;
    if (!isObj(a) || recordIdsOf(a).length === 0) return false;
    return a.decisiveRecordId === null || a.decisiveRecordId === undefined || (Number.isSafeInteger(a.decisiveRecordId) && a.decisiveRecordId > 0);
  }
  /** 「重新加载」按钮：草稿干净 → 整页重新取数；草稿有未保存修改 → 不直接重新取数，走草稿脚本已有的「放弃修改并重新加载」（保存条版本冲突时用的同一个函数，它自己核对在途状态）。在途请求时禁用。 */
  function reloadButton(args, name) {
    const k = K(), u = uiOf(args.model.id), wasDirty = isDirty();
    const b = k.btn('mp-btn', wasDirty ? '放弃修改并重新加载' : '重新加载', () => {
      if (isRunning(u) || isDraftBusy()) return;   // 点击入口也核一次在途与草稿忙（不只靠禁用样式）
      const now = isDirty();
      if (now && !wasDirty) { redraw(); return; }   // 点之前草稿才变脏：不替用户放弃，先把按钮换成带说明的写法
      if (now) { if (D() && typeof D().reloadDiscard === 'function') D().reloadDiscard(); } else tracked(reloadPage());
    }, name);
    b.disabled = isRunning(u) || isDraftBusy();
    return b;
  }

  // ---------------------------------------------------------------- 绘制
  /** 只重画这一步的面板（界面状态在模块变量里）；焦点放回原来的控件。 */
  function redraw(focusKey) {
    const cur = document.querySelector('[data-mp="step-accept"]');
    const arg = cur && cur.__mpArgs;
    if (!cur || !arg || !cur.isConnected) return;
    const act = document.activeElement;
    const key = focusKey || (act && cur.contains(act) && act.getAttribute ? act.getAttribute('data-mp') : '');
    const next = mount(arg);
    cur.parentNode.replaceChild(next, cur);
    if (key) { const n = K().findMp(next, key); if (n && !n.disabled && typeof n.focus === 'function') n.focus(); }
  }

  function versionCard(label, value, note, name) {
    const k = K();
    const c = k.mark(k.el('div', 'mp-ac-card'), name);
    c.appendChild(k.el('div', 'mp-ac-lab', label));
    c.appendChild(k.mark(k.el('div', 'mp-ac-val', value), name + '-val'));
    c.appendChild(k.mark(k.el('div', 'mp-ac-note', note), name + '-note'));
    return c;
  }
  function noticeNode(u, scope, args) {
    const k = K();
    if (!u.notice || u.notice.scope !== scope) return null;
    const n = k.mark(k.el('div', 'mp-ac-notice mp-ac-notice-' + u.notice.kind), 'ac-notice:' + scope);
    n.setAttribute('role', u.notice.kind === 'err' ? 'alert' : 'status');
    n.appendChild(k.el('span', '', u.notice.text + (u.notice.heldGen && u.notice.heldGen === NS.core.currentGen() ? ' ' + HOLD_GUIDE : '')));
    if (u.notice.stale) n.appendChild(reloadButton(args, 'ac-reload'));
    return n;
  }
  function resultRows(group, title, items) {
    const k = K();
    const box = k.el('div', 'mp-ac-group');
    box.appendChild(k.el('div', 'mp-ac-gt', title));
    for (const it of items) {
      if (!isObj(it)) continue;
      const row = k.mark(k.el('div', 'mp-ac-item mp-ac-item-' + (RESULT_TEXT[it.status] ? it.status : 'skip')), 'ac-check');
      row.appendChild(k.el('span', 'mp-ac-ist', RESULT_TEXT[it.status] || str(it.status)));
      row.appendChild(k.el('span', 'mp-ac-inm', str(it.name)));
      if (hasVal(it.detail)) row.appendChild(k.el('span', 'mp-ac-idt', str(it.detail)));
      box.appendChild(row);
    }
    return box;
  }

  /**
   * ODS 的「本次验收结果」（#121 C4f-2）：一行结论 + 检查项清单（odsResultRows，每项：状态 / 名称 / 文字，有建议时下一行次要文字）。
   * 结论：通过写「验收通过 · 数据量 N 行」，条目里有提醒（状态 warn / missing / error，ODS_WARN_STATUS）而总体通过时后面加「（有 k 项提醒，不影响结论）」，k 数的就是清单里按提醒显示的那几项；未通过写「验收未通过」。所有文字 textContent。
   */
  function odsResultBlock(box, lv) {
    const k = K();
    const rows = odsRows(lv.ods.details);
    const pass = lv.overall === 'pass';
    let head = pass ? '验收通过' : (lv.overall === 'fail' ? '验收未通过' : '验收结果：' + (RESULT_TEXT[lv.overall] || lv.overall));   // 与提示条（验收已完成：…）同一套中文
    if (pass && lv.ods.total_rows !== null) head += ' · 数据量 ' + lv.ods.total_rows.toLocaleString('en-US') + ' 行';
    const warnN = rows ? rows.filter((r) => ODS_WARN_STATUS.includes(r.status)).length : 0;   // 清单里按「提醒」显示的三种状态（warn、missing、error），与上线前提醒条目的取法同一个常量，用户数出来的才对得上 k
    if (pass && warnN > 0) head += '（有 ' + warnN + ' 项提醒，不影响结论）';
    box.appendChild(k.mark(k.el('div', 'mp-ac-gt', '本次验收结果：' + head), 'ac-ods-head'));
    const list = k.mark(k.el('div', 'mp-ac-group'), 'ac-ods-rows');
    if (rows === null) list.appendChild(k.el('div', 'mp-ac-idt', '结果读不出来'));
    else if (!rows.length) list.appendChild(k.el('div', 'mp-ac-idt', '回包里没有检查项'));
    for (const r of rows || []) {
      const row = k.mark(k.el('div', 'mp-ac-item mp-ac-item-' + (ODS_CLASS[r.status] || 'skip')), 'ac-check');
      row.appendChild(k.el('span', 'mp-ac-ist', ODS_LABEL[r.status] || str(r.status)));
      row.appendChild(k.el('span', 'mp-ac-inm', str(r.name)));
      if (hasVal(r.text)) row.appendChild(k.mark(k.el('span', 'mp-ac-idt', str(r.text)), 'ac-check-text'));
      if (hasVal(r.suggestion)) row.appendChild(k.mark(k.el('span', 'mp-ac-idt', str(r.suggestion)), 'ac-check-sug'));
      list.appendChild(row);
    }
    box.appendChild(list);
  }

  function mount(args) {
    const k = K();
    const { model, abilities, pageState } = args;
    const el = k.el, mark = k.mark;
    const root = mark(el('div', 'mp-panel mp-ac'), 'step-accept');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', STEP_LABEL));
    const st = readState(pageState);
    if (!st) {
      root.appendChild(mark(el('p', 'mp-panel-text', NO_STATE_TEXT), 'ac-no-state'));
      root.appendChild(reloadButton(args, 'ac-reload'));
      return root;
    }
    const u = uiOf(model.id);
    const { gate, pkg, latest } = st;
    const held = heldNow(u);
    if (held) {
      const hb = mark(el('div', 'mp-callout mp-callout-need'), 'ac-held');
      hb.appendChild(mark(el('span', '', '下面的状态可能不是最新的，重新加载后再继续。'), 'ac-held-text'));
      hb.appendChild(reloadButton(args, 'ac-held-reload'));   // 草稿脏时它自己写「放弃修改并重新加载」；刷新成功（代次变了）之后这条提示与「先重新加载」的禁用一起消失
      root.appendChild(hb);
    }
    const canOperate = !!abilities.operate, dirty = isDirty(), busy = isRunning(u) || isDraftBusy();
    const pkgOk = !!pkg && pkg.valid === true;   // 服务端给的值（验收入口要求版本包有效），读它不算页面自己推算
    const cfgOk = Number.isSafeInteger(model.config_rev);   // 模型的配置版本读不出来：三个写按钮都不可用，只给刷新
    const revSame = cfgOk && gate.config_rev === model.config_rev;
    const alreadyOnline = gate.already_online === true;
    const canOnline = !alreadyOnline && revSame && gate.can_online === true;
    const needAck = canOnline && gate.need_ack === true;
    const ackBad = needAck && !ackRecordsOk(gate);   // 需要确认却确定不了确认的是哪几条记录：当作状态回包不完整
    const hasCurrentRecord = !!latest && latest.config_rev === model.config_rev;
    // 主按钮唯一：已上线（且没有待上线的新版本）没有；能上线是「上线」；其余在版本包有效时是「验收」（没有有效版本包就没有主按钮：验收入口会被服务端拒）
    const primary = alreadyOnline ? null : (canOnline ? 'online' : (revSame && pkgOk ? 'validate' : null));

    // 提醒条目（需要确认时列出判定用到的记录；不需要确认但最近验收是「有提醒」时只取个数）
    const ackIds = needAck ? recordIdsOf(gate.package_acceptance) : [];
    const cntIds = needAck ? ackIds : (isObj(gate.acceptance) && gate.acceptance.state === 'warn' ? recordIdsOf(gate.acceptance) : []);
    if (cntIds.length) loadWarns(args, cntIds);
    const wi = cntIds.length ? warnItems(u, cntIds) : { items: [], loading: false, failed: false, count: null };

    // ---- 四张版本卡
    const cards = mark(el('div', 'mp-ac-cards'), 'ac-cards');
    cards.appendChild(versionCard('配置版本', ver(model.config_rev), '保存、挂接实现对象、恢复都会加 1', 'ac-card-cfg'));
    if (!pkg) cards.appendChild(versionCard('版本包', '还没有版本包', '先保存一次配置，才会有版本包', 'ac-card-pkg'));
    else if (pkg.valid !== true) cards.appendChild(versionCard('版本包', '版本包已失效', '需要重新保存（' + ver(pkg.config_rev) + ' 的版本包与当前配置对不上）', 'ac-card-pkg'));
    else cards.appendChild(versionCard('版本包', ver(pkg.config_rev), pkgNote(pkg), 'ac-card-pkg'));
    const accStatus = acceptStatus(args, st, wi.count);
    cards.appendChild(versionCard('最近验收', latest ? ver(latest.config_rev) : '未验收', latest ? accStatus : (gate.acceptance && gate.acceptance.state === 'none' ? '还没有验收记录' : accStatus), 'ac-card-acc'));
    let onVal, onNote;
    if (model.status === 'ONLINE') {
      onVal = hasVal(model.online_rev) ? 'v' + model.online_rev : '版本未记录 · 迁移前已上线';
      onNote = hasVal(model.online_rev) && model.online_rev !== model.config_rev ? '继续生效，直到新版本验收通过并上线' : '继续生效';
    } else if (model.status === 'OFFLINE') {
      onVal = '已下线';
      onNote = hasVal(model.online_rev) ? '原上线版本 v' + model.online_rev : '原上线版本未记录';
    } else { onVal = '尚未上线'; onNote = '上线之后这里显示上线的版本'; }
    cards.appendChild(versionCard('已上线', onVal, onNote, 'ac-card-on'));
    root.appendChild(cards);

    const reasonText = !canOperate ? '没有验收上线的权限' : (held ? '先重新加载，再继续' : (dirty ? '有未保存的修改，先保存' : (isRunning(u) ? '处理中…' : (!revSame ? '配置版本对不上，先重新加载' : ''))));

    // ---- 验收卡
    const accCard = el('div', 'mp-gr-sec mp-ac-sec');
    const ah = el('div', 'mp-ac-head');
    ah.appendChild(el('h4', 'mp-gr-h', '验收'));
    ah.appendChild(mark(el('span', 'mp-ac-sub', pkg ? '针对版本包 ' + ver(pkg.config_rev) : '还没有版本包'), 'ac-acc-sub'));
    accCard.appendChild(ah);
    const vRow = el('div', 'mp-ac-row');
    const vBtn = k.btn(primary === 'validate' ? 'mp-btn mp-btn-pri' : 'mp-btn', (hasCurrentRecord ? '重新验收' : '验收 ' + ver(model.config_rev)), () => { tracked(runValidate(args)); }, 'ac-validate');
    vBtn.disabled = !canOperate || held || dirty || busy || !pkgOk || !revSame;
    vRow.appendChild(vBtn);
    const runKind = isRunning(u) ? u.running.kind : '';
    const vHint = runKind === 'validate' ? WAIT_TEXT : (runKind ? '处理中…' : (reasonText ? reasonText : (!pkgOk ? '先保存配置，生成有效的版本包' : WAIT_TEXT)));
    vRow.appendChild(mark(el('span', 'mp-ac-hint', vHint), 'ac-validate-hint'));
    accCard.appendChild(vRow);
    const vn = noticeNode(u, 'validate', args);
    if (vn) accCard.appendChild(vn);
    if (u.lastValidate && u.lastValidate.modelId === model.id && latest && latest.record_id === u.lastValidate.record_id && u.lastValidate.record_id !== null) {
      const res = mark(el('div', 'mp-ac-result'), 'ac-result');
      if (u.lastValidate.ods) odsResultBlock(res, u.lastValidate);   // ODS 的回包（lastValidate 带 ods）：画检查项清单；DWD / DIM 没有这个字段，仍走下面三行
      else {
        res.appendChild(el('div', 'mp-ac-gt', '本次验收结果：' + (RESULT_TEXT[u.lastValidate.overall] || u.lastValidate.overall)));
        res.appendChild(resultRows('structure', '结构检查', u.lastValidate.structure));
        res.appendChild(resultRows('data', '数据检查', u.lastValidate.data));
      }
      accCard.appendChild(res);
    }
    root.appendChild(accCard);

    // ---- 上线卡
    const onCard = el('div', 'mp-gr-sec mp-ac-sec');
    const oh = el('div', 'mp-ac-head');
    oh.appendChild(el('h4', 'mp-gr-h', '上线'));
    if (model.status === 'ONLINE') {
      const off = k.btn('mp-btn', '下线…', () => { u.offlineOpen = !u.offlineOpen; redraw(u.offlineOpen ? 'ac-offline-reason' : 'ac-offline'); }, 'ac-offline');
      off.disabled = !canOperate || held || !revSame || dirty || isRunning(u) || isDraftBusy();
      oh.appendChild(off);
      if (canOperate && (held || dirty)) oh.appendChild(mark(el('span', 'mp-ac-hint', held ? '先重新加载，再继续' : '有未保存的修改，先保存'), 'ac-offline-why'));
    }
    onCard.appendChild(oh);
    let gateText;
    if (!revSame) gateText = '配置版本已变化：这次判定针对 ' + ver(gate.config_rev) + '，当前是 ' + ver(model.config_rev) + '。';
    else if (alreadyOnline) gateText = ver(model.online_rev) + ' 已上线，没有待上线的新版本。';
    else if (gate.can_online === true) gateText = '上线条件已满足：' + ver(model.config_rev) + ' 验收通过' + (needAck ? '，有' + (wi.count !== null ? wi.count + ' 条' : '') + '提醒' : '') + '。';
    else gateText = '上线条件未满足：' + (hasVal(gate.block_reason) ? gate.block_reason : '服务端没有给出原因');
    if (revSame && !alreadyOnline && model.status === 'ONLINE' && model.online_rev === model.config_rev) gateText += ' 主表已显示为已上线 ' + ver(model.online_rev) + '，但上线判定没有认定「已上线同版本」（例如版本包已失效，或变更追踪伴生表还没同步上线）。';
    onCard.appendChild(mark(el('div', 'mp-ac-gate', gateText), 'ac-gate'));
    if (!revSame) onCard.appendChild(reloadButton(args, 'ac-reload-gate'));
    if (needAck) {
      const ack = mark(el('label', 'mp-ac-ack'), 'ac-ack');
      const cb = k.mark(document.createElement('input'), 'ac-ack-box');
      cb.type = 'checkbox'; cb.checked = ackChecked(u, gate); cb.disabled = !canOperate || held || busy || ackBad;
      cb.addEventListener('change', () => { u.ackKey = cb.checked ? ackKeyOf(gate) : ''; redraw('ac-ack-box'); });   // 记下勾选时确认的记录集：判定换了记录就不再算勾着
      ack.appendChild(cb);
      ack.appendChild(el('span', '', '我已看过这条提醒，仍然上线 ' + ver(model.config_rev) + '。'));
      onCard.appendChild(ack);
      const ul = mark(el('ul', 'mp-ac-warns'), 'ac-warns');
      if (wi.loading) ul.appendChild(el('li', '', '正在读取提醒内容…'));
      else if (wi.failed || !wi.items.length) ul.appendChild(el('li', '', '提醒内容未取到'));
      else for (const w of wi.items) ul.appendChild(mark(el('li', '', w.name + (hasVal(w.detail) ? '：' + w.detail : '')), 'ac-warn'));
      onCard.appendChild(ul);
      if (ackBad) {
        onCard.appendChild(mark(el('div', 'mp-ac-hint', '没能确定这次提醒对应的验收记录，请重新加载'), 'ac-ack-bad'));
        onCard.appendChild(reloadButton(args, 'ac-reload-ack'));
      }
    }
    if (!alreadyOnline && revSame) {
      const oRow = el('div', 'mp-ac-row');
      const label = (model.status === 'OFFLINE' ? '重新上线 ' : '上线 ') + ver(model.config_rev);
      const oBtn = k.btn(primary === 'online' ? 'mp-btn mp-btn-pri' : 'mp-btn', label, () => { tracked(runOnline(args, st)); }, 'ac-online');
      const why = !canOperate ? '没有验收上线的权限' : (held ? '先重新加载，再继续' : (dirty ? '有未保存的修改，先保存' : (isRunning(u) ? '处理中…' : (gate.can_online !== true ? (hasVal(gate.block_reason) ? gate.block_reason : '上线条件未满足') : (ackBad ? '没能确定这次提醒对应的验收记录，请重新加载' : (needAck && !ackChecked(u, gate) ? '先勾选「我已看过这条提醒」' : ''))))));
      oBtn.disabled = why !== '' || busy;
      oRow.appendChild(oBtn);
      if (why !== '') oRow.appendChild(mark(el('span', 'mp-ac-hint', why), 'ac-online-why'));
      onCard.appendChild(oRow);
      onCard.appendChild(mark(el('div', 'mp-ac-hint', '上线后状态变为「已上线 ' + ver(model.config_rev) + '」。' + trackText(model)), 'ac-online-after'));
    }
    const on = noticeNode(u, 'online', args);
    if (on) onCard.appendChild(on);
    // 下线展开区
    if (model.status === 'ONLINE' && u.offlineOpen) {
      const box = mark(el('div', 'mp-ac-offbox'), 'ac-offline-box');
      box.appendChild(el('div', 'mp-ac-gt', '下线这张表'));
      box.appendChild(mark(el('div', 'mp-callout', '下线后状态变为「已下线」，伴生表同步下线。平台不会删除数仓里的表和数据。重新上线需要再走一次上线。'), 'ac-offline-note'));
      box.appendChild(el('label', 'mp-ac-lab', '下线原因（必填）'));
      const ta = k.mark(document.createElement('textarea'), 'ac-offline-reason');
      ta.className = 'mp-ac-ta'; ta.rows = 3; ta.value = u.offlineReason; ta.disabled = !canOperate || isRunning(u);
      if (canOperate && dirty) box.appendChild(mark(el('div', 'mp-ac-hint', '有未保存的修改，先保存'), 'ac-offline-box-why'));
      ta.setAttribute('aria-label', '下线原因（必填）');
      box.appendChild(ta);
      const count = mark(el('div', 'mp-ac-count'), 'ac-offline-count');
      box.appendChild(count);
      const bRow = el('div', 'mp-ac-row');
      const cancel = k.btn('mp-btn', '取消', () => { u.offlineOpen = false; u.offlineReason = ''; redraw('ac-offline'); }, 'ac-offline-cancel');
      cancel.disabled = isRunning(u);
      const ok = k.btn('mp-btn mp-btn-danger', '确认下线', () => { tracked(runOffline(args)); }, 'ac-offline-ok');
      const paint = () => {
        const n = [...u.offlineReason.trim()].length;
        count.textContent = n + ' / ' + OFFLINE_MAX;
        count.classList.toggle('mp-ac-over', n > OFFLINE_MAX);
        ok.disabled = !canOperate || held || !revSame || dirty || busy || n === 0 || n > OFFLINE_MAX;
      };
      ta.addEventListener('input', () => { u.offlineReason = ta.value; paint(); });
      paint();
      bRow.appendChild(cancel); bRow.appendChild(ok);
      box.appendChild(bRow);
      const offn = noticeNode(u, 'offline', args);
      if (offn) box.appendChild(offn);
      onCard.appendChild(box);
    } else {
      const offn = noticeNode(u, 'offline', args);
      if (offn) onCard.appendChild(offn);
    }
    root.appendChild(onCard);

    // ---- 底部
    const foot = el('div', 'mp-ac-foot');
    foot.appendChild(k.btn('mp-link', '查看变更历史', goHistory, 'ac-history'));
    root.appendChild(foot);
    return root;
  }

  NS.stepAccept = Object.freeze({ mount, ODS_NEEDS });
})();

// ==================== 模型页：查看视角「完整 SQL」页签（语句来源 / 子切换 / 高亮 / 来源色条 / 复制）====================
// #121 C3b-2：新模型页（Model_Workbench.html）的第三个脚本，在 model-page-core.js 之后、model-page-shell.js 之前加载。
// 写法：UMD。浏览器里只往 window.ModelPage.sql 上挂东西；node 里 require 得到同一份对外函数（纯逻辑部分供 scripts/verify-model-page-sql.js 直接调用）。
// 纯逻辑（不碰 DOM、不取数）：generateFor / classifyLines / categoryMap / outputSpan / locateField / describePackage / describeGenerated / platformGenerated / lexSql / splitLines / maskLines / normLine / dropsTable / DICT_TABLE。
// 共享给「字段口径」页签（model-page-fields.js，#121 C3b-3）：categoryMap（字段分类的唯一来源）、sourceFor（取配置来源，与本页签同一份版本包缓存）、locate / setLocate / takeLocate / peekLocate（两个页签互相定位的一次性意图，带模型编号与代次，领取时核对，clearState 时清掉）。
// 定位（字段名 → 语句行）：outputSpan 认出「写进目标表的那段 SELECT」的投影行范围，locateField 只在这个范围里找第一行 f:<名>（识别不出范围时退回最后一个 f:<名> 行；只认生成器的固定形态，带引号别名不识别）。
// 「平台生成的语句」（platformGenerated）：只有平台生成的视图才逐句判 DROP TABLE、才支持按字段定位；手写脚本（原样迁移 / 登记实现 / 按文件展示）只给一句常驻提示，不判、不定位。
// 词法只有一处：lexSql / lexFlat 对全文一遍扫描（字符串、块注释、方括号与双引号标识符都可以跨行，状态跨行保留）；高亮渲染、来源色条的分类（掩码行与过滤条件匹配）、DROP TABLE 警示都消费这一份标记，没有任何地方再从行首重新扫描。
// 页面部分（只在浏览器里用）：mount(args) 返回一个根元素，内部自己取版本包、生成语句、画头部与语句区；
//   · 语句来源（方案 §3.7.2，唯一来源，不合并）：current_package_id 非空 → 版本包脚本；为空的标准配置 → 浏览器端按当前配置现场生成；为空的登记实现（custom）→ 按实现对象分别展示登记源码（model-page-impl.js，不拼成一条语句）；
//     版本包里的文件（按种类 / 按文件展示的每个子页）在查看视角「复制」旁有「下载」（开发视角右栏不加），走版本包的脚本接口取服务端字节；现场生成的语句没有文件，不加下载；
//   · 代次：发起取数时记代次，每个 await 之后、应用结果之前核对 ModelPage.core.currentGen()；过期的结果丢弃，缓存也不写；
//   · 缓存（版本包、现场生成结果、子页选择）在 clearState 时随 registerCleanup 登记的函数一并清掉；
//   · DOM 一律 createElement + textContent / createTextNode，脚本内容当文字，不当标签；
//   · ODS（#121 C4d，kind 为 ods 或 odscustom）：查看视角是「脚本」页签、开发视角右栏是「脚本预览」（可放大、可收起，收起由外壳在 args.dev 里给 closable / collapse）；标准配置的子页是「建表脚本」「同步后置脚本」两个（subsFor 一处按类型取），
//     现场生成用 generateODSDDLForModel + generateSyncScript，版本包按两个文件（后缀 DDL 与 同步脚本）按种类展示；多出别的种类 / 缺 DDL / 重名 / 原样文件包仍按文件展示；不做来源色条与字段定位；登记实现的 ODS（odscustom）折成 custom，走登记实现的现有路径。
//     DWD / DIM 的子页、标签、版本包展示判定与提示行都不受影响（describePackage 对非 ODS 把「同步脚本」文件当不认识的文件名）。
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.ModelPage = root.ModelPage || {};
    root.ModelPage.sql = api;
    if (typeof root.ModelPage.registerCleanup === 'function') root.ModelPage.registerCleanup(api.resetForClear);
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ---------------------------------------------------------------- 常量
  // 字典表（字典翻译的关联表）的真实表名。夹具是脱敏数据，字典表名不同，所以测试要把夹具里的表名换成这个名字才会出现「字典翻译」分类
  const DICT_TABLE = 'ods_base_data_item_df';
  const SUB_LABEL = Object.freeze({ full: '全量', incr: '增量', ddl: 'DDL', fdl: 'FDL 节点' });
  const SUB_ORDER = Object.freeze(['full', 'incr', 'ddl', 'fdl']);
  // ODS（#121 C4d）的两个子页：建表脚本、同步后置脚本，按这个顺序（服务端 ODS 版本包里的两个文件，后缀 DDL 与 同步脚本）
  const ODS_SUB_LABEL = Object.freeze({ ddl: '建表脚本', sync: '同步后置脚本' });
  const ODS_SUB_ORDER = Object.freeze(['ddl', 'sync']);
  /** 子页的取用只在这一处按页面类型取：ods = 是不是 ODS 标准配置（DWD / DIM 与登记实现走四个子页）。 */
  const subsFor = (ods) => (ods ? { order: ODS_SUB_ORDER, label: ODS_SUB_LABEL } : { order: SUB_ORDER, label: SUB_LABEL });
  // 服务端 script-generator.js 的文件名后缀（FILE_SUFFIXES）；质量规则与变更追踪 DDL 不是子切换的四种之一；同步脚本只属于 ODS（describePackage 对非 ODS 把它当「不认识的文件名」）
  const KIND_BY_SUFFIX = Object.freeze({ 'DDL': 'ddl', '全量初始化': 'full', '增量加载': 'incr', 'FDL节点': 'fdl', '质量规则': 'quality', '变更追踪DDL': 'companion', '同步脚本': 'sync' });
  const RAW_FILE_ORIGINS = Object.freeze(['migration_files', 'migration_legacy_files']);
  // 「平台生成的语句」的版本包来源：与服务端 version-codec.js 的 projectionOf 同口径（save / backfill / migration_generated 且配置方式不是 custom 才是 generated，其余记 raw）。
  // migration_files 即使 generator_match = 1 也算手写（服务端同样记 raw）；legacy_task / migration_legacy_files / migration_empty 也都是手写。
  // 与服务端唯一不一致的格子（派单规定、用户已接受）：kind 是 custom（登记实现）而包是标准的 save 时，页面判「否」——这种视图本来就按文件展示，不是平台生成的语句，服务端 projectionOf 只看 origin 与包的 config_mode，会给 generated。
  const GENERATED_ORIGINS = Object.freeze(['save', 'backfill', 'migration_generated']);
  const LEGEND_BASE = '左侧细色条：灰=主表字段，紫=字典翻译，青=关联取值，粉=派生口径，蓝=关联，黄=过滤。';
  const LEGEND_TITLE = LEGEND_BASE + '点带字段的一行查看它的口径';
  const LEGEND_TITLE_MANUAL = LEGEND_BASE + '这个版本包不是平台生成的，不支持按字段定位';   // 手写包（按种类展示、带快照的 legacy_task 等）仍显示色条，但行不可点、字段 → SQL 不定位：图例不能说「点一行查看口径」
  const GENERATED_TEXT = '尚未保存为版本：按当前配置生成';   // 没有版本包时的来源小字（「完整 SQL」与「字段口径」两个页签共用）
  const DRAFT_TEXT = '草稿预览，尚未保存为版本';   // 开发视角右栏有草稿修改时的来源小字（#121 C3d-1：用草稿现场生成，不是版本包也不是当前配置）
  // 页面用到的生成器函数名（外壳的依赖检查按这个清单核对）
  const REQUIRED_GEN = Object.freeze(['generateDimDDLFromConfig', 'generateFullLoadScript', 'generateIncrementalScript', 'generateFdlNodeScript',
    'generateDwdDDL', 'generateCompanionDDL', 'generateDwdFullLoadScript', 'generateDwdIncrementalScript', 'generateDwdFdlScript', 'generateDwdQualityRules',
    'generateODSDDLForModel', 'generateSyncScript']);   // 后两个是 ODS 的（#121 C4d）
  // 页面用到的 ModelPage.ods 导出名（外壳的依赖检查按这个清单核对）：没有字段快照时的备注靠它判断
  const REQUIRED_ODS = Object.freeze(['snapshotOf']);
  const SSMS_NOTE = '请在 SSMS 的普通模式下执行（不要开 SQLCMD 模式）。';   // ODS 建表脚本（平台生成时）的固定提示
  const NO_SNAPSHOT_NOTE = '还没有字段快照，这是不带字段的模板';
  const DOWNLOAD_FAIL_TEXT = '下载失败，请重试';
  const COMPANION_DL_LABEL = '下载变更追踪 DDL';

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasVal = (v) => v !== null && v !== undefined && String(v).trim() !== '';
  const splitLines = (text) => String(text === null || text === undefined ? '' : text).split(/\r\n|\n/);

  // ---------------------------------------------------------------- 现场生成（映射与服务端 routes/model-center/script-generator.js 的 generateOutputs 逐项一致）
  function parseConfig(v) { return typeof v === 'string' ? JSON.parse(v) : (v === null || v === undefined ? null : structuredClone(v)); }
  /** api = window.ModelScriptGen（node 里由调用方传入）。返回与服务端同键的对象 { ddl, full, incr, fdl }，DWD 另有 companion（仅变更追踪开启时）与 quality；失败抛错。 */
  function generateFor(model, api) {
    const config = parseConfig(model.dim_config) || {};
    const name = model.table_name, comment = model.table_comment;
    const layer = String(model.layer || '').toUpperCase();
    const out = {};
    if (layer === 'DIM') {
      const sc = config.scdConfig, st = config.sourceTables || [], adv = config.advancedSql || {};
      out.ddl = api.generateDimDDLFromConfig(name, comment, sc, config.sourceTables);
      out.full = api.generateFullLoadScript(name, comment, sc, st, adv);
      out.incr = api.generateIncrementalScript(name, comment, sc, st, adv);
      out.fdl = api.generateFdlNodeScript(name, comment, sc, st, adv);
    } else if (layer === 'DWD') {
      const dc = config.dwdConfig || {}, st = config.sourceTables || [], adv = config.advancedSql || {}, fm = config.selectedFields || [], df = config.derivedFields || [];
      out.ddl = api.generateDwdDDL(name, comment, dc, fm, df, st);
      if (dc.changeTracking && dc.changeTracking.enabled) out.companion = api.generateCompanionDDL(name, comment, dc, fm, df);
      out.full = api.generateDwdFullLoadScript(name, comment, dc, fm, df, st, adv);
      out.incr = api.generateDwdIncrementalScript(name, comment, dc, fm, df, st, adv);
      out.fdl = api.generateDwdFdlScript(name, comment, dc, fm, df, st, adv);
      out.quality = api.generateDwdQualityRules(name, comment, dc, fm, df, st);
    } else if (layer === 'ODS') {
      // #121 C4d：ODS 两个文件——建表脚本按模型行的 ods_config（有字段快照时带字段）、同步后置脚本只认表名；与服务端 script-generator.js 的 ODS 分支同一对函数
      out.ddl = api.generateODSDDLForModel(model);
      out.sync = api.generateSyncScript(model.table_name);
    } else throw new Error('不支持脚本生成的分层：' + model.layer);
    for (const content of Object.values(out)) if (typeof content !== 'string') throw new Error('生成器未返回脚本文本');
    return out;
  }

  // ---------------------------------------------------------------- 子页的来源描述（纯函数）
  const ddlWithCompanion = (ddl, companion) => (typeof ddl === 'string' && typeof companion === 'string' ? ddl + '\n\n' + companion : ddl);
  /** 现场生成的结果 → 四个固定子页（ODS 是建表脚本、同步后置脚本两个）；outputs 为 null 时（生成失败）每个子页带 error。ods = 是不是 ODS 标准配置。 */
  function describeGenerated(outputs, errorText, ods) {
    const subs = subsFor(ods);
    const tabs = subs.order.map((key) => {
      if (!outputs) return { key, label: subs.label[key], text: null, error: errorText || '未知错误' };
      const text = key === 'ddl' ? ddlWithCompanion(outputs.ddl, outputs.companion) : outputs[key];
      return { key, label: subs.label[key], text: typeof text === 'string' ? text : null, error: null };
    });
    return { mode: 'kinds', tabs };
  }
  /** 文件名 → 子页种类（ddl / full / incr / fdl / quality / companion / sync），不是 `<表名>_<后缀>.sql` 的写法返回 null。 */
  function kindOfFileName(name) {
    const m = /_(DDL|全量初始化|增量加载|FDL节点|质量规则|变更追踪DDL|同步脚本)\.sql$/.exec(String(name));
    return m ? KIND_BY_SUFFIX[m[1]] : null;
  }
  /**
   * 版本包 → 子页。四个子切换只用于「标准配置、origin 不是原样迁移、文件名全部是标准后缀且不重复、不是只有变更追踪 DDL 而没有主 DDL、
   *   且全量 / 增量 / DDL / FDL 节点至少有一种」的包；
   * 其余（登记实现的包、migration_files / migration_legacy_files、任一文件名不是标准写法）一律按文件切换，按钮文字 = 文件名，顺序按服务端返回的顺序；
   * 四种语句一种都没有（空脚本数组、只有质量规则、质量规则 + 变更追踪 DDL）也回退到按文件切换；空脚本数组得到没有子页的描述（外壳写包级空态「这个版本包里没有脚本文件」）。
   */
  function describePackage(pkg, custom, ods) {
    const scripts = Array.isArray(pkg.scripts) ? pkg.scripts : [];
    const kinds = scripts.map((s) => { const k = kindOfFileName(s.name); return k === 'sync' && !ods ? null : k; });   // 同步脚本是 ODS 的文件种类：DWD / DIM 的包里出现它仍当「不认识的文件名」（按文件展示，与它加入后缀表之前的结果相同）
    const dup = new Set(kinds.filter((k) => k !== null)).size !== kinds.filter((k) => k !== null).length;
    const companionOnly = kinds.includes('companion') && !kinds.includes('ddl');   // 只有变更追踪 DDL、没有主 DDL：四个子页里它无处可放，改按文件切换，保证每个文件都能看到
    const noSubKinds = !kinds.some((k) => k === 'ddl' || k === 'full' || k === 'incr' || k === 'fdl');   // 四种语句（全量 / 增量 / DDL / FDL 节点）一种都没有（例如只有质量规则文件）：四个子页全空，文件看不到，也改按文件切换
    // ODS（#121 C4d）：只有「不是登记实现、不是原样文件包、文件全是 DDL 与 同步脚本两种、没有重名、有 DDL」才按两个子页展示；多出别的种类（含质量规则等）、缺 DDL、有重名都按文件展示
    const standard = ods
      ? !custom && !RAW_FILE_ORIGINS.includes(pkg.origin) && kinds.every((k) => k === 'ddl' || k === 'sync') && !dup && kinds.includes('ddl')
      : !custom && !RAW_FILE_ORIGINS.includes(pkg.origin) && kinds.every((k) => k !== null) && !dup && !companionOnly && !noSubKinds;
    // files = 这个子页可下载的版本包文件（{ name = 脚本名, label = 按钮文字（空 = 「下载」）}）：按文件展示每个子页一个文件；按种类展示每种语句一个文件，DDL 子页里接在后面的变更追踪 DDL 是另一个文件，再单独给一个下载按钮；缺文件的子页没有
    if (!standard) return { mode: 'files', tabs: scripts.map((s, i) => ({ key: 'file:' + i, label: String(s.name), text: String(s.content), error: null, files: [{ name: String(s.name), label: '' }] })) };
    const byKind = {}, nameByKind = {};
    scripts.forEach((s, i) => { byKind[kinds[i]] = String(s.content); nameByKind[kinds[i]] = String(s.name); });
    const subs = subsFor(ods);
    const tabs = subs.order.map((key) => {
      const text = key === 'ddl' && typeof byKind.ddl === 'string' ? ddlWithCompanion(byKind.ddl, byKind.companion) : (typeof byKind[key] === 'string' ? byKind[key] : null);
      const files = typeof byKind[key] === 'string' ? [{ name: nameByKind[key], label: '' }] : [];
      if (key === 'ddl' && files.length && typeof nameByKind.companion === 'string') files.push({ name: nameByKind.companion, label: COMPANION_DL_LABEL });
      return { key, label: subs.label[key], text, error: null, files };
    });
    return { mode: 'kinds', tabs };
  }
  /** 默认子页：全量；它不存在就取第一个存在的；都不存在取第一个。 */
  function defaultSub(tabs) {
    const full = tabs.find((t) => t.key === 'full' && typeof t.text === 'string');
    if (full) return full.key;
    const any = tabs.find((t) => typeof t.text === 'string');
    return any ? any.key : (tabs[0] ? tabs[0].key : '');
  }
  /**
   * 这个视图是不是「平台生成的语句」（与服务端 projectionOf 同口径）。src = 这次挂载的来源：
   *   · { type: 'generated' }（没有版本包、现场生成）→ 是；
   *   · { type: 'package', pkg }：kind 不是 custom、pkg.config_mode 不是 custom、pkg.origin 在 GENERATED_ORIGINS 里、且 describePackage 给出 mode === 'kinds'（按种类展示）→ 是；
   *   · 其余（legacy_task / migration_files / migration_legacy_files / migration_empty、custom、按文件展示、没有来源）→ 否。
   * 与服务端 projectionOf 唯一不一致的格子：kind 是 custom 而包是标准 save（服务端 generated，页面「否」——这种视图本来就按文件展示）。
   */
  function platformGenerated(src, kind) {
    if (!isObj(src)) return false;
    if (src.type === 'generated') return true;
    if (src.type !== 'package' || !isObj(src.pkg)) return false;
    const pkg = src.pkg;
    if (kind === 'odscustom') return false;   // 登记实现的 ODS 与 DWD / DIM 的登记实现一样按文件展示，不是平台生成的语句
    return kind !== 'custom' && pkg.config_mode !== 'custom' && GENERATED_ORIGINS.includes(pkg.origin) && describePackage(pkg, false, kind === 'ods').mode === 'kinds';
  }

  // ---------------------------------------------------------------- 词法：对全文一遍扫描（注释 / 字符串 / 方括号与双引号标识符 / 关键字 / 数字），状态跨行保留
  const KEYWORDS = new Set(('SELECT FROM WHERE LEFT RIGHT INNER OUTER FULL CROSS JOIN ON AS CREATE TABLE PRIMARY KEY NOT NULL INSERT INTO UPDATE SET DELETE TRUNCATE BEGIN END CASE WHEN THEN ELSE AND OR IN EXISTS IF DECLARE '
    + 'CONSTRAINT INDEX MERGE USING MATCHED VALUES WITH NVARCHAR VARCHAR INT BIT DATETIME DECIMAL DEFAULT CLUSTERED EXEC OBJECT_ID DROP GO PRINT GETDATE CAST ISNULL COALESCE REPLACE TEXT UNION ALL GROUP BY ORDER OVER '
    + 'PARTITION TOP DISTINCT IS LIKE BETWEEN HAVING APPLY').split(/\s+/));
  /** 一段不含注释、字符串与带引号标识符的文字切成 [{t, s}]：t 是 'k'（关键字）、'n'（数字）或 null（普通文字，相邻的合并）。 */
  function pushPlain(toks, text) {
    const parts = text.split(/([A-Za-z_][A-Za-z0-9_]*|\d+(?:\.\d+)?)/);
    for (const p of parts) {
      if (!p) continue;
      let t = null;
      if (/^\d/.test(p)) t = 'n';
      else if (/^[A-Za-z_]/.test(p) && KEYWORDS.has(p.toUpperCase())) t = 'k';
      const last = toks[toks.length - 1];
      if (t === null && last && last.t === null) last.s += p; else toks.push({ t, s: p });
    }
  }
  /**
   * 对全文一遍扫描 → 平铺标记 [{ t, s }]。t：'c' 注释 / 's' 字符串（含 N 前缀）/ 'q' 方括号或双引号标识符 / 'k' 关键字 / 'n' 数字 / null 普通文字（相邻的合并）。
   * 字符串（'' 转义）、块注释、方括号标识符（]] 转义）、双引号标识符（"" 转义）都可以跨行，标记的文字里带着换行；没有收尾的一直到全文末尾；-- 行注释到行尾（\r\n 或 \n）为止。
   * 全页只有这一处扫描：lexSql（按行切开）与 dropsTable 都从它出，高亮、来源色条、DROP TABLE 警示读的是同一份标记。
   */
  function lexFlat(text) {
    const s = String(text === null || text === undefined ? '' : text);
    const n = s.length;
    const toks = [];
    let plain = '', i = 0;
    const flush = () => { if (plain) { pushPlain(toks, plain); plain = ''; } };
    const emit = (t, str) => { flush(); toks.push({ t, s: str }); };
    const lineEnd = (from) => { let e = from; while (e < n && s[e] !== '\n' && !(s[e] === '\r' && s[e + 1] === '\n')) e += 1; return e; };
    const closeAt = (from, close) => { let j = from; for (;;) { const e = s.indexOf(close, j); if (e < 0) return n; if (s[e + 1] === close) { j = e + 2; continue; } return e + 1; } };   // 收尾引号之后的位置；连写两个收尾符是转义；没有收尾 = 全文末尾
    while (i < n) {
      const ch = s[i], nx = s[i + 1];
      if (ch === '-' && nx === '-') { const e = lineEnd(i); emit('c', s.slice(i, e)); i = e; continue; }
      if (ch === '/' && nx === '*') { const e = s.indexOf('*/', i + 2); const end = e < 0 ? n : e + 2; emit('c', s.slice(i, end)); i = end; continue; }
      if (ch === "'") {
        const end = closeAt(i + 1, "'");
        let prefix = '';
        if (/(^|[^A-Za-z0-9_])[Nn]$/.test(plain)) { prefix = plain.slice(-1); plain = plain.slice(0, -1); }   // N'…' 的前缀 N 算在字符串里
        emit('s', prefix + s.slice(i, end));
        i = end;
        continue;
      }
      if (ch === '[' || ch === '"') { const end = closeAt(i + 1, ch === '[' ? ']' : '"'); emit('q', s.slice(i, end)); i = end; continue; }
      plain += ch; i += 1;
    }
    flush();
    return toks;
  }
  /**
   * 全文 → 按行切开的标记：每行一个数组，行的切法与 splitLines 一致（\r\n 或 \n）。跨行的标记在每一行各留一段，
   * 后面各行的那一段带 cont: true（承接上一行没结束的字符串 / 注释 / 标识符）。词法状态已经在 lexFlat 里跨行带过来了，这里只切行。
   */
  function lexSql(text) {
    const lines = [[]];
    for (const tok of lexFlat(text)) {
      if (tok.s.indexOf('\n') < 0) { lines[lines.length - 1].push(tok); continue; }
      tok.s.split(/\r\n|\n/).forEach((seg, k) => {
        if (k > 0) lines.push([]);
        if (seg) lines[lines.length - 1].push(k > 0 ? { t: tok.t, s: seg, cont: true } : { t: tok.t, s: seg });
      });
    }
    return lines;
  }
  /** 掩码行：注释换成等长空格、字符串字面量与带引号标识符换成等长的 ¤；来源色条的结构关键字（FROM / JOIN / WHERE / SELECT / CASE / END / AS）只在掩码行上识别，注释、字符串、标识符里出现的不算。 */
  const maskLines = (tokLines) => tokLines.map((toks) => toks.map((x) => (x.t === 'c' ? ' '.repeat(x.s.length) : (x.t === 's' || x.t === 'q' ? '¤'.repeat(x.s.length) : x.s))).join(''));
  /**
   * 一行标记（lexSql 的一行）规整成 { s, lit }：注释换成一个分隔空格，字符串与带引号标识符之外的连续空白折叠成单个空格并去掉首尾，字符串与带引号标识符原样保留（里面的空白不归一）；
   * lit[i] 为真表示 s[i] 落在某个字符串或带引号标识符里（起始引号 / 括号之后、含收尾符；跨行承接过来的那一段整段都算）。过滤条件的比较按它做：两边都规整后逐字比，且字面量 / 非字面量的分布也要一致。
   */
  function normTokens(toks) {
    let s = '', gap = false;
    const lit = [];
    const put = (ch, inLit) => { s += ch; lit.push(inLit); };
    const sep = () => { if (gap && s) put(' ', false); gap = false; };
    for (const tok of toks) {
      if (tok.t === 'c') { gap = true; continue; }
      if (tok.t === 's' || tok.t === 'q') {
        sep();
        const open = tok.cont ? -1 : (tok.t === 's' ? tok.s.indexOf("'") : 0);
        for (let i = 0; i < tok.s.length; i++) put(tok.s[i], i > open);
        continue;
      }
      for (let i = 0; i < tok.s.length; i++) {
        if (/\s/.test(tok.s[i])) { gap = true; continue; }
        sep();
        put(tok.s[i], false);
      }
    }
    return { s, lit };
  }
  /** 一行文字（单独一行，不带上下文）规整：配置里的过滤条件取首行后用它；语句里的行不走这条（语句里的行用全文标记，状态才是对的）。 */
  const normLine = (line) => normTokens(lexSql(String(line === null || line === undefined ? '' : line))[0]);
  const DROP_ITEM = /#*[A-Za-z_][A-Za-z0-9_$#@]*|\d+|\S/g;
  /**
   * 可执行的 DROP TABLE（先删后建的提示用）：在代码标记上识别 DROP TABLE [IF EXISTS] <清单>，注释、字符串、带引号标识符里出现的不算；
   * 清单是逗号分隔的多张表，整张清单逐项读完（名字由 . 连接的几段组成：普通词、方括号或双引号标识符），任一项的第一段不以 # 开头（真实表；带引号的按内容判断）就算；
   * 删临时表（DROP TABLE #名字）是脚本里的常规收尾，清单全是临时表不算。
   */
  function dropsTable(text) {
    const items = [];
    let run = '';
    const flushRun = () => { for (const m of run.matchAll(DROP_ITEM)) items.push({ k: /^#*[A-Za-z_]/.test(m[0]) ? 'w' : 'p', v: m[0] }); run = ''; };
    for (const tok of lexFlat(text)) {
      if (tok.t === 'c') flushRun();
      else if (tok.t === 's') { flushRun(); items.push({ k: 's', v: '' }); }
      else if (tok.t === 'q') { flushRun(); items.push({ k: 'q', v: tok.s.slice(1) }); }
      else run += tok.s;
    }
    flushRun();
    const isWord = (it, w) => !!it && it.k === 'w' && it.v.toUpperCase() === w;
    const isName = (it) => !!it && (it.k === 'w' || it.k === 'q');
    const isPunct = (it, c) => !!it && it.k === 'p' && it.v === c;
    for (let a = 0; a + 1 < items.length; a++) {
      if (!isWord(items[a], 'DROP') || !isWord(items[a + 1], 'TABLE')) continue;
      let p = a + 2;
      if (isWord(items[p], 'IF') && isWord(items[p + 1], 'EXISTS')) p += 2;
      for (;;) {
        const first = items[p];
        if (!first || isPunct(first, ',') || isPunct(first, ';')) break;
        if (!isName(first) || first.v[0] !== '#') return true;
        p += 1;
        while (isPunct(items[p], '.') && isName(items[p + 1])) p += 2;
        if (isPunct(items[p], ',')) { p += 1; continue; }
        break;
      }
    }
    return false;
  }

  // ---------------------------------------------------------------- 来源色条（仅标准配置的全量 / 增量）
  const IDENT = '[A-Za-z_][A-Za-z0-9_]*';
  const configOf = (modelOrSnapshot) => {
    let c = modelOrSnapshot ? modelOrSnapshot.dim_config : null;
    if (typeof c === 'string') { try { c = JSON.parse(c); } catch (e) { c = null; } }
    return isObj(c) ? c : null;
  };
  /** 配置 → 字段目标名到类别（field / dict / jf / der）的对应表，与主表别名、来源表。 */
  function categoryMap(cfg, layer) {
    const tables = Array.isArray(cfg.sourceTables) ? cfg.sourceTables.filter(isObj) : [];
    const primary = tables.find((t) => t.isPrimary) || null;
    const primaryAlias = primary && hasVal(primary.alias) ? String(primary.alias) : '';
    const byAlias = (alias) => tables.find((t) => t.alias === alias) || null;
    const joinKind = (alias) => { const j = byAlias(alias); return j && j.name === DICT_TABLE ? 'dict' : 'jf'; };
    const fields = [], derived = [], fieldSrc = [];   // fieldSrc[i] = fields[i] 对应的配置条目
    if (layer === 'DWD') {
      for (const f of Array.isArray(cfg.selectedFields) ? cfg.selectedFields : []) {
        if (!isObj(f) || typeof f.targetField !== 'string' || typeof f.srcField !== 'string') continue;
        const dot = f.srcField.indexOf('.');
        fields.push([f.targetField, dot < 0 ? 'field' : joinKind(f.srcField.slice(0, dot))]); fieldSrc.push(f);
      }
      for (const d of Array.isArray(cfg.derivedFields) ? cfg.derivedFields : []) if (isObj(d) && typeof d.name === 'string') derived.push(d);
    } else {
      const sc = isObj(cfg.scdConfig) ? cfg.scdConfig : {};
      for (const m of Array.isArray(sc.fieldMappings) ? sc.fieldMappings : []) {
        if (!isObj(m) || typeof m.targetField !== 'string') continue;
        const alias = hasVal(m.sourceTable) ? String(m.sourceTable) : primaryAlias;
        fields.push([m.targetField, alias === primaryAlias ? 'field' : joinKind(alias)]); fieldSrc.push(m);
      }
      for (const d of Array.isArray(sc.derivedFields) ? sc.derivedFields : []) if (isObj(d) && typeof d.name === 'string') derived.push(d);
    }
    const cat = new Map();
    for (const [name, k] of fields) if (!cat.has(name) || k !== 'field') cat.set(name, k);   // 同名时关联类盖过主表直取（示例页的先后次序：der > dict > jf > field）；着色按名字取这张表，字段口径页的每一行用自己的类别（entries 里是各条目自己的类别）
    for (const d of derived) cat.set(d.name, 'der');
    // 结构行（FROM / JOIN / WHERE）只认配置里的东西：主表（表名 + 别名）、非主表来源表（表名 + 别名，同一张表）、过滤条件文本
    const joinTables = new Set(tables.filter((t) => !t.isPrimary && hasVal(t.name) && hasVal(t.alias)).map((t) => String(t.name) + '\n' + String(t.alias)));
    // 过滤条件：先取首行（生成器原样写出过滤条件，条件是多行时 WHERE 行里只有它的第一行），再规整（注释去掉、字符串之外的空白折叠），规整后为空的不登记
    const filters = [];
    const addFilter = (text) => { const f = normLine(String(text).split(/\r\n|\n/)[0]); if (f.s) filters.push(f); };
    if (layer === 'DWD') {
      const dc = isObj(cfg.dwdConfig) ? cfg.dwdConfig : {};
      if (typeof dc.filterCondition === 'string') addFilter(dc.filterCondition);
    } else {
      // DIM：scdConfig.options.stateFilter（生成器 model-script-gen.js L823–L827 / L876：字符串里的 `c.` 换成主表别名；对象写法 { field, value } 是「主表别名.字段 = 值」）
      const sc = isObj(cfg.scdConfig) ? cfg.scdConfig : {};
      const sf = isObj(sc.options) ? sc.options.stateFilter : null;
      const alias = primaryAlias || 'src';
      if (typeof sf === 'string') addFilter(sf.replace(/\bc\./g, alias + '.'));
      else if (isObj(sf) && sf.field) addFilter(alias + '.' + sf.field + ' = ' + sf.value);
    }
    // entries：配置里的映射条目 [目标名, 这个条目自己的类别, 配置条目] 与派生条目（配置条目），按配置顺序——字段口径页每一行取自己的类别，不取上面按名字合并过的 cat
    return { cat, primaryAlias, primary, joinTables, filters, entries: { fields: fields.map((e, i) => [e[0], e[1], fieldSrc[i]]), derived } };
  }
  /**
   * 过滤条件 f 是否出现在 WHERE 之后的文字 rest 里（两者都是 normLine 的结果）：逐字相同（字面量里的字符不归一），且字面量 / 非字面量的分布一致（所以起点不会落在某个字符串内部）；
   * 之前必须是起点 / 空白 / 左括号，之后必须是行尾（可带分号）、空白后接 AND / OR、或右括号。空条件直接返回 false。
   */
  function whereHasFilter(rest, f) {
    if (!f || !f.s) return false;
    for (let at = rest.s.indexOf(f.s); at >= 0; at = rest.s.indexOf(f.s, at + 1)) {
      let same = true;   // 起点也在这个比对里：f.lit[0] 恒为假，所以起点落在字符串内部（rest.lit[at] 为真）的匹配不会通过
      for (let j = 0; j < f.lit.length && same; j++) same = rest.lit[at + j] === f.lit[j];
      if (!same) continue;
      const before = at === 0 || /[\s(]/.test(rest.s[at - 1]);
      const after = rest.s.slice(at + f.s.length);
      if (before && (/^\s*;?$/.test(after) || /^\s+(?:AND|OR)\b/i.test(after) || /^\s*\)/.test(after))) return true;
    }
    return false;
  }
  /** 分类：返回与行同长的数组，每项 null 或 { k, ref }。cfg = 这段语句对应的配置（版本包用 config_snapshot.dim_config，现场生成用当前模型行的 dim_config）。 */
  function classifyLines(text, config, layer) {
    const toks = lexSql(text);   // 全文一遍扫描的结果（按行）：掩码行与过滤条件匹配都用它，不再对任何一行单独重新扫描
    const out = new Array(toks.length).fill(null);
    const L = String(layer || '').toUpperCase();
    if ((L !== 'DWD' && L !== 'DIM') || !isObj(config)) return out;
    const { cat, primaryAlias, primary, joinTables, filters } = categoryMap(config, L);
    const code = maskLines(toks);   // 结构关键字只在掩码行上识别（注释、字符串、带引号标识符里的不算）
    const nameOf = (t) => {
      const asM = new RegExp('\\bAS\\s+(' + IDENT + ')\\s*,?\\s*$', 'i').exec(t);
      if (asM) return asM[1];
      if (L !== 'DIM') return null;
      const bare = new RegExp('^' + IDENT + '\\.(' + IDENT + ')\\s*,?$').exec(t);   // DIM 的 vc.<名>（不带 AS）：只有整条投影项就是「别名.标识符」（可带结尾逗号）才取名；COALESCE(vc.a, vc.code), 这类表达式不取
      return bare ? bare[1] : null;
    };
    let inSel = false, inDer = false, derStart = -1;
    for (let i = 0; i < toks.length; i++) {
      const t = code[i].trim();
      if (inDer) {   // 多行派生表达式内部（可能含 EXISTS 子查询的 FROM / JOIN）：只等 END … AS 收尾；收尾的名字确是派生字段才整段着色
        const m = new RegExp('^END\\b.*\\bAS\\s+(' + IDENT + ')\\s*,?\\s*$', 'i').exec(t);
        if (m) { if (cat.get(m[1]) === 'der') for (let x = derStart; x <= i; x++) out[x] = { k: 'der', ref: 'f:' + m[1] }; inDer = false; derStart = -1; }
        continue;
      }
      if (!t) continue;
      if (/^SELECT\b/.test(t)) { inSel = true; continue; }
      if (/^FROM\b/.test(t)) {   // 只有 FROM [schema.]<配置主表名> [AS] <配置主表别名>（别名必须出现）才是 src；CTE / 子查询 / OUTER APPLY / 验证段里的 FROM 与不带别名的 FROM 不着色
        inSel = false;
        const m = /^FROM\s+(?:[A-Za-z_]\w*\.)?(\S+?)\s+(?:AS\s+)?(\w+)\s*;?$/.exec(t);
        if (m && primary && m[1] === primary.name && m[2] === primaryAlias) out[i] = { k: 'src', ref: 'src:' + primaryAlias };
        continue;
      }
      if (/\bJOIN\b/.test(t)) {   // 被 JOIN 的表名（去掉 schema 前缀）与别名必须同时等于配置里同一张非主表来源表，才是 join
        const m = new RegExp('JOIN\\s+(?:[A-Za-z_]\\w*\\.)?(\\S+)\\s+(?:AS\\s+)?(\\w+)', 'i').exec(t);
        if (m && joinTables.has(m[1] + '\n' + m[2])) out[i] = { k: 'join', ref: 'join:' + m[2] };
        continue;
      }
      if (/^WHERE\b/.test(t)) {   // 只有这一行（去掉 WHERE）里完整地含有配置里的过滤条件文本才是 rule；条件是多行时只有第一行着色
        const ln = normTokens(toks[i]), off = (/^WHERE\s*/.exec(ln.s) || [''])[0].length;   // 这一行的标记来自全文扫描（上一行开着的块注释 / 字符串的状态已带过来）；规整后同样以 WHERE 开头（掩码行已确认）；去掉 WHERE 与其后的空格
        const rest = { s: ln.s.slice(off), lit: ln.lit.slice(off) };
        if (filters.some((f) => whereHasFilter(rest, f))) out[i] = { k: 'rule', ref: 'rule:' };
        continue;
      }
      if (!inSel) continue;
      const name = nameOf(t);
      if (name !== null) {
        const k = cat.has(name) ? cat.get(name) : (/^dw_/.test(name) ? 'sys' : null);
        if (k) out[i] = { k, ref: k === 'sys' ? null : 'f:' + name };
        continue;
      }
      if (/^CASE\b/.test(t)) { inDer = true; derStart = i; }
    }
    return out;
  }

  // ---------------------------------------------------------------- 定位：字段名 → 语句里「写入目标表的那段 SELECT」里的行
  /**
   * 最终输出投影：语句里「写进目标表」的那段 SELECT 的投影行范围（返回 [{ from, to }]，行号从 0 起，含两端；SELECT 行本身与 FROM / INTO 行不算）。
   * 识别只看掩码行（注释 / 字符串 / 带引号标识符不参与）和括号深度，认三种形态——都是生成器 model-script-gen.js 的 DWD / DIM 全量与增量脚本里写目标表的那一段：
   *   ① INSERT INTO <目标表> ( 列清单 ) 紧跟着的 SELECT（DWD 全量；DIM 全量与 SCD2 增量的「插入新版本」；前面可以带 CTE，CTE 里的 SELECT 不算）；
   *   ② SELECT … INTO #ods_snapshot（DWD 增量：先把投影写进临时表）；
   *   ③ MERGE INTO <目标表> … USING ( SELECT … ) 里的那段 SELECT（DIM 的 SCD1 增量）。
   * 目标表名不以 dw_ 开头（审计表 dw_audit_log / 检查日志 dw_etl_check_log 不算）、不是临时表。key 只认 full / incr，别的子页（DDL / FDL 节点 / 按文件）返回 []；一段都识别不出也返回 []（调用方退回「最后一个出现的 f:<名> 行」）。
   */
  function outputSpan(text, layer, key) {
    const L = String(layer === null || layer === undefined ? '' : layer).toUpperCase();
    if ((L !== 'DWD' && L !== 'DIM') || (key !== 'full' && key !== 'incr')) return [];
    const code = maskLines(lexSql(text));
    const n = code.length;
    const ds = [], de = [];   // 每行开头 / 结尾处的括号深度
    let depth = 0;
    for (const ln of code) { ds.push(depth); for (const ch of ln) { if (ch === '(') depth += 1; else if (ch === ')') depth -= 1; } de.push(depth); }
    const prevSig = (i) => { let k = i - 1; while (k >= 0 && !code[k].trim()) k -= 1; return k; };
    // 「目标表」= 非临时表、非 dw_ 开头的普通表（不核对是不是本模型的表名：手改过的版本包里另有普通表写入时可能认错，已登记后续）
    const isTarget = (name) => !!name && name[0] !== '#' && !/^(?:[A-Za-z_]\w*\.)?dw_/i.test(name);
    const targetOf = (re, line) => { const m = re.exec(line); return m ? m[1] : null; };
    const spans = [];
    for (let i = 0; i < n; i++) {
      if (!/^SELECT\b/.test(code[i].trim())) continue;
      const d0 = ds[i];
      let end = -1, snapshot = false;
      for (let j = i + 1; j < n; j++) {   // 投影到同一层括号里第一个 FROM / INTO 行之前为止（EXISTS 子查询里的 FROM 在更深一层）
        if (ds[j] < d0) break;
        if (ds[j] !== d0) continue;
        const t = code[j].trim();
        if (/^FROM\b/.test(t)) { end = j - 1; break; }
        const into = /^INTO\s+(\S+)/i.exec(t);
        if (into) { end = j - 1; snapshot = into[1].toLowerCase() === '#ods_snapshot'; break; }
      }
      if (end < i + 1) continue;
      let final = snapshot;
      if (!final) {
        const p = prevSig(i);
        if (p >= 0) {
          const pt = code[p].trim();
          if (/^USING\s*\($/i.test(pt)) {   // ③ MERGE INTO <目标表> AS tgt USING ( SELECT …
            const q = prevSig(p);
            final = q >= 0 && ds[q] === ds[p] && isTarget(targetOf(/\bMERGE\s+INTO\s+(\S+)/i, code[q]));
          } else if (pt.endsWith(')') && de[p] === d0) {   // ① INSERT INTO <目标表> ( 列清单 ) 之后的 SELECT：从列清单的最后一行往回找到 INSERT 那一行
            let k = p;
            while (k > 0 && ds[k] > d0) k -= 1;
            final = isTarget(targetOf(/\bINSERT\s+INTO\s+(\S+)/i, code[k]));
          }
        }
      }
      if (final) spans.push({ from: i + 1, to: end });
    }
    return spans;
  }
  /**
   * 字段名 → 语句里的行号（0 起）。prov = classifyLines 的结果（没有色条就是 null）。返回 { idx, via }：
   *   via = 'span'：在最终输出投影（outputSpan）里第一行 data-ref="f:<名>" 的行（多行派生表达式是它的第一行）；
   *   via = 'fallback'：这段语句里识别不出最终输出投影（outputSpan 为空），退回「最后一个出现的 f:<名> 行」（多行表达式取它的第一行）；
   *   via = 'none'：没有找到（idx = -1）。
   */
  function locateField(text, prov, layer, key, name) {
    if (!Array.isArray(prov)) return { idx: -1, via: 'none' };
    const ref = 'f:' + name;
    const spans = outputSpan(text, layer, key);
    if (spans.length) {
      for (let i = 0; i < prov.length; i++) if (prov[i] && prov[i].ref === ref && spans.some((s) => i >= s.from && i <= s.to)) return { idx: i, via: 'span' };
      return { idx: -1, via: 'none' };   // 只认生成器的固定形态（别名是普通标识符）：带引号的别名（AS [名]）不识别，找不到
    }
    for (let i = prov.length - 1; i >= 0; i--) {
      if (!prov[i] || prov[i].ref !== ref) continue;
      let s = i;
      while (s > 0 && prov[s - 1] && prov[s - 1].ref === ref) s -= 1;
      return { idx: s, via: 'fallback' };
    }
    return { idx: -1, via: 'none' };
  }

  // ---------------------------------------------------------------- 页面部分（浏览器）
  const cache = { gen: -1, pkgs: new Map(), inflight: new Map(), generated: new Map() };
  const tasks = new Set();   // 在途的版本包请求（不随 clearState 清空）：测试用 whenIdle 等它们结束
  const S = { current: null, subs: new Map(), shown: new Set(), timers: new Set() };
  /** clearState 时登记的清理函数：缓存、子页选择、计时器一并清掉，当前挂载作废（进行中的取数回来后不再画）。 */
  function resetForClear() {
    cache.gen = -1; cache.pkgs = new Map(); cache.inflight = new Map(); cache.generated = new Map();
    S.current = null; S.subs = new Map(); S.shown = new Set();
    for (const t of S.timers) clearTimeout(t);
    S.timers = new Set();
    LOCATE.intent = null;   // 没被目标页签取走的定位意图一并清掉
  }
  const coreOf = () => (root && root.ModelPage ? root.ModelPage.core : null);
  const curGen = () => coreOf().currentGen();
  /** 登记实现的 ODS（odscustom）在语句区里与 DWD / DIM 的登记实现是同一种东西（按文件展示版本包、没有版本包时显示实现对象）：进入页面逻辑前折成 custom；ods 原样。 */
  const baseKind = (kind) => (kind === 'odscustom' ? 'custom' : kind);
  /** 语句区标题：ODS（两种）查看视角「脚本」、开发视角右栏「脚本预览」；DWD / DIM 查看视角「完整 SQL」、开发视角「完整语句」。 */
  const titleFor = (kind, dev) => (kind === 'ods' || kind === 'odscustom' ? (dev ? '脚本预览' : '脚本') : (dev ? '完整语句' : '完整 SQL'));
  /** ODS 模块（model-page-ods.js）：浏览器里是 window.ModelPage.ods，node 里 require 同一份文件；只用它的 snapshotOf。 */
  function odsDep() {
    if (root && root.ModelPage && root.ModelPage.ods) return root.ModelPage.ods;
    if (typeof require === 'function') return require('./model-page-ods.js');
    throw new Error('缺少 model-page-ods.js');
  }
  /** 点击路径的统一核对：这次挂载仍是当前的、代次没变（页面没有清理 / 重新取数）、被点的节点还在文档里。 */
  const live = (cur, node) => S.current === cur && cur.gen === curGen() && !!node && node.isConnected;
  function syncCache() { const g = curGen(); if (cache.gen !== g) { cache.gen = g; cache.pkgs = new Map(); cache.inflight = new Map(); cache.generated = new Map(); } }
  /** 测试用：缓存里现在有什么（版本包编号、现场生成的模型编号）。 */
  function peekCache() { return { gen: cache.gen, packageKeys: [...cache.pkgs.keys()], generatedKeys: [...cache.generated.keys()] }; }
  /** 测试用：所有在途的版本包请求都结束（含已过期、被丢弃的）之后落定。 */
  function whenIdle() { return Promise.all([...tasks]).then(() => undefined); }

  function el(tag, cls, text) {
    const node = root.document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  const append = (parent, ...kids) => { for (const k of kids) if (k) parent.appendChild(k); return parent; };
  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }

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
  const validPackage = (body, vid) => isObj(body) && body.id === vid && Array.isArray(body.scripts) && body.scripts.every((s) => isObj(s) && typeof s.name === 'string' && typeof s.content === 'string');
  function failText(res) {
    if (res.status === 403) return '没有权限查看这个版本包。';
    if (res.status === 404) return '没有找到这个版本包。';
    if (res.networkError) return '网络连接失败，没能读取版本包。';
    if (res.bad || res.shape) return '版本包的内容格式不对，没能读取。';
    return '没能读取版本包（' + (res.status || '无响应') + '）。';
  }
  /**
   * 取版本包：同一代次内缓存；同一个请求在途时共用。返回 { stale } / { unauthorized } / { error } / { pkg }。
   * 这是「完整 SQL」与「字段口径」两个页签共用的取数入口（字段口径经 sourceFor 走到这里）：缓存、在途请求、代次核对都在这一层，两个页签不会各请求一次。
   */
  function requestPackage(modelId, vid) {
    syncCache();
    const key = modelId + ':' + vid;
    if (cache.pkgs.has(key)) return Promise.resolve({ pkg: cache.pkgs.get(key) });
    if (cache.inflight.has(key)) return cache.inflight.get(key);
    const gen = curGen();
    const task = (async () => {
      const res = await getJson('/api/models/' + modelId + '/versions/' + vid);
      if (gen !== curGen()) return { stale: true };   // 版本包请求回来之后、写缓存与应用之前核对代次：过期的回包不写缓存、不画
      if (res.unauthorized) return { unauthorized: true };
      if (!res.ok) return { error: failText(res) };
      if (!validPackage(res.body, vid)) return { error: failText({ shape: true }) };
      cache.pkgs.set(key, res.body);
      return { pkg: res.body };
    })();
    cache.inflight.set(key, task);
    tasks.add(task);
    task.then(() => { tasks.delete(task); if (cache.inflight.get(key) === task) cache.inflight.delete(key); });
    return task;
  }
  function generatedFor(model) {
    syncCache();
    const key = String(model.id);
    if (!cache.generated.has(key)) {
      let entry;
      try { entry = { outputs: generateFor(model, root.ModelScriptGen) }; } catch (e) { entry = { error: String(e && e.message ? e.message : e) }; }
      cache.generated.set(key, entry);
    }
    return cache.generated.get(key);
  }
  /** 让这个模型的「现场生成」缓存失效（编辑信息成功后：语句里带着中文描述 / 粒度，缓存里是旧的；下次挂载 / 重画时重新生成）。 */
  function invalidateGenerated(id) { cache.generated.delete(String(id)); }
  const pkgSourceText = (pkg) => (hasVal(pkg.config_rev) ? '版本包 v' + pkg.config_rev : '版本包（迁移前，版本未记录）');
  const pkgNote = (pkg) => (hasVal(pkg.config_snapshot_note) ? String(pkg.config_snapshot_note) : '');
  /**
   * 「字段口径」页签取配置来源（与「完整 SQL」同一个来源、同一份缓存，不另写取数）：current_package_id 非空 → 版本包里的 config_snapshot；为空的标准配置 → 当前模型行的 dim_config；登记实现没有配置，不取数。
   * 返回 Promise：{ stale }（代次已变，丢弃）/ { unauthorized } / { error: 文字 } / { type: 'none' } / { type: 'generated' | 'package', config（可能为 null：读不出配置）, sourceText, note }。
   * 版本包的请求走 requestPackage：同一代次内缓存、在途共用，两个页签来回切换不会重复请求。
   */
  async function sourceFor(model, kind) {
    const core = coreOf();
    if (!core.hasValue(model.current_package_id)) {
      if (kind === 'custom') return { type: 'none' };
      return { type: 'generated', config: configOf(model), sourceText: GENERATED_TEXT, note: '' };
    }
    const vid = core.positiveId(model.current_package_id);
    if (vid === null) return { error: '版本包编号不合法。' };
    const gen = curGen();   // 发起时的代次：等待之后（含缓存命中那一支）复核，页面已清理 / 重新取数就返回 { stale }，不把旧代次的结果交给调用方
    const res = await requestPackage(model.id, vid);
    if (curGen() !== gen) return { stale: true };
    if (res.stale || res.unauthorized) return res;
    if (res.error) return { error: res.error };
    return { type: 'package', config: isObj(res.pkg.config_snapshot) ? configOf(res.pkg.config_snapshot) : null, sourceText: pkgSourceText(res.pkg), note: pkgNote(res.pkg) };
  }

  // ---- 跨页签定位意图（「完整 SQL」点一行 → 「字段口径」；「字段口径」点「SQL →」→ 「完整 SQL」）：只在内存里传一次，目标页签挂载时取走（用完即清），clearState 时清掉没被取走的
  // 意图带着模型编号与发出时的代次：目标页签领取时核对，不符（别的模型的意图、页面已清理 / 重新取数之后的旧意图）就丢弃，不生效
  const LOCATE = { intent: null };
  function setLocate(intent) {
    LOCATE.intent = isObj(intent) && typeof intent.to === 'string' && typeof intent.name === 'string' && intent.modelId !== null && intent.modelId !== undefined && typeof intent.gen === 'number'
      ? { to: intent.to, name: intent.name, modelId: String(intent.modelId), gen: intent.gen } : null;
  }
  /** 目标页签挂载时调用：意图的目标是 to 才取走（取走即清），否则不动；取走后核对模型编号与代次，不符丢弃（返回 null）。 */
  function takeLocate(to, modelId) {
    const it = LOCATE.intent;
    if (!it || it.to !== to) return null;
    LOCATE.intent = null;
    if (it.modelId !== String(modelId)) return null;
    if (it.gen !== curGen()) return null;
    return it;
  }
  function peekLocate() { return LOCATE.intent ? { to: LOCATE.intent.to, name: LOCATE.intent.name, modelId: LOCATE.intent.modelId, gen: LOCATE.intent.gen } : null; }
  /** 记下意图（带模型编号与当前代次）再切到目标页签（goTab 是外壳传进来的切页签函数；它同步重绘，目标页签的 mount 在里面取走意图）。没有 goTab 返回 false。切页签没成（外壳已清理、目标页签挂载抛错）时意图不残留。 */
  function locate(goTab, to, name, modelId) {
    if (typeof goTab !== 'function') return false;
    setLocate({ to, name, modelId, gen: curGen() });
    try { goTab(to); } finally { LOCATE.intent = null; }
    return true;
  }

  /** 这次挂载的显示内容：{ sourceText, warn, note, mode, tabs, colored, config, emptyText, platform }。platform = 是不是「平台生成的语句」（platformGenerated）：决定逐句判 DROP TABLE / 手写提示、是否支持按字段定位与语句行点击、图例文字。 */
  function viewOf(cur) {
    const v = viewOfBase(cur);
    // #121 C4d：ODS 标准配置的附加项——ods = 提示行与备注按它判；noSnapshotNote = 平台生成的建表脚本在没有字段快照时是不带字段的模板（备注是否真的出现还要看当前子页，见 paintBody）。
    // 判断「有没有字段快照」看的是当前显示的脚本的来源：版本包取包里存的配置快照，现场生成（含草稿预览）取草稿模型或模型行。
    const ods = cur.args.kind === 'ods';
    v.ods = ods;
    v.noSnapshotNote = ods && v.platform && lacksSnapshot(cur);
    return v;
  }
  /**
   * 当前显示的 ODS 脚本的来源里没有字段快照（只在平台生成的视图里用）：
   *   · 版本包：看包里存的配置快照（pkg.config_snapshot.ods_config）——包的脚本是按它生成的，模型行之后可能改过；包里没有配置快照（老包）时不判（返回 false，不出备注）；
   *   · 现场生成（含草稿预览）：看草稿模型（有草稿修改时）或模型行，与 viewOfBase 里生成脚本的那份模型同口径。
   */
  function lacksSnapshot(cur) {
    const src = cur.source;
    if (src && src.type === 'package') {
      const snap = isObj(src.pkg) ? src.pkg.config_snapshot : null;
      return isObj(snap) && odsDep().snapshotOf({ ods_config: snap.ods_config }).columns === null;
    }
    return odsDep().snapshotOf(cur.dm || cur.args.model).columns === null;
  }
  function viewOfBase(cur) {
    const kind = baseKind(cur.args.kind);   // 登记实现的 ODS（odscustom）与 DWD / DIM 的登记实现（custom）走同一条路径
    const model = cur.dm || cur.args.model;   // 草稿预览时语句来自草稿（cur.dm = 外壳给的草稿模型），色条与分类也按草稿配置
    const src = cur.source;
    if (src.type === 'none') return { sourceText: '', warn: false, note: '', mode: 'none', tabs: [], colored: false, config: null, emptyText: '', platform: false, downloadBase: null };   // 登记实现、没有版本包：语句区挂实现对象模块（paint），没有来源小字 / 子页 / 下载
    if (src.type === 'generated') {
      const d = describeGenerated(src.outputs || null, src.error, kind === 'ods');
      return { sourceText: src.draft ? DRAFT_TEXT : GENERATED_TEXT, warn: true, note: '', mode: d.mode, tabs: d.tabs, colored: kind === 'standard', config: configOf(model), emptyText: '', platform: platformGenerated(src, kind), downloadBase: null };   // 现场生成的语句没有文件，不加下载
    }
    const pkg = src.pkg;
    const d = describePackage(pkg, kind === 'custom', kind === 'ods');
    const snap = isObj(pkg.config_snapshot) ? configOf(pkg.config_snapshot) : null;
    return {
      sourceText: pkgSourceText(pkg),
      warn: false, note: pkgNote(pkg),
      mode: d.mode, tabs: d.tabs, colored: kind === 'standard' && d.mode === 'kinds' && snap !== null, config: snap, emptyText: d.tabs.length ? '' : '这个版本包里没有脚本文件。',
      platform: platformGenerated(src, kind),
      downloadBase: '/api/models/' + encodeURIComponent(String(model.id)) + '/versions/' + pkg.id + '/scripts/',   // 下载走版本包的脚本接口：<这个前缀> + encodeURIComponent(脚本名)
    };
  }

  function appendTokens(parent, toks) {
    for (const tok of toks) {
      if (tok.t === null || tok.t === 'q') { parent.appendChild(root.document.createTextNode(tok.s)); continue; }   // 带引号的标识符按普通文字显示（只在分类 / 警示里当整体用）
      const span = root.document.createElement('span');
      span.className = 'mp-sql-' + tok.t;
      span.textContent = tok.s;
      parent.appendChild(span);
    }
  }
  /** onRef（可选）：点带 data-ref="f:<名>" 的行时调用 onRef(名)；join: / src: / rule: 的行不可点击（「来源关联」页签在 C3c 才有内容）。 */
  function codeBlock(text, prov, onRef) {
    const tokLines = lexSql(text);   // 与分类用同一种扫描：跨行的字符串 / 块注释在每一行各显示一段
    const box = mark(el('div', onRef ? 'mp-sql-code mp-sql-jump' : 'mp-sql-code'), 'sql-code');   // mp-sql-jump：带字段的行可点（手形光标与悬停底色只在这种语句区里有）
    box.setAttribute('tabindex', '0');
    if (onRef) {
      box.addEventListener('click', (ev) => {
        const sel = typeof root.getSelection === 'function' ? root.getSelection() : null;
        if (sel && !sel.isCollapsed && box.contains(sel.anchorNode)) return;   // 用户正在语句区里选字（拖选之后抬起鼠标也会触发 click）：不跳转，不丢选区（双击选词时第一下单击仍会跳，已知限制）
        const node =ev.target && typeof ev.target.closest === 'function' ? ev.target.closest('.mp-sql-ln') : null;
        const ref = node && box.contains(node) ? node.getAttribute('data-ref') : null;
        if (ref && ref.startsWith('f:')) onRef(ref.slice(2), node);
      });
    }
    const frag = root.document.createDocumentFragment();
    tokLines.forEach((lineToks, i) => {
      const ln = el('div', 'mp-sql-ln');
      ln.setAttribute('data-n', String(i + 1));
      const p = prov ? prov[i] : null;
      if (p) { ln.setAttribute('data-k', p.k); if (p.ref) ln.setAttribute('data-ref', p.ref); }
      appendTokens(ln, lineToks);   // 空行不放任何文字：行号（::before 伪元素）撑起行高，复制与测试读到的文字与原文逐字相同
      frag.appendChild(ln);
    });
    box.appendChild(frag);
    return box;
  }
  function runWhenConnected(node, fn) {
    if (node.isConnected) { fn(); return; }
    Promise.resolve().then(() => { if (node.isConnected) fn(); });   // 外壳是同步地把整页接上去的：微任务执行时已经在文档里了
  }
  /** 登记一个计时器（触发后自己从登记里去掉；clearState 时没触发的一并清掉）。 */
  function later(fn, ms) { const t = setTimeout(() => { S.timers.delete(t); fn(); }, ms); S.timers.add(t); return t; }
  function cancelLater(t) { if (t !== null) { clearTimeout(t); S.timers.delete(t); } }

  /** 复制按钮（cur = 这次挂载）：只在当前子页有可复制的文本时才被创建；结果回调晚到时先核对它还算数，不算数就什么都不反馈。 */
  function copyButton(getText, cur) {
    const wrap = el('span', 'mp-sql-copywrap');
    const btn = mark(el('button', '', '复制'), 'sql-copy');
    btn.type = 'button';
    const msg = mark(el('span', 'mp-sql-msg'), 'sql-copy-msg');
    msg.setAttribute('role', 'status');
    let timer = null;   // 这个按钮上还在等的计时器：新的一次先取消旧的，计时器不会越攒越多
    let seq = 0;        // 这个按钮的点击序号：只接受最近一次点击的结果
    btn.addEventListener('click', () => {
      const my = ++seq, genAtClick = curGen();
      const flash = (ok) => {
        if (my !== seq) return;                                    // 之后又点过一次：这次的结果作废
        if (!btn.isConnected) return;                              // 按钮已不在文档里（离开了页签）
        if (S.current !== cur || genAtClick !== curGen()) return;  // 挂载已被取代 / 页面已清理或重新取数
        cancelLater(timer);
        if (ok) { btn.textContent = '已复制'; msg.textContent = ''; timer = later(() => { btn.textContent = '复制'; }, 1500); } else { btn.textContent = '复制'; msg.textContent = '复制失败，请手动选择文字'; timer = later(() => { msg.textContent = ''; }, 4000); }
      };
      try {
        const nav = root.navigator;
        if (!nav || !nav.clipboard || typeof nav.clipboard.writeText !== 'function') { flash(false); return; }
        Promise.resolve(nav.clipboard.writeText(getText())).then(() => flash(true), () => flash(false));
      } catch (e) { flash(false); }
    });
    return append(wrap, btn, msg);
  }
  /**
   * 下载按钮（cur = 这次挂载）：files = 这个子页的版本包文件 [{ name, label }]，base = 脚本接口的前缀（…/versions/<包>/scripts/）；点击经 authFetch 取 base + encodeURIComponent(脚本名) 的服务端字节，用脚本名存成文件（不拿页面里的文本凑）。
   * 失败（非 2xx / 网络错 / 读取失败）在按钮旁写「下载失败，请重试」，4 秒后消失；401 由 authFetch 交外壳登出，不写提示。每个按钮只认自己最近一次点击；结果晚到时先核对它还算数（按钮还在文档里、挂载仍是当前的、代次没变），不算数就什么都不做。
   */
  function downloadButtons(files, base, cur) {
    const wrap = el('span', 'mp-sql-copywrap');
    const msg = mark(el('span', 'mp-sql-msg'), 'sql-download-msg');
    msg.setAttribute('role', 'status');
    let timer = null;
    const nodes = files.map((f, i) => {
      const btn = mark(el('button', '', i === 0 ? '下载' : f.label), i === 0 ? 'sql-download' : 'sql-download-companion');
      btn.type = 'button';
      btn.setAttribute('data-file', f.name);
      let seq = 0;
      btn.addEventListener('click', async () => {
        const my = ++seq, genAtClick = curGen();
        const alive = () => my === seq && btn.isConnected && S.current === cur && genAtClick === curGen();
        cancelLater(timer); timer = null; msg.textContent = '';
        try {
          const res = await authFetch(base + encodeURIComponent(f.name));
          if (!alive()) return;
          if (res === null) return;
          if (!res.ok) throw new Error('下载失败');
          const blob = await res.blob();
          if (!alive()) return;
          const address = URL.createObjectURL(blob), link = root.document.createElement('a');
          link.href = address; link.download = String(f.name).replace(/[\\/\x00-\x1f\x7f]/g, '_');
          root.document.body.appendChild(link);
          try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(address), 0); }
        } catch (e) {
          if (!alive()) return;
          cancelLater(timer); msg.textContent = DOWNLOAD_FAIL_TEXT;   // 两个按钮共用提示与计时器：写提示前先取消旧计时器（否则前一个失败留下的计时器会提前清掉这次的提示）
          timer = later(() => { msg.textContent = ''; timer = null; }, 4000);
        }
      });
      return btn;
    });
    return append(wrap, ...nodes, msg);
  }

  /** 开发视角右栏的「放大 / 还原」按钮（cur.args.dev 由外壳提供：isZoomed / toggleZoom）；放大状态在外壳里，这里只改按钮文字。 */
  function zoomButton(cur) {
    const dev = cur.args.dev;
    const btn = mark(el('button', 'mp-sql-zoom', dev.isZoomed() ? '还原' : '放大'), 'sql-zoom');
    btn.type = 'button';
    btn.addEventListener('click', () => { if (S.current !== cur) return; btn.textContent = dev.toggleZoom() ? '还原' : '放大'; });
    return btn;
  }
  /**
   * 点「重试」、结果出来之后：经外壳的播报区写一句结果（cur.args.announce），并（只有焦点还在加载期间保留的语句区面板或 body 上时）移动焦点。
   * 成功 → 焦点到语句区面板（点重试时放上去的就是它，本来就在那里则不再动；等待期间落到了 body 才放回来），播报「已重新读取」；仍然失败 → 焦点到新的「重试」按钮，播报「仍然没能读取：<原因>」。重试点击之前（首次加载）不走这里，不抢焦点。
   * 入口先核对：这次挂载仍是当前的、代次没变、宿主还在文档里（不算数就什么都不做）；同一个检查传给播报函数，在它定时写入之前会再查一次（结果状态写好之后、写入之前用户切走了页签）。cur.state 仍是读取中也什么都不做。
   * 入口这一层的早退没有单独的变异：从 run 结束到这里是同一条微任务链，外部事件（切页签、清理）插不进去，所以入口核对观察不到；可观察的保证是播报写入前的再查（变异 announce-no-valid-check），
   * 宿主「是否仍在文档里」的核对整体失效另有变异 sql-host-always-connected。
   */
  function afterRetry(cur) {
    const valid = () => live(cur, cur.host);   // 这次挂载仍是当前的、代次没变、宿主还在文档里；播报在定时写入前会再查一次（结果状态写好之后用户切走了页签，这句话就不该出现）
    if (!valid()) return;
    const say = (text) => { if (typeof cur.args.announce === 'function') cur.args.announce(text, valid); };
    const a = root.document.activeElement;
    const atRest = !a || a === root.document.body || a === cur.host;   // 点了「重试」之后焦点在加载期间保留的语句区面板上：用户在等待期间把焦点移走了就不拉回来（播报照常）
    if (cur.state === 'ready') {
      say('已重新读取');
      if (atRest && a !== cur.host) cur.host.focus();   // 成功：焦点仍在面板上（宿主节点没换）不用再移；等待期间落到了 body（点了空白处）才放回面板；用户已移到别的控件上就不拉走
    } else if (cur.state === 'error') {
      say('仍然没能读取：' + cur.error);
      const again = cur.host.querySelector('[data-mp="sql-retry"]');
      if (atRest && again) again.focus();
    }
  }

  /** 登记实现、没有版本包时的语句区：挂 model-page-impl.js 的面板；代码块（行号 / 词法高亮）、复制按钮与手写脚本的常驻提示由本文件交给它，所以与「完整 SQL」其余形态是同一份渲染。 */
  function implPanel(cur) {
    return root.ModelPage.impl.mount({ model: cur.args.model, announce: cur.args.announce, manualWarn: MANUAL_WARN, renderCode: (text) => codeBlock(text, null, null), renderCopy: (getText) => copyButton(getText, cur) });
  }

  /**
   * 画出这次挂载的当前状态。整块内容都会被换成新节点：重绘之前正持有焦点的控件（放大 / 还原、子页切换、语句区……）按 data-mp 在新内容里找回同一个控件，焦点不掉到页面上
   * （例如开发视角右栏在读取中就有「放大」按钮，键盘用户在回包之前放大了，回包重绘之后还要能继续按 Enter 还原）。
   */
  function render(cur) {
    const host = cur.host;
    const a = root.document.activeElement;
    const key = a && a !== host && host.contains(a) ? a.getAttribute('data-mp') : null;
    paint(cur);
    if (key) { const again = host.querySelector('[data-mp="' + key + '"]'); if (again) again.focus(); }
  }
  /**
   * 开发视角右栏「收起」按钮（只有外壳给了 dev.closable 的 ODS 才有；DWD / DIM 的右栏没有）：点了先把放大状态还原（放大时点收起 = 先还原再收起），再交给外壳收起；
   * 收起之后焦点由外壳放到左栏的「显示脚本」按钮上。堆叠（窄窗口）时外壳不收起，样式表也把这个按钮藏起来。
   */
  function collapseButton(cur) {
    const dev = cur.args.dev;
    const btn = mark(el('button', 'mp-sql-collapse', '收起'), 'sql-collapse');
    btn.type = 'button';
    btn.setAttribute('aria-expanded', 'true');
    btn.addEventListener('click', () => {
      if (S.current !== cur || !btn.isConnected) return;
      if (dev.isZoomed()) { dev.toggleZoom(); const z = cur.host.querySelector('[data-mp="sql-zoom"]'); if (z) z.textContent = '放大'; }
      if (typeof dev.collapse === 'function') dev.collapse();
    });
    return btn;
  }
  /** 每次重画之后：开发视角、外壳声明可收起（ODS）才在头部最右加「收起」；其余视角 / 页面类型什么都不加。 */
  function paint(cur) {
    paintBody(cur);
    const dev = cur.args.dev;
    if (dev && dev.closable === true) { const hd = cur.host.querySelector('[data-mp="sql-head"]'); if (hd) hd.appendChild(collapseButton(cur)); }
  }
  function paintBody(cur) {
    const host = cur.host;
    const dev = !!cur.args.dev;
    clearNode(host);
    host.setAttribute('data-state', cur.state);
    host.setAttribute('data-source', cur.source ? cur.source.type : 'pending');
    const hd = mark(el('div', 'mp-sql-hd'), 'sql-head');
    append(hd, mark(el('span', 'mp-sql-title', titleFor(cur.args.kind, dev)), 'sql-title'));
    host.appendChild(hd);
    if (cur.state === 'loading') { if (dev) append(hd, zoomButton(cur)); append(host, mark(el('div', 'mp-sql-state', '正在读取版本包…'), 'sql-loading')); return; }
    if (cur.state === 'error') {
      if (dev) append(hd, zoomButton(cur));
      const box = mark(el('div', 'mp-sql-state'), 'sql-error');
      const retry = mark(el('button', 'mp-sql-retrybtn', '重试'), 'sql-retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;   // 这次挂载已被取代 / 页面已重新取数 / 宿主已不在文档里：不再发请求、不写缓存
        const again = run(cur);   // 同步段里已画成读取中（被点的按钮已被换掉）
        cur.host.focus();   // 点了重试之后焦点放到加载期间保留的语句区面板上（不留在 body 上）
        again.catch(() => onRunFault(cur)).then(() => afterRetry(cur));
      });
      append(box, el('span', '', cur.error), retry);
      host.appendChild(box);
      return;
    }
    const view = viewOf(cur);
    host.setAttribute('data-mode', view.mode);
    const modelKey = String(cur.args.model.id);
    let sub = S.subs.get(modelKey);
    if (!view.tabs.some((t) => t.key === sub)) sub = defaultSub(view.tabs);
    const classified = new Map();   // 这次渲染里各子页已经算过的分类结果（子页键 → 分类数组或 null）
    let located = null;   // 从「字段口径」点「SQL →」过来的定位（只在挂载后的第一次画出语句时有）：{ name, idx, why }，idx < 0 = 没有定位到，why 是提示文字
    if (cur.intent) {   // 子页先切到全量，全量里没有这个字段再试增量；都没有时：全量有可显示的文本才留在全量，否则保留当前可显示的子页；提示放在语句区上方（空态 / 生成失败之前）
      const intent = cur.intent;
      cur.intent = null;
      let hit = null;
      for (const k of ['full', 'incr']) {   // 全量命中就停，不再对增量分类；分类结果记在 classified 里，下面显示色条时直接复用
        const i = refIndex(view, k, intent.name, cur.args.model.layer, classified);
        if (i >= 0) { hit = { k, i }; break; }
      }
      if (hit) sub = hit.k; else if (showable(view, 'full')) sub = 'full';
      located = { name: intent.name, idx: hit ? hit.i : -1, why: hit ? '' : missText(view, intent.name) };
    }
    S.subs.set(modelKey, sub);
    host.setAttribute('data-sub', sub);
    const tab = view.tabs.find((t) => t.key === sub) || null;
    // 头部：标题 · 来源小字 · 图例 · 子切换 · 复制
    if (view.sourceText) {
      const srcNode = mark(el('span', view.warn ? 'mp-sql-src mp-sql-src-warn' : 'mp-sql-src', view.sourceText), 'sql-source');
      append(hd, srcNode);
      if (view.note) append(hd, mark(el('span', 'mp-sql-note', view.note), 'sql-source-note'));
    }
    if (view.noSnapshotNote && tab && tab.key === 'ddl' && !tab.error && typeof tab.text === 'string') append(hd, mark(el('span', 'mp-sql-note', NO_SNAPSHOT_NOTE), 'sql-nosnap-note'));   // ODS 的建表脚本没有字段快照（版本包 / 草稿 / 模型行，按来源）：只在当前子页是有正文的建表脚本时，来源说明旁加一句，免得把不带字段的模板当成完整建表语句；同步后置脚本子页与生成失败时不加
    const prov = view.colored && tab && (tab.key === 'full' || tab.key === 'incr') && typeof tab.text === 'string' && view.config ? (classified.has(tab.key) ? classified.get(tab.key) : safeClassify(tab.text, view.config, cur.args.model.layer)) : null;
    if (prov) { const lg = mark(el('span', 'mp-sql-legend', '色条 ⓘ'), 'sql-legend'); lg.title = view.platform ? LEGEND_TITLE : LEGEND_TITLE_MANUAL; append(hd, lg); }
    append(hd, el('span', 'mp-sql-sp'));
    if (view.tabs.length) {
      const subs = mark(el('div', 'mp-sql-subs'), 'sql-subs');
      subs.setAttribute('role', 'group'); subs.setAttribute('aria-label', '语句种类');
      for (const t of view.tabs) {
        const b = mark(el('button', t.key === sub ? 'mp-on' : '', t.label), 'sql-sub:' + t.key);
        b.type = 'button';
        b.setAttribute('aria-pressed', t.key === sub ? 'true' : 'false');
        b.addEventListener('click', () => { if (S.current !== cur) return; S.subs.set(modelKey, t.key); render(cur); });
        subs.appendChild(b);
      }
      append(hd, subs);
    }
    const copyable = !!tab && !tab.error && typeof tab.text === 'string' && tab.text !== '';   // 缺这条语句 / 生成失败 / 空态 / 空文件：没有可复制的文本，不显示复制按钮
    if (copyable) append(hd, copyButton(() => tab.text, cur));
    if (!dev && !!tab && view.downloadBase && Array.isArray(tab.files) && tab.files.length) append(hd, downloadButtons(tab.files, view.downloadBase, cur));   // 查看视角：版本包里有这个文件就有「下载」（不依赖复制：空脚本没有复制按钮、仍可下载文件）；现场生成的语句没有文件（downloadBase 为空）；开发视角右栏的可操作入口只有语句种类 / 复制 / 放大还原（U47），不加
    if (dev) append(hd, zoomButton(cur));   // 开发视角的右栏：「放大 / 还原」在头部（DWD / DIM 的右栏不可收起，它就是最右一个；ODS 的「收起」由 paint 在重画之后追加到它后面）
    // 定位没成的提示（先于空态 / 生成失败 / 警示 / 语句，缺脚本与生成失败时也能看到原因）
    if (located && located.idx < 0) append(host, mark(el('div', 'mp-sql-miss', located.why), 'sql-locate-miss'));
    // 空态 / 生成失败 / 警示 / 语句
    if (view.mode === 'none') { append(host, implPanel(cur)); return; }   // 登记实现、没有版本包：按实现对象分别展示登记源码（model-page-impl.js），不拼成一条语句
    if (!tab) { append(host, mark(el('div', 'mp-sql-state', view.emptyText || '没有可显示的语句。'), 'sql-empty')); return; }
    if (tab.error) { append(host, mark(el('div', 'mp-sql-state', '生成失败：' + tab.error), 'sql-gen-error')); return; }
    if (typeof tab.text !== 'string') { append(host, mark(el('div', 'mp-sql-state', '这个版本包里没有' + tab.label + '语句'), 'sql-empty')); return; }
    // 平台生成的视图：当前显示的文本里有可执行的 DROP TABLE（注释 / 字符串里的、删临时表的不算）才逐子页警示；手写脚本（每个子页 / 每个文件）不判 DROP TABLE，只给一句常驻提示
    if (view.platform) { if (dropsTable(tab.text)) append(host, mark(el('div', 'mp-sql-warn', '脚本含 DROP TABLE：先删后建，执行前确认'), 'sql-warn')); }
    else append(host, mark(el('div', 'mp-sql-manual', MANUAL_WARN), 'sql-warn-manual'));   // 中性提示：自己的 mp-sql-manual 样式（灰底、浅灰字），不用 DROP TABLE 警示的棕底
    if (view.ods && view.platform && tab.key === 'ddl') append(host, mark(el('div', 'mp-sql-manual', SSMS_NOTE), 'sql-ssms-note'));   // ODS 的建表脚本（平台生成时）：固定提示在 SSMS 普通模式下执行；同步后置脚本子页与手写 / 原样文件包没有
    const onRef = prov && view.platform && cur.args.goTab && !dev ? (name, node) => { if (live(cur, node)) locate(cur.args.goTab, 'fields', name, cur.args.model.id); } : null;   // 只有平台生成的、带色条的子页里带字段的行可点（手写包不可点）；点击时核对：这次挂载仍是当前的、代次没变、节点还在文档里
    const code = codeBlock(tab.text, prov, onRef);
    host.appendChild(code);
    const onceKey = modelKey + ':' + tab.key;
    if (located && located.idx >= 0) {   // 定位：高亮那一行、滚到可视区上三分之一处、标题旁「已定位」约 1.3 秒后消失；定位本身就是这次的「首次滚动」，不再另滚到第一个 SELECT
      runWhenConnected(host, () => {
        if (S.current !== cur) return;   // 挂载已被清理（clearState）取代：定位不生效
        S.shown.add(onceKey);
        const ln = code.children[located.idx];
        if (!ln) return;
        ln.classList.add('mp-sql-hl');
        code.scrollTop += ln.getBoundingClientRect().top - code.getBoundingClientRect().top - code.clientHeight / 3;
        code.setAttribute('data-scroll', 'locate');
        const title = hd.querySelector('[data-mp="sql-title"]');
        const tip = mark(el('span', 'mp-sql-located', '已定位'), 'sql-located');
        tip.setAttribute('role', 'status');
        hd.insertBefore(tip, title ? title.nextSibling : null);
        later(() => { if (tip.parentNode) tip.parentNode.removeChild(tip); }, 1300);
      });
    } else if ((tab.key === 'full' || tab.key === 'incr') && !S.shown.has(onceKey)) {   // 首次打开某个模型的全量 / 增量：从第一个 SELECT 读起；之后切换回来回到顶部
      runWhenConnected(host, () => {   // 滚动真的执行了才记「已显示过」：宿主不在文档里（离开页签后回包才到）就不记，下次显示时再滚
        S.shown.add(onceKey);
        const target = Array.from(code.children).find((n) => /^\s*SELECT\b/.test(n.textContent));
        if (target) code.scrollTop += target.getBoundingClientRect().top - code.getBoundingClientRect().top - 60;
        code.setAttribute('data-scroll', target ? 'select' : 'top');
      });
    }
  }
  function safeClassify(text, config, layer) { try { return classifyLines(text, config, layer); } catch (e) { return null; } }
  /** 某个子页（key）的语句里这个字段的定位行号（locateField：最终输出投影里的第一行；识别不出最终投影时退回最后一个 f:<名> 行）；不是平台生成的视图 / 没有色条 / 没有这个子页或文本 / 没有这个字段都返回 -1。 */
  function refIndex(view, key, name, layer, classified) {
    const t = view.tabs.find((x) => x.key === key);
    if (!view.platform || !view.colored || !t || typeof t.text !== 'string' || !view.config) return -1;   // 只有平台生成的视图才支持按字段定位
    if (!classified.has(key)) classified.set(key, safeClassify(t.text, view.config, layer));
    return locateField(t.text, classified.get(key), layer, key, name).idx;
  }
  /** 这个子页有可显示的语句文本（不是缺这条语句、不是生成失败、不是空文本）。 */
  const showable = (view, key) => { const t = view.tabs.find((x) => x.key === key); return !!t && !t.error && typeof t.text === 'string' && t.text !== ''; };
  const MISS_MANUAL = '这个版本包不是平台生成的，不支持按字段定位';
  const MANUAL_WARN = '手写脚本，执行前请自行检查是否删表';
  const MISS_NO_SCRIPT = '这个版本包里没有全量和增量语句，无法定位';
  const MISS_GEN_FAIL = '语句生成失败，无法定位';
  /** 定位没成时的提示：不是平台生成的包（有子页可看）→ 不支持按字段定位；没有全量与增量语句 → 无法定位（生成失败时写生成失败）；其余（有语句、没有这个字段）→ 在语句里没有找到 <名>。 */
  function missText(view, name) {
    if (!view.platform && view.tabs.length) return MISS_MANUAL;
    if (!showable(view, 'full') && !showable(view, 'incr')) return view.tabs.some((t) => t.error) ? MISS_GEN_FAIL : MISS_NO_SCRIPT;
    return '在语句里没有找到 ' + name;
  }

  /**
   * run 抛出的异常（挂载与重试共用）：先做与正常回包同样的核对——这次挂载仍是当前的；第一个 await 之后抛的，代次也没变、宿主还在文档里（不算数就什么都不画，也不改状态）；
   * 第一个 await 之前（同步段）就抛的，宿主可能还没接进文档（外壳随后同步接入），只核对挂载，错误照常显示。
   */
  function onRunFault(cur) {
    if (S.current !== cur) return;
    if (cur.awaited && !(cur.gen === curGen() && cur.host.isConnected)) return;
    cur.state = 'error'; cur.error = '页面渲染出错，请重试。'; render(cur);
  }

  // ---- 草稿预览（#121 C3d-1，方案 §3.7.3 :452）：开发视角右栏有草稿修改时用草稿现场生成（同一个生成器），来源小字写「草稿预览，尚未保存为版本」；
  //      草稿模型由外壳经 args.dev.draftModel() 给出（没有修改返回 null），不碰版本包缓存与 sourceFor 的契约；生成失败走既有的「生成失败：…」页内提示
  const draftModelOf = (cur) => { const d = cur.args.dev; if (!d || typeof d.draftModel !== 'function') return null; try { return d.draftModel() || null; } catch (e) { return null; } };
  function draftGenerated(dm) { try { return { outputs: generateFor(dm, root.ModelScriptGen) }; } catch (e) { return { error: String(e && e.message ? e.message : e) }; } }
  function applyDraft(cur, dm) {
    const g = draftGenerated(dm);
    cur.dm = dm;
    cur.source = { type: 'generated', outputs: g.outputs || null, error: g.error || '', draft: true };
    cur.state = 'ready';
    render(cur);
  }
  /** 草稿变了（外壳 / 草稿模块在节流之后调用）：当前挂载是开发视角右栏且仍有效，按最新草稿重画；草稿没有修改了（取消 / 保存之后）就回到原来的来源。 */
  function refreshDraft() {
    const cur = S.current;
    if (!cur || !cur.args.dev || !cur.host.isConnected || cur.gen !== curGen()) return;
    const dm = draftModelOf(cur);
    if (dm) { applyDraft(cur, dm); return; }
    if (cur.dm) { cur.dm = null; run(cur).catch(() => onRunFault(cur)); }
  }
  /** 解析来源并画出来：版本包要取数（异步），现场生成是同步的。 */
  async function run(cur) {
    const model = cur.args.model, kind = baseKind(cur.args.kind);
    cur.awaited = false;   // 还没越过第一个 await（onRunFault 按它区分同步段 / 异步段的异常）
    const core = coreOf();
    const dm = draftModelOf(cur);
    if (dm) { applyDraft(cur, dm); return; }   // 开发视角右栏、有草稿修改：用草稿现场生成（不看版本包，不写缓存）
    cur.dm = null;
    if (!core.hasValue(model.current_package_id)) {
      if (kind === 'custom') { cur.source = { type: 'none' }; cur.state = 'ready'; render(cur); return; }
      const g = generatedFor(model);
      cur.source = { type: 'generated', outputs: g.outputs || null, error: g.error || '' };
      cur.state = 'ready'; render(cur);
      return;
    }
    const vid = core.positiveId(model.current_package_id);
    if (vid === null) { cur.state = 'error'; cur.error = '版本包编号不合法。'; render(cur); return; }
    cur.state = 'loading'; render(cur);
    cur.awaited = true;
    const res = await requestPackage(model.id, vid);
    if (cur.gen !== curGen() || S.current !== cur) return;   // 应用结果之前再核对一次：这次挂载已被取代（重新取数）就不画
    if (cur.dm) return;   // 版本包在途时用户改了草稿：右栏已经改成草稿预览，晚到的版本包不能盖掉它（缓存已经写过）
    if (!cur.host.isConnected) return;   // 宿主已不在文档里（版本包在途时离开了「完整 SQL」页签）：不画；缓存已经写过，下次挂载直接从缓存画
    if (res.stale || res.unauthorized) return;
    if (res.error) { cur.state = 'error'; cur.error = res.error; render(cur); return; }
    cur.source = { type: 'package', pkg: res.pkg }; cur.state = 'ready'; render(cur);
  }

  /**
   * 外壳调用：args = { model, kind, goTab?, announce?, dev? }（kind 是 core.classify 的结果：standard / custom，ODS 的页面类型是 ods / odscustom）。返回根元素，内容随取数结果自己更新。
   * 标题：DWD / DIM 查看视角「完整 SQL」、开发视角「完整语句」；ODS（两种页面类型）查看视角「脚本」、开发视角「脚本预览」（titleFor）。
   * dev（#121 C3b-4）：有它就是开发视角右栏（标题见上）——头部有「放大 / 还原」按钮（dev.isZoomed / dev.toggleZoom 由外壳提供；ODS 另有「收起」，dev.closable / dev.collapse），语句行不可点（本提交不跳转，也没有手形光标）；
   * 来源、缓存、代次闸门、渲染都与查看视角「完整 SQL」是同一份代码，不复制。announce（外壳的结果播报函数）供「重试」之后写一句结果。
   */
  function mount(args) {
    const host = mark(el('div', args.dev ? 'mp-sql mp-sql-dev' : 'mp-sql'), 'sql');
    host.setAttribute('tabindex', '-1');   // 重试成功后焦点放到语句区面板上（不进 Tab 顺序）
    host.setAttribute('data-variant', args.dev ? 'dev' : 'view');
    const cur = { host, args, gen: curGen(), state: 'loading', source: null, error: '', awaited: false, intent: takeLocate('sql', args.model.id) };   // 从「字段口径」跳过来时带着定位意图，取走即清
    S.current = cur;
    host.setAttribute('data-state', 'loading');
    run(cur).catch(() => onRunFault(cur));
    return host;
  }

  return Object.freeze({
    DICT_TABLE, REQUIRED_GEN, REQUIRED_ODS, LEGEND_TITLE,
    generateFor, describeGenerated, describePackage, defaultSub, kindOfFileName, ddlWithCompanion, platformGenerated,
    classifyLines, categoryMap, lexSql, lexFlat, splitLines, maskLines, normLine, dropsTable,
    outputSpan, locateField,
    sourceFor, locate, setLocate, takeLocate, peekLocate,
    mount, resetForClear, peekCache, whenIdle, refreshDraft, invalidateGenerated,
  });
});

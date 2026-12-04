// ==================== 模型页：ODS 查看视角的「来源」「字段对照」两个页签（来源链 / 下游引用 / 实现与一致性 / 字段表）====================
// #121 C4d：新模型页（Model_Workbench.html）里 ODS（页面类型 ods 与 odscustom）的页签内容；在 model-page-history.js 之后、model-page-draft.js 之前加载；取用 ModelPage.sources（实现与一致性卡、卡片外壳、关系回包校验）与 ModelPage.core（同步方式的文字）。
// 「脚本」页签不在这里：它是 model-page-sql.js 的 ODS 分支（kind 传 ods）；这里只放 ODS 的纯逻辑（snapshotOf / columnRows / summaryOf / filterRows / typeText）与两个页签的挂载。
// 写法：UMD。浏览器里只往 window.ModelPage.ods 上挂东西；node 里 require 得到同一份对外函数（纯逻辑部分不碰 DOM、不取数，供 scripts/verify-model-page-sql.js 与浏览器套件直接调用）。
//   · 字段快照与说明来自模型行的 ods_config（source_columns_snapshot / column_notes）；ods_config 是对象就用，是字符串就只 JSON.parse 一次（结果必须是普通对象，双重编码的字符串按没有配置），
//     与生成器 generateODSDDLForModel 和服务端同一口径：读的一端、写的一端、生成的一端对「有没有字段快照」的结论必须一致；
//   · 快照里读不出来的元素（不是对象、列名不是非空字符串、data_type 不是字符串）不出行，个数记在 snapshotOf 的 unreadable 里，页面三处（来源链、字段对照摘要、开发视角状态行）用同一句提醒；
//   · 「主键不建」（pkNotBuilt）与「审计三行的类型与可空」（AUDIT_ROWS）是页面上的第二份写法，口径钉在生成器上（scripts/verify-model-page-sql.js 逐行对生成器输出）；
//   · 类型列的文字（typeText）与生成器 generateODSDDLForModel 写进建表脚本的类型是同一口径（长度、精度、小数位不是整数时页面按没有处理，与生成器原样拼不同；这类数据保存时服务端会拒绝）：不带括号的 VARCHAR / NVARCHAR / CHAR / NCHAR 拼长度（-1 写 MAX），DECIMAL / NUMERIC 拼精度与小数位（缺省 18, 0），
//     BINARY / VARBINARY 按 max_length 补长度（VARBINARY 的 -1 写 MAX），TIMESTAMP / ROWVERSION 显示成 BINARY(8)（源类型保留在 sourceType 里，页面在类型下面写「源：…」），其余原样大写；scripts/verify-model-page-sql.js 把两者钉在一起，生成器改了这里要跟着改；
//   · 「来源」页签：来源链（源系统 → 源表 → 同步 → 本表）、下游引用、实现与一致性（与 DWD / DIM「来源关联」同一个卡，ModelPage.sources.implCard）；取数 GET /api/models/:id/relations 与 GET /api/source-systems（只影响源系统中文名，失败时只显示代码）；
//     同一代次内读到的结果缓存、在途请求共用；每个 await 之后、应用结果之前核对代次与挂载；401 由 authFetch 交外壳登出，这里不画；
//   · 「字段对照」页签：只读模型行（不取数）；搜索词与筛选按模型记在内存里（切走再回来还在，clearState 时清掉）；
//   · DOM 一律 createElement + textContent，列名 / 注释 / 说明 / 表名 / 源系统名当文字，不当标签；
//   · #121 C4e 起另有开发视角两步（model-page-ods-steps.js）共用的纯函数与字段表：normalizeColumns（取源表结构回包 → 快照，problems 只收集不拦）、diffSnapshots、pruneNotes、snapshotsEqual、noteText / flatText、loadSourceNames；
//     字段表 mountColumns 多收一个 editor（{ model(), setNote(列名, 原文) }）：有它时「ODS 说明」列是输入框（事件代理、输入只更新草稿与计数不重画表格、条件变化的行等焦点离开再排），没有它就是原来的只读表格。
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.ModelPage = root.ModelPage || {};
    root.ModelPage.ods = api;
    if (typeof root.ModelPage.registerCleanup === 'function') root.ModelPage.registerCleanup(api.resetForClear);
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ---------------------------------------------------------------- 常量
  // 审计三行：类型与可空是生成器 generateODSDDLWithColumns 写进建表脚本的（model-script-gen.js 的 dw_load_ts DATETIME NOT NULL / dw_src_sys VARCHAR(50) NOT NULL / dw_batch_id VARCHAR(50) NULL），注释同它的审计字段注释；verify-model-page-sql.js 逐行对生成器输出
  const AUDIT_ROWS = Object.freeze([
    Object.freeze({ name: 'dw_load_ts', type: 'DATETIME', nullable: false, note: '数据加载时间' }),
    Object.freeze({ name: 'dw_src_sys', type: 'VARCHAR(50)', nullable: false, note: '来源系统标识' }),
    Object.freeze({ name: 'dw_batch_id', type: 'VARCHAR(50)', nullable: true, note: 'ETL批次号' }),
  ]);
  const FILTERS = Object.freeze(['all', 'nocomment', 'noted']);
  const FILTER_LABEL = Object.freeze({ all: '全部', nocomment: '源库无注释', noted: '已补充说明' });
  const SEARCH_PLACEHOLDER = '搜字段名、注释或说明';
  const NO_SNAPSHOT_TEXT = '还没有字段快照。在开发视角的「来源登记」里获取源表结构并保存版本后，这里会列出字段。';
  const NO_MATCH_TEXT = '没有匹配的字段';
  const CHAIN_NOTE = '贴源复制，不做过滤和加工；另加 3 个审计字段（加载时间、来源系统、批次号）。';
  const NOTE_PLACEHOLDER_SOURCE = '不填则沿用源库注释';
  const NOTE_PLACEHOLDER_NONE = '源库没有注释，建议补一句';
  const NO_FILL_TEXT = '未填写';
  const NO_SYNC_TASK_TEXT = '未登记同步任务';
  const NO_SNAPSHOT_SUB = '还没有字段快照';
  const NO_PK_TEXT = '没有主键';
  const NO_SOURCE_COMMENT_TEXT = '源库无注释';
  const AUDIT_SOURCE_TEXT = '平台自动添加';
  const DASH = '—';
  const CHAR_TYPES = Object.freeze(['VARCHAR', 'NVARCHAR', 'CHAR', 'NCHAR']);
  const DEC_TYPES = Object.freeze(['DECIMAL', 'NUMERIC']);
  // 页面用到的 ModelPage.sources 导出名与文案常量（外壳的依赖检查按这两个清单核对）
  const REQUIRED_SOURCES = Object.freeze(['implCard', 'card', 'validRelations']);
  const REQUIRED_SOURCES_TEXT = Object.freeze(['NO_DOWNSTREAM_TEXT', 'DOWNSTREAM_HINT']);

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  /** 同一页里「来源关联」模块的导出：浏览器里是 window.ModelPage.sources，node 里 require 同一份文件。 */
  function sourcesDep() {
    if (root && root.ModelPage && root.ModelPage.sources) return root.ModelPage.sources;
    if (typeof require === 'function') return require('./model-page-sources.js');
    throw new Error('缺少 model-page-sources.js');
  }

  // ---------------------------------------------------------------- 纯逻辑
  /** 快照里的一个元素读得出来：是对象、列名是非空字符串、data_type 是字符串（页面只为这样的元素出行；服务端保存时拒绝其余的，只有直接改库才会出现）。 */
  const isReadable = (c) => isObj(c) && typeof c.column_name === 'string' && c.column_name.trim() !== '' && typeof c.data_type === 'string';
  /**
   * 模型行 → { columns, notes, unreadable }：columns 是 ods_config.source_columns_snapshot（非空数组才算有快照，否则 null；元素原样，含读不出来的），notes 是 column_notes（对象，没有就是空对象），
   * unreadable 是 columns 里读不出来的元素个数（没有快照为 0）。
   * ods_config 是对象就用；是字符串就 JSON.parse 一次，结果必须是普通对象，否则按没有配置（columns: null、notes: {}）：双重编码的字符串解析一次还是字符串，不认——
   * 与生成器 generateODSDDLForModel 和服务端同一口径（只解析一次）。传 { ods_config: 对象 } 也可以（开发视角用草稿里的配置对象）。
   */
  function snapshotOf(model) {
    let cfg = model ? model.ods_config : null;
    if (typeof cfg === 'string') { try { cfg = JSON.parse(cfg); } catch (e) { cfg = null; } }
    if (!isObj(cfg)) cfg = null;
    const snap = cfg && Array.isArray(cfg.source_columns_snapshot) && cfg.source_columns_snapshot.length > 0 ? cfg.source_columns_snapshot : null;
    return { columns: snap, notes: cfg && isObj(cfg.column_notes) ? cfg.column_notes : {}, unreadable: snap ? snap.filter((c) => !isReadable(c)).length : 0 };
  }
  /**
   * 生成器「类型补全」那一步（generateODSDDLForModel 里 merged.data_type 的改写）：不带括号的 BINARY / VARBINARY 按 max_length 补长度，TIMESTAMP / ROWVERSION → BINARY(8)，其余原样（不改大小写）；
   * col 不是对象、data_type 不是字符串时给 null。typeText 与 pkNotBuilt 共用它，不写第二份。
   */
  function completedType(col) {
    if (!isObj(col) || typeof col.data_type !== 'string') return null;
    const len = col.max_length;
    const positive = Number.isInteger(len) && len >= 1;
    const given = col.data_type.toUpperCase();
    if (given === 'BINARY' && positive) return 'BINARY(' + len + ')';
    if (given === 'VARBINARY' && len === -1) return 'VARBINARY(MAX)';
    if (given === 'VARBINARY' && positive) return 'VARBINARY(' + len + ')';
    if (given === 'TIMESTAMP' || given === 'ROWVERSION') return 'BINARY(8)';
    return col.data_type;
  }
  /**
   * 给人看的类型文字，与生成器 generateODSDDLForModel 写进建表脚本的类型同一口径（见文件头）。col 不是对象、data_type 不是字符串时给空串（不抛错）。
   * 先做生成器「类型补全」那一步（completedType），再做既有函数的拼长度 / 精度那一步；长度、精度、小数位必须是整数才拼，不是整数按没有（字符类型不带括号，精度写 18、小数位写 0），不靠 String() 兜底。
   */
  function typeText(col) {
    let t = completedType(col);
    if (t === null) return '';
    t = t.toUpperCase();
    if (CHAR_TYPES.includes(t)) {
      if (col.max_length === -1) t += '(MAX)';
      else if (Number.isInteger(col.max_length)) t += '(' + col.max_length + ')';
    } else if (DEC_TYPES.includes(t)) {
      const p = Number.isInteger(col.precision) && col.precision ? col.precision : 18;
      const s = Number.isInteger(col.scale) && col.scale ? col.scale : 0;
      t += '(' + p + ', ' + s + ')';
    }
    return t;
  }
  const typeBase = (t) => String(t).replace(/\(.*$/, '').trim().toUpperCase();
  const controlRun = /[\x00-\x1f\x7f\u0085\u2028\u2029]+/g;   // 与生成器清洗注释用的控制字符集合一致
  const controlAny = new RegExp(controlRun.source);   // 判断「含不含」用：从 controlRun 派生、不带全局标志（带 g 的 test() 有状态）
  /**
   * 字段对照的行（快照里读得出来的每个元素一行，顺序不变；读不出来的元素——不是对象、列名不是非空字符串、data_type 不是字符串——不出行，个数在 snapshotOf().unreadable 里）：{ name, type, sourceType, pk, nullable, sourceComment, note, effective }。
   *   type = typeText；sourceType = 快照里的源类型原文，只在类型的「名字」被换掉时有（TIMESTAMP / ROWVERSION 显示成 BINARY(8)）才给，其余为 null（varchar 变成 VARCHAR(50) 不算换名字）；
   *   pk = 主键列（is_primary_key 为真值，与生成器 model-script-gen.js 建主键约束时按真值筛主键列同一口径；「建表脚本是否真的建主键」另见 pkNotBuilt）；nullable = 生成器只认 is_nullable === 'YES'；
   *   sourceComment = 源库注释原文（不是字符串当没有）；note = column_notes 里这一列的说明原文（去空白后为空算没写，给空串）；
   *   effective = 脚本里实际用的注释（说明去空白后非空就用说明，否则用源库注释；控制字符换成空格并去首尾空白，与生成器同口径）。
   */
  function rowsOfSnapshot(snap) {
    const { columns, notes } = snap;
    if (!columns) return [];
    const rows = [];
    for (const col of columns) {
      if (!isReadable(col)) continue;
      const name = col.column_name;
      const type = typeText(col);
      const sourceComment = typeof col.column_comment === 'string' ? col.column_comment : '';
      const noteRaw = hasOwn(notes, name) && typeof notes[name] === 'string' ? notes[name] : '';
      const note = noteRaw.trim() === '' ? '' : noteRaw;
      const effective = (note !== '' ? note.trim() : sourceComment).replace(controlRun, ' ').trim();
      rows.push({
        name, type,
        sourceType: col.data_type !== '' && typeBase(col.data_type) !== typeBase(type) ? col.data_type : null,
        pk: !!col.is_primary_key,
        nullable: col.is_nullable === 'YES',
        sourceComment, note, effective,
      });
    }
    return rows;
  }
  function columnRows(model) { return rowsOfSnapshot(snapshotOf(model)); }
  const NO_PK_TYPES = Object.freeze(['TEXT', 'NTEXT', 'IMAGE', 'XML', 'GEOGRAPHY', 'GEOMETRY']);
  /**
   * 让建表脚本不建主键的那些主键列的列名（没有则空数组）。判定与生成器 generateODSDDLForModel 的第 3 步同一口径（model-script-gen.js「主键含大对象 / MAX 形态的列」）：
   * is_primary_key 严格是 true 或 1 的列，做过类型补全（completedType）之后类型是大对象类型（TEXT / NTEXT / IMAGE / XML / GEOGRAPHY / GEOMETRY，括号前的名字）、或写成 (MAX)、或是 VARCHAR / NVARCHAR 且 max_length 为 -1；
   * 只要有一列这样，生成器把全部列的主键标记去掉，脚本最前面加一行注意（所以返回非空 ⇔ 建表脚本首行有那句说明）。列名读不出来的列写「第 N 个字段」。
   * 注意与 columnRows 的 pk 口径不同：这里是生成器 blocked 判定的严格口径（true / 1），pk 是生成器建主键约束时的真值口径；scripts/verify-model-page-sql.js 两处都对生成器输出钉住。
   */
  function pkNotBuiltOf(columns) {
    if (!Array.isArray(columns)) return [];
    const out = [];
    columns.forEach((col, i) => {
      if (!isObj(col) || (col.is_primary_key !== true && col.is_primary_key !== 1)) return;
      const t = completedType(col);
      if (t === null) return;
      const upper = t.toUpperCase();
      const blocked = NO_PK_TYPES.includes(upper.replace(/\(.*$/, '')) || /\(MAX\)$/.test(upper) || ((upper === 'VARCHAR' || upper === 'NVARCHAR') && col.max_length === -1);
      if (blocked) out.push(typeof col.column_name === 'string' && col.column_name.trim() !== '' ? col.column_name : '第 ' + (i + 1) + ' 个字段');
    });
    return out;
  }
  function pkNotBuilt(model) { return pkNotBuiltOf(snapshotOf(model).columns); }
  const unreadableText = (n) => '字段快照里有 ' + n + ' 个元素读不出来，建表脚本可能生成失败；请到开发视角重新获取源表结构';
  /** 「主键 a, b」；有建表脚本不建主键的主键列时后面加一句说明；没有主键写「没有主键」。 */
  function pkPhrase(pk, notBuilt) {
    if (!pk.length) return NO_PK_TEXT;
    return '主键 ' + pk.join(', ') + (notBuilt.length ? '（' + notBuilt.join(', ') + ' 是大对象或 MAX 类型，建表脚本不建主键）' : '');
  }
  /**
   * 模型行的快照信息，一次算好（来源链源表节点、字段对照摘要行、开发视角状态行共用，三处的说法同源）：
   *   { snap: snapshotOf 的结果, rows: columnRows, sum: summaryOfRows(rows), notBuilt: pkNotBuilt, pkText: 「主键 …」那一段（含主键不建的提示）, unreadable: 读不出来的元素个数, warn: 读不出来的提醒（没有则 null） }。
   * rows 为空而 snap.columns 非空 = 快照里的元素都读不出来：这时 head 为 null，页面只写 warn，不写「0 个字段」也不写「还没有字段快照」。
   */
  function snapshotInfo(model) {
    const snap = snapshotOf(model);
    const rows = rowsOfSnapshot(snap);
    const sum = summaryOfRows(rows);
    const notBuilt = pkNotBuiltOf(snap.columns);
    return { snap, rows, sum, notBuilt, pkText: pkPhrase(sum.pk, notBuilt), unreadable: snap.unreadable, warn: snap.unreadable > 0 ? unreadableText(snap.unreadable) : null };
  }
  /** 「共 N 个字段 · 主键 …」（开发视角状态行与字段对照摘要行的开头）；没有可显示的字段时 null。 */
  const headText = (info) => (info.rows.length ? '共 ' + info.sum.total + ' 个字段 · ' + info.pkText : null);
  /** 摘要：{ total, pk: [主键列名], noSourceComment: 源库没有注释的列数（空白算没有）, noted: 已补充说明的列数 }。 */
  function summaryOf(model) { return summaryOfRows(columnRows(model)); }
  function summaryOfRows(rows) {
    return {
      total: rows.length,
      pk: rows.filter((r) => r.pk).map((r) => r.name),
      noSourceComment: rows.filter((r) => r.sourceComment.trim() === '').length,
      noted: rows.filter((r) => r.note !== '').length,
    };
  }
  /** 筛选 + 搜索：filter 是 all / nocomment（源库无注释）/ noted（已补充说明），不认识的当 all；搜索词去首尾空白、不区分大小写，对「列名 + 源库注释 + 说明」做包含匹配。 */
  function filterRows(rows, filter, needle) {
    const q = str(needle).trim().toLowerCase();
    return rows.filter((r) => {
      if (filter === 'nocomment' && r.sourceComment.trim() !== '') return false;
      if (filter === 'noted' && r.note === '') return false;
      return !q || (r.name + '\n' + r.sourceComment + '\n' + r.note).toLowerCase().indexOf(q) >= 0;
    });
  }

  // ---------------------------------------------------------------- 纯逻辑（#121 C4e）：取源表结构回包的归一、两份快照的比较、说明的清理
  const MAX_SOURCE_COLUMNS = 1021;   // 与服务端保存校验的上限同值（prepare-output.js MAX_SOURCE_COLUMNS）；只用来提示，不拦
  const AUDIT_NAMES = Object.freeze(AUDIT_ROWS.map((a) => a.name));
  const NOTE_MAX = 500;
  const NAME_MAX = 128;   // 与服务端保存校验的列名长度上限同值（prepare-output.js，按 String.length 计）；只用来提示，不拦
  const intOrNull = (v) => (typeof v === 'number' && Number.isInteger(v) ? v : null);
  const flag = (v) => v === true || v === 1;
  const labelOf = (v) => Array.from(str(v).replace(controlRun, ' ')).slice(0, 60).join('');   // 提示里的列名：控制字符换空格、截到 60 个码点
  const setOwn = (o, k, v) => { Object.defineProperty(o, k, { value: v, enumerable: true, writable: true, configurable: true }); return o; };   // 列名可以叫 __proto__：不走赋值语句
  /**
   * 取源表结构接口（GET /api/db-connections/table-columns）的 columns → 快照：{ columns, problems }。
   * 每列固定八个键：column_name / data_type（原样）、max_length / precision / scale（整数才留，其余写 null）、is_nullable（原样）、is_primary_key / is_identity（true 或 1 → true，其余 false）；
   * 另有两个有值才带的键：column_comment（非空字符串才带）、source_data_type（字符串才带）；column_default 等其余键丢掉。
   * 回包里不是对象的元素：本函数跳过并记一条提示（纯函数行为不变）；页面（doFetch）在调用前先判断，回包的 columns 里只要有一个元素不是对象就按「回包不完整」处理、不拿缺了列的快照覆盖草稿。
   * problems：保存时服务端一定会拒绝的情形，只收集、不拦（页面照样写草稿）：列名不是字符串或为空、列名含控制字符（与服务端同一个字符集合）或超过 128 个字符、data_type 不是字符串、is_nullable 不是 'YES' / 'NO'、主键列可空、列数超过上限、列名不区分大小写重复、与三个审计字段重名。
   * 不复制服务端的类型表：类型写法合不合规由保存时服务端说了算。
   */
  function normalizeColumns(rawColumns) {
    const list = Array.isArray(rawColumns) ? rawColumns : [];
    const columns = [];
    list.forEach((raw) => {
      if (!isObj(raw)) return;
      const col = {
        column_name: raw.column_name,
        data_type: raw.data_type,
        max_length: intOrNull(raw.max_length),
        precision: intOrNull(raw.precision),
        scale: intOrNull(raw.scale),
        is_nullable: raw.is_nullable,
        is_primary_key: flag(raw.is_primary_key),
        is_identity: flag(raw.is_identity),
      };
      if (typeof raw.column_comment === 'string' && raw.column_comment !== '') col.column_comment = raw.column_comment;
      if (typeof raw.source_data_type === 'string') col.source_data_type = raw.source_data_type;
      columns.push(col);
    });
    return { columns, problems: judgeSnapshot(list).map(issueText) };   // 判定在 judgeSnapshot：获取之后的提示与第 4 步检查清单读同一份，不各写一遍
  }
  /**
   * 快照（或取源表结构的原始回包）里「保存时服务端一定会拒绝」的几类情形（只判下面列的这几类，不是服务端校验的全集），按列顺序列出：[{ kind, i, name, first?, count? }]（i 是元素下标，name 是列名，读不出来时 null）。
   * kind：tooMany（超过 1021 列，count = 个数，排在最前）/ notObject（元素不是对象）/ badName（列名不是字符串或为空）/ badNameChars（列名含控制字符或超过 128 个字符）/ duplicate（列名不区分大小写重复，first = 先出现的那个列名）/
   * audit（与三个审计字段重名）/ dataType（data_type 不是字符串）/ nullable（is_nullable 不是 YES / NO）/ pkNullable（主键列可空；is_primary_key 按 true 或 1 认，与 flag 同一口径）。
   * 其余（类型写法、max_length / precision / scale 的数值范围、说明的长度与控制字符等）不在这里判，由保存时服务端的文字说明（页面不复制服务端的类型表与数值规则）。
   * 另有一类「主键标记不合规」（is_primary_key 不是 true / false / 0 / 1）**不在这里**：它作用在存下来的快照上（snapshotErrors），而这个函数也作用在取源表结构的原始回包上——回包里的这个值要先经 normalizeColumns 归一成布尔，在这里判会把正常回包都报成问题。
   * 纯函数，不读界面；normalizeColumns 的 problems 与检查清单的错误项都从它出（issueText 是同一句话的文字）。
   */
  function judgeSnapshot(list) {
    const arr = Array.isArray(list) ? list : [];
    const issues = [];
    const seen = new Map();
    if (arr.length > MAX_SOURCE_COLUMNS) issues.push({ kind: 'tooMany', i: -1, name: null, count: arr.length });
    arr.forEach((raw, i) => {
      if (!isObj(raw)) { issues.push({ kind: 'notObject', i, name: null }); return; }
      const nameOk = typeof raw.column_name === 'string' && raw.column_name.trim() !== '';
      const name = nameOk ? raw.column_name : null;
      if (!nameOk) issues.push({ kind: 'badName', i, name });
      else {
        if (name.length > NAME_MAX || controlAny.test(name)) issues.push({ kind: 'badNameChars', i, name });   // 服务端对它的报错不指名列
        const key = name.toLowerCase();
        if (seen.has(key)) issues.push({ kind: 'duplicate', i, name, first: seen.get(key) });
        else seen.set(key, name);
        if (AUDIT_NAMES.includes(key)) issues.push({ kind: 'audit', i, name });
      }
      if (typeof raw.data_type !== 'string') issues.push({ kind: 'dataType', i, name });
      if (raw.is_nullable !== 'YES' && raw.is_nullable !== 'NO') issues.push({ kind: 'nullable', i, name });
      if (flag(raw.is_primary_key) && raw.is_nullable !== 'NO') issues.push({ kind: 'pkNullable', i, name });
    });
    return issues;
  }
  /** judgeSnapshot 一条的文字（获取源表结构之后列在问题说明里的那些句子）；另有 pkFlag（主键标记不合规）、idFlag（自增标记不合规）两条，它们只由 snapshotErrors（经 badFlags）产生（见那里的说明），不在 judgeSnapshot 里。 */
  function issueText(is) {
    const who = is.name !== null ? '字段「' + labelOf(is.name) + '」' : '第 ' + (is.i + 1) + ' 个字段';
    switch (is.kind) {
      case 'tooMany': return '字段共 ' + is.count + ' 个，超过上限 ' + MAX_SOURCE_COLUMNS + ' 个，保存时会被拒绝';
      case 'notObject': return '第 ' + (is.i + 1) + ' 个字段不是对象，已跳过';
      case 'badName': return '第 ' + (is.i + 1) + ' 个字段的列名不是字符串或为空，保存时会被拒绝';
      case 'badNameChars': return who + '的列名含控制字符或超过 ' + NAME_MAX + ' 个字符，保存时会被拒绝';
      case 'duplicate': return who + '与「' + labelOf(is.first) + '」列名重复（不区分大小写），保存时会被拒绝';
      case 'audit': return who + '与平台追加的审计字段重名，保存时会被拒绝';
      case 'dataType': return who + '的 data_type 不是字符串，保存时会被拒绝';
      case 'nullable': return who + '的 is_nullable 不是 YES / NO，保存时会被拒绝';
      case 'pkNullable': return (is.name !== null ? '主键字段「' + labelOf(is.name) + '」' : '第 ' + (is.i + 1) + ' 个主键字段') + '可空，保存时会被拒绝';
      case 'pkFlag': return who + '的 is_primary_key 不是 true / false / 0 / 1，保存时会被拒绝；重新获取源表结构可以修复';
      case 'idFlag': return who + '的 is_identity 不是 true / false / 0 / 1，保存时会被拒绝；重新获取源表结构可以修复';
      default: return '';
    }
  }
  /**
   * 第 4 步检查清单用的归类（判定是 judgeSnapshot 那一份，外加两类只作用在存下来的快照上的「主键标记不合规」「自增标记不合规」）：{ tooMany: 个数或 null, duplicates: [列名], audit: [列名], other: [句子] }。
   * duplicates 每个列名只列一次（取先出现的写法，不分大小写）、audit 同；other 是别的几类（列名读不出来、含控制字符或过长、data_type 不是字符串、is_nullable 不对、主键列可空、元素不是对象、主键标记不合规、自增标记不合规），句子取 issueText（元素不是对象改写成「保存时会被拒绝」）。
   * 主键标记不合规（pkFlag）：某列（是对象的元素）的 is_primary_key 不是 true / false / 0 / 1（含缺失、字符串 'false' 等；服务端对它回 400「is_primary_key 必须是布尔值或0/1」），排在 judgeSnapshot 那几类之后。页面自己获取后写进草稿的快照里这个值恒为布尔（normalizeColumns），所以只有历史或直接改库的快照会命中；重新获取源表结构可以修复。它不放进 judgeSnapshot：那里也判取源表结构的原始回包，回包里的值要先经 normalizeColumns 归一。
   * 自增标记不合规（idFlag）同理：某列有 is_identity 这个键（不是 undefined）而不在 true / false / 0 / 1 里（服务端 OPTIONAL_COLUMN_RULES 同样回 400）。两类都由 badFlags 给出；获取源表结构（applyFetched）也用 badFlags 判断要不要把快照整个按回包重写，让「重新获取可以修复」真的成立。
   * 其余服务端会拒绝的内容（类型写法、数值范围、说明的长度与控制字符等）不判，由保存时服务端的文字说明。
   */
  function snapshotErrors(columns) {
    const out = { tooMany: null, duplicates: [], audit: [], other: [] };
    const dupKeys = new Set(), auditKeys = new Set();
    for (const is of judgeSnapshot(columns)) {
      if (is.kind === 'tooMany') out.tooMany = is.count;
      else if (is.kind === 'duplicate') { const k = is.first.toLowerCase(); if (!dupKeys.has(k)) { dupKeys.add(k); out.duplicates.push(is.first); } }
      else if (is.kind === 'audit') { const k = is.name.toLowerCase(); if (!auditKeys.has(k)) { auditKeys.add(k); out.audit.push(is.name); } }
      else out.other.push(is.kind === 'notObject' ? '第 ' + (is.i + 1) + ' 个字段不是对象，保存时会被拒绝' : issueText(is));
    }
    for (const b of badFlags(columns)) out.other.push(issueText({ kind: b.key === 'is_primary_key' ? 'pkFlag' : 'idFlag', i: b.i, name: b.name }));
    return out;
  }
  const FLAG_VALUES = Object.freeze([true, false, 0, 1]);   // 与服务端 prepare-output.js 同一个集合（includes，严格相等）
  /**
   * 快照里「标记不合规」的清单（纯函数）：[{ i, name, key }]，按列顺序、同一列先 is_primary_key 后 is_identity；i 是元素下标，name 是列名（读不出来时 null），key 是不合规的那个键。
   * 只看是对象的元素。is_primary_key 不在 true / false / 0 / 1 里（含缺失、null、字符串 'false'）算不合规；is_identity 是可选键：不是 undefined 且不在这四个值里才算（缺失合规）。服务端对两个键的要求同此（prepare-output.js：is_primary_key 必须是布尔值或 0/1；OPTIONAL_COLUMN_RULES 的 is_identity）。
   * 两个用处：snapshotErrors 把它们列成检查清单的错误项；获取源表结构（applyFetched）用它判断草稿 / 基线的快照要不要按新回包整个重写——equivColumn 的等价归一把任何不合规的标记都当成「否」，所以光比较结构发现不了这类坏快照。
   * 它不放进 judgeSnapshot：那里也判取源表结构的原始回包，回包里的值要先经 normalizeColumns 归一。
   */
  function badFlags(columns) {
    const out = [];
    (Array.isArray(columns) ? columns : []).forEach((raw, i) => {
      if (!isObj(raw)) return;
      const name = typeof raw.column_name === 'string' && raw.column_name.trim() !== '' ? raw.column_name : null;
      if (!FLAG_VALUES.includes(raw.is_primary_key)) out.push({ i, name, key: 'is_primary_key' });
      if (raw.is_identity !== undefined && !FLAG_VALUES.includes(raw.is_identity)) out.push({ i, name, key: 'is_identity' });
    });
    return out;
  }
  const nul = (v) => (v === undefined ? null : v);
  const structOf = (c) => JSON.stringify([c.data_type, nul(c.max_length), nul(c.precision), nul(c.scale), c.is_nullable, flag(c.is_primary_key)]);
  const nameMap = (cols) => { const m = new Map(); for (const c of Array.isArray(cols) ? cols : []) if (isObj(c) && typeof c.column_name === 'string') m.set(c.column_name, c); return m; };
  /**
   * 两份快照的差异（按列名，区分大小写）：{ added, removed, changed } 都是列名数组（顺序同各自的快照）。
   * changed = 两边都有、而 data_type / max_length / precision / scale / is_nullable / is_primary_key 任一不同；注释、is_identity、源类型原文变了不算结构变化。prev 为空（没有快照）时全部算新增。
   */
  function diffSnapshots(prev, next) {
    const a = nameMap(prev), b = nameMap(next);
    const added = [], removed = [], changed = [];
    for (const [name, c] of b) { if (!a.has(name)) added.push(name); else if (structOf(a.get(name)) !== structOf(c)) changed.push(name); }
    for (const name of a.keys()) if (!b.has(name)) removed.push(name);
    return { added, removed, changed };
  }
  /** 只留键在新快照列名里的说明（区分大小写，与服务端保存校验的判定一致）：{ notes, dropped }，dropped 是被去掉的键（顺序同 notes）。 */
  function pruneNotes(notes, columns) {
    const names = new Set();
    for (const c of Array.isArray(columns) ? columns : []) if (isObj(c) && typeof c.column_name === 'string') names.add(c.column_name);
    const out = {}, dropped = [];
    if (isObj(notes)) for (const k of Object.keys(notes)) { if (names.has(k)) setOwn(out, k, notes[k]); else dropped.push(k); }
    return { notes: out, dropped };
  }
  /**
   * 说明（column_notes）里服务端一定会拒绝的两种：不是对象（bad）、键不在快照列名里（keys，区分大小写；没有快照时任何键都算，服务端对「没有快照却有说明」同样拒绝）。cfg 是配置对象；没有 column_notes（null / 缺省）什么都不算。
   * 说明的值不是字符串 / 超过 500 字 / 含控制字符也会被拒绝，但页面的输入处理（noteText）不会写出这样的值，只有直接改库才会有，清单不判。
   */
  function orphanNotes(cfg) {
    const c = isObj(cfg) ? cfg : {};
    const raw = c.column_notes;
    if (raw === null || raw === undefined) return { bad: false, keys: [] };
    if (!isObj(raw)) return { bad: true, keys: [] };
    const names = new Set();
    if (Array.isArray(c.source_columns_snapshot)) for (const col of c.source_columns_snapshot) if (isObj(col) && typeof col.column_name === 'string') names.add(col.column_name);
    return { bad: false, keys: Object.keys(raw).filter((k) => !names.has(k)) };
  }
  /** 键顺序不影响的 JSON 文字（两份快照逐列逐键比较用）。 */
  function canonOf(v) {
    if (Array.isArray(v)) return '[' + v.map(canonOf).join(',') + ']';
    if (isObj(v)) return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonOf(v[k])).join(',') + '}';
    return JSON.stringify(v === undefined ? null : v);
  }
  /**
   * 一列的等价写法归一（只用于比较，不改原数据）：is_primary_key / is_identity 的 1 / 0 与 true / false 同一种（flag：true 或 1 为真，其余含没有都是假）；
   * column_comment 为空串与没有这个键同一种；max_length / precision / scale 为 null 与没有这个键同一种。不是对象的元素原样。
   */
  function equivColumn(c) {
    if (!isObj(c)) return c;
    const out = {};
    for (const k of Object.keys(c)) setOwn(out, k, c[k]);
    setOwn(out, 'is_primary_key', flag(c.is_primary_key));
    setOwn(out, 'is_identity', flag(c.is_identity));
    if (out.column_comment === '') delete out.column_comment;
    for (const k of ['max_length', 'precision', 'scale']) if (out[k] === null) delete out[k];
    return out;
  }
  /**
   * 两份快照（数组或没有）逐列逐键相同；两边「等价的写法」当作相同（equivColumn）：历史快照（或直接写库的）与新归一结果只是写法不同时不算有变化。
   * 两个用处：获取之后判断「源表结构有没有变化」（没有变化不写草稿）、第 1 步状态行判断「草稿与已保存的是否不同」。
   */
  function snapshotsEqual(a, b) {
    const na = Array.isArray(a) && a.length ? a.map(equivColumn) : null, nb = Array.isArray(b) && b.length ? b.map(equivColumn) : null;
    return canonOf(na) === canonOf(nb);
  }
  /** 字段说明写进草稿前的清理：换行与控制字符换成空格（服务端不收），再去首尾空白；清理后为空 = 没写说明。 */
  const noteText = (raw) => str(raw).replace(controlRun, ' ').trim();
  /** 控制字符（含换行）换成空格、不去首尾空白：列名这类要原样展示又不能带换行的文字。 */
  const flatText = (raw) => str(raw).replace(controlRun, ' ');

  // ---------------------------------------------------------------- ODS 验收结果（#121 C4f-2：「验收上线」步骤里「本次验收结果」与上线前提醒条目共用）
  /**
   * ODS 验收记录的 details（服务端 executeOdsValidation 的回包与记录里的同一份）→ 条目清单 [{ name, status, text, suggestion }]。纯函数：不碰 DOM、不抛错。
   *   · 顺序固定：error、row_count、pk_check、null_check（每列一条；数组为空时一条「空值率」）、audit_fields（每个字段一条）、batch_id_consistency、time_range、source_compare；
   *   · details 里没有的键不出条目；键在但形状不对（不是对象 / 数组、该是数字的不是数字、缺必要的文字）的那一条 text 写「结果读不出来」；status 保留这一项自己的（pass / fail / warn / skip / missing / error / info 之一），不是这些才用 info（空值率那条在 column 是字符串时名称仍是「空值率 · 列名」）；
   *   · status 取自各项自己的 status，只认 RESULT_STATUSES 里的取值，其余（含没有、不是字符串、继承属性名）一律 info；suggestion 有非空文字才带（单行化），否则 null；所有文字都是单行（控制字符换成空格），数字用千分位；
   *   · 文字写法照服务端各项的真实形状（server.js executeOdsValidation）：数据量 N 行（要求不少于 阈值）、主键「主键 a, b：共 N 行，去重后 M 行」、空值率、审计字段、批次号、时间范围、与源表行数对比。
   */
  const RESULT_UNREADABLE = '结果读不出来';
  const RESULT_STATUSES = Object.freeze(['pass', 'fail', 'warn', 'skip', 'missing', 'error', 'info']);   // 页面认识的条目状态（与验收结果步骤的 ODS_LABEL 同一批）
  /** 时间范围两端：服务端回的是日期对象序列化后的字符串（2026-01-01T08:30:00.000Z，库里存的就是 08:30，末尾的 Z 不真实）；恰好是这种写法时按字符串拆成「日期 时间」，不经过 Date（那会按本地时区再加 8 小时），别的写法原样（单行化）。 */
  const ISO_END = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2}:\d{2})(?:\.\d+)?Z?$/;
  const endShown = (v) => { if (typeof v === 'string') { const m = ISO_END.exec(v); if (m) return m[1] + ' ' + m[2]; } return flatText(v); };
  const numOk = (v) => typeof v === 'number' && Number.isFinite(v);
  const fmtNum = (n) => n.toLocaleString('en-US', { maximumFractionDigits: 2 });
  function odsResultRows(details) {
    const rows = [];
    if (!isObj(details)) return rows;
    const st = (o) => (typeof o.status === 'string' && RESULT_STATUSES.includes(o.status) ? o.status : 'info');   // 正常条目与形状不对的条目（bad）共用 RESULT_STATUSES：不认识的字符串（含 constructor、toString 这类继承属性名）一律 info，不会原样流进样式表与文字表的取值
    const sug = (o) => (typeof o.suggestion === 'string' && o.suggestion.trim() !== '' ? flatText(o.suggestion) : null);
    const msg = (o) => (typeof o.message === 'string' ? flatText(o.message) : null);
    // 形状不对：文字写「结果读不出来」；状态保留这一项自己的（页面认识的字符串），否则 info——服务端把阈值配成非数字时这一项是 fail，总体也是未通过，清单里不能一条「未通过」都没有
    const bad = (name, o) => rows.push({ name, status: isObj(o) && typeof o.status === 'string' && RESULT_STATUSES.includes(o.status) ? o.status : 'info', text: RESULT_UNREADABLE, suggestion: null });
    const add = (name, o, text) => rows.push({ name, status: st(o), text, suggestion: sug(o) });
    const has = (k) => hasOwn(details, k);
    if (has('error')) {
      const o = details.error, m = isObj(o) ? msg(o) : null;
      if (m === null) bad('执行出错', o); else add('执行出错', o, m);
    }
    if (has('row_count')) {
      const o = details.row_count;
      if (isObj(o) && numOk(o.value) && numOk(o.threshold)) add('数据量', o, fmtNum(o.value) + ' 行（要求不少于 ' + fmtNum(o.threshold) + '）'); else bad('数据量', o);   // 服务端的判定是 rowCount >= minRowCount（server.js 的 ODS 验收），所以写「不少于」
    }
    if (has('pk_check')) {
      const o = details.pk_check;
      if (!isObj(o)) bad('主键唯一性', o);
      else if (Array.isArray(o.pk_columns) && o.pk_columns.length > 0 && o.pk_columns.every((c) => typeof c === 'string') && numOk(o.total) && numOk(o.distinct)) {
        add('主键唯一性', o, '主键 ' + o.pk_columns.map(flatText).join(', ') + '：共 ' + fmtNum(o.total) + ' 行，去重后 ' + fmtNum(o.distinct) + ' 行' + (numOk(o.duplicate_rate) && o.duplicate_rate > 0 ? '，重复率 ' + fmtNum(o.duplicate_rate) + '%' : ''));
      } else if (msg(o) !== null) add('主键唯一性', o, msg(o));
      else bad('主键唯一性', o);
    }
    if (has('null_check')) {
      const arr = details.null_check;
      if (!Array.isArray(arr)) bad('空值率', arr);
      else if (arr.length === 0) {
        const empty = isObj(details.row_count) && details.row_count.value === 0;   // 空表：服务端因此不查任何列，真实原因是表为空（与同一张清单里主键、时间范围两条的说法一致）
        rows.push({ name: '空值率', status: 'skip', text: empty ? '表为空，跳过检查' : '没有需要检查的非空字段', suggestion: null });
      } else {
        for (const o of arr) {
          if (isObj(o) && typeof o.column === 'string' && numOk(o.null_count) && numOk(o.null_rate) && numOk(o.threshold)) add('空值率 · ' + flatText(o.column), o, '空值 ' + fmtNum(o.null_count) + ' 个，占 ' + fmtNum(o.null_rate) + '%（要求不超过 ' + fmtNum(o.threshold) + '%）');
          else bad(isObj(o) && typeof o.column === 'string' ? '空值率 · ' + flatText(o.column) : '空值率', o);
        }
      }
    }
    if (has('audit_fields')) {
      const af = details.audit_fields;
      if (!isObj(af)) bad('审计字段', af);
      else {
        for (const key of Object.keys(af)) {
          const name = '审计字段 · ' + flatText(key), o = af[key];
          if (!isObj(o)) bad(name, o);
          else if (st(o) === 'missing') add(name, o, '字段不存在');
          else if (st(o) === 'pass') add(name, o, '完整');
          else if (numOk(o.null_count)) add(name, o, '有 ' + fmtNum(o.null_count) + ' 个空值');
          else bad(name, o);
        }
      }
    }
    if (has('batch_id_consistency')) {
      const o = details.batch_id_consistency;
      if (!isObj(o)) bad('批次号', o);
      else if (st(o) === 'skip') { if (msg(o) !== null) add('批次号', o, msg(o)); else bad('批次号', o); }
      else if (numOk(o.distinct_count)) add('批次号', o, o.distinct_count === 1 ? '批次号一致' : (o.distinct_count === 0 ? '没有非空的批次号' : '共 ' + fmtNum(o.distinct_count) + ' 个批次号'));   // 0 个：表里批次号全是空，不写「共 0 个批次号」，也不用服务端的 message（这种情形服务端回的是「表中无数据」，而走到这一项时表里有数据——空表在更早的地方就返回了）；状态仍取这一项自己的
      else bad('批次号', o);
    }
    if (has('time_range')) {
      const o = details.time_range;
      const endOk = (v) => v === null || typeof v === 'string' || numOk(v);
      const endText = (v) => (v === null ? '无' : endShown(v));
      if (!isObj(o)) bad('数据时间范围', o);
      else if (st(o) === 'skip') { if (msg(o) !== null) add('数据时间范围', o, msg(o)); else bad('数据时间范围', o); }
      else if (typeof o.column === 'string' && endOk(o.min) && endOk(o.max)) add('数据时间范围', o, flatText(o.column) + '：' + endText(o.min) + ' ~ ' + endText(o.max));
      else bad('数据时间范围', o);
    }
    if (has('source_compare')) {
      const o = details.source_compare;
      if (!isObj(o)) bad('与源表行数对比', o);
      else if (st(o) === 'error') { if (msg(o) !== null) add('与源表行数对比', o, msg(o)); else bad('与源表行数对比', o); }
      else if (numOk(o.source_rows) && numOk(o.ods_rows)) {
        const diff = numOk(o.diff) ? o.diff : o.ods_rows - o.source_rows;
        let t = '源表 ' + fmtNum(o.source_rows) + ' 行，ODS ' + fmtNum(o.ods_rows) + ' 行';
        if (diff === 0) t += '，一致';
        else t += '，ODS ' + (diff > 0 ? '多' : '少') + ' ' + fmtNum(Math.abs(diff)) + ' 行' + (numOk(o.diff_rate) ? '（' + (fmtNum(Math.abs(o.diff_rate)) === '0' ? '不到 0.01%' : fmtNum(Math.abs(o.diff_rate)) + '%') + '）' : '');   // 行数有差、差异率四舍五入成 0：不写「0%」
        add('与源表行数对比', o, t);
      } else bad('与源表行数对比', o);
    }
    return rows;
  }

  // ---------------------------------------------------------------- 页面部分（浏览器）
  // 来源页签的缓存：cache.done = 本代次内已读到的结果（模型编号 → { rel, names }）；cache.inflight = 在途的请求（同一个请求共用）。
  // 字段对照页签的搜索词与筛选：S.mem（按模型，只在内存里）。clearState 时全部清掉。
  const cache = { gen: -1, done: new Map(), inflight: new Map(), names: null };
  const S = { current: null, mem: new Map() };
  function resetForClear() { cache.gen = -1; cache.done = new Map(); cache.inflight = new Map(); cache.names = null; S.current = null; S.mem = new Map(); }
  const coreOf = () => (root && root.ModelPage ? root.ModelPage.core : null);
  const curGen = () => coreOf().currentGen();
  /** 点击与输入事件的统一核对：这次挂载仍是当前的、代次没变（页面没有清理 / 重新取数）、被操作的节点还在文档里。 */
  const live = (cur, node) => S.current === cur && cur.gen === curGen() && !!node && node.isConnected;
  function syncCache() { const g = curGen(); if (cache.gen !== g) { cache.gen = g; cache.done = new Map(); cache.inflight = new Map(); cache.names = null; } }
  function memOf(model) {
    const key = String(model.id);
    if (!S.mem.has(key)) S.mem.set(key, { q: '', filter: 'all' });
    return S.mem.get(key);
  }

  function el(tag, cls, text) {
    const node = root.document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  const append = (parent, ...kids) => { for (const k of kids) if (k) parent.appendChild(k); return parent; };
  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }
  const stateBox = (name, text) => mark(el('div', 'mp-src-state', text), name);

  async function fetchJson(url) {
    try {
      const res = await authFetch(url);
      if (res === null) return { unauthorized: true };
      if (!res.ok) return { ok: false, status: res.status };
      try { return { ok: true, status: res.status, body: await res.json() }; } catch (e) { return { ok: false, status: res.status, bad: true }; }
    } catch (e) {
      return { ok: false, status: 0, networkError: true };
    }
  }
  function failText(res) {
    if (res.status === 403) return '没有权限查看来源。';
    if (res.status === 404) return '没有找到这个模型的来源。';
    if (res.networkError) return '网络连接失败，没能读取来源。';
    if (res.bad) return '来源的内容格式不对，没能读取。';
    return '没能读取来源（' + (res.status || '无响应') + '）。';
  }
  /** 源系统编码 → 中文名：回包不是数组或某项形状不对就当没有（只影响中文名，不报错）。 */
  function namesOf(body) {
    const out = Object.create(null);
    if (!Array.isArray(body)) return out;
    for (const s of body) if (isObj(s) && typeof s.code === 'string' && typeof s.name === 'string' && s.name.trim() !== '') out[s.code.trim()] = s.name.trim();
    return out;
  }
  /**
   * 源系统编码 → 中文名（GET /api/source-systems），开发视角「来源登记」用：同一代次内只请求一次、共用；读不到 / 回包不对就是空表（只显示代码，不报错）。返回 Promise<{ [代码]: 名称 }>。
   * 代次变了（页面清理 / 重新取数）之后到的结果不写缓存；调用方拿到结果后自己核对挂载状态。
   */
  function loadSourceNames() {
    syncCache();
    if (cache.names) return cache.names;
    const p = fetchJson('/api/source-systems').then((r) => (r.ok ? namesOf(r.body) : Object.create(null)));
    cache.names = p;   // 代次变了之后 syncCache 会清掉它；晚到的结果由调用方核对挂载状态
    return p;
  }
  /**
   * 取这个模型的关系（GET /api/models/:id/relations，回包用 ModelPage.sources.validRelations 校验）与源系统清单（GET /api/source-systems，只用来取中文名）。
   * 返回 Promise：{ stale } / { unauthorized } / { error } / { data: { rel, names, namesDone } }。关系读不到（401 / 非 2xx / 网络错 / 形状不对）就是整体失败；
   * 源系统清单不拦住页面：关系一回来就带着「还没有中文名」的 names 画出来（源系统先只写代码，没有加载态），清单回来之后 namesDone 落定、names 补上，页面原地补中文名；清单读不到 / 回包不对就一直只有代码，不报错。
   * 同一代次内读到的结果缓存、在途的请求共用；fresh（点了「重试」）一律新发请求、替换旧的在途任务。
   */
  function requestData(modelId, fresh) {
    syncCache();
    const key = String(modelId);
    if (fresh) { cache.done.delete(key); cache.inflight.delete(key); }
    if (cache.done.has(key)) return Promise.resolve({ data: cache.done.get(key) });
    if (cache.inflight.has(key)) return cache.inflight.get(key);
    const gen = curGen();
    const task = (async () => {
      const relP = fetchJson('/api/models/' + encodeURIComponent(key) + '/relations');
      const sysP = fetchJson('/api/source-systems');
      const rel = await relP;
      if (gen !== curGen()) return { stale: true };
      if (cache.gen === gen && cache.inflight.get(key) !== task) return { stale: true };   // 同代次内被重试换掉的旧任务：迟到了也不写缓存、不渲染
      if (rel.unauthorized) return { unauthorized: true };
      if (rel.ok && !sourcesDep().validRelations(rel.body)) { rel.ok = false; rel.bad = true; }
      if (!rel.ok) return { error: failText(rel) };
      const data = { rel: rel.body, names: Object.create(null), namesDone: null };
      data.namesDone = sysP.then((sys) => { if (gen === curGen() && cache.gen === gen && sys.ok) data.names = namesOf(sys.body); });   // 过期（页面已清理 / 重新取数）的清单不写；读不到就保持没有中文名
      cache.done.set(key, data);
      return { data };
    })();
    cache.inflight.set(key, task);
    const settle = () => { if (cache.inflight.get(key) === task) cache.inflight.delete(key); };
    task.then(settle, settle);
    return task;
  }

  // ---------------------------------------------------------------- 「来源」页签
  const countText = (n) => n + ' 个字段';
  /** 来源链的一个节点：主文字 + 副文字（次要文字）。main 是节点数组（已带样式），sub 是文字或 null；warn（可选）是副文字里的一句提醒（提醒样式，自己一个元素）。 */
  function chainItem(role, main, sub, warn) {
    const n = mark(el('span', 'mp-src-node mp-od-node'), 'ods-chain-item');
    n.setAttribute('data-role', role);
    n.appendChild(mark(el('span', 'mp-od-main'), 'ods-chain-main'));
    for (const k of main) n.firstChild.appendChild(k);
    if (sub !== null || warn) {
      const s = mark(el('span', 'mp-od-sub mp-na', sub === null ? '' : sub), 'ods-chain-sub');
      if (warn) s.appendChild(mark(el('span', 'mp-od-warn', warn), 'ods-chain-warn'));
      n.appendChild(s);
    }
    return n;
  }
  const sep = () => { const n = el('span', 'mp-src-sep', '→'); n.setAttribute('aria-hidden', 'true'); return n; };
  const unfilled = () => el('span', 'mp-na', NO_FILL_TEXT);
  const textOrNull = (v) => (str(v).trim() === '' ? null : str(v).trim());
  /** 同步方式的文字（df 每日全量 / di 每日增量 / da 每日累积，其余原样）：取页头摘要的同一项，不另写一份对照表；没填写返回 null。 */
  function syncText(model) {
    const it = coreOf().summaryItems(model, 'ods').find((x) => x.label === '同步方式');
    return it && it.value !== null ? it.value : null;
  }
  /** 源系统节点的主文字：代码；取到中文名时写「代码 中文名」；没填写写「未填写」。清单晚到时 fillSystem 用它原地重画这个节点。 */
  function systemMain(cur) {
    const code = textOrNull(cur.args.model.source_system);
    if (code === null) return [unfilled()];
    const name = cur.data.names[code];
    return [el('b', 'mp-src-mono', code)].concat(name ? [el('span', '', ' ' + name)] : []);
  }
  function fillSystem(cur) {
    const main = cur.host.querySelector('[data-role="system"] [data-mp="ods-chain-main"]');
    if (!main) return;
    clearNode(main);
    for (const k of systemMain(cur)) main.appendChild(k);
  }
  function chainCard(cur) {
    const { model } = cur.args;
    const { rel } = cur.data;
    const info = snapshotInfo(model);
    const c = sourcesDep().card('ods-chain-card', '来源链');
    const box = mark(el('div', 'mp-src-chain'), 'ods-chain');
    const sysMain = systemMain(cur);
    // 源表：表名；有快照时写字段数与主键（主键不建时加一句说明）；快照里有读不出来的元素时加一句提醒（元素都读不出来时只有这句，不写「0 个字段」也不写「还没有字段快照」）
    const table = textOrNull(model.source_table);
    const sum = info.rows.length ? info.sum : null;
    const tableSub = !info.snap.columns ? NO_SNAPSHOT_SUB : (sum ? countText(sum.total) + ' · ' + info.pkText : null);
    // 同步：同步方式；副文字是挂接的 FDL 同步任务名（FDL_TASK 对象，多个用顿号）
    const sync = syncText(model);
    const fdl = rel.objects.filter((o) => str(o.obj_type) === 'FDL_TASK').map((o) => str(o.obj_name));
    // 本表：表名；有快照时写业务字段数 + 3 个审计字段
    const me = str(model.table_name);
    append(box,
      chainItem('system', sysMain, null), sep(),
      chainItem('table', table === null ? [unfilled()] : [el('b', 'mp-src-mono', table)], tableSub, info.warn), sep(),
      chainItem('sync', sync === null ? [unfilled()] : [el('span', '', sync)], fdl.length ? fdl.join('、') : NO_SYNC_TASK_TEXT), sep(),
      chainItem('me', [el('b', 'mp-src-mono', me)], sum ? sum.total + ' + 3 个字段（含 3 个审计字段）' : null));
    return append(c, box, mark(el('div', 'mp-src-hint', CHAIN_NOTE), 'ods-chain-note'));
  }
  function downCard(cur) {
    const S0 = sourcesDep();
    const { rel } = cur.data;
    const selfId = cur.args.model.id;
    const c = S0.card('ods-down-card', '下游引用');
    if (rel.downstream.length) {
      for (const d of rel.downstream) {
        const li = mark(el('div', 'mp-src-item'), 'ods-down-item');
        let nameNode;
        if (d.id === selfId) nameNode = el('span', 'mp-src-plain', d.table_name);   // 下游就是自己时不出指向自己的链接
        else { nameNode = mark(el('a', 'mp-src-link', d.table_name), 'ods-down-link'); nameNode.href = '?id=' + d.id; nameNode.setAttribute('data-id', String(d.id)); }
        append(li, nameNode, str(d.table_comment).trim() !== '' ? el('span', 'mp-src-desc', str(d.table_comment)) : null);
        c.appendChild(li);
      }
    } else c.appendChild(mark(el('div', 'mp-src-empty', S0.NO_DOWNSTREAM_TEXT), 'ods-down-empty'));
    c.appendChild(mark(el('div', 'mp-src-hint', S0.DOWNSTREAM_HINT), 'ods-down-hint'));
    return c;
  }
  function paintSource(cur) {
    const host = cur.host;
    clearNode(host);
    host.setAttribute('data-state', cur.state);
    if (cur.state === 'loading') { append(host, stateBox('ods-source-loading', '正在读取来源…')); return; }
    if (cur.state === 'error') {
      const box = mark(el('div', 'mp-src-state'), 'ods-source-error');
      const retry = mark(el('button', 'mp-src-retry', '重试'), 'ods-source-retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;   // 这次挂载已被取代 / 页面已重新取数 / 宿主已不在文档里：不再发请求
        cur.state = 'loading'; paintSource(cur);
        cur.host.focus();   // 点了重试之后焦点放到加载期间保留的面板上（不留在 body 上）
        runSource(cur, true).catch(() => onFault(cur)).then(() => afterRetry(cur));
      });
      append(box, el('span', '', cur.error), retry);
      host.appendChild(box);
      return;
    }
    append(host, chainCard(cur), downCard(cur), sourcesDep().implCard(cur.data.rel, cur.args.model.table_name));
  }
  /** 点「重试」、结果出来之后：经外壳的播报区写一句结果，并（只有焦点还在加载期间保留的面板或 body 上时）移动焦点。写法与「来源关联」页签的同名函数相同。 */
  function afterRetry(cur) {
    const valid = () => live(cur, cur.host);
    if (!valid()) return;
    const say = (text) => { if (typeof cur.args.announce === 'function') cur.args.announce(text, valid); };
    const a = root.document.activeElement;
    const atRest = !a || a === root.document.body || a === cur.host;
    if (cur.state === 'error') {
      say('仍然没能读取：' + cur.error);
      const again = cur.host.querySelector('[data-mp="ods-source-retry"]');
      if (atRest && again) again.focus();
    } else if (cur.state !== 'loading') {
      say('已重新读取');
      if (atRest && a !== cur.host) cur.host.focus();
    }
  }
  function onFault(cur) {
    // 渲染期间抛错：把这个模型在这一代次里缓存的读取结果清掉，「重试」才会重新取数；这一步不看挂载是否仍是当前的
    if (cache.gen === cur.gen) cache.done.delete(String(cur.args.model.id));
    if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;
    cur.state = 'error'; cur.error = '页面渲染出错，请重试。'; paintSource(cur);
  }
  async function runSource(cur, fresh) {
    const res = await requestData(cur.args.model.id, fresh);
    if (cur.gen !== curGen() || S.current !== cur) return;   // 应用结果之前核对：页面已清理 / 重新取数、这次挂载已被取代，丢弃
    if (!cur.host.isConnected) return;                       // 宿主已不在文档里（取数期间离开了页签）：不画；读到的结果已在缓存里，下次挂载直接取用
    if (res.stale || res.unauthorized) return;
    if (res.error) { cur.state = 'error'; cur.error = res.error; paintSource(cur); return; }
    const data = res.data;
    cur.data = data;
    cur.state = 'ready';
    paintSource(cur);
    data.namesDone.then(() => { if (cur.state === 'ready' && cur.data === data && live(cur, cur.host)) fillSystem(cur); });   // 源系统清单晚到：原地补上中文名（不重画整页，不动焦点）
  }
  /** 外壳调用：args = { model, kind, goTab, announce }。返回根元素，内容随取数结果自己更新。 */
  function mountSource(args) {
    const host = mark(el('div', 'mp-src mp-od-source'), 'ods-source');
    host.setAttribute('tabindex', '-1');   // 重试成功后焦点放到来源面板上（不进 Tab 顺序）
    const cur = { host, args, gen: curGen(), state: 'loading', error: '', data: null };
    S.current = cur;
    paintSource(cur);
    runSource(cur, false).catch(() => onFault(cur));
    return host;
  }

  // ---------------------------------------------------------------- 「字段对照」页签
  function summaryText(info) {
    return headText(info) + ' · 源库没有注释的 ' + info.sum.noSourceComment + ' 个 · 已补充说明的 ' + info.sum.noted + ' 个';
  }
  /** 摘要行：有可显示的字段时是一句摘要；快照里有读不出来的元素时后面加一句提醒（提醒样式，自己一个元素）；元素都读不出来时只有这句提醒。重画时整行换内容。 */
  function paintSummary(node, info) {
    clearNode(node);
    if (info.rows.length) node.appendChild(root.document.createTextNode(summaryText(info)));
    if (info.warn) node.appendChild(mark(el('span', 'mp-od-warn', info.warn), 'ods-columns-warn'));
  }
  /** 「ODS 说明」列的输入框（开发视角的字段对照用）：单行、上限 500 字；占位文字随源库有没有注释而不同；data-lock 让保存 / 获取在途时禁用。 */
  function noteInput(r) {
    const input = mark(el('input', 'mp-gr-input mp-od-noteinput'), 'ods-columns-note-input');
    input.type = 'text';
    input.value = r.note;
    input.maxLength = NOTE_MAX;
    input.autocomplete = 'off';
    input.setAttribute('data-lock', '1');
    const draftApi = root.ModelPage && root.ModelPage.draft;
    if (draftApi && typeof draftApi.isBusy === 'function' && draftApi.isBusy()) input.disabled = true;   // 筛选 / 搜索 / 失焦重排时新建的框：在途通知只在状态变化时发一次，新框按此刻的在途状态自己初始化（在途结束时统一恢复）
    input.placeholder = r.sourceComment.trim() === '' ? NOTE_PLACEHOLDER_NONE : NOTE_PLACEHOLDER_SOURCE;
    input.setAttribute('aria-label', 'ODS 说明：' + r.name);
    return input;
  }
  function colsRow(r, editable) {
    const tr = mark(el('tr'), 'ods-columns-row');
    tr.setAttribute('data-name', r.name);
    const nameCell = el('td', 'mp-od-c1');
    append(nameCell, mark(el('span', 'mp-od-name', r.name), 'ods-columns-name'), r.pk ? mark(el('span', 'mp-tag mp-od-tag', '主键'), 'ods-columns-pk') : null);
    const typeCell = el('td', 'mp-od-c2');
    append(typeCell, mark(el('div', 'mp-od-type', r.type), 'ods-columns-type'), r.sourceType !== null ? mark(el('div', 'mp-od-srctype mp-na', '源：' + r.sourceType), 'ods-columns-srctype') : null);
    const cmtCell = el('td', 'mp-od-c4');
    if (r.sourceComment.trim() === '') cmtCell.appendChild(mark(el('span', 'mp-na', NO_SOURCE_COMMENT_TEXT), 'ods-columns-nocomment'));
    else cmtCell.appendChild(mark(el('span', '', r.sourceComment), 'ods-columns-comment'));
    const noteCell = el('td', 'mp-od-c5');
    if (editable) noteCell.appendChild(noteInput(r));
    else if (r.note === '') noteCell.appendChild(el('span', 'mp-na', DASH));
    else noteCell.appendChild(mark(el('span', '', r.note), 'ods-columns-note'));
    return append(tr, nameCell, typeCell, el('td', 'mp-od-c3', r.nullable ? '是' : '否'), cmtCell, noteCell);
  }
  /** 审计字段行：类型与可空写生成器实际写进建表脚本的值（AUDIT_ROWS），不写「—」。 */
  function auditRow(a) {
    const tr = mark(el('tr', 'mp-od-audit'), 'ods-columns-audit');
    tr.setAttribute('data-name', a.name);
    const nameCell = el('td', 'mp-od-c1');
    append(nameCell, el('span', 'mp-od-name', a.name), mark(el('span', 'mp-tag mp-od-tag', '审计'), 'ods-columns-audit-tag'));
    const typeCell = el('td', 'mp-od-c2');
    typeCell.appendChild(mark(el('div', 'mp-od-type', a.type), 'ods-columns-audit-type'));
    return append(tr, nameCell, typeCell, el('td', 'mp-od-c3', a.nullable ? '是' : '否'), el('td', 'mp-od-c4 mp-na', AUDIT_SOURCE_TEXT), el('td', 'mp-od-c5', a.note));
  }
  function refreshColumns(cur) {
    const { buttons, body } = cur.ui;
    const f = FILTERS.includes(cur.mem.filter) ? cur.mem.filter : 'all';
    for (const key of FILTERS) {
      buttons[key].classList.toggle('mp-on', f === key);
      buttons[key].setAttribute('aria-pressed', f === key ? 'true' : 'false');
    }
    clearNode(body);
    const shown = filterRows(cur.rows, f, cur.mem.q);
    if (!shown.length) {
      const td = mark(el('td', 'mp-od-none', NO_MATCH_TEXT), 'ods-columns-nomatch');
      td.colSpan = 5;
      body.appendChild(append(el('tr'), td));
    } else for (const r of shown) body.appendChild(colsRow(r, !!cur.editor));
    if (f === 'all' && cur.mem.q.trim() === '') for (const a of AUDIT_ROWS) body.appendChild(auditRow(a));   // 审计字段只在「全部」且没有搜索词时追加在表尾
    cur.stale = false;
  }
  /** 开发视角：说明输入之后只更新草稿、摘要里的计数与筛选按钮上的计数，不重画表格（保住焦点与滚动位置）；这一行因条件变化该出现 / 消失时记 stale，失去焦点或切换筛选时才重排。 */
  function onNoteInput(cur, input) {
    if (!live(cur, input)) return;
    const tr = input.closest('tr');
    const name = tr ? tr.getAttribute('data-name') : null;
    if (name === null) return;
    if (cur.editor.setNote(name, input.value) === false) {   // 写入被拒（在途等）：输入框的值回到草稿里这一列的说明，不更新计数
      const shown = snapshotInfo(cur.editor.model()).rows.find((r) => r.name === name);
      input.value = shown ? shown.note : '';
      return;
    }
    const info = snapshotInfo(cur.editor.model());
    cur.rows = info.rows;
    const sum = info.sum;
    paintSummary(cur.ui.summary, info);
    const counts = { all: sum.total, nocomment: sum.noSourceComment, noted: sum.noted };
    for (const key of FILTERS) cur.ui.counts[key].textContent = String(counts[key]);
    const f = FILTERS.includes(cur.mem.filter) ? cur.mem.filter : 'all';
    const row = cur.rows.find((r) => r.name === name);
    if (row && filterRows([row], f, cur.mem.q).length === 0) cur.stale = true;   // 这一行此刻在表里（输入框就在它里面），按新条件已不该出现：先留着，等焦点离开再排
  }
  function onNoteFocusOut(cur, ev) {
    if (!cur.stale || !live(cur, cur.ui.body)) return;
    const to = ev.relatedTarget;
    if (to && to.getAttribute && to.getAttribute('data-mp') === 'ods-columns-note-input' && cur.ui.body.contains(to)) return;   // 焦点只是移到另一行的输入框：重排会把它换掉，等焦点真的离开表格再排
    refreshColumns(cur);
  }
  function paintColumns(cur) {
    const host = cur.host;
    clearNode(host);
    const model = cur.editor ? cur.editor.model() : cur.args.model;   // 开发视角（editor）：行取自草稿里的快照与说明
    const info = snapshotInfo(model);
    cur.rows = info.rows;
    if (!info.snap.columns) { host.setAttribute('data-state', 'empty'); append(host, mark(el('div', 'mp-fl-state', NO_SNAPSHOT_TEXT), 'ods-columns-empty')); return; }
    if (!cur.rows.length) {   // 有快照、但元素都读不出来：只写提醒（不说「还没有字段快照」，也没有表格与工具条）
      host.setAttribute('data-state', 'unreadable');
      const only = mark(el('div', 'mp-fl-hd'), 'ods-columns-summary');
      paintSummary(only, info);
      append(host, only);
      return;
    }
    host.setAttribute('data-state', 'ready');
    const sum = info.sum;
    const counts = { all: sum.total, nocomment: sum.noSourceComment, noted: sum.noted };
    const summaryNode = mark(el('div', 'mp-fl-hd'), 'ods-columns-summary');
    paintSummary(summaryNode, info);
    append(host, summaryNode);
    const tool = mark(el('div', 'mp-fl-tool'), 'ods-columns-tool');
    const input = mark(el('input', 'mp-fl-search'), 'ods-columns-search');
    input.type = 'search';
    input.placeholder = SEARCH_PLACEHOLDER;
    input.value = cur.mem.q;
    input.setAttribute('aria-label', '搜索字段');
    input.addEventListener('input', () => { if (!live(cur, input)) return; cur.mem.q = input.value; refreshColumns(cur); });
    tool.appendChild(input);
    const buttons = {}, countNodes = {};
    for (const key of FILTERS) {
      const b = mark(el('button', 'mp-fl-pill'), 'ods-columns-filter:' + key);
      b.type = 'button';
      countNodes[key] = el('small', '', String(counts[key]));
      append(b, root.document.createTextNode(FILTER_LABEL[key] + ' '), countNodes[key]);
      b.addEventListener('click', () => { if (!live(cur, b)) return; cur.mem.filter = key; refreshColumns(cur); });
      buttons[key] = b;
      tool.appendChild(b);
    }
    const head = el('tr');
    for (const t of ['字段', '类型', '可空', '源库注释', 'ODS 说明']) head.appendChild(el('th', '', t));
    const body = mark(el('tbody'), 'ods-columns-body');
    const card = el('div', 'mp-od-card');
    card.appendChild(append(mark(el('table', 'mp-od-tbl'), 'ods-columns-table'), append(el('thead'), head), body));
    append(host, tool, card);
    cur.ui = { buttons, body, summary: summaryNode, counts: countNodes };
    if (cur.editor) {
      // 事件代理：每行一个输入框，不给每个输入框各挂监听
      body.addEventListener('input', (ev) => { const t = ev.target; if (t && t.getAttribute && t.getAttribute('data-mp') === 'ods-columns-note-input') onNoteInput(cur, t); });
      body.addEventListener('focusout', (ev) => onNoteFocusOut(cur, ev));
    }
    refreshColumns(cur);
  }
  /**
   * 外壳（查看视角）与 ODS 开发步骤调用：args = { model, kind, goTab, announce, editor? }。字段对照只读模型行里的快照，不取数。
   * editor（开发视角第 2 步，#121 C4e）：{ model(): 草稿的 ods_config 换进去的模型行, setNote(列名, 输入框原文) }——有它时「ODS 说明」列是输入框，行取自 editor.model()；没有它就是原来的只读表格。
   */
  function mountColumns(args) {
    const host = mark(el('div', 'mp-fl mp-od-columns'), 'ods-columns');
    host.setAttribute('tabindex', '-1');
    const cur = { host, args, gen: curGen(), rows: [], mem: memOf(args.model), ui: null, editor: args.editor || null, stale: false };
    S.current = cur;
    paintColumns(cur);
    return host;
  }

  return Object.freeze({
    AUDIT_ROWS, FILTER_LABEL, SEARCH_PLACEHOLDER, NO_SNAPSHOT_TEXT, NO_MATCH_TEXT, CHAIN_NOTE, REQUIRED_SOURCES, REQUIRED_SOURCES_TEXT,
    NOTE_MAX, MAX_SOURCE_COLUMNS, NO_PK_TEXT, NO_FILL_TEXT,
    snapshotOf, typeText, columnRows, summaryOf, summaryOfRows, filterRows, pkNotBuilt, snapshotInfo, headText,
    normalizeColumns, judgeSnapshot, issueText, snapshotErrors, badFlags, orphanNotes, diffSnapshots, pruneNotes, snapshotsEqual, noteText, flatText, loadSourceNames, odsResultRows,
    mountSource, mountColumns, resetForClear,
  });
});

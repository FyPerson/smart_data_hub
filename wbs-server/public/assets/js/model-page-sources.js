// ==================== 模型页：查看视角「来源关联」页签（来源链 / 关联基数 / 上下游 / 实现与一致性）====================
// #121 C3c-1：新模型页（Model_Workbench.html）的第五个脚本，在 model-page-fields.js 之后、model-page-shell.js 之前加载；它取用 ModelPage.sql（sourceFor / DICT_TABLE）与 model-catalog-core.js（IMPL_BADGE_LABELS / IMPL_BADGE_TONE）。
// 写法：UMD。浏览器里只往 window.ModelPage.sources 上挂东西；node 里 require 得到同一份对外函数（纯逻辑部分不碰 DOM、不取数）。
// 纯逻辑：parseJoinCondition / constrainedColumns / primaryKeysOf / findModelByName / cardinality / describeSources / validRelations。
//   · 关联基数（方案 §3.7.2：右键为主键 → 多对一，否则「结构上可能一对多」）：parseJoinCondition 只接受以 AND 连接的等式，每个等式两侧是「别名.列」或字面量（字符串 / 数字），行注释不算内容（块注释一律不支持，出现就判复杂），别的写法（OR、函数、括号、<>、不带别名的列……）一律「复杂条件，无法判断」；
//     cardinality 取右表（本关联别名）上被等式约束的列，与右表主键比：主键已知且被盖住 → 「覆盖配置主键」（绿，只说配置能得出的结论，悬停写明物理表的唯一约束与列类型转换没核、右表主键取当前配置）；主键已知没盖住 → 结构上可能一对多（黄）；主键未知 → 未判断（灰，不当成问题）。
//     收窄承诺（codex 102A）：与字面量的等式不算约束（隐式类型转换）；别名与列名按拼写完全一致才算命中，只在大小写上一致 → 未判断；块注释里再出现 /*（嵌套）→ 复杂条件。
//     别名声明门（codex 102R3A / Q90-B 集合级硬门）：条件里出现的每个别名都必须是「进语句的表」声明过的别名（主表 + 不带主表标记且有关联条件的来源表，拼写完全一致、不折叠大小写；只比集合，不绑顺序），
//     有一个没声明过（写错的别名、只差大小写的别名、指向没进语句的表的别名）就整条判「复杂条件」；条件引用的别名在语句里有两张表在用（重名，含只差大小写的）同样判「复杂条件」（文案写重名）；主表别名为空时按生成器的缺省别名 src 算声明过——否则被引用的别名在语句里不存在或不是配置里说的那张表，右表主键被盖住的结论不成立；门在别名大小写门之后、右表表名门之前。
//   · 右表主键只来自平台上有的东西：右表按表名找到模型（ASCII 字母不分大小写、恰好一行，与目录页 catalogRowByTableName 同口径）后——DWD 取 dwdConfig.primaryKeys；DIM 取物理表的主键列（照生成器 generateDimDDLFromConfig：SCD1 = snake_case 业务键，SCD2 / HYBRID = sk_ 代理键）；
//     ODS 取 ods_config.source_columns_snapshot 里 is_primary_key 为真的列；其余一律未知。平台内没有「唯一约束」的来源，所以文案里没有它。
//   · 上下游与实现对象来自 GET /api/models/:id/relations（形状校验与目录页 catalogValidRelations 同口径），按表名找模型用 GET /api/models 的全部模型列表。
// 页面部分（只在浏览器里用）：mount(args) 返回一个根元素，内部自己取数并画出来；
//   · 取数：打开页签时才请求；同一代次内缓存、同一个请求在途时共用（打开—切走—再打开只发一次）；配置来源与「字段口径」同一份（ModelPage.sql.sourceFor：版本包里的 config_snapshot，没有版本包时用当前配置）；
//   · 代次：每个 await 之后、应用结果之前核对 ModelPage.core.currentGen() 与当前挂载；过期的结果丢弃，缓存也不写；401 由 authFetch 交外壳登出，这里不画；
//   · DOM 一律 createElement + textContent，表名 / 别名 / 条件 / 对象名当文字，不当标签。
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.ModelPage = root.ModelPage || {};
    root.ModelPage.sources = api;
    if (typeof root.ModelPage.registerCleanup === 'function') root.ModelPage.registerCleanup(api.resetForClear);
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ---------------------------------------------------------------- 常量
  const CUSTOM_TEXT = '这张表按登记实现管理，没有来源配置。';
  const NO_CONFIG_TEXT = '没能读取这个模型的配置。';
  const NO_SOURCE_TEXT = '配置里没有来源表。';
  const COMPLEX_TEXT = '复杂条件，无法判断';
  const UNKNOWN_TEXT = '未判断：平台上没有右表的主键信息';
  const CASE_TEXT = '未判断：关联列与右表主键只在大小写上一致';
  const UNDECLARED_TEXT = '复杂条件，无法判断：关联条件里有配置没有声明的别名';   // 与 COMPLEX_TEXT 同前缀（同一类「待核」），后半句说明原因
  const DUP_ALIAS_TEXT = '复杂条件，无法判断：配置里有重名的别名';
  const ALIAS_CASE_TEXT ='未判断：关联条件里的别名只在大小写上不同';
  const COLS_CASE_TEXT = '未判断：关联条件里右表的列名只在大小写上不同';
  const NAME_CASE_TEXT = '未判断：右表名与平台登记的表名只在大小写上一致';
  // 绿色标签只说配置能直接得出的结论：关联条件覆盖了右表「当前配置」的主键列（物理表的唯一约束、列类型转换、已上线表的主键、标识符大小写规则都不在配置里），所以短标签不写「多对一」（codex 102A H4 / 102RA）
  const OK_SHORT = '覆盖配置主键';
  const OK_TEXT_HEAD = '关联条件覆盖了右表当前配置的主键 ';
  const OK_HINT = '按平台配置推断，未核物理表唯一约束与列类型转换；右表主键取当前配置';
  const BASIS_NOTE = '关联基数按平台配置推断，未核物理表唯一约束与列类型转换';
  const SHAPE_TEXT = '来源关联的内容格式不对，没能读取。';
  const NO_IMPL_TEXT = '没有挂接实现对象';
  const NO_CHECK_TEXT = '未接入核对';
  const DOWNSTREAM_HINT = '按平台配置候选匹配';
  const NO_DOWNSTREAM_TEXT = '未发现下游引用';
  // 实现对象为空时按 objectState 给的提示（文案照目录页 model-catalog.js 的 catalogBuildObjectBox）
  const IMPL_STATE_TEXT = Object.freeze({
    standard: '▢ 标准配置模型：由平台生成，实现对象只有目标表本身',
    pending: '◌ 未接入登记：这是自定义脚本模型，过程 / 视图 / 任务还没登记进来（数仓 #18）',
    companion: '↳ 伴生表：实现对象登记在主模型下',
  });
  const OBJECT_STATES = Object.freeze(['listed', 'companion', 'standard', 'pending']);
  const BADGE_HINT = Object.freeze({ doc: '文档 ↔ 生产：不一致 = 有人绕过审查改了生产（事故级）', reg: '模型中心登记 ↔ 生产：不一致 = 登记过期（卫生级）' });
  const BADGE_PREFIX = Object.freeze({ doc: '文档 ', reg: '登记 ' });
  const TONES = Object.freeze(['ok', 'bad', 'warn', 'muted']);
  const TWO_BADGE_TYPES = Object.freeze(['PROC', 'VIEW', 'TRIGGER']);
  const NO_CHECK_TYPES = Object.freeze(['TABLE', 'FDL_TASK']);
  // 页面用到的 ModelPage.sql 导出名（外壳的依赖检查按这个清单核对；DICT_TABLE 是常量，用到时再取）
  const REQUIRED_SQL = Object.freeze(['sourceFor']);
  // 页面用到的生成器（window.ModelScriptGen）函数名：DIM 右表物理主键列名的推导复用它的 toSnakeCase（外壳的依赖检查按这个清单核对）
  const REQUIRED_GEN = Object.freeze(['toSnakeCase']);
  // 认识的 SCD 类型（生成器 generateDimDDLFromConfig 只分「SCD2 / HYBRID」与其余；这里其余里只认 SCD1，别的值按未知）
  const DIM_SCD_TYPES = Object.freeze(['SCD1', 'SCD2', 'HYBRID']);

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasVal = (v) => v !== null && v !== undefined && String(v).trim() !== '';
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
  /** 仅 ASCII 字母转小写——与后端下游候选匹配 / 目录页 catalogAsciiLower 的名字归一化同口径（不用 toLowerCase，它会改动非 ASCII 字符）。 */
  const asciiLower = (s) => String(s).replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
  /** 同一页里「完整 SQL」模块的导出：浏览器里是 window.ModelPage.sql，node 里 require 同一份文件。 */
  function sqlDep() {
    if (root && root.ModelPage && root.ModelPage.sql) return root.ModelPage.sql;
    if (typeof require === 'function') return require('./model-page-sql.js');
    throw new Error('缺少 model-page-sql.js');
  }
  /** 目录页的纯函数核心（实现对象徽章的文案与色调表）：浏览器里是 window.ModelCatalogCore，node 里 require 同一份文件。 */
  function catalogCore() {
    if (root && root.ModelCatalogCore) return root.ModelCatalogCore;
    if (typeof require === 'function') return require('./model-catalog-core.js');
    throw new Error('缺少 model-catalog-core.js');
  }
  /** 脚本生成器的 toSnakeCase（DIM 物理主键列名的推导要用）：浏览器里是 window.ModelScriptGen，node 里 require 同一份文件；取不到返回 null。 */
  function snakeFn() {
    try {
      const g = root && root.ModelScriptGen ? root.ModelScriptGen : (typeof require === 'function' ? require('./model-script-gen.js') : null);
      return g && typeof g.toSnakeCase === 'function' ? g.toSnakeCase : null;
    } catch (e) { return null; }
  }
  /** 模型行里的 JSON 列（dim_config / ods_config）→ 对象：列表接口给原文字符串，也兼容已经是对象、双重 JSON 编码；不可解析一律 null。 */
  function parseJsonColumn(v) {
    if (isObj(v)) return v;
    if (typeof v !== 'string' || !v.trim()) return null;
    try {
      let x = JSON.parse(v);
      if (typeof x === 'string') x = JSON.parse(x);
      return isObj(x) ? x : null;
    } catch (e) { return null; }
  }

  // ---------------------------------------------------------------- 纯逻辑：按表名找模型
  /** 表名 → 模型列表里的行：ASCII 字母不分大小写后相等，且恰好命中一行才返回该行；0 行或多于 1 行返回 null（与目录页 catalogRowByTableName 同口径）。 */
  function findModelByName(models, name) {
    if (!Array.isArray(models) || typeof name !== 'string' || name.trim() === '') return null;   // 只处理字符串：表名不是字符串（带 toString 的对象之类）一律找不到，不去转换
    const key = asciiLower(name);   // 不去首尾空格：与目录页 catalogRowByTableName（model-catalog.js:1076–1078）同口径
    const hits = models.filter((m) => isObj(m) && typeof m.table_name === 'string' && asciiLower(m.table_name) === key);
    return hits.length === 1 ? hits[0] : null;
  }

  // ---------------------------------------------------------------- 纯逻辑：关联条件 → 等式列表
  /**
   * 条件文字 → 记号 [{ t: 'id' | 'num' | 'str' | 'dot' | 'eq' | 'other', v }]；行注释（-- 到行尾）不算内容；块注释一律不支持（出现 /* 就解析不了）；字符串里的 -- 与 /* 不是注释。解析不了返回 null。
   * 字符串字面量用单引号（'' 转义）；数字可带负号与小数点；其余字符（括号、比较符、逗号、方括号、双引号……）都记成 other，由 parseJoinCondition 判为复杂条件。
   */
  function lexCondition(text) {
    const s = str(text);
    const n = s.length;
    const toks = [];
    let i = 0;
    while (i < n) {
      const ch = s[i];
      if (/\s/.test(ch)) { i += 1; continue; }
      if (ch === '-' && s[i + 1] === '-') { while (i < n && s[i] !== '\n' && s[i] !== '\r') i += 1; continue; }
      if (ch === '/' && s[i + 1] === '*') return null;   // 块注释一律不支持（SQL Server 的块注释可嵌套，`/*/` 还会让起止符重叠，解析器不去追）：字符串之外只要出现 /* 就整条判复杂条件（codex 102R 第 25 节：集合级硬门，不再补解析器）
      if (ch === "'") {
        let j = i + 1, v = '';
        for (;;) {
          if (j >= n) return null;   // 字符串没有收尾
          if (s[j] === "'") { if (s[j + 1] === "'") { v += "'"; j += 2; continue; } break; }
          v += s[j]; j += 1;
        }
        toks.push({ t: 'str', v });
        i = j + 1;
        continue;
      }
      const word = /^[A-Za-z_][A-Za-z0-9_]*/.exec(s.slice(i, i + 256));
      if (word) { toks.push({ t: 'id', v: word[0] }); i += word[0].length; continue; }
      const num = /^-?\d+(?:\.\d+)?/.exec(s.slice(i, i + 64));
      if (num) { toks.push({ t: 'num', v: num[0] }); i += num[0].length; continue; }
      if (ch === '.') { toks.push({ t: 'dot', v: ch }); i += 1; continue; }
      if (ch === '=') { toks.push({ t: 'eq', v: ch }); i += 1; continue; }
      toks.push({ t: 'other', v: ch });
      i += 1;
    }
    return toks;
  }
  /**
   * 关联条件 → 等式列表 [{ l, r }]，两侧是 { alias, col }（别名.列）或 { lit: true, v }（字符串 / 数字字面量）；
   * 只接受「等式 AND 等式 AND …」，别的写法（OR、函数、括号、<>、不带别名的列、空条件……）一律返回 null（复杂条件）。
   */
  function parseJoinCondition(text) {
    const toks = lexCondition(text);
    if (!toks || !toks.length) return null;
    let p = 0;
    const operand = () => {
      const t = toks[p];
      if (!t) return null;
      if (t.t === 'str' || t.t === 'num') { p += 1; return { lit: true, v: t.v }; }
      if (t.t === 'id' && toks[p + 1] && toks[p + 1].t === 'dot' && toks[p + 2] && toks[p + 2].t === 'id') { const o = { alias: t.v, col: toks[p + 2].v }; p += 3; return o; }
      return null;
    };
    const eqs = [];
    for (;;) {
      const l = operand();
      if (!l) return null;
      if (!toks[p] || toks[p].t !== 'eq') return null;
      p += 1;
      const r = operand();
      if (!r) return null;
      eqs.push({ l, r });
      if (p >= toks.length) break;
      if (toks[p].t === 'id' && toks[p].v.toUpperCase() === 'AND') { p += 1; continue; }
      return null;
    }
    return eqs;
  }
  /**
   * 右表（别名 alias）上被等式约束的列：Map<条件里写的列名, 同一个列名>（拼写原样，不折叠大小写）。一个等式一侧是右表的列、另一侧是别的表的列才算约束；
   * 两侧都是右表的列（右表自己跟自己比）或都不是右表的列，都不约束右表相对左边的行数。
   * 收窄承诺（codex 102A H2 / H3）：① 与字面量的等式不算约束（字符型主键对数字字面量会做隐式类型转换，`'1'` 与 `'01'` 都能命中，页面看不出主键列的类型）——条件里照写、不让条件变复杂，只是覆盖计算时忽略；
   *   ② 别名与列名按拼写完全一致才算同一个（区分大小写的库里 id 与 ID 可以是两个列；别名只差大小写时视为不同别名——找不到右表别名就是「条件里没有约束右表的列」）。
   */
  function constrainedColumns(eqs, alias) {
    const a = str(alias);
    const out = new Map();
    for (const { l, r } of eqs) {
      const lr = !l.lit && l.alias === a, rr = !r.lit && r.alias === a;
      if (lr === rr) continue;
      const side = lr ? l : r, other = lr ? r : l;
      if (other.lit) continue;
      if (!out.has(side.col)) out.set(side.col, side.col);
    }
    return out;
  }

  // ---------------------------------------------------------------- 纯逻辑：右表主键与基数
  /**
   * 模型行 → 主键列名数组（顺序同配置）；平台上没有主键信息时返回 null（未知）：
   *   DWD：dwdConfig.primaryKeys（生成器 generateDwdDDL 的 PRIMARY KEY 用的就是它，model-script-gen.js:2490 / :2566；没配置时生成器默认 ['id']，这里按未知）；
   *   DIM：物理表的主键列，照生成器 generateDimDDLFromConfig（model-script-gen.js:151–233）推出——SCD1 = toSnakeCase(businessKey)（:165、:230），SCD2 / HYBRID = 'sk_' + toSnakeCase(businessKey) 去掉结尾 _id（:216）；
   *   toSnakeCase 取生成器的导出（ModelScriptGen.toSnakeCase，:3461），不另写一份；scdType 不是 SCD1 / SCD2 / HYBRID、没有业务键、生成器没有这个函数都按未知。（方案 §3.7.2 写的「业务键 + 版本键」是源字段名，不是物理主键列，已按主会话裁定改成这里的规则。）
   *   ODS：ods_config.source_columns_snapshot 里 is_primary_key 为真（true / 1）的列的 column_name；
   *   其余分层、读不出配置、主键为空都是未知。dim_config / ods_config 可以是原文字符串（列表接口）也可以是对象。
   *   fail-closed：DWD 的 primaryKeys 只要有一个元素不是非空字符串、ODS 只要有一列的 is_primary_key 不属于 {true, false, 0, 1}（或被标为主键的列 column_name 不是非空字符串）就按未知，不静默丢掉坏元素后拿剩下的去判。
   *   右表是登记实现（config_mode = custom）或伴生表（companion_of 非空）时没有这套配置、一律未知。
   *   已知限制：这里取的是右表模型「当前配置」的主键，不是它已上线版本包里的配置（两者可能不同），本批不改。
   */
  function primaryKeysOf(model) {
    if (!isObj(model)) return null;
    if (model.config_mode === 'custom' || hasVal(model.companion_of)) return null;
    const layer = str(model.layer).toUpperCase();
    let cols = [];
    if (layer === 'DWD') {
      const cfg = parseJsonColumn(model.dim_config);
      const dc = cfg && isObj(cfg.dwdConfig) ? cfg.dwdConfig : null;
      if (!dc || !Array.isArray(dc.primaryKeys)) return null;
      if (!dc.primaryKeys.every((k) => typeof k === 'string' && k.trim() !== '')) return null;
      cols = dc.primaryKeys.map((k) => k.trim());
    } else if (layer === 'DIM') {
      const cfg = parseJsonColumn(model.dim_config);
      const sc = cfg && isObj(cfg.scdConfig) ? cfg.scdConfig : null;
      const snake = snakeFn();
      if (!sc || !snake || !hasVal(sc.businessKey) || !DIM_SCD_TYPES.includes(sc.scdType)) return null;
      try {
        const base = snake(String(sc.businessKey));   // 业务键 → snake_case：生成器（generateDimDDLFromConfig）建表前先做这一步
        cols = [sc.scdType === 'SCD1' ? base : 'sk_' + base.replace(/_id$/, '')];   // SCD1：业务键本身是主键；SCD2 / HYBRID：代理键 sk_<业务键去掉结尾 _id>（版本键不进主键）
      } catch (e) { return null; }
    } else if (layer === 'ODS') {
      const oc = parseJsonColumn(model.ods_config);
      const snap = oc && Array.isArray(oc.source_columns_snapshot) ? oc.source_columns_snapshot : null;
      if (!snap) return null;
      if (!snap.every((c) => isObj(c) && [true, false, 0, 1].includes(c.is_primary_key))) return null;
      const marked = snap.filter((c) => c.is_primary_key === true || c.is_primary_key === 1);
      if (!marked.every((c) => typeof c.column_name === 'string' && c.column_name.trim() !== '')) return null;
      cols = marked.map((c) => c.column_name.trim());
    } else return null;
    return cols.length ? cols : null;
  }
  /** 名字里有没有「ASCII 不分大小写相等、但拼写不同」的一对（别名之间 / 列名之间都用它；拼写完全相同的重复不算）。 */
  function nameClash(names) {
    const seen = new Map();
    for (const raw of names) {
      const nm = str(raw), k = asciiLower(nm);
      if (seen.has(k) && seen.get(k) !== nm) return true;
      seen.set(k, nm);
    }
    return false;
  }
  /** 两组名字之间有没有「ASCII 不分大小写相等、但拼写不同」的一对（组内部的差异不算）。 */
  function crossClash(as, bs) {
    return as.some((a) => bs.some((b) => str(a) !== str(b) && asciiLower(str(a)) === asciiLower(str(b))));
  }
  // 关联方式：只有 LEFT JOIN / LEFT OUTER JOIN / INNER JOIN / JOIN 才按右表主键判基数（RIGHT / FULL 会把右表没匹配上的行补进结果，CROSS 没有条件，主表粒度都不再保证）。
  // 写法归一：去首尾空白、多个空白并成一个、转大写。空值（空串 / null / 缺省）判 warn「关联方式未填写」：model-script-gen.js:734 的 buildFromClause（全量 / 增量脚本，DWD 的三份脚本也走它）
  // 直接拼 ${t.joinType}，没有缺省，空值时会写出字面的 "undefined JOIN"（:786 / :1162 / :1761 语句头注释里的 `|| 'LEFT JOIN'` 只是注释，没有缺省效果）。
  const JUDGED_JOINS = Object.freeze(['LEFT JOIN', 'LEFT OUTER JOIN', 'INNER JOIN', 'JOIN']);
  const JOIN_EMPTY_TEXT = '关联方式未填写：全量 / 增量脚本会写出 undefined JOIN，请补填';
  const joinTypeKey = (v) => String(v).trim().replace(/\s+/g, ' ').toUpperCase();
  /**
   * 一个关联的基数判定。join = 来源表配置条目（用 alias / joinType / joinCondition），rightModel = 右表按表名找到的模型行（没找到 / 命中多行传 null）。返回：
   *   { level: 'ok' | 'warn' | 'unknown', code: 'one' | 'fan' | 'complex' | 'jointype' | 'jointype-empty' | 'unknown' | 'case' | 'alias-case' | 'cols-case' | 'name-case', short, text, hint? }（describeSources 另给不判基数的 'nostmt'）；
   *   关联方式为空 → warn / jointype-empty / 「待核」；不在 JUDGED_JOINS 里 → warn / jointype / 「待核」（都先于别的判断）；复杂条件 → warn / complex / 「待核」；主键未知 → unknown / 「未判断」；
   *   rightNameCase（第三个参数，describeSources 算）= 右表是靠不分大小写找到、表名拼写与配置不同的行 → unknown / name-case；
   *   declared（第四个参数，describeSources 算）= Set，进语句的表声明过的别名（主表的别名 + 所有「!isPrimary 且有关联条件」的来源表的别名，拼写原样、空串不入集合；口径同生成器 model-script-gen.js:732 与 :1898）：
   *   条件里任何一个非字面量一侧的别名不在其中 → warn / complex / 「待核」，文案 UNDECLARED_TEXT；declared 不是 Set（调用方漏传）按同样的结果处理（fail-closed）。主表存在但别名为空时 declared 里是 'src'（生成器的缺省别名），没有主表时不加。
   *   这道门（codex 102R3A / Q90-B 集合级硬门）在别名大小写门之后、右表表名门之前；只比集合、不绑顺序，被引用的表是否排在前面不影响；
   *   dup（第五个参数，describeSources 算）= Set，进语句的表里「同一个别名（含只差大小写的）出现两次及以上」的别名拼写：条件引用（非字面量一侧）到其中任何一个 → warn / complex / 「待核」，文案 DUP_ALIAS_TEXT（语句里引用指向哪一张表说不清）；
   *   declared 或 dup 漏传（不是 Set）时 fail-closed，显示的是未声明文案 UNDECLARED_TEXT（编码错误按保守方向处理，不放行）；重名门紧跟声明门、先于右表表名门；
   *   别名之间（含右表别名）只差大小写 → unknown / alias-case；被约束列之间只差大小写 → unknown / cols-case；被约束列与主键列之间只差大小写 → unknown / case（主键列内部的差异不算；这几道先于覆盖判断）；
   *   主键被盖住（字面量等式不算约束）→ ok / 「覆盖配置主键」（hint 写明未核物理表约束与列类型转换、右表主键取当前配置）；没盖住 → warn / fan / 「可能扩行」。
   */
  function cardinality(join, rightModel, rightNameCase, declared, dup) {
    const j = isObj(join) ? join : {};
    if (!hasVal(j.joinType)) return { level: 'warn', code: 'jointype-empty', short: '待核', text: JOIN_EMPTY_TEXT };
    if (!JUDGED_JOINS.includes(joinTypeKey(j.joinType))) return { level: 'warn', code: 'jointype', short: '待核', text: '关联方式为 ' + str(j.joinType).trim() + '，主表粒度不保证' };
    const eqs = parseJoinCondition(j.joinCondition);
    if (!eqs) return { level: 'warn', code: 'complex', short: '待核', text: COMPLEX_TEXT };
    // 集合级硬门（codex 102R）：标识符大小写有歧义一律「未判断」，不去猜库的大小写规则，覆盖判断只在没有任何大小写歧义时进行
    if (nameClash([j.alias, ...eqs.flatMap((e) => [e.l, e.r]).filter((o) => !o.lit).map((o) => o.alias)])) return { level: 'unknown', code: 'alias-case', short: '未判断', text: ALIAS_CASE_TEXT };
    // 别名声明门（codex 102R3A / Q90-B 集合级硬门）：条件里引用的别名必须是进语句的表声明过的别名（拼写完全一致，只比集合不绑顺序）；declared 不是 Set 时 fail-closed
    if (!(declared instanceof Set) || eqs.flatMap((e) => [e.l, e.r]).filter((o) => !o.lit).some((o) => !declared.has(o.alias))) return { level: 'warn', code: 'complex', short: '待核', text: UNDECLARED_TEXT };
    // 重名别名门（同处）：条件引用的别名在语句里有两张表在用（含只差大小写的）→ 引用指向哪一张说不清，一律复杂；dup 不是 Set 同样 fail-closed（显示未声明文案）
    if (!(dup instanceof Set)) return { level: 'warn', code: 'complex', short: '待核', text: UNDECLARED_TEXT };
    if (eqs.flatMap((e) => [e.l, e.r]).filter((o) => !o.lit).some((o) => dup.has(o.alias))) return { level: 'warn', code: 'complex', short: '待核', text: DUP_ALIAS_TEXT };
    // 右表模型只在表名拼写完全一致时才借用它的配置主键；只在大小写上一致（目录页口径的不分大小写命中）= 可能是另一张表，一律未判断（codex 102R2A，与 G2 同一道硬门）
    if (rightNameCase) return { level: 'unknown', code: 'name-case', short: '未判断', text: NAME_CASE_TEXT };
    const keys = primaryKeysOf(rightModel);
    if (!keys) return { level: 'unknown', code: 'unknown', short: '未判断', text: UNKNOWN_TEXT };
    const got = constrainedColumns(eqs, j.alias);
    // 两步：① 受约束列内部有只差大小写的一对；② 受约束列与主键列之间有只差大小写的一对。主键列内部的大小写差异不触发（覆盖判断照常）
    if (nameClash([...got.keys()])) return { level: 'unknown', code: 'cols-case', short: '未判断', text: COLS_CASE_TEXT };
    if (crossClash([...got.keys()], keys)) return { level: 'unknown', code: 'case', short: '未判断', text: CASE_TEXT };
    if (keys.every((k) => got.has(k))) return { level: 'ok', code: 'one', short: OK_SHORT, text: OK_TEXT_HEAD + keys.join('、'), hint: OK_HINT };
    const cols = [...got.values()];
    return { level: 'warn', code: 'fan', short: '可能扩行', text: cols.length ? '结构上可能一对多：右侧 ' + cols.join('、') + ' 不是主键' : '结构上可能一对多：条件里没有约束右表的列' };
  }

  // ---------------------------------------------------------------- 纯逻辑：来源配置 → 来源链与关联表的内容
  // 各脚本里关联怎么进语句（model-script-gen.js）：
  //   · DWD 的全量 / 增量 / FDL 三份脚本（generateDwdFdlScript :2935、:2694、:2788 都调它）和 DIM 的全量 / 增量脚本（:773、:1150），FROM 都来自 buildFromClause（:716–743）：自定义 FROM 生效时整段换成自定义内容（:722），没有主表时是占位 'ods_source_table src'（:727，不拼关联、不追加 APPLY），
  //     否则主表 + 「!isPrimary && joinCondition」的关联（用配置的 joinType，:732–734）+ APPLY（:738）；
  //   · DIM 的 FDL 脚本（generateFdlNodeScript）不走 buildFromClause：关联一律拼成 LEFT JOIN（:1898–1899，不看 joinType、不看自定义 FROM、不看有没有主表），APPLY 另按 types 含 APPLY 且 applyContent 非空追加（:1904–1913，只认 types 新格式），用在 :2062–2063 与 :2141、:2168。
  const CUSTOM_FROM_NOTE = 'FROM 子句为自定义写法（高级 SQL），以上关联不进语句，关联基数不判断';
  const NO_MAIN_NOTE = '配置里没有标记主表：语句里的 FROM 是占位写法，不拼关联，关联基数不判断';
  const DIM_CUSTOM_NOTE = '全量 / 增量脚本的 FROM 为自定义写法（高级 SQL）；FDL 脚本仍按以下关联（一律 LEFT JOIN）拼接';
  const DIM_NO_MAIN_NOTE = '配置里没有标记主表：全量 / 增量脚本的 FROM 是占位写法；FDL 脚本仍按以下关联（一律 LEFT JOIN）拼接';
  const DIM_FDL_EMPTY_TEXT = '关联方式未填写（FDL 脚本按 LEFT JOIN 拼接）';
  const FDL_COND_HEAD = 'LEFT JOIN（FDL 脚本按 LEFT 拼接）';
  const DIM_EMPTY_NOTE = '配置里没有来源表：FDL 脚本没有关联可拼，仍会追加 APPLY 子句';
  const APPLY_WARN = 'APPLY 子句：无法判断是否扩行，请检查（高级 SQL）';
  const IGNORED_NO_COND = '没有关联条件';
  const IGNORED_DUP_MAIN = '重复的主表标记';
  /**
   * 高级 SQL 对 FROM 子句的影响，条件与生成器 buildFromClause（model-script-gen.js:716–743）逐项相同，DWD 与 DIM 都是配置顶层的 advancedSql（model-page-sql.js 的 generateFor 也这么取）：
   *   types = advancedSql.types，没有就取旧格式 advancedSql.type（不是 NONE 时）；customFrom = types 含 CUSTOM_FROM 且 customFromContent 非空（直接用它当 FROM，sourceTables 的关联都不进语句，:722）；
   *   apply = types 含 APPLY 且 applyContent 非空（追加在关联之后，:738）。types 不是数组时按没有（生成器对字符串会按子串判，不会出现）。
   */
  function fromModeOf(config) {
    const adv = isObj(config) && isObj(config.advancedSql) ? config.advancedSql : null;
    if (!adv) return { customFrom: false, apply: false };
    const types = adv.types || (adv.type && adv.type !== 'NONE' ? [adv.type] : []);
    const has = (t) => Array.isArray(types) && types.includes(t);
    return { customFrom: has('CUSTOM_FROM') && !!adv.customFromContent, apply: has('APPLY') && !!adv.applyContent };
  }
  /** DIM 的 FDL 脚本里 APPLY 是否生效：条件照 model-script-gen.js:1904–1913（advancedSql.types 含 APPLY 且 applyContent 非空，不认旧格式 type）。 */
  function fdlApplyOf(config) {
    const adv = isObj(config) && isObj(config.advancedSql) ? config.advancedSql : null;
    return !!adv && Array.isArray(adv.types) && adv.types.includes('APPLY') && !!adv.applyContent;
  }
  const linkIdOf = (row, selfId) => (isObj(row) && Number.isInteger(row.id) && row.id > 0 && String(row.id) !== String(selfId) ? row.id : null);
  const condText = (j) => [str(j.joinType).trim(), str(j.joinCondition).trim()].filter(Boolean).join(' · ');
  /**
   * 配置 + 全部模型 → 来源链与关联表要画的内容：
   *   { empty, main: { name, alias, linkId } | null, system, nJoins, nDict, others: [{ alias, name, cond, linkId, card }], ignored: [{ alias, name, cond, linkId, reason }], dict: [{ alias, name, cond, linkId }], warns: [{ alias, text }], customFrom, apply, note, neutral }
   *   layer = 本模型的分层：DWD 的三份脚本和 DIM 的全量 / 增量脚本在自定义 FROM 生效或没有主表时关联不进语句（neutral：不判基数，note 写原因）；DIM 的 FDL 脚本不走 buildFromClause，仍一律按 LEFT JOIN 拼关联与 APPLY（这时关联按 LEFT JOIN 判、note 写明，见上面的生成器行号）
   *   主表 = 第一个 isPrimary 的来源表；进语句的关联 = 不带主表标记且有关联条件的来源表（其余进 ignored，不计入关联数）；字典翻译 = 右表名等于 ModelPage.sql.DICT_TABLE 的关联（集中成组，不判基数）；
   *   system = 主表按表名找到 ODS 模型且有 source_system 时的来源系统名；warns = 被判为「可能扩行」或「复杂条件」的关联（别名 + 文案）。
   */
  function describeSources(config, models, selfId, layer) {
    const tables = isObj(config) && Array.isArray(config.sourceTables) ? config.sourceTables.filter(isObj) : [];
    const mainAt = tables.findIndex((t) => t.isPrimary);   // 主表 = 第一个 isPrimary（生成器 buildFromClause :726 的 find）
    const dictName = sqlDep().DICT_TABLE;
    const mode = fromModeOf(config);
    const isDim = str(layer).toUpperCase() === 'DIM';
    const stmtJoins = !mode.customFrom && mainAt >= 0;   // 全量 / 增量脚本（DWD 三份脚本）的 FROM 是否拼关联
    const fdlOnly = isDim && !stmtJoins;                  // DIM：全量 / 增量不拼，但 FDL 脚本仍一律按 LEFT JOIN 拼
    const neutral = !isDim && !stmtJoins;                 // DWD：关联不进任何语句，不判基数
    // 没有任何来源表的 DIM：FDL 脚本没有关联可拼，但 APPLY 照样追加（generateFdlNodeScript :1909–1913 只看 advancedSql，不看来源表，用在 :2063 / :2141；没有主表时 FROM 用占位表名 ods_source_table :1694）——所以仍要把 APPLY 提醒与这句说明显示出来（codex 102A M2）
    const note = stmtJoins ? null : (isDim && tables.length === 0 ? DIM_EMPTY_NOTE : (mode.customFrom ? (isDim ? DIM_CUSTOM_NOTE : CUSTOM_FROM_NOTE) : (isDim ? DIM_NO_MAIN_NOTE : NO_MAIN_NOTE)));
    const neutralCard = Object.freeze({ level: 'unknown', code: 'nostmt', short: '不判断', text: note });
    const applyOn = isDim ? (fdlOnly ? fdlApplyOf(config) : mode.apply) : (mode.apply && stmtJoins);
    // 声明过的别名（别名声明门用）：主表的别名 + 所有进语句的关联表的别名（口径同生成器 :732 / :1898 的 !isPrimary && joinCondition，字典组的表也算；拼写原样，空串不入集合）；没进语句的表（无关联条件、重复的主表标记）不算
    // 主表存在但别名为空：生成器用 'src'（buildFromClause :729 的 primaryTable.alias || 'src'，DIM FDL 脚本 :1693 同）所以 'src' 算声明过；没有主表时 FROM 是占位表（:727 / :1694），不加
    // 重名（codex 预筛 / 主会话裁定）：声明过的别名按 ASCII 小写分组（与 nameClash 同一个折叠函数），同组出现两次及以上（拼写完全相同的重复也算）的别名记入 dup；语句里两张表用了同一个（或只差大小写的）别名，条件里的引用指向哪一张说不清
    const declared = new Set(), declaredList = [];
    const declare = (a) => { declared.add(a); declaredList.push(a); };
    if (mainAt >= 0 && str(tables[mainAt].alias) !== '') declare(str(tables[mainAt].alias));
    if (mainAt >= 0 && str(tables[mainAt].alias) === '') declare('src');
    for (const t of tables) if (!t.isPrimary && t.joinCondition && str(t.alias) !== '') declare(str(t.alias));
    const dup = new Set(), groups = new Map();
    for (const a of declaredList) { const k = asciiLower(a); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
    for (const g of groups.values()) if (g.length >= 2) g.forEach((a) => dup.add(a));
    const out = { empty: tables.length === 0, main: null, system: null, nJoins: 0, nDict: 0, others: [], ignored: [], dict: [], warns: [], customFrom: mode.customFrom, apply: applyOn, note, neutral };
    if (mainAt >= 0) {
      const t = tables[mainAt];
      const row = findModelByName(models, t.name);
      out.main = { name: str(t.name), alias: str(t.alias), linkId: linkIdOf(row, selfId) };
      if (row && str(row.layer).toUpperCase() === 'ODS' && hasVal(row.source_system)) out.system = String(row.source_system).trim();
    }
    tables.forEach((t, i) => {
      if (i === mainAt) return;
      const row = findModelByName(models, t.name);
      const base = { alias: str(t.alias), name: str(t.name), cond: condText(t), linkId: linkIdOf(row, selfId) };
      // 进语句的关联只有「不是主表标记、且有关联条件」的来源表（生成器 :732 的 filter(t => !t.isPrimary && t.joinCondition)）：第二个及以后的 isPrimary 表、没有关联条件的表单列，不计入关联数、不判基数
      if (t.isPrimary) { out.ignored.push({ ...base, reason: IGNORED_DUP_MAIN }); return; }
      if (!t.joinCondition) { out.ignored.push({ ...base, reason: IGNORED_NO_COND }); return; }
      out.nJoins += 1;
      // DIM 且只有 FDL 在拼：关联一律是 LEFT JOIN（不看配置的 joinType，:1899），条件列也按这个有效的关联方式显示，不照抄配置里的（配置写 RIGHT JOIN 时条件列与徽章不能互相矛盾；codex 102A M1）
      if (fdlOnly) base.cond = [FDL_COND_HEAD, str(t.joinCondition).trim()].filter(Boolean).join(' · ');
      // 缺填关联方式的独立提醒在字典分组提前返回之前判（字典行仍不判基数，但配置缺项照样提醒；codex 102RA L-a）
      if (fdlOnly && !hasVal(t.joinType)) out.warns.push({ alias: base.alias, text: DIM_FDL_EMPTY_TEXT });
      if (str(t.name) === dictName) { out.nDict += 1; out.dict.push(base); return; }
      if (neutral) { out.others.push({ ...base, card: neutralCard }); return; }   // DWD 且关联不进语句（自定义 FROM / 没有主表）：不判基数
      // DIM 且只有 FDL 在拼：一律按 LEFT JOIN 判基数；配置里关联方式为空时 FDL 脚本照样拼 LEFT JOIN（不写 undefined），基数照常判，「关联方式未填写」另列一条独立提醒（全量 / 增量脚本本来的写法有问题）
      const nameCase = !!row && str(row.table_name) !== str(t.name);   // 链接仍按目录页口径（不分大小写、恰好一行）匹配；判基数要求表名拼写完全一致
      const cd = fdlOnly ? cardinality({ ...t, joinType: 'LEFT JOIN' }, row, nameCase, declared, dup) : cardinality(t, row, nameCase, declared, dup);
      out.others.push({ ...base, card: cd });
      if (cd.level === 'warn') out.warns.push({ alias: base.alias, text: cd.text });
    });
    if (applyOn) out.warns.push({ alias: '', text: APPLY_WARN });   // APPLY 追加在关联之后：无法判断是否扩行
    return out;
  }

  // ---------------------------------------------------------------- 纯逻辑：/relations 回包的形状校验（与目录页 catalogValidRelations 同口径）
  /**
   * 不符合一律按加载失败处理，不渲染半截数据：upstream 每项是对象，name / source_system / source_table 为字符串或空；downstream 每项是对象，id 正整数、table_name 非空字符串、table_comment 字符串或空；
   * objects 每项是对象，obj_name 非空字符串，obj_type / schema_name / summary / role / verified_at 字符串或空，badges 为对象（doc / reg 字符串或空，failure 为对象，at / error 字符串或空）；objectState 是四个取值之一。
   */
  function validRelations(d) {
    if (!(isObj(d) && Array.isArray(d.upstream) && Array.isArray(d.downstream) && Array.isArray(d.objects) && OBJECT_STATES.includes(d.objectState))) return false;
    const strOrNull = (v) => v === undefined || v === null || typeof v === 'string';
    const upOk = (u) => isObj(u) && strOrNull(u.name) && strOrNull(u.source_system) && strOrNull(u.source_table);
    const downOk = (x) => isObj(x) && typeof x.id === 'number' && Number.isInteger(x.id) && x.id > 0 && typeof x.table_name === 'string' && x.table_name !== '' && strOrNull(x.table_comment);
    const failOk = (f) => f === undefined || f === null || (isObj(f) && strOrNull(f.at) && strOrNull(f.error));
    const badgesOk = (b) => b === undefined || b === null || (isObj(b) && strOrNull(b.doc) && strOrNull(b.reg) && failOk(b.failure));
    const objOk = (o) => isObj(o) && typeof o.obj_name === 'string' && o.obj_name !== '' && strOrNull(o.obj_type) && strOrNull(o.schema_name) && strOrNull(o.summary) && strOrNull(o.role) && strOrNull(o.verified_at) && badgesOk(o.badges);
    return d.upstream.every(upOk) && d.downstream.every(downOk) && d.objects.every(objOk);
  }

  // ---------------------------------------------------------------- 纯逻辑：GET /api/models 回包的形状校验
  /**
   * 模型列表只用来按表名找模型，但每一行里实际被读到的字段都要先验过（codex 102A M3）：整份不合格按加载失败处理（与关系回包同一种处理），不丢行也不带病入缓存。
   * 每行是对象；id 正整数；table_name 字符串；layer / config_mode / source_system 字符串或空；companion_of 字符串、数字或空；dim_config / ods_config 字符串、对象或空。
   */
  function validModelList(list) {
    const strOrNull = (v) => v === undefined || v === null || typeof v === 'string';
    const jsonOk = (v) => v === undefined || v === null || typeof v === 'string' || isObj(v);
    const rowOk = (m) => isObj(m) && typeof m.id === 'number' && Number.isInteger(m.id) && m.id > 0 && typeof m.table_name === 'string' && strOrNull(m.layer) && strOrNull(m.config_mode) && strOrNull(m.source_system) && (m.companion_of === undefined || m.companion_of === null || typeof m.companion_of === 'string' || typeof m.companion_of === 'number') && jsonOk(m.dim_config) && jsonOk(m.ods_config);
    return Array.isArray(list) && list.every(rowOk);
  }

  // ---------------------------------------------------------------- 页面部分（浏览器）：取数与缓存
  // cache.done = 本代次内已读到的结果（模型编号 → { rel, models }）；cache.inflight = 在途的请求（同一个请求共用）；tasks 不随 clearState 清空，测试用 whenIdle 等它们结束
  const cache = { gen: -1, done: new Map(), inflight: new Map() };
  const tasks = new Set();
  const S = { current: null };
  /** clearState 时登记的清理函数：缓存清掉，当前挂载作废（进行中的取数回来后不再画）。 */
  function resetForClear() { cache.gen = -1; cache.done = new Map(); cache.inflight = new Map(); S.current = null; }
  const coreOf = () => (root && root.ModelPage ? root.ModelPage.core : null);
  const curGen = () => coreOf().currentGen();
  /** 点击与回包的统一核对：这次挂载仍是当前的、代次没变（页面没有清理 / 重新取数）、被操作的节点还在文档里。 */
  const live = (cur, node) => S.current === cur && cur.gen === curGen() && !!node && node.isConnected;
  function syncCache() { const g = curGen(); if (cache.gen !== g) { cache.gen = g; cache.done = new Map(); cache.inflight = new Map(); } }
  /** 测试用：缓存里现在有什么（已读到的模型编号、在途的模型编号）。 */
  function peekCache() { return { gen: cache.gen, doneKeys: [...cache.done.keys()], inflightKeys: [...cache.inflight.keys()], doneDown: [...cache.done.entries()].map(([k, v]) => [k, v.rel.downstream.map((d) => d.table_name)]), doneModelN: [...cache.done.entries()].map(([k, v]) => [k, v.models.length]) }; }
  /** 测试用：所有实际发出的请求（聚合任务、每一个 GET，含已过期、被丢弃、提前收场之后才落定的）都结束之后落定（codex 102RA L-b：不只等聚合任务）。 */
  function whenIdle() { return Promise.all([...tasks]).then(() => undefined); }

  /** 每个实际发出的请求都登记进 tasks，直到它自己落定（getJson 从不 reject）。 */
  function getJson(url) {
    const p = fetchJson(url);
    tasks.add(p);
    const done = () => tasks.delete(p);
    p.then(done, done);
    return p;
  }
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
    if (res.status === 403) return '没有权限查看来源关联。';
    if (res.status === 404) return '没有找到这个模型的来源关联。';
    if (res.networkError) return '网络连接失败，没能读取来源关联。';
    if (res.bad) return SHAPE_TEXT;
    return '没能读取来源关联（' + (res.status || '无响应') + '）。';
  }
  /**
   * 并行的几件事：任何一件先给出「到此为止」的结果（ends 判定为真：401、确定的失败、过期）就立刻用它收场，不等其余的；都正常才按原顺序返回全部结果。
   * 其余还在途的请求照常落定、结果没人用（它们回来时代次 / 挂载已经对不上，也不会写缓存或覆盖重试之后的结果）——所以一个请求悬挂不会让页签一直停在读取中、用户点不了重试（codex 102A M4）。
   */
  function firstEndOrAll(jobs, ends) {
    return new Promise((resolve, reject) => {
      const out = new Array(jobs.length);
      let left = jobs.length;
      jobs.forEach((p, i) => Promise.resolve(p).then((r) => {
        if (ends(r, i)) { resolve({ end: r }); return; }
        out[i] = r;
        left -= 1;
        if (left === 0) resolve({ all: out });
      }, reject));
    });
  }
  /**
   * 取这个模型的关系（GET /api/models/:id/relations）与全部模型列表（GET /api/models，只用来按表名找模型）。返回 Promise：{ stale } / { unauthorized } / { error } / { data: { rel, models } }。
   * 同一代次内读到的结果缓存、在途的请求共用；回包回来之后先核对代次（过期的回包不写缓存、不画），出错不缓存（重试会重新请求）；两个请求里第一个确定失败（401 / 非 2xx / 网络错）到达就收场，不等另一个。
   */
  /** 每个请求的回包在交给聚合器之前先独立做结构校验：结构错误是这个请求自己的确定失败（bad），不用等另一路（codex 102RA M-a）。 */
  const checked = (p, valid) => p.then((x) => (x.ok && !valid(x.body) ? { ok: false, status: x.status, bad: true } : x));
  /** fresh = 用户点「重试」：一律新发请求、替换旧的在途任务（同代次内切页签再回来才复用在途请求；codex 102RA M-b）。 */
  function requestData(modelId, fresh) {
    syncCache();
    const key = String(modelId);
    if (fresh) { cache.done.delete(key); cache.inflight.delete(key); }
    if (cache.done.has(key)) return Promise.resolve({ data: cache.done.get(key) });
    if (cache.inflight.has(key)) return cache.inflight.get(key);
    const gen = curGen();
    const task = (async () => {
      const fin = await firstEndOrAll([checked(getJson('/api/models/' + encodeURIComponent(key) + '/relations'), validRelations), checked(getJson('/api/models'), validModelList)], (x, i) => !!(x.unauthorized || !x.ok));
      if (gen !== curGen()) return { stale: true };   // 回包回来之后、写缓存与应用之前核对代次
      if (cache.gen === gen && cache.inflight.get(key) !== task) return { stale: true };   // 同代次内被重试换掉的旧任务：迟到了也不写缓存、不渲染
      if (fin.end && fin.end.unauthorized) return { unauthorized: true };
      if (fin.end) return { error: failText(fin.end) };
      const [r, l] = fin.all;
      const data = { rel: r.body, models: l.body };
      cache.done.set(key, data);
      return { data };
    })();
    cache.inflight.set(key, task);
    tasks.add(task);
    const settle = () => { tasks.delete(task); if (cache.inflight.get(key) === task) cache.inflight.delete(key); };
    task.then(settle, settle);
    return task;
  }

  // ---------------------------------------------------------------- 页面部分：DOM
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
  /** 指向另一个模型的链接：新模型页的地址写成只带查询串的相对链接（浏览器按当前页面路径解析），C3g 把临时文件改名时不用跟着改。 */
  function modelLink(id, text) {
    const a = mark(el('a', 'mp-src-link', text), 'sources-link');
    a.href = '?id=' + id;
    a.setAttribute('data-id', String(id));
    return a;
  }
  const nameOrLink = (name, linkId) => (linkId !== null ? modelLink(linkId, name) : el('span', 'mp-src-plain', name));
  const card = (name, title) => { const c = mark(el('section', 'mp-src-card'), name); c.appendChild(el('h3', 'mp-src-title', title)); return c; };

  /** 来源链：[来源系统 →] <主表名> 主表 + N 个关联（M 个字典翻译） → <本表>。 */
  function chainNode(view, model) {
    const box = mark(el('div', 'mp-src-chain'), 'sources-chain');
    const item = (role, kids) => { const n = mark(el('span', 'mp-src-node'), 'sources-chain-item'); n.setAttribute('data-role', role); return append(n, ...kids); };
    const sep = (s) => { const n = el('span', 'mp-src-sep', s); n.setAttribute('aria-hidden', 'true'); return n; };
    if (view.system !== null) append(box, item('system', [el('span', '', view.system)]), sep('→'));
    append(box, item('main', view.main ? [el('b', 'mp-src-mono', view.main.name), el('span', '', ' 主表')] : [el('span', '', '（配置里没有标记主表）')]), sep('+'));
    append(box, item('joins', [el('span', '', view.nJoins + ' 个关联（' + view.nDict + ' 个字典翻译）' + (view.neutral ? '（不进语句）' : ''))]), sep('→'));   // DWD 的关联不进语句（自定义 FROM / 没有主表）时加注
    append(box, item('me', [el('b', 'mp-src-mono', str(model.table_name))]));
    return box;
  }
  /** 基数短标签 / 实现一致性：同一套色调（绿 / 黄 / 红 / 灰）。 */
  const pill = (name, tone, text, title) => {
    const p = mark(el('span', 'mp-src-pill mp-src-t-' + (TONES.includes(tone) ? tone : 'muted'), text), name);
    if (title) p.title = title;
    return p;
  };
  /** 没进语句的来源表的基数格：灰色「未参与关联」加一句原因（自定义 FROM 生效时整张表都不判，统一写「不判断」）。 */
  function ignoredCell(g, view) {
    const cell = el('span');
    if (view.neutral) return append(cell, pill('sources-card', 'muted', '不判断', view.note));
    return append(cell, pill('sources-card', 'muted', '未参与关联', g.reason), mark(el('span', 'mp-src-reason', g.reason), 'sources-reason'));
  }
  function warnNode(view) {
    if (!view.warns.length) return null;
    const box = mark(el('div', 'mp-src-warn'), 'sources-warn');
    for (const w of view.warns) {
      const row = mark(el('div', 'mp-src-warn-row'), 'sources-warn-item');
      row.setAttribute('data-alias', w.alias);
      append(row, w.alias ? el('b', 'mp-src-mono', w.alias) : null, root.document.createTextNode((w.alias ? '：' : '') + w.text));   // APPLY 提醒不对应某个别名，只写文案
      box.appendChild(row);
    }
    return box;
  }
  /** 关联表：第一行主表；其余关联逐行带基数；字典翻译集中成一组放在表尾，默认收起，点开逐行列出（不判基数）。 */
  function tableNode(cur) {
    const view = cur.view;
    const tbl = mark(el('table', 'mp-src-tbl'), 'sources-table');
    const head = el('tr');
    for (const t of ['别名', '关联表', '条件', '基数']) head.appendChild(el('th', '', t));
    tbl.appendChild(append(el('thead'), head));
    const body = el('tbody');
    const row = (alias, name, linkId, cond, cardNode, extra, group) => {
      const tr = mark(el('tr'), 'sources-row');
      tr.setAttribute('data-alias', alias);
      tr.setAttribute('data-group', group);
      const tn = el('td', 'mp-src-c2');
      append(tn, nameOrLink(name, linkId), extra);
      append(tr, el('td', 'mp-src-c1 mp-src-mono', alias), tn, el('td', 'mp-src-c3', cond), append(el('td', 'mp-src-c4'), cardNode));
      return tr;
    };
    if (view.main) body.appendChild(row(view.main.alias, view.main.name, view.main.linkId, '—', null, mark(el('span', 'mp-tag mp-src-maintag', '主表'), 'sources-main-tag'), 'main'));
    for (const o of view.others) body.appendChild(row(o.alias, o.name, o.linkId, o.cond || '—', pill('sources-card', o.card.level === 'ok' ? 'ok' : (o.card.level === 'warn' ? 'warn' : 'muted'), o.card.short, o.card.hint ? o.card.text + '（' + o.card.hint + '）' : o.card.text), null, 'join'));
    for (const g of view.ignored) body.appendChild(row(g.alias, g.name, g.linkId, g.cond || '—', ignoredCell(g, view), null, 'ignored'));   // 没进语句的来源表单列：基数列写「未参与关联」与原因
    if (view.dict.length) {
      const tr = mark(el('tr'), 'sources-dict-group');
      const td = el('td', 'mp-src-dictcell');
      td.colSpan = 4;
      const toggle = mark(el('button', 'mp-src-dict', '字典翻译 ' + view.dict.length + ' 个'), 'sources-dict-toggle');
      toggle.type = 'button';
      toggle.setAttribute('aria-expanded', cur.dictOpen ? 'true' : 'false');
      toggle.addEventListener('click', () => {
        if (!live(cur, toggle)) return;
        const was = cur.dictOpen;
        cur.dictOpen = !was;
        // 先构建新表格、成功之后才替换旧节点；构建抛错接入现有错误恢复（清缓存、显示错误 + 重试），不留下清空了的面板（codex 102RA M-c）
        let next;
        try { next = tableNode(cur); } catch (e) { cur.dictOpen = was; onFault(cur); return; }
        const wrap = cur.ui.tableWrap;
        clearNode(wrap);
        wrap.appendChild(next);
        const again = wrap.querySelector('[data-mp="sources-dict-toggle"]');
        if (again) again.focus();   // 表格是整块换新的：焦点放回新的切换按钮，键盘用户不丢位置
      });
      tr.appendChild(append(td, toggle));
      body.appendChild(tr);
      if (cur.dictOpen) for (const d of view.dict) body.appendChild(row(d.alias, d.name, d.linkId, d.cond || '—', null, null, 'dict'));
    }
    tbl.appendChild(body);
    return tbl;
  }
  /** 「来源与关联」卡：配置模型 = 来源链 + 提醒 + 关联表；登记实现（custom）没有来源配置，一句说明。 */
  function originCard(cur) {
    const c = card('sources-origin', '来源与关联');
    if (cur.args.kind === 'custom') { c.appendChild(stateBox('sources-custom', CUSTOM_TEXT)); return c; }
    if (!cur.config) { c.appendChild(stateBox('sources-noconfig', NO_CONFIG_TEXT)); return c; }
    const noteNode = (view) => (view.note ? mark(el('div', 'mp-src-note', view.note), 'sources-note') : null);
    // 没有来源表：DIM 的 FDL 脚本仍会追加 APPLY（generateFdlNodeScript :1909–1913 不看来源表），所以算出了 APPLY 提醒就连同脚本说明一起显示，不被这句空态吞掉（codex 102A M2）
    if (cur.view.empty) { c.appendChild(stateBox('sources-nosrc', NO_SOURCE_TEXT)); append(c, cur.view.apply ? noteNode(cur.view) : null, warnNode(cur.view)); return c; }
    const wrap = mark(el('div', 'mp-src-tblwrap'), 'sources-table-wrap');
    cur.ui = { tableWrap: wrap };
    wrap.appendChild(tableNode(cur));
    append(c, chainNode(cur.view, cur.args.model), noteNode(cur.view), warnNode(cur.view), wrap, cur.view.neutral ? null : mark(el('div', 'mp-src-hint', BASIS_NOTE), 'sources-basis'));   // 基数是按平台配置推断的：卡片里写明（codex 102A H4）
    return c;
  }

  /** 上游一项：有名字 → 名字（表名能找到模型就链接）；没有名字（ODS 的上游）→ 「来源系统 · 源表」。 */
  function upstreamItem(u, models, selfId) {
    const li = mark(el('div', 'mp-src-item'), 'sources-up-item');
    const raw = str(u.name);
    const name = raw.trim();   // 显示文字裁掉首尾空白；按表名找模型用接口给的原始名称（不裁剪，与来源表、目录页同口径；codex 102A L2）
    if (name !== '') return append(li, nameOrLink(name, linkIdOf(findModelByName(models, raw), selfId)));
    const parts = [u.source_system, u.source_table].filter(hasVal).map((x) => String(x).trim());
    return append(li, el('span', 'mp-src-plain', parts.length ? parts.join(' · ') : '（未命名）'));
  }
  const flowCol = (name, title, count) => {
    const col = mark(el('div', 'mp-src-col'), name);
    const h = el('h4', 'mp-src-coltitle');
    append(h, el('span', '', title), count === null ? null : mark(el('span', 'mp-src-count', String(count)), 'sources-count'));
    return append(col, h);
  };
  function flowCard(cur) {
    const { rel, models } = cur.data;
    const selfId = cur.args.model.id;
    const c = card('sources-flow', '上下游');
    const grid = el('div', 'mp-src-flow');
    const up = flowCol('sources-upstream', '上游', rel.upstream.length);
    if (rel.upstream.length) for (const u of rel.upstream) up.appendChild(upstreamItem(u, models, selfId)); else up.appendChild(mark(el('div', 'mp-src-empty', '无'), 'sources-up-empty'));
    const down = flowCol('sources-downstream', '下游引用', rel.downstream.length);
    if (rel.downstream.length) {
      for (const d of rel.downstream) {
        const li = mark(el('div', 'mp-src-item'), 'sources-down-item');
        const lid = linkIdOf(d, selfId);   // 下游条目就是本模型自己时显示纯文本，不出指向自己的链接（codex 102A L1）
        append(li, lid !== null ? modelLink(lid, d.table_name) : el('span', 'mp-src-plain', d.table_name), hasVal(d.table_comment) ? el('span', 'mp-src-desc', String(d.table_comment)) : null);
        down.appendChild(li);
      }
      down.appendChild(mark(el('div', 'mp-src-hint', DOWNSTREAM_HINT), 'sources-down-hint'));
    } else down.appendChild(mark(el('div', 'mp-src-empty', NO_DOWNSTREAM_TEXT), 'sources-down-empty'));
    return append(c, append(grid, up, down));
  }

  /** 一枚一致性徽章：文案取 ModelCatalogCore.IMPL_BADGE_LABELS，色调取 IMPL_BADGE_TONE（规则同目录页 catalogBuildImplBadge）；空值显示「—」；核验失败的悬停写失败时间与错误；不认识的取值照原文显示、色调是灰。 */
  function consBadge(kind, code, failure) {
    if (code === null || code === undefined) { const none = mark(el('span', 'mp-src-none', '—'), 'sources-cons'); none.setAttribute('data-kind', kind); return none; }
    const labels = catalogCore().IMPL_BADGE_LABELS, tones = catalogCore().IMPL_BADGE_TONE;
    const known = hasOwn(labels, code);
    let hint = BADGE_HINT[kind];
    if (code === 'verify_failed' && isObj(failure)) hint = '核验失败于 ' + (hasVal(failure.at) ? String(failure.at) : '（时间未知）') + '：' + (hasVal(failure.error) ? String(failure.error) : '（无错误信息）');
    const p = pill('sources-cons', known ? tones[code] : 'muted', BADGE_PREFIX[kind] + (known ? labels[code] : String(code)), hint);
    p.setAttribute('data-kind', kind);
    return p;
  }
  /** 这个对象的一致性格：PROC / VIEW / TRIGGER → 「文档 …」「登记 …」两枚；TABLE / FDL_TASK → 「未接入核对」；别的类型看数据：doc / reg 都空 → 「未接入核对」，否则两枚。 */
  function consCell(o) {
    const t = str(o.obj_type).toUpperCase();
    const b = isObj(o.badges) ? o.badges : {};
    const doc = b.doc === undefined ? null : b.doc, reg = b.reg === undefined ? null : b.reg;
    const two = TWO_BADGE_TYPES.includes(t) || (!NO_CHECK_TYPES.includes(t) && !(doc === null && reg === null));
    const td = el('td', 'mp-src-c4');
    if (two) return append(td, consBadge('doc', doc, b.failure), consBadge('reg', reg, b.failure));
    return append(td, mark(el('span', 'mp-src-nocheck', NO_CHECK_TEXT), 'sources-nocheck'));
  }
  /**
   * 「实现与一致性」卡（#121 C4d 起 DWD / DIM 的「来源关联」页签与 ODS 的「来源」页签共用这一份实现，导出为 implCard）：
   * rel = 关系回包里的 { objects, objectState }（形状已由 validRelations 校验）；tableName = 本表表名（objectState 为 standard 时的提示尾巴）。返回卡片节点。
   */
  function implCard(rel, tableName) {
    const c = card('sources-impl', '实现与一致性');
    c.setAttribute('data-object-state', rel.objectState);
    if (!rel.objects.length) {
      c.appendChild(mark(el('div', 'mp-src-empty', NO_IMPL_TEXT), 'sources-impl-empty'));
      if (hasOwn(IMPL_STATE_TEXT, rel.objectState)) {
        const text = IMPL_STATE_TEXT[rel.objectState] + (rel.objectState === 'standard' ? ' ' + str(tableName) : '');
        c.appendChild(mark(el('div', 'mp-src-hint', text), 'sources-impl-state'));
      }
      return c;
    }
    const head = el('tr');
    for (const t of ['类型', '对象', '一致性']) head.appendChild(el('th', '', t));
    const body = el('tbody');
    for (const o of rel.objects) {
      const tr = mark(el('tr'), 'sources-impl-row');
      tr.setAttribute('data-type', str(o.obj_type));
      const name = el('td', 'mp-src-c2 mp-src-mono', (hasVal(o.schema_name) ? String(o.schema_name) + '.' : '') + o.obj_name);
      if (hasVal(o.summary)) name.title = String(o.summary);
      append(tr, el('td', 'mp-src-c1', str(o.obj_type)), name, consCell(o));
      body.appendChild(tr);
    }
    append(c, append(mark(el('table', 'mp-src-tbl'), 'sources-impl-table'), append(el('thead'), head), body));
    if (rel.objectState === 'listed') c.appendChild(mark(el('div', 'mp-src-hint', '核验超过 7 天自动降为「待重核」'), 'sources-impl-listed-hint'));
    return c;
  }

  function paint(cur) {
    const host = cur.host;
    clearNode(host);
    host.setAttribute('data-state', cur.state);
    if (cur.state === 'loading') { append(host, stateBox('sources-loading', '正在读取来源关联…')); return; }
    if (cur.state === 'error') {
      const box = mark(el('div', 'mp-src-state'), 'sources-error');
      const retry = mark(el('button', 'mp-src-retry', '重试'), 'sources-retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;   // 这次挂载已被取代 / 页面已重新取数 / 宿主已不在文档里：不再发请求
        cur.state = 'loading'; paint(cur);
        cur.host.focus();   // 点了重试之后焦点放到加载期间保留的来源关联面板上（不留在 body 上）
        run(cur, true).catch(() => onFault(cur)).then(() => afterRetry(cur));
      });
      append(box, el('span', '', cur.error), retry);
      host.appendChild(box);
      return;
    }
    append(host, originCard(cur), flowCard(cur), implCard(cur.data.rel, cur.args.model.table_name));
  }
  /**
   * 点「重试」、结果出来之后：经外壳的播报区写一句结果（args.announce），并（只有焦点还在加载期间保留的面板或 body 上时）移动焦点。
   * 读到了 → 焦点仍在面板上不再动（等待期间落到了 body 才放回面板），播报「已重新读取」；仍然失败 → 焦点到新的「重试」按钮，播报「仍然没能读取：<原因>」。入口先核对挂载仍是当前的、代次没变、宿主还在文档里，同一个检查传给播报函数在写入前再查一次。
   */
  function afterRetry(cur) {
    const valid = () => live(cur, cur.host);
    if (!valid()) return;
    const say = (text) => { if (typeof cur.args.announce === 'function') cur.args.announce(text, valid); };
    const a = root.document.activeElement;
    const atRest = !a || a === root.document.body || a === cur.host;
    if (cur.state === 'error') {
      say('仍然没能读取：' + cur.error);
      const again = cur.host.querySelector('[data-mp="sources-retry"]');
      if (atRest && again) again.focus();
    } else if (cur.state !== 'loading') {
      say('已重新读取');
      if (atRest && a !== cur.host) cur.host.focus();
    }
  }
  function onFault(cur) {
    // 渲染 / 取用期间抛错：把这个模型在这一代次里缓存的读取结果清掉，「重试」才会重新取数（不是又拿同一份缓存再抛一次）；这一步不看挂载是否仍是当前的——缓存本身可能有问题（codex 102A M3）
    if (cache.gen === cur.gen) cache.done.delete(String(cur.args.model.id));
    if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;
    cur.state = 'error'; cur.error = '页面渲染出错，请重试。'; paint(cur);
  }
  /** 取关系与模型列表、取配置来源（配置模型；与「字段口径」同一份），都回来之后画出来；其中任何一件先给出过期 / 401 / 错误就立刻收场，不等其余（codex 102A M4）。 */
  async function run(cur, fresh) {
    const { model, kind } = cur.args;
    const jobs = [requestData(model.id, fresh)];
    if (kind === 'standard') jobs.push(sqlDep().sourceFor(model, kind));
    const fin = await firstEndOrAll(jobs, (r) => !!(r && (r.stale || r.unauthorized || r.error)));
    if (cur.gen !== curGen() || S.current !== cur) return;   // 应用结果之前核对：页面已清理 / 重新取数、这次挂载已被取代，丢弃
    if (!cur.host.isConnected) return;                       // 宿主已不在文档里（取数期间离开了页签）：不画；读到的结果已在缓存里，下次挂载直接取用
    if (fin.end && (fin.end.stale || fin.end.unauthorized)) return;
    if (fin.end) { cur.state = 'error'; cur.error = fin.end.error; paint(cur); return; }
    const [d, s] = fin.all;
    cur.data = d.data;
    cur.config = kind === 'standard' && s && isObj(s.config) ? s.config : null;
    cur.view = cur.config ? describeSources(cur.config, d.data.models, model.id, model.layer) : null;
    cur.state = 'ready';
    paint(cur);
  }

  /** 外壳调用：args = { model, kind, goTab, announce }（kind 是 core.classify 的结果：standard / custom；announce 是外壳的结果播报函数，「重试」之后用）。返回根元素，内容随取数结果自己更新。 */
  function mount(args) {
    const host = mark(el('div', 'mp-src'), 'sources');
    host.setAttribute('tabindex', '-1');   // 重试成功后焦点放到来源关联面板上（不进 Tab 顺序）
    const cur = { host, args, gen: curGen(), state: 'loading', error: '', data: null, config: null, view: null, dictOpen: false, ui: null };
    S.current = cur;
    paint(cur);
    run(cur).catch(() => onFault(cur));
    return host;
  }

  return Object.freeze({
    CUSTOM_TEXT, NO_CONFIG_TEXT, COMPLEX_TEXT, UNKNOWN_TEXT, NO_IMPL_TEXT, NO_CHECK_TEXT, NO_DOWNSTREAM_TEXT, DOWNSTREAM_HINT, REQUIRED_SQL, REQUIRED_GEN,
    implCard, card,   // #121 C4d：ODS「来源」页签（model-page-ods.js）共用「实现与一致性」卡与卡片外壳，不另写一份（JSON 列解析不再导出：ODS 的 ods_config 读法只解析一次，与生成器同口径）
    parseJoinCondition, constrainedColumns, primaryKeysOf, findModelByName, cardinality, fromModeOf, describeSources, validRelations, validModelList,
    mount, resetForClear, peekCache, whenIdle,
  });
});

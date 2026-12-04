// ==================== 模型页：开发视角第 5 步「检查与保存」（#121 C3f-1）====================
// 新模型页（Model_Workbench.html）的脚本，在 model-page-step-rules.js 之后、model-page-new.js 之前加载；外壳在 view.step === 'save' 时调 NS.stepSave.mount。
// 经典脚本，整段包在立即执行函数里，只往 window.ModelPage 上挂 stepSave。
// 定位（主会话 2026-11-25 定，记 Q126、Q127）：保存前检查只拦「生成的语句一定出不来、一定执行不了、或有危险」的配置；生成器有退路、语句合法的，一律是提醒。
//   这条定位用真实样本钉成守卫：scripts/verify-model-page-save-check.js 对仓库里全部真实样本配置跑 compute，除一份逐个注明原因的空壳名单外不得有「错误」。
// 内容：
//   · 「检查」卡：本地检查清单（纯函数 compute：输入模型行、草稿配置、基线配置，输出条目 { level: 'err' | 'warn' | 'ok', text, step, target }）。三档：
//       错误（拦保存，现行完整分档，Q129 起）——① 维度表没有业务标识（生成器直接取用，缺了会抛错）；② 一个已选字段都没有且没有派生字段（服务端也以配置不足拒绝）；
//         ③ （已取消，Q130）关联条目写了条件却没有表名：生成器拼出「LEFT JOIN  别名 ON …」，数据库把别名当表名，库里有这张表时语句合法，三种情形都只是提醒（model-script-gen.js:734）；
//         ④ 目标字段名 / 派生字段名重名（不分大小写、用解码后的名字比，id 与 [id] 算重名；两类合在一起比）、名字为空（派生字段、维度表的目标字段）、名字格式硬错误（不是合法的 T-SQL 标识符：常规标识符或方括号定界标识符；定界标识符里含单引号）；
//         ⑤ 主键按生成器的取法算「实际生效的主键」（dwdConfig.primaryKeys || ['id']，model-script-gen.js:2490、2494、2503–2513、2566）：真值但不是数组、空数组（PRIMARY KEY ()）、数组里有空的或不是文字的项、有重复项（不分大小写）、
//           主键里有派生字段的名字（建表与写入语句出现重复列）、缺键且派生字段里有叫 id 的（默认主键 id 与派生列重复）；
//         ⑥ 明细表开着变更追踪而伴生表名是空白 / 不合法（服务端规则：字母开头、字母数字下划线、至多 128 位，否则保存被 400 拒绝）/ 与主表同名（不分大小写；生成器会用这个名字生成伴生表的删表与建表语句）；
//         ⑦ 派生字段：明细表表达式是空的且语句不完整（没有类型加配置、退路文字也空，生成器拼出「  AS 字段名」）；生成器无法处理这一项的配置（保存时脚本生成会失败）；
//       提醒（不拦）——引用了「已登记、不是主表、没有条件」的别名（Q129：从错误降为提醒；靠正则猜别名指向、猜不全，漏掉的后果只是语句验收时报列绑定不上；已有的豁免：自定义 FROM 生效、别名出现在 APPLY 内容里、主表条目的条件不算、
//         别名为空的条目按默认别名 src 计、条件里的字符串字面量与注释不算）；写了条件没有表名（三种情形都是，Q130）；明细表没有主键设置（生成器退回按 id）/ 主键不在已选字段的目标字段名里（生成器按主表的同名列取）；
//         名字只是不符合小写规范（有大写字母、中文）或被方括号包住；维度表的业务标识或版本键没有对应的已选字段（生成器退回按主表取）；派生表达式为空且生成结果是 NULL（含维度表的空退路）；
//         明细表的目标字段名为空（生成器按来源字段名自动起名）；关联条目没有条件（不会出现在 FROM 里）；第 2 步的可能扩行 / 别名问题；没有过滤条件；空值兜底不足两个、含单引号、条件映射「等于」为空；哈希排除字段不在已选字段里；第 4 步有没提交的输入（由调用方经参数传入，检查函数本身不读界面状态）。
//       通过——粒度与主键、来源、字段、命名、过滤。
//     判定口径与第 1–4 步已有的本地提示一致：关联提示用第 2 步导出的 sourceHints；派生字段的名字与表达式提示用派生口径导出的 check；业务标识 / 版本键认法用第 3 步 kit.keyHit（同生成器 model-script-gen.js:805–808、:817–820）。
//     每条非通过项带「去处理 →」：切到对应步骤，并把焦点放到对应控件（target = { clicks: [选择器…], focus: 选择器或候选数组 }）；候选控件里跳过禁用与隐藏的；定位不到就落到该步骤的第一个可聚焦控件，不会什么都不做；去第 3 步之前先清掉那一步的搜索与筛选，免得目标行被筛掉。
//   · 「保存后会发生什么」卡：按当前状态给出适用的几句（只读页面没有保存这回事，不显示这张卡）。第 5 步不另放保存按钮（保存条在步骤条下方）。
//   · 保存前拦截：向草稿脚本登记一个检查函数（NS.draft.registerSaveCheck，登记一次长期有效），保存入口在发请求之前调它；有错误就不发请求、不进在途状态、切到本步、保存条提示行写「有 N 处错误，处理后才能保存」。提醒不拦；检查函数自己抛错时放行（交给服务端判断）。
// ODS（#121 C4f-1）：compute 按页面类型分派——DWD / DIM 走上面的规则（一字未动），ODS 走 computeOds（源系统 / 源表、字段快照、说明、同步任务，见该函数的注释）；挂载、countErrors（保存入口）、「保存后会发生什么」同样按页面类型分派。
// 规则：只读页面（没有「编辑配置」能力）照常显示检查结果，没有「去处理」；DOM 一律 createElement + textContent；页面里不用 alert / confirm / prompt。
(function () {
  'use strict';
  const NS = (window.ModelPage = window.ModelPage || {});

  const K = () => NS.stepFields.kit;
  const D = () => NS.draft;
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  const hasVal = (v) => str(v).trim() !== '';
  const lower = (v) => str(v).trim().toLowerCase();
  const qv = (v) => String(v).replace(/\\/g, '\\\\').replace(/"/g, '\\"');   // 放进属性选择器的值
  const mp = (key) => '[data-mp="' + key + '"]';
  const STEP_LABEL = Object.freeze({ grain: '粒度与主键', sources: '来源与关联', fields: '字段口径', rules: '取数规则', source: '来源登记', columns: '字段对照', sync: '同步设置' });   // 后三个：ODS 的清单（#121 C4f-1）
  const NO_CONFIG_TEXT = '这个模型的配置没能读取，没法显示检查结果。';
  const aliasPrefix = (v) => { const m = /^\s*([A-Za-z_][A-Za-z0-9_]*)\./.exec(str(v)); return m ? m[1].toLowerCase() : ''; };
  // 去掉字符串字面量（N'…' / '…'，含 '' 转义）与注释（/* … */、-- 到行尾）：一遍扫过去按出现顺序认，免得字符串里的「a.b」、注释里的别名被当成引用，也免得注释里的单引号把后面的字面量认歪（子查询作用域不处理）
  function stripSqlNoise(text) {
    const s = str(text);
    let out = '';
    for (let i = 0; i < s.length;) {
      const c = s[i], n = s[i + 1];
      if (c === "'") {
        i += 1;
        while (i < s.length) { if (s[i] === "'") { if (s[i + 1] === "'") { i += 2; continue; } i += 1; break; } i += 1; }
        out += ' ';
      } else if (c === '/' && n === '*') { const j = s.indexOf('*/', i + 2); i = j < 0 ? s.length : j + 2; out += ' '; }
      else if (c === '-' && n === '-') { while (i < s.length && s[i] !== '\n' && s[i] !== '\r') i += 1; out += ' '; }
      else { out += c; i += 1; }
    }
    return out;
  }
  const aliasesIn = (cond) => [...stripSqlNoise(cond).matchAll(/\b([A-Za-z_][A-Za-z0-9_]*)\./g)].map((m) => m[1].toLowerCase());
  // 目标字段名 / 派生字段名的格式分两档，判定函数只在字段映射的 kit 里写一处（kit.nameGrade）：'hard' = 语句一定坏或有危险（以数字开头、含空格、连字符、标点、引号等）→ 错误；'soft' = 只是不符合小写规范（有大写字母、中文）或整个名字被一对方括号包住（生成器原样拼 AS [x]），语句仍可执行 → 提醒
  const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  // ---------------------------------------------------------------- 检查（纯函数）
  /**
   * cfg = 草稿里的当前配置（只读页面是模型当前配置）；base = 基线配置（只用来判断「变更追踪开关与基线是否不同」，可为 null）；model = 页面状态里的模型行。
   * 返回 { items, errors, warns }：items 已按 错误、提醒、通过 排好序。
   */
  function compute(model, cfg, base, opts) {
    const k = K();
    // 配置读不出来：返回一条错误，不抛错（不读任何界面状态；「第 4 步有没提交的内容」由调用方经 opts.pending 传入，保存入口的 countErrors 不传）
    if (!isObj(cfg)) return { items: [{ level: 'err', text: '配置读不出来', step: 'grain', target: null }], errors: 1, warns: 0 };
    if (NS.core.classify(model) === 'ods') return computeOds(model, cfg, opts);   // 按页面类型分派（#121 C4f-1）：ODS 走自己的清单；DWD / DIM 走下面的规则，一字未动
    const pending = opts && isObj(opts.pending) ? opts.pending : null;
    const layer = NS.core.layerOf(model) === 'DIM' ? 'DIM' : 'DWD';
    const items = [];
    const add = (level, text, step, target) => items.push({ level, text, step, target: target || null });
    const fields = k.arrOf(cfg, layer, 'fields').filter(isObj), derived = k.arrOf(cfg, layer, 'derived').filter(isObj);
    const names = k.targetNames(layer, cfg);
    const sc = isObj(cfg.scdConfig) ? cfg.scdConfig : {}, dc = isObj(cfg.dwdConfig) ? cfg.dwdConfig : {};
    const tables = Array.isArray(cfg.sourceTables) ? cfg.sourceTables : [];
    const mainAt = tables.findIndex((t) => isObj(t) && t.isPrimary);
    const rowSel = (i) => mp('src-row') + '[data-idx="' + i + '"]';
    const condFocus = (i) => rowSel(i) + ' ' + mp('src-left') + ', ' + rowSel(i) + ' ' + mp('src-cond-text') + ', ' + rowSel(i) + ' ' + mp('src-pair-add');
    const fieldGo = (e) => ({ clicks: [mp('fm-seg:map')], focus: mp('fm-target') + '[aria-label="目标字段 ' + qv(e.srcField) + '"]' });
    const derivedGo = (i, focus) => ({ clicks: [mp('fm-seg:der'), mp('dv-item-pick:' + i)], focus });
    const derivedInfo = derived.map((it) => NS.stepDerived.check(layer, it, names));
    const derivedName = (it, i) => (hasVal(it.name) ? '派生字段 ' + str(it.name).trim() : '第 ' + (i + 1) + ' 个派生字段');

    // ---- 第 1 步：粒度与主键
    if (layer === 'DWD') {
      const pk = dc.primaryKeys;
      const dec = (v) => lower(k.nameDecode(v));   // 重名与同名比较用解码后的名字：id 与 [id]、x 与 [X] 是同一个标识符
      const targets = new Set(fields.map((e) => dec(e.targetField)).filter(Boolean)), dnames = new Set(derived.map((e) => dec(e.name)).filter(Boolean));
      const pkGo = { focus: [mp('pk-add')] };
      let keyOk = false;
      // 按生成器的取法算「实际生效的主键」（dwdConfig.primaryKeys || ['id']，model-script-gen.js:2490、2494、2503–2513、2566）：
      //   假值（缺键、null、空串、0）→ 退回 ['id']，只是提醒；但派生字段里有叫 id 的，默认主键与派生列重复输出 → 错误；
      //   真值但不是数组（字符串等）→ 生成器无法处理 → 错误；空数组是真值，建表语句结尾成了 PRIMARY KEY ()，执行不了 → 错误；
      //   数组里有空的或不是文字的项、有重复项（不分大小写）→ 错误。
      if (!pk) {
        if (dnames.has('id')) add('err', '没有设置主键，生成的表按 id 作主键，但派生字段里有一个叫 id 的：id 列会在建表与写入语句里出现两次', 'grain', pkGo);
        else add('warn', '没有设置主键（生成的表按 id 作主键）', 'grain', pkGo);
      } else if (!Array.isArray(pk)) add('err', '主键配置的格式不对（不是列表），生成器无法处理', 'grain', pkGo);
      else if (pk.length === 0) add('err', '没有设置主键：生成的建表语句里主键约束是空的（PRIMARY KEY ()），执行不了', 'grain', pkGo);
      else {
        keyOk = true;
        if (pk.some((x) => typeof x !== 'string' || x.trim() === '')) { keyOk = false; add('err', '主键列表里有空的或不是文字的项', 'grain', pkGo); }
        const seen = new Set();
        for (const x of pk.filter((y) => typeof y === 'string' && y.trim() !== '')) {
          const lk = dec(x);
          if (seen.has(lk)) { keyOk = false; add('err', '主键 ' + x + ' 重复（不分大小写）', 'grain', { focus: [mp('pk-remove:' + x)] }); continue; }
          seen.add(lk);
          if (dnames.has(lk)) { keyOk = false; add('err', '主键 ' + x + ' 是派生字段的名字：生成器会为主键单独建一列、又为同名派生字段再建一列，建表与写入语句都会出现重复列', 'grain', { focus: [mp('pk-remove:' + x)] }); }
          else if (fields.some((e) => dec(e.targetField) === lk && lower(e.targetField) !== lower(x))) {
            // 生成器拿主键与目标字段名比较用的是原文转小写（model-script-gen.js:2424、2504）：id 与 [id] 解码后相同、原文不同，那个字段不会被当成主键排除，建表语句里出现两列
            const twin = fields.find((e) => dec(e.targetField) === lk && lower(e.targetField) !== lower(x));
            keyOk = false; add('err', '主键 ' + str(x).trim() + ' 与目标字段 ' + str(twin.targetField).trim() + ' 是同一个名字的两种写法，生成的建表语句会出现重复列', 'grain', { focus: [mp('pk-remove:' + x)] });
          }
          else if (!targets.has(lk)) { keyOk = false; add('warn', '主键 ' + x + ' 不在已选字段的目标字段名里（生成器会直接按主表的同名列取）', 'grain', { focus: [mp('pk-remove:' + x)] }); }
        }
      }
      if (keyOk) add('ok', '粒度与主键：主键 ' + pk.map(str).join('、'), 'grain', null);
    } else {
      const bk = str(sc.businessKey).trim(), vk = str(sc.versionKey).trim();
      if (!bk) add('err', '没有设置业务标识（生成器直接取用它，缺了生成不出脚本）', 'grain', { focus: [mp('business-key')] });
      else if (!k.keyHit(cfg, bk)) add('warn', '业务标识 ' + bk + ' 没有对应的已选字段（生成器会退回按主表的同名列取）', 'fields', { focus: [mp('fm-search')] });
      if (vk && !k.keyHit(cfg, vk)) add('warn', '版本键 ' + vk + ' 没有对应的已选字段（生成器会退回按主表的同名列取）', 'fields', { focus: [mp('fm-search')] });
      if (bk && k.keyHit(cfg, bk) && !(vk && !k.keyHit(cfg, vk))) add('ok', '业务标识与版本键：业务标识 ' + bk + (vk ? '，版本键 ' + vk : ''), 'grain', null);
    }

    // ---- 第 2 步：来源与关联
    let srcOk = mainAt >= 0;
    const adv = isObj(cfg.advancedSql) ? cfg.advancedSql : {};
    // 启用类型按生成器 buildFromClause 的取法读（model-script-gen.js:718–719）：types 是真值就用它（数组或字符串都调 includes），否则退回 type（不是 NONE 的真值）；取不出 includes 的（数字等）当没有
    const advRaw = adv.types ? adv.types : (adv.type && adv.type !== 'NONE' ? [adv.type] : []);
    const advHas = (name) => { try { return typeof advRaw.includes === 'function' && advRaw.includes(name) === true; } catch (e) { return false; } };
    const customFrom = advHas('CUSTOM_FROM') && !!adv.customFromContent;   // 与生成器 buildFromClause 同条件（model-script-gen.js:721–724）
    const inStmt = (t, i) => i === mainAt || (!t.isPrimary && !!t.joinCondition);
    const noCond = new Map();   // 别名（小写）→ 条目位置：已登记、不是主表、没有条件，且别的进语句的条目没有用同一个别名
    tables.forEach((t, i) => { if (isObj(t) && i !== mainAt && !t.isPrimary && !t.joinCondition && hasVal(t.alias) && !noCond.has(lower(t.alias))) noCond.set(lower(t.alias), i); });
    tables.forEach((t, i) => { if (isObj(t) && inStmt(t, i)) noCond.delete(i === mainAt ? (lower(t.alias) || 'src') : lower(t.alias)); });   // 别名为空的主表生成器按默认别名 src 拼（model-script-gen.js:729）：同样算「已占用」；关联表别名为空时拼的就是空，不占 src
    // APPLY 内容接在各关联之后拼进 FROM（model-script-gen.js:738–739）：别名作为完整单词出现在已启用且非空的 APPLY 内容里，说明用户在那里引入了这张表，不再算「没有条件」的别名（「没有关联条件」的提醒照留；CTE 内容不算，它不会把别名带进 FROM）
    if (advHas('APPLY') && hasVal(adv.applyContent)) for (const a of [...noCond.keys()]) if (new RegExp('(^|[^A-Za-z0-9_])' + escRe(a) + '(?![A-Za-z0-9_])', 'i').test(str(adv.applyContent))) noCond.delete(a);
    tables.forEach((t, i) => {
      if (!isObj(t) || i === mainAt || t.isPrimary) return;
      const label = hasVal(t.alias) ? '关联「' + str(t.alias).trim() + '」' : '第 ' + (i + 1) + ' 个来源表';
      if (!hasVal(t.name) && t.joinCondition) {
        // 整类只是提醒（Q130）：生成器拼的是 `${joinType} ${name} ${alias} ON …`（model-script-gen.js:734），表名为空、别名非空时得到「LEFT JOIN  orders_aux ON …」，数据库把别名当成表名，库里真有这张表时语句合法，不是一定坏
        srcOk = false;
        const go = { focus: [rowSel(i) + ' ' + mp('src-name')] };
        if (customFrom) add('warn', label + '写了条件却没有表名：自定义 FROM 已生效，这条关联不会拼进语句', 'sources', go);
        else if (mainAt < 0) add('warn', label + '写了条件却没有表名：还没有设置主表，这条关联不会拼进语句', 'sources', go);
        else add('warn', label + '写了条件却没有表名：' + (hasVal(t.alias) ? '语句里会把别名 ' + str(t.alias).trim() + ' 当成表名用' : '语句里这条关联的表名是空的'), 'sources', go);
      }
      else if (!t.joinCondition) { srcOk = false; add('warn', label + (hasVal(t.name) ? '（' + str(t.name).trim() + '）' : '') + '没有关联条件：这张表不会出现在 FROM 里，除非在高级取数里自己写了它', 'sources', { focus: [condFocus(i), rowSel(i) + ' ' + mp('src-name')] }); }
    });
    if (mainAt < 0) add('warn', '还没有设置主表', 'sources', null);
    else if (srcOk) add('ok', '来源与关联：主表 ' + str(tables[mainAt].name).trim() + '，' + (tables.length - 1) + ' 个关联', 'sources', null);
    // 引用了没有条件的别名——只是提醒（Q129，待用户追认）：这一类靠正则猜别名指向，猜不全，漏掉的后果只是语句验收时报「列绑定不上」，不毁数据；不再为它补识别规则（自定义 FROM 生效时不判：语句的 FROM 整段由用户自己写）
    if (!customFrom && noCond.size) {
      const seen = new Set();
      const refErr = (alias, what, step, target) => {
        const key = alias + '|' + what;
        if (seen.has(key)) return;
        seen.add(key);
        add('warn', '『' + alias + '』是没有关联条件的来源表，但' + what + '引用了它：如果这张表没有在高级取数里引入，语句执行会报错', step, target);
      };
      for (const e of fields) {
        const a = layer === 'DIM' ? lower(e.sourceTable) : (aliasPrefix(e.srcField) || (str(e.srcField).includes('.') ? '' : lower(e.sourceAlias)));
        if (a && noCond.has(a)) refErr(a, '已选字段 ' + str(e.srcField).trim() + ' 的来源', 'fields', fieldGo(e));
      }
      derived.forEach((it, i) => {
        for (const ref of derivedInfo[i].refs) { const a = aliasPrefix(ref); if (a && noCond.has(a)) refErr(a, derivedName(it, i) + '的表达式', 'fields', derivedGo(i, [mp('dv-ref'), mp('dv-expr') + ' input, ' + mp('dv-expr') + ' select'])); }
      });
      tables.forEach((t, i) => {
        if (!isObj(t) || i === mainAt || t.isPrimary || !t.joinCondition) return;   // 主表条目上残留的条件生成器不拼进 FROM（model-script-gen.js:732），不当引用
        for (const a of aliasesIn(t.joinCondition)) if (noCond.has(a) && noCond.get(a) !== i) refErr(a, '别的关联（' + (hasVal(t.alias) ? str(t.alias).trim() : '第 ' + (i + 1) + ' 个来源表') + '）的条件', 'sources', { focus: [condFocus(i)] });
      });
    }
    let hints = { warns: [], aliases: [] };
    try { hints = NS.steps.sourceHints(model, cfg); } catch (e) { /* 取不出来就不给这类提醒 */ }
    for (const w of hints.warns) add('warn', (w.alias ? w.alias + '：' : '') + w.text, 'sources', w.idx >= 0 ? { focus: [rowSel(w.idx) + ' ' + mp('src-alias')] } : null);
    for (const a of hints.aliases) add('warn', a.text, 'sources', { focus: [rowSel(a.idx) + ' ' + mp('src-alias')] });

    // ---- 第 3 步：字段口径
    if (!fields.length && !derived.length && !(layer === 'DIM' && Array.isArray(sc.trackFields) && sc.trackFields.length)) add('err', '一个已选字段都没有，也没有派生字段（服务端会以配置不足拒绝保存）', 'fields', { focus: [mp('fm-load')] });
    else add('ok', '字段：已选 ' + fields.length + ' 个，派生 ' + derived.length + ' 个', 'fields', null);
    let nameBad = 0;
    for (const e of fields) {
      const t = str(e.targetField).trim();
      if (t === '') {
        if (layer === 'DIM') { nameBad += 1; add('err', '来源字段 ' + str(e.srcField).trim() + ' 的目标字段名为空（维度表要求每个字段都有目标字段名）', 'fields', fieldGo(e)); }
        else { nameBad += 1; add('warn', '来源字段 ' + str(e.srcField).trim() + ' 的目标字段名为空：生成器会按来源字段名自动起名', 'fields', fieldGo(e)); }
        continue;
      }
      const grade = k.nameGrade(t);
      if (grade === 'hard') { nameBad += 1; add('err', '目标字段 ' + t + '：' + k.NAME_HARD_TEXT, 'fields', fieldGo(e)); }
      else if (grade === 'soft') add('warn', '目标字段 ' + t + '：' + (k.softTextOf(t) === k.NAME_SOFT_TEXT ? '不符合命名规范（小写字母、数字、下划线），生成的语句仍可执行' : k.softTextOf(t)), 'fields', fieldGo(e));   // 方括号包住的名字、保留字用专门那一句（与第 3 步格子的提醒一致）
      if (names.filter((n) => n === lower(k.nameDecode(t))).length > 1) { nameBad += 1; add('err', '目标字段 ' + t + '：与其它字段重名（不分大小写）', 'fields', fieldGo(e)); }
    }
    derived.forEach((it, i) => {
      const r = derivedInfo[i], nm = derivedName(it, i);
      for (const h of r.nameErrors) { nameBad += 1; add('err', nm + '：' + h, 'fields', derivedGo(i, [mp('dv-name')])); }
      for (const h of r.nameWarns) add('warn', nm + '：' + h, 'fields', derivedGo(i, [mp('dv-name')]));
      const exprGo = derivedGo(i, [mp('dv-ref'), mp('dv-raw'), mp('dv-cb-field:0'), mp('dv-expr') + ' input, ' + mp('dv-expr') + ' select']);
      if (r.genFail) add('err', nm + '：生成器无法处理这个派生字段的配置（保存时脚本生成会失败）', 'fields', derivedGo(i, [mp('dv-name'), mp('dv-expr') + ' input, ' + mp('dv-expr') + ' select']));
      else if (r.broken) add('err', nm + '：表达式是空的，生成的语句不完整（缺少表达式）', 'fields', exprGo);   // 明细表：生成器拼出「  AS 字段名」
      else if (r.blankCell) add('err', nm + '：有只含空白的格子，生成的语句不完整', 'fields', exprGo);   // 空白是真值，生成器原样拼进去（WHEN    = …、COALESCE(  )、CAST(   AS DATE)、ISNULL(  , …）
      else if (r.empty) add('warn', nm + '：表达式为空，这一列会恒为 NULL', 'fields', exprGo);
      for (const h of r.warns) add('warn', nm + '：' + h, 'fields', derivedGo(i, [mp('dv-expr') + ' input, ' + mp('dv-expr') + ' textarea, ' + mp('dv-expr') + ' select']));
    });
    if (!nameBad && (fields.length || derived.length)) add('ok', '字段命名：目标字段与派生字段名合法、不重名', 'fields', null);

    // ---- 第 4 步：取数规则
    const filterText = layer === 'DIM' ? sfText(isObj(sc.options) ? sc.options.stateFilter : undefined) : str(dc.filterCondition);
    if (!hasVal(filterText)) add('warn', layer === 'DIM' ? '没有取数过滤：主表的全部记录都会进表' : '没有过滤条件：主表的全部记录（含作废记录）都会进表', 'rules', { focus: [mp('rl-filter')] });
    else add('ok', '取数过滤：' + filterText.trim().replace(/\s+/g, ' ').slice(0, 80), 'rules', null);
    const hc = isObj(dc.hashConfig) ? dc.hashConfig : null;
    if (layer === 'DWD' && hc && hc.enabled && Array.isArray(hc.userExcludeFields)) {   // 与第 4 步 paintLive 同口径：排除字段里不在已选字段里的名字
      const have = new Set([...fields, ...derived].map((e) => str(e.targetField || e.name).trim().toLowerCase()));
      const miss = hc.userExcludeFields.map(str).filter((x) => !have.has(x.toLowerCase()));
      if (miss.length) add('warn', '哈希排除字段里这些名字不在已选字段里：' + miss.join('、'), 'rules', { focus: [mp('rl-hash-exclude')] });
    }
    const rl = NS.stepRules;
    // 错误：明细表开着变更追踪、伴生表名得不出可用的名字——生成器会用这个名字生成伴生表的删表与建表语句，名字是主表原名就等于指向主表（算法用第 4 步导出的 companionName，与生成器 / 服务端同一个）
    // 显式名称服务端不接受（不是字符串或不符合 ^[A-Za-z][A-Za-z0-9_]{0,127}$）：与追踪开没开无关，服务端每次保存都校验 dwdConfig.changeTracking 与顶层 changeTracking 两处（model-names.js:7–15）
    if (rl && [dc.changeTracking, cfg.changeTracking].some((ct) => rl.companionNameIllegal(ct))) add('err', rl.TRACK_TEXT.illegal, 'rules', { focus: [mp('rl-track')] });
    if (layer === 'DWD' && rl && isObj(dc.changeTracking) && dc.changeTracking.enabled) {
      const cn = rl.companionName(model.table_name, dc.changeTracking);
      if (cn.bad === 'blank') add('err', '变更追踪已开启，但伴生表名是空白，保存会按这个名字生成建表语句', 'rules', { focus: [mp('rl-track')] });
      else if (cn.bad && cn.bad !== 'illegal') add('err', '变更追踪已开启，但伴生表名无法得出（表名不是 _df 结尾）或与主表同名（不分大小写），保存会生成指向主表的建表语句', 'rules', { focus: [mp('rl-track')] });
    }
    if (pending && (pending.index || pending.compare)) add('warn', '第 4 步有没提交的内容，保存不会包含它', 'rules', { focus: [pending.index ? mp('rl-idx-new-name') : mp('rl-cs-name')] });

    const order = { err: 0, warn: 1, ok: 2 };
    items.sort((a, b) => order[a.level] - order[b.level]);   // 稳定排序：同档保持步骤顺序
    return { items, errors: items.filter((x) => x.level === 'err').length, warns: items.filter((x) => x.level === 'warn').length };
  }
  // ---------------------------------------------------------------- ODS 的检查清单（#121 C4f-1）
  const ODS_LIST_MAX = 10;
  const listOf = (names) => names.slice(0, ODS_LIST_MAX).map((n) => NS.ods.flatText(n)).join('、') + (names.length > ODS_LIST_MAX ? ' 等 ' + names.length + ' 个' : '');
  /**
   * ODS 的检查（纯函数）。model = 页面状态里的模型行（源系统 / 源表只读，注册后不能在页面上改）；cfg = 草稿里的 ods_config 对象；opts.relations = GET /api/models/:id/relations 的 objects（取不到或还没回来传 null / 不传：「同步任务」那一条既不出提醒也不出通过）。
   * 返回形状同 compute：{ items, errors, warns }，items 已按 错误、提醒、通过 排好序。
   * 「错误」的标准是服务端一定会拒绝（prepare-output.js 的 validateOdsConfig 与「ODS 配置不足：需要源系统与源表」），**只判下面列的这几类，不是服务端校验的全集**：缺源系统 / 缺源表、字段名重复、与审计字段重名、超过 1021 列、
   * 字段快照里的这几类（NS.ods.snapshotErrors 的 other：元素不是对象、列名为空 / 含控制字符 / 超过 128 个字符、data_type 不是字符串、is_nullable 不是 YES / NO、主键列可空、is_primary_key 不是 true / false / 0 / 1、有 is_identity 而不在这四个值里）、字段快照不是列表、说明格式不对（不是对象）、说明指向不存在的字段。
   * 其余（类型写法、max_length / precision / scale 的数值范围、说明的长度与控制字符等）不在这里判（页面不复制服务端的类型表与数值规则），由保存时服务端的文字说明。
   * 「列名重复 / 与审计字段重名 / 超过 1021 列」与获取源表结构时的提前提示是同一批判定（NS.ods.judgeSnapshot），「主键列是大对象或 MAX 类型」用 NS.ods 的 pkNotBuilt 同口径（snapshotInfo.notBuilt）。
   */
  function computeOds(model, cfg, opts) {
    const O = NS.ods;
    const items = [];
    const add = (level, text, step, target) => items.push({ level, text, step, target: target || null });
    const relations = opts && Array.isArray(opts.relations) ? opts.relations : null;
    const srcGo = { focus: [mp('ods-struct-fetch'), mp('info-edit:table_comment')] };
    const noteGo = { focus: [mp('ods-columns-note-input'), mp('ods-columns-to-source')] };
    // 源系统 / 源表：服务端「ODS 配置不足：需要源系统与源表」按真假判（!model.source_system），空串与 null 都是空
    const noSys = !model.source_system, noTab = !model.source_table;
    if (noSys) add('err', '缺少源系统，保存会被拒绝；注册后不能在页面上补，请联系管理员', 'source', srcGo);
    if (noTab) add('err', '缺少源表，保存会被拒绝；注册后不能在页面上补，请联系管理员', 'source', srcGo);
    if (!noSys && !noTab) add('ok', '源系统与源表已登记', 'source', null);
    // 字段快照
    const raw = cfg.source_columns_snapshot;
    const notList = raw !== null && raw !== undefined && !Array.isArray(raw);
    const errs = O.snapshotErrors(Array.isArray(raw) ? raw : null);
    if (errs.tooMany !== null) add('err', '字段数 ' + errs.tooMany + ' 超过上限 ' + O.MAX_SOURCE_COLUMNS, 'source', srcGo);
    if (errs.duplicates.length) add('err', '字段名重复：' + listOf(errs.duplicates), 'source', srcGo);
    if (errs.audit.length) add('err', '字段与平台追加的审计字段重名：' + listOf(errs.audit), 'source', srcGo);
    const other = notList ? ['字段快照不是列表，保存时会被拒绝'].concat(errs.other) : errs.other;
    if (other.length) add('err', '字段快照里有 ' + other.length + ' 处内容保存时会被拒绝，例如：' + other[0], 'source', srcGo);
    const snapBad = errs.tooMany !== null || errs.duplicates.length > 0 || errs.audit.length > 0 || other.length > 0;
    // 字段说明
    const on = O.orphanNotes(cfg);
    if (on.bad) add('err', '字段说明的格式不对（不是对象），保存会被拒绝', 'columns', noteGo);
    if (on.keys.length) add('err', '有 ' + on.keys.length + ' 条说明对应的字段不在源表结构里：' + listOf(on.keys), 'columns', noteGo);
    const info = O.snapshotInfo({ ods_config: cfg });
    if (!info.snap.columns) add('warn', '还没有获取源表结构：保存的建表脚本是不带字段的模板', 'source', srcGo);
    else if (info.rows.length) {
      if (!snapBad) add('ok', '源表结构 ' + info.rows.length + ' 个字段', 'source', null);
      if (!info.sum.pk.length) add('warn', '源表没有主键：建表脚本不会建主键，验收会检查不了主键唯一', 'source', srcGo);
      else if (info.notBuilt.length) add('warn', '主键列 ' + listOf(info.notBuilt) + ' 是大对象或 MAX 类型，建表脚本不会建主键', 'source', srcGo);
      else add('ok', '主键 ' + info.sum.pk.join(', '), 'source', null);
      const bare = info.rows.filter((r) => r.sourceComment.trim() === '' && r.note === '').length;
      if (bare > 0) add('warn', '有 ' + bare + ' 个字段既没有源库注释也没有说明', 'columns', noteGo);
      else add('ok', '每个字段都有源库注释或说明', 'columns', null);
    }
    // 同步任务（取不到或还没回来：不出）
    if (relations) {
      const tasks = relations.filter((o) => isObj(o) && o.obj_type === 'FDL_TASK').length;
      if (tasks === 0) add('warn', '还没有登记同步任务', 'sync', { focus: [mp('ods-sync-pick'), mp('ods-sync-new-name')] });
      else add('ok', '同步任务已登记', 'sync', null);
    }
    const order = { err: 0, warn: 1, ok: 2 };
    items.sort((a, b) => order[a.level] - order[b.level]);   // 稳定排序：同档保持上面的先后
    return { items, errors: items.filter((x) => x.level === 'err').length, warns: items.filter((x) => x.level === 'warn').length };
  }
  /** DIM 取数过滤的文字：字符串原样，{ field, value } 显示成 c.field = value（与第 4 步 sfShown 同口径）。 */
  const sfText = (v) => (isObj(v) && hasVal(v.field) ? 'c.' + str(v.field) + ' = ' + str(v.value) : (typeof v === 'string' ? v : ''));

  // ---------------------------------------------------------------- 「保存后会发生什么」
  /** ODS 的「保存后会发生什么」：生成建表脚本与同步后置脚本、配置版本加 1、状态变为开发中（已上线的不变）、需要重新验收；写法照下面标准配置那一块，只换内容。 */
  function afterSaveLinesOds(model, cfg) {
    const lines = [];
    const rev = Number.isSafeInteger(model.config_rev) ? model.config_rev : null;
    lines.push('保存有改动的配置后，' + (rev !== null ? '配置版本 v' + rev + ' → v' + (rev + 1) : '配置版本加 1') + '；建表脚本与同步后置脚本在同一次保存里生成。');
    if (model.status === 'ONLINE') lines.push('已上线的 ' + (Number.isSafeInteger(model.online_rev) ? 'v' + model.online_rev : '版本') + ' 继续生效，直到新版本验收通过并上线。');
    if (model.status === 'CREATED') lines.push('保存后状态变为「开发中」（规划中的模型第一次保存；服务端只改这一种状态）。');
    lines.push('新版本需要重新验收。');
    try {
      const out = NS.sql.generateFor({ ...model, ods_config: cfg }, ModelScriptGen);
      if (NS.sql.dropsTable([out.ddl, out.sync].filter((x) => typeof x === 'string').join('\n'))) lines.push('生成的建表脚本含删表语句（DROP TABLE，先删后建）：执行前请确认。');
    } catch (e) { /* 生成不了就不提这一条（保存时服务端会校验） */ }
    return lines;
  }
  function afterSaveLines(model, cfg, base) {
    if (NS.core.classify(model) === 'ods') return afterSaveLinesOds(model, cfg);
    const lines = [];
    const rev = Number.isSafeInteger(model.config_rev) ? model.config_rev : null;
    // 服务端对没有变化的保存返回 unchanged、版本不变（model-page-draft.js:438–449），所以只在「保存有改动的配置」时才加版本
    lines.push('保存有改动的配置后，' + (rev !== null ? '配置版本 v' + rev + ' → v' + (rev + 1) : '配置版本加 1') + '；配置与全部脚本在同一次保存里完成。');
    if (model.status === 'ONLINE') lines.push('已上线的 ' + (Number.isSafeInteger(model.online_rev) ? 'v' + model.online_rev : '版本') + ' 继续生效，直到新版本验收通过并上线。');
    if (model.status === 'CREATED' || !NS.core.hasValue(model.current_package_id)) lines.push('还没有版本包：首次保存后状态变为「开发中」。');
    try {
      const out = NS.sql.generateFor({ ...model, dim_config: cfg }, ModelScriptGen);
      const text = [out.ddl, out.companion].filter((x) => typeof x === 'string').join('\n');
      if (NS.sql.dropsTable(text)) lines.push('生成的 DDL 含删表语句（DROP TABLE）：执行前请确认。');
    } catch (e) { /* 生成不了就不提这一条（保存时服务端会校验） */ }
    if (NS.core.layerOf(model) !== 'DIM') {
      const on = (c) => !!(isObj(c) && isObj(c.dwdConfig) && isObj(c.dwdConfig.changeTracking) && c.dwdConfig.changeTracking.enabled);
      if (base && on(cfg) !== on(base)) lines.push(on(cfg) ? NS.stepRules.TRACK_ON_TEXT : NS.stepRules.TRACK_OFF_TEXT);   // 与第 4 步同一句（model-page-step-rules.js）：服务端保存时新建 / 恢复 / 删除的是伴生表「模型」登记（routes/model-center/lifecycle.js:530–534，关闭时软删除、原因「主表取消变更追踪」），不建数据库里的表
    }
    return lines;
  }

  // ---------------------------------------------------------------- 定位
  /** 选择器匹配到的控件里第一个可用的：没禁用、没有 hidden、不在 [hidden] 祖先里（点击目标与焦点目标、面板后备目标共用这一个判断）。 */
  const usable = (n) => !n.disabled && !n.hidden && !n.closest('[hidden]');
  function firstUsable(sel) {
    let list = [];
    try { list = Array.from(document.querySelectorAll(sel)); } catch (e) { list = []; }
    return list.find(usable) || null;
  }
  const focusable = (root) => { for (const n of root.querySelectorAll('input, select, textarea, button')) { if (!n.disabled && !n.hidden && n.getAttribute('type') !== 'hidden' && !n.closest('[hidden]')) return n; } return null; };
  /** 去第 3 步之前清掉那一步的搜索与筛选（它们记在界面里，会把目标那一行筛掉、焦点就落到搜索框）：用页面上的控件清，不碰界面状态。 */
  function clearFieldFilters() {
    const s = document.querySelector(mp('fm-search'));
    if (s && s.value !== '') { s.value = ''; s.dispatchEvent(new Event('input', { bubbles: true })); }
    const all = document.querySelector(mp('fm-filter:all'));
    if (all && all.getAttribute('aria-pressed') !== 'true') all.click();
  }
  /** 切到对应步骤并把焦点放到 target 指的控件；找不到就落到该步骤第一个可聚焦控件。 */
  function goTo(item) {
    if (!NS.shell || typeof NS.shell.setStep !== 'function') return;
    NS.shell.setStep(item.step);
    if (item.step === 'fields') clearFieldFilters();
    const t = item.target || {};
    for (const s of t.clicks || []) { const n = firstUsable(s); if (n) n.click(); }
    let node = null;
    for (const sel of Array.isArray(t.focus) ? t.focus : (t.focus ? [t.focus] : [])) {   // focus 可以是一串候选，按顺序取第一个可用的（每个候选选择器里取第一个没禁用、没 hidden、不在 [hidden] 祖先里的）
      node = firstUsable(sel);
      if (node) break;
    }
    if (!node) { const panel = document.querySelector('[data-mp="step-' + item.step + '"]') || document.querySelector('[data-mp="step-ods-' + item.step + '"]') || document.querySelector('[data-mp="content"]'); node = panel ? focusable(panel) : null; }   // 第二个选择器：ODS 的步骤面板叫 step-ods-source / step-ods-columns / step-ods-sync
    if (node) node.focus();
  }

  // ---------------------------------------------------------------- 页面
  /**
   * rel 只给 ODS 用（内部参数）：undefined = 第一次挂载，ODS 要去读同步任务清单（读完在面板还在时用读到的结果重画一次）；{ objects } / { error } = 已经有结果，直接用、不再读。
   * 读不到（失败 / 回包不对）时清单里没有「同步任务」那一条。
   */
  function mount(args, rel) {
    const k = K();
    const { model, abilities } = args;
    const el = k.el, mark = k.mark;
    const canEdit = !!abilities.edit;
    const root = mark(el('div', 'mp-panel mp-sv'), 'step-save');
    root.__mpArgs = args;
    root.appendChild(el('h3', 'mp-panel-title', '检查与保存'));
    let d = null, cfg = null;
    try {   // 读配置的几句也放进 try：读不出来就走「没能读取」的说明，不让整页重画停在半截
      d = canEdit ? D().ensure(model) : null;
      cfg = canEdit ? (d && !d.bad ? d.cur : null) : D().configFor(model);
    } catch (e) { cfg = null; }
    if (cfg === null || cfg === undefined) { root.appendChild(mark(el('p', 'mp-panel-text', NO_CONFIG_TEXT), 'sv-no-config')); return root; }
    let res;
    const rl = NS.stepRules;
    // 第 4 步有没提交的内容：界面状态在这里读，经参数交给 compute；只在可编辑时读（只读页面没有这类输入），读不到或抛错当作没有，检查清单照常显示
    let pending = { index: false, compare: false };
    if (canEdit) { try { pending = { index: !!(rl && rl.pendingIndex()), compare: !!(rl && rl.pendingCompare()) }; } catch (e) { pending = { index: false, compare: false }; } }
    const ods = NS.core.classify(model) === 'ods';
    const relations = ods && rel && Array.isArray(rel.objects) ? rel.objects : null;   // 没读到（失败 / 还没回来）= null：清单里不出「同步任务」那一条
    try { res = compute(model, cfg, canEdit && d ? d.base : null, { pending, relations }); } catch (e) {   // 检查函数抛错：面板写清原因，不让整页重画停在半截（保存入口对抛错的处理是放行）
      root.appendChild(mark(el('p', 'mp-panel-text', '检查没有跑成：' + (e && e.message ? e.message : String(e))), 'sv-failed'));
      return root;
    }
    // 检查卡
    const card = el('div', 'mp-gr-sec');
    card.appendChild(el('h4', 'mp-gr-h', '检查'));
    card.appendChild(mark(el('div', 'mp-gr-hint', res.errors || res.warns ? (res.errors ? res.errors + ' 处错误（处理后才能保存）' : '没有错误') + (res.warns ? '，' + res.warns + ' 条提醒（不拦保存）' : '') : '全部通过'), 'sv-summary'));
    const list = mark(el('div', 'mp-sv-list'), 'sv-list');
    res.items.forEach((it, i) => {
      const row = mark(el('div', 'mp-sv-item mp-sv-' + it.level), 'sv-item');
      row.setAttribute('data-level', it.level);
      const icon = el('span', 'mp-sv-ico', it.level === 'err' ? '✕' : (it.level === 'warn' ? '!' : '✓'));
      icon.setAttribute('aria-hidden', 'true');
      row.appendChild(icon);
      row.appendChild(el('span', 'mp-sv-text', (it.level === 'err' ? '错误：' : (it.level === 'warn' ? '提醒：' : '通过：')) + it.text));
      if (it.level !== 'ok' && canEdit) {
        const go = k.btn('mp-link', '去处理 →', () => goTo(it), 'sv-go:' + i);
        go.setAttribute('aria-label', '去处理：' + it.text + '（' + STEP_LABEL[it.step] + '）');
        row.appendChild(go);
      }
      list.appendChild(row);
    });
    card.appendChild(list);
    root.appendChild(card);
    // 保存后会发生什么（只读页面没有保存这回事，不显示这张卡）
    if (canEdit) {
      const after = el('div', 'mp-gr-sec');
      after.appendChild(el('h4', 'mp-gr-h', '保存后会发生什么'));
      const ul = mark(el('ul', 'mp-sv-after'), 'sv-after');
      for (const t of afterSaveLines(model, cfg, d ? d.base : null)) ul.appendChild(el('li', '', t));
      after.appendChild(ul);
      root.appendChild(after);
    }
    if (ods && rel === undefined) loadOdsRelations(args, root);   // ODS 第一次挂载：读同步任务清单，读完重画
    return root;
  }
  let relSeq = 0;   // ODS 清单读取的序号：只有最新的一次、且代次与模型都没变的回包才重画
  function loadOdsRelations(args, root) {
    if (!NS.odsSteps || typeof NS.odsSteps.fetchRelations !== 'function') return;
    const seq = ++relSeq, gen = NS.core.currentGen(), id = args.model.id;
    const p = NS.odsSteps.fetchRelations(id).then((r) => {
      if (seq !== relSeq || NS.core.currentGen() !== gen || !NS.state || !NS.state.model || NS.state.model.id !== id) return;   // 作废：不画
      const cur = document.querySelector('[data-mp="step-save"]');
      if (!cur || !cur.isConnected || cur !== root) return;   // 面板已经被换掉 / 用户切走：什么都不做
      cur.parentNode.replaceChild(mount(args, r.objects ? { objects: r.objects } : { error: true }), cur);
    });
    if (D() && typeof D().track === 'function') D().track(p).catch(() => {}); else p.catch(() => {});
  }

  // ---------------------------------------------------------------- 保存前拦截：登记检查函数（登记一次长期有效）
  /** 保存入口调它：返回当前草稿里的错误条数；没有草稿 / 配置读不出来返回 0（交给服务端判断）；ODS 按它自己的清单算（computeOds，#121 C4f-1；C4c 时返回 0，因为那时 ODS 还没有自己的清单）。 */
  function countErrors() {
    const st = NS.state, d = st && st.draft;
    if (!st || !st.model || !d || d.bad || d.modelId !== st.model.id) return 0;
    if (NS.core.classify(st.model) === 'ods') return computeOds(st.model, d.cur, null).errors;   // ODS 自己的清单（#121 C4f-1）；同步函数，只看草稿与模型行，不等同步任务清单（那一条只有提醒，不拦保存）
    return compute(st.model, d.cur, d.base).errors;
  }
  if (NS.draft && typeof NS.draft.registerSaveCheck === 'function') NS.draft.registerSaveCheck(countErrors);

  NS.stepSave = Object.freeze({ mount, compute, computeOds, countErrors, goTo });   // goTo 导出只给测试直接验「去处理」选控件的规则
})();

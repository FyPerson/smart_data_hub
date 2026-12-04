// ==================== 模型页：查看视角「字段口径」页签（字段清单 / 分类过滤与搜索 / 与「完整 SQL」双向定位）====================
// #121 C3b-3：新模型页（Model_Workbench.html）的第四个脚本，在 model-page-sql.js 之后、model-page-shell.js 之前加载。
// 写法：UMD。浏览器里只往 window.ModelPage.fields 上挂东西；node 里 require 得到同一份对外函数（纯逻辑部分供 scripts/verify-model-page-fields.js 直接调用）。
// 纯逻辑（不碰 DOM、不取数）：lineageRows / exprText / parseCond / filterRows / countByCat。
//   · 字段的分类（field / dict / jf / der）只有一个来源：model-page-sql.js 的 categoryMap（「完整 SQL」的来源色条也用它；这里取它的 entries：每个配置条目自己的类别），这里不写第二份分类逻辑；映射与派生同名时两行都留着、各用自己的类别并带「名字重复」提示；
//   · 「口径」那一列的文字（how）按行的形态拼：主表直取 = 主表别名.源字段；字典翻译 = 字典翻译：<关联条件另一侧>.<字段> → <别名>.<字段>（等式恰有一侧是字典别名才取另一侧，否则写「编码来源无法判定（条件：<原始条件>）」）；
//     关联取值 = <关联表名>.<字段>（经 <原始条件>，不裁剪）；派生 = 复用生成器的 generateExpressionSQL（与语句里同一个写法；没有 exprType 时用 source，空分支写「（没有分支）」）。
// 页面部分（只在浏览器里用）：mount(args) 返回一个根元素，内部自己取配置来源（ModelPage.sql.sourceFor：与「完整 SQL」同一个来源、同一份缓存）、画搜索框 / 分类按钮 / 字段表；
//   · 代次：每个 await 之后、应用结果之前核对 ModelPage.core.currentGen() 与当前挂载；过期的结果丢弃；
//   · 定位：从「完整 SQL」点一行过来时，挂载时取走定位意图（ModelPage.sql.takeLocate），搜索框填入字段名、分类回到「全部」、该行高亮并滚到可视区中部；「SQL →」经 ModelPage.sql.locate 切到「完整 SQL」；
//   · 搜索词与分类选择只存在内存里（模块里按模型记，切到别的页签再回来还在；clearState 时清掉），不进地址栏；
//   · DOM 一律 createElement + textContent / createTextNode，字段名 / 说明 / 表达式当文字，不当标签。
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  if (root) {
    root.ModelPage = root.ModelPage || {};
    root.ModelPage.fields = api;
    if (typeof root.ModelPage.registerCleanup === 'function') root.ModelPage.registerCleanup(api.resetForClear);
  }
})(typeof window !== 'undefined' ? window : null, function (root) {
  'use strict';

  // ---------------------------------------------------------------- 常量
  const CAT_ORDER = Object.freeze(['all', 'der', 'dict', 'jf', 'field']);
  const CAT_LABEL = Object.freeze({ all: '全部', der: '派生口径', dict: '字典翻译', jf: '关联取值', field: '主表直取' });
  const SEARCH_PLACEHOLDER = '搜报表里用到的字段，例如 续签';
  const CUSTOM_TEXT = '这张表按登记实现管理，平台没有它的字段配置。字段含义请看脚本，或在说明信息里补充。';
  const EMPTY_TEXT = '这个模型的配置里没有字段';
  const NO_MATCH_TEXT = '没有匹配的字段';
  const NO_CONFIG_TEXT = '没能读取这个模型的配置。';
  const DUP_HINT = '配置里有同名的映射字段与派生字段，生成的语句会有重复列';
  // 页面用到的 ModelPage.sql 导出名（外壳的依赖检查按这个清单核对）
  const REQUIRED_SQL = Object.freeze(['sourceFor', 'categoryMap', 'locate', 'takeLocate']);
  // 页面用到的生成器（window.ModelScriptGen）函数名：派生口径的文字与语句里同一个写法（外壳的依赖检查按这个清单核对）
  const REQUIRED_GEN = Object.freeze(['generateExpressionSQL']);

  // ---------------------------------------------------------------- 小工具
  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const hasVal = (v) => v !== null && v !== undefined && String(v).trim() !== '';
  const str = (v) => (v === null || v === undefined ? '' : String(v));
  /** 同一页里「完整 SQL」模块的导出：浏览器里是 window.ModelPage.sql，node 里 require 同一份文件。 */
  function sqlDep() {
    if (root && root.ModelPage && root.ModelPage.sql) return root.ModelPage.sql;
    if (typeof require === 'function') return require('./model-page-sql.js');
    throw new Error('缺少 model-page-sql.js');
  }

  // ---------------------------------------------------------------- 纯逻辑
  /** 关联条件「a.x = b.y」→ { la, lf, ra, rf }；写成别的样子（多个条件、带注释、函数调用、方括号）解析不出，返回 null。 */
  function parseCond(s) {
    const m = /^\s*(\w+)\.(\w+)\s*=\s*(\w+)\.(\w+)\s*$/.exec(str(s));
    return m ? { la: m[1], lf: m[2], ra: m[3], rf: m[4] } : null;
  }
  /** 生成器的表达式函数（口径文字与语句里同一个写法）：调用方传入的优先（node 里的守卫传），否则取页面上的 window.ModelScriptGen；需要时才取，缺了抛错。 */
  function genFn(gen) {
    const g = gen || (root && root.ModelScriptGen);
    if (!g || typeof g.generateExpressionSQL !== 'function') throw new Error('缺少 ModelScriptGen.generateExpressionSQL');
    return g.generateExpressionSQL;
  }
  /**
   * 派生字段的口径文字：有 exprType 与 exprConfig 就复用生成器的 generateExpressionSQL（与语句里同一个写法，没有可生成的内容时生成器写 NULL）；
   * 条件映射（CASE）的分支数组是空的写「（没有分支）」；没有 exprType 或 exprConfig 时用语句里同样的兜底：DWD 取 sqlExpression 再取 source，DIM 取 source；生成器对这条配置抛错时也退回这个兜底。
   */
  function exprText(d, layer, gen) {
    const c = d.exprConfig;
    if (d.exprType && c) {
      if (d.exprType === 'CASE' && isObj(c) && Array.isArray(c.branches) && c.branches.length === 0 && !c.field) return '（没有分支）';
      try { return String(genFn(gen)(d.exprType, c)); } catch (e) { if (e && /^缺少 ModelScriptGen/.test(e.message)) throw e; }
    }
    return String(layer).toUpperCase() === 'DWD' && hasVal(d.sqlExpression) ? str(d.sqlExpression) : str(d.source);
  }
  /**
   * 配置 → 字段行 [{ name, cn, cat, how, type, dup }]（先映射字段、后派生字段，各自按配置里的顺序）。cat ∈ field / dict / jf / der。
   *   DWD：映射在 config.selectedFields（srcField 无点号 = 主表字段；<别名>.<字段> = 关联表字段），派生在 config.derivedFields；
   *   DIM：映射在 scdConfig.fieldMappings（别名取 sourceTable，缺省 = 主表别名；别名等于主表别名 = 主表字段），派生在 scdConfig.derivedFields。
   * 选哪些条目、每个条目的类别都取自 categoryMap 的 entries（与「完整 SQL」的来源色条同一个口径：目标名不是字符串的映射、DWD 里 srcField 不是字符串的映射都不算字段）。
   * 每一行用自己的类别：映射行用它自己的（主表直取 / 字典翻译 / 关联取值），派生行是 der——映射与派生同名时两行都留着，各按各的类别（SQL 着色按名字，不变）；
   * dup = 这个名字既有映射行又有派生行（生成的语句会有重复列），页面给这两行都显示提示。gen 只给 node 里的守卫传（页面上取 window.ModelScriptGen）。
   */
  function lineageRows(config, layer, gen) {
    const L = String(layer === null || layer === undefined ? '' : layer).toUpperCase();
    if ((L !== 'DWD' && L !== 'DIM') || !isObj(config)) return [];
    const { primaryAlias, entries } = sqlDep().categoryMap(config, L);
    const tables = Array.isArray(config.sourceTables) ? config.sourceTables.filter(isObj) : [];
    const rows = [];
    const mainHow = (field) => (primaryAlias ? primaryAlias + '.' : '') + field;
    const joinedHow = (kind, alias, field) => {
      const j = tables.find((t) => t.alias === alias) || null;
      const raw = j ? str(j.joinCondition) : '';   // 原始条件：只用 trim() 判断有没有写，拼进口径的文字不裁剪
      if (kind === 'dict') {
        // 字典翻译：等式恰有一侧是字典别名，另一侧就是「用来翻译的编码字段」（c.x = 别名.y 或 别名.y = c.x 都行）；两侧都是、都不是、复合条件或解析不出时写出原始条件，不猜
        const cond = parseCond(raw);
        const code = cond && (cond.la === alias) !== (cond.ra === alias)
          ? (cond.la === alias ? cond.ra + '.' + cond.rf : cond.la + '.' + cond.lf)
          : '编码来源无法判定（' + (raw.trim() ? '条件：' + raw : '没有关联条件') + '）';
        return '字典翻译：' + code + ' → ' + alias + '.' + field;
      }
      return (j && hasVal(j.name) ? str(j.name) : alias) + '.' + field + (raw.trim() ? '（经 ' + raw + '）' : '');
    };
    for (const [name, kind, f] of entries.fields) {
      let how;
      if (L === 'DWD') {
        const dot = f.srcField.indexOf('.');
        how = dot < 0 ? mainHow(f.srcField) : joinedHow(kind, f.srcField.slice(0, dot), f.srcField.slice(dot + 1));
      } else {
        how = kind === 'field' ? mainHow(str(f.srcField)) : joinedHow(kind, hasVal(f.sourceTable) ? String(f.sourceTable) : primaryAlias, str(f.srcField));
      }
      rows.push({ name, cn: str(f.comment), cat: kind, how, type: str(f.dataType), dup: false });
    }
    for (const d of entries.derived) rows.push({ name: d.name, cn: str(d.comment), cat: 'der', how: exprText(d, L, gen), type: str(d.type), dup: false });
    const mapped = new Set(entries.fields.map((e) => e[0])), derived = new Set(entries.derived.map((d) => d.name));
    for (const r of rows) r.dup = mapped.has(r.name) && derived.has(r.name);
    return rows;
  }
  /** 各分类的字段数：{ all, der, dict, jf, field }。 */
  function countByCat(rows) {
    const c = { all: rows.length, der: 0, dict: 0, jf: 0, field: 0 };
    for (const r of rows) if (Object.prototype.hasOwnProperty.call(c, r.cat) && r.cat !== 'all') c[r.cat] += 1;
    return c;
  }
  /** 分类 + 搜索过滤：cat 是 all 或某个分类；搜索词去首尾空白、不区分大小写，对「名字 + 中文说明 + 口径」做包含匹配。 */
  function filterRows(rows, cat, q) {
    const needle = str(q).trim().toLowerCase();
    return rows.filter((r) => (cat === 'all' || r.cat === cat) && (!needle || (r.name + ' ' + r.cn + ' ' + r.how).toLowerCase().indexOf(needle) >= 0));
  }

  // ---------------------------------------------------------------- 页面部分（浏览器）
  // current = 当前挂载；mem = 每个模型的搜索词与分类选择（只在内存里，切到别的页签再回来还在，不进地址栏）
  const S = { current: null, mem: new Map() };
  /** clearState 时登记的清理函数：当前挂载作废（进行中的取数回来后不再画），搜索词与分类选择清掉。 */
  function resetForClear() { S.current = null; S.mem = new Map(); }
  function memOf(model) {
    const key = String(model.id);
    if (!S.mem.has(key)) S.mem.set(key, { q: '', cat: 'all' });
    return S.mem.get(key);
  }
  const coreOf = () => (root && root.ModelPage ? root.ModelPage.core : null);
  const curGen = () => coreOf().currentGen();
  /** 点击与输入事件的统一核对：这次挂载仍是当前的、代次没变（页面没有清理 / 重新取数）、被操作的节点还在文档里。 */
  const live = (cur, node) => S.current === cur && cur.gen === curGen() && !!node && node.isConnected;

  function el(tag, cls, text) {
    const node = root.document.createElement(tag);
    if (cls) node.className = cls;
    if (text !== undefined && text !== null) node.textContent = text;
    return node;
  }
  const mark = (node, name) => { node.setAttribute('data-mp', name); return node; };
  const append = (parent, ...kids) => { for (const k of kids) if (k) parent.appendChild(k); return parent; };
  function clearNode(node) { while (node.firstChild) node.removeChild(node.firstChild); }

  /** 来源小字（版本包 v<N> / 尚未保存为版本：按当前配置生成）与来源说明；没有来源（登记实现）时不画。 */
  function headLine(cur) {
    const src = cur.src;
    if (!src || !src.sourceText) return null;
    const hd = mark(el('div', 'mp-fl-hd'), 'fields-head');
    append(hd, mark(el('span', src.type === 'generated' ? 'mp-fl-src mp-fl-src-warn' : 'mp-fl-src', src.sourceText), 'fields-source'));
    if (src.note) append(hd, mark(el('span', 'mp-fl-note', src.note), 'fields-source-note'));
    return hd;
  }
  const stateBox = (name, text) => mark(el('div', 'mp-fl-state', text), name);
  function paint(cur) {
    const host = cur.host;
    clearNode(host);
    host.setAttribute('data-state', cur.state);
    host.setAttribute('data-source', cur.src ? cur.src.type : (cur.state === 'custom' ? 'none' : 'pending'));
    if (cur.state === 'loading') { append(host, stateBox('fields-loading', '正在读取版本包…')); return; }
    if (cur.state === 'custom') { append(host, stateBox('fields-custom', CUSTOM_TEXT)); return; }
    if (cur.state === 'error') {
      const box = mark(el('div', 'mp-fl-state'), 'fields-error');
      const retry = mark(el('button', 'mp-fl-retry', '重试'), 'fields-retry');
      retry.type = 'button';
      retry.addEventListener('click', () => {
        if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;   // 这次挂载已被取代 / 页面已重新取数 / 宿主已不在文档里：不再发请求
        cur.state = 'loading'; paint(cur);
        cur.host.focus();   // 点了重试之后焦点放到加载期间保留的字段口径面板上（不留在 body 上）
        run(cur).catch(() => onFault(cur)).then(() => afterRetry(cur));
      });
      append(box, el('span', '', cur.error), retry);
      append(host, box);
      return;
    }
    append(host, headLine(cur));
    if (cur.state === 'noconfig') { append(host, stateBox('fields-noconfig', NO_CONFIG_TEXT)); return; }
    if (!cur.rows.length) { append(host, stateBox('fields-empty', EMPTY_TEXT)); return; }
    // 工具条：搜索框 + 分类按钮（各带计数）；表格：每行 色点 + 字段名 + 中文说明 / 口径 / 「SQL →」
    const counts = countByCat(cur.rows);
    const tool = mark(el('div', 'mp-fl-tool'), 'fields-tool');
    const input = mark(el('input', 'mp-fl-search'), 'fields-search');
    input.type = 'search';
    input.placeholder = SEARCH_PLACEHOLDER;
    input.value = cur.mem.q;
    input.setAttribute('aria-label', '搜索字段');
    input.addEventListener('input', () => { if (!live(cur, input)) return; cur.mem.q = input.value; cur.hl = null; refresh(cur); });
    tool.appendChild(input);
    const pills = {};
    for (const key of CAT_ORDER) {
      const b = mark(el('button', 'mp-fl-pill'), 'fields-cat:' + key);
      b.type = 'button';
      append(b, root.document.createTextNode(CAT_LABEL[key] + ' '), el('small', '', String(counts[key])));
      b.addEventListener('click', () => { if (!live(cur, b)) return; cur.mem.cat = key; cur.hl = null; refresh(cur); });
      pills[key] = b;
      tool.appendChild(b);
    }
    const card = el('div', 'mp-fl-card');
    const body = mark(el('tbody'), 'fields-body');
    card.appendChild(append(el('table', 'mp-fl-tbl'), body));
    append(host, tool, card);
    cur.ui = { pills, body };
    refresh(cur);
  }
  /** 按当前分类与搜索词重画字段行（搜索框与按钮不重建，输入焦点保持）；cur.hl 是要高亮的字段名（同名的所有行都高亮），cur.scrollTo 非空时滚到其中第一行（只滚一次）。 */
  function refresh(cur) {
    const { pills, body } = cur.ui;
    for (const key of CAT_ORDER) {
      pills[key].classList.toggle('mp-on', cur.mem.cat === key);
      pills[key].setAttribute('aria-pressed', cur.mem.cat === key ? 'true' : 'false');
    }
    clearNode(body);
    const shown = filterRows(cur.rows, cur.mem.cat, cur.mem.q);
    if (!shown.length) {
      const td = mark(el('td', 'mp-fl-none', NO_MATCH_TEXT), 'fields-nomatch');
      td.colSpan = 3;
      body.appendChild(append(el('tr'), td));
      return;
    }
    let hlRow = null;
    for (const r of shown) {
      const tr = mark(el('tr'), 'fields-row');
      tr.setAttribute('data-fn', r.name);
      tr.setAttribute('data-cat', r.cat);
      if (cur.hl !== null && r.name === cur.hl) { tr.classList.add('mp-fl-hl'); if (hlRow === null) hlRow = tr; }
      const nameCell = el('td', 'mp-fl-c1');
      const nm = mark(el('div', 'mp-fl-name'), 'fields-name');
      const dot = el('span', 'mp-fl-dot mp-fl-d-' + r.cat);
      dot.setAttribute('aria-hidden', 'true');
      append(nm, dot, root.document.createTextNode(r.name));
      append(nameCell, nm, el('div', 'mp-fl-cn', r.cn), r.dup ? mark(el('div', 'mp-fl-dup', DUP_HINT), 'fields-dup') : null);
      const howCell = el('td', 'mp-fl-c2', r.how);
      const goCell = el('td', 'mp-fl-c3');
      const go = mark(el('button', 'mp-fl-go', 'SQL →'), 'fields-seesql');
      go.type = 'button';
      go.addEventListener('click', () => {
        if (!live(cur, go)) return;
        sqlDep().locate(cur.args.goTab, 'sql', r.name, cur.args.model.id);
      });
      goCell.appendChild(go);
      body.appendChild(append(tr, nameCell, howCell, goCell));
    }
    if (cur.scrollTo !== null && hlRow) {
      cur.scrollTo = null;
      hlRow.scrollIntoView({ block: 'center' });
    }
  }

  /**
   * 点「重试」、结果出来之后：经外壳的播报区写一句结果（args.announce），并（只有焦点还在加载期间保留的面板或 body 上时）移动焦点。
   * 读到了（字段表 / 空态 / 读不到配置的说明都算「读到了版本包」）→ 焦点到字段口径面板（点重试时放上去的就是它，本来就在那里则不再动；等待期间落到了 body 才放回来），播报「已重新读取」；仍然失败 → 焦点到新的「重试」按钮，播报「仍然没能读取：<原因>」。首次加载不走这里，不抢焦点。
   * 入口先核对：这次挂载仍是当前的、代次没变、宿主还在文档里（不算数就什么都不做）；同一个检查传给播报函数，在它定时写入之前会再查一次（结果状态写好之后、写入之前用户切走了页签）。cur.state 仍是读取中也什么都不做。
   * 入口这一层的早退没有单独的变异：从 run 结束到这里是同一条微任务链，外部事件（切页签、清理）插不进去，所以入口核对观察不到；可观察的保证是播报写入前的再查（变异 announce-no-valid-check），
   * 宿主「是否仍在文档里」的核对整体失效另有变异 fields-host-always-connected。
   */
  function afterRetry(cur) {
    const valid = () => live(cur, cur.host);   // 这次挂载仍是当前的、代次没变、宿主还在文档里；播报在定时写入前会再查一次（结果状态写好之后用户切走了页签，这句话就不该出现）
    if (!valid()) return;
    const say = (text) => { if (typeof cur.args.announce === 'function') cur.args.announce(text, valid); };
    const a = root.document.activeElement;
    const atRest = !a || a === root.document.body || a === cur.host;   // 点了「重试」之后焦点在加载期间保留的面板上：用户在等待期间把焦点移走了就不拉回来（播报照常）
    if (cur.state === 'error') {
      say('仍然没能读取：' + cur.error);
      const again = cur.host.querySelector('[data-mp="fields-retry"]');
      if (atRest && again) again.focus();
    } else if (cur.state !== 'loading') {
      say('已重新读取');
      if (atRest && a !== cur.host) cur.host.focus();   // 成功：焦点仍在面板上（宿主节点没换）不用再移；等待期间落到了 body（点了空白处）才放回面板；用户已移到别的控件上就不拉走
    }
  }
  function onFault(cur) {
    if (S.current !== cur || cur.gen !== curGen() || !cur.host.isConnected) return;
    cur.state = 'error'; cur.error = '页面渲染出错，请重试。'; paint(cur);
  }
  /** 取配置来源并画出来：与「完整 SQL」共用 sourceFor（同一份版本包缓存）。 */
  async function run(cur) {
    const { model, kind } = cur.args;
    const res = await sqlDep().sourceFor(model, kind);
    if (cur.gen !== curGen() || S.current !== cur) return;   // 应用结果之前核对：页面已清理 / 重新取数、这次挂载已被取代，丢弃（定位意图随这次挂载作废）
    if (!cur.host.isConnected) return;   // 宿主已不在文档里（取数期间离开了「字段口径」页签）：不画；版本包已在缓存里，下次挂载直接取用
    if (res.stale || res.unauthorized) return;
    if (res.error) { cur.state = 'error'; cur.error = res.error; paint(cur); return; }
    cur.src = res;
    if (!res.config) { cur.state = 'noconfig'; paint(cur); return; }
    cur.rows = lineageRows(res.config, coreOf().layerOf(model));
    if (cur.intent) {   // 从「完整 SQL」点一行过来：搜索框填入字段名、分类回到「全部」、高亮该行并滚到可视区中部
      cur.mem.q = cur.intent.name; cur.mem.cat = 'all'; cur.hl = cur.intent.name; cur.scrollTo = cur.intent.name;
      cur.intent = null;
    }
    cur.state = 'ready';
    paint(cur);
  }

  /** 外壳调用：args = { model, kind, goTab, announce }（kind 是 core.classify 的结果；goTab 是外壳的切页签函数；announce 是外壳的结果播报函数，「重试」之后用）。返回根元素，内容随取数结果自己更新。 */
  function mount(args) {
    const host = mark(el('div', 'mp-fl'), 'fields');
    host.setAttribute('tabindex', '-1');   // 重试成功后焦点放到字段口径面板上（不进 Tab 顺序）
    const cur = { host, args, gen: curGen(), state: 'loading', error: '', src: null, rows: null, mem: memOf(args.model), hl: null, scrollTo: null, ui: null, intent: sqlDep().takeLocate('fields', args.model.id) };
    S.current = cur;
    if (args.kind === 'custom') { cur.intent = null; cur.state = 'custom'; paint(cur); return host; }   // 登记实现没有字段配置：只写一句说明，不取数
    paint(cur);
    run(cur).catch(() => onFault(cur));
    return host;
  }

  return Object.freeze({
    CAT_ORDER, CAT_LABEL, CUSTOM_TEXT, EMPTY_TEXT, NO_MATCH_TEXT, DUP_HINT, REQUIRED_SQL, REQUIRED_GEN,
    parseCond, exprText, lineageRows, countByCat, filterRows,
    mount, resetForClear,
  });
});

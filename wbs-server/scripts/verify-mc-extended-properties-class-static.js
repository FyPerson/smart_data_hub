#!/usr/bin/env node
/**
 * sys.extended_properties 关联必带 class = 1 的静态守卫（#121 C5a / #241 第二条；R2 换做法：codex 133 M-a / M-b + 预筛 LOW-1）。
 *
 * 背景：sys.extended_properties 的 major_id / minor_id 对不同 class 含义不同。class = 1 才是「对象或列」；
 *   索引上的说明是 class = 7，minor_id 是索引编号，它恰好等于某列的列编号时，那一列会连出两行。
 *   所以每条按「对象 + 列」或「对象 + 表级 minor_id = 0」关联 sys.extended_properties 的查询，都要写 <别名>.class = 1。
 *
 * 为什么换做法：前两版靠「理解 SQL」（分段、找别名、认关键字）判定，两轮都被找出绕过办法
 *   （跨语句借条件、CROSS JOIN 后借下一个 ON、CASE WHEN 里的假条件、方括号标识符被当成分段词、EXCEPT / INTERSECT、
 *   条件在字面量里而其余部分动态拼接）。每补一条分段规则就多一个可以被绕的地方。
 *   现在的做法不理解 SQL：现有查询只有两种写法，把这两种写法的原文形态登记在 FORMS 里；
 *   每一处必须恰好是登记形态之一，别的任何写法——哪怕它是对的——都判红，提示人核对后登记。
 *
 * 做法（对 server.js 与 routes/ utils/ 下每个 .js，文本先把 CRLF 换成 LF）：
 *   1. 找出每一处 extended_properties（单词匹配，大小写不敏感；注释与字符串里的、[sys].[extended_properties] 这种写法也算一处）；
 *   2. 取该处的「局部归一文本」：从这一处之前最近的 LEFT JOIN 或 FROM 关键字起（往前不超过 40 个字符；找不到就从表名本身起；
 *      「表名」含它前面紧贴着的 sys. 写法），往后取 600 个字符，把所有连续空白（含换行）压成一个空格。
 *      不去注释、不去字符串、不分段、不找别名——什么都不解析；
 *   3. 这段文本必须以 FORMS 里登记的某一种形态开头（锚在开头的正则，除形态 A 里的 c / sc 外逐字写死，大小写也要一致）。
 *
 * 本守卫证明什么：
 *   · 这三个范围（server.js、routes/、utils/）里每一处对 extended_properties 的引用，从 JOIN / FROM 关键字起到 class = 1 之后的第一个关键字，
 *     文本形态与登记的两种之一逐字相同（只差空白）；形态 B 一直钉到模板字符串结束与调用结束（反引号、右括号、分号），
 *     所以在模板字符串里面接 OR / UNION、或者关掉模板字符串之后再拼接别的，都不认；
 *   · 表名之前 40 个字符（压空白后）里没有 SQL 注释记号（-- 或 /*）——有就判红，不去分辨注释盖住了什么；
 *   · server.js 里恰 8 处（形态 A 7 处、形态 B 1 处，两个数都钉）；routes/ 与 utils/ 里恰 0 处（有人新写，哪怕写法正确也判红，
 *     提示核对后更新期望数）；读这两个目录失败（不存在 / 无权限）判失败并报出路径，不当成空目录。
 *
 * 本守卫不证明什么：
 *   · 登记的形态本身语义对不对（由人核对；这两种已由 codex 132 号确认）；
 *   · 形态 A 在 WHERE / LEFT JOIN / ORDER BY 之后的查询余下部分，形态 B 之前的部分；
 *   · 运行时用字符串拼出表名的查询（源码里看不到 extended_properties 字样的）；
 *   · wbs-server/public/ 下生成器输出的脚本（那是写扩展属性前的存在性检查，不是读取关联；另见 #233 登记的三处缺条件）；
 *   · 查询在真实库上的结果（没连 SQL Server）；
 *   · routes/ utils/ 之外的目录（scripts/ 里的守卫和测试自己会写这个词）。
 *
 * 遇到合法的新写法怎么办：核对它确实限定了 class = 1，之后往 FORMS 里加一条形态并更新期望数；
 *   不要改查询去迁就守卫，也不要给守卫加「聪明的」放行。
 *
 * 用法：
 *   node wbs-server/scripts/verify-mc-extended-properties-class-static.js               基线核对
 *   node wbs-server/scripts/verify-mc-extended-properties-class-static.js --self-test   在内存里对 server.js 原文与合成文本做改写，每种判红 / 不判红都核对
 * 输出：每项一行 `[OK]` / `[FAIL] …`；末行 `=== PASS：x 项通过 / y 项失败 ===` 或 FAIL；失败 exit 1。
 * 源码里不写不可见字符的转义序列（编辑工具会把它落盘成真字符）。
 */
'use strict';
const fs = require('fs');
const path = require('path');

const WBS = path.join(__dirname, '..');
const SERVER_JS = path.join(WBS, 'server.js');
const SCAN_DIRS = [path.join(WBS, 'routes'), path.join(WBS, 'utils')];
// 2026-11-29：executeDimValidation / executeDwdValidation / table-columns 两处 / describe-table / table-info / mcp-demo/chat 两处（共 8）
const EXPECTED_SERVER_COUNT = 8;
const EXPECTED_SCAN_COUNT = 0;
const LOOKBACK_CHARS = 40;
const FORWARD_CHARS = 600;
const NEEDLE = /\bextended_properties\b/gi;

/**
 * 登记的原文形态（作用在「局部归一文本」上；已压成单空格）。
 * A：列说明，左连接；<X> 只能是 c 或 sc，major_id 与 minor_id 两处必须相同；之后紧跟 WHERE / LEFT JOIN / ORDER BY。
 * B：表说明；之后必须是「空格 + 反引号 + 右括号 + 分号」（模板字符串结束、调用结束）。只认到反引号不够：
 *    关掉模板字符串之后再拼接（反引号 + ' OR 1 = 1'）会让 WHERE 顶层多出一个 OR，class = 1 就不起作用了（R2 预筛 M1）。
 */
const FORMS = [
    {
        id: 'A',
        title: '列说明（左连接）',
        expected: 7,
        re: /^LEFT JOIN sys\.extended_properties ep ON ep\.major_id = (c|sc)\.object_id AND ep\.minor_id = \1\.column_id AND ep\.name = 'MS_Description' AND ep\.class = 1 (?:WHERE|LEFT JOIN|ORDER BY) /,
    },
    {
        id: 'B',
        title: '表说明',
        expected: 1,
        re: /^FROM sys\.extended_properties ep JOIN sys\.tables t ON ep\.major_id = t\.object_id JOIN sys\.schemas s ON t\.schema_id = s\.schema_id WHERE ep\.minor_id = 0 AND ep\.name = 'MS_Description' AND ep\.class = 1 AND s\.name = @schema AND t\.name = @table `\);/,
    },
];

const HINT_COUNT = '新增或删除了查询，核对后更新期望数（EXPECTED_SERVER_COUNT / FORMS 里的 expected）';
const HINT_SCAN_COUNT = '新增了查询，核对后更新期望数（EXPECTED_SCAN_COUNT）';
const HINT_FORM = '核对它确实限定了 class = 1 之后，把它的形态登记进 FORMS；不要为了过守卫去改查询。';
const FRAG_SHAPE = '不是登记的写法';
const FRAG_COUNT = '核对后更新期望数';

const lf = (s) => String(s).replace(/\r\n/g, '\n');
const lineOf = (text, idx) => text.slice(0, idx).split('\n').length;
const collapse = (s) => s.replace(/\s+/g, ' ');

/** 这一处的「局部归一文本」。idx = extended_properties 一词在 text 里的位置 */
function localText(text, idx) {
    // 表名从它前面紧贴着的 sys. 写法起算（[sys].[ 也算）；别的前缀不吞，留给形态去判红
    const pm = /\[?sys\]?\s*\.\s*\[?$/i.exec(text.slice(Math.max(0, idx - 30), idx));
    const tableStart = pm ? idx - pm[0].length : idx;
    const tail = collapse(text.slice(Math.max(0, tableStart - 200), tableStart)).slice(-LOOKBACK_CHARS);
    // 回看范围里有 SQL 注释记号就不认：空白已经压掉，行注释里的关键字会被当成真的
    // （RIGHT JOIN -- LEFT JOIN 换行 sys.extended_properties；R2 预筛 L2）。不去分辨注释盖住了什么，一律判红。
    if (/--|\/\*/.test(tail)) return '（回看范围里有注释记号）' + collapse(text.slice(tableStart, tableStart + FORWARD_CHARS));
    let kwAt = -1;
    const kre = /\b(?:LEFT JOIN|FROM)\b/gi;
    let m;
    while ((m = kre.exec(tail)) !== null) kwAt = m.index;
    const head = kwAt >= 0 ? tail.slice(kwAt) : '';
    return head + collapse(text.slice(tableStart, tableStart + FORWARD_CHARS));
}

/** 局部归一文本命中哪一种登记形态；都不命中返回 null */
function matchForm(local) {
    for (const f of FORMS) if (f.re.test(local)) return f.id;
    return null;
}

/** 分析一份文本：返回 { count, byForm: { A, B }, hits: [{ ord, line, form }], bad: [{ ord, line }] } */
function analyze(rawText) {
    const text = lf(rawText);
    const hits = [];
    const re = new RegExp(NEEDLE.source, 'gi');
    let m;
    while ((m = re.exec(text)) !== null) {
        const form = matchForm(localText(text, m.index));
        hits.push({ ord: hits.length + 1, line: lineOf(text, m.index), form });
    }
    const byForm = {};
    for (const f of FORMS) byForm[f.id] = hits.filter((h) => h.form === f.id).length;
    return { count: hits.length, byForm, hits, bad: hits.filter((h) => !h.form) };
}

/** 递归列 .js；读目录失败（含不存在）抛出，信息带路径——不当成空目录 */
function listJs(dir) {
    const out = [];
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch (e) { throw new Error(`读目录失败 ${dir}: ${e && e.message}`); }
    for (const e of entries) {
        if (e.name === 'node_modules') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...listJs(p));
        else if (e.isFile() && e.name.endsWith('.js')) out.push(p);
    }
    return out;
}

const describeBad = (label, bad) => bad.map((b) => `第 ${b.ord} 处（${label}:${b.line}）${FRAG_SHAPE}。${HINT_FORM}`).join('');
const formCounts = (r) => FORMS.map((f) => `${f.id} ${r.byForm[f.id]}`).join(' / ');
const formExpect = () => FORMS.map((f) => `${f.id} ${f.expected}`).join(' / ');

/** 基线核对。io = { readServer() → string, scanFiles() → [{ file, text }]（读失败抛出）, log(s) }；返回退出码 */
function runBaseline(io) {
    let fail = 0, pass = 0;
    const out = (ok, msg) => { if (ok) pass++; else fail++; io.log(`${ok ? '[OK]' : '[FAIL]'} ${msg}`); };
    let srvText = null;
    try { srvText = io.readServer(); } catch (e) { out(false, `读 server.js 失败：${e && e.message}`); }
    if (srvText !== null) {
        const srv = analyze(srvText);
        const formsOk = FORMS.every((f) => srv.byForm[f.id] === f.expected);
        // 有不认的写法时，形态分布必然偏离期望；这时只由「形态」那一句报，不重复报计数
        const countOk = srv.count === EXPECTED_SERVER_COUNT && (srv.bad.length > 0 || formsOk);
        out(countOk, `server.js 里 extended_properties 实际 ${srv.count} 处（${formCounts(srv)}${srv.bad.length ? ` / 不认 ${srv.bad.length}` : ''}），期望 ${EXPECTED_SERVER_COUNT} 处（${formExpect()}）${countOk ? '' : ` —— ${HINT_COUNT}`}`);
        out(srv.bad.length === 0, `server.js 里每一处都是登记的写法${srv.bad.length ? ` —— ${describeBad('server.js', srv.bad)}` : `（${formCounts(srv)}）`}`);
    }
    let files = null;
    try { files = io.scanFiles(); } catch (e) { out(false, `routes/ 与 utils/ 扫描失败（读不了就不能说「没有」）：${e && e.message}`); }
    if (files !== null) {
        let scanned = 0, found = 0;
        const badParts = [];
        for (const f of files) {
            scanned++;
            const r = analyze(f.text);
            found += r.count;
            if (r.bad.length) badParts.push(describeBad(path.relative(WBS, f.file).split(path.sep).join('/'), r.bad));
        }
        out(found === EXPECTED_SCAN_COUNT, `routes/ 与 utils/ 下 ${scanned} 个 .js 里 extended_properties 实际 ${found} 处，期望 ${EXPECTED_SCAN_COUNT}${found === EXPECTED_SCAN_COUNT ? '' : ` —— ${HINT_SCAN_COUNT}`}`);
        out(badParts.length === 0, `routes/ 与 utils/ 里每一处都是登记的写法${badParts.length ? ` —— ${badParts.join('')}` : ''}`);
    }
    io.log(`=== ${fail === 0 ? 'PASS' : 'FAIL'}：${pass} 项通过 / ${fail} 项失败 ===`);
    return fail === 0 ? 0 : 1;
}

function realIo(log) {
    return {
        readServer: () => fs.readFileSync(SERVER_JS, 'utf8'),
        scanFiles: () => SCAN_DIRS.flatMap(listJs).map((file) => ({ file, text: fs.readFileSync(file, 'utf8') })),
        log,
    };
}

/** 对一份（server.js 形态的）文本做基线判定，返回 { code, lines } */
function judgeServerText(text, scan = []) {
    const lines = [];
    const code = runBaseline({ readServer: () => text, scanFiles: () => scan, log: (s) => lines.push(s) });
    return { code, lines };
}

function selfTest() {
    let pass = 0, fail = 0;
    const check = (name, cond, detail) => { if (cond) pass++; else { fail++; console.log(`[FAIL] ${name}${detail ? ' · ' + detail : ''}`); return; } console.log(`[OK] ${name}`); };
    const real = lf(fs.readFileSync(SERVER_JS, 'utf8'));
    const failLines = (j) => j.lines.filter((l) => l.startsWith('[FAIL]'));
    const hasShape = (j) => failLines(j).some((l) => l.includes(FRAG_SHAPE));
    const hasCount = (j) => failLines(j).some((l) => l.includes(FRAG_COUNT));
    // kind：'shape' = 只红在「不是登记的写法」；'count' = 只红在「期望数」；'both' = 两句都红
    const redExpect = (name, text, kind, scan) => {
        const j = judgeServerText(text, scan);
        const ok = j.code === 1 && hasShape(j) === (kind !== 'count') && hasCount(j) === (kind !== 'shape');
        check(`判红（${kind === 'shape' ? '形态不符' : kind === 'count' ? '计数不符' : '形态与计数都不符'}）：${name}`, ok, j.lines.join(' | '));
    };
    const greenExpect = (name, text) => {
        const j = judgeServerText(text);
        check(`不判红：${name}`, j.code === 0, j.lines.join(' | '));
    };

    const base = judgeServerText(real);
    check('原文：基线判定绿（8 处、全是登记的写法、routes / utils 为空时也绿）', base.code === 0, base.lines.join(' | '));
    const a = analyze(real);
    check('原文：恰 8 处、形态 A 7 处 + 形态 B 1 处、0 处不认', a.count === EXPECTED_SERVER_COUNT && a.byForm.A === 7 && a.byForm.B === 1 && a.bad.length === 0, JSON.stringify({ count: a.count, byForm: a.byForm, bad: a.bad }));
    const realLoaded = judgeServerText(real, SCAN_DIRS.flatMap(listJs).map((file) => ({ file, text: fs.readFileSync(file, 'utf8') })));
    check('原文 + 真实 routes / utils 扫描：绿（0 处）', realLoaded.code === 0, realLoaded.lines.join(' | '));
    check('前提：原文里 A 形态的 <X> 两种都有（c 与 sc）', /= c\.object_id AND ep\.minor_id = c\.column_id/.test(collapse(real)) && /= sc\.object_id AND ep\.minor_id = sc\.column_id/.test(collapse(real)));

    // 改写助手：对第 n 处（0 起）从它的 LEFT JOIN / FROM 起 900 个字符内的原文做改写；没有改动就返回 null（用例自己会判失败）
    const hitIdxs = (text) => { const out = []; const re = new RegExp(NEEDLE.source, 'gi'); let m; while ((m = re.exec(text)) !== null) out.push(m.index); return out; };
    const mut = (text, n, fn) => {
        const idx = hitIdxs(text)[n];
        if (idx === undefined) return null;
        const kw = Math.max(text.lastIndexOf('LEFT JOIN', idx), text.lastIndexOf('FROM', idx));
        if (kw < 0 || kw < idx - 80) return null;
        const region = text.slice(kw, kw + 900);
        const next = fn(region);
        return next === region ? null : text.slice(0, kw) + next + text.slice(kw + 900);
    };
    const redAt = (name, ns, kind, fn) => {
        for (const n of ns) {
            const t = mut(real, n, fn);
            if (t === null) { check(`${name}（第 ${n + 1} 处）：改写生效`, false, '改写没有改动原文'); continue; }
            redExpect(`${name}（第 ${n + 1} 处）`, t, kind);
        }
    };
    const IDX_A = [0, 6];        // 3611 多行（c）、21770 单行（sc）
    const IDX_AB = [0, 3, 6];    // 加上形态 B（9018）
    const COND = ' AND ep.class = 1';

    // 红：逐处去掉 class = 1（8 处各一次）
    const strip = [];
    for (let n = 0; n < EXPECTED_SERVER_COUNT; n++) {
        const t = mut(real, n, (r) => r.replace(COND, ''));
        const j = t === null ? null : judgeServerText(t);
        if (!(j && j.code === 1 && hasShape(j) && !hasCount(j))) strip.push(n + 1);
    }
    check('判红（形态不符）：去掉其中任意一处的 AND ep.class = 1（8 处逐一改写，每处都红在「不是登记的写法」且计数句不红）', strip.length === 0, `未按预期的处：${strip.join(',')}`);
    redAt('class = 7', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 7'));
    redAt('class = 10（不是 1）', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 10'));
    redAt('class = 1 + 1', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 + 1'));
    redAt('class = 1 IS NULL', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 IS NULL'));
    redAt('class = 1 OR x = 1', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 OR x = 1'));
    redAt('NOT ep.class = 1', IDX_AB, 'shape', (r) => r.replace(COND, ' AND NOT ep.class = 1'));
    redAt('条件放进 CASE WHEN … END = 1', IDX_AB, 'shape', (r) => r.replace(COND, ' AND CASE WHEN ep.class = 1 THEN 1 END = 1'));
    redAt('ep.[class] = 1', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.[class] = 1'));
    redAt('别名换成 p', IDX_AB, 'shape', (r) => r.replace(/\bep\b/g, 'p'));
    redAt('表名写成 [sys].[extended_properties]', IDX_AB, 'shape', (r) => r.replace('sys.extended_properties', '[sys].[extended_properties]'));
    redAt('表名后写 AS ep', IDX_AB, 'shape', (r) => r.replace('extended_properties ep', 'extended_properties AS ep'));
    redAt('表名后多一个 WITH (NOLOCK)', IDX_AB, 'shape', (r) => r.replace('extended_properties ep', 'extended_properties ep WITH (NOLOCK)'));
    redAt('ON / WHERE 里 class = 1 之前多一个 AND 1 = 1', IDX_AB, 'shape', (r) => r.replace(COND, ' AND 1 = 1 AND ep.class = 1'));
    redAt('class = 1 之后多一个 AND 1 = 1', IDX_AB, 'shape', (r) => r.replace(COND, ' AND ep.class = 1 AND 1 = 1'));
    redAt('class = 1 后面接 EXCEPT', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 EXCEPT'));
    redAt('class = 1 后面接 INTERSECT', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 INTERSECT'));
    redAt('class = 1 后面接 UNION', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 UNION'));
    redAt('class = 1 后面接分号', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1;'));
    redAt('条件只出现在后面的 SQL 块注释里', IDX_AB, 'shape', (r) => r.replace(COND, ' /* AND ep.class = 1 */'));
    redAt('条件只出现在后面的 SQL 行注释里', IDX_AB, 'shape', (r) => r.replace(COND, ' -- AND ep.class = 1\n'));
    redAt('条件只出现在单引号字符串里', IDX_AB, 'shape', (r) => r.replace(COND, " AND ep.name = 'AND ep.class = 1'"));
    redAt('ON 里夹方括号标识符 c.[where]', IDX_A, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 AND c.[where] = 1'));
    redAt('class = 1 后面是模板插值 ${extra}', IDX_AB, 'shape', (r) => r.replace('ep.class = 1', 'ep.class = 1 ${extra}'));
    redAt('条件挪到 WHERE 里', IDX_A, 'shape', (r) => r.replace(COND, '').replace(/WHERE /, 'WHERE ep.class = 1 AND '));
    redAt('major_id 与 minor_id 用了不同的 <X>（c 与 sc）', [0], 'shape', (r) => r.replace('ep.minor_id = c.column_id', 'ep.minor_id = sc.column_id'));
    redAt('major_id 与 minor_id 用了不同的 <X>（sc 与 c）', [6], 'shape', (r) => r.replace('ep.minor_id = sc.column_id', 'ep.minor_id = c.column_id'));
    redAt('<X> 换成别的名字（t）', IDX_A, 'shape', (r) => r.replace(/= (?:s)?c\.object_id/, '= t.object_id'));
    redAt('INNER JOIN 代替 LEFT JOIN', IDX_A, 'shape', (r) => r.replace('LEFT JOIN sys.extended_properties', 'INNER JOIN sys.extended_properties'));
    redAt('连接词小写（and ep.class = 1）', IDX_AB, 'shape', (r) => r.replace(COND, ' and ep.class = 1'));
    redAt('形态 A 里 name 的值改了', IDX_A, 'shape', (r) => r.replace("'MS_Description'", "'MS_Other'"));
    redAt('形态 B 的末尾接 OR 1 = 1', [3], 'shape', (r) => r.replace('t.name = @table', 't.name = @table OR 1 = 1'));
    redAt('形态 B 的末尾接 UNION', [3], 'shape', (r) => r.replace('t.name = @table', 't.name = @table UNION SELECT 1'));
    redAt('形态 B 作为子查询（末尾接右括号）', [3], 'shape', (r) => r.replace('t.name = @table', 't.name = @table)'));
    // R2 预筛 M1 / L1 / L2：关掉模板字符串之后再拼接；用空白把形态 B 的结尾挤出取样窗口；行注释里的关键字冒充连接词
    redAt('形态 B 关掉模板字符串之后拼接字面量（反引号 + \' OR 1 = 1\'）', [3], 'shape', (r) => r.replace(/t\.name = @table(\s*)`\)/, "t.name = @table$1` + ' OR 1 = 1')"));
    redAt('形态 B 关掉模板字符串之后拼接变量（反引号 + extra）', [3], 'shape', (r) => r.replace(/t\.name = @table(\s*)`\)/, 't.name = @table$1` + extra)'));
    redAt('形态 B 结尾去掉分号（调用结果还能接着链式拼接）', [3], 'shape', (r) => r.replace(/t\.name = @table(\s*)`\);/, 't.name = @table$1`).x'));
    redAt('形态 B 里塞 700 个空格，把结尾挤出取样窗口，窗口外接 OR 1 = 1', [3], 'shape', (r) => r.replace('WHERE ep.minor_id = 0', 'WHERE' + ' '.repeat(700) + 'ep.minor_id = 0').replace('t.name = @table', 't.name = @table OR 1 = 1'));
    redAt('形态 B 里塞 700 个空格（别的不改）—— 结尾在窗口外，也不认', [3], 'shape', (r) => r.replace('WHERE ep.minor_id = 0', 'WHERE' + ' '.repeat(700) + 'ep.minor_id = 0'));
    redAt('RIGHT JOIN，后面行注释里写 LEFT JOIN 再换行接表名', IDX_A, 'shape', (r) => r.replace('LEFT JOIN sys.extended_properties', 'RIGHT JOIN -- LEFT JOIN\nsys.extended_properties'));
    redAt('FULL JOIN，后面行注释里写 LEFT JOIN 再换行接表名', IDX_A, 'shape', (r) => r.replace('LEFT JOIN sys.extended_properties', 'FULL JOIN -- LEFT JOIN\nsys.extended_properties'));
    redAt('表名之前有块注释（LEFT JOIN /* x */ sys.extended_properties）', IDX_A, 'shape', (r) => r.replace('LEFT JOIN sys.extended_properties', 'LEFT JOIN /* x */ sys.extended_properties'));
    redAt('形态 B 的 minor_id 条件换成别的', [3], 'shape', (r) => r.replace('ep.minor_id = 0', 'ep.minor_id = 1'));
    redAt('形态 B 的 JOIN 换成 LEFT JOIN', [3], 'shape', (r) => r.replace('JOIN sys.tables t', 'LEFT JOIN sys.tables t'));

    // 合成：整套文本里的第 9 处 / 删 / 空
    const FA = "LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' AND ep.class = 1 WHERE c.object_id = 1";
    const FA_NOCOND = "LEFT JOIN sys.extended_properties ep ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' WHERE c.object_id = 1";
    redExpect('新增第 9 处不带条件的 —— 形态句与计数句都出现', `${real}\nconst q9 = \`SELECT 1 FROM sys.columns c ${FA_NOCOND}\`;\n`, 'both');
    redExpect('新增第 9 处带条件且形态正确的 —— 只报计数', `${real}\nconst q9 = \`SELECT 1 FROM sys.columns c ${FA}\`;\n`, 'count');
    redExpect('删掉一处查询（计数 7）', real.replace('sys.extended_properties', 'sys.tables'), 'count');
    redExpect('空文件（计数 0）', '', 'count');
    redExpect('同一个模板字符串里两条查询，只有后一条带条件（新增第 9 处，前一条缺条件）', `${real}\nconst q9 = \`SELECT 1 FROM sys.columns c ${FA_NOCOND}; SELECT 1 FROM sys.columns c ${FA}\`;\n`, 'both');
    // 合成：旧版漏判的几种（codex 133 M-a / M-b、预筛 LOW-1），每种单独成一份只有一处的文本
    const synthOne = (body) => analyze(`\nconst q = \`${body}\`;\n`);
    const synthBad = (body) => { const r = synthOne(body); return r.count === 1 && r.bad.length === 1; };
    check('旧版漏判：分号后第二条语句复用 ep 别名写 WHERE ep.class = 1，第一条没有 WHERE → 红', synthBad("SELECT 1 FROM sys.extended_properties ep; SELECT 1 FROM sys.tables z WHERE ep.class = 1"));
    check('旧版漏判：CROSS JOIN 后借下一个 LEFT JOIN 的 ON → 红', synthBad('SELECT 1 FROM sys.tables t CROSS JOIN sys.extended_properties ep LEFT JOIN sys.columns c ON ep.class = 1'));
    check('旧版漏判：CASE WHEN 里的假条件 → 红', synthBad(FA.replace('AND ep.class = 1', 'AND CASE WHEN c.x = 1 AND ep.class = 1 AND c.y = 2 THEN 1 END = 1')));
    check('旧版漏判：c.[where] 方括号标识符 → 红', synthBad(FA.replace('AND ep.class = 1', 'AND c.[where] = 1 AND ep.class = 7')));
    check('旧版漏判：EXCEPT 后借第二条的条件 → 红', synthBad("SELECT 1 FROM sys.extended_properties ep WHERE ep.name = 'x' EXCEPT SELECT 1 FROM sys.tables z WHERE 1 = 1 AND ep.class = 1"));
    check('旧版漏判：INTERSECT 后借第二条的条件 → 红', synthBad("SELECT 1 FROM sys.extended_properties ep WHERE ep.name = 'x' INTERSECT SELECT 1 FROM sys.tables z WHERE 1 = 1 AND ep.class = 1"));
    check('旧版漏判：FROM 查询里 JOIN 的 ON 夹 t.[where]、条件不在 WHERE 里 → 红', synthBad("SELECT 1 FROM sys.extended_properties ep JOIN sys.tables t ON t.[where] = ep.class AND ep.class = 1 WHERE ep.name = 'x'"));
    check('旧版漏判：条件写在字面量里、其余动态拼接（\' + extra）→ 红', synthBad("SELECT 1 FROM sys.extended_properties ep WHERE ep.class = 1' + extra + '"));
    check('合成：形态正确的单处（A）→ 过且判为 A', (() => { const r = synthOne(FA); return r.count === 1 && r.hits[0].form === 'A'; })());

    // 不判红：写法差异（只差空白）
    greenExpect('换行缩进不同、多空格（每个空格变三个）', real.replace(/ +/g, '   '));
    greenExpect('制表符缩进', real.replace(/^ +/gm, (m) => '\t'.repeat(Math.max(1, Math.floor(m.length / 4)))));
    greenExpect('CRLF 行尾', real.replace(/\n/g, '\r\n'));
    greenExpect('所有换行后多缩进 8 个空格', real.replace(/\n/g, '\n        '));
    for (const n of IDX_A) {
        const t = mut(real, n, (r) => r.replace(/ep\.class = 1\s+WHERE/, 'ep.class = 1 ORDER BY'));
        if (t === null) { check(`不判红：形态 A 之后接 ORDER BY（第 ${n + 1} 处）：改写生效`, false, '改写没有改动原文'); continue; }
        greenExpect(`形态 A 之后接 ORDER BY（第 ${n + 1} 处）`, t);
    }
    check('不判红（合成）：形态 A 的 <X> 为 c / sc 两种，之后接 WHERE / LEFT JOIN / ORDER BY 三种', (() => {
        const mk = (x, after) => `LEFT JOIN sys.extended_properties ep ON ep.major_id = ${x}.object_id AND ep.minor_id = ${x}.column_id AND ep.name = 'MS_Description' AND ep.class = 1 ${after}`;
        const cases = [];
        for (const x of ['c', 'sc']) for (const after of ['WHERE z = 1', 'LEFT JOIN q ON 1 = 1', 'ORDER BY 1']) cases.push(mk(x, after));
        return cases.every((c) => { const r = synthOne(c); return r.count === 1 && r.bad.length === 0 && r.hits[0].form === 'A'; });
    })());

    // routes / utils 扫描：新写一处不带条件的判红；写法完全正确的也判红（钉 0）；读目录失败判失败
    const scanRedNoCond = judgeServerText(real, [{ file: path.join(WBS, 'routes', 'fake.js'), text: `\nconst q = \`SELECT 1 FROM sys.columns c ${FA_NOCOND}\`;\n` }]);
    check('判红：routes/ 下新写了不带 class = 1 的查询 —— 形态句与计数句都出现，且点名文件', scanRedNoCond.code === 1 && failLines(scanRedNoCond).some((l) => l.includes('routes/ 与 utils/') && l.includes(FRAG_SHAPE) && l.includes('routes/fake.js')) && failLines(scanRedNoCond).some((l) => l.includes('routes/ 与 utils/') && l.includes(FRAG_COUNT)), scanRedNoCond.lines.join(' | '));
    const scanRedCorrect = judgeServerText(real, [{ file: path.join(WBS, 'utils', 'fake.js'), text: `\nconst q = \`SELECT 1 FROM sys.columns c ${FA}\`;\n` }]);
    check('判红：utils/ 下新写了形态完全正确的查询 —— 钉的是 0 处，只报计数', scanRedCorrect.code === 1 && failLines(scanRedCorrect).some((l) => l.includes('routes/ 与 utils/') && l.includes(FRAG_COUNT)) && !failLines(scanRedCorrect).some((l) => l.includes(FRAG_SHAPE)), scanRedCorrect.lines.join(' | '));
    const scanGreen = judgeServerText(real, [{ file: path.join(WBS, 'utils', 'fake.js'), text: 'const x = 1;\n' }]);
    check('不判红：routes / utils 下有文件但都没有 extended_properties', scanGreen.code === 0, scanGreen.lines.join(' | '));
    const failMsgs = [];
    const dirFail = runBaseline({ readServer: () => real, scanFiles: () => { throw new Error('读目录失败 X:/no-such-dir/routes: EACCES'); }, log: (s) => failMsgs.push(s) });
    check('判红：读 routes / utils 目录失败 → 判失败并报出路径（不当成空目录）', dirFail === 1 && failMsgs.some((l) => l.startsWith('[FAIL]') && l.includes('X:/no-such-dir/routes')), failMsgs.join(' | '));
    const missingDir = path.join(WBS, '__no_such_dir_for_selftest__');
    let thrown = null; try { listJs(missingDir); } catch (e) { thrown = e; }
    check('判红：listJs 对不存在的目录抛出并带路径', !!thrown && String(thrown.message).includes('__no_such_dir_for_selftest__'), thrown && thrown.message);
    const readFail = [];
    const srvFail = runBaseline({ readServer: () => { throw new Error('EACCES'); }, scanFiles: () => [], log: (s) => readFail.push(s) });
    check('判红：读不了 server.js → 判失败', srvFail === 1 && readFail.some((l) => l.startsWith('[FAIL]') && l.includes('读 server.js 失败')), readFail.join(' | '));
    console.log(`=== ${fail === 0 ? 'PASS' : 'FAIL'}（--self-test）：${pass} 项通过 / ${fail} 项失败 ===`);
    return fail === 0 ? 0 : 1;
}

if (require.main === module) {
    const args = process.argv.slice(2);
    let code;
    if (args.length === 0) code = runBaseline(realIo((s) => console.log(s)));
    else if (args.length === 1 && args[0] === '--self-test') code = selfTest();
    else { console.error('用法：node verify-mc-extended-properties-class-static.js [--self-test]'); code = 2; }
    process.exitCode = code;
}

module.exports = { analyze, runBaseline, FORMS, EXPECTED_SERVER_COUNT, EXPECTED_SCAN_COUNT };

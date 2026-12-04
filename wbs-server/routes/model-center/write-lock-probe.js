'use strict';

/**
 * 模型中心运行时持锁探针（#121 C1a1，方案 §3.0 / 冻结记录三-7、第十一节）——**只在测试实例装**（server.js 以 INSTANCE_CONFIG.kind === 'test' 判断；
 * 正常模式与线实例不装、零开销）。回答一个静态守卫答不了的问题：运行起来后，是否还有写模型中心表的语句在共用写锁之外执行。
 *
 * 做两件事（作用在共享 sqlite 连接 db 上）：
 *   1. 回调绑定上下文：sqlite3 的原生回调会丢 AsyncLocalStorage 上下文（C1a1 探测：Node v24.11.1 + sqlite3 5.1.7，run / get / all / exec / each / prepare 的回调里
 *      als.getStore() 全部为空，嵌套在回调里再发的 db.run 同样；只有 await 之后的续行保持上下文）。所以对 db 与 Statement 的每个方法，调用时把全部函数实参
 *      用 AsyncResource.bind 绑到调用方的异步上下文——否则在回调链里再发的写语句会被误判成「无请求上下文」。
 *   2. 写语句判定：语句（去掉注释与前导空白后）以 INSERT / UPDATE / DELETE / REPLACE / WITH 开头，且写动词的目标表是 PROBE_TABLES 之一
 *      （允许 schema 前缀、" ` [] 引号）。匹配不准时宁可多判（多判只会报错，不会静默放行）。
 *
 * 判定规则（只对写语句）：
 *   · 当前 ALS 上下文有未释放的 mcWriteLock 令牌（write-lock.js 在持锁期间放进去）⇒ 放行；
 *   · 否则取请求键 = req.method + ' ' + (req.baseUrl || '') + (req.route && req.route.path || '<unmatched>')，没有请求上下文 ⇒ 'no-request'；
 *   · 键在待入锁名单 pending（write-lock-pending.js）里 ⇒ 放行并记一条 kind='pending'；'no-request' 恒不放行（名单里只允许 'no-request:<说明>' 这类带说明的键，
 *     探针本身不会产生带说明的键，所以那类条目永远不会被命中——它们只用于登记）；
 *   · 否则 ⇒ 违规：不执行该语句；有回调的以 Error('MC_WRITE_LOCK_PROBE: …') 异步回调，没有回调的记 ERROR；两种都追加一行 JSON（kind='violation'）到 logFile。
 *
 * C1f2 起新增三类违规（kind 一律是 'violation'，scripts/lib/probe-log.js 只认这个 kind；区别写在 verb / phase / label 字段里）：
 *   · A1 锁释放时仍有未完成语句：令牌上下文里发出、回调还没返回的语句数 > 0（语句可能在 COMMIT / ROLLBACK 之后才执行，逃出回滚）。write-lock.js 在置 released 之前调用令牌上的
 *     onReleaseUnfinished（探针第一次在该令牌上统计语句时挂上），记 verb = '锁释放时仍有未完成语句'、label = 锁标签、count、sql = 首个未完成语句头；
 *   · A5 预检阶段写入：令牌 phase === 'precheck'（write-lock.js 在 precheck 执行期间设置）时，对八张表的写判违规（rec.phase = 'precheck'），语句不执行；
 *   · A6 触发器间接写：触发器所在表不在 PROBE_TABLES、而触发器体写 PROBE_TABLES 中任一表——安装时查 main / temp 的 sqlite_master（返回值 scanDone 在扫描结束时 resolve），之后每条经 run / get / all / prepare 执行的 CREATE TRIGGER 语句当场判（语句不执行）。
 *     db.exec 例外（Q33-A2）：exec 文本里只要词法上出现 CREATE [TEMP] TRIGGER 就不拆句、不解析触发器边界，整段里对八张表有任何写（不看触发器所在表、不看锁状态）⇒ 整个调用被拒；整段没有八张表的写才放行。触发器请单独用 db.run 执行。
 *     残余（C1f2 LOW-3，只证诚实实现）：① 触发器体判定只去注释、不去字符串字面量——RAISE 文案里含写语句字样（如 RAISE(ABORT, 'UPDATE data_models …')）会误报（多判，不会漏判）；
 *     ② 安装探针之后经别的连接（非本探针包装的 db）建出的触发器看不到，也不会在运行期被重新扫描。
 *   · A1 的 each 例外（C1f2 LOW-1）：db.each / Statement#each 只有行回调（单个函数实参）时不计入 inflight——没有可等待的完成点，且追加完成回调会改变错误去向；这种形态的语句不进未完成统计。
 *
 * 违规日志行：{ t, kind, key, table, verb, sql(前 200 字), stack(首个非 node_modules 帧) }；pending 行同形（无 stack，多一个 until）。
 */

const fs = require('node:fs');
const { AsyncResource } = require('node:async_hooks');

// 违规 / pending 日志的文件名（相对测试实例数据根）：单一来源——server.js 装探针时的 logFile、scripts/lib/probe-log.js（实例停止时读取）都引用这里，
//   改名只改这一处；两侧各写一份字面量的话，任一侧改名都会让实例停止时的读取静默落空（ENOENT 按"没有记录"）。
const PROBE_LOG_FILE = 'mc-write-probe.jsonl';
// 日志追加失败时测试实例进程的退出码（单一来源；scripts/lib/test-instance.js 的 stop() 靠它识别"探针日志写失败而退出"）
const PROBE_FATAL_EXIT_CODE = 86;

const PROBE_TABLES = Object.freeze(['data_models', 'model_versions', 'model_test_records', 'model_change_logs', 'model_impl_objects', 'model_impl_links', 'mc_protected_paths', 'mc_migrations']);
const TBL_ALT = PROBE_TABLES.join('|');
// 引号形态与写点分类守卫的 tblRe 一致：裸词 / "x" / `x` / [x] / 'x'（schema 前缀与表名都认单引号）
const SCHEMA_PREFIX = '(?:(?:[A-Za-z_]\\w*|"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|\'[^\']+\')\\s*\\.\\s*)?';
const TARGET = `${SCHEMA_PREFIX}["\`\\['"]?(${TBL_ALT})(?![\\w])["\`\\]']?`;
const VERB_SRC = `\\b(INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|UPDATE(?:\\s+OR\\s+\\w+)?|DELETE\\s+FROM)\\s+${TARGET}`;
const WRITE_STARTERS = new Set(['INSERT', 'UPDATE', 'DELETE', 'REPLACE', 'WITH']);

// SQL 词法（C1a1 修复批 3 · M-1）：下面两个函数共用的最小扫描器。处在行注释 `--…\n`、块注释 `/*…*/`、单引号串（`''` 转义）、双引号标识符（`""` 转义）、
//   反引号标识符（双写转义）、方括号标识符之内时，分号 / 注释起止符 / 引号都只是普通字符。
//   修复批 4 · L-1：「只认单引号串」的旧行为只对拆句（splitStatements）可还原——开关 SPLIT_LEX_ALL 只管 splitStatements 传给 lexUnit 的 all 参数；
//   stripSqlComments 恒传 true，所以自证脚本的变异 M-31 关掉开关时，去注释逻辑不变，P5 变红只能来自拆句。
const SPLIT_LEX_ALL = true;
/** 从 i 处读一个词法单元：返回 { kind: 'str' | 'line' | 'block', end }（end 为单元结束后的下标；未闭合的吃到末尾），不是特殊单元返回 null。all=false 时只认单引号串 */
function lexUnit(sql, i, all) {
    const ch = sql[i], n = sql.length;
    if (ch === "'" || (all && (ch === '"' || ch === '`'))) {
        let j = i + 1;
        while (j < n) { if (sql[j] === ch) { if (sql[j + 1] === ch) { j += 2; continue; } break; } j++; }
        return { kind: 'str', end: Math.min(j + 1, n) };
    }
    if (all && ch === '[') { const e = sql.indexOf(']', i + 1); return { kind: 'str', end: e < 0 ? n : e + 1 }; }
    if (all && ch === '-' && sql[i + 1] === '-') { let j = i; while (j < n && sql[j] !== '\n') j++; return { kind: 'line', end: j }; }
    if (all && ch === '/' && sql[i + 1] === '*') { const e = sql.indexOf('*/', i + 2); return { kind: 'block', end: e < 0 ? n : e + 2 }; }
    return null;
}

/** SQL 注释剥离（引号 / 标识符内的 `--` `/*` 不算注释；块注释换成一个空格，行注释吃到换行之前） */
function stripSqlComments(sql) {
    let out = '';
    for (let i = 0; i < sql.length;) {
        const u = lexUnit(sql, i, true);
        if (u === null) { out += sql[i]; i++; continue; }
        if (u.kind === 'str') out += sql.slice(i, u.end);
        else if (u.kind === 'block') out += ' ';
        i = u.end;
    }
    return out;
}

/** 判一条语句是不是对 PROBE_TABLES 的写；返回 { verb, table } 或 null（非写 / 非目标表） */
function classifyWriteSql(sql) {
    if (typeof sql !== 'string') return null;
    const s = stripSqlComments(sql).replace(/^[\s(]+/, '');
    const first = /^[A-Za-z]+/.exec(s);
    if (!first || !WRITE_STARTERS.has(first[0].toUpperCase())) return null;
    const re = new RegExp(VERB_SRC, 'i');   // 取首个命中；WITH / 多动词语句宁可多判，只要有一处写目标表就算
    const m = re.exec(s);
    if (!m) return null;
    return { verb: m[1].replace(/\s+/g, ' ').toUpperCase(), table: m[2] };
}

/**
 * db.exec 的多语句拆分（只用于**不含 CREATE TRIGGER** 的 exec 文本）：按 SQL 词法状态，只在引号 / 标识符 / 注释之外的 ; 处切
 * （片段保留原文，含注释，由 classifyWriteSql 去注释后判）。
 * 含 CREATE TRIGGER 的 exec 文本不走这里（C1f2 Q33-A2，codex 85 H-2）：触发器体内 CASE … END 的 END 与触发器的 END 在不解析表达式时分不清，
 * 按 ; 拆句再找 END 会把触发器后面的写误当普通语句放行；所以含触发器的 exec 整体判定（见 execContainsTrigger / execWholeTextWrite），这里不再解析触发器边界。
 */
function splitStatements(sql) {
    const parts = [];
    let cur = '';
    for (let i = 0; i < sql.length;) {
        const u = lexUnit(sql, i, SPLIT_LEX_ALL);
        if (u !== null) { cur += sql.slice(i, u.end); i = u.end; continue; }
        if (sql[i] === ';') { parts.push(cur); cur = ''; i++; continue; }
        cur += sql[i]; i++;
    }
    if (cur.trim()) parts.push(cur);
    return parts;
}

/**
 * exec 文本里是否出现 CREATE [TEMP|TEMPORARY] TRIGGER（词法上不在字符串 / 标识符引号 / 注释里）。
 * 先把注释换成空白、引号单元（字符串 / 双引号 / 反引号 / 方括号标识符）整体抹成一个空格，再在剩下的文字上找 CREATE … TRIGGER。
 */
function execContainsTrigger(sql) {
    let plain = '';
    for (let i = 0; i < sql.length;) {
        const u = lexUnit(sql, i, true);
        if (u === null) { plain += sql[i]; i++; continue; }
        plain += ' ';
        i = u.end;
    }
    return TRIGGER_HEAD_ANYWHERE_RE.test(plain);
}
/** 含触发器的 exec 整体判定：整段（去注释后，不拆句、不看触发器所在表、不看锁状态）里对八张表的第一处写；没有返回 null */
function execWholeTextWrite(sql) {
    const m = new RegExp(VERB_SRC, 'i').exec(stripSqlComments(sql));
    return m ? { verb: m[1].replace(/\s+/g, ' ').toUpperCase(), table: m[2] } : null;
}

// ───────────────────────────── 触发器间接写（C1f2 A6）─────────────────────────────
// 探针只看提交给连接的外层 SQL：普通表上的触发器体里写八张表之一，外层语句是对「普通表」的写，探针看不到。
//   规则：触发器所在表不在 PROBE_TABLES、而触发器体写 PROBE_TABLES 中任一表 ⇒ violation（触发器在八张表上、体里写八张表：外层写已被判过，不算间接写）。
//   检查时机：① 安装探针时查 main 与 temp 的 sqlite_master 里已有的触发器；② 之后每条被执行的 CREATE [TEMP] TRIGGER 语句（run / get / all / prepare）；
//   ③ db.exec 文本含 CREATE TRIGGER 时不走本节的所在表豁免，改为整体保守判定（见 db.exec 包装与 execContainsTrigger）。
const TRIGGER_HEAD_RE = /^CREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i;
const TRIGGER_HEAD_ANYWHERE_RE = /\bCREATE\s+(?:TEMP(?:ORARY)?\s+)?TRIGGER\b/i;   // exec 文本里任意位置（execContainsTrigger 用）
const ON_TABLE_RE = new RegExp(`\\bON\\s+${SCHEMA_PREFIX}(?:"([^"]+)"|\`([^\`]+)\`|\\[([^\\]]+)\\]|'([^']+)'|([A-Za-z_]\\w*))`, 'i');
const PROBE_TABLE_SET = new Set(PROBE_TABLES);
/** 解析 CREATE TRIGGER 语句：返回 { on（触发器所在表，解析不到为 null）, body（BEGIN 之后的文字，去注释） } 或 null（不是建触发器） */
function parseTriggerSql(sql) {
    if (typeof sql !== 'string') return null;
    const s = stripSqlComments(sql).replace(/^[\s(]+/, '');
    if (!TRIGGER_HEAD_RE.test(s)) return null;
    const bi = s.search(/\bBEGIN\b/i);
    const header = bi < 0 ? s : s.slice(0, bi);
    const body = bi < 0 ? '' : s.slice(bi + 5);
    const m = ON_TABLE_RE.exec(header);
    return { on: m ? (m[1] || m[2] || m[3] || m[4] || m[5]) : null, body };
}
/** 触发器体里对八张表的第一处写；返回 { verb, table } 或 null */
function triggerBodyWrite(body) {
    const m = new RegExp(VERB_SRC, 'i').exec(body);
    return m ? { verb: m[1].replace(/\s+/g, ' ').toUpperCase(), table: m[2] } : null;
}
/** 判一条触发器：违规返回 { on, verb, table }，否则 null。onTable 缺省取语句里解析出的所在表（扫 sqlite_master 时用 tbl_name 更可靠） */
function indirectTriggerWrite(sql, onTable) {
    const p = parseTriggerSql(sql);
    if (!p) return null;
    const on = onTable || p.on;
    if (on && PROBE_TABLE_SET.has(String(on).toLowerCase())) return null;
    const w = triggerBodyWrite(p.body);
    return w ? { on: on || null, verb: w.verb, table: w.table } : null;
}

/** 请求键：见文件头 */
function requestKey(store) {
    const req = store && store.req;
    if (!req) return 'no-request';
    return `${req.method} ${req.baseUrl || ''}${(req.route && req.route.path) || '<unmatched>'}`;
}

/** 请求上下文中间件：把 req 放进 ALS（与已有存储合并，不覆盖持锁令牌）。server.js 用 app.use(标识符) 形式挂在最前面 */
function requestContextMiddleware(als) {
    if (!als || typeof als.run !== 'function') throw new Error('write-lock-probe：requestContextMiddleware 需要 AsyncLocalStorage 实例');
    return function mcWriteProbeRequestContext(req, res, next) {
        return als.run({ ...(als.getStore() || {}), req }, next);
    };
}

const INSTALLED = Symbol.for('sdh.mc.writeProbe');

/**
 * 在 db 上安装探针；返回 { stats, uninstall }。
 *   opts.als 必填；opts.pending = [{ key, until, reason }, …]；opts.logFile = jsonl 路径（缺省不落盘）；opts.logger = { error }（缺省 console）。
 *   stats = { locked, pending, violations: [...], pendingKeys: Map<key, count> }；violations 最多留 1000 条。
 */
function installWriteProbe(db, opts) {
    const { als, pending, logFile } = opts || {};
    const logger = (opts && opts.logger) || console;
    if (!db) throw new Error('write-lock-probe：缺少 db');
    if (!als || typeof als.getStore !== 'function') throw new Error('write-lock-probe：缺少 als');
    if (!Array.isArray(pending)) throw new Error('write-lock-probe：pending 必须是数组');
    if (db[INSTALLED]) throw new Error('write-lock-probe：该连接上已安装探针');
    const pendingMap = new Map();
    for (const e of pending) {
        if (!e || typeof e.key !== 'string' || !e.key) throw new Error('write-lock-probe：pending 条目缺少 key');
        if (e.key === 'no-request') throw new Error('write-lock-probe：pending 不得含裸 no-request（无请求上下文的写不得作为通配放行；要登记请写 no-request:<说明>）');
        pendingMap.set(e.key, e);
    }
    const stats = { locked: 0, pending: 0, violations: [], pendingKeys: new Map(), logFailures: 0 };
    // 安装即以追加方式创建日志文件并确认可写（修复批 3 · M-3）：创建失败直接抛错（测试实例启动失败，测试随之失败）；
    //   起来过的实例必有这个文件，所以读取端把 ENOENT 当"无记录"不会漏掉真正的违规。
    if (logFile) {
        try {
            fs.appendFileSync(logFile, '');
            if (!fs.statSync(logFile).isFile()) throw new Error('路径存在但不是普通文件');   // Windows 上对目录 appendFileSync(…, '') 不一定抛错，补一次类型确认
        } catch (e) { throw new Error(`write-lock-probe：违规日志文件不可写（${logFile}）：${e && e.message}`); }
    }
    // 追加失败不得静默：违规只留在本进程内存里、读取端看不到，测试仍可能全绿。处置（修复批 4 · M-1）：立即退出，没有延迟窗口——
    //   先把丢失的记录用同步写 stderr 的方式留下（fs.writeSync(2, …)，放在任何可能抛错的 logger.error 之前，写失败也吞掉不阻止退出），
    //   再设 process.exitCode 并 process.exit(PROBE_FATAL_EXIT_CODE)；探针只装在测试实例里，半途退出留下的未提交事务随临时库一起丢弃。
    //   停止收口（scripts/lib/test-instance.js 的 stop()）看到服务进程以这个退出码退出，会以 TI_PROBE_VIOLATION 拒绝。
    const appendLog = (rec) => {
        if (!logFile) return;
        try { fs.appendFileSync(logFile, JSON.stringify(rec) + '\n'); } catch (e) {
            stats.logFailures++;
            try { fs.writeSync(2, `[mc-write-probe] 写日志失败（测试实例以退出码 ${PROBE_FATAL_EXIT_CODE} 立即退出）: ${e && e.message}；丢失的记录：${JSON.stringify(rec).slice(0, 300)}\n`); } catch (_) { /* stderr 也写不了就算了，照样退出 */ }
            process.exitCode = PROBE_FATAL_EXIT_CODE;
            process.exit(PROBE_FATAL_EXIT_CODE);
        }
    };
    const firstAppFrame = () => {
        const lines = String(new Error().stack || '').split('\n').slice(1);
        for (const l of lines) if (!/node_modules|write-lock-probe\.js|node:internal/.test(l)) return l.trim();
        return null;
    };

    const headOf = (sql) => String(sql).replace(/\s+/g, ' ').trim().slice(0, 200);
    /** 记一条 violation（内存统计 + 日志）；返回 rec。kind 恒为 'violation'：scripts/lib/probe-log.js 只认这个 kind 判红，其余字段随场景不同 */
    function recordViolation(rec) {
        if (stats.violations.length < 1000) stats.violations.push(rec);
        appendLog(rec);
        return rec;
    }
    const probeError = (msg) => { const err = new Error(`MC_WRITE_LOCK_PROBE: ${msg}`); err.code = 'MC_WRITE_LOCK_PROBE'; return err; };

    /** 判一条语句；放行返回 null，违规返回 Error */
    function judge(sql) {
        // C1f2 A6：CREATE TRIGGER 语句——触发器所在表不在八张表、而触发器体写八张表之一 ⇒ 违规（语句不执行）
        const trig = indirectTriggerWrite(sql);
        if (trig) {
            const key = requestKey(als.getStore());
            recordViolation({ t: new Date().toISOString(), kind: 'violation', key, table: trig.table, verb: `CREATE TRIGGER（ON ${trig.on || '?'}）间接写 ${trig.verb}`, sql: headOf(sql), stack: firstAppFrame() });
            return probeError(`触发器间接写入 ${trig.verb} ${trig.table}（触发器建在非八张表 ${trig.on || '?'} 上，请求键 ${key}），语句未执行`);
        }
        const info = classifyWriteSql(sql);
        if (!info) return null;
        const store = als.getStore();
        const tok = store && store.mcWriteLock;
        if (tok && !tok.released) {
            // C1f2 A5：令牌的 precheck 阶段只许读——持锁但在预检里写八张表 ⇒ 违规（不按放行名单、不按持锁放行）
            if (tok.phase === 'precheck') {
                const key = requestKey(store);
                recordViolation({ t: new Date().toISOString(), kind: 'violation', key, table: info.table, verb: info.verb, sql: headOf(sql), phase: 'precheck', label: tok.label, stack: firstAppFrame() });
                return probeError(`预检阶段写入 ${info.verb} ${info.table}（锁 ${tok.label} 的 precheck 只许读，请求键 ${key}），语句未执行`);
            }
            stats.locked++; return null;
        }
        const key = requestKey(store);
        const entry = pendingMap.get(key);
        const head = headOf(sql);
        if (entry) {
            stats.pending++;
            stats.pendingKeys.set(key, (stats.pendingKeys.get(key) || 0) + 1);
            appendLog({ t: new Date().toISOString(), kind: 'pending', key, table: info.table, verb: info.verb, sql: head, until: entry.until || null });
            return null;
        }
        recordViolation({ t: new Date().toISOString(), kind: 'violation', key, table: info.table, verb: info.verb, sql: head, stack: firstAppFrame() });
        return probeError(`锁外写入 ${info.verb} ${info.table}（请求键 ${key}），语句未执行`);
    }

    // C1f2 A1：持锁令牌上「本令牌上下文发出、回调尚未返回」的语句数（run / get / all / each / map / exec 与 prepare 之后的 Statement 执行都算）。
    //   write-lock.js 在置 released 之前，若 token.inflight > 0 就调用 token.onReleaseUnfinished(token)：此时语句可能在 COMMIT / ROLLBACK 之后才执行、逃出回滚。
    //   只统计放行并真正交给 sqlite 执行的语句（被探针拒绝的不算）；语句调用同步抛错时当场销账。
    let openSeq = 0;
    function reportUnfinished(tok) {
        const first = tok.open && tok.open.values().next().value;
        recordViolation({
            t: new Date().toISOString(), kind: 'violation', key: first ? first.key : 'no-request', table: '-', verb: '锁释放时仍有未完成语句',
            sql: first ? first.head : '', label: tok.label, count: tok.open ? tok.open.size : tok.inflight, stack: first ? first.stack : null,
        });
        logger.error(`[mc-write-probe] 锁 ${tok.label} 释放时仍有 ${tok.open ? tok.open.size : tok.inflight} 条未完成语句（首条：${first ? first.head : '?'}）`);
    }
    /** 开始统计一条语句；返回销账函数（幂等），当前上下文没有未释放的令牌返回 null */
    function openTracking(sql) {
        const store = als.getStore();
        const tok = store && store.mcWriteLock;
        if (!tok || tok.released) return null;
        if (!tok.open) tok.open = new Map();
        if (typeof tok.onReleaseUnfinished !== 'function') tok.onReleaseUnfinished = reportUnfinished;
        const id = ++openSeq;
        tok.open.set(id, { head: headOf(sql), key: requestKey(store), stack: firstAppFrame() });
        tok.inflight = tok.open.size;
        let closed = false;
        return () => { if (closed) return; closed = true; tok.open.delete(id); tok.inflight = tok.open.size; };
    }
    /**
     * 给调用实参装上销账：mode 'last'（run / get / all / map / exec）包最后一个函数实参；'each' 包第二个函数实参（完成回调）。
     * 没有可包的函数时追加一个完成回调——有它之后错误不再走 error 事件，所以在回调里把错误原样重发到 self 的 error 事件（保持无回调调用的语义）。
     */
    function trackArgs(self, args, done, mode) {
        const fnIdx = [];
        args.forEach((a, i) => { if (typeof a === 'function') fnIdx.push(i); });
        const wrap = (fn) => function (...a) { done(); return fn.apply(this, a); };
        const out = args.slice();
        if (mode === 'each') {
            if (fnIdx.length >= 2) { out[fnIdx[1]] = wrap(out[fnIdx[1]]); return out; }
            // C1f2 LOW-1：each 只有 0 或 1 个函数实参（只有行回调、没有完成回调）没有可等待的完成点——不统计，也不追加完成回调（追加会改变 sqlite3 对错误去向的处理：
            //   单个函数实参时错误走该行回调 / error 事件，追加完成回调后错误改投完成回调），保持原错误去向。代价：这种形态的语句不进 inflight（残余，登记在此）。
            done(); return out;
        } else if (fnIdx.length >= 1) { const i = fnIdx[fnIdx.length - 1]; out[i] = wrap(out[i]); return out; }
        out.push(function (err) { done(); if (err && self && typeof self.emit === 'function') self.emit('error', err); });
        return out;
    }
    /** 判定放行后真正调用原方法：统计未完成语句 + 绑定调用方的异步上下文 */
    function invoke(orig, self, sql, preArgs, args, mode) {
        const done = openTracking(sql);
        const tracked = done ? trackArgs(self, args, done, mode) : args;
        try { return orig.apply(self, [...preArgs, ...bindFns(tracked)]); } catch (e) { if (done) done(); throw e; }
    }

    const bindFns = (args) => args.map((a) => (typeof a === 'function' ? AsyncResource.bind(a) : a));
    /** 违规处理：有回调则异步回调错误（this 给个空的 changes / lastID，兼容 run 回调里读 this），没有回调记 ERROR；返回 self 保持链式调用 */
    function reject(self, boundArgs, err) {
        const cbs = boundArgs.filter((a) => typeof a === 'function');
        const cb = cbs[cbs.length - 1];   // run / get / all 只有一个回调；each 的最后一个是完成回调
        if (cb) setImmediate(() => cb.call({ changes: 0, lastID: 0 }, err));
        else logger.error(`[mc-write-probe] ${err.message}`);
        return self;
    }

    const saved = {};
    const own = (obj, name) => Object.prototype.hasOwnProperty.call(obj, name);
    const wrapMethod = (obj, name, make) => {
        if (typeof obj[name] !== 'function') return;
        saved[name] = { had: own(obj, name), fn: obj[name] };
        obj[name] = make(obj[name]);
    };

    // C1f2 A6：安装时查 main 与 temp 的 sqlite_master 里已有的触发器（之后新建的由 judge 在执行 CREATE TRIGGER 时判）。异步完成；返回对象的 scanDone 在扫描结束时 resolve（测试 / 启动收口可等它）。
    //   用的是还没被本探针包装的原始 db.all。扫描失败（db.all 不是函数 / 回调 err / 同步抛错）一律记一条 violation（key = trigger-scan）后 resolve（Q33-A3，codex 85 M-2）：
    //   「没能读到触发器」不等于「没有危险触发器」，不能让测试在没扫成的情况下静默通过。
    const scanFailed = (reason) => recordViolation({ t: new Date().toISOString(), kind: 'violation', key: 'trigger-scan', table: '-', verb: `安装探针时扫描已有触发器失败：${reason}`, sql: '', stack: null });
    const scanDone = new Promise((resolve) => {
        if (typeof db.all !== 'function') { scanFailed('db.all 不是函数'); return resolve(); }
        try {
            db.all("SELECT name, tbl_name, sql FROM main.sqlite_master WHERE type = 'trigger' UNION ALL SELECT name, tbl_name, sql FROM temp.sqlite_master WHERE type = 'trigger'", (err, rows) => {
                if (err) scanFailed(`查询回调报错：${(err && err.message) || err}`);
                else {
                    for (const r of rows || []) {
                        const bad = indirectTriggerWrite(r.sql, r.tbl_name);
                        if (bad) recordViolation({ t: new Date().toISOString(), kind: 'violation', key: `trigger:${r.name}`, table: bad.table, verb: `已有触发器（ON ${bad.on || '?'}）间接写 ${bad.verb}`, sql: headOf(r.sql), stack: null });
                    }
                }
                resolve();
            });
        } catch (e) { scanFailed(`同步抛错：${(e && e.message) || e}`); resolve(); }
    });

    // Statement：写判定在 stmt.run / get / all / each 时按 prepare 时记下的 SQL 做；其余有回调的方法只绑上下文
    function wrapStatement(stmt, sql) {
        for (const name of ['run', 'get', 'all', 'each', 'map']) {
            if (typeof stmt[name] !== 'function') continue;
            const orig = stmt[name];
            stmt[name] = function (...args) {
                const err = judge(sql);
                if (err) return reject(this, bindFns(args), err);
                return invoke(orig, this, sql, [], args, name === 'each' ? 'each' : 'last');
            };
        }
        for (const name of ['bind', 'reset', 'finalize']) {
            if (typeof stmt[name] !== 'function') continue;
            const orig = stmt[name];
            stmt[name] = function (...args) { return orig.apply(this, bindFns(args)); };
        }
        return stmt;
    }

    for (const name of ['run', 'get', 'all', 'each', 'map']) {
        wrapMethod(db, name, (orig) => function (sql, ...args) {
            const err = judge(sql);
            if (err) return reject(this, bindFns(args), err);
            return invoke(orig, this, sql, [sql], args, name === 'each' ? 'each' : 'last');
        });
    }
    wrapMethod(db, 'exec', (orig) => function (sql, ...args) {
        const text = String(sql);
        if (execContainsTrigger(text)) {
            // C1f2 Q33-A2（codex 85 H-2）：含 CREATE TRIGGER 的 exec 不拆句、不解析触发器边界，整体保守判定——整段里对八张表有任何写（不看触发器所在表、不看锁状态）⇒ 整个调用被拒；
            //   整段没有八张表的写 ⇒ 放行。触发器请单独用 db.run 执行（run 只执行第一条语句，走 judge 里的 indirectTriggerWrite 判定，不存在拆句问题）。
            const w = execWholeTextWrite(text);
            if (w) {
                const key = requestKey(als.getStore());
                recordViolation({ t: new Date().toISOString(), kind: 'violation', key, table: w.table, verb: `db.exec 含 CREATE TRIGGER 且整段出现对 ${w.table} 的 ${w.verb}：含触发器的 exec 一律整体判定，触发器请单独用 db.run 执行`, sql: headOf(text), stack: firstAppFrame() });
                return reject(this, bindFns(args), probeError(`db.exec 含 CREATE TRIGGER 且整段出现对 ${w.table} 的 ${w.verb}（请求键 ${key}）：含触发器的 exec 一律整体判定，触发器请单独用 db.run 执行；整个调用未执行`));
            }
            return invoke(orig, this, sql, [sql], args, 'last');
        }
        for (const piece of splitStatements(text)) {   // 不含触发器的 exec：逐句判写
            const err = judge(piece);
            if (err) return reject(this, bindFns(args), err);
        }
        return invoke(orig, this, sql, [sql], args, 'last');
    });
    wrapMethod(db, 'prepare', (orig) => function (sql, ...args) {
        const stmt = orig.call(this, sql, ...bindFns(args));
        return stmt && typeof stmt === 'object' ? wrapStatement(stmt, sql) : stmt;
    });

    db[INSTALLED] = true;
    return {
        stats,
        scanDone,
        uninstall() {
            for (const [name, s] of Object.entries(saved)) { if (s.had) db[name] = s.fn; else delete db[name]; }
            delete db[INSTALLED];
        },
    };
}

/**
 * multer 的流式解析会在丢了请求上下文的回调里调用 next()（无文件 multipart 与 upload.none() 也一样，预筛实测 express 4.22.1 + multer）。
 *   只在测试实例里由 server.js 对每个 multer 实例调用：把 single / array / fields / none / any 返回的中间件包一层，用 AsyncResource.bind(next) 绑定 next，
 *   使后续处理器仍在请求的异步上下文里。原地替换方法并返回同一个实例；已包过的实例不重复包。
 */
const MULTER_BOUND = Symbol.for('sdh.mc.multerBound');
function bindMulterForProbe(upload) {
    if (!upload || typeof upload !== 'object') throw new Error('write-lock-probe：bindMulterForProbe 需要 multer 实例');
    if (upload[MULTER_BOUND]) return upload;
    for (const m of ['single', 'array', 'fields', 'none', 'any']) {
        const orig = upload[m];
        if (typeof orig !== 'function') continue;
        upload[m] = function (...a) {
            const mw = orig.apply(this, a);
            return function mcBoundMulterMiddleware(req, res, next) {
                return mw.call(this, req, res, typeof next === 'function' ? AsyncResource.bind(next) : next);
            };
        };
    }
    upload[MULTER_BOUND] = true;
    return upload;
}

module.exports = { installWriteProbe, requestContextMiddleware, bindMulterForProbe, classifyWriteSql, splitStatements, execContainsTrigger, execWholeTextWrite, parseTriggerSql, indirectTriggerWrite, requestKey, PROBE_TABLES, PROBE_LOG_FILE, PROBE_FATAL_EXIT_CODE };

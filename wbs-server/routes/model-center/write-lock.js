'use strict';

/**
 * 模型中心共用写锁（#121 C1a1，方案 §3.0 写入与事务约定）。
 *
 * 由 impl-objects.js 里的模块级互斥锁 implWriteMutex + withWriteLock 抽出，语义逐字保持
 * （FIFO、5 秒等锁超时、precheck 在 BEGIN 之前、SKIP_TXN、BEGIN 失败映射、COMMIT / ROLLBACK 报 no transaction 的 TX_LOST 映射、finally 释放）。
 *
 * 一个进程里只有一个 createWriteLock 实例（server.js 的 mcWriteLock）：同一个互斥量，经 scoped(codes) 派生出不同错误码的 withWriteLock——
 *   · IMPL_CODES：实现对象模块用，对外错误码不变（IMPL_OBJECTS_MUTEX_BUSY / IMPL_TX_BUSY / IMPL_TX_LOST）；
 *   · MC_CODES：server.js 的模型写点用（C1a2 起；MC_LOCK_BUSY / MC_TX_BUSY / MC_TX_LOST）。
 *
 * ⚠️ 平台风险说明（沿用 impl-objects.js 原注释的结论，原文仍在该文件「事务与互斥」相关段落）：
 *   server.js 只有一个共享 sqlite 连接（非连接池）。在这条连接上开显式事务（BEGIN IMMEDIATE … COMMIT / ROLLBACK）时，
 *   其他模块在事务期间同时发出的语句会被插进未提交事务、成为其一部分；本事务一旦 ROLLBACK 会连带撤销他们本应独立生效的语句。
 *   本锁只保证「走本锁的写入不交错」，挡不住锁外写入被卷入——所以模型中心的写点要逐个入锁（C1a2 起），入锁前由运行时探针（write-lock-probe.js，仅测试实例）把锁外写暴露出来。
 *   P52 = C：可因业务原因失败的检查放在 precheck（取得锁之后、BEGIN 之前），预检失败直接释放锁，不发 BEGIN、不发 ROLLBACK。
 *   BEGIN 失败（撞上他模块已开的事务 / SQLITE_BUSY）⇒ 不 ROLLBACK，报可重试的 txBusy；COMMIT / ROLLBACK 报「no transaction is active」⇒ txLost（结果未知，先 GET 核对再决定是否重放）。
 *
 * 钩子（onLockQueued / onLockAcquired / onPrechecked / onTxBegun）只能经 createWriteLock 的参数注入，不读任何环境变量；
 *   事件顺序：queued → acquired → prechecked → txBegun；钩子可返回 Promise，本模块会等它。
 *
 * als（可选，AsyncLocalStorage 实例，只有测试实例传，供测试探针读取持锁令牌）：传了才启用——取到锁之后到释放之前（precheck、BEGIN、fn、COMMIT / ROLLBACK 全程）
 *   在 als.run({ ...(als.getStore() || {}), mcWriteLock: <本次持锁令牌> }, …) 里执行；不传时不调用这个外部 als 实例（生产路径）。
 *   注意区分：下面「重入」一节的内部 AsyncLocalStorage 是本实例私有的另一个对象，生产也启用，与 als 参数无关。
 *   令牌 { label, seq, released, phase, inflight, onReleaseUnfinished }：phase 在 precheck 执行期间为 'precheck'、其余为 'body'（探针对 precheck 阶段的模型表写判违规，C1f2 A5）；
 *   inflight 由探针维护（本令牌上下文发出、回调尚未返回的语句数），释放前 > 0 时调用探针挂上的 onReleaseUnfinished 记 violation（C1f2 A1）。
 *
 * 接口保证（C1f2 A5 改写，不再宣称「预检零写入」）：预检抛错 / 预检返回 skipTxn 时不开事务（不发 BEGIN）。预检只读不是本接口强制的属性——
 *   它由静态守卫 verify-model-write-classification.js 的 PRECHECK_WRITE 与测试期探针（precheck 阶段的写判违规）共同约束；生产不装探针，靠静态守卫。
 *
 * 重入（C1f2 A4，生产也启用，与 als 参数无关）：本实例内部自带一个 AsyncLocalStorage，持锁期间放持有标记；同一异步调用链在持锁期间再次对同一实例取锁
 *   ⇒ 立即抛 ApiError(500, 'WRITE_LOCK_REENTRANT')，不进等待队列。锁释放后的延迟回调不算持有（标记的 released 在 finally 里置真）。
 *   残余（C1f2 Q33-A4，codex 85 M-1）：sqlite3 的原生回调（如 db.run(sql, cb) 的 cb）里不保证延续异步上下文，持锁期间在原生回调里再取同一实例的锁检测不到重入，
 *   不会立即 500，而是进等待队列，外层又在等内层 ⇒ 退化为 5 秒等锁超时（codes.lockBusy：MC_LOCK_BUSY / IMPL_OBJECTS_MUTEX_BUSY）。
 *   这是生产行为；测试实例装了探针，探针把回调用 AsyncResource.bind 绑定（含本模块的私有上下文），同样的写法在测试期会立即报 500 WRITE_LOCK_REENTRANT。
 *   约定：持锁代码只用 Promise 化的 await 调用，不在原生回调里取锁；静态守卫 verify-model-write-classification.js 的 LOCK_REENTRANT_CALLEES 只覆盖已知会取锁的路由级助手
 *   （名单见该表），不覆盖这条运行时残余。
 *
 * ROLLBACK 自己失败（C1f2 A3）：无论原错误是不是 ApiError，一律对外抛 503 codes.txLost（结果未知），原错误记 ERROR 日志并挂在新错误的 cause 上；
 *   「报 no transaction is active」与「其他原因失败」只在日志文字上区分（后者写明「ROLLBACK 失败，连接事务状态未知」）。
 */

const { AsyncLocalStorage } = require('node:async_hooks');

// ───────────────────────────── 共用小件 ─────────────────────────────
/** 锁内预检的「无事可做」返回值：withWriteLock 看到它就不开事务、直接返回 value */
const SKIP_TXN = Symbol('mc-write-lock.skipTxn');
const skipTxn = (value) => ({ [SKIP_TXN]: true, value });

/** 业务错误：由路由层映射成 HTTP 响应（status / code / message / extra） */
class ApiError extends Error {
    constructor(status, code, message, extra) {
        super(message);
        this.status = status;
        this.code = code;
        this.extra = extra || null;
    }
}

const IMPL_CODES = Object.freeze({ lockBusy: 'IMPL_OBJECTS_MUTEX_BUSY', txBusy: 'IMPL_TX_BUSY', txLost: 'IMPL_TX_LOST' });
const MC_CODES = Object.freeze({ lockBusy: 'MC_LOCK_BUSY', txBusy: 'MC_TX_BUSY', txLost: 'MC_TX_LOST' });

/** 互斥量：locked + waiters FIFO；acquire(timeoutMs) 超时 reject WRITE_LOCK_WAIT_TIMEOUT；release 把锁移交队首 */
function createMutex() {
    let locked = false;
    const waiters = [];

    function acquire(timeoutMs = 5000) {
        return new Promise((resolve, reject) => {
            const node = { resolve, timer: null, acquired: false };
            if (!locked) {
                locked = true;
                node.acquired = true;
                return resolve(makeRelease(node));
            }
            waiters.push(node);
            node.timer = setTimeout(() => {
                if (node.acquired) return;
                const idx = waiters.indexOf(node);
                if (idx >= 0) waiters.splice(idx, 1);
                const e = new Error('WRITE_LOCK_WAIT_TIMEOUT');
                e.code = 'WRITE_LOCK_WAIT_TIMEOUT';
                reject(e);
            }, timeoutMs);
        });
    }

    function makeRelease(node) {
        let released = false;
        return function release() {
            if (released) return;
            released = true;
            while (waiters.length > 0) {
                const next = waiters.shift();
                if (next.acquired) continue;
                if (next.timer) clearTimeout(next.timer);
                next.acquired = true;
                return next.resolve(makeRelease(next));
            }
            locked = false;
        };
    }

    return { acquire };
}

/**
 * 事务体助手（方案 §3.0.2 第 3 条）：执行一条写语句并核对影响行数。
 *   expected === 0 ⇒ 不发语句，直接返回 { changes: 0, lastID: null, skipped: true }；
 *   实际影响行数 ≠ expected ⇒ 抛 ApiError(500, 'MC_INVARIANT')（由 withWriteLock 的 catch 整体回滚）。
 *   第一条条件写落空的 409 由调用方自己判，不进本助手。
 *   run(sql, params) 必须返回 Promise<{ changes }>（事务体里的本地 run 包装）。
 */
async function runExpect(run, sql, params, expected) {
    if (typeof run !== 'function') throw new TypeError('runExpect：run 必须是函数');
    if (!Number.isInteger(expected) || expected < 0) throw new TypeError('runExpect：expected 必须是非负整数');
    if (expected === 0) return { changes: 0, lastID: null, skipped: true };
    const r = await run(sql, params);
    const changes = r && r.changes;
    if (changes !== expected) {
        throw new ApiError(500, 'MC_INVARIANT', `内部不变量被破坏：期望该写语句影响 ${expected} 行，实际 ${changes} 行（有锁外写入）`);
    }
    return r;
}

// ───────────────────────────── 工厂 ─────────────────────────────
function createWriteLock(deps) {
    const { db, logger, onLockQueued, onLockAcquired, onPrechecked, onTxBegun, als } = deps || {};
    // 等锁超时（毫秒）：缺省 5000（语义不变）；只给验证脚本缩短等待用，server.js 不传
    const waitTimeoutMs = deps && deps.waitTimeoutMs !== undefined ? deps.waitTimeoutMs : 5000;
    if (typeof waitTimeoutMs !== 'number' || !(waitTimeoutMs > 0)) throw new Error('write-lock：waitTimeoutMs 必须是正数或 undefined');
    for (const [k, v] of Object.entries({ db, logger })) {
        if (!v) throw new Error(`write-lock：缺少依赖 ${k}`);
    }
    // 钩子在初始化时校验类型：必须是函数或 undefined；其他值（含 null、字符串）一律抛错
    for (const [k, v] of Object.entries({ onLockQueued, onLockAcquired, onPrechecked, onTxBegun })) {
        if (v !== undefined && typeof v !== 'function') throw new Error(`write-lock：钩子 ${k} 必须是函数或 undefined`);
    }
    if (als !== undefined && (!als || typeof als.run !== 'function' || typeof als.getStore !== 'function')) {
        throw new Error('write-lock：als 必须是 AsyncLocalStorage 实例或 undefined');
    }
    const mutex = createMutex();   // 唯一互斥量：所有 scoped 派生共用
    const heldAls = new AsyncLocalStorage();   // C1f2 A4：本实例的持锁标记（重入立即报错）；与测试探针用的 als 参数无关，生产也启用
    let tokenSeq = 0;

    // 事务边界与事务体语句一律走工厂捕获的连接 db（调用时才取 db.run，便于测试在连接上挂包装）
    const run = (sql, params = []) => new Promise((resolve, reject) => {
        db.run(sql, params, function (err) { if (err) reject(err); else resolve({ changes: this.changes, lastID: this.lastID }); });
    });

    /**
     * 派生一个 withWriteLock(label, txn, fn, precheck)：共用同一个互斥量，只是错误码不同。
     *   codes = { lockBusy, txBusy, txLost }；opts.logTag = 日志前缀（缺省 'mc-write'）。
     * 占锁执行 fn。txn = true 时锁内 BEGIN IMMEDIATE … COMMIT，出错 ROLLBACK（ROLLBACK 自身失败 ⇒ 对外抛 503 codes.txLost，原错误记日志并挂 cause，见文件头 C1f2 A3）。
     * 等锁超时 → 抛 ApiError(503, codes.lockBusy)。无论成功 / 异常 / 提前抛出，finally 一律释放锁。
     * precheck（可选第四个参数）在取得锁之后、BEGIN IMMEDIATE 之前执行，读的是锁内最新行；它的返回值作为 fn 的参数；
     *   预检抛错 ⇒ 直接释放锁，不发 BEGIN、不发 ROLLBACK；预检也可以返回 skipTxn(value) 表示「无事可做」：不开事务，直接返回 value。
     */
    function scoped(codes, opts) {
        if (!codes || !codes.lockBusy || !codes.txBusy || !codes.txLost) throw new Error('write-lock：scoped 需要 { lockBusy, txBusy, txLost }');
        const tag = (opts && opts.logTag) || 'mc-write';
        return async function withWriteLock(label, txn, fn, precheck) {
            let release;
            // C1f2 A4：同一异步调用链已持有本实例的写锁且未释放 ⇒ 立即报错，不进等待队列（否则外层等内层、内层排在外层后面，约 5 秒后才以等锁超时暴露，期间所有写请求被堵）
            const outer = heldAls.getStore();
            if (outer && !outer.released) {
                logger.error(`[${tag}:${label}] WRITE_LOCK_REENTRANT：当前调用链已持有写锁（外层 ${outer.label}），内层 ${label} 立即拒绝、不进等待队列`);
                throw new ApiError(500, 'WRITE_LOCK_REENTRANT', `写锁重入：${label} 在持锁调用链（${outer.label}）内再次取同一把写锁；持锁代码里不得调用会取锁的路由级助手`);
            }
            if (onLockQueued) await onLockQueued(label);
            try {
                release = await mutex.acquire(waitTimeoutMs);
            } catch (e) {
                logger.warn(`[${tag}:${label}] 等待写锁超时: ${e.message}`);
                throw new ApiError(503, codes.lockBusy, '系统繁忙，请稍后重试');
            }
            const inner = async () => {
                let active = false;
                try {
                    if (onLockAcquired) await onLockAcquired(label);
                    let pre;
                    if (precheck) {
                        // C1f2 A5：预检执行期间令牌阶段为 'precheck'（探针对该阶段的模型表写判违规），之后恢复 'body'
                        if (token) token.phase = 'precheck';
                        try { pre = await precheck(); } finally { if (token) token.phase = 'body'; }
                        if (onPrechecked) await onPrechecked(label);
                        if (pre && pre[SKIP_TXN] === true) return pre.value;
                    }
                    if (txn) {
                        // BEGIN 失败（撞上他模块已开的事务 / SQLITE_BUSY）：本请求没有开成事务，绝不能 ROLLBACK（会滚掉别人的事务）；
                        //   报可重试的 txBusy。其他错误照常抛出。
                        try { await run('BEGIN IMMEDIATE'); } catch (beginErr) {
                            if (/within a transaction|SQLITE_BUSY|database is locked/i.test((beginErr && (beginErr.code + ' ' + beginErr.message)) || '')) {
                                logger.warn(`[${tag}:${label}] BEGIN IMMEDIATE 失败（他模块事务或库被占用）: ${beginErr.message}`);
                                throw new ApiError(503, codes.txBusy, '系统繁忙（数据库事务被占用），请稍后重试');
                            }
                            throw beginErr;
                        }
                        active = true;
                        if (onTxBegun) await onTxBegun(label);
                    }
                    const out = await fn(pre);
                    if (active) {
                        try { await run('COMMIT'); } catch (commitErr) {
                            if (/no transaction is active/i.test(commitErr && commitErr.message)) {
                                // 本事务期间他模块执行了无条件 ROLLBACK，本事务已被滚掉；丢失之前的写入已撤销，之后的写入可能已按自动提交落库——结果未知
                                active = false;
                                logger.error(`[${tag}:${label}] COMMIT 报 no transaction is active：事务被他模块的 ROLLBACK 滚掉（${codes.txLost}）`);
                                throw new ApiError(503, codes.txLost, '结果未知：本次写入可能部分落库，请先 GET 核对当前集合再决定是否重放');
                            }
                            throw commitErr;
                        }
                        active = false;
                    }
                    return out;
                } catch (err) {
                    // 服务端内部错误（ApiError 且 status === 500，含 MC_INVARIANT / IMPL_INVARIANT）记 ERROR（方案 §3.0.2：不变量被破坏必须留痕），带 label 与 code；
                    //   503（lockBusy / txBusy / txLost）不在这里重复记——它们在各自分支已有 warn / error
                    if (err instanceof ApiError && err.status === 500) logger.error(`[${tag}:${label}] ${err.code}: ${err.message}`);
                    if (active) {
                        let rbErr = null;
                        try { await run('ROLLBACK'); } catch (e) { rbErr = e; }
                        active = false;
                        if (rbErr) {
                            // C1f2 A3：ROLLBACK 自己没成功 ⇒ 本次写入的最终状态未知，无论原错误是不是 ApiError（含 500 MC_INVARIANT）一律对外报 txLost（不让「不变量被破坏」掩盖「结果未知」）；
                            //   原错误记 ERROR 日志（含原 code 与 message）并挂在新错误的 cause 上。不新增错误码。
                            const origDesc = `原错误 ${(err && err.code) || (err && err.name) || 'Error'}: ${err && err.message}`;
                            logger.warn(`[${tag}:${label}] ROLLBACK 失败: ${rbErr.message}`);
                            if (/no transaction is active/i.test(rbErr && rbErr.message)) {
                                logger.error(`[${tag}:${label}] ROLLBACK 报 no transaction is active：事务已被他模块的 ROLLBACK 滚掉（${codes.txLost}）；${origDesc}`);
                            } else {
                                logger.error(`[${tag}:${label}] ROLLBACK 失败，连接事务状态未知（${codes.txLost}）：${rbErr.message}；${origDesc}`);
                            }
                            const lost = new ApiError(503, codes.txLost, '结果未知：本次写入可能部分落库，请先 GET 核对当前集合再决定是否重放');
                            lost.cause = err;
                            err = lost;
                        }
                    }
                    throw err;
                }
            };
            // 持锁令牌（只有传了 als 才有）：released 在 finally 里置真——探针只认「令牌存在且未释放」，
            //   锁释放之后才执行的延迟回调即使还带着这份上下文，也不算持锁。
            //   phase：'precheck' = 预检执行期间，'body' = 其余（C1f2 A5）；inflight：探针统计的「本令牌上下文发出、回调尚未返回」的语句数（C1f2 A1，探针不装则恒为 0）。
            const token = als ? { label, seq: ++tokenSeq, released: false, phase: 'body', inflight: 0, onReleaseUnfinished: null } : null;
            // 重入标记（C1f2 A4，生产也启用，与 als 参数无关）：持锁期间放进本实例私有的 AsyncLocalStorage；released 在 finally 里置真，锁释放后的延迟回调不算持有。
            const hold = { label, released: false };
            try {
                return await heldAls.run(hold, async () => {
                    if (token) return await als.run({ ...(als.getStore() || {}), mcWriteLock: token }, inner);
                    return await inner();
                });
            } finally {
                // C1f2 A1：释放前若装了探针且本令牌上下文还有语句没返回，记一条 violation（语句可能在 COMMIT / ROLLBACK 之后才执行、逃出回滚）；探针没装 = inflight 恒 0，零行为变化
                if (token && token.inflight > 0 && typeof token.onReleaseUnfinished === 'function') {
                    try { token.onReleaseUnfinished(token); } catch (e) { logger.error(`[${tag}:${label}] 锁释放时仍有未完成语句：探针记录失败: ${e && e.message}`); }
                }
                if (token) token.released = true;
                hold.released = true;
                release();
            }
        };
    }

    // boundDb：本锁的 BEGIN / COMMIT / ROLLBACK 走的连接。使用方（impl-objects）须核对它与自己事务体语句用的连接是同一个，
    //   否则「事务边界与事务体不在同一连接」不再由构造保证（锁从工厂参数进来，连接不再同源）。
    return { scoped, runExpect, boundDb: db };   // 注意：只许以 `boundDb: db` 属性值出现（静态分析器 verify-model-impl-verify 对句柄的"值使用"白名单有这一条）
}

module.exports = { createWriteLock, runExpect, ApiError, SKIP_TXN, skipTxn, IMPL_CODES, MC_CODES };

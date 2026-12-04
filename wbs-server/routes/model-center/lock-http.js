'use strict';

/**
 * 模型写点入共用写锁后的 HTTP 小助手（#121 C1a2）。
 *
 * 路由把「锁内要回给客户端的 HTTP 响应」（404 / 403 / 409 / 400 / 成功体）从锁回调里 return 出来：
 *   · lockReply(status, body) 造一个回复对象；precheck 里想直接结束请求就 return skipTxn(lockReply(…))，fn 里 return lockReply(…)；
 *   · 锁返回之后路由调 sendLockReply(res, out, label)——`res.json` 一律在锁释放之后发，锁内不碰 res；out 不是回复对象会记 ERROR 并回 500 MC_NO_REPLY（不会让请求挂起）。
 * 锁抛出的 ApiError（503 MC_LOCK_BUSY / MC_TX_BUSY / MC_TX_LOST、500 MC_INVARIANT）由 respondApiError 映射成 HTTP：
 *   status 取 err.status，响应体沿用这些路由现有错误响应的形状 { error: <文案> }，再加 code（与 extra 里的附带字段）。
 *   非 ApiError 返回 false，由路由走它原有的 500 处理。
 */
const { ApiError } = require('./write-lock');

const REPLY = Symbol.for('sdh.mc.lockReply');

/** 造一个锁内回复：{ [REPLY]: true, status, body } */
function lockReply(status, body) {
    return { [REPLY]: true, status, body };
}

const isLockReply = (x) => !!x && typeof x === 'object' && x[REPLY] === true;

/**
 * 锁返回之后回应请求：out 必须是 lockReply，按它回应。
 * out 不是 lockReply（路由某个分支忘了 return lockReply(…)）时不能让请求挂起：记 ERROR（带 label）并回 500 { error, code: 'MC_NO_REPLY' }。两种情形都返回 true（已回应）。
 * label 只用于日志；logger 缺省 console。
 */
function sendLockReply(res, out, label, logger) {
    if (!isLockReply(out)) {
        const log = logger && typeof logger.error === 'function' ? logger : console;
        log.error(`[mc-write:${label || '?'}] 锁内没有给出响应（返回值不是 lockReply）：${out === undefined ? 'undefined' : typeof out}，已回 500 MC_NO_REPLY`);
        res.status(500).json({ error: '内部错误：锁内未给出响应', code: 'MC_NO_REPLY' });
        return true;
    }
    res.status(out.status).json(out.body);
    return true;
}

/** err 是 ApiError 就回应 { error: err.message, code: err.code, ...extra } 并返回 true；否则返回 false */
function respondApiError(res, err) {
    if (!(err instanceof ApiError)) return false;
    res.status(err.status).json({ error: err.message, code: err.code, ...(err.extra || {}) });
    return true;
}

module.exports = { lockReply, isLockReply, sendLockReply, respondApiError };

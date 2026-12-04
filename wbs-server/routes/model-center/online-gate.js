'use strict';
// #121 C3f-2a：上线判定共用函数。上线接口（publish.js）与模型页只读状态接口（model-page-state.js）都调它，页面不自己推算能否上线。
// 纯函数：不读库、不抛业务错误；入参是模型行、当前版本包行（可为 null）、该模型全部验收记录行。
// 不含的两件事：① 「已上线同版本短路」要读伴生表，留在 publish.js；② 权限、配置版本号对不对（CONFIG_REV_STALE）是请求相关的，也留在 publish.js。
const { evaluateAcceptance } = require('./acceptance');
const codec = require('./version-codec');

// 上线接口拒绝时的码与文案。package / beforePackage / acceptance / ackWarn 四条：publish.js 的抛错处引用这里，不另写一份。
// companion / layer 两条不同：上线接口里它们由更早一步的基础预检（publish.js 的 publishBasePrecheck）抛出，那里另有一份写在原地的同样文案（用户约束：除抽取外不动写接口，所以没改成引用这里）；
// 这里放的是第二份，为的是页面状态接口对同样的情形给出同样的码与文案。两份是否一致，由 verify-mc-publish-http.js 与 verify-mc-page-state-http.js 的对拍用例（伴生表、ADS 两种状态，文案写死）钉住。
const BLOCKS = Object.freeze({
    companion: Object.freeze({ code: 'COMPANION_MANAGED_BY_PARENT', error: '伴生表随主表上线和下线，不能单独操作' }),
    layer: Object.freeze({ code: 'LAYER_NOT_SUPPORTED', error: '该分层暂不支持上线和下线' }),
    package: Object.freeze({ code: 'PACKAGE_MISSING_OR_STALE', error: '请先保存当前配置为有效版本包，再上线' }),
    beforePackage: Object.freeze({ code: 'ACCEPTANCE_BEFORE_PACKAGE', error: '验收通过的是版本包建立前的记录，上线前请重新验收一次' }),
    acceptance: Object.freeze({ code: 'MC_ACCEPTANCE_REQUIRED' }),
    ackWarn: Object.freeze({ code: 'MC_ACK_WARN_REQUIRED', error: '验收通过但有提醒，请确认已阅读提醒后设置ack_warn=true' }),
});

/** 版本包是否可用于上线：是当前包、与模型当前配置一致、不是表外来源，且 accept_floor_record_id 是非负整数。损坏或不支持的包一律按无效处理。 */
function isOnlinePackageValid(model, pkg) {
    try { return codec.isPackageValid(model, pkg) && Number.isSafeInteger(pkg.accept_floor_record_id) && pkg.accept_floor_record_id >= 0; } catch (_) { return false; }
}

/**
 * @param {object} model   模型行（至少含 id, layer, config_rev, companion_of, current_package_id）
 * @param {object|null} pkg 当前版本包行（不含 scripts 正文也可；判定只用 id, model_id, origin, config_snapshot, normalizer_version, config_hash, accept_floor_record_id）
 * @param {Array} records  该模型的全部验收记录行（含已失效）
 * @returns {{ package_valid, acceptance, package_acceptance, can_online, need_ack, block_code, block_reason, block_extra, ack_error }}
 *   acceptance          全集判定对象（全部记录，与目录页显示同）
 *   package_acceptance  下限判定对象（只采信 id 大于版本包 accept_floor_record_id 的记录）；版本包无效或更早一步被拒时为 null
 *   can_online          门禁放行（含「放行但需要确认提醒」）；放行只看下限判定
 *   need_ack            放行且下限判定为提醒，上线要带 ack_warn=true
 *   block_*             不能上线时的码、文案、409 响应里随带的额外键；能上线时为 null
 *   ack_error           need_ack 时「没带确认」要抛的错 { code, error, extra }；否则为 null
 */
function evaluateOnlineGate(model, pkg, records) {
    const m = model || {}, recs = Array.isArray(records) ? records : [];
    const package_valid = isOnlinePackageValid(m, pkg);
    const full = evaluateAcceptance(m, recs);
    const result = (floor, block, extra, ack) => ({
        package_valid, acceptance: full, package_acceptance: floor, can_online: !block, need_ack: !block && !!ack,
        block_code: block ? block.code : null, block_reason: block ? block.error : null, block_extra: block ? extra : null, ack_error: !block && ack ? ack : null,
    });
    if (m.companion_of != null) return result(null, BLOCKS.companion, null, null);
    if (!['ODS', 'DWD', 'DIM'].includes(String(m.layer).toUpperCase())) return result(null, BLOCKS.layer, null, null);
    if (!package_valid) return result(null, BLOCKS.package, null, null);
    const floor = evaluateAcceptance(m, recs.filter(r => Number(r.id) > pkg.accept_floor_record_id));
    if (!floor.gatePass) {
        const beforePackage = full.gatePass;
        return result(floor, { code: beforePackage ? BLOCKS.beforePackage.code : BLOCKS.acceptance.code, error: beforePackage ? BLOCKS.beforePackage.error : full.reason }, { state: full.state, acceptance: full, package_acceptance: floor }, null);
    }
    const ack = floor.state === 'warn' ? { code: BLOCKS.ackWarn.code, error: BLOCKS.ackWarn.error, extra: { state: 'warn', ack_warn_required: true, acceptance: full, package_acceptance: floor } } : null;
    return result(floor, null, null, ack);
}

/**
 * 「已上线且就是当前版本」：与 publish.js 预检里的同版本短路（:28）同一个条件——主表是 ONLINE 且 online_rev 等于 config_rev，且全部未删除的伴生表都是 ONLINE 且 online_rev 等于主表 config_rev；
 * 在它之前版本包必须有效（packageValid，publish.js :26 的检查先于短路），伴生表与分层这两类更早被拒的情形（publishBasePrecheck）也不可能走到短路，所以这里同样判为否。
 * 纯函数，只给页面状态接口用；publish.js 的短路保持原样（不调这个函数）。children = 未删除的伴生表行（至少含 status、online_rev）。
 */
function isAlreadyOnline(model, packageValid, children) {
    const m = model || {};
    if (!packageValid || m.companion_of != null || !['ODS', 'DWD', 'DIM'].includes(String(m.layer).toUpperCase())) return false;
    return m.status === 'ONLINE' && m.online_rev === m.config_rev && (Array.isArray(children) ? children : []).every(c => c.status === 'ONLINE' && c.online_rev === m.config_rev);
}

module.exports = { evaluateOnlineGate, isOnlinePackageValid, isAlreadyOnline, BLOCKS };

'use strict';
const { hasControlChar } = require('./free-text');
// P1：沿旧PUT的比较口径，不以版本包规范化替代“同值忽略”。
const INFO_LABELS = Object.freeze({ table_comment: '表注释', tech_owner: '技术负责人', biz_owner: '业务负责人', model_type: '模型类型', category: '分类', impl_note: '实现说明', design_notes: '设计说明', domain: '业务域', grain_note: '粒度说明', pk_note: '主键说明', scope_note: '范围说明' });
const INFO_FIELDS = Object.freeze(Object.keys(INFO_LABELS));
function normForSummary(k, v) {
    if (k === 'config_mode') return v || 'standard';
    if (k === 'category') return v || 'general';
    if (k === 'model_type') return v || 'TABLE';
    return v === undefined || v === null || v === '' ? null : v;
}
function deepEqual(a, b) {
    if (a === b) return true;
    if (a === null || b === null) return a === b;
    if (typeof a !== 'object' || typeof b !== 'object') return false;
    if (Array.isArray(a) !== Array.isArray(b)) return false;
    if (Array.isArray(a)) return a.length === b.length && a.every((v, i) => deepEqual(v, b[i]));
    const ak = Object.keys(a).filter(k => a[k] !== undefined && a[k] !== ''), bk = Object.keys(b).filter(k => b[k] !== undefined && b[k] !== '');
    return ak.length === bk.length && ak.every(k => bk.includes(k) && deepEqual(a[k], b[k]));
}
function stripDimConfigBookkeeping(cfg) {
    if (!cfg || typeof cfg !== 'object') return cfg;
    let copy;
    try { copy = JSON.parse(JSON.stringify(cfg)); } catch (_) { return cfg; }
    if (copy.changeTracking && typeof copy.changeTracking === 'object') delete copy.changeTracking.companionModelId;
    if (copy.dwdConfig?.changeTracking && typeof copy.dwdConfig.changeTracking === 'object') delete copy.dwdConfig.changeTracking.companionModelId;
    return copy;
}
function hasDimConfigActualChange(a, b) {
    if (!a && !b) return false;
    if (!a || !b) return true;
    return !deepEqual(a, b);
}
// 本次请求要写的值：八个字段先按 normForSummary 归一，其余原样（prepareInfo 与预期旧值比对共用，不抄两份）
const NORMALIZED_ON_WRITE = Object.freeze(['impl_note', 'design_notes', 'domain', 'grain_note', 'pk_note', 'scope_note', 'category', 'model_type']);
function incomingInfoValue(key, raw) {
    return NORMALIZED_ON_WRITE.includes(key) ? normForSummary(key, raw) : raw;
}
function prepareInfo(model, patch) {
    const { ApiError } = require('./write-lock');
    const bad = field => new ApiError(400, 'MC_INFO_FIELD_INVALID', `字段 ${field} 不能在编辑信息中修改；产出配置请使用保存版本`);
    for (const k of ['table_name', 'layer', 'status', 'source_system', 'source_table', 'config_mode', 'update_cycle', 'ods_config']) {
        if (!Object.prototype.hasOwnProperty.call(patch, k)) continue;
        if (k === 'ods_config') {
            if (normForSummary(k, model[k]) === normForSummary(k, patch[k])) continue;
            let old = model[k], incoming = patch[k];
            try { if (typeof old === 'string' && old) old = JSON.parse(old); if (typeof incoming === 'string' && incoming) incoming = JSON.parse(incoming); } catch (_) { throw bad(k); }
            if (hasDimConfigActualChange(old, incoming)) throw bad(k);
        } else if (normForSummary(k, model[k]) !== normForSummary(k, patch[k])) throw bad(k);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'dim_config')) {
        const value = patch.dim_config;
        if (value !== null && (typeof value !== 'object' || Array.isArray(value))) throw bad('dim_config');
        let old = model.dim_config;
        try { if (typeof old === 'string') old = JSON.parse(old); } catch (_) { throw bad('dim_config'); }
        if (hasDimConfigActualChange(stripDimConfigBookkeeping(old), stripDimConfigBookkeeping(value))) throw bad('dim_config');
    }
    const values = {}, changed = [];
    for (const key of INFO_FIELDS) {
        let value = model[key];
        if (Object.prototype.hasOwnProperty.call(patch, key)) {
            if (patch[key] !== null && typeof patch[key] !== 'string') throw new ApiError(400, 'MC_INFO_FIELD_INVALID', `字段 ${key} 必须是文本或null`);
            const incoming = incomingInfoValue(key, patch[key]);
            if (normForSummary(key, incoming) !== normForSummary(key, value)) {
                // #241：表注释会进生成脚本的注释行，不许换行 / 控制字符；只拦「与库里现值不同」的新值（库里已有的旧值不能挡住改别的字段）。其它信息字段本来就允许多行。
                //   本判断在 prepareInfo 里，先于 staleInfoValues（预期旧值比对）：值不合法与预期旧值过期同时成立时返回 400，不返回 409（见 lifecycle.js infoModelPrecheck 的顺序）。
                if (key === 'table_comment' && hasControlChar(incoming)) throw new ApiError(400, 'MC_INFO_FIELD_INVALID', '表注释不能包含换行或控制字符');
                value = incoming; changed.push(key);
            }
        }
        values[key] = value == null ? null : value;
    }
    return { values, changed };
}
function infoSummary(before, after) {
    const fields = INFO_FIELDS.filter(k => normForSummary(k, before[k]) !== normForSummary(k, after[k]));
    return fields.length ? '修改: ' + fields.map(k => INFO_LABELS[k]).join(', ') : '修改模型信息';
}
const has = (obj, key) => Object.prototype.hasOwnProperty.call(obj, key);
// 只看请求本身：返回 null（合法或没带）或一段中文原因
function checkExpectedValues(patch) {
    if (!patch || typeof patch !== 'object' || patch.expected_values === undefined) return null;
    const ev = patch.expected_values;
    if (ev === null || typeof ev !== 'object' || Array.isArray(ev)) return 'expected_values 必须是对象';
    for (const k of Object.keys(ev)) {
        if (!INFO_FIELDS.includes(k)) return `expected_values 的键 ${k} 不是可编辑的信息字段`;
        if (!has(patch, k)) return `expected_values 的键 ${k} 必须同时出现在本次要修改的字段里`;
        const v = ev[k];
        if (v !== null && typeof v !== 'string') return `expected_values.${k} 必须是文本或null`;
    }
    return null;
}
// 预期旧值比对（锁内，库里读到的 model）：无冲突或没带 expected_values 返回 null，否则 { fields, current_values }
function staleInfoValues(model, patch) {
    if (!patch || typeof patch !== 'object' || patch.expected_values === undefined) return null;
    const ev = patch.expected_values, fields = [], current_values = {};
    for (const k of INFO_FIELDS) {
        if (!has(ev, k)) continue;
        const e = normForSummary(k, ev[k]), c = normForSummary(k, model[k]);
        const p = has(patch, k) ? normForSummary(k, incomingInfoValue(k, patch[k])) : c;
        if (e !== c && p !== c) { fields.push(k); current_values[k] = model[k] ?? null; }
    }
    return fields.length ? { fields, current_values } : null;
}
module.exports = { INFO_LABELS, INFO_FIELDS, normForSummary, deepEqual, stripDimConfigBookkeeping, hasDimConfigActualChange, incomingInfoValue, checkExpectedValues, staleInfoValues, prepareInfo, infoSummary };

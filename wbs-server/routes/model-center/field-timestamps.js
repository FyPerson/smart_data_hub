'use strict';
const { stableJson, dropEmptyStringKeys } = require('./version-codec');

// C1f2 B4：「字段是否变化」的比较与版本规范化（version-codec.js normalizeV1）同一口径——值为 '' 的键等同于没有这个键（旧 deepEqual 口径）。
//   否则「同一份配置只差一个 ''」会先在这里被盖上 modifiedAt，进而让配置哈希变化、误增版（方案 §3.3.3 无变化零写契约）。
const emptyAsMissing = (v) => (v === '' ? undefined : v);
const differs = (a, b) => emptyAsMissing(a) !== emptyAsMissing(b);

function fieldSignature(field, identityKey) {
    const copy = { ...field, [identityKey]: (field[identityKey] || '').toLowerCase() };
    delete copy.addedAt; delete copy.modifiedAt;
    return stableJson(dropEmptyStringKeys(copy));
}

// 旧 PUT 保留原三个谓词（比较口径按上面 C1f2 B4 归一 '' 与缺省）与就地行为；新保存另比较去时间戳后的完整字段，覆盖 exprConfig 等真实配置，并返回独立副本。
function stampFieldTimestamps(config, oldConfig, date, { inPlace = false, preserveProvidedTimestamps = false } = {}) {
    if (!config) return config;
    if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new TypeError('盖戳日期必须是 YYYY-MM-DD');
    const next = inPlace ? config : structuredClone(config);
    const previous = oldConfig || {};
    const groups = [
        ['selectedFields', 'targetField', (f, o) => differs(f.dataType, o.dataType) || differs(f.srcField, o.srcField) || differs(f.sourceAlias, o.sourceAlias)],
        ['derivedFields', 'name', (f, o) => differs(f.expression, o.expression) || differs(f.type || f.dataType, o.type || o.dataType)],   // 86 号 M-1：类型谓词同样按 '' 等同缺省
        ['fieldMappings', 'targetField', (f, o) => differs(f.dataType, o.dataType) || differs(f.srcField, o.srcField)]
    ];
    // 真实 DIM 的字段数组在 scdConfig 内（目录页生成器按此读取）。新保存要继承这层时间戳；旧 PUT 保留原来的根层范围。
    const scopes = [[next, previous]];
    if (!preserveProvidedTimestamps && next.scdConfig && typeof next.scdConfig === 'object') {
        scopes.push([next.scdConfig, previous.scdConfig || {}]);
    }
    for (const [scope, before] of scopes) for (const [name, identityKey, changed] of groups) {
        if (!Array.isArray(scope[name])) continue;
        const oldMap = new Map();
        for (const f of before[name] || []) { const key = (f[identityKey] || '').toLowerCase(); if (key) oldMap.set(key, f); }
        for (const field of scope[name]) {
            const key = (field[identityKey] || '').toLowerCase();
            if (!key) continue;
            const old = oldMap.get(key);
            if (!preserveProvidedTimestamps) { delete field.addedAt; delete field.modifiedAt; }
            if (!old) {
                if (!field.addedAt) field.addedAt = date;
            } else if (changed(field, old) || (!preserveProvidedTimestamps && fieldSignature(field, identityKey) !== fieldSignature(old, identityKey))) {
                field.modifiedAt = date;
                if (old.addedAt) field.addedAt = old.addedAt;
            } else {
                if (old.addedAt) field.addedAt = old.addedAt;
                if (old.modifiedAt) field.modifiedAt = old.modifiedAt;
            }
        }
    }
    return next;
}
module.exports = { stampFieldTimestamps };

'use strict';

// #121 C1c1：冻结记录七-1 的配置规范化 v1、完整性哈希与比较投影。纯函数，不读库。
const crypto = require('node:crypto');
const { normalizeForCompare } = require('./script-compare');
const CURRENT_NORMALIZER_VERSION = 1;
const sha256 = (s) => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const normEmpty = (v) => v === undefined || v === null || v === '' ? null : v;
const modeOf = (v) => normEmpty(v) || 'standard';
const parseConfig = (v) => typeof v === 'string' ? JSON.parse(v) : (v == null ? null : structuredClone(v));

function stableJson(value) {
    if (Array.isArray(value)) return '[' + value.map(v => stableJson(v === undefined ? null : v)).join(',') + ']';
    if (value && typeof value === 'object') {
        return '{' + Object.keys(value).sort().filter(k => value[k] !== undefined)
            .map(k => JSON.stringify(k) + ':' + stableJson(value[k])).join(',') + '}';
    }
    return JSON.stringify(value);
}

/**
 * 去掉对象里值为 '' 的键（递归；undefined 由 stableJson 去掉，null 保留）。数组保序、数组元素不删（元素是对象则递归清理其键）。
 * 口径与 info-fields.js 的 deepEqual（旧 PUT 的「是否真改了配置」比较）一致：对象里 ''、undefined 都等于「这个键没有」，null 不等于没有。
 * 方案 §3.3.3「缺省值按现有比较口径归一」：前端把可选项存成 ''（如 advancedSql: ''）与省略这个键，生成器都当缺省，版本比较也必须当同一份配置。
 * field-timestamps.js 的盖戳比较复用本函数，两处同源。
 */
function dropEmptyStringKeys(value) {
    if (Array.isArray(value)) return value.map(dropEmptyStringKeys);
    if (value && typeof value === 'object') {
        const out = {};
        for (const k of Object.keys(value)) if (value[k] !== '') out[k] = dropEmptyStringKeys(value[k]);
        return out;
    }
    return value;
}

function normalizeV1(model) {
    const dim = parseConfig(model.dim_config);
    if (dim && typeof dim === 'object') {
        if (dim.scdConfig) delete dim.scdConfig.version;
        if (dim.dwdConfig) delete dim.dwdConfig.version;
        if (dim.changeTracking) delete dim.changeTracking.companionModelId;
        if (dim.dwdConfig && dim.dwdConfig.changeTracking) delete dim.dwdConfig.changeTracking.companionModelId;
    }
    return JSON.parse(stableJson({
        layer: normEmpty(model.layer), table_name: normEmpty(model.table_name),
        source_system: normEmpty(model.source_system), source_table: normEmpty(model.source_table),
        update_cycle: normEmpty(model.update_cycle), config_mode: modeOf(model.config_mode),
        dim_config: dropEmptyStringKeys(dim), ods_config: parseConfig(model.ods_config)   // 只有 dim_config 归一空串键；ods_config 不动（C1f2 B4）
    }));
}

// 文件名按 Unicode 码点排序，明确避开 localeCompare 的区域 / 大小写差异。
function codePointCompare(a, b) {
    const aa = Array.from(a), bb = Array.from(b);
    for (let i = 0; i < Math.min(aa.length, bb.length); i++) {
        const d = aa[i].codePointAt(0) - bb[i].codePointAt(0);
        if (d) return d;
    }
    return aa.length - bb.length;
}

function projectionOf(origin, mode) {
    if (origin === 'save' || origin === 'backfill') return modeOf(mode) === 'custom' ? 'raw' : 'generated';
    if (origin === 'migration_generated' && modeOf(mode) !== 'custom') return 'generated';
    if (origin === 'migration_files' || origin === 'migration_legacy_files' || origin === 'legacy_task') return 'raw';
    if (origin === 'migration_empty' && modeOf(mode) === 'custom') return 'raw';
    throw new Error(`不支持的版本包来源 / 配置方式：${origin} / ${mode}`);
}

function scriptRecords(scripts) {
    if (!Array.isArray(scripts)) throw new TypeError('脚本集合必须是数组');
    const seen = new Set();
    return scripts.map(({ name, content }) => {
        if (typeof name !== 'string' || typeof content !== 'string' || seen.has(name)) throw new TypeError('脚本名称 / 正文非法或重名');
        seen.add(name);
        return { name, content, bytes: Buffer.byteLength(content, 'utf8'), sha256: sha256(content) };
    }).sort((a, b) => codePointCompare(a.name, b.name));
}

function collectionHash(configHash, scripts, projection) {
    const rows = scriptRecords(scripts).map(s => s.name + '\0' + sha256(projection === 'generated' ? normalizeForCompare(s.content) : s.content));
    return sha256(configHash + '\n' + rows.join('\n'));
}

function packageScripts(pkg) { return typeof pkg.scripts === 'string' ? JSON.parse(pkg.scripts) : pkg.scripts; }
function packageSnapshot(pkg) { return typeof pkg.config_snapshot === 'string' ? JSON.parse(pkg.config_snapshot) : pkg.config_snapshot; }

function createVersionCodec({ currentVersion = CURRENT_NORMALIZER_VERSION, normalizers = { 1: normalizeV1 } } = {}) {
    const registry = Object.freeze({ ...normalizers });
    if (typeof registry[currentVersion] !== 'function') throw new Error('缺少当前版本规范化实现');
    function configOf(model, version = currentVersion) {
        if (typeof registry[version] !== 'function') throw new Error(`不支持的规范化版本：${version}`);
        const snapshot = registry[version](model);
        if (!snapshot || typeof snapshot.config_mode !== 'string') throw new Error('配置快照必须含 config_mode');
        return { snapshot, hash: sha256(stableJson(snapshot)), version };
    }
    function isPackageValid(model, pkg) {
        if (!pkg || !model.current_package_id || Number(pkg.id) !== Number(model.current_package_id) || Number(pkg.model_id) !== Number(model.id)) return false;
        // 表外来源即使是当前包，也必须拒绝；不能因后面只使用新包投影而悄悄放行。
        projectionOf(pkg.origin, packageSnapshot(pkg).config_mode);
        if (pkg.origin === 'legacy_task' || pkg.origin === 'migration_legacy_files') return false;
        return configOf(model, pkg.normalizer_version).hash === pkg.config_hash;
    }
    function buildPackage(model, scripts, origin = 'save') {
        const c = configOf(model);
        const projection = projectionOf(origin, c.snapshot.config_mode);
        const records = scriptRecords(scripts);
        return { config_mode: c.snapshot.config_mode, config_snapshot: c.snapshot, config_hash: c.hash,
            normalizer_version: c.version, scripts: records, origin,
            package_hash: collectionHash(c.hash, records, projection) };
    }
    function unchanged(model, current, next) {
        if (!isPackageValid(model, current)) return false;
        // 当前包按自身版本确认有效；跨规范化版本比较时用新规则从旧快照重算，不能比较两个版本各自的 hash。
        const oldHash = configOf(packageSnapshot(current), next.normalizer_version).hash;
        const proj = projectionOf(next.origin, packageSnapshot(next).config_mode);
        return oldHash === next.config_hash && collectionHash(oldHash, packageScripts(current), proj) === next.package_hash;
    }
    return Object.freeze({ configOf, isPackageValid, buildPackage, unchanged, currentVersion });
}

module.exports = { ...createVersionCodec(), createVersionCodec, normalizeV1, stableJson, dropEmptyStringKeys, sha256,
    modeOf, parseConfig, normEmpty, scriptRecords, collectionHash, projectionOf, packageScripts, packageSnapshot, codePointCompare, CURRENT_NORMALIZER_VERSION };

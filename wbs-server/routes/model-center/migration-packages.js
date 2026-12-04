'use strict';
// #121 C2c1：只读脚本采集与M1–M5规划，所有DML由固定离线入口统一执行。
const fs = require('node:fs'), path = require('node:path');
const C = require('./version-codec');
const { createScriptGenerator } = require('./script-generator');
const { normalMode } = require('./migration-tasks');
const { evaluateAcceptance } = require('./acceptance');
const { MARKER } = require('./access-schema');
function relativePath(value) {
    if (typeof value !== 'string' || !value || /[\x00-\x1f]/.test(value) || path.isAbsolute(value) || /^[A-Za-z]:/.test(value)) throw new Error('非法相对脚本路径');
    const parts = value.replace(/\\/g, '/').split('/');
    if (parts.some(p => !p || p === '.' || p === '..')) throw new Error('非法相对脚本路径');
    return parts.join('/');
}
function contained(target, root) {
    const relative = path.relative(root, target);
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
const nativePath = value => path.toNamespacedPath(path.resolve(value));
function filesHash(scripts) {
    return C.sha256(C.scriptRecords(scripts).map(s => s.name + '\0' + s.sha256).join('\n'));
}
function readScriptFiles(scriptPath, roots) {
    if (scriptPath == null || scriptPath === '') return { root: null, dir: null, files_hash: null, scripts: [], original_missing: false, special_directory: false };
    const rel = relativePath(scriptPath), special = rel.split('/').some(p => /[. ]$/.test(p));
    let empty = null;
    for (const kind of ['uploads', 'archive']) {
        if (!roots[kind]) continue;
        const rootPath = nativePath(roots[kind]);
        let realRoot;
        try { realRoot = fs.realpathSync.native(rootPath); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; throw e; }
        const dirPath = path.join(rootPath, rel);
        let realDir;
        try { realDir = fs.realpathSync.native(dirPath); } catch (e) { if (e.code === 'ENOENT' || e.code === 'ENOTDIR') continue; throw e; }
        if (!contained(realDir, realRoot)) throw new Error('脚本目录真实路径位于指定根外');
        if (!fs.statSync(realDir).isDirectory()) throw new Error('脚本路径不是目录');
        const names = fs.readdirSync(realDir).filter(name => name.endsWith('.sql')).sort(C.codePointCompare);
        const scripts = [];
        for (const name of names) {
            const realFile = fs.realpathSync.native(path.join(realDir, name));
            if (!contained(realFile, realRoot) || !fs.statSync(realFile).isFile()) throw new Error('脚本文件真实路径无效或位于指定根外');
            const bytes = fs.readFileSync(realFile), content = bytes.toString('utf8');
            if (!Buffer.from(content, 'utf8').equals(bytes)) throw new Error('旧脚本不是可无损打包的UTF8文本');
            scripts.push({ name, content });
        }
        const found = { root: kind, dir: rel, files_hash: filesHash(scripts), scripts: C.scriptRecords(scripts), original_missing: false, special_directory: special };
        if (scripts.length) return found;
        if (!empty) empty = found;
    }
    return empty || { root: null, dir: null, files_hash: null, scripts: [], original_missing: true, special_directory: special };
}
function hasFailurePlaceholder(scripts) { return scripts.some(s => /1\s*=\s*0\s*--\s*(?:请配置|TODO)/.test(s.content)); }
function generatedEqual(left, right) { return C.collectionHash('', left, 'generated') === C.collectionHash('', right, 'generated'); }
function checkGenerationConfig(model) {
    const layer = String(model.layer || '').toUpperCase();
    if (layer === 'ODS') return; // 冻结七-2：接受原目录页的无字段ODS模板，不套用新保存的源字段限制。
    const config = C.parseConfig(model.dim_config);
    const part = layer === 'DIM' ? config?.scdConfig : layer === 'DWD' ? config?.dwdConfig : null;
    const fields = layer === 'DIM' ? [config?.scdConfig?.fieldMappings, config?.scdConfig?.derivedFields] : [config?.selectedFields, config?.derivedFields];
    if (!part || typeof part !== 'object' || Array.isArray(part) || fields.some(a => a != null && !Array.isArray(a)) || !fields.some(a => Array.isArray(a) && a.length)) throw new Error('标准配置不完整，无法生成');
}
function fileDifferences(left, right) {
    const old = new Map(C.scriptRecords(left).map(s => [s.name, s])), next = new Map(C.scriptRecords(right).map(s => [s.name, s]));
    return [...new Set([...old.keys(), ...next.keys()])].sort(C.codePointCompare).flatMap(name => {
        const a = old.get(name), b = next.get(name);
        if (a && b && generatedEqual([a], [b])) return [];
        return [{ name, kind: !a ? 'generated_only' : !b ? 'source_only' : 'changed', source_sha256: a ? a.sha256 : null, generated_sha256: b ? b.sha256 : null }];
    });
}
function planModelPackages(data, { roots, generator = createScriptGenerator(), now = new Date(), marker = MARKER } = {}) {
    const plans = [];
    for (const original of data.models) {
        if (Number(original.is_deleted) === 1 || (original.companion_of != null && original.companion_of !== '')) continue;
        const model = { ...original, config_mode: normalMode(original.config_mode) };
        const records = data.records.filter(r => Number(r.model_id) === Number(model.id));
        const floor = records.reduce((maximum, r) => Math.max(maximum, Number(r.id)), 0);
        const m5 = data.tasks.some(t => Number(t.linked_model_id) === Number(model.id) && t.status !== 'ARCHIVED');
        const pureBefore = evaluateAcceptance(original, records);
        const pureAfter = evaluateAcceptance(model, m5 ? records.map(r => ({ ...r, invalidated: 1 })) : records);
        const plan = { model_id: model.id, model, branch: null, m5, current: null, legacy: null, source: null, fallback: false, error: null,
            before_acceptance: pureBefore, after_acceptance: pureAfter, accept_floor_record_id: floor, expected_status: original.status };
        if (original.current_package_id != null) { plan.branch = 'SKIPPED'; plans.push(plan); continue; }
        let source;
        try { source = readScriptFiles(model.script_path, roots); plan.source = source; } catch (e) { plan.branch = 'M4'; plan.error = 'file_read_failed: ' + e.message; plans.push(plan); continue; }
        let generated = null, generationError = null;
        if (model.config_mode !== 'custom') {
            try {
                checkGenerationConfig(model);
                generated = generator.generateScripts(model, now);
                if (!generated || !Array.isArray(generated.scripts) || !generated.scripts.length || typeof generated.generator !== 'string') throw new Error('生成器输出形态不合法');
                C.scriptRecords(generated.scripts);
                if (hasFailurePlaceholder(generated.scripts)) throw new Error('generator_failure_placeholder');
            } catch (e) { generationError = e.message; generated = null; }
        }
        const reference = JSON.stringify({ root: source.root, dir: source.dir, files_hash: source.files_hash, marker });
        const pack = (scripts, origin, { match = null, generation = null, comment = null } = {}) => ({ ...C.buildPackage(model, scripts, origin),
            model_id: model.id, config_rev: origin === 'migration_legacy_files' ? null : model.config_rev,
            generator: generation, generator_match: match, table_comment: comment, origin_ref: reference, accept_floor_record_id: floor });
        try {
            if (source.scripts.length) {
                plan.branch = 'M1';
                if (model.config_mode === 'custom') plan.current = pack(source.scripts, 'migration_files');
                else if (!generated) { plan.current = pack(source.scripts, 'migration_files'); plan.fallback = true; plan.error = generationError; }
                else if (generatedEqual(source.scripts, generated.scripts)) plan.current = pack(source.scripts, 'migration_files', { match: 1, comment: model.table_comment ?? null });
                else {
                    plan.branch = 'M1-D26';
                    plan.legacy = pack(source.scripts, 'migration_legacy_files', { match: 0 });
                    plan.current = pack(generated.scripts, 'migration_generated', { generation: generated.generator, comment: model.table_comment ?? null });
                    plan.differences = fileDifferences(source.scripts, generated.scripts);
                }
            } else if (model.config_mode === 'custom') { plan.branch = 'M3'; plan.current = pack([], 'migration_empty'); }
            else if (generated) { plan.branch = 'M2'; plan.current = pack(generated.scripts, 'migration_generated', { generation: generated.generator, comment: model.table_comment ?? null }); }
            else { plan.branch = 'M4'; plan.error = generationError || 'generation_failed'; }
        } catch (e) { plan.branch = 'M4'; plan.current = null; plan.legacy = null; plan.error = 'package_failed: ' + e.message; }
        if (plan.current && original.status === 'CREATED') plan.expected_status = 'DEVELOPING';
        plans.push(plan);
    }
    return plans;
}
module.exports = { MARKER, relativePath, contained, nativePath, filesHash, readScriptFiles, hasFailurePlaceholder, generatedEqual, checkGenerationConfig, fileDifferences, planModelPackages };

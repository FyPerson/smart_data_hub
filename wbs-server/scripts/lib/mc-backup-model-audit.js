'use strict';
const { createHash } = require('node:crypto');
const { loadPage, EMPTY_SHELLS } = require('../verify-model-page-save-check');
const { normalMode } = require('../../routes/model-center/migration-tasks');
const { planProtection, covers } = require('../../routes/model-center/migration-inventory');
const { planModelPackages } = require('../../routes/model-center/migration-packages');
const { deriveCompanionTableName } = require('../../routes/model-center/register');

const object = x => x !== null && typeof x === 'object' && !Array.isArray(x);
const digest = x => createHash('sha256').update(String(x)).digest('hex');
function numericId(value) {
    if (value == null) return null;
    const id = Number(value);
    if (!['string', 'number'].includes(typeof value) || !Number.isSafeInteger(id)) throw new Error('记录标识不是安全整数，需人工核对归属');
    return id;
}
// 目标字段和来源别名可以定位条目。异常值可能装着 SQL/正文，以序号和指纹定位。
function identifier(value) {
    if (typeof value !== 'string') return null;
    return /^[\p{L}\p{N}_#$@\[\].-]{1,128}$/u.test(value) ? value : { sha256: digest(value) };
}
function itemSummary(item, index) {
    // 页面“取数过滤”等检查的正文会带原始 SQL；报告只摘固定诊断短语，不复制业务文本。
    const phrases = ['配置读不出来', '没有设置业务标识', '一个已选字段都没有', '主键约束是空的',
        '派生字段重名', '目标字段名为空', '不能以数字开头', '不符合命名规范', '保留字',
        '没有关联条件', '写了条件却没有表名', '还没有设置主表', '没有设置主键', '派生字段',
        '不在已选字段', '主键', '语句不完整', '无法得出', '伴生表名', '变更追踪',
        '别名', '重名', '表达式', '哈希排除', '取数过滤', '过滤条件', '字段命名', '来源与关联', '业务标识'];
    return { index, step: item.step, level: item.level, reason: phrases.find(k => item.text.includes(k)) || '详见该模型同版本的本项页面检查', text_sha256: digest(item.text) };
}
function shellMatches(model, cfg, fields, derived, errors) {
    const rule = EMPTY_SHELLS['fixture:real-' + model.layer.toLowerCase() + '-' + model.id];
    if (!rule || !object(cfg) || !Array.isArray(cfg.sourceTables) || cfg.sourceTables.length || fields.length || derived.length) return false;
    if (model.layer === 'DWD') {
        if (!Array.isArray(cfg.dwdConfig?.primaryKeys) || cfg.dwdConfig.primaryKeys.length) return false;
    } else if (!object(cfg.scdConfig) || cfg.scdConfig.businessKey || cfg.scdConfig.trackFields?.length) return false;
    const left = errors.slice();
    for (const label of rule.kws) {
        const index = left.findIndex(item => item.text.includes(label));
        if (index < 0) return false;
        left.splice(index, 1);
    }
    return !left.length;
}
function applyReferences(cfg) {
    const tables = Array.isArray(cfg?.sourceTables) ? cfg.sourceTables : [], adv = cfg?.advancedSql || {};
    const mode = adv.types || (adv.type && adv.type !== 'NONE' ? [adv.type] : []);
    if (!(Array.isArray(mode) || typeof mode === 'string') || !mode.includes('APPLY') || typeof adv.applyContent !== 'string') return [];
    const occupied = new Set(tables.filter(t => t?.isPrimary || t?.joinCondition)
        .map(t => String(t.alias || (t.isPrimary ? 'src' : '')).trim().toLowerCase()));
    const matches = [];
    for (const [index, t] of tables.entries()) {
        const a = typeof t?.alias === 'string' ? t.alias.trim() : '';
        if (!a || t.isPrimary || t.joinCondition || occupied.has(a.toLowerCase())) continue;
        const pattern = a.replace(/[.*+?^\x24{}()|[\]\\]/g, '\\$&');
        if (new RegExp('(^|[^A-Za-z0-9_])' + pattern + '(?![A-Za-z0-9_])', 'i').test(adv.applyContent))
            matches.push({ index, alias: identifier(a) });
    }
    return matches; // 与保存前检查相同的词边界候选；注释、字符串与内层别名需要人复核。
}
function modelAudit(page, model) {
    let cfg;
    try { cfg = model.dim_config == null ? null : JSON.parse(model.dim_config); }
    catch { return { id: model.id, layer: model.layer, read_error: 'dim_config_json_invalid' }; }
    const k = page.stepFields.kit;
    const fields = k.arrOf(cfg, model.layer, 'fields'), derived = k.arrOf(cfg, model.layer, 'derived');
    let check;
    try { check = page.stepSave.compute(model, cfg, null); }
    catch { return { id: model.id, layer: model.layer, read_error: 'page_compute_exception' }; }
    const errors = check.items.filter(i => i.level === 'err');
    const names = [];
    for (const [kind, entries, prop] of [['mapped', fields, 'targetField'], ['derived', derived, 'name']]) {
        for (const [index, entry] of entries.entries()) {
            const name = entry?.[prop];
            if (typeof name !== 'string' || !name) continue;
            const decoded = k.nameDecode(name), flags = [];
            if (/\p{Lu}/u.test(decoded)) flags.push('uppercase');
            if (/\p{Script=Han}/u.test(decoded)) flags.push('han');
            if (k.softTextOf(decoded).includes('SQL Server 的保留字')) flags.push('reserved');
            if (flags.length) names.push({ kind, index, name: identifier(name), flags, grade: k.nameGrade(name) || 'ok' });
        }
    }
    return {
        id: model.id, layer: model.layer, table_name: identifier(model.table_name), mode_at_source: identifier(model.config_mode),
        errors: errors.length, warnings: check.warns, passed: check.items.filter(i => i.level === 'ok').length,
        checks: Array.from(check.items, itemSummary), known_shell: shellMatches(model, cfg, fields, derived, errors),
        noncanonical_derived: Array.from(derived).flatMap((entry, index) => object(entry) && page.stepDerived.isCanonical(entry) ? [] : [{ index, name: identifier(entry?.name) }]),
        field_names: names, apply_alias_candidates: applyReferences(cfg)
    };
}
function maxima(rows, key) {
    let value = 0;
    for (const row of rows) value = Math.max(value, row[key]);
    return { value, model_ids: rows.filter(r => r[key] === value).map(r => r.model_id) };
}
async function recordStats(each, models) {
    const groups = new Map(models.map(m => [m.id, { model_id: m.id, records: 0, characters: 0, utf8_bytes: 0 }]));
    await each('SELECT model_id, detail_json FROM model_test_records ORDER BY model_id, id', row => {
        const id = numericId(row.model_id);
        if (!groups.has(id)) groups.set(id, { model_id: id, records: 0, characters: 0, utf8_bytes: 0 });
        const g = groups.get(id), body = row.detail_json ?? '';
        if (typeof body !== 'string') throw new Error('验收记录正文含非文本数据，无法按字符及 UTF-8 计算');
        g.records++;
        for (const _character of body) g.characters++; // Unicode 码点，包含嵌入的 NUL，不受 SQLite LENGTH(TEXT) 截断影响。
        g.utf8_bytes += Buffer.byteLength(body, 'utf8');
    });
    const rows = [...groups.values()].sort((a, b) => a.model_id - b.model_id);
    const active = new Set(models.filter(m => !Number(m.is_deleted)).map(m => m.id));
    const which = data => ({ max_records: maxima(data, 'records'), max_characters: maxima(data, 'characters'), max_utf8_bytes: maxima(data, 'utf8_bytes') });
    return { by_model: rows, page_state: which(rows.filter(r => active.has(r.model_id))), all_groups: which(rows) };
}
async function scan(all, layout, each, legacyFileCopies) {
    const columns = new Set((await all('PRAGMA table_info(data_models)')).map(c => c.name));
    const projection = ['ods_config', 'source_system', 'source_table', 'update_cycle', 'table_comment', 'current_package_id']
        .map(key => columns.has(key) ? key : 'NULL AS ' + key);
    const models = await all('SELECT id, table_name, layer, status, config_mode, dim_config, companion_of, config_rev, is_deleted, script_path,' + projection.join(',') + ' FROM data_models ORDER BY id');
    const tasks = await all("SELECT id, linked_model_id, status, file_path, (script_snapshot IS NOT NULL AND script_snapshot != '') AS has_snapshot FROM task_pool ORDER BY id");
    const attachments = await all('SELECT id, task_id, file_name FROM task_attachments ORDER BY id');
    const present = new Set((await all("SELECT name FROM sqlite_master WHERE type='table'")).map(r => r.name));
    const uploadOwners = present.has('users') ? await all('SELECT id,username,display_name FROM users ORDER BY id') : [];
    const protectedPaths = present.has('mc_protected_paths') ? await all('SELECT rel_path,kind FROM mc_protected_paths ORDER BY rel_path') : [];
    const findings = [], blockers = [], scanned = [], excluded = [], sameName = [];
    const page = loadPage({ inspectDerivedShape: true });
    for (const model of models) model.id = numericId(model.id);
    const byId = new Map(models.map(m => [m.id, m]));
    if (byId.size !== models.length) throw new Error('模型数字标识重复，需人工核对');
    for (const row of models) {
        const layer = String(row.layer).toUpperCase();
        const reason = Number(row.is_deleted) ? 'deleted' : row.companion_of != null && row.companion_of !== '' ? 'companion'
            : !['DWD', 'DIM'].includes(layer) ? 'other_layer' : normalMode(row.config_mode) !== 'standard' ? 'other_mode' : null;
        if (reason) excluded.push({ id: row.id, layer, reason });
        else {
            const info = modelAudit(page, { ...row, layer });
            scanned.push(info);
            if (info.read_error || (info.errors && !info.known_shell))
                blockers.push({ key: 'model:' + row.id + ':save_check', reason: info.read_error || 'unapproved_save_errors', model_id: row.id });
        }
        if (!Number(row.is_deleted) && (row.companion_of == null || row.companion_of === '') && layer === 'DWD') {
            const companion = deriveCompanionTableName(row);
            if (typeof companion === 'string' && companion.toLowerCase() === String(row.table_name).toLowerCase()) {
                sameName.push({ model_id: row.id, name: identifier(row.table_name), non_df: !String(row.table_name).endsWith('_df') });
                blockers.push({ key: 'model:' + row.id + ':same_companion', model_id: row.id });
            }
        }
    }
    if (!scanned.length) blockers.push({ key: 'no_standard_dwd_or_dim_models' });
    const byTask = new Map(), taskIds = new Set(tasks.map(t => numericId(t.id)));
    if (taskIds.size !== tasks.length) throw new Error('任务数字标识重复，需人工核对');
    for (const a of attachments) {
        const taskId = numericId(a.task_id);
        if (!taskIds.has(taskId)) blockers.push({ key: 'attachment:' + numericId(a.id) + ':task_missing', attachment_id: numericId(a.id), task_id: taskId });
        if (!byTask.has(taskId)) byTask.set(taskId, []);
        byTask.get(taskId).push(numericId(a.id));
    }
    const exceptions = [], adsInflight = [], legacyFiles = [];
    const inventory = planProtection({ models, tasks, attachments, protectedPaths, uploadOwners }, { uploads: layout.uploads });
    const records = await all('SELECT id,model_id,invalidated FROM model_test_records ORDER BY id');
    const adsEffects = new Map();
    function predictAds(model) {
        if (adsEffects.has(model.id)) return adsEffects.get(model.id);
        const effective = { ...model, status: model.status === 'REVIEWING' ? 'DEVELOPING' : model.status };
        const plan = planModelPackages({ models: [effective], tasks, records }, { roots: { uploads: layout.uploads, archive: layout.archive } })[0];
        // 已知主模型才可签。ADS 标准配置无旧脚本且生成器不支持会得到 M4；
        // 该分支留当前包为空，不会把任何模型置为 ONLINE。读取失败/已登记目录缺失须另作处置。
        if (!plan || (model.script_path && plan.source?.original_missing) ||
            (plan.branch === 'M4' && (!plan.source || /^(package_failed|file_read_failed):/.test(plan.error || '')))) return null;
        const effects = { model_status_before: model.status, model_status_after: plan.expected_status,
            package_branch: plan.branch, current_package_origin: plan.current?.origin ?? null,
            invalidate_record_ids: records.filter(r => numericId(r.model_id) === model.id && Number(r.invalidated) !== 1)
                .map(r => numericId(r.id)).sort((a, b) => a - b),
            retired_unarchived: true, creates_task_package: false, moves_files: false };
        adsEffects.set(model.id, effects);
        return effects;
    }
    for (const t of tasks) {
        t.id = numericId(t.id);
        t.linked_model_id = numericId(t.linked_model_id);
        const m = byId.get(t.linked_model_id), row = { task_id: t.id, model_id: t.linked_model_id, status: identifier(t.status),
            has_snapshot: !!t.has_snapshot, attachment_ids: byTask.get(t.id) || [] };
        const reason = t.linked_model_id == null ? 'unlinked' : !m ? 'model_missing' : Number(m.is_deleted) ? 'model_deleted' : null;
        if (reason) {
            const known = reason === 'model_deleted' && ((t.id === 92 && m.id === 72) || (t.id === 93 && m.id === 73))
                && t.status === 'ARCHIVED' && row.has_snapshot && !row.attachment_ids.length && !t.file_path;
            exceptions.push({ ...row, reason, matches_20261030: known });
            if (!known) findings.push({ key: 'task:' + t.id + ':' + reason, approval: 'retain_without_model_history', ...row });
        }
        if (String(m?.layer).toUpperCase() === 'ADS' && t.status !== 'ARCHIVED') {
            const recognized = ['OPEN', 'CLAIMED', 'ON_HOLD', 'TRANSFERRING', 'DONE'].includes(t.status)
                && ['CREATED', 'DEVELOPING', 'REVIEWING', 'ONLINE', 'OFFLINE'].includes(m.status)
                && !Number(m.is_deleted) && (m.companion_of == null || m.companion_of === '');
            const prediction = recognized ? predictAds(m) : null;
            const effects = prediction ? { ...prediction, task_status_after: t.status, retains_snapshot: row.has_snapshot } : null;
            const issue = { key: 'task:' + t.id + ':ads_inflight', ...row, effects };
            adsInflight.push(issue);
            if (effects) findings.push({ ...issue, approval: 'retire_ads_task_unarchived' });
            else blockers.push({ ...issue, reason: 'ads_migration_effects_unconfirmed' });
        }
        if (t.file_path != null && t.file_path !== '') {
            const legacy = { ...row, layer: m?.layer ?? null, file_path_sha256: digest(t.file_path), copies: legacyFileCopies(t.file_path) };
            legacyFiles.push(legacy);
            const issue = { key: 'task:' + t.id + ':legacy_file', ...legacy };
            if (legacy.copies.length && new Set(legacy.copies.map(f => f.sha256)).size === 1 && covers(inventory.entries, t.file_path)
                && !inventory.requiresDecision) findings.push({ ...issue, approval: 'retain_legacy_file_in_place' });
            else blockers.push({ ...issue, reason: !legacy.copies.length ? 'legacy_file_missing' : 'legacy_file_identity_or_protection_unresolved' });
        }
    }
    for (const x of inventory.unclassified) blockers.push({ key: 'uploads:' + x.kind + ':' + digest(x.rel_path), reason: x.kind });
    return { findings, blockers, models: { considered: models.length, scanned, excluded }, same_name_companions: sameName,
        page_state: await recordStats(each, models), tasks: { count: tasks.length, exceptions, ads_inflight: adsInflight, legacy_single_files: legacyFiles },
        uploads: { unclassified: inventory.unclassified.length, orphan_directories: inventory.orphans.length, special_directories: inventory.specialDirectories.length } };
}
module.exports = { scan };

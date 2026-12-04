'use strict';
// #121 C2b1：只读来源与旧任务轮次规划。无业务DML、无生成器副本、无服务启动副作用。
const C = require('./version-codec');
const TIME_COLUMNS = Object.freeze(['created_at', 'claimed_at', 'done_at', 'unclaim_at', 'reopen_at', 'review_time']);
const SOURCE_TABLES = Object.freeze({
    models: ['data_models', 'id'], records: ['model_test_records', 'id'], versions: ['model_versions', 'id'],
    histories: ['model_change_logs', 'id'], tasks: ['task_pool', 'id'], attachments: ['task_attachments', 'id'],
    operations: ['task_operation_logs', 'id'], transfers: ['task_transfers', 'id'],
    protectedPaths: ['mc_protected_paths', 'rel_path'], migrations: ['mc_migrations', 'name']
});
const nil = value => value == null || value === '' ? null : value;
const byId = (a, b) => Number(a.id) - Number(b.id);
const normalMode = mode => ['standard', 'custom', 'companion'].includes(mode) ? mode : 'standard';
async function readRetirementData(all) {
    const existing = new Set((await all("SELECT name FROM sqlite_master WHERE type = 'table'")).map(row => row.name));
    const data = { presentTables: [] };
    for (const [key, [table, order]] of Object.entries(SOURCE_TABLES)) {
        data[key] = existing.has(table) ? await all(`SELECT * FROM ${table} ORDER BY ${order}`) : [];
        if (existing.has(table)) data.presentTables.push(table);
    }
    // 只读目录归属所需公开列，绝不通过SELECT *读取用户密码等认证字段。
    data.uploadOwners = existing.has('users') ? await all('SELECT id, username, display_name FROM users ORDER BY id') : [];
    if (existing.has('users')) data.presentTables.push('users');
    return data;
}
function timeValue(value) {
    if (value == null || value === '') return null;
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value)) throw new Error('任务流转时间不符合冻结格式');
    const [y, mo, d, h, mi, s] = value.split(/[- :]/).map(Number), date = new Date(0);
    date.setUTCFullYear(y, mo - 1, d); date.setUTCHours(h, mi, s, 0);
    if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d || date.getUTCHours() !== h || date.getUTCMinutes() !== mi || date.getUTCSeconds() !== s) throw new Error('任务流转时间不是真实日期');
    return value;
}
function fingerprint(task, attachments, operations, transfers) {
    const times = Object.fromEntries(TIME_COLUMNS.map(name => [name, task[name] == null ? null : task[name]]));
    const fp = {
        status: task.status == null ? null : task.status, file_path: nil(task.file_path),
        attachments: attachments.slice().sort(byId).map(a => [a.id, a.file_name]),
        times,
        operations: operations.slice().sort(byId).map(o => [o.id, o.operation_type, o.created_at]),
        transfers: transfers.slice().sort(byId).map(t => [t.id, t.status, t.created_at, t.resolved_at == null ? null : t.resolved_at]),
        snapshot_sha256: nil(task.script_snapshot) == null ? null : C.sha256(task.script_snapshot)
    };
    return { round_fp: fp, round_fp_hash: C.sha256(C.stableJson(fp)) };
}
function roundFor(task, attachments, operations, transfers, histories) {
    let at;
    if (task.status === 'ARCHIVED') {
        const archived = operations.filter(o => o.operation_type === 'ARCHIVE').map(o => timeValue(o.created_at)).filter(Boolean).sort();
        at = timeValue(task.review_time) || archived.at(-1) || null;
    } else {
        const values = TIME_COLUMNS.map(name => task[name]).concat(operations.map(o => o.created_at), transfers.flatMap(t => [t.created_at, t.resolved_at]));
        at = values.map(timeValue).filter(Boolean).sort().at(-1) || null;
    }
    const base = `${task.id}@${at || 'unknown'}`, fp = fingerprint(task, attachments, operations, transfers);
    let maximum = 1, existing = null;
    for (const h of histories) {
        if (h.action !== 'LEGACY_TASK' || h.change_type !== 'legacy_task') continue;
        const after = typeof h.after_value === 'string' ? JSON.parse(h.after_value) : h.after_value;
        if (!after || Number(after.task_id) !== Number(task.id) || typeof after.round !== 'string') continue;
        if (after.round !== base && !after.round.startsWith(base + '#')) continue;
        if (after.round !== base && !/^#(?:[2-9]|[1-9]\d+)$/.test(after.round.slice(base.length))) throw new Error('已有旧任务轮次序号不符合冻结格式');
        const sequence = after.round === base ? 1 : Number(after.round.slice(base.length + 1));
        if (!Number.isSafeInteger(sequence) || sequence < 1 || (sequence === 1 && after.round !== base) || !/^[a-f0-9]{64}$/.test(after.round_fp_hash || '')) throw new Error('已有旧任务轮次不符合冻结身份 / 指纹格式');
        maximum = Math.max(maximum, sequence);
        if (after.round_fp_hash === fp.round_fp_hash) {
            if (existing) throw new Error('已有旧任务轮次指纹重复');
            existing = { history: h, after };
        }
    }
    const baseExists = histories.some(h => {
        if (h.action !== 'LEGACY_TASK' || h.change_type !== 'legacy_task') return false;
        const a = typeof h.after_value === 'string' ? JSON.parse(h.after_value) : h.after_value;
        return a && Number(a.task_id) === Number(task.id) && typeof a.round === 'string' && (a.round === base || a.round.startsWith(base + '#'));
    });
    return { ...fp, at, base, round: existing ? existing.after.round : baseExists ? `${base}#${maximum + 1}` : base, existing };
}
function snapshotPackage(task) {
    if (nil(task.script_snapshot) == null) return null;
    const snapshot = JSON.parse(task.script_snapshot);
    if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !snapshot.scripts || typeof snapshot.scripts !== 'object' || Array.isArray(snapshot.scripts)) throw new Error('旧任务脚本快照形态不合法');
    const scripts = Object.entries(snapshot.scripts).map(([name, content]) => ({ name: name === 'ddl' ? 'DDL.sql' : name, content }));
    // 快照只保存了dim_config与config_mode；其它产出字段未知，不从当前模型行补造。
    return C.buildPackage({ config_mode: normalMode(snapshot.config_mode), dim_config: snapshot.model_config == null ? null : snapshot.model_config }, scripts, 'legacy_task');
}
function planTasks(data) {
    const models = new Map(data.models.map(m => [Number(m.id), m]));
    const tasks = [], unlinked = [], warnings = [], inflightSnapshots = [], inflightModelIds = new Set();
    const orphanAttachments = data.attachments.filter(a => !data.tasks.some(t => Number(t.id) === Number(a.task_id)));
    if (orphanAttachments.length) throw new Error('存在任务已不存在的附件，不能归入冻结任务集合');
    for (const task of data.tasks) {
        const attachments = data.attachments.filter(a => Number(a.task_id) === Number(task.id)).sort(byId);
        const model = models.get(Number(task.linked_model_id));
        if (task.linked_model_id == null || !model || Number(model.is_deleted) === 1) {
            unlinked.push({ kind: 'task', id: task.id, branch: 'NO_MODEL', reason: task.linked_model_id == null ? 'unlinked' : !model ? 'model_missing' : 'model_deleted', attachment_ids: attachments.map(a => a.id), has_snapshot: nil(task.script_snapshot) != null });
            continue;
        }
        const operations = data.operations.filter(o => Number(o.task_id) === Number(task.id));
        const transfers = data.transfers.filter(t => Number(t.task_id) === Number(task.id));
        const histories = data.histories.filter(h => Number(h.model_id) === Number(model.id));
        const r = roundFor(task, attachments, operations, transfers, histories);
        if (!r.at) warnings.push({ kind: 'task', id: task.id, reason: 'round_time_unknown' });
        const archived = task.status === 'ARCHIVED';
        if (!archived) inflightModelIds.add(Number(model.id));
        // 方案§5第3条（Q40，用户2026-11-18裁定）：已归档任务被重开时不清快照，所以在途任务可能带着上一轮的快照。
        // 这类任务只写历史、不建包，快照留任务表不动，任务号单列进迁移清单；不解析快照正文，不为上一轮补历史或包。
        if (!archived && nil(task.script_snapshot) != null) inflightSnapshots.push({ kind: 'task', id: task.id, branch: 'INFLIGHT_SNAPSHOT', reason: 'inflight_snapshot_retained', reason_text: '在途带旧快照', model_id: model.id, snapshot_sha256: C.sha256(task.script_snapshot) });
        const pkg = archived ? snapshotPackage(task) : null;
        const floor = data.records.filter(rec => Number(rec.model_id) === Number(model.id)).reduce((maximum, rec) => Math.max(maximum, Number(rec.id)), 0);
        const after = {
            task_id: task.id, round: r.round, round_fp: r.round_fp, round_fp_hash: r.round_fp_hash,
            status: task.status, category: task.category == null ? null : task.category, title: task.title == null ? null : task.title,
            owner: task.owner == null ? null : task.owner, reviewer_name: task.reviewer_name == null ? null : task.reviewer_name,
            review_note: task.review_note == null ? null : task.review_note, review_checklist: task.review_checklist == null ? null : task.review_checklist,
            attachments: attachments.map(a => ({ id: a.id, attachment_type: a.attachment_type, original_name: a.original_name, file_name: a.file_name })),
            retired_unarchived: !archived
        };
        const packages = data.versions.filter(v => Number(v.model_id) === Number(model.id) && v.origin === 'legacy_task' && v.origin_ref === r.round);
        if (r.existing) {
            if (packages.length !== (pkg ? 1 : 0) || (pkg && (packages[0].config_hash !== pkg.config_hash || packages[0].package_hash !== pkg.package_hash || r.existing.after.package_id !== packages[0].id))) throw new Error('已有旧任务历史与版本包不完整或不一致');
        } else if (packages.length) throw new Error('发现无对应历史的旧任务版本包');
        tasks.push({ task_id: task.id, model_id: model.id, model_name: model.table_name, action: 'LEGACY_TASK', change_type: 'legacy_task',
            created_at: r.at, operator_id: archived ? task.reviewer_id ?? null : task.owner_id ?? null,
            operator_name: archived ? task.reviewer_name ?? null : task.owner ?? null,
            after, package: pkg ? { ...pkg, config_rev: null, origin_ref: r.round, generator: null, generator_match: null, table_comment: null, accept_floor_record_id: floor } : null,
            existing_history_id: r.existing ? r.existing.history.id : null });
    }
    return { tasks, unlinked, warnings, inflightSnapshots, inflightModelIds: [...inflightModelIds].sort((a, b) => a - b) };
}
module.exports = { TIME_COLUMNS, SOURCE_TABLES, normalMode, timeValue, readRetirementData, fingerprint, roundFor, snapshotPackage, planTasks };

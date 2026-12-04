'use strict';
// #121 C2c2：输入必须是执行后SELECT重读的行；不接收“拟写入的目标态”冒充after。
const C = require('./version-codec');
const P = require('./migration-packages');
const { normalMode } = require('./migration-tasks');
const { covers } = require('./migration-inventory');
const { evaluateAcceptance } = require('./acceptance');
const { deriveCompanionTableName } = require('./register');
const requireTrue = (value, label) => { if (!value) throw Object.assign(new Error('迁移对拍失败：' + label), { code: 'MC_MIGRATION_RECONCILE' }); };
const same = (a, b) => C.stableJson(a) === C.stableJson(b);
const ids = values => [...new Set(values.map(Number))].sort((a, b) => a - b);
function setEqual(actual, expected, label) { requireTrue(same(ids(actual), ids(expected)), label); }
function payload(row) { return typeof row.after_value === 'string' ? JSON.parse(row.after_value) : row.after_value; }
function scripts(row) { return typeof row.scripts === 'string' ? JSON.parse(row.scripts) : row.scripts; }
// 轮次由源任务及同一任务的附件、操作、转交决定。这里不调用迁移规划器，
// 以便规划和 INSERT 使用同一个错误值时，也能按迁移前的事实发现差异。
function sourceTaskRound(task, before, attachments) {
    const related = rows => rows.filter(r => Number(r.task_id) === Number(task.id)).sort((a, b) => a.id - b.id);
    const operations = related(before.operations);
    const transfers = related(before.transfers);
    const times = {};
    for (const key of ['created_at', 'claimed_at', 'done_at', 'unclaim_at', 'reopen_at', 'review_time']) times[key] = task[key] ?? null;
    const lastTime = values => values.filter(Boolean).sort().at(-1) ?? null;
    const archived = task.status === 'ARCHIVED';
    const at = archived
        ? task.review_time || lastTime(operations.filter(o => o.operation_type === 'ARCHIVE').map(o => o.created_at))
        : lastTime([...Object.values(times), ...operations.map(o => o.created_at), ...transfers.flatMap(t => [t.created_at, t.resolved_at])]);
    const fingerprint = {
        times, status: task.status ?? null, file_path: task.file_path || null,
        snapshot_sha256: task.script_snapshot ? C.sha256(task.script_snapshot) : null,
        attachments: attachments.map(a => [a.id, a.file_name]),
        operations: operations.map(o => [o.id, o.operation_type, o.created_at]),
        transfers: transfers.map(t => [t.id, t.status, t.created_at, t.resolved_at ?? null])
    };
    const hash = C.sha256(C.stableJson(fingerprint));
    const base = task.id + '@' + (at ?? 'unknown');
    const prior = before.histories.filter(h => Number(h.model_id) === Number(task.linked_model_id) && h.action === 'LEGACY_TASK' && h.change_type === 'legacy_task')
        .map(row => ({ row, value: payload(row) })).filter(({ value }) => Number(value?.task_id) === Number(task.id) && typeof value.round === 'string' &&
            (value.round === base || value.round?.startsWith(base + '#')));
    const matches = prior.filter(({ value }) => value.round_fp_hash === hash);
    requireTrue(matches.length <= 1, '已有旧任务轮次指纹唯一');
    const previous = matches[0];
    let round = base;
    if (previous) round = previous.value.round;
    else if (prior.length) {
        const last = prior.reduce((max, { value }) => value.round === base ? max : Math.max(max, Number(value.round.slice(base.length + 1))), 1);
        round = base + '#' + (last + 1);
    }
    return { at, round, fingerprint, hash, previous };
}
function verifyPackage(row) {
    const snapshot = typeof row.config_snapshot === 'string' ? JSON.parse(row.config_snapshot) : row.config_snapshot;
    requireTrue(snapshot && snapshot.config_mode === row.config_mode, '包配置方式');
    requireTrue(C.configOf(snapshot, row.normalizer_version).hash === row.config_hash, '包配置哈希');
    requireTrue(C.sha256(typeof row.config_snapshot === 'string' ? row.config_snapshot : C.stableJson(snapshot)) === row.config_hash, '落库配置原文哈希');
    const content = scripts(row), expected = C.scriptRecords(content);
    requireTrue(same(content, expected), '包脚本字节/sha256/排序');
    requireTrue(C.collectionHash(row.config_hash, content, C.projectionOf(row.origin, row.config_mode)) === row.package_hash, '包集合哈希');
}
function verifyRetirement({ before, after, taskPlan, packagePlans, inventory, companionPlan = { updates: [] }, roots, generator, now }) {
    const results = [];
    const checked = (label, fn) => { fn(); results.push({ name: label, ok: true }); };
    const beforeVersionIds = new Set(before.versions.map(v => Number(v.id))), beforeHistoryIds = new Set(before.histories.map(h => Number(h.id)));
    const newVersions = after.versions.filter(v => !beforeVersionIds.has(Number(v.id)));
    const newHistories = after.histories.filter(h => !beforeHistoryIds.has(Number(h.id)));
    const modelById = new Map(after.models.map(m => [Number(m.id), m]));
    const currentTasks = [];
    // 任务归哪一类（写历史 / §5第4条例外）由对拍自己判定：按迁移前的任务行与迁移后重读的模型行，不取规划对象的分类（codex 93-A）。
    // 模型有效性取迁移后的行：迁移自己软删的孤立伴生也算已删，与规划所用的口径一致。
    const hasSnapshot = t => t.script_snapshot != null && t.script_snapshot !== '';
    const onLiveModel = t => { if (t.linked_model_id == null) return false; const m = modelById.get(Number(t.linked_model_id)); return !!m && Number(m.is_deleted) !== 1; };
    const linkedTasks = before.tasks.filter(onLiveModel);
    const inflight = new Set(linkedTasks.filter(t => t.status !== 'ARCHIVED').map(t => Number(t.linked_model_id)));
    const attachmentsOf = task => before.attachments.filter(a => Number(a.task_id) === Number(task.id)).sort((a, b) => a.id - b.id);
    checked('unchanged_legacy_data_and_model_fields', () => {
        for (const key of ['tasks', 'attachments', 'operations', 'transfers']) requireTrue(same(before[key], after[key]), '任务四表不改动：' + key);
        for (const key of ['versions', 'histories']) for (const row of before[key]) requireTrue(same(row, after[key].find(r => Number(r.id) === Number(row.id))), '既有包/历史只追加：' + key);
        requireTrue(after.models.length === before.models.length, '不擅自新建/删除模型行');
        setEqual(after.models.map(m => m.id), before.models.map(m => m.id), '模型ID集合');
        requireTrue(after.records.length === before.records.length, '验收记录不增删');
        for (const row of before.records) {
            const actual = after.records.find(r => Number(r.id) === Number(row.id)); requireTrue(actual, '验收记录存在');
            const invalidated = inflight.has(Number(row.model_id));
            for (const key of Object.keys(row)) if (key !== 'invalidated' || !invalidated) requireTrue(same(row[key], actual[key]), '验收记录其它字段不改');
            if (invalidated) requireTrue(Number(actual.invalidated) === 1, '在途模型全部旧验收真实失效');
        }
        for (const row of before.models) {
            const actual = modelById.get(Number(row.id)), plan = packagePlans.find(p => Number(p.model_id) === Number(row.id));
            const update = companionPlan.updates.find(p => Number(p.model_id) === Number(row.id));
            const allowed = new Set(['config_mode', 'status', 'current_package_id', ...Object.keys(update?.changes || {})]);
            for (const key of Object.keys(row)) if (!allowed.has(key)) requireTrue(same(row[key], actual[key]), '模型其它字段不改：' + key);
            const expectedStatus = row.status === 'REVIEWING' || (row.status === 'CREATED' && plan?.current) ? 'DEVELOPING' : row.status;
            requireTrue(actual.status === expectedStatus, '模型迁移状态');
            if (!plan?.current) requireTrue((actual.current_package_id ?? null) === (row.current_package_id ?? null), '无建包的模型指针保持');
        }
    });
    checked('task_history_keys', () => {
        const exceptionIds = taskPlan.unlinked.map(t => t.id);
        const expectedExceptions = before.tasks.filter(t => !onLiveModel(t)).map(t => t.id);
        requireTrue(exceptionIds.length === expectedExceptions.length &&
            same(ids(exceptionIds), ids(expectedExceptions)), '任务ID集合：例外任务集合与模型有效性一致');
        const warnings = [];
        for (const task of linkedTasks) {
            const attachments = attachmentsOf(task);
            const expected = sourceTaskRound(task, before, attachments);
            if (expected.at === null) warnings.push({ kind: 'task', id: task.id, reason: 'round_time_unknown' });
            const onModel = after.histories.filter(h => Number(h.model_id) === Number(task.linked_model_id) &&
                h.action === 'LEGACY_TASK' && h.change_type === 'legacy_task' && Number(payload(h)?.task_id) === Number(task.id));
            requireTrue(onModel.length > 0, '旧任务历史归属模型');
            const rows = onModel.filter(h => payload(h).round === expected.round);
            requireTrue(rows.length === 1, '旧任务轮次身份');
            const row = rows[0], value = payload(row);
            requireTrue(same(value.round_fp, expected.fingerprint) && value.round_fp_hash === expected.hash, '轮次指纹落库');
            requireTrue(row.created_at === expected.at, '旧任务归档时间');
            const archived = task.status === 'ARCHIVED';
            if (expected.previous) {
                // 已有同指纹轮次必须复用原行；备注、原文件名等非指纹资料以当时的历史为准。
                requireTrue(row.id === expected.previous.row.id, '已有旧任务轮次复用原行');
            } else {
                requireTrue(!beforeHistoryIds.has(Number(row.id)), '新轮次须写新历史');
                requireTrue(row.model_name === modelById.get(Number(task.linked_model_id)).table_name, '旧任务历史模型名称');
                requireTrue(row.operator_id === (archived ? task.reviewer_id : task.owner_id) &&
                    row.operator_name === (archived ? task.reviewer_name : task.owner), '旧任务操作人');
                for (const key of ['status', 'category', 'title', 'owner', 'reviewer_name', 'review_note', 'review_checklist'])
                    requireTrue(value[key] === (task[key] ?? null), '旧任务历史字段');
                requireTrue(value.retired_unarchived === !archived, '旧任务历史字段');
            }
            currentTasks.push({ task, row, value, attachments, previous: expected.previous });
        }
        requireTrue(same(taskPlan.warnings, warnings), '旧任务轮次时间告警');
        requireTrue(newHistories.filter(h => h.change_type === 'legacy_task').length === currentTasks.filter(t => !t.previous).length, '旧任务新增历史数');
    });
    checked('task_id_set', () => {
        const historical = currentTasks.map(t => t.value.task_id), exceptions = taskPlan.unlinked.map(t => t.id);
        setEqual(historical.concat(exceptions), before.tasks.map(t => t.id), '任务ID集合');
        requireTrue(!ids(historical).some(id => ids(exceptions).includes(id)), '任务历史与例外不相交');
        // counts.task_histories / legacy_task_packages 来源于规划列表；将它作为报告输出核对。
        const reported = taskPlan.tasks.map(t => [Number(t.task_id), Number(t.model_id), t.existing_history_id, !!t.package]);
        const expected = currentTasks.map(t => [Number(t.task.id), Number(t.task.linked_model_id), t.previous?.row.id ?? null, t.task.status === 'ARCHIVED' && hasSnapshot(t.task)]);
        requireTrue(same(reported, expected), '任务报告历史与包归属');
        requireTrue(same(taskPlan.inflightModelIds, ids([...inflight])), '任务报告在途模型集合');
    });
    checked('attachment_id_set', () => {
        for (const item of currentTasks) {
            const listed = item.value.attachments;
            requireTrue(Array.isArray(listed) && same(listed.map(a => a.id), item.attachments.map(a => a.id)), '逐任务附件ID集合');
            for (const [index, a] of item.attachments.entries()) {
                const entry = listed[index];
                requireTrue(entry.file_name === a.file_name, '附件实际文件名');
                if (!item.previous) requireTrue(entry.attachment_type === a.attachment_type && entry.original_name === a.original_name, '附件类型与原文件名');
            }
        }
        for (const entry of taskPlan.unlinked) {
            const task = before.tasks.find(t => Number(t.id) === Number(entry.id));
            const reason = task.linked_model_id == null ? 'unlinked' : modelById.has(Number(task.linked_model_id)) ? 'model_deleted' : 'model_missing';
            requireTrue(entry.kind === 'task' && entry.branch === 'NO_MODEL' && entry.reason === reason, '例外任务原因');
            requireTrue(same(entry.attachment_ids, attachmentsOf(task).map(a => a.id)), '例外任务附件ID集合');
            requireTrue(entry.has_snapshot === hasSnapshot(task), '有脚本快照任务集合');
        }
        const actualIds = currentTasks.flatMap(t => t.value.attachments.map(a => a.id)).concat(taskPlan.unlinked.flatMap(t => t.attachment_ids));
        requireTrue(same(actualIds.slice().sort((a, b) => a - b), before.attachments.map(a => a.id).sort((a, b) => a - b)), '附件ID集合');
    });
    checked('snapshot_task_set_and_bytes', () => {
        const packaged = [], retained = [];
        for (const item of currentTasks) {
            const task = item.task;
            const needsPackage = task.status === 'ARCHIVED' && hasSnapshot(task);
            const candidates = after.versions.filter(v => Number(v.model_id) === Number(task.linked_model_id) && v.origin === 'legacy_task' && v.origin_ref === item.value.round);
            requireTrue(candidates.length === (needsPackage ? 1 : 0), '旧任务快照包数量');
            if (needsPackage) {
                const row = candidates[0]; verifyPackage(row);
                requireTrue(row.config_rev == null && item.value.package_id === row.id, '旧任务包身份/历史引用');
                // 正文直接与原始快照比较，不拿待写入对象的sha声明当证据。
                const raw = JSON.parse(task.script_snapshot), original = Object.entries(raw.scripts).map(([name, content]) => ({ name: name === 'ddl' ? 'DDL.sql' : name, content }));
                requireTrue(same(C.scriptRecords(original), scripts(row)), '旧快照脚本原文字节');
                const config = C.configOf({ config_mode: normalMode(raw.config_mode), dim_config: raw.model_config ?? null }, row.normalizer_version);
                requireTrue(row.config_hash === config.hash, '旧快照配置哈希');
                requireTrue(beforeVersionIds.has(Number(row.id)) === !!item.previous, '旧任务轮次复用对应版本包');
                packaged.push(task.id);
            } else requireTrue(item.value.package_id == null, '无快照或在途不引用旧包');
            // §5第3条（Q40，用户2026-11-18裁定）：在途任务带上一轮快照时只写历史、不建包，快照留任务表不动。
            if (task.status !== 'ARCHIVED' && hasSnapshot(task)) {
                // “快照留任务表逐字节不变”由上面 unchanged_legacy_data_and_model_fields 的任务四表整表相等保证，这里不重复核。
                requireTrue(item.value.retired_unarchived === true, '在途带旧快照任务按未归档写历史');
                retained.push(task.id);
            }
        }
        const exceptions = taskPlan.unlinked.filter(t => t.has_snapshot).map(t => t.id);
        // §5第9条按字面核“全部有快照任务”：三项两两不相交，并集等于全集；不为任何一类静默缩小集合。
        // 哪些任务写历史、哪些是例外，已在 task_id_set 里按模型有效性独立核过；这里的第一、三项只在写了历史的任务里按迁移前的任务行取，
        // 第二项的 has_snapshot 标记若与任务行不符，并集就不等于全集。规划对象里的标记与清单只是被核对的一方。
        const source = before.tasks.filter(hasSnapshot).map(t => t.id);
        requireTrue(!ids(packaged).some(id => ids(exceptions).includes(id)), '快照包与快照例外不相交');
        requireTrue(!ids(retained).some(id => ids(packaged).includes(id) || ids(exceptions).includes(id)), '在途旧快照与快照包/快照例外不相交');
        requireTrue(same((taskPlan.inflightSnapshots || []).map(t => t.id), retained), '在途带旧快照清单');
        for (const listed of taskPlan.inflightSnapshots || []) {
            const task = before.tasks.find(t => Number(t.id) === Number(listed.id));
            requireTrue(task && listed.kind === 'task' && listed.branch === 'INFLIGHT_SNAPSHOT' && listed.reason === 'inflight_snapshot_retained' &&
                listed.snapshot_sha256 === C.sha256(task.script_snapshot) && Number(listed.model_id) === Number(task.linked_model_id), '在途带旧快照清单的指纹与所挂模型');
        }
        setEqual(packaged.concat(exceptions, retained), source, '有脚本快照任务集合');
    });
    checked('reviewing_zero_and_no_revision_bump', () => {
        requireTrue(after.models.every(m => m.status !== 'REVIEWING'), 'REVIEWING剩余0');
        for (const model of before.models) {
            const actual = modelById.get(Number(model.id));
            requireTrue(actual && actual.config_rev === model.config_rev, '模型版本不增');
            requireTrue(actual.config_mode === normalMode(model.config_mode), 'config_mode归一');
        }
    });
    checked('protected_source_coverage_and_count', () => {
        requireTrue(inventory.unclassified.length === 0, '保护清单没有未裁定分类');
        requireTrue(after.protectedPaths.length === inventory.entries.length, '保护清单落库条数');
        for (const row of inventory.entries) requireTrue(after.protectedPaths.some(p => p.rel_path === row.rel_path && p.kind === row.kind && p.source === row.source), '保护条目真实落库');
        for (const model of before.models) if (model.script_path) requireTrue(covers(after.protectedPaths, model.script_path), '全部模型script_path覆盖');
        for (const task of before.tasks) if (task.file_path) requireTrue(covers(after.protectedPaths, task.file_path), '全部任务file_path覆盖');
        for (const att of before.attachments) if (att.file_name) requireTrue(covers(after.protectedPaths, att.file_name), '全部任务附件覆盖');
        for (const rel of inventory.orphans) requireTrue(covers(after.protectedPaths, rel), '旧无记录目录真实保护');
    });
    checked('migration_marker_count', () => {
        const rows = after.migrations.filter(m => m.name === P.MARKER);
        requireTrue(rows.length === 1, '迁移标记恰一条');
        const detail = typeof rows[0].detail === 'string' ? JSON.parse(rows[0].detail) : rows[0].detail;
        requireTrue(detail && detail.protected_count === after.protectedPaths.length, '标记protected_count真实落库');
    });
    checked('historical_packages_never_current_or_online', () => {
        const historical = new Set(after.versions.filter(v => v.origin === 'legacy_task' || v.origin === 'migration_legacy_files').map(v => Number(v.id)));
        for (const model of after.models) requireTrue(!historical.has(Number(model.current_package_id)) && !historical.has(Number(model.online_package_id)), '只读历史包不能成为模型指针');
    });
    checked('package_count_and_acceptance_floor', () => {
        const newTaskPackages = currentTasks.filter(t => !t.previous && t.task.status === 'ARCHIVED' && hasSnapshot(t.task));
        const expected = newTaskPackages.length + packagePlans.filter(p => p.current).length + packagePlans.filter(p => p.legacy).length;
        requireTrue(newVersions.length === expected, '实际新增包数');
        for (const version of newVersions) {
            verifyPackage(version);
            const floor = before.records.filter(r => Number(r.model_id) === Number(version.model_id)).reduce((maximum, r) => Math.max(maximum, Number(r.id)), 0);
            requireTrue(version.accept_floor_record_id === floor, '全部迁移包验收下限');
        }
    });
    checked('current_packages_states_and_acceptance', () => {
        for (const plan of packagePlans) {
            const actual = modelById.get(Number(plan.model_id)); requireTrue(actual, '建包目标模型存在');
            if (plan.branch === 'SKIPPED') { requireTrue(actual.current_package_id === before.models.find(m => Number(m.id) === Number(plan.model_id)).current_package_id, '已有当前包不改'); continue; }
            if (plan.current) {
                const current = newVersions.find(v => Number(v.id) === Number(actual.current_package_id));
                requireTrue(current && Number(current.model_id) === Number(actual.id), '实际当前包指针归属');
                requireTrue(current.origin === plan.current.origin && current.config_hash === plan.current.config_hash && current.package_hash === plan.current.package_hash, '当前包内容与来源');
                const original = before.models.find(m => Number(m.id) === Number(plan.model_id));
                const metadata = ['generator', 'generator_match', 'table_comment', 'normalizer_version', 'origin_ref'];
                requireTrue(current.config_rev === original.config_rev && metadata.every(key => same(current[key], plan.current[key])), '当前包迁移元数据');
                requireTrue(same(scripts(current), plan.current.scripts), '当前包原文与冻结产出');
                requireTrue(actual.status === plan.expected_status, 'CREATED建包后状态');
                requireTrue(C.isPackageValid(actual, current), '迁移当前包真实有效');
            } else requireTrue(actual.current_package_id == null, 'M4不建包');
            const records = after.records.filter(r => Number(r.model_id) === Number(actual.id));
            const ev = evaluateAcceptance(actual, records);
            if (plan.m5) requireTrue(records.every(r => Number(r.invalidated) === 1) && ev.gatePass === false, 'M5全部验收失效');
            else requireTrue(same(ev, plan.before_acceptance), '非M5纯验收判定不变');
        }
    });
    const mismatched = [], fallback = [];
    checked('independent_m1_d26_set_and_fallback', () => {
        for (const plan of packagePlans) {
            if (plan.branch === 'SKIPPED' || plan.model.config_mode === 'custom') continue;
            let source;
            try { source = P.readScriptFiles(plan.model.script_path, roots); } catch (_) { continue; }
            if (!source.scripts.length) continue;
            let generated;
            try { P.checkGenerationConfig(plan.model); generated = generator.generateScripts(plan.model, now); if (!generated.scripts.length || P.hasFailurePlaceholder(generated.scripts)) throw new Error('fallback'); } catch (_) { generated = null; }
            const current = after.versions.find(v => Number(v.id) === Number(modelById.get(Number(plan.model_id)).current_package_id));
            requireTrue(current, 'M1真实当前包存在');
            if (!generated) {
                fallback.push(plan.model_id);
                requireTrue(current.origin === 'migration_files' && current.generator_match == null && same(scripts(current), source.scripts), '生成失败/占位原样回落');
            } else if (!P.generatedEqual(source.scripts, generated.scripts)) {
                mismatched.push(plan.model_id);
                const rows = newVersions.filter(v => Number(v.model_id) === Number(plan.model_id) && v.origin === 'migration_legacy_files');
                requireTrue(rows.length === 1 && rows[0].config_rev == null && rows[0].generator_match === 0 && same(scripts(rows[0]), source.scripts), 'D26恰一原样包且逐字节一致');
                requireTrue(current.origin === 'migration_generated' && same(scripts(current), C.scriptRecords(generated.scripts)), 'D26当前包独立重生成一致');
            } else requireTrue(current.origin === 'migration_files' && current.generator_match === 1 && same(scripts(current), source.scripts), 'M1一致时原样包');
        }
        const actual = newVersions.filter(v => v.origin === 'migration_legacy_files');
        requireTrue(actual.length === ids(actual.map(v => v.model_id)).length, '每个D26只有一原样包');
        setEqual(actual.map(v => v.model_id), mismatched, '独立重算不一致集合=新建原样包集合');
        setEqual(packagePlans.filter(p => p.fallback).map(p => p.model_id), fallback, '生成失败/占位回落报告集合');
    });
    checked('companion_repairs_and_online_preservation', () => {
        for (const child of after.models) if (child.companion_of != null && Number(child.is_deleted) !== 1) {
            const parent = modelById.get(Number(child.companion_of)); requireTrue(parent && Number(parent.is_deleted) !== 1, '迁移后没有活跃孤立伴生');
        }
        for (const update of companionPlan.updates) {
            const actual = modelById.get(Number(update.model_id));
            for (const [key, value] of Object.entries(update.changes)) requireTrue(actual[key] === value, '伴生历史修正真实落库');
            for (const key of ['online_rev', 'online_package_id', 'online_at', 'online_by']) requireTrue((actual[key] ?? null) === (update.before[key] ?? null), '伴生上线信息不重置');
        }
        for (const original of before.models) if (original.status === 'ONLINE') requireTrue((modelById.get(Number(original.id)).online_rev ?? null) === (original.online_rev ?? null), '存量ONLINE版本不推定');
        for (const child of after.models) if (Number(child.is_deleted) === 1 && child.delete_reason === '主表被删除') {
            const parent = modelById.get(Number(child.companion_of)); if (!parent) continue;
            const name = deriveCompanionTableName(parent);
            requireTrue(name && String(name).toLowerCase() === String(child.table_name).toLowerCase(), '不再需要的已删伴生不能被保留');
        }
    });
    checked('migration_model_histories', () => {
        const expected = new Set(packagePlans.filter(p => p.current).map(p => Number(p.model_id)));
        for (const update of companionPlan.updates) expected.add(Number(update.model_id));
        for (const model of before.models) {
            if (normalMode(model.config_mode) !== model.config_mode || model.status === 'REVIEWING' ||
                (model.status === 'ONLINE' && model.current_package_id == null && Number(model.is_deleted) !== 1 && (model.companion_of == null || model.companion_of === ''))) expected.add(Number(model.id));
        }
        const logs = newHistories.filter(h => h.change_type === 'migration');
        requireTrue(logs.length === expected.size, '模型迁移历史数量');
        setEqual(logs.map(h => h.model_id), [...expected], '模型迁移历史集合');
        for (const h of logs) {
            const value = payload(h), actual = modelById.get(Number(h.model_id));
            const original = before.models.find(m => Number(m.id) === Number(h.model_id));
            requireTrue(h.action === 'STATUS_CHANGE' && value && same(value.model, actual), '迁移历史记录真实模型行');
            requireTrue(same(typeof h.before_value === 'string' ? JSON.parse(h.before_value) : h.before_value, original), '迁移历史前值');
            const plan = packagePlans.find(p => Number(p.model_id) === Number(h.model_id));
            if (plan?.current) requireTrue(value.package_id === actual.current_package_id, '迁移历史当前包引用');
            if (plan?.legacy) {
                const legacy = newVersions.filter(v => Number(v.model_id) === Number(h.model_id) && v.origin === 'migration_legacy_files');
                requireTrue(legacy.length === 1 && value.legacy_package_id === legacy[0].id && value.branch === 'M1-D26', '迁移历史D26双包引用');
            } else requireTrue(value.legacy_package_id == null, '迁移历史不虚构原样包');
        }
    });
    return { checks: results, mismatched_model_ids: ids(mismatched), fallback_model_ids: ids(fallback), source_task_ids: ids(before.tasks.map(t => t.id)), source_attachment_ids: ids(before.attachments.map(a => a.id)) };
}
module.exports = { requireTrue, setEqual, verifyPackage, verifyRetirement };

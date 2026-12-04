'use strict';
const assert = require('node:assert/strict'), crypto = require('node:crypto');
const sqlite3 = require('sqlite3');
const fx = require('./_test-fixture');
const T = require('../routes/model-center/migration-tasks');
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; console.log('PASS ' + name); } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
const sha = s => crypto.createHash('sha256').update(s, 'utf8').digest('hex');
const AT = '2026-01-01 10:00:00', LATER = '2026-01-02 11:00:00';
let snapshot;
function snapshotSource() { return JSON.stringify({ scripts: { ddl: '\uFEFF-- 旧快照\r\nSELECT 1', 'load.sql': 'SELECT 2\n' }, config_mode: 'standard', model_config: { dwdConfig: { fields: [{ name: 'old_snapshot_field' }] } } }); }
const task = patch => ({ id: 10, linked_model_id: 1, status: 'ARCHIVED', title: '合成任务', owner: '合成领取人', owner_id: 5, category: 'DWD_DEV', reviewer_id: 6, reviewer_name: '合成验收人', review_time: AT, created_at: AT, script_snapshot: snapshot, ...patch });
function source(patch = {}) {
    return { models: [{ id: 1, table_name: 'dwd_synthetic_df', dim_config: '{"current":"different"}', is_deleted: 0, script_path: 'current-directory' }],
        tasks: [task()], attachments: [], operations: [], transfers: [], records: [{ id: 17, model_id: 1 }, { id: 29, model_id: 1 }, { id: 90, model_id: 2 }], versions: [], histories: [], ...patch };
}
// 只构造下一轮规划输入，不代表真实落库；实际CLI持久化由C2b2验证。
function withSyntheticHistory(data, plan = T.planTasks(data)) {
    const next = structuredClone(data);
    for (const item of plan.tasks) {
        if (item.existing_history_id) continue;
        const id = 300 + next.versions.length;
        if (item.package) next.versions.push({ ...item.package, id, model_id: item.model_id });
        next.histories.push({ id: 500 + next.histories.length, model_id: item.model_id, action: 'LEGACY_TASK', change_type: 'legacy_task', after_value: JSON.stringify({ ...item.after, package_id: item.package ? id : null }) });
    }
    return next;
}
async function checks() {
    await check('archive: 历史元信息/附件/轮次与验收人来自任务，floor取本模型最大id', () => {
        const d = source({ attachments: [{ id: 8, task_id: 10, attachment_type: 'sql_script', file_name: 'person/task/file.sql', original_name: '合成附件.sql' }] });
        const before = JSON.stringify(d), p = T.planTasks(d), h = p.tasks[0];
        assert.equal(h.action, 'LEGACY_TASK'); assert.equal(h.change_type, 'legacy_task'); assert.equal(h.model_id, 1);
        assert.equal(h.created_at, AT); assert.equal(h.operator_id, 6); assert.equal(h.operator_name, '合成验收人');
        assert.equal(h.after.round, '10@' + AT); assert.equal(h.after.retired_unarchived, false);
        assert.deepEqual(h.after.attachments, [{ id: 8, attachment_type: 'sql_script', original_name: '合成附件.sql', file_name: 'person/task/file.sql' }]);
        assert.equal(h.package.accept_floor_record_id, 29); assert.equal(h.package.config_rev, null); assert.equal(h.package.origin_ref, h.after.round);
        assert.deepEqual(p.inflightModelIds, []); assert.deepEqual(p.inflightSnapshots, []); assert.equal(JSON.stringify(d), before);
    });
    await check('snapshot: 原文/字节/sha保持，DDL特殊键只读映射，旧配置不补当前模型字段', () => {
        const p = T.planTasks(source()).tasks[0].package;
        assert.equal(p.origin, 'legacy_task'); assert.equal(p.generator, null); assert.equal(p.table_comment, null); assert.equal(p.generator_match, null);
        assert.deepEqual(p.scripts.map(s => s.name), ['DDL.sql', 'load.sql']);
        const ddl = p.scripts[0]; assert.equal(ddl.content, '\uFEFF-- 旧快照\r\nSELECT 1'); assert.equal(ddl.sha256, sha(ddl.content)); assert.equal(ddl.bytes, Buffer.byteLength(ddl.content));
        assert.deepEqual(p.config_snapshot, { config_mode: 'standard', dim_config: { dwdConfig: { fields: [{ name: 'old_snapshot_field' }] } }, layer: null, ods_config: null, source_system: null, source_table: null, table_name: null, update_cycle: null });
        assert.equal(p.config_hash, sha(JSON.stringify(p.config_snapshot)));
    });
    await check('snapshot: 缺model_config可读，非标准mode按P3归一，空脚本快照仍建旧包', () => {
        const d = source({ tasks: [task({ script_snapshot: JSON.stringify({ scripts: {}, config_mode: 'config' }) })] });
        const p = T.planTasks(d).tasks[0].package;
        assert.equal(p.config_mode, 'standard'); assert.equal(p.config_snapshot.dim_config, null); assert.deepEqual(p.scripts, []);
    });
    await check('snapshot: 无快照只建历史，历史包永不规划任何模型指针', () => {
        const p = T.planTasks(source({ tasks: [task({ script_snapshot: null })] }));
        assert.equal(p.tasks.length, 1); assert.equal(p.tasks[0].package, null);
        assert(!Object.hasOwn(p.tasks[0], 'current_package_id')); assert(!Object.hasOwn(p.tasks[0], 'online_package_id'));
    });
    await check('round: review_time为空取最新ARCHIVE日志，忽略非ARCHIVE日志', () => {
        const p = T.planTasks(source({ tasks: [task({ review_time: null })], operations: [{ id: 1, task_id: 10, operation_type: 'ARCHIVE', created_at: AT }, { id: 2, task_id: 10, operation_type: 'ARCHIVE', created_at: LATER }, { id: 3, task_id: 10, operation_type: 'NOTE', created_at: '2026-01-03 00:00:00' }] }));
        assert.equal(p.tasks[0].created_at, LATER); assert.equal(p.tasks[0].after.round, '10@' + LATER);
    });
    await check('round: 两处缺归档时间用unknown且告警，不伪造created_at', () => {
        const p = T.planTasks(source({ tasks: [task({ review_time: '' })] }));
        assert.equal(p.tasks[0].created_at, null); assert.equal(p.tasks[0].after.round, '10@unknown');
        assert.deepEqual(p.warnings, [{ kind: 'task', id: 10, reason: 'round_time_unknown' }]);
    });
    await check('inflight: 最大时间覆盖全部任务时间/操作/流转，快照保留但不建旧包', () => {
        const d = source({ tasks: [task({ status: 'DONE', review_time: AT, claimed_at: '2026-01-02 01:00:00', done_at: '2026-01-03 01:00:00', unclaim_at: '2026-01-04 01:00:00', reopen_at: '2026-01-05 01:00:00' })],
            operations: [{ id: 1, task_id: 10, operation_type: 'REOPEN', created_at: '2026-01-06 01:00:00' }], transfers: [{ id: 1, task_id: 10, status: 'ACCEPTED', created_at: '2026-01-07 01:00:00', resolved_at: '2026-01-08 01:00:00' }] });
        const p = T.planTasks(d), h = p.tasks[0]; assert.equal(h.after.round, '10@2026-01-08 01:00:00'); assert.equal(h.package, null); assert.equal(h.after.retired_unarchived, true);
        assert.equal(h.operator_id, 5); assert.equal(h.operator_name, '合成领取人'); assert.deepEqual(p.inflightModelIds, [1]); assert.equal(d.tasks[0].script_snapshot, snapshot);
        // 方案§5第3条（Q40）：带快照的在途任务单列进清单，指纹是快照原文的sha256，与历史里的轮次指纹一致。
        assert.deepEqual(p.inflightSnapshots, [{ kind: 'task', id: 10, branch: 'INFLIGHT_SNAPSHOT', reason: 'inflight_snapshot_retained', reason_text: '在途带旧快照', model_id: 1, snapshot_sha256: sha(snapshot) }]);
        assert.equal(h.after.round_fp.snapshot_sha256, sha(snapshot)); assert.deepEqual(p.unlinked, []);
    });
    await check('inflight snapshot list: 只收“挂在未删除模型上、未归档、快照非空”的任务；坏快照正文不解析也照列，其余形态都不进清单', () => {
        const listed = d => T.planTasks(d).inflightSnapshots.map(t => t.id);
        assert.deepEqual(listed(source({ tasks: [task({ status: 'DONE', script_snapshot: '{broken' })] })), [10]);
        for (const value of [null, '']) assert.deepEqual(listed(source({ tasks: [task({ status: 'DONE', script_snapshot: value })] })), [], JSON.stringify(value));
        assert.deepEqual(listed(source()), []);
        for (const [link, models] of [[null, []], [1, [{ id: 1, is_deleted: 1 }]], [9, []]]) {
            const p = T.planTasks(source({ tasks: [task({ status: 'DONE', linked_model_id: link })], models }));
            assert.deepEqual(p.inflightSnapshots, []); assert.deepEqual(p.unlinked.map(t => [t.id, t.has_snapshot]), [[10, true]]); assert.deepEqual(p.tasks, []);
        }
        const mixed = T.planTasks(source({ tasks: [task({ id: 12, status: 'CLAIMED' }), task({ id: 10 }), task({ id: 11, status: 'DONE' })].sort((a, b) => a.id - b.id) }));
        assert.deepEqual(mixed.inflightSnapshots.map(t => t.id), [11, 12]); assert.deepEqual(mixed.tasks.filter(t => t.package).map(t => t.task_id), [10]);
    });
    for (const [label, link, models, reason] of [['unlinked', null, [], 'unlinked'], ['deleted', 1, [{ id: 1, is_deleted: 1 }], 'model_deleted'], ['missing', 9, [], 'model_missing']]) await check('NO_MODEL: ' + label + '任务/附件/快照只入例外，不解析坏快照', () => {
        const d = source({ tasks: [task({ linked_model_id: link, script_snapshot: label === 'deleted' ? snapshot : '{broken' })], models, attachments: [{ id: 9, task_id: 10, file_name: 'person/task/file.sql' }] });
        const p = T.planTasks(d); assert.deepEqual(p.tasks, []); assert.deepEqual(p.unlinked, [{ kind: 'task', id: 10, branch: 'NO_MODEL', reason, attachment_ids: [9], has_snapshot: true }]);
    });
    await check('fingerprint: 数组按记录id保序且同秒记录不去重，task时间原值单列', () => {
        const d = source({ operations: [{ id: 2, task_id: 10, operation_type: 'ARCHIVE', created_at: AT }, { id: 1, task_id: 10, operation_type: 'ARCHIVE', created_at: AT }],
            transfers: [{ id: 3, task_id: 10, status: 'PENDING', created_at: AT, resolved_at: null }, { id: 1, task_id: 10, status: 'PENDING', created_at: AT, resolved_at: null }], attachments: [{ id: 7, task_id: 10, file_name: 'a' }, { id: 2, task_id: 10, file_name: 'b' }] });
        const fp = T.planTasks(d).tasks[0].after.round_fp;
        assert.deepEqual(fp.operations, [[1, 'ARCHIVE', AT], [2, 'ARCHIVE', AT]]); assert.deepEqual(fp.transfers, [[1, 'PENDING', AT, null], [3, 'PENDING', AT, null]]); assert.deepEqual(fp.attachments, [[2, 'b'], [7, 'a']]);
        assert.deepEqual(fp.times, { created_at: AT, claimed_at: null, done_at: null, unclaim_at: null, reopen_at: null, review_time: AT }); assert.equal(fp.snapshot_sha256, sha(snapshot)); assert.equal(fp.file_path, null);
    });
    await check('idempotency: 同一基础时间新流转→#2，重跑新增0，旧轮次包均保留', () => {
        const original = source(), old = withSyntheticHistory(original);
        const second = structuredClone(old); second.operations.push({ id: 1, task_id: 10, operation_type: 'ARCHIVE', created_at: AT });
        const p2 = T.planTasks(second); assert.equal(p2.tasks[0].after.round, '10@' + AT + '#2'); assert.equal(p2.tasks[0].existing_history_id, null);
        const saved = withSyntheticHistory(second, p2), p3 = T.planTasks(saved); assert.equal(p3.tasks[0].after.round, p2.tasks[0].after.round); assert.notEqual(p3.tasks[0].existing_history_id, null); assert.equal(saved.versions.length, 2);
    });
    await check('idempotency: 与全部旧轮次比，不仅最新；只换模型script_path不增轮次', () => {
        const first = withSyntheticHistory(source()), changed = structuredClone(first); changed.operations.push({ id: 1, task_id: 10, operation_type: 'ARCHIVE', created_at: AT });
        const both = withSyntheticHistory(changed); both.operations = []; both.models[0].script_path = 'other-directory'; both.models[0].dim_config = '{"current":"changed-again"}';
        const p = T.planTasks(both); assert.equal(p.tasks[0].after.round, '10@' + AT); assert.equal(p.tasks[0].existing_history_id, first.histories[0].id);
    });
    await check('idempotency: 第二次归档时间不同有独立身份，原历史和包不覆盖', () => {
        const d = withSyntheticHistory(source()); d.tasks[0].review_time = LATER;
        const p = T.planTasks(d); assert.equal(p.tasks[0].after.round, '10@' + LATER); assert.equal(p.tasks[0].existing_history_id, null); assert.equal(d.histories.length, 1); assert.equal(d.versions.length, 1);
    });
    await check('idempotency: 孤包/缺包/哈希不符均拒绝，不能假装已迁移', () => {
        const d = withSyntheticHistory(source());
        const missing = structuredClone(d); missing.versions = []; assert.throws(() => T.planTasks(missing), /不完整或不一致/);
        const orphan = structuredClone(d); orphan.histories = []; assert.throws(() => T.planTasks(orphan), /无对应历史/);
        const damaged = structuredClone(d); damaged.versions[0].package_hash = 'bad'; assert.throws(() => T.planTasks(damaged), /不完整或不一致/);
        for (const suffix of ['#02', '#2.0', '#1']) {
            const malformed = structuredClone(d), a = JSON.parse(malformed.histories[0].after_value);
            a.round += suffix; malformed.histories[0].after_value = JSON.stringify(a); malformed.versions[0].origin_ref = a.round;
            assert.throws(() => T.planTasks(malformed), /轮次/);
        }
    });
    await check('snapshot: 坏JSON/非文本脚本/DDL冲突主动拒绝，不静默丢正文', () => {
        for (const value of ['{broken', JSON.stringify({ scripts: { ddl: 123 } }), JSON.stringify({ scripts: { ddl: 'a', 'DDL.sql': 'b' } })]) assert.throws(() => T.planTasks(source({ tasks: [task({ script_snapshot: value })] })));
    });
    await check('source: 无任务表当空结果，固定表白名单读，数据库错误不吞', async () => {
        const db = new sqlite3.Database(':memory:');
        const run = sql => new Promise((resolve, reject) => db.run(sql, e => e ? reject(e) : resolve()));
        const all = sql => new Promise((resolve, reject) => db.all(sql, (e, rows) => e ? reject(e) : resolve(rows)));
        try {
            await run('CREATE TABLE data_models (id INTEGER PRIMARY KEY, table_name TEXT)');
            await run("INSERT INTO data_models VALUES (1, 'synthetic')");
            const d = await T.readRetirementData(all); assert.equal(d.models.length, 1); assert.deepEqual(d.tasks, []); assert.deepEqual(T.planTasks(d).tasks, []);
            await assert.rejects(T.readRetirementData(sql => sql.includes('sqlite_master') ? Promise.resolve([{ name: 'task_pool' }]) : Promise.reject(new Error('fixture SQLITE_BUSY'))), /SQLITE_BUSY/);
        } finally { await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve())); }
    });
    await check('time: 严格日期格式及真实闰日，不能接受月内溢出', () => {
        assert.equal(T.timeValue('2024-02-29 23:59:59'), '2024-02-29 23:59:59');
        for (const value of ['2026-02-30 10:00:00', '2026-02-29 00:00:00', '2026-04-31 00:00:00', '2026-01-01T00:00:00', '2026-01-01 24:00:00']) assert.throws(() => T.timeValue(value));
    });
    await check('source: 孤立附件是未冻结数据形态，明确报错等待裁定', () => assert.throws(() => T.planTasks(source({ tasks: [], attachments: [{ id: 1, task_id: 10 }] })), /任务已不存在的附件/));
}
async function main() {
    await fx.ready();
    snapshot = snapshotSource();
    try { await checks(); } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-migration-tasks PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) { /* 原错误优先 */ } process.exitCode = 1; });

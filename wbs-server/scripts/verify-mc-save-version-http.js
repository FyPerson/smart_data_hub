'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const fx = require('./_test-fixture');
const testEnv = require('./lib/test-env');
const { openUnitDb, input } = require('./lib/mc-save-test-core');
const C = require('../routes/model-center/version-codec');
const { MODEL_FIELDS } = require('../routes/model-center/save-snapshots');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');
const { FILE_SUFFIXES } = require('../routes/model-center/script-generator');
const { MAX_SOURCE_COLUMNS } = require('../routes/model-center/prepare-output');
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; console.log(`PASS ${name}`); } catch (e) { fail++; console.error(`FAIL ${name}: ${e.stack || e}`); } }
async function unit(name, fn) { await check(name, async () => { const u = await openUnitDb(); try { await fn(u); } finally { await u.close(); } }); }
function dimConfig() { const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/model-script-gen/real-dim-50.json'), 'utf8')).cases[0].config; c.scdConfig.scdType = 'SCD1'; return { configType: 'DIM', scdConfig: c.scdConfig, sourceTables: c.sourceTables, advancedSql: c.advancedSql || {} }; }
function dwdConfig() { const c = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures/model-script-gen/real-dwd-52.json'), 'utf8')).cases[0].config; c.dwdConfig.updateStrategy = 'FULL_OVERWRITE'; c.dwdConfig.changeTracking = { ...c.dwdConfig.changeTracking, enabled: false }; return { configType: 'DWD', dwdConfig: c.dwdConfig, selectedFields: c.selectedFields, derivedFields: c.derivedFields, sourceTables: c.sourceTables, advancedSql: c.advancedSql || {} }; }
async function unitChecks() {
    await require('./lib/mc-save-companion-cases').companionCases(unit);
    // R1 第 2 项（codex 132 H2）：保存版本触发的伴生同步（新建 / 同名保持 / 转换独立模型 / 恢复已删行）从主表派生表描述时，存量多行值去掉控制字符：连续的控制字符各换一个空格，再加后缀；主表自己的值不动
    {
        const LF = String.fromCharCode(0x0a), LS = String.fromCharCode(0x2028);
        const MULTI = '主表' + LF + LF + '第二段' + LS + '末', WANT = '主表 第二段 末 - 变更追踪';
        const ctl = (name = 'dwd_child_di') => ({ dwdConfig: { changeTracking: { enabled: true, changeTableName: name } } });
        const saveCt = async (u, id, cfg = ctl()) => u.service().lifecycle.saveVersion(input(id, { expectedConfigRev: (await u.get('SELECT config_rev FROM data_models WHERE id=?', [id])).config_rev, config: { dim_config: cfg } }));
        const noCtrl = s => ![0x0a, 0x0d, 0x09, 0x7f, 0x85, 0x2028, 0x2029, 0x00, 0x1f].some(cp => s.includes(String.fromCharCode(cp)));
        const rowOf = (u, id) => u.get('SELECT * FROM data_models WHERE id=?', [id]);
        await unit('companion R1-H2: 新建伴生行（主表表描述多行）→ 伴生行表描述已净化，主表原值不动', async u => {
            const id = await u.insertModel({ table_comment: MULTI }); assert.equal((await saveCt(u, id)).status, 200);
            const child = await u.get('SELECT * FROM data_models WHERE companion_of=?', [id]); assert.equal(child.table_comment, WANT); assert(noCtrl(child.table_comment)); assert.equal((await rowOf(u, id)).table_comment, MULTI);
        });
        await unit('companion R1-H2: 同名伴生行保持追踪（元同步）→ 伴生行表描述已净化，主表原值不动', async u => {
            const id = await u.insertModel({ dim_config: ctl(), status: 'OFFLINE', table_comment: MULTI }); const target = await u.insertModel({ table_name: 'DWD_CHILD_DI', companion_of: id, status: 'ONLINE', online_rev: 5, online_package_id: 8, online_at: 'at', online_by: 'who', layer: 'DIM', update_cycle: 'dp', biz_owner: 'keep', config_mode: 'companion', table_comment: '单行旧值' });
            assert.equal((await saveCt(u, id, ctl('Dwd_child_di'))).status, 200); const after = await rowOf(u, target); assert.equal(after.table_comment, WANT); assert(noCtrl(after.table_comment)); assert.equal((await rowOf(u, id)).table_comment, MULTI);
        });
        await unit('companion R1-H2: 活跃独立模型转为伴生行 → 表描述已净化，主表原值不动', async u => {
            const id = await u.insertModel({ status: 'ONLINE', table_comment: MULTI }); const target = await u.insertModel({ table_name: 'DWD_CHILD_DI', layer: 'DIM', table_comment: '单行旧值' });
            assert.equal((await saveCt(u, id)).status, 200); const after = await rowOf(u, target); assert.equal(after.companion_of, id); assert.equal(after.table_comment, WANT); assert(noCtrl(after.table_comment)); assert.equal((await rowOf(u, id)).table_comment, MULTI);
        });
        await unit('companion R1-H2: 恢复被主表保留的已删伴生行 → 表描述已净化，主表原值不动', async u => {
            const id = await u.insertModel({ status: 'ONLINE', table_comment: MULTI }); const target = await u.insertModel({ table_name: 'dwd_child_di', is_deleted: 1, companion_of: id, delete_reason: '主表被删除', table_comment: '旧伴生描述' });
            assert.equal((await saveCt(u, id)).status, 200); const after = await rowOf(u, target); assert.equal(after.is_deleted, 0); assert.equal(after.table_comment, WANT); assert(noCtrl(after.table_comment)); assert.equal((await rowOf(u, id)).table_comment, MULTI);
        });
        await unit('companion R1-H2: 恢复主表时新建伴生行（lifecycle.restoreModel 的 CREATE 分支）→ 表描述已净化', async u => {
            const id = await u.insertModel({ is_deleted: 1, dim_config: ctl(), table_comment: MULTI });
            const r = await u.service().lifecycle.restoreModel({ modelId: id, user: require('./lib/mc-save-test-core').admin, userName: 'unit' }); assert.equal(r.status, 200);
            const child = await u.get('SELECT * FROM data_models WHERE companion_of=?', [id]); assert(child, '恢复主表后应新建伴生行'); assert.equal(child.table_comment, WANT); assert(noCtrl(child.table_comment)); assert.equal((await rowOf(u, id)).table_comment, MULTI);
        });
    }
    await unit('save: CREATED 首次建有1文件custom包与真实落库', async u => {
        const id = await u.insertModel(); await u.run('INSERT INTO model_test_records (model_id, config_rev) VALUES (?, 1)', [id]);
        const svc = u.service().lifecycle; u.clear(); const r = await svc.saveVersion(input(id));
        assert.equal(r.status, 200); assert.equal(r.body.unchanged, false); assert.equal(r.body.config_rev, 2); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']);
        const m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); const p = await u.get('SELECT * FROM model_versions WHERE id=?', [m.current_package_id]);
        assert.equal(m.status, 'DEVELOPING'); assert.equal(p.model_id, id); assert.equal(p.config_rev, 2); assert.equal(p.origin, 'save'); assert.equal(p.config_mode, 'custom'); assert.equal(p.normalizer_version, 1); assert.equal(p.accept_floor_record_id, 1);
        assert.equal(C.sha256(p.config_snapshot), p.config_hash); assert.equal(JSON.parse(p.scripts).length, 1); assert.equal(JSON.parse(p.scripts)[0].name, 'unit.sql'); assert.equal(JSON.parse(p.scripts)[0].content, 'SELECT 1'); assert.equal(p.generator, null); assert.equal(p.table_comment, null); assert.equal(p.created_by_id, 1); assert.equal(p.created_by_name, 'unit'); assert(C.isPackageValid(m, p));
        const log = await u.get('SELECT * FROM model_change_logs WHERE model_id=?', [id]); assert.equal(log.change_type, 'config_version'); assert.equal(JSON.parse(log.after_value).package_id, p.id); assert.equal(JSON.parse(log.after_value).package_hash, p.package_hash);
        const before = await u.state(); u.clear(); const same = await svc.saveVersion(input(id, { expectedConfigRev: 2 })); assert.equal(same.body.unchanged, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    for (const scripts of [{}, undefined, null]) await unit('save: L-2新custom空集合拒绝且零事务 / 零写 ' + String(scripts), async u => { const id = await u.insertModel(); const before = await u.state(); u.clear(); await assert.rejects(u.service().lifecycle.saveVersion(input(id, { scripts })), e => e.code === 'MC_CUSTOM_SCRIPTS_INVALID'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []); });
    await unit('save: 历史migration_empty空包仍有效，新保存不能空集合绕过unchanged', async u => { const id = await u.insertModel(); await require('./lib/mc-version-fixture').seedCurrentPackage(u.run, u.get, id, { origin: 'migration_empty', scripts: [] }); const m = await u.get('SELECT * FROM data_models WHERE id=?', [id]), p = await u.get('SELECT * FROM model_versions WHERE id=?', [m.current_package_id]); assert.deepEqual(JSON.parse(p.scripts), []); assert(C.isPackageValid(m, p)); const before = await u.state(); u.clear(); await assert.rejects(u.service().lifecycle.saveVersion(input(id, { scripts: {} })), e => e.code === 'MC_CUSTOM_SCRIPTS_INVALID'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []); });
    await unit('save: ONLINE 状态及四个上线字段保留、custom只改脚本增版', async u => {
        const id = await u.insertModel({ status: 'ONLINE', online_rev: 1, online_package_id: 99, online_at: '2026-01-01', online_by: 'online-user' });
        const svc = u.service().lifecycle;
        assert.equal((await svc.saveVersion(input(id, { scripts: { 'a.sql': '-- 创建日期: 1\nSELECT 1' } }))).status, 200);
        const r = await svc.saveVersion(input(id, { expectedConfigRev: 2, scripts: { 'a.sql': '-- 创建日期: 2\nSELECT 1' } })); assert.equal(r.body.config_rev, 3);
        const m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.status, 'ONLINE'); assert.equal(m.online_rev, 1); assert.equal(m.online_package_id, 99); assert.equal(m.online_at, '2026-01-01'); assert.equal(m.online_by, 'online-user'); assert.equal((await u.all('SELECT * FROM model_versions')).length, 2);
    });
    await unit('save: 数字键快照原文SHA与未知键 / 数组顺序', async u => {
        const id = await u.insertModel(); const svc = u.service().lifecycle; const dim = { unknown: { '2': 'a', '10': 'b' }, ordered: [1, 2] };
        const first = await svc.saveVersion(input(id, { config: { dim_config: dim } })); assert.equal(first.status, 200); const p = await u.get('SELECT * FROM model_versions');
        assert(p.config_snapshot.includes('"unknown":{"10":"b","2":"a"}')); assert.equal(crypto.createHash('sha256').update(p.config_snapshot, 'utf8').digest('hex'), p.config_hash); assert.deepEqual(JSON.parse(p.config_snapshot).dim_config, dim);
        const same = await svc.saveVersion(input(id, { expectedConfigRev: 2, config: { dim_config: { ordered: [1, 2], unknown: { '10': 'b', '2': 'a' } } } })); assert.equal(same.body.unchanged, true);
        const changed = await svc.saveVersion(input(id, { expectedConfigRev: 2, config: { dim_config: { ...dim, ordered: [2, 1] } } })); assert.equal(changed.body.config_rev, 3);
    });
    for (const layer of ['DIM', 'DWD']) await unit(`save: ${layer} 不回传时间戳、跨日期再保存 unchanged`, async u => {
        const cfg = layer === 'DIM' ? dimConfig() : dwdConfig(); const id = await u.insertModel({ layer, config_mode: 'standard' });
        let at = '2026-11-01T04:05:06Z'; const svc = u.service({}, { now: () => new Date(at) }).lifecycle;
        const first = await svc.saveVersion(input(id, { config: { dim_config: cfg }, scripts: undefined })); assert.equal(first.status, 200);
        const m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); const stamped = JSON.parse(m.dim_config); const fields = layer === 'DIM' ? stamped.scdConfig.fieldMappings : stamped.selectedFields; assert.equal(fields[0].addedAt, '2026-11-01');
        at = '2026-11-09T04:05:06Z'; const before = await u.state(); u.clear(); const second = await svc.saveVersion(input(id, { expectedConfigRev: 2, config: { dim_config: cfg }, scripts: undefined }));
        assert.equal(second.body.unchanged, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []); assert.equal(m.update_cycle, layer === 'DIM' ? 'df' : 'df');
    });
    // C1f2 B4（codex R2 H-1，方案 §3.3.3「缺省值按现有比较口径归一」）：dim_config 里 advancedSql: '' 与省略这个键是同一份配置（生成器两者都当缺省）。
    //   先保存含 advancedSql: '' 的完整配置，再提交仅省略该键的同配置 → unchanged（零事务、零写，config_rev 与 current_package_id 不变）；键值非空时仍判变化、增版。
    for (const layer of ['DWD', 'DIM']) await unit(`save: B4 ${layer} dim_config 内 advancedSql: "" 与省略该键等价 → unchanged（config_rev / current_package_id 不变），非空值仍增版`, async u => {
        const cfg = layer === 'DIM' ? dimConfig() : dwdConfig(); const id = await u.insertModel({ layer, config_mode: 'standard' });
        const svc = u.service({}, { now: () => new Date('2026-11-01T04:05:06Z') }).lifecycle;
        const withEmpty = { ...cfg, advancedSql: '' }; const omitted = { ...cfg }; delete omitted.advancedSql;
        const first = await svc.saveVersion(input(id, { config: { dim_config: withEmpty }, scripts: undefined })); assert.equal(first.status, 200); assert.equal(first.body.unchanged, false);
        const m1 = await u.get('SELECT config_rev, current_package_id FROM data_models WHERE id=?', [id]); assert.equal(m1.config_rev, 2); assert(m1.current_package_id > 0);
        const before = await u.state(); u.clear();
        const second = await svc.saveVersion(input(id, { expectedConfigRev: 2, config: { dim_config: omitted }, scripts: undefined }));
        assert.equal(second.status, 200); assert.equal(second.body.unchanged, true); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        const m2 = await u.get('SELECT config_rev, current_package_id FROM data_models WHERE id=?', [id]); assert.equal(m2.config_rev, m1.config_rev); assert.equal(m2.current_package_id, m1.current_package_id);
        assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 1);
        const third = await svc.saveVersion(input(id, { expectedConfigRev: 2, config: { dim_config: { ...cfg, advancedSql: { custom: 'x' } } }, scripts: undefined }));   // 键值非空：真变化
        assert.equal(third.status, 200); assert.equal(third.body.unchanged, false); assert.equal(third.body.config_rev, 3);
    });
    for (const [layer, kind, cycle] of [['DIM', 'SCD1', 'df'], ['DIM', 'SCD2', 'di'], ['DIM', 'HYBRID', 'di'], ['DWD', 'FULL_OVERWRITE', 'df'], ['DWD', 'INCREMENTAL_APPEND', 'di'], ['DWD', 'PARTITION_OVERWRITE', 'dp']]) await unit(`save: #117 ${layer}/${kind} 周期由配置推导`, async u => {
        const cfg = layer === 'DIM' ? dimConfig() : dwdConfig(); if (layer === 'DIM') cfg.scdConfig.scdType = kind; else cfg.dwdConfig.updateStrategy = kind;
        const id = await u.insertModel({ layer, config_mode: 'standard' }); const r = await u.service().lifecycle.saveVersion(input(id, { config: { dim_config: cfg, update_cycle: '客户端旧值' }, scripts: undefined }));
        assert.equal(r.status, 200); assert.equal((await u.get('SELECT update_cycle FROM data_models WHERE id=?', [id])).update_cycle, cycle);
    });
    await unit('save: ODS快照与说明保存、周期同值忽略异值400', async u => {
        const id = await u.insertModel({ layer: 'ODS', config_mode: 'standard', update_cycle: 'di' }); const svc = u.service().lifecycle;
        const ods = { source_columns_snapshot: [{ column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO' }], column_notes: { id: '说明' } };
        const r = await svc.saveVersion(input(id, { config: { ods_config: ods, update_cycle: 'di' }, scripts: undefined })); assert.equal(r.status, 200); const p = await u.get('SELECT * FROM model_versions'); assert.deepEqual(JSON.parse(p.config_snapshot).ods_config, ods);
        const before = await u.state(); u.clear(); await assert.rejects(svc.saveVersion(input(id, { expectedConfigRev: 2, config: { update_cycle: 'df' }, scripts: undefined })), e => e.status === 400); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        for (const bad of [{ source_columns_snapshot: [{ column_name: 'id', data_type: 'INT', is_primary_key: 'yes', is_nullable: 'NO' }] }, { source_columns_snapshot: Array(MAX_SOURCE_COLUMNS + 1).fill({ column_name: 'id', data_type: 'INT', is_primary_key: 0, is_nullable: 'YES' }) }, { column_notes: { id: 1 } }]) await assert.rejects(svc.saveVersion(input(id, { expectedConfigRev: 2, config: { ods_config: bad }, scripts: undefined })), e => e.status === 400);
    });
    await odsFieldCases();
    await controlCharCases();
    for (const [label, patch, status, overrides] of [['404', { is_deleted: 1 }, 404, {}], ['403', {}, 403, { user: { id: 99, role: 'viewer', display_name: 'other' } }], ['伴生', { companion_of: 8 }, 409, {}], ['ADS', { layer: 'ADS' }, 409, {}], ['stale', {}, 409, { expectedConfigRev: 8 }]]) await unit(`save: ${label} 预检拒绝零事务 / 零写`, async u => {
        const id = await u.insertModel(patch); const before = await u.state(); u.clear(); const r = await u.service().lifecycle.saveVersion(input(id, overrides)); assert.equal(r.status, status); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('save: 标准前端脚本 / 非法config拒绝零事务', async u => {
        const id = await u.insertModel({ layer: 'DWD', config_mode: 'standard', dim_config: dwdConfig() }); const svc = u.service().lifecycle, before = await u.state(); u.clear();
        for (const extra of [{ config: { dim_config: dwdConfig() }, scripts: {} }, { config: { table_name: 'renamed' }, scripts: undefined }, { config: { dim_config: { selectedFields: {} } }, scripts: undefined }, { config: { unknown: 1 }, scripts: undefined }]) await assert.rejects(svc.saveVersion(input(id, extra)), e => e.status === 400);
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    // 每个被首写快照覆盖的列各改一次；hook写是夹具变化，断言保存没有残留包 / 日志。
    for (const key of MODEL_FIELDS.filter(k => k !== 'id')) await unit(`save: 首写快照冲突 ${key}`, async u => {
        const id = await u.insertModel(); let once = false;
        const svc = u.service({ onPrechecked: async label => { if (label === 'model-save' && !once) { once = true; await u.run(`UPDATE data_models SET ${key} = ? WHERE id=?`, [['config_rev', 'created_by_id', 'companion_of', 'is_deleted', 'current_package_id', 'online_rev', 'online_package_id'].includes(key) ? 88 : 'changed', id]); } } }).lifecycle;
        u.clear(); const r = await svc.saveVersion(input(id, { scripts: { 'a.sql': 'SELECT 1' } })); assert.equal(r.status, 409); assert.equal(r.body.code, 'MC_SAVE_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 0); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 0);
    });
    await unit('save: 当前包快照漂移首写空事务409', async u => {
        const id = await u.insertModel(); await u.service().lifecycle.saveVersion(input(id, { scripts: { 'a.sql': '1' } })); let once = false;
        const svc = u.service({ onPrechecked: async label => { if (label === 'model-save' && !once) { once = true; await u.run("UPDATE model_versions SET package_hash='changed' WHERE model_id=?", [id]); } } }).lifecycle;
        u.clear(); const r = await svc.saveVersion(input(id, { expectedConfigRev: 2, scripts: { 'a.sql': '2' } })); assert.equal(r.body.code, 'MC_SAVE_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 1); assert.equal((await u.get('SELECT config_rev FROM data_models')).config_rev, 2);
    });
    await unit('save: 验收floor漂移首写空事务409', async u => {
        const id = await u.insertModel(); let once = false; const svc = u.service({ onPrechecked: async label => { if (label === 'model-save' && !once) { once = true; await u.run('INSERT INTO model_test_records (model_id) VALUES (?)', [id]); } } }).lifecycle;
        u.clear(); const r = await svc.saveVersion(input(id)); assert.equal(r.body.code, 'MC_SAVE_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 0);
    });
    await unit('save: 锁外准备漂移重试3次后409，零事务', async u => {
        const id = await u.insertModel(); let count = 0; const svc = u.service({ onLockQueued: async label => { if (label === 'model-save') await u.run('UPDATE data_models SET table_comment=? WHERE id=?', ['race' + (++count), id]); } }).lifecycle;
        u.clear(); const r = await svc.saveVersion(input(id)); assert.equal(r.body.code, 'MC_SAVE_PREPARE_CONFLICT'); assert.equal(count, 3); assert.deepEqual(u.tx(), []); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 0);
    });
    for (const [name, trigger] of [['包INSERT忽略', "CREATE TRIGGER bad BEFORE INSERT ON model_versions BEGIN SELECT RAISE(IGNORE); END"], ['指针落空', 'CREATE TRIGGER bad BEFORE UPDATE OF current_package_id ON data_models BEGIN SELECT RAISE(IGNORE); END'], ['日志失败', "CREATE TRIGGER bad BEFORE INSERT ON model_change_logs BEGIN SELECT RAISE(ABORT,'fault'); END"], ['模型落库被篡改', "CREATE TRIGGER bad AFTER UPDATE OF current_package_id ON data_models BEGIN UPDATE data_models SET source_table='broken' WHERE id=NEW.id; END"], ['包落库被篡改', "CREATE TRIGGER bad AFTER INSERT ON model_versions BEGIN UPDATE model_versions SET scripts='[{\"name\":\"x.sql\",\"content\":\"broken\"}]' WHERE id=NEW.id; END"]]) await unit(`save: ${name} 整体回滚`, async u => {
        const id = await u.insertModel(); await u.run(trigger); const before = await u.state(); u.clear(); await assert.rejects(u.service().lifecycle.saveVersion(input(id, { scripts: { 'a.sql': 'SELECT 1' } })), e => name === '日志失败' ? /fault/.test(e.message) : e.status === 500 && e.code === 'MC_INVARIANT');
        if (name !== '日志失败') assert(u.errors.some(message => message.includes('MC_INVARIANT')), '不变量错误必须记 ERROR');
        assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'ROLLBACK']); assert.equal(await u.state(), before);
    });
    await unit('save: 同版本双保存只一成功', async u => {
        const id = await u.insertModel(); const svc = u.service().lifecycle; const results = await Promise.allSettled([svc.saveVersion(input(id, { scripts: { 'a.sql': '1' } })), svc.saveVersion(input(id, { scripts: { 'a.sql': '2' } }))]);
        assert(results.every(r => r.status === 'fulfilled')); assert.deepEqual(results.map(r => r.value.status).sort(), [200, 409]); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 1); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 1); assert.equal((await u.get('SELECT config_rev FROM data_models')).config_rev, 2);
    });
    await unit('save: 新规则保存v2，旧包v1仍按v1有效', async u => {
        const id = await u.insertModel(); await u.service().lifecycle.saveVersion(input(id)); const old = await u.get('SELECT * FROM model_versions'); const m = await u.get('SELECT * FROM data_models');
        const codec = C.createVersionCodec({ currentVersion: 2, normalizers: { 1: C.normalizeV1, 2: row => ({ ...C.normalizeV1(row), rule2: true }) } }); assert(codec.isPackageValid(m, old));
        const r = await u.service({}, { codec }).lifecycle.saveVersion(input(id, { expectedConfigRev: 2, scripts: { 'a.sql': 'SELECT 2' } })); assert.equal(r.status, 200); const p = await u.get('SELECT * FROM model_versions WHERE id=?', [r.body.current_package_id]); assert.equal(p.normalizer_version, 2); assert.equal(C.sha256(p.config_snapshot), p.config_hash);
    });
    await unit('save: 删除恢复只增新鲜度，原包有效且再保存unchanged', async u => {
        const id = await u.insertModel(); const svc = u.service().lifecycle; const saved = await svc.saveVersion(input(id));
        await svc.deleteModel({ id, force: true, user: input(id).user, userName: 'unit' }); await svc.restoreModel({ modelId: id, user: input(id).user, userName: 'unit' });
        const model = await u.get('SELECT * FROM data_models'); const pkg = await u.get('SELECT * FROM model_versions'); assert.equal(model.config_rev, 3); assert.equal(pkg.config_rev, 2); assert(C.isPackageValid(model, pkg));
        const before = await u.state(); u.clear(); const r = await svc.saveVersion(input(id, { expectedConfigRev: 3 })); assert.equal(r.body.unchanged, true); assert.equal(r.body.current_package_id, saved.body.current_package_id); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('save: 当前包配置失效即使脚本相同也建立新包', async u => {
        const id = await u.insertModel(); const svc = u.service().lifecycle; const old = await svc.saveVersion(input(id));
        await u.run("UPDATE data_models SET source_table='changed', config_rev=config_rev+1 WHERE id=?", [id]); const r = await svc.saveVersion(input(id, { expectedConfigRev: 3 }));
        assert.equal(r.body.unchanged, false); assert.equal(r.body.config_rev, 4); assert.notEqual(r.body.current_package_id, old.body.current_package_id); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 2);
    });
    await unit('save: 预检当前包缺行，首写前出现时409而不覆盖', async u => {
        const id = await u.insertModel({ current_package_id: 42 }); let once = false;
        const svc = u.service({ onPrechecked: async label => { if (label !== 'model-save' || once) return; once = true; const m = await u.get('SELECT * FROM data_models'); const p = C.buildPackage(m, []); await u.run('INSERT INTO model_versions (id, model_id, config_rev, config_mode, config_snapshot, config_hash, scripts, package_hash, origin, normalizer_version) VALUES (42, ?, 1, ?, ?, ?, ?, ?, ?, ?)', [id, p.config_mode, C.stableJson(p.config_snapshot), p.config_hash, JSON.stringify(p.scripts), p.package_hash, p.origin, p.normalizer_version]); } }).lifecycle;
        u.clear(); const r = await svc.saveVersion(input(id)); assert.equal(r.body.code, 'MC_SAVE_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await u.get('SELECT * FROM data_models')).config_rev, 1); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 1); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 0);
    });
    await unit('save: COMMIT丢失503可读取完整结果', async u => {
        const id = await u.insertModel(); const oldRun = u.db.run; let lost = false;
        u.db.run = function(sql, params, callback) { if (sql === 'COMMIT' && !lost) { lost = true; return oldRun.call(this, sql, params, function(e) { callback.call(this, e || new Error('cannot commit - no transaction is active')); }); } return oldRun.call(this, sql, params, callback); };
        await assert.rejects(u.service().lifecycle.saveVersion(input(id)), e => e.status === 503 && e.code === 'MC_TX_LOST'); const m = await u.get('SELECT * FROM data_models'); assert.equal(m.config_rev, 2); assert.equal((await u.get('SELECT * FROM model_versions WHERE id=?', [m.current_package_id])).model_id, id); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 1);
    });
}

// #121 C5a / #241：保存版本的 source_system / source_table 校验（只拦「与 base 现值不同」的新值，比较口径 C.normEmpty）。码点一律用 String.fromCharCode 构造，不写转义序列。
const CTRL_CASES = [['换行 0x0A', 0x0a], ['回车 0x0D', 0x0d], ['制表 0x09', 0x09], ['DEL 0x7F', 0x7f], ['NEL 0x85', 0x85], ['行分隔符 0x2028', 0x2028], ['段分隔符 0x2029', 0x2029], ['NUL 0x00', 0x00], ['US 0x1F', 0x1f]];   // R1 第 7 项：补两个端点字符
const ctrlText = cp => '前' + String.fromCharCode(cp) + '后';
const SYS_MSG = '源系统不能包含换行或控制字符';
const SRC_MSG = '源表名不合法：不能包含引号、分号、方括号、注释符或控制字符，最多一层 schema.';
const cfgRejected = msg => e => e.status === 400 && e.code === 'MC_SAVE_CONFIG_INVALID' && e.message === msg;
async function controlCharCases() {
    for (const [label, cp] of CTRL_CASES) await unit(`save: #241 source_system 含${label} → 400 MC_SAVE_CONFIG_INVALID，零事务零写入`, async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.saveVersion(input(id, { config: { source_system: ctrlText(cp) } })), cfgRejected(SYS_MSG)); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    const badSources = [['三段式', 'a.b.c'], ['方括号', '[t]'], ['单引号', "t'x"], ['双引号', 't"x'], ['反引号', 't`x'], ['分号', 't;x'], ['注释符 --', 't--x'], ['空段', 'a.'], ['超长段', 'a'.repeat(129)], ...CTRL_CASES.map(([label, cp]) => ['含' + label, ctrlText(cp)])];
    for (const [label, value] of badSources) await unit(`save: #241 source_table ${label} → 400 MC_SAVE_CONFIG_INVALID，零事务零写入`, async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.saveVersion(input(id, { config: { source_table: value } })), cfgRejected(SRC_MSG)); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('save: #241 合法的中文 / 空格 / 中文标点 / 括号 / 连字符、schema.table、清空（null / 空串）照常保存', async u => {
        const id = await u.insertModel(), svc = u.service().lifecycle; const sys = '内部系统 (BMS)-一期，二区';
        let r = await svc.saveVersion(input(id, { config: { source_system: sys, source_table: 'dbo.内部交易客户' } })); assert.equal(r.status, 200); let m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.source_system, sys); assert.equal(m.source_table, 'dbo.内部交易客户');
        r = await svc.saveVersion(input(id, { expectedConfigRev: 2, config: { source_system: null, source_table: '' } })); assert.equal(r.status, 200); m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.source_system, null); assert.equal(m.source_table, null);
    });
    await unit('save: #241 与 base 现值相同不拦——库里已有带换行的源系统 / 带分号的源表名：原样带上保存成功；改成另一个不合法值被拒；改成干净值成功', async u => {
        const oldSys = ctrlText(0x0a), oldSrc = 't;x', id = await u.insertModel({ source_system: oldSys, source_table: oldSrc }), svc = u.service().lifecycle;
        let r = await svc.saveVersion(input(id, { config: { source_system: oldSys, source_table: oldSrc } })); assert.equal(r.status, 200); let m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.source_system, oldSys); assert.equal(m.source_table, oldSrc); assert.equal(m.config_rev, 2);
        const before = await u.state(); u.clear();
        await assert.rejects(svc.saveVersion(input(id, { expectedConfigRev: 2, scripts: { 'unit.sql': 'SELECT 2' }, config: { source_system: ctrlText(0x2028) } })), cfgRejected(SYS_MSG));
        await assert.rejects(svc.saveVersion(input(id, { expectedConfigRev: 2, scripts: { 'unit.sql': 'SELECT 2' }, config: { source_table: 'u;y' } })), cfgRejected(SRC_MSG));
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        r = await svc.saveVersion(input(id, { expectedConfigRev: 2, scripts: { 'unit.sql': 'SELECT 2' }, config: { source_system: '干净系统', source_table: 'clean_t' } })); assert.equal(r.status, 200); m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.source_system, '干净系统'); assert.equal(m.source_table, 'clean_t');
    });
    await unit('save: #241 没带这两个键时不看库里的旧值（库里有不合法旧值也能保存别的配置）', async u => {
        const id = await u.insertModel({ source_system: ctrlText(0x0a), source_table: 't;x' }), svc = u.service().lifecycle;
        const r = await svc.saveVersion(input(id, { scripts: { 'unit.sql': 'SELECT 3' } })); assert.equal(r.status, 200); const m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.source_system, ctrlText(0x0a)); assert.equal(m.source_table, 't;x');
    });
}

// #121 C4a：ODS 带字段建表脚本 + 快照结构校验。S1-S7 对应派单 3.2 节；每个 unit 一个全新内存库。
const odsRow = n => ({ layer: 'ODS', config_mode: 'standard', update_cycle: 'di', table_name: `ods_c4a_${n}_di` });
const odsSave = (id, rev, ods) => input(id, { expectedConfigRev: rev, config: ods === undefined ? {} : { ods_config: ods }, scripts: undefined });
const snapCol = (extra = {}) => ({ column_name: 'c1', data_type: 'INT', is_primary_key: 0, is_nullable: 'YES', ...extra });
const withoutKey = (obj, key) => { const copy = { ...obj }; delete copy[key]; return copy; };
const goLines = ddl => ddl.split('\n').filter(line => line.trim() === 'GO').length;
const twoColumns = () => [{ column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO', column_comment: '源库主键' }, { column_name: 'name', data_type: 'NVARCHAR', max_length: 100, is_primary_key: 0, is_nullable: 'YES', column_comment: '源库姓名' }];
async function currentScripts(u, id) {
    const m = await u.get('SELECT current_package_id FROM data_models WHERE id=?', [id]); const p = await u.get('SELECT scripts FROM model_versions WHERE id=?', [m.current_package_id]);
    const list = JSON.parse(p.scripts), pick = kind => list.find(s => s.name.endsWith(`_${FILE_SUFFIXES[kind]}.sql`)).content;
    return { pkgId: m.current_package_id, ddl: pick('ddl'), sync: pick('sync') };
}
const rejected = (pattern, ...mustContain) => e => e.status === 400 && e.code === 'MC_SAVE_CONFIG_INVALID' && pattern.test(e.message) && mustContain.every(s => e.message.includes(s));
async function odsFieldCases() {
    await unit('save: C4a S1 ODS 已有无字段包 → 带快照保存增版，新包建表脚本含字段行，旧包不再是当前包', async u => {
        const id = await u.insertModel(odsRow('s1')); const svc = u.service().lifecycle;
        const first = await svc.saveVersion(odsSave(id, 1)); assert.equal(first.status, 200); assert.equal(first.body.config_rev, 2);
        const old = await currentScripts(u, id); assert(old.ddl.includes('-- TODO: 从源表')); assert(!old.ddl.includes('[name]'));
        const second = await svc.saveVersion(odsSave(id, 2, { source_columns_snapshot: twoColumns(), column_notes: {} }));
        assert.equal(second.status, 200); assert.equal(second.body.unchanged, false); assert.equal(second.body.config_rev, 3);
        const now = await currentScripts(u, id); assert.notEqual(now.pkgId, old.pkgId); assert.equal(now.pkgId, second.body.current_package_id);
        assert(now.ddl.includes('[id]') && now.ddl.includes('[name]') && now.ddl.includes('NVARCHAR(100)') && now.ddl.includes('PRIMARY KEY CLUSTERED ([id])') && now.ddl.includes('-- 源库姓名'));
        assert(!now.ddl.includes('-- TODO: 从源表')); assert.equal(now.sync, old.sync);
        assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 2); assert((await u.get('SELECT * FROM model_versions WHERE id=?', [old.pkgId])), '旧包仍留存作历史');
    });
    await unit('save: C4a S2 带说明保存 → 脚本含说明；再存不带 ods_config 键 → unchanged 且库里原样；改另一列说明 → 两列说明都在', async u => {
        const id = await u.insertModel(odsRow('s2')); const svc = u.service().lifecycle;
        const a = await svc.saveVersion(odsSave(id, 1, { source_columns_snapshot: twoColumns(), column_notes: { id: '补充说明A' } })); assert.equal(a.status, 200); assert.equal(a.body.config_rev, 2);
        const first = await currentScripts(u, id); assert(first.ddl.includes('-- 补充说明A') && first.ddl.includes("@value=N'补充说明A'")); assert(!first.ddl.includes('源库主键'));
        const rawBefore = (await u.get('SELECT ods_config FROM data_models WHERE id=?', [id])).ods_config; assert(rawBefore.includes('补充说明A'));
        for (const config of [{}, { source_system: 'SYS' }]) {
            const before = await u.state(); u.clear();
            const same = await svc.saveVersion(input(id, { expectedConfigRev: 2, config, scripts: undefined }));
            assert.equal(same.status, 200); assert.equal(same.body.unchanged, true); assert.equal(same.body.config_rev, 2); assert.equal(same.body.current_package_id, first.pkgId);
            assert.equal((await u.get('SELECT ods_config FROM data_models WHERE id=?', [id])).ods_config, rawBefore); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        }
        const b = await svc.saveVersion(odsSave(id, 2, { source_columns_snapshot: twoColumns(), column_notes: { id: '补充说明A', name: '补充说明B' } })); assert.equal(b.body.config_rev, 3); assert.equal(b.body.unchanged, false);
        const second = await currentScripts(u, id); assert(second.ddl.includes('-- 补充说明A') && second.ddl.includes('-- 补充说明B') && second.ddl.includes("@value=N'补充说明B'")); assert(!second.ddl.includes('源库姓名'));
    });
    await unit('save: C4a S3 同一份快照与说明再提交一遍 → unchanged，不增版、零事务、零写', async u => {
        const id = await u.insertModel(odsRow('s3')); const svc = u.service().lifecycle; const ods = () => ({ source_columns_snapshot: twoColumns(), column_notes: { name: '说明N' } });
        assert.equal((await svc.saveVersion(odsSave(id, 1, ods()))).status, 200);
        const before = await u.state(); u.clear(); const r = await svc.saveVersion(odsSave(id, 2, ods()));
        assert.equal(r.body.unchanged, true); assert.equal(r.body.config_rev, 2); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 1);
    });
    await unit('save: C4a S4 只改说明文字 → 增版，建表脚本变了、同步脚本没变', async u => {
        const id = await u.insertModel(odsRow('s4')); const svc = u.service().lifecycle;
        assert.equal((await svc.saveVersion(odsSave(id, 1, { source_columns_snapshot: twoColumns(), column_notes: { name: '旧说明' } }))).status, 200); const old = await currentScripts(u, id);
        const r = await svc.saveVersion(odsSave(id, 2, { source_columns_snapshot: twoColumns(), column_notes: { name: '新说明' } })); assert.equal(r.status, 200); assert.equal(r.body.unchanged, false); assert.equal(r.body.config_rev, 3);
        const now = await currentScripts(u, id); assert.notEqual(now.pkgId, old.pkgId); assert.notEqual(now.ddl, old.ddl); assert(now.ddl.includes('-- 新说明') && !now.ddl.includes('旧说明')); assert.equal(now.sync, old.sync);
    });
    const long = (n, ch = 'x') => ch.repeat(n);
    // S5：每条新规则各一个拒绝（400 + MC_SAVE_CONFIG_INVALID + 规则特有的关键词 + 带列名）
    for (const [label, ods, pattern, ...names] of [
        ['max_length 为 -2', { source_columns_snapshot: [snapCol({ max_length: -2 })] }, /max_length 必须是 null、-1 或 0 到 2147483647/, 'c1'],
        ['max_length 为 1.5', { source_columns_snapshot: [snapCol({ max_length: 1.5 })] }, /max_length 必须是 null、-1 或 0 到 2147483647/, 'c1'],
        ['max_length 为字符串', { source_columns_snapshot: [snapCol({ max_length: '10' })] }, /max_length 必须是 null、-1 或 0 到 2147483647/, 'c1'],
        ['max_length 超过 2147483647', { source_columns_snapshot: [snapCol({ max_length: 2147483648 })] }, /max_length 必须是 null、-1 或 0 到 2147483647/, 'c1'],
        ['VARCHAR + max_length 0（0 对键合法，但类型要长度）', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR', max_length: 0 })] }, /类型 VARCHAR 需要 max_length 为 -1 或 1 到 8000/, 'c1'],
        ['precision 为 256', { source_columns_snapshot: [snapCol({ precision: 256 })] }, /precision 必须是 null 或 0 到 255/, 'c1'],
        ['scale 为 -1', { source_columns_snapshot: [snapCol({ scale: -1 })] }, /scale 必须是 null 或 0 到 255/, 'c1'],
        ['is_nullable 写成 true', { source_columns_snapshot: [snapCol({ is_nullable: true })] }, /is_nullable 必须是 'YES' 或 'NO'/, 'c1'],
        ['is_nullable 为 null', { source_columns_snapshot: [snapCol({ is_nullable: null })] }, /is_nullable 必须是 'YES' 或 'NO'/, 'c1'],
        ['column_comment 2049 字', { source_columns_snapshot: [snapCol({ column_comment: long(2049) })] }, /column_comment 必须是不超过 2048 字/, 'c1'],
        ['source_data_type 不是字符串', { source_columns_snapshot: [snapCol({ source_data_type: 5 })] }, /source_data_type 必须是字符串/, 'c1'],
        ['is_identity 写成 yes', { source_columns_snapshot: [snapCol({ is_identity: 'yes' })] }, /is_identity 必须是布尔值或 0\/1/, 'c1'],
        ['NVARCHAR 不带 max_length', { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR' })] }, /类型 NVARCHAR 需要 max_length 为 -1 或 1 到 4000/, 'c1'],
        ['VARCHAR 的 max_length 为 8001', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR', max_length: 8001 })] }, /类型 VARCHAR 需要 max_length 为 -1 或 1 到 8000/, 'c1'],
        ['小写 char 且 max_length 为 null', { source_columns_snapshot: [snapCol({ data_type: 'char', max_length: null })] }, /类型 CHAR 需要 max_length 为 1 到 8000/, 'c1'],
        // —— R1：data_type 集合级硬门 ——
        ['data_type 带尾随空白', { source_columns_snapshot: [snapCol({ data_type: 'INT ' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 带前导空白', { source_columns_snapshot: [snapCol({ data_type: ' INT' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type INT NOT NULL', { source_columns_snapshot: [snapCol({ data_type: 'INT NOT NULL' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type INT IDENTITY', { source_columns_snapshot: [snapCol({ data_type: 'INT IDENTITY' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type VARCHAR (50) 括号前有空格', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR (50)' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 括号内有空格 DECIMAL(5, 2)', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(5, 2)' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 超过 128 字', { source_columns_snapshot: [snapCol({ data_type: 'A'.repeat(129) })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 是 null', { source_columns_snapshot: [snapCol({ data_type: null })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 没给这个键', { source_columns_snapshot: [withoutKey(snapCol(), 'data_type')] }, /data_type 格式不合法/, 'c1'],
        ['data_type 括号里有前导零 VARCHAR(050)', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR(050)' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 括号里有前导零 DECIMAL(010,02)', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(010,02)' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 括号里有前导零 DATETIME2(00)', { source_columns_snapshot: [snapCol({ data_type: 'DATETIME2(00)' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 小数位有前导零 DECIMAL(5,02)', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(5,02)' })] }, /data_type 格式不合法/, 'c1'],
        ['data_type 不在表里 BLOB', { source_columns_snapshot: [snapCol({ data_type: 'BLOB' })] }, /不支持的类型 BLOB/, 'c1'],
        ['data_type INT(11)', { source_columns_snapshot: [snapCol({ data_type: 'INT(11)' })] }, /类型 INT 不能带括号/, 'c1'],
        ['data_type INT(1,2)', { source_columns_snapshot: [snapCol({ data_type: 'INT(1,2)' })] }, /类型 INT 不能带括号/, 'c1'],
        ['data_type VARCHAR(0)', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR(0)' })] }, /类型 VARCHAR 括号内必须是 1 到 8000 或 MAX/, 'c1'],
        ['data_type VARCHAR(8001)', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR(8001)' })] }, /类型 VARCHAR 括号内必须是 1 到 8000 或 MAX/, 'c1'],
        ['data_type NVARCHAR(4001)', { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR(4001)' })] }, /类型 NVARCHAR 括号内必须是 1 到 4000 或 MAX/, 'c1'],
        ['data_type CHAR(MAX)', { source_columns_snapshot: [snapCol({ data_type: 'CHAR(MAX)' })] }, /类型 CHAR 括号内不能写 MAX/, 'c1'],
        ['data_type VARCHAR(MAX,1)', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR(MAX,1)' })] }, /类型 VARCHAR 括号内不能写第二个数/, 'c1'],
        ['data_type VARCHAR(50,1)', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR(50,1)' })] }, /类型 VARCHAR 括号内不能写第二个数/, 'c1'],
        ['data_type DECIMAL(39,0)', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(39,0)' })] }, /类型 DECIMAL 括号内必须是 1 到 38/, 'c1'],
        ['data_type DECIMAL(5,6)', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(5,6)' })] }, /类型 DECIMAL 括号内的小数位必须是 0 到精度 5/, 'c1'],
        ['data_type FLOAT(54)', { source_columns_snapshot: [snapCol({ data_type: 'FLOAT(54)' })] }, /类型 FLOAT 括号内必须是 1 到 53/, 'c1'],
        ['data_type DATETIME2(8)', { source_columns_snapshot: [snapCol({ data_type: 'DATETIME2(8)' })] }, /类型 DATETIME2 括号内必须是 0 到 7/, 'c1'],
        ['不带括号的 NVARCHAR + max_length 4001', { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR', max_length: 4001 })] }, /类型 NVARCHAR 需要 max_length 为 -1 或 1 到 4000/, 'c1'],
        ['不带括号的 CHAR + max_length -1', { source_columns_snapshot: [snapCol({ data_type: 'CHAR', max_length: -1 })] }, /类型 CHAR 需要 max_length 为 1 到 8000/, 'c1'],
        ['不带括号的 NCHAR + max_length -1', { source_columns_snapshot: [snapCol({ data_type: 'NCHAR', max_length: -1 })] }, /类型 NCHAR 需要 max_length 为 1 到 4000/, 'c1'],
        ['不带括号的 BINARY 不给 max_length', { source_columns_snapshot: [snapCol({ data_type: 'BINARY' })] }, /类型 BINARY 需要 max_length 为 1 到 8000/, 'c1'],
        ['不带括号的 VARBINARY + max_length 0', { source_columns_snapshot: [snapCol({ data_type: 'VARBINARY', max_length: 0 })] }, /类型 VARBINARY 需要 max_length 为 -1 或 1 到 8000/, 'c1'],
        ['不带括号的 VARBINARY + max_length 8001', { source_columns_snapshot: [snapCol({ data_type: 'VARBINARY', max_length: 8001 })] }, /类型 VARBINARY 需要 max_length 为 -1 或 1 到 8000/, 'c1'],
        ['不带括号的 VARBINARY 不给 max_length', { source_columns_snapshot: [snapCol({ data_type: 'VARBINARY' })] }, /类型 VARBINARY 需要 max_length 为 -1 或 1 到 8000/, 'c1'],
        ['不带括号的 DECIMAL + precision 0', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', precision: 0 })] }, /类型 DECIMAL 不带括号时 precision 必须是 null 或 1 到 38/, 'c1'],
        ['不带括号的 DECIMAL + precision 39', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', precision: 39 })] }, /类型 DECIMAL 不带括号时 precision 必须是 null 或 1 到 38/, 'c1'],
        ['不带括号的 DECIMAL + precision 5 scale 6', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', precision: 5, scale: 6 })] }, /类型 DECIMAL 不带括号时 scale 必须是 null 或 0 到 5/, 'c1'],
        ['不带括号的 NUMERIC 不给精度 scale 19', { source_columns_snapshot: [snapCol({ data_type: 'NUMERIC', scale: 19 })] }, /类型 NUMERIC 不带括号时 scale 必须是 null 或 0 到 18/, 'c1'],
        ['is_nullable 缺失', { source_columns_snapshot: [withoutKey(snapCol(), 'is_nullable')] }, /is_nullable 必须是 'YES' 或 'NO'（必填）/, 'c1'],
        ['主键列可空', { source_columns_snapshot: [snapCol({ is_primary_key: 1, is_nullable: 'YES' })] }, /主键列「c1」的 is_nullable 必须是 'NO'/, 'c1'],
        ['列名大小写重复', { source_columns_snapshot: [snapCol({ column_name: 'ID' }), snapCol({ column_name: 'id' })] }, /列名重复（不区分大小写）/, '「id」'],
        ['列名与审计字段 dw_load_ts 重名', { source_columns_snapshot: [snapCol({ column_name: 'dw_load_ts' })] }, /与平台追加的审计字段重名/, 'dw_load_ts'],
        ['列名与审计字段 DW_SRC_SYS 重名（大写）', { source_columns_snapshot: [snapCol({ column_name: 'DW_SRC_SYS' })] }, /与平台追加的审计字段重名/, 'DW_SRC_SYS'],
        ['列名与审计字段 Dw_Batch_Id 重名（混合大小写）', { source_columns_snapshot: [snapCol({ column_name: 'Dw_Batch_Id' })] }, /与平台追加的审计字段重名/, 'Dw_Batch_Id'],
        ['列名含 U+2028', { source_columns_snapshot: [snapCol({ column_name: 'a\u2028b' })] }, /column_name 格式不合法/],
        ['列名含 U+0085', { source_columns_snapshot: [snapCol({ column_name: 'a\u0085b' })] }, /column_name 格式不合法/],
        ['列名含 DEL', { source_columns_snapshot: [snapCol({ column_name: 'a\x7fb' })] }, /column_name 格式不合法/],
        ['列名含换行', { source_columns_snapshot: [snapCol({ column_name: 'a\nb' })] }, /column_name 格式不合法/],
        ['快照比上限多一列', { source_columns_snapshot: Array.from({ length: MAX_SOURCE_COLUMNS + 1 }, (_, i) => snapCol({ column_name: 'c' + i })) }, new RegExp(`最多 ${MAX_SOURCE_COLUMNS} 列`)],
        ['说明含换行', { source_columns_snapshot: [snapCol()], column_notes: { c1: '第一行\nGO\n第三行' } }, /column_notes 列「c1」的说明不能含换行或控制字符/, 'c1'],
        ['说明含 U+2028', { source_columns_snapshot: [snapCol()], column_notes: { c1: 'a\u2028b' } }, /column_notes 列「c1」的说明不能含换行或控制字符/, 'c1'],
        ['说明含制表符', { source_columns_snapshot: [snapCol()], column_notes: { c1: 'a\tb' } }, /column_notes 列「c1」的说明不能含换行或控制字符/, 'c1'],
        ['column_notes 的键不在快照里', { source_columns_snapshot: [snapCol()], column_notes: { zzz: '说明' } }, /column_notes 的键「zzz」不在源字段快照/, 'zzz'],
        ['有 column_notes 没有快照', { column_notes: { c1: '说明' } }, /column_notes 需要有源字段快照/],
        ['有 column_notes 快照为空数组', { source_columns_snapshot: [], column_notes: { c1: '说明' } }, /column_notes 需要有源字段快照/],
        ['说明 501 字', { source_columns_snapshot: [snapCol()], column_notes: { c1: long(501) } }, /column_notes 列「c1」的说明不能超过 500 字/, 'c1'],
        ['说明不是字符串', { source_columns_snapshot: [snapCol()], column_notes: { c1: 5 } }, /column_notes 列「c1」的说明必须是字符串/, 'c1'],
        ['column_notes 不是对象', { source_columns_snapshot: [snapCol()], column_notes: ['c1'] }, /column_notes 必须是字段名到说明文本的对象/]
    ]) await unit(`save: C4a S5 拒绝 ${label}`, async u => {
        const id = await u.insertModel(odsRow('s5')); const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.saveVersion(odsSave(id, 1, ods)), rejected(pattern, ...names));
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('save: C4a S5 错误文字里的列名截到 60 个字符', async u => {
        const id = await u.insertModel(odsRow('s5n')); const name = long(100, 'n');
        await assert.rejects(u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ column_name: name, max_length: -2 })] })), e => rejected(/max_length 必须是/, long(60, 'n'))(e) && !e.message.includes(long(61, 'n')));
    });
    await unit('save: C4a S5 错误文字里的列名按码点截断，不切开代理对（61 个表情 = 122 个 UTF-16 码元，列名上限 128）', async u => {
        const id = await u.insertModel(odsRow('s5e')); const emoji = '\u{1F600}', name = emoji.repeat(61);
        await assert.rejects(u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ column_name: name, max_length: -2 })] })), e => {
            if (!rejected(/max_length 必须是/, emoji.repeat(60))(e) || e.message.includes(emoji.repeat(61))) return false;
            return !/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/.test(e.message);
        });
    });
    await unit('save: C4a S5 请求没带 ods_config、库里现有值过不了新规则 → 400，原因以「库里现有的 ods_config 不符合规则：」开头，零写入', async u => {
        const id = await u.insertModel({ ...odsRow('s5db'), ods_config: { source_columns_snapshot: [{ column_name: 'a', data_type: 'INT', is_primary_key: 0 }] } });   // 旧规则下合法（没有 is_nullable）
        const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.saveVersion(odsSave(id, 1)), e => e.status === 400 && e.code === 'MC_SAVE_CONFIG_INVALID' && e.message.startsWith('库里现有的 ods_config 不符合规则：') && e.message.includes('is_nullable') && e.message.includes('「a」'));
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        await assert.rejects(u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [{ column_name: 'a', data_type: 'INT', is_primary_key: 0 }] })), e => e.status === 400 && !e.message.startsWith('库里现有的'));   // 请求里带了就不加前缀
    });
    // S6：边界放行
    for (const [label, ods, check] of [
        ['NVARCHAR + max_length -1', { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR', max_length: -1 })] }, ddl => ddl.includes('NVARCHAR(MAX)')],
        ['VARCHAR + max_length 8000', { source_columns_snapshot: [snapCol({ data_type: 'VARCHAR', max_length: 8000 })] }, ddl => ddl.includes('VARCHAR(8000)')],
        ['VARBINARY(MAX) 不带 max_length', { source_columns_snapshot: [snapCol({ data_type: 'VARBINARY(MAX)' })] }, ddl => ddl.includes('VARBINARY(MAX)') && ddl.includes('[c1]')],
        ['varchar(50) 带括号不要求 max_length', { source_columns_snapshot: [snapCol({ data_type: 'varchar(50)' })] }, ddl => ddl.includes('VARCHAR(50)')],
        ['precision 为 null', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', precision: null, scale: null })] }, ddl => ddl.includes('DECIMAL(18, 0)')],
        ['column_notes 为空对象且没有快照', { column_notes: {} }, ddl => ddl.includes('-- TODO: 从源表')],
        ['说明恰 500 字', { source_columns_snapshot: [snapCol()], column_notes: { c1: long(500, '说') } }, ddl => ddl.includes(long(500, '说'))],
        ['各键取上界', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', max_length: 2147483647, precision: 38, scale: 0, is_nullable: 'NO', is_identity: true, column_comment: long(2048), source_data_type: long(70000) })] }, ddl => ddl.includes('DECIMAL(38, 0)') && ddl.includes('[c1]') && ddl.includes(long(2048))],
        ['说明只含空白也放行（等于没写）', { source_columns_snapshot: [snapCol({ column_comment: '源注释' })], column_notes: { c1: '   ' } }, ddl => ddl.includes('-- 源注释')],
        // —— R1 放行补齐 ——
        ['float + precision 53（SQL Server 源的真实回包）', { source_columns_snapshot: [snapCol({ data_type: 'float', precision: 53 })] }, ddl => /\[c1\]\s+FLOAT\s/.test(ddl)],
        ['int + precision 10 scale 0', { source_columns_snapshot: [snapCol({ data_type: 'int', precision: 10, scale: 0 })] }, ddl => /\[c1\]\s+INT\s/.test(ddl)],
        ['real + precision 24', { source_columns_snapshot: [snapCol({ data_type: 'real', precision: 24 })] }, ddl => /\[c1\]\s+REAL\s/.test(ddl)],
        ['不带括号的 DECIMAL + precision null', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', precision: null })] }, ddl => ddl.includes('DECIMAL(18, 0)')],
        ['不带括号的 DECIMAL + precision 38 scale 38', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', precision: 38, scale: 38 })] }, ddl => ddl.includes('DECIMAL(38, 38)')],
        ['不带括号的 DECIMAL 不给精度 + scale 18', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL', scale: 18 })] }, ddl => ddl.includes('DECIMAL(18, 18)')],
        ['NVARCHAR + max_length 4000', { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR', max_length: 4000 })] }, ddl => ddl.includes('NVARCHAR(4000)')],
        ['NVARCHAR(MAX)', { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR(MAX)' })] }, ddl => ddl.includes('NVARCHAR(MAX)')],
        ['DATETIME2(7)', { source_columns_snapshot: [snapCol({ data_type: 'DATETIME2(7)' })] }, ddl => ddl.includes('DATETIME2(7)')],
        ['FLOAT(53)', { source_columns_snapshot: [snapCol({ data_type: 'FLOAT(53)' })] }, ddl => ddl.includes('FLOAT(53)')],
        ['DECIMAL(38,38) 带括号', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(38,38)' })] }, ddl => ddl.includes('DECIMAL(38,38)')],
        ['timestamp → 脚本里是 BINARY(8)', { source_columns_snapshot: [snapCol({ data_type: 'timestamp' })] }, ddl => ddl.includes('BINARY(8)') && !/\bTIMESTAMP\b/.test(ddl)],
        ['rowversion → 脚本里是 BINARY(8)', { source_columns_snapshot: [snapCol({ data_type: 'rowversion' })] }, ddl => ddl.includes('BINARY(8)') && !/ROWVERSION/.test(ddl)],
        ['varbinary + max_length 50 → 脚本里是 VARBINARY(50)', { source_columns_snapshot: [snapCol({ data_type: 'varbinary', max_length: 50 })] }, ddl => ddl.includes('VARBINARY(50)')],
        ['varbinary + max_length -1 → 脚本里是 VARBINARY(MAX)', { source_columns_snapshot: [snapCol({ data_type: 'varbinary', max_length: -1 })] }, ddl => ddl.includes('VARBINARY(MAX)')],
        ['binary + max_length 16 → 脚本里是 BINARY(16)', { source_columns_snapshot: [snapCol({ data_type: 'binary', max_length: 16 })] }, ddl => ddl.includes('BINARY(16)')],
        ['sql_variant + max_length 0（不带长度的类型回 0）', { source_columns_snapshot: [snapCol({ data_type: 'sql_variant', max_length: 0 })] }, ddl => /\[c1\]\s+SQL_VARIANT\s/.test(ddl)],
        ['max_length 为 0 对不读长度的类型合法（int）', { source_columns_snapshot: [snapCol({ data_type: 'int', max_length: 0 })] }, ddl => /\[c1\]\s+INT\s/.test(ddl)],
        ['DATETIME2(0) 放行', { source_columns_snapshot: [snapCol({ data_type: 'DATETIME2(0)' })] }, ddl => ddl.includes('DATETIME2(0)')],
        ['DECIMAL(10,0) 放行', { source_columns_snapshot: [snapCol({ data_type: 'DECIMAL(10,0)' })] }, ddl => ddl.includes('DECIMAL(10,0)')],
        ['column_comment 恰 2048 字', { source_columns_snapshot: [snapCol({ column_comment: long(2048, '甲') })] }, ddl => ddl.includes(long(2048, '甲'))],
        ['主键列是 INT 且不可空', { source_columns_snapshot: [snapCol({ is_primary_key: 1, is_nullable: 'NO' })] }, ddl => ddl.includes('PRIMARY KEY CLUSTERED ([c1])')],
        ['主键列是 VARCHAR(100) 且不可空', { source_columns_snapshot: [snapCol({ is_primary_key: true, is_nullable: 'NO', data_type: 'VARCHAR(100)' })] }, ddl => ddl.includes('PRIMARY KEY CLUSTERED ([c1])')],
        ['列名与审计字段只是前缀相同', { source_columns_snapshot: [snapCol({ column_name: 'dw_load_ts2' })] }, ddl => ddl.includes('[dw_load_ts2]')],
        ['列名大小写不同但本来就是不同名字（a / b）', { source_columns_snapshot: [snapCol({ column_name: 'A' }), snapCol({ column_name: 'b' })] }, ddl => ddl.includes('[A]') && ddl.includes('[b]')]
    ]) await unit(`save: C4a S6 放行 ${label}`, async u => {
        const id = await u.insertModel(odsRow('s6')); const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, ods));
        assert.equal(r.status, 200); assert.equal(r.body.unchanged, false); assert.equal(r.body.config_rev, 2); assert(check((await currentScripts(u, id)).ddl), '建表脚本不符预期');
    });
    await unit('save: C4a S6 放行带未知键，保存后仍在 config_snapshot 里（顶层与列级各一个）', async u => {
        const id = await u.insertModel(odsRow('s6u')); const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ future_key: 'kept' })], note_for_later: { a: 1 } }));
        assert.equal(r.status, 200); const snap = JSON.parse((await u.get('SELECT config_snapshot FROM model_versions')).config_snapshot).ods_config;
        assert.equal(snap.source_columns_snapshot[0].future_key, 'kept'); assert.deepEqual(snap.note_for_later, { a: 1 });
    });
    await unit('save: C4a S6 放行恰 1021 列（上限），脚本里有第一列与最后一列', async u => {
        const id = await u.insertModel(odsRow('s6w')); const cols = Array.from({ length: MAX_SOURCE_COLUMNS }, (_, i) => snapCol({ column_name: 'col_' + i }));
        assert.equal(MAX_SOURCE_COLUMNS, 1021);
        const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: cols })); assert.equal(r.status, 200);
        const { ddl } = await currentScripts(u, id); assert(ddl.includes('[col_0]') && ddl.includes('[col_1020]') && !ddl.includes('[col_1021]'));
    });
    await unit('save: C4a S6 放行带换行的 column_comment：保存成功，脚本里没有多出独占一行的 GO，换行变成空格', async u => {
        const dirty = await u.insertModel(odsRow('s6g1')), clean = await u.insertModel(odsRow('s6g2')); const svc = u.service().lifecycle;
        assert.equal((await svc.saveVersion(odsSave(dirty, 1, { source_columns_snapshot: [snapCol({ column_comment: '头一行\nGO\r\n尾一行\t制表' })] }))).status, 200);
        assert.equal((await svc.saveVersion(odsSave(clean, 1, { source_columns_snapshot: [snapCol({ column_comment: '头一行 GO 尾一行 制表' })] }))).status, 200);
        const a = (await currentScripts(u, dirty)).ddl, b = (await currentScripts(u, clean)).ddl;
        assert(goLines(b) > 0); assert.equal(goLines(a), goLines(b)); assert(a.includes('-- 头一行 GO 尾一行 制表') && a.includes("@value=N'头一行 GO 尾一行 制表'"));
        assert.equal(JSON.parse((await u.get('SELECT ods_config FROM data_models WHERE id=?', [dirty])).ods_config).source_columns_snapshot[0].column_comment, '头一行\nGO\r\n尾一行\t制表', '库里存的快照仍是原文，清洗只发生在生成脚本时');
    });
    // R2：类型表按行补边界拒绝（表驱动）。每行 = [data_type, 额外键, 该行特有的原因文字]。
    for (const [dt, extra, pattern] of [
        ['CHAR(8001)', {}, /类型 CHAR 括号内必须是 1 到 8000/], ['NCHAR(4001)', {}, /类型 NCHAR 括号内必须是 1 到 4000/], ['NCHAR(MAX)', {}, /类型 NCHAR 括号内不能写 MAX/],
        ['BINARY(8001)', {}, /类型 BINARY 括号内必须是 1 到 8000/], ['BINARY(MAX)', {}, /类型 BINARY 括号内不能写 MAX/], ['BINARY(0)', {}, /类型 BINARY 括号内必须是 1 到 8000/],
        ['VARBINARY(8001)', {}, /类型 VARBINARY 括号内必须是 1 到 8000 或 MAX/],
        ['TIME(8)', {}, /类型 TIME 括号内必须是 0 到 7/], ['DATETIMEOFFSET(8)', {}, /类型 DATETIMEOFFSET 括号内必须是 0 到 7/],
        ['FLOAT(0)', {}, /类型 FLOAT 括号内必须是 1 到 53/], ['DECIMAL(0)', {}, /类型 DECIMAL 括号内必须是 1 到 38/], ['NUMERIC(39)', {}, /类型 NUMERIC 括号内必须是 1 到 38/],
        ['CHAR', { max_length: 8001 }, /类型 CHAR 需要 max_length 为 1 到 8000/], ['NCHAR', { max_length: 4001 }, /类型 NCHAR 需要 max_length 为 1 到 4000/], ['BINARY', { max_length: 8001 }, /类型 BINARY 需要 max_length 为 1 到 8000/]
    ]) await unit(`save: C4a S5 类型表边界拒绝 ${dt}${Object.keys(extra).length ? ' + max_length ' + extra.max_length : ''}`, async u => {
        const id = await u.insertModel(odsRow('s5t')); const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ data_type: dt, ...extra })] })), rejected(pattern, 'c1'));
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('save: C4a S6 放行很长的 source_data_type（长 enum 原始类型串 5000 字），保存后原样在 config_snapshot 里', async u => {
        const id = await u.insertModel(odsRow('s6e')); const raw = "enum(" + Array.from({ length: 1000 }, (_, i) => `'值${i}'`).join(',') + ')';
        assert(raw.length > 4000);
        const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR', max_length: 50, source_data_type: raw })] })); assert.equal(r.status, 200);
        assert.equal(JSON.parse((await u.get('SELECT config_snapshot FROM model_versions')).config_snapshot).ods_config.source_columns_snapshot[0].source_data_type, raw);
        const five = await u.insertModel(odsRow('s6e5')); const r5 = await u.service().lifecycle.saveVersion(odsSave(five, 1, { source_columns_snapshot: [snapCol({ source_data_type: long(5000) })] })); assert.equal(r5.status, 200);
    });
    // R2：主键列是大对象 / MAX 形态 → 保存成功、脚本不建主键、第一行是注意（括号里是该列列名）
    const pkNotice = names => `-- 注意: 源表主键含大对象或 MAX 类型的列（${names}），SQL Server 不能在这类列上建主键；本脚本未生成主键约束。`;
    for (const [label, doc] of [
        ['NVARCHAR + max_length -1', { data_type: 'NVARCHAR', max_length: -1 }], ['VARCHAR(MAX)', { data_type: 'VARCHAR(MAX)' }],
        ['VARBINARY + max_length -1', { data_type: 'VARBINARY', max_length: -1 }], ['TEXT', { data_type: 'TEXT' }]
    ]) await unit(`save: C4a S6 放行 主键列是 ${label}：脚本不建主键，首行是注意`, async u => {
        const id = await u.insertModel(odsRow('s6k')); const snap = [snapCol({ is_primary_key: 1, is_nullable: 'NO', ...doc })];
        const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: snap })); assert.equal(r.status, 200);
        const { ddl } = await currentScripts(u, id);
        assert(!ddl.includes('PRIMARY KEY'), '不应建主键'); assert.equal(ddl.split('\n')[0], pkNotice('[c1]'));
        assert.equal(JSON.parse((await u.get('SELECT ods_config FROM data_models WHERE id=?', [id])).ods_config).source_columns_snapshot[0].is_primary_key, 1, '库里存的快照仍标主键，不建主键只发生在生成脚本时');
    });
    await unit('save: C4a S6 放行 复合主键（INT + NVARCHAR -1 都标主键）：脚本没有 PRIMARY KEY，注意里只列大文本那一列', async u => {
        const id = await u.insertModel(odsRow('s6c'));
        const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ column_name: 'id', is_primary_key: 1, is_nullable: 'NO' }), snapCol({ column_name: 'doc', data_type: 'NVARCHAR', max_length: -1, is_primary_key: true, is_nullable: 'NO' })] })); assert.equal(r.status, 200);
        const { ddl } = await currentScripts(u, id); assert(!ddl.includes('PRIMARY KEY')); assert.equal(ddl.split('\n')[0], pkNotice('[doc]'));
    });
    await unit('save: C4a S6 对照：两列普通主键仍建 PRIMARY KEY CLUSTERED ([a], [b])，首行不是注意', async u => {
        const id = await u.insertModel(odsRow('s6p'));
        const r = await u.service().lifecycle.saveVersion(odsSave(id, 1, { source_columns_snapshot: [snapCol({ column_name: 'a', is_primary_key: 1, is_nullable: 'NO' }), snapCol({ column_name: 'b', data_type: 'VARCHAR(50)', is_primary_key: 1, is_nullable: 'NO' })] })); assert.equal(r.status, 200);
        const { ddl } = await currentScripts(u, id); assert(ddl.includes('PRIMARY KEY CLUSTERED ([a], [b])')); assert(!ddl.split('\n')[0].startsWith('-- 注意: 源表主键含大对象'));
    });
    // R3 / codex H1：经保存链走「列带自有 __proto__ 键」的输入（必须用 JSON.parse 造，字面量写法造不出自有键）。
    //   保存成功或被校验拒绝都可以；若成功，包里的建表脚本不得含 39 与 DROP TABLE x。实际走的是哪一条会在日志里打出一行「S8 实际结果：…」。
    await unit('save: C4a S8 列带自有键 __proto__（precision 39、scale 夹带语句）经保存链：被拒绝或保存成功都可以，但成功时脚本里没有 39 与 DROP TABLE x', async u => {
        const id = await u.insertModel(odsRow('s8')); const svc = u.service().lifecycle;
        const column = '{"column_name":"amt","data_type":"DECIMAL","is_primary_key":0,"is_nullable":"YES","__proto__":{"precision":39,"scale":"0); DROP TABLE x; --","column_comment":"继承来的注释","is_identity":1}}';
        const ods = JSON.parse(`{"source_columns_snapshot":[${column}]}`);
        assert(Object.prototype.hasOwnProperty.call(ods.source_columns_snapshot[0], '__proto__'), '造出来的列必须带自有 __proto__ 键');
        let outcome;
        try { const r = await svc.saveVersion(odsSave(id, 1, ods)); outcome = { status: r.status, body: r.body }; } catch (e) { outcome = { status: e.status, code: e.code, message: e.message }; }
        assert([200, 400].includes(outcome.status), JSON.stringify(outcome));
        if (outcome.status === 200) {
            const { ddl } = await currentScripts(u, id);
            // 2026-11-29（#121 C5a 验收时发现偶发红）：原来写的是 !ddl.includes('39')，表名等别处碰巧带「39」就会误红；改成只看列定义里有没有继承来的精度 39（下一条再钉实际精度是 18, 0）
            assert(!/DECIMAL\s*\(\s*39\b/i.test(ddl) && !/\(\s*39\s*,/.test(ddl) && !ddl.includes('DROP TABLE x') && !ddl.includes('继承来的注释'), '保存成功时脚本里不得含继承来的内容');
            assert(/\[amt\]\s+DECIMAL\(18, 0\)\s/.test(ddl), '列定义应是 DECIMAL(18, 0)');
            console.log('C4a S8 实际结果：保存成功（200），脚本里没有继承来的内容');
        } else {
            assert.equal(outcome.code, 'MC_SAVE_CONFIG_INVALID');
            console.log(`C4a S8 实际结果：校验拒绝（400 ${outcome.code}）：${outcome.message}`);
        }
    });
    // S7：拒绝零写入（已有一个带快照的版本，再提交非法的）
    await unit('save: C4a S7 拒绝后 config_rev / ods_config / 版本包数量都没变', async u => {
        const id = await u.insertModel(odsRow('s7')); const svc = u.service().lifecycle;
        assert.equal((await svc.saveVersion(odsSave(id, 1, { source_columns_snapshot: twoColumns(), column_notes: { id: '甲' } }))).status, 200);
        const m0 = await u.get('SELECT config_rev, ods_config, current_package_id FROM data_models WHERE id=?', [id]); const n0 = (await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, whole = await u.state(); u.clear();
        await assert.rejects(svc.saveVersion(odsSave(id, 2, { source_columns_snapshot: [snapCol({ data_type: 'NVARCHAR' })], column_notes: { c1: '乙' } })), rejected(/类型 NVARCHAR 需要 max_length/, 'c1'));
        const m1 = await u.get('SELECT config_rev, ods_config, current_package_id FROM data_models WHERE id=?', [id]);
        assert.equal(m1.config_rev, m0.config_rev); assert.equal(m1.ods_config, m0.ods_config); assert.equal(m1.current_package_id, m0.current_package_id);
        assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, n0); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), whole);
    });
}

function removePrivateTree(root) {
    const rel = path.relative(os.tmpdir(), path.resolve(root)); if (rel.startsWith('..') || path.isAbsolute(rel) || !rel.startsWith('mc-save-unit-')) throw new Error('拒绝清理非本轮私有目录');
    const walk = dir => { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const file = path.join(dir, e.name); if (fs.lstatSync(file).isSymbolicLink()) throw new Error('私有目录出现联接'); if (e.isDirectory()) walk(file); else fs.unlinkSync(file); } fs.rmdirSync(dir); };
    walk(root); assert.equal(fs.existsSync(root), false);
}
async function crashCheck() {
    await check('save: 包INSERT后进程崩溃、重开无半包并可再保存', async () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-save-unit-')); const inner = path.join(root, '中文 单元'); fs.mkdirSync(inner); const file = path.join(inner, 'state.db'); const nonce = crypto.randomBytes(16).toString('hex');
        let u = await openUnitDb({ file, nonce }); const id = await u.insertModel(); await u.close();
        const r = spawnSync(process.execPath, [path.join(__dirname, 'lib/mc-save-crash-child.js'), file, nonce, String(id)], { encoding: 'utf8', timeout: 30000, windowsHide: true }); assert.equal(r.status, 86, r.stderr); assert(r.stdout.includes('CRASH_AFTER_PACKAGE_INSERT'), '必须真实插入包后才模拟崩溃');
        u = await openUnitDb({ file, nonce, initialize: false });
        try { const m = await u.get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.config_rev, 1); assert.equal(m.current_package_id, null); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 0); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 0); assert.equal((await u.service().lifecycle.saveVersion(input(id))).status, 200); } finally { await u.close(); }
        removePrivateTree(root);
    });
}
async function httpChecks() {
    const db = await fx.openInstanceDb(fx.DB_PATH), ids = [];
    const run = (s, p = []) => new Promise((resolve, reject) => db.run(s, p, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const get = (s, p = []) => new Promise((resolve, reject) => db.get(s, p, (e, r) => e ? reject(e) : resolve(r)));
    const prefix = 'mcsv' + process.pid.toString(36) + crypto.randomBytes(3).toString('hex'); const token = await fx.signAs(1), other = await fx.signAs(2);
    async function model(layer = 'DWD', mode = 'custom') { const r = await run("INSERT INTO data_models (table_name, table_comment, layer, status, config_mode, update_cycle, tech_owner, created_by_id, source_system, source_table) VALUES (?, '保存测试', ?, 'CREATED', ?, 'df', 'other_owner', 999999, 'SYS', 'src')", [prefix + '_' + ids.length + '_df', layer, mode]); ids.push(r.lastID); return r.lastID; }
    const save = (id, body, tok = token) => fx.apiCall('POST', `/api/models/${id}/save-version`, tok, body);
    const probeFile = path.join(testEnv.env().dataDir, PROBE_LOG_FILE), offset = fs.statSync(probeFile).size;
    try {
        await check('HTTP: custom保存 / unchanged / 脚本变化 / GET核对', async () => {
            const id = await model(); const a = await save(id, { expected_config_rev: 1, config: {}, scripts: { 'a.SQL': '中文\r\nSELECT 1' } }); assert.equal(a.status, 200, JSON.stringify(a.body)); assert.equal(a.body.config_rev, 2);
            const p = await get('SELECT * FROM model_versions WHERE id=?', [a.body.current_package_id]); assert.equal(p.config_hash, C.sha256(p.config_snapshot)); assert.equal(JSON.parse(p.scripts)[0].content, '中文\r\nSELECT 1');
            const same = await save(id, { expected_config_rev: 2, config: {}, scripts: { 'a.SQL': '中文\r\nSELECT 1' } }); assert.equal(same.body.unchanged, true); assert.equal(same.body.current_package_id, p.id);
            const next = await save(id, { expected_config_rev: 2, config: {}, scripts: { 'a.SQL': 'SELECT 2' } }); assert.equal(next.body.config_rev, 3); const row = await fx.apiCall('GET', `/api/models/${id}`, token); assert.equal(row.body.current_package_id, next.body.current_package_id);
        });
        await check('HTTP: L-2新custom空集合或缺scripts均400，零模型 / 包 / 历史变化', async () => { const id = await model(), before = await get('SELECT * FROM data_models WHERE id=?', [id]); for (const body of [{ expected_config_rev: 1, config: {}, scripts: {} }, { expected_config_rev: 1, config: {} }]) { const r = await save(id, body); assert.equal(r.status, 400); assert.equal(r.body.code, 'MC_CUSTOM_SCRIPTS_INVALID'); assert.deepEqual(await get('SELECT * FROM data_models WHERE id=?', [id]), before); assert.equal((await get('SELECT COUNT(*) n FROM model_versions WHERE model_id=?', [id])).n, 0); assert.equal((await get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [id])).n, 0); } });
        for (const layer of ['DIM', 'DWD']) await check(`HTTP: ${layer} 标准保存与漏时间戳再保存`, async () => { const id = await model(layer, 'standard'); const cfg = layer === 'DIM' ? dimConfig() : dwdConfig(); const a = await save(id, { expected_config_rev: 1, config: { dim_config: cfg } }); assert.equal(a.status, 200, JSON.stringify(a.body)); const b = await save(id, { expected_config_rev: 2, config: { dim_config: cfg } }); assert.equal(b.body.unchanged, true); });
        await check('HTTP #240③：非 _df 的 DWD 开追踪推名同主表，400 且主表、伴生集合、版本、历史零变化', async () => {
            const id = await model('DWD', 'standard');
            await run('UPDATE data_models SET table_name=? WHERE id=?', [prefix + '_no_suffix', id]);
            const cfg = dwdConfig();
            const first = await save(id, { expected_config_rev: 1, config: { dim_config: cfg } });
            assert.equal(first.status, 200);
            const all = (sql, params) => new Promise((resolve, reject) => db.all(sql, params, (e, rows) => e ? reject(e) : resolve(rows)));
            const state = async () => ({
                models: await all('SELECT * FROM data_models WHERE id=? OR companion_of=? ORDER BY id', [id, id]),
                versions: await all('SELECT * FROM model_versions WHERE model_id IN (SELECT id FROM data_models WHERE id=? OR companion_of=?) ORDER BY id', [id, id]),
                history: await all('SELECT * FROM model_change_logs WHERE model_id IN (SELECT id FROM data_models WHERE id=? OR companion_of=?) ORDER BY id', [id, id])
            });
            const before = await state();
            assert.equal(before.models.length, 1);
            assert(before.versions.length && before.history.length);
            cfg.dwdConfig.changeTracking = { enabled: true };
            const res = await save(id, { expected_config_rev: before.models[0].config_rev, config: { dim_config: cfg } });
            assert.equal(res.status, 400);
            assert.equal(res.body.code, 'MC_COMPANION_SAME_NAME');
            assert.deepEqual(await state(), before);
        });
        await check('HTTP: 非管理员创建者 / 技术负责人可保存，非负责人publisher不可保存', async () => {
            const user = await get('SELECT id, username, display_name, role FROM users WHERE id=3'); const publisher = await get('SELECT id, role FROM users WHERE id=7'); assert.equal(user.role, 'user'); assert.equal(publisher.role, 'publisher'); const userToken = await fx.signAs(user.id), publisherToken = await fx.signAs(publisher.id);
            const creator = await model(); await run('UPDATE data_models SET created_by_id=? WHERE id=?', [user.id, creator]); assert.equal((await save(creator, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }, userToken)).status, 200);
            const owner = await model(); await run('UPDATE data_models SET tech_owner=? WHERE id=?', [user.display_name || user.username, owner]); assert.equal((await save(owner, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }, userToken)).status, 200);
            const notOwner = await model(); assert.equal((await save(notOwner, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }, publisherToken)).status, 403); assert.equal((await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [notOwner])).n, 0);
        });
        await check('HTTP: 非负责人403 / stale409 / 404 / 参数400零残留', async () => { const id = await model(); const before = await get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal((await save(id, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }, other)).status, 403); assert.equal((await save(id, { expected_config_rev: 9, config: {} })).status, 409); assert.equal((await save(999999999, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } })).status, 404); assert.equal((await save(id, { expected_config_rev: '1', config: {} })).status, 400); assert.deepEqual(await get('SELECT * FROM data_models WHERE id=?', [id]), before); assert.equal((await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [id])).n, 0); });
        await check('HTTP: custom Windows设备名400', async () => { const id = await model(); assert.equal((await save(id, { expected_config_rev: 1, config: {}, scripts: { 'CON.backup.sql': 'x' } })).status, 400); assert.equal((await get('SELECT config_rev FROM data_models WHERE id=?', [id])).config_rev, 1); });
        await check('HTTP #241: source_system / source_table 不合法一律 400 MC_SAVE_CONFIG_INVALID 且零模型 / 包 / 历史变化；合法值与「与现值相同」照常保存', async () => {
            const id = await model(), snap = async () => JSON.stringify([await get('SELECT * FROM data_models WHERE id=?', [id]), (await get('SELECT COUNT(*) n FROM model_versions WHERE model_id=?', [id])).n, (await get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [id])).n]); const before = await snap();
            for (const [label, cp] of CTRL_CASES) for (const [key, msg] of [['source_system', SYS_MSG], ['source_table', SRC_MSG]]) {
                const r = await save(id, { expected_config_rev: 1, config: { [key]: ctrlText(cp) }, scripts: { 'unit.sql': 'SELECT 1' } }); assert.equal(r.status, 400, key + label); assert.equal(r.body.code, 'MC_SAVE_CONFIG_INVALID', key + label); assert.equal(r.body.error, msg, key + label); assert.equal(await snap(), before, key + label + ' 零写入');
            }
            for (const value of ['a.b.c', '[t]', "t'x", 't;x', 't--x']) { const r = await save(id, { expected_config_rev: 1, config: { source_table: value }, scripts: { 'unit.sql': 'SELECT 1' } }); assert.equal(r.status, 400, value); assert.equal(r.body.code, 'MC_SAVE_CONFIG_INVALID', value); assert.equal(await snap(), before, value + ' 零写入'); }
            const ok = await save(id, { expected_config_rev: 1, config: { source_system: '内部系统 (BMS)-一期', source_table: 'dbo.内部交易客户' }, scripts: { 'unit.sql': 'SELECT 1' } }); assert.equal(ok.status, 200, JSON.stringify(ok.body));
            const m = await get('SELECT source_system, source_table FROM data_models WHERE id=?', [id]); assert.equal(m.source_system, '内部系统 (BMS)-一期'); assert.equal(m.source_table, 'dbo.内部交易客户');
            await run('UPDATE data_models SET source_system=? WHERE id=?', [ctrlText(0x0a), id]);   // 直接写库造一行带换行的旧值
            const same = await save(id, { expected_config_rev: 2, config: { source_system: ctrlText(0x0a) }, scripts: { 'unit.sql': 'SELECT 1' } }); assert.equal(same.status, 200, JSON.stringify(same.body));
            const other = await save(id, { expected_config_rev: 3, config: { source_system: ctrlText(0x2029) }, scripts: { 'unit.sql': 'SELECT 2' } }); assert.equal(other.status, 400); assert.equal(other.body.code, 'MC_SAVE_CONFIG_INVALID');
        });
        await check('HTTP R1: 已有版本包的模型发不合法保存（源系统带换行 / 源表名带 DEL）→ 400，该模型全部版本包记录与变更日志记录的内容逐字未变，模型行也未变', async () => {
            const id = await model(), all = (s, p = []) => new Promise((resolve, reject) => db.all(s, p, (e, r) => e ? reject(e) : resolve(r)));
            const first = await save(id, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }); assert.equal(first.status, 200, JSON.stringify(first.body));
            const full = async () => JSON.stringify([await get('SELECT * FROM data_models WHERE id=?', [id]), await all('SELECT * FROM model_versions WHERE model_id=? ORDER BY id', [id]), await all('SELECT * FROM model_change_logs WHERE model_id=? ORDER BY id', [id])]);
            const before = await full(); assert((await all('SELECT id FROM model_versions WHERE model_id=?', [id])).length >= 1, '前提：该模型已有版本包'); assert((await all('SELECT id FROM model_change_logs WHERE model_id=?', [id])).length >= 1, '前提：该模型已有变更日志');
            const cfgRev = (await get('SELECT config_rev FROM data_models WHERE id=?', [id])).config_rev;
            for (const [key, cp, msg] of [['source_system', 0x0a, SYS_MSG], ['source_system', 0x00, SYS_MSG], ['source_table', 0x7f, SRC_MSG]]) {
                const r = await save(id, { expected_config_rev: cfgRev, config: { [key]: ctrlText(cp) }, scripts: { 'unit.sql': 'SELECT 2' } });
                assert.equal(r.status, 400, key + cp); assert.equal(r.body.code, 'MC_SAVE_CONFIG_INVALID', key + cp); assert.equal(r.body.error, msg, key + cp); assert.equal(await full(), before, key + cp + '：版本包与变更日志记录须逐字未变');
            }
        });
        await check('HTTP: 双保存并发只一成功且无多包', async () => { const id = await model(); const rs = await Promise.allSettled([save(id, { expected_config_rev: 1, config: {}, scripts: { 'a.sql': '1' } }), save(id, { expected_config_rev: 1, config: {}, scripts: { 'a.sql': '2' } })]); assert(rs.every(r => r.status === 'fulfilled')); assert.deepEqual(rs.map(r => r.value.status).sort(), [200, 409]); assert.equal((await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [id])).n, 1); });
        await check('HTTP: 保存与删除真并发只出现串行结果', async () => { const id = await model(); const rs = await Promise.allSettled([save(id, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }), fx.apiCall('DELETE', `/api/models/${id}`, token, { force: true })]); assert(rs.every(r => r.status === 'fulfilled')); const [s, d] = rs.map(r => r.value); assert.equal(d.status, 200); assert([200, 404].includes(s.status)); const row = await get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(row.is_deleted, 1); assert.equal(row.config_rev, s.status === 200 ? 2 : 1); assert.equal((await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [id])).n, s.status === 200 ? 1 : 0); });
        await check('HTTP: 保存与恢复真并发无半包', async () => { const id = await model(); await run('UPDATE data_models SET is_deleted=1 WHERE id=?', [id]); const rs = await Promise.allSettled([save(id, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }), fx.apiCall('POST', `/api/models/${id}/restore`, token, {})]); assert(rs.every(r => r.status === 'fulfilled')); const [s, r] = rs.map(r => r.value); assert.equal(r.status, 200); assert([404, 409].includes(s.status)); const row = await get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(row.is_deleted, 0); assert.equal(row.config_rev, 2); assert.equal((await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [id])).n, 0); });
        await check('HTTP: 保存与另名注册真并发各自单事务成功', async () => { const id = await model(), name = prefix + '_registered_df'; const rs = await Promise.allSettled([save(id, { expected_config_rev: 1, config: {}, scripts: { 'unit.sql': 'SELECT 1' } }), fx.apiCall('POST', '/api/models', token, { layer: 'DWD', table_name: name, table_comment: '并发注册', config_mode: 'custom' })]); assert(rs.every(r => r.status === 'fulfilled')); const [s, r] = rs.map(r => r.value); assert.equal(s.status, 200); assert.equal(r.status, 200, JSON.stringify(r.body)); const own = await get('SELECT * FROM data_models WHERE table_name=?', [name]); assert.equal(own.id, r.body.id); ids.push(own.id); assert.equal(own.config_rev, 1); assert.equal((await get('SELECT COUNT(*) AS n FROM model_versions WHERE model_id=?', [id])).n, 1); });
        await check('HTTP: 正常保存场景的真实探针日志无待入锁或违规', async () => {
            const lines = fs.readFileSync(probeFile).subarray(offset).toString('utf8').split('\n').filter(Boolean).map(line => JSON.parse(line));
            assert.equal(lines.filter(line => line.kind === 'violation' || line.kind === 'pending').length, 0);
        });
    } finally {
        const extra = await new Promise((resolve, reject) => db.all('SELECT id FROM data_models WHERE instr(table_name, ?) = 1', [prefix], (e, rows) => e ? reject(e) : resolve(rows))); for (const row of extra) if (!ids.includes(row.id)) ids.push(row.id);
        for (const id of ids) { await run('DELETE FROM model_change_logs WHERE model_id=?', [id]); await run('DELETE FROM model_versions WHERE model_id=?', [id]); await run('DELETE FROM data_models WHERE id=?', [id]); }
        await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
    }
}
async function main() {
    await fx.ready();
    try { await unitChecks(); if (!process.argv.includes('--unit-only')) { await crashCheck(); await httpChecks(); } } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-save-version-http PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) {} process.exitCode = 1; });

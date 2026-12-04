'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), acorn = require('acorn');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const { openUnitDb, input: saveInput, admin } = require('./lib/mc-save-test-core');
const { seedCurrentPackage } = require('./lib/mc-version-fixture');
const { createPublishService } = require('../routes/model-center/publish');
const codec = require('../routes/model-center/version-codec');
const { evaluateOnlineGate } = require('../routes/model-center/online-gate');
const { evaluateAcceptance } = require('../routes/model-center/acceptance');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');
let canOperateModel, pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
async function unit(name, fn) { await check(name, async () => { const u = await openUnitDb(); try { await fn(u); } finally { await u.close(); } }); }
function loadPolicy() { const src = fs.readFileSync(path.join(__dirname, '../server.js'), 'utf8'); const ast = acorn.parse(src, { ecmaVersion: 'latest' }); const ns = ast.body.filter(n => n.type === 'FunctionDeclaration' && n.id.name === 'canOperateModel'); assert.equal(ns.length, 1); canOperateModel = new Function(src.slice(ns[0].start, ns[0].end) + ';return canOperateModel;')(); }
const row = (u, id) => u.get('SELECT * FROM data_models WHERE id=?', [id]);
// 页面从 page-state 的 online_gate.package_acceptance 取的记录集：决定性记录、结构、数据三个编号，去空值、去重（测试里独立写一份，用来给「正确的确认」造请求）
const idsOfFloor = acc => [...new Set([acc.decisiveRecordId, acc.stageDetail?.structure?.id, acc.stageDetail?.data?.id].filter(v => v != null))];
const request = (id, rev = 1, extra = {}) => ({ id, expectedConfigRev: rev, user: admin, userName: 'unit', ackWarn: false, reason: '停用原因', ...extra });
async function record(u, id, extra = {}) { const m = await row(u, id); const r = { rev: m.config_rev, result: 'pass', phase: m.layer === 'ODS' ? null : 'all', time: '2026-11-10 12:00:00', invalidated: 0, ...extra }; return (await u.run('INSERT INTO model_test_records(model_id,config_rev,overall_result,detail_json,test_time,invalidated,total_rows) VALUES(?,?,?,?,?,?,?)', [id, r.rev, r.result, JSON.stringify(r.phase ? { phase: r.phase } : {}), r.time, r.invalidated, 3])).lastID; }
async function fixture(u, patch = {}, withRecord = true) { const id = await u.insertModel({ status: 'DEVELOPING', source_system: null, ...patch }); await seedCurrentPackage(u.run, u.get, id); if (withRecord) await record(u, id); return id; }
function services(u, hooks = {}, extra = {}) { const s = u.service(hooks); return { ...s, pub: createPublishService({ writeLock: s.lock, get: u.get, all: u.all, run: u.run, canOperateModel, logger: { error() {}, info() {} }, ...extra }) }; }
async function units() {
    for (const layer of ['ODS', 'DWD', 'DIM']) await unit('online: ' + layer + '上线真实状态 / 版本 / 包 / 验收证据与历史', async u => {
        const id = await fixture(u, { layer }), before = await row(u, id), pkg = await u.get('SELECT * FROM model_versions'), rec = await u.get('SELECT * FROM model_test_records'); u.clear();
        const r = await services(u).pub.goOnline(request(id)); assert.equal(r.status, 200); const after = await row(u, id); assert.equal(after.status, 'ONLINE'); assert.equal(after.config_rev, 1); assert.equal(after.online_rev, 1); assert.equal(after.online_package_id, pkg.id); assert.equal(after.online_by, 'unit'); assert(after.online_at);
        assert.deepEqual(await u.get('SELECT * FROM model_versions'), pkg); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert(!u.trace.some(x => /WHERE id=\? AND companion_of=\?/.test(x.sql)));
        const log = await u.get('SELECT * FROM model_change_logs'); assert.equal(log.action, 'STATUS_CHANGE'); assert.equal(log.change_type, 'go_online'); assert.deepEqual(JSON.parse(log.before_value).model, before); const val = JSON.parse(log.after_value); assert.deepEqual(val.model, after); assert.equal(val.package_id, pkg.id); assert.deepEqual(val.acceptance_record_ids, [rec.id]); assert.equal(val.ack_warn, false);
    });
    for (const [label, patch, user, expected, code] of [
        ['deleted', { is_deleted: 1 }, admin, 1, 'MC_MODEL_NOT_FOUND'], ['companion', { companion_of: 9 }, admin, 1, 'COMPANION_MANAGED_BY_PARENT'], ['ADS', { layer: 'ADS' }, admin, 1, 'LAYER_NOT_SUPPORTED'],
        ['stale expected', {}, admin, 8, 'CONFIG_REV_STALE'], ['creator only', { created_by_id: 2 }, { id: 2, role: 'user', display_name: 'other' }, 1, 'MC_PUBLISH_FORBIDDEN'], ['viewer owner', { tech_owner: 'viewer' }, { id: 2, role: 'viewer', display_name: 'viewer' }, 1, 'MC_PUBLISH_FORBIDDEN']]) await unit('precheck: ' + label + '零事务零写', async u => {
        const id = await u.insertModel(patch), before = await u.state(); u.clear(); await assert.rejects(services(u).pub.goOnline(request(id, expected, { user })), e => e.code === code); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    for (const kind of ['missing', 'stale', 'legacy_task', 'migration_legacy_files']) await unit('package: ' + kind + '在already_online之前拒绝', async u => {
        const id = await u.insertModel({ status: 'ONLINE', online_rev: 1 }); if (kind !== 'missing') await seedCurrentPackage(u.run, u.get, id, { origin: kind === 'stale' ? 'migration_files' : kind }); if (kind === 'stale') await u.run("UPDATE data_models SET source_table='changed' WHERE id=?", [id]); const before = await u.state(); u.clear();
        await assert.rejects(services(u).pub.goOnline(request(id)), e => e.code === 'PACKAGE_MISSING_OR_STALE'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    for (const [result, ack, code] of [['warn', false, 'MC_ACK_WARN_REQUIRED'], ['fail', false, 'MC_ACCEPTANCE_REQUIRED'], ['none', false, 'MC_ACCEPTANCE_REQUIRED'], ['partial', false, 'MC_ACCEPTANCE_REQUIRED']]) await unit('gate: ' + result + '拒绝零事务', async u => {
        const id = await fixture(u, {}, false); if (result !== 'none') await record(u, id, { result: result === 'partial' ? 'pass' : result, phase: result === 'partial' ? 'structure' : 'all' }); const before = await u.state(); u.clear();
        await assert.rejects(services(u).pub.goOnline(request(id, 1, { ackWarn: ack })), e => e.code === code && e.extra.state === result); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    await unit('gate: warn确认后上线且记录ack与决定记录id', async u => { const id = await fixture(u, {}, false); const rid = await record(u, id, { result: 'warn' }); assert.equal((await services(u).pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: [rid] }))).status, 200); const log = JSON.parse((await u.get('SELECT after_value FROM model_change_logs')).after_value); assert.equal(log.ack_warn, true); assert.deepEqual(log.acceptance_record_ids, [rid]); });
    // W1：上线确认提醒时必须带上所确认的记录集，服务端与自己当前算出的记录集按集合比对。
    const warnPair = async u => { const id = await fixture(u, { layer: 'DWD' }, false); const s = await record(u, id, { phase: 'structure', time: '2026-11-10 12:00:00' }); const d = await record(u, id, { result: 'warn', phase: 'data', time: '2026-11-10 12:05:00' }); return { id, s, d }; };
    for (const [label, pick] of [['不带', () => undefined], ['带错（一项不存在）', (s, d) => [s, d + 100]], ['少一个', (s) => [s]], ['多一个', (s, d) => [s, d, d + 1]], ['空数组', () => []], ['重复项凑够个数', (s) => [s, s]], ['不是数组', () => String(1)], ['记录编号写成字符串', (s, d) => [String(s), String(d)]]]) await unit('ack records: 需要确认时' + label + ' → 409 MC_ACK_RECORDS_MISMATCH，没上线、没有新历史', async u => {
        const { id, s, d } = await warnPair(u); const before = await u.state(), logs = (await u.get('SELECT COUNT(*) n FROM model_change_logs')).n; u.clear();
        await assert.rejects(services(u).pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: pick(s, d) })), e => e.status === 409 && e.code === 'MC_ACK_RECORDS_MISMATCH' && e.message === '所确认的提醒与当前的验收记录不一致，请重新查看提醒后再确认' && e.extra.ack_warn_required === true && e.extra.state === 'warn');
        assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []); assert.equal((await row(u, id)).status, 'DEVELOPING'); assert.equal((await u.get('SELECT COUNT(*) n FROM model_change_logs')).n, logs);
    });
    await unit('ack records: 带对（顺序打乱）→ 上线，历史里的 acceptance_record_ids 与所带集合相同；附加键与 MC_ACK_WARN_REQUIRED 的 extra 全等', async u => {
        const { id, s, d } = await warnPair(u); const pub = services(u).pub;
        let refused = null; try { await pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: [s] })); } catch (e) { refused = e; } assert(refused); assert.equal(refused.code, 'MC_ACK_RECORDS_MISMATCH');
        let need = null; try { await pub.goOnline(request(id, 1)); } catch (e) { need = e; } assert(need); assert.equal(need.code, 'MC_ACK_WARN_REQUIRED'); assert.deepEqual(refused.extra, need.extra);
        assert.deepEqual(idsOfFloor(need.extra.package_acceptance).sort((a, b) => a - b), [s, d].sort((a, b) => a - b), '独立算出的记录集就是结构与数据两条');
        assert.equal((await pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: [d, s] }))).status, 200); assert.equal((await row(u, id)).status, 'ONLINE');
        const val = JSON.parse((await u.get("SELECT after_value FROM model_change_logs WHERE model_id=? AND change_type='go_online'", [id])).after_value);
        assert.deepEqual([...val.acceptance_record_ids].sort((a, b) => a - b), [s, d].sort((a, b) => a - b)); assert.equal(val.ack_warn, true);
    });
    await unit('ack records: ackWarn 为假但带对 → 仍是 MC_ACK_WARN_REQUIRED（先看确认再比记录集）', async u => {
        const { id, s, d } = await warnPair(u); const before = await u.state(); u.clear();
        await assert.rejects(services(u).pub.goOnline(request(id, 1, { ackWarn: false, ackRecordIds: [s, d] })), e => e.code === 'MC_ACK_WARN_REQUIRED'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    await unit('ack records: 用户确认之后又多了一条提醒记录 → 拿旧记录集上线被拒，重读后带新记录集成功', async u => {
        const { id, s, d } = await warnPair(u); const pub = services(u).pub, later = await record(u, id, { result: 'warn', phase: 'data', time: '2026-11-10 12:10:00' }); const before = await u.state(); u.clear();
        await assert.rejects(pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: [s, d] })), e => e.code === 'MC_ACK_RECORDS_MISMATCH'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
        assert.equal((await pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: [s, later] }))).status, 200);
    });
    await unit('ack records: 不需要确认（通过）时不看记录集，带不存在的编号也照常上线', async u => {
        const id = await fixture(u, { layer: 'DWD' }); assert.equal((await services(u).pub.goOnline(request(id, 1, { ackWarn: false, ackRecordIds: [987654] }))).status, 200); assert.equal((await row(u, id)).status, 'ONLINE');
    });
    await unit('gate: FULL pass / FLOOR warn未确认属于warn而非迁移提醒', async u => {
        const id = await u.insertModel({ layer: 'ODS' }); const old = await record(u, id, { time: '2099-01-01 00:00:00' }); await seedCurrentPackage(u.run, u.get, id, { floor: old }); const warnId = await record(u, id, { result: 'warn' });
        await assert.rejects(services(u).pub.goOnline(request(id)), e => e.code === 'MC_ACK_WARN_REQUIRED' && e.extra.acceptance.state === 'pass' && e.extra.package_acceptance.state === 'warn'); assert.equal((await services(u).pub.goOnline(request(id, 1, { ackWarn: true, ackRecordIds: [warnId] }))).status, 200);
    });
    await unit('gate: 迁移前记录全集pass / 下限none，复验后成功', async u => { const id = await u.insertModel(); const old = await record(u, id); await seedCurrentPackage(u.run, u.get, id, { floor: old }); await assert.rejects(services(u).pub.goOnline(request(id)), e => e.code === 'ACCEPTANCE_BEFORE_PACKAGE' && e.extra.state === 'pass'); await record(u, id); assert.equal((await services(u).pub.goOnline(request(id))).status, 200); });
    await unit('gate: 普通保存后FULL stale，不能误报none或迁移提醒；旧包A与新包B/C保留', async u => {
        const id = await fixture(u); const s = services(u); await s.pub.goOnline(request(id)); const a = await row(u, id); await s.lifecycle.saveVersion(saveInput(id, { scripts: { 'b.sql': 'SELECT 2' } }));
        const b = await row(u, id); assert.equal(b.status, 'ONLINE'); assert.equal(b.online_rev, 1); assert.equal(b.online_package_id, a.current_package_id); await assert.rejects(s.pub.goOnline(request(id, 2)), e => e.code === 'MC_ACCEPTANCE_REQUIRED' && e.extra.state === 'stale' && e.extra.package_acceptance.state === 'none');
        await s.lifecycle.saveVersion(saveInput(id, { expectedConfigRev: 2, scripts: { 'c.sql': 'SELECT 3' } })); const c = await row(u, id); assert.notEqual(c.current_package_id, b.current_package_id); assert.equal(c.online_package_id, a.current_package_id); assert.equal((await u.get('SELECT COUNT(*) n FROM model_versions')).n, 3);
    });
    await unit('online: already_online零读验收 / 零事务 / 零历史', async u => { const id = await fixture(u, { status: 'ONLINE', online_rev: 1 }, false); const before = await u.state(); u.clear(); const pub = services(u, {}, { all: async sql => { if (sql.includes('model_test_records')) throw new Error('不应读门禁'); return u.all(sql); } }).pub; assert.equal((await pub.goOnline(request(id))).body.already_online, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []); });
    await unit('online: 子不一致不短路，完整门禁后修复，保留子版本与上线其它列', async u => {
        const id = await fixture(u, { status: 'ONLINE', online_rev: 1 }, false); const child = await u.insertModel({ table_name: 'child', companion_of: id, status: 'DEVELOPING', config_rev: 9, online_package_id: 99, online_at: 'old', online_by: 'old' }); const before = await row(u, child);
        await assert.rejects(services(u).pub.goOnline(request(id)), e => e.code === 'MC_ACCEPTANCE_REQUIRED'); await record(u, id); assert.equal((await services(u).pub.goOnline(request(id))).status, 200); const after = await row(u, child); assert.equal(after.status, 'ONLINE'); assert.equal(after.online_rev, 1); for (const k of ['config_rev', 'current_package_id', 'online_package_id', 'online_at', 'online_by']) assert.equal(after[k], before[k], k);
    });
    await unit('read-once: 两次门禁仅一次模型 / 一次全集记录读取', async u => { const id = await fixture(u); let models = 0, records = 0; const get = async (sql, p) => { if (sql.startsWith('SELECT *,') && sql.includes('FROM data_models')) models++; return u.get(sql, p); }, all = async (sql, p) => { if (sql.includes('FROM model_test_records')) records++; return u.all(sql, p); }; await services(u, {}, { get, all }).pub.goOnline(request(id)); assert.equal(models, 1); assert.equal(records, 1); });
    for (const key of ['config_rev', 'status', 'layer', 'companion_of', 'is_deleted', 'tech_owner', 'created_by_id', 'current_package_id', 'config_mode', 'dim_config', 'online_rev', 'online_package_id', 'online_at', 'online_by']) await unit('CAS parent: ' + key + '漂移409空提交', async u => {
        const id = await fixture(u); let external; const num = ['config_rev', 'companion_of', 'is_deleted', 'created_by_id', 'current_package_id', 'online_rev', 'online_package_id'].includes(key); const s = services(u, { onPrechecked: async label => { if (label === 'model-online') { await u.run(`UPDATE data_models SET ${key}=? WHERE id=?`, [num ? 9 : 'race', id]); external = await u.state(); } } });
        u.clear(); const r = await s.pub.goOnline(request(id)); assert.equal(r.body.code, 'ACCEPTANCE_CHANGED'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal(await u.state(), external);
    });
    for (const mode of ['new-fail', 'invalidated', 'package-floor', 'package-hash', 'empty-child', 'child-online-rev', 'child-status']) await unit('CAS related: ' + mode + '漂移409空提交', async u => {
        const id = await fixture(u), child = mode.startsWith('child-') ? await u.insertModel({ table_name: 'child', companion_of: id }) : null; let external;
        const s = services(u, { onPrechecked: async label => { if (label !== 'model-online') return;
            if (mode === 'new-fail') await record(u, id, { result: 'fail' }); else if (mode === 'invalidated') await u.run('UPDATE model_test_records SET invalidated=1 WHERE model_id=?', [id]);
            else if (mode === 'package-floor') await u.run('UPDATE model_versions SET accept_floor_record_id=99 WHERE model_id=?', [id]); else if (mode === 'package-hash') await u.run("UPDATE model_versions SET config_hash='race' WHERE model_id=?", [id]);
            else if (mode === 'empty-child') await u.insertModel({ table_name: 'child', companion_of: id }); else await u.run(`UPDATE data_models SET ${mode === 'child-status' ? 'status' : 'online_rev'}=? WHERE id=?`, [mode === 'child-status' ? 'race' : 9, child]); external = await u.state();
        } }); u.clear(); const r = await s.pub.goOnline(request(id)); assert.equal(r.body.code, 'ACCEPTANCE_CHANGED'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal(await u.state(), external);
    });
    for (const fault of ['child-ignore', 'parent-readback', 'child-readback', 'history-ignore', 'child-history-ignore', 'late-child']) await unit('rollback: ' + fault + '500全部回滚', async u => {
        const id = await fixture(u), child = await u.insertModel({ table_name: 'child', companion_of: id });
        if (fault === 'child-ignore') await u.run(`CREATE TRIGGER bad BEFORE UPDATE ON data_models WHEN OLD.id=${child} BEGIN SELECT RAISE(IGNORE); END`);
        if (fault === 'parent-readback') await u.run(`CREATE TRIGGER bad AFTER UPDATE ON data_models WHEN OLD.id=${id} BEGIN UPDATE data_models SET online_rev=99 WHERE id=NEW.id; END`);
        if (fault === 'child-readback') await u.run(`CREATE TRIGGER bad AFTER UPDATE ON data_models WHEN OLD.id=${child} BEGIN UPDATE data_models SET online_rev=99 WHERE id=NEW.id; END`);
        if (fault === 'history-ignore' || fault === 'child-history-ignore') await u.run(`CREATE TRIGGER bad BEFORE INSERT ON model_change_logs ${fault === 'child-history-ignore' ? 'WHEN NEW.model_id=' + child : ''} BEGIN SELECT RAISE(IGNORE); END`);
        let once = false, changes; const run = async (sql, p) => { const leaf = sql.includes('WHERE id=? AND companion_of=?'); if (fault === 'late-child' && leaf && !once) { once = true; await u.run("UPDATE data_models SET tech_owner='race' WHERE id=?", [child]); } const r = await u.run(sql, p); if (leaf) changes = r.changes; return r; };
        const before = await u.state(); u.clear(); await assert.rejects(services(u, {}, { run }).pub.goOnline(request(id)), e => e.code === 'MC_INVARIANT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'ROLLBACK']); assert.equal(await u.state(), before); assert(u.errors.length > 0); if (fault === 'late-child') assert.equal(changes, 0, '后续子SQL本身必须落空');
    });
    await unit('offline: 同事务下线 / 原因历史 / 上线四列和版本包全部保留，已删子不动', async u => {
        const id = await fixture(u); const child = await u.insertModel({ table_name: 'child', companion_of: id }); const deleted = await u.insertModel({ table_name: 'deleted', companion_of: id, is_deleted: 1, status: 'ONLINE', online_rev: 9 }); const s = services(u); await s.pub.goOnline(request(id)); const before = await row(u, id), beforeChild = await row(u, child), dead = await row(u, deleted); u.clear();
        assert.equal((await s.pub.goOffline(request(id))).status, 200); const after = await row(u, id), afterChild = await row(u, child); assert.equal(after.status, 'OFFLINE'); assert.equal(afterChild.status, 'OFFLINE'); for (const k of Object.keys(before)) if (!['status', 'updated_at'].includes(k)) assert.equal(after[k], before[k], k); for (const k of Object.keys(beforeChild)) if (!['status', 'updated_at'].includes(k)) assert.equal(afterChild[k], beforeChild[k], k); assert.deepEqual(await row(u, deleted), dead);
        assert.equal(JSON.parse((await u.get("SELECT after_value FROM model_change_logs WHERE model_id=? AND change_type='go_offline'", [id])).after_value).reason, '停用原因'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await s.pub.goOnline(request(id))).status, 200);
    });
    await unit('offline: 无包也可从ONLINE下线，无子不发子写', async u => { const id = await u.insertModel({ status: 'ONLINE', online_rev: 1 }); u.clear(); assert.equal((await services(u).pub.goOffline(request(id))).status, 200); assert(!u.trace.some(r => r.sql.includes('WHERE id=? AND companion_of=?'))); });
    await unit('offline related: 空子集合变为非空409空提交', async u => { const id = await fixture(u, { status: 'ONLINE' }); let external; const s = services(u, { onPrechecked: async label => { if (label === 'model-offline') { await u.insertModel({ table_name: 'child', companion_of: id }); external = await u.state(); } } }); u.clear(); assert.equal((await s.pub.goOffline(request(id))).body.code, 'MC_OFFLINE_CHANGED'); assert.equal(await u.state(), external); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); });
    for (const fault of ['late-child', 'child-readback', 'history-ignore']) await unit('offline rollback: ' + fault + '500全部回滚', async u => {
        const id = await fixture(u, { status: 'ONLINE', online_rev: 1 }), child = await u.insertModel({ table_name: 'child', companion_of: id, status: 'ONLINE', online_rev: 1 });
        if (fault === 'child-readback') await u.run(`CREATE TRIGGER bad AFTER UPDATE ON data_models WHEN OLD.id=${child} BEGIN UPDATE data_models SET online_rev=99 WHERE id=NEW.id; END`);
        if (fault === 'history-ignore') await u.run('CREATE TRIGGER bad BEFORE INSERT ON model_change_logs BEGIN SELECT RAISE(IGNORE); END');
        let once = false, changes; const run = async (sql, p) => { const leaf = sql.includes("SET status='OFFLINE'") && sql.includes('companion_of=?'); if (fault === 'late-child' && leaf && !once) { once = true; await u.run("UPDATE data_models SET tech_owner='race' WHERE id=?", [child]); } const r = await u.run(sql, p); if (leaf) changes = r.changes; return r; };
        const before = await u.state(); u.clear(); await assert.rejects(services(u, {}, { run }).pub.goOffline(request(id)), e => e.code === 'MC_INVARIANT'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'ROLLBACK']); if (fault === 'late-child') assert.equal(changes, 0);
    });
    await unit('online: 活跃子全部一致才可零门禁重放，忽略已删子异常', async u => { const id = await fixture(u, { status: 'ONLINE', online_rev: 1 }, false); await u.insertModel({ table_name: 'child', companion_of: id, status: 'ONLINE', online_rev: 1 }); await u.insertModel({ table_name: 'deleted', companion_of: id, status: 'OFFLINE', online_rev: 9, is_deleted: 1 }); const before = await u.state(); u.clear(); assert.equal((await services(u).pub.goOnline(request(id))).body.already_online, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []); });
    await unit('impl-only: 单独增版不换产出包，复验前stale、复验后可上线', async u => { const id = await fixture(u); await require('../routes/model-center/config-rev').bumpConfigRev(u.db, [id]); const m = await row(u, id); assert(codec.isPackageValid(m, await u.get('SELECT * FROM model_versions WHERE id=?', [m.current_package_id]))); await assert.rejects(services(u).pub.goOnline(request(id, 2)), e => e.extra.state === 'stale'); await record(u, id); assert.equal((await services(u).pub.goOnline(request(id, 2))).status, 200); });
    await unit('companion lifecycle: ONLINE主表开启追踪新子先DEVELOPING，复验随主上线；关闭后已删子不再上线', async u => {
        const id = await fixture(u); const s = services(u); await s.pub.goOnline(request(id)); const ct = enabled => ({ dwdConfig: { changeTracking: { enabled, changeTableName: 'dwd_child_di' } } });
        await s.lifecycle.saveVersion(saveInput(id, { config: { dim_config: ct(true) }, scripts: { 'a.sql': 'SELECT 1' } })); const m = await row(u, id), child = await u.get('SELECT * FROM data_models WHERE companion_of=?', [id]); assert.equal(m.status, 'ONLINE'); assert.equal(m.online_rev, 1); assert.equal(child.status, 'DEVELOPING'); assert.equal(child.online_rev, null);
        await record(u, id); await s.pub.goOnline(request(id, 2)); assert.equal((await row(u, child.id)).online_rev, 2); await s.lifecycle.saveVersion(saveInput(id, { expectedConfigRev: 2, config: { dim_config: ct(false) }, scripts: { 'a.sql': 'SELECT 2' } })); const deleted = await row(u, child.id); assert.equal(deleted.is_deleted, 1); await record(u, id); await s.pub.goOnline(request(id, 3)); assert.deepEqual(await row(u, child.id), deleted);
    });
    await unit('offline: 非ONLINE拒绝不进事务', async u => { const id = await fixture(u); const before = await u.state(); u.clear(); await assert.rejects(services(u).pub.goOffline(request(id)), e => e.code === 'MC_NOT_ONLINE'); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before); });
    for (const key of ['config_rev', 'status', 'companion_of', 'current_package_id']) await unit('offline CAS: ' + key + '漂移409', async u => { const id = await fixture(u, { status: 'ONLINE' }); let external; const s = services(u, { onPrechecked: async label => { if (label === 'model-offline') { await u.run(`UPDATE data_models SET ${key}=? WHERE id=?`, [key === 'status' ? 'OFFLINE' : 9, id]); external = await u.state(); } } }); u.clear(); assert.equal((await s.pub.goOffline(request(id))).body.code, 'MC_OFFLINE_CHANGED'); assert.equal(await u.state(), external); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); });
    await unit('concurrent: 上线下线同锁串行，状态与最后历史一致', async u => { const id = await fixture(u); const s = services(u); const [a, b] = await Promise.all([s.pub.goOnline(request(id)), s.pub.goOffline(request(id))]); assert.equal(a.status, 200); assert.equal(b.status, 200); assert.equal((await row(u, id)).status, 'OFFLINE'); assert.equal((await u.get('SELECT change_type FROM model_change_logs ORDER BY id DESC LIMIT 1')).change_type, 'go_offline'); });
    await unit('sequence: 删除主表与伴生 → 恢复增版包仍有效 → 复验上线', async u => {
        const ct = { dwdConfig: { changeTracking: { enabled: true, changeTableName: 'dwd_child_di' } } }; const id = await u.insertModel({ dim_config: ct }); const s = services(u); await s.lifecycle.saveVersion(saveInput(id, { scripts: { 'a.sql': 'SELECT 1' } })); await record(u, id); await s.pub.goOnline(request(id, 2));
        assert.equal((await s.lifecycle.deleteModel({ id, user: admin, userName: 'unit', force: true })).status, 200); assert.equal((await s.lifecycle.restoreModel({ modelId: id, user: admin, userName: 'unit' })).status, 200); const m = await row(u, id), child = await u.get('SELECT * FROM data_models WHERE companion_of=?', [id]); assert.equal(child.status, 'DEVELOPING'); assert.equal(child.online_rev, null); assert(codec.isPackageValid(m, await u.get('SELECT * FROM model_versions WHERE id=?', [m.current_package_id])));
        await assert.rejects(s.pub.goOnline(request(id, m.config_rev)), e => e.extra.state === 'stale'); await record(u, id); assert.equal((await s.pub.goOnline(request(id, m.config_rev))).status, 200); assert.equal((await row(u, child.id)).online_rev, m.config_rev);
    });
    // C3f-2a：上线判定共用函数（online-gate.js）。每种状态两层断言：① 写死的绝对期望（共用函数被改坏时，与上线接口的对拍两边会一起变，只有绝对期望抓得到）；② 函数的输出与上线接口实际结果对拍。
    const R_PKG = '请先保存当前配置为有效版本包，再上线', R_ACC = 'MC_ACCEPTANCE_REQUIRED', R_BEFORE = '验收通过的是版本包建立前的记录，上线前请重新验收一次';
    const withRecord = async (u, patch, rec) => { const id = await fixture(u, patch, false); if (rec) await record(u, id, rec); return { id, rev: 1 }; };
    const gateCases = [
        ['pass', u => withRecord(u, {}, {}), { can: true, ack: false, code: null, reason: null, full: 'pass', floor: 'pass', valid: true }],
        ['通过有提醒（没带确认被拒 / 带确认成功）', u => withRecord(u, {}, { result: 'warn' }), { can: true, ack: true, code: null, reason: null, full: 'warn', floor: 'warn', valid: true }],
        ['未通过', u => withRecord(u, {}, { result: 'fail' }), { can: false, ack: false, code: R_ACC, reason: '最近一次验收未通过', full: 'fail', floor: 'fail', valid: true }],
        ['未验收', u => withRecord(u, {}, null), { can: false, ack: false, code: R_ACC, reason: '尚无验收记录', full: 'none', floor: 'none', valid: true }],
        ['只有结构阶段验收', u => withRecord(u, {}, { phase: 'structure' }), { can: false, ack: false, code: R_ACC, reason: '缺少数据阶段验收', full: 'partial', floor: 'partial', valid: true }],
        ['需复验（保存后版本号已到 2，新版本包的下限已越过旧记录）', async u => { const id = await u.insertModel({ status: 'DEVELOPING', source_system: null }); const old = await record(u, id); await seedCurrentPackage(u.run, u.get, id, { floor: old }); await u.run('UPDATE data_models SET config_rev=2 WHERE id=?', [id]); return { id, rev: 2 }; },{ can: false, ack: false, code: R_ACC, reason: '模型配置在最近一次验收之后已变更，请重新验收', full: 'stale', floor: 'none', valid: true }],
        ['只有迁移前记录（全集通过 / 下限没有）', async u => { const id = await u.insertModel(); const old = await record(u, id); await seedCurrentPackage(u.run, u.get, id, { floor: old }); return { id, rev: 1 }; }, { can: false, ack: false, code: 'ACCEPTANCE_BEFORE_PACKAGE', reason: R_BEFORE, full: 'pass', floor: 'none', valid: true }],
        ['全集通过 / 下限提醒（提醒不属于迁移提醒）', async u => { const id = await u.insertModel({ layer: 'ODS' }); const old = await record(u, id, { time: '2099-01-01 00:00:00' }); await seedCurrentPackage(u.run, u.get, id, { floor: old }); await record(u, id, { result: 'warn' }); return { id, rev: 1 }; }, { can: true, ack: true, code: null, reason: null, full: 'pass', floor: 'warn', valid: true }],
        ['版本包失效', async u => { const r = await withRecord(u, {}, {}); await u.run("UPDATE data_models SET source_table='changed' WHERE id=?", [r.id]); return r; }, { can: false, ack: false, code: 'PACKAGE_MISSING_OR_STALE', reason: R_PKG, full: 'pass', floor: null, valid: false }],
        ['无版本包', async u => { const id = await u.insertModel(); await record(u, id); return { id, rev: 1 }; }, { can: false, ack: false, code: 'PACKAGE_MISSING_OR_STALE', reason: R_PKG, full: 'pass', floor: null, valid: false }],
        ['伴生表（上线接口在更早一步拒绝，码与文案相同）', async u => ({ id: await u.insertModel({ companion_of: 9 }), rev: 1 }), { can: false, ack: false, code: 'COMPANION_MANAGED_BY_PARENT', reason: '伴生表随主表上线和下线，不能单独操作', full: 'companion', floor: null, valid: false }],
        ['ADS（上线接口在更早一步拒绝，码与文案相同）', async u => ({ id: await u.insertModel({ layer: 'ADS' }), rev: 1 }), { can: false, ack: false, code: 'LAYER_NOT_SUPPORTED', reason: '该分层暂不支持上线和下线', full: 'none', floor: null, valid: false }],
    ];
    for (const [label, build, want] of gateCases) await unit('gate对拍: ' + label, async u => {
        const { id, rev } = await build(u), m = await row(u, id), pkg = m.current_package_id == null ? null : await u.get('SELECT * FROM model_versions WHERE id=?', [m.current_package_id]);
        const g = evaluateOnlineGate(m, pkg, await u.all('SELECT * FROM model_test_records WHERE model_id=?', [id])), pub = services(u).pub;
        assert.equal(g.package_valid, want.valid, 'package_valid'); assert.equal(g.can_online, want.can, 'can_online'); assert.equal(g.need_ack, want.ack, 'need_ack');
        assert.equal(g.block_code, want.code, 'block_code'); assert.equal(g.block_reason, want.reason, 'block_reason'); assert.equal(g.acceptance.state, want.full, '全集判定'); assert.equal(g.package_acceptance ? g.package_acceptance.state : null, want.floor, '下限判定');
        if (g.need_ack) {   // 需要确认：不带确认被拒，码、文案、extra 与函数给的 ack_error 全等
            let refused = null; try { await pub.goOnline(request(id, rev)); } catch (e) { refused = e; }
            assert(refused, '没带确认应被拒'); assert.equal(refused.code, 'MC_ACK_WARN_REQUIRED'); assert.equal(refused.code, g.ack_error.code); assert.equal(refused.message, g.ack_error.error); assert.deepEqual(refused.extra, g.ack_error.extra);
            // 写死的键集合（两边的 extra 都取自 online-gate.js，键被删或改名时对拍抓不到）：提醒未确认的 409 带 state、ack_warn_required（为 true）、acceptance、package_acceptance
            assert.deepEqual(Object.keys(refused.extra).sort(), ['acceptance', 'ack_warn_required', 'package_acceptance', 'state']); assert.strictEqual(refused.extra.ack_warn_required, true); assert.equal(refused.extra.state, 'warn');
        } else assert.equal(g.ack_error, null);
        let ok = false, err = null; try { ok = (await pub.goOnline(request(id, rev, { ackWarn: g.need_ack, ackRecordIds: g.need_ack ? idsOfFloor(g.package_acceptance) : undefined }))).status === 200; } catch (e) { err = e; }
        assert.equal(ok, g.can_online, '「函数说能上线」当且仅当「上线接口成功」' + (err ? '（接口：' + err.code + ' ' + err.message + '）' : ''));
        if (!ok) { assert(err, '被拒应抛 ApiError'); assert.equal(err.code, g.block_code); assert.equal(err.message, g.block_reason); assert.deepEqual(err.extra ?? null, g.block_extra); if (err.code === R_ACC || err.code === 'ACCEPTANCE_BEFORE_PACKAGE') assert.deepEqual(Object.keys(err.extra).sort(), ['acceptance', 'package_acceptance', 'state']); }   // 写死的键集合：验收不通过的 409 带 state、acceptance、package_acceptance
    });
    await check('gate纯函数: 不改入参；缺失的入参不抛错、判为不能上线', async () => {
        const deepFreeze = o => { if (o && typeof o === 'object' && !Object.isFrozen(o)) { Object.freeze(o); Object.values(o).forEach(deepFreeze); } return o; };
        const m = deepFreeze({ id: 1, layer: 'DWD', config_rev: 1, companion_of: null, current_package_id: 5 }), recs = deepFreeze([{ id: 1, config_rev: 1, overall_result: 'pass', invalidated: 0, test_time: '2026-11-10 12:00:00', detail_json: '{"phase":"all"}' }]);
        const g = evaluateOnlineGate(m, null, recs); assert.equal(g.can_online, false); assert.equal(g.block_code, 'PACKAGE_MISSING_OR_STALE'); assert.equal(g.acceptance.state, 'pass');
        for (const args of [[null, null, null], [undefined, undefined, undefined], [{}, {}, 'x']]) { const r = evaluateOnlineGate(...args); assert.equal(r.can_online, false); assert.equal(typeof r.block_code, 'string'); }
    });
}
async function httpChecks() {
    const db = await fx.openInstanceDb(fx.DB_PATH), ids = [];
    const run = (s, p = []) => new Promise((resolve, reject) => db.run(s, p, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const get = (s, p = []) => new Promise((resolve, reject) => db.get(s, p, (e, r) => e ? reject(e) : resolve(r)));
    const token = await fx.signAs(fx.ADMIN_ID), publisher = await fx.signAs(fx.PUBLISHER_ID), creator = await fx.signAs(fx.CONTACT_ID), viewer = await fx.signAs(fx.VIEWER2_ID);
    const probe = path.join(testEnv.env().dataDir, PROBE_LOG_FILE), offset = fs.statSync(probe).size;
    const call = (route, id, b, tok = token) => fx.apiCall('POST', `/api/models/${id}/${route}`, tok, b);
    try {
        await check('HTTP: 新建保存验收上线 / 三条主历史 / 重放零写 / 下线再上线', async () => {
            const registered = await fx.apiCall('POST', '/api/models', token, { table_name: 'mcpub_' + process.pid + '_' + Date.now(), layer: 'DWD', config_mode: 'custom', tech_owner: 'other' }); assert.equal(registered.status, 200); const id = registered.body.id; ids.push(id);
            assert.equal((await get('SELECT status FROM data_models WHERE id=?', [id])).status, 'CREATED'); assert.equal((await call('save-version', id, { expected_config_rev: 1, config: {}, scripts: { 'a.sql': 'SELECT 1' } })).status, 200); let m = await get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.status, 'DEVELOPING');
            await run("INSERT INTO model_test_records(model_id,table_name,config_rev,overall_result,detail_json) VALUES(?,?,?,'pass',?)", [id, m.table_name, m.config_rev, JSON.stringify({ phase: 'all' })]); assert.equal((await call('go-online', id, { expected_config_rev: 2 }, publisher)).status, 200); m = await get('SELECT * FROM data_models WHERE id=?', [id]); assert.equal(m.online_rev, 2); assert.equal((await get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [id])).n, 3);
            const logs = (await get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [id])).n; assert.equal((await call('go-online', id, { expected_config_rev: 2 })).body.already_online, true); assert.equal((await get('SELECT COUNT(*) n FROM model_change_logs WHERE model_id=?', [id])).n, logs);
            assert.equal((await call('go-offline', id, { expected_config_rev: 2, reason: ' 停用 ' })).status, 200); assert.equal((await get('SELECT status FROM data_models WHERE id=?', [id])).status, 'OFFLINE'); assert.equal((await call('go-online', id, { expected_config_rev: 2 })).status, 200);
            for (const [b, route] of [[{}, 'go-online'], [{ expected_config_rev: '2' }, 'go-online'], [{ expected_config_rev: 2, ack_warn: 'true' }, 'go-online'], [{ expected_config_rev: 2, reason: '' }, 'go-offline'], [{ expected_config_rev: 2, reason: ' '.repeat(8) }, 'go-offline'], [{ expected_config_rev: 2, reason: '字'.repeat(201) }, 'go-offline'],
                // W1：ack_record_ids 的形状（字符串 / 空数组 / 0 / 小数 / 字符串元素 / 重复 / 四个元素 / null）与下线不收这个键
                ...[['abc'], [[]], [[0]], [[1.5]], [['1']], [[1, 1]], [[1, 2, 3, 4]], [null], [{}]].map(([v]) => [{ expected_config_rev: 2, ack_warn: true, ack_record_ids: v }, 'go-online']), [{ expected_config_rev: 2, reason: '停用', ack_record_ids: [1] }, 'go-offline']]) { const r = await call(route, id, b); assert.equal(r.status, 400, JSON.stringify(b)); assert.equal(r.body.code, 'MC_PUBLISH_REQUEST_INVALID', JSON.stringify(b)); }
            assert.equal((await call('go-online', id, { expected_config_rev: 1 })).body.code, 'CONFIG_REV_STALE'); assert.equal((await call('go-online', id, { expected_config_rev: 2 }, viewer)).status, 403);
            await run('UPDATE data_models SET created_by_id=? WHERE id=?', [fx.CONTACT_ID, id]); assert.equal((await call('go-online', id, { expected_config_rev: 2 }, creator)).status, 403); assert.equal((await call('go-offline', id, { expected_config_rev: 2, reason: 'x' }, creator)).status, 403);
        });
        await check('HTTP probe: 上线下线无pending / violation', async () => { const text = fs.readFileSync(probe).subarray(offset).toString('utf8'); const lines = text.split(/\r?\n/).filter(Boolean).map(x => JSON.parse(x)); assert(!lines.some(x => x.kind === 'violation' || (x.kind === 'pending' && /go-online|go-offline/.test(x.key)))); });
    } finally { for (const id of ids) for (const table of ['model_change_logs', 'model_test_records', 'model_versions']) await run(`DELETE FROM ${table} WHERE model_id=?`, [id]); for (const id of ids) await run('DELETE FROM data_models WHERE id=?', [id]); await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve())); }
}
async function main() { await fx.ready(); try { loadPolicy(); await units(); if (!process.argv.includes('--unit-only')) await httpChecks(); console.log(`verify-mc-publish-http PASS=${pass} FAIL=${fail}`); if (fail) process.exitCode = 1; } finally { await fx.teardown(); } }
main().catch(e => { console.error('FAIL suite ' + e.stack); process.exitCode = 1; });

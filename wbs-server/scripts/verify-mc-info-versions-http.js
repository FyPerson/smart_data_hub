'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const http = require('node:http'), express = require('express');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const { openUnitDb, input, admin } = require('./lib/mc-save-test-core');
const { createVersionReadRouter } = require('../routes/model-center/version-read');
const { listenOnSafePort } = require('./lib/listen-safe-port');
const C = require('../routes/model-center/version-codec');
const { PROBE_LOG_FILE } = require('../routes/model-center/write-lock-probe');
let pass = 0, fail = 0;
async function check(name, fn) { try { await fn(); pass++; } catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); } }
async function unit(name, fn) { await check(name, async () => { const u = await openUnitDb(); try { await fn(u); } finally { await u.close(); } }); }
const info = (id, patch, extra = {}) => ({ id, patch, user: admin, userName: 'unit', ...extra });
const row = (u, id) => u.get('SELECT * FROM data_models WHERE id=?', [id]);
// #241：七种控制字符（码点一律用 String.fromCharCode 构造，不写转义序列）
const CTRL_CASES = [['换行 0x0A', 0x0a], ['回车 0x0D', 0x0d], ['制表 0x09', 0x09], ['DEL 0x7F', 0x7f], ['NEL 0x85', 0x85], ['行分隔符 0x2028', 0x2028], ['段分隔符 0x2029', 0x2029], ['NUL 0x00', 0x00], ['US 0x1F', 0x1f]];   // R1 第 7 项：补两个端点字符
const ctrlText = cp => '前' + String.fromCharCode(cp) + '后';
const CTRL_MSG = '表注释不能包含换行或控制字符';
const sqlScripts = { '单据.SQL': '\uFEFF-- 原文\r\nSELECT 1' };
async function units() {
    for (const key of ['table_comment', 'tech_owner', 'biz_owner', 'model_type', 'category', 'impl_note', 'design_notes', 'domain', 'grain_note', 'pk_note', 'scope_note']) await unit('info: 信息列 ' + key + '不增版 / 不换包', async u => {
        const id = await u.insertModel({ status: 'ONLINE', online_rev: 1, online_package_id: 88, online_at: 'at', online_by: 'who' }); const svc = u.service().lifecycle;
        await svc.saveVersion(input(id, { scripts: sqlScripts })); const before = await row(u, id), pkg = await u.get('SELECT * FROM model_versions');
        assert.equal((await svc.updateInfo(info(id, { [key]: 'changed' }))).status, 200); const after = await row(u, id);
        assert.equal(after[key], 'changed'); for (const name of Object.keys(before)) if (![key, 'updated_at'].includes(name)) assert.equal(after[name], before[name], name);
        assert.deepEqual(await u.get('SELECT * FROM model_versions'), pkg); assert(C.isPackageValid(after, pkg)); const log = await u.get("SELECT * FROM model_change_logs WHERE change_type='basic_info'"); assert.equal(JSON.parse(log.after_value)[key], after[key]);
    });
    await unit('info: P1产出同值与簿记变化忽略，信息仍可写，配置原文不改', async u => {
        const cfg = { version: 1, x: '', fields: [{ name: 'a' }], changeTracking: { enabled: false, companionModelId: 11 } }; const id = await u.insertModel({ dim_config: cfg, ods_config: { column_notes: { id: '原说明' } } });
        const before = await row(u, id); const patch = { source_system: 'SYS', source_table: 'src', config_mode: 'custom', update_cycle: 'df', table_name: before.table_name, status: before.status, layer: before.layer,
            dim_config: { fields: [{ name: 'a' }], changeTracking: { companionModelId: 12, enabled: false }, version: 1 }, ods_config: before.ods_config, table_comment: 'new' };
        assert.equal((await u.service().lifecycle.updateInfo(info(id, patch))).status, 200); const after = await row(u, id); assert.equal(after.dim_config, before.dim_config); assert.equal(after.config_rev, 1); assert.equal(after.table_comment, 'new');
    });
    for (const [key, value] of [['dim_config', { x: 2 }], ['source_system', 'other'], ['source_table', 'other'], ['config_mode', 'standard'], ['update_cycle', 'di'], ['ods_config', { a: 1 }], ['table_name', 'other'], ['layer', 'DIM'], ['status', 'ONLINE']]) await unit('info: 拒绝改 ' + key + '，零事务 / 零写', async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear(); await assert.rejects(u.service().lifecycle.updateInfo(info(id, { [key]: value })), e => e.status === 400 && e.code === 'MC_INFO_FIELD_INVALID'); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('info: noChange保留NULL类别、簿记与产出，零事务', async u => {
        const id = await u.insertModel({ category: null, impl_note: null }); const before = await u.state(); u.clear(); const out = await u.service().lifecycle.updateInfo(info(id, { category: 'general', impl_note: '', source_system: 'SYS', config_mode: 'custom' })); assert.equal(out.body.noChange, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    for (const [label, patch, extra, status] of [['deleted', { is_deleted: 1 }, {}, 404], ['forbidden', {}, { user: { id: 3, role: 'user', display_name: 'other' } }, 403], ['viewer creator', {}, { user: { id: 1, role: 'viewer' } }, 403], ['stale', {}, { patch: { table_comment: 'new', expected_config_rev: 2 } }, 409]]) await unit('info: ' + label + '前检拒绝不进事务', async u => {
        const id = await u.insertModel(patch); const before = await u.state(); u.clear(); const out = await u.service().lifecycle.updateInfo(info(id, { table_comment: 'new' }, extra)); assert.equal(out.status, status); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('info: M-2多活跃伴生只同步四列、已删不动、上线字段保留', async u => {
        const id = await u.insertModel({ status: 'ONLINE' }); const ids = [];
        for (let i = 0; i < 3; i++) ids.push(await u.insertModel({ table_name: 'child_' + i, companion_of: id, config_mode: 'companion', status: 'ONLINE', online_rev: 8, online_package_id: 99, online_at: 'at', online_by: 'who', is_deleted: i === 2 ? 1 : 0, config_rev: 5 }));
        const before = await Promise.all(ids.map(i => row(u, i))); const r = await u.service().lifecycle.updateInfo(info(id, { table_comment: '新描述', tech_owner: 'new owner', domain: 'new domain' })); assert.equal(r.status, 200);
        for (let i = 0; i < ids.length; i++) { const after = await row(u, ids[i]); if (i === 2) assert.deepEqual(after, before[i]); else {
            assert.equal(after.table_comment, '新描述 - 变更追踪'); assert.equal(after.tech_owner, 'new owner'); assert.equal(after.domain, 'new domain'); assert.equal(JSON.parse(after.dim_config).parentModelId, id);
            for (const k of Object.keys(before[i])) if (!['table_comment', 'tech_owner', 'domain', 'dim_config', 'updated_at'].includes(k)) assert.equal(after[k], before[i][k], k);
        } }
        assert.equal((await row(u, id)).config_rev, 1); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 0); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 1);
    });
    // R1 第 2 项（codex 132 H2）：伴生表描述从主表派生时，主表里存量的多行表描述不能原样同步进伴生行——连续的控制字符各换成一个空格，再加后缀；主表自己的值不动
    await unit('info R1-H2: 主表表描述是多行存量值，只改技术负责人 → 伴生行 = 控制字符段各换一个空格 + 后缀（无控制字符），主表表描述逐字未变', async u => {
        const MULTI = '主表' + String.fromCharCode(0x0a) + String.fromCharCode(0x0a) + '第二段' + String.fromCharCode(0x2028) + '末', WANT = '主表 第二段 末 - 变更追踪';
        const id = await u.insertModel({ status: 'ONLINE', table_comment: MULTI }); const child = await u.insertModel({ table_name: 'child_ml', companion_of: id, config_mode: 'companion', table_comment: '单行旧值' });
        const parentBefore = await row(u, id); assert.equal(parentBefore.table_comment, MULTI);
        const r = await u.service().lifecycle.updateInfo(info(id, { tech_owner: 'new owner' })); assert.equal(r.status, 200);
        const after = await row(u, child); assert.equal(after.table_comment, WANT); assert.equal(CTRL_CASES.some(([, cp]) => after.table_comment.includes(String.fromCharCode(cp))), false);
        assert.equal((await row(u, id)).table_comment, MULTI); assert.equal(after.tech_owner, 'new owner');
        // R2（codex 133 L-c）：伴生行已经与主表一致（表描述是净化后的值）时，再改一个不参与伴生同步的主表字段（业务负责人 biz_owner；同步的四列是表描述 / 技术负责人 / 业务域 / 配置）：
        //   主表写入成功、伴生行整行逐字未变（含 updated_at），且这次请求没有发出伴生元数据的 UPDATE（靠 u.trace 里记录的语句判；原来改的是 domain，它本身就要同步，发现不了多余的 UPDATE）
        const isCompanionMetaUpdate = r => /UPDATE data_models SET table_comment = \?, tech_owner = \?, domain = \?, dim_config = \?/.test(r.sql.replace(/\s+/g, ' '));
        const isParentInfoUpdate = r => /UPDATE data_models SET table_comment = \?, tech_owner = \?, biz_owner = \?/.test(r.sql.replace(/\s+/g, ' '));
        const childBefore = await row(u, child);
        u.clear(); const r2 = await u.service().lifecycle.updateInfo(info(id, { biz_owner: 'second owner' })); assert.equal(r2.status, 200);
        assert.equal((await row(u, id)).biz_owner, 'second owner'); assert.equal((await row(u, id)).table_comment, MULTI);
        assert.deepEqual(await row(u, child), childBefore); assert.equal((await row(u, child)).table_comment, WANT);
        assert.equal(u.trace.filter(isParentInfoUpdate).length, 1, '主表信息 UPDATE 恰 1 条（对照：这次请求确实写了主表）'); assert.equal(u.trace.filter(isCompanionMetaUpdate).length, 0, '伴生元数据 UPDATE 0 条（没有重复改写）');
        // 正对照：改业务域（要同步到伴生行的列）才发出一条伴生元数据 UPDATE，证明上面的识别函数认得它
        u.clear(); const r3 = await u.service().lifecycle.updateInfo(info(id, { domain: 'again' })); assert.equal(r3.status, 200);
        assert.equal(u.trace.filter(isCompanionMetaUpdate).length, 1, '改业务域 → 伴生元数据 UPDATE 恰 1 条'); assert.equal((await row(u, child)).domain, 'again'); assert.equal((await row(u, child)).table_comment, WANT); assert.equal((await row(u, id)).table_comment, MULTI);
    });
    for (const key of ['config_rev', 'status', 'tech_owner', 'created_by_id', 'domain', 'table_comment', 'current_package_id', 'companion_of', 'is_deleted', 'grain_note']) await unit('info: 首写父快照 ' + key + '漂移409空提交', async u => {
        const id = await u.insertModel(); const changed = key === 'is_deleted' ? 1 : ['config_rev', 'created_by_id', 'current_package_id', 'companion_of'].includes(key) ? 9 : 'race';
        const svc = u.service({ onPrechecked: async label => { if (label === 'model-info') await u.run(`UPDATE data_models SET ${key}=? WHERE id=?`, [changed, id]); } }).lifecycle;
        u.clear(); const r = await svc.updateInfo(info(id, { table_comment: 'new' })); assert.equal(r.body.code, 'MC_INFO_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 0);
    });
    for (const mode of ['empty-to-row', 'online_rev', 'table_comment', 'companion_of', 'is_deleted']) await unit('info: 首写伴生集合 ' + mode + '漂移409', async u => {
        const id = await u.insertModel(); const child = mode === 'empty-to-row' ? null : await u.insertModel({ table_name: 'child', companion_of: id });
        const svc = u.service({ onPrechecked: async label => { if (label !== 'model-info') return; if (child == null) await u.insertModel({ table_name: 'child', companion_of: id }); else await u.run(`UPDATE data_models SET ${mode}=? WHERE id=?`, [['online_rev', 'companion_of', 'is_deleted'].includes(mode) ? 9 : 'race', child]); } }).lifecycle;
        u.clear(); const r = await svc.updateInfo(info(id, { table_comment: 'new' })); assert.equal(r.body.code, 'MC_INFO_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await row(u, id)).table_comment, '测试');
    });
    for (const fault of ['child-ignore', 'child-online', 'parent-rev', 'log-ignore', 'late-child']) await unit('info: ' + fault + '同请求500全回滚', async u => {
        const id = await u.insertModel(); const child = await u.insertModel({ table_name: 'child', companion_of: id, online_rev: 8 });
        if (fault === 'child-ignore') await u.run(`CREATE TRIGGER bad BEFORE UPDATE ON data_models WHEN OLD.id=${child} BEGIN SELECT RAISE(IGNORE); END`);
        if (fault === 'child-online') await u.run(`CREATE TRIGGER bad AFTER UPDATE ON data_models WHEN OLD.id=${child} BEGIN UPDATE data_models SET online_rev=0 WHERE id=NEW.id; END`);
        if (fault === 'parent-rev') await u.run(`CREATE TRIGGER bad AFTER UPDATE ON data_models WHEN OLD.id=${id} BEGIN UPDATE data_models SET config_rev=config_rev+1 WHERE id=NEW.id; END`);
        if (fault === 'log-ignore') await u.run('CREATE TRIGGER bad BEFORE INSERT ON model_change_logs BEGIN SELECT RAISE(IGNORE); END');
        let once = false, childChanges = null;
        const run = async (sql, params) => { const leaf = /SET table_comment = \?, tech_owner = \?, domain = \?, dim_config = \?/.test(sql); if (fault === 'late-child' && leaf && !once) { once = true; await u.run("UPDATE data_models SET status='ONLINE' WHERE id=?", [child]); } const r = await u.run(sql, params); if (leaf) childChanges = r.changes; return r; };
        const before = await u.state(); u.clear(); await assert.rejects(u.service({}, { run }).lifecycle.updateInfo(info(id, { table_comment: 'new' })), e => e.status === 500 && e.code === 'MC_INVARIANT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'ROLLBACK']); assert.equal(await u.state(), before); if (fault === 'late-child') assert.equal(childChanges, 0, '元同步语句自身必须落空');
    });
    await unit('info: 没有活跃伴生不发元写，信息回读日志与落库一致', async u => {
        const id = await u.insertModel(); u.clear(); assert.equal((await u.service().lifecycle.updateInfo(info(id, { impl_note: 'note' }))).status, 200); assert(!u.trace.some(x => /SET table_comment = \?, tech_owner = \?, domain = \?, dim_config/.test(x.sql))); const log = await u.get('SELECT * FROM model_change_logs'); assert.deepEqual(JSON.parse(log.after_value), await row(u, id));
    });
    // ---- #232 编辑信息并发保护（expected_values）：I1–I5、I7、I8 在服务层（预检 + 事务），I6 / I9 在 HTTP 段
    await unit('info I1: 预期值与库里相同则正常写入，变更历史一条，config_rev 不变', async u => {
        const id = await u.insertModel(); u.clear(); const out = await u.service().lifecycle.updateInfo(info(id, { table_comment: '新描述', expected_values: { table_comment: '测试' } }));
        assert.equal(out.status, 200); assert.notEqual(out.body.noChange, true); const after = await row(u, id); assert.equal(after.table_comment, '新描述'); assert.equal(after.config_rev, 1);
        assert.equal((await u.get("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id=? AND change_type='basic_info'", [id])).n, 1); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']);
    });
    await unit('info I2: 预期值与库里不同且要写的值也不同则409 MC_INFO_VALUE_STALE，零事务零写入', async u => {
        const id = await u.insertModel(); const before = await u.state(), beforeRow = await row(u, id); u.clear();
        const out = await u.service().lifecycle.updateInfo(info(id, { table_comment: '我的描述', expected_values: { table_comment: '旧描述' } }));
        assert.equal(out.status, 409); assert.equal(out.body.code, 'MC_INFO_VALUE_STALE'); assert.deepEqual(out.body.fields, ['table_comment']); assert.deepEqual(out.body.current_values, { table_comment: '测试' }); assert.equal(out.body.error, '这些信息已被别人修改：表注释');
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before); assert.deepEqual(await row(u, id), beforeRow); assert.equal((await row(u, id)).updated_at, beforeRow.updated_at);
        assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_change_logs')).n, 0);
    });
    await unit('info I3: 两个字段一起改、只有一个冲突则409只含冲突字段，两个字段都没写', async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear();
        const out = await u.service().lifecycle.updateInfo(info(id, { table_comment: '我的描述', tech_owner: '我', expected_values: { table_comment: '测试', tech_owner: '别人以为的旧值' } }));
        assert.equal(out.status, 409); assert.equal(out.body.code, 'MC_INFO_VALUE_STALE'); assert.deepEqual(out.body.fields, ['tech_owner']); assert.deepEqual(out.body.current_values, { tech_owner: 'owner' }); assert.equal(out.body.error, '这些信息已被别人修改：技术负责人');
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before); const r = await row(u, id); assert.equal(r.table_comment, '测试'); assert.equal(r.tech_owner, 'owner');
    });
    await unit('info I3b: 两个字段都冲突时fields按信息类字段固定顺序，与请求键序无关', async u => {
        const id = await u.insertModel(); u.clear();
        const out = await u.service().lifecycle.updateInfo(info(id, { tech_owner: '我', table_comment: '我的描述', expected_values: { tech_owner: 'x', table_comment: 'y' } }));
        assert.equal(out.status, 409); assert.deepEqual(out.body.fields, ['table_comment', 'tech_owner']); assert.deepEqual(out.body.current_values, { table_comment: '测试', tech_owner: 'owner' }); assert.equal(out.body.error, '这些信息已被别人修改：表注释、技术负责人'); assert.deepEqual(u.tx(), []);
    });
    await unit('info I4: 预期值不同但要写的值恰好等于库里当前值则200 noChange，零事务零写入', async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear(); const out = await u.service().lifecycle.updateInfo(info(id, { table_comment: '测试', expected_values: { table_comment: '旧描述' } }));
        assert.equal(out.status, 200); assert.equal(out.body.noChange, true); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('info I5: 空串与null等价、category与model_type按默认值归一', async u => {
        const svc = u.service().lifecycle;
        let id = await u.insertModel({ impl_note: null }); let out = await svc.updateInfo(info(id, { impl_note: '新说明', expected_values: { impl_note: '' } })); assert.equal(out.status, 200); assert.equal((await row(u, id)).impl_note, '新说明');
        id = await u.insertModel({ table_name: 't_i5b', impl_note: 'x' }); u.clear(); out = await svc.updateInfo(info(id, { impl_note: 'y', expected_values: { impl_note: null } })); assert.equal(out.status, 409); assert.deepEqual(out.body.fields, ['impl_note']); assert.deepEqual(out.body.current_values, { impl_note: 'x' }); assert.deepEqual(u.tx(), []); assert.equal((await row(u, id)).impl_note, 'x');
        id = await u.insertModel({ table_name: 't_i5c', category: null }); out = await svc.updateInfo(info(id, { category: 'ops', expected_values: { category: 'general' } })); assert.equal(out.status, 200); assert.equal((await row(u, id)).category, 'ops');
        id = await u.insertModel({ table_name: 't_i5d', category: null }); u.clear(); out = await svc.updateInfo(info(id, { category: 'finance', expected_values: { category: 'ops' } })); assert.equal(out.status, 409); assert.deepEqual(out.body.current_values, { category: null }, '当前值是库里原值，不归一'); assert.deepEqual(u.tx(), []);
        id = await u.insertModel({ table_name: 't_i5e', model_type: null }); out = await svc.updateInfo(info(id, { model_type: 'VIEW', expected_values: { model_type: 'TABLE' } })); assert.equal(out.status, 200); assert.equal((await row(u, id)).model_type, 'VIEW');
    });
    for (const [label, mkPatch, extra, status, code] of [
        ['已删除模型', { is_deleted: 1 }, {}, 404, 'MC_MODEL_NOT_FOUND'],
        ['无权限的人', {}, { user: { id: 3, role: 'user', display_name: 'other' } }, 403, 'MC_INFO_FORBIDDEN'],
        ['过期的 expected_config_rev', {}, { patch: { table_comment: '我的描述', expected_config_rev: 2, expected_values: { table_comment: '旧描述' } } }, 409, 'CONFIG_REV_STALE'],
    ]) await unit('info I7: 判定顺序 ' + label + '先于预期旧值比对', async u => {
        const id = await u.insertModel(mkPatch); const before = await u.state(); u.clear(); const out = await u.service().lifecycle.updateInfo(info(id, { table_comment: '我的描述', expected_values: { table_comment: '旧描述' } }, extra));
        assert.equal(out.status, status); assert.equal(out.body.code, code); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('info I7: 判定顺序 非法字段的400先于预期旧值比对', async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.updateInfo(info(id, { status: 'ONLINE', table_comment: '我的描述', expected_values: { table_comment: '旧描述' } })), e => e.status === 400 && e.code === 'MC_INFO_FIELD_INVALID'); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('info I8: 不带 expected_values 的请求照旧后写覆盖，空对象与不带相同', async u => {
        const id = await u.insertModel(), svc = u.service().lifecycle;
        assert.equal((await svc.updateInfo(info(id, { table_comment: '甲' }))).status, 200); assert.equal((await svc.updateInfo(info(id, { table_comment: '乙' }))).status, 200); assert.equal((await row(u, id)).table_comment, '乙');
        assert.equal((await svc.updateInfo(info(id, { table_comment: '丙', expected_values: {} }))).status, 200); assert.equal((await row(u, id)).table_comment, '丙');
        assert.equal((await u.get("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id=? AND change_type='basic_info'", [id])).n, 3);
    });
    await unit('info I10: 比对读的是锁内最新的行——请求排队等锁期间别人把该字段改成新值，得409带这个新值，库里仍是别人写的值，本请求零事务零写入', async u => {
        const id = await u.insertModel(); let release, begun, queued; const gate = new Promise(r => { release = r; }), begunP = new Promise(r => { begun = r; }), queuedP = new Promise(r => { queued = r; });
        let txCount = 0, queueCount = 0;
        const svc = u.service({ onTxBegun: async label => { if (label === 'model-info' && ++txCount === 1) { begun(); await gate; } }, onLockQueued: label => { if (label === 'model-info' && ++queueCount === 2) queued(); } }).lifecycle;
        u.clear(); let w1, w2;
        try {
            w1 = svc.updateInfo(info(id, { table_comment: '别人写的' }));   // 先拿到锁，事务开始后被扣住（还没写入）
            await begunP;
            w2 = svc.updateInfo(info(id, { table_comment: '我的描述', expected_values: { table_comment: '测试' } }));   // 打开表单时看到的是「测试」；此刻库里还是「测试」，请求排在 w1 后面等锁
            await queuedP;
            assert.equal((await row(u, id)).table_comment, '测试', '放行前别人的写入还没有落库');
            release(); assert.equal((await w1).status, 200);
            const out = await w2;
            assert.equal(out.status, 409); assert.equal(out.body.code, 'MC_INFO_VALUE_STALE'); assert.deepEqual(out.body.fields, ['table_comment']); assert.deepEqual(out.body.current_values, { table_comment: '别人写的' });
            assert.equal((await row(u, id)).table_comment, '别人写的'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT'], '只有 w1 开过事务');
            const logs = await u.all("SELECT after_value FROM model_change_logs WHERE model_id=? AND change_type='basic_info'", [id]); assert.equal(logs.length, 1); assert.equal(JSON.parse(logs[0].after_value).table_comment, '别人写的');
            assert.equal(txCount, 1); assert.equal(queueCount, 2);
        } finally { release(); await Promise.allSettled([w1, w2]); }
    });
    await unit('info I2c: staleInfoValues / checkExpectedValues 纯函数边界', async () => {
        const F = require('../routes/model-center/info-fields'), m = { table_comment: '测试', tech_owner: null };
        assert.equal(F.staleInfoValues(m, { table_comment: 'x' }), null); assert.equal(F.checkExpectedValues({ table_comment: 'x' }), null); assert.equal(F.checkExpectedValues({ table_comment: 'x', expected_values: {} }), null);
        for (const bad of [[], 'x', null, 5, { constructor: 'x' }, { status: 'CREATED' }, { tech_owner: 'a' }, { table_comment: 5 }, { table_comment: ['a'] }]) assert.equal(typeof F.checkExpectedValues({ table_comment: 'x', expected_values: bad }), 'string', JSON.stringify(bad));
        assert.equal(F.checkExpectedValues({ table_comment: 'x', expected_values: { table_comment: null } }), null);
        assert.deepEqual(F.staleInfoValues(m, { table_comment: 'x', expected_values: { table_comment: 'old' } }), { fields: ['table_comment'], current_values: { table_comment: '测试' } });
        assert.equal(F.staleInfoValues(m, { tech_owner: 'x', expected_values: { tech_owner: '' } }), null, '库里null、预期空串不算冲突');
    });
    // ---- #241 编辑信息：表注释（table_comment）不许换行 / 控制字符。只拦「与库里现值不同」的新值；其它信息字段本来就允许多行。码点一律用 String.fromCharCode 构造。
    for (const [label, cp] of CTRL_CASES) await unit('info C1: 表注释含' + label + '→400 MC_INFO_FIELD_INVALID，零事务零写入（含 config_rev / updated_at）', async u => {
        const id = await u.insertModel(); const before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.updateInfo(info(id, { table_comment: ctrlText(cp) })), e => e.status === 400 && e.code === 'MC_INFO_FIELD_INVALID' && e.message === CTRL_MSG);
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before); const r = await row(u, id); assert.equal(r.table_comment, '测试'); assert.equal(r.config_rev, 1);
    });
    await unit('info C2: 合法的中文 / 空格 / 中文标点 / 括号 / 连字符照常保存；其它信息字段含换行不受影响', async u => {
        const id = await u.insertModel(); const ok = '客户主数据：含（括号）、顿号 - 连字符 与 空格';
        assert.equal((await u.service().lifecycle.updateInfo(info(id, { table_comment: ok }))).status, 200); assert.equal((await row(u, id)).table_comment, ok);
        const multi = '第一行' + String.fromCharCode(0x0a) + '第二行' + String.fromCharCode(0x09) + '缩进';
        for (const key of ['impl_note', 'design_notes', 'grain_note', 'pk_note', 'scope_note']) { assert.equal((await u.service().lifecycle.updateInfo(info(id, { [key]: multi }))).status, 200, key); assert.equal((await row(u, id))[key], multi, key); }
    });
    await unit('info C3: 与库里现值相同不拦——库里已有带换行的表注释：只改别的字段成功、原样带上成功；改成另一个带换行的值被拒；改成干净的值成功', async u => {
        const old = ctrlText(0x0a), id = await u.insertModel({ table_comment: old }), svc = u.service().lifecycle;
        assert.equal((await svc.updateInfo(info(id, { tech_owner: '新负责人' }))).status, 200); let r = await row(u, id); assert.equal(r.tech_owner, '新负责人'); assert.equal(r.table_comment, old);
        assert.equal((await svc.updateInfo(info(id, { table_comment: old, biz_owner: '新业务方' }))).status, 200); r = await row(u, id); assert.equal(r.biz_owner, '新业务方'); assert.equal(r.table_comment, old);
        const before = await u.state(); u.clear();
        await assert.rejects(svc.updateInfo(info(id, { table_comment: ctrlText(0x2028) })), e => e.status === 400 && e.code === 'MC_INFO_FIELD_INVALID' && e.message === CTRL_MSG); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        assert.equal((await svc.updateInfo(info(id, { table_comment: '干净的表注释' }))).status, 200); assert.equal((await row(u, id)).table_comment, '干净的表注释');
    });
    await unit('info C4: 判定顺序——值不合法与预期旧值过期同时成立返回 400（prepareInfo 先于 staleInfoValues），不返回 409；值不合法与 expected_config_rev 过期同时成立返回 409 CONFIG_REV_STALE（版本比对在 prepareInfo 之前）', async u => {
        const id = await u.insertModel(), before = await u.state(); u.clear();
        await assert.rejects(u.service().lifecycle.updateInfo(info(id, { table_comment: ctrlText(0x0a), expected_values: { table_comment: '旧描述' } })), e => e.status === 400 && e.code === 'MC_INFO_FIELD_INVALID' && e.message === CTRL_MSG);
        const stale = await u.service().lifecycle.updateInfo(info(id, { table_comment: ctrlText(0x0a), expected_config_rev: 2 })); assert.equal(stale.status, 409); assert.equal(stale.body.code, 'CONFIG_REV_STALE');
        assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
        // 预期旧值与库里一致、值不合法：同样 400
        await assert.rejects(u.service().lifecycle.updateInfo(info(id, { table_comment: ctrlText(0x0d), expected_values: { table_comment: '测试' } })), e => e.status === 400 && e.code === 'MC_INFO_FIELD_INVALID'); assert.equal(await u.state(), before);
    });
    await unit('versions: 读取与信息事务共用锁，提交后才读', async u => {
        const id = await u.insertModel(); let release, queued; const gate = new Promise(r => { release = r; }), seen = new Promise(r => { queued = r; });
        const s = u.service({ onTxBegun: async label => { if (label === 'model-info') await gate; }, onLockQueued: label => { if (label === 'version-read') queued(); } });
        const app = express(); app.use(createVersionReadRouter({ writeLock: s.lock, get: u.get, all: u.all, authenticateToken: (req, res, next) => next(), logger: { error() {} } })); const server = await listenOnSafePort(http.createServer(app));
        let write;
        try {
            write = s.lifecycle.updateInfo(info(id, { table_comment: 'new' })); let resolved = false;
            const read = fetch(`http://127.0.0.1:${server.address().port}/api/models/${id}/versions`, { headers: { Authorization: 'Bearer unit' } }).then(async r => { resolved = true; assert.equal(r.status, 200); return r.json(); });
            await Promise.race([seen, read.then(() => { throw new Error('读取未排队便提前完成'); })]);
            assert.equal(resolved, false); release(); assert.equal((await write).status, 200); assert.deepEqual((await read).versions, []);
        } finally { release(); if (write) await write.catch(() => {}); await new Promise(r => server.close(r)); }
    });
}
async function httpChecks() {
    const db = await fx.openInstanceDb(fx.DB_PATH), ids = [], root = testEnv.env().dataDir;
    const run = (sql, p = []) => new Promise((resolve, reject) => db.run(sql, p, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    const get = (sql, p = []) => new Promise((resolve, reject) => db.get(sql, p, (e, r) => e ? reject(e) : resolve(r)));
    const token = await fx.signAs(fx.ADMIN_ID), viewer = await fx.signAs(fx.VIEWER2_ID), prefix = 'mcinfo' + crypto.randomBytes(4).toString('hex');
    assert.equal((await get('SELECT role FROM users WHERE id=?', [fx.VIEWER2_ID])).role, 'viewer');
    const probeFile = path.join(testEnv.env().dataDir, PROBE_LOG_FILE), probeOffset = fs.statSync(probeFile).size;
    const call = async (method, url, body, tok = token) => { if (tok !== null) return fx.apiCall(method, url, tok, body); const r = await fetch(fx.BASE + url, { method }); return { status: r.status, body: await r.json() }; };
    const make = async () => { const r = await run("INSERT INTO data_models(table_name,layer,status,config_mode,update_cycle,created_by_id) VALUES(?,'DWD','CREATED','custom','df',1)", [prefix + '_' + ids.length]); ids.push(r.lastID); return r.lastID; };
    const save = async (id, rev, content) => call('POST', `/api/models/${id}/save-version`, { expected_config_rev: rev, config: {}, scripts: { '单据.SQL': content } });
    try {
        await check('HTTP versions: 当前 / 历史清单、正文、上线指针及描述更新包仍有效', async () => {
            const id = await make(), text = '\uFEFF--中文\r\nSELECT 1'; const a = await save(id, 1, text); assert.equal(a.status, 200); const first = a.body.current_package_id;
            assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: 'changed' })).status, 200); let model = await get('SELECT * FROM data_models WHERE id=?', [id]), pkg = await get('SELECT * FROM model_versions WHERE id=?', [first]); assert(C.isPackageValid(model, pkg)); assert.equal(model.config_rev, 2);
            const b = await save(id, 2, 'SELECT 2'); assert.equal(b.status, 200); const second = b.body.current_package_id; await run('UPDATE data_models SET online_package_id=? WHERE id=?', [first, id]);
            const list = await call('GET', `/api/models/${id}/versions`, undefined, viewer); assert.equal(list.status, 200); assert.deepEqual(list.body.versions.map(p => p.id), [second, first]); assert(list.body.versions.every(p => !('scripts' in p) && !('config_snapshot' in p))); assert.equal(list.body.online_package_id, first);
            const detail = await call('GET', `/api/models/${id}/versions/${first}`); assert.equal(detail.body.scripts[0].content, text); assert.equal(detail.body.config_snapshot.config_mode, 'custom');
            const scripts = await call('GET', `/api/models/${id}/scripts`); assert.equal(scripts.body.packageId, second); assert.equal(scripts.body.scripts[0].sha256, C.sha256('SELECT 2')); assert(!JSON.stringify(scripts.body).includes('/uploads/')); assert(!('filePath' in scripts.body.scripts[0]));
            const current = await call('GET', `/api/models/${id}/script-content?fileName=${encodeURIComponent('单据.SQL')}`); assert.equal(current.body.content, 'SELECT 2'); assert.equal(current.body.modified, false);
            const download = await fetch(fx.BASE + `/api/models/${id}/versions/${first}/scripts/${encodeURIComponent('单据.SQL')}`, { headers: { Authorization: 'Bearer ' + token } }); assert.equal(download.status, 200); assert.equal(Buffer.from(await download.arrayBuffer()).toString('hex'), Buffer.from(text).toString('hex')); assert.match(download.headers.get('content-disposition'), /attachment/);
        });
        await check('HTTP versions: 跨模型vid404 / 未登录401 / 已删历史按模型查看可读', async () => {
            const id = await make(), other = await make(); const a = await save(id, 1, 'SELECT 1'), vid = a.body.current_package_id;
            for (const suffix of ['', '/scripts/单据.SQL']) assert.equal((await call('GET', `/api/models/${other}/versions/${vid}${suffix}`)).status, 404);
            for (const suffix of ['/versions', `/versions/${vid}`, '/scripts', '/script-content?fileName=x.sql', `/versions/${vid}/scripts/x.sql`]) assert.equal((await call('GET', `/api/models/${id}${suffix}`, undefined, null)).status, 401);
            await run('UPDATE data_models SET is_deleted=1 WHERE id=?', [id]); assert.equal((await call('GET', `/api/models/${id}`)).status, 200); assert.equal((await call('GET', `/api/models/${id}/versions/${vid}`)).status, 200);
        });
        await check('HTTP versions: 历史migration_empty空包可读且不改历史', async () => { const id = await make(); const pid = await require('./lib/mc-version-fixture').seedCurrentPackage(run, get, id, { origin: 'migration_empty', scripts: [] }); const before = await get('SELECT * FROM model_versions WHERE id=?', [pid]); const p = await call('GET', `/api/models/${id}/versions/${pid}`); assert.equal(p.status, 200); assert.deepEqual(p.body.scripts, []); assert.deepEqual((await call('GET', `/api/models/${id}/scripts`)).body.scripts, []); assert(C.isPackageValid(await get('SELECT * FROM data_models WHERE id=?', [id]), before)); assert.deepEqual(await get('SELECT * FROM model_versions WHERE id=?', [pid]), before); });
        await check('HTTP versions: 无包不回落旧目录，readonly请求不增版', async () => {
            const id = await make(), rel = prefix + '-legacy'; const dir = path.join(root, 'uploads', rel); fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, 'old.sql'), 'legacy');
            try { await run('UPDATE data_models SET script_path=? WHERE id=?', [rel, id]); const before = await get('SELECT * FROM data_models WHERE id=?', [id]); assert.deepEqual((await call('GET', `/api/models/${id}/scripts`)).body.scripts, []); assert.equal((await call('GET', `/api/models/${id}/script-content?fileName=old.sql`)).body.exists, false); assert.deepEqual(await get('SELECT * FROM data_models WHERE id=?', [id]), before); } finally { fs.unlinkSync(path.join(dir, 'old.sql')); fs.rmdirSync(dir); }
        });
        await check('HTTP versions: 旧任务和迁移原样历史包可读，不成为当前包', async () => {
            const id = await make();
            for (const origin of ['legacy_task', 'migration_legacy_files']) {
                const pkg = C.buildPackage(await get('SELECT * FROM data_models WHERE id=?', [id]), C.scriptRecords([{ name: '旧任务.sql', content: '--原文\r\nSELECT 1' }]), origin);
                const inserted = await run('INSERT INTO model_versions(model_id,config_rev,config_mode,config_snapshot,config_hash,scripts,package_hash,origin,origin_ref,normalizer_version) VALUES(?,NULL,?,?,?,?,?,?,?,?)', [id, pkg.config_mode, C.stableJson(pkg.config_snapshot), pkg.config_hash, JSON.stringify(pkg.scripts), pkg.package_hash, origin, origin === 'legacy_task' ? '42' : '{}', pkg.normalizer_version]);
                const response = await call('GET', `/api/models/${id}/versions/${inserted.lastID}`); assert.equal(response.status, 200); assert.equal(response.body.config_rev, null); assert.equal(response.body.scripts[0].content, '--原文\r\nSELECT 1');
                if (origin === 'migration_legacy_files') assert.equal(response.body.config_snapshot_note, '配置为迁移时的当前配置');
            }
            assert.equal((await get('SELECT current_package_id FROM data_models WHERE id=?', [id])).current_package_id, null); assert.deepEqual((await call('GET', `/api/models/${id}/scripts`)).body.scripts, []);
        });
        await check('HTTP info: viewer拒绝写、非负责人publisher拒绝、同值输出忽略异值400', async () => {
            const id = await make(), publisher = await fx.signAs(7); assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: 'x' }, viewer)).status, 403); assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: 'x' }, publisher)).status, 403);
            assert.equal((await call('PUT', `/api/models/${id}`, { status: 'ONLINE' })).status, 400); assert.equal((await call('PUT', `/api/models/${id}`, { status: 'CREATED', config_mode: 'custom', table_comment: 'x' })).status, 200);
        });
        await check('HTTP info: 正常 PUT 通过，真实探针日志无待入锁或违规', async () => {
            const id = await make();
            assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: 'probe' })).status, 200);
            const lines = fs.readFileSync(probeFile).subarray(probeOffset).toString('utf8').split('\n').filter(Boolean).map(x => JSON.parse(x));
            assert.equal(lines.filter(x => x.kind === 'pending' || x.kind === 'violation').length, 0);
        });
        await check('HTTP info I6: expected_values 形状不对一律400 MC_INFO_REQUEST_INVALID 且零写入；空对象与不带相同', async () => {
            const id = await make(), snap = async () => JSON.stringify([await get('SELECT * FROM data_models WHERE id=?', [id]), (await get('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id=?', [id])).n]); const before = await snap();
            for (const [label, body] of [['数组', { table_comment: 'x', expected_values: [] }], ['字符串', { table_comment: 'x', expected_values: 'x' }], ['null', { table_comment: 'x', expected_values: null }], ['数字', { table_comment: 'x', expected_values: 5 }],
                ['键 status', { table_comment: 'x', status: 'CREATED', expected_values: { status: 'CREATED' } }], ['键 constructor', { table_comment: 'x', expected_values: { constructor: 'a' } }], ['键不在本次请求里', { tech_owner: 'x', expected_values: { table_comment: 'a' } }], ['值是数字', { table_comment: 'x', expected_values: { table_comment: 5 } }]]) {
                const r = await call('PUT', `/api/models/${id}`, body); assert.equal(r.status, 400, label); assert.equal(r.body.code, 'MC_INFO_REQUEST_INVALID', label); assert.equal(await snap(), before, label + ' 零写入');
            }
            const ok = await call('PUT', `/api/models/${id}`, { table_comment: '空对象', expected_values: {} }); assert.equal(ok.status, 200); assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, '空对象');
        });
        await check('HTTP info I9: 两人先后保存，后者带旧预期值得409带当前值，改用新预期值后成功', async () => {
            const id = await make(), logs = async () => (await get("SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id=? AND change_type='basic_info'", [id])).n;
            const readA = await call('GET', `/api/models/${id}`), readB = await call('GET', `/api/models/${id}`); assert.equal(readA.status, 200); const oldA = readA.body.table_comment ?? '', oldB = readB.body.table_comment ?? ''; assert.equal(oldA, oldB);
            assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: '甲写的', expected_values: { table_comment: oldA } })).status, 200); assert.equal(await logs(), 1);
            const stale = await call('PUT', `/api/models/${id}`, { table_comment: '乙写的', expected_values: { table_comment: oldB } });
            assert.equal(stale.status, 409); assert.equal(stale.body.code, 'MC_INFO_VALUE_STALE'); assert.deepEqual(stale.body.fields, ['table_comment']); assert.deepEqual(stale.body.current_values, { table_comment: '甲写的' }); assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, '甲写的'); assert.equal(await logs(), 1);
            assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: '乙写的', expected_values: { table_comment: stale.body.current_values.table_comment } })).status, 200);
            assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, '乙写的'); assert.equal(await logs(), 2);
        });
        await check('HTTP info C5（#241）: 表注释含七种控制字符一律 400 MC_INFO_FIELD_INVALID 且零写入；与现值相同不拦；合法值与其它字段多行照常', async () => {
            const id = await make(), snap = async () => JSON.stringify([await get('SELECT * FROM data_models WHERE id=?', [id]), (await get('SELECT COUNT(*) AS n FROM model_change_logs WHERE model_id=?', [id])).n]); const before = await snap();
            for (const [label, cp] of CTRL_CASES) {
                const r = await call('PUT', `/api/models/${id}`, { table_comment: ctrlText(cp) }); assert.equal(r.status, 400, label); assert.equal(r.body.code, 'MC_INFO_FIELD_INVALID', label); assert.equal(r.body.error, CTRL_MSG, label); assert.equal(await snap(), before, label + ' 零写入');
                const r2 = await call('PUT', `/api/models/${id}`, { table_comment: ctrlText(cp), expected_values: { table_comment: '过期的旧值' } }); assert.equal(r2.status, 400, label + '（带过期的预期旧值）'); assert.equal(r2.body.code, 'MC_INFO_FIELD_INVALID', label); assert.equal(await snap(), before, label + ' 零写入');
            }
            const ok = '客户主数据：含（括号）、顿号 - 连字符 与 空格'; assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: ok })).status, 200); assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, ok);
            const multi = '第一行' + String.fromCharCode(0x0a) + '第二行'; assert.equal((await call('PUT', `/api/models/${id}`, { impl_note: multi })).status, 200); assert.equal((await get('SELECT impl_note FROM data_models WHERE id=?', [id])).impl_note, multi);
            const legacy = ctrlText(0x0a); await run('UPDATE data_models SET table_comment=? WHERE id=?', [legacy, id]);
            assert.equal((await call('PUT', `/api/models/${id}`, { tech_owner: '改别的字段' })).status, 200); assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: legacy, biz_owner: '原样带上' })).status, 200);
            assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, legacy);
            assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: ctrlText(0x2029) })).status, 400); assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, legacy);
            assert.equal((await call('PUT', `/api/models/${id}`, { table_comment: '干净了' })).status, 200); assert.equal((await get('SELECT table_comment FROM data_models WHERE id=?', [id])).table_comment, '干净了');
        });
    } finally { for (const id of ids) { await run('DELETE FROM model_versions WHERE model_id=?', [id]); await run('DELETE FROM model_change_logs WHERE model_id=?', [id]); await run('DELETE FROM data_models WHERE id=?', [id]); } await new Promise(r => db.close(r)); }
}
async function main() { await fx.ready(); try { await units(); if (!process.argv.includes('--unit-only')) await httpChecks(); } finally { await fx.teardown(); } console.log(`verify-mc-info-versions-http PASS=${pass} FAIL=${fail}`); fx.finish(fail ? 1 : 0); }
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) {} process.exitCode = 1; });

'use strict';
const assert = require('node:assert/strict');
const { input, admin } = require('./mc-save-test-core');
const C = require('../../routes/model-center/version-codec');
const ct = (enabled = true, name = 'dwd_child_di') => ({ dwdConfig: { changeTracking: { enabled, changeTableName: name } } });
const row = (u, id) => u.get('SELECT * FROM data_models WHERE id=?', [id]);
const save = async (u, id, cfg = ct(), extra = {}, service = u.service().lifecycle) => service.saveVersion(input(id, { expectedConfigRev: (await row(u, id)).config_rev, config: { dim_config: cfg }, ...extra }));
const link = async (u, id, deleted = 1) => {
    await u.run('INSERT INTO model_impl_objects (id,reg_hash,is_deleted) VALUES (101,?,?)', ['old-hash', deleted]);
    await u.run('INSERT INTO model_impl_links (model_id,object_id,role,sort_no) VALUES (?,101,?,0)', [id, 'r']);
};
async function companionCases(unit) {
    await unit('companion: L-1历史异常保持unchanged零写，开启仍拒绝P4，不增修复入口', async u => {
        const id = await u.insertModel({ dim_config: ct(false) }); await require('./mc-version-fixture').seedCurrentPackage(u.run, u.get, id); await u.insertModel({ table_name: 'legacy_child_di', companion_of: id }); const before = await u.state(); u.clear();
        const r = await save(u, id, ct(false), { scripts: { 'fixture.sql': 'SELECT 1' } }); assert.equal(r.body.unchanged, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
        await assert.rejects(save(u, id, ct(true, 'new_child_di')), e => e.code === 'COMPANION_RENAME_REQUIRES_TOGGLE'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    for (const flow of ['save', 'restore-parent']) for (const childAction of ['CREATE', 'RESTORE']) await unit('companion log: ' + flow + '/' + childAction + '日志IGNORE整体回滚', async u => {
        const id = await u.insertModel({ is_deleted: flow === 'restore-parent' ? 1 : 0, dim_config: flow === 'restore-parent' ? ct() : ct(false) });
        if (childAction === 'RESTORE') await u.insertModel({ table_name: 'dwd_child_di', companion_of: id, is_deleted: 1, delete_reason: flow === 'restore-parent' ? '主表被删除' : '主表取消变更追踪' });
        await u.run(`CREATE TRIGGER bad BEFORE INSERT ON model_change_logs WHEN NEW.model_id != ${id} AND NEW.action='${childAction}' BEGIN SELECT RAISE(IGNORE); END`);
        const before = await u.state(); u.clear(); const lc = u.service().lifecycle;
        await assert.rejects(flow === 'save' ? save(u, id, ct(), {}, lc) : lc.restoreModel({ modelId: id, user: admin, userName: 'unit' }), e => e.code === 'MC_INVARIANT'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'ROLLBACK']); assert(u.errors.length > 0);
    });
    await unit('companion: NOCASE多目标409，零事务与零包', async u => {
        const id = await u.insertModel(); await u.insertModel({ table_name: 'dwd_child_di' }); await u.insertModel({ table_name: 'DWD_CHILD_DI' });
        const before = await u.state(); u.clear(); await assert.rejects(save(u, id), e => e.status === 409 && e.code === 'MC_NAME_AMBIGUOUS'); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    await unit('companion: 关闭多条活跃子表并清全部子表关系，含已删残留；零关系不发DELETE', async u => {
        const id = await u.insertModel({ dim_config: ct() });
        for (let i = 0; i < 3; i++) { const c = await u.insertModel({ table_name: 'c' + i, companion_of: id, is_deleted: i === 2 ? 1 : 0, online_rev: 9 }); await u.run('INSERT INTO model_impl_links(model_id,object_id) VALUES(?,?)', [c, 200 + i]); }
        assert.equal((await save(u, id, ct(false))).status, 200); assert.equal((await u.get('SELECT COUNT(*) AS n FROM data_models WHERE companion_of=? AND is_deleted=0', [id])).n, 0); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_impl_links')).n, 0);
        const fresh = await u.insertModel({ table_name: 'fresh_df' }); u.clear(); assert.equal((await save(u, fresh, ct(true, 'fresh_di'))).status, 200); assert(!u.trace.some(r => /DELETE FROM model_impl_links/.test(r.sql)));
    });
    for (const status of ['CREATED', 'DEVELOPING', 'ONLINE', 'OFFLINE']) await unit(`companion: 新建取保存后父状态 ${status}，包剔簿记，unchanged零写`, async u => {
        const id = await u.insertModel({ status, online_rev: 1, online_package_id: 888, online_by: 'old', online_at: 'old-date' });
        const a = await save(u, id); assert.equal(a.status, 200); const child = await u.get('SELECT * FROM data_models WHERE companion_of=?', [id]);
        assert.equal(child.status, ['CREATED', 'ONLINE'].includes(status) ? 'DEVELOPING' : status); assert.equal(child.config_rev, 1); assert.equal(child.config_mode, 'companion');
        assert.equal(child.update_cycle, 'di'); for (const k of ['online_rev', 'online_package_id', 'online_at', 'online_by', 'current_package_id']) assert.equal(child[k], null);
        const parent = await row(u, id), pkg = await u.get('SELECT * FROM model_versions WHERE id=?', [parent.current_package_id]);
        assert.equal(JSON.parse(parent.dim_config).dwdConfig.changeTracking.companionModelId, child.id); assert.equal(parent.online_rev, 1); assert.equal(parent.config_rev, 2); assert(C.isPackageValid(parent, pkg));
        assert.equal(JSON.parse(pkg.config_snapshot).dim_config.dwdConfig.changeTracking.companionModelId, undefined);
        const before = await u.state(); u.clear(); const same = await save(u, id); assert.equal(same.body.unchanged, true); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
    });
    await unit('companion: 活跃独立转换同步四业务列、重置上线态，清无效关系增伴生版并记账', async u => {
        const id = await u.insertModel({ status: 'ONLINE' }); const target = await u.insertModel({ table_name: 'DWD_CHILD_DI', layer: 'DIM', biz_owner: 'keep', update_cycle: 'dp', table_comment: 'before', status: 'ONLINE', online_rev: 8, current_package_id: 999, online_package_id: 999, online_by: 'old', online_at: 'old' });
        await link(u, target); const a = await save(u, id); assert.equal(a.status, 200); const child = await row(u, target);
        assert.equal(child.companion_of, id); assert.equal(child.layer, 'DIM'); assert.equal(child.biz_owner, 'keep'); assert.equal(child.update_cycle, 'dp'); assert.equal(child.status, 'DEVELOPING'); assert.equal(child.config_rev, 2);
        assert.equal(child.table_comment, '测试 - 变更追踪'); for (const k of ['online_rev', 'online_package_id', 'online_at', 'online_by', 'current_package_id']) assert.equal(child[k], null);
        assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_impl_links')).n, 0); const log = await u.get("SELECT * FROM model_change_logs WHERE model_id=? AND change_type='impl_object'", [target]); assert.deepEqual(JSON.parse(log.before_value), [{ object_id: 101, reg_hash: 'old-hash' }]); assert.deepEqual(JSON.parse(log.after_value), []);
    });
    for (const ownership of ['self', 'unheld', 'no-owner', 'missing-owner']) await unit(`companion: 已删 ${ownership} 同事务恢复、旧行日志TX整行、清关系`, async u => {
        const id = await u.insertModel({ status: 'ONLINE' }); const other = await u.insertModel({ table_name: 'dwd_other_df', dim_config: ct(false) });
        const target = await u.insertModel({ table_name: 'dwd_child_di', is_deleted: 1, companion_of: ownership === 'self' ? id : ownership === 'unheld' ? other : ownership === 'missing-owner' ? 987654 : null, delete_reason: '主表被删除', table_comment: 'old full row', status: 'ONLINE', online_rev: 6, online_package_id: 67, current_package_id: 89 });
        await link(u, target, 0); const before = await row(u, target); assert.equal((await save(u, id)).status, 200); const child = await row(u, target);
        assert.equal(child.id, target); assert.equal(child.is_deleted, 0); assert.equal(child.delete_reason, null); assert.equal(child.companion_of, id); assert.equal(child.status, 'DEVELOPING'); assert.equal(child.online_rev, null); assert.equal(child.current_package_id, null); assert.equal(child.config_rev, 1);
        assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_impl_links')).n, 0); const log = await u.get("SELECT * FROM model_change_logs WHERE model_id=? AND action='RESTORE'", [target]); assert.deepEqual(JSON.parse(log.before_value), before); assert.deepEqual(JSON.parse(log.after_value), child);
    });
    for (const [kind, code] of [['active-owner', 'COMPANION_OWNED_BY_OTHER'], ['held', 'NAME_HELD_BY_COMPANION'], ['links', 'COMPANION_TARGET_HAS_LINKS'], ['target-is-parent', 'COMPANION_TARGET_IS_PARENT'], ['target-is-parent-deleted', 'COMPANION_TARGET_IS_PARENT'], ['target-is-parent-restore', 'COMPANION_TARGET_IS_PARENT'], ['self-name', 'MC_COMPANION_SAME_NAME'], ['bad-name', 'MC_SAVE_CONFIG_INVALID'], ['bad-top-name', 'MC_SAVE_CONFIG_INVALID']]) await unit(`companion: ${kind} 前置拒绝且零事务`, async u => {
        const id = await u.insertModel(); const other = await u.insertModel({ table_name: 'dwd_other_df', dim_config: ct() }); let cfg = ct();
        if (kind === 'self-name') cfg = ct(true, 'DWD_UNIT_DF');
        else if (kind === 'bad-name') cfg = ct(true, 'x;bad');
        else if (kind === 'bad-top-name') cfg.changeTracking = { changeTableName: 'x;bad' };
        else { const target = await u.insertModel({ table_name: 'dwd_child_di', companion_of: ['active-owner', 'held'].includes(kind) ? other : null, is_deleted: ['held', 'target-is-parent-restore'].includes(kind) ? 1 : 0, delete_reason: '主表被删除' });   // target-is-parent-restore（C1f2 MED-1）：目标已删、companion_of 为空、自己有子行 → 走 restore 分支也要拒绝
            if (kind === 'links') await link(u, target, 0);
            // C1f2 B1：转换目标自己已是另一模型的主表（有 companion_of = 目标 id 的行，不论删除态）→ 409 COMPANION_TARGET_IS_PARENT
            if (kind.startsWith('target-is-parent')) await u.insertModel({ table_name: 'dwd_grandchild_di', companion_of: target, is_deleted: kind === 'target-is-parent-deleted' ? 1 : 0, delete_reason: '主表被删除' });
        }
        const before = await u.state(); u.clear(); await assert.rejects(save(u, id, cfg), e => e.code === code && [400, 409].includes(e.status)); assert.deepEqual(u.tx(), []); assert.equal(await u.state(), before);
    });
    for (const deleted of [0, 1]) await unit(`companion: 旧任务保留且不阻塞${deleted ? '恢复' : '转换'}`, async u => {
        const id = await u.insertModel();
        const target = await u.insertModel({ table_name: 'dwd_child_di', is_deleted: deleted });
        await u.run('CREATE TABLE task_pool (id INTEGER PRIMARY KEY, linked_model_id INTEGER, status TEXT)');
        await u.run("INSERT INTO task_pool (id, linked_model_id, status) VALUES (1, ?, 'OPEN')", [target]);
        const service = u.service({ onPrechecked: async label => {
            if (label === 'model-save') await u.run('INSERT INTO task_pool (id, linked_model_id, status) VALUES (2, ?, NULL)', [target]);
        } }).lifecycle;
        assert.equal((await save(u, id, ct(), {}, service)).status, 200);
        const child = await row(u, target);
        assert.equal(child.companion_of, id);
        assert.equal(child.is_deleted, 0);
        assert.deepEqual(await u.get('SELECT * FROM task_pool WHERE id=1'), { id: 1, linked_model_id: target, status: 'OPEN' });
        assert.deepEqual(await u.get('SELECT * FROM task_pool WHERE id=2'), { id: 2, linked_model_id: target, status: null });
    });
    await unit('companion: 保持开启改名P4拒绝，关闭保存再开启新名各增一版，关闭保留online_rev', async u => {
        const id = await u.insertModel(); await save(u, id); const child = await u.get('SELECT * FROM data_models WHERE companion_of=?', [id]); await u.run("UPDATE data_models SET status='ONLINE',online_rev=7,online_package_id=88,online_at='date',online_by='user' WHERE id=?", [child.id]); await link(u, child.id);
        const before = await u.state(); u.clear(); await assert.rejects(save(u, id, ct(true, 'dwd_new_di')), e => e.status === 409 && e.code === 'COMPANION_RENAME_REQUIRES_TOGGLE'); assert.equal(await u.state(), before); assert.deepEqual(u.tx(), []);
        assert.equal((await save(u, id, ct(false))).body.config_rev, 3); const deleted = await row(u, child.id); assert.equal(deleted.is_deleted, 1); assert.equal(deleted.delete_reason, '主表取消变更追踪'); assert.equal(deleted.online_rev, 7); assert.equal(deleted.online_package_id, 88); assert.equal(deleted.status, 'ONLINE'); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_impl_links')).n, 0);
        assert.equal((await save(u, id, ct(true, 'dwd_new_di'))).body.config_rev, 4); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 3);
    });
    await unit('companion: 大小写同名只同步四业务列，ONLINE状态及上线信息、版本均不动', async u => {
        const id = await u.insertModel({ dim_config: ct(), status: 'OFFLINE' }); const target = await u.insertModel({ table_name: 'DWD_CHILD_DI', companion_of: id, status: 'ONLINE', online_rev: 5, online_package_id: 8, online_at: 'at', online_by: 'who', layer: 'DIM', update_cycle: 'dp', biz_owner: 'keep', config_mode: 'companion' });
        const before = await row(u, target); assert.equal((await save(u, id, ct(true, 'Dwd_child_di'))).status, 200); const after = await row(u, target);
        for (const k of Object.keys(before)) if (!['table_comment', 'tech_owner', 'domain', 'dim_config', 'updated_at'].includes(k)) assert.equal(after[k], before[k], k);
        assert.equal(after.table_comment, '测试 - 变更追踪'); assert.equal(after.tech_owner, 'owner'); assert.equal(after.domain, 'd'); assert.equal(JSON.parse(after.dim_config).parentModelId, id);
    });
    for (const change of ['child-meta', 'target-missing', 'owner-config', 'link-set', 'object-state', 'child-empty']) await unit(`companion: 首写绑定 ${change} 快照漂移409空提交`, async u => {
        const id = await u.insertModel(); const owner = await u.insertModel({ table_name: 'dwd_owner_df', dim_config: ct(false) }); const target = change === 'target-missing' || change === 'child-empty' ? null : await u.insertModel({ table_name: 'dwd_child_di', is_deleted: 1, companion_of: owner }); if (target) await link(u, target);
        const service = u.service({ onPrechecked: async label => { if (label !== 'model-save') return;
            if (change === 'child-meta') await u.run("UPDATE data_models SET table_comment='race' WHERE id=?", [target]);
            if (change === 'target-missing') await u.insertModel({ table_name: 'dwd_child_di' });
            if (change === 'owner-config') await u.run('UPDATE data_models SET dim_config=? WHERE id=?', [JSON.stringify(ct()), owner]);
            if (change === 'link-set') await u.run('UPDATE model_impl_links SET role=? WHERE model_id=?', ['race', target]);
            if (change === 'object-state') await u.run('UPDATE model_impl_objects SET is_deleted=0 WHERE id=101');
            if (change === 'child-empty') await u.insertModel({ table_name: 'extra_di', companion_of: id });
        } }).lifecycle; u.clear(); const result = await save(u, id, ct(), {}, service); assert.equal(result.body.code, 'MC_SAVE_CONFLICT'); assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'COMMIT']); assert.equal((await row(u, id)).config_rev, 1); assert.equal((await u.get('SELECT COUNT(*) AS n FROM model_versions')).n, 0);
    });
    for (const fault of ['create-ignore', 'create-status', 'restore-ignore', 'convert-ignore', 'meta-ignore', 'off-ignore', 'id-ignore', 'id-rev', 'owner-late', 'links-late', 'account-ignore', 'off-links-ignore', 'child-log', 'convert-links-late', 'convert-parent-late', 'restore-parent-late', 'meta-state-late', 'off-state-late']) await unit(`companion: ${fault} 后续故障500全事务回滚`, async u => {
        const ownChild = ['meta-ignore', 'off-ignore', 'off-links-ignore', 'meta-state-late', 'off-state-late'].includes(fault);
        const id = await u.insertModel({ dim_config: ownChild ? ct() : null });
        const owner = fault === 'owner-late' ? await u.insertModel({ table_name: 'other_df', dim_config: ct(false) }) : null;
        const target = fault.startsWith('create') || fault === 'id-ignore' || fault === 'id-rev' || fault === 'child-log' ? null : await u.insertModel({ table_name: 'dwd_child_di', is_deleted: ['restore-ignore', 'owner-late', 'links-late', 'restore-parent-late'].includes(fault) ? 1 : 0, companion_of: ownChild ? id : owner, delete_reason: '主表被删除' });
        if (['links-late', 'account-ignore', 'off-links-ignore'].includes(fault)) await link(u, target);
        if (fault === 'create-ignore') await u.run("CREATE TRIGGER bad BEFORE INSERT ON data_models WHEN NEW.companion_of IS NOT NULL BEGIN SELECT RAISE(IGNORE); END");
        if (fault === 'create-status') await u.run("CREATE TRIGGER bad AFTER INSERT ON data_models WHEN NEW.companion_of IS NOT NULL BEGIN UPDATE data_models SET status='ONLINE' WHERE id=NEW.id; END");
        if (['restore-ignore', 'convert-ignore', 'meta-ignore', 'off-ignore'].includes(fault)) await u.run(`CREATE TRIGGER bad BEFORE UPDATE ON data_models WHEN OLD.id=${target} BEGIN SELECT RAISE(IGNORE); END`);
        if (fault === 'id-ignore') await u.run(`CREATE TRIGGER bad BEFORE UPDATE OF dim_config ON data_models WHEN OLD.id=${id} AND NEW.dim_config LIKE '%companionModelId%' BEGIN SELECT RAISE(IGNORE); END`);
        if (fault === 'id-rev') await u.run(`CREATE TRIGGER bad AFTER INSERT ON data_models WHEN NEW.companion_of=${id} BEGIN UPDATE data_models SET config_rev=config_rev+1 WHERE id=${id}; END`);
        if (['account-ignore', 'off-links-ignore'].includes(fault)) await u.run('CREATE TRIGGER bad BEFORE DELETE ON model_impl_links BEGIN SELECT RAISE(IGNORE); END');
        if (fault === 'child-log') await u.run("CREATE TRIGGER bad BEFORE INSERT ON model_change_logs WHEN NEW.action='CREATE' BEGIN SELECT RAISE(IGNORE); END");
        let once = false, writebackChanges = null, guardedChanges = null; const run = async (sql, params) => {
            if (!once && /UPDATE data_models SET is_deleted = 0/.test(sql) && ['owner-late', 'links-late', 'restore-parent-late'].includes(fault)) {
                once = true;
                if (fault === 'restore-parent-late') await u.insertModel({ table_name: 'dwd_grandchild_di', companion_of: target });   // C1f2 MED-1 兜底：预检之后目标被挂上伴生行 → restoreCompanionRowTx（guard）条件写的 NOT EXISTS 落空
                if (fault === 'owner-late') await u.run('UPDATE data_models SET dim_config=? WHERE id=?', [JSON.stringify(ct()), owner]);
                if (fault === 'links-late') await u.run("UPDATE model_impl_links SET role='late' WHERE model_id=?", [target]);
            }
            const convertWrite = /UPDATE data_models SET companion_of = \?/.test(sql);
            const metaWrite = /UPDATE data_models SET table_comment = \?/.test(sql);
            const offWrite = /UPDATE data_models SET is_deleted = 1/.test(sql);
            if (!once && ((convertWrite && fault.startsWith('convert-') && fault.endsWith('-late')) || (metaWrite && fault === 'meta-state-late') || (offWrite && fault === 'off-state-late'))) {
                once = true;
                if (fault === 'convert-links-late') await link(u, target, 0);
                if (fault === 'convert-parent-late') await u.insertModel({ table_name: 'dwd_grandchild_di', companion_of: target });   // C1f2 B1 兜底：预检之后目标被挂上伴生行 → convert 条件写的 NOT EXISTS 落空
                if (fault === 'meta-state-late') await u.run("UPDATE data_models SET status='ONLINE' WHERE id=?", [target]);
                if (fault === 'off-state-late') await u.run("UPDATE data_models SET table_comment='late' WHERE id=?", [target]);
            }
            const result = await u.run(sql, params);
            if (fault === 'restore-parent-late' && /UPDATE data_models SET is_deleted = 0/.test(sql)) guardedChanges = result.changes;
            if (/UPDATE data_models SET dim_config = \? WHERE id = \? AND dim_config IS/.test(sql)) writebackChanges = result.changes;
            if ((convertWrite || metaWrite || offWrite) && fault.endsWith('-late')) guardedChanges = result.changes;
            return result;
        };
        const before = await u.state(); u.clear(); await assert.rejects(save(u, id, fault.startsWith('off') ? ct(false) : ct(), {}, u.service({}, { run }).lifecycle), e => e.status === 500 && e.code === 'MC_INVARIANT');
        if (fault === 'id-rev') assert.equal(writebackChanges, 0, '父rev已变时簿记写自身必须落空，不能靠后面的父表回读代替');
        if (['convert-links-late', 'convert-parent-late', 'restore-parent-late', 'meta-state-late', 'off-state-late'].includes(fault)) assert.equal(guardedChanges, 0, '后续条件写必须自身落空，不能靠写后回读代替条件');
        assert.deepEqual(u.tx(), ['BEGIN IMMEDIATE', 'ROLLBACK']); assert.equal(await u.state(), before);
    });
    await unit('companion: 主表恢复日志before取TX内实际整行（非预检旧副本）', async u => {
        const id = await u.insertModel({ is_deleted: 1, dim_config: ct() }); const child = await u.insertModel({ table_name: 'dwd_child_di', is_deleted: 1, companion_of: id, delete_reason: '主表被删除', table_comment: 'before' });
        const svc = u.service({ onTxBegun: async label => { if (label === 'model-restore') await u.run("UPDATE data_models SET table_comment='tx before' WHERE id=?", [child]); } }).lifecycle;
        assert.equal((await svc.restoreModel({ modelId: id, user: admin, userName: 'unit' })).status, 200); const log = await u.get("SELECT before_value FROM model_change_logs WHERE model_id=? AND action='RESTORE'", [child]); assert.equal(JSON.parse(log.before_value).table_comment, 'tx before');
    });
}
module.exports = { companionCases };

'use strict';
const express = require('express');
const { MC_CODES, ApiError, runExpect, skipTxn } = require('./write-lock');
const { lockReply, sendLockReply, respondApiError } = require('./lock-http');
const { writeModelChangeLog } = require('./change-log');
const { evaluateOnlineGate, isOnlinePackageValid, BLOCKS } = require('./online-gate');
const { MODEL_SNAPSHOT_SQL, VERSION_SNAPSHOT_SQL, INFO_CHILDREN_SQL, COMPANION_ROW_SQL } = require('./save-snapshots');
const nz = v => v == null ? null : v;
const invariant = text => new ApiError(500, 'MC_INVARIANT', text + '，已回滚');

// 上线判定所依据的验收记录集（决定性记录、结构、数据三个编号，去空值、去重）。写变更历史与比对页面所确认的记录集都用它，不许两份代码。
function acceptanceRecordIdsOf(floor) {
    return [...new Set([floor.decisiveRecordId, floor.stageDetail?.structure?.id, floor.stageDetail?.data?.id].filter(v => v != null))];
}
function ackRecordIdsMatch(floor, ackRecordIds) {
    const server = acceptanceRecordIdsOf(floor);
    return server.length > 0 && Array.isArray(ackRecordIds) && ackRecordIds.length === server.length && new Set(ackRecordIds).size === ackRecordIds.length && server.every(v => ackRecordIds.includes(v));
}
async function publishBasePrecheck({ get, canOperateModel }, input) {
    const raw = await get(`SELECT *, ${MODEL_SNAPSHOT_SQL} AS parent_snapshot FROM data_models WHERE id=?`, [input.id]);
    if (!raw || Number(raw.is_deleted) === 1) throw new ApiError(404, 'MC_MODEL_NOT_FOUND', '模型不存在');
    const { parent_snapshot: snapshot, ...model } = raw;
    if (input.user?.role === 'viewer' || !canOperateModel(input.user, model)) throw new ApiError(403, 'MC_PUBLISH_FORBIDDEN', '只有技术负责人、发布者或管理员可以上线或下线');
    if (model.companion_of != null) throw new ApiError(409, 'COMPANION_MANAGED_BY_PARENT', '伴生表随主表上线和下线，不能单独操作');
    if (!['ODS', 'DWD', 'DIM'].includes(String(model.layer).toUpperCase())) throw new ApiError(409, 'LAYER_NOT_SUPPORTED', '该分层暂不支持上线和下线');
    if (model.config_rev !== input.expectedConfigRev) throw new ApiError(409, 'CONFIG_REV_STALE', '配置版本已变化，请刷新后重试', { current_config_rev: model.config_rev });
    const state = await get(`SELECT ${INFO_CHILDREN_SQL} AS snapshot`, [model.id]);
    return { model, snapshot, childSnapshot: state.snapshot, children: JSON.parse(state.snapshot) };
}
async function onlinePrecheck(deps, input) {
    const pre = await publishBasePrecheck(deps, input), m = pre.model;
    const raw = m.current_package_id == null ? null : await deps.get(`SELECT *, ${VERSION_SNAPSHOT_SQL} AS package_snapshot FROM model_versions WHERE id=?`, [m.current_package_id]);
    const pkg = raw ? Object.fromEntries(Object.entries(raw).filter(([k]) => k !== 'package_snapshot')) : null;
    if (!isOnlinePackageValid(m, pkg)) throw new ApiError(409, BLOCKS.package.code, BLOCKS.package.error);
    // 资格与包检查已完成。纯重放确认既有结果，不读验收记录，不写历史。
    if (m.status === 'ONLINE' && m.online_rev === m.config_rev && pre.children.every(c => c.status === 'ONLINE' && c.online_rev === m.config_rev)) return skipTxn(lockReply(200, { already_online: true, config_rev: m.config_rev, online_package_id: m.online_package_id }));
    const records = await deps.all('SELECT * FROM model_test_records WHERE model_id=?', [m.id]);
    // 全集 / 下限两次验收判定与「能否上线、要不要确认提醒」在共用函数里（online-gate.js）；这里只按它的输出抛错。
    const gate = evaluateOnlineGate(m, pkg, records), full = gate.acceptance, floor = gate.package_acceptance;
    if (!gate.can_online) throw new ApiError(409, gate.block_code, gate.block_reason, gate.block_extra);
    if (gate.need_ack && input.ackWarn !== true) throw new ApiError(409, gate.ack_error.code, gate.ack_error.error, gate.ack_error.extra);
    // 页面确认的是它看到的那几条记录；服务端当前算出的记录集与之不一致（确认后又有新记录）就拒绝，不把确认算到别的记录上。
    if (gate.need_ack && !ackRecordIdsMatch(floor, input.ackRecordIds)) throw new ApiError(409, 'MC_ACK_RECORDS_MISMATCH', '所确认的提醒与当前的验收记录不一致，请重新查看提醒后再确认', gate.ack_error.extra);
    const maxRecordId = records.reduce((n, r) => Math.max(n, Number(r.id)), 0), invalidatedCount = records.filter(r => Number(r.invalidated) === 1).length;
    const at = await deps.get("SELECT datetime('now', 'localtime') AS at", []);
    return { ...pre, pkg, packageSnapshot: raw.package_snapshot, full, floor, maxRecordId, invalidatedCount, at: at.at };
}
async function offlinePrecheck(deps, input) {
    const pre = await publishBasePrecheck(deps, input);
    if (pre.model.status !== 'ONLINE') throw new ApiError(409, 'MC_NOT_ONLINE', '只有已上线模型可以下线');
    return pre;
}
function assertRow(actual, expected) {
    if (!actual) throw invariant('模型行消失');
    for (const [k, v] of Object.entries(expected)) if (k !== 'updated_at' && nz(actual[k]) !== nz(v)) throw invariant('模型实际落库结果不一致：' + k);
}
async function publishChildrenTx(run, get, pre, online) {
    for (const row of pre.children) {
        if (online) {
            // mc-write: publish-companion-online
            await runExpect(run, `UPDATE data_models SET status='ONLINE', online_rev=?, updated_at=datetime('now','localtime')
                WHERE id=? AND companion_of=? AND (is_deleted=0 OR is_deleted IS NULL) AND ${COMPANION_ROW_SQL} IS ?`, [pre.model.config_rev, row.id, pre.model.id, JSON.stringify(row)], 1);
        } else {
            // mc-write: publish-companion-offline
            await runExpect(run, `UPDATE data_models SET status='OFFLINE', updated_at=datetime('now','localtime')
                WHERE id=? AND companion_of=? AND (is_deleted=0 OR is_deleted IS NULL) AND ${COMPANION_ROW_SQL} IS ?`, [row.id, pre.model.id, JSON.stringify(row)], 1);
        }
        const after = await get('SELECT * FROM data_models WHERE id=?', [row.id]);
        assertRow(after, { ...row, status: online ? 'ONLINE' : 'OFFLINE', ...(online ? { online_rev: pre.model.config_rev } : {}) });
    }
}
async function publishReadbackTx(get, pre, online, input) {
    const after = await get('SELECT * FROM data_models WHERE id=?', [pre.model.id]);
    assertRow(after, { ...pre.model, status: online ? 'ONLINE' : 'OFFLINE', ...(online ? { online_rev: pre.model.config_rev, online_package_id: pre.model.current_package_id, online_at: pre.at, online_by: input.userName } : {}) });
    const state = await get(`SELECT ${INFO_CHILDREN_SQL} AS snapshot`, [pre.model.id]), children = JSON.parse(state.snapshot);
    if (children.length !== pre.children.length) throw invariant('活跃伴生集合不一致');
    for (let i = 0; i < children.length; i++) assertRow(children[i], { ...pre.children[i], status: online ? 'ONLINE' : 'OFFLINE', ...(online ? { online_rev: pre.model.config_rev } : {}) });
    return { model: after, children };
}
async function publishHistoryTx(run, pre, after, input, online) {
    const type = online ? 'go_online' : 'go_offline';
    const evidence = online ? { config_rev: pre.model.config_rev, package_id: pre.pkg.id, ack_warn: input.ackWarn === true, acceptance_record_ids: acceptanceRecordIdsOf(pre.floor), state: pre.floor.state } : { reason: input.reason };
    await writeModelChangeLog(run, { modelId: pre.model.id, modelName: pre.model.table_name, action: 'STATUS_CHANGE', changeType: type, beforeValue: { model: pre.model }, afterValue: { model: after.model, ...evidence }, changeSummary: online ? `上线 v${pre.model.config_rev}` : '下线：' + input.reason, operatorId: input.user.id, operatorName: input.userName });
    for (let i = 0; i < pre.children.length; i++) {
        const row = pre.children[i];
        if (row.status === after.children[i].status && row.online_rev === after.children[i].online_rev) continue;
        await writeModelChangeLog(run, { modelId: row.id, modelName: row.table_name, action: 'STATUS_CHANGE', changeType: type, beforeValue: row, afterValue: after.children[i], changeSummary: online ? `随主表 v${pre.model.config_rev} 上线` : '随主表下线：' + input.reason, operatorId: input.user.id, operatorName: input.userName });
    }
}
async function onlineTx(run, get, pre, input) {
    // mc-write: publish-parent-online
    const r = await run(`UPDATE data_models SET status='ONLINE', online_rev=config_rev, online_package_id=current_package_id, online_at=?, online_by=?, updated_at=datetime('now','localtime')
        WHERE id=? AND (is_deleted=0 OR is_deleted IS NULL) AND ${MODEL_SNAPSHOT_SQL} IS ?
        AND (SELECT ${VERSION_SNAPSHOT_SQL} FROM model_versions WHERE id=?) IS ? AND ${INFO_CHILDREN_SQL} IS ?
        AND NOT EXISTS(SELECT 1 FROM model_test_records WHERE model_id=? AND id>?)
        AND (SELECT COUNT(*) FROM model_test_records WHERE model_id=? AND invalidated=1)=?`,
    [pre.at, input.userName, pre.model.id, pre.snapshot, pre.pkg.id, pre.packageSnapshot, pre.model.id, pre.childSnapshot, pre.model.id, pre.maxRecordId, pre.model.id, pre.invalidatedCount]);
    if (!r || r.changes === 0) return { conflict: true };
    if (r.changes !== 1) throw invariant('上线首写行数不符');
    await publishChildrenTx(run, get, pre, true);
    const after = await publishReadbackTx(get, pre, true, input);
    await publishHistoryTx(run, pre, after, input, true);
    return after.model;
}
async function offlineTx(run, get, pre, input) {
    // mc-write: publish-parent-offline
    const r = await run(`UPDATE data_models SET status='OFFLINE', updated_at=datetime('now','localtime')
        WHERE id=? AND status='ONLINE' AND (is_deleted=0 OR is_deleted IS NULL) AND ${MODEL_SNAPSHOT_SQL} IS ? AND ${INFO_CHILDREN_SQL} IS ?`, [pre.model.id, pre.snapshot, pre.model.id, pre.childSnapshot]);
    if (!r || r.changes === 0) return { conflict: true };
    if (r.changes !== 1) throw invariant('下线首写行数不符');
    await publishChildrenTx(run, get, pre, false);
    const after = await publishReadbackTx(get, pre, false, input);
    await publishHistoryTx(run, pre, after, input, false);
    return after.model;
}
function createPublishService({ writeLock, get, all, run, logger, canOperateModel }) {
    const withWriteLock = writeLock.scoped(MC_CODES, { logTag: 'mc-publish' }), deps = { get, all, canOperateModel };
    async function goOnline(input) {
        return withWriteLock('model-online', true, async pre => { const r = await onlineTx(run, get, pre, input); return r.conflict ? lockReply(409, { error: '验收或模型状态在上线过程中发生变化，请刷新后重试', code: 'ACCEPTANCE_CHANGED' }) : lockReply(200, { id: r.id, config_rev: r.config_rev, online_rev: r.online_rev, online_package_id: r.online_package_id }); }, async () => onlinePrecheck(deps, input));
    }
    async function goOffline(input) {
        return withWriteLock('model-offline', true, async pre => { const r = await offlineTx(run, get, pre, input); return r.conflict ? lockReply(409, { error: '模型状态在下线过程中发生变化，请刷新后重试', code: 'MC_OFFLINE_CHANGED' }) : lockReply(200, { id: r.id, status: r.status, config_rev: r.config_rev }); }, async () => offlinePrecheck(deps, input));
    }
    return { goOnline, goOffline };
}
function createPublishRouter(deps) {
    const router = express.Router(), service = createPublishService(deps);
    const handle = online => async (req, res) => {
        const id = Number(req.params.id), b = req.body;
        if (!Number.isSafeInteger(id) || id < 1 || !b || typeof b !== 'object' || Array.isArray(b) || !Number.isSafeInteger(b.expected_config_rev) || b.expected_config_rev < 1 || Object.keys(b).some(k => !(online ? ['expected_config_rev', 'ack_warn', 'ack_record_ids'] : ['expected_config_rev', 'reason']).includes(k)) || (online && b.ack_warn !== undefined && typeof b.ack_warn !== 'boolean') || (online && b.ack_record_ids !== undefined && !(Array.isArray(b.ack_record_ids) && b.ack_record_ids.length >= 1 && b.ack_record_ids.length <= 3 && b.ack_record_ids.every(v => Number.isSafeInteger(v) && v >= 1) && new Set(b.ack_record_ids).size === b.ack_record_ids.length)) || (!online && (typeof b.reason !== 'string' || !b.reason.trim() || Array.from(b.reason.trim()).length > 200))) return res.status(400).json({ error: '需要合法模型id、expected_config_rev及上线确认或下线原因（1至200字）', code: 'MC_PUBLISH_REQUEST_INVALID' });
        try { const input = { id, expectedConfigRev: b.expected_config_rev, ackWarn: b.ack_warn, ackRecordIds: b.ack_record_ids, reason: online ? null : b.reason.trim(), user: req.user, userName: req.user.display_name || req.user.username }; return sendLockReply(res, await (online ? service.goOnline(input) : service.goOffline(input)), online ? 'go-online' : 'go-offline', deps.logger); }
        catch (e) { if (respondApiError(res, e)) return; deps.logger.error(`[mc-publish] ${e.stack || e.message}`); return res.status(500).json({ error: '模型上线或下线失败', code: 'MC_PUBLISH_FAILED' }); }
    };
    router.post('/api/models/:id/go-online', deps.authenticateToken, handle(true));
    router.post('/api/models/:id/go-offline', deps.authenticateToken, handle(false));
    return router;
}
module.exports = { createPublishService, createPublishRouter };

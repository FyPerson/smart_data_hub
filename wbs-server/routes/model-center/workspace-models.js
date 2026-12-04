'use strict';

const express = require('express');
const { evaluateAcceptance } = require('./acceptance');
const { MC_CODES } = require('./write-lock');
const { respondApiError } = require('./lock-http');

const CANDIDATE_SQL = `
    SELECT id, table_name, table_comment, layer, status, tech_owner, created_by_id,
           config_rev, updated_at
    FROM data_models
    WHERE (is_deleted = 0 OR is_deleted IS NULL)
      AND (companion_of IS NULL OR companion_of = '')
      AND status IN ('CREATED', 'DEVELOPING', 'ONLINE')
    ORDER BY updated_at DESC, id DESC
`;

function isResponsible(user, model) {
    const name = String(user.display_name || user.username || '').trim().toLowerCase();
    const owner = String(model.tech_owner || '').trim().toLowerCase();
    return (name !== '' && name === owner) ||
        (user.id != null && model.created_by_id != null && String(user.id) === String(model.created_by_id));
}

function createWorkspaceModelsRouter({ writeLock, all, readAcceptanceRecords, authenticateToken, requireNonViewer, canEditModel, canOperateModel, logger }) {
    const router = express.Router();
    const withReadLock = writeLock.scoped(MC_CODES, { logTag: 'mc-workspace' });

    router.get('/api/my-workspace/models', authenticateToken, requireNonViewer, async (req, res) => {
        try {
            // 名单归属与角色能力分开判断。管理员的全局能力不扩大个人名单。
            const user = req.user;
            const { owned, records } = await withReadLock('workspace-models', false, async () => {
                const owned = (await all(CANDIDATE_SQL, [])).filter(model => isResponsible(user, model));
                const onlineIds = owned.filter(model => model.status === 'ONLINE').map(model => model.id);
                const records = await readAcceptanceRecords(onlineIds);
                return { owned, records };
            });
            const models = [];
            for (const model of owned) {
                const needsRecheck = model.status === 'ONLINE' &&
                    evaluateAcceptance(model, records.get(model.id) || []).state === 'stale';
                if (model.status === 'ONLINE' && !needsRecheck) continue;
                models.push({
                    id: model.id,
                    table_name: model.table_name,
                    table_comment: model.table_comment,
                    layer: model.layer,
                    status: model.status,
                    updated_at: model.updated_at,
                    needs_recheck: needsRecheck,
                    abilities: { edit: canEditModel(user, model), operate: canOperateModel(user, model) },
                });
            }
            return res.json({ models });
        } catch (error) {
            if (respondApiError(res, error)) return;
            logger.error('[mc-workspace] 读取负责模型失败', error);
            return res.status(500).json({ code: 'MC_WORKSPACE_MODELS_FAILED', error: '读取负责模型失败' });
        }
    });

    return router;
}

module.exports = { createWorkspaceModelsRouter };

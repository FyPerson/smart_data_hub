'use strict';
const express = require('express');
const { sendLockReply, respondApiError } = require('./lock-http');
const { checkExpectedValues } = require('./info-fields');
function createInfoRouter({ lifecycle, authenticateToken, requireNonViewer, logger }) {
    const router = express.Router();
    router.put('/api/models/:id', authenticateToken, requireNonViewer, async (req, res) => {
        const id = Number(req.params.id), patch = req.body;
        if (!Number.isSafeInteger(id) || id < 1 || !patch || typeof patch !== 'object' || Array.isArray(patch)
            || (patch.expected_config_rev !== undefined && (!Number.isSafeInteger(patch.expected_config_rev) || patch.expected_config_rev < 1))) return res.status(400).json({ error: '模型id或请求体不合法', code: 'MC_INFO_REQUEST_INVALID' });
        const badExpected = checkExpectedValues(patch);
        if (badExpected) return res.status(400).json({ error: badExpected, code: 'MC_INFO_REQUEST_INVALID' });
        try {
            const out = await lifecycle.updateInfo({ id, patch, user: req.user, userName: req.user.display_name || req.user.username });
            return sendLockReply(res, out, 'model-info', logger);
        } catch (e) {
            if (respondApiError(res, e)) return;
            logger.error(`[mc-write:model-info] ${e.stack || e.message}`);
            return res.status(500).json({ error: '更新模型信息失败', code: 'MC_INFO_FAILED' });
        }
    });
    return router;
}
module.exports = { createInfoRouter };

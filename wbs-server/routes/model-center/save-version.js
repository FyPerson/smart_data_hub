'use strict';
const express = require('express');
const { sendLockReply, respondApiError } = require('./lock-http');
function createSaveRouter({ lifecycle, authenticateToken, logger }) {
    const router = express.Router();
    router.post('/api/models/:id/save-version', authenticateToken, async (req, res) => {
        const id = Number(req.params.id);
        const body = req.body || {};
        if (!Number.isSafeInteger(id) || id <= 0 || !Number.isSafeInteger(body.expected_config_rev) || body.expected_config_rev < 1 || !body.config || typeof body.config !== 'object' || Array.isArray(body.config) || Object.keys(body).some(k => !['expected_config_rev', 'config', 'scripts'].includes(k))) {
            return res.status(400).json({ error: '需要合法模型 id、expected_config_rev 与 config 对象', code: 'MC_SAVE_REQUEST_INVALID' });
        }
        try {
            const out = await lifecycle.saveVersion({ id, expectedConfigRev: body.expected_config_rev, config: body.config, scripts: body.scripts, user: req.user, userName: req.user.display_name || req.user.username, origin: 'save' });
            return sendLockReply(res, out, 'save-version', logger);
        } catch (e) {
            if (respondApiError(res, e)) return;
            logger.error(`[mc-write:save-version] ${e.stack || e.message}`);
            return res.status(500).json({ error: '保存版本失败', code: 'MC_SAVE_FAILED' });
        }
    });
    return router;
}
module.exports = { createSaveRouter };

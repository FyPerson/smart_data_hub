'use strict';
const express = require('express'), fs = require('node:fs'), path = require('node:path');
const { MC_CODES, ApiError } = require('./write-lock');
const { respondApiError } = require('./lock-http');
const { uploadsResolveReal } = require('./uploads-guard');
const denied = () => new ApiError(403, 'MC_LEGACY_ATTACHMENT_FORBIDDEN', '附件不属于该模型或路径无法校验');
const missing = () => new ApiError(404, 'MC_LEGACY_ATTACHMENT_NOT_FOUND', '旧附件不存在');
function within(file, root) {
    const relative = path.relative(root.toLowerCase(), file.toLowerCase());
    return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep));
}
function readCandidate(root, relative, resolveReal) {
    const base = resolveReal(root, true), target = path.resolve(root, relative);
    if (base.failClosed || !within(target, path.resolve(root))) throw denied();
    const found = resolveReal(target, true);
    if (found.failClosed || !within(found.real, base.real)) throw denied();
    try {
        if (!fs.statSync(found.real).isFile()) throw denied();
        return fs.readFileSync(found.real);
    } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return null;
        if (e instanceof ApiError) throw e;
        throw denied();
    }
}
function createLegacyAttachmentsRouter({ writeLock, get, all, authenticateToken, uploadDir, archiveDir, logger, resolveReal = uploadsResolveReal }) {
    const router = express.Router(), withReadLock = writeLock.scoped(MC_CODES, { logTag: 'mc-legacy-attachment' });
    const auth = (req, res, next) => req.headers.authorization ? authenticateToken(req, res, next) : res.status(401).json({ error: '请先登录', code: 'MC_LEGACY_ATTACHMENT_AUTH_REQUIRED' });
    const idOf = raw => { const n = Number(raw); if (!Number.isSafeInteger(n) || n < 1) throw new ApiError(400, 'MC_LEGACY_ATTACHMENT_REQUEST_INVALID', 'id不合法'); return n; };
    router.get('/api/models/:id/legacy-attachments/:attId', auth, async (req, res) => {
        try {
            const result = await withReadLock('legacy-attachment-read', false, async () => {
                const id = idOf(req.params.id), attId = idOf(req.params.attId);
                const model = await get('SELECT id, is_deleted FROM data_models WHERE id=?', [id]);
                if (!model || Number(model.is_deleted) === 1) throw new ApiError(404, 'MC_MODEL_NOT_FOUND', '模型不存在');
                const tables = new Set((await all("SELECT name FROM sqlite_master WHERE type='table' AND name IN ('task_pool','task_attachments','model_change_logs')")).map(r => r.name));
                if (tables.size !== 3) throw missing(); // 新建空库没有任务表时是空结果。
                const attachment = await get('SELECT id, task_id, file_name, original_name FROM task_attachments WHERE id=?', [attId]);
                if (!attachment) throw missing();
                const task = await get('SELECT id, linked_model_id, status FROM task_pool WHERE id=?', [attachment.task_id]);
                if (!task) throw missing();
                if (Number(task.linked_model_id) !== id) throw denied();
                const histories = await all("SELECT after_value FROM model_change_logs WHERE model_id=? AND action='LEGACY_TASK' AND change_type='legacy_task'", [id]);
                const migrated = histories.some(h => {
                    const after = JSON.parse(h.after_value);
                    return after && Number(after.task_id) === Number(task.id) && Array.isArray(after.attachments) && after.attachments.some(a => Number(a.id) === attId);
                });
                if (!migrated) throw denied();
                // DB保存的是相对磁盘路径，不做URL解码，保留百分号文件名。
                const relative = attachment.file_name;
                if (typeof relative !== 'string' || !relative || /[\x00-\x1f]/.test(relative) || path.isAbsolute(relative) || /^[A-Za-z]:/.test(relative) || relative.replace(/\\/g, '/').split('/').some(p => !p || p === '.' || p === '..')) throw denied();
                const roots = task.status === 'ARCHIVED' ? [['archive', archiveDir], ['uploads', uploadDir]] : [['uploads', uploadDir], ['archive', archiveDir]];
                const primary = readCandidate(roots[0][1], relative, resolveReal), fallback = readCandidate(roots[1][1], relative, resolveReal);
                if (primary !== null && fallback !== null) logger.warn(`[mc-legacy-attachment] duplicate model=${id} attachment=${attId} primary=${roots[0][0]}`);
                const bytes = primary ?? fallback;
                if (bytes === null) throw missing();
                const name = path.basename(String(attachment.original_name || relative).replace(/\\/g, '/')).replace(/[\x00-\x1f\x7f]/g, '_') || 'attachment';
                return { bytes, name };
            });
            res.type('application/octet-stream'); res.attachment(result.name); return res.send(result.bytes);
        } catch (e) {
            if (respondApiError(res, e)) return;
            logger.error('[mc-legacy-attachment] read failed');
            return res.status(500).json({ error: '读取旧附件失败', code: 'MC_LEGACY_ATTACHMENT_READ_FAILED' });
        }
    });
    return router;
}
module.exports = { createLegacyAttachmentsRouter };

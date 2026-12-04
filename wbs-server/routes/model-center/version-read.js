'use strict';
const express = require('express');
const { MC_CODES, ApiError } = require('./write-lock');
const { respondApiError } = require('./lock-http');
const { VERSION_FIELDS } = require('./save-snapshots');
const { scriptRecords } = require('./version-codec');
const SUMMARY_FIELDS = VERSION_FIELDS.filter(k => !['config_snapshot', 'scripts'].includes(k));
function scriptsOf(pkg) {
    let scripts;
    try { scripts = JSON.parse(pkg.scripts); } catch (_) { throw new ApiError(500, 'MC_VERSION_DATA_INVALID', '版本包脚本数据不合法'); }
    if (!Array.isArray(scripts) || scripts.some(s => !s || typeof s.name !== 'string' || typeof s.content !== 'string')) throw new ApiError(500, 'MC_VERSION_DATA_INVALID', '版本包脚本数据不合法');
    const expected = scriptRecords(scripts);
    if (new Set(scripts.map(s => s.name)).size !== scripts.length || scripts.some(s => { const item = expected.find(x => x.name === s.name); return item.bytes !== s.bytes || item.sha256 !== s.sha256; })) throw new ApiError(500, 'MC_VERSION_DATA_INVALID', '版本包脚本摘要不一致');
    return scripts;
}
function createVersionReadRouter({ writeLock, get, all, authenticateToken, logger }) {
    const router = express.Router(), withReadLock = writeLock.scoped(MC_CODES, { logTag: 'mc-version-read' });
    // 新版本包读取契约：未登录为401；已有鉴权器继续负责校验实际token。
    const auth = (req, res, next) => req.headers.authorization ? authenticateToken(req, res, next) : res.status(401).json({ error: '请先登录', code: 'MC_VERSION_AUTH_REQUIRED' });
    const idOf = raw => { const n = Number(raw); if (!Number.isSafeInteger(n) || n < 1) throw new ApiError(400, 'MC_VERSION_REQUEST_INVALID', 'id不合法'); return n; };
    async function modelOf(id) { const m = await get('SELECT id, current_package_id, online_package_id FROM data_models WHERE id = ?', [id]); if (!m) throw new ApiError(404, 'MC_MODEL_NOT_FOUND', '模型不存在'); return m; }
    async function packageOf(modelId, vid) { const p = await get('SELECT * FROM model_versions WHERE id = ? AND model_id = ?', [vid, modelId]); if (!p) throw new ApiError(404, 'MC_VERSION_NOT_FOUND', '版本包不存在'); return p; }
    const handle = fn => async (req, res) => {
        try {
            const value = await withReadLock('version-read', false, async () => fn(req));
            if (value.download) { res.type('application/sql; charset=utf-8'); res.attachment(value.download.name); return res.send(Buffer.from(value.download.content, 'utf8')); }
            return res.json(value);
        } catch (e) { if (respondApiError(res, e)) return; logger.error(`[mc-version-read] ${e.message}`); return res.status(500).json({ error: '读取版本包失败', code: 'MC_VERSION_READ_FAILED' }); }
    };
    router.get('/api/models/:id/versions', auth, handle(async req => {
        const id = idOf(req.params.id), model = await modelOf(id);
        const rows = await all(`SELECT ${SUMMARY_FIELDS.join(', ')}, json_array_length(scripts) AS script_count FROM model_versions WHERE model_id = ? ORDER BY id DESC`, [id]);
        return { versions: rows, current_package_id: model.current_package_id, online_package_id: model.online_package_id };
    }));
    router.get('/api/models/:id/versions/:vid', auth, handle(async req => {
        const id = idOf(req.params.id); await modelOf(id);
        const pkg = await packageOf(id, idOf(req.params.vid));
        return { ...pkg, config_snapshot: JSON.parse(pkg.config_snapshot), scripts: scriptsOf(pkg), ...(pkg.origin === 'migration_legacy_files' ? { config_snapshot_note: '配置为迁移时的当前配置' } : {}) };
    }));
    router.get('/api/models/:id/versions/:vid/scripts/:name', auth, handle(async req => {
        const id = idOf(req.params.id); await modelOf(id);
        const pkg = await packageOf(id, idOf(req.params.vid)), script = scriptsOf(pkg).find(s => s.name === req.params.name);
        if (!script) throw new ApiError(404, 'MC_VERSION_SCRIPT_NOT_FOUND', '脚本不存在');
        return { download: script };
    }));
    router.get('/api/models/:id/scripts', auth, handle(async req => {
        const id = idOf(req.params.id), model = await modelOf(id);
        if (model.current_package_id == null) return { scripts: [], savedAt: null, savedBy: null, packageId: null };
        const pkg = await packageOf(id, model.current_package_id);
        return { scripts: scriptsOf(pkg).map(({ name, bytes, sha256 }) => ({ name, fileName: name, bytes, sha256, downloadUrl: `/api/models/${id}/versions/${pkg.id}/scripts/${encodeURIComponent(name)}` })), savedAt: pkg.created_at, savedBy: pkg.created_by_name, packageId: pkg.id };
    }));
    router.get('/api/models/:id/script-content', auth, handle(async req => {
        if (typeof req.query.fileName !== 'string' || !req.query.fileName) throw new ApiError(400, 'MC_VERSION_REQUEST_INVALID', '缺少fileName参数');
        const id = idOf(req.params.id), model = await modelOf(id);
        if (model.current_package_id == null) return { content: null, exists: false, modified: false, packageId: null };
        const pkg = await packageOf(id, model.current_package_id), script = scriptsOf(pkg).find(s => s.name === req.query.fileName);
        return { content: script ? script.content : null, exists: !!script, modified: false, packageId: pkg.id };
    }));
    return router;
}
module.exports = { createVersionReadRouter };

'use strict';
const fs = require('node:fs');
const path = require('node:path');

// 从 server.js 原样迁出：仅不存在回落词法路径，其余解析失败一律 fail-closed。
function uploadsResolveReal(p, strict) {
    try {
        return { real: fs.realpathSync.native(p) };
    } catch (e) {
        if (!strict || (e && (e.code === 'ENOENT' || e.code === 'ENOTDIR'))) return { real: path.resolve(p) };
        return { failClosed: true };
    }
}
const { MARKER } = require('./access-schema');
const inside = (target, root) => target === root || target.startsWith(root + path.sep);
function createUploadsGuard({ uploadDir, logger, resolveReal = uploadsResolveReal, setTimer = setTimeout, clearTimer = clearTimeout }) {
    const protectedDirs = ['issue-lite', 'quick-log', 'legacy-archive', 'sysbuild', 'incident']
        .map(m => resolveReal(path.join(uploadDir, m), false).real.toLowerCase());
    let state = { ready: false, migrated: null, entries: 0, expected: null };
    let paths = [], query, timer = null, loading = null, delay = 1000, stopped = false, warned = false;

    function middleware(req, res, next) {
        let decodedPath;
        try {
            decodedPath = decodeURIComponent(req.path);
        } catch (_) {
            return res.status(400).json({ error: '非法路径编码', code: 'BAD_PATH_ENCODING' });
        }
        if (/[\x00-\x1f]/.test(decodedPath)) {
            return res.status(400).json({ error: '非法路径字符', code: 'BAD_PATH_ENCODING' });
        }
        const resolved = resolveReal(path.join(uploadDir, decodedPath), true);
        if (resolved.failClosed) {
            return res.status(403).json({ error: '附件路径无法校验', code: 'DIRECT_ACCESS_FORBIDDEN' });
        }
        const realTarget = resolved.real.toLowerCase();
        const blocked = protectedDirs.some(pd => realTarget === pd || realTarget.startsWith(pd + path.sep));
        if (blocked) {
            return res.status(403).json({ error: '附件请通过登录后的下载入口获取', code: 'DIRECT_ACCESS_FORBIDDEN' });
        }
        if (!state.ready) return res.status(503).json({ error: '附件保护清单尚未就绪，请稍后重试', code: 'MC_UPLOADS_GUARD_NOT_READY' });
        if (state.migrated && paths.some(p => p.kind === 'dir' ? inside(realTarget, p.real) : realTarget === p.real)) {
            return res.status(403).json({ error: '附件请通过登录后的下载入口获取', code: 'DIRECT_ACCESS_FORBIDDEN' });
        }
        next();
    }
    function archiveMiddleware(req, res) {
        return res.status(403).json({ error: '归档附件请通过登录后的下载入口获取', code: 'DIRECT_ACCESS_FORBIDDEN' });
    }
    async function readList() {
        const tables = await query("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'mc_migrations'");
        if (!tables.length) return { migrated: false, paths: [], expected: null };
        const markers = await query('SELECT detail FROM mc_migrations WHERE name = ?', [MARKER]);
        if (!markers.length) return { migrated: false, paths: [], expected: null };
        const detail = JSON.parse(markers[0].detail);
        if (!detail || !Number.isSafeInteger(detail.protected_count) || detail.protected_count < 0) throw new Error('迁移标记缺少合法 protected_count');
        const rows = await query('SELECT rel_path, kind, source FROM mc_protected_paths');
        if (rows.length !== detail.protected_count) throw new Error('保护清单条目数与迁移标记不符');
        const root = resolveReal(uploadDir, true);
        if (root.failClosed) throw new Error('上传根路径无法校验');
        const rootReal = root.real.toLowerCase();
        const result = [];
        for (const row of rows) {
            if (typeof row.rel_path !== 'string' || !row.rel_path || /[\x00-\x1f]/.test(row.rel_path) || path.isAbsolute(row.rel_path) || !['dir', 'file'].includes(row.kind)) throw new Error('保护清单项不合法');
            const resolved = resolveReal(path.join(uploadDir, row.rel_path), true);
            if (resolved.failClosed || !inside(resolved.real.toLowerCase(), rootReal)) throw new Error('保护清单路径无法校验或位于上传根外');
            result.push({ real: resolved.real.toLowerCase(), kind: row.kind });
        }
        return { migrated: true, paths: result, expected: detail.protected_count };
    }
    function load() {
        if (loading) return loading;
        if (stopped) return Promise.resolve(false);
        if (timer !== null) { clearTimer(timer); timer = null; }
        state = { ready: false, migrated: null, entries: 0, expected: null };
        loading = Promise.resolve().then(readList).then(result => {
            if (stopped) return false;
            paths = result.paths;
            state = { ready: true, migrated: result.migrated, entries: paths.length, expected: result.expected };
            delay = 1000;
            if (!result.migrated && !warned) { warned = true; logger.warn('[uploads-guard] 数据库尚未迁移，沿用四目录保护'); }
            return true;
        }).catch(error => {
            if (stopped) return false;
            paths = [];
            logger.error(`[uploads-guard] 保护清单加载失败，保持503并重试：${error.message}`);
            timer = setTimer(() => { timer = null; return load(); }, delay);
            if (timer && typeof timer.unref === 'function') timer.unref();
            delay = Math.min(delay * 2, 30000);
            return false;
        }).finally(() => { loading = null; });
        return loading;
    }
    function start(all) {
        if (typeof all !== 'function') throw new TypeError('uploads guard 需要只读查询函数');
        query = all;
        return load();
    }
    function stop() { stopped = true; if (timer !== null) clearTimer(timer); timer = null; }
    const getReadiness = () => ({ ready: state.ready, code: state.ready ? null : 'NOT_READY', migrated: state.migrated, entries: state.entries, expected: state.expected });
    return { middleware, archiveMiddleware, start, load, stop, getReadiness };
}
module.exports = { createUploadsGuard, uploadsResolveReal, MARKER };

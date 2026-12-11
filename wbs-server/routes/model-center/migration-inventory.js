'use strict';
const fs = require('node:fs'), path = require('node:path');
const C = require('./version-codec');
const P = require('./migration-packages');
const { deriveCompanionTableName, isHeldByParent } = require('./register');
const MODULE_ROOTS = Object.freeze(['collab', 'issues', 'issue-lite', 'quick-log', 'legacy-archive', 'correction', 'sys-iteration', 'sysbuild', 'incident']);
const canonical = value => P.relativePath(value).toLowerCase();
function covers(entries, rel) {
    const target = canonical(rel);
    return entries.some(p => { const parent = canonical(p.rel_path); return target === parent || (p.kind === 'dir' && target.startsWith(parent + '/')); });
}
function planProtection(data, { uploads }) {
    const existing = data.protectedPaths || [], candidates = new Map(), owners = new Set(), referencedRoots = new Set();
    const unclassified = [], specialDirectories = [], orphans = [];
    for (const row of existing) { canonical(row.rel_path); if (!['dir', 'file'].includes(row.kind)) throw new Error('既有保护清单kind不合法'); }
    const add = (value, kind, source) => {
        const rel = P.relativePath(value), key = rel.toLowerCase();
        const item = candidates.get(key) || { rel_path: rel, kind, sources: new Set() };
        if (kind === 'dir') item.kind = 'dir';
        item.sources.add(source); candidates.set(key, item);
        const owner = rel.split('/')[0].toLowerCase(); owners.add(owner); referencedRoots.add(owner);
        if (rel.split('/').some(p => /[. ]$/.test(p))) specialDirectories.push({ rel_path: rel, source });
    };
    for (const m of data.models) if (m.script_path) add(m.script_path, 'dir', 'data_models:' + m.id);
    for (const t of data.tasks) if (t.file_path) {
        const rel = P.relativePath(t.file_path), slash = rel.lastIndexOf('/');
        add(slash < 0 ? rel : rel.slice(0, slash), slash < 0 ? 'file' : 'dir', 'task_pool:' + t.id);
    }
    for (const a of data.attachments) if (a.file_name) {
        const rel = P.relativePath(a.file_name), slash = rel.lastIndexOf('/');
        add(slash < 0 ? rel : rel.slice(0, slash), slash < 0 ? 'file' : 'dir', 'task_attachments:' + a.id);
    }
    for (const u of data.uploadOwners || []) for (const name of [u.username, u.display_name]) {
        if (typeof name === 'string' && name && !/[\\/\x00-\x1f]/.test(name) && name !== '.' && name !== '..') owners.add(name.toLowerCase());
    }
    const moduleRoots = new Set(MODULE_ROOTS);
    for (const name of referencedRoots) if (moduleRoots.has(name)) unclassified.push({ kind: 'namespace_collision', rel_path: name });
    const root = P.nativePath(uploads);
    let realRoot;
    try { realRoot = fs.realpathSync.native(root); } catch (e) { if (e.code !== 'ENOENT' && e.code !== 'ENOTDIR') throw e; }
    if (realRoot) for (const first of fs.readdirSync(realRoot, { withFileTypes: true })) {
        const firstKey = first.name.toLowerCase(), firstPath = path.join(realRoot, first.name);
        if (moduleRoots.has(firstKey)) continue;
        const realFirst = fs.realpathSync.native(firstPath);
        if (!P.contained(realFirst, realRoot)) { unclassified.push({ kind: 'outside_root', rel_path: first.name }); continue; }
        if (!fs.statSync(realFirst).isDirectory()) {
            if (!covers([...existing, ...candidates.values()], first.name)) unclassified.push({ kind: 'root_file', rel_path: first.name });
            continue;
        }
        if (!owners.has(firstKey)) { unclassified.push({ kind: 'unknown_owner_root', rel_path: first.name }); continue; }
        for (const second of fs.readdirSync(realFirst, { withFileTypes: true })) {
            const rel = first.name + '/' + second.name, realSecond = fs.realpathSync.native(path.join(realFirst, second.name));
            if (!P.contained(realSecond, realRoot)) { unclassified.push({ kind: 'outside_root', rel_path: rel }); continue; }
            if (fs.statSync(realSecond).isDirectory()) {
                if (!candidates.has(canonical(rel)) && !existing.some(p => canonical(p.rel_path) === canonical(rel) && p.kind === 'dir')) {
                    orphans.push(rel); add(rel, 'dir', 'orphan_directory');
                }
            } else if (!covers([...existing, ...candidates.values()], rel)) unclassified.push({ kind: 'owner_root_file', rel_path: rel });
        }
    }
    const toInsert = [];
    for (const [key, item] of candidates) {
        const prior = existing.filter(p => canonical(p.rel_path) === key);
        if (prior.length) {
            if (item.kind === 'dir' && !prior.some(p => p.kind === 'dir')) unclassified.push({ kind: 'existing_kind_conflict', rel_path: item.rel_path });
            continue;
        }
        toInsert.push({ rel_path: item.rel_path, kind: item.kind, source: C.stableJson([...item.sources].sort(C.codePointCompare)) });
    }
    toInsert.sort((a, b) => C.codePointCompare(a.rel_path, b.rel_path));
    return { entries: existing.concat(toInsert), toInsert, orphans: orphans.sort(C.codePointCompare), specialDirectories, unclassified, requiresDecision: unclassified.length > 0 };
}
function planCompanions(data, at) {
    const models = data.models, byId = new Map(models.map(m => [Number(m.id), m]));
    const updates = [], missing = [], supplemental = [];
    for (const child of models) {
        if (child.companion_of == null || child.companion_of === '') continue;
        const parent = byId.get(Number(child.companion_of)), name = parent ? deriveCompanionTableName(parent) : null;
        if (Number(child.is_deleted) !== 1 && (!parent || Number(parent.is_deleted) === 1)) {
            updates.push({ model_id: child.id, branch: 'ORPHAN_COMPANION', before: child,
                changes: { is_deleted: 1, deleted_at: at, deleted_by: null, delete_reason: !parent ? '迁移：孤立伴生表' : name && String(name).toLowerCase() === String(child.table_name).toLowerCase() ? '主表被删除' : '主表取消变更追踪' } });
        } else if (Number(child.is_deleted) === 1 && child.delete_reason === '主表被删除' && parent && (name === null || String(name).toLowerCase() !== String(child.table_name).toLowerCase())) {
            updates.push({ model_id: child.id, branch: 'COMPANION_NOT_NEEDED', before: child, changes: { delete_reason: '主表取消变更追踪' } });
        } else if (Number(child.is_deleted) !== 1 && parent && Number(parent.is_deleted) !== 1 && name === null) supplemental.push({ model_id: child.id, branch: 'ACTIVE_COMPANION_DISABLED_PARENT' });
        else if (Number(child.is_deleted) === 1 && parent && Number(parent.is_deleted) !== 1 && isHeldByParent(child, parent)) supplemental.push({ model_id: child.id, branch: 'HELD_CHILD_ACTIVE_PARENT' });
    }
    for (const parent of models) {
        if (Number(parent.is_deleted) === 1 || (parent.companion_of != null && parent.companion_of !== '')) continue;
        const name = deriveCompanionTableName(parent);
        if (!name) continue;
        const found = models.some(c => Number(c.companion_of) === Number(parent.id) && String(c.table_name).toLowerCase() === String(name).toLowerCase() && (Number(c.is_deleted) !== 1 || isHeldByParent(c, parent)));
        if (!found) missing.push({ model_id: parent.id, branch: 'MISSING_COMPANION', expected_name: name });
    }
    return { updates, missing, supplemental };
}
module.exports = { MODULE_ROOTS, canonical, covers, planProtection, planCompanions };

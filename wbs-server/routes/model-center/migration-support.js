'use strict';
const fs = require('node:fs'), path = require('node:path');
const C = require('./version-codec'), P = require('./migration-packages');
const { createVersionReadRouter } = require('./version-read');
// 预检阶段由本模块和入口主动给出的拒绝（外审 92 L-1）。文案是固定文本，不带路径和业务数据，入口原样输出给操作者；
// 系统错误（文件不存在等）不走这个类，入口只输出错误码。
class PreflightError extends Error {
    constructor(message) { super(message); this.name = 'PreflightError'; this.code = 'MC_MIGRATION_PREFLIGHT'; }
}
function sameFile(left, right) {
    if (path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase()) return true;
    if (!fs.existsSync(left) || !fs.existsSync(right)) return false;
    const a = fs.statSync(left, { bigint: true }), b = fs.statSync(right, { bigint: true });
    if (a.ino === 0n || b.ino === 0n) throw new PreflightError('无法可靠核对库文件身份');
    return a.dev === b.dev && a.ino === b.ino;
}
function mainWorkspace(project) {
    const dotgit = path.join(project, '.git');
    let stat;
    try {
        stat = fs.statSync(dotgit);
    } catch (e) { if (e.code === 'ENOENT') return project; throw e; }
    if (stat.isDirectory()) return project;
    const match = /^gitdir:\s*(.+)\s*$/m.exec(fs.readFileSync(dotgit, 'utf8'));
    if (!match) throw new PreflightError('工作树git身份不合法');
    const gitdir = path.resolve(project, match[1].trim());
    return path.dirname(path.resolve(gitdir, fs.readFileSync(path.join(gitdir, 'commondir'), 'utf8').trim()));
}
function newOutput(value, label, roots) {
    if (!value) throw new PreflightError('必须显式指定' + label);
    const absolute = path.resolve(value), dir = fs.realpathSync.native(path.dirname(absolute)), output = path.join(dir, path.basename(absolute));
    if (fs.existsSync(output)) throw new PreflightError(label + '必须是新文件');
    for (const root of Object.values(roots)) if (root && P.contained(output.toLowerCase(), path.resolve(root).toLowerCase())) throw new PreflightError('报告不得写入只读脚本根');
    return output;
}
function validatePaths(options, liveFiles) {
    if (!options.db || !options.uploads || !options.report || !options.manifest) throw new PreflightError('需要--db、--uploads、--report、--manifest');
    const db = fs.realpathSync.native(path.resolve(options.db));
    if (!fs.statSync(db).isFile()) throw new PreflightError('--db须为既有普通库文件');
    const live = liveFiles.some(file => sameFile(db, file));
    if (live && !(options.inPlace && options.mode === 'apply' && options.backup)) throw new PreflightError('业务库原地迁移须--in-place --apply --backup；dry-run 请使用停服备份的独立复制件');
    if (options.inPlace && !live) throw new PreflightError('--in-place仅用于明确的业务库路径');
    const uploads = fs.realpathSync.native(path.resolve(options.uploads));
    if (!fs.statSync(uploads).isDirectory()) throw new PreflightError('--uploads须为既有只读目录');
    const archivePath = path.resolve(options.archive || path.join(path.dirname(uploads), 'archive'));
    const archive = fs.existsSync(archivePath) ? fs.realpathSync.native(archivePath) : archivePath;
    if (fs.existsSync(archive) && !fs.statSync(archive).isDirectory()) throw new PreflightError('--archive须为目录或不存在的空根');
    const roots = { uploads, archive }, report = newOutput(options.report, '--report', roots), manifest = newOutput(options.manifest, '--manifest', roots);
    const protectedExport = newOutput(options.protectedExport || manifest.replace(/\.json$/i, '') + '.protected.json', '--protected-export', roots);
    const backup = options.backup ? newOutput(options.backup, '--backup', roots) : null;
    if (!/\.md$/i.test(report) || !/\.json$/i.test(manifest) || !/\.json$/i.test(protectedExport)) throw new PreflightError('报告用.md，清单/保护导出用.json');
    const outputs = [report, manifest, protectedExport, backup].filter(Boolean);
    if (new Set(outputs.map(s => s.toLowerCase())).size !== outputs.length) throw new PreflightError('输出文件不能同名');
    return { db, roots, report, manifest, protectedExport, backup };
}
function reserve(file) { return { file, fd: fs.openSync(file, 'wx') }; }
function writeReserved(output, value) {
    const bytes = Buffer.from(typeof value === 'string' ? value : JSON.stringify(value, null, 2), 'utf8');
    let offset = 0;
    while (offset < bytes.length) { const n = fs.writeSync(output.fd, bytes, offset, bytes.length - offset, offset); if (!n) throw new Error('报告写入无进展'); offset += n; }
    fs.ftruncateSync(output.fd, bytes.length); fs.fsyncSync(output.fd);
}
function removePrivate(dir) {
    for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name), stat = fs.lstatSync(file);
        if (stat.isSymbolicLink()) throw new Error('私有迁移临时目录不应含联接');
        if (stat.isDirectory()) removePrivate(file); else fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
}
function sqlBody(text) {
    // 仅供对照报告判“注释差异”，不参与建包/上线放行；字符串和引用标识符原样保留。
    let out = '', i = 0, space = false;
    while (i < text.length) {
        const ch = text[i];
        if (text.startsWith('--', i)) { const end = text.indexOf('\n', i); i = end < 0 ? text.length : end; space = true; continue; }
        if (text.startsWith('/*', i)) { const end = text.indexOf('*/', i + 2); i = end < 0 ? text.length : end + 2; space = true; continue; }
        if (/\s/.test(ch)) { space = true; i++; continue; }
        if (space && out) out += ' '; space = false;
        if (ch === "'" || ch === '"' || ch === '[') {
            const close = ch === '[' ? ']' : ch; let value = ch; i++;
            while (i < text.length) { value += text[i]; if (text[i++] === close) { if (text[i] === close) value += text[i++]; else break; } }
            out += value; continue;
        }
        out += ch; i++;
    }
    return out.trim();
}
function differenceCategory(plan) {
    if (plan.branch !== 'M1-D26') return null;
    const old = plan.source.scripts, next = plan.current.scripts, layer = String(plan.model.layer).toUpperCase();
    const ddl = list => list.filter(s => /_DDL\.sql$/i.test(s.name)).map(s => s.content).join('\n');
    const a = ddl(old), b = ddl(next);
    if (layer === 'ODS') {
        if (!/\bDROP\s+TABLE\b/i.test(a) && /\bDROP\s+TABLE\b/i.test(b)) return 'A';
        const name = /--\s*表名:\s*([^\r\n]+)/.exec(a)?.[1]?.trim();
        if (name && name !== plan.model.table_name && P.generatedEqual(old.map(s => ({ name: s.name.split(name).join(plan.model.table_name), content: s.content.split(name).join(plan.model.table_name) })), next)) return 'C';
        const comment = /--\s*描述:\s*([^\r\n]*)/.exec(a)?.[1] ?? null, current = String(plan.model.table_comment ?? '');
        if (comment !== null && comment !== current) {
            const escaped = comment.replace(/'/g, "''");
            const replaced = old.map(s => ({ ...s, content: escaped === comment ? s.content.split(comment).join(current) : s.content.split(escaped).join(current.replace(/'/g, "''")).split(comment).join(current) }));
            if (P.generatedEqual(replaced, next)) return 'B';
        }
    }
    if (layer === 'DIM' && !a) return 'G';
    if (layer === 'DWD') {
        const companion = list => list.filter(s => /_变更追踪DDL\.sql$/.test(s.name));
        const missing = companion(next).length > 0 && companion(old).length === 0;
        const ordinary = list => C.scriptRecords(list.filter(s => !/_变更追踪DDL\.sql$/.test(s.name)).map(s => ({ name: s.name, content: sqlBody(s.content) })));
        const bodiesEqual = C.stableJson(ordinary(old)) === C.stableJson(ordinary(next));
        if (missing) return bodiesEqual ? 'F' : 'E';
        if (bodiesEqual) return 'D';
    }
    return 'OTHER';
}
function c0Differences(plans, inventory, c0) {
    if (!c0) return { provided: false, added: [], removed: [], changed: [], orphan_added: [], orphan_removed: [] };
    const prior = new Map((c0.models || []).map(m => [Number(m.id), m])), current = new Map(plans.map(p => [Number(p.model_id), p]));
    const added = [], removed = [], changed = [];
    for (const [id, p] of current) {
        const old = prior.get(id);
        if (!old) { added.push(id); continue; }
        const branch = old.branch === 'M1' && (old.generator_match === 0 || old.generator_match === '0') ? 'M1-D26' : old.branch;
        const category = differenceCategory(p), oldCategory = c0.categories?.[id] ?? null;
        if (p.branch !== branch || (oldCategory && category !== oldCategory)) changed.push({ id, before_branch: branch, after_branch: p.branch, before_category: oldCategory, after_category: category });
    }
    for (const id of prior.keys()) if (!current.has(id)) removed.push(id);
    return { provided: true, added, removed, changed, orphan_added: inventory.orphans.filter(p => !(c0.orphans || []).includes(p)), orphan_removed: (c0.orphans || []).filter(p => !inventory.orphans.includes(p)) };
}
async function verifyApiReadability({ get, all, versions }) {
    const router = createVersionReadRouter({ get, all, authenticateToken: (req, res, next) => next(), logger: { error() {} },
        writeLock: { scoped: () => async (label, txn, fn) => { if (txn) throw new Error('读包检查不准开写事务'); return fn(); } } });
    const invoke = async (routePath, params) => {
        const layer = router.stack.find(l => l.route?.path === routePath && l.route.methods.get);
        if (!layer) throw new Error('真实版本读取API缺失');
        const result = { status: 200 }, res = { status(n) { result.status = n; return this; }, type() { return this; }, attachment() { return this; }, json(value) { result.body = value; return this; }, send(value) { result.body = value; return this; } };
        const req = { headers: { authorization: 'offline-authorized-read-check' }, params, query: {} };
        const next = async index => { if (index < layer.route.stack.length) return layer.route.stack[index].handle(req, res, () => next(index + 1)); };
        await next(0);
        if (result.status !== 200) throw new Error('版本API读包失败');
        return result.body;
    };
    let files = 0;
    for (const version of versions) {
        const pkg = await invoke('/api/models/:id/versions/:vid', { id: String(version.model_id), vid: String(version.id) });
        if (pkg.id !== version.id) throw new Error('版本API返回身份错误');
        if (version.origin === 'migration_legacy_files' && pkg.config_snapshot_note !== '配置为迁移时的当前配置') throw new Error('原样包说明缺失');
        for (const script of JSON.parse(version.scripts)) {
            const bytes = await invoke('/api/models/:id/versions/:vid/scripts/:name', { id: String(version.model_id), vid: String(version.id), name: script.name });
            if (!Buffer.isBuffer(bytes) || !bytes.equals(Buffer.from(script.content, 'utf8'))) throw new Error('版本API脚本字节错误');
            files++;
        }
    }
    return { packages: versions.length, scripts: files, listener_started: false };
}
const md = value => String(value == null ? '' : value).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\|/g, '&#124;').replace(/`/g, '&#96;').replace(/\r?\n/g, '<br>');
function renderReport(report) {
    const lines = ['# #121 C2 迁移对照报告', '', `- 模式：${report.mode}；指定库已应用：${report.applied}；已存在标记：${report.already_applied}`, `- 时刻：${report.at}；标记：${report.marker}`, `- 汇总：${JSON.stringify(report.counts)}`, '', '| id | table_name | layer | before_status | after_status | config_mode | branch | M5 | current_package_id | legacy_package_id | floor | source_root | source_dir | files_hash | category | fallback | original_missing |', '|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|'];
    for (const row of report.models || []) lines.push('| ' + [row.id, row.table_name, row.layer, row.before_status, row.after_status, row.config_mode, row.branch, row.m5, row.current_package_id, row.legacy_package_id, row.accept_floor_record_id, row.source?.root, row.source?.dir, row.source?.files_hash, row.category, row.fallback, row.source?.original_missing].map(md).join(' | ') + ' |');
    lines.push('', '## 集合与API核对', '', '```json', JSON.stringify({ reconciliation: report.reconciliation, api_readability: report.api_readability }, null, 2), '```', '', '## C0差集与迁移清单', '', '```json', JSON.stringify({ c0_diff: report.c0_diff, unlinked_tasks: report.unlinked_tasks, inflight_snapshot_tasks: report.inflight_snapshot_tasks, companion: report.companion, special_directories: report.special_directories, warnings: report.warnings }, null, 2), '```', '', 'A类ODS模板从“不存在则建”改为“先删后建”；此报告与版本包不证明数仓实际在跑的脚本已匹配，不直接执行模板。', '');
    return lines.join('\n');
}
module.exports = { PreflightError, sameFile, mainWorkspace, validatePaths, reserve, writeReserved, removePrivate, sqlBody, differenceCategory, c0Differences, verifyApiReadability, renderReport };

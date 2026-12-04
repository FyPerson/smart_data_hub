'use strict';
// #121 C10 停服演练前的离线只读盘点。只接受 work/<批次>/source，再复制 SQLite 文件组后读取。
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const sqlite = require('sqlite3');
const audit = require('./lib/mc-backup-model-audit');
const { relativePath, contained } = require('../routes/model-center/migration-packages');
const { sameFile, mainWorkspace } = require('../routes/model-center/migration-support');

const WORK_ROOT = 'E:/tmp/121-C10/work';
const DATABASE = 'task_pool.db';
const RECEIPT = 'archive-absent.json';
const SIDECARS = ['', '-wal', '-shm', '-journal'];
const HELP = 'node wbs-server/scripts/inspect-mc-retirement-backup.js --source <work/批次/source> (--report <同批/preflight.json>|--fingerprint) [--archive-absent-receipt <source/archive-absent.json>]\n--code-identity 只输出当前检查代码 HEAD、源码摘要和提交状态。退出 0 为 PASS 或指纹成功，2 为待逐项裁定，3 为报告中有阻断，1 为输入或运行失败。';
function fail(message) { throw new Error(message); }
const sha = value => crypto.createHash('sha256').update(value).digest('hex');
const native = value => path.toNamespacedPath(path.resolve(value));
function optionalStat(file) {
    try { return fs.lstatSync(native(file)); }
    catch (err) { if (err.code === 'ENOENT') return null; throw err; }
}
function checkEntry(file, directory) {
    const stat = fs.lstatSync(native(file));
    if (stat.isSymbolicLink() || (directory ? !stat.isDirectory() : !stat.isFile() || stat.nlink !== 1))
        fail('输入必须是普通私有复制件，不接受链接、非普通文件或错误的文件类型');
    return stat;
}
function checkDirectoryChain(dir) {
    const absolute = path.resolve(dir), base = path.parse(absolute).root;
    let at = base;
    for (const segment of path.relative(base, absolute).split(path.sep).filter(Boolean)) {
        if (/[. ]$/.test(segment) || segment.includes(':')) fail('工作路径段不规范');
        at = path.join(at, segment);
        checkEntry(at, true);
    }
}
// 附件树中的尾点/尾空格名字是已有数据，逐层以 Windows 扩展路径原样枚举。
function fileHash(file) {
    const stat = checkEntry(file, false), hash = crypto.createHash('sha256');
    const fd = fs.openSync(native(file), 'r'), buffer = Buffer.alloc(256 * 1024);
    let size = 0;
    try {
        for (;;) {
            const n = fs.readSync(fd, buffer, 0, buffer.length, null);
            if (!n) break;
            hash.update(buffer.subarray(0, n));
            size += n;
        }
    } finally { fs.closeSync(fd); }
    if (size !== stat.size) fail('指纹计算期间文件长度变化');
    return { bytes: size, sha256: hash.digest('hex') };
}
function treeHash(root) {
    const result = { directories: 0, files: 0, bytes: 0 }, hash = crypto.createHash('sha256');
    function visit(dir, relative) {
        checkEntry(dir, true);
        result.directories++;
        hash.update(JSON.stringify(['directory', relative]) + '\n');
        for (const name of fs.readdirSync(native(dir)).sort()) {
            const file = path.join(dir, name), rel = relative ? relative + '/' + name : name;
            if (fs.lstatSync(native(file)).isDirectory()) { visit(file, rel); continue; }
            const entry = fileHash(file);
            result.files++;
            result.bytes += entry.bytes;
            hash.update(JSON.stringify(['file', rel, entry.bytes, entry.sha256]) + '\n');
        }
    }
    visit(root, '');
    return { ...result, sha256: hash.digest('hex') };
}
function checkedLayout(source, archiveAbsentReceipt, workRoot = WORK_ROOT) {
    if (!path.isAbsolute(source) || /^[/\\]{2}/.test(source)) fail('source 必须为本机绝对路径');
    const dir = path.resolve(source), batchDir = path.dirname(dir), batch = path.basename(batchDir);
    if (path.basename(dir) !== 'source' || path.relative(path.resolve(workRoot), path.dirname(batchDir)) !== '')
        fail('source 必须位于指定工作根的独立批次下');
    checkDirectoryChain(dir);
    const db = path.join(dir, DATABASE);
    checkEntry(db, false);
    const project = path.resolve(__dirname, '../..');
    for (const repo of new Set([project, mainWorkspace(project)]))
        if (sameFile(db, path.join(repo, 'wbs-server', DATABASE))) fail('拒绝打开业务库');
    const uploads = path.join(dir, 'uploads'), archive = path.join(dir, 'archive');
    checkEntry(uploads, true);
    const receipt = path.join(dir, RECEIPT), hasArchive = !!optionalStat(archive), hasReceipt = !!optionalStat(receipt);
    if (hasArchive) {
        checkEntry(archive, true);
        if (hasReceipt || archiveAbsentReceipt != null) fail('archive 与缺失回执冲突');
    } else {
        if (!hasReceipt || !archiveAbsentReceipt || !path.isAbsolute(archiveAbsentReceipt) || path.relative(receipt, archiveAbsentReceipt) !== '')
            fail('archive 缺失时须显式提供同批回执 source/archive-absent.json');
        if (checkEntry(receipt, false).size > 8192) fail('archive 缺失回执过大');
        const doc = JSON.parse(fs.readFileSync(native(receipt), 'utf8').replace(/^\uFEFF/, ''));
        if (doc?.archive_absent !== true || doc.batch !== batch || typeof doc.confirmed_by !== 'string' || !doc.confirmed_by.trim()
            || typeof doc.confirmed_at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(doc.confirmed_at)
            || !Number.isFinite(Date.parse(doc.confirmed_at))) fail('archive 缺失回执与本批次不符或未确认');
    }
    return { dir, db, batchDir, batch, uploads, archive: hasArchive ? archive : null, receipt: hasArchive ? null : receipt };
}
function fingerprint(layout) {
    const database = {};
    for (const suffix of SIDECARS) {
        const file = layout.db + suffix;
        if (suffix && !optionalStat(file)) continue;
        database[DATABASE + suffix] = fileHash(file);
    }
    const uploads = treeHash(layout.uploads), archive = layout.archive ? treeHash(layout.archive) : null;
    const receipt = layout.receipt ? fileHash(layout.receipt) : null;
    const source = { database, uploads, archive, archive_absent_receipt: receipt };
    return { batch: layout.batch, source_db_sha256: database[DATABASE].sha256, source_tree_sha256: sha(JSON.stringify(source)), source };
}
function fingerprintSource(source, archiveAbsentReceipt = null, workRoot = WORK_ROOT) {
    return fingerprint(checkedLayout(source, archiveAbsentReceipt, workRoot));
}
function codeIdentity() {
    const project = path.resolve(__dirname, '../..');
    const paths = ['wbs-server/scripts/inspect-mc-retirement-backup.js', 'wbs-server/scripts/lib/mc-backup-model-audit.js',
        'wbs-server/scripts/verify-model-page-save-check.js', 'wbs-server/routes/model-center', 'wbs-server/public/assets/js',
        'wbs-server/package.json', 'wbs-server/package-lock.json'];
    const git = (args, input) => execFileSync('git', ['-C', project, ...args], { input, encoding: 'utf8', windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    const head = git(['rev-parse', '--verify', 'HEAD']).trim();
    if (!/^[a-f0-9]{40}$/.test(head)) fail('无法确认预检的平台提交');
    const all = git(['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...paths]).split('\0').filter(Boolean);
    const files = [...new Set(all)].sort();
    if (!paths.slice(0, 3).every(f => files.includes(f))) fail('预检脚本源码来源不全');
    if (files.some(f => /[\r\n"]/.test(f))) fail('预检源码路径不符合 Git 逐文件核对格式');
    const hashes = files.map(file => [file, fileHash(path.join(project, file)).sha256]);
    // 直接比较 HEAD 树与工作文件的 Git blob（按 .gitattributes 处理换行）。
    // 不以 git status 代替此证据：assume-unchanged 等索引标记可能隐藏工作文件变化。
    const expected = new Map(git(['ls-tree', '-rz', head, '--', ...paths]).split('\0').filter(Boolean).map(line => {
        const match = /^100(?:644|755) blob ([0-9a-f]{40})\t(.+)$/.exec(line);
        if (!match) fail('预检源码在 HEAD 中不是普通文件');
        return [match[2], match[1]];
    }));
    const actual = git(['hash-object', '--stdin-paths'], files.join('\n') + '\n').trim().split(/\s+/);
    const committed = files.length === expected.size && files.length === actual.length && files.every((f, i) => actual[i] === expected.get(f));
    return { head, sources_sha256: sha(JSON.stringify(hashes)), committed };
}
function legacyFileCopies(layout, value) {
    const rel = relativePath(value), result = [];
    if (rel.includes(':')) fail('旧单文件引用不是普通相对文件路径');
    for (const root of ['uploads', 'archive']) {
        if (!layout[root]) continue;
        const file = path.join(layout[root], rel);
        if (!optionalStat(file)) continue;
        const real = fs.realpathSync.native(native(file));
        if (!contained(real, fs.realpathSync.native(native(layout[root])))) fail('旧单文件的真实路径越出静态根');
        result.push({ root, ...fileHash(file) });
    }
    return result;
}
async function inspect({ source, archiveAbsentReceipt = null, report }, workRoot = WORK_ROOT) {
    const code = codeIdentity();
    if (path.relative(path.resolve(workRoot), path.resolve(WORK_ROOT)) === '' && !code.committed) fail('正式预检需要已提交的检查代码');
    const layout = checkedLayout(source, archiveAbsentReceipt, workRoot);
    if (!path.isAbsolute(report) || path.relative(path.join(layout.batchDir, 'preflight.json'), report) !== '' || optionalStat(report))
        fail('报告须为批次目录下尚不存在的 preflight.json');
    const identity = fingerprint(layout);
    const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-retirement-preflight-'));
    const copy = path.join(scratch, 'snapshot.db');
    let db, result;
    try {
        // 即使 SQLite 需要新建 shm，也只会出现在 scratch。普通只读连接重放已提交的 WAL 帧。
        for (const suffix of SIDECARS) {
            const entry = identity.source.database[DATABASE + suffix];
            if (!entry) continue;
            fs.copyFileSync(native(layout.db + suffix), copy + suffix, fs.constants.COPYFILE_EXCL);
            if (fileHash(copy + suffix).sha256 !== entry.sha256) fail('数据库文件组复制期间内容发生变化');
        }
        db = await new Promise((resolve, reject) => {
            const h = new sqlite.Database(copy, sqlite.OPEN_READONLY, err => err ? reject(err) : resolve(h));
        });
        const all = (sql, params = []) => new Promise((resolve, reject) => db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows)));
        const each = (sql, visit) => new Promise((resolve, reject) => {
            let problem = null;
            db.each(sql, (err, row) => {
                if (problem) return;
                try { if (err) throw err; visit(row); } catch (e) { problem = e; }
            }, err => err || problem ? reject(err || problem) : resolve());
        });
        const integrity = await all('PRAGMA integrity_check');
        if (integrity.length !== 1 || integrity[0].integrity_check !== 'ok') fail('SQLite 完整性校验失败');
        result = await audit.scan(all, layout, each, value => legacyFileCopies(layout, value));
    } finally {
        try { if (db) await new Promise((resolve, reject) => db.close(err => err ? reject(err) : resolve())); }
        finally {
            for (const name of fs.readdirSync(scratch)) fs.unlinkSync(path.join(scratch, name));
            fs.rmdirSync(scratch);
        }
    }
    if (fingerprint(checkedLayout(source, archiveAbsentReceipt, workRoot)).source_tree_sha256 !== identity.source_tree_sha256)
        fail('扫描前后输入集合或内容已改变');
    const endCode = codeIdentity();
    if (endCode.head !== code.head || endCode.sources_sha256 !== code.sources_sha256 || endCode.committed !== code.committed) fail('预检期间检查代码或 HEAD 发生改变');
    const status = result.blockers.length ? 'BLOCKED' : result.findings.length ? 'REVIEW_REQUIRED' : 'PASS';
    const output = { schema: 'mc-c10-preflight-v1', complete: true, status, code, ...identity, ...result };
    fs.writeFileSync(report, JSON.stringify(output, null, 2) + '\n', { flag: 'wx' });
    return output;
}
function args(argv) {
    const out = {}, keys = { '--source': 'source', '--report': 'report', '--archive-absent-receipt': 'archiveAbsentReceipt' };
    for (let i = 0; i < argv.length; i++) {
        const flag = argv[i], key = keys[flag];
        if (flag === '--fingerprint' && !out.fingerprintOnly) { out.fingerprintOnly = true; continue; }
        if (!key || Object.hasOwn(out, key) || !argv[i + 1] || argv[i + 1].startsWith('--')) fail('参数重复、缺失或未知');
        out[key] = argv[++i];
    }
    if (!out.source || !!out.report === !!out.fingerprintOnly) fail('须指定 source，以及 report 或 fingerprint 之一');
    return out;
}
async function main() {
    if (process.argv.length === 3 && process.argv[2] === '--help') { console.log(HELP); return; }
    if (process.argv.length === 3 && process.argv[2] === '--code-identity') { console.log(JSON.stringify(codeIdentity())); return; }
    const opt = args(process.argv.slice(2));
    if (opt.fingerprintOnly) {
        const { batch, source_db_sha256, source_tree_sha256 } = fingerprintSource(opt.source, opt.archiveAbsentReceipt);
        console.log(JSON.stringify({ batch, source_db_sha256, source_tree_sha256 }));
        return;
    }
    const r = await inspect(opt);
    console.log('PREFLIGHT_RESULT ' + JSON.stringify({ batch: r.batch, status: r.status, blockers: r.blockers.length, findings: r.findings.length }));
    process.exitCode = { PASS: 0, REVIEW_REQUIRED: 2, BLOCKED: 3 }[r.status];
}
if (require.main === module) main().catch(err => {
    // 底层解析错误可能回显原配置片段；只输出由本工具生成的诊断或系统错误码。
    console.error('PREFLIGHT_ERROR ' + (err.name === 'SyntaxError' ? 'JSON 输入格式非法' : err.code || err.message));
    process.exitCode = 1;
});
module.exports = { DATABASE, RECEIPT, inspect, fingerprintSource, codeIdentity };

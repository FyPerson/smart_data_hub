'use strict';

// C10 私有演练进程的接线观察。原 CLI 决定候选并执行完整预检；记录由包装器另行独立核实。
const fs = require('node:fs');
const path = require('node:path');
const project = path.resolve(__dirname, '../..');
const cli = path.join(project, 'wbs-server', 'scripts', 'migrate-retire-task-pool.js');
const log = process.env.MC_C10_PATH_EVIDENCE;
if (path.resolve(process.argv[1]) !== cli || path.basename(project) !== 'candidate'
    || !/^run-[a-f0-9]{32}$/.test(path.basename(path.dirname(project))) || !log
    || path.dirname(log) !== path.join(path.dirname(project), 'logs')) {
    throw new Error('仅允许私有候选 CLI 记录路径门证据');
}
const support = require(path.join(project, 'wbs-server', 'routes', 'model-center', 'migration-support.js'));
const original = support.validatePaths;
function identity(file) {
    if (!fs.existsSync(file)) return { path: file, realpath: null, device: null, inode: null };
    const realpath = fs.realpathSync.native(file);
    const info = fs.statSync(realpath, { bigint: true });
    return { path: file, realpath, device: String(info.dev), inode: String(info.ino) };
}
support.validatePaths = function (options, candidates) {
    let decision = 'refused';
    try {
        const result = original.apply(this, arguments);
        decision = 'allowed';
        return result;
    } finally {
        try {
            fs.writeFileSync(log, JSON.stringify({
                cli, pid: process.pid, nonce: process.env.MC_C10_EVIDENCE_NONCE, decision,
                db: identity(options.db), candidates: candidates.map(identity),
            }) + '\n', { flag: 'wx' });
        } catch (error) {
            // 观察失败不改变原判定的返回值/异常；外层没有本次有效证据就不会放行。
            process.stderr.write('C10_PATH_EVIDENCE_ERROR ' + (error.code || error.name) + '\n');
        }
    }
};

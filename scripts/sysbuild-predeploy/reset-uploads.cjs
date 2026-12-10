'use strict';

const fs = require('node:fs');
const path = require('node:path');
const safe = require('./archive-fs.cjs');

function totals(directory) {
    const files = safe.walk(directory);
    const bytes = files.reduce((total, file) => total + file.size, 0);
    return { files: files.length, bytes };
}
function same(a, b) {
    return a.files === b.files && a.bytes === b.bytes;
}
function plan(uploadRoot, destination, backupRoot) {
    const root = safe.existing(uploadRoot, 'directory');
    const source = safe.existing(path.join(root, 'sysbuild'), 'directory');
    const parent = safe.existing(backupRoot, 'directory');
    if (typeof destination !== 'string' || !path.isAbsolute(destination) ||
        path.dirname(path.resolve(destination)) !== parent || !/^sysbuild_reset_[a-zA-Z0-9_-]+$/.test(path.basename(destination))) {
        throw safe.fail('INVALID_UPLOAD_ARCHIVE', '归档目的目录须是备份根下独立的 sysbuild_reset_<发布编号>');
    }
    const archive = path.resolve(destination);
    if (safe.within(root, archive) || safe.within(archive, root) ||
        fs.statSync(source).dev !== fs.statSync(parent).dev || path.parse(root).root.toLowerCase() !== path.parse(parent).root.toLowerCase()) {
        throw safe.fail('INVALID_UPLOAD_ARCHIVE', '须在同卷的 uploads 静态根外归档');
    }
    try {
        fs.lstatSync(archive);
        throw safe.fail('UPLOAD_ARCHIVE_EXISTS','附件归档目录已存在，不能覆盖');
    } catch (error) {
        if (error.code !== 'ENOENT') throw error;
    }
    return { source, archive, before:totals(source) };
}
function archiveAfterCommit(preview) {
    const {source, archive, before} = preview;
    const checked = plan(path.dirname(source), archive, path.dirname(archive));
    if (!same(checked.before, before)) throw safe.fail('UPLOAD_COUNTS_CHANGED','附件数量或字节数在预览后变化');
    // 整目录同卷改名。归档路径永不覆盖，旧文件不会被删除。
    fs.renameSync(source,archive);
    fs.mkdirSync(source);
    const archived = totals(archive);
    const empty = totals(source);
    if (!same(archived,before) || empty.files !== 0 || empty.bytes !== 0) {
        throw safe.fail('UPLOAD_ARCHIVE_VERIFY_FAILED','归档文件数、字节数或新目录核对未通过');
    }
    return { source, archive, before, archived, empty, verified:true };
}
module.exports = { plan, archiveAfterCommit };

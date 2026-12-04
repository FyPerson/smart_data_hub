'use strict';
const { ApiError } = require('./write-lock');
const { scriptRecords } = require('./version-codec');
const MAX_SCRIPT_BYTES = 512 * 1024;
const MAX_PACKAGE_BYTES = 2 * 1024 * 1024;
const MAX_SCRIPT_COUNT = 20;
const MAX_NAME_BYTES = 200;
const bad = (message) => new ApiError(400, 'MC_CUSTOM_SCRIPTS_INVALID', message);

// 冻结记录七-1。保存与后续 T2 回退共用；迁移原样打包不调用本校验。
function validateCustomScripts(files = {}) {
    if (!files || typeof files !== 'object' || Array.isArray(files)) throw bad('scripts 必须是文件名到正文的对象');
    const entries = Object.entries(files);
    if (entries.length === 0) throw bad('custom新保存版本至少需要1个脚本文件');
    if (entries.length > MAX_SCRIPT_COUNT) throw bad('单包最多 20 个脚本文件');
    const names = new Set();
    const records = [];
    let total = 0;
    for (const [name, content] of entries) {
        if (!/\.sql$/i.test(name) || Buffer.byteLength(name, 'utf8') > MAX_NAME_BYTES || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name)) {
            throw bad(`非法脚本文件名：${name}`);
        }
        const stem = name.split('.')[0].replace(/ +$/, '');
        if (/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(stem)) throw bad(`脚本文件名使用 Windows 设备名：${name}`);
        const key = name.toLowerCase();
        if (names.has(key)) throw bad(`脚本文件名不区分大小写重名：${name}`);
        names.add(key);
        if (typeof content !== 'string') throw bad(`脚本正文必须是字符串：${name}`);
        const bytes = Buffer.byteLength(content, 'utf8');
        if (bytes > MAX_SCRIPT_BYTES) throw bad(`单文件超过 512 KB：${name}`);
        total += bytes;
        if (total > MAX_PACKAGE_BYTES) throw bad('单包脚本合计超过 2 MB');
        records.push({ name, content });
    }
    return scriptRecords(records);
}
module.exports = { validateCustomScripts, MAX_SCRIPT_BYTES, MAX_PACKAGE_BYTES, MAX_SCRIPT_COUNT, MAX_NAME_BYTES };

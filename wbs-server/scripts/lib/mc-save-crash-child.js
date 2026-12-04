'use strict';
// 仅接受父验证进程新建的私有库与随机标记；在包 INSERT 后直接退出，留下真实未提交事务供父进程重开验证。
const { openUnitDb, input } = require('./mc-save-test-core');
const fs = require('node:fs');
async function main() {
    const [file, nonce, rawId] = process.argv.slice(2);
    if (!file || !nonce || !Number.isSafeInteger(Number(rawId))) throw new Error('缺少私有库 / 标记 / 模型id');
    const u = await openUnitDb({ file, nonce, initialize: false, afterRun: async (sql, params, result) => {
        if (!/^INSERT INTO model_versions\b/.test(sql.trim())) return;
        const row = await u.get('SELECT id FROM model_versions WHERE id=?', [result.lastID]);
        if (result.changes !== 1 || !row) throw new Error('包 INSERT 没有真实生效，不能算命中崩溃点');
        fs.writeSync(1, 'CRASH_AFTER_PACKAGE_INSERT\n');
        await new Promise(() => setImmediate(() => process.exit(86)));
    } });
    await u.service().lifecycle.saveVersion(input(Number(rawId), { scripts: { 'a.sql': 'SELECT 1' } }));
    await u.close();
    throw new Error('未命中事务中途退出点');
}
main().catch(e => { console.error(e.stack); process.exitCode = 1; });

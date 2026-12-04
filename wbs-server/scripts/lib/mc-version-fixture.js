'use strict';
const codec = require('../../routes/model-center/version-codec');
// 仅供已隔离测试库的夹具阶段调用；不改变config_rev，模拟迁移按现有配置建包。
async function seedCurrentPackage(run, get, id, { origin = 'migration_files', floor = 0, scripts = [{ name: 'fixture.sql', content: 'SELECT 1' }] } = {}) {
    const m = await get('SELECT * FROM data_models WHERE id=?', [id]);
    if (!m) throw new Error('版本包夹具模型不存在');
    const p = codec.buildPackage(m, scripts, origin);
    const keys = ['model_id', 'config_rev', ...Object.keys(p), 'accept_floor_record_id'];
    const values = [id, m.config_rev, ...Object.entries(p).map(([k, v]) => ['scripts', 'config_snapshot'].includes(k) ? JSON.stringify(v) : v), floor];
    const r = await run(`INSERT INTO model_versions (${keys.join(',')}) VALUES (${keys.map(() => '?').join(',')})`, values);
    await run('UPDATE data_models SET current_package_id=? WHERE id=?', [r.lastID, id]);
    return r.lastID;
}
module.exports = { seedCurrentPackage };

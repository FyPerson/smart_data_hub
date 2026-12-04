'use strict';
// #121 C1c1：纯函数行为断言 + test-env 临时实例实查 schema；失败逐条输出。
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const vm = require('node:vm');
const fx = require('./_test-fixture');
const C = require('../routes/model-center/version-codec');
const { MODEL_COLUMNS, initVersionSchema } = require('../routes/model-center/version-schema');
const { validateCustomScripts } = require('../routes/model-center/custom-scripts');
const { stampFieldTimestamps } = require('../routes/model-center/field-timestamps');
const { createScriptGenerator } = require('../routes/model-center/script-generator');
let pass = 0, fail = 0;
async function check(name, fn) {
    try { await fn(); pass++; console.log(`PASS ${name}`); }
    catch (e) { fail++; console.error(`FAIL ${name}: ${e.message}`); }
}
function model(extra = {}) {
    return { id: 1, layer: 'DIM', table_name: 'dim_test_df', config_mode: 'standard', update_cycle: 'df',
        dim_config: { scdConfig: { type: 'SCD1', version: 1 }, selectedFields: [{ targetField: 'id', dataType: 'int', addedAt: '2026-01-01' }] }, ...extra };
}
const sql = (date) => [{ name: 'A.sql', content: '-- 创建日期: ' + date + '\nSELECT 1;\n' }];
function persisted(m, scripts, origin = 'save') { return { id: 10, model_id: m.id, ...C.buildPackage(m, scripts, origin) }; }
async function pureChecks() {
    await check('键序不敏感', () => assert.equal(C.configOf(model({ dim_config: { b: 2, a: 1 } })).hash, C.configOf(model({ dim_config: { a: 1, b: 2 } })).hash));
    await check('数组保序', () => assert.notEqual(C.configOf(model({ dim_config: { a: [1, 2] } })).hash, C.configOf(model({ dim_config: { a: [2, 1] } })).hash));
    await check('未知配置键保留', () => assert.notEqual(C.configOf(model()).hash, C.configOf(model({ dim_config: { ...model().dim_config, extra: 'x' } })).hash));
    await check('空标量与配置方式缺省归一', () => assert.equal(C.configOf(model({ source_system: '', config_mode: null })).hash, C.configOf(model({ source_system: null })).hash));
    // C1f2 B4（方案 §3.3.3「缺省值按现有比较口径归一」，口径取旧 deepEqual：对象里 ''、undefined 等于没有这个键，null 不等于没有；数组保序、元素不删）。期望值全部手写，不抄运行结果
    const hashOf = (extra) => C.configOf(model(extra)).hash;
    await check('B4 dim_config 内值为空串的键与缺省等价（顶层 / 嵌套对象 / 数组元素里的对象）', () => {
        assert.equal(hashOf({ dim_config: { advancedSql: '', x: { y: '', z: 1 }, arr: [{ k: '', v: 1 }] } }), hashOf({ dim_config: { x: { z: 1 }, arr: [{ v: 1 }] } }));
        assert.deepEqual(C.configOf(model({ dim_config: { advancedSql: '', x: { y: '', z: 1 } } })).snapshot.dim_config, { x: { z: 1 } });
    });
    await check('B4 反向：键值非空仍判变化；null 不等同缺省；数组里的空串元素不删；ods_config 不归一', () => {
        assert.notEqual(hashOf({ dim_config: { advancedSql: 'x' } }), hashOf({ dim_config: {} }));
        assert.notEqual(hashOf({ dim_config: { a: null } }), hashOf({ dim_config: {} }));
        assert.notEqual(hashOf({ dim_config: { arr: [''] } }), hashOf({ dim_config: { arr: [] } }));
        assert.notEqual(hashOf({ ods_config: { k: '' } }), hashOf({ ods_config: {} }));
    });
    await check('B4 unchanged：已保存含 advancedSql: "" 的包，再提交省略该键的同配置 → unchanged；键值非空时不 unchanged（脚本相同）', () => {
        const m1 = model({ dim_config: { ...model().dim_config, advancedSql: '' }, current_package_id: 10 });
        const p = persisted(m1, sql('2026-01-01'));
        assert.equal(C.isPackageValid(m1, p), true);
        const omitted = model({ dim_config: model().dim_config, current_package_id: 10 });
        assert.equal(C.unchanged(m1, p, C.buildPackage(omitted, sql('2026-01-01'))), true);
        const nonEmpty = model({ dim_config: { ...model().dim_config, advancedSql: 'x' }, current_package_id: 10 });
        assert.equal(C.unchanged(m1, p, C.buildPackage(nonEmpty, sql('2026-01-01'))), false);
    });
    await check('版本号与伴生簿记剔除', () => {
        const d = { scdConfig: { version: 1 }, dwdConfig: { version: 1, changeTracking: { companionModelId: 5 } }, changeTracking: { companionModelId: 5 } };
        const e = structuredClone(d); e.scdConfig.version = 9; e.dwdConfig.version = 9; e.dwdConfig.changeTracking.companionModelId = 9; e.changeTracking.companionModelId = 9;
        assert.equal(C.configOf(model({ dim_config: d })).hash, C.configOf(model({ dim_config: e })).hash);
    });
    await check('字段时间戳保留', () => { const m = model(); const n = structuredClone(m); n.dim_config.selectedFields[0].addedAt = '2026-02-01'; assert.notEqual(C.configOf(m).hash, C.configOf(n).hash); });
    for (const key of ['source_columns_snapshot', 'column_notes']) await check(`ODS ${key} 进哈希`, () => assert.notEqual(C.configOf(model({ ods_config: { [key]: [1] } })).hash, C.configOf(model({ ods_config: { [key]: [2] } })).hash));
    await check('表描述与信息说明不进配置哈希', () => assert.equal(C.configOf(model()).hash, C.configOf(model({ table_comment: '新描述', grain_note: '说明', config_rev: 7 })).hash));
    await check('不修改输入配置', () => { const m = model(); const before = JSON.stringify(m); C.configOf(m); assert.equal(JSON.stringify(m), before); });
    await check('原文字节与 sha256', () => { const s = C.scriptRecords([{ name: '中.sql', content: '中文\r\n' }])[0]; assert.equal(s.bytes, 8); assert.equal(s.sha256, crypto.createHash('sha256').update('中文\r\n', 'utf8').digest('hex')); });
    await check('文件名按区分大小写码点序', () => assert.deepEqual(C.scriptRecords(['a', 'A', '\u{10000}', '\ue000'].map(x => ({ name: x + '.sql', content: '' }))).map(x => x.name), ['A.sql', 'a.sql', '\ue000.sql', '\u{10000}.sql']));
    await check('包哈希公式', () => { const p = C.buildPackage(model(), [{ name: 'x.sql', content: 'SELECT 1' }]); assert.equal(p.normalizer_version, 1); assert.equal(p.package_hash, C.sha256(p.config_hash + '\nx.sql\0' + C.sha256('SELECT 1'))); });
    await check('标准跨日期 unchanged', () => { const m = model({ current_package_id: 10 }); const p = persisted(m, sql('2026-01-01')); assert.equal(C.unchanged(m, p, C.buildPackage(m, sql('2026-02-01'))), true); assert.notEqual(p.scripts[0].sha256, C.buildPackage(m, sql('2026-02-01')).scripts[0].sha256); });
    await check('custom 日期行也算变化', () => { const m = model({ config_mode: 'custom', current_package_id: 10 }); assert.equal(C.unchanged(m, persisted(m, sql('2026-01-01')), C.buildPackage(m, sql('2026-02-01'))), false); });
    await check('migration_files 到标准保存用新投影', () => { const m = model({ current_package_id: 10 }); const p = persisted(m, sql('2026-01-01'), 'migration_files'); assert.notEqual(p.package_hash, C.buildPackage(m, sql('2026-02-01')).package_hash); assert.equal(C.unchanged(m, p, C.buildPackage(m, sql('2026-02-01'))), true); });
    await check('migration_files 到 custom 用原文', () => { const m = model({ config_mode: 'custom', current_package_id: 10 }); assert.equal(C.unchanged(m, persisted(m, sql('2026-01-01'), 'migration_files'), C.buildPackage(m, sql('2026-02-01'))), false); const old = model({ current_package_id: 10 }); assert.equal(C.unchanged(old, persisted(old, sql('2026-01-01'), 'migration_files'), C.buildPackage(m, sql('2026-01-01'))), false); });
    await check('无有效包首次保存必变化', () => { const m = model(); const p = persisted(m, []); assert.equal(C.unchanged(m, p, C.buildPackage(m, [])), false); assert.equal(C.isPackageValid({ ...m, current_package_id: 10, source_table: 'changed' }, p), false); assert.equal(C.isPackageValid({ ...m, current_package_id: 10 }, { ...p, model_id: 2 }), false); assert.equal(C.isPackageValid({ ...m, current_package_id: 10, config_rev: 20 }, p), true); });
    await check('文件名变化 / 脚本变化均算变化', () => { const m = model({ current_package_id: 10 }); const p = persisted(m, sql('2026-01-01')); for (const s of [[{ name: 'B.sql', content: sql('2026-01-01')[0].content }], [{ name: 'A.sql', content: 'SELECT 2' }]]) assert.equal(C.unchanged(m, p, C.buildPackage(m, s)), false); });
    await check('所有来源映射与表外拒绝', () => {
        for (const origin of ['save', 'backfill', 'migration_generated']) assert.equal(C.projectionOf(origin, 'standard'), 'generated');
        for (const origin of ['migration_files', 'migration_legacy_files', 'legacy_task']) for (const mode of ['standard', 'custom']) assert.equal(C.projectionOf(origin, mode), 'raw');
        assert.equal(C.projectionOf('migration_empty', 'custom'), 'raw');
        assert.throws(() => C.projectionOf('unknown', 'standard'), /不支持/);
        assert.throws(() => C.projectionOf('migration_generated', 'custom'), /不支持/);
        const m = model({ current_package_id: 10 }); const p = persisted(m, []);
        assert.throws(() => C.unchanged(m, { ...p, origin: 'unknown' }, C.buildPackage(m, [])), /不支持/);
    });
    await check('旧包按自身规范化版本有效', () => { const m = model({ current_package_id: 10 }); const p = persisted(m, []); const v2 = C.createVersionCodec({ currentVersion: 2, normalizers: { 1: C.normalizeV1, 2: m => ({ ...C.normalizeV1(m), rule2: true }) } }); assert.equal(v2.isPackageValid(m, p), true); assert.equal(v2.buildPackage(m, []).normalizer_version, 2); assert.notEqual(v2.configOf(m).hash, p.config_hash); assert.throws(() => C.configOf(m, 99), /不支持/); });
    await check('只供查看的历史包不可作为当前包', () => { const m = model({ current_package_id: 10 }); for (const origin of ['legacy_task', 'migration_legacy_files']) assert.equal(C.isPackageValid(m, persisted(m, [], origin)), false); });
}
async function schemaChecks() {
    const db = await fx.openInstanceDb(fx.DB_PATH);
    const all = (s, p = []) => new Promise((resolve, reject) => db.all(s, p, (e, r) => e ? reject(e) : resolve(r)));
    const run = (s, p = []) => new Promise((resolve, reject) => db.run(s, p, function(e) { e ? reject(e) : resolve({ changes: this.changes, lastID: this.lastID }); }));
    await check('实际模型表九列', async () => { const names = (await all('PRAGMA table_info(data_models)')).map(r => r.name); const expected = ['current_package_id', 'online_rev', 'online_package_id', 'online_at', 'online_by', 'ods_config', 'grain_note', 'pk_note', 'scope_note']; assert.deepEqual(Object.keys(MODEL_COLUMNS).sort(), expected.slice().sort()); for (const n of expected) assert(names.includes(n), n); });
    await check('实际版本包表十八列', async () => assert.deepEqual((await all('PRAGMA table_info(model_versions)')).map(r => r.name), ['id', 'model_id', 'config_rev', 'config_mode', 'config_snapshot', 'config_hash', 'scripts', 'package_hash', 'generator', 'origin', 'origin_ref', 'generator_match', 'table_comment', 'normalizer_version', 'accept_floor_record_id', 'created_at', 'created_by_id', 'created_by_name']));
    await check('schema 初始化重跑只报重复列', async () => { const errors = []; await new Promise(resolve => { let left = 10; initVersionSchema(db, e => { if (e) errors.push(e.message); if (--left === 0) resolve(); }); }); assert.equal(errors.length, 9); assert(errors.every(e => /duplicate column name/.test(e))); });
    await check('数据库约束要求快照含配置方式', async () => { await assert.rejects(run("INSERT INTO model_versions (model_id, config_mode, config_snapshot, config_hash, scripts, package_hash, origin, normalizer_version) VALUES (?, 'custom', '{}', 'x', '[]', 'y', 'save', 1)", [-process.pid]), /CHECK constraint/); });
    await new Promise((resolve, reject) => db.close(e => e ? reject(e) : resolve()));
}
function rejectsCustom(files, pattern) {
    assert.throws(() => validateCustomScripts(files), e => e.status === 400 && e.code === 'MC_CUSTOM_SCRIPTS_INVALID' && pattern.test(e.message));
}
async function customChecks() {
    await check('custom: 新保存拒绝空集合，原文与排序保留', () => { rejectsCustom({}, /至少需要1个/); const r = validateCustomScripts({ 'z.sql': '中文\r\n', 'A.SQL': 'x' }); assert.deepEqual(r.map(x => x.name), ['A.SQL', 'z.sql']); assert.equal(r[1].bytes, 8); assert.equal(r[1].content, '中文\r\n'); });
    for (const name of ['CON.backup.sql', 'nul.history.sql', 'Con .sql', 'PRN.sql', 'AUX.sql', 'COM1.sql', 'COM9.sql', 'LPT1.sql', 'LPT9.backup.sql']) await check(`custom: ${name} 设备名拒绝`, () => rejectsCustom({ [name]: '' }, /设备名/));
    await check('custom: a.SQL 与 A.sql 同包拒绝', () => rejectsCustom({ 'a.SQL': 'a', 'A.sql': 'b' }, /重名/));
    for (const name of ['a/b.sql', 'a\\b.sql', 'a:b.sql', 'a?.sql', 'a*.sql', 'a|.sql', 'a<.sql', 'a>.sql', 'a".sql', 'a\u0000.sql', 'a\u0001.sql', 'a\u001f.sql', 'a.sql.', 'a.sql ', 'a.txt']) await check(`custom: 非法文件名 ${JSON.stringify(name)}`, () => rejectsCustom({ [name]: '' }, /非法脚本文件名/));
    await check('custom: 文件名 UTF8 200 字节边界', () => { const n = '中'.repeat(65) + 'a.sql'; assert.equal(Buffer.byteLength(n), 200); assert.equal(validateCustomScripts({ [n]: '' }).length, 1); rejectsCustom({ ['中'.repeat(65) + 'ab.sql']: '' }, /非法脚本文件名/); });
    await check('custom: 非设备名与大写 SQL 合法', () => assert.equal(validateCustomScripts({ 'CONX.sql': '', 'COM0.sql': '', '.sql': '', '正常.SQL': '' }).length, 4));
    await check('custom: 单文件 ASCII 512KB 边界', () => { assert.equal(validateCustomScripts({ 'a.sql': 'x'.repeat(512 * 1024) })[0].bytes, 512 * 1024); rejectsCustom({ 'a.sql': 'x'.repeat(512 * 1024 + 1) }, /单文件超过/); });
    await check('custom: 单文件 UTF8 512KB 边界', () => { const text = '中'.repeat(174762) + 'aa'; assert.equal(Buffer.byteLength(text), 512 * 1024); assert.equal(validateCustomScripts({ 'a.sql': text })[0].bytes, 512 * 1024); rejectsCustom({ 'a.sql': text + 'a' }, /单文件超过/); });
    await check('custom: 总量 2MB 边界', () => { const files = Object.fromEntries([0, 1, 2, 3].map(i => [`${i}.sql`, 'x'.repeat(512 * 1024)])); assert.equal(validateCustomScripts(files).length, 4); rejectsCustom({ ...files, '4.sql': 'x' }, /合计超过/); });
    await check('custom: 文件数 20 边界', () => { const files = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`${i}.sql`, ''])); assert.equal(validateCustomScripts(files).length, 20); rejectsCustom({ ...files, '20.sql': '' }, /最多 20/); });
    await check('custom: 形态错误拒绝', () => { for (const x of [null, [], 1, 'sql']) rejectsCustom(x, /必须是.*对象/); rejectsCustom({ 'a.sql': 1 }, /正文必须是字符串/); });
}
async function stampChecks() {
    for (const group of ['selectedFields', 'derivedFields', 'fieldMappings']) await check(`stamp: ${group} 继承 / 新增 / 修改`, () => {
        const key = group === 'derivedFields' ? 'name' : 'targetField';
        const field = { [key]: 'id', dataType: 'int', srcField: 's.id', sourceAlias: 's', expression: 'x', addedAt: '2026-01-01', modifiedAt: '2026-02-01' };
        const old = { [group]: [field] };
        const draft = { [group]: [{ ...field, [key]: 'ID' }, { ...field, [key]: 'new', addedAt: '1900-01-01' }] };
        delete draft[group][0].addedAt; delete draft[group][0].modifiedAt;
        const before = JSON.stringify(draft);
        const out = stampFieldTimestamps(draft, old, '2026-11-09');
        assert.equal(out[group][0].addedAt, '2026-01-01'); assert.equal(out[group][0].modifiedAt, '2026-02-01');
        assert.equal(out[group][1].addedAt, '2026-11-09'); assert.equal(out[group][1].modifiedAt, undefined);
        assert.equal(JSON.stringify(draft), before); assert.equal(old[group][0].modifiedAt, '2026-02-01');
        const changed = structuredClone(draft); changed[group][0][group === 'derivedFields' ? 'expression' : group === 'selectedFields' ? 'sourceAlias' : 'srcField'] = 'changed';
        const updated = stampFieldTimestamps(changed, old, '2026-11-10');
        assert.equal(updated[group][0].addedAt, '2026-01-01'); assert.equal(updated[group][0].modifiedAt, '2026-11-10');
    });
    await check('stamp: 旧 PUT 两个选项保留就地与请求值', () => { const config = { selectedFields: [{ targetField: 'new', addedAt: '2026-03-01' }] }; const out = stampFieldTimestamps(config, {}, '2026-11-09', { inPlace: true, preserveProvidedTimestamps: true }); assert.equal(out, config); assert.equal(config.selectedFields[0].addedAt, '2026-03-01'); });
    await check('stamp: 真实 DIM scdConfig 字段数组继承时间戳', () => {
        const old = { scdConfig: { scdType: 'SCD1', fieldMappings: [{ targetField: 'id', dataType: 'int', srcField: 'id', addedAt: '2026-01-01', modifiedAt: '2026-02-01' }], derivedFields: [{ name: 'x', expression: '1', addedAt: '2026-01-02' }] } };
        const draft = structuredClone(old); for (const f of [...draft.scdConfig.fieldMappings, ...draft.scdConfig.derivedFields]) { delete f.addedAt; delete f.modifiedAt; }
        assert.deepEqual(stampFieldTimestamps(draft, old, '2026-11-09'), old);
        assert.equal(draft.scdConfig.fieldMappings[0].addedAt, undefined);
        const legacy = structuredClone(draft); stampFieldTimestamps(legacy, old, '2026-11-09', { inPlace: true, preserveProvidedTimestamps: true }); assert.equal(legacy.scdConfig.fieldMappings[0].addedAt, undefined);
    });
    // C1f2 B4：字段盖戳的「是否变化」与版本规范化同口径——值为 '' 的键等于没有这个键，不能先盖 modifiedAt 再让配置哈希变化、误增版
    for (const group of ['selectedFields', 'derivedFields', 'fieldMappings']) await check(`stamp: B4 ${group} 字段里的空串键与缺省等价（新旧两个方向都不盖 modifiedAt），非空差异仍盖`, () => {
        const key = group === 'derivedFields' ? 'name' : 'targetField';
        const withEmpty = () => ({ [key]: 'id', dataType: 'int', srcField: 's.id', sourceAlias: '', expression: '', addedAt: '2026-01-01' });
        const omitted = () => ({ [key]: 'id', dataType: 'int', srcField: 's.id', addedAt: '2026-01-01' });
        const a = stampFieldTimestamps({ [group]: [omitted()] }, { [group]: [withEmpty()] }, '2026-11-09');   // 旧字段带空串，新提交省略
        const b = stampFieldTimestamps({ [group]: [withEmpty()] }, { [group]: [omitted()] }, '2026-11-09');   // 旧字段省略，新提交带空串
        assert.equal(a[group][0].modifiedAt, undefined); assert.equal(a[group][0].addedAt, '2026-01-01');
        assert.equal(b[group][0].modifiedAt, undefined); assert.equal(b[group][0].addedAt, '2026-01-01');
        const changedKey = group === 'derivedFields' ? 'expression' : group === 'selectedFields' ? 'sourceAlias' : 'srcField';
        const c = stampFieldTimestamps({ [group]: [{ ...omitted(), [changedKey]: 'real-change' }] }, { [group]: [withEmpty()] }, '2026-11-09');
        assert.equal(c[group][0].modifiedAt, '2026-11-09');   // 空串 → 非空值：真变化
    });
    // codex 86 号 M-1：派生字段类型谓词（type || dataType）也须把 '' 当缺省
    await check('stamp: B4 derivedFields 类型为空串与省略等价（两个方向都不盖 modifiedAt），类型真变化仍盖', () => {
        const withEmpty = () => ({ name: 'd', expression: '1', dataType: '', addedAt: '2026-01-01' });
        const omitted = () => ({ name: 'd', expression: '1', addedAt: '2026-01-01' });
        assert.equal(stampFieldTimestamps({ derivedFields: [omitted()] }, { derivedFields: [withEmpty()] }, '2026-11-09').derivedFields[0].modifiedAt, undefined);
        assert.equal(stampFieldTimestamps({ derivedFields: [withEmpty()] }, { derivedFields: [omitted()] }, '2026-11-09').derivedFields[0].modifiedAt, undefined);
        assert.equal(stampFieldTimestamps({ derivedFields: [{ ...omitted(), dataType: 'INT' }] }, { derivedFields: [withEmpty()] }, '2026-11-09').derivedFields[0].modifiedAt, '2026-11-09');
    });
    await check('stamp: B4 嵌套配置里的空串键（exprConfig.note: ""）与省略等价，不盖 modifiedAt；非空差异仍盖', () => {
        const old = { scdConfig: { derivedFields: [{ name: 'v', type: 'INT', exprType: 'custom', exprConfig: { expression: '1', note: '' }, addedAt: '2026-01-01' }] } };
        const same = structuredClone(old); delete same.scdConfig.derivedFields[0].exprConfig.note; delete same.scdConfig.derivedFields[0].addedAt;
        const out = stampFieldTimestamps(same, old, '2026-11-09');
        assert.equal(out.scdConfig.derivedFields[0].modifiedAt, undefined); assert.equal(out.scdConfig.derivedFields[0].addedAt, '2026-01-01');
        const diff = structuredClone(same); diff.scdConfig.derivedFields[0].exprConfig.note = 'real';
        assert.equal(stampFieldTimestamps(diff, old, '2026-11-09').scdConfig.derivedFields[0].modifiedAt, '2026-11-09');
    });
    await check('stamp: DIM 真实派生表达式变化盖 modifiedAt', () => {
        const old = { scdConfig: { derivedFields: [{ name: 'v', type: 'INT', exprType: 'custom', exprConfig: { expression: '1' }, addedAt: '2026-01-01' }] } };
        const draft = structuredClone(old); draft.scdConfig.derivedFields[0].exprConfig.expression = '2';
        const out = stampFieldTimestamps(draft, old, '2026-11-09');
        assert.equal(out.scdConfig.derivedFields[0].addedAt, '2026-01-01'); assert.equal(out.scdConfig.derivedFields[0].modifiedAt, '2026-11-09');
    });
}
async function generatorChecks() {
    const dir = path.join(__dirname, 'fixtures/model-script-gen');
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'MANIFEST.json'), 'utf8'));
    const g = createScriptGenerator();
    const date = new Date('2026-01-15T04:05:06Z');
    let cases = 0, outputs = 0, allOutputs = 0;
    for (const file of manifest.files) {
        const fixture = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        const expected = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(dir, file.replace(/\.json$/, '.expected.json.gz')))).toString('utf8'));
        for (const cs of fixture.cases) {
            cases++;
            const c = cs.config;
            const m = fixture.kind === 'ods' ? { ...c.model, layer: 'ODS' } : { layer: fixture.kind.toUpperCase(), table_name: c.tableName, table_comment: c.tableComment, dim_config: c };
            const whole = expected[cs.name];
            assert(whole, `归档期望缺失 ${file}/${cs.name}`);
            allOutputs += Object.keys(whole).length;
            const wanted = Object.fromEntries(Object.entries(whole).filter(([key]) => key !== 'liveDdl' && key !== 'ddlCols'));
            outputs += Object.keys(wanted).length;
            await check(`golden: ${file}/${cs.name}`, () => { assert.equal(date.getHours(), 12, '冻结环境须为北京时间'); assert.deepEqual(g.generateOutputs(m, date), wanted); });
        }
    }
    await check('golden: 夹具完整性 12 文件 / 148 用例 / 750 原始输出', () => { assert.equal(manifest.files.length, 12); assert.equal(cases, 148); assert.equal(cases, manifest.cases); assert.equal(allOutputs, 750); assert.equal(allOutputs, manifest.outputs); assert(outputs > 0); });
    await check('generator: 文件名与三源标识', () => {
        const m = { layer: 'DWD', table_name: 'dwd_t_df', table_comment: '测试', dim_config: { dwdConfig: { changeTracking: { enabled: true } } } };
        const r = g.generateScripts(m, date);
        assert.deepEqual(r.scripts.map(s => s.name), ['dwd_t_df_DDL.sql', 'dwd_t_df_FDL节点.sql', 'dwd_t_df_全量初始化.sql', 'dwd_t_df_变更追踪DDL.sql', 'dwd_t_df_增量加载.sql', 'dwd_t_df_质量规则.sql']);
        const sources = [path.resolve(__dirname, '../public/assets/js/model-script-gen.js'), path.resolve(__dirname, '../routes/model-center/script-generator.js'), path.resolve(__dirname, '../routes/model-center/script-compare.js')];
        assert.deepEqual(g.sourceFiles, sources);
        assert.equal(r.generator, 'msg1:' + C.sha256(sources.map(f => fs.readFileSync(f, 'utf8').replace(/\r\n/g, '\n')).join('')).slice(0, 12));
    });
    console.log(`server-generator golden cases=${cases} outputs=${outputs} archivedOutputs=${allOutputs}`);
}
// #121 C4a：生成器对象本身（createScriptGenerator 只暴露产出文本，不暴露函数）。按 script-generator.js:14-30 同一做法在 vm 里装配：
//   app.js 的 formatDateTimeUnified 宿主函数 + 固定时刻的 Date；期望侧要调 generateODSDDLWithColumns / generateODSDDL，只能拿到这个对象。
function loadGeneratorApi(instant) {
    const lf = file => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
    const formatters = lf(path.resolve(__dirname, '../public/assets/js/app.js')).match(/^function formatDateTimeUnified\([\s\S]*?^}/gm);
    assert(formatters && formatters.length === 1, '找不到唯一的 formatDateTimeUnified');
    class PreparedDate extends Date { constructor(...args) { super(...(args.length ? args : [Number(instant)])); } static now() { return Number(instant); } }
    const context = vm.createContext({ window: {}, Date: PreparedDate });
    vm.runInContext(formatters[0], context, { timeout: 1000 });
    vm.runInContext(lf(path.resolve(__dirname, '../public/assets/js/model-script-gen.js')), context, { timeout: 1000 });
    return context.window.ModelScriptGen;
}
async function odsDdlChecks() {
    const date = new Date('2026-01-15T04:05:06Z');
    const api = loadGeneratorApi(date);
    const g = createScriptGenerator();
    const odsModel = (odsConfig) => ({ layer: 'ODS', table_name: 'ods_c4a_t_di', table_comment: '表描述XYZ', source_system: 'SYS', source_table: 'src_t', ods_config: odsConfig });
    // 期望侧的快照与说明全部手写字面量（不调用被测函数里的合并代码）
    const snapshot = () => [
        { column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO', column_comment: '源库主键注释' },
        { column_name: 'name', data_type: 'NVARCHAR', max_length: 100, is_primary_key: 0, is_nullable: 'YES', column_comment: '源库姓名注释' },
        { column_name: 'amount', data_type: 'DECIMAL', precision: 18, scale: 2, is_primary_key: 0, is_nullable: 'YES', column_comment: '源库金额注释' },
        { column_name: 'remark', data_type: 'VARCHAR', max_length: -1, is_primary_key: 0, is_nullable: 'YES' },
        // R1：带换行与单独成行 GO 的源库注释；不带括号的二进制类型（SQL Server 源的写法）；timestamp；带括号的 VARBINARY(MAX) 原样
        { column_name: 'memo', data_type: 'NVARCHAR', max_length: 200, is_primary_key: 0, is_nullable: 'YES', column_comment: '第一行\nGO\n第三行\t制表' },
        { column_name: 'bin_var', data_type: 'varbinary', max_length: 50, is_primary_key: 0, is_nullable: 'YES', column_comment: '' },
        { column_name: 'bin_max', data_type: 'varbinary', max_length: -1, is_primary_key: 0, is_nullable: 'YES' },
        { column_name: 'bin_fix', data_type: 'binary', max_length: 16, is_primary_key: 0, is_nullable: 'NO' },
        { column_name: 'ts', data_type: 'timestamp', max_length: 8, is_primary_key: 0, is_nullable: 'NO' },
        { column_name: 'bin_paren', data_type: 'VARBINARY(MAX)', is_primary_key: 0, is_nullable: 'YES' }
    ];
    const notes = () => ({ id: "  主键说明'含引号  ", amount: ' \t ', remark: '备注说明' });
    const expectedColumns = () => [
        { column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO', column_comment: "主键说明'含引号" },
        { column_name: 'name', data_type: 'NVARCHAR', max_length: 100, is_primary_key: 0, is_nullable: 'YES', column_comment: '源库姓名注释' },
        { column_name: 'amount', data_type: 'DECIMAL', precision: 18, scale: 2, is_primary_key: 0, is_nullable: 'YES', column_comment: '源库金额注释' },
        { column_name: 'remark', data_type: 'VARCHAR', max_length: -1, is_primary_key: 0, is_nullable: 'YES', column_comment: '备注说明' },
        { column_name: 'memo', data_type: 'NVARCHAR', max_length: 200, is_primary_key: 0, is_nullable: 'YES', column_comment: '第一行 GO 第三行 制表' },
        { column_name: 'bin_var', data_type: 'VARBINARY(50)', max_length: 50, is_primary_key: 0, is_nullable: 'YES', column_comment: '' },
        { column_name: 'bin_max', data_type: 'VARBINARY(MAX)', max_length: -1, is_primary_key: 0, is_nullable: 'YES' },
        { column_name: 'bin_fix', data_type: 'BINARY(16)', max_length: 16, is_primary_key: 0, is_nullable: 'NO' },
        { column_name: 'ts', data_type: 'BINARY(8)', max_length: 8, is_primary_key: 0, is_nullable: 'NO' },
        { column_name: 'bin_paren', data_type: 'VARBINARY(MAX)', is_primary_key: 0, is_nullable: 'YES' }
    ];
    const withSnapshot = () => ({ source_columns_snapshot: snapshot(), column_notes: notes() });
    await check('C4a G1 有快照：与「期望合并列 + generateODSDDLWithColumns」逐字相等（说明优先 / 只有源注释 / 空白说明取源注释 / 只有说明；换行注释清洗成一行；二进制 / timestamp 补长度）', () => {
        const m = odsModel(withSnapshot());
        const out = api.generateODSDDLForModel(m);
        assert.equal(out, api.generateODSDDLWithColumns(m, expectedColumns(), null));
        for (const text of ['VARBINARY(50)', 'VARBINARY(MAX)', 'BINARY(16)', 'BINARY(8)', '-- 第一行 GO 第三行 制表']) assert(out.includes(text), `脚本应含 ${text}`);
        assert(!/\bTIMESTAMP\b/.test(out) && !/\bVARBINARY\s+NOT|\bVARBINARY\s+NULL/.test(out), '不应出现不带长度的 VARBINARY / TIMESTAMP');
        assert.notEqual(out, api.generateODSDDL(m), '带字段脚本不应等于无字段模板');
    });
    for (const [label, cfg] of [['null', null], ['空对象', {}], ['快照为空数组', { source_columns_snapshot: [] }], ['不是合法 JSON 的字符串', 'not json {'], ['未提供', undefined], ['数组', []], ['JSON 字符串但不是对象', '[1]'], ['快照不是数组', { source_columns_snapshot: 'x' }]]) {
        await check(`C4a G2 没有快照（${label}）→ 与 generateODSDDL 逐字相等`, () => { const m = odsModel(cfg); assert.equal(api.generateODSDDLForModel(m), api.generateODSDDL(m)); });
    }
    await check('C4a G3 ods_config 是 JSON 字符串与是对象，结果逐字相等', () => {
        assert.equal(api.generateODSDDLForModel(odsModel(JSON.stringify(withSnapshot()))), api.generateODSDDLForModel(odsModel(withSnapshot())));
        assert.equal(api.generateODSDDLForModel(odsModel(JSON.stringify(withSnapshot()))), api.generateODSDDLWithColumns(odsModel(null), expectedColumns(), null));
    });
    await check('C4a G4 内容：表名 / 行注释 / 说明里的单引号转义 / 主键约束 / 表描述取模型行', () => {
        const out = api.generateODSDDLForModel(odsModel(withSnapshot()));
        assert(out.includes('CREATE TABLE dbo.ods_c4a_t_di'));
        assert(out.includes("-- 主键说明'含引号"), '行注释应含说明原文');
        assert(out.includes("@value=N'主键说明''含引号'"), '扩展属性里的单引号应写成两个');
        assert(!out.includes("@value=N'主键说明'含引号'"));
        assert(out.includes('-- 源库姓名注释') && out.includes('-- 源库金额注释') && out.includes('-- 备注说明'));
        assert(!out.includes('源库主键注释'), '有说明的列不应再出现源库注释');
        assert(out.includes('PRIMARY KEY CLUSTERED ([id])'));
        assert(out.includes('-- 描述: 表描述XYZ') && out.includes("@value=N'表描述XYZ'"), '表描述取 model.table_comment');
        assert(!snapshot().some(c => c.column_comment === '表描述XYZ') && !Object.values(notes()).includes('表描述XYZ'));
        assert(out.includes('[name]') && out.includes('NVARCHAR(100)') && out.includes('VARCHAR(MAX)') && out.includes('DECIMAL(18, 2)'));
    });
    await check('C4a G5 列名叫 constructor / toString 且没有说明：不取原型上的东西；原型被污染的字符串值同样不被当说明', () => {
        const cols = [{ column_name: 'constructor', data_type: 'INT', is_primary_key: 0, is_nullable: 'YES', column_comment: '源库注释C' }, { column_name: 'toString', data_type: 'INT', is_primary_key: 0, is_nullable: 'YES' }];
        const out = api.generateODSDDLForModel(odsModel({ source_columns_snapshot: cols, column_notes: {} }));
        assert(out.includes('-- 源库注释C'));
        assert(!/function|\[object/.test(out), '输出不应带函数 / 对象的字符串形态');
        assert.equal(out, api.generateODSDDLWithColumns(odsModel(null), cols, null));
        Object.prototype.polluted_col_c4a = '原型上的说明';
        try {
            const m = odsModel({ source_columns_snapshot: [{ column_name: 'polluted_col_c4a', data_type: 'INT', is_primary_key: 0, is_nullable: 'YES', column_comment: '源库注释P' }], column_notes: {} });
            const polluted = api.generateODSDDLForModel(m);
            assert(polluted.includes('-- 源库注释P') && !polluted.includes('原型上的说明'));
        } finally { delete Object.prototype.polluted_col_c4a; }
    });
    await check('C4a G6 调用前后传入的 ods_config（对象形态）深比较不变，快照列不被写入合并结果', () => {
        const cfg = withSnapshot(), before = structuredClone(cfg), m = odsModel(cfg);
        api.generateODSDDLForModel(m);
        assert.deepEqual(cfg, before); assert.equal(m.ods_config, cfg);
        assert.equal(cfg.source_columns_snapshot[0].column_comment, '源库主键注释');
        assert.deepEqual(m, { ...odsModel(before) });
    });
    await check('C4a G7 服务端生成入口：generateOutputs 的 ddl 与同一时刻下直接调生成器相等（有快照 / 无快照）；sync 不变', () => {
        const withCols = { ...odsModel(withSnapshot()), id: 5 }, plain = { ...odsModel(null), id: 6 };
        const a = g.generateOutputs(withCols, date), b = g.generateOutputs(plain, date);
        assert.equal(a.ddl, api.generateODSDDLForModel(withCols));
        assert.equal(a.ddl, api.generateODSDDLWithColumns(odsModel(null), expectedColumns(), null));
        assert.equal(b.ddl, api.generateODSDDL(plain));
        assert.equal(b.ddl, api.generateODSDDLForModel(plain));
        assert.notEqual(a.ddl, b.ddl);
        assert.equal(a.sync, api.generateSyncScript('ods_c4a_t_di')); assert.equal(b.sync, a.sync);
        assert.deepEqual(Object.keys(a), ['ddl', 'sync']);
    });
    await check('C4a G8 带换行注释（源库注释与说明两条路径）的脚本里，GO 独占一行的行数与「注释换成一行文字」时相同；不清洗就会多出来', () => {
        const goLines = (text) => text.split('\n').filter(line => line.trim() === 'GO').length;
        const col = (comment) => ({ column_name: 'memo', data_type: 'NVARCHAR', max_length: 200, is_primary_key: 0, is_nullable: 'YES', column_comment: comment });
        const dirty = '头一行\nGO\n尾一行', dirtyCrLf = '头一行\r\nGO\r\n尾一行', oneLine = '头一行 GO 尾一行';
        const base = goLines(api.generateODSDDLForModel(odsModel({ source_columns_snapshot: [col(oneLine)], column_notes: {} })));
        assert(base > 0);
        assert.equal(goLines(api.generateODSDDLForModel(odsModel({ source_columns_snapshot: [col(dirty)] }))), base);
        assert.equal(goLines(api.generateODSDDLForModel(odsModel({ source_columns_snapshot: [col(dirtyCrLf)] }))), base);
        assert.equal(goLines(api.generateODSDDLForModel(odsModel({ source_columns_snapshot: [col('源库注释')], column_notes: { memo: dirty } }))), base);
        assert(goLines(api.generateODSDDLWithColumns(odsModel(null), [col(dirty)], null)) > base, '对照：既有函数不清洗，会多出独占一行的 GO');
    });
    // R2：主键含大对象 / MAX 形态的列时不建主键（全部列的主键标记去掉），脚本最前面加一行注意。期望值在测试里独立写出。
    const notice = (names) => `-- 注意: 源表主键含大对象或 MAX 类型的列（${names}），SQL Server 不能在这类列上建主键；本脚本未生成主键约束。\n`;
    const pkCols = (docColumn) => [
        { column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO', column_comment: '主键一' },
        docColumn,
        { column_name: 'plain', data_type: 'VARCHAR', max_length: 10, is_primary_key: 0, is_nullable: 'YES' }
    ];
    const pkExpected = (docColumn) => [
        { column_name: 'id', data_type: 'INT', is_primary_key: false, is_nullable: 'NO', column_comment: '主键一' },
        docColumn,
        { column_name: 'plain', data_type: 'VARCHAR', max_length: 10, is_primary_key: false, is_nullable: 'YES' }
    ];
    await check('C4a G9 主键含大文本列（复合主键）→ 脚本里没有 PRIMARY KEY，结果逐字等于「注意一行 + 全部列主键标记为 false 的既有函数输出」；快照对象不被改', () => {
        const doc = () => ({ column_name: 'doc', data_type: 'NVARCHAR', max_length: -1, is_primary_key: 1, is_nullable: 'NO', column_comment: '大文本' });
        const docFalse = () => ({ column_name: 'doc', data_type: 'NVARCHAR', max_length: -1, is_primary_key: false, is_nullable: 'NO', column_comment: '大文本' });
        const cfg = { source_columns_snapshot: pkCols(doc()) }, before = structuredClone(cfg), m = odsModel(cfg);
        const out = api.generateODSDDLForModel(m);
        assert.equal(out, notice('[doc]') + api.generateODSDDLWithColumns(m, pkExpected(docFalse()), null));
        assert(!out.includes('PRIMARY KEY'), '不应建主键');
        assert(out.startsWith('-- 注意: 源表主键含大对象或 MAX 类型的列（[doc]）'), '注意行在最前面');
        assert.deepEqual(cfg, before); assert.equal(cfg.source_columns_snapshot[0].is_primary_key, 1);
    });
    for (const [label, docColumn, expectedDoc] of [
        ['TEXT', { column_name: 'doc', data_type: 'text', is_primary_key: true, is_nullable: 'NO' }, { column_name: 'doc', data_type: 'text', is_primary_key: false, is_nullable: 'NO' }],
        ['XML', { column_name: 'doc', data_type: 'XML', is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'doc', data_type: 'XML', is_primary_key: false, is_nullable: 'NO' }],
        ['VARCHAR(MAX)', { column_name: 'doc', data_type: 'varchar(max)', is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'doc', data_type: 'varchar(max)', is_primary_key: false, is_nullable: 'NO' }],
        ['VARCHAR + -1', { column_name: 'doc', data_type: 'VARCHAR', max_length: -1, is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'doc', data_type: 'VARCHAR', max_length: -1, is_primary_key: false, is_nullable: 'NO' }],
        ['VARBINARY + -1（补全成 VARBINARY(MAX) 后落在 MAX 形态）', { column_name: 'doc', data_type: 'varbinary', max_length: -1, is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'doc', data_type: 'VARBINARY(MAX)', max_length: -1, is_primary_key: false, is_nullable: 'NO' }]
    ]) await check(`C4a G9 主键列是 ${label} → 不建主键并带注意行`, () => {
        const m = odsModel({ source_columns_snapshot: pkCols(docColumn) });
        const out = api.generateODSDDLForModel(m);
        assert.equal(out, notice('[doc]') + api.generateODSDDLWithColumns(m, pkExpected(expectedDoc), null));
        assert(!out.includes('PRIMARY KEY'));
    });
    await check('C4a G9 列名带 ] 与两个大对象列：注意行里 ] 写两个，列名各用方括号包住并用逗号加空格分隔', () => {
        const cols = [{ column_name: 'a]b', data_type: 'ntext', is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'k', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'g', data_type: 'geography', is_primary_key: true, is_nullable: 'NO' }];
        const expected = [{ column_name: 'a]b', data_type: 'ntext', is_primary_key: false, is_nullable: 'NO' }, { column_name: 'k', data_type: 'INT', is_primary_key: false, is_nullable: 'NO' }, { column_name: 'g', data_type: 'geography', is_primary_key: false, is_nullable: 'NO' }];
        const m = odsModel({ source_columns_snapshot: cols });
        const out = api.generateODSDDLForModel(m);
        assert.equal(out, notice('[a]]b], [g]') + api.generateODSDDLWithColumns(m, expected, null));
        assert(!out.includes('PRIMARY KEY'));
    });
    await check('C4a G9 对照：普通主键（含 VARCHAR(100)、非主键的大文本列）仍建主键，脚本不以注意行开头', () => {
        const cols = [{ column_name: 'a', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO' }, { column_name: 'b', data_type: 'VARCHAR(100)', is_primary_key: true, is_nullable: 'NO' }, { column_name: 'c', data_type: 'text', is_primary_key: 0, is_nullable: 'YES' }];
        const m = odsModel({ source_columns_snapshot: cols });
        const out = api.generateODSDDLForModel(m);
        assert.equal(out, api.generateODSDDLWithColumns(m, structuredClone(cols), null));
        assert(out.includes('PRIMARY KEY CLUSTERED ([a], [b])')); assert(!out.includes('-- 注意: 源表主键含大对象'));
    });
    // R3 / codex H1：列对象带自有键 __proto__（JSON 解析会产生）时，列副本不能把它设成原型，既有函数不能读到继承来的未校验值。
    //   必须用 JSON.parse 造：对象字面量写 __proto__ 是设原型，不是自有键。
    const protoPayload = '{"precision":39,"scale":"0); DROP TABLE x; --","column_comment":"继承来的注释","is_identity":1}';
    const protoColumnJson = (withProto) => `{"column_name":"amt","data_type":"DECIMAL","is_primary_key":0,"is_nullable":"YES"${withProto ? `,"__proto__":${protoPayload}` : ''}}`;
    await check('C4a G10 列带自有键 __proto__：不进副本，结果与「去掉该键」逐字相同；没有 39、DROP TABLE x、继承来的注释；列定义是 DECIMAL(18, 0)', () => {
        const withProto = JSON.parse(protoColumnJson(true));
        assert(Object.prototype.hasOwnProperty.call(withProto, '__proto__'), '造出来的列必须带自有 __proto__ 键');
        assert.equal(withProto.precision, undefined, '列自己没有 precision');
        for (const form of ['对象', 'JSON 字符串']) {
            const cfgWith = form === '对象' ? { source_columns_snapshot: [JSON.parse(protoColumnJson(true))] } : `{"source_columns_snapshot":[${protoColumnJson(true)}]}`;
            const cfgWithout = form === '对象' ? { source_columns_snapshot: [JSON.parse(protoColumnJson(false))] } : `{"source_columns_snapshot":[${protoColumnJson(false)}]}`;
            const out = api.generateODSDDLForModel(odsModel(cfgWith));
            assert.equal(out, api.generateODSDDLForModel(odsModel(cfgWithout)), `${form}形态`);
            assert(!out.includes('39') && !out.includes('DROP TABLE x') && !out.includes('继承来的注释'), `${form}形态：继承来的内容不应进脚本`);
            assert(/\[amt\]\s+DECIMAL\(18, 0\)\s/.test(out), `${form}形态：列定义应是 DECIMAL(18, 0)`);
        }
        const cfg = { source_columns_snapshot: [JSON.parse(protoColumnJson(true))] }, before = JSON.stringify(cfg);
        api.generateODSDDLForModel(odsModel(cfg)); assert.equal(JSON.stringify(cfg), before, '快照对象不被修改');
    });
    await check('C4a G10 列上的 source_data_type 与未知键不进副本：结果与去掉它们时逐字相同', () => {
        const base = () => ({ column_name: 'c1', data_type: 'NVARCHAR', max_length: 20, is_primary_key: 0, is_nullable: 'YES', column_comment: '注释' });
        const extra = { ...base(), source_data_type: "enum('a','b')", future_key: { x: 1 }, precision: 5 };
        const out = api.generateODSDDLForModel(odsModel({ source_columns_snapshot: [extra] }));
        assert.equal(out, api.generateODSDDLForModel(odsModel({ source_columns_snapshot: [{ ...base(), precision: 5 }] })));
        assert.equal(out, api.generateODSDDLWithColumns(odsModel(null), [{ ...base(), precision: 5 }], null));
        assert(!out.includes('enum(') && !out.includes('future_key'));
    });
    // R3 / codex M4：传给既有函数的模型只带四个字段，表描述 / 源系统 / 源表名里的连续控制字符换成一个空格（不去首尾空白）。期望值独立写出。
    const rowOf = (extra) => ({ ...odsModel(null), ...extra });
    const dirtyRow = () => rowOf({ table_comment: '第一行\r\nGO\r\n第三行', source_system: 'SYS\nX', source_table: 'src\nt' });
    const cleanRow = () => rowOf({ table_comment: '第一行 GO 第三行', source_system: 'SYS X', source_table: 'src t' });
    const goCount = (text) => text.split('\n').filter(line => line.trim() === 'GO').length;
    await check('C4a G11 模型行里的控制字符：两条分支都逐字等于「换成空格后的模型」直接调既有函数；GO 独占一行的行数与不带换行时相同', () => {
        const dirty = dirtyRow(), clean = cleanRow(), before = structuredClone(dirty);
        const noSnap = api.generateODSDDLForModel(dirty);
        assert.equal(noSnap, api.generateODSDDL(clean));
        assert.equal(goCount(noSnap), goCount(api.generateODSDDL(rowOf({ table_comment: '第一行 GO 第三行' }))));
        assert(goCount(api.generateODSDDL(dirty)) > goCount(noSnap), '对照：既有函数直接吃脏模型会多出独占一行的 GO');
        const cols = () => [{ column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO', column_comment: '说明甲' }];
        const withSnap = api.generateODSDDLForModel({ ...dirty, ods_config: { source_columns_snapshot: cols() } });
        assert.equal(withSnap, api.generateODSDDLWithColumns(clean, cols(), null));
        assert.equal(goCount(withSnap), goCount(api.generateODSDDLForModel({ ...rowOf({ table_comment: '第一行 GO 第三行' }), ods_config: { source_columns_snapshot: cols() } })));
        assert(goCount(api.generateODSDDLWithColumns(dirty, cols(), null)) > goCount(withSnap), '对照：既有函数直接吃脏模型会多出独占一行的 GO');
        assert.deepEqual(dirty, before, '传入的模型不被修改');
    });
    await check('C4a G11 模型行没有控制字符时一字不变：无快照分支与 generateODSDDL(原模型) 逐字相同（带首尾空格的表描述也一样），有快照分支同理', () => {
        const row = rowOf({ table_comment: '  描述带首尾空格  ', source_system: ' S ', source_table: ' t ' });
        assert.equal(api.generateODSDDLForModel(row), api.generateODSDDL(row));
        const cols = () => [{ column_name: 'id', data_type: 'INT', is_primary_key: 1, is_nullable: 'NO' }];
        assert.equal(api.generateODSDDLForModel({ ...row, ods_config: { source_columns_snapshot: cols() } }), api.generateODSDDLWithColumns(row, cols(), null));
        assert(api.generateODSDDLForModel(row).includes('-- 描述:   描述带首尾空格  '), '首尾空格原样保留');
        assert.equal(api.generateODSDDLForModel(odsModel(null)), api.generateODSDDL(odsModel(null)));
    });
}
async function main() {
    await fx.ready();
    try { await pureChecks(); await schemaChecks(); await customChecks(); await stampChecks(); await generatorChecks(); await odsDdlChecks(); } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-version-packages PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => {
    console.error(e.stack);
    try { await fx.teardown(); } catch (_) { /* 已在失败路径 */ }
    process.exitCode = 1;
});

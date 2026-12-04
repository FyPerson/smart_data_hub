'use strict';
const assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const fx = require('./_test-fixture'), testEnv = require('./lib/test-env');
const P = require('../routes/model-center/migration-packages');
const C = require('../routes/model-center/version-codec');
const { createScriptGenerator } = require('../routes/model-center/script-generator');
const { evaluateAcceptance } = require('../routes/model-center/acceptance');
let pass = 0, fail = 0;
const sha = s => crypto.createHash('sha256').update(s).digest('hex');
const model = patch => ({ id: 1, layer: 'DWD', table_name: 'dwd_synthetic_df', table_comment: '合成模型', source_system: 'SYN', source_table: 'src',
    update_cycle: 'df', config_mode: 'standard', dim_config: { dwdConfig: {}, selectedFields: [{ targetField: 'id' }] }, config_rev: 4, status: 'CREATED', is_deleted: 0, companion_of: null, current_package_id: null, script_path: null, ...patch });
function fakeGenerator(content = 'SELECT 1') { return { generateScripts() { return { generator: 'synthetic:1', scripts: [{ name: 'one.sql', content }] }; } }; }
function removePrivate(dir) {
    for (const name of fs.readdirSync(dir)) {
        const file = path.join(dir, name), s = fs.lstatSync(file);
        if (s.isSymbolicLink()) fs.rmdirSync(file); else if (s.isDirectory()) removePrivate(file); else fs.unlinkSync(file);
    }
    fs.rmdirSync(dir);
}
async function check(name, fn) {
    const parent = fs.mkdtempSync(path.join(testEnv.env().dataDir, 'package-unit-'));
    const roots = { uploads: path.join(parent, '中文 uploads'), archive: path.join(parent, 'archive') };
    for (const root of Object.values(roots)) fs.mkdirSync(P.nativePath(root), { recursive: true });
    const write = (kind, dir, name, content) => { const folder = P.nativePath(path.join(roots[kind], dir)); fs.mkdirSync(folder, { recursive: true }); fs.writeFileSync(path.join(folder, name), content); };
    const plan = (m = model(), extra = {}, options = {}) => P.planModelPackages({ models: [m], records: [], tasks: [], ...extra }, { roots, now: new Date('2026-01-01T00:00:00Z'), generator: fakeGenerator(), ...options });
    try { await fn({ roots, parent, write, plan }); pass++; console.log('PASS ' + name); removePrivate(P.nativePath(parent)); }
    catch (e) { fail++; console.error('FAIL ' + name + ': ' + e.stack); }
}
async function checks() {
    await check('M1 custom: 原文件名/正文/BOM/CRLF逐字节打包，不套custom新保存文件名上限', ({ write, plan }) => {
        const text = '\uFEFF-- 中文原文\r\nSELECT 1\r\n'; write('uploads', 'person/model', 'CON.backup.sql', text);
        const [p] = plan(model({ config_mode: 'custom', dim_config: null, script_path: 'person/model' }));
        assert.equal(p.branch, 'M1'); assert.equal(p.current.origin, 'migration_files'); assert.equal(p.current.scripts[0].name, 'CON.backup.sql');
        assert.equal(p.current.scripts[0].content, text); assert.equal(p.current.scripts[0].sha256, sha(Buffer.from(text))); assert.equal(p.current.scripts[0].bytes, Buffer.byteLength(text));
        assert.equal(p.current.generator, null); assert.equal(p.current.generator_match, null); assert.equal(p.expected_status, 'DEVELOPING'); assert.equal(p.current.config_rev, 4);
    });
    await check('M1 standard: 只剔易变头行，原样包match1且首次标准保存unchanged', ({ write, plan }) => {
        write('uploads', 'person/model', 'one.sql', '-- 创建日期: 2025-01-01\r\nSELECT 1');
        const [p] = plan(model({ script_path: 'person/model' }), {}, { generator: fakeGenerator('-- 创建日期: 2026-01-01\nSELECT 1') });
        assert.equal(p.branch, 'M1'); assert.equal(p.current.generator_match, 1); assert.equal(p.current.generator, null); assert.equal(p.current.table_comment, '合成模型');
        assert.equal(p.current.scripts[0].content, '-- 创建日期: 2025-01-01\r\nSELECT 1');
        assert(C.unchanged({ ...p.model, current_package_id: 50 }, { ...p.current, id: 50 }, C.buildPackage(p.model, fakeGenerator('-- 创建日期: 2030-01-01\nSELECT 1').generateScripts().scripts, 'save')));
    });
    await check('D26: 当前生成包与恰一个旧原样包，旧包revNULL/match0不成为当前候选', ({ write, plan }) => {
        write('uploads', 'person/model', 'one.sql', 'SELECT 2');
        const [p] = plan(model({ script_path: 'person/model', status: 'ONLINE' }));
        assert.equal(p.branch, 'M1-D26'); assert.equal(p.current.origin, 'migration_generated'); assert.equal(p.current.generator, 'synthetic:1');
        assert.equal(p.current.scripts[0].content, 'SELECT 1'); assert.equal(p.current.config_rev, 4); assert.equal(p.expected_status, 'ONLINE');
        assert.equal(p.legacy.origin, 'migration_legacy_files'); assert.equal(p.legacy.config_rev, null); assert.equal(p.legacy.generator_match, 0); assert.equal(p.legacy.scripts[0].content, 'SELECT 2'); assert.equal(p.legacy.table_comment, null);
        assert.equal(p.differences.length, 1); assert.equal(p.differences[0].kind, 'changed');
        assert(!C.isPackageValid({ ...p.model, current_package_id: 50 }, { ...p.legacy, id: 50 }));
        assert(C.unchanged({ ...p.model, current_package_id: 51 }, { ...p.current, id: 51 }, C.buildPackage(p.model, fakeGenerator().generateScripts().scripts, 'save')));
    });
    for (const [label, generator] of [['throw', { generateScripts() { throw new Error('fixture generator error'); } }], ['placeholder', fakeGenerator('SELECT 1 WHERE 1=0  -- 请配置跟踪字段')], ['todo', fakeGenerator('WHERE 1=0  -- TODO: 配置比较条件')]]) await check('M1 fallback: ' + label + '原样包matchNULL、单列生成失败、没有D26', ({ write, plan }) => {
        write('uploads', 'person/model', 'one.sql', 'SELECT 8');
        const [p] = plan(model({ script_path: 'person/model' }), {}, { generator });
        assert.equal(p.branch, 'M1'); assert.equal(p.fallback, true); assert.equal(p.current.origin, 'migration_files'); assert.equal(p.current.generator_match, null); assert.equal(p.current.table_comment, null); assert.equal(p.current.scripts[0].content, 'SELECT 8'); assert.equal(p.legacy, null); assert(p.error);
    });
    await check('M2: 无文件标准模型生成，不增版，M2首次再保存unchanged', ({ plan }) => {
        const [p] = plan(); assert.equal(p.branch, 'M2'); assert.equal(p.current.origin, 'migration_generated'); assert.equal(p.current.config_rev, 4); assert.equal(p.expected_status, 'DEVELOPING');
        assert(C.unchanged({ ...p.model, current_package_id: 50 }, { ...p.current, id: 50 }, C.buildPackage(p.model, fakeGenerator().generateScripts().scripts, 'save')));
    });
    await check('M2 missing: script_path有值但两个根都缺失，报告original_missing', ({ plan }) => {
        const [p] = plan(model({ script_path: 'person/missing' })); assert.equal(p.branch, 'M2'); assert.equal(p.source.original_missing, true); assert.equal(JSON.parse(p.current.origin_ref).files_hash, null);
    });
    await check('M3: custom无文件建立历史空包，生成器不调用', ({ plan }) => {
        const [p] = plan(model({ config_mode: 'custom', dim_config: null }), {}, { generator: { generateScripts() { throw new Error('custom must not generate'); } } });
        assert.equal(p.branch, 'M3'); assert.equal(p.current.origin, 'migration_empty'); assert.deepEqual(p.current.scripts, []); assert.equal(p.current.generator, null); assert.equal(p.expected_status, 'DEVELOPING');
    });
    for (const [label, generator] of [['throws', { generateScripts() { throw new Error('fixture generation failure'); } }], ['placeholder', fakeGenerator('1=0 -- TODO: configure')], ['empty', { generateScripts() { return { generator: 'synthetic:1', scripts: [] }; } }]]) await check('M4: ' + label + '不建包，CREATED不推进', ({ plan }) => {
        const [p] = plan(model(), {}, { generator }); assert.equal(p.branch, 'M4'); assert.equal(p.current, null); assert.equal(p.legacy, null); assert.equal(p.expected_status, 'CREATED'); assert(p.error);
    });
    await check('M4 config: DIM/DWD配置不完整，不把说明注释当生成成功；ODS模板按冻结例外', ({ plan }) => {
        for (const layer of ['DIM', 'DWD']) { const [p] = plan(model({ layer, dim_config: null })); assert.equal(p.branch, 'M4'); assert.match(p.error, /配置不完整/); }
        const [ods] = plan(model({ layer: 'ODS', dim_config: null, source_system: null, source_table: null }), {}, { generator: createScriptGenerator() });
        assert.equal(ods.branch, 'M2'); assert(ods.current.scripts.some(s => s.content.includes('TODO: 从源表'))); assert(!P.hasFailurePlaceholder(ods.current.scripts));
    });
    await check('M4 file: 非UTF8或无效目录不损坏字节后打包，明确文件读取失败', ({ write, plan }) => {
        write('uploads', 'person/binary', 'one.sql', Buffer.from([0xff, 0xfe]));
        const [p] = plan(model({ script_path: 'person/binary' })); assert.equal(p.branch, 'M4'); assert.match(p.error, /file_read_failed/); assert.equal(p.current, null);
    });
    await check('M5: 照建包/ONLINE保持、floor取全部最大id、纯验收必须复验；非M5判定不变', ({ plan }) => {
        const m = model({ layer: 'ODS', status: 'ONLINE', online_rev: null, dim_config: null });
        const records = [{ id: 1, model_id: 1, config_rev: 4, overall_result: 'pass', invalidated: 0, test_time: '2026-01-01 00:00:00' }, { id: 29, model_id: 1, config_rev: 4, overall_result: 'fail', invalidated: 1, test_time: '2025-12-31 00:00:00' }, { id: 90, model_id: 2 }];
        const [a] = plan(m, { records }), [b] = plan(m, { records, tasks: [{ id: 1, linked_model_id: 1, status: 'DONE' }] });
        assert.equal(a.before_acceptance.state, 'pass'); assert.deepEqual(a.after_acceptance, a.before_acceptance); assert.equal(a.current.accept_floor_record_id, 29);
        assert.equal(b.m5, true); assert.equal(b.current.accept_floor_record_id, 29); assert.equal(b.current.origin, 'migration_generated'); assert.equal(b.after_acceptance.gatePass, false); assert.equal(b.expected_status, 'ONLINE'); assert.equal(b.model.online_rev, null);
        assert.equal(evaluateAcceptance(m, records.filter(r => r.id > b.current.accept_floor_record_id)).gatePass, false);
    });
    await check('file roots: uploads优先，无顶层SQL再查archive，archive-only单列且custom原样', ({ roots, write }) => {
        write('uploads', 'person/model', 'note.txt', 'ignored'); write('archive', 'person/model', 'one.sql', 'archive');
        let found = P.readScriptFiles('person/model', roots); assert.equal(found.root, 'archive'); assert.equal(found.scripts[0].content, 'archive');
        write('uploads', 'person/model', 'one.sql', 'uploads'); found = P.readScriptFiles('person/model', roots); assert.equal(found.root, 'uploads'); assert.equal(found.scripts[0].content, 'uploads');
    });
    await check('file rules: 只读顶层小写.sql，与旧scripts接口口径一致；不递归', ({ roots, write }) => {
        write('uploads', 'person/model', 'one.sql', 'one'); write('uploads', 'person/model', 'upper.SQL', 'upper'); write('uploads', 'person/model/nested', 'nested.sql', 'nested');
        const f = P.readScriptFiles('person/model', roots); assert.deepEqual(f.scripts.map(s => s.name), ['one.sql']);
    });
    await check('file hash: 原文集合排序+NUL+sha+LF公式，日期变化仍改变来源hash', ({ roots, write }) => {
        write('uploads', 'person/model', 'b.sql', 'B\r\n'); write('uploads', 'person/model', 'a.sql', 'A\n');
        const f = P.readScriptFiles('person/model', roots); assert.equal(f.files_hash, sha('a.sql\0' + sha('A\n') + '\n' + 'b.sql\0' + sha('B\r\n')));
        assert.notEqual(P.filesHash([{ name: 'a.sql', content: '-- 创建日期: 2025' }]), P.filesHash([{ name: 'a.sql', content: '-- 创建日期: 2026' }]));
    });
    await check('path: 中文/空格/点尾目录按真实namespace读取并单列，不把目录枚举当来源', ({ roots, write }) => {
        for (const dir of ['中文 人/目录.', '中文 人/目录 ']) { write('uploads', dir, 'one.sql', 'SELECT 8'); const f = P.readScriptFiles(dir, roots); assert.equal(f.special_directory, true); assert.equal(f.scripts[0].content, 'SELECT 8'); assert.equal(f.dir, dir); }
    });
    await check('path: 词法越界和junction根外不读取，返回M4不回落另一根', ({ roots, parent, write, plan }) => {
        for (const rel of ['../outside', '/absolute', 'C:relative', 'person/../model', 'person\u0000']) assert.throws(() => P.readScriptFiles(rel, roots));
        const outside = path.join(parent, 'outside'); fs.mkdirSync(outside); fs.writeFileSync(path.join(outside, 'secret.sql'), 'OUTSIDE');
        fs.symlinkSync(outside, path.join(roots.uploads, 'escape'), 'junction'); write('archive', 'escape', 'one.sql', 'archive fallback forbidden');
        const [p] = plan(model({ script_path: 'escape' })); assert.equal(p.branch, 'M4'); assert.match(p.error, /指定根外/); assert.equal(p.current, null);
    });
    await check('skip: 已删/伴生不建包，已有current只跳过不读文件或重生成', ({ roots }) => {
        const current = model({ current_package_id: 999, online_rev: 7, script_path: '../not-read' });
        const plans = P.planModelPackages({ models: [model({ id: 2, is_deleted: 1 }), model({ id: 3, companion_of: 1 }), current], records: [], tasks: [] }, { roots, generator: { generateScripts() { throw new Error('must not run'); } } });
        assert.equal(plans.length, 1); assert.equal(plans[0].branch, 'SKIPPED'); assert.equal(plans[0].current, null); assert.equal(plans[0].model.current_package_id, 999); assert.equal(plans[0].model.online_rev, 7);
    });
    await check('P3: config_mode非标准归一后建包，配置版本不增，origin_ref四键固定', ({ plan }) => {
        const [p] = plan(model({ config_mode: 'config' })); assert.equal(p.current.config_mode, 'standard'); assert.equal(p.current.config_rev, 4);
        assert.deepEqual(JSON.parse(p.current.origin_ref), { root: null, dir: null, files_hash: null, marker: 'retire_task_pool_v1' });
    });
    await check('golden: 复用C1真实ODS生成器，跨日期比较一致而包原文日期保留', ({ write, plan }) => {
        const m = model({ layer: 'ods', table_name: 'ods_synthetic_df', dim_config: null, script_path: 'person/ods' }), generator = createScriptGenerator();
        const old = generator.generateScripts(m, new Date('2025-01-01T00:00:00Z'));
        for (const s of old.scripts) write('uploads', m.script_path, s.name, s.content);
        const [p] = plan(m, {}, { generator }); assert.equal(p.branch, 'M1'); assert.equal(p.current.generator_match, 1); assert.deepEqual(p.current.scripts, old.scripts);
        const next = generator.generateScripts(m, new Date('2030-01-01T00:00:00Z'));
        assert(C.unchanged({ ...p.model, current_package_id: 1 }, { ...p.current, id: 1 }, C.buildPackage(p.model, next.scripts, 'save')));
    });
}
async function main() {
    await fx.ready();
    try { await checks(); } catch (e) { fail++; console.error(e.stack); }
    await fx.teardown();
    console.log(`verify-mc-migration-packages PASS=${pass} FAIL=${fail}`);
    fx.finish(fail ? 1 : 0);
}
main().catch(async e => { console.error(e.stack); try { await fx.teardown(); } catch (_) { /* 原错误优先 */ } process.exitCode = 1; });

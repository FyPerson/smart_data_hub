'use strict';
// J3 只能从已核对首尾哨兵和哈希的 7cd51e56 片段产生。切割位置不依赖候选行号。
const assert = require('node:assert/strict');

const file = 'routes/data-collab/schema.js';
const bindings = ['db', 'dbRunAsync', 'dbGetAsync', 'dbAllAsync', 'logger', 'UPLOAD_DIR',
    'recordCoreInitFailure', 'recordCoreSchemaIncomplete'];

function compose(chunks,entry) {
    const selected = chunks.filter(x => x.stage === 'J3' && x.kind !== '原地保留');
    const source = Object.fromEntries(selected.map(x => [x.id,x.body]));
    function swap(before,after) {
        assert(before && entry.split(before).length === 2, 'J3 接线来源必须唯一 '+before.slice(0,70));
        entry = entry.replace(before,()=>after);
    }
    const schema = [
        '// #196 建表、就绪状态和启动任务共用同一个实例。保留原始片段缩进与模板。',
        "const path = require('path');",
        "const collabVersioning = require('../../utils/collab-attachment-versioning');",
        "const { assertSqlValidationStatus } = require('../../utils/collab-validation-status');",
        '',
        'module.exports = function createCollabSchema(deps) {',
        '    const { db, dbRunAsync, dbGetAsync, dbAllAsync, logger, UPLOAD_DIR,',
        '        recordCoreInitFailure, recordCoreSchemaIncomplete } = deps;',
        '',
        source.S04,
        '',
        'function createBaseTables(db) {',source.S08,'}',
        '',
        'function alterPartA(db, safeAlterAddColumn) {',source.S10,'}',
        '',
        'function alterPartB(db, safeAlterAddColumn) {',source.S12,'}',
        '',
        'function alterPartC(db, safeAlterAddColumn) {',source.S14,'}',
        '',
        'function runDualCheckMigration() {',source.S18,'}',
        '',
        source.S20,source.S21,source.S22,'',
        'function startupTasks() {',source.S62,source.S63,'}',
        '',
        "    const getReadiness = () => require('../../utils/health-ready').summarizeState(COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE);",
        '    return {',
        '        createBaseTables, alterPartA, alterPartB, alterPartC, verify: verifyV2CollabSchema,',
        '        runDualCheckMigration, requireDualCheckSchemaReady: requireCollabQualityDualCheckSchemaReady,',
        '        getReadiness, startupTasks',
        '    };',
        '};',''
    ].join('\n');
    // 空处直接移除，保留相邻未迁移行以及平台的 serialize 与 SELECT 1 回调。
    const wires = {
        S04:null,
        S08:'    collabSchema.createBaseTables(db);',
        S10:'        collabSchema.alterPartA(db, safeAlterAddColumn);',
        S12:'        collabSchema.alterPartB(db, safeAlterAddColumn);',
        S14:'        collabSchema.alterPartC(db, safeAlterAddColumn);',
        S16:'        collabSchema.verify();',
        S18:'            collabSchema.runDualCheckMigration();',
        S20:null, S21:null, S22:null,
        S25:'            collab_dualcheck: () => collabSchema.getReadiness(),',
        S62:'    collabSchema.startupTasks();',
        S63:null
    };
    assert.deepEqual(Object.keys(wires),selected.map(x=>x.id),'全部 J3 区间必须逐个处理');
    for(const [key,to] of Object.entries(wires)){
        swap(source[key]+'\n',to===null?'':to+'\n');
    }
    swap("const createDataCollab = require('./routes/data-collab');",
        "const createDataCollab = require('./routes/data-collab');\nconst createCollabSchema = require('./routes/data-collab/schema');");
    swap('const collab = createDataCollab({',[
        'const collabSchema = createCollabSchema({',
        '    db, dbRunAsync, dbGetAsync, dbAllAsync, logger, UPLOAD_DIR,',
        '    recordCoreInitFailure, recordCoreSchemaIncomplete',
        '});',
        'const collab = createDataCollab({'
    ].join('\n'));
    swap('    logger, isReadonlyLeaderId, requireCollabQualityDualCheckSchemaReady, dbRunAsync,',
        '    logger, isReadonlyLeaderId, requireCollabQualityDualCheckSchemaReady: collabSchema.requireDualCheckSchemaReady, dbRunAsync,');
    return { entry, schema };
}
module.exports={ file, bindings, compose };

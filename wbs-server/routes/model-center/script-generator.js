'use strict';
// #121 C1c2：冻结记录七-1；服务端保存与迁移共用，读取生成器原文进 vm，不修改 public。
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { sha256, parseConfig, scriptRecords } = require('./version-codec');
const PUBLIC = path.resolve(__dirname, '../../public');
const GENERATOR_FILE = path.join(PUBLIC, 'assets/js/model-script-gen.js');
const FORMATTER_FILE = path.join(PUBLIC, 'assets/js/app.js');
const COMPARE_FILE = path.join(__dirname, 'script-compare.js');
const readLf = (file) => fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
const FILE_SUFFIXES = Object.freeze({ ddl: 'DDL', full: '全量初始化', incr: '增量加载', fdl: 'FDL节点', quality: '质量规则', companion: '变更追踪DDL', sync: '同步脚本' });

function createScriptGenerator() {
    const source = readLf(GENERATOR_FILE);
    const formatters = readLf(FORMATTER_FILE).match(/^function formatDateTimeUnified\([\s\S]*?^}/gm);
    if (!formatters || formatters.length !== 1) throw new Error('找不到唯一的 formatDateTimeUnified 宿主函数');
    const compiled = new vm.Script(source, { filename: GENERATOR_FILE });
    const formatter = new vm.Script(formatters[0], { filename: 'model-date-formatter.js' });
    // 三份源码分别归一行尾后，严格按冻结次序拼接；不加分隔符。
    const digest = sha256(source + readLf(__filename) + readLf(COMPARE_FILE)).slice(0, 12);
    let kitVersion = null;
    function generateOutputs(model, at = new Date()) {
        const instant = Number(at);
        if (!Number.isFinite(instant)) throw new TypeError('生成时刻非法');
        class PreparedDate extends Date { constructor(...args) { super(...(args.length ? args : [instant])); } static now() { return instant; } }
        const context = vm.createContext({ window: {}, Date: PreparedDate });
        formatter.runInContext(context, { timeout: 1000 });
        compiled.runInContext(context, { timeout: 1000 });
        const api = context.window.ModelScriptGen;
        kitVersion = api.KIT_VERSION;
        const config = parseConfig(model.dim_config) || {};
        const name = model.table_name, comment = model.table_comment;
        const layer = String(model.layer || '').toUpperCase();
        const out = {};
        if (layer === 'DIM') {
            const sc = config.scdConfig, st = config.sourceTables || [], adv = config.advancedSql || {};
            out.ddl = api.generateDimDDLFromConfig(name, comment, sc, config.sourceTables);
            out.full = api.generateFullLoadScript(name, comment, sc, st, adv);
            out.incr = api.generateIncrementalScript(name, comment, sc, st, adv);
            out.fdl = api.generateFdlNodeScript(name, comment, sc, st, adv);
        } else if (layer === 'DWD') {
            const dc = config.dwdConfig || {}, st = config.sourceTables || [], adv = config.advancedSql || {}, fm = config.selectedFields || [], df = config.derivedFields || [];
            out.ddl = api.generateDwdDDL(name, comment, dc, fm, df, st);
            if (dc.changeTracking && dc.changeTracking.enabled) out.companion = api.generateCompanionDDL(name, comment, dc, fm, df);
            out.full = api.generateDwdFullLoadScript(name, comment, dc, fm, df, st, adv);
            out.incr = api.generateDwdIncrementalScript(name, comment, dc, fm, df, st, adv);
            out.fdl = api.generateDwdFdlScript(name, comment, dc, fm, df, st, adv);
            out.quality = api.generateDwdQualityRules(name, comment, dc, fm, df, st);
        } else if (layer === 'ODS') {
            out.ddl = api.generateODSDDLForModel(model);
            out.sync = api.generateSyncScript(name);
        } else throw new Error(`不支持脚本生成的分层：${model.layer}`);
        for (const content of Object.values(out)) if (typeof content !== 'string') throw new Error('生成器未返回脚本文本');
        return out;
    }
    function generateScripts(model, at) {
        const out = generateOutputs(model, at);
        const prefix = String(model.table_name).replace(/[\\/:*?"<>|]/g, '_');
        return { generator: kitVersion + ':' + digest,
            scripts: scriptRecords(Object.entries(out).map(([kind, content]) => ({ name: `${prefix}_${FILE_SUFFIXES[kind]}.sql`, content }))) };
    }
    return { generateOutputs, generateScripts, sourceFiles: [GENERATOR_FILE, __filename, COMPARE_FILE] };
}
module.exports = { createScriptGenerator, FILE_SUFFIXES };

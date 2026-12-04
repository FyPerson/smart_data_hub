'use strict';
const { validateChangeTableName, validateSourceTable } = require('./model-names');
const { hasControlChar } = require('./free-text');
// 锁外产出准备。JSON 配置内未知键保留；列级 / 协议字段不静默接收未定义键。
const { ApiError } = require('./write-lock');
const C = require('./version-codec');
const { validateCustomScripts } = require('./custom-scripts');
const { stampFieldTimestamps } = require('./field-timestamps');
const { createScriptGenerator } = require('./script-generator');
const OUTPUT_KEYS = new Set(['dim_config', 'ods_config', 'source_system', 'source_table', 'config_mode', 'update_cycle', 'table_name', 'layer', 'status']);
const MAX_SOURCE_COLUMNS = 1021;   // SQL Server 普通表最多 1024 列，另有 3 个审计列（dw_load_ts / dw_src_sys / dw_batch_id）
const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const invalid = message => new ApiError(400, 'MC_SAVE_CONFIG_INVALID', message);
let generator = null;

function parseObject(value, label) {
    if (value === null || value === undefined) return null;
    let out;
    try { out = C.parseConfig(value); } catch (_) { throw invalid(`${label} 不是合法 JSON`); }
    if (!object(out)) throw invalid(`${label} 必须是 JSON 对象或 null`);
    return out;
}
const isInt = v => typeof v === 'number' && Number.isInteger(v);
// 控制字符集合：C0、DEL、NEL、行 / 段分隔符。列名、column_notes 都不许含；column_comment 允许（生成时清洗成空格）。
const CONTROL_CHARS = /[\x00-\x1f\x7f\u0085\u2028\u2029]/;
// 错误文字里的列名 / 键名：控制字符换空格、按码点截到 60 个字符（不切开代理对），避免超长或带换行的名字撑爆响应与日志。
const label = v => Array.from(String(v).replace(/[\x00-\x1f\x7f\u0085\u2028\u2029]/g, ' ')).slice(0, 60).join('');
const AUDIT_COLUMNS = new Set(['dw_load_ts', 'dw_src_sys', 'dw_batch_id']);   // 生成器在业务列后固定追加的三个审计列
// 源字段快照每列的可选键（#121 C4a / 冻结做法 F1，R1 修订）：键不存在（undefined）视为没给；null 只对 max_length / precision / scale 合法。
//   precision / scale 这里只管键本身的取值（SQL Server 对 float 回 53、对整数类型也回值）；不带括号的 DECIMAL / NUMERIC 另按类型表收窄。
const OPTIONAL_COLUMN_RULES = [
    ['max_length', v => v === null || (isInt(v) && (v === -1 || (v >= 0 && v <= 2147483647))), '必须是 null、-1 或 0 到 2147483647 的整数'],   // 0 合法：SQL Server 对 sql_variant 这类不带长度的类型可能回 0；要长度的类型由类型表另查（不收 0）
    ['precision', v => v === null || (isInt(v) && v >= 0 && v <= 255), '必须是 null 或 0 到 255 的整数'],
    ['scale', v => v === null || (isInt(v) && v >= 0 && v <= 255), '必须是 null 或 0 到 255 的整数'],
    ['column_comment', v => typeof v === 'string' && v.length <= 2048, '必须是不超过 2048 字的字符串'],   // MySQL 注释上限 1024 个字符，全是补充平面字符时是 2048 个码元
    ['is_identity', v => [true, false, 0, 1].includes(v), '必须是布尔值或 0/1'],
    // MySQL 的原始类型串（COLUMN_TYPE），长 enum / set 会带上全部成员，没有合理上限；生成器不读它；请求体大小由服务端统一上限兜住。
    ['source_data_type', v => typeof v === 'string', '必须是字符串']
];
// data_type 集合级硬门：只认下表明确列出的写法，其余一律拒绝（data_type 会直接写进人要执行的建表脚本）。
//   paren: 带括号时括号内第一个数的范围；maxKw 允许写 MAX；scale 允许第二个数（0..第一个数）。没有 paren = 一律不许带括号。
//   len: 不带括号时 max_length 的要求（minus1 允许 -1）。decimal: 不带括号时 precision / scale 按窄范围查。
//   括号里的数不许有前导零：第一个数是 MAX、0 或不以 0 开头的 1-5 位数，第二个数是 0 或不以 0 开头的 1-2 位数。
const TYPE_SHAPE = /^([A-Za-z][A-Za-z0-9_]*)(?:\((MAX|0|[1-9]\d{0,4})(?:,(0|[1-9]\d?))?\))?$/i;
const TYPE_SPECS = Object.assign(Object.create(null),
    Object.fromEntries('BIGINT INT SMALLINT TINYINT BIT MONEY SMALLMONEY REAL DATE DATETIME SMALLDATETIME TEXT NTEXT IMAGE UNIQUEIDENTIFIER XML SQL_VARIANT HIERARCHYID GEOGRAPHY GEOMETRY TIMESTAMP ROWVERSION SYSNAME'.split(' ').map(t => [t, {}])),
    {
        FLOAT: { paren: { min: 1, max: 53 } },
        DATETIME2: { paren: { min: 0, max: 7 } }, TIME: { paren: { min: 0, max: 7 } }, DATETIMEOFFSET: { paren: { min: 0, max: 7 } },
        DECIMAL: { paren: { min: 1, max: 38, scale: true }, decimal: true }, NUMERIC: { paren: { min: 1, max: 38, scale: true }, decimal: true },
        VARCHAR: { paren: { min: 1, max: 8000, maxKw: true }, len: { minus1: true, max: 8000 } },
        NVARCHAR: { paren: { min: 1, max: 4000, maxKw: true }, len: { minus1: true, max: 4000 } },
        CHAR: { paren: { min: 1, max: 8000 }, len: { max: 8000 } },
        NCHAR: { paren: { min: 1, max: 4000 }, len: { max: 4000 } },
        BINARY: { paren: { min: 1, max: 8000 }, len: { max: 8000 } },
        VARBINARY: { paren: { min: 1, max: 8000, maxKw: true }, len: { minus1: true, max: 8000 } }
    });
// 只校验、不返回。主键列是大对象 / MAX 形态时校验不拒绝（MySQL 允许在大文本列上建前缀主键），由生成器在生成时改为不建主键。
function checkColumnType(col, who) {
    const m = col.data_type.length <= 128 ? TYPE_SHAPE.exec(col.data_type) : null;
    if (!m) throw invalid(`${who}的 data_type 格式不合法（只认「类型名」或「类型名(数字)」，任何位置都不许有空白）`);
    const type = m[1].toUpperCase(), arg = m[2] ? m[2].toUpperCase() : null, arg2 = m[3] === undefined ? null : m[3];
    const spec = TYPE_SPECS[type];
    if (!spec) throw invalid(`${who}的 data_type 不支持的类型 ${label(type)}`);
    if (arg !== null) {
        const p = spec.paren;
        if (!p) throw invalid(`${who}的类型 ${type} 不能带括号`);
        if (arg === 'MAX') {
            if (!p.maxKw) throw invalid(`${who}的类型 ${type} 括号内不能写 MAX`);
            if (arg2 !== null) throw invalid(`${who}的类型 ${type} 括号内不能写第二个数`);
            return;
        }
        const n = Number(arg);
        if (n < p.min || n > p.max) throw invalid(`${who}的类型 ${type} 括号内必须是 ${p.min} 到 ${p.max}${p.maxKw ? ' 或 MAX' : ''}`);
        if (arg2 !== null) {
            if (!p.scale) throw invalid(`${who}的类型 ${type} 括号内不能写第二个数`);
            if (Number(arg2) > n) throw invalid(`${who}的类型 ${type} 括号内的小数位必须是 0 到精度 ${n}`);
        }
        return;
    }
    if (spec.len) {
        const v = col.max_length;
        if (!(spec.len.minus1 && v === -1) && !(isInt(v) && v >= 1 && v <= spec.len.max)) throw invalid(`${who}的类型 ${type} 需要 max_length 为 ${spec.len.minus1 ? '-1 或 ' : ''}1 到 ${spec.len.max} 的整数`);
    }
    if (spec.decimal) {
        const precision = col.precision === undefined ? null : col.precision, scale = col.scale === undefined ? null : col.scale;
        if (precision !== null && !(isInt(precision) && precision >= 1 && precision <= 38)) throw invalid(`${who}的类型 ${type} 不带括号时 precision 必须是 null 或 1 到 38 的整数`);
        const top = precision === null ? 18 : precision;
        if (scale !== null && !(isInt(scale) && scale >= 0 && scale <= top)) throw invalid(`${who}的类型 ${type} 不带括号时 scale 必须是 null 或 0 到 ${top} 的整数`);
    }
}
function validateOdsConfig(config) {
    if (!config) return;
    const names = new Set();
    if (config.source_columns_snapshot != null) {
        const columns = config.source_columns_snapshot;
        if (!Array.isArray(columns) || columns.length > MAX_SOURCE_COLUMNS) throw invalid(`源字段快照必须是数组且最多 ${MAX_SOURCE_COLUMNS} 列`);
        const lower = new Set();
        for (const col of columns) {
            if (!object(col) || typeof col.column_name !== 'string' || !col.column_name.trim() || col.column_name.length > 128 || CONTROL_CHARS.test(col.column_name)) throw invalid('源字段快照 column_name 格式不合法（不能为空、超过 128 字或含控制字符）');
            const who = `源字段快照列「${label(col.column_name)}」`;
            const key = col.column_name.toLowerCase();
            if (lower.has(key)) throw invalid(`${who}列名重复（不区分大小写）`);
            lower.add(key);
            if (AUDIT_COLUMNS.has(key)) throw invalid(`${who}与平台追加的审计字段重名`);
            names.add(col.column_name);
            if (typeof col.data_type !== 'string') throw invalid(`${who}的 data_type 格式不合法（必须是字符串）`);
            if (![true, false, 0, 1].includes(col.is_primary_key)) throw invalid(`${who}的 is_primary_key 必须是布尔值或0/1`);
            for (const [key2, ok, rule] of OPTIONAL_COLUMN_RULES) {
                if (col[key2] === undefined) continue;
                if (!ok(col[key2])) throw invalid(`${who}的 ${key2} ${rule}`);
            }
            if (col.is_nullable !== 'YES' && col.is_nullable !== 'NO') throw invalid(`${who}的 is_nullable 必须是 'YES' 或 'NO'（必填）`);
            checkColumnType(col, who);
            if ((col.is_primary_key === true || col.is_primary_key === 1) && col.is_nullable !== 'NO') throw invalid(`主键列「${label(col.column_name)}」的 is_nullable 必须是 'NO'`);
        }
    }
    if (config.column_notes != null) {
        const notes = config.column_notes;
        if (!object(notes)) throw invalid('column_notes 必须是字段名到说明文本的对象');
        const keys = Object.keys(notes);
        if (keys.length && !names.size) throw invalid(`column_notes 需要有源字段快照：当前没有快照或快照为空，说明只能是空对象（第一个键「${label(keys[0])}」）`);
        for (const key of keys) {
            if (!names.has(key)) throw invalid(`column_notes 的键「${label(key)}」不在源字段快照的列名里`);
            if (typeof notes[key] !== 'string') throw invalid(`column_notes 列「${label(key)}」的说明必须是字符串`);
            if (notes[key].length > 500) throw invalid(`column_notes 列「${label(key)}」的说明不能超过 500 字`);
            if (CONTROL_CHARS.test(notes[key])) throw invalid(`column_notes 列「${label(key)}」的说明不能含换行或控制字符`);
        }
    }
}
function deriveUpdateCycle(model, dim) {
    const layer = String(model.layer).toUpperCase();
    if (layer === 'DIM') return dim && dim.scdConfig && dim.scdConfig.scdType === 'SCD1' ? 'df' : 'di';
    if (layer === 'DWD') return ({ FULL_OVERWRITE: 'df', INCREMENTAL_APPEND: 'di', PARTITION_OVERWRITE: 'dp' })[dim && dim.dwdConfig && dim.dwdConfig.updateStrategy] || 'df';
    return model.update_cycle;
}
function prepareOutput(base, input, { codec = C, at = new Date() } = {}) {
    const config = input.config;
    if (!object(config)) throw invalid('config 必须是 JSON 对象');
    for (const key of Object.keys(config)) if (!OUTPUT_KEYS.has(key)) throw invalid(`config 不接受字段 ${key}；信息类字段请使用编辑信息`);
    for (const key of ['table_name', 'layer', 'status']) if (has(config, key) && C.normEmpty(config[key]) !== C.normEmpty(base[key])) throw invalid(`${key} 不可通过保存版本修改`);
    const model = { ...base };
    for (const key of ['source_system', 'source_table', 'config_mode', 'update_cycle']) {
        if (!has(config, key)) continue;
        if (config[key] !== null && typeof config[key] !== 'string') throw invalid(`${key} 必须是字符串或 null`);
        model[key] = C.normEmpty(config[key]);
        // #241：源系统 / 源表名会写进生成脚本与验收查询。只拦「与 base 现值不同」的新值（比较口径同上方 C.normEmpty；库里已有的旧值不能挡住保存别的配置）。
        if (model[key] !== C.normEmpty(base[key])) {
            if (key === 'source_system' && hasControlChar(model[key])) throw invalid('源系统不能包含换行或控制字符');
            if (key === 'source_table' && model[key] !== null && !validateSourceTable(model[key]).ok) throw invalid('源表名不合法：不能包含引号、分号、方括号、注释符或控制字符，最多一层 schema.');
        }
    }
    model.config_mode = C.modeOf(model.config_mode);
    if (has(config, 'config_mode') && model.config_mode !== C.modeOf(base.config_mode) && !['standard', 'custom'].includes(model.config_mode)) throw invalid('config_mode 只能是 standard 或 custom');
    const oldDim = parseObject(base.dim_config, '当前 dim_config');
    const dim = has(config, 'dim_config') ? parseObject(config.dim_config, 'dim_config') : oldDim;
    for (const part of ['scdConfig', 'dwdConfig']) if (dim && dim[part] != null && !object(dim[part])) throw invalid(`${part} 必须是对象`);
    for (const scope of [dim, dim?.scdConfig]) {
        if (!scope) continue;
        for (const key of ['selectedFields', 'fieldMappings', 'derivedFields']) {
            if (scope[key] == null) continue;
            if (!Array.isArray(scope[key]) || scope[key].some(v => !object(v))) throw invalid(`${key} 必须是字段对象数组`);
            const identity = key === 'derivedFields' ? 'name' : 'targetField';
            if (scope[key].some(v => v[identity] != null && typeof v[identity] !== 'string')) throw invalid(`${key} 的字段标识必须是字符串`);
        }
    }
    const date = at.toISOString().split('T')[0];
    model.dim_config = stampFieldTimestamps(dim, oldDim, date);
    const nameCheck = validateChangeTableName(model.dim_config);
    if (!nameCheck.ok) throw invalid(nameCheck.msg);
    // 簿记由服务端维护；客户端值不参与产出，也不能任意改写已有主伴生关系的簿记。
    for (const scope of [null, 'dwdConfig']) {
        const next = scope ? model.dim_config?.[scope]?.changeTracking : model.dim_config?.changeTracking;
        const old = scope ? oldDim?.[scope]?.changeTracking : oldDim?.changeTracking;
        if (!object(next)) continue;
        delete next.companionModelId;
        if (object(old) && has(old, 'companionModelId')) next.companionModelId = old.companionModelId;
    }
    model.ods_config = has(config, 'ods_config') ? parseObject(config.ods_config, 'ods_config') : parseObject(base.ods_config, '当前 ods_config');
    if (has(config, 'ods_config')) validateOdsConfig(model.ods_config);
    else {
        // 请求没带 ods_config：校验的是库里现有的值，原因文字要说清楚，免得读成请求里发错了东西。
        try { validateOdsConfig(model.ods_config); } catch (e) {
            if (e && e.code === 'MC_SAVE_CONFIG_INVALID') throw invalid(`库里现有的 ods_config 不符合规则：${e.message}`);
            throw e;
        }
    }
    const layer = String(base.layer).toUpperCase();
    if (layer === 'ODS') {
        if (has(config, 'update_cycle') && C.normEmpty(config.update_cycle) !== C.normEmpty(base.update_cycle)) throw invalid('已注册 ODS 的 update_cycle 不可修改');
        model.update_cycle = base.update_cycle;
    } else model.update_cycle = deriveUpdateCycle(model, model.dim_config);
    let scripts, generatorId = null;
    if (model.config_mode === 'custom') scripts = validateCustomScripts(input.scripts);
    else {
        if (input.scripts !== undefined) throw invalid('标准配置由服务端生成，不接受 scripts');
        const cfg = model.dim_config;
        if (layer === 'DIM' && (!cfg?.scdConfig || ![...(cfg.scdConfig.fieldMappings || []), ...(cfg.scdConfig.derivedFields || [])].length)) throw invalid('DIM 配置不足：需要 SCD 配置与字段');
        if (layer === 'DWD' && (!cfg?.dwdConfig || ![...(cfg.selectedFields || []), ...(cfg.derivedFields || [])].length)) throw invalid('DWD 配置不足：需要 DWD 配置与字段');
        if (layer === 'ODS' && (!model.source_system || !model.source_table)) throw invalid('ODS 配置不足：需要源系统与源表');
        if (!generator) generator = createScriptGenerator();
        let generated;
        try { generated = generator.generateScripts(model, at); } catch (e) { throw invalid(`脚本生成失败：${e.message}`); }
        scripts = generated.scripts; generatorId = generated.generator;
    }
    const pkg = codec.buildPackage(model, scripts, input.origin || 'save');
    return { base, model, pkg, generator: generatorId, tableComment: model.config_mode === 'custom' ? null : (base.table_comment ?? null), at: at.toISOString() };
}
module.exports = { prepareOutput, deriveUpdateCycle, validateOdsConfig, MAX_SOURCE_COLUMNS };

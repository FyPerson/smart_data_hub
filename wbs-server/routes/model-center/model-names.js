'use strict';
// 数仓标识符规则与两个 changeTracking 位置共用，注册 / PUT / 保存的唯一实现。
const { hasControlChar } = require('./free-text');
const MODEL_TABLE_NAME_RE = /^[A-Za-z][A-Za-z0-9_]{0,127}$/;
function validateModelTableName(name) {
    return typeof name === 'string' && MODEL_TABLE_NAME_RE.test(name);
}
function validateChangeTableName(dimConfig) {
    const cts = [dimConfig?.dwdConfig?.changeTracking, dimConfig?.changeTracking];
    for (const ct of cts) {
        if (ct === null || typeof ct !== 'object' || Array.isArray(ct)) continue;
        const name = ct.changeTableName;
        if (name && !validateModelTableName(name)) return { ok: false, msg: `变更追踪表名 ${name} 不合法：仅允许字母开头、字母/数字/下划线组成` };
    }
    return { ok: true };
}

// source_table 是 BMS 源系统原始表名，允许中文等非 ASCII（业务系统真实存在中文命名表，如"内部交易客户"）。
// 因此不用 ASCII 白名单（会误伤中文表名），改为：① 黑名单拦真正破坏 SQL 结构的字符 ② SQL Server 侧用 [ ] 分隔标识符 + ]]转义 兜底。
// 拦截字符：单/双引号、分号、方括号（防闭合逃逸）、反引号、控制字符（\x00-\x1F）、注释符 --。可含单层 schema.table。
// 2026-11-29（#121 C5a / #241）：从 server.js 搬到这里供 prepare-output.js 复用；函数体不变，只加一条 hasControlChar 判定，补上原正则没覆盖的 0x7F / 0x85 / 0x2028 / 0x2029。
const SOURCE_TABLE_FORBIDDEN_RE = /['"`;\[\]]|--|[\x00-\x1F]/;
function validateSourceTable(name) {
    if (typeof name !== 'string' || !name) return { ok: false };
    if (SOURCE_TABLE_FORBIDDEN_RE.test(name)) return { ok: false };
    if (hasControlChar(name)) return { ok: false };
    const parts = name.split('.');
    if (parts.length > 2) return { ok: false };
    const table = parts.length === 2 ? parts[1] : parts[0];
    const schema = parts.length === 2 ? parts[0] : null;
    if (!table || (schema !== null && !schema)) return { ok: false }; // 空段（如 "a." / ".b" / "a..b"）
    // H0（审复审 L1）：每段 ≤128（SQL Server 标识符上限），而非仅限总长
    if (parts.some(p => p.length > 128)) return { ok: false };
    return { ok: true, schema, table };
}

// 注册 / 批量注册两个入口共用的源表名判断（2026-11-29 #121 C5a R2，codex 133 L-b）：
//   没带 / null / 空串 = 没有源表名（放行，落库为 NULL）；其它非字符串（含 false、0、数字、数组、对象）→ 'type'；
//   非空字符串过 validateSourceTable，不合法 → 'invalid'；合法 → null。
function sourceTableProblem(v) {
    if (v === undefined || v === null || v === '') return null;
    if (typeof v !== 'string') return 'type';
    return validateSourceTable(v).ok ? null : 'invalid';
}
module.exports = { validateModelTableName, validateChangeTableName, validateSourceTable, sourceTableProblem, SOURCE_TABLE_FORBIDDEN_RE };

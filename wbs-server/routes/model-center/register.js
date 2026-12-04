'use strict';

/**
 * 模型注册 / 批量注册（#121 C1b1，方案 §3.0.1 / §3.0.2 / §3.1.1，冻结记录六-2）。
 *
 * 从 server.js 的 POST /api/models 与 POST /api/models/batch 搬出来的注册逻辑，进共用写锁（server.js 的 mcWriteLock）：
 *   · 单条注册：锁内、BEGIN 之前预检（registerModelPrecheck，只读，不区分大小写）→ 事务内（registerModelTx，只写）：
 *       INSERT           无同名行 → 首写 INSERT；
 *       REPLACE          同名行已删除且不被主表「保留」→ 首写条件 DELETE（绑定预检快照）→ 清旧行的实现对象关系（purgeLinksOfModelTx，核行数）→ INSERT；
 *       EXISTS / HELD / AMBIGUOUS   不进事务、零写入（预检直接回 400 / 409 / 409）。
 *   · 批量注册：每行一次锁（逐行事务，不再是整批一个事务）；同名（不论是否删除、不区分大小写）一律拒绝，不替换。
 *
 * ⚠️ 为什么锁调用也在本文件里（而不是 server.js 路由里 mcLock(…)）：写点分类守卫（verify-model-write-classification.js）
 *   对「事务内函数」的持锁证明走同文件调用图（TX_FUNCTIONS 与它的全部调用点须同文件）——写 data_models 的 registerModelTx / registerBatchRowTx 在本文件，
 *   所以取锁的 withWriteLock 调用也放在本文件的工厂里（用 writeLock.scoped(MC_CODES) 派生，与 server.js 的 mcLock 共用同一把互斥量，错误码同为 MC_CODES）。
 *   server.js 的两个路由只做入参校验，然后调 registerModel / registerBatchRow，再 sendLockReply / respondApiError。
 *
 * 持锁代码里禁止调用会再次取锁的路由级助手（方案 §3.0.3）：implObjectsModule.purgeLinksOfModel / removeLinksForDeletedModel 内部取同一把不可重入互斥量，
 *   锁内调用会自锁 5 秒后 503；REPLACE 分支清关系用 impl-objects.js 导出的事务内层 purgeLinksOfModelTx（守卫的 LOCK_REENTRANT 规则核这一点）。
 *
 * 所有函数接收 get / all / run 参数（或经工厂注入），不自己取连接。
 */
const { MC_CODES, ApiError, runExpect, skipTxn } = require('./write-lock');
const { lockReply } = require('./lock-http');
const { writeModelChangeLog } = require('./change-log');
const { purgeLinksOfModelTx } = require('./impl-objects');

const HELD_DELETE_REASON = '主表被删除';   // 删除级联软删伴生行时写入的原因（server.js DELETE /api/models/:id）；「保留」判定的一个条件
// 预检分支名。定义在模块顶层而不在预检函数体里写字符串字面量：写点分类守卫的 PRECHECK_WRITE 硬门会把预检范围内任何以 INSERT / REPLACE 等写动词开头的字符串判红（不区分用途）。
const BRANCH = Object.freeze({ INSERT: 'INSERT', REPLACE: 'REPLACE', EXISTS: 'EXISTS', HELD: 'HELD', AMBIGUOUS: 'AMBIGUOUS' });

// ───────────────────────────── 保留判定（纯函数）─────────────────────────────
/**
 * 主表 P 当前配置推出的变更追踪伴生表名；P 未开启变更追踪（含 dim_config 为空 / 解析失败）返回 null。
 * 规则与 server.js syncCompanionTable / PUT 预检的派生逐字同口径：
 *   ct = cfg?.dwdConfig?.changeTracking || cfg?.changeTracking；ct?.enabled === true 时取 ct.changeTableName || 主表名把 _df 结尾换成 _change_di。
 */
function deriveCompanionTableName(parentRow) {
    if (!parentRow || typeof parentRow.table_name !== 'string') return null;
    let cfg = null;
    if (typeof parentRow.dim_config === 'string' && parentRow.dim_config !== '') {
        try { cfg = JSON.parse(parentRow.dim_config); } catch (_) { cfg = null; }
    }
    const ct = cfg?.dwdConfig?.changeTracking || cfg?.changeTracking;
    if (ct?.enabled !== true) return null;
    return ct.changeTableName || parentRow.table_name.replace(/_df$/, '_change_di');
}

/**
 * 已软删除的行 row 是否被主表 parentRow「保留」（方案 §3.1.1 第 250 行）：
 *   row 已删除 且 companion_of = P.id 且 delete_reason = '主表被删除' 且 P 当前配置开启变更追踪 且 P 推出的伴生名与 row.table_name 不区分大小写相同。
 *   P 自身是否已删除不参与（典型场景就是 P 被删）；P 行不存在 → 不保留。表名校验限定 ASCII，toLowerCase 比较即可。
 */
function isHeldByParent(row, parentRow) {
    if (!row || !parentRow) return false;
    if (Number(row.is_deleted) !== 1) return false;
    if (row.companion_of === null || row.companion_of === undefined || Number(row.companion_of) !== Number(parentRow.id)) return false;
    if (row.delete_reason !== HELD_DELETE_REASON) return false;
    const companionName = deriveCompanionTableName(parentRow);
    if (companionName === null || typeof row.table_name !== 'string') return false;
    return String(companionName).toLowerCase() === row.table_name.toLowerCase();
}

// ───────────────────────────── 预检（锁内、BEGIN 之前，只读）─────────────────────────────
/**
 * 单条注册 / 补录新建共用的预检：不区分大小写读同名行，判分支。只读（写点分类守卫把本函数登记为 PRECHECK_FUNCTIONS，写语句字面量 / 写助手一律判 PRECHECK_WRITE）。
 *   · 0 行 → { branch: 'INSERT' }
 *   · ≥2 行（大小写重名，生产 0 组）→ { branch: 'AMBIGUOUS', rows }
 *   · 1 行且未删除（is_deleted 不等于 1，含 NULL）→ { branch: 'EXISTS', row }
 *   · 1 行已删除、companion_of 非空、被其主表保留 → { branch: 'HELD', row, parent }
 *   · 其余已删除 → { branch: 'REPLACE', snapshot: row, parentSnap, linkCount }（期望行数在预检确定，方案 §3.0.2 第 3 条；companion_of 非空时 parentSnap = 主表的 { exists, table_name, dim_config }，条件 DELETE 一并绑定）
 */
async function registerModelPrecheck({ get, all }, tableName) {
    const rows = await all(
        'SELECT id, table_name, is_deleted, companion_of, delete_reason, config_rev FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id',
        [tableName]
    );
    if (rows.length === 0) return { branch: BRANCH.INSERT };
    if (rows.length >= 2) return { branch: BRANCH.AMBIGUOUS, rows };
    const row = rows[0];
    if (Number(row.is_deleted) !== 1) return { branch: BRANCH.EXISTS, row };
    // 主表快照（H-1）：「保留」判定读了主表 P 的 table_name / dim_config，所以 REPLACE 分支把它们一并带出，条件 DELETE 绑定它们（方案 §3.0.2：首写带全部快照条件，参与分支判定的主表快照也是预检输入）
    let parentSnap = null;
    if (row.companion_of !== null && row.companion_of !== undefined) {
        const parent = await get('SELECT id, table_name, dim_config, is_deleted FROM data_models WHERE id = ?', [row.companion_of]);
        if (isHeldByParent(row, parent)) return { branch: BRANCH.HELD, row, parent };
        parentSnap = parent ? { exists: true, table_name: parent.table_name, dim_config: parent.dim_config } : { exists: false, table_name: null, dim_config: null };
    }
    const cnt = await get('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [row.id]);
    return { branch: BRANCH.REPLACE, snapshot: row, parentSnap, linkCount: cnt ? Number(cnt.n) : 0 };
}

/**
 * 批量注册每行的预检（只读）：不区分大小写读同名行（不论是否删除）；没有 → { ok: true }；有 → { ok: false, detail }，
 *   detail 是「表名 X 已存在」+ 说明（行号前缀由路由加）。命中被主表保留的伴生行、或仅大小写不同时在后面加括号说明。
 */
async function registerBatchPrecheck({ get, all }, tableName) {
    const rows = await all('SELECT id, table_name, is_deleted, companion_of, delete_reason FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id', [tableName]);
    if (rows.length === 0) return { ok: true };
    const row = rows[0];
    let detail = `表名 ${tableName} 已存在`;
    if (Number(row.is_deleted) === 1 && row.companion_of !== null && row.companion_of !== undefined) {
        const parent = await get('SELECT id, table_name, dim_config, is_deleted FROM data_models WHERE id = ?', [row.companion_of]);
        if (isHeldByParent(row, parent)) detail += `（已删除的变更追踪表，被主表 ${parent.table_name} 保留）`;
    }
    if (row.table_name !== tableName) detail += `（与已有表名 ${row.table_name} 仅大小写不同）`;
    if (rows.length > 1) detail += `（库内有 ${rows.length} 条仅大小写不同的同名记录）`;
    return { ok: false, detail };
}

// ───────────────────────────── 事务内函数（只写，只在共用写锁的事务体里被调用）─────────────────────────────
/**
 * 单条注册的事务体：pre 是 registerModelPrecheck 返回的 INSERT / REPLACE 分支结果，f 是已在锁外整理好的字段。
 * 返回 { id } 成功；{ conflict: true } = REPLACE 的条件 DELETE 落空（锁全覆盖后不可达，作兜底；此时事务内尚无写入，随 COMMIT 结束后由调用方回 409）。
 * 抛出 → 整个事务回滚（INSERT 抛错 / 行数不符 MC_INVARIANT / 变更日志失败）。
 */
async function registerModelTx(run, pre, f) {
    if (pre.branch === BRANCH.REPLACE) {
        const s = pre.snapshot;
        const ps = pre.parentSnap || { exists: false, table_name: null, dim_config: null };   // companion_of 为空时没有主表快照：p.id = NULL 的计数恒为 0，期望 0，自然成立
        const pExp = ps.exists ? 1 : 0;
        // mc-write: register-replace-delete
        const del = await run(
            `DELETE FROM data_models
              WHERE id = ? AND is_deleted = 1 AND table_name = ? AND companion_of IS ? AND delete_reason IS ? AND config_rev IS ?
                AND (SELECT COUNT(*) FROM data_models p WHERE p.id = ?) = ?
                AND (SELECT COUNT(*) FROM data_models p WHERE p.id = ? AND p.table_name IS ? AND p.dim_config IS ?) = ?`,
            [s.id, s.table_name, s.companion_of, s.delete_reason, s.config_rev, s.companion_of, pExp, s.companion_of, ps.table_name, ps.dim_config, pExp]
        );
        if (!del || del.changes === 0) return { conflict: true };
        if (del.changes !== 1) throw new ApiError(500, 'MC_INVARIANT', `内部不变量被破坏：期望该写语句影响 1 行，实际 ${del.changes} 行（有锁外写入）`);
        if (pre.linkCount > 0) {
            // 旧行已物理删除：清掉指向它的实现对象关系（data_models 是 AUTOINCREMENT，id 不复用，残留关系只是指向不存在的模型）；行数须等于预检读到的关系数
            const purged = await purgeLinksOfModelTx(run, s.id);
            if (!purged || purged.changes !== pre.linkCount) {
                throw new ApiError(500, 'MC_INVARIANT', `内部不变量被破坏：期望清除旧模型 ${s.id} 的 ${pre.linkCount} 条实现对象关系，实际 ${purged ? purged.changes : '未知'} 条（有锁外写入）`);
            }
        }
    }
    // mc-write: register-insert
    const ins = await runExpect(run, `
        INSERT INTO data_models
        (layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, source_system, source_table, model_type, category, status, created_by_id, dim_config, config_mode, design_notes, impl_note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'CREATED', ?, ?, ?, ?, ?)
    `, [f.layer, f.domain, f.table_name, f.table_comment, f.tech_owner, f.biz_owner, f.update_cycle, f.source_system || null, f.source_table || null, f.model_type || 'TABLE', f.category, f.created_by_id, f.dim_config_json, f.config_mode, f.design_notes || null, f.impl_note || null], 1);
    const newId = ins.lastID;
    await writeModelChangeLog(run, {
        modelId: newId,
        modelName: f.table_name,
        action: 'CREATE',
        changeType: f.change_type,
        beforeValue: null,
        afterValue: {
            layer: f.layer, domain: f.domain, table_name: f.table_name, table_comment: f.table_comment,
            tech_owner: f.tech_owner, biz_owner: f.biz_owner, update_cycle: f.update_cycle,
            source_system: f.source_system, source_table: f.source_table,
            model_type: f.model_type || 'TABLE',
            category: f.category,
            dim_config: f.dim_config
        },
        changeSummary: '创建模型',
        operatorId: f.created_by_id,
        operatorName: f.operator_name
    });
    return { id: newId };
}

/** 批量注册一行的事务体：13 列 INSERT（行数核对 1），不写变更日志（现状：批量导入从来不写 model_change_logs） */
async function registerBatchRowTx(run, params) {
    // mc-write: register-batch-insert
    await runExpect(run, `
        INSERT INTO data_models
        (layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, source_system, source_table, model_type, status, impl_note, design_notes)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, params, 1);
}

/** 批量注册一行的绑定参数（纯函数，在锁外构造：m.layer 不是字符串时在这里抛，不会在事务里抛） */
function buildBatchRowParams(m) {
    return [
        m.layer.toUpperCase(),
        m.domain || null,
        m.table_name,
        m.table_comment || null,
        m.tech_owner || null,
        m.biz_owner || null,
        m.update_cycle || null,
        m.source_system || null,
        m.source_table || null,
        m.model_type || 'TABLE',
        'CREATED',  // 批量导入的模型默认为 CREATED 状态，忽略用户输入
        m.impl_note || null,     // #77 C2a：批量导入补齐 impl_note / design_notes（B 类字段，空即 NULL）
        m.design_notes || null
    ];
}

// ───────────────────────────── 工厂：取锁 + 预检 + 事务体 ─────────────────────────────
/**
 * deps: { writeLock（server.js 的 mcWriteLock，createWriteLock 的返回值）, get, all, run（均为 Promise 风格、走主库共享连接）, logger }
 * 返回 { registerModel, registerBatchRow }：
 *   registerModel(input)   → 返回 lockReply（锁内回复，调用方锁后 sendLockReply）；锁 / 事务 / 数据库错误向上抛（调用方 respondApiError 或自己的 500 处理）。
 *   registerBatchRow(m)    → 返回 { ok: true } | { ok: false, detail }；同上，异常向上抛（调用方记入该行 errors）。
 */
function createRegister(deps) {
    const { writeLock, get, all, run, logger } = deps || {};
    for (const [k, v] of Object.entries({ writeLock, get, all, run, logger })) {
        if (!v) throw new Error(`register：缺少依赖 ${k}`);
    }
    if (typeof writeLock.scoped !== 'function') throw new Error('register：writeLock 必须是 createWriteLock 的返回对象');
    // 与 server.js 的 mcLock 同一把互斥量（writeLock.scoped 派生）；写点分类守卫按「const X = <任意>.scoped(…) 的绑定标识符」识别锁函数
    const withWriteLock = writeLock.scoped(MC_CODES, { logTag: 'mc-write' });

    async function registerModel(input) {
        const f = input.fields;
        let replaced = null;   // REPLACE 分支成功后记下旧 / 新 id，日志在锁返回（COMMIT 成功）之后再打——COMMIT 失败（如 MC_TX_LOST）时不留「已物理删除」的误导日志；回复体不因此多字段
        const out = await withWriteLock('register', true, async (pre) => {
            const r = await registerModelTx(run, pre, f);
            if (r.conflict) return lockReply(409, { error: '同名记录已变化，请重试', code: 'MC_REGISTER_CONFLICT' });
            if (pre.branch === BRANCH.REPLACE) replaced = { oldId: pre.snapshot.id, oldName: pre.snapshot.table_name, newId: r.id };
            return lockReply(200, { id: r.id, message: '模型注册成功' });
        }, async () => {
            const pre = await registerModelPrecheck({ get, all }, f.table_name);
            if (pre.branch === BRANCH.EXISTS) return skipTxn(lockReply(400, { error: '该表名已存在' }));
            if (pre.branch === BRANCH.HELD) {
                return skipTxn(lockReply(409, {
                    error: `表名 ${f.table_name} 是主表 ${pre.parent.table_name}（id ${pre.parent.id}）的变更追踪表，已随主表删除并被保留；请恢复主表 ${pre.parent.table_name}，或换一个表名`,
                    code: 'NAME_HELD_BY_COMPANION',
                    held_by: { id: pre.parent.id, table_name: pre.parent.table_name }
                }));
            }
            if (pre.branch === BRANCH.AMBIGUOUS) {
                return skipTxn(lockReply(409, {
                    error: `表名 ${f.table_name} 与库内 ${pre.rows.length} 条仅大小写不同的记录冲突，请联系管理员处理`,
                    code: 'MC_NAME_AMBIGUOUS',
                    rows: pre.rows.map((x) => ({ id: x.id, table_name: x.table_name, is_deleted: x.is_deleted }))
                }));
            }
            return pre;
        });
        if (replaced && out && out.status === 200) logger.info(`同名重注册：已物理删除软删除的旧模型 id=${replaced.oldId}（${replaced.oldName}），新模型 id=${replaced.newId}`);
        return out;
    }

    async function registerBatchRow(m) {
        let params;
        try { params = buildBatchRowParams(m); } catch (e) { return { ok: false, detail: e.message }; }   // 与原行为同文案：原来在行 try 里抛出，记入该行错误
        return withWriteLock('register-batch', true, async () => {
            await registerBatchRowTx(run, params);
            return { ok: true };
        }, async () => {
            const pre = await registerBatchPrecheck({ get, all }, m.table_name);
            if (!pre.ok) return skipTxn(pre);
            return pre;
        });
    }

    /**
     * GET /api/models/check 用：名字能不能注册（与注册预检同口径，只读，锁外读即可，不取锁）。
     * 不可注册 → exists: true：活跃同名（含大小写变体）EXISTS、被主表保留的已删伴生名 HELD（追加 reason: 'HELD' 与 held_by）、大小写重名多行 AMBIGUOUS（追加 reason: 'AMBIGUOUS'）；
     * 无同名行 / 已删且不被保留（注册会替换）→ exists: false。`exists` 语义不变，只追加字段，前端只读 data.exists。
     */
    async function checkName(name) {
        const pre = await registerModelPrecheck({ get, all }, name);
        if (pre.branch === BRANCH.EXISTS) return { exists: true };
        if (pre.branch === BRANCH.HELD) return { exists: true, reason: 'HELD', held_by: { id: pre.parent.id, table_name: pre.parent.table_name } };
        if (pre.branch === BRANCH.AMBIGUOUS) return { exists: true, reason: 'AMBIGUOUS' };
        return { exists: false };
    }

    return { registerModel, registerBatchRow, checkName };
}

// 不导出 registerModelTx / registerBatchRowTx：写点分类守卫的 TX_FUNCTIONS 禁止事务内函数被当作值引用（导出也算），它们只能经 createRegister 的锁回调被调用。
module.exports = {
    createRegister,
    registerModelPrecheck, registerBatchPrecheck,
    deriveCompanionTableName, isHeldByParent, buildBatchRowParams,
    BRANCH, HELD_DELETE_REASON,
};

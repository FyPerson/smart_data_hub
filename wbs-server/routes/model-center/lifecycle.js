'use strict';

/**
 * 模型删除 / 恢复 / 版本保存（#121 C1b2 / C1c3 / C1c4，方案 §3.0.1 / §3.0.2 / §3.0.3 / §3.1 / §3.1.1，冻结记录十一 C1b2 行）。
 *
 * 从 server.js 的 DELETE /api/models/:id 与 POST /api/models/:id/restore（及 utils/model-restore.js）搬出来的生命周期逻辑，进共用写锁（server.js 的 mcWriteLock）：
 *   · 删除：锁内 BEGIN 之前预检（只读：404 / 403 / 伴生目标 409 / 活跃伴生数 N / 要清的关系数 L）→
 *       事务内（deleteModelTx，只写）：首写条件软删主表 → 级联软删活跃伴生行（期望 N 行）→ 清关系（期望 L 行）→ DELETE 日志；单事务。
 *       「删伴生后回写主表并增版」写点随之删除（目标是伴生表时预检直接 409 COMPANION_MANAGED_BY_PARENT，零写入）。
 *   · 恢复：锁内预检（restoreModelPrecheck，只读：404 / 已恢复 200 / 伴生目标 409 / 同名活跃 409 / 预期伴生行判定）→
 *       事务内（restoreModelTx，只写）：首写条件恢复主表（恒增版，条件绑定全部参与判定的快照）→ 清主表残留关系 →
 *       按预期伴生行情形：PARENT_ONLY（只恢复主表）/ RESTORE_COMPANION（同事务恢复被主表保留的伴生行）/ CREATE_COMPANION（同事务新建伴生行）→
 *       主表簿记回写 companionModelId → RESTORE 日志（主表 + 伴生行）。方案 §3.1.1「主表 P 恢复」五行逐行落地。
 *
 * ⚠️ 为什么锁调用也在本文件里：与 register.js 同构——写点分类守卫对「事务内函数」的持锁证明走同文件调用图（TX_FUNCTIONS 与它的全部调用点须同文件），
 *   所以取锁的 withWriteLock 调用放在本文件的工厂里（用 writeLock.scoped(MC_CODES) 派生，与 server.js 的 mcLock 共用同一把互斥量，错误码同为 MC_CODES）。
 *   server.js 的两个路由只做入参校验，然后调 deleteModel / restoreModel，再 sendLockReply / respondApiError。
 *   事务内函数按守卫规则不导出（不得当值引用）；新增保存同样由本工厂取共用写锁、直接调用同文件的 saveVersionTx / appendVersionTx。
 *   保存与恢复直接共用三个伴生 TX；purge-account 的 SQL 从 impl-objects 移到本工厂，保存直接调用 TX，旧内部 API 仅委托取锁包装。
 *
 * 持锁代码里禁止调用会再次取锁的路由级助手（方案 §3.0.3）：implObjectsModule.purgeLinksOfModel / removeLinksForDeletedModel 内部取同一把不可重入互斥量；
 *   本文件清实现对象关系只用 impl-objects.js 导出的事务内层 purgeLinksOfModelTx / removeLinksForDeletedModelTx（守卫的 LOCK_REENTRANT 规则核这一点）。
 *
 * 条件写绑定参与分支判定的全部快照（codex 70 H-1 教训）：预检读了哪些行做判定，就把哪些行的快照写进首条条件写——
 *   删除：主表的 config_rev / 权限判定输入（tech_owner / created_by_id）/ 活跃伴生数 N / 关系数 L / 主表的伴生归属与删除态（companion_of IS NULL、未删除）/
 *   恢复：主表的 config_rev / table_name / dim_config / 复制给伴生行的列（status / layer / domain / table_comment / tech_owner / biz_owner）/ 关系数 LP /
 *         预期伴生名上的行数（0 或 1）/ 被保留伴生行的快照与关系数。
 *
 * get / all / run 经工厂注入；仅 purge-account 递增助手使用共享 writeLock.boundDb，不创建连接。
 */
const { MC_CODES, IMPL_CODES, ApiError, runExpect, skipTxn } = require('./write-lock');
const { lockReply } = require('./lock-http');
const { writeModelChangeLog } = require('./change-log');
const { stripControlChars } = require('./free-text');
const { CONFIG_REV_BUMP_SQL, bumpConfigRev } = require('./config-rev');
const { purgeLinksOfModelTx, removeLinksForDeletedModelTx } = require('./impl-objects');
const { deriveCompanionTableName, isHeldByParent, HELD_DELETE_REASON } = require('./register');
const versionCodec = require('./version-codec');
const { prepareOutput } = require('./prepare-output');
const { MODEL_SNAPSHOT_SQL, VERSION_SNAPSHOT_SQL, readSaveModel, readSavePackage, COMPANION_ROW_SQL, OWNER_STATE_SQL, TARGET_LINKS_SQL, SAVE_COMPANION_STATE_SQL, INFO_PARENT_SQL, INFO_CHILDREN_SQL } = require('./save-snapshots');
const { companionSavePrecheck, KIND } = require('./companion-plan');
const { INFO_LABELS, prepareInfo, staleInfoValues, infoSummary } = require('./info-fields');

// 恢复主表时的伴生行情形（方案 §3.1.1「主表 P 恢复」）。定义在模块顶层而不在预检函数体里写字符串字面量：
//   写点分类守卫的 PRECHECK_WRITE 硬门会把预检范围内任何以 INSERT / UPDATE / DELETE / REPLACE 开头的字符串判红（不区分用途）。
const COMPANION_BRANCH = Object.freeze({ PARENT_ONLY: 'PARENT_ONLY', RESTORE_COMPANION: 'RESTORE_COMPANION', CREATE_COMPANION: 'CREATE_COMPANION' });
const COMPANION_ACTION = Object.freeze({ none: 'none', restored: 'restored', created: 'created' });
const COMPANION_MANAGED_CODE = 'COMPANION_MANAGED_BY_PARENT';
const COMPANION_SUFFIX = ' - 变更追踪';

const nz = (v) => (v === undefined ? null : v);
const isNonNull = (v) => v !== null && v !== undefined;
/** 内部不变量被破坏：行数与预检读到的期望不符（只可能来自绕过这把锁的写入）→ 500 MC_INVARIANT，由 withWriteLock 整体 ROLLBACK */
const invariantError = (what, expected, actual) => new ApiError(500, 'MC_INVARIANT', `内部不变量被破坏：期望${what} ${expected} 行，实际 ${actual === undefined || actual === null ? '未知' : actual} 行（有锁外写入）`);
/** 伴生表的 dim_config：与 server.js syncCompanionTable 的 companionConfig 同形（键序不变） */
const companionConfigOf = (parent) => JSON.stringify({ configType: 'DWD_COMPANION', parentModelId: parent.id, parentTableName: parent.table_name });
/** 伴生行状态（方案 §3.1 第 243 行）：取主表状态，但主表为 ONLINE 时取 DEVELOPING */
const companionStatusOf = (parent) => (parent.status === 'ONLINE' ? 'DEVELOPING' : parent.status);
/** 伴生表的表描述：主表描述去掉控制字符（连续的各换一个空格，主表存量的多行值不能原样同步进伴生行；主表自己的值不动）+ 后缀 */
const companionCommentOf = parent => stripControlChars(parent.table_comment || '') + COMPANION_SUFFIX;
const companionMetaOf = parent => ({ table_comment: companionCommentOf(parent), tech_owner: nz(parent.tech_owner), domain: nz(parent.domain), dim_config: companionConfigOf(parent) });

// 信息编辑与保存共用同一个四列条件写；不改变归属 / 名称 / 状态 / 上线信息。
async function syncCompanionMetadataTx(run, get, row, parent) {
    const meta = companionMetaOf(parent);
    if (Object.keys(meta).some(k => nz(row[k]) !== meta[k])) {
        // mc-write: save-companion-meta
        await runExpect(run, `UPDATE data_models SET table_comment = ?, tech_owner = ?, domain = ?, dim_config = ?, updated_at = datetime('now', 'localtime')
                    WHERE id = ? AND companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL) AND ${COMPANION_ROW_SQL} IS ?`,
        [meta.table_comment, meta.tech_owner, meta.domain, meta.dim_config, row.id, parent.id, JSON.stringify(row)], 1);
    }
    const after = await get('SELECT * FROM data_models WHERE id = ?', [row.id]);
    for (const [key, value] of Object.entries({ ...row, ...meta })) {
        if (key !== 'updated_at' && (!after || nz(after[key]) !== nz(value))) throw new ApiError(500, 'MC_INVARIANT', '伴生元信息实际落库结果不一致，已回滚');
    }
    return after;
}

async function infoModelPrecheck({ get, canEditModel }, input) {
    const raw = await get(`SELECT *, ${INFO_PARENT_SQL} AS info_snapshot FROM data_models WHERE id = ?`, [input.id]);
    if (!raw || Number(raw.is_deleted) === 1) return skipTxn(lockReply(404, { error: '模型不存在', code: 'MC_MODEL_NOT_FOUND' }));
    const { info_snapshot: snapshot, ...model } = raw;
    if (input.user?.role === 'viewer' || !canEditModel(input.user, model)) return skipTxn(lockReply(403, { error: '权限不足：只有技术负责人、创建者或管理员可以编辑信息', code: 'MC_INFO_FORBIDDEN' }));
    if (input.patch.expected_config_rev !== undefined && input.patch.expected_config_rev !== model.config_rev) return skipTxn(lockReply(409, { error: '配置版本已变化，请刷新后重试', code: 'CONFIG_REV_STALE', current_config_rev: model.config_rev }));
    const info = prepareInfo(model, input.patch);
    const stale = staleInfoValues(model, input.patch);
    if (stale) return skipTxn(lockReply(409, { error: `这些信息已被别人修改：${stale.fields.map(k => INFO_LABELS[k]).join('、')}`, code: 'MC_INFO_VALUE_STALE', fields: stale.fields, current_values: stale.current_values }));
    if (!info.changed.length) return skipTxn(lockReply(200, { message: '模型更新成功', noChange: true }));
    const sync = model.companion_of == null ? 1 : 0;
    const state = sync ? await get(`SELECT ${INFO_CHILDREN_SQL} AS snapshot`, [model.id]) : { snapshot: '[]' };
    return { model, snapshot, info, sync, childSnapshot: state.snapshot, children: JSON.parse(state.snapshot) };
}

async function updateInfoTx(run, get, pre, input) {
    const m = pre.model, v = pre.info.values;
    // mc-write: model-info-update
    const first = await run(`UPDATE data_models SET table_comment = ?, tech_owner = ?, biz_owner = ?, model_type = ?, category = ?, impl_note = ?, design_notes = ?, domain = ?, grain_note = ?, pk_note = ?, scope_note = ?, updated_at = datetime('now', 'localtime')
        WHERE id = ? AND (is_deleted = 0 OR is_deleted IS NULL) AND ${INFO_PARENT_SQL} IS ? AND (? = 0 OR ${INFO_CHILDREN_SQL} IS ?)`,
    [v.table_comment, v.tech_owner, v.biz_owner, v.model_type, v.category, v.impl_note, v.design_notes, v.domain, v.grain_note, v.pk_note, v.scope_note, m.id, pre.snapshot, pre.sync, m.id, pre.childSnapshot]);
    if (!first || first.changes === 0) return { conflict: true };
    if (first.changes !== 1) throw invariantError('编辑主表信息', 1, first.changes);
    const parent = { ...m, ...v };
    for (const row of pre.children) await syncCompanionMetadataTx(run, get, row, parent);
    const after = await get('SELECT * FROM data_models WHERE id = ?', [m.id]);
    for (const [key, expected] of Object.entries(parent)) {
        if (key !== 'updated_at' && (!after || nz(after[key]) !== nz(expected))) throw new ApiError(500, 'MC_INVARIANT', '模型信息实际落库结果不一致，已回滚');
    }
    if (pre.sync) {
        const state = await get(`SELECT ${INFO_CHILDREN_SQL} AS snapshot`, [m.id]), children = JSON.parse(state.snapshot);
        if (children.length !== pre.children.length) throw invariantError('复核活跃伴生集合', pre.children.length, children.length);
        for (let i = 0; i < children.length; i++) for (const [key, value] of Object.entries({ ...pre.children[i], ...companionMetaOf(parent) })) {
            if (key !== 'updated_at' && nz(children[i][key]) !== nz(value)) throw new ApiError(500, 'MC_INVARIANT', '伴生元信息最终回读不一致，已回滚');
        }
    }
    await writeModelChangeLog(run, { modelId: m.id, modelName: m.table_name, action: 'UPDATE', changeType: 'basic_info', beforeValue: m, afterValue: after, changeSummary: infoSummary(m, after), operatorId: input.user.id, operatorName: input.userName });
    return { model: after };
}

// ───────────────────────────── 预检（锁内、BEGIN 之前，只读）─────────────────────────────
/** 伴生目标 409 的文案（删除 / 恢复共用）：主表行读一次取表名，读不到就只写 id */
async function companionManagedReply({ get }, companionOf, verb) {
    const parent = await get('SELECT id, table_name FROM data_models WHERE id = ?', [companionOf]);
    const label = parent && parent.table_name ? `主表 ${parent.table_name}（id ${companionOf}）` : `主表（id ${companionOf}）`;
    const msg = `该表是${label}的变更追踪表，随主表删除与恢复，不能单独${verb}`;
    // 对外保留 error 和 message 同文，兼容两种读取方式。
    return skipTxn(lockReply(409, { error: msg, message: msg, code: COMPANION_MANAGED_CODE, parent_model_id: companionOf }));
}

/**
 * 删除的预检（只读；写点分类守卫登记为 PRECHECK_FUNCTIONS）：
 *   · 读模型（活跃）→ 404「模型不存在或已删除」；权限（admin / publisher 免检，其余 canEditModel）→ 403；
 *   · 目标是伴生表（companion_of 非空）→ 409 COMPANION_MANAGED_BY_PARENT；
 *   · 否则返回 { model, activeCompanions: N, linkCount: L }。N = companion_of = P 且未删除的行数；L = 主表与其全部伴生行（不论删除态）的实现对象关系数（与事务内清关系的 SQL 同口径）。
 */
async function deleteModelPrecheck({ get, canEditModel }, input) {
    const model = await get('SELECT * FROM data_models WHERE id = ? AND (is_deleted = 0 OR is_deleted IS NULL)', [input.id]);
    if (!model) return skipTxn(lockReply(404, { error: '模型不存在或已删除' }));
    const role = input.user && input.user.role;
    // 权限检查：admin/publisher 可删任意模型；其他用户需为创建者或技术负责人
    if (role !== 'admin' && role !== 'publisher') {
        if (!canEditModel(input.user, model)) return skipTxn(lockReply(403, { error: '权限不足：只有技术负责人或创建者可以删除此模型' }));
    }
    if (isNonNull(model.companion_of)) return companionManagedReply({ get }, model.companion_of, '删除');
    const n = await get('SELECT COUNT(*) AS n FROM data_models WHERE companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL)', [model.id]);
    const l = await get('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ? OR model_id IN (SELECT id FROM data_models WHERE companion_of = ?)', [model.id, model.id]);
    return { model, activeCompanions: n ? Number(n.n) : 0, linkCount: l ? Number(l.n) : 0 };
}

/**
 * 恢复的预检（只读；写点分类守卫登记为 PRECHECK_FUNCTIONS）：
 *   1. 读 P：无 → 404 MODEL_NOT_FOUND；P 是伴生表（不论删除态）→ 409 COMPANION_MANAGED_BY_PARENT（C1f2 B3：先于 already_restored 判）；未删除 → 200 already_restored（零写入）；
 *   2. P 同名活跃（不区分大小写，排除自身）→ 409 MODEL_NAME_CONFLICT；
 *   3. 预期伴生名 E = deriveCompanionTableName(P)；E 为空，或与 P 自身表名不区分大小写相同（历史同步路径遇此跳过）→ 只恢复 P；
 *   4. E 非空：按 E（不区分大小写）读行——≥2 行 409 MC_NAME_AMBIGUOUS；1 行未删除 409 MODEL_NAME_CONFLICT；1 行已删除且被 P 保留 → RESTORE_COMPANION；
 *      1 行已删除但不被 P 保留 409 MC_COMPANION_NAME_BLOCKED；0 行 → CREATE_COMPANION（C1f2 B2：P 不是 DWD 时改为只恢复 P，不新建；被保留的已删伴生行不论分层照常恢复）；
 *   5. 带出 P 快照、P 自己的关系数 LP、被保留伴生行快照与其关系数。
 */
async function restoreModelPrecheck({ get, all }, modelId) {
    const parent = await get('SELECT * FROM data_models WHERE id = ?', [modelId]);
    if (!parent) return skipTxn(lockReply(404, { error: '模型不存在', code: 'MODEL_NOT_FOUND' }));
    // C1f2 B3：伴生目标（companion_of 非空）的检查放在存在性检查之后、already_restored 之前——活跃的或已删的伴生行都回 409 COMPANION_MANAGED_BY_PARENT（伴生随主表恢复，不能单独恢复）；
    //   独立主表重复恢复仍走下面的 200 幂等。
    if (isNonNull(parent.companion_of)) return companionManagedReply({ get }, parent.companion_of, '恢复');
    if (Number(parent.is_deleted) !== 1) {
        return skipTxn(lockReply(200, { id: parent.id, table_name: parent.table_name, restored: false, already_restored: true, message: '模型已处于恢复状态' }));
    }
    const conflict = await get(
        `SELECT id FROM data_models
          WHERE table_name = ? COLLATE NOCASE AND id != ?
            AND (is_deleted = 0 OR is_deleted IS NULL)
          LIMIT 1`,
        [parent.table_name, parent.id]
    );
    if (conflict) return skipTxn(lockReply(409, { error: `同名活跃模型已存在（ID ${conflict.id}），无法恢复`, code: 'MODEL_NAME_CONFLICT' }));

    // C1f2 B2（续修 MED-3 口径）：非 DWD 主表只禁止「新建伴生」（与保存只维护 DWD 伴生同口径，companion-plan.js 首行：layer 经 toUpperCase() 不是 DWD 一律不处理伴生）。
    //   非 DWD（ODS / DIM / 空 layer）主表即使 dim_config 里 changeTracking.enabled = true，恢复时也不新建伴生行——否则会造出一个之后保存不再维护、上线却被一并置 ONLINE 的伴生行。
    //   但删除时被级联软删、现仍被 P 保留的伴生行照常随 P 恢复（恢复 = 回到删除前状态），所以非 DWD 仍推伴生名并定位，只在「预期名上没有任何行（本应新建）」时改为只恢复 P。
    //   本机库 layer 存小写（dwd / ods），所以先 toUpperCase() 再比。
    const isDwd = String(parent.layer).toUpperCase() === 'DWD';
    const derived = deriveCompanionTableName(parent);
    const expectedName = derived === null || derived === undefined || derived === '' ? null : String(derived);
    let branch = COMPANION_BRANCH.PARENT_ONLY;
    let companion = null;
    let companionLinks = 0;
    let expectedRows = 0;
    // 「预期伴生名与 P 自身表名不区分大小写相同 → 只恢复 P」是有意保留的短路（codex 73 M-1 经主会话驳回），三条理由：
    //   ① 配置可达：PUT 预检（server.js 8213–8217 一带）只拦「PUT 开启追踪」，注册不经伴生同步，历史数据里也可能有这样的 P，所以 dim_config 可以推出与自身同名的伴生名；
    //   ② 保留历史恢复的跳过口径；C1c4 的新保存会前置400拒绝主伴同名，不改变历史 P 的恢复资格；
    //   ③ 改成 409 会让这样的 P 永久无法恢复（它的预期伴生名恒等于自己的名字，没有任何办法让「预期名上无行」成立）。
    if (expectedName !== null && expectedName.toLowerCase() !== String(parent.table_name).toLowerCase()) {
        const rows = await all(
            'SELECT id, table_name, is_deleted, companion_of, delete_reason, config_rev FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id',
            [expectedName]
        );
        if (rows.length >= 2) {
            return skipTxn(lockReply(409, {
                error: `预期的变更追踪表名 ${expectedName} 与库内 ${rows.length} 条仅大小写不同的记录冲突，请联系管理员处理`,
                code: 'MC_NAME_AMBIGUOUS',
                rows: rows.map((x) => ({ id: x.id, table_name: x.table_name, is_deleted: x.is_deleted }))
            }));
        }
        if (rows.length === 1) {
            const row = rows[0];
            if (Number(row.is_deleted) !== 1) {
                return skipTxn(lockReply(409, { error: `预期的变更追踪表名 ${expectedName} 上已有未删除的模型（id ${row.id}），无法恢复`, code: 'MODEL_NAME_CONFLICT' }));
            }
            if (!isHeldByParent(row, parent)) {
                const who = isNonNull(row.companion_of) ? `所属主表 id ${row.companion_of}` : '非伴生记录';
                return skipTxn(lockReply(409, {
                    error: `预期的变更追踪表名 ${expectedName} 被另一条已删除记录占用（id ${row.id}，${who}，删除原因：${row.delete_reason === null || row.delete_reason === undefined ? '无' : row.delete_reason}），请管理员先处理该行`,
                    code: 'MC_COMPANION_NAME_BLOCKED',
                    blocked_by: { id: row.id, table_name: row.table_name, companion_of: nz(row.companion_of), delete_reason: nz(row.delete_reason) }
                }));
            }
            branch = COMPANION_BRANCH.RESTORE_COMPANION;
            companion = row;
            expectedRows = 1;
            const cl = await get('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [row.id]);
            companionLinks = cl ? Number(cl.n) : 0;
        } else if (isDwd) {
            branch = COMPANION_BRANCH.CREATE_COMPANION;
            expectedRows = 0;
        }   // 非 DWD 且预期名上没有行：本应新建伴生，改为只恢复 P（branch 保持 PARENT_ONLY，不绑预期名上的行数）
    }
    const pl = await get('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [parent.id]);
    return { branch, parent, expectedName: branch === COMPANION_BRANCH.PARENT_ONLY ? null : expectedName, expectedRows, companion, companionLinks, parentLinks: pl ? Number(pl.n) : 0 };
}

// ───────────────────────────── 事务内函数（只写，只在共用写锁的事务体里被调用）─────────────────────────────
/**
 * 事务体绑定删除预检读到的模型、活跃伴生和关系数。
 * 返回 { ok: true }。{ conflict: true } 表示预检读到的主表、权限输入、伴生数或关系数发生变化，首条条件写落空，提交空事务后回复 409。
 * 抛出 → 整个事务回滚（级联 / 清关系行数不符 MC_INVARIANT、数据库错误、变更日志失败）。
 */
async function deleteModelTx(run, pre, input) {
    const m = pre.model;
    // mc-write: delete-parent-softdelete
    const first = await run(
        `UPDATE data_models
            SET is_deleted = 1, deleted_at = datetime('now', 'localtime'), deleted_by = ?, delete_reason = ?
          WHERE id = ? AND (is_deleted = 0 OR is_deleted IS NULL) AND companion_of IS NULL AND config_rev IS ?
            AND tech_owner IS ? AND created_by_id IS ?
            AND (SELECT COUNT(*) FROM data_models c WHERE c.companion_of = ? AND (c.is_deleted = 0 OR c.is_deleted IS NULL)) = ?
            AND (SELECT COUNT(*) FROM model_impl_links WHERE model_id = ? OR model_id IN (SELECT id FROM data_models WHERE companion_of = ?)) = ?`,
        [input.user.id, input.reason || null, m.id, nz(m.config_rev), nz(m.tech_owner), nz(m.created_by_id), m.id, pre.activeCompanions, m.id, m.id, pre.linkCount]
    );
    if (!first || first.changes === 0) return { conflict: true };
    if (first.changes !== 1) throw invariantError('软删主表', 1, first.changes);
    // 级联软删活跃伴生行：期望 N 行（N = 0 时 runExpect 不发语句）
    // mc-write: delete-companion-cascade
    await runExpect(run, `UPDATE data_models SET is_deleted = 1, deleted_at = datetime('now', 'localtime'), deleted_by = ?, delete_reason = ?
                           WHERE companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL)`, [input.user.id, HELD_DELETE_REASON, m.id], pre.activeCompanions);
    if (pre.linkCount > 0) {
        // 主表与伴生行已在本事务里软删：清掉它们的实现对象关系（不删对象）；行数须等于预检读到的关系数
        const cleared = await removeLinksForDeletedModelTx(run, m.id);
        if (!cleared || cleared.changes !== pre.linkCount) throw invariantError(`清除模型 ${m.id} 及其伴生行的实现对象关系`, pre.linkCount, cleared && cleared.changes);
    }
    await writeModelChangeLog(run, {
        modelId: m.id,
        modelName: m.table_name,
        action: 'DELETE',
        changeType: 'full_delete',
        beforeValue: m,
        afterValue: null,
        changeSummary: input.reason ? `删除模型: ${input.reason}` : '删除模型',
        operatorId: input.user.id,
        operatorName: input.userName
    });
    return { ok: true };
}

/**
 * 同事务恢复被主表保留的伴生行（方案 §3.1.1「预期伴生行被 P 保留」）：条件 UPDATE 绑定预检读到的该行快照（is_deleted / 表名 / companion_of / delete_reason / config_rev），
 * 期望 1 行；linkCount > 0 时清该行残留的实现对象关系（行数恰为 linkCount）。
 * 取值与 server.js syncCompanionTable 的 companion-restore 逐字同口径：companion_of = 主表、dim_config = companionConfig、config_mode = 'companion'、
 *   table_comment = 主表注释（控制字符换成空格，见 companionCommentOf）+ ' - 变更追踪'、tech_owner / domain / layer 取主表；新增 status（按 §3.1：取主表状态，主表为 ONLINE 时取 DEVELOPING，由调用方算好传入）。
 * 保存传 guard，原子绑定完整目标和原父保留资格，并要求目标自己没有任何伴生行（C1f2 MED-1 NOT EXISTS 兜底；主表恢复路径无 guard，行为不变），严格清预检关系。恢复时清空伴生行独立包指针与上线信息，历史版本行保留；不增伴生行版本。
 */
async function restoreCompanionRowTx(run, get, { row, parent, status, linkCount, guard = null }) {
    const before = await get('SELECT * FROM data_models WHERE id = ?', [row.id]);
    // mc-write: restore-companion-row
    await runExpect(run, `UPDATE data_models SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, delete_reason = NULL,
                           companion_of = ?, dim_config = ?, config_mode = 'companion', table_comment = ?,
                           tech_owner = ?, domain = ?, layer = ?, status = ?, current_package_id = NULL,
                           online_rev = NULL, online_package_id = NULL, online_at = NULL, online_by = NULL, updated_at = datetime('now', 'localtime')
                           WHERE id = ? AND is_deleted = 1 AND table_name IS ? AND companion_of IS ? AND delete_reason IS ? AND config_rev IS ?
                             AND (? = 0 OR (${COMPANION_ROW_SQL} IS ? AND ${OWNER_STATE_SQL} IS ?
                               AND NOT EXISTS (SELECT 1 FROM data_models c WHERE c.companion_of = data_models.id)))`,
    [parent.id, companionConfigOf(parent), companionCommentOf(parent), nz(parent.tech_owner), nz(parent.domain), nz(parent.layer), nz(status),
        row.id, nz(row.table_name), nz(row.companion_of), nz(row.delete_reason), nz(row.config_rev), guard ? 1 : 0,
        guard ? JSON.stringify(row) : null, guard?.ownerId ?? null, guard?.state.owner == null ? null : JSON.stringify(guard.state.owner)], 1);
    if (linkCount > 0) {
        const cleared = await purgeLinksOfModelTx(run, row.id, guard ? { saveLinksSnapshot: JSON.stringify(guard.state.links) } : undefined);
        if (!cleared || cleared.changes !== linkCount) throw invariantError(`清除伴生行 ${row.id} 残留的实现对象关系`, linkCount, cleared && cleared.changes);
    }
    return { id: row.id, before };
}

/**
 * 按「新建」规则同事务建伴生行（方案 §3.1.1「预期表名上没有任何行」）：列与取值同 server.js syncCompanionTable 的 companion-insert，
 * 区别：status 按 §3.1（主表 ONLINE 时取 DEVELOPING，由调用方算好传入）；INSERT … SELECT … WHERE NOT EXISTS（同名不区分大小写）自带「此刻没有同名行」条件，期望 1 行，返回 { id }。
 */
async function createCompanionRowTx(run, { parent, name, status, user }) {
    // mc-write: restore-companion-create
    const ins = await runExpect(run, `INSERT INTO data_models (layer, domain, table_name, table_comment, tech_owner, biz_owner,
                                       update_cycle, status, created_by_id, dim_config, config_mode, companion_of, category)
                                       SELECT ?, ?, ?, ?, ?, ?, 'di', ?, ?, ?, 'companion', ?, 'general'
                                       WHERE NOT EXISTS (SELECT 1 FROM data_models WHERE table_name = ? COLLATE NOCASE)`,
    [nz(parent.layer), nz(parent.domain), name, companionCommentOf(parent), nz(parent.tech_owner), nz(parent.biz_owner),
        nz(status), user.id, companionConfigOf(parent), parent.id, name], 1);
    return { id: ins.lastID };
}

/**
 * 主表簿记回写：把伴生行 id 写进主表 changeTracking.companionModelId（同 server.js updateCompanionModelId 的 JSON 改法；ct 不存在则不发）。
 * 条件绑定本事务内已知 dim_config 和主表增版后的 expectedRev，期望 1 行；本次保存 / 恢复已增版，簿记不重复递增。
 */
async function writeCompanionIdToParentTx(run, { parentId, parentDimConfigBefore, companionId, expectedRev }) {
    if (typeof parentDimConfigBefore !== 'string' || parentDimConfigBefore === '') return { skipped: true };
    let cfg = null;
    try { cfg = JSON.parse(parentDimConfigBefore); } catch (_) { cfg = null; }
    const ct = cfg && (cfg.dwdConfig?.changeTracking || cfg.changeTracking);
    if (!ct) return { skipped: true };
    ct.companionModelId = companionId;
    // mc-write: restore-companion-id-writeback
    await runExpect(run, `UPDATE data_models SET dim_config = ? WHERE id = ? AND dim_config IS ? AND config_rev IS ?`, [JSON.stringify(cfg), parentId, parentDimConfigBefore, expectedRev], 1);
    return { skipped: false };
}

/**
 * 恢复的事务体：pre 是 restoreModelPrecheck 返回的可执行结果（{ branch, parent, expectedName, expectedRows, companion, companionLinks, parentLinks }）；get 只用来读事务内的恢复后行（读，不写）。
 * 返回 { conflict: true }（首条条件写落空，事务内尚无写入，随 COMMIT 结束空事务后由调用方回 409）或 { model, companion: { action, id } }；抛出 → 整个事务回滚。
 * 首条条件写绑定全部参与分支判定的快照（见文件头）：落空 = 预检之后、BEGIN 之前有锁外写入改过主表 / 预期伴生名上的行 / 相关关系数。
 */
async function restoreModelTx(run, get, pre, input) {
    const p = pre.parent;
    const eName = pre.expectedName;
    const c = pre.companion;
    // mc-write: model-restore
    const first = await run(
        `UPDATE data_models
            SET is_deleted = 0, deleted_at = NULL, deleted_by = NULL, delete_reason = NULL,
                ${CONFIG_REV_BUMP_SQL}, updated_at = datetime('now', 'localtime')
          WHERE id = ? AND is_deleted = 1 AND companion_of IS NULL AND config_rev IS ? AND table_name IS ? AND dim_config IS ?
            AND status IS ? AND layer IS ? AND domain IS ? AND table_comment IS ? AND tech_owner IS ? AND biz_owner IS ?
            AND NOT EXISTS (SELECT 1 FROM data_models o WHERE o.table_name = ? COLLATE NOCASE AND o.id != ? AND (o.is_deleted = 0 OR o.is_deleted IS NULL))
            AND (SELECT COUNT(*) FROM model_impl_links WHERE model_id = ?) = ?
            AND (? IS NULL OR (SELECT COUNT(*) FROM data_models e WHERE e.table_name = ? COLLATE NOCASE) = ?)
            AND (? IS NULL OR (SELECT COUNT(*) FROM data_models e2 WHERE e2.id = ? AND e2.is_deleted = 1 AND e2.table_name IS ? AND e2.companion_of IS ? AND e2.delete_reason IS ? AND e2.config_rev IS ?) = 1)
            AND (? IS NULL OR (SELECT COUNT(*) FROM model_impl_links WHERE model_id = ?) = ?)`,
        [1, p.id, nz(p.config_rev), nz(p.table_name), nz(p.dim_config), nz(p.status), nz(p.layer), nz(p.domain), nz(p.table_comment), nz(p.tech_owner), nz(p.biz_owner),
            p.table_name, p.id, p.id, pre.parentLinks,
            eName, eName, pre.expectedRows,
            c ? c.id : null, c ? c.id : null, c ? nz(c.table_name) : null, c ? nz(c.companion_of) : null, c ? nz(c.delete_reason) : null, c ? nz(c.config_rev) : null,
            c ? c.id : null, c ? c.id : null, pre.companionLinks]
    );
    if (!first || first.changes === 0) return { conflict: true };
    if (first.changes !== 1) throw invariantError('恢复主表', 1, first.changes);
    if (pre.parentLinks > 0) {
        // 主表在软删除期间可能残留实现对象关系（删关系失败的历史脏数据）：恢复后不得复活，同事务清掉；已恢复（is_deleted = 0），所以用缺省变体而不是 onlyIfDeleted
        const cleared = await purgeLinksOfModelTx(run, p.id);
        if (!cleared || cleared.changes !== pre.parentLinks) throw invariantError(`清除主表 ${p.id} 残留的实现对象关系`, pre.parentLinks, cleared && cleared.changes);
    }
    const status = companionStatusOf(p);
    let companionId = null;
    let action = COMPANION_ACTION.none;
    let companionBefore = null;
    if (pre.branch === COMPANION_BRANCH.RESTORE_COMPANION) {
        const r = await restoreCompanionRowTx(run, get, { row: c, parent: p, status, linkCount: pre.companionLinks });
        companionBefore = r.before;
        companionId = r.id;
        action = COMPANION_ACTION.restored;
    } else if (pre.branch === COMPANION_BRANCH.CREATE_COMPANION) {
        const r = await createCompanionRowTx(run, { parent: p, name: eName, status, user: input.user });
        companionId = r.id;
        action = COMPANION_ACTION.created;
    }
    if (companionId !== null) await writeCompanionIdToParentTx(run, { parentId: p.id, parentDimConfigBefore: p.dim_config, companionId, expectedRev: Number(p.config_rev) + 1 });

    const after = await get('SELECT * FROM data_models WHERE id = ?', [p.id]);
    await writeModelChangeLog(run, {
        modelId: p.id,
        modelName: p.table_name,
        action: 'RESTORE',
        changeType: 'restore',
        beforeValue: { ...p },
        afterValue: after,
        changeSummary: '恢复软删除模型（保留原ID）',
        operatorId: input.user.id,
        operatorName: input.userName
    });
    if (companionId !== null) {
        const companionAfter = await get('SELECT * FROM data_models WHERE id = ?', [companionId]);
        await writeModelChangeLog(run, {
            modelId: companionId,
            modelName: companionAfter ? companionAfter.table_name : eName,
            action: action === COMPANION_ACTION.created ? 'CREATE' : 'RESTORE',
            changeType: action === COMPANION_ACTION.created ? 'basic_info' : 'restore',
            beforeValue: companionBefore,   // TX 内、覆盖旧列之前读取实际整行
            afterValue: companionAfter,
            changeSummary: action === COMPANION_ACTION.created ? '随主表恢复新建变更追踪表' : '随主表恢复变更追踪表',
            operatorId: input.user.id,
            operatorName: input.userName
        });
    }
    return { model: after || p, companion: { action, id: companionId } };
}

// ───────────────────────────── 工厂：取锁 + 预检 + 事务体 ─────────────────────────────
/** 保存预检只读；快照不一致重新准备，拒绝或 unchanged 不发事务。 */
async function saveVersionPrecheck({ get, canEditModel, codec }, input, prepared) {
    const model = await readSaveModel(get, input.id);
    if (!model || Number(model.is_deleted) === 1) return skipTxn(lockReply(404, { error: '模型不存在或已删除', code: 'MC_MODEL_NOT_FOUND' }));
    if (isNonNull(model.companion_of)) return companionManagedReply({ get }, model.companion_of, '保存版本');
    if (!canEditModel(input.user, model)) return skipTxn(lockReply(403, { error: '权限不足：只有技术负责人、创建者或管理员可以保存版本', code: 'MC_SAVE_FORBIDDEN' }));
    if (!['ODS', 'DIM', 'DWD'].includes(String(model.layer).toUpperCase()) && input.origin !== 'backfill') return skipTxn(lockReply(409, { error: '该分层暂不支持在平台配置，请使用补录', code: 'MC_SAVE_LAYER_NOT_SUPPORTED' }));
    if (input.expectedConfigRev !== model.config_rev) return skipTxn(lockReply(409, { error: '配置版本已变化，请刷新后重试', code: 'CONFIG_REV_STALE', current_config_rev: model.config_rev }));
    const current = await readSavePackage(get, model.current_package_id);
    if (!prepared.pkg || prepared.base?.save_snapshot !== model.save_snapshot || (prepared.current?.save_snapshot ?? null) !== (current?.save_snapshot ?? null)) return skipTxn({ retryPreparation: true });
    const companionPlan = await companionSavePrecheck(get, model, prepared.model);
    let unchanged;
    try { unchanged = codec.unchanged(model, current, prepared.pkg); } catch (e) { throw new ApiError(409, 'MC_SAVE_PACKAGE_UNSUPPORTED', e.message); }
    if (unchanged) return skipTxn(lockReply(200, { id: model.id, unchanged: true, config_rev: model.config_rev, current_package_id: model.current_package_id, package_hash: current.package_hash }));
    const floor = await get('SELECT COALESCE(MAX(id), 0) AS n FROM model_test_records WHERE model_id = ?', [model.id]);
    return { model, current, prepared, companionPlan, floor: Number(floor.n), nextRev: model.config_rev + 1, nextStatus: model.status === 'CREATED' ? 'DEVELOPING' : model.status };
}

async function appendVersionTx(run, pre, input) {
    const p = pre.prepared.pkg;
    // mc-write: save-version-insert
    const r = await runExpect(run, `INSERT INTO model_versions (model_id, config_rev, config_mode, config_snapshot, config_hash, scripts, package_hash,
        generator, origin, origin_ref, generator_match, table_comment, normalizer_version, accept_floor_record_id, created_by_id, created_by_name)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [pre.model.id, pre.nextRev, p.config_mode, versionCodec.stableJson(p.config_snapshot), p.config_hash, JSON.stringify(p.scripts), p.package_hash,
        pre.prepared.generator, p.origin, null, null, pre.prepared.tableComment, p.normalizer_version, pre.floor, input.user.id, input.userName], 1);
    if (!Number.isSafeInteger(r.lastID) || r.lastID < 1) throw invariantError('取得版本包 id', 1, r.lastID);
    // mc-write: save-version-pointer
    await runExpect(run, `UPDATE data_models SET current_package_id = ? WHERE id = ? AND config_rev = ? AND current_package_id IS ? AND (is_deleted = 0 OR is_deleted IS NULL) AND companion_of IS NULL`,
        [r.lastID, pre.model.id, pre.nextRev, nz(pre.model.current_package_id)], 1);
    return r.lastID;
}

async function validateSavedVersion(get, codec, pre, packageId, input) {
    const after = await get('SELECT * FROM data_models WHERE id = ?', [pre.model.id]);
    const stored = await get('SELECT * FROM model_versions WHERE id = ?', [packageId]);
    const bad = () => new ApiError(500, 'MC_INVARIANT', '保存后的模型与版本包不一致，已回滚');
    try {
        if (!after || !stored || after.config_rev !== pre.nextRev || after.current_package_id !== packageId || after.status !== pre.nextStatus || !codec.isPackageValid(after, stored)) throw bad();
        for (const key of ['online_rev', 'online_package_id', 'online_at', 'online_by', 'companion_of', 'is_deleted', 'tech_owner', 'created_by_id', 'domain', 'biz_owner']) if (nz(after[key]) !== nz(pre.model[key])) throw bad();
        const p = pre.prepared.pkg;
        if (stored.config_snapshot !== versionCodec.stableJson(p.config_snapshot) || stored.config_hash !== p.config_hash || stored.package_hash !== p.package_hash
            || versionCodec.stableJson(versionCodec.packageScripts(stored)) !== versionCodec.stableJson(p.scripts)
            || stored.config_rev !== pre.nextRev || stored.normalizer_version !== p.normalizer_version || stored.origin !== p.origin || stored.config_mode !== p.config_mode
            || stored.origin_ref !== null || stored.generator_match !== null
            || stored.accept_floor_record_id !== pre.floor || nz(stored.generator) !== nz(pre.prepared.generator) || nz(stored.table_comment) !== nz(pre.prepared.tableComment)
            || String(stored.created_by_id) !== String(input.user.id) || nz(stored.created_by_name) !== nz(input.userName)) throw bad();
    } catch (_) { throw bad(); }
    return { model: after, pkg: stored };
}

function createLifecycle(deps) {
    const { writeLock, get, all, run, logger, canEditModel } = deps || {};
    for (const [k, v] of Object.entries({ writeLock, get, all, run, logger, canEditModel })) {
        if (!v) throw new Error(`lifecycle：缺少依赖 ${k}`);
    }
    if (typeof writeLock.scoped !== 'function') throw new Error('lifecycle：writeLock 必须是 createWriteLock 的返回对象');
    const withWriteLock = writeLock.scoped(MC_CODES, { logTag: 'mc-write' });
    const withAccountLock = writeLock.scoped(IMPL_CODES, { logTag: 'impl-objects' });
    const conn = writeLock.boundDb;
    const codec = deps.codec || versionCodec;
    const now = deps.now || (() => new Date());
    if (typeof now !== 'function') throw new TypeError('lifecycle：now 必须是函数');

    // C1c4 从 impl-objects 原地迁入，旧 API 保持 skip / TARGET_CHANGED / IMPL_* 口径。
    async function purgeAccountPrecheck(targetId, expectedParentId) {
        const target = await get('SELECT companion_of, is_deleted, table_name FROM data_models WHERE id = ?', [targetId]);
        if (!target || target.companion_of !== expectedParentId || target.is_deleted === 1) {
            logger.warn(`[impl-objects:purge-account] 跳过清理：模型 ${targetId} 此刻不是主表 ${expectedParentId} 的未删除伴生表`);
            return skipTxn({ changes: 0, accounted: false, skipped: 'NOT_COMPANION_OF_PARENT' });
        }
        const rows = await all(`SELECT l.object_id AS object_id, o.reg_hash AS reg_hash FROM model_impl_links l LEFT JOIN model_impl_objects o ON o.id = l.object_id
              WHERE l.model_id = ? ORDER BY l.object_id`, [targetId]);
        if (!rows.length) return skipTxn({ changes: 0, accounted: false });
        return { table_name: nz(target.table_name), rows };
    }

    async function purgeAccountTx(pre, targetId, expectedParentId, user, strict = false) {
        const r = await run(`DELETE FROM model_impl_links WHERE model_id = ?
                AND EXISTS (SELECT 1 FROM data_models WHERE id = ? AND companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL))
                AND (? = 0 OR ${TARGET_LINKS_SQL} IS ?)`,
        [targetId, targetId, expectedParentId, strict ? 1 : 0, targetId, strict ? JSON.stringify(pre.rows) : null]);
        if (strict && r.changes !== pre.rows.length) throw invariantError('清除转伴生行关系', pre.rows.length, r.changes);
        if (r.changes === 0) {
            logger.warn(`[impl-objects:purge-account] 跳过清理（TARGET_CHANGED）：模型 ${targetId} 已不是主表 ${expectedParentId} 的未删除伴生表`);
            return { changes: 0, accounted: false, skipped: 'TARGET_CHANGED' };
        }
        if (r.changes !== pre.rows.length) logger.warn(`[impl-objects:purge-account] 清除条数 ${r.changes} 与预检读到的关系数 ${pre.rows.length} 不一致（模型 ${targetId}），仍按实际清除记账`);
        await bumpConfigRev(conn, [targetId]);
        await writeModelChangeLog(run, { modelId: targetId, modelName: pre.table_name, action: 'UPDATE', changeType: 'impl_object',
            beforeValue: pre.rows.map(x => ({ object_id: x.object_id, reg_hash: x.reg_hash || null })), afterValue: [],
            changeSummary: '转为伴生表，伴生表不持有实现对象：已清除其实现对象关系', operatorId: user?.id ?? null, operatorName: user?.display_name || user?.username || '' });
        return { changes: r.changes, accounted: true };
    }

    async function purgeAccount(targetId, expectedParentId, user) {
        return withAccountLock('purge-account', true, async pre => {
            return purgeAccountTx(pre, targetId, expectedParentId, user);
        }, async () => purgeAccountPrecheck(targetId, expectedParentId));
    }

    async function syncCompanionSaveTx(pre, input) {
        const plan = pre.companionPlan;
        if (!plan.snapshot) return;
        const state = await get(`SELECT ${SAVE_COMPANION_STATE_SQL} AS value`, plan.stateParams);
        if (state.value !== plan.snapshot) throw invariantError('复核伴生关联快照', 1, 0);
        if (plan.kind === KIND.none) return;
        const parent = { ...pre.prepared.model, status: pre.nextStatus };
        const dim = parent.dim_config == null ? null : JSON.stringify(parent.dim_config);
        const meta = companionMetaOf(parent);
        const bad = () => new ApiError(500, 'MC_INVARIANT', '保存后的伴生表与预检及保存结果不一致，已回滚');
        if (plan.kind === KIND.off) {
            // mc-write: save-companion-off
            await runExpect(run, `UPDATE data_models SET is_deleted = 1, deleted_at = datetime('now', 'localtime'), deleted_by = ?, delete_reason = '主表取消变更追踪'
                WHERE companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL) AND ${SAVE_COMPANION_STATE_SQL} IS ?`,
            [input.user.id, parent.id, ...plan.stateParams, plan.snapshot], plan.live.length);
            if (plan.state.childLinks.length) {
                const cleared = await purgeLinksOfModelTx(run, parent.id, { saveChildLinksSnapshot: JSON.stringify(plan.state.childLinks) });
                if (cleared.changes !== plan.state.childLinks.length) throw invariantError('清除取消追踪伴生行关系', plan.state.childLinks.length, cleared.changes);
            }
            const remaining = await get('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id IN (SELECT id FROM data_models WHERE companion_of = ?)', [parent.id]);
            if (remaining.n !== 0) throw bad();
            for (const old of plan.state.children) {
                const after = await get('SELECT * FROM data_models WHERE id = ?', [old.id]);
                if (!after) throw bad();
                const wasLive = Number(old.is_deleted) !== 1;
                for (const key of Object.keys(old)) {
                    if (wasLive && ['is_deleted', 'deleted_at', 'deleted_by', 'delete_reason', 'updated_at'].includes(key)) continue;
                    if (nz(after[key]) !== nz(old[key])) throw bad();
                }
                if (wasLive && (after.is_deleted !== 1 || after.deleted_by !== input.user.id || after.delete_reason !== '主表取消变更追踪' || !after.deleted_at)) throw bad();
            }
            const live = await all('SELECT id FROM data_models WHERE companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL)', [parent.id]);
            if (live.length) throw bad();
            const children = await all('SELECT id FROM data_models WHERE companion_of = ? ORDER BY id', [parent.id]);
            if (JSON.stringify(children.map(c => c.id)) !== JSON.stringify(plan.state.children.map(c => c.id))) throw bad();
            return;
        }
        let companionId = plan.target?.id ?? null;
        let before = null;
        let expected;
        const reset = { status: companionStatusOf(parent), current_package_id: null, online_rev: null, online_package_id: null, online_at: null, online_by: null };
        if (plan.kind === KIND.create) {
            const r = await createCompanionRowTx(run, { parent, name: plan.name, status: reset.status, user: input.user });
            companionId = r.id;
            expected = { ...meta, ...reset, id: companionId, table_name: plan.name, layer: nz(parent.layer), biz_owner: nz(parent.biz_owner), update_cycle: 'di', companion_of: parent.id, config_mode: 'companion', category: 'general', created_by_id: input.user.id, config_rev: 1, is_deleted: 0 };
        } else if (plan.kind === KIND.restore) {
            const r = await restoreCompanionRowTx(run, get, { row: plan.target, parent, status: reset.status, linkCount: plan.state.links.length, guard: plan });
            before = r.before;
            expected = { ...plan.target, ...meta, ...reset, layer: nz(parent.layer), companion_of: parent.id, config_mode: 'companion', is_deleted: 0, deleted_at: null, deleted_by: null, delete_reason: null };
        } else if (plan.kind === KIND.convert) {
            before = await get('SELECT * FROM data_models WHERE id = ?', [companionId]);
            // mc-write: save-companion-convert
            await runExpect(run, `UPDATE data_models SET companion_of = ?, config_mode = 'companion', dim_config = ?, table_comment = ?, tech_owner = ?, domain = ?, status = ?,
                current_package_id = NULL, online_rev = NULL, online_package_id = NULL, online_at = NULL, online_by = NULL, updated_at = datetime('now', 'localtime')
                WHERE id = ? AND companion_of IS NULL AND (is_deleted = 0 OR is_deleted IS NULL) AND ${COMPANION_ROW_SQL} IS ? AND ${OWNER_STATE_SQL} IS ?
                  AND NOT EXISTS (SELECT 1 FROM model_impl_links l JOIN model_impl_objects o ON o.id = l.object_id AND o.is_deleted = 0 WHERE l.model_id = data_models.id)
                  AND NOT EXISTS (SELECT 1 FROM data_models c WHERE c.companion_of = data_models.id)`,
            [parent.id, meta.dim_config, meta.table_comment, meta.tech_owner, meta.domain, reset.status, companionId, JSON.stringify(plan.target), plan.ownerId, plan.state.owner == null ? null : JSON.stringify(plan.state.owner)], 1);
            if (plan.state.links.length) await purgeAccountTx({ table_name: plan.target.table_name, rows: plan.state.links }, companionId, parent.id, input.user, true);
            expected = { ...plan.target, ...meta, ...reset, companion_of: parent.id, config_mode: 'companion', config_rev: plan.target.config_rev + (plan.state.links.length ? 1 : 0) };
        } else {
            expected = { ...plan.target, ...meta };
            await syncCompanionMetadataTx(run, get, plan.target, parent);
        }
        await writeCompanionIdToParentTx(run, { parentId: parent.id, parentDimConfigBefore: dim, companionId, expectedRev: pre.nextRev });
        const after = await get('SELECT * FROM data_models WHERE id = ?', [companionId]);
        if (!after) throw bad();
        for (const key of Object.keys(expected)) {
            if (key === 'updated_at') continue;
            if (nz(after[key]) !== nz(expected[key])) throw bad();
        }
        const live = await all('SELECT id FROM data_models WHERE companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL) ORDER BY id', [parent.id]);
        if (live.length !== 1 || live[0].id !== companionId) throw bad();
        if ([KIND.create, KIND.restore, KIND.convert].includes(plan.kind)) {
            const links = await get('SELECT COUNT(*) AS n FROM model_impl_links WHERE model_id = ?', [companionId]);
            if (links.n !== 0) throw bad();
        }
        const storedParent = await get('SELECT dim_config FROM data_models WHERE id = ?', [parent.id]);
        let cfg;
        try { cfg = JSON.parse(storedParent.dim_config); } catch (_) { throw bad(); }
        if ((cfg?.dwdConfig?.changeTracking || cfg?.changeTracking)?.companionModelId !== companionId) throw bad();
        if (plan.kind === KIND.create || plan.kind === KIND.restore) await writeModelChangeLog(run, { modelId: companionId, modelName: after.table_name,
            action: plan.kind === KIND.create ? 'CREATE' : 'RESTORE', changeType: plan.kind === KIND.create ? 'basic_info' : 'restore', beforeValue: before, afterValue: after,
            changeSummary: '随主表保存维护变更追踪表', operatorId: input.user.id, operatorName: input.userName });
    }

    async function saveVersionTx(run, get, codec, pre, input) {
        const m = pre.model, next = pre.prepared.model;
        const dim = next.dim_config == null ? null : JSON.stringify(next.dim_config);
        const ods = next.ods_config == null ? null : JSON.stringify(next.ods_config);
        // mc-write: save-version-output
        const first = await run(`UPDATE data_models SET dim_config = ?, ods_config = ?, source_system = ?, source_table = ?, config_mode = ?, update_cycle = ?,
            status = ?, ${CONFIG_REV_BUMP_SQL}, updated_at = datetime('now', 'localtime')
            WHERE id = ? AND config_rev = ? AND (is_deleted = 0 OR is_deleted IS NULL) AND companion_of IS NULL
              AND ${MODEL_SNAPSHOT_SQL} IS ?
              AND (SELECT ${VERSION_SNAPSHOT_SQL} FROM model_versions WHERE id IS ?) IS ?
              AND (SELECT COALESCE(MAX(id), 0) FROM model_test_records WHERE model_id = ?) = ?
              AND (? = 0 OR ${SAVE_COMPANION_STATE_SQL} IS ?)`,
        [dim, ods, nz(next.source_system), nz(next.source_table), next.config_mode, nz(next.update_cycle), pre.nextStatus, 1,
            m.id, m.config_rev, m.save_snapshot, nz(m.current_package_id), pre.current?.save_snapshot ?? null, m.id, pre.floor,
            pre.companionPlan.snapshot ? 1 : 0, ...(pre.companionPlan.stateParams || [null, null, null, null, null]), pre.companionPlan.snapshot ?? null]);
        if (!first || first.changes === 0) return { conflict: true };
        if (first.changes !== 1) throw invariantError('保存主表配置', 1, first.changes);
        const packageId = await appendVersionTx(run, pre, input);
        await syncCompanionSaveTx(pre, input);
        const persisted = await validateSavedVersion(get, codec, pre, packageId, input);
        const after = persisted.model;
        await writeModelChangeLog(run, { modelId: m.id, modelName: m.table_name, action: 'UPDATE', changeType: 'config_version',
            beforeValue: { config_rev: m.config_rev, package_id: m.current_package_id, package_hash: pre.current?.package_hash ?? null },
            afterValue: { config_rev: after.config_rev, package_id: packageId, package_hash: persisted.pkg.package_hash, config_hash: persisted.pkg.config_hash },
            changeSummary: `保存配置版本 v${pre.nextRev}（${pre.prepared.pkg.scripts.length} 个脚本）`, operatorId: input.user.id, operatorName: input.userName });
        return { packageId, model: after };
    }

    async function saveVersion(input) {
        for (let attempt = 0; attempt < 3; attempt++) {
            const base = await readSaveModel(get, input.id);
            const current = base ? await readSavePackage(get, base.current_package_id) : null;
            const eligible = base && Number(base.is_deleted) !== 1 && !isNonNull(base.companion_of) && canEditModel(input.user, base)
                && (['ODS', 'DIM', 'DWD'].includes(String(base.layer).toUpperCase()) || input.origin === 'backfill') && input.expectedConfigRev === base.config_rev;
            const prepared = eligible ? prepareOutput(base, input, { codec, at: now() }) : { base };
            prepared.current = current;
            const out = await withWriteLock('model-save', true, async (pre) => {
                const r = await saveVersionTx(run, get, codec, pre, input);
                if (r.conflict) return lockReply(409, { error: '模型状态已变化，请刷新后重试', code: 'MC_SAVE_CONFLICT' });
                return lockReply(200, { id: r.model.id, unchanged: false, config_rev: r.model.config_rev, current_package_id: r.packageId, package_hash: pre.prepared.pkg.package_hash });
            }, async () => saveVersionPrecheck({ get, canEditModel, codec }, input, prepared));
            if (!out?.retryPreparation) return out;
        }
        return lockReply(409, { error: '模型变化频繁，准备结果已过期，请刷新后重试', code: 'MC_SAVE_PREPARE_CONFLICT' });
    }

    async function updateInfo(input) {
        return withWriteLock('model-info', true, async pre => {
            const out = await updateInfoTx(run, get, pre, input);
            return out.conflict ? lockReply(409, { error: '该模型已被他人修改，请刷新后重试', code: 'MC_INFO_CONFLICT' }) : lockReply(200, { message: '模型更新成功' });
        }, async () => infoModelPrecheck({ get, canEditModel }, input));
    }

    async function deleteModel(input) {
        return withWriteLock('model-delete', true, async (pre) => {
            const r = await deleteModelTx(run, pre, input);
            if (r.conflict) return lockReply(409, { error: '模型状态已变化，请刷新后重试', message: '模型状态已变化，请刷新后重试', code: 'MC_DELETE_CONFLICT' });
            return lockReply(200, { message: '模型已删除' });
        }, async () => deleteModelPrecheck({ get, canEditModel }, input));
    }

    async function restoreModel(input) {
        let restoredWith = null;   // 成功后记下伴生动作，日志在锁返回（COMMIT 成功）之后再打——COMMIT 失败（如 MC_TX_LOST）时不留误导日志
        const out = await withWriteLock('model-restore', true, async (pre) => {
            const r = await restoreModelTx(run, get, pre, input);
            if (r.conflict) return lockReply(409, { error: '模型状态已变化，请刷新后重试', code: 'MODEL_RESTORE_CONFLICT' });
            restoredWith = r.companion;
            return lockReply(200, {
                id: r.model.id,
                table_name: r.model.table_name,
                restored: true,
                already_restored: false,
                message: '模型恢复成功',
                companion: r.companion
            });
        }, async () => restoreModelPrecheck({ get, all }, input.modelId));
        if (restoredWith && restoredWith.action !== COMPANION_ACTION.none && out && out.status === 200) {
            logger.info(`恢复主表 id=${input.modelId}：同事务${restoredWith.action === COMPANION_ACTION.created ? '新建' : '恢复'}变更追踪表 id=${restoredWith.id}`);
        }
        return out;
    }

    return { deleteModel, restoreModel, saveVersion, purgeAccount, updateInfo };
}

// 不导出 deleteModelTx / restoreModelTx / restoreCompanionRowTx / createCompanionRowTx / writeCompanionIdToParentTx：
//   写点分类守卫的 TX_FUNCTIONS 禁止事务内函数被当作值引用（导出也算），它们只能经 createLifecycle 的锁回调被调用。
module.exports = {
    createLifecycle,
    deleteModelPrecheck, restoreModelPrecheck,
    COMPANION_BRANCH, COMPANION_ACTION, COMPANION_MANAGED_CODE,
};

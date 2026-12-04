'use strict';
const { ApiError } = require('./write-lock');
const { deriveCompanionTableName, isHeldByParent } = require('./register');
const { SAVE_COMPANION_STATE_SQL } = require('./save-snapshots');
const KIND = Object.freeze({ none: 'none', off: 'off', meta: 'meta', convert: 'convert', restore: 'restore', create: 'create' });
const active = row => Number(row.is_deleted) !== 1;
const reject = (status, code, msg) => { throw new ApiError(status, code, msg); };
async function companionSavePrecheck(get, model, next) {
    if (String(model.layer).toUpperCase() !== 'DWD') return { kind: KIND.none };
    const candidate = { ...next, dim_config: next.dim_config == null ? null : JSON.stringify(next.dim_config) };
    const name = deriveCompanionTableName(candidate);
    if (name !== null && String(name).toLowerCase() === String(model.table_name).toLowerCase()) reject(400, 'MC_COMPANION_SAME_NAME', '变更追踪表名不能与主表同名');
    // 先定位，只读最终快照后才判定；定位期间的变化也必须重新读 / 拒绝，不能把旧 id 与新行拼起来。
    const located = name === null ? { n: 0 } : await get(`SELECT COUNT(*) AS n, MIN(id) AS id, MIN(companion_of) AS owner_id FROM data_models WHERE table_name = ? COLLATE NOCASE`, [name]);
    const targetId = located.n === 1 ? located.id : null;
    const ownerId = located.n === 1 && located.owner_id !== model.id ? located.owner_id : null;
    const stateParams = [model.id, name, ownerId, targetId, model.id];
    const sig = await get(`SELECT ${SAVE_COMPANION_STATE_SQL} AS value`, stateParams);
    const state = JSON.parse(sig.value);
    const target = state.targets.length === 1 ? state.targets[0] : null;
    if ((target?.id ?? null) !== targetId || (target?.companion_of != null && target.companion_of !== model.id ? target.companion_of : null) !== ownerId) reject(409, 'MC_SAVE_CONFLICT', '伴生目标已变化，请刷新后重试');
    const live = state.children.filter(active);
    const plan = { kind: KIND.none, name, target, state, stateParams, snapshot: sig.value, ownerId, live };
    if (name === null) { if (live.length) plan.kind = KIND.off; return plan; }
    if (live.some(c => String(c.table_name).toLowerCase() !== String(name).toLowerCase())) reject(409, 'COMPANION_RENAME_REQUIRES_TOGGLE', '变更追踪表名已变化，请先关闭追踪保存，再用新表名开启追踪保存');
    if (state.targets.length > 1) reject(409, 'MC_NAME_AMBIGUOUS', '变更追踪表名存在多条仅大小写不同的记录，请管理员处理');
    if (!target) { plan.kind = KIND.create; return plan; }
    if (active(target) && target.companion_of === model.id) { plan.kind = KIND.meta; return plan; }
    if (active(target) && target.companion_of != null) reject(409, 'COMPANION_OWNED_BY_OTHER', '该变更追踪表已属于另一主表');
    // C1f2 B1（含续修 MED-1）：目标（活跃的转换目标，或已删的恢复目标）自己已是另一模型的主表（存在任何 companion_of = 目标 id 的行，不论删除态）→ 拒绝：
    //   否则伴生的伴生，目标的原伴生行无人管（主表上下线只改一层、目标自身变伴生后保存 / 删除 / 恢复都 409）。meta 分支（目标已是本主表的伴生）在上面已返回，不受影响。
    //   读取在 precheck 内完成；lifecycle.js 的 convert 条件写与保存路径的 restoreCompanionRowTx 条件写另有 NOT EXISTS 兜底（预检之后被锁外写入挂上伴生行时落空，runExpect 抛 MC_INVARIANT 回滚）。转换不改 layer 是 Q19 已追认口径，不改。
    const own = await get('SELECT COUNT(*) AS n FROM data_models WHERE companion_of = ?', [target.id]);
    if (own && Number(own.n) > 0) reject(409, 'COMPANION_TARGET_IS_PARENT', '该表已是另一模型的主表（有变更追踪表），不能转为变更追踪表');
    if (active(target)) {
        plan.kind = KIND.convert;
        if (state.links.some(l => l.object_deleted === 0)) reject(400, 'COMPANION_TARGET_HAS_LINKS', '伴生表对应的模型仍挂接着实现对象，请先解除实现对象挂接后再启用变更追踪');
    } else {
        if (target.companion_of !== model.id && isHeldByParent(target, state.owner)) reject(409, 'NAME_HELD_BY_COMPANION', '该表名被另一主表保留的伴生表占用');
        plan.kind = KIND.restore;
    }
    return plan;
}
module.exports = { companionSavePrecheck, KIND };

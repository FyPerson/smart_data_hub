'use strict';
// #121 C3a-2：模型页只读状态接口。能力值直接取注入的 canEditModel / canOperateModel 的返回值，不在这里另写判断。
// #121 C3f-2a：再给「当前版本包」「上线判定」「最近一条验收记录」三项，页面只读这三项，不自己推算能否上线。
// 上线判定与上线接口同源（online-gate.js 的共用函数）；验收记录的 detail_json 全文不在这里回，页面按记录 id 走 GET /test-records/:recordId。
const express = require('express');
const { MC_CODES, ApiError } = require('./write-lock');
const { respondApiError } = require('./lock-http');
const { VERSION_FIELDS, INFO_CHILDREN_SQL } = require('./save-snapshots');
const { latestParticipatingRecord, extractPhase } = require('./acceptance');
const { evaluateOnlineGate, isAlreadyOnline } = require('./online-gate');

// 当前版本包（不取 scripts 正文，只取条数）与全部验收记录，跟模型行放在同一条查询里读：一次读齐、同一快照。
// 版本包行只比上线接口少 scripts 正文；判定用到的列（id、model_id、origin、config_snapshot、normalizer_version、config_hash、accept_floor_record_id）都在。
// 版本包子查询带 mv.model_id = data_models.id（codex 112A MED）：模型的 current_package_id 若误指向别的模型的版本包，这里取不到它，package 为 null、上线判定仍是 PACKAGE_MISSING_OR_STALE，不把别的模型的包信息回给任意登录用户。
// 另一处与上线接口不同：上线接口取包不按 model_id 筛，由 isPackageValid 的 model_id 核对拒绝（同样得到 PACKAGE_MISSING_OR_STALE），所以两边的判定结果一致。
// 伴生表（同一次读取里一并读出，只给「已上线同版本」的判定用）用上线接口同一段 SQL 片段 INFO_CHILDREN_SQL（save-snapshots.js）；它带一个 ? 占位（模型编号）。
const PACKAGE_FIELDS = VERSION_FIELDS.filter(k => k !== 'scripts');
// 子查询里的列一律带内层表别名（mv / tr）：内层表缺这一列时直接报错，不会悄悄取到外层 data_models 的同名列（table_comment、config_rev、id 等两边都有）。
// script_count 只对 JSON 数组计数，其余（合法 JSON 但不是数组、不是合法 JSON）给 null。
const PACKAGE_SQL = `(SELECT json_object(${PACKAGE_FIELDS.map(k => `'${k}', mv.${k}`).join(', ')}, 'script_count', CASE WHEN json_valid(mv.scripts) THEN CASE WHEN json_type(mv.scripts) = 'array' THEN json_array_length(mv.scripts) END END) FROM model_versions mv WHERE mv.id = data_models.current_package_id AND mv.model_id = data_models.id)`;
const RECORDS_SQL = `(SELECT json_group_array(json_object(${['id', 'config_rev', 'overall_result', 'invalidated', 'test_time', 'test_user', 'total_rows', 'detail_json'].map(k => `'${k}', tr.${k}`).join(', ')})) FROM model_test_records tr WHERE tr.model_id = data_models.id)`;
// #121 C4c：迁移时另存的「旧文件原样包」编号（origin = 'migration_legacy_files'，有多条取编号最大的；没有为 null）——模型页页头提醒 ④ 用。与上面两个子查询同一条读取、同一快照，带内层表别名 mv2 与 mv.model_id 同理按模型筛，不新增第二次读库。
const LEGACY_SQL = `(SELECT MAX(mv2.id) FROM model_versions mv2 WHERE mv2.model_id = data_models.id AND mv2.origin = 'migration_legacy_files')`;
const READ_SQL = `SELECT *, ${PACKAGE_SQL} AS mp_package, ${RECORDS_SQL} AS mp_records, ${INFO_CHILDREN_SQL} AS mp_children, ${LEGACY_SQL} AS mp_legacy FROM data_models WHERE id = ?`;   // 参数：[伴生表片段的模型编号, 模型编号]

function createModelPageStateRouter({ writeLock, get, authenticateToken, canEditModel, canOperateModel, logger }) {
    const router = express.Router(), withReadLock = writeLock.scoped(MC_CODES, { logTag: 'mc-page-state' });
    // 与版本包读取同一契约：无 Authorization 头直接 401；有头交给注入的鉴权器校验实际令牌。
    const auth = (req, res, next) => req.headers.authorization ? authenticateToken(req, res, next) : res.status(401).json({ error: '请先登录', code: 'MC_PAGE_STATE_AUTH_REQUIRED' });
    const idOf = raw => { const n = Number(raw); if (!Number.isSafeInteger(n) || n < 1) throw new ApiError(400, 'MC_PAGE_STATE_REQUEST_INVALID', 'id不合法'); return n; };
    router.get('/api/models/:id/page-state', auth, async (req, res) => {
        try {
            const id = idOf(req.params.id);
            // 持锁期间只做一次读和两次能力判定；解析与上线判定在释放锁之后做。
            const read = await withReadLock('page-state', false, async () => {
                // 取整行：与信息编辑、上线的锁内预检读到的模型行同形（它们也是 SELECT *），判定函数以后多读一列时这里不会少给。
                const row = await get(READ_SQL, [id, id]);
                if (!row || Number(row.is_deleted) === 1) throw new ApiError(404, 'MC_MODEL_NOT_FOUND', '模型不存在');
                const { mp_package, mp_records, mp_children, mp_legacy, ...model } = row;
                return { model, mp_package, mp_records, mp_children, mp_legacy, abilities: { edit: canEditModel(req.user, model) === true, operate: canOperateModel(req.user, model) === true } };
            });
            const { model, abilities } = read, pkg = read.mp_package ? JSON.parse(read.mp_package) : null, records = read.mp_records ? JSON.parse(read.mp_records) : [], children = read.mp_children ? JSON.parse(read.mp_children) : [];
            const gate = evaluateOnlineGate(model, pkg, records), latest = latestParticipatingRecord(model, records);
            return res.json({
                id: model.id,
                abilities,
                package: pkg ? { id: pkg.id, config_rev: pkg.config_rev, valid: gate.package_valid, origin: pkg.origin, created_at: pkg.created_at, created_by_name: pkg.created_by_name, script_count: pkg.script_count, table_comment: pkg.table_comment } : null,
                legacy_package_id: Number.isSafeInteger(read.mp_legacy) ? read.mp_legacy : null,
                online_gate: { config_rev: model.config_rev, already_online: isAlreadyOnline(model, gate.package_valid, children), can_online: gate.can_online, need_ack: gate.need_ack, block_code: gate.block_code, block_reason: gate.block_reason, acceptance: gate.acceptance, package_acceptance: gate.package_acceptance },
                latest_acceptance: latest ? { record_id: latest.id, config_rev: latest.config_rev, overall_result: latest.overall_result, phase: extractPhase(latest.detail_json), test_time: latest.test_time, test_user: latest.test_user } : null,
            });
        } catch (e) { if (respondApiError(res, e)) return; logger.error(`[mc-page-state] ${e.stack || e.message}`); return res.status(500).json({ error: '读取模型页状态失败', code: 'MC_PAGE_STATE_FAILED' }); }
    });
    return router;
}
module.exports = { createModelPageStateRouter };

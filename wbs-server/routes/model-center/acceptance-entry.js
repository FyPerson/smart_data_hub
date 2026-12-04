'use strict';
// 只读验收入口，调用方持有共用模型锁；返回的模型行是随后验收记录的版本来源。
const { ApiError } = require('./write-lock');
const codec = require('./version-codec');
// expectedConfigRev：页面带上自己看到的配置版本；undefined = 调用方没带（目录页入口，暂不强制），其余取值必须是 ≥ 1 的安全整数。
async function readValidationModel(get, rawId, user, canOperateModel, expectedConfigRev) {
    const id = Number(rawId);
    if (!Number.isSafeInteger(id) || id < 1) throw new ApiError(400, 'MC_ACCEPTANCE_REQUEST_INVALID', '模型id不合法');
    if (expectedConfigRev !== undefined && (!Number.isSafeInteger(expectedConfigRev) || expectedConfigRev < 1)) throw new ApiError(400, 'MC_ACCEPTANCE_REQUEST_INVALID', 'expected_config_rev 不合法');
    const model = await get('SELECT * FROM data_models WHERE id = ?', [id]);
    if (!model || Number(model.is_deleted) === 1) throw new ApiError(404, 'MC_MODEL_NOT_FOUND', '模型不存在');
    if (user?.role === 'viewer' || !canOperateModel(user, model)) throw new ApiError(403, 'MC_ACCEPTANCE_FORBIDDEN', '权限不足：只有技术负责人、发布者或管理员可以执行验收');
    if (model.companion_of != null) throw new ApiError(409, 'COMPANION_MANAGED_BY_PARENT', '伴生表随主表验收，不能单独验收');
    if (!['ODS', 'DIM', 'DWD'].includes(String(model.layer).toUpperCase())) throw new ApiError(409, 'LAYER_NOT_SUPPORTED', '该分层暂不支持验收');
    if (expectedConfigRev !== undefined && model.config_rev !== expectedConfigRev) throw new ApiError(409, 'CONFIG_REV_STALE', '配置版本已变化，请刷新后重试', { current_config_rev: model.config_rev });
    const pkg = model.current_package_id == null ? null : await get('SELECT * FROM model_versions WHERE id = ?', [model.current_package_id]);
    let valid = false;
    try { valid = codec.isPackageValid(model, pkg); } catch (_) { /* 损坏或不支持的包不能用于验收 */ }
    if (!valid) throw new ApiError(409, 'PACKAGE_MISSING_OR_STALE', '请先保存当前配置为有效版本包，再执行验收');
    return model;
}
module.exports = { readValidationModel };

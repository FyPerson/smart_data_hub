'use strict';
// 固定列集合生成只读 SQL 表达式；SQLite 自己序列化快照，比较时不经 JS 重序列化。
const MODEL_FIELDS = Object.freeze(['id', 'layer', 'domain', 'table_name', 'table_comment', 'tech_owner', 'biz_owner', 'update_cycle', 'status', 'created_by_id', 'source_system', 'source_table', 'dim_config', 'config_mode', 'companion_of', 'is_deleted', 'config_rev', 'current_package_id', 'online_rev', 'online_package_id', 'online_at', 'online_by', 'ods_config']);
const VERSION_FIELDS = Object.freeze(['id', 'model_id', 'config_rev', 'config_mode', 'config_snapshot', 'config_hash', 'scripts', 'package_hash', 'generator', 'origin', 'origin_ref', 'generator_match', 'table_comment', 'normalizer_version', 'accept_floor_record_id', 'created_at', 'created_by_id', 'created_by_name']);
const jsonObject = fields => 'json_object(' + fields.map(k => `'${k}', ${k}`).join(', ') + ')';
const MODEL_SNAPSHOT_SQL = jsonObject(MODEL_FIELDS);
const VERSION_SNAPSHOT_SQL = jsonObject(VERSION_FIELDS);
const COMPANION_FIELDS = Object.freeze([...MODEL_FIELDS, 'deleted_at', 'deleted_by', 'delete_reason', 'category', 'updated_at']);
const COMPANION_ROW_SQL = jsonObject(COMPANION_FIELDS);
const INFO_PARENT_FIELDS = Object.freeze([...new Set([...MODEL_FIELDS, 'category', 'model_type', 'impl_note', 'design_notes', 'grain_note', 'pk_note', 'scope_note'])]);
const INFO_PARENT_SQL = jsonObject(INFO_PARENT_FIELDS);
const INFO_CHILDREN_SQL = `(SELECT json_group_array(json(item)) FROM (SELECT ${COMPANION_ROW_SQL} AS item FROM data_models WHERE companion_of = ? AND (is_deleted = 0 OR is_deleted IS NULL) ORDER BY id))`;
// 所有关联读均由 SQLite 以固定顺序生成快照，空集合也是 []，不靠计数代替集合。
const OWNER_STATE_SQL = `(SELECT json_object('id', id, 'table_name', table_name, 'dim_config', dim_config) FROM data_models WHERE id IS ?)`;
const LINK_ITEM_SQL = `json_object('model_id', l.model_id, 'object_id', l.object_id, 'role', l.role, 'sort_no', l.sort_no,
    'created_at', l.created_at, 'created_by', l.created_by, 'reg_hash', o.reg_hash, 'object_deleted', o.is_deleted)`;
const TARGET_LINKS_SQL = `(SELECT json_group_array(json(item)) FROM (SELECT ${LINK_ITEM_SQL} AS item FROM model_impl_links l
    LEFT JOIN model_impl_objects o ON o.id = l.object_id WHERE l.model_id = ? ORDER BY l.object_id))`;
const CHILD_LINKS_SQL = `(SELECT json_group_array(json(item)) FROM (SELECT ${LINK_ITEM_SQL} AS item FROM model_impl_links l
    LEFT JOIN model_impl_objects o ON o.id = l.object_id WHERE l.model_id IN (SELECT id FROM data_models WHERE companion_of = ?) ORDER BY l.model_id, l.object_id))`;
const SAVE_COMPANION_STATE_SQL = `json_object(
    'children', json((SELECT json_group_array(json(item)) FROM (SELECT ${COMPANION_ROW_SQL} AS item FROM data_models WHERE companion_of = ? ORDER BY id))),
    'targets', json((SELECT json_group_array(json(item)) FROM (SELECT ${COMPANION_ROW_SQL} AS item FROM data_models WHERE table_name = ? COLLATE NOCASE ORDER BY id))),
    'owner', json(${OWNER_STATE_SQL}), 'links', json(${TARGET_LINKS_SQL}), 'childLinks', json(${CHILD_LINKS_SQL}))`;
async function readSaveModel(get, id) {
    return await get(`SELECT *, ${MODEL_SNAPSHOT_SQL} AS save_snapshot FROM data_models WHERE id = ?`, [id]);
}
async function readSavePackage(get, id) {
    return id == null ? null : await get(`SELECT *, ${VERSION_SNAPSHOT_SQL} AS save_snapshot FROM model_versions WHERE id = ?`, [id]);
}
module.exports = { MODEL_FIELDS, VERSION_FIELDS, MODEL_SNAPSHOT_SQL, VERSION_SNAPSHOT_SQL, readSaveModel, readSavePackage,
    COMPANION_FIELDS, COMPANION_ROW_SQL, OWNER_STATE_SQL, TARGET_LINKS_SQL, CHILD_LINKS_SQL, SAVE_COMPANION_STATE_SQL, INFO_PARENT_SQL, INFO_CHILDREN_SQL };

'use strict';

// #121 C1c1。仅在 data_models 建表成功回调中挂载；与既有 ALTER 共用 coreAlterDone。
const MODEL_COLUMNS = Object.freeze({
    current_package_id: 'INTEGER', online_rev: 'INTEGER', online_package_id: 'INTEGER',
    online_at: 'TEXT', online_by: 'TEXT', ods_config: 'TEXT',
    grain_note: 'TEXT', pk_note: 'TEXT', scope_note: 'TEXT'
});

function initVersionSchema(db, done) {
    db.run(`CREATE TABLE IF NOT EXISTS model_versions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_id INTEGER NOT NULL,
        config_rev INTEGER,
        config_mode TEXT NOT NULL,
        config_snapshot TEXT NOT NULL CHECK (json_valid(config_snapshot) AND json_type(config_snapshot, '$.config_mode') IS 'text' AND json_extract(config_snapshot, '$.config_mode') = config_mode),
        config_hash TEXT NOT NULL,
        scripts TEXT NOT NULL CHECK (json_valid(scripts) AND json_type(scripts) = 'array'),
        package_hash TEXT NOT NULL,
        generator TEXT,
        origin TEXT NOT NULL CHECK (origin IN ('save', 'backfill', 'migration_files', 'migration_generated', 'migration_empty', 'migration_legacy_files', 'legacy_task')),
        origin_ref TEXT,
        generator_match INTEGER,
        table_comment TEXT,
        normalizer_version INTEGER NOT NULL CHECK (normalizer_version > 0),
        accept_floor_record_id INTEGER NOT NULL DEFAULT 0 CHECK (accept_floor_record_id >= 0),
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        created_by_id INTEGER,
        created_by_name TEXT
    )`, done);
    for (const [name, type] of Object.entries(MODEL_COLUMNS)) {
        db.run(`ALTER TABLE data_models ADD COLUMN ${name} ${type}`, done);
    }
}

module.exports = { initVersionSchema, MODEL_COLUMNS };

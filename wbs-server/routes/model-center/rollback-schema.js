'use strict';

// #121 C0八-1：C2只建空表；T2采集、文件回写与再次升级由C10负责。
// 仅在停服迁移的统一事务调用，不在服务启动期新增写入。
async function initRollbackSchema(run) {
    await run(`CREATE TABLE IF NOT EXISTS mc_rollback_baseline_models (
        baseline_id TEXT NOT NULL,
        model_id INTEGER NOT NULL,
        config_rev INTEGER,
        current_package_id INTEGER,
        has_valid_package INTEGER NOT NULL CHECK (has_valid_package IN (0, 1)),
        script_path TEXT,
        files_hash TEXT,
        normalizer_version INTEGER,
        config_hash TEXT,
        online_rev INTEGER,
        online_package_id INTEGER,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        PRIMARY KEY (baseline_id, model_id)
    )`);
    await run(`CREATE TABLE IF NOT EXISTS mc_rollback_baseline_tasks (
        baseline_id TEXT NOT NULL,
        task_id INTEGER NOT NULL,
        status TEXT,
        round_fp_hash TEXT,
        snapshot_sha256 TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        PRIMARY KEY (baseline_id, task_id)
    )`);
}

module.exports = { initRollbackSchema };

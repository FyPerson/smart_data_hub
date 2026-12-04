'use strict';

// 仅由停服迁移调用；服务启动的清单加载只读，不调用本函数。
async function initAccessSchema(run) {
    await run(`CREATE TABLE IF NOT EXISTS mc_protected_paths (
        rel_path TEXT PRIMARY KEY NOT NULL CHECK (length(rel_path) > 0),
        kind TEXT NOT NULL CHECK (kind IN ('dir', 'file')),
        source TEXT NOT NULL
    )`);
    await run(`CREATE TABLE IF NOT EXISTS mc_migrations (
        name TEXT PRIMARY KEY NOT NULL,
        applied_at TEXT NOT NULL DEFAULT (datetime('now', 'localtime')),
        detail TEXT
    )`);
}

// 离线迁移与启动期读取必须识别同一条标记。
const MARKER = 'retire_task_pool_v1';
module.exports = { initAccessSchema, MARKER };

// routes/legacy-archive/index.js — 历史台账归档模块（Phase A2：schema 三表 + readiness 闸门）
//   业务方案 SSOT = docs/local/历史台账归档/历史台账归档_方案_20260820_v1.0.md §3/§6/§7
//   编码范式备忘 = docs/local/历史台账归档/A2-A4_编码范式备忘_20260820.md
//
// ⚠️ 2026-12-11 起（用户定）：历史台账归档页 Legacy_Archive.html 与列表 / 行详情 / 图片四个只读端点已删除，
//   三张库表与已导入数据保留（initSchema 与就绪闸门照旧），router 只剩两个下载端点：BMS 3.0 源文件
//   与 HRD 测试情况历史记录（同日增），入口都在「系统迭代」页「管理」菜单，登录用户都能下载。
//   下文 A2 / A3 字样是建模块时的阶段记录。
//
// codex 04 号外部审 H2：readiness 从"表+列存在性"升级为最小 schema 合约——三索引结构核验（列组+
//   partial WHERE 标准形）+ batches.status CHECK 四值核验（建表 SQL 文本）+ rows 三列 NOT NULL 位
//   核验（PRAGMA table_info.notnull）。任一不符 → ready=false + error 带"同名错误索引需人工处理"
//   类可操作提示。这让 verify-legacy-archive-schema.js 此前 PART1b 那条"对抗场景下 readiness 仍
//   诚实为 true（记录盲区）"的用例反转为"对抗场景下 readiness 现在应判 false"——盲区已闭合，
//   verify.js 里的断言方向已同步改写（详见该文件注释里的"演进"说明）。
//
// 范式来源（对齐 routes/periodic-fetch/index.js，而非 routes/quick-log/index.js）：
//   - 本模块 schema 建表逻辑内嵌在本文件（不像 quick-log 把 DDL 建在 server.js），
//     导出 { initSchema, router, _internals }；server.js 只需注入 deps + 挂载 + 在 db 连接回调里
//     调一次 initSchema()（照 periodicFetchModule.initSchema() 先例）。
//   - 之所以选这个范式：verify-legacy-archive-schema.js（A2 交付④）需要 require 真实工厂、在
//     :memory: 库上直接调 initSchema()，不依赖 server.js 的 db.serialize() 时序——quick-log 那种
//     "schema 建在 server.js" 的范式做不到这一点（RC-L2 根治：测真实 DDL，不复刻）。
//
// DDL 关键决策（备忘§建表 + 方案 §3.1）：
//   - **不开 PRAGMA foreign_keys**（平台铁律，生产从未开——server.js:1418/:11711 等四处同款注释）：
//     REFERENCES 仅自文档，运行期不做级联/引用完整性校验；FK 定义是否"能被解析"只在
//     verify-legacy-archive-schema.js 测试期临时开 FK 验证（对齐 verify-periodic-schema.js:62 先例）。
//   - 部分唯一索引 `legacy_archive_batches(status) WHERE status='active'` 保证"同一时刻至多 1 个
//     active 批次"（方案 §3.1）——先例 server.js:2096 idx_collab_oa_no_unique。
//   - 索引全部排在三张表建表之后（备忘§建表明文要求），不与各自建表语句交错。
//   - 本模块注入的是 dbRunAsync/dbGetAsync/dbAllAsync（Promise 封装），没有裸 db 对象——因此
//     initSchema 用 async/await 顺序 await 每条 DDL（而非 periodic-fetch 那种 db.serialize()+
//     "最后一条 DDL 回调触发 migration"的回调链范式）。两者效果等价：await 链条本身就是严格串行，
//     且天然在最后一条语句完成后才继续往下走，不存在"PRAGMA 与队列中 CREATE 竞态"的风险
//     （备忘§建表提到的这条铁律，在纯 Promise 顺序 await 下没有对应的坑）。
'use strict';
const express = require('express');
const fs = require('fs');
const path = require('path');

module.exports = (deps) => {
  const REQUIRED_DEPS = [
    'logger', 'dbRunAsync', 'dbGetAsync', 'dbAllAsync', 'authenticateToken', 'UPLOAD_DIR',
  ];
  for (const __k of REQUIRED_DEPS) {
    if (deps[__k] === undefined) throw new Error('routes/legacy-archive 缺注入依赖: ' + __k);
  }
  const {
    logger, dbRunAsync, dbGetAsync, dbAllAsync,
    authenticateToken, UPLOAD_DIR,
  } = deps;
  // authenticateToken / UPLOAD_DIR 在下方「三、下载端点」消费。server.js 仍注入 requireAdmin，
  //   本模块 2026-12-11 起不再使用（列表类端点删除、源文件下载放开给登录用户），多出的键不影响装配。

  const router = express.Router();

  // ============================================================
  // 一、schema readiness state + 关键列锚点常量 + 守门中间件
  // ============================================================
  const LEGACY_ARCHIVE_SCHEMA_STATE = { ready: false, error: null };
  const LEGACY_ARCHIVE_REQUIRED_TABLES = [
    'legacy_archive_batches', 'legacy_archive_datasets', 'legacy_archive_rows',
  ];

  // readiness 是"启动期就绪抽样"（挑代表性关键列，非全字段全量校验——全量校验+CHECK/唯一索引
  //   正反例是 verify-legacy-archive-schema.js 职责，对齐 sys-iteration/periodic-fetch 既有分工）。
  const LEGACY_ARCHIVE_BATCHES_KEY_COLS = [
    'id', 'source_file', 'source_sha256', 'manifest', 'report', 'script_version', 'imported_at', 'status',
  ];
  const LEGACY_ARCHIVE_DATASETS_KEY_COLS = [
    'id', 'batch_id', 'dataset_key', 'display_name', 'columns', 'row_count',
  ];
  const LEGACY_ARCHIVE_ROWS_KEY_COLS = [
    'id', 'dataset_id', 'row_index', 'excel_row', 'data', 'images', 'search_text',
  ];

  // codex 04 号外部审 H2：readiness 从"表+列存在性"升级到最小 schema 合约——索引结构 + CHECK
  // 约束 + NOT NULL 位。三个索引的定义（与下方 initSchema 的 DDL 逐字同源，任一方改动都需同步
  // 改另一方，verify-legacy-archive-schema.js 的 EXPECTED_SCHEMA 常量也需三方同步——三处约定各自
  // 独立维护是有意为之：本文件是"生产实际建了什么"，verify 是"独立预期该是什么"，不让 verify 直接
  // 复用本文件的常量，否则本文件本身写错时 verify 也测不出来）。
  //
  // codex 05 号外部审 M（readiness 比对语义，只落此注释不改比对逻辑）：下方 checkIndexStructure /
  // checkBatchesStatusCheckConstraint 的比对标准是**标准形字面契约**——归一化只做"折叠连续空白 +
  // 首尾 trim + 大小写统一"，不做 SQL 语义等价判定。这意味着"语义等价但书写形式不同"的索引/CHECK
  // 也会被判定为不符（如 `WHERE status = 'active'` 写成 `WHERE 'active' = status`、或用
  // `NOT (status <> 'active')` 表达同一逻辑）——这是刻意的，不是判定过严的疏漏：这类差异只可能
  // 来自人工手改（CREATE UNIQUE INDEX IF NOT EXISTS/CREATE TABLE IF NOT EXISTS 对已存在的同名
  // 对象静默 no-op，正常运行路径不会产出"语义等价但字面不同"的定义），readiness 的职责是尽早
  // 暴露"这里被动过"的信号（判 NOT_READY，503，error 里给出人工核实提示），而不是替代人工去判断
  // "这个改动是否安全"。若未来确有需要识别语义等价写法，应作为独立的、显式声明的功能新增，而不是
  // 悄悄放宽本比对逻辑的判定标准。
  const LEGACY_ARCHIVE_INDEX_DEFS = {
    idx_legacy_archive_batches_active: {
      table: 'legacy_archive_batches', cols: ['status'], partial: true, whereClause: "status='active'",
    },
    idx_legacy_archive_datasets_batch_key: {
      table: 'legacy_archive_datasets', cols: ['batch_id', 'dataset_key'], partial: false,
    },
    idx_legacy_archive_rows_dataset_rowidx: {
      table: 'legacy_archive_rows', cols: ['dataset_id', 'row_index'], partial: false,
    },
  };
  const LEGACY_ARCHIVE_BATCHES_STATUS_VALUES = ['pending', 'verified', 'active', 'retired'];
  const LEGACY_ARCHIVE_ROWS_NOTNULL_COLS = ['dataset_id', 'row_index', 'data'];

  // 守门中间件：A3 全部 legacy-archive 只读端点挂在路由前（对齐 quick-log/periodic-fetch 双态 503 形状）。
  function requireLegacyArchiveSchemaReady(req, res, next) {
    if (LEGACY_ARCHIVE_SCHEMA_STATE.error) {
      return res.status(503).json({
        error: '历史台账归档模块暂不可用：schema 未就绪',
        detail: LEGACY_ARCHIVE_SCHEMA_STATE.error,
        code: 'LEGACY_ARCHIVE_SCHEMA_NOT_READY',
      });
    }
    if (!LEGACY_ARCHIVE_SCHEMA_STATE.ready) {
      return res.status(503).json({
        error: '历史台账归档模块正在初始化，请稍后重试',
        code: 'LEGACY_ARCHIVE_SCHEMA_INITIALIZING',
      });
    }
    next();
  }

  // ============================================================
  // 一.5、H2 结构核验 helper（索引定义串 + CHECK 约束 + NOT NULL 位）
  //   思路复用自 scripts/verify-legacy-archive-schema.js 的 checkIndexStructure（同名不同定义的
  //   `CREATE UNIQUE INDEX IF NOT EXISTS` 会静默 no-op，readiness 若只查列存在性看不见这类问题），
  //   但改造成本模块内可独立调用的函数（走 dbAllAsync/dbGetAsync，不依赖测试脚本的 all/get 签名）。
  // ============================================================
  function normalizeSqlFragment(s) {
    return String(s || '').replace(/\s+/g, ' ').trim().toLowerCase();
  }

  async function checkIndexStructure(indexName, expected) {
    const rows = await dbAllAsync(`PRAGMA index_list('${expected.table}')`);
    const row = (rows || []).find(r => r.name === indexName);
    if (!row) return { state: 'missing' };
    if (Number(row.unique) !== 1) return { state: 'non_unique' };

    const problems = [];
    const infoRows = await dbAllAsync(`PRAGMA index_info('${indexName}')`);
    const cols = (infoRows || []).slice().sort((a, b) => a.seqno - b.seqno).map(r => r.name);
    const colsMatch = cols.length === expected.cols.length && cols.every((c, i) => c === expected.cols[i]);
    if (!colsMatch) problems.push(`列组不符（期望 [${expected.cols.join(',')}]，实得 [${cols.join(',')}]）`);

    if (expected.partial) {
      if (Number(row.partial) !== 1) {
        problems.push('非部分索引（缺少 WHERE 限定条件）');
      } else {
        const sqlRow = await dbGetAsync(`SELECT sql FROM sqlite_master WHERE type='index' AND name=?`, [indexName]);
        const sqlText = (sqlRow && sqlRow.sql) || '';
        const whereMatch = /\bWHERE\b([\s\S]*)$/i.exec(sqlText);
        const actualWhere = whereMatch ? whereMatch[1] : '';
        if (normalizeSqlFragment(actualWhere) !== normalizeSqlFragment(expected.whereClause)) {
          problems.push(`WHERE 非标准形（期望「${expected.whereClause}」，实际「${actualWhere.trim()}」）`);
        }
      }
    } else if (Number(row.partial) === 1) {
      problems.push('期望非部分索引，实得部分索引（多出 WHERE）');
    }

    return problems.length > 0 ? { state: 'mismatched', problems } : { state: 'ok' };
  }

  async function checkBatchesStatusCheckConstraint() {
    const sqlRow = await dbGetAsync(`SELECT sql FROM sqlite_master WHERE type='table' AND name='legacy_archive_batches'`);
    const sqlText = (sqlRow && sqlRow.sql) || '';
    const m = /CHECK\s*\(\s*status\s+IN\s*\(([^)]*)\)\s*\)/i.exec(sqlText);
    if (!m) {
      return { ok: false, problem: '未找到 status 列的 CHECK(status IN (...)) 约束（建表 SQL 可能被手工改过）' };
    }
    const actualValues = m[1].split(',').map(s => s.trim().replace(/^'(.*)'$/, '$1'));
    const actualSet = new Set(actualValues);
    const expectedSet = new Set(LEGACY_ARCHIVE_BATCHES_STATUS_VALUES);
    const missing = LEGACY_ARCHIVE_BATCHES_STATUS_VALUES.filter(v => !actualSet.has(v));
    const extra = actualValues.filter(v => !expectedSet.has(v));
    if (missing.length > 0 || extra.length > 0) {
      return {
        ok: false,
        problem: `CHECK 值集合不符（期望 [${LEGACY_ARCHIVE_BATCHES_STATUS_VALUES.join(',')}]，实得 [${actualValues.join(',')}]）`,
      };
    }
    // codex 05 号外部审 M（CHECK 计数）：missing/extra 两个集合差分都为空只证明"值集合覆盖一致"，
    // 防不住 IN 列表里有重复值这种形态（如 status IN ('pending','pending','verified','active',
    // 'retired')——4 个期望值都在，集合差分两边都是空，但原始列表 5 项，多出的重复值不会被
    // missing/extra 抓到）。补一条长度核验堵上这个形态。
    if (actualValues.length !== LEGACY_ARCHIVE_BATCHES_STATUS_VALUES.length) {
      return {
        ok: false,
        problem: `CHECK 值列表长度不符（期望 ${LEGACY_ARCHIVE_BATCHES_STATUS_VALUES.length} 项，实得 ${actualValues.length} 项：[${actualValues.join(',')}]，疑似含重复值）`,
      };
    }
    return { ok: true };
  }

  async function checkRowsNotNullColumns() {
    const cols = await dbAllAsync(`PRAGMA table_info(legacy_archive_rows)`);
    const problems = [];
    for (const colName of LEGACY_ARCHIVE_ROWS_NOTNULL_COLS) {
      const col = (cols || []).find(c => c.name === colName);
      if (!col) { problems.push(`${colName} 列不存在`); continue; }
      if (Number(col.notnull) !== 1) problems.push(`${colName} 未设 NOT NULL`);
    }
    return problems;
  }

  // ============================================================
  // 二、DDL（三表 + 索引，方案 §3.1）
  // ============================================================
  async function initSchema() {
    let ddlError = null;
    const runDdl = async (label, sql) => {
      try {
        await dbRunAsync(sql);
      } catch (err) {
        if (!ddlError) {
          ddlError = `${label}: ${err.message}`;
          logger.error(`[历史台账归档] DDL 失败 @${label}：${err.message}`);
        }
      }
    };

    // ── 2.1 三张表（先全部建表，索引统一放最后一段，备忘§建表明文要求）──────────
    await runDdl('CREATE legacy_archive_batches', `CREATE TABLE IF NOT EXISTS legacy_archive_batches (
      id              INTEGER PRIMARY KEY AUTOINCREMENT,
      source_file     TEXT NOT NULL,
      source_sha256   TEXT NOT NULL,
      manifest        TEXT NOT NULL,
      report          TEXT,
      script_version  TEXT NOT NULL,
      imported_at     DATETIME NOT NULL DEFAULT (datetime('now','localtime')),
      status          TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','verified','active','retired'))
    )`);

    await runDdl('CREATE legacy_archive_datasets', `CREATE TABLE IF NOT EXISTS legacy_archive_datasets (
      id            INTEGER PRIMARY KEY AUTOINCREMENT,
      batch_id      INTEGER NOT NULL REFERENCES legacy_archive_batches(id),
      dataset_key   TEXT NOT NULL,
      display_name  TEXT NOT NULL,
      columns       TEXT NOT NULL,
      row_count     INTEGER NOT NULL
    )`);

    // row_index/excel_row 均为数据区序号/原始 Excel 行号；excel_row 未列入方案 §3.1"非空"清单
    //   （该清单只明文 dataset_id/row_index/data），本表未对其加 NOT NULL——即便导入脚本实际上
    //   总会填值，schema 层按方案字面口径走，不做超出字面的额外约束（A2 交付报告已单独标注此点）。
    await runDdl('CREATE legacy_archive_rows', `CREATE TABLE IF NOT EXISTS legacy_archive_rows (
      id           INTEGER PRIMARY KEY AUTOINCREMENT,
      dataset_id   INTEGER NOT NULL REFERENCES legacy_archive_datasets(id),
      row_index    INTEGER NOT NULL,
      excel_row    INTEGER,
      data         TEXT NOT NULL,
      images       TEXT,
      search_text  TEXT
    )`);

    // ── 2.2 索引（严格排在三张表建表之后）──────────
    //   ≤1 active 批次：部分唯一索引（先例 server.js:2096 idx_collab_oa_no_unique）。
    await runDdl(
      'CREATE idx_legacy_archive_batches_active',
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_archive_batches_active
         ON legacy_archive_batches(status) WHERE status='active'`
    );
    await runDdl(
      'CREATE idx_legacy_archive_datasets_batch_key',
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_archive_datasets_batch_key
         ON legacy_archive_datasets(batch_id, dataset_key)`
    );
    await runDdl(
      'CREATE idx_legacy_archive_rows_dataset_rowidx',
      `CREATE UNIQUE INDEX IF NOT EXISTS idx_legacy_archive_rows_dataset_rowidx
         ON legacy_archive_rows(dataset_id, row_index)`
    );

    await runLegacyArchiveMigration(ddlError);
  }

  // ── schema 就绪探测（全新模块，无 ALTER；对齐 periodic-fetch runPeriodicMigration）─────────────────
  async function runLegacyArchiveMigration(ddlError) {
    try {
      LEGACY_ARCHIVE_SCHEMA_STATE.ready = false;

      if (ddlError) {
        LEGACY_ARCHIVE_SCHEMA_STATE.error = `建表 DDL 失败：${ddlError}`;
        logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error} → legacy-archive 接口将返 503`);
        return;
      }

      // [1] 三表存在性
      const tables = (await dbAllAsync(
        "SELECT name FROM sqlite_master WHERE type='table' AND name IN " +
        "('legacy_archive_batches','legacy_archive_datasets','legacy_archive_rows')"
      )).map(r => r.name);
      const missingTables = LEGACY_ARCHIVE_REQUIRED_TABLES.filter(t => !tables.includes(t));
      if (missingTables.length > 0) {
        LEGACY_ARCHIVE_SCHEMA_STATE.error = `历史台账归档表缺失：${missingTables.join(',')}`;
        logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error} → legacy-archive 接口将返 503`);
        return;
      }

      // [2] 三表关键列 PRAGMA 复查
      const checks = [
        ['legacy_archive_batches', LEGACY_ARCHIVE_BATCHES_KEY_COLS],
        ['legacy_archive_datasets', LEGACY_ARCHIVE_DATASETS_KEY_COLS],
        ['legacy_archive_rows', LEGACY_ARCHIVE_ROWS_KEY_COLS],
      ];
      for (const [tbl, keyCols] of checks) {
        const cols = await dbAllAsync(`PRAGMA table_info(${tbl})`);
        if (!cols || cols.length === 0) {
          LEGACY_ARCHIVE_SCHEMA_STATE.error = `无法读取 ${tbl} 表结构（PRAGMA 失败）`;
          logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error}`);
          return;
        }
        const colNames = cols.map(c => c.name);
        const missingCols = keyCols.filter(c => !colNames.includes(c));
        if (missingCols.length > 0) {
          LEGACY_ARCHIVE_SCHEMA_STATE.error = `${tbl} 关键列缺失：${missingCols.join(',')}`;
          logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error} → legacy-archive 接口将返 503`);
          return;
        }
      }

      // [3]（codex 04 号外部审 H2）三个索引结构核验——列组 + partial WHERE 标准形，归一化空白后
      //   比对。CREATE UNIQUE INDEX IF NOT EXISTS 对同名索引静默 no-op 是已知坑（备忘§建表），
      //   readiness 若只查列存在性对这类问题完全"视而不见"；这里补上独立结构核验层。
      for (const [indexName, expected] of Object.entries(LEGACY_ARCHIVE_INDEX_DEFS)) {
        const check = await checkIndexStructure(indexName, expected);
        if (check.state !== 'ok') {
          const detail = check.problems ? check.problems.join('；') : check.state;
          LEGACY_ARCHIVE_SCHEMA_STATE.error =
            `索引 ${indexName} 结构不符（${detail}）——同名错误索引需人工处理：` +
            `CREATE UNIQUE INDEX IF NOT EXISTS 对同名索引静默 no-op 不会自动纠正，` +
            `需人工核实后手动 DROP INDEX ${indexName} 再重启服务重建`;
          logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error} → legacy-archive 接口将返 503`);
          return;
        }
      }

      // [4] batches.status CHECK 约束四值核验（建表 SQL 文本核验——SQLite 无 PRAGMA 暴露 CHECK 内容）。
      const checkResult = await checkBatchesStatusCheckConstraint();
      if (!checkResult.ok) {
        LEGACY_ARCHIVE_SCHEMA_STATE.error =
          `legacy_archive_batches.status CHECK 约束不符（${checkResult.problem}）——需人工核实建表 SQL 是否被手工改动`;
        logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error} → legacy-archive 接口将返 503`);
        return;
      }

      // [5] rows 三列 NOT NULL 位核验（PRAGMA table_info.notnull）。
      const notNullProblems = await checkRowsNotNullColumns();
      if (notNullProblems.length > 0) {
        LEGACY_ARCHIVE_SCHEMA_STATE.error =
          `legacy_archive_rows NOT NULL 约束不符：${notNullProblems.join('；')}——需人工核实建表 SQL 是否被手工改动`;
        logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error} → legacy-archive 接口将返 503`);
        return;
      }

      // [6] 全部就位 → 置 ready
      LEGACY_ARCHIVE_SCHEMA_STATE.error = null;
      LEGACY_ARCHIVE_SCHEMA_STATE.ready = true;
      logger.info(
        `[历史台账归档] ✅ 三表就绪（${tables.length}/3 表 + 关键列锚点齐全 + 三索引结构核验通过 + ` +
        `status CHECK 四值齐全 + rows 三列 NOT NULL 到位），legacy-archive 接口放行。`
      );
    } catch (e) {
      LEGACY_ARCHIVE_SCHEMA_STATE.ready = false;
      LEGACY_ARCHIVE_SCHEMA_STATE.error = `迁移异常：${e && e.message}`;
      logger.error(`[历史台账归档] 🚫 ${LEGACY_ARCHIVE_SCHEMA_STATE.error}`);
    }
  }

  // ============================================================
  // 三、下载端点（2026-12-11 起本模块只有这两个 HTTP 端点：⑤ 源文件、⑥ HRD 测试历史记录）
  //   用户 2026-12-11 定：历史台账归档页与列表 / 行详情 / 图片四个端点删除，库表与数据保留；
  //   原始 xlsx 改由「系统迭代」页「管理」菜单下载，登录用户都能下（不再限 admin）。
  //   ⑤ 的中间件顺序：authenticateToken（已拒停用账号）→ requireLegacyArchiveSchemaReady；⑥ 只挂 authenticateToken。
  // ============================================================

  // 源文件（原始 xlsx）存放目录：uploads/legacy-archive/source/；不进 git（uploads 运行时资产），
  // 部署时随源文件收口手动放置。同层的 <batchId> 图片目录原供图片端点使用，端点删除后文件保留不动。
  const LEGACY_ARCHIVE_SOURCE_DIR = path.join(UPLOAD_DIR, 'legacy-archive', 'source');
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  // 以附件形式发送一个路径已核验的普通文件（本模块下载端点共用，2026-12-11 codex 18R M1）。
  //   顺序：确认连接仍在 → 打开并 fstat → 设附件头 → 交读流。从打开到交给读流全是同步代码，
  //   客户端断开事件插不进中间；句柄在交给读流之前由这里负责关闭，之后由读流 autoClose 关闭。
  //   出错统一走 fail()：连接已关只释放资源；未发头撤掉文件专用头、回通用 JSON；已发头则断开连接。
  //   可选 readFailedBody：读取失败时回的 JSON（缺省为源文件端点的措辞）；可选 notFound：只在 openSync 遇到
  //   ENOENT / ENOTDIR（预检之后文件被删）时调它回 404，打开之后的读取失败不走它；不传则同样按读取失败处理
  //   （2026-12-11 S4 预筛 L1、codex 19 L1）。设头之前打开，所以调 notFound 时还没有文件专用头。
  function sendAttachmentFile(req, res, { absPath, downloadName, asciiFallback, extraHeaders, readFailedBody, notFound }) {
    const extra = extraHeaders || {};
    const fileHeaders = ['Content-Type', 'Content-Length', 'Content-Disposition', ...Object.keys(extra)];
    const fail = (err) => {
      logger.error(`[历史台账归档] 文件发送失败（${downloadName}）: ${err && err.message}`);
      if (res.destroyed || res.writableEnded) return;
      if (!res.headersSent) {
        fileHeaders.forEach((h) => res.removeHeader(h));
        res.status(500).json(readFailedBody || { error: '源文件读取失败', code: 'SOURCE_FILE_READ_FAILED' });
      } else {
        res.destroy(err);
      }
    };
    // 前面的异步步骤（查库）期间客户端已断开：不再打开文件
    if (res.destroyed || res.writableEnded) return undefined;
    let fd = null;
    let stream = null;
    let opened = false;
    try {
      fd = fs.openSync(absPath, 'r');
      opened = true;
      const fst = fs.fstatSync(fd);
      if (!fst.isFile()) throw new Error('not a regular file');
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Type', XLSX_MIME);
      res.setHeader('Content-Length', String(fst.size));
      // RFC 5987 filename*：中文文件名跨浏览器兜底（filename= 用 ASCII 占位）。
      // codex 17 LOW 采纳：encodeURIComponent 不转 '()* 四字符，但 RFC 5987 attr-char 集合
      // 不含 ' 和 *（( ) 属 attr-char 但部分客户端解析器同样吃不消）——统一补percent 编码。
      const rfc5987Name = encodeURIComponent(downloadName).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16).toUpperCase());
      res.setHeader('Content-Disposition', `attachment; filename="${asciiFallback}"; filename*=UTF-8''${rfc5987Name}`);
      for (const [k, v] of Object.entries(extra)) res.setHeader(k, v);
      stream = fs.createReadStream(absPath, { fd, autoClose: true });
      fd = null;   // 句柄已归读流
    } catch (err) {
      if (fd !== null) { try { fs.closeSync(fd); } catch (_) { /* 已在报错路径 */ } }
      // 只有打开这一步遇到 ENOENT / ENOTDIR 才按「文件不存在」回 404；打开之后的读取失败一律走 fail()（codex 19 L1）
      if (!opened && notFound && err && (err.code === 'ENOENT' || err.code === 'ENOTDIR') && !res.headersSent && !res.destroyed) {
        logger.warn(`[历史台账归档] 打开文件时文件已不存在（${downloadName}）: ${err.code}`);
        return notFound();
      }
      return fail(err);
    }
    stream.on('error', fail);
    // 客户端中途断开时关掉读流（释放文件句柄）
    res.on('close', () => { if (!stream.destroyed) stream.destroy(); });
    stream.pipe(res);
    return undefined;
  }

  // ── ⑤ 源文件下载：GET /legacy-archive/source-file（2026-08-22 增·随 D4 源文件收口）────
  //   语义：下载"当前 active 批次"的原始 xlsx（供与归档页数据比对核验）。文件名不硬编码——
  //   从 batches.source_file 取（未来重导新批次换源文件自动跟随），物理位置固定
  //   uploads/legacy-archive/source/<source_file>（/uploads 直连已被独立中间件 403，本端点是
  //   该文件唯一 HTTP 出口）。2026-12-11 起登录用户都能下载（原 requireAdmin 去掉，见上方小节说明）。
  //   安全面：source_file 来自库内导入脚本写入（非用户输入），仍按不可信
  //   处理——basename 恒等校验拒路径成分 + NUL 拒绝 + resolve 子树前缀 + lstat 拒链接/非普通文件
  //   + 真实路径锚定（拒源文件目录被换成链接 / 联接，2026-12-11 codex la16 M2）。
  router.get('/legacy-archive/source-file', authenticateToken, requireLegacyArchiveSchemaReady, async (req, res) => {
    try {
      const batch = await dbGetAsync(`SELECT id, source_file, source_sha256 FROM legacy_archive_batches WHERE status = 'active'`);
      if (!batch) {
        return res.status(404).json({ error: '当前无活动归档批次', code: 'LEGACY_ARCHIVE_BATCH_NOT_FOUND' });
      }
      const name = batch.source_file;
      if (typeof name !== 'string' || !name.trim() || name.includes('\0')
        || path.basename(name) !== name || name === '.' || name === '..') {
        logger.warn(`[历史台账归档] 源文件名非法（库内值含路径成分/NUL）: ${JSON.stringify(name)}`);
        return res.status(403).json({ error: '非法文件路径', code: 'ILLEGAL_FILE_PATH' });
      }
      const base = path.resolve(LEGACY_ARCHIVE_SOURCE_DIR);
      const absPath = path.resolve(base, name);
      const within = absPath !== base && absPath.startsWith(base + path.sep);
      if (!within) {
        logger.warn(`[历史台账归档] 源文件路径越界拦截: ${name}`);
        return res.status(403).json({ error: '非法文件路径', code: 'ILLEGAL_FILE_PATH' });
      }
      if (!fs.existsSync(absPath)) {
        return res.status(404).json({ error: '源文件不存在（未随部署放置到 uploads/legacy-archive/source/）', code: 'SOURCE_FILE_NOT_FOUND' });
      }
      const absStat = fs.lstatSync(absPath);
      if (!absStat.isFile() || absStat.isSymbolicLink()) {
        logger.warn(`[历史台账归档] 源文件读取端拦截非普通文件/符号链接: ${name}`);
        return res.status(403).json({ error: '非法文件路径', code: 'ILLEGAL_FILE_PATH' });
      }
      // 真实路径锚定（codex la16 M2）：上面的前缀与 lstat 只看字符串和最终文件，
      // legacy-archive/ 或 source/ 本身若被换成符号链接 / 目录联接，会把目录外的同名文件交出去。
      // 以上传根的真实路径为锚（上传根本身是联接时照常放行），要求文件真实路径恰为 <锚>/legacy-archive/source/<name>。
      const expectedReal = path.join(fs.realpathSync.native(UPLOAD_DIR), 'legacy-archive', 'source', name);
      const actualReal = fs.realpathSync.native(absPath);
      const samePath = process.platform === 'win32'
        ? actualReal.toLowerCase() === expectedReal.toLowerCase()
        : actualReal === expectedReal;
      if (!samePath) {
        logger.warn(`[历史台账归档] 源文件真实路径不在源文件目录内，拦截: ${name}`);
        return res.status(403).json({ error: '非法文件路径', code: 'ILLEGAL_FILE_PATH' });
      }
      return sendAttachmentFile(req, res, {
        absPath,
        downloadName: name,
        asciiFallback: 'legacy-archive-source.xlsx',
        extraHeaders: batch.source_sha256 ? { 'X-Source-SHA256': String(batch.source_sha256) } : {},
      });
    } catch (err) {
      logger.error('[历史台账归档] 源文件端点失败:', err.message);
      if (!res.headersSent && !res.destroyed) res.status(500).json({ error: '查询失败', code: 'QUERY_FAILED' });
    }
  });

  // ── ⑥ HRD 测试情况历史记录下载：GET /legacy-archive/hrd-test-history（2026-12-11 增）────
  //   用户 2026-12-11 定：HRD 系统测试情况的历史 Excel 作为历史存档，入口与 BMS 3.0 台账并列在
  //   「系统迭代」页「管理」菜单，登录用户都能下载，文件原样提供（不脱敏）。
  //   与源文件端点的区别：文件随代码进 git（wbs-server/downloads/legacy-archive/），路径与下载名都是
  //   常量、与库无关，所以不挂 schema 就绪闸门；预检或打开时遇到 ENOENT / ENOTDIR 报 404，其他读取异常报 500
  //   （错误码 HRD_TEST_HISTORY_*，不用源文件端点的措辞）。
  //   文件更换按「新文件名 + 改这里的常量」做，不原地覆盖正在提供的文件。
  const HRD_TEST_HISTORY_NAME = 'HRD测试情况历史记录_截止261210.xlsx';
  const HRD_TEST_HISTORY_FILE = path.join(__dirname, '..', '..', 'downloads', 'legacy-archive', HRD_TEST_HISTORY_NAME);
  router.get('/legacy-archive/hrd-test-history', authenticateToken, (req, res) => {
    try {
      let st = null;
      try {
        st = fs.lstatSync(HRD_TEST_HISTORY_FILE);
      } catch (e) {
        if (!e || (e.code !== 'ENOENT' && e.code !== 'ENOTDIR')) throw e;
      }
      const notFound = () => res.status(404).json({ error: 'HRD 测试历史记录文件不存在', code: 'HRD_TEST_HISTORY_NOT_FOUND' });
      if (!st || !st.isFile()) {
        logger.warn(`[历史台账归档] HRD 测试历史记录文件不存在或不是普通文件: ${HRD_TEST_HISTORY_NAME}`);
        return notFound();
      }
      return sendAttachmentFile(req, res, {
        absPath: HRD_TEST_HISTORY_FILE,
        downloadName: HRD_TEST_HISTORY_NAME,
        asciiFallback: 'hrd-test-history.xlsx',
        readFailedBody: { error: 'HRD 测试历史记录读取失败', code: 'HRD_TEST_HISTORY_READ_FAILED' },
        notFound,
      });
    } catch (err) {
      logger.error('[历史台账归档] HRD 测试历史记录端点失败:', err.message);
      if (!res.headersSent && !res.destroyed) res.status(500).json({ error: 'HRD 测试历史记录读取失败', code: 'HRD_TEST_HISTORY_READ_FAILED' });
    }
  });

  const _internals = {
    LEGACY_ARCHIVE_SCHEMA_STATE,
    LEGACY_ARCHIVE_REQUIRED_TABLES,
    LEGACY_ARCHIVE_BATCHES_KEY_COLS,
    LEGACY_ARCHIVE_DATASETS_KEY_COLS,
    LEGACY_ARCHIVE_ROWS_KEY_COLS,
    LEGACY_ARCHIVE_INDEX_DEFS,
    LEGACY_ARCHIVE_BATCHES_STATUS_VALUES,
    LEGACY_ARCHIVE_ROWS_NOTNULL_COLS,
    runLegacyArchiveMigration,
    requireLegacyArchiveSchemaReady,
    checkIndexStructure,
    checkBatchesStatusCheckConstraint,
    checkRowsNotNullColumns,
  };

  // [#106 S3a] 只读就绪访问函数（汇总就绪接口 GET /api/health/ready 用）：只折算 LEGACY_ARCHIVE_SCHEMA_STATE，不碰库、不触发初始化；requireLegacyArchiveSchemaReady 与 503 行为不变
  const getReadiness = () => require('../../utils/health-ready').summarizeState(LEGACY_ARCHIVE_SCHEMA_STATE);

  return { initSchema, router, getReadiness, _internals };
};

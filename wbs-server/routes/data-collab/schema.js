// #196 建表、就绪状态和启动任务共用同一个实例。保留原始片段缩进与模板。
const path = require('path');
const collabVersioning = require('../../utils/collab-attachment-versioning');
const { assertSqlValidationStatus } = require('../../utils/collab-validation-status');

module.exports = function createCollabSchema(deps) {
    const { db, dbRunAsync, dbGetAsync, dbAllAsync, logger, UPLOAD_DIR,
        recordCoreInitFailure, recordCoreSchemaIncomplete } = deps;

// ── 取数质量双校验增强 schema readiness（方案 §3-§4.4 / §8b.2）────────────
//   v2 给 collab_quality_record 加 7 列（excel 5 + sql_unchecked_reason + record_kind）+ 唯一索引收窄
//   到 record_kind='passed'（让 failed 行纯 append 不进唯一索引，方案 §4.4 第十人视角简化）。
//   与 v3.0 Commit A 的 collab_quality_record 建表分层：v3.0 已上线两表存在性兜底；本 v2 仅约束新增
//   字段+新索引就绪，未就绪只挡"开发提交 /submit 写质量记录"主入口（503），其他模块正常。
//   迁移失败的运行期保护：H-2 自包 try/catch 已让质量记录写失败不阻断主提交（业务防线），
//   readiness 闸门是冗余防线 + 启动期快速发现（运维可见）。
const COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE = { ready: false, error: null };
// v2 新列清单（migration 后 PRAGMA 复查这些列全部到位才置 ready）
const COLLAB_QUALITY_DUALCHECK_COLS = [
    'excel_actual_columns_snapshot', 'excel_missing_columns', 'excel_is_columns_complete',
    'excel_unchecked_reason', 'result_attachment_id', 'sql_unchecked_reason', 'record_kind'
];
// 守门中间件：Commit C 接入 submit 双路径时挂在写质量记录前。
//   readiness=false → 503，避免 ALTER/索引迁移失败被吞后入口运行期 SQL 崩。
function requireCollabQualityDualCheckSchemaReady(req, res, next) {
    if (COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error) {
        return res.status(503).json({
            error: '取数质量双校验功能暂不可用：新增字段或索引未就绪',
            detail: COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error,
            code: 'COLLAB_QUALITY_DUALCHECK_SCHEMA_NOT_READY'
        });
    }
    if (!COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.ready) {
        return res.status(503).json({
            error: '取数质量双校验功能正在初始化，请稍后重试',
            code: 'COLLAB_QUALITY_DUALCHECK_SCHEMA_INITIALIZING'
        });
    }
    next();
}

function createBaseTables(db) {
    // ==================== 数据协作模块（v1.0.1 一阶段）====================
    // 详细方案见 docs/local/数据协作模块_一阶段方案.md

    // 协作单主表
    db.run(`CREATE TABLE IF NOT EXISTS collab_requests (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        external_request_id TEXT,
        requester_dept TEXT NOT NULL,
        requester_name TEXT NOT NULL,
        request_type TEXT NOT NULL,
        description TEXT NOT NULL,
        deadline DATETIME NOT NULL,
        status TEXT NOT NULL DEFAULT 'CONFIRMED',
        created_by INTEGER NOT NULL,
        created_by_name TEXT NOT NULL,
        developer_id INTEGER NOT NULL,
        developer_name TEXT NOT NULL,
        created_at DATETIME DEFAULT (datetime('now','localtime')),
        confirmed_at DATETIME DEFAULT (datetime('now','localtime')),
        claimed_at DATETIME,
        done_at DATETIME,
        archived_at DATETIME,
        accept_remark TEXT,
        reject_count INTEGER DEFAULT 0
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_status ON collab_requests(status)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_developer ON collab_requests(developer_id)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_dept ON collab_requests(requester_dept)`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_external ON collab_requests(external_request_id)`);

    // 开发计划工作项
    db.run(`CREATE TABLE IF NOT EXISTS collab_dev_plan_items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        collab_request_id INTEGER NOT NULL,
        seq INTEGER NOT NULL,
        title TEXT NOT NULL,
        estimated_date DATE NOT NULL,
        status TEXT NOT NULL DEFAULT 'PENDING',
        actual_completed_at DATETIME,
        completed_by INTEGER,
        completed_by_name TEXT,
        created_at DATETIME DEFAULT (datetime('now','localtime')),
        updated_at DATETIME DEFAULT (datetime('now','localtime')),
        FOREIGN KEY (collab_request_id) REFERENCES collab_requests(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_items_req ON collab_dev_plan_items(collab_request_id)`);

    // 附件
    db.run(`CREATE TABLE IF NOT EXISTS collab_attachments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        collab_request_id INTEGER NOT NULL,
        attachment_type TEXT NOT NULL,
        file_name TEXT NOT NULL,
        original_name TEXT NOT NULL,
        uploaded_by INTEGER NOT NULL,
        uploaded_by_name TEXT NOT NULL,
        created_at DATETIME DEFAULT (datetime('now','localtime')),
        FOREIGN KEY (collab_request_id) REFERENCES collab_requests(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_att_req ON collab_attachments(collab_request_id)`);

    // 操作日志
    db.run(`CREATE TABLE IF NOT EXISTS collab_operation_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        collab_request_id INTEGER NOT NULL,
        operation_type TEXT NOT NULL,
        operator_id INTEGER NOT NULL,
        operator TEXT NOT NULL,
        reason TEXT,
        created_at DATETIME DEFAULT (datetime('now','localtime')),
        FOREIGN KEY (collab_request_id) REFERENCES collab_requests(id) ON DELETE CASCADE
    )`);
    db.run(`CREATE INDEX IF NOT EXISTS idx_collab_logs_req ON collab_operation_logs(collab_request_id)`);
}

function alterPartA(db, safeAlterAddColumn) {
        const v2CollabRequestColumns = [
            ['oa_request_no', 'TEXT'],
            ['notified_at', 'DATETIME'],
            ['submitted_at', 'DATETIME'],
            ['last_submitted_at', 'DATETIME'],
            ['sql_validation_status', 'TEXT'],
            ['sql_validation_error', 'TEXT'],
            ['sql_validated_at', 'DATETIME'],
            ['target_db_connection_id', 'INTEGER'],
            ['submission_note', 'TEXT'],
            ['bypass_validation', 'INTEGER DEFAULT 0'],
            ['bypass_reason', 'TEXT'],
            ['bypass_by', 'INTEGER'],
            ['bypass_by_name', 'TEXT'],
            ['friction_occurred', 'INTEGER DEFAULT 0'],
            ['friction_recorded_at', 'DATETIME'],
            ['friction_cause_category', 'TEXT'],
            ['friction_note', 'TEXT'],
            ['submission_version', 'INTEGER DEFAULT 0'],
            ['validation_started_at', 'DATETIME'],
            // Day 3 增补:钉钉已读回执用,存 batchSend 返回的 processQueryKey
            // 后续调 readStatus API 用这个 key 查"谁已读 / 何时读的"
            ['notify_message_key', 'TEXT'],
            // Day 3 优化:首次查到 READ 时持久化"开发已读时间"(本地时间 YYYY-MM-DD HH:mm:ss)
            // 钉钉不存在"取消已读"语义,所以一旦写入永不刷新;详情页直接读 DB 不再调 API
            ['read_at', 'TEXT']
        ];
        for (const [col, type] of v2CollabRequestColumns) {
            safeAlterAddColumn('collab_requests', col, type);
        }
        safeAlterAddColumn('collab_attachments', 'submission_version', 'INTEGER DEFAULT 0');
        safeAlterAddColumn('collab_attachments', 'status', "TEXT DEFAULT 'active'");
}

function alterPartB(db, safeAlterAddColumn) {

        // ===== Deploy 3 追加（codex 七审 C3 + M1）=====
        // 方案 §5.4 + codex 七审拍板（详见 docs/local/codex审查记录/数据协作模块/08-D3-附件版本化取舍审-20260513.md）
        //
        // C3 不变量：active 行 superseded_at IS NULL；superseded 行 superseded_at IS NOT NULL
        //   - 激活事务中 UPDATE 旧 active → status='superseded' 时同步写 superseded_at=CURRENT_TIMESTAMP
        //   - 之后做物理清理时按 superseded_at < NOW - N天 判断
        //
        // M1 attachment_dir：首次落盘后固定，避免 description 改名导致目录失配（D1 既有问题顺手修）
        //   - activateNewVersion 首次激活时写入；后续版本激活复用此字段；
        //   - D1 历史单据（collab_requests.id ∈ {3..9}）此字段为 NULL，巡检兼容回退到 getCollabAttachmentDir(id, description) 老路径
        safeAlterAddColumn('collab_attachments', 'superseded_at', 'DATETIME');
        safeAlterAddColumn('collab_requests', 'attachment_dir', 'TEXT');
}

function alterPartC(db, safeAlterAddColumn) {
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_collab_oa_no_unique ON collab_requests(oa_request_no) WHERE oa_request_no IS NOT NULL`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_collab_target_db ON collab_requests(target_db_connection_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_collab_friction ON collab_requests(friction_occurred, friction_cause_category)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_collab_att_version ON collab_attachments(collab_request_id, submission_version, status)`);

        // ===== v3 二级转派改造（2026-05-18 起，预期版本 v1.66.0）=====
        // 方案 §3.1：B1 占位值方案
        //   - 不动 developer_id NOT NULL 约束（避免 DROP+CREATE 主表的侵入性改动）
        //   - 约定 developer_id=0、developer_name='(待指派)' 为未指派占位
        //   - 以 status='PENDING_ASSIGN' 为权威判断"未指派"
        const v3CollabRequestColumns = [
            ['contact_person_id', 'INTEGER NOT NULL DEFAULT 0'],
            ['contact_person_name', "TEXT NOT NULL DEFAULT ''"],
            ['assigned_at', 'DATETIME'],
            ['assigned_by', 'INTEGER'],
            ['previous_developer_id', 'INTEGER'],
            // v1.66.1 对接人钉钉已读跟踪（PENDING_ASSIGN 路径发对接人时落）
            // 与现有 notified_at/notify_message_key/read_at（发开发用）独立，避免心智模型混淆
            ['contact_notified_at', 'DATETIME'],
            ['contact_notify_message_key', 'TEXT'],
            ['contact_read_at', 'TEXT'],
            // v1.66.2 软删除（未提交脚本前 admin 可作废协作单）
            // archived_at NOT NULL 视为已作废，列表默认过滤；不动 status 字段避免与 ARCHIVED 终态混淆
            ['archived_at', 'DATETIME'],
            ['archived_reason', 'TEXT'],
            ['archived_by', 'INTEGER'],
            // v1.67.1 归档锁定（DONE 后 admin 推到 ARCHIVED 终态，所有人只读除 admin 外）
            // 与 v1.66.2 archived_at 软删除完全独立 —— 软删除是"撤销/作废"，归档是"完成归档"
            // archived_at = 撤销前路径；status='ARCHIVED' = 完成后历史归档
            ['archived_final_at', 'DATETIME'],
            ['archived_final_reason', 'TEXT'],
            ['archived_final_by', 'INTEGER'],
            // v1.69.0 拉起钉钉沟通群（三方任一在未归档时触发，建群后无解散 API）
            // 群主 = 触发人；群成员固定含示例用户A(admin) + 对接人 + 当前 developer
            // 钉钉无 disband 服务端 API，群留作历史沟通记录，归档时按钮即不再展示
            ['dingtalk_chat_id', 'TEXT'],
            ['dingtalk_open_conversation_id', 'TEXT'],
            ['dingtalk_chat_created_at', 'DATETIME'],
            ['dingtalk_chat_created_by', 'INTEGER'],
            ['dingtalk_chat_name', 'TEXT']
        ];
        for (const [col, type] of v3CollabRequestColumns) {
            safeAlterAddColumn('collab_requests', col, type);
        }
        db.run(`CREATE INDEX IF NOT EXISTS idx_collab_contact_person ON collab_requests(contact_person_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_collab_contact_status ON collab_requests(contact_person_id, status)`);

        // ===== v1.70.0 容错闭环改造（2026-05-23）=====
        // 方案 §1.2 撞墙附件永久保留（方案 2'）
        //   - SMOKE_TEST_FAILED 时附件留在正式目录 collab/{rid}_xxx/，status='failed'
        //   - failed_attempt_seq 同 (rid, attachment_type) 内递增（result_data / result_script 各自独立计数）
        //   - status='active' / 'superseded' / 'failed' 三态并存；详情页失败提交历史区块从 status='failed' 拉
        safeAlterAddColumn('collab_attachments', 'failed_at', 'DATETIME');
        safeAlterAddColumn('collab_attachments', 'failed_reason', 'TEXT');
        safeAlterAddColumn('collab_attachments', 'failed_attempt_seq', 'INTEGER');
        // UNIQUE 部分索引（codex 三审 critical 1 修订）：
        //   - 列含 attachment_type：两附件（result_data + result_script）同次提交 attempt_seq=N 不冲突
        //   - WHERE status='failed'：不影响 active/superseded 行
        //   - 双重防御：BEGIN IMMEDIATE 事务串行化是主防线，UNIQUE 索引是事务失效兜底
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_collab_att_failed_seq_unique
                  ON collab_attachments(collab_request_id, failed_attempt_seq, attachment_type)
                  WHERE status='failed'`);

        // ===== v1.70.4 ④ 业务方负责人手机号（2026-05-23）=====
        //   create-chat 拉群时若 requester_phone 非空 → getUserIdByMobile 反查 → 命中则把业务方真人加入群
        //   未命中（钉钉返 60121 等）→ 静默降级走现有 4 人组逻辑
        //   选填字段：业务方可能不在钉钉企业内（外协），强制必填会阻塞协作单创建
        safeAlterAddColumn('collab_requests', 'requester_phone', 'TEXT');

        // ===== v1.71.0 三级转发数据导出人（2026-05-24）=====
        //   方案 §6.1：collab_requests 增 5 列承载"开发 → 数据导出人"的三级转发链路
        //   - exporter_user_id / exporter_name：当前数据导出人（PENDING 回流后字段保留作历史展示）
        //   - exporter_assigned_at：首次指派时间戳
        //   - forwarded_to_exporter_at：每次 forward 动作时间戳（含二次转发；与 assigned_at 区分用于回流场景）
        //   - export_summary：导出人提交时的"操作概要"≤500 字（v0.1 补 2 操作概要落地，钉钉模板取前 80 字）
        //   codex 31 审 #1 critical 验证：grep 全 wbs-server 5 列均不存在，方案 §6.1 准确
        safeAlterAddColumn('collab_requests', 'exporter_user_id', 'INTEGER');
        safeAlterAddColumn('collab_requests', 'exporter_name', 'TEXT');
        safeAlterAddColumn('collab_requests', 'exporter_assigned_at', 'DATETIME');
        safeAlterAddColumn('collab_requests', 'forwarded_to_exporter_at', 'DATETIME');
        safeAlterAddColumn('collab_requests', 'export_summary', 'TEXT');

        // ===== v1.72.0 落盘文件名统一 OA 格式（2026-05-25）=====
        //   方案：OA-{oa}_{YYYYMMDD}_{nnn}_{rd|rs|sc|ex}[_failed]_{姓名}.{ext}
        //   双轨制 seq（codex 31 spec-critique H-1 修订）：
        //     - rd/rs：复用 submission_version 不需此列
        //     - sc/ex：用 attachment_seq 列，BEGIN IMMEDIATE 短事务 MAX+1 预分配
        //   历史行 attachment_seq=NULL，COALESCE(NULL,0)+1=1 兼容
        //   不加 UNIQUE 索引（避免 failed/superseded 同 seq 兼容性冲突，靠应用层 + verify 兜底）
        safeAlterAddColumn('collab_attachments', 'attachment_seq', 'INTEGER');

        // ===== v1.72.3 admin 直派模式（2026-05-28）=====
        //   方案 §3：仅 1 个 assign_mode 字段，枚举值 ['normal', 'admin_direct']
        //   - 历史行（v1.72.2 前）自动填默认值 'normal' 兼容
        //   - 应用层守卫枚举值（SQLite ALTER 不支持 CHECK 约束）
        //   - probe-assign-mode-history.js 巡检：SELECT COUNT(*) FROM collab_requests WHERE assign_mode IS NULL = 0
        //
        //   ⚠️ 重要语义（codex 32 审 M-2 采纳）：
        //   assign_mode 是「来源/历史标识」而非「当前流程模式」。一旦创建为 admin_direct，
        //   永远是 admin_direct（即使 admin-direct-fallback 切回流转后状态变 PENDING_ASSIGN，
        //   assign_mode 仍保留 admin_direct）。
        //
        //   后续维护者注意：
        //   - 判断"当前是否处于 admin 直派 EXPORTING"必须联合 status + exporter_user_id：
        //     assign_mode='admin_direct' && status='EXPORTING' && exporter_user_id != null
        //   - PENDING_ASSIGN/PENDING 状态下 assign_mode='admin_direct' 仅代表「这单曾走过直派路径」，
        //     不要在这些状态对 admin_direct 应用直派专属规则（如 admin-direct-reassign/fallback）
        safeAlterAddColumn('collab_requests', 'assign_mode', "TEXT NOT NULL DEFAULT 'normal'");
        db.run(`CREATE INDEX IF NOT EXISTS idx_collab_assign_mode ON collab_requests(assign_mode)`);

        // 导出人通知业务方·发数据（2026-05-29）：完成通知 + 业务方已读跟踪 3 字段
        //   同构 contact_*（发对接人）/ notify_*（发开发）的钉钉已读跟踪模式
        //   done_read_at 语义 = 业务方已读"完成通知"，不代表下载/打开 xlsx（v1.1 §4 / codex 53 M-1）
        safeAlterAddColumn('collab_requests', 'done_notified_at', 'TEXT');          // 完成通知发送时间（三步全成才落）
        safeAlterAddColumn('collab_requests', 'done_notify_message_key', 'TEXT');   // markdown 通知的 processQueryKey
        safeAlterAddColumn('collab_requests', 'done_read_at', 'TEXT');              // 业务方已读完成通知时间

        // 开发回填预计完成时间 + 建单人通知需求方（2026-06-22，v1.90.0）：6 字段
        //   方案 docs/local/数据协作模块_v3.0/数据协作模块_开发回填预计完成时间_方案_20260622_v1.3.md
        //   dev_estimated_at：开发回填的预计完成时间（PENDING 本人可改；改派/有效改预估时清空/重置 expected 通知态）
        //   expected_notify_*：建单人通知需求方·预计完成 的钉钉已读跟踪，同构 done_notify_*（发 requester_phone）
        //   四态 not_sent/sent/failed/no_phone 由 §4.4 四个互斥 helper 落地（防加字段漏分支，CHECK 只兜底枚举值）
        safeAlterAddColumn('collab_requests', 'dev_estimated_at', 'DATETIME');
        safeAlterAddColumn('collab_requests', 'expected_notify_status', "TEXT NOT NULL DEFAULT 'not_sent' CHECK(expected_notify_status IN ('not_sent','sent','failed','no_phone'))");
        safeAlterAddColumn('collab_requests', 'expected_notified_at', 'DATETIME');
        safeAlterAddColumn('collab_requests', 'expected_notify_message_key', 'TEXT');
        safeAlterAddColumn('collab_requests', 'expected_notify_error', 'TEXT');
        safeAlterAddColumn('collab_requests', 'expected_read_at', 'DATETIME');

        // ===== 取数交付质量记录 v3.0（2026-06-05，Commit A）=====
        //   方案 docs/local/数据协作模块_v3.0/取数交付质量记录_方案_20260605_v3.0.md §3
        //   定位：取数交付质量记录仪（"管事不管人"）。产出级记录 + 兼容多产出（collab_sub_item_id 预留可空）。
        //   旁路设计：写失败仅 warn 不阻断 submit-export 主流程；时间/状态复用现有字段不双真相源。
        //
        //   质量记录表（产出级，append-only）：每次开发提交追加一行，不 UPDATE 不删。
        //   - collab_sub_item_id 可空：单产出 NULL（隐含产出），多产出上线填子项 id → 零返工。
        //   - submission_seq：开发第几次主动提交（复用 submission_version 语义，每次提交 +1，不覆盖）。
        //   - 列对齐结果（新信号）：missing_columns + is_columns_complete + 模板/结果列快照（L-3/L-4 可复现）。
        db.run(`CREATE TABLE IF NOT EXISTS collab_quality_record (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            collab_request_id INTEGER NOT NULL,
            collab_sub_item_id INTEGER,
            submitter_id INTEGER NOT NULL,
            submitter_name TEXT NOT NULL,
            submission_seq INTEGER NOT NULL DEFAULT 1 CHECK (submission_seq >= 1),
            submitted_at TEXT NOT NULL,
            missing_columns TEXT,
            -- is_columns_complete 三态（codex 69 M-4）：1=列齐全 / 0=缺列 / NULL=未比对
            --   NULL 是异常兜底态：模板该有却读取/解析失败时写 NULL（业务保证模板必有表头，故 NULL 罕见）。
            --   不伪装成"齐全"——真出读取异常如实留痕"没法比对"，避免污染"列齐全率"统计口径。
            is_columns_complete INTEGER DEFAULT 1 CHECK (is_columns_complete IS NULL OR is_columns_complete IN (0, 1)),
            expected_columns_snapshot TEXT,
            actual_columns_snapshot TEXT,
            sql_attachment_id INTEGER,
            -- ↓↓↓ 双校验增强（取数质量双校验增强_方案_v1.2）：excel 侧 5 列 + sql_unchecked_reason + record_kind ↓↓↓
            -- 上方 is_columns_complete / missing_columns / *_snapshot / sql_attachment_id 保持「SQL smoke 列校验」语义不变。
            -- excel 侧：result_data 表头 vs 模板，独立于 SQL 成败都跑（SQL failed 时也校验 excel，#11 核心）。
            excel_actual_columns_snapshot TEXT,
            excel_missing_columns TEXT,
            -- excel 侧三态（同 is_columns_complete 语义）：1=齐全 / 0=缺列 / NULL=未比对（模板/result_data 读失败兜底）
            excel_is_columns_complete INTEGER DEFAULT NULL CHECK (excel_is_columns_complete IS NULL OR excel_is_columns_complete IN (0, 1)),
            -- 两侧"未比对原因"枚举（仅对应 is_complete=NULL 时有值；模板侧 reason 两侧写同值）：
            --   模板侧（共用）NO_TEMPLATE / NON_XLSX_TEMPLATE / TEMPLATE_READ_FAILED
            --   sql 侧 SMOKE_FAILED；excel 侧 NO_RESULT_DATA / NON_EXCEL_RESULT / RESULT_READ_FAILED；builder 异常 QUALITY_CHECK_FAILED
            excel_unchecked_reason TEXT,
            sql_unchecked_reason TEXT,
            result_attachment_id INTEGER,
            -- record_kind（第十人视角简化，方案 §4.4）：质量记录是 append-only 过程留痕（非终态）。
            --   passed=正式交付（smoke 通过 DONE，走唯一索引幂等）；failed=过程留痕（smoke 失败 SUBMITTED，纯 append 多次留痕）。
            --   历史 v3.0 行都是 DONE 后写的 → DEFAULT 'passed' 自动兼容，无需数据迁移。
            record_kind TEXT NOT NULL DEFAULT 'passed' CHECK (record_kind IN ('passed', 'failed')),
            created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (collab_request_id) REFERENCES collab_requests(id) ON DELETE CASCADE
        )`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_qr_request ON collab_quality_record(collab_request_id)`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_qr_subitem ON collab_quality_record(collab_sub_item_id)`);
        // 唯一约束（M-1）：同一产出同次提交不重复记录。
        //   - 拆两个部分索引处理 sub_item NULL：SQLite 唯一索引把多个 NULL 视为互异（不冲突），
        //     单产出（sub_item IS NULL）若只建一个含 sub_item 的联合唯一索引会失效 → 单产出永远不去重。
        //   - 故：sub_item IS NULL 走 (request_id, submission_seq) 唯一；sub_item NOT NULL 走三列联合唯一。
        //   - 双重防御：应用层幂等（C2 写前查重）是主防线，唯一索引是兜底。
        // 双校验 v2（方案 §4.4）：唯一索引仅约束 record_kind='passed'（正式交付幂等）；
        //   failed 行 record_kind='failed' 不进唯一索引 → 纯 append 多次留痕，看得出重试几次。
        //   注：CREATE...IF NOT EXISTS 对已有库的旧索引（无 record_kind 条件）不会改写，旧库的索引收窄由
        //   runCollabQualityDualCheckMigration 走 DROP+重建完成；这里只让新库一次到位。
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_qr_unique_single
                  ON collab_quality_record(collab_request_id, submission_seq)
                  WHERE collab_sub_item_id IS NULL AND record_kind = 'passed'`);
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_qr_unique_multi
                  ON collab_quality_record(collab_request_id, collab_sub_item_id, submission_seq)
                  WHERE collab_sub_item_id IS NOT NULL AND record_kind = 'passed'`);

        // ===== 取数质量双校验增强（2026-06-12，方案 §3-§4.4 / §8b）=====
        //   旧库（v3.0 collab_quality_record 已存在）走 ALTER 补 7 列：excel 5 + sql_unchecked_reason + record_kind。
        //   新库 CREATE TABLE 已含 7 列（上方），ALTER 幂等失败回 duplicate column 被 safeAlterAddColumn 吞掉。
        //   ⚠️ 索引收窄到 record_kind='passed' 不能靠 CREATE...IF NOT EXISTS——旧库的旧索引已存在且无 record_kind 条件，
        //     IF NOT EXISTS 会跳过；旧索引的 DROP+重建走 serialize 块**外**的 runCollabQualityDualCheckMigration（异步段，
        //     需先 await 探测 passed 行 (request_id, submission_seq) 无重复，与 1268-1270 范式同源——await 不能横在
        //     serialize 串行窗口内，否则 CREATE 可能先于 DROP 执行）。
        //   excel 侧列：result_data 表头 vs 模板，独立于 SQL 成败都跑（SQL failed 时也校验，#11 核心）。
        safeAlterAddColumn('collab_quality_record', 'excel_actual_columns_snapshot', 'TEXT');
        safeAlterAddColumn('collab_quality_record', 'excel_missing_columns', 'TEXT');
        safeAlterAddColumn('collab_quality_record', 'excel_is_columns_complete', 'INTEGER DEFAULT NULL');
        safeAlterAddColumn('collab_quality_record', 'excel_unchecked_reason', 'TEXT');
        safeAlterAddColumn('collab_quality_record', 'result_attachment_id', 'INTEGER');
        safeAlterAddColumn('collab_quality_record', 'sql_unchecked_reason', 'TEXT');
        // record_kind 默认 'passed' 自动兼容历史行（v3.0 行都是 DONE 后写的 = passed 语义）
        safeAlterAddColumn('collab_quality_record', 'record_kind', "TEXT NOT NULL DEFAULT 'passed'");
        // 注：CHECK 约束（excel_is_columns_complete IN(0,1)/record_kind IN('passed','failed'））仅新库 CREATE TABLE 带，
        //   旧库 ALTER ADD COLUMN 不能加 CHECK——业务层 recordQualityForDeveloperSubmit 集中归一化兜底（方案 §3.2）。

        //   打回记录表：甲方/对接人主动打回，带原因分类。
        //   - reason_type CHECK 枚举：仅 DEV_QUALITY 计入"开发质量返工"，其余记录但不计质量（M-5）。
        //   - 关联被打回的提交版本（submission_seq）+ 打回前后状态快照（status_before/after，M-4）。
        //   - 不强依赖 quality_record_id：无质量记录时也允许打回（L-1），靠 request+seq 关联。
        db.run(`CREATE TABLE IF NOT EXISTS collab_return_record (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            collab_request_id INTEGER NOT NULL,
            collab_sub_item_id INTEGER,
            submission_seq INTEGER,
            returned_by INTEGER NOT NULL,
            returned_by_name TEXT NOT NULL,
            reason_type TEXT NOT NULL
                CHECK (reason_type IN ('DEV_QUALITY','REQ_CHANGE','ENV_ISSUE','BIZ_ADJUST')),
            reason_note TEXT,
            status_before TEXT,
            status_after TEXT,
            returned_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
            FOREIGN KEY (collab_request_id) REFERENCES collab_requests(id) ON DELETE CASCADE
        )`);
        db.run(`CREATE INDEX IF NOT EXISTS idx_rr_request ON collab_return_record(collab_request_id)`);
}

function runDualCheckMigration() {
            runCollabQualityDualCheckMigration().catch((e) => {
                COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.ready = false;
                COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = `取数质量双校验迁移异常：${e && e.message}`;
                logger.error(`[取数质量双校验] 🚫 迁移异常：${e && e.message}`);
            });
}

// ── 取数质量双校验抽样验证非法值（codex Commit A 审 medium-2 兜底）─────────
//   旧库 ALTER ADD COLUMN 不能补 CHECK 约束，CHECK 仅新库 CREATE TABLE 走到位（"新库强约束、旧库弱约束"分层）。
//   未来若有手写 SQL/旧代码误写非法值（如 record_kind='passed_v2' 笔误 / excel_is_columns_complete=2），
//   旧库不会拒绝。本抽样在启动迁移末尾跑：发现非法值即 ready=false + 503 + 运维告警。
//   返回 null = 抽样通过；返回字符串 = 错误信息（直接进 COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error）。
async function detectIllegalDualCheckValues() {
    try {
        // [1] record_kind 非法（非 'passed'/'failed'）—— 包括 NULL，因为 NOT NULL 仅新库 CREATE TABLE 生效
        const illegalKind = await new Promise((resolve) => {
            db.all(
                "SELECT id, record_kind FROM collab_quality_record WHERE record_kind IS NULL OR record_kind NOT IN ('passed','failed') LIMIT 5",
                (err, rows) => resolve(err ? null : (rows || []))
            );
        });
        if (illegalKind === null) {
            return '抽样查询 record_kind 非法值失败（DB 错误）';
        }
        if (illegalKind.length > 0) {
            const sample = illegalKind.map(r => `id=${r.id}/kind=${r.record_kind === null ? 'NULL' : `'${r.record_kind}'`}`).join(', ');
            return `抽样发现 record_kind 非法值（${illegalKind.length}+ 行）：${sample}，需人工修复为 'passed'/'failed'`;
        }
        // [2] excel_is_columns_complete 非法（非 NULL/0/1）
        const illegalExcel = await new Promise((resolve) => {
            db.all(
                "SELECT id, excel_is_columns_complete FROM collab_quality_record WHERE excel_is_columns_complete IS NOT NULL AND excel_is_columns_complete NOT IN (0, 1) LIMIT 5",
                (err, rows) => resolve(err ? null : (rows || []))
            );
        });
        if (illegalExcel === null) {
            return '抽样查询 excel_is_columns_complete 非法值失败（DB 错误）';
        }
        if (illegalExcel.length > 0) {
            const sample = illegalExcel.map(r => `id=${r.id}/val=${r.excel_is_columns_complete}`).join(', ');
            return `抽样发现 excel_is_columns_complete 非法值（${illegalExcel.length}+ 行）：${sample}，需人工修复为 NULL/0/1`;
        }
        return null;
    } catch (e) {
        return `抽样验证异常：${e && e.message}`;
    }
}

// ── 取数质量双校验增强 迁移（方案 §8b.2）─────────────────────────────────
//   两件事必须满足才置 ready=true：
//     ① collab_quality_record 含全部 7 列（ALTER 已在 initTable serialize 里发，本函数只 PRAGMA 复查）
//     ② 唯一索引收窄到 record_kind='passed'：旧索引若无此条件需 DROP + CREATE 新索引
//     ③ （codex 审 medium-2 兜底）抽样验证 record_kind / excel_is_columns_complete 无非法值
//        —— 旧库 ALTER ADD COLUMN 不能加 CHECK，靠业务层（Commit B builder）归一化兜底 + 启动期抽样防误写脏数据。
//   ⚠️ 时序铁律（与 v1.74.5 1601-1603 范式同源）：
//     - 探测重复（passed 行 (collab_request_id, submission_seq) 无重复）必须 await，先于任何动作
//     - DROP+CREATE 必须在独立 db.serialize 同步发，await 绝不能横在中间（serialize 串行窗口会被破坏）
async function runCollabQualityDualCheckMigration() {
    try {
        // ① PRAGMA 复查 7 列到位
        const cols = await new Promise((resolve) => {
            db.all('PRAGMA table_info(collab_quality_record)', (err, rows) => {
                if (err) return resolve(null);
                resolve(rows ? rows.map(r => r.name) : []);
            });
        });
        if (cols === null) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = '无法读取 collab_quality_record 表结构（PRAGMA 失败）';
            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
            return;
        }
        const missingCols = COLLAB_QUALITY_DUALCHECK_COLS.filter(c => !cols.includes(c));
        if (missingCols.length) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = `字段迁移未完成，缺：${missingCols.join(',')}`;
            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error} → /submit 写质量记录入口将返 503`);
            return;
        }

        // ② 检查现有唯一索引的 WHERE 条件是否含 record_kind='passed'
        //    sqlite_master 的 sql 列存原始 DDL 文本，新建索引含 record_kind 字串、旧索引没有
        const idxRows = await new Promise((resolve) => {
            db.all(
                "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='collab_quality_record' AND name IN ('idx_qr_unique_single','idx_qr_unique_multi')",
                (err, rows) => resolve(err ? null : (rows || []))
            );
        });
        if (idxRows === null) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = '无法读取 collab_quality_record 索引定义（sqlite_master 失败）';
            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
            return;
        }
        const allHaveRecordKind = idxRows.length === 2 && idxRows.every(r => r.sql && /record_kind\s*=\s*'passed'/i.test(r.sql));
        if (allHaveRecordKind) {
            // 新库 CREATE 一次到位 或 旧库已经迁移过 → 跑抽样验证再 ready
            //   旧库 ALTER ADD COLUMN 不能补 CHECK，CHECK 仅新库生效（分层兼容）；
            //   抽样验证兜底未来手写 SQL/旧代码误写非法值（codex Commit A 审 medium-2）。
            const illegal = await detectIllegalDualCheckValues();
            if (illegal) {
                COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = illegal;
                logger.error(`[取数质量双校验] 🚫 ${illegal} → /submit 写质量记录入口将返 503`);
                return;
            }
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = null;
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.ready = true;
            logger.info(`[取数质量双校验] ✅ 7 列 + 两个唯一索引已含 record_kind='passed' 条件 + 抽样无非法值，schema 就绪`);
            return;
        }

        // 旧索引存在且无 record_kind 条件 → 走 DROP+CREATE
        // 探测：passed 行（含历史隐含 passed=DEFAULT、本次新加 record_kind 默认 'passed'）在 (request_id, submission_seq) 下无重复
        const dupSingle = await new Promise((resolve) => {
            db.all(
                "SELECT collab_request_id, submission_seq, COUNT(*) AS c FROM collab_quality_record " +
                "WHERE collab_sub_item_id IS NULL AND record_kind = 'passed' " +
                "GROUP BY collab_request_id, submission_seq HAVING c > 1",
                (err, rows) => resolve(err ? null : (rows || []))
            );
        });
        const dupMulti = await new Promise((resolve) => {
            db.all(
                "SELECT collab_request_id, collab_sub_item_id, submission_seq, COUNT(*) AS c FROM collab_quality_record " +
                "WHERE collab_sub_item_id IS NOT NULL AND record_kind = 'passed' " +
                "GROUP BY collab_request_id, collab_sub_item_id, submission_seq HAVING c > 1",
                (err, rows) => resolve(err ? null : (rows || []))
            );
        });
        if (dupSingle === null || dupMulti === null) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = '迁移前重复探测查询失败';
            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
            return;
        }
        if (dupSingle.length || dupMulti.length) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = `迁移前重复探测发现 passed 行重复（单产出 ${dupSingle.length} 组 / 多产出 ${dupMulti.length} 组），需人工处理后再启动`;
            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
            return;
        }

        // 探测通过 → 独立 serialize 同步发 DROP+CREATE（绝不在中间夹 await）
        await new Promise((resolve) => {
            db.serialize(() => {
                let firstErr = null;
                const handle = (label) => (err) => { if (err && !firstErr) firstErr = `${label}: ${err.message}`; };
                db.run('DROP INDEX IF EXISTS idx_qr_unique_single', handle('DROP single'));
                db.run('DROP INDEX IF EXISTS idx_qr_unique_multi', handle('DROP multi'));
                db.run(
                    `CREATE UNIQUE INDEX idx_qr_unique_single
                       ON collab_quality_record(collab_request_id, submission_seq)
                       WHERE collab_sub_item_id IS NULL AND record_kind = 'passed'`,
                    handle('CREATE single')
                );
                db.run(
                    `CREATE UNIQUE INDEX idx_qr_unique_multi
                       ON collab_quality_record(collab_request_id, collab_sub_item_id, submission_seq)
                       WHERE collab_sub_item_id IS NOT NULL AND record_kind = 'passed'`,
                    (err) => {
                        handle('CREATE multi')(err);
                        if (firstErr) {
                            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = `索引重建失败：${firstErr}`;
                            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
                        }
                        resolve();
                    }
                );
            });
        });
        if (COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error) return;

        // 重建后再次 PRAGMA 复查 sqlite_master 确认两个新索引都含 record_kind 条件
        const idxRowsAfter = await new Promise((resolve) => {
            db.all(
                "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name='collab_quality_record' AND name IN ('idx_qr_unique_single','idx_qr_unique_multi')",
                (err, rows) => resolve(err ? null : (rows || []))
            );
        });
        const afterOk = idxRowsAfter && idxRowsAfter.length === 2 && idxRowsAfter.every(r => r.sql && /record_kind\s*=\s*'passed'/i.test(r.sql));
        if (!afterOk) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = `重建后索引复查未通过（WHERE 条件未含 record_kind='passed'）`;
            logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
            return;
        }
        // 旧库迁移后抽样验证（codex Commit A 审 medium-2 分层兼容兜底）
        const illegal = await detectIllegalDualCheckValues();
        if (illegal) {
            COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = illegal;
            logger.error(`[取数质量双校验] 🚫 ${illegal} → /submit 写质量记录入口将返 503`);
            return;
        }

        COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = null;
        COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.ready = true;
        logger.info(`[取数质量双校验] ✅ 旧索引已 DROP+重建带 record_kind='passed' 条件，7 列就绪 + 抽样无非法值，schema 迁移完成`);
    } catch (e) {
        COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error = `迁移异常：${e && e.message}`;
        logger.error(`[取数质量双校验] 🚫 ${COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error}`);
    }
}

// v2.0 schema 启动后健康检查（codex 六审 M-6 配套）
function verifyV2CollabSchema() {
    const expectedCollabRequest = [
        'oa_request_no', 'notified_at', 'submitted_at', 'last_submitted_at',
        'sql_validation_status', 'sql_validation_error', 'sql_validated_at',
        'target_db_connection_id', 'submission_note',
        'bypass_validation', 'bypass_reason', 'bypass_by', 'bypass_by_name',
        'friction_occurred', 'friction_recorded_at', 'friction_cause_category', 'friction_note',
        'submission_version', 'validation_started_at',
        // Deploy 3 追加（codex 七审 M1）
        'attachment_dir',
        // v3 二级转派改造（2026-05-18）
        'contact_person_id', 'contact_person_name',
        'assigned_at', 'assigned_by', 'previous_developer_id',
        // v1.66.1 对接人钉钉已读跟踪（2026-05-19）
        'contact_notified_at', 'contact_notify_message_key', 'contact_read_at',
        // v1.66.2 软删除（2026-05-19）
        'archived_at', 'archived_reason', 'archived_by',
        // v1.67.1 归档锁定（2026-05-20）
        'archived_final_at', 'archived_final_reason', 'archived_final_by',
        // v1.69.0 钉钉沟通群（2026-05-20）
        'dingtalk_chat_id', 'dingtalk_open_conversation_id',
        'dingtalk_chat_created_at', 'dingtalk_chat_created_by', 'dingtalk_chat_name',
        // v1.70.4 ④ 业务方负责人手机号（2026-05-23）
        'requester_phone',
        // v1.71.0 三级转发数据导出人（2026-05-24）
        'exporter_user_id', 'exporter_name',
        'exporter_assigned_at', 'forwarded_to_exporter_at',
        'export_summary',
        // v1.72.3 admin 直派模式（2026-05-28）
        'assign_mode',
        // 导出人通知业务方·发数据（2026-05-29）
        'done_notified_at', 'done_notify_message_key', 'done_read_at',
        // 开发回填预计完成时间 + 通知需求方（2026-06-22）
        'dev_estimated_at', 'expected_notify_status', 'expected_notified_at',
        'expected_notify_message_key', 'expected_notify_error', 'expected_read_at'
    ];
    db.all("PRAGMA table_info(collab_requests)", [], (err, rows) => {
        if (err) {
            logger.error('v2.0 schema 健康检查失败（无法读取 collab_requests 表结构）:', err.message);
            recordCoreInitFailure(err);   // [#106 S3a] 汇入 core（行为不变：仍只记日志后返回）
            return;
        }
        const actualCols = rows.map(r => r.name);
        const missing = expectedCollabRequest.filter(c => !actualCols.includes(c));
        if (missing.length > 0) {
            logger.error(`v2.0 schema 迁移不完整，collab_requests 缺失字段: ${missing.join(', ')}`);
            recordCoreSchemaIncomplete(`collab_requests 缺列 ${missing.join(',')}`);
        } else {
            logger.info(`v2.0 schema 健康检查通过：collab_requests ${expectedCollabRequest.length} 个新增字段齐全（含 D3 attachment_dir + v3 二级转派 5 字段 + v1.66.1 对接人钉钉已读跟踪 3 字段 + v1.66.2 软删除 3 字段 + v1.67.1 归档锁定 3 字段 + v1.69.0 钉钉沟通群 5 字段 + v1.70.4 requester_phone + v1.71.0 三级转发 5 字段 + v1.72.3 assign_mode + 导出通知业务方 done_* 3 字段）`);
        }
    });

    // v1.72.3 codex 32 审 M-3 采纳：assign_mode 枚举值启动期巡检
    //   SQLite ALTER 不支持 CHECK 约束，靠应用层守卫枚举值
    //   启动期巡检发现异常值（数据库被人工 SQL 改坏 / 老 schema 残留）即告警
    db.all(
        "SELECT id, oa_request_no, assign_mode FROM collab_requests WHERE assign_mode NOT IN ('normal', 'admin_direct') OR assign_mode IS NULL LIMIT 5",
        [],
        (err, rows) => {
            if (err) {
                logger.warn(`v1.72.3 assign_mode 巡检查询失败: ${err.message}`);
                recordCoreInitFailure(err);   // [#106 S3a] 查询失败汇入 core（语句没执行成功，不是数据问题）
                return;
            }
            if (rows && rows.length > 0) {
                // [#106 S3a] 非法值是数据巡检，**不汇入 core**：就绪条件是「初始化语句全部成功 + 结构齐全」，不含数据内容——
                //   否则任何带这类数据的来源库派生出的测试实例都永远起不来。原样只记日志。
                logger.error(`v1.72.3 assign_mode 异常巡检：发现 ${rows.length}+ 行非法 assign_mode（前 5 个 id=${rows.map(r => r.id).join(',')}）。需要人工修复为 normal 或 admin_direct。`);
            } else {
                logger.info('v1.72.3 assign_mode 巡检通过：所有协作单 assign_mode 合法（normal / admin_direct）');
            }
        }
    );
    db.all("PRAGMA table_info(collab_attachments)", [], (err, rows) => {
        if (err) { recordCoreInitFailure(err); return; }   // [#106 S3a] 原来是静默 return，现汇入 core
        const actualCols = rows.map(r => r.name);
        // v1.70.0 加 3 字段：failed_at / failed_reason / failed_attempt_seq（方案 §1.2 撞墙附件保留）
        const missing = ['submission_version', 'status', 'superseded_at',
                         'failed_at', 'failed_reason', 'failed_attempt_seq'].filter(c => !actualCols.includes(c));
        if (missing.length > 0) {
            logger.error(`v2.0 schema 迁移不完整，collab_attachments 缺失字段: ${missing.join(', ')}`);
            recordCoreSchemaIncomplete(`collab_attachments 缺列 ${missing.join(',')}`);
        }
    });
    db.all("PRAGMA table_info(users)", [], (err, rows) => {
        if (err) { recordCoreInitFailure(err); return; }   // [#106 S3a] 原来是静默 return，现汇入 core
        const actualCols = rows.map(r => r.name);
        const missing = ['phone', 'dingtalk_user_id', 'remark'].filter(c => !actualCols.includes(c));
        if (missing.length > 0) {
            logger.error(`v2.0 schema 迁移不完整，users 缺失字段: ${missing.join(', ')}`);
            recordCoreSchemaIncomplete(`users 缺列 ${missing.join(',')}`);
        }
    });
    db.get("SELECT name FROM sqlite_master WHERE type='table' AND name='system_configs'", [], (err, row) => {
        if (err) { recordCoreInitFailure(err); return; }   // [#106 S3a] 原来是静默 return，现汇入 core
        if (!row) {
            // 同一句话既写日志又作 core 错误的消息（表名只此一份字面量：verify-instance-config-keys 按字面量指纹登记本站点）；对外只出 code
            const incompleteMsg = 'v2.0 schema 迁移不完整，system_configs 表未创建';
            logger.error(incompleteMsg);
            recordCoreSchemaIncomplete(incompleteMsg);
        }
    });

    // ===== 取数交付质量记录 v3.0 健康检查（2026-06-05，Commit A）=====
    //   两张新表存在性校验（沿用 system_configs 的 sqlite_master 范式）
    // codex 76 L-1：两表存在性合并一次检查——都存在才输出"就绪"，避免第一张表查到就喊就绪、
    //   第二张表缺失时日志同时出现"就绪"和错误的误导。
    db.get(
        "SELECT (SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='collab_quality_record') AS q, " +
        "(SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='collab_return_record') AS r",
        [],
        (err, row) => {
            if (err) { recordCoreInitFailure(err); return; }   // [#106 S3a] 原来是静默 return，现汇入 core（这条查询同时覆盖 collab_return_record，后者没有别的就绪校验）
            const missing = [];
            if (!row || !row.q) missing.push('collab_quality_record');
            if (!row || !row.r) missing.push('collab_return_record');
            if (missing.length > 0) {
                logger.error(`取数质量 v3.0 schema 迁移不完整，未创建：${missing.join(' + ')}`);
                // [#106 S3a] 只有 collab_return_record 缺失才汇入 core：collab_quality_record 的存在性已被 runCollabQualityDualCheckMigration 的就绪校验覆盖
                //   （PRAGMA table_info 查不到列 → 缺 7 列 → COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error），归 collab_dualcheck 模块，不跨模块重复归因
                if (!row || !row.r) recordCoreSchemaIncomplete('collab_return_record 表未创建');
            } else {
                logger.info('取数质量 v3.0 schema 健康检查通过：collab_quality_record + collab_return_record 就绪');
            }
        }
    );
    // ===== 取数质量双校验增强 列清单巡检（2026-06-12，方案 §8b.2 / codex 审 medium-2）=====
    //   存在性已被 v3.0 段覆盖；这里补列清单 PRAGMA + 分层兼容提示——
    //     新 7 列必须全到位（与 runCollabQualityDualCheckMigration 的 readiness 校验互为冗余）；
    //   ⚠️ 分层兼容警告（codex Commit A 审 medium-2）：旧库 ALTER ADD COLUMN 不能加 CHECK 约束 →
    //     excel_is_columns_complete IN(0,1) / record_kind IN('passed','failed') CHECK 仅在新库 CREATE TABLE 生效。
    //     旧库依赖业务层 Commit B builder（recordQualityForDeveloperSubmit）归一化兜底 + 迁移函数抽样验证 detectIllegalDualCheckValues 防误写脏数据。
    //   [#106 S3a] 本段**不汇入 core**：7 列清单与 runCollabQualityDualCheckMigration 的就绪校验同一份（COLLAB_QUALITY_DUALCHECK_COLS，那里 PRAGMA 失败 / 缺列都会记入
    //   COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE.error → collab_dualcheck 模块未就绪），归该模块，不跨模块重复归因。
    db.all('PRAGMA table_info(collab_quality_record)', [], (err, rows) => {
        if (err) return;
        const actualCols = rows.map(r => r.name);
        const missing = COLLAB_QUALITY_DUALCHECK_COLS.filter(c => !actualCols.includes(c));
        if (missing.length > 0) {
            logger.error(`取数质量双校验 schema 迁移不完整，collab_quality_record 缺 7 列中的：${missing.join(', ')}`);
        } else {
            logger.info(`取数质量双校验 schema 列巡检通过：collab_quality_record 新增 ${COLLAB_QUALITY_DUALCHECK_COLS.length} 列齐全（excel 5 + sql_unchecked_reason + record_kind）；⚠️ 分层兼容：旧库 ALTER 不补 CHECK，靠 builder 归一化 + 迁移期抽样兜底（详见 detectIllegalDualCheckValues）`);
        }
    });
    // reason_type 异常巡检（CHECK 约束已挡新写入，巡检防老数据/人工 SQL 改坏；沿用 assign_mode 巡检范式）
    db.all(
        "SELECT id, collab_request_id, reason_type FROM collab_return_record WHERE reason_type NOT IN ('DEV_QUALITY','REQ_CHANGE','ENV_ISSUE','BIZ_ADJUST') LIMIT 5",
        [],
        (err, rows) => {
            // [#106 S3a] 本段不汇入 core：非法值是数据巡检（同 assign_mode 非法值）；表缺失由上面的存在性检查汇入；这条查询自身的错误（瞬时 BUSY 等）仍静默——它是数据巡检不是就绪条件（残余，见交付报告）
            if (err) return;  // 表尚未建好时静默（建表 db.run 在同 serialize 块更早执行，正常不会触发）
            if (rows && rows.length > 0) {
                logger.error(`取数质量 v3.0 reason_type 异常巡检：发现 ${rows.length}+ 行非法 reason_type（前 5 个 id=${rows.map(r => r.id).join(',')}）`);
            }
        }
    );
}

function startupTasks() {
    // Deploy 3 数据协作模块附件巡检（codex 七审 L1 异步启动 + M3 异常非阻塞）
    // 不阻塞服务 ready，巡检结果只走 logger.warn/info，不抛错
    setImmediate(() => {
        const collabRoot = path.join(UPLOAD_DIR, 'collab');
        collabVersioning.scanOrphansAndDanglingPointers({
            db,
            dbAsync: { runAsync: dbRunAsync, getAsync: dbGetAsync, allAsync: dbAllAsync },
            collabRoot,
            logger
        }).catch(e => {
            logger.error(`[collab-integrity] 巡检顶层 Promise 异常（不阻断服务）: ${e.message}`);
        });
    });

    // Deploy 3 模块 5 启动恢复（codex 十一审 #2 #4 #5 #7）
    //   - 进程崩溃（PM2 重启/OOM/系统断电）后，可能有协作单卡在
    //     sql_validation_status='running'（拿锁开始 smoke test 后进程死了）
    //   - 启动时扫超时的 running 协作单恢复为 failed，让开发可重提
    //
    // 不变量（codex #2 落地）：
    //   running 必伴随 validation_started_at IS NOT NULL（拿锁后才同时写）
    //   所以 SQL 不需要 NULL 兜底（codex #6 Claude 不采纳）
    //
    // 阈值 90s：smoke test 自身 20s 超时 + mssql 连接冷启动 + 错误处理 + DB 写回 ≈ 30s 上限的 3 倍兜底
    //   不会误杀任何真正在跑的 smoke test（最长 20s 必出结果）
    //
    // 业务范围（codex #5）：限定 status='SUBMITTED'，不动 DONE/ARCHIVED/PENDING
    //   （DONE 不可能仍为 running 但严格过滤防御）
    setImmediate(async () => {
        try {
            // codex 十二审 #4：错误文案改为"校验流程被中断"——避免开发误以为 SQL 本身有问题
            // 真实语义：可能 smoke 已通过但 DB 事务未 commit 就崩溃了（at-least-once 重提语义）
            const resumeFailedStatus = assertSqlValidationStatus('failed'); // C1 G1
            const result = await dbRunAsync(
                `UPDATE collab_requests
                    SET sql_validation_status = '${resumeFailedStatus}',
                        sql_validation_error = '服务重启时校验流程被中断，请重新提交（这不代表您的 SQL 有问题）'
                  WHERE status = 'SUBMITTED'
                    AND sql_validation_status = 'running'
                    AND validation_started_at < datetime('now','localtime','-90 seconds')`
            );
            if (result && result.changes > 0) {
                logger.warn(`[collab-resume] 启动恢复 ${result.changes} 个 running 超时协作单为 failed`);
            } else {
                logger.info(`[collab-resume] 启动恢复扫描完成，无中断的 smoke test`);
            }

            // codex 十二审 #7：诊断脏数据（running + validation_started_at NULL）
            // 该组合违反代码不变量（拿锁后才同时写两字段）——若出现说明手工修复或迁移异常
            // 只 warn 不动数据，便于排查
            const diag = await dbAllAsync(
                `SELECT id FROM collab_requests
                  WHERE sql_validation_status = 'running'
                    AND validation_started_at IS NULL`
            );
            if (diag && diag.length > 0) {
                logger.warn(`[collab-resume] 诊断：${diag.length} 个 running + validation_started_at NULL 脏数据 (id=${diag.map(r => r.id).join(',')})——违反代码不变量，需手工排查`);
            }
        } catch (e) {
            logger.error(`[collab-resume] 启动恢复扫描异常（不阻断服务）: ${e.message}`);
        }
    });
}

    const getReadiness = () => require('../../utils/health-ready').summarizeState(COLLAB_QUALITY_DUALCHECK_SCHEMA_STATE);
    return {
        createBaseTables, alterPartA, alterPartB, alterPartC, verify: verifyV2CollabSchema,
        runDualCheckMigration, requireDualCheckSchemaReady: requireCollabQualityDualCheckSchemaReady,
        getReadiness, startupTasks
    };
};

const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const sqlite3 = require('sqlite3').verbose();
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const bcrypt = require('bcrypt');
const jwt = require('jsonwebtoken');
const XLSX = require('xlsx');
const crypto = require('crypto');
const sql = require('mssql');
const compression = require('compression');
const packageJson = require('./package.json');
const dingtalkNotify = require('./utils/dingtalk-notify');
const { formatNotifyReadTime } = require('./utils/notify-read-time');
const issueNotify = require('./utils/issue-notify');  // v1.74.0 C2：需求跟踪钉钉通知 helper（纯封装）
const issueLiteNotify = require('./utils/issue-lite-notify');  // 数据开发换壳 C2：极简台账通知 markdown builder（薄编排，复用 issueNotify 无状态部件）
const collabSubmitHelpers = require('./utils/collab-submit-helpers');
const { isArchiveExt } = require('./utils/attachment-archive');
const {
    COLLAB_REQUESTER_DEPTS, maskPhone, COLLAB_ALLOWED_EXTS_UNION, normalizeAttachmentExt,
    COLLAB_CHAT_ADMIN_ID, addRealChatMember
} = require('./utils/collab-shared');
const createDataCollab = require('./routes/data-collab');
const createCollabSchema = require('./routes/data-collab/schema');
// C2b：连接管理写入口白名单（DB_CONNECTION_TYPES_WRITABLE，与 RELATIONAL 语义不同——见该文件 JSDoc）
//   + source_system_code 格式校验正则（SOURCE_SYSTEM_CODE_PATTERN，仅约束新建行 D22）
const {
    EXTERNAL_DB_CONNECTION_TYPE,
    DB_CONNECTION_TYPES_RELATIONAL,
    SOURCE_SYSTEM_CODE_PATTERN,
    isWritableDbType,
} = require('./utils/collab-external-sources');
// 〔08-M6·codex 08 审 + R3·Opus 预筛〕/submit 通用异常兜底分支 error.code 透传白名单——只透传
// 业务语义明确、面向用户可读的错误码（当前仅 D25 revalidate 抛出的 EXTERNAL_SOURCE_REVOKED，
// 用于前端区分"外部源登记被撤销"与"系统真故障"）。SQLITE_*/ENOENT/EPERM 等底层驱动/文件系统
// 错误码不进白名单——它们暴露的是实现细节（磁盘路径结构、数据库引擎），不是业务语义，透传给
// 前端既无实际用处又可能间接暴露内部信息，与本行上方"message 文案保持通用不额外暴露内部细节"
// 的既有原则相悖。白名单式收口（而非黑名单排除已知敏感码），新增透传码需显式登记进这个集合。
const SUBMIT_PASSTHRU_CODES = new Set(['EXTERNAL_SOURCE_REVOKED']);
const { mapMysqlColumnToSqlServer } = require('./utils/mysql-type-mapper'); // v1.88.0：MySQL 源(HRD) → SQL Server 目标 类型映射
const { buildMysqlSourceCount, buildMysqlSourcePk, splitMysqlTable } = require('./utils/mysql-source-introspect'); // ODS 验收·MySQL 源行数对比 / 反查源主键
const efficiencyStats = require('./utils/efficiency-stats'); // 统计中心·效率统计 纯计算 helper（与 verify-statistics-efficiency.js 同源）
const { evaluateAcceptance, fetchRecordsByModelIds, fetchRecordsByModelId, latestParticipatingRecord, extractPhase: extractAcceptancePhase } = require('./routes/model-center/acceptance');
const { readValidationModel } = require('./routes/model-center/acceptance-entry');
const { writeModelChangeLog } = require('./routes/model-center/change-log');
const { MC_CODES, skipTxn } = require('./routes/model-center/write-lock'); // #121 C1a2：模型写点入共用写锁（错误码 / 预检跳过事务）
const { lockReply, sendLockReply, respondApiError } = require('./routes/model-center/lock-http'); // #121 C1a2：锁内回复 / 锁抛出的 ApiError 映射成 HTTP
const createModelRelations = require('./routes/model-center/model-relations'); // #77 C2b-3：关系接口 /relations + 列表 rel 计数；findDownstreamCandidates 供 /downstream 共用
const { findDownstreamCandidates } = createModelRelations;

const app = express();
const PORT = parseInt(process.env.PORT || '3000');
// [#106 S1a] DB_FILE / UPLOAD_DIR / ARCHIVE_DIR 的定义挪到下方 dotenv 加载之后（取自运行模式判定结果，见「运行模式判定」段）；
//   PORT 仍在 dotenv 之前读取、不改读取顺序（.env 里的 PORT 从未生效，改了会让生产 .env 的 PORT 突然生效）。

// 环境配置
// [#82 2026-09-16] 显式指定 .env 路径，不再依赖 process.cwd()。原写法 `config()` 按 cwd 解析：
//   从 wbs-server/ 启动能读到，但以 `node wbs-server/server.js`（cwd=仓库根）启动时仓库根无 .env
//   ⇒ dotenv 静默 no-op。该场景 2026-08-15 现场实测发生过（见
//   scripts/test-sys-derive-numbering-playwright.js 的历史注释），过去的后果是 JWT_SECRET 落回
//   硬编码回退值；#76 把它改成 fail-closed 后，后果变为「从仓库根启动直接拒启」。根治=绑 __dirname,
//   与 scripts/ 下全部脚本的既有范式一致（它们一直写 `{ path: path.join(__dirname, '..', '.env') }`）。
//   生产不受影响：PM2 的 pm_cwd 已是 E:\Task_Pool\wbs-server（2026-09-16 `pm2 jlist` 实测）。
require('dotenv').config({ path: require('path').join(__dirname, '.env') });

// ==================== 运行模式判定（#106 S1a · W1 隔离实例运行契约）====================
// 必须在 dotenv 之后（SDH_* 可以来自 .env）、任何模块读取解密键 / 打开库 / 注册周期任务之前完成。
//   正常模式（无 .sdh-instance、不设 SDH_*）：下面各常量取值与改造前逐字相同。
//   隔离模式：库路径 / 数据根 / 外发 / 周期任务按判定结果；启动前先以只读方式核对库内身份（_sdh_instance），通过后才往下走。
const instanceMode = require('./utils/instance-mode');
const INSTANCE_CONFIG = instanceMode.getInstanceConfig();
const externalGate = require('./utils/external-gate');   // [#106 S1b] 外部调用闸：外部库创建点在隔离模式抛 EXTERNAL_DISABLED（钉钉在 dingtalk-notify 内部走同一闸）
if (INSTANCE_CONFIG.refuse) {
    console.error(`[FATAL] 运行模式判定失败（${INSTANCE_CONFIG.code}）：${INSTANCE_CONFIG.message}`);
    console.error('        拒绝启动。判定规则见 docs/local/多线并行/多线并行改造_方案_20261015_v1.3.md W1。');
    process.exit(1);
}
// 已接受的残余（登记）：下面的核对是启动前一次性的只读核对；核对与主库连接打开（下方 new sqlite3.Database）之间库文件被替换、
//   或 hot journal 回退（immutable 读）读到的是未回滚前的身份表，都不再二次拦截——为保持隔离实例的启动顺序与生产一致，
//   不在主库打开回调里加复核。事后发现手段（W3 测试助手交付后生效）：其 ready() 的第 2 项在服务就绪后再只读读一次 _sdh_instance 核对——
//   它是「事后发现」，不阻止启动期的写入（listen 回调里排队的写操作、initTable 在被换的库上可能已经执行）；
//   且只覆盖经 W3 助手起的测试实例，W2 线服务（line start）没有这层事后核对。
if (INSTANCE_CONFIG.mode === 'isolated') {
    const identityCheck = require('./utils/instance-db').checkInstanceIdentitySync(INSTANCE_CONFIG.dbFile, {
        expectedInstance: INSTANCE_CONFIG.instance,
        expectedParent: INSTANCE_CONFIG.parentIdentity,
    });
    if (!identityCheck.ok) {
        console.error(`[FATAL] 隔离实例库内身份核对失败（${identityCheck.code}）：${identityCheck.message}`);
        console.error(`        实例=${INSTANCE_CONFIG.instance} 库=${INSTANCE_CONFIG.dbFile}`);
        console.error('        拒绝启动：线的服务不能打开主工作区或其他线的库。');
        process.exit(1);
    }
}
const DB_FILE = INSTANCE_CONFIG.dbFile;
const UPLOAD_DIR = INSTANCE_CONFIG.uploadDir;
const ARCHIVE_DIR = INSTANCE_CONFIG.archiveDir;
// 部署提交号：启动时读取一次，供 /api/version 展示；失败（无 git / 超时 / 非 git 目录）为 null，不阻塞、不拒绝启动。
let DEPLOY_COMMIT = null;
try {
    const head = require('child_process').execFileSync('git', ['rev-parse', 'HEAD'], {
        cwd: __dirname, encoding: 'utf8', timeout: 3000, windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
    if (/^[0-9a-f]{40}$/.test(head)) DEPLOY_COMMIT = head;
} catch (_) { /* null */ }

// ==================== 日志级别控制 ====================
const LOG_LEVELS = { ERROR: 0, WARN: 1, INFO: 2, DEBUG: 3 };
const CURRENT_LOG_LEVEL = LOG_LEVELS[process.env.LOG_LEVEL] ?? LOG_LEVELS.INFO;

const logger = {
    error: (...args) => CURRENT_LOG_LEVEL >= LOG_LEVELS.ERROR && console.error('[ERROR]', new Date().toISOString(), ...args),
    warn: (...args) => CURRENT_LOG_LEVEL >= LOG_LEVELS.WARN && console.warn('[WARN]', new Date().toISOString(), ...args),
    info: (...args) => CURRENT_LOG_LEVEL >= LOG_LEVELS.INFO && console.log('[INFO]', new Date().toISOString(), ...args),
    debug: (...args) => CURRENT_LOG_LEVEL >= LOG_LEVELS.DEBUG && console.log('[DEBUG]', new Date().toISOString(), ...args)
};

// JWT配置
// [#76 2026-09-16] JWT_SECRET fail-closed。原先回退到一个硬编码默认值，而 scripts/sync-to-github.ps1
//   的脱敏映射表**没有覆盖这个值**（表里只有 DB 密钥与 admin 口令——2026-09-16 逐条核实），也就是说
//   它随 server.js 原样进了公开镜像仓。env 一旦没加载，server 就用这个「公开可查的固定值」签发与
//   校验 token，任何人都能伪造管理员 token —— 是实打实的认证绕过面，不是单纯的"坏样板"。
//   ⚠️ 与 DB 密钥情况相反，别把两者的结论混用：DB 那个常量有脱敏规则（2026-05-14 起），
//      是否进过公开镜像**未经证实**；JWT 这个没有规则，进了。
//   2026-08-26 凭证泄露闭环只把 DB_ENCRYPTION_KEY 改成 fail-closed（见本文件 2784 行），JWT_SECRET
//   当时没动（[[feedback_pattern_sweep_not_symptom_list]] 同款复发：修了症状没扫模式）。
// ⚠️ 这里**刻意不设 32 字节长度阈值**，别顺手"对齐 DB_ENCRYPTION_KEY 的 <32 判据"——本地与生产
//   现行 JWT_SECRET 都是 25 字节（2026-09-16 前置探针实测），加阈值会让生产启动直接失败。
//   长度偏短是另一件事：轮换要让全部在用 token 失效（所有人重新登录），属需单独拍板的运维动作，
//   已作为独立条目登记，不在本次改动范围内。
// ⚠️ 判据只拒「缺失 / 纯空白 / 占位字面量」，**不对 JWT_SECRET 本身做 trim**——trim 会改变真实签名
//   密钥，让所有在用 token 立即失效。占位黑名单刻意不含那个旧默认值：写进来等于再留一份坏样板。
const JWT_SECRET = process.env.JWT_SECRET;
if (!JWT_SECRET
    || JWT_SECRET.trim() === ''
    || ['undefined', 'null', 'changeme', 'change_me'].includes(JWT_SECRET.trim().toLowerCase())) {
    console.error('[FATAL] 环境变量 JWT_SECRET 未设置、为纯空白、或仍是占位值。');
    console.error('        ⚠️ 若本服务已有在用登录态：请恢复原密钥，不要生成新值——换密钥会让所有人被踢下线。');
    console.error('        仅首次初始化时才生成: openssl rand -base64 48');
    console.error('        写入 wbs-server/.env 后重启。拒绝以公开默认密钥签发 token。');
    process.exit(1);
}
const JWT_EXPIRES_IN = '8h';  // 登录有效期8小时

// ==================== 业务常量定义 ====================
// 模型状态
const MODEL_STATUS = {
    CREATED: 'CREATED',         // 待开发
    DEVELOPING: 'DEVELOPING',   // 开发中
    REVIEWING: 'REVIEWING',     // 待验收
    ONLINE: 'ONLINE',           // 已上线
    OFFLINE: 'OFFLINE'          // 已下线
};

// 用户角色
const USER_ROLES = ['admin', 'publisher', 'user', 'viewer'];

// v1.74.3 纯只读领导账号名单（不参与偏技术类实际工作，纯查看）
//   背景：viewer 角色分两类——① 客服性质运营（示例客服A/示例客服B/示例客服C）会日常导数据，需保留在 admin 直派下拉里；
//        ② 领导账号（示例只读领导A id=11 / 示例只读领导B id=6）纯只读，不应被指派为任何协作单的数据导出人(exporter)。
//   v1.72.5 的 requireExporterOrNonViewer 是「动态按是否本单 exporter」放权，没有用户级黑名单——
//        只要 admin 在直派/转发下拉里手滑选中领导账号，它就会成为该单 exporter 从而获得操作权（误操作缺口）。
//   本常量给 admin-direct-create / forward-to-exporter / admin-direct-reassign 三个写入口 + 前端两个下拉
//        加一道「领导账号不可被设为 exporter」的硬约束（沿用 COLLAB_CHAT_ADMIN_ID 写死 id 的范式）。
//   维护：将来新增/移除纯只读领导，改这一处 + 前端 READONLY_LEADER_IDS 同步（见 Data_Collab.html）。
const READONLY_LEADER_IDS = [6, 11];
// 判定某 user id 是否为纯只读领导（codex 60·v1743 L-1：三个写入口共用，单一真相点）
function isReadonlyLeaderId(id) {
    return READONLY_LEADER_IDS.includes(Number(id));
}

// H0（模型详情抽屉方案 §0）：数仓表标识符校验，杜绝 metadata/验收 OBJECT_ID + 动态 FROM 注入面。
// 唯一校验函数，五类写入口（注册/编辑/批量导入/伴生表 + source_table）统一复用。
// 正则：字母开头 + 字母数字下划线，≤128 字符（SQL Server 标识符上限，审 H0 L1）；
// 平台生成的 ods_/dim_/dwd_ 命名天然满足；拒绝引号/空格/点号/分号等注入字符。
// validateSourceTable / SOURCE_TABLE_FORBIDDEN_RE 在 model-names.js（2026-11-29 #241 从这里搬出，供保存版本复用）。
const { validateModelTableName, validateChangeTableName, validateSourceTable, sourceTableProblem, SOURCE_TABLE_FORBIDDEN_RE } = require('./routes/model-center/model-names');
const { freeTextError, stripControlChars, hasControlChar: hasModelControlChar } = require('./routes/model-center/free-text');
// SQL Server 分隔标识符转义（] → ]]），生成 [schema].[table] 或 [table]
function quoteSqlServerIdent(schema, table) {
    const esc = s => s.replace(/\]/g, ']]');
    return schema ? `[${esc(schema)}].[${esc(table)}]` : `[${esc(table)}]`;
}
// H0（审三审 M1）：dim_config 类型守卫。校验假设 dim_config 是普通对象——
// 若以 JSON 字符串提交（`dim_config: "{...}"`），属性访问全 undefined 会绕过下方 changeTableName 校验，
// 但写库时 JSON.stringify 双重编码、读取时两次 JSON.parse（server.js 8818）还原出恶意对象，前端 truthy 拼进 DDL/ETL。
// 故在写入口强制：dim_config 必须是普通对象（非字符串/数组/其他），否则拒绝。返回 {ok:true} 或 {ok:false,msg}。
function isPlainObject(v) {
    return v !== null && typeof v === 'object' && !Array.isArray(v);
}
function validateDimConfigShape(dimConfig) {
    if (dimConfig === undefined || dimConfig === null) return { ok: true }; // 未提供，放行
    if (!isPlainObject(dimConfig)) {
        return { ok: false, msg: 'dim_config 必须是 JSON 对象，不接受字符串/数组等其他类型' };
    }
    return { ok: true };
}
// H0（审复审 M1 + 三审 LOW）：dim_config 里的变更追踪表名校验，供注册/编辑统一复用。
// 语义对齐前端 truthy 判断（model-script-gen.js generateDwdDDL 用 `enabled || false` + 非空 changeTableName 即拼进 DDL/ETL），
// 因此不能只在 `enabled===true` 时校验：只要提供了非空 changeTableName 就校验（防 enabled:"true" 字符串绕过）。
// 三审 LOW：两个位置（dwdConfig.changeTracking / 顶层 changeTracking）都校验，不用 || 只选一个（防双写污染）。
// 前置：调用前须先过 validateDimConfigShape 确保 dimConfig 是对象。返回 {ok:true} 或 {ok:false, msg}。

// 需求跟踪常量（v1.74.0 升级：问题跟踪 → 需求跟踪，方案见 docs/local/需求跟踪升级_方案_20260531_v1.1.md §1.4-§1.8）
// 类型 7 类（§1.4）：原"需求"过笼统被新 3 类覆盖、"变更请求"并入"数据治理需求"已砍
const ISSUE_TYPES = [
    '看板/报表需求',    // 业务方要"一个能持续看的东西"（PBI/帆软）；v1.1 唯一受模型硬闸门约束的类型
    '数据治理需求',     // 标准化、清洗、口径统一、字段对齐
    '数据应用需求',     // 专题分析、数据服务、模型支持
    '平台 bug',         // 原"缺陷"改名
    '数据质量',         // 数仓/源系统数据问题
    '源系统变更',       // BMS/HRD/CRM 上游变更通知
    '调度异常'          // FDL Webhook 自动入表
];
const ISSUE_SOURCES = ['业务方', '内部发现', '外包反馈', 'FDL自动'];
const ISSUE_PRIORITIES = ['P0', 'P1', 'P2', 'P3'];
// 状态机 6 态（§1.5）：加"已暂缓"（可激活）、"已拒绝"（终态不可激活）
const ISSUE_STATUSES = ['待处理', '处理中', '待验证', '已关闭', '已暂缓', '已拒绝'];
const ISSUE_STATUS_TRANSITIONS = {
    '待处理': ['处理中', '已暂缓', '已拒绝'],
    '处理中': ['待验证', '已暂缓'],
    '待验证': ['已关闭', '处理中'],         // 验证不通过回退处理中
    '已关闭': ['处理中'],                    // 已关闭可重开（如发现遗漏）
    '已暂缓': ['待处理'],                    // 激活回到待处理
    '已拒绝': []                              // 终态，不可激活
};
// 需求跟踪 schema 就绪标记（v1.74.0 C1 codex 06 H-2 + 07 复审 M-1：扩 ready/error 双态）：
//   - 初始 ready=false（schema 重建是 async，启动到重建完成有时间窗，期间须拦截避免打到未建完的表）
//   - 重建成功回调 → ready=true；硬门槛命中（有数据/计数未知错误）/ DDL 失败 → error=字符串 + ready 保持 false
//   需求跟踪写 endpoint 入口挂 requireIssueSchemaReady：error → 503 NOT_READY；!ready → 503 INITIALIZING。
//   "模块级降级"——只让需求跟踪接口不可用，collab/指标/数仓等其他模块照常服务。
const ISSUE_SCHEMA_STATE = { ready: false, error: null };
function requireIssueSchemaReady(req, res, next) {
    if (ISSUE_SCHEMA_STATE.error) {
        return res.status(503).json({
            error: '需求跟踪模块暂不可用：schema 未就绪',
            detail: ISSUE_SCHEMA_STATE.error,
            code: 'ISSUE_SCHEMA_NOT_READY'
        });
    }
    if (!ISSUE_SCHEMA_STATE.ready) {
        return res.status(503).json({
            error: '需求跟踪模块正在初始化，请稍后重试',
            code: 'ISSUE_SCHEMA_INITIALIZING'
        });
    }
    next();
}

// ── v1.75.0 优化 schema readiness（方案 §3.0）─────────────────────────────────
//   v1.75.0 给 issues 加 5 列（C4 拉群：dingtalk_chat_*）+ issue_comments 加 is_system（C2 系统评论）。
//   与 v1.74.5 ISSUE_REQUIRED_COLS（C1 必填列，缺失→全模块 503）**分层**：v1.75.0 新列缺失只走
//   本软降级标志，仅挡 C2 改人守卫 / C4 拉群两个**新**入口（返 503），不连累 C1-C5 已上线功能。
//   设计哲学与 v1.74.5 一致：模块级/入口级降级，不 process.exit（同进程 collab/指标/数仓不受牵连）。
const ISSUE_V1750_SCHEMA_STATE = { ready: false, error: null };
// v1.75.0 新列清单（migration 后 PRAGMA 复查这些列全部到位才置 ready）
const ISSUE_V1750_ISSUES_COLS = ['dingtalk_chat_id', 'dingtalk_open_conversation_id', 'dingtalk_chat_created_at', 'dingtalk_chat_created_by', 'dingtalk_chat_name'];
const ISSUE_V1750_COMMENTS_COLS = ['is_system'];
// 守门中间件：挂在依赖 v1.75.0 新列**写**路径的入口（C2 assign 守卫 / C4 create-chat）。
//   readiness=false → 503，避免 ALTER 失败被吞后入口运行期 SQL 崩（方案 §3.0 codex 30#1）。
function requireIssueV1750SchemaReady(req, res, next) {
    if (ISSUE_V1750_SCHEMA_STATE.error) {
        return res.status(503).json({
            error: '需求跟踪 v1.75.0 优化功能暂不可用：新增字段未就绪',
            detail: ISSUE_V1750_SCHEMA_STATE.error,
            code: 'ISSUE_V1750_SCHEMA_NOT_READY'
        });
    }
    if (!ISSUE_V1750_SCHEMA_STATE.ready) {
        return res.status(503).json({
            error: '需求跟踪 v1.75.0 优化功能正在初始化，请稍后重试',
            code: 'ISSUE_V1750_SCHEMA_INITIALIZING'
        });
    }
    next();
}

// ── 数据开发换壳·极简台账（issue_lite）schema readiness（换壳方案 v0.1 C1）────────
//   极简"数据开发"台账页用全新独立表 issue_lite（与 issues 物理隔离，不共用一行代码）。
//   全新表无历史数据，故无需 issues C1 的"有数据→硬门槛/DROP 重建"逻辑：直接 CREATE IF NOT EXISTS
//   + PRAGMA 复查关键列全部到位才 ready。未就绪 → 极简端点入口挂 requireIssueLiteSchemaReady 返 503
//   （模块级降级，不 process.exit，不连累 collab/指标/数仓/需求跟踪等同进程其他模块）。
const ISSUE_LITE_SCHEMA_STATE = { ready: false, error: null };
function requireIssueLiteSchemaReady(req, res, next) {
    if (ISSUE_LITE_SCHEMA_STATE.error) {
        return res.status(503).json({
            error: '数据开发台账模块暂不可用：schema 未就绪',
            detail: ISSUE_LITE_SCHEMA_STATE.error,
            code: 'ISSUE_LITE_SCHEMA_NOT_READY'
        });
    }
    if (!ISSUE_LITE_SCHEMA_STATE.ready) {
        return res.status(503).json({
            error: '数据开发台账模块正在初始化，请稍后重试',
            code: 'ISSUE_LITE_SCHEMA_INITIALIZING'
        });
    }
    next();
}

// ── 零星事项台账（快速通道，sys_quick_log）schema readiness ──────────────────────
//   方案 docs/local/系统迭代/系统迭代_零星事项台账_方案_20260801_v0.1.md。全新独立表，
//   建表位置与写法照 issue_lite（紧邻其后，见下方 db.serialize 块）；readiness 闸门同款：
//   CREATE TABLE IF NOT EXISTS 首启自建 + PRAGMA 复查关键列全部到位才 ready，未就绪 → 503。
//   端点在独立路由模块 routes/quick-log（工厂/DI 范式对齐 sys-iteration），本中间件作为
//   deps 注入该模块使用（该模块与 sys-iteration 内部基础设施零交集，见其文件头注释）。
const QUICK_LOG_SCHEMA_STATE = { ready: false, error: null };
function requireQuickLogSchemaReady(req, res, next) {
    if (QUICK_LOG_SCHEMA_STATE.error) {
        return res.status(503).json({
            error: '零星事项台账模块暂不可用：schema 未就绪',
            detail: QUICK_LOG_SCHEMA_STATE.error,
            code: 'QUICK_LOG_SCHEMA_NOT_READY'
        });
    }
    if (!QUICK_LOG_SCHEMA_STATE.ready) {
        return res.status(503).json({
            error: '零星事项台账模块正在初始化，请稍后重试',
            code: 'QUICK_LOG_SCHEMA_INITIALIZING'
        });
    }
    next();
}


// [#106 S3a] 主表初始化状态（只供 GET /api/health/ready 的 core 项读取，不被任何中间件使用）。语义：
//   - 失败汇入：initTable 里「失败后只记日志 / 静默忽略然后继续运行」的语句，失败时调 recordCoreInitFailure(err)（打开主库的回调不动：verify-instance-mode 钉死它与生产写法一致，
//     主库打不开时 initTable 不会执行，core 停在 NOT_READY）：
//     记下**首个**错误（原错误对象，对外只经 utils/health-ready 的 codeOfError 折成 SQLITE_* 之类的稳定 code，原文不出）并立刻 ready=false。
//     ALTER TABLE ... ADD COLUMN 的幂等失败（duplicate column name）是正常情况，经 coreAlterDone 过滤掉，不算失败。
//     这些语句失败后的行为（继续运行、原有日志）一律不变——只多记一笔状态；没有回调的语句失败仍走未捕获异常 → 进程退出，不在此列。
//     汇入 core 的范围：① initTable 里需求跟踪段到数据协作段之间以外的所有带回调语句（含 coreAlterDone）；② safeAlterAddColumn 的失败分支——**包括数据开发台账段里 issue_lite 的四个 safeAlterAddColumn
//     调用**（它们经 safeAlterAddColumn 内部汇入 core）；③ verifyV2CollabSchema（启动后结构巡检）：三个 PRAGMA table_info 的查询错误与缺列、system_configs 存在性查询的错误与缺表、assign_mode 巡检的查询错误、
//     collab_return_record 存在性（与 collab_quality_record 同一条查询）的错误与缺表——缺列 / 缺表用 code = CORE_SCHEMA_INCOMPLETE 的 Error（消息只含表名与缺失列名）。
//     **不汇入 core**：a) 需求跟踪（ISSUE_*）与零星事项台账两段的失败汇入各自的模块就绪标志；b) 数据开发台账段里 issue_lite 自己的建表 / 迁移失败汇入 ISSUE_LITE_SCHEMA_STATE；
//     c) 取数质量双校验的表存在性（collab_quality_record）与 7 列清单：runCollabQualityDualCheckMigration 的就绪校验（PRAGMA table_info(collab_quality_record) + 缺列检查）已经覆盖，归 collab_dualcheck 模块，避免跨模块重复归因；
//     d) 数据巡检：assign_mode 非法值、reason_type 非法值只记日志——那是数据内容不是结构，纳入就绪条件的话任何带这类数据的来源库派生出的实例都永远起不来。
//   - 完成：initTable 末尾那条排在 db.serialize 队列最后的 `SELECT 1` 回调触发时，若此前没有累计错误才置 ready=true；
//     它**不代表**队列之外的异步分支（建表回调里的种子数据、迁移）都已完成——这些分支各自失败时同样调 recordCoreInitFailure，
//     晚到的失败会把 ready 翻回 false（只增不减：一旦有错误就不再置回 true）。
const CORE_INIT_STATE = { ready: false, error: null };
function recordCoreInitFailure(err) {
    if (CORE_INIT_STATE.error === null) CORE_INIT_STATE.error = err instanceof Error ? err : new Error(String(err));
    CORE_INIT_STATE.ready = false;
}
/** ALTER TABLE ... ADD COLUMN / 迁移语句的回调：列已存在（duplicate column name）是幂等的正常情况，其余失败汇入 core */
function coreAlterDone(err) {
    if (err && !(err.message && err.message.includes('duplicate column name'))) recordCoreInitFailure(err);
}
/** 启动后结构巡检（verifyV2CollabSchema）发现缺列 / 缺表：汇入 core，code 固定 CORE_SCHEMA_INCOMPLETE；消息只含表名与缺失列名（对外只出 code，原文不出） */
function recordCoreSchemaIncomplete(detail) {
    recordCoreInitFailure(Object.assign(new Error(`core 结构不完整：${detail}`), { code: 'CORE_SCHEMA_INCOMPLETE' }));
}


// [#82 2026-09-16] 同族回退值清除（与 #76 的 DB/JWT 两把同理）：硬编码默认值随源码进公开镜像，
//   env 缺失时等于「webhook 签名密钥人人可知」。此处不 fail-closed 拒启——webhook 是可选入口，
//   缺配置时应当是「该入口不可用」而非「整个服务起不来」，故留空值，**并在 requireWebhookSecret
//   里补了一道「未配置即 503」的前置检查**（见该函数注释：空串会让空头绕过比较）。
const WEBHOOK_SECRET = process.env.WEBHOOK_SECRET || '';

// Ensure directories exist
if (!fs.existsSync(UPLOAD_DIR)) fs.mkdirSync(UPLOAD_DIR);
if (!fs.existsSync(ARCHIVE_DIR)) fs.mkdirSync(ARCHIVE_DIR);

// ==================== 数据库辅助函数 ====================
// Promise化的数据库操作，用于 async/await
const dbRunAsync = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        if (err) reject(err);
        else resolve(this);
    });
});

const dbGetAsync = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
        if (err) reject(err);
        else resolve(row);
    });
});

const dbAllAsync = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
        if (err) reject(err);
        else resolve(rows);
    });
});

/**
 * 生成变更摘要
 * @param {string} action - 操作类型
 * @param {object} beforeValue - 变更前值
 * @param {object} afterValue - 变更后值
 * @param {string} changeType - 变更类型
 * @returns {string} 变更摘要
 */
// #77 C2a：变更摘要与 PUT「是否有基本信息变化」判定共用的规范化比较（两处必须同一套口径）
const C2A_NORMALIZED_KEYS = new Set(['impl_note', 'design_notes', 'table_name', 'domain', 'update_cycle', 'config_mode',
    'table_comment', 'tech_owner', 'biz_owner', 'status', 'source_system', 'source_table', 'category', 'model_type']);
const { normForSummary } = require('./routes/model-center/info-fields');

function generateChangeSummary(action, beforeValue, afterValue, changeType, extraInfo) {
    if (action === 'CREATE') {
        return '创建模型';
    }

    if (action === 'DELETE') {
        return '删除模型';
    }

    if (action === 'UPDATE') {
        const changes = [];

        if (changeType === 'basic_info') {
            // 比较基本信息字段
            const fields = {
                table_comment: '表注释',
                tech_owner: '技术负责人',
                biz_owner: '业务负责人',
                status: '状态',
                source_system: '源系统',
                source_table: '源表',
                model_type: '模型类型',
                category: '分类',
                // #77 C2a：补缺的字段（对应 PUT 构造 afterValue 的同名键，必须成对维护，否则每次编辑都误报）
                impl_note: '实现说明',
                design_notes: '设计说明',
                table_name: '表名',
                domain: '业务域',
                update_cycle: '更新周期',
                config_mode: '配置方式'
            };
            // 按「空值等价；config_mode 空值视同 standard、category 视同 general、model_type 视同 TABLE」比较（normForSummary / C2A_NORMALIZED_KEYS，
            // 与 PUT 的 hasBasicInfoChange 同一套），避免 NULL 与 '' / 默认值之间的假阳性

            for (const [key, label] of Object.entries(fields)) {
                if (!beforeValue || !afterValue) continue;
                const differs = C2A_NORMALIZED_KEYS.has(key)
                    ? normForSummary(key, beforeValue[key]) !== normForSummary(key, afterValue[key])
                    : beforeValue[key] !== afterValue[key];
                if (differs) {
                    changes.push(label);
                }
            }
        }

        if (changeType === 'dim_config') {
            // 比较 DIM 配置
            const before = beforeValue?.dim_config || {};
            const after = afterValue?.dim_config || {};

            // 比较源表
            const beforeTables = (before.sourceTables || []).map(t => t.tableName).sort().join(',');
            const afterTables = (after.sourceTables || []).map(t => t.tableName).sort().join(',');
            if (beforeTables !== afterTables) {
                changes.push('源表配置');
            }

            // 比较字段
            const beforeFields = (before.selectedFields || []).map(f => f.sourceField).sort().join(',');
            const afterFields = (after.selectedFields || []).map(f => f.sourceField).sort().join(',');
            if (beforeFields !== afterFields) {
                changes.push('字段配置');
            }

            // 比较 SCD 类型
            if (before.scdType !== after.scdType) {
                changes.push('SCD类型');
            }

            // 比较派生字段
            const beforeDerived = (before.derivedFields || []).map(f => f.name).sort().join(',');
            const afterDerived = (after.derivedFields || []).map(f => f.name).sort().join(',');
            if (beforeDerived !== afterDerived) {
                changes.push('派生字段');
            }

            // 比较业务主键
            const beforeKeys = (before.businessKeys || []).sort().join(',');
            const afterKeys = (after.businessKeys || []).sort().join(',');
            if (beforeKeys !== afterKeys) {
                changes.push('业务主键');
            }
        }

        return changes.length > 0 ? `修改: ${changes.join(', ')}` : '更新模型';
    }

    if (changeType === 'script_edit') {
        return `编辑脚本: ${extraInfo || '未知文件'}`;
    }

    return action;
}

/**
 * 深度比较两个对象是否相等（用于判断 dim_config 是否真的发生变化）
 * @param {any} obj1 - 对象1
 * @param {any} obj2 - 对象2
 * @returns {boolean} 是否相等
 */

// ==================== 安全文件操作辅助函数 ====================
// 允许的文件操作目录白名单
const ALLOWED_FILE_DIRS = [UPLOAD_DIR, ARCHIVE_DIR];

/**
 * 验证路径是否在允许的目录范围内
 * @param {string} targetPath - 要验证的路径
 * @param {string} baseDir - 基础目录
 * @returns {boolean}
 */
function isPathSafe(targetPath, baseDir) {
    if (!targetPath || !baseDir) return false;

    const resolvedPath = path.resolve(targetPath);
    const resolvedBase = path.resolve(baseDir);

    // 确保路径在基础目录内且不是基础目录本身
    return resolvedPath.startsWith(resolvedBase + path.sep) && resolvedPath !== resolvedBase;
}

/**
 * 安全删除文件（同步版本）
 * @param {string} filePath - 相对文件路径
 * @param {string} baseDir - 基础目录（UPLOAD_DIR 或 ARCHIVE_DIR）
 * @returns {boolean} - 是否删除成功
 */
function safeDeleteFileSync(filePath, baseDir) {
    if (!filePath || !baseDir) return false;
    if (!ALLOWED_FILE_DIRS.includes(baseDir)) {
        logger.error(`Security warning: Invalid base directory: ${baseDir}`);
        return false;
    }

    const fullPath = path.join(baseDir, filePath);

    if (!isPathSafe(fullPath, baseDir)) {
        logger.error(`Security warning: Attempted to delete file outside allowed directory: ${fullPath}`);
        return false;
    }

    const resolvedPath = path.resolve(fullPath);

    if (!fs.existsSync(resolvedPath)) {
        return false;
    }

    try {
        fs.unlinkSync(resolvedPath);
        logger.debug(`File deleted: ${resolvedPath}`);
        return true;
    } catch (err) {
        logger.error(`Failed to delete file ${resolvedPath}:`, err.message);
        return false;
    }
}

// #121 C1a1：测试实例的运行时持锁探针——请求上下文中间件挂在最前面（先于各路由）。mcAls 只在测试实例（INSTANCE_CONFIG.kind === 'test'）创建；
//   正常模式与线实例为 undefined：不挂中间件、不装探针、写锁不做任何 ALS 调用（零开销）。探针本身在主库连接打开之后立刻安装（见下方 mcWriteLock）。
const mcAls = INSTANCE_CONFIG.kind === 'test' ? new (require('node:async_hooks').AsyncLocalStorage)() : undefined;
const mcProbeLib = mcAls ? require('./routes/model-center/write-lock-probe') : null;
const mcProbeContextMiddleware = mcProbeLib ? mcProbeLib.requestContextMiddleware(mcAls) : null;
if (mcProbeContextMiddleware) app.use(mcProbeContextMiddleware);
app.use(compression());
app.use(cors());
// #77 C2b-1（方案 v0.9 §4.3「请求体上限挂在全局解析器之前」）：实现对象两组路径（含子路径）的请求体上限必须先于下面的全局
//   50MB 解析器——路由内再查 Content-Length 已经晚了，也覆盖不了分块传输。两道中间件：
//   ① 媒体类型硬门：带请求体且 Content-Type 不是 application/json（允许带 charset 等参数）→ 415。body-parser 1.20.4 的
//      json 解析器遇到媒体类型不匹配会放行且不置 req._body（node_modules/body-parser/lib/types/json.js:120 起的 shouldParse 分支），
//      urlencoded 解析器只凭 req._body 判断跳过（lib/types/urlencoded.js:80），所以没有这道门，表单编码 / text/plain 请求会落进
//      后面全局 50MB 的 urlencoded 解析器；
//   ② 专用 JSON 解析器 limit 2.5mb（独立的传输层硬上限）：超限 413；成功解析后置 req._body，全局解析器不再二次处理。
//   「带请求体」判据 = Transfer-Encoding 存在，或 Content-Length 为数字且不为 0（与 type-is 的 hasBody 唯一差别：Content-Length: 0
//   且无 Transfer-Encoding 视为无请求体——某些客户端对无体的 DELETE 会带 Content-Length: 0 而不带 Content-Type，不应被 415 误拦）。
//   〔修复 1·W1〕前置门必须与业务路由「同一挂载点、同一套路径裁剪语义」：业务路由是 app.use('/api', router) + 相对路径，
//   所以前置门也做成挂在 /api 下的独立 Router + 相对路径。若直接在 app 上用绝对路径数组（'/api/model-impl-objects'），
//   `/api//model-impl-objects` 这类双斜杠路径不匹配前置门、却仍能被业务路由（先裁掉 /api 再匹配）命中——415 与 2.5MB 上限被绕过。
const IMPL_OBJECT_BODY_PATHS = ['/model-impl-objects', '/models/:id/impl-links'];
const implBodyGate = express.Router();
implBodyGate.use(IMPL_OBJECT_BODY_PATHS, (req, res, next) => {
    const te = req.headers['transfer-encoding'];
    const cl = req.headers['content-length'];
    const hasBody = te !== undefined || (cl !== undefined && cl !== '' && !Number.isNaN(Number(cl)) && Number(cl) !== 0);
    if (hasBody) {
        const mediaType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
        if (mediaType !== 'application/json') {
            return res.status(415).json({ error: '请求体必须是 application/json', code: 'UNSUPPORTED_MEDIA_TYPE' });
        }
    }
    next();
});
implBodyGate.use(IMPL_OBJECT_BODY_PATHS, bodyParser.json({ limit: '2.5mb' }));
app.use('/api', implBodyGate);
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));
// [#106 W4 / S6a] HTML 缓存串自动注入：页面里本地 JS/CSS 引用写 `X?v=auto`，由本中间件替换成 X 的内容指纹（sha256 前 12 位），
//   并按最终响应体算强 ETag。**必须挂在下面的 express.static(public) 之前**，且只挂这一次：凡是 static 会以 HTML 文件字节作答的请求
//   （含大小写 / `::$DATA` / `%5C` / 目录默认页等 Windows 别名，以及 URL 里带 `#` / 空白 / NBSP 时 parseurl 改走 url.parse 的那类写法）
//   都由它注入后作答或拒绝，不会落到 static 吐未注入的原文。路径口径 = parseurl fastparse + send 0.19，自检有逐 URL 对拍用例。
//   不碰 /api、/uploads、/archive（这些请求解析不到 public 里的 HTML，原样 next）。逻辑与自检见 utils/html-asset-fingerprint.js、
//   scripts/verify-html-asset-fingerprint.js。
const { createHtmlAssetInjector } = require('./utils/html-asset-fingerprint');
app.use(createHtmlAssetInjector({ publicDir: path.join(__dirname, 'public'), log: logger, startupStamp: String(Date.now()) }));
app.use(express.static(path.join(__dirname, 'public'), {
    maxAge: '7d', // 静态资源默认缓存7天（JS/CSS/图片等）
    setHeaders: (res, filePath) => {
        if (/\.html?$/i.test(filePath)) {
            // HTML 文件用协商缓存（ETag），而非完全禁止缓存；扩展名不分大小写（Windows 上 P.HTML 与 p.html 是同一个文件），.htm 同理
            res.setHeader('Cache-Control', 'no-cache'); // 每次验证ETag，命中则304
            res.removeHeader('Pragma');
        }
        // 带 ?v=auto 的资源请求（页面未经注入就发出时才会出现）不给 7 天强缓存，否则浏览器会把 `?v=auto` 这个固定串缓存 7 天
        //   解析**原始查询串**，不读 req.query（qs 会把 `?v[x]=1&v=auto` 合并成对象，精确的 v=auto 就看不见了）。
        //   只用 JS 内置：verify-it-reconcile-r4-cases.js 在只含 app / express / path / fs 的 vm 沙箱里执行这段原文。
        const rawUrl = (res.req && (res.req.url || res.req.originalUrl)) || '';
        const qMark = rawUrl.indexOf('?');
        if (qMark >= 0) {
            let query = rawUrl.slice(qMark + 1);
            const hashAt = query.indexOf('#');
            if (hashAt >= 0) query = query.slice(0, hashAt);
            const pairs = query.split('&');
            for (let i = 0; i < pairs.length; i++) {
                const eq = pairs[i].indexOf('=');
                let key = eq < 0 ? pairs[i] : pairs[i].slice(0, eq);
                let val = eq < 0 ? '' : pairs[i].slice(eq + 1);
                try {
                    key = decodeURIComponent(key.replace(/\+/g, ' '));
                    val = decodeURIComponent(val.replace(/\+/g, ' '));
                } catch (e) {
                    continue; // 解码失败的段跳过
                }
                if (key === 'v' && val === 'auto') {
                    res.setHeader('Cache-Control', 'no-cache');
                    break;
                }
            }
        }
    }
}));
// Serve uploaded and archived files
// 鉴权唯一入口收紧（三模块统一）：issue-lite / quick-log / legacy-archive 三个模块的附件物理落在
//   uploads/<模块>/ 下但**不走无鉴权静态服务**，强制走各自的鉴权下载端点——
//     issue-lite    → GET /api/issue-lite/attachments/:aid/download（authenticateToken + isPathSafe + res.download）
//     quick-log     → GET /api/quick-logs/attachments/:attId/download
//     legacy-archive→ GET /api/legacy-archive/images/:batchId/:file（inline 展示）
//   区别于 collab/issues 老附件（沿用静态服务 + 文件名不可猜）：这三个模块数据敏感，收紧为鉴权唯一入口。
//
// ⚠️ %编码绕过修复（S-SEC，2026-08-21 用户裁定连带修·A3 阶段 legacy-archive 已先修·本次合并三处）：
//   早前写法把每个模块挂在**字面前缀** `app.use('/uploads/<模块>', ...)`——express@4.22.1 下 app.use(prefix,...)
//   的挂载点匹配用**未解码**的原始 req.url 做前缀判断，而下方 express.static→send 取文件前会先 decodeURIComponent
//   一次，两处解码时机不一致：`/uploads/issue%2Dlite/...`（%2D=-）、`/uploads/%69ssue-lite/...`（%69=i）、
//   `/uploads/issue-lite%2F...`（%2F=/）三形态均绕过字面前缀行、落到无鉴权 express.static 吐原文（三模块
//   逐字复现坐实·repro_issuelite_quicklog.js 5 变体泄漏）。修法=改挂在更宽的 `/uploads` 前缀，中间件内按
//   "解析后真实落盘路径的容器归属"判定，而非对 URL 串做词法正则。
//
//   为什么用 realpath 容器归属而非词法正则（codex 13 HIGH + codex 14 建议·物理探针实证定型）：
//   词法正则要逐个对齐 send/Windows 的路径规范化 quirk，是打地鼠——已实证漏过的：反斜杠分隔符 %5C
//   （send 把 \ 当分隔符）、真 ./.. 从放行同级(collab)横切到受限同级、上述的 %2F/%5C 编码变体；还有
//   条件性风险面 8.3 短名（ISSUE~1 别名 issue-lite）、junction/reparse point、大小写、段尾点空格。
//   改为：path.join(UPLOAD_DIR, decodedPath) 解 \ 与 ./.. 词法层 → realpath 再解 8.3/junction/大小写/
//   尾点空格到唯一真相 → 判其是否落在三受限目录容器内。send 自身 root-jail 仍挡 ..逃逸 upload 根（404）。
//   collab/issues 等真实落点不在三受限目录 → next() 照常走静态服务，不受影响。
//   注：realpath 每请求一次同步 FS 调用，内网低频可接受；受限目录真实路径启动时算一次缓存。
//   ⚠️ 残余风险（codex 15·登记接受·依赖部署不变量「uploads 卷对应用外部不可写、无用户可控 junction 创建」）：
//     ① realpath 检查与 express.static 读取非原子=TOCTOU 窗口（攻击者若能在窗口内把公开路径换成指向受限
//        目录的 junction 可绕过）——前提=对 uploads 有 FS 写权限=已沦陷，HTTP 用户无 FS 访问故不成立；
//     ② UPLOADS_PROTECTED_DIRS 启动缓存：受限目录运行中被删/换 junction 则缓存过期——同款 FS 写前提。
//     两者均为"已控制文件系统才能利用"，非 URL 层缺陷；内网单机 uploads 仅 app 经 multer 写常规文件。
//   异常处理 fail-closed（codex 15 MED）：realpath 仅 ENOENT/ENOTDIR（路径不存在）退词法解析（send 也 404，
//     两侧一致不泄漏）；EACCES/EIO/未知错误 = 无法确认真实归属 → 不放行（403），绝不 fail-open。
// #121 C2a：原解码 / 真实路径 / 四目录判定迁入模块，随后叠加迁移清单；启动期只读加载。
const uploadsGuard = require('./routes/model-center/uploads-guard').createUploadsGuard({ uploadDir: UPLOAD_DIR, logger });
app.use('/uploads', uploadsGuard.middleware);
app.use('/uploads', express.static(UPLOAD_DIR));
app.use('/archive', uploadsGuard.archiveMiddleware);

// ... Database init code remains same ...
// Initialize Database
const db = new sqlite3.Database(DB_FILE, (err) => {
    if (err) {
        logger.error('Error opening database', err.message);
    } else {
        logger.info('Connected to Task Pool database.');
        // v1.70.0 codex 24 审 #4：BEGIN IMMEDIATE 遇 SQLITE_BUSY 等待 5s 再放弃
        // 防 v1.70.0 insertFailedAttachments 在少量并发写入时把业务失败误升级为 500 持久化异常
        db.run('PRAGMA busy_timeout = 5000', (e) => {
            if (e) logger.warn(`PRAGMA busy_timeout 设置失败: ${e.message}`);
            else logger.info('PRAGMA busy_timeout = 5000ms 已设置');
        });
        initTable();
        // M-1（codex 末次审）：correction schema 初始化挪到此处（busy_timeout + initTable 之后），
        //   保持原 correction 建表时序零变更。correctionModule 在文件后部实例化（deps 齐），
        //   本 db 回调异步晚于顶层执行、此时已就绪。
        correctionModule.initSchema();
        // 系统迭代模块 C1：紧跟 correction 之后建 sys 四表（同位置同时序，§1.4）。
        //   readiness 未就绪期间 sys-* 端点 503（首启短暂窗口）。sysIterModule 在文件后部实例化。
        sysIterModule.initSchema();
        // 周期取数推送模块 集成点1：紧跟 sys-iteration 之后建 periodic 三表（同位置同时序）。
        //   readiness 未就绪期间 periodic-* 端点 503（首启短暂窗口）。periodicFetchModule 在文件后部实例化。
        periodicFetchModule.initSchema();
        // 历史台账归档模块 Phase A2（M1 修正：与上方三先例同位置同时序，防 DDL 抢跑 busy_timeout
        //   撞 SQLITE_BUSY 永久 503）：紧跟 periodic-fetch 之后建 legacy_archive 三表。require+工厂
        //   实例化仍留在原挂载点（文件后部 ~L20440），此刻 const legacyArchiveModule 已完成赋值
        //   （本回调异步晚于顶层同步执行，同 correction/sys-iteration/periodic 三先例的既有前提）。
        legacyArchiveModule.initSchema();
        // 信息化资产轻量台账 C1（D10 独立连接）：本模块不复用本 db 共享连接，initSchema 内部
        //   自行 new sqlite3.Database(DB_FILE) 另开一个连接，故此处调用不依赖本回调的 db 对象，
        //   只是沿用与上方四先例同位置同时序的惯例（紧跟 legacy-archive 之后）。
        itLedgerModule.initSchema();
        // 项目管理（系统建设记录，#113）：同 it-ledger 自开独立连接，沿用同位置惯例（紧跟其后）。
        sysbuildModule.initSchema();
        // 故障记录：同样复用项目管理模块的连接层自开独立连接，紧跟 sysbuild 之后。
        incidentModule.initSchema();
        uploadsGuard.start(dbAllAsync);
        // #77 C2b-2：实现对象启动序列（等 model_impl_objects 建好 → norm_v1 幂等重算 → 排定每日 07:30 核验）。
        //   implObjectsModule 在文件后部实例化（本回调异步晚于顶层同步执行，同上方各模块先例）；失败只记日志，不阻断服务。
        implObjectsModule.startBackground();
    }
});

// #121 C1a1：模型中心共用写锁（进程内唯一实例，实现对象模块与 C1a2 起的模型写点共用同一把互斥锁）+ 测试实例的运行时持锁探针。
//   探针必须在主库连接上、任何写语句发出之前安装（上面回调是异步执行的，此处同步执行先于它）；只在测试实例装，写入 <数据根>/mc-write-probe.jsonl。
//   待入锁名单见 routes/model-center/write-lock-pending.js；C1a2起七个保留路由已入锁；注册 / 批量注册、删除 / 恢复、保存和信息编辑均共用同一把锁。C1e1已删除独立DIM验收，名单仅剩C7封闭任务组。
const mcWriteLock = require('./routes/model-center/write-lock').createWriteLock({ db, logger, als: mcAls });
if (mcAls) {
    mcProbeLib.installWriteProbe(db, {
        als: mcAls,
        pending: require('./routes/model-center/write-lock-pending'),
        logFile: path.join(INSTANCE_CONFIG.dataRoot, mcProbeLib.PROBE_LOG_FILE),   // 文件名单一来源（scripts/lib/probe-log.js 停止时读同一个常量）
        logger,
    });
}
// #121 C1a2：server.js 的模型写点入共用写锁用这一个 withWriteLock（错误码 MC_CODES：MC_LOCK_BUSY / MC_TX_BUSY / MC_TX_LOST）；只建一次，各路由复用。
//   写点分类守卫按「const X = <任意>.scoped(…) 的绑定标识符」识别锁函数，改名 / 换声明形态要同步守卫。
const mcLock = mcWriteLock.scoped(MC_CODES, { logTag: 'mc-write' });
// #121 C1b1：注册 / 批量注册（POST /api/models、POST /api/models/batch）的预检 + 事务体 + 取锁都在 routes/model-center/register.js（锁由 mcWriteLock.scoped 派生，与上面的 mcLock 同一把互斥量）；
//   写点分类守卫要求事务内函数与取锁调用同文件，所以这两个路由不再在 server.js 里写 mcLock(…)。
const registerModule = require('./routes/model-center/register').createRegister({ writeLock: mcWriteLock, get: dbGetAsync, all: dbAllAsync, run: dbRunAsync, logger });
// #121 C1b2：删除 / 恢复（DELETE /api/models/:id、POST /api/models/:id/restore）的预检 + 事务体 + 取锁都在 routes/model-center/lifecycle.js（同样由 mcWriteLock.scoped 派生，与 mcLock 同一把互斥量）；
//   同样因为写点分类守卫要求事务内函数与取锁调用同文件，两个路由不在 server.js 里写 mcLock(…)。canEditModel 供删除的锁内预检做权限判定（函数声明，已提升）。
const lifecycleModule = require('./routes/model-center/lifecycle').createLifecycle({ writeLock: mcWriteLock, get: dbGetAsync, all: dbAllAsync, run: dbRunAsync, logger, canEditModel });
app.use(require('./routes/model-center/save-version').createSaveRouter({ lifecycle: lifecycleModule, authenticateToken, logger }));
app.use(require('./routes/model-center/model-info').createInfoRouter({ lifecycle: lifecycleModule, authenticateToken, requireNonViewer, logger }));
app.use(require('./routes/model-center/version-read').createVersionReadRouter({ writeLock: mcWriteLock, get: dbGetAsync, all: dbAllAsync, authenticateToken, logger }));
app.use(require('./routes/model-center/model-page-state').createModelPageStateRouter({ writeLock: mcWriteLock, get: dbGetAsync, authenticateToken, canEditModel, canOperateModel, logger }));
app.use(require('./routes/model-center/legacy-attachments').createLegacyAttachmentsRouter({ writeLock: mcWriteLock, get: dbGetAsync, all: dbAllAsync, authenticateToken, uploadDir: UPLOAD_DIR, archiveDir: ARCHIVE_DIR, logger }));
app.use(require('./routes/model-center/publish').createPublishRouter({ writeLock: mcWriteLock, get: dbGetAsync, all: dbAllAsync, run: dbRunAsync, authenticateToken, canOperateModel, logger }));

function initTable() {
    // 创建用户表
    db.run(`CREATE TABLE IF NOT EXISTS users (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        username TEXT UNIQUE NOT NULL,
        password TEXT NOT NULL,
        display_name TEXT,
        role TEXT DEFAULT 'user',
        status TEXT DEFAULT 'active',
        created_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            // 检查是否存在管理员账户,不存在则创建默认管理员
            db.get("SELECT id FROM users WHERE username = 'admin'", [], async (err, row) => { if (err) recordCoreInitFailure(err);
                if (!row) {
                    try {
                        const hashedPassword = await bcrypt.hash('change_me_on_first_login', 10);
                        db.run(
                            "INSERT INTO users (username, password, display_name, role, created_at) VALUES (?, ?, ?, ?, datetime('now', 'localtime'))",
                            ['admin', hashedPassword, '管理员', 'admin'],
                            (err) => { if (err) recordCoreInitFailure(err);
                                if (!err) logger.info('默认管理员账户已创建: admin/change_me_on_first_login');
                            }
                        );
                    } catch (e) {
                        console.error('创建默认管理员失败:', e);
                        recordCoreInitFailure(e);
                    }
                }
            });
        }
    });

    // 创建模型总表 (Model Registry)
    db.run(`CREATE TABLE IF NOT EXISTS data_models (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        layer TEXT NOT NULL,          -- 数仓分层: ODS, DWD, ADS, DIM
        domain TEXT,                  -- 业务域: TRADE, USER, etc.
        table_name TEXT UNIQUE NOT NULL, -- 英文表名
        table_comment TEXT,           -- 中文描述
        tech_owner TEXT,             -- 技术负责人
        biz_owner TEXT,              -- 业务负责人
        update_cycle TEXT,            -- 更新周期: di, df, da
        status TEXT DEFAULT 'ONLINE', -- 状态: CREATED, DEVELOPING, REVIEWING, ONLINE, OFFLINE
        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
        updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            // 迁移: 添加源系统相关字段(如果不存在)
            db.run("ALTER TABLE data_models ADD COLUMN source_system TEXT", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN source_table TEXT", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN model_type TEXT DEFAULT 'TABLE'", coreAlterDone);
            // 迁移: 添加创建者ID字段(用于权限控制)
            db.run("ALTER TABLE data_models ADD COLUMN created_by_id INTEGER", coreAlterDone);
            // 迁移: 添加资产分类字段 (core: 核心资产, general: 一般资产)
            db.run("ALTER TABLE data_models ADD COLUMN category TEXT DEFAULT 'general'", coreAlterDone);
            // 迁移: 添加DIM层配置字段 (JSON格式，存储SCD配置、源表、字段等)
            db.run("ALTER TABLE data_models ADD COLUMN dim_config TEXT", coreAlterDone);
            // 迁移: 添加软删除字段
            db.run("ALTER TABLE data_models ADD COLUMN is_deleted INTEGER DEFAULT 0", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN deleted_at DATETIME", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN deleted_by INTEGER", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN delete_reason TEXT", coreAlterDone);
            // 迁移: 添加脚本保存相关字段
            db.run("ALTER TABLE data_models ADD COLUMN script_path TEXT", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN script_saved_at DATETIME", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN script_saved_by TEXT", coreAlterDone);
            // 迁移: 添加脚本人工编辑标记字段
            db.run("ALTER TABLE data_models ADD COLUMN script_modified INTEGER DEFAULT 0", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN script_modified_by TEXT", coreAlterDone);
            db.run("ALTER TABLE data_models ADD COLUMN script_modified_at DATETIME", coreAlterDone);
            // 迁移: 添加配置模式字段（standard=标准配置, custom=自定义脚本）
            db.run("ALTER TABLE data_models ADD COLUMN config_mode TEXT DEFAULT 'standard'", coreAlterDone);
            // 迁移: 添加设计备注字段（记录模型设计决策的原因）
            db.run("ALTER TABLE data_models ADD COLUMN design_notes TEXT", coreAlterDone);
            // 迁移: 添加伴生表从属字段（指向主表 model id，NULL 表示非伴生表）
            db.run("ALTER TABLE data_models ADD COLUMN companion_of INTEGER", coreAlterDone);
            // 迁移 (#77 C1a): 配置版本号——会改变模型产出的写入 +1（方案 v0.9 §4.1.1）；回填由 scripts/migrate-model-config-rev.js 负责
            db.run("ALTER TABLE data_models ADD COLUMN config_rev INTEGER NOT NULL DEFAULT 1", coreAlterDone);
            // 迁移 (#77 C2a): 实现说明（B 类字段：现在怎么跑；不触发 config_rev 递增，方案 v0.9 §4.1.1 / §4.2）
            db.run("ALTER TABLE data_models ADD COLUMN impl_note TEXT", coreAlterDone);
            require('./routes/model-center/version-schema').initVersionSchema(db, coreAlterDone);
        }
    });

    // 创建模型变更日志表
    db.run(`CREATE TABLE IF NOT EXISTS model_change_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_id INTEGER,                    -- 关联模型ID
        model_name TEXT,                     -- 冗余存储表名（防删除后无法查询）
        action TEXT NOT NULL,                -- 操作类型: CREATE / UPDATE / DELETE
        change_type TEXT,                    -- 变更类型: basic_info / dim_config / full_delete
        before_value TEXT,                   -- 变更前JSON
        after_value TEXT,                    -- 变更后JSON
        change_summary TEXT,                 -- 变更摘要（人可读）
        operator_id INTEGER,                 -- 操作人ID
        operator_name TEXT,                  -- 操作人姓名
        created_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`);

    // #77 C2b-1（方案 v0.9 §4.3）：实现对象两表。字段与方案 SQL 一一对应，C2b-2 才用到的核验列（hash_algo / prod_* /
    //   verified_at / last_*）一次建全。不写外键：本项目从未开启 PRAGMA foreign_keys（见下方「FK CASCADE 说明」注释），完整性由
    //   routes/model-center/impl-objects.js 在模块互斥锁内的事务里保证。部分唯一索引放在建表回调里创建，保证表先于索引存在。
//   〔修复 1·L2〕身份唯一不区分大小写（schema_name / obj_name 加 COLLATE NOCASE，与 SQL Server 默认排序规则一致；表未上线，直接改建表 SQL）。
    db.run(`CREATE TABLE IF NOT EXISTS model_impl_objects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        obj_type TEXT NOT NULL,          -- PROC / VIEW / TRIGGER / FDL_TASK / TABLE
        db_connection_id INTEGER,        -- 过程 / 视图 / 触发器 / 表 所在库；FDL_TASK 为空
        schema_name TEXT,
        obj_name TEXT NOT NULL,
        summary TEXT,                    -- 对象自身说明（与挂接职责不同）
        reg_source TEXT,                 -- 登记源码（仅 PROC / VIEW / TRIGGER）
        reg_hash TEXT, doc_path TEXT, doc_hash TEXT, doc_reported_at TEXT,
        hash_algo TEXT,                  -- 规范化算法版本 norm_v1（§4.4）；C2b-1 的占位 raw_v0 在启动时重算
        prod_hash TEXT, prod_missing INTEGER DEFAULT 0, verified_at TEXT,
        last_attempt_at TEXT, last_error TEXT,
        is_deleted INTEGER DEFAULT 0, created_at TEXT, updated_at TEXT, created_by TEXT, updated_by TEXT
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (err) return logger.error('创建 model_impl_objects 失败:', err.message);
        db.run(`CREATE UNIQUE INDEX IF NOT EXISTS idx_impl_obj_identity
            ON model_impl_objects(obj_type, IFNULL(db_connection_id,0), IFNULL(schema_name,'') COLLATE NOCASE, obj_name COLLATE NOCASE) WHERE is_deleted = 0`,
            (idxErr) => { if (idxErr) recordCoreInitFailure(idxErr); if (idxErr) logger.error('创建 idx_impl_obj_identity 失败:', idxErr.message); });
    });
    db.run(`CREATE TABLE IF NOT EXISTS model_impl_links (
        model_id INTEGER NOT NULL, object_id INTEGER NOT NULL,
        role TEXT NOT NULL,               -- 对该模型的职责，如「A/B 切换发布」
        sort_no INTEGER NOT NULL DEFAULT 0, created_at TEXT, created_by TEXT,
        PRIMARY KEY (model_id, object_id)
    )`, (err) => { if (err) recordCoreInitFailure(err); if (err) logger.error('创建 model_impl_links 失败:', err.message); });

    // 创建源系统字典表
    db.run(`CREATE TABLE IF NOT EXISTS sys_source_systems (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,    -- 系统代码: BMS, CRM, ERP
        name TEXT NOT NULL,           -- 系统名称: 业务管理系统
        description TEXT,
        created_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            // 初始化默认源系统
            db.get("SELECT count(*) as count FROM sys_source_systems", [], (err, row) => { if (err) recordCoreInitFailure(err);
                if (!err && row.count === 0) {
                    const stmt = db.prepare("INSERT INTO sys_source_systems (code, name, description) VALUES (?, ?, ?)");
                    stmt.run("BMS", "业务管理系统", "Business Management System - 业务管理核心系统");
                    stmt.finalize();
                    logger.info("Initialized default source system: BMS");
                }
            });
            // 更新已有的BMS记录名称
            db.run("UPDATE sys_source_systems SET name = '业务管理系统', description = 'Business Management System - 业务管理核心系统' WHERE code = 'BMS'");
            // HRD 源系统注册（v1.88.0 多方言接入，2026-06-22）：INSERT OR IGNORE 幂等
            // —— BMS 那段 seed 只在空库（count===0）跑、补不进存量生产库，故 HRD 用幂等写法确保存量库也生效，
            //    使前端"源系统"下拉（GET /api/source-systems 读本表）可选 HRD。短期源系统仅 BMS + HRD。
            db.run("INSERT OR IGNORE INTO sys_source_systems (code, name, description) VALUES ('HRD', '人力资源系统', 'HRD 人力资源系统 - MySQL 源')");
        }
    });

    // 创建业务域字典表
    db.run(`CREATE TABLE IF NOT EXISTS sys_domains (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code TEXT UNIQUE NOT NULL,    -- 域代码: trade, user
        name TEXT NOT NULL,           -- 域名称: 交易域, 用户域
        description TEXT,
        status TEXT DEFAULT 'active', -- 状态: active/deprecated
        created_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            // 添加 status 字段 (兼容旧表)
            db.run("ALTER TABLE sys_domains ADD COLUMN status TEXT DEFAULT 'active'", coreAlterDone);
            // 初始化默认域
            db.get("SELECT count(*) as count FROM sys_domains", [], (err, row) => { if (err) recordCoreInitFailure(err);
                if (!err && row.count === 0) {
                    const stmt = db.prepare("INSERT INTO sys_domains (code, name, description, status) VALUES (?, ?, ?, 'active')");
                    stmt.run("contract", "合同域", "合同管理相关业务");
                    stmt.run("bidding", "招投标域", "招投标相关业务");
                    stmt.finalize();
                    logger.info("Initialized default domains: contract, bidding");
                }
            });
        }
    });

    // ==================== ODS 自动验收相关表 ====================

    // 创建数据库连接配置表
    db.run(`CREATE TABLE IF NOT EXISTS db_connections (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL,               -- 连接名称
        type TEXT DEFAULT 'sqlserver',    -- 数据库类型
        host TEXT NOT NULL,               -- 服务器地址
        port INTEGER DEFAULT 1433,        -- 端口
        database TEXT NOT NULL,           -- 数据库名
        default_schema TEXT DEFAULT 'dbo', -- 默认 Schema
        username TEXT NOT NULL,           -- 用户名
        password TEXT NOT NULL,           -- 密码（加密存储）
        is_default INTEGER DEFAULT 0,     -- 是否默认连接
        connection_type TEXT DEFAULT 'warehouse', -- 连接类型: warehouse(数仓) / source(源系统)
        source_system_code TEXT,          -- 源系统代码（如 BMS），用于关联模型的 source_system 字段
        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
        updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table db_connections created or already exists");
            // 迁移：添加新字段
            db.run("ALTER TABLE db_connections ADD COLUMN connection_type TEXT DEFAULT 'warehouse'", coreAlterDone);
            db.run("ALTER TABLE db_connections ADD COLUMN source_system_code TEXT", coreAlterDone);
        }
    });

    // 创建全局验收配置表
    db.run(`CREATE TABLE IF NOT EXISTS validation_config (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        config_key TEXT UNIQUE NOT NULL,  -- 配置项
        config_value TEXT NOT NULL,       -- 配置值
        description TEXT,                 -- 说明
        updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            // 初始化默认验收配置
            db.get("SELECT count(*) as count FROM validation_config", [], (err, row) => { if (err) recordCoreInitFailure(err);
                if (!err && row.count === 0) {
                    const defaultConfigs = [
                        { key: 'null_rate_threshold', value: '5', desc: '空值率阈值（百分比）' },
                        { key: 'min_row_count', value: '0', desc: '最小数据量阈值' },
                        { key: 'audit_fields', value: 'dw_load_ts,dw_src_sys,dw_batch_id', desc: '审计字段（逗号分隔）' }
                    ];
                    const stmt = db.prepare("INSERT INTO validation_config (config_key, config_value, description) VALUES (?, ?, ?)");
                    defaultConfigs.forEach(c => stmt.run(c.key, c.value, c.desc));
                    stmt.finalize();
                    logger.info("Initialized default validation config");
                }
            });
        }
    });

    // 创建验收记录表
    db.run(`CREATE TABLE IF NOT EXISTS model_test_records (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        model_id INTEGER NOT NULL,        -- 关联模型 ID
        table_name TEXT NOT NULL,         -- 表名（冗余存储）
        test_time DATETIME DEFAULT (datetime('now', 'localtime')),
        test_user TEXT,                   -- 执行人
        test_user_id INTEGER,             -- 执行人 ID
        overall_result TEXT DEFAULT 'pending', -- 总体结果: pass/fail/pending
        total_rows INTEGER DEFAULT 0,     -- 数据总量
        detail_json TEXT,                 -- 详细检查结果（JSON）
        db_connection_id INTEGER,         -- 使用的数据库连接
        execution_time_ms INTEGER,        -- 执行耗时（毫秒）
        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (model_id) REFERENCES data_models(id),
        FOREIGN KEY (db_connection_id) REFERENCES db_connections(id)
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table model_test_records created or already exists");
            // 迁移: 添加 invalidated 字段（withdraw 时标记旧验收记录失效）
            db.run("ALTER TABLE model_test_records ADD COLUMN invalidated INTEGER DEFAULT 0", coreAlterDone);
            // 迁移 (#77 C1a): 验收记录抄录验收开始时的模型 config_rev（可空；NULL = 不属于当前版本，保守按需复验）
            db.run("ALTER TABLE model_test_records ADD COLUMN config_rev INTEGER", coreAlterDone);
        }
    });

    // ==================== 指标管理表 ====================
    // 指标定义主表
    db.run(`CREATE TABLE IF NOT EXISTS metrics (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        metric_code TEXT UNIQUE NOT NULL,     -- 唯一标识 (英文)，如 GMV_MONTH
        metric_name TEXT NOT NULL,            -- 指标中文名
        biz_def TEXT,                         -- 业务定义
        tech_def TEXT,                        -- 技术口径 (SQL)
        domain_id INTEGER,                    -- 关联 sys_domains.id
        metric_type TEXT DEFAULT 'atomic',    -- atomic(原子) / derived(派生) / composite(复合)
        formula TEXT,                         -- 计算公式（复合指标），如 FIN_001 / FIN_004 * 100
        parent_metric_id INTEGER,             -- 派生指标的父指标 ID（原子指标）
        data_type TEXT,                       -- DECIMAL / INTEGER / PERCENT
        unit TEXT,                            -- 元 / 人 / 次 / %
        owner_id INTEGER,                     -- 关联 users.id
        status TEXT DEFAULT 'active',         -- active / deprecated
        version INTEGER DEFAULT 1,            -- 当前版本号
        linked_model_id INTEGER,              -- 关联 data_models.id (可选)
        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
        updated_at DATETIME DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (domain_id) REFERENCES sys_domains(id),
        FOREIGN KEY (owner_id) REFERENCES users(id),
        FOREIGN KEY (parent_metric_id) REFERENCES metrics(id),
        FOREIGN KEY (linked_model_id) REFERENCES data_models(id)
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table metrics created or already exists");
            // 迁移：为已有数据库补充新字段
            db.run(`ALTER TABLE metrics ADD COLUMN formula TEXT`, coreAlterDone);
            db.run(`ALTER TABLE metrics ADD COLUMN parent_metric_id INTEGER REFERENCES metrics(id)`, coreAlterDone);
            db.run(`ALTER TABLE metrics ADD COLUMN sort_order INTEGER DEFAULT 0`, coreAlterDone);
            db.run(`ALTER TABLE metrics ADD COLUMN dax_def TEXT`, coreAlterDone);
            db.run(`ALTER TABLE metrics ADD COLUMN source_table TEXT`, coreAlterDone);
            db.run(`ALTER TABLE metrics ADD COLUMN metric_category TEXT DEFAULT 'basic'`, (coreStmtErr) => { coreAlterDone(coreStmtErr);
                // 将 assess_ 前缀的指标标记为 assessment
                db.run(`UPDATE metrics SET metric_category = 'assessment' WHERE metric_code LIKE 'assess_%' AND (metric_category IS NULL OR metric_category = 'basic')`, coreAlterDone);
            });
            db.run(`ALTER TABLE metrics ADD COLUMN assess_dept TEXT`, coreAlterDone);
            db.run(`ALTER TABLE metrics ADD COLUMN assess_note TEXT`, coreAlterDone);
        }
    });

    // 指标历史版本表
    db.run(`CREATE TABLE IF NOT EXISTS metrics_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        metric_id INTEGER NOT NULL,           -- 关联 metrics.id
        version INTEGER NOT NULL,             -- 版本号
        metric_code TEXT,                     -- 快照
        metric_name TEXT,
        biz_def TEXT,
        tech_def TEXT,
        change_reason TEXT,                   -- 变更原因
        updated_by INTEGER,                   -- 关联 users.id
        updated_at DATETIME DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (metric_id) REFERENCES metrics(id),
        FOREIGN KEY (updated_by) REFERENCES users(id)
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table metrics_history created or already exists");
        }
    });

    // 指标标签定义表
    db.run(`CREATE TABLE IF NOT EXISTS metrics_tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        tag_name TEXT UNIQUE NOT NULL,        -- 标签名，如"核心指标"
        color TEXT DEFAULT '#d97706',         -- 标签颜色
        created_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table metrics_tags created or already exists");
            // 插入默认标签
            const defaultTags = [
                { tag_name: '核心指标', color: '#e53e3e' },
                { tag_name: '财务指标', color: '#38a169' },
                { tag_name: '运营指标', color: '#3182ce' },
                { tag_name: '质量指标', color: '#805ad5' }
            ];
            defaultTags.forEach(tag => {
                db.run(`INSERT OR IGNORE INTO metrics_tags (tag_name, color) VALUES (?, ?)`,
                    [tag.tag_name, tag.color]);
            });
        }
    });

    // 指标-标签关联表
    db.run(`CREATE TABLE IF NOT EXISTS metrics_tag_rel (
        metric_id INTEGER NOT NULL,
        tag_id INTEGER NOT NULL,
        PRIMARY KEY (metric_id, tag_id),
        FOREIGN KEY (metric_id) REFERENCES metrics(id) ON DELETE CASCADE,
        FOREIGN KEY (tag_id) REFERENCES metrics_tags(id) ON DELETE CASCADE
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table metrics_tag_rel created or already exists");
        }
    });

    // 指标依赖关系表（指标血缘）
    db.run(`CREATE TABLE IF NOT EXISTS metrics_dependencies (
        metric_id INTEGER NOT NULL,              -- 当前指标
        depends_on_metric_id INTEGER NOT NULL,   -- 依赖的指标
        dependency_type TEXT DEFAULT 'formula',  -- formula(公式依赖) / derive(派生来源)
        PRIMARY KEY (metric_id, depends_on_metric_id),
        FOREIGN KEY (metric_id) REFERENCES metrics(id) ON DELETE CASCADE,
        FOREIGN KEY (depends_on_metric_id) REFERENCES metrics(id) ON DELETE CASCADE
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table metrics_dependencies created or already exists");
        }
    });

    // 文档评论表
    db.run(`CREATE TABLE IF NOT EXISTS doc_comments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        doc_filename TEXT NOT NULL,
        user_id INTEGER NOT NULL,
        user_name TEXT,
        content TEXT NOT NULL,
        category TEXT DEFAULT 'general',
        status TEXT DEFAULT 'pending',
        admin_reply TEXT,
        admin_reply_by TEXT,
        admin_reply_at DATETIME,
        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
    )`, (err) => { if (err) recordCoreInitFailure(err);
        if (!err) {
            logger.info("Table doc_comments created or already exists");
        }
    });

    // 管理员待办表
    db.run(`CREATE TABLE IF NOT EXISTS admin_todos (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        priority TEXT DEFAULT 'P1',
        category TEXT DEFAULT '其他',
        status TEXT DEFAULT 'pending',
        sort_order INTEGER DEFAULT 0,
        created_at DATETIME DEFAULT (datetime('now','localtime')),
        updated_at DATETIME DEFAULT (datetime('now','localtime'))
    )`);

    // ==================== 需求跟踪模块（v1.74.0 升级：问题跟踪 → 需求跟踪）====================
    // 方案见 docs/local/需求跟踪升级_方案_20260531_v1.1.md
    // C1 schema 重建（决策 9：DROP + CREATE 重建，决策 10：生产 0 行无迁移）
    // ⚠️ 硬门槛防护（方案 §8.1 M-4 + codex 06 审 H-1/H-2/M-4）：DROP 前逐表 COUNT，任一目标表有数据立即中止重建，
    //    并设 ISSUE_SCHEMA_STATE.error 标记 → 需求跟踪 endpoint 入口（C3 重写时挂 requireIssueSchemaReady 中间件）返 503，
    //    不依赖人工记忆，也不为单模块 schema 异常把整个平台 process.exit（collab/指标/数仓共用本进程）。
    //    codex 06 H-1：逐表 sqlite_master 判断存在性 + 分表 COUNT，只对"表不存在"按 0 处理，其他错误（锁/损坏/权限）一律中止。
    // ⚠️ FK CASCADE 说明（M-9 偏离，codex 06 M-3 确认合理）：本项目从未开 PRAGMA foreign_keys=ON（仅 busy_timeout），
    //    collab 模块靠 DELETE endpoint 显式删子表兜底（见 server.js DELETE /api/collab/requests/:id）。
    //    需求跟踪对齐此既有范式——子表保留 ON DELETE CASCADE 子句（无害 + 自文档 + 未来全局开 PRAGMA 即生效），
    //    实际级联由 DELETE /api/issues/:id 显式删子表实现（C3/C4a 硬验收项），不为本模块单独翻转全局 FK 行为。
    // 目标表清单（codex 06 H-1：硬门槛须覆盖全部子表，不只 issues/issue_comments；issue_models 属第二段 C9 不在此）
    const ISSUE_TABLES = ['issues', 'issue_comments', 'issue_attachments', 'issue_status_history'];
    // 逐表安全计数：表不存在→0；查询出错（非"表不存在"）→ 返回 -1 表示"未知错误，不可放行"
    const countIssueTable = (table) => new Promise((resolve) => {
        db.get(`SELECT COUNT(*) AS c FROM "${table}"`, (err, row) => {
            if (err) {
                if (/no such table/i.test(err.message)) return resolve(0); // 表不存在=0 行，安全
                logger.error(`[需求跟踪 C1] 表 ${table} 计数失败（非"表不存在"错误，按未知风险处理）：${err.message}`);
                return resolve(-1); // 锁/损坏/权限等未知错误 → 不可误判为安全
            }
            resolve(row ? row.c : 0);
        });
    });
    // ⚠️ 时序关键（MEMORY feedback：sqlite3 parallel mode 乱序坑）：计数用 await 在 serialize **外**做完，
    //    拿到结论后再开独立 db.serialize 同步发 DROP+CREATE——await 会打破 serialize 串行窗口，
    //    绝不能把 await 横在 DROP/CREATE 之间，否则 CREATE 可能先于 DROP 执行（"table already exists"）。
    // v1.74.5 修复：issues 主表关键列白名单——"表已建好且有数据"时校验主表结构完整性，齐则放行（不重建），
    //   缺则视为旧 schema 拒放行。选 v1.74.x 各阶段标志性列：raw_requirement/data_domain（v1.0.5/v1.1）、
    //   priority_reviewed_at（v1.1 codex 05 M-4）、acceptance_url（C1 fix 改名）、notify_status（C2 通知态）。
    //   ⚠️ 范围说明（codex 审 #1）：仅校验 issues 主表，不校验 3 个子表——4 表是同一次 C1 serialize 块一起
    //   DROP+CREATE 的（要么全新要么全旧，不存在"主表新子表旧"），故主表结构正确即代表本次建表整体到位；
    //   子表字段兼容性由 C3/C4/C4a 接口的 e2e + verify 脚本覆盖，不在启动闸门重复校验。
    const ISSUE_REQUIRED_COLS = ['raw_requirement', 'data_domain', 'priority_reviewed_at', 'acceptance_url', 'notify_status'];
    const getIssueColumns = () => new Promise((resolve) => {
        db.all(`PRAGMA table_info("issues")`, (err, rows) => {
            if (err) return resolve(null);               // 读列出错 → null（按"无法确认结构"处理）
            resolve(rows ? rows.map(r => r.name) : []);
        });
    });

    // ── v1.75.0 优化 migration 段（方案 §3.0）──────────────────────────────────
    //   仅在 C1 守门"放行/重建成功"后调用（保证 issues / issue_comments 表确定存在才 ALTER）。
    //   两表各加新列 → ALTER 后 PRAGMA 复查全部到位才置 ISSUE_V1750_SCHEMA_STATE.ready=true。
    //   幂等：列已存在（duplicate column name）忽略；任何 ALTER/复查异常 → error + ready 保持 false（入口软降级 503）。
    const getTableColumns = (table) => new Promise((resolve) => {
        db.all(`PRAGMA table_info("${table}")`, (err, rows) => {
            if (err) return resolve(null);
            resolve(rows ? rows.map(r => r.name) : []);
        });
    });
    const alterAddColumnAsync = (table, column, type) => new Promise((resolve) => {
        db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`, (err) => {
            if (!err) { logger.info(`[需求跟踪 v1.75.0] ALTER ${table}: 列 ${column} 已添加`); return resolve(true); }
            if (err.message && err.message.includes('duplicate column name')) return resolve(true); // 幂等：列已存在
            logger.error(`[需求跟踪 v1.75.0] ALTER ${table} ADD COLUMN ${column} 失败：${err.message}`);
            resolve(false);
        });
    });
    const runIssueV1750Migration = async () => {
        try {
            // issues：5 列（C4 拉群）；issue_comments：is_system（C2 系统评论）
            const okIssues = await Promise.all([
                alterAddColumnAsync('issues', 'dingtalk_chat_id', 'TEXT'),
                alterAddColumnAsync('issues', 'dingtalk_open_conversation_id', 'TEXT'),
                alterAddColumnAsync('issues', 'dingtalk_chat_created_at', 'DATETIME'),
                alterAddColumnAsync('issues', 'dingtalk_chat_created_by', 'INTEGER'),
                alterAddColumnAsync('issues', 'dingtalk_chat_name', 'TEXT'),
            ]);
            const okComments = await alterAddColumnAsync('issue_comments', 'is_system', 'INTEGER NOT NULL DEFAULT 0');
            // ALTER 后 PRAGMA 复查（不信 ALTER 返回值，以实际列为准——防 ALTER 静默失败 / 并发）
            const issuesCols = await getTableColumns('issues');
            const commentsCols = await getTableColumns('issue_comments');
            const missIssues = issuesCols === null ? ['<读列失败>'] : ISSUE_V1750_ISSUES_COLS.filter(c => !issuesCols.includes(c));
            const missComments = commentsCols === null ? ['<读列失败>'] : ISSUE_V1750_COMMENTS_COLS.filter(c => !commentsCols.includes(c));
            if (!okIssues.every(Boolean) || !okComments || missIssues.length || missComments.length) {
                ISSUE_V1750_SCHEMA_STATE.error = `v1.75.0 字段迁移未完成（issues 缺：${missIssues.join(',') || '无'}；issue_comments 缺：${missComments.join(',') || '无'}）`;
                ISSUE_V1750_SCHEMA_STATE.ready = false;
                logger.error(`[需求跟踪 v1.75.0] 🚫 ${ISSUE_V1750_SCHEMA_STATE.error} → C2 改人守卫 / C4 拉群入口将返 503，其余功能不受影响`);
                return;
            }
            ISSUE_V1750_SCHEMA_STATE.error = null;
            ISSUE_V1750_SCHEMA_STATE.ready = true;
            logger.info('[需求跟踪 v1.75.0] ✅ issues +5 列 / issue_comments +is_system 迁移到位，C2/C4 入口放行');
        } catch (e) {
            ISSUE_V1750_SCHEMA_STATE.error = `v1.75.0 字段迁移异常：${e.message}`;
            ISSUE_V1750_SCHEMA_STATE.ready = false;
            logger.error(`[需求跟踪 v1.75.0] 🚫 迁移异常：${e.message}`);
        }
    };

    (async () => {
        const counts = await Promise.all(ISSUE_TABLES.map(countIssueTable));
        const unknownErr = counts.some(c => c < 0);
        const hasData = counts.some(c => c > 0);
        const detail = ISSUE_TABLES.map((t, i) => `${t}=${counts[i] < 0 ? 'ERR' : counts[i]}`).join(' / ');

        if (unknownErr) {
            // 计数遇未知错误（锁/损坏/权限）→ 不重建 + 503（真异常，绝不放行也绝不 DROP）
            ISSUE_SCHEMA_STATE.error = `需求跟踪 schema 计数遇未知错误，拒绝重建（${detail}）`;
            logger.error(`[需求跟踪 C1] 🚫 schema 计数遇未知错误（锁/损坏/权限）：${detail} → 旧表保留，需求跟踪接口将返 503。其他模块不受影响。`);
            return;
        }

        if (hasData) {
            // v1.74.5 核心修复：表已建好且有数据 → 校验关键列齐全后【放行】（绝不 DROP，数据照常用）。
            //   这是原逻辑缺失的正常路径——模块正常使用后首次重启不应再触发"有数据→503"。
            const cols = await getIssueColumns();
            const missing = cols === null ? ['<读列失败>'] : ISSUE_REQUIRED_COLS.filter(c => !cols.includes(c));
            if (missing.length) {
                // 有数据但 issues 主表是旧 schema（或读列失败）→ 拒放行 + 503，提示需迁移（防缺列接口运行期报错）。
                //   codex 审 #2：文案措辞为"issues 结构不可确认/不完整"——hasData 是四表任一非空，
                //   不暗示一定是 issues 主表有数据（可能 issues 空但子表残留），附 detail 各表计数供排障。
                ISSUE_SCHEMA_STATE.error = `需求跟踪表已有数据但 issues 主表结构不完整/不可确认（缺列：${missing.join(',')}；各表计数：${detail}），需人工迁移后放行`;
                ISSUE_SCHEMA_STATE.ready = false;
                logger.error(`[需求跟踪 C1] 🚫 需求跟踪表有数据但 issues 主表缺关键列 [${missing.join(',')}]（各表计数：${detail}）→ 疑似旧 schema，拒绝放行，需求跟踪接口将返 503。请人工迁移补列后重启。其他模块不受影响。`);
                return;
            }
            // 结构完整 → 正常放行，不重建
            ISSUE_SCHEMA_STATE.error = null;
            ISSUE_SCHEMA_STATE.ready = true;
            logger.info(`[需求跟踪 C1] ✅ issues 表已存在且结构完整（${detail}），跳过重建直接放行。`);
            // v1.75.0：表已存在放行后跑 migration（补 5 列 + is_system；幂等，已有列忽略）
            await runIssueV1750Migration();
            return;
        }

        // 全部 0 行（或表不存在）→ 安全重建。独立 serialize 保证 DROP→CREATE→INDEX 严格串行
        db.serialize(() => {
            // codex 07 复审 M-2：收集首个 DDL 错误。db.run 不传 callback 时前序失败不中止队列，
            //   "末条成功 ≠ 前面没失败"——故给每个 CREATE TABLE 挂 recordDdlError，末条回调据 firstDdlError 判定。
            let firstDdlError = null;
            const recordDdlError = (label) => (err) => {
                if (err && !firstDdlError) {
                    firstDdlError = `${label}: ${err.message}`;
                    logger.error(`[需求跟踪 C1] DDL 失败 @${label}：${err.message}`);
                }
            };

            db.run(`DROP TABLE IF EXISTS issue_status_history`);
            db.run(`DROP TABLE IF EXISTS issue_attachments`);
            db.run(`DROP TABLE IF EXISTS issue_comments`);
            db.run(`DROP TABLE IF EXISTS issues`);

            // issues 主表（§1.2）
            db.run(`CREATE TABLE issues (
                id INTEGER PRIMARY KEY AUTOINCREMENT,

                -- 核心业务字段
                title TEXT NOT NULL,
                raw_requirement TEXT DEFAULT '',              -- 原始诉求（业务方原话，选填；v1.0.5，与梳理后 description 分开记）
                description TEXT DEFAULT '',                  -- 详细描述（梳理后的需求定义）
                type TEXT NOT NULL,                           -- 类型（7 类，应用层校验 ISSUE_TYPES）
                source TEXT NOT NULL DEFAULT '业务方',         -- 来源（4 类，应用层校验）
                data_domain TEXT,                             -- 数据域（v1.1·选填：对齐 data_models.domain；空值落 NULL，展示 COALESCE 归"未分类"）
                priority TEXT NOT NULL DEFAULT 'P2' CHECK (priority IN ('P0','P1','P2','P3')),
                priority_reviewed_at DATETIME,                -- admin 首次调整优先级时间（v1.1 codex 05 M-4：区分未调度·默认P2 vs 已调度）
                status TEXT NOT NULL DEFAULT '待处理'
                    CHECK (status IN ('待处理','处理中','待验证','已关闭','已暂缓','已拒绝')),

                -- 业务方信息
                requester_dept TEXT NOT NULL,                 -- 业务方部门（复用 COLLAB_REQUESTER_DEPTS + "系统自动"）
                requester_name TEXT NOT NULL,                 -- 业务方姓名（纯文本，不挂 user_id）
                requester_phone TEXT,                         -- 业务方手机号（不做格式校验，人工录入）

                -- OA 关联（v1.0.5）
                oa_number TEXT,                               -- OA 流程号（选填；仅复用业务概念，不复用 collab 必填/唯一校验，不参与跨模块主键）

                -- 时间承诺
                deadline DATE,                                -- 期望完成日期（业务承诺）

                -- 交付成果地址（v1.74.0 C1 fix：方案 §0.5.5 保留"预览/验收地址"；旧表 preview_url 重命名为更准确的 acceptance_url）
                -- 看板/报表类需求做完留 PBI/帆软预览或验收链接，是"过程管理·验收"载体（业务方完成通知 #3 复用此字段发链接）
                acceptance_url TEXT,                          -- 预览/验收地址（选填，看板/报表类做完填）

                -- 指派信息
                assigned_to INTEGER,                          -- 被指派人 user_id（H-1：可空，viewer 自录不指派）
                assigned_to_name TEXT,                        -- 冗余姓名（防 users 表变更）

                -- 录入信息
                created_by INTEGER NOT NULL,                  -- 录入人 user_id
                created_by_name TEXT NOT NULL,

                -- 关闭信息
                closed_at DATETIME,                           -- 关闭时间（仅 已关闭/已拒绝 触发；激活/重开时清空）
                last_transition_reason TEXT,                  -- 最近一次状态变更原因（覆盖暂缓/拒绝/关闭/退回/激活）

                -- 钉钉通知字段·开发侧（codex 06 M-2：加 NOT NULL 堵 SQLite CHECK 对 NULL 不失败的枚举空洞）
                notify_status TEXT NOT NULL DEFAULT 'not_sent' CHECK (notify_status IN ('not_sent','sent','failed')),
                notified_at DATETIME,                         -- 最近一次推送尝试时间（成功失败都写）
                notify_message_key TEXT,                      -- 钉钉 message_key（仅 sent 时非空）
                notify_error TEXT,                            -- 失败时记 classifyError 分类
                read_at DATETIME,                             -- 被指派开发已读时间

                -- 钉钉通知字段·业务方侧（与开发侧物理隔离，避免互相覆盖；codex 06 M-2：加 NOT NULL）
                requester_notify_status TEXT NOT NULL DEFAULT 'not_sent' CHECK (requester_notify_status IN ('not_sent','sent','failed')),
                requester_notified_at DATETIME,
                requester_notify_message_key TEXT,
                requester_notify_error TEXT,
                requester_read_at DATETIME,

                -- 改派通知数据来源（v1.0.4 H-3：改派改手动后，原负责人跨请求需持久化）
                pending_reassign_from_id INTEGER,
                pending_reassign_from_name TEXT,
                pending_reassign_to_id INTEGER,
                pending_reassign_to_name TEXT,
                reassigned_at DATETIME,

                -- FDL Webhook 兼容字段（保留）
                related_table TEXT,                           -- 关联数仓表名（调度异常用）
                error_time DATETIME,                          -- 错误发生时间（调度异常用）

                -- 时间戳
                created_at DATETIME DEFAULT (datetime('now','localtime')),
                updated_at DATETIME DEFAULT (datetime('now','localtime'))
            )`, recordDdlError('CREATE issues'));
            db.run(`CREATE INDEX idx_issues_status ON issues(status)`, recordDdlError('IDX issues_status'));
            db.run(`CREATE INDEX idx_issues_assigned ON issues(assigned_to)`, recordDdlError('IDX issues_assigned'));
            db.run(`CREATE INDEX idx_issues_type ON issues(type)`, recordDdlError('IDX issues_type'));
            db.run(`CREATE INDEX idx_issues_deadline ON issues(deadline)`, recordDdlError('IDX issues_deadline'));

            // issue_comments（保留，schema 不变；决策 8：前端不主推）
            db.run(`CREATE TABLE issue_comments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                issue_id INTEGER NOT NULL,
                user_id INTEGER NOT NULL,
                user_name TEXT NOT NULL,
                content TEXT NOT NULL,
                created_at DATETIME DEFAULT (datetime('now','localtime')),
                FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
            )`, recordDdlError('CREATE issue_comments'));
            db.run(`CREATE INDEX idx_issue_comments_issue ON issue_comments(issue_id)`, recordDdlError('IDX issue_comments'));

            // issue_attachments（v1.0.5：录入附件，复用 collab multer/UPLOAD_DIR/ALLOWED_FILE_DIRS；各建表不共表）
            db.run(`CREATE TABLE issue_attachments (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                issue_id INTEGER NOT NULL,
                file_name TEXT NOT NULL,                      -- 落盘文件名（multer 生成，防重名）
                original_name TEXT NOT NULL,                  -- 上传时原始文件名（展示用）
                file_size INTEGER,                            -- 文件字节数（M-1：multer file.size 当场即有）
                mime_type TEXT,                               -- MIME 类型（M-1：multer file.mimetype 当场即有）
                uploaded_by INTEGER NOT NULL,
                uploaded_by_name TEXT NOT NULL,
                created_at DATETIME DEFAULT (datetime('now','localtime')),
                FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
            )`, recordDdlError('CREATE issue_attachments'));
            db.run(`CREATE INDEX idx_issue_attachments_issue ON issue_attachments(issue_id)`, recordDdlError('IDX issue_attachments'));

            // issue_status_history（v1.0.5：状态变更历史 append-only，零手填，未来质量/效率评价数据底座）
            db.run(`CREATE TABLE issue_status_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                issue_id INTEGER NOT NULL,
                from_status TEXT,                             -- 变更前状态（首次创建为 NULL）
                to_status TEXT NOT NULL,                      -- 变更后状态
                reason TEXT,                                  -- 本次变更原因/说明（同步自 last_transition_reason，可空）
                operator_id INTEGER NOT NULL,
                operator_name TEXT NOT NULL,
                created_at DATETIME DEFAULT (datetime('now','localtime')),
                FOREIGN KEY (issue_id) REFERENCES issues(id) ON DELETE CASCADE
            )`, recordDdlError('CREATE issue_status_history'));
            // 末条 DDL 回调确认重建结果（codex 06 M-4 + 07 复审 M-2：综合 firstDdlError（前序 CREATE TABLE 失败）
            //   + 本条 ddlErr（末条 index 失败）判定——任一失败都不置 ready，endpoint 返 503）
            db.run(`CREATE INDEX idx_issue_status_history_issue ON issue_status_history(issue_id, created_at)`, (ddlErr) => {
                const failMsg = firstDdlError || (ddlErr ? `CREATE INDEX status_history: ${ddlErr.message}` : null);
                if (failMsg) {
                    ISSUE_SCHEMA_STATE.error = `需求跟踪 schema 重建失败：${failMsg}`;
                    ISSUE_SCHEMA_STATE.ready = false;
                    logger.error(`[需求跟踪 C1] 🚫 schema 重建失败（可能半重建）：${failMsg} → 需求跟踪接口将返 503`);
                } else {
                    ISSUE_SCHEMA_STATE.error = null;
                    ISSUE_SCHEMA_STATE.ready = true;
                    logger.info('[需求跟踪 C1] issues / issue_comments / issue_attachments / issue_status_history 表重建完成');
                    // v1.75.0：重建出的是全新空表（CREATE 语句不含 v1.75.0 列——新旧表统一走 migration ALTER，
                    //   避免"新表有列旧表没列"两套真相）；重建成功后跑 migration 补 5 列 + is_system。
                    runIssueV1750Migration().catch((e) => logger.error(`[需求跟踪 v1.75.0] migration 调用异常：${e.message}`));
                }
            });
        }); // 闭合重建 db.serialize
    })(); // 闭合计数 async IIFE

    // ==================== 数据开发换壳·轻量协作台账（issue_lite）====================
    // 换壳方案 docs/local/数据开发换壳/数据开发换壳_方案_20260721_v0.1.md（含 v0.2 扩展段）· D1
    //   全新独立表，与 issues 物理隔离（不共用状态机/端点/通知）。v0.2「需求发起→闭环」完整流程：
    //   建单(需求方字段+附件) → 状态 4 态(待处理/处理中/已完成/已归档) → N1 建单通知对方(示例开发C/示例用户A) →
    //   拉群 → 完成(说明+看板地址) → N2 完成通知业务方(手机号+已读+重发) → 归档。
    //   仍明显轻于重型页（无指派/改派/评估/viewer ACL/状态历史/失败分类/幂等）。
    //   全新表无历史 → 无"有数据→503"门槛，只 CREATE IF NOT EXISTS + PRAGMA 复查列齐置 ready。
    //   ⚠️ schema 演进（作废与查询优化 v0.1 起）：生产已上线 37 列表（v1.121.x）→ 新增列走幂等
    //     safeAlterAddColumn 增量补列（吞 duplicate column，新库 CREATE 一次建全），不再 drop 重建。
    const ISSUE_LITE_REQUIRED_COLS = [
        'id', 'title', 'description', 'oa_number',
        'requester_name', 'requester_dept', 'requester_phone',   // 需求方(业务方)
        'req_date', 'estimated_at', 'assignee_id', 'assignee_name', 'status',  // req_date=期望完成时间 · estimated_at=预计完成(开发回填)
        'complete_note', 'board_url',                            // 完成说明 + 看板地址
        // N1 建单通知对方(示例开发C/示例用户A):
        'notify_target_id', 'notify_status', 'notify_at', 'notify_message_key', 'notify_read_at',
        // N-estimate 通知业务方·预计完成时间:
        'est_notify_status', 'est_notify_at', 'est_notify_message_key', 'est_notify_read_at',
        // N2 完成通知业务方:
        'req_notify_status', 'req_notify_at', 'req_notify_message_key', 'req_notify_read_at',
        // 拉群(复用 collab 命名):
        'dingtalk_chat_id', 'dingtalk_open_conversation_id', 'dingtalk_chat_created_at',
        'dingtalk_chat_created_by', 'dingtalk_chat_name',
        'created_by', 'created_by_name', 'created_at', 'completed_at', 'updated_at',
        // 作废软作废 4 列（作废与查询优化 v0.1 §3.1/§8.1）：voided_at IS NOT NULL = 已作废；不改 status 4 态 CHECK
        'voided_at', 'voided_by', 'voided_by_name', 'void_reason'
    ];
    db.serialize(() => {
        // codex 范式对齐：db.run 不传 callback 时前序失败不中止队列，故每个 DDL 挂 recordLiteDdlError，
        //   末条（末 index）回调据 liteDdlError 综合判定，任一失败都不置 ready。
        let liteDdlError = null;
        const recordLiteDdlError = (label) => (err) => {
            if (err && !liteDdlError) {
                liteDdlError = `${label}: ${err.message}`;
                logger.error(`[数据开发换壳 C1] DDL 失败 @${label}：${err.message}`);
            }
        };
        db.run(`CREATE TABLE IF NOT EXISTS issue_lite (
            id            INTEGER PRIMARY KEY AUTOINCREMENT,
            title         TEXT NOT NULL,
            description   TEXT,
            oa_number     TEXT,
            requester_name  TEXT NOT NULL,
            requester_dept  TEXT NOT NULL,
            requester_phone TEXT NOT NULL,
            req_date      TEXT,
            estimated_at  TEXT,
            assignee_id   INTEGER NOT NULL,
            assignee_name TEXT NOT NULL,
            status        TEXT NOT NULL DEFAULT '待处理' CHECK (status IN ('待处理','处理中','已完成','已归档')),
            complete_note TEXT,
            board_url     TEXT,
            notify_target_id   INTEGER,
            notify_status      TEXT,
            notify_at          DATETIME,
            notify_message_key TEXT,
            notify_read_at     DATETIME,
            est_notify_status      TEXT,
            est_notify_at          DATETIME,
            est_notify_message_key TEXT,
            est_notify_read_at     DATETIME,
            req_notify_status      TEXT,
            req_notify_at          DATETIME,
            req_notify_message_key TEXT,
            req_notify_read_at     DATETIME,
            dingtalk_chat_id              TEXT,
            dingtalk_open_conversation_id TEXT,
            dingtalk_chat_created_at      DATETIME,
            dingtalk_chat_created_by      INTEGER,
            dingtalk_chat_name            TEXT,
            created_by    INTEGER NOT NULL,
            created_by_name TEXT,
            created_at    DATETIME DEFAULT (datetime('now','localtime')),
            completed_at  DATETIME,
            updated_at    DATETIME DEFAULT (datetime('now','localtime')),
            voided_at     DATETIME,
            voided_by     INTEGER,
            voided_by_name TEXT,
            void_reason   TEXT
        )`, recordLiteDdlError('CREATE issue_lite'));
        // 作废 4 列增量迁移（作废与查询优化 v0.1 §8.1）：生产旧 37 列表幂等补列，列序与新库 CREATE 尾部一致。
        //   safeAlterAddColumn 吞 duplicate column（新库已含）；真失败不进 liteDdlError，由末尾 PRAGMA 复查
        //   REQUIRED_COLS（已含 4 新列）兜底 → 缺列不置 ready → 模块 503，不连累同进程其他模块。
        safeAlterAddColumn('issue_lite', 'voided_at', 'DATETIME');
        safeAlterAddColumn('issue_lite', 'voided_by', 'INTEGER');
        safeAlterAddColumn('issue_lite', 'voided_by_name', 'TEXT');
        safeAlterAddColumn('issue_lite', 'void_reason', 'TEXT');
        // 作废索引：默认列表 WHERE voided_at IS NULL 走此索引；须排在 ALTER 之后（旧库列先到位）。
        db.run(`CREATE INDEX IF NOT EXISTS idx_issue_lite_voided ON issue_lite(voided_at)`, recordLiteDdlError('CREATE idx voided'));
        // datadev 占位号触发器（用户拍板·codex 19 uxH-3 原子化）：空 OA 建单在 INSERT 同语句事务内补
        //   'datadev-{自身id}'——与 INSERT 原子（不留 NULL 残缺单），且覆盖未来一切 INSERT 路径（uxM-2 不变式
        //   DB 层保障）。应用层 OA 校验只吃前端原始输入（datadev-xx 输入仍 400），互不干扰。存量 NULL 行
        //   不受触发器影响，由 migrate-issue-lite-datadev-backfill.js 一次性回填。
        db.run(`CREATE TRIGGER IF NOT EXISTS trg_issue_lite_datadev_oa
                AFTER INSERT ON issue_lite
                WHEN NEW.oa_number IS NULL
                BEGIN
                    UPDATE issue_lite SET oa_number = 'datadev-' || NEW.id WHERE id = NEW.id;
                END`, recordLiteDdlError('CREATE trg datadev'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_issue_lite_status ON issue_lite(status)`, recordLiteDdlError('CREATE idx status'));
        // D3 附件表（照 issue_attachments 精简·复用 UPLOAD_DIR/多态白名单；不做版本化/按人锁）
        db.run(`CREATE TABLE IF NOT EXISTS issue_lite_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            issue_lite_id INTEGER NOT NULL,
            file_name TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER,
            mime_type TEXT,
            uploaded_by INTEGER,
            uploaded_by_name TEXT,
            created_at DATETIME DEFAULT (datetime('now','localtime'))
        )`, recordLiteDdlError('CREATE issue_lite_attachments'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_ila_issue ON issue_lite_attachments(issue_lite_id)`, recordLiteDdlError('CREATE idx ila'));
        // E2（建单人编辑权限，2026-07-23）：编辑留痕表——issue_lite 无状态历史表（换壳时明确砍掉），
        //   编辑留痕单独建轻量表（editor + 变更字段中文清单 + 时间），不引入通用 timeline。
        db.run(`CREATE TABLE IF NOT EXISTS issue_lite_edit_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            issue_lite_id INTEGER NOT NULL,
            editor_id INTEGER NOT NULL,
            editor_name TEXT,
            changed_fields TEXT NOT NULL,
            created_at DATETIME DEFAULT (datetime('now','localtime'))
        )`, recordLiteDdlError('CREATE issue_lite_edit_logs'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_ilel_issue ON issue_lite_edit_logs(issue_lite_id)`, recordLiteDdlError('CREATE idx ilel'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_issue_lite_assignee ON issue_lite(assignee_id)`, (idxErr) => {
            const failMsg = liteDdlError || (idxErr ? `CREATE idx assignee: ${idxErr.message}` : null);
            if (failMsg) {
                ISSUE_LITE_SCHEMA_STATE.error = `数据开发台账 schema 建表失败：${failMsg}`;
                ISSUE_LITE_SCHEMA_STATE.ready = false;
                logger.error(`[数据开发换壳 C1] 🚫 建表失败：${failMsg} → 数据开发台账接口将返 503`);
                return;
            }
            // 建表成功 → PRAGMA 复查关键列全部到位才 ready（不信 CREATE 返回值，以实际列为准）
            db.all(`PRAGMA table_info("issue_lite")`, (pErr, rows) => {
                if (pErr) {
                    ISSUE_LITE_SCHEMA_STATE.error = `数据开发台账 schema 复查失败（PRAGMA）：${pErr.message}`;
                    ISSUE_LITE_SCHEMA_STATE.ready = false;
                    logger.error(`[数据开发换壳 C1] 🚫 PRAGMA 复查失败：${pErr.message}`);
                    return;
                }
                const cols = rows ? rows.map(r => r.name) : [];
                const missing = ISSUE_LITE_REQUIRED_COLS.filter(c => !cols.includes(c));
                if (missing.length) {
                    ISSUE_LITE_SCHEMA_STATE.error = `数据开发台账 issue_lite 缺列：${missing.join(',')}`;
                    ISSUE_LITE_SCHEMA_STATE.ready = false;
                    logger.error(`[数据开发换壳 C1] 🚫 issue_lite 缺关键列 [${missing.join(',')}] → 接口将返 503`);
                    return;
                }
                ISSUE_LITE_SCHEMA_STATE.error = null;
                ISSUE_LITE_SCHEMA_STATE.ready = true;
                logger.info('[数据开发换壳 C1] ✅ issue_lite 表就绪（列齐），数据开发台账接口放行');
            });
        });
    });

    // ==================== 零星事项台账（快速通道，sys_quick_log）====================
    // 方案 docs/local/系统迭代/系统迭代_零星事项台账_方案_20260801_v0.1.md
    //   admin 自主记录提效工具/demo 类小开发，无状态纯完成留痕。全新独立表，CREATE TABLE IF NOT EXISTS
    //   首启自建，生产零迁移（照 issue_lite v1.121 先例，紧邻其后建表，位置与写法对齐上方 issue_lite 块）。
    //   与 sys_issues / issue_lite 状态机/事务互斥零交集——本表无状态、无触发器、无多步事务。
    //   category 值域 tool/demo/other 服务层白名单保证、不设 CHECK（方案 §二，吸取 issue_lite「改 CHECK
    //   需重建 37 列表」教训）。start_date/end_date 列级 CHECK 用 date(x,'+0 days')=x 强制 Julian 回转，
    //   拦 2026-02-30 一类月内溢出（sqlite_date_check_gotcha 铁律）。
    //   路由端点在独立模块 routes/quick-log（工厂/DI 范式对齐 sys-iteration，见文末实例化 + 挂载点）；
    //   本表 schema 不随该模块 initSchema（本模块无 initSchema）——直接在此建表，同 issue_lite 一致。
    const QUICK_LOG_REQUIRED_COLS = [
        'id', 'category', 'category_note', 'title',
        'requester_name', 'requester_dept',
        'description', 'result_note', 'result_link',
        'start_date', 'end_date',
        'created_by', 'created_by_name', 'created_at', 'updated_at'
    ];
    // codex S1 审 MED 采纳：readiness 此前只复查主表列，附件表缺列会被"CREATE IF NOT EXISTS 成功即当列齐"
    // 悄悄放过（PRAGMA 只在 DDL 失败时兜底，半成品缺列不算 DDL 失败）——补附件表同款复查，同结构同文案。
    const QUICK_LOG_ATT_REQUIRED_COLS = [
        'id', 'quick_log_id', 'file_name', 'original_name', 'file_size', 'mime_type',
        'uploaded_by', 'uploaded_by_name', 'created_at'
    ];
    db.serialize(() => {
        let quickLogDdlError = null;
        const recordQuickLogDdlError = (label) => (err) => {
            if (err && !quickLogDdlError) {
                quickLogDdlError = `${label}: ${err.message}`;
                logger.error(`[零星事项台账] DDL 失败 @${label}：${err.message}`);
            }
        };
        db.run(`CREATE TABLE IF NOT EXISTS sys_quick_log (
            id              INTEGER PRIMARY KEY AUTOINCREMENT,
            category        TEXT NOT NULL,
            category_note   TEXT,
            title           TEXT NOT NULL,
            requester_name  TEXT,
            requester_dept  TEXT,
            description     TEXT NOT NULL,
            result_note     TEXT NOT NULL,
            result_link     TEXT,
            start_date      TEXT CHECK (start_date IS NULL OR date(start_date,'+0 days') = start_date),
            end_date        TEXT CHECK (end_date IS NULL OR date(end_date,'+0 days') = end_date),
            created_by      INTEGER NOT NULL,
            created_by_name TEXT NOT NULL,
            created_at      DATETIME DEFAULT (datetime('now','localtime')),
            updated_at      DATETIME DEFAULT (datetime('now','localtime'))
        )`, recordQuickLogDdlError('CREATE sys_quick_log'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_quick_log_category ON sys_quick_log(category)`, recordQuickLogDdlError('CREATE idx category'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_quick_log_end_date ON sys_quick_log(end_date)`, recordQuickLogDdlError('CREATE idx end_date'));
        // 附件表（照 issue_lite_attachments 范式整套对齐：字段/落盘目录隔离/`/uploads` 403 静态拦截沿用）
        db.run(`CREATE TABLE IF NOT EXISTS sys_quick_log_attachments (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            quick_log_id INTEGER NOT NULL,
            file_name TEXT NOT NULL,
            original_name TEXT NOT NULL,
            file_size INTEGER,
            mime_type TEXT,
            uploaded_by INTEGER,
            uploaded_by_name TEXT,
            created_at DATETIME DEFAULT (datetime('now','localtime'))
        )`, recordQuickLogDdlError('CREATE sys_quick_log_attachments'));
        db.run(`CREATE INDEX IF NOT EXISTS idx_quick_log_att_parent ON sys_quick_log_attachments(quick_log_id)`, (idxErr) => {
            const failMsg = quickLogDdlError || (idxErr ? `CREATE idx att_parent: ${idxErr.message}` : null);
            if (failMsg) {
                QUICK_LOG_SCHEMA_STATE.error = `零星事项台账 schema 建表失败：${failMsg}`;
                QUICK_LOG_SCHEMA_STATE.ready = false;
                logger.error(`[零星事项台账] 🚫 建表失败：${failMsg} → 零星事项台账接口将返 503`);
                return;
            }
            // 建表成功 → PRAGMA 复查关键列全部到位才 ready（不信 CREATE 返回值，以实际列为准，对齐 issue_lite）
            db.all(`PRAGMA table_info("sys_quick_log")`, (pErr, rows) => {
                if (pErr) {
                    QUICK_LOG_SCHEMA_STATE.error = `零星事项台账 schema 复查失败（PRAGMA）：${pErr.message}`;
                    QUICK_LOG_SCHEMA_STATE.ready = false;
                    logger.error(`[零星事项台账] 🚫 PRAGMA 复查失败：${pErr.message}`);
                    return;
                }
                const cols = rows ? rows.map(r => r.name) : [];
                const missing = QUICK_LOG_REQUIRED_COLS.filter(c => !cols.includes(c));
                if (missing.length) {
                    QUICK_LOG_SCHEMA_STATE.error = `零星事项台账 sys_quick_log 缺列：${missing.join(',')}`;
                    QUICK_LOG_SCHEMA_STATE.ready = false;
                    logger.error(`[零星事项台账] 🚫 sys_quick_log 缺关键列 [${missing.join(',')}] → 接口将返 503`);
                    return;
                }
                // 主表列齐后接着复查附件表列（同结构同文案，codex S1 审 MED 采纳）
                db.all(`PRAGMA table_info("sys_quick_log_attachments")`, (pErr2, attRows) => {
                    if (pErr2) {
                        QUICK_LOG_SCHEMA_STATE.error = `零星事项台账 schema 复查失败（附件表 PRAGMA）：${pErr2.message}`;
                        QUICK_LOG_SCHEMA_STATE.ready = false;
                        logger.error(`[零星事项台账] 🚫 附件表 PRAGMA 复查失败：${pErr2.message}`);
                        return;
                    }
                    const attCols = attRows ? attRows.map(r => r.name) : [];
                    const attMissing = QUICK_LOG_ATT_REQUIRED_COLS.filter(c => !attCols.includes(c));
                    if (attMissing.length) {
                        QUICK_LOG_SCHEMA_STATE.error = `零星事项台账 sys_quick_log_attachments 缺列：${attMissing.join(',')}`;
                        QUICK_LOG_SCHEMA_STATE.ready = false;
                        logger.error(`[零星事项台账] 🚫 sys_quick_log_attachments 缺关键列 [${attMissing.join(',')}] → 接口将返 503`);
                        return;
                    }
                    QUICK_LOG_SCHEMA_STATE.error = null;
                    QUICK_LOG_SCHEMA_STATE.ready = true;
                    logger.info('[零星事项台账] ✅ sys_quick_log / sys_quick_log_attachments 双表就绪（列齐），零星事项台账接口放行');
                });
            });
        });
    });

    collabSchema.createBaseTables(db);

    // ==================== 数据协作模块 v2.0 改造（Deploy 2）====================
    // 方案见 docs/local/数据协作模块_方案_v2.0.md §5.2
    // 19 个物理列 + collab_attachments 2 列 + users 2 列 + system_configs 表 + 索引 + 健康检查
    // ⚠️ ALTER + CREATE INDEX 用 db.serialize 强制串行：CREATE INDEX 在编译期校验列名，
    //    若与 ALTER 并发会触发 "no such column" 竞态（已踩坑：首次启动 ALTER 尚未完成 INDEX 已经编译）

    db.serialize(() => {
        collabSchema.alterPartA(db, safeAlterAddColumn);
        safeAlterAddColumn('users', 'phone', 'TEXT');
        safeAlterAddColumn('users', 'dingtalk_user_id', 'TEXT');
        // v3 二级转派（2026-05-18）：备注用于 admin 在用户管理页给"恒生科技负责人 / 中通文博开发"等自由文本标签
        // 在协作单创建/指派下拉里展示，凭眼睛辨识
        safeAlterAddColumn('users', 'remark', "TEXT NOT NULL DEFAULT ''");
        collabSchema.alterPartB(db, safeAlterAddColumn);

        db.run(`CREATE TABLE IF NOT EXISTS system_configs (
            config_key TEXT PRIMARY KEY,
            config_value_encrypted TEXT,
            updated_by INTEGER,
            updated_by_name TEXT,
            updated_at DATETIME DEFAULT (datetime('now','localtime'))
        )`);

        collabSchema.alterPartC(db, safeAlterAddColumn);

        // 健康检查放在 serialize 末尾，确保所有 ALTER/INDEX 都已串行执行完
        collabSchema.verify();
        // ⭐ v1.80.1 hotfix：取数质量双校验迁移必须在 serialize 队列消耗完之后触发，
        //   否则 runCollabQualityDualCheckMigration 的第一步 PRAGMA 会与队列里的 ALTER 竞态
        //   （PRAGMA 立即返回老 schema → 7 列缺失 → readiness=false → submit endpoint 永久 503）。
        //   把触发放进 serialize 块内最后一个 db.run 的 callback——保证它一定在 7 个 ALTER 排队消耗完之后执行。
        //   v1.75.0 runIssueV1750Migration 是同步 await 在 IIFE 内调，本范式是 serialize 队列内 callback 触发，
        //   两套范式都解时序竞态，但路径不同：v1.75.0 因为 PRAGMA 检查表存在性后才跑 migration（不与 serialize 并发）。
        db.run('SELECT 1', (coreErr) => {
            // [#106 S3a] 主表初始化完成标志（见 CORE_INIT_STATE 注释）；只记状态，下面的迁移触发照旧执行。
            //   队列收尾时此前没有累计错误才置 ready=true（前序语句的失败已由各自回调经 recordCoreInitFailure 记入）；本条自己失败也记为错误。
            if (coreErr) recordCoreInitFailure(coreErr);
            else if (CORE_INIT_STATE.error === null) CORE_INIT_STATE.ready = true;
            collabSchema.runDualCheckMigration();
        });
    });

}



// v2.0 ALTER TABLE 辅助函数（codex 六审 M-6：D1 的 () => {} 空回调会吞错）
function safeAlterAddColumn(table, column, type) {
    db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`, (err) => {
        if (!err) {
            logger.info(`ALTER TABLE ${table}: column ${column} added`);
            return;
        }
        if (err.message && err.message.includes('duplicate column name')) {
            return; // 幂等：列已存在
        }
        logger.error(`ALTER TABLE ${table} ADD COLUMN ${column} 失败:`, err.message);
        recordCoreInitFailure(err);   // [#106 S3a] 只记日志后继续的失败，同时汇入 core 就绪状态（行为不变）
    });
}

// ==================== 密码加密辅助函数 ====================
// fail-closed：缺失即拒绝启动，不设任何默认回退值。
// 2026-08-26 事故复盘——此处原先带一个硬编码回退常量，而生产四处（.env / PM2 进程 /
// 系统级 / 用户级）均未设该环境变量，于是长期实际使用那个回退值；该常量随源码进入公开
// 镜像仓，叠加同一仓库历史中曾被误推的生产 db 快照，密文与密钥同时可得，加密强度归零。
// 教训：回退值一旦存在，"忘记配置"就会静默降级成"没有加密"，且不会有任何告警。
// 同一密钥的消费面不止一处（db_connections.password 与 system_configs.config_value_encrypted），
// 轮转时必须按 encryptPassword/decryptPassword 的全部调用点扫一遍，不能只改先发现的那张表。
// [#106 S1a · 偏差 B1] 隔离模式用固定的隔离专用键（代码常量），从不读进程的 DB_ENCRYPTION_KEY，隔离库里只有用它加密的虚拟凭证；
//   正常模式（含下面的 fail-closed）与改造前原样。AES 算法抽成可传键的纯函数 utils/aes-password.js（逐字节同口径）。
const aesPassword = require('./utils/aes-password');
const ENCRYPTION_KEY = INSTANCE_CONFIG.mode === 'isolated' ? aesPassword.ISOLATED_ENCRYPTION_KEY : process.env.DB_ENCRYPTION_KEY;
if (!ENCRYPTION_KEY || ENCRYPTION_KEY.length < 32) {
    console.error('[FATAL] 环境变量 DB_ENCRYPTION_KEY 未设置或长度不足 32 字节。');
    console.error('        生成方式: openssl rand -base64 32 | cut -c1-32');
    console.error('        写入 wbs-server/.env 后重启。拒绝以弱加密启动。');
    process.exit(1);
}
function encryptPassword(password) {
    return aesPassword.encryptWithKey(ENCRYPTION_KEY, password);
}

function decryptPassword(encryptedPassword) {
    return aesPassword.decryptWithKey(ENCRYPTION_KEY, encryptedPassword);
}

// ==================== SQL Server 连接管理 ====================
// 连接池缓存
const mssqlPools = new Map();

/**
 * 获取 SQL Server 连接池
 * @param {Object} connConfig - 连接配置
 * @returns {Promise<sql.ConnectionPool>}
 */
async function getMssqlPool(connConfig) {
    externalGate.assertExternalDbAllowed('sqlserver');   // [#106 S1b] 隔离实例在建连前抛 EXTERNAL_DISABLED；正常模式无副作用
    const poolKey = `${connConfig.host}:${connConfig.port}:${connConfig.database}`;

    if (mssqlPools.has(poolKey)) {
        const pool = mssqlPools.get(poolKey);
        if (pool.connected) {
            return pool;
        }
        // 连接已断开，移除旧池
        mssqlPools.delete(poolKey);
    }

    const config = {
        user: connConfig.username,
        password: connConfig.password,
        server: connConfig.host,
        port: connConfig.port,
        database: connConfig.database,
        options: {
            encrypt: false,
            trustServerCertificate: true,
            enableArithAbort: true,
            requestTimeout: 60000
        },
        pool: {
            max: 10,
            min: 2,
            idleTimeoutMillis: 60000
        }
    };

    const pool = new sql.ConnectionPool(config);
    await pool.connect();
    mssqlPools.set(poolKey, pool);
    logger.info(`SQL Server connection pool created for ${poolKey}`);
    return pool;
}

/**
 * 关闭所有 SQL Server 连接池
 */
async function closeMssqlPools() {
    for (const [key, pool] of mssqlPools) {
        try {
            await pool.close();
            logger.info(`SQL Server connection pool closed for ${key}`);
        } catch (err) {
            logger.error(`Error closing pool ${key}:`, err.message);
        }
    }
    mssqlPools.clear();
}

// ============================================================================
// MySQL 连接池（v1.68.0 路由式多方言）
// ============================================================================

const mysql = require('mysql2/promise');
const mysqlPools = new Map();

/**
 * 获取 MySQL 连接池（mysql2/promise）
 * @param {Object} connConfig - 连接配置 { host, port, database, username, password }
 * @returns {Promise<mysql.Pool>}
 */
async function getMysqlPool(connConfig) {
    externalGate.assertExternalDbAllowed('mysql');   // [#106 S1b] 同 getMssqlPool
    const poolKey = `${connConfig.host}:${connConfig.port}:${connConfig.database}`;
    if (mysqlPools.has(poolKey)) {
        return mysqlPools.get(poolKey);
    }
    const pool = mysql.createPool({
        host: connConfig.host,
        port: connConfig.port,
        database: connConfig.database,
        user: connConfig.username,
        password: connConfig.password,
        connectionLimit: 10,
        connectTimeout: 10000,
        // smoke test 单查询不依赖事务，但保持 utf8mb4 避免中文乱码
        charset: 'utf8mb4',
    });
    // 探活一次确保配置正确
    const conn = await pool.getConnection();
    await conn.ping();
    conn.release();
    mysqlPools.set(poolKey, pool);
    logger.info(`MySQL connection pool created for ${poolKey}`);
    return pool;
}

async function closeMysqlPools() {
    for (const [key, pool] of mysqlPools) {
        try {
            await pool.end();
            logger.info(`MySQL connection pool closed for ${key}`);
        } catch (err) {
            logger.error(`Error closing MySQL pool ${key}:`, err.message);
        }
    }
    mysqlPools.clear();
}

// 进程退出时关闭连接池
let serviceStopping = false;
async function stopService() {
    if (serviceStopping) return;
    serviceStopping = true;
    await sysIterModule.stopExpirySweep();
    await implObjectsModule.stopDailyVerify();   // #77 C2b-2：模型中心实现对象每日 07:30 核验任务
    await closeMssqlPools();
    await closeMysqlPools();
    process.exit(0);
}
process.on('SIGINT', stopService);
process.on('SIGTERM', stopService);

// ==================== ODS 验收引擎 ====================

/**
 * 获取表的元数据（列信息、主键）
 * @param {sql.ConnectionPool} pool - 数据库连接池
 * @param {string} schema - Schema 名称
 * @param {string} tableName - 表名
 * @returns {Promise<{columns: Array, primaryKeys: Array}>}
 */
async function getTableMetadata(pool, schema, tableName) {
    // H0（模型详情抽屉方案 §0）：fullTableName 参数化，杜绝 OBJECT_ID 字符串注入。
    // schema 来自连接配置 default_schema，tableName 已在写入口经 validateModelTableName 校验，此处再以绑定参数兜底。
    const fullTableName = `${schema}.${tableName}`;

    // 获取列信息
    const columnsResult = await pool.request()
        .input('fullTableName', sql.NVarChar, fullTableName)
        .query(`
        SELECT
            c.name AS column_name,
            t.name AS data_type,
            c.is_nullable,
            c.max_length,
            c.precision,
            c.scale
        FROM sys.columns c
        JOIN sys.types t ON c.user_type_id = t.user_type_id
        WHERE c.object_id = OBJECT_ID(@fullTableName)
        ORDER BY c.column_id
    `);

    // 获取主键
    const pkResult = await pool.request()
        .input('fullTableName', sql.NVarChar, fullTableName)
        .query(`
        SELECT col.name AS pk_column
        FROM sys.indexes idx
        JOIN sys.index_columns ic ON idx.object_id = ic.object_id AND idx.index_id = ic.index_id
        JOIN sys.columns col ON ic.object_id = col.object_id AND ic.column_id = col.column_id
        WHERE idx.is_primary_key = 1
          AND idx.object_id = OBJECT_ID(@fullTableName)
        ORDER BY ic.key_ordinal
    `);

    // 近似行数（C6：ODS 详情抽屉「表行数」）——用 sys.partitions 而非 sys.dm_db_partition_stats：
    // 后者需 VIEW DATABASE STATE，前者只需表元数据权限，在受限只读账号下更不易被权限收敛挡（对齐 F1 探针结论）。
    // index_id 0=堆 / 1=聚集索引（含 CCI）；分区表多行故 SUM。失败不阻断字段结构返回（行数是增强信息，非主体）。
    let rowCount = null;
    try {
        const rowsResult = await pool.request()
            .input('fullTableName', sql.NVarChar, fullTableName)
            .query(`
            SELECT SUM(p.rows) AS row_count
            FROM sys.partitions p
            WHERE p.object_id = OBJECT_ID(@fullTableName)
              AND p.index_id IN (0, 1)
        `);
        const raw = rowsResult.recordset && rowsResult.recordset[0] ? rowsResult.recordset[0].row_count : null;
        if (raw !== null && raw !== undefined) {
            // SUM(bigint) 驱动可能回 number 也可能回 string。审 12（grok/gpt 双方 LOW）：用 isSafeInteger 而非 isFinite——
            // 超 2^53 会被静默舍入成「看似精确的错数」，宁可返回 null 显示「—」。现网最大表 ~3747 万 << 2^53。
            const n = Number(raw);
            if (Number.isSafeInteger(n) && n >= 0) { rowCount = n; }
        }
    } catch (e) {
        logger.warn(`[metadata] ${fullTableName} 行数查询失败（不阻断字段结构）: ${e.message}`);
    }

    return {
        columns: columnsResult.recordset,
        primaryKeys: pkResult.recordset.map(r => r.pk_column),
        rowCount: rowCount
    };
}

/**
 * 执行 ODS 验收检查
 * @param {Object} params - 验收参数
 * @returns {Promise<Object>} - 验收结果
 */
async function executeOdsValidation(params) {
    const { pool, schema, tableName, validationConfig } = params;
    const fullTableName = `${schema}.${tableName}`;
    const startTime = Date.now();
    const result = {
        overall_result: 'pass',
        total_rows: 0,
        details: {}
    };

    try {
        // 1. 获取表元数据
        const metadata = await getTableMetadata(pool, schema, tableName);
        if (metadata.columns.length === 0) {
            return {
                overall_result: 'fail',
                total_rows: 0,
                details: {
                    error: { status: 'fail', message: `表 ${fullTableName} 不存在或无法访问` }
                },
                execution_time_ms: Date.now() - startTime
            };
        }

        // 2. 数据量检查
        const countResult = await pool.request().query(`SELECT COUNT(*) as cnt FROM ${fullTableName}`);
        const rowCount = countResult.recordset[0].cnt;
        result.total_rows = rowCount;

        const minRowCount = parseInt(validationConfig.min_row_count || '0');
        result.details.row_count = {
            name: '数据量检查',
            status: rowCount >= minRowCount ? 'pass' : 'fail',
            value: rowCount,
            threshold: minRowCount
        };
        if (result.details.row_count.status === 'fail') result.overall_result = 'fail';

        // 如果表为空，跳过其他检查
        if (rowCount === 0) {
            result.details.pk_check = { name: '主键唯一性', status: 'skip', message: '表为空，跳过检查' };
            result.details.null_check = [];
            result.details.audit_fields = {};
            result.details.time_range = { status: 'skip', message: '表为空，跳过检查' };
            result.execution_time_ms = Date.now() - startTime;
            return result;
        }

        // 3. 主键唯一性检查
        if (metadata.primaryKeys.length > 0) {
            const pkColumns = metadata.primaryKeys.join(', ');
            // 单主键时直接用字段，多主键时用CONCAT拼接（CONCAT至少需要2个参数）
            const pkDistinctExpr = metadata.primaryKeys.length === 1
                ? `CAST(${metadata.primaryKeys[0]} AS NVARCHAR(MAX))`
                : `CONCAT(${metadata.primaryKeys.map(pk => `CAST(${pk} AS NVARCHAR(MAX))`).join(", '-', ")})`;
            const pkCheckResult = await pool.request().query(`
                SELECT COUNT(*) as total, COUNT(DISTINCT ${pkDistinctExpr}) as distinct_count
                FROM ${fullTableName}
            `);
            const total = pkCheckResult.recordset[0].total;
            const distinctCount = pkCheckResult.recordset[0].distinct_count;
            const duplicateRate = total > 0 ? ((total - distinctCount) / total * 100).toFixed(2) : 0;
            const isPkPass = total === distinctCount;

            result.details.pk_check = {
                name: '主键唯一性',
                status: isPkPass ? 'pass' : 'fail',
                pk_columns: metadata.primaryKeys,
                total: total,
                distinct: distinctCount,
                duplicate_rate: parseFloat(duplicateRate)
            };
            if (!isPkPass) {
                result.overall_result = 'fail';
                result.details.pk_check.suggestion = `存在 ${total - distinctCount} 条重复记录。请检查：1) 源数据是否本身存在重复；2) ETL任务是否重复执行导致数据重复写入；3) 增量同步时是否未正确处理更新逻辑`;
            }
        } else {
            // ODS 表未定义主键，检查源表是否有主键
            let sourcePrimaryKeys = [];
            // M-1：SQL Server 仍要求 sourceSchema（恢复旧保护，避免 undefined.table 漂移）；MySQL 用 sourceDatabase 兜底不依赖 schema
            if (params.sourcePool && params.sourceTable && (params.sourceDialect === 'mysql' || params.sourceSchema)) {
                try {
                    if (params.sourceDialect === 'mysql') {
                        // MySQL 源：information_schema.STATISTICS 反查主键（主键索引名恒为 PRIMARY）
                        const { sql: pkSql, params: pkParams } = buildMysqlSourcePk(params.sourceTable, params.sourceDatabase);
                        const [pkRows] = await params.sourcePool.query(pkSql, pkParams);
                        sourcePrimaryKeys = pkRows.map(r => r.pk_column);
                    } else {
                        // 解析源表名（可能包含 schema）
                        let sourceSchema = params.sourceSchema;
                        let sourceTableName = params.sourceTable;
                        if (params.sourceTable.includes('.')) {
                            const parts = params.sourceTable.split('.');
                            sourceSchema = parts[0];
                            sourceTableName = parts[1];
                        }
                        const sourceFullTableName = `${sourceSchema}.${sourceTableName}`;

                        // 查询源表主键（H0：OBJECT_ID 参数化，杜绝 source_table 注入）
                        const sourcePkResult = await params.sourcePool.request()
                            .input('sourceFullTableName', sql.NVarChar, sourceFullTableName)
                            .query(`
                            SELECT col.name AS pk_column
                            FROM sys.indexes idx
                            JOIN sys.index_columns ic ON idx.object_id = ic.object_id AND idx.index_id = ic.index_id
                            JOIN sys.columns col ON ic.object_id = col.object_id AND ic.column_id = col.column_id
                            WHERE idx.is_primary_key = 1
                              AND idx.object_id = OBJECT_ID(@sourceFullTableName)
                            ORDER BY ic.key_ordinal
                        `);
                        sourcePrimaryKeys = sourcePkResult.recordset.map(r => r.pk_column);
                    }
                } catch (sourceErr) {
                    logger.warn('获取源表主键失败:', sourceErr.message);
                }
            }

            if (sourcePrimaryKeys.length > 0) {
                // 源表有主键但 ODS 表没有，标记为 fail
                result.details.pk_check = {
                    name: '主键唯一性',
                    status: 'fail',
                    message: `ODS 表未定义主键，但源表定义了主键 [${sourcePrimaryKeys.join(', ')}]`,
                    source_pk_columns: sourcePrimaryKeys,
                    suggestion: '请为 ODS 表添加主键约束以保证数据唯一性，ODS 层应保持与源表一致的主键定义'
                };
                result.overall_result = 'fail';
            } else {
                // 源表也没有主键，跳过检查
                result.details.pk_check = {
                    name: '主键唯一性',
                    status: 'skip',
                    message: '未定义主键'
                };
            }
        }

        // 4. NOT NULL 字段空值率检查
        const nullRateThreshold = parseFloat(validationConfig.null_rate_threshold || '5');
        const auditFields = (validationConfig.audit_fields || 'dw_load_ts,dw_src_sys,dw_batch_id').split(',').map(f => f.trim().toLowerCase());

        // 筛选需要检查的字段：NOT NULL 约束且非审计字段
        const notNullColumns = metadata.columns.filter(c =>
            c.is_nullable === false &&
            !auditFields.includes(c.column_name.toLowerCase())
        );

        result.details.null_check = [];
        if (notNullColumns.length > 0) {
            // 合并为单条 SQL，一次全表扫描检查所有 NOT NULL 字段的空值率
            const nullCaseExprs = notNullColumns.map(col =>
                `SUM(CASE WHEN [${col.column_name}] IS NULL THEN 1 ELSE 0 END) as [null_${col.column_name}]`
            ).join(',\n                    ');
            const nullCheckResult = await pool.request().query(`
                SELECT COUNT(*) as total,
                    ${nullCaseExprs}
                FROM ${fullTableName}
            `);
            const row = nullCheckResult.recordset[0];
            const total = row.total;

            for (const col of notNullColumns) {
                const nullCount = row[`null_${col.column_name}`] || 0;
                const nullRate = total > 0 ? (nullCount / total * 100) : 0;

                const isNullPass = nullRate <= nullRateThreshold;
                const checkResult = {
                    column: col.column_name,
                    null_count: nullCount,
                    null_rate: parseFloat(nullRate.toFixed(2)),
                    threshold: nullRateThreshold,
                    status: isNullPass ? 'pass' : 'fail'
                };
                if (!isNullPass) {
                    checkResult.suggestion = `字段 ${col.column_name} 空值率 ${nullRate.toFixed(2)}% 超过阈值 ${nullRateThreshold}%。请检查：1) 源系统该字段是否允许为空；2) ETL映射时是否需要添加 ISNULL/COALESCE 处理；3) 字段映射是否正确`;
                }
                result.details.null_check.push(checkResult);
                if (!isNullPass) result.overall_result = 'fail';
            }
        }

        // 5. 审计字段完整性检查
        result.details.audit_fields = {};
        const auditFieldSuggestions = {
            'dw_load_ts': '请在ETL任务中添加 GETDATE() 或 CURRENT_TIMESTAMP 作为数据加载时间',
            'dw_src_sys': '请在ETL任务中添加固定值标识源系统（如 \'CRM\', \'ERP\'）',
            'dw_batch_id': '请在ETL任务中使用 FDL 系统参数 ${bdp.system.cyctime} 或任务启动时间作为批次号'
        };
        for (const auditField of auditFields) {
            const colExists = metadata.columns.find(c => c.column_name.toLowerCase() === auditField);
            if (colExists) {
                const auditCheckResult = await pool.request().query(`
                    SELECT SUM(CASE WHEN [${colExists.column_name}] IS NULL THEN 1 ELSE 0 END) as null_count
                    FROM ${fullTableName}
                `);
                const nullCount = auditCheckResult.recordset[0].null_count;
                const isAuditPass = nullCount === 0;
                result.details.audit_fields[auditField] = {
                    null_count: nullCount,
                    status: isAuditPass ? 'pass' : 'fail'
                };
                if (!isAuditPass) {
                    result.overall_result = 'fail';
                    result.details.audit_fields[auditField].suggestion = `审计字段 ${auditField} 存在 ${nullCount} 个空值。${auditFieldSuggestions[auditField] || '请检查ETL任务中该字段的赋值逻辑'}`;
                }
            } else {
                result.details.audit_fields[auditField] = {
                    status: 'missing',
                    message: '字段不存在'
                };
                // 审计字段缺失不算验收失败，仅作为信息
            }
        }

        // 5.1 dw_batch_id 一致性检查（多批次仅作为警告，兼容增量同步场景）
        const batchIdCol = metadata.columns.find(c => c.column_name.toLowerCase() === 'dw_batch_id');
        if (batchIdCol) {
            const batchIdCheckResult = await pool.request().query(`
                SELECT COUNT(DISTINCT [${batchIdCol.column_name}]) as distinct_count,
                       MIN([${batchIdCol.column_name}]) as sample_value
                FROM ${fullTableName}
                WHERE [${batchIdCol.column_name}] IS NOT NULL
            `);
            const distinctCount = batchIdCheckResult.recordset[0].distinct_count;
            const sampleValue = batchIdCheckResult.recordset[0].sample_value;

            const isBatchIdPass = distinctCount <= 1;
            result.details.batch_id_consistency = {
                distinct_count: distinctCount,
                sample_value: sampleValue,
                status: isBatchIdPass ? 'pass' : 'warn',
                message: isBatchIdPass
                    ? (distinctCount === 1 ? `批次号一致: ${sampleValue}` : '表中无数据')
                    : `发现 ${distinctCount} 个不同的批次号（增量同步属正常现象，全量同步请检查）`
            };
            if (!isBatchIdPass) {
                result.details.batch_id_consistency.suggestion = '如为全量同步表，批次号不一致通常是因为使用了 GETDATE() 作为批次号。请改用 FDL 系统参数 ${bdp.system.cyctime}（任务调度时间）。如为增量同步表，多个批次号属正常现象，可忽略此警告';
            }
        } else {
            result.details.batch_id_consistency = {
                status: 'skip',
                message: 'dw_batch_id 字段不存在，跳过一致性检查'
            };
        }

        // 6. 时间范围检查（仅展示信息）
        // 查找可能的时间字段
        const timeColumns = metadata.columns.filter(c =>
            ['datetime', 'datetime2', 'date', 'smalldatetime'].includes(c.data_type.toLowerCase()) &&
            !auditFields.includes(c.column_name.toLowerCase())
        );

        if (timeColumns.length > 0) {
            const timeCol = timeColumns[0]; // 取第一个时间字段
            const timeRangeResult = await pool.request().query(`
                SELECT MIN([${timeCol.column_name}]) as min_time, MAX([${timeCol.column_name}]) as max_time
                FROM ${fullTableName}
            `);
            result.details.time_range = {
                column: timeCol.column_name,
                min: timeRangeResult.recordset[0].min_time,
                max: timeRangeResult.recordset[0].max_time,
                status: 'info'
            };
        } else {
            result.details.time_range = {
                status: 'skip',
                message: '未找到时间类型字段'
            };
        }

        // 7. 源表数据量对比（如果提供了源系统连接信息）
        if (params.sourcePool && params.sourceTable) {
            const isMysqlSrc = params.sourceDialect === 'mysql';
            // 展示用源表名（catch 也要用）：MySQL 走 splitMysqlTable 规范化避免 db.table 输入时重复库名（M-2）；SQL Server 沿用现状
            let sourceFullTable;
            // H0：SQL Server 源表名校验 + 分隔标识符引用（]]转义），杜绝动态 FROM 注入（COUNT 查询表名不能参数化）
            let sourceSqlServerQuoted = null;
            if (isMysqlSrc) {
                const { db: srcDb, table: srcTbl } = splitMysqlTable(params.sourceTable, params.sourceDatabase);
                sourceFullTable = srcDb ? `${srcDb}.${srcTbl}` : srcTbl;
            } else {
                // 优先用 source_table 内含的 schema，其次连接默认 schema
                const parsed = validateSourceTable(params.sourceTable);
                const effSchema = (parsed.ok && parsed.schema) ? parsed.schema : (params.sourceSchema || 'dbo');
                sourceFullTable = `${effSchema}.${parsed.ok ? parsed.table : params.sourceTable}`;
                if (parsed.ok) {
                    // effSchema 可能来自连接配置（非 source_table 段），也过一遍禁字符校验再引用
                    if (!SOURCE_TABLE_FORBIDDEN_RE.test(effSchema)) {
                        sourceSqlServerQuoted = quoteSqlServerIdent(effSchema, parsed.table);
                    }
                }
            }
            try {
                let sourceRowCount;
                if (isMysqlSrc) {
                    // MySQL 源：mysql2 .query() 返回 [rows]；表名反引号包裹（库.表）
                    const { sql: cntSql, params: cntParams } = buildMysqlSourceCount(params.sourceTable, params.sourceDatabase);
                    const [cntRows] = await params.sourcePool.query(cntSql, cntParams);
                    sourceRowCount = cntRows[0].cnt;
                } else {
                    // H0：表名非法（未通过校验）→ 拒绝执行动态 FROM，不落入注入面
                    if (!sourceSqlServerQuoted) {
                        throw new Error(`源表名不合法，拒绝源表数据量对比：${params.sourceTable}`);
                    }
                    const sourceCountResult = await params.sourcePool.request().query(`SELECT COUNT(*) as cnt FROM ${sourceSqlServerQuoted}`);
                    sourceRowCount = sourceCountResult.recordset[0].cnt;
                }

                const diff = rowCount - sourceRowCount;
                const diffRate = sourceRowCount > 0 ? ((diff / sourceRowCount) * 100).toFixed(2) : (rowCount > 0 ? 100 : 0);

                const isSourcePass = diff === 0;
                result.details.source_compare = {
                    name: '源表数据量对比',
                    source_table: sourceFullTable,
                    source_database: params.sourceDatabase || '',
                    source_rows: sourceRowCount,
                    ods_rows: rowCount,
                    diff: diff,
                    diff_rate: parseFloat(diffRate),
                    status: isSourcePass ? 'pass' : 'warn' // 差异仅作为警告，不影响整体结果
                };
                if (!isSourcePass) {
                    const diffDirection = diff > 0 ? 'ODS 数据多于源表' : 'ODS 数据少于源表';
                    result.details.source_compare.suggestion = `${diffDirection}，差异 ${Math.abs(diff)} 行 (${Math.abs(parseFloat(diffRate))}%)。请检查：1) ETL任务的 WHERE 条件是否正确；2) 是否存在数据过滤逻辑；3) 增量同步时高水位线设置是否正确；4) 源表是否有实时写入导致数据差异`;
                }
            } catch (sourceErr) {
                logger.warn('Source table count error:', sourceErr.message);
                result.details.source_compare = {
                    name: '源表数据量对比',
                    source_table: sourceFullTable,
                    status: 'error',
                    message: '无法查询源表: ' + sourceErr.message
                };
            }
        }

    } catch (err) {
        logger.error('Validation error:', err.message);
        result.overall_result = 'fail';
        result.details.error = {
            status: 'fail',
            message: err.message
        };
    }

    result.execution_time_ms = Date.now() - startTime;
    return result;
}


// ==================== DIM 层验收引擎 ====================

/**
 * 执行 DIM 层验收检查（结构 + 数据 + 业务语义）
 * @param {Object} params - { pool, schema, tableName, businessKey, dimConfig }
 * @returns {Promise<Object>} - { overall_result, summary, structure, data, semantic }
 */
async function executeDimValidation(params) {
    const { pool, schema, tableName, businessKey, dimConfig, phase } = params;
    const VALID_PHASES = ['all', 'structure', 'data', 'semantic'];
    const runPhase = phase || 'all';
    if (!VALID_PHASES.includes(runPhase)) {
        return {
            overall_result: 'fail',
            summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
            structure: [], data: [], semantic: {}, total_rows: 0,
            error: `无效的验收阶段: ${runPhase}，允许值: ${VALID_PHASES.join(', ')}`
        };
    }
    const fullTableName = `[${schema}].[${tableName}]`;
    const startTime = Date.now();

    const result = {
        overall_result: 'pass',
        summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
        structure: [],
        data: [],
        semantic: {},
        total_rows: 0
    };

    // 辅助函数：添加检查结果
    function addCheck(phase, id, name, status, detail) {
        const item = { id, name, status, detail: detail || '' };
        phase.push(item);
        if (status === 'fail') result.summary.fail++;
        else if (status === 'warn') result.summary.warn++;
        else if (status === 'pass') result.summary.pass++;
        else if (status === 'skip') result.summary.skip++;
    }

    try {
        // ===== 一次性获取表元数据 =====
        // 1) 字段信息（含注释、IDENTITY）
        const colResult = await pool.request().query(`
            SELECT
                c.name            AS column_name,
                tp.name           AS data_type,
                c.is_nullable,
                c.is_identity,
                c.max_length,
                c.column_id,
                ep.value          AS description
            FROM sys.columns c
            JOIN sys.types tp ON c.user_type_id = tp.user_type_id
            LEFT JOIN sys.extended_properties ep
                ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' AND ep.class = 1
            WHERE c.object_id = OBJECT_ID('${fullTableName}')
            ORDER BY c.column_id
        `);
        const columns = colResult.recordset;

        if (columns.length === 0) {
            addCheck(result.structure, '1.1', '表存在性', 'fail', `表 ${tableName} 不存在或无字段`);
            result.overall_result = 'fail';
            result.execution_time_ms = Date.now() - startTime;
            return result;
        }

        // 2) 主键字段
        const pkResult = await pool.request().query(`
            SELECT col.name AS pk_column
            FROM sys.indexes idx
            JOIN sys.index_columns ic ON idx.object_id = ic.object_id AND idx.index_id = ic.index_id
            JOIN sys.columns col ON ic.object_id = col.object_id AND ic.column_id = col.column_id
            WHERE idx.is_primary_key = 1
              AND idx.object_id = OBJECT_ID('${fullTableName}')
            ORDER BY ic.key_ordinal
        `);
        const pkColumns = pkResult.recordset.map(r => r.pk_column);

        // 3) 索引信息（兼容 SQL Server 2016 以下，不用 STRING_AGG）
        const idxResult = await pool.request().query(`
            SELECT
                idx.name AS index_name,
                STUFF((
                    SELECT ',' + col2.name
                    FROM sys.index_columns ic2
                    JOIN sys.columns col2 ON ic2.object_id = col2.object_id AND ic2.column_id = col2.column_id
                    WHERE ic2.object_id = idx.object_id AND ic2.index_id = idx.index_id
                    ORDER BY ic2.key_ordinal
                    FOR XML PATH('')
                ), 1, 1, '') AS columns
            FROM sys.indexes idx
            WHERE idx.object_id = OBJECT_ID('${fullTableName}')
              AND idx.type > 0
            GROUP BY idx.name, idx.index_id, idx.object_id
        `);
        const indexes = idxResult.recordset;

        // 辅助：查找字段
        const colMap = {};
        columns.forEach(c => { colMap[c.column_name.toLowerCase()] = c; });
        const findCol = (name) => colMap[name.toLowerCase()];

        // ===== 判断 SCD 类型 =====
        const hasEffDt = !!findCol('dw_eff_dt');
        const isScd2 = hasEffDt;

        // ===== 推断业务键 =====
        let bizKeyColumns = [];
        if (businessKey) {
            bizKeyColumns = businessKey.split(',').map(k => k.trim());
        } else if (dimConfig && dimConfig.primary_key) {
            bizKeyColumns = dimConfig.primary_key.split(',').map(k => k.trim());
        } else {
            // 自动推断：排除 sk_、dw_ 开头和 IDENTITY 字段后，取第一个字段
            const candidates = columns.filter(c =>
                !c.column_name.toLowerCase().startsWith('sk_') &&
                !c.column_name.toLowerCase().startsWith('dw_') &&
                !c.is_identity
            );
            if (candidates.length > 0) {
                bizKeyColumns = [candidates[0].column_name];
            }
        }

        // ===== 阶段 1：结构验收（10 项） =====
        if (runPhase === 'all' || runPhase === 'structure') {

        // 1.1 代理键存在（SCD1 不要求代理键，SCD2/HYBRID 必须）
        const rawScdType = dimConfig?.scdConfig?.scdType || (isScd2 ? 'SCD2' : 'SCD1');
        const scdType = rawScdType === 'HYBRID' ? 'SCD2' : rawScdType;  // HYBRID 走 SCD2 验收路径
        const skCol = columns.find(c => c.column_name.toLowerCase().startsWith('sk_') && c.is_identity);
        if (skCol && pkColumns.includes(skCol.column_name)) {
            addCheck(result.structure, '1.1', '代理键存在', 'pass', `${skCol.column_name} (IDENTITY, PRIMARY KEY)`);
        } else if (skCol) {
            addCheck(result.structure, '1.1', '代理键存在', 'warn', `${skCol.column_name} (IDENTITY，但非 PRIMARY KEY)`);
        } else if (scdType === 'SCD1') {
            addCheck(result.structure, '1.1', '代理键存在', 'skip', 'SCD1 模式使用业务键，无需代理键');
        } else {
            addCheck(result.structure, '1.1', '代理键存在', 'fail', '未找到 sk_ 前缀的 IDENTITY 字段');
        }

        // 1.2 业务键存在
        if (bizKeyColumns.length > 0) {
            const allExist = bizKeyColumns.every(k => findCol(k));
            if (allExist) {
                const types = bizKeyColumns.map(k => `${k}(${findCol(k).data_type})`).join(', ');
                addCheck(result.structure, '1.2', '业务键存在', 'pass', types);
            } else {
                const missing = bizKeyColumns.filter(k => !findCol(k));
                addCheck(result.structure, '1.2', '业务键存在', 'fail', `字段不存在: ${missing.join(', ')}`);
            }
        } else {
            addCheck(result.structure, '1.2', '业务键存在', 'fail', '无法识别业务键');
        }

        // 1.3 - 1.5 SCD 控制字段
        const scdChecks = [
            { id: '1.3', field: 'dw_eff_dt', name: 'dw_eff_dt 字段', expectType: 'date' },
            { id: '1.4', field: 'dw_exp_dt', name: 'dw_exp_dt 字段', expectType: 'date' },
            { id: '1.5', field: 'dw_is_current_flg', name: 'dw_is_current_flg 字段', expectType: null }
        ];
        for (const chk of scdChecks) {
            if (!isScd2) {
                addCheck(result.structure, chk.id, chk.name, 'skip', 'SCD1 表无版本控制字段');
                continue;
            }
            const col = findCol(chk.field);
            if (!col) {
                addCheck(result.structure, chk.id, chk.name, 'fail', `字段不存在`);
            } else if (chk.expectType && col.data_type.toLowerCase() !== chk.expectType) {
                addCheck(result.structure, chk.id, chk.name, 'warn', `类型为 ${col.data_type}，期望 ${chk.expectType}`);
            } else {
                addCheck(result.structure, chk.id, chk.name, 'pass', `${col.data_type.toUpperCase()}`);
            }
        }

        // 1.6 - 1.8 审计字段
        const auditChecks = [
            { id: '1.6', field: 'dw_load_ts', name: 'dw_load_ts 字段' },
            { id: '1.7', field: 'dw_src_sys', name: 'dw_src_sys 字段' },
            { id: '1.8', field: 'dw_batch_id', name: 'dw_batch_id 字段' }
        ];
        for (const chk of auditChecks) {
            const col = findCol(chk.field);
            if (col) {
                addCheck(result.structure, chk.id, chk.name, 'pass', col.data_type.toUpperCase());
            } else {
                addCheck(result.structure, chk.id, chk.name, 'fail', '字段不存在');
            }
        }

        // 1.9 业务键有索引
        if (bizKeyColumns.length > 0 && bizKeyColumns.every(k => findCol(k))) {
            const bizKeySet = new Set(bizKeyColumns.map(k => k.toLowerCase()));
            const hasIndex = indexes.some(idx => {
                const idxCols = idx.columns.split(',').map(c => c.trim().toLowerCase());
                return [...bizKeySet].every(bk => idxCols.includes(bk));
            });
            if (hasIndex) {
                addCheck(result.structure, '1.9', '业务键索引', 'pass', `索引覆盖 ${bizKeyColumns.join(', ')}`);
            } else {
                addCheck(result.structure, '1.9', '业务键索引', 'fail', `${bizKeyColumns.join(', ')} 无索引覆盖`);
            }
        } else {
            addCheck(result.structure, '1.9', '业务键索引', 'skip', '业务键未确定');
        }

        // 1.10 字段注释覆盖率（DIM 层要求 100%）
        const totalCols = columns.length;
        const commentedCols = columns.filter(c => c.description && c.description.toString().trim() !== '').length;
        const coverageRate = totalCols > 0 ? (commentedCols / totalCols * 100).toFixed(1) : 0;
        if (commentedCols === totalCols) {
            addCheck(result.structure, '1.10', '字段注释覆盖率', 'pass', `${commentedCols}/${totalCols} (100%)`);
        } else {
            const missing = columns.filter(c => !c.description || c.description.toString().trim() === '').map(c => c.column_name);
            addCheck(result.structure, '1.10', '字段注释覆盖率', 'fail', `${commentedCols}/${totalCols} (${coverageRate}%)，缺失: ${missing.join(', ')}`);
        }
        } // end phase: structure

        // ===== 阶段 2：数据验收（5 项） =====
        if (runPhase === 'all' || runPhase === 'data') {
        // 先检查表中是否有数据
        const countResult = await pool.request().query(`SELECT COUNT(*) AS cnt FROM ${fullTableName}`);
        result.total_rows = countResult.recordset[0].cnt;

        if (result.total_rows === 0) {
            addCheck(result.data, '2.1', '当前版本数 = 业务键去重数', 'skip', '表中无数据');
            addCheck(result.data, '2.2', '当前版本 dw_exp_dt 一致', 'skip', '表中无数据');
            addCheck(result.data, '2.3', '无重复当前版本', 'skip', '表中无数据');
            addCheck(result.data, '2.4', '版本链连续', 'skip', '表中无数据');
            addCheck(result.data, '2.5', '审计日志存在', 'skip', '表中无数据');
        } else if (!isScd2) {
            // SCD1 表跳过版本相关检查
            addCheck(result.data, '2.1', '当前版本数 = 业务键去重数', 'skip', 'SCD1 表无版本控制');
            addCheck(result.data, '2.2', '当前版本 dw_exp_dt 一致', 'skip', 'SCD1 表无版本控制');
            addCheck(result.data, '2.3', '无重复当前版本', 'skip', 'SCD1 表无版本控制');
            addCheck(result.data, '2.4', '版本链连续', 'skip', 'SCD1 表无版本控制');
            // 审计日志仍然检查
            try {
                const auditResult = await pool.request().query(`
                    SELECT TOP 1 created_at FROM ${schema}.dw_audit_log
                    WHERE table_name = '${tableName}' ORDER BY created_at DESC
                `);
                if (auditResult.recordset.length > 0) {
                    const lastDate = auditResult.recordset[0].created_at;
                    addCheck(result.data, '2.5', '审计日志存在', 'pass', `最近: ${new Date(lastDate).toLocaleDateString()}`);
                } else {
                    addCheck(result.data, '2.5', '审计日志存在', 'warn', '无审计日志记录');
                }
            } catch (e) {
                addCheck(result.data, '2.5', '审计日志存在', 'warn', `审计表查询失败: ${e.message}`);
            }
        } else {
            // SCD2 表：并行执行 5 项数据验收
            const bizKeyExpr = bizKeyColumns.length === 1
                ? `[${bizKeyColumns[0]}]`
                : `CONCAT(${bizKeyColumns.map(k => `CAST([${k}] AS NVARCHAR(MAX))`).join(", '-', ")})`;

            // 版本链排序：优先用 change_id（业务顺序），否则回退到 dw_load_ts
            const hasChangeId = !!findCol('change_id');
            const versionOrderBy = hasChangeId
                ? '[change_id], [dw_eff_dt], [dw_load_ts]'
                : '[dw_eff_dt], [dw_load_ts]';

            const dataChecks = await Promise.all([
                // 2.1 当前版本数 = 业务键去重数
                pool.request().query(`
                    SELECT COUNT(*) AS total, COUNT(DISTINCT ${bizKeyExpr}) AS distinct_bk
                    FROM ${fullTableName} WHERE [dw_is_current_flg] = 1
                `).catch(e => ({ error: e.message })),

                // 2.2 当前版本 dw_exp_dt = 9999-12-31
                pool.request().query(`
                    SELECT COUNT(*) AS bad_count
                    FROM ${fullTableName}
                    WHERE [dw_is_current_flg] = 1 AND [dw_exp_dt] <> '9999-12-31'
                `).catch(e => ({ error: e.message })),

                // 2.3 无重复当前版本
                pool.request().query(`
                    SELECT COUNT(*) AS dup_groups FROM (
                        SELECT ${bizKeyExpr} AS bk
                        FROM ${fullTableName}
                        WHERE [dw_is_current_flg] = 1
                        GROUP BY ${bizKeyExpr}
                        HAVING COUNT(*) > 1
                    ) t
                `).catch(e => ({ error: e.message })),

                // 2.4 版本链连续（抽样 100 个多版本业务键）
                pool.request().query(`
                    WITH multi_ver AS (
                        SELECT ${bizKeyExpr} AS bk
                        FROM ${fullTableName}
                        GROUP BY ${bizKeyExpr}
                        HAVING COUNT(*) > 1
                    ),
                    sampled AS (
                        SELECT TOP 100 bk FROM multi_ver ORDER BY bk
                    ),
                    chained AS (
                        SELECT
                            ${bizKeyExpr} AS bk,
                            [dw_exp_dt],
                            LEAD([dw_eff_dt]) OVER (PARTITION BY ${bizKeyExpr} ORDER BY ${versionOrderBy}) AS next_eff_dt
                        FROM ${fullTableName}
                        WHERE ${bizKeyExpr} IN (SELECT bk FROM sampled)
                    )
                    SELECT COUNT(*) AS gap_count
                    FROM chained
                    WHERE next_eff_dt IS NOT NULL AND [dw_exp_dt] <> next_eff_dt
                `).catch(e => ({ error: e.message })),

                // 2.5 审计日志存在
                pool.request().query(`
                    SELECT TOP 1 created_at FROM ${schema}.dw_audit_log
                    WHERE table_name = '${tableName}' ORDER BY created_at DESC
                `).catch(e => ({ error: e.message }))
            ]);

            // 处理 2.1
            const check21 = dataChecks[0];
            if (check21.error) {
                addCheck(result.data, '2.1', '当前版本数 = 业务键去重数', 'fail', `查询失败: ${check21.error}`);
            } else {
                const { total, distinct_bk } = check21.recordset[0];
                if (total === distinct_bk) {
                    addCheck(result.data, '2.1', '当前版本数 = 业务键去重数', 'pass', `${total.toLocaleString()} = ${distinct_bk.toLocaleString()}`);
                } else {
                    addCheck(result.data, '2.1', '当前版本数 = 业务键去重数', 'fail', `${total.toLocaleString()} ≠ ${distinct_bk.toLocaleString()}`);
                }
            }

            // 处理 2.2
            const check22 = dataChecks[1];
            if (check22.error) {
                addCheck(result.data, '2.2', '当前版本 dw_exp_dt 一致', 'fail', `查询失败: ${check22.error}`);
            } else {
                const badCount = check22.recordset[0].bad_count;
                if (badCount === 0) {
                    addCheck(result.data, '2.2', '当前版本 dw_exp_dt 一致', 'pass', `异常: 0 条`);
                } else {
                    addCheck(result.data, '2.2', '当前版本 dw_exp_dt 一致', 'fail', `异常: ${badCount} 条 dw_exp_dt ≠ 9999-12-31`);
                }
            }

            // 处理 2.3
            const check23 = dataChecks[2];
            if (check23.error) {
                addCheck(result.data, '2.3', '无重复当前版本', 'fail', `查询失败: ${check23.error}`);
            } else {
                const dupGroups = check23.recordset[0].dup_groups;
                if (dupGroups === 0) {
                    addCheck(result.data, '2.3', '无重复当前版本', 'pass', `重复: 0 组`);
                } else {
                    addCheck(result.data, '2.3', '无重复当前版本', 'fail', `重复: ${dupGroups} 组`);
                }
            }

            // 处理 2.4
            const check24 = dataChecks[3];
            if (check24.error) {
                addCheck(result.data, '2.4', '版本链连续', 'warn', `查询失败: ${check24.error}`);
            } else {
                const gapCount = check24.recordset[0].gap_count;
                if (gapCount === 0) {
                    addCheck(result.data, '2.4', '版本链连续', 'pass', `断裂: 0 处 (抽样 100 个多版本业务键)`);
                } else {
                    addCheck(result.data, '2.4', '版本链连续', 'fail', `断裂: ${gapCount} 处`);
                }
            }

            // 处理 2.5
            const check25 = dataChecks[4];
            if (check25.error) {
                addCheck(result.data, '2.5', '审计日志存在', 'warn', `审计表查询失败: ${check25.error}`);
            } else if (check25.recordset.length > 0) {
                const lastDate = check25.recordset[0].created_at;
                addCheck(result.data, '2.5', '审计日志存在', 'pass', `最近: ${new Date(lastDate).toLocaleDateString()}`);
            } else {
                addCheck(result.data, '2.5', '审计日志存在', 'warn', '无审计日志记录');
            }
        }
        } // end phase: data

        // ===== 阶段 3：业务语义 =====
        if (runPhase === 'all' || runPhase === 'semantic') {
        // 字段分类
        const skFields = columns.filter(c => c.column_name.toLowerCase().startsWith('sk_'));
        const scdFields = columns.filter(c => ['dw_eff_dt', 'dw_exp_dt', 'dw_is_current_flg', 'dw_is_initial_flg'].includes(c.column_name.toLowerCase()));
        const auditFields = columns.filter(c => ['dw_load_ts', 'dw_src_sys', 'dw_batch_id'].includes(c.column_name.toLowerCase()));
        const bizKeySet = new Set(bizKeyColumns.map(k => k.toLowerCase()));
        const systemColNames = new Set([
            ...skFields.map(c => c.column_name.toLowerCase()),
            ...scdFields.map(c => c.column_name.toLowerCase()),
            ...auditFields.map(c => c.column_name.toLowerCase()),
            ...bizKeyColumns.map(k => k.toLowerCase())
        ]);
        const bizFields = columns.filter(c => !systemColNames.has(c.column_name.toLowerCase()));

        result.semantic = {
            scd_type: isScd2 ? 'SCD2' : 'SCD1',
            business_key: bizKeyColumns.map(k => {
                const col = findCol(k);
                return { name: k, type: col ? col.data_type : 'unknown' };
            }),
            field_groups: {
                surrogate_key: skFields.map(c => ({ name: c.column_name, type: c.data_type, description: c.description || '' })),
                business_key: bizKeyColumns.map(k => { const c = findCol(k); return c ? { name: c.column_name, type: c.data_type, description: c.description || '' } : { name: k, type: 'unknown', description: '' }; }),
                scd_control: scdFields.map(c => ({ name: c.column_name, type: c.data_type, description: c.description || '' })),
                audit: auditFields.map(c => ({ name: c.column_name, type: c.data_type, description: c.description || '' })),
                business: bizFields.map(c => ({ name: c.column_name, type: c.data_type, description: c.description || '' }))
            },
            total_columns: columns.length
        };
        } // end phase: semantic

        // ===== 计算 overall_result =====
        result.phase = runPhase;
        if (runPhase === 'semantic') {
            // 语义验收无自动判定，返回 pending 等待人工确认
            result.overall_result = 'pending';
        } else if (result.summary.fail > 0) {
            result.overall_result = 'fail';
        } else if (result.summary.warn > 0) {
            result.overall_result = 'warn';
        } else {
            result.overall_result = 'pass';
        }

    } catch (err) {
        logger.error('DIM validation error:', err.message);
        result.overall_result = 'fail';
        result.summary.fail++;
        result.structure.push({ id: 'ERR', name: '执行异常', status: 'fail', detail: err.message });
    }

    result.execution_time_ms = Date.now() - startTime;
    return result;
}


// ==================== DWD 验收引擎 ====================
async function executeDwdValidation(params) {
    const { pool, schema, tableName, dwdConfig, phase } = params;
    const VALID_PHASES = ['all', 'structure', 'data'];
    const runPhase = phase || 'all';
    if (!VALID_PHASES.includes(runPhase)) {
        return {
            overall_result: 'fail',
            summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
            structure: [], data: [], total_rows: 0,
            error: `无效的验收阶段: ${runPhase}，允许值: ${VALID_PHASES.join(', ')}`
        };
    }
    const fullTableName = `[${schema}].[${tableName}]`;
    const startTime = Date.now();

    const result = {
        overall_result: 'pass',
        summary: { pass: 0, fail: 0, warn: 0, skip: 0 },
        structure: [],
        data: [],
        total_rows: 0
    };

    function addCheck(phaseArr, id, name, status, detail) {
        const item = { id, name, status, detail: detail || '' };
        phaseArr.push(item);
        if (status === 'fail') result.summary.fail++;
        else if (status === 'warn') result.summary.warn++;
        else if (status === 'pass') result.summary.pass++;
        else if (status === 'skip') result.summary.skip++;
    }

    try {
        // ===== 一次性获取表元数据 =====
        const colResult = await pool.request().query(`
            SELECT
                c.name            AS column_name,
                tp.name           AS data_type,
                c.is_nullable,
                c.is_identity,
                c.max_length,
                c.column_id,
                ep.value          AS description
            FROM sys.columns c
            JOIN sys.types tp ON c.user_type_id = tp.user_type_id
            LEFT JOIN sys.extended_properties ep
                ON ep.major_id = c.object_id AND ep.minor_id = c.column_id AND ep.name = 'MS_Description' AND ep.class = 1
            WHERE c.object_id = OBJECT_ID('${fullTableName}')
            ORDER BY c.column_id
        `);
        const columns = colResult.recordset;

        if (columns.length === 0) {
            addCheck(result.structure, '1.1', '表存在性', 'fail', `表 ${tableName} 不存在或无字段`);
            result.overall_result = 'fail';
            result.execution_time_ms = Date.now() - startTime;
            return result;
        }

        // 主键字段
        const pkResult = await pool.request().query(`
            SELECT col.name AS pk_column
            FROM sys.indexes idx
            JOIN sys.index_columns ic ON idx.object_id = ic.object_id AND idx.index_id = ic.index_id
            JOIN sys.columns col ON ic.object_id = col.object_id AND ic.column_id = col.column_id
            WHERE idx.is_primary_key = 1
              AND idx.object_id = OBJECT_ID('${fullTableName}')
            ORDER BY ic.key_ordinal
        `);
        const pkColumns = pkResult.recordset.map(r => r.pk_column);

        // 辅助：查找字段
        const colMap = {};
        columns.forEach(c => { colMap[c.column_name.toLowerCase()] = c; });
        const findCol = (name) => colMap[name.toLowerCase()];

        // ===== 阶段 1：结构验收（7~8 项） =====
        if (runPhase === 'all' || runPhase === 'structure') {

        // 1.1 表存在性
        addCheck(result.structure, '1.1', '表存在性', 'pass', `${columns.length} 个字段`);

        // 1.2 主键存在
        if (pkColumns.length > 0) {
            addCheck(result.structure, '1.2', '主键存在', 'pass', `PK: ${pkColumns.join(', ')}`);
        } else {
            addCheck(result.structure, '1.2', '主键存在', 'fail', '无主键');
        }

        // 1.3 主键唯一性约束（PRIMARY KEY 天然唯一）
        if (pkColumns.length > 0) {
            addCheck(result.structure, '1.3', '主键唯一性约束', 'pass', 'PRIMARY KEY 天然唯一');
        } else {
            addCheck(result.structure, '1.3', '主键唯一性约束', 'skip', '无主键');
        }

        // 1.4 - 1.6 审计字段
        const auditChecks = [
            { id: '1.4', field: 'dw_load_ts', name: '审计字段 dw_load_ts' },
            { id: '1.5', field: 'dw_src_sys', name: '审计字段 dw_src_sys' },
            { id: '1.6', field: 'dw_batch_id', name: '审计字段 dw_batch_id' }
        ];
        for (const chk of auditChecks) {
            const col = findCol(chk.field);
            if (col) {
                addCheck(result.structure, chk.id, chk.name, 'pass', col.data_type.toUpperCase());
            } else {
                addCheck(result.structure, chk.id, chk.name, 'fail', '字段不存在');
            }
        }

        // 1.7 字段注释覆盖率（DWD 层要求 100%）
        const totalCols = columns.length;
        const commentedCols = columns.filter(c => c.description && c.description.toString().trim() !== '').length;
        const coverageRate = totalCols > 0 ? (commentedCols / totalCols * 100).toFixed(1) : 0;
        if (commentedCols === totalCols) {
            addCheck(result.structure, '1.7', '字段注释覆盖率', 'pass', `${commentedCols}/${totalCols} (100%)`);
        } else {
            const missing = columns.filter(c => !c.description || c.description.toString().trim() === '').map(c => c.column_name);
            addCheck(result.structure, '1.7', '字段注释覆盖率', 'fail', `${commentedCols}/${totalCols} (${coverageRate}%)，缺失: ${missing.join(', ')}`);
        }

        // 1.8 dw_hash_val 字段（可选，hashEnabled 时检查）
        const hashEnabled = dwdConfig && dwdConfig.hashEnabled;
        if (hashEnabled) {
            const hashCol = findCol('dw_hash_val');
            if (hashCol) {
                addCheck(result.structure, '1.8', 'dw_hash_val 字段', 'pass', hashCol.data_type.toUpperCase());
            } else {
                addCheck(result.structure, '1.8', 'dw_hash_val 字段', 'fail', '配置启用了 hash 但字段不存在');
            }
        } else {
            const hashCol = findCol('dw_hash_val');
            if (hashCol) {
                addCheck(result.structure, '1.8', 'dw_hash_val 字段', 'pass', `${hashCol.data_type.toUpperCase()}（存在，配置未显式启用）`);
            } else {
                addCheck(result.structure, '1.8', 'dw_hash_val 字段', 'skip', '未启用 hash 变更检测');
            }
        }
        } // end phase: structure

        // ===== 阶段 2：数据验收（6 项） =====
        if (runPhase === 'all' || runPhase === 'data') {

        // 2.1 数据量
        const countResult = await pool.request().query(`SELECT COUNT(*) AS cnt FROM ${fullTableName}`);
        result.total_rows = countResult.recordset[0].cnt;

        if (result.total_rows === 0) {
            addCheck(result.data, '2.1', '数据量', 'fail', '表中无数据');
            addCheck(result.data, '2.2', '主键唯一性', 'skip', '表中无数据');
            addCheck(result.data, '2.3', '审计字段空值', 'skip', '表中无数据');
            addCheck(result.data, '2.4', '批次号一致性', 'skip', '表中无数据');
            addCheck(result.data, '2.5', 'dw_hash_val 填充率', 'skip', '表中无数据');
            addCheck(result.data, '2.6', 'ODS 源表行数对比', 'skip', '表中无数据');
        } else {
            addCheck(result.data, '2.1', '数据量', 'pass', `${result.total_rows.toLocaleString()} 行`);

            // 并行执行 2.2 - 2.6
            const pkExpr = pkColumns.length === 1
                ? `[${pkColumns[0]}]`
                : `CONCAT(${pkColumns.map(k => `CAST([${k}] AS NVARCHAR(MAX))`).join(", '-', ")})`;

            // 确定 ODS 主表名
            let odsMainTable = null;
            if (dwdConfig && dwdConfig.sourceTables && dwdConfig.sourceTables.length > 0) {
                odsMainTable = dwdConfig.sourceTables[0].tableName || dwdConfig.sourceTables[0].name;
            }

            const hasHashCol = !!findCol('dw_hash_val');

            const dataChecks = await Promise.all([
                // 2.2 主键唯一性
                pkColumns.length > 0
                    ? pool.request().query(`
                        SELECT COUNT(*) AS total, COUNT(DISTINCT ${pkExpr}) AS distinct_pk
                        FROM ${fullTableName}
                      `).catch(e => ({ error: e.message }))
                    : Promise.resolve({ skip: '无主键' }),

                // 2.3 审计字段空值
                pool.request().query(`
                    SELECT
                        SUM(CASE WHEN [dw_load_ts] IS NULL THEN 1 ELSE 0 END) AS null_load_ts,
                        SUM(CASE WHEN [dw_src_sys] IS NULL THEN 1 ELSE 0 END) AS null_src_sys,
                        SUM(CASE WHEN [dw_batch_id] IS NULL THEN 1 ELSE 0 END) AS null_batch_id
                    FROM ${fullTableName}
                `).catch(e => ({ error: e.message })),

                // 2.4 批次号一致性
                pool.request().query(`
                    SELECT COUNT(DISTINCT [dw_batch_id]) AS batch_count,
                           MIN([dw_batch_id]) AS min_batch,
                           MAX([dw_batch_id]) AS max_batch
                    FROM ${fullTableName}
                `).catch(e => ({ error: e.message })),

                // 2.5 dw_hash_val 填充率
                hasHashCol
                    ? pool.request().query(`
                        SELECT
                            COUNT(*) AS total,
                            SUM(CASE WHEN [dw_hash_val] IS NULL OR [dw_hash_val] = '' THEN 1 ELSE 0 END) AS null_count
                        FROM ${fullTableName}
                      `).catch(e => ({ error: e.message }))
                    : Promise.resolve({ skip: '无 dw_hash_val 字段' }),

                // 2.6 ODS 源表行数对比
                odsMainTable
                    ? pool.request().query(`
                        SELECT COUNT(*) AS ods_count FROM [${schema}].[${odsMainTable}]
                      `).catch(e => ({ error: e.message }))
                    : Promise.resolve({ skip: '无法确定 ODS 主表' })
            ]);

            // 处理 2.2
            const check22 = dataChecks[0];
            if (check22.skip) {
                addCheck(result.data, '2.2', '主键唯一性', 'skip', check22.skip);
            } else if (check22.error) {
                addCheck(result.data, '2.2', '主键唯一性', 'fail', `查询失败: ${check22.error}`);
            } else {
                const { total, distinct_pk } = check22.recordset[0];
                if (total === distinct_pk) {
                    addCheck(result.data, '2.2', '主键唯一性', 'pass', `${total.toLocaleString()} 行，主键全部唯一`);
                } else {
                    addCheck(result.data, '2.2', '主键唯一性', 'fail', `总行数 ${total.toLocaleString()}，去重 ${distinct_pk.toLocaleString()}，重复 ${(total - distinct_pk).toLocaleString()} 行`);
                }
            }

            // 处理 2.3
            const check23 = dataChecks[1];
            if (check23.error) {
                addCheck(result.data, '2.3', '审计字段空值', 'fail', `查询失败: ${check23.error}`);
            } else {
                const { null_load_ts, null_src_sys, null_batch_id } = check23.recordset[0];
                const nullFields = [];
                if (null_load_ts > 0) nullFields.push(`dw_load_ts: ${null_load_ts}`);
                if (null_src_sys > 0) nullFields.push(`dw_src_sys: ${null_src_sys}`);
                if (null_batch_id > 0) nullFields.push(`dw_batch_id: ${null_batch_id}`);
                if (nullFields.length === 0) {
                    addCheck(result.data, '2.3', '审计字段空值', 'pass', '3 个审计字段无空值');
                } else {
                    addCheck(result.data, '2.3', '审计字段空值', 'fail', `空值: ${nullFields.join(', ')}`);
                }
            }

            // 处理 2.4
            const check24 = dataChecks[2];
            if (check24.error) {
                addCheck(result.data, '2.4', '批次号一致性', 'fail', `查询失败: ${check24.error}`);
            } else {
                const { batch_count, min_batch, max_batch } = check24.recordset[0];
                if (batch_count === 1) {
                    addCheck(result.data, '2.4', '批次号一致性', 'pass', `1 个批次: ${min_batch}`);
                } else {
                    addCheck(result.data, '2.4', '批次号一致性', 'warn', `${batch_count} 个批次 (${min_batch} ~ ${max_batch})，增量模式正常`);
                }
            }

            // 处理 2.5
            const check25 = dataChecks[3];
            if (check25.skip) {
                addCheck(result.data, '2.5', 'dw_hash_val 填充率', 'skip', check25.skip);
            } else if (check25.error) {
                addCheck(result.data, '2.5', 'dw_hash_val 填充率', 'fail', `查询失败: ${check25.error}`);
            } else {
                const { total, null_count } = check25.recordset[0];
                const fillRate = ((total - null_count) / total * 100).toFixed(1);
                if (null_count === 0) {
                    addCheck(result.data, '2.5', 'dw_hash_val 填充率', 'pass', `${total.toLocaleString()} 行，100% 填充`);
                } else {
                    addCheck(result.data, '2.5', 'dw_hash_val 填充率', 'warn', `填充率 ${fillRate}%，${null_count.toLocaleString()} 行为空`);
                }
            }

            // 处理 2.6
            const check26 = dataChecks[4];
            if (check26.skip) {
                addCheck(result.data, '2.6', 'ODS 源表行数对比', 'skip', check26.skip);
            } else if (check26.error) {
                addCheck(result.data, '2.6', 'ODS 源表行数对比', 'warn', `ODS 表查询失败: ${check26.error}`);
            } else {
                const odsCount = check26.recordset[0].ods_count;
                const diff = Math.abs(result.total_rows - odsCount);
                const diffRate = odsCount > 0 ? (diff / odsCount * 100).toFixed(2) : 0;
                if (diff === 0) {
                    addCheck(result.data, '2.6', 'ODS 源表行数对比', 'pass', `DWD ${result.total_rows.toLocaleString()} = ODS ${odsCount.toLocaleString()}`);
                } else if (parseFloat(diffRate) <= 5) {
                    addCheck(result.data, '2.6', 'ODS 源表行数对比', 'pass', `DWD ${result.total_rows.toLocaleString()} vs ODS ${odsCount.toLocaleString()}，差异 ${diff} 行 (${diffRate}%)`);
                } else {
                    addCheck(result.data, '2.6', 'ODS 源表行数对比', 'warn', `DWD ${result.total_rows.toLocaleString()} vs ODS ${odsCount.toLocaleString()}，差异 ${diff} 行 (${diffRate}%)，超过 5% 阈值`);
                }
            }
        }
        } // end phase: data

        // ===== 计算 overall_result =====
        result.phase = runPhase;
        if (result.summary.fail > 0) {
            result.overall_result = 'fail';
        } else if (result.summary.warn > 0) {
            result.overall_result = 'warn';
        } else {
            result.overall_result = 'pass';
        }

    } catch (err) {
        logger.error('DWD validation error:', err.message);
        result.overall_result = 'fail';
        result.summary.fail++;
        result.structure.push({ id: 'ERR', name: '执行异常', status: 'fail', detail: err.message });
    }

    result.execution_time_ms = Date.now() - startTime;
    return result;
}


// ==================== 认证中间件 ====================

// JWT验证中间件
function authenticateToken(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];  // Bearer TOKEN

    if (!token) {
        return res.status(401).json({ error: '未登录,请先登录' });
    }

    jwt.verify(token, JWT_SECRET, (err, user) => {
        if (err) {
            return res.status(403).json({ error: '登录已过期,请重新登录' });
        }
        // 实时校验用户状态，禁用用户立即失效
        db.get("SELECT status FROM users WHERE id = ?", [user.id], (dbErr, row) => {
            if (dbErr) return res.status(500).json({ error: dbErr.message });
            if (!row) return res.status(403).json({ error: '账号不存在' });
            if (row.status !== 'active') {
                return res.status(403).json({ error: '账号已被禁用' });
            }
            req.user = user;
            next();
        });
    });
}

// 管理员权限验证中间件
function requireAdmin(req, res, next) {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足,需要管理员权限' });
    }
    next();
}

// 发布者或管理员权限验证中间件
function requirePublisherOrAdmin(req, res, next) {
    if (req.user.role !== 'admin' && req.user.role !== 'publisher') {
        return res.status(403).json({ error: '权限不足,需要发布者或管理员权限' });
    }
    next();
}

// 写权限白名单中间件：仅 admin / publisher / user 三种角色可调用写接口
// 改为白名单是为了防御未来新增角色或拼写异常时的意外放行（viewer 之外的未知角色一律拒）
const WRITE_ALLOWED_ROLES = ['admin', 'publisher', 'user'];
function requireNonViewer(req, res, next) {
    if (!req.user || !WRITE_ALLOWED_ROLES.includes(req.user.role)) {
        return res.status(403).json({ error: '查看者或未知角色无权执行此操作' });
    }
    next();
}

// v1.72.5 协作单 exporter-or-非viewer 中间件：在 requireNonViewer 基础上为 viewer 角色开一道窗
// 仅用于 admin 直派场景下 viewer 收单后能完成 submit-export / return-to-dev
// 规则：
//   - admin / publisher / user → 直接放行（同 requireNonViewer）
//   - viewer → 查 collab_requests.exporter_user_id，若 === userId 则放行（业务层 endpoint 内部还有一次判断，双重保险）
//   - 其他未知角色 → 拒
// 注意：仅放开"提交导出结果（submit-export）"+"回退到开发（return-to-dev）"两个动作；
//       通用附件上传 / notify / 转派等其他写接口仍走 requireNonViewer，viewer 一律拒
async function requireExporterOrNonViewer(req, res, next) {
    if (!req.user) {
        return res.status(401).json({ error: '未登录' });
    }
    if (WRITE_ALLOWED_ROLES.includes(req.user.role)) {
        return next();
    }
    if (req.user.role !== 'viewer') {
        return res.status(403).json({ error: '未知角色无权执行此操作' });
    }
    // viewer 分支：查协作单看是否本单 exporter
    const idStr = req.params && req.params.id;
    if (!idStr || !/^[1-9]\d*$/.test(String(idStr))) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = Number(idStr);
    // codex 49 M-1：与 endpoint 内层保持防御对称
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }
    try {
        const collab = await dbGetAsync(
            'SELECT exporter_user_id FROM collab_requests WHERE id = ?',
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在' });
        }
        if (collab.exporter_user_id == null || Number(collab.exporter_user_id) !== Number(req.user.id)) {
            return res.status(403).json({
                error: '查看者仅可操作本人被指派的协作单',
                code: 'VIEWER_NOT_EXPORTER'
            });
        }
        return next();
    } catch (e) {
        // codex 49 L-1：结构化错误码与项目约定对齐
        logger.error(`[requireExporterOrNonViewer] DB 查询失败 id=${idStr}: ${e.message}`);
        return res.status(500).json({ error: '权限校验失败', code: 'EXPORTER_PERMISSION_CHECK_FAILED' });
    }
}

// 模型业务权限：编辑配置，ID按String精确比较，负责人名trim后不区分大小写（#116）。
// 规则：admin OR 该模型的 tech_owner OR 该模型的创建者
function canEditModel(user, model) {
    if (!user || !model || user.role === 'viewer') return false;
    if (user.role === 'admin') return true;
    const norm = value => value ? String(value).trim().toLowerCase() : '';
    const userName = norm(user.display_name || user.username);
    if (userName && userName === norm(model.tech_owner)) return true;
    if (user.id && model.created_by_id != null && String(model.created_by_id) === String(user.id)) return true;
    return false;
}

// 验收上线能力：admin / publisher / 技术负责人；任务领取人不再获得模型能力。
function canOperateModel(user, model) {
    if (!user || !model || user.role === 'viewer') return false;
    if (user.role === 'admin' || user.role === 'publisher') return true;
    const norm = value => value ? String(value).trim().toLowerCase() : '';
    const userName = norm(user.display_name || user.username);
    return !!userName && userName === norm(model.tech_owner);
}

// 可选认证中间件(不强制登录,但如果有token会解析)
function optionalAuth(req, res, next) {
    const authHeader = req.headers['authorization'];
    const token = authHeader && authHeader.split(' ')[1];

    if (token) {
        jwt.verify(token, JWT_SECRET, (err, user) => {
            if (!err) req.user = user;
            next();
        });
    } else {
        next();
    }
}

// ==================== 用户认证 API ====================

// 修改密码
app.post('/api/auth/change-password', authenticateToken, async (req, res) => {
    const { oldPassword, newPassword } = req.body;
    const userId = req.user.id;

    if (!oldPassword || !newPassword) {
        return res.status(400).json({ error: '旧密码和新密码不能为空' });
    }

    try {
        // 获取当前用户密码hash
        db.get("SELECT password FROM users WHERE id = ?", [userId], async (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!row) return res.status(404).json({ error: '用户不存在' });

            // 验证旧密码
            const valid = await bcrypt.compare(oldPassword, row.password);
            if (!valid) {
                return res.status(401).json({ error: '旧密码错误' });
            }

            // 更新新密码
            const hashedNewPassword = await bcrypt.hash(newPassword, 10);
            db.run("UPDATE users SET password = ? WHERE id = ?", [hashedNewPassword, userId], (err) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json({ message: '密码修改成功' });
            });
        });
    } catch (e) {
        res.status(500).json({ error: '服务器错误' });
    }
});

// 用户登录
app.post('/api/auth/login', (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: '用户名和密码不能为空' });
    }

    db.get("SELECT * FROM users WHERE username = ? AND status = 'active'", [username], async (err, user) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!user) return res.status(401).json({ error: '用户名或密码错误' });

        try {
            const validPassword = await bcrypt.compare(password, user.password);
            if (!validPassword) {
                return res.status(401).json({ error: '用户名或密码错误' });
            }

            // 生成JWT Token
            const token = jwt.sign(
                {
                    id: user.id,
                    username: user.username,
                    display_name: user.display_name,
                    role: user.role
                },
                JWT_SECRET,
                { expiresIn: JWT_EXPIRES_IN }
            );

            res.json({
                message: '登录成功',
                token: token,
                user: {
                    id: user.id,
                    username: user.username,
                    display_name: user.display_name,
                    role: user.role
                }
            });
        } catch (e) {
            res.status(500).json({ error: '登录验证失败' });
        }
    });
});

// 获取系统版本号（无需认证）
app.get('/api/version', (req, res) => {
    res.json({
        version: packageJson.version,
        name: '智数协同平台',
        nameEn: 'Smart Data Hub',
        // [#106 S1a] 有效运行模式（只读，原有字段不变）：W10 部署后核对、W3 测试启动器等 /api/version.instance 握手
        mode: INSTANCE_CONFIG.mode,
        instance: INSTANCE_CONFIG.instance,
        external: INSTANCE_CONFIG.external,
        background: INSTANCE_CONFIG.background,
        commit: DEPLOY_COMMIT
    });
});

// [#106 S3a] 汇总就绪接口（无需认证、只读、不写库、不触发任何初始化）：W3 临时实例启动器据此等「测试所需模块全部就绪」，W10 部署后核对复用。
//   模块名（稳定小写短名）：core / issue / issue_v1750 / issue_lite / quick_log / collab_dualcheck / correction / sys_iteration / periodic / legacy_archive / it_ledger / sysbuild / incident。
//   每项 { ready, code }：就绪 code=null；未就绪 code 只取错误对象上形态合法的 code，否则 INIT_FAILED（状态对象里的 error 多为中文长句，原文不出）/ 无错误则 NOT_READY；
//   it_ledger 沿用 LEDGER_DRAINING / LEDGER_UNAVAILABLE / LEDGER_NOT_READY。全部就绪 200，否则 503（同样带 JSON 体）。
//   各模块的访问函数是只读折算（utils/health-ready.js），不改它们现有的中间件与 503 行为。
const healthReady = require('./utils/health-ready');
app.get('/api/health/ready', (req, res) => {
    const uploadsReadiness = uploadsGuard.getReadiness();
    const report = healthReady.buildReport({
        instance: INSTANCE_CONFIG.instance,
        mode: INSTANCE_CONFIG.mode,
        sources: {
            core: () => healthReady.summarizeState(CORE_INIT_STATE),
            issue: () => healthReady.summarizeState(ISSUE_SCHEMA_STATE),
            issue_v1750: () => healthReady.summarizeState(ISSUE_V1750_SCHEMA_STATE),
            issue_lite: () => healthReady.summarizeState(ISSUE_LITE_SCHEMA_STATE),
            quick_log: () => healthReady.summarizeState(QUICK_LOG_SCHEMA_STATE),
            collab_dualcheck: () => collabSchema.getReadiness(),
            correction: () => correctionModule.getReadiness(),
            sys_iteration: () => sysIterModule.getReadiness(),
            periodic: () => periodicFetchModule.getReadiness(),
            legacy_archive: () => legacyArchiveModule.getReadiness(),
            it_ledger: () => itLedgerModule.getReadiness(),
            sysbuild: () => sysbuildModule.getReadiness(),
            incident: () => incidentModule.getReadiness(),
            uploads_guard: () => uploadsReadiness,
        },
    });
    const { migrated, entries, expected } = uploadsReadiness;
    Object.assign(report.body.modules.uploads_guard, { migrated, entries, expected });
    res.set('Cache-Control', 'no-store');
    res.status(report.status).json(report.body);
});

// 获取当前用户信息
app.get('/api/auth/me', authenticateToken, (req, res) => {
    db.get("SELECT id, username, display_name, role, status FROM users WHERE id = ?", [req.user.id], (err, user) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!user) return res.status(404).json({ error: '用户不存在' });
        res.json(user);
    });
});

// ==================== 用户管理 API (管理员) ====================

// 获取所有用户列表
app.get('/api/users', authenticateToken, requireAdmin, (req, res) => {
    db.all("SELECT id, username, display_name, role, status, phone, dingtalk_user_id, remark, created_at FROM users ORDER BY created_at DESC", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// phone 格式校验:11 位纯数字(国内手机号);允许空串/null 表示清空
function validatePhone(phone) {
    if (phone === undefined || phone === null || phone === '') return { ok: true, value: null };
    if (typeof phone !== 'string') return { ok: false, error: 'phone 必须是字符串' };
    const trimmed = phone.trim();
    if (trimmed === '') return { ok: true, value: null };
    if (!/^\d{11}$/.test(trimmed)) return { ok: false, error: '手机号格式不正确(需 11 位纯数字)' };
    return { ok: true, value: trimmed };
}

// 获取所有活跃用户(用于转发选择 / v3 二级转派对接人&开发下拉)
app.get('/api/users/active', authenticateToken, (req, res) => {
    db.all("SELECT id, username, display_name, role, remark FROM users WHERE status = 'active' ORDER BY display_name", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 创建用户
app.post('/api/users', authenticateToken, requireAdmin, async (req, res) => {
    const { username, password, display_name, role, phone, remark } = req.body;

    if (!username || !password) {
        return res.status(400).json({ error: '用户名和密码不能为空' });
    }

    const phoneCheck = validatePhone(phone);
    if (!phoneCheck.ok) return res.status(400).json({ error: phoneCheck.error });

    // remark 校验：可选，最长 100 字，trim
    let remarkValue = '';
    if (remark !== undefined && remark !== null) {
        if (typeof remark !== 'string') return res.status(400).json({ error: 'remark 必须是字符串' });
        remarkValue = remark.trim().substring(0, 100);
    }

    try {
        const hashedPassword = await bcrypt.hash(password, 10);
        const stmt = db.prepare("INSERT INTO users (username, password, display_name, role, phone, remark, created_at) VALUES (?, ?, ?, ?, ?, ?, datetime('now', 'localtime'))");
        stmt.run(username, hashedPassword, display_name || username, role || 'user', phoneCheck.value, remarkValue, function (err) {
            if (err) {
                if (err.message.includes('UNIQUE')) {
                    return res.status(400).json({ error: '用户名已存在' });
                }
                return res.status(500).json({ error: err.message });
            }
            res.json({ id: this.lastID, message: '用户创建成功' });
        });
        stmt.finalize();
    } catch (e) {
        res.status(500).json({ error: '密码加密失败' });
    }
});

// 更新用户
app.put('/api/users/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { display_name, role, status, password, phone, remark } = req.body;

    // 防止禁用自己
    if (req.user.id == id && status === 'disabled') {
        return res.status(400).json({ error: '不能禁用自己的账户' });
    }

    // phone 校验:仅当请求体含 phone 字段时才处理(undefined 表示不动)
    let phoneValue;
    let phoneTouched = false;
    if (phone !== undefined) {
        const phoneCheck = validatePhone(phone);
        if (!phoneCheck.ok) return res.status(400).json({ error: phoneCheck.error });
        phoneValue = phoneCheck.value;
        phoneTouched = true;
    }

    // remark 校验：可选；undefined 表示不动；空串表示清空
    let remarkValue;
    let remarkTouched = false;
    if (remark !== undefined) {
        if (remark === null) {
            remarkValue = '';
        } else if (typeof remark !== 'string') {
            return res.status(400).json({ error: 'remark 必须是字符串' });
        } else {
            remarkValue = remark.trim().substring(0, 100);
        }
        remarkTouched = true;
    }

    // 动态构造 SQL,避免给老调用方加未传字段:phone 改了 → 同时清掉旧的 dingtalk_user_id 缓存
    const fields = ['display_name = ?', 'role = ?', 'status = ?'];
    const params = [display_name, role, status];
    if (phoneTouched) {
        fields.push('phone = ?', 'dingtalk_user_id = NULL');
        params.push(phoneValue);
    }
    if (remarkTouched) {
        fields.push('remark = ?');
        params.push(remarkValue);
    }
    if (password) {
        try {
            const hashedPassword = await bcrypt.hash(password, 10);
            fields.push('password = ?');
            params.push(hashedPassword);
        } catch (e) {
            return res.status(500).json({ error: '密码加密失败' });
        }
    }
    params.push(id);
    const sql = `UPDATE users SET ${fields.join(', ')} WHERE id = ?`;

    db.run(sql, params, function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: '用户不存在' });
        res.json({ message: '用户更新成功' });
    });
});

// 删除用户(实际是禁用)
app.delete('/api/users/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;

    // 防止删除自己
    if (req.user.id == id) {
        return res.status(400).json({ error: '不能删除自己的账户' });
    }

    db.run("UPDATE users SET status = 'disabled' WHERE id = ?", [id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: '用户不存在' });
        res.json({ message: '用户已禁用' });
    });
});
// ==================== 文档中心 API ====================

// ==================== 文档中心 API (Database Driven) ====================

function initDocTable() {
    // 创建文档表（含版本管理字段）
    db.run(`CREATE TABLE IF NOT EXISTS documents (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT,
        filename TEXT UNIQUE,
        category TEXT,
        icon TEXT,
        description TEXT,
        is_visible INTEGER DEFAULT 1,
        version TEXT DEFAULT '1.0',
        version_group TEXT,
        is_latest INTEGER DEFAULT 1,
        is_download INTEGER DEFAULT 0,
        file_type TEXT,
        change_log TEXT,
        created_at DATETIME DEFAULT (datetime('now', 'localtime')),
        updated_at DATETIME DEFAULT (datetime('now', 'localtime'))
    )`, (err) => {
        if (!err) {
            // 添加版本相关字段（如果表已存在但缺少字段）
            db.run("ALTER TABLE documents ADD COLUMN version TEXT DEFAULT '1.0'", () => { });
            db.run("ALTER TABLE documents ADD COLUMN version_group TEXT", () => { });
            db.run("ALTER TABLE documents ADD COLUMN is_latest INTEGER DEFAULT 1", () => { });
            db.run("ALTER TABLE documents ADD COLUMN change_log TEXT", () => { });
            db.run("ALTER TABLE documents ADD COLUMN is_download INTEGER DEFAULT 0", () => { });
            db.run("ALTER TABLE documents ADD COLUMN file_type TEXT", () => { });
            syncDocsFromDisk();
        }
    });
}

// 从文件名中提取版本号和基础名称
// 例如: "开发需求说明书_招投标与合同域_v1.1.md" -> { baseName: "开发需求说明书_招投标与合同域", version: "1.1" }
function extractVersionInfo(filename) {
    const basename = path.basename(filename, '.md');
    // 匹配 _v1.0, _v1.1, _v2.0 等版本格式
    const versionMatch = basename.match(/_v(\d+\.\d+)$/i);
    if (versionMatch) {
        return {
            baseName: basename.replace(/_v\d+\.\d+$/i, ''),
            version: versionMatch[1]
        };
    }
    // 无版本号，默认为 1.0
    return {
        baseName: basename,
        version: '1.0'
    };
}

// 自动扫描磁盘同步文档
function syncDocsFromDisk() {
    const docsRoot = path.join(__dirname, '..', 'docs');

    // 定义目录映射规则（按角色场景分组：开发必读 / 业务参考 / 项目管理 / 资源）
    const categoryMap = {
        // 开发必读
        'standard': { name: '开发规范', icon: '' },
        'decision': { name: '决策记录', icon: '' },
        'guide': { name: '使用指南', icon: '' },
        // 业务参考
        'design': { name: '业务参考', icon: '' },
        'req': { name: '需求文档', icon: '' },
        // 项目管理
        'solution': { name: '建设方案', icon: '' },
        // 辅助资源
        'archive': { name: '归档文档', icon: '' }
    };

    // 递归扫描 helper（支持子目录，子目录文档归入父分类）
    function scanDir(dir, categoryKey, isArchive = false) {
        if (!fs.existsSync(dir)) return [];
        const files = fs.readdirSync(dir);
        let results = [];
        files.forEach(file => {
            const fullPath = path.join(dir, file);
            const stat = fs.statSync(fullPath);

            if (stat.isDirectory()) {
                // 跳过 local、archive、resources 等特殊目录
                if (['local', 'archive', 'resources'].includes(file)) {
                    return;
                }
                // 递归扫描子目录，保持父分类
                results.push(...scanDir(fullPath, categoryKey, isArchive));
            } else if (file.endsWith('.md')) {
                const versionInfo = extractVersionInfo(file);
                results.push({
                    filename: path.relative(path.join(__dirname, '..'), fullPath).replace(/\\/g, '/'),
                    title: versionInfo.baseName.replace(/_/g, ' '),
                    category: categoryKey,
                    categoryName: categoryMap[categoryKey]?.name || categoryKey,
                    version: versionInfo.version,
                    versionGroup: versionInfo.baseName,
                    isArchive: isArchive
                });
            } else if (/\.(xlsx?|docx?|pdf)$/i.test(file)) {
                // 支持资源模板文件（Excel、Word、PDF）
                const baseName = path.basename(file, path.extname(file));
                const ext = path.extname(file).toLowerCase().replace('.', '');
                // 确定文件类型
                let fileType = 'file';
                if (/xlsx?/.test(ext)) fileType = 'excel';
                else if (/docx?/.test(ext)) fileType = 'word';
                else if (ext === 'pdf') fileType = 'pdf';

                results.push({
                    filename: path.relative(path.join(__dirname, '..'), fullPath).replace(/\\/g, '/'),
                    title: baseName.replace(/_/g, ' '),
                    category: categoryKey,
                    categoryName: categoryMap[categoryKey]?.name || categoryKey,
                    version: null,
                    versionGroup: baseName,
                    isArchive: isArchive,
                    isDownload: true,
                    fileType: fileType
                });
            }
        });
        return results;
    }

    let allDocs = [];

    // 扫描所有分类目录
    const categories = ['req', 'standard', 'design', 'decision', 'solution', 'guide'];
    categories.forEach(cat => {
        allDocs.push(...scanDir(path.join(docsRoot, cat), cat));
    });

    // 扫描归档目录
    allDocs.push(...scanDir(path.join(docsRoot, 'archive'), 'archive', true));
    // 扫描归档子目录
    const archiveSubDirs = ['req', 'standard', 'design', 'solution'];
    archiveSubDirs.forEach(subDir => {
        allDocs.push(...scanDir(path.join(docsRoot, 'archive', subDir), 'archive', true));
    });

    // 按版本组分组，确定每组的最新版本
    const versionGroups = {};
    allDocs.forEach(doc => {
        if (!versionGroups[doc.versionGroup]) {
            versionGroups[doc.versionGroup] = [];
        }
        versionGroups[doc.versionGroup].push(doc);
    });

    // 为每个版本组设置 is_latest
    Object.keys(versionGroups).forEach(group => {
        const docs = versionGroups[group];
        // 按版本号排序（降序）
        docs.sort((a, b) => {
            const vA = parseFloat(a.version) || 0;
            const vB = parseFloat(b.version) || 0;
            return vB - vA;
        });
        // 最高版本设为 is_latest = 1
        docs.forEach((doc, idx) => {
            doc.isLatest = idx === 0 ? 1 : 0;
        });
    });

    db.serialize(() => {
        const stmt = db.prepare(`
            INSERT INTO documents (title, filename, category, icon, description, is_visible, version, version_group, is_latest, is_download, file_type)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            ON CONFLICT(filename) DO UPDATE SET
            updated_at = datetime('now', 'localtime'),
            category = excluded.category,
            is_visible = excluded.is_visible,
            version = excluded.version,
            version_group = excluded.version_group,
            is_latest = excluded.is_latest,
            is_download = excluded.is_download,
            file_type = excluded.file_type
        `);

        const HIDDEN_FILES = [
            '关于平台.md',                                              // 仅通过顶部链接访问
            '项目架构说明.md',                                           // 平台内部技术文档
            '市场端看板指标分类分析_20260210.md',                         // 一次性分析，已录入平台
            '原子指标与智慧数据指标映射关系_20260209.md',                  // 映射已完成，已录入平台
        ];

        const scannedFilenames = allDocs.map(d => d.filename);

        // 1. Insert/Update scanned files
        allDocs.forEach(doc => {
            const catInfo = categoryMap[doc.category] || { name: '其他文档', icon: '' };
            const simpleName = path.basename(doc.filename);
            // 归档文档不在主列表显示，但仍记录在数据库中
            let isVisible = doc.isArchive ? 0 : 1;
            if (HIDDEN_FILES.includes(simpleName)) isVisible = 0;
            const isDownload = doc.isDownload ? 1 : 0;
            const fileType = doc.fileType || 'markdown';
            stmt.run(doc.title, doc.filename, catInfo.name, catInfo.icon, doc.title, isVisible, doc.version, doc.versionGroup, doc.isLatest, isDownload, fileType);
        });

        // 2. Remove missing files (Hard Delete) - 删除数据库中不存在于磁盘的文件记录
        db.all("SELECT filename FROM documents", [], (err, rows) => {
            if (err) return;
            const dbFiles = rows.map(r => r.filename);
            const toDelete = dbFiles.filter(f => !scannedFilenames.includes(f));

            if (toDelete.length > 0) {
                const delStmt = db.prepare("DELETE FROM documents WHERE filename = ?");
                toDelete.forEach(f => {
                    logger.info(`[Doc Sync] Removing stale record: ${f}`);
                    delStmt.run(f);
                });
                delStmt.finalize();
            }
        });

        stmt.finalize(() => {
            logger.info(`[Doc Sync] Synced ${allDocs.length} documents (including archives).`);
        });
    });
}

// 初始化文档表
initDocTable();

// 获取文档列表 (按分类分组，仅返回可见且最新的文档)
app.get('/api/docs', (req, res) => {
    const { include_archive } = req.query;

    let sql = "SELECT * FROM documents WHERE is_visible = 1";
    if (!include_archive) {
        sql += " AND is_latest = 1";
    }
    sql += " ORDER BY category, title";

    db.all(sql, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 获取文档版本列表
app.get('/api/docs/:filename/versions', (req, res) => {
    const filename = decodeURIComponent(req.params.filename);

    // 先获取当前文档的版本组
    db.get("SELECT version_group FROM documents WHERE filename = ?", [filename], (err, doc) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!doc || !doc.version_group) {
            return res.json([]); // 无版本信息
        }

        // 获取同一版本组的所有文档
        db.all(
            "SELECT id, title, filename, version, is_latest, change_log, updated_at FROM documents WHERE version_group = ? ORDER BY version DESC",
            [doc.version_group],
            (err, rows) => {
                if (err) return res.status(500).json({ error: err.message });
                res.json(rows);
            }
        );
    });
});

// 读取指定文档内容 (支持读取归档文档)
app.get('/api/docs/:filename', (req, res) => {
    // filename 可能是 "docs/req/xxx.md" (URL encoded)
    const filename = decodeURIComponent(req.params.filename);

    // 允许读取归档文档（不检查 is_visible）
    db.get("SELECT * FROM documents WHERE filename = ?", [filename], (err, doc) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!doc) return res.status(404).json({ error: '文档未注册' });

        // 构建绝对路径
        const filePath = path.join(__dirname, '..', doc.filename);

        if (!fs.existsSync(filePath)) {
            return res.status(404).json({ error: '物理文件不存在' });
        }

        fs.readFile(filePath, 'utf8', (err, data) => {
            if (err) {
                console.error('读取文件失败:', err);
                return res.status(500).json({ error: '读取文件失败' });
            }
            res.json({
                content: data,
                filename: doc.filename,
                name: doc.title,
                size: data.length,
                version: doc.version,
                version_group: doc.version_group,
                is_latest: doc.is_latest
            });
        });
    });
});

// 发布新版本（归档旧版本）
app.post('/api/docs/publish', authenticateToken, requirePublisherOrAdmin, async (req, res) => {
    // [#106 S1b · S0 A2] 本接口会把文档改名移入 <仓库>/docs/archive（写所在检出的 docs/）：隔离实例一律拒绝，在任何文件操作之前返回；读接口不受影响。
    if (INSTANCE_CONFIG.mode === 'isolated') {
        return res.status(409).json({ error: '隔离实例的文档目录只读，不能发布 / 归档文档', code: 'ISOLATED_DOCS_READONLY' });
    }
    const { old_filename, new_filename, change_log } = req.body;

    if (!old_filename || !new_filename) {
        return res.status(400).json({ error: '缺少必要参数' });
    }

    const projectRoot = path.join(__dirname, '..');
    const oldFilePath = path.join(projectRoot, old_filename);
    const newFilePath = path.join(projectRoot, new_filename);

    // 检查新文件是否存在
    if (!fs.existsSync(newFilePath)) {
        return res.status(404).json({ error: '新版本文件不存在' });
    }

    // 检查旧文件是否存在
    if (!fs.existsSync(oldFilePath)) {
        return res.status(404).json({ error: '旧版本文件不存在' });
    }

    try {
        // 1. 确定归档目录
        const oldRelDir = path.dirname(old_filename); // e.g. "docs/req"
        const archiveDir = path.join(projectRoot, 'docs', 'archive', oldRelDir.replace('docs/', ''));

        // 2. 创建归档目录
        if (!fs.existsSync(archiveDir)) {
            fs.mkdirSync(archiveDir, { recursive: true });
        }

        // 3. 提取版本信息，重命名旧文件
        const oldBasename = path.basename(old_filename);
        const versionInfo = extractVersionInfo(oldBasename);
        const archivedFilename = `${versionInfo.baseName}_v${versionInfo.version}.md`;
        const archivePath = path.join(archiveDir, archivedFilename);

        // 4. 移动旧文件到归档目录
        fs.renameSync(oldFilePath, archivePath);
        logger.info(`[Doc Publish] Archived: ${old_filename} -> ${path.relative(projectRoot, archivePath)}`);

        // 5. 更新数据库 - 旧版本
        const archivedRelPath = path.relative(projectRoot, archivePath).replace(/\\/g, '/');
        await dbRunAsync(
            "UPDATE documents SET is_visible = 0, is_latest = 0, filename = ? WHERE filename = ?",
            [archivedRelPath, old_filename]
        );

        // 6. 更新数据库 - 新版本 (如果已经存在记录则更新，否则插入)
        const newVersionInfo = extractVersionInfo(new_filename);
        await dbRunAsync(`
            INSERT INTO documents (title, filename, category, icon, description, is_visible, version, version_group, is_latest, change_log)
            VALUES (?, ?, '📝 业务需求与规格', '📑', ?, 1, ?, ?, 1, ?)
            ON CONFLICT(filename) DO UPDATE SET
            is_visible = 1,
            is_latest = 1,
            version = excluded.version,
            version_group = excluded.version_group,
            change_log = excluded.change_log,
            updated_at = datetime('now', 'localtime')
        `, [
            newVersionInfo.baseName.replace(/_/g, ' '),
            new_filename,
            newVersionInfo.baseName.replace(/_/g, ' '),
            newVersionInfo.version,
            newVersionInfo.baseName,
            change_log || null
        ]);

        // 7. 重新同步文档
        syncDocsFromDisk();

        res.json({
            message: '文档发布成功',
            archived: archivedRelPath,
            published: new_filename
        });

    } catch (err) {
        logger.error('[Doc Publish] Error:', err);
        res.status(500).json({ error: '发布失败: ' + err.message });
    }
});

// ==================== 指标管理 API ====================

// 获取指标列表（支持筛选）
app.get('/api/metrics', (req, res) => {
    const { domain_id, metric_type, tag_id, status, keyword, category } = req.query;

    let sql = `
        SELECT m.*,
               d.name as domain_name,
               u.display_name as owner_name,
               GROUP_CONCAT(DISTINCT mt.tag_name) as tags,
               GROUP_CONCAT(DISTINCT mt.id || ':' || mt.tag_name || ':' || mt.color) as tag_details
        FROM metrics m
        LEFT JOIN sys_domains d ON m.domain_id = d.id
        LEFT JOIN users u ON m.owner_id = u.id
        LEFT JOIN metrics_tag_rel mtr ON m.id = mtr.metric_id
        LEFT JOIN metrics_tags mt ON mtr.tag_id = mt.id
        WHERE 1=1
    `;
    const params = [];

    if (domain_id) {
        sql += ` AND m.domain_id = ?`;
        params.push(domain_id);
    }
    if (metric_type) {
        sql += ` AND m.metric_type = ?`;
        params.push(metric_type);
    }
    if (status) {
        sql += ` AND m.status = ?`;
        params.push(status);
    }
    if (keyword) {
        sql += ` AND (m.metric_code LIKE ? OR m.metric_name LIKE ? OR m.biz_def LIKE ?)`;
        const kw = `%${keyword}%`;
        params.push(kw, kw, kw);
    }
    if (category) {
        sql += ` AND COALESCE(m.metric_category, 'basic') = ?`;
        params.push(category);
    }

    sql += ` GROUP BY m.id ORDER BY m.sort_order ASC, m.id ASC`;

    // 如果有 tag_id 筛选，需要后处理
    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });

        // 处理标签筛选
        if (tag_id) {
            rows = rows.filter(row => {
                if (!row.tag_details) return false;
                const tagIds = row.tag_details.split(',').map(t => t.split(':')[0]);
                return tagIds.includes(tag_id);
            });
        }

        // 解析 tag_details 为结构化数据
        rows.forEach(row => {
            if (row.tag_details) {
                row.tagList = row.tag_details.split(',').map(t => {
                    const [id, name, color] = t.split(':');
                    return { id: parseInt(id), name, color };
                });
            } else {
                row.tagList = [];
            }
            delete row.tag_details;
        });

        res.json(rows);
    });
});

// 获取所有标签 (必须在 /api/metrics/:id 之前定义)
app.get('/api/metrics/tags/list', (req, res) => {
    db.all('SELECT * FROM metrics_tags ORDER BY id', [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 获取单个指标详情
app.get('/api/metrics/:id', (req, res) => {
    const { id } = req.params;

    const sql = `
        SELECT m.*,
               d.name as domain_name,
               u.display_name as owner_name,
               GROUP_CONCAT(DISTINCT mt.id || ':' || mt.tag_name || ':' || mt.color) as tag_details
        FROM metrics m
        LEFT JOIN sys_domains d ON m.domain_id = d.id
        LEFT JOIN users u ON m.owner_id = u.id
        LEFT JOIN metrics_tag_rel mtr ON m.id = mtr.metric_id
        LEFT JOIN metrics_tags mt ON mtr.tag_id = mt.id
        WHERE m.id = ?
        GROUP BY m.id
    `;

    db.get(sql, [id], (err, row) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!row) return res.status(404).json({ error: '指标不存在' });

        // 解析标签
        if (row.tag_details) {
            row.tagList = row.tag_details.split(',').map(t => {
                const [id, name, color] = t.split(':');
                return { id: parseInt(id), name, color };
            });
        } else {
            row.tagList = [];
        }
        delete row.tag_details;

        res.json(row);
    });
});

// 新增指标
app.post('/api/metrics', authenticateToken, requirePublisherOrAdmin, (req, res) => {
    const { metric_code, metric_name, biz_def, tech_def, dax_def, domain_id, metric_type, data_type, unit, source_table, tag_ids, formula, parent_metric_id, dependency_ids, sort_order, metric_category, assess_dept, assess_note } = req.body;
    const owner_id = req.user.id;

    if (!metric_code || !metric_name) {
        return res.status(400).json({ error: '指标编码和名称为必填项' });
    }

    db.run(`
        INSERT INTO metrics (metric_code, metric_name, biz_def, tech_def, dax_def, domain_id, metric_type, formula, parent_metric_id, data_type, unit, owner_id, source_table, sort_order, metric_category, assess_dept, assess_note)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [metric_code, metric_name, biz_def, tech_def, dax_def || null, domain_id || null, metric_type || 'atomic', formula || null, parent_metric_id || null, data_type, unit, owner_id, source_table || null, sort_order || 0, metric_category || 'basic', assess_dept || null, assess_note || null],
    function(err) {
        if (err) {
            if (err.message.includes('UNIQUE constraint failed')) {
                return res.status(400).json({ error: '指标编码已存在' });
            }
            return res.status(500).json({ error: err.message });
        }

        const metricId = this.lastID;

        // 关联标签
        if (tag_ids && tag_ids.length > 0) {
            const tagStmt = db.prepare(`INSERT OR IGNORE INTO metrics_tag_rel (metric_id, tag_id) VALUES (?, ?)`);
            tag_ids.forEach(tagId => tagStmt.run(metricId, tagId));
            tagStmt.finalize();
        }

        // 关联依赖指标（复合指标的公式依赖）
        if (dependency_ids && dependency_ids.length > 0) {
            const depStmt = db.prepare(`INSERT OR IGNORE INTO metrics_dependencies (metric_id, depends_on_metric_id, dependency_type) VALUES (?, ?, ?)`);
            dependency_ids.forEach(depId => depStmt.run(metricId, depId, 'formula'));
            depStmt.finalize();
        }

        // 派生指标自动记录与父指标的依赖
        if (parent_metric_id) {
            db.run(`INSERT OR IGNORE INTO metrics_dependencies (metric_id, depends_on_metric_id, dependency_type) VALUES (?, ?, 'derive')`,
                [metricId, parent_metric_id]);
        }

        res.json({ id: metricId, message: '指标创建成功' });
    });
});

// 更新指标（自动归档历史版本）
app.put('/api/metrics/:id', authenticateToken, requirePublisherOrAdmin, (req, res) => {
    const { id } = req.params;
    const { metric_code, metric_name, biz_def, tech_def, dax_def, domain_id, metric_type, data_type, unit, status, source_table, tag_ids, change_reason, formula, parent_metric_id, dependency_ids, sort_order, metric_category, assess_dept, assess_note } = req.body;
    const updated_by = req.user.id;

    // 先获取当前版本信息
    db.get('SELECT * FROM metrics WHERE id = ?', [id], (err, oldMetric) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!oldMetric) return res.status(404).json({ error: '指标不存在' });

        // 归档到历史表
        db.run(`
            INSERT INTO metrics_history (metric_id, version, metric_code, metric_name, biz_def, tech_def, change_reason, updated_by)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `, [id, oldMetric.version, oldMetric.metric_code, oldMetric.metric_name, oldMetric.biz_def, oldMetric.tech_def, change_reason || '内容更新', updated_by]);

        // 更新主表，版本号 +1
        const newVersion = oldMetric.version + 1;
        db.run(`
            UPDATE metrics SET
                metric_code = ?, metric_name = ?, biz_def = ?, tech_def = ?, dax_def = ?,
                domain_id = ?, metric_type = ?, formula = ?, parent_metric_id = ?,
                data_type = ?, unit = ?,
                status = ?, source_table = ?, sort_order = ?, metric_category = ?, assess_dept = ?, assess_note = ?, version = ?,
                updated_at = datetime('now', 'localtime')
            WHERE id = ?
        `, [
            metric_code || oldMetric.metric_code,
            metric_name || oldMetric.metric_name,
            biz_def !== undefined ? biz_def : oldMetric.biz_def,
            tech_def !== undefined ? tech_def : oldMetric.tech_def,
            dax_def !== undefined ? dax_def : oldMetric.dax_def,
            domain_id !== undefined ? domain_id : oldMetric.domain_id,
            metric_type || oldMetric.metric_type,
            formula !== undefined ? formula : oldMetric.formula,
            parent_metric_id !== undefined ? parent_metric_id : oldMetric.parent_metric_id,
            data_type !== undefined ? data_type : oldMetric.data_type,
            unit !== undefined ? unit : oldMetric.unit,
            status || oldMetric.status,
            source_table !== undefined ? source_table : oldMetric.source_table,
            sort_order !== undefined ? sort_order : oldMetric.sort_order,
            metric_category !== undefined ? metric_category : (oldMetric.metric_category || 'basic'),
            assess_dept !== undefined ? assess_dept : oldMetric.assess_dept,
            assess_note !== undefined ? assess_note : oldMetric.assess_note,
            newVersion,
            id
        ], function(err) {
            if (err) return res.status(500).json({ error: err.message });

            // 更新标签关联
            if (tag_ids !== undefined) {
                // 删除旧关联
                db.run('DELETE FROM metrics_tag_rel WHERE metric_id = ?', [id], () => {
                    // 插入新关联
                    if (tag_ids && tag_ids.length > 0) {
                        const tagStmt = db.prepare(`INSERT OR IGNORE INTO metrics_tag_rel (metric_id, tag_id) VALUES (?, ?)`);
                        tag_ids.forEach(tagId => tagStmt.run(id, tagId));
                        tagStmt.finalize();
                    }
                });
            }

            // 更新依赖关系
            if (dependency_ids !== undefined) {
                db.run('DELETE FROM metrics_dependencies WHERE metric_id = ?', [id], () => {
                    if (dependency_ids && dependency_ids.length > 0) {
                        const depStmt = db.prepare(`INSERT OR IGNORE INTO metrics_dependencies (metric_id, depends_on_metric_id, dependency_type) VALUES (?, ?, 'formula')`);
                        dependency_ids.forEach(depId => depStmt.run(id, depId));
                        depStmt.finalize();
                    }
                    // 派生指标自动记录与父指标的依赖
                    const pid = parent_metric_id !== undefined ? parent_metric_id : oldMetric.parent_metric_id;
                    if (pid) {
                        db.run(`INSERT OR IGNORE INTO metrics_dependencies (metric_id, depends_on_metric_id, dependency_type) VALUES (?, ?, 'derive')`,
                            [id, pid]);
                    }
                });
            }

            res.json({ message: '指标更新成功', version: newVersion });
        });
    });
});

// 查询指标的依赖关系（当前指标依赖哪些指标）
app.get('/api/metrics/:id/dependencies', (req, res) => {
    const { id } = req.params;
    db.all(`
        SELECT md.dependency_type, m.id, m.metric_code, m.metric_name, m.metric_type
        FROM metrics_dependencies md
        JOIN metrics m ON md.depends_on_metric_id = m.id
        WHERE md.metric_id = ?
    `, [id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// 查询指标的影响范围（哪些指标依赖当前指标）
app.get('/api/metrics/:id/dependents', (req, res) => {
    const { id } = req.params;
    db.all(`
        SELECT md.dependency_type, m.id, m.metric_code, m.metric_name, m.metric_type
        FROM metrics_dependencies md
        JOIN metrics m ON md.metric_id = m.id
        WHERE md.depends_on_metric_id = ?
    `, [id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// 删除指标（仅管理员）
app.delete('/api/metrics/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;

    db.run('DELETE FROM metrics WHERE id = ?', [id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: '指标不存在' });

        // 关联表会因 ON DELETE CASCADE 自动删除
        res.json({ message: '指标删除成功' });
    });
});

// 获取指标版本历史
app.get('/api/metrics/:id/history', (req, res) => {
    const { id } = req.params;

    db.all(`
        SELECT mh.*, u.display_name as updated_by_name
        FROM metrics_history mh
        LEFT JOIN users u ON mh.updated_by = u.id
        WHERE mh.metric_id = ?
        ORDER BY mh.version DESC
    `, [id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 新增标签（管理员）
app.post('/api/metrics/tags', authenticateToken, requireAdmin, (req, res) => {
    const { tag_name, color } = req.body;

    if (!tag_name) {
        return res.status(400).json({ error: '标签名称为必填项' });
    }

    db.run(`INSERT INTO metrics_tags (tag_name, color) VALUES (?, ?)`,
        [tag_name, color || '#d97706'],
        function(err) {
            if (err) {
                if (err.message.includes('UNIQUE constraint failed')) {
                    return res.status(400).json({ error: '标签名称已存在' });
                }
                return res.status(500).json({ error: err.message });
            }
            res.json({ id: this.lastID, message: '标签创建成功' });
        }
    );
});

// 删除标签（管理员）
app.delete('/api/metrics/tags/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;

    db.run('DELETE FROM metrics_tags WHERE id = ?', [id], function(err) {
        if (err) return res.status(500).json({ error: err.message });
        if (this.changes === 0) return res.status(404).json({ error: '标签不存在' });
        res.json({ message: '标签删除成功' });
    });
});
// ==================== 模型管理 API ====================

// 1. 获取模型列表 (需要登录)
app.get('/api/models', authenticateToken, (req, res) => {
    const listStartedAt = Date.now();   // #77 C2b-3：列表总耗时（含关系计数）超过 300ms 记日志
    // 允许通过 query 参数过滤, 也可以不传参数获取全部
    const { layer, owner, keyword } = req.query;
    let sql = `
        SELECT dm.* FROM data_models dm
        WHERE (dm.is_deleted = 0 OR dm.is_deleted IS NULL)
    `;
    let params = [];

    if (layer) {
        sql += " AND dm.layer = ?";
        params.push(layer);
    }
    if (owner) {
        sql += " AND (dm.tech_owner LIKE ? OR dm.biz_owner LIKE ?)";
        params.push(`%${owner}%`, `%${owner}%`);
    }
    if (keyword) {
        // 搜索表名、描述、源表名及源系统。源表和源系统为空的行仍按前两项匹配。
        sql += " AND (dm.table_name LIKE ? OR dm.table_comment LIKE ? OR dm.source_table LIKE ? OR dm.source_system LIKE ?)";
        params.push(`%${keyword}%`, `%${keyword}%`, `%${keyword}%`, `%${keyword}%`);
    }

    sql += " ORDER BY dm.table_name"; // 默认按表名排序, 方便下拉选择

    db.all(sql, params, async (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        // #77 C1a：每行追加 acceptance { state, at, rows, stages, prevResult }（一次批量取该批模型的验收记录 + 内存计算，不 N+1；
        //   不带 opts.task，只看版本，与抽屉口径一致；stages / prevResult 键恒在（无则 null）仅供展示，不得推导 state；impl_obj_names 见下）
        try {
            const recordMap = await fetchRecordsByModelIds(db, rows.map(r => r.id));
            for (const r of rows) {
                const ev = evaluateAcceptance(r, recordMap.get(Number(r.id)) || []);
                r.acceptance = { state: ev.state, at: ev.at, rows: ev.rows };
                r.acceptance.stages = ev.stages ? { structure: ev.stages.structure, data: ev.stages.data } : null;
                r.acceptance.prevResult = ev.state === 'stale' ? (ev.prevResult ?? null) : null;
            }
        } catch (accErr) {
            // 验收摘要只是附加信息：失败不拖垮列表，该批 acceptance 置 null，前端按「未知」处理
            logger.error('Failed to attach acceptance summary to model list:', accErr);
            for (const r of rows) r.acceptance = null;
        }
        // #77 C4-api：每行追加 impl_obj_names（已登记实现对象显示名）。独立字段、不进 rel（verify-model-relations 锁 rel 键集合）；
        //   一次聚合 + 内存分组，不 N+1；附加信息，失败不拖垮列表，该批置 null。放在关系计数块之前，让 attachRelCounts 的 300ms 慢日志仍覆盖整个处理器
        try {
            const nameMap = await implObjectsModule.listObjectNamesByModel();
            for (const r of rows) r.impl_obj_names = nameMap.get(Number(r.id)) || [];
        } catch (nameErr) {
            logger.error('Failed to attach implementation object names to model list:', nameErr);
            for (const r of rows) r.impl_obj_names = null;
        }
        // #77 C2b-3：每行追加 rel { obj, up, down }（方案 §4.5；下游计数与 /downstream、/relations 同源，在内存里对全量 dim_config 匹配一次）。
        //   与 acceptance 同样是附加信息：失败不拖垮列表，该批 rel 置 null
        try {
            await modelRelationsModule.attachRelCounts(rows, { startedAt: listStartedAt });
        } catch (relErr) {
            logger.error('Failed to attach relation counts to model list:', relErr);
            for (const r of rows) r.rel = null;
        }
        res.json(rows);
    });
});


// 2. 注册新模型
app.post('/api/models', authenticateToken, requireNonViewer, async (req, res) => {
    const { layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, source_system, source_table, dim_config, config_mode, design_notes, impl_note } = req.body;

    if (!table_name || !layer) {
        return res.status(400).json({ error: "表名(table_name)和分层(layer)必填" });
    }

    // H0：表名标识符校验（注册入口）
    if (!validateModelTableName(table_name)) {
        return res.status(400).json({ error: "表名不合法：仅允许字母开头、字母/数字/下划线组成" });
    }
    // H0：source_table 校验（防验收引擎动态 SQL 注入；可含 schema.table）；没带 / null / 空串 = 没有源表名，其它非文本一律拒绝（判断在 model-names.js 的 sourceTableProblem，批量注册共用）
    const srcProblem = sourceTableProblem(source_table);
    if (srcProblem) return res.status(400).json({ error: srcProblem === 'type' ? "源表名必须是文本" : "源表名不合法：仅允许字母/数字/下划线（可含单层 schema.）" });
    // #241：源系统 / 表描述不许含换行与控制字符（判定集合见 routes/model-center/free-text.js）
    const textErr = freeTextError({ source_system, table_comment });
    if (textErr) return res.status(400).json({ error: textErr });
    // H0（审 M1/三审）：注册入口 dim_config 类型守卫 + changeTableName 校验（防字符串化 dim_config / enabled 类型 / 双写绕过）
    if (dim_config !== undefined) {
        const shapeCheck = validateDimConfigShape(dim_config);
        if (!shapeCheck.ok) return res.status(400).json({ error: shapeCheck.msg });
        const ctCheck = validateChangeTableName(dim_config);
        if (!ctCheck.ok) return res.status(400).json({ error: ctCheck.msg });
    }

    // 记录创建者ID，用于后续权限控制（开发者只能编辑自己注册的模型）
    const createdById = req.user.id;
    const userName = req.user.display_name || req.user.username;

    // DIM 配置序列化为 JSON 字符串
    const dimConfigJson = dim_config ? JSON.stringify(dim_config) : null;
    const category = req.body.category || 'general'; // 默认为一般资产
    const finalConfigMode = config_mode || 'standard';

    // #121 C1b1：注册入共用写锁（逻辑在 routes/model-center/register.js）。锁内 BEGIN 之前预检（不区分大小写读同名行）：
    //   EXISTS → 400「该表名已存在」；被主表保留的已删伴生行 → 409 NAME_HELD_BY_COMPANION；大小写重名 → 409 MC_NAME_AMBIGUOUS（均零写入）；
    //   无同名行 / 同名行已删除且不被保留 → 事务内（INSERT / 条件 DELETE + 清旧行关系 + INSERT）写入并写 CREATE 日志。res.json 在锁返回之后发。
    try {
        const out = await registerModule.registerModel({
            fields: {
                layer, domain, table_name, table_comment, tech_owner, biz_owner, update_cycle, source_system, source_table,
                model_type: req.body.model_type, category, created_by_id: createdById, dim_config_json: dimConfigJson, config_mode: finalConfigMode,
                design_notes, impl_note, dim_config,
                change_type: ['DIM', 'DWD'].includes(String(layer).toUpperCase()) ? 'dim_config' : 'basic_info',
                operator_name: userName
            }
        });
        sendLockReply(res, out, 'register', logger);
    } catch (err) {
        if (respondApiError(res, err)) return;
        if (err && err.message && err.message.includes('UNIQUE')) {
            // 锁全覆盖后不可达（预检已按不区分大小写查过同名行），保留作兜底
            return res.status(400).json({ error: "该表名已存在" });
        }
        logger.error(`注册模型失败: ${err && err.message}`);
        res.status(500).json({ error: err && err.message });
    }
});
// 3. 删除模型 (软删除，权限交生命周期服务预检)
app.delete('/api/models/:id', authenticateToken, requireNonViewer, async (req, res) => {
    const { id } = req.params;
    const { reason } = req.body || {}; // 删除原因（可选）
    const userName = req.user.display_name || req.user.username;

    // #121 C1b2：删除入共用写锁（逻辑在 routes/model-center/lifecycle.js）。锁内 BEGIN 之前预检（只读）：模型不存在 → 404；权限 → 403；
    //   事务内（单事务）：首条条件软删主表（绑定预检快照，落空 → 409 MC_DELETE_CONFLICT）→ 级联软删活跃伴生行 → 清主表与伴生行的实现对象关系（行数核对）→ DELETE 日志。res.json 在锁返回之后发。
    try {
        const out = await lifecycleModule.deleteModel({ id, reason, user: req.user, userName });
        sendLockReply(res, out, 'model-delete', logger);
    } catch (err) {
        if (respondApiError(res, err)) return;
        logger.error('Delete model error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 3.1 恢复已软删除模型（仅管理员，保留原模型 ID，并在同一事务写入恢复审计）
app.post('/api/models/:id/restore', authenticateToken, requireAdmin, async (req, res) => {
    const idText = String(req.params.id || '');
    if (!/^\d+$/.test(idText) || Number(idText) <= 0) {
        return res.status(400).json({ error: '模型 ID 不合法', code: 'INVALID_MODEL_ID' });
    }

    const modelId = Number(idText);
    if (!Number.isSafeInteger(modelId)) {
        return res.status(400).json({ error: '模型 ID 不合法', code: 'INVALID_MODEL_ID' });
    }
    const operatorName = req.user.display_name || req.user.username;

    // #121 C1b2：恢复入共用写锁（逻辑在 routes/model-center/lifecycle.js），不再自开事务、不再在锁外先清关系。锁内 BEGIN 之前预检（只读）：不存在 404 / 已恢复 200 already_restored（零写入）/
    //   目标是伴生表 409 COMPANION_MANAGED_BY_PARENT / 同名活跃 409 MODEL_NAME_CONFLICT / 预期伴生行按方案 §3.1.1「主表 P 恢复」五行判定。
    //   事务内（单事务）：首条条件恢复主表（恒增版）→ 清主表残留关系 → 同事务恢复被保留的伴生行 / 新建伴生行 + 主表簿记回写 → RESTORE 日志。响应原形状，可追加 companion。
    try {
        const out = await lifecycleModule.restoreModel({ modelId, user: req.user, userName: operatorName });
        sendLockReply(res, out, 'model-restore', logger);
    } catch (err) {
        if (respondApiError(res, err)) return;
        logger.error(`恢复模型失败 id=${modelId}: ${err.message}`);
        res.status(500).json({ error: '恢复模型失败', code: 'MODEL_RESTORE_FAILED' });
    }
});

// 4. 更新模型 (需要登录，权限校验：管理员/发布者可编辑所有，开发者仅能编辑自己注册的)

// #77 C2a 修复（codex 24 H1）：表注释拆分迁移专用的「原子条件写」接口（仅 admin）。
//   只改 table_comment / impl_note 两列（B 类：不递增 config_rev），条件（旧值 / 未删除 / 可选伴生归属）与写入合成同一条 UPDATE，
//   不满足 → 409 precondition_failed 并带当前值，零写入。迁移脚本的 apply / revert 一律走这里，不再走通用 PUT。
app.put('/api/models/:id/comment-split', authenticateToken, requireAdmin, async (req, res) => {
    const modelId = Number(req.params.id);
    const userId = req.user.id;
    const userName = req.user.display_name || req.user.username;
    const body = req.body || {};
    const isObj = v => v !== null && typeof v === 'object' && !Array.isArray(v);
    const strOrNull = v => v === null || typeof v === 'string';
    const { expected, set } = body;
    if (!Number.isInteger(modelId) || modelId <= 0) return res.status(400).json({ error: '模型 id 不合法' });
    if (!isObj(expected) || !isObj(set)
        || !('table_comment' in expected) || !('impl_note' in expected) || !('table_comment' in set) || !('impl_note' in set)
        || !strOrNull(expected.table_comment) || !strOrNull(expected.impl_note)
        || typeof set.table_comment !== 'string' || set.table_comment.trim() === '' || !strOrNull(set.impl_note)) {
        return res.status(400).json({ error: '请求体须为 { expected: { table_comment, impl_note }, set: { table_comment, impl_note } }（set.table_comment 非空字符串，其余为字符串或 null）' });
    }
    const hasCompanionCond = body.companion_of !== undefined;
    if (hasCompanionCond && !(Number.isInteger(body.companion_of) && body.companion_of > 0)) {
        return res.status(400).json({ error: 'companion_of 须为正整数' });
    }
    // S3：可选 parent_only: true（父行条件：companion_of 必须仍为 NULL），与 companion_of 互斥
    if (body.parent_only !== undefined && typeof body.parent_only !== 'boolean') return res.status(400).json({ error: 'parent_only 须为布尔值' });
    const parentOnly = body.parent_only === true;
    if (parentOnly && hasCompanionCond) return res.status(400).json({ error: 'parent_only 与 companion_of 不能同时给出' });
    // X1（codex 24-R2）：可选 expected_config_rev（整数）：给了则条件写追加 config_rev = ?，不匹配 409；缺省时行为不变
    if (body.expected_config_rev !== undefined && !Number.isInteger(body.expected_config_rev)) return res.status(400).json({ error: 'expected_config_rev 须为整数' });
    const hasRevCond = body.expected_config_rev !== undefined;
    const setImplNote = set.impl_note === '' ? null : set.impl_note;
    // X7（codex 24-R2）：noChange 判定与 SQL 条件写同一规范化比较（undefined 视同 NULL，其余严格相等 = SQL 的 IS）
    const sameCol = (a, b) => (a === undefined ? null : a) === (b === undefined ? null : b);
    try {
        // #121 C1a2：入共用写锁（txn = true）。precheck = 锁内最新行的存在性 / 删除 / 归属 / 旧值校验与空操作判定（无事可做直接 skipTxn，不开事务）；
        //   事务体首条 = 下面的条件 UPDATE（await），条件落空（changes === 0）时事务内尚无写入，COMMIT 后返回 409；成功才 await 写变更日志（失败整体回滚）。res.json 在锁返回之后发。
        const out = await mcLock('comment-split', true, async (pre) => {
            // 单条 UPDATE（NULL 安全比较用 IS）；归属条件并入同一语句：未带 companion_of 时两个参数均为 NULL，条件恒真；带了则 companion_of 必须仍等于它；parent_only 为真时 companion_of 必须仍为 NULL
            const sql = "UPDATE data_models SET table_comment = ?, impl_note = ?, updated_at = datetime('now','localtime') WHERE id = ? AND (is_deleted = 0 OR is_deleted IS NULL) AND table_comment IS ? AND impl_note IS ? AND (? IS NULL OR companion_of = ?) AND (? = 0 OR companion_of IS NULL) AND (? IS NULL OR config_rev = ?)";
            const companionCond = hasCompanionCond ? body.companion_of : null;
            const revCond = hasRevCond ? body.expected_config_rev : null;
            const params = [set.table_comment, setImplNote, modelId, expected.table_comment, expected.impl_note, companionCond, companionCond, parentOnly ? 1 : 0, revCond, revCond];
            const upd = await dbRunAsync(sql, params);
            if (upd.changes === 0) {
                // 事务内尚无任何写入：按现状重读当前值回 409（重读失败 current 为 null）
                let cur = null;
                try {
                    cur = await dbGetAsync('SELECT table_comment, impl_note, companion_of, is_deleted, config_rev FROM data_models WHERE id = ?', [modelId]);
                } catch (e2) {
                    cur = null;
                }
                return lockReply(409, { error: 'precondition_failed', current: cur || null });
            }
            let preDim = null;
            if (pre.dim_config) { try { preDim = JSON.parse(pre.dim_config); } catch (_) { preDim = null; } }
            const beforeValue = { ...pre, dim_config: preDim, table_comment: expected.table_comment, impl_note: expected.impl_note };
            const afterValue = { ...beforeValue, table_comment: set.table_comment, impl_note: setImplNote };
            const changeSummary = generateChangeSummary('UPDATE', beforeValue, afterValue, 'basic_info');
            await writeModelChangeLog(dbRunAsync, {
                modelId: pre.id,
                modelName: pre.table_name,
                action: 'UPDATE',
                changeType: 'basic_info',
                beforeValue,
                afterValue,
                changeSummary,
                operatorId: userId,
                operatorName: userName
            });
            return lockReply(200, { message: '表注释拆分写入成功' });
        }, async () => {
            const pre = await dbGetAsync('SELECT * FROM data_models WHERE id = ?', [modelId]);
            if (!pre) return skipTxn(lockReply(404, { error: '模型不存在' }));
            // R4（codex 24-R）：空操作也必须先过存在性 / 删除 / 归属 / 旧值校验（与事务体的条件写同口径），条件满足且 expected 与 set 全等才返回 noChange
            const preCurrent = { table_comment: pre.table_comment, impl_note: pre.impl_note, companion_of: pre.companion_of, is_deleted: pre.is_deleted, config_rev: pre.config_rev };
            const ownershipOk = (pre.is_deleted === 0 || pre.is_deleted == null) && (!hasCompanionCond || pre.companion_of === body.companion_of) && (!parentOnly || pre.companion_of == null) && (!hasRevCond || pre.config_rev === body.expected_config_rev);
            const valuesMatch = sameCol(pre.table_comment, expected.table_comment) && sameCol(pre.impl_note, expected.impl_note);
            // 方案 §3.0.2 第 1 条（codex 67-M1）：预检统一核对存在性 / 删除 / 归属 / 旧值 / 版本——不满足直接 409（带当前值），不开事务、不发 BEGIN（BEGIN 遇占用还会白报 503 MC_TX_BUSY）。
            //   事务体里的条件 UPDATE（WHERE 带同一组条件）与 changes === 0 分支保留：只兜预检之后条件又变的情形，锁内正常情况下不可达。
            if (!ownershipOk || !valuesMatch) return skipTxn(lockReply(409, { error: 'precondition_failed', current: preCurrent }));
            // S4：expected 与 set 两列全等 = 空操作（条件已在上面满足）：不执行 UPDATE、不写日志
            if (sameCol(expected.table_comment, set.table_comment) && sameCol(expected.impl_note, setImplNote)) {
                return skipTxn(lockReply(200, { message: '无变化', noChange: true }));
            }
            // R4（codex 132 / 133）：2026-11-29 用户裁定取消 R1 的「写回这个模型以前有过的值」例外——表描述有变且新值含换行 / 控制字符一律 400，不查历史；限制：#77 拆分迁移的回滚遇到含换行的原文会被拒绝（人工处理）。
            //   放在空操作判定之后：全等时仍返回无变化；表描述与现值相同（上面已核 expected 等于现值）、只改实现说明时不拦（与编辑信息、保存版本同口径）。零写入、不写日志，文案与注册、批量注册逐字相同（编辑信息那一处写的是「表注释…」，差一个词；保存版本不收表描述）。
            if (!sameCol(expected.table_comment, set.table_comment) && hasModelControlChar(set.table_comment)) {
                return skipTxn(lockReply(400, { error: '表描述不能包含换行或控制字符' }));
            }
            return pre;
        });
        sendLockReply(res, out, 'comment-split', logger);
    } catch (err) {
        if (respondApiError(res, err)) return;
        logger.error('comment-split error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 伴生级联维护已收口到 lifecycle 的版本保存事务（C1c4）。

// 5. 检查表名是否存在 (需要登录)
app.get('/api/models/check', authenticateToken, async (req, res) => {
    const { name } = req.query;
    if (!name) return res.status(400).json({ error: "Name is required" });

    // C1b1：与注册同口径（复用 registerModelPrecheck，只读、锁外读，不取锁）：「不可注册」都回 exists: true——活跃同名（含大小写变体）、
    //   被主表保留的已删伴生名（追加 reason: 'HELD' 与 held_by）、大小写重名多行（追加 reason: 'AMBIGUOUS'）；已删且不被保留（注册会替换）→ exists: false。
    //   exists 语义不变，只追加字段，前端只读 data.exists。
    try {
        res.json(await registerModule.checkName(String(name)));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});
// 5.3 获取模型变更日志
app.get('/api/models/:id/change-logs', authenticateToken, (req, res) => {
    const { id } = req.params;
    if (!id) return res.status(400).json({ error: "Model ID is required" });

    db.all(
        `SELECT id, model_id, model_name, action, change_type, before_value, after_value,
                change_summary, operator_id, operator_name, created_at
         FROM model_change_logs
         WHERE model_id = ?
         ORDER BY created_at DESC
         LIMIT 100`,
        [id],
        (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });

            // 解析 JSON 字段
            const logs = (rows || []).map(log => ({
                ...log,
                before_value: log.before_value ? JSON.parse(log.before_value) : null,
                after_value: log.after_value ? JSON.parse(log.after_value) : null
            }));

            res.json(logs);
        }
    );
});

// 5.3.1 手动记录模型变更日志（用于 API 操作后的变更追溯）
app.post('/api/models/:id/change-log', authenticateToken, requireNonViewer, async (req, res) => {
    const { id } = req.params;
    const { changeSummary, changeType } = req.body;
    const userId = req.user.id;
    const userName = req.user.display_name || req.user.username;

    if (!changeSummary) {
        return res.status(400).json({ error: '缺少 changeSummary 参数' });
    }

    try {
        // #121 C1a2：入共用写锁（txn = false，只有一条 INSERT）。precheck = 读模型 + 业务权限检查（锁内最新行）；fn 内 await 写变更日志——
        //   响应改为等 INSERT 完成才发（INSERT 失败现在返回 500，原来静默成功）。res.json 在锁返回之后发。
        const out = await mcLock('change-log', false, async (model) => {
            await writeModelChangeLog(dbRunAsync, {
                modelId: model.id,
                modelName: model.table_name,
                action: 'NOTE',
                changeType: changeType || 'manual_note',
                beforeValue: null,
                afterValue: null,
                changeSummary,
                operatorId: userId,
                operatorName: userName
            });
            return lockReply(200, { message: '变更记录已添加' });
        }, async () => {
            const model = await dbGetAsync("SELECT id, table_name, tech_owner, created_by_id FROM data_models WHERE id = ?", [id]);
            if (!model) {
                return skipTxn(lockReply(404, { error: '模型不存在' }));
            }

            if (!canOperateModel(req.user, model)) {
                return skipTxn(lockReply(403, { error: '权限不足：只有技术负责人、发布者或管理员可以添加变更记录' }));
            }
            return model;
        });
        sendLockReply(res, out, 'change-log', logger);
    } catch (err) {
        if (respondApiError(res, err)) return;
        logger.error('Add change log error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 5.4 获取所有模型变更日志（管理员查看）
app.get('/api/model-change-logs', authenticateToken, requirePublisherOrAdmin, (req, res) => {
    const { limit = 50, offset = 0, action, modelName } = req.query;

    let sql = `
        SELECT id, model_id, model_name, action, change_type,
               change_summary, operator_id, operator_name, created_at
        FROM model_change_logs
        WHERE 1=1
    `;
    let params = [];

    if (action) {
        sql += " AND action = ?";
        params.push(action);
    }
    if (modelName) {
        sql += " AND model_name LIKE ?";
        params.push(`%${modelName}%`);
    }

    sql += " ORDER BY created_at DESC LIMIT ? OFFSET ?";
    params.push(parseInt(limit), parseInt(offset));

    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// 6. 批量导入模型 (仅管理员/发布者可操作)
app.post('/api/models/batch', authenticateToken, requirePublisherOrAdmin, async (req, res) => {
    const models = req.body;

    if (!Array.isArray(models) || models.length === 0) {
        return res.status(400).json({ error: "请提供有效的模型数组" });
    }

    let successCount = 0;
    let failCount = 0;
    let unknownCount = 0;   // C1f2 B5：提交阶段结果未知（MC_TX_LOST）的行数；同时计入 failed（unknown 是 failed 的子集）
    const errors = [];

    // #121 C1b1：批量注册入共用写锁，**逐行**取锁、逐行事务（不再是整批一个事务，方案 §3.0.1）：每行先在锁内预检（不区分大小写、不论是否删除，有同名行一律拒绝，不替换），
    //   通过才在该行自己的事务里 INSERT（不写变更日志，现状）。某行失败只记入 errors、继续下一行；已提交的行不会因后面的行失败而回滚。逻辑在 routes/model-center/register.js。
    try {
        for (let i = 0; i < models.length; i++) {
            const m = models[i];

            // R1（codex 132 M1）：整段行校验与写入都在逐行 try 里，错误文案不回显非文本的原值（回显会调用对象自己的 toString，可能抛），
            //   字符串原值回显前把控制字符换成空格；任何一行抛出都只记入该行，不影响后面的行。
            try {
                if (m === null || typeof m !== 'object' || Array.isArray(m)) {
                    errors.push(`第${i + 1}行: 行数据必须是对象`);
                    failCount++;
                    continue;
                }

                // 基础验证
                if (!m.table_name || !m.layer) {
                    errors.push(`第${i + 1}行: 表名和分层为必填项`);
                    failCount++;
                    continue;
                }

                // H0：表名标识符校验（批量导入入口，逐行拒绝）
                if (!validateModelTableName(m.table_name)) {
                    errors.push(typeof m.table_name !== 'string' ? `第${i + 1}行: 表名必须是文本` : `第${i + 1}行: 表名 ${stripControlChars(m.table_name)} 不合法（仅允许字母开头、字母/数字/下划线）`);
                    failCount++;
                    continue;
                }
                // H0：source_table 校验（批量导入入口，逐行拒绝）
                const srcProblem = sourceTableProblem(m.source_table);
                if (srcProblem) {
                    errors.push(srcProblem === 'type' ? `第${i + 1}行: 源表名必须是文本` : `第${i + 1}行: 源表名 ${stripControlChars(m.source_table)} 不合法（仅允许字母/数字/下划线，可含单层 schema.）`);
                    failCount++;
                    continue;
                }
                // #241：源系统 / 表描述只收文本且不许含换行与控制字符（逐行拒绝）
                const textErr = freeTextError(m);
                if (textErr) {
                    errors.push(`第${i + 1}行: ${textErr}`);
                    failCount++;
                    continue;
                }

                const rowResult = await registerModule.registerBatchRow(m);
                if (rowResult.ok) {
                    successCount++;
                } else {
                    errors.push(`第${i + 1}行: ${rowResult.detail}`);
                    failCount++;
                }
            } catch (rowErr) {
                // 单行锁 / 事务异常（MC_LOCK_BUSY / MC_TX_* / 数据库错误）：记入该行，继续下一行
                console.error(`Model insert error for ${m && typeof m.table_name === 'string' ? stripControlChars(m.table_name) : '(表名不是文本)'}:`, rowErr && rowErr.message);
                if (rowErr && rowErr.code === 'MC_TX_LOST') {
                    // C1f2 B5（续修 MED-2）：提交阶段事务被滚掉，该行可能已落库也可能没有（方案 §3.0.2：先核对再决定是否重放），文案要求先核对。
                    //   unknown ⊆ failed：这一行**同时**计入 failed 与 unknown——前端只显示成功 / 失败数，不能让这行从失败数里消失（success + failed 须等于总行数）；unknown 只是失败里「结果未知」的那部分。
                    errors.push(`第${i + 1}行: 结果未知（MC_TX_LOST），请先在列表核对该表是否已登记，再决定是否重新导入`);
                    failCount++;
                    unknownCount++;
                } else {
                    errors.push(`第${i + 1}行: ${rowErr && rowErr.message}`);
                    failCount++;
                }
            }
        }

        res.json({
            success: successCount,
            failed: failCount,
            unknown: unknownCount,
            errors: errors.slice(0, 10),
            message: `成功导入 ${successCount} 条模型`
        });

    } catch (e) {
        console.error("Model batch import error:", e.message);
        res.status(500).json({ error: "服务器错误: " + e.message });
    }
});

// ==================== ODS 自动验收 API ====================

// C6〔D29 采纳·G2 P4 并发实测暴露〕新建 dbConnectionsWriteMutex：db-connections 管理端点
//   （POST 新建 / PUT 更新）的事务体内显式 `BEGIN IMMEDIATE`（C11·codex 11 审 H1/M2 引入）
//   在真并发场景会互相撞车——server.js 全文件只有一个共享 sqlite 连接（非连接池），两个并发
//   请求交错执行时，第二个 `BEGIN IMMEDIATE` 会在第一个事务尚未 COMMIT/ROLLBACK 时抛
//   「cannot start a transaction within a transaction」，最终两个请求都收到 500（G2 §P4
//   两个并发同 code POST 实测复现 `[200,500]`，而非预期的 `[200,409]`）。这正是 D14 当初选择
//   "不开显式事务、只靠单语句 INSERT...SELECT...WHERE NOT EXISTS 去重"的原因（见 8477 行注释）——
//   C11 引入显式事务包裹去重语句后，必须补齐并发串行化，否则退化成比 D14 之前更差的状态：
//   不仅第二个请求拿不到期望的 409 去重语义，还会平白多出一次 500。
// 设计对齐既有 collabExporterTransitionMutex（17387 行起，同款 IIFE 闭包 acquire/release）：
//   单全局锁，不分连接 id；db-connections 管理是低频 admin 操作（内网 ~10 人），锁内事务体
//   耗时 <100ms，串行化开销可忽略；5s 超时与既有惯例一致（超时返回 503 而非挂起请求）。
// 〔14-H1 采纳〕DELETE /api/db-connections/:id 单语句仍需锁：共享连接上会被插入他人事务——
//   server.js 全文件只有一个共享 sqlite 连接，POST/PUT 已 `BEGIN IMMEDIATE` 开启显式事务、
//   尚未 COMMIT/ROLLBACK 时，若 DELETE 不占这把锁直接执行，sqlite 会把这条 DELETE 语句
//   插入进该未提交事务、成为其一部分；一旦该事务后续 ROLLBACK（例如 PUT 的 409 外部源保护
//   分支），会连带撤销这条本应独立生效的 DELETE，造成"接口报删除成功但实际被悄悄回滚"。
//   之前"单语句本身即原子操作、不需要这把锁"的结论只考虑了 DELETE 自身的原子性，没考虑
//   它会被插入别人未提交事务的问题——两者是不同层面，DELETE 端点已改为占用同一把锁
//   （见 8694 行区），处置详见该处注释；此闭合同时解决"DELETE 后 stillExists 判定非原子"
//   （14-L1）：两条语句现同在锁保护窗口内，不会再被其他并发写请求打断。
const dbConnectionsWriteMutex = (() => {
    let locked = false;
    const waiters = [];

    function acquire(timeoutMs = 5000) {
        return new Promise((resolve, reject) => {
            const node = { resolve, timer: null, acquired: false };
            if (!locked) {
                locked = true;
                node.acquired = true;
                return resolve(makeRelease(node));
            }
            waiters.push(node);
            node.timer = setTimeout(() => {
                if (node.acquired) return;
                const idx = waiters.indexOf(node);
                if (idx >= 0) waiters.splice(idx, 1);
                const e = new Error('DB_CONNECTIONS_MUTEX_WAIT_TIMEOUT');
                e.code = 'DB_CONNECTIONS_MUTEX_WAIT_TIMEOUT';
                reject(e);
            }, timeoutMs);
        });
    }

    function makeRelease(node) {
        let released = false;
        return function release() {
            if (released) return;
            released = true;
            while (waiters.length > 0) {
                const next = waiters.shift();
                if (next.acquired) {
                    console.warn('[db-connections-mutex] invariant violated: waiter.acquired=true while still in queue');
                    continue;
                }
                if (next.timer) clearTimeout(next.timer);
                next.acquired = true;
                return next.resolve(makeRelease(next));
            }
            locked = false;
        };
    }

    return { acquire };
})();

// 1. 获取数据库连接列表 (仅管理员)
app.get('/api/db-connections', authenticateToken, requireAdmin, (req, res) => {
    db.all("SELECT id, name, type, host, port, database, default_schema, username, is_default, connection_type, source_system_code, created_at, updated_at FROM db_connections ORDER BY is_default DESC, id", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 1.5 测试新连接 (未保存的连接，仅管理员) - 必须在 :id 路由之前
app.post('/api/db-connections/test-new', authenticateToken, requireAdmin, async (req, res) => {
    const { type, host, port, database, username, password } = req.body;

    if (!host || !database || !username || !password) {
        return res.status(400).json({ error: '缺少必要参数' });
    }
    // C2b〔D15 写入口白名单〕在任何建连之前拒绝——test-new 本就是"测试未保存的连接"，不落库，
    // 但仍要挡住 external/越界 type，防止有人拿这个端点当探针试探外部源占位地址（host='-' 等）。
    // G2-F2〔抽 isWritableDbType helper〕未提供/越界两条判断收进同一个函数，见该函数 JSDoc。
    if (!isWritableDbType(type)) {
        return res.status(400).json({ error: '不支持的数据库类型', code: 'DB_TYPE_NOT_ALLOWED' });
    }

    const dialect = (type === 'mysql') ? 'mysql' : 'sqlserver';  // v1.69.1：默认 sqlserver 保持向后兼容

    try {
        if (dialect === 'mysql') {
            // mysql2 一次性连接（不入池，避免污染 mysqlPools 缓存）
            externalGate.assertExternalDbAllowed('mysql');   // [#106 S1b] 隔离实例在建连前抛 EXTERNAL_DISABLED
            const conn = await mysql.createConnection({
                host,
                port: port || 3306,
                database,
                user: username,
                password,
                connectTimeout: 10000,
                charset: 'utf8mb4'
            });
            try {
                await conn.query('SELECT 1 AS test');
            } finally {
                await conn.end();
            }
        } else {
            const config = {
                user: username,
                password: password,
                server: host,
                port: port || 1433,
                database: database,
                options: {
                    encrypt: false,
                    trustServerCertificate: true,
                    enableArithAbort: true,
                    requestTimeout: 10000
                }
            };
            externalGate.assertExternalDbAllowed('sqlserver');   // [#106 S1b] 同上
            const pool = new sql.ConnectionPool(config);
            await pool.connect();
            await pool.request().query('SELECT 1 as test');
            await pool.close();
        }

        res.json({ success: true, message: '连接测试成功' });
    } catch (err) {
        logger.error(`Test new db connection error (dialect=${dialect}):`, err.message);
        // [#106 S1b] 隔离实例的拒绝带 code，前端 / 测试可据此区分；其他错误响应与改造前逐字相同
        res.status(500).json({ success: false, error: '连接失败: ' + err.message, ...(err && err.code === 'EXTERNAL_DISABLED' ? { code: 'EXTERNAL_DISABLED' } : {}) });
    }
});

// 1.6 获取默认数据库连接 (需要登录) - 必须在 :id 路由之前
app.get('/api/db-connections/default', authenticateToken, async (req, res) => {
    try {
        const conn = await dbGetAsync("SELECT id, name, type, host, port, database, default_schema FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1");
        if (!conn) {
            return res.status(404).json({ error: '未配置默认数据库连接' });
        }
        res.json(conn);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 2. 新增数据库连接 (仅管理员)
app.post('/api/db-connections', authenticateToken, requireAdmin, async (req, res) => {
    const { name, type, host, port, database, default_schema, username, password, is_default, connection_type, source_system_code } = req.body;

    if (!name || !host || !database || !username || !password) {
        return res.status(400).json({ error: '缺少必要参数' });
    }

    // C2b〔D15 写入口白名单〕显式给出的 type 必须落在受控集合内（含 external 在内的任意越界值
    // 都拒）；未显式给出（undefined/null/''）时仍缺省 sqlserver，与现状行为一致，不收紧这条。
    // G2-F2〔抽 isWritableDbType helper〕
    if (!isWritableDbType(type)) {
        return res.status(400).json({ error: '不支持的数据库类型', code: 'DB_TYPE_NOT_ALLOWED' });
    }

    // 〔C11·codex 11 审 M1 采纳〕connection_type 归一化：只允许 'warehouse'/'source'，未显式提供
    // （undefined/null/''）缺省 warehouse（与改造前现状一致）；其余任何显式值一律 400，堵住"写一个
    // 既非 warehouse 也非 source 的怪值落库"的口子。归一化之后，下面 source 必填 code 校验、
    // finalIsDefault 判定、INSERT 落库值统一改读 normalizedConnectionType，不再读原始
    // connection_type——避免归一化后仍有代码路径读到未归一化的原始值，出现两套判断。
    const normalizedConnectionType = (connection_type === undefined || connection_type === null || connection_type === '')
        ? 'warehouse'
        : connection_type;
    if (!['warehouse', 'source'].includes(normalizedConnectionType)) {
        return res.status(400).json({ error: '不支持的连接类型', code: 'CONNECTION_TYPE_INVALID' });
    }

    // 源系统连接必须填写源系统代码
    if (normalizedConnectionType === 'source' && !source_system_code) {
        return res.status(400).json({ error: '源系统连接必须填写源系统代码' });
    }
    // C2b〔D22〕source_system_code 格式约束——仅约束本入口新建行，非空时才校验；既有「source 时
    // 非空」的检查保留在上面不动。
    // 〔08-M1·codex 08 审〕补 typeof 前置判定：`RegExp.test()` 对非字符串值会先做隐式 toString()
    // 再匹配——数字 33 会被强转成字符串 '33'（2 位数字，恰好落在格式白名单 2-32 位内），绕过本该
    // 拒绝的校验直接落库；单元素数组 [33] 同理（Array.prototype.toString 对单元素数组不加逗号，
    // 强转结果同样是 '33'）。非字符串值（数字/数组/对象/布尔）一律先判非法，不进入正则匹配。
    // 〔09-H1·codex 09 审〕原写法 `source_system_code && (...)` 对 falsy 但"已提供"的非字符串值
    // （0/false）会整体短路成 false，绕过这条格式校验——`0`/`false` 会被当成"未填"直接放行，
    // 落到下面 8441 行 `if (source_system_code)` 同样短路，走 else 分支把 source_system_code
    // 悄悄写成 NULL，等于放行了一个本该被拒绝的非法值（只是不会真的把 0/false 存进库）。改用显式
    // "已提供"判定：仅 undefined/null/''（与 8423 行"必须填写"检查的语义对齐）算"未提供"，其余
    // 一切值（含 falsy 的 0/false，以及真值的 []/{} 等）都算"已提供"，必须通过 typeof==='string'
    // + 格式正则双重校验，否则一律 400——0/false/[]/{} 全部落在拒绝之列。
    const codeProvided = source_system_code !== undefined && source_system_code !== null && source_system_code !== '';
    if (codeProvided && (typeof source_system_code !== 'string' || !SOURCE_SYSTEM_CODE_PATTERN.test(source_system_code))) {
        return res.status(400).json({ error: '源系统代码格式非法（仅大写字母/数字/下划线，2-32 位）', code: 'SOURCE_SYSTEM_CODE_INVALID' });
    }

    // 〔C11·codex 11 审 H1 采纳·D28〕POST 落库改同一事务：BEGIN IMMEDIATE → 原子 INSERT（D14 去重
    // 单语句不变）→ changes===0 → ROLLBACK+409 → 若 finalIsDefault → 清默认位 UPDATE → COMMIT →
    // res.json 成功响应（〔14-L2 采纳〕未显式设置状态码，Express 默认 200，不是 201——本注释
    // 此前写"COMMIT → 201"与实际响应不一致，予以更正）。
    // 此前是两条独立语句（INSERT 成功后再单独 UPDATE 清默认位）：中间存在"可见双默认"窗口，且第二句
    // 失败时已插入的新行与被清空的旧默认位不会回滚，永久遗留双默认（或都不是默认）的半成品状态。
    // 改为同一事务后，UPDATE 失败会连同刚插入的行一起回滚，不会遗留半成品；任何异常统一在外层 catch
    // 里 ROLLBACK（ROLLBACK 自身失败只 logger.warn，不重新抛出，避免异常处理链悬挂）。
    // 〔D29 采纳〕BEGIN 前必须先拿 dbConnectionsWriteMutex——见该锁定义处（8324 行区）注释，
    // 避免并发两次 BEGIN IMMEDIATE 撞车成「cannot start a transaction within a transaction」。
    let transactionActive = false;
    let release;
    try {
        release = await dbConnectionsWriteMutex.acquire(5000);
    } catch (mutexErr) {
        logger.warn(`[db-connections-post] 等待 dbConnectionsWriteMutex 超时: ${mutexErr.message}`);
        return res.status(503).json({ error: '系统繁忙，请稍后重试', code: 'DB_CONNECTIONS_MUTEX_BUSY' });
    }
    try {
        const encryptedPassword = encryptPassword(password);
        const finalIsDefault = (is_default && normalizedConnectionType === 'warehouse') ? 1 : 0;
        let result;

        await dbRunAsync('BEGIN IMMEDIATE');
        transactionActive = true;

        if (source_system_code) {
            // C2b〔D14 去重原子化〕单语句 INSERT...SELECT...WHERE NOT EXISTS 把"查重复+插入"收进
            // 同一条 SQL 语句——WHERE NOT EXISTS 命中已存在的 code 时 SELECT 结果集为空，INSERT 插
            // 0 行，`changes===0` 直接判 409，不会出现"先判重又被并发抢先插入"的 TOCTOU 窗口。
            // 〔H1〕现在外层包了 BEGIN IMMEDIATE，本语句仍保持原文不变（去重语义不受事务包裹影响）。
            result = await dbRunAsync(
                `INSERT INTO db_connections (name, type, host, port, database, default_schema, username, password, is_default, connection_type, source_system_code)
                 SELECT ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
                  WHERE NOT EXISTS (SELECT 1 FROM db_connections WHERE source_system_code = ?)`,
                [name, type || 'sqlserver', host, port || 1433, database, default_schema || 'dbo', username, encryptedPassword,
                 finalIsDefault, normalizedConnectionType, source_system_code, source_system_code]
            );
            if (!result || result.changes === 0) {
                await dbRunAsync('ROLLBACK');
                transactionActive = false;
                return res.status(409).json({ error: '源系统代码已存在', code: 'SOURCE_SYSTEM_CODE_DUPLICATE' });
            }
        } else {
            // code 为空/未填 → 不做去重（历史上 source_system_code 本就允许多行同为 NULL），走原 INSERT
            result = await dbRunAsync(
                `INSERT INTO db_connections (name, type, host, port, database, default_schema, username, password, is_default, connection_type, source_system_code)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [name, type || 'sqlserver', host, port || 1433, database, default_schema || 'dbo', username, encryptedPassword,
                 finalIsDefault, normalizedConnectionType, null]
            );
        }

        // G2-F1〔清默认位挪到 INSERT 成功之后〕如果设置为默认连接，清除其他默认（仅对数仓连接），
        // 且排除刚插入的这一行自己。旧写法把这条 UPDATE 放在 INSERT 之前——source_system_code
        // 去重分支 409 早退时（`changes===0`），全库数仓默认连接已被清空且不会补回，6 个依赖
        // `is_default=1 AND connection_type='warehouse'` 取默认连接的端点会全部拿不到默认库。
        // 现在改为 INSERT 成功且新行确实要当默认时才清，且与 INSERT 同在一个事务内——两条语句
        // 要么一起提交、要么一起回滚，不会再出现"INSERT 已提交但清默认位失败"的半成品。
        if (finalIsDefault) {
            await dbRunAsync(
                "UPDATE db_connections SET is_default = 0 WHERE (connection_type = 'warehouse' OR connection_type IS NULL) AND id != ?",
                [result.lastID]
            );
        }

        await dbRunAsync('COMMIT');
        transactionActive = false;

        res.json({ id: result.lastID, message: '数据库连接创建成功' });
    } catch (err) {
        if (transactionActive) {
            try { await dbRunAsync('ROLLBACK'); } catch (rollbackErr) { logger.warn('Create db connection rollback failed:', rollbackErr.message); }
            transactionActive = false;
        }
        logger.error('Create db connection error:', err.message);
        res.status(500).json({ error: err.message });
    } finally {
        // 〔D29 采纳〕无论成功/异常/提前 return（含上面 409 分支）都要释放锁，否则后续所有
        // db-connections 写请求永久阻塞在 acquire 上直到 5s 超时。
        if (release) release();
    }
});

// 3. 更新数据库连接 (仅管理员)
app.put('/api/db-connections/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const { name, type, host, port, database, default_schema, username, password, is_default } = req.body;

    // 〔C11·codex 11 审 M2 采纳〕事务活跃标志——同 POST 端点范式，仅本请求成功 BEGIN 后才允许
    // ROLLBACK（防误滚共享连接上他人事务），COMMIT/显式 ROLLBACK 后立即复位。
    let transactionActive = false;
    let release;
    try {
        // C2b〔D15 保护 external + 拒 PUT 晋升〕两条检查都必须在任何 UPDATE（含下面 is_default
        // 清空的那条）之前完成——保护判定不能被其他写操作抢跑。
        //   ① 当前行（按 id 查，元数据查询，不取密码列）已是 external → 409，禁止任何修改；
        //   ② 请求体显式给出的 type（若提供）不在写入口白名单内 → 400（堵"普通行 PUT 改 type
        //      晋升成 external"这条路——不管当前行是不是 external，只要想把它改成非白名单值就拒）。
        const currentConn = await dbGetAsync('SELECT id, type FROM db_connections WHERE id = ?', [id]);
        if (currentConn && currentConn.type === EXTERNAL_DB_CONNECTION_TYPE) {
            return res.status(409).json({ error: '外部源连接受保护，不允许修改', code: 'EXTERNAL_SOURCE_PROTECTED' });
        }
        // G2-F2〔抽 isWritableDbType helper〕
        if (!isWritableDbType(type)) {
            return res.status(400).json({ error: '不支持的数据库类型', code: 'DB_TYPE_NOT_ALLOWED' });
        }

        let sql, params;
        if (password) {
            // 更新密码
            const encryptedPassword = encryptPassword(password);
            // 〔C11·codex 11 审 M2 采纳·纵深防御〕最终写语句加 `AND type <> 'external'`——预检
            // （上面按 id 查 type）与本次真正写入之间存在 TOCTOU 窗口；即便当前所有写入口都不允许把
            // 一行的 type 改成/保持 external，这里仍在最终 UPDATE 上再钉一道条件，命中 external 行
            // 时 changes=0，下方统一按"行存在但被最终条件拦下"判 409，不依赖预检单独兜底。
            sql = `UPDATE db_connections SET name = ?, type = ?, host = ?, port = ?, database = ?, default_schema = ?, username = ?, password = ?, is_default = ?, updated_at = datetime('now', 'localtime') WHERE id = ? AND type <> 'external'`;
            params = [name, type, host, port, database, default_schema, username, encryptedPassword, is_default ? 1 : 0, id];
        } else {
            // 不更新密码
            sql = `UPDATE db_connections SET name = ?, type = ?, host = ?, port = ?, database = ?, default_schema = ?, username = ?, is_default = ?, updated_at = datetime('now', 'localtime') WHERE id = ? AND type <> 'external'`;
            params = [name, type, host, port, database, default_schema, username, is_default ? 1 : 0, id];
        }

        // 〔C11·codex 11 审 M2 采纳〕is_default 清空 UPDATE 与主 UPDATE 包进同一事务（同 H1
        // 事务风格）——两条语句要么一起提交、要么一起回滚，不会出现"清空了别人的默认位但自己这行
        // 更新失败"的半成品。清空语句同样加 `AND type <> 'external'` 纵深防御（不清 external 行的
        // is_default，虽然写入口本就不允许 external 行携带 is_default=1，仍按纵深防御原则加上）。
        // 〔D29 采纳〕BEGIN 前必须先拿 dbConnectionsWriteMutex——见该锁定义处（8324 行区）注释，
        // 避免并发两次 BEGIN IMMEDIATE 撞车成「cannot start a transaction within a transaction」。
        // 上面的 currentConn 元数据预检 + isWritableDbType 校验都是只读/纯函数判断，不需要占锁，
        // 只在真正要写库（BEGIN）之前才拿锁，尽量缩小串行化窗口。
        try {
            release = await dbConnectionsWriteMutex.acquire(5000);
        } catch (mutexErr) {
            logger.warn(`[db-connections-put] 等待 dbConnectionsWriteMutex 超时: ${mutexErr.message}`);
            return res.status(503).json({ error: '系统繁忙，请稍后重试', code: 'DB_CONNECTIONS_MUTEX_BUSY' });
        }

        await dbRunAsync('BEGIN IMMEDIATE');
        transactionActive = true;

        if (is_default) {
            await dbRunAsync("UPDATE db_connections SET is_default = 0 WHERE id != ? AND type <> 'external'", [id]);
        }

        const result = await dbRunAsync(sql, params);

        if (!result || result.changes === 0) {
            // 主 UPDATE 0 changes：先查行是否仍存在，区分"行存在但被最终 `type <> 'external'`
            // 条件拦下"（判 409 外部源保护）与"行本不存在"（改造前该分支本就不做变更检查，统一走
            // 成功响应——保留这条既有行为，非本批 M2 处置范围）。
            const stillExists = await dbGetAsync('SELECT id FROM db_connections WHERE id = ?', [id]);
            if (stillExists) {
                await dbRunAsync('ROLLBACK');
                transactionActive = false;
                return res.status(409).json({ error: '外部源连接受保护，不允许修改', code: 'EXTERNAL_SOURCE_PROTECTED' });
            }
        }

        await dbRunAsync('COMMIT');
        transactionActive = false;

        res.json({ message: '数据库连接更新成功' });
    } catch (err) {
        if (transactionActive) {
            try { await dbRunAsync('ROLLBACK'); } catch (rollbackErr) { logger.warn('Update db connection rollback failed:', rollbackErr.message); }
            transactionActive = false;
        }
        logger.error('Update db connection error:', err.message);
        res.status(500).json({ error: err.message });
    } finally {
        // 〔D29 采纳〕无论成功/异常/提前 return（含 409 外部源保护分支）都要释放锁；若从未
        // 走到 acquire（如上面 currentConn/isWritableDbType 预检早退）release 为 undefined，
        // 跳过即可——锁本就没被这次请求拿到，不存在"该释放却漏释放"的问题。
        if (release) release();
    }
});

// 4. 删除数据库连接 (仅管理员)
app.delete('/api/db-connections/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;

    let release;
    try {
        // C2b〔D15 保护 external〕元数据查询（不取密码）在 DELETE 之前完成判定。只读判断，
        // 不需要占锁（同 PUT 端点惯例：预检判断在拿锁之前完成，尽量缩小串行化窗口）。
        const currentConn = await dbGetAsync('SELECT id, type FROM db_connections WHERE id = ?', [id]);
        if (currentConn && currentConn.type === EXTERNAL_DB_CONNECTION_TYPE) {
            return res.status(409).json({ error: '外部源连接受保护，不允许修改', code: 'EXTERNAL_SOURCE_PROTECTED' });
        }

        // 〔14-H1 采纳·D29 扩展〕DELETE 语句 + 其后的 stillExists 判定整体包进
        // dbConnectionsWriteMutex——单条 DELETE 虽自身原子，但 server.js 只有一个共享 sqlite
        // 连接，POST/PUT 已 `BEGIN IMMEDIATE` 开启显式事务、尚未提交时，不占锁的 DELETE 会被
        // 插入该未提交事务成为其一部分，对方 ROLLBACK 会连带撤销这条本应独立生效的 DELETE。
        // 照 POST/PUT 写法：acquire 失败（等锁超时）返回 503，成功后 finally 里无条件 release，
        // 覆盖正常返回/404/409/异常抛出等所有路径。此闭合同时解决 14-L1（DELETE 后 SELECT
        // 非原子）——两条语句现同在锁保护窗口内，不会再被其他并发写请求打断。
        try {
            release = await dbConnectionsWriteMutex.acquire(5000);
        } catch (mutexErr) {
            logger.warn(`[db-connections-delete] 等待 dbConnectionsWriteMutex 超时: ${mutexErr.message}`);
            return res.status(503).json({ error: '系统繁忙，请稍后重试', code: 'DB_CONNECTIONS_MUTEX_BUSY' });
        }

        // 〔C11·codex 11 审 M2 采纳·纵深防御〕DELETE 语句同样加 `AND type <> 'external'`，changes=0
        // 时先查行是否仍存在——存在则判"被最终条件拦下"→ 409；不存在则保留改造前既有行为（原代码
        // 本就不区分"删除成功"与"行本不存在"，统一走成功响应，非本批处置范围）。
        const result = await dbRunAsync("DELETE FROM db_connections WHERE id = ? AND type <> 'external'", [id]);
        if (!result || result.changes === 0) {
            const stillExists = await dbGetAsync('SELECT id FROM db_connections WHERE id = ?', [id]);
            if (stillExists) {
                return res.status(409).json({ error: '外部源连接受保护，不允许修改', code: 'EXTERNAL_SOURCE_PROTECTED' });
            }
        }
        res.json({ message: '数据库连接删除成功' });
    } catch (err) {
        logger.error('Delete db connection error:', err.message);
        res.status(500).json({ error: err.message });
    } finally {
        // 〔D29 采纳〕无论成功/404/409/异常都要释放锁；若从未走到 acquire（如上面 currentConn
        // 预检早退），release 为 undefined，跳过即可——锁本就没被这次请求拿到。
        if (release) release();
    }
});

// 5. 测试数据库连接 (仅管理员)
app.post('/api/db-connections/:id/test', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;

    try {
        const conn = await dbGetAsync("SELECT * FROM db_connections WHERE id = ?", [id]);
        if (!conn) {
            return res.status(404).json({ error: '连接配置不存在' });
        }
        // C2b〔D15 保护 external〕在解密密码之前拦截——external 行的 password 列只是占位符
        // （不是真凭证），走到 decryptPassword 只会白白抛一个无意义的解密异常。
        if (conn.type === EXTERNAL_DB_CONNECTION_TYPE) {
            return res.status(409).json({ error: '外部源不可连接测试', code: 'EXTERNAL_SOURCE_NOT_TESTABLE' });
        }

        const password = decryptPassword(conn.password);
        const dialect = (conn.type === 'mysql') ? 'mysql' : 'sqlserver';  // v1.69.1

        if (dialect === 'mysql') {
            const pool = await getMysqlPool({
                host: conn.host,
                port: conn.port,
                database: conn.database,
                username: conn.username,
                password
            });
            await pool.query('SELECT 1 AS test');
        } else {
            const pool = await getMssqlPool({
                host: conn.host,
                port: conn.port,
                database: conn.database,
                username: conn.username,
                password
            });
            await pool.request().query('SELECT 1 as test');
        }
        res.json({ success: true, message: '连接测试成功' });
    } catch (err) {
        logger.error('Test db connection error:', err.message);
        res.status(500).json({ success: false, error: '连接失败: ' + err.message });
    }
});

// 5.1 获取源表字段结构 (用于 DDL 生成)
app.get('/api/db-connections/table-columns', authenticateToken, async (req, res) => {
    const { source_system, table_name } = req.query;

    if (!source_system || !table_name) {
        return res.status(400).json({ error: '缺少参数: source_system 和 table_name' });
    }

    try {
        // C2b〔D19-1 两阶段查询〕先取元数据（不含密码列），按 type 判定是否要真的取凭证连库——
        // external 行没有真实凭证，压根不该走到 decryptPassword/getXxxPool。
        // 〔08-H1·codex 08 审〕同一 source_system_code 理论上可能挂多行（生产实测该码唯一——N0
        // 探针核实；POST D14 原子去重 + 种子脚本 C3 都拒绝重复插入；同码多行只可能来自遗留脏数据）。
        // 原查询无 ORDER BY，命中多行时"选中哪一行"依赖 SQLite 未文档化的返回顺序（观察上接近
        // rowid/插入序，非规范保证）——加显式确定性排序：关系型（type ∈ DB_CONNECTION_TYPES_
        // RELATIONAL）优先于其他类型，同优先级内按 id 升序，只取第一行。只有该码下全部是 external
        // （或全部非关系型）时才会选中非关系型行，进而按下方判断走 422/原路径，语义不变。
        const relTypesSqlD19a = DB_CONNECTION_TYPES_RELATIONAL.map((t) => `'${t}'`).join(',');
        const connMeta = await dbGetAsync(
            `SELECT id, type, source_system_code FROM db_connections
              WHERE connection_type = 'source' AND source_system_code = ?
              ORDER BY CASE WHEN type IN (${relTypesSqlD19a}) THEN 0 ELSE 1 END, id ASC
              LIMIT 1`,
            [source_system]
        );
        if (!connMeta) {
            return res.status(404).json({
                error: `未找到源系统 ${source_system} 的数据库连接配置`,
                hint: '请联系管理员在「管理后台 → 数据库连接」中配置源系统连接'
            });
        }
        // G2-F4〔非关系型 ≠ 外部源〕只有 type === external 才判定为"外部源无 schema"；其他非关系型
        // type（如 oracle、脏数据 NULL）走改造前的原路径（阶段二取凭证、按原 dialect 路由处理，
        // 逐字不变），不要把它们也误判成外部源报 422。
        if (connMeta.type === EXTERNAL_DB_CONNECTION_TYPE) {
            return res.status(422).json({ error: '外部源无可读取的表结构', code: 'EXTERNAL_SOURCE_NO_SCHEMA' });
        }

        // G2-F3〔D19 阶段二按 id 查询〕阶段一已用 connMeta.id 精确锁定唯一行——阶段二不再按非唯一的
        // source_system_code 重查（同一 source_system_code 可能挂多行，如 G2 种子里 ①external 与
        // ③sqlserver 共用 MINIAPP_ZHHL，按 code 重查存在"命中另一行"的隐患，此前只是靠 rowid 顺序
        // 兜着），改按 id 精确复查同一行，并保留 connection_type='source' 作为纵深防御（与 /submit
        // 阶段二同款写法）。
        const conn = await dbGetAsync(
            "SELECT * FROM db_connections WHERE id = ? AND connection_type = 'source'",
            [connMeta.id]
        );

        if (!conn) {
            // 并发边角：阶段一命中后、阶段二之前该行被删——按现状"查无"处理
            return res.status(404).json({
                error: `未找到源系统 ${source_system} 的数据库连接配置`,
                hint: '请联系管理员在「管理后台 → 数据库连接」中配置源系统连接'
            });
        }

        const password = decryptPassword(conn.password);
        const dialect = (conn.type === 'mysql') ? 'mysql' : 'sqlserver'; // v1.69.1 路由式多方言范式

        if (dialect === 'mysql') {
            // ===== MySQL 源（如 HRD）：读 INFORMATION_SCHEMA + 映射为 SQL Server 目标类型 =====
            const mysqlPool = await getMysqlPool({
                host: conn.host,
                port: conn.port,
                database: conn.database,
                username: conn.username,
                password: password
            });
            // MySQL 无 dbo schema 层：schema = database；table_name 可能为 db.table
            let mysqlDb = conn.database;
            let mysqlTable = table_name.trim(); // L-2′：单段也 trim
            if (mysqlTable.includes('.')) {
                // M-1：只接受 table 或 database.table，段数非 2 或有空段 → 400（避免查错表/误导性 404）
                const parts = mysqlTable.split('.');
                if (parts.length !== 2 || !parts[0].trim() || !parts[1].trim()) {
                    return res.status(400).json({ error: `源表名格式不支持: ${table_name}（仅接受 table 或 database.table）` });
                }
                mysqlDb = parts[0].trim();   // L-2′
                mysqlTable = parts[1].trim();
            }
            const [colRows] = await mysqlPool.query(
                `SELECT COLUMN_NAME, DATA_TYPE, COLUMN_TYPE, CHARACTER_MAXIMUM_LENGTH,
                        NUMERIC_PRECISION, NUMERIC_SCALE, IS_NULLABLE, COLUMN_DEFAULT,
                        COLUMN_COMMENT, COLUMN_KEY, EXTRA
                 FROM INFORMATION_SCHEMA.COLUMNS
                 WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?
                 ORDER BY ORDINAL_POSITION`,
                [mysqlDb, mysqlTable]
            );
            if (colRows.length === 0) {
                return res.status(404).json({
                    error: `表 ${mysqlDb}.${mysqlTable} 不存在或无法访问`,
                    hint: '请检查表名是否正确，或确认数据库连接账号有读取权限'
                });
            }
            const columns = colRows.map(r => {
                const mapped = mapMysqlColumnToSqlServer(r);
                if (mapped._warn) {
                    logger.warn(`MySQL 类型映射需留意: ${r.COLUMN_NAME} (${r.COLUMN_TYPE}) → ${mapped.data_type} [${mapped._warn}]`);
                }
                return {
                    column_name: r.COLUMN_NAME,
                    data_type: mapped.data_type,
                    max_length: mapped.max_length,
                    precision: mapped.precision,
                    scale: mapped.scale,
                    is_nullable: r.IS_NULLABLE,            // MySQL 返回 'YES'/'NO'，与 SQL Server 分支一致
                    column_default: r.COLUMN_DEFAULT,
                    column_comment: r.COLUMN_COMMENT || '',
                    is_identity: /auto_increment/i.test(r.EXTRA || '') ? 1 : 0,
                    is_primary_key: r.COLUMN_KEY === 'PRI' ? 1 : 0,
                    source_data_type: r.COLUMN_TYPE       // 保留 MySQL 原始类型供排错/类型探查
                };
            });
            const [tblRows] = await mysqlPool.query(
                `SELECT TABLE_COMMENT FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = ? AND TABLE_NAME = ?`,
                [mysqlDb, mysqlTable]
            );
            const mysqlTableComment = tblRows.length > 0 ? (tblRows[0].TABLE_COMMENT || '') : '';
            return res.json({
                schema: mysqlDb,
                table_name: mysqlTable,
                table_comment: mysqlTableComment,
                columns,
                dialect: 'mysql'
            });
        }

        // ===== SQL Server 源（如 BMS）：原有逻辑 =====
        const pool = await getMssqlPool({
            host: conn.host,
            port: conn.port,
            database: conn.database,
            username: conn.username,
            password: password
        });

        // 解析表名（可能包含 schema，如 dbo.table_name）
        let schema = conn.default_schema || 'dbo';
        let tableName = table_name;
        if (table_name.includes('.')) {
            const parts = table_name.split('.');
            schema = parts[0];
            tableName = parts[1];
        }

        // 查询表字段结构（包含 IDENTITY 和主键信息）
        const result = await pool.request()
            .input('schema', sql.NVarChar, schema)
            .input('table', sql.NVarChar, tableName)
            .query(`
                SELECT
                    c.COLUMN_NAME as column_name,
                    c.DATA_TYPE as data_type,
                    c.CHARACTER_MAXIMUM_LENGTH as max_length,
                    c.NUMERIC_PRECISION as precision,
                    c.NUMERIC_SCALE as scale,
                    c.IS_NULLABLE as is_nullable,
                    c.COLUMN_DEFAULT as column_default,
                    ISNULL(CAST(ep.value AS NVARCHAR(500)), '') as column_comment,
                    ISNULL(sc.is_identity, 0) as is_identity,
                    CASE WHEN pk.column_name IS NOT NULL THEN 1 ELSE 0 END as is_primary_key
                FROM INFORMATION_SCHEMA.COLUMNS c
                LEFT JOIN sys.columns sc ON sc.name = c.COLUMN_NAME
                    AND sc.object_id = OBJECT_ID(@schema + '.' + @table)
                LEFT JOIN sys.extended_properties ep ON ep.major_id = sc.object_id
                    AND ep.minor_id = sc.column_id
                    AND ep.name = 'MS_Description' AND ep.class = 1
                LEFT JOIN (
                    SELECT col.name as column_name
                    FROM sys.indexes idx
                    JOIN sys.index_columns ic ON idx.object_id = ic.object_id AND idx.index_id = ic.index_id
                    JOIN sys.columns col ON ic.object_id = col.object_id AND ic.column_id = col.column_id
                    WHERE idx.is_primary_key = 1 AND idx.object_id = OBJECT_ID(@schema + '.' + @table)
                ) pk ON pk.column_name = c.COLUMN_NAME
                WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
                ORDER BY c.ORDINAL_POSITION
            `);

        if (result.recordset.length === 0) {
            return res.status(404).json({
                error: `表 ${schema}.${tableName} 不存在或无法访问`,
                hint: '请检查表名是否正确，或确认数据库连接账号有读取权限'
            });
        }

        // 获取表注释
        const tableCommentResult = await pool.request()
            .input('schema', sql.NVarChar, schema)
            .input('table', sql.NVarChar, tableName)
            .query(`
                SELECT CAST(ep.value AS NVARCHAR(500)) as table_comment
                FROM sys.extended_properties ep
                JOIN sys.tables t ON ep.major_id = t.object_id
                JOIN sys.schemas s ON t.schema_id = s.schema_id
                WHERE ep.minor_id = 0
                  AND ep.name = 'MS_Description' AND ep.class = 1
                  AND s.name = @schema
                  AND t.name = @table
            `);

        const tableComment = tableCommentResult.recordset.length > 0
            ? tableCommentResult.recordset[0].table_comment
            : '';

        res.json({
            schema,
            table_name: tableName,
            table_comment: tableComment,
            columns: result.recordset
        });

    } catch (err) {
        logger.error('Get table columns error:', err.message);
        res.status(500).json({ error: '获取表结构失败: ' + err.message });
    }
});

// 5.2 获取数仓表字段结构 (用于 DIM 层 DDL 生成)
app.get('/api/warehouse/describe-table', authenticateToken, async (req, res) => {
    const { table } = req.query;

    if (!table) {
        return res.status(400).json({ error: '缺少参数: table' });
    }

    try {
        // 获取数仓默认连接
        const conn = await dbGetAsync(
            "SELECT * FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1"
        );

        if (!conn) {
            return res.status(404).json({
                error: '未配置默认数仓连接',
                hint: '请联系管理员在「管理后台 → 数据库连接」中配置数仓连接'
            });
        }

        const password = decryptPassword(conn.password);
        const pool = await getMssqlPool({
            host: conn.host,
            port: conn.port,
            database: conn.database,
            username: conn.username,
            password: password
        });

        // 解析表名（可能包含 schema）
        let schema = conn.default_schema || 'dbo';
        let tableName = table;
        if (table.includes('.')) {
            const parts = table.split('.');
            schema = parts[0];
            tableName = parts[1];
        }

        // 查询表字段结构
        const result = await pool.request()
            .input('schema', sql.NVarChar, schema)
            .input('table', sql.NVarChar, tableName)
            .query(`
                SELECT
                    c.COLUMN_NAME as column_name,
                    c.DATA_TYPE +
                        CASE
                            WHEN c.DATA_TYPE IN ('varchar', 'nvarchar', 'char', 'nchar')
                                THEN '(' + CASE WHEN c.CHARACTER_MAXIMUM_LENGTH = -1 THEN 'MAX' ELSE CAST(c.CHARACTER_MAXIMUM_LENGTH AS VARCHAR) END + ')'
                            WHEN c.DATA_TYPE IN ('decimal', 'numeric')
                                THEN '(' + CAST(c.NUMERIC_PRECISION AS VARCHAR) + ',' + CAST(c.NUMERIC_SCALE AS VARCHAR) + ')'
                            ELSE ''
                        END as data_type,
                    c.IS_NULLABLE as is_nullable,
                    ISNULL(CAST(ep.value AS NVARCHAR(500)), '') as column_comment
                FROM INFORMATION_SCHEMA.COLUMNS c
                LEFT JOIN sys.columns sc ON sc.name = c.COLUMN_NAME
                    AND sc.object_id = OBJECT_ID(@schema + '.' + @table)
                LEFT JOIN sys.extended_properties ep ON ep.major_id = sc.object_id
                    AND ep.minor_id = sc.column_id
                    AND ep.name = 'MS_Description' AND ep.class = 1
                WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
                ORDER BY c.ORDINAL_POSITION
            `);

        if (result.recordset.length === 0) {
            return res.status(404).json({
                error: `表 ${schema}.${tableName} 不存在`,
                hint: '请检查表名是否正确'
            });
        }

        res.json(result.recordset);

    } catch (err) {
        logger.error('Describe warehouse table error:', err.message);
        res.status(500).json({ error: '获取表结构失败: ' + err.message });
    }
});

// 5.3 获取数仓表完整信息（字段、行数、样例数据）- 用于资产中心详情页
app.get('/api/warehouse/table-info', authenticateToken, async (req, res) => {
    const { table } = req.query;

    if (!table) {
        return res.status(400).json({ error: '缺少参数: table' });
    }

    try {
        // 获取数仓默认连接
        const conn = await dbGetAsync(
            "SELECT * FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1"
        );

        if (!conn) {
            return res.status(404).json({
                error: '未配置默认数仓连接',
                hint: '请联系管理员在「管理后台 → 数据库连接」中配置数仓连接'
            });
        }

        const password = decryptPassword(conn.password);
        const pool = await getMssqlPool({
            host: conn.host,
            port: conn.port,
            database: conn.database,
            username: conn.username,
            password: password
        });

        // 解析表名（可能包含 schema）
        let schema = conn.default_schema || 'dbo';
        let tableName = table;
        if (table.includes('.')) {
            const parts = table.split('.');
            schema = parts[0];
            tableName = parts[1];
        }

        // 1. 查询表字段结构
        const fieldsResult = await pool.request()
            .input('schema', sql.NVarChar, schema)
            .input('table', sql.NVarChar, tableName)
            .query(`
                SELECT
                    c.COLUMN_NAME as name,
                    c.DATA_TYPE +
                        CASE
                            WHEN c.DATA_TYPE IN ('varchar', 'nvarchar', 'char', 'nchar')
                                THEN '(' + CASE WHEN c.CHARACTER_MAXIMUM_LENGTH = -1 THEN 'MAX' ELSE CAST(c.CHARACTER_MAXIMUM_LENGTH AS VARCHAR) END + ')'
                            WHEN c.DATA_TYPE IN ('decimal', 'numeric')
                                THEN '(' + CAST(c.NUMERIC_PRECISION AS VARCHAR) + ',' + CAST(c.NUMERIC_SCALE AS VARCHAR) + ')'
                            ELSE ''
                        END as type,
                    CASE WHEN c.IS_NULLABLE = 'YES' THEN 1 ELSE 0 END as nullable,
                    ISNULL(CAST(ep.value AS NVARCHAR(500)), '') as comment
                FROM INFORMATION_SCHEMA.COLUMNS c
                LEFT JOIN sys.columns sc ON sc.name = c.COLUMN_NAME
                    AND sc.object_id = OBJECT_ID(@schema + '.' + @table)
                LEFT JOIN sys.extended_properties ep ON ep.major_id = sc.object_id
                    AND ep.minor_id = sc.column_id
                    AND ep.name = 'MS_Description' AND ep.class = 1
                WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
                ORDER BY c.ORDINAL_POSITION
            `);

        if (fieldsResult.recordset.length === 0) {
            return res.status(404).json({
                error: `表 ${schema}.${tableName} 不存在`,
                hint: '请检查表名是否正确，或表尚未在数仓中创建'
            });
        }

        // 2. 查询表行数（使用 sys.partitions 快速估算，避免全表扫描）
        const countResult = await pool.request()
            .input('schema', sql.NVarChar, schema)
            .input('table', sql.NVarChar, tableName)
            .query(`
                SELECT SUM(p.rows) AS row_count
                FROM sys.partitions p
                INNER JOIN sys.tables t ON p.object_id = t.object_id
                INNER JOIN sys.schemas s ON t.schema_id = s.schema_id
                WHERE s.name = @schema AND t.name = @table AND p.index_id IN (0, 1)
            `);

        // 3. 获取表最近更新时间（通过 sys.dm_db_index_usage_stats）
        let lastUpdate = null;
        try {
            const updateResult = await pool.request()
                .input('schema', sql.NVarChar, schema)
                .input('table', sql.NVarChar, tableName)
                .query(`
                    SELECT TOP 1
                        CONVERT(VARCHAR(10), ISNULL(last_user_update, last_user_seek), 120) as last_update
                    FROM sys.dm_db_index_usage_stats us
                    INNER JOIN sys.objects o ON us.object_id = o.object_id
                    INNER JOIN sys.schemas s ON o.schema_id = s.schema_id
                    WHERE s.name = @schema AND o.name = @table
                    ORDER BY ISNULL(last_user_update, last_user_seek) DESC
                `);
            if (updateResult.recordset.length > 0) {
                lastUpdate = updateResult.recordset[0].last_update;
            }
        } catch (e) {
            // 忽略权限不足等错误
            logger.debug('Get table last update failed:', e.message);
        }

        // 4. 查询样例数据（限制 10 条）
        let sampleData = [];
        try {
            const sampleResult = await pool.request()
                .query(`SELECT TOP 10 * FROM [${schema}].[${tableName}]`);
            sampleData = sampleResult.recordset;
        } catch (e) {
            logger.debug('Get sample data failed:', e.message);
        }

        res.json({
            table_name: `${schema}.${tableName}`,
            fields: fieldsResult.recordset,
            row_count: countResult.recordset[0]?.row_count || 0,
            last_update: lastUpdate || '-',
            sample_data: sampleData
        });

    } catch (err) {
        logger.error('Get warehouse table info error:', err.message);
        res.status(500).json({ error: '获取表信息失败: ' + err.message });
    }
});

// 5.4 查询 DIM 表版本链（按业务键查询所有版本）- 用于资产中心变更追踪
app.post('/api/warehouse/version-chain', authenticateToken, async (req, res) => {
    const { tableName, businessKey, keyValue } = req.body;

    logger.info('查询版本链请求:', { tableName, businessKey, keyValue });

    if (!tableName || !businessKey || !keyValue) {
        logger.warn('版本链查询参数缺失:', { tableName, businessKey, keyValue });
        return res.status(400).json({ error: `缺少必要参数: tableName=${tableName}, businessKey=${businessKey}, keyValue=${keyValue}` });
    }

    try {
        // 获取数仓默认连接
        const conn = await dbGetAsync(
            "SELECT * FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1"
        );

        if (!conn) {
            return res.status(404).json({ error: '未配置默认数仓连接' });
        }

        const password = decryptPassword(conn.password);
        const pool = await getMssqlPool({
            host: conn.host,
            port: conn.port,
            database: conn.database,
            username: conn.username,
            password: password
        });

        // 解析表名（可能包含 schema）
        let schema = conn.default_schema || 'dbo';
        let table = tableName;
        if (tableName.includes('.')) {
            const parts = tableName.split('.');
            schema = parts[0];
            table = parts[1];
        }

        // 验证业务键字段是否存在（防止 SQL 注入）
        const columnCheck = await pool.request()
            .input('schema', sql.NVarChar, schema)
            .input('table', sql.NVarChar, table)
            .input('column', sql.NVarChar, businessKey)
            .query(`
                SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS
                WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table AND COLUMN_NAME = @column
            `);

        if (columnCheck.recordset.length === 0) {
            return res.status(400).json({ error: `字段 ${businessKey} 不存在于表 ${tableName}` });
        }

        // 查询该业务键的所有版本记录
        // 注意：业务键字段名已通过上面的查询验证，可以安全拼接
        const result = await pool.request()
            .input('keyValue', sql.NVarChar, String(keyValue))
            .query(`
                SELECT *
                FROM [${schema}].[${table}]
                WHERE [${businessKey}] = @keyValue
                ORDER BY dw_eff_dt ASC
            `);

        res.json({
            tableName: `${schema}.${table}`,
            businessKey: businessKey,
            keyValue: keyValue,
            versionCount: result.recordset.length,
            versions: result.recordset
        });

    } catch (err) {
        logger.error('Query version chain error:', err.message);
        res.status(500).json({ error: '查询版本链失败: ' + err.message });
    }
});

// DIM语义验收确认（人工勾选后保存，与自动验收使用同一验收上线能力）。
app.post('/api/models/:id/semantic-review', authenticateToken, requireNonViewer, async (req, res) => {
    const { id } = req.params;
    const { confirmed } = req.body; // { surrogate_key: true, business_key: true, ... }
    const userName = req.user.display_name || req.user.username;
    const userId = req.user.id;

    try {
        // 校验 confirmed 参数
        if (!confirmed || typeof confirmed !== 'object') {
            return res.status(400).json({ error: '缺少确认信息' });
        }

        // #121 C1a2：一段共用写锁（txn = false）——precheck 在锁内读模型（config_rev 来源），fn 单条 INSERT；中间没有慢操作，入口读与写记录之间没有窗口。res.json 在锁返回之后发。
        const out = await mcLock('semantic-review', false, async (model) => {
            // 保存语义验收记录到 model_test_records
            await dbRunAsync(
                `INSERT INTO model_test_records (model_id, table_name, test_user, test_user_id, overall_result, total_rows, detail_json, execution_time_ms, config_rev)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                // config_rev 取入口读到的模型行（#77 C1a：验收开始时的版本号，不在 INSERT 时再读）
                [model.id, model.table_name, userName, userId, 'pass', 0, JSON.stringify({ phase: 'semantic', confirmed, confirmed_at: new Date().toISOString() }), 0, model.config_rev]
            );

            logger.info(`Semantic review confirmed for model ${model.table_name} by ${userName}`);
            return lockReply(200, { success: true, message: '语义验收已确认' });
        }, async () => {
            return await readValidationModel(dbGetAsync, id, req.user, canOperateModel);
        });
        sendLockReply(res, out, 'semantic-review', logger);
    } catch (err) {
        if (respondApiError(res, err)) return;
        logger.error('Semantic review error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// #121 C1e1：独立DIM按表名验收路由已删除，验收统一按模型及有效版本包进入。

// 6. 获取验收配置 (需要登录)
app.get('/api/validation/config', authenticateToken, (req, res) => {
    db.all("SELECT * FROM validation_config", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        // 转换为对象格式
        const config = {};
        rows.forEach(r => { config[r.config_key] = r.config_value; });
        res.json(config);
    });
});

// 9. 更新验收配置 (仅管理员)
app.put('/api/validation/config', authenticateToken, requireAdmin, async (req, res) => {
    const configs = req.body; // { key1: value1, key2: value2 }

    try {
        for (const [key, value] of Object.entries(configs)) {
            await dbRunAsync(
                "UPDATE validation_config SET config_value = ?, updated_at = datetime('now', 'localtime') WHERE config_key = ?",
                [value, key]
            );
        }
        res.json({ message: '验收配置更新成功' });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 9.5 获取单个模型详情 (包含DIM配置)
app.get('/api/models/:id', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        const model = await dbGetAsync("SELECT * FROM data_models WHERE id = ?", [id]);
        if (!model) {
            return res.status(404).json({ error: '模型不存在' });
        }
        // 解析 DIM 配置 JSON（兼容双重 JSON 编码）
        if (model.dim_config) {
            try {
                model.dim_config = JSON.parse(model.dim_config);
                if (typeof model.dim_config === 'string') model.dim_config = JSON.parse(model.dim_config);
            } catch (e) {
                model.dim_config = null;
            }
        }
        // #77 C5：追加 acceptance { state, at, rows, stages, prevResult, reason }，供抽屉概览「最近验收」行按 state 渲染（方案 §4.1 / P46）。
        //   与列表 GET /api/models 同口径：不带 opts.task、stages 仅 DIM / DWD 有（其余 null）、prevResult 仅 stale 有（其余 null）；
        //   多出一个 reason（判定理由，列表不带）。验收摘要只是附加信息：计算失败不拖垮详情，acceptance 置 null，前端按「暂不可用」处理。
        //   本接口的返回对象没有任何调用方原样回写进 PUT / POST（C5 N0 已核：各页面编辑流都是逐字段拼 payload）。
        try {
            const accEv = evaluateAcceptance(model, await fetchRecordsByModelId(db, model.id));
            model.acceptance = { state: accEv.state, at: accEv.at, rows: accEv.rows };
            model.acceptance.stages = accEv.stages ? { structure: accEv.stages.structure, data: accEv.stages.data } : null;
            model.acceptance.prevResult = accEv.state === 'stale' ? (accEv.prevResult ?? null) : null;
            model.acceptance.reason = accEv.reason || '';
        } catch (accErr) {
            logger.error('Failed to attach acceptance to model detail:', accErr);
            model.acceptance = null;
        }
        res.json(model);
    } catch (err) {
        logger.error('Get model detail error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 10. 获取表元数据 (需要登录)
app.get('/api/models/:id/metadata', authenticateToken, async (req, res) => {
    const { id } = req.params;

    try {
        // 获取模型信息
        const model = await dbGetAsync("SELECT * FROM data_models WHERE id = ?", [id]);
        if (!model) {
            return res.status(404).json({ error: '模型不存在' });
        }

        // 获取默认数据库连接（〔P21·2026-09-03 用户裁定·codex 14-M1〕与其余 7 处取默认连接的查询同款谓词：
        // 只认 warehouse/未分类连接，source 类（含 external 外部源）即使 is_default 被置 1 也不会被选中——
        // 纵深防御，第一道仍是 POST/PUT/种子三方维持的「external 行 is_default 恒 0」不变量）
        const conn = await dbGetAsync("SELECT * FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1");
        if (!conn) {
            return res.status(400).json({ error: '未配置默认数据库连接' });
        }

        const password = decryptPassword(conn.password);
        const pool = await getMssqlPool({
            host: conn.host,
            port: conn.port,
            database: conn.database,
            username: conn.username,
            password: password
        });

        const metadata = await getTableMetadata(pool, conn.default_schema, model.table_name);
        res.json({
            model: model,
            connection: { name: conn.name, database: conn.database, schema: conn.default_schema },
            metadata: metadata
        });
    } catch (err) {
        logger.error('Get metadata error:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 10b. 下游引用扫描（C5：模型详情抽屉 D5「平台配置中发现的下游引用」）
//   在其他模型的 dim_config（sourceTables 表名/JOIN 条件/高级 SQL）里 LIKE 扫本模型 table_name，
//   返回候选引用（LIKE 假阳性接受·统一称「候选引用」）。table_name 由 H0 正则约束（^[A-Za-z][A-Za-z0-9_]*$），
//   无 LIKE 通配符风险；仍参数化传值 + 转义 % _ \（防御性）。
app.get('/api/models/:id/downstream', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        const model = await dbGetAsync("SELECT id, table_name FROM data_models WHERE id = ?", [id]);
        if (!model) { return res.status(404).json({ error: '模型不存在' }); }
        const tn = String(model.table_name || '');
        if (!tn) { return res.json({ table_name: '', candidates: [] }); }
        // #77 C2b-3：匹配逻辑抽成共享函数 findDownstreamCandidates（routes/model-center/model-relations.js，语义与原内联 SQL 逐项相等：
        //   dim_config 原文含 table_name 子串（% _ 反斜杠按字面量、ASCII 不区分大小写）、排除自身与已删除、ORDER BY layer, table_name）；
        //   /relations 与列表 rel.down 同源。取全量模型一次后在内存里匹配。
        const t0 = Date.now();
        const allModels = await dbAllAsync(modelRelationsModule.SQL_ALL_MODELS);
        const rows = findDownstreamCandidates(model, allModels);
        // C5 审 M-4：全表 dim_config 扫描无索引，记耗时供部署后观察（现网模型 ~百级毫秒内）
        const elapsed = Date.now() - t0;
        if (elapsed > 300) { logger.warn(`[downstream] 模型 ${id} 下游扫描耗时 ${elapsed}ms（${rows.length} 候选）`); }
        res.json({ table_name: tn, candidates: rows });
    } catch (err) {
        logger.error('Get downstream error:', err.message);
        res.status(500).json({ error: '下游引用查询失败' }); // C5 审 L-1：不外溢 SQL/驱动内部信息
    }
});

// 11. 执行验收 (需要登录 + 业务权限)
app.post('/api/models/:id/validate', authenticateToken, requireNonViewer, async (req, res) => {
    const { id } = req.params;
    const userId = req.user.id;
    const userName = req.user.display_name || req.user.username;

    try {
        // #121 C1e1：入口在锁内检查能力和版本包；数仓检查不持锁，记录仍归属本次入口版本。
        const model = await mcLock('validate-entry', false, async () => {
            return await readValidationModel(dbGetAsync, id, req.user, canOperateModel, req.body && typeof req.body === 'object' ? req.body.expected_config_rev : undefined);
        });

        // 支持 ODS、DIM、DWD 层模型验收
        const layer = model.layer.toUpperCase();
        if (!['ODS', 'DIM', 'DWD'].includes(layer)) {
            return res.status(400).json({ error: `暂不支持 ${model.layer} 层模型验收，当前支持 ODS、DIM 和 DWD 层` });
        }

        // 获取默认数据库连接（数仓）
        const conn = await dbGetAsync("SELECT * FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1");
        if (!conn) {
            return res.status(400).json({ error: '未配置默认数据库连接，请联系管理员' });
        }

        // 获取数仓连接池
        const password = decryptPassword(conn.password);
        const pool = await getMssqlPool({
            host: conn.host,
            port: conn.port,
            database: conn.database,
            username: conn.username,
            password: password
        });

        let result;

        if (layer === 'DIM') {
            // === DIM 层验收 ===
            let dimConfig = null;
            if (model.dim_config) {
                try {
                    dimConfig = JSON.parse(model.dim_config);
                    if (typeof dimConfig === 'string') dimConfig = JSON.parse(dimConfig);
                } catch (e) { /* ignore */ }
            }

            const dimPhase = req.body.phase || 'all';
            logger.info(`Starting DIM validation (phase=${dimPhase}) for model ${model.table_name} by ${userName}`);
            result = await executeDimValidation({
                pool,
                schema: conn.default_schema,
                tableName: model.table_name,
                businessKey: req.body.businessKey || null,
                dimConfig,
                phase: dimPhase
            });

            // 语义验收不保存 model_test_records（由人工确认后单独保存）
            let insertResult = { lastID: null };
            if (dimPhase !== 'semantic') {
                insertResult = await mcLock('validate-record', false, async () => {
                    return await dbRunAsync(
                        `INSERT INTO model_test_records (model_id, table_name, test_user, test_user_id, overall_result, total_rows, detail_json, db_connection_id, execution_time_ms, config_rev)
                         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                        // config_rev 取入口（段一）读到的 model 行，不在 INSERT 时再读（#77 C1a）
                        [model.id, model.table_name, userName, userId, result.overall_result, result.total_rows, JSON.stringify({ phase: dimPhase, structure: result.structure, data: result.data, semantic: result.semantic, summary: result.summary }), conn.id, result.execution_time_ms, model.config_rev]
                    );
                });
            }

            logger.info(`DIM validation completed for model ${model.table_name}: ${result.overall_result}`);

            res.json({
                record_id: insertResult.lastID,
                model_id: model.id,
                table_name: model.table_name,
                layer: 'DIM',
                ...result,
                test_user: userName,
                test_time: new Date().toISOString()
            });
        } else if (layer === 'DWD') {
            // === DWD 层验收 ===
            let dwdConfig = null;
            if (model.dim_config) {
                try {
                    dwdConfig = JSON.parse(model.dim_config);
                    // 处理双重 JSON 编码：API PUT 存入时可能多序列化一次
                    if (typeof dwdConfig === 'string') dwdConfig = JSON.parse(dwdConfig);
                } catch (e) { /* ignore */ }
            }

            const dwdPhase = req.body.phase || 'all';
            logger.info(`Starting DWD validation (phase=${dwdPhase}) for model ${model.table_name} by ${userName}`);
            result = await executeDwdValidation({
                pool,
                schema: conn.default_schema,
                tableName: model.table_name,
                dwdConfig,
                phase: dwdPhase
            });

            // 保存验收记录（段二：取锁单条 INSERT）
            const insertResult = await mcLock('validate-record', false, async () => {
                return await dbRunAsync(
                    `INSERT INTO model_test_records (model_id, table_name, test_user, test_user_id, overall_result, total_rows, detail_json, db_connection_id, execution_time_ms, config_rev)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    // config_rev 取入口（段一）读到的 model 行，不在 INSERT 时再读（#77 C1a）
                    [model.id, model.table_name, userName, userId, result.overall_result, result.total_rows, JSON.stringify({ phase: dwdPhase, structure: result.structure, data: result.data, summary: result.summary }), conn.id, result.execution_time_ms, model.config_rev]
                );
            });

            logger.info(`DWD validation completed for model ${model.table_name}: ${result.overall_result}`);

            res.json({
                record_id: insertResult.lastID,
                model_id: model.id,
                table_name: model.table_name,
                layer: 'DWD',
                ...result,
                test_user: userName,
                test_time: new Date().toISOString()
            });
        } else {
            // === ODS 层验收（原有逻辑） ===
            // 获取验收配置
            const configRows = await dbAllAsync("SELECT * FROM validation_config");
            const validationConfig = {};
            configRows.forEach(r => { validationConfig[r.config_key] = r.config_value; });

            const validationParams = {
                pool,
                schema: conn.default_schema,
                tableName: model.table_name,
                validationConfig
            };

            // 如果模型有源系统和源表信息，尝试获取源系统连接进行数据量对比
            if (model.source_system && model.source_table) {
                // C2b〔D19-2 两阶段查询〕先取元数据（不含密码），按 type 判定要不要真的取凭证连库。
                // 〔08-H1·codex 08 审，同 table-columns 端点（D19-1）同款处置，理由见该处注释〕
                //   加确定性排序：关系型优先、同优先级按 id 升序，只取第一行，堵"同码多行时选中
                //   哪一行靠 SQLite 未文档化返回序"这个隐患。
                const relTypesSqlD19b = DB_CONNECTION_TYPES_RELATIONAL.map((t) => `'${t}'`).join(',');
                const sourceConnMeta = await dbGetAsync(
                    `SELECT id, type, source_system_code FROM db_connections
                      WHERE connection_type = 'source' AND source_system_code = ?
                      ORDER BY CASE WHEN type IN (${relTypesSqlD19b}) THEN 0 ELSE 1 END, id ASC
                      LIMIT 1`,
                    [model.source_system]
                );

                // G2-F4〔非关系型 ≠ 外部源〕只有 type === external 才判定为"外部源，跳过连库校验"；
                // 其他非关系型 type（如 oracle、脏数据 NULL）走改造前的原路径——原逻辑本就不按类型
                // 分流，对任意非 external 的 type 都会尝试连接，连不上则落到下方 catch 里 warn，
                // 不会把它们误判成外部源。
                if (sourceConnMeta && sourceConnMeta.type === EXTERNAL_DB_CONNECTION_TYPE) {
                    // C2b〔D19-2〕命中且为已登记/未登记外部源 → 跳过连库对比，不影响主流程；
                    // 返回结构与"查无连接"一致（validationParams 不带 sourcePool 等字段）
                    logger.warn(`[ods-validate] 源系统 ${model.source_system} 为外部源，跳过连库校验`);
                } else if (sourceConnMeta) {
                    // G2-F3〔D19 阶段二按 id 查询〕阶段一已用 sourceConnMeta.id 精确锁定唯一行——
                    // 阶段二不再按非唯一的 source_system_code 重查（同一 code 可能挂多行，与
                    // table-columns 端点同款隐患，见该处注释），改按 id 精确复查同一行。
                    const sourceConn = await dbGetAsync(
                        "SELECT * FROM db_connections WHERE id = ? AND connection_type = 'source'",
                        [sourceConnMeta.id]
                    );
                    if (sourceConn) {
                        try {
                            const sourcePassword = decryptPassword(sourceConn.password);
                            const sourceDialect = (sourceConn.type === 'mysql') ? 'mysql' : 'sqlserver'; // v1.69.1 多方言范式：源恒按 type 分流
                            const sourcePool = (sourceDialect === 'mysql')
                                ? await getMysqlPool({
                                    host: sourceConn.host,
                                    port: sourceConn.port,
                                    database: sourceConn.database,
                                    username: sourceConn.username,
                                    password: sourcePassword
                                })
                                : await getMssqlPool({
                                    host: sourceConn.host,
                                    port: sourceConn.port,
                                    database: sourceConn.database,
                                    username: sourceConn.username,
                                    password: sourcePassword
                                });

                            validationParams.sourcePool = sourcePool;
                            validationParams.sourceDialect = sourceDialect;
                            validationParams.sourceSchema = sourceConn.default_schema;
                            validationParams.sourceTable = model.source_table;
                            validationParams.sourceDatabase = sourceConn.database;

                            logger.info(`Source system connection found for ${model.source_system} (${sourceDialect}), will compare with source table ${model.source_table}`);
                        } catch (sourceConnErr) {
                            logger.warn(`Failed to connect to source system ${model.source_system}:`, sourceConnErr.message);
                        }
                    } else {
                        // 并发边角：阶段一命中后、阶段二之前该行被删——按现状"查无"处理
                        logger.info(`No source system connection configured for ${model.source_system}`);
                    }
                } else {
                    logger.info(`No source system connection configured for ${model.source_system}`);
                }
            }

            logger.info(`Starting ODS validation for model ${model.table_name} by ${userName}`);
            result = await executeOdsValidation(validationParams);

            // 段二：取锁单条 INSERT
            const insertResult = await mcLock('validate-record', false, async () => {
                return await dbRunAsync(
                    `INSERT INTO model_test_records (model_id, table_name, test_user, test_user_id, overall_result, total_rows, detail_json, db_connection_id, execution_time_ms, config_rev)
                     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                    // config_rev 取入口（段一）读到的 model 行，不在 INSERT 时再读（#77 C1a）
                    [model.id, model.table_name, userName, userId, result.overall_result, result.total_rows, JSON.stringify(result.details), conn.id, result.execution_time_ms, model.config_rev]
                );
            });

            logger.info(`ODS validation completed for model ${model.table_name}: ${result.overall_result}`);

            res.json({
                record_id: insertResult.lastID,
                model_id: model.id,
                table_name: model.table_name,
                layer: 'ODS',
                overall_result: result.overall_result,
                total_rows: result.total_rows,
                details: result.details,
                execution_time_ms: result.execution_time_ms,
                test_user: userName,
                test_time: new Date().toISOString()
            });
        }
    } catch (err) {
        if (respondApiError(res, err)) return;
        logger.error('Validation error:', err.message);
        res.status(500).json({ error: '验收执行失败: ' + err.message });
    }
});

// 12. 获取模型验收历史 (需要登录)
app.get('/api/models/:id/test-records', authenticateToken, (req, res) => {
    const { id } = req.params;
    const limit = parseInt(req.query.limit) || 20;
    const phase = req.query.phase; // 可选：按 phase 过滤（structure/data/semantic）

    let sql = `SELECT id, model_id, table_name, test_time, test_user, overall_result, total_rows, execution_time_ms, created_at
         FROM model_test_records WHERE model_id = ? AND (invalidated = 0 OR invalidated IS NULL)`;
    const params = [id];

    if (phase) {
        sql += ` AND detail_json LIKE ?`;
        params.push(`%"phase":"${phase.replace(/[^a-z]/g, '')}"%`);
    }

    sql += ` ORDER BY test_time DESC LIMIT ?`;
    params.push(limit);

    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 13. 获取验收详情 (需要登录)
app.get('/api/models/:id/test-records/:recordId', authenticateToken, (req, res) => {
    const { id, recordId } = req.params;

    db.get(
        "SELECT * FROM model_test_records WHERE id = ? AND model_id = ?",
        [recordId, id],
        (err, row) => {
            if (err) return res.status(500).json({ error: err.message });
            if (!row) return res.status(404).json({ error: '验收记录不存在' });

            // 解析 detail_json
            row.details = JSON.parse(row.detail_json || '{}');
            delete row.detail_json;
            res.json(row);
        }
    );
});

// 14. 获取模型最新验收状态 (需要登录)
// #77 C1a：验收状态展示视图，统一由 evaluateAcceptance 给出（方案 v0.9 §4.1.2「调用方替换」）。
//   响应契约：原有 status / test_time / test_user 取该模型「最近一条参与阶段记录」
//   （ODS 无 phase；DIM/DWD 为 structure / data / all；不分版本、排除 invalidated=1）的
//   overall_result / test_time / test_user，无记录为 'never'；不得被改成新 state 值。
//   末次合并审 M6 订正：与旧实现不同——排除 semantic 与非三层（ODS / DIM / DWD 之外的层，一律无参与记录 ⇒ 'never'）：旧实现（main）两者都参与取值。
//   消费方 app.js 只在兜底分支读 status 判断 'never'，不受影响；此差异登记为响应契约差异，不再称「保持旧语义」。
//   新判定只追加 state / gatePass，以及 state_at / state_test_user（决定 state 的那条记录的时间与执行人，
//   执行人按 decisiveRecordId 直接取，不按时间反查）。
function buildValidationStatusView(model, records) {
    const ev = evaluateAcceptance(model, records);
    const legacy = latestParticipatingRecord(model, records);
    const status = legacy ? legacy.overall_result : 'never';
    const decisive = ev.decisiveRecordId != null
        ? (records || []).find(r => Number(r.id) === Number(ev.decisiveRecordId))
        : null;
    return {
        ev,
        status,
        legacy,
        // 追加字段（无论 status 是否 never 都带 state / gatePass）
        extra: {
            state: ev.state,
            gatePass: ev.gatePass,
            state_at: ev.at,
            state_test_user: decisive ? decisive.test_user : null,
            // #77 C1 对抗审 F4：模型分层（大写规范化，与判定服务 evaluateAcceptance 的分支取值同口径），供前端按分层而非任务类别选展示分支
            layer: String(model && model.layer != null ? model.layer : '').toUpperCase()
        }
    };
}

app.get('/api/models/:id/validation-status', authenticateToken, async (req, res) => {
    const { id } = req.params;

    try {
        const model = await dbGetAsync('SELECT id, layer, config_rev, companion_of FROM data_models WHERE id = ?', [id]);
        if (!model) {
            return res.json({ status: 'never', message: '未验收', state: 'none', gatePass: false });
        }
        const records = await fetchRecordsByModelId(db, id);
        const view = buildValidationStatusView(model, records);
        if (view.status === 'never') {
            return res.json(Object.assign({ status: 'never', message: '未验收' }, view.extra));
        }
        res.json(Object.assign({
            status: view.status,
            test_time: view.legacy.test_time,
            test_user: view.legacy.test_user
        }, view.extra));
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 15. 批量获取模型验收状态 (需要登录) - 用于列表展示
app.get('/api/models/validation-status/batch', authenticateToken, async (req, res) => {
    const { ids } = req.query; // 逗号分隔的 ID 列表

    if (!ids) {
        return res.json({});
    }

    const idList = ids.split(',').map(id => parseInt(id)).filter(id => !isNaN(id));
    if (idList.length === 0) {
        return res.json({});
    }

    try {
        // #77 C1a：改调统一判定服务——一次批量取模型行与验收记录，内存里逐模型 evaluateAcceptance
        //   （旧实现 MAX(test_time) JOIN 同秒会出多行、且不认 config_rev / 分阶段 / 伴生）
        const placeholders = idList.map(() => '?').join(',');
        const modelRows = await dbAllAsync(
            `SELECT id, layer, config_rev, companion_of FROM data_models WHERE id IN (${placeholders})`,
            idList
        );
        const modelById = new Map(modelRows.map(m => [Number(m.id), m]));
        const recordMap = await fetchRecordsByModelIds(db, idList);

        // 转换为 { id: { status, phases, state, gatePass } } 格式
        const statusMap = {};
        idList.forEach(mid => {
            const model = modelById.get(mid);
            const records = recordMap.get(mid) || [];
            if (!model) {
                statusMap[mid] = { status: 'never', phases: {}, state: 'none', gatePass: false };
                return;
            }
            const view = buildValidationStatusView(model, records);
            const entry = Object.assign({ status: view.status, phases: {} }, view.extra);
            if (view.status !== 'never') {
                entry.test_time = view.legacy.test_time;
                entry.test_user = view.legacy.test_user;
            }
            // 分阶段结果（DIM/DWD 的 structure / data 来自判定服务的阶段取值，已按当前版本过滤）；
            // 各阶段 test_time / test_user 取该阶段自己那条记录（不共用 ev.at）
            const stageDetail = view.ev.stageDetail || {};
            ['structure', 'data'].forEach(p => {
                if (stageDetail[p]) entry.phases[p] = { result: stageDetail[p].result, test_time: stageDetail[p].test_time, test_user: stageDetail[p].test_user };
            });
            // 保留原有 all 键：当前版本最新一条未失效的全量验收记录
            const allRec = records
                .filter(r => (r.invalidated === 0 || r.invalidated == null)
                    && extractAcceptancePhase(r.detail_json) === 'all'
                    && r.config_rev != null && Number(r.config_rev) === Number(model.config_rev))
                .sort((a, b) => String(b.test_time).localeCompare(String(a.test_time)) || Number(b.id) - Number(a.id))[0];
            if (allRec) entry.phases.all = { result: allRec.overall_result, test_time: allRec.test_time, test_user: allRec.test_user };
            // semantic 不参与门禁，仅展示：取最新一条未失效的语义确认记录
            const semanticRec = records
                .filter(r => (r.invalidated === 0 || r.invalidated == null) && extractAcceptancePhase(r.detail_json) === 'semantic')
                .sort((a, b) => String(b.test_time).localeCompare(String(a.test_time)) || Number(b.id) - Number(a.id))[0];
            if (semanticRec) entry.phases.semantic = { result: semanticRec.overall_result, test_time: semanticRec.test_time, test_user: semanticRec.test_user };
            statusMap[mid] = entry;
        });

        res.json(statusMap);
    } catch (err) {
        logger.error('Batch validation status error:', err.message);
        res.status(500).json({ error: err.message });
    }
});
// ==================== 管理员待办 API ====================

// 获取全部待办
app.get('/api/admin/todos', authenticateToken, requireAdmin, (req, res) => {
    db.all(`SELECT * FROM admin_todos ORDER BY
        CASE status WHEN 'in_progress' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END,
        CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END,
        sort_order ASC`, [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// 新增待办
app.post('/api/admin/todos', authenticateToken, requireAdmin, (req, res) => {
    const { title, priority, category } = req.body;
    if (!title || !title.trim()) return res.status(400).json({ error: '标题不能为空' });
    db.run(`INSERT INTO admin_todos (title, priority, category) VALUES (?, ?, ?)`,
        [title.trim(), priority || 'P1', category || '其他'],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            res.json({ id: this.lastID });
        });
});

// 更新待办
app.put('/api/admin/todos/:id', authenticateToken, requireAdmin, (req, res) => {
    const { title, priority, category, status, sort_order } = req.body;
    const fields = [];
    const values = [];
    if (title !== undefined) { fields.push('title = ?'); values.push(title.trim()); }
    if (priority !== undefined) { fields.push('priority = ?'); values.push(priority); }
    if (category !== undefined) { fields.push('category = ?'); values.push(category); }
    if (status !== undefined) { fields.push('status = ?'); values.push(status); }
    if (sort_order !== undefined) { fields.push('sort_order = ?'); values.push(sort_order); }
    if (fields.length === 0) return res.status(400).json({ error: '无更新字段' });
    fields.push("updated_at = datetime('now','localtime')");
    values.push(req.params.id);
    db.run(`UPDATE admin_todos SET ${fields.join(', ')} WHERE id = ?`, values, function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ updated: this.changes });
    });
});

// 删除待办
app.delete('/api/admin/todos/:id', authenticateToken, requireAdmin, (req, res) => {
    db.run(`DELETE FROM admin_todos WHERE id = ?`, [req.params.id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ deleted: this.changes });
    });
});

// ==================== 钉钉配置 API（数据协作模块 v2.0 §7.5）====================
// 凭证(AppKey/AppSecret/RobotCode) + platform_base_url 加密存 system_configs。
// 通知模块本身在 utils/dingtalk-notify.js,无依赖,通过本组 API 拿到解密后的凭证后调用。
// 3 个 endpoint:GET 取(密码字段掩码) / PUT 改(加密存) / POST 测连接(调真实 gettoken)

const DINGTALK_CONFIG_KEYS = ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code', 'platform_base_url'];

function readSystemConfig(key) {
    return new Promise((resolve, reject) => {
        db.get('SELECT config_value_encrypted FROM system_configs WHERE config_key = ?', [key], (err, row) => {
            if (err) return reject(err);
            if (!row || !row.config_value_encrypted) return resolve(null);
            try {
                resolve(decryptPassword(row.config_value_encrypted));
            } catch (e) {
                logger.error(`decrypt ${key} failed:`, e.message);
                resolve(null);
            }
        });
    });
}

// v1.78.1：开发/导出人提交后是否给 admin 发钉钉通知的总开关
// 默认关（配置缺失/非 'on' 一律视为关）——admin 主动到平台查看提交，现阶段不被动推送
// 恢复被动通知：把 system_configs.collab_notify_admin_on_submit 写成 'on'
async function isNotifyAdminOnSubmitEnabled() {
    try {
        const v = await readSystemConfig('collab_notify_admin_on_submit');
        return String(v || '').trim().toLowerCase() === 'on';
    } catch (e) {
        logger.warn(`[notify-switch] 读 collab_notify_admin_on_submit 失败，按"关"处理：${e.message}`);
        return false;
    }
}

function writeSystemConfig(key, value, user) {
    return new Promise((resolve, reject) => {
        const encrypted = value ? encryptPassword(value) : null;
        db.run(
            `INSERT INTO system_configs (config_key, config_value_encrypted, updated_by, updated_by_name, updated_at)
             VALUES (?, ?, ?, ?, datetime('now','localtime'))
             ON CONFLICT(config_key) DO UPDATE SET
               config_value_encrypted = excluded.config_value_encrypted,
               updated_by = excluded.updated_by,
               updated_by_name = excluded.updated_by_name,
               updated_at = excluded.updated_at`,
            [key, encrypted, user && user.id, user && user.display_name],
            (err) => err ? reject(err) : resolve()
        );
    });
}

// GET /api/admin/dingtalk-config — 取当前配置(密码字段返回掩码,只暴露是否已配置)
app.get('/api/admin/dingtalk-config', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const [appKey, appSecret, robotCode, platformBaseUrl] = await Promise.all(
            DINGTALK_CONFIG_KEYS.map(readSystemConfig)
        );
        // 安全约定:三类密钥永远不回明文,只回是否已配置;platform_base_url 是 URL 不敏感可回明文
        res.json({
            app_key: appKey ? '***' : '',
            app_secret: appSecret ? '***' : '',
            robot_code: robotCode ? '***' : '',
            platform_base_url: platformBaseUrl || '',
            configured: !!(appKey && appSecret && robotCode)
        });
    } catch (err) {
        logger.error('GET /api/admin/dingtalk-config 失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// PUT /api/admin/dingtalk-config — 更新配置(加密存)
// 约定:前端只在用户改了的字段才传;未传或传空串的字段保持原值不动(避免误清空)
//      但 platform_base_url 例外——明文字段,前端可以显式传空串来清空
app.put('/api/admin/dingtalk-config', authenticateToken, requireAdmin, async (req, res) => {
    const { app_key, app_secret, robot_code, platform_base_url } = req.body || {};
    try {
        const updates = [];
        // 三类密钥:有传值且非掩码 → 加密更新;传空串或掩码 → 跳过(避免误覆盖)
        if (typeof app_key === 'string' && app_key && app_key !== '***') {
            updates.push(writeSystemConfig('dingtalk_app_key', app_key.trim(), req.user));
        }
        if (typeof app_secret === 'string' && app_secret && app_secret !== '***') {
            updates.push(writeSystemConfig('dingtalk_app_secret', app_secret.trim(), req.user));
        }
        if (typeof robot_code === 'string' && robot_code && robot_code !== '***') {
            updates.push(writeSystemConfig('dingtalk_robot_code', robot_code.trim(), req.user));
        }
        // platform_base_url 明文,显式传 string 即覆盖(包括空串)
        if (typeof platform_base_url === 'string') {
            updates.push(writeSystemConfig('platform_base_url', platform_base_url.trim(), req.user));
        }
        if (updates.length === 0) return res.status(400).json({ error: '无字段更新(密码字段为掩码 *** 不会被改写,请输入新值)' });

        await Promise.all(updates);
        // 凭证改了 → 清通知模块的 token 缓存,下次发通知会用新 secret 重取
        dingtalkNotify.clearCachedToken();
        res.json({ updated: updates.length });
    } catch (err) {
        logger.error('PUT /api/admin/dingtalk-config 失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// POST /api/admin/dingtalk-config/test — 测试连接
// 行为:用当前 DB 里存的凭证(不接受请求体里的明文)调真实 gettoken,验证可达性
//      返回 { ok: true } 或 { ok: false, error, errcode? }
app.post('/api/admin/dingtalk-config/test', authenticateToken, requireAdmin, async (req, res) => {
    try {
        const [appKey, appSecret] = await Promise.all([
            readSystemConfig('dingtalk_app_key'),
            readSystemConfig('dingtalk_app_secret')
        ]);
        if (!appKey || !appSecret) {
            return res.status(400).json({ ok: false, error: '请先保存 AppKey 和 AppSecret 再测试' });
        }
        // 测试前清缓存,确保是真实拿一次 token,不是命中前一次的成功缓存
        dingtalkNotify.clearCachedToken();
        try {
            await dingtalkNotify.getAccessToken(appKey, appSecret);
            res.json({ ok: true, message: '钉钉凭证验证通过,access_token 已成功获取' });
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            res.json({
                ok: false,
                error: cls.hint,
                errcode: cls.errcode,
                errmsg: cls.errmsg,
                reason: cls.reason
            });
        }
    } catch (err) {
        logger.error('POST /api/admin/dingtalk-config/test 失败:', err.message);
        res.status(500).json({ ok: false, error: err.message });
    }
});
// ==================== 域管理 API ====================

// 获取所有域 (需要登录)
app.get('/api/domains', authenticateToken, (req, res) => {
    // 只返回 active 状态的业务域（deprecated 的不显示）
    db.all("SELECT * FROM sys_domains WHERE status = 'active' ORDER BY code", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 添加域 (管理员)
app.post('/api/domains', authenticateToken, requireAdmin, (req, res) => {
    const { code, name, description } = req.body;
    if (!code || !name) return res.status(400).json({ error: "Code and Name are required" });

    const stmt = db.prepare("INSERT INTO sys_domains (code, name, description) VALUES (?, ?, ?)");
    stmt.run(code.toLowerCase(), name, description, function (err) {
        if (err) {
            if (err.message.includes('UNIQUE')) return res.status(400).json({ error: "域代码已存在" });
            return res.status(500).json({ error: err.message });
        }
        res.json({ id: this.lastID, message: "域添加成功" });
    });
    stmt.finalize();
});

// 更新域 (管理员) - 只允许修改名称、描述、状态，代码不可修改
app.put('/api/domains/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    const { name, description, status } = req.body;

    if (!name) return res.status(400).json({ error: "名称不能为空" });
    if (status && !['active', 'deprecated'].includes(status)) {
        return res.status(400).json({ error: "状态值无效" });
    }

    db.run(
        "UPDATE sys_domains SET name = ?, description = ?, status = ? WHERE id = ?",
        [name, description || '', status || 'active', id],
        function (err) {
            if (err) return res.status(500).json({ error: err.message });
            if (this.changes === 0) return res.status(404).json({ error: "域不存在" });
            res.json({ message: "域更新成功" });
        }
    );
});

// 删除域 (管理员)
app.delete('/api/domains/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    db.run("DELETE FROM sys_domains WHERE id = ?", [id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: "域已删除" });
    });
});

// ==================== 源系统管理 API ====================

// 获取所有源系统 (需要登录)
app.get('/api/source-systems', authenticateToken, (req, res) => {
    db.all("SELECT * FROM sys_source_systems ORDER BY code", [], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows);
    });
});

// 添加源系统 (管理员)
app.post('/api/source-systems', authenticateToken, requireAdmin, (req, res) => {
    const { code, name, description } = req.body;
    if (!code || !name) return res.status(400).json({ error: "Code and Name are required" });

    const stmt = db.prepare("INSERT INTO sys_source_systems (code, name, description, created_at) VALUES (?, ?, ?, datetime('now', 'localtime'))");
    stmt.run(code.toUpperCase(), name, description, function (err) {
        if (err) {
            if (err.message.includes('UNIQUE')) return res.status(400).json({ error: "系统代码已存在" });
            return res.status(500).json({ error: err.message });
        }
        res.json({ id: this.lastID, message: "源系统添加成功" });
    });
    stmt.finalize();
});

// 删除源系统 (管理员)
app.delete('/api/source-systems/:id', authenticateToken, requireAdmin, (req, res) => {
    const { id } = req.params;
    db.run("DELETE FROM sys_source_systems WHERE id = ?", [id], function (err) {
        if (err) return res.status(500).json({ error: err.message });
        res.json({ message: "源系统已删除" });
    });
});


// ==================== 全局错误处理中间件 ====================
// 404 处理 - 未匹配的路由
// ==================== 统计中心 API ====================

// 解析统计接口的时间范围参数：优先 start_date/end_date，其次 days，传 'all' 或缺失视为不限
// 注意：SQLite 数据用 datetime('now','localtime') 存北京时间字符串，
// 这里 days 转日期必须用本地时区格式化，否则北京时间凌晨 0-8 点会出现日期偏一天的偏差
function resolveStatsDateRange({ start_date, end_date, days }) {
    if (start_date && end_date) {
        return { startDate: start_date, endDate: end_date };
    }
    if (days && days !== 'all') {
        const n = parseInt(days, 10);
        if (Number.isFinite(n) && n > 0) {
            const fmt = (d) => d.toLocaleDateString('sv-SE', { timeZone: 'Asia/Shanghai' });
            const end = new Date();
            const start = new Date(Date.now() - n * 24 * 60 * 60 * 1000);
            return { startDate: fmt(start), endDate: fmt(end) };
        }
    }
    return { startDate: null, endDate: null };
}
// 方案：docs/local/统计中心/统计中心效率统计_方案_20260710_v1.0.md
// 从建单到最终归档，四业务模块（数据修正/数据开发/数据协作/系统迭代）分阶段耗时统计，评估处理效率。
// 阶段计算 + DB Loader + 聚合逻辑全部抽到 utils/efficiency-stats.js（依赖注入 dbAllAsync/dbGetAsync，
// 不碰全局 db），与独立验证脚本 scripts/verify-statistics-efficiency.js 共用同一份代码——
// 两边跑的是完全相同的查询 + 计算逻辑，端点这里只做"接参数、调 helper、拼响应"。
//
// 编码前置核实（方案要求，详见 utils/efficiency-stats.js 文件头注释 + 提交报告）：4 模块状态值全集/
// 历史表语义与方案映射表逐一核实，collab④收尾归档改用 archived_final_at（非方案原文 archived_at）、
// sys 改用 sys_issues 直接时间戳列（非方案原文 sys_issue_timeline），均为编码期核实后的修正。

// codex 审（统计中心轮 LOW-1）：days 严格校验——resolveStatsDateRange 对 days=abc/0/-1 会静默退化
//   为不限时间、days=30abc 被 parseInt 截成 30；效率统计两端点入口白名单校验（30|90|all），非法 400。
//   校验放端点侧不动 resolveStatsDateRange（老 /api/statistics/* 端点共用该函数，D3 不动老端点行为）。
const EFFICIENCY_ALLOWED_DAYS = new Set(['30', '90', 'all']);
function validateEfficiencyDays(req, res) {
    const d = req.query.days === undefined ? '90' : String(req.query.days);
    if (!EFFICIENCY_ALLOWED_DAYS.has(d)) {
        res.status(400).json({ error: `无效的时间范围：${d}（仅支持 30/90/all）`, code: 'INVALID_DAYS' });
        return null;
    }
    req.query.days = d;   // 归一化（含缺省补 90，与前端默认一致）
    return d;
}

// 6.7 效率统计聚合（四模块 阶段中位/均值/样本数 + 计数卡 + 总周期月度趋势）
app.get('/api/statistics/efficiency', authenticateToken, async (req, res) => {
    try {
        if (validateEfficiencyDays(req, res) === null) return;
        const { startDate, endDate } = resolveStatsDateRange(req.query);
        const nowIso = await efficiencyStats.getDbNowLocal(dbGetAsync);

        const moduleKeys = Object.keys(efficiencyStats.EFFICIENCY_MODULES);
        const perModuleRecords = {};
        for (const key of moduleKeys) {
            perModuleRecords[key] = await efficiencyStats.EFFICIENCY_LOADERS[key](dbAllAsync, startDate, endDate, nowIso);
        }

        const modules = moduleKeys.map((key) => efficiencyStats.summarizeModule(key, perModuleRecords[key]));
        const trend = efficiencyStats.buildTrend(perModuleRecords, moduleKeys);

        res.json({ days: req.query.days || '90', modules, trend });
    } catch (err) {
        logger.error('效率统计聚合查询失败:', err);
        res.status(500).json({ error: '查询失败' });
    }
});

// 6.8 效率统计明细下钻（单模块，逐单分阶段耗时）
app.get('/api/statistics/efficiency/detail', authenticateToken, async (req, res) => {
    try {
        if (validateEfficiencyDays(req, res) === null) return;
        const moduleKey = req.query.module;
        if (!efficiencyStats.EFFICIENCY_LOADERS[moduleKey]) {
            return res.status(400).json({ error: `无效的模块：${moduleKey}`, code: 'INVALID_MODULE' });
        }
        const { startDate, endDate } = resolveStatsDateRange(req.query);
        const nowIso = await efficiencyStats.getDbNowLocal(dbGetAsync);
        const records = await efficiencyStats.EFFICIENCY_LOADERS[moduleKey](dbAllAsync, startDate, endDate, nowIso);
        const meta = efficiencyStats.EFFICIENCY_MODULES[moduleKey];

        res.json({
            module: moduleKey,
            label: meta.label,
            stages: meta.stages,
            rows: records.map((r) => ({
                id: r.id,
                title: r.title,
                created_at: r.created_at,
                status: r.status,
                status_group: r.statusGroup,
                type: r.type,
                // loader 内部全程 raw 浮点（三段可加性不变量要求），round1 只在序列化出口做
                stage_hours: r.stageHours.map((v) => efficiencyStats.round1(v)),
                total_hours: efficiencyStats.round1(r.totalHours),
            })),
        });
    } catch (err) {
        logger.error('效率统计明细查询失败:', err);
        res.status(500).json({ error: '查询失败' });
    }
});

// ==================== 文档评论 API ====================

// 获取已审核的评论列表（公开）
app.get('/api/comments', (req, res) => {
    const { doc_filename, category } = req.query;

    let sql = `
        SELECT id, doc_filename, user_name, content, category,
               admin_reply, admin_reply_by, admin_reply_at, created_at
        FROM doc_comments
        WHERE status = 'approved'
    `;
    const params = [];

    if (doc_filename) {
        sql += ' AND doc_filename = ?';
        params.push(doc_filename);
    }
    if (category && category !== 'all') {
        sql += ' AND category = ?';
        params.push(category);
    }

    sql += ' ORDER BY created_at DESC';

    db.all(sql, params, (err, rows) => {
        if (err) {
            logger.error('获取评论失败:', err);
            return res.status(500).json({ error: '获取评论失败' });
        }
        res.json(rows);
    });
});

// 获取待审核评论列表（仅管理员）
app.get('/api/comments/pending', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    const sql = `
        SELECT id, doc_filename, user_id, user_name, content, category, status, created_at
        FROM doc_comments
        WHERE status = 'pending'
        ORDER BY created_at ASC
    `;

    db.all(sql, [], (err, rows) => {
        if (err) {
            logger.error('获取待审核评论失败:', err);
            return res.status(500).json({ error: '获取待审核评论失败' });
        }
        res.json(rows);
    });
});

// 获取所有评论（仅管理员，用于管理）
app.get('/api/comments/all', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    const { status } = req.query;
    let sql = `
        SELECT id, doc_filename, user_id, user_name, content, category, status,
               admin_reply, admin_reply_by, admin_reply_at, created_at
        FROM doc_comments
    `;
    const params = [];

    if (status && status !== 'all') {
        sql += ' WHERE status = ?';
        params.push(status);
    }

    sql += ' ORDER BY created_at DESC';

    db.all(sql, params, (err, rows) => {
        if (err) {
            logger.error('获取评论列表失败:', err);
            return res.status(500).json({ error: '获取评论列表失败' });
        }
        res.json(rows);
    });
});

// 提交评论（需登录）
app.post('/api/comments', authenticateToken, (req, res) => {
    const { doc_filename, content, category = 'general' } = req.body;

    if (!doc_filename || !content) {
        return res.status(400).json({ error: '文档路径和评论内容不能为空' });
    }

    if (content.length > 1000) {
        return res.status(400).json({ error: '评论内容不能超过1000字' });
    }

    const validCategories = ['general', 'feature', 'bug', 'experience'];
    if (!validCategories.includes(category)) {
        return res.status(400).json({ error: '无效的评论分类' });
    }

    const sql = `
        INSERT INTO doc_comments (doc_filename, user_id, user_name, content, category)
        VALUES (?, ?, ?, ?, ?)
    `;

    db.run(sql, [doc_filename, req.user.id, req.user.username, content, category], function(err) {
        if (err) {
            logger.error('提交评论失败:', err);
            return res.status(500).json({ error: '提交评论失败' });
        }

        logger.info(`用户 ${req.user.username} 提交了评论，待审核`);
        res.json({
            success: true,
            message: '评论提交成功，等待管理员审核',
            id: this.lastID
        });
    });
});

// 审核通过评论（仅管理员）
app.put('/api/comments/:id/approve', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    const { id } = req.params;

    db.run('UPDATE doc_comments SET status = ? WHERE id = ?', ['approved', id], function(err) {
        if (err) {
            logger.error('审核评论失败:', err);
            return res.status(500).json({ error: '审核失败' });
        }
        if (this.changes === 0) {
            return res.status(404).json({ error: '评论不存在' });
        }
        logger.info(`管理员 ${req.user.username} 审核通过评论 #${id}`);
        res.json({ success: true, message: '评论已通过审核' });
    });
});

// 审核拒绝评论（仅管理员）
app.put('/api/comments/:id/reject', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    const { id } = req.params;

    db.run('UPDATE doc_comments SET status = ? WHERE id = ?', ['rejected', id], function(err) {
        if (err) {
            logger.error('拒绝评论失败:', err);
            return res.status(500).json({ error: '操作失败' });
        }
        if (this.changes === 0) {
            return res.status(404).json({ error: '评论不存在' });
        }
        logger.info(`管理员 ${req.user.username} 拒绝评论 #${id}`);
        res.json({ success: true, message: '评论已拒绝' });
    });
});

// 回复评论（仅管理员）
app.put('/api/comments/:id/reply', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    const { id } = req.params;
    const { reply } = req.body;

    if (!reply || reply.trim() === '') {
        return res.status(400).json({ error: '回复内容不能为空' });
    }

    if (reply.length > 500) {
        return res.status(400).json({ error: '回复内容不能超过500字' });
    }

    const sql = `
        UPDATE doc_comments
        SET admin_reply = ?, admin_reply_by = ?, admin_reply_at = datetime('now', 'localtime')
        WHERE id = ?
    `;

    db.run(sql, [reply.trim(), req.user.username, id], function(err) {
        if (err) {
            logger.error('回复评论失败:', err);
            return res.status(500).json({ error: '回复失败' });
        }
        if (this.changes === 0) {
            return res.status(404).json({ error: '评论不存在' });
        }
        logger.info(`管理员 ${req.user.username} 回复评论 #${id}`);
        res.json({ success: true, message: '回复成功' });
    });
});

// 删除评论（仅管理员）
app.delete('/api/comments/:id', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    const { id } = req.params;

    db.run('DELETE FROM doc_comments WHERE id = ?', [id], function(err) {
        if (err) {
            logger.error('删除评论失败:', err);
            return res.status(500).json({ error: '删除失败' });
        }
        if (this.changes === 0) {
            return res.status(404).json({ error: '评论不存在' });
        }
        logger.info(`管理员 ${req.user.username} 删除评论 #${id}`);
        res.json({ success: true, message: '评论已删除' });
    });
});

// 获取待审核评论数量（仅管理员）
app.get('/api/comments/pending-count', authenticateToken, (req, res) => {
    if (req.user.role !== 'admin') {
        return res.status(403).json({ error: '权限不足' });
    }

    db.get('SELECT COUNT(*) as count FROM doc_comments WHERE status = ?', ['pending'], (err, row) => {
        if (err) {
            logger.error('获取待审核数量失败:', err);
            return res.status(500).json({ error: '查询失败' });
        }
        res.json({ count: row.count });
    });
});

// ==================== 需求跟踪 API（v1.74.0 升级：问题跟踪 → 需求跟踪）====================

// 获取需求列表（支持筛选）
app.get('/api/issues', authenticateToken, requireIssueSchemaReady, (req, res) => {
    // C5（方案 T5 + v1.1 §4.5）：筛选含 requester_dept（"系统自动"单独分组）+ data_domain（报表按域预过滤）；
    //   M-6 不采纳 keyword 改名，保留 search 命名。
    const { status, type, source, priority, assigned_to, requester_dept, data_domain, search, sort = 'updated_at', order = 'DESC' } = req.query;
    let sql = 'SELECT * FROM issues WHERE 1=1';
    const params = [];

    if (status) { sql += ' AND status = ?'; params.push(status); }
    if (type) { sql += ' AND type = ?'; params.push(type); }
    if (source) { sql += ' AND source = ?'; params.push(source); }
    if (priority) { sql += ' AND priority = ?'; params.push(priority); }
    if (assigned_to) { sql += ' AND assigned_to = ?'; params.push(assigned_to); }
    if (requester_dept) { sql += ' AND requester_dept = ?'; params.push(requester_dept); }
    if (data_domain) { sql += ' AND data_domain = ?'; params.push(data_domain); }
    if (search) { sql += ' AND (title LIKE ? OR description LIKE ? OR related_table LIKE ? OR oa_number LIKE ?)'; params.push(`%${search}%`, `%${search}%`, `%${search}%`, `%${search}%`); }

    // C5 bug 修复：删死引用 'progress'——C1 重建 issues 表已移除 progress 列，留在白名单会让
    //   sort=progress 生成 `ORDER BY progress` 触发 SQLite no such column 报 500。
    const allowedSort = ['id', 'priority', 'status', 'type', 'updated_at', 'created_at'];
    const sortCol = allowedSort.includes(sort) ? sort : 'updated_at';
    const sortOrder = order.toUpperCase() === 'ASC' ? 'ASC' : 'DESC';

    if (sortCol === 'priority') {
        sql += ` ORDER BY CASE priority WHEN 'P0' THEN 0 WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 ELSE 3 END ${sortOrder}, updated_at DESC`;
    } else if (sortCol === 'status') {
        sql += ` ORDER BY CASE status WHEN '待处理' THEN 0 WHEN '处理中' THEN 1 WHEN '待验证' THEN 2 ELSE 3 END ${sortOrder}, updated_at DESC`;
    } else {
        sql += ` ORDER BY ${sortCol} ${sortOrder}`;
    }

    db.all(sql, params, (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// 创建需求（C3：viewer 自录 assigned_to 可空 + 选填字段 + 落 history 首行 + 不内嵌通知）
//   H-1：任意登录用户可录（viewer 自录），assigned_to 可空；05 L-1：viewer 创建后端强制 P2
//   M-8：assigned_to_name 后端查 users 表填（不信任入参）；H-1：POST 不发钉钉（通知走 §2.8 notify endpoint）
app.post('/api/issues', authenticateToken, requireIssueSchemaReady, async (req, res) => {
    try {
        const {
            title, raw_requirement, description, type, source, priority,
            requester_dept, requester_name, requester_phone, oa_number, deadline,
            data_domain, acceptance_url, assigned_to, related_table, error_time
        } = req.body;

        if (!title || !title.trim()) return res.status(400).json({ error: '标题不能为空' });
        if (!type || !ISSUE_TYPES.includes(type)) return res.status(400).json({ error: '无效或缺失的需求类型' });
        if (source && !ISSUE_SOURCES.includes(source)) return res.status(400).json({ error: '无效的需求来源' });
        if (priority && !ISSUE_PRIORITIES.includes(priority)) return res.status(400).json({ error: '无效的优先级' });
        if (!requester_dept || !COLLAB_REQUESTER_DEPTS.includes(requester_dept)) return res.status(400).json({ error: '无效或缺失的业务方部门' });
        if (!requester_name || !requester_name.trim()) return res.status(400).json({ error: '业务方姓名不能为空' });
        // acceptance_url 选填：非空则须通过 sanitizeUrl（H-1 录入侧防线，与 builder 双层）。
        //   codex 10 L-1：落库用 sanitize 后的值（trim 后），不存原始值，避免两端空格致展示/比较不一致。
        let safeAcceptanceUrl = null;
        if (acceptance_url) {
            safeAcceptanceUrl = issueNotify.sanitizeUrl(acceptance_url);
            if (!safeAcceptanceUrl) {
                return res.status(400).json({ error: '预览/验收地址非法：仅支持 http/https 且不含特殊字符', code: 'INVALID_ACCEPTANCE_URL' });
            }
        }
        // data_domain 选填：空值落 NULL（05 M-1，展示侧 COALESCE 归"未分类"）
        const domainVal = (data_domain && String(data_domain).trim()) ? String(data_domain).trim() : null;
        // 05 L-1：viewer 创建后端强制 P2（防业务方自抬优先级）；非 viewer 用传入值，默认 P2
        const isViewer = req.user.role === 'viewer';
        const priorityVal = isViewer ? 'P2' : (priority || 'P2');

        // M-8：assigned_to 非空时后端查 users 表填 assigned_to_name（不信任前端入参）
        let assignedToId = null, assignedToName = null;
        if (assigned_to !== undefined && assigned_to !== null && assigned_to !== '') {
            if (isViewer) return res.status(403).json({ error: 'viewer 不能在录入时指派', code: 'VIEWER_CANNOT_ASSIGN' });
            const u = await dbGetAsync('SELECT id, display_name FROM users WHERE id = ?', [Number(assigned_to)]);
            if (!u) return res.status(400).json({ error: '指派目标用户不存在' });
            assignedToId = u.id; assignedToName = u.display_name;
        }

        const sql = `INSERT INTO issues
            (title, raw_requirement, description, type, source, data_domain, priority,
             requester_dept, requester_name, requester_phone, oa_number, deadline, acceptance_url,
             assigned_to, assigned_to_name, related_table, error_time, created_by, created_by_name)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`;
        // codex 10 M-1：INSERT issue + history 首行包事务（对齐 collab BEGIN IMMEDIATE 范式，无 mutex——
        //   POST 是新增行无"同行状态机并发"，仅需原子性）；history 失败回滚，避免无首行历史的孤儿 issue。
        let issueId;
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            const result = await dbRunAsync(sql, [
                title.trim(), raw_requirement || '', description || '', type, source || '业务方', domainVal, priorityVal,
                requester_dept, requester_name.trim(), requester_phone || null, oa_number || null, deadline || null, safeAcceptanceUrl,
                assignedToId, assignedToName, related_table || null, error_time || null,
                req.user.id, req.user.display_name || req.user.username
            ]);
            issueId = result.lastID;
            // 落 issue_status_history 首行（from=NULL, to=待处理），开发过程时间线起点
            await dbRunAsync(
                `INSERT INTO issue_status_history (issue_id, from_status, to_status, reason, operator_id, operator_name)
                 VALUES (?, NULL, '待处理', NULL, ?, ?)`,
                [issueId, req.user.id, req.user.display_name || req.user.username]
            );
            await dbRunAsync('COMMIT');
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            throw txErr;
        }

        logger.info(`用户 ${req.user.username} 创建需求 #${issueId}: ${title.trim()}`);
        res.json({ id: issueId });
    } catch (err) {
        logger.error('创建需求失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 获取需求详情（含评论）
app.get('/api/issues/:id', authenticateToken, requireIssueSchemaReady, (req, res) => {
    db.get('SELECT * FROM issues WHERE id = ?', [req.params.id], (err, issue) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!issue) return res.status(404).json({ error: '需求不存在' });

        db.all('SELECT * FROM issue_comments WHERE issue_id = ? ORDER BY created_at ASC', [req.params.id], (err2, comments) => {
            if (err2) return res.status(500).json({ error: err2.message });
            issue.comments = comments || [];
            // C6c（OP-1）：内联状态变更历史（倒序），供详情页"状态时间线"渲染——
            //   现 GET 只返 issue+comments 不含 history，详情页时间线无数据源；内联避免前端多一次请求。
            db.all(
                'SELECT id, from_status, to_status, reason, operator_id, operator_name, created_at FROM issue_status_history WHERE issue_id = ? ORDER BY id DESC',
                [req.params.id],
                (err3, history) => {
                    if (err3) return res.status(500).json({ error: err3.message });
                    issue.status_history = history || [];
                    res.json(issue);
                }
            );
        });
    });
});

// 编辑需求（C3：字段白名单更新 + preview_url→acceptance_url 过 sanitizeUrl；status/assign 走专用 endpoint）
// E1（建单人编辑权限，2026-07-23）：权限从中间件角色制（requirePublisherOrAdmin）改为 handler 内双通道——
//   manager（admin/publisher，保持既有语义：全状态可编辑）∨ 建单人本人（仅自己的单 + 非终态）。
//   编辑锁定态=已关闭/已拒绝（已暂缓/待验证等流转中状态仍可修录入信息）。viewer 建单人可编辑，
//   但 priority 字段变更丢弃（镜像 POST viewer 强制 P2 口径）。编辑成功记系统评论留痕
//   （is_system=1，与改派留痕同范式），UPDATE + 留痕同事务。
const ISSUE_EDIT_LOCKED_STATUSES = ['已关闭', '已拒绝'];
app.put('/api/issues/:id', authenticateToken, requireIssueSchemaReady, async (req, res) => {
    // H-4（codex E1 复审）：外层 try 兜底整个 handler——async handler 的未预期异常不被 Express 4
    //   同步机制接管，必须自兜为稳定 500（防未处理拒绝/请求悬挂）。内层缩进保持原级不重排（降 diff 噪音）。
    let transactionActive = false;   // L-2：事务活跃标志（COMMIT/ROLLBACK 后复位，catch 仅在活跃时回滚）
    try {
    const issueId = parseInt(req.params.id, 10);
    if (!Number.isInteger(issueId) || issueId <= 0) return res.status(400).json({ error: '无效的需求 ID' });
    // H-4：请求体防线——无 body/数组 body 在解构与字段处理前稳定 400
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
        return res.status(400).json({ error: '请求体格式错误', code: 'INVALID_BODY' });
    }
    const isManager = req.user.role === 'admin' || req.user.role === 'publisher';
    let row;
    try {
        row = await dbGetAsync('SELECT created_by, status FROM issues WHERE id = ?', [issueId]);
    } catch (e) { return res.status(500).json({ error: e.message }); }
    if (!row) return res.status(404).json({ error: '需求不存在' });
    const isCreator = Number(row.created_by) === Number(req.user.id) && Number(req.user.id) > 0;
    if (!isManager && !isCreator) return res.status(403).json({ error: '权限不足：仅发布者/管理员或建单人本人可编辑', code: 'NOT_AUTHORIZED_FOR_EDIT' });
    if (!isManager && ISSUE_EDIT_LOCKED_STATUSES.includes(row.status)) {
        return res.status(409).json({ error: `需求已${row.status === '已关闭' ? '关闭' : '拒绝'}，不可再编辑`, code: 'TERMINAL_STATE_LOCKED' });
    }

    const {
        title, raw_requirement, description, type, source, priority,
        requester_dept, requester_name, requester_phone, oa_number, deadline,
        data_domain, acceptance_url, related_table, error_time
    } = req.body;
    // M-2（codex E1 审）：字符串字段统一类型闸——trim/处理前拒非字符串 payload。handler 已 async 化，
    //   未捕获 throw 不再被 Express 同步兜底（请求会悬挂），类型闸在源头消除 trim 抛错面。
    //   type/source/priority/requester_dept 走 includes 白名单，非字符串天然不命中 → 既有 400，无需重复设闸。
    const strTypeGate = { title, raw_requirement, description, requester_name, requester_phone, oa_number, deadline, data_domain, acceptance_url, related_table, error_time };
    for (const [k, v] of Object.entries(strTypeGate)) {
        if (v !== undefined && v !== null && typeof v !== 'string') {
            return res.status(400).json({ error: `字段 ${k} 格式错误（须为字符串）`, code: 'INVALID_FIELD_TYPE' });
        }
    }
    // H-4（codex E1 复审）：title/requester_name 走 trim 必填路径，显式拒 null——类型闸豁免 null 是给
    //   可空字段（deadline/oa_number 等）保留"传 null 清空"语义，必填字段不适用该豁免。
    if (title === null) return res.status(400).json({ error: '标题不能为空' });
    if (requester_name === null) return res.status(400).json({ error: '业务方姓名不能为空' });
    const fields = [];
    const values = [];
    const changedLabels = [];   // E1 留痕：变更字段中文清单
    const ignoredFields = [];   // M-3（codex E1 审）：被丢弃字段显性化回传（ignored_fields），接口不假装全量生效
    const pushField = (sqlFrag, value, label) => { fields.push(sqlFrag); values.push(value); changedLabels.push(label); };

    if (title !== undefined) { if (!title.trim()) return res.status(400).json({ error: '标题不能为空' }); pushField('title = ?', title.trim(), '标题'); }
    if (raw_requirement !== undefined) { pushField('raw_requirement = ?', raw_requirement || '', '原始诉求'); }
    if (description !== undefined) { pushField('description = ?', description, '需求描述'); }
    if (type !== undefined) { if (!ISSUE_TYPES.includes(type)) return res.status(400).json({ error: '无效的需求类型' }); pushField('type = ?', type, '需求类型'); }
    if (source !== undefined) { if (!ISSUE_SOURCES.includes(source)) return res.status(400).json({ error: '无效的需求来源' }); pushField('source = ?', source, '需求来源'); }
    if (priority !== undefined) {
        // E1：viewer 的优先级由系统管理（POST 强制 P2 同口径），变更丢弃并经 ignored_fields 显性化
        //   （不 403——前端 disabled 的 select 仍随表单提交 priority，硬拒会打断 viewer 正常编辑流）
        if (req.user.role !== 'viewer') {
            if (!ISSUE_PRIORITIES.includes(priority)) return res.status(400).json({ error: '无效的优先级' });
            pushField('priority = ?', priority, '优先级');
        } else {
            ignoredFields.push('priority');
        }
    }
    if (requester_dept !== undefined) { if (!COLLAB_REQUESTER_DEPTS.includes(requester_dept)) return res.status(400).json({ error: '无效的业务方部门' }); pushField('requester_dept = ?', requester_dept, '业务方部门'); }
    if (requester_name !== undefined) { if (!requester_name.trim()) return res.status(400).json({ error: '业务方姓名不能为空' }); pushField('requester_name = ?', requester_name.trim(), '业务方姓名'); }
    if (requester_phone !== undefined) { pushField('requester_phone = ?', requester_phone || null, '联系电话'); }
    if (oa_number !== undefined) { pushField('oa_number = ?', oa_number || null, 'OA单号'); }
    if (deadline !== undefined) { pushField('deadline = ?', deadline || null, '期望完成时间'); }
    if (data_domain !== undefined) { pushField('data_domain = ?', (data_domain && String(data_domain).trim()) ? String(data_domain).trim() : null, '数据域'); }
    if (acceptance_url !== undefined) {
        let safeUrl = null;
        if (acceptance_url) {
            safeUrl = issueNotify.sanitizeUrl(acceptance_url);  // codex 10 L-1：落 sanitize 后的值
            if (!safeUrl) return res.status(400).json({ error: '预览/验收地址非法：仅支持 http/https 且不含特殊字符', code: 'INVALID_ACCEPTANCE_URL' });
        }
        pushField('acceptance_url = ?', safeUrl, '预览/验收地址');
    }
    if (related_table !== undefined) { pushField('related_table = ?', related_table || null, '相关表'); }
    if (error_time !== undefined) { pushField('error_time = ?', error_time || null, '异常时间'); }

    if (fields.length === 0) return res.status(400).json({ error: '无更新字段' });
    fields.push("updated_at = datetime('now','localtime')");
    values.push(issueId);

    // 状态机 UPDATE 三件套：建单人通道 WHERE 带非终态 + created_by 复校守卫（M-1：闭 TOCTOU——权限检查
    //   →UPDATE 间被关闭/拒绝或建单人变更则 0 changes 阻断）+ changes 检查 + 失败回滚阻断；
    //   manager 通道保持既有"全状态可编辑"语义不加守卫。
    const whereGuard = isManager
        ? 'WHERE id = ?'
        : `WHERE id = ? AND created_by = ? AND status NOT IN ('已关闭', '已拒绝')`;
    if (!isManager) values.push(Number(req.user.id));   // M-1：created_by 复校参数
    try {
        // H-2（codex E1 审）+ L-2（复审）：仅本请求成功 BEGIN 后才允许 ROLLBACK（防误滚共享连接上
        //   他人事务）；COMMIT/显式 ROLLBACK 后立即复位，catch 仅在事务仍活跃时回滚。
        await dbRunAsync('BEGIN IMMEDIATE');
        transactionActive = true;
        const result = await dbRunAsync(`UPDATE issues SET ${fields.join(', ')} ${whereGuard}`, values);
        if (!result || result.changes === 0) {
            await dbRunAsync('ROLLBACK');
            transactionActive = false;
            return isManager
                ? res.status(404).json({ error: '需求不存在' })
                : res.status(409).json({ error: '需求状态或归属已变化，编辑未生效，请刷新查看', code: 'EDIT_NOT_APPLIED' });   // L-3：0 changes 三因（终态/被删/归属变）不假定原因
        }
        // 系统评论留痕（固定 user_name='系统'，user_id 记操作者，is_system=1——与改派系统评论同范式）
        const operator = req.user.display_name || req.user.username;
        await dbRunAsync(
            `INSERT INTO issue_comments (issue_id, user_id, user_name, content, is_system)
             VALUES (?, ?, '系统', ?, 1)`,
            [issueId, Number(req.user.id), `${operator} 编辑了需求录入信息：${changedLabels.join('、')}`]
        );
        await dbRunAsync('COMMIT');
        transactionActive = false;   // L-2：事务已结束，后续任何异常不再触发回滚
        return res.json({ updated: result.changes, ...(ignoredFields.length ? { ignored_fields: ignoredFields } : {}) });
    } catch (txErr) {
        if (transactionActive) { try { await dbRunAsync('ROLLBACK'); } catch (_) {} transactionActive = false; }   // H-2/L-2
        return res.status(500).json({ error: txErr.message });
    }
    } catch (unexpected) {
        // H-4：未预期异常兜底（解构/校验层等 try 外 throw）——稳定 500 不悬挂；事务活跃则先回滚
        if (transactionActive) { try { await dbRunAsync('ROLLBACK'); } catch (_) {} transactionActive = false; }   // L-4（三轮审）：与内层 catch 收尾一致
        if (!res.headersSent) return res.status(500).json({ error: unexpected.message });
    }
});

// 状态流转
// 状态流转（C4：6 态状态机 + 双层权限 + reason 条件必填 + closed_at 处理 + UPDATE/history 同事务）
//   权限（§1.6）：被指派人(user)只能 待处理↔处理中↔待验证 三态间流转（接手/完成/验证退回）；
//                 终态决策（已关闭/已暂缓/已拒绝）和激活（已暂缓→待处理）仅 admin。
//   中间件 requireNonViewer 挡 viewer，admin/publisher/user 细分在 handler 内做。
app.put('/api/issues/:id/status', authenticateToken, requireIssueSchemaReady, requireNonViewer, async (req, res) => {
    const id = req.params.id;
    try {
        const { status, last_transition_reason } = req.body;
        if (!status || !ISSUE_STATUSES.includes(status)) return res.status(400).json({ error: '无效的状态' });

        const issue = await dbGetAsync('SELECT id, status, assigned_to, type FROM issues WHERE id = ?', [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });
        const fromStatus = issue.status;

        // ① 状态机转换合法性（放行闸门）
        const allowed = ISSUE_STATUS_TRANSITIONS[fromStatus];
        if (!allowed || !allowed.includes(status)) {
            return res.status(400).json({ error: `不能从「${fromStatus}」转为「${status}」`, code: 'INVALID_TRANSITION' });
        }

        // ② 操作主体权限（§1.6）
        const isAdmin = req.user.role === 'admin';
        const isAssignee = issue.assigned_to && Number(issue.assigned_to) === Number(req.user.id);
        // 被指派人可做的转换：仅 待处理/待验证/已关闭→处理中（接手/退回回退）、处理中→待验证（完成）
        const ASSIGNEE_ALLOWED_TARGETS = ['处理中', '待验证'];
        if (!isAdmin) {
            // 终态决策 + 激活仅 admin
            if (['已关闭', '已暂缓', '已拒绝', '待处理'].includes(status)) {
                return res.status(403).json({ error: `「${status}」仅管理员可操作`, code: 'ADMIN_ONLY_TRANSITION' });
            }
            // 非 admin 走"被指派人"路径：必须是本人 + 目标在被指派人可做集合
            if (!isAssignee || !ASSIGNEE_ALLOWED_TARGETS.includes(status)) {
                return res.status(403).json({ error: '只有被指派人或管理员可推进此状态', code: 'NOT_ASSIGNEE' });
            }
        }

        // ③ reason 条件必填（§2.3）：进入 已关闭/已暂缓/已拒绝 必填；待验证→处理中（退回）必填；
        //    正常推进（待处理/已关闭→处理中=接手/重开、处理中→待验证）不强制（§0.8 L-3 空 reason 不当异常）。
        // codex 12 M-2：先类型归一（非字符串当空，防 .trim 报错 500）+ 长度校验提到分支外（非必填超长也拦）。
        const reason = (typeof last_transition_reason === 'string' ? last_transition_reason.trim() : '');
        if (reason.length > 500) return res.status(400).json({ error: '原因/说明不超过 500 字', code: 'REASON_TOO_LONG' });
        const isReturnToProcessing = (status === '处理中' && fromStatus === '待验证');  // 退回（靠 from 区分，非首次接手/重开）
        const reasonRequired = ['已关闭', '已暂缓', '已拒绝'].includes(status) || isReturnToProcessing;
        if (reasonRequired && !reason) {
            const label = status === '已关闭' ? '完成说明（实际交付了什么/验收依据）' : '变更原因';
            return res.status(400).json({ error: `转为「${status}」必须填写${label}`, code: 'REASON_REQUIRED' });
        }
        const reasonVal = reason || null;

        // ④ closed_at 处理（§2.3 总表，已拒绝也落=用户拍板对齐方案）：
        //    进入 已关闭/已拒绝 → now；进入 处理中（含重开/退回/接手）/ 待处理（激活）→ 清 NULL；进入 已暂缓 → 不动（保持 NULL）
        let closedAtSql;
        if (status === '已关闭' || status === '已拒绝') closedAtSql = "datetime('now','localtime')";
        else if (status === '处理中' || status === '待处理') closedAtSql = 'NULL';
        else closedAtSql = 'closed_at';  // 已暂缓：保持原值（本就 NULL）

        // ⑤ 重开重置业务方完成通知字段（§0.6 M-2）：已关闭→处理中（重开）时清 requester_notify_*
        const isReopen = (status === '处理中' && fromStatus === '已关闭');
        const reopenResetSql = isReopen
            ? `, requester_notify_status='not_sent', requester_notified_at=NULL, requester_notify_message_key=NULL, requester_notify_error=NULL, requester_read_at=NULL`
            : '';

        // ⑥ 模型硬闸门占位（v1.1 §2.3）：type='看板/报表需求' 且进入处理中时校验关联模型——
        //    ensureReportModelGate + issue_models 表属第二段 C9，第一段 v1.74.0 不实现，C9 在此事务内补调用。

        // ⑦ UPDATE + history INSERT 同事务（对齐 collab 裸 BEGIN IMMEDIATE 范式，server.js:13393；不套 exporter mutex——
        //    issue 单行状态转移，双条件 UPDATE 守卫 + changes 检查已足够防并发重复推进，无跨行副作用）
        // codex 12 H-1：非 admin 的 UPDATE 额外守卫 assigned_to=req.user.id——堵"读到自己是负责人后被 admin 改派、
        //   原负责人仍能推进"的竞态（权限校验在事务外，守卫把 assigned_to 纳入并发不变量）。
        const assigneeGuardSql = isAdmin ? '' : ' AND assigned_to = ?';
        const updParams = isAdmin
            ? [status, reasonVal, id, fromStatus]
            : [status, reasonVal, id, fromStatus, req.user.id];
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            // 双条件 UPDATE 守卫（MEMORY 状态机三件套）：WHERE id + status=旧状态（+非admin时 assigned_to），防 SELECT 与 UPDATE 间被并发改
            const upd = await dbRunAsync(
                `UPDATE issues SET status = ?, last_transition_reason = ?,
                        closed_at = ${closedAtSql}${reopenResetSql},
                        updated_at = datetime('now','localtime')
                  WHERE id = ? AND status = ?${assigneeGuardSql}`,
                updParams
            );
            if (!upd || upd.changes !== 1) {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({ error: '需求状态或负责人已变更，请刷新重试', code: 'CONCURRENT_STATE_CHANGE' });
            }
            // history INSERT（append-only，from→to + 本次 reason + operator=req.user）
            await dbRunAsync(
                `INSERT INTO issue_status_history (issue_id, from_status, to_status, reason, operator_id, operator_name)
                 VALUES (?, ?, ?, ?, ?, ?)`,
                [id, fromStatus, status, reasonVal, req.user.id, req.user.display_name || req.user.username]
            );
            await dbRunAsync('COMMIT');
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            throw txErr;
        }

        logger.info(`用户 ${req.user.username} 将需求 #${id} 状态 ${fromStatus}→${status}`);
        res.json({ message: '状态已更新', status });
    } catch (err) {
        logger.error('状态流转失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 指派 / 改派（C3 H-1+H-3：只更新负责人 + 写 pending_reassign_*，不内嵌通知；通知走 §2.8 notify-reassign）
//   M-8：assigned_to_name 后端查 users 表填，不信任入参；改派时记录"原→新"供 notify-reassign 读取
// v1.75.0 C2 改人守卫（方案 §4 C2 + 编码前真相核实修正 + codex 39 审 H-1/M-1/L-1）：
//   现有 endpoint 不支持取消指派（传 null→400）+ 首派前 notify 必 not_sent，故四象限只 3 个分支可达——
//   ① 首派（null→非空，notify 必 not_sent）/ ② 改派（非空→非空）/ ③ 未变（相同 id，下方已拦）。
//   守卫边界（用户拍板）：仅当 notify_status='sent'（已成功通知开发后又改人）才走"重置链路"——
//   重置开发侧 notify_* + 清 pending_reassign + 写 is_system 系统评论（这是 notify-reassign 覆盖不到的
//   "通知后反悔改人"缺口）；notify_status 非 sent（not_sent/failed，还没成功通知就改人）→ 维持现有写
//   pending_reassign 逻辑不动（pending 锚点照常给 notify-reassign 用）。两路按 notify_status 分流，不冲突。
// codex 39 审修订（用户全按）：
//   H-1：requireIssueV1750SchemaReady **不挂路由级**（否则迁移失败时首派/未通知改派/未变这些不写 is_system
//        的既有路径也被挡 503，扩大故障面）——下沉到 reset 分支内判定，只有真要写 is_system 才检查 readiness。
//   M-1/L-1：脏状态归一化——hasRealAssignee 用 Number(assigned_to)>0（排除 NULL/0 占位，对齐 collab
//        developer_id>0 范式）；脏状态"无真实负责人却 notify=sent"（!hasRealAssignee && wasNotified）也纳入
//        重置链路顺手清理（方案 §8 约束②显式兜底，不交给实现自行猜测）。
app.put('/api/issues/:id/assign', authenticateToken, requireIssueSchemaReady, requirePublisherOrAdmin, async (req, res) => {
    const id = req.params.id;
    try {
        const { assigned_to } = req.body;
        // 不支持取消指派（传 null 拒绝）——取消指派无业务场景，且会让 pending_reassign 语义混乱
        // （方案四象限"非空→null 取消指派""null→null 空转"在此被 400 拦截，endpoint 层不可达，不实现这两分支）
        if (assigned_to === undefined || assigned_to === null || assigned_to === '') {
            return res.status(400).json({ error: '必须指定被指派人', code: 'ASSIGN_TARGET_REQUIRED' });
        }
        // v1.75.0 C2：多读 notify_status（判"已通知后改人"）；read_at/notified_at 等随重置一起清
        const issue = await dbGetAsync('SELECT id, assigned_to, assigned_to_name, notify_status FROM issues WHERE id = ?', [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });

        const u = await dbGetAsync('SELECT id, display_name FROM users WHERE id = ?', [Number(assigned_to)]);
        if (!u) return res.status(400).json({ error: '指派目标用户不存在' });

        // ③ 未变（相同 id）→ 幂等不重复写（可达分支之一）。注意用 hasRealAssignee 口径避免 0 占位误判。
        const hasRealAssignee = Number(issue.assigned_to) > 0;        // L-1：排除 NULL/0 占位，0 非合法 user_id
        if (hasRealAssignee && Number(issue.assigned_to) === u.id) {
            return res.json({ updated: 0, message: '负责人未变化' });
        }

        // v1.75.0 C2 分流（codex 39 M-1/L-1 修订）：reset 链路触发条件 = 已成功通知过（notify_status='sent'）
        //   且（正常改派 hasRealAssignee=true，或脏状态：无真实负责人却 notify=sent）。即只要"已通知 + 负责人将变"
        //   就重置——hasRealAssignee 时是正常"通知后改人"，!hasRealAssignee 时是脏状态（assigned_to 空/0 但已 sent，
        //   §8 约束②显式兜底纳入重置清理，使其回到干净态）。两种都需重置 notify_*，统一走 reset 链路。
        const wasNotified = issue.notify_status === 'sent';           // 已成功通知开发过
        const needResetGuard = wasNotified;                           // 已通知 + 负责人将变（未变已在上方拦截）→ 必重置

        if (needResetGuard) {
            // ── 重置链路：重置开发侧 notify_* + 清 pending_reassign + 写系统评论（同一事务）──
            //   字段隔离：只清开发侧 notify_*（notify_status/notified_at/notify_message_key/read_at/notify_error）；
            //   业务方 requester_notify_* 绝不碰（物理隔离）。重置后新负责人回到"未通知"态，admin 需重新点通知。
            // H-1：reset 链路要写 issue_comments.is_system，此处才检查 v1.75.0 readiness（下沉，不挡其他分支）。
            if (ISSUE_V1750_SCHEMA_STATE.error || !ISSUE_V1750_SCHEMA_STATE.ready) {
                return res.status(503).json({
                    error: '需求跟踪 v1.75.0 优化功能（改人留痕）暂不可用：新增字段未就绪，请稍后重试或联系管理员',
                    detail: ISSUE_V1750_SCHEMA_STATE.error || 'initializing',
                    code: 'ISSUE_V1750_SCHEMA_NOT_READY'
                });
            }
            const fromLabel = hasRealAssignee ? (issue.assigned_to_name || '未知') : '未指派';
            const sysComment = `🔄【系统】负责人由「${fromLabel}」改为「${u.display_name}」，原通知已失效，请重新通知新负责人。`;
            await dbRunAsync('BEGIN IMMEDIATE');
            try {
                await dbRunAsync(
                    `UPDATE issues SET assigned_to = ?, assigned_to_name = ?,
                            notify_status = 'not_sent', notified_at = NULL, notify_message_key = NULL,
                            read_at = NULL, notify_error = NULL,
                            pending_reassign_from_id = NULL, pending_reassign_from_name = NULL,
                            pending_reassign_to_id = NULL, pending_reassign_to_name = NULL,
                            reassigned_at = datetime('now','localtime'),
                            updated_at = datetime('now','localtime')
                     WHERE id = ?`,
                    [u.id, u.display_name, id]
                );
                // 系统评论固定 user_name='系统'（前端展示用），user_id 记操作者便于追溯；is_system=1 是判别字段（复审 low-1 注释补充）
                await dbRunAsync(
                    `INSERT INTO issue_comments (issue_id, user_id, user_name, content, is_system)
                     VALUES (?, ?, '系统', ?, 1)`,
                    [id, Number(req.user.id), sysComment]
                );
                await dbRunAsync('COMMIT');
            } catch (txErr) {
                try { await dbRunAsync('ROLLBACK'); } catch (_) {}
                throw txErr;
            }
            logger.info(`用户 ${req.user.username} 改派需求 #${id} 给 ${u.display_name}（原 ${fromLabel}，已通知→重置通知态 + 系统评论留痕${hasRealAssignee ? '' : '；⚠️脏状态兜底：原无真实负责人却 notify=sent'}）`);
            return res.json({ updated: 1, assigned_to: u.id, assigned_to_name: u.display_name, notify_reset: true });
        }

        // ① 首派（null→非空，notify 必 not_sent）/ ② 改派但未通知（not_sent/failed）→ 维持现有 pending_reassign 写入逻辑
        // ⚠️ 语义（codex 10 M-3）：pending_reassign_* 是**单字段覆盖式**，记录"最近一次改派的原→新"。
        //   若 admin 未点 notify-reassign 就连续改派（A→B→C），from 会被覆盖为 B、to=C，通知时只通知 B→C，
        //   A 不会收到"已转交"。这是**有意取舍**——未通知前的连续改派视为中间跳未生效，只通知最后有效负责人。
        //   内网 ≤10 人手动场景下合理（admin 通常指派后即通知）；前端文案需明确此行为（C6 待办）。
        //   若未来需通知所有曾被移出者，应改 append-only reassign log（C5/C6 扩展，本期不做）。
        await dbRunAsync(
            `UPDATE issues SET assigned_to = ?, assigned_to_name = ?,
                    pending_reassign_from_id = ?, pending_reassign_from_name = ?,
                    pending_reassign_to_id = ?, pending_reassign_to_name = ?,
                    reassigned_at = datetime('now','localtime'),
                    updated_at = datetime('now','localtime')
             WHERE id = ?`,
            [u.id, u.display_name,
             // L-1：hasRealAssignee 归一化——0 占位/NULL 都写 null，from_id 不落 0 脏值（首派 from 为空亦走此）
             hasRealAssignee ? issue.assigned_to : null, hasRealAssignee ? (issue.assigned_to_name || null) : null,
             u.id, u.display_name,
             id]
        );
        logger.info(`用户 ${req.user.username} 指派需求 #${id} 给 ${u.display_name}（原 ${issue.assigned_to_name || '无'}）`);
        res.json({ updated: 1, assigned_to: u.id, assigned_to_name: u.display_name });
    } catch (err) {
        logger.error('指派需求失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// progress endpoint 已删除（C3：进度条管理被移除，方案 §0.5.5 删进度条；不再用 progress 字段）

// 删除需求（C3：显式删子表——对齐 collab DELETE 范式，M-9 偏离落地。
//   本项目未开 PRAGMA foreign_keys=ON，ON DELETE CASCADE 不自动生效，故按 collab 既有做法逐表删，
//   覆盖 issue_comments / issue_attachments / issue_status_history 三张子表 + 物理附件清理。）
app.delete('/api/issues/:id', authenticateToken, requireIssueSchemaReady, requireAdmin, async (req, res) => {
    const id = req.params.id;
    try {
        const issue = await dbGetAsync('SELECT id FROM issues WHERE id = ?', [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });

        // codex 10 M-2：4 表删除包事务，避免半删状态（先子表后主表，对齐 collab FK CASCADE 未生效手动删范式）
        // codex 11 复审 L-1：SELECT file_name 移入事务内（删子表前），使附件清单与实际删除行处同一写事务窗口，
        //   闭合"读清单后、获写锁前并发新增附件→孤儿物理文件"的极端边界。
        let result, atts = [];
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            atts = await dbAllAsync('SELECT file_name FROM issue_attachments WHERE issue_id = ?', [id]);
            await dbRunAsync('DELETE FROM issue_status_history WHERE issue_id = ?', [id]);
            await dbRunAsync('DELETE FROM issue_attachments WHERE issue_id = ?', [id]);
            await dbRunAsync('DELETE FROM issue_comments WHERE issue_id = ?', [id]);
            result = await dbRunAsync('DELETE FROM issues WHERE id = ?', [id]);
            if (!result || result.changes === 0) {
                await dbRunAsync('ROLLBACK');
                return res.status(404).json({ error: '需求不存在' });
            }
            await dbRunAsync('COMMIT');
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            throw txErr;
        }

        // 物理附件清理（事务提交后做，最佳努力——失败只 warn 不阻断 DB 一致性；走 ALLOWED_FILE_DIRS 白名单）
        for (const a of atts) {
            try { safeDeleteFileSync(a.file_name, UPLOAD_DIR); }
            catch (e) { logger.warn(`[issue-delete] 需求 #${id} 附件物理删除失败 ${a.file_name}：${e.message}`); }
        }

        logger.info(`管理员 ${req.user.username} 删除需求 #${id}（含 ${atts.length} 个附件）`);
        res.json({ deleted: result.changes });
    } catch (err) {
        logger.error('删除需求失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 获取评论列表
app.get('/api/issues/:id/comments', authenticateToken, requireIssueSchemaReady, (req, res) => {
    db.all('SELECT * FROM issue_comments WHERE issue_id = ? ORDER BY created_at ASC', [req.params.id], (err, rows) => {
        if (err) return res.status(500).json({ error: err.message });
        res.json(rows || []);
    });
});

// ── C4a：录入附件 endpoint（v1.0.5 方案 §1.3a / §4.1）──────────────────────────
// 先行后传：POST /api/issues 先建 issue（纯 JSON），再调本子接口补传附件（无"创建前上传"）。
// 权限（用户拍板 viewer 例外）：不挂 requireNonViewer——viewer 可给「自己创建」的 issue 传录入附件
//   （对齐方案 §4 viewer 权限矩阵"可上传自己录入时附件"）；非 viewer 角色对任意 issue 放行。
// 复用 collab 范式：issueUpload(multer 实例) + multer-error→JSON 包装(对齐 server.js multer 错误中间件)
//   + cleanupPendingFiles(collabSubmitHelpers) + isPathSafe/safeDeleteFileSync(白名单)。
// GET 列表 / 上传 / 详情页下载（走静态服务 /uploads/issues/<名>）三件套。
// 可见性（codex C4a M-1 自核降级）：附件列表继承 issue 模块「内部透明」既定口径——
//   GET /api/issues/:id（详情含 comments）+ GET /api/issues（列表）均无 viewer 归属 ACL，
//   任意登录用户可见（内部工具，需求对团队透明）。附件读跟齐此口径，不单独加读 ACL，
//   避免「详情/评论能看、附件看不了」的割裂；viewer 归属仅约束写（上传，见 POST），读透明。
app.get('/api/issues/:id/attachments', authenticateToken, requireIssueSchemaReady, (req, res) => {
    // id 正整数校验（codex C4a L-2：与 POST 一致，区分"参数错误"vs"空列表"）
    if (!/^[1-9]\d*$/.test(req.params.id)) {
        return res.status(400).json({ error: 'id 必须是正整数' });
    }
    db.all(
        'SELECT id, issue_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name, created_at FROM issue_attachments WHERE issue_id = ? ORDER BY created_at ASC',
        [req.params.id],
        (err, rows) => {
            if (err) return res.status(500).json({ error: err.message });
            res.json(rows || []);
        }
    );
});

// 上传录入附件：multipart/form-data，field 名 'files'（单文件，前端逐个传）
app.post('/api/issues/:id/attachments', authenticateToken, requireIssueSchemaReady,
    // id 严格正整数校验（codex C4a H-1）——必须在 multer **之前**：multer 是前置中间件，destination
    //   用 req.params.id 拼 _pending 路径，若不先拦非法 id（含 ../分隔符/超长），文件会在落盘阶段
    //   写入非预期路径，等进 handler 校验时已落盘。前置拦截把路径约束放到落盘之前（纵深防御）。
    (req, res, next) => {
        if (!/^[1-9]\d*$/.test(req.params.id)) {
            return res.status(400).json({ error: 'id 必须是正整数' });
        }
        next();
    },
    // multer 错误捕获（对齐 collab submit 范式）——multer 前置中间件抛的 MulterError 走 Express
    //   error flow，handler 内 try/catch 接不到，故手动 invoke 并清理已落盘 pending 文件。
    (req, res, next) => {
        issueUpload.array('files', 1)(req, res, (err) => {
            if (!err) return next();
            const isMulterErr = err && err.name === 'MulterError';
            const code = isMulterErr ? err.code : 'UPLOAD_ERROR';
            try { collabSubmitHelpers.cleanupPendingFiles(req.files, logger); } catch (_) { /* ignore */ }
            logger.warn(`[issue-attach] multer error: code=${code} msg=${err.message}`);
            return res.status(400).json({
                error: '上传文件失败',
                code,
                detail: isMulterErr ? err.message : (err.message || '上传过程异常'),
            });
        });
    },
    async (req, res) => {
        const idStr = req.params.id;
        // best-effort 删空 _pending/{id}/ 子目录（codex C4a L-1：避免空目录长期积累污染人工排查）。
        //   rmdir 仅删空目录，非空/不存在/失败一律忽略——不影响主流程。失败/成功路径都调一次。
        const rmPendingDirIfEmpty = () => {
            if (!/^[1-9]\d*$/.test(String(idStr))) return;
            try { fs.rmdirSync(path.join(ISSUE_PENDING_BASE, String(idStr))); } catch (_) { /* 非空或不存在，忽略 */ }
        };
        const cleanupPending = () => {
            try { collabSubmitHelpers.cleanupPendingFiles(req.files, logger); } catch (_) { /* ignore */ }
            rmPendingDirIfEmpty();
        };

        // id 严格正则（对齐 collab submit M1；防 req.params.id 裸入 SQL 的类型错配盲区；
        //   与前置 multer id 校验中间件双保险——本层兜底，理论上不会命中）
        if (!/^[1-9]\d*$/.test(idStr)) {
            cleanupPending();
            return res.status(400).json({ error: 'id 必须是正整数' });
        }
        const id = parseInt(idStr, 10);

        // multer 单文件：req.files 为数组（field 'files'），取第一个；无文件 → 400
        const file = Array.isArray(req.files) && req.files.length > 0 ? req.files[0] : null;
        if (!file) {
            cleanupPending();
            return res.status(400).json({ error: '未收到上传文件（field 名应为 files）', code: 'NO_FILE' });
        }

        try {
            // 先行后传 + viewer 例外：查 issue 存在 + created_by（viewer 仅能传自己创建的 issue）
            const issue = await dbGetAsync('SELECT id, created_by FROM issues WHERE id = ?', [id]);
            if (!issue) {
                cleanupPending();
                return res.status(404).json({ error: '需求不存在' });
            }
            const uploaderId = Number(req.user.id);
            if (!Number.isSafeInteger(uploaderId)) {
                cleanupPending();
                return res.status(400).json({ error: '上传人身份异常', code: 'INVALID_UPLOADER' });
            }
            if (req.user.role === 'viewer' && Number(issue.created_by) !== uploaderId) {
                cleanupPending();
                return res.status(403).json({ error: '只能为自己创建的需求上传附件', code: 'VIEWER_NOT_OWNER' });
            }

            // 物理落盘：_pending/{id}/<multer名> → uploads/issues/<multer名>（平铺 issues/ 子目录，不照搬 collab 版本化命名）
            //   file.filename 已含 ts+rand 防重名（issueStorage filename callback），直接复用作正式名。
            // M-2 固有窗口（codex C4a，最佳努力边界）：rename 成功后、INSERT 完成前若进程崩溃，DB 无记录
            //   但正式目录留孤儿文件。文件系统 rename 与 SQLite INSERT 无法组成真正原子事务，内网低并发
            //   下概率极低，不引入复杂事务化文件管理；靠 [collab-integrity] 巡检扩展覆盖 uploads/issues/
            //   做兜底（见 TODO：扩展启动期 integrity 巡检 orphan_file 扫描范围到 issues 目录）。
            const finalName = file.filename;
            const finalPath = path.join(ISSUE_UPLOAD_BASE, finalName);
            const relPath = path.join('issues', finalName).replace(/\\/g, '/'); // 入库相对路径，统一 / 分隔
            try {
                fs.renameSync(file.path, finalPath);
                rmPendingDirIfEmpty(); // L-1：rename 后 _pending/{id}/ 已空，顺手清空目录
            } catch (renameErr) {
                logger.error(`[issue-attach] 需求 #${id} 文件移动失败: ${renameErr.message}`);
                cleanupPending();
                return res.status(500).json({ error: '附件文件移动失败', code: 'FILE_MOVE_FAILED' });
            }

            // INSERT issue_attachments；uploaded_by 用 Number 归一化（不抄 comments 裸落库），
            //   uploaded_by_name 取 display_name||username；file_size/mime_type 防 undefined → ?? null。
            const uploaderName = req.user.display_name || req.user.username || `user#${uploaderId}`;
            const fileSize = (typeof file.size === 'number') ? file.size : null;
            const mimeType = (typeof file.mimetype === 'string' && file.mimetype.trim()) ? file.mimetype : null;
            try {
                const result = await dbRunAsync(
                    `INSERT INTO issue_attachments
                        (issue_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name)
                     VALUES (?,?,?,?,?,?,?)`,
                    [id, relPath, file.originalname, fileSize, mimeType, uploaderId, uploaderName]
                );
                logger.info(`用户 ${req.user.username} 为需求 #${id} 上传附件 ${file.originalname}（${relPath}）`);
                return res.json({
                    id: result.lastID,
                    issue_id: id,
                    file_name: relPath,
                    original_name: file.originalname,
                    file_size: fileSize,
                    mime_type: mimeType,
                });
            } catch (insertErr) {
                // INSERT 失败 → 已 rename 的正式文件成孤儿，回滚物理文件（防孤儿盲区）
                try { safeDeleteFileSync(relPath, UPLOAD_DIR); } catch (_) { /* best effort */ }
                logger.error(`[issue-attach] 需求 #${id} 附件入库失败，已回滚物理文件: ${insertErr.message}`);
                return res.status(500).json({ error: insertErr.message });
            }
        } catch (err) {
            cleanupPending();
            logger.error('上传录入附件失败:', err.message);
            return res.status(500).json({ error: err.message });
        }
    }
);

// 添加评论
app.post('/api/issues/:id/comments', authenticateToken, requireIssueSchemaReady, requireNonViewer, (req, res) => {
    const { content } = req.body;
    if (!content || !content.trim()) return res.status(400).json({ error: '评论内容不能为空' });

    db.get('SELECT id FROM issues WHERE id = ?', [req.params.id], (err, issue) => {
        if (err) return res.status(500).json({ error: err.message });
        if (!issue) return res.status(404).json({ error: '问题不存在' });

        db.run('INSERT INTO issue_comments (issue_id, user_id, user_name, content) VALUES (?, ?, ?, ?)',
            [req.params.id, req.user.id, req.user.display_name || req.user.username, content.trim()], function(err2) {
                if (err2) return res.status(500).json({ error: err2.message });
                // 同时更新 issue 的 updated_at
                db.run(`UPDATE issues SET updated_at = datetime('now','localtime') WHERE id = ?`, [req.params.id]);
                res.json({ id: this.lastID });
            });
    });
});

// ==================== §2.8 需求跟踪钉钉通知 endpoint（C3：全手动触发）====================
// 复用 collab sendCollabDingtalkRaw 范式（取 config → getAccessToken → 反查 dingUserId → 发送 + token_expired 重试），
// 但发送层调 C2 的 issueNotify.sendIssueMarkdown（薄封装）。落库 notify_* 在 endpoint 内（与 collab 同构）。
//
// issue 版钉钉发送：targetUser={id,display_name,phone,dingtalk_user_id}；返回 {ok, message_key, status, body}
async function sendIssueDingtalkRaw(targetUser, title, markdown) {
    const [appKey, appSecret, robotCode] = await Promise.all(
        ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig)
    );
    if (!appKey || !appSecret || !robotCode) {
        return { ok: false, reason: 'no_config', body: { error: '钉钉配置未填写，请管理员先到系统配置填写凭证' } };
    }
    if (!targetUser.phone) {
        // 〔P6-A·2026-08-09 用户裁定选项 A〕`reason` 同时放进 body：本函数的 reason 原先只作**函数返回值**
        //   （调用方 :12028 只 `...result.body` 展开），前端拿不到 ⇒ itErrText 第 2 级（reason 档）落空、
        //   一路下探到 HTTP 502 档显「钉钉服务异常」——**归因错**（不是钉钉故障，是这个人没填手机号）
        //   且丢了人名。本行只加一个字段，**发送逻辑与响应其余字段零改动**。
        //   ⚠️ 本分支的 reason 是**字面量** 'no_phone'（其余三处取 cls.reason），逐分支核实过再写。
        //   与下方 :11982/:11987 两处**既有**「reason 入 body」写法一致，本批是把其余四处补齐到同一形态。
        return { ok: false, reason: 'no_phone', body: { error: `${targetUser.display_name || 'user#' + targetUser.id} 未绑定手机号，无法推送钉钉`, reason: 'no_phone' } };
    }
    let token;
    try {
        token = await dingtalkNotify.getAccessToken(appKey, appSecret);
    } catch (err) {
        const cls = dingtalkNotify.classifyError(err);
        // 〔P6-A〕reason 入 body（取 cls.reason＝classifyError 八值枚举）——理由同上方 no_phone 分支
        return { ok: false, reason: cls.reason, body: { error: cls.hint, reason: cls.reason } };
    }
    // 反查 dingtalk_user_id（缺失则按手机号查 + 回写 users，对齐 collab）
    let dingUserId = targetUser.dingtalk_user_id;
    if (!dingUserId) {
        try {
            dingUserId = await dingtalkNotify.getUserIdByMobile(token, targetUser.phone);
            await dbRunAsync('UPDATE users SET dingtalk_user_id = ? WHERE id = ? AND (dingtalk_user_id IS NULL OR dingtalk_user_id = \'\')', [dingUserId, targetUser.id]);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            // 〔P6-A〕reason 入 body（取 cls.reason）
            return { ok: false, reason: cls.reason, body: { error: '钉钉用户查询失败：' + cls.hint, reason: cls.reason } };
        }
    }
    // 发送（调 C2 helper）；token_expired 伪重试一次
    let r = await issueNotify.sendIssueMarkdown({ token, robotCode, dingUserId: String(dingUserId).trim(), title, markdown });
    if (!r.success && r.reason === 'token_expired') {
        dingtalkNotify.clearCachedToken();
        try {
            const freshToken = await dingtalkNotify.getAccessToken(appKey, appSecret);
            r = await issueNotify.sendIssueMarkdown({ token: freshToken, robotCode, dingUserId: String(dingUserId).trim(), title, markdown });
        } catch (retryErr) {
            const cls = dingtalkNotify.classifyError(retryErr);
            // 〔P6-A〕reason 入 body（取 cls.reason）
            return { ok: false, reason: cls.reason, body: { error: '重试取 token 失败：' + cls.hint, reason: cls.reason } };
        }
    }
    if (!r.success) {
        // userId 失效 → 清缓存（下次重新反查）
        if (r.clearUserId) await dbRunAsync('UPDATE users SET dingtalk_user_id = NULL WHERE id = ?', [targetUser.id]);
        // codex 10 M-4：二次仍 token_expired → 清坏 token 缓存，避免后续 notify 持续失败到 token 自然过期
        if (r.reason === 'token_expired') dingtalkNotify.clearCachedToken();
        return { ok: false, reason: r.reason, body: { error: '钉钉推送失败', reason: r.reason } };
    }
    // codex 12 H-2：发送成功但 message_key 缺失 → 视为"发了但无法跟踪已读"，按失败处理（消费 C2 message_key_missing 标记）
    //   避免落 sent 后 notify-read-status 因缺 message_key 返 NO_MESSAGE_KEY 形成"已发送但永远查不到已读"不一致。
    if (!r.message_key) {
        return { ok: false, reason: 'message_key_missing', body: { error: '钉钉已发送但未返回消息标识，无法跟踪已读，请重试', reason: 'message_key_missing' } };
    }
    return { ok: true, message_key: r.message_key };
}

// 读 platform_base_url 并校验（09 复审 L-2：baseUrl 是 admin 配置，但仍过 sanitizeUrl 防脏配置破坏 markdown 深链）
async function getSafePlatformBaseUrl() {
    const raw = await readSystemConfig('platform_base_url');
    if (!raw) return '';
    return issueNotify.sanitizeUrl(raw) || '';  // 不合法返空 → buildIssueDeepLink 据空 baseUrl 省略深链
}

// §2.8 ① 通知开发（#1 指派）：前置 assigned_to 非空 + status ∈ {待处理,处理中,待验证}（M-5）
app.post('/api/issues/:id/notify-developer', authenticateToken, requireIssueSchemaReady, requirePublisherOrAdmin, async (req, res) => {
    const id = req.params.id;
    const attemptAt = new Date().toISOString();
    try {
        const issue = await dbGetAsync('SELECT * FROM issues WHERE id = ?', [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });
        if (!issue.assigned_to) return res.status(400).json({ error: '尚未指派开发，无法通知', code: 'NOT_ASSIGNED' });
        if (!['待处理', '处理中', '待验证'].includes(issue.status)) {
            return res.status(400).json({ error: `当前状态「${issue.status}」不可通知开发`, code: 'STATUS_NOT_NOTIFIABLE' });
        }
        const dev = await dbGetAsync('SELECT id, display_name, phone, dingtalk_user_id FROM users WHERE id = ?', [issue.assigned_to]);
        if (!dev) return res.status(400).json({ error: '被指派开发账号不存在' });

        const baseUrl = await getSafePlatformBaseUrl();
        const md = issueNotify.buildIssueAssignedMarkdown(issue, baseUrl);
        const result = await sendIssueDingtalkRaw(dev, `📋 新需求指派：${issue.title}`, md);

        if (result.ok) {
            await dbRunAsync(
                `UPDATE issues SET notify_status='sent', notified_at=?, notify_message_key=?, notify_error=NULL WHERE id=?`,
                [attemptAt, result.message_key, id]);
            return res.json({ success: true, message_key: result.message_key });
        }
        // H-4：失败必落库
        await dbRunAsync(
            `UPDATE issues SET notify_status='failed', notified_at=?, notify_message_key=NULL, notify_error=? WHERE id=?`,
            [attemptAt, result.reason || 'other', id]);
        logger.warn(`[issue-notify] 需求 #${id} 通知开发失败：${result.reason}`);
        return res.status(502).json({ success: false, ...result.body });
    } catch (err) {
        logger.error('通知开发失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// §2.8 ② 通知改派（#2）：读 pending_reassign_* 推新负责人 + 原负责人，发完留痕
//   仅新负责人通知落 issues.notify_*（updateIssueStatus=true）；原负责人通知失败仅 warn（M-1）
app.post('/api/issues/:id/notify-reassign', authenticateToken, requireIssueSchemaReady, requirePublisherOrAdmin, async (req, res) => {
    const id = req.params.id;
    const attemptAt = new Date().toISOString();
    try {
        const issue = await dbGetAsync('SELECT * FROM issues WHERE id = ?', [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });
        if (!issue.pending_reassign_to_id) return res.status(400).json({ error: '无改派记录可通知', code: 'NO_REASSIGN' });

        const baseUrl = await getSafePlatformBaseUrl();
        const newDev = await dbGetAsync('SELECT id, display_name, phone, dingtalk_user_id FROM users WHERE id = ?', [issue.pending_reassign_to_id]);
        // codex 11 复审 M-1：新负责人账号不存在也走"失败可重试"语义（与 rNew 发送失败一致）——
        //   落 notify_status='failed' + 保留 pending（账号修复后可重试）+ 不通知原负责人，admin 端能看到失败态。
        if (!newDev) {
            await dbRunAsync(`UPDATE issues SET notify_status='failed', notified_at=?, notify_message_key=NULL, notify_error='new_dev_not_found' WHERE id=?`,
                [attemptAt, id]);
            logger.warn(`[issue-notify] 需求 #${id} 改派通知失败：新负责人账号(id=${issue.pending_reassign_to_id})不存在，保留 pending 待重试`);
            return res.status(400).json({ success: false, retriable: true, code: 'NEW_DEV_NOT_FOUND', error: '新负责人账号不存在，请核查后重试' });
        }

        // 新负责人通知（落 notify_*）
        const mdNew = issueNotify.buildIssueReassignedMarkdownForNew(issue, issue.pending_reassign_from_name, baseUrl);
        const rNew = await sendIssueDingtalkRaw(newDev, `🔄 需求转派给你：${issue.title}`, mdNew);

        // codex 10 H-2：新负责人通知失败 → 落 failed + **保留 pending_reassign_***（不清空、不通知原负责人）
        //   让 admin 修复钉钉配置/手机号后可再点 notify-reassign 重试（对齐 collab"失败可重试"范式）。
        if (!rNew.ok) {
            await dbRunAsync(`UPDATE issues SET notify_status='failed', notified_at=?, notify_message_key=NULL, notify_error=? WHERE id=?`,
                [attemptAt, rNew.reason || 'other', id]);
            logger.warn(`[issue-notify] 需求 #${id} 改派通知（新负责人）失败：${rNew.reason}，保留 pending 待重试`);
            return res.status(502).json({ success: false, new_notified: false, retriable: true, ...rNew.body });
        }

        // 新负责人通知成功 → 落 sent
        await dbRunAsync(`UPDATE issues SET notify_status='sent', notified_at=?, notify_message_key=?, notify_error=NULL WHERE id=?`,
            [attemptAt, rNew.message_key, id]);

        // 原负责人通知（仅在新负责人成功后做；最佳努力，不落 issues.notify_*——M-1：仅当前负责人维度落库）
        let oldNotified = false;
        if (issue.pending_reassign_from_id) {
            const oldDev = await dbGetAsync('SELECT id, display_name, phone, dingtalk_user_id FROM users WHERE id = ?', [issue.pending_reassign_from_id]);
            if (oldDev) {
                const mdOld = issueNotify.buildIssueReassignedMarkdownForOld(issue, newDev.display_name);
                const rOld = await sendIssueDingtalkRaw(oldDev, `🔄 需求已转交：${issue.title}`, mdOld);
                oldNotified = rOld.ok;
                if (!rOld.ok) logger.warn(`[issue-notify] 需求 #${id} 原负责人通知失败：${rOld.reason}（不影响主流程）`);
            }
        }

        // 仅新负责人通知成功后才清 pending_reassign_*（避免成功通知后重复通知；失败已在上方早返回保留 pending）
        await dbRunAsync(
            `UPDATE issues SET pending_reassign_from_id=NULL, pending_reassign_from_name=NULL,
                    pending_reassign_to_id=NULL, pending_reassign_to_name=NULL WHERE id=?`, [id]);

        return res.json({ success: true, new_notified: true, old_notified: oldNotified, message_key: rNew.message_key });
    } catch (err) {
        logger.error('通知改派失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 业务方完成通知发送（C4）：业务方无平台账号，靠 requester_phone 反查钉钉号（区别于 sendIssueDingtalkRaw 走 users.id→phone）
//   对齐 create-chat 的 getUserIdByMobile(requester_phone) 反查链路（server.js:11575），非 collab notify-done 的 contact_person_id 路径。
//   返回 { ok, message_key, reason, body }；reason='requester_invalid' = 手机号查不到钉钉号（非企业成员/未绑定/离职）。
async function sendIssueDingtalkToRequester(requesterPhone, title, markdown) {
    // 〔P6-A 家族扩收·2026-08-09〕本 helper 与 sendIssueDingtalkRaw **同族同病**：reason 只作函数返回值，
    //   调用方（:12216 等）只 `...result.body` 展开 ⇒ 前端 itErrText 第 2 级落空、下探 HTTP 档显「钉钉服务异常」。
    //   按 pattern-sweep 铁律与那批同解释处置：缺 reason 的失败分支逐个把 reason 放进 body。
    //   ⚠️ 逐分支核实过取值：本行是**字面量** 'requester_phone_empty'（IT_REASON_TEXT 已登记＝业务方未填手机号）。
    //   `no_config` 分支（下方）**有意不加**：它的 error 是冻结表 §8 已登记字面量，走第 3 级即可，与前批同裁。
    if (!requesterPhone) return { ok: false, reason: 'requester_phone_empty', body: { error: '业务方手机号为空，无法发送完成通知', reason: 'requester_phone_empty' } };
    const [appKey, appSecret, robotCode] = await Promise.all(
        ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig)
    );
    if (!appKey || !appSecret || !robotCode) {
        return { ok: false, reason: 'no_config', body: { error: '钉钉配置未填写，请管理员先到系统配置填写凭证' } };
    }
    let token;
    try {
        token = await dingtalkNotify.getAccessToken(appKey, appSecret);
    } catch (err) {
        const cls = dingtalkNotify.classifyError(err);
        // 〔P6-A 家族扩收〕reason 入 body（取 cls.reason＝classifyError 八值枚举）
        return { ok: false, reason: cls.reason, body: { error: cls.hint, reason: cls.reason } };
    }
    // requester_phone 反查钉钉 user_id（业务方可能非企业成员/未绑定 → 查不到）
    let dingUserId;
    try {
        const raw = await dingtalkNotify.getUserIdByMobile(token, requesterPhone);
        dingUserId = raw != null ? String(raw).trim() : '';
    } catch (err) {
        const cls = dingtalkNotify.classifyError(err);
        // 〔P6-A 家族扩收〕本分支 reason 是**三元改写**（user_invalid 在业务方语境改叫 requester_invalid）——
        //   先抽成变量再两处共用，避免把同一个三元表达式抄两遍（抄两遍＝将来只改一处的漂移源）。
        const rsn = cls.reason === 'user_invalid' ? 'requester_invalid' : cls.reason;
        return { ok: false, reason: rsn, body: { error: '业务方钉钉号查询失败：' + cls.hint, reason: rsn } };
    }
    if (!dingUserId) {
        // 〔P6-A 家族扩收〕字面量 'requester_invalid'。本行 error 其实已是冻结表 §8 登记字面量（第 3 级也能命中），
        //   仍补 reason＝让它在**第 2 级**就命中：同族统一形态，也少一层对"字面量一个字都不能改"的依赖。
        return { ok: false, reason: 'requester_invalid', body: { error: '业务方手机号查不到钉钉号（非企业成员/未绑定/离职），请线下转达', reason: 'requester_invalid' } };
    }
    // 发送（调 C2 helper）；token_expired 伪重试一次
    let r = await issueNotify.sendIssueMarkdown({ token, robotCode, dingUserId, title, markdown });
    if (!r.success && r.reason === 'token_expired') {
        dingtalkNotify.clearCachedToken();
        try {
            const freshToken = await dingtalkNotify.getAccessToken(appKey, appSecret);
            r = await issueNotify.sendIssueMarkdown({ token: freshToken, robotCode, dingUserId, title, markdown });
        } catch (retryErr) {
            const cls = dingtalkNotify.classifyError(retryErr);
            // 〔P6-A 家族扩收〕reason 入 body（取 cls.reason）
            return { ok: false, reason: cls.reason, body: { error: '重试取 token 失败：' + cls.hint, reason: cls.reason } };
        }
    }
    if (!r.success) {
        if (r.reason === 'token_expired') dingtalkNotify.clearCachedToken();
        return { ok: false, reason: r.reason, body: { error: '钉钉推送失败', reason: r.reason } };
    }
    // codex 12 H-2：发送成功但 message_key 缺失 → 视为"发了但无法跟踪已读"，按失败处理（消费 C2 message_key_missing 标记）
    //   避免落 sent 后 notify-read-status 因缺 message_key 返 NO_MESSAGE_KEY 形成"已发送但永远查不到已读"不一致。
    if (!r.message_key) {
        return { ok: false, reason: 'message_key_missing', body: { error: '钉钉已发送但未返回消息标识，无法跟踪已读，请重试', reason: 'message_key_missing' } };
    }
    return { ok: true, message_key: r.message_key };
}

// §2.8 ③ 通知业务方完成（#3，C4）：前置 status='已关闭' + requester_phone 非空；落 requester_notify_*（与开发侧隔离）
//   M-4：notify_error 固定短枚举（requester_phone_empty/requester_invalid/token_expired/network/other...）
//   M-3（codex 02）：acceptance_url 为空时软二次确认——前端 body 传 { confirm_no_link:true } 才放行无链接发送
app.post('/api/issues/:id/notify-requester-done', authenticateToken, requireIssueSchemaReady, requireAdmin, async (req, res) => {
    const id = req.params.id;
    const attemptAt = new Date().toISOString();
    try {
        const issue = await dbGetAsync('SELECT * FROM issues WHERE id = ?', [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });
        if (issue.status !== '已关闭') return res.status(409).json({ error: '仅「已关闭」需求可通知业务方完成', code: 'INVALID_STATE_FOR_NOTIFY' });
        if (!issue.requester_phone) return res.status(400).json({ error: '业务方手机号为空，无法通知（请先补填手机号）', code: 'REQUESTER_PHONE_EMPTY' });

        // codex 12 M-4 幂等：已成功通知（sent + 有 message_key）默认不重发（防手抖双击/前端重试重复打扰业务方）；
        //   需重发要显式 force_resend===true（如业务方反馈没收到）。
        const forceResend = req.body?.force_resend === true;
        if (!forceResend && issue.requester_notify_status === 'sent' && issue.requester_notify_message_key) {
            return res.json({ success: true, already_sent: true, message_key: issue.requester_notify_message_key,
                message: '已通知过业务方，未重复发送（如需重发传 force_resend）' });
        }

        // codex 12 M-3 软二次确认 + L-2 严格 ===true：acceptance_url 为空 → 通知无链接，需前端 confirm_no_link===true 才发（不硬阻断）
        const link = issueNotify.sanitizeUrl(issue.acceptance_url);
        if (!link && req.body?.confirm_no_link !== true) {
            return res.status(409).json({
                error: '未填预览/验收地址，业务方将收到无链接的完成通知',
                code: 'NO_ACCEPTANCE_URL', link_included: false, need_confirm: true
            });
        }

        // v1.74.1 L-1：完成通知"完成确认人"显示真正的关闭操作人，非录入人（created_by_name）。
        //   issues 表无 closed_by 列，builder fallback 链是 closed_by_name||created_by_name||'管理员'，
        //   故 closed_by_name 恒 undefined → 永远落到录入人（死分支永不到管理员）。
        //   修法：查 issue_status_history 最后一条 to_status='已关闭' 的 operator_name 注入 issue.closed_by_name，
        //   builder 一行不改（拿到值即用）。history 缺失（如旧数据 / 直接 SQL 改状态）时为 null → builder 自然 fallback 录入人。
        const closeRow = await dbGetAsync(
            `SELECT operator_name FROM issue_status_history
              WHERE issue_id = ? AND to_status = '已关闭'
              ORDER BY id DESC LIMIT 1`, [id]);
        // codex 25 L-2：trim 收口——null / 空串 / 纯空白都回退 builder fallback（录入人），不显示「完成确认：␣␣␣」
        const closedBy = String((closeRow && closeRow.operator_name) || '').trim();
        if (closedBy) issue.closed_by_name = closedBy;

        const md = issueNotify.buildIssueCompletedMarkdownForRequester(issue);
        const result = await sendIssueDingtalkToRequester(issue.requester_phone, `✅ 需求已完成：${issue.title}`, md);

        if (result.ok) {
            await dbRunAsync(
                `UPDATE issues SET requester_notify_status='sent', requester_notified_at=?, requester_notify_message_key=?, requester_notify_error=NULL WHERE id=?`,
                [attemptAt, result.message_key, id]);
            return res.json({ success: true, message_key: result.message_key, link_included: !!link });
        }
        // H-4：失败必落库（requester_notify_error 存短枚举 reason）
        await dbRunAsync(
            `UPDATE issues SET requester_notify_status='failed', requester_notified_at=?, requester_notify_message_key=NULL, requester_notify_error=? WHERE id=?`,
            [attemptAt, result.reason || 'other', id]);
        logger.warn(`[issue-notify] 需求 #${id} 业务方完成通知失败：${result.reason}`);
        return res.status(502).json({ success: false, ...result.body });
    } catch (err) {
        logger.error('通知业务方完成失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 已读状态查询（C4，§3.5 ISSUE_FIELD_MAP）：单 endpoint 两路 recipient
//   issue_developer 走 assigned_to→users.dingtalk_user_id（对齐 collab developer 路）；
//   issue_requester 走 requester_phone 反查（M-1：无 user_id 不读 users 表，与 collab 三路最大偏差）。
// codex 12 M-1：钉钉调用 token_expired 自动清缓存+重取+重试一次（read-status 链路对齐发送链路的重试能力）
//   fn 接收 token 执行钉钉调用；若抛 token_expired，clearCachedToken + 重新 getAccessToken 后重跑 fn 一次。
async function callDingtalkWithTokenRetry(appKey, appSecret, token, fn) {
    try {
        return await fn(token);
    } catch (err) {
        const cls = dingtalkNotify.classifyError(err);
        if (cls.reason !== 'token_expired') throw err;
        dingtalkNotify.clearCachedToken();
        const freshToken = await dingtalkNotify.getAccessToken(appKey, appSecret);
        return await fn(freshToken);  // 重试一次；再失败由调用方 catch
    }
}

const ISSUE_READ_FIELD_MAP = {
    issue_developer: { user_id_col: 'assigned_to', notified_at: 'notified_at', message_key: 'notify_message_key', read_at: 'read_at', status_col: 'notify_status', label: '被指派开发', byPhone: false },
    issue_requester: { user_id_col: null, notified_at: 'requester_notified_at', message_key: 'requester_notify_message_key', read_at: 'requester_read_at', status_col: 'requester_notify_status', label: '业务方', byPhone: true },
};
app.get('/api/issues/:id/notify-read-status', authenticateToken, requireIssueSchemaReady, async (req, res) => {
    const id = req.params.id;
    try {
        const recipient = req.query.recipient || 'issue_developer';
        const fm = ISSUE_READ_FIELD_MAP[recipient];
        if (!fm) return res.status(400).json({ error: '无效的 recipient', code: 'INVALID_RECIPIENT' });

        // 字段名是写死的列名常量（非用户输入），插值进 SELECT 无注入风险
        const issue = await dbGetAsync(
            `SELECT id, requester_phone, ${fm.user_id_col || 'NULL'} AS recipient_user_id,
                    ${fm.notified_at} AS notified_at, ${fm.message_key} AS message_key,
                    ${fm.read_at} AS read_at, ${fm.status_col} AS notify_status
               FROM issues WHERE id = ?`, [id]);
        if (!issue) return res.status(404).json({ error: '需求不存在' });

        if (!issue.notified_at || issue.notify_status !== 'sent') {
            return res.status(400).json({ error: `尚未成功通知${fm.label}`, code: 'NOT_NOTIFIED', read: false });
        }
        // 已固化 → 直接返（钉钉无取消已读语义，不再查）
        if (issue.read_at) return res.json({ recipient, read: true, read_status: 'read', read_at: issue.read_at, cached: true });
        if (!issue.message_key) return res.status(400).json({ error: '缺少消息标识', code: 'NO_MESSAGE_KEY', read: false });

        // 已读窗口前置（用户 2026-09-28）：发出满 7 天且未固化已读 → 钉钉只会返回空列表，直接答「超期」，不外呼
        if (dingtalkNotify.isBeyondReadWindow(issue.notified_at, Date.now())) return res.json({ recipient, ...dingtalkNotify.EXPIRED_READ_FIELDS, read_user_count: 0 });
        // 取凭证 + token
        const [appKey, appSecret, robotCode] = await Promise.all(
            ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig));
        if (!appKey || !appSecret || !robotCode) return res.status(500).json({ error: '钉钉配置未填写', code: 'NO_DINGTALK_CONFIG' });
        let token;
        try { token = await dingtalkNotify.getAccessToken(appKey, appSecret); }
        catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason }); }

        // 解析收件人钉钉 user_id：developer 走 users 表；requester 走 phone 反查（M-1 偏差）
        let recipientDingUid = '';
        if (fm.byPhone) {
            if (!issue.requester_phone) return res.status(400).json({ error: '业务方手机号为空，无法查已读', code: 'REQUESTER_PHONE_EMPTY', read: false });
            try { const raw = await callDingtalkWithTokenRetry(appKey, appSecret, token, (t) => dingtalkNotify.getUserIdByMobile(t, issue.requester_phone)); recipientDingUid = raw != null ? String(raw).trim() : ''; }
            catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: '业务方钉钉号查询失败：' + cls.hint, reason: cls.reason }); }
        } else {
            const u = await dbGetAsync('SELECT dingtalk_user_id FROM users WHERE id = ?', [issue.recipient_user_id]);
            recipientDingUid = u && u.dingtalk_user_id ? String(u.dingtalk_user_id).trim() : '';
        }
        if (!recipientDingUid) return res.json({ recipient, read: false, read_at: null, read_status: 'recipient_unresolved' });

        // 查钉钉已读（token_expired 自动重试一次）
        let readResult;
        try { readResult = await callDingtalkWithTokenRetry(appKey, appSecret, token, (t) => dingtalkNotify.getReadStatus(t, robotCode, issue.message_key)); }
        catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason }); }

        const classification = dingtalkNotify.classifyReadStatus(readResult, recipientDingUid, issue.notified_at, Date.now());
        const myEntry = classification.state === 'read' ? classification : null;
        const isRead = !!myEntry;
        let readAt = null;
        if (isRead) {
            // codex 12 M-3：readTimestamp 单位兼容归一（不凭印象 *1000）——>1e12 视为毫秒、>1e9 视为秒
            const ts = Number(myEntry.readTimestamp) || 0;
            const ms = ts > 1e12 ? ts : (ts > 1e9 ? ts * 1000 : Date.now());
            readAt = formatNotifyReadTime(ms);
            // 首次查到 READ 固化（动态写回对应 read_at 列）
            await dbRunAsync(`UPDATE issues SET ${fm.read_at} = ? WHERE id = ?`, [readAt, id]);
        }
        res.json({ recipient, read_status: classification.state, ...(classification.state === 'unqueryable' ? { unqueryable_reason: classification.reason } : {}), read: isRead, read_at: readAt, read_user_count: (readResult.readUserIds || []).length });
    } catch (err) {
        logger.error('查已读状态失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ── C4：需求拉群讨论（方案 §4 C4，对齐 collab create-chat server.js:12090 朴素幂等范式）──────────
//   POST /api/issues/:id/create-chat：把需求相关方拉进钉钉群讨论。
//   与 collab 差异：① 权限 admin/publisher/本单 assigned_to/本单 created_by，viewer 禁止
//                   ② 群成员 示例用户A(3)+assigned_to+requester_phone 反查业务方+触发人
//                   ③ 群名 [需求]{title}-讨论（复用 collab Unicode 裁剪逻辑，与协作群命名区分）
//                   ④ issue 无操作日志表，补偿/降级走 logger.error/warn 结构化日志（可检索）
//   挂 requireIssueV1750SchemaReady：写 issues.dingtalk_chat_*（v1.75.0 新列），缺列软降级 503。
//   挂 requireNonViewer：先挡 viewer（admin/publisher/user 放行）；handler 内再判 user 必须是本单关系人。
//   幂等（对齐 collab 12138，不加 mutex）：先查 dingtalk_open_conversation_id 非空则返"已有群"——
//     生产单进程 fork_mode，collab 同范式跑一月无重复群（codex 31 持久化锁判过度设计驳回）。
app.post('/api/issues/:id/create-chat', authenticateToken, requireIssueSchemaReady, requireIssueV1750SchemaReady, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;
    const userRole = req.user.role;

    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }
    // 当前用户 id 正整数守卫（对齐 collab create-chat M2）
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
    }

    try {
        const issue = await dbGetAsync(
            `SELECT id, title, status, requester_name, requester_phone,
                    assigned_to, assigned_to_name, created_by, oa_number,
                    dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name
               FROM issues WHERE id = ?`,
            [id]
        );
        if (!issue) return res.status(404).json({ error: '需求不存在' });

        // 权限校验：admin/publisher 任意单；user 必须是本单 assigned_to 或 created_by；viewer 已被 requireNonViewer 挡
        //   （hasRealAssignee 口径对齐 C2：Number()>0 排除 0/NULL 占位）
        const isAdminOrPublisher = userRole === 'admin' || userRole === 'publisher';
        const isAssignee = Number(issue.assigned_to) > 0 && Number(issue.assigned_to) === userId;
        const isCreator = Number(issue.created_by) > 0 && Number(issue.created_by) === userId;
        if (!isAdminOrPublisher && !isAssignee && !isCreator) {
            return res.status(403).json({
                error: '仅管理员/发布者，或本需求的负责人/创建人可拉起讨论群',
                code: 'NOT_ALLOWED'
            });
        }

        // 幂等：已建群直接返回旧值（朴素读时检查，对齐 collab 12138，不加 mutex）
        // codex 35 审 H-1：空串/NULL 口径统一（trim 后非空才算已建群，与落库 UPDATE 守卫一致防孤儿群）
        // codex 35 审 M-2 残余风险：单进程同进程异步并发（同 issue 两请求 await 钉钉期间交错）DB 一致性可守住，
        //   但仍可能建出"另一个孤儿钉钉群"——落库失败补偿已有 CHAT_LINK_FAILED 告警 + 群主钉钉客户端手动解散；
        //   collab 同范式跑一月无报告（内部 ≤10 人手动场景双击概率极低），不加进程内 in-flight 锁；
        //   Commit D 前端按钮提交态防抖辅助。
        const existingOpenConvId = String(issue.dingtalk_open_conversation_id || '').trim();
        if (existingOpenConvId) {
            // codex 36 复审 L-3：返回体口径与判断一致（trim 后透出，防历史脏值继续向外）
            return res.json({
                message: '该需求已有讨论群（请到钉钉客户端查看）',
                id,
                chat_id: String(issue.dingtalk_chat_id || '').trim(),
                open_conversation_id: existingOpenConvId,
                chat_name: String(issue.dingtalk_chat_name || '').trim(),
                idempotent: true
            });
        }

        // 取凭证
        const [appKey, appSecret, robotCode] = await Promise.all(
            ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig)
        );
        if (!appKey || !appSecret || !robotCode) {
            return res.status(500).json({ error: '钉钉配置未填写，请管理员先到系统配置 → 钉钉配置填写凭证', code: 'NO_DINGTALK_CONFIG' });
        }

        // 构造群成员：示例用户A（固定 admin 群主）+ assigned_to（非空才加）+ 触发人；业务方走 phone 反查单独加
        // v1.79.x codex 审 medium-1：所有成员来源统一走 addRealChatMember，排除内置 admin(id=1) + 无效/占位 id
        //   （含触发人本是 id=1，或 id=1 被指派为 assigned_to 的情况）。示例用户A(3) 正整数 ≠1 照常加入。
        const memberUserIds = new Set();
        addRealChatMember(memberUserIds, COLLAB_CHAT_ADMIN_ID);
        addRealChatMember(memberUserIds, issue.assigned_to);
        addRealChatMember(memberUserIds, userId);

        // 拉取所有平台成员的 dingtalk_user_id
        const memberRows = await dbAllAsync(
            `SELECT id, display_name, phone, dingtalk_user_id FROM users WHERE id IN (${[...memberUserIds].map(() => '?').join(',')})`,
            [...memberUserIds]
        );
        if (memberRows.length !== memberUserIds.size) {
            const foundIds = new Set(memberRows.map(r => r.id));
            const missing = [...memberUserIds].filter(uid => !foundIds.has(uid));
            return res.status(400).json({
                error: `群成员账号查询不全，缺失 user.id=${missing.join(',')}`,
                code: 'MEMBER_NOT_FOUND'
            });
        }

        // 取 access_token
        let token;
        try {
            token = await dingtalkNotify.getAccessToken(appKey, appSecret);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            return res.status(502).json({ error: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg, reason: cls.reason, code: 'GETTOKEN_FAILED' });
        }

        // 业务方负责人手机号反查（最佳努力，对齐 collab 12193）：
        //   requester_phone 非空 → 正则防御 → getUserIdByMobile 反查；命中加入群；未命中/异常 → 静默降级带 warning
        let requesterDingUid = null;
        let requesterDegraded = false;
        // codex 35 L-1：手机号 trim 归一化（防前后空格导致正则误判非法或传带空白手机号给钉钉）
        const requesterPhoneNormalized = String(issue.requester_phone || '').trim();
        if (requesterPhoneNormalized) {
            if (!/^1\d{10}$/.test(requesterPhoneNormalized)) {
                logger.warn(`[issue-create-chat] 需求 #${id} requester_phone 格式非法（${maskPhone(requesterPhoneNormalized)}），跳过反查降级`);
                requesterDegraded = true;
            } else {
                try {
                    const rawDingUid = await dingtalkNotify.getUserIdByMobile(token, requesterPhoneNormalized);
                    requesterDingUid = rawDingUid != null ? String(rawDingUid).trim() : null;
                    if (requesterDingUid) {
                        logger.info(`[issue-create-chat] 需求 #${id} 业务方手机号 ${maskPhone(requesterPhoneNormalized)} 反查命中 dingtalk_user_id=${requesterDingUid}`);
                    } else {
                        requesterDegraded = true;
                    }
                } catch (err) {
                    const cls = dingtalkNotify.classifyError(err);
                    logger.warn(`[issue-create-chat] 需求 #${id} 业务方手机号 ${maskPhone(requesterPhoneNormalized)} 反查失败：errcode=${cls.errcode} reason=${cls.reason}，降级走现有成员`);
                    requesterDingUid = null;
                    requesterDegraded = true;
                }
            }
        } else {
            requesterDegraded = true;  // 无手机号，业务方无法加入
        }

        // 补齐平台成员 dingtalk_user_id（缺失的按手机号反查 + 回写）
        const dingUserIds = [];
        for (const m of memberRows) {
            // codex 35 M-1：标准化读取，空白串不算有效（防 trim 空串混入成员误判 NOT_ENOUGH_MEMBERS）
            let dingUid = String(m.dingtalk_user_id || '').trim();
            // codex 35 L-1：m.phone trim 归一化（防带空格反查失败）
            const memberPhoneNormalized = String(m.phone || '').trim();
            if (!dingUid) {
                if (!memberPhoneNormalized) {
                    return res.status(400).json({
                        error: `${m.display_name || 'user#' + m.id} 未绑定手机号，无法拉入钉钉群`,
                        suggestion: '请到 admin → 用户管理 → 编辑该用户 → 填写手机号后重试',
                        code: 'NO_PHONE',
                        target_user_id: m.id
                    });
                }
                try {
                    // codex 35 M-1：反查返回值 trim 归一化；空值显式失败（不回写空到 users 也不混入成员）
                    const rawDingUid = await dingtalkNotify.getUserIdByMobile(token, memberPhoneNormalized);
                    dingUid = rawDingUid != null ? String(rawDingUid).trim() : '';
                    if (!dingUid) {
                        return res.status(502).json({
                            error: `${m.display_name} 钉钉账号反查为空，无法拉入群`,
                            target_user_id: m.id,
                            code: 'DINGTALK_USER_LOOKUP_EMPTY'
                        });
                    }
                    await dbRunAsync(
                        `UPDATE users SET dingtalk_user_id = ?
                         WHERE id = ? AND (dingtalk_user_id IS NULL OR TRIM(dingtalk_user_id) = '')`,
                        [dingUid, m.id]
                    );
                } catch (err) {
                    const cls = dingtalkNotify.classifyError(err);
                    return res.status(502).json({
                        error: `${m.display_name} 钉钉账号查询失败：${cls.hint}`,
                        errcode: cls.errcode, errmsg: cls.errmsg,
                        target_user_id: m.id,
                        code: 'DINGTALK_USER_LOOKUP_FAILED'
                    });
                }
            }
            const normalizedDingUid = dingUid != null ? String(dingUid).trim() : '';
            dingUserIds.push({ userId: m.id, dingtalk_user_id: normalizedDingUid, display_name: m.display_name });
        }

        // 业务方真人加入群（最佳努力，反查命中才加；不进 users 表用 0 占位 userId + 真实 dingtalk_user_id）
        if (requesterDingUid) {
            const dupExisting = dingUserIds.some(u => u.dingtalk_user_id === requesterDingUid);
            if (!dupExisting) {
                dingUserIds.push({
                    userId: 0,
                    dingtalk_user_id: requesterDingUid,
                    display_name: `${issue.requester_name || '业务方'}（业务方）`
                });
            }
        }

        // 最小成群下限（方案 §C4）：去重后真实钉钉号 < 2 人 → 无法建群
        const uniqueDingUids = new Set(dingUserIds.map(u => u.dingtalk_user_id).filter(Boolean));
        if (uniqueDingUids.size < 2) {
            return res.status(400).json({
                error: '缺少开发或业务方钉钉账号，群成员不足 2 人无法建群（请确认负责人/业务方已绑定钉钉手机号）',
                code: 'NOT_ENOUGH_MEMBERS'
            });
        }

        // 群主固定示例用户A（COLLAB_CHAT_ADMIN_ID）——对齐 collab v1.71.2，便于统一收口解散
        const owner = dingUserIds.find(u => u.userId === COLLAB_CHAT_ADMIN_ID);
        if (!owner) {
            return res.status(500).json({ error: '平台群主（示例用户A）钉钉账号未找到', code: 'OWNER_NOT_FOUND' });
        }

        // 群名：[需求]{title}-讨论（方案决策点 6，与协作群 [OA-xxx] 命名区分；复用 collab ≤20 字符 Unicode 裁剪）
        //   裁剪用 Array.from 按 Unicode 码点切（防中文/emoji 截半），整体超 20 时截 title 保前后缀
        const rawTitle = String(issue.title || `需求${id}`);
        const PREFIX = '[需求]', SUFFIX = '-讨论';
        let chatName = `${PREFIX}${rawTitle}${SUFFIX}`;
        if (Array.from(chatName).length > 20) {
            const budget = 20 - Array.from(PREFIX).length - Array.from(SUFFIX).length;  // 留给 title 的码点预算
            const clippedTitle = Array.from(rawTitle).slice(0, Math.max(budget, 0)).join('');
            chatName = `${PREFIX}${clippedTitle}${SUFFIX}`;
        }

        // codex 39 末次合并审 #1 HIGH：建群前轻量复查 assigned_to 防"成员快照过期"竞态
        //   场景：本 endpoint 读 issue 拿 assigned_to 后，C2 PUT /assign 改派到新负责人 →
        //         本端用旧 assigned_to 建钉钉群 → 落库 → 前端永久显示"已建群"但新负责人不在群里
        //   修法：钉钉调用前再 SELECT 一次 assigned_to + dingtalk_open_conversation_id，
        //         若 dingtalk_open_conversation_id 已被并发请求填上 → 走幂等返回（防"另一个孤儿群"）；
        //         若 assigned_to 与初始快照不同 → 409 让用户刷新页面后重拉（不发钉钉避免 admin 手动救场）
        //   说明：仍保留方案 §C4 朴素幂等（不加进程内锁），仅在 dingtalk 外部调用前做一次乐观复查；
        //         此复查窗口外（钉钉调用期间 → 落库前）仍可能有竞态，但已大幅缩窄；
        //         落库 UPDATE WHERE 守 dingtalk_open_conversation_id IS NULL **+ assigned_to IS ?**（codex 40 #1）双保险
        //   codex 40 #1 治本：UPDATE 加 assigned_to 乐观锁守 → 钉钉调用期间（可能秒级）改派也能拦住；
        //                      affectedRows=0 后 SELECT 判 ① open_conv_id 已被填 → 幂等 ② assigned_to 已变 → 409 + CRITICAL 日志钉钉孤儿群
        //   codex 40 #2：recheck 返空 → 404 ISSUE_DELETED_BEFORE_CHAT 避免无主孤儿群
        const recheck = await dbGetAsync(
            `SELECT assigned_to, dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name
               FROM issues WHERE id = ?`,
            [id]
        );
        if (!recheck) {
            logger.warn(`[issue-create-chat] 需求 #${id} 建群前复查未找到 issue（已被并发删除），拒绝建钉钉孤儿群`);
            return res.status(404).json({
                error: '需求在拉群准备过程中已被删除，请刷新页面',
                code: 'ISSUE_DELETED_BEFORE_CHAT'
            });
        }
        if (String(recheck.dingtalk_open_conversation_id || '').trim()) {
            // 并发请求已先建群 → 走幂等返回（口径与 11135 一致）
            return res.json({
                message: '该需求已有讨论群（并发请求已先建群，请到钉钉客户端查看）',
                id,
                chat_id: String(recheck.dingtalk_chat_id || '').trim(),
                open_conversation_id: String(recheck.dingtalk_open_conversation_id || '').trim(),
                chat_name: String(recheck.dingtalk_chat_name || '').trim(),
                idempotent: true
            });
        }
        // codex 41 #1：nullable-aware 比较口径与下游 UPDATE 乐观锁一致，防 Number(null)=0 误判
        const recheckAssignedTo = recheck.assigned_to == null ? null : Number(recheck.assigned_to);
        const issueAssignedTo = issue.assigned_to == null ? null : Number(issue.assigned_to);
        if (recheckAssignedTo !== issueAssignedTo) {
            logger.warn(`[issue-create-chat] 需求 #${id} 建群前复查发现 assigned_to 变化：${issueAssignedTo} → ${recheckAssignedTo}（C2 改派并发），拒绝按旧成员建群`);
            return res.status(409).json({
                error: '负责人在拉群准备过程中已被改派，请刷新页面后重新拉群',
                code: 'ASSIGNEE_CHANGED_BEFORE_CHAT'
            });
        }
        // codex 40 #1：保存初始 assigned_to 快照供落库 UPDATE 乐观锁使用
        //   （建群前复查 + 落库乐观锁形成双保险，闭环复查到 UPDATE 之间的窗口）
        //   codex 41 #1 HIGH：nullable-aware 快照——Number(null)=0 但 SQLite 'assigned_to IS 0' 不匹配 IS NULL；
        //                     必须保留 null 让 sqlite3 驱动绑定到 SQL NULL，'IS ?'(null) 才等价于 IS NULL（首派前 NULL 可达）
        const initialAssignedTo = issue.assigned_to == null ? null : Number(issue.assigned_to);

        // 调钉钉建群
        let chatCreateResult;
        try {
            chatCreateResult = await dingtalkNotify.createChatGroup(
                token,
                chatName,
                owner.dingtalk_user_id,
                dingUserIds.map(u => u.dingtalk_user_id)
            );
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            logger.warn(`[issue-create-chat] 需求 #${id} chat/create 调用失败 by ${userName}：${cls.reason}`);
            return res.status(502).json({ error: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg, reason: cls.reason, code: 'CHAT_CREATE_FAILED' });
        }
        if (chatCreateResult.errcode !== 0) {
            const cls = dingtalkNotify.classifyError(chatCreateResult);
            logger.warn(`[issue-create-chat] 需求 #${id} chat/create 被拒 errcode=${chatCreateResult.errcode} by ${userName}`);
            return res.status(502).json({
                error: cls.hint, errcode: chatCreateResult.errcode, errmsg: chatCreateResult.errmsg,
                reason: cls.reason, code: 'CHAT_CREATE_REJECTED'
            });
        }

        const newChatId = chatCreateResult.chatid;
        const newOpenConvId = chatCreateResult.openConversationId;

        // 条件 UPDATE 落库（对齐 collab H1+H2）：dingtalk_open_conversation_id IS NULL 守卫并发后写者落不进库
        let updateResult;
        try {
            // codex 40 #1：UPDATE 加初始快照守卫双保险（SQLite IS 运算符兼容 null = null 首派可达）；
            //   钉钉调用期间改派会让乐观锁失败 → changes=0 → 走下面分支重新 SELECT 判幂等/409。
            //   codex 42 #1：本注释刻意不在同段内同时含完整 SQL 三段关键词，避免 T10d 正则误命中
            updateResult = await dbRunAsync(
                `UPDATE issues
                    SET dingtalk_chat_id = ?,
                        dingtalk_open_conversation_id = ?,
                        dingtalk_chat_created_at = datetime('now','localtime'),
                        dingtalk_chat_created_by = ?,
                        dingtalk_chat_name = ?
                  WHERE id = ?
                    AND (dingtalk_open_conversation_id IS NULL OR TRIM(dingtalk_open_conversation_id) = '')
                    AND assigned_to IS ?`,
                [newChatId, newOpenConvId, userId, chatName, id, initialAssignedTo]
            );
        } catch (dbErr) {
            // 落库失败补偿（方案 §C4，对齐 collab CREATE_CHAT_DB_FAILED）：钉钉群已建但平台落库失败 →
            //   结构化 logger.error 记完整 chat_id/open_conversation_id（可检索）+ 返明确错误供管理员手工补录
            logger.error(`[issue-create-chat] CRITICAL 钉钉群已建但落库异常 issue_id=${id} chatid=${newChatId} open_conversation_id=${newOpenConvId} chat_name=${chatName} created_by=${userId}(${userName}) error=${dbErr.message}`);
            return res.status(500).json({
                error: '钉钉群已创建但平台落库失败，请联系管理员手工补录（详见后端日志 issue-create-chat CRITICAL）',
                code: 'CHAT_CREATED_DB_UPDATE_FAILED',
                chat_id: newChatId,
                open_conversation_id: newOpenConvId,
                chat_name: chatName
            });
        }
        if (!updateResult || updateResult.changes === 0) {
            // 守卫未通过 → 并发竞态。codex 40 #1 扩展三分支：
            //   ① open_conv_id 已被填 → 别人先落库（幂等返回，本次新建群孤儿日志）
            //   ② assigned_to 已变 → 钉钉调用期间 C2 改派 → 409 + CRITICAL 日志（钉钉孤儿群需手工解散）
            //   ③ 未知原因（理论不触发）→ CHAT_LINK_FAILED + 群主手工解散
            const refreshed = await dbGetAsync(
                'SELECT assigned_to, dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name FROM issues WHERE id = ?',
                [id]
            );
            // codex 36 复审 L-4：竞态分支判断和响应统一用 trim 后变量（与 H-1 口径一致）
            const refreshedOpenConvId = refreshed ? String(refreshed.dingtalk_open_conversation_id || '').trim() : '';
            // codex 41 #1：nullable-aware 比较，防 Number(null)=0 跳过 ② 分支错误进 ③ 致孤儿群
            const refreshedAssignedTo = refreshed && refreshed.assigned_to != null ? Number(refreshed.assigned_to) : null;
            if (refreshedOpenConvId) {
                // 分支 ① 别人先落库（已关联群不应被覆盖，但群成员可能基于旧 assigned_to 快照）
                // codex 41 #2：极端三方并发场景下分支 ① 优先返回幂等可能漏报"成员快照过期"——
                //              加 WARN 日志记 assigned_to 是否同时变化，便于运维事后排查（不动主逻辑）
                if (refreshedAssignedTo !== initialAssignedTo) {
                    logger.error(`[issue-create-chat] CRITICAL 并发竞态叠加改派：需求 #${id} 别人先落库（${refreshed.dingtalk_chat_id}）且 assigned_to 变化（初始=${initialAssignedTo} → 当前=${refreshedAssignedTo}），群成员可能基于旧负责人快照，请运维核查群成员与当前负责人一致性`);
                } else {
                    logger.warn(`[issue-create-chat] 并发竞态：需求 #${id} 另一请求已先落库（${refreshed.dingtalk_chat_id}），本次新建群丢弃 chatid=${newChatId} open_conv_id=${newOpenConvId}`);
                }
                return res.json({
                    message: '该需求已有讨论群（您本次新建的群因并发竞态被舍弃，请群主在钉钉客户端解散）',
                    id,
                    chat_id: String(refreshed.dingtalk_chat_id || '').trim(),
                    open_conversation_id: refreshedOpenConvId,
                    chat_name: String(refreshed.dingtalk_chat_name || '').trim(),
                    idempotent: true,
                    race_dropped_chat_id: newChatId
                });
            }
            if (refreshed && refreshedAssignedTo !== initialAssignedTo) {
                // 分支 ② 钉钉调用期间 C2 改派 → 钉钉群已建但成员快照过期 → 不落库
                logger.error(`[issue-create-chat] CRITICAL 钉钉调用期间 assigned_to 变化导致落库乐观锁失败 issue_id=${id} 初始=${initialAssignedTo} 当前=${refreshedAssignedTo} chatid=${newChatId} open_conversation_id=${newOpenConvId}（钉钉孤儿群需手工解散）`);
                return res.status(409).json({
                    error: '负责人在拉群过程中已被改派，钉钉群已建但未关联到需求，请群主在钉钉客户端手动解散并刷新页面后重拉',
                    code: 'ASSIGNEE_CHANGED_BEFORE_CHAT',
                    chat_id: newChatId,
                    open_conversation_id: newOpenConvId
                });
            }
            // 分支 ③ 未知原因 changes=0（理论不触发，issue 无作废/归档守卫）→ 记日志返回
            logger.error(`[issue-create-chat] 需求 #${id} UPDATE changes=0 但未查到已落库群（异常）chatid=${newChatId} open_conv_id=${newOpenConvId}`);
            return res.status(500).json({
                error: '群已建出但未关联到需求，请群主在钉钉客户端手动解散并联系管理员',
                code: 'CHAT_LINK_FAILED',
                chat_id: newChatId,
                open_conversation_id: newOpenConvId
            });
        }

        logger.info(`[issue-create-chat] 需求 #${id} 拉群成功 by ${userName} chatid=${newChatId}${requesterDegraded ? '（业务方未加入，已降级）' : ''}`);

        // 发欢迎卡片（best-effort，失败不影响主流程；所有动态字段 escapeMarkdown 防注入）
        try {
            const escape = dingtalkNotify.escapeMarkdown;
            const oaText = issue.oa_number ? `OA-${escape(String(issue.oa_number).replace(/^(test-)?oa-?/i, ''))}` : '（无 OA）';
            // codex 35 L-2：按 Unicode 码点截断，与群名 Array.from 同口径，避免截半 emoji
            const titleClipped = Array.from(String(issue.title || '')).slice(0, 30).join('');
            const cardTitle = `关于「${escape(titleClipped)}」需求讨论群`;
            const cardMarkdown = [
                `## 需求讨论群已创建`,
                ``,
                `**需求**：${escape(String(issue.title || '-').slice(0, 60))}`,
                `**OA 流程号**：${oaText}`,
                `**业务方**：${escape(issue.requester_name || '-')}`,
                `**负责人**：${escape(issue.assigned_to_name || '未指派')}`,
                `**拉群人**：${escape(userName)}`,
                ``,
                `> 请相关方在群内同步上下文，推进需求处理。`
            ].join('\n');
            const cardResp = await dingtalkNotify.sendGroupMessage(token, robotCode, newOpenConvId, 'sampleMarkdown', { title: cardTitle, text: cardMarkdown });
            if (cardResp && cardResp.code) {
                logger.warn(`[issue-create-chat] #${id} 群卡片发送失败 code=${cardResp.code} msg=${cardResp.message || ''}`);
            }
        } catch (cardErr) {
            logger.warn(`[issue-create-chat] 需求 #${id} 欢迎卡片发送异常（不影响建群）：${cardErr.message}`);
        }

        return res.json({
            message: requesterDegraded
                ? '讨论群已创建（业务方因无钉钉账号/手机号未加入，请线下转达或补填手机号后重新整理）'
                : '讨论群已创建',
            id,
            chat_id: newChatId,
            open_conversation_id: newOpenConvId,
            chat_name: chatName,
            requester_degraded: requesterDegraded
        });
    } catch (err) {
        logger.error('需求拉群失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// codex C5 M-3：webhook secret 校验抽独立中间件，挂在 requireIssueSchemaReady **之前**——
//   未授权请求始终先被拦截，不暴露 schema 初始化状态，保持鉴权语义优先于 schema 状态。
// ⚠️ [codex 573-L1 采纳] 原文写的是「始终先被 **401** 拦截」，自 #82 加入「未配置即 503」后这句不再准确：
//   现在是 —— 未配置 → 503（通用文案）；已配置但凭据无效 → 401；**两者都在 schema 检查之前结束**，
//   原注释要守的「鉴权先于 schema」性质不变。代价是未授权方能区分「入口未配置」与「凭据错误」
//   这一位状态信息；已把响应文案改为不提具体配置键，真实原因只进服务端日志。
function requireWebhookSecret(req, res, next) {
    // [#82 2026-09-16] ⚠️ 这道未配置检查**必须在比较之前**，不能省：下面是直接字符串比较，
    //   若 WEBHOOK_SECRET 为空串（env 未设置），攻击者只要发一个**空的** `x-webhook-secret:` 头，
    //   `'' !== ''` 即为假 ⇒ 直接放行。即「缺配置」会从"该入口不可用"变成"人人可用"，
    //   比清除前的硬编码回退值更糟（那时至少还得知道那个字面量）。故缺配置一律拒绝该入口，
    //   用 503 而非 401：这是服务端未配置，不是调用方凭据错误，也不因此让整个服务拒启
    //   （webhook 是可选入口，与 JWT_SECRET/DB_ENCRYPTION_KEY 那两把的 fail-closed 拒启口径有意不同）。
    if (!WEBHOOK_SECRET) {
        logger.error('[webhook] 拒绝请求：WEBHOOK_SECRET 未配置，该入口不可用');
        return res.status(503).json({ error: 'Webhook 入口暂不可用' });
    }
    if (req.headers['x-webhook-secret'] !== WEBHOOK_SECRET) {
        return res.status(401).json({ error: '无效的 Webhook 密钥' });
    }
    next();
}

// codex C5 M-1：LIKE 通配符转义——run_id 拼入 LIKE 前转义 \ % _，配合 ESCAPE '\'，
//   避免含 %/_ 的 run_id 被当通配符误判"已存在"而漏建工单。
function escapeLike(s) {
    return String(s).replace(/[\\%_]/g, '\\$&');
}

// codex C5 M-2：webhook body 字段归一——FDL 是外部输入边界，String(v).trim() 收口，
//   防对象/数组进模板字符串变 [object Object]/逗号拼接污染标题/description；空白按空处理。
function normalizeWebhookField(v) {
    if (v === undefined || v === null) return '';
    if (typeof v !== 'string' && typeof v !== 'number') return ''; // 对象/数组/布尔等一律视为空
    return String(v).trim();
}

// Webhook: FDL调度异常自动接入（预留）
//   C5 改造：① M-7 补 requester_dept='系统自动'/requester_name='FDL系统'（修 C1 重建后 NOT NULL 适配 bug
//   + 避免污染部门统计）② 落 issue_status_history 首行（对齐 C3 POST，使 FDL 工单详情页时间线不缺起点）
//   ③ M-1 run_id LIKE 转义 ④ M-2 body 字段类型归一 ⑤ L-1 run_id 去重移进事务内（写锁串行化防并发重复）。
//   run_id 去重沿用 description LIKE（L-3：不依赖任何被删字段，schema 重建不影响）。
// 中间件顺序（M-3）：requireWebhookSecret（401 优先）→ requireIssueSchemaReady（codex 09 H-1，503）→ handler。
app.post('/api/issues/webhook/schedule', requireWebhookSecret, requireIssueSchemaReady, async (req, res) => {
    // M-2：body 字段统一归一（拒对象/数组，空白→空）
    const tableName = normalizeWebhookField(req.body.table_name);
    const nodeName = normalizeWebhookField(req.body.node_name);
    const errorMessage = normalizeWebhookField(req.body.error_message);
    const errorTime = normalizeWebhookField(req.body.error_time);
    const runId = normalizeWebhookField(req.body.run_id);
    if (!tableName && !nodeName) return res.status(400).json({ error: '至少需要 node_name 或 table_name' });

    try {
        const title = `[调度异常] ${tableName || nodeName} 执行失败`;
        const desc = [
            errorMessage || '无错误详情',
            runId ? `\nrun_id: ${runId}` : ''
        ].join('');

        // INSERT issue + history 首行包事务（对齐 C3 POST BEGIN IMMEDIATE 范式，无 mutex——新增行无同行状态机并发；
        //   history 失败回滚，避免无首行历史的孤儿调度工单）。operator_id=0/operator_name='FDL系统' 表示系统侧。
        // L-1：run_id 去重移进事务内（BEGIN 后查重+插入，写锁串行化，闭合"并发同 run_id 都查不到各自插入"窗口）。
        let issueId, dupId = null;
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            if (runId) {
                // M-1：LIKE 特殊字符转义 + ESCAPE '\'，防 %/_ 通配符误判
                const existing = await dbGetAsync(
                    "SELECT id FROM issues WHERE description LIKE ? ESCAPE '\\' AND type = ?",
                    [`%run_id: ${escapeLike(runId)}%`, '调度异常']
                );
                if (existing) {
                    await dbRunAsync('COMMIT');  // 无写操作，提交释放写锁
                    dupId = existing.id;
                }
            }
            if (dupId === null) {
                const result = await dbRunAsync(
                    `INSERT INTO issues (title, description, type, source, priority, requester_dept, requester_name, related_table, error_time, created_by, created_by_name)
                     VALUES (?, ?, '调度异常', 'FDL自动', 'P1', '系统自动', 'FDL系统', ?, ?, 0, 'FDL系统')`,
                    [title, desc, tableName || null, errorTime || null]
                );
                issueId = result.lastID;
                await dbRunAsync(
                    `INSERT INTO issue_status_history (issue_id, from_status, to_status, reason, operator_id, operator_name)
                     VALUES (?, NULL, '待处理', NULL, 0, 'FDL系统')`,
                    [issueId]
                );
                await dbRunAsync('COMMIT');
            }
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            throw txErr;
        }

        if (dupId !== null) return res.json({ id: dupId, message: '已存在相同记录，跳过' });

        logger.info(`Webhook 自动创建调度异常 #${issueId}: ${title}`);
        res.json({ id: issueId });
    } catch (err) {
        logger.error('Webhook 创建调度异常失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
// 数据开发换壳·轻量协作台账 API（issue_lite）· D2（v0.2）
// 换壳方案 v0.2。全新独立端点，与 /api/issues 物理隔离。全挂 requireIssueLiteSchemaReady。
// 「需求发起→闭环」：建单(需求方+附件) → 状态 4 态 → N1 建单通知对方(示例开发C/示例用户A) → 拉群 →
//   完成(说明+看板) → N2 完成通知业务方(手机号·已读·重发) → 归档。
// 复用不造轮子：sendIssueDingtalkRaw / sendIssueDingtalkToRequester / callDingtalkWithTokenRetry /
//   getReadStatus 均为 server.js 顶层通用 helper；markdown 走 issueLiteNotify（薄）。
// 仍砍：指派/改派/评估/viewer ACL/状态历史/失败分类/幂等。
// ============================================================

// 4 态排序权重（待处理→处理中→已完成→已归档）
const ISSUE_LITE_STATES = ['待处理', '处理中', '已完成', '已归档'];
// 身份 fallback（生产 SSH 查：示例开发C=10 / 示例用户A=3）；可被系统配置覆盖，不硬编码进业务逻辑
const ISSUE_LITE_FALLBACK = { developerId: 10, ownerId: 3, notifyTargets: [10, 3] };
async function getIssueLiteIdentities() {
    const [devRaw, ownerRaw, targetsRaw] = await Promise.all([
        readSystemConfig('issue_lite_developer_id'),
        readSystemConfig('issue_lite_chat_owner_id'),
        readSystemConfig('issue_lite_notify_target_ids'),
    ]);
    // D-L-5(codex D1D2 审)：配置缺失=用默认(正常不告警)；配置存在但非法(疑似手误)→ warn 后回退，运维可见
    const toInt = (v, fb, key) => {
        if (v === null || v === undefined || String(v).trim() === '') return fb;
        const n = Number(v);
        if (Number.isSafeInteger(n) && n > 0) return n;
        logger.warn(`[数据开发换壳] 系统配置 ${key} 值非法(${v})，回退默认 ${fb}`);
        return fb;
    };
    let targets = ISSUE_LITE_FALLBACK.notifyTargets;
    if (targetsRaw && String(targetsRaw).trim() !== '') {
        const arr = String(targetsRaw).split(',').map(s => Number(String(s).trim())).filter(n => Number.isSafeInteger(n) && n > 0);
        if (arr.length) targets = arr;
        else logger.warn(`[数据开发换壳] 系统配置 issue_lite_notify_target_ids 值非法(${targetsRaw})，回退默认 ${targets.join(',')}`);
    }
    return {
        developerId: toInt(devRaw, ISSUE_LITE_FALLBACK.developerId, 'issue_lite_developer_id'),
        chatOwnerId: toInt(ownerRaw, ISSUE_LITE_FALLBACK.ownerId, 'issue_lite_chat_owner_id'),
        notifyTargetIds: targets,
    };
}
function issueLiteIsAdmin(req) { return req.user && req.user.role === 'admin'; }
// 业务部门白名单（作废与查询优化 v0.1 §7）：与前端 window.PLATFORM_REQUESTER_DEPTS 同源——复用
//   COLLAB_REQUESTER_DEPTS（服务端唯一部门清单），排除系统侧专用 '系统自动'（建单/筛选是业务动作）。
//   函数形式惰性求值：COLLAB_REQUESTER_DEPTS 声明在本段之后，模块加载期直接引用会踩 TDZ；请求期调用安全。
//   历史行的自由文本部门不受影响（无编辑入口，原样展示）。
function issueLiteDeptWhitelist() { return COLLAB_REQUESTER_DEPTS.filter(d => d !== '系统自动'); }

// 列表（支持 status 4 态筛选；待处理/处理中在前，各组内新→旧）
//   作废可见性（作废与查询优化 v0.1 §3.3）：默认 voided_at IS NULL；include_voided=1 仅 admin（非 admin 403）。
app.get('/api/issue-lite', authenticateToken, requireIssueLiteSchemaReady, async (req, res) => {
    try {
        const { status, include_voided, requester_dept, search } = req.query;
        if (status !== undefined && !ISSUE_LITE_STATES.includes(status)) {
            return res.status(400).json({ error: '无效的 status 筛选', code: 'INVALID_STATUS_FILTER' });
        }
        if (include_voided !== undefined && include_voided !== '0' && include_voided !== '1') {
            return res.status(400).json({ error: '无效的 include_voided（仅 0/1）', code: 'INVALID_INCLUDE_VOIDED' });
        }
        if (include_voided === '1' && !issueLiteIsAdmin(req)) {
            return res.status(403).json({ error: '仅管理员可查看已作废登记单', code: 'INCLUDE_VOIDED_ADMIN_ONLY' });
        }
        // 业务部门精确筛选（v0.1 §5.3）：必须 ∈ 服务端白名单（typeof 挡 ?requester_dept=a&b 数组蒙混）
        if (requester_dept !== undefined && requester_dept !== '') {
            if (typeof requester_dept !== 'string' || !issueLiteDeptWhitelist().includes(requester_dept)) {
                return res.status(400).json({ error: '无效的业务部门筛选', code: 'INVALID_DEPT_FILTER' });
            }
        }
        // 关键词（v0.1 §5.3）：匹配 title/description/requester_name/oa_number；参数化 LIKE + 转义 %_\
        //   长度口径 = JS UTF-16 码元（与前端 input maxlength=100 同口径）
        let searchLike = null;
        if (search !== undefined && search !== '') {
            if (typeof search !== 'string') return res.status(400).json({ error: '无效的关键词', code: 'INVALID_SEARCH' });
            const s = search.trim();
            if (s.length > 100) return res.status(400).json({ error: '关键词过长（上限 100 字）', code: 'SEARCH_TOO_LONG' });
            if (s) searchLike = '%' + s.replace(/[\\%_]/g, m => '\\' + m) + '%';
        }
        let sql = 'SELECT * FROM issue_lite WHERE 1=1';
        const params = [];
        if (include_voided !== '1') sql += ' AND voided_at IS NULL';
        if (status) { sql += ' AND status = ?'; params.push(status); }
        if (requester_dept) { sql += ' AND requester_dept = ?'; params.push(requester_dept); }
        if (searchLike) {
            sql += ` AND (title LIKE ? ESCAPE '\\' OR description LIKE ? ESCAPE '\\' OR requester_name LIKE ? ESCAPE '\\' OR oa_number LIKE ? ESCAPE '\\')`;
            params.push(searchLike, searchLike, searchLike, searchLike);
        }
        // 按 4 态权重升序（活跃在前），各组内建单时间新→旧（CASE 值为写死常量，无注入）
        sql += ` ORDER BY CASE status WHEN '待处理' THEN 0 WHEN '处理中' THEN 1 WHEN '已完成' THEN 2 ELSE 3 END ASC, created_at DESC`;
        const rows = await dbAllAsync(sql, params);
        res.json(rows || []);
    } catch (err) {
        logger.error('[数据开发换壳] 列表失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 详情
app.get('/api/issue-lite/:id', authenticateToken, requireIssueLiteSchemaReady, async (req, res) => {
    try {
        const row = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [req.params.id]);
        if (!row) return res.status(404).json({ error: '登记单不存在' });
        // 已作废详情仅 admin 可见（v0.1 §3.3：非 admin 深链接访问返 403，不泄露单据内容）
        if (row.voided_at && !issueLiteIsAdmin(req)) {
            return res.status(403).json({ error: '该登记单已作废，仅管理员可查看', code: 'VOIDED_FORBIDDEN' });
        }
        // 回填权限以服务端当前配置为准，避免配置开发人变更后前端按历史 assignee_id 误显/漏显入口。
        const identities = await getIssueLiteIdentities();
        row.can_estimate = issueLiteIsAdmin(req) || Number(req.user.id) === identities.developerId;
        // 作废权限（v0.1 §3.2 + 末次审 M-1）：非 viewer 且（建单人或 admin）且未归档/未作废——服务端算好，
        //   前端只管显隐（建单人被降为 viewer 后不再投影出作废入口，与 requireNonViewer 写闸口径一致）
        row.can_void = !row.voided_at && row.status !== '已归档' && req.user.role !== 'viewer'
            && (issueLiteIsAdmin(req) || Number(req.user.id) === Number(row.created_by));
        // E2（建单人编辑权限）：编辑资格服务端投影（前端只管显隐，范式同 can_void）——
        //   (admin ∨ 建单人) 且未归档未作废；viewer 不给（含建单人被降 viewer 场景，与 requireNonViewer 写闸口径一致）
        row.can_edit = !row.voided_at && row.status !== '已归档' && req.user.role !== 'viewer'
            && (issueLiteIsAdmin(req) || Number(req.user.id) === Number(row.created_by));
        // E2：编辑留痕随详情返回（轻量，最近 50 条倒序）
        row.edit_logs = await dbAllAsync('SELECT editor_name, changed_fields, created_at FROM issue_lite_edit_logs WHERE issue_lite_id = ? ORDER BY id DESC LIMIT 50', [row.id]) || [];
        res.json(row);
    } catch (err) {
        logger.error('[数据开发换壳] 详情失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// E2（建单人编辑权限，2026-07-23）：录入信息编辑——(admin ∨ 建单人) 且未归档未作废；可编辑字段=建单
//   录入集（title/description/requester_*/req_date/oa_number）；notify_target_id 走既有专用端点不进本口。
//   校验逐条镜像 POST（同文案同 code）；OA 清空回写 datadev-{id} 占位（AFTER INSERT 触发器不覆盖 UPDATE，
//   "OA 恒非空"不变量须显式维护）；留痕 issue_lite_edit_logs 与 UPDATE 同事务。
//   输入面四防线 + transactionActive 范式承 E1（codex 40 号三轮审教训：async handler 必配 body 防线/
//   必填拒 null/可空 null 清空分层/外层 try 兜底）。
app.put('/api/issue-lite/:id', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    let transactionActive = false;
    try {
        const issueId = parseInt(req.params.id, 10);
        if (!Number.isInteger(issueId) || issueId <= 0) return res.status(400).json({ error: '无效的登记单 ID' });
        if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) {
            return res.status(400).json({ error: '请求体格式错误', code: 'INVALID_BODY' });
        }
        const row = await dbGetAsync('SELECT id, status, created_by, voided_at, title, description, requester_name, requester_dept, requester_phone, req_date, oa_number FROM issue_lite WHERE id = ?', [issueId]);
        if (!row) return res.status(404).json({ error: '登记单不存在' });
        const isAdmin = issueLiteIsAdmin(req);
        const isCreator = Number(row.created_by) === Number(req.user.id) && Number(req.user.id) > 0;
        if (!isAdmin && !isCreator) return res.status(403).json({ error: '权限不足：仅建单人本人或管理员可编辑', code: 'NOT_AUTHORIZED_FOR_EDIT' });
        if (row.voided_at) return res.status(409).json({ error: '登记单已作废（只读留痕），不可编辑', code: 'VOIDED_LOCKED' });
        if (row.status === '已归档') return res.status(409).json({ error: '登记单已归档，不可编辑', code: 'TERMINAL_STATE_LOCKED' });

        const { title, description, requester_name, requester_dept, requester_phone, req_date, oa_number } = req.body;
        const fields = [];
        const values = [];
        const changedLabels = [];
        let providedCount = 0;   // H-1：显式提供的可编辑字段数（区分"没提供字段 400"与"提供但全同值 200 no-op"）
        const pushField = (frag, val, label) => { fields.push(frag); values.push(val); changedLabels.push(label); };
        // H-1（codex E2 审）：服务端比对制——逐字段与现值比较，仅真变更进 UPDATE/留痕（审计真实性不依赖
        //   前端判脏）；未变更字段跳过格式/白名单校验（M-2：历史值不受现行规则回溯约束，改无关字段不被阻断）。
        const reqStr = (v, label, code, max) => {
            if (typeof v !== 'string') return { err: `${label}必填`, code };
            const s = v.trim();
            if (!s) return { err: `${label}必填`, code };
            if (max && s.length > max) return { err: `${label}过长（上限 ${max} 字）`, code: code + '_TOO_LONG' };
            return { val: s };
        };
        if (title !== undefined) {
            providedCount++;
            if (typeof title !== 'string') return res.status(400).json({ error: '需求描述必填', code: 'TITLE_REQUIRED' });
            if (title.trim() !== String(row.title || '')) {
                const rt = reqStr(title, '需求描述', 'TITLE_REQUIRED', 200);
                if (rt.err) return res.status(400).json({ error: rt.err, code: rt.code });
                pushField('title = ?', rt.val, '需求描述');
            }
        }
        if (requester_name !== undefined) {
            providedCount++;
            if (typeof requester_name !== 'string') return res.status(400).json({ error: '业务方必填', code: 'REQUESTER_NAME_REQUIRED' });
            if (requester_name.trim() !== String(row.requester_name || '')) {
                const rn = reqStr(requester_name, '业务方', 'REQUESTER_NAME_REQUIRED', 50);
                if (rn.err) return res.status(400).json({ error: rn.err, code: rn.code });
                pushField('requester_name = ?', rn.val, '业务方');
            }
        }
        if (requester_dept !== undefined) {
            providedCount++;
            if (typeof requester_dept !== 'string') return res.status(400).json({ error: '业务部门必填', code: 'REQUESTER_DEPT_REQUIRED' });
            if (requester_dept.trim() !== String(row.requester_dept || '')) {
                const rdept = reqStr(requester_dept, '业务部门', 'REQUESTER_DEPT_REQUIRED', 50);
                if (rdept.err) return res.status(400).json({ error: rdept.err, code: rdept.code });
                if (!issueLiteDeptWhitelist().includes(rdept.val)) {
                    return res.status(400).json({ error: '业务部门不在允许清单（请从下拉选择）', code: 'REQUESTER_DEPT_INVALID' });
                }
                pushField('requester_dept = ?', rdept.val, '业务部门');
            }
        }
        if (requester_phone !== undefined) {
            providedCount++;
            if (typeof requester_phone !== 'string') return res.status(400).json({ error: '业务方手机号必填', code: 'REQUESTER_PHONE_REQUIRED' });
            if (requester_phone.trim() !== String(row.requester_phone || '')) {
                const rp = reqStr(requester_phone, '业务方手机号', 'REQUESTER_PHONE_REQUIRED', 21);
                if (rp.err) return res.status(400).json({ error: rp.err, code: rp.code });
                if (!/^\+?\d{6,20}$/.test(rp.val)) return res.status(400).json({ error: '业务方手机号格式不正确', code: 'REQUESTER_PHONE_INVALID' });
                pushField('requester_phone = ?', rp.val, '业务方手机号');
                // 末次合并审 MED（镜像 correction E3 HIGH-1 / reassign 重置范式）：手机号真变更 → N-est/N2
                //   两套通知四件套+已读一并重置——否则 est/req 的旧「已发/已读」错误归属新手机号，且
                //   already-sent 语义会挡住给新号的首发。N1（notify_*）发平台用户非手机号，不重置。
                fields.push('est_notify_status = NULL', 'est_notify_at = NULL', 'est_notify_message_key = NULL', 'est_notify_read_at = NULL',
                    'req_notify_status = NULL', 'req_notify_at = NULL', 'req_notify_message_key = NULL', 'req_notify_read_at = NULL');
            }
        }
        if (description !== undefined) {
            providedCount++;
            // 可空字段：null/空白=清空（trim 归一对齐前端）。M-5（codex E2 复审）：长度校验挪到比对之后——
            //   历史超长说明未变更时不拦无关编辑（比对制"未变更跳过校验"语义全字段一致）；双侧 trim 归一比较，
            //   防历史尾随空白被虚记为变更。
            if (description !== null && typeof description !== 'string') return res.status(400).json({ error: '补充说明格式错误', code: 'DESCRIPTION_INVALID' });
            const descNorm = description === null ? null : (description.trim() || null);
            const descCurNorm = row.description == null ? null : (String(row.description).trim() || null);
            if (descNorm !== descCurNorm) {
                if (descNorm !== null && descNorm.length > 2000) return res.status(400).json({ error: '补充说明过长（上限 2000 字）', code: 'DESCRIPTION_TOO_LONG' });
                pushField('description = ?', descNorm, '补充说明');
            }
        }
        if (req_date !== undefined) {
            providedCount++;
            let rdClean = null;
            if (req_date !== null && req_date !== '') {
                if (typeof req_date !== 'string') return res.status(400).json({ error: '期望完成时间格式错误', code: 'REQ_DATE_INVALID' });
                rdClean = req_date.trim() || null;
            }
            const rdCur = row.req_date == null ? null : String(row.req_date);
            if (rdClean !== rdCur) {
                if (rdClean !== null) {
                    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rdClean);
                    const dt = m ? new Date(`${rdClean}T00:00:00`) : null;
                    const ok = m && dt && !isNaN(dt.getTime()) && dt.getFullYear() === +m[1] && (dt.getMonth() + 1) === +m[2] && dt.getDate() === +m[3];
                    if (!ok) return res.status(400).json({ error: '期望完成时间非法（应为真实存在的 YYYY-MM-DD）', code: 'REQ_DATE_INVALID' });
                }
                pushField('req_date = ?', rdClean, '期望完成时间');
            }
        }
        if (oa_number !== undefined) {
            providedCount++;
            // M-3（codex E2 审）：编辑口只接受字符串——number 经 JSON 解析对 16-20 位号有精度舍入面（静默
            //   存错号）+ 丢前导零；POST 的 number 兼容是建单期既有口径，编辑新契约不背。
            //   清空/任意 datadev-* 一律归一为本单 datadev-{id}（维护"OA 恒非空"不变量；UPDATE 不触发 INSERT 触发器）。
            let oaClean;
            if (oa_number === null || oa_number === '') oaClean = `datadev-${issueId}`;
            else if (typeof oa_number !== 'string') return res.status(400).json({ error: 'OA 流程号格式错误（须为字符串）', code: 'OA_NUMBER_INVALID' });
            else {
                const t = oa_number.trim();
                if (t === '') oaClean = `datadev-${issueId}`;
                else if (/^datadev-\d+$/i.test(t)) oaClean = `datadev-${issueId}`;
                else if (!/^\d{1,20}$/.test(t)) return res.status(400).json({ error: 'OA 流程号须为 1-20 位纯数字（留空恢复系统占位号）', code: 'OA_NUMBER_INVALID' });
                else oaClean = t;
            }
            const oaCur = row.oa_number == null ? '' : String(row.oa_number);   // == null 判空，防数值 0 被 || 折叠
            if (oaClean !== oaCur) pushField('oa_number = ?', oaClean, 'OA流程号');
        }

        if (providedCount === 0) return res.status(400).json({ error: '无更新字段' });
        if (fields.length === 0) return res.json({ updated: 0 });   // H-1：全同值 no-op——不刷 updated_at、不写留痕
        fields.push(`updated_at = datetime('now','localtime')`);
        values.push(issueId);
        // 三件套：WHERE 复校非终态+归属（非 admin 连 created_by 一起复校，闭 TOCTOU）+ changes 检查 + 失败阻断
        const whereGuard = isAdmin
            ? `WHERE id = ? AND voided_at IS NULL AND status != '已归档'`
            : `WHERE id = ? AND created_by = ? AND voided_at IS NULL AND status != '已归档'`;
        if (!isAdmin) values.push(Number(req.user.id));
        try {
            await dbRunAsync('BEGIN IMMEDIATE');
            transactionActive = true;
            const result = await dbRunAsync(`UPDATE issue_lite SET ${fields.join(', ')} ${whereGuard}`, values);
            if (!result || result.changes === 0) {
                await dbRunAsync('ROLLBACK');
                transactionActive = false;
                return res.status(409).json({ error: '登记单状态或归属已变化，编辑未生效，请刷新查看', code: 'EDIT_NOT_APPLIED' });
            }
            const editorName = req.user.display_name || req.user.username;
            await dbRunAsync(
                `INSERT INTO issue_lite_edit_logs (issue_lite_id, editor_id, editor_name, changed_fields) VALUES (?, ?, ?, ?)`,
                [issueId, Number(req.user.id), editorName, changedLabels.join('、')]
            );
            await dbRunAsync('COMMIT');
            transactionActive = false;
            return res.json({ updated: result.changes });
        } catch (txErr) {
            if (transactionActive) { try { await dbRunAsync('ROLLBACK'); } catch (_) {} transactionActive = false; }
            return res.status(500).json({ error: txErr.message });
        }
    } catch (unexpected) {
        if (transactionActive) { try { await dbRunAsync('ROLLBACK'); } catch (_) {} transactionActive = false; }
        if (!res.headersSent) return res.status(500).json({ error: unexpected.message });
    }
});

// 建单（v0.2）：必填 标题 + 需求人 + 需求部门 + 需求人手机号；开发固定示例开发C(配置)；
//   notify_target_id 选填(建单时选通知对象·限配置的示例开发C/示例用户A)；assignee/created_by 服务端派生。
app.post('/api/issue-lite', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    try {
        const { title, description, oa_number, requester_name, requester_dept, requester_phone, req_date, notify_target_id } = req.body || {};
        // 字符串必填字段统一校验
        const reqStr = (v, label, code, max) => {
            if (typeof v !== 'string') return { err: `${label}必填`, code };
            const s = v.trim();
            if (!s) return { err: `${label}必填`, code };
            if (max && s.length > max) return { err: `${label}过长（上限 ${max} 字）`, code: code + '_TOO_LONG' };
            return { val: s };
        };
        const rt = reqStr(title, '需求描述', 'TITLE_REQUIRED', 200); // 文案统一（2026-07-22 用户拍板）：标题→需求描述（字段仍 title）
        if (rt.err) return res.status(400).json({ error: rt.err, code: rt.code });
        // 文案统一（v0.1 §6.1）：展示层「需求人/需求部门/需求人手机号」→「业务方/业务部门/业务方手机号」；DB 字段不改名
        const rn = reqStr(requester_name, '业务方', 'REQUESTER_NAME_REQUIRED', 50);
        if (rn.err) return res.status(400).json({ error: rn.err, code: rn.code });
        const rdept = reqStr(requester_dept, '业务部门', 'REQUESTER_DEPT_REQUIRED', 50);
        if (rdept.err) return res.status(400).json({ error: rdept.err, code: rdept.code });
        // 业务部门白名单校验（v0.1 §7）：不能只靠前端下拉防绕过；历史行自由文本不受影响（无编辑入口）
        if (!issueLiteDeptWhitelist().includes(rdept.val)) {
            return res.status(400).json({ error: '业务部门不在允许清单（请从下拉选择）', code: 'REQUESTER_DEPT_INVALID' });
        }
        const rp = reqStr(requester_phone, '业务方手机号', 'REQUESTER_PHONE_REQUIRED', 21); // D-L-1：max 21 = 可选 + 前缀 + 20 位数字
        if (rp.err) return res.status(400).json({ error: rp.err, code: rp.code });
        if (!/^\+?\d{6,20}$/.test(rp.val)) return res.status(400).json({ error: '业务方手机号格式不正确', code: 'REQUESTER_PHONE_INVALID' });
        if (description !== undefined && description !== null && typeof description !== 'string') return res.status(400).json({ error: '补充说明格式错误', code: 'DESCRIPTION_INVALID' });
        // OA 号可选（规则参考数据修正 validateInputOaNumber）：留空=不填；填则须 1-20 位纯数字（拒全角/中文/1e3/123abc）
        let oaClean = null;
        if (oa_number !== undefined && oa_number !== null && oa_number !== '') {
            // E-M-1(codex E1E2 审)：强类型——拒数组/对象经 String 蒙混（typeof 只放行 string/number）
            if (typeof oa_number !== 'string' && typeof oa_number !== 'number') return res.status(400).json({ error: 'OA 流程号格式错误', code: 'OA_NUMBER_INVALID' });
            const t = String(oa_number).trim();
            // 复E-M-1(codex E1E2 复审)：纯空白视为不填（不报 400），与留空一致
            if (t === '') oaClean = null;
            else if (!/^\d{1,20}$/.test(t)) return res.status(400).json({ error: 'OA 流程号须为 1-20 位纯数字（留空则不填）', code: 'OA_NUMBER_INVALID' });
            else oaClean = t;
        }
        // req_date 验真实日期（拒 2026-02-31）
        let rdClean = null;
        if (req_date !== undefined && req_date !== null && String(req_date).trim() !== '') {
            rdClean = String(req_date).trim();
            const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(rdClean);
            const dt = m ? new Date(`${rdClean}T00:00:00`) : null;
            const ok = m && dt && !isNaN(dt.getTime()) && dt.getFullYear() === +m[1] && (dt.getMonth() + 1) === +m[2] && dt.getDate() === +m[3];
            if (!ok) return res.status(400).json({ error: '期望完成时间非法（应为真实存在的 YYYY-MM-DD）', code: 'REQ_DATE_INVALID' });
        }
        const identities = await getIssueLiteIdentities();
        // notify_target_id 选填：若填必须 ∈ 配置的通知对象（示例开发C/示例用户A）
        let notifyTargetId = null;
        if (notify_target_id !== undefined && notify_target_id !== null && notify_target_id !== '') {
            // D-M-5(codex D1D2 审)：强类型——拒 [10]/true 经 Number 蒙混成合法 id
            let nt;
            if (typeof notify_target_id === 'number') nt = notify_target_id;
            else if (typeof notify_target_id === 'string' && /^[1-9]\d*$/.test(notify_target_id.trim())) nt = Number(notify_target_id.trim());
            else return res.status(400).json({ error: '通知对象格式错误', code: 'NOTIFY_TARGET_INVALID' });
            if (!Number.isSafeInteger(nt) || !identities.notifyTargetIds.includes(nt)) {
                return res.status(400).json({ error: '通知对象不在允许范围（仅示例开发C/示例用户A）', code: 'NOTIFY_TARGET_INVALID' });
            }
            notifyTargetId = nt;
        }
        // 开发固定为配置的示例开发C——服务端查快照（不接受用户入参 assignee）
        const dev = await dbGetAsync('SELECT id, display_name, username, status FROM users WHERE id = ?', [identities.developerId]);
        if (!dev || dev.status !== 'active') return res.status(500).json({ error: '开发人（示例开发C）账号未配置或未启用，请联系管理员', code: 'DEVELOPER_UNCONFIGURED' });
        const assigneeName = dev.display_name || dev.username || ('user#' + identities.developerId);
        const desc = (description !== null && description !== undefined && String(description).trim() !== '') ? String(description).slice(0, 2000) : null;
        const createdByName = req.user.display_name || req.user.username || ('user#' + req.user.id);
        const result = await dbRunAsync(
            `INSERT INTO issue_lite (title, description, oa_number, requester_name, requester_dept, requester_phone, req_date,
                                     assignee_id, assignee_name, status, notify_target_id, created_by, created_by_name)
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '待处理', ?, ?, ?)`,
            [rt.val, desc, oaClean, rn.val, rdept.val, rp.val, rdClean, dev.id, assigneeName, notifyTargetId, req.user.id, createdByName]);
        // datadev 占位号：由 AFTER INSERT 触发器 trg_issue_lite_datadev_oa 原子补全（codex 19 uxH-3——
        //   应用层两步 INSERT+UPDATE 会留 NULL 残缺单窗口，触发器与 INSERT 同事务无此问题），
        //   下方 SELECT 读回的 row 已含 datadev-{id}。
        const row = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [result.lastID]);
        logger.info(`[数据开发换壳] 建单 #${result.lastID} by ${req.user.username}（需求方 ${rdept.val} ${rn.val}）`);
        res.json({ success: true, issue: row });
    } catch (err) {
        logger.error('[数据开发换壳] 建单失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 状态流转（4 态·轻守卫）：待处理/处理中/已完成/已归档。
//   守卫：① 已归档=终态不可再改 ② 目标=已归档 须 admin ③ 目标=已完成 须填完成说明(≥10)+看板地址(可选)。
//   并发守卫铁律：UPDATE WHERE id=? AND status=<读到的当前态> + 查 changes，冲突返 409 不静默。
//   D-M-2(codex D1D2 审) 转移规则：非归档态之间自由流转（2 人信任·不设刚性矩阵）；已完成↔处理中(reopen)
//     允许，reopen 会清完成痕迹(completed_at/complete_note/board_url)；已归档=唯一终态(admin 置·不可逆)。
app.put('/api/issue-lite/:id/status', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    try {
        const id = req.params.id;
        const { status, complete_note, board_url } = req.body || {};
        if (!ISSUE_LITE_STATES.includes(status)) return res.status(400).json({ error: '无效的目标状态', code: 'INVALID_TARGET_STATUS' });
        const row = await dbGetAsync('SELECT id, status, voided_at FROM issue_lite WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '登记单不存在' });
        if (row.voided_at) return res.status(409).json({ error: '已作废单不可再变更状态', code: 'VOIDED_LOCKED' }); // v0.1 §3.4
        if (row.status === '已归档') return res.status(409).json({ error: '已归档为终态，不可再变更', code: 'ARCHIVED_TERMINAL' });
        if (row.status === status) return res.status(400).json({ error: `已是「${status}」`, code: 'SAME_STATUS' });
        if (status === '已归档' && !issueLiteIsAdmin(req)) return res.status(403).json({ error: '仅管理员可归档', code: 'ARCHIVE_ADMIN_ONLY' });

        // 目标=已完成：完成说明必填(≥10)，看板地址可选(过 sanitizeUrl)
        let noteVal = null, boardVal = null;
        if (status === '已完成') {
            if (typeof complete_note !== 'string' || complete_note.trim().length < 10) {
                return res.status(400).json({ error: '完成说明必填且不少于 10 字', code: 'COMPLETE_NOTE_REQUIRED' });
            }
            noteVal = complete_note.trim().slice(0, 2000);
            if (board_url !== undefined && board_url !== null && String(board_url).trim() !== '') {
                const safe = issueNotify.sanitizeUrl(String(board_url).trim());
                if (!safe) return res.status(400).json({ error: '看板地址非法（须 http/https 且无非法字符）', code: 'BOARD_URL_INVALID' });
                boardVal = safe;
            }
        }

        // 组装 UPDATE：仅 →已完成 时写 completed_at/complete_note/board_url，其余只改 status
        let sql, params;
        if (status === '已完成') {
            sql = `UPDATE issue_lite SET status='已完成', complete_note=?, board_url=?, completed_at=datetime('now','localtime'), updated_at=datetime('now','localtime') WHERE id=? AND status=? AND voided_at IS NULL`;
            params = [noteVal, boardVal, id, row.status];
        } else if (row.status === '已完成' && status !== '已归档') {
            // D-M-3 + 末次审 M-1：reopen(离开已完成)清完成痕迹 + 清 N2 完成通知态（否则新完成周期残留旧"已通知/已读"）
            // fix(2026-07-23 生产实证 bug)：条件补 `status !== '已归档'`——归档是完成后的正常收尾，完成痕迹必须
            //   保留；原条件只判"离开已完成"，已完成→已归档也误走本分支，把 completed_at/complete_note/board_url/
            //   完成通知态全抹（生产 #1 中招·v1.122.0 起存在）。→已归档 落下方"只改 status"分支。
            sql = `UPDATE issue_lite SET status=?, completed_at=NULL, complete_note=NULL, board_url=NULL,
                    req_notify_status=NULL, req_notify_at=NULL, req_notify_message_key=NULL, req_notify_read_at=NULL,
                    updated_at=datetime('now','localtime') WHERE id=? AND status=? AND voided_at IS NULL`;
            params = [status, id, row.status];
        } else {
            sql = `UPDATE issue_lite SET status=?, updated_at=datetime('now','localtime') WHERE id=? AND status=? AND voided_at IS NULL`;
            params = [status, id, row.status];
        }
        const upd = await dbRunAsync(sql, params);
        if (upd.changes === 0) return res.status(409).json({ error: '状态已变化，请刷新后重试', code: 'STATUS_CONFLICT' });
        const updated = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        logger.info(`[数据开发换壳] #${id} 状态 ${row.status}→${status} by ${req.user.username}`);
        res.json({ success: true, issue: updated });
    } catch (err) {
        logger.error('[数据开发换壳] 状态流转失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 回填预计完成时间（照数据修正 estimate 范式）：**仅示例开发C(开发)或 admin 可回填**（E-H-1 codex 审：开发动作）
//   「待处理」回填即自动进「处理中」；「处理中」仅更新预计时间。取代旧手动"开始处理"。已完成/已归档不可再回填。
app.put('/api/issue-lite/:id/estimate', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    try {
        const id = req.params.id;
        const { estimated_at } = req.body || {};
        // E-H-1(codex E1E2 审)：回填是开发动作 → 仅示例开发C(config developerId)或 admin
        const identities = await getIssueLiteIdentities();
        if (req.user.role !== 'admin' && Number(req.user.id) !== identities.developerId) {
            return res.status(403).json({ error: '仅开发（示例开发C）或管理员可回填预计完成时间', code: 'ESTIMATE_NOT_ALLOWED' });
        }
        if (typeof estimated_at !== 'string' || estimated_at.trim() === '') return res.status(400).json({ error: '请填写预计完成时间', code: 'ESTIMATE_REQUIRED' });
        const eta = estimated_at.trim();
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(eta);
        const dt = m ? new Date(`${eta}T00:00:00`) : null;
        const ok = m && dt && !isNaN(dt.getTime()) && dt.getFullYear() === +m[1] && (dt.getMonth() + 1) === +m[2] && dt.getDate() === +m[3];
        if (!ok) return res.status(400).json({ error: '预计完成时间非法（应为真实存在的 YYYY-MM-DD）', code: 'ESTIMATE_INVALID' });
        const row = await dbGetAsync('SELECT id, status, estimated_at, voided_at FROM issue_lite WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '登记单不存在' });
        if (row.voided_at) return res.status(409).json({ error: '已作废单不可再回填预计时间', code: 'VOIDED_LOCKED' }); // v0.1 §3.4
        if (row.status === '已完成' || row.status === '已归档') return res.status(409).json({ error: '已完成/已归档单不可再回填预计时间', code: 'STATUS_LOCKED' });
        // 待处理 → 回填即自动进处理中；处理中 → 仅更新预计时间（并发守卫 WHERE 当前态）
        // E-H-2 + 复E-M-3(codex E1E2 审+复审)：仅当预计时间**真变**才连带清 est_notify_*（旧预计通知作废）；
        //   重存同一 ETA 不清（防误抹已通知/已读状态）。
        const newStatus = row.status === '待处理' ? '处理中' : row.status;
        const clearEst = (row.estimated_at !== eta)
            ? ', est_notify_status=NULL, est_notify_at=NULL, est_notify_message_key=NULL, est_notify_read_at=NULL' : '';
        const upd = await dbRunAsync(
            `UPDATE issue_lite SET estimated_at=?, status=?${clearEst}, updated_at=datetime('now','localtime') WHERE id=? AND status=? AND voided_at IS NULL`,
            [eta, newStatus, id, row.status]);
        if (upd.changes === 0) return res.status(409).json({ error: '状态已变化，请刷新后重试', code: 'STATUS_CONFLICT' });
        const updated = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        logger.info(`[数据开发换壳] #${id} 回填预计完成 ${eta}（${row.status}→${newStatus}）by ${req.user.username}`);
        res.json({ success: true, issue: updated });
    } catch (err) {
        logger.error('[数据开发换壳] 回填预计失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 作废（作废与查询优化 v0.1 §3.1/§3.2）：软作废——不改原 status（保留作废前处于何态的历史事实），
//   写 voided_at/voided_by/voided_by_name/void_reason；不可恢复（本轮无恢复端点）。
//   权限：建单人或 admin（普通用户处理误建/重复登记/业务方撤回）。
//   来源态：待处理/处理中/已完成可作废；已归档不可（已归档=正式锁定终态，不允许二次改变终态语义）；
//   已作废不可重复作废。已完成单作废保留 completed_at/complete_note/board_url（曾经完成的事实不抹）。
//   并发守卫铁律：条件 UPDATE（WHERE voided_at IS NULL AND status=读到的当前态）+ changes 检查，冲突 409。
app.post('/api/issue-lite/:id/void', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    try {
        const id = req.params.id;
        const { reason } = req.body || {};
        if (typeof reason !== 'string' || reason.trim().length < 5) {
            return res.status(400).json({ error: '作废原因必填且不少于 5 字', code: 'VOID_REASON_REQUIRED' });
        }
        const reasonVal = reason.trim();
        if (reasonVal.length > 500) return res.status(400).json({ error: '作废原因过长（上限 500 字）', code: 'VOID_REASON_TOO_LONG' });
        const row = await dbGetAsync('SELECT id, status, created_by, voided_at FROM issue_lite WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '登记单不存在' });
        if (!issueLiteIsAdmin(req) && Number(req.user.id) !== Number(row.created_by)) {
            return res.status(403).json({ error: '仅建单人或管理员可作废', code: 'VOID_NOT_ALLOWED' });
        }
        if (row.voided_at) return res.status(409).json({ error: '该单已作废，不可重复作废', code: 'ALREADY_VOIDED' });
        if (row.status === '已归档') return res.status(409).json({ error: '已归档单不可作废（归档为正式锁定终态）', code: 'ARCHIVED_NOT_VOIDABLE' });
        const voidByName = req.user.display_name || req.user.username || ('user#' + req.user.id);
        const upd = await dbRunAsync(
            `UPDATE issue_lite SET voided_at=datetime('now','localtime'), voided_by=?, voided_by_name=?, void_reason=?,
                    updated_at=datetime('now','localtime') WHERE id=? AND voided_at IS NULL AND status=?`,
            [req.user.id, voidByName, reasonVal, id, row.status]);
        if (upd.changes === 0) {
            // codex 14 M-1：changes=0 重读归类（对齐 D4-M-4 范式）——并发时序下错误码不漂移
            const cur = await dbGetAsync('SELECT status, voided_at FROM issue_lite WHERE id = ?', [id]);
            if (cur && cur.voided_at) return res.status(409).json({ error: '该单已作废，不可重复作废', code: 'ALREADY_VOIDED' });
            if (cur && cur.status === '已归档') return res.status(409).json({ error: '已归档单不可作废（归档为正式锁定终态）', code: 'ARCHIVED_NOT_VOIDABLE' });
            return res.status(409).json({ error: '单据状态已变化，请刷新后重试', code: 'STATE_CHANGED' });
        }
        const updated = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        logger.info(`[数据开发换壳] #${id} 作废（原状态 ${row.status}）by ${req.user.username}：${reasonVal.slice(0, 50)}`);
        res.json({ success: true, issue: updated });
    } catch (err) {
        logger.error('[数据开发换壳] 作废失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 通知落库统一 helper（N1/N-est/N2 共用）：成功落 sent；成功但落库失败→partial_success 不裸 500(防盲重试)；失败落 failed。
//   prefix ∈ {'', 'est_', 'req_'} 为写死常量拼列名(notify_* / est_notify_* / req_notify_*)，非用户输入，无注入。
//   phoneSnapshot（末次合并审 MED，镜像 correction MED-1 收件人乐观锁）：est/req 按手机号发送的调用方传
//   「读时原始 requester_phone」（null→''），回写 WHERE 加 COALESCE(requester_phone,'')=快照——发送在途
//   建单人改号（E2 PUT 已重置通知态）时放弃回写保留 not_sent；N1 发平台用户不传（行为不变）。
async function persistIssueLiteNotifyResult(id, prefix, attemptAt, result, res, phoneSnapshot) {
    const sc = prefix + 'notify_status', ac = prefix + 'notify_at', kc = prefix + 'notify_message_key', rc = prefix + 'notify_read_at';
    const hasLock = phoneSnapshot !== undefined;
    const guard = hasLock ? ` AND COALESCE(requester_phone,'') = ?` : '';
    const gp = hasLock ? [phoneSnapshot] : [];
    if (result.ok) {
        try {
            const upd = await dbRunAsync(`UPDATE issue_lite SET ${sc}='sent', ${ac}=?, ${kc}=?, ${rc}=NULL WHERE id=?${guard}`, [attemptAt, result.message_key, id, ...gp]);
            if (upd.changes === 0) {
                if (hasLock) {
                    // 区分「收件人已变更」与「行丢失」：前者返回引导重新通知，后者维持既有 NOTIFY_SENT_STATE_NOT_SAVED
                    const cur = await dbGetAsync('SELECT requester_phone FROM issue_lite WHERE id = ?', [id]);
                    if (cur && (cur.requester_phone == null ? '' : String(cur.requester_phone)) !== phoneSnapshot) {
                        logger.warn(`[数据开发换壳] #${id} 通知已发送(${prefix})但发送期间业务方手机号被修改，sent 未回写（保留编辑重置的状态）`);
                        return res.json({ success: false, code: 'RECIPIENT_CHANGED_DURING_SEND', delivery_status: 'sent', persist_status: 'skipped', message: '通知已发送给发送时的手机号，但发送期间业务方手机号已被修改，状态保持未发送；请核实新手机号后重新通知' });
                    }
                }
                logger.error(`[数据开发换壳] #${id} 通知已发送(${prefix || 'peer'})但落库未命中 → 勿重复`);
                return res.json({ success: true, partial_success: true, persistence_ok: false, code: 'NOTIFY_SENT_STATE_NOT_SAVED', message_key: result.message_key, warning: '通知已发送，但状态记录未生效，请勿重复发送' });
            }
        } catch (dbErr) {
            logger.error(`[数据开发换壳] #${id} 通知已发送(${prefix || 'peer'})但落库失败：${dbErr.message} → 勿重复`);
            return res.json({ success: true, partial_success: true, persistence_ok: false, code: 'NOTIFY_SENT_STATE_NOT_SAVED', message_key: result.message_key, warning: '通知已发送，但状态记录失败，请勿重复发送' });
        }
        return res.json({ success: true, message_key: result.message_key });
    }
    // D-M-1(codex D1D2 审)：失败分支落库也包 try/catch，DB 异常不吞成裸 500 掩盖发送失败真相
    try {
        const updF = await dbRunAsync(`UPDATE issue_lite SET ${sc}='failed', ${ac}=?, ${kc}=NULL, ${rc}=NULL WHERE id=?${guard}`, [attemptAt, id, ...gp]);
        if (hasLock && updF && updF.changes === 0) logger.warn(`[数据开发换壳] #${id} 通知失败(${prefix})状态未回写：发送期间业务方手机号已变更（保留编辑重置的状态）`);
    } catch (dbErr) {
        logger.error(`[数据开发换壳] #${id} 通知失败(${prefix || 'peer'})落库亦失败：${dbErr.message}`);
    }
    logger.warn(`[数据开发换壳] #${id} 通知失败(${prefix || 'peer'})：${result.reason}`);
    return res.status(502).json({ success: false, ...result.body });
}

// N1 建单通知对方（示例开发C/示例用户A·全手动·可重发）：钉 notify_target_id。复用 sendIssueDingtalkRaw，落 notify_*。
app.post('/api/issue-lite/:id/notify', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    const id = req.params.id;
    const attemptAt = new Date().toISOString();
    try {
        const rec = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        if (!rec) return res.status(404).json({ error: '登记单不存在' });
        if (rec.voided_at) return res.status(409).json({ error: '已作废单不可再通知对方', code: 'VOIDED_LOCKED' }); // v0.1 §3.4：后端是外发权威闸门
        if (rec.status === '已归档') return res.status(409).json({ error: '已归档单不可再通知对方', code: 'ARCHIVED_LOCKED' }); // 末次审 M-2
        if (!rec.notify_target_id) return res.status(400).json({ error: '未指定通知对象（建单时选择或详情页补选示例开发C/示例用户A）', code: 'NO_NOTIFY_TARGET' });
        // D-L-3(codex D1D2 审)：通知对象须 active（停用账号不发）
        const target = await dbGetAsync('SELECT id, display_name, phone, dingtalk_user_id, status FROM users WHERE id = ?', [rec.notify_target_id]);
        if (!target || target.status !== 'active') return res.status(400).json({ error: '通知对象账号不存在或未启用', code: 'TARGET_UNAVAILABLE' });
        const baseUrl = await getSafePlatformBaseUrl();
        const md = issueLiteNotify.buildIssueLitePeerMarkdown(rec, baseUrl);
        const result = await sendIssueDingtalkRaw(target, `📋 新数据开发单：${rec.title}`, md);
        return await persistIssueLiteNotifyResult(id, '', attemptAt, result, res);
    } catch (err) {
        logger.error('[数据开发换壳] N1 通知对方失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 后补通知对象（作废与查询优化 v0.1 用户拍板扩展·第 9 条受作废守卫的写路径）：
//   建单时选"暂不通知"的单，详情页弹窗后补。仅「空缺→有」——已选定不可更改（notify_status/read_at
//   归属已发对象，换人会造成写读语义混乱）。建单人或 admin 可后补；发送仍是独立手动动作（N1 端点）。
app.put('/api/issue-lite/:id/notify-target', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    try {
        const id = req.params.id;
        const { notify_target_id } = req.body || {};
        // 强类型校验（对齐建单 D-M-5 范式：拒 [10]/true 经 Number 蒙混）
        let nt;
        if (typeof notify_target_id === 'number') nt = notify_target_id;
        else if (typeof notify_target_id === 'string' && /^[1-9]\d*$/.test(notify_target_id.trim())) nt = Number(notify_target_id.trim());
        else return res.status(400).json({ error: '通知对象格式错误', code: 'NOTIFY_TARGET_INVALID' });
        const identities = await getIssueLiteIdentities();
        if (!Number.isSafeInteger(nt) || !identities.notifyTargetIds.includes(nt)) {
            return res.status(400).json({ error: '通知对象不在允许范围（仅示例开发C/示例用户A）', code: 'NOTIFY_TARGET_INVALID' });
        }
        const row = await dbGetAsync('SELECT id, status, created_by, notify_target_id, voided_at FROM issue_lite WHERE id = ?', [id]);
        if (!row) return res.status(404).json({ error: '登记单不存在' });
        if (!issueLiteIsAdmin(req) && Number(req.user.id) !== Number(row.created_by)) {
            return res.status(403).json({ error: '仅建单人或管理员可补选通知对象', code: 'NOTIFY_TARGET_NOT_ALLOWED' });
        }
        if (row.voided_at) return res.status(409).json({ error: '已作废单不可补选通知对象', code: 'VOIDED_LOCKED' });
        if (row.status === '已归档') return res.status(409).json({ error: '已归档单不可补选通知对象', code: 'ARCHIVED_LOCKED' });
        if (row.notify_target_id) return res.status(409).json({ error: '通知对象已选定，不可更改（通知状态归属已选对象）', code: 'TARGET_ALREADY_SET' });
        // 末次审 M-2 + 轻复审 L-1（顺序：单据存在/权限/锁定检查之后才做目标校验——错误码优先级正确 +
        //   不向无权者暴露账号启用状态）：后补是不可逆写入（仅空缺→有不可更改）——
        //   ① 拒选本人（口径=「本人」指**操作人**·不通知自己；admin 选自己已被白名单挡[1∉10,3]；
        //     admin 代选建单人属无意义但无害操作，不加建单人比较避免过度约束）
        //   ② 目标账号 active 校验（保证范围=补选时点；后续停用由 N1 发送端点的 TARGET_UNAVAILABLE 复查兜底）
        if (nt === Number(req.user.id)) {
            return res.status(400).json({ error: '不能将本人设为通知对象（不通知自己）', code: 'SELF_NOTIFY_TARGET' });
        }
        const targetUser = await dbGetAsync('SELECT id, status FROM users WHERE id = ?', [nt]);
        if (!targetUser || targetUser.status !== 'active') {
            return res.status(400).json({ error: '通知对象账号不存在或未启用', code: 'TARGET_UNAVAILABLE' });
        }
        const upd = await dbRunAsync(
            `UPDATE issue_lite SET notify_target_id=?, updated_at=datetime('now','localtime')
             WHERE id=? AND notify_target_id IS NULL AND voided_at IS NULL AND status != '已归档'`,
            [nt, id]);
        if (upd.changes === 0) {
            // codex 14 M-1：changes=0 重读归类——并发时序下错误码不漂移
            const cur = await dbGetAsync('SELECT status, voided_at, notify_target_id FROM issue_lite WHERE id = ?', [id]);
            if (cur && cur.voided_at) return res.status(409).json({ error: '已作废单不可补选通知对象', code: 'VOIDED_LOCKED' });
            if (cur && cur.status === '已归档') return res.status(409).json({ error: '已归档单不可补选通知对象', code: 'ARCHIVED_LOCKED' });
            if (cur && cur.notify_target_id) return res.status(409).json({ error: '通知对象已选定，不可更改（通知状态归属已选对象）', code: 'TARGET_ALREADY_SET' });
            return res.status(409).json({ error: '单据状态已变化，请刷新后重试', code: 'STATE_CHANGED' });
        }
        const updated = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        logger.info(`[数据开发换壳] #${id} 后补通知对象 → user#${nt} by ${req.user.username}`);
        res.json({ success: true, issue: updated });
    } catch (err) {
        logger.error('[数据开发换壳] 后补通知对象失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// N2 完成通知业务方（需求人手机号·须已完成·可重发）：复用 sendIssueDingtalkToRequester，落 req_notify_*。
app.post('/api/issue-lite/:id/notify-requester', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    const id = req.params.id;
    const attemptAt = new Date().toISOString();
    try {
        const rec = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        if (!rec) return res.status(404).json({ error: '登记单不存在' });
        if (rec.voided_at) return res.status(409).json({ error: '已作废单不可再通知业务方', code: 'VOIDED_LOCKED' }); // v0.1 §3.4
        if (rec.status !== '已完成' && rec.status !== '已归档') return res.status(400).json({ error: '仅已完成（含已归档）的单可通知业务方', code: 'NOT_COMPLETED' });
        // 末次审 H-1：admin 可跳过完成直接归档→无 completed_at；N2 须真走过完成流程才可发"已完成"通知
        if (!rec.completed_at) return res.status(400).json({ error: '该单未走完成流程（无完成说明），不能发完成通知业务方', code: 'NOT_ACTUALLY_COMPLETED' });
        if (!rec.requester_phone) return res.status(400).json({ error: '业务方手机号为空', code: 'REQUESTER_PHONE_EMPTY' });
        const md = issueLiteNotify.buildIssueLiteRequesterDoneMarkdown(rec);
        const result = await sendIssueDingtalkToRequester(rec.requester_phone, `✅ 数据需求已完成：${rec.title}`, md);
        // 末次合并审 MED：传读时原始手机号快照（收件人乐观锁，发送在途改号不覆盖 E2 编辑重置）
        return await persistIssueLiteNotifyResult(id, 'req_', attemptAt, result, res, rec.requester_phone == null ? '' : String(rec.requester_phone));
    } catch (err) {
        logger.error('[数据开发换壳] N2 通知业务方失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// N-est 通知业务方·预计完成时间（须已回填 estimated_at·可重发）：复用 sendIssueDingtalkToRequester，落 est_notify_*。
app.post('/api/issue-lite/:id/notify-estimate', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    const id = req.params.id;
    const attemptAt = new Date().toISOString();
    try {
        const rec = await dbGetAsync('SELECT * FROM issue_lite WHERE id = ?', [id]);
        if (!rec) return res.status(404).json({ error: '登记单不存在' });
        if (rec.voided_at) return res.status(409).json({ error: '已作废单不可再通知业务方预计', code: 'VOIDED_LOCKED' }); // v0.1 §3.4
        if (!rec.estimated_at) return res.status(400).json({ error: '尚未回填预计完成时间', code: 'NO_ESTIMATE' });
        if (rec.status === '已归档') return res.status(409).json({ error: '已归档单不可再通知业务方预计', code: 'ARCHIVED_LOCKED' });
        if (!rec.requester_phone) return res.status(400).json({ error: '业务方手机号为空', code: 'REQUESTER_PHONE_EMPTY' });
        const md = issueLiteNotify.buildIssueLiteEstimateMarkdown(rec);
        const result = await sendIssueDingtalkToRequester(rec.requester_phone, `⏳ 数据需求已排期：${rec.title}`, md);
        // 末次合并审 MED：传读时原始手机号快照（收件人乐观锁，发送在途改号不覆盖 E2 编辑重置）
        return await persistIssueLiteNotifyResult(id, 'est_', attemptAt, result, res, rec.requester_phone == null ? '' : String(rec.requester_phone));
    } catch (err) {
        logger.error('[数据开发换壳] N-est 通知业务方预计失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// 已读查询（recipient=peer 默认 | estimate | requester）：peer 走 notify_*+notify_target_id(users.id)；
//   estimate/requester 走 est_notify_*/req_notify_*+requester_phone(byPhone 反查)。字段名为写死常量映射(无注入)。首次查到 READ CAS 固化。
app.get('/api/issue-lite/:id/notify-read-status', authenticateToken, requireIssueLiteSchemaReady, async (req, res) => {
    const id = req.params.id;
    // D-L-2(codex D1D2 审)：recipient 非法值不静默当 peer，明确 400
    const rcpRaw = req.query.recipient;
    if (rcpRaw !== undefined && rcpRaw !== 'peer' && rcpRaw !== 'requester' && rcpRaw !== 'estimate') {
        return res.status(400).json({ error: '无效的 recipient（仅 peer/estimate/requester）', code: 'INVALID_RECIPIENT' });
    }
    const recipient = (rcpRaw === 'requester' || rcpRaw === 'estimate') ? rcpRaw : 'peer';
    const fm = recipient === 'requester'
        ? { sc: 'req_notify_status', ac: 'req_notify_at', kc: 'req_notify_message_key', rc: 'req_notify_read_at', byPhone: true }
        : recipient === 'estimate'
        ? { sc: 'est_notify_status', ac: 'est_notify_at', kc: 'est_notify_message_key', rc: 'est_notify_read_at', byPhone: true }
        : { sc: 'notify_status', ac: 'notify_at', kc: 'notify_message_key', rc: 'notify_read_at', byPhone: false };
    try {
        const rec = await dbGetAsync(`SELECT id, notify_target_id, requester_phone, ${fm.sc} AS st, ${fm.ac} AS at, ${fm.kc} AS mkey, ${fm.rc} AS read_at FROM issue_lite WHERE id = ?`, [id]);
        if (!rec) return res.status(404).json({ error: '登记单不存在' });
        if (!rec.at || rec.st !== 'sent') return res.status(400).json({ error: '尚未成功通知', code: 'NOT_NOTIFIED', read: false });
        if (rec.read_at) return res.json({ recipient, read: true, read_status: 'read', read_at: rec.read_at, cached: true });
        if (!rec.mkey) return res.status(400).json({ error: '缺少消息标识', code: 'NO_MESSAGE_KEY', read: false });
        // 已读窗口前置（用户 2026-09-28）：满 7 天未固化已读 → 直接答「超期」，不外呼
        if (dingtalkNotify.isBeyondReadWindow(rec.at, Date.now())) return res.json({ recipient, ...dingtalkNotify.EXPIRED_READ_FIELDS, read_user_count: 0 });

        const [appKey, appSecret, robotCode] = await Promise.all(
            ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig));
        if (!appKey || !appSecret || !robotCode) return res.status(500).json({ error: '钉钉配置未填写', code: 'NO_DINGTALK_CONFIG' });
        let token;
        try { token = await dingtalkNotify.getAccessToken(appKey, appSecret); }
        catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason }); }

        // 解析收件人钉钉 user_id
        let dingUid = '';
        if (fm.byPhone) {
            if (!rec.requester_phone) return res.status(400).json({ error: '业务方手机号为空', code: 'REQUESTER_PHONE_EMPTY', read: false });
            try { const raw = await callDingtalkWithTokenRetry(appKey, appSecret, token, (t) => dingtalkNotify.getUserIdByMobile(t, rec.requester_phone)); dingUid = raw != null ? String(raw).trim() : ''; }
            catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: '业务方钉钉号查询失败：' + cls.hint, reason: cls.reason }); }
        } else {
            const u = await dbGetAsync('SELECT dingtalk_user_id FROM users WHERE id = ?', [rec.notify_target_id]);
            dingUid = u && u.dingtalk_user_id ? String(u.dingtalk_user_id).trim() : '';
        }
        if (!dingUid) return res.json({ recipient, read: false, read_at: null, read_status: 'recipient_unresolved' });

        let readResult;
        try { readResult = await callDingtalkWithTokenRetry(appKey, appSecret, token, (t) => dingtalkNotify.getReadStatus(t, robotCode, rec.mkey)); }
        catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason }); }

        const classification = dingtalkNotify.classifyReadStatus(readResult, dingUid, rec.at, Date.now());
        const myEntry = classification.state === 'read' ? classification : null;
        let readAt = null;
        if (myEntry) {
            const ts = Number(myEntry.readTimestamp) || 0;
            const ms = ts > 1e12 ? ts : (ts > 1e9 ? ts * 1000 : Date.now());
            readAt = formatNotifyReadTime(ms);
            // CAS 固化（防查询期重发换 message_key 误标）——列名写死常量
            const casUpd = await dbRunAsync(`UPDATE issue_lite SET ${fm.rc}=? WHERE id=? AND ${fm.sc}='sent' AND ${fm.kc}=? AND ${fm.rc} IS NULL`, [readAt, id, rec.mkey]);
            if (casUpd.changes === 0) {
                const fresh = await dbGetAsync(`SELECT ${fm.rc} AS read_at FROM issue_lite WHERE id = ?`, [id]);
                return res.json({ recipient, read: !!(fresh && fresh.read_at), read_at: fresh ? fresh.read_at : null, read_status: fresh && fresh.read_at ? 'read' : 'unqueryable', ...(fresh && fresh.read_at ? {} : { unqueryable_reason: 'not_listed' }), superseded: true });
            }
        }
        res.json({ recipient, read_status: classification.state, ...(classification.state === 'unqueryable' ? { unqueryable_reason: classification.reason } : {}), read: !!myEntry, read_at: readAt, read_user_count: (readResult.readUserIds || []).length });
    } catch (err) {
        logger.error('[数据开发换壳] 查已读失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// D4 拉群讨论：仅建单人 或 示例开发C 可拉；成员=需求人(phone反查)+示例开发C(config)+示例用户A(config)；示例用户A恒群主；
//   群名 [数据开发]{title}-讨论（复用数据修正 ≤20 码点规则）。复用 dingtalkNotify.createChatGroup +
//   getUserIdByMobile + addRealChatMember；朴素幂等(查 open_conv_id·落库 WHERE open_conv IS NULL 守并发)。
//   issue_lite 开发固定示例开发C无改派 → 无需 issues 的 assigned_to 乐观锁复杂度。
app.post('/api/issue-lite/:id/create-chat', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    if (!/^[1-9]\d*$/.test(idStr)) return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' }); // D4-M-6(codex 审)
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;
    if (!Number.isSafeInteger(userId) || userId <= 0) return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
    try {
        const rec = await dbGetAsync('SELECT id, title, status, requester_name, requester_phone, created_by, voided_at, dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name FROM issue_lite WHERE id = ?', [id]);
        if (!rec) return res.status(404).json({ error: '登记单不存在' });
        if (rec.voided_at) return res.status(409).json({ error: '已作废单不可再拉群', code: 'VOIDED_LOCKED' }); // v0.1 §3.4：后端是建群权威闸门
        if (rec.status === '已归档') return res.status(409).json({ error: '已归档单不可再拉群', code: 'ARCHIVED_LOCKED' }); // 末次审 M-2
        const identities = await getIssueLiteIdentities();
        // 权限：仅建单人 或 示例开发C 可拉群（viewer 已被 requireNonViewer 挡）
        const isCreator = Number(rec.created_by) > 0 && Number(rec.created_by) === userId;
        const isDeveloper = userId === identities.developerId;
        if (!isCreator && !isDeveloper) return res.status(403).json({ error: '仅建单人或示例开发C可拉起讨论群', code: 'NOT_ALLOWED' });
        // 幂等：已建群直接返回
        const existingOpenConv = String(rec.dingtalk_open_conversation_id || '').trim();
        if (existingOpenConv) return res.json({ message: '该单已有讨论群（请到钉钉客户端查看）', id, chat_id: String(rec.dingtalk_chat_id || '').trim(), open_conversation_id: existingOpenConv, chat_name: String(rec.dingtalk_chat_name || '').trim(), idempotent: true });
        // 凭证
        const [appKey, appSecret, robotCode] = await Promise.all(['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig));
        if (!appKey || !appSecret || !robotCode) return res.status(500).json({ error: '钉钉配置未填写，请管理员先填钉钉凭证', code: 'NO_DINGTALK_CONFIG' });
        // 平台成员 = 示例开发C + 示例用户A（addRealChatMember 排除内置 admin(1)/占位）
        const memberSet = new Set();
        addRealChatMember(memberSet, identities.developerId);
        addRealChatMember(memberSet, identities.chatOwnerId);
        const memberRows = await dbAllAsync(`SELECT id, display_name, phone, dingtalk_user_id FROM users WHERE id IN (${[...memberSet].map(() => '?').join(',')})`, [...memberSet]);
        if (memberRows.length !== memberSet.size) {
            const found = new Set(memberRows.map(r => r.id));
            return res.status(400).json({ error: `群成员账号查询不全，缺 user.id=${[...memberSet].filter(x => !found.has(x)).join(',')}`, code: 'MEMBER_NOT_FOUND' });
        }
        // token
        let token;
        try { token = await dingtalkNotify.getAccessToken(appKey, appSecret); }
        catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: cls.hint, reason: cls.reason, code: 'GETTOKEN_FAILED' }); }
        // 补齐平台成员 dingtalk_user_id（缺则 phone 反查 + 回写 users）
        const dingUserIds = [];
        for (const m of memberRows) {
            let dingUid = String(m.dingtalk_user_id || '').trim();
            const phone = String(m.phone || '').trim();
            if (!dingUid) {
                if (!phone) return res.status(400).json({ error: `${m.display_name || 'user#' + m.id} 未绑定手机号，无法拉入钉钉群`, code: 'NO_PHONE', target_user_id: m.id });
                try {
                    const raw = await dingtalkNotify.getUserIdByMobile(token, phone);
                    dingUid = raw != null ? String(raw).trim() : '';
                    if (!dingUid) return res.status(502).json({ error: `${m.display_name} 钉钉账号反查为空，无法拉入群`, code: 'DINGTALK_USER_LOOKUP_EMPTY', target_user_id: m.id });
                    // D4-M-2(codex 审)：回写单独 try——回写失败(DB异常)不误报成钉钉反查失败，且已有 dingUid 不阻断建群
                    try { await dbRunAsync(`UPDATE users SET dingtalk_user_id=? WHERE id=? AND (dingtalk_user_id IS NULL OR TRIM(dingtalk_user_id)='')`, [dingUid, m.id]); }
                    catch (wbErr) { logger.warn(`[数据开发换壳 拉群] #${id} 回写 users.dingtalk_user_id 失败(不阻断)：${wbErr.message}`); }
                } catch (err) { const cls = dingtalkNotify.classifyError(err); return res.status(502).json({ error: `${m.display_name} 钉钉账号查询失败：${cls.hint}`, code: 'DINGTALK_USER_LOOKUP_FAILED', target_user_id: m.id }); }
            }
            dingUserIds.push({ userId: m.id, dingtalk_user_id: dingUid });
        }
        // 业务方(需求人)手机号反查加入（最佳努力·命中才加·不进 users 用 0 占位 userId）
        const reqPhone = String(rec.requester_phone || '').trim();
        if (/^1\d{10}$/.test(reqPhone)) {
            try {
                const raw = await dingtalkNotify.getUserIdByMobile(token, reqPhone);
                const rUid = raw != null ? String(raw).trim() : '';
                if (rUid && !dingUserIds.some(u => u.dingtalk_user_id === rUid)) dingUserIds.push({ userId: 0, dingtalk_user_id: rUid });
            } catch (err) { logger.warn(`[数据开发换壳 拉群] #${id} 业务方反查失败（降级不加）：${dingtalkNotify.classifyError(err).reason}`); }
        }
        // 最小成群 ≥2
        const uniqueUids = new Set(dingUserIds.map(u => u.dingtalk_user_id).filter(Boolean));
        if (uniqueUids.size < 2) return res.status(400).json({ error: '群成员不足 2 人无法建群（确认示例开发C/示例用户A/业务方已绑钉钉手机号）', code: 'NOT_ENOUGH_MEMBERS' });
        // 群主固定示例用户A(config chatOwnerId)
        const owner = dingUserIds.find(u => u.userId === identities.chatOwnerId);
        if (!owner) return res.status(500).json({ error: '群主（示例用户A）钉钉账号未找到', code: 'OWNER_NOT_FOUND' });
        // 群名 [数据开发]{title}-讨论 ≤20 码点（复用数据修正规则·Array.from 防截半字）
        const rawName = `[数据开发]${String(rec.title || ('#' + id)).trim()}-讨论`;
        const cp = Array.from(rawName);
        const chatName = cp.length > 20 ? cp.slice(0, 20).join('') : rawName;
        // 建群（D4-M-3 codex 审：去重后的钉钉号列表传入·防触发人/成员/业务方解析到同一 dingUid 重复入群）
        let chatRes;
        try { chatRes = await dingtalkNotify.createChatGroup(token, chatName, owner.dingtalk_user_id, [...uniqueUids]); }
        catch (err) { const cls = dingtalkNotify.classifyError(err); logger.warn(`[数据开发换壳 拉群] #${id} chat/create 异常：${cls.reason}`); return res.status(502).json({ error: cls.hint, reason: cls.reason, code: 'CHAT_CREATE_FAILED' }); }
        if (chatRes.errcode !== 0) { const cls = dingtalkNotify.classifyError(chatRes); logger.warn(`[数据开发换壳 拉群] #${id} chat/create 被拒 errcode=${chatRes.errcode}`); return res.status(502).json({ error: cls.hint, errcode: chatRes.errcode, reason: cls.reason, code: 'CHAT_CREATE_REJECTED' }); }
        // D4-H-2(codex 审)：errcode=0 也校验 chatid/openConvId 非空——防钉钉返成功但字段缺失，写空 open_conv 造孤儿群 + 假成功
        const newChatId = String(chatRes.chatid || '').trim();
        const newOpenConv = String(chatRes.openConversationId || '').trim();
        if (!newChatId || !newOpenConv) {
            logger.warn(`[数据开发换壳 拉群] #${id} chat/create errcode=0 但 chatid/openConvId 缺失 → 视为失败(可能孤儿群)`);
            return res.status(502).json({ error: '钉钉建群返回缺少群标识，请重试', code: 'CHAT_CREATE_INCOMPLETE' });
        }
        // 条件落库（open_conv IS NULL 守卫并发后写者·防孤儿群覆盖）
        const upd = await dbRunAsync(
            `UPDATE issue_lite SET dingtalk_chat_id=?, dingtalk_open_conversation_id=?, dingtalk_chat_created_at=datetime('now','localtime'), dingtalk_chat_created_by=?, dingtalk_chat_name=? WHERE id=? AND (dingtalk_open_conversation_id IS NULL OR TRIM(dingtalk_open_conversation_id)='') AND voided_at IS NULL`,
            [newChatId, newOpenConv, userId, chatName, id]);
        if (upd.changes === 0) {
            logger.warn(`[数据开发换壳 拉群] #${id} 落库未命中（并发已建群）·本次 chatid=${newChatId} 可能孤儿群，需群主钉钉手动解散`);
            const fresh = await dbGetAsync('SELECT dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name FROM issue_lite WHERE id=?', [id]);
            const freshOpenConv = String((fresh && fresh.dingtalk_open_conversation_id) || '').trim();
            // D4-M-4(codex 审)：changes=0 但 fresh 也无群 → 非"并发已建"而是记录异常，明确报错不伪装 idempotent
            if (!freshOpenConv) return res.status(500).json({ error: '建群落库异常（单状态可能已变），请刷新后重试', code: 'CHAT_PERSIST_ANOMALY' });
            return res.json({ message: '该单已有讨论群（并发已先建）', id, chat_id: String((fresh && fresh.dingtalk_chat_id) || '').trim(), open_conversation_id: freshOpenConv, idempotent: true });
        }
        logger.info(`[数据开发换壳 拉群] #${id} 建群成功「${chatName}」by ${userName}`);
        res.json({ success: true, id, chat_id: newChatId, open_conversation_id: newOpenConv, chat_name: chatName });
    } catch (err) {
        logger.error('[数据开发换壳] 拉群失败:', err.message);
        res.status(500).json({ error: err.message });
    }
});

// ============================================================
const collabSchema = createCollabSchema({
    db, dbRunAsync, dbGetAsync, dbAllAsync, logger, UPLOAD_DIR,
    recordCoreInitFailure, recordCoreSchemaIncomplete
});
const collab = createDataCollab({
    dingtalkNotify, collabSubmitHelpers, SUBMIT_PASSTHRU_CODES, UPLOAD_DIR,
    logger, isReadonlyLeaderId, requireCollabQualityDualCheckSchemaReady: collabSchema.requireDualCheckSchemaReady, dbRunAsync,
    dbGetAsync, dbAllAsync, mcProbeLib, db,
    decryptPassword, getMssqlPool, getMysqlPool, authenticateToken,
    requireAdmin, requirePublisherOrAdmin, requireNonViewer, requireExporterOrNonViewer,
    readSystemConfig, isNotifyAdminOnSubmitEnabled
});

// ── 需求跟踪录入附件 multer 配置（C4a / v1.0.5 方案 §1.3a）────────────────────
// 「机制复用、各建一张表/各落一个目录」：复用 collab 的 filename 防重名（ts_rand_safeOriginal +
//   latin1→utf8）与扩展名联合白名单逻辑，但**独立 destination**——落 uploads/issues/_pending/{id}/，
//   与 collab 的 _pending/{id}/ 物理隔离，避免 issue #5 与 collab #5 撞同一 pending 目录。
// 落盘位置（用户拍板，偏离方案 §1.3a 字面"平铺 UPLOAD_DIR 根"）：正式目录 uploads/issues/ 子目录，
//   与 collab/ 同级，避免根目录文件随 task/collab 混杂膨胀；file_name 入库存相对路径 'issues/<名>'，
//   DELETE 时 safeDeleteFileSync('issues/<名>', UPLOAD_DIR) 经 path.join + isPathSafe 仍兼容。
// 录入附件是纯描述性材料（OA 截图/示例表/需求文档），不照搬 collab 的版本化/按人锁/seq 复杂度（方案 §1.3a）。
const ISSUE_UPLOAD_BASE = path.join(UPLOAD_DIR, 'issues');
const ISSUE_PENDING_BASE = path.join(ISSUE_UPLOAD_BASE, '_pending');

if (!fs.existsSync(ISSUE_UPLOAD_BASE)) {
    fs.mkdirSync(ISSUE_UPLOAD_BASE, { recursive: true });
}

const issueStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        // 暂存到 issues/_pending/{id}/，先行后传：POST /api/issues/:id/attachments 必带 :id（已存在 issue）
        // 纵深防御（codex C4a H-1 第二层）：endpoint 已挂前置 id 校验中间件拦非法 id，但 destination
        //   自身也不信任原始 req.params.id——非正整数直接 cb(error)，杜绝任何落盘到非预期路径的可能。
        const reqId = req.params.id;
        if (!/^[1-9]\d*$/.test(String(reqId))) {
            return cb(new Error('非法 issue id'));
        }
        const targetDir = path.join(ISSUE_PENDING_BASE, String(reqId));
        try {
            fs.mkdirSync(targetDir, { recursive: true });
            cb(null, targetDir);
        } catch (e) {
            cb(e);
        }
    },
    filename: function (req, file, cb) {
        // Latin1 → UTF-8 修复中文文件名乱码（同 collab 10858 范式，原地 mutate 供 handler 读取）
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const ts = Date.now();
        const rand = Math.round(Math.random() * 1e9);
        const safeOriginal = file.originalname.replace(/[\\/:*?"<>|]/g, '_');
        cb(null, `${ts}_${rand}_${safeOriginal}`);
    }
});

// 附件压缩包支持方案 D9：COLLAB_ALLOWED_EXTS_UNION 本次因 screenshot/data_scope 放开压缩包而连带扩容，
//   但问题跟踪录入不放开压缩包（已决边界）——派生「有效白名单」= 联合白名单剔除压缩包三扩展名，
//   fileFilter 的拒绝消息与显式压缩包拦截均用它，不手写字面量。
const ISSUE_EFFECTIVE_EXTS = COLLAB_ALLOWED_EXTS_UNION.filter(e => !isArchiveExt(e));

const issueUpload = multer({
    storage: issueStorage,
    limits: {
        fileSize: 100 * 1024 * 1024,  // 顶上限 100MB（对齐 collab，防 DoS）
        files: 1                       // 录入附件低频小量，单次 1 个（前端逐个传，规避多文件部分失败回滚）
    },
    fileFilter: function (req, file, cb) {
        // 复用 collab 联合白名单（11 种：图片/xlsx/xls/pdf/docx/sql/txt），覆盖 OA 截图/示例表/文档场景
        const ext = normalizeAttachmentExt(file.originalname);
        if (!ext) {
            return cb(new Error('文件名为空或包含非法字符'));
        }
        if (!COLLAB_ALLOWED_EXTS_UNION.includes(ext)) {
            return cb(new Error(`不支持的扩展名 ${ext}，仅允许 ${ISSUE_EFFECTIVE_EXTS.join('/')}`));
        }
        // 附件压缩包支持方案 D9：联合白名单判定之后追加压缩包显式拦截（问题跟踪录入不放开压缩包）。
        if (isArchiveExt(ext)) {
            return cb(new Error('问题跟踪录入不支持压缩包，仅允许 ' + ISSUE_EFFECTIVE_EXTS.join('/')));
        }
        cb(null, true);
    }
});
if (mcProbeLib) mcProbeLib.bindMulterForProbe(issueUpload);

// ── 数据开发换壳 issue_lite 附件（D3）─────────────────────────────────────────
// 复用 collab 白名单 + 加压缩类型(zip/rar/7z)；直接落 uploads/issue-lite/（低频·不做 _pending 暂存，
//   多写的孤儿文件在 handler 校验 issue 不存在时 unlink 兜底）。不做版本化/按人锁/attachment_type 分级。
const ISSUE_LITE_UPLOAD_BASE = path.join(UPLOAD_DIR, 'issue-lite');
if (!fs.existsSync(ISSUE_LITE_UPLOAD_BASE)) fs.mkdirSync(ISSUE_LITE_UPLOAD_BASE, { recursive: true });
const ISSUE_LITE_ALLOWED_EXTS = Array.from(new Set([...COLLAB_ALLOWED_EXTS_UNION, '.zip', '.rar', '.7z']));
const issueLiteStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        // 纵深防御：id 非正整数直接拒（filename 用 id 拼名，防落非预期路径）
        if (!/^[1-9]\d*$/.test(String(req.params.id))) return cb(new Error('非法 id'));
        cb(null, ISSUE_LITE_UPLOAD_BASE);
    },
    filename: function (req, file, cb) {
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8'); // 中文名乱码修复
        // D3-L-1 + 末次审 M-5 + D6 复审：落盘名截断防 ENAMETOOLONG——Array.from 按码点截断(不截半 emoji/CJK)60 个 +
        //   去 Windows 尾部点/空格(不合法) + 空兜底。原名完整存 DB original_name·此处仅磁盘唯一名。
        const safe = Array.from(file.originalname.replace(/[\\/:*?"<>|]/g, '_')).slice(0, 60).join('').replace(/[. ]+$/, '') || 'file';
        cb(null, `${req.params.id}_${Date.now()}_${Math.round(Math.random() * 1e9)}_${safe}`);
    }
});
const issueLiteUpload = multer({
    storage: issueLiteStorage,
    limits: { fileSize: 200 * 1024 * 1024, files: 1 }, // 200MB（压缩包可能较大·防 DoS）·单文件逐个传
    fileFilter: function (req, file, cb) {
        const ext = normalizeAttachmentExt(file.originalname);
        if (!ext) return cb(new Error('文件名为空或包含非法字符'));
        if (!ISSUE_LITE_ALLOWED_EXTS.includes(ext)) return cb(new Error(`不支持的扩展名 ${ext}，仅允许 ${ISSUE_LITE_ALLOWED_EXTS.join('/')}`));
        cb(null, true);
    }
});
if (mcProbeLib) mcProbeLib.bindMulterForProbe(issueLiteUpload);

// 附件列表（可见性：内部透明口径——对齐 issues/collab 既有范式，任意登录用户可见；D3-H-2 codex 审：
//   列表只暴露 original_name 不暴露内部 file_name·下载走 res.download attachment disposition·白名单无
//   svg/html/js 无内联 XSS 面。2-3 人内部工具·数据对团队透明，不单独加读 ACL）
app.get('/api/issue-lite/:id/attachments', authenticateToken, requireIssueLiteSchemaReady, async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.id)) return res.status(400).json({ error: 'id 必须是正整数' });
    try {
        // codex 14 H-3（写读同源）：附件读端继承详情可见性——已作废单资料仅 admin，防旁路绕过详情 403；
        //   复审 M-1：父单缺失（孤儿数据）fail-closed 404，不放行
        const parent = await dbGetAsync('SELECT id, voided_at FROM issue_lite WHERE id = ?', [req.params.id]);
        if (!parent) return res.status(404).json({ error: '登记单不存在' });
        if (parent.voided_at && !issueLiteIsAdmin(req)) {
            return res.status(403).json({ error: '该登记单已作废，仅管理员可查看', code: 'VOIDED_FORBIDDEN' });
        }
        const rows = await dbAllAsync(
            'SELECT id, issue_lite_id, original_name, file_size, mime_type, uploaded_by, uploaded_by_name, created_at FROM issue_lite_attachments WHERE issue_lite_id = ? ORDER BY created_at ASC',
            [req.params.id]);
        res.json(rows || []);
    } catch (err) { logger.error('[数据开发换壳] 附件列表失败:', err.message); res.status(500).json({ error: err.message }); }
});

// 附件上传（multipart·field 名 files·单文件逐个传）
app.post('/api/issue-lite/:id/attachments', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer,
    (req, res, next) => { // 前置 id 校验（在 multer 之前·纵深防御）
        if (!/^[1-9]\d*$/.test(req.params.id)) return res.status(400).json({ error: 'id 必须是正整数' });
        next();
    },
    (req, res, next) => { // multer 错误捕获（对齐 issues 范式）
        issueLiteUpload.array('files', 1)(req, res, (err) => {
            if (!err) return next();
            const isMulterErr = err && err.name === 'MulterError';
            try { collabSubmitHelpers.cleanupPendingFiles(req.files, logger); } catch (_) {}
            logger.warn(`[数据开发换壳 附件] multer error: ${err.message}`);
            return res.status(400).json({ error: '上传文件失败', code: isMulterErr ? err.code : 'UPLOAD_ERROR', detail: err.message });
        });
    },
    async (req, res) => {
        const id = parseInt(req.params.id, 10);
        const file = Array.isArray(req.files) && req.files.length > 0 ? req.files[0] : null;
        const relPath = file ? path.join('issue-lite', file.filename).replace(/\\/g, '/') : null;
        const cleanup = () => { if (relPath) safeDeleteFileSync(relPath, UPLOAD_DIR); };
        if (!file) return res.status(400).json({ error: '未收到上传文件（field 名应为 files）', code: 'NO_FILE' });
        try {
            const rec = await dbGetAsync('SELECT id, status, voided_at FROM issue_lite WHERE id = ?', [id]);
            if (!rec) { cleanup(); return res.status(404).json({ error: '登记单不存在' }); }
            if (rec.voided_at) { cleanup(); return res.status(409).json({ error: '已作废单不可再传附件', code: 'VOIDED_LOCKED' }); } // v0.1 §3.3：附件只读可下载
            if (rec.status === '已归档') { cleanup(); return res.status(409).json({ error: '已归档单不可再传附件', code: 'ARCHIVED_LOCKED' }); }
            // D3-H-1(codex 审)：单级附件数量上限（防累积占盘·200MB×N 无界增长）
            const cnt = await dbGetAsync('SELECT COUNT(*) AS c FROM issue_lite_attachments WHERE issue_lite_id = ?', [id]);
            if (cnt && cnt.c >= 20) { cleanup(); return res.status(400).json({ error: '单个登记附件数已达上限(20)', code: 'ATTACHMENT_LIMIT' }); }
            const uploaderId = Number(req.user.id);
            const uploaderName = req.user.display_name || req.user.username || ('user#' + uploaderId);
            const fileSize = (typeof file.size === 'number') ? file.size : null;
            const mimeType = (typeof file.mimetype === 'string' && file.mimetype.trim()) ? file.mimetype : null;
            // D3-M-4(codex 审)：条件 INSERT...SELECT 关 TOCTOU——落库瞬间再确认单存在且非归档，changes=0=并发归档/删单
            const result = await dbRunAsync(
                `INSERT INTO issue_lite_attachments (issue_lite_id, file_name, original_name, file_size, mime_type, uploaded_by, uploaded_by_name)
                 SELECT ?,?,?,?,?,?,? FROM issue_lite WHERE id=? AND status != '已归档' AND voided_at IS NULL`,
                [id, relPath, file.originalname, fileSize, mimeType, uploaderId, uploaderName, id]);
            if (result.changes === 0) { cleanup(); return res.status(409).json({ error: '登记单状态已变化（已归档或删除），附件未保存', code: 'STATE_CHANGED' }); }
            logger.info(`[数据开发换壳] #${id} 上传附件 ${file.originalname} by ${req.user.username}`);
            res.json({ success: true, attachment: { id: result.lastID, issue_lite_id: id, original_name: file.originalname, file_size: fileSize, mime_type: mimeType, uploaded_by_name: uploaderName } });
        } catch (err) {
            cleanup();
            logger.error('[数据开发换壳] 附件上传失败:', err.message);
            res.status(500).json({ error: err.message });
        }
    });

// 附件下载（res.download·isPathSafe 兜底防穿越·返回原名）
app.get('/api/issue-lite/attachments/:aid/download', authenticateToken, requireIssueLiteSchemaReady, async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.aid)) return res.status(400).json({ error: 'aid 必须是正整数' });
    try {
        const att = await dbGetAsync('SELECT issue_lite_id, file_name, original_name FROM issue_lite_attachments WHERE id = ?', [req.params.aid]);
        if (!att) return res.status(404).json({ error: '附件不存在' });
        // codex 14 H-3（写读同源）：下载同样继承已作废仅 admin 可见性，防按 aid 直连旁路；
        //   复审 M-1：孤儿附件（父单缺失）fail-closed 404，不放行下载
        const parent = await dbGetAsync('SELECT id, voided_at FROM issue_lite WHERE id = ?', [att.issue_lite_id]);
        if (!parent) return res.status(404).json({ error: '附件所属登记单不存在' });
        if (parent.voided_at && !issueLiteIsAdmin(req)) {
            return res.status(403).json({ error: '该登记单已作废，仅管理员可下载附件', code: 'VOIDED_FORBIDDEN' });
        }
        const fullPath = path.join(UPLOAD_DIR, att.file_name);
        if (!isPathSafe(fullPath, UPLOAD_DIR) || !fs.existsSync(fullPath)) return res.status(404).json({ error: '附件文件不存在' });
        res.download(fullPath, att.original_name || path.basename(att.file_name));
    } catch (err) { logger.error('[数据开发换壳] 附件下载失败:', err.message); res.status(500).json({ error: err.message }); }
});

// 附件删除（上传人或 admin·已归档单锁定仅 admin·safeDeleteFileSync 白名单）
app.delete('/api/issue-lite/attachments/:aid', authenticateToken, requireIssueLiteSchemaReady, requireNonViewer, async (req, res) => {
    if (!/^[1-9]\d*$/.test(req.params.aid)) return res.status(400).json({ error: 'aid 必须是正整数' });
    const isAdmin = req.user.role === 'admin';
    try {
        const att = await dbGetAsync('SELECT id, issue_lite_id, file_name, uploaded_by FROM issue_lite_attachments WHERE id = ?', [req.params.aid]);
        if (!att) return res.status(404).json({ error: '附件不存在' });
        const parent = await dbGetAsync('SELECT id, status, voided_at FROM issue_lite WHERE id = ?', [att.issue_lite_id]);
        // v0.1 §3.3：已作废单附件只读（可列表/下载），不允许删除——admin 也不例外（留痕不可破坏）
        if (parent && parent.voided_at) return res.status(409).json({ error: '已作废单附件不可删除（只读留痕）', code: 'VOIDED_LOCKED' });
        if (parent && parent.status === '已归档' && !isAdmin) return res.status(403).json({ error: '已归档单附件仅管理员可删', code: 'ARCHIVED_LOCKED' });
        if (!isAdmin && Number(att.uploaded_by) !== Number(req.user.id)) return res.status(403).json({ error: '只能删除自己上传的附件', code: 'NOT_UPLOADER' });
        // codex 14 H-2 + 末次审 M-3：条件 DELETE 关 TOCTOU——父单作废（全员）与归档（非 admin）都在删除瞬间原子复查，
        //   前置读检查与删除之间的并发作废/归档不再有窗口
        const del = await dbRunAsync(
            isAdmin
                ? `DELETE FROM issue_lite_attachments WHERE id = ? AND issue_lite_id IN (SELECT id FROM issue_lite WHERE voided_at IS NULL)`
                : `DELETE FROM issue_lite_attachments WHERE id = ? AND issue_lite_id IN (SELECT id FROM issue_lite WHERE voided_at IS NULL AND status != '已归档')`,
            [req.params.aid]);
        if (del.changes === 0) {
            const still = await dbGetAsync('SELECT id FROM issue_lite_attachments WHERE id = ?', [req.params.aid]);
            if (!still) return res.status(404).json({ error: '附件不存在（可能已被并发删除）' });
            const p2 = await dbGetAsync('SELECT status, voided_at FROM issue_lite WHERE id = ?', [att.issue_lite_id]);
            if (p2 && p2.voided_at) return res.status(409).json({ error: '已作废单附件不可删除（只读留痕）', code: 'VOIDED_LOCKED' });
            if (p2 && p2.status === '已归档' && !isAdmin) return res.status(403).json({ error: '已归档单附件仅管理员可删', code: 'ARCHIVED_LOCKED' });
            return res.status(409).json({ error: '附件状态已变化，请刷新后重试', code: 'STATE_CHANGED' });
        }
        // 物理删（最佳努力·白名单内·DB 行已删=逻辑已移除；D3-M-2 codex 审：检查返回值·失败 warn 留痕）
        try {
            const delOk = safeDeleteFileSync(att.file_name, UPLOAD_DIR);
            if (!delOk) logger.warn(`[数据开发换壳] 附件 #${req.params.aid} 物理文件未删除（不存在或越界）：${att.file_name}`);
        } catch (e) { logger.warn(`[数据开发换壳] 附件物理删失败 ${att.file_name}: ${e.message}`); }
        logger.info(`[数据开发换壳] 删附件 #${req.params.aid} by ${req.user.username}`);
        res.json({ success: true });
    } catch (err) { logger.error('[数据开发换壳] 附件删除失败:', err.message); res.status(500).json({ error: err.message }); }
});

app.use(collab.router);

// multer 错误处理（文件过大、超出数量等）
app.use((err, req, res, next) => {
    if (err instanceof multer.MulterError && req.path.startsWith('/api/collab/')) {
        if (err.code === 'LIMIT_FILE_SIZE') return res.status(400).json({ error: '单个文件不能超过 100MB（细分类型上限可能更低，详见错误提示）' });
        if (err.code === 'LIMIT_FILE_COUNT') return res.status(400).json({ error: '单次最多上传 5 个文件' });
        return res.status(400).json({ error: `上传错误: ${err.message}` });
    }
    if (err && err.message && (err.message.startsWith('不支持的') || err.message.startsWith('文件名为空'))) {
        return res.status(400).json({ error: err.message });
    }
    next(err);
});

app.use(collab.routerAfterErr);

// ============================================================
// 数据修正模块 API —— 已抽离至 routes/corrections.js（巨型文件拆分首试点，J2 切换）
//   schema readiness + DDL/migration + 18 端点 + helper 全在模块内（16 deps 局部注入）。
//   实例化点选此（原区3 位置）：16 注入依赖此处均已定义（最晚 COLLAB_CHAT_ADMIN_ID）。
//   initSchema() 在 db 连接回调内调用（M-1 codex 末次审：保持原 correction 建表时序零变更）；
//   readiness 闸门保证建好前 correction 端点 503（首启短暂窗口，与原行为一致）。
// ============================================================
const correctionModule = require('./routes/corrections')({
  logger, db, dbRunAsync, dbGetAsync, dbAllAsync, authenticateToken,
  requireAdmin, requirePublisherOrAdmin, sendIssueDingtalkRaw, UPLOAD_DIR,
  readSystemConfig, COLLAB_CHAT_ADMIN_ID, callDingtalkWithTokenRetry,
  normalizeAttachmentExt, safeDeleteFileSync, maskPhone,
});
// initSchema() 调用见 db 连接回调（busy_timeout + initTable 之后）；此处仅实例化 + 挂载路由。
app.use('/api/corrections', correctionModule.router);

// ============================================================
// 系统迭代模块（业务系统软件迭代跟踪，C1 schema + readiness + 空 router）
//   业务 SSOT = docs/local/系统迭代/系统迭代_方案_20260624_v1.6.md
//   实施 SSOT = docs/local/系统迭代/系统迭代_编码实施方案_20260624_v1.3.md
//   C1 deps 最小档（logger/db/dbXxxAsync/authenticateToken/requireAdmin）；C3b 附件加 UPLOAD_DIR/normalizeAttachmentExt/safeDeleteFileSync/ALLOWED_FILE_DIRS；C5 通知加 sendIssueDingtalkRaw/sendIssueDingtalkToRequester/getSafePlatformBaseUrl。
//   initSchema() 调用见 db 连接回调（correction initSchema 之后，§1.4）；此处仅实例化 + 挂载。
//   ⚠️ 挂载到 /api（§1.3）：router 内只注册 /sys-* 路径，未匹配自动 next() fall-through，不拦截其他 /api/*。
// ============================================================
const sysIterModule = require('./routes/sys-iteration')({
  logger, db, dbRunAsync, dbGetAsync, dbAllAsync, authenticateToken, requireAdmin,
  UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync, ALLOWED_FILE_DIRS,   // C3b 附件
  // C5 通知（复用 issue-tracker 既有发送链路：dev/creator 走 users.id→phone；需求方走 requester_phone 反查；深链 baseUrl）
  sendIssueDingtalkRaw, sendIssueDingtalkToRequester, getSafePlatformBaseUrl,
  // bug 流 Commit ③ 真钉钉建群（复刻 correction create-chat 范式，§5 [审:#7]）；4 项均已在实例化点作用域内（对齐 18506 correction 注入）
  readSystemConfig, COLLAB_CHAT_ADMIN_ID, callDingtalkWithTokenRetry, maskPhone,
  // [部署闸·2026-08-13 用户终裁「组B先行上线暂时不部署」] 先行上线授权入口开关——生产 .env 不设
  //   SYS_FASTLANE_ENABLE ⇒ false ⇒ 授权端点 403，整条快速通道结构性惰性（详见 index.js 端点处注释）。
  //   verify 体系进程内自建 app 不传本字段 ⇒ 模块内缺省启用（测试生态零改动）；生产由本行显式注入，
  //   忘配 env 的失败方向=禁用（对"暂不上线"诉求 fail-closed）。两步化上线时生产 .env 置 1 开启。
  fastlaneAuthorizeEnabled: process.env.SYS_FASTLANE_ENABLE === '1',
  // [超期自动暂缓 方案 v1.5 §八第 5、6 点] 第二个扫描实例（待验证 / 待上线超期自动暂缓）：扫描启用；写入参数只有 .env 的
  //   SYS_OVERDUE_HOLD_WRITE 严格等于 '1' 才写（缺失 / 空 / 其他值 = 关，只计数不写库；启动时读一次，切换须重启）。
  //   隔离实例的关闭由下面展开里的 overdueHoldSweepEnabled: false 覆盖（展开必须在最后）。
  overdueHoldSweepEnabled: true,
  overdueHoldWriteEnabled: process.env.SYS_OVERDUE_HOLD_WRITE === '1',
  expirySweepEnabled: true, // #73: schema ready starts catch-up and daily 08:00 expiry, even if new authorization is disabled.
  // [#106 S1a] 隔离实例默认关闭周期任务（SDH_BACKGROUND_JOBS=on 才开）。正常模式展开空对象，上面的 true 原样生效；
  //   刻意不改写上一行的字面量 true（verify-sys-expiry-sweep-lifecycle 静态解析它）。
  ...(INSTANCE_CONFIG.background === 'on' ? {} : { expirySweepEnabled: false, overdueHoldSweepEnabled: false }),
});
app.use('/api', sysIterModule.router);

// ============================================================
// 周期取数推送模块（手动触发·占位符日期·钉钉推送，仅 admin 独立新模块）
//   业务 SSOT = docs/local/周期取数推送/周期取数推送模块_方案_20260703_v1.0.md
//   任务书 SSOT = docs/local/周期取数推送/周期取数推送_Sonnet任务书_20260705_v1.0.md
//   集成点1 deps 最小档（logger/db/dbXxxAsync/authenticateToken/requireAdmin）；
//   集成点2（③跑数落盘/④钉钉推送）扩 getMssqlPool/getMysqlPool（source 全量执行）+ readSystemConfig
//   （钉钉凭证）+ maskPhone（日志脱敏）+ decryptPassword（db_connections.password 解密，任务书附录 A.1
//   未列出但功能必需——对齐 collab-submit 现成范式 server.js:14412-14415，自审已标注此为清单外补充项）。
//   ⚠️ 结果 xlsx 落盘目录 periodic-results/ 由 periodic-fetch 模块自管（不注入 UPLOAD_DIR/
//   ALLOWED_FILE_DIRS——避免把含身份证/银行账号的敏感结果目录混进存量公开目录白名单，见方案 §4.4）。
//   钉钉发文件/手机号反查详情走模块内直接 require('../../utils/dingtalk-notify')（stateless，同 sys-iteration
//   对 dingtalkNotify 的处理方式，不注入）。
//   initSchema() 调用见 db 连接回调（sys-iteration initSchema 之后，同位置同时序）；此处仅实例化 + 挂载。
//   ⚠️ 挂载到 /api：router 内只注册 /periodic-tasks* 路径，未匹配自动 next() fall-through，不拦截其他 /api/*。
// ============================================================
const periodicFetchModule = require('./routes/periodic-fetch')({
  logger, db, dbRunAsync, dbGetAsync, dbAllAsync, authenticateToken, requireAdmin,
  getMssqlPool, getMysqlPool, readSystemConfig, maskPhone, decryptPassword,
});
app.use('/api', periodicFetchModule.router);

// ============================================================
// 零星事项台账（快速通道，sys_quick_log）模块——工厂/DI 范式对齐 sys-iteration 挂载方式，
//   但 schema 建表不在本模块内（照 issue_lite 直接建在 server.js db 连接回调前，见上方 db.serialize 块），
//   故本模块无 initSchema，仅实例化 + 挂载路由。deps 最小档：与 sys-iteration 内部基础设施零交集
//   （不注入状态机/mutex/通知链路），仅取用附件基础设施（UPLOAD_DIR/normalizeAttachmentExt/
//   safeDeleteFileSync/COLLAB_ALLOWED_EXTS_UNION）+ 鉴权中间件 + 本模块专属 schema readiness 闸门。
//   ⚠️ 挂载到 /api：router 内只注册 /quick-logs* 路径，未匹配自动 next() fall-through，不拦截其他 /api/*。
// ============================================================
const quickLogModule = require('./routes/quick-log')({
  logger, dbRunAsync, dbGetAsync, dbAllAsync, authenticateToken, requireAdmin,
  requireQuickLogSchemaReady, UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync,
  COLLAB_ALLOWED_EXTS_UNION,
});
app.use('/api', quickLogModule.router);

// ============================================================
// 历史台账归档模块（Phase A2：schema 三表 + readiness 闸门；Phase A3：只读端点四枚 + 权限矩阵）
//   业务方案 SSOT = docs/local/历史台账归档/历史台账归档_方案_20260820_v1.0.md §5/§6/§7
//   工厂/DI 范式对齐 periodic-fetch（schema 建表内嵌本模块，非像 quick-log 那样建在 server.js）；
//   本处仅 require + 工厂实例化 + 挂载路由——initSchema() 调用挪到上方 db 连接回调内（M1 修正，
//   与 correction/sys-iteration/periodic-fetch 三先例同位置同时序，防 DDL 抢跑 busy_timeout 撞
//   SQLITE_BUSY 永久 503）。此处 const 声明先于该回调的实际执行完成，回调内引用无 TDZ 问题。
//   router 已挂载四枚只读端点（GET datasets / datasets/:key/rows / rows/:id / images/:batchId/:file，
//   均 authenticateToken→requireAdmin→requireLegacyArchiveSchemaReady），不拦截其他 /api/*。
// ============================================================
const legacyArchiveModule = require('./routes/legacy-archive')({
  logger, dbRunAsync, dbGetAsync, dbAllAsync, authenticateToken, requireAdmin, UPLOAD_DIR,
});
app.use('/api', legacyArchiveModule.router);

// ============================================================
// 模型实现对象（#77 C2b-1，方案 v0.9 §4.3）：对象 / 挂接 API、输入校验、权限、整组替换互斥与事务、config_rev 递增与留痕。
//   工厂 / DI 范式对齐上方各模块；两表建在 initTable（model_change_logs 之后），本模块无 initSchema。
//   请求体上限中间件在文件前部、全局 bodyParser 之前（IMPL_OBJECT_BODY_PATHS）。
//   C1b2 起 DELETE /api/models/:id 在 lifecycle.js 的删除事务里直接调事务内层 removeLinksForDeletedModelTx 删关系，不再经本模块返回的 removeLinksForDeletedModel（保留给 P57 用例）。
//   ⚠️ 路由按 /api/model-impl-objects* 与 /api/models/:id/impl-links 注册，未匹配自动 next()，不拦截其他 /api/*。
// ============================================================
const implObjectsModule = require('./routes/model-center/impl-objects')({
    purgeAccount: lifecycleModule.purgeAccount,
  db, logger, authenticateToken, requireAdmin, requireNonViewer, canEditModel,
  writeLock: mcWriteLock,   // #121 C1a1：共用写锁（必填，缺了工厂抛错）
  verifyEnabled: true,   // C2b-2：三端核验显式开关（仿 expirySweepEnabled，只有严格等于 true 才启用）；本地副本想关闭就改成 false 或删掉本行
  getMssqlPool, decryptPassword,   // C2b-2 三端核验：读生产定义（参数化）与连接解密，沿用平台既有函数，不新增依赖
  // [#106 S1a] 隔离实例默认关闭三端核验（会连外部库；SDH_BACKGROUND_JOBS=on 才开）。正常模式展开空对象，上面的 true 原样生效；
  //   刻意不改写 verifyEnabled: true 那一行（verify-model-impl-verify L-e 静态解析它、V-29 变异按整行文本删除它）。
  ...(INSTANCE_CONFIG.background === 'on' ? {} : { verifyEnabled: false }),
});
app.use('/api', implObjectsModule.router);

// #77 C2b-3：GET /api/models/:id/relations（上游 / 下游 / 对象 / objectState）+ 列表 rel 计数（server.js 的 GET /api/models 在请求时调用 attachRelCounts）。
//   复用 impl-objects 的「有效关系」过滤（listModelObjects / countObjectsByModel）。
const modelRelationsModule = createModelRelations({ db, logger, authenticateToken, implObjects: implObjectsModule });
app.use('/api', modelRelationsModule.router);

// ============================================================
// 信息化资产轻量台账（长任务 D · C1 事务底座）：D10 独立连接 itDb（同一 DB_FILE 另开连接）+
//   itTxnMutex 读写串行；deps 不注入共享连接助手（方案 §12）。
// ============================================================
const itLedgerModule = require('./routes/it-ledger')({
  logger, DB_FILE, authenticateToken, requireAdmin,
  // [#106 S1a · 偏差 A3] 隔离模式把对账附件 / 巡检单附件目录落到数据根下；正常模式不传（展开空对象），保持模块自带的默认路径。
  //   注意注入键名是 reconcileStorageDir（routes/it-ledger/index.js:3405 传给 reconciles 的 storageDir），不是 storageDir。
  ...(INSTANCE_CONFIG.mode === 'isolated' ? {
    reconcileStorageDir: INSTANCE_CONFIG.itReconcileDir,
    inspectionSheetStorageDir: INSTANCE_CONFIG.itInspectionSheetDir,
    // [#106 S1b] 设备巡检采集（PowerShell）在隔离实例拒绝执行，且不读巡检配置文件（见 inspection-collector.js createCollector）
    inspectionExternalDisabled: true,
  } : {}),
});
app.use('/api', itLedgerModule.router);

// 项目管理（系统建设记录，#113）：独立连接 + 模块锁，deps 不注入共享连接助手；路由只注册 /sysbuild*。
const sysbuildModule = require('./routes/sysbuild')({
  logger, DB_FILE, authenticateToken, UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync, COLLAB_ALLOWED_EXTS_UNION,
  READONLY_LEADER_IDS, WRITE_ALLOWED_ROLES,
  // C6b 通知：钉钉模块对象与配置读取（readSystemConfig 解密 system_configs）；backgroundJobs = 后台任务开关为 on 时模块就绪后才扫描补发（隔离实例默认 off）
  dingtalkNotify, readSystemConfig, backgroundJobs: INSTANCE_CONFIG.background === 'on',
});
app.use('/api', sysbuildModule.router);

// 故障记录：复用项目管理模块的连接层（独立连接 + 写事务），路由只注册 /incidents*；附件落 uploads/incident/（受限目录，只经登录接口下载）。
const incidentModule = require('./routes/incident')({
  logger, DB_FILE, authenticateToken, UPLOAD_DIR, normalizeAttachmentExt, safeDeleteFileSync, COLLAB_ALLOWED_EXTS_UNION,
  dingtalkNotify, readSystemConfig, sendIssueDingtalkRaw, getSafePlatformBaseUrl, callDingtalkWithTokenRetry,
  // 测试钩子开关：照 sysbuild 的注入不传（工厂里缺省为关）
});
app.use('/api', incidentModule.router);

// ============================================================
// MCP Demo - 数仓对话查询
// ============================================================

/**
 * 解析用户自然语言查询意图
 */
function parseUserQuery(message) {
    const msg = message.trim().toLowerCase();

    // 帮助 / 功能介绍
    if (/帮助|help|能做什么|功能|你好/.test(msg)) {
        return { intent: 'help' };
    }

    // 列出所有表
    if (/(?:所有|全部|哪些|列出|查看).*表|表.*(?:列表|清单|目录)|list.*table/i.test(msg)) {
        return { intent: 'list_tables' };
    }

    // 表结构 / 字段
    const describeMatch = msg.match(/(?:(.+?)的)?(?:结构|字段|列|schema|describe|定义|有哪些字段)/);
    if (describeMatch) {
        const tableName = extractTableName(message) || describeMatch[1]?.trim();
        return { intent: 'describe_table', table: tableName };
    }

    // 分组统计（图表） — 必须在 count_rows 之前匹配
    if (/(?:按|分|各|每个|group\s*by).*(?:统计|分布|数量|多少|汇总)/.test(msg) || /(?:统计|分布|数量|汇总).*(?:按|分|各)/.test(msg)) {
        // 识别分组维度
        let groupBy = null;
        if (/年度|年份|每年|按年|逐年|year/i.test(msg)) groupBy = 'year';
        else if (/月度|月份|每月|按月|逐月|month/i.test(msg)) groupBy = 'month';
        else if (/季度|每季|按季|quarter/i.test(msg)) groupBy = 'quarter';
        else if (/schema/i.test(msg) || /库/.test(msg)) groupBy = 'schema';
        else if (/类型|type/i.test(msg)) groupBy = 'type';
        else if (/分层|层级|layer|ods|dwd|dim/i.test(msg)) groupBy = 'layer';
        // 识别时间字段（可选指定）
        let dateField = null;
        if (/签约|签订|signing/i.test(msg)) dateField = 'SigningDate';
        else if (/创建|create/i.test(msg)) dateField = 'CreateTime';
        else if (/开始|begin|start/i.test(msg)) dateField = 'BeginDate';
        else if (/结束|end/i.test(msg)) dateField = 'EndDate';
        else if (/提交|submit/i.test(msg)) dateField = 'SubmitDate';
        const tableName = extractTableName(message);
        return { intent: 'group_count', table: tableName, groupBy, dateField };
    }

    // 样本数据 / 查看数据 — 必须在 count_rows 之前，避免"10条"被误匹配为行数统计
    if (/(?:最近|样本|示例|预览|sample|preview|top)\d*|前\s*\d+|\d+\s*条/.test(msg)) {
        const tableName = extractTableName(message);
        const limitMatch = msg.match(/(?:前|最近|top)\s*(\d+)|\b(\d+)\s*条/);
        const limit = limitMatch ? Math.min(parseInt(limitMatch[1] || limitMatch[2]), 50) : 10;
        return { intent: 'sample_data', table: tableName, limit };
    }

    // 数据量 / 行数统计
    if (/(?:多少|数量|行数|总数|统计|count)/.test(msg)) {
        const tableName = extractTableName(message);
        return { intent: 'count_rows', table: tableName };
    }

    // 兜底
    return { intent: 'unknown' };
}

/**
 * 从用户输入中提取表名
 */
function extractTableName(message) {
    // 匹配 ods_xxx_df / dwd_xxx_df / dim_xxx 等数仓表名模式
    const tablePattern = message.match(/\b((?:ods|dwd|dws|dim|ads|stg|biz)_[\w]+)\b/i);
    if (tablePattern) return tablePattern[1];

    // 匹配 schema.table 模式
    const schemaTable = message.match(/\b(\w+\.\w+)\b/);
    if (schemaTable) return schemaTable[1];

    // 匹配"合同主表"等中文别名
    const aliasMap = {
        '合同主表': 'ods_contract_df',
        '合同表': 'ods_contract_df',
        '合同': 'ods_contract_df',
        '合同续签': 'ods_contract_original_df',
        '续签表': 'ods_contract_original_df'
    };
    for (const [alias, name] of Object.entries(aliasMap)) {
        if (message.includes(alias)) return name;
    }

    return null;
}

/**
 * 获取数仓连接池的辅助函数
 */
async function getWarehousePool() {
    const conn = await dbGetAsync(
        "SELECT * FROM db_connections WHERE is_default = 1 AND (connection_type = 'warehouse' OR connection_type IS NULL) LIMIT 1"
    );
    if (!conn) return { pool: null, error: '未配置默认数仓连接' };

    const password = decryptPassword(conn.password);
    const pool = await getMssqlPool({
        host: conn.host,
        port: conn.port,
        database: conn.database,
        username: conn.username,
        password: password
    });
    return { pool, schema: conn.default_schema || 'dbo' };
}

/**
 * 验证表名是否存在于数仓
 */
async function validateTableName(pool, schema, tableName) {
    // 解析 schema.table
    let tSchema = schema;
    let tName = tableName;
    if (tableName.includes('.')) {
        const parts = tableName.split('.');
        tSchema = parts[0];
        tName = parts[1];
    }
    const result = await pool.request()
        .input('schema', sql.NVarChar, tSchema)
        .input('table', sql.NVarChar, tName)
        .query(`SELECT 1 FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table AND TABLE_TYPE = 'BASE TABLE'`);
    return { valid: result.recordset.length > 0, schema: tSchema, table: tName };
}

app.post('/api/mcp-demo/chat', authenticateToken, async (req, res) => {
    const { message } = req.body;
    if (!message || !message.trim()) {
        return res.status(400).json({ type: 'error', message: '请输入查询内容' });
    }

    const parsed = parseUserQuery(message);
    logger.info(`MCP Demo - intent: ${parsed.intent}, table: ${parsed.table || 'N/A'}, message: "${message}"`);

    try {
        // help 不需要数据库连接
        if (parsed.intent === 'help') {
            return res.json({
                type: 'text',
                message: `我支持以下操作：\n\n- **查看所有表**：输入"数仓里有哪些表"\n- **查看表结构**：输入"ods_contract_df 的字段"\n- **统计行数**：输入"合同表有多少条数据"\n- **查看样本数据**：输入"查看合同主表前10条数据"\n\n你也可以直接输入数仓表名（如 \`ods_contract_df\`），我会自动识别。`
            });
        }

        if (parsed.intent === 'unknown') {
            return res.json({
                type: 'text',
                message: `抱歉，我没能理解你的意图。试试这些表达方式：\n\n- "查看所有表"\n- "ods_contract_df 有哪些字段"\n- "合同表有多少条数据"\n- "查看最近10条合同数据"`
            });
        }

        // 以下意图都需要数仓连接
        const { pool, schema: defaultSchema, error } = await getWarehousePool();
        if (!pool) {
            return res.json({ type: 'error', message: error });
        }

        // --- list_tables ---
        if (parsed.intent === 'list_tables') {
            const sqlText = `SELECT TABLE_SCHEMA, TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' ORDER BY TABLE_SCHEMA, TABLE_NAME`;
            const result = await pool.request().query(sqlText);
            const tables = result.recordset;
            return res.json({
                type: 'table',
                tool_name: 'list_tables',
                sql: sqlText,
                message: `数仓中共有 **${tables.length}** 张表：`,
                columns: ['TABLE_SCHEMA', 'TABLE_NAME'],
                data: tables,
                total_count: tables.length
            });
        }

        // --- describe_table ---
        if (parsed.intent === 'describe_table') {
            if (!parsed.table) {
                return res.json({ type: 'text', message: '请告诉我要查看哪张表的结构，例如："ods_contract_df 的字段"' });
            }
            const { valid, schema: tSchema, table: tName } = await validateTableName(pool, defaultSchema, parsed.table);
            if (!valid) {
                return res.json({ type: 'error', message: `表 \`${parsed.table}\` 不存在，请检查表名是否正确。` });
            }
            const sqlText = `SELECT c.COLUMN_NAME, c.DATA_TYPE + CASE WHEN c.DATA_TYPE IN ('varchar','nvarchar','char','nchar') THEN '(' + CASE WHEN c.CHARACTER_MAXIMUM_LENGTH = -1 THEN 'MAX' ELSE CAST(c.CHARACTER_MAXIMUM_LENGTH AS VARCHAR) END + ')' WHEN c.DATA_TYPE IN ('decimal','numeric') THEN '(' + CAST(c.NUMERIC_PRECISION AS VARCHAR) + ',' + CAST(c.NUMERIC_SCALE AS VARCHAR) + ')' ELSE '' END AS DATA_TYPE_FULL, c.IS_NULLABLE, ISNULL(CAST(ep.value AS NVARCHAR(500)),'') AS COLUMN_COMMENT FROM INFORMATION_SCHEMA.COLUMNS c LEFT JOIN sys.columns sc ON sc.name = c.COLUMN_NAME AND sc.object_id = OBJECT_ID('${tSchema}.${tName}') LEFT JOIN sys.extended_properties ep ON ep.major_id = sc.object_id AND ep.minor_id = sc.column_id AND ep.name = 'MS_Description' AND ep.class = 1 WHERE c.TABLE_SCHEMA = '${tSchema}' AND c.TABLE_NAME = '${tName}' ORDER BY c.ORDINAL_POSITION`;
            // 实际执行使用参数化
            const result = await pool.request()
                .input('schema', sql.NVarChar, tSchema)
                .input('table', sql.NVarChar, tName)
                .query(`
                    SELECT
                        c.COLUMN_NAME,
                        c.DATA_TYPE +
                            CASE
                                WHEN c.DATA_TYPE IN ('varchar','nvarchar','char','nchar')
                                    THEN '(' + CASE WHEN c.CHARACTER_MAXIMUM_LENGTH = -1 THEN 'MAX' ELSE CAST(c.CHARACTER_MAXIMUM_LENGTH AS VARCHAR) END + ')'
                                WHEN c.DATA_TYPE IN ('decimal','numeric')
                                    THEN '(' + CAST(c.NUMERIC_PRECISION AS VARCHAR) + ',' + CAST(c.NUMERIC_SCALE AS VARCHAR) + ')'
                                ELSE ''
                            END AS DATA_TYPE_FULL,
                        c.IS_NULLABLE,
                        ISNULL(CAST(ep.value AS NVARCHAR(500)), '') AS COLUMN_COMMENT
                    FROM INFORMATION_SCHEMA.COLUMNS c
                    LEFT JOIN sys.columns sc ON sc.name = c.COLUMN_NAME
                        AND sc.object_id = OBJECT_ID(@schema + '.' + @table)
                    LEFT JOIN sys.extended_properties ep ON ep.major_id = sc.object_id
                        AND ep.minor_id = sc.column_id
                        AND ep.name = 'MS_Description' AND ep.class = 1
                    WHERE c.TABLE_SCHEMA = @schema AND c.TABLE_NAME = @table
                    ORDER BY c.ORDINAL_POSITION
                `);
            return res.json({
                type: 'table',
                tool_name: 'describe_table',
                sql: sqlText,
                message: `表 **${tSchema}.${tName}** 共有 **${result.recordset.length}** 个字段：`,
                columns: ['COLUMN_NAME', 'DATA_TYPE_FULL', 'IS_NULLABLE', 'COLUMN_COMMENT'],
                data: result.recordset,
                total_count: result.recordset.length
            });
        }

        // --- group_count (图表) ---
        if (parsed.intent === 'group_count') {
            let sqlText, chartTitle;
            const timeGroupBy = ['year', 'month', 'quarter'].includes(parsed.groupBy);

            if (timeGroupBy && parsed.table) {
                // 按时间维度分组（年度/月度/季度）
                const { valid, schema: tSchema, table: tName } = await validateTableName(pool, defaultSchema, parsed.table);
                if (!valid) {
                    return res.json({ type: 'error', message: `表 \`${parsed.table}\` 不存在。` });
                }
                // 确定时间字段：优先用户指定，其次自动检测
                let dateCol = parsed.dateField;
                if (!dateCol) {
                    const dateColResult = await pool.request()
                        .input('schema', sql.NVarChar, tSchema)
                        .input('table', sql.NVarChar, tName)
                        .query(`SELECT TOP 1 COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table AND DATA_TYPE IN ('date','datetime','datetime2','smalldatetime') AND COLUMN_NAME NOT LIKE 'dw[_]%' ORDER BY ORDINAL_POSITION`);
                    if (dateColResult.recordset.length === 0) {
                        return res.json({ type: 'text', message: `表 **${tName}** 中没有找到日期类型字段，无法按时间分组。` });
                    }
                    dateCol = dateColResult.recordset[0].COLUMN_NAME;
                }
                // 验证字段存在
                const colCheck = await pool.request()
                    .input('schema', sql.NVarChar, tSchema)
                    .input('table', sql.NVarChar, tName)
                    .input('column', sql.NVarChar, dateCol)
                    .query(`SELECT 1 FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table AND COLUMN_NAME = @column`);
                if (colCheck.recordset.length === 0) {
                    return res.json({ type: 'error', message: `字段 \`${dateCol}\` 不存在于表 ${tName}。` });
                }

                const periodLabels = { year: '年度', month: '月度', quarter: '季度' };
                if (parsed.groupBy === 'year') {
                    sqlText = `SELECT CAST(YEAR([${dateCol}]) AS VARCHAR) AS label, COUNT(*) AS value FROM [${tSchema}].[${tName}] WHERE [${dateCol}] IS NOT NULL GROUP BY YEAR([${dateCol}]) ORDER BY label`;
                    chartTitle = `${tName} 按${periodLabels.year}统计（${dateCol}）`;
                } else if (parsed.groupBy === 'month') {
                    sqlText = `SELECT FORMAT([${dateCol}], 'yyyy-MM') AS label, COUNT(*) AS value FROM [${tSchema}].[${tName}] WHERE [${dateCol}] IS NOT NULL GROUP BY FORMAT([${dateCol}], 'yyyy-MM') ORDER BY label`;
                    chartTitle = `${tName} 按${periodLabels.month}统计（${dateCol}）`;
                } else if (parsed.groupBy === 'quarter') {
                    sqlText = `SELECT CAST(YEAR([${dateCol}]) AS VARCHAR) + '-Q' + CAST(DATEPART(QUARTER, [${dateCol}]) AS VARCHAR) AS label, COUNT(*) AS value FROM [${tSchema}].[${tName}] WHERE [${dateCol}] IS NOT NULL GROUP BY YEAR([${dateCol}]), DATEPART(QUARTER, [${dateCol}]) ORDER BY label`;
                    chartTitle = `${tName} 按${periodLabels.quarter}统计（${dateCol}）`;
                }
            } else if (timeGroupBy && !parsed.table) {
                return res.json({ type: 'text', message: '按时间维度统计需要指定表名，例如："按年度统计合同主表数据"' });
            } else if (parsed.groupBy === 'schema' || (!parsed.groupBy && !parsed.table)) {
                sqlText = `SELECT TABLE_SCHEMA AS label, COUNT(*) AS value FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' GROUP BY TABLE_SCHEMA ORDER BY value DESC`;
                chartTitle = '各 Schema 表数量分布';
            } else if (parsed.groupBy === 'layer') {
                sqlText = `SELECT CASE WHEN TABLE_NAME LIKE 'ods[_]%' THEN 'ODS' WHEN TABLE_NAME LIKE 'dwd[_]%' THEN 'DWD' WHEN TABLE_NAME LIKE 'dws[_]%' THEN 'DWS' WHEN TABLE_NAME LIKE 'dim[_]%' THEN 'DIM' WHEN TABLE_NAME LIKE 'ads[_]%' THEN 'ADS' WHEN TABLE_NAME LIKE 'stg[_]%' THEN 'STG' ELSE '其他' END AS label, COUNT(*) AS value FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' GROUP BY CASE WHEN TABLE_NAME LIKE 'ods[_]%' THEN 'ODS' WHEN TABLE_NAME LIKE 'dwd[_]%' THEN 'DWD' WHEN TABLE_NAME LIKE 'dws[_]%' THEN 'DWS' WHEN TABLE_NAME LIKE 'dim[_]%' THEN 'DIM' WHEN TABLE_NAME LIKE 'ads[_]%' THEN 'ADS' WHEN TABLE_NAME LIKE 'stg[_]%' THEN 'STG' ELSE '其他' END ORDER BY value DESC`;
                chartTitle = '数仓分层表数量分布';
            } else if (parsed.groupBy === 'type' && parsed.table) {
                const { valid, schema: tSchema, table: tName } = await validateTableName(pool, defaultSchema, parsed.table);
                if (!valid) {
                    return res.json({ type: 'error', message: `表 \`${parsed.table}\` 不存在。` });
                }
                const colResult = await pool.request()
                    .input('schema', sql.NVarChar, tSchema)
                    .input('table', sql.NVarChar, tName)
                    .query(`SELECT TOP 1 COLUMN_NAME FROM INFORMATION_SCHEMA.COLUMNS WHERE TABLE_SCHEMA = @schema AND TABLE_NAME = @table AND DATA_TYPE IN ('varchar','nvarchar') AND COLUMN_NAME LIKE '%type%' ORDER BY ORDINAL_POSITION`);
                if (colResult.recordset.length === 0) {
                    return res.json({ type: 'text', message: `未找到表 **${tName}** 中适合分组的类型字段。` });
                }
                const groupCol = colResult.recordset[0].COLUMN_NAME;
                sqlText = `SELECT ISNULL([${groupCol}], 'NULL') AS label, COUNT(*) AS value FROM [${tSchema}].[${tName}] GROUP BY [${groupCol}] ORDER BY value DESC`;
                chartTitle = `${tName} 按 ${groupCol} 分布`;
            } else {
                sqlText = `SELECT TABLE_SCHEMA AS label, COUNT(*) AS value FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_TYPE = 'BASE TABLE' GROUP BY TABLE_SCHEMA ORDER BY value DESC`;
                chartTitle = '各 Schema 表数量分布';
            }

            const result = await pool.request().query(sqlText);
            const chartData = result.recordset.map(r => ({ label: String(r.label), value: Number(r.value) }));
            return res.json({
                type: 'chart',
                tool_name: 'group_count',
                sql: sqlText,
                message: `**${chartTitle}**`,
                chart_data: chartData,
                chart_title: chartTitle
            });
        }

        // --- count_rows ---
        if (parsed.intent === 'count_rows') {
            if (!parsed.table) {
                return res.json({ type: 'text', message: '请告诉我要统计哪张表，例如："合同表有多少条数据"' });
            }
            const { valid, schema: tSchema, table: tName } = await validateTableName(pool, defaultSchema, parsed.table);
            if (!valid) {
                return res.json({ type: 'error', message: `表 \`${parsed.table}\` 不存在，请检查表名是否正确。` });
            }
            const sqlText = `SELECT COUNT(*) AS cnt FROM [${tSchema}].[${tName}]`;
            const result = await pool.request().query(sqlText);
            const count = result.recordset[0].cnt;
            return res.json({
                type: 'stat',
                tool_name: 'count_rows',
                sql: sqlText,
                message: `表 **${tSchema}.${tName}** 的数据量：`,
                stat_value: count,
                stat_label: '条记录'
            });
        }

        // --- sample_data ---
        if (parsed.intent === 'sample_data') {
            if (!parsed.table) {
                return res.json({ type: 'text', message: '请告诉我要查看哪张表的数据，例如："查看 ods_contract_df 前10条"' });
            }
            const { valid, schema: tSchema, table: tName } = await validateTableName(pool, defaultSchema, parsed.table);
            if (!valid) {
                return res.json({ type: 'error', message: `表 \`${parsed.table}\` 不存在，请检查表名是否正确。` });
            }
            const limit = parsed.limit || 10;
            const sqlText = `SELECT TOP ${limit} * FROM [${tSchema}].[${tName}]`;
            const result = await pool.request().query(sqlText);
            const columns = result.recordset.length > 0 ? Object.keys(result.recordset[0]) : [];
            // 获取总行数
            const countResult = await pool.request().query(`SELECT COUNT(*) AS cnt FROM [${tSchema}].[${tName}]`);
            const totalCount = countResult.recordset[0].cnt;
            return res.json({
                type: 'table',
                tool_name: 'sample_data',
                sql: sqlText,
                message: `表 **${tSchema}.${tName}** 的前 ${limit} 条数据：`,
                columns: columns,
                data: result.recordset,
                total_count: totalCount
            });
        }

    } catch (err) {
        logger.error('MCP Demo chat error:', err.message);
        res.json({ type: 'error', message: '查询执行失败: ' + err.message });
    }
});

app.use((req, res, next) => {
    // 静态文件请求交给express.static处理，API请求返回404
    if (req.path.startsWith('/api/')) {
        return res.status(404).json({ error: 'API endpoint not found', path: req.path });
    }
    next();
});

// 全局错误处理
app.use((err, req, res, next) => {
    // 记录错误信息
    logger.error('Unhandled error:', {
        message: err.message,
        stack: process.env.NODE_ENV === 'development' ? err.stack : undefined,
        path: req.path,
        method: req.method
    });

    // Multer 文件上传错误
    if (err.code === 'LIMIT_FILE_SIZE') {
        return res.status(413).json({ error: '文件大小超过限制' });
    }
    if (err.code === 'LIMIT_FILE_COUNT') {
        return res.status(400).json({ error: '文件数量超过限制' });
    }
    if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        return res.status(400).json({ error: '意外的文件字段' });
    }

    // JSON 解析错误
    if (err instanceof SyntaxError && err.status === 400 && 'body' in err) {
        return res.status(400).json({ error: '无效的JSON格式' });
    }

    // JWT 认证错误
    if (err.name === 'JsonWebTokenError') {
        return res.status(401).json({ error: '无效的token' });
    }
    if (err.name === 'TokenExpiredError') {
        return res.status(401).json({ error: 'token已过期' });
    }

    // 默认服务器错误
    res.status(err.status || 500).json({
        error: process.env.NODE_ENV === 'development' ? err.message : '服务器内部错误'
    });
});

// 未捕获的Promise拒绝处理
process.on('unhandledRejection', (reason, promise) => {
    logger.error('Unhandled Rejection at:', promise, 'reason:', reason);
});

// 未捕获的异常处理
process.on('uncaughtException', (err) => {
    logger.error('Uncaught Exception:', err);
    // 给进程一些时间来记录错误后优雅退出
    setTimeout(() => {
        process.exit(1);
    }, 1000);
});

app.listen(PORT, '0.0.0.0', function onListening() {
    // [#106 S1a] 有效运行模式 + 实际监听端口自检（端口只经进程环境变量传入；不一致只告警，不影响启动）。
    //   用 function 而非箭头，是为了拿到 this（= http.Server）读实际端口，同时保持本行零缩进的 `app.listen(` 形态
    //   （verify-collab-validation-status-coverage / verify-db-connections-writers 的作用域锚点认它）；回调体内其余代码不使用 this。
    const listenAddress = this.address();
    const actualPort = listenAddress && typeof listenAddress === 'object' ? listenAddress.port : null;
    console.log(`[instance] mode=${INSTANCE_CONFIG.mode} instance=${INSTANCE_CONFIG.instance || '-'} external=${INSTANCE_CONFIG.external} background=${INSTANCE_CONFIG.background} port=${actualPort}`);
    if (PORT !== 0 && actualPort !== PORT) {
        logger.warn(`[instance] 实际监听端口 ${actualPort} 与期望端口 ${PORT} 不一致`);
    }
    logger.info(`Smart Data Hub running at http://localhost:${PORT}`);
    logger.info(`Local access: http://localhost:${PORT}/login.html`);
    logger.info(`Remote access: http://192.168.1.100:${PORT}/login.html`);

    // v1.74.3 codex 60 审 M-3 部分采纳：启动期打印纯只读领导名单（前后端双常量漂移时日志可查；
    //   前端 Data_Collab.html 须保持 READONLY_LEADER_IDS 与此一致，verify-readonly-leader-exporter-block.js 卡同源）
    logger.info(`v1.74.3 纯只读领导账号名单（不可被设为 exporter）: READONLY_LEADER_IDS = [${READONLY_LEADER_IDS.join(', ')}]`);

    collabSchema.startupTasks();

    // #77 C1a（方案 v0.9 §5.2 第 3 条）：启动检查 config_rev 迁移状态。
    //   缺迁移标记（表 model_center_migrations 不存在或无 name='config_rev_backfill' 行）
    //   或 model_test_records 仍有 config_rev IS NULL 的行 => console.error 一行说明。
    //   不拒绝启动、不改任何数据；未迁移时验收记录不满足 config_rev 相等，列表 / 抽屉 / 门禁同时得到 stale。
    //   延迟 3 秒：让启动期的 ALTER TABLE 补列先跑完；unref 不阻止进程退出。
    const configRevCheckTimer = setTimeout(async () => {
        try {
            const problems = [];
            const tbl = await dbGetAsync("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'model_center_migrations'");
            let hasMarker = false;
            if (tbl) {
                const marker = await dbGetAsync("SELECT name FROM model_center_migrations WHERE name = 'config_rev_backfill' LIMIT 1");
                hasMarker = !!marker;
            }
            if (!hasMarker) problems.push('缺迁移标记 config_rev_backfill');
            const nullRow = await dbGetAsync("SELECT COUNT(*) AS c FROM model_test_records WHERE config_rev IS NULL");
            const nullCount = nullRow ? Number(nullRow.c) : 0;
            if (nullCount > 0) problems.push(`model_test_records 有 ${nullCount} 行 config_rev 为 NULL`);
            if (problems.length > 0) {
                logger.error(`[model-center] config_rev 未迁移：${problems.join('；')}。NULL 版本的验收记录不能作为当前版本依据；缺迁移标记请核对迁移（scripts/migrate-model-config-rev.js）`);
            }
        } catch (e) {
            logger.error(`[model-center] config_rev 启动检查失败（不阻断服务）: ${e.message}`);
        }
    }, 3000);
    if (configRevCheckTimer.unref) configRevCheckTimer.unref();
    // 记录 SQLite 本地时间与北京时间的偏差，供运维排查。
    (async () => {
        const retryDelaysMs = [1000, 2000, 4000];
        for (let attempt = 0; ; attempt++) {
            try {
                const row = await dbGetAsync("SELECT datetime('now','localtime') AS t");
                const sqliteLocal = row && row.t ? String(row.t) : '';
                const jsBeijing = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Shanghai' });
                const toMs = s => Date.parse(String(s).replace(' ', 'T') + 'Z');
                const diffSec = Math.abs(toMs(sqliteLocal) - toMs(jsBeijing)) / 1000;
                if (!Number.isFinite(diffSec) || diffSec > 120) {
                    console.error(`[model-center][TZ-MISMATCH] ★★★ 时区不一致告警：SQLite datetime('now','localtime')=${sqliteLocal}，JS 北京时间=${jsBeijing}，相差 ${Number.isFinite(diffSec) ? Math.round(diffSec) + ' 秒' : '无法解析'}（阈值 120 秒）。请核对服务器时区。`);
                } else {
                    console.log(`[model-center] 时区一致性自检通过（第 ${attempt + 1} 次）`);
                }
                return;
            } catch (e) {
                if (attempt >= retryDelaysMs.length) {
                    console.error(`[model-center] 时区一致性自检失败: ${e.message}`);
                    return;
                }
                console.error(`[model-center] 时区一致性自检第 ${attempt + 1} 次失败，${retryDelaysMs[attempt]}ms 后重试: ${e.message}`);
                await new Promise(r => setTimeout(r, retryDelaysMs[attempt]));
            }
        }
    })();
});


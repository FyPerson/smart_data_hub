// #196 保留完整路径与原注册顺序。错误中间件留在两个挂载点之间。
const express = require('express');
const multer = require('multer');
const fs = require('fs');
const path = require('path');
const { formatNotifyReadTime } = require('../../utils/notify-read-time');
const collabVersioning = require('../../utils/collab-attachment-versioning');
const { isArchiveExt } = require('../../utils/attachment-archive');
const { assertSqlValidationStatus, VALIDATION_MODES } = require('../../utils/collab-validation-status');
const {
    EXTERNAL_DB_CONNECTION_TYPE, DB_CONNECTION_TYPES_RELATIONAL,
    isRegisteredExternalSource, externalSourceSqlFilter
} = require('../../utils/collab-external-sources');
const {
    COLLAB_REQUESTER_DEPTS, maskPhone, COLLAB_ATTACHMENT_RULES, COLLAB_ALLOWED_EXTS_UNION,
    normalizeAttachmentExt, COLLAB_CHAT_ADMIN_ID, addRealChatMember
} = require('../../utils/collab-shared');

module.exports = function createDataCollab(deps) {
    const {
        dingtalkNotify, collabSubmitHelpers, SUBMIT_PASSTHRU_CODES, UPLOAD_DIR,
        logger, isReadonlyLeaderId, requireCollabQualityDualCheckSchemaReady, dbRunAsync,
        dbGetAsync, dbAllAsync, mcProbeLib, db,
        decryptPassword, getMssqlPool, getMysqlPool, authenticateToken,
        requireAdmin, requirePublisherOrAdmin, requireNonViewer, requireExporterOrNonViewer,
        readSystemConfig, isNotifyAdminOnSubmitEnabled
    } = deps;
    const router = express.Router();
    const routerAfterErr = express.Router();

// 数据协作模块 API（v1.0.1 一阶段）
// 详细方案见 docs/local/数据协作模块_一阶段方案.md
// ============================================================

// 需求类型枚举
// v2.0 仅允许 ONE_OFF_EXPORT（新建时硬填）；其余 3 类保留兼容旧数据 + 列表筛选合法值
const COLLAB_REQUEST_TYPES = ['DASHBOARD_NEW', 'METRIC_CHANGE', 'METRIC_ADD_FROM_SOURCE', 'ONE_OFF_EXPORT'];
const COLLAB_REQUEST_TYPE_V2_DEFAULT = 'ONE_OFF_EXPORT';

// 主表状态枚举
// v3 二级转派状态机（2026-05-18 起）：PENDING_ASSIGN → PENDING → SUBMITTED → DONE → ARCHIVED
// CONFIRMED/CLAIMED 保留以兼容潜在旧数据筛选
// v1.71.0 三级转发：新增 EXPORTING 状态（PENDING → EXPORTING by forward-to-exporter；EXPORTING → PENDING by return-to-dev；EXPORTING → SUBMITTED by submit-export）
const COLLAB_STATUSES = ['PENDING_ASSIGN', 'PENDING', 'EXPORTING', 'SUBMITTED', 'DONE', 'ARCHIVED', 'CONFIRMED', 'CLAIMED'];

// 二级转派占位值（B1 方案）：未指派时 developer_id=0、developer_name='(待指派)'
// 权威判断未指派：status === 'PENDING_ASSIGN'；developer_id=0 是冗余信号
const COLLAB_UNASSIGNED_DEVELOPER_ID = 0;
const COLLAB_UNASSIGNED_DEVELOPER_NAME = '(待指派)';

// 开发回填预计完成时间：允许早于当前不超过 N 分钟（防刚选当前分钟被判过去；后端为准、前端仅提示，方案 v1.3 L-2）
const ALLOW_PAST_MINUTES = 2;

// 协作单操作日志写入辅助
function insertCollabLog(collabRequestId, operationType, operatorId, operator, reason = null) {
    db.run(
        'INSERT INTO collab_operation_logs (collab_request_id, operation_type, operator_id, operator, reason) VALUES (?, ?, ?, ?, ?)',
        [collabRequestId, operationType, operatorId, operator, reason],
        (err) => { if (err) logger.error('Insert collab log failed:', err.message); }
    );
}

// 开发预计完成时间归一化：前端 YYYY-MM-DDTHH:mm → 落库 'YYYY-MM-DD HH:mm:00'（秒位强制归零，方案 v1.2 M-2）
//   含真实日期校验（防 02-30 之类越界字面量）；非法/空 → 返 null。复刻 corrections.js normalizeCorrectionDatetime 范式。
function normalizeCollabDatetime(raw) {
    if (raw === undefined || raw === null) return null;
    let dv = String(raw).trim().replace('T', ' ');
    if (!dv) return null;
    const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2})(?::\d{2})?$/.exec(dv);
    if (!m) return null;
    const y = +m[1], mo = +m[2], d = +m[3], h = +m[4], mi = +m[5];
    const dt = new Date(y, mo - 1, d, h, mi, 0);
    if (dt.getFullYear() !== y || dt.getMonth() !== mo - 1 || dt.getDate() !== d || dt.getHours() !== h || dt.getMinutes() !== mi) return null;
    const p = n => String(n).padStart(2, '0');
    return `${y}-${p(mo)}-${p(d)} ${p(h)}:${p(mi)}:00`;  // 秒位恒 :00
}

// ===== expected 通知态写入 helper 体系（方案 §4.4，4 个互斥清单）=====
//   建单人通知需求方·预计完成 的通知态四值（not_sent/sent/failed/no_phone）。
//   调用方只选 helper、不手写 SET 分支——从源头杜绝"加字段漏分支 / 误置 status 违反 §三.1 不变量"。
//   不变量（§三.1）：not_sent/failed/no_phone 三态 notified_at/message_key/read_at 必全 NULL，区别只在 status 与 error；
//                   sent 态 notified_at+message_key 必有、error 必 NULL、read_at 反查命中才回写。
//   ⚠️ 三个"清干净"语义不复用同一个带 targetStatus 参数的通用 helper（防误传制造违反不变量，v1.3 L-3）。
async function resetExpectedNotifyNotSent(id) {
    await dbRunAsync(
        `UPDATE collab_requests SET expected_notify_status='not_sent', expected_notified_at=NULL, expected_notify_message_key=NULL, expected_read_at=NULL, expected_notify_error=NULL WHERE id=?`,
        [id]
    );
}
async function setExpectedNotifyNoPhone(id) {
    await dbRunAsync(
        `UPDATE collab_requests SET expected_notify_status='no_phone', expected_notified_at=NULL, expected_notify_message_key=NULL, expected_read_at=NULL, expected_notify_error='REQUESTER_PHONE_EMPTY' WHERE id=?`,
        [id]
    );
}
// setExpectedNotifyFailed / setExpectedNotifySent 带 H-1 并发守卫（codex 102）：
//   notify-expected 是"读 collab → 钉钉发送（秒级外部 IO 窗口）→ 落库"，期间开发改预估 / 改派可能已 reset 通知态为 not_sent。
//   故落库绑发送快照 guardDevAt + status='PENDING'：changes≠1 表示发送窗口内单据已变，不写入（防旧结果覆盖新 not_sent / 指向过期预估），返 bool 供调用方判断。
//   ⚠️ guard 范围（codex 103 RC-L2）：只比 status='PENDING' + dev_estimated_at 快照，目标=防"旧预估的发送结果覆盖改预估/改派后的 reset"；
//      不处理 requester_phone 在发送窗口被改的情形——那继承 done 通知"按当前 phone 反查"既有口径（codex 102 M-3），统一待 done+expected 落 userid 快照时再收。
async function setExpectedNotifyFailed(id, error, guardDevAt) {
    const r = await dbRunAsync(
        `UPDATE collab_requests SET expected_notify_status='failed', expected_notified_at=NULL, expected_notify_message_key=NULL, expected_read_at=NULL, expected_notify_error=? WHERE id=? AND status='PENDING' AND dev_estimated_at=?`,
        [String(error || 'other'), id, guardDevAt]
    );
    return !!(r && r.changes === 1);
}
async function setExpectedNotifySent(id, messageKey, guardDevAt) {
    // 发送成功专用清单（§4.4）：notified_at=now + key 非空 + read_at 清 NULL（force_resend 覆盖旧 key/notified_at）+ error 清 NULL；带 H-1 并发守卫
    const r = await dbRunAsync(
        `UPDATE collab_requests SET expected_notify_status='sent', expected_notified_at=datetime('now','localtime'), expected_notify_message_key=?, expected_read_at=NULL, expected_notify_error=NULL WHERE id=? AND status='PENDING' AND dev_estimated_at=?`,
        [messageKey, id, guardDevAt]
    );
    return !!(r && r.changes === 1);
}

// 取数交付质量记录 v3.0 Commit E：详情页质量汇总已抽到 collabSubmitHelpers.buildQualitySummary（纯函数，可单测）

// 协作单附件 multer 配置（v2.0 方案 §5.4）
// 5 类 attachment_type 复用一个 multer 实例：扩展名联合白名单 + 100MB 顶上限；
// MIME 校验取消（codex 六审 B7）；扩展名 + 大小的分级在 endpoint 内按 attachment_type 二次校验。
const COLLAB_UPLOAD_BASE = path.join(UPLOAD_DIR, 'collab');

if (!fs.existsSync(COLLAB_UPLOAD_BASE)) {
    fs.mkdirSync(COLLAB_UPLOAD_BASE, { recursive: true });
}

// 判断给定文件 (扩展名 + size) 是否符合 attachment_type 规则
// 返回 { ok: true } 或 { ok: false, error: '...' }
function validateCollabAttachmentRule(attachmentType, originalname, size) {
    // 附件压缩包支持方案（C1b 同款）：hasOwnProperty 原型键守——防 attachmentType='__proto__'/'constructor'
    // 等原型链键名绕过 `!rule` 判定误命中 Object.prototype 上的非规则值。
    const rule = Object.prototype.hasOwnProperty.call(COLLAB_ATTACHMENT_RULES, attachmentType) ? COLLAB_ATTACHMENT_RULES[attachmentType] : undefined;
    if (!rule) {
        return { ok: false, error: `不支持的 attachment_type: ${attachmentType}` };
    }
    const ext = normalizeAttachmentExt(originalname);
    if (!ext) {
        return { ok: false, error: '文件名为空或包含非法字符' };
    }
    if (!rule.exts.includes(ext)) {
        return { ok: false, error: `${attachmentType} 不支持扩展名 ${ext}，仅允许 ${rule.exts.join('/')}` };
    }
    const sizeLimit = (rule.sizeByExt && rule.sizeByExt[ext]) || rule.defaultSize;
    if (typeof size === 'number' && size > sizeLimit) {
        return { ok: false, error: `${attachmentType} (${ext}) 文件大小超限：${(size/1024/1024).toFixed(1)}MB > ${(sizeLimit/1024/1024).toFixed(0)}MB` };
    }
    return { ok: true, normalizedExt: ext, sizeLimit };
}

const collabStorage = multer.diskStorage({
    destination: function (req, file, cb) {
        // 暂存到 _pending/{id}/，新建协作单接口拿到 id 后再 rename 到 {id}_{safe_desc} 子目录
        const reqId = req.params.id || req.body.collab_request_id || 'tmp';
        const targetDir = path.join(COLLAB_UPLOAD_BASE, '_pending', String(reqId));
        try {
            fs.mkdirSync(targetDir, { recursive: true });
            cb(null, targetDir);
        } catch (e) {
            cb(e);
        }
    },
    filename: function (req, file, cb) {
        // Latin1 → UTF-8 修复中文文件名乱码
        file.originalname = Buffer.from(file.originalname, 'latin1').toString('utf8');
        const ts = Date.now();
        const rand = Math.round(Math.random() * 1e9);
        const safeOriginal = file.originalname.replace(/[\\/:*?"<>|]/g, '_');
        cb(null, `${ts}_${rand}_${safeOriginal}`);
    }
});

// 扩展名联合白名单 fileFilter（collabUpload 与 submitUpload 共用同一规则，单一来源）
function collabFileFilter(req, file, cb) {
    const ext = normalizeAttachmentExt(file.originalname);
    if (!ext) {
        return cb(new Error('文件名为空或包含非法字符'));
    }
    if (!COLLAB_ALLOWED_EXTS_UNION.includes(ext)) {
        return cb(new Error(`不支持的扩展名 ${ext}，仅允许 ${COLLAB_ALLOWED_EXTS_UNION.join('/')}`));
    }
    cb(null, true);
}

const collabUpload = multer({
    storage: collabStorage,
    limits: {
        fileSize: 100 * 1024 * 1024,  // 上限 100MB（最大规则）；endpoint 内按 attachment_type 二次卡分级
        files: 5
    },
    fileFilter: collabFileFilter
});
if (mcProbeLib) mcProbeLib.bindMulterForProbe(collabUpload);   // #121 C1a1：测试实例的探针上下文保持（见文件前部 mcProbeLib）

// 数据协作·开发完成交付提交专用 multer（多文件上传 M2，方案 §B/§五.1）
//   独立实例与全局 collabUpload（files:5）物理隔离，避免改一处影响其余 3 个 collabUpload 入口（M-3/M-5）。
//   files:15 = result_data ≤5 + result_script ≤5 + result_extra ≤5（附件压缩包支持方案 D7，原 10 上限
//   随 result_extra 新增 +5）；per-type ≤5 与各自大小上限在 groupUploadedDeliveryFiles 内逐文件二次卡
//   （RC-M3）。storage/fileSize/fileFilter 复用 collab 既有规则。
const submitUpload = multer({
    storage: collabStorage,
    limits: {
        fileSize: 100 * 1024 * 1024,
        files: 15
    },
    fileFilter: collabFileFilter
});
if (mcProbeLib) mcProbeLib.bindMulterForProbe(submitUpload);

// 协作单附件目录路径生成
function getCollabAttachmentDir(requestId, description) {
    const safeDesc = String(description || '').replace(/[\\/:*?"<>|\s]/g, '_').substring(0, 20);
    return path.join(COLLAB_UPLOAD_BASE, `${requestId}_${safeDesc}`);
}

// OA 流程号规范化（v1.99.0 三模块统一）：去掉用户/历史可能输入的 OA-/TEST-OA- 前缀取核心。
//   oaCore→核心值；canonicalizeCollabOa→collab 存储统一回带前缀 OA-核心（保持与文件命名/钉钉/群名/唯一索引既有消费一致，零迁移）。
function oaCore(raw) {
    if (raw === null || raw === undefined) return '';
    return String(raw).trim().replace(/^(test-)?oa-?/i, '').trim();
}
function canonicalizeCollabOa(raw) {
    const core = oaCore(raw);
    return core ? 'OA-' + core : '';
}

// 协作单字段校验 helper（新建 + 编辑共用）
// v2.0：新建时 OA 流程号 + 目标业务库必填；request_type 不再由前端传（后端硬填 ONE_OFF_EXPORT）
async function validateCollabRequestFields(body, isCreate = true) {
    const { requester_dept, requester_name, request_type, description, deadline, developer_id,
            oa_request_no, target_db_connection_id, contact_person_id } = body;

    if (isCreate) {
        if (!oa_request_no || !String(oa_request_no).trim()) return 'OA 流程号必填';
        if (!requester_dept) return '需求部门必填';
        if (!requester_name || !String(requester_name).trim()) return '业务方负责人必填';
        if (!description || !String(description).trim()) return '需求描述必填';
        if (!deadline) return '期望完成时间必填';
        // v3 二级转派改造：创建时填对接人，不填 developer（按拍板 #10 admin 不能越权直填）
        if (!contact_person_id) return '对接人必填';
        if (developer_id !== undefined && developer_id !== null && developer_id !== '') {
            return '创建协作单时不应直接指定开发人员（请由对接人后续指派）';
        }
        if (!target_db_connection_id) return '目标业务库必填';
    }

    if (requester_dept !== undefined && !COLLAB_REQUESTER_DEPTS.includes(requester_dept)) {
        return `无效的需求部门，合法值见前端常量`;
    }
    if (request_type !== undefined && !COLLAB_REQUEST_TYPES.includes(request_type)) {
        return `无效的需求类型，合法值: ${COLLAB_REQUEST_TYPES.join(', ')}`;
    }
    if (target_db_connection_id !== undefined && target_db_connection_id !== null) {
        const conn = await dbGetAsync(
            "SELECT id, connection_type FROM db_connections WHERE id = ?",
            [target_db_connection_id]
        );
        if (!conn) return '指定的目标业务库不存在';
        if (conn.connection_type !== 'source') return '目标业务库必须是 source 类型连接';
    }
    // v3 校验对接人
    let contactPerson = null;
    if (contact_person_id !== undefined && contact_person_id !== null) {
        contactPerson = await dbGetAsync(
            "SELECT id, display_name, username, role, status FROM users WHERE id = ?",
            [contact_person_id]
        );
        if (!contactPerson) return '指定的对接人不存在';
        if (contactPerson.status !== 'active') return '指定的对接人已停用';
        // 对接人角色不限制（与 developer 校验对齐：user/publisher/admin 均可）
        if (!['user', 'publisher', 'admin'].includes(contactPerson.role)) {
            return '指定的对接人角色无效（仅 user/publisher/admin）';
        }
    }
    if (developer_id !== undefined && developer_id !== null && developer_id !== ''
        && developer_id !== COLLAB_UNASSIGNED_DEVELOPER_ID) {
        const dev = await dbGetAsync(
            "SELECT id, display_name, username, role, status FROM users WHERE id = ?",
            [developer_id]
        );
        if (!dev) return '指派的开发人员不存在';
        if (dev.status !== 'active') return '指派的开发人员已停用';
        if (!['user', 'publisher', 'admin'].includes(dev.role)) return '指派的开发人员角色无效（仅 user/publisher/admin）';
        return { ok: true, developer: dev, contactPerson };
    }

    return { ok: true, contactPerson };
}

// 0. 获取 source 类型的 db_connections 列表（v2.0 录入弹窗目标业务库下拉用）
// 方案 §8.2：admin 专属，过滤 connection_type='source'
router.get('/api/collab/db-connections/source', authenticateToken, requireAdmin, (req, res) => {
    // v1.68.0 路由式多方言（2026-05-20）：放开 sqlserver / mysql 双方言
    // Deploy 3 单方言决策已升级 — sql-validator 与 runRealSmokeTest 按 connection.type 分派
    // 数据协作接入外部源（v1.6 方案 §3.7 E）：type 过滤片段改用 externalSourceSqlFilter()
    // 统一生成（关系型 ∪ 已登记外部源），不再手写 type IN (...)；connection_type = 'source' 这半
    // 由调用方自己拼（filter 只含 type 维度，见 utils/collab-external-sources.js JSDoc）。
    const sourceFilter = externalSourceSqlFilter();
    db.all(
        `SELECT id, name, type, host, port, database, source_system_code FROM db_connections WHERE connection_type = 'source' AND ${sourceFilter.sql} ORDER BY name ASC, id ASC`,
        [...sourceFilter.params],
        (err, rows) => {
            if (err) {
                logger.error('source 连接列表查询失败:', err);
                return res.status(500).json({ error: err.message });
            }
            res.json(rows || []);
        }
    );
});

// v1.70.2 新增：所有登录用户可查 source 连接 id → name 映射（仅显示用，不返 host/port/database/凭证）
// 修复 BUG：开发账号打开协作单详情页"目标业务库"显示 #2 而非真实名（原 endpoint 加 requireAdmin 致开发 403）
//
// ⚠️ 边界声明（codex 27 审 #1 medium 拍板：不采纳收敛，加注释明确）：
//   - 这是"全员可见的业务库元数据" — 任何登录用户（含 viewer）能枚举全部 source 连接 id/name/type
//   - 安全前提：db_connections.name 由 admin 自起，约定使用系统标识（如 business_db / HRD-newhrd），
//     **不应**含敏感业务信息（客户名 / 环境凭证暗示）
//   - 当前 4-5 用户内网工具 + admin 自管 db 连接，此边界可接受
//   - 未来扩展场景（外部审计 / viewer 角色增加 / 多租户）需要收敛为"按用户可见协作单 target_db_id 过滤"
router.get('/api/collab/db-connections/lookup', authenticateToken, (req, res) => {
    // 数据协作接入外部源（v1.6 方案 §3.7 E）：同 /source 改用 externalSourceSqlFilter()；
    // SELECT 增补 source_system_code——前端 lookup 映射需要区分外部源展示徽章（C4）。
    const lookupFilter = externalSourceSqlFilter();
    db.all(
        `SELECT id, name, type, source_system_code FROM db_connections WHERE connection_type = 'source' AND ${lookupFilter.sql} ORDER BY name ASC, id ASC`,
        [...lookupFilter.params],
        (err, rows) => {
            if (err) {
                logger.error('source 连接 lookup 查询失败:', err);
                return res.status(500).json({ error: err.message });
            }
            res.json(rows || []);
        }
    );
});

// 1. 获取协作单列表（支持 status / developer / type / dept / my_role 筛选）
// v3 二级转派改造（2026-05-18）+ codex 十六审 #2 high 权限收敛：
//   - admin 默认可看全部
//   - 非 admin 默认仅看 contact_person_id=req.user.id OR (developer_id=req.user.id AND developer_id!=0)
//   - my_role=contact|developer|admin 显式筛选优先于默认权限（仍受角色限制）
//   - developer_id 显式查询：仅 admin 或查询自己的可用
// v1.66.2 软删除（2026-05-19）：
//   - 默认过滤 archived_at IS NULL
//   - 仅 admin 可传 ?show_archived=1 看全部（含已作废）
router.get('/api/collab/requests', authenticateToken, (req, res) => {
    const { status, developer_id, request_type, requester_dept, search, my_role, show_archived } = req.query;

    let sql = 'SELECT * FROM collab_requests WHERE 1=1';
    const params = [];
    const currentUserId = Number(req.user.id);
    const isAdmin = req.user.role === 'admin';

    // v1.66.2 软删除过滤：默认不返已作废单；仅 admin 可传 show_archived=1 看全部
    if (show_archived === '1' || show_archived === 'true') {
        if (!isAdmin) {
            return res.status(403).json({ error: 'show_archived 仅 admin 可用', code: 'NOT_ADMIN' });
        }
        // admin 显式要求看全部 → 不加 archived_at 过滤
    } else {
        sql += ' AND archived_at IS NULL';
    }

    // v3 my_role 筛选（优先于 developer_id，互斥）
    // v1.71.0：加 'exporter'（数据导出人按 exporter_user_id 筛选）
    if (my_role) {
        if (!['contact', 'developer', 'exporter', 'admin'].includes(my_role)) {
            return res.status(400).json({ error: '无效的 my_role 值（合法值：contact/developer/exporter/admin）' });
        }
        if (my_role === 'admin' && !isAdmin) {
            return res.status(403).json({ error: 'my_role=admin 仅 admin 角色可用' });
        }
        if (my_role === 'contact') {
            sql += ' AND contact_person_id = ?';
            params.push(currentUserId);
        } else if (my_role === 'developer') {
            // 排除占位值 0（PENDING_ASSIGN 状态的未指派单）
            sql += ' AND developer_id = ? AND developer_id != 0';
            params.push(currentUserId);
        } else if (my_role === 'exporter') {
            // v1.71.0：exporter_user_id 列表（v1.0 §4 列表筛选）
            //   - 仅返回当前用户作为数据导出人的协作单
            //   - 历史已退回的单（PENDING 状态 + exporter_user_id 残留）也会命中——
            //     前端用 status 文案区分"当前导出中"vs"曾被指派已退回"，详情页用 §5.3.5 语义切换
            sql += ' AND exporter_user_id = ?';
            params.push(currentUserId);
        }
        // my_role=admin：不加筛选，返回全部
    } else if (!isAdmin) {
        // codex 十六审 #2：未传 my_role 的普通用户默认按本人可见范围过滤
        // v1.71.0：增加 exporter_user_id 维度（数据导出人也是本单"我的"角色）
        sql += ' AND (contact_person_id = ? OR (developer_id = ? AND developer_id != 0) OR exporter_user_id = ?)';
        params.push(currentUserId, currentUserId, currentUserId);
    }
    // 注：admin 不传 my_role 时不加筛选，保留"看全部"语义

    if (status) {
        if (!COLLAB_STATUSES.includes(status)) return res.status(400).json({ error: '无效的状态值' });
        sql += ' AND status = ?';
        params.push(status);
    }
    // developer_id 显式筛选：codex 十六审 #2 收紧
    //   - admin 可查任意 developer_id
    //   - 非 admin 仅能查自己（developer_id == currentUserId）
    //   - my_role 优先时此参数被覆盖
    if (developer_id && !my_role) {
        if (!isAdmin && Number(developer_id) !== currentUserId) {
            return res.status(403).json({ error: 'developer_id 仅 admin 可查询他人' });
        }
        sql += ' AND developer_id = ?';
        params.push(developer_id);
    }
    if (request_type) {
        if (!COLLAB_REQUEST_TYPES.includes(request_type)) return res.status(400).json({ error: '无效的需求类型' });
        sql += ' AND request_type = ?';
        params.push(request_type);
    }
    if (requester_dept) {
        sql += ' AND requester_dept = ?';
        params.push(requester_dept);
    }
    if (search) {
        sql += ' AND (description LIKE ? OR requester_name LIKE ? OR external_request_id LIKE ?)';
        params.push(`%${search}%`, `%${search}%`, `%${search}%`);
    }

    // 状态排序：v3 加 PENDING_ASSIGN 在最前（"待指派"优先级最高）
    // v1.71.0：EXPORTING 插在 PENDING 之后、SUBMITTED 之前（导出中是 PENDING 的"承接态"，未提交所以排在 SUBMITTED 之前）
    sql += ` ORDER BY
        CASE status
            WHEN 'PENDING_ASSIGN' THEN 0
            WHEN 'PENDING' THEN 1
            WHEN 'EXPORTING' THEN 2
            WHEN 'SUBMITTED' THEN 3
            WHEN 'DONE' THEN 4
            WHEN 'ARCHIVED' THEN 5
            ELSE 6
        END,
        deadline ASC,
        id DESC`;

    db.all(sql, params, (err, rows) => {
        if (err) {
            logger.error('协作单列表查询失败:', err);
            return res.status(500).json({ error: err.message });
        }
        res.json(rows || []);
    });
});

// 2. 获取协作单详情（含 items + attachments + logs）
// v3 二级转派改造（codex 十六审 #1 critical）：可见性闸门
//   - admin 全部可见
//   - 本单 contact_person_id === req.user.id 可见
//   - 本单 developer_id !== 0 且 developer_id === req.user.id 可见
//   - v1.71.0：本单 exporter_user_id !== 0 且 exporter_user_id === req.user.id 可见
//             （包括已退回单 PENDING + exporter_user_id 残留场景，让历史导出人能查看"曾经处理过"的单）
//   - 其他 → 403
router.get('/api/collab/requests/:id', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        const request = await dbGetAsync('SELECT * FROM collab_requests WHERE id = ?', [id]);
        if (!request) return res.status(404).json({ error: '协作单不存在' });

        // 可见性校验（统一 Number 比较，规避 JWT id 字符串/数字混用导致的误判）
        const currentUserId = Number(req.user.id);
        const isAdmin = req.user.role === 'admin';
        const isContact = Number(request.contact_person_id) === currentUserId;
        const isDeveloper = Number(request.developer_id) !== 0
                         && Number(request.developer_id) === currentUserId;
        // v1.71.0 三级转发：导出人可见性（排除 NULL/0 占位）
        const isExporter = request.exporter_user_id != null
                        && Number(request.exporter_user_id) !== 0
                        && Number(request.exporter_user_id) === currentUserId;
        if (!isAdmin && !isContact && !isDeveloper && !isExporter) {
            return res.status(403).json({ error: '无权查看此协作单', code: 'FORBIDDEN' });
        }

        // v3 改派后展示前任：前端拿不到姓名只能显示 user#X，这里 JOIN users 查姓名作为派生字段返
        if (request.previous_developer_id) {
            const prevUser = await dbGetAsync(
                'SELECT display_name, username FROM users WHERE id = ?',
                [request.previous_developer_id]
            );
            if (prevUser) {
                request.previous_developer_name = prevUser.display_name || prevUser.username;
            }
        }

        const items = await dbAllAsync(
            'SELECT * FROM collab_dev_plan_items WHERE collab_request_id = ? ORDER BY seq ASC, id ASC',
            [id]
        );
        const attachments = await dbAllAsync(
            'SELECT * FROM collab_attachments WHERE collab_request_id = ? ORDER BY created_at DESC',
            [id]
        );
        const logs = await dbAllAsync(
            'SELECT * FROM collab_operation_logs WHERE collab_request_id = ? ORDER BY created_at DESC, id DESC',
            [id]
        );

        // 取数交付质量记录 v3.0 Commit E：附带质量数据（同 items/attachments/logs 一次拉全范式，用户拍板）
        //   - quality_records（响应体字段）：每次提交一行（C2 旁路写），按提交序升序
        //   - return_records：每次打回一行（D 写），按打回时间升序
        //   - quality_summary：后端算好的汇总（交付时长 M-7 / 提交次数 / 打回次数 / 返工次数），口径集中后端一处
        //
        // ⭐ 双校验 Commit D §8b.1 关键过滤（方案明确"最易漏"）：只展示正式交付质量 record_kind='passed'，
        //   不展示 failed 过程留痕（failed 是 append-only 调试用途，业务用户看到会混淆"已交付"判断）。
        //
        // 数据协作接入外部源（v1.6 方案 §3.4 C，D23 拍板）：qrsAll 双重身份——buildQualitySummary
        //   既用它算 submit_count/latest_*（只认 passed，过滤逻辑在 helper 内部不变），又用它算新增
        //   machine_passed_count/machine_checked_count（分母要含 failed，才能算出"机器校验通过率"）。
        //   SQL 放宽到 IN ('passed','failed')，把两类都喂给 buildQualitySummary；对外契约字面不变——
        //   响应体 quality_records 单独过滤回只剩 'passed'（下方），failed 行只进汇总分母，不落地到
        //   前端能看见的明细列表。
        const qualityRecordsAll = await dbAllAsync(
            "SELECT * FROM collab_quality_record WHERE collab_request_id = ? AND record_kind IN ('passed', 'failed') ORDER BY submission_seq ASC, id ASC",
            [id]
        );
        const returnRecords = await dbAllAsync(
            'SELECT * FROM collab_return_record WHERE collab_request_id = ? ORDER BY returned_at ASC, id ASC',
            [id]
        );
        const qualitySummary = collabSubmitHelpers.buildQualitySummary(request, qualityRecordsAll, returnRecords);

        res.json({
            ...request, items, attachments, logs,
            quality_records: qualityRecordsAll.filter(r => r.record_kind === 'passed'), // 对外契约字面不变，failed 不展示
            return_records: returnRecords,
            quality_summary: qualitySummary,
        });
    } catch (err) {
        logger.error('协作单详情查询失败:', err);
        res.status(500).json({ error: err.message });
    }
});

// 3. 新建协作单（admin 唯一）
// v3 二级转派改造（2026-05-18）：admin 创建时只填对接人（contact_person_id），不填 developer
//   - 状态落 PENDING_ASSIGN，developer_id 占位 0，developer_name 占位 '(待指派)'
//   - 后续由对接人调 POST /:id/assign 指派具体开发，状态推进到 PENDING
router.post('/api/collab/requests', authenticateToken, requireAdmin, async (req, res) => {
    const {
        external_request_id,
        oa_request_no,
        requester_dept,
        requester_name,
        description,
        deadline,
        contact_person_id,
        exporter_user_id,  // v1.72.3 admin 直派模式（与 contact_person_id 二选一）
        target_db_connection_id,
        requester_phone  // v1.70.4 ④ 业务方负责人手机号（选填）
    } = req.body;

    try {
        // === v1.72.3 admin 直派模式：二选一校验 ===
        const hasContactPerson = contact_person_id !== undefined
                                 && contact_person_id !== null
                                 && contact_person_id !== ''
                                 && Number(contact_person_id) > 0;
        const hasExporter = exporter_user_id !== undefined
                            && exporter_user_id !== null
                            && exporter_user_id !== ''
                            && Number(exporter_user_id) > 0;

        if (hasContactPerson && hasExporter) {
            return res.status(400).json({
                error: 'contact_person_id 与 exporter_user_id 不可同时填写（二选一）',
                code: 'CONFLICTING_ASSIGN_MODE'
            });
        }
        if (!hasContactPerson && !hasExporter) {
            return res.status(400).json({
                error: 'contact_person_id 与 exporter_user_id 必须二选一填写',
                code: 'MISSING_ASSIGN_MODE'
            });
        }

        const assignMode = hasExporter ? 'admin_direct' : 'normal';
        const initialStatus = hasExporter ? 'EXPORTING' : 'PENDING_ASSIGN';

        // === admin_direct 模式：校验 exporter 用户 + 必填字段（绕过 validateCollabRequestFields 的 contact_person_id 必填）===
        let exporterUser = null;
        let contactPerson = null;
        let contactPersonName = '';
        let validatedExporterId = 0;
        let validatedExporterName = '';

        if (assignMode === 'admin_direct') {
            // codex 32 审 L-1 采纳：即使未来 requireAdmin 中间件放宽（如允许 publisher 创建 normal 模式协作单），
            // admin_direct 分支仍必须 admin-only —— 直派权限的核心是 admin 凭业务判断绕过流转链路，
            // 不能授予 publisher/contact/developer。此处守卫不可删除。
            if (req.user.role !== 'admin') {
                return res.status(403).json({
                    error: '仅 admin 可直派给数据导出人',
                    code: 'NOT_ADMIN_FOR_DIRECT_ASSIGN'
                });
            }
            // 必填字段（不走 validateCollabRequestFields 的 contact_person_id 校验）
            if (!oa_request_no || !String(oa_request_no).trim()) return res.status(400).json({ error: 'OA 流程号必填' });
            if (!requester_dept) return res.status(400).json({ error: '需求部门必填' });
            if (!requester_name || !String(requester_name).trim()) return res.status(400).json({ error: '业务方负责人必填' });
            if (!description || !String(description).trim()) return res.status(400).json({ error: '需求描述必填' });
            if (!deadline) return res.status(400).json({ error: '期望完成时间必填' });
            if (!target_db_connection_id) return res.status(400).json({ error: '目标业务库必填' });
            if (!COLLAB_REQUESTER_DEPTS.includes(requester_dept)) {
                return res.status(400).json({ error: '无效的需求部门，合法值见前端常量' });
            }
            // 校验 target_db_connection
            const conn = await dbGetAsync(
                "SELECT id, connection_type FROM db_connections WHERE id = ?",
                [target_db_connection_id]
            );
            if (!conn) return res.status(400).json({ error: '指定的目标业务库不存在' });
            if (conn.connection_type !== 'source') return res.status(400).json({ error: '目标业务库必须是 source 类型连接' });

            // 校验 exporter 用户
            exporterUser = await dbGetAsync(
                "SELECT id, display_name, username, role, status FROM users WHERE id = ?",
                [Number(exporter_user_id)]
            );
            if (!exporterUser) {
                return res.status(400).json({ error: '数据导出人不存在', code: 'EXPORTER_NOT_FOUND' });
            }
            if (exporterUser.status !== 'active') {
                return res.status(400).json({ error: '数据导出人已停用', code: 'EXPORTER_INACTIVE' });
            }
            // v1.72.5：admin 直派支持 viewer 角色（客服性质运营，配合 requireExporterOrNonViewer 中间件）
            if (!['user', 'publisher', 'admin', 'viewer'].includes(exporterUser.role)) {
                return res.status(400).json({ error: '数据导出人角色无效（仅 user/publisher/admin/viewer）' });
            }
            // v1.74.3：纯只读领导账号不可被设为数据导出人（防 admin 直派下拉手滑选中，前端已过滤+后端兜底）
            if (isReadonlyLeaderId(exporterUser.id)) {
                return res.status(400).json({ error: '该账号为纯只读领导账号，不可指派为数据导出人', code: 'EXPORTER_IS_READONLY_LEADER' });
            }
            validatedExporterId = exporterUser.id;
            validatedExporterName = exporterUser.display_name || exporterUser.username;
        } else {
            // normal 模式走原有 validateCollabRequestFields
            const validation = await validateCollabRequestFields(req.body, true);
            if (typeof validation === 'string') {
                return res.status(400).json({ error: validation });
            }
            contactPerson = validation.contactPerson;
            contactPersonName = contactPerson.display_name || contactPerson.username;
        }

        const operatorId = req.user.id;
        const operatorName = req.user.display_name || req.user.username;

        // v1.99.0：建单只填数字也兼容；存储统一规范化回带前缀 OA-xxx（= 现状格式，文件命名/钉钉/群名/唯一索引零改动）
        const oaTrimmed = canonicalizeCollabOa(oa_request_no);
        if (!oaTrimmed) return res.status(400).json({ error: 'OA 流程号必填' });

        // v1.70.4 ④ 业务方手机号校验（选填，11 位数字；空字符串/null/undefined 都视为未填）
        let phoneTrimmed = null;
        if (requester_phone != null && String(requester_phone).trim() !== '') {
            phoneTrimmed = String(requester_phone).trim();
            if (!/^1\d{10}$/.test(phoneTrimmed)) {
                return res.status(400).json({ error: '业务方负责人手机号必须是 11 位以 1 开头的数字' });
            }
        }

        // OA 流程号唯一性预检（codex 六审 M-2）
        const oaExisting = await dbGetAsync(
            'SELECT id FROM collab_requests WHERE oa_request_no = ?',
            [oaTrimmed]
        );
        if (oaExisting) {
            return res.status(409).json({
                error: `OA 流程号 ${oaTrimmed} 已存在关联协作单 #${oaExisting.id}`,
                existing_id: oaExisting.id
            });
        }

        try {
            const result = await dbRunAsync(
                `INSERT INTO collab_requests
                    (external_request_id, oa_request_no, requester_dept, requester_name, request_type,
                     description, deadline, status, created_by, created_by_name,
                     developer_id, developer_name,
                     contact_person_id, contact_person_name,
                     target_db_connection_id, requester_phone,
                     assign_mode,
                     exporter_user_id, exporter_name, exporter_assigned_at)
                 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
                [
                    external_request_id || null,
                    oaTrimmed,
                    requester_dept,
                    String(requester_name).trim(),
                    COLLAB_REQUEST_TYPE_V2_DEFAULT,
                    String(description).trim(),
                    deadline,
                    initialStatus,  // v1.72.3: normal → PENDING_ASSIGN / admin_direct → EXPORTING
                    operatorId,
                    operatorName,
                    COLLAB_UNASSIGNED_DEVELOPER_ID,
                    COLLAB_UNASSIGNED_DEVELOPER_NAME,
                    assignMode === 'admin_direct' ? 0 : contactPerson.id,
                    assignMode === 'admin_direct' ? '' : contactPersonName,
                    target_db_connection_id,
                    phoneTrimmed,  // v1.70.4 ④
                    assignMode,  // v1.72.3
                    assignMode === 'admin_direct' ? validatedExporterId : null,
                    assignMode === 'admin_direct' ? validatedExporterName : null,
                    assignMode === 'admin_direct' ? new Date().toISOString().slice(0, 19).replace('T', ' ') : null
                ]
            );
            const newId = result.lastID;
            const opLogType = assignMode === 'admin_direct' ? 'ADMIN_DIRECT_CREATE' : 'CREATE';
            const opLogReason = assignMode === 'admin_direct'
                ? `直派给: ${validatedExporterName} (id=${validatedExporterId})`
                : null;
            insertCollabLog(newId, opLogType, operatorId, operatorName, opLogReason);
            logger.info(`用户 ${req.user.username} 创建协作单 #${newId}（OA: ${oaTrimmed}，模式: ${assignMode}${assignMode === 'admin_direct' ? `，直派给: ${validatedExporterName}` : ''}）`);
            res.json({
                id: newId,
                message: assignMode === 'admin_direct'
                    ? `✅ 协作单已创建（admin 直派给 ${validatedExporterName}）`
                    : '协作单已创建',
                assign_mode: assignMode,
                initial_status: initialStatus,
                exporter_name: assignMode === 'admin_direct' ? validatedExporterName : undefined,
                contact_person_name: assignMode === 'normal' ? contactPersonName : undefined
            });
        } catch (insertErr) {
            // UNIQUE 冲突兜底（与预检并发竞态）
            if (insertErr.message && insertErr.message.includes('UNIQUE constraint failed')) {
                const conflict = await dbGetAsync(
                    'SELECT id FROM collab_requests WHERE oa_request_no = ?',
                    [oaTrimmed]
                );
                return res.status(409).json({
                    error: `OA 流程号 ${oaTrimmed} 已存在关联协作单 #${conflict ? conflict.id : '?'}`,
                    existing_id: conflict ? conflict.id : null
                });
            }
            throw insertErr;
        }
    } catch (err) {
        logger.error('创建协作单失败:', err);
        res.status(500).json({ error: err.message });
    }
});

// 4. 编辑协作单（仅 admin + PENDING_ASSIGN / PENDING + 未提交）
// v3 二级转派改造（2026-05-18）+ v1.66.2 编辑功能放宽（2026-05-19）：
//   - 权限收紧：仅 admin（v1.0.2 残留 publisher/developer 路径全部移除）
//   - 状态白名单：PENDING_ASSIGN / PENDING（前提是 submission_version=0，未提交脚本）
//   - 移除 developer_id 编辑路径：改派走 POST /:id/assign endpoint
//   - 可改字段：external_request_id / requester_dept / requester_name / description / deadline
//     · contact_person_id 仅 PENDING_ASSIGN 可改（PENDING 已指派开发，换对接人会造成"指派归属"混乱）
//   - request_type 不可改（v2.0 硬填 ONE_OFF_EXPORT，不再支持改）
//   - archived 协作单不可编辑（已软删除）
//   - oa_request_no（external_request_id）改变时需做 UNIQUE 预检
router.put('/api/collab/requests/:id', authenticateToken, requireAdmin, async (req, res) => {
    const { id } = req.params;
    const userId = req.user.id;
    const operatorName = req.user.display_name || req.user.username;

    try {
        const existing = await dbGetAsync('SELECT * FROM collab_requests WHERE id = ?', [id]);
        if (!existing) return res.status(404).json({ error: '协作单不存在' });

        // 软删除拦截
        if (existing.archived_at) {
            return res.status(409).json({
                error: '协作单已作废，不可编辑',
                code: 'ARCHIVED'
            });
        }

        // 状态白名单：PENDING_ASSIGN / PENDING 可编辑（PENDING 要求 submission_version=0 即未提交）
        const isPendingAssign = existing.status === 'PENDING_ASSIGN';
        const isPendingUnsubmitted = existing.status === 'PENDING' && (existing.submission_version || 0) === 0;
        if (!isPendingAssign && !isPendingUnsubmitted) {
            return res.status(409).json({
                error: `当前状态 ${existing.status} 不可编辑（仅 PENDING_ASSIGN 或 PENDING+未提交可编辑文本字段）`,
                code: 'INVALID_STATE',
                current_status: existing.status
            });
        }

        // 拒绝 developer_id / status / request_type 等字段更新（走对应 endpoint 或不可改）
        if (req.body.developer_id !== undefined) {
            return res.status(400).json({
                error: '不能通过 PUT 修改 developer_id，请走 POST /:id/assign 指派/改派',
                code: 'USE_ASSIGN_ENDPOINT'
            });
        }
        if (req.body.status !== undefined && req.body.status !== existing.status) {
            return res.status(400).json({
                error: '不能通过 PUT 修改状态（状态由对应 endpoint 驱动）',
                code: 'CANNOT_UPDATE_STATUS'
            });
        }
        if (req.body.request_type !== undefined && req.body.request_type !== existing.request_type) {
            return res.status(400).json({
                error: '需求类型不可修改（v2.0 固定为 ONE_OFF_EXPORT）',
                code: 'REQUEST_TYPE_LOCKED'
            });
        }
        // PENDING 状态不允许改 contact_person_id（已指派开发，换对接人会破坏指派归属）
        if (!isPendingAssign
            && req.body.contact_person_id !== undefined
            && Number(req.body.contact_person_id) !== existing.contact_person_id) {
            return res.status(400).json({
                error: 'PENDING 状态不允许更换对接人（仅 PENDING_ASSIGN 可改）',
                code: 'CANNOT_CHANGE_CONTACT_IN_PENDING'
            });
        }

        // oa_request_no（external_request_id）UNIQUE 预检：若改了，先看是否与其他协作单冲突
        // v3 创建 endpoint 用的是 oa_request_no 字段，但实际 INSERT 时取了 external_request_id 字段（命名不一致）
        // PUT 允许两个字段名传入，但实际编辑 oa_request_no 字段
        const oaChanged = req.body.oa_request_no !== undefined
            && canonicalizeCollabOa(req.body.oa_request_no) !== (existing.oa_request_no || '');
        if (oaChanged) {
            const newOa = canonicalizeCollabOa(req.body.oa_request_no);
            if (!newOa) {
                return res.status(400).json({ error: 'OA 流程号不能为空', code: 'OA_REQUIRED' });
            }
            const conflict = await dbGetAsync(
                'SELECT id FROM collab_requests WHERE oa_request_no = ? AND id != ?',
                [newOa, id]
            );
            if (conflict) {
                return res.status(409).json({
                    error: `OA 流程号 ${newOa} 已存在关联协作单 #${conflict.id}`,
                    existing_id: conflict.id,
                    code: 'OA_CONFLICT'
                });
            }
        }

        // 字段校验（PUT 走非创建分支）
        const validation = await validateCollabRequestFields(req.body, false);
        if (typeof validation === 'string') {
            return res.status(400).json({ error: validation });
        }

        const updates = [];
        const params = [];
        const fields = ['external_request_id', 'requester_dept', 'requester_name', 'description', 'deadline'];
        for (const f of fields) {
            if (req.body[f] !== undefined) {
                updates.push(`${f} = ?`);
                params.push(typeof req.body[f] === 'string' ? req.body[f].trim() : req.body[f]);
            }
        }
        // v1.70.4 ④ requester_phone（选填，11 位数字；空字符串/null 都视为清空）
        if (req.body.requester_phone !== undefined) {
            let phoneVal = null;
            if (req.body.requester_phone !== null && String(req.body.requester_phone).trim() !== '') {
                phoneVal = String(req.body.requester_phone).trim();
                if (!/^1\d{10}$/.test(phoneVal)) {
                    return res.status(400).json({ error: '业务方负责人手机号必须是 11 位以 1 开头的数字' });
                }
            }
            updates.push('requester_phone = ?');
            params.push(phoneVal);
        }
        // oa_request_no 独立字段（部分前端用 oa_request_no 命名传入）
        if (oaChanged) {
            updates.push('oa_request_no = ?');
            params.push(canonicalizeCollabOa(req.body.oa_request_no));
        }
        // contact_person_id 可改（仅 PENDING_ASSIGN）
        if (isPendingAssign
            && req.body.contact_person_id !== undefined
            && Number(req.body.contact_person_id) !== existing.contact_person_id) {
            const newContact = validation.contactPerson;
            if (!newContact) {
                return res.status(400).json({ error: '指定的对接人无效', code: 'INVALID_CONTACT_PERSON' });
            }
            updates.push('contact_person_id = ?');
            updates.push('contact_person_name = ?');
            params.push(newContact.id, newContact.display_name || newContact.username);
            // v1.66.1：换对接人时清空对接人钉钉通知跟踪字段（旧对接人的已读痕迹不能沾染新对接人）
            updates.push('contact_notified_at = NULL');
            updates.push('contact_notify_message_key = NULL');
            updates.push('contact_read_at = NULL');
        }

        if (updates.length === 0) return res.json({ message: '无字段需要更新' });

        // 条件 UPDATE：兜底并发漂移（防 SELECT 后状态被推进；PENDING 还要兜底 submission_version 未变 + archived_at 未变）
        params.push(id, existing.status);
        const result = await dbRunAsync(
            `UPDATE collab_requests SET ${updates.join(', ')}
              WHERE id = ?
                AND status = ?
                AND archived_at IS NULL
                AND (submission_version IS NULL OR submission_version = 0)`,
            params
        );
        if (!result || result.changes === 0) {
            return res.status(409).json({
                error: '协作单状态已变化（可能已被指派/提交/作废），请刷新后重试',
                code: 'STATE_CHANGED'
            });
        }

        insertCollabLog(id, 'EDIT', userId, operatorName, null);
        res.json({ message: '已更新' });
    } catch (err) {
        logger.error('编辑协作单失败:', err);
        res.status(500).json({ error: err.message });
    }
});

// 4.5 软删除协作单（v1.66.2 加，2026-05-19）
//   - 仅 admin
//   - 仅 PENDING_ASSIGN / PENDING + submission_version=0（未提交脚本/附件）
//   - archived_reason 选填（type=string，trim 后 ≤500 字符）
//   - 写 archived_at + archived_reason + archived_by + 'ARCHIVE_SOFT' 操作日志
//   - 列表 endpoint 默认过滤 archived_at IS NULL，需带 ?show_archived=1 才能看到
router.post('/api/collab/requests/:id/archive', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;

    // id 校验（沿用 bypass / assign endpoint 风格）
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // archived_reason 校验（选填，type=string，trim 后 ≤500 字符）
    let reason = null;
    if (req.body && req.body.archived_reason !== undefined && req.body.archived_reason !== null) {
        if (typeof req.body.archived_reason !== 'string') {
            return res.status(400).json({ error: 'archived_reason 必须是字符串', code: 'INVALID_REASON' });
        }
        const trimmed = req.body.archived_reason.trim();
        if (trimmed.length > 500) {
            return res.status(400).json({ error: 'archived_reason 不能超过 500 字符', code: 'REASON_TOO_LONG' });
        }
        reason = trimmed || null;
    }

    try {
        const collab = await dbGetAsync(
            'SELECT id, status, submission_version, archived_at FROM collab_requests WHERE id = ?',
            [id]
        );
        if (!collab) return res.status(404).json({ error: '协作单不存在' });

        if (collab.archived_at) {
            return res.status(409).json({
                error: '协作单已作废，不可重复作废',
                code: 'ALREADY_ARCHIVED'
            });
        }

        // v1.70.3 业务需求变更：admin 任何非 ARCHIVED 终态都可作废（不再限 PENDING_ASSIGN / PENDING+v0）
        //   - 作废 = 软删除 archived_at 标记，不动 sql_validated_at / done_at / status 等已完成字段（保留历史事实）
        //   - 拒绝 ARCHIVED 终态作废（与 admin-fix 终态保护一致；ARCHIVED 是 admin 主动推到的只读终态）
        //   - archived_at IS NOT NULL（已作废）由上方 ALREADY_ARCHIVED 分支拦截
        if (collab.status === 'ARCHIVED') {
            return res.status(409).json({
                error: '协作单已归档锁定（ARCHIVED 终态），不可作废',
                code: 'ARCHIVED_PROTECTED',
                current_status: collab.status
            });
        }

        // 条件 UPDATE：兜底并发漂移
        //   - status = ? 守卫防 SELECT 后状态变化（如另一 admin 同时把单推到 ARCHIVED；SELECT 已拒 ARCHIVED，
        //     若 SELECT 后被推到 ARCHIVED，status=? 拦截即足够，无需重复 status!='ARCHIVED'，codex 29 审 #3 删冗余）
        //   - archived_at IS NULL 守卫防双作废
        //   - 移除原 submission_version=0 守卫（DONE/SUBMITTED 等有 v>0 的状态也允许作废）
        const result = await dbRunAsync(
            `UPDATE collab_requests
                SET archived_at = datetime('now','localtime'),
                    archived_reason = ?,
                    archived_by = ?
              WHERE id = ?
                AND status = ?
                AND archived_at IS NULL`,
            [reason, userId, id, collab.status]
        );

        if (!result || result.changes === 0) {
            return res.status(409).json({
                error: '协作单状态已变化（可能已被指派/提交/作废），请刷新后重试',
                code: 'STATE_CHANGED'
            });
        }

        insertCollabLog(id, 'ARCHIVE_SOFT', userId, userName, reason);
        logger.info(`[collab-archive] 协作单 #${id} 软删除 by ${userName}${reason ? ` reason=${reason.slice(0, 50)}` : ''}`);

        return res.json({
            message: '协作单已作废',
            id,
            archived_at: new Date().toISOString()
        });
    } catch (e) {
        logger.error(`[collab-archive] 协作单 #${id} 作废异常: ${e.message}`, e);
        return res.status(500).json({ error: '作废失败，请联系管理员', code: 'ARCHIVE_FAILED' });
    }
});

// 4.6 归档锁定协作单（v1.67.1 加，2026-05-20）
//   - 仅 admin
//   - 仅 DONE 可推到 ARCHIVED（已交付 + smoke test 通过的终态）
//   - archived_final_reason 选填（type=string，trim 后 ≤500 字符）
//   - 写 status='ARCHIVED' + archived_final_at + archived_final_reason + archived_final_by + 'ARCHIVE_FINAL' 操作日志
//   - 与 v1.66.2 archived_at 软删除完全独立，互不重叠（软删除是 PENDING_ASSIGN/PENDING 前的撤销；本 endpoint 是 DONE 后的归档锁定）
router.post('/api/collab/requests/:id/archive-final', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;

    // id 校验（沿用 archive / bypass / assign endpoint 风格）
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // archived_final_reason 校验（选填）
    let reason = null;
    if (req.body && req.body.archived_final_reason !== undefined && req.body.archived_final_reason !== null) {
        if (typeof req.body.archived_final_reason !== 'string') {
            return res.status(400).json({ error: 'archived_final_reason 必须是字符串', code: 'INVALID_REASON' });
        }
        const trimmed = req.body.archived_final_reason.trim();
        if (trimmed.length > 500) {
            return res.status(400).json({ error: 'archived_final_reason 不能超过 500 字符', code: 'REASON_TOO_LONG' });
        }
        reason = trimmed || null;
    }

    try {
        const collab = await dbGetAsync(
            'SELECT id, status, archived_at, archived_final_at FROM collab_requests WHERE id = ?',
            [id]
        );
        if (!collab) return res.status(404).json({ error: '协作单不存在' });

        if (collab.archived_at) {
            return res.status(409).json({
                error: '协作单已作废（软删除），不可归档',
                code: 'ALREADY_SOFT_ARCHIVED'
            });
        }

        if (collab.status === 'ARCHIVED' || collab.archived_final_at) {
            return res.status(409).json({
                error: '协作单已归档，不可重复归档',
                code: 'ALREADY_ARCHIVED_FINAL'
            });
        }

        if (collab.status !== 'DONE') {
            return res.status(409).json({
                error: `当前状态 ${collab.status} 不可归档（仅 DONE 可归档）`,
                code: 'NOT_DONE',
                current_status: collab.status
            });
        }

        // 条件 UPDATE：兜底并发漂移
        const result = await dbRunAsync(
            `UPDATE collab_requests
                SET status = 'ARCHIVED',
                    archived_final_at = datetime('now','localtime'),
                    archived_final_reason = ?,
                    archived_final_by = ?
              WHERE id = ?
                AND status = 'DONE'
                AND archived_at IS NULL
                AND archived_final_at IS NULL`,
            [reason, userId, id]
        );

        if (!result || result.changes === 0) {
            return res.status(409).json({
                error: '协作单状态已变化（可能已被作废/归档），请刷新后重试',
                code: 'STATE_CHANGED'
            });
        }

        insertCollabLog(id, 'ARCHIVE_FINAL', userId, userName, reason);
        logger.info(`[collab-archive-final] 协作单 #${id} 归档锁定 by ${userName}${reason ? ` reason=${reason.slice(0, 50)}` : ''}`);

        // codex 十八审 #4：返回真实落库值（localtime ISO），避免响应时区与 DB 落库值不一致导致前端跳变
        const updated = await dbGetAsync(
            'SELECT archived_final_at FROM collab_requests WHERE id = ?',
            [id]
        );
        return res.json({
            message: '协作单已归档',
            id,
            archived_final_at: updated && updated.archived_final_at ? updated.archived_final_at : null,
            current_status: 'ARCHIVED'
        });
    } catch (e) {
        logger.error(`[collab-archive-final] 协作单 #${id} 归档异常: ${e.message}`, e);
        return res.status(500).json({ error: '归档失败，请联系管理员', code: 'ARCHIVE_FINAL_FAILED' });
    }
});

// ============================================================
// POST /api/collab/requests/:id/create-chat
//   v1.69.0 拉起钉钉沟通群（数据协作模块）
//   三方任一在未归档时可触发；幂等：已建群直接返回旧 chatid
//   群主 = 触发人；群成员固定含示例用户A(ADMIN_ID=3) + 对接人 + 当前 developer(若已指派)
//   钉钉无 disband 服务端 API，群留作历史沟通记录
// ============================================================
router.post('/api/collab/requests/:id/create-chat', authenticateToken, async (req, res) => {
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
    // codex M2：userId 正整数守卫（与 developer_id=0/contact_person_id=0 占位策略对齐）
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
    }

    try {
        const collab = await dbGetAsync(
            `SELECT id, status, archived_at, archived_final_at, oa_request_no,
                    description, requester_name, requester_phone, contact_person_id, developer_id,
                    dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) return res.status(404).json({ error: '协作单不存在' });

        if (collab.archived_at) {
            return res.status(409).json({ error: '协作单已作废，不可拉起群聊', code: 'ALREADY_SOFT_ARCHIVED' });
        }
        if (collab.status === 'ARCHIVED' || collab.archived_final_at) {
            return res.status(409).json({ error: '协作单已归档，不可拉起群聊', code: 'ALREADY_ARCHIVED_FINAL' });
        }

        // 权限校验：三方任一（admin / 对接人 / 当前 developer）
        // codex M2：contact_person_id 也显式排除 0 占位值（与 developer_id 一致）
        const isAdmin = userRole === 'admin';
        const isContactPerson = Number(collab.contact_person_id) > 0 && Number(collab.contact_person_id) === userId;
        const isDeveloper = Number(collab.developer_id) > 0 && Number(collab.developer_id) === userId;
        if (!isAdmin && !isContactPerson && !isDeveloper) {
            return res.status(403).json({
                error: '仅 admin / 对接人 / 当前开发可拉起群聊',
                code: 'NOT_ALLOWED'
            });
        }

        // 幂等：已建群直接返回旧值
        if (collab.dingtalk_open_conversation_id) {
            return res.json({
                message: '协作单已有沟通群（请到钉钉客户端查看）',
                id,
                chat_id: collab.dingtalk_chat_id,
                open_conversation_id: collab.dingtalk_open_conversation_id,
                chat_name: collab.dingtalk_chat_name,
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

        // 构造群成员：示例用户A（固定 admin）+ 对接人 + 当前 developer(若已指派) + 触发人
        // v1.79.x codex 审 medium-1：所有成员来源统一走 addRealChatMember，排除内置 admin(id=1) + 无效/占位 id
        //   （含触发人本是 id=1，或 id=1 被指派为对接人/开发的情况）。示例用户A(3) 正整数 ≠1 照常加入。
        const memberUserIds = new Set();
        addRealChatMember(memberUserIds, COLLAB_CHAT_ADMIN_ID);
        addRealChatMember(memberUserIds, collab.contact_person_id);
        addRealChatMember(memberUserIds, collab.developer_id);
        addRealChatMember(memberUserIds, userId);

        // 拉取所有成员的 dingtalk_user_id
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

        // v1.70.4 ④ 业务方负责人手机号反查（最佳努力）
        //   - requester_phone 非空 → 正则防御（codex 30 审 #8 后台直写脏数据兜底）→ getUserIdByMobile 反查
        //   - 命中则把业务方真人加入群；未命中/异常 → 静默降级走现有 4 人组逻辑
        //   - 失败不阻塞群创建，仅写脱敏日志（codex 30 审 #5：手机号合规脱敏 138****5678）
        //   - 注意：业务方真人可能不在 users 表里，所以独立拿一个 dingUserId 单独 push 到 dingUserIds，不进 memberRows
        let requesterDingUid = null;
        if (collab.requester_phone) {
            // codex 30 审 #8 防御：反查前再走一次正则，非法值跳过避免传给钉钉
            if (!/^1\d{10}$/.test(collab.requester_phone)) {
                logger.warn(`[collab-create-chat] 协作单 #${id} requester_phone 格式非法（${maskPhone(collab.requester_phone)}），跳过反查降级走现有成员`);
            } else {
                try {
                    const rawDingUid = await dingtalkNotify.getUserIdByMobile(token, collab.requester_phone);
                    // codex 30 审 #6：钉钉 userId 规范化（防字符串/数字/空白脏数据漏匹配）
                    requesterDingUid = rawDingUid != null ? String(rawDingUid).trim() : null;
                    if (requesterDingUid) {
                        logger.info(`[collab-create-chat] 协作单 #${id} 业务方手机号 ${maskPhone(collab.requester_phone)} 反查命中 dingtalk_user_id=${requesterDingUid}`);
                    }
                } catch (err) {
                    const cls = dingtalkNotify.classifyError(err);
                    logger.warn(`[collab-create-chat] 协作单 #${id} 业务方手机号 ${maskPhone(collab.requester_phone)} 反查失败：errcode=${cls.errcode} reason=${cls.reason}，降级走现有成员`);
                    insertCollabLog(id, 'CREATE_CHAT_REQUESTER_LOOKUP_FAIL', userId, userName, `phone=${maskPhone(collab.requester_phone)} errcode=${cls.errcode}`);
                    requesterDingUid = null;
                }
            }
        }

        // 补齐 dingtalk_user_id（缺失的按手机号反查）
        const dingUserIds = [];
        for (const m of memberRows) {
            let dingUid = m.dingtalk_user_id;
            if (!dingUid) {
                if (!m.phone) {
                    return res.status(400).json({
                        error: `${m.display_name || 'user#' + m.id} 未绑定手机号，无法拉入钉钉群`,
                        suggestion: '请到 admin → 用户管理 → 编辑该用户 → 填写手机号后重试',
                        code: 'NO_PHONE',
                        target_user_id: m.id
                    });
                }
                try {
                    dingUid = await dingtalkNotify.getUserIdByMobile(token, m.phone);
                    // codex M3：仅在 dingtalk_user_id 为空时回写，避免并发或手动改过的值被覆盖
                    await dbRunAsync(
                        `UPDATE users SET dingtalk_user_id = ?
                         WHERE id = ? AND (dingtalk_user_id IS NULL OR dingtalk_user_id = '')`,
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
            // v1.70.4 codex 30 审 #6：dingtalk_user_id 归一化（防 users 表脏数据 - 数字/带空白字符）
            const normalizedDingUid = dingUid != null ? String(dingUid).trim() : '';
            dingUserIds.push({ userId: m.id, dingtalk_user_id: normalizedDingUid, display_name: m.display_name });
        }

        // v1.70.4 ④ 业务方真人加入群（最佳努力，反查命中才加）
        //   - 不进 users 表，所以没有 userId（platform 内部用户 id）；用 0 占位但 dingtalk_user_id 是真实的
        //   - 去重保护：钉钉接口本身对重复 userId 会忽略，但本地也做 set 防御
        //   - codex 30 审 #6：两侧 dingtalk_user_id 已归一化为 trim 后字符串，严格相等可靠
        if (requesterDingUid) {
            const dupExisting = dingUserIds.some(u => u.dingtalk_user_id === requesterDingUid);
            if (!dupExisting) {
                dingUserIds.push({
                    userId: 0,  // 平台无对应账号
                    dingtalk_user_id: requesterDingUid,
                    display_name: `${collab.requester_name || '业务方'}（业务方）`
                });
            }
        }

        // v1.71.2 (5/25)：群主始终固定为示例用户A（COLLAB_CHAT_ADMIN_ID），方便示例用户A有意识地解散群（钉钉无服务端 disband API）
        // 原逻辑：找触发人当群主 → 谁拉群谁是 owner，群解散需联系当时拉群人，admin 不便统一收口
        // 现逻辑：固定为 COLLAB_CHAT_ADMIN_ID；示例用户A本来就在 memberUserIds 中（line 10854），useridlist 必含示例用户A，满足钉钉硬约束
        const owner = dingUserIds.find(u => u.userId === COLLAB_CHAT_ADMIN_ID);
        if (!owner) {
            // 理论不触发：line 10854 已强制 add(COLLAB_CHAT_ADMIN_ID)，缺失会在 line 10864 提前 return MEMBER_NOT_FOUND
            // 这里作为防御性兜底，避免示例用户A users 记录被 admin 误删后 endpoint 静默继续
            return res.status(500).json({ error: '平台群主（示例用户A）钉钉账号未找到', code: 'OWNER_NOT_FOUND' });
        }

        // 群名：[OA-{oa_request_no}] {requester_name} {YYYY-MM-DD}（≤20 字符兜底截断）
        // v1.69.3 修复 OA- 前缀重复（admin 录入的 oa_request_no 可能已带 OA-/TEST-OA- 前缀）
        const rawOa = collab.oa_request_no || `id${id}`;
        const oa = rawOa.replace(/^(test-)?oa-?/i, '');
        const today = new Date().toISOString().slice(0, 10);  // YYYY-MM-DD
        let chatName = `[OA-${oa}] ${collab.requester_name || ''} ${today}`;
        if (chatName.length > 20) chatName = chatName.slice(0, 20);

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
            insertCollabLog(id, 'CREATE_CHAT_FAIL', userId, userName, `chat/create:${cls.reason}`);
            return res.status(502).json({ error: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg, reason: cls.reason, code: 'CHAT_CREATE_FAILED' });
        }
        if (chatCreateResult.errcode !== 0) {
            const cls = dingtalkNotify.classifyError(chatCreateResult);
            insertCollabLog(id, 'CREATE_CHAT_FAIL', userId, userName, `chat/create:errcode=${chatCreateResult.errcode}`);
            return res.status(502).json({
                error: cls.hint, errcode: chatCreateResult.errcode, errmsg: chatCreateResult.errmsg,
                reason: cls.reason, code: 'CHAT_CREATE_REJECTED'
            });
        }

        const newChatId = chatCreateResult.chatid;
        const newOpenConvId = chatCreateResult.openConversationId;

        // codex H1+H2+M1：条件 UPDATE 兜底三重风险
        //   1. dingtalk_open_conversation_id IS NULL → 并发同时建群时，后写入者落不进库（H2）
        //   2. archived_at/final_at/status 守卫 → 建群中协作单被归档/作废时拒绝落库（M1）
        //   3. UPDATE 失败 → 结构化打印 collab_id/chatid/openConversationId 供管理员手工补录（H1）
        // 钉钉无 disband 服务端 API，落库失败后群已存在但平台不可见，需要手工修复
        let updateResult;
        try {
            updateResult = await dbRunAsync(
                `UPDATE collab_requests
                    SET dingtalk_chat_id = ?,
                        dingtalk_open_conversation_id = ?,
                        dingtalk_chat_created_at = datetime('now','localtime'),
                        dingtalk_chat_created_by = ?,
                        dingtalk_chat_name = ?
                  WHERE id = ?
                    AND archived_at IS NULL
                    AND archived_final_at IS NULL
                    AND status <> 'ARCHIVED'
                    AND dingtalk_open_conversation_id IS NULL`,
                [newChatId, newOpenConvId, userId, chatName, id]
            );
        } catch (dbErr) {
            // H1：DB exception 时把已建群信息结构化记到日志，便于管理员按 SQL 补录
            logger.error(`[collab-create-chat] CRITICAL 钉钉群已建但落库异常 collab_id=${id} chatid=${newChatId} open_conversation_id=${newOpenConvId} chat_name=${chatName} created_by=${userId}(${userName}) error=${dbErr.message}`);
            insertCollabLog(id, 'CREATE_CHAT_DB_FAILED', userId, userName, `chatid=${newChatId} open_conv_id=${newOpenConvId} err=${dbErr.message}`);
            return res.status(500).json({
                error: '钉钉群已创建但平台落库失败，请联系管理员手工补录（详见后端日志 CREATE_CHAT_DB_FAILED）',
                code: 'CHAT_CREATED_DB_UPDATE_FAILED',
                chat_id: newChatId,
                open_conversation_id: newOpenConvId,
                chat_name: chatName
            });
        }
        if (!updateResult || updateResult.changes === 0) {
            // H2+M1：守卫未通过 → 协作单在 chat/create 期间被归档/作废 或 别人已抢先建群
            // 重新读 db 决定返回路径
            const refreshed = await dbGetAsync(
                'SELECT status, archived_at, archived_final_at, dingtalk_chat_id, dingtalk_open_conversation_id, dingtalk_chat_name FROM collab_requests WHERE id = ?',
                [id]
            );
            // 别人抢先建群 → 退化为幂等返回（旧群信息），把本次新建的群孤儿信息记日志
            if (refreshed && refreshed.dingtalk_open_conversation_id) {
                logger.warn(`[collab-create-chat] 并发竞态：协作单 #${id} 另一请求已先落库（${refreshed.dingtalk_chat_id}），本次新建群信息丢弃 chatid=${newChatId} open_conv_id=${newOpenConvId}`);
                insertCollabLog(id, 'CREATE_CHAT_RACE_DROP', userId, userName, `dropped chatid=${newChatId}, kept=${refreshed.dingtalk_chat_id}`);
                return res.json({
                    message: '协作单已有沟通群（您本次新建的群因并发竞态被舍弃，请群主在钉钉客户端解散）',
                    id,
                    chat_id: refreshed.dingtalk_chat_id,
                    open_conversation_id: refreshed.dingtalk_open_conversation_id,
                    chat_name: refreshed.dingtalk_chat_name,
                    idempotent: true,
                    race_dropped_chat_id: newChatId
                });
            }
            // 否则是归档/作废守卫拦下 → 群已建但协作单已锁定，记日志返回 STATE_CHANGED
            logger.error(`[collab-create-chat] STATE_CHANGED 协作单 #${id} 在 chat/create 期间被归档/作废 chatid=${newChatId} open_conv_id=${newOpenConvId} chat_name=${chatName} created_by=${userId}(${userName})`);
            insertCollabLog(id, 'CREATE_CHAT_STATE_CHANGED', userId, userName, `chatid=${newChatId} open_conv_id=${newOpenConvId}`);
            return res.status(409).json({
                error: '协作单状态已变化（可能已被作废/归档），群已建出但未关联到协作单，请群主在钉钉客户端手动解散',
                code: 'STATE_CHANGED',
                chat_id: newChatId,
                open_conversation_id: newOpenConvId
            });
        }
        insertCollabLog(id, 'CREATE_CHAT', userId, userName, `chatid=${newChatId}`);
        logger.info(`[collab-create-chat] 协作单 #${id} 拉群成功 by ${userName} chatid=${newChatId}`);

        // 发欢迎卡片 + 一段话（best-effort，失败不影响主流程）
        const descText = String(collab.description || '').slice(0, 30);
        const cardTitle = `关于 OA-${oa} 「${descText}」需求取数沟通群`;
        const cardMarkdown = [
            `## 协作单沟通群已创建`,
            ``,
            `**协作单**：OA-${oa}`,
            `**业务方**：${collab.requester_name || '-'}`,
            `**需求描述**：${dingtalkNotify.escapeMarkdown(descText)}`,
            `**拉群人**：${userName}`,
            ``,
            `> 请相关方在群内同步上下文，推进协作单。`
        ].join('\n');
        try {
            const cardResp = await dingtalkNotify.sendGroupMessage(token, robotCode, newOpenConvId, 'sampleMarkdown', { title: cardTitle, text: cardMarkdown });
            if (cardResp && cardResp.code) {
                logger.warn(`[collab-create-chat] #${id} 群卡片发送失败 code=${cardResp.code} msg=${cardResp.message || ''}`);
            }
            const plainText = `关于 OA-${oa} 「${descText}」需求取数沟通群`;
            const textResp = await dingtalkNotify.sendGroupMessage(token, robotCode, newOpenConvId, 'sampleText', { content: plainText });
            if (textResp && textResp.code) {
                logger.warn(`[collab-create-chat] #${id} 群文本发送失败 code=${textResp.code} msg=${textResp.message || ''}`);
            }
        } catch (err) {
            logger.warn(`[collab-create-chat] #${id} 群消息发送异常（不影响建群）: ${err.message}`);
        }

        return res.json({
            message: '沟通群已创建，请到钉钉客户端查看（钉钉无解散接口，使用完后由群主在客户端手动解散）',
            id,
            chat_id: newChatId,
            open_conversation_id: newOpenConvId,
            chat_name: chatName,
            member_count: dingUserIds.length,
            idempotent: false
        });
    } catch (e) {
        logger.error(`[collab-create-chat] 协作单 #${id} 拉群异常: ${e.message}`, e);
        return res.status(500).json({ error: '拉群失败，请联系管理员', code: 'CREATE_CHAT_FAILED' });
    }
});

// ============================================================
// 钉钉公用发送路径（v3 二级转派抽取，2026-05-19）
// 输入：targetUser 必须含 { id, display_name, phone, dingtalk_user_id }
//       title + markdown + operatorInfo { id, name } 用于审计日志
// 输出：{ ok, status, body }
//        - ok=true 时 status=200 + body={message, target_user_name, notified_at, processQueryKey}
//        - ok=false 时 status=4xx/5xx + body 含 error/errcode/errmsg/reason/suggestion
// 副作用：成功时返回 processQueryKey 让调用方决定是否落 notify_message_key（创建模板才需要落）
// best-effort 调用方：拿 result 不要 throw；按 ok 分支处理或仅记日志
// ============================================================
async function sendCollabDingtalkRaw(collabId, targetUser, title, markdown, operatorInfo) {
    // 1. 取凭证
    const [appKey, appSecret, robotCode] = await Promise.all(
        ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig)
    );
    if (!appKey || !appSecret || !robotCode) {
        return { ok: false, status: 500, body: { error: '钉钉配置未填写,请管理员先到系统配置 → 钉钉配置填写凭证', reason: 'no_config' } };
    }

    // 2. phone 校验
    if (!targetUser.phone) {
        return {
            ok: false, status: 400,
            body: {
                error: `${targetUser.display_name || 'user#' + targetUser.id} 未绑定手机号`,
                suggestion: '请到 admin → 用户管理 → 编辑该用户 → 填写手机号后重试',
                reason: 'no_phone'
            }
        };
    }

    // 3. 取 access_token
    let token;
    try {
        token = await dingtalkNotify.getAccessToken(appKey, appSecret);
    } catch (err) {
        const cls = dingtalkNotify.classifyError(err);
        insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `gettoken:${cls.reason}`);
        return { ok: false, status: 502, body: { error: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg, reason: cls.reason } };
    }

    // 4. dingtalk_user_id 缓存
    let dingUserId = targetUser.dingtalk_user_id;
    if (!dingUserId) {
        try {
            dingUserId = await dingtalkNotify.getUserIdByMobile(token, targetUser.phone);
            await dbRunAsync('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', [dingUserId, targetUser.id]);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `get_by_mobile:${cls.reason}`);
            return {
                ok: false, status: 400,
                body: {
                    error: '钉钉用户查询失败',
                    detail: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg,
                    suggestion: '请确认手机号已加入企业钉钉',
                    reason: cls.reason
                }
            };
        }
    }

    // 5. 发送 + token_expired 伪重试一次
    async function doSend(useToken) {
        return await dingtalkNotify.sendMarkdownToUser(useToken, robotCode, [dingUserId], title, markdown);
    }

    let sendResult;
    try {
        sendResult = await doSend(token);
    } catch (err) {
        const cls = dingtalkNotify.classifyError(err);
        insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `send:${cls.reason}`);
        return { ok: false, status: 502, body: { error: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg, reason: cls.reason } };
    }

    if (sendResult.errcode && sendResult.errcode !== 0) {
        const cls = dingtalkNotify.classifyError(sendResult);
        if (cls.reason === 'token_expired') {
            dingtalkNotify.clearCachedToken();
            try {
                const freshToken = await dingtalkNotify.getAccessToken(appKey, appSecret);
                sendResult = await doSend(freshToken);
            } catch (retryErr) {
                const retryCls = dingtalkNotify.classifyError(retryErr);
                insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `retry:${retryCls.reason}`);
                return { ok: false, status: 502, body: { error: retryCls.hint, errcode: retryCls.errcode, reason: retryCls.reason } };
            }
            if (sendResult.errcode && sendResult.errcode !== 0) {
                const retryCls2 = dingtalkNotify.classifyError(sendResult);
                insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `retry:${retryCls2.reason}`);
                return { ok: false, status: 502, body: { error: retryCls2.hint, errcode: retryCls2.errcode, errmsg: retryCls2.errmsg, reason: retryCls2.reason } };
            }
        } else {
            if (cls.clearUserId) {
                await dbRunAsync('UPDATE users SET dingtalk_user_id = NULL WHERE id = ?', [targetUser.id]);
            }
            insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `send:${cls.reason}`);
            return { ok: false, status: 502, body: { error: cls.hint, errcode: cls.errcode, errmsg: cls.errmsg, reason: cls.reason } };
        }
    }

    // ── 软成功拦截（对齐项目既有 dingtalkSendOk 范式：server.js notify-expected / utils/issue-notify.js 分层判定）──
    //   钉钉 oToMessages/batchSend 成功时**可能不返 errcode**，仅凭 errcode 判成功会把"软成功"误当真成功：
    //     uid 失效/离职 → invalidStaffIdList；限流 → flowControlledStaffIdList；被规则过滤 → filteredStaffIdList；
    //     三者都过但无 processQueryKey = 钉钉未确认送达。任一命中都=未真送达，必须当失败——
    //     否则照写 notified_at + message_key=null → 静默漏发 + 后续查已读报"缺少消息标识"（2026-06-23 #2972 实证）。
    //   collab 单聊只发 dingUserId 一人，列表命中该 userid 即未送达（同 issue-notify codex #2 high）。
    //   ⚠️ 本函数恒单收件人；若未来扩展为多人发送，hitList「只判当前 uid」语义不再适配，
    //      需改返回结构（区分各 uid 成败）+ 调用方落库策略（codex 105 L-1）。
    //   失败日志 detail 带命中 uid（sendTarget），便于排查同一账号反复失败；uid 非敏感 token（codex 105 L-3）。
    const sendTarget = String(dingUserId).trim();
    const hitList = (arr) => Array.isArray(arr) && arr.map(v => String(v).trim()).includes(sendTarget);
    if (hitList(sendResult.invalidStaffIdList)) {
        // uid 失效/离职：清缓存，下次发送的 dingtalk_user_id 缓存分支会重新 getUserIdByMobile 反查最新 userid（自愈换号）
        await dbRunAsync('UPDATE users SET dingtalk_user_id = NULL WHERE id = ?', [targetUser.id]);
        insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `send:user_invalid:${sendTarget}`);
        return { ok: false, status: 502, body: { error: `收件人 ${targetUser.display_name} 的钉钉账号失效或已离职，消息未送达，请核对其手机号是否仍在企业钉钉`, reason: 'user_invalid' } };
    }
    if (hitList(sendResult.flowControlledStaffIdList)) {
        insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `send:rate_limit:${sendTarget}`);
        return { ok: false, status: 502, body: { error: '钉钉发送被限流，消息未送达，请稍后重试', reason: 'rate_limit' } };
    }
    if (hitList(sendResult.filteredStaffIdList)) {
        insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `send:filtered:${sendTarget}`);
        return { ok: false, status: 502, body: { error: '消息被钉钉规则过滤，未送达', reason: 'filtered' } };
    }
    if (!sendResult.processQueryKey) {
        // 列表都过但无消息标识：钉钉未确认送达（罕见），硬失败不写 notified_at（对齐同模块 notify-expected / notify-requester-done）
        insertCollabLog(collabId, 'NOTIFY_FAIL', operatorInfo.id, operatorInfo.name, `send:no_query_key:${sendTarget}`);
        return { ok: false, status: 502, body: { error: '钉钉未返回消息标识，发送状态未确认，请重试', reason: 'no_query_key' } };
    }

    return {
        ok: true, status: 200,
        body: {
            target_user_name: targetUser.display_name,
            notified_at: new Date().toISOString(),
            processQueryKey: sendResult.processQueryKey || null
        }
    };
}

// 取协作单 + target_db_name 的辅助（钉钉模板拼装需要）
async function getCollabWithDbName(id) {
    return await dbGetAsync(
        `SELECT c.*, dc.name AS target_db_name
         FROM collab_requests c
         LEFT JOIN db_connections dc ON dc.id = c.target_db_connection_id
         WHERE c.id = ?`,
        [id]
    );
}

// 5. 触发钉钉通知（v3 二级转派改造：admin 在 PENDING_ASSIGN/PENDING 状态可调）
// 流程:取协作单 → 按状态选模板 + 收件人 →（PENDING_ASSIGN 发对接人创建模板；PENDING 发开发指派模板）
//      → sendCollabDingtalkRaw → 仅 PENDING 时落 notified_at + processQueryKey（已读回执跟踪用，对应开发端首次指派）
// v3 注意：原 v2.0 PENDING 状态发开发的语义保留；新增 PENDING_ASSIGN 发对接人。已读回执（notify_message_key）只在
//        "发开发"成功时落（PENDING 路径），因为对接人接收的"创建模板"不需要已读跟踪。
// codex 十六审 #3 high 权限拆分：
//   - PENDING_ASSIGN：仅 admin 可调（通知对接人）
//   - PENDING：admin 或本单 contact_person 可调（通知开发；对接人指派后能自助通知）
// codex 十六审 #4 high：notify 重发 PENDING 时同步清空 read_at（避免旧 processQueryKey 已读时间复用）
router.post('/api/collab/requests/:id/notify', authenticateToken, requireNonViewer, async (req, res) => {
    const { id } = req.params;
    try {
        const collab = await getCollabWithDbName(id);
        if (!collab) return res.status(404).json({ error: '协作单不存在' });
        // v1.72.3：扩展 EXPORTING 状态支持通知 exporter
        if (collab.status !== 'PENDING_ASSIGN'
            && collab.status !== 'PENDING'
            && collab.status !== 'EXPORTING') {
            return res.status(409).json({ error: `当前状态 ${collab.status} 不可发送通知（仅 PENDING_ASSIGN / PENDING / EXPORTING 可触发）` });
        }

        // codex 十六审 #3：按状态分支权限
        const currentUserId = Number(req.user.id);
        const isAdmin = req.user.role === 'admin';
        if (collab.status === 'PENDING_ASSIGN' && !isAdmin) {
            return res.status(403).json({ error: 'PENDING_ASSIGN 状态仅 admin 可发送通知', code: 'NOT_NOTIFIER' });
        }
        if (collab.status === 'PENDING') {
            const isContactPerson = Number(collab.contact_person_id) === currentUserId;
            if (!isAdmin && !isContactPerson) {
                return res.status(403).json({ error: '仅 admin 或本单对接人可发送通知', code: 'NOT_NOTIFIER' });
            }
        }
        // v1.72.3：EXPORTING 状态权限分支
        //   - admin_direct 模式：仅 admin 可通知（与 admin 直派权限对齐）
        //   - normal 模式：admin / 对接人 / 开发 都可通知（forward 后想"重发"通知 exporter 用）
        if (collab.status === 'EXPORTING') {
            if (collab.assign_mode === 'admin_direct') {
                if (!isAdmin) {
                    return res.status(403).json({
                        error: 'admin 直派模式 EXPORTING 状态仅 admin 可通知',
                        code: 'NOT_NOTIFIER'
                    });
                }
            } else {
                const isContactPerson = Number(collab.contact_person_id) === currentUserId;
                const isDeveloper = Number(collab.developer_id) === currentUserId;
                if (!isAdmin && !isContactPerson && !isDeveloper) {
                    return res.status(403).json({
                        error: '仅 admin / 对接人 / 开发可发送通知',
                        code: 'NOT_NOTIFIER'
                    });
                }
            }
        }

        const platformBaseUrl = await readSystemConfig('platform_base_url');

        // 按状态选收件人 + 模板
        let targetUserId, title, markdown, opLogType;
        if (collab.status === 'PENDING_ASSIGN') {
            targetUserId = collab.contact_person_id;
            title = `待指派协作单 · ${collab.requester_dept}`;
            markdown = dingtalkNotify.buildCollabCreatedCard(collab, platformBaseUrl);
            opLogType = 'NOTIFY_CONTACT';
        } else if (collab.status === 'PENDING') {
            targetUserId = collab.developer_id;
            title = `新临时取数任务 · ${collab.requester_dept}`;
            markdown = dingtalkNotify.buildCollabAssignedCard(collab, platformBaseUrl);
            opLogType = 'NOTIFY';
        } else {
            // v1.72.3：EXPORTING 状态通知 exporter
            targetUserId = collab.exporter_user_id;
            const isDirect = collab.assign_mode === 'admin_direct';
            title = isDirect
                ? `数据导出任务 · admin 直派 · ${collab.requester_dept}`
                : `数据导出任务 · ${collab.requester_dept}`;
            markdown = dingtalkNotify.buildCollabExporterNotifyCard(collab, platformBaseUrl);
            opLogType = isDirect ? 'NOTIFY_EXPORTER_DIRECT' : 'NOTIFY_EXPORTER';
        }

        if (!targetUserId || Number(targetUserId) === 0) {
            // v1.72.3 codex 32 审 H-1 采纳：admin 直派切回流转的特殊错误细化
            //   切回流转后 status=PENDING_ASSIGN + assign_mode='admin_direct' + contact_person_id=0
            //   admin 需要先点"编辑协作单"补齐 D1 才能通知
            if (collab.status === 'PENDING_ASSIGN'
                && collab.assign_mode === 'admin_direct'
                && (!collab.contact_person_id || Number(collab.contact_person_id) === 0)) {
                return res.status(400).json({
                    error: '该单是 admin 直派切回流转单，请先点"编辑协作单"补齐对接人后再通知',
                    code: 'CONTACT_PERSON_NOT_ASSIGNED_AFTER_FALLBACK'
                });
            }
            return res.status(400).json({ error: '收件人未定（PENDING_ASSIGN 需有对接人，PENDING 需已指派开发，EXPORTING 需已指派数据导出人）' });
        }

        const targetUser = await dbGetAsync(
            'SELECT id, display_name, phone, dingtalk_user_id, status FROM users WHERE id = ?',
            [targetUserId]
        );
        if (!targetUser) return res.status(400).json({ error: '收件人账号不存在' });
        if (targetUser.status !== 'active') return res.status(400).json({ error: `收件人 ${targetUser.display_name} 已停用` });

        const operatorInfo = { id: req.user.id, name: req.user.display_name || req.user.username };
        const result = await sendCollabDingtalkRaw(id, targetUser, title, markdown, operatorInfo);
        if (!result.ok) return res.status(result.status).json(result.body);

        // 成功：按状态分支落不同字段组
        // - PENDING_ASSIGN：落 contact_notified_at + contact_notify_message_key（v1.66.1 加，对接人已读跟踪）+ 清 contact_read_at
        // - PENDING：落 notified_at + notify_message_key（开发已读跟踪）+ 清 read_at
        // codex 十六审 #4：重发时清对应路径的 read_at —— 旧 processQueryKey 的"已读时间"不能复用到新 processQueryKey
        if (collab.status === 'PENDING_ASSIGN') {
            await dbRunAsync(
                "UPDATE collab_requests SET contact_notified_at = datetime('now','localtime'), contact_notify_message_key = ?, contact_read_at = NULL WHERE id = ?",
                [result.body.processQueryKey, id]
            );
        } else if (collab.status === 'PENDING') {
            await dbRunAsync(
                "UPDATE collab_requests SET notified_at = datetime('now','localtime'), notify_message_key = ?, read_at = NULL WHERE id = ?",
                [result.body.processQueryKey, id]
            );
        }
        insertCollabLog(id, opLogType, operatorInfo.id, operatorInfo.name, null);

        // 兼容旧前端字段名 developer_name（D2 钉钉模块原返回字段）
        res.json({
            message: '通知已发送',
            developer_name: result.body.target_user_name,  // 兼容旧字段名
            target_user_name: result.body.target_user_name,
            notified_at: result.body.notified_at
        });
    } catch (err) {
        logger.error('POST /api/collab/requests/:id/notify 失败:', err);
        res.status(500).json({ error: err.message });
    }
});

// 6. 查询钉钉已读状态(Day 3 增补 · 方案 1 pull 模式)
// 生产实测:消息发出后约 7 天可查，超窗为空列表；processQueryKey 在 notify 成功时落到对应 message_key 列
// v1.66.1 加 ?recipient=contact|developer 参数：
//   - recipient=developer（默认，向后兼容）：查 notify_message_key + 落 read_at（PENDING/SUBMITTED+ 用）
//   - recipient=contact：查 contact_notify_message_key + 落 contact_read_at（PENDING_ASSIGN 用）
//   - recipient=requester_done（2026-05-29 导出通知业务方）：查 done_notify_message_key + 落 done_read_at（DONE 后通知业务方用）
//     done_read_at 语义 = 业务方已读"完成通知"，不代表下载/打开 xlsx（codex 53 M-1）
router.get('/api/collab/requests/:id/notify-read-status', authenticateToken, async (req, res) => {
    const { id } = req.params;
    const recipient = (req.query.recipient || 'developer').toLowerCase();
    if (recipient !== 'contact' && recipient !== 'developer' && recipient !== 'requester_done' && recipient !== 'expected') {
        return res.status(400).json({ error: '无效的 recipient 值（合法值：contact/developer/requester_done/expected）' });
    }

    // 字段名映射：选不同字段组
    // ⚠️ fieldMap 各值仅内部常量（拼进 SELECT），禁止接入任何用户输入（codex 79 L-2）
    // 2026-06-09 codex 78 H-3：requester_done 收件人 = 业务方负责人（requester_phone 反查钉钉，
    //   无平台账号不走 users 表）——原 user_id:'contact_person_id' 在 admin 直派单 =0 查不到用户，
    //   且发送端已改 requester_phone 反查，已读比对必须用同一收件人 userid 否则永远 false
    const isRequesterDone = recipient === 'requester_done';
    const isRequesterExpected = recipient === 'expected';
    const fieldMap = isRequesterExpected
        ? {
            notified_at: 'expected_notified_at',
            message_key: 'expected_notify_message_key',
            read_at: 'expected_read_at',
            user_id: 'NULL',  // 需求方不在 users 表，收件人 userid 由 requester_phone 反查（同 requester_done）
            //   codex 102 M-3 已知口径约束：requester_phone 若在通知后被改，已读反查按"当前 phone"而非原收件人——与 done 通知同源（codex 78 H-3 确立），待 done+expected 统一落 userid 快照时一并优化，本功能不单开此一致性缺口。
            label: '需求方（预计完成）',
        }
        : isRequesterDone
        ? {
            notified_at: 'done_notified_at',
            message_key: 'done_notify_message_key',
            read_at: 'done_read_at',
            user_id: 'NULL',  // 业务方负责人不在 users 表，收件人 userid 由 requester_phone 反查
            label: '业务方（完成通知）',
        }
        : recipient === 'contact'
        ? {
            notified_at: 'contact_notified_at',
            message_key: 'contact_notify_message_key',
            read_at: 'contact_read_at',
            user_id: 'contact_person_id',
            label: '对接人',
        }
        : {
            notified_at: 'notified_at',
            message_key: 'notify_message_key',
            read_at: 'read_at',
            user_id: 'developer_id',
            label: '开发',
        };

    try {
        const collab = await dbGetAsync(
            `SELECT id, created_by, ${fieldMap.user_id} AS recipient_user_id,
                    requester_name, requester_phone,
                    ${fieldMap.notified_at} AS notified_at,
                    ${fieldMap.message_key} AS message_key,
                    ${fieldMap.read_at} AS read_at
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) return res.status(404).json({ error: '协作单不存在' });
        // expected（需求方·预计完成）已读查询显式权限：仅建单人/admin（方案 §4.3 M-4，守"开发不碰需求方沟通"边界，不复用 done/developer/contact 通用路径）
        if (isRequesterExpected && req.user.role !== 'admin' && Number(collab.created_by) !== Number(req.user.id)) {
            return res.status(403).json({ error: '仅建单人或 admin 可查需求方·预计完成 已读状态', code: 'NOT_AUTHORIZED_EXPECTED_READ' });
        }
        if (!collab.notified_at) return res.status(400).json({ error: `尚未通知${fieldMap.label},无法查询已读状态` });

        // requester_done 收件人显示名 = 业务方负责人姓名（非 users 表用户，2026-06-09 codex 78 H-3）
        const resolveDisplayName = async () => {
            if (isRequesterDone || isRequesterExpected) return collab.requester_name || '业务方负责人';
            const u = await dbGetAsync('SELECT display_name FROM users WHERE id = ?', [collab.recipient_user_id]);
            return u && u.display_name;
        };

        // 已固化 read_at → 直接返回,不再调钉钉(钉钉无"取消已读"语义,固化值即终态)
        if (collab.read_at) {
            const name0 = await resolveDisplayName();
            return res.json({
                recipient,
                notified_at: collab.notified_at,
                // 兼容旧前端字段名（recipient=developer 时返 developer_name；recipient=contact 时返 contact_person_name 风格）
                developer_name: name0,
                recipient_name: name0,
                read: true, read_status: 'read',
                read_at: collab.read_at,
                cached: true,
                queried_at: new Date().toISOString()
            });
        }

        // codex 56-D M-1：message_key 缺失校验放在 7 天窗口判断【之前】——老协作单/钉钉未返消息号时仍返原 400
        //   （不改变 contact/developer 既有语义，避免回归）。
        if (!collab.message_key) {
            return res.status(400).json({ error: `该${fieldMap.label}通知缺少消息标识,无法查询已读状态(老协作单或钉钉端未返回消息号)` });
        }

        // 已读窗口前置（用户 2026-09-28）：满 7 天未固化已读 → 直接答「超期」，不外呼（六端点同一口径）
        if (dingtalkNotify.isBeyondReadWindow(collab.notified_at, Date.now())) {
            const nameExp = await resolveDisplayName();
            return res.json({ recipient, notified_at: collab.notified_at, developer_name: nameExp, recipient_name: nameExp,
                ...dingtalkNotify.EXPIRED_READ_FIELDS, read_user_count: 0, queried_at: new Date().toISOString() });
        }

        // 取钉钉凭证(readStatus 需要 robotCode)
        const [appKey, appSecret, robotCode] = await Promise.all([
            readSystemConfig('dingtalk_app_key'),
            readSystemConfig('dingtalk_app_secret'),
            readSystemConfig('dingtalk_robot_code')
        ]);
        if (!appKey || !appSecret || !robotCode) return res.status(500).json({ error: '钉钉配置未填写' });

        let token;
        try {
            token = await dingtalkNotify.getAccessToken(appKey, appSecret);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            return res.status(502).json({ error: cls.hint, errcode: cls.errcode, reason: cls.reason });
        }

        // 取收件人的 dingtalk userid 做对照
        //   2026-06-09 codex 78 H-3：requester_done 走 requester_phone 反查（与发送端同一收件人，
        //   业务方负责人不在 users 表）；contact/developer 两路维持 users 表查询不变
        let recipientDingUserId = null;
        let recipientDisplayName = null;
        if (isRequesterDone || isRequesterExpected) {
            // codex 79 M-2：错误码与发送端分层一致（phone 空 / 查不到人分开）；
            // codex 79 M-1：502 固定文案，不拼 hint（钉钉 errmsg 可能回显手机号）
            const resolved = await dingtalkNotify.resolveRequesterDingUserId(token, collab.requester_phone);
            if (!resolved.ok) {
                if (resolved.reason === 'requester_phone_empty') {
                    return res.status(400).json({ error: '业务方负责人手机号为空，无法比对已读', code: 'REQUESTER_PHONE_EMPTY', reason: resolved.reason });
                }
                if (resolved.reason === 'requester_invalid') {
                    return res.status(400).json({ error: '业务方手机号查不到企业钉钉号，无法比对已读', code: 'REQUESTER_INVALID', reason: resolved.reason });
                }
                return res.status(502).json({ error: '业务方钉钉号查询失败，请稍后重试', code: 'REQUESTER_LOOKUP_FAILED', reason: resolved.reason });
            }
            recipientDingUserId = resolved.userid;
            recipientDisplayName = collab.requester_name || '业务方负责人';
        } else {
            const recipientUser = await dbGetAsync(
                'SELECT id, display_name, dingtalk_user_id FROM users WHERE id = ?',
                [collab.recipient_user_id]
            );
            recipientDingUserId = recipientUser && recipientUser.dingtalk_user_id;
            recipientDisplayName = recipientUser && recipientUser.display_name;
        }

        // 调钉钉已读 API
        let readResult;
        try {
            readResult = await dingtalkNotify.getReadStatus(token, robotCode, collab.message_key);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            return res.status(502).json({ error: cls.hint, errcode: cls.errcode, reason: cls.reason });
        }

        // 钉钉错误响应(errcode!=0)
        if (readResult.raw && readResult.raw.errcode && readResult.raw.errcode !== 0) {
            const cls = dingtalkNotify.classifyError(readResult.raw);
            return res.status(502).json({
                error: cls.hint,
                errcode: cls.errcode,
                errmsg: cls.errmsg,
                reason: cls.reason
            });
        }

        // 成功：统一三态，列表缺席不等于未读。
        const classification = dingtalkNotify.classifyReadStatus(readResult, recipientDingUserId, collab.notified_at, Date.now());
        const isRead = classification.state === 'read';

        // 提取 readTimestamp 转本地时间字符串
        let readAt = null;
        if (isRead && Array.isArray(readResult.readDetails)) {
            const myEntry = readResult.readDetails.find(item => item.userId === recipientDingUserId && item.readStatus === 'READ');
            if (myEntry && myEntry.readTimestamp) {
                // 单位兼容归一（同其余已读端点：>1e12 毫秒、>1e9 秒）+ 东八区统一格式
                const ts = Number(myEntry.readTimestamp) || 0;
                if (ts > 1e9) readAt = formatNotifyReadTime(ts > 1e12 ? ts : ts * 1000);
            }
        }

        // 首次查到 READ → 固化到对应 read_at 列（按 recipient 写不同字段）
        if (readAt && !collab.read_at) {
            await dbRunAsync(`UPDATE collab_requests SET ${fieldMap.read_at} = ? WHERE id = ?`, [readAt, id]);
        }

        res.json({
            recipient,
            notified_at: collab.notified_at,
            developer_name: recipientDisplayName,  // 兼容旧前端
            recipient_name: recipientDisplayName,
            read_status: classification.state, ...(classification.state === 'unqueryable' ? { unqueryable_reason: classification.reason } : {}),
            read: !!isRead,
            read_at: readAt,
            read_user_count: readResult.readUserIds.length,
            queried_at: new Date().toISOString()
        });
    } catch (err) {
        logger.error('GET /api/collab/requests/:id/notify-read-status 失败:', err);
        res.status(500).json({ error: err.message });
    }
});

// 4.5 提交开发交付物（D3 模块 4）— 端到端：上传 + smoke test + 版本激活
//
// 方案 §6.2 + codex 九审 13 条全采纳（见 docs/local/codex审查记录/数据协作模块/10-D3-模块4-提交API-取舍审-20260513.md）
// codex 十审实施后审查见 11-D3-模块4-代码审-20260513.md（11 条全采纳：8 修 + 3 改注释）
//
// 依赖（codex 十审 #9 隐式依赖标注）：
//   - decryptPassword(encryptedHex)        server.js:1417 同文件共享函数，AES-256-CBC 解密
//   - getMssqlPool(connConfig)             server.js:1436 同文件共享函数，连接池
//   - insertCollabLog(reqId, type, ...)    server.js:9690 同文件共享函数，操作日志
//   - dbGetAsync / dbRunAsync / dbAllAsync server.js:86-100 sqlite3 promise 包装
//   - COLLAB_UPLOAD_BASE                   server.js:9684 uploads/collab 绝对路径
//   - collabUpload                         server.js:9780 multer 实例
//   - collabVersioning / collabSubmitHelpers  utils/ 下独立模块（require 在顶部）
//
// 状态机编排（codex C1，对照表见上述归档文档 §"状态 × 结果 × DB 更新 × 文件去向 对照表"）：
//   1. multer 落盘到 _pending/{id}/
//   2. 前置校验（id 正则 / 存在 / 状态 / 权限 / 文件分类）→ 任一失败 cleanupPendingFiles + 返回错误
//   3. 前置 UPDATE：status → SUBMITTED + last_submitted_at（带 submission_version=oldVer 乐观锁，C3）
//   4. 取目标库连接配置 + 解密密码
//   5. 调 activateNewVersion，runSmokeTest 注入 runRealSmokeTest 闭包
//   6. activateNewVersion 成功 → 后置 UPDATE：status → DONE + sql_validated_at（带乐观锁）
//   7. activateNewVersion 失败：
//      - INCOMPLETE_SNAPSHOT/PATH_VIOLATION → 已 cleanupMovedFiles，cleanupPendingFiles 兜底
//      - SMOKE_TEST_FAILED → 写 sql_validation_status='failed' + sql_validation_error（带乐观锁，C3）
//      - CONCURRENT_SUBMIT → activateNewVersion 已挪到 _orphaned/，409 含 orphanedDir
//      - 其他 → 500 + 通用提示
//
// 单方言（方案 §6.1-A）：目标库必须 type='sqlserver'
router.post('/api/collab/requests/:id/submit',
    authenticateToken,
    requireNonViewer,
    // 取数质量双校验 schema 守门（Commit C 接入点）——双校验列/索引迁移未就绪时本入口 503，
    // 防止 ALTER 失败被吞后 recordQualityForDeveloperSubmit 运行期 SQL 崩（方案 §3.0 codex 30#1 范式）
    requireCollabQualityDualCheckSchemaReady,
    // multer 错误捕获（codex 十审 #1）— multer 是前置中间件，
    // 它抛的 MulterError（超数量/大小/类型）会走 Express error flow，
    // endpoint 内 try/catch 接不到，所以这里手动调 upload(req, res, cb)
    (req, res, next) => {
        // 多文件上传 M2（方案 §B）：交付提交走独立 submitUpload（files:15 = rd≤5 + rs≤5 + re≤5，附件压缩包
        //   支持方案 D7 起 +5），与 collabUpload(files:5) 隔离
        submitUpload.array('files', 15)(req, res, (err) => {
            if (!err) return next();
            // multer 错误统一转 JSON（codex L1 决策落地）
            const isMulterErr = err && err.name === 'MulterError';
            const code = isMulterErr ? err.code : 'UPLOAD_ERROR';
            // 文件可能已部分落盘，清理（注意 req.files 此时可能 undefined）
            try { collabSubmitHelpers.cleanupPendingFiles(req.files, logger); } catch (_) { /* ignore */ }
            logger.warn(`[collab-submit] multer error: code=${code} msg=${err.message}`);
            return res.status(400).json({
                error: '上传文件失败',
                code,
                // multer 自带的 message 通常是英文短句（"Too many files" 等），可直接给前端做提示
                detail: isMulterErr ? err.message : '上传过程异常',
            });
        });
    },
    async (req, res) => {
        const idStr = req.params.id;
        const userId = req.user.id;
        const userName = req.user.username || req.user.display_name || `user#${userId}`;

        // helper：安全清理 multer pending 文件（包装一下传 logger）
        const cleanupPending = () => collabSubmitHelpers.cleanupPendingFiles(req.files, logger);

        // === 前置校验：id 严格正则（codex M1）===
        if (!/^[1-9]\d*$/.test(idStr)) {
            cleanupPending();
            return res.status(400).json({ error: 'id 必须是正整数' });
        }
        const id = parseInt(idStr, 10);

        // 多文件上传 M2 透明度（H-3/RC2-M3）：双校验「取首」唯一封装，passed/failed 共用一条可 grep 的 operation_log，
        //   替换原"取首透明度"散日志（dualcheck_passed_attach 等）；质量结果日志 dualcheck:{kind}/sql=/excel= 仍由 helper 内部写（职责不同：取首 vs 结果）。
        const logDualcheckChecked = (dataId, scriptId, dataTotal, scriptTotal, kind) =>
            insertCollabLog(id, 'QUALITY_RECORD', userId, userName,
                `dualcheck_checked_attachments:data_id=${dataId} script_id=${scriptId} data_total=${dataTotal} script_total=${scriptTotal} record_kind=${kind}`);

        try {
            // === 前置校验：协作单存在 ===
            const collab = await dbGetAsync(
                `SELECT id, status, developer_id, target_db_connection_id, submission_version,
                        description, attachment_dir, submitted_at,
                        oa_request_no, created_at
                   FROM collab_requests WHERE id = ?`,
                [id]
            );
            if (!collab) {
                cleanupPending();
                return res.status(404).json({ error: '协作单不存在' });
            }

            // === 前置校验：状态 ∈ {PENDING, SUBMITTED, DONE}（v1.67.1 加 DONE 用于归档前重传）===
            // DONE 状态允许 developer 重传交付物，submission_version + 1，重走 smoke test；
            // ARCHIVED 由白名单默认拒绝（归档锁定后任何人不可改）
            if (!['PENDING', 'SUBMITTED', 'DONE'].includes(collab.status)) {
                cleanupPending();
                return res.status(409).json({
                    error: `当前状态 ${collab.status} 不允许提交（仅 PENDING/SUBMITTED/DONE 可提交）`,
                    current_status: collab.status,
                });
            }

            // === 前置校验：权限（仅指派 developer 本人）===
            // v3 二级转派方案 §6 拍板：负责人/admin 都不能代开发提交（权责清晰）
            //   - admin 兜底场景请走改派 endpoint（POST /:id/assign 改派给其他在岗开发）
            //   - codex 十审 #6：JWT id 可能是字符串、SQLite developer_id 是数字，用 Number() 归一化
            // B1 占位值方案：developer_id=0 表示未指派（PENDING_ASSIGN 阶段），单独提示更明确
            if (!collab.developer_id || collab.developer_id === COLLAB_UNASSIGNED_DEVELOPER_ID) {
                cleanupPending();
                return res.status(409).json({
                    error: '协作单未指派开发，无法提交（请先由对接人指派开发）',
                    code: 'NOT_ASSIGNED'
                });
            }
            const userIdNum = Number(userId);
            const devIdNum = Number(collab.developer_id);
            const isDev = Number.isSafeInteger(userIdNum) && userIdNum === devIdNum;
            if (!isDev) {
                cleanupPending();
                return res.status(403).json({
                    error: '仅本单指派开发可提交交付物（admin 兜底请走改派）',
                    code: 'NOT_DEVELOPER'
                });
            }

            // === 前置校验：文件分组（多文件上传 M2：≥1 result_data + ≥1 result_script，各 ≤5；per-type 大小卡；
            //   附件压缩包支持方案 D7：0..5 个 result_extra 补充材料压缩包）===
            //   validateCollabAttachmentRule 注入做 per-type 大小校验（RC-M3：脚本 ≤1MB 不被 100MB 粗上限绕过）；
            //   normalizeAttachmentExt 注入做扩展名归一化（D7：分类器不再自行 path.extname().toLowerCase()）
            const grouped = collabSubmitHelpers.groupUploadedDeliveryFiles(req.files, validateCollabAttachmentRule, normalizeAttachmentExt);
            if (!grouped.ok) {
                cleanupPending();
                return res.status(400).json({ error: grouped.reason, code: grouped.code });
            }

            // === 前置校验：目标库配置（codex M5）===
            if (!collab.target_db_connection_id) {
                cleanupPending();
                return res.status(409).json({ error: '协作单缺少目标业务库配置（target_db_connection_id 为空）' });
            }
            // v1.68.0 路由式多方言：放开 sqlserver / mysql，按 type 分派 smoke test
            // 数据协作接入外部源（v1.6 方案 §3.2 A）：两阶段查询，元数据先行、凭证按需再取——
            //   阶段一（不取凭证列）先按 type 分流：
            //     ① 关系型（DB_CONNECTION_TYPES_RELATIONAL）→ 进阶段二取完整凭证行，走原有 smoke 路径
            //     ② external 且已登记免验（isRegisteredExternalSource）→ 不进阶段二，跳过 smoke，
            //        targetConn 直接用阶段一这行（无凭证列，external 也用不到）
            //     ③ external 但未登记 → 422（"存在但未被系统信任"，与"配置缺失"的 500 语义分开，
            //        便于前端/运营一眼看出是"需要先登记"而非"随便填错了 id"）
            //     ④ 其他 type（既非关系型也非已知 external）→ 500 原文案（等价于现状 type IN 查无）
            //   两阶段都在前置 UPDATE 之前执行，保持"查无/方言不支持"类错误副作用与改造前逐字一致。
            let validationMode;
            let targetConn;
            const targetConnMeta = await dbGetAsync(
                `SELECT id, name, type, connection_type, source_system_code
                   FROM db_connections
                  WHERE id = ? AND connection_type = 'source'`,
                [collab.target_db_connection_id]
            );
            if (!targetConnMeta) {
                cleanupPending();
                return res.status(500).json({ error: '目标业务库配置缺失或方言不支持（仅支持 SQL Server / MySQL）' });
            }
            if (DB_CONNECTION_TYPES_RELATIONAL.includes(targetConnMeta.type)) {
                validationMode = VALIDATION_MODES.smoke;
                // R1〔主会话预筛返工·2026-09-02〕阶段二 SQL 曾手写 type IN ('sqlserver','mysql')，
                // 与阶段一判分流用的 DB_CONNECTION_TYPES_RELATIONAL 是两份独立字面量——常量改了
                // 这里不会跟着变。改用同一常量拼 SQL，杜绝副本漂移；并发守卫语义不变（阶段二仍是
                // id + connection_type='source' + 关系型 type 的精确复查，查无仍按"并发边角"处理）。
                const relTypesSql = DB_CONNECTION_TYPES_RELATIONAL.map((t) => `'${t}'`).join(',');
                targetConn = await dbGetAsync(
                    `SELECT id, name, type, host, port, database, username, password
                       FROM db_connections
                      WHERE id = ? AND connection_type = 'source' AND type IN (${relTypesSql})`,
                    [collab.target_db_connection_id]
                );
                if (!targetConn) {
                    // 并发边角：阶段一命中后、阶段二之前该行被删/改型
                    cleanupPending();
                    return res.status(500).json({ error: '目标业务库配置缺失或方言不支持（仅支持 SQL Server / MySQL）' });
                }
            } else if (targetConnMeta.type === EXTERNAL_DB_CONNECTION_TYPE && isRegisteredExternalSource(targetConnMeta)) {
                validationMode = VALIDATION_MODES.external_skip;
                targetConn = targetConnMeta; // 无凭证列，external_skip 模式全程用不到
            } else if (targetConnMeta.type === EXTERNAL_DB_CONNECTION_TYPE) {
                cleanupPending();
                return res.status(422).json({ error: '外部源未登记免验策略', code: 'EXTERNAL_SOURCE_NOT_REGISTERED' });
            } else {
                cleanupPending();
                return res.status(500).json({ error: '目标业务库配置缺失或方言不支持（仅支持 SQL Server / MySQL）' });
            }

            const oldVer = collab.submission_version || 0;

            // === 写 SUBMIT_ATTEMPT 日志（codex M7）===
            // codex 十审 #11：日志回显文件名走 safeDisplayName（basename + 控制字符过滤 + 截断）
            const dataNames = grouped.result_data.map(f => collabSubmitHelpers.safeDisplayName(f.originalname)).join(',');
            const scriptNames = grouped.result_script.map(f => collabSubmitHelpers.safeDisplayName(f.originalname)).join(',');
            insertCollabLog(id, 'SUBMIT_ATTEMPT', userId, userName,
                `oldVer=${oldVer}, data(${grouped.result_data.length})=[${dataNames}] script(${grouped.result_script.length})=[${scriptNames}]`);

            // === 前置 UPDATE：→ SUBMITTED + last_submitted_at（codex C1 + C3）===
            // submitted_at 首次设置时写，后续重提保留原值
            //
            // ⚠️ codex 十审 #2 + #3：本前置 UPDATE 的"乐观锁"语义降级说明
            //   - 当前 oldVer 不变 + status IN ('PENDING','SUBMITTED')，并发两个 submit 都可能通过此步
            //   - 真正的并发仲裁在 activateNewVersion 内部（事务 UPDATE WHERE submission_version=:oldVer）
            //   - 本前置 UPDATE 主要作用：① 状态机推进到 SUBMITTED；② 防 DONE/ARCHIVED 等非法状态进入
            //   - 因此 CONCURRENT_PRE_UPDATE 仅在"DONE/ARCHIVED 被 GET 后又被改回 PENDING/SUBMITTED 的极端时序"下触发
            //   - 4-5 用户内网工具不引入 attempt_token 进一步抢占（性价比低）
            //
            // ⚠️ codex 十一审 #2：sql_validation_status 区分 queued / running
            //   - 前置 UPDATE 只写 'queued'（排队中，等 smoke test 互斥锁）
            //   - validation_started_at **不在此处写**，由 runRealSmokeTest 拿到锁后写
            //   - 这样模块 5 启动恢复扫描只处理真正的 running 超时（validation_started_at 非 NULL）
            //   - 不变量：sql_validation_status='running' ⇒ validation_started_at IS NOT NULL
            //
            // v1.67.1：白名单加 DONE（codex 十八审 #1）—— DONE 重传走归档前修改路径
            //   - 同时清空 done_at + sql_validation_error，避免新一轮验收中详情页仍展示旧"已完成"
            //     语义污染（友好用户：开发删了交付物准备重传时，原 DONE 视觉应消失）
            //   - 不动 friction_* 字段（business 决策：摩擦记录跟"协作过程"而非"单次提交"绑定）
            // C1 G1：写入前先过唯一枚举断言（值不变，仅加一道合法性校验入口）
            const queuedStatus = assertSqlValidationStatus('queued');
            const preUpdate = await dbRunAsync(
                `UPDATE collab_requests
                    SET status = 'SUBMITTED',
                        submitted_at = COALESCE(submitted_at, datetime('now','localtime')),
                        last_submitted_at = datetime('now','localtime'),
                        sql_validation_status = '${queuedStatus}',
                        validation_started_at = NULL,
                        done_at = NULL,
                        sql_validation_error = NULL
                  WHERE id = ? AND submission_version = ? AND status IN ('PENDING','SUBMITTED','DONE') AND archived_at IS NULL`,
                [id, oldVer]
            );
            if (!preUpdate || preUpdate.changes === 0) {
                cleanupPending();
                return res.status(409).json({
                    error: '并发冲突：协作单状态已被其他请求修改，请刷新后重试',
                    code: 'CONCURRENT_PRE_UPDATE',
                });
            }

            // === v3 best-effort 钉钉触发：通知 admin 协作单已提交 ===
            // 5/18 决策：钉钉走部不阻塞主流程；admin 拿不到通知不影响 smoke test 推进
            // 选 admin 用户：role='admin' + status='active' + phone 非空；多个则取最早创建的一个
            // 失败仅记日志（NOTIFY_FAIL），不向调用方返回错误
            (async () => {
                try {
                    // v1.78.1：总开关默认关——开发提交后不再被动通知 admin（admin 主动到平台查看）
                    if (!(await isNotifyAdminOnSubmitEnabled())) {
                        logger.info(`[collab-submit-notify] 协作单 #${id} 提交后 admin 通知已被开关关闭（collab_notify_admin_on_submit≠on），跳过钉钉`);
                        return;
                    }
                    const adminUser = await dbGetAsync(
                        `SELECT id, display_name, phone, dingtalk_user_id
                         FROM users
                         WHERE role = 'admin' AND status = 'active' AND phone IS NOT NULL AND phone != ''
                         ORDER BY created_at ASC LIMIT 1`
                    );
                    if (!adminUser) {
                        logger.info(`[collab-submit-notify] 协作单 #${id} 提交后无可通知的 admin（无手机号或全停用），跳过钉钉`);
                        return;
                    }
                    const collab = await getCollabWithDbName(id);
                    if (!collab) return;
                    const platformBaseUrl = await readSystemConfig('platform_base_url');
                    const title = `协作单已提交 · ${collab.requester_dept}`;
                    const markdown = dingtalkNotify.buildCollabSubmittedCard(collab, platformBaseUrl);
                    const operatorInfo = { id: userId, name: userName };
                    const result = await sendCollabDingtalkRaw(id, adminUser, title, markdown, operatorInfo);
                    if (result.ok) {
                        insertCollabLog(id, 'NOTIFY_ADMIN_SUBMIT', userId, userName, null);
                        logger.info(`[collab-submit-notify] 协作单 #${id} 已通知 admin ${adminUser.display_name}`);
                    } else {
                        logger.warn(`[collab-submit-notify] 协作单 #${id} 通知 admin 失败：${result.body.error}（reason=${result.body.reason}）`);
                    }
                } catch (e) {
                    logger.warn(`[collab-submit-notify] 协作单 #${id} 钉钉触发异常：${e.message}`);
                }
            })();

            // === 解密目标库密码 + 拿连接池 + 建 smoke 闭包（仅 smoke 模式）===
            // 数据协作接入外部源（v1.6 方案 §3.2 A.3）：external_skip 模式全程不解密、不建池、
            //   不构造 smoke 闭包——targetConn（阶段一元数据行）本就没有凭证列。runSmokeTestClosure
            //   缺省 null，供 A.4 activateNewVersion 调用点按 validationMode 判断是否传入。
            let runSmokeTestClosure = null;
            if (validationMode === VALIDATION_MODES.smoke) {
                let dbPassword;
                try {
                    dbPassword = decryptPassword(targetConn.password);
                } catch (e) {
                    cleanupPending();
                    logger.error(`[collab-submit] 目标库密码解密失败: ${e.message}`);
                    // codex 十审 #7：密码/连接失败按"业务验证失败"处理（停留 SUBMITTED + sql_validation_status=failed）
                    // 这里仅写 validation 失败标记，**不回滚 status**（前置 UPDATE 已置 SUBMITTED）
                    // 开发能在详情页看到错误，admin 知晓后调整目标库配置
                    const failedStatus1 = assertSqlValidationStatus('failed'); // C1 G1
                    await dbRunAsync(
                        `UPDATE collab_requests
                            SET sql_validation_status = '${failedStatus1}',
                                sql_validation_error = '目标库配置异常，请联系管理员'
                          WHERE id = ? AND submission_version = ?`,
                        [id, oldVer]
                    ).catch(() => {});
                    return res.status(500).json({ error: '目标库配置异常，请联系管理员' });
                }

                // === 拿连接池（v1.68.0 路由式多方言按 type 分派） ===
                const dialect = targetConn.type;  // 'sqlserver' / 'mysql'
                let pool;
                try {
                    const poolConfig = {
                        host: targetConn.host,
                        port: targetConn.port,
                        database: targetConn.database,
                        username: targetConn.username,
                        password: dbPassword,
                    };
                    pool = dialect === 'mysql' ? await getMysqlPool(poolConfig) : await getMssqlPool(poolConfig);
                } catch (e) {
                    cleanupPending();
                    logger.error(`[collab-submit] 目标库连接失败 (dialect=${dialect}): ${e.message}`);
                    // codex 十审 #7：连接失败 = 业务验证失败，停留 SUBMITTED（不回滚 status）
                    const failedStatus2 = assertSqlValidationStatus('failed'); // C1 G1
                    await dbRunAsync(
                        `UPDATE collab_requests
                            SET sql_validation_status = '${failedStatus2}',
                                sql_validation_error = ?
                          WHERE id = ? AND submission_version = ?`,
                        [collabSubmitHelpers.sanitizeSqlError(`连接业务库失败: ${e.message}`), id, oldVer]
                    ).catch(() => {});
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName, `连接业务库失败`);
                    return res.status(500).json({ error: '业务库连接失败，请联系管理员' });
                }

                // === 调 activateNewVersion ===
                // runSmokeTest 闭包注入 runRealSmokeTest，传 pool + ctx（含 dbAsync 用于拿锁后写 running）
                // codex 十一审 #2：runRealSmokeTest 拿到 Mutex 锁后才把 sql_validation_status 从 'queued' 升级为 'running'
                // v1.68.0：dialect + allowedDb（业务库名）随 ctx 传入，runRealSmokeTest 用于 sql-validator 路由
                runSmokeTestClosure = (scriptPath) =>
                    collabSubmitHelpers.runRealSmokeTest(scriptPath, pool, {
                        requestId: id,
                        oldVer,
                        dbAsync: { runAsync: dbRunAsync },
                        logger,
                        dialect,
                        allowedDb: targetConn.database,
                    });
            }

            // 多文件上传 M2（RC-M1/RC2-M2）：uploadedFiles 严格来自 grouped.orderedFiles（唯一遍历源，禁 concat/重排）。
            //   保序 = 上传序（D1）；typeOrdinal 透传给 activateNewVersion 用于文件名唯一（RC-H1，active+failed 全路径）。
            const uploadedFiles = grouped.orderedFiles.map(o => ({
                attachment_type: o.attachment_type,
                source_path: o.file.path,
                original_name: o.file.originalname,
                uploaded_by: userId,
                uploaded_by_name: userName,
                typeOrdinal: o.typeOrdinal,
            }));

            let activateResult;
            try {
                activateResult = await collabVersioning.activateNewVersion({
                    db,
                    dbAsync: { runAsync: dbRunAsync, getAsync: dbGetAsync, allAsync: dbAllAsync },
                    requestId: id,
                    oldVer,
                    collabRoot: COLLAB_UPLOAD_BASE,
                    description: collab.description,
                    attachmentDir: collab.attachment_dir,
                    // v1.72.0 落盘命名所需字段
                    oaRequestNo: collab.oa_request_no,
                    collabCreatedAt: collab.created_at,
                    uploadedFiles,
                    runSmokeTest: runSmokeTestClosure,
                    logger,
                    validationMode, // C2a：external_skip 时 activateNewVersion 内部跳过 smoke + 写 external_skipped
                    // 〔D25·codex 06 审 H1〕external_skip 必传 revalidate——写事务内二次复核该连接
                    // 仍是"已登记的免验外部源"，堵阶段一命中之后到真正写库激活之间的并发撤销窗口
                    // （删行/改 type/改 code）。smoke 模式传 undefined，activateNewVersion 内部
                    // 不会调用它。
                    revalidate: validationMode === VALIDATION_MODES.external_skip
                        ? async () => {
                            const row = await dbGetAsync(
                                'SELECT id, type, connection_type, source_system_code FROM db_connections WHERE id = ?',
                                [collab.target_db_connection_id]
                            );
                            if (!row || !isRegisteredExternalSource(row)) {
                                const e = new Error('外部源登记已撤销或变更，请联系管理员');
                                e.code = 'EXTERNAL_SOURCE_REVOKED';
                                throw e;
                            }
                        }
                        : undefined,
                });
            } catch (e) {
                // 分支处理（codex C1 + 对照表）
                if (e.code === 'SMOKE_TEST_FAILED') {
                    // smoke test 失败：业务错，HTTP 200 + business_error
                    // v1.70.0 方案 §1.2：附件不再删除，保留在正式目录 status='failed'
                    // activateNewVersion 内部已 INSERT failed 行（BEGIN IMMEDIATE 事务）
                    // e.failedAttachments 含本次 failed 行明细 [{ id, attachment_type, failed_attempt_seq, file_name }]
                    const sqlErr = collabSubmitHelpers.sanitizeSqlError(e.smokeError || e.message);
                    const failedStatus3 = assertSqlValidationStatus('failed'); // C1 G1
                    await dbRunAsync(
                        `UPDATE collab_requests
                            SET sql_validation_status = '${failedStatus3}',
                                sql_validation_error = ?,
                                sql_validated_at = datetime('now','localtime')
                          WHERE id = ? AND submission_version = ?`,
                        [sqlErr, id, oldVer]
                    ).catch(err => logger.warn(`[collab-submit] 写 failed 状态失败: ${err.message}`));
                    const failedCount = Array.isArray(e.failedAttachments) ? e.failedAttachments.length : 0;
                    const attemptSeq = failedCount > 0 ? e.failedAttachments[0].failed_attempt_seq : null;
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName,
                        `${sqlErr} (attempt_seq=${attemptSeq}, 撞墙附件保留 ${failedCount} 个)`);

                    // === 取数质量双校验增强 Commit C：failed 路径质量记录（方案 §5.3 failed→SUBMITTED + #11 核心）===
                    //   - 状态已持久化（UPDATE failed）+ operation_log 已写，在 return 前调用双校验
                    //   - codex Commit C 审 medium-5 说明：14223 UPDATE 即使被 .catch 吞错，前置 UPDATE（14072）
                    //     已把状态推进到 SUBMITTED/queued——质量记录写 failed 与主表 SUBMITTED 语义自洽
                    //     （SUBMITTED + failed 质量留痕 = "提交了但 smoke 没过"）
                    //   - recordKind='failed' → 纯 INSERT，不带 OR IGNORE，纯 append（不进唯一索引，方案 §4.4）
                    //   - submissionSeq=oldVer（failed 不自增 submission_version）
                    //   - excel 侧照常跑（#11 核心可信度——SQL 误伤时 excel 校验仍能反映真实交付质量）
                    //   - 自包 try/catch 永不抛（H-2，方案 §6.1）；不影响 failed 主 return 既有结构
                    //   - codex Commit C 审 high-2 解答：e.failedAttachments[].file_name 由 collab-attachment-versioning.js
                    //     的 finalName 拼接保证含原扩展名（.xlsx/.xls/.sql/.txt），_evaluateExcelSide 走
                    //     `original_name || file_name` fallback 正确识别为 excel（虽然 failedAttachments 没 original_name）
                    let qualityCheckFailed = {
                        sql:   { is_complete: null, missing: [], reason: 'QUALITY_CHECK_FAILED' },
                        excel: { is_complete: null, missing: [], reason: 'QUALITY_CHECK_FAILED' },
                        check_status: 'compute_failed', persistence_status: 'failed'
                    };
                    try {
                        // 从 e.failedAttachments 拿本次 failed 附件（含物理文件，已落盘 status='failed'）
                        // 字段：{id, attachment_type, failed_attempt_seq, file_name, original_name}（M2 起补 original_name）
                        // RC-M2/M-2：显式按 id 升序取「第一份」（INSERT 序 = orderedFiles 序 = 上传序），多文件不靠 DB 偶然序
                        const failedAttArr = Array.isArray(e.failedAttachments)
                            ? [...e.failedAttachments].sort((a, b) => (a.id || 0) - (b.id || 0)) : [];
                        const failedResultData = failedAttArr.find(a => a.attachment_type === 'result_data') || null;
                        const failedResultScript = failedAttArr.find(a => a.attachment_type === 'result_script') || null;
                        const failedDataTotal = failedAttArr.filter(a => a.attachment_type === 'result_data').length;
                        const failedScriptTotal = failedAttArr.filter(a => a.attachment_type === 'result_script').length;
                        const qr = await collabSubmitHelpers.recordQualityForDeveloperSubmit({
                            // #68 D1：helper 改 any-match 后按 allAsync 列出全部 active 模板（不再 LIMIT 1 取最新），
                            //   三件必须同时给齐，缺 allAsync 会在 _classifyActiveExampleXlsx 抛 → 整条记录 compute_failed。
                            dbAsync: { runAsync: dbRunAsync, getAsync: dbGetAsync, allAsync: dbAllAsync },
                            requestId: id,
                            submitterId: userId,
                            submitterName: userName,
                            submissionSeq: oldVer,  // failed 不自增 submission_version
                            recordKind: 'failed',
                            sqlSmokeResult: null,   // → sql_unchecked_reason='SMOKE_FAILED'
                            sqlAttachmentId: failedResultScript ? failedResultScript.id : null,
                            resultDataAttachment: failedResultData,
                            insertLog: insertCollabLog,
                            logger,
                        });
                        if (qr) qualityCheckFailed = qr;
                        // 透明度统一日志（H-3/RC2-M3）：failed 路径取首 id + 各类型总数
                        logDualcheckChecked(
                            failedResultData ? failedResultData.id : 'NA',
                            failedResultScript ? failedResultScript.id : 'NA',
                            failedDataTotal, failedScriptTotal, 'failed');
                    } catch (qe) {
                        logger.warn(`[collab-submit] failed 路径双校验旁路异常（已隔离，不影响 failed 主流程）: ${qe.message}`);
                        insertCollabLog(id, 'QUALITY_RECORD', userId, userName, `dualcheck_failed_endpoint_fallback:${qe.message}`);
                    }

                    return res.status(200).json({
                        business_error: true,
                        message: 'smoke test 验证失败，请检查 SQL；撞墙的附件已保留在失败提交历史中',
                        sql_validation_status: 'failed',
                        sql_validation_error: sqlErr,
                        current_status: 'SUBMITTED',
                        failed_attempt_seq: attemptSeq,
                        failed_attachments: e.failedAttachments || [],
                        // 取数质量双校验结果（方案 §5.3 #11 核心：SQL failed 时仍校验 excel 反映真实交付质量）
                        quality_check: qualityCheckFailed,
                    });
                }
                if (e.code === 'SMOKE_TEST_FAILED_INSERT_FAILED') {
                    // v1.70.0：smoke 失败 + INSERT failed 行自身失败（DB 故障）
                    // activateNewVersion 内部已 moveToOrphanedSubdir('failed_insert_failed') 把文件挪隔离区
                    // 不写 sql_validation_status（避免假象通过），返 500 让前端友好提示
                    logger.error(`[collab-submit] 协作单 #${id} SMOKE_TEST_FAILED 但 INSERT failed 行失败: ${e.message}`);
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName,
                        `smoke 失败附件持久化异常：${e.message}`);
                    return res.status(500).json({
                        error: '提交验证失败且失败记录持久化异常，请联系管理员',
                        code: 'SMOKE_TEST_FAILED_INSERT_FAILED',
                    });
                }
                if (e.code === 'INCOMPLETE_SNAPSHOT') {
                    cleanupPending();
                    return res.status(400).json({ error: e.message, code: 'INCOMPLETE_SNAPSHOT' });
                }
                if (e.code === 'PATH_VIOLATION') {
                    cleanupPending();
                    logger.error(`[collab-submit] 路径越界: ${e.detail}`);
                    return res.status(500).json({ error: '文件路径异常', code: 'PATH_VIOLATION' });
                }
                if (e.code === 'CONCURRENT_SUBMIT') {
                    // activateNewVersion 内部已挪文件到 _orphaned/
                    // codex 十审 #4：物理路径仅写日志，不返回前端（避免暴露目录结构）
                    logger.warn(`[collab-submit] 协作单 #${id} 并发冲突，新文件已隔离到 ${e.orphanedDir}`);
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName, `并发冲突，新文件已隔离`);
                    return res.status(409).json({
                        error: '并发提交冲突，已被另一个请求抢先',
                        code: 'CONCURRENT_SUBMIT',
                    });
                }
                if (e.code === 'RUNNING_UPDATE_STALE') {
                    // codex 十二审 #3：写 running 时 0 行影响 → 状态已被其他流程改动
                    // activateNewVersion 内部已 cleanupMovedFiles 删本次文件
                    // 不写 sql_validation_status（不知道当前状态是什么），返 409 让前端刷新重试
                    logger.warn(`[collab-submit] 协作单 #${id} 状态漂移，写 running 0 行影响`);
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName,
                        '提交期间状态被其他流程改动');
                    return res.status(409).json({
                        error: '协作单状态已被其他流程改动，请刷新后重试',
                        code: 'STATE_DRIFT',
                        retryable: true,
                    });
                }
                if (e.code === 'RUNNING_UPDATE_FAILED') {
                    // codex 十二审 #2：写 running 时 DB 异常 → 系统错
                    // activateNewVersion 内部已 cleanupMovedFiles 删本次文件
                    // 把状态恢复到 'queued' 让前端可重试，不写 failed
                    logger.error(`[collab-submit] 协作单 #${id} 写 running 状态 DB 异常: ${e.message}`);
                    await dbRunAsync(
                        `UPDATE collab_requests
                            SET sql_validation_error = NULL
                          WHERE id = ?
                            AND submission_version = ?
                            AND status = 'SUBMITTED'
                            AND sql_validation_status = 'queued'`,
                        [id, oldVer]
                    ).catch(err => logger.warn(`[collab-submit] 恢复 queued 状态失败: ${err.message}`));
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName,
                        '写 running 状态失败（系统异常）');
                    return res.status(500).json({
                        error: '系统繁忙，请稍后重试',
                        code: 'RUNNING_UPDATE_FAILED',
                        retryable: true,
                    });
                }
                if (e.code === 'SMOKE_MUTEX_WAIT_TIMEOUT') {
                    // codex 十一审 #3 #10 + 十二审 #1：smoke test 互斥等待超时（5s 内没拿到锁）
                    //   - activateNewVersion 内部已 cleanupMovedFiles 删本次新文件
                    //   - **不写 sql_validation_status='failed'**（因为本次根本没真跑过 smoke test）
                    //   - 把状态恢复到 'queued'（保留可重试语义），前端友好提示稍后重试
                    //   - 返回 409 而不是 500，明示业务可重试
                    //   - codex 十二审 #1：WHERE 收紧到 status='SUBMITTED' AND sql_validation_status='queued'
                    //     防止异常时序下覆盖不该改的记录（如本次提交期间被另一流程改成 DONE/ARCHIVED）
                    logger.warn(`[collab-submit] 协作单 #${id} smoke test 互斥等待超时（5s），系统繁忙`);
                    await dbRunAsync(
                        `UPDATE collab_requests
                            SET sql_validation_error = NULL
                          WHERE id = ?
                            AND submission_version = ?
                            AND status = 'SUBMITTED'
                            AND sql_validation_status = 'queued'`,
                        [id, oldVer]
                    ).catch(err => logger.warn(`[collab-submit] 恢复 queued 状态失败: ${err.message}`));
                    insertCollabLog(id, 'SUBMIT_VALIDATION_FAILED', userId, userName,
                        'smoke test 互斥等待超时（系统繁忙）');
                    return res.status(409).json({
                        error: 'smoke test 系统繁忙，请稍后重试',
                        code: 'SMOKE_BUSY',
                        retryable: true,
                    });
                }
                // 其他异常
                // codex 十审 #5：原始 e.message 可能含本地路径/SQL 片段/连接信息，仅写日志不返前端
                cleanupPending();
                logger.error(`[collab-submit] activateNewVersion 未知异常: ${e.message}`, e);
                const failedStatus4 = assertSqlValidationStatus('failed'); // C1 G1
                await dbRunAsync(
                    `UPDATE collab_requests
                        SET sql_validation_status = '${failedStatus4}',
                            sql_validation_error = ?
                      WHERE id = ? AND submission_version = ?`,
                    [collabSubmitHelpers.sanitizeSqlError(`提交失败: ${e.message}`), id, oldVer]
                ).catch(() => {});
                // 〔08-M6·codex 08 审，R3·Opus 预筛收窄为白名单〕本分支是"其他异常"通用兜底，也是
                // D25 revalidate 抛出 EXTERNAL_SOURCE_REVOKED（外部源登记被并发撤销）的落点——此前
                // 响应体只有一句通用文案，前端/客户端无法区分"外部源被撤销"与"系统真故障"两类完全
                // 不同性质的失败。仅 SUBMIT_PASSTHRU_CODES 白名单内的 err.code 透传（SQLITE_*/
                // ENOENT/EPERM 等底层错误码不透传，理由见该常量定义处注释）；message 文案保持通用
                // 不额外暴露内部细节。
                return res.status(500).json({ error: '提交失败，请联系管理员', ...(e.code && SUBMIT_PASSTHRU_CODES.has(e.code) ? { code: e.code } : {}) });
            }

            // === activateNewVersion 内部已 UPDATE：submission_version + sql_validation_status='passed' + sql_validated_at + status='DONE' + done_at + attachment_dir ===
            //     （事务 + 乐观锁已生效，本 endpoint 不再追加 UPDATE）

            insertCollabLog(id, 'SUBMIT_SUCCESS', userId, userName,
                `newVer=${activateResult.newVer}, dir=${activateResult.attachmentDir}`);

            // 数据协作接入外部源（v1.6 方案 §3.2 A.5）：external_skip 成功后额外留痕一条
            //   SMOKE_SKIPPED_EXTERNAL——与 SUBMIT_SUCCESS 是两件事（一条是"提交成功"的通用留痕，
            //   一条是"这次为什么没跑 smoke"的专属说明）。
            //   〔S5 返工·主会话预筛·2026-09-02，注释更正为实话〕insertCollabLog（server.js:13866）
            //   内部是 `db.run(sql, params, (err) => { if (err) logger.error(...) })`——即发即走，
            //   不返回 Promise，调用点本身同步立刻返回；真正的 DB 写入错误发生在**之后**的异步
            //   回调里，被 insertCollabLog 自己的回调 `logger.error` 吃掉，根本不会冒泡回这里。
            //   下面这层 try/catch 因此**catch 不到** DB 写失败——它能接住的只是"调用
            //   insertCollabLog 之前/之中的同步 JS 异常"（如传参本身导致的 TypeError，理论上
            //   凭当前入参不会发生）。保留这层 try/catch 是防御性写法（成本几乎为零），但不要
            //   误读成"它兜住了 DB 错误"——DB 错误的兜底其实在 insertCollabLog 内部，不在这里。
            if (activateResult.validationMode === VALIDATION_MODES.external_skip) {
                try {
                    insertCollabLog(id, 'SMOKE_SKIPPED_EXTERNAL', userId, userName,
                        `外部源免验（系统策略）：${targetConn.name}`);
                } catch (e) {
                    logger.error(`[collab-submit] 协作单 #${id} 调用 insertCollabLog(SMOKE_SKIPPED_EXTERNAL) 同步异常: ${e.message}`);
                }
            }

            // === 取数质量双校验增强 Commit C：主事务成功后旁路写双校验记录（方案 §5.3 passed→DONE 路径）===
            //   - 切换 v3.0 recordQualityOnSubmit → recordQualityForDeveloperSubmit（双校验：SQL+excel；record_kind='passed'；INSERT OR IGNORE）
            //   - recordKind='passed'：走唯一索引幂等（changes=0 → ignored_due_to_duplicate；changes>0 → recorded）
            //   - 自包 try/catch 永不抛（H-2，方案 §6.1）；calc/落库分离 schema 永远返回（compute_failed 兜底）
            //   - 附件 id 从主事务后查（activateNewVersion 不返结构、不侵入老函数）：result_data（excel 侧）+ result_script（SQL 侧）
            //   - codex Commit B 审 high-2 硬约束：passed 路径必须显式查 sqlAttachmentId 传入，避免脱链
            //   - codex Commit C 审 high-1/medium-3 落地：查询缺失时显式 compute_failed + operation_log，
            //     不让"系统异常（附件被 supersede / DB 时序异常）"伪装成"用户未传 result_data"（NO_RESULT_DATA）
            const newVer = activateResult.newVer;
            // 兜底常量（codex Commit C 审 low-7：避免 passed/failed 两处 schema 漂移）
            const qualityCheckFallback = () => ({
                sql:   { is_complete: null, missing: [], reason: 'QUALITY_CHECK_FAILED' },
                excel: { is_complete: null, missing: [], reason: 'QUALITY_CHECK_FAILED' },
                check_status: 'compute_failed', persistence_status: 'failed'
            });
            let qualityCheck = qualityCheckFallback();
            try {
                // 查本次提交的 active 附件（result_data / result_script，submission_version=newVer + status='active'）
                // 多文件上传 M2（M-4/RC-M2）：显式 ORDER BY id ASC，取「第一份」result_data + 第一份 result_script
                //   （INSERT 序 = orderedFiles 序 = 上传序，id 自增；.find 在 id 升序数组上即取首份）
                const attachRows = await dbAllAsync(
                    `SELECT id, attachment_type, file_name, original_name FROM collab_attachments
                      WHERE collab_request_id = ? AND submission_version = ?
                        AND attachment_type IN ('result_data','result_script')
                        AND (status = 'active' OR status IS NULL)
                      ORDER BY id ASC`,
                    [id, newVer]
                );
                const resultDataAttach = attachRows.find(r => r.attachment_type === 'result_data') || null;
                const resultScriptAttach = attachRows.find(r => r.attachment_type === 'result_script') || null;
                const passedDataTotal = attachRows.filter(r => r.attachment_type === 'result_data').length;
                const passedScriptTotal = attachRows.filter(r => r.attachment_type === 'result_script').length;
                // codex Commit C 审 high-1/medium-3：passed 路径 activateNewVersion 已成功 = result_data+result_script 必到位（groupUploadedDeliveryFiles 强制 ≥1+≥1）
                //   查不到 = 系统异常（附件被 supersede / 极端时序）→ 不能伪装成 NO_RESULT_DATA 用户问题，落 compute_failed + log
                if (!resultDataAttach || !resultScriptAttach) {
                    logger.error(`[collab-submit] passed 路径附件查询缺失（系统异常，非用户问题）: req=${id} newVer=${newVer} found=${attachRows.length} types=${attachRows.map(a => a.attachment_type).join(',')}`);
                    insertCollabLog(id, 'QUALITY_RECORD', userId, userName,
                        `dualcheck_passed_attachment_missing: newVer=${newVer} found=${attachRows.length}`);
                    // qualityCheck 保留 compute_failed/failed 默认，不调 helper
                } else {
                    const qr = await collabSubmitHelpers.recordQualityForDeveloperSubmit({
                        // #68 D1：同 failed 路径——any-match 需要 allAsync 列出全部 active 模板
                        dbAsync: { runAsync: dbRunAsync, getAsync: dbGetAsync, allAsync: dbAllAsync },
                        requestId: id,
                        submitterId: userId,
                        submitterName: userName,
                        submissionSeq: newVer,
                        recordKind: 'passed',
                        sqlSmokeResult: activateResult.smokeTestResult,  // {columns, validatedAt, rowCount}
                        sqlAttachmentId: resultScriptAttach.id,
                        resultDataAttachment: resultDataAttach,
                        insertLog: insertCollabLog,
                        logger,
                        validationMode: activateResult.validationMode, // C2a：external_skip 时跳过列比对
                    });
                    if (qr) qualityCheck = qr;
                    // 透明度统一日志（H-3/RC2-M3）：passed 路径取首 id + 各类型总数（替换原 dualcheck_passed_attach）
                    logDualcheckChecked(resultDataAttach.id, resultScriptAttach.id,
                        passedDataTotal, passedScriptTotal, 'passed');
                }
            } catch (qe) {
                // 双重保险：helper 设计上永不抛（H-2），这里再兜一层确保主流程绝不因质量记录失败而返 500
                logger.warn(`[collab-submit] 双校验质量记录旁路异常（已隔离，不影响提交）: ${qe.message}`);
                insertCollabLog(id, 'QUALITY_RECORD', userId, userName, `dualcheck_passed_endpoint_fallback:${qe.message}`);
            }

            return res.json({
                message: '提交成功',
                new_version: newVer,
                attachment_dir: activateResult.attachmentDir,
                // C2a：不再硬编码 'passed'——external_skip 时 activateResult.validationStatus 是
                // 'external_skipped'，经 assertSqlValidationStatus 过一遍枚举校验后原样透传
                sql_validation_status: assertSqlValidationStatus(activateResult.validationStatus),
                smoke_test_validated_at: activateResult.smokeTestResult.validatedAt,
                smoke_test_row_count: activateResult.smokeTestResult.rowCount, // external 合成结果 rowCount:null，自动透传
                current_status: 'DONE',
                // 取数质量双校验结果（方案 §6.1 稳定 schema：sql/excel/check_status/persistence_status）
                //   前端 Commit D 据此弹双侧缺列提醒（不阻塞）+ persistence_status 用于排查
                quality_check: qualityCheck,
            });
        } catch (e) {
            // 顶层兜底（含 multer 后业务校验前抛错的小概率路径）
            // codex 十审 #5：e.message 仅写日志，不返前端
            cleanupPending();
            logger.error(`[collab-submit] 顶层异常: ${e.message}`, e);
            return res.status(500).json({ error: '提交失败，请联系管理员' });
        }
    }
);

// 4b. 验收失败旁路（admin，方案 §6.5.2 + D3 模块 6 取舍审 codex 14 全采纳）
//   - 状态守卫：SUBMITTED + sql_validation_status='failed'
//   - bypass_reason 必填，trim 后 10..500 字符
//   - 双层守卫：前置 SELECT 给"当前状态 X"友好错误 + 条件 UPDATE 看 changes 兜底并发
//   - 不写 sql_validated_at（保留 smoke test 真跑过的语义），bypass 走 done_at
//   - BYPASS 日志 best-effort（fire-and-forget），跟项目其他 collab 写入风格一致
// ==========================================================
// v3 二级转派指派 endpoint（2026-05-18，预期 v1.66.0）
// 方案 §4.1：负责人指派 / 改派开发
//   - 权限：协作单 contact_person 本人 或 admin（admin 兜底）
//   - 状态：PENDING_ASSIGN → PENDING（首次指派）；PENDING → PENDING（改派，保留状态）
//   - 校验：developer_id 有效 active user；developer_id != 0；developer_id != contact_person_id
//   - 副作用：UPDATE 字段 + 写改派前 developer_id 到 previous_developer_id（用于通知前任）
//   - 钉钉通知：本 endpoint 不主动触发，由 admin/对接人调 /notify endpoint 手动发送（与既有风格一致，错误隔离）
// ==========================================================
router.post('/api/collab/requests/:id/assign', authenticateToken, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    // codex 十六审 #5：JWT id 字符串/数字混用防误判，统一 Number
    const userId = Number(req.user.id);
    const userRole = req.user.role;
    const userName = req.user.display_name || req.user.username || `user#${userId}`;

    // === 前置：id 校验（沿用 bypass endpoint 风格）===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // === 前置：developer_id body 校验（codex 十六审 #5：用严格正则替换 parseInt，避免接受 '12abc' / '1.5'）===
    const rawDeveloperId = req.body && req.body.developer_id;
    if (rawDeveloperId === undefined || rawDeveloperId === null) {
        return res.status(400).json({ error: 'developer_id 必填', code: 'MISSING_DEVELOPER' });
    }
    if (!/^[1-9]\d*$/.test(String(rawDeveloperId))) {
        return res.status(400).json({ error: 'developer_id 必须是正整数', code: 'INVALID_DEVELOPER' });
    }
    const developerId = Number(rawDeveloperId);
    if (!Number.isSafeInteger(developerId)) {
        return res.status(400).json({ error: 'developer_id 超出安全整数范围', code: 'INVALID_DEVELOPER' });
    }

    try {
        // === 取协作单 + 双重状态守卫 ===
        const collab = await dbGetAsync(
            `SELECT id, status, contact_person_id, developer_id, oa_request_no, dev_estimated_at
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在' });
        }

        // 权限：仅 admin 或本单 contact_person 可指派（codex 十六审 #5：统一 Number 比较）
        const isAdmin = userRole === 'admin';
        const isContactPerson = Number(collab.contact_person_id) === userId;
        if (!isAdmin && !isContactPerson) {
            return res.status(403).json({
                error: '仅本单对接人或 admin 可指派开发',
                code: 'NOT_ASSIGNER'
            });
        }

        // 状态：仅 PENDING_ASSIGN / PENDING 可指派或改派
        if (collab.status !== 'PENDING_ASSIGN' && collab.status !== 'PENDING') {
            return res.status(409).json({
                error: `当前状态 ${collab.status} 不允许指派（仅 PENDING_ASSIGN / PENDING 可指派/改派）`,
                code: 'INVALID_STATE',
                current_status: collab.status
            });
        }

        // 不能指派给对接人自己（按拍板 #10 严格走流程）— Number 比较防类型漂移
        if (developerId === Number(collab.contact_person_id)) {
            return res.status(400).json({
                error: '不能将对接人本人指派为开发',
                code: 'SAME_AS_CONTACT'
            });
        }

        // 校验 developer 用户存在 + active + role 合法
        const dev = await dbGetAsync(
            'SELECT id, display_name, username, role, status FROM users WHERE id = ?',
            [developerId]
        );
        if (!dev) {
            return res.status(400).json({ error: '指派的开发人员不存在', code: 'DEVELOPER_NOT_FOUND' });
        }
        if (dev.status !== 'active') {
            return res.status(400).json({ error: `开发人员 ${dev.display_name} 已停用`, code: 'DEVELOPER_INACTIVE' });
        }
        if (!['user', 'publisher', 'admin'].includes(dev.role)) {
            return res.status(400).json({ error: '指派的开发人员角色无效', code: 'INVALID_ROLE' });
        }

        // 改派幂等：指派的人和当前相同时直接成功（避免误点重发）— Number 比较防类型漂移
        if (collab.status === 'PENDING' && Number(collab.developer_id) === developerId) {
            return res.json({
                message: '该协作单已指派给此开发，无需重复操作',
                current_status: 'PENDING',
                developer_id: developerId,
                no_change: true
            });
        }

        const developerName = dev.display_name || dev.username;
        const isReassign = collab.status === 'PENDING';
        const previousDeveloperId = isReassign ? collab.developer_id : null;

        // === 条件 UPDATE：兜底并发漂移（沿用 bypass endpoint 风格）===
        // 双 WHERE 条件：id + status 必须仍是发起时的状态
        // codex 十六审 #4 high：首次指派 / 改派时清空旧 developer 的通知跟踪字段
        //   - notified_at / notify_message_key / read_at 三件套清空，避免前任已读时间沾染新开发
        //   - 首次指派时这三字段本就应该是 NULL（PENDING_ASSIGN 阶段不会发开发钉钉），冗余清空也无害
        // 改派联动（方案 §4.1b）：换人时旧开发预估对新开发无效 → 清 dev_estimated_at + 重置 expected 通知态（等价 resetExpectedNotifyNotSent 字段清单）。
        //   首次指派（PENDING_ASSIGN→PENDING）这些字段本就 NULL/默认 not_sent，无条件清空幂等无害；联动留痕仅"换人且旧预估非空"时记（见下方）。
        //   codex 102 M-1：重复指派同人已被上方"status==='PENDING' && developer_id===developerId → no_change return"拦在本 UPDATE 之前，不会误清有效预估（故无条件清空只作用于首次指派[幂等]/换人[真清]两路）。
        const result = await dbRunAsync(
            `UPDATE collab_requests SET
                developer_id = ?,
                developer_name = ?,
                status = 'PENDING',
                assigned_at = datetime('now','localtime'),
                assigned_by = ?,
                previous_developer_id = ?,
                notified_at = NULL,
                notify_message_key = NULL,
                read_at = NULL,
                dev_estimated_at = NULL,
                expected_notify_status = 'not_sent',
                expected_notified_at = NULL,
                expected_notify_message_key = NULL,
                expected_read_at = NULL,
                expected_notify_error = NULL
              WHERE id = ?
                AND status = ?
                AND contact_person_id = ?`,
            [developerId, developerName, userId, previousDeveloperId, id, collab.status, collab.contact_person_id]
        );

        if (!result || result.changes === 0) {
            return res.status(409).json({
                error: '协作单状态已变化，请刷新后重试',
                code: 'STATE_CHANGED'
            });
        }

        // 审计日志：ASSIGNED / REASSIGNED
        const opType = isReassign ? 'REASSIGNED' : 'ASSIGNED';
        const logReason = isReassign
            ? `改派开发：${previousDeveloperId} → ${developerId}(${developerName})`
            : `指派开发：${developerId}(${developerName})`;
        insertCollabLog(id, opType, userId, userName, logReason);
        // 改派联动留痕（方案 §4.1b）：仅"换人且旧开发已回填预估"时记，体现旧预估被清；首次指派/旧值空不记
        if (isReassign && collab.dev_estimated_at) {
            insertCollabLog(id, 'dev_estimate_reply', userId, userName, `改派清预计完成：${collab.dev_estimated_at}→(空)`);
        }
        logger.info(`[collab-assign] 协作单 #${id} ${opType} by ${userName}: dev=${developerId}(${developerName})${isReassign ? `, prev=${previousDeveloperId}` : ''}`);

        return res.json({
            message: isReassign ? '改派成功' : '指派成功',
            current_status: 'PENDING',
            developer_id: developerId,
            developer_name: developerName,
            previous_developer_id: previousDeveloperId,
            is_reassign: isReassign
        });
    } catch (e) {
        logger.error(`[collab-assign] 协作单 #${id} 指派异常: ${e.message}`, e);
        return res.status(500).json({ error: '指派失败，请联系管理员', code: 'ASSIGN_FAILED' });
    }
});

// 开发回填预计完成时间（方案 §4.1，2026-06-22 v1.90.0）
//   仅开发本人 + PENDING；可改；同分钟（归一化相等）→ 不写入返 code='unchanged'；有效变更 → UPDATE + 无条件重置 expected 通知态 + 记 log。
//   不改状态机（纯字段 UPDATE + 乐观锁守卫，类比数据修正 reassign）。
router.post('/api/collab/requests/:id/reply-estimate', authenticateToken, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    if (!/^[1-9]\d*$/.test(idStr)) return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });

    const actorId = Number(req.user.id);
    const actorName = req.user.display_name || req.user.username || `user#${actorId}`;

    // 入参归一化 + 时间校验（纯输入，BEGIN 前）
    const normalized = normalizeCollabDatetime(req.body && req.body.dev_estimated_at);
    if (!normalized) return res.status(400).json({ error: '预计完成时间格式非法（需 YYYY-MM-DD HH:mm）', code: 'INVALID_ESTIMATE' });
    // 未来时间校验：允许早于当前不超过 ALLOW_PAST_MINUTES 分钟（防刚选当前分钟被判过去；后端为准、前端仅提示）
    const estMs = new Date(normalized.replace(' ', 'T')).getTime();
    if (!Number.isFinite(estMs)) return res.status(400).json({ error: '预计完成时间非法', code: 'INVALID_ESTIMATE' });
    if (estMs < Date.now() - ALLOW_PAST_MINUTES * 60 * 1000) {
        return res.status(400).json({ error: '预计完成时间不能早于当前时间', code: 'ESTIMATE_IN_PAST' });
    }

    try {
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            const row = await dbGetAsync(
                'SELECT id, status, developer_id, dev_estimated_at FROM collab_requests WHERE id = ?',
                [id]
            );
            if (!row) { await dbRunAsync('ROLLBACK'); return res.status(404).json({ error: '协作单不存在' }); }
            // 权限：仅开发本人（去 admin 兜底，方案 v1.1 H-1，乐观锁单一化）
            if (Number(row.developer_id) !== actorId) {
                await dbRunAsync('ROLLBACK');
                return res.status(403).json({ error: '仅被指派的开发本人可回填预计完成时间', code: 'NOT_DEVELOPER' });
            }
            // 状态：仅 PENDING
            if (row.status !== 'PENDING') {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({ error: `当前状态 ${row.status} 不可回填预计完成时间（仅 PENDING）`, code: 'INVALID_STATE', current_status: row.status });
            }
            // 变更判定（v1.2 M-2 / v1.3 L-1）：归一化新值 vs DB 旧值字符串比较
            const oldVal = row.dev_estimated_at || null;
            if (oldVal === normalized) {
                // 同分钟重复提交 → 不执行任何持久化写入（不 UPDATE/不重置/不 log，避免 updated_at 副作用），幂等返回
                await dbRunAsync('ROLLBACK');
                return res.json({ ok: true, id, dev_estimated_at: normalized, code: 'unchanged' });
            }
            // 有效变更：乐观锁 UPDATE（绑 status=PENDING + developer_id，闭合改派/并发竞态）
            const upd = await dbRunAsync(
                `UPDATE collab_requests SET dev_estimated_at = ? WHERE id = ? AND status = 'PENDING' AND developer_id = ?`,
                [normalized, id, actorId]
            );
            if (!upd || upd.changes !== 1) {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({ error: '协作单状态或负责人已变更，请刷新重试', code: 'CONCURRENT_UPDATE' });
            }
            // 无条件重置 expected 通知态（方案 H-1：覆盖 sent/failed/no_phone 全部已发态，消旧失败码/已读残留，防需求方收到过期预估）
            await resetExpectedNotifyNotSent(id);
            // 修改历史（codex 102 M-2：事务内 await 确保时序确定、写在 COMMIT 前；日志失败仅 warn 不回滚——辅助留痕不牺牲主回填）
            try {
                await dbRunAsync(
                    'INSERT INTO collab_operation_logs (collab_request_id, operation_type, operator_id, operator, reason) VALUES (?, ?, ?, ?, ?)',
                    [id, 'dev_estimate_reply', actorId, actorName, `预计完成：${oldVal || '(空)'}→${normalized}`]
                );
            } catch (logErr) {
                logger.warn(`[collab-reply-estimate] #${id} 操作日志写入失败（不影响回填）: ${logErr.message}`);
            }
            await dbRunAsync('COMMIT');
            return res.json({ ok: true, id, dev_estimated_at: normalized, code: 'updated' });
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            throw txErr;
        }
    } catch (err) {
        logger.error(`[collab-reply-estimate] #${id} 失败:`, err.message);
        return res.status(500).json({ error: '回填预计完成时间失败' });
    }
});

// 建单人通知需求方·预计完成时间（方案 §4.2，2026-06-22 v1.90.0）
//   顺序化流程（v1.3 M-1）：权限(建单人/admin，开发403) → dev_estimated_at 非空 → PENDING → already_sent 幂等
//   → requester_phone 空(先 setExpectedNotifyNoPhone 落库再 400) → 发送 → 成功 setExpectedNotifySent / 失败 setExpectedNotifyFailed。
//   不复用 sendCollabDingtalkRaw（业务方不在 users 表，走 requester_phone → resolveRequesterDingUserId 专链）。
//   read_at 清理由最终 sent/failed helper 统一落地（两态均置 NULL），故无需 force_resend 发送前的局部清。
router.post('/api/collab/requests/:id/notify-expected', authenticateToken, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    if (!/^[1-9]\d*$/.test(idStr)) return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });

    const actorId = Number(req.user.id);
    const actorName = req.user.display_name || req.user.username || `user#${actorId}`;
    const isAdmin = req.user.role === 'admin';
    const forceResend = !!(req.body && req.body.force_resend === true);

    try {
        const collab = await dbGetAsync(
            `SELECT id, status, created_by, developer_id, requester_name, requester_phone, description,
                    dev_estimated_at, expected_notify_status, expected_notify_message_key
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) return res.status(404).json({ error: '协作单不存在' });

        // 1. 权限：建单人(created_by) + admin；开发不能直发需求方（后端真闸门，不靠前端隐藏）
        if (!isAdmin && Number(collab.created_by) !== actorId) {
            return res.status(403).json({ error: '仅建单人或 admin 可通知需求方（开发不直发）', code: 'NOT_NOTIFIER' });
        }
        // 2. 前置·已回填：dev_estimated_at 非空
        if (!collab.dev_estimated_at) {
            return res.status(400).json({ error: '开发尚未回填预计完成时间，无法通知', code: 'ESTIMATE_REQUIRED' });
        }
        // 3. 前置·状态：仅 PENDING（EXPORTING 与导出人回填一起后续）
        if (collab.status !== 'PENDING') {
            return res.status(409).json({ error: `当前状态 ${collab.status} 不可通知预计完成（仅 PENDING）`, code: 'INVALID_STATE', current_status: collab.status });
        }
        // 4. 幂等（v1.2 L-2）：已 sent + message_key + 未传 force_resend → already_sent（不重复发、不改字段）
        if (!forceResend && collab.expected_notify_status === 'sent' && collab.expected_notify_message_key) {
            return res.json({ success: true, already_sent: true, status: 'sent', message: '已通知过需求方，未重复发送（如需重发传 force_resend）' });
        }
        // 5. requester_phone 检查（v1.3 M-1：空也要先落库 no_phone 再返 400，不可直接 return）
        //   RC-L1（codex 103）+ 末次审 M-1（codex 104）复核：no_phone 不绑 H-1 guard，理由三层——
        //   ① 无竞态窗口：此处在外部 IO（钉钉发送）窗口【之前】，从读 collab（上方 await dbGetAsync）到此处落库
        //      之间【无任何 await】（全是同步校验），Node 单线程下不会被其它请求回调插队，读到的值=写时的值；
        //   ② 守卫语义不匹配：H-1 guard 比的是 dev_estimated_at，而 no_phone 取决于 requester_phone、与预估无关，
        //      给 no_phone 套预估守卫既是死分支（永不触发）又语义错位；
        //   ③ 即便构造"reset 先于读、no_phone 后于读"的顺序，写 no_phone 也是"本次通知尝试发现无手机号"的
        //      正确【新结果】（no_phone 可重算，下次通知重新评估），不是旧发送结果的 stale 覆盖。
        //   该取舍由 verify-collab-expected-notify.js 的 no_phone 用例覆盖，不只依赖本注释（codex 104 M-1 fallback）。
        if (!String(collab.requester_phone || '').trim()) {
            await setExpectedNotifyNoPhone(id);
            return res.status(400).json({ success: false, error: '需求方未填手机号，无法通知', code: 'REQUESTER_PHONE_EMPTY', status: 'no_phone' });
        }

        // RC-M1（codex 103）：failed 落库同样绑 H-1 guard，changes=0 表示发送窗口内单据已变（预估改/改派 reset）、failed 没写进 DB（仍 not_sent）。
        //   此时若仍回 status:'failed' 会与 DB 不一致 → 统一返 409 CONCURRENT_UPDATE_DURING_NOTIFY 与 sent 路径对齐。
        //   返 true=failed 已落库，调用方继续返各自 failed 响应；返 false=本 helper 已代发 409，调用方直接 return。
        //   失败日志口径（codex 104 L-2 复核·不采纳统一日志）：send_exception/send_failed 是"本单特定的发送失败"，
        //     额外写一条 insertCollabLog 便于按单排障；token_failed/requester_invalid/lookup_failed 属系统级/反查级
        //     （钉钉配置/网络/手机号无效·非本单问题、重试与本单无关）故不写单据日志。所有失败原因均已落 expected_notify_error，排障不缺信息。
        const failedPersistedOr409 = async (reason) => {
            const ok = await setExpectedNotifyFailed(id, reason, collab.dev_estimated_at);
            if (!ok) {
                insertCollabLog(id, 'notify_expected', actorId, actorName, JSON.stringify({ ok: false, but: 'concurrent_changed_failed_not_persisted', reason, sent_guard: collab.dev_estimated_at }));
                res.status(409).json({ success: false, error: '通知处理期间单据已变化（预估被修改/改派），状态未记录，请刷新后按新预估重试', code: 'CONCURRENT_UPDATE_DURING_NOTIFY' });
            }
            return ok;
        };

        // 6. 发送：取凭证 + token
        const [appKey, appSecret, robotCode] = await Promise.all(
            ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig)
        );
        if (!appKey || !appSecret || !robotCode) {
            // 系统级（配置未填）不落单据 failed：返 500 提示联系管理员（重试无用，非本单问题）
            return res.status(500).json({ success: false, error: '钉钉配置未填写，请联系管理员', code: 'DINGTALK_NOT_CONFIGURED' });
        }
        let token;
        try {
            token = await dingtalkNotify.getAccessToken(appKey, appSecret);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            if (!await failedPersistedOr409(cls.reason || 'token_failed')) return;
            return res.status(502).json({ success: false, error: '钉钉令牌获取失败，请稍后重试', code: 'DINGTALK_TOKEN_FAILED', reason: cls.reason, status: 'failed' });
        }
        // 反查业务方 userid（业务方不在 users 表，走 requester_phone 专链；HTTP 分层对齐 done 通知 codex 78）
        const resolved = await dingtalkNotify.resolveRequesterDingUserId(token, collab.requester_phone);
        if (!resolved.ok) {
            if (resolved.reason === 'requester_invalid') {
                if (!await failedPersistedOr409('requester_invalid')) return;
                return res.status(400).json({ success: false, error: '需求方手机号查不到企业钉钉号（非企业成员/未绑定/离职），请线下转达', code: 'REQUESTER_INVALID', status: 'failed' });
            }
            if (!await failedPersistedOr409(resolved.reason || 'lookup_failed')) return;
            return res.status(502).json({ success: false, error: '需求方钉钉号查询失败，请稍后重试', code: 'REQUESTER_LOOKUP_FAILED', reason: resolved.reason, status: 'failed' });
        }

        // 拼 markdown（所有动态字段 escapeMarkdown 防注入；需求描述截断防刷屏）
        const esc = dingtalkNotify.escapeMarkdown;
        const title = '📋 数据协作·预计完成时间';
        const descShort = String(collab.description || '-').slice(0, 200);
        const md = [
            `${esc(collab.requester_name || '业务方')}，您提交的**数据协作需求**，开发已回复预计完成时间：`, '',
            `- 需求：${esc(descShort)}`,
            `- 预计完成：${esc(String(collab.dev_estimated_at || ''))}`
        ].join('\n');

        // 成功判断：errcode OK 且 invalidStaffIdList 空（对齐 done 通知 codex 55 L-1）；processQueryKey 非空由调用处的 if 另行校验（codex 102 L-2）
        const dingtalkSendOk = (resp) =>
            resp && typeof resp === 'object'
            && (!resp.errcode || resp.errcode === 0)
            && (!Array.isArray(resp.invalidStaffIdList) || resp.invalidStaffIdList.length === 0);

        let mdResp;
        try {
            mdResp = await dingtalkNotify.sendMarkdownToUser(token, robotCode, [resolved.userid], title, md);
        } catch (e) {
            const cls = dingtalkNotify.classifyError(e.dingtalkResp || e);
            if (!await failedPersistedOr409((cls && cls.reason) || 'send_exception')) return;
            insertCollabLog(id, 'notify_expected', actorId, actorName, JSON.stringify({ ok: false, reason: 'send_exception', requester_userid: resolved.userid, force_resend: forceResend }));
            return res.status(502).json({ success: false, error: '通知发送失败，请重试或线下联系需求方', code: 'NOTIFY_SEND_FAILED', status: 'failed' });
        }
        if (!dingtalkSendOk(mdResp) || !mdResp.processQueryKey) {
            const cls = dingtalkNotify.classifyError(mdResp);
            if (!await failedPersistedOr409((cls && cls.reason) || 'send_failed')) return;
            insertCollabLog(id, 'notify_expected', actorId, actorName, JSON.stringify({ ok: false, reason: 'send_failed', errcode: mdResp && mdResp.errcode, requester_userid: resolved.userid, force_resend: forceResend }));
            return res.status(502).json({ success: false, error: '通知未送达，请重试或线下联系需求方', code: 'NOTIFY_SEND_FAILED', status: 'failed' });
        }

        // 7. 成功落库（发送成功专用清单 + H-1 并发守卫绑发送快照）：发送窗口内若预估被改/改派 reset，guard changes=0 → 不落 sent，返 409
        //   （钉钉消息已发出无法撤回；DB 保持 reset 后的 not_sent，建单人按新预估重发，需求方至多多收一条——属外部 IO 不可回滚的固有取舍）
        const sentOk = await setExpectedNotifySent(id, mdResp.processQueryKey, collab.dev_estimated_at);
        if (!sentOk) {
            insertCollabLog(id, 'notify_expected', actorId, actorName, JSON.stringify({ ok: true, but: 'concurrent_changed_not_persisted', requester_userid: resolved.userid, message_key: mdResp.processQueryKey, sent_guard: collab.dev_estimated_at }));
            return res.status(409).json({ success: false, error: '通知已发出，但单据在发送期间已变化（预估被修改/改派），通知状态未记录，请刷新后按新预估重发', code: 'CONCURRENT_UPDATE_DURING_NOTIFY' });
        }
        insertCollabLog(id, 'notify_expected', actorId, actorName, JSON.stringify({
            ok: true, requester_userid: resolved.userid, requester_name: collab.requester_name || null,
            message_key: mdResp.processQueryKey, force_resend: forceResend, dev_estimated_at: collab.dev_estimated_at,
            previous_expected_message_key: collab.expected_notify_message_key || null
        }));
        return res.json({ success: true, status: 'sent', message_key: mdResp.processQueryKey });
    } catch (e) {
        logger.error(`[collab-notify-expected] #${id} 异常: ${e.message}`, e);
        return res.status(500).json({ success: false, error: '通知需求方失败', code: 'NOTIFY_EXPECTED_FAILED' });
    }
});

// v1.71.0 三级转发：exporter 相关状态转移全局串行化锁
//
// 历史：Commit C codex 36 审 H-1 修复（原名 forwardToExporterMutex 仅保护 forward）
// 改名：Commit D codex 37 取舍审 H-1 → collabExporterTransitionMutex
//   - 改名理由：实际保护范围扩展到 forward + return + submit-export（Commit E）三类 exporter 状态转移
//   - 旧名 forwardToExporterMutex 会让 Commit E 维护者误以为 submit-export 不需要复用该锁
//   - 改名清晰边界：所有"涉及 exporter_user_id / EXPORTING 状态机"的转移都走此锁
//
// 问题背景：sqlite3 默认 parallel mode（未用 db.serialize 包裹）下，BEGIN IMMEDIATE/UPDATE/INSERT/COMMIT
// 在并发场景可能交错，导致状态机不一致（Commit C e2e T18 已复现 forward 场景）。
//
// 设计：
//   - 单全局锁（不分 collab_id），简化设计；保护"同一状态机并发"而非"同类请求并发"
//   - 内网 ~10 人 + exporter 状态转移是低频操作 + 锁内主流程 < 100ms，串行化开销可忽略
//   - 5s 超时（与 smoke test 锁一致）
//
// 不变量：
//   - locked === true ⇒ 当前确实有一个 exporter 状态转移在跑
//   - waiters 中所有元素 acquired === false（已 acquired 的就已经 shift 出来了）
//
// ⚠️ cluster 兼容性：仅 PM2 单实例下有效，多实例需改为 DB 级锁
const collabExporterTransitionMutex = (() => {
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
                const e = new Error('COLLAB_EXPORTER_MUTEX_WAIT_TIMEOUT');
                e.code = 'COLLAB_EXPORTER_MUTEX_WAIT_TIMEOUT';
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
                    console.warn('[collab-exporter-mutex] invariant violated: waiter.acquired=true while still in queue');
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

// v1.71.0 三级转发：开发把任务转给数据导出人（方案 §3）
//
// 入参（body）：
//   - exporter_id: number（必填，目标数据导出人 user.id）
//   - contact_user_ids: number[]（必填 ≥1，沟通对象 user.id 数组，v0.1 决策 C-1 留痕）
//
// 原子事务：UPDATE collab_requests（PENDING→EXPORTING + exporter_* + forwarded_at）
//           + INSERT operation_logs FORWARD_TO_EXPORTER reason=JSON
//           ⚠️ 整个主流程包在 collabExporterTransitionMutex 内（codex 36 审 H-1 修复，37 审 H-1 改名）
//
// 钉钉副作用（commit 后执行，失败仅记日志不回滚 DB）：
//   - 加 exporter 进群（群必须已存在；不自动建群，由用户提前点"拉起钉钉沟通群"）
//   - 个人推送给 exporter（含附件数 + 协作单详情链接）
//
// 业务约束：群必须先建（CHAT_NOT_EXISTS 拒绝转发，引导用户先调 create-chat endpoint）
//           平台对业务方不可见，业务方角色不在权限矩阵内
router.post('/api/collab/requests/:id/forward-to-exporter', authenticateToken, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;
    const userRole = req.user.role;

    // === 前置：id 校验（沿用 assign / bypass 风格）===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
    }

    // === 前置：exporter_id body 校验（严格正则）===
    const rawExporterId = req.body && req.body.exporter_id;
    if (rawExporterId === undefined || rawExporterId === null) {
        return res.status(400).json({ error: 'exporter_id 必填', code: 'MISSING_EXPORTER_ID' });
    }
    if (!/^[1-9]\d*$/.test(String(rawExporterId))) {
        return res.status(400).json({ error: 'exporter_id 必须是正整数', code: 'INVALID_EXPORTER_ID' });
    }
    const exporterId = Number(rawExporterId);
    if (!Number.isSafeInteger(exporterId)) {
        return res.status(400).json({ error: 'exporter_id 超出安全整数范围', code: 'INVALID_EXPORTER_ID' });
    }

    // === 前置：contact_user_ids body 校验 ===
    const rawContactIds = req.body && req.body.contact_user_ids;
    if (!Array.isArray(rawContactIds) || rawContactIds.length === 0) {
        return res.status(400).json({ error: 'contact_user_ids 必填且至少 1 人', code: 'INVALID_CONTACT_USER_IDS' });
    }
    if (!rawContactIds.every(uid => /^[1-9]\d*$/.test(String(uid)) && Number.isSafeInteger(Number(uid)))) {
        return res.status(400).json({ error: 'contact_user_ids 元素必须是正整数', code: 'INVALID_CONTACT_USER_IDS_ELEM' });
    }
    const contactUserIds = rawContactIds.map(Number);

    // codex 36 审 H-1：先 acquire exporter 状态转移 mutex 串行化主流程
    // 业务影响：同一时刻全局只有 1 个 exporter 状态转移在跑（含 return / submit-export），串行化开销 < 100ms
    let release;
    try {
        release = await collabExporterTransitionMutex.acquire(5000);
    } catch (mutexErr) {
        logger.warn(`[forward-to-exporter] 协作单 #${id} 等待 collabExporterTransitionMutex 超时: ${mutexErr.message}`);
        return res.status(503).json({
            error: '系统繁忙，请稍后重试',
            code: 'COLLAB_EXPORTER_MUTEX_BUSY'
        });
    }

    try {
        // === 取协作单（含 dingtalk_chat_id 判断群是否存在）===
        const collab = await dbGetAsync(
            `SELECT id, status, archived_at, archived_final_at, oa_request_no,
                    description, requester_name, contact_person_id, developer_id,
                    dingtalk_chat_id, dingtalk_open_conversation_id
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });
        }

        // === 软删除 / 归档守卫（按既有惯例）===
        if (collabSubmitHelpers.isSoftArchived(collab)) {
            return res.status(409).json({ error: '协作单已作废，不可转发', code: 'PARENT_SOFT_ARCHIVED' });
        }
        if (collabSubmitHelpers.isFinalArchived(collab)) {
            return res.status(409).json({ error: '协作单已归档锁定，不可转发', code: 'PARENT_ARCHIVED_LOCKED' });
        }

        // === 状态守卫：仅 PENDING 可转发（不允许 PENDING_ASSIGN/SUBMITTED/DONE 等）===
        if (collab.status !== 'PENDING') {
            return res.status(409).json({
                error: `仅 PENDING 状态可转发给数据导出人，当前状态：${collab.status}`,
                code: 'INVALID_STATE_FOR_FORWARD',
                current_status: collab.status
            });
        }

        // === 权限守卫：仅 admin / 本单 developer / 本单 contact_person 可转发 ===
        // 平台对业务方不可见，业务方角色不在权限矩阵内
        const isAdmin = userRole === 'admin';
        const isCurrentDeveloper = Number(collab.developer_id) > 0 && Number(collab.developer_id) === userId;
        const isContactPerson = Number(collab.contact_person_id) > 0 && Number(collab.contact_person_id) === userId;
        if (!isAdmin && !isCurrentDeveloper && !isContactPerson) {
            return res.status(403).json({
                error: '仅 admin / 当前开发 / 对接人可转发给数据导出人',
                code: 'NOT_FORWARDER'
            });
        }

        // === 业务约束：群必须先建（不自动建群，引导用户先调 create-chat 后重试）===
        if (!collab.dingtalk_chat_id || !collab.dingtalk_open_conversation_id) {
            return res.status(409).json({
                error: '请先点击"拉起钉钉沟通群"建立群聊后再转发',
                code: 'CHAT_NOT_EXISTS',
                suggestion: '在详情页点【拉起钉钉沟通群】按钮，建群成功后重试本操作'
            });
        }

        // === 同人空转校验：不能转给当前 developer 自己 ===
        if (Number(collab.developer_id) === exporterId) {
            return res.status(400).json({
                error: '不能转发给自己（您是本单开发）',
                code: 'CANNOT_FORWARD_TO_SELF'
            });
        }

        // === 校验 exporter 用户 active + 绑定钉钉 ===
        const exporterUser = await dbGetAsync(
            `SELECT id, display_name, username, phone, dingtalk_user_id, status
               FROM users WHERE id = ?`,
            [exporterId]
        );
        if (!exporterUser) {
            return res.status(400).json({ error: '数据导出人不存在', code: 'EXPORTER_NOT_FOUND' });
        }
        if (exporterUser.status !== 'active') {
            return res.status(400).json({ error: `数据导出人 ${exporterUser.display_name} 已停用`, code: 'EXPORTER_INACTIVE' });
        }
        // v1.74.3：纯只读领导账号不可被转发为数据导出人（前端已过滤+后端兜底；领导拦截优先于钉钉绑定校验，错因更清晰）
        if (isReadonlyLeaderId(exporterUser.id)) {
            return res.status(400).json({ error: '该账号为纯只读领导账号，不可转发为数据导出人', code: 'EXPORTER_IS_READONLY_LEADER' });
        }
        if (!exporterUser.dingtalk_user_id && !exporterUser.phone) {
            return res.status(400).json({
                error: '数据导出人未绑定钉钉/手机号，无法发起加群与通知',
                code: 'EXPORTER_NO_DINGTALK',
                target_user_id: exporterUser.id
            });
        }

        // === 校验 contact 用户全部 active（去重防参数注水）===
        const uniqContactIds = [...new Set(contactUserIds)];
        const contactRows = await dbAllAsync(
            `SELECT id, display_name, status FROM users
              WHERE id IN (${uniqContactIds.map(() => '?').join(',')})`,
            uniqContactIds
        );
        if (contactRows.length !== uniqContactIds.length) {
            const foundIds = new Set(contactRows.map(r => r.id));
            const missing = uniqContactIds.filter(uid => !foundIds.has(uid));
            return res.status(400).json({
                error: `沟通对象用户不存在：user.id=${missing.join(',')}`,
                code: 'CONTACT_USERS_NOT_FOUND',
                missing_ids: missing
            });
        }
        const inactive = contactRows.filter(r => r.status !== 'active');
        if (inactive.length > 0) {
            return res.status(400).json({
                error: `沟通对象用户已停用：${inactive.map(r => r.display_name).join(',')}`,
                code: 'CONTACT_USERS_INACTIVE'
            });
        }

        // === 查附件数（仅记日志用，前端弹框已展示）===
        const attachmentCountRow = await dbGetAsync(
            `SELECT COUNT(*) AS cnt FROM collab_attachments
              WHERE collab_request_id = ? AND status = 'active'`,
            [id]
        );
        const attachmentCount = attachmentCountRow.cnt;

        // === 阶段 1：DB 原子事务（UPDATE + INSERT log）===
        // 方案 §3.2：BEGIN IMMEDIATE 包 UPDATE collab_requests + INSERT log，commit 后再钉钉
        let updateResult;
        try {
            await dbRunAsync('BEGIN IMMEDIATE TRANSACTION');

            // UPDATE 双 WHERE 守卫：status=PENDING + archived_at IS NULL + archived_final_at IS NULL
            // 防 SELECT 与 UPDATE 之间被并发改状态 / 被 admin 作废产生半复活状态（codex 31 审 #2 critical）
            updateResult = await dbRunAsync(
                `UPDATE collab_requests
                    SET status = 'EXPORTING',
                        exporter_user_id = ?,
                        exporter_name = ?,
                        exporter_assigned_at = datetime('now', 'localtime'),
                        forwarded_to_exporter_at = datetime('now', 'localtime')
                  WHERE id = ?
                    AND status = 'PENDING'
                    AND archived_at IS NULL
                    AND archived_final_at IS NULL`,
                [exporterId, exporterUser.display_name, id]
            );

            if (!updateResult || updateResult.changes === 0) {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({
                    error: '协作单状态已变更，请刷新重试',
                    code: 'CONCURRENT_STATE_CHANGE'
                });
            }

            // INSERT operation_logs（reason 字段存 JSON 字符串，沿用 v1.70.4 ADMIN_FIX 模式）
            await dbRunAsync(
                `INSERT INTO collab_operation_logs (collab_request_id, operation_type, operator_id, operator, reason)
                 VALUES (?, 'FORWARD_TO_EXPORTER', ?, ?, ?)`,
                [id, userId, userName, JSON.stringify({
                    exporter_id: exporterId,
                    exporter_name: exporterUser.display_name,
                    contact_user_ids: uniqContactIds,
                    attachment_count: attachmentCount
                })]
            );

            await dbRunAsync('COMMIT');
        } catch (e) {
            try { await dbRunAsync('ROLLBACK'); } catch { /* ignore rollback err */ }
            logger.error(`[forward-to-exporter] 协作单 #${id} DB 事务失败: ${e.message}`, e);
            return res.status(500).json({ error: '转发失败，请重试', code: 'DB_TRANSACTION_FAILED' });
        }

        logger.info(`[forward-to-exporter] 协作单 #${id} PENDING → EXPORTING by ${userName} exporter=${exporterId}(${exporterUser.display_name}) attachments=${attachmentCount}`);

        // === 阶段 2：钉钉副作用（commit 后执行，失败仅记日志不回滚 DB）===
        // 2.1 加 exporter 进群（群已确认存在，前置校验通过）
        let addUserOutcome = { kind: 'skipped', detail: '' };
        try {
            const [appKey, appSecret] = await Promise.all(
                ['dingtalk_app_key', 'dingtalk_app_secret'].map(readSystemConfig)
            );
            if (!appKey || !appSecret) {
                addUserOutcome = { kind: 'skipped', detail: '钉钉配置未填写' };
                insertCollabLog(id, 'FORWARD_ADD_USER_SKIP', userId, userName, '钉钉配置未填写');
            } else {
                const token = await dingtalkNotify.getAccessToken(appKey, appSecret);

                // 如果 exporter 没有 dingtalk_user_id 但有 phone，先反查（按 sendCollabDingtalkRaw 模式）
                let exporterDingUid = exporterUser.dingtalk_user_id;
                if (!exporterDingUid && exporterUser.phone) {
                    try {
                        exporterDingUid = await dingtalkNotify.getUserIdByMobile(token, exporterUser.phone);
                        // 回写缓存（仅在空时回写，对齐 create-chat M3 codex 修订）
                        await dbRunAsync(
                            `UPDATE users SET dingtalk_user_id = ?
                              WHERE id = ? AND (dingtalk_user_id IS NULL OR dingtalk_user_id = '')`,
                            [exporterDingUid, exporterUser.id]
                        );
                    } catch (lookupErr) {
                        const lookupCls = dingtalkNotify.classifyError(lookupErr);
                        addUserOutcome = { kind: 'lookup_fail', detail: `getUserIdByMobile:${lookupCls.reason}` };
                        insertCollabLog(id, 'FORWARD_ADD_USER_FAIL', userId, userName,
                            `getUserIdByMobile errcode=${lookupCls.errcode} reason=${lookupCls.reason}`);
                    }
                }

                if (exporterDingUid && addUserOutcome.kind !== 'lookup_fail') {
                    const normalized = String(exporterDingUid).trim();
                    const addResult = await dingtalkNotify.addUserToChat(token, collab.dingtalk_chat_id, [normalized]);
                    const cls = dingtalkNotify.classifyAddUserErrcode(addResult.errcode, addResult.errorUserIds);
                    addUserOutcome = { kind: cls.kind, detail: `errcode=${addResult.errcode} action=${cls.action}` };
                    if (cls.kind === 'soft_success') {
                        insertCollabLog(id, 'FORWARD_ADD_USER_OK', userId, userName, addUserOutcome.detail);
                    } else {
                        insertCollabLog(id, 'FORWARD_ADD_USER_FAIL', userId, userName, addUserOutcome.detail);
                    }
                }
            }
        } catch (e) {
            logger.warn(`[forward-to-exporter] 协作单 #${id} 钉钉加群异常（不阻塞主流程）: ${e.message}`);
            insertCollabLog(id, 'FORWARD_ADD_USER_EXCEPTION', userId, userName, e.message);
            addUserOutcome = { kind: 'exception', detail: e.message };
        }

        // 2.2 钉钉个人推送给 exporter（失败仅记日志）
        let notifyOutcome = { ok: false, detail: '' };
        try {
            // codex 36 审 M-3：platform_base_url 配置注入硬化（避免误填 ) / 空格 / 换行破坏 Markdown 链接）
            // 用 new URL(...) 构造 + 失败降级 fallback；提取 hostname 验证非空（防 javascript:/data: 等协议）
            const FALLBACK_BASE = 'http://192.168.1.100:3000';
            const platformUrlRaw = (await readSystemConfig('platform_base_url')) || FALLBACK_BASE;
            let detailUrl;
            try {
                const url = new URL(`/Data_Collab.html?id=${id}`, platformUrlRaw);
                if (!url.hostname || !['http:', 'https:'].includes(url.protocol)) {
                    throw new Error(`platform_base_url 协议/host 非法: ${url.protocol}//${url.hostname}`);
                }
                detailUrl = url.toString();
            } catch (urlErr) {
                logger.warn(`[forward-to-exporter] platform_base_url 配置非法 (${platformUrlRaw})，降级用 fallback: ${urlErr.message}`);
                detailUrl = new URL(`/Data_Collab.html?id=${id}`, FALLBACK_BASE).toString();
            }

            // codex 31 审 #7 high：所有 ${} 动态字段必须 escapeMarkdown 包裹防注入
            const escape = dingtalkNotify.escapeMarkdown;
            const safeOaNo = escape(collab.oa_request_no || `id${id}`);
            const safeRequesterName = escape(collab.requester_name || '-');
            const safeMatterDesc = escape(collab.description || '（未填写）');
            const safeForwarderName = escape(userName || '-');
            const forwarderRoleLabel = isAdmin ? 'admin' : (isCurrentDeveloper ? '开发' : '对接人');

            const title = `[OA-${safeOaNo}] 协作单转发给您（数据导出人）`;
            const markdown = [
                `### 数据协作单 OA-${safeOaNo}`,
                ``,
                `**业务方**：${safeRequesterName}`,
                `**事项概述**：${safeMatterDesc}`,
                `**转发人**：${safeForwarderName}（${forwarderRoleLabel}）`,
                attachmentCount > 0
                    ? `**附件数**：${attachmentCount} 个，[点击下载查看](${detailUrl})`
                    : `**附件数**：0`,
                ``,
                `请在群内与转发人协商执行细节。如确认不归您做，可在详情页点【退回开发】。`,
                ``,
                `[查看协作单详情](${detailUrl})`
            ].join('\n');

            const sendRes = await sendCollabDingtalkRaw(id, {
                id: exporterUser.id,
                display_name: exporterUser.display_name,
                phone: exporterUser.phone,
                dingtalk_user_id: exporterUser.dingtalk_user_id
            }, title, markdown, { id: userId, name: userName });

            notifyOutcome = { ok: sendRes.ok, detail: sendRes.ok ? '' : JSON.stringify(sendRes.body || {}) };
            if (sendRes.ok) {
                insertCollabLog(id, 'FORWARD_NOTIFY_OK', userId, userName, null);
            } else {
                insertCollabLog(id, 'FORWARD_NOTIFY_FAIL', userId, userName, notifyOutcome.detail);
            }
        } catch (e) {
            logger.warn(`[forward-to-exporter] 协作单 #${id} 钉钉个人推送异常（不阻塞主流程）: ${e.message}`);
            insertCollabLog(id, 'FORWARD_NOTIFY_EXCEPTION', userId, userName, e.message);
            notifyOutcome = { ok: false, detail: e.message };
        }

        return res.json({
            success: true,
            current_status: 'EXPORTING',
            exporter_id: exporterId,
            exporter_name: exporterUser.display_name,
            chat_id: collab.dingtalk_chat_id,
            attachment_count: attachmentCount,
            add_user_outcome: addUserOutcome,
            notify_outcome: notifyOutcome
        });
    } catch (e) {
        logger.error(`[forward-to-exporter] 协作单 #${id} 转发异常: ${e.message}`, e);
        return res.status(500).json({ error: '转发失败，请联系管理员', code: 'FORWARD_FAILED' });
    } finally {
        // codex 36 审 H-1：无论成功/失败/异常都必须 release mutex（防永久 leak）
        if (release) release();
    }
});

// ============================================================
// v1.72.3 admin 直派模式 endpoint 集（2026-05-28）
//   方案：admin直派模式_方案_20260528_v1.0.md §4.2-4.3
//   1. POST /:id/admin-direct-reassign — admin 改派直派接收人（换人）
//   2. POST /:id/admin-direct-fallback — admin 切回流转模式（EXPORTING → PENDING_ASSIGN）
//   3. GET  /:id/reassign-history     — 查询改派历史（详情页展示用）
//
// 共同约束：
//   - 仅 admin 可调（requireAdmin 中间件）
//   - 仅 assign_mode='admin_direct' 可调（normal 模式协作单不可调）
//   - 仅 status='EXPORTING' 可调（其他状态拒绝）
//   - acquire collabExporterTransitionMutex 与 forward/return/submit-export 串行化（v1.72.3 mutex 范围扩展）
//   - 钉钉静默：endpoint 本身不发钉钉，admin 后续自主点详情页通知按钮
// ============================================================
const FALLBACK_REASON_MAX_LEN = 500;

// v1.72.3 改派 endpoint
router.post('/api/collab/requests/:id/admin-direct-reassign', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;

    // === 前置：id 校验（沿用 forward-to-exporter 风格）===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // === 前置：new_exporter_user_id 校验 ===
    const rawNewExporterId = req.body && req.body.new_exporter_user_id;
    if (rawNewExporterId === undefined || rawNewExporterId === null) {
        return res.status(400).json({ error: 'new_exporter_user_id 必填', code: 'MISSING_NEW_EXPORTER_ID' });
    }
    if (!/^[1-9]\d*$/.test(String(rawNewExporterId))) {
        return res.status(400).json({ error: 'new_exporter_user_id 必须是正整数', code: 'INVALID_NEW_EXPORTER_ID' });
    }
    const newExporterId = Number(rawNewExporterId);
    if (!Number.isSafeInteger(newExporterId)) {
        return res.status(400).json({ error: 'new_exporter_user_id 超出安全整数范围', code: 'INVALID_NEW_EXPORTER_ID' });
    }

    // === mutex acquire（5s 超时返 503）===
    let release;
    try {
        release = await collabExporterTransitionMutex.acquire(5000);
    } catch (mutexErr) {
        logger.warn(`[admin-direct-reassign] 协作单 #${id} 等待 mutex 超时: ${mutexErr.message}`);
        return res.status(503).json({
            error: '系统繁忙，请稍后重试',
            code: 'COLLAB_EXPORTER_MUTEX_BUSY'
        });
    }

    try {
        // === 取协作单 ===
        const collab = await dbGetAsync(
            `SELECT id, status, assign_mode, exporter_user_id, exporter_name,
                    archived_at, archived_final_at, oa_request_no
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });
        }

        // === 守卫：assign_mode = admin_direct ===
        if (collab.assign_mode !== 'admin_direct') {
            return res.status(409).json({
                error: '仅 admin 直派模式协作单可改派',
                code: 'NOT_ADMIN_DIRECT_MODE',
                current_assign_mode: collab.assign_mode
            });
        }

        // === 守卫：软删 / 归档 ===
        if (collab.archived_at) {
            return res.status(409).json({
                error: '协作单已作废，不可改派',
                code: 'PARENT_SOFT_ARCHIVED'
            });
        }
        if (collab.archived_final_at) {
            return res.status(409).json({
                error: '协作单已归档锁定，不可改派',
                code: 'PARENT_ARCHIVED_LOCKED'
            });
        }

        // === 守卫：status = EXPORTING ===
        if (collab.status !== 'EXPORTING') {
            return res.status(409).json({
                error: `仅 EXPORTING 状态可改派，当前状态：${collab.status}`,
                code: 'INVALID_STATE_FOR_REASSIGN',
                current_status: collab.status
            });
        }

        // === 校验新接收人存在 + active ===
        const newExporter = await dbGetAsync(
            'SELECT id, display_name, username, role, status FROM users WHERE id = ?',
            [newExporterId]
        );
        if (!newExporter) {
            return res.status(400).json({
                error: '新接收人不存在',
                code: 'NEW_EXPORTER_NOT_FOUND'
            });
        }
        if (newExporter.status !== 'active') {
            return res.status(400).json({
                error: `新接收人 ${newExporter.display_name || newExporter.username} 已停用`,
                code: 'NEW_EXPORTER_INACTIVE'
            });
        }
        // v1.72.5：admin 直派改派支持 viewer 角色（与创建时白名单对齐）
        if (!['user', 'publisher', 'admin', 'viewer'].includes(newExporter.role)) {
            return res.status(400).json({
                error: '新接收人角色无效（仅 user/publisher/admin/viewer）',
                code: 'NEW_EXPORTER_INVALID_ROLE'
            });
        }
        // v1.74.3：纯只读领导账号不可被改派为数据导出人（前端已过滤+后端兜底，与 admin-direct-create 对称）
        if (isReadonlyLeaderId(newExporter.id)) {
            return res.status(400).json({
                error: '该账号为纯只读领导账号，不可改派为数据导出人',
                code: 'NEW_EXPORTER_IS_READONLY_LEADER'
            });
        }

        const originalExporterName = collab.exporter_name;
        const newExporterName = newExporter.display_name || newExporter.username;

        // === 事务：UPDATE + 操作日志（沿用 v1.71.0 显式 BEGIN IMMEDIATE 模式）===
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            const result = await dbRunAsync(
                `UPDATE collab_requests
                    SET exporter_user_id = ?,
                        exporter_name = ?,
                        exporter_assigned_at = datetime('now','localtime')
                  WHERE id = ?
                    AND status = 'EXPORTING'
                    AND assign_mode = 'admin_direct'
                    AND archived_at IS NULL
                    AND archived_final_at IS NULL`,
                [newExporterId, newExporterName, id]
            );

            if (!result || result.changes === 0) {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({
                    error: '协作单状态已变化（可能已被切回流转/作废），请刷新后重试',
                    code: 'STATE_CHANGED'
                });
            }

            // 操作日志（事务内显式 INSERT，不用 fire-and-forget insertCollabLog）
            const reasonText = `原接收人: ${originalExporterName} → 新接收人: ${newExporterName}`;
            await dbRunAsync(
                `INSERT INTO collab_operation_logs
                    (collab_request_id, operation_type, operator_id, operator, reason)
                 VALUES (?, 'ADMIN_DIRECT_REASSIGN', ?, ?, ?)`,
                [id, userId, userName, reasonText]
            );

            await dbRunAsync('COMMIT');
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            logger.error(`[admin-direct-reassign] 协作单 #${id} 事务失败: ${txErr.message}`, txErr);
            return res.status(500).json({
                error: '改派失败，请联系管理员',
                code: 'REASSIGN_TX_FAILED'
            });
        }

        logger.info(`[admin-direct-reassign] 协作单 #${id} ${originalExporterName} → ${newExporterName} by ${userName}`);

        return res.json({
            success: true,
            message: `✅ 已改派给${newExporterName}`,
            current_status: 'EXPORTING',
            exporter_id: newExporterId,
            exporter_name: newExporterName,
            previous_exporter_name: originalExporterName
        });
    } catch (e) {
        logger.error(`[admin-direct-reassign] 协作单 #${id} 异常: ${e.message}`, e);
        return res.status(500).json({
            error: '改派失败，请联系管理员',
            code: 'REASSIGN_FAILED'
        });
    } finally {
        if (release) release();
    }
});

// v1.72.3 切回流转 endpoint
router.post('/api/collab/requests/:id/admin-direct-fallback', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;

    // === 前置：id 校验 ===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // === 前置：fallback_reason 校验 ===
    let fallbackReason = null;
    if (req.body && req.body.fallback_reason !== undefined && req.body.fallback_reason !== null) {
        if (typeof req.body.fallback_reason !== 'string') {
            return res.status(400).json({
                error: 'fallback_reason 必须是字符串',
                code: 'INVALID_FALLBACK_REASON'
            });
        }
        const trimmed = req.body.fallback_reason.trim();
        if (trimmed.length > FALLBACK_REASON_MAX_LEN) {
            return res.status(400).json({
                error: `fallback_reason 不能超过 ${FALLBACK_REASON_MAX_LEN} 字符`,
                code: 'FALLBACK_REASON_TOO_LONG'
            });
        }
        fallbackReason = trimmed || null;
    }

    // === mutex acquire ===
    let release;
    try {
        release = await collabExporterTransitionMutex.acquire(5000);
    } catch (mutexErr) {
        logger.warn(`[admin-direct-fallback] 协作单 #${id} 等待 mutex 超时: ${mutexErr.message}`);
        return res.status(503).json({
            error: '系统繁忙，请稍后重试',
            code: 'COLLAB_EXPORTER_MUTEX_BUSY'
        });
    }

    try {
        // === 取协作单 ===
        const collab = await dbGetAsync(
            `SELECT id, status, assign_mode, exporter_user_id, exporter_name,
                    archived_at, archived_final_at, oa_request_no
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });
        }

        // === 守卫：assign_mode + status + 软删 / 归档 ===
        if (collab.assign_mode !== 'admin_direct') {
            return res.status(409).json({
                error: '仅 admin 直派模式协作单可切回流转',
                code: 'NOT_ADMIN_DIRECT_MODE',
                current_assign_mode: collab.assign_mode
            });
        }
        if (collab.archived_at) {
            return res.status(409).json({ error: '协作单已作废，不可切回流转', code: 'PARENT_SOFT_ARCHIVED' });
        }
        if (collab.archived_final_at) {
            return res.status(409).json({ error: '协作单已归档锁定，不可切回流转', code: 'PARENT_ARCHIVED_LOCKED' });
        }
        if (collab.status !== 'EXPORTING') {
            return res.status(409).json({
                error: `仅 EXPORTING 状态可切回流转，当前状态：${collab.status}`,
                code: 'INVALID_STATE_FOR_FALLBACK',
                current_status: collab.status
            });
        }

        const originalExporterName = collab.exporter_name;

        // === 事务：UPDATE 状态 + 字段清空 + 附件 superseded + 操作日志 ===
        await dbRunAsync('BEGIN IMMEDIATE');
        try {
            // 1. UPDATE collab_requests
            const collabResult = await dbRunAsync(
                `UPDATE collab_requests
                    SET status = 'PENDING_ASSIGN',
                        exporter_user_id = NULL,
                        exporter_name = NULL,
                        exporter_assigned_at = NULL,
                        forwarded_to_exporter_at = NULL
                  WHERE id = ?
                    AND status = 'EXPORTING'
                    AND assign_mode = 'admin_direct'
                    AND archived_at IS NULL
                    AND archived_final_at IS NULL`,
                [id]
            );

            if (!collabResult || collabResult.changes === 0) {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({
                    error: '协作单状态已变化，请刷新后重试',
                    code: 'STATE_CHANGED'
                });
            }

            // 2. 历史附件标 superseded（可版本化开发交付物，沿用 v1.71.0 撞墙附件保留模式）
            // 附件压缩包支持方案 D7/F3（:18234 消费点，含 extra）：手写 IN 列表改引
            //   collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES（现含 result_data/result_script/
            //   result_extra），否则重传后旧压缩包永远 active（同 :20380/:605-613 同法）。
            {
                const versionedTypePlaceholders = collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES.map(() => '?').join(',');
                await dbRunAsync(
                    `UPDATE collab_attachments
                        SET status = 'superseded',
                            superseded_at = datetime('now','localtime')
                      WHERE collab_request_id = ?
                        AND status = 'active'
                        AND attachment_type IN (${versionedTypePlaceholders})`,
                    [id, ...collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES]
                );
            }

            // 3. 操作日志
            const reasonText = fallbackReason
                ? `原 exporter: ${originalExporterName} / 原因: ${fallbackReason}`
                : `原 exporter: ${originalExporterName}`;
            await dbRunAsync(
                `INSERT INTO collab_operation_logs
                    (collab_request_id, operation_type, operator_id, operator, reason)
                 VALUES (?, 'ADMIN_DIRECT_FALLBACK', ?, ?, ?)`,
                [id, userId, userName, reasonText]
            );

            await dbRunAsync('COMMIT');
        } catch (txErr) {
            try { await dbRunAsync('ROLLBACK'); } catch (_) {}
            logger.error(`[admin-direct-fallback] 协作单 #${id} 事务失败: ${txErr.message}`, txErr);
            return res.status(500).json({
                error: '切回流转失败，请联系管理员',
                code: 'FALLBACK_TX_FAILED'
            });
        }

        logger.info(`[admin-direct-fallback] 协作单 #${id} EXPORTING → PENDING_ASSIGN by ${userName}, prev exporter=${originalExporterName}${fallbackReason ? ` reason=${fallbackReason.slice(0, 50)}` : ''}`);

        return res.json({
            success: true,
            message: '✅ 已切回流转模式，请指派一级负责人',
            current_status: 'PENDING_ASSIGN',
            assign_mode: 'admin_direct',  // 保留作历史标识（assign_mode 单调）
            previous_exporter_name: originalExporterName
        });
    } catch (e) {
        logger.error(`[admin-direct-fallback] 协作单 #${id} 异常: ${e.message}`, e);
        return res.status(500).json({
            error: '切回流转失败，请联系管理员',
            code: 'FALLBACK_FAILED'
        });
    } finally {
        if (release) release();
    }
});

// v1.72.3 改派历史查询（详情页改派历史区块展示用，admin 专属）
router.get('/api/collab/requests/:id/reassign-history', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }
    try {
        const logs = await dbAllAsync(
            `SELECT id, created_at, operator, operator_id, reason
               FROM collab_operation_logs
              WHERE collab_request_id = ?
                AND operation_type = 'ADMIN_DIRECT_REASSIGN'
              ORDER BY created_at DESC, id DESC`,
            [id]
        );
        return res.json({ success: true, logs });
    } catch (e) {
        logger.error(`[reassign-history] 协作单 #${id} 查询异常: ${e.message}`, e);
        return res.status(500).json({ error: '查询改派历史失败', code: 'HISTORY_QUERY_FAILED' });
    }
});

// v1.71.0 三级转发：数据导出人退回任务给开发（方案 §5 + v0.1 决策 R-1~R-6）
//
// 入参（body）：
//   - return_reason: enum string（必填，5 选 1，方案 §5.2 + codex 37 审 M-5 采纳新增 missing_info）
//   - return_note: string（可选 ≤500 字，codex 37 审 L-1 采纳；选 other/missing_info 时建议填写但不强制）
//
// 业务规则（v0.1 决策 R-1 ~ R-6）：
//   - 仅 EXPORTING 状态可调
//   - 仅当前 exporter_user_id === req.user.id 可调（admin/dev/contact 都不行；admin 兜底走已有 admin-fix endpoint）
//   - 状态机：EXPORTING → PENDING
//   - exporter_user_id / exporter_name 字段保留（不清空，方案 §5.3.5 历史展示）
//   - 旧附件保留只读展示（不动 status）
//   - 不发钉钉通知（v0.1 决策依赖群内沟通；codex 37 M-7 关切已在群内沟通中覆盖）
//
// 事务：BEGIN IMMEDIATE → UPDATE（双 WHERE：status='EXPORTING' + exporter_user_id=? + archived 双轨守卫）
//        → await INSERT operation_logs（显式事务内，不用 fire-and-forget insertCollabLog）→ COMMIT
//        失败 ROLLBACK 返 500
//
// 并发：包在 collabExporterTransitionMutex 内（codex 37 审 H-1+H-2+H-3 全部 must-have）
const VALID_RETURN_REASONS = ['business_permission', 'dev_permission', 'underlying_query', 'missing_info', 'other'];
const RETURN_NOTE_MAX_LEN = 500;
// v1.71.0 Commit E：数据导出人提交交付物 export_summary 上限（与 RETURN_NOTE 对齐）
const EXPORT_SUMMARY_MAX_LEN = 500;
// 大文件行政闭环：submit-export 的 export_summary 必填下限 10 字。
//   业务理由：导出交付物可能是十几 G 大文件无法上传平台，只能线下传递；
//   要求导出人写清「导出了什么 + 附件情况 / 线下怎么给」留痕（≥10 字）。
//   沿革：v1.120.0 立「无附件才必填」→ 2026-07-21 用户调整为「真直派单无论有无附件都必填」（故名 _DIRECT）
//     → v1.164.2 放开无附件不限单类型后，触发条件 =「真直派单」**或**「任意单无附件」。
//   ⚠️ 常量名 _DIRECT 后缀已名不副实（保留仅因其为既有标识，改名波及面 > 收益）；准确条件见 submit-export 守卫③。
//   normal 单**有附件**时 export_summary 仍可选（不受此下限约束）。
const EXPORT_SUMMARY_MIN_LEN_DIRECT = 10;

router.post('/api/collab/requests/:id/return-to-dev', authenticateToken, requireExporterOrNonViewer, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;

    // === 前置：id 校验（沿用 forward/assign 风格）===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
    }

    // === 前置：return_reason 枚举校验 ===
    const rawReason = req.body && req.body.return_reason;
    if (!rawReason || typeof rawReason !== 'string') {
        return res.status(400).json({
            error: `return_reason 必填`,
            code: 'MISSING_RETURN_REASON',
            valid_values: VALID_RETURN_REASONS
        });
    }
    if (!VALID_RETURN_REASONS.includes(rawReason)) {
        return res.status(400).json({
            error: `return_reason 必须是：${VALID_RETURN_REASONS.join(' / ')}`,
            code: 'INVALID_RETURN_REASON',
            valid_values: VALID_RETURN_REASONS
        });
    }
    const returnReason = rawReason;

    // === 前置：return_note 校验（可选，≤500 字）===
    let returnNote = null;
    if (req.body && req.body.return_note !== undefined && req.body.return_note !== null) {
        if (typeof req.body.return_note !== 'string') {
            return res.status(400).json({ error: 'return_note 必须是字符串', code: 'INVALID_RETURN_NOTE' });
        }
        const trimmed = req.body.return_note.trim();
        if (trimmed.length > RETURN_NOTE_MAX_LEN) {
            return res.status(400).json({
                error: `return_note 不能超过 ${RETURN_NOTE_MAX_LEN} 字符`,
                code: 'RETURN_NOTE_TOO_LONG',
                max_length: RETURN_NOTE_MAX_LEN,
                actual_length: trimmed.length
            });
        }
        returnNote = trimmed || null;  // 空串视为未填
    }

    // === 在 collabExporterTransitionMutex 内执行主流程（codex 37 审 H-1+H-2+H-3 mutex 必须）===
    let release;
    try {
        release = await collabExporterTransitionMutex.acquire(5000);
    } catch (mutexErr) {
        logger.warn(`[return-to-dev] 协作单 #${id} 等待 collabExporterTransitionMutex 超时: ${mutexErr.message}`);
        return res.status(503).json({
            error: '系统繁忙，请稍后重试',
            code: 'COLLAB_EXPORTER_MUTEX_BUSY'
        });
    }

    try {
        // === 取协作单 ===
        const collab = await dbGetAsync(
            `SELECT id, status, archived_at, archived_final_at, exporter_user_id, exporter_name
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });
        }

        // === 软删除 / 归档守卫 ===
        if (collabSubmitHelpers.isSoftArchived(collab)) {
            return res.status(409).json({ error: '协作单已作废，不可退回', code: 'PARENT_SOFT_ARCHIVED' });
        }
        if (collabSubmitHelpers.isFinalArchived(collab)) {
            return res.status(409).json({ error: '协作单已归档锁定，不可退回', code: 'PARENT_ARCHIVED_LOCKED' });
        }

        // === 状态守卫：仅 EXPORTING 可退回 ===
        if (collab.status !== 'EXPORTING') {
            return res.status(409).json({
                error: `仅 EXPORTING 状态可退回开发，当前状态：${collab.status}`,
                code: 'INVALID_STATE_FOR_RETURN',
                current_status: collab.status
            });
        }

        // === 权限守卫：仅当前 exporter 可退回（v0.1 决策 R-3）===
        // admin 兜底场景走已有 admin-fix endpoint（codex 37 审 M-6 部分采纳）
        if (collab.exporter_user_id == null || Number(collab.exporter_user_id) !== userId) {
            return res.status(403).json({
                error: '仅当前数据导出人可退回（admin 兜底请走 admin-fix endpoint）',
                code: 'ONLY_EXPORTER_CAN_RETURN'
            });
        }

        // === 阶段 1：DB 原子事务（BEGIN IMMEDIATE + UPDATE + await INSERT log + COMMIT）===
        // codex 37 审 M-2 采纳：log 必须 await 在事务内，不用 fire-and-forget insertCollabLog
        try {
            await dbRunAsync('BEGIN IMMEDIATE TRANSACTION');

            // UPDATE 双 WHERE 守卫：status=EXPORTING + exporter_user_id=userId + archived 双轨
            // 防 mutex 释放间隙状态被并发改 / 被 admin 作废
            // exporter 字段保留（v0.1 R-2 决策：字段保留用于 §5.3.5 历史展示）
            const updateResult = await dbRunAsync(
                `UPDATE collab_requests
                    SET status = 'PENDING'
                  WHERE id = ?
                    AND status = 'EXPORTING'
                    AND exporter_user_id = ?
                    AND archived_at IS NULL
                    AND archived_final_at IS NULL`,
                [id, userId]
            );

            if (!updateResult || updateResult.changes === 0) {
                await dbRunAsync('ROLLBACK');
                return res.status(409).json({
                    error: '协作单状态已变更，请刷新重试',
                    code: 'CONCURRENT_STATE_CHANGE'
                });
            }

            // await INSERT operation_logs（reason 字段存 JSON 字符串，沿用 forward 模式）
            await dbRunAsync(
                `INSERT INTO collab_operation_logs (collab_request_id, operation_type, operator_id, operator, reason)
                 VALUES (?, 'RETURN_TO_DEV', ?, ?, ?)`,
                [id, userId, userName, JSON.stringify({
                    return_reason: returnReason,
                    return_note: returnNote,
                    exporter_user_id: collab.exporter_user_id,
                    exporter_name: collab.exporter_name
                })]
            );

            await dbRunAsync('COMMIT');
        } catch (e) {
            try { await dbRunAsync('ROLLBACK'); } catch { /* ignore rollback err */ }
            logger.error(`[return-to-dev] 协作单 #${id} DB 事务失败: ${e.message}`, e);
            return res.status(500).json({ error: '退回失败，请重试', code: 'DB_TRANSACTION_FAILED' });
        }

        logger.info(`[return-to-dev] 协作单 #${id} EXPORTING → PENDING by ${userName}(exporter id=${userId}) reason=${returnReason}${returnNote ? ' note=' + returnNote.slice(0, 50) : ''}`);

        return res.json({
            success: true,
            current_status: 'PENDING',
            return_reason: returnReason,
            return_note: returnNote,
            // exporter 字段保留（前端用于展示"前导出人（已退回）"，详见方案 §5.3.5）
            historic_exporter_user_id: collab.exporter_user_id,
            historic_exporter_name: collab.exporter_name
        });
    } catch (e) {
        logger.error(`[return-to-dev] 协作单 #${id} 退回异常: ${e.message}`, e);
        return res.status(500).json({ error: '退回失败，请联系管理员', code: 'RETURN_FAILED' });
    } finally {
        if (release) release();
    }
});

// ==========================================================
// 取数交付质量记录 v3.0 Commit D：打回开发 return-quality（2026-06-08）
//
//   定位：对接人/admin 把"已成功交付（DONE）的取数结果"打回开发重做，带原因分类。
//     与 return-to-dev（三级转发 EXPORTING→PENDING by exporter）是**两条独立退回链路**——
//     状态/权限/字段全不同，故走新抽的 transitionToDevPending 骨架（H-3：抽共性不套旧 endpoint），
//     **不碰 exporter 字段 / 不接受 EXPORTING 源状态**。
//
//   ⚠️ 状态机（codex 76 末次合并审 H-1 修正）：DONE → PENDING（带 submission_version 乐观锁防重复打回）。
//     **源状态是 DONE 不是 SUBMITTED**——dev /submit 走 smoke 通过后 activateNewVersion 写 DONE
//     （collab-attachment-versioning:534 + server:14028 current_status:'DONE'），SUBMITTED 只是 smoke
//     失败的中间态（13878）。打回 = 对接人对"已成功交付的结果"不满意让开发重做（DONE→PENDING，
//     开发走 /submit 重传 version+1 重走 smoke）。原误用 SUBMITTED 致打回对正常交付单完全失效。
//   权限（M-6）：admin 或本单 contact_person（后端校验，前端隐藏不替代）
//   body：{ reason_type（4 枚举校验）, reason_note（可选 ≤500）}
//   同事务（M-4）：UPDATE status=PENDING + INSERT collab_return_record + INSERT operation_log（transitionToDevPending 内）
//   返工计数（M-5）：所有 reason_type 都写 return_record；聚合时仅 DEV_QUALITY 计返工（E 阶段渲染区分）
//   submission_seq（用户拍板）：= 被打回时的 collab_requests.submission_version（与 C2 quality_record 同源对齐）
//   无质量记录也允许打回（L-1）：return_record 关联 request+submission_seq，不强依赖 quality_record_id
//   钉钉：本期不发（与 return-to-dev 一致依赖群内沟通；后续按需加）
// ==========================================================
const VALID_RETURN_QUALITY_REASON_TYPES = ['DEV_QUALITY', 'REQ_CHANGE', 'ENV_ISSUE', 'BIZ_ADJUST'];
// codex 74 M-3：reason_note 限长在此 endpoint 层做（collab_return_record schema 无 CHECK，记 backlog 等 migration 搭车）。
//   ⚠️ 约定：未来若新增 collab_return_record 写入路径（如多产出子项打回），**必须复用此限长校验**，
//   不要绕过——schema 层暂无 length CHECK 兜底，旁路写入超长会污染展示/统计端。
const RETURN_QUALITY_NOTE_MAX_LEN = 500;

router.post('/api/collab/requests/:id/return-quality', authenticateToken, requireNonViewer, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;
    const isAdmin = req.user.role === 'admin';

    // === 前置：id 校验 ===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }
    if (!Number.isSafeInteger(userId) || userId <= 0) {
        return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
    }

    // === 前置：reason_type 枚举校验（4 枚举，与 collab_return_record CHECK 对齐）===
    const rawType = req.body && req.body.reason_type;
    if (!rawType || typeof rawType !== 'string' || !VALID_RETURN_QUALITY_REASON_TYPES.includes(rawType)) {
        return res.status(400).json({
            error: `reason_type 必须是：${VALID_RETURN_QUALITY_REASON_TYPES.join(' / ')}`,
            code: 'INVALID_REASON_TYPE',
            valid_values: VALID_RETURN_QUALITY_REASON_TYPES
        });
    }
    const reasonType = rawType;

    // === 前置：reason_note 校验（可选，≤500 字）===
    let reasonNote = null;
    if (req.body && req.body.reason_note !== undefined && req.body.reason_note !== null) {
        if (typeof req.body.reason_note !== 'string') {
            return res.status(400).json({ error: 'reason_note 必须是字符串', code: 'INVALID_REASON_NOTE' });
        }
        const trimmed = req.body.reason_note.trim();
        if (trimmed.length > RETURN_QUALITY_NOTE_MAX_LEN) {
            return res.status(400).json({
                error: `reason_note 不能超过 ${RETURN_QUALITY_NOTE_MAX_LEN} 字符`,
                code: 'REASON_NOTE_TOO_LONG',
                max_length: RETURN_QUALITY_NOTE_MAX_LEN,
                actual_length: trimmed.length
            });
        }
        reasonNote = trimmed || null;
    }

    try {
        // === 取协作单（含权限/状态/版本所需字段）===
        const collab = await dbGetAsync(
            `SELECT id, status, archived_at, archived_final_at,
                    contact_person_id, contact_person_name, submission_version
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });
        }

        // === 软删除 / 归档守卫 ===
        if (collabSubmitHelpers.isSoftArchived(collab)) {
            return res.status(409).json({ error: '协作单已作废，不可打回', code: 'PARENT_SOFT_ARCHIVED' });
        }
        if (collabSubmitHelpers.isFinalArchived(collab)) {
            return res.status(409).json({ error: '协作单已归档锁定，不可打回', code: 'PARENT_ARCHIVED_LOCKED' });
        }

        // === 权限守卫：admin 或本单 contact_person（M-6 后端校验）===
        const isContactPerson = collab.contact_person_id != null && Number(collab.contact_person_id) === userId;
        if (!isAdmin && !isContactPerson) {
            return res.status(403).json({
                error: '仅本单对接人或管理员可打回',
                code: 'ONLY_CONTACT_OR_ADMIN'
            });
        }

        // === 状态守卫：仅 DONE 可打回（codex 76 H-1）===
        //   dev /submit smoke 通过后是 DONE（正常交付）；SUBMITTED 是 smoke 失败中间态不该打回；
        //   EXPORTING 是三级转发链路（走 return-to-dev）。打回 = 对已成功交付的结果不满意让开发重做。
        if (collab.status !== 'DONE') {
            return res.status(409).json({
                error: `仅已完成（DONE）的取数结果可打回开发，当前状态：${collab.status}`,
                code: 'INVALID_STATE_FOR_RETURN_QUALITY',
                current_status: collab.status
            });
        }

        // 被打回的提交版本（与 C2 quality_record 同源对齐）
        //   codex 74 M-1：显式校验 >=1，不用 || 0 兜底。DONE 必经成功 /submit →
        //   activateNewVersion 写 version=newVer=oldVer+1 必 >=1；version<1 的 DONE 是异常数据，
        //   拒绝而非写 seq=0 污染与 quality_record 的 request+seq 关联。
        const seq = Number(collab.submission_version);
        if (!Number.isSafeInteger(seq) || seq < 1) {
            logger.error(`[return-quality] 协作单 #${id} DONE 但 submission_version 异常(${collab.submission_version})，拒绝打回`);
            return res.status(409).json({
                error: '协作单提交版本异常，无法打回，请联系管理员',
                code: 'INVALID_SUBMISSION_VERSION'
            });
        }

        // === 同事务转换：DONE → PENDING（乐观锁 submission_version）+ return_record + log ===
        //   transitionToDevPending 管事务骨架；extraWrites 在同事务内插 return_record + operation_log（M-4 原子）。
        let result;
        try {
            result = await collabSubmitHelpers.transitionToDevPending(
                { runAsync: dbRunAsync },
                {
                    requestId: id,
                    fromStatus: 'DONE',
                    // 乐观锁：submission_version 防重复打回（第二次打回时状态已 PENDING，changes=0 拒）
                    //   + archived 双轨守卫（无占位符，骨架按 sql 是否含 '?' 决定是否入参）
                    extraGuards: [
                        { sql: 'submission_version = ?', value: seq },
                        { sql: 'archived_at IS NULL' },
                        { sql: 'archived_final_at IS NULL' },
                    ],
                    // codex 76 H-1 衍生：DONE→PENDING 清已完成痕迹，避免详情页"PENDING 却残留旧完成时间/验收通过"矛盾。
                    //   与 /submit 前置 UPDATE（DONE 重传时也清 done_at/sql_validation_error）口径一致。
                    //   codex 77 复审 L-1：已覆盖 DONE 独有的完成态标量字段；旧产出附件（result_data 等）是历史留痕，
                    //   UI 按 status/submission_version 区分展示（开发重传时 supersede），非需清的状态字段。
                    clearFields: ['done_at', 'sql_validated_at', 'sql_validation_status', 'sql_validation_error'],
                    extraWrites: async (dbA) => {
                        // 打回记录（reason_type 全记，聚合时仅 DEV_QUALITY 计返工 M-5）
                        await dbA.runAsync(
                            `INSERT INTO collab_return_record
                                (collab_request_id, collab_sub_item_id, submission_seq,
                                 returned_by, returned_by_name, reason_type, reason_note,
                                 status_before, status_after)
                             VALUES (?, NULL, ?, ?, ?, ?, ?, 'DONE', 'PENDING')`,
                            [id, seq, userId, userName, reasonType, reasonNote]
                        );
                        // operation_log（同事务 await，不用 fire-and-forget，与 return-to-dev 模式一致）
                        await dbA.runAsync(
                            `INSERT INTO collab_operation_logs (collab_request_id, operation_type, operator_id, operator, reason)
                             VALUES (?, 'RETURN_QUALITY', ?, ?, ?)`,
                            [id, userId, userName, JSON.stringify({
                                reason_type: reasonType,
                                reason_note: reasonNote,
                                submission_seq: seq,
                                is_rework: reasonType === 'DEV_QUALITY',
                                // codex 74 L-2：补状态快照，与 return_record 对齐，只看 operation_logs 也能读全状态变化
                                status_before: 'DONE',
                                status_after: 'PENDING'
                            })]
                        );
                    },
                }
            );
        } catch (e) {
            logger.error(`[return-quality] 协作单 #${id} 事务失败: ${e.message}`, e);
            return res.status(500).json({ error: '打回失败，请重试', code: 'DB_TRANSACTION_FAILED' });
        }

        if (!result.ok) {
            // changes=0：状态已变 / 并发 / 重复打回（已是 PENDING）
            return res.status(409).json({
                error: '协作单状态已变更（可能已被打回或提交版本已变），请刷新重试',
                code: 'CONCURRENT_STATE_CHANGE'
            });
        }

        logger.info(`[return-quality] 协作单 #${id} DONE → PENDING by ${userName}(id=${userId}) reason_type=${reasonType} seq=${seq} rework=${reasonType === 'DEV_QUALITY'}${reasonNote ? ' note=' + reasonNote.slice(0, 50) : ''}`);

        return res.json({
            success: true,
            current_status: 'PENDING',
            reason_type: reasonType,
            reason_note: reasonNote,
            submission_seq: seq,
            is_rework: reasonType === 'DEV_QUALITY'  // 前端可据此提示"计入返工"
        });
    } catch (e) {
        logger.error(`[return-quality] 协作单 #${id} 打回异常: ${e.message}`, e);
        return res.status(500).json({ error: '打回失败，请联系管理员', code: 'RETURN_QUALITY_FAILED' });
    }
});

// v1.71.0 Commit E：数据导出人提交交付物（方案 §6 + codex 39 取舍审落地）
//
// 入参（multipart）：
//   - result_data: 1 必填（.xlsx/.xls）
//   - result_data_screenshot: 1 必填（.png/.jpg/.jpeg/.gif/.webp）
//   - export_summary: 可选字符串 ≤500 字
//
// 业务规则：
//   - 状态 EXPORTING → SUBMITTED（与 dev 走 POST /submit 后状态一致，admin 走 DONE 验收）
//   - 仅当前 exporter_user_id === req.user.id 可调
//   - 附件入库 attachment_type：result_data + screenshot（codex 39 H-3 采纳：不新增 result_data_screenshot 类型）
//     · multer field 名仍叫 result_data_screenshot（前端字段名清晰），endpoint 内入库映射 attachment_type='screenshot'
//     · 截图来源 = uploaded_by === collab.exporter_user_id（Commit F 渲染依据）
//   - submission_version 不递增（codex 39 H-1 部分采纳：保现有"dev 提交次数"语义，用 uploaded_by + log 区分）
//   - 双向 supersede（codex 39 H-2 采纳）：本次 supersede 同 type 旧 active，日志 reason JSON 记录被覆盖附件 id/type/original_name
//   - UPDATE 清空 sql_validation_status + sql_validation_error（codex 39 M-5 采纳：不残留 dev submit 旧校验）
//   - 钉钉个人推送 dev + admin（codex 39 M-3 采纳：best-effort + commit 后执行 + 失败仅记 NOTIFY_FAIL 不回滚）
//
// 并发：包在 collabExporterTransitionMutex 内（codex 39 M-6 采纳，沿用 Commit D T17 模式）
//
// 文件落盘：照搬 admin-submit-on-behalf 13369-13451 精简模式（codex 39 H-1 采纳：不调 activateNewVersion）
//   理由：activateNewVersion 强制 result_data+result_script 完整快照 + 跑 smoke test，与 exporter 只交 result_data 冲突
//
// 响应字段（codex 39 L-3 采纳，供 Commit F 直接消费）：
//   - current_status: 'SUBMITTED'
//   - export_summary: string | null（回显）
//   - superseded_attachments: [{ id, attachment_type, original_name, uploaded_by, uploaded_by_name }]
//
// XSS / Markdown 注入防护（codex 39 L-1 采纳，三输出点）：
//   - 钉钉 markdown：所有用户输入用 dingtalkNotify.escapeMarkdown 包裹（本 endpoint 做）
//   - 日志 reason JSON：原文存（不截断不 escape，操作日志原文便于复盘）（本 endpoint 做）
//   - 前端详情页 HTML：escapeHtml 包裹（Commit F 做）
router.post('/api/collab/requests/:id/submit-export',
    authenticateToken,
    requireExporterOrNonViewer,
    // multer 错误捕获（同 POST /submit 风格）
    (req, res, next) => {
        const handler = collabUpload.fields([
            { name: 'result_data', maxCount: 1 },
            { name: 'result_data_screenshot', maxCount: 1 }
        ]);
        handler(req, res, (err) => {
            if (!err) return next();
            const isMulterErr = err && err.name === 'MulterError';
            const code = isMulterErr ? err.code : 'UPLOAD_ERROR';
            try {
                const allFiles = [];
                if (req.files) {
                    Object.values(req.files).forEach(arr => { if (Array.isArray(arr)) allFiles.push(...arr); });
                }
                collabSubmitHelpers.cleanupPendingFiles(allFiles, logger);
            } catch (_) { /* ignore */ }
            logger.warn(`[submit-export] multer error: code=${code} msg=${err.message}`);
            return res.status(400).json({
                error: '附件上传失败',
                code,
                detail: isMulterErr ? err.message : err.message,
            });
        });
    },
    async (req, res) => {
        const idStr = req.params.id;
        const userId = Number(req.user.id);
        const userName = req.user.display_name || req.user.username || `user#${userId}`;

        const cleanupPending = () => {
            try {
                const allFiles = [];
                if (req.files) {
                    Object.values(req.files).forEach(arr => { if (Array.isArray(arr)) allFiles.push(...arr); });
                }
                collabSubmitHelpers.cleanupPendingFiles(allFiles, logger);
            } catch (_) { /* ignore */ }
        };

        // === 前置：id 校验（沿用 forward/return 风格）===
        if (!/^[1-9]\d*$/.test(idStr)) {
            cleanupPending();
            return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
        }
        const id = parseInt(idStr, 10);
        if (!Number.isSafeInteger(id)) {
            cleanupPending();
            return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
        }
        if (!Number.isSafeInteger(userId) || userId <= 0) {
            cleanupPending();
            return res.status(400).json({ error: '当前用户 id 非法', code: 'INVALID_USER_ID' });
        }

        // === 前置：附件探测 + 格式校验（v1.120.0 放开必填）===
        //   放开前：result_data + screenshot 两附件均必填（十几 G 大文件传不了 → 卡死）。
        //   放开后：允许「无附件提交」——v1.120.0 仅限直派单，**v1.164.2 起放开到任意 EXPORTING 单的
        //   导出人本人**（调用者身份已由 ONLY_EXPORTER_CAN_SUBMIT 守住）；无附件时 export_summary
        //   变必填（≥10 字，见下方 SELECT 后守卫③）。
        //   本段只做：①探测有无附件 ②「同时有或同时无」互斥（防只传一个的半残状态）③有附件时校验格式。
        const resultDataFile = req.files && req.files.result_data && req.files.result_data[0];
        const screenshotFile = req.files && req.files.result_data_screenshot && req.files.result_data_screenshot[0];
        const hasResultData = !!resultDataFile;
        const hasScreenshot = !!screenshotFile;
        // ②互斥：要么两个都传（走原文件落盘路径），要么都不传（走无附件路径）；只传一个 → 拒绝
        if (hasResultData !== hasScreenshot) {
            cleanupPending();
            return res.status(400).json({
                error: 'result_data 与 result_data_screenshot 必须同时提交，或同时留空（无附件提交需填写导出概要）',
                code: 'PARTIAL_ATTACHMENTS'
            });
        }
        const hasFiles = hasResultData && hasScreenshot;

        if (hasFiles) {
            // === 前置：result_data 文件二次校验（按 result_data 规则：.xlsx/.xls + 100MB）===
            const dataCheck = validateCollabAttachmentRule('result_data', resultDataFile.originalname, resultDataFile.size);
            if (!dataCheck.ok) {
                cleanupPending();
                return res.status(400).json({ error: dataCheck.error, code: 'INVALID_RESULT_DATA' });
            }
            // === 前置：screenshot 文件二次校验（按 screenshot 规则：图片 + 10MB，codex 39 L-2 采纳）===
            // v1.77.0 收紧：screenshot 规则为「原始单据截图」放开了 .pdf，但导出截图业务语义=屏幕截图，
            //   本入口单独排除 PDF（共享规则的两个入口语义不同，防连带放宽）
            const shotExt = normalizeAttachmentExt(screenshotFile.originalname);
            if (shotExt === '.pdf') {
                cleanupPending();
                return res.status(400).json({ error: '导出数据截图仅支持图片格式（PNG/JPG/GIF/WEBP），不支持 PDF', code: 'INVALID_SCREENSHOT' });
            }
            // 附件压缩包支持方案 D6：screenshot 规则本次放开压缩包（建单原始单据场景），但导出截图
            //   业务语义=屏幕截图，同法单独排除压缩包（与上方排除 .pdf 同一入口、同一错误路径）。
            if (isArchiveExt(shotExt)) {
                cleanupPending();
                return res.status(400).json({ error: '导出数据截图仅支持图片格式（PNG/JPG/GIF/WEBP），不支持压缩包', code: 'INVALID_SCREENSHOT' });
            }
            const shotCheck = validateCollabAttachmentRule('screenshot', screenshotFile.originalname, screenshotFile.size);
            if (!shotCheck.ok) {
                cleanupPending();
                return res.status(400).json({ error: shotCheck.error, code: 'INVALID_SCREENSHOT' });
            }
        }

        // === 前置：export_summary 上限校验（≤500 字，codex 39 L-1 采纳）===
        //   下限校验（无附件时 ≥10 字必填）延到 SELECT 之后，因需 assign_mode + hasFiles 联合判定。
        let exportSummary = null;
        if (req.body && req.body.export_summary !== undefined && req.body.export_summary !== null) {
            if (typeof req.body.export_summary !== 'string') {
                cleanupPending();
                return res.status(400).json({ error: 'export_summary 必须是字符串', code: 'INVALID_EXPORT_SUMMARY' });
            }
            const trimmed = req.body.export_summary.trim();
            if (trimmed.length > EXPORT_SUMMARY_MAX_LEN) {
                cleanupPending();
                return res.status(400).json({
                    error: `export_summary 不能超过 ${EXPORT_SUMMARY_MAX_LEN} 字符`,
                    code: 'EXPORT_SUMMARY_TOO_LONG',
                    max_length: EXPORT_SUMMARY_MAX_LEN,
                    actual_length: trimmed.length
                });
            }
            exportSummary = trimmed || null;  // 空串视为未填
        }

        // === 在 collabExporterTransitionMutex 内执行主流程（codex 39 M-6 采纳 mutex 必须）===
        let release;
        try {
            release = await collabExporterTransitionMutex.acquire(5000);
        } catch (mutexErr) {
            cleanupPending();
            logger.warn(`[submit-export] 协作单 #${id} 等待 collabExporterTransitionMutex 超时: ${mutexErr.message}`);
            return res.status(503).json({
                error: '系统繁忙，请稍后重试',
                code: 'COLLAB_EXPORTER_MUTEX_BUSY'
            });
        }

        let movedFiles = [];  // [{ attachment_type, final_path, original_name }]
        let supersededAttachments = [];  // codex 39 H-2 采纳：日志 + 响应记录覆盖附件
        let collabSnapshot = null;        // 用于钉钉副作用

        try {
            // === 取协作单 ===
            const collab = await dbGetAsync(
                `SELECT id, status, archived_at, archived_final_at, oa_request_no, description,
                        developer_id, exporter_user_id, exporter_name, attachment_dir, submission_version,
                        requester_dept, requester_name, created_at, assign_mode, forwarded_to_exporter_at
                   FROM collab_requests WHERE id = ?`,
                [id]
            );
            if (!collab) {
                cleanupPending();
                return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });
            }

            // === 软删除 / 归档守卫 ===
            if (collabSubmitHelpers.isSoftArchived(collab)) {
                cleanupPending();
                return res.status(409).json({ error: '协作单已作废，不可提交', code: 'PARENT_SOFT_ARCHIVED' });
            }
            if (collabSubmitHelpers.isFinalArchived(collab)) {
                cleanupPending();
                return res.status(409).json({ error: '协作单已归档锁定，不可提交', code: 'PARENT_ARCHIVED_LOCKED' });
            }

            // === 状态守卫：仅 EXPORTING 可调 ===
            if (collab.status !== 'EXPORTING') {
                cleanupPending();
                return res.status(409).json({
                    error: `仅 EXPORTING 状态可提交，当前状态：${collab.status}`,
                    code: 'INVALID_STATE_FOR_EXPORT_SUBMIT',
                    current_status: collab.status
                });
            }

            // === 权限守卫：仅当前 exporter 可提交 ===
            if (collab.exporter_user_id == null || Number(collab.exporter_user_id) !== userId) {
                cleanupPending();
                return res.status(403).json({
                    error: '仅当前数据导出人可提交（admin 兜底请走 admin-submit-on-behalf endpoint）',
                    code: 'ONLY_EXPORTER_CAN_SUBMIT'
                });
            }

            // === 无附件路径业务守卫（仅在 hasFiles=false 时生效）===
            //   缺口来源：导出交付物可能是十几 G 大文件无法上传平台，只能线下传递。
            //
            // 【v1.164.2 放开·2026-09-01】无附件提交从「仅真直派单」扩展到**任意 EXPORTING 单的导出人本人**。
            //   业务实证：生产协作单 #45（OA-402917 市场营销部）是 normal 流转单经三级转发到导出人，
            //     导出结果为大文件线下移交，但三条到 DONE 的通道全被挡死（本端点无附件仅限直派 / bypass 与
            //     admin-submit-on-behalf 都要 SUBMITTED，而 EXPORTING 只能退回 PENDING 回不到 SUBMITTED）
            //     → 单子无法闭环。证明 normal 流转单同样存在「大文件线下转交」的真实场景。
            //   ⚠️ 为什么放开不推翻下述 codex 02 审 HIGH-1 的收严意图：
            //     HIGH-1 防的是「**admin 越过 exporter** 单方面闭环 normal 单」，其载体是
            //     admin-submit-on-behalf 的 EXPORTING 分支——该分支 2026-09-01 本次放开时原样保留，
            //     但已于 **2026-09-06 随决策记录 D2 放开到任意 EXPORTING 单**（用户明确拍板接受
            //     「admin 越过导出人对任意来源 EXPORTING 单行政闭环」，见该端点内 2026-09-06 注释）。
            //     本端点（submit-export）已由上方 ONLY_EXPORTER_CAN_SUBMIT 保证调用者恒为「当前 exporter_user_id 本人」，
            //     是导出人**自助**闭环自己手上的单，不存在越权维度；exporter 本就有权决定交付物形态
            //     （传两个附件同样直接 DONE，无附件只是少了平台存档、多了概要留痕）。
            //   ∴ 放开后无附件路径的不变量 = 「status='EXPORTING' + exporter 本人 + 未归档 + 概要≥10 字」，
            //     不再依赖 assign_mode / forwarded_to_exporter_at——这两个字段此后只用于判「有附件时概要是否必填」。
            //   ⚠️ 下述守卫①的 forwarded_to_exporter_at 判据推导**仍然有效且仍在使用**（isGenuineDirectExporting
            //     仍是守卫③的触发条件之一），故整段保留；仅「守卫②=无附件仅限真直派」这一条被本次放开推翻。
            //   守卫①（判据推导·保留）：「真直派 EXPORTING 单」判据 = assign_mode='admin_direct' && forwarded_to_exporter_at IS NULL。
            //     ⚠️ codex 02 审 HIGH-1 收严（2026-07-21）：assign_mode 是「来源/历史标识」非「当前流程模式」，
            //     单看 assign_mode='admin_direct'+EXPORTING 会被下述绕过链骗过：
            //       admin_direct 单 → admin-direct-fallback 切回流转（status→PENDING_ASSIGN，assign_mode 仍 admin_direct，
            //       见建表注释 server.js:1814）→ assign → PENDING → forward-to-exporter → EXPORTING。
            //     此时它已是「正常流转」语义（有 developer 做 SQL、走三级转发），不该允许无附件闭环。
            //     精确区分字段 = forwarded_to_exporter_at（已核实全部写点，codex 02 复审 MED-2）：
            //       · admin-direct-create（真直派）：INSERT 只写 exporter_assigned_at 不写 forwarded_to_exporter_at → 恒 NULL
            //       · forward-to-exporter（三级转发）：写非 NULL
            //       · admin-direct-fallback（切回流转）：清 forwarded_to_exporter_at=NULL，但状态同步变 PENDING_ASSIGN（非 EXPORTING）
            //       · admin-direct-reassign（改派导出人）：EXPORTING→EXPORTING 只换 exporter，不动 forwarded_to_exporter_at
            //     ∴ status='EXPORTING' && forwarded_to_exporter_at IS NULL 的唯一来源=admin-direct-create（含 reassign 换人后），
            //       从未被 forward 过——fallback 清 NULL 那刻状态已是 PENDING_ASSIGN，要回 EXPORTING 必经 forward（重写非 NULL）。
            //       故该判据严密等价于「当前是真直派导出态」。
            //   守卫②【v1.164.2 已废除】：原「无附件提交仅限真直派单」（返 400 NO_FILE_ONLY_FOR_DIRECT）
            //     已随本次放开删除——错误码 NO_FILE_ONLY_FOR_DIRECT 此后全仓不再产生（含前端不再消费）。
            //   守卫③：export_summary 必填 ≥10 字，触发条件 =「真直派单（无论有无附件）」**或**「任意单无附件」。
            //     · 真直派单有附件也必填：2026-07-21 用户调整（直派交付语境需说明导出内容），保留不变。
            //     · 任意单无附件必填（v1.164.2 新增）：平台无交付物存档时概要是唯一留痕载体，
            //       必须写明导出了什么、为何不传附件、线下如何移交。
            //     · normal 单有附件：概要仍可选（原逻辑不变）。
            //   ⚠️ 错误码 EXPORT_SUMMARY_REQUIRED_DIRECT 保留原名（_DIRECT 是 v1.120.0 历史命名，实际触发
            //     条件已如上扩展）——错误码属对外契约，改名会破坏既有 verify 脚本与生产日志检索，
            //     收益仅命名美观，故只改 error 文案不改 code。
            const isGenuineDirectExporting =
                collab.assign_mode === 'admin_direct' && collab.forwarded_to_exporter_at == null;
            if (isGenuineDirectExporting || !hasFiles) {
                if (!exportSummary || exportSummary.length < EXPORT_SUMMARY_MIN_LEN_DIRECT) {
                    cleanupPending();
                    return res.status(400).json({
                        error: hasFiles
                            ? `直派单提交时，导出概要必填且不少于 ${EXPORT_SUMMARY_MIN_LEN_DIRECT} 字符（说明导出了什么、附件情况，如需线下移交请说明方式）`
                            : `无附件提交时，导出概要必填且不少于 ${EXPORT_SUMMARY_MIN_LEN_DIRECT} 字符（说明导出了什么、为何不传附件、线下如何移交）`,
                        code: 'EXPORT_SUMMARY_REQUIRED_DIRECT',
                        min_length: EXPORT_SUMMARY_MIN_LEN_DIRECT,
                        actual_length: exportSummary ? exportSummary.length : 0
                    });
                }
            }

            // === 文件落盘：照搬 admin-submit-on-behalf 路径（codex 39 H-1 采纳）===
            //   v1.120.0：整段仅 hasFiles=true 时执行；无附件路径下 movedFiles 保持空，
            //   事务内跳过 supersede/INSERT，仅走 UPDATE collab_requests。
            const versInternal = collabVersioning._internal;
            let attachmentDirName = collab.attachment_dir;

            if (hasFiles) {
            // ① 路径校验：每个 multer 文件必须在 _pending/{id}/ 下
            const pendingRoot = path.join(COLLAB_UPLOAD_BASE, '_pending', String(id));
            const uploadedFiles = [
                { attachment_type: 'result_data', file: resultDataFile },
                // codex 39 H-3 采纳：multer field 名 result_data_screenshot 但入库 attachment_type='screenshot'
                { attachment_type: 'screenshot', file: screenshotFile }
            ];
            for (const item of uploadedFiles) {
                const check = versInternal.ensureInsideRoot(item.file.path, pendingRoot);
                if (!check.ok) {
                    cleanupPending();
                    logger.warn(`[submit-export] 路径越界: ${check.error}`);
                    return res.status(400).json({ error: '附件路径校验失败', code: 'PATH_VIOLATION' });
                }
            }

            // ② 决定目标目录（首次激活才需算）
            if (!attachmentDirName) {
                attachmentDirName = versInternal.computeAttachmentDirName(id, collab.description);
            }
            const targetDir = path.join(COLLAB_UPLOAD_BASE, attachmentDirName);
            const targetCheck = versInternal.ensureInsideRoot(targetDir, COLLAB_UPLOAD_BASE);
            if (!targetCheck.ok) {
                cleanupPending();
                return res.status(400).json({ error: '目标目录越界', code: 'PATH_VIOLATION' });
            }
            if (!fs.existsSync(targetDir)) {
                fs.mkdirSync(targetDir, { recursive: true });
            }

            // ③ v1.72.0：预分配 attachment_seq（screenshot 走 sc/ex 通道），rd 复用 submission_version
            //    submit-export 不递增 submission_version → rd 复用 collab.submission_version 作 seq
            //    sc 用 allocateAttachmentSeq 预读 MAX+1
            //    并发保护：依赖 collabExporterTransitionMutex 全局锁（v1.71.0 引入）— 同协作单同 exporter
            //    submit-export/forward/return 串行化保证 → 不会有同 (rid, sc) 并发竞态（codex 47 H-1 修订）
            //    seq 与 INSERT submission_version 统一：rd 用 collab.submission_version || 1，
            //    INSERT 也写同值 → 文件名 seq 与 DB version 字段一致（codex 47 H-2 修订）
            const rdSeq = collab.submission_version || 1;
            const scSeq = await collabVersioning.allocateAttachmentSeq(
                { getAsync: dbGetAsync }, id, 'screenshot'
            );
            const seqByType = { result_data: rdSeq, screenshot: scSeq };

            // ④ rename 文件到正式目录（v1.72.0 新规则文件名）
            try {
                for (const item of uploadedFiles) {
                    const ext = path.extname(item.file.originalname || '');
                    const finalName = collabVersioning.buildFinalAttachmentName({
                        oaRequestNo: collab.oa_request_no,
                        createdAt: collab.created_at,
                        seq: seqByType[item.attachment_type],
                        attachmentType: item.attachment_type,
                        isFailed: false,
                        displayName: userName,
                        username: userName,
                        ext,
                    });
                    const finalPath = path.join(targetDir, finalName);
                    fs.renameSync(item.file.path, finalPath);
                    movedFiles.push({
                        attachment_type: item.attachment_type,
                        final_path: finalPath,
                        original_name: item.file.originalname,
                        attachment_seq: seqByType[item.attachment_type],
                    });
                }
            } catch (renameErr) {
                logger.error(`[submit-export] 文件移动失败: ${renameErr.message}`);
                try {
                    await versInternal.moveToOrphaned(
                        movedFiles.map(f => ({ final_path: f.final_path })),
                        id, (collab.submission_version || 0), COLLAB_UPLOAD_BASE, logger
                    );
                } catch (_) { /* ignore */ }
                cleanupPending();
                return res.status(500).json({ error: '附件文件移动失败', code: 'FILE_MOVE_FAILED' });
            }
            } // === end if (hasFiles) 文件落盘段 ===

            // === 阶段 1：BEGIN IMMEDIATE 事务（supersede 同 type 旧 active + INSERT 新 active + UPDATE collab_requests + INSERT log）===
            //   codex 39 H-1 + codex 47 H-2：submit-export 不递增 submission_version
            //   首次 submit-export 时 collab.submission_version 可能为 NULL/0，用 `|| 1` 统一 rdSeq 与 INSERT 值
            //   → 文件名 seq 与 DB submission_version 字段始终一致
            //   v1.120.0：无附件路径下 movedFiles 为空，newSubmissionVersion 仅用于 ROLLBACK 时 moveToOrphaned（无文件则 no-op）
            const newSubmissionVersion = collab.submission_version || 1;

            try {
                await dbRunAsync('BEGIN IMMEDIATE TRANSACTION');

                // 先查同 type 旧 active 用于日志（codex 39 H-2 + M-4 采纳）
                // 注意：screenshot 类型也会同 type supersede，这是预期（避免一对多 active screenshot 混淆来源）
                // v1.120.0 codex 02 审 MED-2 收严：仅 hasFiles=true 时查询——无附件路径不 supersede 任何附件，
                //   若仍查询会把仍处 active 的旧附件误报进日志/响应体的 superseded_attachments（审计失真）。
                //   无附件路径下 supersededAttachments 固定为空数组（初始值）。
                if (hasFiles) {
                    supersededAttachments = await dbAllAsync(
                        `SELECT id, attachment_type, original_name, uploaded_by, uploaded_by_name
                           FROM collab_attachments
                          WHERE collab_request_id = ?
                            AND attachment_type IN ('result_data', 'screenshot')
                            AND status = 'active'`,
                        [id]
                    );
                }

                // supersede 同 type 旧 active
                for (const mf of movedFiles) {
                    await dbRunAsync(
                        `UPDATE collab_attachments
                            SET status='superseded', superseded_at=datetime('now','localtime')
                          WHERE collab_request_id=?
                            AND attachment_type=?
                            AND status='active'`,
                        [id, mf.attachment_type]
                    );
                    // INSERT 新 active 行（v1.72.0 写入 attachment_seq）
                    const relPath = path.relative(path.dirname(COLLAB_UPLOAD_BASE), mf.final_path).replace(/\\/g, '/');
                    await dbRunAsync(
                        `INSERT INTO collab_attachments
                            (collab_request_id, attachment_type, file_name, original_name,
                             uploaded_by, uploaded_by_name, submission_version, status, superseded_at,
                             attachment_seq)
                         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?)`,
                        [id, mf.attachment_type, relPath, mf.original_name,
                         userId, userName, newSubmissionVersion, mf.attachment_seq]
                    );
                }

                // UPDATE collab_requests：EXPORTING → DONE（v1.72.10：exporter 上传即终态，不走 SUBMITTED 验收链路）
                //   业务理由：exporter 角色是"导业务数据"，与 developer 写 SQL 不同，导出结果不需要 admin 二次验收
                //   smoke test：submit-export 本身不触发 smoke（仅 submit endpoint 走 smoke），状态机改造不影响验收流程
                //   sql_validation_status='admin_closed'：与 admin-submit-on-behalf 一致语义（"未走 smoke 验证"）
                //   admin 兜底：若 exporter 上传错误，admin 走 admin-submit-on-behalf 走 DONE→DONE 路径替换文件
                // codex 39 M-5 采纳保留：清 sql_validation_error + validation_started_at（不残留 dev submit 旧校验）
                // 双轨守卫：status=EXPORTING + exporter_user_id=userId + archived 双轨
                // v1.120.0 codex 02 审 MED-1 曾把「真直派 EXPORTING」不变量下沉到无附件路径的 UPDATE WHERE
                //   （assign_mode='admin_direct' + forwarded_to_exporter_at IS NULL）做数据库写点兜底。
                // 【v1.164.2】该条件随守卫②废除一并移除——**不是削弱兜底，是被兜底的不变量本身变了**：
                //   放开后无附件路径的不变量 =「EXPORTING + exporter 本人 + 未归档」，
                //   已被下方 WHERE 的 status/exporter_user_id/archived 三条原样守住（MED-1 要的
                //   「SELECT 与 UPDATE 之间被并发改状态则 changes=0 → 409」保护力度不变）。
                //   若继续保留 assign_mode 条件，normal 单无附件提交会在应用层放行后被 DB 静默拒（changes=0），
                //   即前后端放开而写点没放开的「半放开」不一致态。
                // ∴ 此后有/无附件两条路径的 WHERE 完全一致，不再需要分支变量。
                const exporterDoneStatus = assertSqlValidationStatus('admin_closed'); // C1 G1
                const updResult = await dbRunAsync(
                    `UPDATE collab_requests
                        SET status = 'DONE',
                            export_summary = ?,
                            submitted_at = COALESCE(submitted_at, datetime('now','localtime')),
                            last_submitted_at = datetime('now','localtime'),
                            done_at = datetime('now','localtime'),
                            sql_validation_status = '${exporterDoneStatus}',
                            sql_validation_error = NULL,
                            validation_started_at = NULL,
                            attachment_dir = COALESCE(attachment_dir, ?)
                      WHERE id = ?
                        AND status = 'EXPORTING'
                        AND exporter_user_id = ?
                        AND archived_at IS NULL
                        AND archived_final_at IS NULL`,
                    [exportSummary, attachmentDirName, id, userId]
                );

                if (!updResult || updResult.changes === 0) {
                    await dbRunAsync('ROLLBACK');
                    // 已移动的文件挪 _orphaned/{id}_v{ver}_{ts}/ 避免污染正式目录
                    // v1.120.0 codex 02 审 LOW-1 采纳：与事务异常分支一致，仅 movedFiles.length>0 时调用
                    //   （无附件路径 movedFiles 空，避免空数组调用可能产生的空孤儿目录/无效日志）
                    if (movedFiles.length > 0) {
                        try {
                            await versInternal.moveToOrphaned(
                                movedFiles, id, newSubmissionVersion, COLLAB_UPLOAD_BASE, logger
                            );
                        } catch (_) { /* ignore */ }
                    }
                    return res.status(409).json({
                        error: '协作单状态已变更，请刷新后重试',
                        code: 'CONCURRENT_STATE_CHANGE'
                    });
                }

                // INSERT operation_logs SUBMIT_EXPORT（codex 39 H-2 + L-3 采纳：reason JSON 含完整审计信息）
                // codex 50 M-3 采纳：加 flow='exporter_direct_done' 字段区分 exporter 直闭环 vs admin 兑底，
                //   未来 grep 审计/统计可按 flow 字段精确分流（与 admin-submit-on-behalf flow 字段对应）
                await dbRunAsync(
                    `INSERT INTO collab_operation_logs (collab_request_id, operation_type, operator_id, operator, reason)
                     VALUES (?, 'SUBMIT_EXPORT', ?, ?, ?)`,
                    [id, userId, userName, JSON.stringify({
                        flow: 'exporter_direct_done',
                        exporter_user_id: collab.exporter_user_id,
                        exporter_name: collab.exporter_name,
                        export_summary: exportSummary,
                        has_summary: !!exportSummary,
                        summary_length: exportSummary ? exportSummary.length : 0,
                        // codex 39 H-2 采纳：记录被 supersede 的附件 id/type/original_name + uploaded_by
                        // 用于复盘"谁的交付物被谁覆盖"（含跨人覆盖：dev 提交后 exporter 重交、或 exporter 重传）
                        superseded_attachments: supersededAttachments.map(a => ({
                            id: a.id,
                            attachment_type: a.attachment_type,
                            original_name: a.original_name,
                            uploaded_by: a.uploaded_by,
                            uploaded_by_name: a.uploaded_by_name
                        })),
                        newly_uploaded: movedFiles.map(mf => ({
                            attachment_type: mf.attachment_type,
                            original_name: mf.original_name
                        }))
                    })]
                );

                await dbRunAsync('COMMIT');
            } catch (txErr) {
                try { await dbRunAsync('ROLLBACK'); } catch { /* ignore */ }
                if (movedFiles.length > 0) {
                    try {
                        await versInternal.moveToOrphaned(
                            movedFiles, id, newSubmissionVersion, COLLAB_UPLOAD_BASE, logger
                        );
                    } catch (_) { /* ignore */ }
                }
                logger.error(`[submit-export] 协作单 #${id} DB 事务失败: ${txErr.message}`, txErr);
                return res.status(500).json({ error: '提交失败，请重试', code: 'DB_TRANSACTION_FAILED' });
            }

            // 快照供钉钉副作用使用（commit 后即可读最新状态）
            collabSnapshot = await getCollabWithDbName(id);

            logger.info(`[submit-export] 协作单 #${id} EXPORTING → DONE by ${userName}(exporter id=${userId}) summary_len=${exportSummary ? exportSummary.length : 0} superseded=${supersededAttachments.length} (v1.72.10: skip SUBMITTED for exporter direct closure)`);

            // === 响应（codex 39 L-3 采纳：固定结构供 Commit F 直接消费）===
            res.json({
                success: true,
                current_status: 'DONE',
                export_summary: exportSummary,
                superseded_attachments: supersededAttachments.map(a => ({
                    id: a.id,
                    attachment_type: a.attachment_type,
                    original_name: a.original_name,
                    uploaded_by: a.uploaded_by,
                    uploaded_by_name: a.uploaded_by_name
                }))
            });
        } catch (e) {
            cleanupPending();
            logger.error(`[submit-export] 协作单 #${id} 提交异常: ${e.message}`, e);
            return res.status(500).json({ error: '提交失败，请联系管理员', code: 'SUBMIT_EXPORT_FAILED' });
        } finally {
            if (release) release();
        }

        // === 钉钉副作用（commit 后执行，失败仅记日志不影响业务返回；codex 39 M-3 采纳：dev + admin best-effort）===
        // 注意：response 已经返回给前端，此处异步执行不阻塞前端
        if (!collabSnapshot) return;  // 防御：理论不会发生，已 commit 必有 snapshot
        (async () => {
            try {
                const escape = dingtalkNotify.escapeMarkdown;
                const safeOaNo = escape(collabSnapshot.oa_request_no || '-');
                const safeUserName = escape(userName);
                const rawPreview = exportSummary
                    ? (exportSummary.length > 80 ? exportSummary.slice(0, 80) + '...' : exportSummary)
                    : '（导出人未填写操作概要）';
                const summaryPreview = escape(rawPreview);

                const platformBaseUrl = await readSystemConfig('platform_base_url') || 'http://192.168.1.100:3000';
                const detailUrl = `${platformBaseUrl}/Data_Collab.html?id=${id}`;

                // codex 40 审 S-1 修复：title 也是 markdown 字段，所有动态值用 escape 过的 safeOaNo（沿用 codex 31 审 #7 high 原则）
                // v1.72.10：状态机改 EXPORTING → DONE，文案同步「已提交」→「已完成」
                const title = `[OA-${safeOaNo}] 数据导出人已完成`;
                const markdown = [
                    `### 数据协作单 OA-${safeOaNo}`,
                    '',
                    `- **导出人**:${safeUserName}`,
                    `- **操作概要**:${summaryPreview}`,
                    '',
                    `[👉 查看详情](${detailUrl})`
                ].join('\n');

                // 推 developer（原 dev）
                if (collabSnapshot.developer_id) {
                    const devUser = await dbGetAsync(
                        `SELECT id, display_name, phone, dingtalk_user_id
                           FROM users WHERE id = ? AND status = 'active'`,
                        [collabSnapshot.developer_id]
                    );
                    if (devUser) {
                        const r = await sendCollabDingtalkRaw(id, devUser, title, markdown, { id: userId, name: userName });
                        if (r.ok) {
                            insertCollabLog(id, 'NOTIFY_DEV_EXPORT_SUBMIT', userId, userName, null);
                        } else {
                            logger.warn(`[submit-export-notify] 协作单 #${id} 通知 dev 失败：${r.body && r.body.error}（reason=${r.body && r.body.reason}）`);
                        }
                    } else {
                        logger.info(`[submit-export-notify] 协作单 #${id} 无可通知的 dev（用户不存在或停用）`);
                    }
                }

                // 推 admin（best-effort，复用 POST /submit 的"取最早 active admin"模式）
                // v1.78.1：总开关默认关——导出人提交后不再被动通知 admin（dev 通知不受影响，上方照常发）
                if (!(await isNotifyAdminOnSubmitEnabled())) {
                    logger.info(`[submit-export-notify] 协作单 #${id} admin 通知已被开关关闭（collab_notify_admin_on_submit≠on），跳过（dev 通知不受影响）`);
                } else {
                    const adminUser = await dbGetAsync(
                        `SELECT id, display_name, phone, dingtalk_user_id
                           FROM users
                          WHERE role = 'admin' AND status = 'active' AND phone IS NOT NULL AND phone != ''
                          ORDER BY created_at ASC LIMIT 1`
                    );
                    if (adminUser) {
                        const r = await sendCollabDingtalkRaw(id, adminUser, title, markdown, { id: userId, name: userName });
                        if (r.ok) {
                            insertCollabLog(id, 'NOTIFY_ADMIN_EXPORT_SUBMIT', userId, userName, null);
                        } else {
                            logger.warn(`[submit-export-notify] 协作单 #${id} 通知 admin 失败：${r.body && r.body.error}（reason=${r.body && r.body.reason}）`);
                        }
                    } else {
                        logger.info(`[submit-export-notify] 协作单 #${id} 无可通知的 admin（无手机号或全停用）`);
                    }
                }
            } catch (e) {
                logger.warn(`[submit-export-notify] 协作单 #${id} 钉钉触发异常：${e.message}`);
            }
        })();
    }
);

// 导出人通知业务方 + 发数据（2026-05-29 方案 v1.1；2026-06-09 收件人修复 codex 78）
//   exporter 交付 DONE 后，手动点按钮 → 钉钉发 Excel 文件 + 完成通知 + 跟踪业务方已读
//   三步：① media/upload 拿 media_id ② sampleFile 发文件 ③ sampleMarkdown 发完成通知（先文件后文字）
//   全三步成功才落 done_*；任一步失败返 success:false（codex 52 H-1/M-6：失败不伪装成功，"不阻断"只指不回滚 DONE）
//   收件人 = 业务方负责人（requester_phone 反查钉钉 userid，对齐 Issue 范式；原 contact_person_id 路径
//     在 admin 直派单 =0 必失败，且对接人本就不是数据接收方——生产 #9 触发修复）
//   范围 = DONE + 有效 exporter + 唯一 active result_data（normal forward / admin_direct 都支持，
//     不再限定 assign_mode；纯 developer SQL 路径无 exporter 无 result_data 天然进不来）
router.post('/api/collab/requests/:id/notify-requester-done', authenticateToken, async (req, res) => {
    const idStr = req.params.id;
    const userId = Number(req.user.id);
    const userName = req.user.display_name || req.user.username || `user#${userId}`;
    const isAdmin = req.user.role === 'admin';

    // === 前置：id 校验 ===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    try {
        // === 取协作单（2026-06-09 收件人修复 codex 78：收件人=业务方负责人 requester_name/requester_phone，
        //     不再是 contact_person——对接人只是内部流转角色，业务方负责人才是数据要发给的人）===
        const collab = await dbGetAsync(
            `SELECT id, status, assign_mode, exporter_user_id, exporter_name,
                    created_by, created_by_name,
                    requester_name, requester_phone, oa_request_no, description,
                    done_notify_message_key, done_notified_at
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) return res.status(404).json({ error: '协作单不存在', code: 'NOT_FOUND' });

        // === codex 55 M-1：exporter_user_id 用正整数语义（0 是占位无效值，对齐现有可见性判断 L10371）===
        const exporterId = Number(collab.exporter_user_id);
        const hasValidExporter = Number.isSafeInteger(exporterId) && exporterId > 0;

        // === H-2 权限守卫（可执行条件）：admin / 本单 exporter / 本单创建人（v1.77.0 统一放行）===
        //   v1.77.0：创建人是协作单 owner，对"数据是否送达业务方"负责——两条交付路径（exporter 交付 /
        //   developer 提交）都放行创建人，不按路径切权限
        if (!isAdmin) {
            const isOwnExporter = hasValidExporter && exporterId === userId;
            const isCreator = Number(collab.created_by) === userId;
            if (!isOwnExporter && !isCreator) {
                return res.status(403).json({ error: '仅本单数据导出人、创建人或管理员可通知', code: 'NOT_AUTHORIZED_TO_NOTIFY' });
            }
        }

        // === 范围守卫（v1.77.0 路径分流）：DONE + 唯一 active result_data 才可发（下游 ①M-4 兜底）。
        //   两条交付路径统一支持：
        //   - exporter 交付路径：normal forward / admin_direct 单 submit-export 产生 result_data（v1.76.1 原范围）
        //   - developer 交付路径（v1.77.0 新增）：开发 /submit 同样产生 active result_data（groupUploadedDeliveryFiles
        //     ≥1rd+≥1rs，M2 起支持各 ≤5），smoke 过 → DONE。⚠️ 修正 v1.76.1 注释错误："纯 developer 路径无 result_data"不成立，
        //     当时真正拦住它的只是下面已删除的 hasValidExporter 409（codex 79 H-1，本版业务驱动放开）
        //   delivery_path 仅用于留痕审计；卡片署名 = 发送人（与路径无关）
        if (collab.status !== 'DONE') {
            return res.status(409).json({ error: `仅 DONE 状态可通知，当前：${collab.status}`, code: 'INVALID_STATE_FOR_NOTIFY' });
        }
        const deliveryPath = hasValidExporter ? 'exporter' : 'developer';

        // === 收件人前置校验（codex 78 H-1 fail-fast）：业务方负责人手机号为空 → 400，不必走附件/钉钉 ===
        const requesterPhone = String(collab.requester_phone || '').trim();
        if (!requesterPhone) {
            return res.status(400).json({ error: '业务方负责人手机号为空，无法发送（请先在协作单补填手机号）', code: 'REQUESTER_PHONE_EMPTY' });
        }

        // === ① M-4：取 result_data active 唯一附件（0/多个明确报错，不随机取）===
        //   codex 84 M-1：status 列是 ALTER 后加可空无 DEFAULT——D1/D2 时代老附件 status=NULL 实为可用，
        //   NULL 兼容与前端渲染（a.status==='active' || !a.status）及 recordQuality 模板查询同源；
        //   ⚠️ M2 多文件（2026-06-28）：开发 /submit 起 result_data 可合法 ≤5 个 → 此处会命中 >1。
        //   现状刻意**保持拦截**（不静默取首避免给业务方发不完整数据；钉钉文件消息单次仅 1 个）；
        //   多数据文件"通知业务方"的产品口径（发全部/发首份/拆单）待示例用户A拍板，记 backlog。
        //   仅订正了 >1 的对外文案（原"请联系管理员修复"误把 M2 合法状态报成数据损坏）；code 保持兼容既有 e2e。
        const atts = await dbAllAsync(
            `SELECT id, file_name, original_name FROM collab_attachments
              WHERE collab_request_id = ? AND attachment_type = 'result_data'
                AND (status = 'active' OR status IS NULL)`,
            [id]
        );
        if (atts.length === 0) return res.status(409).json({ error: '无有效数据文件', code: 'RESULT_DATA_MISSING' });
        if (atts.length > 1) return res.status(409).json({ error: '本单含多个数据文件，钉钉文件消息单次仅支持发送 1 个，请线下转达或拆分单据后再发', code: 'RESULT_DATA_AMBIGUOUS' });
        const att = atts[0];

        // === M-2（codex 54）：本需求只发 xlsx，断言扩展名（submit-export 已限定 .xlsx/.xls，此处兜底）===
        const lowerName = String(att.original_name || att.file_name || '').toLowerCase();
        if (!lowerName.endsWith('.xlsx') && !lowerName.endsWith('.xls')) {
            return res.status(409).json({ error: '数据文件不是 .xlsx/.xls，无法作为文件消息发送', code: 'RESULT_DATA_NOT_XLSX' });
        }

        // === ② M-5：拼物理路径 + ensureInsideRoot 校验（root 与 submit-export 落库一致）===
        //   submit-export 落库：file_name = path.relative(path.dirname(COLLAB_UPLOAD_BASE), finalPath)
        //   故 storageRoot = path.dirname(COLLAB_UPLOAD_BASE)，拼接 root 与校验 root 统一
        const versInternal = collabVersioning._internal;
        const storageRoot = path.dirname(COLLAB_UPLOAD_BASE);
        const physicalPath = path.join(storageRoot, att.file_name);
        const rootCheck = versInternal.ensureInsideRoot(physicalPath, storageRoot);
        if (!rootCheck.ok) return res.status(400).json({ error: '附件路径校验失败', code: 'PATH_VIOLATION' });
        if (!fs.existsSync(physicalPath)) return res.status(409).json({ error: '数据文件物理缺失', code: 'RESULT_DATA_FILE_MISSING' });

        // === 取凭证 + token ===
        const [appKey, appSecret, robotCode] = await Promise.all(
            ['dingtalk_app_key', 'dingtalk_app_secret', 'dingtalk_robot_code'].map(readSystemConfig)
        );
        if (!appKey || !appSecret || !robotCode) {
            return res.status(500).json({ error: '钉钉配置未填写', code: 'DINGTALK_NOT_CONFIGURED' });
        }
        let token;
        try {
            token = await dingtalkNotify.getAccessToken(appKey, appSecret);
        } catch (err) {
            const cls = dingtalkNotify.classifyError(err);
            return res.status(502).json({ success: false, error: cls.hint, code: 'DINGTALK_TOKEN_FAILED', reason: cls.reason });
        }

        // === 收件人反查（2026-06-09 codex 78）：requester_phone → 企业钉钉 userid，对齐 Issue 范式 ===
        //   HTTP 分层（codex 78 H-1）：查不到人（业务输入问题）→ 400；token/network/钉钉服务异常 → 502 + reason。
        //   token_expired 不重试（对齐本 endpoint M-6 既有策略，codex 78 M-4）。
        //   codex 79 M-1：502 固定文案 + reason，不拼上游 hint（钉钉 errmsg 可能回显手机号）。
        const resolved = await dingtalkNotify.resolveRequesterDingUserId(token, requesterPhone);
        if (!resolved.ok) {
            if (resolved.reason === 'requester_invalid') {
                return res.status(400).json({ error: '业务方手机号查不到企业钉钉号（非企业成员/未绑定/离职），请线下转达数据', code: 'REQUESTER_INVALID', reason: resolved.reason });
            }
            // requester_phone_empty 已前置判过，到这里只剩服务类异常（token_expired/network/server_5xx/...）
            return res.status(502).json({ success: false, error: '业务方钉钉号查询失败，请稍后重试或联系管理员', code: 'REQUESTER_LOOKUP_FAILED', reason: resolved.reason });
        }
        const requesterDingUserId = resolved.userid;

        const userIds = [requesterDingUserId];
        const sendFileName = att.original_name || path.basename(att.file_name);

        // === H-1 三步：先文件后文字，逐步记结果（M-6：token 过期不自动重试，失败返 partial_failure 用户重点）===
        //   M-2/M-4：成功判断 = errcode OK 且 invalidStaffIdList 空（markdown 额外要 processQueryKey 非空）
        const steps = { media_upload: false, file_send: false, markdown_send: false };
        let mediaId = null, mdResp = null, failedStep = null, errDetail = null;

        // codex 55 L-1：先校验 resp 对象形态，避免非对象响应抛 TypeError 被归为泛网络错误
        const dingtalkSendOk = (resp) =>
            resp && typeof resp === 'object'
            && (!resp.errcode || resp.errcode === 0)
            && (!Array.isArray(resp.invalidStaffIdList) || resp.invalidStaffIdList.length === 0);

        try {
            const buffer = fs.readFileSync(physicalPath);
            // ① upload
            mediaId = await dingtalkNotify.uploadMedia(token, sendFileName, buffer);
            steps.media_upload = true;
            // ② 发文件（M-2：errcode + invalidStaffIdList 双判）
            const fileResp = await dingtalkNotify.sendFileToUser(token, robotCode, userIds, mediaId, sendFileName);
            if (!dingtalkSendOk(fileResp)) {
                throw Object.assign(new Error('sampleFile 发送未成功'), { dingtalkResp: fileResp, step: 'file_send' });
            }
            steps.file_send = true;
            // ③ 发完成通知文字（收尾确认）
            //   v1.77.0：卡片联系人 = 单据发送人（本次操作人），非 exporter_name——业务方有疑问找发数据的人
            const card = dingtalkNotify.buildRequesterDoneCard({
                oaRequestNo: collab.oa_request_no,
                description: collab.description,
                senderName: userName
            });
            mdResp = await dingtalkNotify.sendMarkdownToUser(token, robotCode, userIds, card.title, card.text);
            // M-4：markdown 成功条件加 processQueryKey 非空（否则已读永远查不到 → 视为失败不落 done_*）
            if (!dingtalkSendOk(mdResp) || !mdResp.processQueryKey) {
                throw Object.assign(new Error('markdown 未成功或缺 processQueryKey'), { dingtalkResp: mdResp, step: 'markdown_send' });
            }
            steps.markdown_send = true;
        } catch (e) {
            failedStep = e.step || (!steps.media_upload ? 'media_upload' : !steps.file_send ? 'file_send' : 'markdown_send');
            errDetail = dingtalkNotify.classifyError(e.dingtalkResp || e);
        }

        const allOk = steps.media_upload && steps.file_send && steps.markdown_send;

        // === H-1 全成才落 done_*（M-1 存 markdown 的 processQueryKey）+ 清 done_read_at（重发清）===
        //   codex 55 M-2：三步全发成功但 UPDATE 失败是"已发送但未落库"的反向不一致——
        //   此时钉钉已真发出，绝不能让用户以为失败去重发（会重复发文件）。独立 catch + 专门错误码告知。
        let dbUpdateFailed = false;
        if (allOk) {
            try {
                await dbRunAsync(
                    `UPDATE collab_requests
                        SET done_notified_at = datetime('now','localtime'),
                            done_notify_message_key = ?,
                            done_read_at = NULL
                      WHERE id = ?`,
                    [mdResp.processQueryKey, id]   // markdown_send=true 已保证 processQueryKey 非空
                );
            } catch (dbErr) {
                dbUpdateFailed = true;
                logger.error(`[notify-requester-done] 协作单 #${id} 钉钉已全发成功但 done_* 落库失败: ${dbErr.message}（key=${mdResp.processQueryKey}）`, dbErr);
            }
        }

        // === 留痕（复用 insertCollabLog，rec 4 结构化 detail；失败不阻断 = insertCollabLog fire-and-forget）===
        //   codex 55 M-3：记 previous_done_notify_message_key，重发覆盖时可追溯
        //   2026-06-09 codex 78：收件人改业务方负责人——记反查到的 userid，不落明文手机号（M-2 隐私）
        insertCollabLog(id, 'NOTIFY_REQUESTER_DONE', userId, userName, JSON.stringify({
            all_ok: allOk,
            db_update_failed: dbUpdateFailed,
            failed_step: failedStep,
            steps,
            media_id: mediaId,
            attachment_id: att.id,
            recipient_source: 'requester_phone',
            requester_userid: requesterDingUserId,
            requester_name: collab.requester_name || null,
            assign_mode: collab.assign_mode,
            delivery_path: deliveryPath,   // v1.77.0：按 exporter_user_id>0 推断的交付归类（exporter=导出人交付 / developer=开发提交交付），非精确提交来源（codex 84 L-1）
            markdown_key: allOk ? mdResp.processQueryKey : null,
            previous_done_notify_message_key: collab.done_notify_message_key || null,
            previous_done_notified_at: collab.done_notified_at || null,
            dingtalk_errcode: errDetail ? errDetail.errcode : null,
            dingtalk_errmsg: errDetail ? errDetail.errmsg : null
        }));

        // === M-2：三步全成但落库失败 → 钉钉已发出，告知"已发送但状态未保存，勿重发"===
        if (allOk && dbUpdateFailed) {
            return res.status(200).json({
                success: false,
                code: 'NOTIFY_SENT_BUT_DB_UPDATE_FAILED',
                message: '通知与数据已发送给业务方，但完成状态保存失败，请勿重发，已记录待管理员补录',
                steps
            });
        }

        // === M-6：发送失败如实返 success:false（不伪装成功；DONE 状态不回滚）===
        if (!allOk) {
            logger.warn(`[notify-requester-done] 协作单 #${id} 通知部分失败 failed_step=${failedStep} by ${userName}`);
            return res.status(200).json({
                success: false,
                code: 'NOTIFY_PARTIAL_FAILURE',
                failed_step: failedStep,
                message: '通知/发送未完成，请重试或线下联系业务方',
                steps
            });
        }

        logger.info(`[notify-requester-done] 协作单 #${id} 已通知业务方负责人(requester_userid=${requesterDingUserId}) + 发数据 by ${userName}`);
        return res.json({ success: true, done_notified_at_set: true, steps });
    } catch (e) {
        logger.error(`[notify-requester-done] 协作单 #${idStr} 异常: ${e.message}`, e);
        return res.status(500).json({ success: false, error: '通知失败，请联系管理员', code: 'NOTIFY_REQUESTER_DONE_FAILED' });
    }
});

router.post('/api/collab/requests/:id/bypass', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = req.user.id;
    const userName = req.user.username || req.user.display_name || `user#${userId}`;

    // === 前置校验：id 严格正则 + Number.isSafeInteger 防精度丢失（codex 15 审 #2）===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // === 前置校验：bypass_reason 类型 + trim 后长度（codex 14 #4）===
    const rawReason = req.body && req.body.bypass_reason;
    if (typeof rawReason !== 'string') {
        return res.status(400).json({
            error: 'bypass_reason 必须是字符串',
            code: 'INVALID_REASON',
        });
    }
    const reason = rawReason.trim();
    if (reason.length < 10) {
        return res.status(400).json({
            error: '旁路原因必须不少于 10 个字符',
            code: 'BYPASS_REASON_TOO_SHORT',
        });
    }
    if (reason.length > 500) {
        return res.status(400).json({
            error: '旁路原因不能超过 500 个字符',
            code: 'BYPASS_REASON_TOO_LONG',
        });
    }

    try {
        // === 前置 SELECT：协作单存在 + 三重状态守卫（友好错误信息）===
        // v1.70.3 codex 29 审 #1：加 archived_at 字段查询 + 守卫（业务需求 admin 现可在任何状态作废，
        //   理论上 SUBMITTED+作废后再 bypass 流程几乎不会触发，但加守卫防御）
        const collab = await dbGetAsync(
            `SELECT id, status, sql_validation_status, archived_at
               FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在' });
        }
        if (collab.archived_at) {
            return res.status(409).json({
                error: '协作单已作废，不允许旁路',
                code: 'SOFT_ARCHIVED_PROTECTED',
            });
        }
        if (collab.status !== 'SUBMITTED' || collab.sql_validation_status !== 'failed') {
            return res.status(409).json({
                error: `当前状态 ${collab.status}/${collab.sql_validation_status || 'NULL'} 不允许旁路（仅 SUBMITTED + failed 可旁路）`,
                code: 'INVALID_STATE',
                current_status: collab.status,
                current_sql_validation_status: collab.sql_validation_status,
            });
        }

        // === 条件 UPDATE：兜底并发（防 SELECT 后 UPDATE 前状态被改）===
        // 方案 §6.5.2 字段集 + codex 14 #6 不写 sql_validated_at
        const bypassedStatus = assertSqlValidationStatus('bypassed'); // C1 G1
        const result = await dbRunAsync(
            `UPDATE collab_requests SET
                status = 'DONE',
                sql_validation_status = '${bypassedStatus}',
                bypass_validation = 1,
                bypass_reason = ?,
                bypass_by = ?,
                bypass_by_name = ?,
                done_at = datetime('now','localtime')
              WHERE id = ?
                AND status = 'SUBMITTED'
                AND sql_validation_status = 'failed'
                AND archived_at IS NULL`,
            [reason, userId, userName, id]
        );

        if (!result || result.changes === 0) {
            // 并发漂移：SELECT 后状态被其他流程改动（如开发重新提交且 smoke test 通过）
            return res.status(409).json({
                error: '协作单状态已变化，请刷新后重试',
                code: 'STATE_CHANGED',
            });
        }

        // === BYPASS 审计日志（best-effort，方案 §6.5.2 + codex 14 #3 决策 B）===
        // 跟 submit/notify endpoint 风格一致；DB 写本地 SQLite + 内网 4-5 用户，
        // 主表 UPDATE 已成功后日志 INSERT 失败概率近乎 0；失败时 logger.error 留痕
        insertCollabLog(id, 'BYPASS', userId, userName, reason);

        return res.json({
            message: '旁路放行成功',
            current_status: 'DONE',
            sql_validation_status: 'bypassed',
        });
    } catch (e) {
        // 顶层兜底：错误信息仅写日志，不返前端（沿用 submit endpoint #5 风格）
        // codex 15 审 #1：500 兜底补 code（4xx 业务分支已带 code，5xx 也带 code 让前端可识别）
        logger.error(`[collab-bypass] 协作单 #${id} 旁路异常: ${e.message}`, e);
        return res.status(500).json({ error: '旁路失败，请联系管理员', code: 'BYPASS_FAILED' });
    }
});

// =============================================================================
// 4b'. admin-fix endpoint（v1.70.0 Step 3，方案 §3-A）
// =============================================================================
//
// 触发场景：v2.0 上线后业务 5/21 OA-364265 暴露的"admin 创建协作单时录错目标库
// → 开发上传 SQL 被 smoke test 拦 → admin 无兜底通道改字段让开发重传"
//
// 设计要点（quality_first A1-A7 grep 真相事实）：
//   - requireAdmin（不是 requireRole(['admin'])，项目实际中间件）
//   - users WHERE status = 'active'（不抽 isActiveUserWhere helper，server.js 0 处 is_active 用法）
//   - v1.70.0 范围剥离 v1.71.0：不含 exporter_id 字段 + EXPORTING 状态（5/22 拍板 γ 砍掉 v1.71.0 推后）
//   - FIELD_STATUS_MATRIX 在 admin-fix + GET allowed-fields 两 endpoint 内分别定义（不抽顶层常量，符合方案 v1.2 + 不引入跨函数依赖）
//
// 字段级状态准入矩阵（v1.70.0 范围）：
//   target_db_connection_id / description / oa_request_no / contact_person_id：PENDING_ASSIGN / PENDING / SUBMITTED 可改
//   developer_id：PENDING / SUBMITTED 可改（PENDING_ASSIGN 还没指派开发，改 developer 走 assign endpoint）
//
// 终态保护：DONE / ARCHIVED / archived_at NOT NULL 全部拒
//
// 业务校验：
//   - oa_request_no 唯一性（排除自身）
//   - target_db_connection_id 在 db_connections 表中 connection_type='source' + type IN sqlserver/mysql
//   - 人员字段 ID > 0 + users 表 status='active'
//
// 审计：insertCollabLog operation_type='ADMIN_FIX' + reason=JSON(changes / old / reason / cleared_sql_error)
router.post('/api/collab/requests/:id/admin-fix', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = req.user.id;
    const userName = req.user.username || req.user.display_name || `user#${userId}`;

    // === 前置校验：id 严格正则 + Number.isSafeInteger（沿用 bypass endpoint 风格）===
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // === 入参解析 ===
    const { changes = {}, reason: rawReason, clear_sql_validation_error: clearFlagRaw } = (req.body || {});

    // codex 26 审 #4：reason 必填 + 类型早校验（防止无 reason 写操作），但长度校验推后到业务校验前
    // 这样字段白名单 / 终态保护 / 状态准入等关键错误优先暴露，不被 REASON_TOO_SHORT 遮蔽
    if (typeof rawReason !== 'string') {
        return res.status(400).json({ error: '修正原因必填且必须是字符串', code: 'REASON_REQUIRED' });
    }
    const reason = rawReason.trim();

    // codex 26 审 #7：clear_sql_validation_error 入参类型校验
    // 只接受 undefined / boolean；其他类型如 'false' 字符串、数字会被拒
    if (clearFlagRaw !== undefined && typeof clearFlagRaw !== 'boolean') {
        return res.status(400).json({
            error: 'clear_sql_validation_error 必须是布尔值（true/false）或省略',
            code: 'FIELD_VALIDATION_FAILED',
        });
    }
    const clear_sql_validation_error = clearFlagRaw !== false; // undefined / true → true；显式 false → false

    if (!changes || typeof changes !== 'object' || Object.keys(changes).length === 0) {
        return res.status(400).json({ error: '必须指定至少一个要修改的字段', code: 'NO_CHANGES' });
    }

    // === 字段约束（codex 二审 #7：人员字段 min:1，不允许 0）===
    const FIELD_CONSTRAINTS = {
        'target_db_connection_id': { type: 'integer', min: 1 },
        'description': { type: 'string', maxLength: 2000, trim: true },
        'oa_request_no': { type: 'string', maxLength: 100, trim: true, pattern: /^[A-Za-z0-9-]+$/ },
        'contact_person_id': { type: 'integer', min: 1 },
        'developer_id': { type: 'integer', min: 1 },
        // v1.78.0：截止时间可改（deadline 是 DATETIME NOT NULL，不允许清空）
        'deadline': { type: 'datetime' },
    };
    function validateField(field, value, constraint) {
        if (constraint.type === 'integer') {
            if (!Number.isInteger(value)) return `字段 ${field} 必须是整数`;
            if (constraint.min !== undefined && value < constraint.min) {
                return `字段 ${field} 不能小于 ${constraint.min}（人员字段不可清空）`;
            }
        }
        if (constraint.type === 'datetime') {
            // v1.78.0：deadline 是 DATETIME NOT NULL，必须非空字符串
            if (typeof value !== 'string') return `字段 ${field} 必须是字符串（日期时间）`;
            const v = value.trim();
            if (v.length === 0) return `字段 ${field} 不能为空（截止时间必填）`;
            // 接受 'YYYY-MM-DD HH:mm' 或 'YYYY-MM-DDTHH:mm'，秒可选
            if (!/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}(:\d{2})?$/.test(v)) {
                return `字段 ${field} 格式必须是 YYYY-MM-DD HH:mm（或带秒）`;
            }
            // 格式对但日期非法（如 2026-13-45）也要拦：用各分量逐一核对避免时区/兜底解析放行
            const m = v.match(/^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/);
            const [Y, Mo, D, H, Mi, S] = [m[1], m[2], m[3], m[4], m[5], m[6] || '00'].map(Number);
            const dt = new Date(Y, Mo - 1, D, H, Mi, S);
            if (dt.getFullYear() !== Y || dt.getMonth() !== Mo - 1 || dt.getDate() !== D
                || dt.getHours() !== H || dt.getMinutes() !== Mi || dt.getSeconds() !== S) {
                return `字段 ${field} 不是合法的日期时间`;
            }
        }
        if (constraint.type === 'string') {
            if (typeof value !== 'string') return `字段 ${field} 必须是字符串`;
            const v = constraint.trim ? value.trim() : value;
            if (constraint.minLength !== undefined && v.length < constraint.minLength) {
                return `字段 ${field} 长度不能少于 ${constraint.minLength}`;
            }
            if (constraint.maxLength !== undefined && v.length > constraint.maxLength) {
                return `字段 ${field} 长度不能超过 ${constraint.maxLength}`;
            }
            if (constraint.pattern && !constraint.pattern.test(v)) {
                return `字段 ${field} 格式不符合要求`;
            }
        }
        return null;
    }
    // v1.78.0 codex 审 low-2：deadline 归一化为 DB 格式 'YYYY-MM-DD HH:mm:ss'
    // UPDATE 拼接与审计日志 newValues 共用此函数，避免"日志记 T 分隔/无秒、DB 存空格/带秒"的不一致
    function normalizeDeadlineForDb(raw) {
        let dv = String(raw).trim().replace('T', ' ');
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/.test(dv)) dv += ':00'; // 补秒
        return dv;
    }

    // === 字段值类型校验 ===
    const validationErrors = [];
    for (const [field, newVal] of Object.entries(changes)) {
        const constraint = FIELD_CONSTRAINTS[field];
        if (constraint) {
            const err = validateField(field, newVal, constraint);
            if (err) validationErrors.push(err);
        }
    }
    if (validationErrors.length > 0) {
        return res.status(400).json({
            error: '字段校验失败',
            detail: validationErrors,
            code: 'FIELD_VALIDATION_FAILED',
        });
    }

    // === 白名单字段校验（拒绝未声明字段，防止改 status / submission_version 等）===
    const ALLOWED_FIELDS = Object.keys(FIELD_CONSTRAINTS);
    const invalidFields = Object.keys(changes).filter(f => !ALLOWED_FIELDS.includes(f));
    if (invalidFields.length > 0) {
        return res.status(400).json({
            error: `字段不可改：${invalidFields.join(', ')}`,
            code: 'FIELD_NOT_ALLOWED',
            allowed_fields: ALLOWED_FIELDS,
        });
    }

    try {
        // === 查协作单 ===
        const collab = await dbGetAsync(`SELECT * FROM collab_requests WHERE id = ?`, [id]);
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在' });
        }

        // === 终态保护（v1.70.0 Step 1 helper 复用）===
        if (collab.status === 'DONE') {
            return res.status(409).json({ error: 'DONE 状态不允许 admin-fix（终态保护）', code: 'TERMINAL_STATE_PROTECTED' });
        }
        if (collabSubmitHelpers.isFinalArchived(collab)) {
            return res.status(409).json({ error: '已归档协作单严格不允许修改', code: 'ARCHIVED_PROTECTED' });
        }
        if (collabSubmitHelpers.isSoftArchived(collab)) {
            return res.status(409).json({ error: '已作废协作单不允许修改', code: 'SOFT_ARCHIVED_PROTECTED' });
        }

        // === 字段级状态准入矩阵（v1.70.0 范围 — 不含 v1.71.0 的 exporter_id / EXPORTING）===
        const FIELD_STATUS_MATRIX = {
            'target_db_connection_id': ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
            'description':             ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
            'oa_request_no':           ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
            'contact_person_id':       ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
            'developer_id':            ['PENDING', 'SUBMITTED'],
            'deadline':                ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'], // v1.78.0：截止时间，同 description 档（最宽组）
        };
        for (const field of Object.keys(changes)) {
            const allowedStatuses = FIELD_STATUS_MATRIX[field];
            if (!allowedStatuses.includes(collab.status)) {
                return res.status(409).json({
                    error: `字段 ${field} 在状态 ${collab.status} 下不可改（仅 ${allowedStatuses.join('/')} 可改）`,
                    code: 'FIELD_STATUS_NOT_ALLOWED',
                    field,
                    current_status: collab.status,
                    allowed_statuses: allowedStatuses,
                });
            }
        }

        // codex 26 审 #4：reason 长度校验推到这里（字段白名单 / 终态保护 / 状态准入之后，业务校验之前）
        // 让 admin 救火时优先看到"这个字段/状态不能改"的关键错误，不被 reason 长度问题遮蔽
        if (reason.length < 10) {
            return res.status(400).json({ error: '修正原因必须不少于 10 个字符', code: 'REASON_TOO_SHORT' });
        }
        if (reason.length > 500) {
            return res.status(400).json({ error: '修正原因不能超过 500 个字符', code: 'REASON_TOO_LONG' });
        }

        // === 业务层校验（oa_request_no 唯一性 / target_db 存在 / 人员存在且 active）===
        // codex 26 审 #6：userLookup 缓存人员字段查询结果，避免拼 UPDATE 时二次查 users
        const businessErrors = [];
        const oldValues = {};
        const newValues = {};
        const userLookup = {}; // field → { id, display_name }
        for (const [field, newVal] of Object.entries(changes)) {
            oldValues[field] = collab[field];
            // v1.78.0 codex 审 low-2：审计日志 newValues 记实际落库值（deadline 归一化后），与 DB 一致
            newValues[field] = (field === 'deadline') ? normalizeDeadlineForDb(newVal) : newVal;

            if (field === 'oa_request_no') {
                // v1.99.0：OA 规范化回带前缀 OA-xxx（与建单/PUT 一致）；唯一性按规范化值比对，落库也用规范化值
                const canonicalOa = canonicalizeCollabOa(newVal);
                if (!canonicalOa) businessErrors.push('OA 流程号不能为空');
                newValues[field] = canonicalOa;
                const exists = await dbGetAsync(
                    `SELECT id FROM collab_requests WHERE oa_request_no = ? AND id <> ?`,
                    [canonicalOa, id]
                );
                if (exists) businessErrors.push(`OA 号 ${canonicalOa} 已存在（协作单 #${exists.id}）`);
            }
            if (field === 'target_db_connection_id') {
                // 数据协作接入外部源（v1.6 方案 §3.7 E）：同 /source、/lookup 改用 externalSourceSqlFilter()
                const adminFixConnFilter = externalSourceSqlFilter();
                const conn = await dbGetAsync(
                    `SELECT id, type FROM db_connections WHERE id = ? AND connection_type='source' AND ${adminFixConnFilter.sql}`,
                    [newVal, ...adminFixConnFilter.params]
                );
                if (!conn) businessErrors.push(`目标库 ID ${newVal} 不存在或不可用`);
            }
            if (field === 'contact_person_id' || field === 'developer_id') {
                const user = await dbGetAsync(
                    `SELECT id, display_name FROM users WHERE id = ? AND status = 'active'`,
                    [newVal]
                );
                if (!user) businessErrors.push(`用户 ID ${newVal} 不存在或已停用（字段 ${field}）`);
                else userLookup[field] = user;
            }
        }
        if (businessErrors.length > 0) {
            return res.status(400).json({
                error: '字段业务校验失败',
                detail: businessErrors,
                code: 'BUSINESS_VALIDATION_FAILED',
            });
        }

        // === 拼接 UPDATE 语句（联动 *_name 字段同步刷新，codex 26 审 #6 复用 userLookup）===
        const setClauses = [];
        const setParams = [];
        for (const [field, newVal] of Object.entries(changes)) {
            setClauses.push(`${field} = ?`);
            // v1.78.0：deadline 归一化为 DB 格式（codex 审 low-2 抽 normalizeDeadlineForDb，与审计日志同源）
            setParams.push(field === 'deadline' ? normalizeDeadlineForDb(newVal) : (field === 'oa_request_no' ? newValues[field] : newVal));

            if (field === 'contact_person_id') {
                setClauses.push(`contact_person_name = ?`);
                setParams.push(userLookup[field] ? userLookup[field].display_name : null);
            }
            if (field === 'developer_id') {
                setClauses.push(`developer_name = ?`);
                setParams.push(userLookup[field] ? userLookup[field].display_name : null);
            }
        }

        // codex 26 审 #1：清空 sql_validation_error / sql_validation_status（基于两个字段任一存在）
        // 旧逻辑只看 sql_validation_error → 若历史数据 sql_validation_status='failed' 但 error 为空（或只需清状态的场景），
        // admin-fix 返成功但 status 仍卡 → 开发不能重传
        const clearedSqlValidation = clear_sql_validation_error
            && (collab.sql_validation_error != null || collab.sql_validation_status != null);
        if (clearedSqlValidation) {
            setClauses.push(`sql_validation_error = NULL`);
            // 数据协作接入外部源（v1.6 方案 §3.5 D）：清错不清态。
            //   〔R2 返工·主会话预筛·2026-09-02，纠正原措辞的绝对化表述〕本分支只管
            //   admin-fix 这一个入口——admin-fix 定位是"字段订正"（改个人员/描述/连接配置等，
            //   顺手把挂着的 error 文本擦掉），不是"重新提交"。真要让协作单重走一轮校验，走的是
            //   return-quality（server.js:18267 clearFields 清 done_at/sql_validated_at/
            //   sql_validation_status/sql_validation_error 全部四列回 PENDING，开发重新提交后
            //   external 源仍会再次落回 external_skipped——G2 H7 已断言这条"清掉重试"路径确实
            //   存在且工作正常）。原措辞"不存在清掉重试语义、平台永远无法连接外部库"是把
            //   admin-fix 一个入口的行为泛化成了平台级绝对声明，被 return-quality 的既有契约
            //   证伪，特此更正为限定到本入口的表述。
            //   admin-fix 场景下只清 sql_validation_error（万一历史脏数据上面挂了个 error
            //   文本），sql_validation_status 与 sql_validated_at 一律保留（后者本来就不在这个
            //   if 分支的清空范围内，天然保留）——字段订正不该顺带把校验终态一起抹掉。
            //   〔D24 拍板〕本分支目前是纵深防御：上方 19366-19368 对 status==='DONE' 恒 409
            //   TERMINAL_STATE_PROTECTED——external_skipped 恒伴随 status='DONE'（B 段
            //   activateNewVersion 的 UPDATE 把 status/sql_validation_status 同一事务写入），当前
            //   请求根本到不了这里（DONE 已被上面的终态保护拦截）。若日后放开 DONE 闸（如允许
            //   admin 在 DONE 态修正个别字段），此处语义已经正确，不需要再补。
            if (collab.sql_validation_status !== 'external_skipped') {
                assertSqlValidationStatus(null, { allowNull: true }); // C1 G1：清空路径同样经断言
                setClauses.push(`sql_validation_status = NULL`);
            }
        }

        // codex 26 审 #3：UPDATE WHERE 加状态守卫，防 SELECT 后协作单被改成 DONE / ARCHIVED 的并发竞态
        // 复用 v1.69.0 钉钉建群 endpoint 已建立的"条件 UPDATE + result.changes 检查"模式
        setParams.push(id, collab.status);
        const result = await dbRunAsync(
            `UPDATE collab_requests SET ${setClauses.join(', ')}
              WHERE id = ?
                AND status = ?
                AND archived_at IS NULL
                AND archived_final_at IS NULL`,
            setParams
        );
        if (!result || result.changes === 0) {
            return res.status(409).json({ error: '协作单状态已变化或不存在，请刷新后重试', code: 'STATE_CHANGED' });
        }

        // === 审计日志（reason 字段存 JSON 含 changes / old / reason / cleared_sql_validation）===
        insertCollabLog(id, 'ADMIN_FIX', userId, userName, JSON.stringify({
            changes: newValues,
            old_values: oldValues,
            reason,
            cleared_sql_validation: clearedSqlValidation,
        }));

        const updated = await dbGetAsync(`SELECT * FROM collab_requests WHERE id = ?`, [id]);
        return res.json({
            success: true,
            message: 'admin-fix 修正成功',
            collab: updated,
            changed_fields: Object.keys(changes),
            cleared_sql_validation: clearedSqlValidation,
        });
    } catch (e) {
        logger.error(`[collab-admin-fix] 协作单 #${id} admin-fix 异常: ${e.message}`, e);
        return res.status(500).json({ error: 'admin-fix 失败，请联系管理员', code: 'ADMIN_FIX_FAILED' });
    }
});

// =============================================================================
// 4b''. GET admin-fix/allowed-fields（v1.70.0 Step 3，给前端查"当前状态可改字段"）
// =============================================================================
// 前端 adminFixModal 渲染时按 status 查询，灰显不可改字段
router.get('/api/collab/admin-fix/allowed-fields', authenticateToken, requireAdmin, (req, res) => {
    const status = String(req.query.status || '');
    // 与 admin-fix endpoint 内 FIELD_STATUS_MATRIX 完全一致（v1.70.0 范围 + v1.78.0 deadline）
    const FIELD_STATUS_MATRIX = {
        'target_db_connection_id': ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
        'description':             ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
        'oa_request_no':           ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
        'contact_person_id':       ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'],
        'developer_id':            ['PENDING', 'SUBMITTED'],
        'deadline':                ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED'], // v1.78.0：截止时间，同 description 档（最宽组）
    };
    const allowedFields = Object.entries(FIELD_STATUS_MATRIX)
        .filter(([_, statuses]) => statuses.includes(status))
        .map(([field, _]) => field);
    return res.json({ status, allowed_fields: allowedFields });
});

// 4c. 协作摩擦归因记录（admin，方案 §6.6 + D3 模块 7）
//   - 状态守卫：仅 DONE 状态可记录
//   - friction_cause_category 三枚举之一；friction_note 必填 trim 后非空 ≤ 1000 字符
//   - 覆盖式存最近一次（admin 多次提交直接覆盖,不报"已有记录"错误）
//   - 写 FRICTION_RECORD 日志,reason 字段记录新旧值摘要供未来归因审计
//   - 并发保护：条件 UPDATE WHERE status='DONE',changes=0 返 409
router.post('/api/collab/requests/:id/friction-record', authenticateToken, requireAdmin, async (req, res) => {
    const idStr = req.params.id;
    const userId = req.user.id;
    const userName = req.user.username || req.user.display_name || `user#${userId}`;

    // id 严格正则 + Number.isSafeInteger（沿用 bypass endpoint 风格）
    if (!/^[1-9]\d*$/.test(idStr)) {
        return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
    }
    const id = parseInt(idStr, 10);
    if (!Number.isSafeInteger(id)) {
        return res.status(400).json({ error: 'id 超出安全整数范围', code: 'INVALID_ID' });
    }

    // 参数校验：friction_cause_category + friction_note
    const VALID_CATEGORIES = ['requirement_unclear', 'tech_misunderstanding', 'other'];
    const rawCategory = req.body && req.body.friction_cause_category;
    if (typeof rawCategory !== 'string' || !VALID_CATEGORIES.includes(rawCategory)) {
        return res.status(400).json({
            error: 'friction_cause_category 必须是 requirement_unclear / tech_misunderstanding / other 之一',
            code: 'INVALID_CATEGORY',
        });
    }
    const rawNote = req.body && req.body.friction_note;
    if (typeof rawNote !== 'string') {
        return res.status(400).json({ error: 'friction_note 必须是字符串', code: 'INVALID_NOTE' });
    }
    const note = rawNote.trim();
    if (note.length < 1) {
        return res.status(400).json({ error: 'friction_note 必填', code: 'FRICTION_NOTE_REQUIRED' });
    }
    if (note.length > 1000) {
        return res.status(400).json({ error: 'friction_note 不能超过 1000 个字符', code: 'FRICTION_NOTE_TOO_LONG' });
    }

    try {
        // 前置 SELECT：状态守卫 + 取旧值供日志摘要
        // v1.70.3 codex 29 审 #1：加 archived_at 字段查询 + 守卫（DONE 后作废仍允许 admin-fix 之外其他操作是隐性 BUG）
        const collab = await dbGetAsync(
            `SELECT id, status, friction_cause_category, friction_note, archived_at FROM collab_requests WHERE id = ?`,
            [id]
        );
        if (!collab) {
            return res.status(404).json({ error: '协作单不存在' });
        }
        if (collab.archived_at) {
            return res.status(409).json({
                error: '协作单已作废，不允许记录协作摩擦',
                code: 'SOFT_ARCHIVED_PROTECTED',
            });
        }
        // v1.70.4 codex 30 审 #3：状态门禁同步前端 renderFrictionSection 放开
        //   原仅 DONE 可记录 → 改为所有未归档状态可记录（admin 可在协作过程中即时记录摩擦）
        //   前端 renderFrictionSection 已放开：admin 在 archived_at IS NULL && status !== 'ARCHIVED' 时可填
        //   前后端语义对齐：admin 拉群后或沟通过程中即可填，无需等到 DONE 才"事后复盘"
        if (collab.status === 'ARCHIVED') {
            return res.status(409).json({
                error: '已归档协作单不允许记录协作摩擦',
                code: 'ARCHIVED_PROTECTED',
                current_status: collab.status,
            });
        }

        // 条件 UPDATE 兜底并发（防 SELECT 后被并发作废/归档；不卡 status 让所有非终态都通过）
        const result = await dbRunAsync(
            `UPDATE collab_requests SET
                friction_occurred = 1,
                friction_recorded_at = datetime('now','localtime'),
                friction_cause_category = ?,
                friction_note = ?
              WHERE id = ? AND status <> 'ARCHIVED' AND archived_at IS NULL`,
            [rawCategory, note, id]
        );
        if (!result || result.changes === 0) {
            return res.status(409).json({
                error: '协作单状态已变化，请刷新后重试',
                code: 'STATE_CHANGED',
            });
        }

        // 新旧值摘要日志（方案 §6.6：旧[cat|note前30] → 新[cat|note前30]）
        const oldCat = collab.friction_cause_category || '空';
        const oldNote = (collab.friction_note || '').slice(0, 30);
        const newNote = note.slice(0, 30);
        const summary = `旧[${oldCat}|${oldNote}] → 新[${rawCategory}|${newNote}]`;
        insertCollabLog(id, 'FRICTION_RECORD', userId, userName, summary);

        return res.json({
            message: '协作摩擦记录已保存',
            friction_cause_category: rawCategory,
            friction_note: note,
        });
    } catch (e) {
        logger.error(`[collab-friction] 协作单 #${id} 摩擦记录异常: ${e.message}`, e);
        return res.status(500).json({ error: '记录失败，请联系管理员', code: 'FRICTION_FAILED' });
    }
});

// =============================================================================
// 4c. POST /api/collab/requests/:id/admin-submit-on-behalf（v1.70.4 ③，行政闭环；v1.72.10 扩展 DONE→DONE）
// =============================================================================
// 语义：admin 把协作单强制推进到 DONE，不走 smoke test、不要求传附件。
//   - SUBMITTED → DONE（v1.70.4 原语义）：admin 替 developer 画句号
//   - DONE → DONE（v1.72.10 扩展）：admin 修正已 exporter 闭环单的交付物文件（替换 result_data）
//   - EXPORTING → DONE（v1.120.0 仅真直派；**2026-09-06 决策记录 D2 放开到任意来源**）：大文件线下移交、
//     导出人不便自助提交时 admin 代为行政闭环（admin 越过导出人的边界由用户明确接受，留证=reason+admin_closed+flow）
//   - PENDING_ASSIGN → DONE / PENDING → DONE（**2026-09-07 用户拍板·决策记录《数据协作·admin 行政闭环放开到
//     任意状态》D1/D2**）：单据尚未提交任何交付物（待指派＝还没指派开发，待开发＝已指派未提交），线下已经把事
//     办完 / 需求已作废但要记账完成时，admin 代为记账闭环。不分流转方式（normal／admin_direct／fallback）与
//     需求类型，留证=reason≥10 字 + admin_closed + 逐状态 flow 值（+ 可选补传脚本/结果数据，不跑 smoke test）
// 触发场景：
//   1) D1→D2 链路（v1.70.4 原场景）：admin 录错关键字段 → 开发上传 smoke 失败 → admin-fix
//      修字段后，开发已完成本职工作，admin 走本 endpoint 单方面闭环。
//   2) EXPORTING 直 DONE 链路（v1.72.10 新场景）：exporter（含 viewer 客服）上传后直接 DONE，
//      如果发现 exporter 上传的文件错了（错单/错列/错版本），admin 走本 endpoint 重传 result_data
//      替换交付物（旧 active superseded + 新 active INSERT），保持 DONE 终态。
//
// 业务规则：
//   - 只 admin 可调
//   - 状态机：PENDING_ASSIGN / PENDING / SUBMITTED / DONE / EXPORTING → DONE 五态准入
//     （v1.72.10 / v1.120.0 / 2026-09-06 / **2026-09-07 用户拍板放开到任意状态** 四次扩展）。
//     ⚠️ 已作废（archived_at）与已归档（ARCHIVED / archived_final_at）**仍然保护**，两条守卫在准入之前。
//     旧口径「PENDING_ASSIGN/PENDING 还没到导出或提交环节不该跳过」已于 2026-09-07 被用户明确推翻，勿再据此收紧。
//   - sql_validation_status='admin_closed'（新值，区别于 passed/failed/bypassed，表示"行政闭环未验证"）
//   - sql_validation_error 强制清空（避免详情页继续展示旧错误污染语义）
//   - done_at 取值（v1.70.4 codex 30 审 #2：合并到 UPDATE 子查询消除 SELECT/UPDATE 间附件集合变化竞态）：
//       1. 优先取 collab_attachments 中 status='active' 的最新 created_at（dev 最后一次有效提交时间）
//       2. 若无 active 附件，取 collab_requests.deadline（要求完成时间）
//       3. 若 deadline 也异常（不应该，schema NOT NULL），最后兜底 datetime('now','localtime')
//       ⚠️ EXPORTING → DONE 分支例外：done_at **恒** datetime('now')（v1.120.0 轻复审 HIGH：该分支语义=本次
//          闭环动作时间，且不能被 fallback/reassign 残留的历史 active 附件时间带偏），见下方 UPDATE 处注释。
//       ⚠️ PENDING_ASSIGN / PENDING → DONE 分支同样例外：done_at **恒** datetime('now')（2026-09-07 J1——
//          这两态没有任何可锚定的提交动作，deadline 是"要求完成时间"不是"实际完成时间"，用它会把未开工的单
//          记成按期完成）。done_at_source 一并沿 EXPORTING 既有取值 'now'，不新造枚举值。
//   - reason ≥10 字 ≤500 字（与 admin-fix / bypass / archive 一致）
//   - 不发钉钉（只写日志，与 bypass 同节奏）
//   - 不动 failed 历史附件、friction_*、submission_version（保留审计证据）
//   - 不动 sql_validated_at（保留首次成功验收时间；若从未有过则也为 NULL）
//
// 与 bypass 的区别：
//   - bypass 是 admin 主动覆盖 smoke test 失败结论（"我手工验过，放行"），sql_validation_status='bypassed'
//   - admin-submit-on-behalf 是 admin 替开发画句号（"开发没责任，但需要 admin 错误造成的协作单闭环"），不假装做过验证
//   - 两个 endpoint 独立：bypass 一般 SUBMITTED+failed 时用；admin-submit 是 SUBMITTED+任意 sql 状态都能用（即便 queued/passed 也可——业务上 admin 想强制行政闭环就允许）
//
// v1.70.4 codex 30 审 #1 声明：sql_validation_status 当前无 schema CHECK 约束 / 无应用层白名单
// （已 grep 全 server.js 0 命中 + 9 smoke 烟雾测试证实 admin_closed UPDATE 成功）。
// 未来若引入白名单需同步加入 admin_closed 枚举值；建表 SQL 若加 CHECK 需含 admin_closed。
router.post('/api/collab/requests/:id/admin-submit-on-behalf',
    authenticateToken,
    requireAdmin,
    // v1.70.5 新增：admin 可选上传 result_script(.sql) + result_data(.xlsx/.xls)
    //   - multer.fields 接两个独立字段名，每个最多 1 个，全部可选
    //   - 不做内容校验（业务方明确"不做校验"），multer 已做扩展名/大小白名单
    //   - 上传错误统一 JSON 转义（sync 与 v1.70.0 submit endpoint 风格一致）
    (req, res, next) => {
        const handler = collabUpload.fields([
            { name: 'result_script', maxCount: 1 },
            { name: 'result_data', maxCount: 1 },
            { name: 'result_extra', maxCount: 5 }   // 附件压缩包支持方案 D8：补充材料压缩包，可选，≤5 个
        ]);
        handler(req, res, (err) => {
            if (!err) return next();
            const isMulterErr = err && err.name === 'MulterError';
            const code = isMulterErr ? err.code : 'UPLOAD_ERROR';
            // 清理已落盘的部分文件
            try {
                const allFiles = [];
                if (req.files) {
                    Object.values(req.files).forEach(arr => { if (Array.isArray(arr)) allFiles.push(...arr); });
                }
                collabSubmitHelpers.cleanupPendingFiles(allFiles, logger);
            } catch (_) { /* ignore */ }
            logger.warn(`[collab-admin-submit] multer error: code=${code} msg=${err.message}`);
            return res.status(400).json({
                error: '附件上传失败',
                code,
                detail: isMulterErr ? err.message : err.message,
            });
        });
    },
    async (req, res) => {
        const id = parseInt(req.params.id, 10);

        // 收尾 helper：清理本次 multer 已落盘但未入库的文件
        const cleanupPending = () => {
            try {
                const allFiles = [];
                if (req.files) {
                    Object.values(req.files).forEach(arr => { if (Array.isArray(arr)) allFiles.push(...arr); });
                }
                collabSubmitHelpers.cleanupPendingFiles(allFiles, logger);
            } catch (_) { /* ignore */ }
        };

        if (!Number.isSafeInteger(id) || id <= 0) {
            cleanupPending();
            return res.status(400).json({ error: 'id 必须是正整数', code: 'INVALID_ID' });
        }

        const reason = String(req.body.reason || '').trim();
        if (reason.length < 10) {
            cleanupPending();
            return res.status(400).json({ error: '行政闭环原因必须不少于 10 个字符', code: 'REASON_TOO_SHORT' });
        }
        if (reason.length > 500) {
            cleanupPending();
            return res.status(400).json({ error: '行政闭环原因不能超过 500 个字符', code: 'REASON_TOO_LONG' });
        }
        // [codex 08 HIGH-1 采纳·2026-09-06] 可选乐观前置 expected_status：本端点一条路由承载三种转移
        //   （SUBMITTED→DONE / DONE→DONE 修正 / EXPORTING→DONE），互斥锁只串行化事务、不保留请求发起时的意图——
        //   排队中的第二个请求拿锁后重读到别人刚写成的 DONE，会被**重解释**为 DONE→DONE 修正（带附件时直接替换
        //   刚提交的交付物、再落一条修正日志）。D2 放开 EXPORTING 到任意来源后该窗口扩大（exporter 自助提交与
        //   admin 代闭环可能同时发生），故前端从打开弹层时的 currentDetail.status 传入本字段，锁内要求 DB 现状严格
        //   等于它，否则 409 STATE_CHANGED（与下方 UPDATE changes=0 的兜底同码，语义一致=「状态已变更，请刷新重试」）。
        //   [codex 08-R 收紧] ①字段**存在**即校验：空串/纯空白/重复字段（multer 收成数组）/非白名单值一律 400
        //     INVALID_EXPECTED_STATUS（fail-closed，不再把空值当「未传」静默放行）；②**带附件的请求必须携带**（见锁内
        //     EXPECTED_STATUS_REQUIRED）——能覆盖交付物的只有带附件路径，无附件的排队请求本就被 DONE 修正闸
        //     MISSING_ATTACHMENT_FOR_DONE_FIX 挡住，故「不带附件可省略」不留竞态口；既有无附件调用零改动。
        //   [2026-09-07 J3] 放开到五态后本白名单同步扩为五态（顺序按状态机推进方向）：带附件的 PENDING 单闭环
        //     同样可能与"开发此刻正在提交"竞争，乐观前置对新两态与老三态一视同仁。
        const ADMIN_SUBMIT_EXPECTED_STATUSES = ['PENDING_ASSIGN', 'PENDING', 'SUBMITTED', 'DONE', 'EXPORTING'];
        const hasExpectedStatusField = Object.prototype.hasOwnProperty.call(req.body || {}, 'expected_status');
        const expectedStatusRaw = hasExpectedStatusField ? req.body.expected_status : undefined;
        let expectedStatus = null;
        if (hasExpectedStatusField) {
            const trimmed = (typeof expectedStatusRaw === 'string') ? expectedStatusRaw.trim() : '';
            if (!trimmed || !ADMIN_SUBMIT_EXPECTED_STATUSES.includes(trimmed)) {
                cleanupPending();
                return res.status(400).json({ error: `expected_status 非法（须为 ${ADMIN_SUBMIT_EXPECTED_STATUSES.join(' / ')} 之一的非空字符串）`, code: 'INVALID_EXPECTED_STATUS' });
            }
            expectedStatus = trimmed;
        }

        const userId = req.user.id;
        const userName = req.user.display_name || req.user.username;

        // v1.70.5 收集本次 admin 上传的可选附件（result_script/result_data 各 0/1 个）
        // 附件压缩包支持方案 D8：新增 result_extra，0..5 个，按字段内上传顺序赋 typeOrdinal（N≥2 时；
        //   N=1 省略，与 rd/rs 单文件同口径——buildFinalAttachmentName 对 typeOrdinal=undefined 产出无编号旧名）。
        const adminUploadedFiles = [];
        if (req.files) {
            if (req.files.result_script && req.files.result_script.length > 0) {
                adminUploadedFiles.push({ attachment_type: 'result_script', file: req.files.result_script[0] });
            }
            if (req.files.result_data && req.files.result_data.length > 0) {
                adminUploadedFiles.push({ attachment_type: 'result_data', file: req.files.result_data[0] });
            }
            if (Array.isArray(req.files.result_extra) && req.files.result_extra.length > 0) {
                const extraFiles = req.files.result_extra;
                extraFiles.forEach((file, idx) => {
                    adminUploadedFiles.push({
                        attachment_type: 'result_extra',
                        file,
                        typeOrdinal: extraFiles.length > 1 ? (idx + 1) : undefined,
                    });
                });
            }
        }
        // 附件压缩包支持方案 D8（Opus 预筛 C3 H2 前移到 C3）：collabUpload 的 fileFilter 只认联合白名单，
        //   screenshot/data_scope 放开压缩包后联合白名单派生出 .zip/.rar/.7z，而本端点两个旧字段从不走
        //   per-type 二次卡 → admin 可把 payload.zip 落成 result_data/result_script 进 smoke/列对齐/导出发钉钉链。
        //   旧字段契约不收紧（沿用联合白名单 + 100MB 粗上限），只显式拒压缩包。**不含 result_extra**——
        //   压缩包正是 result_extra 的合法内容，下方另起独立 per-type 校验（C4 新增）。
        for (const item of adminUploadedFiles) {
            if (item.attachment_type === 'result_extra') continue;
            const adminExt = normalizeAttachmentExt(item.file.originalname);
            if (isArchiveExt(adminExt)) {
                cleanupPending();
                return res.status(400).json({
                    error: `${item.attachment_type} 不接受压缩包（${adminExt}），压缩包请放到「补充材料」字段（result_extra）上传`,
                    code: 'ADMIN_FIELD_ARCHIVE_NOT_ALLOWED',
                    attachment_type: item.attachment_type,
                    file: item.file.originalname
                });
            }
        }
        // 附件压缩包支持方案 D8：只对 result_extra 逐文件走 validateCollabAttachmentRule 二次卡
        //   （扩展名 + 50MB 大小）；result_script/result_data 两旧字段保持既有契约，不加 per-type 卡（上方已处理）。
        for (const item of adminUploadedFiles) {
            if (item.attachment_type !== 'result_extra') continue;
            const extraCheck = validateCollabAttachmentRule('result_extra', item.file.originalname, item.file.size);
            if (!extraCheck.ok) {
                cleanupPending();
                return res.status(400).json({
                    error: extraCheck.error,
                    code: 'ATTACHMENT_RULE_VIOLATION',
                    attachment_type: 'result_extra',
                    file: item.file.originalname
                });
            }
        }
        const hasAdminUpload = adminUploadedFiles.length > 0;
        // 附件压缩包支持方案 D8/F3（:20623 消费点专用）：hasAdminUpload 语义="本次有任何附件"不改（六个既有
        //   消费点一字不动）；本次仅 extra 代提时，done_at 实际来自开发侧 rd/rs 的 MAX(created_at)，却会被
        //   hasAdminUpload=true 误标成 'admin_supplemental_attachment'——新增独立变量只表达"本次有正式交付物
        //   （result_data/result_script）"，只喂 doneAtSource 反推那一处判据，不替换 hasAdminUpload 本身。
        const adminHasFormalDelivery = adminUploadedFiles.some(x => x.attachment_type === 'result_data' || x.attachment_type === 'result_script');

        // v1.120.0 Commit B codex 02-B 审 HIGH 采纳（并发实测暴露）：admin-submit-on-behalf 事务段
        //   原本无 mutex——单全局 sqlite 连接下，并发两次 BEGIN IMMEDIATE 会「cannot start a transaction
        //   within a transaction」双双 500（B9 用例实测复现）。虽既有 SUBMITTED/DONE 路径本就有此缺陷，
        //   但 Commit B 放开 EXPORTING 扩大触发面，一并修复：复用 collabExporterTransitionMutex 与
        //   submit-export/forward/return/reassign 串行化（EXPORTING 闭环与 exporter 自助提交本就该互斥）。
        //   锁范围偏大（含 SUBMITTED/DONE 路径）但内网低并发下开销 <100ms 可接受，换事务隔离正确性划算。
        let release;
        try {
            release = await collabExporterTransitionMutex.acquire(5000);
        } catch (mutexErr) {
            cleanupPending();
            logger.warn(`[collab-admin-submit] 协作单 #${id} 等待 collabExporterTransitionMutex 超时: ${mutexErr.message}`);
            return res.status(503).json({ error: '系统繁忙，请稍后重试', code: 'COLLAB_EXPORTER_MUTEX_BUSY' });
        }

        try {
            // 2026-09-06 D2 放开后 assign_mode / forwarded_to_exporter_at 在本端点内已无判据消费（准入与 WHERE
            //   都只看 status），两列仍投影只为日志/排障时能看到来源形态，不再参与任何分支判断。
            const collab = await dbGetAsync(
                `SELECT id, status, deadline, description, attachment_dir, submission_version,
                        archived_at, archived_final_at, sql_validation_status,
                        oa_request_no, created_at, assign_mode, forwarded_to_exporter_at
                   FROM collab_requests WHERE id = ?`,
                [id]
            );
            if (!collab) {
                cleanupPending();
                return res.status(404).json({ error: '协作单不存在' });
            }

            if (collab.archived_at) {
                cleanupPending();
                return res.status(409).json({ error: '已作废协作单不允许行政闭环', code: 'SOFT_ARCHIVED_PROTECTED' });
            }
            if (collab.status === 'ARCHIVED' || collab.archived_final_at) {
                cleanupPending();
                return res.status(409).json({ error: '已归档协作单不允许行政闭环', code: 'ARCHIVED_PROTECTED' });
            }
            // [codex 08 HIGH-1 采纳] 锁内核对乐观前置（见上方 expectedStatus 注释）：调用方声明的意图状态与 DB 现状不符
            //   → 409 STATE_CHANGED，绝不把「想闭 EXPORTING」的请求静默重解释成「修正 DONE」。放在准入判据之前，
            //   让"意图错位"先于"状态不允许"被报出（两者都 409，但文案不同，前者提示刷新）。
            if (expectedStatus !== null && collab.status !== expectedStatus) {
                cleanupPending();
                return res.status(409).json({
                    error: `协作单状态已由 ${expectedStatus} 变为 ${collab.status}，本次操作未执行，请刷新后重试`,
                    code: 'STATE_CHANGED',
                    expected_status: expectedStatus,
                    current_status: collab.status,
                });
            }
            // v1.72.10：扩展支持 DONE→DONE（admin 修正已 exporter 闭环单的交付物）
            // v1.120.0 Commit B：扩展支持 EXPORTING→DONE（admin 在直派导出态直接行政闭环，
            //   缺口=十几 G 大文件线下传递、导出人不便自助提交时由 admin 兜底闭环）。
            //   v1.120.0 仅真直派 → 2026-09-06 放开到任意 EXPORTING 单（决策记录 D2）：
            //   normal 已转发/fallback 重流转的 EXPORTING 也允许 admin 越过导出人行政闭环——
            //   用户明确接受该边界，留证=reason≥10 字+admin_closed+flow。
            //   2026-09-07 用户拍板（决策记录 D1/D2）：再放开 PENDING_ASSIGN / PENDING 两个「尚未提交交付物」态——
            //   业务上线下已把事办完 / 需求作废但要记账完成时，admin 直接代为记账闭环，不分流转方式与需求类型。
            //   ⚠️ 本判据只管"状态允许"；已作废/已归档的保护在上方两条守卫（先于此处返回），不在本表内重复。
            const isAllowedAdminSubmitState =
                collab.status === 'PENDING_ASSIGN' ||
                collab.status === 'PENDING' ||
                collab.status === 'SUBMITTED' ||
                collab.status === 'DONE' ||
                collab.status === 'EXPORTING';
            if (!isAllowedAdminSubmitState) {
                cleanupPending();
                return res.status(409).json({
                    error: `当前状态 ${collab.status} 不允许行政闭环（仅 PENDING_ASSIGN / PENDING / SUBMITTED / DONE / EXPORTING 可走）`,
                    code: 'STATE_NOT_ALLOWED_FOR_ADMIN_SUBMIT',
                    current_status: collab.status,
                });
            }
            // codex 50 H-2 采纳：DONE→DONE 强制 hasAdminUpload（D3 语义"admin 替换 result_data 文件"
            //   要求实际上传新文件；无附件的 no-op 调用没业务意义且产生无用日志 + 改写 done_at）
            //   SUBMITTED→DONE 保留原 v1.70.4 灵活性（可不上传，admin 替开发画句号）
            if (collab.status === 'DONE' && !hasAdminUpload) {
                cleanupPending();
                return res.status(400).json({
                    error: 'DONE 状态行政修正必须上传 result_data 替换交付物',
                    code: 'MISSING_ATTACHMENT_FOR_DONE_FIX',
                });
            }
            // [codex 08-R HIGH 收紧·2026-09-07] 带附件的请求必须声明意图状态：附件是唯一能覆盖交付物的路径，若允许省略
            //   expected_status，排队中的「想闭 EXPORTING」带附件请求拿锁后仍会被上方 DONE 分支接纳成 DONE→DONE 修正
            //   （替换刚提交的交付物）。放在状态准入与 DONE 无附件闸**之后**：状态本就不允许的请求仍先收到 409（V9a/V9b
            //   语义不变），只有走到"要动附件"这一步才要求意图声明。前端恒传（openAdminSubmitDialog 快照），既有无附件
            //   脚本调用不受影响；带附件脚本调用须显式传 expected_status（本仓 verify/e2e 已同步）。
            if (hasAdminUpload && expectedStatus === null) {
                cleanupPending();
                return res.status(400).json({
                    error: '带附件的行政闭环/修正必须携带 expected_status（打开弹层时的单据状态），以防排队请求被重解释为对新状态的修正',
                    code: 'EXPECTED_STATUS_REQUIRED',
                    current_status: collab.status,
                });
            }

            // v1.70.5 admin 附件移动到正式目录（复用 D3 模块 2 路径校验逻辑，但不调 activateNewVersion）
            //   理由：activateNewVersion 强制完整快照（result_data + result_script 各 1）+ 跑 smoke test，
            //   行政闭环要求"可选上传 + 不做校验"，两条都不匹配 → 精简版本地实现
            //   复用 collabVersioning._internal 的 ensureInsideRoot + computeAttachmentDirName + moveToOrphaned
            //   流程：①路径校验 ②决定目标目录 ③rename 到正式目录 ④事务内 INSERT 新 active + UPDATE 旧 active 同 type → superseded
            const versInternal = collabVersioning._internal;
            const VERSIONED_TYPES = collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES;
            let movedAdminFiles = [];  // [{ attachment_type, final_path, original_name }]
            let attachmentDirName = collab.attachment_dir;

            if (hasAdminUpload) {
                // ①路径校验：每个 multer 文件必须在 _pending/{id}/ 下
                const pendingRoot = path.join(COLLAB_UPLOAD_BASE, '_pending', String(id));
                for (const item of adminUploadedFiles) {
                    const check = versInternal.ensureInsideRoot(item.file.path, pendingRoot);
                    if (!check.ok) {
                        cleanupPending();
                        logger.warn(`[collab-admin-submit] 路径越界: ${check.error}`);
                        return res.status(400).json({ error: '附件路径校验失败', code: 'PATH_VIOLATION' });
                    }
                }

                // ②决定目标目录（首次激活才需算）
                if (!attachmentDirName) {
                    attachmentDirName = versInternal.computeAttachmentDirName(id, collab.description);
                }
                const targetDir = path.join(COLLAB_UPLOAD_BASE, attachmentDirName);
                const targetCheck = versInternal.ensureInsideRoot(targetDir, COLLAB_UPLOAD_BASE);
                if (!targetCheck.ok) {
                    cleanupPending();
                    return res.status(400).json({ error: '目标目录越界', code: 'PATH_VIOLATION' });
                }
                if (!fs.existsSync(targetDir)) {
                    fs.mkdirSync(targetDir, { recursive: true });
                }

                // ③rename 文件到正式目录（v1.72.0 新规则文件名，rd/rs/re 用 submission_version 作 seq）
                //   admin-fix 不递增 submission_version → rd/rs/re 复用 collab.submission_version（默认 0 → 1）
                const adminSeq = collab.submission_version || 1;
                // 附件压缩包支持方案 D8：批内撞名保护——先算全部 finalPath（不 rename），Set 查重；命中 →
                //   400 ATTACHMENT_NAME_COLLISION（此时尚未 rename 任何文件，无需回滚）。跨请求同名沿用
                //   现状覆盖（同 admin、同 seq、同类型再补档会覆盖上一版已 superseded 记录指向的物理文件——
                //   既有 rd/rs 行为，extra 与之同口径，本次不改，方案 R7 登记）。
                const plannedRenames = [];
                const finalPathSeen = new Set();
                for (const item of adminUploadedFiles) {
                    const ext = path.extname(item.file.originalname || '');
                    const finalName = collabVersioning.buildFinalAttachmentName({
                        oaRequestNo: collab.oa_request_no,
                        createdAt: collab.created_at,
                        seq: adminSeq,
                        attachmentType: item.attachment_type,
                        isFailed: false,
                        displayName: userName,
                        username: userName,
                        ext,
                        typeOrdinal: item.typeOrdinal,
                    });
                    const finalPath = path.join(targetDir, finalName);
                    if (finalPathSeen.has(finalPath)) {
                        cleanupPending();
                        return res.status(400).json({
                            error: '本批上传的附件文件名重复（同一批次内不可撞名）',
                            code: 'ATTACHMENT_NAME_COLLISION',
                            attachment_type: item.attachment_type,
                            file: item.file.originalname
                        });
                    }
                    finalPathSeen.add(finalPath);
                    plannedRenames.push({ item, finalName, finalPath });
                }
                try {
                    for (const { item, finalPath } of plannedRenames) {
                        fs.renameSync(item.file.path, finalPath);
                        movedAdminFiles.push({
                            attachment_type: item.attachment_type,
                            final_path: finalPath,
                            original_name: item.file.originalname,
                            attachment_seq: adminSeq,
                        });
                    }
                } catch (renameErr) {
                    logger.error(`[collab-admin-submit] 文件移动失败: ${renameErr.message}`);
                    // 已 rename 的挪 _orphaned；未 rename 的 cleanupPending 清掉
                    try {
                        await versInternal.moveToOrphaned(
                            movedAdminFiles.map(f => ({ final_path: f.final_path })),
                            id, (collab.submission_version || 0), COLLAB_UPLOAD_BASE, logger
                        );
                    } catch (_) { /* ignore */ }
                    cleanupPending();
                    return res.status(500).json({ error: '附件文件移动失败', code: 'FILE_MOVE_FAILED' });
                }
            }

            // 单事务：INSERT 新 admin active 行（如有）+ UPDATE 旧 active 同 type → superseded + UPDATE collab_requests
            //   submission_version 不变（admin 行政闭环不算正常 dev 提交，不递增版本号）
            //   旧 active 同 attachment_type（result_data / result_script）→ superseded（选 1 覆盖语义）
            //   codex 47 M-1：与 adminSeq 统一用 `|| 1`，首次 admin 上传时 NULL/0 → 1 → 文件名 seq 与 DB 一致
            const newSubmissionVersion = collab.submission_version || 1;

            try {
                await dbRunAsync('BEGIN IMMEDIATE TRANSACTION');

                // ④ supersede 同 type 旧 active（按去重后的类型各做一次）→ 再逐文件 INSERT 新 admin active 行
                //   ⚠️ 附件压缩包支持 C4c（Opus 预筛 C4 H1）：原「逐文件先 supersede 再 INSERT」隐含「每类型每批最多 1 个文件」
                //   （fields maxCount 1 时成立）；result_extra maxCount 5 后，第 2 个 extra 的 UPDATE 会把本批刚插的第 1 个
                //   extra 置 superseded，3 个 extra 只剩最后一个 active——[[feedback_check_homogeneity_before_adding_member]]。
                //   改为 supersede 提到循环外、按类型集合各做一次，循环内只 INSERT。
                for (const t of new Set(movedAdminFiles.map(f => f.attachment_type))) {
                    await dbRunAsync(
                        `UPDATE collab_attachments
                            SET status='superseded', superseded_at=datetime('now','localtime')
                          WHERE collab_request_id=?
                            AND attachment_type=?
                            AND status='active'`,
                        [id, t]
                    );
                }
                for (const mf of movedAdminFiles) {
                    // INSERT 新 admin active 行（v1.72.0 写入 attachment_seq）
                    // file_name 路径计算与 versioning §3.6 完全一致：relative(dirname(collabRoot), final_path) replace \ → /
                    const relPath = path.relative(path.dirname(COLLAB_UPLOAD_BASE), mf.final_path).replace(/\\/g, '/');
                    await dbRunAsync(
                        `INSERT INTO collab_attachments
                            (collab_request_id, attachment_type, file_name, original_name,
                             uploaded_by, uploaded_by_name, submission_version, status, superseded_at,
                             attachment_seq)
                         VALUES (?, ?, ?, ?, ?, ?, ?, 'active', NULL, ?)`,
                        [id, mf.attachment_type, relPath, mf.original_name,
                         userId, userName, newSubmissionVersion, mf.attachment_seq]
                    );
                }

                // ⑤ 并发守卫 + done_at COALESCE 子查询（v1.70.4 codex 30 审 #2）
                //   注意：因前面 INSERT 了 admin 自己的 active 附件，子查询会包含 admin 这一行
                //         done_at 取的是"截至本次行政闭环时间点 admin 与 dev 累计的最新 active"
                //         这正是预期：admin 补传后 done_at 取 admin 上传时间（如有），否则 dev 旧 active 时间，否则 deadline，否则 now
                // v1.72.10：扩展 WHERE status IN ('SUBMITTED','DONE') 支持 admin 修正已 exporter 闭环单
                //
                // codex 50 H-1 采纳（sql_validation_status 分流防降级）：
                //   - SUBMITTED→DONE 路径：原 v1.70.4 行为不变，写 'admin_closed'（admin 替开发画句号未走 smoke）
                //   - DONE→DONE 路径：保留原 sql_validation_status（passed/admin_closed/bypassed 等）
                //     避免把原 smoke passed 的 DONE 单降级为 admin_closed
                //
                // codex 50 M-1 采纳（done_at 保留不重写）：
                //   - SUBMITTED→DONE 路径：done_at 走原 COALESCE 子查询（首次完成需要写时间）
                //   - DONE→DONE 路径：COALESCE(done_at, ...) 已有 done_at 保留，不被新上传附件 max(created_at) 改写
                //     业务上 admin 兜底修文件不应改写"首次完成时间"
                // v1.120.0 Commit B：EXPORTING→DONE 走与 SUBMITTED→DONE 同款（isDoneFix=false → done_at 走
                //   COALESCE 子查询 + sql_validation_status='admin_closed'），语义=admin 替导出人（任意来源单·2026-09-06 D2）画句号未走 smoke。
                const isDoneFix = (collab.status === 'DONE');
                const isExportingClosure = (collab.status === 'EXPORTING');
                // 2026-09-07 J1：待指派/待开发两态＝「尚未提交任何交付物」，done_at 语义与 EXPORTING 分支同类
                //   （本次闭环动作时间），下方 doneAtExpr 与 doneAtSource 都据此走 now() 而非 COALESCE 链。
                const isPendingClosure = (collab.status === 'PENDING_ASSIGN' || collab.status === 'PENDING');
                // 2026-09-06 放开（决策记录 D2）：EXPORTING 分支的写点不变量简化为
                //   「status='EXPORTING' ∧ 未归档（既有 archived_at/archived_final_at 守卫）」，
                //   不再要求 assign_mode='admin_direct' AND forwarded_to_exporter_at IS NULL——
                //   normal 已转发单、fallback 重流转单的 EXPORTING 现在都允许 admin 行政闭环，
                //   与上方准入判据 isAllowedAdminSubmitState 同步放开，SELECT/UPDATE 之间的并发
                //   改状态仍由 status IN (...) + archived 双守卫兜住。
                // 2026-09-07 放开到 PENDING_ASSIGN / PENDING（决策记录 D2）：这两态的写点不变量**逐状态精确复述**，
                //   刻意不写成合并集合 `IN ('PENDING_ASSIGN','PENDING')`。
                //   ⚠️ 两层防线各守**不同的时间窗**，别把它们的功劳记混（codex 11 号审 M1 订正）：
                //     · expected_status 乐观前置：守「前端打开弹层快照 → 锁内 SELECT」这一段。不带附件的调用可省略它。
                //     · 本条逐状态 WHERE：守「锁内 SELECT（本表达式据其生成）→ 最终 UPDATE」这一段。
                //   后一段是**真实可达**的：本端点持 collabExporterTransitionMutex，但 `POST /:id/assign`（server.js:17098）
                //   **不持这把锁**，故一次 PENDING_ASSIGN → PENDING 的指派完全可能落在我们 SELECT 之后、UPDATE 之前。
                //   合并集合会让这种单照样被写成 DONE（还带着"未指派"的 flow 值）；逐状态写法下它命中 changes=0
                //   → ROLLBACK → 409 STATE_CHANGED。
                //   ⚠️ 该交错依赖真实并发时序，本仓测试框架无确定性注入点 → **本层无用例覆盖，登记接受**；
                //     现有 M2 变异只能证明"这个分支活着"，证明不了"逐状态 vs 合并"的差别（无交错时两者行为相同）。
                const pendingClosureStatesInWhere =
                    collab.status === 'PENDING_ASSIGN' ? `('PENDING_ASSIGN')`
                    : collab.status === 'PENDING' ? `('PENDING')`
                    : null;   // isPendingClosure 为真时恒非 null；若未来往 isPendingClosure 加成员却漏了本表，
                              //   这里返回 null 会让 SQL 立刻语法失败（fail-loud），不会静默放宽写点守卫
                const allowedStatesInWhere = isPendingClosure
                    ? pendingClosureStatesInWhere
                    : isExportingClosure
                        ? `('EXPORTING')`
                        : `('SUBMITTED', 'DONE')`;
                // v1.120.0 Commit B codex 02-B 审 MED + 末次审 MED-3 + 轻复审 HIGH 采纳（done_at = 本次闭环时间）：
                //   EXPORTING→DONE 是大文件线下移交类「快速留痕闭环」（v1.120.0 直派起·2026-09-06 D2 任意来源），done_at 语义 = 本次行政闭环动作时间。
                //   ⭐ 轻复审 HIGH 收严：EXPORTING→DONE **无论有无本次上传，done_at 一律 datetime('now')**。
                //     不再查「全表 active 附件 MAX(created_at)」——该子查询无法限定到「本次插入的附件」，
                //     若单上有历史残留 active 附件（fallback/reassign 边界）且其 created_at 更晚，MAX 会取到历史时间。
                //     直接用 now() 彻底根治（有本次上传时附件时间与 now 仅差上传耗时秒级，对闭环时间语义无影响），
                //     且更简单——契合「留痕闭环 done_at=闭环动作时间」定位，不做「记录本次附件 ID 再查」的过度设计。
                //   SUBMITTED→DONE / DONE→DONE 老路径保持原 COALESCE（含 deadline / 保留原 done_at）不变，避免回归。
                //   2026-09-07 J1：PENDING_ASSIGN / PENDING → DONE 同样恒 datetime('now')。这两态一定没有 active
                //     交付物附件，老 COALESCE 链会退到 deadline（"要求完成时间"），把一张从未开工的单记成按期完成；
                //     即便 admin 本次补传了附件，附件时间也只是补档时间、不是完成时间。逐状态各写一支不与 EXPORTING
                //     合并，便于审计时按状态回溯该分支的取值理由。
                const doneAtExpr = isDoneFix
                    ? `COALESCE(done_at, datetime('now','localtime'))`
                    : isExportingClosure
                        ? `datetime('now','localtime')`
                        : isPendingClosure
                            ? `datetime('now','localtime')`
                            : `COALESCE(
                            (SELECT MAX(created_at) FROM collab_attachments
                              WHERE collab_request_id = collab_requests.id
                                AND status = 'active'
                                AND attachment_type IN ('result_data','result_script')),
                            deadline,
                            datetime('now','localtime')
                        )`;
                const adminFixClosedStatus = assertSqlValidationStatus('admin_closed'); // C1 G1（仅约束字面量分支；
                //   isDoneFix 分支的 `sql_validation_status` 是列自引用/保留原值，不是 JS 字面量，无值可断言）
                const updResult = await dbRunAsync(
                    `UPDATE collab_requests
                        SET status = 'DONE',
                            done_at = ${doneAtExpr},
                            sql_validation_status = ${isDoneFix
                                ? `sql_validation_status`
                                : `'${adminFixClosedStatus}'`},
                            sql_validation_error = NULL,
                            attachment_dir = COALESCE(attachment_dir, ?)
                      WHERE id = ?
                        AND status IN ${allowedStatesInWhere}
                        AND archived_at IS NULL
                        AND archived_final_at IS NULL`,
                    [hasAdminUpload ? attachmentDirName : null, id]
                );

                if (!updResult || updResult.changes === 0) {
                    await dbRunAsync('ROLLBACK');
                    // 已移动的 admin 文件挪 _orphaned/{id}_v{ver}_{ts}/（CONCURRENT_SUBMIT 同等待遇）
                    if (movedAdminFiles.length > 0) {
                        try {
                            await versInternal.moveToOrphaned(
                                movedAdminFiles, id, newSubmissionVersion, COLLAB_UPLOAD_BASE, logger
                            );
                        } catch (_) { /* ignore */ }
                    }
                    return res.status(409).json({
                        error: '协作单状态已变化或不存在，请刷新后重试',
                        code: 'STATE_CHANGED'
                    });
                }

                await dbRunAsync('COMMIT');
            } catch (txErr) {
                try { await dbRunAsync('ROLLBACK'); } catch (_) { /* ignore */ }
                // 物理文件挪 _orphaned 避免污染正式目录
                if (movedAdminFiles.length > 0) {
                    try {
                        await versInternal.moveToOrphaned(
                            movedAdminFiles, id, newSubmissionVersion, COLLAB_UPLOAD_BASE, logger
                        );
                    } catch (_) { /* ignore */ }
                }
                throw txErr;
            }

            // UPDATE 后回查实际写入的 done_at 与推断来源
            const updated = await dbGetAsync(`SELECT * FROM collab_requests WHERE id = ?`, [id]);
            let doneAtSource = 'now';
            const finalDoneAt = updated && updated.done_at;
            // v1.120.0 轻复审：EXPORTING→DONE 的 done_at 恒为 now()（快速留痕闭环），doneAtSource 直接 'now'，
            //   跳过附件反推——避免历史残留 active 附件的 created_at 极端下毫秒级等于 now 时被误标为附件来源。
            // 2026-09-07：PENDING_ASSIGN / PENDING 同样跳过附件反推。这两态 done_at 恒 now()，而 admin 本次补传的
            //   附件 created_at 与 now() 常常同秒相等 —— 不跳过就会被反推标成 'admin_supplemental_attachment'，
            //   把"闭环动作时间"谎报成"补传附件时间"（与 EXPORTING 分支当年同一个坑）。逐状态列出不写集合。
            if (finalDoneAt
                && collab.status !== 'EXPORTING'
                && collab.status !== 'PENDING_ASSIGN'
                && collab.status !== 'PENDING') {
                const lastActive = await dbGetAsync(
                    `SELECT MAX(created_at) AS last_at FROM collab_attachments
                      WHERE collab_request_id = ?
                        AND status = 'active'
                        AND attachment_type IN ('result_data','result_script')`,
                    [id]
                );
                if (lastActive && lastActive.last_at === finalDoneAt) {
                    // 区分 admin 上传 vs dev 上传作为来源（仅用作日志/前端展示语义）
                    doneAtSource = adminHasFormalDelivery ? 'admin_supplemental_attachment' : 'dev_last_active_attachment';
                } else if (collab.status === 'SUBMITTED' && collab.deadline === finalDoneAt) {
                    // v1.120.0 Commit B codex 02-B 复审 LOW 采纳：deadline 推断仅对 SUBMITTED 路径成立
                    //   （只有 SUBMITTED→DONE 的 done_at 表达式含 deadline 兜底）。EXPORTING→DONE 已不回退 deadline，
                    //   若不限定状态，极端巧合（deadline 恰等于 now() 到秒）会把 EXPORTING 的 now() 误标为 'deadline'。
                    doneAtSource = 'deadline';
                }
            }

            // 审计日志（reason JSON 含 source 推断依据 + admin 上传文件清单）
            // codex 50 M-3 采纳：加 flow 字段区分流程来源，未来 grep 审计/统计可按 flow 字段精确分流，
            //   不依赖 sql_validation_status + ADMIN_SUBMIT_ON_BEHALF 双条件推断。
            // flow 取值（v1.120.0 Commit B 加 exporting_to_done_admin_closure 第三态）：
            //   · SUBMITTED→DONE = 'submitted_to_done_admin_closure'（admin 替开发画句号）
            //   · DONE→DONE      = 'done_to_done_admin_fix'（admin 修正已闭环单交付物）
            //   · EXPORTING→DONE = 'exporting_to_done_admin_closure'（admin 对任意来源 EXPORTING 单直接行政闭环·大文件线下传递·2026-09-06 D2 起不限直派）
            //   · PENDING_ASSIGN→DONE = 'pending_assign_to_done_admin_closure'（2026-09-07 J2·尚未指派开发即记账闭环）
            //   · PENDING→DONE        = 'pending_to_done_admin_closure'（2026-09-07 J2·已指派未提交即记账闭环）
            //   两个新值**逐状态各占一个**，不合并成 pending_to_done_admin_closure 一个值——审计要能区分"连开发都没派"
            //   和"派了没做完"，这是行政闭环事后复盘最关心的一条分界。
            //   末支不再兜底成 SUBMITTED：准入五态之外理论上到不了这里，真到了就落 unknown_* 让审计一眼看见，
            //   而不是被静默记成 submitted_to_done（将来若有人放宽准入却忘了扩本表，这里会自曝而非说谎）。
            const adminSubmitFlow =
                collab.status === 'DONE' ? 'done_to_done_admin_fix'
                : collab.status === 'EXPORTING' ? 'exporting_to_done_admin_closure'
                : collab.status === 'PENDING_ASSIGN' ? 'pending_assign_to_done_admin_closure'
                : collab.status === 'PENDING' ? 'pending_to_done_admin_closure'
                : collab.status === 'SUBMITTED' ? 'submitted_to_done_admin_closure'
                : `unknown_${String(collab.status || 'null').toLowerCase()}_to_done_admin_closure`;
            insertCollabLog(id, 'ADMIN_SUBMIT_ON_BEHALF', userId, userName, JSON.stringify({
                reason,
                flow: adminSubmitFlow,
                done_at_source: doneAtSource,
                done_at_value: finalDoneAt,
                old_sql_validation_status: collab.sql_validation_status || null,
                admin_uploaded: movedAdminFiles.map(mf => ({
                    type: mf.attachment_type,
                    original_name: mf.original_name,
                })),
            }));

            return res.json({
                success: true,
                message: '行政闭环成功',
                collab: updated,
                done_at_source: doneAtSource,
                admin_uploaded_count: movedAdminFiles.length,
            });
        } catch (e) {
            // 异常 cleanup：未移动的 _pending 文件清掉；已移动的（movedAdminFiles）走 moveToOrphaned 隔离
            cleanupPending();
            logger.error(`[collab-admin-submit] 协作单 #${id} 行政闭环异常: ${e.message}`, e);
            return res.status(500).json({ error: '行政闭环失败，请联系管理员', code: 'ADMIN_SUBMIT_FAILED' });
        } finally {
            // v1.120.0 Commit B codex 02-B HIGH：释放 collabExporterTransitionMutex（无论成功/异常/提前 return）
            if (release) release();
        }
    }
);

// 5. 删除协作单（publisher+，级联 + 清理附件目录）
router.delete('/api/collab/requests/:id', authenticateToken, requirePublisherOrAdmin, async (req, res) => {
    const { id } = req.params;
    try {
        const existing = await dbGetAsync('SELECT id, description FROM collab_requests WHERE id = ?', [id]);
        if (!existing) return res.status(404).json({ error: '协作单不存在' });

        // 级联删除（FOREIGN KEY ON DELETE CASCADE 已配置，但需要 PRAGMA foreign_keys=ON）
        // 这里显式删子表确保兼容性
        await dbRunAsync('DELETE FROM collab_dev_plan_items WHERE collab_request_id = ?', [id]);
        await dbRunAsync('DELETE FROM collab_attachments WHERE collab_request_id = ?', [id]);
        await dbRunAsync('DELETE FROM collab_operation_logs WHERE collab_request_id = ?', [id]);
        const result = await dbRunAsync('DELETE FROM collab_requests WHERE id = ?', [id]);

        if (result.changes === 0) return res.status(404).json({ error: '协作单不存在' });

        // 清理附件目录（uploads/collab/{id}_*/）
        try {
            const attDir = getCollabAttachmentDir(id, existing.description);
            if (fs.existsSync(attDir)) {
                fs.rmSync(attDir, { recursive: true, force: true });
                logger.info(`协作单 #${id} 附件目录已清理: ${attDir}`);
            }
        } catch (e) {
            logger.error(`清理协作单 #${id} 附件目录失败:`, e.message);
        }

        logger.info(`用户 ${req.user.username} 删除协作单 #${id}`);
        res.json({ message: '协作单已删除' });
    } catch (err) {
        logger.error('删除协作单失败:', err);
        res.status(500).json({ error: err.message });
    }
});

// 6. 列附件（登录可查）
router.get('/api/collab/requests/:id/attachments', authenticateToken, async (req, res) => {
    const { id } = req.params;
    try {
        const exists = await dbGetAsync('SELECT id FROM collab_requests WHERE id = ?', [id]);
        if (!exists) return res.status(404).json({ error: '协作单不存在' });

        const list = await dbAllAsync(
            'SELECT * FROM collab_attachments WHERE collab_request_id = ? ORDER BY created_at DESC',
            [id]
        );
        res.json(list || []);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// 7. 上传附件（按 attachment_type 分权限）
//    screenshot / example_xlsx / pdf：admin+publisher
//    result_data / result_script：本单 developer 或 admin+publisher
//    支持单次上传多个文件（multer field 名 'files'，最多 5 个）
router.post('/api/collab/requests/:id/attachments',
    authenticateToken,
    requireNonViewer,
    collabUpload.array('files', 5),
    async (req, res) => {
        const { id } = req.params;
        const { attachment_type } = req.body;
        const userId = req.user.id;
        const userName = req.user.display_name || req.user.username;
        const isPrivileged = ['admin', 'publisher'].includes(req.user.role);

        // 收尾函数：失败时清理已经落盘但未入库的临时文件
        const cleanupTempFiles = () => {
            (req.files || []).forEach(f => {
                try { if (fs.existsSync(f.path)) fs.unlinkSync(f.path); } catch (e) { /* ignore */ }
            });
            // 尝试清理空的 _pending 子目录
            try {
                const pendingDir = path.join(COLLAB_UPLOAD_BASE, '_pending', String(id));
                if (fs.existsSync(pendingDir) && fs.readdirSync(pendingDir).length === 0) {
                    fs.rmdirSync(pendingDir);
                }
            } catch (e) { /* ignore */ }
        };

        try {
            // v2.0：5 类附件（v1.71.x D1 老类型 delivery/original_ticket 已清理 — 生产 0 行实证）
            const validAttachmentTypes = Object.keys(COLLAB_ATTACHMENT_RULES);
            if (!attachment_type || !validAttachmentTypes.includes(attachment_type)) {
                cleanupTempFiles();
                return res.status(400).json({ error: `attachment_type 必须是 ${validAttachmentTypes.join('/')}` });
            }

            const request = await dbGetAsync('SELECT * FROM collab_requests WHERE id = ?', [id]);
            if (!request) {
                cleanupTempFiles();
                return res.status(404).json({ error: '协作单不存在' });
            }

            // 权限校验（按"是否开发交付物"分组）
            // 开发交付物：result_data / result_script → 本单 developer 或 admin/publisher
            // 录入物 / 截图 / 示例 / PDF：admin/publisher
            // C4c：交付物三类（含 result_extra）同组——开发传 extra 到本端点应得到下方 409「请走 /submit」而非 403，与 rd/rs 一致
            const isDeveloperUpload = collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES.includes(attachment_type);
            if (isDeveloperUpload) {
                const isOwnDev = request.developer_id === userId;
                if (!isOwnDev && !isPrivileged) {
                    cleanupTempFiles();
                    return res.status(403).json({ error: '无权上传交付附件（仅本单开发或管理员）' });
                }
            } else {
                if (!isPrivileged) {
                    cleanupTempFiles();
                    return res.status(403).json({ error: '无权上传此类附件（仅管理员/发布者）' });
                }
            }

            // 状态约束
            // v2.0：交付物（result_data/result_script）只能在 SUBMITTED 后由 POST /:id/submit 走（Deploy 3）；
            //       此通用 endpoint 不再接受 v2.0 交付物类型 — 留给 Deploy 3 的提交 endpoint
            // 附件压缩包支持 C4c（Opus 预筛 C4 M1）：validAttachmentTypes 由 Object.keys(COLLAB_ATTACHMENT_RULES) 派生，加 result_extra 规则后
            //   它自动成为本端点合法类型，但下方 seq 通道只有 sc/ex/ds → allocateAttachmentSeq 抛 INVALID_ALLOC_TYPE → 500 外泄。
            //   判据改引 VERSIONED_DELIVERY_ATTACHMENT_TYPES（含 extra），交付物三类一律 409 引导到 /submit 或 admin 代提。
            if (collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES.includes(attachment_type)) {
                cleanupTempFiles();
                return res.status(409).json({ error: `交付物（${collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES.join('/')}）请通过 POST /:id/submit 或 admin 代提提交（Deploy 3 上线）`, code: 'DELIVERY_TYPE_NOT_ALLOWED_HERE' });
            }
            // v1.67.1 改造：ARCHIVED 归档锁定后仅 admin 可上传（publisher 也拒绝）
            // 与 v1.66.2 archived_at 软删除独立：归档锁定是已交付的历史归档，软删除是未提交前的撤销
            if (request.archived_at) {
                cleanupTempFiles();
                return res.status(409).json({
                    error: '协作单已作废，不可上传附件',
                    code: 'PARENT_SOFT_ARCHIVED'
                });
            }
            if (request.status === 'ARCHIVED') {
                const isAdmin = req.user.role === 'admin';
                if (!isAdmin) {
                    cleanupTempFiles();
                    return res.status(403).json({
                        error: '协作单已归档锁定，仅管理员可上传附件',
                        code: 'PARENT_ARCHIVED_LOCKED'
                    });
                }
            }

            const files = req.files || [];
            if (files.length === 0) {
                return res.status(400).json({ error: '请至少上传一个文件' });
            }

            // v1.77.0 codex 83 M-1：data_scope 原为单文件语义后端强制。
            // 多文件上传 M1（方案 §A）：放开至 ≤5——前端 multiple input（M3 落地）+ 后端入库循环（下方）已支持 N 个。
            //   data_scope 不参与列校验（纯存储，方案 §五.7）。
            //   ⚠️ 2026-09-11 订正（生产 #53 实证）：此处原写「**多文件无下游"取首"逻辑**」——**该判断当时就不成立**，
            //   而它正是放开多文件的放行依据之一。真相：前端详情页 `Data_Collab.html` 的 data_scope 渲染当时是
            //   `.filter(...)[0]`，**恰恰是"取首"**；于是写端存 N 个、读端只显示 1 个，开发人员漏看其余文件
            //   （#53：2 条 active 只显示 1 条）。已随本次 hotfix 把该渲染点改为列出全部并按 id 升序。
            //   教训：放开写端多值前，「下游没有取首逻辑」属于**须逐个消费点核实**的声称，不能凭印象写进注释。
            //   ⚠️ 本 >5 分支为防御性兜底：实际超量由 collabUpload.array('files', 5) 在 multer 层前置拦截
            //   （实测 6 个同名 'files' 字段文件走 LIMIT_FILE_COUNT → 下方中间件返"单次最多上传 5 个文件"）。
            //   验收口径 RC-M4：超量对外文案以 multer 友好文案为准，不绑定具体错误码；此分支仅在
            //   multer 上限被改大/绕过时才会被独立触发。
            if (attachment_type === 'data_scope' && files.length > 5) {
                cleanupTempFiles();
                return res.status(400).json({ error: '数据范围说明最多上传 5 个文件', code: 'DATA_SCOPE_TOO_MANY' });
            }
            // #68：数据模板按「本单 active 总数 ≤ 5」（已有 + 本次），不是只限单次。
            //   追加无 supersede，只靠 multer 单次 5 会让分批上传超过 5。
            // ⚠️ 已知不变量缺口（codex 120-B M-1·用户 2026-09-14 拍板本批不修）：
            //   本校验是**读-改-写**（COUNT 后再插入），两者之间没有事务/临界区。已有 4 份时两个
            //   并发请求各读到 4 都能通过，最终落到 6 份 ⇒ **「总数 ≤ 5」这条冻结口径在并发下不成立**。
            //   注意这不是照抄既有形态：同函数上方 data_scope 的上限是 `files.length > 5`，**只看单次
            //   请求、无读-改-写**，天然没有这一面；本竞态是 #68 新开的。
            //   不在本批修的理由：修法要把 COUNT 与整批插入放进同单串行化的临界区，而本项目是**单共享
            //   sqlite 连接**，加事务即等于加全局互斥（见 memory feedback_shared_connection_transaction_needs_mutex
            //   与 P3 债 collab_transaction_mutex_p3_todo），不该塞进一个功能批顺手做。
            //   现实风险：仅 admin 可传 example_xlsx + PM2 单进程 ⇒ 触发概率极低，但概率低 ≠ 不变量成立。
            //   已登记 PROJECT_STATUS #68 待办；届时与 data_scope/截图各上传点一并统一处置。
            if (attachment_type === 'example_xlsx') {
                const existRow = await dbGetAsync(
                    `SELECT COUNT(*) AS n FROM collab_attachments
                      WHERE collab_request_id = ?
                        AND attachment_type = 'example_xlsx'
                        AND (status = 'active' OR status IS NULL)`,
                    [id]
                );
                const existing = (existRow && existRow.n) || 0;
                if (existing + files.length > 5) {
                    cleanupTempFiles();
                    return res.status(400).json({
                        error: `数据模板最多 5 个（本单已有 ${existing} 个，本次 ${files.length} 个）`,
                        code: 'EXAMPLE_XLSX_TOO_MANY'
                    });
                }
            }

            // 按 attachment_type 规则二次校验（扩展名分级 + 大小分级）
            for (const f of files) {
                const check = validateCollabAttachmentRule(attachment_type, f.originalname, f.size);
                if (!check.ok) {
                    cleanupTempFiles();
                    return res.status(400).json({ error: check.error });
                }
            }

            // 把临时文件从 _pending/{id}/ 移到 {id}_{safe_desc}/
            const targetDir = getCollabAttachmentDir(id, request.description);
            if (!fs.existsSync(targetDir)) {
                fs.mkdirSync(targetDir, { recursive: true });
            }

            // v1.72.0：预分配 attachment_seq（sc/ex/ds 走 attachment_seq 通道）
            //   通用 upload 仅处理 screenshot / example_xlsx / data_scope（rd/rs/re 三类交付物已在前面按 VERSIONED_DELIVERY_ATTACHMENT_TYPES 拦截）
            //   多文件批量上传：每个文件按提交顺序分配 +1 (从 MAX+1 开始)
            const baseSeq = await collabVersioning.allocateAttachmentSeq(
                { getAsync: dbGetAsync }, id, attachment_type
            );

            const inserted = [];
            for (let i = 0; i < files.length; i++) {
                const f = files[i];
                const fileSeq = baseSeq + i;
                const ext = path.extname(f.originalname || '');
                let finalName;
                try {
                    finalName = collabVersioning.buildFinalAttachmentName({
                        oaRequestNo: request.oa_request_no,
                        createdAt: request.created_at,
                        seq: fileSeq,
                        attachmentType: attachment_type,
                        isFailed: false,
                        displayName: userName,
                        username: userName,
                        ext,
                    });
                } catch (nameErr) {
                    logger.error('附件命名失败:', nameErr.message);
                    // codex 47 M-2：清理 multer 临时文件防垃圾残留
                    try { fs.unlinkSync(f.path); } catch (_) { /* ignore */ }
                    continue;
                }
                const finalPath = path.join(targetDir, finalName);
                try {
                    fs.renameSync(f.path, finalPath);
                } catch (e) {
                    logger.error('附件移动失败:', e.message);
                    // codex 47 M-2：清理 multer 临时文件防垃圾残留
                    try { fs.unlinkSync(f.path); } catch (_) { /* ignore */ }
                    continue;
                }

                // 入库（file_name 存相对路径，方便 GET 访问；v1.72.0 写入 attachment_seq）
                const relPath = path.relative(UPLOAD_DIR, finalPath).replace(/\\/g, '/');
                const result = await dbRunAsync(
                    `INSERT INTO collab_attachments
                        (collab_request_id, attachment_type, file_name, original_name,
                         uploaded_by, uploaded_by_name, attachment_seq)
                     VALUES (?, ?, ?, ?, ?, ?, ?)`,
                    [id, attachment_type, relPath, f.originalname, userId, userName, fileSeq]
                );
                inserted.push({
                    id: result.lastID,
                    attachment_type,
                    file_name: relPath,
                    original_name: f.originalname,
                    size: f.size
                });
            }

            // v1.77.0 codex 83 M-3：全部文件落盘/入库失败时不能返回成功（原行为"已上传 0 个附件"+200，
            //   前端会误报成功提示；files.length>0 但 inserted=0 必为异常路径，所有类型统一收紧）
            if (inserted.length === 0) {
                cleanupTempFiles();
                return res.status(500).json({ error: '附件上传失败（文件落盘或入库异常），请重试', code: 'ATTACHMENT_PERSIST_FAILED' });
            }

            insertCollabLog(id, 'ATTACH_UPLOAD', userId, userName, `上传 ${inserted.length} 个 ${attachment_type} 附件`);

            // 清理空的 _pending 子目录
            try {
                const pendingDir = path.join(COLLAB_UPLOAD_BASE, '_pending', String(id));
                if (fs.existsSync(pendingDir) && fs.readdirSync(pendingDir).length === 0) {
                    fs.rmdirSync(pendingDir);
                }
            } catch (e) { /* ignore */ }

            // 取数交付质量记录 v3.0 Commit E + #68 D2：每个 example_xlsx 都预检，合并提示；只提示不拦断。
            //   template_warnings = 需提示的失败项（不含 NON_XLSX）；template_warning = 数组首项（旧字段）。
            let templateWarnings = [];
            if (attachment_type === 'example_xlsx') {
                for (const tpl of inserted.filter(a => a.attachment_type === 'example_xlsx')) {
                    const chk = collabSubmitHelpers.checkTemplateReadable(tpl.file_name, tpl.original_name);
                    if (!chk.ok && chk.reason !== 'NON_XLSX') {
                        templateWarnings.push({ ok: false, reason: chk.reason, original_name: tpl.original_name });
                    }
                }
            }
            const templateWarning = templateWarnings[0] || null;

            res.json({
                message: `已上传 ${inserted.length} 个附件`,
                attachments: inserted,
                template_warning: templateWarning,
                template_warnings: templateWarnings,
            });
        } catch (err) {
            logger.error('上传协作单附件失败:', err);
            cleanupTempFiles();
            res.status(500).json({ error: err.message });
        }
    }
);

// 8. 删除附件
//    v1.71.0 权限矩阵（按"前置闸门 + 状态/类型二级限制"两阶段）：
//
//    ⏤ 阶段 0（最高优先级，硬阻断）：软删除守卫
//      - archived_at 非空 → 409 PARENT_SOFT_ARCHIVED（任何人不可改，含 admin）
//
//    ⏤ 阶段 1（按人锁前置闸门，v1.71.0 引入，方案 §2.2 + v0.1 D5）：
//      checkAttachmentOwnerOrAdmin(att, req.user)
//      - admin 任何 attachment 都可越权 → 通过
//      - 非 admin 仅 attachment.uploaded_by === req.user.id 通过；其余 403 ATTACHMENT_OWNER_LOCKED
//      - publisher 不再越权（v1.66 前历史能力被 v0.1 D5 B1-锁 收回；其他 endpoint 的 isPrivileged 不动）
//
//    ⏤ 阶段 2（通过闸门后的状态/类型二级限制）：
//      - ARCHIVED 协作单：仅 admin（owner 非 admin 已无法走到这里，admin 兜底）→ 403 PARENT_ARCHIVED_LOCKED
//      - failed 附件：admin 任何状态可清；非 admin 仅 PENDING/PENDING_ASSIGN/SUBMITTED 可清（已由阶段 1 限定 = 上传人本人）
//      - DONE 协作单 + result_* 类型：非 admin 当前 developer 仅可删自己上传的（owner 闸门已强制）；
//                                       非 result_* 类型（screenshot/example_xlsx）：仅 admin
//      - 其他状态（PENDING_ASSIGN/PENDING/SUBMITTED）：owner 闸门已强制，无额外限制
//
//    历史 mismatch 注意：v1.70.5 ADMIN_SUBMIT_ON_BEHALF 兜底产生的 result_* 由 admin 上传，
//      原 developer 在 v1.71.0 后无法自助修改，需找 admin 重传（见 scripts/probe-result-attachment-owner-consistency.js）
routerAfterErr.delete('/api/collab/attachments/:attId', authenticateToken, requireNonViewer, async (req, res) => {
    const { attId } = req.params;
    const userId = req.user.id;
    const userName = req.user.display_name || req.user.username;
    const isAdmin = req.user.role === 'admin';

    try {
        const att = await dbGetAsync('SELECT * FROM collab_attachments WHERE id = ?', [attId]);
        if (!att) return res.status(404).json({ error: '附件不存在' });

        const parent = await dbGetAsync(
            'SELECT id, status, developer_id, archived_at FROM collab_requests WHERE id = ?',
            [att.collab_request_id]
        );
        if (!parent) return res.status(404).json({ error: '协作单不存在' });

        // 软删除（v1.66.2）：任何人不可改附件（含 failed 历史）
        if (collabSubmitHelpers.isSoftArchived(parent)) {
            return res.status(409).json({
                error: '协作单已作废，不可改动附件',
                code: 'PARENT_SOFT_ARCHIVED'
            });
        }

        // v1.71.0 方案 §2.2 + v0.1 D5：按人锁前置闸门
        //   - 仅 admin 可越权操作他人附件；publisher 不再越权（v1.66 前历史能力被 v0.1 B1-锁 收回）
        //   - 闸门后的业务分支按 attachment_type / status 做精细化拒绝（保留细分错误码）
        //   - ARCHIVED 状态下 admin 兜底逻辑在闸门后继续生效（admin 走通闸门进入分支）
        const ownerCheck = collabSubmitHelpers.checkAttachmentOwnerOrAdmin(att, req.user);
        if (!ownerCheck.ok) {
            return res.status(403).json({ error: ownerCheck.reason, code: ownerCheck.code });
        }

        // ARCHIVED 归档锁定（v1.67.1）：仅 admin 可改
        // 注：闸门已让"非 admin 他人"在 ATTACHMENT_OWNER_LOCKED 处被拦截；
        //     此处 isFinalArchived 分支仅拦截"非 admin 上传人本人"——
        //     归档后即使是上传人本人也不能改，仅 admin 兜底
        if (collabSubmitHelpers.isFinalArchived(parent)) {
            if (!isAdmin) {
                return res.status(403).json({
                    error: '协作单已归档锁定，仅管理员可改附件',
                    code: 'PARENT_ARCHIVED_LOCKED'
                });
            }
        } else if (att.status === 'failed') {
            // v1.70.0 方案 §1.2：failed 附件跨状态分支（codex 24 审 #1 改正向白名单）
            //   - admin 任何状态都可删（含 failed 历史清理）
            //   - 非管理员仅 PENDING/PENDING_ASSIGN/SUBMITTED 三态可删（未来新增状态默认拒绝）
            //   - "uploaded_by 本人"约束已由前置闸门 checkAttachmentOwnerOrAdmin 强制（v1.71.0）
            //   - DONE / ARCHIVED 等其他状态下 failed 仅 admin 可清（保留作为审计证据）
            if (!isAdmin) {
                const FAILED_DELETE_ALLOWED_STATES = ['PENDING', 'PENDING_ASSIGN', 'SUBMITTED'];
                if (!FAILED_DELETE_ALLOWED_STATES.includes(parent.status)) {
                    return res.status(403).json({
                        error: `当前状态（${parent.status}）下 failed 附件仅管理员可清理（保留作为审计证据）`,
                        code: 'FAILED_KEEP_FOR_AUDIT'
                    });
                }
                // owner 检查已在前置闸门完成，此处分支不再判（v1.71.0 publisher 越权收权）
            }
        } else if (parent.status === 'DONE') {
            // DONE 状态：开发本人可改自己单的 result_* 交付物（用于修改后重走 smoke test）
            // 截图/example_xlsx 是 admin 创建产物，仅 admin 可改
            // 附件压缩包支持 C6（用户 2026-09-09 裁定 P4「接删除入口」）：result_extra 与 rd/rs 同组——DONE 下当前开发或 admin 可删；不套用「最后一个」警示（补充材料非必备）
            const isResultType = collabVersioning.VERSIONED_DELIVERY_ATTACHMENT_TYPES.includes(att.attachment_type);
            const isCurrentDeveloper = Number(parent.developer_id) === Number(userId) && Number(parent.developer_id) !== 0;
            if (isResultType) {
                if (!isCurrentDeveloper && !isAdmin) {
                    return res.status(403).json({
                        error: '已完成状态下仅当前开发或管理员可改交付物',
                        code: 'NOT_CURRENT_DEVELOPER'
                    });
                }
            } else {
                if (!isAdmin) {
                    return res.status(403).json({
                        error: '截图/数据模板仅管理员可改',
                        code: 'NOT_ADMIN_FOR_TYPE'
                    });
                }
            }
        }
        // 其他状态（PENDING_ASSIGN / PENDING / SUBMITTED）：
        //   v1.71.0 前：上传人本人或 admin/publisher 可删
        //   v1.71.0 后：owner 检查已由前置闸门 checkAttachmentOwnerOrAdmin 强制（publisher 越权收权）
        //   本分支不再额外判，直接走删除流程

        // 删数据库记录
        await dbRunAsync('DELETE FROM collab_attachments WHERE id = ?', [attId]);

        // 删物理文件（v1.70.0：走 resolveAttachmentPath 防越界）
        try {
            const fullPath = collabSubmitHelpers.resolveAttachmentPath(att.file_name);
            if (fs.existsSync(fullPath)) fs.unlinkSync(fullPath);
        } catch (e) {
            logger.error('删除附件物理文件失败:', e.message);
        }

        const logSuffix = att.status === 'failed' ? `（failed seq=${att.failed_attempt_seq}）` : '';
        insertCollabLog(att.collab_request_id, 'ATTACH_DELETE', userId, userName,
            `删除附件 ${att.original_name}${logSuffix}`);
        res.json({ message: '附件已删除' });
    } catch (err) {
        logger.error('删除协作单附件失败:', err);
        res.status(500).json({ error: err.message });
    }
});

    return { router, routerAfterErr };
};

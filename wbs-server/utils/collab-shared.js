// 数据协作与平台共用。业务原文保留原缩进，多行模板内部不得改写。
const path = require('path');
const { ARCHIVE_EXTS, ARCHIVE_SIZE_BY_EXT, ARCHIVE_MAX_SIZE } = require('./attachment-archive');

// 部门枚举（与前端常量同步，校验入参合法性）
const COLLAB_REQUESTER_DEPTS = [
    '市场营销部', '交付运营部', '财务管理部', '人事行政部',
    '审计风控部', '信息技术部', '安全保卫部', '其他归口部门',
    '董事会', '公司高管',
    '华北分公司', '华东分公司', '华南分公司', '华西分公司',
    '华中分公司', '西南分公司', '西北分公司',
    '杭州区域', '浙北区域', '浙南区域',
    '示例关联方B', '示例关联方C', '示例集团关联方A', '示例关联方D', '示例海外子公司',
    '其他',
    '系统自动'  // v1.74.0 需求跟踪 M-7：FDL Webhook 等系统侧来源专用，前端按部门统计时单独分组（collab 业务侧不会主动选，共享常量无破坏性影响）
];

// v1.70.4 codex 30 审 #5：手机号脱敏 helper，用于日志输出避免明文进审计/服务日志
//   规则：保留前 3 位 + 末 4 位，中间 4 位 ****；非 11 位输入返回 '[invalid_phone]' 不暴露原文
function maskPhone(phone) {
    if (phone == null || typeof phone !== 'string') return '[invalid_phone]';
    const trimmed = phone.trim();
    if (!/^1\d{10}$/.test(trimmed)) return '[invalid_phone]';
    return `${trimmed.slice(0, 3)}****${trimmed.slice(7)}`;
}

// 各 attachment_type 的扩展名白名单 + 大小上限（字节）
// 方案 §5.4：screenshot=10MB / example_xlsx 分级 / result_data=100MB / result_script=1MB / pdf=10MB
// v1.72.0：pdf 类型一并清理（生产 0 行 + grep 0 真实业务调用 + 前端无入口）
// v1.77.0：screenshot 放开 .pdf（原始单据常为 OA 导出 PDF）——⚠️ 导出截图（submit-export 的
//   result_data_screenshot）共享本规则但业务语义=屏幕截图，已在该入口单独排除 .pdf，改本规则时同步审视
// v1.77.0：新增 data_scope（数据范围说明，如"A部门,B部门…"）——独立类型，
//   不复用 example_xlsx：质量校验列对齐按 attachment_type='example_xlsx' 取模板，data_scope 天然不参与比对
// 附件压缩包支持方案 D6/D11（2026-09-09）：screenshot（原始单据）/ data_scope（数据范围说明）两类型放开
//   压缩包（≤50MB 特例，exts 追加 ARCHIVE_EXTS + sizeByExt 改用 ARCHIVE_SIZE_BY_EXT）——建单时的需求材料
//   场景，用户可能打包上传多份佐证材料。example_xlsx（模板输入）/ result_data / result_script（交付物，
//   C4 范围）本次不动。安全口径同 D11：不做 magic-bytes/不解压/不嗅探。⚠️ 协作附件下载走 `/uploads` 静态服务
//   （UPLOADS_PROTECTED_DIRS 不含 collab/，无登录门、无 attachment 头，靠不可猜文件名），与既有 pdf/xlsx
//   同口径、非本次新引入的暴露面；是否收口为鉴权下载见方案 R1b / 待追认 P3（Opus 预筛 C3 M1 订正原「鉴权下载」误述）。
const COLLAB_ATTACHMENT_RULES = {
    screenshot:     { exts: ['.png','.jpg','.jpeg','.gif','.webp','.pdf'].concat(ARCHIVE_EXTS),           sizeByExt: ARCHIVE_SIZE_BY_EXT,                defaultSize: 10  * 1024 * 1024 },
    example_xlsx:   { exts: ['.xlsx','.xls','.pdf','.docx','.png','.jpg','.jpeg','.gif','.webp'],         sizeByExt: { '.xlsx': 100*1024*1024, '.xls': 100*1024*1024 }, defaultSize: 10  * 1024 * 1024 },
    data_scope:     { exts: ['.xlsx','.xls','.txt'].concat(ARCHIVE_EXTS),                                  sizeByExt: ARCHIVE_SIZE_BY_EXT,                defaultSize: 10  * 1024 * 1024 },
    result_data:    { exts: ['.xlsx','.xls'],                                                             sizeByExt: null,                              defaultSize: 100 * 1024 * 1024 },
    result_script:  { exts: ['.sql','.txt'],                                                              sizeByExt: null,                              defaultSize: 1   * 1024 * 1024 },
    // 附件压缩包支持方案 D7（2026-09-09）：result_extra——协作交付新类型，补充材料压缩包，仅 zip/rar/7z，
    // 每个 ≤50MB（ARCHIVE_MAX_SIZE），0..5 个，非必备快照成员（约束在 groupUploadedDeliveryFiles /
    // activateNewVersion 两处各自校验，见 utils/collab-submit-helpers.js §4 与 utils/collab-attachment-versioning.js §3.1）。
    result_extra:   { exts: ARCHIVE_EXTS,                                                                  sizeByExt: null,                              defaultSize: ARCHIVE_MAX_SIZE }
};

// 全部允许的扩展名（联合白名单，multer fileFilter 用）
const COLLAB_ALLOWED_EXTS_UNION = Array.from(new Set(
    Object.values(COLLAB_ATTACHMENT_RULES).flatMap(r => r.exts)
));

// 扩展名规范化（codex 六审 L-3）：trim + 拒绝控制字符 + 转小写
function normalizeAttachmentExt(filename) {
    const trimmed = String(filename || '').trim();
    if (!trimmed) return '';
    if (/[\x00-\x1F\x7F]/.test(trimmed)) return '';
    return path.extname(trimmed).toLowerCase().trim();
}

const COLLAB_CHAT_ADMIN_ID = 3;  // 示例用户A（user.id=3），数据协作模块固定 admin 群成员
// v1.79.x：内置 admin 占位账号（user.id=1，username=admin）——无真人、无手机号/钉钉号。
//   它不能作为群成员入"拉起讨论群"（拉群会因无钉钉号失败）；平台方角色已由固定群成员示例用户A代表。
const BUILTIN_ADMIN_USER_ID = 1;
// v1.79.x codex 审 medium-1：群成员加入统一走此 helper，排除"内置 admin 占位账号 + 无效/占位 id"。
//   覆盖所有成员来源（触发人 / 对接人 / 开发 / assigned_to），不止触发人那一路——
//   防 id=1 经业务字段（被指派为对接人/开发）进群仍导致拉群失败。Set 自动去重。
//   注意：示例用户A(COLLAB_CHAT_ADMIN_ID=3) 是正整数且 ≠1，走本 helper 照常加入。
function addRealChatMember(memberSet, rawId) {
    const uid = Number(rawId);
    if (Number.isSafeInteger(uid) && uid > 0 && uid !== BUILTIN_ADMIN_USER_ID) {
        memberSet.add(uid);
    }
}

module.exports = {
    COLLAB_REQUESTER_DEPTS, maskPhone, COLLAB_ATTACHMENT_RULES, COLLAB_ALLOWED_EXTS_UNION,
    normalizeAttachmentExt, COLLAB_CHAT_ADMIN_ID, addRealChatMember
};

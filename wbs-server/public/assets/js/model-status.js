// ==================== 模型状态对应表（目录页与模型页共用）====================
// #121 C3a-1：原内联于 Model_Center.html 的四样（MDC_STATUS_CLASS / mdcWarnedStatuses / mdcStatusClass / MODEL_STATUS_MAP）
// 原样搬到本文件，让不能引用 model-catalog.js 的页面也能用同一份对应表。经典脚本，顶层声明，没有模块导出。
//
// ── 模型状态 → 徽章 class 片段白名单（状态徽章统一 S3·方案 §2.5 明文五值）──────────
//   页面走**新语义模式**（方案 §2.2 双模式契约）：直接输出 `u-status-badge sem-*`，
//   页内不写任何 sem-* 规则、不写色值——样式只在共享层 components.css。
//   ⚠️ 徽章走 **DOM API**（mdcEl 的 className 字符串拼接）而非模板串，
//   守卫的模板串扫描覆盖不到，故 renderGate 按 `mdcStatusClass(` 调用形态锁定。
//   映射为方案 §2.5 直接拍板（原实现只有绿/灰二值，无法做"原色最近层"验证——如实记录）：
//     CREATED 规划中→wait／DEVELOPING 开发中→active／REVIEWING 待验收→review／
//     ONLINE 已上线→done／OFFLINE 已下线→wait（2026-11-19 用户定：已下线改灰，原为 archived）
const MDC_STATUS_CLASS = Object.freeze({
    CREATED: 'sem-wait',
    DEVELOPING: 'sem-active',
    REVIEWING: 'sem-review',
    ONLINE: 'sem-done',
    OFFLINE: 'sem-wait',
});

const mdcWarnedStatuses = new Set();

function mdcStatusClass(status) {
    if (Object.prototype.hasOwnProperty.call(MDC_STATUS_CLASS, status)) return MDC_STATUS_CLASS[status];
    const key = String(status);
    if (!mdcWarnedStatuses.has(key)) {
        mdcWarnedStatuses.add(key);
        console.warn('[model-status.mdcStatusClass] 状态值不在徽章白名单内，徽章降级为默认等待态：', status);
    }
    return '';
}

const MODEL_STATUS_MAP = {
    'CREATED': '规划中',
    'DEVELOPING': '开发中',
    'REVIEWING': '待验收',
    'ONLINE': '已上线',
    'OFFLINE': '已下线'
};

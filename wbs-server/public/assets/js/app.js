const SERVER_URL = 'http://localhost:3000'; // 如果远程访问需要调整
const API_URL = window.location.protocol === 'file:'
    ? `${SERVER_URL}/api`
    : '/api';

// 共享常量（C4，20260714·方案v1.2项1）：系统迭代+数据修正两模块共用的需求方部门清单。
// 逐字取自数据修正现行常量（Data_Correction.html 改造前 CORRECTION_REQUESTER_DEPTS），不擅自增删。
// 改这里两处引用页都会连带变化，注意回归。
window.PLATFORM_REQUESTER_DEPTS = [
    '市场营销部', '交付运营部', '财务管理部', '人事行政部', '审计风控部', '信息技术部', '安全保卫部', '其他归口部门',
    '董事会', '公司高管', '华北分公司', '华东分公司', '华南分公司', '华西分公司', '华中分公司', '西南分公司', '西北分公司',
    '杭州区域', '浙北区域', '浙南区域', '示例关联方B', '示例关联方C', '示例集团关联方A', '示例关联方D', '示例海外子公司', '其他'
];
let currentUser = null;  // 当前登录用户

// ==================== 全局工具函数 ====================

// 是否为开发环境（控制日志输出）
const IS_DEV = window.location.hostname === 'localhost' || window.location.hostname === '127.0.0.1';

// 日志工具：仅开发环境输出
const logger = {
    log: (...args) => IS_DEV && console.log('[App]', ...args),
    warn: (...args) => IS_DEV && console.warn('[App]', ...args),
    error: (...args) => console.error('[App]', ...args) // 错误日志始终输出
};

// ==================== Toast 消息组件 ====================

/**
 * 显示 Toast 消息（替代 alert）
 * @param {string} message - 消息内容
 * @param {string} type - 消息类型: 'success' | 'error' | 'warning' | 'info'
 * @param {number} duration - 显示时长（毫秒），默认 3000
 */
function showToast(message, type = 'info', duration = 3000) {
    // 确保容器存在
    let container = document.getElementById('toast-container');
    if (!container) {
        container = document.createElement('div');
        container.id = 'toast-container';
        container.style.cssText = 'position:fixed;top:20px;right:20px;z-index:10000;display:flex;flex-direction:column;gap:10px;';
        document.body.appendChild(container);
    }

    // 图标和颜色映射 (SVG图标)
    // 〔通知统一 N1·D8·2026-08-09〕四色由 500 系升 600 系：#10b981→#059669 / #ef4444→#dc2626 /
    //   #f59e0b→#d97706 / #3b82f6→#2563eb。动因＝反馈原则收敛后保留下来的 toast 全是错误/幂等/引导类，
    //   恰恰最需要读得清，而原 warning 白字对比度仅 2.15（升后四色白字对比度 3.19-5.17）。
    //   属明度级变化，contract 其余部分（SVG 图标/实底白字/堆叠/点击可关/默认 3000ms/escapeHtml）不动。
    const config = {
        success: { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>', bg: '#059669', color: '#fff' },
        error: { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><line x1="18" y1="6" x2="6" y2="18"/><line x1="6" y1="6" x2="18" y2="18"/></svg>', bg: '#dc2626', color: '#fff' },
        warning: { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>', bg: '#d97706', color: '#fff' },
        info: { icon: '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="16" x2="12" y2="12"/><line x1="12" y1="8" x2="12.01" y2="8"/></svg>', bg: '#2563eb', color: '#fff' }
    };
    const { icon, bg, color } = config[type] || config.info;

    // 创建 Toast 元素
    const toast = document.createElement('div');
    toast.style.cssText = `
        display:flex;align-items:center;gap:10px;
        padding:12px 20px;border-radius:8px;
        background:${bg};color:${color};
        box-shadow:0 4px 12px rgba(0,0,0,0.15);
        font-size:0.95em;min-width:200px;max-width:400px;
        animation:toastSlideIn 0.3s ease;
        cursor:pointer;
    `;
    toast.innerHTML = `<span>${icon}</span><span>${escapeHtml(message)}</span>`;

    // 点击关闭
    toast.onclick = () => removeToast(toast);
    container.appendChild(toast);

    // 自动移除
    setTimeout(() => removeToast(toast), duration);
}

// 移除 Toast
function removeToast(toast) {
    if (!toast || !toast.parentNode) return;
    toast.style.animation = 'toastSlideOut 0.3s ease';
    setTimeout(() => toast.remove(), 300);
}

// 添加 Toast 动画样式
(function initToastStyles() {
    if (document.getElementById('toast-styles')) return;
    const style = document.createElement('style');
    style.id = 'toast-styles';
    style.textContent = `
        @keyframes toastSlideIn {
            from { transform: translateX(100%); opacity: 0; }
            to { transform: translateX(0); opacity: 1; }
        }
        @keyframes toastSlideOut {
            from { transform: translateX(0); opacity: 1; }
            to { transform: translateX(100%); opacity: 0; }
        }
    `;
    document.head.appendChild(style);
})();

// ==================== 全局 Loading 组件 ====================

/**
 * 显示全局加载遮罩
 * @param {string} text - 加载提示文字
 */
function showLoading(text = '加载中...') {
    let overlay = document.getElementById('global-loading');
    if (!overlay) {
        overlay = document.createElement('div');
        overlay.id = 'global-loading';
        overlay.style.cssText = `
            position:fixed;top:0;left:0;width:100%;height:100%;
            background:rgba(255,255,255,0.8);z-index:9999;
            display:flex;flex-direction:column;align-items:center;justify-content:center;
        `;
        overlay.innerHTML = `
            <div style="width:40px;height:40px;border:4px solid #e2e8f0;border-top-color:#d97706;border-radius:50%;animation:spin 1s linear infinite;"></div>
            <div id="loading-text" style="margin-top:15px;color:#4a5568;font-size:0.95em;">${escapeHtml(text)}</div>
        `;
        document.body.appendChild(overlay);

        // 添加旋转动画
        if (!document.getElementById('loading-styles')) {
            const style = document.createElement('style');
            style.id = 'loading-styles';
            style.textContent = '@keyframes spin { to { transform: rotate(360deg); } }';
            document.head.appendChild(style);
        }
    } else {
        overlay.style.display = 'flex';
        const textEl = document.getElementById('loading-text');
        if (textEl) textEl.textContent = text;
    }
}

/**
 * 隐藏全局加载遮罩
 */
function hideLoading() {
    const overlay = document.getElementById('global-loading');
    if (overlay) overlay.style.display = 'none';
}

// ==================== 防抖与节流工具 ====================

/**
 * 防抖函数：延迟执行，期间重复调用会重置计时器
 * @param {Function} fn - 要执行的函数
 * @param {number} delay - 延迟时间（毫秒）
 * @returns {Function} 防抖后的函数
 */
function debounce(fn, delay = 300) {
    let timer = null;
    return function (...args) {
        clearTimeout(timer);
        timer = setTimeout(() => fn.apply(this, args), delay);
    };
}

/**
 * 节流函数：固定时间间隔内只执行一次
 * @param {Function} fn - 要执行的函数
 * @param {number} interval - 间隔时间（毫秒）
 * @returns {Function} 节流后的函数
 */
function throttle(fn, interval = 300) {
    let lastTime = 0;
    return function (...args) {
        const now = Date.now();
        if (now - lastTime >= interval) {
            lastTime = now;
            fn.apply(this, args);
        }
    };
}

// ==================== 按钮防重复提交工具 ====================

/**
 * 设置按钮为加载状态（防止重复提交）
 * @param {HTMLElement|string} btn - 按钮元素或ID
 * @param {string} loadingText - 加载中显示的文字
 * @returns {string} 原始按钮文字（用于恢复）
 */
function setButtonLoading(btn, loadingText = '处理中...') {
    const button = typeof btn === 'string' ? document.getElementById(btn) : btn;
    if (!button) return '';
    const originalText = button.innerHTML;
    button.disabled = true;
    button.dataset.originalText = originalText;
    button.innerHTML = `<span style="display:inline-flex;align-items:center;gap:5px;"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="10"/><polyline points="12 6 12 12 16 14"/></svg> ${loadingText}</span>`;
    button.style.opacity = '0.7';
    return originalText;
}

/**
 * 恢复按钮状态
 * @param {HTMLElement|string} btn - 按钮元素或ID
 * @param {string} originalText - 原始文字（可选，会自动从 dataset 读取）
 */
function resetButtonLoading(btn, originalText) {
    const button = typeof btn === 'string' ? document.getElementById(btn) : btn;
    if (!button) return;
    button.disabled = false;
    button.innerHTML = originalText || button.dataset.originalText || '提交';
    button.style.opacity = '1';
}

// ==================== 模态框统一管理 ====================

/**
 * 初始化模态框交互（ESC关闭、遮罩点击关闭）
 * 在页面加载后自动调用
 */
function initModalInteractions() {
    // ESC 键关闭所有模态框
    document.addEventListener('keydown', (e) => {
        if (e.key === 'Escape') {
            document.querySelectorAll('.modal').forEach(modal => {
                if (modal.style.display === 'flex' || modal.style.display === 'block') {
                    modal.style.display = 'none';
                }
            });
        }
    });

    // 点击遮罩层关闭模态框
    document.querySelectorAll('.modal').forEach(modal => {
        modal.addEventListener('click', (e) => {
            if (e.target === modal) {
                modal.style.display = 'none';
            }
        });
    });
}

// 页面加载后初始化模态框交互
document.addEventListener('DOMContentLoaded', () => {
    // 延迟执行，确保所有模态框都已渲染
    setTimeout(initModalInteractions, 100);
});

// ==================== 兼容性：保留 alert 但推荐使用 showToast ====================
// 可以在全局替换 alert 为 showToast，但为了兼容性暂时保留

// SVG图标模板
const SVG_ICONS = {
    clipboard: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2"/><rect x="8" y="2" width="8" height="4" rx="1" ry="1"/></svg>',
    // 故障记录（#205）：警示三角形，线框风格同上
    alertTriangle: '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>',
};

// HTML转义工具函数
function escapeHtml(text) {
    if (text === null || text === undefined) return '';
    return text.toString()
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#039;");
}

// 日期格式化工具函数: YYYY年MM月DD日 HH:mm:ss
function formatDate(dateInput) {
    if (!dateInput) return '未知时间';
    const date = new Date(dateInput);
    if (isNaN(date.getTime())) return '无效时间';

    const year = date.getFullYear();
    const month = String(date.getMonth() + 1).padStart(2, '0');
    const day = String(date.getDate()).padStart(2, '0');
    const hours = String(date.getHours()).padStart(2, '0');
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const seconds = String(date.getSeconds()).padStart(2, '0');

    return `${year}年${month}月${day}日 ${hours}:${minutes}:${seconds}`;
}

/**
 * 统一日期格式化工具（支持 UTC 和本地时间自动转换）
 * @param {string|Date} dateInput - 日期字符串或 Date 对象
 * @param {string} style - 格式样式: 'full' | 'short' | 'dateOnly' | 'timeOnly' | 'minute'
 * @returns {string} 格式化后的日期字符串
 */
function formatDateTimeUnified(dateInput, style = 'full') {
    if (!dateInput) return '-';

    let d;
    if (dateInput instanceof Date) {
        d = dateInput;
    } else {
        // 服务器数据库存储的是本地时间（北京时间），直接解析显示
        let dateStr = String(dateInput);
        // 将 SQLite 格式转换为 ISO 格式（不添加 Z，保持本地时间）
        if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(dateStr)) {
            dateStr = dateStr.replace(' ', 'T');
        }
        d = new Date(dateStr);
    }

    if (isNaN(d.getTime())) return '无效时间';

    const year = d.getFullYear();
    const month = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    const hours = String(d.getHours()).padStart(2, '0');
    const minutes = String(d.getMinutes()).padStart(2, '0');
    const seconds = String(d.getSeconds()).padStart(2, '0');

    // 默认（以及 full 和 short）都返回完整格式：YYYY-MM-DD HH:mm:ss
    // 如果明确只需要日期或时间，才分别处理
    if (style === 'dateOnly') {
        return `${year}-${month}-${day}`;
    }
    if (style === 'timeOnly') {
        return `${hours}:${minutes}:${seconds}`;
    }
    // 'minute'：YYYY-MM-DD HH:mm（不显示秒）——系统迭代页时间格式统一 20260804（锚点 D3/D9）新增。
    //   ⚠️ 刻意作为**新分支**加入，full / short / dateOnly / timeOnly 四种既有语义原样不动：本文件被四个页面
    //     共用（Model_Center 16 处 / My_Workspace 4 / admin.js 3 / Sys_Iteration 17），改现有分支会连带改另三页，
    //     而本次拍板范围只统一系统迭代页（D11）。
    if (style === 'minute') {
        return `${year}-${month}-${day} ${hours}:${minutes}`;
    }

    return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`;
}

/**
 * 格式化工时（秒数）为人性化显示
 * 规则：
 * - < 1分钟: XX秒
 * - < 1小时: XX分XX秒
 * - < 1天: XX小时XX分
 * - >= 1天: X天XX小时XX分
 * @param {number} totalSeconds - 总秒数
 * @returns {string} 格式化后的字符串
 */
function formatDuration(totalSeconds) {
    if (!totalSeconds || totalSeconds <= 0) return '-';

    const days = Math.floor(totalSeconds / 86400);
    const hours = Math.floor((totalSeconds % 86400) / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const seconds = totalSeconds % 60;

    // 两位数格式化（天除外）
    const pad = (n) => String(n).padStart(2, '0');

    if (days > 0) {
        // >= 1天: X天XX小时XX分
        return `${days}天${pad(hours)}小时${pad(minutes)}分`;
    } else if (hours > 0) {
        // < 1天: XX小时XX分
        return `${pad(hours)}小时${pad(minutes)}分`;
    } else if (minutes > 0) {
        // < 1小时: XX分XX秒
        return `${pad(minutes)}分${pad(seconds)}秒`;
    } else {
        // < 1分钟: XX秒
        return `${seconds}秒`;
    }
}

// ==================== 认证相关 ====================

// 获取存储的token
function getToken() {
    return localStorage.getItem('token');
}

// 获取带认证头的请求选项
function getAuthHeaders() {
    const token = getToken();
    return token ? { 'Authorization': `Bearer ${token}` } : {};
}

// 带认证的fetch请求
async function authFetch(url, options = {}) {
    const headers = {
        ...options.headers,
        ...getAuthHeaders()
    };

    const response = await fetch(url, { ...options, headers });

    // 如果返回401,跳转到登录页 (403是权限不足，不应退出)
    if (response.status === 401) {
        logout();
        return null;
    }

    return response;
}

// 离开的文档不再处理未完成的认证请求。通过代次区分从页面缓存恢复后的新请求。
let authPageGeneration = 0;
window.addEventListener('pagehide', () => { authPageGeneration++; });

// 检查登录状态
async function checkAuth({ updateUser = true } = {}) {
    const token = getToken();
    const generation = authPageGeneration;
    const isCurrent = () => generation === authPageGeneration && token === getToken();
    if (!token) {
        window.location.href = '/login.html';
        return false;
    }

    try {
        const res = await fetch(`${API_URL}/auth/me`, {
            headers: getAuthHeaders()
        });

        if (!isCurrent()) return false;
        if (res.ok) {
            const user = await res.json();
            if (!isCurrent()) return false;
            currentUser = user;
            if (updateUser) updateUserUI();
            return true;
        } else {
            logout();
            return false;
        }
    } catch (e) {
        if (!isCurrent()) return false;
        console.error('认证检查失败', e);
        logout();
        return false;
    }
}

// 退出登录
function logout() {
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    window.location.href = '/login.html';
}

// 更新用户界面显示
function updateUserUI() {
    const profileArea = document.getElementById('userProfileArea');
    if (profileArea && currentUser) {
        const roleText = currentUser.role === 'admin' ? '管理员' :
            (currentUser.role === 'publisher' ? '发布者' :
                (currentUser.role === 'viewer' ? '查看者' : '开发者'));

        const avatarChar = currentUser.display_name ? currentUser.display_name[0].toUpperCase() : 'U';

        // 构造下拉菜单项
        let menuItems = '';
        if (currentUser.role === 'admin') {
            menuItems += `<a href="/admin.html" style="text-decoration:none;">👥 用户管理</a>`;
            // 周期取数推送（仅 admin 独立新模块，2026-07 集成点3）：镜像"用户管理"同款 admin-only
            // 下拉入口——不进普通导航栏（会要求同步改 11 个既有页面的导航栏 HTML，超出该模块新增范围），
            // 复用这个已存在于每一页的 profile 下拉菜单即可让 admin 全站可发现，无需改动任何既有页面。
            menuItems += `<a href="/Periodic_Fetch.html" style="text-decoration:none;">📅 周期取数推送</a>`;
            // 零星事项台账（仅 admin·2026-08-01 用户验收裁定入口位置，2026-08-02 用户验收裁定改独立页）：
            //   入口置于「周期取数推送」同级下方——同款 admin-only 下拉先例免改 12 页导航栏 HTML。
            //   原实现挂在 Sys_Iteration.html 内嵌弹层面板（?quicklog=1 深链自动打开），浏览器验收后
            //   改造成独立页 Quick_Log.html（平铺列表，不再是弹层），深链参数随之作废，直链目标页即可。
            menuItems += `<a href="/Quick_Log.html" style="text-decoration:none;">📋 零星事项</a>`;
            // 数据开发换壳（issue_lite）：极简台账页替换导航"数据开发"入口后，重型页 Issue_Tracker
            //   挪到本 admin-only 下拉（照上方"周期取数推送"同款先例，免改各页导航栏 HTML）——
            //   普通用户/开发只用极简台账页，admin 需完整协作能力（指派/改派/拉群/评估/历史）时从这里进重型页。
            menuItems += `<a href="/Issue_Tracker.html" style="text-decoration:none;">🗂️ 数据开发（完整版）</a>`;
            // 历史台账归档（仅 admin·新增独立只读模块，2026-08-20 方案 §5/§8 D1 拍板：入口=admin
            //   头像下拉菜单）——同款 admin-only 下拉先例（周期取数推送/零星事项/数据开发完整版），
            //   免改各页导航栏 HTML。
            menuItems += `<a href="/Legacy_Archive.html" style="text-decoration:none;">📦 历史台账归档</a>`;
        }
        menuItems += `<a href="#" onclick="openChangePasswordModal()">🔑 修改密码</a>`;
        menuItems += `<a href="#" onclick="logout()" style="color:#e53e3e;">🚪 退出登录</a>`;

        profileArea.innerHTML = `
            <div class="dropdown">
                <div class="user-profile">
                    <div class="avatar-circle">${avatarChar}</div>
                    <div class="profile-info">
                        <span class="profile-name">${currentUser.display_name}</span>
                        <span class="profile-role">${roleText}</span>
                    </div>
                    <span style="font-size:0.8em;color:#a0aec0;">▼</span>
                </div>
                <div class="dropdown-content">
                    ${menuItems}
                </div>
            </div>
        `;
        refreshITLedgerEntry(profileArea);
    }

    // 根据角色显示/隐藏发布任务区域
    const publishSection = document.getElementById('publishSection');
    if (publishSection) {
        // 管理员 OR 发布者 可见
        const canPublish = currentUser && (currentUser.role === 'admin' || currentUser.role === 'publisher');
        publishSection.style.display = canPublish ? 'block' : 'none';

        // 动态更新角色标签
        const roleLabel = document.getElementById('publishRoleLabel');
        if (roleLabel && currentUser) {
            const roleName = currentUser.role === 'admin' ? '管理员' : '发布者';
            roleLabel.textContent = `(${roleName})`;
        }

        // 管理员显示提示配置按钮
        const btnTaskTipsConfig = document.getElementById('btnTaskTipsConfig');
        if (btnTaskTipsConfig) {
            btnTaskTipsConfig.style.display = currentUser && currentUser.role === 'admin' ? 'block' : 'none';
        }
    }
}

// 信息化资产入口以模块 /me 为准，平台角色不能代替 ACL。
// 旧响应不得插入新账号菜单。（2026-12-04 工作台拆除，原工作台上的到期卡随之删除；到期数仍显示在本菜单入口上）
const itLedgerEntryRequests = new WeakMap();
async function refreshITLedgerEntry(profileArea) {
    const menu = profileArea && profileArea.querySelector('.dropdown-content');
    if (!menu) return;
    const request = {};
    itLedgerEntryRequests.set(menu, request);
    menu.querySelector('[data-it-ledger-entry]')?.remove();
    const token = getToken();
    try {
        const response = await authFetch('/api/it-assets/me');
        if (!response || !response.ok) return;
        const permission = await response.json();
        if (token !== getToken() || !menu.isConnected || profileArea.querySelector('.dropdown-content') !== menu || itLedgerEntryRequests.get(menu) !== request) return;
        if (!['admin', 'write', 'read'].includes(permission.level)) return;
        const count = Number.isSafeInteger(permission.expiring_count) && permission.expiring_count >= 0 ? permission.expiring_count : 0;
        const link = document.createElement('a');
        link.href = '/IT_Ledger.html';
        link.dataset.itLedgerEntry = 'true';
        link.textContent = '🖥️ 信息化资产' + (count ? ` · ${count} 项到期提醒` : '');
        menu.prepend(link);
    } catch (_) { /* 模块不可用时不影响既有平台导航；下次身份刷新重新查询。 */ }
}

// 打开修改密码模态框（动态创建，所有页面通用）
function openChangePasswordModal() {
    let modal = document.getElementById('changePasswordModal');
    if (!modal) {
        modal = document.createElement('div');
        modal.id = 'changePasswordModal';
        Object.assign(modal.style, {
            display: 'none', position: 'fixed', top: '0', left: '0', width: '100%', height: '100%',
            background: 'rgba(0,0,0,0.5)', zIndex: '10000', justifyContent: 'center', alignItems: 'center'
        });
        modal.innerHTML = `
            <div style="background:#fff; border-radius:12px; padding:0; width:400px; max-width:90vw; box-shadow:0 20px 60px rgba(0,0,0,0.3);">
                <div style="padding:20px 24px 16px; border-bottom:1px solid #e2e8f0; display:flex; justify-content:space-between; align-items:center;">
                    <h3 style="margin:0; font-size:1.1em; color:#2d3748;">🔑 修改密码</h3>
                    <button onclick="document.getElementById('changePasswordModal').style.display='none'"
                        style="background:none; border:none; font-size:1.5em; color:#a0aec0; cursor:pointer; line-height:1;">&times;</button>
                </div>
                <div style="padding:20px 24px;">
                    <label style="display:block; margin-bottom:6px; font-weight:500; color:#4a5568; font-size:0.9em;">旧密码 <span style="color:#e53e3e;">*</span></label>
                    <input type="password" id="cpOldPassword" placeholder="请输入旧密码"
                        style="width:100%; padding:10px 12px; border:1px solid #e2e8f0; border-radius:8px; font-size:0.95em; box-sizing:border-box;">
                    <label style="display:block; margin:16px 0 6px; font-weight:500; color:#4a5568; font-size:0.9em;">新密码 <span style="color:#e53e3e;">*</span></label>
                    <input type="password" id="cpNewPassword" placeholder="请输入新密码"
                        style="width:100%; padding:10px 12px; border:1px solid #e2e8f0; border-radius:8px; font-size:0.95em; box-sizing:border-box;">
                </div>
                <div style="padding:12px 24px 20px; display:flex; justify-content:flex-end; gap:10px;">
                    <button onclick="document.getElementById('changePasswordModal').style.display='none'"
                        style="padding:8px 20px; border:1px solid #e2e8f0; border-radius:8px; background:#fff; color:#4a5568; cursor:pointer;">取消</button>
                    <button onclick="confirmChangePassword()"
                        style="padding:8px 20px; border:none; border-radius:8px; background:linear-gradient(135deg,#d97706,#b45309); color:#fff; cursor:pointer; font-weight:500;">确认修改</button>
                </div>
            </div>`;
        modal.addEventListener('click', (e) => { if (e.target === modal) modal.style.display = 'none'; });
        document.body.appendChild(modal);
    }
    // 清空输入框
    const oldPwd = document.getElementById('cpOldPassword');
    const newPwd = document.getElementById('cpNewPassword');
    if (oldPwd) oldPwd.value = '';
    if (newPwd) newPwd.value = '';
    modal.style.display = 'flex';
}

// 确认修改密码
async function confirmChangePassword() {
    const oldPassword = (document.getElementById('cpOldPassword') || document.getElementById('oldPassword'))?.value;
    const newPassword = (document.getElementById('cpNewPassword') || document.getElementById('newPassword'))?.value;

    if (!oldPassword || !newPassword) {
        return alert('请输入旧密码和新密码');
    }

    try {
        const res = await authFetch(`${API_URL}/auth/change-password`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ oldPassword, newPassword })
        });

        const data = await res.json();
        if (res.ok) {
            alert('修改成功,请使用新密码重新登录');
            logout();
        } else {
            alert(data.error || '修改失败');
        }
    } catch (e) {
        alert('修改失败: ' + e.message);
    }
}

// 判断是否为管理员
function isAdmin() {
    return currentUser && currentUser.role === 'admin';
}

// 判断是否为查看者(只读)
function isViewer() {
    return currentUser && currentUser.role === 'viewer';
}

// 页面加载时检查认证（2026-12-04 工作台拆除，原「工作台自行初始化则跳过」的判断随之删除）
document.addEventListener('DOMContentLoaded', async () => {
    console.log('App DOMContentLoaded triggered');

    const authenticated = await checkAuth();
    console.log('Authentication status:', authenticated ? 'Success' : 'Failed');

    if (authenticated) {
        console.log('Current User Role:', currentUser ? currentUser.role : 'none');

        // 根据角色调整导航栏
        adjustNavbarForRole();
        // 管理员待办面板
        initAdminTodoPanel();
    }

});

// ==================== 导航栏角色适配 ====================

/**
 * 根据用户角色调整导航栏显示
 */
function adjustNavbarForRole() {
    if (!currentUser) return;

    // #113 C7：项目管理面向所有登录用户。项目与写动作的可见性仍由 sysbuild 接口决定。
    const projectNav = document.querySelector('.navbar .nav-right');
    if (projectNav && !projectNav.querySelector('a[href="/Sys_Build.html"], a[href="Sys_Build.html"]')) {
        const projectLink = document.createElement('a');
        projectLink.className = 'nav-item';
        projectLink.href = '/Sys_Build.html';
        projectLink.textContent = '项目管理';
        // 固定 SVG 常量，与平台其它导航项同用共享尺寸和颜色，不拼接用户数据。
        projectLink.insertAdjacentHTML('afterbegin', SVG_ICONS.clipboard);
        projectLink.firstElementChild.setAttribute('aria-hidden', 'true');
        // Sys_Build.html 自带静态入口并已写好选中样式，正常情况下上面的去重会跳过整段插入，这个分支走不到；
        // 它只在该页静态导航缺少入口时兜底。
        if (window.location.pathname === '/Sys_Build.html') {
            projectLink.classList.add('active');
            projectLink.setAttribute('aria-current', 'page');
            projectLink.style.color = '#d97706';
            projectLink.style.fontWeight = '600';
        }
        const iterationLink = projectNav.querySelector('a[href="/Sys_Iteration.html"], a[href="Sys_Iteration.html"]');
        if (iterationLink) iterationLink.insertAdjacentElement('afterend', projectLink);
        else projectNav.insertBefore(projectLink, projectNav.firstChild);
    }
    // #205 故障记录：面向所有登录用户（只读查看；登记由页面按 /api/incidents/meta 的 can_register 控制）。
    //   必须排在项目管理注入之后：它要找「项目管理」当锚点，项目管理不在就退回系统迭代之后，再退回 nav-right 开头。
    const incidentNav = document.querySelector('.navbar .nav-right');
    if (incidentNav && !incidentNav.querySelector('a[href="/Incident_Record.html"], a[href="Incident_Record.html"]')) {
        const incidentLink = document.createElement('a');
        incidentLink.className = 'nav-item';
        incidentLink.href = '/Incident_Record.html';
        incidentLink.textContent = '故障记录';
        // 固定 SVG 常量，不拼接用户数据。
        incidentLink.insertAdjacentHTML('afterbegin', SVG_ICONS.alertTriangle);
        incidentLink.firstElementChild.setAttribute('aria-hidden', 'true');
        // Incident_Record.html 自带静态入口并已写好选中样式，上面的去重会跳过这段；这个分支只在该页静态导航缺少入口时兜底。
        if (window.location.pathname === '/Incident_Record.html') {
            incidentLink.classList.add('active');
            incidentLink.setAttribute('aria-current', 'page');
            incidentLink.style.color = '#d97706';
            incidentLink.style.fontWeight = '600';
        }
        const anchorLink = incidentNav.querySelector('a[href="/Sys_Build.html"], a[href="Sys_Build.html"]')
            || incidentNav.querySelector('a[href="/Sys_Iteration.html"], a[href="Sys_Iteration.html"]');
        if (anchorLink) anchorLink.insertAdjacentElement('afterend', incidentLink);
        else incidentNav.insertBefore(incidentLink, incidentNav.firstChild);
    }
    // 2026-12-04：「我的工作台」已拆除，原 viewer 隐藏工作台入口的分支随之删除。
}

// ==================== 管理员悬浮待办面板 ====================

const PRIORITY_COLORS = { P0: '#e53e3e', P1: '#dd6b20', P2: '#3182ce', P3: '#a0aec0' };

function initAdminTodoPanel() {
    if (!isAdmin()) return;

    const wrapper = document.createElement('div');
    wrapper.id = 'adminTodoWrapper';
    wrapper.innerHTML = `
        <button class="admin-todo-fab" id="adminTodoFab" onclick="toggleAdminTodoPanel()" title="管理员待办">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 11l3 3L22 4"/><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"/></svg>
            <span class="admin-todo-badge" id="adminTodoBadge" style="display:none;">0</span>
        </button>
        <div class="admin-todo-panel" id="adminTodoPanel" style="display:none;">
            <div class="admin-todo-header">
                <span>待办事项</span>
                <button class="admin-todo-close" onclick="toggleAdminTodoPanel()">&times;</button>
            </div>
            <div class="admin-todo-input-row">
                <input type="text" id="adminTodoInput" class="admin-todo-input" placeholder="输入待办，如 P0 合同域收尾" onkeydown="if(event.key==='Enter')addAdminTodo()">
                <button class="admin-todo-add-btn" onclick="addAdminTodo()">+</button>
            </div>
            <div class="admin-todo-list" id="adminTodoList"></div>
        </div>
    `;
    document.body.appendChild(wrapper);

    // 悬浮球拖动化：恢复上次拖放位置 + 绑定拖动（详见 initAdminTodoFabDrag）
    initAdminTodoFabDrag();

    // 恢复面板展开状态
    if (localStorage.getItem('adminTodoPanelOpen') === '1') {
        document.getElementById('adminTodoPanel').style.display = 'flex';
        document.getElementById('adminTodoFab').classList.add('active');
        positionAdminTodoPanel();
    }
    loadAdminTodos();
}

// 悬浮待办球拖动化（2026-07-20）：原固定 right:24/bottom:24 会压住协作单详情抽屉右下角按钮，
//   改为可拖动 + 位置持久化。区分"点击"（<5px 位移，触发面板开合）与"拖动"（≥5px，仅挪位不开合）。
const ADMIN_TODO_FAB_DRAG_THRESHOLD = 5;   // px：判定拖动的最小位移
const ADMIN_TODO_FAB_MARGIN = 8;           // px：贴边时距视口边缘的安全间距
let _adminTodoFabDragState = null;

function clampAdminTodoFabPos(left, top) {
    const fab = document.getElementById('adminTodoFab');
    const w = fab ? fab.offsetWidth : 48;
    const h = fab ? fab.offsetHeight : 48;
    const maxLeft = Math.max(ADMIN_TODO_FAB_MARGIN, window.innerWidth - w - ADMIN_TODO_FAB_MARGIN);
    const maxTop = Math.max(ADMIN_TODO_FAB_MARGIN, window.innerHeight - h - ADMIN_TODO_FAB_MARGIN);
    return {
        left: Math.min(Math.max(ADMIN_TODO_FAB_MARGIN, left), maxLeft),
        top: Math.min(Math.max(ADMIN_TODO_FAB_MARGIN, top), maxTop),
    };
}

// 用 left/top 定位覆盖 CSS 的 right/bottom（一旦拖动过就永久走 left/top，right/bottom 置 auto）
function applyAdminTodoFabPos(left, top) {
    const fab = document.getElementById('adminTodoFab');
    if (!fab) return;
    const p = clampAdminTodoFabPos(left, top);
    fab.style.left = p.left + 'px';
    fab.style.top = p.top + 'px';
    fab.style.right = 'auto';
    fab.style.bottom = 'auto';
}

// 幂等清理：无论从 pointerup / pointercancel / lostpointercapture / 捕获失败降级 哪条路径进来都安全，
//   始终移除 dragging 类 + 清空拖动状态 + 解绑降级用的 window 监听（codex 审 #3 采纳）
function endAdminTodoFabDrag(commit) {
    const fab = document.getElementById('adminTodoFab');
    const st = _adminTodoFabDragState;
    if (fab) fab.classList.remove('dragging');
    // 拆掉捕获失败时降级到 window 的临时监听
    if (st && st._winMove) {
        window.removeEventListener('pointermove', st._winMove);
        window.removeEventListener('pointerup', st._winUp);
        window.removeEventListener('pointercancel', st._winCancel);
    }
    if (commit && st && st.moved && fab) {
        // codex 审 #6 采纳：setItem 用 try/catch 包裹，存储失败只丢持久化不破坏状态机
        try {
            const rect = fab.getBoundingClientRect();
            localStorage.setItem('adminTodoFabPos', JSON.stringify({ left: rect.left, top: rect.top }));
        } catch (_) { /* 存储被禁用/写入异常：忽略，位置本次仍生效只是不持久化 */ }
        // codex 审 #1 采纳：改永久布尔为"拖动结束时间戳"，只抑制紧邻拖动的那次合成 click，避免标志悬挂吞掉后续真点击
        _adminTodoFabDragEndAt = Date.now();
    }
    _adminTodoFabDragState = null;
}

function initAdminTodoFabDrag() {
    const fab = document.getElementById('adminTodoFab');
    if (!fab) return;

    // 恢复持久化位置（无则维持 CSS 默认右下角）
    try {
        const saved = JSON.parse(localStorage.getItem('adminTodoFabPos') || 'null');
        if (saved && Number.isFinite(saved.left) && Number.isFinite(saved.top)) {
            applyAdminTodoFabPos(saved.left, saved.top);
        }
    } catch (e) { /* 脏数据忽略，走默认位置 */ }

    fab.addEventListener('pointerdown', (e) => {
        if (e.button !== undefined && e.button !== 0) return;   // 仅左键/主键
        if (e.isPrimary === false) return;                       // codex 审 #2 采纳：忽略多指的非主指针
        if (_adminTodoFabDragState) return;                      // 已有活动拖动：忽略后续指针，防状态被覆盖
        const rect = fab.getBoundingClientRect();
        const st = {
            pointerId: e.pointerId,                              // codex 审 #2：记 pointerId，后续事件校验一致才处理
            startX: e.clientX,
            startY: e.clientY,
            offsetX: e.clientX - rect.left,   // 指针相对 FAB 左上角偏移
            offsetY: e.clientY - rect.top,
            moved: false,
            captured: false,
        };
        _adminTodoFabDragState = st;
        try { fab.setPointerCapture(e.pointerId); st.captured = true; } catch (_) { st.captured = false; }
        // codex 审 #3 采纳：捕获失败时事件可能不再到达 FAB，降级到 window 监听该 pointerId
        if (!st.captured) {
            st._winMove = (ev) => { if (ev.pointerId === st.pointerId) onFabPointerMove(ev); };
            st._winUp = (ev) => { if (ev.pointerId === st.pointerId) endAdminTodoFabDrag(true); };
            st._winCancel = (ev) => { if (ev.pointerId === st.pointerId) endAdminTodoFabDrag(false); };
            window.addEventListener('pointermove', st._winMove);
            window.addEventListener('pointerup', st._winUp);
            window.addEventListener('pointercancel', st._winCancel);
        }
    });

    function onFabPointerMove(e) {
        const st = _adminTodoFabDragState;
        if (!st || e.pointerId !== st.pointerId) return;         // 只处理发起拖动的那个指针
        const dx = e.clientX - st.startX;
        const dy = e.clientY - st.startY;
        if (!st.moved && Math.hypot(dx, dy) < ADMIN_TODO_FAB_DRAG_THRESHOLD) return;  // 未越阈值仍算点击
        if (!st.moved) { st.moved = true; fab.classList.add('dragging'); }
        applyAdminTodoFabPos(e.clientX - st.offsetX, e.clientY - st.offsetY);
        // 面板打开时跟随（保持贴着球）
        const panel = document.getElementById('adminTodoPanel');
        if (panel && panel.style.display !== 'none') positionAdminTodoPanel();
    }
    fab.addEventListener('pointermove', onFabPointerMove);

    // pointerup=成功结束（commit 位置 + 记抑制时间戳）；pointercancel=中断（不 commit，也不抑制 click）
    fab.addEventListener('pointerup', (e) => {
        const st = _adminTodoFabDragState;
        if (!st || e.pointerId !== st.pointerId) return;
        endAdminTodoFabDrag(true);
    });
    fab.addEventListener('pointercancel', (e) => {
        const st = _adminTodoFabDragState;
        if (!st || e.pointerId !== st.pointerId) return;
        endAdminTodoFabDrag(false);
    });
    // codex 审 #3：意外丢失指针捕获也走幂等清理（不 commit）
    fab.addEventListener('lostpointercapture', () => {
        if (_adminTodoFabDragState) endAdminTodoFabDrag(false);
    });

    // 视口缩放：球拖过则拉回可见区；打开的面板每次都重定位（codex 审 #5 采纳：面板重定位移出球条件，
    //   否则 CSS 默认定位的球缩放后自动移动，已开面板仍留旧 left/top 会脱离球）
    window.addEventListener('resize', () => {
        if (fab.style.left) {
            applyAdminTodoFabPos(parseFloat(fab.style.left), parseFloat(fab.style.top));
        }
        const panel = document.getElementById('adminTodoPanel');
        if (panel && panel.style.display !== 'none') positionAdminTodoPanel();
    });
}

// 面板跟随球定位：默认贴球上方、右缘对齐；上方放不下则翻到下方；再 clamp 进视口。
function positionAdminTodoPanel() {
    const fab = document.getElementById('adminTodoFab');
    const panel = document.getElementById('adminTodoPanel');
    if (!fab || !panel) return;
    const fabRect = fab.getBoundingClientRect();
    const gap = 12;
    // 先让 panel 可测量真实高度
    panel.style.right = 'auto';
    panel.style.bottom = 'auto';
    const pw = panel.offsetWidth || 360;
    const ph = panel.offsetHeight || 320;

    // 水平：球在右半屏→面板右缘对齐球右缘（向左展开）；球在左半屏→左缘对齐球左缘（向右展开）；再 clamp 进视口
    const fabCenterX = fabRect.left + fabRect.width / 2;
    let left = (fabCenterX > window.innerWidth / 2) ? (fabRect.right - pw) : fabRect.left;
    left = Math.min(Math.max(ADMIN_TODO_FAB_MARGIN, left), Math.max(ADMIN_TODO_FAB_MARGIN, window.innerWidth - pw - ADMIN_TODO_FAB_MARGIN));

    // 垂直：优先放球上方；上方空间不够则放球下方
    let top = fabRect.top - gap - ph;
    if (top < ADMIN_TODO_FAB_MARGIN) {
        const below = fabRect.bottom + gap;
        top = (below + ph <= window.innerHeight - ADMIN_TODO_FAB_MARGIN) ? below : ADMIN_TODO_FAB_MARGIN;
    }
    panel.style.left = left + 'px';
    panel.style.top = top + 'px';
}

async function loadAdminTodos() {
    if (!isAdmin()) return;
    try {
        const res = await fetch(`${API_URL}/admin/todos`, { headers: { 'Authorization': `Bearer ${getToken()}` } });
        if (!res.ok) return;
        const todos = await res.json();
        renderAdminTodos(todos);
    } catch (e) {
        console.warn('Failed to load admin todos:', e);
    }
}

function renderAdminTodos(todos) {
    const list = document.getElementById('adminTodoList');
    if (!list) return;

    const active = todos.filter(t => t.status !== 'done');
    const done = todos.filter(t => t.status === 'done');

    // 更新 badge
    const badge = document.getElementById('adminTodoBadge');
    if (badge) {
        badge.textContent = active.length;
        badge.style.display = active.length > 0 ? 'flex' : 'none';
    }

    let html = '';
    if (active.length === 0 && done.length === 0) {
        html = '<div class="admin-todo-empty">暂无待办</div>';
    }

    active.forEach(t => {
        const color = PRIORITY_COLORS[t.priority] || PRIORITY_COLORS.P1;
        html += `<div class="admin-todo-item" data-id="${t.id}">
            <span class="admin-todo-dot" style="background:${color};" title="${t.priority}"></span>
            <span class="admin-todo-title">${escapeHtml(t.title)}</span>
            <span class="admin-todo-actions">
                <button class="admin-todo-btn done" onclick="toggleAdminTodo(${t.id},'done')" title="完成">&#10003;</button>
                <button class="admin-todo-btn del" onclick="deleteAdminTodo(${t.id})" title="删除">&times;</button>
            </span>
        </div>`;
    });

    if (done.length > 0) {
        html += `<div class="admin-todo-done-section">
            <div class="admin-todo-done-header" onclick="this.parentElement.classList.toggle('expanded')">
                <span>已完成 (${done.length})</span>
                <span class="admin-todo-chevron">&#9656;</span>
            </div>
            <div class="admin-todo-done-list">`;
        done.forEach(t => {
            html += `<div class="admin-todo-item done" data-id="${t.id}">
                <span class="admin-todo-dot" style="background:#a0aec0;"></span>
                <span class="admin-todo-title">${escapeHtml(t.title)}</span>
                <span class="admin-todo-actions">
                    <button class="admin-todo-btn undo" onclick="toggleAdminTodo(${t.id},'pending')" title="恢复">&#8634;</button>
                    <button class="admin-todo-btn del" onclick="deleteAdminTodo(${t.id})" title="删除">&times;</button>
                </span>
            </div>`;
        });
        html += '</div></div>';
    }

    list.innerHTML = html;
}

async function addAdminTodo() {
    const input = document.getElementById('adminTodoInput');
    if (!input) return;
    let text = input.value.trim();
    if (!text) return;

    // 解析优先级：P0-P3 开头自动提取
    let priority = 'P1';
    const m = text.match(/^(P[0-3])\s+/i);
    if (m) {
        priority = m[1].toUpperCase();
        text = text.slice(m[0].length);
    }

    try {
        const res = await fetch(`${API_URL}/admin/todos`, {
            method: 'POST',
            headers: { 'Authorization': `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ title: text, priority })
        });
        if (res.ok) {
            input.value = '';
            loadAdminTodos();
        }
    } catch (e) {
        console.warn('Failed to add admin todo:', e);
    }
}

async function toggleAdminTodo(id, newStatus) {
    try {
        await fetch(`${API_URL}/admin/todos/${id}`, {
            method: 'PUT',
            headers: { 'Authorization': `Bearer ${getToken()}`, 'Content-Type': 'application/json' },
            body: JSON.stringify({ status: newStatus })
        });
        loadAdminTodos();
    } catch (e) {
        console.warn('Failed to update admin todo:', e);
    }
}

async function deleteAdminTodo(id) {
    try {
        await fetch(`${API_URL}/admin/todos/${id}`, {
            method: 'DELETE',
            headers: { 'Authorization': `Bearer ${getToken()}` }
        });
        loadAdminTodos();
    } catch (e) {
        console.warn('Failed to delete admin todo:', e);
    }
}

// codex 审 #1 采纳：用"拖动结束时间戳"替代永久布尔——只吞掉紧邻拖动的合成 click，
//   避免 pointercancel 等不产生 click 的路径把布尔永久置 true、误吞后续真点击
let _adminTodoFabDragEndAt = 0;
const ADMIN_TODO_FAB_CLICK_SUPPRESS_MS = 250;   // 合成 click 紧随 pointerup 派发（通常<50ms）；250ms 足够吞它又不误伤紧接的真点击

function toggleAdminTodoPanel() {
    // 拖动刚结束（紧邻窗口内）浏览器会派发一次合成 click，吞掉它避免"拖完就误开/误关面板"
    if (Date.now() - _adminTodoFabDragEndAt < ADMIN_TODO_FAB_CLICK_SUPPRESS_MS) return;
    const panel = document.getElementById('adminTodoPanel');
    const fab = document.getElementById('adminTodoFab');
    if (!panel) return;
    const isOpen = panel.style.display !== 'none';
    panel.style.display = isOpen ? 'none' : 'flex';
    fab.classList.toggle('active', !isOpen);
    localStorage.setItem('adminTodoPanelOpen', isOpen ? '0' : '1');
    if (!isOpen) {
        positionAdminTodoPanel();   // 跟随球当前位置弹出（球被拖走后不再固定右下角）
        // 聚焦到输入框
        setTimeout(() => document.getElementById('adminTodoInput')?.focus(), 100);
    }
}

function escapeHtml(str) {
    const d = document.createElement('div');
    d.textContent = str;
    return d.innerHTML;
}


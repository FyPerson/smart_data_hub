'use strict';

(() => {
    const list = document.getElementById('workspaceModelList');
    const message = document.getElementById('workspaceModelMessage');
    const retry = document.getElementById('workspaceModelRetry');

    function node(tag, className, text) {
        const element = document.createElement(tag);
        element.className = className;
        if (text != null) element.textContent = text;
        return element;
    }

    // 工作台保留原有个人菜单与资产入口。认证走共享函数，页内不会再声明第二套 checkAuth。
    function renderProfile(user) {
        const profileArea = document.getElementById('userProfileArea');
        const role = user.role === 'admin' ? '管理员' : (user.role === 'publisher' ? '发布者' : '开发者');
        const name = user.display_name || user.username || '';
        const dropdown = node('div', 'dropdown');
        const profile = node('div', 'user-profile');
        const info = node('div', 'profile-info');
        info.append(node('span', 'profile-name', name), node('span', 'profile-role', role));
        profile.append(node('div', 'avatar-circle', name.charAt(0).toUpperCase() || 'U'), info, node('span', 'profile-caret', '▼'));
        const menu = node('div', 'dropdown-content');
        const entries = [
            ['🔑 修改密码', '#', openChangePasswordModal],
            ['🚪 退出登录', '#', logout],
        ];
        if (user.role === 'admin') entries.unshift(['👥 用户管理', '/admin.html']);
        for (const [label, href, handler] of entries) {
            const link = node('a', '', label);
            link.href = href;
            if (handler) link.addEventListener('click', event => { event.preventDefault(); handler(); });
            menu.append(link);
        }
        dropdown.append(profile, menu);
        profileArea.replaceChildren(dropdown);
        document.getElementById('welcomeText').textContent = '欢迎回来，' + name + '！';
        refreshITLedgerEntry(profileArea);
    }

    function addModel(model) {
        const item = node('li', 'workspace-model');
        item.dataset.workspaceModel = String(model.id);
        const details = node('div', 'workspace-model-main');
        const link = node('a', 'workspace-model-link', model.table_name);
        link.href = '/Model_Workbench.html?id=' + encodeURIComponent(model.id) + '&mode=view';
        details.append(link);
        if (model.table_comment) details.append(node('span', 'workspace-model-description', model.table_comment));
        const labels = node('div', 'workspace-model-labels');
        labels.append(node('span', '', model.layer), node('span', '', MODEL_STATUS_MAP[model.status]));
        if (model.needs_recheck) labels.append(node('span', 'workspace-model-recheck', '当前版本需复验'));
        if (model.abilities.edit) labels.append(node('span', 'workspace-model-ability', '可编辑配置'));
        if (model.abilities.operate) labels.append(node('span', 'workspace-model-ability', '可验收上线'));
        item.append(details, labels);
        list.append(item);
    }

    async function loadWorkspaceModels() {
        retry.hidden = true;
        list.replaceChildren();
        message.textContent = '正在加载模型…';
        const token = getToken();
        try {
            const response = await authFetch('/api/my-workspace/models');
            if (!response || token !== getToken()) return;
            if (!response.ok) throw new Error('HTTP ' + response.status);
            const { models } = await response.json();
            if (token !== getToken()) return;
            if (!Array.isArray(models) || models.some(model => !model || !Number.isSafeInteger(model.id) ||
                typeof model.table_name !== 'string' || typeof model.abilities?.edit !== 'boolean' ||
                typeof model.abilities?.operate !== 'boolean')) throw new Error('模型列表格式错误');
            for (const model of models) addModel(model);
            message.textContent = models.length ? '' : '暂无需要处理的模型';
        } catch (_) {
            if (token !== getToken()) return;
            message.textContent = '模型列表加载失败';
            retry.hidden = false;
        }
    }

    document.addEventListener('DOMContentLoaded', async () => {
        if (!await checkAuth({ updateUser: false })) return;
        if (currentUser.role === 'viewer') {
            window.location.replace(signedInLanding(currentUser.role));
            return;
        }
        renderProfile(currentUser);
        retry.addEventListener('click', loadWorkspaceModels);
        await loadWorkspaceModels();
    });
})();

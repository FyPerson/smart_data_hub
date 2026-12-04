(function (root) {
    'use strict';
    const LABELS = Object.freeze({ basic_info: '基本信息', dim_config: '配置', full_delete: '完全删除', soft_delete: '软删除', restore: '恢复', script_edit: '脚本编辑', legacy_task: '旧任务流程', migration: '数据迁移', config_version: '配置版本', go_online: '上线', go_offline: '下线', impl_object: '实现对象' });
    const validId = value => Number.isSafeInteger(Number(value)) && Number(value) > 0;
    const el = (tag, text) => { const node = document.createElement(tag); if (text != null) node.textContent = String(text); return node; };
    function button(text, action) { const node = el('button', text); node.type = 'button'; node.className = 'u-btn-secondary'; node.addEventListener('click', action); return node; }
    const notify = (options, message) => { if (options.notify) options.notify(message, 'error'); };
    async function download(url, name, options) {
        try {
            const response = await options.request(url);
            if (!response || !response.ok) throw new Error('下载失败');
            const blob = await response.blob(), address = URL.createObjectURL(blob), link = el('a');
            link.href = address; link.download = String(name || 'attachment').replace(/[\\/\x00-\x1f\x7f]/g, '_');
            document.body.appendChild(link);
            try { link.click(); } finally { link.remove(); setTimeout(() => URL.revokeObjectURL(address), 0); }
        } catch (_) { notify(options, '下载失败，请重试'); }
    }
    // 版本包内容的两种形态共用的三个部分：标题、身份核对、内容节点（弹窗与页内展开渲染同一份内容）
    // 内容先在临时节点里渲染完整（scripts 里有空项等畸形数据会让渲染抛错），成功之后才一次替换进内容区：失败时内容区里不会留下摘要 / 配置 / 前面几个脚本按钮这类半份内容。
    const packageTitle = pkg => pkg.origin === 'legacy_task' ? '旧任务版本包' : pkg.origin === 'migration_legacy_files' ? '迁移前原样包' : '版本包';
    const packageIdentityOk = (pkg, modelId, packageId) => !!pkg && Number(pkg.id) === Number(packageId) && Number(pkg.model_id) === Number(modelId) && Array.isArray(pkg.scripts);
    function fillPackage(content, pkg, modelId, packageId, options) {
        content.replaceChildren();
        const summary = el('p', `只读 · 包 #${pkg.id} · 配置版本 ${pkg.config_rev == null ? '未记录' : pkg.config_rev}`); content.appendChild(summary);
        if (pkg.origin === 'migration_legacy_files') content.appendChild(el('p', pkg.config_snapshot_note || '配置为迁移时的当前配置'));
        const config = el('details'), configTitle = el('summary', '配置快照'), configText = el('pre', JSON.stringify(pkg.config_snapshot, null, 2));
        configText.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;'; config.append(configTitle, configText); content.appendChild(config);
        const preview = el('pre'); preview.className = 'mc-history-script'; preview.style.cssText = 'white-space:pre-wrap;overflow-wrap:anywhere;padding:12px;background:#f8fafc;max-height:45vh;overflow:auto;';
        if (!pkg.scripts.length) content.appendChild(el('p', '该包没有脚本文件'));
        for (const script of pkg.scripts) {
            const row = el('div'); row.style.cssText = 'display:flex;align-items:center;gap:8px;margin:10px 0;flex-wrap:wrap;';
            row.append(el('span', script.name), button('查看脚本', () => { preview.textContent = script.content; }), button('下载脚本', () => download(`/api/models/${modelId}/versions/${packageId}/scripts/${encodeURIComponent(script.name)}`, script.name, options)));
            content.appendChild(row);
        }
        content.appendChild(preview);
    }
    // 页内展开形态（options.inlineHost：宿主元素）：内容渲染进宿主、替换其内容，不建弹窗、不动焦点；再点同一个按钮收起，点同一宿主里的另一个包换成那个包。
    // 宿主上记着当前展开的包（key）与操作序号（seq）：每个 await 之后核对宿主仍在文档里、且 seq 没变（被收起 / 换包 / 重新展开 / 重试之后，晚到的回包一律丢弃，同一个包的旧请求也一样）。options.trigger = 被点的按钮，只用来写 aria-expanded。
    // 可访问性（只在内联形态）：按钮初始 aria-expanded=false 并以 aria-controls 指向宿主（appendActions 给宿主稳定 id）；宿主里的 role=status 在请求前就挂好，读取中与失败文字都写在它里面；
    // 读取失败时错误内容可见期间保持展开态（aria-expanded=true），状态区旁给一个可聚焦的「重试」按钮（只重新读取，不改展开态）。
    function setExpanded(node, on) { if (node && node.setAttribute) node.setAttribute('aria-expanded', on ? 'true' : 'false'); }
    async function viewPackageInline(modelId, packageId, options) {
        const host = options.inlineHost;
        if (!host || host.nodeType !== 1) return;
        const key = `${Number(modelId)}:${Number(packageId)}`, trigger = options.trigger && options.trigger.nodeType === 1 ? options.trigger : null;
        const state = host.mhInline || (host.mhInline = { seq: 0, key: null, trigger: null });
        state.seq += 1;
        setExpanded(state.trigger, false);
        if (state.key === key) { state.key = null; state.trigger = null; host.replaceChildren(); return; }
        state.key = key; state.trigger = trigger; setExpanded(trigger, true);
        const box = el('div'); box.className = 'mc-history-inline'; box.setAttribute('data-package', String(packageId));
        const title = el('strong', '版本包'), status = el('div', '正在加载…'), content = el('div'); status.setAttribute('role', 'status'); box.append(title, status, content); host.replaceChildren(box);
        async function load() {
            state.seq += 1; const seq = state.seq;
            const alive = () => host.isConnected && state.seq === seq;
            status.textContent = '正在加载…'; content.replaceChildren();
            try {
                const response = await options.request(`/api/models/${modelId}/versions/${packageId}`);
                if (!alive()) return;
                if (!response || !response.ok) throw new Error('读取失败');
                const pkg = await response.json(); if (!alive()) return;
                if (!packageIdentityOk(pkg, modelId, packageId)) throw new Error('版本包身份不符');
                const built = el('div'); fillPackage(built, pkg, modelId, packageId, options); content.replaceChildren(...built.childNodes);   // 内容与弹窗是同一份；先渲染进临时节点，成功后才替换
                title.textContent = packageTitle(pkg);
                status.textContent = '';
            } catch (_) {
                if (!alive()) return;
                status.textContent = '读取版本包失败，请重试';
                const retry = button('重试', () => { if (host.isConnected && state.key === key && retry.isConnected) { retry.remove(); load(); } });
                box.appendChild(retry);
            }
        }
        await load();
    }
    async function viewPackage(modelId, packageId, options) {
        if (!validId(modelId) || !validId(packageId)) return;
        if (options && options.inlineHost) return viewPackageInline(modelId, packageId, options);
        const previous = document.getElementById('modelHistoryVersionModal'); if (previous) previous.closeHistory();
        const focus = document.activeElement, modal = el('div'), card = el('div'), title = el('h3', '版本包'), content = el('div', '正在加载…');
        modal.id = 'modelHistoryVersionModal'; modal.setAttribute('role', 'dialog'); modal.setAttribute('aria-modal', 'true'); modal.setAttribute('aria-label', '只读版本包');
        modal.style.cssText = 'position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:4000;';
        card.style.cssText = 'background:#fff;border-radius:12px;padding:20px;width:92%;max-width:1000px;max-height:88vh;overflow:auto;color:#1e293b;';
        function close() { modal.remove(); document.removeEventListener('keydown', keydown); if (focus && focus.isConnected) focus.focus(); }
        function keydown(event) { if (event.key === 'Escape') { event.preventDefault(); close(); } }
        modal.closeHistory = close;
        const head = el('div'); head.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:12px;';
        title.style.margin = '0'; const closeButton = button('关闭', close); head.append(title, closeButton); card.append(head, content); modal.appendChild(card);
        modal.addEventListener('click', event => { if (event.target === modal) close(); });
        document.body.appendChild(modal); document.addEventListener('keydown', keydown); closeButton.focus();
        try {
            const response = await options.request(`/api/models/${modelId}/versions/${packageId}`);
            if (!modal.isConnected) return;
            if (!response || !response.ok) throw new Error('读取失败');
            const pkg = await response.json(); if (!modal.isConnected) return;
            if (!packageIdentityOk(pkg, modelId, packageId)) throw new Error('版本包身份不符');
            const built = el('div'); fillPackage(built, pkg, modelId, packageId, options); content.replaceChildren(...built.childNodes);   // 先渲染进临时节点，成功后才替换：失败时不留半份内容
            title.textContent = packageTitle(pkg);
        } catch (_) { if (modal.isConnected) content.textContent = '读取版本包失败，请关闭后重试'; }
    }
    const plain = value => value == null || ['string', 'number', 'boolean'].includes(typeof value);
    function detailsReadable(after, type, compact) {
        if (!plain(after.package_id)) return false;
        if (type === 'migration' && !plain(after.legacy_package_id)) return false;   // legacy_package_id 只有迁移记录读（「查看迁移前原样包」）；配置版本 / 旧任务记录里这个字段的形态与它们无关，不校验
        if (type !== 'legacy_task' || compact) return true;
        if (![after.task_id, after.title, after.category, after.owner, after.reviewer_name, after.review_note].every(plain)) return false;
        return !Array.isArray(after.attachments) || after.attachments.every(item => item === null || typeof item !== 'object' || (plain(item.id) && plain(item.original_name)));
    }
    let inlineSerial = 0;
    function appendActions(host, modelId, log, options) {
        if (!validId(modelId) || !['legacy_task', 'migration', 'config_version'].includes(log.change_type)) return;
        let after;
        try { after = typeof log.after_value === 'string' ? JSON.parse(log.after_value) : log.after_value; } catch (_) { host.appendChild(el('p', '旧记录详情暂不可用')); return; }
        if (!after || typeof after !== 'object') return;
        // 参与编号转换与文本拼接的字段必须是字符串 / 数字 / 布尔 / 空（JSON 里的对象或数组会让 Number() 与模板串抛错）：不合格按「旧记录详情暂不可用」处理，不抛（合法记录的表现不变）
        if (!detailsReadable(after, log.change_type, !!options.compact)) { host.appendChild(el('p', '旧记录详情暂不可用')); return; }
        // 页内展开形态（options.inlineHost）的字号跟随所在页面（新模型页的字号只用固定的几档），不带它时仍是 .85rem
        const box = el('div'); box.className = 'mc-history-actions'; box.style.cssText = 'display:flex;gap:8px;align-items:center;flex-wrap:wrap;margin-top:6px;' + (options && options.inlineHost ? '' : 'font-size:.85rem;');
        if (log.change_type === 'legacy_task' && !options.compact) {
            const text = [`旧任务 #${after.task_id}`, after.title, after.category, `领取人：${after.owner || '未记录'}`, `验收人：${after.reviewer_name || '未记录'}`].filter(Boolean).join(' · ');
            const info = el('div', text); info.style.width = '100%'; box.appendChild(info);
            if (after.retired_unarchived) box.appendChild(el('span', '随流程退役关闭，未归档'));
            if (after.review_note) { const note = el('div', '验收备注：' + after.review_note); note.style.width = '100%'; box.appendChild(note); }
            if (after.review_checklist) { const checks = el('details'); checks.append(el('summary', '验收勾选项'), el('pre', typeof after.review_checklist === 'string' ? after.review_checklist : JSON.stringify(after.review_checklist, null, 2))); box.appendChild(checks); }
            for (const attachment of Array.isArray(after.attachments) ? after.attachments : []) if (attachment && validId(attachment.id)) {
                const name = attachment.original_name || '附件'; box.appendChild(button(`下载附件：${name}`, () => download(`/api/models/${modelId}/legacy-attachments/${attachment.id}`, name, options)));
            }
            if (!validId(after.package_id)) box.appendChild(el('span', '该轮任务无脚本快照'));
        }
        // 页内展开形态（options.inlineHost）：把被点的按钮一起交给 viewPackage（写 aria-expanded）；没给 inlineHost 时原样传 options
        const inline = !!(options && options.inlineHost && options.inlineHost.nodeType === 1);
        if (inline && !options.inlineHost.id) options.inlineHost.id = 'mh-inline-' + (inlineSerial += 1);
        const packageOptions = event => inline ? { ...options, trigger: event && event.currentTarget } : options;
        const packageButton = (text, id) => {
            const node = button(text, event => viewPackage(modelId, id, packageOptions(event)));
            if (inline) { node.setAttribute('aria-expanded', 'false'); node.setAttribute('aria-controls', options.inlineHost.id); }
            return node;
        };
        if (validId(after.package_id)) box.appendChild(packageButton(log.change_type === 'legacy_task' ? '查看旧任务版本包' : '查看版本包', after.package_id));
        if (log.change_type === 'migration' && validId(after.legacy_package_id)) box.appendChild(packageButton('查看迁移前原样包', after.legacy_package_id));
        if (box.childNodes.length) host.appendChild(box);
    }
    root.ModelHistory = Object.freeze({ LABELS, appendActions, viewPackage });
}(window));

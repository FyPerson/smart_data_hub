/* 项目管理共用界面层。所有用户数据经 textContent / DOM 属性写入。 */
(function () {
    'use strict';
    const routes = new Map();
    const tabs = new Map();
    const controllers = new Set();
    const urls = new Set();
    const disposers = new Set();
    const state = { session: 0, view: 0, dialog: 0, dialogLease: null, token: null, userId: null, user: null, route: null, mountedRoute: null, returnFocusHref: null, detail: null, plan: null };
    const $ = (id) => document.getElementById(id);
    const el = (tag, cls, text) => {
        const n = document.createElement(tag);
        if (cls) n.className = cls;
        if (text !== undefined && text !== null) n.textContent = String(text);
        return n;
    };
    function append(parent, children) {
        for (const child of children.flat(Infinity)) {
            if (child === null || child === undefined || child === false) continue;
            parent.appendChild(child instanceof Node ? child : document.createTextNode(String(child)));
        }
        return parent;
    }
    // FB-2h H1（318 M1）：界面「恒带」页面所见的绑定字段（关键排期摘要、最近上线事件编号等），取不到时不发请求、给这一句提示。
    const PAGE_INCOMPLETE = '页面数据不完整，请刷新后再操作';
    const row = (...children) => append(el('div', 'sbui-row'), children);
    const text = (value) => el('span', '', value == null || value === '' ? '—' : value);
    const hint = (value) => value === undefined || value === null || value === '' ? null : el('p', 'sbui-hint', value);
    function button(label, fn, cls) {
        const shared = cls === 'primary' ? 'u-btn-primary' : cls === 'danger' ? 'u-btn-danger' : 'u-btn-secondary';
        const n = el('button', 'sbui-btn ' + shared + (cls ? ' ' + cls : ''), label);
        n.type = 'button';
        if (fn) n.addEventListener('click', (event) => {
            try {
                const result = fn(event);
                if (result && typeof result.then === 'function') result.catch((err) => fail(err));
            } catch (err) { fail(err); }
        });
        return n;
    }
    function link(label, params, cls) {
        const shared = cls === 'primary' ? 'u-btn-primary' : 'u-btn-secondary';
        const n = el('a', 'sbui-btn ' + shared + (cls ? ' ' + cls : ''), label);
        n.href = '#' + new URLSearchParams(params).toString();
        return n;
    }
    function panel(title, children, actions) {
        const n = el('section', 'sbui-panel');
        if (title) n.appendChild(append(el('header', 'sbui-panel-head'), [el('h2', '', title), actions || null]));
        if (children) n.appendChild(append(el('div', 'sbui-panel-body'), Array.isArray(children) ? children : [children]));
        return n;
    }
    function table(headers, rows) {
        const t = el('table', 'sbui-table u-corr-table');
        t.appendChild(append(el('thead'), [append(el('tr'), headers.map((h) => el('th', '', h)))]));
        const body = el('tbody');
        for (const cells of rows) body.appendChild(append(el('tr'), cells.map((v) => append(el('td'), [v]))));
        if (rows.length === 0) {
            const cell = el('td', 'sbui-state', '暂无记录');
            cell.colSpan = headers.length;
            body.appendChild(append(el('tr'), [cell]));
        }
        t.appendChild(body);
        return append(el('div', 'sbui-table-wrap'), [t]);
    }
    function facts(values) {
        const n = el('div', 'sbui-facts');
        for (const [label, value] of values) n.appendChild(append(el('div', 'sbui-fact'), [el('span', 'sbui-label', label), value instanceof Node ? value : text(value)]));
        return n;
    }
    function badge(label, tone) {
        return el('span', 'sbui-badge tone-' + (tone || 'neutral'), label);
    }
    function tag(label) {
        return el('span', 'sbui-tag', label);
    }
    function avatar(name, tone) {
        const textValue = String(name || '—').trim();
        const ch = Array.from(textValue)[0] || '—';
        return el('span', 'sbui-avatar' + (tone ? ' ' + tone : ''), ch);
    }
    function disclosure(title, content) {
        const n = el('details');
        return append(n, [el('summary', '', title), append(el('div', 'sbui-stack'), Array.isArray(content) ? content : [content])]);
    }
    class StaleView extends Error { constructor() { super('页面或登录身份已变化，请刷新后查看当前结果'); this.stale = true; } }
    function context() { return { session: state.session, view: state.view, token: state.token, userId: state.userId }; }
    function valid(c) {
        return !!c && c.session === state.session && c.view === state.view && c.userId === state.userId && c.token === state.token && localStorage.getItem('token') === c.token && (c.dialog === undefined || c.dialog === state.dialog);
    }
    function disposeInvalid() {
        for (const entry of Array.from(disposers)) if (!valid(entry.context)) {
            try { entry.run(); } catch (err) { console.error('项目管理界面资源清理失败：' + err.message); }
        }
    }
    function onDispose(c, fn) {
        assertCurrent(c);
        const entry = { context: c, run: () => { if (disposers.delete(entry)) fn(); } };
        disposers.add(entry);
        return entry.run;
    }
    function releaseUrl(url) {
        if (urls.delete(url)) URL.revokeObjectURL(url);
    }
    function assertCurrent(c) {
        if (c && c.session === state.session && c.token === state.token && localStorage.getItem('token') !== c.token) {
            clearSession();
            $('sbuiView').appendChild(panel('登录身份已变化', [hint('已清除当前页面内容，请重新加载。'), button('重新加载', () => location.reload())]));
        }
        if (!valid(c)) throw new StaleView();
    }
    // keepDom = true（只用于 render 换路由）：旧内容留在屏上直到新内容一次换入，不先清空，避免打开抽屉 / 换页时整页闪白（用户 12-08）。
    //   留屏期间旧内容 inert + aria-hidden（不可点、不进无障碍树），视图 aria-busy = true 照旧；其余调用（换号、403 面板）照旧整块清空。
    function clearView(keepDom) {
        state.view += 1;
        state.dialog += 1;
        state.dialogLease = null;
        disposeInvalid();
        for (const c of controllers) c.abort();
        controllers.clear();
        for (const url of urls) URL.revokeObjectURL(url);
        urls.clear();
        state.detail = null;
        state.plan = null;
        state.materials = null;
        state.workData = null;
        state.testEnv = null; // F20：测试环境缓存随视图清理；缓存形态是 A.state.testEnv = { projectId, data }（写入见 sysbuild-plan.js:389，任务页 sysbuild-work.js:532 按当前项目编号取用）
        const dlg = $('sbuiDialog');
        if (dlg && dlg.open) dlg.close();
        if ($('sbuiDialogContent')) $('sbuiDialogContent').replaceChildren();
        if ($('sbuiNotice')) $('sbuiNotice').replaceChildren();
        const view = $('sbuiView');
        if (!view) return;
        if (keepDom && view.childElementCount) {
            view.inert = true;
            view.setAttribute('aria-hidden', 'true');
            view.classList.add('is-refreshing');
            return;
        }
        view.replaceChildren();
        settleView(view);
        state.mountedRoute = null; // 屏上已没有任何页面内容
    }
    function settleView(view) {
        view.inert = false;
        view.removeAttribute('aria-hidden');
        view.classList.remove('is-refreshing');
    }
    function clearSession() {
        state.session += 1;
        clearView();
        state.token = null;
        state.userId = null;
        state.user = null;
        if ($('sbuiNav')) $('sbuiNav').replaceChildren();
    }
    function notice(message, error) {
        $('sbuiNotice').replaceChildren(message ? el('div', 'sbui-notice' + (error ? ' error' : ''), message) : document.createTextNode(''));
    }
    function errorText(err) {
        const b = err && err.body;
        const first = b && (b.message || b.error) || err && err.message || '操作失败，请稍后重试';
        const blocks = b && Array.isArray(b.blockers) ? b.blockers : [];
        return String(first) + (blocks.length ? '\n' + blocks.map((x) => typeof x === 'string' ? x : x.message || x.label || JSON.stringify(x)).join('\n') : '');
    }
    async function request(path, options, ctx) {
        const c = ctx || context();
        assertCurrent(c);
        const o = options || {};
        const controller = new AbortController();
        controllers.add(controller);
        const headers = { Authorization: 'Bearer ' + c.token };
        const init = { method: o.method || 'GET', signal: controller.signal, headers };
        if (o.body !== undefined) {
            if (o.body instanceof FormData) init.body = o.body;
            else { headers['Content-Type'] = 'application/json'; init.body = JSON.stringify(o.body); }
        }
        try {
            const res = await fetch((o.platform ? '/api' : '/api/sysbuild') + path, init);
            assertCurrent(c);
            if (res.status === 401) {
                clearSession();
                logout();
                throw new StaleView();
            }
            let body;
            if (o.format === 'blob') body = await res.blob();
            else if (o.format === 'text') body = await res.text();
            else {
                try { body = await res.json(); } catch (_) { body = null; }
            }
            assertCurrent(c);
            if (!res.ok) {
                const err = new Error(body && (body.message || body.error) || '请求失败（' + res.status + '）');
                err.status = res.status; err.body = body;
                throw err;
            }
            return body;
        } finally { controllers.delete(controller); }
    }
    function fail(err, ctx, target) {
        if (err && (err.stale || err.name === 'AbortError') || ctx && !valid(ctx)) return;
        const msg = errorText(err);
        if (target) target.textContent = msg;
        else notice(msg, true);
        if (err && (err.status === 403 || err.status === 404) && state.route && state.route.get('project')) {
            clearView();
            const unavailable = panel('当前操作不可用', [hint(msg), link('返回项目列表', {})]);
            $('sbuiView').appendChild(unavailable);
            return unavailable; // FB-2g G14：写后重绘遇 403 / 404 收场在这张面板上，renderThenNotice 把本次写入结果追加进去
        }
        return null;
    }
    function field(def) {
        if (def.type === 'checklist') {
            const control = el('fieldset', 'sbui-check-options' + (def.full ? ' sbui-full' : ''));
            control.name = def.name;
            control.appendChild(el('legend', 'sbui-label', def.label + (def.required ? '（必填）' : '')));
            const inputs = [];
            for (const [value, title] of def.options || []) {
                const input = el('input'); input.type = 'checkbox'; input.name = def.name + '[]'; input.value = String(value);
                input.checked = Array.isArray(def.value) && def.value.map(String).includes(String(value));
                control.appendChild(append(el('label'), [input, el('span', '', title)])); inputs.push(input);
            }
            if (!inputs.length) control.appendChild(hint('暂无可选项'));
            if (def.hint) control.appendChild(hint(def.hint));
            return { label: control, control, def, readValue: () => inputs.filter((input) => input.checked).map((input) => input.value) };
        }
        const label = el('label', def.full ? 'sbui-full' : def.span ? 'sbui-span-' + def.span : '');
        const control = el(def.options ? 'select' : def.type === 'textarea' ? 'textarea' : 'input');
        if (!def.options && def.type !== 'textarea') control.type = def.type || 'text';
        control.name = def.name;
        control.required = def.required === true;
        if (def.max !== undefined) control.maxLength = def.max;
        if (def.min !== undefined) control.min = def.min;
        if (def.multiple) control.multiple = true;
        if (def.accept) control.accept = def.accept;
        if (def.options) for (const [v, labelText] of def.options) {
            const opt = el('option', '', labelText); opt.value = String(v); control.appendChild(opt);
        }
        if (def.value !== undefined && def.type !== 'file') control.value = def.value == null ? '' : String(def.value);
        if (def.type === 'checkbox') control.checked = def.value === true;
        if (def.placeholder) control.placeholder = def.placeholder;
        append(label, [el('span', 'sbui-label', def.label + (def.required ? '（必填）' : '')), control, def.hint ? hint(def.hint) : null]);
        return { label, control, def };
    }
    function form(defs, submit, label, ctx, tone) {
        const c = ctx || context();
        const f = el('form');
        const grid = el('div', 'sbui-form-grid');
        const fields = defs.map((def) => def.render ? def.render(c) : field(def));
        fields.forEach((x) => { grid.appendChild(x.label); if (window.SysBuildUI.mountEvidenceField) window.SysBuildUI.mountEvidenceField(x, c); });
        if (window.SysBuildUI.bindEvidenceFields) window.SysBuildUI.bindEvidenceFields(fields);
        const error = el('p', 'sbui-error'); error.setAttribute('role', 'alert');
        const save = button(label || '保存', null, tone === undefined ? 'primary' : tone); save.type = 'submit';
        append(f, [grid, error, append(el('div', 'sbui-form-actions'), [save])]);
        let busy = false;
        f.addEventListener('submit', async (e) => {
            e.preventDefault();
            // FB-2e F15：表单忙锁以 data-submitting 为准——「保存并发起确认」等调用方在表单外挂的按钮也会置这个标记，此时普通提交直接返回，两条写路径不并行
            if (busy || f.dataset.submitting === 'true' || f.dataset.expired === 'true' || !f.reportValidity()) return; // FB-2e F8b：data-expired = 调用方判定这份表单已过期（409），不再接受提交
            try { assertCurrent(c); } catch (err) { fail(err, c, error); return; }
            const values = Object.fromEntries(fields.map(({ control, def, readValue }) => [def.name, readValue ? readValue() : def.type === 'file' ? Array.from(control.files || []) : def.type === 'checkbox' ? control.checked : control.value]));
            const missing = fields.find(({ def }) => def.required === true && Array.isArray(values[def.name]) && values[def.name].length === 0);
            if (missing) { fail(new Error('请选择' + missing.def.label), c, error); return; }
            error.textContent = '';
            const disabledStates = fields.map(({ control }) => control.disabled);
            busy = true; save.disabled = true;
            save.textContent = '正在提交…';
            f.dataset.submitting = 'true';
            const closeButton = f.closest('dialog') && f.closest('dialog').querySelector('[data-sbui-close]');
            if (closeButton) closeButton.disabled = true;
            fields.forEach(({ control }) => { control.disabled = true; });
            try { await submit(values, c); }
            catch (err) { fail(err, c, error); }
            finally {
                busy = false;
                f.dataset.submitting = 'false';
                if (valid(c) && f.isConnected) {
                    save.textContent = label || '保存';
                    if (closeButton) closeButton.disabled = false;
                    // data-expired（调用方判定表单已过期）：提交按钮与各输入保持调用方设置的禁用状态，不在收尾时放开
                    if (f.dataset.expired !== 'true') { save.disabled = false; fields.forEach(({ control }, index) => { control.disabled = disabledStates[index]; }); }
                }
            }
        });
        return f;
    }
    function reserveDialog(parent) {
        assertCurrent(parent || context());
        state.dialog += 1;
        disposeInvalid();
        return Object.assign(context(), { dialog: state.dialog });
    }
    function closeDialog() {
        const dlg = $('sbuiDialog');
        if (dlg.querySelector('form[data-submitting="true"]')) return;
        const currentForm = dlg.querySelector('form');
        if (currentForm && currentForm.sbuiCanClose && currentForm.sbuiCanClose() !== true) return;
        state.dialog += 1;
        state.dialogLease = null;
        disposeInvalid();
        if (dlg.open) dlg.close();
    }
    function dialog(title, defs, submit, label, lease) {
        const c = lease || reserveDialog();
        assertCurrent(c);
        const dlg = $('sbuiDialog');
        dlg.classList.remove('sbui-create-dialog');
        state.dialogLease = c;
        const titleNode = el('h2', '', title); titleNode.id = 'sbuiDialogTitle';
        const close = button('关闭', closeDialog);
        close.dataset.sbuiClose = 'true';
        const f = form(defs, async (values) => {
            await submit(values, c);
            if (valid(c) && dlg.open) {
                state.dialog += 1;
                state.dialogLease = null;
                disposeInvalid();
                dlg.close();
            }
        }, label, c);
        $('sbuiDialogContent').replaceChildren(append(el('header', 'sbui-panel-head'), [titleNode, close]), append(el('div', 'sbui-panel-body'), [f]));
        if (!dlg.open) dlg.showModal();
        return f;
    }
    // 建档短表单的关闭提示属于本模块；随弹窗 DOM 销毁，不跨账号或视图保留输入。
    function guardDialogUnsaved(f, c) {
        const snapshot = () => JSON.stringify(Array.from(f.querySelectorAll('input,select,textarea')).map((input) => [input.name, input.type === 'checkbox' ? input.checked : input.value]));
        const initial = snapshot();
        let warning = null;
        f.sbuiCanClose = () => {
            assertCurrent(c);
            if (snapshot() === initial) return true;
            if (!warning) {
                warning = panel('尚有未保存的内容', [hint('关闭将放弃本次填写，尚未建立项目。'), row(button('继续填写', () => { warning.remove(); warning = null; }), button('放弃未保存内容', () => { f.sbuiCanClose = null; closeDialog(); }, 'danger'))]);
                warning.setAttribute('role', 'alert');
                f.appendChild(warning);
            }
            warning.querySelector('button').focus();
            return false;
        };
    }
    async function stageFiles(projectId, files, c) {
        const ids = [];
        for (const file of files) {
            assertCurrent(c);
            const data = new FormData(); data.append('file', file);
            const result = await request('/projects/' + projectId + '/attachments/stage', { method: 'POST', body: data }, c);
            ids.push(result.attachment.id);
        }
        return ids;
    }
    // FB-2g G8（314 H2）：同 stageFiles，另带服务端回包里每个附件的内容摘要（sha256）——返回 [{ id, sha256 }]，按选择顺序。stageFiles 的签名与返回值不动。
    async function stageFilesDetailed(projectId, files, c) {
        const out = [];
        for (const file of files) {
            assertCurrent(c);
            const data = new FormData(); data.append('file', file);
            const result = await request('/projects/' + projectId + '/attachments/stage', { method: 'POST', body: data }, c);
            // FB-2h H2：另带展示文件名（回包 original_name，服务端按遮蔽规则构造），供缓存键区分「同内容改名重选」
            out.push({ id: result.attachment.id, sha256: result.attachment.sha256 || '', name: result.attachment.original_name || '' });
        }
        return out;
    }
    async function perform(btn, path, body, method) {
        if (btn.disabled) return;
        const c = context();
        btn.disabled = true;
        try { await request(path, { method: method || 'POST', body }, c); await render(); }
        catch (err) { fail(err, c); }
        finally { if (valid(c) && btn.isConnected) btn.disabled = false; }
    }
    function command(label, work, cls, ctx) {
        const c = ctx || context();
        const b = button(label, async () => {
            if (b.disabled) return;
            b.disabled = true;
            b.dataset.submitting = 'true';
            try { assertCurrent(c); await work(c); }
            catch (err) { fail(err, c); }
            finally {
                delete b.dataset.submitting;
                if (valid(c) && b.isConnected) b.disabled = false;
            }
        }, cls);
        return b;
    }
    let acceptedHash = location.hash;
    let previousHash = null;
    let acceptedHistoryState = history.state;
    let acceptedEntry = window.navigation?.currentEntry?.index;
    let programmaticHash = null;
    function drawerBusy() {
        if ($('sbuiView').classList.contains('is-refreshing')) return false; // 留屏的旧内容不算（原先换路由时旧抽屉已被清掉）
        const pane = $('sbuiView').querySelector('.sbui-drawer');
        return !!pane && (pane.querySelector('[data-submitting="true"]') !== null ||
            ($('sbuiDialog').open && $('sbuiDialog').querySelector('form[data-submitting="true"]') !== null));
    }
    function drawer(content, title, back, c) {
        const close = () => {
            if (drawerBusy()) { notice('正在提交，请稍候。'); return; }
            navigate(back);
        };
        const shade = button('', close);
        shade.className = 'sbui-drawer-shade';
        shade.setAttribute('aria-label', '关闭抽屉遮罩');
        shade.setAttribute('tabindex', '-1');
        const pane = el('section', 'sbui-drawer');
        pane.setAttribute('role', 'dialog');
        pane.setAttribute('aria-modal', 'true');
        pane.setAttribute('aria-label', title);
        pane.setAttribute('tabindex', '-1');
        const bar = append(el('header', 'sbui-drawer-header'), [el('h2', '', title), button('关闭抽屉', close)]);
        append(pane, [bar, append(el('div', 'sbui-drawer-body'), [content])]);
        const handleKey = (event) => {
            if (document.querySelector('dialog[open]') || !valid(c)) return;
            if (event.key === 'Escape') {
                event.preventDefault();
                close();
                return;
            }
            if (event.key !== 'Tab') return;
            const focusable = Array.from(pane.querySelectorAll('a[href], button, input, select, textarea, summary, [tabindex]'))
                .filter((node) => node.tabIndex >= 0 && !node.matches(':disabled') && node.getClientRects().length);
            const active = document.activeElement;
            const boundary = event.shiftKey ? focusable[0] : focusable.at(-1);
            if (active === boundary || !focusable.includes(active)) {
                event.preventDefault();
                ((event.shiftKey ? focusable.at(-1) : focusable[0]) || pane).focus();
            }
        };
        window.addEventListener('keydown', handleKey);
        onDispose(c, () => window.removeEventListener('keydown', handleKey));
        requestAnimationFrame(() => { if (pane.isConnected && valid(c)) pane.focus({ preventScroll: true }); });
        return append(el('div', 'sbui-drawer-layer'), [shade, pane]);
    }
    function navigate(params) {
        const next = new URLSearchParams(params).toString();
        if (location.hash.slice(1) === next) render().catch((err) => fail(err));
        else {
            programmaticHash = '#' + next;
            location.hash = next;
        }
    }
    function setView(node, ctx, keepScroll) {
        assertCurrent(ctx);
        const y = window.scrollY;
        $('sbuiView').replaceChildren(node);
        settleView($('sbuiView'));
        $('sbuiView').setAttribute('aria-busy', 'false');
        // 同一页面（同项目、同页签、同阶段，只差抽屉等参数）保持滚动位置；换页回到顶部（原先先清空整页，滚动自然归零）
        if (keepScroll) { if (window.scrollY !== y) window.scrollTo(0, y); } else window.scrollTo(0, 0);
    }
    async function render() {
        if (location.hash !== acceptedHash) previousHash = acceptedHash;
        acceptedHash = location.hash;
        acceptedHistoryState = history.state;
        acceptedEntry = window.navigation?.currentEntry?.index;
        // 保持滚动按「屏上此刻挂着的页面」判断，不按「上一次请求的路由」（codex 371 M-2：A 页切到慢加载的 B，B 没挂上又回 A，屏上仍是 A，不该滚回顶部）
        const prevRoute = state.mountedRoute;
        // 焦点交还（codex 371 M-2）：从页面上的链接打开抽屉时记下这条链接，抽屉关闭、同一页面重新挂上后把焦点还给它
        const active = document.activeElement;
        if (active && active.matches && active.matches('a[href]') && active.closest('#sbuiView') && !active.closest('.sbui-drawer')) state.returnFocusHref = active.getAttribute('href');
        clearView(true);
        const c = context();
        let params = new URLSearchParams(location.hash.slice(1));
        // F18：旧版地址（#todo / #help / #/…/todo / #/…/help）没有对应页面，兜底回到项目列表，不出现「该页面尚未就绪」。
        // FB-2e F22（310 M3）：斜杠写法也要求「没有当前路由参数」，且 todo / help 只按路径段匹配（取第一个 ? 或 & 之前的路径部分，按 / 切段）——
        //   `#/projects/1/todo` 命中；`#/x&rev=42&name=help`（help 出现在查询参数里、带 rev 路由）不命中。
        const hasRouteParam = ['rev', 'notice', 'task', 'new', 'project'].some((k) => params.has(k));
        const legacyPath = location.hash.slice(1).split(/[?&]/)[0];
        const legacySlash = legacyPath.startsWith('/') && legacyPath.split('/').some((seg) => seg === 'todo' || seg === 'help');
        if ((legacySlash || params.has('todo') || params.has('help')) && !hasRouteParam) {
            history.replaceState(null, '', location.pathname + location.search);
            acceptedHash = '';
            params = new URLSearchParams('');
        }
        state.route = params;
        $('sbuiView').setAttribute('aria-busy', 'true');
        if (!$('sbuiView').childElementCount) $('sbuiView').appendChild(el('p', 'sbui-state', '正在加载…'));
        const key = params.has('rev') ? 'revision' : params.has('notice') ? 'notice' : params.has('task') ? 'task' : params.has('new') ? 'new' : params.has('project') ? 'project' : 'list';
        const routeKey = (p) => (p.has('rev') ? 'revision' : p.has('notice') ? 'notice' : p.has('task') ? 'task' : p.has('new') ? 'new' : p.has('project') ? 'project' : 'list');
        const sameValue = (k) => (prevRoute.get(k) || '') === (params.get(k) || '');
        // 独立的修订 / 通知 / 任务页还要比对象编号：换了一条就是换页（codex 371 M-2）
        const objectParam = { revision: 'rev', notice: 'notice', task: 'task' }[key];
        const keepScroll = !!prevRoute && routeKey(prevRoute) === key && sameValue('project') && sameValue('tab')
            && (!objectParam || sameValue(objectParam))
            && (sameValue('node') || !prevRoute.get('node') || !params.get('node'));
        const handler = routes.get(key);
        // FB-2e F20（310 M4）：返回「这一次重绘」的结果——ctx = 本次重绘的视图上下文，mounted = 新内容已挂上，failed = 加载失败（错误已由 fail 显示）。
        //   现有调用点（不用返回值）行为不变；renderThenNotice 靠它判断提示该不该打、要不要补「刷新失败」后缀。
        //   FB-2g G14：另带 panel（重读回 403 / 404、收场在「当前操作不可用」面板上时那张面板）与 errorText（读取失败的原因文字），供 renderThenNotice 把写入结果与读取失败一起显示。
        const result = { ctx: c, mounted: false, failed: false, panel: null, errorText: '' };
        try {
            if (!handler) throw new Error('该页面尚未就绪');
            const node = await handler(params, c);
            if (node) {
                // setView 开头 assertCurrent 对过期的本轮上下文抛 StaleView（进 catch，valid(c) 为假时什么都不做），
                //   所以下面记录屏上页面、交还焦点只在本轮内容真正挂上之后执行；删改 setView 的这道检查前先看这里（codex 372 M-1）
                setView(node, c, keepScroll);
                state.mountedRoute = params;
                result.mounted = true;
                if (!keepScroll) state.returnFocusHref = null; // 换页：不再交还
                else if (state.returnFocusHref && !node.querySelector('.sbui-drawer')) {
                    const back = Array.from(node.querySelectorAll('a[href]')).find((a) => a.getAttribute('href') === state.returnFocusHref);
                    state.returnFocusHref = null;
                    if (back) back.focus({ preventScroll: true });
                }
            }
        } catch (err) {
            if (valid(c)) {
                $('sbuiView').replaceChildren(); settleView($('sbuiView')); $('sbuiView').setAttribute('aria-busy', 'false');
                state.mountedRoute = null;
                result.panel = fail(err, c);
                result.failed = true;
                result.errorText = errorText(err);
            }
        }
        // 处理函数没返回内容也没报错（自行跳转等）：不让旧内容一直以不可点的状态留在屏上，回到原先「正在加载」的样子
        if (valid(c) && !result.mounted && !result.failed && $('sbuiView').classList.contains('is-refreshing')) {
            $('sbuiView').replaceChildren(el('p', 'sbui-state', '正在加载…'));
            settleView($('sbuiView'));
            state.mountedRoute = null;
        }
        return result;
    }
    // F16（302 M4 / 303 M4）：写操作成功后重绘页面再弹全局提示——重绘期间若用户已换号 / 退出 / 跳到别的地址，就不再把上一页的提示打到新页面上。
    //   message 为函数时在核对通过后才取值（需要用重绘后的数据拼文案时用）。
    async function renderThenNotice(c, message, error) {
        const hashBefore = location.hash;
        // FB-2g G14（314 M3）①：开始重绘之前先核调用方的上下文仍有效，无效直接返回——不再先重绘（会清掉当前视图、中止请求、关弹窗）、后核对。
        if (!valid(c)) return;
        const redraw = await render();
        const sameIdentity = !!c && c.session === state.session && c.userId === state.userId && c.token === state.token
            && localStorage.getItem('token') === c.token && location.hash === hashBefore;
        if (!sameIdentity) return;
        // FB-2h H5（318 L1）：函数型提示放到「这次重绘仍拥有视图」的判断之后才求值（面板分支先核面板仍挂载，其余分支先核 valid(redraw.ctx)）——
        //   同址二次重绘时旧回调读到的是新视图，不该再被调用；求值抛错按错误语气显示固定话术，不让异常吞掉整条提示。
        const evaluate = () => {
            if (typeof message !== 'function') return { text: message, tone: error };
            try { return { text: message(), tone: error }; } catch (_) { return { text: '操作已完成，提示生成失败，请刷新查看', tone: true }; }
        };
        // FB-2g G14 ②：重读回 403 / 404、重绘收场在「当前操作不可用」面板上：写入已经成功，把本次提示作为一行追加进面板（成功语气加前缀，错误语气原样），不让写入结果消失。
        if (redraw.panel && redraw.panel.isConnected) {
            const shown = evaluate();
            redraw.panel.appendChild(hint(shown.tone ? shown.text : '刚才的操作已完成：' + shown.text));
            return;
        }
        // FB-2e F20：提示只打给「这一次重绘」仍是当前视图的情形（重绘期间又换了视图 / 又起了一次重绘，ctx 已失效，这条提示属于上一页，不打）。
        if (!valid(redraw.ctx)) return;
        const shown = evaluate();
        // FB-2g G4 / G14 ③：这次重绘没能加载出内容（redraw.failed，错误已由 fail 显示）时，成功与错误两种语气都补「（页面刷新失败，请手动刷新）」，
        //   并把读取失败的原因与本次提示拼在一起显示，不互相覆盖（313 M4 / 314 M3）。
        if (redraw.failed) {
            notice(shown.text + '（页面刷新失败，请手动刷新）' + (redraw.errorText ? '\n' + redraw.errorText : ''), shown.tone);
            return;
        }
        notice(shown.text, shown.tone);
    }
    async function init() {
        const ok = await checkAuth();
        if (!ok) return;
        state.token = localStorage.getItem('token');
        state.user = currentUser;
        state.userId = Number(currentUser.id);
        // C6 通知链接用 query。首次接入后统一成 hash 并移除 query，之后返回列表不会重新打开旧通知。
        if (!location.hash && location.search) history.replaceState(null, '', location.pathname + '#' + location.search.slice(1));
        if ($('sbuiNav')) { $('sbuiNav').replaceChildren(); $('sbuiNav').hidden = true; }
        await render();
    }
    window.addEventListener('hashchange', () => {
        if (drawerBusy() && location.hash !== acceptedHash && location.hash !== programmaticHash) {
            const index = window.navigation?.currentEntry?.index;
            if (Number.isInteger(index) && Number.isInteger(acceptedEntry) && index !== acceptedEntry) {
                history.go(acceptedEntry - index);
            } else {
                const url = location.pathname + location.search + acceptedHash;
                if (location.hash === previousHash) history.pushState(acceptedHistoryState, '', url);
                else history.replaceState(acceptedHistoryState, '', url);
                acceptedEntry = index;
            }
            notice('正在提交，请稍候。');
            return;
        }
        if (drawerBusy() && location.hash === acceptedHash) return;
        programmaticHash = null;
        render().catch((err) => fail(err));
    });
    document.addEventListener('click', (event) => {
        const anchor = event.target.closest?.('#sysbuildApp a[href^="#"]');
        if (!anchor || anchor.hash === acceptedHash || !drawerBusy()) return;
        event.preventDefault();
        notice('正在提交，请稍候。');
    }, true);
    // 下拉菜单（测试环境 / 流转规则 / 更多，都是 details.sbui-project-more）点菜单以外任意处或按 Esc 收起（用户 12-14 定）。
    //   点菜单里面不收；从菜单里打开的弹窗（dialog）里操作也不收。
    function closeMenus(except) {
        for (const menu of document.querySelectorAll('#sysbuildApp details.sbui-project-more[open]')) {
            if (!except || !menu.contains(except)) menu.open = false;
        }
    }
    document.addEventListener('click', (event) => {
        if (!(event.target instanceof Element) || event.target.closest('dialog')) return;
        closeMenus(event.target);
    }, true);
    document.addEventListener('keydown', (event) => {
        if (event.key !== 'Escape' || document.querySelector('dialog[open]')) return;
        // 398 L-1：焦点在将被收起的菜单内容里时，移回该菜单的入口（summary），不让焦点留在隐藏的控件上。
        const active = document.activeElement;
        const holder = active && active.closest ? active.closest('#sysbuildApp details.sbui-project-more[open]') : null;
        closeMenus(null);
        if (holder && active !== holder.querySelector(':scope > summary')) holder.querySelector(':scope > summary')?.focus();
    });
    window.addEventListener('beforeunload', (event) => {
        if (drawerBusy()) {
            event.preventDefault();
            event.returnValue = '';
        }
    });
    window.addEventListener('storage', (e) => {
        if (e.key !== 'token' && e.key !== 'user' && e.key !== null) return;
        clearSession();
        $('sbuiView').appendChild(panel('登录身份已变化', [hint('已清除当前页面内容，请重新加载。'), button('重新加载', () => location.reload())]));
    });
    window.addEventListener('pagehide', clearSession);
    window.addEventListener('pageshow', (e) => { if (e.persisted) init().catch((err) => fail(err)); });
    $('sbuiDialog').addEventListener('cancel', (event) => {
        event.preventDefault();
        try { closeDialog(); } catch (err) { fail(err); }
    });
    $('sbuiDialog').addEventListener('close', () => {
        if ($('sbuiDialog').open) return;
        if (state.dialogLease && state.dialogLease.dialog === state.dialog) state.dialog += 1;
        state.dialogLease = null;
        disposeInvalid();
        $('sbuiDialogContent').replaceChildren();
    });
    function cleanPersonName(name) {
        return String(name == null ? '' : name)
            .replace(/[（(]\s*(?:PM|项目经理|需求方领导|需求方负责人|开发方领导|开发负责人|开发方负责人|只读领导|开发人员|开发成员|业务负责人)\s*[）)]\s*$/i, '')
            .trim();
    }
    window.SysBuildUI = { PAGE_INCOMPLETE, state, $, el, append, row, text, hint, button, link, panel, table, facts, badge, tag, avatar, disclosure, context, valid, assertCurrent, request, fail, errorText, notice, form, dialog, drawer, reserveDialog, closeDialog, guardDialogUnsaved, stageFiles, stageFilesDetailed, perform, command, navigate, render, renderThenNotice, onDispose, releaseUrl, cleanPersonName,
        registerRoute: (key, fn) => routes.set(key, fn), registerTab: (key, label, fn, visible) => tabs.set(key, { label, render: fn, visible }), tabs,
        objectUrl: (blob) => { const u = URL.createObjectURL(blob); urls.add(u); return u; },
        id: (raw) => { if (!/^[1-9][0-9]*$/.test(String(raw)) || !Number.isSafeInteger(Number(raw))) throw new Error('编号不合法'); return Number(raw); },
    };
    document.addEventListener('DOMContentLoaded', () => init().catch((err) => fail(err)));
}());

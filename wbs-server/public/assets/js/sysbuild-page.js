/* 项目管理：项目列表、弹窗建档、项目工作台框架、身份卡与垂直时间线。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const projectLabels = Object.freeze({ active: '进行中', paused: '已暂停', terminated: '已终止', closed: '已结项' });
    const nodeLabels = Object.freeze({ not_started: '未开始', in_progress: '进行中', closed: '已收口', cancelled: '已取消' });
    const buildLabels = Object.freeze({ outsource: '外包开发', procurement: '采购实施', inhouse: '自研' });
    const labelOf = (dict, value) => Object.prototype.hasOwnProperty.call(dict, value) ? dict[value] : String(value == null ? '—' : value);
    const optional = (s) => s === '' ? null : s;
    const projectTones = Object.freeze({ active: 'active', paused: 'hold', closed: 'done', terminated: 'archived' });
    const stageTones = Object.freeze({ not_started: 'wait', in_progress: 'active', closed: 'done' });
    const stageLabels = Object.freeze({ not_started: '未开始', in_progress: '进行中', closed: '已完成' });

    function heading(title, subtitle, actions, badgeNode) {
        const titleRow = A.append(A.el('div', 'sbui-heading-title-row'), [A.el('h1', '', title), badgeNode || null]);
        return A.append(A.el('header', 'sbui-heading'), [
            A.append(A.el('div'), [titleRow, subtitle ? A.el('p', 'sbui-subtitle', subtitle) : null]),
            actions || null,
        ]);
    }
    function projectStatus(project) {
        return A.el('span', 'u-status-badge sem-' + (projectTones[project.status] || 'wait'), labelOf(projectLabels, project.status));
    }
    function completionSummary(view) {
        if (!view || !view.date) return A.el('span', 'sbui-estimate', '未排期');
        const days = view.days_remaining;
        const text = days === null ? null : days < 0 ? '已过 ' + Math.abs(days) + ' 天' : days === 0 ? '今天到期' : '剩 ' + days + ' 天';
        return A.append(A.el('span', 'sbui-estimate'), [
            A.el('span', '', view.date),
            text ? A.el('span', 'sbui-countdown' + (view.tone ? ' ' + view.tone : ''), text) : null,
            view.delay_days ? A.el('span', 'sbui-delay', '顺延 ' + view.delay_days + ' 天') : null,
        ]);
    }
    function partyText(parties, side) {
        const items = (parties || []).filter((party) => party.side === side);
        const resp = items.map((party) => A.cleanPersonName(party.responsible || party.delegate?.name)).filter(Boolean).join('、');
        const leader = items.map((party) => A.cleanPersonName(party.leader || party.owner?.name)).filter(Boolean).join('、');
        return {
            resp: resp || '—',
            leader: leader || '—',
            short: resp || leader || '—',
        };
    }
    function personMini(roleLabel, textValue, titleText) {
        const name = A.el('div', 'sbui-person-mini-name', textValue);
        if (titleText) name.title = titleText;
        return A.append(A.el('div', 'sbui-person-mini'), [A.el('div', 'sbui-person-mini-role', roleLabel), name]);
    }
    function projectCard(project) {
        const info = project.card;
        const fullName = project.system_name + (project.phase_name ? ' · ' + project.phase_name : '');
        const title = A.el('a', 'sbui-project-card-title', fullName);
        title.href = '#project=' + project.id;
        const tags = A.append(A.el('div', 'sbui-card-meta-tags'), [
            A.tag(labelOf(buildLabels, project.build_type)),
            project.oa_number ? A.tag('OA ' + project.oa_number) : null,
            info.range_unconfirmed_started ? A.el('span', 'u-status-badge sem-failed', '范围未确认已开工') : null,
        ]);
        const stages = A.el('div', 'sbui-stage-segments');
        stages.setAttribute('aria-label', '阶段进度');
        for (const stage of info.stages) {
            const item = A.el('span', 'sbui-stage-segment ' + (stageTones[stage.status] || 'wait'));
            item.title = stage.name + ' · ' + labelOf(stageLabels, stage.status);
            item.setAttribute('aria-label', item.title);
            stages.appendChild(item);
        }
        const stageLink = info.current_stage
            ? A.link(info.current_stage.name, { project: project.id, tab: 'plan', node: info.current_stage.id })
            : A.text('全部阶段已完成');
        const demand = partyText(info.parties, 'demand');
        const dev = partyText(info.parties, 'dev');
        const pmName = A.cleanPersonName(project.pm_name) || '—';
        const peopleStrip = A.append(A.el('div', 'sbui-people-strip'), [
            personMini('项目 PM', pmName, 'PM：' + pmName),
            personMini('需求方', demand.short, '需求方负责人：' + demand.resp + ' · 领导：' + demand.leader),
            personMini('开发方', dev.short, '开发方负责人：' + dev.short),
        ]);
        let actionStrip = null;
        if (info.waiting && info.waiting.count > 0) {
            const top = info.waiting.top_action;
            const summaryText = top
                ? top.label + (info.waiting.count > 1 ? '（共 ' + info.waiting.count + ' 项待处理）' : '')
                : '需我处理 ' + info.waiting.count + ' 项';
            const goRoute = top && top.route ? top.route : { project: project.id };
            const goLink = A.el('a', '', '去处理 →');
            goLink.href = '#' + new URLSearchParams(goRoute).toString();
            actionStrip = A.append(A.el('div', 'sbui-action-strip'), [
                A.el('span', '', summaryText + (info.waiting.send_failed ? ' · 含待补发通知' : '')),
                goLink,
            ]);
        }
        const cardCls = 'sbui-project-card' + (info.range_unconfirmed_started ? ' has-risk' : info.waiting && info.waiting.count > 0 ? ' has-action' : '');
        const card = A.append(A.el('article', cardCls), [
            A.append(A.el('header', 'sbui-project-card-header'), [
                A.append(A.el('div'), [title, tags]),
                projectStatus(project),
            ]),
            A.append(A.el('div', 'sbui-stage-wrap'), [
                A.append(A.el('div', 'sbui-stage-head'), [
                    A.row(A.text('当前阶段'), stageLink),
                    A.el('span', 'sbui-muted', '必须做的事 ' + info.required.done + ' / ' + info.required.total),
                ]),
                stages,
            ]),
            peopleStrip,
            A.append(A.el('div', 'sbui-row sbui-between'), [
                A.row(A.el('span', 'sbui-muted', '预计完成'), completionSummary(info.estimated_completion)),
                info.unclassified ? A.link('待定性 ' + info.unclassified, { project:project.id, tab:'plan', section:'summary' }) : null,
            ]),
            actionStrip,
        ]);
        card.addEventListener('click', (event) => {
            if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
            if (event.target.closest('a, button, input, select, textarea, summary')) return;
            const selectedText = window.getSelection && window.getSelection().toString();
            if (selectedText && selectedText.trim()) return;
            A.navigate({ project: project.id });
        });
        return card;
    }
    async function list(params, c) {
        const requestedScope = params.get('scope');
        const path = requestedScope === 'all' || requestedScope === 'mine' ? '/project-cards?scope=' + requestedScope : '/project-cards';
        const data = await A.request(path, null, c);
        A.assertCurrent(c);
        const host = A.el('div');
        const isAll = data.scope === 'all';
        const ops = A.row();
        if (data.actions && data.actions.create === true) ops.appendChild(A.command('新建项目', (cc) => openNewProject(data, cc), 'primary', c));
        // F17：「管理员视角」只给平台管理员；其他可列全部项目的角色只写「全部项目」。
        //   FB-2b LOW-16：这里借用了 actions.create_pm_required 来判「是平台管理员」——该标志的本意是「新建项目时必须指定 PM」（只有平台管理员建项目才需要指定，
        //   后端 projects 列表的 actions 里它等于平台管理员身份），并不是专门的「管理员视角」字段。属于借用，记入待合入说明：后端可加明确字段（如 actions.admin_view），前端再改读它。
        const scopeBadge = A.badge(isAll ? (data.actions && data.actions.create_pm_required === true ? '管理员视角' : '全部项目视角') + ' · 全平台共 ' + data.projects.length + ' 个项目' : '与你相关的 ' + data.projects.length + ' 个项目', isAll ? 'amber' : 'neutral');
        const subtitle = isAll
            ? '默认呈现平台全部项目，需处理的待办与风险已在卡片顶部高亮标示。'
            : '待办和风险显示在相关项目卡片上。';
        host.appendChild(heading(isAll ? '全部项目' : '我的项目', subtitle, ops, scopeBadge));
        // F18（302 M7）：有权限者（服务端 actions.list_all）可在「我参与的 / 全部项目」之间切换；无权限者不显示切换，也不显示链接。
        if (data.actions && data.actions.list_all === true) {
            const mineLink = A.link('我参与的', { scope: 'mine' });
            const allLink = A.link('全部项目', { scope: 'all' });
            (isAll ? allLink : mineLink).setAttribute('aria-current', 'page');
            host.appendChild(A.append(A.el('nav', 'sbui-scope-switch'), [mineLink, allLink]));
            host.lastChild.setAttribute('aria-label', '项目范围切换');
        }

        let quickMode = 'all';
        let viewMode = 'cards';
        const bannerSlot = A.el('div');
        const kpiGrid = A.el('section', 'sbui-kpi-grid');
        host.appendChild(bannerSlot);
        host.appendChild(kpiGrid);

        const search = A.el('input');
        search.type = 'search';
        search.placeholder = '搜索系统名称、期次、PM 或 OA 单号';
        search.setAttribute('aria-label', '搜索项目');
        const status = A.el('select');
        status.setAttribute('aria-label', '筛选项目状态');
        for (const [v, label] of [['', '全部状态'], ...Object.entries(projectLabels)]) {
            const option = A.el('option', '', label);
            option.value = v;
            status.appendChild(option);
        }
        const buildFilter = A.el('select');
        buildFilter.setAttribute('aria-label', '筛选建设方式');
        for (const [v, label] of [['', '全部建设方式'], ...Object.entries(buildLabels)]) {
            const option = A.el('option', '', label);
            option.value = v;
            buildFilter.appendChild(option);
        }
        const btnCards = A.button('卡片视图', () => { viewMode = 'cards'; syncControls(); filter(); });
        const btnTable = A.button('列表视图', () => { viewMode = 'table'; syncControls(); filter(); });
        const viewSwitch = A.append(A.el('div', 'sbui-segmented'), [btnCards, btnTable]);
        const toolbar = A.append(A.el('section', 'sbui-toolbar'), [
            A.append(A.el('div', 'sbui-toolbar-group'), [search, status, buildFilter]),
            A.append(A.el('div', 'sbui-toolbar-group'), [viewSwitch]),
        ]);
        host.appendChild(toolbar);
        const results = A.el('div');
        host.appendChild(results);

        const hasWaiting = (p) => !!(p.card && p.card.waiting && p.card.waiting.count > 0);
        const hasRisk = (p) => !!(p.card && (p.card.range_unconfirmed_started || (p.card.estimated_completion && p.card.estimated_completion.days_remaining !== null && p.card.estimated_completion.days_remaining < 0)));

        function renderBanner() {
            const summary = data.waiting_summary || { project_count: 0, total_count: 0, top_item: null };
            bannerSlot.replaceChildren();
            if (summary.project_count > 0) {
                const top = summary.top_item;
                const desc = top
                    ? '最紧迫：' + top.system_name + (top.phase_name ? ' · ' + top.phase_name : '') + ' — ' + top.label
                    : '请在下方高亮卡片中直接进入办理。';
                const actions = A.el('div', 'sbui-guide-actions');
                if (top && top.route) actions.appendChild(A.link('立即办理首项 →', top.route, 'primary'));
                bannerSlot.appendChild(A.append(A.el('div', 'sbui-guide-banner'), [
                    A.append(A.el('div', 'sbui-guide-main'), [
                        A.el('div', 'sbui-guide-title', '你有 ' + summary.project_count + ' 个项目存在待处理事项（共 ' + summary.total_count + ' 项）'),
                        A.el('div', 'sbui-guide-desc', desc),
                    ]),
                    actions,
                ]));
            } else if (data.projects.length > 0) {
                bannerSlot.appendChild(A.append(A.el('div', 'sbui-guide-banner calm'), [
                    A.append(A.el('div', 'sbui-guide-main'), [
                        A.el('div', 'sbui-guide-title', '当前没有需要你紧急处理的待办'),
                        A.el('div', 'sbui-guide-desc', '点击任意项目卡片可进入查看阶段进度、必做材料与确认档案。'),
                    ]),
                ]));
            }
        }

        function renderKpis() {
            const total = data.projects.length;
            const activeCount = data.projects.filter((p) => p.status === 'active').length;
            const waitingCount = data.projects.filter(hasWaiting).length;
            const riskCount = data.projects.filter(hasRisk).length;
            const closedCount = data.projects.filter((p) => p.status === 'closed' || p.status === 'terminated').length;
            const defs = [
                ['all', isAll ? '全部项目' : '与我相关', total, '进行中 ' + activeCount + ' 个'],
                ['waiting', '有待办的项目', waitingCount, '点击只看这些项目'],
                ['risk', '风险 / 逾期预警', riskCount, '范围未确认开工或已逾期'],
                ['closed', '已结项 / 归档', closedCount, '历史档案完整留痕'],
            ];
            kpiGrid.replaceChildren(...defs.map(([key, label, value, sub]) => {
                const btn = A.el('button', 'sbui-kpi-card');
                btn.type = 'button';
                btn.setAttribute('aria-pressed', quickMode === key ? 'true' : 'false');
                A.append(btn, [
                    A.el('span', 'sbui-kpi-label', label),
                    A.el('span', 'sbui-kpi-value', key === 'waiting' ? value + ' 个' : value),
                    A.el('span', 'sbui-kpi-sub', sub),
                ]);
                btn.addEventListener('click', () => {
                    quickMode = quickMode === key && key !== 'all' ? 'all' : key;
                    syncControls();
                    filter();
                });
                return btn;
            }));
        }

        function syncControls() {
            btnCards.setAttribute('aria-pressed', viewMode === 'cards' ? 'true' : 'false');
            btnTable.setAttribute('aria-pressed', viewMode === 'table' ? 'true' : 'false');
            renderBanner();
            renderKpis();
        }

        function filter() {
            if (!A.valid(c)) return;
            const q = search.value.trim().toLocaleLowerCase();
            const rows = data.projects.filter((p) => {
                if (quickMode === 'waiting' && !hasWaiting(p)) return false;
                if (quickMode === 'risk' && !hasRisk(p)) return false;
                if (quickMode === 'closed' && !['closed', 'terminated'].includes(p.status)) return false;
                if (status.value && p.status !== status.value) return false;
                if (buildFilter.value && p.build_type !== buildFilter.value) return false;
                if (q && ![p.system_name, p.phase_name, p.pm_name, p.oa_number].some((v) => String(v || '').toLocaleLowerCase().includes(q))) return false;
                return true;
            });
            results.replaceChildren();
            if (!rows.length) {
                results.appendChild(A.panel(null, [A.el('p', 'sbui-state', data.projects.length ? '没有符合筛选条件的项目。' : '暂无可查看的项目。')]));
                return;
            }
            if (viewMode === 'table') {
                results.appendChild(A.panel('项目列表', [A.table(['系统 / 期次', '状态', '当前阶段', '建设方式', 'PM', '预计完成', '操作'], rows.map((p) => [
                    A.link(p.system_name + (p.phase_name ? ' · ' + p.phase_name : ''), { project: p.id }),
                    projectStatus(p),
                    p.card && p.card.current_stage ? p.card.current_stage.name : '—',
                    labelOf(buildLabels, p.build_type),
                    A.cleanPersonName(p.pm_name) || '—',
                    p.card ? completionSummary(p.card.estimated_completion) : '—',
                    A.link('进入项目', { project: p.id }),
                ]))]));
                return;
            }
            const active = [];
            const compact = [];
            for (const project of rows) (project.card && ['active', 'paused'].includes(project.status) ? active : compact).push(project);
            if (active.length) results.appendChild(A.append(A.el('div', 'sbui-project-grid'), active.map(projectCard)));
            if (compact.length) results.appendChild(A.panel('其他项目（已结项 / 已终止）', [A.table(['系统 / 期次', '状态', '建设方式', 'PM', '预计完成'], compact.map((p) => [
                A.link(p.system_name + (p.phase_name ? ' · ' + p.phase_name : ''), { project: p.id }),
                projectStatus(p), labelOf(buildLabels, p.build_type), A.cleanPersonName(p.pm_name) || '—', p.card ? completionSummary(p.card.estimated_completion) : '—',
            ]))]));
        }
        search.addEventListener('input', filter);
        status.addEventListener('change', filter);
        buildFilter.addEventListener('change', filter);
        syncControls();
        filter();
        return host;
    }

    function basicFields(project) {
        const p = project || {};
        return [
            { name: 'system_name', label: '系统名称', value: p.system_name || '', required: true, max: 100 },
            { name: 'phase_name', label: '期次', value: p.phase_name || '', max: 50 },
            { name: 'goal', label: '建设目标 / 立项说明', value: p.goal || '', type: 'textarea', max: 2000, full: true },
            { name: 'oa_number', label: 'OA 单号', value: p.oa_number || '', max: 20 },
            { name: 'initiated_on', label: '立项日期', value: p.initiated_on || '', type: 'date' },
        ];
    }
    async function newProject(params, c) {
        const capabilities = await A.request('/projects', null, c);
        if (!capabilities.actions || capabilities.actions.create !== true) return A.panel('新建项目', [A.hint('当前账号不能新建项目。'), A.link('返回项目列表', {})]);
        const host = await list(params, c);
        await openNewProject(capabilities, c);
        return host;
    }
    async function openNewProject(capabilities, c) {
        const lease = A.reserveDialog(c);
        const spans = { system_name: 5, phase_name: 3, oa_number: 4, initiated_on: 4 };
        const defs = basicFields().filter((field) => field.name !== 'goal').map((field) => ({ ...field, span: spans[field.name] }));
        defs.splice(2, 0, { name: 'build_type', label: '建设方式', required: true, span: 4, options: [['', '请选择建设方式'], ...Object.entries(buildLabels)], hint: '保存后不可更改，将按此方式带出默认批次与节点。' });
        const users = await A.request('/users/active', { platform: true }, lease);
        if (capabilities.actions.create_pm_required === true) {
            defs.push({ name: 'pm_user_id', label: '项目负责人（PM）', required: true, span: 4, options: [['', '请选择 PM'], ...users.map((u) => [u.id, u.display_name || u.username])], hint: '管理员代建须指定 PM。代建不会让管理员自动成为项目成员。' });
        }
        defs.push(...A.initialPeopleFields(A.personOptions(users)));
        A.assertCurrent(lease);
        const f = A.dialog('新建项目', defs, async (v, cc) => {
            const body = { system_name: v.system_name, phase_name: optional(v.phase_name), build_type: v.build_type, oa_number: optional(v.oa_number), initiated_on: optional(v.initiated_on) };
            if (v.pm_user_id) body.pm_user_id = A.id(v.pm_user_id);
            body.demand_parties = v.demand_parties;
            const dev = v.dev_party;
            const devIds = Array.isArray(dev.developer_user_ids) ? dev.developer_user_ids.map(A.id) : [];
            if ((dev.name || '').trim() || dev.responsible_user_id || devIds.length) {
                body.dev_party = {
                    name: dev.name,
                    responsible_user_id: dev.responsible_user_id ? A.id(dev.responsible_user_id) : null,
                    developer_user_ids: devIds,
                };
            }
            const result = await A.request('/projects', { method: 'POST', body }, cc);
            A.navigate({ project: result.project.id, tab: 'plan', stage: 'initiation' });
        }, '保存', lease);
        A.$('sbuiDialog').classList.add('sbui-create-dialog');
        A.guardDialogUnsaved(f, lease);
        f.prepend(A.hint('指定的人员保存后立即加入。立项材料和确认在项目内办理。'));
        f.querySelector('[name="system_name"]').focus();
    }

    function identityCard(detail) {
        const me = detail.me;
        const badges = [];
        const lines = [];
        if (me.is_readonly) {
            badges.push(A.badge('只读账号', 'neutral'));
            lines.push('你使用领导只读账号。可以查看档案，并按本人当前资格完成本人的确认；登记、维护等写入由服务端拒绝。');
        }
        if (me.is_admin) {
            // F17：只读账号的平台管理员写入被服务端拒绝，不显示「可代办」。
            const canProxy = me.is_super_admin === true && !me.is_readonly;
            badges.push(A.badge(canProxy ? '平台管理员（可代办）' : '平台管理员', 'amber'));
            lines.push(me.is_readonly ? '你拥有管理员的项目查看范围，当前账号的只读限制仍然生效。' : me.is_pm ? '你是平台管理员，并担任本项目 PM。' + (me.is_super_admin === true ? '也可代办须由对方本人做的确认与表态；代办会记为「管理员代办」。' : '') : me.is_super_admin === true ? '你是平台管理员。可查看全部项目、暂停或重开项目，不必接管就能做 PM 的全部操作，也可代办须由对方本人做的确认与表态；代办会记为「管理员代办」。' : '你是平台管理员。可查看全部项目、暂停或重开项目。管理人员或履行 PM 职责前请先接管。');
        }
        if (me.is_pm) {
            badges.push(A.badge('本项目 PM', 'blue'));
            lines.push(me.is_readonly ? '你在本项目登记为 PM，当前账号只读，登记与维护限制仍然生效。' : '你是本项目 PM。负责整理推进事实、维护材料与计划、办理登记、发起确认和核对收口；不能代替他人自动同意。');
        }
        // FB-2b 5（Q6）：开发方只有一名负责人，后端把他同时落成任职与授权（membership-people.js:78-91；rules.js:187 / :196），
        //   所以 owner_of_parties 与 delegate_of_parties 里都会出现他所在的开发方，这里按参与方去重只显示一次「开发方负责人」。
        const shownDevParties = new Set();
        for (const partyId of me.owner_of_parties || []) {
            const p = detail.parties.find((x) => x.id === partyId);
            if (!p) continue;
            if (p.side === 'dev') {
                shownDevParties.add(partyId);
                badges.push(A.badge(p.name + ' · 开发方负责人', 'green'));
                lines.push('你是' + p.name + '的开发方负责人。' + (me.is_readonly ? '按当前资格处理本人的确认。' : '负责需求与计划双确认、开发评估与进度汇报。'));
            } else {
                badges.push(A.badge(p.name + ' · 现任领导', 'amber'));
                lines.push('你是' + p.name + '的现任领导。负责立项与结项确认，并在需求与计划确认、验收确认发起及正式上线改期时接收知悉。');
            }
        }
        for (const partyId of me.delegate_of_parties || []) {
            const p = detail.parties.find((x) => x.id === partyId);
            if (!p || (p.side === 'dev' && shownDevParties.has(partyId))) continue;
            if (p.side === 'dev') {
                badges.push(A.badge(p.name + ' · 开发方负责人', 'green'));
                lines.push('你是' + p.name + '的开发方负责人。' + (me.is_readonly ? '按当前资格处理本人的确认。' : '负责需求与计划双确认、开发评估与进度汇报。'));
            } else {
                badges.push(A.badge(p.name + ' · 生效负责人', 'green'));
                lines.push('你是' + p.name + '的生效负责人。' + (me.is_readonly ? '按当前资格处理本人的确认。' : '负责需求与计划确认、上线前验收确认、范围或顺延表态及日常协作对接。'));
            }
        }
        if (me.roles.includes('member')) {
            const myParty = detail.parties.find((x) => x.id === me.party_id);
            badges.push(A.badge(myParty && myParty.side === 'dev' ? myParty.name + ' · 开发人员' : '项目成员', 'neutral'));
            lines.push(me.is_readonly ? '你是已加入的只读成员。可以查看项目历史，并按本人资格完成确认；当前账号不提供登记与维护权限。' : '你是已加入的项目成员。可以查看项目历史、登记事实和提出任务。');
        }
        return A.append(A.el('div', 'sbui-identity sbui-stack'), [
            A.el('h2', '', '我在本项目中的身份'),
            badges.length ? A.row(...badges) : null,
            ...lines.map(A.hint),
        ]);
    }
    async function editBasics(detail, c) {
        A.assertCurrent(c);
        A.dialog('修改项目基本信息', basicFields(detail.project), async (v, cc) => {
            await A.request('/projects/' + detail.project.id, { method: 'PATCH', body: Object.fromEntries(Object.entries(v).map(([k, val]) => [k, k === 'system_name' ? val : optional(val)])) }, cc);
            await A.render();
        });
    }
    async function changePm(detail, c, takeover) {
        A.assertCurrent(c);
        const lease = A.reserveDialog(c);
        const users = takeover ? [] : await A.request('/users/active', { platform: true }, lease);
        A.assertCurrent(lease);
        const defs = [];
        if (!takeover) defs.push({ name: 'pm_user_id', label: '新 PM', required: true, options: [['', '请选择'], ...users.map((u) => [u.id, u.display_name || u.username])] });
        defs.push({ name: 'reason', label: takeover ? '接管原因' : '更换原因', type: 'textarea', required: true, max: 500 });
        // FB-2h H8（318 M6）：更换 / 接管绑定打开表单时所见的现任 PM；读不到 = 页面数据不完整，不打开表单、不发请求（H1 同一原则）
        const seenPm = Number(detail.project.pm_user_id);
        if (!Number.isSafeInteger(seenPm) || seenPm <= 0) throw new Error(A.PAGE_INCOMPLETE);
        A.dialog(takeover ? '接管为本项目 PM' : '更换项目 PM', defs, async (v, cc) => {
            // 409 = 页面所见的现任 PM 已被别人换掉：关表单、整页重绘并提示服务端原因（FB-2g G11 同一收场）
            try { await A.request('/projects/' + detail.project.id + '/pm', { method: 'POST', body: { pm_user_id: takeover ? A.state.userId : A.id(v.pm_user_id), reason: v.reason, expected_pm_user_id: seenPm } }, cc); } catch (err) {
                // 只有「现任 PM 已变」这一种 409 走关表单重绘；候选人冲突等其他 409 仍留在表单里显示原因
                if (err && err.status === 409 && err.body && typeof err.body.message === 'string' && err.body.message.startsWith('项目 PM 已变更') && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '保存', lease);
    }
    function cardCounts(data, nodeId) {
        const required = data.cards.filter((card) => card.required && (nodeId === undefined || card.node_id === nodeId));
        return required.filter((card) => card.complete).length + ' / ' + required.length;
    }
    function tabIsVisible(key, detail) {
        const spec = A.tabs.get(key);
        return !!spec && (!spec.visible || spec.visible(detail) === true);
    }
    function projectPerson(detail, side, label) {
        const parties = detail.parties.filter((item) => item.side === side);
        const delegates = parties.map((item) => A.cleanPersonName(item.delegate?.name)).filter(Boolean).join('、');
        const leaders = parties.map((item) => A.cleanPersonName(item.owner?.name)).filter(Boolean).join('、');
        const node = A.el('span', 'sbui-head-person', label + ' ' + (delegates || leaders || '—'));
        node.title = side === 'dev'
            ? label + '负责人 ' + (delegates || leaders || '待指定')
            : label + '负责人 ' + (delegates || '待指定') + ' · 领导 ' + (leaders || '待指定');
        return node;
    }
    function selectedStageId(plan, params) {
        return params.get('node') || (params.get('stage') === 'initiation'
            ? String(plan.nodes.find((node) => node.template_key === 'p_initiation' && node.batch_id === null)?.id || '') : '');
    }
    function projectHeader(detail, plan, materials, ops, params, c) {
        const p = detail.project;
        const name = p.system_name + (p.phase_name ? ' · ' + p.phase_name : '');
        const title = A.el('h1', 'sbui-project-name', name);
        title.title = name;
        let more = null;
        if (ops.childElementCount) {
            more = A.append(A.el('details', 'sbui-project-more'), [A.el('summary', '', '更多'), ops]);
            ops.classList.add('sbui-project-menu');
        }
        const pm = A.el('span', 'sbui-head-person', 'PM ' + (A.cleanPersonName(p.pm_name) || '—'));
        pm.title = pm.textContent;
        const back = A.link('← 项目列表', {}, 'sbui-head-back');
        back.setAttribute('aria-label', '返回项目列表');
        const topRow = A.append(A.el('div', 'sbui-hero-top'), [
            A.append(A.el('div', 'sbui-hero-title-group'), [
                back, title, projectStatus(p),
                A.tag(labelOf(buildLabels, p.build_type)),
            ]),
            A.row(A.work.newTaskButton(detail, selectedStageId(plan, params), c), more),
        ]);
        const activeStages = plan.nodes.filter(n => n.status === 'in_progress');
        const stageInfo = activeStages.length === 1 ? A.link(activeStages[0].name, {project:p.id,tab:'plan',node:activeStages[0].id}) : A.link(activeStages.length ? activeStages.length + ' 个阶段进行中' : '暂无进行中阶段', {project:p.id,tab:'plan'});
        const metaRow = A.append(A.el('div', 'sbui-hero-meta'), [
            pm, A.row(A.el('span','sbui-head-caption','当前阶段'), stageInfo),
            A.append(A.el('span', 'sbui-head-estimate'), [A.el('span', 'sbui-head-caption', '预计完成'), completionSummary(plan.project.estimated_completion)]),
            A.el('span', 'sbui-head-required', '必须做的事 ' + cardCounts(materials)),
        ]);
        return A.append(A.el('header', 'sbui-project-header'), [topRow, metaRow]);
    }
    function projectRail(detail, plan, materials, tab, params) {
        const p = detail.project.id;
        const selected = selectedStageId(plan, params);
        const projectLinks = [
            ['overview', '概览'], ['packages', '对方确认'], ['members', '成员'],
            ['timeline', '全项目时间线'], ['notifications', '通知处理'], ['records', '全部记录'],
        ];
        const nav = A.el('nav', 'sbui-project-rail');
        nav.setAttribute('aria-label', '项目导航');
        const links = A.el('div', 'sbui-rail-items');
        for (const [key, name] of projectLinks) {
            if (!tabIsVisible(key, detail)) continue;
            const link = A.link(name, { project: p, tab: key }, 'sbui-rail-link');
            const active = tab === key || (key === 'records' && (['entries', 'materials', 'handover'].includes(tab) || (tab === 'plan' && !selected)));
            if (active) link.setAttribute('aria-current', 'page');
            links.appendChild(link);
        }
        const stages = A.el('div', 'sbui-rail-items');
        const byId = new Map(plan.nodes.map((node) => [node.id, node]));
        for (const id of plan.display_stage_ids) {
            const n = byId.get(id);
            const link = A.link(n.name, { project: p, tab: 'plan', node: n.id }, 'sbui-rail-link');
            const dot = A.el('span', 'sbui-rail-dot ' + (stageTones[n.status] || 'wait'));
            dot.title = labelOf(stageLabels, n.status);
            link.prepend(dot);
            const amount = cardCounts(materials, n.id);
            link.appendChild(A.el('span', 'sbui-rail-count', amount));
            if (tab === 'plan' && String(n.id) === selected) link.setAttribute('aria-current', 'page');
            stages.appendChild(link);
        }
        return A.append(nav, [A.el('h2', '', '项目视图'), links, A.el('h2', '', '阶段推进轨'), stages]);
    }
    function allRecords(detail) {
        const p = detail.project.id;
        const destinations = [['plan', '全部阶段'], ['handover', '上线与交接'], ['entries', '登记与办理'], ['packages', '对方确认'], ['materials', '材料版本']];
        const links = destinations.filter(([tab]) => tabIsVisible(tab, detail)).map(([tab, name]) => A.link(name, { project: p, tab }));
        return A.panel('全部记录与归档入口', [A.hint('选择下方分类查阅本项目全部阶段计划、上线交接、登记办理、确认单与材料版本。'), A.row(...links)]);
    }
    function buildProjectActionBanner(detail, todo) {
        const id = detail.project.id;
        // F24：待办读取失败（todo.unavailable）不影响项目页打开，条幅只说明「暂时读不到」，不冒充「暂无待办」。
        if (todo.unavailable === true) {
            return A.append(A.el('div', 'sbui-guide-banner calm'), [
                A.append(A.el('div', 'sbui-guide-main'), [
                    A.el('div', 'sbui-guide-title', '待办提示暂时无法读取'),
                    A.el('div', 'sbui-guide-desc', '不影响本项目页面使用；刷新页面可重试，或从左侧导航进入各页签查看。'),
                ]),
            ]);
        }
        const items = todo.items || {};
        const mine = (items.confirm || []).filter((x) => Number(x.project_id) === id);
        const handling = (items.handle || []).filter((x) => Number(x.project_id) === id);
        const taskKinds = { task_classify:['待 PM 定性','classify'], task_confirm:['待你表态','confirm'], task_confirm_unnotified:['待提醒确认','notifications'], work_task:['待办理',''], task_review:['待你验收','review'] };
        const reports = (items.report_due || []).filter((x) => Number(x.project_id) === id);
        const failed = (items.send_failed || []).filter((x) => Number(x.project_id) === id);
        // F14（302 H2）：服务端对每类待办设显示上限（item_cap）；本项目在某类里被截掉的条数 = omitted_by_project[类别][项目编号]。
        //   有被截掉的项目待办时不能说「暂无待办」，要说明还有多少没列出，并给「查看全部待办」入口（指向对应页签，那里按服务端全量列出）。
        const omitted = [];
        const omittedByProject = todo.omitted_by_project || {};
        const omittedTargets = {
            confirm: { project: id, tab: 'packages' }, handle: { project: id, tab: 'packages' }, ...Object.fromEntries(Object.keys(taskKinds).map(k=>[k,{project:id,tab:'plan',task_list:1}])),
            report_due: { project: id, tab: 'plan' }, send_failed: { project: id, tab: 'notifications' },
        };
        for (const category of Object.keys(omittedByProject)) {
            const n = Number((omittedByProject[category] || {})[id] || 0);
            if (n > 0) omitted.push({ category, n });
        }
        const omittedTotal = omitted.reduce((sum, x) => sum + x.n, 0);
        // FB-2e F17（309 M6）：逐类列出「类别名 N 项」，每类各带自己的入口（原来只挂第一类的入口，其余类别的被截条目找不到去处）。
        //   「办理」类（handle）的入口核对：服务端这类待办只来自「已有异议 / 不认可、仍待 PM 处理的确认任务」（notify.js 的 handle 构造，每条带 task_id + revision_id），
        //   直达逻辑（下面 handling 分支）对带 task_id 的条目跳确认任务页；被截掉的条目看不到具体任务，对应的汇总入口就是「对方确认」页签（异议任务在那里列出并可改发），所以 handle → packages 是对的，不改。
        const omittedLabels = { confirm: '待你确认', handle: '待办理', ...Object.fromEntries(Object.entries(taskKinds).map(([k,v])=>[k,v[0]])), report_due: '进度汇报待交', send_failed: '通知发送失败' };
        const omittedNote = omittedTotal > 0
            ? A.append(A.el('div', 'sbui-guide-desc sbui-todo-omitted'), [
                '本项目还有 ' + omittedTotal + ' 项待办没有在此列出（每类最多显示 ' + (todo.item_cap || '若干') + ' 项）：',
                ...omitted.flatMap((x) => [
                    A.link((omittedLabels[x.category] || x.category) + ' ' + x.n + ' 项', omittedTargets[x.category] || { project: id, tab: 'overview' }),
                    ' ',
                ]),
            ])
            : null;
        const actions = A.el('div', 'sbui-guide-actions');
        const parts = [];
        if (mine.length) {
            parts.push(mine.length + ' 项待你确认');
            const first = mine[0];
            const route = first.revision_id ? { task: first.task_id, revision_id: first.revision_id } : { task: first.task_id };
            actions.appendChild(A.link('立即查阅确认 (' + mine.length + ')', route, 'primary'));
        }
        for (const [key,[label,section]] of Object.entries(taskKinds)) {
            const group = (items[key] || []).filter(t=>Number(t.project_id) === id);
            if (!group.length) continue;
            parts.push(label + ' ' + group.length + ' 项');
            const toTask = t => ({project:id, tab:'plan', node:t.node_id, work_task:t.work_task_id, ...(section?{section}:{}), ...(t.round_id?{round:t.round_id}:{})});
            if (group.length === 1) actions.appendChild(A.link(label + ' · ' + group[0].title,toTask(group[0])));
            else actions.appendChild(A.disclosure(label + '（' + group.length + '）',group.map(t=>A.link(t.title,toTask(t)))));
        }
        if (reports.length) {
            parts.push(reports.length + ' 期进度汇报待交');
            actions.appendChild(A.link('提交进度汇报', { project: id, tab: 'plan', node: reports[0].node_id }));
        }
        if (handling.length) {
            parts.push(handling.length + ' 项待办理');
            const first = handling[0];
            const route = first.task_id
                ? (first.revision_id ? { task: first.task_id, revision_id: first.revision_id } : { task: first.task_id })
                : (first.entry_id ? { project: id, tab: 'entries', entry: first.entry_id } : { project: id, tab: 'packages' });
            actions.appendChild(A.link('去办理 (' + handling.length + ')', route));
        }
        if (failed.length && tabIsVisible('notifications', detail)) {
            parts.push(failed.length + ' 条通知发送失败');
            actions.appendChild(A.link('去补发通知', { project: id, tab: 'notifications' }));
        }
        if (!parts.length && omittedTotal === 0) return A.el('p','sbui-hint','当前本项目暂无需要你立即处理的待办');
        if (!parts.length) {
            return A.append(A.el('div', 'sbui-guide-banner'), [
                A.append(A.el('div', 'sbui-guide-main'), [A.el('div', 'sbui-guide-title', '本项目有待办未在此列出'), omittedNote]),
            ]);
        }
        return A.append(A.el('div', 'sbui-guide-banner'), [
            A.append(A.el('div', 'sbui-guide-main'), [
                A.el('div', 'sbui-guide-title', '当前推进焦点：' + parts.join(' · ')),
                A.el('div', 'sbui-guide-desc', '点击右侧按钮直接进入对应办理页面，完成后状态自动刷新。'),
                omittedNote,
            ]),
            actions,
        ]);
    }
    async function projectTab(detail, plan, materials, tab, params, c) {
        if (tab === 'plan' && params.get('task_list') === '1' && !params.has('work_task')) {
            const data = await A.request('/projects/'+detail.project.id+'/tasks',null,c);
            A.assertCurrent(c);
            return A.panel('本项目全部任务',[window.SysBuildItemView.list(data.tasks,{
                variant:'compact',
                open:t=>A.navigate({project:detail.project.id,tab:'plan',node:t.node_id,work_task:t.id}),
            })],A.link('返回计划',{project:detail.project.id,tab:'plan'}));
        }
        const renderTab = A.tabs.get(tab).render;
        const keys = {
            packages: ['version', '确认内容'], materials: ['material_version', '材料版本'], entries: ['entry', '记录'],
            plan: params.has('card') ? ['card', '必须做的事'] : ['work_task', '任务'],
        };
        const spec = keys[tab];
        if (!spec || !params.has(spec[0])) return renderTab(detail, params, c);
        const [key, title] = spec;
        const base = new URLSearchParams(params);
        for (const field of ['version', 'material_version', 'entry', 'card', 'work_task','section','round']) base.delete(field);
        base.set('tab', tab);
        const selected = params.has('node') ? A.id(params.get('node')) : null;
        const master = await renderTab(detail, base, c);
        A.assertCurrent(c); // F16：两段加载之间核视图令牌，切走后不再拉抽屉内容
        let content;
        let drawerTitle = title;
        if (key === 'card') {
            const stage = plan.nodes.find((node) => node.id === selected);
            if (!stage) throw new Error('该阶段不属于当前项目');
            if (A.stageCardTitle) drawerTitle = A.stageCardTitle(stage, materials, params.get('card')) || title;
            content = await A.stageCardDetail(detail, stage, materials, params.get('card'), c);
        } else if (key === 'work_task') {
            content = await A.work.taskView(detail, A.id(params.get(key)), selected, c, base, params);
        } else {
            content = await renderTab(detail, params, c, base);
        }
        A.assertCurrent(c);
        return A.append(A.el('div'), [master, A.drawer(content, drawerTitle, base, c)]);
    }
    const retiredProjectTabs = new Set(['items', 'history']);
    function retiredProjectAddress(params, tab) {
        const retiredStep = !A.tabs.has(tab) && ['1', '2', '3'].includes(params.get('step'));
        return tab === 'opinions' || params.has('opinion') || retiredStep || retiredProjectTabs.has(tab) || params.has('invitation') || params.has('delegation');
    }
    function requestedProjectTab(params) {
        const requestedTab = params.get('tab') || (params.get('view') === 'send-intents' ? 'notifications' : 'overview');
        if (retiredProjectAddress(params, requestedTab)) return 'overview';
        if (params.has('version')) return 'packages';
        if (params.has('material_version')) return 'materials';
        if (params.has('entry')) return 'entries';
        return A.tabs.has(requestedTab) ? requestedTab : 'overview';
    }
    async function project(params, c) {
        const id = A.id(params.get('project'));
        const [detail, plan, todo, materials] = await Promise.all([
            A.request('/projects/' + id, null, c), A.request('/projects/' + id + '/plan', null, c),
            // F24：待办只是页面上的提示条，读取失败不能让整页打不开；视图过期（stale / Abort）照常上抛，由外层静默丢弃。
            A.request('/my/todo', null, c).catch((err) => {
                if (err && (err.stale || err.name === 'AbortError')) throw err;
                return { unavailable: true, items: {} };
            }),
            A.request('/projects/' + id + '/materials', null, c),
        ]);
        A.assertCurrent(c);
        A.state.detail = detail; A.state.plan = plan; A.state.materials = materials;
        const host = A.el('div');
        const ops = A.row();
        if (detail.actions.edit_basics === true) ops.appendChild(A.button('修改基本信息', () => editBasics(detail, c).catch((err) => A.fail(err, c))));
        if (detail.actions.change_pm === true) ops.appendChild(A.command('更换 PM', () => changePm(detail, c, false), '', c));
        if (detail.actions.takeover === true) ops.appendChild(A.command('接管', () => changePm(detail, c, true), '', c));
        if (detail.actions.change_status === true) for (const target of detail.actions.status_targets) {
            const targetLabel = { active: detail.project.status === 'paused' ? '恢复项目' : '重开项目', paused: '暂停项目', terminated: '终止项目' }[target] || target;
            ops.appendChild(A.button(targetLabel, () => { A.assertCurrent(c); A.dialog(targetLabel, [{ name: 'reason', label: '原因', type: 'textarea', required: true, max: 500 }], async (v, cc) => { await A.request('/projects/' + id + '/status', { method: 'POST', body: { to: target, reason: v.reason } }, cc); await A.render(); }); }, target === 'terminated' ? 'danger' : ''));
        }
        host.appendChild(projectHeader(detail, plan, materials, ops, params, c));
        host.appendChild(buildProjectActionBanner(detail, todo));
        const requestedTab = requestedProjectTab(params);
        const tab = tabIsVisible(requestedTab, detail) ? requestedTab : 'overview';
        if (requestedTab !== tab) host.appendChild(A.hint('当前账号不能查看该项目页签。'));
        const pane = A.el('section', 'sbui-project-pane');
        pane.appendChild(await projectTab(detail, plan, materials, tab, params, c));
        if (tab === 'overview') {
            const basicsCard = A.panel('项目基础档案', [
                A.row(projectPerson(detail,'demand','需求方'), projectPerson(detail,'dev','开发方')),
                A.facts([['OA 单号', detail.project.oa_number], ['立项日期', detail.project.initiated_on], ['创建时间', detail.project.created_at]]),
                detail.project.goal ? A.append(A.el('div', 'sbui-stack'), [A.el('span', 'sbui-label', '建设目标 / 立项说明'), A.el('div', 'sbui-longtext', detail.project.goal)]) : null,
            ]);
            const idPanel = A.panel(null, [identityCard(detail)]);
            pane.appendChild(A.append(A.el('div', 'sbui-overview-grid'), [basicsCard, idPanel]));
        }
        host.appendChild(A.append(A.el('div', 'sbui-project-layout'), [projectRail(detail, plan, materials, tab, params), pane]));
        const layer = pane.querySelector('.sbui-drawer-layer');
        if (!layer) return host;
        host.inert = true;
        host.setAttribute('aria-hidden', 'true');
        return A.append(A.el('div'), [host, layer]);
    }

    async function timeline(detail, params, c) {
        const labels = Object.freeze({
            project_created: '建立项目', project_updated: '修改项目基本信息', project_status_changed: '变更项目状态', project_pm_changed: '更换 PM / 接管',
            party_created: '添加参与方', party_renamed: '修改参与方名称', member_added: '添加成员', member_removed: '移出成员',
            appointment_activated: '领导任职生效', appointment_ended: '结束领导任职',
            delegation_activated: '负责人授权生效', delegation_revoked: '撤销负责人授权',
            node_created: '带出 / 新增节点', node_started: '开始节点', node_closed: '收口节点', node_reopened: '重开节点', node_cancelled: '取消节点', node_plan_set: '设定节点计划', node_rescheduled: '调整节点排期', node_actual_corrected: '更正实际日期',
            package_version_submitted: '提交内容包确认', package_version_effective: '内容包生效', package_version_withdrawn: '撤回内容包确认', confirmation_recorded: '记录本人确认决定',
            entry_created: '新增登记', entry_action_recorded: '追加办理记录',
            golive_recorded: '记录正式上线', golive_revoked: '撤销正式上线',
            attachment_staged: '暂存附件', attachment_bound: '绑定附件', attachment_frozen: '冻结确认附件清单', attachment_masked: '受控遮蔽附件', attachment_deleted: '软删除附件',
            send_intent_attempted: '记录通知发送尝试', send_intents_resent: '补发通知', send_intent_read_confirmed: '记录通知已读回执', notice_created: '生成知会',
            work_task_assigned: '指派任务', work_task_returned: '办理人交回任务', work_task_withdrawn: '撤销任务',
            task_classified: 'PM 定性', task_closed:'按去向结束任务', task_reopened:'重新打开任务', task_impact_reported:'填报任务影响',
            task_round_created:'登记确认轮次', task_round_voided:'作废确认轮次', task_vote_decided:'需求部门表态', task_round_concluded:'确认轮次结束',
            work_task_created: '新增阶段任务', work_task_resolved: '记录任务结果',
            material_applicable_restored: '恢复材料为适用', material_card_removed: '删除自建材料卡片',
            record_removed: '平台管理员移除记录', work_task_admin_edited: '平台管理员编辑任务',
        });
        function dotTone(eventType) {
            if (['package_version_effective', 'confirmation_recorded', 'node_closed', 'golive_recorded', 'task_round_concluded', 'work_task_resolved'].includes(eventType)) return 'green';
            if (['work_task_created', 'package_version_submitted', 'node_rescheduled', 'project_status_changed', 'record_removed', 'work_task_withdrawn'].includes(eventType)) return 'amber';
            return 'blue';
        }
        const host = A.panel('全项目时间线', [A.hint('按时间倒序永久记录全部关键事实；点击右侧按钮直达对应对象核对原文与凭据。')]);
        const holder = A.el('div', 'sbui-panel-body');
        const all = [];
        let cursor = null;
        let first = true;
        const more = A.command('加载更早记录', async (cc) => { await load(cc); }, '', c);
        function target(e) {
            if (e.event_type === 'record_removed') return { project: detail.project.id, tab: 'overview' }; // 对象已移除，详情打不开
            if (e.object_type === 'entry') return { project: detail.project.id, tab: 'entries', entry: e.object_id };
            if (e.object_type === 'package_version') return { project: detail.project.id, tab: 'packages', version: e.object_id };
            if (e.object_type === 'confirm_task') return { task: e.object_id };
            if (e.object_type === 'work_task') return { project: detail.project.id, tab: 'plan', work_task: e.object_id };
            if (['member', 'appointment', 'delegation', 'party'].includes(e.object_type)) return { project: detail.project.id, tab: 'members' };
            return { project: detail.project.id, tab: 'overview' };
        }
        async function load(cc) {
            const result = await A.request('/projects/' + detail.project.id + '/events?limit=50' + (!first && cursor ? '&before=' + cursor : ''), null, cc);
            A.assertCurrent(cc);
            first = false;
            all.push(...result.items);
            cursor = result.next_before;
            if (!all.length) {
                holder.replaceChildren(A.el('p', 'sbui-state', '暂无时间线记录'));
            } else {
                const listNode = A.el('div', 'sbui-timeline');
                for (const e of all) {
                    const card = A.append(A.el('div', 'sbui-tl-card'), [
                        A.append(A.el('div'), [
                            A.el('div', 'sbui-tl-title', e.label || labels[e.event_type] || '追加项目推进事实'),
                            A.el('div', 'sbui-tl-meta', (e.operator_name || '—') + ' · ' + e.created_at),
                        ]),
                        A.link('查看相关记录 #' + e.object_id, target(e)),
                    ]);
                    listNode.appendChild(A.append(A.el('div', 'sbui-tl-item'), [A.el('span', 'sbui-tl-dot ' + dotTone(e.event_type)), card]));
                }
                holder.replaceChildren(listNode);
            }
            more.hidden = cursor === null;
        }
        await load(c);
        host.appendChild(holder);
        host.appendChild(A.append(A.el('div', 'sbui-panel-body'), [more]));
        return host;
    }

    A.registerRoute('list', list); A.registerRoute('new', newProject); A.registerRoute('project', project);
    A.registerTab('timeline', '全项目时间线', timeline);
    A.registerTab('records', '全部记录', allRecords);
    A.heading = heading; A.labelOf = labelOf; A.projectLabels = projectLabels; A.nodeLabels = nodeLabels;
}());

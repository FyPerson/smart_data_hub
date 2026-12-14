/* 排期、节点收口与上线；前置条件由服务端提供并在提交时重核。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const stageStates = { not_started: '未开始', in_progress: '进行中', closed: '已完成', cancelled: '已取消' };
    const recordKinds = { baseline: '范围确认锁定的原定计划', plan_change: '计划 / 改期记录', actual_start: '实际开始', actual_end: '实际结束', actual_correct: '更正实际日期' };
    const testEnvStatuses = {
        desensitized: { label: '数据已脱敏', tone: 'green' },
        synthetic: { label: '模拟测试数据', tone: 'blue' },
        pending_desensitize: { label: '待脱敏 · 注意保密', tone: 'amber' },
    };
    const span = (p) => p ? p.start + ' → ' + p.end : '未设置';
    const isTestEnvStage = (node) => {
        if (!node) return false;
        if (['b_dev', 'b_config', 'b_test', 'b_uat', 'b_training', 'b_golive'].includes(node.template_key)) return true;
        return typeof node.g_stage === 'string' && /(?:^|\+)(?:G3|G4|G5)(?:\+|$)/.test(node.g_stage);
    };
    function openTestEnvDialog(detail, current, c) {
        const lease = A.reserveDialog(c);
        A.assertCurrent(lease);
        const cur = current || {};
        const form = A.dialog(cur.url ? '维护固定测试环境地址' : '登记固定测试环境地址', [
            { name: 'url', label: '测试环境固定地址（http:// 或 https://）', required: true, max: 500, full: true, value: cur.url || '', placeholder: '例如：http://192.168.1.192:48081/crmtest' },
            { name: 'data_status', label: '测试数据脱敏状态', required: true, value: cur.data_status || 'pending_desensitize',
                options: [['pending_desensitize', '待脱敏（当前含真实或快照数据，注意保密）'], ['desensitized', '数据已脱敏'], ['synthetic', '模拟测试数据']] },
            { name: 'account_guide', label: '测试账号获取方式（严禁填写明文密码）', max: 300, full: true, value: cur.account_guide || '', placeholder: '例如：联系开发方负责人私发测试账号，切勿在平台填写密码' },
            { name: 'note', label: '当前已部署模块与说明', type: 'textarea', max: 500, full: true, value: cur.note || '', placeholder: '例如：已上测人员查询/工资查询/导出；当前为 10-10 数据快照' },
        ], async (v, cc) => {
            await A.request('/projects/' + detail.project.id + '/test-env', {
                method: 'PUT',
                body: {
                    url: v.url,
                    data_status: v.data_status,
                    account_guide: v.account_guide || null,
                    note: v.note || null,
                },
            }, cc);
            await A.renderThenNotice(cc, '已保存固定测试环境信息，需求方可直接在开发/测试/验收阶段访问。');
        }, '保存测试环境', lease);
        form.prepend(A.hint('安全红线：此处只登记访问地址、数据脱敏状态与账号获取指引，切勿填写任何明文密码或密钥。每次更新自动留痕。'));
    }
    function testEnvBar(detail, testEnvData, c) {
        const env = testEnvData?.test_env || null;
        const canUpdate = testEnvData?.actions?.update === true;
        const history = Array.isArray(testEnvData?.history) ? testEnvData.history : [];
        const bar = A.el('section', 'sbui-test-env-bar' + (env ? '' : ' is-empty'));
        const head = A.el('div', 'sbui-test-env-head');
        const left = A.el('div', 'sbui-test-env-title');
        left.appendChild(A.el('strong', '', '固定测试环境入口'));
        if (env) {
            const st = testEnvStatuses[env.data_status] || testEnvStatuses.pending_desensitize;
            left.appendChild(A.badge(st.label, st.tone));
        } else {
            left.appendChild(A.badge('未登记', 'neutral'));
        }
        const ops = A.row();
        if (env && /^https?:\/\//i.test(env.url)) {
            const visit = A.el('a', 'sbui-btn primary sbui-btn-xs', '打开测试环境 ↗');
            visit.href = env.url;
            visit.target = '_blank';
            visit.rel = 'noopener noreferrer';
            ops.appendChild(visit);
        }
        if (canUpdate) {
            const btn = A.button(env ? '维护测试地址' : '登记测试地址', () => openTestEnvDialog(detail, env, c), env ? '' : 'primary');
            btn.classList.add('sbui-btn-xs');
            ops.appendChild(btn);
        }
        A.append(head, [left, ops]);
        bar.appendChild(head);
        if (!env) {
            bar.appendChild(A.el('p', 'sbui-test-env-empty', '尚未登记固定测试环境地址。建议开发方提供固定测试环境入口，便于需求方随时预览、并在每次微调完成后直接上线核对。'));
            return bar;
        }
        const urlRow = A.el('div', 'sbui-test-env-url-row');
        urlRow.appendChild(A.el('span', 'sbui-test-env-lbl', '访问地址：'));
        if (/^https?:\/\//i.test(env.url)) {
            const a = A.el('a', 'sbui-test-env-link', env.url);
            a.href = env.url;
            a.target = '_blank';
            a.rel = 'noopener noreferrer';
            urlRow.appendChild(a);
        } else {
            urlRow.appendChild(A.el('code', '', env.url));
        }
        bar.appendChild(urlRow);
        if (env.account_guide) {
            bar.appendChild(A.append(A.el('div', 'sbui-test-env-meta'), [
                A.el('span', 'sbui-test-env-lbl', '账号指引：'),
                A.text(env.account_guide),
            ]));
        }
        if (env.note) {
            bar.appendChild(A.append(A.el('div', 'sbui-test-env-meta'), [
                A.el('span', 'sbui-test-env-lbl', '已部署说明：'),
                A.text(env.note),
            ]));
        }
        bar.appendChild(A.el('div', 'sbui-test-env-foot', '最近更新：' + (env.updated_by_name || '项目成员') + ' · ' + (env.updated_at || '')));
        if (history.length > 1) {
            const histList = A.el('ul', 'sbui-test-env-hist');
            history.slice(1).forEach((item) => {
                const st = testEnvStatuses[item.data_status] || testEnvStatuses.pending_desensitize;
                histList.appendChild(A.el('li', '', item.updated_at + ' · ' + (item.updated_by_name || '成员') + ' · ' + item.url + '（' + st.label + '）' + (item.note ? ' — ' + item.note : '')));
            });
            bar.appendChild(A.disclosure('历史维护记录（' + (history.length - 1) + ' 条）', histList));
        }
        return bar;
    }
    function completionFields(nodes) {
        if (!nodes || !nodes.length) return [];
        return [{ name: 'complete_node_ids', label: '一并完成（可选）', type: 'checklist', full: true,
            options: nodes.map((n) => [n.id, n.name + ' · ' + (stageStates[n.status] || n.status)]),
            hint: '仅完成选中的阶段，记录当天的实际结束。' }];
    }
    // FB-2z-s4a（349 H1）：「一并完成」的阶段绑定打开表单时所见的各阶段最近一次收口 / 重开事件编号（候选项 last_close_event_id，null = 没有过）。
    //   勾选的阶段不在候选里、或候选项没给这个字段（undefined）= 页面数据不完整，不发请求；没勾选任何阶段时不带（没有要绑定的对象）。
    function stageEventsBody(candidates, selectedIds) {
        if (!selectedIds.length) return {};
        const pairs = selectedIds.map((id) => {
            const cand = (candidates || []).find((n) => n.id === id);
            if (!cand || cand.last_close_event_id === undefined) throw new Error(A.PAGE_INCOMPLETE);
            return [String(id), cand.last_close_event_id];
        });
        return { expected_stage_events: Object.fromEntries(pairs) };
    }
    function blockers(rows, projectId) {
        if (!rows || !rows.length) return A.hint('服务端当前检查：前置条件已满足。提交时将重新核对。');
        return A.append(A.el('ul', 'sbui-checklist'), rows.map((r) => {
            const item = A.el('li', 'sbui-error');
            item.appendChild(A.text(r.message || r));
            if (projectId) {
                const ids = (values) => Array.from(new Set(values || [])).filter((id) => Number.isSafeInteger(id) && id > 0);
                item.appendChild(A.row(...ids(r.node_ids).map((id) => {
                    const stage = A.state.plan?.nodes?.find((node) => node.id === id);
                    const link = A.link('查看阶段', { project: projectId, tab: 'plan', node: id });
                    const label = stage?.name || '阶段 #' + id;
                    link.title = label;
                    link.setAttribute('aria-label', '查看阶段：' + label);
                    return link;
                })));
                if (r.pending_work?.length) item.appendChild(A.row(...A.work.closingItemLinks(projectId,r.pending_work)));
            }
            return item;
        }));
    }
    async function closeNode(detail, node, c) {
        const lease = A.reserveDialog(c);
        const plan = await A.request('/projects/' + detail.project.id + '/plan', null, lease);
        A.assertCurrent(lease);
        const fresh = plan.nodes.find((n) => n.id === node.id);
        if (!fresh || fresh.actions.view_close_checklist !== true) throw new Error('该阶段当前不能完成，请刷新后核对');
        // FB-2h H7（318 M5）：收口绑定打开表单时所见的最近一次收口 / 重开事件（null = 没有过）；读接口没给这个字段 = 页面数据不完整，不发请求（H1 同一原则）
        if (fresh.last_close_event_id === undefined) throw new Error(A.PAGE_INCOMPLETE);
        const seenCloseEventId = fresh.last_close_event_id;
        const form = A.dialog('完成阶段 · ' + fresh.name, [
            { name: 'checked', label: fresh.template_key === 'p_closing' ? '已核对前置，确认本次同时将项目标为已结项' : '已核对当前前置，确认完成并记录实际结束', type: 'checkbox', required: true, full: true },
            ...completionFields(fresh.completion_candidates),
        ], async (v, cc) => {
            if (!fresh.actions.close) throw new Error('当前不能完成阶段，请刷新后核对');
            if (!v.checked) throw new Error('请先核对阶段完成条件');
            // 409 = 页面所见的收口 / 重开状态已变：关表单、整页重绘并提示服务端原因（FB-2g G11 同一收场）
            const completeIds = (v.complete_node_ids || []).map(A.id);
            const stageEvents = stageEventsBody(fresh.completion_candidates, completeIds); // FB-2z-s4a（349 H1）：请求之前核对，取不到就停下
            try { await A.request('/nodes/' + fresh.id + '/close', { method: 'POST', body: { complete_node_ids: completeIds, expected_node_event_id: seenCloseEventId, ...stageEvents } }, cc); } catch (err) {
                if (err?.status===409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '确认完成', lease);
        form.prepend(A.panel('阶段完成条件', [blockers(fresh.close_blockers, detail.project.id)]));
        if (!fresh.actions.close || fresh.close_blockers.length) {
            form.querySelector('button[type="submit"]').disabled = true;
            form.appendChild(A.hint(plan.project.status==='paused' ? '项目已暂停' : '请先处理以上事项，再重新打开检查清单。'));
        }
    }
    // 平台管理员直接完成（补录已过去的阶段）：不看必做事项与确认前置，被跳过的事项由服务端随事件留痕；按打开时所见的收口 / 重开事件绑定。
    async function adminCompleteNode(detail, node, c) {
        const lease = A.reserveDialog(c);
        // 预览接口与写端同一条权限规则、同一个跳过清单函数（codex 370 M-3）；无权或状态不符时由接口报错
        const preview = await A.request('/nodes/' + node.id + '/admin-complete-preview', null, lease);
        A.assertCurrent(lease);
        if (!preview || !Array.isArray(preview.skipped_blockers) || preview.last_close_event_id === undefined || typeof preview.same_day_only !== 'boolean') throw new Error(A.PAGE_INCOMPLETE);
        const seenCloseEventId = preview.last_close_event_id;
        const now = new Date();
        const pad = (n) => String(n).padStart(2, '0');
        const todayStr = now.getFullYear() + '-' + pad(now.getMonth() + 1) + '-' + pad(now.getDate()); // 只作普通阶段完成日期的默认值
        const closing = node.batch_id === null && node.template_key === 'p_closing';
        const fields = [
            // 实际开始默认留空，只在管理员明确录入时提交（codex 370 M-4）：弹窗打开期间别处更正过实际开始时，不把旧值写回
            { name: 'actual_start', label: '实际开始（可选）', type: 'date', value: '', hint: preview.actual_start ? '当前记录为 ' + preview.actual_start + '；不填保留，填了不同日期会追加一条更正记录。' : '不填则与完成日期相同。' },
        ];
        // 里程碑与结项只能记当天（codex 370 M-2）：上线与结项按操作时刻参与后续规则
        if (!preview.same_day_only) fields.push({ name: 'actual_end', label: '完成日期', type: 'date', required: true, value: todayStr });
        fields.push(
            { name: 'reason', label: '说明（依据或来源）', type: 'textarea', max: 500, required: true, full: true },
            { name: 'checked', label: node.is_golive_milestone ? '确认直接完成，并同时记本批正式上线' : closing ? '确认直接完成，并同时将项目标为已结项' : '确认直接完成，不再走本阶段的完成条件', type: 'checkbox', required: true, full: true },
        );
        const form = A.dialog('直接完成阶段 · ' + node.name, fields, async (v, cc) => {
            if (!v.checked) throw new Error('请先勾选确认');
            // 只限当天的节点不传完成日期，由服务端在写入时取当天（codex 371 M-1）
            const body = { reason: v.reason, expected_node_event_id: seenCloseEventId };
            if (!preview.same_day_only) body.actual_end = v.actual_end;
            if (v.actual_start) body.actual_start = v.actual_start;
            try { await A.request('/nodes/' + node.id + '/admin-complete', { method: 'POST', body }, cc); } catch (err) {
                if (err && err.status === 409 && err.body && err.body.code === 'SYSBUILD_STATE' && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '确认直接完成', lease);
        const skipped = preview.skipped_blockers.map((b) => (b.source === 'golive' ? '上线条件：' : '') + String(b.message || b.code || ''));
        form.prepend(A.panel('将跳过的完成条件', [skipped.length
            ? A.append(A.el('ul', 'sbui-checklist'), skipped.map((text) => A.el('li', '', text)))
            : A.hint('本阶段没有未满足的完成条件。')]));
        form.prepend(A.hint('仅平台管理员可用，用于补录已经过去的阶段。操作人记为管理员，不发送通知。'
            + (preview.same_day_only ? (node.is_golive_milestone ? '试运行阶段直接完成即记本批正式上线，完成日期记为今天。' : '结项直接完成即关闭项目，完成日期记为今天。') : '')));
    }
    async function planChange(detail, node, c, tasks) {
        const lease = A.reserveDialog(c);
        const mode = node.plan_write_mode;
        if (!['draft', 'reschedule'].includes(mode)) throw new Error('计划写入方式未就绪，请刷新后重试');
        A.assertCurrent(lease);
        const defs = [
            { name: 'planned_start', label: '新的计划开始', type: 'date', required: true, value: node.current_plan && node.current_plan.start || '' },
            { name: 'planned_end', label: '新的计划结束', type: 'date', required: true, value: node.current_plan && node.current_plan.end || '' },
            { name: 'reason', label: mode === 'draft' ? '本次计划说明（可选）' : '改期原因', type: 'textarea', max: 500, required: mode === 'reschedule', full: true },
        ];
        if (mode === 'reschedule') defs.push(
            { name: 'source_party_id', label: '改期提出方', required: true, options: [['', '请明确选择'], ['self', 'PM 本人提出'], ...detail.parties.map((p) => [p.id, p.name])] },
            { name: 'files', label: '改期证据 / 截图', type: 'file', multiple: true, full: true },
            { name: 'no_written_evidence', label: '确无书面证据', type: 'checkbox' },
            { name: 'no_evidence_reason', label: '无书面证据原因', type: 'textarea', max: 500, full: true, hint: '与证据附件二选一，原因至少10个字。' },
        );
        if (mode === 'reschedule' && tasks.length) defs.push({
            name:'related_task_ids',label:'关联任务（可选）',type:'checklist',full:true,
            options:tasks.map(t => [t.id,'#' + t.id + ' ' + t.title]),
        });
        const form = A.dialog((mode === 'draft' ? '草稿期计划 · ' : '改期 · ') + node.name, defs, async (v, cc) => {
            const body = { kind: 'plan', planned_start: v.planned_start, planned_end: v.planned_end, reason: v.reason || null };
            if (mode === 'reschedule') {
                if (v.related_task_ids?.length) body.related_task_ids = v.related_task_ids.map(Number);
                body.source_party_id = v.source_party_id === 'self' ? null : A.id(v.source_party_id);
                if (v.no_written_evidence && v.files.length) throw new Error('证据附件与无书面证据声明应二选一');
                body.attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
                Object.assign(body, A.evidencePayload(v));
            }
            await A.request('/nodes/' + node.id + '/schedule', { method: 'POST', body }, cc); await A.render();
        }, mode === 'draft' ? '保存草稿期计划' : '追加改期记录', lease);
        const choices = form.querySelector('input[name="related_task_ids[]"]')?.closest('fieldset');
        if (choices) {
            const wrap = A.disclosure('关联任务（可选）', []);
            choices.before(wrap);
            wrap.classList.add('sbui-full');
            choices.setAttribute('aria-label','关联任务');
            choices.querySelector('legend').hidden = true;
            wrap.lastElementChild.appendChild(choices);
        }
        form.prepend(A.hint(mode === 'draft' ? '保存此次计划。范围确认通过后将锁定为原定计划。' : '填写改期原因后追加计划记录。'));
        if (mode === 'reschedule') {
            const evidenceHint = A.el('p', 'sbui-hint');
            const end = form.querySelector('[name="planned_end"]');
            const showEvidenceNeed = () => {
                const required = node.batch_id === null && node.template_key === 'p_closing' && node.current_plan && end.value > node.current_plan.end;
                evidenceHint.textContent = required ? '推迟结项计划结束日期须附证据，或声明无书面证据并填写原因。' : '证据可选。';
            };
            end.addEventListener('input', showEvidenceNeed);
            showEvidenceNeed();
            form.prepend(evidenceHint);
        }
    }
    function correctActual(node, kind, c) {
        A.assertCurrent(c);
        A.dialog('更正实际' + (kind === 'actual_start' ? '开始' : '结束') + ' · ' + node.name, [
            { name: 'actual_date', label: '正确的实际日期', type: 'date', required: true, value: kind === 'actual_start' ? node.actual_start || '' : node.actual_end || '' },
            { name: 'reason', label: '更正原因', type: 'textarea', max: 500, required: true, full: true },
        ], async (v, cc) => { await A.request('/nodes/' + node.id + '/schedule', { method: 'POST', body: { kind: 'actual_correct', corrects: kind, actual_date: v.actual_date, reason: v.reason } }, cc); await A.render(); }, '追加实际日期更正');
    }
    function reasonNode(node, action, c) {
        A.assertCurrent(c);
        const title = action === 'reopen' ? '重开阶段' : '取消阶段';
        const form = A.dialog(title + ' · ' + node.name, [{ name: 'reason', label: '原因', type: 'textarea', max: 500, required: true, full: true }], async (v, cc) => { await A.request('/nodes/' + node.id + '/' + action, { method: 'POST', body: { reason: v.reason } }, cc); await A.render(); }, title);
        if (action === 'reopen') form.prepend(A.hint('本次只重开当前阶段，已有登记的过程与补充时段保留。'));
    }
    async function scheduleHistory(detail, node, c, tasks) {
        const lease = A.reserveDialog(c);
        const data = await A.request('/nodes/' + node.id + '/schedule', null, lease);
        A.assertCurrent(lease);
        const form = A.dialog('排期与实际记录 · ' + node.name, [], async () => {}, '查看完毕', lease);
        form.querySelector('button[type="submit"]').remove();
        const byId = new Map(tasks.map(t => [t.id,t]));
        for (const r of data.records) {
            const linked = (r.related_task_ids || []).map(id => {
                const task = byId.get(id);
                return task ? A.work.itemLink(detail.project.id, task) : A.text('任务 #' + id);
            });
            const noticePanel = r.notice_id ? await A.manualNotificationPanel('/notices/' + r.notice_id, lease) : null;
            A.assertCurrent(lease);
            form.appendChild(A.panel((recordKinds[r.kind] || r.kind) + ' · ' + r.created_at, [
                A.facts([['计划', r.planned_start ? r.planned_start + ' → ' + r.planned_end : '—'], ['实际日期', r.actual_date], ['操作人', r.created_by_name || '#' + r.created_by], ['原因', r.reason]]),
                linked.length ? A.facts([['关联任务',A.row(...linked)]]) : null,
                r.no_written_evidence ? A.hint('无书面证据：' + r.no_evidence_reason) : null,
                A.attachmentList(r.attachments, lease), noticePanel,
            ]));
        }
    }
    async function startNode(detail, node, c) {
        const start = async (body, cc) => {
            await A.request('/nodes/' + node.id + '/start', { method: 'POST', body }, cc);
            await A.render();
        };
        if (!node.allow_start_note) return start({}, c);
        const lease = A.reserveDialog(c);
        const form = A.dialog('开始阶段 · ' + node.name, [
            { name: 'start_note', label: '开工说明', type: 'textarea', full: true, max: 2000 },
            { name: 'files', label: '沟通记录', type: 'file', multiple: true, full: true },
        ], async (v, cc) => {
            const note = v.start_note.trim();
            if (!note && v.files.length) throw new Error('附沟通记录时请填写开工说明');
            const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
            await start({ start_note: note, attachment_ids }, cc);
        }, '确认开始', lease);
        form.prepend(A.hint('范围尚未确认。可补充开工说明及沟通记录。'));
    }
    function nodeOperations(detail, node, c, tasks) {
        const isInitiationGate = node.batch_id === null && node.template_key === 'p_initiation' && !node.current_plan && !node.baseline;
        const ops = A.el('div', 'sbui-stage-header-ops');
        if (node.actions.start === true) ops.appendChild(A.command('开始阶段', (cc) => startNode(detail, node, cc), '', c));
        if (node.actions.view_close_checklist === true) ops.appendChild(A.command('完成阶段', () => closeNode(detail, node, c), 'primary', c));
        if (node.actions.admin_complete === true) ops.appendChild(A.command('管理员直接完成', () => adminCompleteNode(detail, node, c), node.actions.close === true ? '' : 'primary', c));
        if (node.actions.reopen === true) ops.appendChild(A.button('重开阶段', () => reasonNode(node, 'reopen', c)));
        // F12（303 M3）：排期入口只看服务端 schedule_plan，不再因「立项闸门」前端额外隐藏。
        if (node.actions.schedule_plan === true) ops.appendChild(A.command(node.plan_write_mode === 'draft' ? '设置草稿计划' : '改期', () => planChange(detail, node, c, tasks), '', c));
        const secondary = A.el('div', 'sbui-project-menu');
        secondary.appendChild(A.command('查看排期记录', () => scheduleHistory(detail, node, c, tasks), '', c));
        if (node.actions.correct_actual_start === true) secondary.appendChild(A.button('更正实际开始', () => correctActual(node, 'actual_start', c)));
        if (node.actions.correct_actual_end === true) secondary.appendChild(A.button('更正实际结束', () => correctActual(node, 'actual_end', c)));
        if (node.actions.rename === true) secondary.appendChild(A.button('修改阶段名', () => { A.assertCurrent(c); A.dialog('修改阶段名', [{ name: 'name', label: '名称', value: node.name, max: 60, required: true }], async (v, cc) => { await A.request('/nodes/' + node.id, { method: 'PATCH', body: v }, cc); await A.render(); }, '确认修改'); }));
        if (node.actions.cancel === true) secondary.appendChild(A.button('取消阶段', () => reasonNode(node, 'cancel', c), 'danger'));
        if (secondary.childElementCount) {
            const more = A.append(A.el('details', 'sbui-project-more'), [A.el('summary', '', '更多'), secondary]);
            more.addEventListener('click', (event) => {
                if (event.target.closest('button, a')) more.open = false;
            });
            ops.appendChild(more);
        }
        return ops;
    }
    function batchOperations(detail, batch, nodes, c) {
        const ops = A.row();
        if (batch.actions.update === true) ops.appendChild(A.button('设置开发承接人', () => {
            A.assertCurrent(c);
            const devIds = detail.parties.filter((p) => p.side === 'dev').map((p) => p.id);
            const members = detail.members.filter((m) => m.status === 'joined' && devIds.includes(m.party_id));
            A.dialog('交付安排 · ' + batch.name, [{ name: 'name', label: '交付名称', max: 60, required: true, value: batch.name }, { name: 'dev_assignee_member_id', label: '开发承接人', value: batch.dev_assignee_member_id || '', options: [['', '暂不指定'], ...members.map((m) => [m.id, m.name])] }], async (v, cc) => { await A.request('/batches/' + batch.id, { method: 'PATCH', body: { name: v.name, dev_assignee_member_id: v.dev_assignee_member_id ? A.id(v.dev_assignee_member_id) : null } }, cc); await A.render(); });
        }));
        if (batch.actions.add_node === true) ops.appendChild(A.button('添加自定义节点', () => {
            A.assertCurrent(c);
            A.dialog('追加节点', [{ name: 'name', label: '名称', max: 60, required: true }, { name: 'g_stage', label: '对应环节（可选）', options: [['', '无'], ...['G0', 'CONTRACT', 'G1', 'G2', 'G3', 'G4', 'G5', 'G6'].map((g) => [g, g])] }], async (v, cc) => { await A.request('/batches/' + batch.id + '/nodes', { method: 'POST', body: { name: v.name, g_stage: v.g_stage || null } }, cc); await A.render(); });
        }));
        if (batch.actions.reorder === true) ops.appendChild(A.button('调整节点顺序', () => {
            A.assertCurrent(c);
            A.dialog('调整节点顺序', nodes.map((n, index) => ({ name: 'order_' + n.id, label: n.name, value: index + 1, required: true, options: nodes.map((_, rank) => [rank + 1, '第 ' + (rank + 1) + ' 位']) })), async (v, cc) => {
                const ranked = nodes.map((n) => ({ id: n.id, rank: Number(v['order_' + n.id]) }));
                if (new Set(ranked.map((r) => r.rank)).size !== nodes.length) throw new Error('每个节点的位置必须不同');
                const node_ids = ranked.sort((a, b) => a.rank - b.rank).map((r) => r.id);
                await A.request('/batches/' + batch.id + '/node-order', { method: 'POST', body: { node_ids } }, cc); await A.render();
            }, '保存顺序');
        }));
        return ops;
    }
    const expandedReports = new Set();
    function reportPanel(detail, node, registration, sourceEntries, c) {
        const report = node.report;
        if (!report) return null;
        const ops = A.row();
        const definitions = registration && registration.forms || [];
        for (const [kind, title] of [['report_cycle', '设定汇报节奏'], ['report_request', '登记临时汇报要求'], ['progress_report', '提交进度汇报']]) {
            const definition = definitions.find((f) => f.kind === kind);
            if (definition && definition.allowed === true) ops.appendChild(A.command(title, () => A.openEntryForm(detail, kind, { node_id: node.id }, c), '', c));
        }
        const asOf = A.state.plan.project.estimated_completion?.as_of;
        const due = (report.due_items || []).filter((item) => !item.submitted);
        const upcoming = asOf ? (due.find((item) => item.due_on >= asOf) || due.at(-1)) : due[0];
        const delivered = (report.due_items || []).filter((item) => item.submitted).length;
        const overdue = (report.due_items || []).filter((item) => item.overdue).length;
        const gap = upcoming && asOf ? Math.round((Date.parse(upcoming.due_on + 'T00:00:00Z') - Date.parse(asOf + 'T00:00:00Z')) / 86400000) : NaN;
        const gapText = gap < 0 ? ' · 逾期 ' + Math.abs(gap) + ' 天' : gap === 0 ? ' · 今天应交' : gap > 0 ? ' · 剩 ' + gap + ' 天' : '';
        const cycleLabels = { weekly: '每周', biweekly: '每两周', monthly: '每月' };
        const cycle = report.current_cycle
            ? A.hint('登记周期：' + (cycleLabels[report.current_cycle.form.cycle] || report.current_cycle.form.cycle))
            : report.default_cycle ? A.hint('默认周期：' + (report.default_cycle.cycle === 'weekly' ? '每周' : '每两周') + '，首次应交 ' + report.default_cycle.first_due_on) : null;
        const line = detail.project.status === 'paused' ? [A.text('项目已暂停')]
            : node.status === 'not_started' ? [A.text('未开始'), cycle || (report.warning ? null : A.hint('当前没有汇报节奏。'))]
            : [cycle || (report.warning ? null : A.hint('当前没有汇报节奏。')),
                upcoming ? A.el('span', gap < 0 ? 'sbui-report-late' : '', '本期应交 ' + upcoming.due_on + gapText) : null,
                A.text('已交 ' + delivered + ' 期'), A.el('span', overdue ? 'sbui-report-late' : '', '逾期 ' + overdue + ' 期')];
        if (report.warning) line.push(A.el('span', 'sbui-error', report.warning));
        const part = A.panel('进度汇报', [A.append(A.el('div', 'sbui-report-summary'), line)], ops);
        const introductions = [
            A.hint('应交事项由服务端按当前节奏、临时要求与节点开工事实生成，截止至 ' + (report.cutoff || '无法读取') + '。'),
            A.hint('改节奏会清掉旧节奏下未交的应交日，历史登记仍保留；影响里程碑的汇报不替代改期。'),
            report.current_cycle ? A.panel('当前汇报节奏 · 登记 #' + report.current_cycle.entry_id, [A.entryFormView(report.current_cycle), A.link('查看节奏登记', { project: detail.project.id, tab: 'entries', entry: report.current_cycle.entry_id })]) : null,
        ];
        const body = A.el('div', 'sbui-panel-body');
        // 55 号 LOW-1（用户 2026-11-17 定）：同一来源的勘误在本面板只整段显示一次（「当前汇报节奏」或该来源首次出现的行），其后的行只给标记。
        // 57 号 MEDIUM：节奏面板（/plan）与来源行（/entries）是两次读取，按每条勘误的 action_id 记已显示，来源里有未显示过的勘误就整段显示。
        const shownCorrectionIds = new Set();
        const correctionIds = (entry) => (entry.corrections || []).map((r) => Number(r.action_id)).filter(Number.isSafeInteger);
        if (report.current_cycle) correctionIds(report.current_cycle).forEach((x) => shownCorrectionIds.add(x));
        const sourceCorrections = (id) => {
            const entry = sourceEntries.get(id);
            if (!entry) return A.hint('该来源登记的勘误信息未能读取，请打开原登记核对。');
            const ids = correctionIds(entry);
            if (!ids.length && entry.has_correction !== true) return null;
            if (ids.length && ids.every((x) => shownCorrectionIds.has(x))) return A.hint('有勘误说明，见上方登记 #' + id + ' 处。');
            const fresh = (entry.corrections || []).filter((r) => !shownCorrectionIds.has(Number(r.action_id)));
            ids.forEach((x) => shownCorrectionIds.add(x));
            return A.entryCorrectionsView(ids.length ? Object.assign({}, entry, { corrections: fresh }) : entry);
        };
        const source = (item) => A.append(A.el('div'), (item.sources || []).map((s) => s.kind === 'default_cycle' ? A.hint('默认周期') : A.append(A.el('div', 'sbui-report-source'), [
            A.link((s.kind === 'cycle' ? '周期要求' : '临时要求') + ' #' + s.entry_id, { project: detail.project.id, tab: 'entries', entry: s.entry_id }), s.reason ? A.hint(s.reason) : null,
            sourceCorrections(Number(s.entry_id)),
        ])));
        body.appendChild(A.table(['应交日', '全部来源', '提交情况', '汇报登记'], (report.due_items || []).map((item) => [
            item.due_on, source(item), item.submitted ? '已交' : item.overdue ? '逾期未交' : '待交',
            A.row(...(item.report_entry_ids || []).map((id) => A.link('汇报 #' + id, { project: detail.project.id, tab: 'entries', entry: id }))),
        ])));
        if (!(report.due_items || []).length) body.appendChild(A.hint('当前没有应交事项；主动汇报仍按服务端登记条件处理。'));
        for (const [key, title] of [['unreadable_request_ids', '无法读取的临时汇报要求'], ['unreadable_report_ids', '无法读取的进度汇报'], ['unreadable_entry_ids', '无法读取的登记']]) {
            if ((report[key] || []).length) body.appendChild(A.panel(title, [A.hint(key === 'unreadable_request_ids' ? '无法确定应交日，本次不生成提醒；可查看原登记。' : key === 'unreadable_report_ids' ? '不可读汇报不计为已交，请核对原登记。' : '请核对登记原文；节奏未知时可新登一条节奏恢复。'), A.row(...report[key].map((id) => A.link('登记 #' + id, { project: detail.project.id, tab: 'entries', entry: id })))]));
        }
        body.appendChild(report.latest_report ? A.panel('最近一次汇报 · 登记 #' + report.latest_report.entry_id, [A.entryFormView(report.latest_report), A.link('查看汇报原文', { project: detail.project.id, tab: 'entries', entry: report.latest_report.entry_id })]) : A.hint('尚无进度汇报。'));
        definitions.filter((f) => ['progress_report', 'report_cycle', 'report_request'].includes(f.kind)).forEach((f) => body.appendChild(A.hint(f.label + '：' + f.conditions)));
        const deep = A.disclosure('汇报明细与历史', A.append(A.el('div'), [...introductions, body]));
        deep.classList.add('sbui-report-details');
        const reportKey = String(A.state.userId) + ':' + node.id;
        deep.open = expandedReports.has(reportKey);
        deep.addEventListener('toggle', () => {
            if (deep.open) expandedReports.add(reportKey);
            else expandedReports.delete(reportKey);
        });
        part.appendChild(deep);
        return part;
    }
    function devStartHint(node) {
        if (node.status !== 'not_started' || node.actions.start === true || node.dev_start_ready === 'not_dev_node') return null;
        if (node.dev_start_ready === 'ok') return null;
        return A.hint('开发节点开始条件无法读取，请刷新后重试');
    }
    function stageRecords(detail, node, entryData, data) {
        const pid = detail.project.id;
        const rows = entryData.entries.filter((entry) => entry.node_id === node.id && !entry.form_kind && !['feedback', 'issue'].includes(entry.type)).map((entry) => [
            A.link(entry.title, { project: pid, tab: 'entries', entry: entry.id }), '记录', entry.created_at,
        ]);
        const registered = new Set(data.cards.filter((card) => card.node_id === node.id).map((card) => card.material_id));
        for (const material of data.materials.filter((item) => item.node_id === node.id && !registered.has(item.id))) {
            const version = material.versions.at(-1);
            if (version) rows.push([A.link(material.name, { project: pid, tab: 'materials', material_version: version.id }), '材料', version.created_at]);
        }
        const entry = A.link('查看本阶段全部记录', { project: pid, tab: 'entries', entry_node: node.id });
        return A.panel('本阶段记录', [A.table(['记录', '来源', '时间'], rows)], entry);
    }
    async function readTaskSummary(pid, c) {
        try { return await A.request('/projects/' + pid + '/task-summary', null, c); }
        catch (err) {
            A.assertCurrent(c);
            if (err.status === 403 || err.status === 404) return null;
            throw err;
        }
    }
    async function beforeBaselineHint(pid, c) {
        try {
            const data = await readTaskSummary(pid, c);
            const count = data?.counts?.before_baseline || 0;
            return count ? A.hint('范围确认前记录了 ' + count + ' 项范围变化，请核对需求文档和计划是否已体现。') : null;
        } catch (err) {
            A.assertCurrent(c);
            return A.hint('范围确认前的记录数量暂时无法读取，请核对需求文档和计划。');
        }
    }
    async function taskSummaryPanel(detail, nodes, tasks, c) {
        let data;
        try { data = await readTaskSummary(detail.project.id,c); }
        catch (err) {
            A.assertCurrent(c);
            return A.panel('任务汇总',[A.hint('汇总暂时无法读取，请刷新后重试。')]);
        }
        if (!data?.counts) return null;
        const n = data.counts;
        const facts = [['范围增加',n.increase + ' 项'], ['范围缩减',n.decrease + ' 项']];
        if (!data.counts_only) {
            const days = data.delays_by_node.reduce((sum,stage) => sum + stage.days,0);
            facts.push(['已确认顺延',days + ' 天']);
        }
        if (n.missing_work_hours) facts.push(['新增范围待报工时',n.missing_work_hours + ' 项']);
        const panel = A.panel('任务汇总',[A.facts(facts)]);
        panel.setAttribute('aria-label','任务汇总');
        const body = panel.querySelector('.sbui-panel-body');
        const extra = [
            ['待 PM 处理与复核',n.pm_pending_and_review + ' 项'], ['待确认',n.pending_confirmation + ' 项'],
            ['已确认顺延、尚未改期',n.confirmed_delay_not_rescheduled + ' 项'], ['范围确认前记录',n.before_baseline + ' 项'],
        ];
        if (data.counts_only) {
            body.appendChild(A.disclosure('查看汇总明细',A.facts(extra)));
            return panel;
        }
        const pid = detail.project.id;
        const byNode = new Map(nodes.map(node => [String(node.id),node.name]));
        const kindNames = { bug:'缺陷',feature:'新功能',improvement:'优化',config:'配置变更',unclassified:'未定类型' };
        extra.push(['增加范围工时',data.added_hours + ' 小时'],
            ['增加范围且不影响日期',n.increase_without_delay + ' 项 · ' + data.increase_without_delay_hours + ' 小时']);
        const stack = A.append(A.el('div','sbui-stack'),[A.facts(extra)]);
        if (data.delays_by_node.length) stack.appendChild(A.table(['受影响阶段','已确认顺延'],
            data.delays_by_node.map(item => [byNode.get(String(item.node_id)) || '阶段 #' + item.node_id, item.days + ' 天'])));
        if (data.scope.length) stack.appendChild(A.table(['任务','范围影响','工时'],data.scope.map(item => [
            A.work.itemLink(pid,item),item.scope_impact === 'increase' ? '增加' : '缩减',item.work_hours == null ? '—' : item.work_hours + ' 小时',
        ])));
        if (n.missing_work_hours) {
            const missing = tasks.filter(t => t.scope_impact === 'increase' && ['todo','rework'].includes(t.handle_status) && t.work_hours === null);
            stack.appendChild(A.facts([['待补工时任务',A.row(...missing.map(t => A.work.itemLink(pid,t)))]]));
        }
        if (data.before_baseline.length) stack.appendChild(A.table(['范围确认前记录','影响'],data.before_baseline.map(item => [
            A.work.itemLink(pid,item),item.scope_impact === 'decrease' ? '范围缩减' : '范围增加' + (item.delay_days ? ' · '+byNode.get(String(item.delay_node_id))+' 顺延 '+item.delay_days+' 天' : ''),
        ])));
        const byKind = Object.entries(data.by_kind || {}), byStage = Object.entries(data.by_node || {});
        if (byKind.length) stack.appendChild(A.table(['任务类型','数量'],byKind.map(([kind,count]) => [kindNames[kind] || kind,count + ' 项'])));
        if (byStage.length) stack.appendChild(A.table(['任务所属阶段','数量'],byStage.map(([id,count]) => [byNode.get(id) || '阶段 #' + id,count + ' 项'])));
        body.appendChild(A.disclosure('查看汇总明细',stack));
        return panel;
    }
    async function planTab(detail, params, c) {
        if (params.get('task_list')==='1' && !params.has('node')) {
            const summary=await taskSummaryPanel(detail,A.state.plan.nodes,A.state.workData.tasks,c);
            A.assertCurrent(c);
            const header=A.append(A.el('header','sbui-stage-header-top'),[
                A.el('h2','','全项目任务'),A.link('排期',{project:detail.project.id,tab:'plan'}),
            ]);
            return A.append(A.el('div','sbui-stack'),[
                header,A.work.taskPanel(detail,null,A.state.workData,c,params),
                summary ? A.disclosure('范围与工期汇总',summary) : null,
            ]);
        }
        const plan = A.state.plan;
        // 未附筛选的 entries 接口返回本项目全部登记及勘误；与角色元数据共用本次读取。
        const workData = A.state.workData;
        const testEnvData = A.state.testEnv?.data;
        const materials = A.state.materials;
        const [entryData,packages] = await Promise.all([
            A.request('/projects/'+detail.project.id+'/entries',null,c),
            A.request('/projects/'+detail.project.id+'/packages',null,c),
        ]);
        A.assertCurrent(c);
        const registration = entryData.registration;
        const sourceEntries = new Map(entryData.entries.map((entry) => [Number(entry.id), entry]));
        const showInitiation = params.get('stage') === 'initiation' && !params.has('node');
        const initiation = plan.nodes.find((n) => n.template_key === 'p_initiation' && n.batch_id === null);
        const selected = params.has('node') ? A.id(params.get('node')) : showInitiation ? initiation?.id : null;
        if (selected && !plan.nodes.some((n) => n.id === selected)) throw new Error('该节点不属于当前项目');
        const draft = initiation && (!selected || selected === initiation.id)
            ? packages.packages.find((p) => p.type === 'initiation')?.versions.find((v) => v.status === 'draft') : null;
        const initiationDraft = draft ? await A.request('/package-versions/' + draft.id, null, c) : null;
        const host = A.el('div');
        if (!selected) {
            const summary = await taskSummaryPanel(detail,plan.nodes,workData.tasks,c);
            A.assertCurrent(c);
            if (summary) host.appendChild(summary);
            host.appendChild(A.panel('全部阶段', [A.hint('可在阶段中查计划或更正实际日期。')]));
            if (testEnvData?.test_env) host.appendChild(testEnvBar(detail, testEnvData, c));
        }
        if (showInitiation && !initiation) host.appendChild(A.hint('未找到立项节点，请刷新后核对项目结构。'));
        const groups = [{ id: null, name: '项目层', actions: {} }, ...plan.batches];
        const metaItem = (label, value, valCls) => A.append(A.el('span', 'sbui-stage-meta-item'), [
            A.el('span', 'sbui-stage-meta-label', label),
            A.el('span', 'sbui-stage-meta-val' + (valCls ? ' ' + valCls : ''), value),
        ]);
        groups.forEach((group) => {
            const allNodes = plan.nodes.filter((n) => n.batch_id === group.id);
            const nodes = selected ? allNodes.filter((n) => n.id === selected) : allNodes;
            if (selected && !nodes.length) return;
            if (!selected) host.appendChild(A.panel(group.id === null ? '项目层阶段' : group.name + ' · 交付阶段', group.id === null ? null : [batchOperations(detail, group, allNodes, c)]));
            const planCard = (materials.cards || []).find((card) => card.key === 'project-plan');
            const baselineNodeIds = new Set((planCard?.required_plan_nodes || []).map((rn) => rn.node_id));
            for (const n of nodes) {
                const isInitiationGate = n.batch_id === null && n.template_key === 'p_initiation' && !n.current_plan && !n.baseline;
                const showBaseline = baselineNodeIds.has(n.id) || n.baseline != null || n.has_baseline === true;
                const stageReqCards = (materials.cards || []).filter((card) => card.node_id === n.id && card.required);
                const stageDoneCards = stageReqCards.filter((card) => card.complete).length;
                const metaItems = [];
                if (isInitiationGate) {
                    metaItems.push(metaItem('立项日期', detail.project.initiated_on || '—'));
                    if (detail.project.oa_number) metaItems.push(metaItem('OA 单号', detail.project.oa_number));
                    metaItems.push(metaItem('授权完成', n.actual_end || (n.status === 'closed' ? '已完成' : '待完成')));
                } else {
                    if (n.current_plan) {
                        metaItems.push(metaItem('当前计划', span(n.current_plan)));
                    } else if (!showBaseline) {
                        metaItems.push(metaItem('计划', '暂未排期', 'is-muted'));
                    }
                    if (showBaseline) {
                        if (n.baseline) {
                            const diffText = n.diff_days == null ? '' : n.diff_days > 0 ? '（推迟 ' + n.diff_days + ' 天）' : n.diff_days < 0 ? '（提前 ' + Math.abs(n.diff_days) + ' 天）' : '（按原计划）';
                            metaItems.push(metaItem('原定计划', span(n.baseline) + diffText, n.diff_days > 0 ? 'is-warn' : ''));
                        } else if (!n.current_plan) {
                            metaItems.push(metaItem('计划', '暂未排期（确认后锁定）', 'is-muted'));
                        } else {
                            metaItems.push(metaItem('原定计划', '待确认锁定', 'is-muted'));
                        }
                    }
                    if (n.actual_start && n.actual_end) {
                        metaItems.push(metaItem('实际', n.actual_start + ' → ' + n.actual_end));
                    } else if (n.actual_start) {
                        metaItems.push(metaItem('实际开始', n.actual_start));
                    } else if (n.actual_end) {
                        metaItems.push(metaItem('实际结束', n.actual_end));
                    }
                }
                if (stageReqCards.length) {
                    metaItems.push(metaItem('必做事项', stageDoneCards + ' / ' + stageReqCards.length));
                }
                if (selected) {
                    const allLink = A.el('a', 'sbui-stage-all-link', '查看全部阶段 →');
                    allLink.href = '#' + new URLSearchParams({ project: detail.project.id, tab: 'plan' }).toString();
                    metaItems.push(allLink);
                }
                const legacyMissing = n.status === 'closed'
                    ? (n.incomplete_required_cards?.length
                        ? n.incomplete_required_cards
                        : materials.cards.filter((card) => card.node_id === n.id && card.required && !card.complete))
                    : [];
                const legacyWarn = legacyMissing.length ? A.append(A.el('div', 'sbui-blocker-box'), [
                    A.el('div', '', '检测到本阶段当前标记为已完成，但以下必做事项尚未完成：' + legacyMissing.map((item) => item.name).join('、') + '。请先重开阶段并补齐后再完成。'),
                    n.actions.reopen === true ? A.row(A.button('立即重开阶段', () => reasonNode(n, 'reopen', c))) : null,
                ]) : null;
                const stageTop = A.append(A.el('header', 'sbui-stage-header-top'), [
                    A.append(A.el('div', 'sbui-stage-header-title'), [
                        A.el('h2', '', n.name + ' · ' + (stageStates[n.status] || n.status)),
                        n.overdue_days > 0 ? A.badge('已逾期 ' + n.overdue_days + ' 天', 'red') : null,
                    ]),
                    nodeOperations(detail, n, c, workData.tasks),
                ]);
                const stageMeta = metaItems.length ? A.append(A.el('div', 'sbui-stage-meta-strip'), metaItems) : null;
                const stage = A.append(A.el('section', 'sbui-stage-header is-' + (n.status || 'not_started')), [
                    stageTop,
                    stageMeta,
                    !selected && n.close_blockers.length ? A.append(A.el('div', 'sbui-blocker-box'), [blockers(n.close_blockers, detail.project.id)]) : null,
                    legacyWarn,
                    devStartHint(n),
                ]);
                const cards = A.stageCardView(detail, n, materials, packages, initiationDraft, c);
                // 用户 12-14：「自建必做材料」按钮放在必做事项标题行右侧（收起时也看得到，399 L-2），不再与必做卡片平行摆放。
                const createCard = A.createCardButton(n, materials, c);
                const must = cards.length ? A.append(A.el('div','sbui-stage-cards'),cards) : A.hint('本阶段暂无必做事项。');
                const hasTasks = workData.tasks.some(t=>t.node_id===n.id);
                const mustFold = A.disclosure('必做事项 · '+stageDoneCards+' / '+stageReqCards.length,must);
                mustFold.classList.add('sbui-must-fold');
                if (createCard) {
                    // 按钮在 summary 里：拦住默认动作，点按钮只开新建对话框，不展开 / 收起必做事项。
                    createCard.classList.add('sbui-must-add');
                    createCard.addEventListener('click', (event) => event.preventDefault());
                    mustFold.querySelector(':scope > summary').appendChild(createCard);
                }
                mustFold.open = !hasTasks || params.has('card');
                A.append(host,[stage,
                    cards.length || createCard ? mustFold : null,
                    selected ? A.work.taskPanel(detail,n,workData,c,params) : null,
                    selected && isTestEnvStage(n) ? testEnvBar(detail,testEnvData,c) : null,
                    reportPanel(detail,n,registration,sourceEntries,c),
                    selected ? stageRecords(detail,n,entryData,materials) : null]);

            }
        });
        return host;
    }
    // FB-2i P3（322 M3）：页面所见的最近上线 / 撤销事件编号——只认显式 null（页面所见没有事件 = 首次上线）与正整数；字段缺失（undefined）、事件对象缺 id、id 不是正整数都是页面数据不完整，
    //   在打开表单、暂存凭据之前抛出（不再让缺失值序列化时丢键、落入服务端「不核对」的兼容分支）。上线与撤销共用本函数。
    function seenGoliveEventId(batch) {
        const event = batch ? batch.last_golive_event : undefined;
        if (event === null) return null;
        if (event && typeof event === 'object' && Number.isSafeInteger(event.id) && event.id > 0) return event.id;
        throw new Error(A.PAGE_INCOMPLETE);
    }
    async function handoverTab(detail, params, c) {
        const host = A.el('div');
        host.appendChild(A.panel('上线与交接'));
        for (const batch of A.state.plan.batches) {
            const data = await A.request('/batches/' + batch.id + '/handover', null, c);
            const part = A.panel(batch.name, [blockers(data.blockers, detail.project.id)]);
            if (data.actions.golive === true) part.appendChild(A.append(A.el('div', 'sbui-panel-body'), [A.button('确认试运行结束并正式上线', () => {
                A.assertCurrent(c);
                // FB-2h H7（318 M5）：正式上线绑定页面所见的最近一次上线 / 撤销事件（打开本页时读到的 batch.last_golive_event.id；首次上线没有事件，显式带 null）；409 收场照撤销（G11）
                const seenGoliveId = seenGoliveEventId(data.batch);
                A.dialog('确认正式上线 · ' + batch.name, [
                    { name: 'checked', label: '已核对上线前置，确认试运行结束', type: 'checkbox', required: true, full: true },
                    ...completionFields(data.completion_candidates),
                    { name: 'files', label: '上线凭据（可选，至多10个）', type: 'file', multiple: true, full: true },
                ], async (v, cc) => {
                    if (!v.checked) throw new Error('请核对后勾选');
                    const completeIds = (v.complete_node_ids || []).map(A.id);
                    const stageEvents = stageEventsBody(data.completion_candidates, completeIds); // FB-2z-s4a（349 H1）：先于暂存附件核对，取不到就停下
                    const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
                    // FB-2g G11（314 M5 上线部分）：409 = 页面所见的上线状态已变——关表单、整页重绘并提示服务端原因，不留着旧表单反复暂存附件
                    try { await A.request('/batches/' + batch.id + '/golive', { method: 'POST', body: { attachment_ids, complete_node_ids: completeIds, expected_golive_event_id: seenGoliveId, ...stageEvents } }, cc); } catch (err) {
                        if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                        throw err;
                    }
                    await A.render();
                }, '记录正式上线');
            }, 'primary')]));
            if (data.actions.revoke_golive === true) part.appendChild(A.append(A.el('div', 'sbui-panel-body'), [A.button('撤销正式上线', () => {
                A.assertCurrent(c);
                // FB-2g G11（314 H6）：撤销绑定页面所见的上线事件（打开本页时读到的 batch.last_golive_event.id）；409 → 关表单、整页重绘并提示服务端原因
                //   FB-2i P3：与上线共用 seenGoliveEventId 校验；已上线的批次一定有最近事件（null 也算页面数据不完整）
                const seenEventId = seenGoliveEventId(data.batch);
                // FB-2h H1（318 M1）：已上线的批次一定有最近事件；读不到编号 = 页面数据不完整，不发请求（不打开表单、不暂存凭据），不再省略字段照发
                if (seenEventId === null) throw new Error(A.PAGE_INCOMPLETE);
                A.dialog('撤销正式上线 · ' + batch.name, [{ name: 'reason', label: '撤销原因', type: 'textarea', required: true, max: 500, full: true }, { name: 'files', label: '撤销上线凭据（可选，至多10个）', type: 'file', multiple: true, full: true }], async (v, cc) => {
                    const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
                    const body = { reason: v.reason, attachment_ids, expected_golive_event_id: seenEventId };
                    try { await A.request('/batches/' + batch.id + '/revoke-golive', { method: 'POST', body }, cc); } catch (err) {
                        if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                        throw err;
                    }
                    await A.render();
                }, '记录撤销上线');
            }, 'danger')]));
            const event = data.batch.last_golive_event;
            part.appendChild(A.panel('最近一次上线事件与凭据', event ? [A.facts([['事件', event.kind === 'revoke' ? '撤销上线' : '正式上线'], ['发生时间', event.at], ['原因', event.reason]]), A.attachmentList(event.attachments || [], c)] : [A.hint('尚无上线事件。')]));
            host.appendChild(part);
        }
        return host;
    }
    // F23：任务页复用阶段页的脱敏状态标签（含「待脱敏」）。
    A.testEnvStatuses = testEnvStatuses;
    A.testEnvBadge = (env) => {
        const st = testEnvStatuses[env && env.data_status] || testEnvStatuses.pending_desensitize;
        return A.badge(st.label, st.tone);
    };
    A.beforeBaselineHint = beforeBaselineHint;
    A.testEnvBar = testEnvBar;
    A.registerTab('plan', '排期与节点', planTab);
    A.registerTab('handover', '上线与交接', handoverTab);
}());

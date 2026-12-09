(function () {
    'use strict';
    const A = window.SysBuildUI;
    const categories = { requirement: '需求调整', problem: '问题', improvement: '优化建议', cut: '砍需求' };
    const opinionStates = { triage: '待 PM 初判', assessment: '待开发给意见与工时', disposition: '待 PM 定去向', cut_approval: '待需求方负责人同意' };
    const outcomes = { now: '本期做', next: '留到下一期', no: '不做', cut_agreed: '同意本期移出范围', scope_kept: '维持原范围' };
    const taskStates = { pending: '待办', done: '已完成', cancelled: '已取消' };
    const evidence = { name: 'files', label: '附件', type: 'file', multiple: true, full: true };
    const hours = { name: 'estimated_hours', label: '工时（小时）', type: 'number', min: 0, required: true };
    const opinionPath = (id) => '/opinions/' + id;
    const actionPath = (id) => opinionPath(id) + '/actions';
    const href = (project, opinion) => ({ project, tab: 'opinions', opinion });
    const taskHref = (project, node, workTask) => ({ project, tab: 'plan', node, work_task: workTask });
    const textField = (name, label, max, required = false) => ({ name, label, max, required, type: 'textarea', full: true });
    const prose = (text) => A.el('div', 'sbui-pre', text || '—');
    const opinionState = (opinion) => (opinion.voided ? '已作废' : opinionStates[opinion.status] || outcomes[opinion.outcome]);
    const opinionTone = (o) => (o.voided ? 'neutral' : o.status === 'concluded' ? 'green' : o.status === 'cut_approval' ? 'red' : 'amber');
    const shortTime = (ts) => (typeof ts === 'string' && ts.length >= 16 ? ts.slice(5, 16) : (ts || ''));
    const fullTime = (ts) => (typeof ts === 'string' && ts.length >= 16 ? ts.slice(0, 16) : (ts || ''));
    function isDesignOrDevStage(node) {
        if (!node) return false;
        if (['b_design', 'b_dev', 'b_config'].includes(node.template_key)) return true;
        return typeof node.g_stage === 'string' && /(?:^|\+)(?:G2|G3)(?:\+|$)/.test(node.g_stage);
    }
    function notifySummaryText(summary, closed) {
        const s = summary || { status: 'none', sent_count: 0 };
        if (s.status === 'sent') {
            const countPart = s.sent_count > 1 ? ' · 共 ' + s.sent_count + ' 次' : '';
            return '已通知（' + fullTime(s.last_sent_at) + countPart + '）';
        }
        if (s.status === 'failed') return '发送失败：' + (s.last_error || '请检查手机号或钉钉配置');
        if (s.status === 'skipped') return '无需发送：' + String(s.last_error || '').replace(/^无需发送：/, '');
        if (s.status === 'pending') return '等待发送';
        if (closed && s.sent_count > 0) return '曾通知（' + fullTime(s.last_sent_at) + (s.sent_count > 1 ? ' · 共 ' + s.sent_count + ' 次' : '') + '）';
        return closed ? '未发钉钉通知' : '尚未发送钉钉通知';
    }
    async function triggerManualNotify({ path, recipientLabel, summary, confirmTitle, confirmDesc, c, needConfirm, reviewNotify, expectedSubmissionEventId }) {
        const run = async (forceResend, cc) => {
            const body = forceResend ? { force_resend: true } : {};
            // FB-2e F18（309 M7）：复核提醒带页面所见的那次提交（review.latest_submission.event_id）；任务上没有提交记录就省略，不发 null / undefined
            if (reviewNotify === true && expectedSubmissionEventId) body.expected_submission_event_id = expectedSubmissionEventId;
            let res;
            try {
                res = await A.request(path, { method: 'POST', body }, cc);
            } catch (err) {
                // 复核提醒 409 带稳定的 block_code（NO_QUALIFIED_RECIPIENT / ALL_IN_FLIGHT / CONFIRM_RESEND）：说明页面上的按钮状态已过期，重读后按新标志重画，并把原因告诉用户。
                // FB-2e F18：复核提醒的 409 不论带不带 block_code（含「这条任务的提交已更新」这类版本冲突）都一样处理：重绘并提示服务端原因。
                if (err && A.valid(cc) && ((err.body && err.body.block_code) || (reviewNotify === true && err.status === 409))) {
                    await A.renderThenNotice(cc, A.errorText(err), true);
                    return;
                }
                throw err;
            }
            const firstDelivery = res.delivery || (Array.isArray(res.deliveries) ? res.deliveries[0] : null);
            const firstIntent = res.intent || (Array.isArray(res.intents) ? res.intents[0] : null);
            if (res.ok) {
                await A.renderThenNotice(cc, '已向 ' + recipientLabel + ' 发送钉钉通知。');
            } else if (firstDelivery && firstDelivery.outcome === 'skipped') {
                await A.renderThenNotice(cc, '本次未发送：' + (firstDelivery.reason || '收件人或状态已变化'), true);
            } else {
                const reason = (firstIntent && firstIntent.last_error) || (firstDelivery && firstDelivery.error) || '请检查收件人手机号或钉钉配置';
                await A.renderThenNotice(cc, '钉钉通知发送失败：' + reason, true);
            }
        };
        // needConfirm 显式给出时以它为准（复核提醒按服务端 notify_review_block 判断是否需要「确认重发」）；缺省沿用「已发送过则确认」。
        if (needConfirm === true || (needConfirm === undefined && summary && summary.status === 'sent')) {
            const form = A.dialog(confirmTitle, [], async (_v, cc) => {
                await run(true, cc);
            }, '确认再次发送', A.reserveDialog(c));
            form.prepend(A.hint(confirmDesc));
            return;
        }
        await run(false, c);
    }
    function notifyButtonLabel(summary, suffix = '') {
        const s = summary || { status: 'none' };
        if (s.status === 'sent') return '再次提醒' + suffix;
        if (s.status === 'failed') return '重试通知' + suffix;
        return '发钉钉通知' + suffix;
    }

    function waitingFor(opinion) {
        const waiting = opinion.waiting_for;
        if (!waiting) return '—';
        if (waiting.role === 'demand') {
            return A.append(A.el('ul', 'sbui-opinion-waiters'), waiting.parties.map((p) => A.el('li', '', p.party_name + ' · ' + (A.cleanPersonName(p.name) || '待指定'))));
        }
        const base = (waiting.role === 'pm' ? 'PM' : '开发负责人') + ' · ' + (A.cleanPersonName(waiting.name) || '待指定');
        if (opinion.status === 'triage' && opinion.triage_notify_summary) {
            const ns = opinion.triage_notify_summary;
            if (ns.status === 'sent') return A.append(A.el('span', 'sbui-notify-inline'), [A.text(base), A.el('span', 'sbui-notify-ok', '已钉钉提醒')]);
            if (ns.status === 'failed') return A.append(A.el('span', 'sbui-notify-inline'), [A.text(base), A.el('span', 'sbui-notify-err', '通知失败')]);
        }
        return base;
    }
    function proposedAt(opinion, nodes) {
        const name = nodes.find((node) => node.id === opinion.node_id)?.name;
        return name ? name + ' #' + opinion.node_id : '—';
    }

    function enableDecimal(form) {
        const input = form.querySelector('[name="estimated_hours"]');
        if (input) input.step = 'any';
        return form;
    }
    async function propose(detail, c) {
        const pid = detail.project.id;
        const lease = A.reserveDialog(c);
        const data = await A.request('/projects/' + pid + '/opinions', null, lease);
        A.assertCurrent(lease);
        if (data.actions.create !== true) throw new Error('当前账号不能提出意见');
        const self = data.actions.self_assess === true;
        enableDecimal(A.dialog('提意见或需求', [
            { name: 'title', label: '标题', max: 100, required: true, full: true },
            textField('body', '内容', 4000, true),
            ...(self ? [hours] : []), evidence,
        ], async (v, cc) => {
            const body = { title: v.title, body: v.body, attachment_ids: await A.stageFiles(pid, v.files, cc) };
            if (self) body.estimated_hours = Number(v.estimated_hours);
            const result = await A.request('/projects/' + pid + '/opinions', { method: 'POST', body }, cc);
            A.navigate(href(pid, result.opinion.id));
            if (result.opinion?.actions?.notify_triage === true) {
                A.notice('已提交意见，可在详情页点击「发钉钉通知 PM」手动提醒初判。');
            }
        }, '提交意见', lease));
    }
    function proposalButton(detail, c) {
        return detail.actions.create_opinion === true
            ? A.command('提意见或需求', (cc) => propose(detail, cc), 'primary', c)
            : null;
    }
    function triage(opinion, c) {
        const choices = Object.entries(categories).filter(([key]) => key !== 'cut' || opinion.author_side === 'dev');
        const form = A.dialog('PM 初判', [
            { name: 'category', label: '分类', required: true, options: choices,
                hint: opinion.author_side === 'dev' ? '已经确认的范围可归为砍需求。范围尚未确认时按需求调整处理。' : null },
            { name: 'decision', label: '初判结果', options: [['continue', '继续办理'], ['no', '不做，答复提出人']], required: true },
            textField('text', '初判意见', 4000, true),
            { name: 'needs_assessment', label: '需要开发评估', options: [['yes', '需要'], ['no', '不需要']] },
            textField('skip_reason', '跳过开发评估的原因', 500),
        ], async (v, cc) => {
            const body = { action: 'triage', category: v.category, text: v.text, decision: v.decision };
            if (v.category !== 'cut' && v.decision === 'continue' && v.needs_assessment === 'no') {
                body.needs_assessment = false;
                body.skip_reason = v.skip_reason;
            }
            // FB-2e r1：409 分两种——带 field=category 的（范围未确认 / 不是开发方意见却选了砍需求）改一下分类就能再提交，留在表单里显示，不丢已填的初判意见；其余是意见状态已变，关表单重绘
            try { await A.request(actionPath(opinion.id), { method: 'POST', body }, cc); } catch (err) {
                if (err && err.status === 409 && !(err.body && err.body.field === 'category') && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '保存初判', A.reserveDialog(c));
        const field = (name) => form.querySelector('[name="' + name + '"]');
        function refreshOptions() {
            const show = field('category').value !== 'cut' && field('decision').value === 'continue';
            field('needs_assessment').closest('label').hidden = !show;
            field('skip_reason').closest('label').hidden = !show || field('needs_assessment').value !== 'no';
        }
        form.addEventListener('change', refreshOptions);
        refreshOptions();
    }
    // 开发意见的三种登记方式：开发负责人本人、PM 代录（须附截图）、平台管理员代办（不要求截图，记录上标管理员代办）。
    function assessLabel(opinion) {
        const mode = opinion.actions.assess_mode;
        return mode === 'proxy' ? '代录开发意见与工时' : mode === 'admin' ? '管理员代办开发意见与工时' : '填写开发意见与工时';
    }
    function assess(detail, opinion, c) {
        const proxy = opinion.actions.assess_mode === 'proxy';
        enableDecimal(A.dialog(assessLabel(opinion), [
            textField('text', '开发意见', 4000, true), hours,
            { ...evidence, label: proxy ? '开发方意见截图' : '附件', required: proxy },
        ], async (v, cc) => {
            const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
            // FB-2e r1（同 F8b，按模式补齐意见类五个入口：初判、开发意见、定去向、负责人表态、撤回同意请求）：409 = 页面所见的意见状态 / 办理方式已变——关表单、重绘并提示服务端原因，不留着旧表单可再提交
            try { await A.request(actionPath(opinion.id), { method: 'POST', body: { action: 'assess', text: v.text, estimated_hours: Number(v.estimated_hours), attachment_ids, expected_mode: opinion.actions.assess_mode } }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '提交开发意见', A.reserveDialog(c)));
    }
    function dispose(opinion, c) {
        A.dialog('PM 定去向', [
            { name: 'outcome', label: '去向', required: true, options: Object.entries(outcomes).slice(0, 3) },
            textField('text', '结论', 4000, true),
        ], async (v, cc) => {
            try { await A.request(actionPath(opinion.id), { method: 'POST', body: { action: 'dispose', ...v } }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '保存去向', A.reserveDialog(c));
    }
    function decideCut(opinion, row, c) {
        const proxy = row.decide_mode === 'admin';
        // 代办：表单写明代的是哪位负责人，并把他的授权编号带回，提交时服务端核对负责人没有换人。
        const form = A.dialog(proxy ? '管理员代办需求方负责人表态' : '需求方负责人本人表态', [
            { name: 'decision', label: row.party_name, required: true, options: [['', '请选择'], ['agree', '同意本期移出范围'], ['object', '不同意，维持原范围']] },
            textField('text', '说明', 500),
        ], async (v, cc) => {
            const body = { action: 'cut_decide', party_id: row.party_id, ...v };
            if (proxy) body.expected_delegation_id = row.proxy_for.delegation_id;
            try { await A.request(actionPath(opinion.id), { method: 'POST', body }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, proxy ? '提交代办表态' : '提交本人表态', A.reserveDialog(c));
        if (proxy) form.prepend(A.hint('代 ' + (row.proxy_for.name || '该部门现任负责人') + ' 表态。记录的操作人是你，并标为「管理员代办」。'));
    }
    function withdrawCut(opinion, c) {
        A.dialog('撤回同意请求，维持原范围', [textField('text', '撤回原因', 500, true)], async (v, cc) => {
            try { await A.request(actionPath(opinion.id), { method: 'POST', body: { action: 'cut_withdraw', text: v.text } }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, '确认撤回', A.reserveDialog(c));
    }
    function opinionFlowStepper(o) {
        const isCut = o.category === 'cut';
        const steps = isCut
            ? ['提出', 'PM 初判', '开发说明', '需求方表态', '结论']
            : ['提出', 'PM 初判', '开发评估', 'PM 定去向', '结论'];
        const stepIdx = o.status === 'concluded' ? 4
            : o.status === 'cut_approval' ? 3
            : o.status === 'disposition' ? 3
            : o.status === 'assessment' ? 2
            : 1;
        const bar = A.el('div', 'sbui-flow-steps');
        bar.setAttribute('aria-label', '意见流转进度');
        steps.forEach((lbl, idx) => {
            const done = idx < stepIdx || (o.status === 'concluded' && idx === 4);
            const current = !done && idx === stepIdx;
            const step = A.el('div', 'sbui-flow-step' + (done ? ' done' : current ? ' current' : ''));
            A.append(step, [
                A.el('span', 'sbui-flow-dot', done ? '✓' : String(idx + 1)),
                A.el('span', 'sbui-flow-label', lbl),
            ]);
            bar.appendChild(step);
        });
        return bar;
    }

    // 平台管理员整理记录（12-08）：移除 / 作废 / 编辑。按钮只看服务端 actions；请求都带页面所见的原值，服务端不一致就 409，关表单重绘并提示原因。
    const reasonField = (label) => textField('reason', label, 500, true);
    async function adminSubmit(path, body, cc, done) {
        try { await A.request(path, { method: 'POST', body }, cc); } catch (err) {
            if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
            throw err;
        }
        await done(cc);
    }
    function adminRemove(kind, obj, label, back, c) {
        const form = A.dialog('移除' + label, [reasonField('移除原因')], (v, cc) => adminSubmit('/' + kind + '/' + obj.id + '/remove', { reason: v.reason, expected_title: obj.title ?? null }, cc, async (lease) => {
            A.navigate(back);
            await A.renderThenNotice(lease, '已移除' + label + '「' + (obj.title || '#' + obj.id) + '」，全部记录里留有移除记录。');
        }), '确认移除', A.reserveDialog(c));
        form.prepend(A.hint('移除后这条' + label + '在列表、详情、待办里都不再出现，相关的待发通知不再发送；项目「全部记录」保留一条移除记录（标题、原编号、原因）。'));
    }
    function adminVoidOpinion(o, c) {
        const form = A.dialog('作废意见', [reasonField('作废原因')], (v, cc) => adminSubmit(opinionPath(o.id) + '/void', { reason: v.reason, expected_title: o.title }, cc, async () => { await A.render(); }), '确认作废', A.reserveDialog(c));
        form.prepend(A.hint('作废后意见仍可查看、标为已作废，不能再办理，不进任何待办与未结统计。'));
    }
    function adminEditOpinion(o, c) {
        A.dialog('编辑意见', [
            { name: 'title', label: '标题', value: o.title, max: 100, required: true, full: true },
            { ...textField('body', '内容', 4000, true), value: o.body },
            reasonField('修改原因'),
        ], (v, cc) => {
            const body = { reason: v.reason, expected: { title: o.title, body: o.body } };
            if (v.title !== o.title) body.title = v.title;
            if (v.body !== o.body) body.body = v.body;
            return adminSubmit(opinionPath(o.id) + '/admin-edit', body, cc, async () => { await A.render(); });
        }, '保存修改', A.reserveDialog(c));
    }
    function adminEditTask(task, assignees, c) {
        const people = (assignees || []).map((a) => [a.id, A.cleanPersonName(a.name) || ('#' + a.id)]);
        if (!people.some(([id]) => Number(id) === Number(task.assignee_user_id))) people.unshift([task.assignee_user_id, A.cleanPersonName(task.assignee_name) || ('#' + task.assignee_user_id)]);
        const form = A.dialog('编辑任务', [
            { name: 'title', label: '任务标题', value: task.title, max: 100, required: true, full: true },
            { name: 'assignee_user_id', label: '负责人', value: task.assignee_user_id, options: people },
            { name: 'planned_on', label: '计划完成日', type: 'date', value: task.planned_on || '' },
            reasonField('修改原因'),
        ], (v, cc) => {
            const body = { reason: v.reason, expected: { title: task.title, assignee_user_id: task.assignee_user_id, planned_on: task.planned_on ?? null } };
            if (v.title !== task.title) body.title = v.title;
            if (A.id(v.assignee_user_id) !== Number(task.assignee_user_id)) body.assignee_user_id = A.id(v.assignee_user_id);
            if ((v.planned_on || null) !== (task.planned_on ?? null)) body.planned_on = v.planned_on || null;
            return adminSubmit('/tasks/' + task.id + '/admin-edit', body, cc, async () => { await A.render(); });
        }, '保存修改', A.reserveDialog(c));
        if (task.status !== 'pending') form.prepend(A.hint('任务已有结果：可以改标题与计划完成日，负责人不能更换。'));
    }
    async function opinionDetail(detail, id, c, back) {
        const pid = detail.project.id;
        const { opinion: o } = await A.request(opinionPath(id), null, c);
        if (Number(o.project_id) !== Number(pid)) throw new Error('该意见不属于当前项目');
        const state = opinionState(o);
        const host = A.el('div');
        const opinionFacts = [['分类', categories[o.category] || '待归类'], ['状态', state], ['提出时阶段', proposedAt(o, A.state.plan.nodes)], ['提出人', o.author_name], ['提出时间', o.created_at]];
        if (o.status === 'triage' || (o.triage_notify_summary && o.triage_notify_summary.attempt_count > 0)) {
            opinionFacts.push(['通知 PM', notifySummaryText(o.triage_notify_summary, o.status !== 'triage')]);
        }
        host.appendChild(A.panel(o.title, [
            opinionFlowStepper(o),
            A.facts(opinionFacts),
            prose(o.body), A.attachmentList(o.attachments, c),
        ], A.row(A.link('返回意见', back))));
        const actions = A.row();
        if (o.actions.notify_triage === true) {
            const ns = o.triage_notify_summary;
            const pmLabel = detail.project.pm_name || '项目 PM';
            const btn = A.command(notifyButtonLabel(ns, ' PM'), (cc) => triggerManualNotify({
                path: opinionPath(o.id) + '/notify-triage',
                recipientLabel: pmLabel,
                summary: ns,
                confirmTitle: '再次提醒 PM 初判',
                confirmDesc: '已于 ' + fullTime(ns.last_sent_at) + ' 向 ' + pmLabel + ' 发送过钉钉提醒。确认再次发送钉钉通知吗？',
                c: cc,
            }), ns && ns.status === 'sent' ? '' : 'primary', c);
            btn.title = '手动向 ' + pmLabel + ' 发送钉钉通知，提醒完成 PM 初判';
            actions.appendChild(btn);
        }
        if (o.actions.triage === true) actions.appendChild(A.command('PM 初判', (cc) => triage(o, cc), 'primary', c));
        if (o.actions.assess === true) actions.appendChild(A.command(assessLabel(o), (cc) => assess(detail, o, cc), 'primary', c));
        if (o.actions.dispose === true) actions.appendChild(A.command('PM 定去向', (cc) => dispose(o, cc), 'primary', c));
        if (o.actions.cut_withdraw === true) actions.appendChild(A.command('撤回同意请求', (cc) => withdrawCut(o, cc), '', c));
        if (o.actions.admin_edit === true) actions.appendChild(A.command('编辑', (cc) => adminEditOpinion(o, cc), '', c));
        if (o.actions.void === true) actions.appendChild(A.command('作废', (cc) => adminVoidOpinion(o, cc), 'danger', c));
        if (o.actions.admin_remove === true) actions.appendChild(A.command('移除', (cc) => adminRemove('opinions', o, '意见', back, cc), 'danger', c));
        if (actions.childElementCount) host.appendChild(actions);
        if (o.voided) host.appendChild(A.panel('已作废', [A.facts([['作废人', A.cleanPersonName(o.voided.by) || '—'], ['作废时间', fullTime(o.voided.at)]]), prose(o.voided.reason)]));
        if (o.triage_text) host.appendChild(A.panel('PM 初判', [prose(o.triage_text), o.skip_reason ? A.hint('跳过评估：' + o.skip_reason) : null]));
        if (o.assessment_source) host.appendChild(A.panel('开发意见与工时', [
            A.facts([['记录来源', o.assessment_by_admin === true ? '管理员代办' : o.assessment_source === 'proxy' ? (o.assessed_for_user_id ? 'PM 代录' : 'PM 代录，开发负责人待指定') : '开发负责人本人'], ['工时', o.assessment_hours + ' 小时']]),
            prose(o.assessment_text), A.attachmentList(o.assessment_attachments, c),
        ]));
        if (o.approvals?.length) host.appendChild(A.panel('需求部门表态', [A.table(['需求部门', '表态', '说明', '操作'], o.approvals.map((row) => [
            row.party_name,
            (row.status === 'agree' ? '已同意' : row.status === 'object' ? '不同意' : o.status === 'concluded' ? '未答复，已结束' : '待同意') + (row.by_admin_proxy === true ? '（管理员代办）' : ''),
            row.decision_text || '—',
            row.can_decide === true ? A.command(row.decide_mode === 'admin' ? '管理员代办表态' : '本人表态', (cc) => decideCut(o, row, cc), 'primary', c) : null,
        ]))]));
        if (o.outcome) host.appendChild(A.panel('结论 · ' + outcomes[o.outcome], [prose(o.outcome_text),
            o.task ? A.row(A.link('查看已生成任务', taskHref(pid, o.task.node_id, o.task.id)), A.el('span', 'sbui-muted', '进入任务后可手动发钉钉通知负责人')) : null]));
        return host;
    }
    async function opinionTab(detail, params, c, back) {
        const pid = detail.project.id;
        if (params.has('opinion')) return opinionDetail(detail, A.id(params.get('opinion')), c, back);
        const all = params.get('opinions') === 'all';
        const ops = A.append(A.el('div', 'sbui-segmented'), [
            A.link('未办结', { project: pid, tab: 'opinions' }),
            A.link('全部意见', { project: pid, tab: 'opinions', opinions: 'all' }),
        ]);
        ops.children[all ? 1 : 0].setAttribute('aria-current', 'page');
        const opinions = A.state.opinions.opinions.filter((item) => all || item.is_pending);
        const rows = opinions.map((o) => [
            '#' + o.id,
            A.badge(categories[o.category] || '待归类', o.category === 'cut' ? 'red' : o.category === 'requirement' ? 'blue' : o.category === 'improvement' ? 'purple' : 'neutral'),
            A.link(o.title, { ...href(pid, o.id), ...(all ? { opinions: 'all' } : {}) }),
            proposedAt(o, A.state.plan.nodes),
            A.badge(opinionState(o), opinionTone(o)),
            waitingFor(o),
        ]);
        return A.panel('意见', [
            A.hint('流转路径：提出 → PM 初判 → 开发评估工时（可跳过） → PM 定去向 / 砍需求由需求方负责人表态 → 生成任务或结论。'),
            rows.length
                ? A.table(['编号', '类型', '标题', '提出时阶段', '当前步骤', '等谁'], rows)
                : A.hint(all ? '暂无意见。' : '暂无未办结意见。'),
        ], ops);
    }
    function taskStatusBadge(t) {
        if (t.status === 'done') return A.badge('✓ 已完成', 'green');
        if (t.status === 'cancelled') return A.badge('已取消', 'neutral');
        const rv = t.review?.status;
        if (rv === 'submitted') return A.badge('待复核' + (t.review.rounds > 1 ? '（第 ' + t.review.rounds + ' 轮）' : ''), 'blue');
        if (rv === 'rejected') return A.badge('已退回重改', 'red');
        return A.badge(taskStates[t.status] || t.status, 'amber');
    }
    function taskStatusLabel(t) {
        if (t.status === 'done') return '✓ 已完成';
        if (t.status === 'cancelled') return '已取消';
        const rv = t.review?.status;
        if (rv === 'submitted') return '待复核（第 ' + (t.review.rounds || 1) + ' 轮，开发已提交完成）';
        if (rv === 'rejected') return '已退回重改（待开发重新提交）';
        return taskStates[t.status] || t.status;
    }
    function newTask(node, data, c) {
        const form = A.dialog('新增任务 · ' + node.name, [
            { name: 'title', label: '任务标题', max: 100, full: true, required: true, placeholder: isDesignOrDevStage(node) ? '例如：修正工资查询导出表头名称 / 补充联调样例数据' : '' },
            { name: 'assignee_user_id', label: '负责人（下游办理人）', options: data.assignees.map((u) => [u.id, u.name]), required: true },
            { name: 'planned_on', label: '计划完成日（可选）', type: 'date' },
        ], async (v, cc) => {
            await A.request('/nodes/' + node.id + '/tasks', { method: 'POST', body: { ...v, assignee_user_id: A.id(v.assignee_user_id) } }, cc);
            await A.renderThenNotice(cc, '已新增任务，可在下方点击「发钉钉通知」手动提醒负责人；开发改完后可提交完成说明与微调截图待复核。');
        }, '新增任务', A.reserveDialog(c));
        form.prepend(
            A.el('div', 'sbui-review-guide', '边界提示：此处用于阶段内细节微调、字段/样式纠偏、Bug 修复等不改变总体范围和工期的小任务。如涉及新增功能模块、改动已确认范围或需评估工时，请改用「提意见或需求」。'),
            A.hint('保存后不会自动发送钉钉消息；建好后请在任务行内手动点击「发钉钉通知」触达下游。')
        );
    }
    function taskNotifyAction(task, c, compact) {
        const ns = task.notify_summary || { status: 'none', sent_count: 0 };
        const recipient = A.cleanPersonName(task.assignee_name) || '任务负责人';
        const btn = A.command(notifyButtonLabel(ns), (cc) => triggerManualNotify({
            path: '/tasks/' + task.id + '/notify',
            recipientLabel: recipient,
            summary: ns,
            confirmTitle: '再次发送钉钉提醒',
            confirmDesc: '已于 ' + fullTime(ns.last_sent_at) + ' 向 ' + recipient + ' 发送过钉钉通知。确认再次提醒吗？',
            c: cc,
        }), !compact && ns.status !== 'sent' ? 'primary' : '', c);
        if (compact) btn.classList.add('sbui-btn-xs');
        btn.title = '手动向 ' + recipient + ' 发送钉钉任务通知';
        return btn;
    }
    // 复核提醒：按服务端 actions.notify_review（此刻可发）/ notify_review_block（被挡原因）决定入口，前端不再自己判断「是否发过」。
    //   resend = true（block = CONFIRM_RESEND）：本轮提交已提醒过，确认后请求带 force_resend: true；其余情形不带。
    function taskReviewNotifyAction(task, c, resend) {
        const ns = task.review?.notify_summary || { status: 'none', sent_count: 0 };
        const label = resend ? '确认重发复核提醒' : ns.status === 'failed' ? '重试提醒复核' : '通知复核';
        const btn = A.command(label, (cc) => triggerManualNotify({
            path: '/tasks/' + task.id + '/notify-review',
            recipientLabel: '需求方 / 任务发起人',
            summary: ns,
            needConfirm: resend === true,
            reviewNotify: true,
            expectedSubmissionEventId: task.review?.latest_submission?.event_id,
            confirmTitle: '再次提醒复核',
            confirmDesc: '本轮提交已向复核人发送过复核提醒' + (ns.last_attempt_at || ns.last_sent_at ? '（最近一次 ' + fullTime(ns.last_attempt_at || ns.last_sent_at) + '）' : '') + '。确认再次向需求方 / 发起人发送钉钉通知吗？',
            c: cc,
        }), resend ? '' : 'primary', c);
        btn.title = '手动发钉钉通知需求方或任务发起人前往测试环境复核';
        return btn;
    }
    const reviewNotifyBlockText = Object.freeze({
        NO_QUALIFIED_RECIPIENT: '暂时无法发送复核提醒：未找到可通知的复核人，请先配置需求方负责人或由项目经理协助复核。',
        ALL_IN_FLIGHT: '复核提醒正在发送中，请稍后刷新查看结果。',
    });
    // 不给按钮的两种原因只显示说明（CONFIRM_RESEND 有「确认重发」入口，不在此显示）。
    const reviewBlockText = (block) => reviewNotifyBlockText[block] ? A.el('p', 'sbui-hint sbui-review-block', reviewNotifyBlockText[block]) : null;
    // 任务表整行可点（用户 12-08 定：任务名不做按钮样式）：任务名是外观为普通文字的原生链接（键盘、右键新标签页照常），
    //   点行内非交互区域转发到同一链接；行内按钮 / 链接各自生效。保留表格行语义，不给行加 role（codex 370 M-5）。
    function taskTitleLink(title, params) {
        const a = A.el('a', 'sbui-task-title', title);
        a.href = '#' + new URLSearchParams(params).toString();
        return a;
    }
    function taskRows(wrap, targets) {
        wrap.querySelectorAll('tbody tr').forEach((tr, index) => {
            const params = targets[index];
            if (!params) return;
            tr.classList.add('sbui-row-link');
            tr.addEventListener('click', (ev) => {
                if (ev.target.closest('a, button, input, select, textarea, summary, details, label')) return;
                if (String(window.getSelection?.() || '')) return; // 拖选文字时不跳转
                A.navigate(params);
            });
        });
        return wrap;
    }
    function taskNotifyCell(task, c) {
        const ns = task.notify_summary || { status: 'none', sent_count: 0 };
        const closed = task.status !== 'pending';
        const canNotify = !closed && task.actions?.notify === true;
        if (closed) {
            if (ns.sent_count > 0) {
                return A.el('span', 'sbui-notify-meta', '曾通知 ' + shortTime(ns.last_sent_at) + (ns.sent_count > 1 ? ' · ' + ns.sent_count + '次' : ''));
            }
            return A.el('span', 'sbui-muted', '—');
        }
        const cell = A.el('div', 'sbui-notify-cell');
        if (ns.status === 'sent') {
            const tag = A.el('span', 'sbui-notify-ok', '✓ 已通知 ' + shortTime(ns.last_sent_at) + (ns.sent_count > 1 ? '（' + ns.sent_count + '次）' : ''));
            tag.title = '最近通知时间：' + fullTime(ns.last_sent_at);
            cell.appendChild(tag);
        } else if (ns.status === 'failed') {
            const err = A.el('span', 'sbui-notify-err', '发送失败');
            err.title = ns.last_error || '钉钉通知发送失败';
            cell.appendChild(err);
        } else if (ns.status === 'pending') {
            cell.appendChild(A.el('span', 'sbui-notify-meta', '待发送'));
        } else if (ns.status === 'skipped') {
            const sk = A.el('span', 'sbui-notify-meta', '未发送');
            sk.title = ns.last_error || '';
            cell.appendChild(sk);
        } else if (!canNotify) {
            cell.appendChild(A.el('span', 'sbui-muted', '未通知'));
        }
        if (canNotify) cell.appendChild(taskNotifyAction(task, c, true));
        return cell;
    }
    function taskPanel(detail, node, data, c) {
        const tasks = data.tasks.filter((task) => task.node_id === node.id);
        const focusStage = isDesignOrDevStage(node);
        const stageOpinions = (A.state.opinions?.opinions || []).filter((o) => o.node_id === node.id && o.is_pending);
        if (!tasks.length && !stageOpinions.length && data.actions.create !== true && !focusStage) return null;
        const ops = A.row();
        if (data.actions.create === true) ops.appendChild(A.command('新增任务', (cc) => newTask(node, data, cc), focusStage ? 'primary' : '', c));
        if (focusStage && detail.actions.create_opinion === true) ops.appendChild(A.command('发起需求变化 / 意见', (cc) => propose(detail, cc), '', c));
        const parts = [];
        if (focusStage) {
            parts.push(A.el('div', 'sbui-collab-guide', '微调与纠偏闭环：业务方与 PM 可「新增任务」指派开发并手动发钉钉通知；开发改完后点进任务「提交完成待复核」留言并附微调截图，需求方在固定测试环境核对后「确认已到位」或「退回重改」。涉范围增减或工期变化请走「发起需求变化 / 意见」。'));
        }
        if (stageOpinions.length) {
            const opLinks = stageOpinions.slice(0, 3).map((o) => A.link('#' + o.id + ' ' + o.title, href(detail.project.id, o.id)));
            if (stageOpinions.length > 3) opLinks.push(A.link('查看全部 (' + stageOpinions.length + ') →', { project: detail.project.id, tab: 'opinions' }));
            parts.push(A.append(A.el('div', 'sbui-stage-opinion-bar'), [
                A.el('span', 'sbui-stage-opinion-label', '本阶段待办需求变化 / 意见（' + stageOpinions.length + ' 条）：'),
                A.row(...opLinks),
            ]));
        }
        parts.push(tasks.length ? taskRows(A.table(['任务', '负责人', '发起人', '计划完成', '状态', '钉钉通知'], tasks.map((t) => [
            A.row(taskTitleLink(t.title, taskHref(detail.project.id, node.id, t.id)), t.source_opinion_id ? A.badge('来自意见', 'blue') : null),
            A.cleanPersonName(t.assignee_name) || '—',
            A.cleanPersonName(t.creator_name) || '—',
            t.planned_on || '待排',
            taskStatusBadge(t),
            taskNotifyCell(t, c),
        ])), tasks.map((t) => taskHref(detail.project.id, node.id, t.id))) : A.hint(focusStage ? '本阶段暂无下游任务。点右上角「新增任务」即可指派并手动发送钉钉通知。' : '暂无任务。'));
        return A.panel(focusStage ? '阶段任务与复核闭环' : '任务', parts, ops.childElementCount ? ops : null);
    }
    function submitTaskReview(detail, task, c) {
        const title = task.review?.status === 'rejected' ? '重新提交完成待复核' : task.review?.status === 'submitted' ? '补充提交完成说明' : '提交完成待复核';
        const form = A.dialog(title, [
            {
                name: 'text',
                label: '完成情况说明（必填，至少 5 字）',
                type: 'textarea',
                max: 1000,
                required: true,
                full: true,
                placeholder: '建议按 3 要素填写：\n1. 改动内容与页面路径（例：已修正工资查询页导出表头为中文）；\n2. 测试环境部署情况与数据说明（例：已部署固定测试环境，可用 10-10 快照核对）；\n3. 补充说明或注意事项。',
            },
            { name: 'files', label: '微调后截图 / 附件（如有界面或导出改动建议上传）', type: 'file', multiple: true, full: true },
        ], async (v, cc) => {
            const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
            // 契约：提交复核恒带本页所见的最新复核事件编号（review.latest_review_event_id）；从未有复核事件时带 null（FB-2g G12，314 M1：后端区分显式空与省略，此刻已有记录时回 409，表单关闭并提示）。
            const body = { text: v.text, attachment_ids, expected_review_event_id: task.review?.latest_review_event_id ?? null };
            // FB-2e F8b（310 M2）：页面所见的复核状态已过期（409）——关闭表单、重绘页面并提示服务端原因；不留着旧表单让用户再点一次、也不重新暂存附件
            try { await A.request('/tasks/' + task.id + '/submit-review', { method: 'POST', body }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.renderThenNotice(cc, '已提交完成说明与附件，任务现为「待复核」；可点击「通知复核」提醒需求方前往测试环境确认。');
        }, '提交待复核', A.reserveDialog(c));
        form.prepend(A.el('div', 'sbui-review-guide', '请写明：① 改了什么（含页面/菜单路径）；② 测试环境是否已部署及核对数据；③ 如有界面/字段/导出改动请附微调后截图。提交后任务仍保持「待复核」状态，待需求方确认到位后关闭。'));
    }
    function reviewTask(detail, task, decision, c) {
        const isApprove = decision === 'approve';
        const title = isApprove ? '确认已到位（完成任务）' : '退回继续修改';
        const form = A.dialog(title, [
            {
                name: 'text',
                label: isApprove ? '复核备注（可选）' : '退回修改说明（必填，请说明测试环境哪里未到位）',
                type: 'textarea',
                max: 500,
                required: !isApprove,
                full: true,
                placeholder: isApprove ? '例如：已在测试环境核对导出表头与排序，符合预期' : '例如：测试环境仍显示英文表头，且导出的明细缺少部门列，请继续调整',
            },
            { name: 'files', label: isApprove ? '核对截图（可选）' : '问题截图 / 标注附件（可选）', type: 'file', multiple: true, full: true },
        ], async (v, cc) => {
            // 签字类：复核决定绑定用户所看的那次提交（review.latest_submission.event_id）；页面所见提交已被换掉时服务端 409。
            const expected = task.review?.latest_submission?.event_id;
            if (!expected) throw new Error('未找到可复核的提交记录，请刷新后重试');
            const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
            // FB-2e F8b：同上——页面所见的提交已被换掉（409）就关表单、重绘并提示服务端原因，不重新暂存附件
            try { await A.request('/tasks/' + task.id + '/review', { method: 'POST', body: { decision, text: v.text || null, attachment_ids, expected_submission_event_id: expected } }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.renderThenNotice(cc, isApprove ? '已确认任务到位并标记为完成。' : '已退回开发继续修改，请及时通知开发查看退回说明。');
        }, isApprove ? '确认到位并完成' : '确认退回重改', A.reserveDialog(c));
        if (!isApprove) {
            form.prepend(A.hint('退回后任务将保持未完成状态并记录本轮退回原因，开发修改后可再次提交复核。'));
        }
    }
    function taskResult(detail, task, status, c) {
        const cancelled = status === 'cancelled';
        const title = cancelled ? '取消任务' : '直接标为完成';
        A.dialog(title, [textField('text', cancelled ? '取消原因' : '完成说明', 500, cancelled), evidence], async (v, cc) => {
            const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
            // FB-2e r1（同 submit-review / review）：409 = 这条任务已有结果或状态已变——关表单、重绘并提示服务端原因
            //   FB-2g G10（314 H4）：恒带页面所见的最新复核事件编号（没有复核记录时 null），服务端核对「直接完成 / 取消」没有越过页面没看到的新一轮提交或退回
            const expected_review_event_id = task.review?.latest_review_event_id ?? null;
            try { await A.request('/tasks/' + task.id + '/result', { method: 'POST', body: { status, text: v.text, attachment_ids, expected_review_event_id } }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, title, A.reserveDialog(c));
    }
    function taskTestEnvShortcut(testEnvData) {
        const env = testEnvData?.test_env;
        if (!env || !env.url) return null;
        const bar = A.el('div', 'sbui-task-env-strip');
        bar.appendChild(A.el('span', 'sbui-test-env-lbl', '固定测试环境：'));
        if (A.testEnvBadge) bar.appendChild(A.testEnvBadge(env)); // F23：与阶段页同源的脱敏状态标签（待脱敏 / 已脱敏 / 模拟数据）
        if (/^https?:\/\//i.test(env.url)) {
            const link = A.el('a', 'sbui-test-env-link', env.url);
            link.href = env.url;
            link.target = '_blank';
            link.rel = 'noopener noreferrer';
            bar.appendChild(link);
        } else {
            bar.appendChild(A.el('code', '', env.url));
        }
        if (env.account_guide) bar.appendChild(A.el('span', 'sbui-muted', ' · ' + env.account_guide));
        return bar;
    }
    function taskReviewTimeline(task, c) {
        const history = task.review?.history || [];
        if (!history.length) return null;
        const attById = new Map((task.attachments || []).map((att) => [Number(att.attachment_id || att.id), att]));
        const tl = A.el('div', 'sbui-dtl-timeline sbui-review-timeline');
        history.forEach((item) => {
            const cls = item.type === 'approved' ? ' is-done' : item.type === 'rejected' ? ' is-err' : '';
            const roundTag = item.round ? '第 ' + item.round + ' 轮 · ' : '';
            const title = item.type === 'submitted'
                ? roundTag + '开发提交完成待复核'
                : item.type === 'rejected'
                    ? roundTag + '复核退回继续修改'
                    : roundTag + '复核确认已到位（任务完成）';
            const matched = (item.attachment_ids || []).map((aid) => attById.get(Number(aid))).filter(Boolean);
            const body = A.append(A.el('div', 'sbui-dtl-tl-body'), [
                A.append(A.el('div', 'sbui-dtl-tl-top'), [
                    A.el('span', 'sbui-dtl-tl-title', title),
                    A.el('span', 'sbui-dtl-tl-meta', (item.operator_name || '成员') + ' · ' + fullTime(item.created_at)),
                ]),
                item.text ? A.el('div', 'sbui-pre sbui-review-note', item.text) : null,
                matched.length ? A.attachmentList(matched, c) : null,
            ]);
            tl.appendChild(A.append(A.el('div', 'sbui-dtl-tl-item' + cls), [A.el('span', 'sbui-dtl-tl-dot'), body]));
        });
        return A.panel('提交与复核记录（共 ' + history.length + ' 条）', [tl]);
    }
    async function taskView(detail, id, selected, c, back) {
        // F20：测试环境缓存只在项目编号一致时复用；读取失败降级为不显示快捷入口，但视图过期 / 取消不吞。
        const cachedEnv = A.state.testEnv && Number(A.state.testEnv.projectId) === Number(detail.project.id) ? A.state.testEnv.data : null;
        const [{ task, assignees }, testEnvData] = await Promise.all([
            A.request('/tasks/' + id, null, c),
            cachedEnv ? Promise.resolve(cachedEnv) : A.request('/projects/' + detail.project.id + '/test-env', null, c).catch((err) => {
                if (err && (err.stale || err.name === 'AbortError')) throw err;
                return null;
            }),
        ]);
        A.assertCurrent(c);
        const pid = detail.project.id;
        if (Number(task.project_id) !== Number(pid) || (selected && selected !== task.node_id)) throw new Error('该任务不属于当前项目阶段');
        const buttons = A.row(A.link('返回阶段', back));
        if (task.actions?.review === true) {
            buttons.appendChild(A.command('✓ 确认已到位（完成）', (cc) => reviewTask(detail, task, 'approve', cc), 'primary', c));
            buttons.appendChild(A.command('退回继续改', (cc) => reviewTask(detail, task, 'reject', cc), 'danger', c));
        }
        if (task.actions?.submit_review === true) {
            const label = task.review?.status === 'rejected' ? '重新提交完成待复核' : task.review?.status === 'submitted' ? '补充提交完成说明' : '提交完成待复核';
            buttons.appendChild(A.command(label, (cc) => submitTaskReview(detail, task, cc), task.actions?.review === true ? '' : 'primary', c));
        }
        const reviewBlock = task.actions?.notify_review_block || null;
        if (task.actions?.notify_review === true) {
            buttons.appendChild(taskReviewNotifyAction(task, c, false));
        } else if (reviewBlock === 'CONFIRM_RESEND') {
            buttons.appendChild(taskReviewNotifyAction(task, c, true));
        }
        // F12（303 M3）：指派通知按钮只看服务端 actions.notify，待复核期间不再前端额外隐藏。
        if (task.actions?.notify === true) {
            buttons.appendChild(taskNotifyAction(task, c, false));
        }
        // Q2：直接完成与取消各按服务端 actions.complete / actions.cancel（办理人只能取消或提交复核）。
        if (task.actions?.complete === true) {
            buttons.appendChild(A.command('直接标为完成', (cc) => taskResult(detail, task, 'done', cc), '', c));
        }
        if (task.actions?.cancel === true) {
            buttons.appendChild(A.command('取消任务', (cc) => taskResult(detail, task, 'cancelled', cc), '', c));
        }
        if (task.actions?.admin_edit === true) buttons.appendChild(A.command('编辑', (cc) => adminEditTask(task, assignees, cc), '', c));
        if (task.actions?.admin_remove === true) buttons.appendChild(A.command('移除', (cc) => adminRemove('tasks', task, '任务', back, cc), 'danger', c));
        const facts = [
            ['状态', taskStatusLabel(task)],
            ['负责人', A.cleanPersonName(task.assignee_name) || '—'],
            ['发起人', A.cleanPersonName(task.creator_name) || '—'],
            ['计划完成', task.planned_on || '待排'],
            ['指派通知', notifySummaryText(task.notify_summary, task.status !== 'pending')],
        ];
        // 提交人：取本轮提交事件的操作人；操作人不是任务负责人时是 PM 代办理人提交，要写明。
        const submission = task.review?.latest_submission;
        if (submission && submission.operator_name) {
            const proxied = submission.operator_id !== undefined && submission.operator_id !== null && task.assignee_user_id !== undefined && Number(submission.operator_id) !== Number(task.assignee_user_id);
            facts.push(['提交人', A.cleanPersonName(submission.operator_name) + (proxied ? '（代办理人' + (A.cleanPersonName(task.assignee_name) || '') + '提交）' : '')]);
        }
        if (task.review && (task.review.rounds > 0 || task.review.notify_summary?.attempt_count > 0)) {
            facts.push(['复核提醒', notifySummaryText(task.review.notify_summary, task.status !== 'pending')]);
        }
        const shownIds = new Set();
        (task.review?.history || []).forEach((h) => (h.attachment_ids || []).forEach((aid) => shownIds.add(Number(aid))));
        const extraAtts = (task.attachments || []).filter((att) => !shownIds.has(Number(att.attachment_id || att.id)));
        const host = A.el('div');
        host.appendChild(A.panel(task.title, [
            taskTestEnvShortcut(testEnvData),
            A.facts(facts),
            reviewBlockText(reviewBlock),
            task.source_opinion_id ? A.link('查看来源意见', href(pid, task.source_opinion_id)) : null,
            task.result_text ? A.panel('最终结果说明', [prose(task.result_text)]) : null,
            extraAtts.length || !(task.review?.history?.length) ? A.attachmentList(extraAtts.length ? extraAtts : task.attachments, c) : null,
        ], buttons));
        const timeline = taskReviewTimeline(task, c);
        if (timeline) host.appendChild(timeline);
        return host;
    }
    function itemLink(pid, item) {
        return A.link(item.title, item.kind === 'task' ? taskHref(pid, item.node_id, item.id) : href(pid, item.id));
    }

    A.work = { proposalButton, taskPanel, taskView, itemLink, adminRemove };
    A.registerTab('opinions', '意见', opinionTab);
})();

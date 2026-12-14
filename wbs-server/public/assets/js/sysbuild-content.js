/* 候选材料；现行依据消费服务端明确引用的版本。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const versionStates = { draft: '草稿', pending: '待确认', effective: '已生效', superseded: '已被替代', withdrawn: '已撤回' };
    const packageTypes = { initiation: '立项', overall: '需求与计划', batch_accept: '批次验收', closing: '整体验收结项' };
    const confirmReceipts = {
        initiation: '已锁定立项依据与授权，可推进后续阶段',
        overall: '已锁定需求文档与关键节点原定计划，开发可正式开工',
        batch_accept: '批次验收结论已生效，可推进正式上线',
        closing: '结项结论已生效，满足条件即可完成项目结项',
    };
    const prose = (s) => A.el('div', 'sbui-longtext', s || '未填写');
    // FB-2e F8a（308 M5）：写请求遇 409（页面所见已过期）→ 整段重绘（重绘会关掉弹窗 / 旧入口）并提示服务端原因，不留着旧表单可再次提交。
    //   返回 true = 已按 409 处理（调用方直接 return），false = 不是 409（调用方照常抛出）。
    async function reloadOnConflict(err, cc) {
        if (!(err && err.status === 409 && A.valid(cc))) return false;
        await A.renderThenNotice(cc, A.errorText(err), true);
        return true;
    }
    // FB-2e F1：立项通知「复用路径」= 读接口回的 package_version 是待确认或已生效版本（与写端点 initiation-notify.js 选 activeVer 同口径：待确认优先、其次已生效；草稿不算）。
    //   stateKey（渲染后重读的比对）与发送请求体的分支共用这一个函数。
    const initiationReusePath = (state) => {
        const v = state && state.package_version;
        return !!v && (v.status === 'pending' || v.status === 'effective');
    };
    function shiftIsoDate(iso, deltaDays) {
        const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(iso || ''));
        if (!m) return '';
        const dt = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + deltaDays));
        const p = (n) => String(n).padStart(2, '0');
        return dt.getUTCFullYear() + '-' + p(dt.getUTCMonth() + 1) + '-' + p(dt.getUTCDate());
    }
    function todayIso() {
        const asOf = A.state.plan?.project?.estimated_completion?.as_of;
        if (typeof asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(asOf)) return asOf;
        const d = new Date();
        const p = (n) => String(n).padStart(2, '0');
        return d.getFullYear() + '-' + p(d.getMonth() + 1) + '-' + p(d.getDate());
    }
    function quickScopePlanDialog(detail, card, c) {
        A.assertCurrent(c);
        const planNodes = A.state.plan?.nodes || [];
        const reqNodes = card.required_plan_nodes || [];
        const sourceNodes = (card.missing_plan_nodes && card.missing_plan_nodes.length) ? card.missing_plan_nodes : reqNodes;
        const targets = sourceNodes.map((m) => planNodes.find((n) => n.id === m.node_id)).filter((n) => n && n.actions?.schedule_plan === true && n.plan_write_mode === 'draft');
        if (!targets.length) { A.notice('当前没有可一键设置草稿计划的关键阶段，请进入对应阶段单独设置。', true); return; }
        const today = todayIso();
        const manualStarts = new Map();
        const advInputs = new Map();
        const defs = targets.map((t) => ({
            name: 'end_' + t.id,
            label: t.name + ' · 预计完成日',
            type: 'date',
            required: true,
            full: true,
            value: t.current_plan?.end || '',
        }));
        function resolveRanges(endValues) {
            const knownEnd = new Map();
            for (const rn of reqNodes) {
                if (rn.planned_end) knownEnd.set(rn.node_id, rn.planned_end);
            }
            for (const t of targets) {
                const v = endValues.get(t.id);
                if (v) knownEnd.set(t.id, v);
            }
            const ranges = new Map();
            const orderIds = reqNodes.length ? reqNodes.map((rn) => rn.node_id) : targets.map((t) => t.id);
            for (const t of targets) {
                const end = endValues.get(t.id) || '';
                let start = manualStarts.get(t.id) || '';
                if (!start && end) {
                    const pos = orderIds.indexOf(t.id);
                    let prevEnd = '';
                    for (let i = pos - 1; i >= 0; i -= 1) {
                        const cand = knownEnd.get(orderIds[i]);
                        if (cand) { prevEnd = cand; break; }
                    }
                    if (prevEnd) {
                        start = prevEnd < end ? shiftIsoDate(prevEnd, 1) : end;
                    } else {
                        const minus7 = shiftIsoDate(end, -7);
                        start = minus7 >= today ? minus7 : (today <= end ? today : end);
                    }
                }
                ranges.set(t.id, { start, end });
            }
            return ranges;
        }
        const form = A.dialog('一键设置关键节点计划', defs, async (v, cc) => {
            const endValues = new Map();
            for (const t of targets) endValues.set(t.id, v['end_' + t.id] || '');
            const ranges = resolveRanges(endValues);
            for (const t of targets) {
                const { start, end } = ranges.get(t.id) || {};
                if (!end) throw new Error('请填写「' + t.name + '」的预计完成日');
                if (!start) throw new Error('请填写「' + t.name + '」的计划开始日期');
                if (start > end) throw new Error('「' + t.name + '」的计划开始（' + start + '）不能晚于预计完成日（' + end + '）');
            }
            // 顺接提示（只提示不拦）：本次设置的阶段紧接在「已排好、不在本次设置内」的阶段之后时，开始日不晚于那个阶段的结束日就提醒
            const warnings = [];
            const orderIdsAll = reqNodes.length ? reqNodes.map((rn) => rn.node_id) : targets.map((t) => t.id);
            for (const t of targets) {
                const pos = orderIdsAll.indexOf(t.id);
                const prev = pos > 0 ? reqNodes.find((rn) => rn.node_id === orderIdsAll[pos - 1]) : null;
                const { start } = ranges.get(t.id);
                if (prev && prev.planned_end && !targets.some((x) => x.id === prev.node_id) && start <= prev.planned_end) {
                    warnings.push('「' + t.name + '」开始日 ' + start + ' 不晚于已排阶段「' + (prev.name || '前序阶段') + '」的结束日 ' + prev.planned_end);
                }
            }
            // F7（301 M1）：逐个保存，中途失败时不能让用户以为都没存——重读服务端状态，并列出已保存 / 未保存的阶段
            const saved = [];
            for (const t of targets) {
                const { start, end } = ranges.get(t.id);
                try {
                    await A.request('/nodes/' + t.id + '/schedule', {
                        method: 'POST',
                        body: { kind: 'plan', planned_start: start, planned_end: end, reason: null },
                    }, cc);
                    saved.push(t);
                } catch (err) {
                    if (err && (err.stale || err.name === 'AbortError') || !A.valid(cc)) throw err;
                    // FB-2e F7（309 M5）：失败提示分三类——已保存 / 这一条的结果待核对（没有服务端明确拒绝：断网、超时、5xx，请求可能已落库）或明确未保存（服务端拒绝）/ 之后没提交的；
                    //   最后一句要求以重绘后的计划为准，不让用户据这句话判断哪条存进去了。
                    const notSubmitted = targets.slice(targets.indexOf(t) + 1);
                    // FB-2g G4（313 M4 建议段）：「明确被拒绝」= 4xx（3xx 不是服务端对这次写入的明确拒绝）
                    const outcomeUnknown = !(err && Number.isInteger(err.status) && err.status >= 400 && err.status < 500);
                    const detailText = '已保存：' + (saved.map((x) => x.name).join('、') || '无')
                        + '；' + (outcomeUnknown ? '结果待核对：' : '未保存（失败）：') + t.name
                        + '；未提交：' + (notSubmitted.map((x) => x.name).join('、') || '无')
                        + '。失败原因：' + A.errorText(err).replace(/。+$/, '') + '。以刷新后的计划为准。'; // FB-2e R6：原因本身以「。」结尾时去掉，避免「。。」
                    await A.renderThenNotice(cc, detailText, true);
                    return;
                }
            }
            await A.renderThenNotice(cc, '已保存关键节点计划。' + (warnings.length ? '提示：' + warnings.join('；') + '。' : ''));
        }, '保存关键节点计划', c);

        const previewBox = A.el('div', 'sbui-plan-preview');
        const advGrid = A.el('div', 'sbui-form-grid');
        for (const t of targets) {
            const input = A.el('input');
            input.type = 'date';
            input.name = 'adv_start_' + t.id;
            input.value = t.current_plan?.start || '';
            if (input.value) manualStarts.set(t.id, input.value);
            input.addEventListener('input', () => {
                if (input.value) manualStarts.set(t.id, input.value);
                else manualStarts.delete(t.id);
                syncPreview();
            });
            advInputs.set(t.id, input);
            advGrid.appendChild(A.append(A.el('label'), [A.el('span', 'sbui-label', t.name + ' · 计划开始'), input]));
        }
        const resetAdvBtn = A.button('恢复自动顺接', () => {
            manualStarts.clear();
            syncPreview();
        });
        const advPanel = A.disclosure('高级：自定义各阶段计划开始日期（可选）', A.append(A.el('div', 'sbui-stack'), [
            A.hint('默认按里程碑顺序自动衔接开始日期；如需指定精确开始日可在此调整。'),
            advGrid,
            A.row(resetAdvBtn),
        ]));

        function readEndValues() {
            const map = new Map();
            for (const t of targets) {
                const el = form.querySelector('[name="end_' + t.id + '"]');
                map.set(t.id, el ? el.value : '');
            }
            return map;
        }
        function syncPreview() {
            const endValues = readEndValues();
            const ranges = resolveRanges(endValues);
            const rows = [A.el('div', 'sbui-plan-preview-title', '自动衔接的计划区间预览')];
            let prevEnd = '';
            let orderWarn = false;
            for (const t of targets) {
                const { start, end } = ranges.get(t.id);
                const advInput = advInputs.get(t.id);
                if (advInput && !manualStarts.has(t.id)) advInput.value = start;
                if (end && prevEnd && end < prevEnd) orderWarn = true;
                if (end) prevEnd = end;
                const invalidRange = start && end && start > end;
                rows.push(A.append(A.el('div', 'sbui-plan-preview-row' + (invalidRange ? ' warn' : '')), [
                    A.el('span', 'sbui-plan-preview-name', t.name),
                    A.el('span', 'sbui-muted', end ? (start + ' → ' + end) : '待填写预计完成日'),
                ]));
            }
            if (orderWarn) {
                rows.push(A.el('div', 'sbui-plan-preview-warn', '提示：后置里程碑的预计完成日早于前置里程碑，请核对日期顺序。'));
            }
            previewBox.replaceChildren(...rows);
        }

        for (const t of targets) {
            const el = form.querySelector('[name="end_' + t.id + '"]');
            if (el) el.addEventListener('input', syncPreview);
        }

        function applyPreset(totalDays) {
            manualStarts.clear();
            const count = targets.length;
            const ratios = count === 3 ? [0.65, 0.88, 1] : count === 2 ? [0.82, 1] : [1];
            let lastDay = 0;
            targets.forEach((t, idx) => {
                const ratio = ratios[idx] ?? ((idx + 1) / count);
                const offset = Math.max(lastDay + 1, Math.round(totalDays * ratio));
                lastDay = offset;
                const el = form.querySelector('[name="end_' + t.id + '"]');
                if (el) el.value = shiftIsoDate(today, offset);
            });
            syncPreview();
        }
        const presetBar = A.append(A.el('div', 'sbui-preset-bar'), [
            A.el('span', 'sbui-preset-label', '快捷估算：'),
            ...[['2周', 14], ['1个月', 30], ['2个月', 60], ['3个月', 90], ['半年', 180]].map(([label, days]) => {
                const b = A.button(label, () => applyPreset(days));
                b.classList.add('sbui-preset-chip');
                return b;
            }),
        ]);

        const errorSlot = form.querySelector('.sbui-error');
        form.insertBefore(previewBox, errorSlot);
        form.insertBefore(advPanel, errorSlot);
        form.prepend(presetBar);
        form.prepend(A.hint('只需估算以下关键里程碑的预计完成日，需求与计划确认通过后将锁定为原定计划；执行中若有合理变动可随时留痕改期。'));
        syncPreview();
    }
    const uniqueAttachments = (versions) => Array.from(new Map(versions.flatMap((v) => v.attachments || []).map((att) => [att.attachment_id, att])).values());
    function newMaterialKey() {
        return 'm-' + Date.now().toString(36) + '-' + Array.from(window.crypto.getRandomValues(new Uint32Array(2)), (n) => n.toString(36)).join('-');
    }
    function materialForm(detail, data, material, c, card, inlineBasis = false) {
        A.assertCurrent(c);
        const previous = material && material.versions[material.versions.length - 1];
        const usable = (a) => !a.masked && !a.deleted && a.missing !== true; // 已不可用的附件不能再被「沿用」
        const attachments = material ? uniqueAttachments(material.versions).filter(usable) : [];
        const defs = material || card ? [] : [
            { name: 'node_id', label: '所属节点', required: true, options: [['', '请选择可维护材料的节点'], ...data.nodes.filter((n) => n.actions.create_version).map((n) => [n.id, n.name])] },
            { name: 'name', label: '材料名称', max: 100, required: true },
        ];
        const isPrototype = card?.key === 'prototype-design';
        const isRequirements = card?.key === 'requirements-document';
        defs.push(
            { name: 'body', label: inlineBasis ? '立项依据补充说明' : isRequirements ? '需求范围与边界简述（可选）' : '本版材料正文', type: 'textarea', max: 12000, full: true, value: previous && previous.body || '', hint: isPrototype ? '正文或附件至少一项；可在正文粘贴在线原型地址，保存后只追加，不覆盖旧版。' : isRequirements ? '可简述本期核心范围与明确不含项；保存后只追加，不覆盖旧版。' : '正文或附件至少一项；保存后只追加，不覆盖旧版。' },
            { name: 'files', label: inlineBasis ? '立项依据附件' : isRequirements ? '需求文档附件（支持多文件）' : '本版材料附件 / 截图', type: 'file', multiple: true, full: true, hint: isPrototype ? '支持图片、PDF、单页静态 HTML 原型（.html / .htm）及 Axure 导出 .zip 压缩包。' : isRequirements ? '建议一并上传：业务部门原始需求说明（溯源留底）+ PM 整理的需求方案（开发与验收以 PM 方案为准）；至少上传 1 份附件。' : undefined }
        );
        if (material) defs.push({ name: 'ref_attachment_ids', label: inlineBasis ? '沿用立项依据旧版附件' : '沿用本材料旧版附件', type: 'checklist', options: attachments.map((a) => [a.attachment_id, a.name || a.original_name || '附件 #' + a.attachment_id]), value: (previous?.attachments || []).filter(usable).map((a) => a.attachment_id), full: true });
        const key = card?.key ?? (material ? material.material_key : newMaterialKey());
        const save = async (v, cc) => {
            const body = { body: v.body || null, attachment_ids: await A.stageFiles(detail.project.id, v.files, cc), ref_attachment_ids: (v.ref_attachment_ids || []).map(A.id) };
            const nodeId = card?.node_id ?? (material ? material.node_id : A.id(v.node_id));
            if (!material && (!card || inlineBasis)) body.name = inlineBasis ? card.name : v.name;
            const result = await A.request('/nodes/' + nodeId + '/materials/' + key + '/versions', { method: 'POST', body }, cc);
            if (card) await A.render();
            else A.navigate({ project: detail.project.id, tab: 'materials', material_version: result.version.id });
        };
        if (inlineBasis) return A.form(defs, save, '保存立项依据版本', c);
        const form = A.dialog(card ? card.name + ' · 上传材料' : material ? material.name + ' · 追加版本' : '建立候选材料', defs, save, '保存候选材料版本');
        form.prepend(A.hint('本版附件会一并冻结以便复核。新增候选版不代表内容包已采纳；执行依据仍由生效内容包引用的版本决定。'));
    }
    function markMaterialCard(card, c) {
        A.assertCurrent(c);
        const isBasis = card.key === 'initiation-basis';
        const title = isBasis ? '填写无书面依据原因' : '标为不适用';
        const form = A.dialog(title, [{ name: 'reason', label: isBasis ? '无书面依据原因' : '不适用原因', required: true, max: 500, type: 'textarea', value: card.declaration?.reason || '' }], async (value, cc) => {
            await A.request('/nodes/' + card.node_id + '/materials/' + card.key + '/not-applicable', { method: 'POST', body: { reason: value.reason } }, cc);
            await A.render();
        }, title, c);
        if (card.key === 'contract-order') form.prepend(A.hint('标为不适用后，若本阶段无其他未完事项，「采购与合同」阶段将自动标记为已完成。'));
    }
    function restoreMaterialCard(card, c) {
        A.assertCurrent(c);
        const isBasis = card.key === 'initiation-basis';
        const title = isBasis ? '撤销无书面依据声明' : '恢复为适用';
        const form = A.dialog(title + ' · ' + card.name, [
            { name: 'reason', label: '恢复说明（可选）', max: 500, type: 'textarea', full: true, placeholder: '例如：后续已补充采购合同，需重新上传材料。' },
        ], async (value, cc) => {
            const body = value.reason && value.reason.trim() ? { reason: value.reason.trim() } : {};
            await A.request('/nodes/' + card.node_id + '/materials/' + card.key + '/restore-applicable', { method: 'POST', body }, cc);
            await A.render();
        }, title, c);
        form.prepend(A.hint(isBasis ? '撤销后，本卡片将回到待补材料状态，可重新上传立项依据或再次声明；若当前阶段已标记为已完成，将自动退回进行中。' : '恢复后，本卡片将回到待补材料状态，可重新上传材料；若当前阶段已标记为已完成，将自动退回进行中。'));
    }
    function removeMaterialCard(detail, card, c, cardKey) {
        A.assertCurrent(c);
        const form = A.dialog('删除自建材料卡片 · ' + card.name, [
            { name: 'reason', label: '删除说明（可选）', max: 500, type: 'textarea', full: true, placeholder: '例如：重复建立或本项目不再需要此项材料。' },
        ], async (value, cc) => {
            const body = value.reason && value.reason.trim() ? { reason: value.reason.trim() } : {};
            await A.request('/nodes/' + card.node_id + '/materials/' + card.key + '/remove-card', { method: 'POST', body }, cc);
            if (cardKey) A.navigate({ project: detail.project.id, tab: 'plan', node: card.node_id });
            else await A.render();
        }, '确认删除卡片', c);
        form.prepend(A.hint('删除后不再作为本阶段必做事项，删除操作将记入全项目时间线。'));
    }
    function cleanRoleName(name) {
        return A.cleanPersonName ? A.cleanPersonName(name) : String(name || '').trim();
    }
    function rolePair(role, names) {
        const list = (Array.isArray(names) ? names : [names]).map(cleanRoleName).filter(Boolean);
        return list.length ? role + ' | ' + list.join('、') : role;
    }
    function cardResponsibility(detail, card) {
        const pmTag = rolePair('PM', detail.project?.pm_name);
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const leaderTag = rolePair('需求方领导', demandParties.map((p) => p.owner?.name));
        const delegateTag = rolePair('需求方负责人', demandParties.map((p) => p.delegate?.name));
        if (card.kind === 'confirmation') {
            const signer = (card.key === 'initiation' || card.key === 'closing') ? leaderTag : delegateTag;
            return {
                lines: ['发起 · ' + pmTag, '确认 · ' + signer],
                signer,
                pmLabel: pmTag,
            };
        }
        if (card.kind === 'automatic') {
            if (card.key === 'project-plan') {
                return { lines: [pmTag], waitText: '等待 ' + pmTag + ' 设置关键节点计划', pmLabel: pmTag };
            }
            return { lines: [pmTag], waitText: '等待 ' + pmTag + ' 在「上线与交接」确认正式上线', pmLabel: pmTag };
        }
        return {
            lines: [pmTag],
            waitText: '等待 ' + pmTag + ' 补充材料',
            pmLabel: pmTag,
        };
    }
    const UNIFIED_GATES = [
        {
            materialKey: 'initiation-basis',
            confirmKey: 'initiation',
            title: '立项依据与确认',
            matShort: '立项依据',
            basisLabel: '立项依据',
            signerRoleLabel: '需求方领导',
            signerField: 'owner',
            emptyHint: '立项必须提供书面依据（如 OA 审批单、领导批复截图或立项会议纪要），请先新建立项依据。',
        },
        {
            materialKey: 'acceptance-record',
            confirmKey: 'batch_accept',
            title: '验收记录与确认',
            matShort: '验收记录',
            basisLabel: '验收记录与结论',
            signerRoleLabel: '需求方负责人',
            signerField: 'delegate',
            emptyHint: '尚未上传验收记录，PM 上传验收报告后即可一键发起验收确认。',
            quickLabel: '一键发起验收确认',
        },
    ];
    const fmtMin = (ts) => (typeof ts === 'string' && ts.length >= 16 ? ts.slice(0, 16) : (ts || ''));
    // F4（S1 预筛 H1 / 301 M3 / 302 M6）：已生效版本之后又发起了新版本时，抽屉里并列显示两者——
    //   「已生效 vN（当前依据）」继续有效，「vM 待确认」尚未被批准、不是当前依据；只有生效版本显示为已生效。
    function effectivePendingNote(effective, pending) {
        if (!effective || !pending) return null;
        return A.append(A.el('div', 'sbui-ver-compare'), [
            A.el('div', 'sbui-current-basis', '已生效 v' + effective.version_no + '（当前依据）' + (effective.effective_at ? ' · 生效于 ' + fmtMin(effective.effective_at) : '')),
            A.el('div', 'sbui-pending-notice', 'v' + pending.version_no + (pending.status === 'draft' ? ' 草稿（尚未发起、尚未生效）' : ' 待确认（尚未生效）') + '：批准之前仍以 v' + effective.version_no + ' 为准，不得当作当前依据。'),
        ]);
    }
    // FB-2b LOW-17：读版本详情只是为了拿服务端的动作标志（edit / withdraw …）。失败时降级——对应按钮不显示并提示，不拖垮整个抽屉；过期 / 取消照常上抛。
    async function loadVersionView(versionId, c, reuse) {
        if (!versionId) return { view: null, failed: false };
        if (reuse) return { view: reuse, failed: false };
        try {
            const view = await A.request('/package-versions/' + versionId, null, c);
            A.assertCurrent(c);
            return { view, failed: false };
        } catch (err) {
            if (err && (err.stale || err.name === 'AbortError')) throw err;
            A.assertCurrent(c);
            return { view: null, failed: true };
        }
    }
    const versionViewDegradedHint = () => A.el('div', 'sbui-error sbui-view-degraded', '这一版的操作权限暂时读取失败，撤回 / 改发 / 发起按钮先不显示；刷新页面后可重试。');
    const decisionLabels = { confirm: '确认认可', object: '提出异议', reject: '不认可' };
    const taskStateLabels = { pending: '待确认', confirmed: '已确认', objected: '有异议', rejected: '不认可', invalid: '已失效', superseded: '已被替代' };

    function renderFileRow(att, c) {
        const row = A.el('div', 'sbui-ug-file');
        if (att.masked) { row.appendChild(A.el('span', 'sbui-muted', '（已遮蔽附件）')); return row; }
        if (att.deleted) { row.appendChild(A.el('span', 'sbui-muted', '（已删除附件）')); return row; }
        if (att.missing === true) { row.appendChild(A.el('span', 'sbui-error sbui-file-missing', '附件已不可用' + (att.name || att.original_name ? '（' + (att.name || att.original_name) + '）' : ''))); return row; }
        const nameText = att.name || att.original_name || att.material_name || '未命名文档';
        const metaText = att.size != null ? Math.max(1, Math.ceil(att.size / 1024)) + ' KB' : '';
        row.appendChild(A.append(A.el('div', 'sbui-ug-file-info'), [
            A.el('span', 'sbui-ug-file-name', nameText),
            metaText ? A.el('span', 'sbui-ug-file-meta', metaText) : null,
        ]));
        if (att.attachment_id) {
            const btn = A.command('预览', (cc) => A.openAttachment(att, cc, false), '', c);
            btn.classList.add('sbui-btn-xs');
            row.appendChild(btn);
        }
        return row;
    }

    function docsHeadline(docs, noWrittenBasis, fallback) {
        const list = (docs || []).filter((a) => !a.deleted);
        if (list.length) {
            const first = list[0];
            // 内容包文档条目 missing 为真 = 冻结的原件已找不到：不能当「已上传文档」展示，明示「附件已不可用」
            const firstName = first.masked ? '受控遮蔽附件' : first.missing === true ? '附件已不可用' : (first.name || first.original_name || first.material_name || '已上传文档');
            const unavailable = list.filter((a) => a.missing === true).length;
            return (list.length > 1 ? firstName + ' 等 ' + list.length + ' 份' : firstName) + (list.length > 1 && unavailable ? '（其中 ' + unavailable + ' 份附件已不可用）' : '');
        }
        if (noWrittenBasis) return '无书面依据（已填原因）';
        return fallback || '';
    }

    function renderDrawerTimeline(items) {
        const valid = (items || []).filter((item) => item && item.title);
        const sorted = valid.slice().sort((a, b) => {
            const ta = a.at || '';
            const tb = b.at || '';
            if (ta !== tb) return ta < tb ? -1 : 1;
            return (a.order || 0) - (b.order || 0);
        });
        const box = A.el('div', 'sbui-dtl-section');
        box.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '过程时间记录'),
            A.el('span', 'sbui-muted', sorted.length ? '共 ' + sorted.length + ' 条记录' : '暂无记录'),
        ]));
        if (!sorted.length) {
            box.appendChild(A.hint('操作开始后将在此按时间顺序完整记录每个关键节点。'));
            return box;
        }
        const list = A.el('div', 'sbui-dtl-timeline');
        for (const it of sorted) {
            const tone = it.tone || 'info';
            const row = A.el('div', 'sbui-dtl-tl-item is-' + tone);
            const metaParts = [];
            if (it.at) metaParts.push(fmtMin(it.at));
            if (it.actor) metaParts.push(cleanRoleName(it.actor) || it.actor);
            row.appendChild(A.el('span', 'sbui-dtl-tl-dot'));
            const body = A.el('div', 'sbui-dtl-tl-body');
            body.appendChild(A.append(A.el('div', 'sbui-dtl-tl-top'), [
                A.el('span', 'sbui-dtl-tl-title', it.title),
                metaParts.length ? A.el('span', 'sbui-dtl-tl-meta', metaParts.join(' · ')) : null,
            ]));
            if (it.detail) body.appendChild(A.el('div', 'sbui-dtl-tl-detail', it.detail));
            row.appendChild(body);
            list.appendChild(row);
        }
        box.appendChild(list);
        return box;
    }

    function withdrawVersionDialog(versionId, c) {
        A.assertCurrent(c);
        const form = A.dialog('撤回当前确认提交', [
            { name: 'reason', label: '撤回原因', type: 'textarea', required: true, max: 500, full: true, placeholder: '说明撤回调整的原因，撤回后可建立新版草稿重新发起确认。' },
        ], async (v, cc) => {
            try { await A.request('/package-versions/' + versionId + '/withdraw', { method: 'POST', body: { reason: v.reason } }, cc); } catch (err) { if (await reloadOnConflict(err, cc)) return; throw err; }
            await A.renderThenNotice(cc, '已撤回本次提交，请调整材料或计划后重新发起确认。');
        }, '确认撤回', c);
        form.prepend(A.hint('撤回后本版本待确认任务将置为已失效，已确认记录仍保留留痕。'));
    }

    function reissueTaskDialog(taskId, revisionId, who, c) {
        A.assertCurrent(c);
        const form = A.dialog('改发确认任务 · ' + (who || '当前确认方'), [
            { name: 'reason', label: '改发说明', type: 'textarea', required: true, max: 500, full: true, placeholder: '说明针对异议的调整或人员变动情况，改发后对方须重新阅读确认。' },
        ], async (v, cc) => {
            try { await A.request('/confirm-tasks/' + taskId + '/reissue', { method: 'POST', body: { reason: v.reason, revision_id: revisionId } }, cc); } catch (err) { if (await reloadOnConflict(err, cc)) return; throw err; }
            await A.renderThenNotice(cc, '已改发确认任务给当前具备资格的确认人。');
        }, '确认改发', c);
        form.prepend(A.hint('改发会保留旧修订记录并生成新修订，发给该方当前生效确认人。'));
    }

    function inlineConfirmBody(taskData, detail, c, contentNode) {
        const allowed = taskData.allowed_decisions || [];
        // FB-2b LOW-12：与独立确认页（sysbuild-confirm.js:65）一致——服务端没给某个允许决定的声明原文就报「确认选项不完整」，不用兜底文案、不提交 undefined
        if (!allowed.length || allowed.some((d) => !decisionLabels[d] || !taskData.checkbox_texts || !taskData.checkbox_texts[d])) throw new Error('确认选项不完整，请刷新后重试');
        const proxy = taskData.actions?.decide_mode === 'admin';
        const reqName = cleanRoleName(taskData.revision?.required_name) || '确认人';
        const roleLabel = taskData.revision?.direct_assignment_role || '';
        const partyName = taskData.task?.party_name || '';
        const panel = A.el('div', 'sbui-dtl-confirm-box' + (proxy ? ' is-proxy' : ''));

        panel.appendChild(A.append(A.el('div', 'sbui-dtl-confirm-head'), [
            A.append(A.el('div', 'sbui-ug-head-left'), [
                A.badge(proxy ? '管理员代办确认' : '待我确认', 'amber'),
                A.el('h3', '', proxy ? '代「' + reqName + '」核对并确认' : '请核对以下内容并作出确认'),
            ]),
            partyName ? A.el('span', 'sbui-muted', partyName + (roleLabel ? ' · ' + roleLabel : '')) : null,
        ]));
        if (proxy) {
            panel.appendChild(A.el('div', 'sbui-proxy-banner', '管理员代办模式：提交后系统记录操作人为你，并永久标记为「管理员代办」。'));
        }

        // 待确认内容：与独立确认页同一个渲染（正文、节点计划、引用材料正文、冻结附件），用户勾选声明前完整看到本次确认内容。
        if (contentNode) panel.appendChild(contentNode);

        // 原地决定表单：默认选中「确认认可」，支持一键切换「提出异议 / 不认可」
        let currentDecision = allowed.includes('confirm') ? 'confirm' : (allowed[0] || '');
        const tabs = A.el('div', 'sbui-dtl-decision-tabs');
        const tabBtns = new Map();
        const reasonWrap = A.el('label', 'sbui-dtl-reason-wrap');
        const reasonInput = A.el('textarea');
        reasonInput.rows = 3;
        reasonInput.maxLength = 500;
        reasonInput.placeholder = '请写明异议或不认可的具体内容与依据（必填，至多 500 字）…';
        reasonWrap.appendChild(A.el('span', 'sbui-label', '异议 / 不认可依据（必填）'));
        reasonWrap.appendChild(reasonInput);

        const checkLabel = A.el('label', 'sbui-dtl-check');
        const checkInput = A.el('input');
        checkInput.type = 'checkbox';
        const checkText = A.el('span', '', '');
        checkLabel.appendChild(checkInput);
        checkLabel.appendChild(checkText);

        const errLine = A.el('div', 'sbui-error');
        const submitBtn = A.el('button', 'sbui-btn primary', '确认认可');
        submitBtn.type = 'button';

        let submitting = false;
        let expired = false; // 409 之后：这份表单已过期，不再允许提交
        const syncState = () => {
            for (const [d, btn] of tabBtns.entries()) {
                btn.className = 'sbui-dtl-dtab' + (currentDecision === d ? ' is-active is-' + d : '');
            }
            // F3：三种决定都先勾选各自的声明（文字取服务端 checkbox_texts[决定]）；异议 / 不认可另须填原因。
            const needsReason = currentDecision !== 'confirm';
            const needsCheck = !!currentDecision;
            reasonWrap.hidden = !needsReason;
            checkLabel.hidden = !needsCheck;
            if (needsCheck) {
                checkText.textContent = taskData.checkbox_texts[currentDecision]; // 上面已核对每个允许决定都有声明原文
            }
            submitBtn.textContent = proxy
                ? ('代办提交：' + (decisionLabels[currentDecision] || '确认'))
                : (decisionLabels[currentDecision] || '确认认可');
            submitBtn.className = 'sbui-btn ' + (currentDecision === 'confirm' ? 'primary' : 'danger');
            // FB-2e F4：「提交中」「已过期（409 之后）」也算进禁用条件，切换页签 / 改勾选 / 改原因都不会把按钮重新放开
            submitBtn.disabled = submitting || expired || !currentDecision || (needsCheck && !checkInput.checked) || (needsReason && !reasonInput.value.trim());
        };
        // FB-2e F4（308 M1）：请求期间锁住决定页签、声明勾选、原因输入，并挂共用抽屉的忙标记（sysbuild-ui.js drawerBusy 认抽屉内的 [data-submitting="true"]，
        //   抽屉遮罩 / 关闭按钮 / Esc / 地址变化都据它拦下，不会在请求飞行中被关掉而丢掉结果）。409 之后清掉忙标记（允许离开），表单保持不可提交、三类输入保持锁定；普通失败恢复可编辑。
        const lockInputs = (locked) => {
            for (const b of tabBtns.values()) b.disabled = locked;
            checkInput.disabled = locked;
            reasonInput.disabled = locked;
        };

        for (const d of allowed) {
            const b = A.el('button', 'sbui-dtl-dtab', d === 'confirm' ? '✓ 确认认可' : (decisionLabels[d] || d));
            b.type = 'button';
            b.addEventListener('click', () => {
                if (submitting || expired || currentDecision === d) return;
                currentDecision = d;
                checkInput.checked = false;
                errLine.textContent = '';
                syncState();
            });
            tabBtns.set(d, b);
            tabs.appendChild(b);
        }
        checkInput.addEventListener('change', () => { errLine.textContent = ''; syncState(); });
        reasonInput.addEventListener('input', () => { errLine.textContent = ''; syncState(); });

        // F1（前端预筛 H-1）：原来把按钮事件包进 A.perform(c, fn)，而 A.perform 的签名是 (按钮, 路径, 请求体, 方法)，回调从不执行，确认请求根本没发出。
        //   这里直接发 decide 请求：忙锁防连点；每个 await 后核视图令牌；签字类请求带用户所看的修订与对象版本，并带该决定的声明原文。
        submitBtn.addEventListener('click', async () => {
            if (submitting || expired) return;
            const decision = currentDecision;
            const needsReason = decision !== 'confirm';
            const reasonVal = reasonInput.value.trim();
            if (!checkInput.checked) { errLine.textContent = '请先勾选确认声明'; return; }
            if (needsReason && !reasonVal) { errLine.textContent = '提出异议或不认可时必须填写原因依据'; return; }
            submitting = true;
            submitBtn.dataset.submitting = 'true';
            lockInputs(true);
            syncState();
            errLine.textContent = '';
            try {
                A.assertCurrent(c);
                const res = await A.request('/confirm-tasks/' + taskData.task.id + '/decide', {
                    method: 'POST',
                    body: {
                        revision_id: taskData.revision.id,
                        object_version_id: taskData.task.object_version_id,
                        decision,
                        checkbox_text: taskData.checkbox_texts[decision],
                        reason: needsReason ? reasonVal : null,
                    },
                }, c);
                await A.renderThenNotice(c, res.effective === true ? '已完成确认，各方均已通过，本项确认已生效。'
                    : decision === 'confirm' ? '已提交确认认可，等待其余确认方表态。' : '已记录确认结果，可在该修订详情手动告知 PM。');
            } catch (err) {
                if (err && (err.stale || err.name === 'AbortError') || !A.valid(c)) return;
                if (err && err.status === 409) {
                    // FB-2b LOW-13：与独立确认页（sysbuild-confirm.js:78）对齐——任务版本或资格已变化，本次决定未提交；这份表单已过期，不再允许重复提交，提示重新展开核对
                    // FB-2c A-LOW-6：固定句之后追加服务端给的具体原因（例如「已有人先于你处理」），不只给泛化句
                    // FB-2d LOW-3：A.errorText 恒返回非空（服务端没给原因时落到 err.message「请求失败（409）」），所以按服务端确实给了 message / error 才追加，不靠 errorText 是否为空判断
                    const serverReason = err.body && (err.body.message || err.body.error);
                    errLine.textContent = '本次决定未提交。任务版本或资格已变化，请刷新页面后重新展开核对再决定。' + (serverReason ? '\n' + A.errorText(err) : '');
                    expired = true;
                    submitting = false;
                    delete submitBtn.dataset.submitting; // 允许离开；输入保持锁定、提交保持禁用（lockInputs 不放开，syncState 含 expired）
                    syncState();
                    return;
                }
                errLine.textContent = A.errorText(err);
                submitting = false;
                delete submitBtn.dataset.submitting;
                lockInputs(false);
                syncState();
            }
        });

        syncState();
        const footRow = A.append(A.el('div', 'sbui-dtl-confirm-foot'), [
            submitBtn,
            A.link('在独立确认页打开', { task: taskData.task.id, revision_id: taskData.revision.id }),
        ]);
        A.append(panel, [tabs, reasonWrap, checkLabel, errLine, footRow]);
        return panel;
    }

    function renderSignersList(tasks, detail, opts, pendingVer, c) {
        const list = A.el('div', 'sbui-ug-signers');
        // F11：改发按钮由调用方按「服务端对该版本给的维护权限（版本详情 actions.withdraw）」传入，不再用身份推算
        const canReissue = opts.canReissue === true;
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const devParties = (detail.parties || []).filter((p) => p.side === 'dev');
        const missingConfirmers = [];

        if (tasks.length > 0) {
            for (const t of tasks) {
                const isDev = t.party_side === 'dev';
                const name = cleanRoleName(t.required_name) || '待指定';
                const roleLabel = opts.dual
                    ? (isDev ? '开发方负责人' : '需求方负责人')
                    : opts.signerRoleLabel;
                const rowCls = 'sbui-ug-signer'
                    + (t.status === 'confirmed' ? ' is-confirmed'
                        : (t.status === 'objected' || t.status === 'rejected') ? ' is-objected'
                            : t.can_decide ? ' is-me' : '');
                const bNode = t.status === 'confirmed' ? A.badge('✓ 已确认', 'green')
                    : t.status === 'objected' ? A.badge('有异议', 'red')
                        : t.status === 'rejected' ? A.badge('不认可', 'red')
                            : t.status === 'pending' ? A.badge(t.can_decide ? '待我确认' : '待确认', t.can_decide ? 'amber' : 'blue')
                                : A.badge(taskStateLabels[t.status] || t.status, 'neutral');
                const row = A.el('div', rowCls);
                row.appendChild(A.append(A.el('div', 'sbui-ug-signer-top'), [
                    A.append(A.el('div', 'sbui-ug-signer-who'), [
                        A.avatar(name, isDev ? 'dev' : ''),
                        A.append(A.el('div', 'sbui-ug-signer-meta'), [
                            A.el('span', 'sbui-ug-signer-name', name + (t.by_admin_proxy ? '（管理员代办）' : '')),
                            A.el('span', 'sbui-ug-signer-dept', (t.party_name || (isDev ? '开发方' : '需求部门')) + ' · ' + roleLabel),
                        ]),
                    ]),
                    bNode,
                ]));
                if (t.status === 'confirmed' && t.decided_at) {
                    const who = t.by_admin_proxy && t.actor_name ? '（由 ' + cleanRoleName(t.actor_name) + ' 代办）' : '';
                    row.appendChild(A.el('div', 'sbui-ug-signer-detail', '确认时间：' + fmtMin(t.decided_at) + who));
                } else if ((t.status === 'objected' || t.status === 'rejected') && t.reason) {
                    row.appendChild(A.append(A.el('div', 'sbui-ug-objection'), [
                        A.el('strong', '', t.status === 'rejected' ? '不认可依据：' : '异议依据：'),
                        A.el('span', '', t.reason),
                    ]));
                }
                if (pendingVer && canReissue && ['objected', 'rejected', 'invalid'].includes(t.status)) {
                    const reBtn = A.command('改发给当前确认人', (cc) => reissueTaskDialog(t.task_id, t.revision_id, name, cc), '', c);
                    reBtn.classList.add('sbui-btn-xs');
                    row.appendChild(A.append(A.el('div', 'sbui-ug-signer-actions'), [reBtn]));
                }
                if (t.task_id && t.revision_id) row.appendChild(A.link('查看本次确认及通知', {task:t.task_id,revision_id:t.revision_id}));
                list.appendChild(row);
            }
        } else {
            for (const p of demandParties) {
                const person = p[opts.signerField];
                const name = cleanRoleName(person?.name);
                if (!name) missingConfirmers.push(p.name + opts.signerRoleLabel);
                const row = A.el('div', 'sbui-ug-signer' + (!name ? ' is-miss' : ''));
                row.appendChild(A.append(A.el('div', 'sbui-ug-signer-top'), [
                    A.append(A.el('div', 'sbui-ug-signer-who'), [
                        A.avatar(name || '?'),
                        A.append(A.el('div', 'sbui-ug-signer-meta'), [
                            A.el('span', 'sbui-ug-signer-name', name || '尚未指定' + opts.signerRoleLabel),
                            A.el('span', 'sbui-ug-signer-dept', p.name + ' · ' + opts.signerRoleLabel),
                        ]),
                    ]),
                    name ? A.badge('待发起', 'neutral') : A.badge('缺确认人', 'red'),
                ]));
                if (!name) row.appendChild(A.row(A.link('去成员页配置 →', { project: detail.project.id, tab: 'members' })));
                list.appendChild(row);
            }
            if (!demandParties.length) {
                missingConfirmers.push('需求部门');
                list.appendChild(A.hint('尚未配置需求部门，请先在「成员」页配置。'));
            }
            if (opts.dual) {
                if (!devParties.length) {
                    missingConfirmers.push('开发方负责人');
                    const missRow = A.el('div', 'sbui-ug-signer is-miss');
                    missRow.appendChild(A.append(A.el('div', 'sbui-ug-signer-top'), [
                        A.el('span', 'sbui-ug-signer-name', '尚未配置开发方负责人'),
                        A.badge('缺确认人', 'red'),
                    ]));
                    missRow.appendChild(A.row(
                        A.el('span', 'sbui-muted', '发起双确认前必须配置开发方负责人'),
                        A.link('去成员页配置 →', { project: detail.project.id, tab: 'members' })
                    ));
                    list.appendChild(missRow);
                } else {
                    for (const dp of devParties) {
                        const name = cleanRoleName(dp.delegate?.name);
                        if (!name) missingConfirmers.push(dp.name + '负责人');
                        const row = A.el('div', 'sbui-ug-signer' + (!name ? ' is-miss' : ''));
                        row.appendChild(A.append(A.el('div', 'sbui-ug-signer-top'), [
                            A.append(A.el('div', 'sbui-ug-signer-who'), [
                                A.avatar(name || '?', 'dev'),
                                A.append(A.el('div', 'sbui-ug-signer-meta'), [
                                    A.el('span', 'sbui-ug-signer-name', name || '尚未指定开发方负责人'),
                                    A.el('span', 'sbui-ug-signer-dept', dp.name + ' · 开发方负责人'),
                                ]),
                            ]),
                            name ? A.badge('待发起', 'neutral') : A.badge('缺确认人', 'red'),
                        ]));
                        if (!name) row.appendChild(A.row(A.link('去成员页指定负责人 →', { project: detail.project.id, tab: 'members' })));
                        list.appendChild(row);
                    }
                }
            }
        }
        return { list, missingConfirmers };
    }

    function appendPackageTimeline(entries, pkg, typeTitle) {
        if (!pkg || !Array.isArray(pkg.versions)) return;
        for (const v of pkg.versions) {
            const vTag = pkg.versions.length > 1 ? '（第 ' + v.version_no + ' 版）' : '';
            if (v.submitted_at) {
                entries.push({ at: v.submitted_at, order: 40, tone: 'info', title: '发起' + typeTitle + vTag, actor: v.submitted_by || '' });
            } else if (v.status === 'draft' && v.created_at) {
                entries.push({ at: v.created_at, order: 35, tone: 'info', title: '建立' + typeTitle + '草稿' + vTag });
            }
            if (Array.isArray(v.tasks)) {
                for (const t of v.tasks) {
                    if (!t.decided_at) continue;
                    const sideTag = t.party_side === 'dev' ? '开发方' : '需求方';
                    const who = cleanRoleName(t.required_name) || (t.party_name || sideTag);
                    const proxyNote = t.by_admin_proxy && t.actor_name ? '由 ' + cleanRoleName(t.actor_name) + ' 管理员代办' : '';
                    if (t.decision === 'confirm') {
                        entries.push({ at: t.decided_at, order: 50, tone: 'done', title: who + ' 确认认可' + vTag, actor: t.party_name || '', detail: proxyNote });
                    } else if (t.decision === 'object' || t.decision === 'reject') {
                        entries.push({
                            at: t.decided_at, order: 50, tone: 'err',
                            title: who + ' ' + (decisionLabels[t.decision] || '提出异议') + vTag,
                            actor: t.party_name || '',
                            detail: [t.reason || '', proxyNote].filter(Boolean).join(' · '),
                        });
                    }
                }
            }
            if (v.withdrawn_at) {
                entries.push({ at: v.withdrawn_at, order: 55, tone: 'warn', title: '撤回' + typeTitle + vTag, actor: v.withdrawn_by || '', detail: v.withdrawn_reason || '' });
            }
            if (v.effective_at) {
                entries.push({ at: v.effective_at, order: 60, tone: 'done', title: typeTitle + '全部通过并生效' + vTag });
            }
        }
    }

    function rawRequirementsForm(detail, node, rawReq, c) {
        A.assertCurrent(c);
        const latest = rawReq?.latest_version || null;
        const defs = [
            { name: 'body', label: '业务诉求简述', type: 'textarea', max: 12000, full: true, value: latest?.body || '', placeholder: '简述核心业务痛点、希望解决的问题与期望交付目标（正文或附件至少一项）。' },
            { name: 'files', label: '原始需求附件（Word / PDF / 截图，支持多文件）', type: 'file', multiple: true, full: true, hint: '作为业务原始诉求溯源留底；PM 确认收悉后将据此整理完整需求文档。' },
        ];
        const form = A.dialog(latest ? '重新上传原始需求说明' : '上传原始需求说明', defs, async (v, cc) => {
            const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
            const bodyText = (v.body || '').trim() || null;
            if (!bodyText && !attachment_ids.length) throw new Error('请填写业务诉求简述或上传至少一份附件');
            await A.request('/nodes/' + node.id + '/materials/raw-requirements/versions', {
                method: 'POST',
                body: { body: bodyText, attachment_ids, ref_attachment_ids: [] },
            }, cc);
            await A.renderThenNotice(cc, '已上传原始需求说明，等待 PM 确认收悉并整理完整需求文档。');
        }, '上传原始需求说明', c);
        form.prepend(A.hint('原始需求说明只追加不覆盖，作为后续需求溯源依据永久留存。'));
    }

    function returnRawRequirementsDialog(node, c, versionId) {
        A.assertCurrent(c);
        const form = A.dialog('退回原始需求 · 写明补充要求', [
            { name: 'reason', label: '疑问 / 需补充说明（10–500 字）', type: 'textarea', required: true, max: 500, full: true, placeholder: '请说明原始需求中不明确或缺失的部分，需求方补充后可重新上传…' },
        ], async (v, cc) => {
            const reason = (v.reason || '').trim();
            if (Array.from(reason).length < 10) throw new Error('退回补充说明至少需要 10 个字');
            try { await A.request('/nodes/' + node.id + '/materials/raw-requirements/return', { method: 'POST', body: { reason, version_id: versionId } }, cc); } catch (err) { if (await reloadOnConflict(err, cc)) return; throw err; }
            await A.renderThenNotice(cc, '已退回原始需求说明，请需求方补充后重新上传。');
        }, '确认退回补充', c);
        form.prepend(A.hint('退回记录会记入过程时间记录；需求方重新上传后状态将自动重置为待 PM 确认。'));
    }

    function makeCardClickable(panel, drawerParams) {
        panel.classList.add('is-clickable');
        panel.addEventListener('click', (ev) => {
            if (ev.target.closest('a, button, input, select, textarea, summary, details')) return;
            A.navigate(drawerParams);
        });
    }

    // ── 阶段页紧凑必做卡片（与全系统必做卡片统一风格，点击打开抽屉）──
    function compactGateCard(cfg, detail, node, matCard, confCard, data, packageData, c) {
        const pkg = (packageData.packages || []).find((item) => item.type === confCard.key && item.batch_id === confCard.batch_id);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || draftVer || null;
        const isDone = !!effective && !pending;
        const tasks = Array.isArray(activeVer?.tasks) ? activeVer.tasks : [];
        const myDecidable = tasks.filter((t) => t.can_decide === true);
        const hasObjection = !!pending && tasks.some((t) => t.status === 'objected' || t.status === 'rejected');
        const confirmedCount = tasks.length ? tasks.filter((t) => t.status === 'confirmed').length : (isDone ? Math.max(1, (effective?.confirmers || []).length) : 0);
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const totalCount = tasks.length || Math.max(1, demandParties.length);
        const pmTag = rolePair('PM', detail.project?.pm_name);
        const signerTag = rolePair(cfg.signerRoleLabel, demandParties.map((p) => p[cfg.signerField]?.name));
        // F11：「我能不能办」按服务端动作标志（材料卡 actions.upload / 内容包 actions.new_version）判，只决定提示文案与入口措辞，不推算身份
        const canAct = matCard.actions?.upload === true
            || (pkg ? pkg.actions?.new_version === true : (packageData.actions?.create_package_types || []).includes(confCard.key));
        const material = (data.materials || []).find((item) => item.id === matCard.material_id);
        const latestMat = material?.versions?.length ? material.versions[material.versions.length - 1] : null;
        const drawerParams = { project: detail.project.id, tab: 'plan', node: node.id, card: matCard.key };

        const isInit = cfg.confirmKey === 'initiation';
        let badge;
        if (isDone) badge = A.badge('✓ 已完成', 'green');
        else if (myDecidable.length) badge = A.badge(myDecidable[0].decide_mode === 'admin' ? '可代办确认' : '待我确认', 'amber');
        else if (hasObjection) badge = A.badge('有异议 · 待调整', 'red');
        else if (pending) badge = A.badge(isInit ? '待需求方领导确认' : (totalCount > 1 ? '待确认 ' + confirmedCount + '/' + totalCount : '待确认'), 'blue');
        else if (matCard.complete || draftVer) badge = A.badge(isInit ? '待发送立项通知' : '待发起确认', 'amber');
        else badge = A.badge(isInit ? '待新建立项依据' : ('待准备' + cfg.matShort), 'amber');

        const content = [
            A.row(badge, activeVer && activeVer.version_no > 1 ? A.badge('第 ' + activeVer.version_no + ' 版', 'neutral') : null),
            A.append(A.el('div', 'sbui-card-owner'), [A.el('span', '', '发起 · ' + pmTag), A.el('span', '', '确认 · ' + signerTag)]),
        ];

        if (isDone) {
            const cNames = (effective.confirmers || []).map((item) => {
                const clean = cleanRoleName(item && item.name);
                return clean ? (item.by_admin_proxy ? clean + '（代办）' : clean) : null;
            }).filter(Boolean);
            const basisText = docsHeadline(effective.documents, effective.no_written_basis, '');
            const lines = [A.el('span', 'sbui-done-receipt-main', confirmReceipts[confCard.key] || '本项确认已完成')];
            if (basisText) lines.push(A.el('span', 'sbui-muted', cfg.matShort + '：' + basisText));
            if (cNames.length) lines.push(A.el('span', 'sbui-muted', '确认人：' + cNames.join('、')));
            if (effective.effective_at) lines.push(A.el('span', 'sbui-muted', '生效时间：' + fmtMin(effective.effective_at)));
            content.push(A.append(A.el('div', 'sbui-done-receipt'), lines));
        } else if (pending) {
            const basisText = docsHeadline(pending.documents, pending.no_written_basis, '已提交待确认');
            const waiting = tasks.filter((t) => t.status === 'pending').map((t) => cleanRoleName(t.required_name)).filter(Boolean);
            const lines = [A.el('span', 'sbui-material-summary-title', basisText)];
            // F4：已生效版本之后又发起了新版本时，两者并列——「已生效 vN（当前依据）」继续有效，「vM 待确认」尚未批准，不能顶替当前依据。
            if (effective) {
                lines.unshift(A.el('span', 'sbui-current-basis', '已生效 v' + effective.version_no + '（当前依据）' + (effective.effective_at ? ' · ' + fmtMin(effective.effective_at) : '')));
                lines.push(A.el('span', 'sbui-muted sbui-pending-notice', 'v' + pending.version_no + ' 待确认，尚未生效，批准前仍以 v' + effective.version_no + ' 为准'));
            }
            if (myDecidable.length) lines.push(A.el('span', 'sbui-muted', myDecidable[0].decide_mode === 'admin' ? '点击卡片可代办核对并确认' : '点击卡片即可核对内容并确认认可'));
            else if (hasObjection) lines.push(A.el('span', 'sbui-muted', '有确认方提出异议，点开详情查看依据'));
            else if (waiting.length) lines.push(A.el('span', 'sbui-muted', '等待' + cfg.signerRoleLabel + '确认：' + waiting.join('、')));
            content.push(A.append(A.el('div', 'sbui-material-summary'), lines));
        } else {
            const basisText = latestMat
                ? docsHeadline(latestMat.attachments, false, latestMat.body ? '已填文字说明' : '已上传材料')
                : '';
            if (basisText) {
                content.push(A.append(A.el('div', 'sbui-material-summary'), [
                    A.el('span', 'sbui-material-summary-title', basisText),
                    A.el('span', 'sbui-muted', isInit
                        ? (canAct ? '点开卡片查看人员并发送通知' : '等待 ' + pmTag + ' 发送立项通知')
                        : (canAct ? '点开卡片即可发起确认' : '等待 ' + pmTag + ' 发起确认')),
                ]));
            } else {
                content.push(A.hint(isInit
                    ? (canAct ? '点击卡片新建立项依据（须上传书面附件），完成后发送通知。' : '等待 ' + pmTag + ' 新建立项依据并发送通知。')
                    : (canAct ? '点击卡片上传'+ cfg.matShort + '并发起确认。' : '等待 ' + pmTag + ' 准备' + cfg.matShort + '并发起确认。')));
            }
        }

        // S1 预筛 M5：立项卡主动显示服务端给的「现在不能发起」原因（confCard.submit_block，block_code 稳定），不等点了发送才报错
        if (isInit && !isDone && !pending && confCard.submit_block && confCard.submit_block.message) {
            const blocked = A.el('div', 'sbui-error sbui-init-block', '暂不能发起立项确认：' + confCard.submit_block.message);
            if (confCard.submit_block.block_code) blocked.dataset.blockCode = confCard.submit_block.block_code;
            content.push(blocked);
        }
        const cardActions = A.el('div', 'sbui-card-actions');
        if (myDecidable.length) {
            cardActions.appendChild(A.link(myDecidable[0].decide_mode === 'admin' ? '代办确认 →' : '去确认 →', drawerParams, 'primary'));
        } else if (!isDone && canAct) {
            const pmLabel = hasObjection ? '处理异议 →' : pending ? '查看进度与已读' : (isInit ? (matCard.complete ? '发送立项通知 →' : '新建立项依据 →') : '去处理 →');
            cardActions.appendChild(A.link(pmLabel, drawerParams, hasObjection || !pending ? 'primary' : ''));
        } else {
            cardActions.appendChild(A.link(isDone ? '查看记录与时间' : '查看详情', drawerParams));
        }
        content.push(cardActions);

        const panel = A.panel(cfg.title, content, A.link('查看卡片', drawerParams));
        panel.classList.add('sbui-stage-card');
        if (isDone) panel.classList.add('is-done');
        else if (myDecidable.length) panel.classList.add('is-my-turn');
        else if (hasObjection) panel.classList.add('is-objected');
        else if (pending) panel.classList.add('is-pending');
        else panel.classList.add('is-todo');
        makeCardClickable(panel, drawerParams);
        return panel;
    }

    function compactRequirementsDocCard(detail, node, reqCard, data, packageData, c) {
        const pkg = (packageData.packages || []).find((item) => item.type === 'overall' && item.batch_id === null);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const isDone = !!effective && !pending;
        const rawReq = reqCard.raw_requirements || { latest_version: null, review: null, actions: {} };
        const rawLatest = rawReq.latest_version || null;
        const rawReview = rawReq.review || null;
        const rawActions = rawReq.actions || {};
        const fullMat = (data.materials || []).find((m) => m.id === reqCard.material_id);
        const fullLatest = fullMat?.versions?.length ? fullMat.versions[fullMat.versions.length - 1] : null;
        const fullReady = reqCard.complete === true;
        const pmTag = rolePair('PM', detail.project?.pm_name);
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly;
        const drawerParams = { project: detail.project.id, tab: 'plan', node: node.id, card: reqCard.key };

        let badge;
        let myTurn = false;
        let hasErr = false;
        if (isDone) {
            badge = A.badge('✓ 已完成', 'green');
        } else if (pending) {
            badge = A.badge('待双确认', 'blue');
        } else if (fullReady) {
            badge = A.badge('文档已齐备', 'green');
        } else if (rawReview?.status === 'returned') {
            hasErr = true;
            myTurn = rawActions.upload === true && !isPmSide;
            badge = A.badge(myTurn ? '待我补充原始需求' : '原始需求已退回', 'red');
        } else if (rawReview?.status === 'acked') {
            myTurn = reqCard.actions?.upload === true;
            badge = A.badge(myTurn ? '待我传完整文档' : '待 PM 传完整文档', 'amber');
        } else if (rawLatest) {
            myTurn = rawActions.ack === true;
            badge = A.badge(myTurn ? '待我确认原始需求' : '待 PM 确认原始需求', myTurn ? 'amber' : 'blue');
        } else {
            myTurn = rawActions.upload === true && !isPmSide;
            badge = A.badge(myTurn ? '待我上传原始需求' : '待传原始需求', 'amber');
        }

        const rawStatusText = rawLatest
            ? (rawReview?.status === 'acked' ? '✓ 已收悉（v' + rawLatest.version_no + '）'
                : rawReview?.status === 'returned' ? '已退回补充（v' + rawLatest.version_no + '）'
                    : '已上传（v' + rawLatest.version_no + ' · 待 PM 确认）')
            : '未上传';
        const fullStatusText = isDone || pending
            ? docsHeadline((pending || effective).documents, false, '已关联冻结文档')
            : fullLatest
                ? docsHeadline(fullLatest.attachments, false, '已上传 v' + fullLatest.version_no)
                : '未上传';

        const summaryBox = A.append(A.el('div', 'sbui-material-summary' + (isDone || fullReady ? ' is-done' : '')), [
            A.el('span', 'sbui-muted', '① 原始需求：' + rawStatusText),
            A.el('span', 'sbui-material-summary-title', '② 完整文档：' + fullStatusText),
        ]);

        const cardActions = A.el('div', 'sbui-card-actions');
        if (isDone) {
            cardActions.appendChild(A.link('查看文档与时间', drawerParams));
        } else if (rawActions.ack === true && !fullReady) {
            cardActions.appendChild(A.link('去确认原始需求 →', drawerParams, 'primary'));
        } else if (rawActions.upload === true && !isPmSide && (!rawLatest || rawReview?.status === 'returned')) {
            cardActions.appendChild(A.link(rawReview?.status === 'returned' ? '去补充原始需求 →' : '去上传原始需求 →', drawerParams, 'primary'));
        } else if (reqCard.actions?.upload && !fullReady && !pending) {
            cardActions.appendChild(A.link('去处理需求文档 →', drawerParams, rawReview?.status === 'acked' ? 'primary' : ''));
        } else {
            cardActions.appendChild(A.link('查看详情', drawerParams));
        }

        const content = [
            A.row(badge),
            A.append(A.el('div', 'sbui-card-owner'), [A.el('span', '', '原始需求 · 需求方'), A.el('span', '', '完整文档 · ' + pmTag)]),
            summaryBox,
            cardActions,
        ];
        const panel = A.panel('需求文档', content, A.link('查看卡片', drawerParams));
        panel.classList.add('sbui-stage-card');
        if (isDone) panel.classList.add('is-done');
        else if (hasErr) panel.classList.add('is-objected');
        else if (myTurn) panel.classList.add('is-my-turn');
        else if (pending) panel.classList.add('is-pending');
        else panel.classList.add('is-todo');
        makeCardClickable(panel, drawerParams);
        return panel;
    }

    function compactPlanConfirmCard(detail, node, reqCard, planCard, packageData, c) {
        const pkg = (packageData.packages || []).find((item) => item.type === 'overall' && item.batch_id === null);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || draftVer || null;
        const isDone = !!effective && !pending;
        const tasks = Array.isArray(activeVer?.tasks) ? activeVer.tasks : [];
        const myDecidable = tasks.filter((t) => t.can_decide === true);
        const hasObjection = !!pending && tasks.some((t) => t.status === 'objected' || t.status === 'rejected');
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const devParties = (detail.parties || []).filter((p) => p.side === 'dev');
        const confirmedCount = tasks.length ? tasks.filter((t) => t.status === 'confirmed').length : (isDone ? Math.max(1, (effective?.confirmers || []).length) : 0);
        const totalExpected = tasks.length || Math.max(2, demandParties.length + Math.max(1, devParties.length));
        const pmTag = rolePair('PM', detail.project?.pm_name);
        // F11：入口措辞按服务端动作标志（内容包 actions.new_version / 需求文档 actions.upload），不用身份推算
        const canAct = reqCard?.actions?.upload === true || (pkg ? pkg.actions?.new_version === true : (packageData.actions?.create_package_types || []).includes('overall'));
        const drawerParams = { project: detail.project.id, tab: 'plan', node: node.id, card: planCard.key };

        let badge;
        if (isDone) badge = A.badge('✓ 已完成', 'green');
        else if (myDecidable.length) badge = A.badge(myDecidable[0].decide_mode === 'admin' ? '可代办确认' : '待我确认', 'amber');
        else if (hasObjection) badge = A.badge('有异议 · 待调整', 'red');
        else if (pending) badge = A.badge('待双确认 ' + confirmedCount + '/' + totalExpected, 'blue');
        else if (planCard.complete) badge = A.badge('周期已设 · 待发起', 'amber');
        else badge = A.badge('待设开发周期', 'amber');

        const content = [
            A.row(badge, activeVer && activeVer.version_no > 1 ? A.badge('第 ' + activeVer.version_no + ' 版', 'neutral') : null),
            A.append(A.el('div', 'sbui-card-owner'), [
                A.el('span', '', '排期与发起 · ' + pmTag),
                A.el('span', '', '双确认 · 需求方 & 开发方负责人'),
            ]),
        ];

        const reqNodes = planCard.required_plan_nodes || [];
        if (reqNodes.length) {
            const pList = A.el('div', 'sbui-plan-summary');
            for (const rn of reqNodes) {
                const ok = !!(rn.planned_start && rn.planned_end);
                pList.appendChild(A.append(A.el('div', 'sbui-plan-summary-row' + (ok ? ' done' : ' missing')), [
                    A.el('span', 'sbui-plan-summary-name', (ok ? '✓ ' : '○ ') + rn.name),
                    A.el('span', 'sbui-muted', ok ? rn.planned_start + ' → ' + rn.planned_end : '未设置'),
                ]));
            }
            content.push(pList);
        }

        if (isDone) {
            const cNames = (effective.confirmers || []).map((item) => {
                const clean = cleanRoleName(item && item.name);
                return clean ? (item.by_admin_proxy ? clean + '（代办）' : clean) : null;
            }).filter(Boolean);
            const lines = [A.el('span', 'sbui-done-receipt-main', '✓ 已锁定需求文档与原定计划')];
            if (cNames.length) lines.push(A.el('span', 'sbui-muted', '确认人：' + cNames.join('、')));
            if (effective.effective_at) lines.push(A.el('span', 'sbui-muted', '生效时间：' + fmtMin(effective.effective_at)));
            content.push(A.append(A.el('div', 'sbui-done-receipt'), lines));
        } else if (pending) {
            const waiting = tasks.filter((t) => t.status === 'pending').map((t) => (t.party_side === 'dev' ? '开发方 ' : '需求方 ') + (cleanRoleName(t.required_name) || '')).filter(Boolean);
            // FB-2b M-3 / F4：已生效版本之后又发起了新版本——并列显示「已生效 vN（当前依据）」与「vM 待确认」，批准前仍以已生效版为准
            if (effective) {
                content.push(A.append(A.el('div', 'sbui-material-summary'), [
                    A.el('span', 'sbui-current-basis', '已生效 v' + effective.version_no + '（当前依据）' + (effective.effective_at ? ' · ' + fmtMin(effective.effective_at) : '')),
                    A.el('span', 'sbui-muted sbui-pending-notice', 'v' + pending.version_no + ' 待确认，尚未生效，批准前仍以 v' + effective.version_no + ' 为准'),
                ]));
            }
            content.push(A.hint(myDecidable.length
                ? (myDecidable[0].decide_mode === 'admin' ? '点开卡片可代办核对需求与计划并确认。' : '点开卡片即可查看需求文档与排期并确认认可。')
                : hasObjection
                    ? '有确认方提出异议，点开卡片查看异议依据并处理。'
                    : '等待确认：' + (waiting.join('、') || '各方负责人')));
        } else {
            const lack = [];
            if (!reqCard?.complete) lack.push('完整需求文档');
            if (!planCard.complete) lack.push('开发周期');
            // FB-2b 5（Q6 单一负责人口径）：开发方只有一名负责人（responsible_user_id），后端把他同时落成任职（owner）与授权（delegate）——
            //   membership-people.js:78-91（readParty：leaderId = representativeId = responsible_user_id）、:123-128（换人）；身份判定 rules.js:187 / :196 两处都按这一个人取。
            //   所以开发方参与方视图的 delegate 就是该负责人，这里读 delegate?.name 与读负责人字段等价，没有「领导 + 负责人」两个人的口径。
            if (!devParties.some((p) => p.delegate?.name)) lack.push('开发方负责人');
            content.push(A.hint(lack.length ? '发起双确认前尚待补齐：' + lack.join('、') + '。' : '需求与周期已齐，点开卡片可一键发起双确认。'));
        }

        const cardActions = A.el('div', 'sbui-card-actions');
        if (myDecidable.length) {
            cardActions.appendChild(A.link(myDecidable[0].decide_mode === 'admin' ? '代办确认 →' : '去确认 →', drawerParams, 'primary'));
        } else if (!isDone && canAct) {
            cardActions.appendChild(A.link(hasObjection ? '处理异议 →' : pending ? '查看进度': (planCard.complete ? '去发起双确认 →' : '去设置周期 →'), drawerParams, hasObjection || !pending ? 'primary' : ''));
        } else {
            cardActions.appendChild(A.link(isDone ? '查看记录与时间' : '查看详情', drawerParams));
        }
        content.push(cardActions);

        const panel = A.panel('项目计划与确认', content, A.link('查看卡片', drawerParams));
        panel.classList.add('sbui-stage-card');
        if (isDone) panel.classList.add('is-done');
        else if (myDecidable.length) panel.classList.add('is-my-turn');
        else if (hasObjection) panel.classList.add('is-objected');
        else if (pending) panel.classList.add('is-pending');
        else panel.classList.add('is-todo');
        makeCardClickable(panel, drawerParams);
        return panel;
    }

    // ── 抽屉详情页（按角色呈现内容与原地确认 + 全过程时间记录）──
    // F2（用户 Q7(a)）：打开抽屉不拉任务详情——GET /confirm-tasks/:id 会记录「已浏览」凭据，只能在用户明确要核对时才调用。
    //   这里只按版本列表里服务端给的 can_decide 取出可确认的任务摘要；详情在用户点「展开核对并确认」后才读（inlineConfirmPanel）。
    async function loadDecidableTasks(pendingVer) {
        if (!pendingVer || !Array.isArray(pendingVer.tasks)) return [];
        return pendingVer.tasks.filter((t) => t.can_decide === true);
    }

    // 抽屉里每个可确认任务一张折叠卡：点「展开核对并确认」才读详情并展开与独立确认页同口径的内容 + 原地决定表单。
    function inlineConfirmPanel(summary, detail, c) {
        const box = A.el('div', 'sbui-dtl-confirm-box sbui-dtl-confirm-lazy' + (summary.decide_mode === 'admin' ? ' is-proxy' : ''));
        const who = cleanRoleName(summary.required_name) || '确认人';
        const head = A.el('div', 'sbui-dtl-confirm-head');
        A.append(head, [
            A.append(A.el('div', 'sbui-ug-head-left'), [
                A.badge(summary.decide_mode === 'admin' ? '管理员代办确认' : '待我确认', 'amber'),
                A.el('h3', '', summary.decide_mode === 'admin' ? '代「' + who + '」核对并确认' : '核对后作出确认'),
            ]),
            summary.party_name ? A.el('span', 'sbui-muted', summary.party_name) : null,
        ]);
        const hintLine = A.hint('点击下方按钮后才会读取并记录你已打开本次确认内容；打开前不会记为已阅读。');
        const err = A.el('div', 'sbui-error');
        err.setAttribute('role', 'alert');
        const body = A.el('div');
        let opening = false;
        const open = A.button('展开核对并确认', async () => {
            if (opening || !A.valid(c)) return;
            opening = true;
            open.disabled = true;
            err.textContent = '';
            try {
                const td = await A.request('/confirm-tasks/' + summary.task_id + (summary.revision_id ? '?revision_id=' + summary.revision_id : ''), null, c);
                A.assertCurrent(c);
                if (!td || td.actions?.decide !== true) {
                    err.textContent = '这条确认的资格或版本刚发生变化，当前没有可提交的本人决定，请刷新后重试。';
                    opening = false;
                    open.disabled = false;
                    return;
                }
                // FB-2b LOW-11：确认内容渲染函数缺失时报错，不给「没有内容的决定表单」（用户会在没看到内容的情况下签字）
                if (typeof A.confirmObjectContent !== 'function') throw new Error('确认内容渲染未就绪，请刷新页面后重试');
                const contentNode = await A.confirmObjectContent(td, c);
                A.assertCurrent(c);
                // FB-2e F10（308 M7）：确认内容渲染返回空值时报错，不生成没有内容的决定表单（用户会在没看到内容的情况下签字）
                if (!contentNode) throw new Error('确认内容未能显示，请刷新页面后重试');
                const manual = await A.manualNotificationPanel('/confirm-revisions/' + td.revision.id, c);
                A.assertCurrent(c);
                body.replaceChildren(inlineConfirmBody(td, detail, c, contentNode));
                if (manual) body.appendChild(manual);
                open.hidden = true;
                hintLine.hidden = true;
            } catch (e) {
                if (e && (e.stale || e.name === 'AbortError') || !A.valid(c)) return;
                err.textContent = e && e.status === 409
                    ? '任务修订已变化，未记为阅读新版。请刷新页面后重新打开。'
                    : A.errorText(e);
                opening = false;
                open.disabled = false;
            }
        }, 'primary');
        A.append(box, [head, hintLine, open, err, body]);
        return box;
    }

    function initiationBasisDialog(detail, matCard, material, isSupplement, isPending, c) {
        A.assertCurrent(c);
        const previous = material && material.versions && material.versions[material.versions.length - 1];
        const usable = (a) => !a.masked && !a.deleted && !a.missing;
        const prevAttachments = material ? uniqueAttachments(material.versions).filter(usable) : [];
        const defs = [
            {
                name: 'body',
                label: isSupplement ? '立项依据补充说明（可选）' : '立项说明（可选）',
                type: 'textarea',
                max: 12000,
                full: true,
                value: previous?.body || detail.project.goal || '',
                placeholder: '说明项目立项背景、建设目标与核心范围（发送通知时将一并呈报需求方领导确认）。',
            },
            {
                name: 'files',
                label: isSupplement ? '新增立项依据附件（支持多文件）' : '书面立项依据附件（必填，支持多文件）',
                type: 'file',
                multiple: true,
                full: true,
                hint: '立项必须提供书面依据（如 OA 审批单、领导批复截图、立项会议纪要），不允许无书面依据立项。',
            },
        ];
        if (isSupplement && prevAttachments.length) {
            defs.push({
                name: 'ref_attachment_ids',
                label: '沿用已有立项依据附件',
                type: 'checklist',
                options: prevAttachments.map((a) => [a.attachment_id, a.name || a.original_name || ('附件 #' + a.attachment_id)]),
                value: (previous?.attachments || []).filter(usable).map((a) => a.attachment_id),
                full: true,
            });
        }
        const title = isSupplement ? '补充立项依据' : '新建立项依据';
        const form = A.dialog(title, defs, async (v, cc) => {
            const newFiles = v.files && v.files.length ? await A.stageFiles(detail.project.id, v.files, cc) : [];
            const refIds = (v.ref_attachment_ids || []).map(A.id);
            if (!newFiles.length && !refIds.length) {
                throw new Error('立项必须上传至少一份书面立项依据附件，不允许无书面依据立项');
            }
            const body = { body: (v.body || '').trim() || null, attachment_ids: newFiles, ref_attachment_ids: refIds };
            if (!material) body.name = matCard.name || '立项依据';
            await A.request('/nodes/' + matCard.node_id + '/materials/initiation-basis/versions', { method: 'POST', body }, cc);
            await A.renderThenNotice(cc, isSupplement ? '已补充立项依据（新版本已保存，历史版本保留）。' : '已新建立项依据，请在下方核对项目人员并发送通知。');
        }, isSupplement ? '保存补充立项依据' : '保存立项依据', c);
        if (isPending) {
            form.prepend(A.hint('当前已有待需求方领导确认的立项申请，补充的新版本将作为候选留存；如需让领导按新版重新确认，可先撤回再发送通知。'));
        } else if (!isSupplement) {
            form.prepend(A.hint('立项必须提供书面依据。保存完成后，下方将展示项目人员清单，可逐人点击「发送通知」与「查询已读」。'));
        }
    }

    function readStatusBadge(r) {
        // 确认人已变更：此时 notify_status 的「未发送」不可信（服务端不为现任领导查任何意图），一律以 confirm_note 为准
        if (r.confirm_owner_changed === true) return A.badge(r.confirm_note || '确认人已变更，请改发', 'amber');
        if (r.read_status === 'read') {
            return A.badge('✓ 已读' + (r.read_at ? ' ' + fmtMin(r.read_at) : (r.read_verified_at ? '（时间未知，查证于 ' + fmtMin(r.read_verified_at) + '）' : '（时间未知）')), 'green');
        }
        if (r.read_status === 'unread') return A.badge('已发送 · 未读', 'blue');
        if (r.read_status === 'recipient_unresolved') return A.badge('无钉钉号', 'amber');
        if (r.read_status === 'unqueryable') {
            const label = r.unqueryable_reason === 'expired' ? '超7天不可查'
                : r.unqueryable_reason === 'no_config' ? '未配置钉钉'
                    : '已发送 · 暂不可查';
            return A.badge(label, 'neutral');
        }
        if (r.notify_status === 'sent') return A.badge('已发送 · 待查已读', 'blue');
        if (r.notify_status === 'failed') return A.badge('发送失败', 'red');
        if (r.notify_status === 'pending') return A.badge('发送中', 'blue');
        return A.badge('未发送', 'neutral');
    }

    async function initiationGateDrawer(cfg, detail, node, matCard, confCard, materials, packages, c) {
        const initStateInitial = await A.request('/projects/' + detail.project.id + '/initiation/notifications', null, c);
        A.assertCurrent(c);
        const pkg = (packages.packages || []).find((item) => item.type === 'initiation' && item.batch_id === null);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || null;
        const isDone = !!effective && !pending;
        const tasks = Array.isArray(activeVer?.tasks) ? activeVer.tasks : [];
        const hasObjection = !!pending && tasks.some((t) => t.status === 'objected' || t.status === 'rejected');
        const material = (materials.materials || []).find((item) => item.id === matCard.material_id);
        const versionsDesc = (material?.versions || []).slice().reverse();
        const latestMat = versionsDesc[0] || null;
        const hasBasis = initStateInitial.has_basis === true || (matCard.complete === true && versionsDesc.length > 0);
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
        const isDemandDelegateOnly = (detail.me?.delegate_of_parties || []).length > 0 && !(detail.me?.owner_of_parties || []).length && !detail.me?.is_pm && !detail.me?.is_super_admin;
        // F11：撤回 / 改发按服务端对这一版的动作标志（版本详情 actions.withdraw，与撤回端点同一个判定）显示，不用 isPmSide 推算。
        const pendingLoaded = await loadVersionView(pending && pending.id, c);
        const pendingDetail = pendingLoaded.view;
        A.assertCurrent(c);
        const canWithdraw = pendingDetail?.actions?.withdraw === true;
        // 立项通知操作区（发送 / 查已读）按名单的服务端标志显示：actions.send_notify / actions.query_read 与行 can_send / can_query_read。
        const rosterActionsAllowed = (state) => state?.actions?.send_notify === true || state?.actions?.query_read === true
            || (Array.isArray(state?.recipients) && state.recipients.some((x) => x.can_send === true || x.can_query_read === true));

        const host = A.el('div', 'sbui-dtl-wrap');

        // 1. 顶部状态条
        const topBadge = isDone ? A.badge('✓ 立项已完成', 'green')
            : hasObjection ? A.badge('需求方领导有异议 · 待调整', 'red')
                : pending ? A.badge('待需求方领导确认', 'blue')
                    : hasBasis ? A.badge('待发送立项通知', 'amber')
                        : A.badge('待新建立项依据', 'amber');
        const topLinks = A.el('div', 'sbui-ug-head-right');
        if (activeVer && activeVer.status !== 'draft') {
            topLinks.appendChild(A.link('查看确认单 / 归档', { project: detail.project.id, tab: 'packages', version: activeVer.id }));
        }
        host.appendChild(A.append(A.el('div', 'sbui-dtl-status-bar'), [
            A.append(A.el('div', 'sbui-ug-head-left'), [
                topBadge,
                activeVer && activeVer.version_no > 1 ? A.badge('第 ' + activeVer.version_no + ' 版', 'neutral') : null,
            ]),
            topLinks,
        ]));

        const initVersionNote = effectivePendingNote(effective, pending);
        if (initVersionNote) host.appendChild(initVersionNote);
        if (pendingLoaded.failed) host.appendChild(versionViewDegradedHint());

        // 2. 轮到需求方领导（或超管代办）确认时：抽屉顶部原地确认块（绝不允许需求方负责人代劳）
        const decidableData = await loadDecidableTasks(pending, c);
        for (const td of decidableData) host.appendChild(inlineConfirmPanel(td, detail, c));
        if (pending && !decidableData.length) {
            if (isDemandDelegateOnly) {
                host.appendChild(A.el('div', 'sbui-init-role-tip', '立项确认须由需求方领导本人上平台完成，不允许需求方负责人代劳；你作为需求方负责人仅作知会，无需在此操作。'));
            } else if (!isPmSide && !detail.me?.is_readonly) {
                host.appendChild(A.el('div', 'sbui-init-role-tip', '本项立项须由需求方领导本人上平台确认；你为立项知会人员，查阅立项依据即可，无需操作。'));
            }
        }

        // 3. 第一段：立项依据（未建时仅显示「新建立项依据」；已有后才显示为「补充立项依据」）
        const basisBox = A.el('div', 'sbui-dtl-section');
        let basisSendBlock = null; // FB-2c A-LOW-1：非空时依据区与服务端口径对不上，「发送通知」置灰，值是置灰原因
        basisBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '立项依据'),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已确认冻结' : pending ? '已冻结待确认' : hasBasis ? '已上传书面依据' : '必填 · 须书面依据'),
        ]));
        if (activeVer && (isDone || pending) && activeVer.no_written_basis === true) {
            // F5：历史上无书面依据而已生效 / 已提交的立项——依据区按冻结快照展示（含当时填的原因），不再同时显示「已完成」和「必须上传依据」
            // FB-2e F9（308 M6）：先看冻结版本自己的 no_written_basis 标志，不受 hasBasis 影响（之后补传了依据，历史立项仍按冻结快照展示）
            if (activeVer.text_preview) basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '立项说明'),
                A.el('div', '', activeVer.text_preview),
            ]));
            basisBox.appendChild(A.append(A.el('div', 'sbui-ug-nobasis'), [
                A.el('strong', '', '历史立项：当时无书面依据（冻结快照）'),
                // FB-2e F9：原因只取冻结快照里的 no_written_basis_reason，缺失就写「原因未留存」，不取现行卡片声明（那是现在的状态，不是当时的）
                prose(activeVer.no_written_basis_reason || '当时已声明无书面依据（原因未留存）'),
            ]));
            if (matCard.actions?.upload) {
                basisBox.appendChild(A.row(A.button('补传立项依据', () => initiationBasisDialog(detail, matCard, material, false, !!pending, c))));
            }
        } else if (!hasBasis) {
            basisBox.appendChild(A.el('div', 'sbui-ug-empty', '立项必须提供书面依据（如 OA 审批单、领导批复截图或立项会议纪要），不允许无书面依据立项。'));
            if (matCard.actions?.upload) {
                basisBox.appendChild(A.row(A.button('新建立项依据', () => initiationBasisDialog(detail, matCard, material, false, false, c), 'primary')));
            }
        } else {
            if (pending || isDone) {
                const docs = Array.isArray(activeVer?.documents) ? activeVer.documents : [];
                // F2：确认块默认折叠（点「展开核对并确认」才读详情），预览内容不再因「有可确认任务」而隐藏。
                if (activeVer?.text_preview) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                        A.el('div', 'sbui-ug-prose-label', '立项说明'),
                        A.el('div', '', activeVer.text_preview),
                    ]));
                }
                if (docs.length) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), docs.map((att) => renderFileRow(att, c))));
                }
            } else if (latestMat) {
                // FB-2b 6：没有活动版本时，依据区展示「即将发送的那一版」= 服务端给的 latest_basis_version_id；最新上传的一版不合格（附件被遮蔽等）时，
                //   服务端会取更早的合格版，这里照服务端的口径显示并另起一行说明，所见即所发。
                const sendId = Number(initStateInitial.latest_basis_version_id) || null;
                const sendMat = sendId ? versionsDesc.find((v) => Number(v.id) === sendId) : null;
                const shownMat = sendMat || latestMat;
                if (!sendId) {
                    // FB-2c A-LOW-1：服务端没给出可发送的依据（latest_basis_version_id 为空）时，不把最新上传的一版当成「即将发送」展示，并置灰发送
                    basisSendBlock = '当前没有可发送的立项依据（最新上传的 v' + latestMat.version_no + ' 不可用），请补充依据后再发送';
                    basisBox.appendChild(A.el('div', 'sbui-error sbui-basis-unsendable', basisSendBlock));
                } else if (!sendMat) {
                    // 服务端给的编号在本页读到的材料版本里找不到：页面所见与服务端口径对不上（刚有人换了依据）。选择置灰发送而不是整段重绘：
                    //   这里没有用户操作可以挂接重绘，置灰并提示刷新最直接，且不会在渲染中递归触发整页重绘。
                    basisSendBlock = '依据刚有变化，请刷新后核对再发送';
                    basisBox.appendChild(A.el('div', 'sbui-error sbui-basis-unsendable', basisSendBlock));
                } else if (shownMat !== latestMat) {
                    basisBox.appendChild(A.el('div', 'sbui-error sbui-basis-skipped', '最新上传的 v' + latestMat.version_no + ' 不可用，本次按 v' + shownMat.version_no + ' 发起'));
                }
                // FB-2g G1（313 H1）：自动发起会按「草稿 / 没有草稿时的上一版」的快照提交——依据区说明这一点并给查看入口（来源取读接口 auto_source，与写端点同一个来源函数）。只加说明与链接。
                const autoSrc = initStateInitial.auto_source || null;
                if (autoSrc) {
                    const isDraftSrc = autoSrc.status === 'draft';
                    const srcLine = A.el('div', 'sbui-hint sbui-init-auto-source', isDraftSrc
                        ? '本次发起会沿用立项草稿 v' + autoSrc.version_no + ' 的正文与其他材料引用'
                        : '本次发起会按上一版 v' + autoSrc.version_no + ' 的正文与其他材料引用新建草稿');
                    srcLine.dataset.autoSource = isDraftSrc ? 'draft' : 'previous';
                    // FB-2h H10（主会话裁定）：读接口没有来源「最后修改时间」、不加后端字段——显示来源修订摘要的前 8 位，同一版本号、不同修订在页面上可分辨。
                    if (typeof autoSrc.revision === 'string' && autoSrc.revision) {
                        srcLine.appendChild(A.el('span', 'sbui-init-auto-source-rev', '（来源修订 ' + autoSrc.revision.slice(0, 8) + '）'));
                    }
                    srcLine.appendChild(document.createTextNode(' '));
                    //   FB-2i P4（322 M4）：来源是草稿时，链接带上抽屉所见的完整来源修订（seen_revision），版本页读到的修订不同就在页面顶部提示「看到的是另一份修订」。
                    //   预筛 M1：来源是上一版（没有草稿）时不带——已提交 / 已撤回的版本修订会因提交冻结快照等原因与抽屉里的不同，带了会对没有被改过的版本误报横幅
                    srcLine.appendChild(A.link('查看', Object.assign({ project: detail.project.id, tab: 'packages', version: autoSrc.version_id }, isDraftSrc && typeof autoSrc.revision === 'string' && autoSrc.revision ? { seen_revision: autoSrc.revision } : {})));
                    basisBox.appendChild(srcLine);
                }
                const usableAtts = (shownMat.attachments || []).filter((a) => !a.deleted);
                if (shownMat.body) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                        A.el('div', 'sbui-ug-prose-label', '立项说明（v' + shownMat.version_no + ' · ' + fmtMin(shownMat.created_at) + '）'),
                        A.el('div', '', shownMat.body),
                    ]));
                }
                if (usableAtts.length) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), usableAtts.map((att) => renderFileRow(att, c))));
                }
            }
            if (matCard.actions?.upload) {
                basisBox.appendChild(A.row(A.button('补充立项依据', () => initiationBasisDialog(detail, matCard, material, true, !!pending, c))));
            }
            if (versionsDesc.length > 1) {
                const hist = A.el('div', 'sbui-stack');
                for (const v of versionsDesc) {
                    const vLabel = 'v' + v.version_no + (v.created_at ? ' · ' + fmtMin(v.created_at) : '');
                    hist.appendChild(A.append(A.el('div', 'sbui-dtl-hist-item'), [
                        A.row(A.el('strong', '', vLabel), A.link('查看版本', { project: detail.project.id, tab: 'materials', material_version: v.id })),
                        v.body ? prose(v.body) : null,
                        (v.attachments || []).length ? A.attachmentList(v.attachments, c) : null,
                    ]));
                }
                basisBox.appendChild(A.disclosure('立项依据历史版本（共 ' + versionsDesc.length + ' 版）', hist));
            }
        }
        // FB-2e F1（308 H1 / 预筛 P-2）：依据区按 packages（抽屉打开前读的）推出的 activeVer，名单按 initStateInitial（之后读的）——两份读取之间立项状态变了
        //   （有无活动版本、版本编号对不上）时页面所见本身就不一致，发送请求带的版本标识没有可靠来源：置灰发送并提示刷新（沿用 basisSendBlock 置灰机制），不在渲染中递归重绘。
        const stateVersion = initStateInitial.package_version;
        // FB-2g G2（313 M1）：同一个版本编号的两份读取状态也要一致（内容包列表读到待确认、名单接口读到已生效 = 页面所见分裂），所以再比状态。
        const readsDisagree = !!activeVer !== initiationReusePath(initStateInitial)
            || (!!activeVer && (Number(activeVer.id) !== Number(stateVersion.id) || activeVer.status !== stateVersion.status));
        if (readsDisagree) {
            basisSendBlock = '立项状态刚有变化，请刷新后核对再发送';
            const existing = basisBox.querySelector('.sbui-basis-unsendable');
            if (existing) existing.textContent = basisSendBlock;
            else basisBox.appendChild(A.el('div', 'sbui-error sbui-basis-unsendable', basisSendBlock));
        }
        host.appendChild(basisBox);

        // 4. 第二段：项目人员、发送通知与查询已读（仅在已有立项依据后显示）
        if (hasBasis) {
            const notifyBox = A.el('div', 'sbui-dtl-section');
            const headCount = A.el('span', 'sbui-muted', '');
            notifyBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
                A.el('h3', '', '项目人员与立项通知'),
                headCount,
            ]));
            const rosterWrap = A.el('div', 'sbui-ug-signers');
            const actionBar = A.el('div', 'sbui-row');
            const devParties = (detail.parties || []).filter((p) => p.side === 'dev');

            let curState = initStateInitial;
            // FB-2c A-M1：依据区、确认状态是渲染时的快照；发送 / 查已读后重读到的状态与渲染时不同，说明页面所见已过期，要整段重绘而不是只刷名单。
            // FB-2d MED-1 / FB-2e F2：键按路径分开，路径标记（'reuse' / 'auto'）放在键的首位——渲染时在复用路径、重读到非复用路径，或反过来，标记不同就算已变化。路径判定与发送请求体共用 initiationReusePath：
            //   复用路径（有待确认 / 已生效版本）：页面展示与发送绑定的是冻结依据，写端点也只核冻结依据，所以比 版本编号 / 状态 / 冻结依据 / 冻结依据是否有效，
            //     再加「各须确认行的确认状态」（按任务编号、没有则按人员编号排序后的 [编号, confirm_status] 列表）——确认人表态后顶部徽章与名单都要换，重读即判为已变化、整段重绘；
            //     他人补传一版依据只改 latest_basis_version_id，页面所见与所发都没过期，不该重绘，所以最新依据不进键；
            //   自动建包路径（无版本或草稿）：展示与发送绑定的是最新依据，所以比 版本编号 / 状态 / 最新依据，再加自动发起来源的 编号 / 修订（auto_source，FB-2g G1）。
            const confirmRowsKey = (s) => (Array.isArray(s?.recipients) ? s.recipients : [])
                .filter((r) => r && r.needs_confirm === true)
                .map((r) => [r.task_id != null ? 't' + r.task_id : 'u' + r.user_id, r.confirm_status ?? null])
                .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0));
            const stateKey = (s) => {
                const v = s?.package_version;
                if (initiationReusePath(s)) {
                    return JSON.stringify(['reuse', v.id ?? null, v.status, s.frozen_basis_version_id ?? null, s.frozen_basis_ok ?? null, confirmRowsKey(s)]);
                }
                // FB-2g G1：自动发起会沿用草稿 / 上一版的快照，来源的编号与修订也是页面所见的一部分——重读到来源变了就整段重绘（依据区那行说明跟着换）。
                //   FB-2h H12（318 / 317 建议）：来源类别（草稿 / 上一版）也进键——同一版本编号的来源由「上一版」变成「草稿」（依据区那行说明会换）时也要判为已变化。
                const autoSrc = s?.auto_source || null;
                return JSON.stringify(['auto', v?.id ?? null, v?.status ?? null, s?.latest_basis_version_id ?? null, autoSrc ? [autoSrc.version_id ?? null, autoSrc.revision ?? null, autoSrc.status === 'draft' ? 'draft' : 'previous'] : null]);
            };
            const renderedStateKey = stateKey(initStateInitial);
            // FB-2d MED-1：漂移时保留本次动作的结果提示（已发送 / 失败 / 已读等），后面接这句后缀，不再只弹一句报错样式的提示把结果丢掉
            //   FB-2g G4（313 M4）：不预先断言页面已刷新（重绘读取可能失败；失败时由 renderThenNotice 另补「页面刷新失败，请手动刷新」）。
            const STATE_CHANGED_SUFFIX = '立项状态已变化，请核对刷新后的页面再继续。';
            // FB-2e F5 / F6：发送 / 查已读之后重读名单。每次重读领一个递增序号，响应回来时序号不是最新的就不应用（旧快照不盖新状态；本次动作的结果提示照给）。
            //   动作本身已成功、只是重读失败（不是过期 / 取消）：返回 failed，调用方在结果提示后追加「名单暂未刷新…」，不把成功动作报成失败。
            //   返回 { applied: 本次快照已写入 curState / drifted: 已写入且与渲染时的立项状态不同 / failed: 重读失败 }。
            const ROSTER_STALE_TAIL = '名单暂未刷新，请稍后刷新页面查看。';
            let rosterSeq = 0;
            const rereadRoster = async (cc) => {
                const seq = ++rosterSeq;
                let next;
                try {
                    next = await A.request('/projects/' + detail.project.id + '/initiation/notifications', null, cc);
                } catch (err) {
                    if (err && (err.stale || err.name === 'AbortError') || !A.valid(cc)) throw err;
                    // FB-2e R3：重读遇 403 / 404（刚好失去访问权 / 项目不可见）不吞成「名单暂未刷新」，原样抛给通用错误处理（清视图并显示「当前操作不可用」）；其余失败才记 failed
                    if (err && (err.status === 403 || err.status === 404)) throw err;
                    return { applied: false, drifted: false, failed: true };
                }
                A.assertCurrent(cc);
                if (seq !== rosterSeq) return { applied: false, drifted: false, failed: false };
                curState = next;
                return { applied: true, drifted: stateKey(next) !== renderedStateKey, failed: false };
            };
            const liveReadCache = new Map();
            const applyLiveRead = (r) => {
                if (!r || !r.intent_id || r.notify_status !== 'sent' || r.read_status === 'read') return r;
                const cached = liveReadCache.get(r.intent_id);
                return cached ? Object.assign({}, r, cached) : r;
            };
            // FB-2g G3（313 M2 / M3）：名单面板级忙锁。发送 / 重新发送 / 查已读任一在途时，名单里所有这几类操作按钮都不可点——renderRoster 画按钮时看 rosterBusy，
            //   所以在途期间重画出的新按钮也是禁用的；操作开始时重画一次（把所有按钮画成禁用）、结束（成功、失败、被取消都算）时再重画一次（按各按钮自己的可用性放开）。
            //   面板内因此不会有并行的两次操作：一次操作的重读 / 整段重绘不会冲掉另一次的请求，「后发的重读先失败、先发的结果盖掉刷新警告」也随之不出现。不改单个按钮自己的忙状态。
            //   在途期间名单容器带 data-submitting（共用层 drawerBusy 靠它拦抽屉关闭 / 跳转；点击的那个按钮在开始时的重画里被换掉，标记不能再挂在按钮上）。
            let rosterBusy = 0;
            const panelOp = (work) => async (cc) => {
                rosterBusy += 1;
                rosterWrap.dataset.submitting = 'true';
                try { renderRoster(); await work(cc); } // 开始时的重画也放在 try 里：它若抛错，计数与容器标记照样在 finally 里收回，面板不会被锁死
                finally {
                    rosterBusy -= 1;
                    if (rosterBusy === 0) {
                        delete rosterWrap.dataset.submitting;
                        if (A.valid(c) && rosterWrap.isConnected) renderRoster();
                    }
                }
            };
            const renderRoster = () => {
                const list = (Array.isArray(curState.recipients) ? curState.recipients : []).map(applyLiveRead);
                const readCount = list.filter((r) => r.read_status === 'read').length;
                const sentCount = list.filter((r) => r.notify_status === 'sent').length;
                headCount.textContent = '共 ' + list.length + ' 人' + (sentCount ? (' · 已发送 ' + sentCount + ' / 已读 ' + readCount) : ' · 待发送通知');
                rosterWrap.replaceChildren();
                // 服务端给出的「现在不能发起」原因主动显示（S1 预筛 M5）：冻结依据失效、submit_block（含 SCOPE_REJECTED 等 block_code）
                if (curState.frozen_basis_ok === false) {
                    rosterWrap.appendChild(A.el('div', 'sbui-error sbui-init-block', '当前立项确认引用的依据已失效，请重新提交'));
                }
                if (curState.submit_block && curState.submit_block.message) {
                    const blockNode = A.el('div', 'sbui-error sbui-init-block', '暂不能发起立项确认：' + curState.submit_block.message);
                    if (curState.submit_block.block_code) blockNode.dataset.blockCode = curState.submit_block.block_code;
                    rosterWrap.appendChild(blockNode);
                }
                if (!list.length) {
                    rosterWrap.appendChild(A.hint('尚未配置需求方或开发方人员，请先前往「成员与授权」配置。'));
                }
                for (const r of list) {
                    const isDev = r.party_side === 'dev';
                    const taskMatch = r.needs_confirm ? tasks.find((t) => t.task_id === r.task_id) : null;
                    const confirmStatus = taskMatch ? taskMatch.status : r.confirm_status;
                    const rowCls = 'sbui-ug-signer sbui-init-notify-row'
                        + (confirmStatus === 'confirmed' ? ' is-confirmed'
                            : (confirmStatus === 'objected' || confirmStatus === 'rejected') ? ' is-objected'
                                : taskMatch?.can_decide ? ' is-me' : '');
                    const row = A.el('div', rowCls);
                    const nameClean = cleanRoleName(r.name) || '未命名';
                    const dutyTag = A.el('span', 'sbui-init-duty' + (r.needs_confirm ? ' is-confirm' : ''), r.needs_confirm ? '须本人上平台确认' : '仅知会 · 无需操作');
                    const badges = A.el('div', 'sbui-init-badges');
                    if (r.needs_confirm) {
                        const cBadge = confirmStatus === 'confirmed' ? A.badge('✓ 领导已确认', 'green')
                            : confirmStatus === 'objected' ? A.badge('领导有异议', 'red')
                                : confirmStatus === 'rejected' ? A.badge('领导不认可', 'red')
                                    : confirmStatus === 'pending' ? A.badge(taskMatch?.can_decide ? '待我确认' : '待领导确认', 'amber')
                                        : A.badge('待发送确认', 'neutral');
                        badges.appendChild(cBadge);
                    }
                    badges.appendChild(readStatusBadge(r));

                    const rightBox = A.el('div', 'sbui-init-row-right');
                    rightBox.appendChild(badges);
                    if (rosterActionsAllowed(curState)) {
                        const rowActions = A.el('div', 'sbui-init-row-actions');
                        const canSend = r.can_send === true && !basisSendBlock;
                        const sendLabel = r.notify_status === 'sent' ? '已发送' : (r.notify_status === 'failed' ? '重新发送' : '发送通知');
                        const sendBtn = A.command(sendLabel, panelOp(async (cc) => {
                            // 契约：自动建包路径（还没有待确认 / 已生效的立项版本）带 basis_version_id = 页面核对过的最新依据；
                            //   复用路径只带该版本冻结的依据（frozen_basis_version_id），绝不带最新依据编号；冻结依据已失效时不发请求。
                            const body = { user_id: r.user_id };
                            // FB-2b H-1 / FB-2e F1：复用路径只在「有待确认或已生效的立项版本」时成立（读接口只有草稿时也会回草稿，但写端点只把 pending / effective 当复用，草稿走自动建包路径）；
                            //   判定与 stateKey 共用 initiationReusePath。请求带 expected_package_version_id = 页面所见的版本：复用路径 = 渲染所见版本编号，自动建包路径 = 明确的 null（写端点据此核对「活动版本没变」，
                            //   不是页面所见与实际发出之间被他人发起 / 撤回 / 替换后仍按新状态静默发出）。
                            if (initiationReusePath(curState)) {
                                if (curState.frozen_basis_ok === false) throw new Error('当前立项确认引用的依据已失效，请重新提交');
                                if (curState.frozen_basis_version_id) body.basis_version_id = curState.frozen_basis_version_id;
                                // FB-2z-s4a（347 H2）：接口侧 expected_package_version_id 必带；复用路径取不到页面所见的版本编号 = 页面数据不完整，不发请求
                                if (!curState.package_version || !curState.package_version.id) throw new Error(A.PAGE_INCOMPLETE);
                                body.expected_package_version_id = curState.package_version.id;
                            } else {
                                if (curState.latest_basis_version_id) body.basis_version_id = curState.latest_basis_version_id;
                                body.expected_package_version_id = null;
                                // FB-2g G1（313 H1）：自动发起会按「草稿，没有草稿时按最新一版」的快照提交——请求再绑定页面所见的来源版本与修订（读接口 auto_source，当前名单状态里那份）；
                                //   页面所见一个版本都没有时带 expected_source_version_id: null、不带修订。复用路径不读草稿，不带这两项。
                                const autoSrc = curState.auto_source || null;
                                //   FB-2z-s4a（347 H2）：接口侧自动发起分支 expected_source_version_id 必带（没有来源显式 null）、有来源时修订必带；页面有来源却取不到编号或修订 = 页面数据不完整，不发请求。
                                if (autoSrc && (!autoSrc.version_id || !autoSrc.revision)) throw new Error(A.PAGE_INCOMPLETE);
                                body.expected_source_version_id = autoSrc ? autoSrc.version_id : null;
                                if (autoSrc) body.expected_source_revision = autoSrc.revision;
                            }
                            let resp;
                            try {
                                resp = await A.request('/projects/' + detail.project.id + '/initiation/notify', { method: 'POST', body }, cc);
                            } catch (err) {
                                // FB-2b M-1：409（依据换版、确认人变更、发起被挡等）说明页面所见已过期：整段重绘抽屉（依据区与名单一起刷新）并提示原因，不只刷名单
                                if (err && err.status === 409 && A.valid(cc)) {
                                    // FB-2h H10（317 M1）：来源（草稿 / 上一版）已变的 409（服务端原因「立项草稿已变化…」，只有自动建包路径会带来源绑定）前面加一句固定提示，再接服务端原因
                                    const sourceChanged = !initiationReusePath(curState) && typeof err.body?.message === 'string' && err.body.message.startsWith('立项草稿已变化');
                                    await A.renderThenNotice(cc, (sourceChanged ? '来源已变更，请先重新查看来源再发送\n' : '') + A.errorText(err), true);
                                    return;
                                }
                                throw err;
                            }
                            A.assertCurrent(cc);
                            const s = resp.summary || {};
                            // FB-2e F3（309 M2）：一条都没发出、又不是「失败」「已发送过」时，按汇总里的原因说明，不落到「已发送」的成功句
                            const notSentReason = s.in_flight ? '另一次发送正在进行' : s.conflict ? '通知记录刚被他人更新' : s.gone ? '这条发送记录已不存在'
                                // FB-2e R4：skipped = 投递时被判「无需发送」。名单行不带这个原因（后端 initiation-notify.js:284-289 把跳过的意图当 not_sent、last_error 只在 failed 时给，:289），
                                //   页面拿不到可展示的具体原因，所以只说「暂不满足发送条件」并指向「通知处理」；不再说「当前无需发送」（会让人以为不用管）
                                : s.skipped ? '该人员暂不满足发送条件，可在「通知处理」查看原因' : s.confirm_changed ? '确认状态刚发生变化' : '状态已变化，请刷新后查看';
                            // FB-2g G5（313 M5）：先按投递结果生成主句，再统一处理 resp.submitted——主句是失败 / 已发送过 / 未发出（三类都是 !s.sent）时句尾追加「（立项确认已发起）」，
                            //   主句是「已发送」的两种（带 submitted 时）本身已写明发起了立项确认，不再追加。
                            const message = s.failed && !s.sent ? ['向「' + nameClean + '」发送立项通知失败，可稍后重试或在「通知处理」核对。', true]
                                : s.already_sent && !s.sent ? ['「' + nameClean + '」已发送过立项通知，无需重复发送。', false]
                                    : !s.sent ? ['本次未向「' + nameClean + '」发出通知：' + notSentReason, true]
                                        : resp.submitted && r.needs_confirm ? ['已向「' + nameClean + '」发送立项通知并发起立项确认，等待其本人上平台确认。', false]
                                            : resp.submitted ? ['已向「' + nameClean + '」发送立项知会通知（立项确认已同步发起，待需求方领导确认）。', false]
                                                : ['已向「' + nameClean + '」发送立项' + (r.needs_confirm ? '确认' : '知会') + '通知。', false];
                            if (!s.sent && resp.submitted === true) message[0] += '（立项确认已发起）';
                            if (resp.submitted) { await A.renderThenNotice(cc, message[0], message[1]); return; }
                            // F8（301 M7）：发送后统一重读服务端名单，不用回包整包覆盖（回包是发送瞬间的快照，并发的另一次发送 / 查询会被它盖掉）
                            const rr = await rereadRoster(cc);
                            A.assertCurrent(cc); // FB-2g G3：重读返回后、应用结果与发提示之前再核一次视图令牌（重读失败分支不经 rereadRoster 内的核对）
                            if (rr.drifted) { await A.renderThenNotice(cc, message[0] + '\n' + STATE_CHANGED_SUFFIX, message[1]); return; }
                            if (rr.applied) renderRoster();
                            A.notice(message[0] + (rr.failed ? '\n' + ROSTER_STALE_TAIL : ''), message[1]);
                        }), canSend ? 'primary' : '', c);
                        sendBtn.classList.add('sbui-btn-xs');
                        if (!canSend) {
                            sendBtn.disabled = true;
                            sendBtn.title = r.can_send === true && basisSendBlock ? basisSendBlock : r.notify_status === 'sent' ? '已向该人员发送立项通知' : '当前确认状态无需再发送通知';
                        }
                        if (rosterBusy > 0) sendBtn.disabled = true; // FB-2g G3：面板里有操作在途，所有操作按钮不可点
                        rowActions.appendChild(sendBtn);

                        const canQuery = r.can_query_read === true;
                        const queryBtn = A.command('查询已读', panelOp(async (cc) => {
                            const resp = await A.request('/projects/' + detail.project.id + '/initiation/read-status', {
                                method: 'POST',
                                body: { user_id: r.user_id },
                            }, cc);
                            A.assertCurrent(cc);
                            const hit = (resp.recipients || []).find((x) => x.user_id === r.user_id);
                            if (hit && hit.intent_id) {
                                liveReadCache.set(hit.intent_id, {
                                    read_status: hit.read_status,
                                    read_at: hit.read_at || null,
                                    unqueryable_reason: hit.unqueryable_reason || null,
                                });
                            }
                            // F8：查已读后同样重读服务端名单（读到的实时已读状态由 liveReadCache 叠加），不用回包整包覆盖
                            const rr = await rereadRoster(cc);
                            A.assertCurrent(cc); // FB-2g G3：同发送回调，重读返回后再核一次视图令牌
                            // FB-2d MED-1：先算出本次要提示的那句，再判漂移；漂移时整段重绘并在这句后接后缀，已读结果不丢
                            let readNotice;
                            if (!hit || hit.notify_status !== 'sent') {
                                readNotice = '「' + nameClean + '」尚未成功发送通知，暂不可查询已读。';
                            } else if (hit.read_status === 'read') {
                                readNotice = '「' + nameClean + '」已读' + (hit.read_at ? '（' + fmtMin(hit.read_at) + '）' : '') + '。';
                            } else if (hit.read_status === 'unread') {
                                readNotice = '「' + nameClean + '」通知已送达，暂未读。';
                            } else if (hit.read_status === 'recipient_unresolved') {
                                readNotice = '「' + nameClean + '」未绑定钉钉账号，暂无法查询已读。';
                            } else {
                                const why = hit.unqueryable_reason === 'expired' ? '超过 7 天查询窗口'
                                    : hit.unqueryable_reason === 'no_config' ? '当前未配置钉钉'
                                        : '暂不可查询已读';
                                readNotice = '「' + nameClean + '」' + why + '。';
                            }
                            if (rr.drifted) { await A.renderThenNotice(cc, readNotice + '\n' + STATE_CHANGED_SUFFIX); return; }
                            if (rr.applied) renderRoster();
                            A.notice(readNotice + (rr.failed ? '\n' + ROSTER_STALE_TAIL : ''));
                        }), '', c);
                        queryBtn.classList.add('sbui-btn-xs');
                        if (!canQuery) {
                            queryBtn.disabled = true;
                            queryBtn.title = '请先向该人员发送通知后再查询已读';
                        }
                        if (rosterBusy > 0) queryBtn.disabled = true; // FB-2g G3：同上
                        rowActions.appendChild(queryBtn);
                        rightBox.appendChild(rowActions);
                    }

                    row.appendChild(A.append(A.el('div', 'sbui-ug-signer-top'), [
                        A.append(A.el('div', 'sbui-ug-signer-who'), [
                            A.avatar(nameClean, isDev ? 'dev' : ''),
                            A.append(A.el('div', 'sbui-ug-signer-meta'), [
                                A.row(A.el('span', 'sbui-ug-signer-name', nameClean + (taskMatch?.by_admin_proxy ? '（管理员代办）' : '')), dutyTag),
                                A.el('span', 'sbui-ug-signer-dept', (r.party_name || (isDev ? '开发方' : '需求方')) + ' · ' + r.role_label),
                            ]),
                        ]),
                        rightBox,
                    ]));
                    if (confirmStatus === 'confirmed' && (taskMatch?.decided_at || r.decided_at)) {
                        const who = taskMatch?.by_admin_proxy && taskMatch?.actor_name ? '（由 ' + cleanRoleName(taskMatch.actor_name) + ' 代办）' : '';
                        row.appendChild(A.el('div', 'sbui-ug-signer-detail', '确认时间：' + fmtMin(taskMatch?.decided_at || r.decided_at) + who));
                    } else if ((confirmStatus === 'objected' || confirmStatus === 'rejected') && taskMatch?.reason) {
                        row.appendChild(A.append(A.el('div', 'sbui-ug-objection'), [
                            A.el('strong', '', confirmStatus === 'rejected' ? '不认可依据：' : '异议依据：'),
                            A.el('span', '', taskMatch.reason),
                        ]));
                    }
                    if (r.notify_status === 'failed' && r.last_error) {
                        row.appendChild(A.el('div', 'sbui-ug-signer-detail sbui-init-err', '钉钉发送失败：' + r.last_error));
                    }
                    // 原确认人（已处理任务后该方领导换人）/ 确认人已变更：只显示服务端给的说明，不可发送
                    if (r.confirm_note) row.appendChild(A.el('div', 'sbui-ug-signer-detail sbui-init-note', r.confirm_note));
                    if (pending && canWithdraw && taskMatch && ['objected', 'rejected', 'invalid'].includes(taskMatch.status)) {
                        const reBtn = A.command('改发给当前需求方领导', (cc) => reissueTaskDialog(taskMatch.task_id, taskMatch.revision_id, nameClean, cc), '', c);
                        reBtn.classList.add('sbui-btn-xs');
                        if (rosterBusy > 0) reBtn.disabled = true; // FB-2h H11（317 M2）：改发与发送 / 查已读同一把面板忙锁
                        row.appendChild(A.append(A.el('div', 'sbui-ug-signer-actions'), [reBtn]));
                    }
                    rosterWrap.appendChild(row);
                }

                actionBar.replaceChildren();
                if (pending && canWithdraw) {
                    actionBar.appendChild(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c));
                }
                // 名单里服务端标「确认人已变更」的行给改发入口（confirm_owner_changed 只在任务仍可改发时为真），说明用 confirm_note
                const changed = (Array.isArray(curState.recipients) ? curState.recipients : []).filter((x) => x.confirm_owner_changed === true && x.task_id);
                for (const x of changed) {
                    if (!canWithdraw) break;
                    const reBtn2 = A.command('改发给当前需求方领导（' + (cleanRoleName(x.name) || '领导') + '）', (cc) => reissueTaskDialog(x.task_id, x.revision_id, cleanRoleName(x.name), cc), '', c);
                    reBtn2.classList.add('sbui-btn-xs');
                    if (rosterBusy > 0) reBtn2.disabled = true; // FB-2h H11：同上
                    actionBar.appendChild(reBtn2);
                }
                actionBar.hidden = actionBar.childElementCount === 0;
            }

            renderRoster();
            notifyBox.appendChild(rosterWrap);
            if (!devParties.length) {
                notifyBox.appendChild(A.hint('暂未配置开发方（不影响立项，后续可在「成员与授权」补充开发方负责人与开发人员）。'));
            }
            notifyBox.appendChild(actionBar);
            host.appendChild(notifyBox);
        }

        // 5. 过程时间记录
        const timeline = [];
        for (const v of (material?.versions || [])) {
            const fileLabel = docsHeadline(v.attachments, false, '立项依据');
            timeline.push({
                at: v.created_at,
                order: 10,
                tone: 'info',
                title: v.version_no === 1 ? '新建立项依据（v1）' : '补充立项依据（v' + v.version_no + '）',
                actor: v.created_by_name,
                detail: fileLabel,
            });
        }
        appendPackageTimeline(timeline, pkg, '立项确认');
        host.appendChild(renderDrawerTimeline(timeline));
        return host;
    }

    async function unifiedGateDrawer(cfg, detail, node, matCard, confCard, materials, packages, draftView, c) {
        // S3d：立项卡片由 stageCardDetail 分流到 initiationGateDrawer，不进本函数；落到这里说明分流被破坏，直接报错不静默走验收的发起路径。
        //   因此下文 cfg.confirmKey === 'initiation' 的分支都已不可达，draftView 在唯一调用点恒为 null；两者留待后续清理。
        if (cfg.confirmKey === 'initiation') throw new Error('页面加载异常，请刷新后重试');
        const pkg = (packages.packages || []).find((item) => item.type === confCard.key && item.batch_id === confCard.batch_id);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || draftVer || null;
        const isDone = !!effective && !pending;
        const tasks = Array.isArray(activeVer?.tasks) ? activeVer.tasks : [];
        const hasObjection = !!pending && tasks.some((t) => t.status === 'objected' || t.status === 'rejected');
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const confirmedCount = tasks.length ? tasks.filter((t) => t.status === 'confirmed').length : (isDone ? Math.max(1, (effective?.confirmers || []).length) : 0);
        const totalCount = tasks.length || Math.max(1, demandParties.length);
        const material = (materials.materials || []).find((item) => item.id === matCard.material_id);
        const versionsDesc = (material?.versions || []).slice().reverse();
        const latestMat = versionsDesc[0] || null;
        const canCreateDraft = pkg ? pkg.actions?.new_version === true : (packages.actions?.create_package_types || []).includes(confCard.key);
        // F11：发起 / 撤回按服务端对该版本的动作标志（版本详情 actions.edit / actions.withdraw）；draftView 现恒为 null（立项卡片不进本函数，见函数开头），保留参数待清理
        const draftFlagLoaded = await loadVersionView(draftVer && draftVer.id, c, draftView);
        const pendingFlagLoaded = await loadVersionView(pending && pending.id, c);
        const draftFlagView = draftFlagLoaded.view;
        const pendingFlagView = pendingFlagLoaded.view;
        A.assertCurrent(c);
        const canLaunch = draftVer ? draftFlagView?.actions?.edit === true : canCreateDraft;
        const canWithdraw = pendingFlagView?.actions?.withdraw === true;

        const host = A.el('div', 'sbui-dtl-wrap');

        // 1. 顶部状态条
        const topBadge = isDone ? A.badge('✓ 已完成 · 已生效', 'green')
            : hasObjection ? A.badge('有异议 · 待调整', 'red')
                : pending ? A.badge('待确认（' + confirmedCount + '/' + totalCount + '）', 'blue')
                    : A.badge('待发起确认', 'amber');
        const topLinks = A.el('div', 'sbui-ug-head-right');
        if (activeVer && activeVer.status !== 'draft') {
            topLinks.appendChild(A.link('查看确认单 / 归档', { project: detail.project.id, tab: 'packages', version: activeVer.id }));
        }
        host.appendChild(A.append(A.el('div', 'sbui-dtl-status-bar'), [
            A.append(A.el('div', 'sbui-ug-head-left'), [
                topBadge,
                activeVer && activeVer.version_no > 1 ? A.badge('第 ' + activeVer.version_no + ' 版', 'neutral') : null,
            ]),
            topLinks,
        ]));
        const gateVersionNote = effectivePendingNote(effective, pending);
        if (gateVersionNote) host.appendChild(gateVersionNote);
        if (draftFlagLoaded.failed || pendingFlagLoaded.failed) host.appendChild(versionViewDegradedHint());

        // 2. 轮到当前用户确认时：抽屉顶部原地确认块（折叠，点「展开核对并确认」才读详情）
        const decidableData = await loadDecidableTasks(pending, c);
        for (const td of decidableData) host.appendChild(inlineConfirmPanel(td, detail, c));

        // 3. 依据材料与发起操作区
        const basisBox = A.el('div', 'sbui-dtl-section');
        basisBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', cfg.basisLabel),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已确认冻结' : pending ? '待确认快照' : '草稿准备中'),
        ]));
        const frozenText = (pending || isDone ? activeVer?.text_preview : (draftView?.snapshot_json?.text || activeVer?.text_preview)) || '';
        if (frozenText) {
            basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '确认正文'),
                A.el('div', '', frozenText),
            ]));
        }
        if (pending || isDone) {
            const docs = Array.isArray(activeVer?.documents) ? activeVer.documents : [];
            if (docs.length) basisBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), docs.map((att) => renderFileRow(att, c))));
            else if (activeVer?.no_written_basis === true) {
                basisBox.appendChild(A.append(A.el('div', 'sbui-ug-nobasis'), [
                    A.el('strong', '', '无书面依据说明'),
                    // FB-2g G6（308 M6 漏扫）：这里展示的是冻结版本（待确认 / 已生效），原因只取冻结快照里的 no_written_basis_reason，缺失写「原因未留存」，不回退到现行卡片声明（与上面立项依据区同一写法）
                    prose(activeVer.no_written_basis_reason || '当时已声明无书面依据（原因未留存）'),
                ]));
            }
            if (isDone && !matCard.complete) {
                basisBox.appendChild(A.hint('提示：原关联附件已遮蔽，已生效确认结论不变；可下方补传新版材料用于结项留档。'));
            }
        } else {
            const usableAtts = (latestMat?.attachments || []).filter((a) => !a.deleted);
            if (usableAtts.length) {
                basisBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), usableAtts.map((att) => renderFileRow(att, c))));
                if (latestMat.body) basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                    A.el('div', 'sbui-ug-prose-label', '材料说明（' + fmtMin(latestMat.created_at) + '）'),
                    A.el('div', '', latestMat.body),
                ]));
            } else if (matCard.declaration) {
                basisBox.appendChild(A.append(A.el('div', 'sbui-ug-nobasis'), [
                    A.el('strong', '', '无书面依据说明'),
                    prose(matCard.declaration.reason),
                ]));
            } else if (latestMat?.body) {
                basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                    A.el('div', 'sbui-ug-prose-label', '已保存说明（尚缺附件）'),
                    A.el('div', '', latestMat.body),
                ]));
            } else {
                basisBox.appendChild(A.el('div', 'sbui-ug-empty', cfg.emptyHint));
            }
            if (cfg.confirmKey === 'initiation' && draftView?.submit_block?.message) {
                basisBox.appendChild(A.hint('当前不能发起确认：' + draftView.submit_block.message));
            }
        }

        // PM 操作区（按阶段状态精确呈现）
        const pmBtns = A.row();
        if (isDone) {
            if (canCreateDraft) pmBtns.appendChild(A.command('重新发起新一版确认', (cc) => A.createPackageDraft(detail, confCard, pkg, cc), '', c));
            if (draftVer) pmBtns.appendChild(A.link('继续编辑新草稿', { project: detail.project.id, tab: 'packages', version: draftVer.id }, 'primary'));
            if (matCard.actions?.upload && !matCard.complete) pmBtns.appendChild(A.button('补传' + cfg.matShort, () => materialForm(detail, materials, material, c, matCard)));
        } else if (pending) {
            if (canWithdraw) pmBtns.appendChild(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c));
        } else {
            if (canLaunch) {
                pmBtns.appendChild(A.command(cfg.quickLabel, (cc) => A.quickAcceptance(detail, node, materials, packages, cc), 'primary', c));
            }
            if (matCard.actions?.upload) {
                pmBtns.appendChild(A.button(latestMat ? '再传一版' + cfg.matShort : '上传' + cfg.matShort, () => materialForm(detail, materials, material, c, matCard)));
            }
            if (cfg.confirmKey === 'initiation' && matCard.actions?.mark_not_applicable) {
                pmBtns.appendChild(A.command('填写无书面依据原因', (cc) => markMaterialCard(matCard, cc), '', c));
            }
            if (cfg.confirmKey === 'initiation' && matCard.actions?.restore_applicable) {
                pmBtns.appendChild(A.command('撤销无书面依据声明', (cc) => restoreMaterialCard(matCard, cc), '', c));
            }
            if (draftVer) pmBtns.appendChild(A.link('进入确认草稿', { project: detail.project.id, tab: 'packages', version: draftVer.id }));
        }
        if (pmBtns.childElementCount) basisBox.appendChild(pmBtns);

        if (versionsDesc.length > 1 || (isDone && versionsDesc.length > 0)) {
            const hist = A.el('div', 'sbui-stack');
            for (const v of versionsDesc) {
                const vLabel = 'v' + v.version_no + (v.created_at ? ' · ' + fmtMin(v.created_at) : '') + (matCard.after_confirmation_version_ids?.includes(v.id) ? ' · 确认后补充' : '');
                hist.appendChild(A.append(A.el('div', 'sbui-dtl-hist-item'), [
                    A.row(A.el('strong', '', vLabel), A.link('查看版本', { project: detail.project.id, tab: 'materials', material_version: v.id })),
                    v.body ? prose(v.body) : null,
                    (v.attachments || []).length ? A.attachmentList(v.attachments, c) : null,
                ]));
            }
            basisBox.appendChild(A.disclosure('材料历史版本（共 ' + versionsDesc.length + ' 版）', hist));
        }
        host.appendChild(basisBox);

        // 4. 各方确认进度区
        const signerBox = A.el('div', 'sbui-dtl-section');
        signerBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '确认方与进度'),
            A.el('span', 'sbui-muted', confirmedCount + ' / ' + totalCount + ' 已确认'),
        ]));
        signerBox.appendChild(renderSignersList(tasks, detail, { dual: false, signerField: cfg.signerField, signerRoleLabel: cfg.signerRoleLabel, canReissue: canWithdraw }, pending, c).list);
        host.appendChild(signerBox);

        // 5. 过程时间记录
        const timeline = [];
        for (const v of (material?.versions || [])) {
            const fileLabel = docsHeadline(v.attachments, false, '文字说明');
            timeline.push({ at: v.created_at, order: 10, tone: 'info', title: '上传' + cfg.matShort + '（v' + v.version_no + '）', actor: v.created_by_name, detail: fileLabel });
        }
        if (matCard.declaration) {
            timeline.push({ at: matCard.declaration.created_at, order: 20, tone: 'warn', title: '声明无书面依据', actor: matCard.declaration.operator_name, detail: matCard.declaration.reason });
        }
        appendPackageTimeline(timeline, pkg, cfg.confirmKey === 'initiation' ? '立项确认' : '验收确认');
        host.appendChild(renderDrawerTimeline(timeline));
        return host;
    }

    async function requirementsDocDrawer(detail, node, reqCard, materials, packages, c) {
        const pkg = (packages.packages || []).find((item) => item.type === 'overall' && item.batch_id === null);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || null;
        const isDone = !!effective && !pending;
        const rawReq = reqCard.raw_requirements || { latest_version: null, review: null, reviews: [], actions: {} };
        const rawLatest = rawReq.latest_version || null;
        const rawReview = rawReq.review || null;
        const rawActions = rawReq.actions || {};
        const rawMat = (materials.materials || []).find((m) => m.node_id === node.id && m.material_key === 'raw-requirements');
        const fullMat = (materials.materials || []).find((m) => m.id === reqCard.material_id);
        const fullVersionsDesc = (fullMat?.versions || []).slice().reverse();
        const fullLatest = fullVersionsDesc[0] || null;
        const fullReady = reqCard.complete === true;
        const pmTag = rolePair('PM', detail.project?.pm_name);
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly;

        const host = A.el('div', 'sbui-dtl-wrap');

        // 顶部状态条
        const topBadge = isDone ? A.badge('✓ 已确认锁定', 'green')
            : pending ? A.badge('待双确认 · 快照已冻结', 'blue')
                : fullReady ? A.badge('完整需求文档已就绪', 'green')
                    : rawReview?.status === 'returned' ? A.badge('原始需求已退回补充', 'red')
                        : rawReview?.status === 'acked' ? A.badge('PM 已接手 · 待传完整文档', 'amber')
                            : rawLatest ? A.badge('待 PM 确认原始需求', 'amber')
                                : A.badge('待需求方上传原始需求', 'amber');
        host.appendChild(A.append(A.el('div', 'sbui-dtl-status-bar'), [
            A.append(A.el('div', 'sbui-ug-head-left'), [topBadge]),
            A.link('前往「项目计划与确认」→', { project: detail.project.id, tab: 'plan', node: node.id, card: 'project-plan' }),
        ]));

        // 步骤 1：原始需求说明（溯源留底）
        const rawBox = A.el('div', 'sbui-dtl-section' + (rawReview?.status === 'acked' ? ' is-ok' : rawReview?.status === 'returned' ? ' is-err' : ''));
        rawBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '① 原始需求说明（溯源留底）'),
            A.el('span', 'sbui-muted', rawLatest ? '最新 v' + rawLatest.version_no : '需求方上传'),
        ]));
        if (!rawLatest) {
            rawBox.appendChild(A.el('div', 'sbui-ug-empty', '请需求方先上传原始需求说明（Word / PDF / 截图或文字简述），作为业务诉求溯源留底。'));
            if (rawActions.upload === true) {
                rawBox.appendChild(A.row(A.command(isPmSide ? '代需求方上传原始需求' : '上传原始需求说明', (cc) => rawRequirementsForm(detail, node, rawReq, cc), 'primary', c)));
            }
        } else {
            const rawAtts = (rawLatest.attachments || []).filter((a) => !a.deleted);
            if (rawAtts.length) rawBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), rawAtts.map((att) => renderFileRow(att, c))));
            if (rawLatest.body) rawBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '业务诉求简述（' + (cleanRoleName(rawLatest.created_by_name) || '成员') + ' · ' + fmtMin(rawLatest.created_at) + '）'),
                A.el('div', '', rawLatest.body),
            ]));
            if (rawReview?.status === 'acked') {
                rawBox.appendChild(A.el('div', 'sbui-req-note is-ok', '✓ PM ' + (cleanRoleName(rawReview.by) || '') + ' 已阅并接手整理（' + fmtMin(rawReview.at) + '）' + (rawReview.note ? '：' + rawReview.note : '')));
            } else if (rawReview?.status === 'returned') {
                rawBox.appendChild(A.el('div', 'sbui-req-note is-err', 'PM 退回补充（' + fmtMin(rawReview.at) + '）：' + (rawReview.reason || '请补充原始需求')));
            } else if (rawActions.ack === true) {
                // 签字类：收悉 / 退回绑定用户页面上看到的那一版原始需求（version_id = rawLatest.id）；期间有新版则服务端 409
                const shownRawVersionId = rawLatest.id;
                const ackBtn = A.command('✓ 已阅并接手整理', async (cc) => {
                    try { await A.request('/nodes/' + node.id + '/materials/raw-requirements/ack', { method: 'POST', body: { version_id: shownRawVersionId } }, cc); } catch (err) { if (await reloadOnConflict(err, cc)) return; throw err; }
                    await A.renderThenNotice(cc, '已确认收悉原始需求，请继续整理并上传完整需求文档。');
                }, 'primary', c);
                const retBtn = A.command('有疑问 / 退回补充', (cc) => returnRawRequirementsDialog(node, cc, shownRawVersionId), 'danger', c);
                rawBox.appendChild(A.row(ackBtn, retBtn));
            } else if (!isDone && !pending) {
                rawBox.appendChild(A.hint('已上传原始需求，等待 ' + pmTag + ' 确认收悉并接手整理。'));
            }
            if (rawActions.upload === true) {
                rawBox.appendChild(A.row(A.command(rawReview?.status === 'returned' ? '重新上传原始需求说明' : '补充新版原始需求', (cc) => rawRequirementsForm(detail, node, rawReq, cc), rawReview?.status === 'returned' ? 'primary' : '', c)));
            }
            // F6（301 M5）：历史版本入口——每个原始需求版本一行，收悉 / 退回记录按其 version_id 挂在对应版本下
            const rawVersionsDesc = (rawMat?.versions || []).slice().reverse();
            if (rawVersionsDesc.length > 1 || (rawReq.reviews || []).length) {
                const hist = A.el('div', 'sbui-stack');
                const reviewLine = (x, fallbackVersionNo) => A.el('div', 'sbui-req-note ' + (x.status === 'acked' ? 'is-ok' : 'is-err'),
                    (x.status === 'acked' ? '✓ 已确认收悉' : '已退回补充') + '（' + (x.version_no || fallbackVersionNo ? 'v' + (x.version_no || fallbackVersionNo) + ' · ' : '') + (cleanRoleName(x.by) || '—') + ' · ' + fmtMin(x.at) + '）' + (x.status === 'acked' ? (x.note ? '：' + x.note : '') : (x.reason ? '：' + x.reason : '')));
                // FB-2b LOW-10：没有 version_id（旧数据）或对不上任何版本的收悉 / 退回记录，不能被悄悄丢掉，归入「未关联版本的记录」一组
                const knownVersionIds = new Set(rawVersionsDesc.map((v) => Number(v.id)));
                const unlinked = (rawReq.reviews || []).filter((x) => !x.version_id || !knownVersionIds.has(Number(x.version_id)));
                if (unlinked.length) {
                    hist.appendChild(A.append(A.el('div', 'sbui-dtl-hist-item sbui-req-unlinked'), [
                        A.row(A.el('strong', '', '未关联版本的记录')),
                        ...unlinked.map((x) => reviewLine(x, null)),
                    ]));
                }
                for (const v of rawVersionsDesc) {
                    const events = (rawReq.reviews || []).filter((x) => Number(x.version_id) === Number(v.id));
                    hist.appendChild(A.append(A.el('div', 'sbui-dtl-hist-item'), [
                        A.row(A.el('strong', '', 'v' + v.version_no + (v.created_at ? ' · ' + fmtMin(v.created_at) : '')), A.link('查看版本', { project: detail.project.id, tab: 'materials', material_version: v.id })),
                        v.body ? prose(v.body) : null,
                        ...events.map((x) => reviewLine(x, v.version_no)),
                    ]));
                }
                rawBox.appendChild(A.disclosure('原始需求历史版本与收悉 / 退回记录（共 ' + rawVersionsDesc.length + ' 版）', hist));
            }
        }
        host.appendChild(rawBox);

        // 步骤 2：完整需求文档（PM 整理，开发与验收执行口径）
        const fullBox = A.el('div', 'sbui-dtl-section' + (fullReady ? ' is-ok' : ''));
        fullBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '② 完整需求文档（开发与验收口径）'),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已确认冻结' : pending ? '待确认快照' : pmTag),
        ]));
        if (isDone || pending) {
            const frozenDocs = Array.isArray(activeVer?.documents) ? activeVer.documents : [];
            if (frozenDocs.length) fullBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), frozenDocs.map((att) => renderFileRow(att, c))));
            if (activeVer?.text_preview) fullBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '本期需求范围与边界'),
                A.el('div', '', activeVer.text_preview),
            ]));
            if ((reqCard.after_confirmation_version_ids || []).length) fullBox.appendChild(A.row(A.badge('含确认后补充版本', 'amber')));
        } else if (fullLatest) {
            const atts = (fullLatest.attachments || []).filter((a) => !a.deleted);
            if (atts.length) fullBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), atts.map((att) => renderFileRow(att, c))));
            if (fullLatest.body) fullBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '需求范围简述（' + fmtMin(fullLatest.created_at) + '）'),
                A.el('div', '', fullLatest.body),
            ]));
            if (reqCard.actions?.upload) {
                fullBox.appendChild(A.row(A.button('更新完整需求文档', () => materialForm(detail, materials, fullMat, c, reqCard))));
            }
        } else {
            fullBox.appendChild(A.el('div', 'sbui-ug-empty', rawReview?.status === 'acked'
                ? 'PM 已接手整理，请上传完整需求文档（至少 1 份附件），作为开发与验收执行口径。'
                : '待需求方上传原始需求并经 PM 确认后，由 PM 整理上传完整需求文档。'));
            if (reqCard.actions?.upload) {
                fullBox.appendChild(A.row(A.button('上传完整需求文档', () => materialForm(detail, materials, fullMat, c, reqCard), rawReview?.status === 'acked' ? 'primary' : '')));
            }
        }
        if (fullVersionsDesc.length > 1) {
            const hist = A.el('div', 'sbui-stack');
            for (const v of fullVersionsDesc) {
                hist.appendChild(A.row(
                    A.el('span', '', '第 ' + v.version_no + ' 版 · ' + fmtMin(v.created_at)),
                    A.link('查看版本', { project: detail.project.id, tab: 'materials', material_version: v.id })
                ));
            }
            fullBox.appendChild(A.disclosure('完整需求文档历史（共 ' + fullVersionsDesc.length + ' 版）', hist));
        }
        host.appendChild(fullBox);

        // 过程时间记录
        const timeline = [];
        for (const v of (rawMat?.versions || [])) {
            timeline.push({ at: v.created_at, order: 10, tone: 'info', title: '上传原始需求说明（v' + v.version_no + '）', actor: v.created_by_name, detail: docsHeadline(v.attachments, false, '文字诉求') });
        }
        for (const rv of (rawReq.reviews || [])) {
            timeline.push({
                at: rv.at, order: 15,
                tone: rv.status === 'acked' ? 'done' : 'err',
                title: rv.status === 'acked' ? 'PM 确认收悉原始需求' : 'PM 退回原始需求请补充',
                actor: rv.by,
                detail: rv.status === 'acked' ? (rv.note || '') : (rv.reason || ''),
            });
        }
        for (const v of (fullMat?.versions || [])) {
            timeline.push({ at: v.created_at, order: 25, tone: 'info', title: '上传完整需求文档（v' + v.version_no + '）', actor: v.created_by_name, detail: docsHeadline(v.attachments, false, '') });
        }
        appendPackageTimeline(timeline, pkg, '需求与计划双确认');
        host.appendChild(renderDrawerTimeline(timeline));
        return host;
    }

    async function planConfirmDrawer(detail, node, reqCard, planCard, materials, packages, c) {
        const pkg = (packages.packages || []).find((item) => item.type === 'overall' && item.batch_id === null);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || draftVer || null;
        const isDone = !!effective && !pending;
        const tasks = Array.isArray(activeVer?.tasks) ? activeVer.tasks : [];
        const hasObjection = !!pending && tasks.some((t) => t.status === 'objected' || t.status === 'rejected');
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const devParties = (detail.parties || []).filter((p) => p.side === 'dev');
        const demandLeaders = demandParties.map((p) => cleanRoleName(p.owner?.name)).filter(Boolean);
        const confirmedCount = tasks.length ? tasks.filter((t) => t.status === 'confirmed').length : (isDone ? Math.max(1, (effective?.confirmers || []).length) : 0);
        const totalExpected = tasks.length || Math.max(2, demandParties.length + Math.max(1, devParties.length));
        const initDone = (packages.packages || []).some((p) => p.type === 'initiation' && p.versions.some((v) => v.status === 'effective'));
        const canCreateDraft = pkg ? pkg.actions?.new_version === true : (packages.actions?.create_package_types || []).includes('overall');
        // F11：发起 / 撤回按服务端对该版本的动作标志（版本详情 actions.edit / actions.withdraw），不用身份推算
        const draftLoaded = await loadVersionView(draftVer && draftVer.id, c);
        const pendingLoaded = await loadVersionView(pending && pending.id, c);
        const draftDetail = draftLoaded.view;
        const pendingDetail = pendingLoaded.view;
        A.assertCurrent(c);
        const canLaunch = draftVer ? draftDetail?.actions?.edit === true : canCreateDraft;
        const canWithdraw = pendingDetail?.actions?.withdraw === true;

        const host = A.el('div', 'sbui-dtl-wrap');

        // 1. 顶部状态条
        const topBadge = isDone ? A.badge('✓ 已完成 · 原定计划已锁定', 'green')
            : hasObjection ? A.badge('有异议 · 待调整重发', 'red')
                : pending ? A.badge('待双确认（' + confirmedCount + '/' + totalExpected + '）', 'blue')
                    : planCard.complete ? A.badge('周期已设 · 待发起双确认', 'amber')
                        : A.badge('待设置开发周期', 'amber');
        const topLinks = A.el('div', 'sbui-ug-head-right');
        if (activeVer && activeVer.status !== 'draft') {
            topLinks.appendChild(A.link('查看确认单 / 归档', { project: detail.project.id, tab: 'packages', version: activeVer.id }));
        }
        host.appendChild(A.append(A.el('div', 'sbui-dtl-status-bar'), [
            A.append(A.el('div', 'sbui-ug-head-left'), [
                topBadge,
                activeVer && activeVer.version_no > 1 ? A.badge('第 ' + activeVer.version_no + ' 版', 'neutral') : null,
            ]),
            topLinks,
        ]));
        const planVersionNote = effectivePendingNote(effective, pending);
        if (planVersionNote) host.appendChild(planVersionNote);
        if (draftLoaded.failed || pendingLoaded.failed) host.appendChild(versionViewDegradedHint());

        // 2. 轮到当前用户确认时：抽屉顶部原地确认块（含完整需求文档附件预览 + 里程碑排期 + 确认/异议）
        const decidableData = await loadDecidableTasks(pending, c);
        for (const td of decidableData) host.appendChild(inlineConfirmPanel(td, detail, c));

        // 3. 开发周期与关联需求文档区
        const planBox = A.el('div', 'sbui-dtl-section');
        planBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '开发周期与关联需求文档'),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '原定计划已锁定' : pending ? '排期已冻结' : '草稿可调整'),
        ]));
        const reqNodes = planCard.required_plan_nodes || [];
        if (reqNodes.length) {
            const pList = A.el('div', 'sbui-plan-summary');
            for (const rn of reqNodes) {
                const ok = !!(rn.planned_start && rn.planned_end);
                pList.appendChild(A.append(A.el('div', 'sbui-plan-summary-row' + (ok ? ' done' : ' missing')), [
                    A.el('span', 'sbui-plan-summary-name', (ok ? '✓ ' : '○ ') + rn.name),
                    A.el('span', 'sbui-muted', ok ? rn.planned_start + ' → ' + rn.planned_end : '待设置预计完成日'),
                ]));
            }
            planBox.appendChild(pList);
        } else if (planCard.plan_blocked) {
            planBox.appendChild(A.hint(planCard.plan_blocked));
        }

        // 关联的完整需求文档摘要（非本人确认态也方便直接预览核对）
        // F2：确认块默认折叠，预览内容不再因「有可确认任务」而隐藏
        {
            if (isDone || pending) {
                const docs = Array.isArray(activeVer?.documents) ? activeVer.documents : [];
                if (docs.length) planBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), docs.map((att) => renderFileRow(att, c))));
                if (activeVer?.text_preview) planBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                    A.el('div', 'sbui-ug-prose-label', '本期范围说明'),
                    A.el('div', '', activeVer.text_preview),
                ]));
            } else {
                const fullMat = (materials.materials || []).find((m) => m.id === reqCard?.material_id);
                const fullLatest = fullMat?.versions?.length ? fullMat.versions[fullMat.versions.length - 1] : null;
                const atts = (fullLatest?.attachments || []).filter((a) => !a.deleted);
                if (atts.length) {
                    planBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), atts.map((att) => renderFileRow(att, c))));
                } else {
                    planBox.appendChild(A.row(
                        A.el('span', 'sbui-muted', '尚未上传完整需求文档'),
                        A.link('去「需求文档」上传 →', { project: detail.project.id, tab: 'plan', node: node.id, card: 'requirements-document' })
                    ));
                }
            }
        }

        // 4. 各方确认进度区
        const signerBox = A.el('div', 'sbui-dtl-section');
        signerBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '需求方 & 开发方共同确认'),
            A.el('span', 'sbui-muted', confirmedCount + ' / ' + totalExpected + ' 已确认'),
        ]));
        const signerBuilt = renderSignersList(tasks, detail, { dual: true, signerField: 'delegate', signerRoleLabel: '需求方负责人', canReissue: canWithdraw }, pending, c);
        signerBox.appendChild(signerBuilt.list);
        if (demandLeaders.length) {
            signerBox.appendChild(A.el('div', 'sbui-req-cc', 'PM 可在确认详情手动知会需求方领导（' + demandLeaders.join('、') + '）。'));
        }

        // PM 操作按钮放在计划区底部
        if (!isDone && !pending) {
            const pmBtns = A.row();
            const planNodes = A.state.plan?.nodes || [];
            const canQuickSet = reqNodes.some((rn) => {
                const found = planNodes.find((n) => n.id === rn.node_id);
                return found && found.actions?.schedule_plan === true && found.plan_write_mode === 'draft';
            });
            if (canQuickSet) {
                pmBtns.appendChild(A.command(planCard.complete ? '调整开发周期' : '一键设置开发周期', (cc) => quickScopePlanDialog(detail, planCard, cc), planCard.complete ? '' : 'primary', c));
            }
            const missing = [];
            if (!initDone) missing.push('立项确认生效');
            if (!reqCard?.complete) missing.push('完整需求文档');
            if (!planCard.complete) missing.push('开发周期排期');
            for (const mc of signerBuilt.missingConfirmers) missing.push('配置' + mc);
            if (canLaunch) {
                // F10：按钮是否可点由服务端标志（canLaunch）决定，前端推算的「缺项」只作提示、不禁用按钮；真正的前置由服务端提交时裁定并给出原因
                const launchBtn = A.command('一键发起需求与计划双确认', (cc) => A.quickOverall(detail, node, materials, packages, cc), 'primary', c);
                if (missing.length) launchBtn.title = '提示：当前可能尚缺 ' + missing.join('、') + '，提交时以服务端检查为准';
                pmBtns.appendChild(launchBtn);
                if (draftVer) pmBtns.appendChild(A.link('进入确认草稿', { project: detail.project.id, tab: 'packages', version: draftVer.id }));
            }
            if (missing.length) planBox.appendChild(A.hint('发起双确认前尚缺：' + missing.join('、') + '。'));
            if (pmBtns.childElementCount) planBox.appendChild(pmBtns);
        } else if (pending && canWithdraw) {
            planBox.appendChild(A.row(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c)));
        }

        host.appendChild(planBox);
        host.appendChild(signerBox);

        // 5. 过程时间记录（包含里程碑排期时间 + 需求文档上传 + 发起与各方确认时间）
        const timeline = [];
        try {
            const evRes = await A.request('/projects/' + detail.project.id + '/events?limit=100', null, c);
            const reqNodeMap = new Map(reqNodes.map((rn) => [rn.node_id, rn.name]));
            for (const ev of (evRes.items || [])) {
                if (ev.event_type === 'node_plan_set' && reqNodeMap.has(ev.object_id)) {
                    timeline.push({ at: ev.created_at, order: 20, tone: 'info', title: '设置「' + reqNodeMap.get(ev.object_id) + '」计划日期', actor: ev.operator_name });
                }
            }
        } catch (err) {
            // 事件接口偶发异常不影响主流程展示；但视图已过期 / 请求被取消不能吞（F16），否则旧视图会继续往下写
            if (err && (err.stale || err.name === 'AbortError')) throw err;
        }
        A.assertCurrent(c);
        appendPackageTimeline(timeline, pkg, '需求与计划双确认');
        host.appendChild(renderDrawerTimeline(timeline));
        return host;
    }

    async function closingGateDrawer(detail, node, confCard, materials, packages, c) {
        const pkg = (packages.packages || []).find((item) => item.type === 'closing' && item.batch_id === null);
        const pending = pkg?.versions?.find((v) => v.status === 'pending') || null;
        const draftVer = pkg?.versions?.find((v) => v.status === 'draft') || null;
        const effective = pkg?.versions?.find((v) => v.status === 'effective') || null;
        const activeVer = pending || effective || draftVer || null;
        const isDone = !!effective && !pending;
        const tasks = Array.isArray(activeVer?.tasks) ? activeVer.tasks : [];
        const hasObjection = !!pending && tasks.some((t) => t.status === 'objected' || t.status === 'rejected');
        const demandParties = (detail.parties || []).filter((p) => p.side === 'demand');
        const confirmedCount = tasks.length ? tasks.filter((t) => t.status === 'confirmed').length : (isDone ? Math.max(1, (effective?.confirmers || []).length) : 0);
        const totalCount = tasks.length || Math.max(1, demandParties.length);
        const canCreateDraft = pkg ? pkg.actions?.new_version === true : (packages.actions?.create_package_types || []).includes('closing');

        const host = A.el('div', 'sbui-dtl-wrap');
        const topBadge = isDone ? A.badge('✓ 已完成 · 已生效', 'green')
            : hasObjection ? A.badge('有异议 · 待调整', 'red')
                : pending ? A.badge('待确认（' + confirmedCount + '/' + totalCount + '）', 'blue')
                    : draftVer ? A.badge('草稿待发起', 'amber')
                        : A.badge('未发起', 'amber');
        const topLinks = A.el('div', 'sbui-ug-head-right');
        if (activeVer && activeVer.status !== 'draft') {
            topLinks.appendChild(A.link('查看确认单 / 归档', { project: detail.project.id, tab: 'packages', version: activeVer.id }));
        }
        host.appendChild(A.append(A.el('div', 'sbui-dtl-status-bar'), [
            A.append(A.el('div', 'sbui-ug-head-left'), [topBadge]),
            topLinks,
        ]));

        const closingNote = effectivePendingNote(effective, pending);
        if (closingNote) host.appendChild(closingNote);
        const decidableData = await loadDecidableTasks(pending, c);
        for (const td of decidableData) host.appendChild(inlineConfirmPanel(td, detail, c));
        // F11：撤回按服务端对该版本的动作标志（版本详情 actions.withdraw）
        const closingPendingLoaded = await loadVersionView(pending && pending.id, c);
        const closingPendingView = closingPendingLoaded.view;
        A.assertCurrent(c);
        if (closingPendingLoaded.failed) host.appendChild(versionViewDegradedHint());
        const canWithdrawClosing = closingPendingView?.actions?.withdraw === true;

        const infoBox = A.el('div', 'sbui-dtl-section');
        infoBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '结项确认内容'),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已生效' : pending ? '待确认' : '准备中'),
        ]));
        if (activeVer?.text_preview) {
            infoBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '结项说明'),
                A.el('div', '', activeVer.text_preview),
            ]));
        } else if (!activeVer) {
            infoBox.appendChild(A.hint('各批次正式上线并完成全项目必做事项后，由 PM 建立结项确认草稿并提交需求方领导确认。'));
        }
        const ops = A.row();
        if (draftVer) ops.appendChild(A.link('进入结项确认草稿', { project: detail.project.id, tab: 'packages', version: draftVer.id }, 'primary'));
        else if (pending && canWithdrawClosing) ops.appendChild(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c));
        else if (canCreateDraft) ops.appendChild(A.command(isDone ? '重新发起结项确认' : '建立结项确认草稿', (cc) => A.createPackageDraft(detail, confCard, pkg, cc), isDone ? '' : 'primary', c));
        if (ops.childElementCount) infoBox.appendChild(ops);
        host.appendChild(infoBox);

        const signerBox = A.el('div', 'sbui-dtl-section');
        signerBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '需求方领导确认'),
            A.el('span', 'sbui-muted', confirmedCount + ' / ' + totalCount + ' 已确认'),
        ]));
        signerBox.appendChild(renderSignersList(tasks, detail, { dual: false, signerField: 'owner', signerRoleLabel: '需求方领导', canReissue: canWithdrawClosing }, pending, c).list);
        host.appendChild(signerBox);

        const timeline = [];
        appendPackageTimeline(timeline, pkg, '结项确认');
        host.appendChild(renderDrawerTimeline(timeline));
        return host;
    }

    function stageCardView(detail, node, data, packageData, initiationDraft, c, cardKey) {
        const panels = [];
        const nodeCards = data.cards.filter((item) => item.node_id === node.id);
        const consumed = new Set();
        if (!cardKey && node.batch_id === null && node.template_key === 'p_overall') {
            const reqCard = nodeCards.find((item) => item.key === 'requirements-document');
            const planCard = nodeCards.find((item) => item.key === 'project-plan');
            const confCard = nodeCards.find((item) => item.key === 'overall' && item.kind === 'confirmation');
            if (reqCard && planCard && confCard) {
                consumed.add(reqCard.key);
                consumed.add(planCard.key);
                consumed.add(confCard.key);
                panels.push(compactRequirementsDocCard(detail, node, reqCard, data, packageData, c));
                panels.push(compactPlanConfirmCard(detail, node, reqCard, planCard, packageData, c));
            }
        }
        for (const card of nodeCards) {
            if (cardKey && card.key !== cardKey) continue;
            if (!cardKey && consumed.has(card.key)) continue;
            if (!cardKey) {
                const pair = UNIFIED_GATES.find((g) => g.materialKey === card.key);
                if (pair) {
                    const confCard = nodeCards.find((item) => item.key === pair.confirmKey && item.kind === 'confirmation');
                    if (confCard) {
                        consumed.add(confCard.key);
                        panels.push(compactGateCard(pair, detail, node, card, confCard, data, packageData, c));
                        continue;
                    }
                }
            }
            const resp = cardResponsibility(detail, card);
            const ownerLine = A.append(A.el('div', 'sbui-card-owner'), resp.lines.map((line) => A.el('span', '', line)));
            const basis = card.key === 'initiation-basis';
            const declarationStatus = basis ? '已声明无书面依据' : '不适用';
            const initiationEffective = basis && packageData.packages.some((item) => item.type === 'initiation' && item.versions.some((v) => v.status === 'effective'));
            const isMarkedNa = !basis && !!card.declaration;
            const isDoneMaterial = card.kind === 'material' && card.complete && !isMarkedNa && !(card.declaration && !initiationEffective);
            const status = card.complete ? (card.declaration && !initiationEffective ? declarationStatus : isDoneMaterial ? '✓ 已完成' : '已完成') : card.required ? (card.kind === 'material' ? '待补材料' : '未完成') : '推荐';
            const statusTone = isMarkedNa ? 'neutral' : card.complete ? (card.declaration && !initiationEffective ? 'amber' : 'green') : card.required ? 'amber' : 'neutral';
            const content = [];
            const cardActions = A.el('div', 'sbui-card-actions');
            let cardMyTurn = false;
            let cardObjected = false;
            if (card.kind === 'material') {
                content.push(A.row(A.badge(status, statusTone)));
                content.push(ownerLine);
                const material = data.materials.find((item) => item.id === card.material_id);
                const versionsDesc = (material?.versions || []).slice().reverse();
                const latest = versionsDesc[0] || null;
                if (basis && cardKey) {
                    for (const v of versionsDesc) {
                        const label = 'v' + v.version_no + (card.after_confirmation_version_ids.includes(v.id) ? ' · 确认之后的版本' : '');
                        const link = A.link(label, { project: detail.project.id, tab: 'materials', material_version: v.id });
                        content.push(A.disclosure(card.name + ' ' + label, A.append(A.el('div'), [link, prose(v.body), A.attachmentList(v.attachments, c)])));
                    }
                } else if (latest) {
                    const atts = (latest.attachments || []).filter((a) => !a.deleted);
                    let headline = '';
                    if (atts.length) {
                        const firstName = atts[0].masked ? '受控遮蔽附件' : (atts[0].name || atts[0].original_name || '已上传附件');
                        headline = atts.length > 1 ? firstName + ' 等 ' + atts.length + ' 个附件' : firstName;
                    } else if (latest.body && latest.body.trim()) {
                        const chars = Array.from(latest.body.trim().replace(/\s+/g, ' '));
                        headline = chars.length > 36 ? chars.slice(0, 36).join('') + '…' : chars.join('');
                    } else {
                        headline = '已上传材料';
                    }
                    const metaParts = [];
                    if (latest.created_at) metaParts.push('上传时间：' + latest.created_at.slice(0, 16));
                    if (versionsDesc.length > 1) metaParts.push('共 ' + versionsDesc.length + ' 版');
                    const summaryNodes = [A.el('span', 'sbui-material-summary-title', headline)];
                    if (metaParts.length) summaryNodes.push(A.el('span', 'sbui-muted', metaParts.join(' · ')));
                    if ((card.after_confirmation_version_ids || []).length) {
                        summaryNodes.push(A.row(A.badge('含确认后补充', 'amber')));
                    }
                    content.push(A.append(A.el('div', 'sbui-material-summary' + (card.complete ? ' is-done' : '')), summaryNodes));
                    if (cardKey) {
                        if (latest.body) content.push(prose(latest.body));
                        if ((latest.attachments || []).length) content.push(A.attachmentList(latest.attachments, c));
                        if (versionsDesc.length > 1) {
                            content.push(A.row(...versionsDesc.map((v) => A.link(
                                '第 ' + v.version_no + ' 版' + (card.after_confirmation_version_ids.includes(v.id) ? ' · 确认后' : ''),
                                { project: detail.project.id, tab: 'materials', material_version: v.id }
                            ))));
                        }
                    } else {
                        cardActions.appendChild(A.link('查看材料', { project: detail.project.id, tab: 'materials', material_version: latest.id }));
                    }
                }
                if (card.key === 'prototype-design' && !versionsDesc.length) {
                    content.push(A.hint('支持单页静态 HTML（.html / .htm）、图片、PDF、Axure .zip 原型包，或正文留存原型链接。'));
                }
                if (card.declaration) {
                    content.push(A.append(A.el('div', 'sbui-na-reason'), [
                        A.el('span', 'sbui-na-reason-label', basis ? '无书面依据说明' : '不适用原因'),
                        prose(card.declaration.reason),
                    ]));
                }
                if (isMarkedNa && card.actions.upload !== true) content.push(A.hint('已标为不适用，没有上传入口；需要上传请先「恢复为适用」。'));
                if (!card.complete && card.required && !card.actions.upload && !card.actions.mark_not_applicable) {
                    content.push(A.hint(resp.waitText));
                }
                if (card.actions.upload) {
                    if (basis && cardKey) content.push(materialForm(detail, data, material, c, card, true));
                    if (basis && !cardKey) cardActions.appendChild(A.link(material?.versions.length ? '再传一版立项依据' : '上传立项依据', { project: detail.project.id, tab: 'plan', node: node.id, card: card.key }, card.complete ? '' : 'primary'));
                    if (!basis) cardActions.appendChild(A.button(material?.versions.length ? '再传一版' : '上传材料', () => materialForm(detail, data, material, c, card), card.complete ? '' : 'primary'));
                }
                if (card.actions.mark_not_applicable) cardActions.appendChild(A.command(basis ? '填写无书面依据原因' : '标为不适用', (cc) => markMaterialCard(card, cc), '', c));
                if (card.actions.restore_applicable === true && (!basis || cardKey)) cardActions.appendChild(A.command(basis ? '撤销无书面依据声明' : '恢复为适用', (cc) => restoreMaterialCard(card, cc), '', c));
                if (card.actions.remove_card === true) cardActions.appendChild(A.command('删除卡片', (cc) => removeMaterialCard(detail, card, cc, cardKey), 'danger', c));
            } else if (card.kind === 'confirmation') {
                const pkg = packageData.packages.find((item) => item.type === card.key && item.batch_id === card.batch_id);
                const open = pkg?.versions.find((v) => ['draft', 'pending'].includes(v.status));
                const effective = pkg?.versions.find((v) => v.status === 'effective');
                const draft = initiationDraft?.version.id === open?.id ? initiationDraft : null;
                const stageUnmet = data.cards.filter((item) => item.node_id === node.id && item.key !== card.key && item.required && !item.complete);
                const canCreateDraft = pkg ? pkg.actions.new_version : packageData.actions.create_package_types.includes(card.key);
                const openTasks = Array.isArray(open?.tasks) ? open.tasks : [];
                const myDec = open?.status === 'pending' ? openTasks.filter((t) => t.can_decide === true) : [];
                cardMyTurn = myDec.length > 0;
                cardObjected = open?.status === 'pending' && openTasks.some((t) => t.status === 'objected' || t.status === 'rejected');
                const drawerLink = { project: detail.project.id, tab: 'plan', node: node.id, card: card.key };
                if (effective && !open) {
                    content.push(A.row(A.badge('✓ 已完成', 'green')));
                    content.push(ownerLine);
                    const receiptLines = [A.el('span', 'sbui-done-receipt-main', confirmReceipts[card.key] || '本项确认已完成')];
                    const confirmerNames = (effective.confirmers || [])
                        .map((item) => {
                            const clean = cleanRoleName(item && item.name);
                            return clean ? (item.by_admin_proxy ? clean + '（管理员代办）' : clean) : null;
                        })
                        .filter(Boolean);
                    if (confirmerNames.length) receiptLines.push(A.el('span', 'sbui-muted', '确认人：' + confirmerNames.join('、')));
                    const timePart = effective.effective_at ? '确认时间：' + effective.effective_at.slice(0, 16) : '';
                    const revisionPart = effective.version_no > 1 ? '第 ' + effective.version_no + ' 次确认' : '';
                    const metaText = [timePart, revisionPart].filter(Boolean).join(' · ');
                    if (metaText) receiptLines.push(A.el('span', 'sbui-muted', metaText));
                    content.push(A.append(A.el('div', 'sbui-done-receipt'), receiptLines));
                    cardActions.appendChild(A.link('查看记录与时间', drawerLink));
                }
                // F4：已生效后又有新版（草稿 / 待确认）时，卡片并列显示「已生效 vN（当前依据）」与新版状态，并给当前用户可做的动作，不把未批准新版当作当前
                if (effective && open) {
                    content.push(ownerLine);
                    content.push(effectivePendingNote(effective, open));
                }
                if (effective && open && !cardKey) {
                    cardActions.appendChild(open.status === 'pending'
                        ? A.link(cardMyTurn ? (myDec[0].decide_mode === 'admin' ? '代办确认 →' : '去确认 →') : '查看新版进度', drawerLink, cardMyTurn || cardObjected ? 'primary' : '')
                        : A.link('进入确认草稿', { project: detail.project.id, tab: 'packages', version: open.id }, 'primary'));
                }
                if (open?.status === 'draft' && (!effective || cardKey)) {
                    const blocked = draft?.submit_block?.message;
                    content.push(A.row(A.badge(open.version_no > 1 ? '草稿待发起 · 第 ' + open.version_no + ' 次' : '草稿待发起', 'amber')));
                    if (!effective) content.push(ownerLine);
                    if (draft?.actions.submit === true) content.push(A.hint('草稿 · 可提交'));
                    else if (blocked) content.push(A.hint('草稿 · 当前不能发起确认：' + blocked));
                    else if (stageUnmet.length) content.push(A.hint('尚需先完成本阶段：' + stageUnmet.map((item) => item.name).join('、')));
                    else content.push(A.hint('前置已齐，点开卡片核对正文后即可发起确认。'));
                    cardActions.appendChild(A.link('进入确认草稿', { project: detail.project.id, tab: 'packages', version: open.id }, 'primary'));
                } else if (open?.status === 'pending' && (!effective || cardKey)) {
                    content.push(A.row(A.badge(cardMyTurn ? (myDec[0].decide_mode === 'admin' ? '可代办确认' : '待我确认') : cardObjected ? '有异议 · 待调整' : '待各方确认', cardMyTurn ? 'amber' : cardObjected ? 'red' : 'blue')));
                    if (!effective) content.push(ownerLine);
                    content.push(A.hint(cardMyTurn ? '点开卡片即可核对内容并确认认可。' : '等待 ' + resp.signer + ' 确认，全部确认后生效。'));
                    cardActions.appendChild(A.link(cardMyTurn ? (myDec[0].decide_mode === 'admin' ? '代办确认 →' : '去确认 →') : '查看详情', drawerLink, cardMyTurn || cardObjected ? 'primary' : ''));
                }
                if (!open && !effective) {
                    content.push(A.row(A.badge('未发起', 'amber')));
                    content.push(ownerLine);
                    if (stageUnmet.length) content.push(A.hint('尚需先完成本阶段：' + stageUnmet.map((item) => item.name).join('、')));
                    else if (!canCreateDraft) content.push(A.hint('等待 ' + resp.pmLabel + ' 发起确认'));
                }
                if (canCreateDraft && !open) {
                    if (effective && ['initiation', 'batch_accept', 'closing'].includes(card.key)) {
                        if (cardKey) cardActions.appendChild(A.command('重新发起确认', (cc) => A.createPackageDraft(detail, card, pkg, cc), '', c));
                    } else {
                        cardActions.appendChild(A.command('建立确认草稿', (cc) => A.createPackageDraft(detail, card, pkg, cc), effective ? '' : 'primary', c));
                    }
                }
            } else if (card.kind === 'automatic' && card.key === 'project-plan') {
                content.push(A.row(A.badge(card.complete ? '✓ 已完成' : '未完成', card.complete ? 'green' : 'amber')));
                content.push(ownerLine);
                const reqNodes = card.required_plan_nodes || [];
                if (reqNodes.length) {
                    const list = A.el('div', 'sbui-plan-summary');
                    for (const rn of reqNodes) {
                        const ok = !!(rn.planned_start && rn.planned_end);
                        list.appendChild(A.append(A.el('div', 'sbui-plan-summary-row' + (ok ? ' done' : ' missing')), [
                            A.el('span', 'sbui-plan-summary-name', (ok ? '✓ ' : '○ ') + rn.name),
                            A.el('span', 'sbui-muted', ok ? rn.planned_start + ' → ' + rn.planned_end : '未设计划'),
                        ]));
                    }
                    content.push(list);
                } else if (card.plan_blocked) {
                    content.push(A.hint(card.plan_blocked));
                }
                if (!card.complete && (card.missing_plan_nodes || []).length) {
                    const planNodes = A.state.plan?.nodes || [];
                    const canQuickSet = card.missing_plan_nodes.some((m) => {
                        const found = planNodes.find((n) => n.id === m.node_id);
                        return found && found.actions?.schedule_plan === true && found.plan_write_mode === 'draft';
                    });
                    if (canQuickSet) cardActions.appendChild(A.command('一键设置关键节点计划', (cc) => quickScopePlanDialog(detail, card, cc), 'primary', c));
                    else content.push(A.hint(resp.waitText));
                }
            } else {
                content.push(A.row(A.badge(card.complete ? '✓ ' + status : status, statusTone)));
                content.push(ownerLine);
                if (!card.complete && resp.waitText) content.push(A.hint(resp.waitText));
            }
            if (cardActions.childElementCount) content.push(cardActions);
            const openLink = cardKey ? null : A.link('查看卡片', { project: detail.project.id, tab: 'plan', node: node.id, card: card.key });
            const panel = A.panel(card.name, content, openLink);
            panel.classList.add('sbui-stage-card');
            const isPendingConfirm = card.kind === 'confirmation' && !card.complete && packageData.packages.some((item) => item.type === card.key && item.batch_id === card.batch_id && item.versions.some((v) => v.status === 'pending'));
            if (isMarkedNa) panel.classList.add('is-na');
            else if (card.complete) panel.classList.add('is-done');
            else if (cardMyTurn) panel.classList.add('is-my-turn');
            else if (cardObjected) panel.classList.add('is-objected');
            else if (isPendingConfirm) panel.classList.add('is-pending');
            else if (card.required) panel.classList.add('is-todo');
            if (!card.required) panel.classList.add('recommended');
            if (!cardKey) makeCardClickable(panel, { project: detail.project.id, tab: 'plan', node: node.id, card: card.key });
            panels.push(panel);
        }
        return panels;
    }
    // 用户 12-14 定：「自建必做材料」不再作为一格和必做卡片平行摆放，收成一个小按钮，放在阶段页「必做事项」区域右上角（sysbuild-plan.js）。
    function createCardButton(node, data, c) {
        if (!data.nodes.find((item) => item.id === node.id)?.actions.create_card) return null;
        return A.command('＋ 自建必做材料', (cc) => {
            A.dialog('自建必做材料卡片', [{ name: 'name', label: '材料名称', max: 100, required: true }], async (value, lease) => {
                await A.request('/nodes/' + node.id + '/material-cards', { method: 'POST', body: { name: value.name } }, lease);
                await A.render();
            }, '建立卡片', cc);
        }, 'sbui-btn-xs', c);
    }

    function stageCardTitle(node, materials, key) {
        const pair = UNIFIED_GATES.find((g) => g.materialKey === key || g.confirmKey === key);
        if (pair) return pair.title;
        if (node.batch_id === null && node.template_key === 'p_overall') {
            if (key === 'requirements-document') return '需求文档';
            if (key === 'project-plan' || key === 'overall') return '项目计划与确认';
        }
        if (key === 'closing') return '结项确认';
        const found = (materials.cards || []).find((card) => card.node_id === node.id && card.key === key);
        return found ? found.name : '必须做的事';
    }

    async function stageCardDetail(detail, node, materials, key, c) {
        const nodeCards = (materials.cards || []).filter((card) => card.node_id === node.id);
        if (!nodeCards.some((card) => card.key === key)) throw new Error('该卡片不属于当前阶段');
        const packages = await A.request('/projects/' + detail.project.id + '/packages', null, c);
        const pair = UNIFIED_GATES.find((g) => g.materialKey === key || g.confirmKey === key);
        if (pair) {
            const matCard = nodeCards.find((card) => card.key === pair.materialKey);
            const confCard = nodeCards.find((card) => card.key === pair.confirmKey && card.kind === 'confirmation');
            if (matCard && confCard) {
                if (pair.confirmKey === 'initiation') {
                    return initiationGateDrawer(pair, detail, node, matCard, confCard, materials, packages, c);
                }
                return unifiedGateDrawer(pair, detail, node, matCard, confCard, materials, packages, null, c);
            }
        }
        if (node.batch_id === null && node.template_key === 'p_overall') {
            const reqCard = nodeCards.find((card) => card.key === 'requirements-document');
            const planCard = nodeCards.find((card) => card.key === 'project-plan');
            if (key === 'requirements-document' && reqCard) {
                return requirementsDocDrawer(detail, node, reqCard, materials, packages, c);
            }
            if ((key === 'project-plan' || key === 'overall') && planCard) {
                return planConfirmDrawer(detail, node, reqCard, planCard, materials, packages, c);
            }
        }
        if (key === 'closing') {
            const confCard = nodeCards.find((card) => card.key === 'closing' && card.kind === 'confirmation');
            if (confCard) return closingGateDrawer(detail, node, confCard, materials, packages, c);
        }
        const draft = key === 'initiation'
            ? packages.packages.find((pkg) => pkg.type === 'initiation')?.versions.find((version) => version.status === 'draft') : null;
        const draftLoaded = await loadVersionView(draft && draft.id, c);
        const draftView = draftLoaded.view;
        const wrap = A.append(A.el('div'), stageCardView(detail, node, materials, packages, draftView, c, key));
        if (draftLoaded.failed) wrap.prepend(versionViewDegradedHint());
        return wrap;
    }
    async function materialsTab(detail, params, c) {
        const data = A.state.materials;
        const host = A.el('div');
        const ops = A.row();
        if (data.nodes.some((n) => n.actions.create_version === true)) ops.appendChild(A.button('建立候选材料', () => materialForm(detail, data, null, c)));
        host.appendChild(A.panel('材料版本与采纳依据', [A.hint('各版内容与附件分别保留。下方列出哪些内容包引用了该版；候选最新版不会自动取代已确认内容。')], ops));
        const selected = params.has('material_version') ? A.id(params.get('material_version')) : null;
        const cardMaterials = new Set(data.cards.map((card) => card.material_id));
        const items = selected ? data.materials.filter((m) => m.versions.some((v) => v.id === selected)) : data.materials.filter((m) => !cardMaterials.has(m.id) && m.material_key !== 'raw-requirements');
        if (selected && !items.length) throw new Error('该材料版本不属于当前项目');
        if (selected) host.appendChild(A.row(A.link('查看全部材料', { project: detail.project.id, tab: 'materials' })));
        for (const material of items) {
            const node = data.nodes.find((n) => n.id === material.node_id);
            const part = A.panel(material.name + ' · ' + (node ? node.name : '所属节点'), null, material.actions.new_version === true && !cardMaterials.has(material.id) ? A.button('追加候选版本', () => materialForm(detail, data, material, c)) : null);
            for (const version of material.versions.slice().reverse()) {
                if (selected && version.id !== selected) continue;
                const uses = version.uses || [];
                part.appendChild(A.panel('v' + version.version_no + ' · ' + (uses.some((use) => use.status === 'effective') ? '已有生效包引用' : '候选 / 历史材料'), [
                    A.facts([['建立人', version.created_by_name], ['建立时间', version.created_at]]), prose(version.body), A.attachmentList(version.attachments, c),
                    A.table(['引用的内容包', '包版本状态', '操作'], uses.map((use) => [(packageTypes[use.package_type] || use.package_type) + ' v' + use.version_no, versionStates[use.status] || use.status, A.link('查看引用版本', { project: detail.project.id, tab: 'packages', version: use.package_version_id })])),
                ]));
            }
            host.appendChild(part);
        }
        if (!items.length) host.appendChild(A.panel('暂无材料版本', [A.hint('PM 可在允许维护的节点下建立候选材料。')]));
        return host;
    }
    A.registerTab('materials', '材料版本', materialsTab);
    A.stageCardView = stageCardView;
    A.createCardButton = createCardButton;
    A.stageCardTitle = stageCardTitle;
    A.stageCardDetail = stageCardDetail;
}());

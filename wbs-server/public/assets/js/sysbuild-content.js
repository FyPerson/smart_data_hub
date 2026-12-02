/* 候选材料；现行依据消费服务端明确引用的版本。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const versionStates = { draft: '草稿', pending: '待确认', effective: '已生效', superseded: '已被替代' };
    const packageTypes = { initiation: '立项', overall: '需求与计划', batch_accept: '批次验收', closing: '整体验收结项' };
    const confirmReceipts = {
        initiation: '已锁定立项依据与授权，可推进后续阶段',
        overall: '已锁定需求文档与关键节点原定计划，开发可正式开工',
        batch_accept: '批次验收结论已生效，可推进正式上线',
        closing: '结项结论已生效，满足条件即可完成项目结项',
    };
    const prose = (s) => A.el('div', 'sbui-longtext', s || '未填写');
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
            for (const t of targets) {
                const { start, end } = ranges.get(t.id);
                await A.request('/nodes/' + t.id + '/schedule', {
                    method: 'POST',
                    body: { kind: 'plan', planned_start: start, planned_end: end, reason: null },
                }, cc);
            }
            await A.render();
            A.notice('已保存关键节点计划，「项目计划」已就绪。');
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
        const usable = (a) => !a.masked && !a.deleted && (!inlineBasis || !a.missing);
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
            quickLabel: '发送通知',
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
    const decisionLabels = { confirm: '确认认可', object: '提出异议', reject: '不认可' };
    const taskStateLabels = { pending: '待确认', confirmed: '已确认', objected: '有异议', rejected: '不认可', invalid: '已失效', superseded: '已被替代' };

    function renderFileRow(att, c) {
        const row = A.el('div', 'sbui-ug-file');
        if (att.masked) { row.appendChild(A.el('span', 'sbui-muted', '（已遮蔽附件）')); return row; }
        if (att.deleted) { row.appendChild(A.el('span', 'sbui-muted', '（已删除附件）')); return row; }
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
            const firstName = first.masked ? '受控遮蔽附件' : (first.name || first.original_name || first.material_name || '已上传文档');
            return list.length > 1 ? firstName + ' 等 ' + list.length + ' 份' : firstName;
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
            await A.request('/package-versions/' + versionId + '/withdraw', { method: 'POST', body: { reason: v.reason } }, cc);
            await A.render();
            A.notice('已撤回本次提交，请调整材料或计划后重新发起确认。');
        }, '确认撤回', c);
        form.prepend(A.hint('撤回后本版本待确认任务将置为已失效，已确认记录仍保留留痕。'));
    }

    function reissueTaskDialog(taskId, revisionId, who, c) {
        A.assertCurrent(c);
        const form = A.dialog('改发确认任务 · ' + (who || '当前确认方'), [
            { name: 'reason', label: '改发说明', type: 'textarea', required: true, max: 500, full: true, placeholder: '说明针对异议的调整或人员变动情况，改发后对方须重新阅读确认。' },
        ], async (v, cc) => {
            await A.request('/confirm-tasks/' + taskId + '/reissue', { method: 'POST', body: { reason: v.reason, revision_id: revisionId } }, cc);
            await A.render();
            A.notice('已改发确认任务给当前具备资格的确认人。');
        }, '确认改发', c);
        form.prepend(A.hint('改发会保留旧修订记录并生成新修订，发给该方当前生效确认人。'));
    }

    function inlineConfirmPanel(taskData, detail, c) {
        const o = taskData.object || {};
        const allowed = taskData.allowed_decisions || [];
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

        // 待确认冻结快照摘要（确保用户勾选前完整看到本次确认内容）
        const snap = o.snapshot_json || {};
        if (snap.text) {
            panel.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '本次确认说明'),
                A.el('div', '', snap.text),
            ]));
        }
        if (snap.no_written_basis_reason) {
            panel.appendChild(A.append(A.el('div', 'sbui-ug-nobasis'), [
                A.el('strong', '', '无书面依据说明'),
                prose(snap.no_written_basis_reason),
            ]));
        }
        const roleNames = { acceptance: '验收', golive: '正式上线', closing: '结项' };
        if (Array.isArray(o.node_plans) && o.node_plans.length) {
            const pBox = A.el('div', 'sbui-plan-summary');
            pBox.appendChild(A.el('div', 'sbui-ug-prose-label', '本次将锁定的关键节点计划'));
            for (const np of o.node_plans) {
                pBox.appendChild(A.append(A.el('div', 'sbui-plan-summary-row done'), [
                    A.el('span', 'sbui-plan-summary-name', np.name + (np.roles?.length ? '（' + np.roles.map((r) => roleNames[r] || r).join(' / ') + '）' : '')),
                    A.el('span', 'sbui-muted', np.planned_start + ' → ' + np.planned_end),
                ]));
            }
            panel.appendChild(pBox);
        }
        const frozenAtts = (taskData.frozen_attachments || []).filter((a) => !a.deleted);
        if (frozenAtts.length) {
            const fWrap = A.el('div', 'sbui-ug-files');
            fWrap.appendChild(A.el('div', 'sbui-ug-prose-label', '本次冻结附件（点击可预览）'));
            for (const att of frozenAtts) fWrap.appendChild(renderFileRow(att, c));
            panel.appendChild(fWrap);
        }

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

        const syncState = () => {
            for (const [d, btn] of tabBtns.entries()) {
                btn.className = 'sbui-dtl-dtab' + (currentDecision === d ? ' is-active is-' + d : '');
            }
            const needsReason = currentDecision !== 'confirm';
            const needsCheck = currentDecision === 'confirm';
            reasonWrap.hidden = !needsReason;
            checkLabel.hidden = !needsCheck;
            if (needsCheck) {
                checkText.textContent = (taskData.checkbox_texts && taskData.checkbox_texts.confirm) || '我已阅读以上全部内容，确认无误';
            }
            submitBtn.textContent = proxy
                ? ('代办提交：' + (decisionLabels[currentDecision] || '确认'))
                : (decisionLabels[currentDecision] || '确认认可');
            submitBtn.className = 'sbui-btn ' + (currentDecision === 'confirm' ? 'primary' : 'danger');
            submitBtn.disabled = !currentDecision || (needsCheck && !checkInput.checked) || (needsReason && !reasonInput.value.trim());
        };

        for (const d of allowed) {
            const b = A.el('button', 'sbui-dtl-dtab', d === 'confirm' ? '✓ 确认认可' : (decisionLabels[d] || d));
            b.type = 'button';
            b.addEventListener('click', () => {
                if (currentDecision === d) return;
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

        submitBtn.addEventListener('click', () => {
            A.perform(c, async (cc) => {
                const needsReason = currentDecision !== 'confirm';
                const needsCheck = currentDecision === 'confirm';
                const reasonVal = reasonInput.value.trim();
                if (needsCheck && !checkInput.checked) { errLine.textContent = '请先勾选确认声明'; return; }
                if (needsReason && !reasonVal) { errLine.textContent = '提出异议或不认可时必须填写原因依据'; return; }
                submitBtn.disabled = true;
                errLine.textContent = '';
                try {
                    const res = await A.request('/confirm-tasks/' + taskData.task.id + '/decide', {
                        method: 'POST',
                        body: {
                            revision_id: taskData.revision.id,
                            object_version_id: taskData.task.object_version_id,
                            decision: currentDecision,
                            checkbox_text: taskData.checkbox_texts[currentDecision],
                            reason: needsReason ? reasonVal : null,
                        },
                    }, cc);
                    await A.render();
                    if (res.effective === true) A.notice('已完成确认，各方均已通过，本项确认已生效。');
                    else if (currentDecision === 'confirm') A.notice('已提交确认认可，等待其余确认方表态。');
                    else A.notice('已提交意见，已通知 PM 调整处理。');
                } catch (err) {
                    errLine.textContent = A.errorText(err);
                    syncState();
                }
            });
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
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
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
                if (pendingVer && isPmSide && ['objected', 'rejected', 'invalid'].includes(t.status)) {
                    const reBtn = A.command('改发给当前确认人', (cc) => reissueTaskDialog(t.task_id, t.revision_id, name, cc), '', c);
                    reBtn.classList.add('sbui-btn-xs');
                    row.appendChild(A.append(A.el('div', 'sbui-ug-signer-actions'), [reBtn]));
                }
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
            await A.render();
            A.notice('已上传原始需求说明，等待 PM 确认收悉并整理完整需求文档。');
        }, '上传原始需求说明', c);
        form.prepend(A.hint('原始需求说明只追加不覆盖，作为后续需求溯源依据永久留存。'));
    }

    function returnRawRequirementsDialog(node, c) {
        A.assertCurrent(c);
        const form = A.dialog('退回原始需求 · 写明补充要求', [
            { name: 'reason', label: '疑问 / 需补充说明（10–500 字）', type: 'textarea', required: true, max: 500, full: true, placeholder: '请说明原始需求中不明确或缺失的部分，需求方补充后可重新上传…' },
        ], async (v, cc) => {
            const reason = (v.reason || '').trim();
            if (Array.from(reason).length < 10) throw new Error('退回补充说明至少需要 10 个字');
            await A.request('/nodes/' + node.id + '/materials/raw-requirements/return', { method: 'POST', body: { reason } }, cc);
            await A.render();
            A.notice('已退回原始需求说明，请需求方补充后重新上传。');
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
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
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
            if (myDecidable.length) lines.push(A.el('span', 'sbui-muted', myDecidable[0].decide_mode === 'admin' ? '点击卡片可代办核对并确认' : '点击卡片即可核对内容并确认认可'));
            else if (hasObjection) lines.push(A.el('span', 'sbui-muted', '有确认方提出异议，点开详情查看依据'));
            else if (waiting.length) lines.push(A.el('span', 'sbui-muted', '等待需求方领导确认：' + waiting.join('、')));
            content.push(A.append(A.el('div', 'sbui-material-summary'), lines));
        } else {
            const basisText = latestMat
                ? docsHeadline(latestMat.attachments, false, latestMat.body ? '已填文字说明' : '已上传材料')
                : '';
            if (basisText) {
                content.push(A.append(A.el('div', 'sbui-material-summary'), [
                    A.el('span', 'sbui-material-summary-title', basisText),
                    A.el('span', 'sbui-muted', isInit
                        ? (isPmSide ? '点开卡片查看人员并发送通知' : '等待 ' + pmTag + ' 发送立项通知')
                        : (isPmSide ? '点开卡片即可发起确认' : '等待 ' + pmTag + ' 发起确认')),
                ]));
            } else {
                content.push(A.hint(isInit
                    ? (isPmSide ? '点击卡片新建立项依据（须上传书面附件），完成后发送通知。' : '等待 ' + pmTag + ' 新建立项依据并发送通知。')
                    : (isPmSide ? '点击卡片上传' + cfg.matShort + '并发起确认。' : '等待 ' + pmTag + ' 准备' + cfg.matShort + '并发起确认。')));
            }
        }

        const cardActions = A.el('div', 'sbui-card-actions');
        if (myDecidable.length) {
            cardActions.appendChild(A.link(myDecidable[0].decide_mode === 'admin' ? '代办确认 →' : '去确认 →', drawerParams, 'primary'));
        } else if (!isDone && isPmSide) {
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
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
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
            content.push(A.hint(myDecidable.length
                ? (myDecidable[0].decide_mode === 'admin' ? '点开卡片可代办核对需求与计划并确认。' : '点开卡片即可查看需求文档与排期并确认认可。')
                : hasObjection
                    ? '有确认方提出异议，点开卡片查看异议依据并处理。'
                    : '等待确认：' + (waiting.join('、') || '各方负责人')));
        } else {
            const lack = [];
            if (!reqCard?.complete) lack.push('完整需求文档');
            if (!planCard.complete) lack.push('开发周期');
            if (!devParties.some((p) => p.delegate?.name)) lack.push('开发方负责人');
            content.push(A.hint(lack.length ? '发起双确认前尚待补齐：' + lack.join('、') + '。' : '需求与周期已齐，点开卡片可一键发起双确认。'));
        }

        const cardActions = A.el('div', 'sbui-card-actions');
        if (myDecidable.length) {
            cardActions.appendChild(A.link(myDecidable[0].decide_mode === 'admin' ? '代办确认 →' : '去确认 →', drawerParams, 'primary'));
        } else if (!isDone && isPmSide) {
            cardActions.appendChild(A.link(hasObjection ? '处理异议 →' : pending ? '查看进度' : (planCard.complete ? '去发起双确认 →' : '去设置周期 →'), drawerParams, hasObjection || !pending ? 'primary' : ''));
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
    async function loadDecidableTasks(pendingVer, c) {
        if (!pendingVer || !Array.isArray(pendingVer.tasks)) return [];
        const decidable = pendingVer.tasks.filter((t) => t.can_decide === true);
        const loaded = [];
        for (const t of decidable) {
            try {
                const td = await A.request('/confirm-tasks/' + t.task_id + (t.revision_id ? '?revision_id=' + t.revision_id : ''), null, c);
                if (td && td.actions?.decide === true) loaded.push(td);
            } catch (_) {
                // 资格或版本刚变化时降级为只读展示，不阻断抽屉打开
            }
        }
        return loaded;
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
            await A.render();
            A.notice(isSupplement ? '已补充立项依据（新版本已保存，历史版本保留）。' : '已新建立项依据，请在下方核对项目人员并发送通知。');
        }, isSupplement ? '保存补充立项依据' : '保存立项依据', c);
        if (isPending) {
            form.prepend(A.hint('当前已有待需求方领导确认的立项申请，补充的新版本将作为候选留存；如需让领导按新版重新确认，可先撤回再发送通知。'));
        } else if (!isSupplement) {
            form.prepend(A.hint('立项必须提供书面依据。保存完成后，下方将展示项目人员清单，可逐人点击「发送通知」与「查询已读」。'));
        }
    }

    function readStatusBadge(r) {
        if (r.read_status === 'read') {
            return A.badge('✓ 已读' + (r.read_at ? ' ' + fmtMin(r.read_at) : ''), 'green');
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
        basisBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '立项依据'),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已确认冻结' : pending ? '已冻结待确认' : hasBasis ? '已上传书面依据' : '必填 · 须书面依据'),
        ]));
        if (!hasBasis) {
            basisBox.appendChild(A.el('div', 'sbui-ug-empty', '立项必须提供书面依据（如 OA 审批单、领导批复截图或立项会议纪要），不允许无书面依据立项。'));
            if (matCard.actions?.upload) {
                basisBox.appendChild(A.row(A.button('新建立项依据', () => initiationBasisDialog(detail, matCard, material, false, false, c), 'primary')));
            }
        } else {
            if (pending || isDone) {
                const docs = Array.isArray(activeVer?.documents) ? activeVer.documents : [];
                if (activeVer?.text_preview && !decidableData.length) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                        A.el('div', 'sbui-ug-prose-label', '立项说明'),
                        A.el('div', '', activeVer.text_preview),
                    ]));
                }
                if (docs.length && !decidableData.length) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), docs.map((att) => renderFileRow(att, c))));
                }
            } else if (latestMat) {
                const usableAtts = (latestMat.attachments || []).filter((a) => !a.deleted);
                if (latestMat.body) {
                    basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                        A.el('div', 'sbui-ug-prose-label', '立项说明（' + fmtMin(latestMat.created_at) + '）'),
                        A.el('div', '', latestMat.body),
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
            const liveReadCache = new Map();
            const applyLiveRead = (r) => {
                if (!r || !r.intent_id || r.notify_status !== 'sent' || r.read_status === 'read') return r;
                const cached = liveReadCache.get(r.intent_id);
                return cached ? Object.assign({}, r, cached) : r;
            };
            const renderRoster = () => {
                const list = (Array.isArray(curState.recipients) ? curState.recipients : []).map(applyLiveRead);
                const readCount = list.filter((r) => r.read_status === 'read').length;
                const sentCount = list.filter((r) => r.notify_status === 'sent').length;
                headCount.textContent = '共 ' + list.length + ' 人' + (sentCount ? (' · 已发送 ' + sentCount + ' / 已读 ' + readCount) : ' · 待发送通知');
                rosterWrap.replaceChildren();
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
                    if (isPmSide) {
                        const rowActions = A.el('div', 'sbui-init-row-actions');
                        const canSend = r.can_send === true;
                        const sendLabel = r.notify_status === 'sent' ? '已发送' : (r.notify_status === 'failed' ? '重新发送' : '发送通知');
                        const sendBtn = A.command(sendLabel, async (cc) => {
                            const resp = await A.request('/projects/' + detail.project.id + '/initiation/notify', {
                                method: 'POST',
                                body: { user_id: r.user_id },
                            }, cc);
                            A.assertCurrent(cc);
                            curState = resp;
                            if (resp.submitted) await A.render();
                            else renderRoster();
                            const s = resp.summary || {};
                            if (s.failed && !s.sent) {
                                A.notice('向「' + nameClean + '」发送立项通知失败，可稍后重试或在「通知处理」核对。', true);
                            } else if (s.already_sent && !s.sent) {
                                A.notice('「' + nameClean + '」已发送过立项通知，无需重复发送。');
                            } else if (resp.submitted && r.needs_confirm) {
                                A.notice('已向「' + nameClean + '」发送立项通知并发起立项确认，等待其本人上平台确认。');
                            } else if (resp.submitted) {
                                A.notice('已向「' + nameClean + '」发送立项知会通知（立项确认已同步发起，待需求方领导确认）。');
                            } else {
                                A.notice('已向「' + nameClean + '」发送立项' + (r.needs_confirm ? '确认' : '知会') + '通知。');
                            }
                        }, canSend ? 'primary' : '', c);
                        sendBtn.classList.add('sbui-btn-xs');
                        if (!canSend) {
                            sendBtn.disabled = true;
                            sendBtn.title = r.notify_status === 'sent' ? '已向该人员发送立项通知' : '当前确认状态无需再发送通知';
                        }
                        rowActions.appendChild(sendBtn);

                        const canQuery = r.can_query_read === true;
                        const queryBtn = A.command('查询已读', async (cc) => {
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
                            curState = resp;
                            renderRoster();
                            if (!hit || hit.notify_status !== 'sent') {
                                A.notice('「' + nameClean + '」尚未成功发送通知，暂不可查询已读。');
                            } else if (hit.read_status === 'read') {
                                A.notice('「' + nameClean + '」已读' + (hit.read_at ? '（' + fmtMin(hit.read_at) + '）' : '') + '。');
                            } else if (hit.read_status === 'unread') {
                                A.notice('「' + nameClean + '」通知已送达，暂未读。');
                            } else if (hit.read_status === 'recipient_unresolved') {
                                A.notice('「' + nameClean + '」未绑定钉钉账号，暂无法查询已读。');
                            } else {
                                const why = hit.unqueryable_reason === 'expired' ? '超过 7 天查询窗口'
                                    : hit.unqueryable_reason === 'no_config' ? '当前未配置钉钉'
                                        : '暂不可查询已读';
                                A.notice('「' + nameClean + '」' + why + '。');
                            }
                        }, '', c);
                        queryBtn.classList.add('sbui-btn-xs');
                        if (!canQuery) {
                            queryBtn.disabled = true;
                            queryBtn.title = '请先向该人员发送通知后再查询已读';
                        }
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
                    if (pending && isPmSide && taskMatch && ['objected', 'rejected', 'invalid'].includes(taskMatch.status)) {
                        const reBtn = A.command('改发给当前需求方领导', (cc) => reissueTaskDialog(taskMatch.task_id, taskMatch.revision_id, nameClean, cc), '', c);
                        reBtn.classList.add('sbui-btn-xs');
                        row.appendChild(A.append(A.el('div', 'sbui-ug-signer-actions'), [reBtn]));
                    }
                    rosterWrap.appendChild(row);
                }

                actionBar.replaceChildren();
                if (pending && isPmSide) {
                    actionBar.appendChild(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c));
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
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
        const canLaunch = draftVer ? (cfg.confirmKey === 'initiation' ? draftView?.actions?.edit === true : isPmSide) : canCreateDraft;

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

        // 2. 轮到当前用户确认时：抽屉顶部原地确认块
        const decidableData = await loadDecidableTasks(pending, c);
        for (const td of decidableData) host.appendChild(inlineConfirmPanel(td, detail, c));

        // 3. 依据材料与发起操作区
        const basisBox = A.el('div', 'sbui-dtl-section');
        basisBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', cfg.basisLabel),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已确认冻结' : pending ? '待确认快照' : '草稿准备中'),
        ]));
        const frozenText = (pending || isDone ? activeVer?.text_preview : (draftView?.snapshot_json?.text || activeVer?.text_preview)) || '';
        if (frozenText && !decidableData.length) {
            basisBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '确认正文'),
                A.el('div', '', frozenText),
            ]));
        }
        if (pending || isDone) {
            const docs = Array.isArray(activeVer?.documents) ? activeVer.documents : [];
            if (docs.length && !decidableData.length) basisBox.appendChild(A.append(A.el('div', 'sbui-ug-files'), docs.map((att) => renderFileRow(att, c))));
            else if (activeVer?.no_written_basis === true && !decidableData.length) {
                basisBox.appendChild(A.append(A.el('div', 'sbui-ug-nobasis'), [
                    A.el('strong', '', '无书面依据说明'),
                    prose(activeVer.no_written_basis_reason || matCard.declaration?.reason || '已声明无书面依据'),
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
            if (isPmSide) pmBtns.appendChild(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c));
        } else {
            if (canLaunch) {
                if (cfg.confirmKey === 'initiation') {
                    pmBtns.appendChild(A.command(cfg.quickLabel, (cc) => A.quickInitiation(detail, node, materials, packages, draftView, cc), 'primary', c));
                } else {
                    pmBtns.appendChild(A.command(cfg.quickLabel, (cc) => A.quickAcceptance(detail, node, materials, packages, cc), 'primary', c));
                }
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
        signerBox.appendChild(renderSignersList(tasks, detail, { dual: false, signerField: cfg.signerField, signerRoleLabel: cfg.signerRoleLabel }, pending, c).list);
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
                const ackBtn = A.command('✓ 已阅并接手整理', async (cc) => {
                    await A.request('/nodes/' + node.id + '/materials/raw-requirements/ack', { method: 'POST', body: {} }, cc);
                    await A.render();
                    A.notice('已确认收悉原始需求，请继续整理并上传完整需求文档。');
                }, 'primary', c);
                const retBtn = A.command('有疑问 / 退回补充', (cc) => returnRawRequirementsDialog(node, cc), 'danger', c);
                rawBox.appendChild(A.row(ackBtn, retBtn));
            } else if (!isDone && !pending) {
                rawBox.appendChild(A.hint('已上传原始需求，等待 ' + pmTag + ' 确认收悉并接手整理。'));
            }
            if (rawActions.upload === true) {
                rawBox.appendChild(A.row(A.command(rawReview?.status === 'returned' ? '重新上传原始需求说明' : '补充新版原始需求', (cc) => rawRequirementsForm(detail, node, rawReq, cc), rawReview?.status === 'returned' ? 'primary' : '', c)));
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
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
        const canCreateDraft = pkg ? pkg.actions?.new_version === true : (packages.actions?.create_package_types || []).includes('overall');
        const canLaunch = draftVer ? isPmSide : canCreateDraft;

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
        if (!decidableData.length) {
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
        const signerBuilt = renderSignersList(tasks, detail, { dual: true, signerField: 'delegate', signerRoleLabel: '需求方负责人' }, pending, c);
        signerBox.appendChild(signerBuilt.list);
        if (demandLeaders.length) {
            signerBox.appendChild(A.el('div', 'sbui-req-cc', '自动知悉：发起双确认时同步知悉需求方领导（' + demandLeaders.join('、') + '），领导无需签字。'));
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
                const launchBtn = A.command('一键发起需求与计划双确认', (cc) => A.quickOverall(detail, node, materials, packages, cc), 'primary', c);
                if (missing.length) {
                    launchBtn.disabled = true;
                    launchBtn.title = '尚缺：' + missing.join('、');
                }
                pmBtns.appendChild(launchBtn);
                if (draftVer) pmBtns.appendChild(A.link('进入确认草稿', { project: detail.project.id, tab: 'packages', version: draftVer.id }));
            }
            if (missing.length) planBox.appendChild(A.hint('发起双确认前尚缺：' + missing.join('、') + '。'));
            if (pmBtns.childElementCount) planBox.appendChild(pmBtns);
        } else if (pending && isPmSide) {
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
        } catch (_) {
            // 事件接口偶发异常不影响主流程展示
        }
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
        const isPmSide = (detail.me?.is_pm === true || detail.me?.is_super_admin === true) && !detail.me?.is_readonly && ['active', 'paused'].includes(detail.project?.status);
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

        const decidableData = await loadDecidableTasks(pending, c);
        for (const td of decidableData) host.appendChild(inlineConfirmPanel(td, detail, c));

        const infoBox = A.el('div', 'sbui-dtl-section');
        infoBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '结项确认内容'),
            A.el('span', 'sbui-ug-tag' + (isDone ? ' lock' : ''), isDone ? '已生效' : pending ? '待确认' : '准备中'),
        ]));
        if (activeVer?.text_preview && !decidableData.length) {
            infoBox.appendChild(A.append(A.el('div', 'sbui-ug-prose'), [
                A.el('div', 'sbui-ug-prose-label', '结项说明'),
                A.el('div', '', activeVer.text_preview),
            ]));
        } else if (!activeVer) {
            infoBox.appendChild(A.hint('各批次正式上线并完成全项目必做事项后，由 PM 建立结项确认草稿并提交需求方领导确认。'));
        }
        const ops = A.row();
        if (draftVer) ops.appendChild(A.link('进入结项确认草稿', { project: detail.project.id, tab: 'packages', version: draftVer.id }, 'primary'));
        else if (pending && isPmSide) ops.appendChild(A.command('撤回提交并修订', (cc) => withdrawVersionDialog(pending.id, cc), hasObjection ? 'danger' : '', c));
        else if (canCreateDraft) ops.appendChild(A.command(isDone ? '重新发起结项确认' : '建立结项确认草稿', (cc) => A.createPackageDraft(detail, confCard, pkg, cc), isDone ? '' : 'primary', c));
        if (ops.childElementCount) infoBox.appendChild(ops);
        host.appendChild(infoBox);

        const signerBox = A.el('div', 'sbui-dtl-section');
        signerBox.appendChild(A.append(A.el('div', 'sbui-dtl-section-head'), [
            A.el('h3', '', '需求方领导确认'),
            A.el('span', 'sbui-muted', confirmedCount + ' / ' + totalCount + ' 已确认'),
        ]));
        signerBox.appendChild(renderSignersList(tasks, detail, { dual: false, signerField: 'owner', signerRoleLabel: '需求方领导' }, pending, c).list);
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
        if (!cardKey && data.nodes.find((item) => item.id === node.id)?.actions.create_card) panels.push(A.command('自建必做材料卡片', (cc) => {
            A.dialog('自建必做材料卡片', [{ name: 'name', label: '材料名称', max: 100, required: true }], async (value, lease) => {
                await A.request('/nodes/' + node.id + '/material-cards', { method: 'POST', body: { name: value.name } }, lease);
                await A.render();
            }, '建立卡片', cc);
        }, '', c));
        return panels;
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
        const draftView = draft ? await A.request('/package-versions/' + draft.id, null, c) : null;
        return A.append(A.el('div'), stageCardView(detail, node, materials, packages, draftView, c, key));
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
    A.stageCardTitle = stageCardTitle;
    A.stageCardDetail = stageCardDetail;
}());

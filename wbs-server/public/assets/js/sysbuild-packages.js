/* 内容包版本、确认任务与归档确认单。 */
(function () {
    'use strict';
    const A = window.SysBuildUI;
    const names = { initiation: '立项与授权', overall: '需求与计划确认', batch_accept: '批次验收', closing: '整体验收结项' };
    const states = { draft: '草稿', pending: '待确认', effective: '已生效', superseded: '已被替代', withdrawn: '已撤回' };
    const revisionStates = { pending: '待确认', confirmed: '已确认', objected: '有异议', rejected: '不认可', invalid: '已失效', superseded: '已被替代' };
    const prose = (s) => A.el('div', 'sbui-longtext', s || '未填写');
    const usableMaterialVersion = (version) => (version.attachments || []).every((a) => !a.masked && !a.deleted && !a.missing);
    const latestUsableVersion = (material) => material && material.versions.filter((v) => v.attachments.length > 0 && usableMaterialVersion(v)).sort((a, b) => b.version_no - a.version_no)[0];
    function basisMaterial(materials) {
        const node = A.state.plan.nodes.find((n) => n.template_key === 'p_initiation' && n.batch_id === null);
        return node && materials.materials.find((m) => m.node_id === node.id && m.material_key === 'initiation-basis');
    }
    function requirementsMaterial(materials) {
        const node = A.state.plan.nodes.find((n) => n.template_key === 'p_overall' && n.batch_id === null);
        return node && (materials?.materials || []).find((m) => m.node_id === node.id && m.material_key === 'requirements-document');
    }
    function overallPlanPreview(materials) {
        const planCard = (materials?.cards || A.state.materials?.cards || []).find((card) => card.key === 'project-plan');
        const reqNodes = planCard?.required_plan_nodes || [];
        if (!reqNodes.length) return null;
        const list = A.el('div', 'sbui-plan-summary');
        for (const rn of reqNodes) {
            const ok = !!(rn.planned_start && rn.planned_end);
            list.appendChild(A.append(A.el('div', 'sbui-plan-summary-row' + (ok ? ' done' : ' missing')), [
                A.el('span', 'sbui-plan-summary-name', (ok ? '✓ ' : '○ ') + rn.name),
                A.el('span', 'sbui-muted', ok ? rn.planned_start + ' → ' + rn.planned_end : '待设置排期'),
            ]));
        }
        return A.panel('本次将锁定的关键排期（确认通过后成为原定计划）', [list]);
    }
    async function createAutoSelectedVersion(detail, packageId, type, c) {
        const created = await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, c);
        let warning = null;
        const isInit = type === 'initiation';
        try {
            const [v, materials] = await Promise.all([A.request('/package-versions/' + created.version.id, null, c), A.request('/projects/' + detail.project.id + '/materials', null, c)]);
            const material = isInit ? basisMaterial(materials) : requirementsMaterial(materials);
            const latest = latestUsableVersion(material);
            if (latest) {
                const oldIds = new Set(material.versions.map((x) => x.id));
                const ids = (v.snapshot_json.material_version_ids || []).filter((id) => !oldIds.has(id));
                ids.push(latest.id);
                await A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: { snapshot_json: { ...v.snapshot_json, material_version_ids: ids } } }, c);
            }
        } catch (err) {
            if (err.stale || err.name === 'AbortError' || !A.valid(c)) throw err;
            warning = isInit
                ? '立项依据未能自动选入。已保留立项草稿，请在草稿中补选后保存。'
                : '需求文档未能自动选入。已保留草稿，请在草稿中补选后保存。';
        }
        return { ...created, warning };
    }
    function initiationEditor(detail, v, materials, c) {
        const saved = v.snapshot_json || {};
        const chosen = (saved.material_version_ids || []).map(Number);
        const choices = materials.materials.flatMap((m) => m.versions.map((version) => [version.id, m.name + ' · v' + version.version_no + (!usableMaterialVersion(version) ? ' · 含不可用附件，请替换' : '')]));
        const offered = new Set(choices.map(([id]) => id));
        const preserved = chosen.filter((id) => !offered.has(id));
        const defs = [
            { name: 'text', label: '本版确认正文', type: 'textarea', max: 12000, full: true, value: saved.text || detail.project.goal || '' },
            { name: 'material_version_ids', label: '本版明确引用的材料版本', type: 'checklist', options: choices, value: chosen, full: true, hint: '选入结果以保存后的版本快照为准。同一材料只能选一版。' },
        ];
        const form = A.form(defs, async (values, cc) => {
            const snapshot = { ...v.snapshot_json, text: values.text, material_version_ids: [...preserved, ...(values.material_version_ids || []).map(A.id)] };
            delete snapshot.no_written_basis_reason;
            await A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: { snapshot_json: snapshot } }, cc);
            await A.render();
        }, '保存本版草稿', c, '');
        form.sbuiReadSnapshot = () => {
            const selected = Array.from(form.querySelectorAll('[name="material_version_ids[]"]:checked')).map((input) => A.id(input.value));
            const snapshot = { ...v.snapshot_json, text: form.querySelector('[name="text"]').value, material_version_ids: [...preserved, ...selected] };
            delete snapshot.no_written_basis_reason;
            return snapshot;
        };
        if (v.basis_declaration) form.prepend(A.panel('无书面依据', [A.el('div', 'sbui-longtext', v.basis_declaration)]));
        if (!saved.text && detail.project.goal) form.prepend(A.hint('正文已预填项目目标，请核对并保存本版草稿。'));
        const normalize = (text, ids) => JSON.stringify({ text: String(text || ''), ids: Array.from(new Set(ids.map(Number))).sort((a, b) => a - b) });
        const savedState = normalize(saved.text, chosen);
        form.sbuiAssertSaved = () => {
            const selected = Array.from(form.querySelectorAll('[name="material_version_ids[]"]:checked')).map((input) => Number(input.value));
            const current = normalize(form.querySelector('[name="text"]').value, [...preserved, ...selected]);
            if (form.dataset.submitting === 'true' || current !== savedState) throw new Error('有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。');
        };
        const basis = basisMaterial(materials);
        const latest = latestUsableVersion(basis);
        if (latest && !basis.versions.some((x) => chosen.includes(x.id))) {
            const add = A.command('选入最新立项依据', async (cc) => {
                if (form.dataset.submitting === 'true') { A.notice('正在保存本版内容，请等待完成后再补选。'); return; }
                const input = form.querySelector('[name="material_version_ids[]"][value="' + latest.id + '"]');
                // 草稿未改动时直接补选并保存；已有编辑保留在表单里，仍由“保存”统一提交。
                const selected = Array.from(form.querySelectorAll('[name="material_version_ids[]"]:checked')).map((x) => Number(x.value));
                const current = normalize(form.querySelector('[name="text"]').value, [...preserved, ...selected]);
                if (current !== savedState) {
                    if (input) input.checked = true;
                    A.notice('已勾选最新立项依据，请保存本版内容后再发起确认。');
                    return;
                }
                const fresh = await A.request('/package-versions/' + v.version.id, null, cc);
                const ids = Array.from(new Set([...(fresh.snapshot_json.material_version_ids || []), latest.id]));
                await A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: { snapshot_json: { ...fresh.snapshot_json, material_version_ids: ids } } }, cc);
                await A.render();
            }, '', c);
            form.querySelector('.sbui-form-actions').prepend(add);
        }
        return form;
    }
    async function createVersion(detail, packageId, type, c) {
        const result = (type === 'initiation' || type === 'overall')
            ? await createAutoSelectedVersion(detail, packageId, type, c)
            : await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, c);
        A.assertCurrent(c);
        const params = { project: detail.project.id, tab: 'packages', version: result.version.id };
        if (!result.warning) { A.navigate(params); return; }
        // 在同一次渲染中保留草稿和自动选材失败提示。
        history.replaceState(null, '', '#' + new URLSearchParams(params).toString());
        const route = location.hash;
        await A.render();
        if (A.state.session === c.session && A.state.userId === c.userId && A.state.token === c.token && location.hash === route) A.notice(result.warning, true);
    }
    async function createPackageDraft(detail, card, pkg, c) {
        let packageId = pkg?.id;
        if (!packageId) {
            const body = { type: card.key };
            if (card.key === 'batch_accept') body.batch_id = card.batch_id;
            const created = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body }, c);
            packageId = created.package.id;
        }
        await createVersion(detail, packageId, card.key, c);
    }
    function quickInitiation(detail, node, materials, packages, initiationDraft, c) {
        A.assertCurrent(c);
        const basisCard = (materials.cards || []).find((card) => card.node_id === node.id && card.key === 'initiation-basis');
        const basisMat = basisMaterial(materials);
        const latestUsable = latestUsableVersion(basisMat);
        const modeOptions = [];
        if (latestUsable) modeOptions.push(['reuse', '沿用已有立项依据（v' + latestUsable.version_no + '）']);
        modeOptions.push(['upload', '上传新的立项依据附件']);
        const defaultMode = latestUsable ? 'reuse' : 'upload';
        const defaultText = initiationDraft?.snapshot_json?.text || detail.project.goal || '';
        const defs = [
            { name: 'text', label: '立项确认正文', type: 'textarea', required: true, max: 12000, full: true, value: defaultText, hint: '明确本次立项建设目标、建设方式与授权安排；需求方领导将核对本段正文。' },
            { name: 'basis_mode', label: '立项依据方式', required: true, full: true, options: modeOptions, value: defaultMode },
            { name: 'files', label: '立项依据附件', type: 'file', multiple: true, full: true, hint: '立项必须提供书面依据（OA 审批单、领导批复截图或立项会议纪要），选「上传新的立项依据附件」时必填。' },
            { name: 'basis_note', label: '立项依据补充说明（可选）', type: 'textarea', max: 2000, full: true },
        ];
        const form = A.dialog('发起立项确认', defs, async (v, cc) => {
            const text = (v.text || '').trim();
            if (!text) throw new Error('请填写立项确认正文');
            const mode = v.basis_mode;
            if (mode === 'upload' && !(v.files && v.files.length)) throw new Error('立项必须上传至少一份书面立项依据附件');

            let basisVersionId = mode === 'reuse' && latestUsable ? latestUsable.id : null;
            if (mode === 'upload') {
                const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
                const matBody = { body: (v.basis_note || '').trim() || null, attachment_ids, ref_attachment_ids: [] };
                if (!basisMat) matBody.name = basisCard ? basisCard.name : '立项依据';
                const uploaded = await A.request('/nodes/' + node.id + '/materials/initiation-basis/versions', { method: 'POST', body: matBody }, cc);
                basisVersionId = uploaded.version.id;
            }

            const latestPackages = await A.request('/projects/' + detail.project.id + '/packages', null, cc);
            const initPkg = (latestPackages.packages || []).find((p) => p.type === 'initiation' && p.batch_id === null);
            let packageId = initPkg ? initPkg.id : null;
            if (!packageId) {
                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'initiation' } }, cc);
                packageId = createdPkg.package.id;
            }
            let versionId = initPkg?.versions?.find((ver) => ver.status === 'draft')?.id || null;
            if (!versionId) {
                const createdVer = await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, cc);
                versionId = createdVer.version.id;
            }
            const [freshVer, latestMaterials] = await Promise.all([
                A.request('/package-versions/' + versionId, null, cc),
                A.request('/projects/' + detail.project.id + '/materials', null, cc),
            ]);
            const freshBasisMat = basisMaterial(latestMaterials);
            const oldBasisIds = new Set((freshBasisMat?.versions || []).map((x) => Number(x.id)));
            const keptIds = (freshVer.snapshot_json?.material_version_ids || []).map(Number).filter((id) => !oldBasisIds.has(id));
            if (basisVersionId) keptIds.push(basisVersionId);
            const nextSnapshot = Object.assign({}, freshVer.snapshot_json, {
                text,
                material_version_ids: Array.from(new Set(keptIds)),
            });
            delete nextSnapshot.no_written_basis_reason;
            await A.request('/package-versions/' + versionId, { method: 'PATCH', body: { snapshot_json: nextSnapshot } }, cc);
            await A.request('/package-versions/' + versionId + '/submit', { method: 'POST', body: {} }, cc);
            await A.render();
            A.notice('已发起立项确认，等待需求方领导本人上平台核对确认。');
        }, '保存并发起立项确认', c);
        form.prepend(A.hint('立项必须上传书面依据；确认发起后须由需求方领导本人上平台点确认方可完成立项。'));
        const modeSelect = form.querySelector('[name="basis_mode"]');
        const filesLabel = form.querySelector('[name="files"]')?.closest('label');
        const noteLabel = form.querySelector('[name="basis_note"]')?.closest('label');
        const syncMode = () => {
            const m = modeSelect ? modeSelect.value : 'upload';
            if (filesLabel) filesLabel.hidden = m !== 'upload';
            if (noteLabel) noteLabel.hidden = m !== 'upload';
        };
        if (modeSelect) modeSelect.addEventListener('change', syncMode);
        syncMode();
    }
    async function quickOverall(detail, node, materials, packages, c) {
        const lease = A.reserveDialog(c);
        const reqMat = requirementsMaterial(materials);
        const usableVersions = (reqMat?.versions || []).filter((v) => (v.attachments || []).length > 0 && usableMaterialVersion(v)).sort((a, b) => b.version_no - a.version_no);
        const latestReq = usableVersions[0] || null;
        if (!latestReq) throw new Error('请先在「需求文档」卡片上传至少一份带附件的需求文档');
        const overallPkg = (packages.packages || []).find((p) => p.type === 'overall' && p.batch_id === null);
        const draftVer = overallPkg?.versions?.find((v) => v.status === 'draft');
        const existingDraft = draftVer ? await A.request('/package-versions/' + draftVer.id, null, lease) : null;
        A.assertCurrent(lease);
        const versionOptions = usableVersions.map((v) => {
            const namesText = (v.attachments || []).filter((a) => !a.deleted).map((a) => a.name || a.original_name || '附件').slice(0, 2).join('、');
            const more = (v.attachments || []).filter((a) => !a.deleted).length > 2 ? ' 等' : '';
            return [v.id, '第 ' + v.version_no + ' 版 · ' + (namesText || '已传附件') + more + (v.created_at ? '（' + v.created_at.slice(0, 16) + '）' : '')];
        });
        const defaultReqId = (existingDraft?.snapshot_json?.material_version_ids || []).map(Number).find((id) => usableVersions.some((v) => v.id === id)) || latestReq.id;
        const defaultText = existingDraft?.snapshot_json?.text || '本期建设范围以《PM 需求方案》及下方关键排期为准；业务原始需求作为背景溯源留存。';
        const defs = [
            { name: 'req_version_id', label: '本次锁定的需求文档', required: true, full: true, options: versionOptions, value: defaultReqId, hint: '已自动选入最新一版需求文档；若同时附有业务原始需求与 PM 需求方案，开发与验收以 PM 方案及下方说明为准。' },
            { name: 'text', label: '本期需求范围与边界说明', type: 'textarea', required: true, max: 12000, full: true, value: defaultText, placeholder: '说明本期核心功能范围、明确不含内容与交付原则；需求方负责人确认后即锁定原定计划，开发正式开工。' },
        ];
        const form = A.dialog('一键发起需求与计划确认', defs, async (v, cc) => {
            const text = (v.text || '').trim();
            if (!text) throw new Error('请填写本期需求范围与边界说明');
            const reqVerId = A.id(v.req_version_id);
            const latestPackages = await A.request('/projects/' + detail.project.id + '/packages', null, cc);
            const pkg = (latestPackages.packages || []).find((p) => p.type === 'overall' && p.batch_id === null);
            let packageId = pkg ? pkg.id : null;
            if (!packageId) {
                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'overall' } }, cc);
                packageId = createdPkg.package.id;
            }
            let versionId = pkg?.versions?.find((ver) => ver.status === 'draft')?.id || null;
            if (!versionId) {
                const createdVer = await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, cc);
                versionId = createdVer.version.id;
            }
            const freshVer = await A.request('/package-versions/' + versionId, null, cc);
            const allReqIds = new Set((reqMat?.versions || []).map((x) => Number(x.id)));
            const keptIds = (freshVer.snapshot_json?.material_version_ids || []).map(Number).filter((id) => !allReqIds.has(id));
            keptIds.push(reqVerId);
            const nextSnapshot = Object.assign({}, freshVer.snapshot_json, {
                text,
                material_version_ids: Array.from(new Set(keptIds)),
            });
            await A.request('/package-versions/' + versionId, { method: 'PATCH', body: { snapshot_json: nextSnapshot } }, cc);
            await A.request('/package-versions/' + versionId + '/submit', { method: 'POST', body: {} }, cc);
            await A.render();
            A.notice('已发起需求与计划双确认，等待需求方负责人与开发方负责人共同确认后即可正式开工。');
        }, '保存并发起双确认', lease);
        const planBox = overallPlanPreview(materials);
        if (planBox) form.prepend(planBox);
        form.prepend(A.hint('核对已上传的完整需求文档与开发周期，点击发起后将发给需求方负责人与开发方负责人共同确认（同时知悉需求方领导）；双方确认通过后自动锁定原定计划并完结本阶段。'));
    }
    async function quickAcceptance(detail, node, materials, packages, c) {
        const lease = A.reserveDialog(c);
        const accMat = (materials?.materials || []).find((m) => m.node_id === node.id && m.material_key === 'acceptance-record');
        const usableVersions = (accMat?.versions || []).filter((v) => (v.attachments || []).length > 0 && usableMaterialVersion(v)).sort((a, b) => b.version_no - a.version_no);
        const latestUsable = usableVersions[0] || null;
        const accPkg = (packages.packages || []).find((p) => p.type === 'batch_accept' && p.batch_id === node.batch_id);
        const draftVer = accPkg?.versions?.find((v) => v.status === 'draft');
        const existingDraft = draftVer ? await A.request('/package-versions/' + draftVer.id, null, lease) : null;
        A.assertCurrent(lease);
        const modeOptions = [];
        if (latestUsable) modeOptions.push(['reuse', '沿用已有验收记录（第 ' + latestUsable.version_no + ' 版）']);
        modeOptions.push(['upload', '上传新的验收记录附件']);
        const defaultMode = latestUsable ? 'reuse' : 'upload';
        const defaultText = existingDraft?.snapshot_json?.text || '本批次功能与测试问题已全部验证通过，验收记录见所附文件，申请确认后推进正式上线。';
        const defs = [
            { name: 'text', label: '验收结论与确认正文', type: 'textarea', required: true, max: 12000, full: true, value: defaultText, hint: '说明本次验收范围、测试结果与遗留处理情况；确认人将核对本段正文与所附验收记录。' },
            { name: 'acc_mode', label: '验收记录方式', required: true, full: true, options: modeOptions, value: defaultMode },
            { name: 'files', label: '验收记录附件', type: 'file', multiple: true, full: true, hint: '请上传签字版验收报告、测试验收清单或 UAT 截图（选「上传新的验收记录附件」时必填）。' },
            { name: 'acc_note', label: '验收记录补充说明（可选）', type: 'textarea', max: 2000, full: true },
        ];
        const form = A.dialog('一键发起验收确认', defs, async (v, cc) => {
            const text = (v.text || '').trim();
            if (!text) throw new Error('请填写验收结论与确认正文');
            const mode = v.acc_mode;
            if (mode === 'upload' && !(v.files && v.files.length)) throw new Error('请上传至少一份验收记录附件');
            let accVersionId = mode === 'reuse' && latestUsable ? latestUsable.id : null;
            if (mode === 'upload') {
                const attachment_ids = await A.stageFiles(detail.project.id, v.files, cc);
                const matBody = { body: (v.acc_note || '').trim() || null, attachment_ids, ref_attachment_ids: [] };
                const uploaded = await A.request('/nodes/' + node.id + '/materials/acceptance-record/versions', { method: 'POST', body: matBody }, cc);
                accVersionId = uploaded.version.id;
            }
            const latestPackages = await A.request('/projects/' + detail.project.id + '/packages', null, cc);
            const pkg = (latestPackages.packages || []).find((p) => p.type === 'batch_accept' && p.batch_id === node.batch_id);
            let packageId = pkg ? pkg.id : null;
            if (!packageId) {
                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'batch_accept', batch_id: node.batch_id } }, cc);
                packageId = createdPkg.package.id;
            }
            let versionId = pkg?.versions?.find((ver) => ver.status === 'draft')?.id || null;
            if (!versionId) {
                const createdVer = await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, cc);
                versionId = createdVer.version.id;
            }
            const [freshVer, latestMaterials] = await Promise.all([
                A.request('/package-versions/' + versionId, null, cc),
                A.request('/projects/' + detail.project.id + '/materials', null, cc),
            ]);
            const freshAccMat = (latestMaterials.materials || []).find((m) => m.node_id === node.id && m.material_key === 'acceptance-record');
            const oldAccIds = new Set((freshAccMat?.versions || []).map((x) => Number(x.id)));
            const keptIds = (freshVer.snapshot_json?.material_version_ids || []).map(Number).filter((id) => !oldAccIds.has(id));
            if (accVersionId) keptIds.push(accVersionId);
            const nextSnapshot = Object.assign({}, freshVer.snapshot_json, {
                text,
                material_version_ids: Array.from(new Set(keptIds)),
            });
            await A.request('/package-versions/' + versionId, { method: 'PATCH', body: { snapshot_json: nextSnapshot } }, cc);
            await A.request('/package-versions/' + versionId + '/submit', { method: 'POST', body: {} }, cc);
            await A.render();
            A.notice('已发起验收确认，等待需求方负责人（或管理员代办）核对确认。');
        }, '保存并发起验收确认', lease);
        form.prepend(A.hint('一次上传验收记录并填写验收结论即可直接发起确认；需求方负责人全部确认生效后即可推进正式上线。'));
        const modeSelect = form.querySelector('[name="acc_mode"]');
        const filesLabel = form.querySelector('[name="files"]')?.closest('label');
        const noteLabel = form.querySelector('[name="acc_note"]')?.closest('label');
        const syncMode = () => {
            const m = modeSelect ? modeSelect.value : 'upload';
            if (filesLabel) filesLabel.hidden = m !== 'upload';
            if (noteLabel) noteLabel.hidden = m !== 'upload';
        };
        if (modeSelect) modeSelect.addEventListener('change', syncMode);
        syncMode();
    }
    function withdrawVersion(data, c) {
        A.assertCurrent(c);
        const title = '撤回本版确认';
        A.dialog(title + ' · v' + data.version.version_no, [{ name: 'reason', label: '撤回原因', type: 'textarea', required: true, max: 500, full: true }], async (v, cc) => { await A.request('/package-versions/' + data.version.id + '/withdraw', { method: 'POST', body: { reason: v.reason } }, cc); await A.render(); }, title);
    }
    function versionStepper(data) {
        const st = data.version.status;
        const steps = ['编辑并保存草稿', '发起本版确认', '各方确认签署'];
        const currentIdx = st === 'effective' ? 3 : st === 'pending' ? 2 : data.actions.submit === true ? 1 : 0;
        const bar = A.el('div', 'sbui-flow-steps');
        bar.setAttribute('aria-label', '确认流程进度');
        steps.forEach((lbl, idx) => {
            const done = idx < currentIdx;
            const current = !done && idx === currentIdx;
            const item = A.el('div', 'sbui-flow-step' + (done ? ' done' : current ? ' current' : ''));
            A.append(item, [A.el('span', 'sbui-flow-dot', done ? '✓' : String(idx + 1)), A.el('span', 'sbui-flow-label', lbl)]);
            bar.appendChild(item);
        });
        return bar;
    }
    async function packageVersion(detail, versionId, c) {
        const [data, tasks] = await Promise.all([
            A.request('/package-versions/' + versionId, null, c),
            A.request('/package-versions/' + versionId + '/confirm-tasks', null, c),
        ]);
        if (Number(data.package.project_id) !== Number(detail.project.id)) throw new Error('该内容包版本不属于当前项目');
        const host = A.el('div');
        host.appendChild(A.row(A.link('返回对方确认', { project: detail.project.id, tab: 'packages' }),
            data.package.type === 'initiation' ? A.link('返回立项阶段', { project: detail.project.id, tab: 'plan', stage: 'initiation' }) : null));
        const controls = A.row();
        let editForm = null;
        const savedText = data.snapshot_json.text || '';
        const savedMaterials = (data.snapshot_json.material_version_ids || []).map(String).sort();
        function assertSavedDraft() {
            if (!editForm) return;
            if (editForm.sbuiAssertSaved) { editForm.sbuiAssertSaved(); return; }
            const text = editForm.querySelector('[name="text"]').value;
            const materials = Array.from(editForm.querySelectorAll('[name="material_version_ids[]"]:checked')).map((input) => input.value).sort();
            if (editForm.dataset.submitting === 'true' || text !== savedText || JSON.stringify(materials) !== JSON.stringify(savedMaterials)) throw new Error('有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。');
        }
        if (data.actions.submit === true) controls.appendChild(A.command('发起本版确认', async (cc) => { assertSavedDraft(); await A.request('/package-versions/' + data.version.id + '/submit', { method: 'POST', body: {} }, cc); await A.render(); }, 'primary', c));
        // 55 号 D1：不能发起时展示读接口给出的原因原文（与 actions.submit 同一判定）；无权限时服务端不给原因，这里也不显示。
        else if (data.version.status === 'draft' && data.submit_block && typeof data.submit_block.message === 'string') controls.appendChild(A.hint('当前不能发起确认：' + data.submit_block.message));
        if (data.actions.withdraw === true) controls.appendChild(A.button('撤回本版确认', () => withdrawVersion(data, c)));
        const pendingTask = (tasks.tasks || []).find((task) => task.current_revision && task.current_revision.status === 'pending');
        if (data.version.status === 'pending' && pendingTask) {
            controls.prepend(A.link('去确认（打开全文）→', { task: pendingTask.task_id, revision_id: pendingTask.current_revision.id }, 'primary'));
        }
        const statusHint = data.version.status === 'draft'
            ? (data.actions.submit === true
                ? '草稿已就绪：可点击「发起本版确认」直接发送，或在下方修改后点「保存并发起确认」一步完成。'
                : '在下方完善确认正文与引用材料；满足前置后点击「保存并发起确认」即可发送给对方确认，也可先暂存草稿。')
            : data.version.status === 'pending'
                ? '本版已提交，确认人按固定版本与冻结附件作决定。点击下方或上方按钮打开正式确认签署页。'
                : '保留该版原文与确认事实。后续新草稿不会覆盖此版。';
        const guideBanner = A.append(
            A.el('div', 'sbui-guide-banner' + (data.version.status === 'effective' ? ' calm' : data.version.status === 'draft' && data.actions.submit === true ? ' info' : '')),
            [
                A.append(A.el('div', 'sbui-guide-main'), [
                    A.el('div', 'sbui-guide-title', data.version.status === 'draft'
                        ? (data.actions.submit === true ? '第 2 步：草稿已保存就绪，可以发起本版确认' : '第 1 步：请先完善并保存本版草稿')
                        : data.version.status === 'pending'
                            ? '第 3 步：已发起确认，等待必需确认人打开全文签署'
                            : '已完成：本版确认已生效并冻结'),
                    A.el('div', 'sbui-guide-desc', statusHint),
                ]),
                controls,
            ]
        );
        const versionFacts = [['形成时间', data.version.created_at], ['生效时间', data.version.effective_at]];
        if (data.version.parent_overall_version_id) versionFacts.push(['参照需求与计划版本', '#' + data.version.parent_overall_version_id]);
        host.appendChild(A.panel((names[data.package.type] || data.package.type) + ' v' + data.version.version_no + ' · ' + (states[data.version.status] || data.version.status), [
            versionStepper(data),
            guideBanner,
            A.facts(versionFacts),
        ]));

        function isDraftContentBlock(block) {
            if (!block || typeof block.message !== 'string') return false;
            return block.field === 'snapshot_json.text' || block.message.startsWith('请选入「');
        }
        function attachSaveAndSubmit(form, vData, readSnapshot) {
            const actionsRow = form.querySelector('.sbui-form-actions');
            const errorSlot = form.querySelector('.sbui-error');
            if (!actionsRow) return;
            const block = vData.actions.submit === true ? null : vData.submit_block;
            const externalBlock = block && !isDraftContentBlock(block) ? block : null;
            if (externalBlock) {
                const noticeBox = A.el('div', 'sbui-form-block-hint');
                noticeBox.appendChild(A.el('span', '', '暂不能发起确认：' + externalBlock.message + '（可先点击「保存本版草稿」暂存当前填写）。'));
                if (vData.package.type === 'overall' && externalBlock.message.includes('计划起止日期')) {
                    const overallNode = A.state.plan?.nodes?.find((n) => n.template_key === 'p_overall' && n.batch_id === null);
                    if (overallNode) noticeBox.appendChild(A.link('去补齐关键节点计划 →', { project: detail.project.id, tab: 'plan', node: overallNode.id }));
                }
                form.insertBefore(noticeBox, actionsRow);
            }
            const btn = A.command('保存并发起确认', async (cc) => {
                if (form.dataset.submitting === 'true') return;
                if (!form.reportValidity()) return;
                const snapshot = readSnapshot();
                if (!String(snapshot.text || '').trim()) {
                    if (errorSlot) errorSlot.textContent = '请填写本版确认正文后再发起确认';
                    else A.notice('请填写本版确认正文后再发起确认', true);
                    return;
                }
                if (errorSlot) errorSlot.textContent = '';
                form.dataset.submitting = 'true';
                let savedOk = false;
                try {
                    await A.request('/package-versions/' + vData.version.id, { method: 'PATCH', body: { snapshot_json: snapshot } }, cc);
                    savedOk = true;
                    await A.request('/package-versions/' + vData.version.id + '/submit', { method: 'POST', body: {} }, cc);
                    await A.render();
                    A.notice('已保存并发起确认，等待必需确认人签署。');
                } catch (err) {
                    if (savedOk && A.valid(cc)) {
                        await A.render();
                        A.notice('草稿已保存，但暂未能发起确认：' + A.errorText(err), true);
                        return;
                    }
                    throw err;
                } finally {
                    form.dataset.submitting = 'false';
                }
            }, 'primary', c);
            if (externalBlock) {
                btn.disabled = true;
                btn.title = externalBlock.message;
            }
            actionsRow.appendChild(btn);
        }

        let editPanel = null;
        if (data.actions.edit === true) {
            const materials = await A.request('/projects/' + detail.project.id + '/materials', null, c);
            if (data.package.type === 'initiation') {
                editForm = initiationEditor(detail, data, materials, c);
                attachSaveAndSubmit(editForm, data, editForm.sbuiReadSnapshot);
                editPanel = A.panel('编辑并确认内容', [editForm]);
            } else {
                const isOverall = data.package.type === 'overall';
                const choices = materials.materials.flatMap((m) => m.versions.map((v) => [v.id, m.name + ' · v' + v.version_no + (v.attachments.some((a) => a.masked || a.deleted) ? ' · 含不可新增引用的附件，请替换' : '')]));
                const fields = [
                    {
                        name: 'text',
                        label: isOverall ? '本期需求范围与边界说明' : '本版确认正文',
                        type: 'textarea',
                        max: 12000,
                        value: data.snapshot_json.text || '',
                        full: true,
                        placeholder: isOverall ? '说明本期建设核心范围、明确不含内容与交付标准；业务原始需求作为背景溯源留存，开发与验收以 PM 需求方案及本说明为准。' : undefined,
                    },
                    { name: 'material_version_ids', label: isOverall ? '本次锁定的需求与参考材料' : '本版明确引用的材料版本', type: 'checklist', options: choices, value: data.snapshot_json.material_version_ids || [], full: true, hint: isOverall ? '必选一份带附件的「需求文档」（建草稿时已自动勾选最新版）；同一材料只能选一版。' : '最多100个。同一材料只能选一版；被遮蔽的旧引用须明确替换或移除，不会在保存时自动删掉。' },
                ];
                editForm = A.form(fields, async (v, cc) => {
                    await A.request('/package-versions/' + data.version.id, { method: 'PATCH', body: { snapshot_json: { ...data.snapshot_json, text: v.text, material_version_ids: (v.material_version_ids || []).map(A.id) } } }, cc); await A.render();
                }, '保存本版草稿', c, '');
                if (isOverall) {
                    const planPreview = overallPlanPreview(materials);
                    if (planPreview) editForm.prepend(planPreview);
                }
                attachSaveAndSubmit(editForm, data, () => ({
                    ...data.snapshot_json,
                    text: editForm.querySelector('[name="text"]').value,
                    material_version_ids: Array.from(editForm.querySelectorAll('[name="material_version_ids[]"]:checked')).map((input) => A.id(input.value)),
                }));
                editPanel = A.panel('编辑并确认内容', [editForm]);
            }
        }
        const tasksPanel = A.panel('各方确认任务（打开前不记录浏览）', [A.table(['参与方', '必需确认人', '当前修订状态', '操作'], tasks.tasks.map((task) => [
            task.party_name || '—',
            task.required_name,
            A.badge(revisionStates[task.current_revision.status] || task.current_revision.status, task.current_revision.status === 'confirmed' ? 'green' : task.current_revision.status === 'pending' ? 'amber' : 'red'),
            A.link('明确打开确认全文', { task: task.task_id, revision_id: task.current_revision.id }, task.current_revision.status === 'pending' ? 'primary' : ''),
        ]))]);
        const contentPanel = A.panel('本版确认内容', [A.snapshotView(data.snapshot_json)]);

        // 草稿态把「编辑本版草稿」置顶；待确认态把「各方确认任务」置顶，减少无效滚动。
        if (data.version.status === 'draft') {
            if (editPanel) host.appendChild(editPanel);
            if (data.submit_block?.pending_work?.length) host.appendChild(A.panel('待处理任务和意见', [
                A.row(...data.submit_block.pending_work.map((item) => A.work.itemLink(detail.project.id, item))),
            ]));
            host.appendChild(contentPanel);
            for (const m of data.materials || []) host.appendChild(A.panel('本版引用材料 · ' + m.name + ' v' + m.version_no, [prose(m.body), A.attachmentList(m.attachments, c)]));
            if (tasks.tasks && tasks.tasks.length) host.appendChild(tasksPanel);
        } else {
            if (data.version.status === 'pending') host.appendChild(tasksPanel);
            host.appendChild(contentPanel);
            if (data.scope_adjustments) host.appendChild(A.panel('确认之后的调整', [
                data.scope_adjustments.length ? A.table(['意见', '调整', '记录时间'], data.scope_adjustments.map((item) => [
                    A.work.itemLink(detail.project.id, { kind: 'opinion', id: item.opinion_id, title: item.title }),
                    item.outcome === 'cut_agreed' ? '同意本期移出范围' : '本期做 · 需求调整',
                    item.resolved_at,
                ])) : A.hint('暂无调整。'),
            ]));
            for (const m of data.materials || []) host.appendChild(A.panel('本版引用材料 · ' + m.name + ' v' + m.version_no, [prose(m.body), A.attachmentList(m.attachments, c)]));
            if (data.version.status !== 'pending') host.appendChild(tasksPanel);
        }
        if (data.actions.export_sheet === true) {
            const sheetHost = A.el('div');
            host.appendChild(A.panel('归档确认单', [A.command('加载确认单预览', async (cc) => { const sheet = await A.confirmationSheetFrame(data.version.id, cc); A.assertCurrent(cc); sheetHost.replaceChildren(sheet); }, '', c), sheetHost]));
        }
        return host;
    }
    function versionDocCell(v) {
        const docs = Array.isArray(v.documents) ? v.documents : [];
        if (docs.length > 0) {
            const labelOf = (doc) => (doc.masked ? '（已遮蔽附件）' : doc.deleted ? '（已删除附件）' : (doc.name || doc.material_name || '未命名文档'));
            const allLabels = docs.map(labelOf);
            const box = A.el('div', 'sbui-pkg-docs');
            if (docs.length > 2) box.title = allLabels.join('\n');
            docs.slice(0, 2).forEach((doc, idx) => {
                const label = allLabels[idx];
                const line = A.el('div', 'sbui-pkg-doc-line' + (doc.masked || doc.deleted ? ' muted' : ''), label);
                line.title = label;
                box.appendChild(line);
            });
            if (docs.length > 2) box.appendChild(A.el('div', 'sbui-pkg-doc-more', '等 ' + docs.length + ' 份'));
            return box;
        }
        if (v.no_written_basis === true) return A.el('span', 'sbui-muted', '无书面依据（已说明原因）');
        if (v.text_summary) {
            const summary = A.el('span', 'sbui-pkg-doc-summary', v.text_summary);
            summary.title = v.text_summary;
            return summary;
        }
        return A.el('span', 'sbui-muted', '—');
    }
    function versionConfirmerCell(v) {
        const confirmed = (v.confirmers || [])
            .map((item) => {
                const clean = A.cleanPersonName(item && item.name);
                return clean ? (item.by_admin_proxy ? clean + '（管理员代办）' : clean) : null;
            })
            .filter(Boolean);
        const pending = (v.pending_confirmers || [])
            .map((name) => A.cleanPersonName(name))
            .filter(Boolean);
        if (confirmed.length && pending.length) {
            return A.append(A.el('div', 'sbui-pkg-docs'), [
                A.el('div', '', confirmed.join('、') + '（已确认）'),
                A.el('div', 'sbui-muted', '待 ' + pending.join('、') + ' 确认'),
            ]);
        }
        if (confirmed.length) return A.text(confirmed.join('、'));
        if (pending.length) return A.el('span', 'sbui-muted', '待 ' + pending.join('、') + ' 确认');
        return A.el('span', 'sbui-muted', '—');
    }
    async function packagesTab(detail, params, c) {
        if (params.has('version')) return packageVersion(detail, A.id(params.get('version')), c);
        const data = await A.request('/projects/' + detail.project.id + '/packages', null, c);
        const host = A.el('div');
        host.appendChild(A.panel('对方确认', [A.hint('已保存的版本与确认记录在此查阅，发起新确认请进入对应阶段。')]));
        for (const pkg of data.packages) {
            const part = A.panel(names[pkg.type] || pkg.type);
            part.appendChild(A.table(['版本', '确认文档 / 依据', '状态', '确认人', '生效时间', '操作'], pkg.versions.slice().reverse().map((v) => {
                const tone = v.status === 'effective' ? 'green' : v.status === 'pending' ? 'blue' : v.status === 'draft' ? 'amber' : 'neutral';
                return [
                    A.el('span', 'sbui-pkg-nowrap', '第 ' + v.version_no + ' 版'),
                    versionDocCell(v),
                    A.badge(states[v.status] || v.status, tone),
                    versionConfirmerCell(v),
                    A.el('span', 'sbui-pkg-nowrap', v.effective_at || '—'),
                    A.link('查看该版原文与任务', { project: detail.project.id, tab: 'packages', version: v.id }),
                ];
            })));
            host.appendChild(part);
        }
        return host;
    }
    function gateCards(detail, data) {
        const pid = detail.project.id;
        const nodes = A.state.plan.nodes || [];
        const stageOf = (key) => nodes.find((n) => n.template_key === key);
        const defs = [
            { num: '1', type: 'initiation', title: '立项与授权', desc: '需求方领导本人确认立项依据与授权。', node: stageOf('p_initiation') },
            { num: '2', type: 'overall', title: '需求与计划确认', desc: '需求方负责人与开发方负责人共同确认需求文档与原定排期，签完即可开工。', node: stageOf('p_overall') },
            { num: '3', type: 'batch_accept', title: '上线前验收', desc: '需求方负责人确认验收记录，生效后即可正式上线。', node: nodes.find((n) => n.batch_id !== null && n.status === 'in_progress') || nodes.find((n) => n.batch_id !== null) },
            { num: '4', type: 'closing', title: '整体验收结项', desc: '必做项、意见与任务全部闭环后，由需求方领导确认收口结项。', node: stageOf('p_closing') },
        ];
        let markedCurrent = false;
        const grid = A.el('div', 'sbui-gate-grid');
        for (const item of defs) {
            const pkgs = data.packages.filter((p) => p.type === item.type);
            const effective = pkgs.flatMap((p) => p.versions).find((v) => v.status === 'effective');
            const open = pkgs.flatMap((p) => p.versions).find((v) => v.status === 'pending' || v.status === 'draft');
            const isDone = !!effective;
            const isCurrent = !isDone && !markedCurrent;
            if (isCurrent) markedCurrent = true;
            const cls = 'sbui-gate-card' + (isDone ? ' done' : isCurrent ? ' current' : '');
            const statusNode = isDone
                ? A.badge('✓ 已完成', 'green')
                : open
                    ? A.badge(
                        open.status === 'pending'
                            ? (open.version_no > 1 ? '待各方确认 · 第 ' + open.version_no + ' 次' : '待各方确认')
                            : (open.version_no > 1 ? '草稿待发起 · 第 ' + open.version_no + ' 次' : '草稿待发起'),
                        open.status === 'pending' ? 'blue' : 'amber'
                    )
                    : A.badge(isCurrent ? '下一关口' : '未开启', isCurrent ? 'amber' : 'neutral');
            const actionNode = isDone
                ? A.link('查看确认记录', { project: pid, tab: 'packages', version: effective.id })
                : open
                    ? A.link(open.status === 'pending' ? '查看待确认内容' : '进入确认草稿', { project: pid, tab: 'packages', version: open.id })
                    : item.node
                        ? A.link('进入阶段准备', { project: pid, tab: 'plan', node: item.node.id })
                        : A.text('待开启');
            grid.appendChild(A.append(A.el('div', cls), [
                A.append(A.el('div', 'sbui-gate-head'), [
                    A.row(A.el('span', 'sbui-gate-num', isDone ? '✓' : item.num), A.el('span', 'sbui-gate-title', item.title)),
                    statusNode,
                ]),
                A.el('div', 'sbui-gate-desc', item.desc),
                A.append(A.el('div', 'sbui-gate-foot'), [
                    A.el('span', 'sbui-muted', isDone && effective.effective_at ? effective.effective_at.slice(0, 10) : ''),
                    actionNode,
                ]),
            ]));
        }
        return grid;
    }
    async function overview(detail, params, c) {
        const data = await A.request('/projects/' + detail.project.id + '/packages', null, c);
        const host = A.el('div');
        host.appendChild(A.panel('四大关口与已确认依据', [
            A.hint('关口确认生效后自动冻结附件与原定计划，无需翻阅帮助文档即可按顺序推进。'),
            gateCards(detail, data),
        ], A.row(A.link('核对材料版本', { project: detail.project.id, tab: 'materials' }), A.link('查看内容包', { project: detail.project.id, tab: 'packages' }))));
        const allNodes = A.state.plan.nodes || [];
        const byId = new Map(allNodes.map((n) => [n.id, n]));
        const stageIds = Array.isArray(A.state.plan.display_stage_ids) ? A.state.plan.display_stage_ids : [];
        const seen = new Set();
        const orderedNodes = [];
        for (const id of stageIds) {
            const node = byId.get(id);
            if (node && !seen.has(node.id)) { orderedNodes.push(node); seen.add(node.id); }
        }
        for (const node of allNodes) {
            if (!seen.has(node.id)) { orderedNodes.push(node); seen.add(node.id); }
        }
        const stageLabels = { not_started: '未开始', in_progress: '进行中', closed: '已完成', cancelled: '已取消' };
        const planCard = (A.state.materials?.cards || []).find((card) => card.key === 'project-plan');
        const requiredPlanIds = new Set((planCard?.required_plan_nodes || []).map((rn) => rn.node_id));
        function scheduleCell(n) {
            const planSpan = n.current_plan ? n.current_plan.start + ' → ' + n.current_plan.end : '';
            if (n.status === 'closed') {
                if (n.actual_end) {
                    return planSpan
                        ? A.append(A.el('div', 'sbui-stack'), [A.el('span', '', '完成于 ' + n.actual_end), A.el('span', 'sbui-muted', '计划 ' + planSpan)])
                        : '完成于 ' + n.actual_end;
                }
                return planSpan || '—';
            }
            if (n.status === 'cancelled') return '—';
            if (planSpan) return planSpan;
            if (requiredPlanIds.has(n.id)) return A.badge('待补关键计划', 'amber');
            return A.el('span', 'sbui-muted', '—');
        }
        host.appendChild(A.panel('节点推进', [A.table(['阶段', '状态', '计划 / 完成时间', '操作'], orderedNodes.map((n) => [
            n.name,
            A.badge(stageLabels[n.status] || n.status, n.status === 'closed' ? 'green' : n.status === 'in_progress' ? 'blue' : 'neutral'),
            scheduleCell(n),
            A.link('进入阶段', { project: detail.project.id, tab: 'plan', node: n.id }),
        ])), A.row(A.link('登记与办理', { project: detail.project.id, tab: 'entries' }), A.link('核对上线前置', { project: detail.project.id, tab: 'handover' }))]));
        return host;
    }
    A.registerTab('packages', '对方确认', packagesTab);
    A.createPackageDraft = createPackageDraft;
    A.quickInitiation = quickInitiation;
    A.quickOverall = quickOverall;
    A.quickAcceptance = quickAcceptance;
    A.registerTab('overview', '节点与材料', overview);
}());

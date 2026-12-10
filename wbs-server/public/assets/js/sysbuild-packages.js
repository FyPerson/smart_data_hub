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
    // 草稿写入（PATCH）与发起（submit）都绑定用户所看那一版草稿的 revision（版本详情 / 列表 / PATCH 回包里的 revision）；
    //   别人在期间改过草稿则服务端 409 SYSBUILD_VERSION_CHANGED：提示「草稿已被他人修改，请刷新后重试」并重读页面，不覆盖对方的改动。
    // FB-2z-s4a（347 H1，用户 12-07 裁定）：草稿保存与发起的 expected_revision 在接口侧也是必带（缺 → 400），这里两个请求体构造函数取不到修订就抛错、不构造请求体（调用方因此不发请求）。
    // FB-2h H1（318 M1）：界面「恒带」绑定字段——取不到页面所见的关键排期摘要 / 草稿修订时不发请求，提示刷新（A.PAGE_INCOMPLETE）。
    const PAGE_INCOMPLETE = A.PAGE_INCOMPLETE;
    // FB-2i P2（322 M2）：发起一律要页面加载时那版草稿的修订；取不到（页面数据不完整）就在任何请求之前停下，不再「缺修订就省略 expected_revision 照发」
    const requireRevision = (revision) => { if (!revision) throw new Error(PAGE_INCOMPLETE); return revision; };
    const draftBody = (snapshot, revision) => ({ snapshot_json: snapshot, expected_revision: requireRevision(revision) });
    // FB-2g G9：需求与计划确认包的发起另带预览所见的关键排期摘要 expected_plan_digest（项目计划卡片 plan_digest）；其他类型不传（各调用方先经 requirePlanDigest / openedPlanDigest 保证 overall 取得到摘要）。
    const submitBody = (revision, planDigest) => Object.assign({ expected_revision: requireRevision(revision) }, planDigest ? { expected_plan_digest: planDigest } : {});
    const planDigestOf = (materials) => ((materials && materials.cards) || []).find((card) => card.key === 'project-plan')?.plan_digest || null;
    async function guardRevision(c, work, afterSaved) {
        try { return await work(); } catch (err) {
            if (err && err.status === 409 && err.body && err.body.code === 'SYSBUILD_VERSION_CHANGED' && A.valid(c)) {
                // FB-2g G9：同一错误码也用于发起时的关键排期摘要不符——服务端原因是「关键排期已变化…」，按服务端原文提示；其余仍是草稿修订冲突的固定话术
                //   FB-2h H6（318 风险②）：保存并发起的组合入口里，摘要不符发生在「草稿已写入」之后，提示写明草稿已保存、发起未成功（afterSaved）
                //   FB-2i P5（322 L1）：同一组合入口里首次保存已成功、发起阶段才遇到修订冲突（之后草稿又被改）时，提示写明保存已成功、确认未发起；首次保存本身冲突（afterSaved 为假）保持原提示
                const digestStale = typeof err.body.message === 'string' && err.body.message.startsWith('关键排期已变化');
                const serverText = digestStale ? (afterSaved ? '草稿已保存，发起未成功：' : '') + err.body.message
                    : (afterSaved ? '本次保存已成功，之后草稿又发生变化，确认未发起' : '草稿已被他人修改，请刷新后重试');
                await A.renderThenNotice(c, serverText, true);
                throw Object.assign(new Error(serverText), { stale: true });
            }
            throw err;
        }
    }
    // F13：快捷弹窗打开时若已有草稿，记下当时的 revision；提交时重读的草稿 revision 与它不同 = 别人改过，停下提示，不覆盖。
    async function staleDraft(c, message) {
        if (A.valid(c)) await A.renderThenNotice(c, message || '草稿已被他人修改，请刷新后重试', true);
        throw Object.assign(new Error(message || '草稿已被他人修改，请刷新后重试'), { stale: true });
    }
    async function assertOpenRevision(openRevision, freshVer, c) {
        if (openRevision && freshVer.version.revision !== openRevision && A.valid(c)) await staleDraft(c);
    }
    // FB-2b M-2：快捷弹窗的草稿期望值跟着「本弹窗自己的写入」走。同一弹窗里第一次发起写过草稿后失败（例如确认人缺失 409），补齐后重试时
    //   草稿已经是本弹窗自己写入后的 revision，不能再拿「打开时所见」的旧 revision 去比（否则误报「已被他人修改」）；
    //   打开时没有草稿、提交时却出现了不是本弹窗建的草稿 = 别人新建了草稿，停下提示，不悄悄接管。
    //   open = 打开时所见草稿 { id, revision } 或 null；created(id) 记本弹窗新建的草稿；saved(id, revision) 记本弹窗 PATCH 之后的 revision。
    // FB-2e F11（308 M3）：弹窗「绑定」一份草稿 = 打开时所见的草稿，或本窗口自己新建过的草稿（后者优先）。绑定之后列表里没有草稿、或草稿编号不是它
    //   （已被发起、撤回或替换）就停下提示，绝不再新建——只有「打开时没有草稿、本窗口也没建过」才允许新建。
    //   FB-2e F11 续：本窗口新建草稿后，没记到它的 revision（重读失败）就重试，同样停下提示刷新，不凭空接管。
    const DRAFT_CHANGED = '草稿已变化（已被发起、撤回或替换），请刷新后重试';
    function draftExpectation(openDraftVersion) {
        const open = openDraftVersion && openDraftVersion.version ? { id: openDraftVersion.version.id, revision: openDraftVersion.version.revision || null } : null;
        let own = null;
        const bound = () => own || open;
        return {
            // FB-2g G7（314 H1）：建草稿回包带的修订就是本窗口新建草稿的初始修订（回包里没有时才退回「建后首次读取到的」）
            //   FB-2h H1（318 建议①）：回包没有修订 = 页面数据不完整，停下、不自动写入、提示刷新（草稿已建，留着；先记下编号，之后重试走「本窗口新建的草稿没有记录到修订」那条停下路径）。
            created(id, revision) {
                own = { id, revision: revision || null };
                if (!revision) throw new Error(PAGE_INCOMPLETE);
            },
            saved(id, revision) { own = { id, revision: revision || null }; },
            // 只比草稿身份、不建草稿（F13：先于材料上传调用；F11：先于建包、建版本调用）。listedDraft = 此刻列表里的草稿版本行（带 id、revision），没有草稿传 null。
            //   FB-2g G16（314 M5）：除草稿编号外同时比修订（列表的草稿行已带 revision）——草稿被保存（编号不变）也停在上传之前；自己的修订还没有记录时只比编号。
            async assertIdentity(listedDraft, c) {
                const b = bound();
                const listedId = listedDraft ? listedDraft.id : null;
                if (b) {
                    // FB-2i D1（预筛）：绑定的是「打开时所见」的草稿、而打开时没有读到它的修订 = 页面数据不完整，在任何上传 / 建包 / 写入之前停下，
                    //   不再靠提交时重读的修订去比（那等于拿「此刻所见」当「打开时所见」，别人期间的改动查不出来）。本窗口自己新建 / 保存过的草稿（own）修订缺失走 check 里的专门提示，不在这里拦。
                    if (b === open && !open.revision) await staleDraft(c, PAGE_INCOMPLETE);
                    if (Number(listedId) !== Number(b.id)) await staleDraft(c, DRAFT_CHANGED);
                    if (b.revision && listedDraft.revision !== b.revision) await staleDraft(c);
                    return;
                }
                if (listedId) await staleDraft(c, '发现不是本窗口建立的草稿，请刷新后重试');
            },
            async check(versionId, freshVer, createdNow, c) {
                if (createdNow) {
                    // FB-2c A-LOW-5：本窗口刚新建的草稿没有「打开时所见」可比，但失败重试时要有基准——记下这次提交里重读到的 revision，之后才有校验
                    //   FB-2g G7：建草稿回包已带初始修订时，建后首次读取到的修订与它不同 = 这个间隙里草稿被改过，停下、不保存不发起。
                    if (own && own.id === versionId) {
                        if (own.revision && freshVer.version.revision !== own.revision) await staleDraft(c);
                        else if (!own.revision) own.revision = freshVer.version.revision || null;
                    }
                    return;
                }
                if (own && own.id === versionId) {
                    if (!own.revision) await staleDraft(c, '本窗口新建的草稿没有记录到修订，请刷新后重试');
                    if (freshVer.version.revision !== own.revision) await staleDraft(c);
                    return;
                }
                // 打开时没有修订的情形（FB-2i D1）由 assertIdentity 先行拦下（两个快捷弹窗都是先 assertIdentity、后 check），这里不会再遇到
                if (open && open.id === versionId) { await assertOpenRevision(open.revision, freshVer, c); return; }
                await staleDraft(c, '发现不是本窗口建立的草稿，请刷新后重试');
            },
        };
    }
    // 保存草稿并发起：PATCH 带重读到的 revision，提交带 PATCH 回包的新 revision（两步各自受 409 SYSBUILD_VERSION_CHANGED 保护）
    //   返回 PATCH 回包里的 { id, revision }；onSaved 在 PATCH 成功后、提交之前回调（提交失败时调用方也能拿到已写入的 revision）。
    async function saveAndSubmitDraft(versionId, snapshot, revision, c, onSaved, planDigest) {
        const saved = await guardRevision(c, () => A.request('/package-versions/' + versionId, { method: 'PATCH', body: draftBody(snapshot, revision) }, c));
        const savedRevision = saved && saved.version && saved.version.revision;
        const savedId = saved && saved.version && saved.version.id ? saved.version.id : versionId;
        if (onSaved) onSaved(savedId, savedRevision);
        // FB-2e F13（309 M1）：PATCH 回包没有最新修订就不提交（提交不带期望修订 = 放弃「提交的就是刚保存的这一版」这层保护）；草稿已写入，提示用户刷新核对后再发起
        if (!savedRevision) throw new Error('草稿已保存，但没有取得最新修订，请刷新后核对再发起');
        await guardRevision(c, () => A.request('/package-versions/' + versionId + '/submit', { method: 'POST', body: submitBody(savedRevision, planDigest) }, c), true);
        return { id: savedId, revision: savedRevision };
    }
    // FB-2g G8（314 H2）：上传成功的材料版本按「各附件内容摘要（服务端暂存回包的 sha256，按选择顺序连接）+ 补充说明」缓存：同一份内容在失败重试时复用已建的版本，不重复新增材料版本；
    //   同名同长同修改时间而内容不同的文件摘要不同，不会再被当成同一份。摘要缺失（旧回包）时不缓存。
    //   FB-2h H2（318 M2）：键里再加每个附件的展示文件名（暂存回包的 original_name）：同一文件改名后重选，确认人看到的文件名变了，缓存必须未命中、新建材料版本。
    const stagedKey = (staged, note) => (staged.length && staged.every((s) => s.sha256) ? JSON.stringify(staged.map((s) => [s.sha256, s.name || ''])) + '#' + note : null);
    A.guardRevision = guardRevision;
    A.draftBody = draftBody;
    A.submitBody = submitBody;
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
            // FB-2g G7（314 H1）：建草稿回包带的修订是初始修订；建后首次读取到的修订与它不同 = 间隙里草稿被改过，停下不选材（草稿保留，提示补选）。保存用初始修订，不用首次读取到的。
            const initialRevision = created.version.revision || v.version.revision;
            if (v.version.revision !== initialRevision) {
                warning = isInit
                    ? '立项草稿刚被改动，未自动选入立项依据。已保留立项草稿，请核对后在草稿中补选并保存。'
                    : '需求与计划草稿刚被改动，未自动选入需求文档。已保留草稿，请核对后在草稿中补选并保存。';
                return { ...created, warning };
            }
            const material = isInit ? basisMaterial(materials) : requirementsMaterial(materials);
            const latest = latestUsableVersion(material);
            if (latest) {
                const oldIds = new Set(material.versions.map((x) => x.id));
                const ids = (v.snapshot_json.material_version_ids || []).filter((id) => !oldIds.has(id));
                ids.push(latest.id);
                await A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody({ ...v.snapshot_json, material_version_ids: ids }, initialRevision) }, c);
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
            const openRevision = requireRevision(v.version.revision); // FB-2i D1：只保存的入口同样要页面所见的草稿修订，缺失就在请求之前停下（不再省略 expected_revision 照发）
            await guardRevision(cc, () => A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody(snapshot, openRevision) }, cc));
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
                // FB-2e F12（308 M4）：用「渲染这页时」的草稿修订与快照（v.version.revision / v.snapshot_json）写，不在点击时再读一遍——
                //   点击时再读 = 把页面没展示过的他人新改动当成「页面所见」覆盖掉；他人期间改过草稿则服务端 409，由 guardRevision 提示并重读页面。
                //   同一材料的旧引用一并替换（只剩选入的这一版）。
                const oldBasisIds = new Set((basis.versions || []).map((x) => Number(x.id)));
                const ids = (v.snapshot_json.material_version_ids || []).map(Number).filter((id) => !oldBasisIds.has(id));
                ids.push(latest.id);
                // FB-2g G15（314 M4）：发保存请求期间占用表单的同一把忙锁（与「保存本版草稿」「保存并发起确认」互斥）：表单打 data-submitting，其余操作按钮置灰；结束（成功、失败都算）释放
                const others = Array.from(form.querySelectorAll('.sbui-form-actions button')).filter((b) => b !== add && !b.disabled);
                //   FB-2h H3（318 M3 后半）：同时禁用正文与材料勾选框（请求在途时输入仍可编辑 = 期间输入的内容重绘后悄悄丢掉），结束（成功、失败都算）按原状态恢复，写法同 G15 组合发起。
                const lockedInputs = Array.from(form.querySelectorAll('input, textarea, select')).filter((x) => !x.disabled);
                form.dataset.submitting = 'true';
                for (const b of others) b.disabled = true;
                for (const x of lockedInputs) x.disabled = true;
                try {
                    const openRevision = requireRevision(v.version.revision); // FB-2i D1：同上，缺修订就在请求之前停下
                    await guardRevision(cc, () => A.request('/package-versions/' + v.version.id, { method: 'PATCH', body: draftBody({ ...v.snapshot_json, material_version_ids: Array.from(new Set(ids)) }, openRevision) }, cc));
                    await A.render();
                } finally {
                    if (form.isConnected) { form.dataset.submitting = 'false'; for (const b of others) b.disabled = false; for (const x of lockedInputs) x.disabled = false; }
                }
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
        await A.renderThenNotice(c, result.warning, true);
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
    // FB-2g G17：快捷弹窗保存时在草稿现有快照上覆盖正文与本类材料，草稿里其他已选材料会一并送审而弹窗里看不到——绑定的草稿里除本弹窗处理的那类材料外还有别的材料引用时，加一行说明与「查看草稿」链接。只加说明，不改保存内容。
    function otherMaterialsNote(detail, draftView, ownMaterial) {
        if (!draftView || !draftView.version) return null;
        const own = new Set(((ownMaterial && ownMaterial.versions) || []).map((x) => Number(x.id)));
        const others = ((draftView.snapshot_json && draftView.snapshot_json.material_version_ids) || []).map(Number).filter((id) => !own.has(id));
        if (!others.length) return null;
        const line = A.el('div', 'sbui-hint sbui-draft-other-materials', '草稿里另有 ' + others.length + ' 项已选材料会一并送审 ');
        line.appendChild(A.link('查看草稿', { project: detail.project.id, tab: 'packages', version: draftView.version.id }));
        return line;
    }
    async function quickOverall(detail, node, materials, packages, c) {
        const lease = A.reserveDialog(c);
        // FB-2g G9（314 H3）：弹窗打开时重读一次材料数据再画预览（页面渲染时的旧数据可能已过期）；预览所见的关键排期摘要随发起请求带回，服务端核对
        materials = await A.request('/projects/' + detail.project.id + '/materials', null, lease);
        A.assertCurrent(lease);
        const baselineHint = await A.beforeBaselineHint(detail.project.id, lease);
        A.assertCurrent(lease);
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
            { name: 'req_version_id', label: '本次锁定的需求文档', required: true, full: true, options: versionOptions, value: defaultReqId, hint: (existingDraft && (existingDraft.snapshot_json?.material_version_ids || []).map(Number).some((id) => usableVersions.some((x) => x.id === id))
                    ? '已沿用草稿里引用的需求文档，可改选；' : '默认选中最新一版需求文档，可改选；') + '若同时附有业务原始需求与 PM 需求方案，开发与验收以 PM 方案及下方说明为准。' },
            { name: 'text', label: '本期需求范围与边界说明', type: 'textarea', required: true, max: 12000, full: true, value: defaultText, placeholder: '说明本期核心功能范围、明确不含内容与交付原则；需求方负责人确认后即锁定原定计划，开发正式开工。' },
        ];
        const expectation = draftExpectation(existingDraft); // F13 / M-2：打开时所见草稿 + 本弹窗自己的写入
        const form = A.dialog('一键发起需求与计划确认', defs, async (v, cc) => {
            const text = (v.text || '').trim();
            if (!text) throw new Error('请填写本期需求范围与边界说明');
            // FB-2h H1（318 M1）：打开弹窗时没有读到关键排期摘要 = 页面数据不完整，在任何请求之前停下（不上传、不建包建草稿、不保存、不发起）
            const openedPlanDigest = planDigestOf(materials);
            if (!openedPlanDigest) throw new Error(PAGE_INCOMPLETE);
            const reqVerId = A.id(v.req_version_id);
            // F13（302 M2）：材料清单按「提交这一刻」重读（打开弹窗后需求文档可能又上传 / 作废了版本），不用打开时的旧清单
            const submitMaterials = await A.request('/projects/' + detail.project.id + '/materials', null, cc);
            const submitReqMat = requirementsMaterial(submitMaterials);
            const chosenNow = (submitReqMat?.versions || []).find((x) => Number(x.id) === reqVerId);
            if (!chosenNow || !(chosenNow.attachments || []).length || !usableMaterialVersion(chosenNow)) throw new Error('所选需求文档版本已不可用，请关闭后重新打开并选择当前可用的版本');
            const latestPackages = await A.request('/projects/' + detail.project.id + '/packages', null, cc);
            const pkg = (latestPackages.packages || []).find((p) => p.type === 'overall' && p.batch_id === null);
            // FB-2e F11：绑定了草稿而列表里已没有 / 不是它就停下，不新建（见 draftExpectation）
            const listedDraft = pkg?.versions?.find((ver) => ver.status === 'draft') || null;
            const listedDraftId = listedDraft ? listedDraft.id : null;
            await expectation.assertIdentity(listedDraft, cc);
            let packageId = pkg ? pkg.id : null;
            if (!packageId) {
                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'overall' } }, cc);
                packageId = createdPkg.package.id;
            }
            let versionId = listedDraftId;
            let createdNow = false;
            if (!versionId) {
                const createdVer = await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, cc);
                versionId = createdVer.version.id;
                createdNow = true;
                expectation.created(versionId, createdVer.version.revision);
            }
            const freshVer = await A.request('/package-versions/' + versionId, null, cc);
            const allReqIds = new Set((submitReqMat?.versions || []).map((x) => Number(x.id)));
            const keptIds = (freshVer.snapshot_json?.material_version_ids || []).map(Number).filter((id) => !allReqIds.has(id));
            keptIds.push(reqVerId);
            const nextSnapshot = Object.assign({}, freshVer.snapshot_json, {
                text,
                material_version_ids: Array.from(new Set(keptIds)),
            });
            await expectation.check(versionId, freshVer, createdNow, cc);
            await saveAndSubmitDraft(versionId, nextSnapshot, freshVer.version.revision, cc, expectation.saved, openedPlanDigest);
            await A.renderThenNotice(cc, '已发起需求与计划双确认，等待需求方负责人与开发方负责人共同确认后即可正式开工。');
        }, '保存并发起双确认', lease);
        // F19：提示按「实际所选的那一版」显示（选了非最新版时明说，不沿用「已自动选入最新一版」的固定话术）
        const reqSelect = form.querySelector('[name="req_version_id"]');
        const reqPicked = A.el('div', 'sbui-hint sbui-req-picked');
        const syncPicked = () => {
            const chosen = usableVersions.find((x) => String(x.id) === String(reqSelect ? reqSelect.value : ''));
            reqPicked.textContent = chosen
                ? '本次将锁定：第 ' + chosen.version_no + ' 版' + (chosen.id === latestReq.id ? '（当前最新一版）' : '（不是最新一版，最新为第 ' + latestReq.version_no + ' 版）')
                : '';
        };
        if (reqSelect) { reqSelect.addEventListener('change', syncPicked); reqSelect.closest('label')?.after(reqPicked); }
        syncPicked();
        const planBox = overallPlanPreview(materials);
        if (planBox) form.prepend(planBox);
        const overallNote = otherMaterialsNote(detail, existingDraft, reqMat);
        if (overallNote) form.prepend(overallNote);
        form.prepend(A.hint('发起后由需求方负责人与开发方负责人共同确认。需要提醒时，可在确认详情手动发送通知。'));
        if (baselineHint) form.prepend(baselineHint);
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
        // F19（302 L1）：验收结论由 PM 自己写，不预填「已全部验证通过」这类结论；只沿用已有草稿里自己写过的正文
        const defaultText = existingDraft?.snapshot_json?.text || '';
        const defs = [
            { name: 'text', label: '验收结论与确认正文', type: 'textarea', required: true, max: 12000, full: true, value: defaultText, placeholder: '写明本次验收范围、测试结果与遗留处理情况', hint: '说明本次验收范围、测试结果与遗留处理情况；确认人将核对本段正文与所附验收记录。' },
            { name: 'acc_mode', label: '验收记录方式', required: true, full: true, options: modeOptions, value: defaultMode },
            { name: 'files', label: '验收记录附件', type: 'file', multiple: true, full: true, hint: '请上传签字版验收报告、测试验收清单或 UAT 截图（选「上传新的验收记录附件」时必填）。' },
            { name: 'acc_note', label: '验收记录补充说明（可选）', type: 'textarea', max: 2000, full: true },
        ];
        const expectation = draftExpectation(existingDraft); // F13 / M-2：打开时所见草稿 + 本弹窗自己的写入
        let uploadedAcc = null; // { key, id }：失败重试时复用已建的验收记录材料版本，不重复新增（F13 · 302 M2；FB-2g G8：key = 附件内容摘要 + 补充说明）
        const form = A.dialog('一键发起验收确认', defs, async (v, cc) => {
            const text = (v.text || '').trim();
            if (!text) throw new Error('请填写验收结论与确认正文');
            const mode = v.acc_mode;
            if (mode === 'upload' && !(v.files && v.files.length)) throw new Error('请上传至少一份验收记录附件');
            // FB-2e F13（309 M1）：草稿身份检查先于材料上传（同立项弹窗）
            const preList = await A.request('/projects/' + detail.project.id + '/packages', null, cc);
            const prePkg = (preList.packages || []).find((p) => p.type === 'batch_accept' && p.batch_id === node.batch_id);
            await expectation.assertIdentity(prePkg?.versions?.find((ver) => ver.status === 'draft') || null, cc);
            let accVersionId = mode === 'reuse' && latestUsable ? latestUsable.id : null;
            if (mode === 'upload') {
                // FB-2g G8：每次提交都先暂存，缓存键取暂存回包里的内容摘要（同立项弹窗）
                const staged = await A.stageFilesDetailed(detail.project.id, v.files, cc);
                const key = stagedKey(staged, (v.acc_note || '').trim());
                if (key && uploadedAcc && uploadedAcc.key === key) accVersionId = uploadedAcc.id;
                else {
                    const attachment_ids = staged.map((s) => s.id);
                    const matBody = { body: (v.acc_note || '').trim() || null, attachment_ids, ref_attachment_ids: [] };
                    const uploaded = await A.request('/nodes/' + node.id + '/materials/acceptance-record/versions', { method: 'POST', body: matBody }, cc);
                    accVersionId = uploaded.version.id;
                    uploadedAcc = { key, id: accVersionId };
                }
            }
            const latestPackages = await A.request('/projects/' + detail.project.id + '/packages', null, cc);
            const pkg = (latestPackages.packages || []).find((p) => p.type === 'batch_accept' && p.batch_id === node.batch_id);
            // FB-2e F11：上传之后再比一次，绑定了草稿而列表里已没有 / 不是它就停下，不新建
            const listedDraft = pkg?.versions?.find((ver) => ver.status === 'draft') || null;
            const listedDraftId = listedDraft ? listedDraft.id : null;
            await expectation.assertIdentity(listedDraft, cc);
            let packageId = pkg ? pkg.id : null;
            if (!packageId) {
                const createdPkg = await A.request('/projects/' + detail.project.id + '/packages', { method: 'POST', body: { type: 'batch_accept', batch_id: node.batch_id } }, cc);
                packageId = createdPkg.package.id;
            }
            let versionId = listedDraftId;
            let createdNow = false;
            if (!versionId) {
                const createdVer = await A.request('/packages/' + packageId + '/versions', { method: 'POST', body: {} }, cc);
                versionId = createdVer.version.id;
                createdNow = true;
                expectation.created(versionId, createdVer.version.revision);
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
            await expectation.check(versionId, freshVer, createdNow, cc);
            await saveAndSubmitDraft(versionId, nextSnapshot, freshVer.version.revision, cc, expectation.saved);
            await A.renderThenNotice(cc, '已发起验收确认，等待需求方负责人（或管理员代办）核对确认。');
        }, '保存并发起验收确认', lease);
        form.prepend(A.hint('一次上传验收记录并填写验收结论即可直接发起确认；需求方负责人全部确认生效后即可推进正式上线。'));
        const accNote = otherMaterialsNote(detail, existingDraft, accMat);
        if (accNote) form.prepend(accNote);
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
        A.dialog(title + ' · v' + data.version.version_no, [{ name: 'reason', label: '撤回原因', type: 'textarea', required: true, max: 500, full: true }], async (v, cc) => {
            // FB-2e R5（同 F8a）：409 = 版本状态已变（已被撤回 / 已有结果），旧弹窗不再可提交：关闭弹窗、整页重绘并提示服务端原因
            try { await A.request('/package-versions/' + data.version.id + '/withdraw', { method: 'POST', body: { reason: v.reason } }, cc); } catch (err) {
                if (err && err.status === 409 && A.valid(cc)) { await A.renderThenNotice(cc, A.errorText(err), true); return; }
                throw err;
            }
            await A.render();
        }, title);
    }
    // 后端撤回一版后状态记为 superseded（事件 package_version_withdrawn，项目内容包列表的版本行带 withdrawn_at），版本详情本身不带撤回标记，
    //   所以「是否被撤回」由调用方从列表行查出来传入；纯 superseded（被新版替代）与撤回要分开显示。
    function versionStepper(data, wasWithdrawn, endUnknown) {
        const st = data.version.status;
        const withdrawnEnd = st === 'withdrawn' || (st === 'superseded' && wasWithdrawn === true);
        const steps = ['编辑并保存草稿', '发起本版确认', '各方确认签署'];
        // FB-2b M-3：已撤回 / 已被替代的版本不是「已生效」——前两步按已走过显示，第三步标成终止原因，不显示成走完
        // FB-2c A-LOW-4：生效过（effective_at 非空）后才被新版替代的版本，三步确实都走完了——三步全打勾，另起一行注明「已被新版替代」，不把第三步标成「×」
        const supersededAfterEffective = st === 'superseded' && !withdrawnEnd && !!data.version.effective_at;
        const ended = (st === 'withdrawn' || st === 'superseded') && !supersededAfterEffective;
        const currentIdx = supersededAfterEffective ? 3 : ended ? 2 : st === 'effective' ? 3 : st === 'pending' ? 2 : data.actions.submit === true ? 1 : 0;
        const bar = A.el('div', 'sbui-flow-steps');
        bar.setAttribute('aria-label', '确认流程进度');
        steps.forEach((lbl, idx) => {
            const done = idx < currentIdx;
            const current = !done && idx === currentIdx;
            const endedStep = ended && idx === 2;
            const item = A.el('div', 'sbui-flow-step' + (done ? ' done' : endedStep ? ' ended' : current ? ' current' : ''));
            A.append(item, [A.el('span', 'sbui-flow-dot', done ? '✓' : endedStep ? '×' : String(idx + 1)), A.el('span', 'sbui-flow-label', endedStep ? (withdrawnEnd ? '已撤回，未生效' : endUnknown === true ? '已结束，未生效' : '已被新版替代') : lbl)]);
            bar.appendChild(item);
        });
        if (supersededAfterEffective) {
            const wrap = A.el('div');
            wrap.appendChild(bar);
            wrap.appendChild(A.el('div', 'sbui-flow-ended-note sbui-muted', '已被新版替代'));
            return wrap;
        }
        return bar;
    }
    async function packageVersion(detail, versionId, c, seenRevision) {
        // F15（302 M3）：版本详情是页面主体，任务列表只是附属区——分开加载，任务区失败单独降级（给出提示），不拖垮整页；过期 / 取消照常上抛
        let tasksFailed = null;
        const [data, tasks] = await Promise.all([
            A.request('/package-versions/' + versionId, null, c),
            A.request('/package-versions/' + versionId + '/confirm-tasks', null, c).catch((err) => {
                if (err && (err.stale || err.name === 'AbortError')) throw err;
                tasksFailed = A.errorText(err);
                return { tasks: [] };
            }),
        ]);
        if (Number(data.package.project_id) !== Number(detail.project.id)) throw new Error('该内容包版本不属于当前项目');
        const host = A.el('div');
        // FB-2i P4（322 M4）：通知抽屉依据区「来源 · 查看」链接带上抽屉所见的完整来源修订（seen_revision）；这里读到的修订与它不同 = 抽屉里看到的是另一份修订，页面顶部明确提示，不阻断阅读
        // 预筛 M1：只在读到的版本仍是草稿时比较修订（来源是上一版时链接本就不带 seen_revision；已提交 / 已撤回的版本不是「草稿修订」，不比）。
        // FB-2j 326 M3：链接带了修订（= 抽屉所见是草稿）时，还有两种不能核对的情形也要提示，不阻断阅读：
        //   ①详情已不是草稿（已发起 / 已撤回等）→「抽屉所见草稿的状态已变化」，不比较草稿与冻结快照的修订；②详情仍是草稿但读回包缺修订 →「无法核对与抽屉所见是否一致」。
        const seenBanner = (kind, text) => {
            const banner = A.el('div', 'sbui-notice error sbui-revision-' + kind, text);
            banner.setAttribute('role', 'alert');
            host.appendChild(banner);
        };
        if (seenRevision) {
            // FB-2j 预筛 LOW⑥：状态缺失或不是已知状态（草稿 / 待确认 / 已生效 / 已被取代）时读回包本身不可信，归「无法核对」，不当成「状态已变化」。
            //   补遗四 LOW-4：清单与本文件 :6 的 states 表、:470 / :557 的 withdrawn 防御对齐，含 withdrawn——后端实际不返回它（撤回后状态记为 superseded，schema.js packageVersionStatus 里没有），
            //   按同文件既有的防御写法放进已知集合，真出现该值时按「状态已变化」提示，不误判成读回包不可信。
            if (!['draft', 'pending', 'effective', 'superseded', 'withdrawn'].includes(data.version.status)) seenBanner('unverifiable', '无法核对与抽屉所见是否一致，请返回重新核对');
            else if (data.version.status !== 'draft') seenBanner('state-changed', '抽屉所见草稿的状态已变化，请返回重新核对');
            else if (typeof data.version.revision !== 'string' || !data.version.revision) seenBanner('unverifiable', '无法核对与抽屉所见是否一致，请返回重新核对');
            else if (data.version.revision !== seenRevision) seenBanner('mismatch', '你在通知抽屉看到的是另一份修订，请回到抽屉重新核对后再发送');
        }
        host.appendChild(A.row(A.link('返回对方确认', { project: detail.project.id, tab: 'packages' }),
            data.package.type === 'initiation' ? A.link('返回立项阶段', { project: detail.project.id, tab: 'plan', stage: 'initiation' }) : null));
        const controls = A.row();
        let editForm = null;
        let versionPlanDigest = null; // FB-2g G9：需求与计划包——渲染时读到的材料数据里关键排期摘要（预览所见），两处发起都带它；其他类型恒为 null
        const planDigestFor = () => (data.package.type === 'overall' ? versionPlanDigest : null);
        // FB-2h H1（318 M1）：需求与计划包的发起一律要预览所见的摘要；没取到（页面数据不完整）就在任何请求之前停下，不再「省略字段照发」
        const requirePlanDigest = () => {
            const digest = planDigestFor();
            if (data.package.type === 'overall' && !digest) throw new Error(PAGE_INCOMPLETE);
            return digest;
        };
        // 顶部「发起本版确认」不依赖编辑区是否存在（actions.edit 为假时也要取到摘要）：需求与计划包在能发起或能编辑时都先读一次材料数据取摘要，编辑区复用这一份
        let versionMaterials = null;
        if (data.package.type === 'overall' && (data.actions.submit === true || data.actions.edit === true)) {
            versionMaterials = await A.request('/projects/' + detail.project.id + '/materials', null, c);
            versionPlanDigest = planDigestOf(versionMaterials);
        }
        const savedText = data.snapshot_json.text || '';
        const savedMaterials = (data.snapshot_json.material_version_ids || []).map(String).sort();
        function assertSavedDraft() {
            if (!editForm) return;
            if (editForm.sbuiAssertSaved) { editForm.sbuiAssertSaved(); return; }
            const text = editForm.querySelector('[name="text"]').value;
            const materials = Array.from(editForm.querySelectorAll('[name="material_version_ids[]"]:checked')).map((input) => input.value).sort();
            if (editForm.dataset.submitting === 'true' || text !== savedText || JSON.stringify(materials) !== JSON.stringify(savedMaterials)) throw new Error('有未保存的改动，请先保存本版草稿，或放弃改动后再发起确认。');
        }
        if (data.actions.submit === true) controls.appendChild(A.command('发起本版确认', async (cc) => { assertSavedDraft(); const openRevision = requireRevision(data.version.revision); await guardRevision(cc, () => A.request('/package-versions/' + data.version.id + '/submit', { method: 'POST', body: submitBody(openRevision, requirePlanDigest()) }, cc)); await A.render(); }, 'primary', c));
        // 55 号 D1：不能发起时展示读接口给出的原因原文（与 actions.submit 同一判定）；无权限时服务端不给原因，这里也不显示。
        else if (data.version.status === 'draft' && data.submit_block && typeof data.submit_block.message === 'string') controls.appendChild(A.hint('当前不能发起确认：' + data.submit_block.message));
        if (data.actions.withdraw === true) controls.appendChild(A.button('撤回本版确认', () => withdrawVersion(data, c)));
        // F19（302 L1）：顶部「去确认」只指向本人可办的那一项任务（服务端 can_decide，来自项目内容包列表的任务摘要），不再拿第一个待确认任务凑数
        const decidableIds = new Set();
        let wasWithdrawn = data.version.status === 'withdrawn';
        let endKnown = true;
        if (data.version.status === 'pending' || data.version.status === 'superseded') {
            try {
                const pk = await A.request('/projects/' + detail.project.id + '/packages', null, c);
                let matched = false;
                for (const p of (pk.packages || [])) for (const ver of (p.versions || [])) if (Number(ver.id) === Number(data.version.id)) {
                    matched = true;
                    if (ver.withdrawn_at) wasWithdrawn = true;
                    for (const t of (ver.tasks || [])) if (t.can_decide === true) decidableIds.add(Number(t.task_id));
                }
                if (!matched) endKnown = false;
            } catch (err) { if (err && (err.stale || err.name === 'AbortError')) throw err; endKnown = false; }
            A.assertCurrent(c);
        }
        // FB-2c A-LOW-2：没生效过的 superseded 版本，是「被撤回」还是「被新版替代」只能靠列表行判断；列表读失败时两种都不下结论，给中性文案并提示刷新（生效过的版本一定是被替代，不受影响）
        const endUnknown = data.version.status === 'superseded' && !data.version.effective_at && !endKnown && !wasWithdrawn;
        const pendingTask = (tasks.tasks || []).find((task) => decidableIds.has(Number(task.task_id)) && task.current_revision && task.current_revision.status === 'pending');
        if (data.version.status === 'pending' && pendingTask) {
            controls.prepend(A.link('去确认（打开全文）→', { task: pendingTask.task_id, revision_id: pendingTask.current_revision.id }, 'primary'));
        }
        const statusHint = data.version.status === 'draft'
            ? (data.actions.submit === true
                ? '草稿已就绪：可点击「发起本版确认」直接发送，或在下方修改后点「保存并发起确认」一步完成。'
                : '在下方完善确认正文与引用材料；满足前置后点击「保存并发起确认」即可发送给对方确认，也可先暂存草稿。')
            : data.version.status === 'pending'
                ? '本版已提交，确认人按固定版本与冻结附件作决定。点击下方或上方按钮打开正式确认签署页。'
                : wasWithdrawn
                    ? '该版已被撤回，没有生效；保留原文与撤回记录。后续新草稿不会覆盖此版。'
                    : endUnknown
                        ? '撤回 / 替代状态读取失败，请刷新页面后重试；保留原文与确认事实。'
                        : data.version.status === 'superseded'
                        ? '该版已被新版替代，不再是当前依据；保留原文与确认事实。'
                        : '保留该版原文与确认事实。后续新草稿不会覆盖此版。';
        const guideBanner = A.append(
            A.el('div', 'sbui-guide-banner' + (data.version.status === 'effective' ? ' calm' : data.version.status === 'draft' && data.actions.submit === true ? ' info' : '')),
            [
                A.append(A.el('div', 'sbui-guide-main'), [
                    A.el('div', 'sbui-guide-title', data.version.status === 'draft'
                        ? (data.actions.submit === true ? '第 2 步：草稿已保存就绪，可以发起本版确认' : '第 1 步：请先完善并保存本版草稿')
                        : data.version.status === 'pending'
                            ? '第 3 步：已发起确认，等待必需确认人打开全文签署'
                            : wasWithdrawn ? '该版已撤回，未生效'
                                : endUnknown ? '该版已结束，未生效（撤回 / 替代状态读取失败，刷新后重试）'
                                : data.version.status === 'superseded' ? '该版已被新版替代，不再是当前依据'
                                    : '已完成：本版确认已生效并冻结'),
                    A.el('div', 'sbui-guide-desc', statusHint),
                ]),
                controls,
            ]
        );
        const versionFacts = [['形成时间', data.version.created_at], ['生效时间', data.version.effective_at]];
        if (data.version.parent_overall_version_id) versionFacts.push(['参照需求与计划版本', '#' + data.version.parent_overall_version_id]);
        // FB-2c A-LOW-3：面板标题与列表页对撤回过的版本统一显示「已撤回」（后端状态是 superseded，靠 withdrawn_at 区分）
        const panelState = wasWithdrawn ? '已撤回' : endUnknown ? '已结束' : (states[data.version.status] || data.version.status);
        if (data.package.type === 'overall' && data.version.status === 'draft' && (data.actions.submit || data.actions.edit)) {
            const baselineHint = await A.beforeBaselineHint(detail.project.id, c);
            A.assertCurrent(c);
            if (baselineHint) host.appendChild(baselineHint);
        }
        host.appendChild(A.panel((names[data.package.type] || data.package.type) + ' v' + data.version.version_no + ' · ' + panelState, [
            versionStepper(data, wasWithdrawn, endUnknown),
            endUnknown ? A.el('div', 'sbui-error sbui-view-degraded', '撤回 / 替代状态暂时读取失败；刷新页面后可重试。') : null,
            guideBanner,
            A.facts(versionFacts),
        ]));

        // 302 M1：「保存并发起」能否在本表单里补救，按服务端稳定的 block_code 判断（不再按文案前缀 / 字段名猜）：
        //   正文缺失、材料没选入这两类是表单里就能补的（保存后再判），其余原因（权限、确认人、前置、范围被拒 SCOPE_REJECTED 等）在表单里补不了。
        const FORM_FIXABLE_BLOCKS = new Set(['CONFIRMATION_TEXT_MISSING', 'INITIATION_BASIS_MISSING', 'REQUIREMENTS_DOC_MISSING', 'ACCEPTANCE_RECORD_MISSING']);
        function isDraftContentBlock(block) {
            return !!block && FORM_FIXABLE_BLOCKS.has(block.block_code);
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
            // FB-2b 7：INITIATION_BASIS_MISSING 维持「不置灰」（前端预判只提示不阻断，最终由服务端裁定）；只在本表单确有文件上传入口时才说「可在本表单补齐」，
            //   没有入口（草稿表单只能勾选已有材料版本）就提示去立项依据卡上传，不把用户引向一个不存在的入口。
            if (block && block.block_code === 'INITIATION_BASIS_MISSING') {
                const hasUploadEntry = !!form.querySelector('input[type="file"]');
                const basisHint = A.el('div', 'sbui-form-block-hint sbui-basis-missing-hint');
                basisHint.appendChild(A.el('span', '', '尚未满足：' + block.message + (hasUploadEntry ? '（可在本表单补齐后再发起）。' : '（本表单没有上传入口，请先到立项依据卡上传带书面附件的立项依据，再回来勾选）。')));
                if (!hasUploadEntry) basisHint.appendChild(A.link('去立项依据卡 →', { project: detail.project.id, tab: 'plan', stage: 'initiation' }));
                form.insertBefore(basisHint, actionsRow);
            }
            const plainSave = form.querySelector('button[type="submit"]');
            const btn = A.command('保存并发起确认', async (cc) => {
                // FB-2e F15（309 M4）：与「保存本版草稿」共用表单忙锁（form.dataset.submitting，sysbuild-ui.js form 的提交入口也认它）——任一条在飞，另一条的点击直接返回
                if (form.dataset.submitting === 'true') return;
                if (!form.reportValidity()) return;
                const snapshot = readSnapshot();
                if (!String(snapshot.text || '').trim()) {
                    if (errorSlot) errorSlot.textContent = '请填写本版确认正文后再发起确认';
                    else A.notice('请填写本版确认正文后再发起确认', true);
                    return;
                }
                if (errorSlot) errorSlot.textContent = '';
                // FB-2h H1：摘要取不到就在写任何东西之前停下（不先保存草稿）
                const submitPlanDigest = requirePlanDigest();
                const openRevision = requireRevision(vData.version.revision); // FB-2i P2：首次保存也要页面所见的修订，缺失就在保存之前停下
                form.dataset.submitting = 'true';
                if (plainSave) plainSave.disabled = true;
                // FB-2g G15（314 M4）：运行期间禁用表单里的输入控件（点击时已取过快照，期间输入的内容不会进这次保存也不该被悄悄丢掉），结束（成功、失败都算）按原状态恢复
                const lockedInputs = Array.from(form.querySelectorAll('input, textarea, select')).filter((x) => !x.disabled);
                for (const x of lockedInputs) x.disabled = true;
                let savedOk = false;
                try {
                    // 绑定页面所见草稿的 revision：PATCH 带它，提交带 PATCH 回包的新 revision
                    const saved = await guardRevision(cc, () => A.request('/package-versions/' + vData.version.id, { method: 'PATCH', body: draftBody(snapshot, openRevision) }, cc));
                    savedOk = true;
                    // FB-2e F13（309 M1）：PATCH 回包没有最新修订就不提交——没有它，提交只能不带期望值，等于放弃「提交的就是刚保存的那一版」这层保护
                    const savedRevision = saved && saved.version && saved.version.revision;
                    if (!savedRevision) throw new Error('草稿已保存，但没有取得最新修订，请刷新后核对再发起');
                    await guardRevision(cc, () => A.request('/package-versions/' + vData.version.id + '/submit', { method: 'POST', body: submitBody(savedRevision, submitPlanDigest) }, cc), true);
                    await A.renderThenNotice(cc, '已保存并发起确认，等待必需确认人签署。');
                } catch (err) {
                    if (savedOk && A.valid(cc) && !err.stale) {
                        await A.renderThenNotice(cc, err && err.message === '草稿已保存，但没有取得最新修订，请刷新后核对再发起' ? err.message : '草稿已保存，但暂未能发起确认：' + A.errorText(err), true);
                        return;
                    }
                    throw err;
                } finally {
                    form.dataset.submitting = 'false';
                    if (plainSave && form.isConnected && A.valid(cc)) plainSave.disabled = false;
                    if (form.isConnected) for (const x of lockedInputs) x.disabled = false;
                }
            }, 'primary', c);
            // FB-2e F14（309 M3）：服务端判当前不能发起（actions.submit 不为 true），且原因不是表单里能补救的四类（正文缺失 / 立项依据缺失 / 需求文档缺失 / 验收记录缺失）时置灰；
            //   没给原因（服务端对无权限者不给原因）也置灰，提示写「当前不能发起确认」。能补救的四类仍不置灰（前端预判只提示不阻断，最终由服务端裁定）。
            if (vData.actions.submit !== true && !isDraftContentBlock(vData.submit_block)) {
                btn.disabled = true;
                btn.title = externalBlock ? externalBlock.message : '当前不能发起确认';
            }
            actionsRow.appendChild(btn);
        }

        let editPanel = null;
        if (data.actions.edit === true) {
            const materials = versionMaterials || await A.request('/projects/' + detail.project.id + '/materials', null, c);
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
                    const openRevision = requireRevision(data.version.revision); // FB-2i D1：同上，缺修订就在请求之前停下
                    await guardRevision(cc, () => A.request('/package-versions/' + data.version.id, { method: 'PATCH', body: draftBody({ ...data.snapshot_json, text: v.text, material_version_ids: (v.material_version_ids || []).map(A.id) }, openRevision) }, cc)); await A.render();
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
        if (tasksFailed) tasksPanel.appendChild(A.el('p', 'sbui-error sbui-tasks-degraded', '确认任务列表暂时读取失败：' + tasksFailed + '。版本内容不受影响，可刷新页面重试。'));
        const contentPanel = A.panel('本版确认内容', [A.snapshotView(data.snapshot_json)]);

        // 草稿态把「编辑本版草稿」置顶；待确认态把「各方确认任务」置顶，减少无效滚动。
        if (data.version.status === 'draft') {
            if (editPanel) host.appendChild(editPanel);
            if (data.submit_block?.pending_work?.length) host.appendChild(A.panel('待处理任务', [
                A.row(...A.work.closingItemLinks(detail.project.id,data.submit_block.pending_work)),
            ]));
            host.appendChild(contentPanel);
            for (const m of data.materials || []) host.appendChild(A.panel('本版引用材料 · ' + m.name + ' v' + m.version_no, [prose(m.body), A.attachmentList(m.attachments, c)]));
            if ((tasks.tasks && tasks.tasks.length) || tasksFailed) host.appendChild(tasksPanel);
        } else {
            if (data.version.status === 'pending') host.appendChild(tasksPanel);
            host.appendChild(contentPanel);
            if (data.version.status === 'effective' && Array.isArray(data.scope_adjustments)) host.appendChild(A.panel('当前范围账', [
                data.scope_adjustments.length ? A.table(['任务','范围影响','工时'], data.scope_adjustments.map(item => [
                    A.work.itemLink(detail.project.id, item),
                    item.scope_impact === 'decrease' ? '范围缩减' : '范围增加',
                    item.work_hours == null ? '—' : item.work_hours + ' 小时',
                ])) : A.hint('暂无已计入的范围变更。'),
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
        if (params.has('version')) return packageVersion(detail, A.id(params.get('version')), c, params.get('seen_revision') || null);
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
                    A.badge(v.status === 'superseded' && v.withdrawn_at ? '已撤回' : (states[v.status] || v.status), tone), // FB-2c A-LOW-3：撤回过的版本（后端状态是 superseded，列表行带 withdrawn_at）显示「已撤回」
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
            { num: '4', type: 'closing', title: '整体验收结项', desc: '必做项完成、任务办理和确认收口后，由需求方领导确认结项。', node: stageOf('p_closing') },
        ];
        let markedCurrent = false;
        const grid = A.el('div', 'sbui-gate-grid');
        for (const item of defs) {
            // FB-2b M-3：验收概览按批次取包——批次验收卡只看它所对应批次（item.node.batch_id）的包，不把别的批次的生效版本当成本关口已完成；其余类型本来就只有一个包
            const pkgs = data.packages.filter((p) => p.type === item.type && (item.type !== 'batch_accept' || (item.node && Number(p.batch_id) === Number(item.node.batch_id))));
            const allVersions = pkgs.flatMap((p) => p.versions);
            const effective = allVersions.filter((v) => v.status === 'effective').sort((a, b) => b.version_no - a.version_no)[0];
            const pendingNew = allVersions.find((v) => v.status === 'pending');
            const open = pendingNew || allVersions.find((v) => v.status === 'draft');
            // 已生效又有新版待确认：并列显示「已生效 vN（当前依据）」与「vM 待确认」，不只显示「✓ 已完成」（新版没批准前仍以已生效版为当前）
            const isDone = !!effective && !pendingNew;
            const effectiveAndPending = !!effective && !!pendingNew;
            const isCurrent = !isDone && !markedCurrent;
            if (isCurrent) markedCurrent = true;
            const cls = 'sbui-gate-card' + (isDone ? ' done' : isCurrent ? ' current' : '');
            const statusNode = effectiveAndPending
                ? A.row(A.badge('已生效 v' + effective.version_no + '（当前依据）', 'green'), A.badge('v' + pendingNew.version_no + ' 待确认', 'blue'))
                : isDone
                ? A.badge('✓ 已完成', 'green')
                : open
                    ? A.badge(
                        open.status === 'pending'
                            ? (open.version_no > 1 ? '待各方确认 · 第 ' + open.version_no + ' 次' : '待各方确认')
                            : (open.version_no > 1 ? '草稿待发起 · 第 ' + open.version_no + ' 次' : '草稿待发起'),
                        open.status === 'pending' ? 'blue' : 'amber'
                    )
                    : A.badge(isCurrent ? '下一关口' : '未开启', isCurrent ? 'amber' : 'neutral');
            const actionNode = effectiveAndPending
                ? A.row(A.link('查看确认记录', { project: pid, tab: 'packages', version: effective.id }), A.link('查看待确认内容', { project: pid, tab: 'packages', version: pendingNew.id }))
                : isDone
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
    A.quickOverall = quickOverall;
    A.quickAcceptance = quickAcceptance;
    A.registerTab('overview', '节点与材料', overview);
}());

'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');

const T_MATERIAL = 'B3.2 卡片合格版本与声明生效顺序';
const T_SCOPE = 'B3.2 三职责计划与范围材料';
const T_CLOSING = 'B3.2 结项两处卡片检查';
const T_CANCEL = 'B3.2 验收阶段不可取消';
const T_CLOSING_FALLBACK = 'B3.2 结项保留未被卡片覆盖的批次阻塞';
const T_GATE_AUTO_CLOSE = 'B3.2 门禁阶段确认生效后自动完结（口径 1）';
const T_INITIATION_TASK_GATE = 'U2 立项确认生效：已交回的事项阻止阶段自动完结，办完后新版生效可完结';
const T_CONTRACT_TASK_GATE = 'U2 合同卡标为不适用：待复核的本期事项阻止阶段自动完结，办完后可完结';
const T_RAW_REQ_DUAL_CONFIRM = 'B3.3 需求阶段原始需求交接与需求开发双确认';
const T_R5_INITIATION_DEV = 'B3.4 立项强制书面依据、开发方负责人与多开发人员、立项通知与钉钉已读查询';

function defineCardCases(T) {
  const { test, api, U, expectErr, sqlAll, sqlGet, sqlRun, confirm: H } = T;
  const get = (url) => api(U.pm, 'GET', url);
  const post = (url, body = {}) => api(U.pm, 'POST', url, body);
  const plan = async (pid) => (await get(`/sysbuild/projects/${pid}/plan`)).body;
  const cards = async (pid) => (await get(`/sysbuild/projects/${pid}/materials`)).body.cards;
  const card = async (pid, key) => (await cards(pid)).find((item) => item.key === key);
  const end = (node, key) => `/sysbuild/nodes/${node.id}/materials/${key}`;
  const reason = '已经在线下核准，此项目没有相应书面材料';
  const mark = (node, key, text = reason) => post(end(node, key) + '/not-applicable', { reason: text });
  const upload = (node, key, body) => post(end(node, key) + '/versions', body);
  const submit = (vid) => post(`/sysbuild/package-versions/${vid}/submit`);
  const expectCode = (r, code, field) => assert.deepStrictEqual([r.status, r.body.code, r.body.field], [code, code === 400 ? 'SYSBUILD_INVALID_INPUT' : 'SYSBUILD_STATE', field]);
  const setPlan = (node) => post(`/sysbuild/nodes/${node.id}/schedule`, { kind: 'plan', planned_start: H.PLAN_START, planned_end: H.PLAN_END });
  const create = async (buildType) => {
    const pid = await H.newProject(buildType);
    await H.seedParty(pid, '需求部门', U.own, U.del);
    await H.seedDevParty(pid);
    const view = await plan(pid);
    return { pid, batch: view.batches[0].id, nodes: Object.fromEntries(view.nodes.map((node) => [node.template_key, node])) };
  };

  test(T_MATERIAL, async () => {
    const { pid, nodes } = await create('outsource');
    const initial = await cards(pid);
    assert.strictEqual(initial.filter((item) => item.required).length, 11);
    assert.deepStrictEqual(initial.filter((item) => !item.required).map((item) => item.key).sort(), ['prototype-design', 'test-report', 'user-manual']);
    expectCode(await upload(nodes.p_initiation, 'contract-order', { body: '错阶段' }), 409, 'key');
    expectCode(await upload(nodes.p_contract, 'contract-order', { name: '试图改名', body: '正文' }), 400, 'name');
    expectCode(await upload(nodes.b_dev, 'required-custom-1', { name: '抢先占用', body: '正文' }), 409, 'key');
    const added = await post(`/sysbuild/nodes/${nodes.b_dev.id}/material-cards`, { name: '自建验收前资料' });
    assert.strictEqual(added.status, 201, added.text);
    const custom = added.body.material.material_key;
    for (const [node, key] of [[nodes.p_contract, 'contract-order'], [nodes.b_trial, 'operations-handover'], [nodes.b_dev, custom]]) {
      const stated = await mark(node, key);
      assert.strictEqual(stated.status, 201, stated.text);
      assert.strictEqual((await card(pid, key)).declaration.id, stated.body.event_id);
      // B27（300 M1）：已标为不适用的卡片，上传新版本（含会失败的输入）一律先 409「请先恢复适用」，说明不变、不新增版本；要补材料先恢复适用。
      const versionsOf = async () => (await sqlGet('SELECT COUNT(*) AS n FROM sysbuild_material_versions WHERE material_id = (SELECT id FROM sysbuild_materials WHERE node_id = ? AND material_key = ?)', [node.id, key])).n;
      const versionsBefore = await versionsOf();
      const declaredUpload = await upload(node, key, { body: '上传失败', attachment_ids: [999999] });
      expectCode(declaredUpload, 409, 'key');
      assert.ok(declaredUpload.body.message.includes('请先恢复适用'), declaredUpload.body.message);
      assert.strictEqual((await card(pid, key)).declaration.id, stated.body.event_id, '被拒的上传没有使旧说明失效');
      expectCode(await upload(node, key, { body: '只有正文的最新一版' }), 409, 'key');
      assert.strictEqual(await versionsOf(), versionsBefore, '被拒的上传不新增版本');
      const repeated = await mark(node, key);
      expectCode(repeated, 409, 'key'); // B27：重复声明同样 409「请先恢复适用」，不再叠一条说明
      assert.ok(repeated.body.message.includes('请先恢复适用'), repeated.body.message);
      assert.strictEqual((await card(pid, key)).declaration.id, stated.body.event_id, 'B27：被拒的重复声明不换说明');
      // 旧数据（B27 之前「说明之后又传了版本」的卡片）读面仍按「后传版本使说明失效」：夹具直接补一版 + 同秒事件，不经上传端点。
      const legacyMaterial = await sqlGet('SELECT id FROM sysbuild_materials WHERE node_id = ? AND material_key = ?', [node.id, key]);
      const legacyVersion = await sqlRun("INSERT INTO sysbuild_material_versions (material_id, version_no, body, created_by) VALUES (?, ?, '旧数据补传版', ?)", [legacyMaterial.id, versionsBefore + 1, U.pm]);
      await sqlRun("INSERT INTO sysbuild_events (project_id, object_type, object_id, event_type, payload_json, operator_id, operator_name, created_at) VALUES (?, 'material_version', ?, 'material_version_created', '{}', ?, '旧数据夹具', '2026-11-25 15:10:00')", [pid, legacyVersion.lastID, U.pm]);
      await sqlRun("UPDATE sysbuild_events SET created_at = '2026-11-25 15:10:00' WHERE id = ?", [stated.body.event_id]);
      assert.deepStrictEqual([(await card(pid, key)).complete, (await card(pid, key)).declaration], [false, null], '同秒补传的旧数据也使说明失效');
      const restated = await mark(node, key);
      assert.strictEqual(restated.status, 201, restated.text);
      assert.strictEqual((await post(end(node, key) + '/restore-applicable', { reason: '补材料前先恢复适用' })).status, 201, '恢复适用后才能上传');
      const first = await H.stageAtt(pid, U.pm);
      const second = await H.stageAtt(pid, U.pm);
      const withFiles = await upload(node, key, { attachment_ids: [first, second] });
      assert.strictEqual(withFiles.status, 201, withFiles.text);
      assert.strictEqual((await upload(node, key, { body: '更新的正文版不替换先前合格版' })).status, 201);
      assert.deepStrictEqual((await card(pid, key)).qualified_version_ids, [withFiles.body.version.id]);
      expectCode(await mark(node, key), 409, 'key');
      assert.strictEqual((await post(`/sysbuild/attachments/${first}/mask`, { reason: '该材料包含受控信息' })).status, 200);
      const afterMask = await card(pid, key);
      assert.deepStrictEqual([afterMask.complete, afterMask.declaration, afterMask.actions.mark_not_applicable], [false, null, true], '部分失效也不重新激活上传前的说明');
      assert.strictEqual((await mark(node, key)).status, 201, '仍无合格版可重新填');
      const markedCard = await card(pid, key);
      assert.strictEqual(markedCard.complete, true);
      const expectedActions = { upload: false, mark_not_applicable: false, restore_applicable: true };
      if (key.startsWith('required-custom-')) expectedActions.remove_card = true;
      assert.deepStrictEqual(markedCard.actions, expectedActions, '标为不适用后隐藏上传与标为不适用，提供恢复为适用');
      const restored = await post(end(node, key) + '/restore-applicable', { reason: '后续补充合同，恢复为适用' });
      assert.strictEqual(restored.status, 201, restored.text);
      const afterRestore = await card(pid, key);
      assert.deepStrictEqual([afterRestore.complete, afterRestore.declaration, afterRestore.actions.upload, afterRestore.actions.mark_not_applicable], [false, null, true, true], '恢复适用后回到待补材料状态');
      expectCode(await post(end(node, key) + '/restore-applicable', {}), 409, 'key');
      assert.strictEqual((await mark(node, key)).status, 201, '恢复后仍可再次标为不适用');
    }
    expectCode(await mark(nodes.p_initiation, 'initiation-basis'), 409, 'key');
    expectCode(await upload(nodes.p_initiation, 'initiation-basis', { body: '立项依据缺附件' }), 400, 'attachment_ids');
    expectCode(await mark(nodes.p_overall, 'requirements-document', '短'), 409, 'key');
    expectCode(await mark(nodes.b_uat, 'acceptance-record', '短'), 409, 'key');
    expectCode(await upload(nodes.p_overall, 'requirements-document', { body: '缺附件' }), 400, 'attachment_ids');
    // 自建必做材料卡片支持软删除（只追加事件），预设卡片不可删除
    expectCode(await post(end(nodes.p_contract, 'contract-order') + '/remove-card', {}), 409, 'key');
    const removable = (await post(`/sysbuild/nodes/${nodes.b_dev.id}/material-cards`, { name: '待删除自建卡' })).body.material;
    const beforeRemove = await card(pid, removable.material_key);
    assert.strictEqual(beforeRemove.actions.remove_card, true, '自建卡片暴露 remove_card 动作');
    assert.strictEqual((await post(end(nodes.b_dev, removable.material_key) + '/remove-card', { reason: '误建卡片，确认删除' })).status, 201);
    assert.strictEqual(await card(pid, removable.material_key), undefined, '删除后不再出现在阶段卡片列表中');
    expectCode(await post(end(nodes.b_dev, removable.material_key) + '/remove-card', {}), 409, 'key');
    expectCode(await mark(nodes.b_dev, removable.material_key), 409, 'key');
    expectCode(await upload(nodes.b_dev, removable.material_key, { body: '已删卡片不能继续上传' }), 409, 'key');
    const audit = (await get(`/sysbuild/projects/${pid}/events?limit=100`)).body.items;
    assert.ok(audit.some((item) => item.label === '将材料标为不适用'));
    assert.ok(audit.some((item) => item.label === '恢复材料为适用'));
    assert.ok(audit.some((item) => item.label === '删除自建材料卡片'));
  });

  test(T_SCOPE, async () => {
    for (const [buildType, keys, roles] of [
      ['outsource', ['b_uat', 'b_trial', 'p_closing'], [['acceptance'], ['golive'], ['closing']]],
      ['procurement', ['b_training', 'b_trial', 'p_closing'], [['acceptance'], ['golive'], ['closing']]],
      ['inhouse', ['b_golive', 'p_closing'], [['acceptance', 'golive'], ['closing']]],
    ]) {
      const { pid, nodes } = await create(buildType);
      await H.produceEffectiveInitiation(pid);
      const version = await H.mkVersion(await H.mkPackage(pid, 'overall'));
      expectErr(await submit(version), 409, 'SYSBUILD_STATE', '所需日期为空');
      const planCardBefore = await card(pid, 'project-plan');
      assert.strictEqual(planCardBefore.complete, false);
      assert.strictEqual(planCardBefore.missing_plan_nodes.length, keys.length, 'project-plan 卡片返回缺失计划的关键节点列表');
      assert.strictEqual(planCardBefore.required_plan_nodes.length, keys.length);
      for (const key of keys) assert.strictEqual((await setPlan(nodes[key])).status, 201);
      const planCardAfter = await card(pid, 'project-plan');
      assert.strictEqual(planCardAfter.complete, true, '计划齐全独立于范围是否生效');
      assert.deepStrictEqual(planCardAfter.missing_plan_nodes, [], '补齐后缺失列表为空');
      assert.strictEqual((await card(pid, 'overall')).complete, false);
      const draft = (await get(`/sysbuild/package-versions/${version}`)).body;
      assert.deepStrictEqual(draft.submit_block, { code: 'SYSBUILD_STATE', block_code: 'REQUIREMENTS_DOC_MISSING', message: '请选入「需求文档」中带可用附件的一版' }); // B32：稳定原因码
      assert.strictEqual((await submit(version)).body.message, draft.submit_block.message);
      const basis = await H.prepareBasisVersion(version);
      const submitted = await submit(version);
      assert.strictEqual(submitted.status, 200, submitted.text);
      const tasks = await H.tasksOf(version);
      const task = tasks.find((t) => t.user_id === U.del);
      assert.ok(task && tasks.length === 2, '总体规划提交应同时生成需求方和开发方两条确认任务');
      const opened = await H.openTask(U.del, task.task_id);
      assert.deepStrictEqual(opened.body.object.node_plans.map((item) => [item.template_key, item.roles]), keys.map((key, index) => [key, roles[index]]));
      assert.strictEqual(opened.body.object.materials[0].id, basis);
      await H.confirmAll(version);
      const baselines = await sqlAll("SELECT node_id, package_version_id FROM sysbuild_node_schedule_records WHERE kind = 'baseline' AND package_version_id = ? ORDER BY id", [version]);
      assert.deepStrictEqual(baselines.map((item) => item.node_id), keys.map((key) => nodes[key].id));
      assert.strictEqual((await card(pid, 'overall')).complete, true);
      const newer = await upload(nodes.p_overall, 'requirements-document', { attachment_ids: [await H.stageAtt(pid, U.pm)] });
      assert.deepStrictEqual((await card(pid, 'requirements-document')).after_confirmation_version_ids, [newer.body.version.id]);
    }
  });

  test(T_CLOSING, async () => {
    const { pid, batch, nodes } = await create('inhouse');
    const initiation = await H.produceEffectiveInitiation(pid);
    const effectiveBefore = (await get(`/sysbuild/package-versions/${initiation.pv}`)).body.snapshot_json.material_version_ids;
    const initAtt = await sqlGet("SELECT attachment_id AS id FROM sysbuild_frozen_attachments WHERE object_type = 'package_version' AND object_version_id = ? LIMIT 1", [initiation.pv]);
    assert.strictEqual((await post(`/sysbuild/attachments/${initAtt.id}/mask`, { reason: '处置已生效立项的历史受控文件' })).status, 200);
    const basisMasked = await card(pid, 'initiation-basis');
    assert.deepStrictEqual([basisMasked.complete, basisMasked.qualified_version_ids.length], [true, 0], '立项生效冻结后即使原附件遮蔽仍视作已完成');
    const suppAtt = await H.stageAtt(pid, U.pm, 'c');
    assert.strictEqual((await upload(nodes.p_initiation, 'initiation-basis', { body: '后来补传的说明', attachment_ids: [suppAtt] })).status, 201);
    const basis = await card(pid, 'initiation-basis');
    assert.deepStrictEqual([basis.complete, basis.declaration, basis.qualified_version_ids.length], [true, null, 1], '生效后可补充立项依据附件且不影响原快照');
    assert.deepStrictEqual((await get(`/sysbuild/package-versions/${initiation.pv}`)).body.snapshot_json.material_version_ids, effectiveBefore);
    await H.produceEffectiveOverall(pid);
    await H.readyForGolive(pid, batch);
    await H.productionGolive(batch);
    const closing = await H.mkVersion(await H.mkPackage(pid, 'closing'));
    assert.strictEqual((await post(`/sysbuild/nodes/${nodes.p_closing.id}/start`)).status, 200);
    const blocked = await submit(closing);
    expectErr(blocked, 409, 'SYSBUILD_STATE', '正式上线后集中过必做卡');
    assert.strictEqual(blocked.body.message, '以下必做事项尚未完成，不能发起结项确认：上线（含测试与验收）（第 1 批） · 运维交接材料');
    const failed = await post(`/sysbuild/nodes/${nodes.p_closing.id}/close`);
    assert.strictEqual(failed.body.code, 'SYSBUILD_CLOSE_BLOCKED');
    assert.deepStrictEqual(failed.body.blockers.map((item) => item.code), ['REQUIRED_CARDS_INCOMPLETE']);
    assert.ok(failed.body.blockers[0].message.includes('结项 · 结项确认'));
    const read = (await plan(pid)).nodes.find((item) => item.id === nodes.p_closing.id);
    assert.deepStrictEqual([read.actions.close, read.close_blockers], [false, failed.body.blockers]);
    assert.strictEqual((await mark(nodes.b_golive, 'operations-handover')).status, 201);
    for (const [key, node, type] of [['requirements-document', nodes.p_overall, 'overall'], ['acceptance-record', nodes.b_golive, 'batch_accept']]) {
      const current = (await card(pid, key)).qualified_version_ids[0];
      const attachment = await sqlGet("SELECT attachment_id AS id FROM sysbuild_attachment_bindings WHERE owner_type = 'material_version' AND owner_id = ?", [current]);
      const effective = await sqlGet("SELECT v.id FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ? AND p.type = ? AND v.status = 'effective'", [pid, type]);
      assert.strictEqual((await post(`/sysbuild/attachments/${attachment.id}/mask`, { reason: '处置当时的受控附件' })).status, 200);
      assert.strictEqual((await card(pid, key)).complete, false);
      const noUsable = await submit(closing);
      expectErr(noUsable, 409, 'SYSBUILD_STATE', '冻结版不可用时结项待补');
      assert.ok(noUsable.body.message.includes((await card(pid, key)).name));
      assert.strictEqual((await upload(node, key, { attachment_ids: [await H.stageAtt(pid, U.pm)] })).status, 201, '已完成阶段仍可补传');
      assert.strictEqual((await card(pid, key)).complete, true);
      assert.deepStrictEqual((await get(`/sysbuild/package-versions/${effective.id}`)).body.snapshot_json.material_version_ids, [current], '补传不覆盖当时的确认');
    }
    assert.strictEqual((await submit(closing)).status, 200, '提交排除待发起的结项确认卡');
    await H.confirmAll(closing);
    assert.strictEqual((await post(`/sysbuild/nodes/${nodes.p_closing.id}/close`)).status, 200);
  });

  test(T_CLOSING_FALLBACK, async () => {
    const { closeBlockers } = require(path.join(T.getModuleDir(), 'plan.js'));
    const closing = { id: 31, template_key: 'p_closing', batch_id: null };
    const facts = {
      closing: { closingEffectiveAt: '2026-11-25 08:00:00', closingStale: false, packagePending: [], goliveNewer: [], notLive: [{ id: 12, name: '已登记的批次' }, { id: 13, name: '缺卡片的批次' }] },
      closingCards: [{ node_id: 21, node_name: '正式上线节点', batch_id: 12, batch_name: '已登记的批次', key: 'golive', name: '正式上线记录' }],
    };
    const blocked = closeBlockers(closing, facts);
    assert.deepStrictEqual(blocked.map((item) => [item.code, item.batch_ids]), [['BATCH_NOT_LIVE', [13]], ['REQUIRED_CARDS_INCOMPLETE', [12]]]);
    assert.strictEqual(blocked[0].message, '以下批次还没有正式上线，不能结项：缺卡片的批次');
  });

  test(T_CANCEL, async () => {
    for (const [buildType, key] of [['outsource', 'b_uat'], ['procurement', 'b_training']]) {
      const { pid, nodes } = await create(buildType);
      assert.strictEqual(nodes[key].actions.cancel, false);
      const response = await post(`/sysbuild/nodes/${nodes[key].id}/cancel`, { reason: '尝试取消验收' });
      expectErr(response, 409, 'SYSBUILD_STATE', '固定验收阶段');
      assert.strictEqual(response.body.message, '承载验收确认的预设阶段不能取消');
      assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [nodes[key].id])).status, 'not_started');
      assert.strictEqual((await post(`/sysbuild/nodes/${nodes.b_golive.id}/cancel`, { reason: '取消普通上线阶段' })).status, 200);
      assert.strictEqual((await plan(pid)).nodes.find((node) => node.id === nodes.b_golive.id).status, 'cancelled');
    }
  });

  test(T_GATE_AUTO_CLOSE, async () => {
    // 1. 外包项目：立项、范围、验收（非上线里程碑 b_uat）确认生效后均自动完结，执行阶段 p_contract 不受影响
    const out = await create('outsource');
    const initRes = await H.produceEffectiveInitiation(out.pid);
    const p1 = await plan(out.pid);
    const pInit = p1.nodes.find((n) => n.id === out.nodes.p_initiation.id);
    assert.strictEqual(pInit.status, 'closed', '立项确认生效后 p_initiation 自动完结');
    assert.ok(pInit.actual_end, 'p_initiation 记录实际结束日期');
    assert.strictEqual(p1.nodes.find((n) => n.id === out.nodes.p_contract.id).status, 'not_started', '普通阶段不自动完结');
    const initClosedEvent = await sqlGet(
      "SELECT payload_json FROM sysbuild_events WHERE project_id = ? AND object_type = 'node' AND object_id = ? AND event_type = 'node_closed' ORDER BY id DESC LIMIT 1",
      [out.pid, out.nodes.p_initiation.id]
    );
    assert.strictEqual(JSON.parse(initClosedEvent.payload_json).via, 'package_effective');
    assert.strictEqual(JSON.parse(initClosedEvent.payload_json).package_version_id, initRes.pv);
    const pkgList = await get(`/sysbuild/projects/${out.pid}/packages`);
    assert.strictEqual(pkgList.status, 200, pkgList.text);
    const initEffVer = pkgList.body.packages.find((p) => p.type === 'initiation')?.versions.find((v) => v.status === 'effective');
    assert.ok(Array.isArray(initEffVer?.confirmers) && initEffVer.confirmers.length >= 1, '已确认版本应返回确认人列表');
    assert.ok(initEffVer.confirmers[0].name, '确认人应包含姓名');
    assert.strictEqual(initEffVer.confirmers[0].by_admin_proxy, false);
    assert.ok(Array.isArray(initEffVer.documents) && initEffVer.documents.length === 1, '带书面依据立项应返回冻结附件文档条目');
    assert.strictEqual(initEffVer.documents[0].name, '立项书面依据.png');
    assert.strictEqual(initEffVer.no_written_basis, false, '带书面依据立项 no_written_basis=false');
    assert.strictEqual(initEffVer.no_written_basis_reason, null);
    assert.ok(typeof initEffVer.text_summary === 'string' && initEffVer.text_summary.length > 0, '版本应返回正文摘要');
    assert.ok(Array.isArray(initEffVer.tasks) && initEffVer.tasks.length >= 1 && initEffVer.tasks[0].status === 'confirmed', '已生效版本应返回各方确认任务摘要');

    for (const key of ['b_uat', 'b_trial', 'p_closing']) assert.strictEqual((await setPlan(out.nodes[key])).status, 201);
    const overallVer = await H.mkVersion(await H.mkPackage(out.pid, 'overall'));
    await H.prepareBasisVersion(overallVer);
    assert.strictEqual((await submit(overallVer)).status, 200);
    const viewsBeforeList = (await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_views WHERE object_type = 'package_version' AND object_version_id = ?", [overallVer])).n;
    const pendingPkgList = await api(U.del, 'GET', `/sysbuild/projects/${out.pid}/packages`);
    assert.strictEqual(pendingPkgList.status, 200, pendingPkgList.text);
    const viewsAfterList = (await sqlGet("SELECT COUNT(*) AS n FROM sysbuild_views WHERE object_type = 'package_version' AND object_version_id = ?", [overallVer])).n;
    assert.strictEqual(viewsAfterList, viewsBeforeList, 'GET /packages 返回任务摘要不得写入浏览记录');
    const overallPending = pendingPkgList.body.packages.find((p) => p.type === 'overall')?.versions.find((v) => v.id === overallVer);
    assert.strictEqual(overallPending?.status, 'pending');
    assert.ok(Array.isArray(overallPending.documents) && overallPending.documents.length >= 1, '待确认版本应返回关联文档');
    assert.strictEqual(overallPending.documents[0].kind, 'attachment');
    assert.ok(Number.isInteger(overallPending.documents[0].attachment_id), '未遮蔽附件应带 attachment_id 供卡片预览');
    assert.ok(typeof overallPending.documents[0].name === 'string' && overallPending.documents[0].name.length > 0, '未遮蔽附件应返回文件名');
    assert.strictEqual(overallPending.documents[0].masked, false);
    assert.strictEqual(overallPending.no_written_basis, false);
    assert.ok(Array.isArray(overallPending.pending_confirmers) && overallPending.pending_confirmers.length >= 1, '待确认版本应返回待确认人');
    assert.ok(Array.isArray(overallPending.tasks) && overallPending.tasks.length >= 1, '待确认版本应返回任务摘要');
    assert.strictEqual(overallPending.tasks[0].can_decide, true, '必需确认人本人视角 can_decide 应为 true');
    assert.strictEqual(overallPending.tasks[0].decide_mode, 'self');
    await H.confirmAll(overallVer);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [out.nodes.p_overall.id])).status, 'closed', '范围确认生效后 p_overall 自动完结');

    const accVer = await H.mkVersion(await H.mkPackage(out.pid, 'batch_accept', out.batch));
    await H.prepareBasisVersion(accVer);
    assert.strictEqual((await submit(accVer)).status, 200);
    await H.confirmAll(accVer);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [out.nodes.b_uat.id])).status, 'closed', '外包验收确认生效后 b_uat 自动完结');

    // 2. 自研项目：验收承载节点 b_golive 是上线里程碑，确认生效后不自动完结
    const inh = await create('inhouse');
    await H.produceEffectiveOverall(inh.pid);
    const inhAcc = await H.mkVersion(await H.mkPackage(inh.pid, 'batch_accept', inh.batch));
    await H.prepareBasisVersion(inhAcc);
    assert.strictEqual((await submit(inhAcc)).status, 200);
    await H.confirmAll(inhAcc);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [inh.nodes.b_golive.id])).status, 'not_started', '自研上线里程碑 b_golive 不因验收确认自动完结');

    // 3. 安全守卫：门禁阶段存在未完成的自建必做卡片时，确认照常生效但不自动完结该阶段
    const guarded = await create('outsource');
    assert.strictEqual((await post(`/sysbuild/nodes/${guarded.nodes.p_initiation.id}/material-cards`, { name: '立项补充必做项' })).status, 201);
    await H.produceEffectiveInitiation(guarded.pid);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [guarded.nodes.p_initiation.id])).status, 'not_started', '有未完成自建必做卡时不自动完结阶段');

    // 4. 采购与合同（p_contract）：合同或订单标为不适用时自动完结，恢复为适用时自动退回进行中；有未完成自建必做卡时不自动完结；上传合同不自动完结
    const cProj = await create('outsource');
    const naRes = await mark(cProj.nodes.p_contract, 'contract-order');
    assert.strictEqual(naRes.status, 201, naRes.text);
    assert.strictEqual(naRes.body.auto_closed_node, true);
    const cNodeAfterNa = (await plan(cProj.pid)).nodes.find((n) => n.id === cProj.nodes.p_contract.id);
    assert.strictEqual(cNodeAfterNa.status, 'closed', '合同或订单标为不适用后 p_contract 自动完结');
    assert.ok(cNodeAfterNa.actual_end, 'p_contract 记录实际结束日期');
    const restoreRes = await post(end(cProj.nodes.p_contract, 'contract-order') + '/restore-applicable', { reason: '后续改为需签合同' });
    assert.strictEqual(restoreRes.status, 201, restoreRes.text);
    assert.strictEqual(restoreRes.body.auto_reopened_node, true);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [cProj.nodes.p_contract.id])).status, 'in_progress', '恢复为适用后 p_contract 自动退回进行中');
    // 上传带附件的合同不自动完结（选项 A）
    assert.strictEqual((await upload(cProj.nodes.p_contract, 'contract-order', { attachment_ids: [await H.stageAtt(cProj.pid, U.pm)] })).status, 201);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [cProj.nodes.p_contract.id])).status, 'in_progress', '上传合同不自动完结 p_contract');
    // 有未完成自建必做卡时标为不适用不自动完结
    const cGuarded = await create('outsource');
    assert.strictEqual((await post(`/sysbuild/nodes/${cGuarded.nodes.p_contract.id}/material-cards`, { name: '额外采购审批单' })).status, 201);
    const naGuarded = await mark(cGuarded.nodes.p_contract, 'contract-order');
    assert.strictEqual(naGuarded.status, 201, naGuarded.text);
    assert.strictEqual(naGuarded.body.auto_closed_node, false);
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [cGuarded.nodes.p_contract.id])).status, 'not_started', '存在未完自建必做卡时不自动完结 p_contract');

    // 5. 已完成阶段新增自建必做卡 / 恢复必做卡为适用，自动退回进行中
    const reopenOnAdd = await post(`/sysbuild/nodes/${out.nodes.p_overall.id}/material-cards`, { name: '范围补充必做清单' });
    assert.strictEqual(reopenOnAdd.status, 201, reopenOnAdd.text);
    assert.strictEqual(reopenOnAdd.body.auto_reopened_node, true, '已完成阶段新增自建必做卡应自动退回进行中');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [out.nodes.p_overall.id])).status, 'in_progress');
    const customKey = reopenOnAdd.body.material.material_key;
    assert.strictEqual((await mark(out.nodes.p_overall, customKey)).status, 201);
    assert.strictEqual((await post(`/sysbuild/nodes/${out.nodes.p_overall.id}/close`)).status, 200);
    const reopenOnRestore = await post(end(out.nodes.p_overall, customKey) + '/restore-applicable', { reason: '需补充签字版清单' });
    assert.strictEqual(reopenOnRestore.status, 201, reopenOnRestore.text);
    assert.strictEqual(reopenOnRestore.body.auto_reopened_node, true, '已完成阶段自建必做卡恢复适用应自动退回进行中');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [out.nodes.p_overall.id])).status, 'in_progress');

    // 6. 上线一并完成候选过滤存在未完成必做卡的阶段，强行提交返回 409
    assert.strictEqual((await post(`/sysbuild/nodes/${out.nodes.b_dev.id}/material-cards`, { name: '开发代码审查单' })).status, 201);
    const handover = await get(`/sysbuild/batches/${out.batch}/handover`);
    assert.strictEqual(handover.status, 200, handover.text);
    assert.ok(!handover.body.completion_candidates.some((n) => n.id === out.nodes.b_dev.id), '含未完成必做卡的阶段不得出现在一并完成候选中');
    const blockedBulk = await post(`/sysbuild/batches/${out.batch}/golive`, { complete_node_ids: [out.nodes.b_dev.id] });
    expectErr(blockedBulk, 409, 'SYSBUILD_STATE');
    assert.strictEqual(blockedBulk.body.field, 'complete_node_ids');

    // 7. 历史异常阶段（状态为 closed 但有未完成必做卡）：GET /plan 暴露 incomplete_required_cards
    await sqlRun("UPDATE sysbuild_nodes SET status = 'closed', opened_at = COALESCE(opened_at, datetime('now','localtime')), closed_at = datetime('now','localtime') WHERE id = ?", [cGuarded.nodes.p_contract.id]);
    const anomalyNode = (await plan(cGuarded.pid)).nodes.find((n) => n.id === cGuarded.nodes.p_contract.id);
    assert.deepStrictEqual(anomalyNode.incomplete_required_cards.map((c) => c.name), ['额外采购审批单']);

    // 8. 附件遮蔽与草稿无书面依据在 GET /packages 的文档摘要口径：遮蔽后不得泄露原文件名，草稿无书面依据标为 no_written_basis=true
    const maskedAtt = await sqlGet(
      `SELECT fa.attachment_id AS id, a.original_name AS original_name
         FROM sysbuild_frozen_attachments fa JOIN sysbuild_attachments a ON a.id = fa.attachment_id
        WHERE fa.object_type = 'package_version' AND fa.object_version_id = ?
        ORDER BY fa.attachment_id LIMIT 1`,
      [overallVer]
    );
    assert.ok(maskedAtt?.id, '需求与计划确认版本应有冻结附件');
    const maskRes = await post(`/sysbuild/attachments/${maskedAtt.id}/mask`, { reason: '验证列表不泄露已遮蔽附件名' });
    assert.strictEqual(maskRes.status, 200, maskRes.text);
    const maskedPkgList = await get(`/sysbuild/projects/${out.pid}/packages`);
    assert.strictEqual(maskedPkgList.status, 200, maskedPkgList.text);
    const maskedVer = maskedPkgList.body.packages.find((p) => p.type === 'overall')?.versions.find((v) => v.id === overallVer);
    assert.strictEqual(maskedVer?.documents?.[0]?.masked, true);
    assert.strictEqual(maskedVer?.documents?.[0]?.name, null, '已遮蔽附件不得在包列表返回原文件名');
    assert.ok(!JSON.stringify(maskedVer).includes(maskedAtt.original_name), '已遮蔽版本对象任何位置不得泄露原文件名');

    const noBasisProj = await create('outsource');
    expectCode(await mark(noBasisProj.nodes.p_initiation, 'initiation-basis'), 409, 'key');
    const nbVer = await H.mkVersion(await H.mkPackage(noBasisProj.pid, 'initiation'));
    assert.strictEqual((await api(U.pm, 'PATCH', `/sysbuild/package-versions/${nbVer}`, { snapshot_json: { text: '未传书面依据立项正文' } })).status, 200);
    expectErr(await submit(nbVer), 409, 'SYSBUILD_STATE', '无书面依据不允许提交立项');
    const nbAtt = await H.stageAtt(noBasisProj.pid, U.pm, 'a');
    await sqlRun("UPDATE sysbuild_attachments SET original_name = '立项批复扫描件.png' WHERE id = ?", [nbAtt]);
    const nbMat = await upload(noBasisProj.nodes.p_initiation, 'initiation-basis', { body: '正式书面立项批复', attachment_ids: [nbAtt] });
    assert.strictEqual(nbMat.status, 201, nbMat.text);
    assert.strictEqual((await api(U.pm, 'PATCH', `/sysbuild/package-versions/${nbVer}`, { snapshot_json: { text: '书面立项正文', material_version_ids: [nbMat.body.version.id] } })).status, 200);
    const nbDraftList = await get(`/sysbuild/projects/${noBasisProj.pid}/packages`);
    const nbDraft = nbDraftList.body.packages.find((p) => p.type === 'initiation')?.versions.find((v) => v.id === nbVer);
    assert.strictEqual(nbDraft?.documents?.length, 1);
    assert.strictEqual(nbDraft?.documents?.[0]?.name, '立项批复扫描件.png');
    assert.strictEqual(nbDraft?.no_written_basis, false);
    assert.strictEqual((await submit(nbVer)).status, 200);
    await H.confirmAll(nbVer);
    const nbEffList = await get(`/sysbuild/projects/${noBasisProj.pid}/packages`);
    const nbEff = nbEffList.body.packages.find((p) => p.type === 'initiation')?.versions.find((v) => v.id === nbVer);
    assert.strictEqual(nbEff?.documents?.length, 1);
    assert.strictEqual(nbEff?.no_written_basis, false);
  });

  async function startGateStageWithTask(pid, node) {
    const start = await post(`/sysbuild/nodes/${node.id}/start`);
    assert.strictEqual(start.status, 200, start.text);
    const created = await post(`/sysbuild/projects/${pid}/tasks`, {
      title:'核对阶段交付内容',
    });
    assert.strictEqual(created.status, 201, created.text);
    assert.strictEqual(created.body.task.node_id, node.id, '项目入口将事项挂在刚开始的阶段');
    return created.body.task;
  }

  async function checkGateNode(nodeId, expectedStatus, expectedVia) {
    const node = await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [nodeId]);
    const ends = await sqlAll("SELECT id FROM sysbuild_node_schedule_records WHERE node_id = ? AND kind = 'actual_end'", [nodeId]);
    const closes = await sqlAll("SELECT payload_json FROM sysbuild_events WHERE object_type = 'node' AND object_id = ? AND event_type = 'node_closed'", [nodeId]);
    assert.strictEqual(node.status, expectedStatus);
    const expectedWrites = expectedStatus === 'closed' ? 1 : 0;
    assert.strictEqual(ends.length, expectedWrites, '实际完成日期应与阶段是否收口一致');
    assert.strictEqual(closes.length, expectedWrites, '只在真正收口时写一次收口事件');
    if (expectedWrites) assert.strictEqual(JSON.parse(closes[0].payload_json).via, expectedVia);
  }

  test(T_INITIATION_TASK_GATE, async () => {
    const { pid, nodes } = await create('outsource');
    const node = nodes.p_initiation;
    const task = await startGateStageWithTask(pid, node);
    const taskUrl = `/sysbuild/tasks/${task.id}`;
    const judge = rev => post(taskUrl+'/judge',{expected_rev:rev,disposition:'now',route:'pm',kind:'bug',scope_impact:'in_scope'});
    const initial = await judge(task.rev);
    assert.equal(initial.status,200,initial.text);
    const returned = await post(taskUrl+'/return',{reason:'review_plan',text:'等待补充',expected_rev:initial.body.task.rev});
    assert.equal(returned.status,200,returned.text);
    assert.equal(returned.body.task.handle_status,'pm_pending');

    // 办理人交回 PM，立项确认照常生效，但该阶段还有待接手的工作。
    await H.produceEffectiveInitiation(pid);
    await checkGateNode(node.id, 'in_progress');
    const next = await judge(returned.body.task.rev);
    assert.equal(next.status,200,next.text);
    const done = await post(taskUrl+'/complete',{expected_rev:next.body.task.rev});
    assert.strictEqual(done.status, 200, done.text);
    assert.strictEqual(done.body.task.handle_status, 'done');
    await checkGateNode(node.id, 'in_progress');
    await H.produceEffectiveInitiation(pid);
    await checkGateNode(node.id, 'closed', 'package_effective');
  });

  test(T_CONTRACT_TASK_GATE, async () => {
    const { pid, nodes } = await create('outsource');
    const node = nodes.p_contract;
    const task = await startGateStageWithTask(pid, node);
    const taskUrl = `/sysbuild/tasks/${task.id}`;
    const classified = await post(taskUrl+'/judge',{expected_rev:task.rev,disposition:'now',route:'pm',kind:'config',scope_impact:'in_scope'});
    assert.strictEqual(classified.status, 200, classified.text);
    const submitted = await post(taskUrl + '/submit-review', {
      text: '合同核对事项已提交复核', expected_rev: classified.body.task.rev,
    });
    assert.strictEqual(submitted.status, 200, submitted.text);
    assert.strictEqual(submitted.body.task.handle_status, 'in_review');

    const firstMark = await mark(node, 'contract-order');
    assert.strictEqual(firstMark.status, 201, firstMark.text);
    assert.strictEqual(firstMark.body.auto_closed_node, false);
    await checkGateNode(node.id, 'in_progress');
    const restored = await post(end(node, 'contract-order') + '/restore-applicable', { reason: '重新核对合同是否需要' });
    assert.strictEqual(restored.status, 201, restored.text);
    // F12：PM 自建自提的任务无人可验收，由 PM 直接标为完成
    const reviewed = await post(taskUrl+'/complete',{text:'合同核对已完成',expected_rev:submitted.body.task.rev});
    assert.strictEqual(reviewed.status, 200, reviewed.text);
    assert.strictEqual(reviewed.body.task.handle_status, 'done');
    await checkGateNode(node.id, 'in_progress');
    const secondMark = await mark(node, 'contract-order');
    assert.strictEqual(secondMark.status, 201, secondMark.text);
    assert.strictEqual(secondMark.body.auto_closed_node, true);
    await checkGateNode(node.id, 'closed', 'material_not_applicable');
  });

  test(T_RAW_REQ_DUAL_CONFIRM, async () => {
    const pid = await H.newProject('outsource');
    const demand = await H.seedParty(pid, '业务需求部', U.own, U.del);
    assert.strictEqual((await post(`/sysbuild/projects/${pid}/members`, { party_id: demand.party, user_id: U.m1 })).status, 201);
    const view = await plan(pid);
    const nodes = Object.fromEntries(view.nodes.map((n) => [n.template_key, n]));
    await H.produceEffectiveInitiation(pid);
    for (const key of ['b_uat', 'b_trial', 'p_closing']) assert.strictEqual((await setPlan(nodes[key])).status, 201);

    // 1. 原始需求说明：仅 p_overall 允许；需求方成员（含负责人 / 普通成员）和 PM 可传，开发方 / 只读 / 非成员拒绝；不改变 11 张必做卡计数
    assert.strictEqual((await cards(pid)).filter((item) => item.required).length, 11, '原始需求不增加必做卡片计数');
    expectCode(await api(U.del, 'POST', end(nodes.p_initiation, 'raw-requirements') + '/versions', { body: '错阶段上传原始需求' }), 409, 'key');
    expectErr(await api(U.out, 'POST', end(nodes.p_overall, 'raw-requirements') + '/versions', { body: '非成员上传' }), 404, 'SYSBUILD_NOT_FOUND');
    expectErr(await api(U.ro, 'POST', end(nodes.p_overall, 'raw-requirements') + '/versions', { body: '只读上传' }), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await post(end(nodes.p_overall, 'raw-requirements') + '/ack', {}), 409, 'SYSBUILD_STATE', '尚无原始需求不能确认收悉');
    expectErr(await post(end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '说明至少十个字才能退回补充' }), 409, 'SYSBUILD_STATE', '尚无原始需求不能退回');

    // 先不配开发方，验证提交总体规划包 409 提示缺开发方
    const overallVer = await H.mkVersion(await H.mkPackage(pid, 'overall'));
    await H.prepareBasisVersion(overallVer);
    const noDevSub = await submit(overallVer);
    expectErr(noDevSub, 409, 'SYSBUILD_STATE', '未配置开发方不可提交需求与计划确认');
    assert.ok(noDevSub.body.message.includes('开发方（请先在成员页配置开发方及负责人）'), noDevSub.body.message);

    // 配开发方但暂不配开发负责人 → 409 提示开发方缺生效负责人
    // FB-1b：接口已不能建「只有领导、没有授权」的开发方（旧载荷只填领导按单一负责人处理），这个存量形态用夹具直接落库造（与旧库遗留同形）。
    const devSeeded = await H.seedDevParty(pid, '研发中心', U.fixtureDevLeader, null);
    const devPartyId = devSeeded.party;
    const noDevDelSub = await submit(overallVer);
    expectErr(noDevDelSub, 409, 'SYSBUILD_STATE', '开发方缺生效负责人不可提交');
    assert.ok(noDevDelSub.body.message.includes('研发中心（缺生效负责人）'), noDevDelSub.body.message);

    // 补全开发方负责人并验证开发方成员不能上传原始需求
    const projDetail = (await get(`/sysbuild/projects/${pid}`)).body;
    const devPartyView = projDetail.parties.find((p) => p.id === devPartyId);
    const devUp = await api(U.pm, 'PUT', `/sysbuild/parties/${devPartyId}/people`, {
      responsible_user_id: U.fixtureDevRepresentative, // B26：开发方单一负责人（旧字段两个不同账号 → 400）
      expected_appointment_id: devPartyView.owner.appointment_id,
      expected_delegation_id: null,
      reason: '配置开发方负责人以参与需求双确认',
    });
    assert.strictEqual(devUp.status, 200, devUp.text);
    expectErr(await api(U.fixtureDevRepresentative, 'POST', end(nodes.p_overall, 'raw-requirements') + '/versions', { body: '开发方无权上传原始需求' }), 403, 'SYSBUILD_FORBIDDEN');

    // 2. 需求方普通成员上传原始需求 v1（带附件 + 正文）
    const rawAtt1 = await H.stageAtt(pid, U.m1, 'a');
    const rawV1 = await api(U.m1, 'POST', end(nodes.p_overall, 'raw-requirements') + '/versions', { body: '原始业务痛点与核心场景说明', attachment_ids: [rawAtt1] });
    assert.strictEqual(rawV1.status, 201, rawV1.text);
    const reqCardDemand = (await api(U.m1, 'GET', `/sysbuild/projects/${pid}/materials`)).body.cards.find((c) => c.key === 'requirements-document');
    assert.strictEqual(reqCardDemand.raw_requirements.latest_version.id, rawV1.body.version.id);
    assert.strictEqual(reqCardDemand.raw_requirements.review, null);
    assert.deepStrictEqual(reqCardDemand.raw_requirements.actions, { upload: true, ack: false, return_raw: false });
    const reqCardPm = await card(pid, 'requirements-document');
    assert.deepStrictEqual(reqCardPm.raw_requirements.actions, { upload: true, ack: true, return_raw: true });

    // 3. PM 退回补充（原因 < 10 字 400；需求方调退回/收悉 403；合法原因 201）
    expectErr(await api(U.del, 'POST', end(nodes.p_overall, 'raw-requirements') + '/ack', {}), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await api(U.del, 'POST', end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '说明至少十个字才能退回补充' }), 403, 'SYSBUILD_FORBIDDEN');
    expectCode(await post(end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '太短了' }), 400, 'reason');
    // FB-1 B25：收悉 / 退回必带审核人看到的版本编号，缺 400、不是当前最新版 409（期间有人上传新版时不记到新版上）
    expectCode(await post(end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '请补充审批角色清单与历史数据迁移口径' }), 400, 'version_id');
    expectErr(await post(end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '请补充审批角色清单与历史数据迁移口径', version_id: rawV1.body.version.id + 100000 }), 409, 'SYSBUILD_STATE', '退回的不是当前最新版');
    const retRes = await post(end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '请补充审批角色清单与历史数据迁移口径', version_id: rawV1.body.version.id });
    assert.strictEqual(retRes.status, 201, retRes.text);
    assert.strictEqual(retRes.body.version_id, rawV1.body.version.id);
    const afterRet = (await card(pid, 'requirements-document')).raw_requirements;
    assert.strictEqual(afterRet.review.status, 'returned');
    assert.strictEqual(afterRet.review.reason, '请补充审批角色清单与历史数据迁移口径');

    // 4. 需求方负责人重传 v2 → 退回状态清空；PM 代传 v3 并确认收悉
    const rawV2 = await api(U.del, 'POST', end(nodes.p_overall, 'raw-requirements') + '/versions', { body: '已补充审批角色与历史迁移口径' });
    assert.strictEqual(rawV2.status, 201, rawV2.text);
    assert.strictEqual((await card(pid, 'requirements-document')).raw_requirements.review, null, '重传原始需求后应清空上一版退回态');
    const rawV3 = await post(end(nodes.p_overall, 'raw-requirements') + '/versions', { body: 'PM 代补录的会议纪要版原始需求' });
    assert.strictEqual(rawV3.status, 201, rawV3.text);
    expectCode(await post(end(nodes.p_overall, 'raw-requirements') + '/ack', { note: '已收悉并开始梳理完整需求文档' }), 400, 'version_id');
    expectErr(await post(end(nodes.p_overall, 'raw-requirements') + '/ack', { note: '已收悉并开始梳理完整需求文档', version_id: rawV2.body.version.id }), 409, 'SYSBUILD_STATE', '审核人看到的是 v2，期间 PM 又传了 v3：不能记到 v3 上');
    const ackRes = await post(end(nodes.p_overall, 'raw-requirements') + '/ack', { note: '已收悉并开始梳理完整需求文档', version_id: rawV3.body.version.id });
    assert.strictEqual(ackRes.status, 201, ackRes.text);
    assert.strictEqual(ackRes.body.version_id, rawV3.body.version.id);
    const afterAck = (await card(pid, 'requirements-document')).raw_requirements;
    assert.strictEqual(afterAck.review.status, 'acked');
    assert.deepStrictEqual(afterAck.reviews.map((r) => r.status), ['returned', 'acked'], '原始需求审核历史应完整保留退回与收悉记录');
    assert.deepStrictEqual(afterAck.actions, { upload: true, ack: false, return_raw: false }, '已收悉后不再重复显示收悉/退回动作');

    const auditLabels = (await get(`/sysbuild/projects/${pid}/events?limit=100`)).body.items.map((item) => item.label);
    assert.ok(auditLabels.includes('退回原始需求请补充'));
    assert.ok(auditLabels.includes('确认收悉原始需求说明'));

    // 5. 需求方 + 开发方共同确认：提交后生成 2 条任务（demand / dev），仅通知需求方领导知悉（不通知开发方领导），原始需求锁定
    const subRes = await submit(overallVer);
    assert.strictEqual(subRes.status, 200, subRes.text);
    const pkgAfterSub = (await api(U.fixtureDevRepresentative, 'GET', `/sysbuild/projects/${pid}/packages`)).body
      .packages.find((p) => p.type === 'overall').versions.find((v) => v.id === overallVer);
    assert.strictEqual(pkgAfterSub.tasks.length, 2);
    assert.ok(pkgAfterSub.submitted_at && pkgAfterSub.submitted_by, '已提交版本应返回提交时间与发起人供抽屉时间线展示');
    assert.ok(pkgAfterSub.tasks.every((t) => typeof t.created_at === 'string' && t.created_at.length > 0), '任务摘要应返回创建时间');
    assert.deepStrictEqual(pkgAfterSub.tasks.map((t) => t.party_side), ['demand', 'dev']);
    const devTaskSummary = pkgAfterSub.tasks.find((t) => t.party_side === 'dev');
    assert.strictEqual(devTaskSummary.can_decide, true, '开发方负责人视角其任务 can_decide 为 true');
    assert.strictEqual(pkgAfterSub.tasks.find((t) => t.party_side === 'demand').can_decide, false);

    const demandRevision = await sqlGet(`SELECT r.id FROM sysbuild_confirm_task_revisions r
      JOIN sysbuild_confirm_tasks t ON t.id=r.task_id JOIN sysbuild_parties p ON p.id=t.party_id
      WHERE t.project_id=? AND t.object_version_id=? AND p.side='demand' ORDER BY r.rev_no DESC LIMIT 1`,[pid,overallVer]);
    assert.equal((await sqlGet("SELECT count(*) AS n FROM sysbuild_send_intents WHERE project_id=? AND purpose='leader_confirmation_notice'",[pid])).n,0);
    const manualLeader = await post('/sysbuild/confirm-revisions/'+demandRevision.id+'/notify-leader',{});
    assert.equal(manualLeader.status,200,manualLeader.text);
    const leaderNoticeRecipients = (await sqlAll(
      "SELECT recipient_user_id FROM sysbuild_send_intents WHERE project_id = ? AND purpose = 'leader_confirmation_notice' ORDER BY id",
      [pid]
    )).map((r) => r.recipient_user_id);
    assert.deepStrictEqual(leaderNoticeRecipients, [U.own], '仅需求方领导收知悉通知，开发方领导不收知悉通知');

    // 提交待确认期间锁定原始需求上传/收悉/退回
    assert.deepStrictEqual((await card(pid, 'requirements-document')).raw_requirements.actions, { upload: false, ack: false, return_raw: false });
    expectErr(await api(U.del, 'POST', end(nodes.p_overall, 'raw-requirements') + '/versions', { body: '待确认期不可补传' }), 409, 'SYSBUILD_STATE');
    expectErr(await post(end(nodes.p_overall, 'raw-requirements') + '/ack', {}), 409, 'SYSBUILD_STATE');
    expectErr(await post(end(nodes.p_overall, 'raw-requirements') + '/return', { reason: '待确认期不可退回十个字以上说明' }), 409, 'SYSBUILD_STATE');

    // 仅需求方确认不生效；开发方也确认后生效并自动完结 p_overall
    const tasks = await H.tasksOf(overallVer);
    const demandTask = tasks.find((t) => t.user_id === U.del);
    const devTask = tasks.find((t) => t.user_id === U.fixtureDevRepresentative);
    const d1 = await H.openAndDecide(U.del, demandTask.task_id, 'confirm');
    assert.strictEqual(d1.status, 200, d1.text);
    assert.strictEqual(d1.body.effective, false, '仅需求方确认时总体规划不得生效');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [nodes.p_overall.id])).status, 'not_started');

    const d2 = await H.openAndDecide(U.fixtureDevRepresentative, devTask.task_id, 'confirm');
    assert.strictEqual(d2.status, 200, d2.text);
    assert.strictEqual(d2.body.effective, true, '需求方与开发方均确认后总体规划生效');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [nodes.p_overall.id])).status, 'closed', '双确认生效后 p_overall 自动完结');
    assert.deepStrictEqual((await card(pid, 'requirements-document')).raw_requirements.actions, { upload: false, ack: false, return_raw: false });
  });

  test(T_R5_INITIATION_DEV, async () => {
    const kit = typeof T.getKit === 'function' ? T.getKit() : null;
    if (kit) kit.ding.reset();
    // 给参与人员配好钉钉账号，验证推送与已读查询。两种夹具都写：进程内夹具建账号时已带 ding-u<id>，
    //   实例夹具用本地库快照里的真实账号，钉钉号有无取决于那份库（2026-12-02 本线库 14 人仅 1 人有），不写则下方 sent 断言随环境判红。
    for (const uid of [U.own, U.del, U.x1, U.m1, U.m2, U.x2]) {
      await sqlRun('UPDATE users SET dingtalk_user_id = ? WHERE id = ?', [`ding-u${uid}`, uid]);
    }
    // 1. 新建项目时使用开发方新角色模型：开发方负责人 + 多名开发人员
    const created = await post('/sysbuild/projects', {
      system_name: '立项线性流程与多开发人员验证项目',
      goal: '验证开发方负责人+多开发人员、强制书面立项依据、线性通知与已读查询',
      build_type: 'inhouse',
      demand_parties: [{ name: '财务业务部', leader_user_id: U.own, representative_user_id: U.del }],
      dev_party: { name: '数据研发组', responsible_user_id: U.x1, developer_user_ids: [U.m1, U.m2] },
    });
    assert.strictEqual(created.status, 201, created.text);
    const pid = created.body.project.id;
    const detail = (await get(`/sysbuild/projects/${pid}`)).body;
    const devParty = detail.parties.find((p) => p.side === 'dev');
    assert.ok(devParty, '应建好开发方');
    assert.strictEqual(devParty.owner.user_id, U.x1, '开发方负责人同时作为开发方主责人');
    assert.strictEqual(devParty.delegate.user_id, U.x1, '开发方负责人同时持有开发方签认代表身份（零 DDL 兼容双确认与汇报）');
    assert.deepStrictEqual(
      detail.members.filter((m) => m.party_id === devParty.id && !m.removed_at && m.user_id !== U.x1).map((m) => m.user_id).sort((a, b) => a - b),
      [U.m1, U.m2].sort((a, b) => a - b),
      '多名开发人员应全部加入开发方成员'
    );
    // 切换开发方负责人（把已有开发人员 U.m1 提拔为负责人）并保留其他成员
    const switched = await api(U.pm, 'PUT', `/sysbuild/parties/${devParty.id}/people`, {
      responsible_user_id: U.m1,
      reason: '项目启动前调整开发方负责人',
      expected_appointment_id: devParty.owner.appointment_id,
      expected_delegation_id: devParty.delegate.delegation_id,
    });
    assert.strictEqual(switched.status, 200, switched.text);
    const devAfterSwitch = (await get(`/sysbuild/projects/${pid}`)).body.parties.find((p) => p.side === 'dev');
    assert.strictEqual(devAfterSwitch.owner.user_id, U.m1);
    assert.strictEqual(devAfterSwitch.delegate.user_id, U.m1);
    // 再切换回 U.x1（保留 U.m1/U.m2 为开发方成员）
    assert.strictEqual((await api(U.pm, 'PUT', `/sysbuild/parties/${devParty.id}/people`, {
      responsible_user_id: U.x1,
      reason: '恢复原开发方负责人',
      expected_appointment_id: devAfterSwitch.owner.appointment_id,
      expected_delegation_id: devAfterSwitch.delegate.delegation_id,
    })).status, 200);

    // 2. 未上传书面立项依据前：GET /initiation/notifications 返回 has_basis=false，POST /initiation/notify 返回 409
    const initNode = (await plan(pid)).nodes.find((n) => n.template_key === 'p_initiation');
    const beforeBasis = await get(`/sysbuild/projects/${pid}/initiation/notifications`);
    assert.strictEqual(beforeBasis.status, 200, beforeBasis.text);
    assert.strictEqual(beforeBasis.body.has_basis, false);
    assert.strictEqual(beforeBasis.body.actions.send_notify, false);
    assert.strictEqual(beforeBasis.body.actions.query_read, false);
    assert.strictEqual(beforeBasis.body.actions.has_any_sent, false);
    // B32：通知 GET 主动给出「发起会被什么挡住」——没有合格立项依据时 block_code = INITIATION_BASIS_MISSING，can_submit 为假；无权限的人不给原因。
    assert.deepStrictEqual([beforeBasis.body.submit_block.code, beforeBasis.body.submit_block.block_code, beforeBasis.body.can_submit], ['SYSBUILD_STATE', 'INITIATION_BASIS_MISSING', false]);
    const delBeforeBasis = await api(U.del, 'GET', `/sysbuild/projects/${pid}/initiation/notifications`);
    assert.deepStrictEqual([delBeforeBasis.body.submit_block, delBeforeBasis.body.can_submit], [null, false], '非 PM 不给原因也不可发起');
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/notify`, {}), 409, 'SYSBUILD_STATE', '无书面立项依据不可发送通知');
    expectCode(await mark(initNode, 'initiation-basis'), 409, 'key');
    expectCode(await upload(initNode, 'initiation-basis', { body: '仅文字无附件' }), 400, 'attachment_ids');

    // 3. 新建立项依据（必须带附件）→ 读接口返回 has_basis=true 与线性通知人员清单
    const att = await H.stageAtt(pid, U.pm, 'd');
    await sqlRun("UPDATE sysbuild_attachments SET original_name = 'OA立项签报.pdf' WHERE id = ?", [att]);
    const matRes = await upload(initNode, 'initiation-basis', { body: '财务数字化立项签报已审批通过', attachment_ids: [att] });
    assert.strictEqual(matRes.status, 201, matRes.text);
    const readyView = await get(`/sysbuild/projects/${pid}/initiation/notifications`);
    assert.strictEqual(readyView.status, 200, readyView.text);
    assert.strictEqual(readyView.body.has_basis, true);
    assert.strictEqual(readyView.body.actions.send_notify, true);
    assert.strictEqual(readyView.body.actions.query_read, true);
    assert.strictEqual(readyView.body.actions.has_any_sent, false);
    assert.deepStrictEqual([readyView.body.submit_block, readyView.body.can_submit], [null, true], 'B32：依据合格后不再被挡，can_submit 为真');
    assert.deepStrictEqual(
      readyView.body.recipients.map((r) => [r.user_id, r.role_key, r.needs_confirm]),
      [
        [U.own, 'demand_leader', true],
        [U.del, 'demand_delegate', false],
        [U.x1, 'dev_responsible', false],
        [U.m1, 'dev_member', false],
        [U.m2, 'dev_member', false],
      ],
      '立项通知人员顺序应为：需求方领导（须确认）→ 需求方负责人 → 开发方负责人 → 开发人员（仅知会）'
    );

    // 非 PM / 非平台管理员不能调用发送通知和查询已读
    expectErr(await api(U.del, 'POST', `/sysbuild/projects/${pid}/initiation/notify`, {}), 403, 'SYSBUILD_FORBIDDEN');
    expectErr(await api(U.del, 'POST', `/sysbuild/projects/${pid}/initiation/read-status`, {}), 403, 'SYSBUILD_FORBIDDEN');

    // 4. 逐人独立发送立项通知（先给非领导人员发知会也不自动外发给领导，再给领导单独发确认通知，其余人员仍可逐人或批量发送）
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: 0 }), 400, 'SYSBUILD_INVALID_INPUT', '非法 user_id 拒绝');
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.pm }), 409, 'SYSBUILD_STATE', '不在名单内的人员拒绝');
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/read-status`, { user_id: 'bad' }), 400, 'SYSBUILD_INVALID_INPUT', '查已读非法 user_id 拒绝');
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/read-status`, { user_id: U.pm }), 409, 'SYSBUILD_STATE', '查已读不在名单内拒绝');

    const basisVersionId = readyView.body.latest_basis_version_id;
    assert.ok(Number.isInteger(basisVersionId) && basisVersionId > 0, '读接口给出页面核对的依据版本编号');
    // B11：自动建包提交路径必须带 basis_version_id，且等于此刻最新合格依据版本；缺 400、过期 / 不符 409，被拒不建包不写意图。
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.del }), 400, 'SYSBUILD_INVALID_INPUT', '自动建包路径缺 basis_version_id');
    expectErr(await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.del, basis_version_id: basisVersionId + 1000 }), 409, 'SYSBUILD_STATE', '依据版本不是当前合格版本');
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 0, 'B11：被拒不写发送意图');
    // B12：带请求体但不是 JSON（multipart）→ 415，不进入发送流程。
    const multipart = new FormData();
    multipart.append('user_id', String(U.del));
    const notJson = await T.upload(U.pm, `/sysbuild/projects/${pid}/initiation/notify`, multipart);
    assert.strictEqual(notJson.status, 415, notJson.text);
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 0, 'B12：415 不写发送意图');
    // FB-2z-s4a（347 H2，用户 12-07 裁定）：页面所见的两组凭据必带——expected_package_version_id（页面没有活动版本时显式 null）；自动发起分支再带 expected_source_version_id（没有来源显式 null）、有来源时带其修订。
    //   下面三条请求都用 apiUnbound 原样发出（套件的 api() 会替旧用例按页面的读法补齐凭据）；被拒时都不写发送意图、提交事件、确认任务。
    {
      const rawNotify = (payload) => T.apiUnbound(U.pm, 'POST', `/sysbuild/projects/${pid}/initiation/notify`, payload);
      const submittedEvents = async () => (await sqlAll("SELECT id FROM sysbuild_events WHERE project_id = ? AND event_type = 'package_version_submitted'", [pid])).length;
      const tasksCount = async () => (await sqlAll('SELECT id FROM sysbuild_confirm_tasks WHERE project_id = ?', [pid])).length;
      const noEffect = async (label) => {
        assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 0, `${label}：不写发送意图`);
        assert.strictEqual(await submittedEvents(), 0, `${label}：无提交事件`);
        assert.strictEqual(await tasksCount(), 0, `${label}：无确认任务`);
      };
      const noPkgVer = await rawNotify({ user_id: U.del, basis_version_id: basisVersionId, expected_source_version_id: null });
      assert.deepStrictEqual([noPkgVer.status, noPkgVer.body.code, noPkgVer.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_package_version_id'], noPkgVer.text);
      await noEffect('缺 expected_package_version_id');
      const noSource = await rawNotify({ user_id: U.del, basis_version_id: basisVersionId, expected_package_version_id: null });
      assert.deepStrictEqual([noSource.status, noSource.body.code, noSource.body.field], [400, 'SYSBUILD_INVALID_INPUT', 'expected_source_version_id'], noSource.text);
      await noEffect('自动发起分支缺 expected_source_version_id');
      // 页面核对了草稿之后别人编辑了它：依据没变、页面所见的活动版本没变（仍无），只有草稿的修订变了——旧凭据 409，不替旧页面提交此刻的草稿内容
      const pkgRes = await post(`/sysbuild/projects/${pid}/packages`, { type: 'initiation' });
      assert.strictEqual(pkgRes.status, 201, pkgRes.text);
      const draftRes = await post(`/sysbuild/packages/${pkgRes.body.package.id}/versions`, {});
      assert.strictEqual(draftRes.status, 201, draftRes.text);
      const draftId = draftRes.body.version.id;
      const seen = (await get(`/sysbuild/projects/${pid}/initiation/notifications`)).body.auto_source;
      assert.ok(seen && seen.version_id === draftId && typeof seen.revision === 'string' && seen.revision, '页面所见的自动发起来源是这份草稿');
      const edit = await api(U.pm, 'PATCH', `/sysbuild/package-versions/${draftId}`, { snapshot_json: { text: '别人在页面打开之后改的立项正文' }, expected_revision: seen.revision });
      assert.strictEqual(edit.status, 200, edit.text);
      const draftSnapAfterEdit = (await sqlGet('SELECT snapshot_json FROM sysbuild_package_versions WHERE id = ?', [draftId])).snapshot_json;
      const staleDraft = await rawNotify({ user_id: U.del, basis_version_id: basisVersionId, expected_package_version_id: null, expected_source_version_id: seen.version_id, expected_source_revision: seen.revision });
      expectErr(staleDraft, 409, 'SYSBUILD_STATE', '草稿已被别人编辑');
      assert.ok(staleDraft.body.message.includes('立项草稿已变化'), staleDraft.body.message);
      await noEffect('草稿已被别人编辑');
      const draftAfter = await sqlGet('SELECT status, snapshot_json FROM sysbuild_package_versions WHERE id = ?', [draftId]);
      assert.deepStrictEqual([draftAfter.status, draftAfter.snapshot_json], ['draft', draftSnapAfterEdit], '草稿仍是别人编辑后的那版，没有被改写或提交');
    }
    const notifyDelOnly = await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.del, basis_version_id: basisVersionId });
    assert.strictEqual(notifyDelOnly.status, 200, notifyDelOnly.text);
    assert.strictEqual(notifyDelOnly.body.submitted, true, '首次给任一成员发送通知时自动发起立项确认');
    assert.strictEqual(notifyDelOnly.body.target_user_id, U.del);
    assert.strictEqual(notifyDelOnly.body.summary.sent, 1);
    assert.strictEqual(notifyDelOnly.body.package_version.status, 'pending');
    const intentsAfterDel = await sqlAll('SELECT recipient_user_id, purpose, status FROM sysbuild_send_intents WHERE project_id = ? ORDER BY id', [pid]);
    assert.strictEqual(intentsAfterDel.length, 1, '逐人发送仅写入目标人员一条意图，不顺带给领导写 pending 意图');
    assert.strictEqual(intentsAfterDel[0].recipient_user_id, U.del);
    assert.strictEqual(intentsAfterDel[0].purpose, 'initiation_notice');
    assert.strictEqual(notifyDelOnly.body.recipients.find((r) => r.user_id === U.del).can_send, false);
    assert.strictEqual(notifyDelOnly.body.recipients.find((r) => r.user_id === U.del).can_query_read, true);
    assert.strictEqual(notifyDelOnly.body.recipients.find((r) => r.user_id === U.own).notify_status, 'not_sent');
    assert.strictEqual(notifyDelOnly.body.recipients.find((r) => r.user_id === U.own).can_send, true);
    assert.strictEqual(notifyDelOnly.body.recipients.find((r) => r.user_id === U.own).can_query_read, false);

    // 单独给需求方领导发送确认通知
    const notifyOwnOnly = await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.own });
    assert.strictEqual(notifyOwnOnly.status, 200, notifyOwnOnly.text);
    assert.strictEqual(notifyOwnOnly.body.submitted, false);
    assert.strictEqual(notifyOwnOnly.body.target_user_id, U.own);
    assert.strictEqual(notifyOwnOnly.body.summary.sent, 1);
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 2);

    // 重复给同一人发通知跳过不重发
    const repeatOwn = await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.own });
    assert.strictEqual(repeatOwn.status, 200, repeatOwn.text);
    assert.strictEqual(repeatOwn.body.summary.sent, 0);
    assert.strictEqual(repeatOwn.body.summary.already_sent, 1);
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 2);

    // 批量接口仍兼容：仅补发尚未发送的开发方成员（U.x1 / U.m1 / U.m2）
    const notifyRes = await post(`/sysbuild/projects/${pid}/initiation/notify`, {});
    assert.strictEqual(notifyRes.status, 200, notifyRes.text);
    assert.strictEqual(notifyRes.body.submitted, false);
    assert.strictEqual(notifyRes.body.summary.already_sent, 2);
    assert.strictEqual(notifyRes.body.summary.sent, 3);
    const intents = await sqlAll('SELECT recipient_user_id, purpose, status FROM sysbuild_send_intents WHERE project_id = ? ORDER BY id', [pid]);
    assert.strictEqual(intents.filter((x) => x.purpose === 'confirm_request').length, 1);
    assert.strictEqual(intents.find((x) => x.purpose === 'confirm_request').recipient_user_id, U.own);
    assert.deepStrictEqual(
      intents.filter((x) => x.purpose === 'initiation_notice').map((x) => x.recipient_user_id).sort((a, b) => a - b),
      [U.del, U.x1, U.m1, U.m2].sort((a, b) => a - b),
      '非需求方领导人员仅收到 initiation_notice 知会通知'
    );

    // 重复点击发送通知不给已发过的人重复发；新增一名开发人员 U.x2 后只补发给新人
    const again = await post(`/sysbuild/projects/${pid}/initiation/notify`, {});
    assert.strictEqual(again.status, 200, again.text);
    assert.strictEqual(again.body.submitted, false);
    assert.strictEqual(again.body.summary.already_sent, 5);
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 5);

    assert.strictEqual((await post(`/sysbuild/projects/${pid}/members`, { party_id: devParty.id, user_id: U.x2 })).status, 201);
    const notifyNew = await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.x2 });
    assert.strictEqual(notifyNew.status, 200, notifyNew.text);
    assert.strictEqual(notifyNew.body.target_user_id, U.x2);
    assert.strictEqual(notifyNew.body.summary.already_sent, 0);
    assert.strictEqual(notifyNew.body.summary.sent, 1);
    assert.strictEqual((await sqlAll('SELECT id FROM sysbuild_send_intents WHERE project_id = ?', [pid])).length, 6, '仅对新增开发人员补充发送一条知会');

    // 5. 严守方案 A 权限边界：需求方负责人（U.del）严禁代劳立项确认，开发方负责人与开发人员也无权确认
    const pvId = notifyRes.body.package_version.id;
    const tasks = await H.tasksOf(pvId);
    assert.strictEqual(tasks.length, 1, '立项确认任务仅生成给需求方领导');
    assert.strictEqual(tasks[0].user_id, U.own);
    const delOpen = await H.openTask(U.del, tasks[0].task_id);
    assert.strictEqual(delOpen.body.actions.decide, false, '需求方负责人视角立项确认 can_decide 必须为 false');
    expectErr(await H.decideRaw(U.del, tasks[0].task_id, H.decideBodyOf(delOpen.body, 'confirm')), 403, 'SYSBUILD_FORBIDDEN', '需求方负责人不得代劳立项确认');
    const devOpen = await H.openTask(U.x1, tasks[0].task_id);
    assert.strictEqual(devOpen.body.actions.decide, false, '开发方负责人无需也不能代确认立项');

    // 6. 逐人查询 + 全员查询钉钉已读状态与事件持久化缓存（仅进程内有钉钉替身时验证实时与缓存分支）
    if (kit) {
      const readMs = Date.UTC(2026, 11, 1, 5, 30, 0);
      kit.ding.state.readStatusMap['pqk-test'] = [
        { userId: `ding-u${U.own}`, readStatus: 'READ', readTimestamp: readMs },
        { userId: `ding-u${U.del}`, readStatus: 'UNREAD' },
        { userId: `ding-u${U.x1}`, readStatus: 'READ', readTimestamp: Math.floor(readMs / 1000) },
        { userId: `ding-u${U.m1}`, readStatus: 'READ' }, // FB-1b：渠道说已读但没给阅读时间（B16：read_at 必须为空，不拿查证时刻冒充）
        { userId: `ding-u${U.m2}`, readStatus: 'UNREAD' },
        { userId: `ding-u${U.x2}`, readStatus: 'UNREAD' },
      ];
      const callsBefore = kit.ding.calls.filter((c) => c.api === 'getReadStatus').length;
      const rsOwn = await post(`/sysbuild/projects/${pid}/initiation/read-status`, { user_id: U.own });
      assert.strictEqual(rsOwn.status, 200, rsOwn.text);
      const callsAfterOwn = kit.ding.calls.filter((c) => c.api === 'getReadStatus').length;
      assert.strictEqual(callsAfterOwn - callsBefore, 1, '按人查询已读只调一次钉钉接口');
      assert.strictEqual(rsOwn.body.target_user_id, U.own);
      assert.strictEqual(rsOwn.body.summary.queried, 1);
      assert.strictEqual(rsOwn.body.summary.read, 1);
      assert.strictEqual(rsOwn.body.recipients.find((r) => r.user_id === U.own).read_status, 'read');
      assert.strictEqual(rsOwn.body.recipients.find((r) => r.user_id === U.del).read_status, 'unknown', '未查的人保持待查状态');

      const rsDel = await post(`/sysbuild/projects/${pid}/initiation/read-status`, { user_id: U.del });
      assert.strictEqual(rsDel.status, 200, rsDel.text);
      const callsAfterDel = kit.ding.calls.filter((c) => c.api === 'getReadStatus').length;
      assert.strictEqual(callsAfterDel - callsAfterOwn, 1, '按人查 U.del 只调一次钉钉接口');
      assert.strictEqual(rsDel.body.summary.queried, 1);
      assert.strictEqual(rsDel.body.summary.unread, 1);
      assert.strictEqual(rsDel.body.recipients.find((r) => r.user_id === U.del).read_status, 'unread');
      assert.strictEqual(rsDel.body.recipients.find((r) => r.user_id === U.own).read_status, 'read', '已持久化的已读记录随刷新带回');

      const rs1 = await post(`/sysbuild/projects/${pid}/initiation/read-status`, {});
      assert.strictEqual(rs1.status, 200, rs1.text);
      const callsAfterFirst = kit.ding.calls.filter((c) => c.api === 'getReadStatus').length;
      assert.strictEqual(callsAfterFirst - callsAfterDel, 5, 'U.own 已命中本地已读缓存，仅向钉钉查其余 5 条');
      const rOwn = rs1.body.recipients.find((r) => r.user_id === U.own);
      const rDel = rs1.body.recipients.find((r) => r.user_id === U.del);
      const rX1 = rs1.body.recipients.find((r) => r.user_id === U.x1);
      assert.strictEqual(rOwn.read_status, 'read');
      assert.ok(rOwn.read_at && rOwn.read_at.length >= 16, '毫秒时间戳格式化为可读时间');
      assert.ok(rOwn.read_verified_at && rOwn.read_verified_at.length >= 16, '另记系统查证时刻（B16）');
      assert.strictEqual(rX1.read_status, 'read');
      assert.ok(rX1.read_at && rX1.read_at.length >= 16, '秒级时间戳兼容格式化');
      assert.strictEqual(rDel.read_status, 'unread');
      const rM1 = rs1.body.recipients.find((r) => r.user_id === U.m1);
      assert.strictEqual(rM1.read_status, 'read');
      assert.strictEqual(rM1.read_at, null, 'B16：渠道没给阅读时间时 read_at 为空');
      assert.ok(rM1.read_verified_at && rM1.read_verified_at.length >= 16, 'B16：查证时刻照常记录');
      assert.strictEqual(rs1.body.summary.read, 3);
      assert.strictEqual(rs1.body.summary.unread, 3);
      // 刷新读接口直接带回持久化已读事件（无需再查钉钉）
      const persisted = await get(`/sysbuild/projects/${pid}/initiation/notifications`);
      assert.strictEqual(persisted.body.recipients.find((r) => r.user_id === U.own).read_status, 'read');
      assert.strictEqual(persisted.body.recipients.find((r) => r.user_id === U.x1).read_status, 'read');
      // 再次点击查询已读：已确认已读的 3 条直接命中缓存，只向钉钉查询仍未读的 3 条
      const rs2 = await post(`/sysbuild/projects/${pid}/initiation/read-status`, {});
      assert.strictEqual(rs2.status, 200, rs2.text);
      const callsAfterSecond = kit.ding.calls.filter((c) => c.api === 'getReadStatus').length;
      assert.strictEqual(callsAfterSecond - callsAfterFirst, 3, '已确认已读的意图直接走本地事件缓存，不再重复调钉钉');
      kit.ding.reset();
    }

    // 7. 需求方领导本人上平台点击确认 → 立项生效并自动完结立项阶段
    const ownDecide = await H.openAndDecide(U.own, tasks[0].task_id, 'confirm');
    assert.strictEqual(ownDecide.status, 200, ownDecide.text);
    assert.strictEqual(ownDecide.body.effective, true, '需求方领导本人确认后立项即刻生效');
    assert.strictEqual((await sqlGet('SELECT status FROM sysbuild_nodes WHERE id = ?', [initNode.id])).status, 'closed', '立项生效后自动完结 p_initiation');
    const finalView = await get(`/sysbuild/projects/${pid}/initiation/notifications`);
    assert.strictEqual(finalView.body.package_version.status, 'effective');
    assert.strictEqual(finalView.body.recipients.find((r) => r.user_id === U.own).confirm_status, 'confirmed');
    assert.deepStrictEqual([finalView.body.submit_block, finalView.body.can_submit], [null, false], 'B32：已生效后没有可发起的提交');

    // 8. B10：复用已生效的立项包前，核它自己冻结的立项依据仍合格——依据附件被遮蔽后，不能再用「项目里现有合格依据」放行发送。
    const reuseOk = await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.x2 });
    assert.strictEqual(reuseOk.status, 200, '依据仍合格时复用旧包照常发送：' + reuseOk.text);
    // 先补一版新的合格依据（项目当前仍有合格依据），再遮蔽已生效立项包冻结的那份：旧包的冻结依据已失效，不能因为「项目里现有合格依据」放行。
    const att2 = await H.stageAtt(pid, U.pm, 'e');
    assert.strictEqual((await upload(initNode, 'initiation-basis', { body: '补充立项依据', attachment_ids: [att2] })).status, 201);
    assert.strictEqual((await post(`/sysbuild/attachments/${att}/mask`, { reason: '立项依据含受控信息，先遮蔽' })).status, 200);
    const staleReuse = await post(`/sysbuild/projects/${pid}/initiation/notify`, { user_id: U.m2 });
    expectErr(staleReuse, 409, 'SYSBUILD_STATE', '冻结的立项依据已失效不能复用旧包发送');
    assert.ok(staleReuse.body.message.includes('依据已失效'), staleReuse.body.message);
  });
}

const mutation = (id, test, file, from, to) => ({ id: 'B3.2 ' + id, expect: [test], edits: [{ file, from, to }] });
const CARD_MUTATIONS = [
  mutation('立项确认生效漏核未办完事项', T_INITIATION_TASK_GATE, 'confirm-core.js',
    'const pendingTask = await unfinishedStageTask(q, projectId, node.id);', 'const pendingTask = null;'),
  mutation('合同卡标为不适用漏核未办完事项', T_CONTRACT_TASK_GATE, 'materials.js',
    'const pendingTask = await unfinishedStageTask(q, c.node.project_id, c.node.id);', 'const pendingTask = null;'),
  mutation('禁止已收口材料补传', T_CLOSING, 'rules.js', "material_version_create: Object.freeze({\n    can: canActAsPm,\n    state: (t) => {\n      if (!['not_started', 'in_progress', 'closed'].includes(t.nodeStatus))", "material_version_create: Object.freeze({\n    can: canActAsPm,\n    state: (t) => {\n      if (!['not_started', 'in_progress'].includes(t.nodeStatus))"), // 锚点带上函数名：同一判定在 raw_requirements_create 里还有一份，裸字面量命中 2 次
  mutation('任一附件可用就算合格', T_MATERIAL, 'materials-core.js', 'version.attachments.every((att)', 'version.attachments.some((att)'),
  mutation('说明无视随后上传', T_MATERIAL, 'stage-cards.js', '(!versions.length || (upload && latest.id > upload.id))', 'true'),
  mutation('立项生效仍只查当前材料', T_CLOSING, 'stage-cards.js', 'initiation ? frozen : state.qualified.length > 0 || !!state.declaration', 'state.qualified.length > 0 || !!state.declaration'),
  mutation('范围省略材料门', T_SCOPE, 'rules.js', "if (t.packageType === 'overall' && t.pairedBasis !== true)", 'if (false)'),
  mutation('发起结项遗漏材料拦截', T_CLOSING, 'rules.js', "if (t.packageType === 'closing' && t.missingCards)", 'if (false)'),
  // FB-2z-s4a（347 H2）：立项通知的两组页面凭据必带。第一条把「缺字段」改成「缺省视为没有活动版本」（null），第二条拆掉自动发起分支的来源必带，第三条拆掉来源比对（旧页面草稿已被编辑）。
  mutation('FB2z-s4a 347 H2 立项通知缺 expected_package_version_id 放行', T_R5_INITIATION_DEV, 'initiation-notify.js', "'expected_package_version_id')) throw invalid('缺少 expected_package_version_id（页面所见的立项确认版本编号，页面没有活动版本时传 null）', 'expected_package_version_id');", "'expected_package_version_id')) body.expected_package_version_id = null;"),
  mutation('FB2z-s4a 347 H2 自动发起分支缺 expected_source_version_id 放行', T_R5_INITIATION_DEV, 'initiation-notify.js', "if (!hasExpectedSource) throw invalid('缺少 expected_source_version_id（页面所见的立项草稿来源版本编号，页面没有任何版本时传 null）', 'expected_source_version_id');", ''),
  mutation('FB2z-s4a 347 H2 自动发起不核草稿来源（草稿已被编辑仍提交）', T_R5_INITIATION_DEV, 'initiation-notify.js', 'if (hasExpectedSource) {', 'if (false) {'),
  mutation('验收阶段仍可取消', T_CANCEL, 'rules.js', 'if ([ACCEPTANCE_NODE_KEYS.outsource, ACCEPTANCE_NODE_KEYS.procurement].includes(t.templateKey))', 'if (false)'),
];

module.exports = { defineCardCases, CARD_MUTATIONS };

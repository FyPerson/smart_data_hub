// C8 准备稿：定稿材料候选版本。只追加；由被生效内容包引用的版本确定执行依据。
'use strict';
const removals = require('./removals');
const express = require('express');
const rules = require('./rules');
const { makeError } = require('./db');
const { writeEvent } = require('./events');
const materials = require('./materials-core');
const cards = require('./stage-cards');
const { initiationSubmitBlock, latestQualifiedInitiationBasis } = require('./packages'); // B32：立项卡 submit_block（packages.js 无回头依赖 materials.js）
const invalid = (message, field) => Object.assign(makeError(400, 'SYSBUILD_INVALID_INPUT', message), field ? { field } : {});
const cardError = (message) => Object.assign(makeError(409, 'SYSBUILD_STATE', message), { field: 'key' });
const operatorNameOf = (user) => user.display_name || user.username || 'user#' + user.id;
function readId(raw, field) {
  const id = rules.parseId(raw);
  if (!id) throw invalid('编号不合法', field);
  return id;
}
function readText(raw, field, max, required) {
  if (raw === undefined || raw === null) { if (required) throw invalid('请填写材料名称', field); return null; }
  if (typeof raw !== 'string' || rules.hasControlChar(raw)) throw invalid('文本格式不正确', field);
  const text = raw.trim();
  if (!text && required) throw invalid('请填写材料名称', field);
  if (Array.from(text).length > max) throw invalid('文本超过 ' + max + ' 字', field);
  return text || null;
}
function readIds(raw, field) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > 20) throw invalid('附件列表最多20项', field);
  const ids = raw.map((id) => readId(id, field));
  if (new Set(ids).size !== ids.length) throw invalid('附件编号重复', field);
  return ids;
}
function materialKey(raw) {
  if (typeof raw !== 'string' || !/^[a-z][a-z0-9_-]{0,59}$/.test(raw)) throw invalid('材料标识不合法', 'key');
  return raw;
}
function inputBody(req, allowed) {
  const body = req.body === undefined ? {} : req.body;
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw invalid('请求体必须是JSON对象', 'body');
  for (const field of Object.keys(body)) if (!allowed.includes(field)) throw invalid('不支持的字段 ' + field, field);
  return body;
}
function createMaterialRoutes(ctx) {
  for (const key of ['db', 'logger', 'readonlyIds', 'writeRoles', 'attachmentHelpers']) if (ctx[key] === undefined) throw new Error('routes/sysbuild/materials 缺参数: ' + key);
  if (!(Array.isArray(ctx.readonlyIds) || ctx.readonlyIds instanceof Set) || !(Array.isArray(ctx.writeRoles) || ctx.writeRoles instanceof Set)) throw new Error('routes/sysbuild/materials 的账号集合格式不正确');
  if (typeof ctx.attachmentHelpers.bindStagedAttachments !== 'function' || typeof ctx.attachmentHelpers.freezeAttachmentSet !== 'function') throw new Error('routes/sysbuild/materials 缺附件助手');
  const { db, logger, attachmentHelpers } = ctx;
  const router = express.Router();
  const accessOpts = () => ({ readonlyIds: ctx.readonlyIds, writeRoles: ctx.writeRoles });
  function localDateString(d) {
    const p = (n) => String(n).padStart(2, '0');
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  }
  function today() {
    const v = typeof ctx.todayProvider === 'function' ? ctx.todayProvider() : new Date();
    if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)) return v;
    if (v instanceof Date && !Number.isNaN(v.getTime())) return localDateString(v);
    return localDateString(new Date());
  }
  async function autoCloseContractStageIfReady(q, c, key, user) {
    if (key !== 'contract-order' || c.node.template_key !== 'p_contract' || c.node.batch_id !== null) return false;
    if (c.access.project.status !== 'active' || c.node.is_golive_milestone !== 0) return false;
    if (c.node.status !== 'not_started' && c.node.status !== 'in_progress') return false;
    const allCards = await cards.loadProjectCards(q, c.access.project, { nodeId: c.node.id }); // B29：只读当前节点的卡片
    if (allCards.some((card) => card.node_id === c.node.id && card.required && !card.complete)) return false;
    const pendingTask = await q.get(
      `SELECT id FROM sysbuild_tasks WHERE project_id = ? AND node_id = ? AND status = 'pending'${removals.notRemovedSql('sysbuild_tasks', 'work_task')} LIMIT 1`,
      [c.node.project_id, c.node.id]
    );
    if (pendingTask) return false;
    const day = today();
    const start = await q.get(
      `SELECT actual_date FROM sysbuild_node_schedule_records WHERE node_id = ?
        AND (kind = 'actual_start' OR (kind = 'actual_correct' AND corrects_kind = 'actual_start'))
        ORDER BY id DESC LIMIT 1`,
      [c.node.id]
    );
    if (start && start.actual_date > day) return false;
    const done = await q.run(
      `UPDATE sysbuild_nodes SET status = 'closed', opened_at = COALESCE(opened_at, datetime('now','localtime')),
        closed_at = datetime('now','localtime'), updated_at = datetime('now','localtime')
        WHERE id = ? AND project_id = ? AND status = ?`,
      [c.node.id, c.node.project_id, c.node.status]
    );
    if (done.changes !== 1) throw makeError(409, 'SYSBUILD_STATE', '节点状态已变化，请刷新后重试');
    await q.run(
      "INSERT INTO sysbuild_node_schedule_records (node_id, kind, actual_date, created_by) VALUES (?, 'actual_end', ?, ?)",
      [c.node.id, day, Number(user.id)]
    );
    await writeEvent(q, {
      projectId: c.node.project_id, objectType: 'node', objectId: c.node.id, eventType: 'node_closed',
      payload: { actual_date: day, via: 'material_not_applicable', material_key: key },
      operatorId: Number(user.id), operatorName: operatorNameOf(user),
    });
    return true;
  }
  async function reopenStageIfClosedForIncompleteCard(q, c, { via, key, reason }, user) {
    if (c.access.project.status !== 'active' || c.node.status !== 'closed') return false;
    if (c.node.is_golive_milestone !== 0 || c.target.batchStatus === 'live') return false;
    const reopened = await q.run(
      "UPDATE sysbuild_nodes SET status = 'in_progress', closed_at = NULL, updated_at = datetime('now','localtime') WHERE id = ? AND project_id = ? AND status = 'closed'",
      [c.node.id, c.node.project_id]
    );
    if (reopened.changes !== 1) throw makeError(409, 'SYSBUILD_STATE', '节点状态已变化，请刷新后重试');
    await writeEvent(q, {
      projectId: c.node.project_id, objectType: 'node', objectId: c.node.id, eventType: 'node_reopened',
      payload: { reason, via, material_key: key },
      operatorId: Number(user.id), operatorName: operatorNameOf(user),
    });
    return true;
  }
  function sendError(res, err) {
    if (res.headersSent) return;
    if (err && typeof err.status === 'number' && typeof err.code === 'string' && err.code.startsWith('SYSBUILD_')) {
      const body = { code: err.code, message: err.message };
      if (err.field) body.field = err.field;
      if (err.status >= 500) logger.error('[sysbuild] 材料接口内部错误: ' + err.message);
      return res.status(err.status).json(body);
    }
    logger.error('[sysbuild] 材料接口内部错误: ' + (err && err.message || String(err)));
    return res.status(500).json({ code: 'SYSBUILD_INTERNAL', message: '内部错误' });
  }
  const handle = (fn) => (req, res) => { Promise.resolve().then(() => fn(req, res)).catch((err) => sendError(res, err)); };
  const parseJsonBody = (req, res, next) => express.json({ limit: '128kb' })(req, res, (err) => err ? sendError(res, invalid('请求体不是合法的JSON对象', 'body')) : next());
  async function loadNode(q, nodeId, user) {
    const node = await q.get('SELECT id, project_id, batch_id, name, status, template_key, is_golive_milestone FROM sysbuild_nodes WHERE id = ?', [nodeId]);
    if (!node) throw rules.notFound();
    const access = await rules.loadProjectAccess(q, node.project_id, user, accessOpts());
    rules.assertVisible(access);
    const batch = node.batch_id === null ? null : await q.get('SELECT id, status FROM sysbuild_batches WHERE id = ? AND project_id = ?', [node.batch_id, node.project_id]);
    if (node.batch_id !== null && !batch) throw makeError(500, 'SYSBUILD_INTERNAL', '内部错误：材料节点所属批次不存在');
    return { node, access, target: { nodeStatus: node.status, batchStatus: batch ? batch.status : undefined } };
  }
  function assertWrite(c) {
    rules.assertOp('material_version_create', c.access, c.access.project, c.target);
  }
  async function isDemandMember(q, projectId, userId) {
    const row = await q.get(
      `SELECT m.id FROM sysbuild_members m JOIN sysbuild_parties p ON p.id = m.party_id
        WHERE m.project_id = ? AND m.user_id = ? AND p.project_id = ? AND p.side = 'demand' AND ${rules.MEMBER_ACTIVE_SQL} LIMIT 1`,
      [projectId, Number(userId), projectId]
    );
    return !!row;
  }
  async function isOverallLocked(q, projectId) {
    const row = await q.get(
      `SELECT v.id FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id
        WHERE p.project_id = ? AND p.type = 'overall' AND v.status IN ('pending', 'effective') LIMIT 1`,
      [projectId]
    );
    return !!row;
  }
  function findMaterial(q, nodeId, key) {
    return q.get('SELECT id, name FROM sysbuild_materials WHERE node_id = ? AND material_key = ?', [nodeId, key]);
  }
  // FB-1d M4（305 B27）：这张材料卡当前能不能再新增版本（描述符放置有效之外的两条材料级拒绝）——上传写端点、材料列表 actions.new_version、版本详情 actions.new_version 共用同一个函数：
  //   ① 已删除的自建卡；② 已标为不适用的卡（要先「恢复适用」，恢复才触发阶段自动重开）。material 可为空（卡片还没有材料行 = 没有这两种状态）。返回拒绝原因文案，null = 可新增。
  async function newVersionBlock(q, projectId, nodeId, descriptor, material) {
    if (!material) return null;
    if (descriptor?.custom && await cards.isCustomCardRemoved(q, projectId, material.id)) return '该自建材料卡片已删除';
    if (descriptor?.declare && (await cards.materialState(q, projectId, nodeId, descriptor, material)).declaration) return '该材料已标为不适用，请先恢复适用后再上传新版本';
    return null;
  }
  async function createMaterial(q, node, key, name, user) {
    const ins = await q.run('INSERT INTO sysbuild_materials (node_id, material_key, name) VALUES (?, ?, ?)', [node.id, key, name]);
    await writeEvent(q, { projectId: node.project_id, objectType: 'material', objectId: ins.lastID, eventType: 'material_created', payload: { node_id: node.id, material_key: key }, operatorId: Number(user.id), operatorName: operatorNameOf(user) });
    return { id: ins.lastID, name };
  }
  // 只限本材料的旧版本，不把项目内其他任意附件当成可沿用来源。
  async function assertRefs(q, refIds, projectId, materialId, versionNo) {
    for (const id of refIds) {
      const a = await q.get('SELECT id, project_id, deleted_at, masked_at FROM sysbuild_attachments WHERE id = ?', [id]);
      if (!a || a.project_id !== projectId || a.deleted_at || a.masked_at) throw invalid('附件不存在或不可沿用', 'ref_attachment_ids');
      const bound = await q.get(
        `SELECT b.id AS id FROM sysbuild_attachment_bindings b JOIN sysbuild_material_versions v ON v.id = b.owner_id
          WHERE b.attachment_id = ? AND b.owner_type = 'material_version' AND v.material_id = ? AND v.version_no < ? LIMIT 1`, [id, materialId, versionNo]
      );
      const ref = bound ? null : await q.get(
        `SELECT r.id AS id FROM sysbuild_attachment_refs r JOIN sysbuild_material_versions v ON v.id = r.owner_id
          WHERE r.attachment_id = ? AND r.owner_type = 'material_version' AND v.material_id = ? AND v.version_no < ? LIMIT 1`, [id, materialId, versionNo]
      );
      if (!bound && !ref) throw invalid('附件不存在或不可沿用', 'ref_attachment_ids');
    }
  }
  router.post('/sysbuild/nodes/:nid/materials/:key/versions', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const key = materialKey(req.params.key);
    const body = inputBody(req, ['name', 'body', 'attachment_ids', 'ref_attachment_ids']);
    const name = readText(body.name, 'name', 100, false);
    const text = readText(body.body, 'body', 12000, false);
    const attachmentIds = readIds(body.attachment_ids, 'attachment_ids');
    const refIds = readIds(body.ref_attachment_ids, 'ref_attachment_ids');
    if (attachmentIds.length + refIds.length > 20 || new Set(attachmentIds.concat(refIds)).size !== attachmentIds.length + refIds.length) throw invalid('每版最多20个不重复附件', 'attachment_ids');
    if (!cards.requiresAttachments(key) && text === null && attachmentIds.length + refIds.length === 0) throw invalid('材料须有正文或附件', 'body');
    const user = req.user;
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, user);
      if (key === cards.RAW_REQ_KEY) {
        const demandMember = await isDemandMember(q, c.node.project_id, user.id);
        rules.assertOp('raw_requirements_create', c.access, c.access.project, { ...c.target, isDemandMember: demandMember });
        if (await isOverallLocked(q, c.node.project_id)) throw cardError('需求与计划确认已提交或生效，原始需求已锁定');
      } else {
        assertWrite(c);
      }
      let material = await findMaterial(q, nodeId, key);
      const descriptor = cards.classifyMaterial(c.access.project.build_type, c.node, key, material);
      cards.assertPlacement(descriptor);
      // 已删除的自建卡 / B27（300 M1）已标为不适用的卡（要先「恢复适用」，恢复才会触发阶段自动重开，不能直接传版本绕过）：与列表、详情的 new_version 标志同一个函数
      const versionBlock = await newVersionBlock(q, c.node.project_id, nodeId, descriptor, material);
      if (versionBlock !== null) throw cardError(versionBlock);
      if (descriptor && !descriptor.custom && name !== null && name !== descriptor.name) throw invalid('预设材料卡片使用固定名称', 'name');
      if (descriptor?.attachments && attachmentIds.length + refIds.length === 0) throw invalid('此材料卡片的每个版本须带至少一个可用附件', 'attachment_ids');
      if (!material) {
        if (!descriptor && name === null) throw invalid('新材料须填写名称', 'name');
        material = await createMaterial(q, c.node, key, descriptor?.name ?? name, user);
      } else if ((!descriptor || descriptor.custom) && name !== null && name !== material.name) throw invalid('材料名称已确定；新版本不修改材料名称', 'name');
      const last = await q.get('SELECT COALESCE(MAX(version_no), 0) AS n FROM sysbuild_material_versions WHERE material_id = ?', [material.id]);
      const versionNo = last.n + 1;
      await assertRefs(q, refIds, c.node.project_id, material.id, versionNo);
      const version = await q.run('INSERT INTO sysbuild_material_versions (material_id, version_no, body, created_by) VALUES (?, ?, ?, ?)', [material.id, versionNo, text, Number(user.id)]);
      const uid = Number(user.id);
      const operatorName = operatorNameOf(user);
      await attachmentHelpers.bindStagedAttachments(q, { projectId: c.node.project_id, userId: uid, attachmentIds, ownerType: 'material_version', ownerId: version.lastID, operatorName });
      for (const id of refIds) {
        await q.run("INSERT INTO sysbuild_attachment_refs (project_id, attachment_id, owner_type, owner_id, ref_by) VALUES (?, ?, 'material_version', ?, ?)", [c.node.project_id, id, version.lastID, uid]);
        await writeEvent(q, { projectId: c.node.project_id, objectType: 'attachment', objectId: id, eventType: 'attachment_referenced', payload: { owner_type: 'material_version', owner_id: version.lastID }, operatorId: uid, operatorName });
      }
      await attachmentHelpers.freezeAttachmentSet(q, { objectType: 'material_version', objectVersionId: version.lastID, ownerType: 'material_version', ownerId: version.lastID, projectId: c.node.project_id, operatorId: uid, operatorName });
      await writeEvent(q, { projectId: c.node.project_id, objectType: 'material_version', objectId: version.lastID, eventType: 'material_version_created', payload: { node_id: nodeId, material_id: material.id, version_no: versionNo }, operatorId: uid, operatorName });
      return { material: { id: material.id, node_id: nodeId, material_key: key, name: descriptor?.name ?? material.name }, version: { id: version.lastID, version_no: versionNo, body: text }, attachment_ids: attachmentIds.concat(refIds) };
    });
    res.status(201).json(out);
  }));
  router.post('/sysbuild/nodes/:nid/material-cards', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const name = readText(inputBody(req, ['name']).name, 'name', 100, true);
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, req.user);
      assertWrite(c);
      const existing = await q.all('SELECT material_key FROM sysbuild_materials WHERE node_id = ? AND material_key LIKE ?', [nodeId, cards.CUSTOM_PREFIX + '%']);
      const used = new Set(existing.map((row) => row.material_key));
      let sequence = 1;
      while (used.has(cards.CUSTOM_PREFIX + sequence)) sequence += 1;
      const key = cards.CUSTOM_PREFIX + sequence;
      const created = await createMaterial(q, c.node, key, name, req.user);
      const autoReopened = await reopenStageIfClosedForIncompleteCard(q, c, {
        via: 'material_card_created', key, reason: '新增自建必做材料卡片：' + name,
      }, req.user);
      return { material: { ...created, node_id: nodeId, material_key: key }, auto_reopened_node: autoReopened };
    });
    res.status(201).json(out);
  }));
  router.post('/sysbuild/nodes/:nid/materials/:key/not-applicable', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const key = materialKey(req.params.key);
    const body = inputBody(req, ['reason']);
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, req.user);
      assertWrite(c);
      let material = await findMaterial(q, nodeId, key);
      const descriptor = cards.classifyMaterial(c.access.project.build_type, c.node, key, material);
      cards.assertPlacement(descriptor);
      if (descriptor?.custom && await cards.isCustomCardRemoved(q, c.node.project_id, material.id)) throw cardError('该自建材料卡片已删除');
      if (descriptor?.attachments) throw cardError('此卡片须上传带可用附件的材料版本，不能标为不适用');
      if (!descriptor?.declare) throw cardError('此材料不能标为不适用');
      const initiation = key === 'initiation-basis';
      const reason = cards.validReason(body.reason);
      if (!reason) throw invalid((initiation ? '无书面依据原因' : '不适用原因') + '须为 10–500 字且不含控制字符', 'reason');
      const state = await cards.materialState(q, c.node.project_id, nodeId, descriptor, material || null);
      if (state.qualified.length) throw cardError(initiation ? '立项依据已有带可用附件的版本，请使用材料作为立项依据' : '该材料已有带可用附件的版本，不能标为不适用');
      if (state.declaration) throw cardError('该材料已标为不适用，请先恢复适用'); // B27（300 M1）：重复声明 409，不绕过「恢复适用」自动重开
      if (!material) material = await createMaterial(q, c.node, key, descriptor.name, req.user);
      const event = await writeEvent(q, {
        projectId: c.node.project_id, objectType: 'material', objectId: material.id, eventType: 'material_not_applicable',
        payload: { node_id: nodeId, material_key: key, reason }, operatorId: Number(req.user.id), operatorName: operatorNameOf(req.user),
      });
      const autoClosed = await autoCloseContractStageIfReady(q, c, key, req.user);
      return { material_id: material.id, event_id: event.lastID, auto_closed_node: autoClosed };
    });
    res.status(201).json(out);
  }));
  router.post('/sysbuild/nodes/:nid/materials/:key/restore-applicable', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const key = materialKey(req.params.key);
    const body = inputBody(req, ['reason']);
    const reason = readText(body.reason, 'reason', 500, false);
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, req.user);
      assertWrite(c);
      const material = await findMaterial(q, nodeId, key);
      const descriptor = cards.classifyMaterial(c.access.project.build_type, c.node, key, material);
      cards.assertPlacement(descriptor);
      if (descriptor?.custom && await cards.isCustomCardRemoved(q, c.node.project_id, material.id)) throw cardError('该自建材料卡片已删除');
      if (!descriptor?.declare) throw cardError('此材料不能变更适用状态');
      const state = await cards.materialState(q, c.node.project_id, nodeId, descriptor, material || null);
      if (!material || !state.declaration) throw cardError('该材料当前未标为不适用');
      const event = await writeEvent(q, {
        projectId: c.node.project_id, objectType: 'material', objectId: material.id, eventType: 'material_applicable_restored',
        payload: { node_id: nodeId, material_key: key, reason }, operatorId: Number(req.user.id), operatorName: operatorNameOf(req.user),
      });
      const autoReopened = await reopenStageIfClosedForIncompleteCard(q, c, {
        via: 'material_applicable_restored', key, reason: reason || ((descriptor.name || '材料') + '恢复为适用'),
      }, req.user);
      return { material_id: material.id, event_id: event.lastID, auto_reopened_node: autoReopened };
    });
    res.status(201).json(out);
  }));
  async function materialReferencedByActivePackage(q, projectId, materialId) {
    const versions = await q.all('SELECT id FROM sysbuild_material_versions WHERE material_id = ?', [materialId]);
    if (!versions.length) return false;
    const versionIds = new Set(versions.map((v) => v.id));
    const pkgVersions = await q.all(
      `SELECT v.snapshot_json FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id
        WHERE p.project_id = ? AND v.status IN ('pending', 'effective')`,
      [projectId]
    );
    for (const pv of pkgVersions) {
      const ids = materials.snapshotObject(pv.snapshot_json).material_version_ids || [];
      if (Array.isArray(ids) && ids.some((id) => versionIds.has(Number(id)))) return true;
    }
    return false;
  }
  router.post('/sysbuild/nodes/:nid/materials/:key/remove-card', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const key = materialKey(req.params.key);
    const body = inputBody(req, ['reason']);
    const reason = readText(body.reason, 'reason', 500, false);
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, req.user);
      assertWrite(c);
      const material = await findMaterial(q, nodeId, key);
      const descriptor = cards.classifyMaterial(c.access.project.build_type, c.node, key, material);
      cards.assertPlacement(descriptor);
      if (!descriptor?.custom) throw cardError('仅自建材料卡片可删除');
      if (await cards.isCustomCardRemoved(q, c.node.project_id, material.id)) throw cardError('该自建材料卡片已删除');
      if (await materialReferencedByActivePackage(q, c.node.project_id, material.id)) throw cardError('该卡片材料已被待确认或已生效确认单引用，不能删除');
      const event = await writeEvent(q, {
        projectId: c.node.project_id, objectType: 'material', objectId: material.id, eventType: 'material_card_removed',
        payload: { node_id: nodeId, material_key: key, name: material.name, reason }, operatorId: Number(req.user.id), operatorName: operatorNameOf(req.user),
      });
      return { material_id: material.id, event_id: event.lastID };
    });
    res.status(201).json(out);
  }));
  router.post('/sysbuild/nodes/:nid/materials/raw-requirements/ack', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const body = inputBody(req, ['note', 'version_id']);
    const note = readText(body.note, 'note', 500, false);
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, req.user);
      assertWrite(c);
      if (c.node.batch_id !== null || c.node.template_key !== 'p_overall') throw cardError('原始需求确认仅适用于需求与范围确认阶段');
      if (await isOverallLocked(q, c.node.project_id)) throw cardError('需求与计划确认已提交或生效，无需再确认原始需求');
      const material = await findMaterial(q, nodeId, cards.RAW_REQ_KEY);
      const latest = material ? await q.get('SELECT id, version_no FROM sysbuild_material_versions WHERE material_id = ? ORDER BY version_no DESC LIMIT 1', [material.id]) : null;
      if (!material || !latest) throw cardError('尚无已上传的原始需求说明，无法确认收悉');
      // B25（300 H1）：审核的是页面上看到的那一版——version_id 必带（权限与状态检查之后判，缺 / 不合法 400），事务内核对仍是当前最新版，否则 409。
      if (latest.id !== readId(body.version_id, 'version_id')) throw cardError('原始需求说明已有新版本，请刷新后核对新版本再确认');
      // FB-1d M3：事务内重核最新版当前的审核状态——已确认收悉的版本再次收悉 409（与材料列表 ack 标志同一个判定 rawRequirementsReviewable）
      if (!cards.rawRequirementsReviewable(await cards.loadRawRequirementsState(q, c.node.project_id, nodeId))) throw cardError('该版原始需求说明已确认收悉，无需重复确认');
      const event = await writeEvent(q, {
        projectId: c.node.project_id, objectType: 'material', objectId: material.id, eventType: 'raw_requirements_acked',
        payload: { node_id: nodeId, material_key: cards.RAW_REQ_KEY, version_id: latest.id, version_no: latest.version_no, note },
        operatorId: Number(req.user.id), operatorName: operatorNameOf(req.user),
      });
      return { material_id: material.id, version_id: latest.id, event_id: event.lastID };
    });
    res.status(201).json(out);
  }));
  router.post('/sysbuild/nodes/:nid/materials/raw-requirements/return', parseJsonBody, handle(async (req, res) => {
    const nodeId = readId(req.params.nid, 'nid');
    const body = inputBody(req, ['reason', 'version_id']);
    const reason = cards.validReason(body.reason);
    if (!reason) throw invalid('退回补充说明须为 10–500 字且不含控制字符', 'reason');
    const out = await db.withWriteTxn(async (q) => {
      const c = await loadNode(q, nodeId, req.user);
      assertWrite(c);
      if (c.node.batch_id !== null || c.node.template_key !== 'p_overall') throw cardError('原始需求退回仅适用于需求与范围确认阶段');
      if (await isOverallLocked(q, c.node.project_id)) throw cardError('需求与计划确认已提交或生效，不能退回原始需求');
      const material = await findMaterial(q, nodeId, cards.RAW_REQ_KEY);
      const latest = material ? await q.get('SELECT id, version_no FROM sysbuild_material_versions WHERE material_id = ? ORDER BY version_no DESC LIMIT 1', [material.id]) : null;
      if (!material || !latest) throw cardError('尚无已上传的原始需求说明，无法退回');
      if (latest.id !== readId(body.version_id, 'version_id')) throw cardError('原始需求说明已有新版本，请刷新后核对新版本再退回'); // B25：同 ack
      // FB-1d M3：同 ack——已确认收悉的版本不能再退回（旧页面的退回按钮在列表里早已是禁用态）
      if (!cards.rawRequirementsReviewable(await cards.loadRawRequirementsState(q, c.node.project_id, nodeId))) throw cardError('该版原始需求说明已确认收悉，不能再退回');
      const event = await writeEvent(q, {
        projectId: c.node.project_id, objectType: 'material', objectId: material.id, eventType: 'raw_requirements_returned',
        payload: { node_id: nodeId, material_key: cards.RAW_REQ_KEY, version_id: latest.id, version_no: latest.version_no, reason },
        operatorId: Number(req.user.id), operatorName: operatorNameOf(req.user),
      });
      return { material_id: material.id, version_id: latest.id, event_id: event.lastID };
    });
    res.status(201).json(out);
  }));
  router.get('/sysbuild/projects/:id/materials', handle(async (req, res) => {
    const projectId = readId(req.params.id, 'id');
    const out = await db.withRead(async (q) => {
      const access = await rules.loadProjectAccess(q, projectId, req.user, accessOpts());
      rules.assertVisible(access);
      const overallLocked = await isOverallLocked(q, projectId);
      const demandMember = await isDemandMember(q, projectId, req.user.id);
      const nodes = await q.all('SELECT id, name FROM sysbuild_nodes WHERE project_id = ? ORDER BY sort_order, id', [projectId]);
      const nodeViews = [];
      const nodeTargets = Object.create(null);
      const items = [];
      for (const n of nodes) {
        const c = await loadNode(q, n.id, req.user);
        nodeTargets[n.id] = c.target;
        const canCreate = rules.opAllowed('material_version_create', c.access, c.access.project, c.target);
        nodeViews.push({ id: n.id, name: n.name, actions: { create_version: canCreate, create_card: canCreate } });
        const rows = await q.all('SELECT id, material_key, name FROM sysbuild_materials WHERE node_id = ? ORDER BY id', [n.id]);
        for (const m of rows) {
          const versions = await q.all('SELECT id FROM sysbuild_material_versions WHERE material_id = ? ORDER BY version_no', [m.id]);
          const versionViews = [];
          for (const version of versions) versionViews.push(await materials.materialView(q, await materials.materialVersionRecord(q, version.id)));
          const descriptor = cards.classifyMaterial(access.project.build_type, c.node, m.material_key, m);
          const removedCustom = descriptor?.custom === true && await cards.isCustomCardRemoved(q, projectId, m.id);
          if (removedCustom && versionViews.length === 0) continue;
          const canAddVersion = m.material_key === cards.RAW_REQ_KEY
            ? (!overallLocked && rules.opAllowed('raw_requirements_create', c.access, c.access.project, { ...c.target, isDemandMember: demandMember }))
            : canCreate;
          const versionBlock = await newVersionBlock(q, projectId, n.id, descriptor, m); // FB-1d M4：删除 + 不适用声明，与写端点同一个函数
          items.push({ id: m.id, node_id: n.id, material_key: m.material_key, name: descriptor?.name ?? m.name, versions: versionViews, actions: { new_version: canAddVersion && !descriptor?.invalid && versionBlock === null } });
        }
      }
      const maintain = new Set(nodeViews.filter((n) => n.actions.create_card).map((n) => n.id));
      const rawCards = await cards.loadProjectCards(q, access.project);
      const cardViews = [];
      for (const card of rawCards) {
        const canMaintain = maintain.has(card.node_id);
        const markedNa = card.declare === true && card.key !== 'initiation-basis' && !!card.declaration;
        const actions = {
          upload: card.kind === 'material' && canMaintain && !markedNa,
          mark_not_applicable: card.declare === true && canMaintain && card.qualified_version_ids.length === 0 && !markedNa,
        };
        if (card.declare === true && canMaintain && !!card.declaration) actions.restore_applicable = true;
        if (card.custom === true && canMaintain && !(await materialReferencedByActivePackage(q, projectId, card.material_id))) actions.remove_card = true;
        const extra = {};
        if (card.key === 'requirements-document') {
          const rawReq = await cards.loadRawRequirementsState(q, projectId, card.node_id);
          const nodeTarget = nodeTargets[card.node_id] || { nodeStatus: 'not_started', batchStatus: undefined };
          const canUploadRaw = !overallLocked && rules.opAllowed('raw_requirements_create', access, access.project, { ...nodeTarget, isDemandMember: demandMember });
          const canReviewRaw = !overallLocked && canMaintain && cards.rawRequirementsReviewable(rawReq);
          extra.raw_requirements = {
            ...rawReq,
            actions: { upload: canUploadRaw, ack: canReviewRaw, return_raw: canReviewRaw },
          };
        }
        // B32：立项确认卡带 submit_block / can_submit（预估口径见 packages.js initiationSubmitBlock）；已提交（卡片已完成）的不给。
        const initiationPending = card.key === 'initiation' && !card.complete && !!(await q.get(
          "SELECT v.id FROM sysbuild_package_versions v JOIN sysbuild_packages p ON p.id = v.package_id WHERE p.project_id = ? AND p.type = 'initiation' AND v.status = 'pending' LIMIT 1", [projectId]
        ));
        if (card.kind === 'confirmation' && card.key === 'initiation' && !card.complete && !initiationPending) {
          // FB-1g（预筛 B-LOW-1）：依据状态与依据对象同源——与立项通知 GET（initiation-notify.js loadInitiationState）同一写法。
          const basis = await latestQualifiedInitiationBasis(q, projectId);
          const hasBasis = !!basis.version;
          const block = await initiationSubmitBlock(q, access, projectId, basis); // FB-1f L2 / FB-2e B3：hasBasis 由 basis 派生，下面 opAllowed 的 hasBasis 同源：依据对象由这里读一次传入，预估内部不再查
          extra.submit_block = block;
          extra.can_submit = block === null && rules.opAllowed('initiation_notify_send', access, access.project, { hasBasis });
        }
        cardViews.push({ ...card, ...extra, actions });
      }
      return { project_id: projectId, nodes: nodeViews, materials: items, cards: cardViews };
    });
    res.json(out);
  }));
  router.get('/sysbuild/material-versions/:vid', handle(async (req, res) => {
    const versionId = readId(req.params.vid, 'vid');
    const out = await db.withRead(async (q) => {
      const record = await materials.materialVersionRecord(q, versionId);
      if (!record) throw rules.notFound();
      const c = await loadNode(q, record.node_id, req.user);
      const descriptor = cards.classifyMaterial(c.access.project.build_type, c.node, record.material_key, record);
      let canAdd = false;
      // B20（300 M2）已删除自建卡 + FB-1d M4（B27）已标为不适用：版本详情 new_version 与材料列表 / 上传写端点同一个函数 newVersionBlock。
      const versionBlock = await newVersionBlock(q, record.project_id, record.node_id, descriptor, { id: record.material_id });
      if (!descriptor?.invalid && versionBlock === null) {
        if (record.material_key === cards.RAW_REQ_KEY) {
          const overallLocked = await isOverallLocked(q, record.project_id);
          const demandMember = await isDemandMember(q, record.project_id, req.user.id);
          canAdd = !overallLocked && rules.opAllowed('raw_requirements_create', c.access, c.access.project, { ...c.target, isDemandMember: demandMember });
        } else {
          canAdd = rules.opAllowed('material_version_create', c.access, c.access.project, c.target);
        }
      }
      return { version: await materials.materialView(q, record), actions: { new_version: canAdd } };
    });
    res.json(out);
  }));
  return { router };
}
module.exports = { createMaterialRoutes };

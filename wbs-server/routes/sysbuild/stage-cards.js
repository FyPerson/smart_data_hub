'use strict';

const { makeError } = require('./db');
const { hasControlChar } = require('./rules');
const { ACCEPTANCE_NODE_KEYS, ACTIVE_BATCH_STATUSES } = require('./templates');
const { currentScopePlans, planDigest } = require('./scope-plans');
const materialCore = require('./materials-core');
const { batchLiveState } = require('./entries-core');

const CUSTOM_PREFIX = 'required-custom-';
const RAW_REQ_KEY = 'raw-requirements';
const MATERIALS = Object.freeze({
  'initiation-basis': { name: '立项依据', required: true, attachments: true },
  'contract-order': { name: '合同或订单', required: true, declare: true },
  'requirements-document': { name: '需求文档', required: true, attachments: true },
  'acceptance-record': { name: '验收记录', required: true, attachments: true },
  'operations-handover': { name: '运维交接材料', required: true, declare: true },
  'prototype-design': { name: '原型或设计稿', required: false },
  'test-report': { name: '测试报告', required: false },
  'user-manual': { name: '操作手册', required: false },
});
const PROTOTYPE_KEYS = Object.freeze({ outsource: 'b_design', procurement: 'b_config', inhouse: 'b_dev' });
const TEST_KEYS = Object.freeze({ outsource: 'b_test', procurement: 'b_training', inhouse: 'b_golive' });
const BASIS_KEYS = Object.freeze({ initiation: 'initiation-basis', overall: 'requirements-document', batch_accept: 'acceptance-record' });
const requiresAttachments = (key) => MATERIALS[key]?.attachments === true;

function nodeCards(buildType, node) {
  const result = [];
  const material = (key) => result.push({ key, kind: 'material', ...MATERIALS[key] });
  const confirm = (key, name) => result.push({ key, kind: 'confirmation', name, required: true });
  const automatic = (key, name) => result.push({ key, kind: 'automatic', name, required: true });
  if (node.batch_id === null) {
    if (node.template_key === 'p_initiation') { material('initiation-basis'); confirm('initiation', '立项确认'); }
    if (node.template_key === 'p_contract' && buildType !== 'inhouse') material('contract-order');
    if (node.template_key === 'p_overall') { material('requirements-document'); automatic('project-plan', '项目计划'); confirm('overall', '需求与计划确认'); }
    if (node.template_key === 'p_closing') confirm('closing', '结项确认');
    return result;
  }
  if (node.template_key === ACCEPTANCE_NODE_KEYS[buildType]) { material('acceptance-record'); confirm('batch_accept', '验收确认'); }
  if (node.is_golive_milestone === 1) {
    automatic('golive', '正式上线记录');
    material('operations-handover');
    material('user-manual');
  }
  if (node.template_key === PROTOTYPE_KEYS[buildType]) material('prototype-design');
  if (node.template_key === TEST_KEYS[buildType]) material('test-report');
  return result;
}

function classifyMaterial(buildType, node, key, row) {
  if (key === RAW_REQ_KEY) {
    return node.batch_id === null && node.template_key === 'p_overall'
      ? { key: RAW_REQ_KEY, kind: 'material', name: '原始需求说明', required: false, raw_requirements: true }
      : { invalid: 'wrong_stage' };
  }
  if (Object.hasOwn(MATERIALS, key)) {
    return nodeCards(buildType, node).find((card) => card.key === key) || { invalid: 'wrong_stage' };
  }
  if (key.startsWith(CUSTOM_PREFIX)) {
    return row && /^required-custom-[1-9][0-9]*$/.test(key)
      ? { key, kind: 'material', name: row.name, required: true, declare: true, custom: true }
      : { invalid: 'missing_custom' };
  }
  return null;
}

function validReason(value) {
  if (typeof value !== 'string' || hasControlChar(value)) return null;
  const text = value.trim();
  const length = Array.from(text).length;
  return length >= 10 && length <= 500 ? text : null;
}

function frozenReason(snapshot) {
  return validReason(materialCore.snapshotObject(snapshot).no_written_basis_reason);
}

async function isCustomCardRemoved(q, projectId, materialId) {
  if (!materialId) return false;
  const row = await q.get(
    "SELECT id FROM sysbuild_events WHERE project_id = ? AND object_type = 'material' AND object_id = ? AND event_type = 'material_card_removed' ORDER BY id DESC LIMIT 1",
    [projectId, materialId]
  );
  return !!row;
}

async function materialState(q, projectId, nodeId, descriptor, row) {
  const material = row === undefined
    ? await q.get('SELECT id, name FROM sysbuild_materials WHERE node_id = ? AND material_key = ?', [nodeId, descriptor.key]) : row;
  if (!material) return { qualified: [], declaration: null, afterConfirmation: [] };
  const versions = await q.all('SELECT id FROM sysbuild_material_versions WHERE material_id = ? ORDER BY version_no DESC', [material.id]);
  const qualified = [];
  for (const version of versions) {
    const [selected] = await materialCore.selectedMaterials(q, projectId, { material_version_ids: [version.id] }, { usable: false });
    if (materialCore.isQualifiedVersion(selected)) qualified.push(version.id);
  }
  let declaration = null;
  if (!qualified.length && descriptor.declare) {
    const latest = await q.get(
      "SELECT id, event_type, payload_json FROM sysbuild_events WHERE project_id = ? AND object_type = 'material' AND object_id = ? AND event_type IN ('material_not_applicable', 'material_applicable_restored') ORDER BY id DESC LIMIT 1",
      [projectId, material.id]
    );
    if (latest && latest.event_type === 'material_not_applicable') {
      const upload = versions.length ? await q.get(
        "SELECT id FROM sysbuild_events WHERE project_id = ? AND object_type = 'material_version' AND object_id = ? AND event_type = 'material_version_created' ORDER BY id DESC LIMIT 1",
        [projectId, versions[0].id]
      ) : null;
      const reason = validReason(JSON.parse(latest.payload_json)?.reason);
      if (reason && (!versions.length || (upload && latest.id > upload.id))) declaration = { id: latest.id, reason };
    }
  }
  let afterConfirmation = [];
  if (versions.length && descriptor.key === 'requirements-document') {
    const effective = await q.get(
      `SELECT e.id FROM sysbuild_packages p JOIN sysbuild_package_versions v ON v.package_id = p.id AND v.status = 'effective'
        JOIN sysbuild_events e ON e.project_id = p.project_id AND e.object_type = 'package_version' AND e.object_id = v.id
         AND e.event_type = 'package_version_effective'
       WHERE p.project_id = ? AND p.type = 'overall' ORDER BY e.id DESC LIMIT 1`, [projectId]
    );
    if (effective) {
      const uploads = await q.all(
        `SELECT v.id FROM sysbuild_material_versions v JOIN sysbuild_events e ON e.object_type = 'material_version' AND e.object_id = v.id
          WHERE v.material_id = ? AND e.project_id = ? AND e.event_type = 'material_version_created' AND e.id > ?`,
        [material.id, projectId, effective.id]
      );
      afterConfirmation = uploads.map((v) => v.id);
    }
  }
  return { qualified, declaration, afterConfirmation };
}

async function submissionBasis(q, pkg, buildType, selected) {
  const key = BASIS_KEYS[pkg.type];
  if (!key) return { ok: true, declaration: null };
  const expectedKey = pkg.type === 'initiation' ? 'p_initiation' : pkg.type === 'overall' ? 'p_overall' : ACCEPTANCE_NODE_KEYS[buildType];
  const nodes = await q.all(
    'SELECT id, status FROM sysbuild_nodes WHERE project_id = ? AND template_key = ? AND batch_id IS ?',
    [pkg.project_id, expectedKey, pkg.type === 'batch_accept' ? pkg.batch_id : null]
  );
  if (nodes.length !== 1 || nodes[0].status === 'cancelled') return { ok: false, declaration: null };
  const nodeId = nodes[0].id;
  if (selected.some((m) => m.node_id === nodeId && m.material_key === key && materialCore.isQualifiedVersion(m))) return { ok: true, declaration: null };
  return { ok: false, declaration: null };
}

// FB-1 B29（300 M4）：options.nodeId 把读取范围收到一个节点——只关心某个阶段（自动完结判断）的调用不必加载全项目卡片，其他阶段的数据异常不会阻断当前操作。
async function loadProjectCards(q, project, options) {
  const onlyNodeId = options && options.nodeId ? options.nodeId : null;
  const nodes = await q.all(
    `SELECT n.id, n.batch_id, n.name, n.template_key, n.status, n.is_golive_milestone, b.status AS batch_status, b.name AS batch_name
       FROM sysbuild_nodes n LEFT JOIN sysbuild_batches b ON b.id = n.batch_id AND b.project_id = n.project_id
      WHERE n.project_id = ? AND (? IS NULL OR n.id = ?)
      ORDER BY CASE WHEN n.batch_id IS NULL AND n.template_key = 'p_closing' THEN 2 WHEN n.batch_id IS NULL THEN 0 ELSE 1 END, b.seq, n.sort_order, n.id`,
    [project.id, onlyNodeId, onlyNodeId]
  );
  const versions = await q.all(
    `SELECT p.type, p.batch_id, v.id, v.snapshot_json
       FROM sysbuild_packages p JOIN sysbuild_package_versions v ON v.package_id = p.id AND v.status = 'effective'
      WHERE p.project_id = ?`, [project.id]
  );
  const effective = Object.fromEntries(versions.map((v) => [`${v.type}:${v.batch_id}`, v]));
  // 项目计划卡只在 p_overall 上有；只读某个节点时，该节点不是 p_overall 就不取计划（计划取数的异常也不波及当前阶段）。
  const plan = !onlyNodeId || nodes.some((n) => n.batch_id === null && n.template_key === 'p_overall')
    ? await currentScopePlans(q, project.id, project.build_type) : null;
  const result = [];
  for (const node of nodes) {
    if (node.status === 'cancelled' || (node.batch_id !== null && !ACTIVE_BATCH_STATUSES.includes(node.batch_status))) continue;
    const stored = await q.all('SELECT id, name, material_key FROM sysbuild_materials WHERE node_id = ? ORDER BY id', [node.id]);
    const byKey = Object.fromEntries(stored.map((row) => [row.material_key, row]));
    const defs = nodeCards(project.build_type, node);
    for (const m of stored) {
      const custom = classifyMaterial(project.build_type, node, m.material_key, m);
      if (custom?.custom && !(await isCustomCardRemoved(q, project.id, m.id))) defs.push(custom);
    }
    for (const card of defs) {
      const view = { ...card, node_id: node.id, node_name: node.name, batch_id: node.batch_id, batch_name: node.batch_name };
      if (card.kind === 'confirmation') {
        view.complete = Object.hasOwn(effective, `${card.key}:${node.batch_id}`);
      } else if (card.kind === 'automatic') {
        if (card.key === 'project-plan') {
          view.complete = plan.blocked === null;
          view.plan_blocked = plan.blocked || null;
          view.missing_plan_nodes = plan.missing_nodes || [];
          view.required_plan_nodes = plan.required_nodes || [];
          view.plan_digest = planDigest(plan.required_nodes || []); // FB-2g G9：与提交事务冻结的 facts.plan.entries 同一个摘要函数
        } else {
          view.complete = (await batchLiveState(q, node.batch_id)).live;
        }
      } else {
        const row = byKey[card.key] || null;
        const state = await materialState(q, project.id, node.id, card, row);
        const initiation = card.key === 'initiation-basis' ? effective['initiation:null'] : null;
        let frozen = false;
        if (initiation) {
          const chosen = await materialCore.assertMaterialFreezes(q, project.id, initiation);
          frozen = !!frozenReason(initiation.snapshot_json) || chosen.some((m) => m.node_id === node.id && m.material_key === card.key && m.attachments.length > 0);
        }
        view.material_id = row?.id ?? null;
        view.qualified_version_ids = state.qualified;
        view.after_confirmation_version_ids = state.afterConfirmation;
        view.declaration = state.declaration;
        view.complete = initiation ? frozen : state.qualified.length > 0 || !!state.declaration;
      }
      result.push(view);
    }
  }
  return result;
}

const missingCards = (cards, includeClosing) => cards.filter((c) => c.required && !c.complete && (includeClosing || c.key !== 'closing'));
function missingCardNames(cards) {
  return cards.map((c) => `${c.node_name}${c.batch_name ? '（' + c.batch_name + '）' : ''} · ${c.name}`).join('、');
}

const stateError = (message) => Object.assign(makeError(409, 'SYSBUILD_STATE', message), { field: 'key' });
function assertPlacement(descriptor) {
  if (descriptor?.invalid === 'wrong_stage') throw stateError('此材料卡片不适用于当前阶段');
  if (descriptor?.invalid === 'missing_custom') throw stateError('请先在当前阶段建立这张材料卡片');
}

async function loadRawRequirementsState(q, projectId, nodeId) {
  const material = await q.get('SELECT id, name FROM sysbuild_materials WHERE node_id = ? AND material_key = ?', [nodeId, RAW_REQ_KEY]);
  if (!material) return { material_id: null, version_count: 0, latest_version: null, review: null, reviews: [] };
  const versions = await q.all('SELECT id FROM sysbuild_material_versions WHERE material_id = ? ORDER BY version_no DESC', [material.id]);
  if (!versions.length) return { material_id: material.id, version_count: 0, latest_version: null, review: null, reviews: [] };
  const latestRecord = await materialCore.materialVersionRecord(q, versions[0].id);
  const latestVersion = await materialCore.materialView(q, latestRecord);
  const reviewRows = await q.all(
    `SELECT id, event_type, payload_json, operator_name, created_at
       FROM sysbuild_events
      WHERE project_id = ? AND object_type = 'material' AND object_id = ?
        AND event_type IN ('raw_requirements_acked', 'raw_requirements_returned')
      ORDER BY id ASC`,
    [projectId, material.id]
  );
  const reviews = reviewRows.map((row) => {
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}') || {}; } catch (_) { payload = {}; }
    return {
      id: row.id,
      status: row.event_type === 'raw_requirements_acked' ? 'acked' : 'returned',
      by: row.operator_name || null,
      at: row.created_at || null,
      note: payload.note || null,
      reason: payload.reason || null,
      version_id: payload.version_id || null,
      version_no: payload.version_no || null,
    };
  });
  let review = null;
  if (reviews.length) {
    const latestReview = reviews[reviews.length - 1];
    const latestUpload = await q.get(
      "SELECT id FROM sysbuild_events WHERE project_id = ? AND object_type = 'material_version' AND object_id = ? AND event_type = 'material_version_created' ORDER BY id DESC LIMIT 1",
      [projectId, versions[0].id]
    );
    if (!latestUpload || latestReview.id > latestUpload.id) review = latestReview;
  }
  return { material_id: material.id, version_count: versions.length, latest_version: latestVersion, review, reviews };
}

// FB-1d M3（305 B25）：原始需求最新版当前能否被收悉 / 退回——有最新版，且它还没被确认收悉（退回后可再收悉或再退回）。
//   材料列表的 raw_requirements.actions.ack / return_raw 与写端点（ack / return，事务内重读状态）共用这一个判定，已收悉的版本被旧页面再次收悉 / 退回时写端点 409。
function rawRequirementsReviewable(rawState) {
  return !!rawState && rawState.latest_version !== null && !(rawState.review && rawState.review.status === 'acked');
}

module.exports = { CUSTOM_PREFIX, RAW_REQ_KEY, classifyMaterial, requiresAttachments, isCustomCardRemoved, materialState, loadRawRequirementsState, rawRequirementsReviewable, validReason, frozenReason, submissionBasis, loadProjectCards, missingCards, missingCardNames, assertPlacement };

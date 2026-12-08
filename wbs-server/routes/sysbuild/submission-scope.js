// 读取即将冻结的送审内容。动作标志和实际提交共享这一个结果。
'use strict';
const { makeError } = require('./db');
const materialsCore = require('./materials-core');
const stageCards = require('./stage-cards');
const { readAttachmentSet } = require('./attachments');
const hasKey = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

// FB-1 B20：草稿引用的材料版本若属于已删除的自建材料卡片，不能送审（删除只拦「被待确认 / 已生效版本引用」，草稿期间引用的删后仍在快照里）。
//   FB-1d M2：送审读取（下面 readSubmissionScope）与立项通知的发起预估（packages.js initiationSubmitBlock）共用这一个判定，预估与实际送审不会各判各的。
async function assertNoRemovedCustomCards(q, projectId, materials) {
  for (const m of materials) {
    if (typeof m.material_key === 'string' && m.material_key.startsWith(stageCards.CUSTOM_PREFIX) && await stageCards.isCustomCardRemoved(q, projectId, m.material_id)) {
      throw makeError(409, 'SYSBUILD_STATE', `内容包引用了已删除的自建材料卡片「${m.name}」的材料，请移除该引用后再提交`);
    }
  }
}

// 送审要冻结的材料读取（FB-1e M-1）：只取「快照 → 可用材料（拒绝已删除 / 已遮蔽附件）→ 不得引用已删除自建卡」这一段，不碰内容包版本自己的附件。
//   readSubmissionScope（实际送审）与立项通知的发起预估（packages.js initiationScopeRejection）都调它，预估对「将要提交的快照」做的取数与送审逐字同一份。
async function readSubmissionMaterials(q, projectId, snapshot) {
  const materials = await materialsCore.selectedMaterials(q, projectId, snapshot, { usable: true });
  await assertNoRemovedCustomCards(q, projectId, materials);
  return materials;
}

async function readSubmissionScope(q, pkg, ver) {
  const snapshot = materialsCore.snapshotObject(ver.snapshot_json);
  const materials = await readSubmissionMaterials(q, pkg.project_id, snapshot);
  const owner = { ownerType: 'package_version', ownerId: ver.id };
  const rows = await readAttachmentSet(q, { ...owner, projectId: pkg.project_id });
  const hashes = Object.create(null);
  for (const attachment of [...rows, ...materials.flatMap((m) => m.frozen)]) {
    const { attachment_id, sha256 } = attachment;
    if (hasKey(hashes, attachment_id) && hashes[attachment_id] !== sha256) {
      throw makeError(500, 'SYSBUILD_INTERNAL', '内部错误：内容包重复附件的冻结hash不一致');
    }
    hashes[attachment_id] = sha256;
  }
  return { snapshot, materials, attachmentSources: [{ ...owner, rows }] };
}

module.exports = { readSubmissionScope, readSubmissionMaterials, assertNoRemovedCustomCards };
